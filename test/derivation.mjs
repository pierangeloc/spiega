/* Blackboard derivation layout (#224): top to bottom, aligned on the relation
   sign, step labels in a left gutter, wrapped before shrinking below the floor. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { emptyBoard, applyOps } from '../src/board/state.js';
import { settleOp } from '../src/board/settle.js';
import { specToOps } from '../src/spec.js';
import { renderSVG } from '../src/render/render.js';
import { measureMath, FORMULA_SIZE } from '../src/render/math.js';
import { audit } from '../src/render/audit.js';
import { DEFAULT_PROFILE, fitScale } from '../src/render/reading.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loadBoard = rel => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  const board = emptyBoard();
  const { errors } = applyOps(board, specToOps(spec));
  assert.deepEqual(errors, []);
  return { spec, board };
};

let n = 0;
const test = (name, fn) => {
  try {
    fn();
    n++;
    console.log('  ok  ' + name);
  } catch (e) {
    process.exitCode = 1;
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').join('\n        '));
  }
};

test('measureMath reports relX for relation operators and null without one', () => {
  const eq = measureMath('E_0 = m c^2', FORMULA_SIZE);
  const approx = measureMath('K \\approx \\frac{1}{2} m v^2', FORMULA_SIZE);
  const implies = measureMath('v \\ll c \\Rightarrow K \\approx \\frac{1}{2} m v^2', FORMULA_SIZE);
  const wideLhs = measureMath('E_{\\text{total}} = K + m c^2', FORMULA_SIZE);
  const none = measureMath('\\frac{1}{2} m v^2', FORMULA_SIZE);

  assert.ok(eq.relX !== null && eq.relX > 0 && eq.relX < eq.w, 'equal sign sits inside the box');
  assert.ok(approx.relX !== null && approx.relX > 0 && approx.relX < approx.w, 'approx sign sits inside the box');
  assert.ok(implies.relX !== null && implies.relX > 0 && implies.relX < implies.w, 'implies sign sits inside the box');
  assert.ok(wideLhs.relX > eq.relX, 'wider LHS moves relX further right');
  assert.equal(none.relX, null, 'formula with no top-level relation returns null');
});

test('a 6-step derivation lays out top to bottom, aligned on =, with step pills in the left gutter', () => {
  const { spec, board } = loadBoard('test/boards/issue-224-derivation.json');
  const r = renderSVG(board, { margin: 16 });
  const ids = spec.nodes.map(node => node.id);

  // All 6 formulas stack top to bottom in column 0.
  for (let i = 0; i < ids.length; i++) {
    const b = r.boxes[ids[i]];
    assert.equal(b.col, 0, `${ids[i]} is in column 0`);
    assert.equal(b.row, i, `${ids[i]} is in row ${i}`);
    if (i > 0) assert.ok(b.y > r.boxes[ids[i - 1]].y, `${ids[i]} sits below ${ids[i - 1]}`);
  }

  // Every formula's relation sign lands on the exact same x coordinate.
  const relXs = spec.nodes.map(node => {
    const b = r.boxes[node.id];
    const m = measureMath(node.label, FORMULA_SIZE);
    return b.x + (b.w - m.w) / 2 + m.relX;
  });
  for (let i = 1; i < relXs.length; i++) {
    assert.ok(Math.abs(relXs[i] - relXs[0]) <= 1,
      `relation sign of ${ids[i]} (${relXs[i].toFixed(1)}) aligns with ${ids[0]} (${relXs[0].toFixed(1)})`);
  }

  // Every downward arrow drops straight down the relation spine.
  for (const route of r.planned) {
    assert.equal(route.pts.length, 2, `${route.key} is a straight vertical arrow`);
    assert.ok(Math.abs(route.pts[0][0] - route.pts[1][0]) < 1, `${route.key} is vertical`);
    assert.ok(route.pts[1][1] > route.pts[0][1], `${route.key} points downward`);
  }

  // Step labels sit right-aligned in the left gutter, strictly left of all formula boxes.
  const minFormulaX = Math.min(...ids.map(id => r.boxes[id].x));
  const gutterTags = [...r.tags.values()];
  assert.equal(gutterTags.length, 5, 'all 5 step pills are placed');
  const rightEdges = gutterTags.map(t => t.at[0] + t.w / 2);
  for (const right of rightEdges) {
    assert.ok(right < minFormulaX - 10, `gutter tag right edge ${right} clears formula left ${minFormulaX}`);
    assert.ok(Math.abs(right - rightEdges[0]) <= 1, 'gutter tags are right-aligned');
  }

  // At 1440×900 with no manual zoom, formulas land >= 22 px and audit is clean.
  const scale = fitScale({ w: r.width, h: r.height }, { w: DEFAULT_PROFILE.viewW, h: DEFAULT_PROFILE.viewH }, true, DEFAULT_PROFILE);
  assert.ok(scale !== null && FORMULA_SIZE * scale >= 22,
    `formulas render at ${(FORMULA_SIZE * (scale || 0)).toFixed(1)} px (target >= 22 px)`);
  const report = audit(spec, r, DEFAULT_PROFILE);
  assert.deepEqual(report.over, []);
  assert.deepEqual(report.astray, []);
  assert.deepEqual(report.buried, []);
  assert.deepEqual(report.grazed, []);
  assert.equal(report.small, null);
});

test('a 10-step derivation wraps into a second column and keeps every formula >= 22 px at 1440×900', () => {
  const { spec, board } = loadBoard('test/boards/issue-224-long-derivation.json');
  const r = renderSVG(board, { margin: 16 });
  const cols = new Set(spec.nodes.map(node => r.boxes[node.id].col));
  assert.ok(cols.has(0) && cols.has(1), 'long chain wraps into column 1 rather than shrinking');

  // Within each column, relation signs align.
  for (const col of cols) {
    const members = spec.nodes.filter(node => r.boxes[node.id].col === col);
    const relXs = members.map(node => {
      const b = r.boxes[node.id];
      const m = measureMath(node.label, FORMULA_SIZE);
      return b.x + (b.w - m.w) / 2 + m.relX;
    });
    for (let i = 1; i < relXs.length; i++) {
      assert.ok(Math.abs(relXs[i] - relXs[0]) <= 1, `col ${col} relation signs align`);
    }
  }

  const scale = fitScale({ w: r.width, h: r.height }, { w: DEFAULT_PROFILE.viewW, h: DEFAULT_PROFILE.viewH }, true, DEFAULT_PROFILE);
  assert.ok(scale !== null && FORMULA_SIZE * scale >= 22,
    `wrapped derivation formulas render at ${(FORMULA_SIZE * (scale || 0)).toFixed(1)} px (target >= 22 px)`);
  const report = audit(spec, r, DEFAULT_PROFILE);
  assert.deepEqual(report.over, []);
  assert.deepEqual(report.astray, []);
  assert.deepEqual(report.buried, []);
  assert.deepEqual(report.grazed, []);
  assert.equal(report.small, null);
});

test('settleOp preserves vertical blackboard layout on a derivation board', () => {
  const { spec, board } = loadBoard('test/boards/issue-224-derivation.json');
  const op = settleOp(board);
  for (let i = 0; i < spec.nodes.length; i++) {
    const id = spec.nodes[i].id;
    assert.equal(op.positions[id].col, 0, `settled ${id} stays in column 0`);
    assert.equal(op.positions[id].row, i, `settled ${id} stays in row ${i}`);
  }
});

console.log(`  ${n} derivation checks passed`);
