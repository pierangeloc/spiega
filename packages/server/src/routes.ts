/* ============================================================
   The board server's read routes on Effect's HttpRouter.

   The read routes (board state, identity, board list, index, event stream and
   static assets), the write routes (draw, settle, close) and the routes that
   draw the board into a file (export, snapshot, snapshot.svg). Paths, status
   codes, headers and response shapes match what src/board/server.js answered
   byte for byte so the board page, CLI and MCP clients keep working
   unchanged.
   ============================================================ */

import fs from 'node:fs/promises';
import path from 'node:path';
import { Effect, Layer } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { SpiegaConfig, type SpiegaConfigShape } from './config.js';
import { applyOps, emptyBoard, enrichBodyRefs, pictures, remarkKey, remarksOf, type Board, type ExportOptions, type Measured } from './board.js';
import {
  ApplyFailed, BoardNotFound, InvalidJson, NoSuchChapter, NotJson, RenderFailed, messageOf, reply,
} from './errors.js';
import { renderSwitchboardHtml } from './index-page.js';
import { draw, settle } from './ops.js';
import { SecurityMiddleware, isJsonContentType } from './security.js';
import { BoardStore, type BoardEntry } from './store.js';

export const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
};

const esc = (s: string): string =>
  String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );

const notFound = (): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text('not found', { status: 404 });

const baseOf = (config: SpiegaConfigShape, hostHeader: string | undefined): string =>
  config.baseUrl() || `http://${hostHeader || `127.0.0.1:${config.port}`}`;

const serveStaticFile = (
  filePath: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.tryPromise(() => fs.readFile(filePath)).pipe(
    Effect.map((buf) =>
      HttpServerResponse.uint8Array(
        new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        {
          status: 200,
          contentType: MIME[path.extname(filePath)] || 'application/octet-stream',
        },
      ),
    ),
    Effect.catch(() => Effect.succeed(notFound())),
  );

const renderIndex = (
  store: BoardStore['Service'],
): HttpServerResponse.HttpServerResponse => {
  const open = store.listOpen();
  const saved = store.listSaved();
  if (open.length === 1 && saved.length === 0) {
    return HttpServerResponse.redirect(`/b/${encodeURIComponent(open[0].name)}/`, {
      status: 302,
    });
  }
  const html = renderSwitchboardHtml(open, saved);
  return HttpServerResponse.text(html, { status: 200, contentType: 'text/html; charset=utf-8' });
};

const missingBoardJson = (name: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(
    { ok: false, error: `no board named "${name}"` },
    { status: 404 },
  );

const missingBoardHtml = (name: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(
    `<!doctype html><meta charset=utf-8><title>no board</title>` +
      `<body style="font:14px system-ui;padding:3rem">No board named <b>${esc(name)}</b> here. ` +
      `<a href="/">The ones there are</a>.`,
    { status: 404, contentType: 'text/html' },
  );

export const ReadRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const config = yield* SpiegaConfig;
    const store = yield* BoardStore;

    // The icon. The board page itself is one built file with nothing to fetch.
    yield* router.add(
      'GET',
      '/icon.svg',
      serveStaticFile(path.join(config.rootDir, 'docs', 'logo', 'spiega-mark.svg')),
    );

    // Index page (or redirect when there is a single live board and no saved logs).
    const indexHandler = Effect.sync(() => renderIndex(store));
    yield* router.add('GET', '/', indexHandler);
    yield* router.add('GET', '/index.html', indexHandler);

    // Board list (also the probe `spiegaAt` uses to identify a spiega server).
    yield* router.add(
      'GET',
      '/boards',
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest;
        const base = baseOf(config, req.headers.host);
        const open = store.listOpen().map((e) => ({
          name: e.name,
          url: `${base}/b/${e.name}`,
          open: true,
          rev: e.board.rev,
          nodes: e.board.nodes.length,
          viewers: e.viewers,
        }));
        const saved = store.listSaved().map((s) => ({
          name: s.name,
          url: `${base}/b/${s.name}`,
          open: false,
          written: s.written,
        }));
        return HttpServerResponse.jsonUnsafe(
          { ok: true, pid: process.pid, url: base, boards: [...open, ...saved] },
          { status: 200 },
        );
      }),
    );

    // /b/:name redirects to /b/:name/ so the board page resolves its API off its path.
    yield* router.add(
      'GET',
      '/b/:name',
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        return HttpServerResponse.redirect(`/b/${encodeURIComponent(name)}/`, {
          status: 302,
        });
      }),
    );

    // Board page: reopens a persisted board on disk if not currently held.
    yield* router.add(
      'GET',
      '/b/:name/',
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        const base = baseOf(config, req.headers.host);
        const entry = store.get(name) ?? store.reopen(name, `${base}/b/${name}`);
        if (!entry) return missingBoardHtml(name);
        return yield* serveStaticFile(
          path.join(config.rootDir, 'src', 'board', 'index.html'),
        );
      }),
    );

    // Board state (JSON, never reopens a dropped board).
    yield* router.add(
      'GET',
      '/b/:name/state',
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        const entry = store.get(name);
        if (!entry) return missingBoardJson(name);
        return HttpServerResponse.jsonUnsafe(entry.board, { status: 200 });
      }),
    );

    // Identity route (window title, `spiega boards`, and saving status).
    yield* router.add(
      'GET',
      '/b/:name/whoami',
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        const entry = store.get(name);
        if (!entry) return missingBoardJson(name);
        return HttpServerResponse.jsonUnsafe(
          { name: entry.name, pid: process.pid, viewers: entry.viewers, ...store.saving(entry.name) },
          { status: 200 },
        );
      }),
    );

    yield* router.add(
      'GET',
      '/b/:name/events',
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        const entry = store.get(name);
        if (!entry) return missingBoardJson(name);
        return HttpServerResponse.stream(
          entry.events.stream(() => entry.board, () => store.saving(name)),
          {
            contentType: 'text/event-stream',
            headers: {
              'cache-control': 'no-cache',
              connection: 'keep-alive',
              'x-accel-buffering': 'no',
            },
          },
        );
      }),
    );
  }),
);

/* The most a body may be before it is refused as unreadable. */
const MAX_BODY = 4e6;

/* What the last audit of each chapter of a board found, by the chapter's
   number, so the next audit says only what has changed since (#209). Keyed by
   the board, which is the one object a held board keeps for as long as it is
   held: a chapter is a fresh object every time it is amended. Memory only —
   after a restart a board is told once more what is true of it, which is the
   cheap way for this to be wrong. A clear starts the count again, since the
   chapters it measured are gone. */
const measured = new WeakMap<Board, Map<number, Measured>>();
const measuredOn = (board: Board, cleared: boolean): Map<number, Measured> => {
  let seen = measured.get(board);
  if (!seen || cleared) measured.set(board, seen = new Map());
  return seen;
};

/* Which of a board's remarks the agent has been handed, so that asking again
   hands over only what is new. Server state, held in memory because it is on
   nobody's critical path, and a restart telling an agent once more what the
   reader said is the cheap way for it to be wrong. Keyed by the board's *name*,
   not the object: a board closed and reopened in the same process is a new
   object holding the same remarks, and must not be read to the agent again. The
   remark's key carries the moment it was made, which a restore gives back (the
   `said` on the logged op), so a board cleared and drawn again does not mistake
   a new remark for one already read.

   The agent has no way to reset it: the only route that touches it advances it,
   and `all` re-reads without un-reading anything (#44). */
const delivered = new Map<string, Set<string>>();

const entryOf = (store: BoardStore['Service'], name: string): Effect.Effect<BoardEntry, BoardNotFound> => {
  const entry = store.get(name);
  return entry ? Effect.succeed(entry) : Effect.fail(new BoardNotFound({ name }));
};

/* After the board is found, so a request for a board that is gone hears "gone"
   whatever it was carrying. */
const requireJson: Effect.Effect<void, NotJson, HttpServerRequest.HttpServerRequest> = Effect.gen(
  function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    if (!isJsonContentType(req.headers['content-type'])) return yield* new NotJson();
  },
);

const jsonBody: Effect.Effect<unknown, InvalidJson, HttpServerRequest.HttpServerRequest> = Effect.gen(
  function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const text = yield* req.text.pipe(Effect.mapError((e) => new InvalidJson({ message: messageOf(e) })));
    if (text.length > MAX_BODY) return yield* new InvalidJson({ message: 'body too large' });
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (e) => new InvalidJson({ message: messageOf(e) }),
    });
  },
);

/* Draw, settle and close. Nothing here awaits a write: `draw` and `settle` apply
   the ops to the board and hand them to the log's queue, which is flushed by a
   fiber of its own (see oplog.ts). Close is the one route that waits on the
   file, and it is not on the critical path of anyone talking: it is a board
   being let go, and its last tick of ops goes with it. */
export const WriteRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const answer = <R>(
      route: Effect.Effect<HttpServerResponse.HttpServerResponse, BoardNotFound | NotJson | InvalidJson | ApplyFailed, R>,
    ) => route.pipe(Effect.catch((e) => Effect.succeed(reply(e))));

    yield* router.add(
      'POST',
      '/b/:name/op',
      answer(Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const entry = yield* entryOf(store, params.name ?? '');
        yield* requireJson;
        const body = yield* jsonBody;
        /* Capture local source snippets for any op carrying `ref` (#233).
           Returns `body` untouched with zero I/O when no op has a ref. */
        const enriched = enrichBodyRefs(body, entry.cwd ?? null);
        const req = yield* HttpServerRequest.HttpServerRequest;
        /* applyOps refuses what it can see is wrong; this is for what it
           cannot, so a malformed batch still costs one request rather than the
           process. */
        const drawn = yield* Effect.try({
          try: () => draw(entry, enriched, !!req.headers.origin),
          catch: (e) => new ApplyFailed({ message: messageOf(e) }),
        });
        /* After the broadcast, so the pane has already moved and the
           millisecond is spent on the caller's own reply rather than on the
           drawing appearing. */
        if (!drawn.wantsAudit) return HttpServerResponse.jsonUnsafe(drawn.reply, { status: drawn.status });
        /* What the audit measured that the reader will not be able to make
           out rides with the warnings, since that is the list an agent is
           told it was drawn but not drawn right (#209, #216). */
        const seen = measuredOn(entry.board, drawn.cleared);
        const found = yield* Effect.promise(() => store.audit(drawn.surface, seen.get(drawn.chapter) ?? null, entry.board.profile));
        const { warnings: measured = [], measured: now, ...audit } = found ?? {};
        if (now) seen.set(drawn.chapter, now);
        return HttpServerResponse.jsonUnsafe({
          ...drawn.reply,
          warnings: [...drawn.reply.warnings, ...measured],
          audit: found ? audit : null,
        }, { status: drawn.status });
      })),
    );

    /* What the reader has said that the agent has not been told. A POST because
       it moves the watermark; `all` is "look at the board again" and returns
       everything standing, which is still marked as delivered afterwards. */
    yield* router.add(
      'POST',
      '/b/:name/remarks',
      answer(Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const entry = yield* entryOf(store, params.name ?? '');
        yield* requireJson;
        const body = yield* jsonBody;
        const all = !!body && typeof body === 'object' && Reflect.get(body, 'all') === true;
        let seen = delivered.get(entry.name);
        if (!seen) delivered.set(entry.name, seen = new Set());
        const every = remarksOf(entry.board);
        const remarks = all ? every : every.filter((r) => !seen.has(remarkKey(r)));
        for (const r of every) seen.add(remarkKey(r));
        return HttpServerResponse.jsonUnsafe({ ok: true, remarks, total: every.length }, { status: 200 });
      })),
    );

    yield* router.add(
      'POST',
      '/b/:name/settle',
      answer(Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const entry = yield* entryOf(store, params.name ?? '');
        yield* requireJson;
        yield* Effect.try({
          try: () => settle(entry),
          catch: (e) => new ApplyFailed({ message: messageOf(e) }),
        });
        return HttpServerResponse.jsonUnsafe({ ok: true, board: entry.board }, { status: 200 });
      })),
    );

    /* Let this board go, and leave the other seven drawing. One process holds
       all of them, so stopping one is a map deletion, not a kill. */
    yield* router.add(
      'POST',
      '/b/:name/close',
      answer(Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        yield* entryOf(store, name);
        const left = yield* Effect.promise(() => store.close(name));
        return HttpServerResponse.jsonUnsafe({ ok: true, name, left }, { status: 200 });
      })),
    );
  }),
);

/* A view of the board for the export, taken off the query string exactly as
   the old route read it: `Number` of a missing chapter is 0, and a `viewing`
   that is not one of the page's tabs is a chapter's index. */
const exportOptions = (q: URLSearchParams): ExportOptions => {
  const scope = q.get('scope');
  const viewing = q.get('viewing');
  return {
    chapter: scope === 'chapter' ? Number(q.get('chapter')) : null,
    viewing: scope === 'all' && viewing !== null
      ? (viewing === 'live' || viewing === 'map' ? viewing : Number(viewing))
      : null,
    active: q.has('step') ? Number(q.get('step')) : null,
    stripSnippets: q.get('stripSnippets') === '1' || q.get('stripSnippets') === 'true',
  };
};

/* The board as a file: the interactive export, the still and the bare SVG.
   Each settles the board first, as the old routes did, so what is saved is
   the drawing a reader would see. A throw while settling or drawing costs that
   render — a 500 with the reason — and not the process every board is in.
   GET only, as the read routes are. */
export const RenderRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const answer = <R>(
      route: Effect.Effect<HttpServerResponse.HttpServerResponse, BoardNotFound | RenderFailed | NoSuchChapter, R>,
    ) => route.pipe(Effect.catch((e) => Effect.succeed(reply(e))));
    const rendering = <A>(draw: () => A): Effect.Effect<A, RenderFailed> =>
      Effect.try({ try: draw, catch: (e) => new RenderFailed({ message: messageOf(e) }) });
    const loaded = Effect.tryPromise({
      try: pictures,
      catch: (e) => new RenderFailed({ message: messageOf(e) }),
    });
    const settled = Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const entry = yield* entryOf(store, params.name ?? '');
      yield* rendering(() => settle(entry));
      return entry;
    });
    const query = Effect.gen(function* () {
      const req = yield* HttpServerRequest.HttpServerRequest;
      return new URL(req.url, 'http://x').searchParams;
    });

    // The board as one standalone file, for pasting into a PR or a doc.
    yield* router.add(
      'GET',
      '/b/:name/export',
      answer(Effect.gen(function* () {
        const { board } = yield* settled;
        const q = yield* query;
        const opts = exportOptions(q);
        const { chapter } = opts;
        if (chapter != null && (!Number.isInteger(chapter) || chapter < 0 || chapter > board.chapters.length)) {
          return yield* new NoSuchChapter();
        }
        const { exportHTML } = yield* loaded;
        const html = yield* rendering(() => exportHTML(board, opts));
        return HttpServerResponse.text(html, {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          headers: { 'content-disposition': 'attachment; filename="spiega-board.html"' },
        });
      })),
    );

    yield* router.add(
      'GET',
      '/b/:name/snapshot',
      answer(Effect.gen(function* () {
        const { board } = yield* settled;
        const q = yield* query;
        const { snapshotHTML } = yield* loaded;
        const html = yield* rendering(() => snapshotHTML(board, { active: q.get('step') }));
        return HttpServerResponse.text(html, { status: 200, contentType: 'text/html' });
      })),
    );

    yield* router.add(
      'GET',
      '/b/:name/snapshot.svg',
      answer(Effect.gen(function* () {
        const { board } = yield* settled;
        const { renderSVG } = yield* loaded;
        const { svg } = yield* rendering(() => renderSVG(board, { margin: 16, active: board.active }));
        return HttpServerResponse.text(svg, { status: 200, contentType: 'image/svg+xml' });
      })),
    );

    /* Lightweight thumbnail for the switchboard (#61). Renders open boards from
       memory and closed boards from their .jsonl log without reopening them
       into the live store, cached by (file, mtimeMs). */
    const thumbCache = new Map<string, string>();
    const EMPTY_THUMB = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><text x="120" y="64" text-anchor="middle" fill="#6f675a" font-family="ui-monospace,SF Mono,Menlo,monospace" font-size="11">empty board</text></svg>`;
    const thumbOf = (
      board: Board,
      renderSVG: Awaited<ReturnType<typeof pictures>>['renderSVG'],
    ): string => {
      const surface = board.nodes.length
        ? board
        : [...board.chapters].reverse().find((c) => c.nodes.length);
      if (!surface) return EMPTY_THUMB;
      const target = surface === board ? board : { ...board, ...surface, active: null };
      return renderSVG(target, { margin: 12, active: null, hand: false }).svg;
    };

    yield* router.add(
      'GET',
      '/b/:name/thumb.svg',
      answer(Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const name = params.name ?? '';
        const open = store.get(name);
        if (open) {
          const { renderSVG } = yield* loaded;
          const svg = yield* rendering(() => thumbOf(open.board, renderSVG));
          return HttpServerResponse.text(svg, { status: 200, contentType: 'image/svg+xml' });
        }
        const saved = store.listSaved().find((s) => s.name === name);
        if (!saved) return yield* new BoardNotFound({ name });
        const cacheKey = `${saved.file}:${saved.written}`;
        const hit = thumbCache.get(cacheKey);
        if (hit) {
          return HttpServerResponse.text(hit, {
            status: 200,
            contentType: 'image/svg+xml',
            headers: { 'cache-control': 'private, max-age=60' },
          });
        }
        const raw = yield* Effect.tryPromise({
          try: () => fs.readFile(saved.file, 'utf8'),
          catch: (e) => new RenderFailed({ message: messageOf(e) }),
        });
        const { renderSVG } = yield* loaded;
        const svg = yield* rendering(() => {
          const board = emptyBoard();
          const ops: unknown[] = [];
          for (const line of raw.split('\n')) {
            if (!line) continue;
            try { ops.push(JSON.parse(line)); } catch { /* skip malformed line */ }
          }
          if (ops.length) applyOps(board, ops);
          return thumbOf(board, renderSVG);
        });
        if (thumbCache.size >= 128) {
          const oldest = thumbCache.keys().next().value;
          if (oldest !== undefined) thumbCache.delete(oldest);
        }
        thumbCache.set(cacheKey, svg);
        return HttpServerResponse.text(svg, {
          status: 200,
          contentType: 'image/svg+xml',
          headers: { 'cache-control': 'private, max-age=60' },
        });
      })),
    );
  }),
);

/* Complete read-only Effect HTTP app with security middleware installed globally. */
export const ReadApp = Layer.mergeAll(SecurityMiddleware, ReadRoutes);

/* Every route the board server answers on Effect: what it runs. */
export const BoardApp = Layer.mergeAll(SecurityMiddleware, ReadRoutes, WriteRoutes, RenderRoutes);
