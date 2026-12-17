# REPORT: #44 PR 1 (remarks)

PR: https://github.com/pierangeloc/spiega/pull/244 (not merged; `Closes #44` deliberately left out, see below)

## Changes, file by file

- `packages/core/src/schema/op.ts`: `remark` and `unremark` ops. The anchor is `on`, not `at`, because `record()` stamps every log entry with `at: Date.now()`.
- `packages/core/src/schema/board.ts`: `TranscriptLine` gains `by`, `on`, `line`, `quote`, `gone`, `untied`; `Callout` gains renderer-only `by`, `quote`, `note`.
- `src/board/remarks.ts` (new): `isRemark`, quote matching, `lineHolding` (quote outranks line number), `standing` (the fallback sentence), `remarksOf` / `remarkKey` / `sayRemarks` for the agent.
- `src/board/state.ts`: `case 'remark'`, `case 'unremark'`, `tag` skips and refuses remarks and records `untied`, compaction (`surfaceOps`) keeps remarks, untied lines and removed remarks, `boardHolds` counts said lines only.
- `src/board/script.ts`: the walk counts said lines (trap 1); `untied` honoured (trap 2); `groupRuns` and `tagReport` step round remarks.
- `src/board/tape.ts`, `map.ts`, `snapshot.ts`, `packages/server/src/index-page.ts`: narrator does not speak remarks; chapter titles / summaries do not start with one; the still marks them.
- `src/render/{render,callout,floating}.ts`: remarks on a box or arrow become callouts (own pen, dashed leader, wrap 30, no line cap, quote and fallback note), marked `data-remark` so the agent's audit is not blamed for them.
- `packages/server/src/{routes,node,board}.ts`: `POST /b/:name/remarks`, watermark in a `WeakMap<Board, Set>` in memory, `all` re-reads and never un-reads.
- `src/mcp/server.ts`, `src/cli.ts`, `tools/op-schema.js`: `board_remarks`, `spiega remarks`; `remark`/`unremark` in `OWN_TOOL` so `board_draw` does not advertise them; script listings mark remarks.
- `packages/board/src/app/*`, `view/{RemarkInput,Rail,Stage,App}.tsx`, `board.css`: draft state, remark mode, fixed overlay input, rail rows, take-back button.
- `skills/spiega/SKILL.md`, `docs/vocabulary.md`, `README.md`, `integrations/*`: when to call `board_remarks`; the ops documented.
- `test/remarks.mjs`, `test/remarks-server.mjs` (+ specs), `test/react-board.mjs`: tests.
- `docs/remarks/*.jpg`: the screenshots the PR links to.

## Checks (verbatim)

### pnpm test
```
$ pnpm run build && vitest run
$ node tools/build.js
spiega build: dist/ assembled (the board page is 991 KB, one file)

 RUN  v5.1.1 /Users/pierangelo.cecchetto/.herdr/worktrees/spiega/issue-44-remarks

 ✓ dist/test/smoke.spec.mjs > smoke.mjs 12674ms
 ✓ dist/test/tape.spec.mjs > tape.mjs 2632ms
 ✓ dist/test/persist.spec.mjs > persist.mjs 1252ms
(node:74262) ExperimentalWarning: localStorage is not available because --localstorage-file was not provided.
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ dist/test/narration.spec.mjs > narration.mjs 624ms
 ✓ dist/test/reading-profile.spec.mjs > reading-profile.mjs 527ms
 ✓ dist/test/code-ref.spec.mjs > code-ref.mjs 404ms
 ✓ dist/test/audit.spec.mjs > audit.mjs 365ms
 ✓ dist/test/react-board.spec.mjs > react-board.mjs 185ms
 ✓ dist/test/server.spec.mjs > server.mjs 248ms
 ✓ dist/test/schema.spec.mjs > schema.mjs 198ms
 ✓ dist/test/settle.spec.mjs > settle.mjs 234ms
 ✓ dist/test/registry.spec.mjs > registry.mjs 178ms
 ✓ dist/test/snapshot.spec.mjs > snapshot.mjs 148ms
 ✓ dist/test/saving.spec.mjs > saving.mjs 139ms
 ✓ dist/test/chapters.spec.mjs > chapters.mjs 135ms
 ✓ dist/test/origin.spec.mjs > origin.mjs 128ms
 ✓ dist/test/remarks-server.spec.mjs > remarks-server.mjs 130ms
 ✓ dist/test/write.spec.mjs > write.mjs 129ms
 ✓ dist/test/reducer.spec.mjs > reducer.mjs 113ms
 ✓ dist/test/restore.spec.mjs > restore.mjs 101ms
 ✓ dist/test/window.spec.mjs > window.mjs 88ms
 ✓ dist/test/export.spec.mjs > export.mjs 86ms
 ✓ dist/test/map-labels.spec.mjs > map-labels.mjs 69ms
 ✓ dist/test/groups.spec.mjs > groups.mjs 37ms
 ✓ dist/test/clearance.spec.mjs > clearance.mjs 21ms
 ✓ dist/test/derivation.spec.mjs > derivation.mjs 15ms
 ✓ dist/test/remarks.spec.mjs > remarks.mjs 14ms
 ✓ dist/test/board-app.spec.mjs > board-app.mjs 14ms

 Test Files  28 passed (28)
      Tests  28 passed (28)
   Start at  09:45:13
   Duration  22.32s (tests 99%)

    Isolate  28 workers spawned · ~44ms startup each (spawn + environment, per file)
             at least ~1.20s faster with isolate: false — reuses workers across files instead of one per file

```

### pnpm run typecheck
```
$ tsc --noEmit && pnpm -r --if-present run typecheck
Scope: 5 of 6 workspace projects
packages/cli typecheck$ tsc --noEmit
packages/render typecheck$ tsc --noEmit
packages/core typecheck$ tsc --noEmit
packages/board typecheck$ tsc --noEmit
packages/render typecheck: Done
packages/server typecheck$ tsc --noEmit
packages/core typecheck: Done
packages/cli typecheck: Done
packages/server typecheck: Done
packages/board typecheck: Done
```

### pnpm run lint
```
$ eslint .
```

## Screenshots

In the repo at `docs/remarks/` and in the PR: `fit-1200.jpg`, `fit-520.jpg`, `step-520.jpg`, `overlay-520.jpg`.
Originals (PNG) and the exported boards they came from: `/private/tmp/claude-501/-Users-pierangelo-cecchetto--herdr-worktrees-spiega-issue-44-remarks/9876b147-d4c8-4122-a75e-ec3ef8b1552b/scratchpad/` (`fit-1200.png`, `fit-520.png`, `live-520.png`, `overlay-520.png`, `fit-live.html`, `remarks-live.html`).
Headless Chrome only draws the board's strokes if the draw-on animations are finished, so the screenshotted copies of the exports have a one-line script that finishes them. That is true of a board with no remarks too, and is not caused by this change.

## What I did not do, and what I am unsure of

- The quoted span is not underlined and the leader does not come off the span (Phase 1b "Drawing it"). The quote is shown as a header line of the callout and in the rail row, with the fallback stated. This is why the PR does not say `Closes #44`.
- The trap-1 test was written after the fix, not before; I proved it fails by patching the build back to the positional count (two of the checks fail).
- No real-browser test of selection, click and focus handling: those go through pure `update` and SSR only. The overlay was looked at as a standalone page, not live.
- "The agent never deletes" is enforced by advertisement only. POST /op accepts `unremark` from anything on loopback.
- The follow camera frames the lit boxes only, so a remark outside that frame is clipped while a step is lit.
- Found, not fixed: a `callout`'s `at` anchor is overwritten by the timestamp in `board.log`, which is what a replay reads. Worth its own issue.
- The screenshots are committed under docs/remarks/ and linked by branch URL; once the branch is deleted after merge the links in the PR body will point at nothing unless the files stay in main (they will, if merged as is).
- I did not write HANDOFF.md: the work fit in one session's milestones.
