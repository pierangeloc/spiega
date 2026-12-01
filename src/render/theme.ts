/* ============================================================
   spiega theme — paper, ink, body colours, the hand filter.

   The palette and the hand-drawn filter follow Colorfigures / ISO-GLOW
   by April Zhu (MIT), itself built on iso-figure by Tolga Cohce (MIT).
   ============================================================ */

export const PAPER  = '#f2efe7';
export const PANEL  = '#f8f6f0';
export const INK    = '#231e16';
export const MUTED  = '#857d6e';
export const RULE   = '#ddd6c8';
export const SOFT   = '#ebe6da';
export const ACCENT = '#c2185b';
export const SHADOW = '#41538f';

/* Dimming opacity in step mode (#208). A whole-group `opacity="0.5"` washes
   dark ink and a saturated fill toward paper at the same rate, collapsing
   contrast below 3:1 on every filled body. Dimming the body separately from
   its lettering lets inactive shapes recede while every label and sub stays
   comfortably above 3:1 against its dimmed face. */
export const BODY_DIM = 0.48;
export const TEXT_DIM = 0.72;
export const EDGE_DIM = 0.55;

export type Body = { l: string, m: string, d: string };

/* Body colours. Each is a flat three-band material: no gradients, ever.
   l = the lit face, m = the thickness band under it, d = deep ink-tinted detail
   and sub lettering (chosen so both INK and d clear WCAG AA 4.5:1 on l). */
export const BODIES = {
  tomato:  { l: '#f28268', m: '#d4634a', d: '#3d160e' },
  mustard: { l: '#f4b829', m: '#d49c1f', d: '#423508' },
  ochre:   { l: '#f6d583', m: '#d9b259', d: '#45340b' },
  mint:    { l: '#96d6b3', m: '#71b693', d: '#193b2c' },
  cobalt:  { l: '#8cb0e6', m: '#678fc9', d: '#182542' },
  blush:   { l: '#f3a6bb', m: '#d8869c', d: '#471e2b' },
  slate:   { l: '#c4ccd8', m: '#9ea9bc', d: '#253042' },
  /* A field is a quiet thing and there are usually many of them on a board,
     so it takes its own warm neutral — `linen` reads right beside `paper`
     and `slate` in the table, sits in the same family, and does not share
     `slate` with the (much heavier) machinery palette. */
  linen:   { l: '#dcd8cf', m: '#c2bdb1', d: '#3b3730' },
  paper:   { l: '#f8f6f0', m: '#e3dfd2', d: '#524b40' },
} as const satisfies Record<string, Body>;

export type BodyName = keyof typeof BODIES;
export const BODY_NAMES: BodyName[] = Object.keys(BODIES) as BodyName[];

/* Body colour carries meaning on a board, so it is assigned by role, not at random.
   An agent that says nothing gets a sensible colour for the kind of thing it drew. */
export const BODY_FOR_KIND: Record<string, BodyName> = {
  client:    'paper',
  external:  'paper',
  gateway:   'mustard',
  service:   'ochre',
  datastore: 'mint',
  queue:     'slate',
  cache:     'blush',
  compute:   'cobalt',
  note:      'paper',
  formula:   'paper',
  /* A field is a quiet thing and there are usually many of them, so it takes
     the muted linen rather than one of the saturated colours: a column of
     fields is a list, not a set of components. */
  field:     'linen',
  // The neutral vocabulary keeps its own readings: green for an organism,
  // blue for a vessel, pink for a particle, yellow for a source.
  blob:      'mint',
  vessel:    'cobalt',
  particle:  'blush',
  source:    'mustard',
  boundary:  'slate',
};

export const bodyOf = (name?: string | null, kind = 'service'): Body =>
  (name && Object.hasOwn(BODIES, name) ? BODIES[name as BodyName] : undefined)
  || BODIES[BODY_FOR_KIND[kind] || 'ochre'];

export const MONO = `ui-monospace, "SF Mono", Menlo, Consolas, monospace`;

/* mix two hex colours, t = 0 gives a, t = 1 gives b */
export const mix = (a: string, b: string, t: number): string =>
  '#' + [1, 3, 5].map(i =>
    Math.round(parseInt(a.substr(i, 2), 16) * (1 - t) + parseInt(b.substr(i, 2), 16) * t)
      .toString(16).padStart(2, '0')).join('');

/* Composite `fg` at `alpha` over `bg` (sRGB hex), matching SVG Porter-Duff
   source-over. Used by contrast checks for dimmed shapes and text. */
export const composite = (fg: string, bg: string, alpha: number): string => mix(bg, fg, alpha);

/* WCAG 2.1 relative luminance and contrast ratio between two `#rrggbb` hex
   colours. Browser-safe so the audit and tests share one definition. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* The hand-drawn filter. Three things happen at once:
   a displacement map pushes every edge off true (the wobble), then two
   multiply-blended noise layers lay grain and blotting over the result, so
   flat fills read as ink on paper rather than as vector shapes.
   k scales with the viewBox so a big board wobbles as much as a small one. */
export const handFilter = (k = 1): string => `<filter id="hand" x="-4%" y="-4%" width="108%" height="108%" color-interpolation-filters="sRGB">
  <feTurbulence type="fractalNoise" baseFrequency="${(0.03 / k).toFixed(4)}" numOctaves="2" seed="4" result="warp"/>
  <feDisplacementMap in="SourceGraphic" in2="warp" scale="${(1.8 * k).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="wob"/>
  <feTurbulence type="fractalNoise" baseFrequency="${(0.9 / k).toFixed(4)}" numOctaves="3" seed="11" result="n1"/>
  <feColorMatrix in="n1" type="matrix" values=".26 0 0 0 .86  .26 0 0 0 .86  .26 0 0 0 .86  0 0 0 0 1" result="grain"/>
  <feTurbulence type="fractalNoise" baseFrequency="${(0.012 / k).toFixed(4)}" numOctaves="2" seed="7" result="n2"/>
  <feColorMatrix in="n2" type="matrix" values=".3 0 0 0 .87  .3 0 0 0 .87  .3 0 0 0 .87  0 0 0 0 1" result="blot"/>
  <feBlend in="wob" in2="grain" mode="multiply" result="g1"/>
  <feBlend in="g1" in2="blot" mode="multiply" result="g2"/>
  <feComposite in="g2" in2="wob" operator="in"/>
</filter>`;

/* The same fibrous noise the page background uses, as a data URI. */
export const paperTexture =
  `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='320' height='320'>` +
  `<filter id='p'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/>` +
  `<feColorMatrix values='0 0 0 0 .42  0 0 0 0 .39  0 0 0 0 .33  .14 0 0 0 0'/></filter>` +
  `<rect width='100%' height='100%' filter='url(%23p)'/></svg>")`;
