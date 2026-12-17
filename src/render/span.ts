/* ============================================================
   Where some quoted words are on a drawing (#44, Phase 1b).

   A remark may pick out some words of a box or an arrow's label — "three
   times", inside "retries three times" — and is drawn with those words marked
   and its leader starting at them, which is what makes "this term, not that
   one" a remark and not a vague wave at the whole box.

   Nothing in the drawing knows where a word is: every glyph letters its label
   its own way, and every arrow's label is laid by the placement pass. So the
   words are found the way the audit finds them — read back off the drawn
   lettering, as monospace advance plus letter-spacing — which is the same
   arithmetic the boxes are sized by (layout.ts) and cannot drift from the page,
   because both are reading the string the page shows.

   A quote that is not on the drawing, or is on it somewhere this cannot measure
   (a formula, which the page sets with KaTeX over an empty box), finds nothing,
   and the caller says the quote beside the remark instead. It is never guessed
   at: a mark in the wrong place is a claim nobody made.
   ============================================================ */

import type { Rect } from './geom.js';

/* The board's faces are all about 0.6 em wide, per character, before
   letter-spacing; the same number audit.ts measures by. */
const ADVANCE = 0.6;

/* One line of lettering as drawn: its words, the box it takes, and how far each
   character advances. `sub` is the small line under a box's label. */
export type Run = { text: string, rect: Rect, adv: number, sub: boolean };

const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (s: string, k: string): string | null => { const m = s.match(new RegExp(`\\b${k}="([^"]*)"`)); return m ? m[1] : null; };

/* Every `<text>` in a piece of drawing, in the order it was drawn, positioned
   through the translations of the groups it sits in. A note is also tilted by
   a degree or two, which is not followed: the span lands a few pixels off at
   the card's far edge, on a mark that is itself a hand's width. */
export function runsOf(svg: string): Run[] {
  const stack: { dx: number, dy: number }[] = [];
  const runs: Run[] = [];
  for (const m of svg.matchAll(/<(\/?)(g|text)\b((?:[^>"]|"[^"]*")*?)\/?>([^<]*)/g)) {
    const [, close, tag, attrs, body] = m;
    if (tag === 'g') {
      if (close) { stack.pop(); continue; }
      const t = (attr(attrs, 'transform') || '').match(/translate\(([-\d.]+)[ ,]+([-\d.]+)\)/);
      stack.push({ dx: t ? Number(t[1]) : 0, dy: t ? Number(t[2]) : 0 });
      continue;
    }
    if (close) continue;
    const dx = stack.reduce((s, g) => s + g.dx, 0), dy = stack.reduce((s, g) => s + g.dy, 0);
    const text = unescape(body);
    const size = Number(attr(attrs, 'font-size'));
    const adv = size * (ADVANCE + parseFloat(attr(attrs, 'letter-spacing') || '0'));
    const w = [...text].length * adv;
    const x = Number(attr(attrs, 'x')) + dx;
    const anchor = attr(attrs, 'text-anchor') || 'start';
    runs.push({
      text, adv, sub: /\bsub\b/.test(attr(attrs, 'class') || ''),
      rect: { x: anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x, y: Number(attr(attrs, 'y')) + dy - size * 0.75, w, h: size * 0.95 },
    });
  }
  return runs;
}

const squash = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/* The rectangles the quote covers: one, or one per line when the words wrap.
   A box's label and its sub are read as separate passages, since a quote that
   ran from one into the other would be two things said at once; within one,
   the lines are the words wrapped, so they join with the space they broke at. */
export function spanOf(runs: Run[], quote: string): Rect[] | null {
  const q = squash(quote);
  if (!q) return null;
  for (const sub of [false, true]) {
    const rs = runs.filter(r => r.sub === sub);
    const at = rs.map(r => r.text.toLowerCase()).join(' ').indexOf(q);
    if (at < 0) continue;
    const out: Rect[] = [];
    let start = 0;
    for (const r of rs) {
      const end = start + r.text.length;
      const a = Math.max(at, start), b = Math.min(at + q.length, end);
      if (b > a) out.push({ x: r.rect.x + (a - start) * r.adv, y: r.rect.y, w: (b - a) * r.adv, h: r.rect.h });
      start = end + 1;
    }
    if (out.length) return out;
  }
  return null;
}
