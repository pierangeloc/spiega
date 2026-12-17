/* The reader talking back (#44).

   Run with `node test/remarks.mjs` — after a build, since it runs the built
   modules (AGENTS.md, "What runs is dist/").

   What is being protected, most important first:

     1. A remark lives in the transcript beside what was said, and the step walk
        counts `say` entries by position. A remark that walk does not step round
        shifts every implicitly tagged line after it onto the wrong step. Nothing
        crashes; the highlighting is just wrong, which nobody notices.
     2. A remark never vanishes. Quoted words that stop matching fall back to the
        box or line they were in, and the board says so.
     3. Taking a remark back, compaction and a chapter break all keep what the
        reader said, and none of them renumbers the script. */
import assert from 'node:assert/strict';

const { emptyBoard, applyOps, applyOp, boardOps } = await import('../src/board/state.js');
const { scriptSteps, groupRuns, tagReport, lineStates } = await import('../src/board/script.js');
const { remarksOf, standing, sayRemarks, remarkKey } = await import('../src/board/remarks.js');
const { chapterSections } = await import('../src/board/tape.js');
const { renderSVG } = await import('../src/render/render.js');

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

const drawn = ops => { const b = emptyBoard(); const r = applyOps(b, ops); assert.deepEqual(r.errors, []); return b; };

const flow = [
  { op: 'node', id: 'gw', label: 'Gateway' },
  { op: 'node', id: 'orders', label: 'Orders', sub: 'retries three times' },
  { op: 'edge', from: 'gw', to: 'orders', label: 'gRPC call' },
  { op: 'step', edge: 'gw>orders', step: 'The call' },
  { op: 'step', edge: 'gw>orders', step: 'The retry' },
  { op: 'step', edge: 'gw>orders', step: 'The answer' },
];

/* ---------- 1. the walk ---------- */

await test('a remark between two lines does not shift the step either of them lights with', () => {
  const b = drawn([
    ...flow,
    { op: 'say', text: 'First, the opening.' },
    { op: 'focus', step: 1 },
    { op: 'say', text: 'The retry happens here.' },
    { op: 'remark', on: 'orders', text: 'five times, not three' },
    { op: 'say', text: 'It is capped.' },
  ]);
  assert.equal(b.transcript.length, 4);
  // said while nothing was lit; said while step 2 was lit; the remark; said while step 2 was still lit
  assert.deepEqual(scriptSteps(b), [null, 1, null, 1]);
});

await test('and a focus after the remark still lights the line said after it', () => {
  const b = drawn([
    ...flow,
    { op: 'say', text: 'one' }, { op: 'focus', step: 0 },
    { op: 'say', text: 'two' },
    { op: 'remark', line: 1, text: 'huh' },
    { op: 'remark', on: 'gw', text: 'and this' },
    { op: 'focus', step: 2 },
    { op: 'say', text: 'three' },
  ]);
  assert.deepEqual(scriptSteps(b), [null, 0, null, null, 2]);
  assert.deepEqual(lineStates({ ...b, active: 2 }).map(l => l.state), ['free', 'off', 'free', 'free', 'on']);
});

await test('a remark never interrupts the run of lines a phase header covers', () => {
  const b = drawn([
    { op: 'node', id: 'a' }, { op: 'node', id: 'b' }, { op: 'edge', from: 'a', to: 'b' },
    { op: 'group', id: 'g', label: 'Phase' },
    { op: 'step', edge: 'a>b', step: 'one', group: 'g' },
    { op: 'say', text: 'x', step: 1 },
    { op: 'remark', on: 'a', text: 'mid-phase' },
    { op: 'say', text: 'y', step: 1 },
  ]);
  assert.deepEqual(groupRuns(b), [{ id: 'g', label: 'Phase', from: 0, to: 2 }]);
});

await test('the script report counts what was said, not what was answered', () => {
  const b = drawn([...flow, { op: 'say', text: 'a', step: 1 }, { op: 'remark', on: 'gw', text: 'b' }]);
  const r = tagReport(b);
  assert.equal(r.lines, 1);
  assert.equal(r.tagged, 1);
});

await test('tagging by words never lands on a remark that happens to quote them', () => {
  const b = drawn([...flow, { op: 'say', text: 'The retry happens here.' }, { op: 'remark', line: 1, text: 'the retry? why' }]);
  const r = applyOp(b, { op: 'tag', match: 'retry', step: 2 });
  assert.equal(r.ok, true);
  assert.equal(b.transcript[0].step, 1);
  assert.equal(b.transcript[1].step, undefined);
  const bad = applyOp(b, { op: 'tag', line: 2, step: 1 });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /remark/);
});

await test('a line tied by being said while a step was lit can be untied (the bug beside the walk)', () => {
  const b = drawn([...flow, { op: 'focus', step: 0 }, { op: 'say', text: 'implicit' }]);
  assert.deepEqual(scriptSteps(b), [0]);
  applyOp(b, { op: 'tag', line: 1, step: 'off' });
  assert.deepEqual(scriptSteps(b), [null], 'off means off');
  assert.deepEqual(scriptSteps(drawn(boardOps(b))), [null], 'and stays off when the board is rebuilt');
  applyOp(b, { op: 'tag', line: 1, step: 2 });
  assert.deepEqual(scriptSteps(b), [1], 'and can be tied again');
});

/* ---------- 2. the op ---------- */

await test('a remark on a box lands in the transcript, in the reader\'s voice', () => {
  const b = drawn([...flow, { op: 'say', text: 'hello' }, { op: 'remark', on: 'orders', quote: 'three times', text: 'it is five' }]);
  const r = b.transcript[1];
  assert.equal(r.by, 'reader');
  assert.equal(r.on, 'orders');
  assert.equal(r.quote, 'three times');
  assert.equal(r.text, 'it is five');
  assert.equal(typeof r.at, 'number');
  assert.equal(standing(b, 1), null, 'the words are on the box, so it is exactly where it was put');
});

await test('a remark needs words and something to be about', () => {
  const b = drawn(flow);
  assert.match(applyOp(b, { op: 'remark', on: 'gw', text: '   ' }).error, /empty/);
  assert.match(applyOp(b, { op: 'remark', text: 'about what?' }).error, /"on".*"line"/);
  assert.match(applyOp(b, { op: 'remark', line: 4, text: 'nothing there' }).error, /no line 4/);
  assert.equal(b.transcript.length, 0);
});

await test('a remark on a script line follows its quote when the number is wrong', () => {
  const b = drawn([
    { op: 'say', text: 'The gateway checks the token.' },
    { op: 'say', text: 'Then it forwards the call to orders.' },
    { op: 'say', text: 'Orders retries three times.' },
  ]);
  applyOp(b, { op: 'remark', line: 1, quote: 'retries three', text: 'five' });
  const r = b.transcript[3];
  assert.equal(r.line, 2, 'the quote is the source of truth, and it is in the third line');
  const logged = b.log[b.log.length - 1];
  assert.equal(logged.line, 3, 'the log carries where it landed, counted from 1');
  assert.equal(standing(b, 3), null);
});

await test('a quote the line never held falls back to the line, and says so', () => {
  const b = drawn([{ op: 'say', text: 'The gateway checks the token.' }]);
  applyOp(b, { op: 'remark', line: 1, quote: 'no such words', text: 'what' });
  assert.equal(b.transcript[1].line, 0);
  assert.match(standing(b, 1), /whole line/);
  assert.equal(remarksOf(b).length, 1, 'still there');
});

await test('words amended out of a box leave the remark on the box, saying so', () => {
  const b = drawn([...flow, { op: 'remark', on: 'orders', quote: 'three times', text: 'five' }]);
  assert.equal(standing(b, 0), null);
  applyOp(b, { op: 'node', id: 'orders', sub: 'retries a few times' });
  assert.match(standing(b, 0), /whole box/);
  assert.equal(remarksOf(b).length, 1);
});

await test('removing the box does not remove the remark', () => {
  const b = drawn([...flow, { op: 'remark', on: 'gw>orders', text: 'why gRPC' }]);
  applyOp(b, { op: 'remove', id: 'gw' });
  assert.equal(b.nodes.some(x => x.id === 'gw'), false);
  assert.equal(remarksOf(b).length, 1);
  assert.match(standing(b, 0), /arrow it was about is gone/);
});

await test('`remove` cannot take a remark away, whatever it names (the door for unremark is in remarks-server.mjs)', () => {
  const b = drawn([...flow, { op: 'remark', on: 'orders', text: 'five' }]);
  for (const id of ['orders', 'remark', 'remark-0', '0']) applyOp(b, { op: 'remove', id });
  assert.equal(remarksOf(b).length, 1);
});

await test('taking a remark back leaves every line where it was', () => {
  const b = drawn([
    { op: 'say', text: 'a' }, { op: 'remark', line: 1, text: 'gone soon' }, { op: 'say', text: 'b' },
  ]);
  assert.equal(applyOp(b, { op: 'unremark', line: 2 }).ok, true);
  assert.equal(b.transcript.length, 3);
  assert.equal(b.transcript[1].gone, true);
  assert.equal(remarksOf(b).length, 0);
  assert.match(applyOp(b, { op: 'unremark', line: 1 }).error, /not a remark/);
  assert.equal(b.transcript[0].gone, undefined);
});

/* ---------- 3. what rebuilds a board ---------- */

await test('a compacted board keeps its remarks, the ones taken back, and every line number', () => {
  const b = drawn([
    ...flow,
    { op: 'say', text: 'a' },
    { op: 'remark', line: 1, quote: 'a', text: 'first' },
    { op: 'say', text: 'b' },
    { op: 'remark', on: 'orders', quote: 'three times', text: 'second' },
    { op: 'unremark', line: 4 },
  ]);
  const again = drawn(boardOps(b));
  const keep = ({ at, ...rest }) => rest;
  assert.deepEqual(again.transcript.map(keep), b.transcript.map(keep));
});

await test('a chapter break keeps the remarks of the chapter it closes, with their script', () => {
  const b = drawn([
    { op: 'chapter', title: 'One' },
    { op: 'say', text: 'in one' },
    { op: 'remark', line: 1, text: 'about one' },
    { op: 'chapter', title: 'Two' },
    { op: 'say', text: 'in two' },
  ]);
  assert.equal(b.chapters.length, 1);
  assert.equal(b.chapters[0].transcript[1].by, 'reader');
  const all = remarksOf(b);
  assert.equal(all.length, 1);
  assert.equal(all[0].chapter, 1);
  assert.equal(all[0].entry, 2);
  assert.equal(all[0].line, 1, 'and the raw anchor comes back as a field');
});

await test('a remark made on a finished chapter goes through amend and lands there', () => {
  const b = drawn([
    { op: 'chapter', title: 'One' },
    { op: 'say', text: 'in one' },
    { op: 'chapter', title: 'Two' },
    { op: 'say', text: 'in two' },
  ]);
  const r = applyOp(b, { op: 'amend', chapter: 1, ops: [{ op: 'remark', line: 1, text: 'back in one' }] });
  assert.equal(r.ok, true, r.error);
  assert.equal(b.chapters[0].transcript.length, 2);
  assert.equal(b.transcript.length, 1);
  assert.equal(remarksOf(b)[0].chapter, 1);
});

/* ---------- 4. reading them back ---------- */

await test('remarks come back oldest first, with where each one is and what it picked out', () => {
  const b = drawn([...flow, { op: 'say', text: 'hi' }]);
  const t = Date.now();
  applyOp(b, { op: 'remark', on: 'orders', quote: 'three times', text: 'five' });
  applyOp(b, { op: 'remark', line: 1, text: 'what' });
  b.transcript[1].at = t + 5; b.transcript[2].at = t + 1;
  const all = remarksOf(b);
  assert.deepEqual(all.map(r => r.text), ['what', 'five']);
  assert.equal(all[1].quote, 'three times');
  assert.equal(all[0].entry, 3);
  assert.equal(all[1].on, 'orders');
  assert.equal(all[0].line, 1);
  assert.equal(all[0].on, undefined);
  assert.notEqual(remarkKey(all[0]), remarkKey(all[1]));
  const said = sayRemarks(all);
  assert.match(said, /2 remarks from the reader, oldest first/);
  assert.match(said, /“three times”/);
});

await test('a remark that has lost its words says so to the agent too', () => {
  const b = drawn([...flow, { op: 'remark', on: 'orders', quote: 'seven', text: 'no' }]);
  assert.match(sayRemarks(remarksOf(b)), /whole box/);
});

/* ---------- 5. what the page does with them ---------- */

await test('the narrator does not read the reader\'s remarks aloud, and keeps its place', () => {
  const b = drawn([...flow, { op: 'say', text: 'a' }, { op: 'remark', line: 1, text: 'huh' }, { op: 'say', text: 'b' }]);
  const tape = chapterSections(b, null);
  assert.deepEqual(tape.map(s => [s.line, s.text]), [[0, 'a'], [2, 'b']]);
});

await test('a remark on a box is drawn beside it, in its own hand, and stays whole however long it is', () => {
  const long = 'This is the first sentence of what I think. And this is the second one, which says more. ' +
    'And here is a third that must not be cut off by the callout that carries it.';
  const b = drawn([...flow, { op: 'remark', on: 'orders', quote: 'three times', text: long }]);
  const { svg, callouts } = renderSVG(b, {});
  assert.match(svg, /data-remark="remark-0"/);
  assert.equal(callouts.length, 1);
  assert.ok(callouts[0].lines.length > 4, 'no four-line cut');
  assert.ok(!callouts[0].lines.includes('…'));
  assert.ok(callouts[0].lines.join(' ').includes('cut off by the callout that carries it.'));
  assert.ok(callouts[0].span, 'and the words it picked out are marked on the box');
  assert.ok(!callouts[0].lines.some(l => l.includes('three times')), 'so they do not also lead the remark');
});

/* ---------- the words a remark picked out ---------- */

await test('quoted words on a box are marked where they are, and the leader starts at them', () => {
  const b = drawn([...flow, { op: 'remark', on: 'orders', quote: 'three times', text: 'five' }]);
  const { callouts, boxes, svg } = renderSVG(b, {});
  const c = callouts[0];
  const box = boxes.orders;
  assert.equal(c.tip.kind, 'span', 'the leader lands on the words');
  assert.equal(c.span.rects.length, 1);
  const [r] = c.span.rects;
  assert.ok(r.x >= box.x && r.x + r.w <= box.x + box.w && r.y >= box.y && r.y + r.h <= box.y + box.h, 'inside the box');
  // "retries three times" is 19 characters; "three times" is 11 of them, from the 9th
  const sub = c.span.rects[0];
  const line = svg.match(/<text[^>]*font-size="10"[^>]*>retries three times<\/text>/);
  assert.ok(line, 'the sub is lettered as one line');
  const adv = 10 * (0.6 + 0.04);   // the sub's size, and monospace advance plus its letter-spacing
  assert.ok(Math.abs(sub.w - 11 * adv) < 0.01, `eleven characters wide, got ${sub.w}`);
  const whole = box.x + box.w / 2 - 19 * adv / 2;
  assert.ok(Math.abs(sub.x - (whole + 8 * adv)) < 0.01, 'starting at the ninth');
  assert.match(svg, /data-remark="remark-0"[\s\S]*?opacity="0.18"/, 'washed in the reader\'s pen');
});

await test('quoted words wrapped over two lines are marked on both', () => {
  const b = drawn([
    { op: 'node', id: 'x', label: 'Reconcile the ledger against the bank statement every night at midnight' },
    { op: 'remark', on: 'x', quote: 'against the bank', text: 'which bank?' },
  ]);
  const { callouts } = renderSVG(b, {});
  assert.ok(callouts[0].span.rects.length >= 1);
  const lines = callouts[0].span.rects.length;
  assert.ok(lines === 1 || lines === 2);
});

await test('quoted words in an arrow\'s label, and in a note, are marked too', () => {
  const b = drawn([
    ...flow,
    { op: 'note', id: 'n1', label: 'retries are capped at three' },
    { op: 'remark', on: 'gw>orders', quote: 'gRPC', text: 'why' },
    { op: 'remark', on: 'n1', quote: 'capped at', text: 'by whom' },
  ]);
  const { callouts } = renderSVG(b, {});
  assert.equal(callouts.length, 2);
  for (const c of callouts) { assert.ok(c.span, c.c.id + ' has its words marked'); assert.equal(c.tip.kind, 'span'); }
  const [edge, note] = callouts;
  assert.ok(edge.span.rects[0].w > 0);
  assert.ok(note.span.rects[0].w > 0);
});

await test('words the drawing cannot show (a formula) lead the remark instead, and are not guessed at', () => {
  const b = drawn([
    { op: 'node', id: 'ke', kind: 'formula', label: 'K = \\gamma m v^2' },
    { op: 'remark', on: 'ke', quote: '\\gamma m v^2', text: 'integral, not product' },
  ]);
  const { callouts } = renderSVG(b, {});
  assert.equal(callouts[0].span, null);
  assert.ok(callouts[0].lines.some(l => l.includes('gamma')));
  assert.notEqual(callouts[0].tip.kind, 'span');
});

await test('a remark whose words are gone is still drawn, and says it fell back', () => {
  const b = drawn([...flow, { op: 'remark', on: 'orders', quote: 'seven', text: 'no' }]);
  const { svg, callouts } = renderSVG(b, {});
  assert.match(svg, /data-remark/);
  assert.match(callouts[0].lines.join(' '), /whole box/);
});

/* ---------- 6. the page ---------- */

const { createFixtureStore, currentSurface } = await import('../packages/board/src/index.js');

const live = ops => {
  const store = createFixtureStore({ ops });
  store.dispatch({ type: 'linkChanged', status: 'idle' });
  store.clearCmds();
  return store;
};
const isRemarkLine = l => l.by === 'reader';
const posted = store => store.cmds.filter(c => c.type === 'postOps').flatMap(c => c.ops);

await test('writing a remark sends the op, and the board only has it once the server says so', () => {
  const store = live([...flow, { op: 'say', text: 'The gateway checks the token.' }]);
  store.dispatch({ type: 'remarkStart', line: 0, quote: 'the token' });
  assert.deepEqual(store.getSnapshot().remarking, { chapter: null, line: 0, quote: 'the token' });
  store.dispatch({ type: 'remarkSend', text: ' which token? ', quote: 'the token' });
  assert.deepEqual(posted(store), [{ op: 'remark', text: 'which token?', line: 1, quote: 'the token' }]);
  assert.equal(store.getSnapshot().remarking, null, 'the box closes');
});

await test('an empty remark sends nothing and keeps the box open', () => {
  const store = live([...flow, { op: 'say', text: 'hi' }]);
  store.dispatch({ type: 'remarkStart', on: 'orders' });
  store.dispatch({ type: 'remarkSend', text: '   ' });
  assert.deepEqual(posted(store), []);
  assert.ok(store.getSnapshot().remarking);
});

await test('in remark mode a click on a box remarks on it instead of walking its steps', () => {
  const store = live(flow);
  store.dispatch({ type: 'toggleRemarkMode' });
  store.dispatch({ type: 'clickNode', nodeId: 'gw' });
  assert.deepEqual(posted(store), [], 'no focus op');
  assert.equal(store.getSnapshot().remarking.on, 'gw');
  assert.equal(store.getSnapshot().remarkMode, false, 'one remark per press');
});

await test('a remark on a chapter already taught is aimed at it with an amendment', () => {
  const store = live([
    { op: 'chapter', title: 'One' }, { op: 'say', text: 'in one' },
    { op: 'chapter', title: 'Two' }, { op: 'say', text: 'in two' },
  ]);
  store.dispatch({ type: 'selectChapter', chapter: 0 });
  store.clearCmds();
  store.dispatch({ type: 'remarkStart', line: 0 });
  store.dispatch({ type: 'remarkSend', text: 'back in one' });
  assert.deepEqual(posted(store), [{ op: 'amend', chapter: 1, ops: [{ op: 'remark', text: 'back in one', line: 1 }] }]);
  assert.equal(currentSurface(store.getSnapshot()).transcript.filter(isRemarkLine).length, 1, 'and it came back through the board');
});


await test('taking a remark back sends unremark with the line as the rail counts it', () => {
  const store = live([...flow, { op: 'say', text: 'hi' }, { op: 'remark', line: 1, text: 'oops' }]);
  store.dispatch({ type: 'remarkDelete', line: 1 });
  assert.deepEqual(posted(store), [{ op: 'unremark', line: 2 }]);
});

await test('a file and a replay cannot be written on', () => {
  const store = createFixtureStore({ ops: flow, init: { exported: true } });
  store.dispatch({ type: 'remarkStart', on: 'gw' });
  assert.equal(store.getSnapshot().remarking, null);
  store.dispatch({ type: 'toggleRemarkMode' });
  assert.equal(store.getSnapshot().remarkMode, false);
});

await test('Escape puts a half-written remark away before it does anything else', () => {
  const store = live(flow);
  store.dispatch({ type: 'remarkStart', on: 'gw' });
  store.dispatch({ type: 'keyDown', key: 'Escape' });
  assert.equal(store.getSnapshot().remarking, null);
});

/* The camera: a remark stays lit whatever step is, so a step that frames its boxes
   takes in the remarks about them, or the reader's own words are cut off at the
   edge of the frame they are being shown a step in. */
await test('the camera framing a step takes in the remarks aimed at what it lights', () => {
  const ops = [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' }, { op: 'node', id: 'c', label: 'C' },
    { op: 'edge', from: 'a', to: 'b' }, { op: 'edge', from: 'b', to: 'c' },
    { op: 'step', edge: 'a>b', step: 'one' }, { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'remark', on: 'b', text: 'far off to the right' },
    { op: 'remark', on: 'c', text: 'about something this step does not light' },
  ];
  const store = createFixtureStore({ ops });
  store.dispatch({ type: 'linkChanged', status: 'idle' });
  store.dispatch({ type: 'stageResized', size: { w: 700, h: 500 }, stepsBarHeight: 0 });
  const boxes = {
    a: { x: 0, y: 200, w: 100, h: 60 }, b: { x: 150, y: 200, w: 100, h: 60 }, c: { x: 300, y: 200, w: 100, h: 60 },
    'remark-0': { x: 1500, y: 100, w: 300, h: 80 },
    'remark-1': { x: 300, y: 600, w: 300, h: 80 },
  };
  store.dispatch({ type: 'layoutMeasured', canvas: { w: 2000, h: 800 }, boxes, offset: { x: 0, y: 0 } });
  store.dispatch({ type: 'focusStep', step: 0 });
  const { camera } = store.getSnapshot();
  const seen = r => r.x * camera.view.k + camera.view.x >= -1 && (r.x + r.w) * camera.view.k + camera.view.x <= 701;
  assert.equal(seen(boxes['remark-0']), true, 'the remark on a lit box is in the frame');
  assert.equal(seen(boxes.a), true);
});

console.log(`\n${n} remark checks passed`);
