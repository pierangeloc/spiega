/* ============================================================
   spiega edges — the lines between things, and what rides on them.

   Routing runs in the gutters between columns, never across them. A node that
   fans out to four others sends four lines out of four distinct points on its
   right edge, which then drop through the gutter to their targets. That is both
   what a person draws and the only arrangement where the lines do not pile up
   on one exit point and bury each other's labels.
   ============================================================ */

import { INK, MUTED, ACCENT, PANEL, PAPER, EDGE_DIM } from './theme.js';
import { roughLine, roughPoly, roughRect, roughEllipse, stroke, fill, text, arrowHead, hashSeed, lettering, tagLines, pillSize, PILL_SPACING } from './ink.js';
import type { Pt } from './ink.js';
import type { Edge } from '@spiega/core';
import { backEdges, KNEE, EDGE_GAP } from './layout.js';
import { CLEARANCE, buriedArrows, crossings, grazingArrows } from './audit.js';

const GAP = EDGE_GAP;      // breathing room between a box edge and its line
const FAN = 0.52;          // how much of a side's length the fan may spread over
const TICK_DOT = 2.6;      // the dot a stacked hop's tick lands in (#213)

/* The four sides a line leaves from or arrives at. */
type Side = 'left' | 'right' | 'top' | 'bottom';

/* A box, as layout hands it over. The optional fields are what a convex glyph
   adds when its ink is not the box: `inkAt` and `inkSpan` say how far inside a
   side the outline sits, and `labelBelow` is the strip a queue's words add
   beneath it. */
type Box = {
  x: number, y: number, w: number, h: number,
  labelBelow?: number, col?: number, row?: number,
  alignX?: number,
  gutterLeft?: number,
  inkAt?: (side: string, along: number) => { inset: number, slide: number },
  inkSpan?: (side: string) => { lo: number, hi: number } | null,
};

/* One routed edge: the spec it came from, the two boxes it leaves and arrives
   at, the sides it uses on each, and the route planEdges filled in. `ta` and
   `tb` are where along those sides the line attaches, `pts` the polyline it
   actually draws, and `lane` the knee offset spreadKnees gave it. */
type Route = {
  e: Edge,
  a: Box, b: Box,
  sa: Side, sb: Side,
  key: string,
  back: boolean,
  floor: number,
  via?: Box[],
  gutterA: number, gutterB: number,
  ta: number, tb: number,
  pts: Pt[],
  lane?: number,
};

export const center = (b: Box): Pt => [b.x + b.w / 2, b.y + b.h / 2];
export const edgeKey = (e: { from: string, to: string }): string => `${e.from}>${e.to}`;

/* Which side of its box does this edge leave from / arrive at? */
function sides(a: Box, b: Box): [Side, Side] {
  const ca = center(a), cb = center(b);
  const colA = a.col ?? 0, colB = b.col ?? 0;
  if (colB > colA) return ['right', 'left'];
  if (colB < colA) return ['left', 'right'];
  return cb[1] >= ca[1] ? ['bottom', 'top'] : ['top', 'bottom'];
}

/* A queue keeps its name in a strip under the glyph rather than inside it, so
   the bottom of the box is not the bottom of the node. A line that left at
   box.y + box.h ran down through its own label: the closing edge of a cycle
   left the DLQ and struck its name through, which read as `D|Q`. Every other
   side clears the drawing by GAP, and this one has to clear the words too. */
const bottomOf = (box: Box): number => box.y + box.h + (box.labelBelow || 0);

/* A point on one side of a box, `t` from -1 (top/left) to 1 (bottom/right).

   The line stops GAP short of the ink, not of the box. A rectangle's ink is
   the box, so it answers nothing and a board without a convex glyph does not
   move. A convex outline curves away from its box everywhere but the points
   where it touches, and the glyph says how far, at this station along the
   side. `along` is the fraction of the half-extent from the centre — the same
   spread the fan uses — so the glyph does not have to know FAN. The inset is
   added toward the glyph: the other sign pushes an arrow that already stops
   short even further into the background.

   A station whose ray misses the ink entirely — a particle's circle lives in
   the top of its box, so the lower half of a fan points at nothing — slides
   along the side to the nearest ink. Staying put would leave that arrow at
   the box while its neighbour lands on the circle. A fan that would then
   collapse onto one point is spread back across the ink, as a fan: each
   station solved on its own picks the same nearest point of a small disc,
   and two arrows become one. */
function sidePoint(box: Box, side: Side, t = 0): Pt {
  const [cx, cy] = center(box);
  const hx = box.w / 2, hy = box.h / 2;
  const along = FAN * t;
  const span = side === 'left' || side === 'right' ? box.w : box.h;
  const adj = box.inkAt ? box.inkAt(side, along) : null;
  const inset = Math.max(0, Math.min(span, adj?.inset || 0));
  const slide = adj?.slide || 0;
  const ax = box.alignX != null && t === 0 ? box.alignX : cx + hx * along + slide;
  switch (side) {
    case 'right': return [box.x + box.w + GAP - inset, cy + hy * along + slide];
    case 'left':  return [box.x - GAP + inset,         cy + hy * along + slide];
    case 'top':   return [ax, box.y - GAP + inset];
    default:      return [ax, bottomOf(box) + GAP - inset];
  }
}

/* Two arrowheads closer than this read as one. The head is 11px, and its
   wings stand a few pixels off the shaft; 16 leaves daylight between them. */
const HEAD_SEP = 16;

/* When a fan has collapsed onto one point of the ink, lay it back out across
   the ink's extent on this side, in the order it already has. `t` is rewritten
   so sidePoint's station lands there; the ray then hits, and the inset is the
   ordinary one. A span too short for the separation gets the whole of it. */
function spreadFan(list: { r: Route, end: 'a' | 'b' }[], side: Side): void {
  if (list.length < 2) return;
  const box = list[0].r[list[0].end];
  if (!box.inkSpan) return;
  const horiz = side === 'left' || side === 'right';
  const axis = horiz ? 1 : 0;
  const placed = list.map(item => {
    const t = item.r[item.end === 'a' ? 'ta' : 'tb'];
    return sidePoint(box, side, t)[axis];
  }).sort((a, b) => a - b);
  let collapsed = false;
  for (let i = 1; i < placed.length; i++) if (placed[i] - placed[i - 1] < HEAD_SEP) collapsed = true;
  if (!collapsed) return;
  const span = box.inkSpan(side);
  if (!span || span.hi - span.lo < 8) return;
  /* Off the tangent: a station at the extreme of a disc meets the outline at
     a point, and the arrow sticks out past the glyph. */
  const pad = Math.min(4, (span.hi - span.lo) * 0.12);
  const lo = span.lo + pad, hi = span.hi - pad;
  if (hi - lo < 4) return;
  const mid = horiz ? box.y + box.h / 2 : box.x + box.w / 2;
  const half = horiz ? box.h / 2 : box.w / 2;
  const n = list.length;
  list.forEach((item, i) => {
    const at = lo + (hi - lo) * (i / (n - 1));
    item.r[item.end === 'a' ? 'ta' : 'tb'] = (at - mid) / (half * FAN);
  });
}

/* Spread the edges that share a side evenly across it, ordered so that lines
   never cross each other on the way out. */
export function planEdges(edges: Edge[], boxes: Record<string, Box>, lanes: Record<string, Box[]> = {}): Route[] {
  const groups: Record<string, { r: Route, end: 'a' | 'b' }[]> = {};
  /* An edge that closes a loop leaves the row and comes back underneath it,
     because that is what a loop looks like. Routed like any other edge it
     would run right-to-left straight through every box between its ends. */
  const back = backEdges(Object.keys(boxes).map(id => ({ id })), edges);
  const floor = Math.max(0, ...Object.values(boxes).map(bottomOf)) + 46;

  const rec = edges.map((e): Route | null => {
    const a = boxes[e.from], b = boxes[e.to];
    if (!a || !b) return null;
    const isBack = back.has(`${e.from}>${e.to}`);
    /* A back edge leaves its source from the bottom and rises into its target
       from the bottom, because a feedback loop runs along the floor. But the
       two vertical legs are not checked against the boxes in their column: if
       another box sits below the source or the target in the same column, the
       straight drop runs through it and the line reads as an edge between the
       wrong two boxes. Such a leg leaves the column instead — out of the
       source's right side, or into the target's left — and travels down the
       gutter beside the column, where there is nothing to cross. */
    const [sa, sb]: [Side, Side] = isBack
      ? [blockedBelow(a, boxes) ? 'right' : 'bottom', blockedBelow(b, boxes) ? 'left' : 'bottom']
      : sides(a, b);
    const r: Route = { e, a, b, sa, sb, key: edgeKey(e), back: isBack, floor, via: lanes[edgeKey(e)],
      gutterA: colEdge(a, boxes, 'right'), gutterB: colEdge(b, boxes, 'left'), ta: 0, tb: 0, pts: [] };
    (groups[`${e.from}|${sa}`] ||= []).push({ r, end: 'a' });
    (groups[`${e.to}|${sb}`]   ||= []).push({ r, end: 'b' });
    return r;
  }).filter((r): r is Route => r !== null);

  for (const [k, list] of Object.entries(groups)) {
    const side = k.split('|')[1] as Side;
    const axis = side === 'left' || side === 'right' ? 1 : 0;   // spread along y for vertical sides
    list.sort((p, q) => {
      const op = center(p.end === 'a' ? p.r.b : p.r.a)[axis];
      const oq = center(q.end === 'a' ? q.r.b : q.r.a)[axis];
      return op - oq;
    });
    const n = list.length;
    list.forEach((item, i) => {
      const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      item.r[item.end === 'a' ? 'ta' : 'tb'] = t;
    });
    /* A small disc's nearest ink is one point. Solving each station on its
       own parks every arrowhead there, and the fan the ordering exists to
       create is gone. Spread them back across the ink, in the same order,
       far enough apart that two heads still read as two. A fan that already
       lands apart is left where it is: a blob's stations do not collapse. */
    spreadFan(list, side);
  }

  /* Two back edges that both left a column by the gutter would drop down the
     same vertical and read as one line. Each gets a lane of its own. The one
     that leaves (or enters) lowest takes the lane nearest the column: the
     others' horizontal runs pass above it, so nothing crosses on the way out. */
  for (const [end, side, at] of [['a', 'right', 'gutterA'], ['b', 'left', 'gutterB']] as const) {
    const s: 'sa' | 'sb' = end === 'a' ? 'sa' : 'sb';
    const t: 'ta' | 'tb' = end === 'a' ? 'ta' : 'tb';
    const lane: Record<number, number> = {};
    for (const r of rec.filter(r => r.back && r[s] === side)
      .sort((p, q) => sidePoint(q[end], side, q[t])[1] - sidePoint(p[end], side, p[t])[1])) {
      const n = lane[r[end].col ?? 0] = (lane[r[end].col ?? 0] ?? -1) + 1;
      r[at] += (side === 'right' ? 1 : -1) * n * BACK_LANE;
    }
  }

  spreadKnees(rec);

  for (const r of rec) r.pts = route(r);
  assignClearLanes(rec, boxes);
  return rec;
}

/* Clearance-aware lane assignment (#217).

   An edge whose default route passes within CLEARANCE of an unrelated box —
   including an automatic straight line whose endpoints happened to sit level
   with each other — pays for the lane and moves to one with room. Authored
   straight lines, back edges, settled waypoint routes, and routes that are
   already clear are left untouched so clean boards do not churn.

   Vertical lanes come from the open gutters between obstacles (and stepped
   lanes inside each gutter, so two edges do not pile onto the same x);
   horizontal channels come from the open bands above, between, and below
   intervening boxes. Prefer a 1-knee lane when one clears the graze, and
   fall back to a 2-knee channel across the intervening columns when neither
   endpoint row clears them. Safety always wins over clearance: a move may
   never bury a box, introduce a new graze, add a crossing, or overlap
   another line. */
const KNEE_CLEARANCE = CLEARANCE + 2;
const DETOUR_TRAVEL = 240;

function verticalLanes(lo: number, hi: number, obstacles: Box[]): number[] {
  const xs: number[] = [];
  const spans = obstacles
    .filter(o => o.x + o.w > lo && o.x < hi)
    .map(o => [Math.max(lo, o.x), Math.min(hi, o.x + o.w)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  const gaps: [number, number][] = [];
  let cur = lo;
  for (const [s0, s1] of merged) {
    if (s0 > cur) gaps.push([cur, s0]);
    cur = Math.max(cur, s1);
  }
  if (cur < hi) gaps.push([cur, hi]);

  for (const [g0, g1] of gaps) {
    const c0 = g0 + (g0 > lo ? KNEE_CLEARANCE : 2);
    const c1 = g1 - (g1 < hi ? KNEE_CLEARANCE : 2);
    if (c0 > c1) continue;
    const mid = (c0 + c1) / 2;
    xs.push(c0, c1, mid);
    for (const x of [c0 + KNEE_LANE, c1 - KNEE_LANE, mid - KNEE_LANE, mid + KNEE_LANE]) {
      if (x > c0 && x < c1) xs.push(x);
    }
  }
  for (const o of obstacles) {
    for (const x of [o.x - KNEE_CLEARANCE, o.x + o.w + KNEE_CLEARANCE]) {
      if (x >= lo && x <= hi) xs.push(x);
    }
  }
  return dedupeCoords(xs);
}

function horizontalChannels(lo: number, hi: number, obstacles: Box[], top: number, bottom: number): number[] {
  const ys: number[] = [];
  const minY = top - KNEE_CLEARANCE - KNEE_LANE;
  const maxY = bottom + KNEE_CLEARANCE + KNEE_LANE;
  const inSpan = obstacles.filter(o => o.x + o.w > lo && o.x < hi);
  const bands = inSpan
    .map(o => [o.y, bottomOf(o)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const b of bands) {
    const last = merged[merged.length - 1];
    if (last && b[0] <= last[1]) last[1] = Math.max(last[1], b[1]);
    else merged.push([b[0], b[1]]);
  }
  if (merged.length) {
    ys.push(merged[0][0] - KNEE_CLEARANCE, merged[0][0] - KNEE_CLEARANCE - KNEE_LANE);
    const last = merged[merged.length - 1][1];
    ys.push(last + KNEE_CLEARANCE, last + KNEE_CLEARANCE + KNEE_LANE);
    for (let i = 1; i < merged.length; i++) {
      const a = merged[i - 1][1], b = merged[i][0];
      if (b - a >= 2 * CLEARANCE) {
        const mid = (a + b) / 2;
        ys.push(mid);
        if (a + KNEE_CLEARANCE <= b - CLEARANCE) ys.push(a + KNEE_CLEARANCE);
        if (b - KNEE_CLEARANCE >= a + CLEARANCE) ys.push(b - KNEE_CLEARANCE);
      }
    }
  }
  for (const o of inSpan) {
    ys.push(
      o.y - KNEE_CLEARANCE,
      o.y - KNEE_CLEARANCE - KNEE_LANE,
      bottomOf(o) + KNEE_CLEARANCE,
      bottomOf(o) + KNEE_CLEARANCE + KNEE_LANE,
    );
  }
  return dedupeCoords(ys.filter(y => y >= minY && y <= maxY));
}

function dedupeCoords(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (!out.length || v - out[out.length - 1] >= 1) out.push(v);
  }
  return out;
}

function assignClearLanes(rec: Route[], boxes: Record<string, Box>): void {
  const allBoxes = Object.values(boxes);
  if (!allBoxes.length) return;
  const top = Math.min(...allBoxes.map(b => b.y));
  const bottom = Math.max(...allBoxes.map(bottomOf));

  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (const r of rec) {
      if (r.back || r.via?.length || r.e.bend === 'straight' ||
          (r.pts.length !== 2 && r.pts.length !== 4) ||
          (r.sa !== 'left' && r.sa !== 'right')) continue;
      const obstacles = Object.entries(boxes).filter(([id]) => id !== r.e.from && id !== r.e.to).map(([, b]) => b);
      const distances = (pts: Pt[]): number[] => obstacles.map(b => routeDistance(pts, b));
      const old = distances(r.pts);
      if (!old.some(d => d < CLEARANCE)) continue;
      if (!grazingArrows({ boxes, planned: [r] }).length) continue;

      const a = r.pts[0], b = r.pts[r.pts.length - 1];
      const lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
      const forward = a[0] < b[0];
      const defaultKnee = r.pts.length === 4 ? r.pts[1][0] : a[0] + (b[0] - a[0]) * KNEE;
      const oldBuriedSet = new Set(buriedArrows({ boxes, planned: [r] }).map(x => x.box));
      const obsIds = Object.keys(boxes).filter(id => id !== r.e.from && id !== r.e.to);
      /* Primary objective: eliminate every graze (grazeDeficit -> 0).
         Secondary objective: also clear any already-buried boxes (totalDeficit)
         without ever trading a buried box for a new graze. */
      const score = (ds: number[]): [number, number] => {
        let graze = 0, total = 0;
        for (let i = 0; i < ds.length; i++) {
          if (ds[i] >= CLEARANCE) continue;
          const d = CLEARANCE - ds[i];
          total += d;
          if (!(ds[i] === 0 && oldBuriedSet.has(obsIds[i]))) graze += d;
        }
        return [graze, total];
      };
      const [oldGraze, oldTotal] = score(old);
      const oldBuried = oldBuriedSet.size;
      const xs = verticalLanes(lo, hi, obstacles);
      const better = (g: number, t: number, bg: number, bt: number): boolean =>
        g < bg - 1e-9 || (Math.abs(g - bg) <= 1e-9 && t < bt - 1e-9);
      const same = (g: number, t: number, bg: number, bt: number): boolean =>
        Math.abs(g - bg) <= 1e-9 && Math.abs(t - bt) <= 1e-9;

      // 1. Single-knee vertical lanes across the open gutters.
      let best1G = oldGraze, best1T = oldTotal, best1Move = Infinity, chosen1: Pt[] | null = null;
      if (Math.abs(a[1] - b[1]) >= 2) {
        for (const x of xs) {
          const pts: Pt[] = [a, [x, a[1]], [x, b[1]], b];
          const ds = distances(pts);
          const [g, t] = score(ds);
          const move = Math.abs(x - defaultKnee);
          if (!better(g, t, oldGraze, oldTotal)) continue;
          if (!better(g, t, best1G, best1T) && !(same(g, t, best1G, best1T) && move < best1Move)) continue;
          if (!safeRoute(r, pts, ds, old, oldBuried, rec, boxes)) continue;
          best1G = g; best1T = t; best1Move = move; chosen1 = pts;
        }
      }
      if (chosen1 && best1G <= 1e-9 && best1T <= 1e-9) {
        r.pts = chosen1;
        moved = true;
        continue;
      }

      // 2. Two-knee horizontal channels across the intervening columns.
      // Only add two extra bends when they either eliminate every graze or
      // strictly reduce the graze deficit below what a single knee achieved.
      const ys = horizontalChannels(lo, hi, obstacles, top, bottom);
      const innerXs = xs.filter(x => x >= lo + KNEE_CLEARANCE && x <= hi - KNEE_CLEARANCE);
      let best2G = best1G, best2T = best1T, best2Out = 2, best2Travel = Infinity, best2Span = Infinity, chosen2: Pt[] | null = null;
      for (const y of ys) {
        if (Math.abs(a[1] - y) < 1 || Math.abs(b[1] - y) < 1) continue;
        const extra = Math.abs(a[1] - y) + Math.abs(b[1] - y) - Math.abs(a[1] - b[1]);
        if (extra > DETOUR_TRAVEL) continue;
        const out = y < top || y > bottom ? 1 : 0;
        for (let i = 0; i < innerXs.length; i++) {
          const l = innerXs[i];
          for (let j = i + 1; j < innerXs.length; j++) {
            const h = innerXs[j];
            if (h - l < KNEE_CLEARANCE) continue;
            const x1 = forward ? l : h, x2 = forward ? h : l;
            const pts: Pt[] = [a, [x1, a[1]], [x1, y], [x2, y], [x2, b[1]], b];
            const ds = distances(pts);
            const [g, t] = score(ds);
            if (g > 1e-9 && g >= best1G - 1e-9) continue;
            if (!better(g, t, best1G, best1T)) continue;
            const span = h - l;
            if (!better(g, t, best2G, best2T) && !(same(g, t, best2G, best2T) &&
                (out < best2Out || (out === best2Out && (extra < best2Travel || (extra === best2Travel && span < best2Span)))))) continue;
            if (!safeRoute(r, pts, ds, old, oldBuried, rec, boxes)) continue;
            best2G = g; best2T = t; best2Out = out; best2Travel = extra; best2Span = span; chosen2 = pts;
          }
        }
      }

      if (chosen2) {
        r.pts = chosen2;
        moved = true;
      } else if (chosen1) {
        r.pts = chosen1;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/* Safety contract against boxes and other lines. */
function safeRoute(r: Route, pts: Pt[], ds: number[], old: number[], oldBuried: number, rec: Route[], boxes: Record<string, Box>): boolean {
  if (ds.some((d, i) => (d === 0 && old[i] > 0) || (d < CLEARANCE && old[i] >= CLEARANCE))) return false;
  const candidate = { ...r, pts };
  if (ds.some(d => d === 0) && buriedArrows({ boxes, planned: [candidate] }).length > oldBuried) return false;
  return !rec.some(other => other !== r &&
    (crossings([candidate, other]) > crossings([r, other]) ||
     (overlapping(pts, other.pts) && !overlapping(r.pts, other.pts))));
}

/* All candidate segments are axis-aligned. Distance to the whole box, not a
   sample of it, catches a short pass at a corner as well as a long one. */
function routeDistance(pts: Pt[], b: Box): number {
  let closest = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const dx = Math.max(b.x - Math.max(x0, x1), 0, Math.min(x0, x1) - b.x - b.w);
    const dy = Math.max(b.y - Math.max(y0, y1), 0, Math.min(y0, y1) - bottomOf(b));
    closest = Math.min(closest, Math.hypot(dx, dy));
  }
  return closest;
}

/* Crossings are not the only way to lose a line: two parallel runs laid on
   top of each other read as one. Ignore a single shared endpoint. */
function overlapping(a: Pt[], b: Pt[]): boolean {
  for (let i = 1; i < a.length; i++) for (let j = 1; j < b.length; j++) {
    const p = a[i - 1], q = a[i], s = b[j - 1], t = b[j];
    for (const axis of [0, 1] as const) {
      const other = 1 - axis;
      if (p[other] === q[other] && s[other] === t[other] && p[other] === s[other] &&
          Math.min(Math.max(p[axis], q[axis]), Math.max(s[axis], t[axis])) >
          Math.max(Math.min(p[axis], q[axis]), Math.min(s[axis], t[axis]))) return true;
    }
  }
  return false;
}

/* Lines that converge on one box turn in the same place, which draws them as
   one line.

   An edge through a gutter goes out, turns, changes row, and goes in. Where it
   turns is a fraction of the way across, so three edges leaving one column for
   one target turn at the same x and their vertical runs lie on top of each
   other — three quarters of a pixel apart, for hundreds of pixels. The reader
   cannot trace any of them, and a label on that stretch belongs to all three
   (#102). Fan-out got its lanes in #52 by spreading along the side it leaves;
   this is the other half, and the side cannot fix it, because what collides is
   the turn and not the exit.

   Who turns first: the one with least row to change. An edge's vertical run
   covers the rows between its ends, so the longest one would be crossed by
   everything that turns to the left of it — and is therefore the one that
   turns last, nearest its target, where the others' rows are already behind
   them. Centred on where the turn would have been, so a board with nothing to
   separate is drawn exactly as it was. */
const KNEE_LANE = 14;      // between two knees sharing one gutter
const SAME_KNEE = 6;       // turns within this of each other are the same turn

function spreadKnees(rec: Route[]): void {
  const arriving = new Map<string, { r: Route, span: [number, number], knee: number }[]>();
  for (const r of rec) {
    if (r.back || r.via?.length || r.e.bend === 'straight') continue;
    if (r.sa !== 'left' && r.sa !== 'right') continue;
    const A = sidePoint(r.a, r.sa, r.ta), B = sidePoint(r.b, r.sb, r.tb);
    if (Math.abs(A[1] - B[1]) < 2) continue;            // level: a straight shot, no turn
    const span: [number, number] = [Math.min(A[1], B[1]), Math.max(A[1], B[1])];
    const knee = A[0] + (B[0] - A[0]) * KNEE;
    const list = arriving.get(r.e.to);
    if (list) list.push({ r, span, knee }); else arriving.set(r.e.to, [{ r, span, knee }]);
  }
  /* Only what actually collides. Two edges into one box turn in the same place
     only if they turn at the same x *and* their runs cover some of the same
     rows; separating anything else moves a line that was already clear, and a
     line moved for no reason is one more thing to cross. */
  for (const list of arriving.values()) {
    const stack = list.filter(r => list.some(o => o !== r
      && Math.abs(o.knee - r.knee) < SAME_KNEE
      && o.span[0] < r.span[1] && o.span[1] > r.span[0]));
    if (stack.length < 2) continue;
    /* The one with least row to change turns first. Its vertical run is the
       shortest, so it is the one the others can afford to pass in front of. */
    stack.sort((p, q) => (p.span[1] - p.span[0]) - (q.span[1] - q.span[0]) || (p.r.key < q.r.key ? -1 : 1));
    stack.forEach((x, i) => { x.r.lane = (i - (stack.length - 1) / 2) * KNEE_LANE; });
  }
}

/* Is there another box below this one, in its column, overlapping it across?
   The leg of a back edge drops (or rises) straight through its column; only a
   box that overlaps it across is in the way. A neighbour elsewhere in the
   column does not block it. */
function blockedBelow(box: Box, boxes: Record<string, Box>): boolean {
  return Object.values(boxes).some(o => o !== box && (o.col ?? 0) === (box.col ?? 0)
    && o.y > box.y && o.x < box.x + box.w && o.x + o.w > box.x);
}

/* A vertical line just outside a column: right of its widest box, or left of
   it. A back edge whose leg is blocked below travels here, clear of everything
   the column owns. */
const BACK_GUTTER = 22;
const BACK_LANE = 12;      // between two back edges sharing one gutter
function colEdge(box: Box, boxes: Record<string, Box>, side: 'left' | 'right'): number {
  const col = Object.values(boxes).filter(o => (o.col ?? 0) === (box.col ?? 0));
  return side === 'right'
    ? Math.max(...col.map(o => o.x + o.w)) + BACK_GUTTER
    : Math.min(...col.map(o => o.x)) - BACK_GUTTER;
}

function route({ a, b, sa, sb, ta = 0, tb = 0, e, back, floor, gutterA, gutterB, via, lane = 0 }: Route): Pt[] {
  const A = sidePoint(a, sa, ta);
  const B = sidePoint(b, sb, tb);

  /* Down, back along the floor, and up into the target: the shape every
     control diagram uses for feedback, and the reason the loop reads as one. */
  if (back) {
    /* A leg that leaves the column runs out to the gutter first, then drops
       (or rises) there; one that is not blocked just drops in place. */
    const out = sa === 'right' ? [[gutterA, A[1]], [gutterA, floor]] : [[A[0], floor]];
    const into = sb === 'left' ? [[gutterB, floor], [gutterB, B[1]]] : [[B[0], floor]];
    return [A, ...out, ...into, B];
  }

  const horiz = sa === 'left' || sa === 'right';

  // Cross each reserved row horizontally and change height only in the
  // gutters, even when the endpoints happen to be level with one another.
  if (e.bend !== 'straight' && via?.length && horiz) {
    const pts = [A];
    let last = A;
    let right = gutterA - BACK_GUTTER + GAP;
    for (const lane of via) {
      const left = lane.x - GAP;
      const gx = right + (left - right) * KNEE;
      pts.push([gx, last[1]], [gx, lane.y], [left, lane.y], [lane.x + lane.w + GAP, lane.y]);
      last = pts[pts.length - 1];
      right = last[0];
    }
    const gx = right + (gutterB + BACK_GUTTER - GAP - right) * KNEE;
    pts.push([gx, last[1]], [gx, B[1]], B);
    return pts;
  }

  if (e.bend === 'straight' || Math.abs(horiz ? A[1] - B[1] : A[0] - B[0]) < 2) {
    return [A, B];
  }
  if (horiz) {
    // Through the gutter: out, down (or up), in. The knee sits closer to the
    // source so a long fan stays readable near its origin, and `lane` holds it
    // off whatever else turns in the same gutter (#102).
    const gx = A[0] + (B[0] - A[0]) * KNEE + lane;
    return [A, [gx, A[1]], [gx, B[1]], B];
  }
  const gy = A[1] + (B[1] - A[1]) * 0.5;
  return [A, [A[0], gy], [B[0], gy], B];
}

const segLen = (p: Pt, q: Pt): number => Math.hypot(q[0] - p[0], q[1] - p[1]);

/* Hang the tag on the longest segment of the route. On a gutter route that is
   almost always the vertical drop, which is empty space by construction. */
function tagSpot(pts: Pt[]): { at: Pt, vertical: boolean, len: number } {
  let best = 0, bestLen = -1;
  for (let i = 0; i < pts.length - 1; i++) {
    const l = segLen(pts[i], pts[i + 1]);
    if (l > bestLen) { bestLen = l; best = i; }
  }
  const p = pts[best], q = pts[best + 1];
  return {
    at: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2],
    vertical: Math.abs(q[1] - p[1]) > Math.abs(q[0] - p[0]),
    len: bestLen,
  };
}

/* A small paper-backed pill — edge tags, and anything else that needs to sit
   legibly on top of a line. `label` is a string, or the lines it has already
   been wrapped into; a long tag is two short lines rather than one wide one,
   because the gutter it has to sit in is only so wide. */
export function pill(cx: number, cy: number, label: string | string[], {
  size = 10.5, bg = PANEL, fg = INK, border = INK, seed = 1, padX = 9, h = 19,
  weight = 700,
}: { size?: number, bg?: string, fg?: string, border?: string, seed?: number, padX?: number, h?: number, weight?: number } = {}): string {
  const lines = (Array.isArray(label) ? label : [lettering(label)]);
  const box = pillSize(lines, { size, padX, h });
  const lh = size * 1.2;
  const d = roughRect(cx - box.w / 2, cy - box.h / 2, box.w, box.h, h / 2, { seed, amp: 0.6, step: 16 });
  const first = cy - (lines.length - 1) * lh / 2 + size * 0.36;
  return fill(d, bg) + stroke(d, { w: 1.2, color: border }) +
    lines.map((s, i) => text(cx, first + i * lh, s, { size, color: fg, weight, spacing: PILL_SPACING })).join('');
}

/* The step number and the label travel together as one tag, so they can never
   land on top of each other. */
function edgeTag(at: Pt, step: number | null, label: string | undefined, { lit, seed }: { lit: boolean, seed: number }): string {
  const lines = tagLines(label, step);
  if (!lines.length) return '';
  return pill(at[0], at[1], lines, {
    seed, bg: lit ? ACCENT : PANEL,
    fg: lit ? PAPER : INK, border: lit ? ACCENT : INK,
    size: 10.5, padX: 10,
  });
}

/* Where one tag wants to sit, and how big it is, with no knowledge of the
   others. On a short hop between neighbouring boxes the tag is wider than the
   gap, so centring it on the line buries it under whatever is next door. Lift
   it clear of both boxes instead — nudging it a few pixels is not enough,
   since a box is far taller than the line is thick. `away` records which way
   it was lifted, so that if it later has to move again it keeps going the way
   it already went rather than back across the line it belongs to. */
/* What drawEdge and tagBox read off a route: the spec, the two end boxes, the
   key that names it, and the polyline it drew. Both are called with the full
   route planEdges returns; floating.js calls tagBox with no more than this. */
type DrawnRoute = { e: Edge, key: string, a: Box, b: Box, pts: Pt[] };

/* One hop an arrow carries, as a tag: the words, the badge, and whether it is
   the hop the flow is at. Most arrows carry one, keyed as the arrow is. An
   arrow that carries several (#113) has a tag per hop, keyed `from>to#2` on,
   and lights only the one being walked rather than all of them at once. */
export type Hop = {
  key: string, label?: string, step: number | null, lit?: boolean, along?: number | null,
  tick?: { from: Pt, to: Pt } | null,
};

/* `along` is how far down the route a hop wants to sit, for an arrow that
   carries more than one: spread in the order they happen, so the pills read
   as a sequence from the source to the target rather than as a pile. */
export function tagBox(r: DrawnRoute, step: number | null, label: string | undefined = r.e.label, along: number | null = null): { at: Pt, w: number, h: number, away: number, gutter?: boolean } {
  const { w, h } = pillSize(tagLines(label, step));
  if (along != null) return { at: stationAt(r.pts, along), w, h, away: 0 };
  /* A vertical step between two formulas in a derivation column puts its step
     label in the left gutter reserved beside that column (#224), right-aligned
     at the vertical midpoint of the downward arrow. */
  if (r.a.col != null && r.a.col === r.b.col && r.a.gutterLeft != null && r.b.gutterLeft != null && r.pts.length >= 2) {
    const midY = (r.pts[0][1] + r.pts[r.pts.length - 1][1]) / 2;
    return { at: [r.a.gutterLeft - w / 2, midY], w, h, away: 0, gutter: true };
  }
  const spot = tagSpot(r.pts);
  let at = spot.at, away = 0;
  if (w > spot.len * 0.95) {
    const { a, b } = r;
    if (!spot.vertical) {
      away = b.x >= a.x ? -1 : 1;
      at = away < 0
        ? [spot.at[0], Math.min(a.y, b.y) - (h / 2 + 3.5)]
        : [spot.at[0], Math.max(a.y + a.h, b.y + b.h) + h / 2 + 3.5];
    } else {
      at = b.y >= a.y
        ? [Math.max(a.x + a.w, b.x + b.w) + w / 2 + 10, spot.at[1]]
        : [Math.min(a.x, b.x) - w / 2 - 10, spot.at[1]];
    }
  }
  return { at, w, h, away };
}

/* `state` is 'idle' | 'lit' | 'dim' — the board lights one path at a time.
   `place` is the anchor render/floating.js settled on, against everything
   else that floats; without one the tag places itself, which is right for a
   lone edge and wrong for anything with neighbours. */
/* `hops` is a tag per hop, each with its own anchor, for an arrow that
   carries several; without it the arrow carries the one tag `step` and
   `place` describe, lit with the line. */
export function drawEdge(r: DrawnRoute, { step = null, state = 'idle', place = null, hops = null }: { step?: number | null, state?: string, place?: Pt | null, hops?: (Hop & { at: Pt | null })[] | null } = {}): string {
  const { e, pts } = r;
  const seed = hashSeed(r.key) % 100000;
  const lit = state === 'lit', dim = state === 'dim';
  const color = lit ? ACCENT : INK;
  const opacity = dim ? EDGE_DIM : 1;
  const async = e.async || e.style === 'async';

  const d = roughPoly(pts, { close: false, seed, amp: 0.9, step: 32 });
  const end = pts[pts.length - 1], prev = pts[pts.length - 2];
  const dir = Math.atan2(end[1] - prev[1], end[0] - prev[0]);
  const spot = tagSpot(pts);

  let out = `<g class="edge" data-edge="${r.key}" opacity="${opacity}">`;
  out += stroke(d, { w: lit ? 3 : 1.9, color, dash: async ? '9 6' : null });
  out += arrowHead(end, dir, { size: lit ? 13 : 11, w: lit ? 2.6 : 1.9, color, seed });
  if (hops) {
    /* The line lights with the arrow, and of its pills only the hop being
       walked: three hops lit at once is the flattening #113 was about, just
       drawn three times. */
    /* A pill stacked off the line (#213) is tied to its own point on it by a
       tick, with a dot where it lands: the dot is the hop's place on the
       route, and the tick is what makes the pill that hop's rather than
       whichever line it happens to be nearest. Drawn before the pills, so a
       tick starts at its pill's edge rather than on its words. */
    hops.forEach((h, i) => {
      if (!h.tick) return;
      const on = lit && !!h.lit;
      const [x, y] = h.tick.to;
      out += stroke(roughLine(h.tick.from, h.tick.to, { seed: seed + 11 + i, amp: 0.5 }),
        { w: on ? 1.8 : 1.3, color: on ? ACCENT : INK });
      out += fill(`M${(x - TICK_DOT).toFixed(1)} ${y.toFixed(1)} a${TICK_DOT} ${TICK_DOT} 0 1 0 ${TICK_DOT * 2} 0` +
        `a${TICK_DOT} ${TICK_DOT} 0 1 0 ${-TICK_DOT * 2} 0z`, on ? ACCENT : INK);
    });
    hops.forEach((h, i) => {
      const at = h.at || tagBox(r, h.step, h.label, h.along ?? null).at;
      out += `<g class="tag">${edgeTag(at, h.step, h.label, { lit: lit && !!h.lit, seed: seed + 5 + i })}</g>`;
    });
  } else if (e.label || step != null) {
    // On a short hop between neighbouring boxes the tag is wider than the gap,
    // so centring it on the line buries it under whatever is next door. Lift it
    // clear of both boxes instead — nudging it a few pixels is not enough, since
    // a box is far taller than the line is thick. A pair of edges running both
    // ways between the same two boxes splits above and below, so the two tags
    // do not then collide with each other.
    const at = place || tagBox(r, step).at;
    out += `<g class="tag">${edgeTag(at, step, e.label, { lit, seed: seed + 5 })}</g>`;
  }
  return out + `</g>`;
}

/* The point on a route `f` of the way across it, measured along the way it
   mostly runs rather than along its length. Pills sit side by side across a
   gutter, so their spacing is a distance across it; a knee's drop counted in
   with the rest would put two of them closer than the gutter was sized for,
   and they would land on each other. */
function stationAt(pts: Pt[], f: number): Pt {
  const a = pts[0], b = pts[pts.length - 1];
  const k = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
  const want = a[k] + (b[k] - a[k]) * f;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    if (p[k] === q[k] || (want - p[k]) * (want - q[k]) > 0) continue;
    const t = (want - p[k]) / (q[k] - p[k]);
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  }
  return packetAt(pts, f);
}

/* A dot that rides the line — the packet, when a flow is playing. */
export function packetAt(pts: Pt[], t: number): Pt {
  let total = 0;
  const segs: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const l = segLen(pts[i], pts[i + 1]);
    segs.push(l); total += l;
  }
  let want = total * Math.min(1, Math.max(0, t));
  for (let i = 0; i < segs.length; i++) {
    if (want <= segs[i] || i === segs.length - 1) {
      const k = segs[i] ? want / segs[i] : 0;
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
    }
    want -= segs[i];
  }
  return pts[pts.length - 1];
}

export { edgeTag, sidePoint, tagSpot };
