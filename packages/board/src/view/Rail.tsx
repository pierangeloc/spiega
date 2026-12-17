/* ============================================================
   The transcript rail: what was said while it was drawn.

   One card per line, in the order they were said, with the phases of the
   explanation as headings over the runs of lines they cover. Which line
   belongs to which step, and how it should look, is `script.ts`'s answer
   (`lineStates`, `groupRuns`) — the same answer the snapshot paints.

   The old page appended to this rail rather than rebuilding it, because
   rebuilding restarts every card's fade-in and walking 1/6 … 6/6 would make
   the whole script flicker. React does that for free: a step change rewrites
   the className of cards that are already mounted and touches nothing else, so
   the animation does not restart.
   ============================================================ */

import { Fragment, useEffect, useRef } from 'react';

import { isRemark, standing } from '../../../../src/board/remarks.js';
import {
  activeStep,
  canRemark,
  currentGroupRuns,
  currentLineStates,
  currentRailMarks,
  currentSurface,
  type Model,
} from '../app/model.js';
import type { Msg } from '../app/msg.js';
import { markQuotes, mdish } from './text.js';
import { spokenWords } from './SpokenWords.js';

export function Rail({ model, dispatch }: {
  readonly model: Model,
  readonly dispatch: (msg: Msg) => unknown,
}) {
  const rail = useRef<HTMLElement>(null);
  const surface = currentSurface(model);
  const lines = surface?.transcript ?? [];
  const states = currentLineStates(model);
  const lit = activeStep(model);
  const marks = currentRailMarks(model);

  /* Follow the step, not the tail: while a step is lit, its own lines are what
     the reader needs on screen, and in a long session they are far above the
     bottom. With no step, the newest line is the interesting one. */
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    const on = el.querySelector<HTMLElement>('.said.saying') ?? el.querySelector<HTMLElement>('.said.on');
    if (on) {
      const top = on.offsetTop - el.clientHeight / 2 + on.offsetHeight / 2;
      el.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, [lit, lines.length, model.playback.tapeIndex]);

  if (!lines.length) {
    return (
      <aside className="rail" id="rail" ref={rail}>
        <div className="empty">Nothing said yet.</div>
      </aside>
    );
  }

  /* The words the reader picked out of a line, so the line can show them marked.
     Only where the quote is still there: a remark that fell back says so on its
     own row and marks nothing. */
  const picked = new Map<number, string[]>();
  lines.forEach((r, i) => {
    if (!isRemark(r) || r.gone || r.line == null || !r.quote || standing(surface!, i)) return;
    picked.set(r.line, [...(picked.get(r.line) ?? []), r.quote]);
  });

  // A phase heading goes above the first line of its run.
  const phases = new Map(currentGroupRuns(model).map(run => [run.from, run]));

  return (
    <aside className={`rail${marks.some(Boolean) ? ' scrub' : ''}`} id="rail" ref={rail}>
      {lines.map((line, i) => {
        if (isRemark(line)) {
          // taken back by its author: kept in the transcript so nothing renumbers, not shown
          if (line.gone) return <Fragment key={i} />;
          const note = standing(surface!, i);
          const about = line.on != null
            ? `${line.on.includes('>') ? 'arrow' : 'box'} \u201c${line.on}\u201d`
            : `line ${(line.line ?? 0) + 1}`;
          return (
            <div key={i} className="said remark" data-line={i}>
              <span className="tag">you &middot; {about}</span>
              {line.quote ? <span className="remark-words">&ldquo;{line.quote}&rdquo;</span> : null}
              <span className="said-body remark-body">{line.text}</span>
              {note ? <span className="remark-note">({note})</span> : null}
              {canRemark(model) ? (
                <button type="button" className="remark-x" title="take this remark back" aria-label="take this remark back"
                  onClick={() => dispatch({ type: 'remarkDelete', line: i })}>&times;</button>
              ) : null}
            </div>
          );
        }
        const run = phases.get(i);
        const { step, state } = states[i] ?? { step: null, state: 'idle' };
        const classes = ['said'];
        if (i === lines.length - 1) classes.push('latest');
        if (state !== 'idle') classes.push(state);
        if (marks[i] === 'heard') classes.push('heard');
        if (marks[i] === 'now') classes.push('saying');
        // A line that names a step is a way into that step: the reader has just
        // read the words, and the hop they are about is one click away.
        if (step != null) classes.push('go');
        // Group consecutive lines of the same step under one header, unless a
        // phase heading starts a new section right above this line.
        const showTag = step != null && (Boolean(run) || i === 0 || states[i - 1]?.step !== step);
        return (
          <Fragment key={i}>
            {run ? (
              <div className="phase" data-group={run.id}>
                <span dangerouslySetInnerHTML={{ __html: mdish(run.label) }} />
              </div>
            ) : null}
            <div
              className={classes.join(' ')}
              data-line={i}
              data-step={step == null ? undefined : String(step)}
              title={step == null ? '' : `step ${step + 1} — click to walk it`}
              onClick={() => dispatch({ type: 'clickLine', line: i, step })}
            >
              {canRemark(model) ? (
                <button
                  type="button"
                  className="remark-add"
                  title="remark on this line (select some of its words first to pick them out)"
                  aria-label={`remark on line ${i + 1}`}
                  // keeps the selection alive long enough to be read
                  onMouseDown={e => e.preventDefault()}
                  onClick={e => {
                    e.stopPropagation();
                    const sel = window.getSelection();
                    const row = e.currentTarget.closest('.said');
                    const quote = sel && !sel.isCollapsed && row?.contains(sel.anchorNode) ? sel.toString() : '';
                    dispatch({ type: 'remarkStart', line: i, quote });
                  }}
                >remark</button>
              ) : null}
              {showTag ? <span className="tag">step {step + 1}</span> : null}
              {marks[i] === 'now' && model.playback.wordOffset != null
                ? <span className="said-body">{spokenWords(line.text, model.playback.wordOffset)}</span>
                : <span className="said-body" dangerouslySetInnerHTML={{ __html: markQuotes(mdish(line.text), picked.get(i) ?? []) }} />}
            </div>
          </Fragment>
        );
      })}
    </aside>
  );
}
