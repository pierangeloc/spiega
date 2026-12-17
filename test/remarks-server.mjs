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

const app = createServer({ name: 'talk' });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const U = `http://127.0.0.1:${app.server.address().port}/b/talk`;
const JSON_CT = { 'content-type': 'application/json' };
const draw = ops => fetch(U + '/op', { method: 'POST', headers: JSON_CT, body: JSON.stringify({ ops }) }).then(r => r.json());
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
  await draw([{ op: 'remark', on: 'orders', quote: 'three times', text: 'five' }]);
  await new Promise(r => setTimeout(r, 5));
  await draw([{ op: 'remark', line: 1, quote: 'retries', text: 'why' }]);
  const first = await ask();
  assert.deepEqual(first.remarks.map(r => r.text), ['five', 'why']);
  assert.equal(first.remarks[0].quote, 'three times');
  assert.equal(first.remarks[0].chapter, 1);
  assert.deepEqual((await ask()).remarks, [], 'and not again');
});

await test('a later remark is the only new one', async () => {
  await draw([{ op: 'remark', on: 'orders', text: 'and again' }]);
  assert.deepEqual((await ask()).remarks.map(r => r.text), ['and again']);
});

await test('`all` re-reads everything standing, and unreads nothing', async () => {
  const all = await ask({ all: true });
  assert.equal(all.remarks.length, 3);
  assert.deepEqual((await ask()).remarks, []);
});

await test('a remark taken back is not handed over', async () => {
  await draw([{ op: 'remark', on: 'orders', text: 'never mind' }]);
  const state = await (await fetch(U + '/state')).json();
  await draw([{ op: 'unremark', line: state.transcript.length }]);
  assert.deepEqual((await ask()).remarks, []);
});

await test('a page on the web cannot read or move the watermark', async () => {
  const r = await fetch(U + '/remarks', { method: 'POST', headers: { ...JSON_CT, origin: 'https://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const plain = await fetch(U + '/remarks', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(plain.status, 415);
});

app.server.close();
console.log(`\n${n} remark server checks passed`);
