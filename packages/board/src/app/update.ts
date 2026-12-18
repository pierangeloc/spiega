/* ============================================================
   The pure state transition function: `(Model, Msg) => [Model, Cmd[]]`.

   No DOM, no React, no `speechSynthesis`, no timers, no `fetch`. All domain
   reasoning is delegated to the existing pure modules (`state`, `camera`,
   `map`, `script`, `tape`), and every side effect leaves as a `Cmd`.
   ============================================================ */

import { applyOps, emptyBoard, type Op } from '../../../../src/board/state.js';
import { fitView, frame, litKeys, unionBox, type View } from '../../../../src/board/camera.js';
import { isRemark } from '../../../../src/board/remarks.js';
import { clickNode, clickStep } from '../../../../src/board/script.js';
import { locate, nextRate, worthAnOutline } from '../../../../src/board/tape.js';
import type { Cmd } from './cmd.js';
import {
  chapterFromHash,
  clampRate,
  cloneBoard,
  canRemark,
  computeTape,
  currentSurface,
  FLOW_TICK_MS,
  MAX_ZOOM,
  MIN_ZOOM,
  narratorDrives,
  readingOf,
  replayEntries,
  visibleArea,
  type ChapterRef,
  type Model,
} from './model.js';
import type { Msg, SettleGated } from './msg.js';

export type UpdateResult = readonly [Model, readonly Cmd[]];

const noCmds = (model: Model): UpdateResult => [model, []];

function addChanged(list: readonly ChapterRef[], ref: ChapterRef): readonly ChapterRef[] {
  return list.includes(ref) ? list : [...list, ref];
}

function removeChanged(list: readonly ChapterRef[], ref: ChapterRef): readonly ChapterRef[] {
  return list.includes(ref) ? list.filter(x => x !== ref) : list;
}

/**
 * Compute the fit-to-stage view.
 * Returns `null` when the stage is too small to fit sensibly (e.g. mid-resize).
 */
function computeFitView(model: Model): View | null {
  const hasFlow = (currentSurface(model)?.flow.length ?? 0) > 0;
  return fitView(model.camera.canvas, model.camera.stage, hasFlow, readingOf(model).profile);
}

function withFit(model: Model, smooth: boolean): Model {
  const nextView = computeFitView(model);
  if (!nextView) {
    return {
      ...model,
      camera: { ...model.camera, owner: 'fit', smooth },
    };
  }
  return {
    ...model,
    camera: { ...model.camera, view: nextView, owner: 'fit', smooth },
  };
}

/**
 * Bring the active step's lit boxes into view when `following` is enabled,
 * using `camera.frame`. Claims ownership for `'follow'` even when the subject
 * is already in view at or above target, so new ops arriving mid-step never
 * refit over it; waits when stage or layout have not been measured yet so the
 * initial measurement can fit and then frame.
 */
function withFrameStep(model: Model, smooth = true): Model {
  if (!model.camera.following || model.replay.active || model.mapOpen) return model;
  const surface = currentSurface(model);
  if (!surface || surface.active == null) return model;
  const step = surface.flow[surface.active];
  if (!step) return model;
  /* A remark is a reply to the explanation and stays lit whatever step is, so
     one aimed at something this step lights belongs in its frame: a camera that
     frames the boxes and cuts the remark about them off at the edge has
     hidden the reader's own words from them. */
  const lit = litKeys(step);
  const remarks = surface.transcript.flatMap((r, i) =>
    (isRemark(r) && !r.gone && r.on != null && (lit.includes(r.on) || step.edge === r.on) ? [`remark-${i}`] : []));
  const subject = unionBox(model.camera.boxes, [...lit, ...remarks]);
  if (!subject || model.camera.stage.w <= 0 || model.camera.stage.h <= 0) return model;
  const nextView = frame({
    subject,
    canvas: {
      w: Math.max(1, model.camera.canvas.w),
      h: Math.max(1, model.camera.canvas.h),
    },
    view: model.camera.view,
    visible: visibleArea(model),
    offset: model.camera.offset,
    policy: readingOf(model).profile,
  });
  if (!nextView) {
    return {
      ...model,
      camera: { ...model.camera, owner: 'follow' },
    };
  }
  return {
    ...model,
    camera: {
      ...model.camera,
      view: nextView,
      owner: 'follow',
      smooth,
    },
  };
}

/**
 * Hand camera ownership on a step change (#207): back to Follow (if Follow is
 * on, fitting the overview when the step is cleared), or back to fit without
 * moving the camera (if Follow is off).
 */
function onStepChange(model: Model, smooth = true): Model {
  if (model.replay.active || model.mapOpen) return model;
  const active = currentSurface(model)?.active ?? null;
  if (!model.camera.following) {
    return model.camera.owner === 'fit'
      ? model
      : { ...model, camera: { ...model.camera, owner: 'fit' } };
  }
  if (active == null) return withFit(model, smooth);
  return withFrameStep(model, smooth);
}

/** Refresh `playback.tape` from the current model, preserving position where possible. */
function withLoadedTape(model: Model): UpdateResult {
  const prev = model.playback.tape;
  const next = computeTape(model);
  const tapeEnded = next.length > prev.length ? false : model.playback.tapeEnded;
  const tapeIndex = model.playback.tapeIndex >= next.length
    ? next.length - 1
    : model.playback.tapeIndex;
  let nextModel: Model = {
    ...model,
    playback: {
      ...model.playback,
      tape: next,
      tapeIndex,
      tapeEnded,
    },
  };
  const cmds: Cmd[] = [];
  if (narratorDrives(nextModel) && nextModel.playback.flowPlaying) {
    nextModel = {
      ...nextModel,
      playback: { ...nextModel.playback, flowPlaying: false },
    };
    cmds.push({ type: 'stopFlowTimer' });
  }
  return [nextModel, cmds];
}

function stopPlaybackCmds(model: Model): { model: Model, cmds: Cmd[] } {
  const cmds: Cmd[] = [];
  let playback = model.playback;
  // A voice preview can be speaking even before the tape has a playhead.
  if (playback.narratorAvailable || playback.tapePlaying || playback.tapeIndex >= 0 || playback.tapeEnded) {
    playback = { ...playback, tapePlaying: false, tapeIndex: -1, tapeEnded: false, wordOffset: null };
    cmds.push({ type: 'narratorStop' });
  }
  if (playback.flowPlaying) {
    playback = { ...playback, flowPlaying: false };
    cmds.push({ type: 'stopFlowTimer' });
  }
  return { model: { ...model, playback }, cmds };
}

/* An op for a chapter the reader is looking at. The live chapter takes it as it
   is; a finished one is amended, which is how anything is aimed at one. */
const aimed = (model: Model, op: Op): Op =>
  model.viewing == null ? op : { op: 'amend', chapter: model.viewing + 1, ops: [op] };

function focusStep(model: Model, step: number | null): UpdateResult {
  if (model.replay.active || !model.board) return noCmds(model);
  const prevActive = currentSurface(model)?.active ?? null;
  if (model.viewing === null) {
    if (model.exported) {
      const nextBoard = { ...model.board, active: step };
      const next: Model = { ...model, board: nextBoard };
      return noCmds(step !== prevActive ? onStepChange(next) : next);
    }
    return [model, [{ type: 'postOps', ops: [{ op: 'focus', step }] }]];
  }
  const next: Model = { ...model, chapterStep: step };
  return noCmds(step !== prevActive ? onStepChange(next) : next);
}

function manualFocus(model: Model, step: number | null): UpdateResult {
  if (model.replay.active || !model.board) return noCmds(model);
  if (!model.playback.tapePlaying || currentSurface(model)?.active === step) return focusStep(model, step);
  const stopped = stopPlaybackCmds(model);
  const [next, cmds] = focusStep(stopped.model, step);
  return [next, [...stopped.cmds, ...cmds]];
}

function selectChapter(model: Model, rawChapter: ChapterRef, keepTape = false): UpdateResult {
  if (model.replay.active) return noCmds(model);
  const chapter: ChapterRef = rawChapter != null && model.board?.chapters[rawChapter]
    ? rawChapter
    : null;
  const chapterStep = chapter == null
    ? null
    : (model.board?.chapters[chapter]?.active ?? null);

  let nextModel: Model = {
    ...model,
    viewing: chapter,
    chapterStep,
    mapOpen: false,
    codePeek: null,
    remarking: null,
    contextMenu: null,
    changed: removeChanged(model.changed, chapter),
  };

  const cmds: Cmd[] = [];
  if (!keepTape) {
    const stopped = stopPlaybackCmds({
      ...nextModel,
      playback: { ...nextModel.playback, tapeWhole: false },
    });
    nextModel = stopped.model;
    cmds.push(...stopped.cmds);
  }

  nextModel = withFit(nextModel, true);
  const [withTape, tapeCmds] = withLoadedTape(nextModel);
  cmds.push(...tapeCmds);
  cmds.push({ type: 'setHash', hash: chapter == null ? '' : `#${chapter + 1}` });
  return [withTape, cmds];
}

function openMap(model: Model, keepTape = false): UpdateResult {
  if (model.replay.active) return noCmds(model);
  let nextModel: Model = { ...model, mapOpen: true, codePeek: null, remarking: null, contextMenu: null };
  const cmds: Cmd[] = [];
  if (!keepTape) {
    const tapeWhole = worthAnOutline(model.board);
    const stopped = stopPlaybackCmds({
      ...nextModel,
      playback: { ...nextModel.playback, tapeWhole },
    });
    nextModel = stopped.model;
    cmds.push(...stopped.cmds);
  }
  const [withTape, tapeCmds] = withLoadedTape(nextModel);
  cmds.push(...tapeCmds);
  cmds.push({ type: 'setHash', hash: '#map' });
  return [withTape, cmds];
}

function applySectionStart(model: Model, index: number): UpdateResult {
  const section = model.playback.tape[index];
  if (!section) return noCmds(model);
  let nextModel: Model = {
    ...model,
    playback: { ...model.playback, tapeIndex: index, wordOffset: null },
  };
  const cmds: Cmd[] = [];
  if (section.kind === 'outline') {
    if (!nextModel.mapOpen) {
      const [m, c] = openMap(nextModel, true);
      nextModel = m;
      cmds.push(...c);
    }
  } else {
    const targetChapter = section.chapter ?? null;
    if (nextModel.mapOpen || targetChapter !== nextModel.viewing) {
      const [m, c] = selectChapter(nextModel, targetChapter, true);
      nextModel = m;
      cmds.push(...c);
    }
    if (section.step != null && currentSurface(nextModel)?.active !== section.step) {
      const [m, c] = focusStep(nextModel, section.step);
      nextModel = m;
      cmds.push(...c);
    }
  }
  return [nextModel, cmds];
}

function startNarrate(model: Model, from?: number): UpdateResult {
  if (model.replay.active) return noCmds(model);
  const { narratorAvailable, tape, tapeEnded, tapeIndex, rate, voice, flowPlaying } = model.playback;
  if (!narratorAvailable || !tape.length) return noCmds(model);
  const want = from ?? (tapeEnded || tapeIndex < 0 ? 0 : tapeIndex);
  const index = Math.max(0, Math.min(want, tape.length - 1));
  const cmds: Cmd[] = [];
  if (flowPlaying) cmds.push({ type: 'stopFlowTimer' });
  cmds.push({ type: 'narratorPlay', index, rate, voice });
  const nextModel: Model = {
    ...model,
    playback: {
      ...model.playback,
      tapePlaying: true,
      tapeIndex: index,
      tapeEnded: false,
      flowPlaying: false,
    },
  };
  return [nextModel, cmds];
}

function moveNarrate(model: Model, target: number): UpdateResult {
  if (model.replay.active) return noCmds(model);
  const { tape, tapePlaying } = model.playback;
  if (!tape.length) return noCmds(model);
  const k = Math.max(0, Math.min(target, tape.length - 1));
  if (tapePlaying) return startNarrate(model, k);
  const parked: Model = {
    ...model,
    playback: { ...model.playback, tapeIndex: k, tapeEnded: false },
  };
  return applySectionStart(parked, k);
}

function startReplay(model: Model): UpdateResult {
  const entries = replayEntries(model.board?.log ?? []);
  if (!entries.length) return noCmds(model);
  const stopped = stopPlaybackCmds({
    ...model,
    playback: { ...model.playback, tapeWhole: false },
  });
  const nextModel: Model = {
    ...stopped.model,
    viewing: null,
    chapterStep: null,
    mapOpen: false,
    changed: [],
    caption: null,
    camera: { ...stopped.model.camera, owner: 'fit' },
    replay: {
      active: true,
      board: emptyBoard(),
      chapterAt: null,
      entries,
      index: 0,
    },
  };
  return [nextModel, [...stopped.cmds, { type: 'scheduleReplayStep', delayMs: 400 }]];
}

function stopReplay(model: Model): UpdateResult {
  if (!model.replay.active) return noCmds(model);
  const base: Model = {
    ...model,
    caption: null,
    replay: {
      active: false,
      board: null,
      chapterAt: null,
      entries: [],
      index: 0,
    },
  };
  const fitted = withFit(base, true);
  const [withTape, tapeCmds] = withLoadedTape(fitted);
  return [withTape, [{ type: 'cancelReplay' }, ...tapeCmds]];
}

function stepReplay(model: Model): UpdateResult {
  if (!model.replay.active || !model.replay.board) return noCmds(model);
  const { entries, index } = model.replay;
  if (index >= entries.length) return stopReplay(model);

  const entry = entries[index];
  const nextBoard = cloneBoard(model.replay.board);
  applyOps(nextBoard, [entry]);

  let caption = model.caption;
  let chapterAt: number | null = null;
  let delayMs = 660;

  if (entry.op === 'say') {
    const text = typeof entry.text === 'string' ? entry.text : '';
    caption = { text, problem: false };
    delayMs = Math.min(4200, 850 + text.length * 26);
  } else if (entry.op === 'title') {
    delayMs = 200;
  } else if (entry.op === 'chapter') {
    caption = nextBoard.chapter ? { text: `**${nextBoard.chapter}**`, problem: false } : null;
    delayMs = nextBoard.chapter ? 1500 : 260;
  } else if (entry.op === 'amend') {
    const i = Number(entry.chapter) - 1;
    if (i >= 0 && i < nextBoard.chapters.length) {
      chapterAt = i;
      const name = nextBoard.chapters[i].title || 'the chapter before';
      caption = { text: `back to **${name}**`, problem: false };
      delayMs = 1200;
    }
  } else {
    caption = null;
  }

  const nextModel: Model = {
    ...model,
    caption,
    replay: {
      ...model.replay,
      board: nextBoard,
      chapterAt,
      index: index + 1,
    },
  };
  return [nextModel, [{ type: 'scheduleReplayStep', delayMs }]];
}

/* A live board with boxes on it, not yet settled and not
   mid-replay, is tidied by the server before a tape or a replay starts. A
   pause is not a start, so it never waits on the network. */
function needsSettle(model: Model, msg: SettleGated): boolean {
  const board = model.board;
  if (model.exported || !board || board.settled || !board.nodes.length || model.replay.active) return false;
  return !(msg.type === 'narrateToggle' && model.playback.tapePlaying);
}

const SETTLE_FAILED = 'spiega could not tidy this board — narration and replay have not started. Try again when the server is connected.';

function isGated(msg: Msg): msg is SettleGated {
  return msg.type === 'narrateToggle' || msg.type === 'narrateNext' || msg.type === 'narratePrev'
    || msg.type === 'replayToggle' || msg.type === 'replayStart';
}

export function update(model: Model, msg: Msg): UpdateResult {
  if (isGated(msg) && needsSettle(model, msg)) return [model, [{ type: 'settleBoard', then: msg }]];
  return transition(model, msg);
}

function transition(model: Model, msg: Msg): UpdateResult {
  switch (msg.type) {
    case 'settled': {
      let cmds: readonly Cmd[] = [];
      let next = model;
      // The stream may already have delivered the settled board; otherwise show
      // it before the tape starts, rather than speaking over the old arrangement.
      if (msg.board && msg.board.rev !== model.board?.rev) {
        [next, cmds] = transition(model, { type: 'stateReceived', board: msg.board });
      }
      const [after, more] = transition({ ...next, caption: null }, msg.then);
      return [after, [...cmds, ...more]];
    }

    case 'settleFailed':
      return noCmds({ ...model, caption: { text: SETTLE_FAILED, problem: true } });

    case 'boardTagged':
      return noCmds({ ...model, boardTag: msg.tag });

    case 'stateReceived': {
      const first = model.board === null;
      const prevActive = model.board?.active ?? null;
      const nextBoard = msg.board;

      let changed = model.changed;
      for (const n of msg.amended ?? []) {
        const i: ChapterRef = n - 1 < nextBoard.chapters.length ? n - 1 : null;
        if (i !== model.viewing) changed = addChanged(changed, i);
      }
      if (model.viewing != null && !first) {
        changed = addChanged(changed, null);
      }

      const viewingValid = model.viewing == null || Boolean(nextBoard.chapters[model.viewing]);
      const viewing = viewingValid ? model.viewing : null;
      const chapterStep = viewingValid ? model.chapterStep : null;

      if (model.replay.active) {
        return noCmds({ ...model, board: nextBoard, changed, viewing, chapterStep });
      }

      let nextModel: Model = {
        ...model,
        board: nextBoard,
        viewing,
        chapterStep,
        changed,
        link: model.exported ? 'idle' : 'live',
      };

      // First-arrival landing: a chapter hash wins; otherwise a multi-chapter
      // board opens on the map so a reader sees the whole before diving in.
      if (first) {
        const hashChapter = chapterFromHash(nextBoard, msg.hash);
        if (hashChapter != null) {
          return selectChapter(nextModel, hashChapter);
        }
        if (msg.hash === '#map' || (!msg.hash && nextBoard.chapters.length >= 2)) {
          return openMap(nextModel);
        }
        nextModel = {
          ...nextModel,
          camera: { ...nextModel.camera, owner: 'fit' },
        };
      }

      const active = currentSurface(nextModel)?.active ?? null;
      if (!nextModel.mapOpen && nextModel.camera.owner === 'fit' && (first || active == null)) {
        nextModel = withFit(nextModel, !first);
      }
      if (!nextModel.mapOpen && nextModel.viewing === null && nextBoard.active !== prevActive) {
        nextModel = onStepChange(nextModel, !first);
      }

      return withLoadedTape(nextModel);
    }

    case 'linkChanged':
      return noCmds({ ...model, link: msg.status });

    case 'savingChanged':
      return noCmds({ ...model, saving: msg.status });

    case 'focusStep':
      return manualFocus(model, msg.step);

    case 'stepNext': {
      const surface = currentSurface(model);
      const len = surface?.flow.length ?? 0;
      if (!len || model.replay.active) return noCmds(model);
      const next = surface?.active == null ? 0 : Math.min(len - 1, surface.active + 1);
      return manualFocus(model, next);
    }

    case 'stepPrev': {
      const surface = currentSurface(model);
      const len = surface?.flow.length ?? 0;
      if (!len || model.replay.active) return noCmds(model);
      const prev = Math.max(0, (surface?.active ?? 0) - 1);
      return manualFocus(model, prev);
    }

    case 'clickLine': {
      if (model.replay.active) return noCmds(model);
      const at = locate([...model.playback.tape], model.viewing, msg.line);
      if (model.playback.narratorAvailable && model.playback.tapePlaying) {
        return at >= 0 ? startNarrate(model, at) : noCmds(model);
      }
      let nextModel = model;
      const cmds: Cmd[] = [];
      if (msg.step != null) {
        const want = clickStep(currentSurface(model) ?? undefined, msg.step);
        if (want !== undefined) {
          const [m, c] = focusStep(nextModel, want);
          nextModel = m;
          cmds.push(...c);
        }
      }
      if (nextModel.playback.narratorAvailable && at >= 0) {
        nextModel = {
          ...nextModel,
          playback: { ...nextModel.playback, tapeIndex: at, tapeEnded: false },
        };
        cmds.push({ type: 'narratorPark', index: at });
      }
      return [nextModel, cmds];
    }

    case 'clickNode': {
      if (model.replay.active) return noCmds(model);
      if (model.remarkMode && canRemark(model)) {
        return noCmds({ ...model, remarking: { chapter: model.viewing, on: msg.nodeId }, remarkMode: false });
      }
      const surface = currentSurface(model);
      const want = clickNode(surface ?? undefined, msg.nodeId, surface?.active ?? null);
      if (want === undefined) return noCmds(model);
      return manualFocus(model, want);
    }

    case 'selectChapter':
      return selectChapter(model, msg.chapter, msg.keepTape);

    case 'openMap':
      return openMap(model, msg.keepTape);

    case 'closeMap':
      return selectChapter(model, model.viewing);

    case 'hashChanged': {
      if (msg.hash === '#map') return openMap(model);
      return selectChapter(model, chapterFromHash(model.board, msg.hash));
    }

    case 'toggleFollow': {
      const following = !model.camera.following;
      let nextModel: Model = {
        ...model,
        camera: { ...model.camera, following },
      };
      if (following) nextModel = withFrameStep(nextModel);
      return [nextModel, [{ type: 'persistFollow', following }]];
    }

    case 'fit':
      return noCmds(withFit(model, msg.smooth ?? false));

    case 'pan':
      return noCmds({
        ...model,
        camera: {
          ...model.camera,
          owner: 'reader',
          smooth: false,
          view: {
            ...model.camera.view,
            x: model.camera.view.x + msg.dx,
            y: model.camera.view.y + msg.dy,
          },
        },
      });

    case 'zoom': {
      const { view, stage } = model.camera;
      const cx = msg.origin?.x ?? stage.w / 2;
      const cy = msg.origin?.y ?? stage.h / 2;
      const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.k * msg.factor));
      const ratio = k / view.k;
      return noCmds({
        ...model,
        camera: {
          ...model.camera,
          owner: 'reader',
          smooth: msg.smooth ?? false,
          view: {
            k,
            x: cx - (cx - view.x) * ratio,
            y: cy - (cy - view.y) * ratio,
          },
        },
      });
    }

    case 'stageResized': {
      const wasUnmeasured = model.camera.stage.w === 0 || model.camera.stage.h === 0;
      const updated: Model = {
        ...model,
        camera: {
          ...model.camera,
          stage: msg.size,
          stepsBarHeight: msg.stepsBarHeight ?? model.camera.stepsBarHeight,
        },
      };
      if (updated.replay.active || updated.camera.owner !== 'fit') return noCmds(updated);
      const active = currentSurface(updated)?.active ?? null;
      if (active == null) return noCmds(withFit(updated, false));
      if (!wasUnmeasured) return noCmds(updated);
      const fitted = withFit(updated, false);
      return noCmds(updated.camera.following ? withFrameStep(fitted, false) : fitted);
    }

    case 'layoutMeasured': {
      const wasUnmeasured = model.camera.canvas.w === 0 || model.camera.canvas.h === 0;
      const updated: Model = {
        ...model,
        camera: {
          ...model.camera,
          canvas: msg.canvas,
          boxes: msg.boxes,
          offset: msg.offset,
        },
      };
      if (updated.replay.active || updated.camera.owner !== 'fit') return noCmds(updated);
      const active = currentSurface(updated)?.active ?? null;
      if (active == null) return noCmds(withFit(updated, false));
      if (!wasUnmeasured) return noCmds(updated);
      const fitted = withFit(updated, false);
      return noCmds(updated.camera.following ? withFrameStep(fitted, false) : fitted);
    }

    case 'narrateToggle': {
      if (model.playback.tapePlaying) {
        return [
          { ...model, playback: { ...model.playback, tapePlaying: false } },
          [{ type: 'narratorPause' }],
        ];
      }
      return startNarrate(model);
    }

    case 'narratePlay':
      return startNarrate(model, msg.index);

    case 'narratePause': {
      if (!model.playback.tapePlaying) return noCmds(model);
      return [
        { ...model, playback: { ...model.playback, tapePlaying: false } },
        [{ type: 'narratorPause' }],
      ];
    }

    case 'narrateNext':
      return moveNarrate(model, model.playback.tapeIndex + 1);

    case 'narratePrev':
      return moveNarrate(model, model.playback.tapeIndex - 1);

    case 'narrateRestart':
      return moveNarrate(model, model.playback.tapeIndex < 0 ? 0 : model.playback.tapeIndex);

    case 'narrateSectionStarted':
      return applySectionStart(model, msg.index);

    case 'narrateWord':
      if (!model.playback.tapePlaying || model.playback.tapeIndex !== msg.index) return noCmds(model);
      return noCmds({ ...model, playback: { ...model.playback, wordOffset: msg.offset } });

    case 'narrateSectionEnded': {
      if (msg.index !== model.playback.tapeIndex || !model.playback.tapePlaying) return noCmds(model);
      if (msg.index < model.playback.tape.length - 1) return noCmds({ ...model, playback: { ...model.playback, wordOffset: null } });
      const finished: Model = {
        ...model,
        playback: { ...model.playback, tapePlaying: false, tapeEnded: true, wordOffset: null },
      };
      if (model.playback.tape[0]?.kind === 'outline' && !model.mapOpen) {
        return openMap(finished, true);
      }
      return noCmds(finished);
    }

    case 'narrateStopped':
      return noCmds({
        ...model,
        playback: { ...model.playback, tapePlaying: false },
      });

    case 'cycleRate':
      return update(model, { type: 'setRate', rate: nextRate(model.playback.rate) });

    case 'setRate': {
      const rate = clampRate(msg.rate);
      return [
        { ...model, playback: { ...model.playback, rate } },
        [{ type: 'narratorSetRate', rate }],
      ];
    }

    case 'setVoice': {
      const nextModel: Model = {
        ...model,
        playback: { ...model.playback, voice: msg.name, tapePlaying: false },
      };
      return [
        nextModel,
        [
          { type: 'persistVoice', name: msg.name },
          { type: 'narratorSetVoice', name: msg.name },
          { type: 'narratorSample', name: msg.name, rate: model.playback.rate },
        ],
      ];
    }

    case 'voicesChanged':
      return noCmds({
        ...model,
        playback: {
          ...model.playback,
          voices: msg.voices,
          voice: msg.selected !== undefined ? msg.selected : model.playback.voice,
        },
      });

    case 'flowPlayToggle': {
      if (model.playback.flowPlaying) {
        return [
          { ...model, playback: { ...model.playback, flowPlaying: false } },
          [{ type: 'stopFlowTimer' }],
        ];
      }
      if (narratorDrives(model) || model.replay.active) return noCmds(model);
      const surface = currentSurface(model);
      const len = surface?.flow.length ?? 0;
      if (!len) return noCmds(model);
      const first = surface?.active == null || surface.active >= len - 1 ? 0 : surface.active + 1;
      const started: Model = {
        ...model,
        playback: { ...model.playback, flowPlaying: true },
      };
      const [focused, focusCmds] = focusStep(started, first);
      return [focused, [{ type: 'startFlowTimer', intervalMs: FLOW_TICK_MS }, ...focusCmds]];
    }

    case 'flowTick': {
      if (!model.playback.flowPlaying) return noCmds(model);
      const surface = currentSurface(model);
      const len = surface?.flow.length ?? 0;
      const next = (surface?.active ?? -1) + 1;
      if (next >= len) {
        return [
          { ...model, playback: { ...model.playback, flowPlaying: false } },
          [{ type: 'stopFlowTimer' }],
        ];
      }
      return focusStep(model, next);
    }

    case 'replayToggle':
      return model.replay.active ? stopReplay(model) : startReplay(model);

    case 'replayStart': {
      const base = model.replay.active ? stopReplay(model)[0] : model;
      return startReplay(base);
    }

    case 'replayStop':
      return stopReplay(model);

    case 'replayStep':
      return stepReplay(model);

    case 'keyDown': {
      const { key } = msg;
      if (model.playback.narratorAvailable) {
        if (key === ' ') return update(model, { type: 'narrateToggle' });
        if (key === 'ArrowDown') return update(model, { type: 'narrateNext' });
        if (key === 'ArrowUp') return update(model, { type: 'narratePrev' });
        if (key === 'r' && model.playback.tapePlaying) return update(model, { type: 'narrateRestart' });
        if (key === '[') return update(model, { type: 'setRate', rate: model.playback.rate - 0.1 });
        if (key === ']') return update(model, { type: 'setRate', rate: model.playback.rate + 0.1 });
      }
      if (key === '+' || key === '=') return update(model, { type: 'zoom', factor: 1.25, smooth: true });
      if (key === '-' || key === '_') return update(model, { type: 'zoom', factor: 1 / 1.25, smooth: true });
      if (key === '0' || key === 'f') return update(model, { type: 'fit', smooth: true });
      if (key === 'ArrowRight') return update(model, { type: 'stepNext' });
      if (key === 'ArrowLeft') return update(model, { type: 'stepPrev' });
      if (key === 'r') return update(model, { type: 'replayToggle' });
      if (key === 'm') {
        if (model.mapOpen) return update(model, { type: 'closeMap' });
        if (model.board?.chapters.length) return update(model, { type: 'openMap' });
        return noCmds(model);
      }
      if (key === 'Escape') {
        if (model.contextMenu) return noCmds({ ...model, contextMenu: null });
        if (model.remarking || model.remarkMode) return noCmds({ ...model, remarking: null, remarkMode: false });
        if (model.codePeek) return noCmds({ ...model, codePeek: null });
        if (model.exportMenuOpen) return noCmds({ ...model, exportMenuOpen: false });
        if (model.replay.active) return stopReplay(model);
        if (model.mapOpen) return update(model, { type: 'closeMap' });
        return manualFocus(model, null);
      }
      return noCmds(model);
    }

    case 'toggleRail': {
      const toggled: Model = { ...model, railOpen: !model.railOpen };
      return noCmds(toggled.camera.owner === 'fit' && currentSurface(toggled)?.active == null ? withFit(toggled, true) : toggled);
    }

    case 'toggleExportMenu':
      return noCmds({ ...model, exportMenuOpen: !model.exportMenuOpen, legendOpen: false });

    case 'closeExportMenu':
      return model.exportMenuOpen ? noCmds({ ...model, exportMenuOpen: false }) : noCmds(model);

    case 'toggleExportStripSnippets':
      return noCmds({ ...model, exportStripSnippets: !model.exportStripSnippets });

    case 'toggleLegend':
      return noCmds({ ...model, legendOpen: !model.legendOpen, exportMenuOpen: false });

    case 'openCodePeek': {
      const cur = model.codePeek;
      const same = cur != null && (
        cur.ref === msg.ref || (
          cur.ref.file === msg.ref.file &&
          cur.ref.line === msg.ref.line &&
          cur.ref.lines?.[0] === msg.ref.lines?.[0] &&
          cur.ref.lines?.[1] === msg.ref.lines?.[1] &&
          cur.label === msg.label
        )
      );
      return noCmds({
        ...model,
        codePeek: same ? null : { ref: msg.ref, label: msg.label },
        exportMenuOpen: false,
        legendOpen: false,
      });
    }

    case 'closeCodePeek':
      return model.codePeek ? noCmds({ ...model, codePeek: null }) : noCmds(model);

    case 'remarkStart': {
      if (!canRemark(model)) return noCmds(model);
      const quote = msg.quote?.trim();
      return noCmds({
        ...model, remarkMode: false, codePeek: null, contextMenu: null,
        remarking: { chapter: model.viewing, ...(msg.on != null ? { on: msg.on } : { line: msg.line }), ...(quote ? { quote } : {}) },
      });
    }

    case 'remarkCancel':
      return noCmds({ ...model, remarking: null, remarkMode: false });

    case 'toggleRemarkMode':
      return noCmds(canRemark(model) ? { ...model, remarkMode: !model.remarkMode, remarking: null, contextMenu: null } : model);

    /* Only remarking lives on the menu so far, so a board that cannot be
       written on opens none and the browser's own menu shows instead. */
    case 'openContextMenu':
      if (!canRemark(model)) return noCmds(model);
      return noCmds({
        ...model,
        contextMenu: { on: msg.on, x: msg.x, y: msg.y },
        remarkMode: false, codePeek: null, exportMenuOpen: false, legendOpen: false,
      });

    case 'closeContextMenu':
      return model.contextMenu ? noCmds({ ...model, contextMenu: null }) : noCmds(model);

    /* Sent as the op it is. The page never adds the remark to its own copy of
       the board: the server's patch brings it back, so what is on screen is
       what was saved, and a remark that was refused is not shown as if it
       landed. */
    case 'remarkSend': {
      const draft = model.remarking;
      const text = msg.text.trim();
      if (!draft || !text) return noCmds(model);
      const quote = msg.quote?.trim();
      const op: Op = {
        op: 'remark', text,
        ...(draft.on != null ? { on: draft.on } : { line: (draft.line ?? 0) + 1 }),
        ...(quote ? { quote } : {}),
      };
      return [{ ...model, remarking: null }, [{ type: 'postOps', ops: [aimed({ ...model, viewing: draft.chapter }, op)] }]];
    }

    case 'remarkDelete': {
      if (!canRemark(model)) return noCmds(model);
      return [model, [{ type: 'postOps', ops: [aimed(model, { op: 'unremark', line: msg.line + 1 })] }]];
    }

    case 'requestExport': {
      if (model.exported || !model.board) return noCmds({ ...model, exportMenuOpen: false });
      const chapter = model.viewing == null ? model.board.chapters.length : model.viewing;
      const viewing: 'map' | 'live' | number = model.mapOpen
        ? 'map'
        : model.viewing == null ? 'live' : model.viewing;
      const step = currentSurface(model)?.active ?? null;
      return [
        { ...model, exportMenuOpen: false },
        [{ type: 'exportBoard', scope: msg.scope, chapter, viewing, step, stripSnippets: model.exportStripSnippets }],
      ];
    }

    case 'setCaption':
      return noCmds({ ...model, caption: msg.caption });

    default: {
      const exhaustive: never = msg;
      return noCmds(exhaustive);
    }
  }
}
