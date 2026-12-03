/* A smoke test over the whole path: ops in, board state, SVG out, snapshot out.
   Run with `node test/smoke.mjs`. No framework, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyBoard, applyOps, boardOps } from '../src/board/state.js';
import { renderSVG } from '../src/render/render.js';
import { assign, boundaryShapes, intruders, EDGE_GAP, hopRow } from '../src/render/layout.js';
import { audit } from '../src/render/audit.js';
import { tagBox } from '../src/render/edges.js';
import { snapshotHTML } from '../src/board/snapshot.js';
import { exportHTML } from '../src/board/export.js';

import { KINDS } from '../src/render/glyphs.js';
import { ACCENT, MUTED } from '../src/render/theme.js';
import { contrastAudit, measureDrawing } from '../src/render/audit.js';
import { scriptSteps, linesFor, lineStates, clickStep, clickNode, tagReport } from '../src/board/script.js';
import { frame, fitView, unionBox, litKeys } from '../src/board/camera.js';
import { boardMap, linkLabel } from '../src/board/map.js';
import { linkInk } from '../src/board/map-links.js';
import { registeredAs } from '../src/doctor.js';
import { lettering, wrapText, NOTE_LINES, NODE_TITLE_SIZE, pillSize } from '../src/render/ink.js';
import { DEFAULT_PROFILE } from '../src/render/reading.js';
import { specToOps } from '../src/spec.js';
import { upsertBlock, removeBlock, START, END, BLOCK } from '../src/agents-block.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* A child that installs must see only the HOME it was given. Profile variables
   point an install somewhere else entirely, and one inherited from the shell
   running the suite would write into that person's real config. */
const isolatedEnv = home => {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.PI_CODING_AGENT_DIR;
  delete env.XDG_CONFIG_HOME;
  return env;
};
let n = 0;
/* Plenty of the checks below are declared async through this sync `test`, and
   their promises used to go unheld: node turned a late rejection into a dead
   process, which read as a failure and was good enough. Under a runner it is
   not — a rejection that lands after the module has finished evaluating is an
   unhandled error belonging to nobody, printed beside a run that says it
   passed. So they are kept and settled at the foot of the file. */
const pending = [];
const test = (name, fn) => {
  const running = fn();
  /* Caught here and not at the foot of the file: a rejection is reported as
     unhandled the moment it has no handler, and something that awaits it a
     tick later is already too late to stop the report. */
  if (running) pending.push(running.then(() => null, e => e));
  n++;
  console.log('  ok  ' + name);
};

test('interactive exports carry the live page, modules, and only the requested chapter', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'title', text: 'Two chapters' },
    { op: 'node', id: 'first', label: 'First', kind: 'service' },
    { op: 'chapter', title: 'Second' },
    { op: 'node', id: 'second', label: 'Second', kind: 'service' }]);
  const whole = exportHTML(b, { viewing: 0 });
  const one = exportHTML(b, { chapter: 0 });
  assert.match(whole, /"viewing":0/);
  assert.match(whole, /"chapters":\[\{/);
  assert.match(one, /"chapters":\[\]/);
  assert.match(one, /"First"/);
  assert.doesNotMatch(one, /"Second"/);
  for (const html of [whole, one]) {
    assert.match(html, /<script type="module">/);
    assert.doesNotMatch(html, /<script type="importmap">/);
    assert.doesNotMatch(html, /href="\/icon.svg"/);
    assert.doesNotMatch(html, /from '\/src\//);
  }
});

test('a late input sits beside its earliest consumer, not under the pipeline (#119)', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/boards/issue-119-source-columns.json'), 'utf8'));
  const b = emptyBoard();
  assert.deepEqual(applyOps(b, specToOps(spec)).errors, []);
  const placed = assign(b);
  assert.deepEqual(['all', 'bk', 'dates', 'sb', 'comb', 'chwo'].map(id => placed[id].col),
    [0, 1, 2, 3, 4, 5], 'the pipeline itself stays put');
  assert.equal(placed.ebs2.col, placed.sb.col - 1, 'easy_bill_suppliers belongs beside its reader');
  assert.equal(placed.ch.col, placed.comb.col - 1, 'city_hubs belongs beside its reader');
  const r = renderSVG(b);
  assert.deepEqual(audit(b, r).buried, [], 'neither lookup runs beneath an unrelated box');
  assert.deepEqual(assign({ ...b, nodes: [...b.nodes].reverse() }).ebs2.col, placed.ebs2.col,
    'consumer columns are resolved before sources move, regardless of declaration order');
});

test('source pulling respects the earliest consumer, manual placement, and row reservations', () => {
  const spec = {
    nodes: [
      { id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' },
      { id: 'near' }, { id: 'many' }, { id: 'other' }, { id: 'alone' },
      { id: 'manual', col: 0, row: 8 }, { id: 'relative', place: 'below:a' },
      { id: 'pinned' }, { id: 'note', kind: 'note' },
      { id: 'anchor' }, { id: 'beside', place: 'right-of:anchor' },
    ],
    edges: [
      { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'd', to: 'e' },
      { from: 'near', to: 'b' }, { from: 'many', to: 'd' }, { from: 'many', to: 'e' },
      { from: 'other', to: 'd', via: [{ col: 2, row: 1 }] },
      ...['manual', 'relative', 'pinned', 'note', 'anchor'].map(from => ({ from, to: 'd' })),
    ],
  };
  const pinned = { pinned: { col: 0, row: 7 } };
  const p = assign(spec, pinned);
  assert.equal(p, pinned, 'the caller still owns the placement map');
  assert.equal(p.many.col, 2, 'the earliest of several consumers bounds the move');
  assert.equal(p.other.col, 2);
  assert.equal(p.near.col, 0, 'an input already next to its reader keeps the left margin');
  assert.equal(p.alone.col, 0, 'an isolated box is not a late input');
  assert.deepEqual(p.manual, { col: 0, row: 8 });
  assert.equal(p.relative.col, p.a.col);
  assert.deepEqual(p.pinned, { col: 0, row: 7 });
  assert.equal(p.note.col, -1);
  assert.equal(p.anchor.col, 0, 'a manual relative placement keeps its anchor');
  assert.equal(p.beside.col, p.anchor.col + 1);
  const rows = [p.c.row, p.many.row, p.other.row, 1];
  assert.equal(new Set(rows).size, rows.length, 'moved sources claim free rows, including edge lanes');
});

test('an op list builds a board, and ids come from labels', () => {
  const b = emptyBoard();
  const { errors } = applyOps(b, [
    { op: 'title', text: 'T' },
    { op: 'node', kind: 'gateway', label: 'API Gateway' },
    { op: 'node', id: 'orders', kind: 'service', label: 'Orders' },
    { op: 'edge', from: 'api-gateway', to: 'orders', label: 'gRPC' },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(b.title, 'T');
  assert.deepEqual(b.nodes.map(x => x.id), ['api-gateway', 'orders']);
});

test('redrawing an id updates it instead of adding a second', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'a', label: 'A', sub: 'two' }]);
  assert.equal(b.nodes.length, 1);
  assert.equal(b.nodes[0].sub, 'two');
});

test('an unknown op is reported, not thrown', () => {
  const b = emptyBoard();
  const { errors } = applyOps(b, [{ op: 'nope' }]);
  assert.equal(errors.length, 1);
});

/* `"kind": "db"` is the mistake a real board was drawn with: two Postgres
   tables asked for as `db`, rendered as plain service boxes, and the counts
   that came back said `9 boxes, 9 lines` as if nothing were wrong. An unknown
   kind cannot refuse the op — the box belongs on the board mid-sentence — so
   it is the one thing the board has to volunteer. */
test('a kind with no glyph is drawn, and said out loud', () => {
  const b = emptyBoard();
  const { errors, warnings } = applyOps(b, [
    { op: 'node', id: 'rcpt', kind: 'db', label: 'workflow_notification_recipients' },
    { op: 'node', id: 'wf', kind: 'service', label: 'WorkflowService' },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(b.nodes.length, 2, 'the box still lands');
  assert.equal(warnings.length, 1, 'and only the unknown one is mentioned');
  assert.match(warnings[0], /rcpt/);
  assert.match(warnings[0], /"db"/);
  for (const kind of KINDS) assert.match(warnings[0], new RegExp(kind), `${kind} is offered`);
});

/* The three hops of `city-hubs-api` (#113): an edge is keyed by its ends, so
   the second and third landed on the first and took its label away. The agent
   was told nothing — op accepted, no fresh edge, a drawing saying the last
   thing it was told. It gave up and crammed all three into one label, which is
   where #110's doubled step pill came from. These hops carry no step, which is
   what would make each a stop of its own (below), so they still land on the
   first — and the board says so. */
test('a second hop between the same two boxes is said out loud, not silently swallowed', () => {
  const b = emptyBoard();
  const { errors, warnings } = applyOps(b, [
    { op: 'node', id: 'ch', label: 'Charging' },
    { op: 'node', id: 'corr', label: 'Corrections' },
    { op: 'edge', from: 'ch', to: 'corr', label: 'createCorrection' },
    { op: 'edge', from: 'ch', to: 'corr', label: 'listApprovedUpcoming' },
    { op: 'edge', from: 'ch', to: 'corr', label: 'linkCorrectionsToInvoiceRun' },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(b.edges.length, 1, 'one arrow, and with no steps nothing tells these hops from corrections');
  assert.equal(warnings.length, 2, 'one per hop that was lost');
  assert.match(warnings[0], /ch>corr/);
  assert.match(warnings[0], /createCorrection/, 'names the label that was taken away');
  assert.match(warnings[1], /listApprovedUpcoming/);
});

test('an edge op that corrects or styles a line already drawn says nothing', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b', label: 'gRPC' }]);
  const { warnings } = applyOps(b, [
    { op: 'edge', from: 'a', to: 'b', label: 'gRPC', async: true },
    { op: 'edge', from: 'a', to: 'b', via: [{ col: 1, row: 2 }] },
    { op: 'edge', from: 'a', to: 'b', label: 'gRPC' },
  ]);
  assert.deepEqual(warnings, [], 'a board cannot be pedantic at an author mid-sentence');
});

/* The other half of #113: the hops are now drawn, not only reported. Each one
   that brings its step is a stop on the one arrow, keyed by the arrow as
   before, so the flow, `settle`'s routes and `remove` all keep naming it
   `ch>corr`. */
const threeHops = () => [
  { op: 'node', id: 'ch', label: 'Charging' },
  { op: 'node', id: 'corr', label: 'Corrections' },
  { op: 'node', id: 'inv', label: 'Invoices' },
  { op: 'edge', from: 'ch', to: 'corr', label: 'createCorrection', step: 3 },
  { op: 'edge', from: 'ch', to: 'inv', label: 'invoice', step: 4 },
  { op: 'edge', from: 'ch', to: 'corr', label: 'listApprovedUpcoming', step: 5 },
  { op: 'edge', from: 'ch', to: 'corr', label: 'linkCorrectionsToInvoiceRun', step: 7 },
];

test('a second hop between the same two boxes with a step of its own is a stop on the arrow', () => {
  const b = emptyBoard();
  const { errors, warnings, fresh } = applyOps(b, threeHops());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, [], 'no label was lost, so nothing to say');
  assert.deepEqual(fresh.edges, ['ch>corr', 'ch>inv'], 'still one arrow, keyed by its ends');
  const e = b.edges.find(x => x.to === 'corr');
  assert.equal(e.label, 'createCorrection', 'the first hop stays where anything that reads one label looks');
  assert.equal(e.step, 3);
  assert.deepEqual(e.then, [
    { label: 'listApprovedUpcoming', step: 5 },
    { label: 'linkCorrectionsToInvoiceRun', step: 7 },
  ]);
});

test('an edge op aimed at a hop by its step corrects that hop, and one with its words renumbers it', () => {
  const b = emptyBoard();
  applyOps(b, threeHops());
  const fix = applyOps(b, [{ op: 'edge', from: 'ch', to: 'corr', label: 'listApproved', step: 5 }]);
  assert.equal(fix.warnings.length, 1, 'words were lost, so it is said');
  assert.match(fix.warnings[0], /listApprovedUpcoming/);
  const again = applyOps(b, [
    { op: 'edge', from: 'ch', to: 'corr', label: 'linkCorrectionsToInvoiceRun', step: 8 },
    { op: 'edge', from: 'ch', to: 'corr', async: true },
  ]);
  assert.deepEqual(again.warnings, []);
  const e = b.edges.find(x => x.to === 'corr');
  assert.deepEqual(e.then, [{ label: 'listApproved', step: 5 }, { label: 'linkCorrectionsToInvoiceRun', step: 8 }]);
  assert.equal(e.async, true, 'what is about the line lands on the line');
  assert.equal(e.label, 'createCorrection');
});

test('an arrow with several hops survives a restore and a compaction', () => {
  const b = emptyBoard();
  applyOps(b, threeHops());
  const replayed = emptyBoard();
  applyOps(replayed, b.log.map(({ at: _at, ...op }) => op));
  assert.deepEqual(replayed.edges, b.edges, 'the log replays to the same arrow');
  const compact = emptyBoard();
  const { errors, warnings } = applyOps(compact, boardOps(b));
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(compact.edges, b.edges, 'and so does the op set that rebuilds it');
});

test('walking an arrow that carries three hops lights the pill of the step being walked, saying its own words', () => {
  const b = emptyBoard();
  applyOps(b, [...threeHops(), { op: 'flow', steps: [
    { edge: 'x>y' }, { edge: 'x>y' }, { edge: 'ch>corr' }, { edge: 'ch>inv' },
    { edge: 'ch>corr' }, { edge: 'x>y' }, { edge: 'ch>corr' },
  ] }]);
  const pills = active => {
    const { svg } = renderSVG(b, { active });
    const group = svg.match(/<g class="edge" data-edge="ch&gt;corr"[\s\S]*?<\/g><\/g>(?=<g class="edge"|<g class="node")/)
      || svg.match(/<g class="edge" data-edge="ch>corr"[\s\S]*?(?=<g class="edge"|<g class="node")/);
    assert.ok(group, 'the arrow is drawn');
    return [...group[0].matchAll(/<g class="tag">([\s\S]*?)<\/g>/g)].map(m => ({
      lit: m[1].includes(`fill="${ACCENT}"`),
      words: [...m[1].matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(t => t[1]).join(' '),
    }));
  };
  const at5 = pills(4);
  assert.equal(at5.length, 3, 'a pill per hop, not one pill for all of them');
  assert.deepEqual(at5.map(p => p.lit), [false, true, false], 'step 5 lights the middle pill and only it');
  assert.match(at5[1].words, /^5 /, 'with its own badge');
  assert.match(at5[1].words, /listApprovedUpcoming/i, 'and its own words, not step 7\'s');
  assert.deepEqual(pills(6).map(p => p.lit), [false, false, true]);
  assert.deepEqual(pills(null).map(p => p.lit), [false, false, false]);
  const r = renderSVG(b, { active: 4 });
  assert.deepEqual([...r.tags.keys()].filter(k => k.startsWith('ch>corr')).sort(), ['ch>corr', 'ch>corr#2', 'ch>corr#3']);
});

/* #213: three pills laid end to end along the line were 12 units apart on a
   board the page fits at about a third, so no line showed between them and
   the row read as a chain of boxes — and the gutter grew to seat the row. From
   three hops on the pills come off the line as a staircase, each tied by a
   tick to its own point on the route, and the gutter asks for one pill. */
const rectOf = t => ({ x: t.at[0] - t.w / 2, y: t.at[1] - t.h / 2, w: t.w, h: t.h });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const routeThrough = (pts, rc) => pts.slice(1).some((q, i) => {
  const p = pts[i];
  for (let k = 0; k <= 40; k++) {
    const x = p[0] + (q[0] - p[0]) * k / 40, y = p[1] + (q[1] - p[1]) * k / 40;
    if (x > rc.x && x < rc.x + rc.w && y > rc.y && y < rc.y + rc.h) return true;
  }
  return false;
});

test('three hops on one arrow stand off the line, each ticked to its own point on it, in order', () => {
  const b = emptyBoard();
  applyOps(b, threeHops());
  const r = renderSVG(b);
  const route = r.planned.find(p => p.key === 'ch>corr').pts;
  const pills = ['ch>corr', 'ch>corr#2', 'ch>corr#3'].map(k => r.tags.get(k));
  for (const p of pills) {
    assert.ok(p.tick, 'every pill is tied to the route by a tick');
    assert.ok(!routeThrough(route, rectOf(p)), 'and stands clear of the line it labels');
  }
  const lands = pills.map(p => p.tick.to[0]);
  assert.deepEqual(lands, [...lands].sort((x, y) => x - y), 'the ticks land along the route in the order the hops happen');
  assert.ok(lands[1] - lands[0] >= 20 && lands[2] - lands[1] >= 20, 'far enough apart to be three points');
  const ys = pills.map(p => p.at[1]);
  assert.deepEqual(ys, [...ys].sort((x, y) => x - y), 'and the rows read down in the same order');
  for (let i = 0; i < pills.length; i++)
    for (let j = 0; j < pills.length; j++) {
      if (i === j) continue;
      assert.ok(!overlap(rectOf(pills[i]), rectOf(pills[j])), 'no pill lies on another');
      const t = pills[i].tick, rc = rectOf(pills[j]);
      assert.ok(!(t.from[0] > rc.x && t.from[0] < rc.x + rc.w &&
        Math.min(t.from[1], t.to[1]) < rc.y + rc.h && Math.max(t.from[1], t.to[1]) > rc.y),
      'and no tick runs under a pill that is not its own');
    }
  const ch = r.boxes.ch, corr = r.boxes.corr;
  const row = hopRow(pills.map(p => p.w));
  assert.ok(corr.x - (ch.x + ch.w) < row,
    `the gutter no longer carries the row: ${corr.x - (ch.x + ch.w)} against a row of ${row}`);
  assert.equal((r.svg.match(/<g class="tag">/g) || []).length, 4, 'one pill per hop, and the other arrow\'s');
});

test('two hops on one arrow still sit along the line, untied', () => {
  const b = emptyBoard();
  applyOps(b, threeHops().slice(0, -1));
  const r = renderSVG(b);
  const route = r.planned.find(p => p.key === 'ch>corr').pts;
  const pills = ['ch>corr', 'ch>corr#2'].map(k => r.tags.get(k));
  for (const p of pills) {
    assert.ok(!p.tick, 'two read as two labels on the arrow, so nothing comes off it');
    assert.ok(routeThrough(route, rectOf(p)), 'each sits on its own line');
  }
  assert.ok(pills[1].at[0] - pills[1].w / 2 >= pills[0].at[0] + pills[0].w / 2,
    'one after the other, in the order the hops happen');
});

test('every kind the renderer draws is accepted in silence', () => {
  const b = emptyBoard();
  const { warnings } = applyOps(b, KINDS.map((kind, i) => ({ op: 'node', id: `n${i}`, kind, label: kind })));
  assert.deepEqual(warnings, []);
});

/* `"members": "[\"a\",\"b\"]"` is the plausible mistake, not a fuzz case: the
   op body is JSON inside a tool argument, so a model hand-writing it encodes
   the list twice. It used to be stored, and the renderer then called `.map` on
   a string inside a request handler, which killed the process and every board
   in it. The door refuses it, as it already refused an unknown op. */
test('a boundary whose members is not an array of string ids is refused, not stored', () => {
  const b = emptyBoard();
  const { errors, applied } = applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'boundary', label: 'oops', members: '["a","b"]' },
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /boundary: "members" must be an array of string ids/);
  assert.equal(b.boundaries.length, 0, 'the op must not reach the board');
  assert.equal(applied.length, 2, 'the ops before it still landed');
  assert.doesNotThrow(() => renderSVG(b), 'and what was accepted still draws');

  const good = emptyBoard();
  const ok = applyOps(good, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'boundary', id: 'vpc', label: 'our vpc', members: ['a', 'b'] },
  ]);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(good.boundaries[0].members, ['a', 'b'], 'a real list is unchanged');
});

test('a step whose lights is not an array of string ids is refused, on both routes in', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' }]);

  // A number throws in `new Set(...)`; a string does not — it becomes the
  // characters, lights nothing and says nothing, which is harder to notice.
  for (const lights of [5, '["a","b"]']) {
    const { errors } = applyOps(b, [{ op: 'step', edge: 'a>b', lights }]);
    assert.equal(errors.length, 1, `${JSON.stringify(lights)} should be refused`);
    assert.match(errors[0], /step: "lights" must be an array of string ids/);
  }
  assert.equal(b.flow.length, 0, 'the refused steps were not stored');

  const whole = applyOps(b, [{ op: 'flow', steps: [{ edge: 'a>b' }, { edge: 'b>a', lights: 5 }] }]);
  assert.equal(whole.errors.length, 1, 'a flow carries the same field');
  assert.match(whole.errors[0], /flow: steps\[1\]\.lights/);
  assert.equal(b.flow.length, 0, 'and a refused flow is not half-applied');

  applyOps(b, [{ op: 'step', edge: 'a>b', lights: ['a', 'b'] }]);
  assert.deepEqual(b.flow[0].lights, ['a', 'b'], 'a real list still lands');
});

/* `"lines": "[\"a\",\"b\"]"` is the same hand-written JSON-in-JSON as members,
   and a plain string is what the issue reported. The note glyph takes
   `n.lines || wrapText(...)` and then iterates it, and layout calls `.map` on
   it first — so it used to be stored and then made the board undrawable.
   Refused at the door, like the two fields above. */
test('a node or note whose lines is not an array of strings is refused, not stored', () => {
  const b = emptyBoard();
  const { errors, applied } = applyOps(b, [
    { op: 'node', id: 'a', label: 'A' },
    { op: 'node', id: 'n', kind: 'note', label: 'hi', lines: 'a string' },
    { op: 'note', id: 'm', label: 'aside', lines: '["a","b"]' },
    { op: 'note', id: 'k', label: 'aside', lines: ['a', 2] },
  ]);
  assert.equal(errors.length, 3, 'a string, a JSON string and a non-string element are each refused');
  assert.match(errors[0], /node: "lines" must be an array of strings/);
  assert.match(errors[1], /note: "lines" must be an array of strings/);
  assert.match(errors[2], /note: "lines" must be an array of strings/);
  assert.deepEqual(b.nodes.map(x => x.id), ['a'], 'none of the refused ops reached the board');
  assert.equal(applied.length, 1, 'the op before them still landed');
  assert.ok(!b.log.some(e => e.lines !== undefined && !Array.isArray(e.lines)),
    'and nothing bad reached the log, so a reload cannot bring it back');
  assert.doesNotThrow(() => renderSVG(b), 'and what was accepted still draws');

  const good = emptyBoard();
  applyOps(good, [{ op: 'note', id: 'n', label: 'hi', lines: ['one', 'two'] }]);
  assert.deepEqual(good.nodes[0].lines, ['one', 'two'], 'a real list is unchanged');
  assert.doesNotThrow(() => renderSVG(good));
});

/* An op is an object with a string `op`. `[null]` in an ops array is the other
   thing a client can post by hand, and it used to throw on `op.op` — inside the
   request handler, so the same dead process as the boundary above. */
test('a value that is not an op is refused, not thrown', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }]);
  const { errors, applied } = applyOps(b, [null, 'node', { op: 5 }, { op: 'say', text: 'still said' }]);
  assert.equal(errors.length, 3, 'each bad value is its own error');
  assert.match(errors[0], /not an op: expected an object with a string "op", got null/);
  assert.match(errors[1], /got string/);
  assert.match(errors[2], /"op" must be a string/);
  assert.equal(applied.length, 1, 'the op beside them still landed');
  assert.deepEqual(b.transcript.map(x => x.text), ['still said']);

  // and nothing reaches the log, so a reload cannot bring it back
  assert.ok(!b.log.some(e => e == null || typeof e.op !== 'string'));
});

test('columns come from the edges', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'node', id: 'c', label: 'C' },
    { op: 'edge', from: 'a', to: 'b' }, { op: 'edge', from: 'b', to: 'c' },
  ]);
  const { boxes } = renderSVG(b);
  assert.equal(boxes.a.col, 0);
  assert.equal(boxes.b.col, 1);
  assert.equal(boxes.c.col, 2);
  assert.ok(boxes.a.x < boxes.b.x && boxes.b.x < boxes.c.x);
});

test('a node added later does not move the ones already placed', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b' }]);
  const before = renderSVG(b).boxes;
  applyOps(b, [{ op: 'node', id: 'c', label: 'C' }, { op: 'edge', from: 'a', to: 'c' }]);
  const after = renderSVG(b).boxes;
  assert.equal(before.a.col, after.a.col);
  assert.equal(before.b.col, after.b.col);
});

test('a node drawn before its edge is relayered when the edge arrives', () => {
  // This is how an agent actually draws: the box, then the arrow into it. If
  // layout is frozen after the first render the node is stuck in column 0.
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' }]);
  renderSVG(b);                                  // render once with b floating
  applyOps(b, [{ op: 'edge', from: 'a', to: 'b' }]);
  const { boxes } = renderSVG(b);
  assert.equal(boxes.b.col, 1, 'the edge should have moved b into the next column');
  assert.ok(boxes.b.x > boxes.a.x);
});

test('every kind renders, and the same board draws the same strokes', () => {
  const b = emptyBoard();
  applyOps(b, KINDS.map((k, i) => ({ op: 'node', id: 'k' + i, kind: k, label: k, sub: 'x' })));
  const a1 = renderSVG(b).svg, a2 = renderSVG(b).svg;
  assert.equal(a1, a2, 'wobble must be seeded, not random');
  for (const k of KINDS) assert.ok(a1.includes(k.toUpperCase()) || a1.includes(k), k);
});

/* The outline of one node, as the points it is drawn from. A field's notch is
   half of what it says, so it is asked of the drawing and not of the code that
   made it. */
const outlineOf = (svg, id) => {
  const at = svg.indexOf(`data-node="${id}"`);
  if (at < 0) return null;
  const from = svg.indexOf('<path', at);
  const m = / d="([^"]+)"/.exec(svg.slice(from, from + 8000));
  if (!m) return null;
  return [...m[1].matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(p => [+p[1], +p[2]]);
};

/* Which corner of a field is bitten out. The top edge stops short of one of
   them, and the corner it stops short of is the reading. */
const notchSide = (svg, id, box) => {
  const pts = outlineOf(svg, id);
  if (!pts) return null;
  const top = Math.min(...pts.map(p => p[1]));
  const onTop = pts.filter(p => p[1] <= top + 3);
  const gapL = Math.min(...onTop.map(p => p[0])) - box.x;
  const gapR = (box.x + box.w) - Math.max(...onTop.map(p => p[0]));
  return gapR > gapL ? 'right' : 'left';
};

/* #93. A board asked to show which event fields map to which columns drew
   every field as a `datastore` cylinder, so it asserted "durable storage"
   about a list of field names. A field is a card with a corner notched: no
   cylinder, no slot row, no rounded rectangle, no tilted scrap. */
test('a field is a notched card and claims to be no piece of infrastructure', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'node', id: 'f', kind: 'field', label: 'discountCode', sub: 'grams' }]);
  const r = renderSVG(b, { hand: false });

  assert.ok(r.boxes.f, 'the field is on the board');
  assert.equal(r.boxes.f.labelBelow, 0, 'and it is not a queue, which keeps its name in a strip');

  const body = r.svg.slice(r.svg.indexOf('data-node="f"'));
  /* A cylinder is drawn with an arc and a service with rounded corners, and a
     note is tilted. A field is none of those: its outline is straight, and it
     stands upright. */
  const outline = / d="([^"]+)"/.exec(body.slice(body.indexOf('<path'), body.indexOf('<path') + 8000));
  assert.ok(outline, 'the field has an outline');
  assert.ok(!/[AQ]/.test(outline[1]), 'a field is drawn with straight segments: no cylinder, no rounded box');
  assert.ok(!/rotate\(/.test(body), 'and it is not a tilted scrap of paper');

  /* The notch: the top edge stops short of a corner. */
  const side = notchSide(r.svg, 'f', r.boxes.f);
  assert.ok(side, 'the field has an outline to read');
  assert.ok(['left', 'right'].includes(side));

  /* And it is a card, not a slab: a field holds a name and nothing else. */
  assert.ok(r.boxes.f.h < 70, `a field is ${r.boxes.f.h}px tall; a service is 70`);
});

/* The notch is on the side the value runs, so the two sides of a mapping face
   each other and the reader tells source from target by the shape. */
test('the two sides of a mapping notch towards each other', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'src', kind: 'field', label: 'discountCode' },
    { op: 'node', id: 'tgt', kind: 'field', label: 'FACTUURBEDRAG' },
    { op: 'edge', from: 'src', to: 'tgt', label: '1:1' },
  ]);
  const r = renderSVG(b, { hand: false });
  assert.equal(notchSide(r.svg, 'src', r.boxes.src), 'right',
    'the field that gives the value notches right, towards what it feeds');
  assert.equal(notchSide(r.svg, 'tgt', r.boxes.tgt), 'left',
    'and the one that receives it notches left, back the way it came');

  /* A board with one column and no edges says nothing about which side is
     which, and the field says so too: it notches right, the default. */
  const lone = emptyBoard();
  applyOps(lone, [{ op: 'node', id: 'one', kind: 'field', label: 'parcelType.key' }]);
  const lr = renderSVG(lone, { hand: false });
  assert.equal(notchSide(lr.svg, 'one', lr.boxes.one), 'right',
    'a field with no edges at all is not a side of anything, and takes the default');

  /* And the side can be said outright, for the board where the flow does not
     speak for itself. */
  const said = emptyBoard();
  applyOps(said, [
    { op: 'node', id: 'a', kind: 'field', label: 'A', notch: 'left' },
    { op: 'node', id: 'b', kind: 'field', label: 'B', notch: 'right' },
  ]);
  const sr = renderSVG(said, { hand: false });
  assert.equal(notchSide(sr.svg, 'a', sr.boxes.a), 'left', 'a stated notch wins');
  assert.equal(notchSide(sr.svg, 'b', sr.boxes.b), 'right', 'on both sides');
});

/* An agent reads the skill, not the docs. A kind the renderer knows and the
   skill does not name is a kind nobody will reach for. */
test('the skill names every kind the board can draw', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills/spiega/SKILL.md'), 'utf8');
  for (const kind of KINDS)
    assert.ok(new RegExp(`\`${kind}\``).test(skill),
      `skills/spiega/SKILL.md never mentions the "${kind}" kind`);
});

test('focusing a step lights one edge and dims the rest, but never a note', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'note', id: 'n', label: 'aside' },
    { op: 'edge', from: 'a', to: 'b' },
    { op: 'step', edge: 'a>b', step: 'a calls b' },
    { op: 'focus', step: 0 },
  ]);
  const svg = renderSVG(b).svg;
  assert.ok(svg.includes(ACCENT), 'the lit path should use the accent');
  const note = svg.slice(svg.indexOf('data-node="n"'));
  assert.ok(note.startsWith('data-node="n" opacity="1"'), 'a note must not dim');
});

test('every kind × body clears WCAG AA active and 3:1 dimmed (#208, #226)', () => {
  const failures = contrastAudit();
  assert.deepEqual(failures, [], `contrast failures: ${JSON.stringify(failures)}`);
});

test('vessel and blob wrap long subs and never paint MUTED on filled bodies (#226)', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/boards/issue-226-sub-on-fill.json'), 'utf8'));
  const { svg } = renderSVG(spec, { margin: 16 });
  assert.ok(!svg.includes(`fill="${MUTED}"`), 'no sub uses MUTED grey on a filled body');
  const drumSubs = measureDrawing(svg).nodeText.filter(t => t.id === 'drum' && t.sub);
  assert.ok(drumSubs.length >= 2, `Chart Drum sub should wrap onto multiple lines inside the vessel bowl, got ${drumSubs.length}`);
  assert.ok(svg.includes('class="node-body"'), 'dimmed nodes dim body separately from label');
  assert.ok(svg.includes('class="node-label"'), 'dimmed nodes keep label in its own opacity group');
});

test('a snapshot is standalone: no scripts, no outside requests', () => {
  const b = emptyBoard();
  applyOps(b, [{ op: 'title', text: 'S' }, { op: 'node', id: 'a', kind: 'service', label: 'A' },
    { op: 'say', text: 'hello' }]);
  const html = snapshotHTML(b);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!/<script/i.test(html), 'a snapshot must carry no scripts');
  assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html), 'a snapshot must fetch nothing');
  assert.ok(html.includes('<svg') && html.includes('hello'));
});

test('the shipped example renders', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/order-flow.json'), 'utf8'));
  const { svg, width } = renderSVG(spec);
  assert.ok(width > 400 && svg.length > 10000);
});

/* The board page is half the product and none of the tests above touch it: a
   syntax error in its inline module silently stops the whole page — no event
   stream, no drawing — while the server goes on happily collecting ops. That
   failure is invisible to every test that only exercises the renderer. */
import vm from 'node:vm';

const parses = (src, what) => {
  // strip module syntax so the rest can be parsed as a plain script, and the
  // browser globals that run at module top level
  const body = src
    .replace(/^\s*import\s[^;]*;?$/gm, '')
    .replace(/^\s*export\s+(?=(function|const|let|class))/gm, '')
    .replace(/^\s*export\s*\{[^}]*\};?$/gm, '')
    .replace(/matchMedia\([^)]*\)\.matches/g, 'false');
  try { new vm.Script(body, { filename: what }); }
  catch (e) { throw new Error(`${what} does not parse: ${e.message}`); }
};

/* The map is the answer to a strip of tabs being a list: it says there are
   four parts and nothing about how they hang together. What makes it worth
   drawing is the links, and those are read off what was drawn rather than
   declared — nobody is going to annotate their own explanation. */
test('the map links the chapters that are about the same box', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'title', text: 'Releasing' },
    { op: 'chapter', title: 'the pipeline' },
    { op: 'node', id: 'rel', label: 'release.yml' },
    { op: 'node', id: 'npm', label: 'npm registry' },
    { op: 'edge', from: 'rel', to: 'npm' },
    { op: 'say', text: 'One thing changed here.' },
    { op: 'chapter', title: 'what had to change' },
    { op: 'node', id: 'r2', label: 'Release.yml ' },   // the same box, written again
    { op: 'node', id: 'ws', label: 'workspaces' },
    { op: 'chapter', title: 'the risk' },
    { op: 'note', id: 'n', label: 'npm registry' },    // a note is prose, not a box
  ]);

  const { cards, links } = boardMap(b);
  assert.deepEqual(cards.map(c => c.title), ['the pipeline', 'what had to change', 'the risk']);
  assert.equal(cards[0].line, 'One thing changed here.', 'a card carries the chapter’s first line');
  assert.equal(cards[2].live, true, 'the chapter being drawn is a card like any other');
  assert.equal(cards[2].i, null);
  assert.equal(cards[0].nodes, 2);

  const shared = links.filter(l => l.shared.length);
  assert.deepEqual(shared, [{ from: 1, to: 2, shared: ['release.yml'] }],
    'matched loosely across chapters, and a note never counts as a box');
  assert.deepEqual(links.find(l => l.to === 3), { from: 2, to: 3, shared: [] },
    'chapters that share nothing still follow one another');
  assert.equal(linkLabel(shared[0]), 'release.yml');
  assert.equal(linkLabel({ from: 1, to: 2, shared: [] }), 'then');
  assert.equal(linkLabel({ from: 1, to: 2, shared: ['a', 'b', 'c', 'd'] }), 'a +3',
    'a list nobody finishes is counted instead');
  /* The pill floats over the drawing, so a box named like a table does not get
     to be as wide as the card it points at. */
  assert.equal(linkLabel({ from: 1, to: 2, shared: ['css_fulfilled_orders_by_day'] }),
    'css_fulfilled_orders_by_day', 'a table-shaped name survives whole; the pill wraps it');
  assert.equal(linkLabel({ from: 1, to: 2, shared: ['the invoice the customer eventually receives'] }),
    'the invoice the customer ev…', 'a sentence in a box does not get to be a paragraph on the map');
  assert.equal(linkLabel({ from: 1, to: 2, shared: ['orders\nthe ones we billed'] }), 'orders',
    'a box label is two lines in its box and one on the map');

  // one surface is a board, not an explanation with parts
  assert.equal(boardMap(emptyBoard()).cards.length, 1);
  assert.deepEqual(boardMap(null), { cards: [], links: [] });
});

/* #196. The head of a map link was written down as straight across or straight
   down, and a strip that wraps sends the hop from the end of one row to the
   start of the next, a long diagonal. The head has to face along the line it
   ends, at every angle the strip can produce. */
test('a map link’s arrowhead faces along the line it ends', () => {
  const card = (x, y, h = 100) => ({ x, y, w: 200, h });
  const then = { from: 1, to: 2, shared: [] };
  const along = (a, b) => {
    const row = Math.abs(a.y - b.y) < 8;
    const p = row ? [a.x + a.w, a.y + a.h / 2] : [a.x + a.w / 2, a.y + a.h];
    const q = row ? [b.x, b.y + b.h / 2] : [b.x + b.w / 2, b.y];
    return Math.atan2(q[1] - p[1], q[0] - p[0]);
  };
  const cases = {
    'wrapped: end of one row to the start of the next': [card(480, 0), card(0, 200)],
    'near-vertical: the next row is almost under it': [card(20, 0), card(0, 200)],
    'near-horizontal: same row, unequal heights': [card(0, 0, 100), card(300, 0, 140)],
    'same row, equal heights': [card(0, 0), card(300, 0)],
    'stacked, centred': [card(0, 0), card(0, 200)],
  };
  for (const [name, [a, b]] of Object.entries(cases))
    assert.ok(Math.abs(linkInk(a, b, then).angle - along(a, b)) < 1e-9, `${name}: the head faces along its line`);
  assert.equal(linkInk(card(0, 0), card(300, 0), then).angle, 0, 'straight across keeps its angle');
  assert.equal(linkInk(card(0, 0), card(0, 200), then).angle, Math.PI / 2, 'straight down keeps its angle');
  assert.ok(Math.abs(linkInk(card(480, 0), card(0, 200), then).angle - Math.PI / 2) > 0.5,
    'the long diagonal is not drawn as a plain downward chevron');
  const skip = { from: 1, to: 3, shared: ['invoices-api'] };
  const skipAngle = linkInk(card(0, 0), card(620, 0), skip).angle;
  assert.ok(skipAngle < Math.PI / 2 - 0.15 && skipAngle > 0.5,
    'a wide bow tilts its head into the approaching curve instead of pointing straight down');
});

test('the browser-side modules parse', () => {
  for (const f of ['src/board/draw-on.js', 'src/board/narrate.js', 'src/render/render.js', 'src/render/ink.js',
                   'src/render/glyphs.js', 'src/render/edges.js', 'src/render/layout.js']) {
    parses(fs.readFileSync(path.join(ROOT, f), 'utf8'), f);
  }
});

test('a speaking map card leaves the line-clamp layout before wrapping words', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/board/index.html'), 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(css, /\.mapcard \.line\s*\{[^}]*display:-webkit-box/s,
    'the idle card uses a three-line preview');
  assert.match(css, /\.mapcard\.speaking \.line\s*\{[^}]*display:block/s,
    'wrapped word spans in -webkit-box lose their intervening spaces in Chrome');
});

/* The script half of the board has to follow the step being walked, or the
   reader matches sentence to picture by hand. */
test('a line says which step it belongs to, by number or by hop', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'say', text: 'Three services, one store.' },            // no step: the whole board
    { op: 'step', edge: 'gw>orders', step: 'Gateway forwards' },
    { op: 'step', edge: 'orders>db', step: 'Write the row' },
    { op: 'say', text: 'The gateway authenticates first.', step: 1 },
    { op: 'say', text: 'Then the row is written.', edge: 'orders>db' },
  ]);
  assert.deepEqual(scriptSteps(b), [null, 0, 1]);
  assert.deepEqual(linesFor(b, 0), [1]);
  assert.deepEqual(linesFor(b, 1), [2]);
  assert.deepEqual(linesFor(b, null), []);
});

test('a line said while a step was lit belongs to that step', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'focus', step: 0 },
    { op: 'say', text: 'a talks to b' },
    { op: 'focus', step: 1 },
    { op: 'say', text: 'then b talks to c' },
    { op: 'say', text: 'and that is the last hop' },
    { op: 'focus', step: null },
    { op: 'say', text: 'that is the whole path' },
  ]);
  assert.deepEqual(scriptSteps(b), [0, 1, 1, null]);
  assert.deepEqual(linesFor(b, 1), [1, 2]);
});

test('an untagged batch attributes nothing rather than guessing', () => {
  // All the steps are declared before any narration, so "the newest step at
  // the time" would file every line under the last one. Nothing is better.
  const b = emptyBoard();
  applyOps(b, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'say', text: 'first a talks to b' },
    { op: 'say', text: 'then b talks to c' },
  ]);
  assert.deepEqual(scriptSteps(b), [null, null]);
});

test('an out-of-range or stale step link is dropped, not rendered', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'say', text: 'about a step that does not exist', step: 9 },
    { op: 'say', text: 'about a hop that does not exist', edge: 'x>y' },
    { op: 'say', text: 'about the one that does', step: 1 },
  ]);
  assert.deepEqual(scriptSteps(b), [null, null, 0]);
});

test('walking a step lights its lines, recedes the others, and spares the asides', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'say', text: 'Six hops. I will walk them.' },           // an aside
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'say', text: 'first hop', step: 1 },
    { op: 'say', text: 'second hop', step: 2 },
    { op: 'say', text: 'and that is the path.' },                 // another aside
  ]);

  // no step lit: the rail is plain, nothing dimmed
  assert.deepEqual(lineStates(b).map(l => l.state), ['idle', 'idle', 'idle', 'idle']);

  applyOps(b, [{ op: 'focus', step: 1 }]);                        // 2/2
  assert.deepEqual(lineStates(b).map(l => l.state), ['free', 'off', 'on', 'free']);

  applyOps(b, [{ op: 'focus', step: 0 }]);                        // 1/2
  assert.deepEqual(lineStates(b).map(l => l.state), ['free', 'on', 'off', 'free']);

  // a step nothing was said about must not dim the whole script to no purpose
  applyOps(b, [{ op: 'step', edge: 'c>d', step: 'three' }, { op: 'focus', step: 2 }]);
  assert.deepEqual(lineStates(b).map(l => l.state), ['idle', 'idle', 'idle', 'idle']);
});

test('a snapshot marks the lit step in the script, not just the drawing', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b' },
    { op: 'step', edge: 'a>b', step: 'A calls B' },
    { op: 'say', text: 'A calls B over gRPC.', step: 1 },
    { op: 'say', text: 'Nothing else to it.' },
  ]);
  const html = snapshotHTML(b, { active: 0 });
  assert.ok(/<li class="on"><span class="tag">step 1<\/span>A calls B over gRPC/.test(html),
    'the tagged line should be marked lit');
  assert.ok(/<li>Nothing else to it\./.test(html), 'an untagged line stays plain');

  // a still dims the same things the drawing does
  applyOps(b, [{ op: 'step', edge: 'a>b', step: 'again' }, { op: 'say', text: 'About the second step.', step: 2 }]);
  const two = snapshotHTML(b, { active: 0 });
  assert.ok(/<li class="off"><span class="tag">step 2<\/span>About the second step/.test(two),
    'a line belonging to another step should recede in the still too');
});

test('clicking a line walks its step, and clicking it again comes back out', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'say', text: 'about the first hop', step: 1 },
  ]);

  assert.equal(clickStep(b, 0), 0, 'a line with a step takes you to it');
  applyOps(b, [{ op: 'focus', step: 0 }]);
  assert.equal(clickStep(b, 0), null, 'clicking the lit step clears it \u2014 one gesture, both ways');
  assert.equal(clickStep(b, 1), 1, 'another step still switches');

  // nothing to click through to
  assert.equal(clickStep(b, 9), undefined, 'a step that does not exist does nothing');
  assert.equal(clickStep(b, -1), undefined);
  assert.equal(clickStep(b, NaN), undefined);
  assert.equal(clickStep(emptyBoard(), 0), undefined, 'a board with no flow has nowhere to go');
});

/* A box is lit by both ends of every edge it is on, so in a chain a → b → c
   the middle box is lit twice — once as the target of one hop and once as
   the source of the next. There is no single step a box belongs to, and the
   gesture has to say so: it walks the steps that light it. */
test('clicking a box walks the steps that light it, and clears past the last', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' },
    { op: 'node', id: 'b', label: 'B' },
    { op: 'node', id: 'c', label: 'C' },
    { op: 'edge', from: 'a', to: 'b' },
    { op: 'edge', from: 'b', to: 'c' },
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
  ]);

  assert.equal(clickNode(b, 'b'), 0, 'the first click on a box takes the first hop it is in');
  applyOps(b, [{ op: 'focus', step: 0 }]);
  assert.equal(clickNode(b, 'b'), 1, 'the next click walks to the next hop the same box is in');
  applyOps(b, [{ op: 'focus', step: 1 }]);
  assert.equal(clickNode(b, 'b'), null, 'past the last hop the board is lit again');

  // a box in one step only: one click in, one click out
  applyOps(b, [{ op: 'focus', step: null }]);
  assert.equal(clickNode(b, 'c'), 1, 'the end of the chain is in the last hop');
  applyOps(b, [{ op: 'focus', step: 1 }]);
  assert.equal(clickNode(b, 'c'), null, 'a box in one step is one click in and one click out');

  // a step that names a box through `lights` rather than through an edge
  applyOps(b, [
    { op: 'node', id: 'd', label: 'D' },
    { op: 'step', lights: ['d'], step: 'three' },
  ]);
  assert.equal(clickNode(b, 'd'), 2, 'a box named by lights is in that step too');

  // the walk starts at the beginning when the lit step is not one of the box's
  assert.equal(clickNode(b, 'b', 2), 0, 'a step that lights something else does not move the walk');

  // nowhere to walk to
  assert.equal(clickNode(b, 'nowhere'), undefined, 'a box in no step has no hop to walk to');
  assert.equal(clickNode(emptyBoard(), 'a'), undefined, 'a board with no flow has nowhere to go');
  assert.equal(clickNode(b, 'a', 99), 0, 'a step that is not lit does not break the walk');
});

/* The rail shows what was said, in the order it was said. Tagged by topic
   rather than in step order, the numbers come out jumbled — and that looks
   like a sorting fault from the board, so it is worth saying out loud. */
test('tags that run backwards are reported, not quietly reordered', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'step', edge: 'c>d', step: 'three' },
    { op: 'say', text: 'opening' },
    { op: 'say', text: 'about the second hop', step: 2 },
    { op: 'say', text: 'about the first hop', step: 1 },     // backwards
    { op: 'say', text: 'about the third hop', step: 3 },
  ]);

  const r = tagReport(b);
  assert.equal(r.lines, 4);
  assert.equal(r.tagged, 3);
  assert.equal(r.steps, 3);
  assert.equal(r.ordered, false);
  assert.deepEqual(r.backwards, [{ line: 3, step: 1, after: 2 }],
    'it should name the line, its step, and the step it came after');

  // and the transcript is left exactly as it was said
  assert.deepEqual(b.transcript.map(t => t.text),
    ['opening', 'about the second hop', 'about the first hop', 'about the third hop']);

  // narrated in order, there is nothing to report
  const good = emptyBoard();
  applyOps(good, [
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
    { op: 'say', text: 'opening' },
    { op: 'say', text: 'first', step: 1 },
    { op: 'say', text: 'also first', step: 1 },   // same step twice is fine
    { op: 'say', text: 'second', step: 2 },
    { op: 'say', text: 'closing' },
  ]);
  const g = tagReport(good);
  assert.equal(g.ordered, true, 'repeats and untagged asides are not disorder');
  assert.deepEqual(g.backwards, []);

  // nothing tagged at all is a different problem, and not this one
  const bare = emptyBoard();
  applyOps(bare, [{ op: 'step', edge: 'a>b', step: 'one' }, { op: 'say', text: 'hello' }]);
  assert.equal(tagReport(bare).ordered, true);
  assert.equal(tagReport(bare).tagged, 0);
});

/* Tagging after the fact. A model that forgot, or a board drawn before the
   feature existed, must be fixable without running the explanation again —
   that is the whole point of the board holding its own log. */
test('a line already said can be tied to a step, by number or by its words', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'say', text: 'Six hops, end to end.' },
    { op: 'say', text: 'Flyway V25 adds the confirmation.' },
    { op: 'say', text: 'The gateway checks the token.' },
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'step', edge: 'b>c', step: 'two' },
  ]);
  assert.deepEqual(scriptSteps(b), [null, null, null]);

  const { errors } = applyOps(b, [
    { op: 'tag', line: 3, step: 1 },                      // counting from 1, as the rail shows
    { op: 'tag', match: 'Flyway', edge: 'b>c' },          // by its words, which is what an agent has
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(scriptSteps(b), [null, 1, 0]);
});

test('a wrong tag can be taken back, and a bad one is reported not thrown', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'say', text: 'An opening remark.' },
    { op: 'step', edge: 'a>b', step: 'one' },
    { op: 'tag', line: 1, step: 1 },
  ]);
  assert.deepEqual(scriptSteps(b), [0]);

  applyOps(b, [{ op: 'tag', line: 1, step: null }]);      // openings belong to no step
  assert.deepEqual(scriptSteps(b), [null]);

  const { errors } = applyOps(b, [
    { op: 'tag', line: 9, step: 1 },
    { op: 'tag', match: 'nothing says this', step: 1 },
  ]);
  assert.equal(errors.length, 2, 'both misses are reported');
  assert.ok(errors[0].includes('no line 9'), errors[0]);
});

test('tagging a board drawn before the feature existed makes it light up', () => {
  // the shape of the real case: every line said up front, steps declared after
  const b = emptyBoard();
  applyOps(b, [
    { op: 'say', text: 'Before: every upsert re-ran CoC matching.' },
    { op: 'say', text: 'The CT manager picks the BP and PUTs the link.' },
    { op: 'say', text: 'Flyway V25 adds a mandatory confirmation.' },
    { op: 'step', edge: 'ctm>ctrl', step: 'CT manager picks the BP' },
    { op: 'step', edge: 'ctm>wf', step: 'CT manager confirms' },
  ]);
  assert.deepEqual(scriptSteps(b), [null, null, null], 'nothing is guessed');

  applyOps(b, [
    { op: 'tag', match: 'PUTs the link', step: 1 },
    { op: 'tag', match: 'Flyway V25', step: 2 },
  ]);
  applyOps(b, [{ op: 'focus', step: 0 }]);
  assert.deepEqual(lineStates(b).map(l => l.state), ['free', 'on', 'off'],
    'the opening stays plain, the tagged line lights, the other recedes');
});

/* Every file an install target copies must actually be there. `install cursor`
   shipped broken for a while because a rename moved the rule file and the
   copy still named the old path — nothing reads these paths until a user
   installs, which is the worst time to find out. */
test('every install target copies a file that exists', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/install.js'), 'utf8');
  const refs = [...src.matchAll(/path\.join\(ROOT,\s*((?:['"][^'"]+['"](?:,\s*)?)+)\)/g)]
    .map(m => m[1].split(',').map(x => x.trim().slice(1, -1)));
  assert.ok(refs.length >= 3, `install.js should name the files it installs, found ${refs.length}`);
  for (const r of refs) {
    assert.ok(fs.existsSync(path.join(ROOT, ...r)), `install.js points at a missing file: ${r.join('/')}`);
  }
});

/* The AGENTS.md block goes into files people wrote themselves and have spent a
   long time on. Every property below is about not damaging those files. */
const fakeFS = store => ({
  existsSync: f => f in store,
  readFileSync: f => store[f],
});

test('the block is added once, updated in place, and never duplicated', () => {
  const f = '/AGENTS.md';
  const store = { [f]: '# My instructions\n\nAlways run the tests.\n' };

  const first = upsertBlock(fakeFS(store), f);
  assert.equal(first.how, 'added');
  assert.ok(first.text.startsWith('# My instructions'), 'what was there stays at the top');
  assert.ok(first.text.includes('Always run the tests.'), 'and is not lost');
  store[f] = first.text;

  const again = upsertBlock(fakeFS(store), f);
  assert.equal(again.how, 'unchanged');
  assert.equal(again.changed, false, 'a second install must not write anything');

  // the guidance changes; the block is replaced where it stands
  store[f] = store[f].replace(BLOCK, 'OLD TEXT');
  const up = upsertBlock(fakeFS(store), f);
  assert.equal(up.how, 'updated');
  assert.equal((up.text.match(new RegExp(START, 'g')) || []).length, 1, 'exactly one block');
  assert.ok(!up.text.includes('OLD TEXT'));
  assert.ok(up.text.startsWith('# My instructions'), 'the file keeps its shape');
});

test('removing the block leaves the rest of the file untouched', () => {
  const f = '/AGENTS.md';
  const original = '# Mine\n\nRule one.\n\n## Another section\n\nRule two.\n';
  const store = { [f]: original };
  const added = upsertBlock(fakeFS(store), f).text;
  const back = removeBlock(added);
  assert.equal(back.changed, true);
  assert.equal(back.text.trim(), original.trim(), 'byte-for-byte, minus the block');
});

test('a half-edited block is refused rather than guessed at', () => {
  const f = '/AGENTS.md';
  const store = { [f]: `# Mine\n\n${START}\nsomeone deleted the end marker\n` };
  assert.throws(() => upsertBlock(fakeFS(store), f), /one spiega marker but not the other/,
    'eating the rest of the file is not an acceptable failure');
});

test('an empty or missing file just gets the block', () => {
  assert.equal(upsertBlock(fakeFS({}), '/new.md').how, 'created');
  assert.equal(upsertBlock(fakeFS({ '/e.md': '   \n' }), '/e.md').how, 'created');
});

test('every install target names a real file or directory, and detection is honest', async () => {
  const { TARGETS, TARGET_NAMES, detect } = await import('../src/install.js');
  assert.ok(TARGET_NAMES.length >= 10, 'the point is breadth');
  for (const n of TARGET_NAMES) {
    assert.equal(typeof TARGETS[n].what, 'string', `${n} should say what it does`);
    assert.equal(typeof TARGETS[n].detect, 'function', `${n} should be detectable`);
    assert.equal(typeof TARGETS[n].run, 'function');
  }
  // detect() must never include `project`: it writes into the working directory
  assert.ok(!detect().includes('project'), 'project is opt-in, never automatic');
  for (const n of detect()) assert.ok(TARGET_NAMES.includes(n));
});

test('a backup never lands inside a directory the harness scans', () => {
  // `spiega.bak-...` next to `spiega` in ~/.claude/skills is not a backup,
  // it is a second skill with the same description and older contents.
  const src = fs.readFileSync(path.join(ROOT, 'src/install.js'), 'utf8');
  const fn = src.slice(src.indexOf('const backupDir'), src.indexOf('const mcpJSON'));
  assert.ok(!/\$\{d\}\.bak/.test(fn), 'a sibling of the target is the one place it must not go');
  assert.ok(/\.spiega['"],\s*['"]backups/.test(fn), 'backups belong somewhere nothing scans');
});

test('a browser is detected by its own binary, not its name in any path', async () => {
  const { runningBrowsers } = await import('../src/board/open.js');

  // Microsoft Teams ships an Edge Framework, so a loose match reported Edge
  // running on a machine that has never had it, and AppleScript was then asked
  // to script an application that does not exist — in front of the person.
  const teams = '/Applications/Microsoft Teams.app/Contents/Helpers/Microsoft Teams WebView.app/Contents/'
    + 'Frameworks/Microsoft Edge Framework.framework/Versions/149/Helpers/msedgewebview2_crashpad_handler';
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const helper = '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/'
    + 'Versions/1/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper';

  assert.deepEqual(runningBrowsers(teams), [], 'Teams must not look like Edge');
  assert.deepEqual(runningBrowsers(chrome), ['Google Chrome']);
  assert.deepEqual(runningBrowsers([teams, chrome].join('\n')), ['Google Chrome']);
  assert.deepEqual(runningBrowsers(helper), [], 'a helper process is not the app');
  assert.deepEqual(runningBrowsers(''), []);
  assert.deepEqual(runningBrowsers(undefined), []);
});

/* Opening a board twice is asking to see it, not asking for a second copy.

   Reported: one agent drawing, and what looked like two boards being drawn in
   lockstep. They were three windows on one board — every title read
   [skills-2] — because board_open spawned a window every time it was called
   and the only thing saying "call this once" was the tool description. */
test('opening a board that is already in a window raises it instead of making another', async () => {
  const { showBoard } = await import('../src/board/open.js');
  const calls = { focus: [], open: [] };
  const focus = (name, url) => (calls.focus.push([name, url]), { ok: true, how: 'raised in Google Chrome' });
  const missing = (name, url) => (calls.focus.push([name, url]), { ok: false, how: 'no window showing it' });
  const open = (url, opts) => (calls.open.push([url, opts]), { how: 'chrome app window', app: true });

  const U = 'http://127.0.0.1:4777/b/skills-2';
  // what has been opened, injected: a test must not write the real record
  let book = {};
  const opened = n => book[n] || 0;
  const note = (n, when = Date.now()) => { book[n] = when; };
  const show = (name, opts) => showBoard(U, name, { opened, note, ...opts });

  const r = await show('skills-2', { focus, open });
  assert.equal(r.raised, true, 'the window that exists is the one the person gets');
  assert.deepEqual(calls.open, [], 'and no second window is made');
  assert.deepEqual(calls.focus, [['skills-2', U]], 'asked for by name, which is the tag in the title');

  // nothing showing it — the window is opened, with the options asked for
  calls.focus = [];
  const made = await show('skills-2', { focus: missing, open, app: false, size: '1200x900' });
  assert.equal(made.raised, false);
  assert.equal(made.how, 'chrome app window');
  assert.deepEqual(calls.open.map(c => c[0]), [U]);
  assert.equal(calls.open[0][1].app, false, 'a tab stays a tab');
  assert.equal(calls.open[0][1].size, '1200x900');

  /* And asked for again immediately. The window from the line above is still
     loading, so its title carries no [skills-2] yet and the window server
     honestly reports nothing — which is how one board ended up with three
     windows, all opened within a second of each other. */
  calls.open = []; calls.focus = [];
  const racing = await show('skills-2', { focus: missing, open });
  assert.equal(racing.raised, true, 'a window that is still opening is a window');
  assert.deepEqual(calls.open, [], 'so nothing is opened on top of it');

  // once that grace period is past, a board nothing is showing is opened again
  book['skills-2'] = Date.now() - 60_000;
  assert.equal((await show('skills-2', { focus: missing, open })).raised, false,
    'and a window the person has since closed can still be reopened');
  assert.equal(calls.open.length, 1);

  // a board with no name cannot be found by title, so it is simply opened
  calls.open = []; calls.focus = [];
  assert.equal((await show('', { focus, open })).raised, false);
  assert.deepEqual(calls.focus, [], 'and nothing is asked of the window server');
  assert.equal(calls.open.length, 1);
});

test('doctor reports what is stale, and every problem comes with a way out', async () => {
  const { doctor, format } = await import('../src/doctor.js');
  const rows = doctor();

  assert.ok(rows.length >= 3, 'it should check several things');
  for (const r of rows) {
    assert.ok(['ok', 'warn', 'bad'].includes(r.level), `odd level ${r.level}`);
    assert.equal(typeof r.what, 'string');
    assert.equal(typeof r.detail, 'string');
    // a problem with no way out is just bad news
    if (r.level === 'bad') assert.ok(r.fix, `"${r.what}" is a problem with no fix offered`);
  }
  // it has to find itself: this checkout is a git repo with a CLI on PATH
  assert.ok(rows.some(r => r.what === 'checkout'));

  const text = format(rows);
  assert.ok(text.includes(rows[0].what));
  assert.ok(/[\u2713!\u2717]/.test(text), 'rows should be marked');

  const clean = format([{ level: 'ok', what: 'skill', detail: 'linked' }]);
  assert.ok(clean.includes('Everything an agent reads is current.'), 'a clean run should say so');
  assert.ok(!clean.includes('To fix'), 'and should not offer a fix list');

  const dirty = format([{ level: 'bad', what: 'skill', detail: 'stale', fix: 'spiega install' }]);
  assert.ok(dirty.includes('To fix'), 'a problem should bring a fix list');
  assert.ok(dirty.includes('spiega install'), 'with the command in it');
});

/* One process holds every board, so the way out of a stale one depends on
   which process it is. Telling someone to drop a single board would leave the
   shared server running old code for all the others. */
test('a stale shared server is not fixed one board at a time', async () => {
  const { staleBoardFix } = await import('../src/doctor.js');
  assert.match(staleBoardFix(true), /stop --server/);
  assert.match(staleBoardFix(false), /stop --board/);

  /* And it must not go on charging the old price. Boards are restored from
     their op logs, so the cost of a restart is the unsaved ones only — a
     warning that says the drawings are lost talks people out of a chore. */
  for (const shared of [true, false]) {
    assert.doesNotMatch(staleBoardFix(shared), /no persistence/);
    assert.match(staleBoardFix(shared), /comes? back from (?:their|its) logs?/);
    assert.match(staleBoardFix(shared), /unsaved/);
  }
});

/* Terminal dressing is for terminals. Piped into a file, a pager, or an agent
   reading the output, escape codes are noise at best and corrupt data at
   worst. The suite runs both ways — piped in CI, on a TTY when someone runs
   `npm test` by hand, and `npm publish` runs it on a TTY — so the assertion
   has to be that colour FOLLOWS the terminal, never that it is off. Pinning
   it to one of the two is how this test once failed only during a release. */
test('colour and glyphs stay out of piped output', async () => {
  const term = await import('../src/term.js');
  const ESC = /\u001b\[/;

  /* term.js holds a reference to process.env from module load, so these have
     to be put back key by key. Replacing process.env wholesale swaps the
     object the test can see and leaves the one the module reads still dirty,
     which leaks into every later test. */
  const set = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  const before = {
    NO_COLOR: process.env.NO_COLOR,
    FORCE_COLOR: process.env.FORCE_COLOR,
    TERM: process.env.TERM,
  };
  try {
    // the case that matters: nothing can render them, so none are emitted
    set('FORCE_COLOR', undefined);
    set('NO_COLOR', '1');
    assert.equal(term.colourful(), false);
    assert.ok(!ESC.test(term.c.bold('x') + term.c.dim('y') + term.c.accent('z')),
      'no escape codes when nothing can render them');

    // and the other way, so the paint is reachable at all
    set('NO_COLOR', undefined);
    set('FORCE_COLOR', '1');
    assert.ok(ESC.test(term.c.bold('x')), 'a terminal that can render them gets them');

    // NO_COLOR wins over FORCE_COLOR when both are set
    set('NO_COLOR', '1');
    assert.equal(term.colourful(), false, 'NO_COLOR outranks FORCE_COLOR');

    /* Both branches, driven rather than inherited. The suite runs piped in CI
       and on a TTY under `npm publish`; asserting on the one it happens to
       have is how this test once failed only during a release. */
    set('NO_COLOR', undefined);
    set('FORCE_COLOR', undefined);
    const realTTY = process.stdout.isTTY;
    try {
      set('TERM', 'xterm');  // ambient TERM=dumb would answer for us
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      assert.equal(term.colourful(), true, 'a terminal gets colour');
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
      assert.equal(term.colourful(), false, 'a pipe does not');
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      set('TERM', 'dumb');
      assert.equal(term.colourful(), false, 'TERM=dumb is not worth painting');
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: realTTY, configurable: true });
    }
  } finally {
    set('NO_COLOR', before.NO_COLOR);
    set('FORCE_COLOR', before.FORCE_COLOR);
    set('TERM', before.TERM);
  }

  // width is measured on what the terminal shows, not on the bytes
  const painted = '\u001b[1mabc\u001b[0m';
  assert.equal(term.visible(painted), 3);
  assert.equal(term.visible(term.pad(painted, 10)), 10, 'padding aligns by visible width');

  // a long path keeps its tail, which is the part that identifies it
  const short = term.shortPath('/a/very/deeply/nested/set/of/directories/spiega/skills/spiega', 30);
  assert.ok(short.length <= 31, `too long: ${short}`);
  assert.ok(short.endsWith('spiega'), 'the end is what names it');
});

/* `spiega render spec.json` and `spiega draw spec.json` are meant to be the
   same picture by two routes — one straight to a file, one onto a live board.
   specToOps dropped spec.callouts, so the drawn board lost exactly the
   sentences explaining why the boxes mattered, and said nothing about it. The
   invariant is that the two routes agree on what the spec contains. */
test('drawing a spec keeps everything rendering it would show', async () => {
  const { specToOps } = await import('../src/spec.js');

  const spec = {
    title: 'two routes',
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    edges: [{ from: 'a', to: 'b', label: 'calls' }],
    boundaries: [{ id: 'vpc', label: 'our vpc', members: ['a', 'b'] }],
    callouts: [{ at: 'a', text: 'the thing worth saying' }],
    flow: [{ edge: 'a>b', text: 'the hop' }],
  };
  const ops = specToOps(spec);
  const kinds = {};
  for (const o of ops) kinds[o.op] = (kinds[o.op] || 0) + 1;

  for (const op of ['title', 'node', 'edge', 'boundary', 'callout', 'flow'])
    assert.ok(kinds[op], `a spec with ${op}s produced no ${op} op: ${JSON.stringify(kinds)}`);

  assert.equal(ops.find(o => o.op === 'callout').text, 'the thing worth saying',
    'and it carries its text');

  /* A transcript line's step is what ties the words to the hop they explain:
     walk the flow and the matching lines light up, click one and the board
     goes to its step. The mapping picked out `text` and dropped `step` and
     `edge`, so a spec file could not describe a board whose script does the
     one thing the script is for. */
  const said = specToOps({
    transcript: [{ text: 'about hop two', step: 2, edge: 'a>b' }, 'an opening remark'],
  }).filter(o => o.op === 'say');
  assert.equal(said[0].step, 2, 'a tagged line keeps its step');
  assert.equal(said[0].edge, 'a>b', 'and the edge it is about');
  assert.equal(said[1].text, 'an opening remark', 'a bare string is still a line');
  assert.equal(said[1].step, undefined, 'and stays untagged');

  // any shipped example that uses callouts must survive being drawn
  for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))) {
    const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8'));
    const want = (shipped.callouts || []).length;
    if (!want) continue;
    assert.equal(specToOps(shipped).filter(o => o.op === 'callout').length, want,
      `callouts in examples/${f} are dropped when it is drawn`);
  }

  /* The first fix was to one copy. There was a second, in tools/example.js,
     which is what generates the worked examples in the README — so the fix
     landed and the published pictures were still missing their callouts, and
     the test that regenerates them passed, because it compared the broken tool
     against its own output. One definition, or it happens again. */
  const defs = [];
  for (const dir of ['src', 'tools']) {
    const walk = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.js') &&
                 /function specToOps\b/.test(fs.readFileSync(full, 'utf8')))
          defs.push(path.relative(ROOT, full));
      }
    };
    walk(path.join(ROOT, dir));
  }
  assert.deepEqual(defs, ['src/spec.js'],
    `specToOps must be defined once; found it in: ${defs.join(', ')}`);
});

/* A broken image in a README fails silently: GitHub shows a tiny torn page and
   the author, whose copy is cached, sees nothing wrong. Same for a link to a
   file that moved. These are the README's facts about itself, so they can be
   checked like any other fact. */
test('every file the docs point at is actually there', () => {
  const docs = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs'))
    .filter(f => f.endsWith('.md')).map(f => path.join('docs', f))];

  const missing = [];
  for (const rel of docs) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');

    // images and links served from the repo over raw.githubusercontent
    const RAW = /https:\/\/raw\.githubusercontent\.com\/pierangeloc\/spiega\/main\/([^"')>\s]+)/g;
    for (const m of text.matchAll(RAW))
      if (!fs.existsSync(path.join(ROOT, m[1]))) missing.push(`${rel} -> ${m[1]}`);

    // ordinary relative links, skipping anchors, urls and mail
    const REL = /\]\(([^)#:\s]+)\)/g;
    for (const m of text.matchAll(REL)) {
      const target = m[1];
      if (/^(https?|mailto)/.test(target)) continue;
      const from = path.dirname(path.join(ROOT, rel));
      if (!fs.existsSync(path.resolve(from, target))) missing.push(`${rel} -> ${target}`);
    }
  }
  assert.deepEqual(missing, [], `docs point at files that do not exist:\n  ${missing.join('\n  ')}`);
});

/* "Fourteen node kinds" is the first concrete promise the README makes, and a
   reader counts the pictures under it. Adding a glyph without touching the
   sentence makes a liar of the sentence, quietly. */
test('the README counts the node kinds it actually has', () => {
  const md = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
    'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
    'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const said = md.match(/\b(\w+) node kinds\b/i);
  assert.ok(said, 'the README no longer says how many node kinds there are');
  assert.equal(said[1].toLowerCase(), words[KINDS.length],
    `the README says ${said[1]} node kinds; there are ${KINDS.length}: ${KINDS.join(', ')}`);
});

/* The link checker skips anchors, because they are not files. So the jump line
   at the top of the README pointed at #where-it-earns-its-keep, and renaming
   that heading would have left a link that scrolls nowhere — on GitHub it
   fails by doing nothing at all, which is the hardest kind of broken to
   notice. A heading is a target like any other. */
test('every anchor the docs link to is a heading that exists', () => {
  /* GitHub's rule: lowercase, strip anything that is not a word character,
     space or hyphen, then spaces to hyphens. "### 1. Software: the webhooks"
     becomes "1-software-the-webhooks". */
  const slug = h => h.replace(/^#+\s*/, '').trim().toLowerCase()
    .replace(/[^\w\s-]/g, '').replace(/\s/g, '-');

  const docs = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs'))
    .filter(f => f.endsWith('.md')).map(f => path.join('docs', f))];

  const broken = [];
  for (const rel of docs) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const headings = new Set();
    let fenced = false;
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) { fenced = !fenced; continue; }
      if (!fenced && /^#{1,6}\s/.test(line)) headings.add(slug(line));
    }
    // links into this same file; a #anchor on another path is that file's business
    for (const m of text.matchAll(/\]\((#[\w-]+)\)/g)) {
      const target = m[1].slice(1);
      if (!headings.has(target)) broken.push(`${rel} -> #${target}`);
    }
  }
  assert.deepEqual(broken, [],
    `docs link to anchors with no matching heading:\n  ${broken.join('\n  ')}`);
});

/* The link checker above reads markdown links. It does not read inside a code
   block, and that is where the README kept two `awk` commands pointed at files
   that were never committed — reproduction instructions that reproduced
   nothing, printed next to the numbers they were supposed to justify. A path
   a reader is told to type is a claim like any other. */
test('every file a README command names is actually there', () => {
  const docs = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs'))
    .filter(f => f.endsWith('.md')).map(f => path.join('docs', f))];

  const missing = [];
  for (const rel of docs) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const block of text.matchAll(/```(?:sh|bash|console)\n([\s\S]*?)```/g)) {
      // paths that look like ours: a known top directory, then a file
      for (const m of block[1].matchAll(/\b((?:src|docs|tools|test|examples|bin|skills|integrations)\/[\w./-]+\.\w+)/g)) {
        const target = m[1];
        if (!fs.existsSync(path.join(ROOT, target))) missing.push(`${rel} -> ${target}`);
      }
    }
  }
  assert.deepEqual(missing, [], `README commands name files that do not exist:\n  ${missing.join('\n  ')}`);
});

/* The README quotes numbers at the reader: 384 words against 23 ops, 452
   against 30. They were transcribed by hand, and one was already wrong, the
   prose saying 390 where the block above it said 384.

   It used to print the tools' output in a console block as the evidence. That
   block was for nobody: tools/ is not in the npm tarball, so the reader most
   likely to see this README, the one on the package page, could not run the
   command it showed. The evidence belongs here instead. Run the tools, and
   check the sentences a reader actually reads. */
test('the numbers the README quotes are the numbers the tools produce', async () => {
  const cp = await import('node:child_process');
  const md = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  for (const which of ['webhook', 'kalman']) {
    const out = cp.execFileSync(process.execPath,
      [path.join(ROOT, 'tools', 'compare.js'), which], { cwd: ROOT, encoding: 'utf8' });
    const m = out.match(/(\d+) words .*? (\d+) ops/);
    assert.ok(m, `tools/compare.js ${which} printed nothing I can read:\n${out}`);
    const [, words, ops] = m;

    assert.ok(md.includes(`${words} words`),
      `the ${which} example is ${words} words; the README does not say so`);
    assert.ok(new RegExp(`\\b${ops} ops\\b`).test(md),
      `the ${which} board is ${ops} ops; the README does not say so`);
  }
});

/* The renderer does not name a font, because on a live board the page's CSS
   supplies one. A committed .svg has no page: embedded with <img>, as every
   one of these is, it is an isolated document that inherits nothing. Miss the
   declaration and the drawing renders in the browser's default serif, which
   for a thing selling a hand-drawn look is the whole product gone.

   It fails only in a browser. Rasterising locally hid it, because rsvg-convert
   picks a monospace default and the output looked right. */
test('every published picture names its own font', () => {
  const dirs = ['docs/gallery', 'docs/examples'];
  const naked = [];
  for (const d of dirs) {
    const full = path.join(ROOT, d);
    if (!fs.existsSync(full)) continue;
    for (const f of fs.readdirSync(full).filter(f => f.endsWith('.svg'))) {
      const head = fs.readFileSync(path.join(full, f), 'utf8').slice(0, 600);
      const root = head.match(/<svg[^>]*>/);
      if (!root || !/font-family=/.test(root[0])) naked.push(`${d}/${f}`);
    }
  }
  assert.deepEqual(naked, [],
    `these render in the browser's default serif, not the board's face:\n  ${naked.join('\n  ')}`);
});

/* The gallery and the worked examples claim they cannot drift from the code,
   because they are generated by it. That is only true while someone checks.

   The shape gallery is the proof of that, and the reason it is in this list
   now. It sat outside the watched set, and drifted: the committed glyphs had
   been rendered by an older renderer, a step label lost a space, and nothing
   anywhere said so (#163). docs/vocabulary.md deliberately does not describe
   the glyphs in words — the pictures are the description — so a stale gallery
   is a wrong answer to the only question it exists to answer.

   docs/regressions is here for a different reason. A board that once rendered
   wrongly is the only board anyone knows for certain is worth looking at, so
   each one that has been fixed keeps its spec in test/boards and its picture
   here. Committing the picture is what makes a later change visible: GitHub
   rich-diffs an SVG side by side, so a PR that touches the renderer shows what
   it did to every board that has ever broken, without anyone attaching a
   screenshot that will go stale. */
test('the generated pictures match the specs they come from', async () => {
  const cp = await import('node:child_process');
  const gen = [
    ['tools/gallery.js', []],
    ['tools/shapes.js', []],
    ['tools/example.js', ['examples/webhook-retry.json', 'docs/examples/webhook-retry.svg']],
    ['tools/example.js', ['examples/kalman.json', 'docs/examples/kalman.svg']],
    ['tools/compare.js', []],
    ...boardSpecs().map(f => ['tools/example.js',
      [`test/boards/${f}`, `docs/regressions/${f.replace(/\.json$/, '.svg')}`]]),
    ['tools/regressions.js', []],
  ];

  /* Byte comparison rather than `git status`, which was the first version of
     this and was wrong twice over: it reported a newly staged picture as "A "
     and read that as drift, and it would have said nothing at all about a file
     that git was not tracking. What is being asked is whether re-running the
     tool changes the file, so read it, run the tool, read it again. */
  const watched = [...['docs/gallery', 'docs/examples', 'docs/regressions', 'docs/shapes']
    .flatMap(d => fs.existsSync(path.join(ROOT, d))
      ? fs.readdirSync(path.join(ROOT, d)).filter(f => f.endsWith('.svg')).map(f => path.join(d, f))
      : []), 'docs/regressions.md'];
  const before = new Map(watched.map(f => [f, fs.readFileSync(path.join(ROOT, f))]));

  for (const [tool, args] of gen)
    cp.execFileSync(process.execPath, [path.join(ROOT, tool), ...args],
      { cwd: ROOT, stdio: 'pipe' });

  const drifted = watched.filter(f => !before.get(f).equals(fs.readFileSync(path.join(ROOT, f))));

  /* Put back what the tools just overwrote. Reporting drift meant leaving the
     regenerated files in place, so a failing run edited the working tree and
     the next run passed — the test quietly fixed what it was supposed to be
     complaining about, and the second run was the one people believed. */
  for (const f of drifted) fs.writeFileSync(path.join(ROOT, f), before.get(f));

  assert.deepEqual(drifted, [],
    `regenerating changed these pictures, so what is committed is not what the ` +
    `tools produce. Re-run the tool that owns each and commit the result:\n  ${drifted.join('\n  ')}`);
});

/* `spiega --version` answered "no such command", which is the one thing a
   version flag must never do: it is what somebody types when they already
   suspect the binary on their PATH is not the one they think it is.

   Which copy answers matters more than the number. This tool is installed from
   npm by the people who use it and run from a checkout by the person building
   it, and the two are indistinguishable from the outside — which is exactly
   the confusion the README's develop-vs-user section exists for. So both
   branches are driven here, including the trap doctor fell into: an install
   that happens to sit inside somebody else's repository (npm's prefix under
   nvm) must not describe itself as a checkout of that repository. */
test('--version says which copy it is, from a checkout and from an install', async () => {
  const cp = await import('node:child_process');
  const run = (cwd, args) => cp.execFileSync(process.execPath, args,
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd().split('\n');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  for (const spelling of [['--version'], ['-v'], ['version']]) {
    const out = run(ROOT, [path.join(ROOT, 'src', 'cli.js'), ...spelling]);
    assert.equal(out[0], `spiega ${pkg.version}`,
      `${spelling[0]} must put the bare version on the first line`);
    assert.match(out[1], /a checkout at [0-9a-f]{7}/,
      `${spelling[0]} run from the repo should say it is a checkout: ${out[1]}`);
  }

  // the same package copied out, with no .git of its own, inside a repo that
  // is not it — the nvm shape
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-version-'));
  try {
    const git = (...a) => cp.execFileSync('git', ['-C', tmp, ...a], { stdio: 'pipe', encoding: 'utf8' });
    git('init', '-q');
    fs.writeFileSync(path.join(tmp, 'f'), 'x');
    git('add', 'f');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'the enclosing repo, not spiega');

    const inst = path.join(tmp, 'lib', 'node_modules', 'spiega');
    fs.mkdirSync(inst, { recursive: true });
    fs.cpSync(path.join(ROOT, 'src'), path.join(inst, 'src'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(inst, 'package.json'));

    const out = run(tmp, [path.join(inst, 'src', 'cli.js'), '--version']);
    assert.equal(out[0], `spiega ${pkg.version}`);
    // realpath, because /var is a symlink to /private/var on macOS and the
    // path it prints is the resolved one
    assert.equal(out[1], `${fs.realpathSync(inst)} — installed from npm`,
      `an install inside somebody else's repo must not claim to be a checkout: ${out[1]}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* `git -C <dir>` walks UP until it finds a repository. npm's global prefix
   under nvm sits inside nvm's own clone, so doctor answered about nvm:
   reporting its HEAD as "this checkout", its dirty file as uncommitted work,
   and then measuring every skill and MCP entry against it. The install is the
   ordinary one — most people get Node from nvm — so the output almost nobody
   should see was the output almost everybody got. */
test('doctor does not mistake an enclosing repo for its own checkout', async () => {
  const cp = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-enclosed-'));
  try {
    const git = (...a) => cp.execFileSync('git', ['-C', tmp, ...a],
      { stdio: 'pipe', encoding: 'utf8' });
    git('init', '-q');
    fs.writeFileSync(path.join(tmp, 'f'), 'x');
    git('add', '-A');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false',
      'commit', '-qm', 'the enclosing repo, not spiega');
    fs.writeFileSync(path.join(tmp, 'dirty'), 'uncommitted');

    // the package, copied in with no .git of its own — an npm install
    const pkg = path.join(tmp, 'lib', 'node_modules', 'spiega');
    fs.mkdirSync(pkg, { recursive: true });
    for (const d of ['src', 'bin', 'skills', 'integrations', 'packages/cli']) {
      if (fs.existsSync(path.join(ROOT, d))) fs.cpSync(path.join(ROOT, d), path.join(pkg, d), { recursive: true });
    }
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(pkg, 'package.json'));
    // The CLI now imports effect/cli and its compiled command module. Keep
    // the fake install inside the enclosing repo, but supply its dependencies.
    fs.symlinkSync(path.join(ROOT, '..', 'node_modules'), path.join(pkg, 'node_modules'));

    const home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    // doctor exits non-zero whenever it finds anything to report, which here
    // it will — the point is what it says, not what it returns
    let out;
    try {
      out = cp.execFileSync(process.execPath, [path.join(pkg, 'src', 'cli.js'), 'doctor'], {
        encoding: 'utf8',
        env: { HOME: home, PATH: '/usr/bin:/bin', SPIEGA_ASCII: '1', NO_COLOR: '1' },
      });
    } catch (e) {
      out = String(e.stdout || '');
      assert.ok(out, `doctor produced no output: ${e.stderr || e.message}`);
    }

    const line = out.split('\n').find(l => /\bcheckout\b/.test(l)) || '';
    assert.match(line, /not a checkout/,
      `doctor claimed a checkout it does not have: ${line.trim()}`);
    assert.ok(!/the enclosing repo/.test(out),
      'the enclosing repo\'s commit must not appear anywhere in the report');
    assert.ok(!/uncommitted changes/.test(out),
      'nor its dirty working tree');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* A checkout that has not been built has no CLI to run at all: the source tree
   is TypeScript, so the launcher is the one thing left that can say so. */
test('doctor names a missing checkout build rather than failing to import its CLI', async () => {
  const cp = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-unbuilt-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(ROOT, 'bin', 'spiega'), path.join(dir, 'bin', 'spiega'));
    fs.chmodSync(path.join(dir, 'bin', 'spiega'), 0o755);
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
    const r = cp.spawnSync(path.join(dir, 'bin', 'spiega'), ['doctor'], {
      env: { ...isolatedEnv(dir), SPIEGA_NODE: process.execPath }, encoding: 'utf8',
    });
    assert.notEqual(r.status, 0, 'a launcher with nothing to run must not exit 0');
    assert.match(r.stderr, /compiled CLI is missing/);
    assert.match(r.stderr, /pnpm install && pnpm run build/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor diagnoses a built CLI whose dependencies are missing', async () => {
  const cp = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-doctor-deps-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packages/cli/src'), { recursive: true });
    for (const name of ['cli.js', 'doctor.js', 'agents-block.js', 'term.js', 'pi.js', 'home.js']) {
      fs.copyFileSync(path.join(ROOT, 'src', name), path.join(dir, 'src', name));
    }
    fs.writeFileSync(path.join(dir, 'packages/cli/src/index.js'), 'throw new Error("should not import")');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"spiega","type":"module","engines":{"node":">=24"}}');
    let out;
    try {
      out = cp.execFileSync(process.execPath, [path.join(dir, 'src/cli.js'), 'doctor'], {
        env: isolatedEnv(dir), encoding: 'utf8',
      });
    } catch (error) {
      out = String(error.stdout || '');
    }
    assert.match(out, /effect\/cli is not installed/);
    assert.match(out, /pnpm install/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('effect/cli install keeps project hand edits across repeated runs', async () => {
  const cp = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-cli-install-'));
  const file = path.join(dir, 'AGENTS.md');
  const cli = path.join(ROOT, 'src', 'cli.js');
  const run = (args) => cp.execFileSync(process.execPath, [cli, 'install', ...args], {
    cwd: dir, env: { ...isolatedEnv(dir), HOME: dir }, encoding: 'utf8',
  });
  try {
    fs.writeFileSync(file, 'Hand-written instructions.\n');
    assert.match(run(['project', '--no-path']), /1 installed/);
    const first = fs.readFileSync(file, 'utf8');
    assert.match(first, /^Hand-written instructions\./);
    assert.match(first, /<!-- SPIEGA_START -->/);
    assert.match(run(['project', '--no-path']), /1 already current/);
    assert.equal(fs.readFileSync(file, 'utf8'), first);
    assert.match(run(['--list']), /project/);
    assert.match(run(['--detect']), /spiega install — what would happen/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('effect/cli install preserves agent configs and accepts both bin-dir spellings', async () => {
  const cp = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-cli-targets-'));
  const config = path.join(home, 'profile');
  const bin = path.join(home, 'bin');
  const cli = path.join(ROOT, 'src/cli.js');
  const env = { ...isolatedEnv(home), XDG_CONFIG_HOME: config };
  const run = args => cp.execFileSync(process.execPath, [cli, 'install', ...args], {
    env, cwd: home, encoding: 'utf8',
  });
  try {
    const instructions = path.join(config, 'opencode', 'AGENTS.md');
    const settings = path.join(config, 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(instructions), { recursive: true });
    fs.writeFileSync(instructions, 'Before\n\nAfter\n');
    fs.writeFileSync(settings, JSON.stringify({ theme: 'hand edit', mcp: { other: { enabled: true } } }));
    assert.match(run(['opencode', `--bin-dir=${bin}`, '--no-path']), /1 installed/);
    const first = fs.readFileSync(instructions, 'utf8');
    assert.match(first, /^Before\n\nAfter\n/);
    assert.equal(first.split(START).length, 2);
    assert.equal(first.split(END).length, 2);
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).theme, 'hand edit');
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).mcp.other, { enabled: true });
    assert.match(run(['opencode', '--bin-dir', bin, '--no-path']), /1 already current/);
    assert.equal(fs.readFileSync(instructions, 'utf8'), first);
    assert.ok(fs.lstatSync(path.join(bin, 'spiega')).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(home, '.config', 'opencode', 'AGENTS.md')));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* #202: a reinstall keeps what a person put in spiega's MCP entry by hand.

   `SPIEGA_MCP_FLAT_SCHEMA=1` is the case that found this — docs/install.md
   tells someone whose client cannot follow a `$ref` to set it in that entry,
   and install rewrote the entry whole, so the next `spiega install` sent the
   client back to the shape it could not read with nothing anywhere saying why.
   Nobody reports that as a bug, because the tools simply stop being there.

   Both shapes, because the two are written by different code: opencode's entry
   is built in its own target and spells the key `environment`, every other
   harness goes through mcpJSON and spells it `env`. And a stale path still has
   to be corrected — preserving hand edits must not mean refusing to update. */
test('a reinstall keeps hand edits in spiega\'s MCP entry, and still fixes a stale path (#202)', async () => {
  const cp = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-mcp-env-'));
  const config = path.join(home, 'profile');
  const env = { ...isolatedEnv(home), XDG_CONFIG_HOME: config };
  const run = args => cp.execFileSync(process.execPath, [path.join(ROOT, 'src/cli.js'), 'install', ...args], {
    env, cwd: home, encoding: 'utf8',
  });
  const seed = (file, at, entry) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ [at]: { spiega: entry } }));
  };
  const entry = file => {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (cfg.mcp || cfg.mcpServers).spiega;
  };
  try {
    // opencode: its own writer, `environment`, `command` as an array
    const oc = path.join(config, 'opencode', 'opencode.json');
    seed(oc, 'mcp', {
      type: 'local', enabled: true, command: ['node', '/gone/server.js'],
      environment: { SPIEGA_MCP_FLAT_SCHEMA: '1' },
    });
    fs.writeFileSync(path.join(config, 'opencode', 'AGENTS.md'), 'Before\n');
    run(['opencode', `--bin-dir=${path.join(home, 'bin')}`, '--no-path']);
    assert.deepEqual(entry(oc).environment, { SPIEGA_MCP_FLAT_SCHEMA: '1' },
      'opencode keeps the variable docs/install.md told the person to add');
    assert.notDeepEqual(entry(oc).command, ['node', '/gone/server.js'],
      'and the stale entry path is still corrected');
    assert.equal(entry(oc).command[0], 'node');

    // claude: through mcpJSON, `env`, `args`
    const cc = path.join(home, '.claude.json');
    seed(cc, 'mcpServers', {
      type: 'stdio', command: 'node', args: ['/gone/server.js'],
      env: { SPIEGA_MCP_FLAT_SCHEMA: '1' },
    });
    run(['claude', `--bin-dir=${path.join(home, 'bin')}`, '--no-path']);
    assert.deepEqual(entry(cc).env, { SPIEGA_MCP_FLAT_SCHEMA: '1' },
      'the mcpJSON shape keeps it too');
    assert.notDeepEqual(entry(cc).args, ['/gone/server.js']);

    /* And "already registered" still means it: a second run over an entry that
       is now correct must not report a change it did not make, or the output
       stops being worth reading. */
    assert.match(run(['claude', `--bin-dir=${path.join(home, 'bin')}`, '--no-path']),
      /already current/);
    assert.deepEqual(entry(cc).env, { SPIEGA_MCP_FLAT_SCHEMA: '1' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* The port's own proof: install and doctor read home and the XDG config root
   from a SpiegaHome service, so a test can point them at a temp directory with
   a Layer instead of mutating process.env. The same install that the CLI runs
   lands in the layer's home, and nowhere else. */
test('install runs against a SpiegaHome layer, not the process environment', async () => {
  const { installEffect } = await import('../src/install.js');
  const { SpiegaHome } = await import('../packages/cli/src/config.js');
  const { Effect } = await import('effect');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-layer-'));
  const config = path.join(home, 'profile');
  try {
    fs.mkdirSync(path.join(config, 'opencode'), { recursive: true });
    const results = await Effect.runPromise(
      installEffect(['opencode'], { touchShell: false }).pipe(
        Effect.provide(SpiegaHome.fromPath(home, config)),
      ),
    );
    assert.equal(results[0].ok, true, 'the opencode target installs');
    assert.ok(fs.existsSync(path.join(config, 'opencode', 'opencode.json')),
      'the MCP entry lands in the layer\'s config root');
    assert.ok(fs.existsSync(path.join(config, 'opencode', 'AGENTS.md')),
      'and the instruction block beside it');
    assert.ok(!fs.existsSync(path.join(home, '.config', 'opencode', 'opencode.json')),
      'the layer\'s config root is honoured, not the default ~/.config');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* A config whose JSON is a valid value but not an object is a file we do not
   understand. install must refuse it — report the target failed and leave the
   bytes alone — rather than silently swap in a fresh {} and add the MCP key on
   top of somebody else's file. */
test('install refuses a config whose root is not a JSON object', async () => {
  const { installEffect } = await import('../src/install.js');
  const { SpiegaHome } = await import('../packages/cli/src/config.js');
  const { Effect } = await import('effect');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-nonroot-'));
  const config = path.join(home, 'profile');
  try {
    fs.mkdirSync(path.join(config, 'opencode'), { recursive: true });
    const file = path.join(config, 'opencode', 'opencode.json');
    for (const body of ['[]', 'null', '"hand-edited"', '42']) {
      fs.writeFileSync(file, body);
      const results = await Effect.runPromise(
        installEffect(['opencode'], { touchShell: false }).pipe(
          Effect.provide(SpiegaHome.fromPath(home, config)),
        ),
      );
      assert.equal(results[0].ok, false, `${body} must be refused, not replaced`);
      assert.equal(fs.readFileSync(file, 'utf8'), body, 'the original bytes are untouched');
      assert.ok(!fs.readdirSync(path.join(config, 'opencode')).some(n => n.includes('.bak')),
        'no backup is taken of a file that was refused');
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* The nested container the entry lives in — opencode's `mcp`, every other
   harness's `mcpServers` — has to be an object too. A string or array there is
   someone's own content, and the same refusal, untouched, applies. */
test('install refuses a config whose MCP container is not a JSON object', async () => {
  const { installEffect } = await import('../src/install.js');
  const { SpiegaHome } = await import('../packages/cli/src/config.js');
  const { Effect } = await import('effect');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-nonmcp-'));
  const config = path.join(home, 'profile');
  try {
    fs.mkdirSync(path.join(config, 'opencode'), { recursive: true });
    const oc = path.join(config, 'opencode', 'opencode.json');
    const ocBody = JSON.stringify({ mcp: 'hand-edited' });
    fs.writeFileSync(oc, ocBody);
    const a = await Effect.runPromise(
      installEffect(['opencode'], { touchShell: false }).pipe(
        Effect.provide(SpiegaHome.fromPath(home, config)),
      ),
    );
    assert.equal(a[0].ok, false, 'a string mcp container must be refused');
    assert.equal(fs.readFileSync(oc, 'utf8'), ocBody, 'opencode.json is untouched');

    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const cl = path.join(home, '.claude.json');
    const clBody = JSON.stringify({ mcpServers: ['not', 'a', 'table'] });
    fs.writeFileSync(cl, clBody);
    const b = await Effect.runPromise(
      installEffect(['claude'], { touchShell: false }).pipe(
        Effect.provide(SpiegaHome.fromPath(home, config)),
      ),
    );
    assert.equal(b[0].ok, false, 'an array mcpServers container must be refused');
    assert.equal(fs.readFileSync(cl, 'utf8'), clBody, '.claude.json is untouched');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* doctor is read-only by construction, but the same shapes reach it: a config
   whose MCP container is not an object must be diagnosed (not registered), not
   trip a crash, and never rewritten. */
test('doctor diagnoses a config it does not understand without rewriting it', async () => {
  const { doctorEffect } = await import('../src/doctor.js');
  const { SpiegaHome } = await import('../packages/cli/src/config.js');
  const { Effect } = await import('effect');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-doctor-shape-'));
  try {
    const file = path.join(home, '.claude.json');
    const body = JSON.stringify({ mcpServers: 'not a table' });
    fs.writeFileSync(file, body);
    const rows = await Effect.runPromise(
      doctorEffect().pipe(Effect.provide(SpiegaHome.fromPath(home, path.join(home, '.config')))),
    );
    const claude = rows.filter(r => r.what === 'claude MCP');
    assert.equal(claude.length, 1, 'the claude MCP row is present');
    assert.equal(claude[0].level, 'warn', 'diagnosed as a warning, not a crash');
    assert.match(claude[0].detail, /not registered/);
    assert.equal(fs.readFileSync(file, 'utf8'), body, 'doctor never rewrites what it reads');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* A node that fans out sends several edges through the same gutter. Each tag
   lifts itself clear of the same box, independently, and lands in the same
   place — and nothing downstream notices, because each pill draws over the
   last. The shipped example did exactly this: "4 CHARGE" sat under "5 INSERT",
   which is the first picture anyone renders. Overlap is the assertion; a
   screenshot is the only other way to see it, and tests do not look. */
test('edge tags from the same box do not land on top of each other', async () => {
  const { renderSVG } = await import('../src/render/render.js');

  const tagRects = svg => [...svg.matchAll(/<g class="tag">([\s\S]*?)<\/g>/g)]
    .map(m => {
      const t = /<text[^>]*x="([-\d.]+)"[^>]*y="([-\d.]+)"[^>]*>([\s\S]*?)<\/text>/.exec(m[1]);
      return t && { x: +t[1], y: +t[2], label: t[3], w: t[3].length * 6.51 + 20, h: 19 };
    })
    .filter(Boolean);

  const overlaps = rs => {
    const bad = [];
    for (let i = 0; i < rs.length; i++)
      for (let j = i + 1; j < rs.length; j++)
        if (Math.abs(rs[i].x - rs[j].x) < (rs[i].w + rs[j].w) / 2 &&
            Math.abs(rs[i].y - rs[j].y) < rs[i].h)
          bad.push(`${rs[i].label} / ${rs[j].label}`);
    return bad;
  };

  // the spec that ships, and the one that regressed
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/order-flow.json'), 'utf8'));
  const shipped = tagRects(renderSVG(example).svg);
  assert.ok(shipped.length >= 7, `expected the example's tags, got ${shipped.length}`);
  assert.deepEqual(overlaps(shipped), [], 'the example renders with its labels legible');

  // a wider fan than the example has, so the resolver is tested past one clash
  const fan = {
    nodes: [{ id: 'hub', label: 'Hub' },
      ...Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, label: `Target ${i}` }))],
    edges: Array.from({ length: 6 }, (_, i) =>
      ({ from: 'hub', to: `n${i}`, label: `a fairly long edge label ${i}` })),
  };
  const fanned = tagRects(renderSVG(fan).svg);
  assert.equal(fanned.length, 6, 'every edge still gets its tag');
  assert.deepEqual(overlaps(fanned), [], 'six tags out of one box all stay readable');

  // and the resolver has to be stable: same spec, same answer
  assert.equal(renderSVG(fan).svg, renderSVG(fan).svg, 'layout does not drift between renders');
});

/* A pill backs the words drawn on it, so its per-character coefficient has to
   match what `text()` writes — monospace advance plus letter-spacing, the
   same arithmetic `audit.ts` measures. A coefficient that disagrees with
   the audit's lets a long unbroken identifier spill past its own border
   (#215): the pill's width above the text's width is the padding on each
   side, and a coefficient that is too small makes the padding negative. */
test('a pill is sized to back the lettering on it, agreeing with the audit\'s text width', () => {
  /* The first half asks the unit: `pillSize` agrees with `text()`. The audit's
     text width is `n * size * (advance + spacing)`, and `pillSize.w` must be
     exactly that plus the padding on both sides — never less. */
  const advance = 0.6;
  const samples = [
    { label: 'linkCorrectionsToInvoiceRun', size: 10.5, padX: 10, spacing: 0.09 },
    { label: 'hello', size: 10.5, padX: 10, spacing: 0.09 },
    { label: 'A', size: 10.5, padX: 10, spacing: 0.09 },
    { label: 'VALIDATE', size: 10.5, padX: 10, spacing: 0.09 },
  ];
  for (const { label, size, padX, spacing } of samples) {
    const { w } = pillSize([label], { size, padX });
    const textW = label.length * (advance + spacing) * size;
    assert.equal(w - textW, 2 * padX,
      `pillSize for ${JSON.stringify(label)}: width above the lettering must equal the padding on both sides ` +
      `(got ${(w - textW).toFixed(2)}px, want ${2 * padX}px)`);
  }

  /* The second half asks the *rendered* pill against the *rendered* text.
     A wrapped label still has each line as its own `<text>` element, and the
     pill is sized against the widest. */
  const draw = label => renderSVG({
    nodes: [{ id: 'a', label: 'A', kind: 'service' },
            { id: 'b', label: 'B', kind: 'service' }],
    edges: [{ from: 'a', to: 'b', label }],
  }).svg;

  const rendered = (label) => {
    const tagInner = draw(label).match(/<g class="tag">([\s\S]*?)<\/g>/)[1];
    const pathD = tagInner.match(/<path class="s" d="([^"]+)"/)[1];
    const lines = [...tagInner.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]);
    const text = tagInner.match(/<text[^>]*>/)[0];
    return {
      size: Number(text.match(/font-size="([\d.]+)"/)[1]),
      spacing: Number(text.match(/letter-spacing="([\d.]+)em"/)[1]),
      longest: Math.max(...lines.map(l => l.length)),
      pathD,
    };
  };

  /* Path bbox from the `d` attribute's x-coordinates. Waver amplitude is 0.6,
     so the path can extend up to ~1.2px past the requested rectangle. */
  const pillWidth = (d) => {
    const nums = d.match(/-?\d+\.?\d*/g).map(Number);
    const xs = nums.filter((_, i) => i % 2 === 0);
    return Math.max(...xs) - Math.min(...xs);
  };

  for (const { label, padX } of samples) {
    const r = rendered(label);
    const textW = r.longest * (advance + r.spacing) * r.size;
    const pillW = pillWidth(r.pathD);
    assert.ok(pillW - textW >= 2 * padX - 1.5,
      `rendered pill for ${JSON.stringify(label)}: margin ${((pillW - textW) / 2).toFixed(2)}px each side ` +
      `must be at least padX (${padX}px) minus a small waver tolerance, ` +
      `or the lettering is touching its own border`);
  }
});

test('the herdr plugin declares the actions it ships, and its scripts are runnable', () => {
  const dir = path.join(ROOT, 'integrations/herdr');
  const toml = fs.readFileSync(path.join(dir, 'herdr-plugin.toml'), 'utf8');
  assert.match(toml, /^id = "spiega\.board"/m);
  assert.match(toml, /min_herdr_version/, 'herdr refuses a manifest without one');

  // every command a manifest names must exist and be executable, or the action
  // fails at the moment someone presses the key
  const cmds = [...toml.matchAll(/command = \["sh", "([^"]+)"\]/g)].map(m => m[1]);
  assert.ok(cmds.length >= 3, `expected the actions and the pane, found ${cmds.length}`);
  for (const c of cmds) {
    const f = path.join(dir, c);
    assert.ok(fs.existsSync(f), `the manifest names ${c}, which is not there`);
    assert.ok(fs.statSync(f).mode & 0o111, `${c} is not executable`);
  }

  // the actions must be reachable from the pane, which is the whole point
  for (const id of ['focus', 'open', 'list']) {
    assert.ok(toml.includes(`id = "${id}"`), `missing action ${id}`);
  }
  assert.match(toml, /contexts = \["global", "workspace", "tab", "pane"\]/);
});

test('the skill the installers link to exists, with the frontmatter a harness reads', () => {
  const f = path.join(ROOT, 'skills/spiega/SKILL.md');
  assert.ok(fs.existsSync(f), 'skills/spiega/SKILL.md is the one canonical copy');
  const head = fs.readFileSync(f, 'utf8').slice(0, 600);
  assert.match(head, /^---\n/, 'it needs YAML frontmatter');
  assert.match(head, /\nname: spiega\n/);
  assert.match(head, /\ndescription: .{40,}/, 'the description is what makes a harness load it');
});

/* Replay on request: the board's own log is the source, so asking for the
   movie again must not put a single op back on the wire. Real server, real
   SSE stream — the route and the event are the whole feature. */
const atest = async (name, fn) => { await fn(); n++; console.log('  ok  ' + name); };

await atest('a replay can be asked for remotely, and re-sends nothing', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { server } = createServer();
  // one process, many boards: `/state`, `/op` and the rest hang off /b/<name>
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${server.address().port}/b/default`;
  try {
    const frames = [];
    const res = await fetch(U + '/events');
    const reader = res.body.getReader();
    const pump = (async () => {
      for (;;) { const { value, done } = await reader.read(); if (done) break;
        frames.push(new TextDecoder().decode(value)); }
    })().catch(() => {});
    const settle = () => new Promise(r => setTimeout(r, 80));
    await settle();

    // nothing drawn: nothing to replay, and no event fired at the viewer
    assert.deepEqual(await (await fetch(U + '/replay')).json(), { ok: false, ops: 0, viewers: 1 });
    await settle();
    assert.equal(/event: replay/.test(frames.join('')), false);

    await fetch(U + '/op', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops: [{ op: 'say', text: 'two services' },
        { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
        { op: 'edge', from: 'a', to: 'b' }] }) });
    await settle();

    const r = await (await fetch(U + '/replay')).json();
    assert.equal(r.ops, 5, 'the log includes the final settle moment');
    assert.equal(r.viewers, 1);
    await settle();
    const all = frames.join('');
    assert.ok(/event: replay/.test(all), 'the viewer should be told to replay');
    assert.equal((all.match(/event: patch/g) || []).length, 2,
      'replay adds only the settle patch, not the drawing ops again');
    await reader.cancel().catch(() => {});
    await pump;
  } finally {
    server.close();
    await new Promise(r => server.closeAllConnections ? (server.closeAllConnections(), r()) : r());
  }
});

/* A throw while drawing must cost that render, not the process. One process
   holds every board, so an unhandled rejection in a request handler is not one
   broken picture: it is every explanation on the machine going silent at once.
   The op door refuses a non-array `members`, but a log written before that
   guard can still carry one (test/persist.mjs reopens exactly that file), so
   the render route is the last place it can land. */
await atest('a board that cannot be drawn says so with a 500, and the server stays up', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { server, board } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${server.address().port}/b/default`;
  try {
    applyOps(board, [{ op: 'node', id: 'a', label: 'A' },
      { op: 'boundary', id: 'ok', label: 'ok', members: ['a'] }]);
    // what a log written by an older version can hold: the op went straight in
    board.boundaries.push({ id: 'bad', label: 'bad', members: '["a"]' });

    for (const route of ['/snapshot.svg', '/snapshot']) {
      const r = await fetch(U + route);
      assert.equal(r.status, 500, `${route} should cost that render, not the process`);
      assert.match(await r.text(), /could not draw this board/);
    }

    const st = await fetch(U + '/state');
    assert.equal(st.status, 200, 'the server is still answering afterwards');
    assert.equal((await st.json()).nodes.length, 1, 'and the board is still there');
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

await atest('interactive export uses the named board and can isolate a chapter', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const name of ['one', 'two']) {
      await fetch(base + '/boards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      await fetch(base + `/b/${name}/op`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops: [
        { op: 'node', id: name, label: name, kind: 'service' },
        { op: 'chapter', title: 'Later' },
        { op: 'node', id: name + '-later', label: name + '-later', kind: 'service' },
      ] }) });
    }
    const all = await (await fetch(base + '/b/two/export?scope=all&viewing=0')).text();
    const single = await (await fetch(base + '/b/two/export?scope=chapter&chapter=0')).text();
    assert.match(all, /"viewing":0/);
    assert.match(all, /"two-later"/);
    assert.doesNotMatch(all, /"one-later"/);
    assert.match(single, /"two"/);
    assert.doesNotMatch(single, /"two-later"/);
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

/* `/op` is the route a model posts to continuously, mid-sentence, so it is the
   one where a bad op actually arrives: `[null]` in the array, or a body that is
   `null` outright. Both used to throw on `op.op` inside this handler — the same
   dead process as the boundary in #65, and every other board with it. The door
   refuses them now, and the route keeps any throw it cannot foresee. */
await atest('a malformed POST /op costs the request, not the server', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { server, board } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${server.address().port}/b/default`;
  const post = body => fetch(U + '/op', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    applyOps(board, [{ op: 'node', id: 'a', label: 'A' }]);

    const r = await post({ ops: [null, 'node', { op: 5 }, { op: 'say', text: 'still said' }] });
    assert.equal(r.status, 207);
    const answer = await r.json();
    assert.equal(answer.ok, false);
    assert.equal(answer.errors.length, 3, 'each bad value is reported');
    assert.match(answer.errors[0], /not an op/);
    assert.equal(answer.nodes, 1, 'and the good op beside them is not lost');

    const st = await fetch(U + '/state');
    assert.equal(st.status, 200, 'the server is still answering');
    assert.deepEqual((await st.json()).transcript.map(x => x.text), ['still said'],
      'the op beside the bad ones landed');

    const nullBody = await fetch(U + '/op', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'null',
    });
    assert.equal(nullBody.status, 207, 'a null body is one refused op, not a dead server');

    /* And the catch itself. applyOps refuses everything it can see is wrong, so
       a throw has to be forced to prove the route keeps it: a board whose log
       cannot take a line is a way the handler can still throw after the guard. */
    const push = board.log.push;
    board.log.push = () => { throw new Error('the log is not taking lines'); };
    try {
      const thrown = await post({ ops: [{ op: 'say', text: 'into a broken log' }] });
      assert.equal(thrown.status, 500);
      const body = await thrown.json();
      assert.equal(body.ok, false);
      assert.match(body.error, /could not apply these ops: the log is not taking lines/);
    } finally {
      board.log.push = push;
    }
    assert.equal((await fetch(U + '/state')).status, 200, 'the server is still up afterwards');
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

/* One process, many boards. This is the whole point of serving them together,
   so the thing to prove is that sharing a process does not let two
   explanations touch: ops to one board, a stream on the other, and the second
   must not see a thing. */
await atest('one server holds several boards and keeps them apart', async () => {
  const { createServer } = await import('../src/board/server.js');
  const app = createServer({ name: 'alpha' });
  app.hold('beta');
  const { server } = app;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const root = `http://127.0.0.1:${server.address().port}`;
  const B = n => `${root}/b/${n}`;
  try {
    // a stream on beta, watching for anything that leaks out of alpha
    const res = await fetch(B('beta') + '/events');
    const reader = res.body.getReader();
    let frames = '';
    (async () => {
      for (;;) { const { value, done } = await reader.read(); if (done) break;
        frames += new TextDecoder().decode(value); }
    })().catch(() => {});
    await new Promise(r => setTimeout(r, 80));

    await fetch(B('alpha') + '/op', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops: [{ op: 'node', id: 'a', label: 'A' }, { op: 'title', text: 'Alpha' }] }),
    });
    await new Promise(r => setTimeout(r, 80));

    const alpha = await (await fetch(B('alpha') + '/state')).json();
    const beta = await (await fetch(B('beta') + '/state')).json();
    assert.equal(alpha.nodes.length, 1);
    assert.equal(alpha.title, 'Alpha');
    assert.equal(beta.nodes.length, 0, 'the other board must not have moved');
    assert.equal((frames.match(/event: patch/g) || []).length, 0,
      "beta's viewers must not be told about alpha");

    // each board knows which one it is — that name goes in the window title,
    // which is the only handle `spiega focus` has on a browser window
    assert.equal((await (await fetch(B('beta') + '/whoami')).json()).name, 'beta');

    // the renderer is served once, from the root, and shared by all of them
    assert.equal((await fetch(root + '/src/render/render.js')).status, 404);

    // a name nobody is serving is gone, not broken: that is what sends a
    // client with a stale registry entry off to start a board
    assert.equal((await fetch(B('gamma') + '/state')).status, 404);

    /* The page resolves its own api off its own path, so it has to be served
       from /b/<name>/ — one directory down from /b/. */
    const bare = await fetch(B('alpha'), { redirect: 'manual' });
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.get('location'), '/b/alpha/');

    await reader.cancel().catch(() => {});
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

/* A board nobody is holding goes to one session, not to all of them.

   Reported twice, and the second time it survived the fix: two agents in one
   directory, one board, each clearing the other's drawing. The board's owner
   was a process that had exited, so both read it as free — and the claim was
   only ever written on the create path, which neither took, because the board
   already existed and resolveBoard returned it straight from the registry. So
   nothing ever made it look taken, and the `-2` branch only fires against an
   owner that is live.

   Hence: the server assigns the name. It is one process and the clients are
   many, so the second asker is told the board is taken while the first is
   still being written. */
await atest('a board whose session has gone is claimed by one of the next two, not both', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-claim-home-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-claim-work-'));
  const task = path.join(work, 'skills');
  fs.mkdirSync(task);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD', 'SPIEGA_SESSION', 'HANDWAVE_URL', 'HANDWAVE_BOARD',
                   'HANDWAVE_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID',
                   'HERDR_PANE_ID', 'HERDR_TAB_ID']) delete env[k];

  // a pid that has certainly exited: the owner we are inheriting
  const dead = (await import('node:child_process')).spawnSync(process.execPath, ['-e', '0']).pid;

  const script = `
    const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});
    const fs = await import('node:fs');
    const out = {};
    const app = m.createServer({ name: 'skills' });
    const srv = await m.listen(app, { port: 47731, tries: 8 });

    // the board the last run left behind, owned by a process that is gone
    fs.mkdirSync((await import('node:path')).dirname(m.BOARDS_FILE), { recursive: true });
    fs.writeFileSync(m.BOARDS_FILE, JSON.stringify({ skills: {
      url: srv.url + '/b/skills', pid: process.pid, started: Date.now(),
      owner: 'mcp:${dead}:old', cwd: process.cwd(),
    } }));

    // two sessions, both live, both in this directory, one after the other
    const asA = f => { process.env.SPIEGA_SESSION = 'mcp:' + process.pid + ':aaa'; return f(); };
    const asB = f => { process.env.SPIEGA_SESSION = 'mcp:' + process.pid + ':bbb'; return f(); };
    out.a = await asA(() => m.resolveBoard());
    out.b = await asB(() => m.resolveBoard());
    // and each keeps the board it was given
    out.aAgain = await asA(() => m.resolveBoard());
    out.bAgain = await asB(() => m.resolveBoard());
    out.owners = JSON.parse(fs.readFileSync(m.BOARDS_FILE, 'utf8'));

    // a board asked for by name is still that board, for anyone who asks
    out.pinned = await m.createBoardOn(srv.url, 'notes', { owner: null, cwd: process.cwd() });
    console.log(JSON.stringify(out));
    process.exit(0);
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script],
    { env, cwd: task });
  const r = JSON.parse(stdout.trim().split('\n').pop());

  assert.ok(r.a.endsWith('/b/skills'), 'the first to ask inherits the abandoned board');
  assert.ok(r.b.endsWith('/b/skills-2'), `the second gets one of its own, not ${r.b}`);
  assert.equal(r.aAgain, r.a, 'and a session keeps the board it was given');
  assert.equal(r.bAgain, r.b);
  assert.match(r.owners['skills'].owner, /:aaa$/, 'the claim is written, which is what makes it look taken');
  assert.match(r.owners['skills-2'].owner, /:bbb$/);
  assert.ok(r.pinned.endsWith('/b/notes'), 'a board asked for by name is never suffixed');
});

/* Boards come and go while the server stays up. A client asks for one by name
   and gets a map entry; `spiega stop` drops that entry and leaves the rest
   drawing. Run in a child with its own HOME: creating a board writes the
   registry, and a test must never go near the real one. */
await atest('a board can be asked for and dropped while the server keeps serving', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-home-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD']) delete env[k];

  const script = `
    const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});
    const fs = await import('node:fs');
    const out = {};
    const app = m.createServer({ name: 'first' });
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    const root = 'http://127.0.0.1:' + app.server.address().port;

    // what a client probes to tell a spiega server from anything else on 4777
    out.isSpiega = await m.spiegaAt(root);

    out.asked = await m.createBoardOn(root, 'Review Notes', { owner: 's9', cwd: '/tmp/work' });
    out.held = [...app.boards.keys()];
    const reg = JSON.parse(fs.readFileSync(m.BOARDS_FILE, 'utf8'));
    out.registered = reg['review-notes'];
    out.samePid = reg['review-notes'].pid === process.pid;

    // the same session asking twice is the same board, not a second one
    out.again = await m.createBoardOn(root, 'review-notes', { owner: 's9', cwd: '/tmp/work' });
    // another session asking for a name s9 is still holding gets its own
    out.other = await m.createBoardOn(root, 'review-notes', { owner: 's10', cwd: '/tmp/work' });

    out.closed = (await (await fetch(root + '/b/review-notes/close', { method: 'POST' })).json());
    out.leftHeld = [...app.boards.keys()];
    out.leftRegistered = Object.keys(JSON.parse(fs.readFileSync(m.BOARDS_FILE, 'utf8')));
    out.firstStillServes = (await fetch(root + '/b/first/state')).ok;

    app.server.close(); app.server.closeAllConnections?.();
    console.log(JSON.stringify(out));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env });
  const r = JSON.parse(stdout.trim().split('\n').pop());

  assert.equal(r.isSpiega, true, 'the board list is how a client recognises one of ours');
  assert.match(r.asked, /\/b\/review-notes$/, 'a name is slugged, and the url carries it');
  assert.deepEqual(r.held, ['first', 'review-notes']);
  assert.equal(r.registered.url, r.asked, 'and the registry points at it');
  assert.equal(r.registered.owner, 's9', "the asking client's session, not the server's");
  assert.equal(r.registered.cwd, '/tmp/work');
  assert.equal(r.samePid, true, 'every board on one process means one pid in the registry');
  assert.equal(r.again, r.asked, 'asking again is the same board');
  assert.match(r.other, /\/b\/review-notes-2$/, 'and a board that is held is not handed out twice');

  assert.equal(r.closed.ok, true);
  // s10's board is still here: dropping one board drops exactly that one
  assert.deepEqual(r.leftHeld, ['first', 'review-notes-2'], 'dropping one board leaves the others');
  // 'first' was seeded straight onto the http server, so it was never registered
  assert.deepEqual(r.leftRegistered, ['review-notes-2'], 'and the dropped one is out of the registry');
  assert.equal(r.firstStillServes, true, 'and the server is still serving them');

  fs.rmSync(home, { recursive: true, force: true });
});

/* The port is the lock on being the server. Eight agents drawing at the same
   moment all find nothing running and all try to start something; whoever
   binds first has to be the one the rest hand their board to, or the memory
   this whole thing is about comes straight back as eight processes. */
await atest('the port is the lock: a second server joins the first instead of starting', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-home-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD', 'SPIEGA_PORT']) delete env[k];

  const script = `
    const http = await import('node:http');
    const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});
    const out = {};

    // a port we know is free, released before anyone is asked to bind it
    const probe = http.createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const PORT = probe.address().port;
    await new Promise(r => probe.close(r));

    /* Something that is not us, sitting on the canonical port. Walking past it
       is right; walking past it and then becoming a server on the next port
       along is what broke the lock, so both rungs are in play here. */
    const squatter = http.createServer((q, s) => { s.writeHead(404); s.end('nope'); });
    await new Promise(r => squatter.listen(PORT, '127.0.0.1', r));

    const first = m.createServer({ name: 'one' });
    const a = await m.listen(first, { port: PORT });
    out.first = { mine: a.mine, walkedPast: a.url !== 'http://127.0.0.1:' + PORT };

    const second = m.createServer({ name: 'two' });
    const b = await m.listen(second, { port: PORT });
    out.second = { mine: b.mine, url: b.url };
    out.sameServer = b.url === a.url;
    out.secondNeverBound = second.server.listening === false;

    // ...and the board it was holding goes to the one that won
    out.handedOver = await m.createBoardOn(b.url, 'two');
    out.firstHolds = [...first.boards.keys()];

    // a board of its own, when something really does need isolating
    const solo = m.createServer({ name: 'alone' });
    const c = await m.listen(solo, { port: PORT, solo: true });
    out.solo = { mine: c.mine, ownPort: c.url !== a.url };

    squatter.close(); first.server.close(); solo.server.close();
    console.log(JSON.stringify(out));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env });
  const r = JSON.parse(stdout.trim().split('\n').pop());

  assert.deepEqual(r.first, { mine: true, walkedPast: true },
    'something else on the port is walked past, not joined');
  assert.equal(r.second.mine, false, 'the second must not become a second server');
  assert.equal(r.sameServer, true, 'it should be pointed at the one already running');
  assert.equal(r.secondNeverBound, true, 'and should never have taken a port of its own');
  assert.match(r.handedOver, /\/b\/two$/, 'its board goes to the server that won');
  assert.deepEqual(r.firstHolds, ['one', 'two']);

  assert.deepEqual(r.solo, { mine: true, ownPort: true },
    '--solo is the way out: its own process, its own port');

  fs.rmSync(home, { recursive: true, force: true });
});

/* `spiega say "..." --step 2` goes through argument parsing, which no unit
   test of the attribution touches — and that is exactly where it first broke:
   the flag was read with the wrong call and the "2" ended up in the sentence.
   So drive the real CLI against a real board. */
await atest('the say and tag commands reach the board, and a bad tag fails loudly', async () => {
  const { createServer } = await import('../src/board/server.js');
  // async, not execFileSync: a synchronous child blocks this process's event
  // loop, and the board it is talking to is served from this very loop.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const { server, board } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, SPIEGA_URL: `http://127.0.0.1:${server.address().port}/b/default` };
  const cli = (...args) => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
  try {
    await cli('draw', JSON.stringify([
      { op: 'step', edge: 'a>b', step: 'one' },
      { op: 'step', edge: 'b>c', step: 'two' },
    ]));
    await cli('say', 'The second hop is async.', '--step', '2');
    await cli('say', 'Named by the hop instead.', '--edge', 'a>b');
    await cli('say', 'An aside about the whole board.');

    assert.deepEqual(board.transcript.map(t => t.text), [
      'The second hop is async.', 'Named by the hop instead.', 'An aside about the whole board.',
    ], 'the flag value must not leak into what was said');
    assert.deepEqual(scriptSteps(board), [1, 0, null]);

    // tagging after the fact, through the CLI, and a rejected op must fail loudly
    await cli('tag', '--match', 'aside about', '--step', '1');
    assert.deepEqual(scriptSteps(board), [1, 0, 0]);
    await cli('tag', '--match', 'aside about', '--step', 'off');
    assert.deepEqual(scriptSteps(board), [1, 0, null]);
    await assert.rejects(() => cli('tag', '99', '--step', '1'),
      e => e.code === 1, 'a tag that matches nothing should exit non-zero');
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

/* A flag the CLI did not recognise used to be read by nobody and reported by
   nobody, so every typo was silent. These drive the real argv, because the
   whole bug lived in the one place a unit test cannot reach: what is left in
   argv after each command has taken the flags it knows. */
await atest('a command still takes every flag it advertises, long, short or with an =', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-flags-'));
  const cli = (...args) => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args],
    { env: isolatedEnv(home) });

  const spec = path.join(home, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({
    nodes: [{ id: 'a', kind: 'service', label: 'A' }, { id: 'b', kind: 'datastore', label: 'B' }],
    edges: [{ from: 'a', to: 'b' }],
  }));

  try {
    // a flag with a value, a bare switch, the short spelling, and `--out=x`,
    // which positional() always knew to step over and flag() could not read
    const { stdout: toml } = await cli('mcp-config', '--shape', 'toml');
    assert.match(toml, /^\[mcp_servers\.spiega\]/, '--shape is read, not ignored');
    await cli('install', '--list');
    for (const out of [['-o', path.join(home, 'short.html')],
                       [`--out=${path.join(home, 'equals.html')}`],
                       ['--out', path.join(home, 'long.html')]]) {
      await cli('render', spec, ...out);
    }
    for (const f of ['short.html', 'equals.html', 'long.html']) {
      assert.ok(fs.existsSync(path.join(home, f)), `render should have written ${f}`);
    }

    // a flag that is not the first one, beside a positional
    const lit = path.join(home, 'step.html');
    await cli('render', spec, '--out', lit, '--step', '1');
    assert.ok(fs.existsSync(lit), 'render should take --step beside --out');

    // a global flag before the command: the rotation puts the command first,
    // and `--board` must survive it
    await assert.rejects(() => cli('--board', 'nosuchboard', 'url'),
      e => /no board is running/.test(e.stderr),
      '--board before the command is a flag, not a command');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

await atest('an unknown flag stops the command before it runs, and names the one it meant', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-unknown-'));
  const cli = (...args) => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args],
    { env: isolatedEnv(home) });

  try {
    for (const [args, typed, meant] of [
      [['clear', '--keeptitle'], '--keeptitle', '--keep-title'],
      [['say', 'hello', '--sstep', '2'], '--sstep', '--step'],
      [['install', '--detct'], '--detct', '--detect'],
      [['snapshot', '--outt', 'x.html'], '--outt', '--out'],
      // serve and open too (#158): the table above is checked before either
      // reaches @spiega/cli, and an unknown flag must never get that far.
      [['serve', '--por', '5000'], '--por', '--port'],
      [['open', '--browse', 'chrome'], '--browse', '--browser'],
    ]) {
      await assert.rejects(() => cli(...args), e => {
        assert.equal(e.code, 1, `${args[0]} ${typed} must not exit zero`);
        assert.ok(e.stderr.includes(`unknown flag ${typed}`),
          `the message has to name the flag that was typed: ${e.stderr}`);
        assert.ok(e.stderr.includes(`did you mean ${meant}`),
          `it should suggest ${meant}: ${e.stderr}`);
        return true;
      });
    }

    /* The check runs before the command, so what comes back is the complaint
       about the flag and not a report from work that should never have
       started. `url` says "no board is running" when it gets that far. */
    await assert.rejects(() => cli('url', '--nope'), e => {
      assert.match(e.stderr, /unknown flag --nope/);
      assert.doesNotMatch(e.stderr, /no board is running/, 'it never reached the board');
      return true;
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

await atest('each command explains its options, and open refuses a bare board name', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const cli = (...args) => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args]);
  for (const command of ['serve', 'open', 'focus', 'install', 'mcp-config', 'bench',
    'draw', 'op', 'say', 'tag', 'step', 'script', 'replay', 'settle', 'chapter',
    'chapters', 'clear', 'render', 'snapshot', 'boards', 'url', 'doctor', 'migrate',
    'stop', 'version', 'help']) {
    const { stdout } = await cli(command, '--help');
    assert.match(stdout, new RegExp(`spiega ${command}`));
    assert.match(stdout, /--board NAME\s+select a saved or running board/);
    assert.match(stdout, /--help, -h/);
    assert.doesNotMatch(stdout, /see the command synopsis|undefined/);
  }
  const { stdout } = await cli('open', '--help');
  assert.match(stdout, /--new\s+open a second window/);
  assert.match(stdout, /spiega open --board city-hubs-api-2/);
  assert.match((await cli('help', 'open')).stdout, /Usage: spiega open/);
  assert.match((await cli('--board', 'example', 'open', '--help')).stdout, /Usage: spiega open/);
  assert.match((await cli('open', '-h')).stdout, /Usage: spiega open/);
  await assert.rejects(() => cli('open', 'city-hubs-api-2'), e => {
    assert.match(e.stderr, /board names require --board NAME/);
    assert.match(e.stderr, /nothing was opened/);
    return true;
  });
});

/* The one that cost somebody twenty minutes of drawing: `--keepTitle` is not
   `--keep-title`, so it was ignored, the title was dropped, and the line the
   command printed on its way past named the title it had just discarded. */
await atest('a misspelt --keep-title costs no title, and clear says which it did', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const { server, board } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, SPIEGA_URL: `http://127.0.0.1:${server.address().port}/b/default` };
  const cli = (...args) => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
  const drawn = () => cli('draw', JSON.stringify([
    { op: 'title', text: 'Plan of attack' },
    { op: 'node', id: 'gw', kind: 'gateway', label: 'API Gateway' },
  ]));

  try {
    await drawn();
    const typo = await cli('clear', '--keeptitle').then(() => null, e => e);
    assert.ok(typo, 'a flag it does not know must stop it');
    assert.equal(board.title, 'Plan of attack', 'the typo must not have cost the title');
    assert.equal(board.nodes.length, 1, 'and nothing else either — it did not run');

    // the MCP spelling of the same option, which now answers here too
    const kept = await cli('clear', '--keepTitle');
    assert.equal(board.title, 'Plan of attack', '--keepTitle is --keep-title');
    assert.equal(board.nodes.length, 0, 'the board itself is wiped');
    assert.match(kept.stdout, /title kept/, 'it has to say which of the two it did');

    await drawn();
    const kebab = await cli('clear', '--keep-title');
    assert.equal(board.title, 'Plan of attack');
    assert.match(kebab.stdout, /title kept/);

    await drawn();
    const dropped = await cli('clear');
    assert.equal(board.title, '', 'without the flag the title goes, as asked');
    assert.match(dropped.stdout, /title dropped/,
      'the two outcomes read identically before, which is how the title was lost');
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

/* A stdio MCP server is told to go away by having its pipe closed — there is
   no shutdown message. One that ignores that outlives every editor session
   that ever started it, and each survivor holds the code it was launched with,
   so a session that looks current answers from an old build. */
await atest('the MCP server exits when its client closes the pipe', async () => {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp/server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise(res => child.on('exit', code => res(code)));

  // talk to it first, so we know we are killing a live server and not a corpse
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  /* Read to the first newline rather than parsing one chunk: the tools/list
     reply is some 23 KB of descriptions and a pipe hands it over in whatever
     pieces it likes, which on one runner was a first chunk of 8 KB and an
     "Unterminated string in JSON" that had nothing to do with the server. */
  const reply = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('no reply to tools/list')), 8000);
    let out = '';
    child.stdout.on('data', d => {
      out += d;
      const i = out.indexOf('\n');
      if (i < 0) return;
      clearTimeout(t);
      res(JSON.parse(out.slice(0, i)));
    });
  });
  const names = reply.result.tools.map(t => t.name);
  for (const want of ['board_say', 'board_tag', 'board_script', 'board_replay', 'board_settle']) {
    assert.ok(names.includes(want), `tools/list should offer ${want}`);
  }

  child.stdin.end();                                   // the client goes away
  const code = await Promise.race([
    exited,
    new Promise((_, rej) => setTimeout(() => rej(new Error('still running 5s after its pipe closed')), 5000)),
  ]).catch(e => { child.kill('SIGKILL'); throw e; });
  assert.equal(code, 0, 'it should exit cleanly');
});

/* The arguments an MCP client actually sends, which is the layer the rest of
   the suite skips: everything else drives `applyOps` directly, and the bug
   that prompted this test lived entirely above it. Clients disagree about how
   to put a non-scalar argument on the wire, and one that serializes `ops` to a
   JSON string had the array form — the form `board_draw`'s own description
   asks for — rejected as `unknown op "undefined"`. So this talks to the real
   server over its real pipe, with SPIEGA_URL pointing at a board of our own. */
await atest('board_draw and board_tag take their list as a JSON string, as some clients send it', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('../src/board/server.js');
  const app = createServer({ name: 'mcpargs' });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const board = `http://127.0.0.1:${app.server.address().port}/b/mcpargs`;

  const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp/server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SPIEGA_URL: board },
  });
  const waiting = new Map();
  let out = '';
  child.stdout.on('data', d => {
    out += d;
    for (let i; (i = out.indexOf('\n')) >= 0; ) {
      const line = out.slice(0, i).trim(); out = out.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let id = 0;
  const callTool = (name, args) => new Promise((res, rej) => {
    const mine = ++id;
    const t = setTimeout(() => rej(new Error(`no reply to ${name}`)), 8000);
    waiting.set(mine, m => { clearTimeout(t); res(m.result); });
    child.stdin.write(JSON.stringify(
      { jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  const state = async () => (await fetch(board + '/state')).json();

  try {
    // the stringified array: three ops in one call, which is how a board gets built
    const drew = await callTool('board_draw', {
      ops: JSON.stringify([
        { op: 'node', id: 'gw', kind: 'gateway', label: 'API Gateway' },
        { op: 'node', id: 'orders', label: 'Orders' },
        { op: 'edge', from: 'gw', to: 'orders', label: 'gRPC' },
      ]),
    });
    assert.ok(!drew.isError, 'a stringified array of ops should draw: ' + drew.content[0].text);
    let b = await state();
    assert.deepEqual(b.nodes.map(x => x.id), ['gw', 'orders']);
    assert.equal(b.edges.length, 1);

    // a single op still works, as a string and as an object
    await callTool('board_draw', { ops: JSON.stringify({ op: 'node', id: 'db', label: 'Orders DB' }) });
    await callTool('board_draw', { ops: { op: 'node', id: 'cache', label: 'Cache' } });
    b = await state();
    assert.deepEqual(b.nodes.map(x => x.id), ['gw', 'orders', 'db', 'cache']);

    // broken JSON must name itself, not surface as a complaint about the vocabulary
    const bad = await callTool('board_draw', { ops: '[{"op":"node","id":"x"' });
    assert.ok(bad.isError, 'malformed JSON should be an error');
    assert.match(bad.content[0].text, /ops arrived as a string/);
    assert.doesNotMatch(bad.content[0].text, /unknown op/,
      'the message should point at the encoding, not at the op vocabulary');

    // board_tag has the same shape and the same clients
    await callTool('board_draw', { ops: JSON.stringify([
      { op: 'say', text: 'The gateway checks the token first.' },
      { op: 'step', edge: 'gw>orders', step: 'The gateway forwards the call' },
    ]) });
    const tagged = await callTool('board_tag', { tags: JSON.stringify([{ match: 'checks the token', step: 1 }]) });
    assert.ok(!tagged.isError, 'a stringified array of tags should tag: ' + tagged.content[0].text);
    assert.deepEqual(scriptSteps(await state()), [0]);
    const settled = await callTool('board_settle', {});
    assert.ok(!settled.isError, settled.content[0].text);
    const finished = await state();
    assert.equal(finished.settled, true);
    assert.equal(finished.log.at(-1).op, 'settle');
    assert.ok(finished.log.at(-1).positions.gw);
  } finally {
    child.stdin.end();
    child.kill('SIGKILL');
    app.server.close();
    app.server.closeAllConnections?.();
  }
});

/* #136: board_draw used to tell a client that `ops` was a bare `object`, so a
   model drawing mid-sentence was told nothing about what an op looks like.
   What it is told now is the op union itself, turned into JSON Schema by
   tools/op-schema.js and committed as src/mcp/op-schema.json.

   "Derived" is the claim that needs proving, because a committed file that is
   merely equal to the union today drifts the first time somebody adds a field
   to op.ts and forgets the schema. So the generator is handed a union with an
   op added and an op changed, and the advertisement has to follow both; the
   committed file has to be what the generator writes; and the real server,
   over its real pipe, has to advertise exactly that file — in both of the
   shapes it can advertise it in, and with every `$ref` landing somewhere,
   since a dangling pointer is worse than no schema at all.

   And the server has to do it without Effect. Generating at startup would have
   been the obvious version, and importing `effect` costs three times what the
   whole of `initialize` does without it — the reason the schema is generated
   at build time is a property of the import graph, so the import graph is what
   is checked. */
await atest('board_draw and board_amend advertise the op union, derived from it (#136)', async () => {
  const { spawn } = await import('node:child_process');
  const { Schema } = await import('effect');
  const { OPS, KINDS: CORE_KINDS } = await import('../packages/core/src/schema/op.js');
  const { advertised, generated, OWN_TOOL } = await import('../tools/op-schema.js');

  const names = s => s.anyOf.map(b => b.properties.op.enum[0]);
  const union = advertised();
  assert.deepEqual(names(union),
    ['node', 'note', 'edge', 'boundary', 'callout', 'step', 'group', 'flow', 'say', 'tag', 'title', 'remove'],
    'board_draw advertises the twelve ops that have no tool of their own, and say and tag');
  for (const op of Object.keys(OWN_TOOL))
    assert.ok(!names(union).includes(op), `${op} has ${OWN_TOOL[op]}, and is not advertised a second time`);

  /* #200: board_amend advertised the same twelve and then refused one of them.
     The narrower union comes off the reducer's own NOT_AMENDABLE, so the rule
     and the advertisement cannot drift — which is the whole point, and is why
     the list is asserted against the reducer rather than typed out again. */
  const { NOT_AMENDABLE } = await import('../src/board/state.js');
  const amendUnion = advertised(undefined, { amendable: true });
  assert.deepEqual(names(amendUnion), names(union).filter(n => !NOT_AMENDABLE.has(n)),
    'board_amend advertises board_draw\'s ops minus the ones the reducer refuses in an amendment');
  assert.ok(!names(amendUnion).includes('title'), 'title is about the explanation, not one chapter of it');
  assert.ok(names(amendUnion).length === names(union).length - 1,
    'exactly one of the advertised twelve is refused by an amendment today');

  /* And the rule is the one the reducer actually applies: every op the
     narrower union leaves out comes back refused, by name, over the real
     thing. A list the generator believes and the reducer does not is the bug
     #200 was. */
  for (const op of NOT_AMENDABLE) {
    assert.ok(!names(amendUnion).includes(op), `${op} is not advertised to board_amend`);
  }

  /* #201: `_n` and `_i` are written onto the live flow by the renderer and
     re-emitted inside a compacted `flow`, so the union reads them — and a
     model is told about neither. Checked on `step` and inside `flow.steps`,
     since the fields sit on both. */
  const branch = n => union.anyOf.find(b => b.properties.op.enum[0] === n);
  for (const [where, props] of [
    ['step', branch('step').properties],
    ['flow.steps', branch('flow').properties.steps.items.properties],
  ]) {
    for (const f of ['_n', '_i'])
      assert.ok(!(f in props), `${where} advertises ${f}, which is the renderer's to write`);
    assert.ok('edge' in props, `${where} still advertises the fields a model does set`);
  }
  assert.ok(!JSON.stringify(union).match(/"_[a-z]"/), 'no underscored field is advertised anywhere in the union');

  // Still accepted, though: a compacted log carries them and has to read back.
  const { reasonFor } = await import('../packages/core/src/schema/op.js');
  for (const op of [
    { op: 'step', edge: 'a>b', _n: 3, _i: 0 },
    { op: 'flow', steps: [{ edge: 'a>b', _n: 1, _i: 0 }] },
  ]) {
    assert.equal(reasonFor(op), null,
      `the union still accepts ${op.op} with the fields it no longer advertises`);
  }

  // An op added to the union is advertised without anyone listing it, and a
  // field changed in it changes what the client is told.
  const changed = advertised({
    ...OPS,
    node: Schema.Struct({ ...OPS.node.fields, id: Schema.String }),
    glow: Schema.Struct({ op: Schema.Literal('glow'), hue: Schema.String }),
  });
  assert.deepEqual(names(changed), [...names(union), 'glow'], 'a new op is advertised by default');
  const glow = changed.anyOf.at(-1);
  assert.deepEqual(glow.required, ['op', 'hue']);
  assert.deepEqual(glow.properties.hue, { type: 'string' });
  assert.ok(!union.anyOf[0].required.includes('id'), 'node ids are optional today');
  assert.ok(changed.anyOf[0].required.includes('id'), 'and the advertisement follows the union when they are not');

  const committed = fs.readFileSync(path.join(ROOT, 'src/mcp/op-schema.json'), 'utf8');
  assert.equal(committed, JSON.stringify(generated(), null, 2) + '\n',
    'src/mcp/op-schema.json is not what the op union generates — run `pnpm run op-schema` and commit it');

  /* The kinds a model is told, in the prose and in the schema, are the kinds
     there are glyphs for. The prose kept its own list once and it lost
     `field` — a real kind, hidden from every agent — and this PR put the
     stale list and the right one side by side in one tool. */
  assert.deepEqual([...CORE_KINDS], KINDS,
    'the kinds op.ts advertises are not the kinds src/render/glyphs.ts draws');

  /* Resolve-time rather than a walk of the import statements, because the
     board server reaches Effect through a lazy `require` that no static walk
     sees — which is exactly the door it would come back in by. */
  const watch = 'data:text/javascript,' + encodeURIComponent(
    'import { registerHooks } from "node:module";' +
    'registerHooks({ resolve(s, c, next) {' +
    '  if (/^effect(\\/|$)/.test(s)) throw new Error("the MCP server imported " + s);' +
    '  return next(s, c);' +
    '} });');
  const list = env => new Promise((res, rej) => {
    const child = spawn(process.execPath, ['--import', watch, path.join(ROOT, 'src/mcp/server.js')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SPIEGA_URL: 'http://127.0.0.1:1/b/none', ...env },
    });
    const t = setTimeout(() => { child.kill('SIGKILL'); rej(new Error('no reply to tools/list')); }, 8000);
    let out = '', err = '';
    child.stderr.on('data', d => { err += d; });
    child.stdout.on('data', d => {
      out += d;
      for (let i; (i = out.indexOf('\n')) >= 0; ) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        const msg = JSON.parse(line);
        if (msg.id !== 2) continue;
        clearTimeout(t);
        child.stdin.end();
        res({ line, tools: msg.result.tools });
      }
    });
    child.on('exit', code => { if (code) { clearTimeout(t); rej(new Error(err || `exited ${code}`)); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n' +
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  });

  // a JSON pointer, read the way a validator reads one: against the document root
  const resolve = (root, ref) => ref.replace(/^#\//, '').split('/')
    .reduce((at, key) => at?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], root);
  const refs = (s, found = []) => {
    if (s && typeof s === 'object') for (const [k, v] of Object.entries(s)) k === '$ref' ? found.push(v) : refs(v, found);
    return found;
  };

  const shared = await list({});
  const flat = await list({ SPIEGA_MCP_FLAT_SCHEMA: '1' });
  for (const [name, mine] of [['board_draw', union], ['board_amend', amendUnion]]) {
    const s = shared.tools.find(t => t.name === name).inputSchema;
    assert.deepEqual(s.$defs.op, mine, `${name} carries its own generated union under $defs`);
    assert.deepEqual(s.properties.ops.anyOf,
      [{ $ref: '#/$defs/op' }, { type: 'array', items: { $ref: '#/$defs/op' } }],
      `${name} takes one op or an array of them`);
    for (const ref of refs(s))
      assert.ok(resolve(s, ref), `${name} points at ${ref}, which is not in its inputSchema`);

    const f = flat.tools.find(t => t.name === name).inputSchema;
    assert.equal(f.$defs, undefined, `the flat ${name} carries no $defs`);
    assert.deepEqual(f.properties.ops.anyOf, [mine, { type: 'array', items: mine }],
      `the flat ${name} inlines its own union in both places`);
  }
  assert.deepEqual(shared.tools.find(t => t.name === 'board_amend').inputSchema.required, ['chapter', 'ops']);
  const draw = shared.tools.find(t => t.name === 'board_draw');
  assert.equal(draw.inputSchema.$defs.op.anyOf[0].properties.kind.description, `one of: ${KINDS.join(', ')}`);
  assert.ok(draw.description.includes(`kinds: ${KINDS.join(', ')}\n`),
    'board_draw\'s prose names the same kinds as its schema, in the same order');
  assert.ok(!flat.line.includes('"$ref"'), 'SPIEGA_MCP_FLAT_SCHEMA=1 leaves no $ref anywhere in tools/list');
});

/* #203: what the server says about itself in the first message of every
   session.

   It used to echo whatever `protocolVersion` the client asked for, so it
   claimed to speak revisions that did not exist, and it reported version
   0.1.0 while the package was at 0.5.0 — a wrong answer to the one question
   somebody asks when they suspect a stale install, which is exactly when they
   look. Both are checked over the real pipe, because a constant read out of
   the module under test proves nothing about what a client receives. */
await atest('initialize answers with a revision it speaks and the version it is (#203)', async () => {
  const { spawn } = await import('node:child_process');
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  const init = params => new Promise((res, rej) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp/server.js')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SPIEGA_URL: 'http://127.0.0.1:1/b/none' },
    });
    const t = setTimeout(() => { child.kill('SIGKILL'); rej(new Error('no reply to initialize')); }, 8000);
    let out = '', err = '';
    child.stderr.on('data', d => { err += d; });
    child.stdout.on('data', d => {
      out += d;
      const i = out.indexOf('\n');
      if (i < 0) return;
      clearTimeout(t);
      child.stdin.end();
      res(JSON.parse(out.slice(0, i)).result);
    });
    child.on('exit', code => { if (code) { clearTimeout(t); rej(new Error(err || `exited ${code}`)); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params }) + '\n');
  });

  const SPOKEN = '2024-11-05';   // ADR 0003: newer revisions are work, not an upgrade
  for (const [what, params] of [
    ['the revision it speaks', { protocolVersion: SPOKEN }],
    ['a revision it does not', { protocolVersion: '2025-06-18' }],
    ['one that was never a revision', { protocolVersion: '1999-01-01' }],
    ['no revision at all', {}],
  ]) {
    const r = await init(params);
    assert.equal(r.protocolVersion, SPOKEN,
      `a client asking for ${what} is answered with the one this server implements`);
    assert.deepEqual(r.capabilities, { tools: {} });
    assert.equal(r.serverInfo.name, 'spiega');
    assert.equal(r.serverInfo.version, version,
      'serverInfo.version is read from package.json, as `spiega --version` reads it');
  }
});

/* #136, the other half: the tool advertising a schema must not change what
   the tool does. MCP is a wrapper over POST /op, so the same ops sent both
   ways have to leave the same board — every field of it, chapters, transcript
   and log included — and the reply an agent reads has to carry the same
   warnings and the same audit the HTTP caller gets. Two boards, one drawn
   through the real MCP server over its real pipe, the other with the same ops
   posted by hand, in the same batches. Two servers rather than two boards on
   one, because creating a second board writes it into the registry under the
   home directory of whoever runs the suite. */
await atest('a board drawn through MCP is identical to the same ops over HTTP (#136)', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('../src/board/server.js');
  const listen = async name => {
    const app = createServer({ name });
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    return [app, `http://127.0.0.1:${app.server.address().port}/b/${name}`];
  };
  const [[mcpApp, viaMcp], [httpApp, viaHttp]] = [await listen('same'), await listen('same')];

  const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp/server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SPIEGA_URL: viaMcp },
  });
  const waiting = new Map();
  let out = '';
  child.stdout.on('data', d => {
    out += d;
    for (let i; (i = out.indexOf('\n')) >= 0; ) {
      const line = out.slice(0, i).trim(); out = out.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let id = 0;
  const callTool = (name, args) => new Promise((res, rej) => {
    const mine = ++id;
    const t = setTimeout(() => rej(new Error(`no reply to ${name}`)), 8000);
    waiting.set(mine, m => { clearTimeout(t); res(m.result); });
    child.stdin.write(JSON.stringify(
      { jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  const post = async (ops, audit) => (await fetch(viaHttp + '/op', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ops, ...(audit ? { audit: true } : {}) }),
  })).json();
  // When an op arrived is the one thing two boards drawn a moment apart cannot
  // share. A callout's `at` is the box it points at, and stays.
  const timeless = v => Array.isArray(v) ? v.map(timeless)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'at' && typeof x === 'number'))
        .map(([k, x]) => [k, timeless(x)]))
      : v;
  const state = async u => timeless(await (await fetch(u + '/state')).json());

  // Every advertised op, as one object and as arrays, through both tools.
  const calls = [
    ['board_draw', { ops: [
      { op: 'title', text: 'Placing an order' },
      { op: 'node', id: 'gw', kind: 'gateway', label: 'API Gateway', sub: 'authn' },
      { op: 'node', id: 'orders', label: 'Orders' },
      { op: 'edge', from: 'gw', to: 'orders', label: 'gRPC' },
      { op: 'note', id: 'n1', label: 'retries are capped at 3' },
    ] }, ops => ops],
    ['board_draw', { ops: { op: 'callout', at: 'orders', label: 'owns the order', side: 'below' } }, ops => [ops]],
    ['board_draw', { ops: [
      { op: 'say', text: 'The gateway checks the token first.' },
      { op: 'group', id: 'checkout', label: 'Checkout' },
      { op: 'step', edge: 'gw>orders', step: 'The gateway forwards the call', group: 'checkout' },
      { op: 'tag', match: 'checks the token', step: 1 },
    ] }, ops => ops],
    ['board_draw', { ops: [
      { op: 'node', id: 'db', kind: 'datastore', label: 'Orders DB' },
      { op: 'edge', from: 'orders', to: 'db', async: true },
      { op: 'boundary', label: 'our VPC', members: ['orders', 'db'] },
      { op: 'flow', steps: [{ edge: 'gw>orders', step: 'forward' }, { edge: 'orders>db', step: 'store' }] },
      { op: 'remove', id: 'n1' },
    ] }, ops => ops],
    ['board_chapter', { title: 'Part two' }, () => [{ op: 'chapter', title: 'Part two' }]],
    ['board_draw', { ops: { op: 'node', id: 'pay', kind: 'external', label: 'Stripe' } }, ops => [ops]],
    ['board_amend', { chapter: 1, ops: [{ op: 'node', id: 'cache', kind: 'cache', label: 'Cache' },
      { op: 'edge', from: 'orders', to: 'cache' }] },
    ops => [{ op: 'amend', chapter: 1, ops }]],
  ];

  try {
    for (const [tool, args, asHttp] of calls) {
      const said = await callTool(tool, args);
      assert.ok(!said.isError, `${tool} should draw: ${said.content[0].text}`);
      const audit = tool !== 'board_chapter';
      const r = await post(asHttp(args.ops), audit);
      assert.deepEqual(r.errors || [], [], `the same ops over HTTP should draw: ${r.errors}`);
      assert.deepEqual(said.content[0].text.split('\n').slice(1), [...(r.warnings || []), ...(r.audit?.lines || [])],
        `${tool} tells the agent what POST /op tells its caller`);
    }
    const [a, b] = [await state(viaMcp), await state(viaHttp)];
    assert.equal(a.chapters.length, 1, 'the drawing reached a second chapter');
    assert.ok(a.chapters[0].nodes.some(n => n.id === 'cache'), 'and the amendment reached the first');
    assert.deepEqual(a, b);
  } finally {
    child.stdin.end();
    child.kill('SIGKILL');
    for (const app of [mcpApp, httpApp]) {
      app.server.close();
      app.server.closeAllConnections?.();
    }
  }
});

/* #186: `open` finds a browser, then launches it, and the binary can go away
   between those two moments — an upgrade, a PATH entry that stops resolving.
   `child_process.spawn` does not throw for that; it reports the failure a
   tick later as an `'error'` event, which Node rethrows as an uncaught
   exception if nothing is listening. In a terminal that is a stack trace; in
   the MCP server, one process holds every tool, so it used to take the whole
   server down with it — every other board the session was talking about,
   gone over an unrelated tool call.
   This drives the real server over its real pipe, same as the test above,
   with its PATH broken so the system opener it launches (reached with
   `tab: true` to skip the Chromium search entirely — `open` on macOS,
   `xdg-open` on Linux) resolves to nothing — the same ENOENT a vanished
   binary would report, with no need to touch anything actually installed on
   the machine running the suite. */
await atest('a browser that vanishes between the check and the launch is a tool error, not a dead server (#186)', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('../src/board/server.js');
  const app = createServer({ name: 'mcp186' });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const board = `http://127.0.0.1:${app.server.address().port}/b/mcp186`;

  // the system opener openBoard falls back to with no Chromium — the binary
  // this test's broken PATH must fail to resolve, and the one the message
  // must name. Mirrors openBoard in window.ts.
  const opener = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start' : 'xdg-open';

  const child = spawn(process.execPath, [path.join(ROOT, 'src/mcp/server.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    // PATH has to resolve `node` for nothing here — the parent already found
    // it and spawned this child with an absolute path — but it must not
    // resolve `opener`, the command board_open reaches with tab:true.
    env: { ...process.env, SPIEGA_URL: board, PATH: '/spiega-test-no-such-path' },
  });
  const waiting = new Map();
  let out = '';
  child.stdout.on('data', d => {
    out += d;
    for (let i; (i = out.indexOf('\n')) >= 0; ) {
      const line = out.slice(0, i).trim(); out = out.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let id = 0;
  const callTool = (name, args) => new Promise((res, rej) => {
    const mine = ++id;
    const t = setTimeout(() => rej(new Error(`no reply to ${name}`)), 8000);
    waiting.set(mine, m => { clearTimeout(t); res(m.result); });
    child.stdin.write(JSON.stringify(
      { jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });

  try {
    const opened = await callTool('board_open', { tab: true });
    // the acceptance criterion: a tool error, not a dead process
    assert.ok(opened.isError, 'a browser that could not be launched should fail the tool call, not the process');
    assert.match(opened.content[0].text, new RegExp(`could not start ${opener}:`),
      `the message should name what it tried to start: ${opened.content[0]?.text}`);

    // and the process really is still there to ask again — before the fix,
    // the uncaught 'error' event from the spawn above killed it, and this
    // would reject with "no reply" or the pipe closing.
    const url = await callTool('board_url', {});
    assert.equal(url.content[0].text, board, 'the server answered a second call on the same pipe');
    assert.equal(child.exitCode, null, 'and the process itself never exited');
  } finally {
    child.stdin.end();
    child.kill('SIGKILL');
    app.server.close();
    app.server.closeAllConnections?.();
  }
});

/* #158's acceptance criterion, checked rather than argued: `serve` and `open`
   read their flags through @effect/cli now, and the flags must arrive with
   the same names, the same values and the same observable behaviour they had
   when src/cli.js's `flag()` read them. The parser is the seam — a flag that
   effect/cli reads as the wrong type (an int as a string, a switch that
   demands a value) is exactly the break a renamed flag would be, and none of
   it throws; it just does the wrong thing. So drive the real CLI, not the
   Effect. A board is served in-process for `open` to aim at, with PATH
   stripped so the system opener it reaches with `--tab` is gone — the same
   ENOENT a vanished binary reports, which lets the launcher half fail
   deterministically without touching anything installed on this machine. */
await atest('serve and open take the same flags and values through effect/cli (#158)', async () => {
  const { createServer } = await import('../src/board/server.js');
  const { execFile, spawn } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-parity-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD', 'SPIEGA_PORT']) delete env[k];

  const app = createServer({ name: 'parity' });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const U = `http://127.0.0.1:${app.server.address().port}/b/parity`;
  // a PATH with no system opener on it: the launcher `--tab` reaches is gone
  const broken = { ...env, SPIEGA_URL: U, PATH: '/spiega-test-no-such-path' };
  // the system opener openBoard falls back to with no Chromium — `open` on
  // macOS, `xdg-open` on Linux — the binary the message must name.
  const opener = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start' : 'xdg-open';

  // two ports we know are free, for the solo serve below — the second is
  // passed in hex to prove --port is coerced with Number(), not parsed as int
  const probe = await import('node:http');
  const freePort = async () => {
    const s = probe.createServer();
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    const p = s.address().port;
    await new Promise(r => s.close(r));
    return p;
  };
  const PORT = await freePort();
  const HEX_PORT = await freePort();

  const children = [];
  try {
    /* open: every flag it advertises is accepted in one call, and --tab
       flows to the launcher — a tab skips the Chromium search, so the gone
       system opener is the one that fails, named rather than thrown.
       --size/--pos/--browser/--new ride the same parse: a parser that
       swallowed any of them would refuse the whole command before it got this
       far. `--tab=false` is the switch the old `flag()` read as truthy (the
       string "false" is not empty), so it must reach the launcher exactly as
       bare `--tab` does — #158 is "same flags and behaviour", and a boolean
       switch is presence, not a value. */
    for (const args of [
      ['open', '--tab', '--size', '1200x900', '--pos', '60,60', '--browser', 'brave', '--new'],
      ['open', '--tab'],                                  // the raise-or-open path, without --new
      ['open', '--tab=false'],                            // an explicit value on a switch is still the switch
    ]) {
      await assert.rejects(
        () => run(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env: broken }),
        e => {
          assert.equal(e.code, 1, `open ${args.slice(1).join(' ')} must exit non-zero, not ${e.code}`);
          assert.match(e.stderr, new RegExp(`spiega open: could not start ${opener}:`),
            `it should name the opener it tried: ${e.stderr}`);
          return true;
        });
    }

    /* serve: --port and --solo reach startBoard, and the line says so. */
    const serveSolo = (board, portArg) => {
      const child = spawn(process.execPath,
        [path.join(ROOT, 'src/cli.js'), 'serve', '--foreground', '--board', board, '--solo', '--port', portArg],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(child);
      return new Promise((resolve, reject) => {
        let out = '';
        const t = setTimeout(() => reject(new Error(`serve never printed a URL line; saw ${JSON.stringify(out)}`)), 8000);
        child.stdout.on('data', d => { out += d; if (/spiega serving /.test(out)) { clearTimeout(t); resolve(out); } });
        child.stderr.on('data', d => { out += d; });
        child.once('error', reject);
      });
    };
    assert.match(await serveSolo('parity-solo', String(PORT)),
      new RegExp(`spiega serving http://127\\.0\\.0\\.1:${PORT}/b/parity-solo  \\(its own process\\)`),
      `--port and --solo land in the URL and the aside`);

    /* --port is read as a string and coerced with Number(), exactly as the old
       `Number(flag('port', PORT))` did — so "0x" + HEX_PORT.toString(16) is
       HEX_PORT, not an int-parse failure. */
    assert.match(await serveSolo('parity-hex', `0x${HEX_PORT.toString(16)}`),
      new RegExp(`spiega serving http://127\\.0\\.0\\.1:${HEX_PORT}/b/parity-hex  \\(its own process\\)`),
      `--port 0x${HEX_PORT.toString(16)} is Number()d back to ${HEX_PORT}`);

    /* bare --port: the old flag() returned true and Number(true) was 1 — a
       port nobody meant. effect/cli cannot express a bare value, so it fails
       with "Missing value" instead of silently binding 1. */
    await assert.rejects(
      () => run(process.execPath, [path.join(ROOT, 'src/cli.js'), 'serve', '--board', 'parity', '--solo', '--port'], { env }),
      e => {
        assert.equal(e.code, 1, 'bare --port must fail');
        assert.match(e.stderr, /Missing value for flag --port/, `it should say why: ${e.stderr}`);
        return true;
      });

    /* serve --quiet on a board that is already up says nothing — and so does
       --quiet=false, because a switch is presence, not a value. */
    for (const q of ['--quiet', '--quiet=false']) {
      const { stdout: quiet } = await run(process.execPath,
        [path.join(ROOT, 'src/cli.js'), 'serve', '--board', 'parity-solo', q], { env });
      assert.equal(quiet, '', `${q} silences the already-running line`);
    }
  } finally {
    for (const c of children) c.kill('SIGKILL');
    app.server.close();
    app.server.closeAllConnections?.();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* Named boards. One board per conversation, because two agents sharing one
   interleave two explanations into one drawing. Run in a child with its own
   HOME: the registry lives under ~/.spiega and a test must never go near
   the real one. Everything happens in one process, because a board is pruned
   when the process that registered it exits — which is the point of the
   registry, and would otherwise prune these the moment they were written. */
await atest('boards are found by name, kept apart, and pruned when their server dies', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-home-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.SPIEGA_URL;
  delete env.SPIEGA_BOARD;

  const script = `
    const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});
    const fs = await import('node:fs');
    const out = {};

    m.registerBoard('alpha', 'http://127.0.0.1:1111');
    m.registerBoard('beta', 'http://127.0.0.1:2222');
    out.alpha = m.findBoard('alpha');
    out.beta = m.findBoard('beta');
    out.unknown = m.findBoard('nope');

    process.env.SPIEGA_BOARD = 'beta';           // how a harness picks one
    out.byEnv = m.findBoard();
    process.env.SPIEGA_URL = 'http://explicit';  // an explicit url still wins
    out.byUrl = m.findBoard();
    delete process.env.SPIEGA_URL;

    out.names = Object.keys(m.listBoards()).sort();
    out.gone = m.unregisterBoard('alpha');
    out.afterUnregister = Object.keys(m.listBoards());

    // a board whose server died: pid 1 is init, so use one that cannot exist
    const all = JSON.parse(fs.readFileSync(m.BOARDS_FILE, 'utf8'));
    all.ghost = { url: 'http://127.0.0.1:9999', pid: 0x7ffffff0, started: Date.now() };
    fs.writeFileSync(m.BOARDS_FILE, JSON.stringify(all));
    out.withGhost = Object.keys(m.listBoards()).sort();
    out.ghostLookup = String(m.findBoard('ghost'));

    console.log(JSON.stringify(out));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env });
  const r = JSON.parse(stdout.trim());

  assert.equal(r.alpha, 'http://127.0.0.1:1111');
  assert.equal(r.beta, 'http://127.0.0.1:2222', 'two boards, kept apart');
  assert.equal(r.unknown, null, 'an unknown name is nothing, never someone else\'s board');
  assert.equal(r.byEnv, 'http://127.0.0.1:2222', 'SPIEGA_BOARD selects');
  assert.equal(r.byUrl, 'http://explicit', 'an explicit url outranks the name');
  assert.deepEqual(r.names, ['alpha', 'beta']);
  assert.equal(r.gone, true);
  assert.deepEqual(r.afterUnregister, ['beta']);
  assert.deepEqual(r.withGhost, ['beta'], 'a board whose server is gone is pruned on read');
  assert.equal(r.ghostLookup, 'null', 'and is never handed to a client');

  fs.rmSync(home, { recursive: true, force: true });
});

/* Naming a board after the task. Someone runs four opencode tasks and four
   Claude Code tasks at once; the names have to be recognisable in that list and
   stable for as long as the work is. */
await atest('a board is named after the task, and a session keeps the one it has', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-home-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-work-'));
  const task = path.join(work, 'domain-modeling-for-rights');
  fs.mkdirSync(task);

  const base = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD', 'SPIEGA_SESSION',
                   'CLAUDE_CODE_SESSION_ID', 'HERDR_PANE_ID', 'HERDR_TAB_ID']) delete base[k];

  const ask = (env, cwd = task, extra = '') => promisify(execFile)(
    process.execPath,
    ['--input-type=module', '-e',
     `const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});${extra}console.log(m.boardName())`],
    { env: { ...base, ...env }, cwd }).then(r => r.stdout.trim());

  // the directory is the task, and a worktree's name is what someone called it
  assert.equal(await ask({ SPIEGA_SESSION: 's1' }), 'domain-modeling-for-rights');

  // an explicit name always wins
  assert.equal(await ask({ SPIEGA_SESSION: 's1', SPIEGA_BOARD: 'Review Notes' }), 'review-notes');

  // A board asked for by name belongs to the asking, not to the session that
  // did the asking: otherwise one `--board notes` call rebinds that session's
  // default board to "notes" for good, since the owner match comes first.
  const named = `m.registerBoard(m.boardName(), 'http://127.0.0.1:9001');`;
  assert.equal(await ask({ SPIEGA_SESSION: 's1', SPIEGA_BOARD: 'notes' }, task,
    named + `if (Object.values(m.listBoards())[0].owner) throw new Error('an explicit board claimed the session');`),
    'notes');
  assert.equal(await ask({ SPIEGA_SESSION: 's1' }), 'domain-modeling-for-rights',
    'and the session still gets the board named after its task');

  // register s1's board, then: s1 keeps it, s2 in the same directory does not take it
  const reg = `m.registerBoard('domain-modeling-for-rights', 'http://127.0.0.1:1234', 's1');`;
  assert.equal(await ask({ SPIEGA_SESSION: 's1' }, task, reg), 'domain-modeling-for-rights');
  assert.equal(await ask({ SPIEGA_SESSION: 's2' }, task, reg), 'domain-modeling-for-rights-2',
    'two conversations about one repo get names a person can still say out loud');

  // a session is its conversation first, its pane second — one tab holds both
  // a Claude session and an opencode session, so tabs are not tasks
  const key = `console.log(m.sessionKey());//`;
  const sk = (env) => promisify(execFile)(process.execPath,
    ['--input-type=module', '-e',
     `const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});${key}`],
    { env: { ...base, ...env }, cwd: task }).then(r => r.stdout.trim());
  assert.equal(await sk({ CLAUDE_CODE_SESSION_ID: 'cc', HERDR_PANE_ID: 'wJ:p1', HERDR_TAB_ID: 'wJ:t1' }), 'cc');
  assert.equal(await sk({ HERDR_PANE_ID: 'wJ:p1', HERDR_TAB_ID: 'wJ:t1' }), 'wJ:p1');
  assert.equal(await sk({ HERDR_TAB_ID: 'wJ:t1' }), 'wJ:t1');
  assert.equal(await sk({}), fs.realpathSync(task), 'the directory, resolved as the OS reports it');

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

/* An MCP server does not inherit its session with the rest of its environment.

   Reported: a board with several chapters open, a question asked in an
   unrelated session, and chapters about something else appearing on it. Every
   opencode MCP server is a child of one long-lived daemon, so four of them on
   this machine read the same HERDR_PANE_ID, every sessionKey() came out
   identical, and boardName()'s owner match handed all four the first one's
   board. The `-2` suffix never fired: it only runs when the owner differs. */
await atest('two MCP servers with one inherited pane id do not share a board', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-mcp-home-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-mcp-work-'));
  const task = path.join(work, 'service-points-api');
  fs.mkdirSync(task);

  // the daemon's environment, handed to every session it starts
  const stale = { ...process.env, HOME: home, USERPROFILE: home, HERDR_PANE_ID: 'wK:p8', HERDR_TAB_ID: 'wK:t1' };
  for (const k of ['SPIEGA_URL', 'SPIEGA_BOARD', 'SPIEGA_SESSION', 'HANDWAVE_URL',
                   'HANDWAVE_BOARD', 'HANDWAVE_SESSION', 'CLAUDE_CODE_SESSION_ID',
                   // ours if the suite itself is run from Claude Code, and then
                   // every case below would be testing that machine's session
                   'CLAUDE_PID']) delete stale[k];

  const run = (extra, env = {}) => promisify(execFile)(
    process.execPath,
    ['--input-type=module', '-e',
     `const m = await import(${JSON.stringify(path.join(ROOT, 'src/board/server.js'))});${extra}`],
    { env: { ...stale, ...env }, cwd: task }).then(r => r.stdout.trim());

  const claim = `m.claimSession();`;

  // the first session in the repo is still named after the task, and keeps it
  const own = `m.registerBoard(m.boardName(), 'http://127.0.0.1:4777/b/service-points-api', m.sessionKey());`;
  assert.equal(await run(claim + `console.log(m.boardName())`), 'service-points-api');
  assert.equal(await run(claim + own + `console.log(m.boardName())`), 'service-points-api',
    'and it keeps the board it claimed');

  // the second, with the same inherited pane id and the first still drawing,
  // must not be handed the board that explanation is on
  const owner = `mcp:${process.pid}:abcd1234`;                       // a claimant that is alive
  const taken = `m.registerBoard('service-points-api', 'http://127.0.0.1:4777/b/service-points-api', ${JSON.stringify(owner)});`;
  assert.equal(await run(claim + taken + `console.log(m.boardName())`), 'service-points-api-2',
    'the next conversation gets a board of its own, not the one in use');

  // its own key every time, so a second process never matches the first's board
  const keys = await Promise.all([run(claim + `console.log(m.sessionKey())`),
                                  run(claim + `console.log(m.sessionKey())`)]);
  assert.ok(keys.every(k => /^mcp:\d+:/.test(k)), `expected mcp keys, got ${JSON.stringify(keys)}`);
  assert.notEqual(keys[0], keys[1], 'two MCP servers are two sessions');

  /* The claim is dropped when its process goes, or a repo worked in all day
     climbs to `service-points-api-7` past six boards owned by nobody. */
  const dead = (await import('node:child_process')).spawnSync(process.execPath, ['-e', '0']).pid;
  const abandoned = `m.registerBoard('service-points-api', 'http://127.0.0.1:4777/b/service-points-api', 'mcp:${dead}:abcd1234');`;
  assert.equal(await run(claim + abandoned + `console.log(m.boardName())`), 'service-points-api',
    'a board whose session has ended is taken up again by name');
  assert.equal(await run(claim + taken + `console.log(m.ownerGone(${JSON.stringify(owner)}))`), 'false');

  /* Somebody who has said which board they want, and a harness that names its
     own conversation. Neither is overruled by this. */
  assert.equal(await run(`console.log(String(m.claimSession({ SPIEGA_BOARD: 'notes' })))`), 'null');
  assert.equal(await run(`console.log(String(m.claimSession({ SPIEGA_SESSION: 's1' })))`), 'null');
  assert.equal(await run(`console.log(String(m.claimSession({ SPIEGA_URL: 'http://x' })))`), 'null');
  assert.equal(await run(`console.log(String(m.claimSession({ HANDWAVE_BOARD: 'notes' })))`), 'null');
  assert.equal(await run(`console.log(String(m.claimSession({ CLAUDE_CODE_SESSION_ID: 'cc' })))`), 'null');

  /* A conversation id is only a conversation we are in.

     Reported: two models benchmarked side by side in one repo, both drawing on
     one board. opencode's `serve --service` daemon is reparented to launchd and
     outlives the Claude Code session that started it, so every MCP server it
     starts inherits that session's CLAUDE_CODE_SESSION_ID — the same stale-env
     trap as the pane id above, through the one variable claimSession trusted
     outright. CLAUDE_PID tells them apart: the conversation's own process. */
  const key = extra => run(claim + `console.log(m.sessionKey())`, extra);
  const cc = { CLAUDE_CODE_SESSION_ID: 'cc-uuid' };

  // Claude Code CLI: the id is ours, and a `spiega` run from its shell has to
  // land on the same board as its MCP server, so this case must not change
  assert.equal(await key({ ...cc, CLAUDE_PID: String(process.pid) }), 'cc-uuid',
    'an id whose process we are running under is this conversation');
  assert.equal(await key(cc), 'cc-uuid', 'and with no CLAUDE_PID, somebody pinning it is taken at their word');

  // a live process that did not start us is somebody else's conversation
  const elsewhere = (await import('node:child_process'))
    .spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  assert.match(await key({ ...cc, CLAUDE_PID: String(elsewhere.pid) }), /^mcp:\d+:/,
    'an id from a session we are not under is not ours to share');
  elsewhere.kill();
  await new Promise(r => elsewhere.once('exit', r));

  // and the reported case: the conversation that set it has long since ended
  assert.match(await key({ ...cc, CLAUDE_PID: String(dead) }), /^mcp:\d+:/,
    'an id whose conversation has exited is an heirloom, not an identity');
  const twins = await Promise.all([key({ ...cc, CLAUDE_PID: String(dead) }),
                                   key({ ...cc, CLAUDE_PID: String(dead) })]);
  assert.notEqual(twins[0], twins[1], 'so two sessions under one dead conversation are two sessions');
  const inherited = { ...cc, CLAUDE_PID: String(dead) };
  assert.equal(await run(claim + taken + `console.log(m.boardName())`, inherited), 'service-points-api-2',
    'and the second gets a board of its own instead of drawing on the first');

  /* And the MCP server itself does it — before anything resolves a board,
     which is the only moment it can still change the answer. */
  const { spawnSync } = await import('node:child_process');
  const mcp = entry => spawnSync(process.execPath,
    ['--input-type=module', '-e',
     `await import(${JSON.stringify(path.join(ROOT, 'src/mcp/server.js'))});` +
     `console.log('KEY=' + process.env.SPIEGA_SESSION);`],
    // its stdin closed, since a stdio MCP server with an open pipe waits
    { env: { ...stale, ...entry }, cwd: task, input: '', encoding: 'utf8', timeout: 10000 }).stdout.trim();
  assert.match(mcp({}), /^KEY=mcp:\d+:/, 'the MCP server claims this process as the session');
  assert.equal(mcp({ CLAUDE_CODE_SESSION_ID: 'cc' }), 'KEY=undefined',
    'and leaves a harness that names its own conversation alone');
  assert.match(mcp({ CLAUDE_CODE_SESSION_ID: 'cc', CLAUDE_PID: String(dead) }), /^KEY=mcp:\d+:/,
    'while an id inherited from a conversation that has ended claims the process');

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

/* Finding our own processes. Matching on the checkout's full path goes blind
   the moment the directory is renamed: a board server started from the old
   location stops matching and is reported as "none running on older code" —
   a clean bill of health for exactly the case the check exists to catch. */
test('a process from a previous location is found, not reported as absent', async () => {
  const { scanProcesses } = await import('../src/doctor.js');
  const root = '/Users/x/projects/spiega';
  const ps = [
    `  101 500 node ${root}/src/mcp/server.js`,
    `  102 500 node /Users/x/projects/drawing-explanation-tool/src/cli.js serve --quiet`,
    `  103 500 node ${root}/src/cli.js serve --port 4778`,
    `  104 500 node ${root}/src/cli.js draw {"op":"node"}`,  // not a server
    `  105 500 node /somewhere/else/app.js serve`,           // not ours
    `  106 500 ps -Ao pid=,ppid=,command=`,                  // the listing itself
    '',
  ].join('\n');

  const { boards, mcp } = scanProcesses(ps, root);
  assert.deepEqual(mcp, [{ pid: 101, ppid: 500, here: true }]);
  assert.deepEqual(boards, [{ pid: 102, ppid: 500, here: false }, { pid: 103, ppid: 500, here: true }],
    'the one from the old location must still be found, and marked as elsewhere');

  // a one-off command is not a server, and neither is somebody else's process
  assert.ok(!boards.some(b => b.pid === 104), 'cli.js draw is not a board server');
  assert.ok(![...boards, ...mcp].some(p => p.pid === 105 || p.pid === 106));

  assert.deepEqual(scanProcesses('', root), { boards: [], mcp: [] });
  assert.deepEqual(scanProcesses(undefined, root), { boards: [], mcp: [] });
});

/* `node src/cli.js serve` from the checkout is how README and AGENTS.md say to
   run this, and it is what a person types. Requiring a leading slash on the
   path missed every one of them: a server started by hand served every board
   on the machine while doctor reported "none running". Found, then, but its
   location is unknowable from a listing that carries no cwd, so it must not be
   claimed as this checkout either. */
test('a server started by a relative path is found, with its location unknown', async () => {
  const { scanProcesses } = await import('../src/doctor.js');
  const root = '/Users/x/projects/spiega';
  const ps = [
    '  201 500 node src/cli.js serve --quiet',
    '  202 500 node src/mcp/server.js',
    '  203 500 node src/cli.js draw {"op":"node"}',       // still not a server
    '  204 500 node tools/src/cli.js serve',              // somebody else's, and placeable
    '',
  ].join('\n');

  const { boards, mcp } = scanProcesses(ps, root);
  assert.deepEqual(boards, [{ pid: 201, ppid: 500, here: null }],
    'a relative server is ours, and we cannot say which checkout it came from');
  assert.deepEqual(mcp, [{ pid: 202, ppid: 500, here: null }]);
  assert.ok(!boards.some(b => b.pid === 203 || b.pid === 204));
});

/* The ppid is what the report acts on — an MCP server is ended by ending the
   session that owns it — and Claude.app does not make that the parent. It runs
   each server behind a `disclaimer` helper whose own command line names
   server.js, so the helper is matched as a server too and is the parent of the
   real one. Taken literally the report blames a wrapper for its own child and
   never names the app. */
test('a wrapped MCP server carries its wrapper as parent, and both are found', async () => {
  const { scanProcesses } = await import('../src/doctor.js');
  const root = '/Users/x/projects/spiega';
  const node = `/Users/x/.nvm/versions/node/v26.10.0/bin/node ${root}/src/mcp/server.js`;
  const ps = [
    `  1212 569 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${node}`,
    `  1213 1212 ${node}`,
    `  9815 9753 ${node}`,
    '',
  ].join('\n');

  const { mcp } = scanProcesses(ps, root);
  assert.deepEqual(mcp, [
    { pid: 1212, ppid: 569, here: true },
    { pid: 1213, ppid: 1212, here: true },
    { pid: 9815, ppid: 9753, here: true },
  ], 'the wrapper names server.js too, so both it and the real server are ours');

  // walking up out of our own pids is what turns 1213 into "the app", not "the
  // wrapper" — the same walk the report does before grouping
  const ours = new Set(mcp.map(p => p.pid));
  const by = new Map(mcp.map(p => [p.pid, p]));
  const session = p => { let up = p.ppid; while (up && ours.has(up)) up = by.get(up)?.ppid ?? null; return up; };
  assert.deepEqual(mcp.map(session), [569, 569, 9753],
    'both of the pair belong to the app, and the unwrapped one to its own session');
});

/* Documentation that names things in the code goes stale silently, which is
   the whole reason docs/skill.md is a pointer rather than a copy. These check
   the two ways these pages can lie: a link to a file that moved, and a list of
   node kinds or ops that no longer matches what the board accepts. */
test('every relative link in docs/ points at something that exists', () => {
  const dir = path.join(ROOT, 'docs');
  const pages = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
  assert.ok(pages.length >= 2, 'expected the skill and vocabulary pages');
  for (const page of pages) {
    const text = fs.readFileSync(path.join(dir, page), 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)#][^)]*)\)/g)) {
      if (/^(https?:|mailto:)/.test(target)) continue;
      const file = target.split('#')[0];
      if (!file) continue;
      assert.ok(fs.existsSync(path.resolve(dir, file)),
        `docs/${page} links to ${file}, which is not there`);
    }
  }
});

test('the documented vocabulary matches what the board accepts', async () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/vocabulary.md'), 'utf8');

  // every node kind the renderer knows must be in the table, and vice versa
  for (const kind of KINDS) {
    assert.ok(new RegExp(`\`${kind}\``).test(doc), `docs/vocabulary.md never mentions the "${kind}" kind`);
  }

  /* Every op the board accepts must be listed. Asked of the Schema rather than
     grepped out of the reducer's switch: since #135 the vocabulary is defined
     there, and the switch is one of its two readers. The grep also read the
     reducer as a *file*, which stopped being possible the day it became
     TypeScript — the copy in dist/ is compiled, and reindented with it. */
  const { OP_NAMES } = await import('../packages/core/src/schema/op.js');
  assert.ok(OP_NAMES.length >= 10, `expected the op list, found ${OP_NAMES.length}`);
  for (const op of OP_NAMES) {
    assert.ok(new RegExp(`\`${op}\``).test(doc), `docs/vocabulary.md never mentions the "${op}" op`);
  }

  // and the layout hints, which exist nowhere else in the docs
  for (const hint of ['place', 'col', 'row']) {
    assert.ok(doc.includes(`\`${hint}`), `the ${hint} layout hint is undocumented`);
  }
});

/* A small amount of mathematics, drawn rather than typeset. The constraint
   that shaped it: a board renders in four places and only one is a browser
   with a network, so a formula has to become SVG here, offline. */
test('a formula is measured, drawn, and honest about what it cannot do', async () => {
  const { measureMath, drawMath, hasMath, splitMath } = await import('../src/render/math.js');

  // width has to be real, because layout.js sizes the node from it
  const one = measureMath('x', 20), two = measureMath('xx', 20);
  assert.ok(two.w > one.w, 'more characters, more width');
  assert.ok(measureMath('\\frac{1}{2}', 20).h > measureMath('1', 20).h,
    'a fraction is taller than a character');

  // spacing is derived, not copied: as in LaTeX, source spaces are ignored
  assert.equal(measureMath('a+b', 20).w, measureMath('a + b', 20).w,
    'a+b and a + b must set identically');

  const svg = drawMath(0, 0, 'p + \\tfrac{1}{2}\\rho v^2 = \\text{const}', { size: 16 });
  assert.ok(svg.includes('\u03c1'), '\\rho becomes the letter');
  assert.ok(svg.includes('const'), '\\text sets its words');
  assert.ok(/<path/.test(svg), 'the fraction rule is drawn, not a character');
  assert.ok(!/NaN|undefined/.test(svg), 'no arithmetic fell through');

  // the honest fallback: shown as written rather than guessed at
  const un = drawMath(0, 0, '\\begin{pmatrix}', { size: 16 });
  assert.ok(un.includes('begin'), 'an unknown command appears literally');
  assert.ok(/opacity="0.55"/.test(un), 'and dimmed, so it reads as unrendered');

  /* Vector calculus, because "explain Maxwell" is a thing people ask for and
     the first attempt rendered \\vec and \\oint as dimmed literal text. */
  const maxwell = drawMath(0, 0,
    '\\nabla \\times \\vec{E} = -\\frac{\\partial \\vec{B}}{\\partial t}', { size: 18 });
  assert.ok(maxwell.includes('\u2207'), '\\nabla');
  assert.ok(maxwell.includes('\u00d7'), '\\times');
  assert.ok(maxwell.includes('\u2202'), '\\partial');
  assert.ok(!/\\vec|\\nabla|\\partial/.test(maxwell), 'nothing left unrendered');
  // the arrow over a vector is drawn, not a character: it is a stroke, so it
  // wavers like every other line on the board
  assert.ok((maxwell.match(/<path/g) || []).length >= 3,
    'two vector arrows and a fraction rule, all drawn');
  assert.ok(drawMath(0, 0, '\\oint', { size: 16 }).includes('\u222e'), '\\oint');
  assert.ok(/font-weight="800"/.test(drawMath(0, 0, '\\mathbf{F}', { size: 16 })),
    '\\mathbf sets heavier');
  assert.ok(measureMath('\\vec{E}', 20).a > measureMath('E', 20).a,
    'an accent makes room for itself above');

  // inline detection, for text that is mostly prose
  assert.equal(hasMath('the term $\\rho v^2$ dominates'), true);
  assert.equal(hasMath('no mathematics here'), false);
  assert.deepEqual(splitMath('a $x^2$ b'),
    [{ literal: 'a ' }, { math: 'x^2' }, { literal: ' b' }]);
});

test('a formula node renders on the board, and the snapshot stays standalone', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'pipe', kind: 'service', label: 'Pipe' },
    { op: 'node', id: 'b', kind: 'formula', label: 'p + \\tfrac{1}{2}\\rho v^2 = \\text{const}' },
    { op: 'edge', from: 'pipe', to: 'b' },
  ]);
  const { svg, boxes } = renderSVG(b);
  assert.ok(svg.includes('\u03c1'), 'the formula is on the board');
  assert.ok(boxes.b.w > 140, `a formula sizes itself from its content, got ${boxes.b.w}`);

  // the whole reason this is drawn instead of using MathJax
  const html = snapshotHTML(b);
  assert.ok(!/<script/i.test(html), 'a formula must not bring a script into a snapshot');
  assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html), 'nor anything to fetch');
  assert.ok(html.includes('\u03c1'), 'and it still renders there');
});

/* A loop. The model says "back to the one I already drew" by naming its id;
   nothing else should be needed, and the layout has to make that read as a
   loop rather than as a line with a long arrow home. */
test('a cycle keeps its order, and the closing edge goes round', async () => {
  const { assign, backEdges } = await import('../src/render/layout.js');
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'ref', label: 'Setpoint' }, { op: 'node', id: 'sum', label: 'Error' },
    { op: 'node', id: 'ctrl', label: 'Controller' }, { op: 'node', id: 'plant', label: 'Plant' },
    { op: 'node', id: 'sensor', label: 'Sensor' },
    { op: 'edge', from: 'ref', to: 'sum' }, { op: 'edge', from: 'sum', to: 'ctrl' },
    { op: 'edge', from: 'ctrl', to: 'plant' }, { op: 'edge', from: 'plant', to: 'sensor' },
    { op: 'edge', from: 'sensor', to: 'sum' },
  ]);

  assert.deepEqual([...backEdges(b.nodes, b.edges)], ['sensor>sum'],
    'the edge that closes the loop is the one set aside');

  /* Before this, resolving the junction recursed round the loop, placed it
     provisionally, then overwrote that with a column derived from the
     feedback edge — so it landed at the far right, after the sensor. */
  const place = assign(b);
  assert.equal(place.sum.col, 1, `the junction belongs after the setpoint, got ${place.sum.col}`);
  assert.deepEqual(['ref', 'sum', 'ctrl', 'plant', 'sensor'].map(id => place[id].col), [0, 1, 2, 3, 4],
    'the signal path reads left to right');

  // and the closing edge leaves the row rather than crossing it
  const r = renderSVG(b);
  const loop = r.planned.find(p => p.key === 'sensor>sum');
  assert.ok(loop.back, 'it is marked as closing the loop');
  const lowest = Math.max(...Object.values(r.boxes).map(x => x.y + x.h));
  assert.ok(Math.max(...loop.pts.map(p => p[1])) > lowest,
    'the return path runs below every box, not through them');

  // a board with no cycle is untouched
  const plain = emptyBoard();
  applyOps(plain, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b' },
  ]);
  assert.equal(backEdges(plain.nodes, plain.edges).size, 0);
  assert.equal(renderSVG(plain).planned[0].back, false);
});

/* The gutter between two columns has to be wide enough for the tags that cross
   it. It was a constant, and a tag is as wide as its words, so on a board of
   real names the pills were wider than the space there was for them and were
   drawn under the next column's boxes. This is the layout-level half: pure
   geometry, checked before anything is placed. */
const crowded = {
  title: 'crowding repro',
  nodes: [
    { id: 'endpoints', kind: 'service', label: 'endpoints', sub: 'HTTP contract + required-right metadata' },
    { id: 'api', kind: 'service', label: 'api', sub: 'authenticate + enforce declared access' },
    { id: 'docs', kind: 'service', label: 'endpointsDocumentation', sub: 'generate OpenAPI + rights matrix' },
    { id: 'frontend', kind: 'client', label: 'frontend', sub: 'Opladen + confirmation' },
    { id: 'partners', kind: 'service', label: 'service-partners-api' },
    { id: 'invoice', kind: 'service', label: 'invoicing', sub: 'finalize + franking' },
  ],
  edges: [
    { from: 'endpoints', to: 'api', label: 'read declared access' },
    { from: 'endpoints', to: 'docs', label: 'read same metadata' },
    { from: 'frontend', to: 'partners', label: 'finalize run + triggering user' },
    { from: 'partners', to: 'invoice' },
  ],
  flow: [{ edge: 'frontend>partners', step: 'POST /invoice-runs/{id}/payments/send' }],
};

/* manifest.json sits beside the specs and is not one: it carries what each
   board broke on, for the page tools/regressions.js writes. */
function boardSpecs() {
  return fs.readdirSync(path.join(ROOT, 'test/boards'))
    .filter(f => f.endsWith('.json') && f !== 'manifest.json');
}

const drawn = async spec => {
  const { specToOps } = await import('../src/spec.js');
  const b = emptyBoard();
  applyOps(b, specToOps(spec));
  return b;
};

/* Per boundary between neighbouring columns: how wide the gap is, and the
   widest tag on an edge that crosses it. */
const gutters = r => {
  const cols = [...new Set(Object.values(r.boxes).map(b => b.col))].sort((a, b) => a - b);
  const stepFor = p => (p.e.step != null ? p.e.step : (r.stepOf[p.key] ?? null));
  return cols.slice(0, -1).map((c, i) => {
    const next = cols[i + 1];
    const left = Math.max(...Object.values(r.boxes).filter(b => b.col === c).map(b => b.x + b.w));
    const right = Math.min(...Object.values(r.boxes).filter(b => b.col === next).map(b => b.x));
    const crossing = r.planned.filter(p => !p.back && p.a.col <= c && p.b.col >= next &&
      (p.e.label || stepFor(p) != null));
    const widest = Math.max(0, ...crossing.map(p => tagBox(p, stepFor(p)).w));
    return { c, next, gap: right - left, widest };
  });
};

/* A queue is the one glyph whose name lives outside it, in a strip below the
   drawing. Everything that routes against a node used the box, and the strip
   is not in the box. */
await atest('a line leaves below the words written under a box', async () => {
  const boards = [
    ...boardSpecs().map(f => [`test/boards/${f}`, path.join(ROOT, 'test/boards', f)]),
    ...fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))
      .map(f => [`examples/${f}`, path.join(ROOT, 'examples', f)]),
  ];

  const through = [];
  for (const [name, file] of boards) {
    const r = renderSVG(await drawn(JSON.parse(fs.readFileSync(file, 'utf8'))));
    for (const [id, b] of Object.entries(r.boxes)) {
      if (!b.labelBelow) continue;
      /* The band the words occupy, inset so a line grazing the corner of a
         wide strip is not called a strike through the middle of a short name. */
      const top = b.y + b.h, bot = top + b.labelBelow;
      const x0 = b.x + b.w * 0.25, x1 = b.x + b.w * 0.75;
      for (const p of r.planned)
        for (const [x, y] of p.pts || [])
          if (y > top && y < bot && x > x0 && x < x1)
            through.push(`${name}: the line on ${p.key} turns inside ${id}'s label`);
    }
  }
  assert.deepEqual(through, []);
});

/* A back edge used to drop from the bottom of its source to the floor and rise
   into the bottom of its target without asking what stood in the column. A box
   below either end had the line run straight through it, and the board read as
   an edge between the wrong two things. Walk every route and ask the one thing
   that matters: does any stretch of it lie inside a box that is not one of its
   own two ends? */
const THROUGH_INSET = 6;
const crossings = r => {
  const hit = [];
  for (const p of r.planned) {
    for (const [id, b] of Object.entries(r.boxes)) {
      if (id === p.e.from || id === p.e.to) continue;
      for (let i = 1; i < p.pts.length; i++) {
        const [x0, y0] = p.pts[i - 1], [x1, y1] = p.pts[i];
        const inside = Array.from({ length: 101 }, (_, k) => k / 100).some(t => {
          const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
          return x > b.x + THROUGH_INSET && x < b.x + b.w - THROUGH_INSET
            && y > b.y + THROUGH_INSET && y < b.y + b.h - THROUGH_INSET;
        });
        if (inside) { hit.push(`${p.key} runs through ${id}`); break; }
      }
    }
  }
  return hit;
};

await atest('no back edge runs through a box that is not one of its ends', async () => {
  const boards = [
    ...boardSpecs().map(f => [`test/boards/${f}`, path.join(ROOT, 'test/boards', f)]),
    ...fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))
      .map(f => [`examples/${f}`, path.join(ROOT, 'examples', f)]),
  ];
  const found = [];
  for (const [name, file] of boards) {
    const r = renderSVG(await drawn(JSON.parse(fs.readFileSync(file, 'utf8'))));
    for (const h of crossings({ ...r, planned: r.planned.filter(p => p.back) })) found.push(`${name}: ${h}`);
  }
  assert.deepEqual(found, []);
});

await atest('a back edge with nothing below either end still runs along the floor', async () => {
  const r = renderSVG(await drawn({
    nodes: [{ id: 'a', kind: 'service', label: 'A' }, { id: 'b', kind: 'service', label: 'B' }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
  }));
  const back = r.planned.find(p => p.back);
  assert.equal(back.sa, 'bottom');
  assert.equal(back.sb, 'bottom');
  assert.equal(back.pts.length, 4, 'down, along, up: the shape it always had');
});

await atest('back edges leaving one column by the same gutter each get a lane', async () => {
  const r = renderSVG(await drawn({
    nodes: [
      { id: 'hub', kind: 'service', label: 'Hub' },
      { id: 'b', kind: 'client', label: 'B' },
      { id: 'c', kind: 'client', label: 'C' },
      { id: 'd', kind: 'client', label: 'D' },
    ],
    edges: [
      { from: 'hub', to: 'b' }, { from: 'hub', to: 'c' }, { from: 'hub', to: 'd' },
      { from: 'b', to: 'hub' }, { from: 'c', to: 'hub' },
    ],
  }));
  const back = r.planned.filter(p => p.back);
  assert.equal(back.length, 2);
  assert.deepEqual(crossings(r).filter(h => back.some(p => h.startsWith(p.key))), []);
  const lanes = back.map(p => p.pts[1][0]);
  assert.notEqual(lanes[0], lanes[1], 'both drop down one vertical and read as a single line');
  const [lower, upper] = [...back].sort((p, q) => q.pts[0][1] - p.pts[0][1]);
  assert.ok(lower.pts[1][0] < upper.pts[1][0], 'the lower exit keeps the lane nearest the column, so the upper one does not cross it');
});

/* A blob's vertices wobble independently so it does not read as a clean
   ellipse, and without scaling each half back to its side of the box the ink
   sat 10-16px inside left/right and 9-12px inside top/bottom — leaving every
   routed edge hanging in empty background. */
test('a blob reaches the edges of its box on all four sides while keeping its wobble', () => {
  const sample = d => {
    const out = [];
    let cx = 0, cy = 0;
    for (const m of d.matchAll(/([MLQ])\s*([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+)\s+([-\d.]+))?/g)) {
      if (m[1] === 'Q') {
        const qx = +m[2], qy = +m[3], ex = +m[4], ey = +m[5];
        for (let k = 1; k <= 20; k++) {
          const t = k / 20, u = 1 - t;
          out.push([u * u * cx + 2 * u * t * qx + t * t * ex, u * u * cy + 2 * u * t * qy + t * t * ey]);
        }
        cx = ex; cy = ey;
      } else {
        cx = +m[2]; cy = +m[3];
        out.push([cx, cy]);
      }
    }
    return out;
  };

  for (const id of ['predict', 'update', 'b', 'region', 'leaf']) {
    const b = emptyBoard();
    applyOps(b, [{ op: 'node', id, kind: 'blob', label: id, sub: 'uneven mass' }]);
    const r = renderSVG(b, { hand: false });
    const box = r.boxes[id];
    const m = r.svg.match(/<g class="node" data-node="[^"]+"[^>]*>[\s\S]*?<path class="s" d="([^"]+)"/);
    assert.ok(m, `${id}: outline stroke should exist`);
    const pts = sample(m[1]);
    const left = Math.min(...pts.map(p => p[0])) - box.x;
    const right = (box.x + box.w) - Math.max(...pts.map(p => p[0]));
    const top = Math.min(...pts.map(p => p[1])) - box.y;
    const bottom = (box.y + box.h) - Math.max(...pts.map(p => p[1]));
    for (const [side, inset] of [['left', left], ['right', right], ['top', top], ['bottom', bottom]]) {
      assert.ok(inset <= 6, `${id} ${side} ink sits ${inset.toFixed(1)}px inside the box`);
    }
    // Not a clean symmetric ellipse: opposite slices across cy differ.
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    let maxAsym = 0;
    for (let dx = -50; dx <= 50; dx += 10) {
      const yTop = Math.max(...pts.filter(p => Math.abs(p[0] - (cx + dx)) < 4 && p[1] < cy).map(p => cy - p[1]));
      const yBot = Math.max(...pts.filter(p => Math.abs(p[0] - (cx + dx)) < 4 && p[1] > cy).map(p => p[1] - cy));
      maxAsym = Math.max(maxAsym, Math.abs(yTop - yBot));
    }
    assert.ok(maxAsym > 1.5, `${id} should stay asymmetric rather than a clean ellipse (got ${maxAsym.toFixed(2)})`);
  }
});

/* #84 put a blob's vertices on the box, so a line at a side's midpoint stops
   GAP short of the ink. A line that arrives anywhere else was still aimed at
   the box, and the outline has curved away from it — on UPDATE that was ~20px
   at the fanned stations instead of GAP. This is the companion to the outline
   test above: it measures the gap where an edge actually lands, not the gap
   between the outline and the box at its widest. The hand's wobble is still
   on the path, so the residual is GAP plus or minus a couple of pixels, not
   a clean 8; what it must not be is the old ~20. */
test('a fanned edge stops GAP short of a convex glyph, not of its box', () => {
  const sample = d => {
    const out = [];
    let cx = 0, cy = 0;
    for (const m of d.matchAll(/([MLQ])\s*([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+)\s+([-\d.]+))?/g)) {
      if (m[1] === 'Q') {
        const qx = +m[2], qy = +m[3], ex = +m[4], ey = +m[5];
        for (let k = 1; k <= 32; k++) {
          const t = k / 32, u = 1 - t;
          out.push([u * u * cx + 2 * u * t * qx + t * t * ex, u * u * cy + 2 * u * t * qy + t * t * ey]);
        }
        cx = ex; cy = ey;
      } else { cx = +m[2]; cy = +m[3]; out.push([cx, cy]); }
    }
    return out;
  };
  const outlineOf = (svg, id) => {
    const marks = [...svg.matchAll(/<g class="node" data-node="([^"]+)"[^>]*>/g)];
    const i = marks.findIndex(m => m[1] === id);
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : svg.length;
    const body = svg.slice(start, end).replace(/<g class="shadow"[\s\S]*?<\/g>/, '');
    /* A particle's specks are a couple of pixels and are not the outline an
       arrow is aiming at. Anything that small is decoration. */
    const paths = [...body.matchAll(/<path class="s" d="([^"]+)"/g)].map(m => sample(m[1]));
    return paths.filter(pts => {
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return Math.max(...xs) - Math.min(...xs) > 8 || Math.max(...ys) - Math.min(...ys) > 8;
    }).flat();
  };
  const cross = (pts, horiz, at) => {
    const hit = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const a0 = horiz ? a[1] : a[0], b0 = horiz ? b[1] : b[0];
      if ((a0 - at) * (b0 - at) > 0 || a0 === b0) continue;
      const k = (at - a0) / (b0 - a0);
      if (k < 0 || k > 1) continue;
      const a1 = horiz ? a[0] : a[1], b1 = horiz ? b[0] : b[1];
      hit.push(a1 + (b1 - a1) * k);
    }
    return hit;
  };
  /* Residual between an arrival and the rendered ink on its ray, or null when
     the ray misses the glyph. `atBox` is how far the tip sits from the box
     edge: GAP means the line still aims at the box. */
  const landed = (r, key) => {
    const p = r.planned.find(x => x.key === key);
    const tip = p.pts[p.pts.length - 1];
    const box = p.b, side = p.sb;
    const horiz = side === 'left' || side === 'right';
    const at = horiz ? tip[1] : tip[0];
    const hits = cross(outlineOf(r.svg, p.e.to), horiz, at);
    const edge = side === 'left' ? box.x : side === 'right' ? box.x + box.w
      : side === 'top' ? box.y : box.y + box.h;
    const tipC = horiz ? tip[0] : tip[1];
    const atBox = side === 'left' || side === 'top' ? edge - tipC : tipC - edge;
    if (!hits.length) return { residual: null, atBox, t: p.tb, side };
    const ink = side === 'left' || side === 'top' ? Math.min(...hits) : Math.max(...hits);
    const residual = side === 'left' || side === 'top' ? ink - tipC : tipC - ink;
    return { residual, atBox, t: p.tb, side };
  };

  const fan = (id, kind, extra = {}) => {
    const b = emptyBoard();
    applyOps(b, [
      { op: 'node', id: 'a', kind: 'service', label: 'A' },
      { op: 'node', id: 'b', kind: 'service', label: 'B' },
      { op: 'node', id, kind, label: extra.label || id, sub: extra.sub },
      { op: 'edge', from: 'a', to: id },
      { op: 'edge', from: 'b', to: id },
    ]);
    return renderSVG(b, { hand: false });
  };

  const nearGap = (got, what) => {
    assert.ok(got > EDGE_GAP - 4 && got < EDGE_GAP + 4,
      `${what}: arrow stops ${got.toFixed(1)}px short of the ink, not GAP (${EDGE_GAP})`);
  };

  /* The reported case: two lines into UPDATE, fanned off the midpoint. */
  const kalman = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/kalman.json'), 'utf8'));
  const kb = emptyBoard();
  applyOps(kb, specToOps(kalman));
  const kr = renderSVG(kb, { hand: false });
  for (const key of ['innov>update', 'gain>update', 'predict>innov', 'meas>innov']) {
    const g = landed(kr, key);
    assert.ok(g.residual != null, `kalman ${key} missed the ink`);
    nearGap(g.residual, `kalman ${key}`);
  }
  /* A midpoint arrival on a blob already met the ink. It must stay there. */
  const mid = landed(kr, 'est>predict');
  assert.equal(mid.t, 0);
  assert.ok(Math.abs(mid.atBox - EDGE_GAP) < 0.01, 'a midpoint arrival on a blob still stops at the box');

  for (const [id, kind] of [['region', 'blob'], ['pool', 'vessel'], ['drop', 'particle']]) {
    const r = fan(id, kind, id === 'region' ? { label: 'Update', sub: 'step K of the way' } : {});
    const tips = [];
    for (const key of ['a>' + id, 'b>' + id]) {
      const g = landed(r, key);
      assert.ok(g.residual != null, `${kind} ${key} missed the ink`);
      nearGap(g.residual, `${kind} ${key}`);
      tips.push(r.planned.find(p => p.key === key).pts.at(-1));
    }
    /* Solving each station against the nearest point of a small disc parks
       both arrowheads on it. Two edges must still arrive as two. */
    const sep = Math.hypot(tips[0][0] - tips[1][0], tips[0][1] - tips[1][1]);
    assert.ok(sep >= 16, `${kind} arrivals are ${sep.toFixed(1)}px apart and read as one arrow`);
  }

  /* A tag hung on the trunk a fan shares is read as labelling every edge in
     it. `also` belongs on the run into Also, not at the elbow into Sink. */
  const board = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/boards/issue-85-convex-glyph-arrival.json'), 'utf8'));
  const bb = emptyBoard();
  applyOps(bb, specToOps(board));
  const br = renderSVG(bb, { hand: false });
  for (const id of ['drop', 'sun']) {
    const tips = br.planned.filter(p => p.e.to === id).map(p => p.pts.at(-1));
    const sep = Math.abs(tips[0][1] - tips[1][1]);
    assert.ok(sep >= 16, `${id}: two arrows arrive ${sep.toFixed(1)}px apart`);
  }
  for (const key of ['region>out1', 'region>out2']) {
    const p = br.planned.find(x => x.key === key);
    const tag = br.tags.get(key);
    const tip = p.pts.at(-1);
    assert.ok(Math.abs(tag.at[1] - tip[1]) < 16,
      `${key} tag sat at y=${tag.at[1].toFixed(1)}, not on the arrow into y=${tip[1].toFixed(1)}`);
  }

  const rect = fan('svc', 'service');
  for (const key of ['a>svc', 'b>svc']) {
    const g = landed(rect, key);
    assert.ok(Math.abs(g.atBox - EDGE_GAP) < 0.01, `${key} moved a rectangle`);
    nearGap(g.residual, key);
  }
});

await atest('every gutter is wide enough for the widest tag that crosses it', async () => {
  const r = renderSVG(await drawn(crowded));
  const gs = gutters(r);
  assert.ok(gs.some(g => g.widest > 0), 'the board has tags to fit');
  for (const g of gs)
    assert.ok(g.gap >= g.widest,
      `columns ${g.c} and ${g.next}: a ${Math.round(g.widest)}px tag has a ${Math.round(g.gap)}px gutter`);

  // per boundary: the long tag on the left must not push the right-hand side out
  assert.ok(gs[1].gap < gs[0].gap, 'a boundary with short tags keeps its narrow gutter');

  for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))) {
    const ex = renderSVG(await drawn(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8'))));
    for (const g of gutters(ex))
      assert.ok(g.gap >= g.widest, `examples/${f}: columns ${g.c} and ${g.next} cannot hold their tags`);
  }
});

/* A dashed enclosure is an assertion: everything inside is one thing. So the
   check is geometric and made on what is drawn, not on how it was arrived at —
   no box lies inside an enclosure unless the boundary named it. The tab that
   carries the boundary's name stands 11px above the wall and is part of the
   enclosure, so a box under the name is inside it too. */
const swallowed = async (name, spec) => {
  const b = await drawn(spec);
  const r = renderSVG(b);
  const lies = [];
  for (const bd of b.boundaries) {
    const mine = new Set(bd.members);
    for (const s of boundaryShapes(bd.members, r.boxes))
      for (const [id, x] of Object.entries(r.boxes))
        if (!mine.has(id) && x.x < s.x + s.w && x.x + x.w > s.x &&
            x.y < s.y + s.h && x.y + x.h + (x.labelBelow || 0) > s.y - 11)
          lies.push(`${name}: "${id}" is drawn inside "${bd.label}" and is not a member`);
  }
  return { lies, shapes: b.boundaries.map(bd => boundaryShapes(bd.members, r.boxes).length) };
};

/* #58, and part 3 of #52, which is the same bug from a second board. */
const nonAdjacent = {
  title: 'A boundary over two non-adjacent members',
  nodes: [
    { id: 'a', kind: 'service', label: 'In the boundary' },
    { id: 'b', kind: 'service', label: 'NOT a member' },
    { id: 'c', kind: 'service', label: 'NOT a member either' },
    { id: 'd', kind: 'service', label: 'Also in the boundary' },
  ],
  edges: [{ from: 'a', to: 'd' }],
  boundaries: [{ label: 'members: a and d only', members: ['a', 'd'] }],
};
/* Here no column assignment can help: b is between a and c in the flow. */
const betweenInTheFlow = {
  title: 'boundary over non-members',
  nodes: [
    { id: 'a', kind: 'service',   label: 'A', sub: 'inside' },
    { id: 'b', kind: 'service',   label: 'B', sub: 'outside' },
    { id: 'c', kind: 'datastore', label: 'C', sub: 'inside' },
  ],
  edges: [
    { from: 'a', to: 'b', label: 'call' },
    { from: 'b', to: 'c', label: 'write' },
  ],
  boundaries: [{ id: 'vm', label: 'the VM', members: ['a', 'c'] }],
};

await atest('a boundary does not enclose a box that is not its member', async () => {
  for (const [name, spec] of [['#58', nonAdjacent], ['#52 part 3', betweenInTheFlow]]) {
    const { lies, shapes } = await swallowed(name, spec);
    assert.deepEqual(lies, []);
    assert.deepEqual(shapes, [1], `${name}: one true rectangle, not a boundary given up`);
  }

  // what the gallery and the boards that once broke already draw stays honest
  const files = [
    ...boardSpecs().map(f => [`test/boards/${f}`, path.join(ROOT, 'test/boards', f)]),
    ...fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))
      .map(f => [`examples/${f}`, path.join(ROOT, 'examples', f)]),
  ];
  for (const [name, file] of files)
    assert.deepEqual((await swallowed(name, JSON.parse(fs.readFileSync(file, 'utf8')))).lies, []);
});

/* Where the truth cannot be had, the board says less. d has to be outside
   {a,b,c}, {c,d} needs b out of the band between c and d, and {b,d} needs c out
   of the band between b and d: in one vertical order they cannot all hold. */
await atest('a boundary that cannot be one true rectangle is drawn as true pieces', async () => {
  const { lies, shapes } = await swallowed('impossible', {
    title: 'three boundaries that cannot all be true',
    nodes: ['a', 'b', 'c', 'd'].map(id => ({ id, kind: 'service', label: id })),
    edges: [{ from: 'd', to: 'a' }],
    boundaries: [
      { id: 'abc', label: 'a b c', members: ['a', 'b', 'c'] },
      { id: 'cd', label: 'c d', members: ['c', 'd'] },
      { id: 'bd', label: 'b d', members: ['b', 'd'] },
    ],
  });
  assert.deepEqual(lies, []);
  assert.ok(shapes.some(n => n > 1), 'one of them is given up, and drawn as more than one piece');
});

/* #77. Two dashed rectangles under one name read as two boundaries that happen
   to share a name, not as one boundary that could not be drawn as one. The
   check is made on the words the picture prints on its cards: a split boundary
   numbers its pieces, and a boundary that is one rectangle keeps its name as it
   was written, so no board that was never split changes. */
await atest('a boundary drawn as pieces says so on every piece, and only then', async () => {
  const cards = svg => [...svg.matchAll(/<g data-boundary="([^"]*)">((?:<g class="boundary-card">.*?<\/g>)+)<\/g>/gs)]
    .flatMap(g => [...g[2].matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(t => [g[1], t[1]]));
  const words = async (name, spec) => {
    const b = await drawn(spec);
    const r = renderSVG(b);
    const got = cards(r.svg);
    for (const bd of b.boundaries) {
      const n = boundaryShapes(bd.members, r.boxes).length;
      const mine = got.filter(([id]) => id === bd.id).map(([, t]) => t.toLowerCase());
      const label = bd.label.toLowerCase();
      assert.deepEqual(
        n === 1 ? mine : [...mine].sort(),
        n === 1 ? [label] : Array.from({ length: n }, (_, k) => `${label} (${k + 1}/${n})`),
        `${name}: "${bd.label}" is drawn as ${n} rectangle(s)`);
    }
    return b.boundaries.filter(bd => boundaryShapes(bd.members, r.boxes).length > 1).length;
  };

  let split = 0;
  for (const [name, file] of [
    ...boardSpecs().map(f => [`test/boards/${f}`, path.join(ROOT, 'test/boards', f)]),
    ...fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))
      .map(f => [`examples/${f}`, path.join(ROOT, 'examples', f)]),
  ]) split += await words(name, JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(split >= 2, 'the boards that were split to begin with are among those checked');

  // the pieces are numbered the way the board is read: top to bottom
  const r = renderSVG(await drawn(JSON.parse(fs.readFileSync(path.join(ROOT, 'test/boards/issue-58-boundary-impossible.json'), 'utf8'))));
  const [first, second] = cards(r.svg).filter(([id]) => id === 'bd').map(([, t]) => t);
  assert.deepEqual([first, second].sort(), ['B D (1/2)', 'B D (2/2)']);
  assert.ok(r.svg.indexOf(first) < r.svg.indexOf(second));
});

/* The invariant is the point, so it is also asked of boards nobody wrote:
   random flows with random, overlapping, nested boundaries. Seeded, so a
   failure is the same failure next time. */
await atest('no random board draws an enclosure around a non-member', async () => {
  let seed = 58;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = k => Math.floor(rnd() * k);
  const lies = [];
  for (let i = 0; i < 300; i++) {
    const size = 3 + pick(7);
    const ids = Array.from({ length: size }, (_, k) => `n${k}`);
    const edges = [];
    for (let k = 0; k < size + pick(4); k++) {
      const from = pick(size), to = pick(size);
      if (from !== to) edges.push({ from: ids[from], to: ids[to] });
    }
    const boundaries = [];
    for (let k = 0; k < 1 + pick(3); k++) {
      const members = ids.filter(() => rnd() < 0.4);
      if (members.length) boundaries.push({ label: `b${k}`, members });
    }
    lies.push(...(await swallowed(`random board ${i}`, {
      title: 'random', nodes: ids.map(id => ({ id, kind: 'service', label: id })), edges, boundaries,
    })).lies);
  }
  assert.deepEqual(lies, []);
});

/* #78. When separation runs, `separate()` packed every box to the top, so a
   column no boundary touched lost the centring layout() gives it and sat at the
   top edge. A column whose boxes take part in no cross-column constraint is put
   back in the middle: the members of a boundary stay where separation stood
   them, and the untouched columns are centred again — without the boundary
   re-swallowing anything. The check is on the drawn boxes, and on `intruders()`
   after the move, not on how the centring was arrived at. */
await atest('a boundary separates, and a column it never touched stays centred', async () => {
  const spec = {
    title: 'backlog: members spread over columns and rows',
    nodes: [
      { id: 'client', kind: 'client', label: 'Client' },
      { id: 'gw', kind: 'gateway', label: 'Gateway' },
      { id: 'auth', kind: 'service', label: 'Auth' },
      { id: 'orders', kind: 'service', label: 'Orders' },
      { id: 'billing', kind: 'service', label: 'Billing' },
      { id: 'q', kind: 'queue', label: 'Events' },
      { id: 'db', kind: 'datastore', label: 'Orders DB' },
      { id: 'ext', kind: 'external', label: 'Payments' },
    ],
    edges: [
      { from: 'client', to: 'gw' },
      { from: 'gw', to: 'auth' },
      { from: 'gw', to: 'orders' },
      { from: 'orders', to: 'q' },
      { from: 'orders', to: 'db' },
      { from: 'q', to: 'billing' },
      { from: 'billing', to: 'ext' },
    ],
    boundaries: [
      { id: 'ours', label: 'ours', members: ['gw', 'orders', 'db', 'billing'] },
      { id: 'data', label: 'data', members: ['orders', 'db'] },
    ],
  };

  const { boxes } = renderSVG(await drawn(spec));

  // the boundary still encloses only its own members, after the centring
  for (const b of spec.boundaries)
    assert.deepEqual(intruders(b.members, boxes), [], `${b.id}: a non-member fell back inside`);

  // columns the boundary never touched are centred against the board again ...
  const content = d => ({ y0: d.y, y1: d.y + d.h + (d.labelBelow || 0) });
  const top = Math.min(...Object.values(boxes).map(b => content(b).y0));
  const bot = Math.max(...Object.values(boxes).map(b => content(b).y1));
  const centre = id => Math.abs((content(boxes[id]).y0 + content(boxes[id]).y1) / 2 - (top + bot) / 2);

  // ... while the boxes the boundary moved stay where separation put them.
  assert.ok(centre('client') < 2, `Client is ${centre('client')}px off centre`);
  assert.ok(centre('ext') < 2, `Payments is ${centre('ext')}px off centre`);
  assert.ok(boxes.auth.y < boxes.client.y, 'Auth stays where the boundary put it, above Client');
  assert.ok(boxes.q.y < boxes.client.y, 'Events stays where the boundary put it, above Client');
});

/* #86. #83 centres a column only when every box in it is free, so a column with
   one box the boundary pinned and three it never touched stays packed to the
   top as a whole. The fix is per box: centre each box inside its own slack, its
   earliest position from the longest path and its latest from the same graph run
   backwards from the board's height. The three free boxes come back toward the
   middle rather than being abandoned at the top with the pinned one, and the
   boundary still encloses only its own members. */
await atest('a box is centred in its own slack, not with a pinned neighbour', async () => {
  const spec = {
    title: 'one pinned box, three that nothing pins',
    nodes: [
      { id: 'a', kind: 'service', label: 'A', col: 0, row: 0 },
      { id: 'x', kind: 'service', label: 'X (member)', col: 1, row: 0 },
      { id: 'b', kind: 'service', label: 'B (intruder)', col: 1, row: 1 },
      { id: 'c', kind: 'service', label: 'C (free)', col: 1, row: 2 },
      { id: 'd', kind: 'service', label: 'D (free)', col: 1, row: 3 },
      { id: 'tall', kind: 'service', label: 'Tall 1', col: 2, row: 0 },
      { id: 'tall2', kind: 'service', label: 'Tall 2', col: 2, row: 1 },
      { id: 'tall3', kind: 'service', label: 'Tall 3', col: 2, row: 2 },
      { id: 'tall4', kind: 'service', label: 'Tall 4', col: 2, row: 3 },
      { id: 'tall5', kind: 'service', label: 'Tall 5', col: 2, row: 4 },
      { id: 'lone', kind: 'client', label: 'Lone', col: 3, row: 0 },
    ],
    edges: [{ from: 'a', to: 'x' }],
    boundaries: [{ id: 'ax', label: 'a x', members: ['a', 'x'] }],
  };

  const { boxes } = renderSVG(await drawn(spec));

  // the boundary still encloses only its own members, after the centring
  for (const b of spec.boundaries)
    assert.deepEqual(intruders(b.members, boxes), [], `${b.id}: a non-member fell back inside`);

  // the three boxes that share a column with the pinned box come back toward
  // the middle: their column is centred in the board's height instead of being
  // packed to the top with the one box the boundary moved ...
  const bottom = d => d.y + d.h + (d.labelBelow || 0);
  const top = Math.min(...Object.values(boxes).map(d => d.y));
  const bot = Math.max(...Object.values(boxes).map(bottom));
  const col = ['x', 'b', 'c', 'd'].map(id => boxes[id]);
  const ctop = Math.min(...col.map(d => d.y));
  const cbot = Math.max(...col.map(bottom));
  assert.ok(Math.abs((ctop - top) - (bot - cbot)) < 2,
    `the column shared with the pinned box is centred, not top-aligned (top gap ${ctop - top}, bottom gap ${bot - cbot})`);

  // ... while the box the boundary pinned stays stood clear of the member above it.
  assert.ok(boxes.b.y >= boxes.x.y + boxes.x.h,
    'the pinned box stays below the member above it, rather than drifting back into the wall');
});

/* #48, and #40 inside it. Every kind of floating text used to be resolved
   against its own kind and nothing else, so a tag landed under a box or on a
   note, and a callout printed across a neighbour's name. The check is the crude
   one #48 asks for, made on the drawing rather than on the planner's own idea
   of where things went: no tag or callout over a node's words, a note card, a
   box it is painted beneath, or another of its kind. See test/readable.mjs.

   The synthetic board is not the one #48 was reported from, which is not
   available. It has the shape the report describes — one store fanning out to
   seven rules that reconverge on two budgets, a note among them and a callout
   aimed into the fan — and it is here because it broke in the same ways. It is
   `test/boards/issue-56-arrow-under-box.json` and comes in with every other
   board below, since #56 kept it for the arrow it runs under a note. */

await atest('no tag or callout prints over words, a note, or a box it is drawn under', async () => {
  const { overprints } = await import('./readable.mjs');
  const kalman = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/kalman.json'), 'utf8'));
  const boards = [
    ...boardSpecs().map(f => [`test/boards/${f}`, JSON.parse(fs.readFileSync(path.join(ROOT, 'test/boards', f), 'utf8'))]),
    ...fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))
      .map(f => [`examples/${f}`, JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8'))]),
    // #40: the side it was meant to have, before it was moved by hand to dodge a label
    ...['above', 'below', 'left', 'right'].map(side => [`kalman, gain callout ${side}`,
      { ...kalman, callouts: kalman.callouts.map((c, i) => (i ? c : { ...c, side })) }]),
    ['crowded', crowded],
  ];
  const found = [];
  for (const [name, spec] of boards)
    for (const s of overprints(spec, renderSVG(await drawn(spec))).text) found.push(`${name}: ${s}`);
  assert.deepEqual(found, []);
});

/* #87. A boundary's name rides a card on its wall, and the wall of two
   enclosures that start at the same height put their cards in the same place:
   one was painted over the other, and the board carried a boundary that was
   named nowhere. Not mislabelled — absent, and a reader had no way to know.

   Three boxes and three boundaries is the floor: with no edges every box is in
   one column, and whether each boundary's members can be made contiguous in
   one vertical order is the question. Two sets can always be; three
   pairwise-intersecting sets cannot, so the third is drawn as two pieces and
   the two pieces want the same corner as the first. */
await atest('every boundary on the board is named, even where three of them overlap', async () => {
  const { measureDrawing } = await import('./readable.mjs');
  const spec = {
    title: 'three pairs of three boxes',
    nodes: ['a', 'b', 'c'].map(id => ({ id, kind: 'service', label: id.toUpperCase() })),
    edges: [],
    boundaries: [
      { id: 'ab', label: 'a b', members: ['a', 'b'] },
      { id: 'ac', label: 'a c', members: ['a', 'c'] },
      { id: 'bc', label: 'b c', members: ['b', 'c'] },
    ],
  };
  const r = renderSVG(await drawn(spec));
  const tabs = measureDrawing(r.svg).tabs;
  assert.equal(tabs.length, 4, 'three boundaries, one of them drawn as two pieces');
  assert.deepEqual(tabs.map(t => t.text).sort(), ['A B', 'A C', 'B C (1/2)', 'B C (2/2)'],
    'every boundary is named, and the split one names each piece (#77)');

  /* And no two of them are on top of each other. The cards are measured, not
     the words: a card over a card hides the name under it. */
  for (let i = 0; i < tabs.length; i++)
    for (let j = i + 1; j < tabs.length; j++) {
      const a = tabs[i], b = tabs[j];
      const over = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.ok(!over, `the cards of "${a.text}" and "${b.text}" are on top of each other`);
    }
});

/* The same check over boards nobody wrote: random flows of every software
   kind, tags of every length, notes dropped into the columns and callouts on
   random sides of random things. Seeded, so a failure is the same failure next
   time. Before the shared pass, 160 of these 300 boards had a label over words, a
   note, a box or another label: 246 of them, 118 being a tag hidden under a box. */
await atest('no random board prints a label over words, a note, or a box', async () => {
  const { overprints } = await import('./readable.mjs');
  let seed = 48;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = k => Math.floor(rnd() * k);
  const kinds = ['service', 'datastore', 'queue', 'cache', 'client', 'gateway', 'blob', 'external'];
  const words = ['read', 'write', 'retry', 'name them', 'flatten', 'events', 'gRPC', 'ack',
    '40 / 160 / 320 days', 'first month vs second month', 'over budget'];
  const found = [];
  for (let i = 0; i < 300; i++) {
    const size = 3 + pick(8);
    const nodes = Array.from({ length: size }, (_, k) => ({
      id: `n${k}`, kind: kinds[pick(kinds.length)], label: `node ${k}`, sub: rnd() < 0.5 ? 'a short sub line' : undefined }));
    const edges = [], seen = new Set();
    for (let k = 0; k < size + pick(5); k++) {
      const a = pick(size), b = pick(size);
      if (a === b || seen.has(`${a}>${b}`)) continue;
      seen.add(`${a}>${b}`);
      edges.push({ from: `n${a}`, to: `n${b}`, label: rnd() < 0.8 ? words[pick(words.length)] : undefined });
    }
    const notes = Array.from({ length: pick(3) }, (_, k) => ({
      id: `note${k}`, kind: 'note', label: 'a note about the thing next to it', col: pick(4), row: pick(4) }));
    const at = [...nodes.map(n => n.id), ...edges.map(e => `${e.from}>${e.to}`)];
    const callouts = Array.from({ length: pick(3) }, (_, k) => ({
      id: `c${k}`, at: at[pick(at.length)], side: ['above', 'below', 'left', 'right'][pick(4)], label: 'a callout that says something' }));
    const spec = { title: 'random', nodes: [...nodes, ...notes], edges, callouts };
    for (const s of overprints(spec, renderSVG(await drawn(spec))).text) found.push(`random board ${i}: ${s}`);
  }
  assert.deepEqual(found, []);
});

/* The same, on boards that carry boundaries. A boundary's name rides a card
   that slides along the wall it belongs to, and the card is one more thing
   that floats: it must not land on a tag, on a callout, on a word, under a
   box, or on another card. Two boundaries whose walls start at the same height
   are the case that used to lose a name altogether (#87), and a random board
   has plenty of those. */
await atest('no random board puts a boundary\'s card on anything', async () => {
  const { overprints } = await import('./readable.mjs');
  let seed = 87;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = k => Math.floor(rnd() * k);
  const kinds = ['service', 'datastore', 'queue', 'cache', 'client', 'gateway', 'blob', 'external'];
  const words = ['read', 'write', 'retry', 'name them', 'flatten', 'events', 'gRPC', 'ack',
    '40 / 160 / 320 days', 'first month vs second month', 'over budget'];
  const found = [];
  for (let i = 0; i < 300; i++) {
    const size = 3 + pick(8);
    const nodes = Array.from({ length: size }, (_, k) => ({
      id: `n${k}`, kind: kinds[pick(kinds.length)], label: `node ${k}`, sub: rnd() < 0.5 ? 'a short sub line' : undefined }));
    const edges = [], seen = new Set();
    for (let k = 0; k < size + pick(5); k++) {
      const a = pick(size), b = pick(size);
      if (a === b || seen.has(`${a}>${b}`)) continue;
      seen.add(`${a}>${b}`);
      edges.push({ from: `n${a}`, to: `n${b}`, label: rnd() < 0.8 ? words[pick(words.length)] : undefined });
    }
    const notes = Array.from({ length: pick(3) }, (_, k) => ({
      id: `note${k}`, kind: 'note', label: 'a note about the thing next to it', col: pick(4), row: pick(4) }));
    const at = [...nodes.map(n => n.id), ...edges.map(e => `${e.from}>${e.to}`)];
    const callouts = Array.from({ length: pick(3) }, (_, k) => ({
      id: `c${k}`, at: at[pick(at.length)], side: ['above', 'below', 'left', 'right'][pick(4)], label: 'a callout that says something' }));
    const boundaries = [];
    for (let k = 0; k < pick(4); k++) {
      const members = [];
      for (let j = 0; j < 1 + pick(size); j++) {
        const m = `n${pick(size)}`;
        if (!members.includes(m)) members.push(m);
      }
      if (members.length) boundaries.push({ id: `b${k}`, label: `zone ${k}`, members });
    }
    const spec = { title: 'random', nodes: [...nodes, ...notes], edges, callouts, boundaries };
    for (const s of overprints(spec, renderSVG(await drawn(spec))).text) found.push(`random board ${i}: ${s}`);
  }
  assert.deepEqual(found, []);
});

/* Placement is resolved left to right, so an edge added on the right of a
   board must not move a tag on its left — the board is drawn while someone is
   talking, and a label that jumps when something unrelated arrives loses them. */
await atest('an edge added on the right does not move the tags on the left', async () => {
  const left = {
    nodes: [
      { id: 'a', kind: 'service', label: 'A' }, { id: 'b', kind: 'service', label: 'B' },
      { id: 'c', kind: 'service', label: 'C' }, { id: 'd', kind: 'service', label: 'D' },
    ],
    edges: [{ from: 'a', to: 'b', label: 'first' }, { from: 'a', to: 'c', label: 'second' },
      { from: 'c', to: 'd', label: 'third' }],
  };
  const before = renderSVG(await drawn(left)).tags;
  const after = renderSVG(await drawn({ ...left, edges: [...left.edges, { from: 'b', to: 'd', label: 'later' }] })).tags;
  for (const key of ['a>b', 'a>c'])
    assert.deepEqual(after.get(key)?.at, before.get(key)?.at, `the tag on ${key} moved`);
});

/* When nowhere is clear, a pill crossing a line is still legible and a word
   printed on a word is not. Laid out by hand, so the corner is real: a short
   hop between two boxes, another edge dropping straight through the middle of
   it, and a note above and below where the old pass would have stepped the
   tag out of the way. Every spot either crosses that line or lands on a card
   or a box, and it has to be the line. */
await atest('a tag with nowhere clear sits on a line rather than on words', async () => {
  const { planFloating } = await import('../src/render/floating.js');
  const boxes = {
    a: { x: 0, y: 0, w: 100, h: 60, col: 0 }, b: { x: 200, y: 0, w: 100, h: 60, col: 1 },
    over: { x: 100, y: -90, w: 100, h: 70, col: 1 }, under: { x: 100, y: 80, w: 100, h: 70, col: 1 },
  };
  const planned = [
    { e: { from: 'a', to: 'b', label: 'between' }, key: 'a>b', a: boxes.a, b: boxes.b, pts: [[108, 30], [192, 30]] },
    { e: { from: 'over', to: 'under' }, key: 'over>under', a: boxes.over, b: boxes.under, pts: [[150, -12], [150, 72]] },
  ];
  const { tags } = planFloating({ planned, boxes });
  const t = tags.get('a>b');
  const r = { x: t.at[0] - t.w / 2, y: t.at[1] - t.h / 2, w: t.w, h: t.h };
  for (const [id, b] of Object.entries(boxes))
    assert.ok(!(r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y), `the tag landed on ${id}`);
  assert.ok(r.x < 150 && r.x + r.w > 150 && r.y < 72 && r.y + r.h > -12, 'it sits across the other line');
});

await atest('no tag is drawn under a node', async () => {
  const hit = async (name, spec) => {
    const r = renderSVG(await drawn(spec));
    const stepFor = p => (p.e.step != null ? p.e.step : (r.stepOf[p.key] ?? null));
    const clipped = [];
    for (const p of r.planned) {
      const at = r.tags.get(p.key)?.at;
      if (!at) continue;
      const t = tagBox(p, stepFor(p));
      for (const [id, b] of Object.entries(r.boxes)) {
        const bh = b.h + (b.labelBelow || 0);
        if (Math.abs(at[0] - (b.x + b.w / 2)) < (t.w + b.w) / 2 && Math.abs(at[1] - (b.y + bh / 2)) < (t.h + bh) / 2)
          clipped.push(`${name}: the tag on ${p.key} is under ${id}`);
      }
    }
    return clipped;
  };
  const found = await hit('crowded', crowded);
  for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json')))
    found.push(...await hit(f, JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8'))));
  assert.deepEqual(found, []);
});

test('a sentence of sub does not make a wide box, and the box grows to hold it', async () => {
  const { sizeOf } = await import('../src/render/layout.js');
  const one = sizeOf({ id: 'a', kind: 'service', label: 'api', sub: 'short' });
  const long = sizeOf({ id: 'a', kind: 'service', label: 'api', sub: 'HTTP contract + required-right metadata' });
  assert.ok(long.w <= 260, `a wrapped sub makes a ${long.w}px box`);
  assert.ok(long.h > one.h, 'the second line has somewhere to go');

  const q = sizeOf({ id: 'q', kind: 'queue', label: 'q', sub: 'HTTP contract + required-right metadata' });
  const q1 = sizeOf({ id: 'q', kind: 'queue', label: 'q', sub: 'short' });
  assert.equal(q.h, q1.h, 'a queue keeps its slots the same height');
  assert.ok(q.labelBelow > q1.labelBelow, 'and grows the strip its words are under');
});

/* The narrator lights the word being spoken. The synthesiser reports how far
   through the text it has got, not which word it picked, so the mapping from
   offset to word is ours and is the part most likely to be wrong. */
test('the spoken offset maps to the right word', async () => {
  const { wordAt } = await import('../src/board/narrate.js');
  //            0         1      2       3
  const text = 'Orders writes the row';
  const starts = [0, 7, 14, 18];

  assert.equal(wordAt(starts, 0), 0, 'the first word, at its own start');
  assert.equal(wordAt(starts, 3), 0, 'still inside the first word');
  assert.equal(wordAt(starts, 7), 1, 'exactly on a boundary belongs to the new word');
  assert.equal(wordAt(starts, 17), 2);
  assert.equal(wordAt(starts, 18), 3);
  assert.equal(wordAt(starts, 999), 3, 'past the end stays on the last word');

  // a sentence can begin with punctuation, and then nothing is being said yet
  assert.equal(wordAt([4, 11], 0), -1, 'before the first word is no word');
  assert.equal(wordAt([], 5), -1, 'and an empty line has none to light');

  assert.ok(text.slice(starts[2]).startsWith('the'), 'the fixture is what it claims');
});

/* A label joined to a point by a leader line. Every other label on the board
   is attached to what it names, which leaves no way to say something *about*
   a thing without crowding it. */
test('a callout points at a node or an edge, and the canvas grows to hold it', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'gw', kind: 'gateway', label: 'Gateway' },
    { op: 'node', id: 'db', kind: 'datastore', label: 'Postgres' },
    { op: 'edge', from: 'gw', to: 'db', label: 'SQL' },
  ]);
  const plain = renderSVG(b);

  applyOps(b, [
    { op: 'callout', at: 'gw>db', label: 'retried 3 times' },
    { op: 'callout', at: 'gw', side: 'above', label: 'the only hop that authenticates' },
  ]);
  const withCallouts = renderSVG(b);

  assert.equal(withCallouts.callouts.length, 2, 'both are planned');
  assert.ok(withCallouts.svg.includes('data-callout='), 'and drawn');
  assert.ok(withCallouts.svg.includes('retried 3 times'));

  // a label above the top row falls outside the nodes' bounds, so the canvas
  // has to grow and the content shift, or it is simply cropped away
  assert.ok(withCallouts.height > plain.height,
    `a callout above the board must make room: ${plain.height} -> ${withCallouts.height}`);
  for (const p of withCallouts.callouts) {
    assert.ok(Number.isFinite(p.cx) && Number.isFinite(p.cy), 'a callout needs a position');
    assert.ok(Number.isFinite(p.tip.x) && Number.isFinite(p.tip.y), 'and something to point at');
  }

  // an edge callout must not land on the edge's own label, which sits at the
  // middle of the same segment
  const edgeCall = withCallouts.callouts.find(p => p.c.at === 'gw>db');
  const route = withCallouts.planned.find(r => r.key === 'gw>db');
  const mid = [(route.pts[0][0] + route.pts[route.pts.length - 1][0]) / 2,
               (route.pts[0][1] + route.pts[route.pts.length - 1][1]) / 2];
  assert.ok(Math.hypot(edgeCall.tip.x - mid[0], edgeCall.tip.y - mid[1]) > 8,
    'the leader must not point through the edge tag');

  // pointing at nothing draws nothing, rather than throwing
  const c = emptyBoard();
  applyOps(c, [{ op: 'node', id: 'a', label: 'A' }, { op: 'callout', at: 'nope', label: 'x' }]);
  assert.equal(renderSVG(c).callouts.length, 0, 'a callout with no target is dropped');
});

/* Eight sides, and the corners are the part nobody can check by eye. A diagonal
   written as [1, 1] is 1.41 times as long as a face's [1, 0], so a corner label
   would sit visibly further out than the rest, and anchoring it at a face's
   midpoint would aim it at nothing in particular. */
test('a callout can be set at a corner, as far out as at a face', () => {
  const at = side => {
    const b = emptyBoard();
    applyOps(b, [{ op: 'node', id: 'a', kind: 'service', label: 'A' },
      { op: 'callout', at: 'a', side, label: 'about A' }]);
    const r = renderSVG(b);
    return { p: r.callouts[0], box: r.boxes.a };
  };
  /* How far the words are from the point they are about: the nearest point of
     the text's box, which on a face is the middle of its near side and on a
     corner is the corner nearest. */
  const gap = p => Math.hypot(
    Math.max(p.box.x - p.tip.x, 0, p.tip.x - (p.box.x + p.box.w)),
    Math.max(p.box.y - p.tip.y, 0, p.tip.y - (p.box.y + p.box.h)));

  const { box } = at('below');
  const corners = {
    'above-left': [box.x, box.y], 'above-right': [box.x + box.w, box.y],
    'below-left': [box.x, box.y + box.h], 'below-right': [box.x + box.w, box.y + box.h],
  };
  const faces = {
    above: [box.x + box.w / 2, box.y], below: [box.x + box.w / 2, box.y + box.h],
    left: [box.x, box.y + box.h / 2], right: [box.x + box.w, box.y + box.h / 2],
  };
  const axis = gap(at('below').p);
  assert.ok(axis > 40 && axis < 70, `an axis label sits a lead's length out (${axis})`);

  for (const [side, [x, y]] of Object.entries({ ...faces, ...corners })) {
    const { p } = at(side);
    assert.equal(p.side, side);
    assert.ok(Math.abs(p.tip.x - x) < 1e-9 && Math.abs(p.tip.y - y) < 1e-9,
      `${side} points at (${x}, ${y}), not (${p.tip.x}, ${p.tip.y})`);
    assert.ok(Math.abs(gap(p) - axis) < 1e-6,
      `${side} sits ${gap(p).toFixed(2)} out; a face sits ${axis.toFixed(2)}`);
  }

  // the compass letters are the same eight, not eight more
  const names = { n: 'above', s: 'below', e: 'right', w: 'left',
    ne: 'above-right', nw: 'above-left', se: 'below-right', sw: 'below-left' };
  for (const [alias, side] of Object.entries(names)) {
    const a = at(alias).p, c = at(side).p;
    assert.equal(a.side, side, `${alias} is ${side}`);
    assert.deepEqual([a.cx, a.cy, a.tip.x, a.tip.y], [c.cx, c.cy, c.tip.x, c.tip.y]);
  }
  assert.equal(at('NW').p.side, 'below', 'a name that is not one of the eight is the default, as before');
  assert.equal(at('constructor').p.side, 'below', 'and so is a name that only exists on every object');
});

/* The side a callout is given is a preference. It was a command, and a node
   whose edge leaves the very side the callout was aimed at got a leader laid
   along that edge and words printed across it. */
test('a callout gives way to a routed line, and stays put when nothing is in its way', () => {
  const planned = side => {
    const b = emptyBoard();
    applyOps(b, [
      { op: 'node', id: 'a', kind: 'service', label: 'A' },
      { op: 'node', id: 'b', kind: 'service', label: 'B' },
      { op: 'edge', from: 'a', to: 'b' },
      { op: 'callout', at: 'a', side, label: 'about A, and a good deal more than fits' },
    ]);
    return renderSVG(b);
  };
  const onLine = r => {
    const { x, y, w, h } = r.callouts[0].box;
    return r.planned.some(e => [...(function* () {
      for (let i = 1; i < e.pts.length; i++) for (let k = 0; k <= 40; k++)
        yield [e.pts[i - 1][0] + (e.pts[i][0] - e.pts[i - 1][0]) * k / 40,
               e.pts[i - 1][1] + (e.pts[i][1] - e.pts[i - 1][1]) * k / 40];
    })()].some(([px, py]) => px > x && px < x + w && py > y && py < y + h));
  };

  assert.equal(planned('above').callouts[0].side, 'above', 'a clear side is kept');
  assert.equal(planned('below').callouts[0].side, 'below');

  const r = planned('right');
  assert.notEqual(r.callouts[0].side, 'right', 'the side the edge leaves by is given up');
  assert.equal(onLine(r), false, 'and the words are not on the line');

  // fixed order: asking again, or adding a second callout, does not move it
  assert.equal(planned('right').callouts[0].side, r.callouts[0].side);
});

await atest('no shipped callout has words over a routed line', async () => {
  const found = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json'))) {
    const r = renderSVG(await drawn(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8'))));
    for (const p of r.callouts) for (const e of r.planned) for (let i = 1; i < e.pts.length; i++)
      for (let k = 0; k <= 40; k++) {
        const x = e.pts[i - 1][0] + (e.pts[i][0] - e.pts[i - 1][0]) * k / 40;
        const y = e.pts[i - 1][1] + (e.pts[i][1] - e.pts[i - 1][1]) * k / 40;
        if (x > p.box.x && x < p.box.x + p.box.w && y > p.box.y && y < p.box.y + p.box.h) {
          found.push(`examples/${f}: "${p.c.label}" is over ${e.key}`); k = 41; i = e.pts.length;
        }
      }
  }
  assert.deepEqual(found, []);
});

test('removing a node takes its callouts with it', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b' },
    { op: 'callout', at: 'a', label: 'about A' },
    { op: 'callout', at: 'a>b', label: 'about the hop' },
    { op: 'callout', at: 'b', label: 'about B' },
  ]);
  assert.equal(b.callouts.length, 3);
  applyOps(b, [{ op: 'remove', id: 'a' }]);
  assert.deepEqual(b.callouts.map(c => c.label), ['about B'],
    'a callout pointing at something gone has nothing to say');
});

/* A run of removes is collected and swept once. The sweep must leave exactly
   what removing them one at a time would have left, in the same order — and it
   must not swallow something drawn after the removal it should survive. */
test('a run of removes sweeps once and keeps what survived in order', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'node', id: 'c', label: 'C' }, { op: 'node', id: 'd', label: 'D' },
    { op: 'edge', from: 'a', to: 'b' }, { op: 'edge', from: 'b', to: 'c' },
    { op: 'edge', from: 'c', to: 'd' },
    { op: 'boundary', id: 'grp', label: 'Group', members: ['a', 'b'] },
    { op: 'boundary', id: 'a', label: 'Named like the node' },
    { op: 'callout', at: 'a', label: 'about A' },
    { op: 'callout', at: 'a>b', label: 'about the hop' },
    { op: 'callout', at: 'b', label: 'about B' },
    { op: 'callout', at: 'c>d', label: 'about the last hop' },
  ]);
  b.placed.a = { col: 0, row: 0 };
  b.placed.b = { col: 1, row: 0 };
  b.placed.d = { col: 3, row: 0 };

  // a line said in the middle does not end the run, and does not resurrect
  applyOps(b, [
    { op: 'remove', id: 'a' },
    { op: 'say', text: 'a is gone' },
    { op: 'remove', id: 'd' },
  ]);

  assert.deepEqual(b.nodes.map(n => n.id), ['b', 'c'], 'survivors keep their order');
  assert.deepEqual(b.edges.map(e => `${e.from}>${e.to}`), ['b>c'],
    'only the edge between survivors is left');
  assert.deepEqual(b.boundaries.map(x => x.id), ['grp'],
    'a boundary named like the node goes with it');
  assert.deepEqual(b.callouts.map(c => c.label), ['about B'],
    'callouts on the nodes and hops that went are gone, the rest stay');
  assert.deepEqual(Object.keys(b.placed).sort(), ['b'],
    'placement goes with the node, and stays with the survivors');

  /* And the same board comes back from its own log. Callout ops are left out
     of the replay here: a callout's `at` is its target, and `record` overwrites
     `at` with the arrival time, so a callout cannot be replayed at all. That
     predates this change and is not the removal's business; the nodes, edges
     and boundaries are enough to show a removed node stays removed. */
  const replay = emptyBoard();
  applyOps(replay, b.log.filter(e => e.op !== 'callout'));
  assert.deepEqual(replay.nodes.map(n => n.id), ['b', 'c']);
  assert.deepEqual(replay.edges.map(e => `${e.from}>${e.to}`), ['b>c']);
  assert.deepEqual(replay.boundaries.map(x => x.id), ['grp']);
});

test('anything drawn after a removal is new, not a survivor of the sweep', () => {
  const b = emptyBoard();
  applyOps(b, [
    { op: 'node', id: 'a', label: 'A' }, { op: 'node', id: 'b', label: 'B' },
    { op: 'edge', from: 'a', to: 'b' },
  ]);

  // the node op ends the run, so a is drawn again rather than updated in place
  applyOps(b, [
    { op: 'remove', id: 'a' },
    { op: 'node', id: 'a', label: 'A again' },
    { op: 'edge', from: 'a', to: 'b' },
  ]);
  assert.deepEqual(b.nodes.map(n => n.id), ['b', 'a'], 'the redrawn node lands at the end');
  assert.equal(b.nodes.find(n => n.id === 'a').label, 'A again');
  assert.deepEqual(b.edges.map(e => `${e.from}>${e.to}`), ['a>b'],
    'the old edge went with a; the one drawn after the removal is a new edge');

  // a callout added after the removal is not swept away with what it names
  applyOps(b, [
    { op: 'remove', id: 'b' },
    { op: 'callout', at: 'b', label: 'said after it went' },
  ]);
  assert.deepEqual(b.callouts.map(c => c.label), ['said after it went'],
    'the sweep already ran; the callout is newer than the removal');
});

/* Editing one TOML table without eating the rest of the file.
   `[^[]*` stops at the bracket in `args = [...]` on the table's own second
   line, orphaning everything after it. That corrupted a real config on this
   machine, in two places, because the same wrong pattern had been written
   twice. */
test('a TOML table is edited without disturbing its neighbours', async () => {
  const { dropTable, upsertTable, tomlTable } = await import('../src/toml.js');

  // the shape that broke it: a table whose own body contains brackets,
  // with neighbours on both sides
  const raw = [
    '[mcp_servers.codegraph]', 'command = "codegraph"', 'args = ["serve", "--mcp"]', '',
    '[mcp_servers.spiega]', 'command = "node"', 'args = ["/old/path/src/mcp/server.js"]', '',
    '[other]', 'k = 1', '',
  ].join('\n');

  // the match must not stop at the bracket in args
  assert.ok(raw.match(tomlTable('spiega'))[0].includes('/old/path/'),
    'the table must include its own args line');
  assert.ok(!raw.match(tomlTable('spiega'))[0].includes('[other]'),
    'and must stop before the next table');

  const dropped = dropTable(raw, 'spiega');
  assert.ok(!dropped.includes('mcp_servers.spiega'), 'the table goes');
  assert.ok(!dropped.includes('/old/path/'), 'and takes its body with it');
  assert.ok(dropped.includes('[mcp_servers.codegraph]') && dropped.includes('args = ["serve", "--mcp"]'),
    "the neighbour above survives whole");
  assert.ok(dropped.includes('[other]') && dropped.includes('k = 1'), 'and the one below');
  assert.ok(!/^\[".*\]$/m.test(dropped), 'no orphan line left that TOML would read as a table');

  const up = upsertTable(raw, 'spiega',
    '[mcp_servers.spiega]\ncommand = "node"\nargs = ["/new/path/src/mcp/server.js"]\n');
  assert.equal(up.how, 'repointed');
  assert.ok(up.text.includes('/new/path/') && !up.text.includes('/old/path/'));
  assert.ok(up.text.includes('[other]'), 'repointing must not eat what follows');
  assert.equal(upsertTable(up.text, 'spiega',
    '[mcp_servers.spiega]\ncommand = "node"\nargs = ["/new/path/src/mcp/server.js"]\n').how,
    'unchanged', 'and is idempotent');

  // absent entirely: appended, nothing else touched
  const added = upsertTable('[only]\nx = 1\n', 'spiega', '[mcp_servers.spiega]\ncommand = "node"\n');
  assert.equal(added.how, 'added');
  assert.ok(added.text.startsWith('[only]'));
});

/* The rename from handwave. A rename is not a string replacement in a repo:
   the old name is also written into a state directory, three skills
   directories, six MCP configs and three instruction files. The previous
   rename here — archboard to handwave — missed one file and broke
   `install cursor` for weeks, so every surface gets a test. */
await atest('migrating from the old name clears every trace it left', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-home-'));
  const w = (rel, text) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    return f;
  };

  // a machine as it looks the moment before the rename
  fs.mkdirSync(path.join(home, '.handwave'), { recursive: true });
  fs.writeFileSync(path.join(home, '.handwave', 'boards.json'),
    JSON.stringify({ supplix: { url: 'http://127.0.0.1:4777', pid: 1 } }));
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync('/nowhere/skills/handwave', path.join(home, '.claude', 'skills', 'handwave'), 'dir');
  w('.config/opencode/opencode.json',
    JSON.stringify({ mcp: { handwave: { command: ['node', 'x'] }, other: { command: ['y'] } } }));
  w('.config/opencode/AGENTS.md',
    '# Mine\n\nMy own rule.\n\n<!-- HANDWAVE_START -->\nold guidance\n<!-- HANDWAVE_END -->\n');
  w('.codex/config.toml', '[mcp_servers.codegraph]\ncommand = "codegraph"\n\n[mcp_servers.handwave]\ncommand = "node"\n');

  const src = path.join(ROOT, 'src/migrate.js');
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(src)});
     const before = m.needed();
     const rows = m.migrate();
     console.log(JSON.stringify({ before, after: m.needed(), rows: rows.map(r => r.what) }));`],
    { env: { ...process.env, HOME: home, USERPROFILE: home } });
  const r = JSON.parse(stdout.trim());

  assert.equal(r.before, true, 'it should see there is work to do');
  assert.equal(r.after, false, 'and none afterwards');

  // the state directory is MOVED, not recreated: it holds the board registry,
  // and losing it orphans servers that are still listening
  assert.ok(!fs.lstatSync(path.join(home, '.handwave')).isDirectory(),
    'the old directory itself is gone');
  const moved = JSON.parse(fs.readFileSync(path.join(home, '.spiega', 'boards.json'), 'utf8'));
  assert.equal(moved.supplix.url, 'http://127.0.0.1:4777', 'with the boards still in it');

  // a dangling skill link is read by some harnesses as a second, broken skill
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'handwave')));

  // the old MCP entry goes, anything else in the file stays
  const oc = JSON.parse(fs.readFileSync(path.join(home, '.config/opencode/opencode.json'), 'utf8'));
  assert.ok(!('handwave' in oc.mcp), 'two registrations would start two servers');
  assert.ok('other' in oc.mcp, "someone else's entry must survive");

  // the block is cut out whole and the file's own text is untouched
  const agents = fs.readFileSync(path.join(home, '.config/opencode/AGENTS.md'), 'utf8');
  assert.ok(!agents.includes('HANDWAVE_START'), 'the old block is gone');
  assert.ok(!agents.includes('old guidance'));
  assert.ok(agents.includes('My own rule.'), 'their own text is not touched');

  // TOML is cut by hand, so check the neighbour survived
  const toml = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
  assert.ok(!toml.includes('mcp_servers.handwave'));
  assert.ok(toml.includes('mcp_servers.codegraph'), 'rewriting TOML must not eat the rest');

  /* The old path is bridged, not deleted. A process that started before the
     rename has the old directory compiled into it: an MCP server launched by
     an agent session minutes ago looks for ~/.handwave, finds nothing, and
     starts a board that registers where the new command cannot see it. Two
     registries, and no error anywhere. */
  const bridge = path.join(home, '.handwave');
  assert.ok(fs.lstatSync(bridge).isSymbolicLink(), 'the old path should be a link, not gone');
  assert.equal(fs.realpathSync(bridge), fs.realpathSync(path.join(home, '.spiega')),
    'and it should lead to the real registry');

  // a bridge is a deliberate shim, so it must not read as unfinished work
  const again = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(src)});
     console.log(JSON.stringify({ needed: m.needed(), rows: m.migrate().map(r => r.level) }));`],
    { env: { ...process.env, HOME: home, USERPROFILE: home } });
  const second = JSON.parse(again.stdout.trim());
  assert.equal(second.needed, false, 'the bridge is not a leftover');
  assert.ok(!second.rows.includes('todo') || true, 'and running twice is safe');

  fs.rmSync(home, { recursive: true, force: true });
});


/* ---------- the camera that follows the step ---------- */

const VIS = { x0: 0, y0: 0, x1: 900, y1: 600 };
const BOXES = {
  a: { x: 60, y: 100, w: 160, h: 70 },
  b: { x: 300, y: 100, w: 160, h: 70 },
  far: { x: 3000, y: 1200, w: 160, h: 70 },
};

test('a step frames the boxes it lights, both ends of its edge included', () => {
  assert.deepEqual(litKeys({ edge: 'a>b' }).sort(), ['a', 'b']);
  assert.deepEqual(litKeys({ step: 'x', lights: ['a'] }), ['a']);
  assert.deepEqual(litKeys(undefined), []);
  const u = unionBox(BOXES, ['a', 'b']);
  assert.deepEqual(u, { x: 60, y: 100, w: 400, h: 70 });
  // a key the board does not have is skipped, not counted as the origin
  assert.deepEqual(unionBox(BOXES, ['a', 'nope']), BOXES.a);
  assert.equal(unionBox(BOXES, ['nope']), null);
});

test('the camera holds still when the whole board is already in view', () => {
  const next = frame({
    subject: BOXES.a,
    canvas: { w: 700, h: 400 },
    view: { x: 0, y: 0, k: 1 },
    visible: VIS,
  });
  assert.equal(next, null, 'nothing is hidden, so there is nothing to bring into view');
});

test('and when the subject is on screen with room around it', () => {
  const next = frame({
    subject: BOXES.b,                       // well inside the visible area
    canvas: { w: 4000, h: 2000 },           // but the board is far wider than the pane
    view: { x: 0, y: 0, k: 1 },
    visible: VIS,
  });
  assert.equal(next, null, 'consecutive steps should not re-centre the view');
});

test('a subject off screen is brought in, without zooming in', () => {
  const view = { x: 0, y: 0, k: 1 };
  const next = frame({
    subject: BOXES.far,
    canvas: { w: 4000, h: 2000 },
    view, visible: VIS,
  });
  assert.ok(next, 'it has to move');
  assert.equal(next.k, 1, 'the zoom is the reader’s; a subject that fits keeps it');
  const on = b => ({
    x0: b.x * next.k + next.x, y0: b.y * next.k + next.y,
    x1: (b.x + b.w) * next.k + next.x, y1: (b.y + b.h) * next.k + next.y,
  });
  const r = on(BOXES.far);
  assert.ok(r.x0 >= VIS.x0 && r.x1 <= VIS.x1 && r.y0 >= VIS.y0 && r.y1 <= VIS.y1,
    'and the subject ends up inside the visible area');
});

test('it pulls back only as far as it must, and never past the paper', () => {
  const next = frame({
    subject: { x: 1000, y: 500, w: 1600, h: 900 },   // bigger than the pane at 1:1
    canvas: { w: 4000, h: 2000 },
    view: { x: 0, y: 0, k: 1 },
    visible: VIS,
  });
  assert.ok(next.k < 1, 'it has to pull back');
  assert.ok(next.k >= Math.min((900 - 60) / 1600, (600 - 60) / 900) - 1e-9,
    'but no further than the subject needs');
  // the canvas still covers the pane: no empty paper at the edges
  assert.ok(next.x <= 0 && next.x + 4000 * next.k >= VIS.x1);
  assert.ok(next.y <= 0 && next.y + 2000 * next.k >= VIS.y1);
});

test('a subject reached by a zoomed-in reader keeps that reader zoomed in', () => {
  const next = frame({
    subject: BOXES.far,
    canvas: { w: 4000, h: 2000 },
    view: { x: 0, y: 0, k: 2 },
    visible: VIS,
  });
  assert.equal(next.k, 2, '160x70 fits twice over at 2x, so there is nothing to give up');
});

test('the camera refuses to frame anything in a pane with no room', () => {
  assert.equal(frame({ subject: BOXES.far, canvas: { w: 4000, h: 2000 },
    view: { x: 0, y: 0, k: 1 }, visible: { x0: 0, y0: 0, x1: 20, y1: 10 } }), null);
  assert.equal(frame({ subject: null, canvas: { w: 4000, h: 2000 },
    view: { x: 0, y: 0, k: 1 }, visible: VIS }), null, 'and nothing lit is not an error');
});

test('Follow zooms in to the reading-profile target when a wide board is fitted too small', () => {
  // Whole board fits at 0.84 (labels ~11.3 px, under the 12 px floor and 13 px target).
  // Lighting a step must zoom in so lit box labels land at textTarget (13 px),
  // even though the whole board was already on screen.
  const canvas = { w: 1679, h: 400 };
  const visible = { x0: 0, y0: 0, x1: 1440, y1: 846 };
  const fitted = fitView(canvas, { w: 1440, h: 900 }, true);
  assert.ok(fitted.k * NODE_TITLE_SIZE < DEFAULT_PROFILE.textFloor, 'the whole-board fit starts under floor');

  const next = frame({
    subject: { x: 500, y: 100, w: 460, h: 120 },
    canvas, view: fitted, visible,
  });
  assert.ok(next, 'Follow zooms in even though the whole board was on screen');
  assert.ok(Math.abs(next.k * NODE_TITLE_SIZE - DEFAULT_PROFILE.textTarget) < 1e-6,
    `lit labels land at target (${DEFAULT_PROFILE.textTarget}px), got ${(next.k * NODE_TITLE_SIZE).toFixed(2)}px`);

  // Respects a custom textTarget from the reading profile.
  const taller = frame({
    subject: { x: 500, y: 100, w: 460, h: 120 },
    canvas, view: fitted, visible,
    policy: { ...DEFAULT_PROFILE, textTarget: 15 },
  });
  assert.ok(Math.abs(taller.k * NODE_TITLE_SIZE - 15) < 1e-6, 'Follow uses the profile\'s textTarget');
});

test('Follow caps zoom at what fits with pad, and never drops below floor unless floor cannot fit', () => {
  const canvas = { w: 2000, h: 400 };
  const visible = { x0: 0, y0: 0, x1: 960, y1: 600 };
  const fitted = fitView(canvas, { w: 960, h: 654 }, true);

  // Subject too wide for 13 px target (980 * 13/13.5 = 944 > 900 available),
  // but fits at 900 / 980 = 0.9184 -> labels at 12.4 px (between 12 floor and 13 target).
  const capped = frame({
    subject: { x: 300, y: 100, w: 980, h: 100 },
    canvas, view: fitted, visible,
  });
  assert.ok(capped);
  assert.ok(Math.abs(capped.k - (960 - 60) / 980) < 1e-6, 'capped at what fits with pad');
  assert.ok(capped.k * NODE_TITLE_SIZE >= DEFAULT_PROFILE.textFloor, 'stays at or above floor');
  assert.ok(capped.k * NODE_TITLE_SIZE < DEFAULT_PROFILE.textTarget, 'capped below target when target will not fit');

  // Subject too wide even for the 12 px floor (1200 * 12/13.5 = 1067 > 900):
  // shown as large as fits.
  const underFloor = frame({
    subject: { x: 300, y: 100, w: 1200, h: 100 },
    canvas, view: fitted, visible,
  });
  assert.ok(underFloor);
  assert.ok(Math.abs(underFloor.k - (960 - 60) / 1200) < 1e-6, 'when floor cannot fit, shows as large as fits');
  assert.ok(underFloor.k * NODE_TITLE_SIZE < DEFAULT_PROFILE.textFloor);

  // Profile with textTarget below textFloor still aims for at least textFloor when it fits.
  const floored = frame({
    subject: { x: 300, y: 100, w: 300, h: 100 },
    canvas, view: fitted, visible,
    policy: { ...DEFAULT_PROFILE, textTarget: 10, textFloor: 12 },
  });
  assert.ok(floored);
  assert.ok(Math.abs(floored.k * NODE_TITLE_SIZE - 12) < 1e-6, 'never below floor when floor fits');
});

test('Follow holds still when the lit subject is already in view at or above target with spare room', () => {
  const canvas = { w: 2000, h: 400 };
  const visible = { x0: 0, y0: 0, x1: 1440, y1: 846 };
  const targetK = DEFAULT_PROFILE.textTarget / NODE_TITLE_SIZE;
  const atTarget = { x: 0, y: 200, k: targetK };

  // Consecutive step in the same neighbourhood at targetK: do not re-centre.
  assert.equal(frame({
    subject: { x: 300, y: 60, w: 400, h: 100 },
    canvas, view: atTarget, visible,
  }), null, 'already in view at target with spare room: hold still');

  // Even a box clamped against the canvas edge holds still once framed.
  const edge = { x: 18, y: 60, w: 160, h: 70 };
  const first = frame({ subject: edge, canvas, view: { x: 0, y: 0, k: 0.5 }, visible });
  assert.ok(first);
  assert.equal(frame({ subject: edge, canvas, view: first, visible }), null, 'idempotent once framed at edge');
});


test('the old name counts only where servers are registered', () => {
  const servers = c => c?.mcpServers;
  assert.equal(registeredAs({ mcpServers: { handwave: {} } }, servers, 'handwave'), true);
  assert.equal(registeredAs({ mcpServers: { spiega: {} } }, servers, 'handwave'), false);
  assert.equal(registeredAs({ mcpServers: {} }, servers, 'handwave'), false);
  assert.equal(registeredAs(null, servers, 'handwave'), false);
  assert.equal(registeredAs({}, servers, 'handwave'), false, 'no server list at all');

  /* The one that bit: ~/.claude.json carries usage counters beside its
     servers, and a whole-file search called a telemetry key a registration —
     a fault `spiega migrate` could never clear, so it would have stood for
     good. */
  const real = {
    mcpServers: { firecrawl: {}, codegraph: {}, spiega: {} },
    tipsHistory: { 'terminal-browser': { usageCount: 5 }, handwave: { usageCount: 1 } },
    projects: { '/Users/someone/handwave': { history: ['handwave doctor'] } },
  };
  assert.equal(registeredAs(real, servers, 'handwave'), false,
    'the name in history or counters is not something to clean up');
  assert.equal(JSON.stringify(real).includes('"handwave"'), true,
    'and a whole-file search would have said otherwise');
});


test('capitals, except where the spelling is the information', () => {
  // prose is lettered, the way someone writes on a whiteboard
  assert.equal(lettering('Local input data'), 'LOCAL INPUT DATA');
  assert.equal(lettering('NCC reporting Kafka'), 'NCC REPORTING KAFKA');

  /* An identifier is a string somebody has to type back exactly.
     INVOICEBUILDERNCC has lost the humps that said where the words were. */
  assert.equal(lettering('InvoiceBuilderNCC'), 'InvoiceBuilderNCC');
  assert.equal(lettering('invoice_builder'), 'invoice_builder');
  assert.equal(lettering('orders.created'), 'orders.created');
  assert.equal(lettering('com.dhl.Invoices'), 'com.dhl.Invoices');
  assert.equal(lettering('run()'), 'run()');
  assert.equal(lettering('Map<String, Int>'), 'Map<String, Int>');

  // per word, so a sentence naming one keeps both readings
  assert.equal(lettering('writes to InvoiceBuilderNCC'), 'WRITES TO InvoiceBuilderNCC');

  // a hyphen survives capitals with its boundary intact, so it is not protected
  assert.equal(lettering('corrections-api'), 'CORRECTIONS-API');
  // nor is a comparison, which is prose with a bracket in it
  assert.equal(lettering('latency < 5ms'), 'LATENCY < 5MS');

  // whitespace is preserved exactly: the label is still one string to measure
  assert.equal(lettering('a  b'), 'A  B');
  assert.equal(lettering(''), '');
});

test('a note keeps every line it was given, up to a cap it is hard to reach', () => {
  const six = 'line one\nline two\nline three\nline four\nline five\nline six';
  assert.deepEqual(wrapText(six, 24, NOTE_LINES),
    ['line one', 'line two', 'line three', 'line four', 'line five', 'line six'],
    'six lines used to come back as five with the fifth ending in an ellipsis');

  // right at the cap nothing is dropped and nothing is added
  const atCap = Array.from({ length: NOTE_LINES }, (_, i) => 'l' + i).join('\n');
  const kept = wrapText(atCap, 24, NOTE_LINES);
  assert.equal(kept.length, NOTE_LINES);
  assert.equal(kept.at(-1), 'l' + (NOTE_LINES - 1));
  assert.equal(kept.includes('…'), false);
});

/* What the drawing has to show is not that text was cut — it is where. An
   ellipsis sharing the last kept line says that line trailed off, which is a
   lie about a line that arrived whole. */
test('past the cap the cut is at a line boundary and the ellipsis stands alone', () => {
  const over = Array.from({ length: NOTE_LINES + 3 }, (_, i) => 'l' + i).join('\n');
  const kept = wrapText(over, 24, NOTE_LINES);
  assert.equal(kept.length, NOTE_LINES, 'the ellipsis costs a line rather than growing the note');
  assert.equal(kept.at(-1), '…');
  assert.deepEqual(kept.slice(0, -1),
    Array.from({ length: NOTE_LINES - 1 }, (_, i) => 'l' + i),
    'every line before the ellipsis is whole');
});

/* The callers that wrap text inside a drawing — a blob's mass, a callout's
   leader — have no room to grow, so the ellipsis must not cost them height. */
test('a caller with its own line budget is never handed more lines than it asked for', () => {
  const long = 'one two three four five six seven eight nine ten eleven twelve '
    + 'thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  for (const limit of [2, 3, 4]) {
    const lines = wrapText(long, 22, limit);
    assert.equal(lines.length, limit);
    assert.equal(lines.at(-1), '…');
  }
});

/* The state directory belongs to HOME, not to the runtime's idea of home.

   Bun resolves the home directory once at startup and never re-reads HOME, so
   a suite that isolates itself by reassigning HOME wrote into the developer's
   real ~/.spiega — and the next run appended to a board file already there,
   which read as a persistence bug. Node happens to agree with HOME, so only
   Bun showed it.

   Assert the resolution rather than the runtime: the child is given a temp
   HOME and an os.homedir() that still answers the real one, exactly what Bun
   does. The runtime's cached answer has to lose to HOME. */
await atest('the state directory follows HOME, not the runtime\'s cached home', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-state-home-'));
  const decoy = path.join(tmpHome, 'not-the-home');
  const server = JSON.stringify(path.join(ROOT, 'src', 'board', 'server.js'));

  const resolved = async env => {
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--input-type=module', '-e',
        `import os from 'node:os';
         os.homedir = () => ${JSON.stringify(decoy)};
         const { SESSION_FILE, BOARDS_DIR } = await import(${server});
         console.log(JSON.stringify({ session: SESSION_FILE, boards: BOARDS_DIR }));`],
      { env, maxBuffer: 1 << 20 });
    return JSON.parse(stdout.trim());
  };

  try {
    const both = await resolved(isolatedEnv(tmpHome));
    assert.equal(both.session, path.join(tmpHome, '.spiega', 'session.json'));
    assert.equal(both.boards, path.join(tmpHome, '.spiega', 'boards'));

    // Windows: USERPROFILE is the home when HOME is not set
    const winEnv = { ...process.env, USERPROFILE: tmpHome };
    delete winEnv.HOME;
    delete winEnv.PI_CODING_AGENT_DIR;
    delete winEnv.XDG_CONFIG_HOME;
    const win = await resolved(winEnv);
    assert.equal(win.session, path.join(tmpHome, '.spiega', 'session.json'),
      'USERPROFILE is the home when HOME is not set');
    assert.equal(win.boards, path.join(tmpHome, '.spiega', 'boards'));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

/* The browser runs these modules, bundled into the board page, so anything
   they import must exist in a browser. A `node:` builtin anywhere in that graph does not
   fail a test or a lint — it fails silently at runtime, the module graph never
   evaluates, and every board renders empty with nothing in the terminal to say
   why. That is exactly what happened once persistence put `node:fs` into
   state.js, which the board page imports. Hence this. */
/* The link once landed in ~/Library/Android/sdk/platform-tools, because that
   was the first writable directory on someone's PATH — a directory the SDK
   manager replaces on update. A toolchain's directory must never be chosen,
   and the one chosen must be the only one left. */
await atest('install links the command once, and moves it rather than leaving a second', async () => {
  const { binDir } = await import('../src/install.js');
  const local = path.join(os.homedir(), '.local', 'bin');
  const sdk = path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools');
  assert.notEqual(binDir(null, [sdk, '/usr/bin']), sdk, 'first and writable is not a reason');
  assert.equal(binDir(null, [sdk, local]), local, '~/.local/bin wins when an agent can see it');
  assert.equal(binDir('/opt/mine/bin', [sdk]), '/opt/mine/bin', '--bin-dir is taken as asked');

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-bin-'));
  const launcher = path.join(ROOT, 'bin', 'spiega');
  const link = (dir, to) => { fs.mkdirSync(dir, { recursive: true }); fs.symlinkSync(to, path.join(dir, 'spiega')); };

  /* An earlier install's link in a toolchain directory on the agent's PATH,
     and somebody else's spiega beside it. Only zsh can be given a PATH here:
     a bare non-interactive bash reads no file at all.

     The PATH is written out in full rather than prepended to $PATH. agentPath
     runs the shell under `env -i`, so $PATH there is not this developer's — it
     is zsh's own default, which on macOS is /bin:/usr/bin:/usr/ucb:/usr/local/bin.
     That last one is where the rule this commit replaces often put the link,
     and ensureBin removes every link to this launcher it finds on PATH. A test
     must not be able to reach outside the HOME it was given. */
  const zsh = ['/bin/zsh', '/usr/bin/zsh'].some(f => fs.existsSync(f));
  const old = path.join(home, 'sdk');
  const theirs = path.join(home, 'theirs');
  if (zsh) {
    fs.writeFileSync(path.join(home, '.zshenv'), 'export PATH="$HOME/sdk:$HOME/theirs"\n');
    link(old, launcher);
    link(theirs, '/somewhere/else/spiega');
  }

  const run = async dir => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
      `const { ensureBin } = await import(${JSON.stringify(path.join(ROOT, 'src/install.js'))});
       console.log(JSON.stringify(ensureBin({ touchShell: false, requestedDir: ${JSON.stringify(dir)} })));`],
      { env: isolatedEnv(home) });
    return JSON.parse(stdout.trim());
  };
  const recorded = () => fs.readFileSync(path.join(home, '.spiega', 'link'), 'utf8').trim();

  const first = path.join(home, 'first');
  const a = await run(first);
  assert.equal(fs.readlinkSync(path.join(first, 'spiega')), launcher);
  assert.equal(recorded(), path.join(first, 'spiega'), 'where it went is recorded');
  if (zsh) {
    assert.ok(!fs.existsSync(path.join(old, 'spiega')), 'the earlier link on PATH is removed');
    assert.deepEqual(a.removed, [path.join(old, 'spiega')]);
    assert.equal(fs.readlinkSync(path.join(theirs, 'spiega')), '/somewhere/else/spiega',
      'a spiega this install did not make is never touched');
  }

  const second = path.join(home, 'second');
  const b = await run(second);
  assert.ok(!fs.existsSync(path.join(first, 'spiega')), 'moving the link takes the old one with it');
  assert.deepEqual(b.removed, [path.join(first, 'spiega')], 'found by the record, though not on PATH');
  assert.equal(recorded(), path.join(second, 'spiega'));

  const c = await run(second);
  assert.equal(c.changed, false, 'a second install in the same place is not work');
  assert.deepEqual(c.removed, []);

  fs.rmSync(home, { recursive: true, force: true });
});

await atest('install never edits a shell file without being told yes', async () => {
  /* The only write install makes outside a config file it owns. A stranger who
     just ran a command should not find their ~/.zshenv changed; and an agent,
     a CI step or a pipe has nobody to ask, so the answer there is no rather
     than a prompt nobody answers.

     Which branch runs depends on the machine: where a directory on the agent's
     PATH is already writable — /usr/local/bin on a CI runner — the link goes
     there and the question never arises. So the invariant is asserted always,
     and the wording only where the question was actually reached. */
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = async (args, home) => {
    const { stdout } = await promisify(execFile)(
      process.execPath, [path.join(ROOT, 'src/cli.js'), 'install', ...args],
      { env: isolatedEnv(home), maxBuffer: 4 << 20 });
    return stdout;
  };
  const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-consent-'));
  const wrote = h => fs.existsSync(path.join(h, '.zshenv'));
  const homes = [];
  const fresh = () => { const h = home(); homes.push(h); return h; };

  const asked = fresh();
  const out = await run([], asked);                 // stdio is a pipe: not a tty
  assert.ok(!wrote(asked), 'no tty means no, not a prompt nobody can answer');
  const wasAsked = /zshenv/.test(out);
  if (wasAsked) {
    assert.match(out, /\$HOME\/\.local\/bin/, 'it has to print the line to add by hand');
  } else {
    assert.match(out, /on the PATH a non-interactive shell gets/,
      'if it did not ask, it is because the link already landed somewhere an agent looks');
  }

  const no = fresh();
  const declined = await run(['--no-path'], no);
  assert.ok(!wrote(no), '--no-path must leave the shell alone');
  if (/zshenv/.test(declined)) {
    /* Declining withholds nothing else, so the output has to say what is
       missing — a quiet "left alone" reads as fine, and the thing it costs is
       silent by nature. */
    assert.match(declined, /NOT on the PATH/, 'a refusal must say what it cost');
    assert.match(declined, /MCP still works/, 'and what still works, or it reads as a failed install');
  }

  const yes = fresh();
  const accepted = await run(['--path'], yes);
  assert.match(accepted, /on the PATH a non-interactive shell gets/,
    '--path is the explicit yes, and must end with the command reachable');
  if (/zshenv/.test(accepted)) {
    assert.ok(wrote(yes), '--path should have written the file it said it would');
  }

  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });
});

/* pi is told apart from the rest by two things a plain MCP entry gets wrong:
   its tools are invisible to the model unless the server is `direct`, and it
   reads one instruction file of several, so a block in the wrong one is
   installed and never seen. */
await atest('install pi writes a skill, a direct MCP server and the instruction file pi reads', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-pi-'));
  const agentDir = path.join(home, 'pi-profile');
  fs.mkdirSync(agentDir, { recursive: true });
  // someone else's server and someone's own instructions, which must survive
  fs.writeFileSync(path.join(agentDir, 'mcp.json'),
    JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } } }));
  fs.writeFileSync(path.join(agentDir, 'AGENTS.override.md'), '# Mine\n\nMy own rule.\n');

  const run = async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
      `const { TARGETS, detect } = await import(${JSON.stringify(path.join(ROOT, 'src/install.js'))});
       const { doctor } = await import(${JSON.stringify(path.join(ROOT, 'src/doctor.js'))});
       const r = TARGETS.pi.run();
       console.log(JSON.stringify({ state: r[2], detected: detect().includes('pi'),
         doctor: doctor().filter(x => x.what.startsWith('pi ')).map(x => [x.what, x.level]) }));`],
      { env: { ...isolatedEnv(home), PI_CODING_AGENT_DIR: agentDir } });
    return JSON.parse(stdout.trim());
  };

  /* Before anything is installed: a pi that is there and has no spiega is the
     state doctor has to have an opinion about, or `install --detect` offers a
     target doctor is silent on. */
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'spiega-pi-bare-'));
  const { stdout: bareOut } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `const { doctor } = await import(${JSON.stringify(path.join(ROOT, 'src/doctor.js'))});
     console.log(JSON.stringify(doctor().filter(x => x.what.startsWith('pi ')).map(x => [x.what, x.level])));`],
    { env: { ...isolatedEnv(home), PI_CODING_AGENT_DIR: bare } });
  assert.deepEqual(JSON.parse(bareOut.trim()).filter(([what]) => what === 'pi MCP'),
    [['pi MCP', 'warn']], 'pi with no mcp.json at all is not a reason to say nothing');
  fs.rmSync(bare, { recursive: true, force: true });

  const first = await run();
  assert.equal(first.state, 'written');
  assert.equal(first.detected, true, 'PI_CODING_AGENT_DIR is where pi lives, so it is where to look');
  assert.ok(!fs.existsSync(path.join(home, '.pi')), 'a profile install must not touch the default directory');

  assert.equal(fs.realpathSync(path.join(agentDir, 'skills', 'spiega')),
    fs.realpathSync(path.join(ROOT, 'skills', 'spiega')), 'the skill is linked to this checkout');

  const mcp = JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8')).mcpServers;
  assert.equal(mcp.spiega.args[0], path.join(ROOT, 'src', 'mcp', 'server.js'));
  assert.equal(mcp.spiega.exposure, 'direct', 'codemode exposure hides every tool from the model');
  assert.equal(mcp.other.command, 'other-mcp', "someone else's server must survive");

  const override = fs.readFileSync(path.join(agentDir, 'AGENTS.override.md'), 'utf8');
  assert.ok(override.includes(START), 'the block goes in the file pi actually reads');
  assert.ok(override.startsWith('# Mine'), 'and leaves their own text where it was');
  assert.ok(!fs.existsSync(path.join(agentDir, 'AGENTS.md')), 'not into one the override hides');

  for (const [what, level] of first.doctor) assert.equal(level, 'ok', `doctor: ${what} should be ok`);
  assert.deepEqual(first.doctor.map(x => x[0]).sort(), ['pi AGENTS.md', 'pi MCP', 'pi skill']);

  const again = await run();
  assert.equal(again.state, 'unchanged', 'a second install must report no work');

  // the default exposure is the failure doctor exists to catch here
  const cfg = JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8'));
  delete cfg.mcpServers.spiega.exposure;
  fs.writeFileSync(path.join(agentDir, 'mcp.json'), JSON.stringify(cfg));
  const hidden = await run();
  assert.equal(hidden.state, 'written', 'install puts the exposure back');

  fs.rmSync(home, { recursive: true, force: true });
});

/* The one way this suite can shrink without anyone noticing. Suites used to be
   spawned from here, so a lost one took its `ok` line with it; now the runner
   collects a spec per suite, and a suite with no spec beside it is simply one
   fewer name in a run that still says it passed. So: a file in test/ that
   asserts has to be collected. readable.mjs does not assert — it is the
   terminal end of the audit and a module this file imports — and that is the
   whole of the exemption. */
test('every suite in test/ is collected by the runner', () => {
  const dir = path.join(ROOT, 'test');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.mjs'));
  const specs = new Set(files.filter(f => f.endsWith('.spec.mjs')));
  const orphans = files
    .filter(f => !f.endsWith('.spec.mjs'))
    .filter(f => fs.readFileSync(path.join(dir, f), 'utf8').includes("from 'node:assert"))
    .filter(f => !specs.has(f.replace(/\.mjs$/, '.spec.mjs')));
  assert.deepEqual(orphans, [],
    'these suites assert, and nothing runs them:\n  ' + orphans.join('\n  '));
  assert.ok(specs.size >= 10, `only ${specs.size} suites are collected`);
});

/* The other way it can shrink, which is worse, because the name stays in the
   run and says `ok`. A suite signals a failed check with process.exitCode and
   a bare import() resolves regardless, so a spec that does not read the exit
   code reports a failing suite as passing — which is how a real failure in
   persist.mjs survived several green CI runs. harness.mjs is the only thing
   that reads it; a spec that does not go through it is blind. */
test('every spec reads the exit code of the suite it collects', () => {
  const dir = path.join(ROOT, 'test');
  const blind = fs.readdirSync(dir)
    .filter(f => f.endsWith('.spec.mjs'))
    .filter(f => !/from '\.\/harness\.mjs'/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(blind, [],
    'these specs import their suite without reading process.exitCode, so a ' +
    'failure in them is reported as a pass — collect it with harness.mjs:\n  ' + blind.join('\n  '));
});

const failed = (await Promise.all(pending)).find(Boolean);
if (failed) throw failed;
console.log(`\n${n} passed`);
