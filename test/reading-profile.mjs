/* The reading profile (#223): the numbers that decide whether a board reads,
   gathered into one record a board can be opened under and two can be compared.

   Run with `node dist/test/reading-profile.mjs` (or via vitest through
   reading-profile.spec.mjs). Its own process because the state directory is
   read once, at import, from HOME: the server tests want a temp home.

   What is being protected is the line the issue draws. A profile is policy
   about viewing and judging, so changing it must never change a drawing, and
   the defaults must be today's numbers exactly — if a committed picture or a
   warning's wording moves, the change altered behaviour and is the bug. And a
   profile that cannot be honoured has to be said on the board: a comparison
   under a misspelt name would otherwise be one board twice. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-reading-'));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { createServer, boardFile } = await import('../src/board/server.js');
const { emptyBoard, applyOps, applyOp, boardOps } = await import('../src/board/state.js');
const { restoreBoard } = await import('../src/board/log.js');
const { renderSVG } = await import('../src/render/render.js');
const { specToOps } = await import('../src/spec.js');
const { audit, smallText, measuredWarnings, TEXT_FLOOR, SUB_FLOOR, REFERENCE_VIEW } = await import('../src/render/audit.js');
const reading = await import('../src/render/reading.js');
const { DEFAULT_PROFILE, PROFILES, resolveProfile, viewerProfile, parseViewer, readingBanner } = reading;
const { frame, fitView } = await import('../src/board/camera.js');
const { exportHTML } = await import('../src/board/export.js');
const { compare, compareHTML } = await import('../src/board/compare.js');
const { chooseProfile } = await import('../src/board/choose-profile.js');
const { renderBoard } = await import('../support/board-view.js');
const { createFixtureStore } = await import('../packages/board/src/index.js');
const { readingOf, readingWarning } = await import('../packages/board/src/app/model.js');

let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
    console.log('  ok  ' + name);
  } catch (e) {
    process.exitCode = 1;
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').join('\n        '));
  }
};

const spec = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const boardOf = file => {
  const board = emptyBoard();
  assert.deepEqual(applyOps(board, specToOps(spec(file))).errors, []);
  return board;
};
const THREE_HOPS = 'test/boards/issue-113-three-hops-one-pair.json';

const listen = async (name, opts = {}) => {
  const app = createServer({ name, persist: false, ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${app.server.address().port}/b/${name}`;
  return { app, U, close: () => new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); }) };
};
const post = (url, body) => fetch(url + '/op', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then(r => r.json());

/* ---------- the defaults are today's numbers ---------- */

await test('the default profile is exactly the numbers that were constants', () => {
  // Written out, not read back from the module: this is the test that fails
  // when someone "tidies" a default.
  assert.deepEqual({ ...DEFAULT_PROFILE }, {
    textFloor: 12, textTarget: 13, subFloor: 10, viewW: 1440, viewH: 900,
    pad: 30, spare: 30, holdSlack: 2, minPane: 60, minZoom: 0.05,
    fitMargin: 32, fitStepsMargin: 86, fitMaxZoom: 1.25, fitTopInset: 12,
  });
  assert.equal(TEXT_FLOOR, 12);
  assert.equal(SUB_FLOOR, 10);
  assert.deepEqual(REFERENCE_VIEW, { w: 1440, h: 900 });
  assert.equal(PROFILES.default, DEFAULT_PROFILE, 'the registry\'s default is the default');
  for (const [name, p] of Object.entries(PROFILES)) {
    assert.deepEqual(Object.keys(p), Object.keys(DEFAULT_PROFILE), `${name} has every field and no other`);
    assert.ok(Object.isFrozen(p), `${name} is frozen: a preset is shared`);
  }
});

await test('the camera under the default profile is the camera it was', () => {
  const frameWith = request => frame({
    canvas: { w: 1600, h: 300 }, view: { x: 0, y: 0, k: 1 }, visible: { x0: 0, y0: 0, x1: 400, y1: 246 }, ...request,
  });
  const subject = { x: 1400, y: 80, w: 120, h: 60 };
  assert.deepEqual(frameWith({ subject }), frameWith({ subject, policy: DEFAULT_PROFILE }));
  assert.deepEqual(frameWith({ subject }), frameWith({ subject, pad: 30 }), 'pad 30 is the default pad');
  // The fit, against the arithmetic update.ts used to carry inline.
  const old = (canvas, stage, hasFlow) => {
    const W = Math.max(1, canvas.w), H = Math.max(1, canvas.h);
    const aw = stage.w - 32, ah = stage.h - (hasFlow ? 86 : 32);
    if (aw < 40 || ah < 40) return null;
    const k = Math.max(0.05, Math.min(1.25, aw / W, ah / H));
    return { k, x: (stage.w - W * k) / 2, y: Math.max(12, (ah - H * k) / 2) };
  };
  for (const [canvas, stage, flow] of [
    [{ w: 1675, h: 600 }, { w: 1440, h: 900 }, true], [{ w: 300, h: 200 }, { w: 800, h: 600 }, false],
    [{ w: 90000, h: 600 }, { w: 800, h: 600 }, false], [{ w: 800, h: 600 }, { w: 60, h: 600 }, true],
  ]) assert.deepEqual(fitView(canvas, stage, flow), old(canvas, stage, flow));
});

await test('a profile changes nothing about the drawing', () => {
  // Nothing in a profile is an input of the renderer: this is the property the
  // whole page rests on, so it is asserted on the render itself rather than
  // argued from the imports.
  const board = boardOf(THREE_HOPS);
  const before = renderSVG(board, { margin: 16, active: board.active }).svg;
  applyOps(board, [{ op: 'profile', name: 'small-screen' }]);
  assert.equal(renderSVG(board, { margin: 16, active: board.active }).svg, before);
});

/* ---------- a non-default profile changes what the audit says ---------- */

const lettered = (width, height, ...texts) => ({
  svg: texts.map(([size, fill = '#231e16'], i) =>
    `<g data-node="n${i}"><text x="0" y="0" fill="${fill}" font-size="${size}">A</text></g>`).join(''),
  width, height, offset: { x: 0, y: 0 }, boxes: {}, planned: [],
});
const boxed = (width, height) => lettered(width, height, [13.5], [10, '#857d6e']);

await test('a non-default profile moves the threshold an audit warns at', () => {
  // 13.5 lettering on a board twice the width of the screen lands at 6.75.
  const drawn = boxed(2880, 300);
  const floor13 = PROFILES['floor-13'];
  assert.deepEqual(smallText(drawn).below.map(b => b.floor), [12, 10]);
  assert.deepEqual(smallText(drawn, floor13).below.map(b => b.floor), [13, 10], 'the floor in the warning is the profile\'s');
  // a board whose labels land at 12.1 under the page's fit margin: fine under the default, under 13
  const nearly = lettered(1440 * 13.5 / 12.4, 300, [13.5]);
  assert.equal(smallText(nearly), null, 'at 12.1 the default has no complaint');
  assert.deepEqual(smallText(nearly, floor13).below.map(b => b.of), ['labels'], 'and 13 does');
  assert.deepEqual(measuredWarnings({ small: smallText(nearly, floor13) }, null, floor13),
    ['at 1440×900 this board fits at 90%, so its labels land at 12.1px, under 13; a chapter break is where the rest of it goes']);
});

await test('the screen the audit assumes is the profile\'s, and the warning says which', () => {
  const small = PROFILES['small-screen'];
  const fitWidth = DEFAULT_PROFILE.viewW - DEFAULT_PROFILE.fitMargin;
  const wide = boxed(fitWidth, 300);
  assert.equal(smallText(wide), null, 'as wide as the default screen\'s fit area: shown at full size');
  const s = smallText(wide, small);
  assert.equal(s.fit, (small.viewW - small.fitMargin) / fitWidth);
  assert.match(measuredWarnings({ small: s }, null, small)[0], /^at 1280×720 this board fits at 89%/);
  // and the default's own sentence reflects the page's fit margins
  assert.deepEqual(measuredWarnings({ small: smallText(boxed(4114, 300)) }), [
    'at 1440×900 this board fits at 34%, so its labels land at 4.6px, under 12, and its subs at 3.4px, under 10; ' +
    'a chapter break is where the rest of it goes',
  ]);
  // `audit` threads it to the measurement
  assert.deepEqual(audit({ nodes: [] }, boxed(2880, 300), PROFILES['floor-13']).small.below[0].floor, 13);
});

await test('POST /op audits a board by the profile recorded on it', async () => {
  const s = await listen('audited');
  try {
    const ops = specToOps(spec(THREE_HOPS));
    const first = await post(s.U, { ops, audit: true });
    assert.match(first.warnings.join('\n'), /at 1440×900 this board fits at 84%, so its labels land at 11\.3px, under 12/);

    // a profile that asks for less is not told
    const lax = await post(s.U, { ops: [{ op: 'profile', name: 'lax', values: { textFloor: 11 } }], audit: true });
    assert.equal(lax.ok, true);
    assert.deepEqual(lax.warnings, [], 'floor 11: labels at 11.3 are over it, and nothing is said');
    // and one that asks for more is told again, in its own numbers
    const strict = await post(s.U, { ops: [{ op: 'profile', name: 'floor-13' }], audit: true });
    assert.match(strict.warnings.join('\n'), /labels land at 11\.3px, under 13/);
  } finally { await s.close(); }
});

/* ---------- a profile that cannot be honoured says so ---------- */

const store = (ops, init = {}) => createFixtureStore({ ops, init: { exported: true, stage: { w: 1000, h: 700 }, ...init } });
const drawn = () => specToOps(spec(THREE_HOPS));

await test('an unknown profile is a banner on the board, and the default numbers say so', () => {
  const plain = renderBoard(store(drawn()));
  assert.ok(!plain.includes('id="reading"'), 'a board with no profile has nothing to say');
  assert.equal(readingWarning(store(drawn()).getSnapshot()), null);

  const lost = store([...drawn(), { op: 'profile', name: 'florr-13' }]);
  const html = renderBoard(lost);
  assert.ok(html.includes('id="reading"'), 'the banner is on the page');
  assert.match(html, /reading profile/);
  assert.match(html, /florr-13/, 'it names what was asked for');
  assert.match(html, /default, floor-13, small-screen, wide-screen/, 'and what there is');
  assert.match(html, /showing it with the default profile instead/, 'and what happens instead');
  // read under the defaults meanwhile, not under nothing
  assert.deepEqual({ ...readingOf(lost.getSnapshot()).profile }, { ...DEFAULT_PROFILE });
});

await test('the agent is told too, on the reply that recorded it', () => {
  const board = emptyBoard();
  const r = applyOps(board, [{ op: 'profile', name: 'florr-13' }]);
  assert.deepEqual(r.errors, [], 'recorded, not refused: refusing would lose the log line');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /"florr-13", which this spiega does not have/);
  assert.deepEqual(board.profile, { name: 'florr-13' });
  assert.deepEqual(applyOps(emptyBoard(), [{ op: 'profile', name: 'floor-13' }]).warnings, []);
});

await test('a URL that cannot be honoured is a banner, and never a silent default', () => {
  for (const [search, said] of [
    ['?profile=nope', /\?profile=nope, which this spiega does not have \(it has: default, floor-13, small-screen, wide-screen\) — ignored, the board's own profile is used instead/],
    ['?reading.pad=lots', /\?reading\.pad=lots, which is not a number — pad keeps the profile's own value and the rest of the URL's values apply/],
    ['?reading.pad=', /\?reading\.pad=, which is not a number/],
    ['?reading.pad=-3', /\?reading\.pad=-3, which must be between 0 and 500/],
    ['?reading.nonsense=1', /\?reading\.nonsense, which is not a field.*ignored/],
    ['?profile=__proto__', /does not have/],
  ]) {
    const model = store(drawn(), { search }).getSnapshot();
    assert.match(readingWarning(model) ?? '', said, search);
    assert.ok(renderBoard(store(drawn(), { search })).includes('id="reading"'), `${search} reaches the page`);
  }
  assert.equal(readingWarning(store(drawn(), { search: '?profile=floor-13&reading.pad=60' }).getSnapshot()), null);
  assert.equal(readingBanner([]), null);
  // An unknown name: nothing in it is honoured, and the banner says the board is shown under the default.
  const unknown = readingBanner(resolveProfile({ name: 'florr-13' }).problems);
  assert.equal(unknown, 'this board asks for the reading profile "florr-13", which this spiega does not have (it has: default, floor-13, small-screen, wide-screen) — showing it with the default profile instead');
  // A bad value in an override: the field and the value are named, that field falls back, the rest applies.
  const bad = resolveProfile({ name: 'floor-13', values: { pad: 9999, textFloor: 14 } });
  assert.equal(bad.profile.textFloor, 14, 'the rest of the override applies');
  assert.equal(bad.profile.pad, PROFILES['floor-13'].pad, 'the bad field falls back');
  assert.equal(readingBanner(bad.problems),
    `this board sets reading.pad to 9999, which must be between 0 and 500 — pad uses the floor-13 value (${PROFILES['floor-13'].pad}) and the rest of the values apply`);
  assert.ok(!/default profile instead/.test(readingBanner(bad.problems)), 'a bad value is not an unknown name');
  // names that are properties of every object are still not profiles
  for (const name of ['constructor', 'toString', '__proto__']) {
    assert.equal(reading.knownProfile(name), false, name);
  }
});

/* ---------- a viewer's URL steers their camera and not the audit ---------- */

await test('a URL override reaches the camera and does not reach the audit', () => {
  const ops = [{ op: 'node', id: 'gw', label: 'Gateway' }, { op: 'node', id: 'api', label: 'API' }, { op: 'node', id: 'db', label: 'DB' },
    { op: 'edge', from: 'gw', to: 'api' }, { op: 'edge', from: 'api', to: 'db' }, { op: 'step', edge: 'api>db', step: 'write' },
    { op: 'profile', name: 'floor-13' }];
  const framed = search => {
    const s = store(ops, { search, stage: { w: 400, h: 300 }, following: true });
    s.dispatch({ type: 'layoutMeasured', canvas: { w: 1600, h: 300 }, offset: { x: 0, y: 0 }, boxes: {
      gw: { x: 20, y: 80, w: 120, h: 60 }, api: { x: 700, y: 80, w: 120, h: 60 }, db: { x: 1400, y: 80, w: 120, h: 60 } } });
    s.dispatch({ type: 'zoom', factor: 4, origin: { x: 0, y: 0 } });
    s.dispatch({ type: 'focusStep', step: 0 });
    return s.getSnapshot();
  };
  const plain = framed(''), roomy = framed('?reading.pad=140&reading.spare=140');
  assert.notDeepEqual(roomy.camera.view, plain.camera.view, 'more room round the subject: the camera went elsewhere');
  assert.equal(readingOf(roomy).profile.pad, 140);
  assert.equal(readingOf(plain).profile.pad, 30);

  // The board's own record is untouched by the URL, and that record is all the
  // audit is ever handed: the server has no URL, and `auditBoard` resolves the
  // board's profile alone.
  assert.deepEqual(roomy.board.profile.name, 'floor-13');
  assert.deepEqual(roomy.board.profile, plain.board.profile);
  const viewer = parseViewer('?reading.textFloor=5&profile=small-screen');
  assert.equal(viewerProfile(roomy.board.profile, viewer).profile.textFloor, 5, 'the viewer reads under 5');
  assert.equal(resolveProfile(roomy.board.profile).profile.textFloor, 13, 'the audit still judges by 13');
  const wide = renderSVG(boardOf(THREE_HOPS), { margin: 16 });
  assert.deepEqual(
    audit({ nodes: [] }, wide, resolveProfile(roomy.board.profile).profile).small,
    audit({ nodes: [] }, wide, resolveProfile(plain.board.profile).profile).small,
    'what the audit finds is a function of the board\'s profile alone',
  );
});

await test('a URL profile replaces the board\'s numbers, and a field is set on top of them', () => {
  const record = { name: 'floor-13', values: { ...PROFILES['floor-13'] } };
  assert.equal(viewerProfile(record, parseViewer('')).profile.textFloor, 13);
  const other = viewerProfile(record, parseViewer('?profile=small-screen'));
  assert.equal(other.profile.textFloor, 12, 'the board\'s 13 does not leak into another profile');
  assert.equal(other.profile.viewW, 1280);
  assert.equal(other.name, 'small-screen');
  const both = viewerProfile(record, parseViewer('?profile=small-screen&reading.pad=45'));
  assert.deepEqual([both.profile.viewW, both.profile.pad], [1280, 45]);
});

/* ---------- the profile travels: state, log, export, replay, restore ---------- */

await test('a profile is recorded with its numbers, in the state and in the log', () => {
  const board = emptyBoard();
  applyOps(board, [{ op: 'profile', name: 'floor-13' }]);
  assert.equal(board.profile.name, 'floor-13');
  assert.deepEqual(board.profile.values, { ...PROFILES['floor-13'] }, 'the numbers the name stood for');
  const entry = board.log.find(e => e.op === 'profile');
  assert.deepEqual(entry.values, board.profile.values, 'the log line carries them too, not just the name');
  // a partial record is completed from the named preset
  const partial = emptyBoard();
  applyOps(partial, [{ op: 'profile', name: 'floor-13', values: { pad: 50 } }]);
  assert.deepEqual([partial.profile.values.pad, partial.profile.values.textFloor], [50, 13]);
});

await test('the recorded numbers govern, not whatever the preset has become', () => {
  const retuned = resolveProfile({ name: 'floor-13', values: { ...PROFILES['floor-13'], textFloor: 14 } });
  assert.equal(retuned.profile.textFloor, 14, 'a log is read under the numbers it was made with');
  assert.deepEqual(retuned.problems, []);
  const custom = resolveProfile({ name: 'mine', values: { textFloor: 11 } });
  assert.deepEqual(custom.problems, [], 'a name this build has no preset for is a label when the numbers came with it');
  assert.equal(custom.profile.textFloor, 11);
  const bad = resolveProfile({ name: 'default', values: { textFloor: 'big', wat: 1, pad: 9999 } });
  assert.equal(bad.problems.length, 3, 'a value that is out of range or not a field is each said');
  assert.equal(bad.profile.textFloor, 12);
});

await test('an export records the profile, and the page opens under it', () => {
  const board = boardOf(THREE_HOPS);
  applyOps(board, [{ op: 'profile', name: 'small-screen' }]);
  const html = exportHTML(board);
  const config = JSON.parse(html.match(/window\.__SPIEGA_EXPORT__=(.*?)<\/script>/s)[1].replace(/\\u003c/g, '<'));
  assert.equal(config.board.profile.name, 'small-screen');
  assert.equal(config.board.profile.values.viewW, 1280);
  // and a page built from that state reads under it
  const opened = createFixtureStore({ board: config.board, init: { exported: true } });
  assert.equal(readingOf(opened.getSnapshot()).profile.viewW, 1280);
  assert.equal(readingOf(opened.getSnapshot()).name, 'small-screen');
  // a board that never chose records nothing, as it never did
  assert.ok(!('profile' in JSON.parse(exportHTML(boardOf(THREE_HOPS)).match(/__SPIEGA_EXPORT__=(.*?)<\/script>/s)[1]).board));
});

await test('a replay carries the profile', () => {
  const board = boardOf(THREE_HOPS);
  applyOps(board, [{ op: 'profile', name: 'floor-13' }, { op: 'say', text: 'after' }]);
  const replayed = emptyBoard();
  const r = applyOps(replayed, board.log.map(({ at, ...op }) => op));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(replayed.profile, board.profile);
  // the page's own replay copies the board it walks, and must not drop it
  const model = createFixtureStore({ board }).getSnapshot();
  assert.deepEqual(model.board.profile, board.profile);
});

await test('compaction keeps the profile, and a clear does not lose it', () => {
  const board = boardOf(THREE_HOPS);
  applyOps(board, [{ op: 'profile', name: 'floor-13' }]);
  const rebuilt = emptyBoard();
  applyOps(rebuilt, boardOps(board));
  assert.deepEqual(rebuilt.profile, board.profile, 'a compacted log would otherwise forget how the board is read');
  applyOps(board, [{ op: 'clear' }]);
  assert.equal(board.profile.name, 'floor-13', 'a profile is how the board is viewed, not what is on it');
  assert.equal(applyOp(emptyBoard(), { op: 'amend', chapter: 1, ops: { op: 'profile', name: 'default' } }).ok, false,
    'it is about the whole explanation, so not amendable');
});

await test('a log with no profile recorded restores as the default', () => {
  const file = path.join(HOME, 'old.jsonl');
  fs.writeFileSync(file, [
    { op: 'title', text: 'written long ago' }, { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b', label: 'calls' },
  ].map(o => JSON.stringify(o)).join('\n') + '\n');
  const { board, refused } = restoreBoard(file);
  assert.deepEqual(refused, []);
  assert.equal(board.profile, undefined, 'nothing is invented for a board that never chose');
  const read = resolveProfile(board.profile);
  assert.equal(read.name, 'default');
  assert.deepEqual({ ...read.profile }, { ...DEFAULT_PROFILE });
  assert.deepEqual(read.problems, []);
});

await test('the log on disk carries the profile, and the board restores under it', async () => {
  const s = await listen('on-disk', { persist: true });
  try {
    const r = await post(s.U, { ops: [{ op: 'node', id: 'a', label: 'A' }, { op: 'profile', name: 'wide-screen' }] });
    assert.equal(r.ok, true);
    await s.app.flush();
    const lines = fs.readFileSync(boardFile('on-disk'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const line = lines.find(l => l.op === 'profile');
    assert.equal(line.name, 'wide-screen');
    assert.equal(line.values.viewW, 1920, 'the file says what the name stood for');
    assert.equal(restoreBoard(boardFile('on-disk')).board.profile.name, 'wide-screen');
    assert.equal((await fetch(s.U + '/state').then(r => r.json())).profile.name, 'wide-screen', 'and the page is handed it');
  } finally { await s.close(); }
});

/* ---------- opening a board under one ---------- */

await test('opening a board under a profile records it, and an unknown name opens nothing', async () => {
  const s = await listen('opened');
  try {
    const refused = await chooseProfile(s.U, 'florr-13');
    assert.equal(refused.ok, false);
    assert.match(refused.error, /unknown reading profile "florr-13": the profiles are default, floor-13, small-screen, wide-screen; nothing was opened\./);
    assert.equal((await fetch(s.U + '/state').then(r => r.json())).profile, undefined, 'a refused name leaves the board as it was');

    const chosen = await chooseProfile(s.U, 'floor-13');
    assert.deepEqual(chosen, { ok: true, warnings: [] });
    const state = await fetch(s.U + '/state').then(r => r.json());
    assert.equal(state.profile.name, 'floor-13');
    assert.equal(state.profile.values.textFloor, 13);
  } finally { await s.close(); }
});

await test('the command line takes --profile, refuses a bad name before opening, and the MCP tool offers it', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const env = { ...process.env, HOME, USERPROFILE: HOME, SPIEGA_BOARD: 'cli-profile' };
  const help = spawnSync(process.execPath, [cli, 'open', '--help'], { encoding: 'utf8', env });
  assert.match(help.stdout, /--profile NAME/);
  const bad = spawnSync(process.execPath, [cli, 'open', '--profile', 'florr-13', '--tab'], { encoding: 'utf8', env, timeout: 60000 });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown reading profile "florr-13"/);
  assert.match(bad.stderr, /nothing was opened/);
  spawnSync(process.execPath, [cli, 'stop', '--all'], { encoding: 'utf8', env });

  // the tool an agent sees, asked the way a client asks
  const mcp = spawnSync(process.execPath, [fileURLToPath(new URL('../src/mcp/server.js', import.meta.url))], {
    encoding: 'utf8', env, timeout: 30000,
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
  });
  const listed = JSON.parse(mcp.stdout.split('\n').find(l => l.includes('"tools"'))).result.tools;
  const open = listed.find(t => t.name === 'board_open');
  assert.equal(open.inputSchema.properties.profile.type, 'string', 'board_open takes a profile');
  assert.match(open.inputSchema.properties.profile.description, /floor-13/);
  const draw = JSON.stringify(listed.find(t => t.name === 'board_draw').inputSchema);
  assert.ok(!draw.includes('"profile"'), 'and board_draw does not advertise the op a second time');
});

/* ---------- spiega compare ---------- */

await test('compare frames the board under each profile, with the numbers that decide it', () => {
  const board = boardOf(THREE_HOPS);
  const { panels } = compare(board, ['default', 'floor-13']);
  const [d, f] = panels;
  assert.equal(d.name, 'default');
  assert.deepEqual(d.viewport, { w: 1440, h: 900 });
  // The audit and compare now share the page's fit arithmetic (32px side
  // margin, 86px with a flow strip), so both report 11.3 px at 84%.
  assert.ok(Math.abs(d.labelPx - 11.3) < 0.1, `labels land at ${d.labelPx}: 13.5 at the page's fit of 84%`);
  const audited = audit(board, renderSVG(board, { margin: 18, active: board.active, hand: false }));
  assert.equal(audited.small.fit, d.k, 'audit and compare compute the exact same fit scale');
  assert.equal(audited.small.below[0].px.toFixed(1), d.labelPx.toFixed(1), 'audit and compare agree on label px');
  assert.equal(d.reads, false, 'under the floor of 12');
  assert.equal(d.inView, true);
  assert.equal(f.profile.textFloor, 13);
  assert.equal(f.labelPx, d.labelPx, 'same viewport, same fit: only the floor moved');
  assert.equal(f.reads, false);
  assert.ok(d.needs.w > 1440, 'and it says the pane the floor would take');
  // a viewport given for all of them
  const big = compare(board, ['default', 'small-screen'], { w: 1920, h: 1080 }).panels;
  assert.ok(big.every(p => p.viewport.w === 1920));
  assert.ok(big[0].labelPx > d.labelPx, 'a bigger viewport lands the lettering bigger');
  // and each profile in its own screen when none is given
  assert.deepEqual(compare(board, ['small-screen']).panels[0].viewport, { w: 1280, h: 720 });
});

await test('the compare page is one static file with a panel per profile', () => {
  const html = compareHTML(boardOf(THREE_HOPS), ['default', 'floor-13']);
  assert.ok(!/<script/i.test(html), 'no script: it opens off disk and says the same thing every time');
  assert.ok(!/(?:src|href)="https?:/.test(html), 'and fetches nothing');
  assert.equal(html.split('class="panel ').length - 1, 2);
  assert.equal(html.split('<svg ').length - 1, 2, 'the board drawn once per panel');
  // true size: stacked, each in a dashed frame of its viewport's px, no shrinking
  assert.match(html, /Set browser zoom to 100% \(⌘0\); sizes are true only then\./);
  assert.equal(html.split('scale(').length - 1, 2, 'the board\'s own fit per panel and no scale on top of it');
  assert.equal(html.split('class="frame" style="width:1440px;height:900px"').length - 1, 2, 'a frame of the viewport\'s own size');
  assert.ok(!/class="stage"|class="row"/.test(html), 'panels are not shrunk to share a row');
  assert.match(html, /\.frame\{[^}]*outline:2px dashed[^}]*overflow-x:auto/, 'overflow is visible as overflow');
  assert.ok(!/\.panel\{[^}]*(?:float|inline|flex)/.test(html), 'stacked');
  assert.match(html, /box labels<\/dt><dd>11\.3 px \(floor 12\)/);
  assert.match(html, /box labels<\/dt><dd>11\.3 px \(floor 13\)/);
  assert.match(html, /fits, under the floor/);
  assert.throws(() => compareHTML(boardOf(THREE_HOPS), ['default', 'florr-13']),
    /unknown reading profile "florr-13": the profiles are default, floor-13, small-screen, wide-screen/);
});

await test('spiega compare writes the page, and refuses a name it does not know', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const env = { ...process.env, HOME, USERPROFILE: HOME };
  const out = path.join(HOME, 'compare.html');
  const ok = spawnSync(process.execPath, [cli, 'compare', path.join(ROOT, THREE_HOPS), '--profiles', 'default,floor-13',
    '--viewport', '1280x800', '-o', out], { encoding: 'utf8', env });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), out);
  assert.match(fs.readFileSync(out, 'utf8'), /<dt>viewport<\/dt><dd>1280×800<\/dd>/);
  const bad = spawnSync(process.execPath, [cli, 'compare', path.join(ROOT, THREE_HOPS), '--profiles', 'default,florr-13'],
    { encoding: 'utf8', env });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown reading profile "florr-13"/);
  const none = spawnSync(process.execPath, [cli, 'compare', path.join(ROOT, THREE_HOPS)], { encoding: 'utf8', env });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /--profiles/);
  const help = spawnSync(process.execPath, [cli, 'compare', '--help'], { encoding: 'utf8', env });
  assert.match(help.stdout, /--profiles A,B/);
});

console.log(`\n${n} passed`);
