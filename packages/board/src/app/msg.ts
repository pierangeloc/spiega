/* ============================================================
   Everything that can happen to the board page, as a tagged union.

   Every user gesture (click, key press, pan, zoom), every transport event
   (a board revision arriving, connection state, saving status), and every
   playback/replay callback arrives as a `Msg` and goes through `update`.
   ============================================================ */

import type { Board, CodeRef, Fresh } from '../../../../src/board/state.js';
import type { Box, Point, Size } from '../../../../src/board/camera.js';
import type {
  Caption,
  ChapterRef,
  LinkStatus,
  SavingStatus,
  VoiceInfo,
} from './model.js';

export type Msg =
  // Transport & server state
  | {
      readonly type: 'stateReceived',
      readonly board: Board,
      readonly fresh?: Fresh,
      readonly amended?: readonly number[],
      readonly full?: boolean,
      readonly hash?: string,
    }
  | { readonly type: 'linkChanged', readonly status: LinkStatus }
  | { readonly type: 'savingChanged', readonly status: SavingStatus }
  | { readonly type: 'boardTagged', readonly tag: string }
  // The server finished tidying the board; `then` is the gesture that waited on it.
  | { readonly type: 'settled', readonly board: Board | null, readonly then: SettleGated }
  | { readonly type: 'settleFailed' }

  // Stepping & clicks
  | { readonly type: 'focusStep', readonly step: number | null }
  | { readonly type: 'stepNext' }
  | { readonly type: 'stepPrev' }
  | { readonly type: 'clickLine', readonly line: number, readonly step: number | null }
  | { readonly type: 'clickNode', readonly nodeId: string }

  // Chapters & map
  | { readonly type: 'selectChapter', readonly chapter: ChapterRef, readonly keepTape?: boolean }
  | { readonly type: 'openMap', readonly keepTape?: boolean }
  | { readonly type: 'closeMap' }
  | { readonly type: 'hashChanged', readonly hash: string }

  // Camera & viewport
  | { readonly type: 'toggleFollow' }
  | { readonly type: 'fit', readonly smooth?: boolean }
  | { readonly type: 'pan', readonly dx: number, readonly dy: number }
  | { readonly type: 'zoom', readonly factor: number, readonly origin?: Point, readonly smooth?: boolean }
  | { readonly type: 'stageResized', readonly size: Size, readonly stepsBarHeight?: number }
  | {
      readonly type: 'layoutMeasured',
      readonly canvas: Size,
      readonly boxes: Readonly<Record<string, Box>>,
      readonly offset: Point,
    }

  // Narrator tape & silent flow playback
  | { readonly type: 'narrateToggle' }
  | { readonly type: 'narratePlay', readonly index?: number }
  | { readonly type: 'narratePause' }
  | { readonly type: 'narrateNext' }
  | { readonly type: 'narratePrev' }
  | { readonly type: 'narrateRestart' }
  | { readonly type: 'narrateSectionStarted', readonly index: number }
  | { readonly type: 'narrateSectionEnded', readonly index: number }
  | { readonly type: 'narrateWord', readonly index: number, readonly offset: number }
  | { readonly type: 'narrateStopped' }
  | { readonly type: 'cycleRate' }
  | { readonly type: 'setRate', readonly rate: number }
  | { readonly type: 'setVoice', readonly name: string }
  | { readonly type: 'voicesChanged', readonly voices: readonly VoiceInfo[], readonly selected?: string | null }
  | { readonly type: 'flowPlayToggle' }
  | { readonly type: 'flowTick' }

  // Session replay
  | { readonly type: 'replayToggle' }
  | { readonly type: 'replayStart' }
  | { readonly type: 'replayStop' }
  | { readonly type: 'replayStep' }

  // Keyboard & chrome
  | { readonly type: 'keyDown', readonly key: string }
  | { readonly type: 'toggleRail' }
  | { readonly type: 'toggleExportMenu' }
  | { readonly type: 'closeExportMenu' }
  | { readonly type: 'toggleExportStripSnippets' }
  | { readonly type: 'toggleLegend' }
  | { readonly type: 'openCodePeek', readonly ref: CodeRef, readonly label?: string }
  | { readonly type: 'closeCodePeek' }
  // The reader writing back (#44)
  | { readonly type: 'remarkStart', readonly on?: string, readonly line?: number, readonly quote?: string }
  | { readonly type: 'remarkCancel' }
  | { readonly type: 'remarkSend', readonly text: string, readonly quote?: string }
  | { readonly type: 'remarkDelete', readonly line: number }
  | { readonly type: 'toggleRemarkMode' }
  | { readonly type: 'openContextMenu', readonly on: string, readonly x: number, readonly y: number }
  | { readonly type: 'closeContextMenu' }
  | { readonly type: 'requestExport', readonly scope: 'all' | 'chapter' }
  | { readonly type: 'setCaption', readonly caption: Caption | null };

/* The gestures that start reading or replaying the board. A live board is
   settled before any of them runs, so the tape is not spoken over a layout
   that is about to move. */
export type SettleGated = Extract<Msg, {
  readonly type: 'narrateToggle' | 'narrateNext' | 'narratePrev' | 'replayToggle' | 'replayStart',
}>;
