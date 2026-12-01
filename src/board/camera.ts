/* ============================================================
   Following the step.

   Walking the flow lights a few boxes and dims the rest. That is enough when
   the whole board is on screen and readable, and useless when it is not: the
   step you asked for can be lit two screens to the right, or shrunk with a
   wide board until its lettering is too small to read.

   So the camera frames the lit boxes — but it is deliberately a reluctant
   camera, because an eager one is worse than none:

   - If the whole board is already in view and readable at or above the label
     target (or zooming in could not bring the lit boxes any closer to it), it
     does not move. Nothing is hidden and nothing would grow, so a cut would
     only cost you the overview.
   - If the lit boxes are already in view at or above the label target with
     room to spare, it does not move either. Consecutive steps usually share a
     neighbourhood, and a camera that re-centres on every step turns a walk
     into a slideshow.
   - It never zooms in on a view the reader set, within the current step. On a
     step change, Follow takes over again: it zooms in to bring the lit boxes'
     labels to the reading profile's target (capped at what fits the subject
     with `pad`, and never below `textFloor` unless even the floor cannot fit),
     and pulls back only as far as it must when a reader was zoomed closer.

   Everything here is arithmetic on rectangles, so it is testable without a
   browser — which is the point of it living outside the page.
   ============================================================ */

import { NODE_TITLE_SIZE } from '../render/ink.js';
import { DEFAULT_PROFILE, fitScale, type ReadingProfile } from '../render/reading.js';
import type { FlowStep } from './state.js';

export type Box = { x: number, y: number, w: number, h: number };
export type Bounds = { x0: number, y0: number, x1: number, y1: number };
export type View = { x: number, y: number, k: number };
export type Point = { x: number, y: number };
export type Size = { w: number, h: number };

/* The camera's share of the reading profile (#223, #207): how big lit labels
   should land, how much room it leaves, how much it forgives, and the fit
   margins and zoom bounds. The numbers live in src/render/reading.ts, with
   what each is for. */
export type CameraPolicy = Pick<
  ReadingProfile,
  'textFloor' | 'textTarget' | 'pad' | 'spare' | 'holdSlack' | 'minPane' | 'minZoom'
  | 'fitMargin' | 'fitStepsMargin' | 'fitMaxZoom' | 'fitTopInset'
>;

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

const EPS = 1e-6;
const inside = (r: Bounds, v: Bounds, pad = 0): boolean =>
  r.x0 >= v.x0 - pad - EPS && r.y0 >= v.y0 - pad - EPS
  && r.x1 <= v.x1 + pad + EPS && r.y1 <= v.y1 + pad + EPS;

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

  /* Follow aims to put the lit boxes' labels at `textTarget` (and never under
     `textFloor`), capped at what fits the subject in `visible` with `pad`. If
     even the floor cannot fit, it shows the subject as large as fits. A reader
     already zoomed past target keeps their zoom when the subject fits at it. */
  const targetK = Math.max(policy.textTarget, policy.textFloor) / NODE_TITLE_SIZE;
  const fitK = Math.min(
    (availW - pad * 2) / Math.max(1, subject.w),
    (availH - pad * 2) / Math.max(1, subject.h),
  );
  const k = Math.max(policy.minZoom, Math.min(Math.max(view.k, targetK), fitK));

  /* Hold still when the whole board or the lit subject is already in view
     (with `spare` room) and zooming in would not bring it any closer to the
     label target — no re-centring on consecutive steps in the same view. */
  const whole: Bounds = { x0: view.x, y0: view.y, x1: view.x + W * view.k, y1: view.y + H * view.k };
  if (k <= view.k + EPS && (inside(whole, visible, policy.holdSlack) || inside(screen(subject, view.k), visible, -spare))) {
    return null;
  }

  /* Centre the subject, but never past the canvas edge: a subject framed
     against empty paper reads as the edge of the world. When an axis fits
     entirely, centre the canvas on it instead. */
  const place = (total: number, a0: number, a1: number, centre: number): number => {
    const avail = a1 - a0;
    if (total * k <= avail) return a0 + (avail - total * k) / 2;
    return Math.min(a0, Math.max(a1 - total * k, a0 + avail / 2 - centre));
  };

  const next: View = {
    k,
    x: place(W, visible.x0, visible.x1, (subject.x + subject.w / 2 + offset.x) * k),
    y: place(H, visible.y0, visible.y1, (subject.y + subject.h / 2 + offset.y) * k),
  };
  if (Math.abs(next.k - view.k) <= EPS && Math.abs(next.x - view.x) <= 0.5 && Math.abs(next.y - view.y) <= 0.5) {
    return null;
  }
  return next;
}

/* The view that shows the whole canvas: as large as fits the stage, never past
   `fitMaxZoom`, centred, with a margin that is deeper at the bottom when a
   steps bar sits there. Null for a stage too small to fit sensibly, as
   mid-resize.

   It is the page's own fit, here rather than in the update function so that
   `spiega compare` frames a board by the same arithmetic the page does; the
   scale itself is shared with `smallText` through `fitScale` in reading.ts so
   the audit and the page cannot disagree (#207). */
export function fitView(canvas: Size, stage: Size, hasFlow: boolean, policy: CameraPolicy = DEFAULT_PROFILE): View | null {
  const k = fitScale(canvas, stage, hasFlow, policy);
  if (k === null) return null;
  const W = Math.max(1, canvas.w);
  const H = Math.max(1, canvas.h);
  const ah = stage.h - (hasFlow ? policy.fitStepsMargin : policy.fitMargin);
  return {
    k,
    x: (stage.w - W * k) / 2,
    y: Math.max(policy.fitTopInset, (ah - H * k) / 2),
  };
}
