/* ============================================================
   spiega floating — one placement pass over everything that floats.

   Two kinds of text on the board have no fixed home: the tag riding an edge
   and the callout beside a thing. Each used to be placed against its own kind
   and nothing else — tags against tags, callouts against callouts — so a tag
   landed under a box it was not about, a callout printed across a neighbour's
   name, and a note, painted last because that is what a note is, covered
   whatever had been put behind it. Nothing downstream could tell: every pill
   draws itself happily over whatever is already there.

   So they are placed here, once, against one set of obstacles:

   - solids: what a word must never land on. Every node's box, which holds its
     words (and, for a queue, the strip below it that holds them instead), every
     note card, and each tag and callout as soon as it has been placed. A tag
     is painted beneath the nodes, so landing on a box hides it; a callout is
     painted over them, so landing on one prints a word on a word. Either way
     it is unreadable.
   - arrowheads, which are solids of a lesser kind: a pill laid over one leaves
     the line but loses which way it runs, which is the one thing a tag on a
     short hop is tempted to cover.
   - wires: the routed edges. A line crossed by a pill is still legible; a word
     printed on a word is not. So a wire costs something, and a solid costs a
     great deal more, and when nothing is clear the least bad place wins.

   A boundary's tab (#87) is one of these: a name, carried on a card that rides
   the top of the enclosure's wall. It is placed here, first of all, and it
   slides along its wall until it is clear of everything already on the board.
   It used to sit at a fixed offset from the corner, which meant two walls
   starting at the same height put their names in the same place and one of
   them was painted over: a boundary on the board that was named nowhere.

   Order is what keeps a board still while it is being drawn. Tabs go first,
   because the name of an enclosure is structure and a label riding an edge
   gives way to it rather than the other way round. Then tags, left to right and
   then top to bottom by where each would rather be, so adding an edge on the
   right never reshuffles the tags on the left. Callouts go after, in the order
   they were said: a callout is an aside, and it gives way to the structure
   rather than the other way round. Each candidate list starts with where the
   thing has always gone, so a label that was already on its own line and clear
   of everything stays exactly where it was.
   ============================================================ */

import { tagBox } from './edges.js';
import type { Hop } from './edges.js';
import { cuts, wireCuts, toSegment, toLine } from './geom.js';
import { calloutCandidates, onEdges, leaderNear, target, TEXT_PAD, DOT, type Span } from './callout.js';
import { tabSize, pillSize, tagLines } from './ink.js';
import { CASCADE, TICK_STEP, TICK_INSET, TICK_GAP, STACK_PAD, HOP_END } from './layout.js';
import type { Box } from './layout.js';
import type { Callout, CodeRef, Edge, Node } from '@spiega/core';

type Rect = { x: number, y: number, w: number, h: number };
/* An edge as planEdges routed it: the fields this pass reads. */
type Route = { e: Edge, key: string, a: Box, b: Box, pts: number[][] };
/* A callout as callout.js places it: the box its words take, where the leader
   lands, and what drawCallout needs to draw it there. */
type CalloutPlace = {
  c: Callout, tip: { x: number, y: number, kind: string }, side: string,
  lines: string[], w: number, h: number, cx: number, cy: number, box: Rect,
  quoted: number, noted: number, span: Span | null,
};
/* A boundary, and the rectangles it is drawn as: one when one tells the
   truth, several when it cannot be one true rectangle. Each rectangle carries
   its own tab, so each is placed on its own, sized for the name that piece
   carries: a split boundary's pieces are numbered, which is wider than the
   name alone. */
type Boundary = { id: string, label?: string, names?: (string | undefined)[], tint?: string, shapes: Box[] };
type Solid = { rect: Rect, what: string, float?: boolean, weight?: number };
type Wire = { key: string, pts: number[][] };
type Obstacles = { solids: Solid[], wires: Wire[] };
type PlacedTag = { key: string, at: number[], w: number, h: number, tick?: { from: number[], to: number[] }, gutter?: boolean };

const SOLID = 1000;       // a word on a word, or a pill under a box
const ARROW = 200;        // a pill over an arrowhead: the line is still there, which way it goes is not
const WIRE = 10;          // a pill across a line that is not its own
const PAD = 4;            // the air two pills keep between them
const BESIDE = 7;         // a pill set beside its line stands this far off it, clear of the arrowhead's wings
const TOUCH = BESIDE;     // how far off its own line a pill may sit and still be on it
const HEAD = 8, WING = 5;  // the front of an arrowhead, which is the part that says which way, and its spread
const NEAR = 8;           // another line within this much of as near as its own makes a pill ambiguous
const SLIDE = 6;          // how far along its wall a boundary's tab moves at a time

/* Everything fixed that floating text must keep off. */
export function obstacles(boxes: Record<string, Box>, planned: Route[]): Obstacles {
  const solids: Solid[] = Object.entries(boxes).map(([id, b]) => ({
    what: id, rect: { x: b.x, y: b.y, w: b.w, h: b.h + (b.labelBelow || 0) },
  }));
  for (const r of planned) {
    if (r.pts.length < 2) continue;
    const tip = r.pts[r.pts.length - 1], prev = r.pts[r.pts.length - 2];
    const len = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]) || 1;
    const ux = (tip[0] - prev[0]) / len, uy = (tip[1] - prev[1]) / len;
    /* The head is drawn 11px back from the tip. A pill may touch the base of
       it, which is where a tag sized into its gutter has always ended; the
       front of it is what must show. */
    const xs = [tip[0], tip[0] - ux * HEAD + uy * WING, tip[0] - ux * HEAD - uy * WING];
    const ys = [tip[1], tip[1] - uy * HEAD - ux * WING, tip[1] - uy * HEAD + ux * WING];
    const x = Math.min(...xs), y = Math.min(...ys);
    solids.push({ what: `arrow ${r.key}`, weight: ARROW,
      rect: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } });
  }
  return { solids, wires: planned.map(r => ({ key: r.key, pts: r.pts })) };
}

/** @returns the area they share */
const shared = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/* How far a rectangle stands from a polyline: nothing if the line passes
   through it, otherwise the nearest an end of a stretch comes to the box or a
   corner of the box comes to a stretch. */
function standOff(r: Rect, pts: number[][]): number {
  const corners = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]];
  const toRect = (p: number[]) =>
    Math.hypot(Math.max(r.x - p[0], 0, p[0] - r.x - r.w), Math.max(r.y - p[1], 0, p[1] - r.y - r.h));
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    if (cuts(pts[i - 1], pts[i], r)) return 0;
    d = Math.min(d, toRect(pts[i - 1]), toRect(pts[i]), ...corners.map(c => toSegment(c, pts[i - 1], pts[i])));
  }
  return d;
}

const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 });

/* What a solid costs: a great deal for touching it at all, and a little more
   the more of the label it covers, so when every place is bad the one that
   hides least wins. */
function solidCost(r: Rect, solids: Solid[]): number {
  let c = 0;
  for (const s of solids) {
    const a = shared(r, s.rect);
    if (a > 0) c += (s.weight ?? SOLID) * (1 + a / Math.max(1, r.w * r.h));
  }
  return c;
}

/* Where one tag could sit, best first. Every one of them is on its own line or
   just beside it, because a pill that drifts off its edge is a label for
   whichever line it ends up nearest.

   First, where tagBox has always put it. Then the run into the target, which
   no other edge shares, so a pill there cannot be read as another edge's: a
   fan of seven edges drops through one corridor and parts only at the end,
   and a tag hung in the corridor sits on all seven. Then every other stretch of
   its own route, longest first, at its middle and either side of it. Then just
   beside its line. Last, stepped up and down from where it wanted to be, which
   is what the old pass did for everything. */
function tagSpots(r: Route, ideal: { at: number[], w: number, h: number, away: number }): number[][] {
  const pts = r.pts;
  const out: number[][] = [ideal.at];
  const segs = pts.slice(1).map((q, i) => ({ p: pts[i], q, i, len: Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]) }));
  const on = (s: { p: number[], q: number[] }, t: number) =>
    [s.p[0] + (s.q[0] - s.p[0]) * t, s.p[1] + (s.q[1] - s.p[1]) * t];
  const last = segs[segs.length - 1];
  if (last) out.push(on(last, 0.5));
  const byLength = [...segs].sort((a, b) => (b.len - a.len) || (a.i - b.i));
  /* Flush against either end as well as at fractions of the way: a run that
     is barely longer than the pill has exactly one place where the pill clears
     both the box at one end and the corridor at the other. */
  const flush = (s: { p: number[], q: number[], len: number }): number[] => {
    const half = Math.abs(s.q[0] - s.p[0]) >= Math.abs(s.q[1] - s.p[1]) ? ideal.w / 2 : ideal.h / 2;
    return s.len > half * 2 ? [(half + 2) / s.len, 1 - (half + 2) / s.len] : [];
  };
  for (const s of byLength) for (const t of [0.5, 0.3, 0.7, 0.15, 0.85, ...flush(s)]) out.push(on(s, t));
  for (const s of byLength) {
    const [mx, my] = on(s, 0.5);
    const flat = Math.abs(s.q[0] - s.p[0]) >= Math.abs(s.q[1] - s.p[1]);
    if (flat) out.push([mx, my - (ideal.h / 2 + BESIDE)], [mx, my + ideal.h / 2 + BESIDE]);
    else out.push([mx + ideal.w / 2 + BESIDE, my], [mx - (ideal.w / 2 + BESIDE), my]);
  }
  const dir = ideal.away || 1;
  for (let k = 1; k <= 6; k++)
    for (const d of [dir, -dir]) out.push([ideal.at[0], ideal.at[1] + d * k * (ideal.h + PAD)]);
  return out;
}

/* Where an arrow's route crosses the vertical through `x`: every height, so
   a caller can take the one nearest the side it stands on. A knee's drop at
   exactly `x` gives both of its ends. */
function crossingsAt(pts: number[][], x: number): number[] {
  const ys: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i];
    if ((x - p[0]) * (x - q[0]) > 0) continue;
    if (p[0] === q[0]) ys.push(p[1], q[1]);
    else ys.push(p[1] + (q[1] - p[1]) * (x - p[0]) / (q[0] - p[0]));
  }
  return ys;
}

/* The ways a staircase of hop pills (#213) could sit on one arrow, best
   first: above the line and then below it, each centred along the route and
   then slid towards either end.

   Above, the rows read down in the order the hops happen and each pill runs
   on towards the target from its tick, so the last hop is the row nearest the
   line. Below is the same staircase mirrored — each pill runs back towards
   the source from its tick, and the first hop is nearest — so it still reads
   down in order. Either way a tick only ever passes the pills of hops that
   come after it along the line, and those start further along than it. The
   whole stack stands clear of every part of the route under it, a knee's
   drop included, so the arrow stays a line with labels beside it. */
type StackPill = { at: number[], w: number, h: number, tick: { from: number[], to: number[] } };
function stackSpots(r: Route, sizes: { w: number, h: number }[]): StackPill[][] {
  const pts = r.pts, A = pts[0], B = pts[pts.length - 1];
  const dir = B[0] >= A[0] ? 1 : -1;
  const run = Math.abs(B[0] - A[0]);
  const n = sizes.length;
  const xAt = (s: number) => A[0] + dir * s;
  const out: StackPill[][] = [];
  for (const above of [true, false]) {
    // where each pill starts and ends along the route, from the first tick
    const spans = sizes.map((z, k) => above
      ? [k * TICK_STEP - TICK_INSET, k * TICK_STEP - TICK_INSET + z.w]
      : [k * TICK_STEP + TICK_INSET - z.w, k * TICK_STEP + TICK_INSET]);
    const f0 = Math.min(...spans.map(s => s[0])), f1 = Math.max(...spans.map(s => s[1]));
    const slack = Math.max(0, run - HOP_END * 2 - (f1 - f0));
    for (const slide of [0.5, 0.25, 0.75, 0, 1]) {
      const s0 = HOP_END - f0 + slack * slide;
      const xs = [xAt(s0 + f0), xAt(s0 + f1)];
      const ys = [...crossingsAt(pts, xs[0]), ...crossingsAt(pts, xs[1]),
        ...pts.filter(p => (p[0] - xs[0]) * (p[0] - xs[1]) <= 0).map(p => p[1])];
      if (!ys.length) continue;
      let edge = above ? Math.min(...ys) - TICK_GAP : Math.max(...ys) + TICK_GAP;
      const stack: StackPill[] = new Array(n);
      const order = above ? sizes.map((_, k) => n - 1 - k) : sizes.map((_, k) => k);
      for (const k of order) {
        const { w, h } = sizes[k];
        const cy = above ? edge - h / 2 : edge + h / 2;
        edge = above ? edge - h - STACK_PAD : edge + h + STACK_PAD;
        const x = xAt(s0 + k * TICK_STEP);
        const at = [xAt(s0 + (spans[k][0] + spans[k][1]) / 2), cy];
        const hits = crossingsAt(pts, x);
        const lands = hits.length ? (above ? Math.min(...hits) : Math.max(...hits)) : cy;
        stack[k] = { at, w, h, tick: { from: [x, above ? cy + h / 2 : cy - h / 2], to: [x, lands] } };
      }
      out.push(stack);
    }
  }
  return out;
}

/* Settle one arrow's staircase against everything already placed, and put it
   on the board. Scored as a pill is — a solid under a word costs a great
   deal, another line through one costs a little — plus a tick that passes
   through a box, which strikes it through the way a callout's leader would.
   A pill off its own line costs nothing here, as it would for a single tag:
   these are off it on purpose, and the tick says which point is theirs. */
function placeStack(r: Route, stack: Hop[], obs: Obstacles, tags: Map<string, PlacedTag>) {
  const sizes = stack.map(h => pillSize(tagLines(h.label, h.step)));
  const rect = (p: StackPill): Rect => ({ x: p.at[0] - p.w / 2, y: p.at[1] - p.h / 2, w: p.w, h: p.h });
  let best: StackPill[] | null = null, low = Infinity;
  for (const spot of stackSpots(r, sizes)) {
    let c = 0;
    for (const p of spot) {
      const box = rect(p);
      c += solidCost(grow(box, PAD / 2), obs.solids);
      for (const wire of obs.wires) if (wire.key !== r.key && wireCuts(wire.pts, grow(box, -1))) c += WIRE;
      for (const s of obs.solids) if (!s.float && !s.weight && cuts(p.tick.from, p.tick.to, s.rect)) c += SOLID / 2;
      if (c >= low) break;
    }
    if (c < low) { low = c; best = spot; }
    if (c === 0) break;
  }
  if (!best) return;
  best.forEach((p, k) => {
    const key = stack[k].key;
    tags.set(key, { key, at: p.at, w: p.w, h: p.h, tick: p.tick });
    obs.solids.push({ what: `tag ${key}`, rect: grow(rect(p), PAD / 2), float: true });
    obs.wires.push({ key: r.key, pts: [p.tick.from, p.tick.to] });
  });
}

/* Where a boundary's tab could sit, best first.

   It slides along the top of its own wall, the way a tag slides along its own
   line, and it never leaves the wall: a name floating off its enclosure is a
   name nobody can place, which is the failure this whole pass exists to
   prevent. So the candidates are the spot it has always gone to and then every
   step to the right and to the left along that wall, until the card would hang
   off the end of it.

   Two enclosures can share a wall — one boundary's rectangle may be the top
   half of another's — and then both names ride the same line. That is still
   better than one name on top of the other: both are readable, and which
   rectangle is which is the question #77 asks. */
function tabSpots(shape: Box, ideal: { at: number[], w: number, h: number }): number[][] {
  const { w } = ideal;
  const out = [ideal.at];
  const left = shape.x + 4;
  const right = shape.x + shape.w - w - 4;
  for (let x = ideal.at[0] - w / 2 + SLIDE; x <= right; x += SLIDE) out.push([x + w / 2, ideal.at[1]]);
  for (let x = ideal.at[0] - w / 2 - SLIDE; x >= left; x -= SLIDE) out.push([x + w / 2, ideal.at[1]]);
  return out;
}

/* The first spot that costs nothing, else the cheapest, earlier winning a tie.
   `costOf` is told the best so far, so it can stop adding as soon as it is
   past it. */
function cheapest(spots: number[][], costOf: (at: number[], low: number) => number): number[] {
  let best = spots[0], low = Infinity;
  for (const at of spots) {
    const c = costOf(at, low);
    if (c === 0) return at;
    if (c < low) { low = c; best = at; }
  }
  return best;
}

export function formatRefPillText(ref: CodeRef): string {
  const parts = ref.file.split(/[\\/]/);
  const base = parts[parts.length - 1] || ref.file;
  const start = ref.lines ? ref.lines[0] : ref.line;
  const end = ref.lines ? ref.lines[1] : ref.line;
  if (start == null) return base;
  return end != null && end !== start ? `${base}:${start}\u2013${end}` : `${base}:${start}`;
}

function refPillSize(ref: CodeRef): { w: number, h: number } {
  const text = formatRefPillText(ref);
  // 10px monospace (~6.3px/char) + 14px horizontal padding + 2px border + small breathing room.
  return { w: Math.ceil(text.length * 6.3 + 20), h: 20 };
}

/* The pass. `planned` is what planEdges routed; `stepFor` says which number
   rides on an edge's tag, since the tag is as wide as the number and the words
   together. `hopsFor` is the tags an arrow carries, for the arrow that carries
   more than one (#113); each is placed on its own, against the others like
   anything else. Returns where every tag sits, keyed as the hop is, where
   every boundary's tab sits, every callout placement in the shape drawCallout
   takes, and every code-reference pill placement. */
export function planFloating({ planned, boxes, nodes = [], callouts = [], boundaries = [], stepFor = () => null, hopsFor, spans }: {
  planned: Route[],
  boxes: Record<string, Box>,
  nodes?: Node[],
  callouts?: Callout[],
  boundaries?: Boundary[],
  stepFor?: (r: Route) => number | null,
  hopsFor?: (r: Route) => Hop[],
  /* Where a remark's quoted words are on the drawing, asked once the tags are
     placed, since an arrow's words are only somewhere by then (#44). */
  spans?: (c: Callout, tags: Map<string, PlacedTag>) => Span | null,
}): { tags: Map<string, PlacedTag>, tabs: Map<string, PlacedTag>, callouts: CalloutPlace[], refs: Map<string, PlacedTag> } {
  const obs = obstacles(boxes, planned);
  /* A callout on an edge lands its ball on the line at a point fixed by the
     route, whichever side its words go, so that point is known before any tag
     is placed and a tag must keep off it: the ball is drawn on top, and it
     lands in the middle of a word. A callout on a node lands on the node's
     face, which a tag already keeps off. */
  for (const c of callouts || []) {
    const tip = target(c, boxes, planned, 'below');
    if (tip && tip.kind === 'edge')
      obs.solids.push({ what: `the ball of callout ${c.id || ''}`, rect: grow({ x: tip.x, y: tip.y, w: 0, h: 0 }, DOT + 1) });
  }

  /* A boundary's name rides a card on its wall, and the card slides along that
     wall until it is clear. It is placed before anything else floats: the name
     of an enclosure is structure, and a label riding an edge gives way to it
     rather than the other way round. */
  const tabs = new Map<string, PlacedTag>();
  for (const b of boundaries) {
    for (const [i, shape] of b.shapes.entries()) {
      const key = `${b.id}#${i}`;
      const { w, h } = tabSize(b.names?.[i] ?? b.label);
      const ideal = { at: [shape.x + 16 + w / 2, shape.y], w, h };
      const rect = (at: number[]): Rect => ({ x: at[0] - w / 2, y: at[1] - h / 2, w, h });
      const at = cheapest(tabSpots(shape, ideal), (at, low) => {
        const box = rect(at);
        let c = solidCost(grow(box, PAD / 2), obs.solids);
        if (c >= low) return c;
        /* A tab is painted under the edges, so a line that crosses it is drawn
           over the name rather than under it: it strikes the words through,
           which is worse than a pill laid across a line. */
        for (const wire of obs.wires) if (wireCuts(wire.pts, grow(box, -1))) c += WIRE;
        return c;
      });
      tabs.set(key, { key, at, w, h });
      obs.solids.push({ what: `the tab of ${b.id}`, rect: grow(rect(at), PAD / 2), float: true });
    }
  }

  const hops = hopsFor || ((r: Route): Hop[] => [{ key: r.key, label: r.e.label, step: stepFor(r) }]);
  /* An arrow carrying CASCADE hops or more is placed as one staircase rather
     than as pills each finding its own spot along the line (#213), so long as
     it runs across the board: one that runs down a column has its pills
     stacked along the line already, and keeps them there. */
  const across = (r: Route) => {
    const A = r.pts[0], B = r.pts[r.pts.length - 1];
    return !!A && !!B && Math.abs(B[0] - A[0]) >= Math.abs(B[1] - A[1]) && A[0] !== B[0];
  };
  type One = { r: Route, key: string, ideal: { at: number[], w: number, h: number, away: number, gutter?: boolean } };
  type Stack = { r: Route, stack: Hop[], ideal: { at: number[] } };
  const items: (One | Stack)[] = planned
    .flatMap((r): (One | Stack)[] => {
      const own = hops(r).filter(h => h.label || h.step != null);
      if (own.length >= CASCADE && across(r)) {
        const A = r.pts[0], B = r.pts[r.pts.length - 1];
        return [{ r, stack: own, ideal: { at: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2] } }];
      }
      return own.map(h => ({ r, key: h.key, ideal: tagBox(r, h.step, h.label, h.along ?? null) }));
    })
    .sort((p, q) => (p.ideal.at[0] - q.ideal.at[0]) || (p.ideal.at[1] - q.ideal.at[1]));

  const tags = new Map<string, PlacedTag>();
  for (const item of items) {
    if ('stack' in item) { placeStack(item.r, item.stack, obs, tags); continue; }
    const { r, key, ideal } = item;
    const { w, h } = ideal;
    const rect = (at: number[]): Rect => ({ x: at[0] - w / 2, y: at[1] - h / 2, w, h });
    /* A derivation step's pill lives in the left gutter on purpose (#224), not
       on top of its short vertical arrow, so standing off its own route is not
       a penalty. */
    if (ideal.gutter) {
      const spots = [ideal.at,
        [ideal.at[0], ideal.at[1] - (h + PAD)],
        [ideal.at[0], ideal.at[1] + (h + PAD)]];
      const at = cheapest(spots, (at, low) => {
        const box = rect(at);
        let c = solidCost(grow(box, PAD / 2), obs.solids);
        if (c >= low) return c;
        for (const wire of obs.wires) if (wire.key !== r.key && wireCuts(wire.pts, grow(box, -1))) c += WIRE;
        return c;
      });
      tags.set(key, { key, at, w, h, gutter: true });
      obs.solids.push({ what: `tag ${key}`, rect: grow(rect(at), PAD / 2), float: true });
      continue;
    }
    const at = cheapest(tagSpots(r, ideal), (at, low) => {
      const box = rect(at);
      let c = solidCost(grow(box, PAD / 2), obs.solids);
      if (c >= low) return c;
      /* A pill beside its line rather than on it is read as the label of
         whichever line is nearest, so another line as near as its own makes
         it ambiguous — which is worse than crossing that line from on top of
         its own. And a pill that has wandered off costs as much, every twenty
         pixels, as crossing a line. Touching, or a hair off, is free.

         A pill on its own line that another edge also travels is the same
         failure even when that other line only clips the pill: the two knees
         of a fan differ by a pixel once each end insets to its own ink, and a
         line a pixel off the test rect still reads as drawn through the word.
         The run into the target, which no other edge shares, then wins, and
         the label stays on the arrow it names. */
      const own = standOff(box, r.pts);
      const centre = [box.x + box.w / 2, box.y + box.h / 2];
      for (const wire of obs.wires) {
        if (wire.key === r.key) continue;
        if (wireCuts(wire.pts, grow(box, -1))) c += WIRE;
        /* Closer to the centre than the pill's own edge: the line is through
           the word, even if the shrunk test rect missed a clip of the rim. */
        else if (own === 0 && toLine(centre, wire.pts) < Math.min(box.w, box.h) / 2) c += WIRE;
        else if (own > 0 && standOff(box, wire.pts) <= own + NEAR) c += WIRE * 1.5;
      }
      return c + Math.max(0, own - TOUCH) * WIRE / 20;
    });
    tags.set(key, { key, at, w, h });
    obs.solids.push({ what: `tag ${key}`, rect: grow(rect(at), PAD / 2), float: true });
  }

  const calls: CalloutPlace[] = [];
  for (const c of callouts || []) {
    const options: CalloutPlace[] = calloutCandidates(c, boxes, planned, spans ? spans(c, tags) : null);
    if (!options.length) continue;
    let best = options[0], low = Infinity;
    for (const p of options) {
      let cost = solidCost(grow(p.box, TEXT_PAD), obs.solids);
      if (cost >= low) continue;
      cost += WIRE * onEdges(p, planned);
      /* A leader is drawn over everything, so one laid across a box strikes
         through it; across a pill or an arrowhead it is only one more line. */
      const lead = leaderNear(p);
      for (const s of obs.solids) {
        // marked words are inside the box they are on, so that box is not what the leader crosses
        if (p.tip.kind === 'span' && p.tip.x > s.rect.x && p.tip.x < s.rect.x + s.rect.w
          && p.tip.y > s.rect.y && p.tip.y < s.rect.y + s.rect.h) continue;
        if (lead.some(([x, y]) => x > s.rect.x && x < s.rect.x + s.rect.w && y > s.rect.y && y < s.rect.y + s.rect.h))
          cost += s.float || s.weight ? WIRE : SOLID;
      }
      /* Nor across the words of the box it points into: a leader that left from
         the middle line of a label would strike through the lines beneath it. */
      if (p.span) for (const r of p.span.avoid)
        if (leaderNear(p, 4).some(([x, y]) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h)) cost += SOLID;
      if (cost === 0) { best = p; break; }
      if (cost < low) { low = cost; best = p; }
    }
    calls.push(best);
    obs.solids.push({ what: `callout ${c.id || ''}`, rect: grow(best.box, PAD / 2), float: true });
  }

  /* Code-reference pills (#233) float last against every box, tab, tag,
     callout, wire, and previously placed ref pill so a long filename never
     covers another label on the drawing. Boards without refs do zero work. */
  const refs = new Map<string, PlacedTag>();
  const placeRef = (key: string, ref: CodeRef, spots: number[][], anchor: number[]): void => {
    const { w, h } = refPillSize(ref);
    const rect = (at: number[]): Rect => ({ x: at[0] - w / 2, y: at[1] - h / 2, w, h });
    const at = cheapest(spots, (cand, low) => {
      const box = rect(cand);
      let c = solidCost(grow(box, PAD / 2), obs.solids);
      if (c >= low) return c;
      for (const wire of obs.wires) if (wireCuts(wire.pts, grow(box, -1))) c += WIRE;
      return c + Math.hypot(cand[0] - anchor[0], cand[1] - anchor[1]) * 0.1;
    });
    refs.set(key, { key, at, w, h });
    obs.solids.push({ what: `ref ${key}`, rect: grow(rect(at), PAD / 2), float: true });
  };

  for (const n of nodes) {
    if (!n.ref) continue;
    const box = boxes[n.id];
    if (!box) continue;
    const { w, h } = refPillSize(n.ref);
    const belowY = box.y + box.h + h / 2 + 4;
    const aboveY = box.y - h / 2 - 4;
    const rightX = box.x + box.w - w / 2;
    const midX = box.x + box.w / 2;
    const leftX = box.x + w / 2;
    const spots: number[][] = [
      [rightX, belowY],
      [midX, belowY],
      [leftX, belowY],
      [rightX, aboveY],
      [midX, aboveY],
      [leftX, aboveY],
      [rightX, belowY + h + 6],
      [midX, belowY + h + 6],
      [rightX, aboveY - h - 6],
      [midX, aboveY - h - 6],
      [box.x + box.w + w / 2 + 6, box.y + box.h - h / 2],
      [box.x - w / 2 - 6, box.y + box.h - h / 2],
    ];
    placeRef(`node:${n.id}`, n.ref, spots, [rightX, belowY]);
  }

  for (const r of planned) {
    if (!r.e.ref) continue;
    const { w, h } = refPillSize(r.e.ref);
    const tag = tags.get(r.key);
    let ax: number, ay: number, tw = 0, th = 0;
    if (tag) {
      ax = tag.at[0]; ay = tag.at[1]; tw = tag.w; th = tag.h;
    } else if (r.pts.length >= 2) {
      const mid = r.pts[Math.floor(r.pts.length / 2)];
      const prev = r.pts[Math.floor(r.pts.length / 2) - 1];
      ax = (prev[0] + mid[0]) / 2;
      ay = (prev[1] + mid[1]) / 2;
    } else {
      continue;
    }
    const stepY = h + 6;
    const above = ay - th / 2 - h / 2 - 4;
    const below = ay + th / 2 + h / 2 + 4;
    const spots: number[][] = [
      [ax, above],
      [ax, below],
      [ax + tw / 2 + w / 2 + 6, ay],
      [ax - tw / 2 - w / 2 - 6, ay],
    ];
    for (let ring = 1; ring <= 3; ring++) {
      const dx = Math.max(48, w / 2) * ring * 0.6;
      spots.push(
        [ax, above - stepY * ring],
        [ax, below + stepY * ring],
        [ax + dx, above],
        [ax - dx, above],
        [ax + dx, below],
        [ax - dx, below],
        [ax + dx, above - stepY * ring],
        [ax - dx, above - stepY * ring],
        [ax + dx, below + stepY * ring],
        [ax - dx, below + stepY * ring],
      );
    }
    if (r.pts.length >= 2) {
      for (const frac of [0.25, 0.5, 0.75]) {
        const idx = Math.min(r.pts.length - 1, Math.max(1, Math.floor(r.pts.length * frac)));
        const mx = (r.pts[idx - 1][0] + r.pts[idx][0]) / 2;
        const my = (r.pts[idx - 1][1] + r.pts[idx][1]) / 2;
        spots.push([mx, my + h / 2 + 6], [mx, my - h / 2 - 6]);
      }
    }
    placeRef(`edge:${r.key}`, r.e.ref, spots, [ax, ay]);
  }

  return { tags, tabs, callouts: calls, refs };
}
