/* ============================================================
   Writing a remark (#44).

   The first place on this page where the reader authors content, and it lives
   here, in a fixed overlay beside the stage, and not in the drawing: the stream
   re-renders the drawing whenever the agent draws, which would wipe out a text
   box in the middle of a sentence. This is a sibling of the stage, so nothing
   the stream does touches it, and what is typed is held by the element itself.

   Sent as a `remark` op and never added to the page's own board: the patch the
   server broadcasts brings it back, so a refused remark is not shown as landed.
   ============================================================ */

import { useEffect, useRef, useState } from 'react';

import type { RemarkDraft } from '../app/model.js';
import type { Msg } from '../app/msg.js';

export function RemarkInput({ draft, about, dispatch }: {
  readonly draft: RemarkDraft,
  /** What it is about, in words: `box "orders"` or `line 3 of the script`. */
  readonly about: string,
  readonly dispatch: (msg: Msg) => unknown,
}) {
  const text = useRef<HTMLTextAreaElement>(null);
  const [quote, setQuote] = useState(draft.quote ?? '');
  useEffect(() => { text.current?.focus(); }, []);

  const send = (): void => {
    const words = text.current?.value ?? '';
    if (words.trim()) dispatch({ type: 'remarkSend', text: words, quote });
  };

  return (
    <div
      className="remark-input"
      id="remark-input"
      role="dialog"
      aria-label="Write a remark"
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); dispatch({ type: 'remarkCancel' }); }
        else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
      }}
    >
      <div className="remark-head">
        <span className="remark-about">remark on {about}</span>
        <button type="button" className="code-peek-close" aria-label="Cancel remark" title="Cancel (Esc)"
          onClick={() => dispatch({ type: 'remarkCancel' })}>&times;</button>
      </div>
      <input
        className="remark-quote"
        type="text"
        value={quote}
        placeholder="about these words (optional)"
        aria-label="the words this is about"
        onChange={e => setQuote(e.target.value)}
      />
      <textarea
        ref={text}
        className="remark-text"
        rows={3}
        placeholder="what you would say back"
        aria-label="your remark"
      />
      <div className="remark-actions">
        <span className="remark-hint">⌘↵ to send</span>
        <button type="button" className="btn on" onClick={send}>Remark</button>
      </div>
    </div>
  );
}
