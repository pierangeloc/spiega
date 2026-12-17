/* ============================================================
   The board switchboard — what GET / renders (#61).

   A list of slugs says nothing about which session or explanation a board
   belongs to. This page turns / into a searchable, filterable grid of cards
   carrying each board's title, opening line, working directory, status,
   counts, and a lazy SVG thumbnail — while keeping closed boards closed
   (metadata is peeked from the .jsonl log and cached by mtime, and thumbnails
   are rendered on demand without reopening the board into the live store).
   ============================================================ */

import fs from 'node:fs';
import os from 'node:os';
import type { Board } from './board.js';
import type { BoardEntry, SavedBoardInfo } from './store.js';

export interface SwitchboardCard {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly open: boolean;
  readonly cwd: string | null;
  readonly viewers: number;
  readonly chapters: number;
  readonly nodes: number;
  readonly steps: number;
  readonly written: number | null;
}

interface SavedPeek {
  readonly title: string;
  readonly summary: string;
  readonly chapters: number;
  readonly nodes: number;
  readonly steps: number;
}

const MAX_PEEK_CACHE = 256;
const peekCache = new Map<string, SavedPeek>();

const esc = (s: string): string =>
  String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );

const stripInline = (s: string): string =>
  s
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\$\$?([^$\n]+?)\$\$?/g, '$1')
    .replace(/\\([*_~$[\]`\\])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const shortCwd = (cwd: string | null | undefined): string | null => {
  if (!cwd) return null;
  const home = os.homedir();
  const pretty = home && cwd.startsWith(home) ? '~' + cwd.slice(home.length) : cwd;
  if (pretty.length <= 32) return pretty;
  const parts = pretty.split('/').filter(Boolean);
  if (parts.length <= 2) return pretty;
  const prefix = pretty.startsWith('~') ? '~/…/' : '…/';
  return prefix + parts.slice(-2).join('/');
};

const relativeTime = (ms: number | null, now = Date.now()): string => {
  if (!ms) return '';
  const diff = Math.max(0, now - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/* Scan a saved .jsonl log for card metadata without replaying the full board.
   Resets on `clear` so a reused board name never shows a previous session's
   title or summary. Cached by (file, mtimeMs). */
export const peekSavedBoard = (file: string, written: number): SavedPeek => {
  const key = `${file}:${written}`;
  const hit = peekCache.get(key);
  if (hit) return hit;

  let title = '';
  let summary = '';
  let chapters = 1;
  let hasContent = false;
  let steps = 0;
  const nodes = new Set<string>();

  try {
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const op = parsed as Record<string, unknown>;
      switch (op.op) {
        case 'clear':
          title = '';
          summary = '';
          chapters = 1;
          hasContent = false;
          steps = 0;
          nodes.clear();
          break;
        case 'title':
          if (typeof op.text === 'string') title = op.text.trim();
          break;
        case 'chapter':
          if (hasContent) chapters += 1;
          break;
        case 'node':
          hasContent = true;
          if (typeof op.id === 'string' && op.id) nodes.add(op.id);
          else nodes.add(`#${nodes.size}`);
          break;
        case 'step':
          hasContent = true;
          steps += 1;
          break;
        case 'say':
          hasContent = true;
          if (!summary && typeof op.text === 'string' && op.text.trim()) {
            summary = stripInline(op.text);
          }
          break;
      }
    }
  } catch {
    // Unreadable log: return empty metadata rather than failing the index page.
  }

  const peek: SavedPeek = { title, summary, chapters, nodes: nodes.size, steps };
  if (peekCache.size >= MAX_PEEK_CACHE) {
    const oldest = peekCache.keys().next().value;
    if (oldest !== undefined) peekCache.delete(oldest);
  }
  peekCache.set(key, peek);
  return peek;
};

const cardFromOpen = (entry: BoardEntry): SwitchboardCard => {
  const b: Board = entry.board;
  const allChapters = b.chapters.length ? [...b.chapters, b] : [b];
  let nodes = 0;
  let steps = 0;
  let summary = '';
  for (const ch of allChapters) {
    nodes += ch.nodes.length;
    steps += ch.flow.length;
    const opening = ch.transcript.find((t) => t.by == null)?.text;
    if (!summary && opening) {
      summary = stripInline(opening);
    }
  }
  return {
    name: entry.name,
    title: b.title.trim() || entry.name,
    summary,
    open: true,
    cwd: entry.cwd ?? null,
    viewers: entry.viewers,
    chapters: allChapters.length,
    nodes,
    steps,
    written: null,
  };
};

const cardFromSaved = (saved: SavedBoardInfo): SwitchboardCard => {
  const peek = peekSavedBoard(saved.file, saved.written);
  return {
    name: saved.name,
    title: peek.title || saved.name,
    summary: peek.summary,
    open: false,
    cwd: null,
    viewers: 0,
    chapters: peek.chapters,
    nodes: peek.nodes,
    steps: peek.steps,
    written: saved.written,
  };
};

const renderCard = (card: SwitchboardCard, now: number): string => {
  const href = `/b/${encodeURIComponent(card.name)}/`;
  const thumb = `/b/${encodeURIComponent(card.name)}/thumb.svg`;
  const showSlug = card.title.toLowerCase() !== card.name.toLowerCase();
  const counts: string[] = [];
  if (card.chapters > 1) counts.push(`${card.chapters} chapters`);
  else if (card.nodes > 0) counts.push(`${card.nodes} ${card.nodes === 1 ? 'box' : 'boxes'}`);
  if (card.steps > 0) counts.push(`${card.steps} ${card.steps === 1 ? 'step' : 'steps'}`);

  const badge = card.open
    ? `<span class="badge open"><span class="dot"></span>open${card.viewers > 0 ? ` · ${card.viewers} watching` : ''}</span>`
    : `<span class="badge closed">closed</span>`;

  const time = card.written ? `<span class="when">${esc(relativeTime(card.written, now))}</span>` : '';
  const search = `${card.name} ${card.title} ${card.summary} ${card.cwd ?? ''}`.toLowerCase();

  const cwdLabel = shortCwd(card.cwd);
  return (
    `<a class="card${card.open ? ' is-open' : ''}" href="${href}" data-status="${card.open ? 'open' : 'closed'}" data-search="${esc(search)}">` +
      `<div class="thumb"><img src="${thumb}" loading="lazy" alt=""></div>` +
      `<div class="body">` +
        `<div class="head">` +
          `<h2 class="title">${esc(card.title)}</h2>` +
          (showSlug ? `<div class="slug">${esc(card.name)}</div>` : '') +
        `</div>` +
        (card.summary ? `<p class="summary">${esc(card.summary)}</p>` : '') +
        (cwdLabel ? `<div class="cwd" title="${esc(card.cwd ?? cwdLabel)}">${esc(cwdLabel)}</div>` : '') +
        `<div class="foot">` +
          `${badge}` +
          (counts.length ? `<span class="counts">${esc(counts.join(' · '))}</span>` : '') +
          `${time}` +
        `</div>` +
      `</div>` +
    `</a>`
  );
};

export const renderSwitchboardHtml = (
  openEntries: ReadonlyArray<BoardEntry>,
  savedEntries: ReadonlyArray<SavedBoardInfo>,
  now = Date.now(),
): string => {
  const cards: SwitchboardCard[] = [
    ...openEntries.map(cardFromOpen),
    ...savedEntries.map(cardFromSaved),
  ];
  const openCount = openEntries.length;
  const closedCount = savedEntries.length;
  const totalCount = cards.length;

  const content = totalCount === 0
    ? `<div class="empty">
        <p class="empty-title">No boards yet.</p>
        <p class="empty-sub">Ask your agent to explain something on the board, or draw one from the terminal:</p>
        <code>spiega draw '{"op":"node","id":"gw","kind":"gateway","label":"API Gateway"}'</code>
      </div>`
    : `<div class="toolbar">
        <label class="search-wrap">
          <svg class="search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input id="q" type="search" placeholder="Search titles, slugs, transcripts, directories…" autocomplete="off">
        </label>
        <div class="filters" role="group" aria-label="Filter boards">
          <button type="button" class="pill on" data-filter="all">All <span class="n">${totalCount}</span></button>
          <button type="button" class="pill" data-filter="open">Open <span class="n">${openCount}</span></button>
          <button type="button" class="pill" data-filter="closed">Closed <span class="n">${closedCount}</span></button>
        </div>
      </div>
      <div class="grid" id="grid">${cards.map((c) => renderCard(c, now)).join('')}</div>
      <p class="none" id="none" hidden>No boards match that filter.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>spiega — boards</title>
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<style>
  :root{
    --paper:#f2efe7; --panel:#f8f6f0; --ink:#231e16; --muted:#6f675a; --rule:#ddd6c8;
    --soft:#e8e3d6; --accent:#c2185b; --green:#3f7a52; --green-soft:#e4f0e8;
    --sans:-apple-system,BlinkMacSystemFont,"Inter","IBM Plex Sans","Segoe UI",system-ui,sans-serif;
    --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
  }
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:var(--paper);color:var(--ink);font:14px/1.5 var(--sans)}
  header{
    position:sticky;top:0;z-index:10;
    display:flex;align-items:center;gap:12px;padding:12px 24px;
    background:color-mix(in srgb, var(--panel) 92%, transparent);
    border-bottom:1px solid var(--rule);backdrop-filter:blur(6px);
  }
  .brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink);font-weight:700;font-size:15px}
  .brand img{width:24px;height:24px;display:block}
  .crumb{color:var(--muted);font-weight:500}
  .stats{margin-left:auto;font:500 12px/1 var(--mono);color:var(--muted)}
  main{max-width:1280px;margin:0 auto;padding:24px 24px 56px}
  .toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:22px}
  .search-wrap{position:relative;flex:1 1 280px;max-width:440px}
  .search-icon{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
  #q{
    width:100%;padding:9px 12px 9px 36px;border-radius:10px;
    border:1.5px solid var(--rule);background:var(--panel);color:var(--ink);
    font:inherit;font-size:13.5px;outline:none;transition:border-color .15s ease;
  }
  #q:focus{border-color:var(--ink)}
  .filters{display:flex;flex-wrap:wrap;gap:6px}
  .pill{
    display:inline-flex;align-items:center;gap:6px;
    padding:7px 12px;border-radius:999px;border:1.5px solid var(--rule);
    background:var(--panel);color:var(--ink);font:600 12.5px/1 var(--sans);
    cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease;
  }
  .pill:hover{border-color:var(--ink)}
  .pill.on{background:var(--ink);border-color:var(--ink);color:var(--paper)}
  .pill .n{font:500 11px/1 var(--mono);opacity:.72}
  .grid{
    display:grid;gap:18px;
    grid-template-columns:repeat(auto-fill, minmax(272px, 1fr));
  }
  .card{
    display:flex;flex-direction:column;text-decoration:none;color:var(--ink);
    background:var(--panel);border:1.5px solid var(--ink);border-radius:14px;
    box-shadow:3px 3px 0 var(--soft);overflow:hidden;
    transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease;
  }
  .card:hover{transform:translateY(-2px);border-color:var(--accent);box-shadow:5px 5px 0 var(--accent)}
  .card[hidden]{display:none}
  .thumb{
    height:152px;background:var(--paper);border-bottom:1px solid var(--rule);
    display:grid;place-items:center;padding:10px;overflow:hidden;
  }
  .thumb img{max-width:100%;max-height:100%;width:auto;height:auto;display:block}
  .body{display:flex;flex-direction:column;gap:6px;padding:12px 14px 13px;flex:1}
  .head{display:flex;flex-direction:column;gap:2px}
  .title{
    margin:0;font-size:15px;font-weight:700;line-height:1.3;letter-spacing:-.01em;
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  }
  .slug{font:500 11px/1.3 var(--mono);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .summary{
    margin:0;font-size:13px;line-height:1.45;color:var(--muted);
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  }
  .cwd{
    font:500 11px/1.3 var(--mono);color:var(--muted);
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    padding:2px 6px;border-radius:5px;background:var(--soft);align-self:flex-start;max-width:100%;
  }
  .foot{
    display:flex;align-items:center;flex-wrap:wrap;gap:8px;
    margin-top:auto;padding-top:6px;font:500 11px/1.2 var(--mono);color:var(--muted);
  }
  .badge{
    display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:999px;
    font:600 10.5px/1 var(--mono);letter-spacing:.02em;
  }
  .badge.open{background:var(--green-soft);color:var(--green)}
  .badge.open .dot{width:6px;height:6px;border-radius:50%;background:var(--green)}
  .badge.closed{background:var(--soft);color:var(--muted)}
  .when{margin-left:auto}
  .none{text-align:center;color:var(--muted);padding:40px 0;font-size:14px}
  .empty{
    max-width:560px;margin:48px auto;padding:28px 24px;text-align:center;
    background:var(--panel);border:1.5px solid var(--ink);border-radius:16px;
    box-shadow:4px 4px 0 var(--soft);
  }
  .empty-title{margin:0 0 6px;font-size:17px;font-weight:700}
  .empty-sub{margin:0 0 14px;color:var(--muted)}
  .empty code{
    display:inline-block;max-width:100%;overflow-x:auto;padding:8px 12px;border-radius:8px;
    background:var(--paper);border:1px solid var(--rule);font:12px/1.4 var(--mono);
  }
  @media (max-width:600px){
    header{padding:10px 16px}
    main{padding:16px 16px 40px}
    .grid{grid-template-columns:1fr}
  }
</style>
</head>
<body>
<header>
  <a class="brand" href="/">
    <img src="/icon.svg" alt="">
    <span>spiega</span>
    <span class="crumb">/ Boards</span>
  </a>
  <div class="stats">${openCount} open · ${closedCount} saved</div>
</header>
<main>${content}</main>
<script>
(() => {
  const q = document.getElementById('q');
  const grid = document.getElementById('grid');
  const none = document.getElementById('none');
  if (!grid) return;
  const cards = [...grid.querySelectorAll('.card')];
  const pills = [...document.querySelectorAll('.pill')];
  let status = 'all';
  const apply = () => {
    const term = (q?.value || '').trim().toLowerCase();
    let shown = 0;
    for (const card of cards) {
      const okStatus = status === 'all' || card.dataset.status === status;
      const okSearch = !term || (card.dataset.search || '').includes(term);
      const show = okStatus && okSearch;
      card.hidden = !show;
      if (show) shown++;
    }
    if (none) none.hidden = shown > 0;
  };
  q?.addEventListener('input', apply);
  for (const pill of pills) {
    pill.addEventListener('click', () => {
      status = pill.dataset.filter || 'all';
      for (const p of pills) p.classList.toggle('on', p === pill);
      apply();
    });
  }
})();
</script>
</body>
</html>`;
};
