/* What the agent is told the reader said, and only once (#44).

   Run with `node test/remarks-server.mjs`. Its own process and HOME, like
   test/origin.mjs: the state directory is read at import.

   What is being protected: "unseen" is a watermark the server keeps per board
   and the agent cannot move backwards — it can ask again with `all`, and that
   never makes anything unseen. And the route that moves it keeps #62's
   guarantees now that the page can write: same origin, JSON only, and no CORS
   header. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-remarks-'));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { createServer } = await import('../src/board/server.js');

let n = 0;
const test = async (name, fn) => {
  try { await fn(); n++; console.log('  ok  ' + name); }
  catch (e) {
    process.exitCode = 1;
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').join('\n        '));
  }
};

const app = createServer({ name: 'talk', persist: true, debounce: 20 });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${app.server.address().port}`;
const U = `${ORIGIN}/b/talk`;
const JSON_CT = { 'content-type': 'application/json' };
const post = (headers, ops) => fetch(U + '/op', { method: 'POST', headers: { ...JSON_CT, ...headers }, body: JSON.stringify({ ops }) });
/* The agent: the MCP server and the CLI send no Origin. The page always does. */
const draw = ops => post({}, ops).then(r => r.json());
const page = ops => post({ origin: ORIGIN }, ops).then(r => r.json());
const ask = (body = {}) => fetch(U + '/remarks', { method: 'POST', headers: JSON_CT, body: JSON.stringify(body) }).then(r => r.json());

await draw([
  { op: 'node', id: 'orders', label: 'Orders', sub: 'retries three times' },
  { op: 'say', text: 'Orders retries three times.' },
]);

await test('nothing said yet means nothing to read', async () => {
  const r = await ask();
  assert.deepEqual(r.remarks, []);
});

await test('a remark is handed over once, oldest first, with where it is', async () => {
  await page([{ op: 'remark', on: 'orders', quote: 'three times', text: 'five' }]);
  await new Promise(r => setTimeout(r, 5));
  await page([{ op: 'remark', line: 1, quote: 'retries', text: 'why' }]);
  const first = await ask();
  assert.deepEqual(first.remarks.map(r => r.text), ['five', 'why']);
  assert.equal(first.remarks[0].quote, 'three times');
  assert.equal(first.remarks[0].chapter, 1);
  assert.deepEqual((await ask()).remarks, [], 'and not again');
});

await test('a later remark is the only new one', async () => {
  await page([{ op: 'remark', on: 'orders', text: 'and again' }]);
  assert.deepEqual((await ask()).remarks.map(r => r.text), ['and again']);
});

await test('`all` re-reads everything standing, and unreads nothing', async () => {
  const all = await ask({ all: true });
  assert.equal(all.remarks.length, 3);
  assert.deepEqual((await ask()).remarks, []);
});

await test('a remark taken back is not handed over', async () => {
  await page([{ op: 'remark', on: 'orders', text: 'never mind' }]);
  const state = await (await fetch(U + '/state')).json();
  await page([{ op: 'unremark', line: state.transcript.length }]);
  assert.deepEqual((await ask()).remarks, []);
});

await test('a page on the web cannot read or move the watermark', async () => {
  const r = await fetch(U + '/remarks', { method: 'POST', headers: { ...JSON_CT, origin: 'https://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const plain = await fetch(U + '/remarks', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(plain.status, 415);
});

/* The reader's ops are the reader's. These go the way an agent sends them —
   through board_draw to POST /op, with no Origin — and are refused with a reason,
   so an agent can neither take a remark away nor put words in the reader's mouth. */
const standing = async () => (await (await fetch(U + '/state')).json()).transcript.filter(t => t.by === 'reader' && !t.gone);

await test('an agent cannot take a remark away: unremark through POST /op with no Origin is refused', async () => {
  const before = (await standing()).length;
  const line = (await (await fetch(U + '/state')).json()).transcript.findIndex(t => t.by === 'reader' && !t.gone) + 1;
  const r = await post({}, [{ op: 'unremark', line }]);
  const b = await r.json();
  assert.equal(b.ok, false);
  assert.match(b.errors.join(' '), /the reader's.*Origin/);
  assert.equal((await standing()).length, before);
});

await test('an agent cannot forge a remark: a made-up remark with no Origin is refused', async () => {
  const before = (await standing()).length;
  const b = await draw([{ op: 'remark', on: 'orders', text: 'the reader loves it' }]);
  assert.equal(b.ok, false);
  assert.match(b.errors.join(' '), /remark: remarks are the reader's/);
  assert.equal((await standing()).length, before);
});

await test('and not by hiding either inside an amendment', async () => {
  const before = (await standing()).length;
  const line = (await (await fetch(U + '/state')).json()).transcript.findIndex(t => t.by === 'reader' && !t.gone) + 1;
  for (const ops of [[{ op: 'remark', on: 'orders', text: 'forged' }], [{ op: 'unremark', line }]]) {
    const b = await draw([{ op: 'amend', chapter: 1, ops }]);
    assert.equal(b.ok, false);
    assert.match(b.errors.join(' '), /remarks are the reader's/);
  }
  assert.equal((await standing()).length, before);
});

await test('the rest of an agent\'s batch still lands when one op in it is refused', async () => {
  const b = await draw([{ op: 'node', id: 'cache', label: 'Cache' }, { op: 'remark', on: 'orders', text: 'forged' }]);
  assert.equal(b.ok, false);
  assert.equal((await (await fetch(U + '/state')).json()).nodes.some(n => n.id === 'cache'), true);
});

await test('the same ops from the board\'s own origin are accepted', async () => {
  const before = (await standing()).length;
  assert.equal((await page([{ op: 'remark', on: 'orders', text: 'from the page' }])).ok, true);
  assert.equal((await standing()).length, before + 1);
  const state = await (await fetch(U + '/state')).json();
  const line = state.transcript.findIndex(t => t.text === 'from the page') + 1;
  assert.equal((await page([{ op: 'unremark', line }])).ok, true);
  assert.equal((await page([{ op: 'amend', chapter: 1, ops: [{ op: 'remark', on: 'orders', text: 'x' }] }])).ok, true);
  assert.equal((await standing()).length, before + 1, 'an amendment of the live chapter drew it');
  await ask();
});

await test('a board closed and reopened is not read to the agent again', async () => {
  const seen = await ask({ all: true });
  assert.ok(seen.remarks.length > 0);
  assert.deepEqual((await ask()).remarks, []);
  await fetch(U + '/close', { method: 'POST', headers: JSON_CT, body: '{}' });
  const page_ = await fetch(U + '/');            // the page reopens it from its log
  assert.equal(page_.status, 200);
  await new Promise(r => setTimeout(r, 50));
  const back = await ask({ all: true });
  assert.equal(back.remarks.length, seen.remarks.length, 'the remarks came back with the board');
  assert.deepEqual(back.remarks.map(r => r.at), seen.remarks.map(r => r.at), 'with the times they were made at');
  assert.deepEqual((await ask()).remarks, [], 'and none of them is new');
});

await test('a restore gives every remark back its own moment, so its key does not change', async () => {
  const { restoreBoard, boardLogFile } = await import('../src/board/log.js');
  const { remarksOf, remarkKey } = await import('../src/board/remarks.js');
  const live = await (await fetch(U + '/state')).json();
  const file = boardLogFile(path.join(HOME, '.spiega', 'boards'), 'talk');
  await new Promise(r => setTimeout(r, 300));
  assert.ok(fs.existsSync(file), 'the board is being saved: ' + file);
  const restored = restoreBoard(file).board;
  const keys = b => remarksOf(b).map(remarkKey);
  assert.ok(keys(restored).length > 0);
  assert.deepEqual(keys(restored), keys(live));
});

app.server.close();
console.log(`\n${n} remark server checks passed`);
