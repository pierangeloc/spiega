/* ============================================================
   Code-peek popover (#233).

   Opened by clicking a `.ref-pill` on a node, note, or edge; never on pure
   hover so panning and zooming stay calm. Renders pre-tokenized runs captured
   by the Node server at draw time — zero syntax-highlighting JS in the
   browser and zero raw HTML injection.
   ============================================================ */

import { useState } from 'react';
import type { CodeRef } from '../../../../src/board/state.js';
import type { CodePeekState } from '../app/model.js';
import type { Msg } from '../app/msg.js';

export function formatRefPill(ref: CodeRef): string {
  const parts = ref.file.split(/[\\/]/);
  const base = parts[parts.length - 1] || ref.file;
  const start = ref.lines ? ref.lines[0] : ref.line;
  const end = ref.lines ? ref.lines[1] : ref.line;
  if (start == null) return base;
  return end != null && end !== start ? `${base}:${start}\u2013${end}` : `${base}:${start}`;
}

export function formatLineRange(ref: CodeRef): string | null {
  const start = ref._snippet?.start ?? (ref.lines ? ref.lines[0] : ref.line);
  const end = ref._snippet?.end ?? (ref.lines ? ref.lines[1] : ref.line);
  if (start == null) return null;
  return end != null && end !== start ? `L${start}\u2013L${end}` : `L${start}`;
}

export function CodePeek({ peek, dispatch }: {
  readonly peek: CodePeekState,
  readonly dispatch: (msg: Msg) => unknown,
}) {
  const [copied, setCopied] = useState(false);
  const { ref } = peek;
  const snippet = ref._snippet;
  const range = formatLineRange(ref);

  const copyReferenced = (): void => {
    if (!snippet) return;
    const text = snippet.lines
      .filter(line => line.n >= snippet.start && line.n <= snippet.end)
      .map(line => line.runs.map(r => r.t).join(''))
      .join('\n');
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };

  return (
    <div
      className="code-peek"
      id="code-peek"
      role="dialog"
      aria-label={`Source code: ${ref.file}`}
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
    >
      <div className="code-peek-head">
        <div className="code-peek-meta">
          <span className="code-peek-file" title={ref.file}>{ref.file}</span>
          {range ? <span className="code-peek-range">{range}</span> : null}
          {snippet && snippet.lang !== 'plain' ? <span className="code-peek-lang">{snippet.lang}</span> : null}
        </div>
        <div className="code-peek-actions">
          {snippet ? (
            <button
              type="button"
              className="code-peek-btn"
              onClick={copyReferenced}
              title="Copy referenced lines"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          ) : null}
          {snippet?.url ? (
            <a
              className="code-peek-link"
              href={snippet.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open pinned lines on GitHub"
            >
              Open on GitHub &#8599;
            </a>
          ) : null}
          <button
            type="button"
            className="code-peek-close"
            aria-label="Close code peek"
            title="Close (Esc)"
            onClick={() => dispatch({ type: 'closeCodePeek' })}
          >
            &times;
          </button>
        </div>
      </div>
      {snippet ? (
        <div className="code-peek-body">
          <pre className="code-peek-pre">
            <code>
              {snippet.lines.map(line => {
                const hit = line.n >= snippet.start && line.n <= snippet.end;
                return (
                  <span key={line.n} className={`code-line${hit ? ' hit' : ''}`}>
                    <span className="code-ln" aria-hidden="true">{line.n}</span>
                    <span className="code-src">
                      {line.runs.length
                        ? line.runs.map((run, idx) =>
                            run.c
                              ? <span key={idx} className={`tok-${run.c}`}>{run.t}</span>
                              : run.t)
                        : ' '}
                    </span>
                  </span>
                );
              })}
            </code>
          </pre>
        </div>
      ) : (
        <div className="code-peek-empty">
          Source snippet is not embedded in this board.
        </div>
      )}
    </div>
  );
}
