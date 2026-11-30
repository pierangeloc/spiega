/* ============================================================
   spiega compare — one board, framed under several reading profiles (#223).

   Whether a board reads is decided by numbers nobody can judge from a number:
   12 against 13 is a thing to look at. The by-eye test that set the floor was
   a throwaway page, one copy of the board per size inside a frame the size of
   the screen. This is that page, made repeatable on any board and any set of
   profiles: one static HTML file, no script, no server.

   Each panel is the board as the page would frame it — `fitView`, the page's
   own arithmetic, over a stage the size of the viewport — under one profile,
   with what that costs: how big the lettering lands, and whether it clears the
   profile's floors. Panels are stacked and drawn 1:1, so a reader at 100%
   browser zoom judges the size they will really see, and the numbers printed
   are the ones on screen.

   Pure: a board and some names in, a string out. The command reads the spec
   and writes the file. Browser-safe like the rest of src/board, which costs
   nothing here and keeps the lint rule one rule.
   ============================================================ */

import { usualSizes } from '../render/audit.js';
import { renderSVG } from '../render/render.js';
import { INK, MONO, MUTED, PANEL, PAPER, ACCENT } from '../render/theme.js';
import { PROFILES, knownProfile, profileNames, type ReadingProfile } from '../render/reading.js';
import { fitView } from './camera.js';
import type { Board } from './state.js';

/* The margin the live board draws with (STAGE_MARGIN in the page's
   drawing.ts), so a panel is the picture the page would have shown. */
const MARGIN = 18;

export type Viewport = { w: number, h: number };

export type Panel = {
  readonly name: string,
  readonly profile: ReadingProfile,
  readonly viewport: Viewport,
  /* How far the page's fit shrinks the board in this viewport. */
  readonly k: number,
  /* Where the lettering lands on screen; null for a kind the board has none of. */
  readonly labelPx: number | null,
  readonly subPx: number | null,
  /* Whether the whole board is in view, which the page's fit always arranges
     unless the pane is too small to fit anything in. */
  readonly inView: boolean,
  /* Whether every kind of lettering clears its floor. */
  readonly reads: boolean,
  /* The pane the board would need for its labels to land on the floor. */
  readonly needs: Viewport | null,
  readonly view: { x: number, y: number } | null,
};

export type Comparison = {
  readonly width: number,
  readonly height: number,
  readonly svg: string,
  readonly panels: readonly Panel[],
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

/* The panels for a board under each named profile. A name this build has no
   preset for throws, naming the ones it has: a comparison with a panel quietly
   missing, or quietly using the defaults, would show two identical boards and
   nothing to say one was not what was asked for. */
export function compare(board: Board, names: readonly string[], viewport: Viewport | null = null): Comparison {
  for (const name of names) {
    if (!knownProfile(name)) throw new Error(`unknown reading profile "${name}": the profiles are ${profileNames().join(', ')}`);
  }
  const drawn = renderSVG(board, { margin: MARGIN, active: board.active, hand: false });
  const sizes = usualSizes(drawn.svg);
  const hasFlow = board.flow.length > 0;
  const panels = names.map((name): Panel => {
    const profile = PROFILES[name];
    const stage = viewport ?? { w: profile.viewW, h: profile.viewH };
    const view = fitView({ w: drawn.width, h: drawn.height }, stage, hasFlow, profile);
    const k = view?.k ?? 0;
    const labelPx = sizes.labels === null ? null : sizes.labels * k;
    const subPx = sizes.subs === null ? null : sizes.subs * k;
    const reads = view !== null
      && (labelPx === null || labelPx >= profile.textFloor)
      && (subPx === null || subPx >= profile.subFloor);
    // Scale at which each kind lands on its floor; the larger is what the board must be shown at.
    const want = Math.max(
      sizes.labels === null ? 0 : profile.textFloor / sizes.labels,
      sizes.subs === null ? 0 : profile.subFloor / sizes.subs,
    );
    return {
      name, profile, viewport: stage, k, labelPx, subPx, inView: view !== null, reads,
      needs: want > 0 ? {
        w: Math.ceil(drawn.width * want + profile.fitMargin),
        h: Math.ceil(drawn.height * want + (hasFlow ? profile.fitStepsMargin : profile.fitMargin)),
      } : null,
      view: view && { x: view.x, y: view.y },
    };
  });
  return { width: drawn.width, height: drawn.height, svg: drawn.svg, panels };
}

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const px = (n: number | null): string => (n === null ? 'none' : `${round1(n)} px`);

/* The page: one panel per profile, stacked, each at 1:1 — a CSS px on the board
   is a CSS px on the screen, so the sizes printed are the sizes in front of the
   reader. Shrinking the panels to share a row would make every one unreadable and
   the numbers a lie, and reading is the whole question. */
export function compareHTML(board: Board, names: readonly string[], viewport: Viewport | null = null): string {
  const { panels, svg, width, height } = compare(board, names, viewport);
  const cards = panels.map(p => {
    const verdict = !p.inView ? 'pane too small to fit the board'
      : p.reads ? 'fits, and reads'
        : `fits, under the floor`;
    const rows: [string, string][] = [
      ['viewport', `${p.viewport.w}×${p.viewport.h}`],
      ['board fits at', p.inView ? `${Math.round(p.k * 100)}%` : 'no'],
      ['box labels', `${px(p.labelPx)} (floor ${p.profile.textFloor})`],
      ['subs', `${px(p.subPx)} (floor ${p.profile.subFloor})`],
      ['needs a pane of', p.needs ? `${p.needs.w}×${p.needs.h}` : '—'],
    ];
    return `<section class="panel ${p.reads ? 'reads' : 'under'}">
  <h2>${esc(p.name)} <span class="verdict">${esc(verdict)}</span></h2>
  <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
  <div class="frame" style="width:${p.viewport.w}px;height:${p.viewport.h}px">
    ${p.view ? `<div class="pan" style="width:${width}px;height:${height}px;transform:translate(${round1(p.view.x)}px,${round1(p.view.y)}px) scale(${p.k})">${svg}</div>` : ''}
  </div>
</section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(board.title || 'Board')} · compare reading profiles</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;background:${PAPER};color:${INK};font:13px/1.5 ${MONO};padding:24px}
  h1{font-size:17px;letter-spacing:.02em;margin:0 0 4px;text-transform:uppercase}
  .note{color:${MUTED};font-size:11.5px;margin:0 0 20px;max-width:90ch}
  .zoom{display:inline-block;margin:0 0 20px;padding:3px 10px;border-radius:5px;font-size:12px;font-weight:700;
    color:${PAPER};background:${INK}}
  .panel{margin:0 0 32px}
  .panel h2{font-size:13px;letter-spacing:.1em;text-transform:uppercase;margin:0 0 6px}
  .verdict{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:9px;font-size:10.5px;
    letter-spacing:.06em;color:${PAPER};background:${INK}}
  .under .verdict{background:${ACCENT}}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:1px 14px;margin:0 0 10px;font-size:12px}
  dt{color:${MUTED}} dd{margin:0}
  /* The dashed frame is the window the board has to fit in; what pokes past it
     is overflow, and scrolls rather than being cut. No border: it would eat into
     the viewport's px. */
  .frame{outline:2px dashed ${ACCENT};outline-offset:0;background:${PANEL};position:relative;overflow-x:auto;overflow-y:hidden}
  .pan{position:absolute;left:0;top:0;transform-origin:0 0}
  .pan svg{display:block}
</style></head>
<body>
  <h1>${esc(board.title || 'Board')}</h1>
  <p class="zoom">Set browser zoom to 100% (⌘0); sizes are true only then.</p>
  <p class="note">The board as the page would frame it under each reading profile, each panel at 1:1 inside a dashed frame the size of its viewport. The pixel sizes printed are the sizes on screen.</p>
${cards}
</body></html>`;
}
