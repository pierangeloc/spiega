/* Code reference capture, syntax highlighting, export privacy, and CodePeek UI (#233). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  captureCodeRef,
  detectLang,
  parseGitHubRemote,
  stripBoardSnippets,
  tokenizeCode,
} from '../src/board/code-ref.js';
import { createServer } from '../src/board/server.js';
import { exportHTML } from '../src/board/export.js';
import { restoreBoard } from '../src/board/log.js';
import { emptyBoard, applyOps } from '../src/board/state.js';
import { renderSVG } from '../src/render/render.js';
import { createStore, init, update } from '../packages/board/src/index.js';
import { renderBoard } from '../support/board-view.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    process.exitCode = 1;
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').join('\n        '));
  }
}

await test('detectLang maps common extensions and falls back to plain', () => {
  assert.equal(detectLang('src/Billing.scala'), 'scala');
  assert.equal(detectLang('packages/server/src/ops.ts'), 'typescript');
  assert.equal(detectLang('migrations/001.sql'), 'sql');
  assert.equal(detectLang('config/prod.yml'), 'yaml');
  assert.equal(detectLang('README.unknownext'), 'plain');
});

await test('tokenizeCode highlights keywords, strings, numbers, types, functions, and multiline comments', () => {
  const scala = tokenizeCode([
    '/* charge the account',
    '   in cents */',
    'def charge(acct: Account): Int = {',
    '  val msg = "ok" // done',
    '  compute(42)',
    '}',
  ], 'scala');
  assert.deepEqual(scala[0], [{ t: '/* charge the account', c: 'cmt' }]);
  assert.deepEqual(scala[1], [{ t: '   in cents */', c: 'cmt' }]);
  assert.ok(scala[2].some(r => r.t === 'def' && r.c === 'kw'));
  assert.ok(scala[2].some(r => r.t === 'Account' && r.c === 'typ'));
  assert.ok(scala[3].some(r => r.t === '"ok"' && r.c === 'str'));
  assert.ok(scala[3].some(r => r.t === '// done' && r.c === 'cmt'));
  assert.ok(scala[4].some(r => r.t === 'compute' && r.c === 'fn'));
  assert.ok(scala[4].some(r => r.t === '42' && r.c === 'num'));

  const plain = tokenizeCode(['hello world'], 'plain');
  assert.deepEqual(plain, [[{ t: 'hello world' }]]);
});

await test('parseGitHubRemote handles SSH and HTTPS remotes', () => {
  assert.equal(parseGitHubRemote('git@github.com:pierangeloc/spiega.git'), 'https://github.com/pierangeloc/spiega');
  assert.equal(parseGitHubRemote('https://github.com/pierangeloc/spiega.git'), 'https://github.com/pierangeloc/spiega');
  assert.equal(parseGitHubRemote('https://github.com/pierangeloc/spiega'), 'https://github.com/pierangeloc/spiega');
  assert.equal(parseGitHubRemote('git@gitlab.com:foo/bar.git'), null);
});

await test('captureCodeRef reads local lines + context, pins GitHub URL, and blocks path traversal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-ref-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    const lines = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    fs.writeFileSync(path.join(dir, 'src/demo.ts'), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'src/bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    // Initialise a tiny git repo with a GitHub origin so we can verify pinned blob URLs.
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/billing.git'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    const captured = captureCodeRef({ file: 'src/demo.ts', lines: [10, 12] }, dir);
    assert.ok(captured._snippet, 'snippet captured');
    assert.equal(captured._snippet.lang, 'typescript');
    assert.equal(captured._snippet.start, 10);
    assert.equal(captured._snippet.end, 12);
    assert.equal(captured._snippet.lines[0].n, 5, '5 lines of leading context');
    assert.equal(captured._snippet.lines[captured._snippet.lines.length - 1].n, 17, '5 lines of trailing context');
    assert.equal(captured._snippet.url, `https://github.com/acme/billing/blob/${sha}/src/demo.ts#L10-L12`);

    // Single-line shorthand
    const single = captureCodeRef({ file: 'src/demo.ts', line: 3 }, dir);
    assert.equal(single._snippet?.start, 3);
    assert.equal(single._snippet?.end, 3);
    assert.equal(single._snippet?.url, `https://github.com/acme/billing/blob/${sha}/src/demo.ts#L3`);

    // Traversal outside workspace is refused silently
    const escaped = captureCodeRef({ file: '../../etc/passwd', line: 1 }, dir);
    assert.equal(escaped._snippet, undefined);

    // Absolute path into another local git repo (polyrepo / shared daemon) is captured
    // and normalized to a repo-relative path, while non-git system files stay refused.
    const otherCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-ref-other-'));
    try {
      const crossRepo = captureCodeRef({ file: path.join(dir, 'src/demo.ts'), lines: [2, 4] }, otherCwd);
      assert.ok(crossRepo._snippet, 'absolute path inside a local git checkout is captured');
      assert.equal(crossRepo.file, 'src/demo.ts', 'absolute path is normalized relative to its git root');
      assert.equal(crossRepo._snippet.url, `https://github.com/acme/billing/blob/${sha}/src/demo.ts#L2-L4`);

      const systemFile = captureCodeRef({ file: '/etc/hosts', line: 1 }, otherCwd);
      assert.equal(systemFile._snippet, undefined, 'absolute paths outside any git repo are still refused');
    } finally {
      fs.rmSync(otherCwd, { recursive: true, force: true });
    }

    // Binary files are skipped cleanly
    const bin = captureCodeRef({ file: 'src/bin.dat', line: 1 }, dir);
    assert.equal(bin._snippet, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /op captures refs on node/edge and export supports stripSnippets=1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-ref-http-'));
  const srv = createServer({ cwd: dir });
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/Billing.scala'), [
      'object Billing {',
      '  def charge(amount: Long): Boolean = amount > 0',
      '}',
    ].join('\n') + '\n');

    await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
    const { port } = srv.server.address();
    const base = `http://127.0.0.1:${port}/b/default`;

    const res = await fetch(`${base}/op`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ops: [
          { op: 'node', id: 'api', label: 'API', kind: 'gateway' },
          { op: 'node', id: 'bill', label: 'Billing', kind: 'service', ref: { file: 'src/Billing.scala', line: 2 } },
          { op: 'edge', from: 'api', to: 'bill', label: 'charge', ref: { file: 'src/Billing.scala', lines: [1, 3] } },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);

    const state = await (await fetch(`${base}/state`)).json();
    const bill = state.nodes.find(n => n.id === 'bill');
    assert.equal(bill.ref._snippet.lang, 'scala');
    assert.equal(bill.ref._snippet.start, 2);
    assert.ok(bill.ref._snippet.lines.some(l => l.n === 2 && l.runs.some(r => r.t === 'def' && r.c === 'kw')));
    assert.equal(state.edges[0].ref._snippet.lang, 'scala');

    // Default export embeds snippets
    const fullExport = await (await fetch(`${base}/export?scope=all`)).text();
    assert.ok(fullExport.includes('"_snippet"'), 'full export carries _snippet');
    assert.ok(fullExport.includes('def'), 'full export carries captured source tokens');

    // Stripped export removes all _snippet payloads while preserving ref.file
    const strippedExport = await (await fetch(`${base}/export?scope=all&stripSnippets=1`)).text();
    assert.ok(!strippedExport.includes('"_snippet"'), 'stripped export omits _snippet everywhere');
    assert.ok(strippedExport.includes('src/Billing.scala'), 'stripped export still keeps ref.file');
  } finally {
    await new Promise(r => srv.server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('CodePeek state, SSR pills, popover rendering, and export privacy toggle', () => {
  const board = emptyBoard();
  const ref = {
    file: 'src/Billing.scala',
    lines: [54, 55],
    _snippet: {
      lang: 'scala',
      start: 54,
      end: 55,
      url: 'https://github.com/acme/billing/blob/abc123/src/Billing.scala#L54-L55',
      lines: [
        { n: 53, runs: [{ t: '// guard', c: 'cmt' }] },
        { n: 54, runs: [{ t: 'def', c: 'kw' }, { t: ' charge(): ' }, { t: 'Unit', c: 'typ' }] },
        { n: 55, runs: [{ t: '  val', c: 'kw' }, { t: ' n = ' }, { t: '1', c: 'num' }] },
      ],
    },
  };
  applyOps(board, [
    { op: 'node', id: 'bill', label: 'Billing', kind: 'service', ref },
  ]);

  const store = createStore(init({ railOpen: true }));
  store.dispatch({ type: 'stateReceived', board, full: true });

  // Closed popover: pill renders on stage, export sheet shows privacy toggle
  const htmlClosed = renderBoard(store);
  assert.ok(htmlClosed.includes('class="ref-pill"'), 'node ref pill renders');
  assert.ok(htmlClosed.includes('Billing.scala:54\u201355'), 'pill shows basename and line range');
  assert.ok(htmlClosed.includes('Strip source snippets'), 'export sheet offers snippet strip toggle');
  assert.ok(!htmlClosed.includes('id="code-peek"'), 'popover is closed until clicked');

  // Click pill -> opens popover
  store.dispatch({ type: 'openCodePeek', ref, label: 'Billing' });
  const htmlOpen = renderBoard(store);
  assert.ok(htmlOpen.includes('id="code-peek"'), 'popover renders when opened');
  assert.ok(htmlOpen.includes('tok-kw'), 'syntax token classes render');
  assert.ok(htmlOpen.includes('code-line hit'), 'referenced lines are highlighted');
  assert.ok(htmlOpen.includes('Open on GitHub'), 'GitHub link renders when url is present');

  // Click same pill again -> closes popover
  store.dispatch({ type: 'openCodePeek', ref, label: 'Billing' });
  assert.equal(store.getSnapshot().codePeek, null, 'clicking the same ref pill toggles CodePeek closed');

  // Re-open and verify Escape closes popover
  store.dispatch({ type: 'openCodePeek', ref, label: 'Billing' });
  assert.ok(store.getSnapshot().codePeek !== null, 're-opens on next click');
  store.dispatch({ type: 'keyDown', key: 'Escape' });
  assert.equal(store.getSnapshot().codePeek, null, 'Escape dismisses CodePeek');

  // Switching chapters or opening the map closes CodePeek
  store.dispatch({ type: 'openCodePeek', ref, label: 'Billing' });
  store.dispatch({ type: 'selectChapter', chapter: null });
  assert.equal(store.getSnapshot().codePeek, null, 'switching chapter dismisses CodePeek');
  store.dispatch({ type: 'openCodePeek', ref, label: 'Billing' });
  store.dispatch({ type: 'openMap' });
  assert.equal(store.getSnapshot().codePeek, null, 'opening map dismisses CodePeek');

  // Toggle stripSnippets flows into exportBoard command
  let model = store.getSnapshot();
  [model] = update(model, { type: 'toggleExportStripSnippets' });
  const [, cmds] = update(model, { type: 'requestExport', scope: 'all' });
  assert.equal(cmds[0].type, 'exportBoard');
  assert.equal(cmds[0].stripSnippets, true);

  // Stripped board opens popover with calm fallback message
  const stripped = stripBoardSnippets(board);
  const storeStripped = createStore(init({ railOpen: true, exported: true }));
  storeStripped.dispatch({ type: 'stateReceived', board: stripped, full: true });
  storeStripped.dispatch({ type: 'openCodePeek', ref: stripped.nodes[0].ref });
  const htmlStripped = renderBoard(storeStripped);
  assert.ok(htmlStripped.includes('Source snippet is not embedded in this board.'));

  // Direct exportHTML stripSnippets option works
  const exported = exportHTML(board, { stripSnippets: true });
  assert.ok(!exported.includes('"_snippet"'));
});

await test('restoreBoard backfills missing snippets for saved ops', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-ref-restore-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    const absFile = path.join(dir, 'src', 'worker.ts');
    fs.writeFileSync(absFile, 'export function run(x: number): number {\n  return x + 1;\n}\n', 'utf8');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['add', 'src/worker.ts'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    const logFile = path.join(dir, 'saved.jsonl');
    fs.writeFileSync(logFile, JSON.stringify({
      op: 'node',
      id: 'w',
      label: 'Worker',
      kind: 'service',
      ref: { file: absFile, lines: [1, 3] },
    }) + '\n', 'utf8');

    const { board } = restoreBoard(logFile);
    assert.equal(board.nodes.length, 1);
    assert.equal(board.nodes[0].ref?.file, 'src/worker.ts');
    assert.equal(board.nodes[0].ref?._snippet?.lang, 'typescript');
    assert.equal(board.nodes[0].ref?._snippet?.lines.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('ref pills avoid overlapping edge tags and node boxes', () => {
  const board = emptyBoard();
  applyOps(board, [
    { op: 'node', id: 'contr', label: 'contractors-api', kind: 'service' },
    { op: 'node', id: 'inv', label: 'invoices-api', kind: 'service' },
    { op: 'edge', from: 'contr', to: 'inv', label: 'putInvoice', step: 1 },
    { op: 'edge', from: 'contr', to: 'inv', label: 'GET .../invoice-numbers-already-used', step: 2 },
    {
      op: 'edge',
      from: 'contr',
      to: 'inv',
      label: 'storeInvoiceRunLogs',
      step: 4,
      ref: { file: 'InvoiceNumbersAlreadyUsedProblems.scala', lines: [21, 27] },
    },
    { op: 'step', edge: 'contr>inv', step: 'put' },
    { op: 'step', edge: 'contr>inv', step: 'get' },
    { op: 'step', edge: 'contr>inv', step: 'logs' },
  ]);
  const drawn = renderSVG(board, { hand: false });
  const placed = drawn.refs.get('edge:contr>inv');
  assert.ok(placed, 'edge ref pill is placed');
  const pillRect = { x: placed.at[0] - placed.w / 2, y: placed.at[1] - placed.h / 2, w: placed.w, h: placed.h };
  const overlaps = (a, b) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  for (const tag of drawn.tags.values()) {
    const tagRect = { x: tag.at[0] - tag.w / 2, y: tag.at[1] - tag.h / 2, w: tag.w, h: tag.h };
    assert.ok(!overlaps(pillRect, tagRect), `ref pill must not overlap tag "${tag.key}"`);
  }
  for (const [id, box] of Object.entries(drawn.boxes)) {
    assert.ok(!overlaps(pillRect, box), `ref pill must not overlap node "${id}"`);
  }
});

console.log(`  ${passed} code-ref checks passed`);
