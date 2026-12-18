/* ============================================================
   What the reader said back (#44).

   A remark is a line of the transcript with a `by` on it: the person looking at
   the board answering the explanation, in the same array as the explanation so
   that a replay keeps what was said and what was drawn in the order they
   happened. Everything that reads `transcript` and means "what was said" has to
   step round these, and this is the one place that knows how.

   The other half of this file is about not losing a remark. A remark is aimed at
   a box, an arrow or a line of the script, and may pick out some of its words.
   Boards are redrawn, and a label that is amended can stop containing the words
   somebody objected to. Anchoring by character offset would break silently at
   that moment, which is the worst way for a remark to break; so the anchor is
   the words themselves, and when they stop matching the remark falls back to
   what they were in and *says that it did*. `standing` is that sentence.

   No `node:` imports, ever — the board page bundles this (see state.ts).
   ============================================================ */

import type { Board, Chapter, TranscriptLine } from './state.js';

type Surface = Board | Chapter;

/* Does this line belong to the person reading, not to the one explaining? The
   question every reader of `transcript` has to ask now that it holds both: the
   step walk, the narrator and the script listing all want the lines that were
   *said*. */
export const isRemark = (line: TranscriptLine): boolean => line.by === 'reader';

/* Words compared the way a person reads them: case and runs of whitespace do
   not matter, which is what lets a quote survive a label wrapped differently. */
const squash = (s: unknown): string => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

export const hasQuote = (words: string, quote: string): boolean => {
  const q = squash(quote);
  return q !== '' && squash(words).includes(q);
};

/* Everything a box or an arrow letters, as one string to look a quote up in, or
   null when the board has nothing of that name. An arrow is `from>to`, as a
   callout names it. */
export function wordsOf(surface: Surface, on: string): string | null {
  const node = surface.nodes.find(n => n.id === on);
  if (node) return [node.label, node.sub, ...(node.lines || [])].filter(Boolean).join(' ');
  const edge = surface.edges.find(e => `${e.from}>${e.to}` === on);
  if (edge) return [edge.label, ...(edge.then || []).map(s => s.label)].filter(Boolean).join(' ');
  return null;
}

/* The line of the script that holds a quote, nearest to `near`. The quote is the
   source of truth where it and a line number disagree: a number is what the
   person was looking at, and a quote is what they meant. */
export function lineHolding(surface: Surface, quote: string, near: number): number {
  let best = -1;
  surface.transcript.forEach((t, i) => {
    if (isRemark(t) || !hasQuote(t.text, quote)) return;
    if (best < 0 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  });
  return best;
}

/* Why a remark is not exactly where it was put, as a sentence the board can say,
   or null when it is. */
export function standing(surface: Surface, i: number): string | null {
  const r = surface.transcript[i];
  if (!r || !isRemark(r)) return null;
  if (r.on != null) {
    const words = wordsOf(surface, r.on);
    if (words == null) return `${r.on.includes('>') ? 'the arrow' : 'the box'} it was about is gone`;
    if (r.quote && !hasQuote(words, r.quote)) {
      return `those words are no longer there — it is about the whole ${r.on.includes('>') ? 'arrow' : 'box'}`;
    }
    return null;
  }
  const line = r.line == null ? undefined : surface.transcript[r.line];
  if (!line || isRemark(line)) return 'the line it was about is gone';
  if (r.quote && !hasQuote(line.text, r.quote)) return 'those words are not in that line — it is about the whole line';
  return null;
}

/* ---------- reading them back, for the agent ---------- */

export type Remark = {
  /** The chapter, numbered as the strip shows it. */
  chapter: number,
  /** The remark's own place in that chapter's script, counted from 1 as the rail shows them. */
  entry: number,
  at: number,
  text: string,
  /** What it is about, raw, as the op says it: a box id or `from>to`, or a line of the script counted from 1. One of the two. */
  on?: string,
  line?: number,
  quote?: string,
  /** The same, as a sentence. */
  about: string,
  /** Where the remark could not be put exactly, when it could not. */
  note: string | null,
};

const short = (s: string, n = 70): string => {
  const flat = String(s).replace(/\s+/g, ' ').trim();
  return flat.length > n ? flat.slice(0, n - 1) + '…' : flat;
};

/* Every remark still standing, oldest first. A chapter's remarks are indexed by
   that chapter's own script, which is why the chapter travels with each one. */
export function remarksOf(board: Board): Remark[] {
  const all: Remark[] = [];
  const surfaces: Surface[] = [...board.chapters, board];
  surfaces.forEach((s, c) => {
    s.transcript.forEach((r, i) => {
      if (!isRemark(r) || r.gone) return;
      const about = r.on != null
        ? `${r.on.includes('>') ? 'arrow' : 'box'} "${r.on}"`
        : `script line ${(r.line ?? 0) + 1}: "${short(s.transcript[r.line ?? -1]?.text ?? '')}"`;
      all.push({
        chapter: c + 1, entry: i + 1, at: r.at, text: r.text,
        ...(r.on != null ? { on: r.on } : { line: (r.line ?? 0) + 1 }),
        ...(r.quote ? { quote: r.quote } : {}), about, note: standing(s, i),
      });
    });
  });
  return all.sort((a, b) => a.at - b.at || a.chapter - b.chapter || a.entry - b.entry);
}

/* The same remark on two reads is the same remark: `at` is stamped when it
   lands, so a board cleared and drawn again does not collide with the old one. */
export const remarkKey = (r: Pick<Remark, 'chapter' | 'entry' | 'at'>): string => `${r.chapter}:${r.entry}:${r.at}`;

/* What the agent is told. Plain text, because it is read in a terminal. */
export function sayRemarks(remarks: Remark[], { all = false }: { all?: boolean } = {}): string {
  if (!remarks.length) return all ? 'the reader has not remarked on this board' : 'no new remarks from the reader';
  const n = remarks.length;
  const rows = remarks.map(r => {
    const words = r.quote ? ` about “${r.quote}”` : '';
    const lost = r.note ? ` (${r.note})` : '';
    return `chapter ${r.chapter}, line ${r.entry} — on ${r.about}${words}${lost}:\n  ${r.text.replace(/\n/g, '\n  ')}`;
  });
  return `${all ? '' : 'new: '}${n} remark${n === 1 ? '' : 's'} from the reader, oldest first.\n` +
    `${rows.join('\n')}\n` +
    'Answer in your next explanation, or with board_say. You cannot remove a remark; the reader can.';
}
