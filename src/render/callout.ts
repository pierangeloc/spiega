/* ============================================================
   Callouts: a label joined to a point by a leader line.

   Every other label on this board is attached to the thing it names — inside
   a box, or riding on an edge. That leaves no way to say something *about* a
   thing without crowding it, so the caveat ends up either stuffed into an
   edge label ("gRPC, retried 3 times, then dead-lettered") or exiled to a
   margin note that points at nothing.

   This is the device a textbook figure uses for the same reason: the word
   sits in clear space and a thin line says what it is about.

   It deliberately takes no coordinates. `at` names something the board
   already knows — a node, or an edge as `from>to` — and a side says which way
   to put the label: one of the four faces, or one of the four corners. Position stays derived, which is most of why boards here
   do not come out a mess.
   ============================================================ */

import { roughLine, stroke, fill, text, waver, smooth, wrapText } from './ink.js';
import { INK, ACCENT, SHADOW, MUTED, EDGE_DIM } from './theme.js';
import { wireCuts, toLine } from './geom.js';
import type { Rect } from './geom.js';
import type { Pt } from './ink.js';
import type { Callout } from '@spiega/core';

const LEAD = 52;          // how far the label sits from the point
const LINE = 15;          // line height of the label
const CHAR = 6.6;         // advance at the label's size, for the box
export const DOT = 4;     // radius of the ball the leader ends in

/* The four faces keep the names boards already use. The corners are named the
   same way, and the compass letters are accepted for all eight because that is
   what people reach for; they are aliases and resolve to the long names. A
   diagonal is a unit vector like the rest, so LEAD is the same distance out
   whichever way a label goes. */
const D = Math.SQRT1_2;
const DIRS: Record<string, [number, number]> = {
  above: [0, -1], below: [0, 1], left: [-1, 0], right: [1, 0],
  'above-left': [-D, -D], 'above-right': [D, -D], 'below-left': [-D, D], 'below-right': [D, D],
};
const ALIASES: Record<string, string> = {
  n: 'above', s: 'below', e: 'right', w: 'left',
  nw: 'above-left', ne: 'above-right', sw: 'below-left', se: 'below-right',
};
export const sideName = (s: unknown): string | null => {
  const k = String(s);
  if (Object.hasOwn(DIRS, k)) return k;
  return Object.hasOwn(ALIASES, k) ? ALIASES[k] : null;
};

/* A box the way edges and targets see it: position and extent, nothing more. */
type Box = { x: number, y: number, w: number, h: number };

/* An edge route, as far as a callout needs it: its key and the polyline it
   drew. */
type Route = { key: string, pts: Pt[] };

/* Where a leader points, and what it points at. */
type Tip = { x: number, y: number, kind: string };

/* A callout once `place` has worked out where it goes: the words, the box they
   occupy, and where the leader lands. */
type Placed = {
  c: Callout, tip: Tip, side: string, lines: string[],
  w: number, h: number, cx: number, cy: number, box: Rect,
  /* A remark's lines, by what they are: the words it picked out lead, and what
     the board has to confess about where it landed closes. Both are drawn
     quieter than what the reader typed. */
  quoted: number, noted: number,
  /* The rectangles of the words a remark picked out, when they could be found on
     the drawing: the leader starts at them and they are marked. Absent, the
     words lead the remark as a line of its own. */
  span: Span | null,
};

/* The words a remark picked out, on the drawing: the rectangles to mark, and all
   the other lettering of the box or tag they are in, which the leader must not be
   drawn across on its way in. */
export type Span = { rects: Rect[], avoid: Rect[] };

/* Where the leader points, and from which direction. A node is aimed at the
   middle of one of its sides; an edge at the middle of its longest segment,
   offset from the middle, where its own label already sits. */
export function target(c: Callout, boxes: Record<string, Box>, planned: Route[], side: string): Tip | null {
  const at = String(c.at || '');

  const r = planned.find(p => p.key === at);
  if (r && r.pts && r.pts.length > 1) {
    let best = 0, bestLen = -1;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [p, q] = [r.pts[i], r.pts[i + 1]];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (l > bestLen) { bestLen = l; best = i; }
    }
    /* Not the middle: the middle of the longest segment is exactly where the
       edge's own label sits, so aiming there put the leader line through the
       tag it was meant to annotate. A third of the way along clears it on a
       long run; on a short hop between neighbouring columns the tag is nearly
       as wide as the segment, so the aim moves nearer the start. */
    const [p, q] = [r.pts[best], r.pts[best + 1]];
    const t = bestLen > 220 ? 0.3 : 0.18;
    return { x: p[0] + (q[0] - p[0]) * t, y: p[1] + (q[1] - p[1]) * t, kind: 'edge' };
  }

  const b = boxes[at];
  if (!b) return null;
  /* Where on the box: the middle of the face it faces, or for a diagonal the
     corner it faces. */
  const [dx, dy] = DIRS[side];
  return {
    x: dx < 0 ? b.x : dx > 0 ? b.x + b.w : b.x + b.w / 2,
    y: dy < 0 ? b.y : dy > 0 ? b.y + b.h : b.y + b.h / 2,
    kind: 'node',
  };
}

/* Where a leader lands on marked words: the face of the span that the words
   of the remark are on, so the line comes to the words and not to the box round
   them. The underline sits a hair below the span, and a leader from below meets
   it there. */
function spanTip(span: Rect[], side: string): Tip {
  const [dx, dy] = DIRS[side];
  const r = dy > 0 ? span[span.length - 1] : span[0];
  return {
    x: dx < 0 ? r.x : dx > 0 ? r.x + r.w : r.x + r.w / 2,
    y: dy < 0 ? r.y : dy > 0 ? r.y + r.h + UNDER : r.y + r.h / 2,
    kind: 'span',
  };
}
const UNDER = 2;         // how far below the words the underline is drawn

/* Where one side puts a callout: its target, its text, and the box the text
   occupies. The words sit so that their nearest point is LEAD from the target,
   on a face or a corner alike. `slide` moves them along a face, so the leader
   comes in on a slant instead of straight. */
function place(c: Callout, boxes: Record<string, Box>, planned: Route[], side: string, slide = 0, lead = LEAD, span: Span | null = null): Placed | null {
  const tip = span ? spanTip(span.rects, side) : target(c, boxes, planned, side);
  if (!tip) return null;

  /* A callout is the agent's aside and is cut off at four lines; a remark is
     what a person typed and is never cut off. The quote it picked out leads, and
     whatever the board has to confess about where it landed closes it. */
  const quoted = c.by === 'reader' && c.quote && !span ? wrapText(`\u201c${c.quote}\u201d`, c.wrap || 22, Infinity) : [];
  const noted = c.by === 'reader' && c.note ? wrapText(`(${c.note})`, c.wrap || 22, 3) : [];
  const lines = c.by === 'reader'
    ? [...quoted, ...wrapText(String(c.label || ''), c.wrap || 22, Infinity), ...noted]
    : wrapText(String(c.label || ''), c.wrap || 22, 4);
  const w = Math.max(...lines.map(l => l.length)) * CHAR;
  const h = lines.length * LINE;

  const dir = DIRS[side];
  const cx = tip.x + dir[0] * lead + Math.sign(dir[0]) * w / 2 + (dir[0] ? 0 : slide);
  const cy = tip.y + dir[1] * lead + Math.sign(dir[1]) * h / 2 + (dir[0] ? slide : 0);

  return {
    c, tip, side, lines, w, h, cx, cy, quoted: quoted.length, noted: noted.length, span,
    box: { x: cx - w / 2, y: cy - h / 2, w, h },
  };
}

/* The three points the leader is drawn through: out of the text block nearest
   the point, bowed a little in the middle, and into the point. */
function leaderPts(p: Placed): Pt[] {
  const { tip, cx, cy, h, side } = p;
  const dir = DIRS[side].map(v => -Math.sign(v));
  const from = [cx + dir[0] * (p.w / 2 + 6), cy + dir[1] * (h / 2 + 6)];
  /* The bow is across the line, whichever way it runs. */
  const bow = dir[0] && dir[1] ? [dir[1] * 7 * D, -dir[0] * 7 * D] : [dir[1] * 7, dir[0] * 7];
  const mid = [(from[0] + tip.x) / 2 + bow[0], (from[1] + tip.y) / 2 + bow[1]];
  return [from, mid, [tip.x, tip.y]];
}

/* Walk a polyline in steps of about `step`, yielding the points on it. */
function* along(pts: Pt[], step = 3): Generator<Pt> {
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 0; k <= n; k++) yield [x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n];
  }
}

export const TEXT_PAD = 4;   // how near a routed line may come to the words
const LEAD_CLEAR = 6;     // how near one may run beside the leader
const TIP_SKIP = 18;      // the leader ends where a node's own edges begin, so its last stretch is exempt

/* How many routed lines this placement sits on. Both halves are asked,
   because the words and the leader are separate ways to be read as part of an
   edge: a line through a word, and a leader that runs alongside a line of
   another meaning down the same corridor. A line through the words counts
   whole. A leader is only mistaken for a line it runs beside, not one it cuts
   straight across, so it counts by how far it runs within reach of one, up to
   a whole line for LEAD_RUN of it. A leader necessarily meets the thing it
   points at, and a node's own edges start a few pixels from its side, so the
   last stretch before the point is not held against it. */
const LEAD_RUN = 40;
export function onEdges(p: Placed, planned: Route[]): number {
  const { x, y, w, h } = p.box;
  const words = { x: x - TEXT_PAD, y: y - TEXT_PAD, w: w + TEXT_PAD * 2, h: h + TEXT_PAD * 2 };
  const near = leaderNear(p);
  let n = 0;
  for (const r of planned) {
    if (!r.pts || r.pts.length < 2) continue;
    if (wireCuts(r.pts, words)) { n++; continue; }
    // the leader is sampled every 2px, so each sample near the line is 2px of it
    const run = near.filter(q => toLine(q, r.pts) < LEAD_CLEAR).length * 2;
    n += Math.min(1, run / LEAD_RUN);
  }
  return n;
}

/* The points of the leader that are held to anything: all of it but the last
   stretch into the point, which is where a node's own edges begin. */
export function leaderNear(p: Placed, skip = TIP_SKIP): Pt[] {
  return [...along(leaderPts(p), 2)].filter(([px, py]) => Math.hypot(px - p.tip.x, py - p.tip.y) > skip);
}

/* The order sides are tried in when the one asked for is not clear. It is
   fixed and does not depend on the other callouts, so adding one does not move
   the rest: the four faces in the order below, above, right, left, then the
   four corners in the order below-right, below-left, above-right, above-left. */
const SIDES = ['below', 'above', 'right', 'left', 'below-right', 'below-left', 'above-right', 'above-left'];

/* A node with an edge leaving the very side a callout is aimed at has no clear
   straight way in: the leader and the edge start at the same point and run the
   same way. When no side is clear straight, the words slide along theirs, so
   the leader leaves on a slant, away from the line. Every side is tried
   straight before any is tried slid. */
const SLIDES = [0, 40, -40];

/* A callout aimed into a crowd — a fan of edges through one corridor — has
   nowhere clear at arm's length on any side. Nearly as far again, and so out
   past the crowd, is tried before giving up and printing over it; every place
   at the usual distance is tried first. */
const REACH = [LEAD, LEAD * 1.9];

/* Every place a callout could go, best first: the side asked for, then every
   other side straight, then slid, then all of that again further out. The
   side asked for is a preference, not a command; which of these is taken is
   decided with everything else that floats on the board, in
   render/floating.js. An empty list means the callout points at nothing that
   is drawn. */
export function calloutCandidates(c: Callout, boxes: Record<string, Box>, planned: Route[], span: Span | null = null): Placed[] {
  const side = sideName(c.side) || 'below';
  const asked = place(c, boxes, planned, side, 0, LEAD, span);
  if (!asked) return [];
  const out = [asked];
  for (const lead of REACH)
    for (const slide of SLIDES) {
      for (const s of [side, ...SIDES.filter(s => s !== side)]) {
        if (s === side && !slide && lead === LEAD) continue;
        if (slide && DIRS[s][0] && DIRS[s][1]) continue;   // a corner is already on a slant
        const p = place(c, boxes, planned, s, slide, lead, span);
        if (p) out.push(p);
      }
    }
  return out;
}

/* Some words marked in the reader's pen: a wash over them, so the lettering
   stays legible through it, and a hand-drawn underline. One of each per line the
   words wrap over. */
function marked(span: Rect[], seed: number): string {
  return span.map((r, i) => {
    const pad = 1.5;
    const wash = `M${(r.x - pad).toFixed(1)} ${(r.y - 1).toFixed(1)}h${(r.w + pad * 2).toFixed(1)}v${(r.h + 2).toFixed(1)}h${(-r.w - pad * 2).toFixed(1)}z`;
    return fill(wash, SHADOW, { opacity: 0.18 }) +
      stroke(roughLine([r.x - pad, r.y + r.h + UNDER], [r.x + r.w + pad, r.y + r.h + UNDER], { seed: seed + i, amp: 0.8, step: 14 }),
        { w: 2, color: SHADOW });
  }).join('');
}

/* A leader line, a dot where it lands, and the words. The mark is a ball
   because a ball has no direction: the wedge it replaced was one fixed shape,
   so it pointed the same way whichever side the leader came from, and on most
   of them it read as an arrowhead aimed the wrong way.

   The line wavers like every other line on the board, and it is the accent
   colour: a callout is an aside, and it should be findable without being
   mistaken for part of the structure. */
export function drawCallout(p: Placed, { state = 'idle' }: { state?: string } = {}): string {
  const { tip, lines, cx, cy, h } = p;
  const seed = (p.c.id || '').split('').reduce((a, ch) => a + ch.charCodeAt(0), 7);

  const lead = waver(leaderPts(p), { seed, amp: 1.1, step: 9 });

  const dim = state === 'dim' ? EDGE_DIM : 1;
  const top = cy - h / 2 + 11;

  /* A remark is the reader's, drawn in a different pen: blue where the agent's
     asides are the accent, with a dashed leader, and it is the reader's own
     words that are lettered in full ink. It is never dimmed by the step that is
     lit — it is a reply to the explanation, not part of it. The group is marked
     `data-remark` rather than `data-callout`, so the audit that tells an agent
     what its drawing came out like does not blame it for what somebody wrote. */
  const reader = p.c.by === 'reader';
  const pen = reader ? SHADOW : ACCENT;
  const mark = reader ? `data-remark="${p.c.id}"` : `data-callout="${p.c.id}"`;
  const lit = reader ? 1 : dim;
  const said = lines.length - p.noted;

  return `<g ${mark} opacity="${lit}">` +
    (p.span ? marked(p.span.rects, seed) : '') +
    stroke(smooth(lead, false), { w: 1.5, color: pen, ...(reader ? { dash: '6 4' } : {}) }) +
    // the marked words are what the leader points at; a ball would be a second mark on them
    (p.span ? '' : fill(`M${(tip.x - DOT).toFixed(1)} ${tip.y.toFixed(1)} a${DOT} ${DOT} 0 1 0 ${DOT * 2} 0 a${DOT} ${DOT} 0 1 0 ${-DOT * 2} 0z`, pen)) +
    lines.map((ln, i) => {
      const aside = reader && (i < p.quoted || i >= said);
      return text(cx, top + i * LINE, ln, {
        size: 11.5, color: aside ? MUTED : reader ? SHADOW : INK, weight: aside ? 500 : 600, spacing: 0.02,
      });
    }).join('') +
    `</g>`;
}
