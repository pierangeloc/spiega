/* ============================================================
   Following the step.

   Walking the flow lights a few boxes and dims the rest. That is enough when
   the whole board is on screen, and useless when it is not: the step you
   asked for can be lit two screens to the right, and the only signal you get
   is that everything you can see went dim.

   So the camera brings the lit boxes into view — but it is deliberately a
   reluctant camera, because an eager one is worse than none:

   - If the whole board is already in view, it does not move. Nothing is
     hidden, so there is nothing to bring into view, and a cut would only cost
     you the overview you chose.
   - If the lit boxes are already in view with room to spare, it does not move
     either. Consecutive steps usually share a neighbourhood, and a camera
     that re-centres on every step turns a walk into a slideshow.
   - It never zooms in. The zoom is the reader's; it pulls back only as far as
     it must to get the subject on screen, and no further.

   Everything here is arithmetic on rectangles, so it is testable without a
   browser — which is the point of it living outside the page.
   ============================================================ */

import { DEFAULT_PROFILE, type ReadingProfile } from '../render/reading.js';
import type { FlowStep } from './state.js';

export type Box = { x: number, y: number, w: number, h: number };
export type Bounds = { x0: number, y0: number, x1: number, y1: number };
export type View = { x: number, y: number, k: number };
export type Point = { x: number, y: number };
export type Size = { w: number, h: number };

/* The camera's share of the reading profile (#223): how much room it leaves,
   how much it forgives, and how far out it will go. The numbers live in
   src/render/reading.ts, with what each is for. */
export type CameraPolicy = Pick<ReadingProfile, 'pad' | 'spare' | 'holdSlack' | 'minPane' | 'minZoom'>;

export type FrameRequest = {
  subject: Box | null | undefined,
  canvas: Size,
  view: View,
  visible: Bounds,
  offset?: Point,
  /* Which numbers to frame by; the default profile's when absent. */
  policy?: CameraPolicy,
  /* Breathing room, replacing both the policy's `pad` and its `spare` — the one
     number they were before they were two. */
  pad?: number,
};

/* The bounding box of some boxes, in canvas coordinates. */
export function unionBox(boxes: Record<string, Box | undefined>, keys: Iterable<string>): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const k of keys) {
    const b = boxes[k];
    if (!b) continue;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  if (x0 === Infinity) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/* What a step lights: the nodes it names, plus both ends of its edge. The
   same rule render.js uses to decide what is lit, so the camera frames
   exactly what the eye is being pointed at. */
export function litKeys(step: FlowStep | undefined | null): string[] {
  if (!step) return [];
  const keys = new Set(step.lights || []);
  if (step.edge) {
    const [a, b] = String(step.edge).split('>');
    if (a) keys.add(a);
    if (b) keys.add(b);
  }
  return [...keys];
}

const inside = (r: Bounds, v: Bounds, pad = 0): boolean =>
  r.x0 >= v.x0 - pad && r.y0 >= v.y0 - pad && r.x1 <= v.x1 + pad && r.y1 <= v.y1 + pad;

/* Where the camera should go, or null for "stay where you are".

   `subject` and `offset` are canvas coordinates; `canvas` is the full canvas
   size; `visible` is the part of the stage a reader can actually see, in
   screen pixels — the steps bar sits over the bottom of it. */
export function frame({ subject, canvas, view, visible, offset = { x: 0, y: 0 }, policy = DEFAULT_PROFILE, pad: padded }: FrameRequest): View | null {
  if (!subject) return null;
  const pad = padded ?? policy.pad, spare = padded ?? policy.spare;
  const { w: W, h: H } = canvas;
  const availW = visible.x1 - visible.x0, availH = visible.y1 - visible.y0;
  if (availW < policy.minPane || availH < policy.minPane) return null;

  const screen = (b: Box, k: number): Bounds => ({
    x0: (b.x + offset.x) * k + view.x, y0: (b.y + offset.y) * k + view.y,
    x1: (b.x + b.w + offset.x) * k + view.x, y1: (b.y + b.h + offset.y) * k + view.y,
  });

  // the whole plan is on screen: hold it
  const whole: Bounds = { x0: view.x, y0: view.y, x1: view.x + W * view.k, y1: view.y + H * view.k };
  if (inside(whole, visible, policy.holdSlack)) return null;

  // the subject is on screen with room around it: hold that too
  if (inside(screen(subject, view.k), visible, -spare)) return null;

  // pull back only if it will not fit at the zoom the reader chose
  const k = Math.max(policy.minZoom, Math.min(view.k,
    (availW - pad * 2) / Math.max(1, subject.w),
    (availH - pad * 2) / Math.max(1, subject.h)));

  /* Centre the subject, but never past the canvas edge: a subject framed
     against empty paper reads as the edge of the world. When an axis fits
     entirely, centre the canvas on it instead. */
  const place = (total: number, a0: number, a1: number, centre: number): number => {
    const avail = a1 - a0;
    if (total * k <= avail) return a0 + (avail - total * k) / 2;
    return Math.min(a0, Math.max(a1 - total * k, a0 + avail / 2 - centre));
  };

  return {
    k,
    x: place(W, visible.x0, visible.x1, (subject.x + subject.w / 2 + offset.x) * k),
    y: place(H, visible.y0, visible.y1, (subject.y + subject.h / 2 + offset.y) * k),
  };
}

/* The view that shows the whole canvas: as large as fits the stage, never past
   1.25, centred, with a margin that is deeper at the bottom when a steps bar
   sits there. Null for a stage too small to fit sensibly, as mid-resize.

   It is the page's own fit, here rather than in the update function so that
   `spiega compare` frames a board by the same arithmetic the page does. The
   margins, the 1.25 and the 12 are not in the reading profile yet — they are
   fit policy, which #207 will decide — only the zoom floor is. */
export function fitView(canvas: Size, stage: Size, hasFlow: boolean, policy: CameraPolicy = DEFAULT_PROFILE): View | null {
  const W = Math.max(1, canvas.w);
  const H = Math.max(1, canvas.h);
  const aw = stage.w - 32;
  const ah = stage.h - (hasFlow ? 86 : 32);
  if (aw < 40 || ah < 40) return null;
  const k = Math.max(policy.minZoom, Math.min(1.25, aw / W, ah / H));
  return {
    k,
    x: (stage.w - W * k) / 2,
    y: Math.max(12, (ah - H * k) / 2),
  };
}
