/* ============================================================
   The stage: the drawing, and the things laid over it.

   The SVG arrives from `renderSVG` as a string and goes in as-is — the same
   string `stageRender` returns, which the suite checks byte for byte. The pan
   wrapper carries the camera's transform.

   The camera itself belongs to the model. This measures two things the model
   cannot know — how big the stage is, and how big the drawing came out — and
   reports them; `update` does the fit arithmetic.

   Export belongs to the remaining board work.
   ============================================================ */

import { useEffect, useMemo, useRef } from 'react';
import { litKeys } from '../../../../src/board/camera.js';
import { animateIn, seedOf } from '../../../../src/board/draw-on.js';
import { bodyOf } from '../../../../src/render/theme.js';

import { canRemark, currentSurface, hasCodeSnippets, readingWarning, unsavedWarning, type Model } from '../app/model.js';
import type { Msg } from '../app/msg.js';
import { CodePeek, formatRefPill } from './CodePeek.js';
import { Steps } from './Steps.js';
import { panTransform, panTransition, stageRender } from './drawing.js';
import { InkMemory } from './ink-memory.js';
import { renderKatex } from './katex.js';
import { mdish } from './text.js';

export function Stage({ model, dispatch }: {
  readonly model: Model,
  readonly dispatch: (msg: Msg) => unknown,
}) {
  const stage = useRef<HTMLDivElement>(null);
  const pan = useRef<HTMLDivElement>(null);
  const ink = useRef(new InkMemory());
  const drag = useRef<{ x: number, y: number, lastX: number, lastY: number, node: string | null, edge: string | null, moved: boolean } | null>(null);
  const hasSteps = (currentSurface(model)?.flow.length ?? 0) > 0;

  /* Memoised on what the drawing is of, not on the model: the camera moves far
     more often than the board changes, `renderSVG` is the most expensive thing
     this page does, and a drawing that was re-rendered on every frame of a
     fitted camera would also re-report its layout and fit again, forever. The
     board object is replaced wholesale whenever a revision arrives, so its
     identity is the signal. */
  const drawing = useMemo(
    () => stageRender(model),
    [model.board, model.viewing, model.chapterStep, model.replay.board, model.replay.chapterAt],
  );

  // A board usually lives in a pane someone is dragging wider or narrower.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const bar = el.querySelector<HTMLElement>('.steps');
    const report = (): void => {
      dispatch({ type: 'stageResized', size: { w: el.clientWidth, h: el.clientHeight }, stepsBarHeight: bar?.offsetHeight ?? 0 });
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    if (bar) observer.observe(bar);
    return () => observer.disconnect();
  }, [dispatch, hasSteps]);

  // React's delegated wheel listener is passive in Chrome, so it cannot stop
  // the page scrolling while the reader zooms the drawing.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent): void => {
      if ((e.target as Element | null)?.closest?.('.code-peek')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      dispatch({ type: 'zoom', factor: 1 - e.deltaY * .0016, origin: { x: e.clientX - r.left, y: e.clientY - r.top } });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [dispatch]);

  // How big the drawing came out, and where its boxes landed: the camera needs
  // both to fit the board and to frame a step's boxes.
  useEffect(() => {
    if (!drawing) return;
    dispatch({
      type: 'layoutMeasured',
      canvas: { w: drawing.width, h: drawing.height },
      /* The reader's remarks are measured with the boxes, as `remark-<line>`: they
         stay lit whatever step is, so the camera framing a step has to be able to
         take them in (update.ts, withFrameStep). */
      boxes: { ...drawing.boxes, ...Object.fromEntries(drawing.callouts.filter(p => p.c.by === 'reader').map(p => [p.c.id, p.box])) },
      offset: drawing.offset,
    });
  }, [dispatch, drawing]);

  // Keep the ink by surface: revisiting a chapter does not redraw it, but an
  // amendment to that chapter still arrives stroke by stroke.
  useEffect(() => {
    const el = pan.current;
    if (!el) return;
    if (model.board) ink.current.update(model.board.chapters.length);
    const key = model.replay.active ? `replay-${model.replay.chapterAt ?? 'live'}` : `chapter-${model.viewing ?? 'live'}`;
    const seen = ink.current.surface(key);
    if (!drawing) { seen.clear(); return; }
    const leads = new Set((currentSurface(model)?.flow ?? []).flatMap(step => litKeys(step)));
    const formulaIds = new Set((currentSurface(model)?.nodes ?? []).filter(n => n.kind === 'formula').map(n => n.id));
    el.querySelectorAll<SVGGElement>('g[data-node]').forEach(g => {
      const id = g.dataset.node ?? '';
      g.classList.toggle('go', leads.has(id));
      g.classList.toggle('has-katex', formulaIds.has(id));
    });
    const groups = [...el.querySelectorAll<SVGGElement>('[data-node],[data-boundary],[data-edge]')]
      .sort((a, b) => rank(a) - rank(b));
    const pending = groups.filter(g => !seen.has(groupKey(g)));
    const pace = pending.length > 6 ? .22 : pending.length > 2 ? .38 : .6;
    let clock = 0;
    for (const g of pending) {
      const name = groupKey(g);
      const duration = animateIn(g, clock, seedOf(name));
      clock += Math.min(duration * pace, 480);
      seen.add(name);
    }
  }, [drawing, model.viewing, model.replay.active, model.replay.chapterAt]);

  const unsaved = unsavedWarning(model);
  const reading = readingWarning(model);
  const surface = currentSurface(model);
  const legendKinds = useMemo(() => {
    if (!surface) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const n of surface.nodes) {
      const k = n.kind || 'service';
      if (!seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
  }, [surface]);
  const hasEdges = (surface?.edges.length ?? 0) > 0;
  const hasAsync = (surface?.edges.some(e => e.async) ?? false);

  return (
    <div className={`stage${model.remarkMode ? ' remarking' : ''}`} id="stage" ref={stage}
      onPointerDown={e => {
        const target = e.target as Element;
        if (target.closest('.context-menu')) return;
        if (model.contextMenu) dispatch({ type: 'closeContextMenu' });
        // the other buttons belong to the context menu, not to panning or walking steps
        if (e.button !== 0) return;
        if (target.closest('.steps, .blank code, .warnings, .caption, .tools, .legend, .ref-pill, .code-peek, .remark-input')) return;
        drag.current = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false, node: target.closest<SVGGElement>('g[data-node]')?.dataset.node ?? null, edge: target.closest<SVGGElement>('g[data-edge]')?.dataset.edge ?? null };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d) return;
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) d.moved = true;
        if (d.moved) dispatch({ type: 'pan', dx: e.clientX - d.lastX, dy: e.clientY - d.lastY });
        d.lastX = e.clientX; d.lastY = e.clientY;
      }}
      onPointerUp={() => {
        const d = drag.current;
        if (d?.node && !d.moved) dispatch({ type: 'clickNode', nodeId: d.node });
        else if (d?.edge && !d.moved && model.remarkMode) dispatch({ type: 'remarkStart', on: d.edge });
        drag.current = null;
      }}
      onPointerCancel={() => { drag.current = null; }}
      onContextMenu={e => {
        const target = e.target as Element;
        const on = target.closest<SVGGElement>('g[data-node]')?.dataset.node
          ?? target.closest<SVGGElement>('g[data-edge]')?.dataset.edge;
        // anywhere else, the browser's own menu: nothing of ours to offer there
        if (on == null || !canRemark(model)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        // kept inside the stage, so a box near the right or bottom edge still shows the whole menu
        dispatch({
          type: 'openContextMenu', on,
          x: Math.max(4, Math.min(e.clientX - r.left, r.width - 200)),
          y: Math.max(4, Math.min(e.clientY - r.top, r.height - 48)),
        });
      }}
      onDoubleClick={e => { if (!(e.target as Element).closest('.tools, .code-peek, .context-menu')) dispatch({ type: 'fit', smooth: true }); }}>
      <div
        className="pan"
        id="pan"
        ref={pan}
        style={{
          transform: panTransform(model.camera.view),
          transition: panTransition(model.camera.smooth),
        }}
      >
        <div className="pan-svg" dangerouslySetInnerHTML={{ __html: drawing?.svg ?? '' }} />
        {drawing && surface ? surface.nodes
          .filter(n => n.kind === 'formula' && drawing.boxes[n.id])
          .map(n => {
            const box = drawing.boxes[n.id];
            const dim = drawing.svg.includes(`data-node="${n.id}" data-dim="1"`);
            const subH = n.sub ? 18 : 0;
            return (
              <div
                key={n.id}
                className={`formula-katex${dim ? ' dim' : ''}`}
                data-formula={n.id}
                style={{
                  left: `${drawing.offset.x + box.x}px`,
                  top: `${drawing.offset.y + box.y}px`,
                  width: `${box.w}px`,
                  height: `${box.h - subH - 7}px`,
                }}
                dangerouslySetInnerHTML={{ __html: renderKatex(n.label || '', false) }}
              />
            );
          }) : null}
        {drawing && surface ? surface.nodes
          .filter(n => n.ref && drawing.refs.has(`node:${n.id}`))
          .map(n => {
            const placed = drawing.refs.get(`node:${n.id}`)!;
            const ref = n.ref!;
            const dim = drawing.svg.includes(`data-node="${n.id}" data-dim="1"`);
            const active = model.codePeek?.ref === ref;
            return (
              <button
                key={`ref-node-${n.id}`}
                type="button"
                className={`ref-pill${dim ? ' dim' : ''}${active ? ' on' : ''}`}
                data-ref-node={n.id}
                title={`Peek ${ref.file}`}
                style={{
                  left: `${drawing.offset.x + placed.at[0]}px`,
                  top: `${drawing.offset.y + placed.at[1]}px`,
                }}
                onClick={e => {
                  e.stopPropagation();
                  dispatch({ type: 'openCodePeek', ref, label: n.label });
                }}
              >
                {formatRefPill(ref)}
              </button>
            );
          }) : null}
        {drawing && surface ? surface.edges
          .filter(e => e.ref)
          .map(e => {
            const key = `${e.from}>${e.to}`;
            const placed = drawing.refs.get(`edge:${key}`);
            if (!placed) return null;
            const ref = e.ref!;
            const active = model.codePeek?.ref === ref;
            return (
              <button
                key={`ref-edge-${key}`}
                type="button"
                className={`ref-pill edge-ref${active ? ' on' : ''}`}
                data-ref-edge={key}
                title={`Peek ${ref.file}`}
                style={{
                  left: `${drawing.offset.x + placed.at[0]}px`,
                  top: `${drawing.offset.y + placed.at[1]}px`,
                }}
                onClick={ev => {
                  ev.stopPropagation();
                  dispatch({ type: 'openCodePeek', ref, label: e.label });
                }}
              >
                {formatRefPill(ref)}
              </button>
            );
          }) : null}
      </div>
      {drawing || model.replay.active ? null : (
        <div className="blank" id="blank">
          <div className="k">The board is empty</div>
          <div><code>{`spiega draw '{"op":"node","label":"API Gateway","kind":"gateway"}'`}</code></div>
        </div>
      )}
      <div className="warnings">
        {model.link === 'down' ? (
          <div className="offline" id="offline">
            <span className="k">not connected</span>
            <span className="msg">this board may be out of date &mdash; reconnecting&hellip;</span>
          </div>
        ) : null}
        {unsaved ? (
          <div className="offline unsaved" id="unsaved">
            <span className="k">not being saved</span>
            <span className="msg" id="unsavedwhy">{unsaved}</span>
          </div>
        ) : null}
        {reading ? (
          <div className="offline unsaved" id="reading">
            <span className="k">reading profile</span>
            <span className="msg" id="readingwhy">{reading}</span>
          </div>
        ) : null}
      </div>
      {model.codePeek ? <CodePeek peek={model.codePeek} dispatch={dispatch} /> : null}
      {model.contextMenu ? (
        <div className="context-menu" id="context-menu" role="menu"
          style={{ left: `${model.contextMenu.x}px`, top: `${model.contextMenu.y}px` }}>
          <button type="button" className="btn" role="menuitem" autoFocus
            onClick={() => dispatch({ type: 'remarkStart', on: model.contextMenu!.on })}>
            {model.contextMenu.on.includes('>') ? 'Remark on this arrow…' : 'Remark on this box…'}
          </button>
        </div>
      ) : null}
      {model.caption ? <div className={`caption on${model.caption.problem ? ' problem' : ''}`} id="caption" dangerouslySetInnerHTML={{ __html: mdish(model.caption.text) }} /> : null}
      <Steps model={model} dispatch={dispatch} />
      <div className="tools" id="tools">
        <button className="btn tool" id="fit" title="fit the whole board in view (f)" aria-label="fit the whole board in view" onClick={() => dispatch({ type: 'fit', smooth: true })}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /></svg></button>
        <button className={`btn tool${model.camera.following ? ' on' : ''}`} id="follow" title="keep the lit boxes in view while walking the flow" aria-label="follow the flow" aria-pressed={model.camera.following} onClick={() => dispatch({ type: 'toggleFollow' })}><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2"/><path d="M8 1v2.4M8 12.6V15M1 8h2.4M12.6 8H15"/></svg></button>
        {canRemark(model) ? (
          <button
            className={`btn tool${model.remarkMode ? ' on' : ''}`}
            id="remark-mode"
            title="remark on a box or an arrow: click it (Esc to stop), or right-click it any time"
            aria-label="remark on a box or an arrow"
            aria-pressed={model.remarkMode}
            onClick={() => dispatch({ type: 'toggleRemarkMode' })}
          ><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3h11v7h-6l-3 3v-3h-2z" /><path d="M5 6h6" /></svg></button>
        ) : null}
        {legendKinds.length > 0 ? (
          <div className="menu" id="legend-wrap">
            <button
              className={`btn tool${model.legendOpen ? ' on' : ''}`}
              id="legend-btn"
              title="show board legend"
              aria-label="board legend"
              aria-pressed={model.legendOpen}
              aria-expanded={model.legendOpen}
              onClick={() => dispatch({ type: 'toggleLegend' })}
            ><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.2" cy="4" r="1.4"/><path d="M6.8 4h6.8"/><circle cx="3.2" cy="8" r="1.4"/><path d="M6.8 8h6.8"/><circle cx="3.2" cy="12" r="1.4"/><path d="M6.8 12h6.8"/></svg></button>
            {model.legendOpen ? (
              <div className="legend" id="legend" role="region" aria-label="board legend">
                <div className="k">legend</div>
                <ul>
                  {legendKinds.map(kind => {
                    const m = bodyOf(undefined, kind);
                    return (
                      <li key={kind}>
                        <span
                          className={`sw${kind === 'external' ? ' dash' : ''}`}
                          style={{ background: m.l, borderColor: kind === 'external' ? m.d : undefined }}
                        />
                        <span>{kind}</span>
                      </li>
                    );
                  })}
                </ul>
                {hasEdges || hasSteps ? (
                  <ul className="sep">
                    {hasEdges ? <li><span className="ln" /><span>sync call</span></li> : null}
                    {hasAsync ? <li><span className="ln async" /><span>async / event</span></li> : null}
                    {hasSteps ? <li><span className="ln lit" /><span>active step</span></li> : null}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {/* One icon, two scopes. An icon can say "export" and cannot say
            "export which", so the choice is a sheet rather than a second glyph
            nobody can tell apart from the first. A file is already an export. */}
        {model.exported ? null : (
          <div className={`menu${model.exportMenuOpen ? ' open' : ''}`} id="exports">
            <button className="btn tool" id="snap" title="download this board as one interactive file" aria-label="export this board" aria-haspopup="true" aria-expanded={model.exportMenuOpen} onClick={() => dispatch({ type: 'toggleExportMenu' })}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v7.2M5 6.4 8 9.6l3-3.2M3 11v2.2h10V11"/></svg></button>
            <div className="sheet">
              <button className="btn" id="snap-all" onClick={() => dispatch({ type: 'requestExport', scope: 'all' })}>Whole board</button>
              <button className="btn" id="snap-chapter" onClick={() => dispatch({ type: 'requestExport', scope: 'chapter' })}>This chapter</button>
              {hasCodeSnippets(model.board) ? (
                <label className="sheet-opt" id="snap-strip-wrap">
                  <input
                    type="checkbox"
                    id="snap-strip"
                    checked={model.exportStripSnippets}
                    onChange={() => dispatch({ type: 'toggleExportStripSnippets' })}
                  />
                  <span>Strip source snippets</span>
                </label>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function groupKey(g: SVGGElement): string { return g.dataset.node ?? g.dataset.boundary ?? g.dataset.edge ?? ''; }
function rank(g: SVGGElement): number { return g.dataset.node ? 0 : g.dataset.boundary ? 1 : 2; }
