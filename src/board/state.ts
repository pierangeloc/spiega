/* ============================================================
   spiega state — the board as a list of operations.

   The agent never sends a whole board. It sends one small op at a time, in the
   order it is talking, and the board grows. That keeps the agent's turn cheap
   (a node is four fields, not a re-serialised diagram) and it is what makes the
   board feel drawn rather than published.

   The ops are also what a board is made of on disk: one JSON line per op,
   appended to ~/.spiega/boards/<id>.jsonl. Restore is this same applyOps over
   the lines read back, so there is no second representation to keep in step.
   That half lives in ./log.ts, because THIS FILE RUNS IN THE BROWSER — it is
   bundled into the board page — and a browser cannot resolve `node:fs`.
   Importing one here takes the whole page down with it.

   The same rule is why the types below arrive through `import type`: the board
   and the ops are defined as Schemas in @spiega/core, and a type import is
   erased at compile time, so `effect` never reaches the page. Decoding happens
   at POST /op, where there is a runtime to do it in.
   ============================================================ */

import type {
  Board, Boundary, Callout, Chapter, CodeRef, CodeSnippet, Edge, FlowStep, LogEntry, Node, Op,
  Placed, Placement, TranscriptLine,
} from '@spiega/core';

import { KINDS } from '../render/glyphs.js';
import { resolveProfile, valuesOf } from '../render/reading.js';
import { isRemark, lineHolding } from './remarks.js';
import { scriptSteps } from './script.js';

/* The domain, re-exported from where the reducer's callers have always asked
   for it. The renderer and the rail say `import('./state.js').Board`, and a
   board is still what this module is about even now that its shape is written
   down next door. */
export type {
  Board, Boundary, Callout, Chapter, CodeRef, CodeSnippet, Edge, FlowStep, LogEntry, Node, Op,
  Placed, Placement, TranscriptLine,
};

/* The op shapes a caller names one at a time. settle.js asks for SettleOp,
   because it builds one: the answer dagre gave, as the op that records it. */
export type SettleOp = Extract<Op, { op: 'settle' }>;
export type SayOp = Extract<Op, { op: 'say' }>;

export type Fresh = { nodes: string[], edges: string[], boundaries: string[] };
export type ApplyResult =
  | { ok: true, fresh: Fresh, op: Op }
  | { ok: false, error: string, fresh: Fresh };
export type ApplyOpsResult = { fresh: Fresh, errors: string[], warnings: string[], applied: Op[] };

/* Reading a field off a value whose shape is nobody's promise — a line of JSON
   out of a log, or an ops array a client wrote by hand. */
const field = (v: unknown, key: string): unknown =>
  v !== null && typeof v === 'object' && key in v ? Reflect.get(v, key) : undefined;

/* The fields a chapter owns. A chapter break puts these aside and starts them
   again; everything else on the board — its title, its log, its revision — is
   the explanation's and outlives any one chapter. */
export const emptySurface = (): Omit<Chapter, 'title'> => ({
  nodes: [],
  edges: [],
  boundaries: [],
  flow: [],
  callouts: [],
  transcript: [],
  groups: {},
  active: null,
  placed: {},
  settled: false,
});

export const emptyBoard = (): Board => ({
  title: '',
  chapter: '',
  chapters: [],
  nodes: [],
  edges: [],
  boundaries: [],
  flow: [],
  callouts: [],
  transcript: [],
  // group id -> the name to show for it. A phase of the explanation is named
  // by its own op, which may land before or after the steps that join it, so
  // the names live beside the flow rather than inside it.
  groups: {},
  active: null,
  placed: {},        // sticky column/row assignments — see render/layout.js
  // Every op, in the order it arrived. A board is a session, not a diagram, so
  // the order the explanation went in is part of what it holds — without this
  // the board can only ever show its final state, and the thinking that got
  // there is lost the moment it is drawn.
  log: [],
  rev: 0,
  settled: false,
});

export const LOG_CAP = 4000;

/* Nothing drawn and nothing said. A `chapter` op here is naming the surface
   rather than ending it.

   The names of phases are not counted. An agent that declares its groups and
   then names its first chapter means to use them in that chapter, and
   counting them would file a chapter with nothing in it but a dictionary —
   and take the names away from the steps that were about to use them. */
const blankSurface = (b: Board) => !b.nodes.length && !b.edges.length && !b.boundaries.length &&
  !b.callouts.length && !b.flow.length && !b.transcript.length;

/* A chapter as it is set aside, with its script already attributed.

   Which line belongs to which step is partly worked out by walking the log and
   counting `say` ops positionally (board/script.js). That walk can only line
   up with the transcript of the chapter being drawn now — the log holds every
   chapter's lines, the transcript holds one chapter's — so a finished chapter
   has to carry its own answer, resolved here while the walk still applies to
   it. The arrays themselves are handed over rather than copied: the live
   fields are replaced wholesale a line later, so nothing is shared. */
function closeChapter(board: Board): Chapter {
  const at = scriptSteps(board);
  return {
    title: board.chapter,
    nodes: board.nodes,
    edges: board.edges,
    boundaries: board.boundaries,
    flow: board.flow,
    callouts: board.callouts,
    transcript: board.transcript.map((line, i) =>
      (line.step != null || at[i] == null ? line : { ...line, step: at[i] })),
    groups: board.groups,
    active: board.active,
    placed: board.placed,
    settled: board.settled,
  };
}

/* Put a surface on the board and take back whatever was there. Called twice,
   it is a swap: the second call returns the surface the first lent out, with
   whatever has been drawn on it in between. */
function swapSurface(board: Board, to: Chapter): Chapter {
  const was: Chapter = {
    title: board.chapter,
    nodes: board.nodes, edges: board.edges, boundaries: board.boundaries,
    flow: board.flow, callouts: board.callouts, transcript: board.transcript,
    groups: board.groups,
    active: board.active, placed: board.placed, settled: board.settled,
  };
  board.chapter = to.title;
  board.nodes = to.nodes; board.edges = to.edges; board.boundaries = to.boundaries;
  board.flow = to.flow; board.callouts = to.callouts; board.transcript = to.transcript;
  board.groups = to.groups || {};
  board.active = to.active; board.placed = to.placed; board.settled = to.settled;
  return was;
}

/* Every chapter in the order it was taught, the live one last. Numbered from
   one, as the strip numbers them, because that is the number a person reads
   off the board and says out loud. */
const everyChapter = (board: Board): { title: string, live?: boolean }[] =>
  [...board.chapters.map(c => ({ title: c.title })), { title: board.chapter, live: true }];

/* The strip, written out as the person reading the board sees it. The agent
   cannot see it, which is the whole reason this exists: it is what an op about
   the explanation as a whole is answered with, and what an amendment that
   named a chapter nobody has is told instead. */
export const chapterStrip = (board: Board): string =>
  everyChapter(board)
    .map((c, i) => `${i + 1} ${c.title || 'untitled'}${c.live ? ' (being drawn)' : ''}`)
    .join(', ');

/* What is already on this board, said to whoever is about to add to it as a
   whole. Appending to a used board is often exactly right — the next chapter
   of one explanation is the point of chapters — so this reports rather than
   complains, and names the one thing the agent might not have meant. */
const standing = (board: Board): string =>
  `the strip now reads ${chapterStrip(board)}. ` +
  `Those are read as one explanation under one title; if the earlier chapters belong to a different ` +
  `explanation, clear the board and draw this one on a clean surface — a chapter never starts a new one.`;

/* What this board is already carrying, for whoever is about to draw on it, or
   null for a board with nothing on it yet — which is the usual case and wants
   no sentence at all.

   Said rather than warned, because by the time this is asked the board has
   done nothing wrong: a board belongs to its session and outlives one
   explanation, so an agent beginning a second explanation is handed the first
   one's surface, title and all. The caller adds what to do about it in its own
   vocabulary; this only says what is there (#197). */
export const boardHolds = (board: Board): string | null => {
  const title = board.title ? `"${board.title}"` : '';
  if (board.chapters.length) {
    return `this board already carries an explanation${title ? ` titled ${title}` : ''} — ` +
      `the strip reads ${chapterStrip(board)}.`;
  }
  const boxes = board.nodes.length, said = board.transcript.filter(l => !isRemark(l)).length;
  if (!boxes && !said) return null;
  const parts = [
    boxes ? `${boxes} box${boxes === 1 ? '' : 'es'}` : '',
    said ? `${said} line${said === 1 ? '' : 's'} of script` : '',
  ].filter(Boolean);
  return `this board already has ${parts.join(' and ')} on it` +
    `${title ? `, under the title ${title}` : ''}.`;
};

/* Which chapter an amendment is aimed at: the number on the strip, or the
   name on the tab. Returns an index into `everyChapter`, or a sentence saying
   why not — an agent that has the number wrong is told what the numbers are,
   because it cannot look at the board to find out.

   `want` may be missing, for the same reason every other op is read
   defensively: an amendment that never said which chapter is answered with
   the list, not with a throw. */
function chapterWanted(board: Board, want: number | string | undefined): number | string {
  const all = everyChapter(board);
  const list = chapterStrip(board);
  if (typeof want === 'number' || /^\d+$/.test(String(want))) {
    const i = Number(want) - 1;
    if (i >= 0 && i < all.length) return i;
    return `there is no chapter ${want}. The chapters are: ${list}.`;
  }
  const name = String(want).trim().toLowerCase();
  const hits = all
    .map((c, i) => ({ name: (c.title || '').trim().toLowerCase(), i }))
    .filter(c => c.name === name);
  if (hits.length === 1) return hits[0].i;
  if (!hits.length) return `no chapter is called "${want}". The chapters are: ${list}.`;
  return `"${want}" names ${hits.length} chapters, so say which by number. The chapters are: ${list}.`;
}

/* What an amendment may not carry. Each of these is about the explanation as a
   whole, not about one chapter, and inside an amendment each would do
   something nobody could mean: `clear` would wipe the board from within an
   edit to one chapter of it.

   Exported because board_amend's advertised schema is built from it
   (tools/op-schema.js). The rule and the advertisement were two lists for one
   decision, and the schema's copy told a model it could send `title` — which
   this one then refused, with a sentence (#200). One list cannot drift. It
   lives here rather than in @spiega/core because this module is bundled into
   the board page and may not value-import a bare specifier; the generator
   runs in node and reaches it by path. */
export const NOT_AMENDABLE = new Set(['amend', 'chapter', 'clear', 'title', 'profile']);

/* Draw into a chapter that is no longer the one being drawn on.

   The surface is lent to the board for the length of the amendment: its lists
   are swapped in, the ops run through exactly the same `applyOps` as anything
   else, and the surface takes its lists back. That is the whole reason this is
   small — `node`, `edge`, `remove`, `say`, `step` and `settle` all work on a
   chapter because none of them can tell the difference.

   The log is lent a scratch array meanwhile: the amendment is one entry in the
   board's log, carrying the ops it applied, rather than a handful of ops that
   would replay into the wrong chapter. */
function amendChapter(board: Board, i: number, ops: unknown[]): ApplyOpsResult {
  const live = swapSurface(board, board.chapters[i]);
  const log = board.log;
  board.log = [];
  dropIndexes(board);
  try {
    return applyOps(board, ops);
  } finally {
    // the second swap hands the amended chapter back and takes the live one
    board.chapters[i] = swapSurface(board, live);
    board.log = log;
    dropIndexes(board);
  }
}

/* An id -> index map per board and per upserted list.

   `upsert` used to scan the list for every op, which made restore O(n²) in the
   number of boxes: 4000 logged ops spent ~108 ms finding things it already
   knew. A board can hold any object, so the map lives beside it in a WeakMap
   rather than on it — the board is serialised to the browser and to snapshots,
   and an index has no business travelling with it. */

type Indexes = {
  nodes: Map<string, number>,
  edges: Map<string, number>,
  boundaries: Map<string, number>,
  callouts: Map<string, number>,
};

const INDEXES = new WeakMap<Board, Indexes>();

const indexesFor = (board: Board): Indexes => {
  const known = INDEXES.get(board);
  if (known) return known;
  const ix: Indexes = {
    nodes: new Map(),
    edges: new Map(),
    boundaries: new Map(),
    callouts: new Map(),
  };
  const fill = <T>(map: Map<string, number>, list: T[], key: (x: T) => string) =>
    list.forEach((x, i) => map.set(key(x), i));
  fill(ix.nodes, board.nodes || [], x => x.id);
  fill(ix.edges, board.edges || [], edgeId);
  fill(ix.boundaries, board.boundaries || [], x => x.id);
  fill(ix.callouts, board.callouts || [], x => x.id);
  INDEXES.set(board, ix);
  return ix;
};

/* Throw the index away rather than rebuild it here.

   A sweep removes entries from the middle of every list, so every index above
   a removed slot is wrong. Rebuilding on the spot is O(n), which would put the
   cost back on the remove; dropping it is O(1), and the next op that actually
   needs an index pays for one rebuild. A run of removes now costs one rebuild
   in total instead of one per op, and only if something is drawn afterwards. */
const dropIndexes = (board: Board) => { INDEXES.delete(board); };

/* Removes are collected and swept, not applied one at a time.

   Filtering four lists per remove made a run of n removes O(n²): every remove
   walked every list whether or not it touched anything. The ids of a run are
   collected instead, and the lists are swept once when the run ends.

   A run ends as soon as an op that can see those lists arrives. Anything else
   — a line said, a step lit, a title — commutes with removal and can stay
   behind it. That is what keeps the interleaving exact: a node drawn after
   its own removal is a new node, not a survivor of the sweep, and a callout
   added after the removal is not swept away with the thing it points at. */
type Sweep = { ids: (string | undefined)[] };

const newSweep = (): Sweep => ({ ids: [] });

const sweepRemoved = (board: Board, sweep: Sweep) => {
  const ids = sweep.ids;
  if (!ids.length) return;
  if (ids.length === 1) {
    /* One remove per POST is the common shape, and a Set lookup per entry is
       three hash lookups per edge where a comparison used to do. Four lists of
       a few thousand entries is enough for that to show, so a single id keeps
       the direct comparisons. */
    const id = ids[0];
    board.nodes = board.nodes.filter(n => n.id !== id);
    board.edges = board.edges.filter(e => e.from !== id && e.to !== id && edgeId(e) !== id);
    board.boundaries = board.boundaries.filter(b => b.id !== id);
    // a callout pointing at something that is gone has nothing to say
    board.callouts = board.callouts.filter(c => c.id !== id && c.at !== id
      && !(id !== undefined && String(c.at || '').split('>').includes(id)));
  } else {
    const gone = new Set(ids);
    board.nodes = board.nodes.filter(n => !gone.has(n.id));
    board.edges = board.edges.filter(e => !gone.has(e.from) && !gone.has(e.to) && !gone.has(edgeId(e)));
    board.boundaries = board.boundaries.filter(b => !gone.has(b.id));
    board.callouts = board.callouts.filter(c => !gone.has(c.id) && !gone.has(c.at)
      && !String(c.at || '').split('>').some(seg => gone.has(seg)));
  }
  dropIndexes(board);
  ids.length = 0;
};

/* The ops that read or write the four lists a sweep touches. `clear` is not
   here because it replaces the lists wholesale — it resets the sweep instead
   of paying for a sweep nobody will see. */
const TOUCHES_LISTS = new Set(['node', 'note', 'edge', 'callout', 'boundary', 'settle']);

const upsert = <T extends object>(
  list: T[],
  item: T,
  keyOf: (x: T) => string,
  index: Map<string, number> | null = null,
): boolean => {
  const id = keyOf(item);
  const known = index ? index.get(id) : undefined;
  const i = known != null && list[known] && keyOf(list[known]) === id
    ? known
    : list.findIndex(x => keyOf(x) === id);
  if (i >= 0) { list[i] = { ...list[i], ...item }; if (index) index.set(id, i); return false; }
  if (index) index.set(id, list.length);
  list.push(item); return true;
};

const edgeId = (e: Pick<Edge, 'from' | 'to'>): string => `${e.from}>${e.to}`;

/* An edge is keyed by its ends, so a second hop between the same two boxes
   lands on the arrow already there (#113). A conversation over time, request
   then poll then write back, is one of the most ordinary shapes there is, so
   that arrow carries the hop as a further stop — its own words and its own
   badge, lit on its own when the flow walks to it — rather than taking the
   first hop's label away.

   What tells a further hop from a correction is its step. A typo fixed, or a
   style or `via` added to a line already drawn, is the identical op shape and
   must land on the hop that is there, so only an op that brings a new label
   *and* a step the arrow does not carry yet becomes a stop. An op whose step
   the arrow already carries is about that stop, and one with a known label
   and a new step renumbers it. Everything about the line itself — `async`,
   `via`, `bend` — still lands on the line, whichever hop the op was about.

   An explicit `then` is the whole list of later hops at once, which is what a
   compacted log writes, so it is taken as given. */
const landOnPair = (was: Edge | undefined, e: Edge): Edge => {
  if (!was || e.then !== undefined || !was.label) return e;
  const { label, step, ...line } = e;
  if (!label || typeof step !== 'number') return e;
  const more = was.then || [];
  const stops = [{ label: was.label, step: was.step }, ...more];
  const byStep = stops.findIndex(s => s.step === step);
  const byLabel = stops.findIndex(s => s.label === label);
  const at = byStep >= 0 ? byStep : byLabel;
  if (at === 0) return e;
  if (at > 0) return { ...line, then: more.map((s, i) => (i === at - 1 ? { ...s, label, step } : s)) };
  return { ...line, then: [...more, { label, step }] };
};

/* Said out loud when a hop's words are lost after all: the op named no step,
   or named one that a hop with other words already carries. Nothing else
   tells the agent — the op is accepted, `fresh.edges` comes back empty
   because the edge was already known, and the drawing quietly says something
   else.

   A warning rather than a refusal, and only when a label is actually losing
   another label; a board cannot afford to be pedantic at an author
   mid-sentence. */
const overwrittenLabel = (was: Edge | undefined, e: Edge, warnings: string[]) => {
  if (!e.label || !was) return;
  const aimed = e.then === undefined && typeof e.step === 'number'
    ? [was, ...(was.then || [])].find(s => s.step === e.step)
    : was;
  if (!aimed?.label || aimed.label === e.label) return;
  warnings.push(
    `edge ${edgeId(e)}: "${e.label}" replaced "${aimed.label}" on the arrow between those boxes. ` +
    'If it is a hop of its own, give it the step it is in the flow: a second hop between the same ' +
    'two boxes draws as a further stop on that arrow when it carries a step the arrow does not.');
};

/* The array-valued fields a model writes by hand.

   `"members": "[\"a\",\"b\"]"` is not a fuzz case. The op body is JSON inside a
   tool argument, so an agent hand-writing an op has every reason to encode the
   list twice, and there is no parser on the far side to undo it. Nothing
   downstream recovers either: the renderer calls `.map` on whatever it is
   given, and a throw there happens inside a request handler, which takes the
   process — and every other board in it — down. So the door refuses it, the
   way an unknown op is refused. `flow.steps` already survives a non-array; a
   string where the elements are read is the inconsistency this closes. */
const stringIds = (value: unknown): boolean =>
  Array.isArray(value) && value.every(v => typeof v === 'string');

/* `"col": "3"` — the other thing a model writes by hand, and the one the op
   schema lets through on purpose: refusing a box over the quotes around its
   column would be pedantry mid-sentence. Converting it is this file's job
   rather than the schema's, and it has to happen here, where the op lands,
   because everything downstream does arithmetic on these fields and `"3" + 1`
   is `"31"`. The board holds the number it has always said it holds.

   A string that is not a number at all — `"w": "wide"` — is dropped and the
   agent told, the way a group it cannot use is: the box still draws, measured
   from its own words, which is exactly what happens when the field was never
   there. Converting it anyway would put NaN on the board, and NaN draws as a
   hole in the middle of somebody's explanation.

   Only the keys that arrived, so a node is on the board with the same fields
   it was drawn with. The caller hands over the fields it has taken out of the
   op, so that what comes back lands on top of the rest of them. */
const oneNumber = (
  v: number | string | undefined,
  key: string,
  what: string,
  warnings: string[],
): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  warnings.push(`${what}: "${key}" must be a number, got ${JSON.stringify(v)}; drawn without it.`);
  return undefined;
};

const counted = <K extends string>(
  fields: Partial<Record<K, number | string>>,
  keys: readonly K[],
  what: string,
  warnings: string[],
): Partial<Record<K, number>> => {
  const out: Partial<Record<K, number>> = {};
  for (const k of keys) {
    const n = oneNumber(fields[k], k, what, warnings);
    if (n !== undefined) out[k] = n;
  }
  return out;
};

const NODE_NUMBERS = ['col', 'row', 'w', 'h', 'slots', 'depth', 'replicas'] as const;

/* A box with nothing in it (#209). `{"op":"node","id":"gw"}` draws exactly
   that — every glyph letters its label and nothing else, the id never — and
   the reply used to say `1 box` and stop. It may be a deliberate spacer, so it
   is drawn, but it is said. Read off the node as it now stands rather than off
   the op, so moving a labelled box with `{"op":"node","id":"gw","col":3}` is
   not taken for drawing an empty one. A note letters its own lines and is the
   one kind this does not apply to. */
const unlabelled = (board: Board, id: string, warnings: string[]) => {
  const n = nodeAt(board, id);
  if (!n || n.kind === 'note' || String(n.label ?? '').trim()) return;
  const what = `node "${id}": no label, so `;
  if (!n.sub) warnings.push(what + 'it is drawn as an empty box.');
  else if (SUB_ALONE.has(n.kind ?? '')) warnings.push(what + `its sub "${n.sub}" is the only thing lettered on it.`);
  else warnings.push(what + `it is drawn as an empty box; its sub "${n.sub}" is only lettered under a label, ` +
    'so that is not drawn either.');
};

/* The kinds whose glyph letters a sub with no label over it. Every other glyph
   draws its words as one block that starts from the label. Written down here
   rather than found by drawing the node, which would put a render on the path
   of every node op; test/audit.mjs draws every kind to hold this to the
   glyphs. */
export const SUB_ALONE = new Set(['queue', 'formula', 'blob']);

/* An edge whose end names no box on the surface it was drawn on (#209). The
   edge is kept — the box may be on its way — but until then the arrow stubs
   into empty paper, and nothing else says so: the reducer only refuses an edge
   with no `from` or `to` at all.

   Ids are per chapter, so the likeliest cause is an edge aimed at a box from
   an earlier chapter, and that chapter is named when one has it. The fix there
   is an amendment, not drawing the box again here, which would make a second
   copy of it on a chapter it does not belong to.

   Checked once the batch is done, so an edge drawn before its boxes in the same
   batch is not taken for one that ends at nothing. */
const strayEnds = (board: Board, keys: Set<string>, warnings: string[]) => {
  for (const key of keys) {
    const i = indexesFor(board).edges.get(key);
    const e = i === undefined ? undefined : board.edges[i];
    // gone again by the end of the batch, swept with a box it ended at
    if (!e || edgeId(e) !== key) continue;
    for (const end of new Set([e.from, e.to])) {
      if (!nodeAt(board, end)) warnings.push(endsAtNothing(board, e, end));
    }
  }
};

/* The node with this id, read the way upsert reads it: through the index,
   checked against it, and looked for when the index has nothing to say. */
const nodeAt = (board: Board, id: string): Node | undefined => {
  const i = indexesFor(board).nodes.get(id);
  const n = i === undefined ? undefined : board.nodes[i];
  return n && n.id === id ? n : board.nodes.find(x => x.id === id);
};

const endsAtNothing = (board: Board, e: Edge, end: string): string => {
  const where = board.chapters.length ? 'this chapter' : 'the board';
  const said = `edge ${edgeId(e)}: no box "${end}" on ${where}, so the arrow ` +
    `${end === e.to ? 'ends' : 'starts'} at nothing.`;
  if (!board.chapters.length) return said;
  // the latest first: the chapter just before this one is where it most likely is
  for (let i = board.chapters.length - 1; i >= 0; i--) {
    const c = board.chapters[i];
    if (c.nodes === board.nodes || !c.nodes.some(n => n.id === end)) continue;
    return said + ` "${end}" is in chapter ${i + 1}${c.title ? ` (${c.title})` : ''}, and ids are per chapter: ` +
      `an edge to it belongs there, which is what board_amend is for — drawing "${end}" again here ` +
      `would put a second copy of it on this chapter.`;
  }
  return said + ' Ids are per chapter, so a box drawn in another chapter is not on this one.';
};

/* The group a step says it belongs to, tidied in place.

   Unlike `lights`, a group that arrives as something other than a string is
   not worth refusing the step over: the step still draws, still lights and
   still reads, it simply joins no phase. So the group is dropped and the
   agent is told, the way a kind with no glyph is — a header missing from the
   rail is a smaller loss than a hop missing from the flow. */
const phase = (step: FlowStep, warnings: string[]) => {
  const id = typeof step.group === 'string' ? step.group.trim() : '';
  if (!id) {
    if (step.group !== '' && typeof step.group !== 'string') {
      warnings.push(`step: "group" must be the id of a group, got ${typeof step.group}; drawn without one.`);
    }
    delete step.group;
    return;
  }
  step.group = id;
};

const waypoints = (value: unknown): boolean => Array.isArray(value) && value.every(p =>
  p && Number.isFinite(field(p, 'col')) && Number.isFinite(field(p, 'row')));

/* An op is an object with a string `op` naming the operation. Anything else is
   refused rather than read: `[null]` in an ops array — the other thing a client
   can post by hand — used to throw on `op.op` inside the request handler, which
   is the same dead process as a boundary whose members is a string. Rejecting
   it where it arrives is what lets `applyOps` keep its promise never to throw
   on input.

   Structural, and only structural: it answers "is this an op at all", not "is
   this a well-formed one". That is the honest shape of the contract — the
   field values are each refused or coerced by the case that reads them, and
   since #135 a request has been decoded against the Schema before it ever
   arrives here. */
const isOp = (op: unknown): op is Op =>
  !!op && typeof op === 'object' && !Array.isArray(op) && typeof field(op, 'op') === 'string';

/* Why it is not one, for the agent that sent it. */
const notAnOp = (op: unknown): string => {
  if (!op || typeof op !== 'object' || Array.isArray(op)) {
    const what = op === null ? 'null' : Array.isArray(op) ? 'an array' : typeof op;
    return `not an op: expected an object with a string "op", got ${what}`;
  }
  const name = field(op, 'op');
  return `not an op: "op" must be a string naming the operation, got ${name === undefined ? 'nothing' : typeof name}`;
};

/* Applying an op returns the keys of whatever is new, so the client knows what
   to animate on and what was already on the board. It also returns the ops it
   accepted, which is exactly what the log writer buffers.
   `warnings` is where applyOne says what it drew but could not draw right. */
function applyOne(board: Board, op: Op, sweep: Sweep, warnings: string[] = []): ApplyResult {
  const fresh: Fresh = { nodes: [], edges: [], boundaries: [] };
  // recorded before the switch, so a `clear` wipes the log with everything else
  const record = () => {
    board.log.push({ ...op, at: Date.now() });
    if (board.log.length > LOG_CAP) board.log.splice(0, board.log.length - LOG_CAP);
  };
  switch (op.op) {
    case 'clear': {
      const t = op.keepTitle ? board.title : '';
      // The reading profile is how the board is viewed, not what is on it, and
      // emptyBoard() has no `profile` to overwrite it with: it survives a clear.
      Object.assign(board, emptyBoard(), { title: t });
      dropIndexes(board);
      sweep.ids.length = 0;
      break;
    }
    /* A chapter break. The surface being drawn on is set aside whole and a new
       one started, so the explanation keeps everything it has taught so far
       instead of `clear` destroying it on screen — which is the only chapter
       break there used to be, and is why four chapters of one explanation
       ended up as four orphan files in ~/Downloads (#51).

       Naming an empty surface rather than setting it aside: `chapter` at the
       start of an explanation is how the first chapter gets its name, and
       pushing a blank one there would put an empty tab in front of everything
       that follows.

       A board is resolved per session and outlives one explanation, so a
       second explanation in the same conversation starts on the first one's
       surface and this appends to it — by design, and invisibly, because the
       strip is the only thing that says so and only the person can see it
       (#197). So the strip comes back as a warning whenever there is already a
       chapter behind this one: nothing is wrong with appending, and the agent
       that meant to start again cannot tell that it has not. */
    case 'chapter': {
      const title = String(op.title || '');
      if (!blankSurface(board)) {
        board.chapters.push(closeChapter(board));
        Object.assign(board, emptySurface());
        dropIndexes(board);
        sweep.ids.length = 0;
      }
      board.chapter = title;
      if (board.chapters.length) warnings.push(standing(board));
      break;
    }

    /* Something to add to a chapter already taught, or a correction to it.

       Aimed rather than entered: an agent that could *move* to chapter one
       would have to remember to come back, and the turn it forgot would put
       the rest of the explanation in the wrong chapter with nothing to say so.
       An op that names its chapter cannot be left switched on.

       It lands where it is aimed and nowhere else: what is being drawn now is
       untouched, and so is whoever is reading it. */
    case 'amend': {
      /* The ops an amendment carries are typed loosely on purpose (op.ts), so
         that an agent with one field wrong is told the field rather than the
         sixteen members of a union it is not. They go through the same door as
         anything else below. */
      const inner: unknown[] = op.ops == null ? [] : Array.isArray(op.ops) ? [...op.ops] : [op.ops];
      for (const one of inner) {
        if (isOp(one) && NOT_AMENDABLE.has(one.op)) {
          return { ok: false, fresh, error:
            `amend: "${one.op}" is about the whole explanation, not about one chapter of it, ` +
            `so it cannot go inside an amendment.` };
        }
      }
      const where = chapterWanted(board, op.chapter);
      if (typeof where === 'string') return { ok: false, fresh, error: `amend: ${where}` };
      /* The live chapter is not an amendment at all: the ops are simply drawn,
         and they log and replay as the drawing they are. */
      if (where === board.chapters.length) {
        const r = applyOps(board, inner);
        warnings.push(...r.warnings);
        if (r.errors.length) return { ok: false, fresh: r.fresh, error: r.errors.join('; ') };
        return { ok: true, fresh: r.fresh, op: { op: 'amend', chapter: where + 1, ops: r.applied } };
      }
      const r = amendChapter(board, where, inner);
      warnings.push(...r.warnings);
      if (r.errors.length) return { ok: false, fresh: r.fresh, error: r.errors.join('; ') };
      // logged as one entry, carrying what actually landed
      board.log.push({ op: 'amend', chapter: where + 1, ops: r.applied, at: Date.now() });
      if (board.log.length > LOG_CAP) board.log.splice(0, board.log.length - LOG_CAP);
      board.rev++;
      return { ok: true, fresh: r.fresh, op: { op: 'amend', chapter: where + 1, ops: r.applied } };
    }

    /* The title is the explanation's, not a chapter's, so retitling a board
       that already holds chapters renames every one of them — which is how
       #197 was first noticed: the new explanation's title arrived over the old
       one, with the old one's chapters still underneath it. */
    case 'title':
      board.title = op.text || '';
      if (board.chapters.length) warnings.push(standing(board));
      break;

    /* Which reading profile the board is read under (#223). Any name is
       recorded, because refusing one would lose the line from the log; one this
       build has no preset for is said here, to the agent, and drawn as a banner
       on the board, and is read under the defaults meanwhile. What lands in the
       log is the op with the numbers the name stands for filled in, so a replay
       or a screenshot is traceable to its settings even if the preset is
       retuned. */
    case 'profile': {
      const r = resolveProfile({ name: op.name, values: op.values });
      warnings.push(...r.problems);
      const named = r.problems.length === 0 || !!op.values;
      const values = named ? valuesOf(r.profile) : undefined;
      op = values ? { ...op, values } : op;
      board.profile = values ? { name: op.name, values } : { name: op.name };
      break;
    }

    /* A line may name the step it explains, so the rail can light the part of
       the script the current step is about — `step` is the number as it shows
       on the board (1-based), `edge` survives steps being reordered. Neither
       is required: see board/script.js for what happens without them. */
    case 'say': {
      const line: TranscriptLine = { text: String(op.text || ''), at: Date.now() };
      if (op.step != null && Number.isFinite(Number(op.step))) line.step = Math.max(0, Number(op.step) - 1);
      if (op.edge) line.edge = String(op.edge);
      board.transcript.push(line);
      break;
    }

    /* The reader talking back (#44). Lands in the transcript beside what was
       said, in the order it happened, with a `by` on it so that everything which
       counts what was *said* can step round it (see remarks.ts).

       About a box or an arrow (`on`) or a line of the script (`line`), and
       optionally about some words in it (`quote`). On a script line the quote
       outranks the number: a number is what the person was looking at, a quote
       is what they meant, and a say line has no id to be found by. An anchor
       that matches nothing is not refused — the reader is not mid-sentence and
       cannot be asked again — it lands and the board says where it ended up
       (remarks.ts `standing`). */
    case 'remark': {
      const text = String(op.text ?? '').trim();
      if (!text) return { ok: false, error: 'remark: "text" is empty', fresh };
      const quote = typeof op.quote === 'string' ? op.quote.trim() : '';
      /* The moment it was made, taken from the op when it has one: a log read
         back at a restore must not re-stamp every remark, or what the agent had
         been shown would be shown again under new names. */
      const said = op.said != null && Number.isFinite(Number(op.said)) ? Number(op.said) : Date.now();
      op = { ...op, said };
      const entry: TranscriptLine = { text, at: said, by: 'reader' };
      if (op.on != null && String(op.on)) entry.on = String(op.on);
      else if (op.line != null) {
        const t = board.transcript;
        let i = Number(op.line) - 1;
        if (!Number.isInteger(i) || i < 0 || i >= t.length || isRemark(t[i])) {
          return { ok: false, error: `remark: there is no line ${op.line} of the script to remark on`, fresh };
        }
        if (quote) {
          const held = lineHolding(board, quote, i);
          if (held >= 0) i = held;
        }
        entry.line = i;
        // the log carries where it landed, so a replay does not have to decide again
        op = { ...op, line: i + 1 };
      } else {
        return { ok: false, error: 'remark: say what it is about \u2014 "on" (a box id, or from>to for an arrow) or "line" (a line of the script)', fresh };
      }
      if (quote) entry.quote = quote;
      board.transcript.push(entry);
      break;
    }

    /* A person taking back their own remark. Marked rather than spliced out, so
       that no line after it renumbers: `tag`, the rail and what an agent was
       told all count lines. */
    case 'unremark': {
      const line = board.transcript[Number(op.line) - 1];
      if (!line || !isRemark(line)) return { ok: false, error: `unremark: line ${op.line} is not a remark`, fresh };
      line.gone = true;
      break;
    }

    /* Tie a line already on the board to a step — or untie it. Lines are said
       as the explanation goes, and which step they turn out to be about is
       often only clear afterwards; without this the only way to fix a tag is
       to run the whole explanation again, which is exactly what the board
       exists to avoid. `line` counts from 1, as the rail shows them; `match`
       finds the line by its words, which is what an agent actually has. */
    case 'tag': {
      const t = board.transcript;
      let i = -1;
      if (op.match != null) {
        const needle = String(op.match).toLowerCase();
        i = t.findIndex(e => !isRemark(e) && e.text.toLowerCase().includes(needle));
        if (i < 0) return { ok: false, error: `tag: no line matching "${op.match}"`, fresh };
      } else {
        i = Number(op.line) - 1;
        if (!Number.isInteger(i) || i < 0 || i >= t.length) {
          return { ok: false, error: `tag: there is no line ${op.line} (the board has ${t.length})`, fresh };
        }
      }
      const line = t[i];
      if (isRemark(line)) return { ok: false, error: `tag: line ${i + 1} is the reader's remark, not a line of the script`, fresh };
      // `step: null` or `off` clears, so a wrong tag can be taken back
      const off = op.step === null || op.step === 'off' || op.step === false;
      delete line.step; delete line.edge; delete line.untied;
      if (off) line.untied = true;
      if (!off && op.step != null && Number.isFinite(Number(op.step))) line.step = Math.max(0, Number(op.step) - 1);
      if (!off && op.edge) line.edge = String(op.edge);
      break;
    }

    case 'note':
    case 'node': {
      const { op: _op, col, row, w, h, slots, depth, replicas, ...fields } = op;
      // `lines` is text, not ids, but the same two callers read it as a list
      if (fields.lines !== undefined && !stringIds(fields.lines)) {
        return { ok: false, error: `${op.op}: "lines" must be an array of strings`, fresh };
      }
      const id = fields.id || (fields.label || 'n').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      /* A kind nobody has a glyph for falls back to a service box, so the board
         says something confidently wrong rather than nothing — a datastore the
         agent asked for, drawn as a plain box, and no way for it to find out.
         The op still lands: a wrong outline mid-sentence beats a missing box,
         and the agent can redraw the node once it has been told. */
      if (op.op === 'node' && fields.kind && !KINDS.includes(fields.kind)) {
        warnings.push(`node "${id}": no glyph for kind "${fields.kind}", drawn as a service. Kinds: ${KINDS.join(', ')}.`);
      }
      const numbers = counted({ col, row, w, h, slots, depth, replicas }, NODE_NUMBERS,
        `${op.op} "${id}"`, warnings);
      const n: Node = { ...fields, ...numbers, id,
        kind: op.op === 'note' ? 'note' : (fields.kind || 'service') };
      if (upsert(board.nodes, n, x => x.id, indexesFor(board).nodes)) fresh.nodes.push(n.id);
      if (op.op === 'node') unlabelled(board, id, warnings);
      /* Keep frozen slots current without pinning feedback nodes, or mutating
         the coordinates held by an earlier settle op in the log.

         `hasOwn`, not a truthiness test: a node called `toString` found the
         prototype's method sitting in `placed`, and froze itself at a position
         made of two undefineds. Every id on the board comes from an agent, so
         every lookup keyed by one asks for the object's own. */
      if (Object.hasOwn(board.placed, id)) {
        board.placed[id] = {
          col: numbers.col ?? board.placed[id].col,
          row: numbers.row ?? board.placed[id].row,
        };
      }
      break;
    }

    case 'edge': {
      const { op: _op, step, then, ...fields } = op;
      if (!fields.from || !fields.to) break;
      if (fields.via !== undefined && !waypoints(fields.via)) {
        return { ok: false, error: 'edge: via must be an array of finite col and row pairs', fresh };
      }
      if (then !== undefined && !(Array.isArray(then) && then.every(s =>
        s && typeof s === 'object' && (s.label === undefined || typeof s.label === 'string')))) {
        return { ok: false, error: 'edge: then must be an array of hops, each with a label and a step', fresh };
      }
      const what = `edge ${fields.from}>${fields.to}`;
      /* `step` is the badge this arrow carries, and `null` is how an arrow is
         told not to carry one — so it passes through where a number is
         converted. */
      const badgeOf = (v: number | string | null | undefined) =>
        (v === null ? null : oneNumber(v, 'step', what, warnings));
      const badge = badgeOf(step);
      const e: Edge = { ...fields, from: fields.from, to: fields.to,
        ...(badge === undefined ? {} : { step: badge }),
        ...(then === undefined ? {} : { then: then.map(s => {
          const n = badgeOf(s.step);
          return { ...(s.label === undefined ? {} : { label: s.label }), ...(n === undefined ? {} : { step: n }) };
        }) }) };
      const ix = indexesFor(board).edges;
      const known = ix.get(edgeId(e));
      const was = known != null && board.edges[known] && edgeId(board.edges[known]) === edgeId(e)
        ? board.edges[known] : board.edges.find(x => edgeId(x) === edgeId(e));
      overwrittenLabel(was, e, warnings);
      if (upsert(board.edges, landOnPair(was, e), edgeId, ix)) fresh.edges.push(edgeId(e));
      break;
    }

    /* A label joined to a point by a leader line — "this edge, here, is the
       retried one". Every other label on the board is attached to the thing it
       names, which leaves no way to say something *about* a thing without
       crowding it. */
    case 'callout': {
      const { op: _op, wrap, ...fields } = op;
      const id = fields.id || `callout-${(fields.at || '').replace(/[^a-z0-9]+/gi, '-')}-${board.callouts.length}`;
      const c: Callout = { ...fields, ...counted({ wrap }, ['wrap'], `callout "${id}"`, warnings), id };
      if (upsert(board.callouts, c, x => x.id, indexesFor(board).callouts)) fresh.boundaries.push(c.id);
      break;
    }

    case 'boundary': {
      const { op: _op, ...fields } = op;
      if (fields.members !== undefined && !stringIds(fields.members)) {
        return { ok: false, error: 'boundary: "members" must be an array of string ids', fresh };
      }
      const id = fields.id || (fields.label || 'b').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const b: Boundary = { ...fields, id };
      if (upsert(board.boundaries, b, x => x.id, indexesFor(board).boundaries)) fresh.boundaries.push(b.id);
      break;
    }

    case 'step': {
      const { op: _op, _i, ...step } = op;
      /* A string here would not throw — `new Set('ab')` is the two characters —
         it would light nothing and say nothing, which is the harder failure to
         notice. Refused for the same reason as members. */
      if (step.lights !== undefined && !stringIds(step.lights)) {
        return { ok: false, error: 'step: "lights" must be an array of string ids', fresh };
      }
      const hop: FlowStep = { ...step, ...counted({ _i }, ['_i'], 'step', warnings) };
      if (hop.group !== undefined) phase(hop, warnings);
      board.flow.push(hop);
      break;
    }

    /* The display name of a phase of the explanation.

       Only a name: a group never lists its steps, each step names its group,
       so this op may arrive before the steps that join it or long after them
       and neither order is special. A step naming a group nobody declared is
       not an error either — it groups under that id and is shown as the id,
       because the alternative is an op refused in the middle of somebody
       talking over nothing worse than a missing label. */
    case 'group': {
      const id = String(op.id || '').trim();
      if (!id) return { ok: false, error: 'group: "id" must name the group', fresh };
      board.groups[id] = op.label == null ? id : String(op.label);
      break;
    }

    case 'flow': {
      const steps = Array.isArray(op.steps) ? op.steps : [];
      // a whole flow arrives through this op, so it carries the same field
      const bad = steps.findIndex(s => s && s.lights !== undefined && !stringIds(s.lights));
      if (bad >= 0) {
        return { ok: false, error: `flow: steps[${bad}].lights must be an array of string ids`, fresh };
      }
      board.flow = steps.map(s => {
        const { _i, ...rest } = s;
        const step: FlowStep = { ...rest, ...counted({ _i }, ['_i'], 'flow', warnings) };
        if (step.group !== undefined) phase(step, warnings);
        return step;
      });
      break;
    }

    /* Which step the board is walking. A step that is not a number is nothing
       to walk to, so it focuses nothing — `Number('later')` used to leave NaN
       in `active`, and a rail asked to light hop NaN lights nothing while the
       board insists something is focused. */
    case 'focus': {
      const step = op.step == null ? undefined : oneNumber(op.step, 'step', 'focus', warnings);
      board.active = step === undefined ? null
        : Math.max(0, Math.min(board.flow.length - 1, step));
      break;
    }

    case 'settle': {
      const positions = op.positions;
      if (!positions || typeof positions !== 'object' || Array.isArray(positions)
        || Object.values(positions).some(p => !p || !Number.isFinite(p.col) || !Number.isFinite(p.row))) {
        return { ok: false, error: 'settle: positions must be an object of finite col and row pairs', fresh };
      }
      if (op.routes !== undefined && (!op.routes || typeof op.routes !== 'object' || Array.isArray(op.routes)
        || Object.values(op.routes).some(v => !waypoints(v)))) {
        return { ok: false, error: 'settle: routes must be an object of waypoint arrays', fresh };
      }
      // The log carries the answer, not just a request to run today's dagre.
      // Restores and browser replay therefore show exactly the same handover.
      // Compaction copies only the frozen subset. Feedback drawn since then
      // stays unpinned instead of gaining a new layout just because we saved.
      const frozen: Placed = Object.fromEntries(board.nodes.filter(n => Object.hasOwn(positions, n.id)).map(n => [n.id, {
        col: positions[n.id].col, row: positions[n.id].row,
      }]));
      const routes: Record<string, Placement[]> = {};
      for (const e of board.edges) {
        const via = op.routes?.[edgeId(e)];
        if (via?.length) {
          routes[edgeId(e)] = via.map(p => ({ col: p.col, row: p.row }));
          e.via = routes[edgeId(e)].map(p => ({ ...p }));
        } else delete e.via;
      }
      op = { op: 'settle', positions: frozen, ...(op.routes ? { routes } : {}) };
      for (const n of board.nodes) {
        if (!Object.hasOwn(frozen, n.id)) continue;
        n.col = frozen[n.id].col;
        n.row = frozen[n.id].row;
      }
      board.placed = { ...frozen };
      board.settled = true;
      break;
    }

    case 'remove': {
      // Collected, not filtered: see sweepRemoved. The placement goes now, so
      // a node re-drawn later in the same run still starts unplaced.
      sweep.ids.push(op.id);
      delete board.placed[op.id];
      break;
    }

    default: {
      // The union covers every op above; this is the branch a line of JSON takes
      // when it names something the vocabulary does not know.
      return { ok: false, error: `unknown op "${String(field(op, 'op'))}"`, fresh };
    }
  }
  if (op.op !== 'clear') record();
  board.rev++;
  return { ok: true, fresh, op };
}

/* The two doors. They take anything, because they are what refuses it: the
   browser, a log read back off disk and an amendment's inner ops all arrive
   here without having been through a compiler. */
export function applyOp(board: Board, op: unknown): ApplyResult {
  const sweep = newSweep();
  const fresh: Fresh = { nodes: [], edges: [], boundaries: [] };
  if (!isOp(op)) return { ok: false, error: notAnOp(op), fresh };
  const result = applyOne(board, op, sweep);
  sweepRemoved(board, sweep);
  return result;
}

export function applyOps(board: Board, ops: unknown): ApplyOpsResult {
  const all: Fresh = { nodes: [], edges: [], boundaries: [] };
  const errors: string[] = [];
  const warnings: string[] = [];
  const applied: Op[] = [];
  const list: unknown[] = Array.isArray(ops) ? ops : [ops];
  const sweep = newSweep();
  // the edges this batch drew, to be checked for an end at nothing once it is done
  const edges = new Set<string>();
  for (const op of list) {
    /* Checked before the sweep below, which reads `op.op`: a value that is not
       an op cannot see the lists, so it must not end the run early and flush a
       sweep nobody asked for. */
    if (!isOp(op)) { errors.push(notAnOp(op)); continue; }
    // End the run of removes before anything that can see the lists, so the
    // op is applied to the board as if each remove had landed on its own.
    if (sweep.ids.length && TOUCHES_LISTS.has(op.op)) sweepRemoved(board, sweep);
    const r = applyOne(board, op, sweep, warnings);
    if (!r.ok) errors.push(r.error);
    else applied.push(r.op);
    if (r.ok && r.op.op === 'edge' && r.op.from && r.op.to) edges.add(edgeId({ from: r.op.from, to: r.op.to }));
    for (const k of ['nodes', 'edges', 'boundaries'] as const) all[k].push(...r.fresh[k]);
  }
  sweepRemoved(board, sweep);
  strayEnds(board, edges, warnings);
  return { fresh: all, errors, warnings, applied };
}

/* The smallest op set that rebuilds the current board.

   Compaction costs the interleaving between what was said and what was drawn:
   a compacted board replays as a flat rebuild rather than as the session. That
   is acceptable only past LOG_CAP, where the in-memory log has already dropped
   its head; below it, never compact. */
export function boardOps(board: Board): Op[] {
  const ops: Op[] = [{ op: 'title', text: board.title || '' }];
  if (board.profile) ops.push({ op: 'profile', ...board.profile });
  /* Each chapter rebuilt in the order it was taught, each opened by the op
     that starts it. The first `chapter` lands on an empty surface and so only
     names it, which is exactly what it did the first time round. */
  for (const c of board.chapters) {
    ops.push({ op: 'chapter', title: c.title || '' });
    ops.push(...surfaceOps(c));
  }
  if (board.chapters.length || board.chapter) ops.push({ op: 'chapter', title: board.chapter || '' });
  /* The chapter being drawn on has not had its script attributed yet — a
     finished one froze it on the way out (closeChapter), and this one is still
     relying on the log walk that compaction is about to throw away. Resolve it
     here or every line that was attributed by having been said while a step
     was lit comes back tied to nothing, and the rail stops highlighting on a
     board long enough to have been compacted at all. */
  ops.push(...surfaceOps(board, scriptSteps(board)));
  return ops;
}

/* One surface as the ops that rebuild it. `at` is the resolved step of each
   line, for a surface whose attribution is not yet on its lines. */
function surfaceOps(s: Chapter | Board, at: (number | null)[] = []): Op[] {
  const ops: Op[] = [];
  for (const n of s.nodes) ops.push({ op: 'node', ...n });
  for (const b of s.boundaries) ops.push({ op: 'boundary', ...b });
  for (const e of s.edges) ops.push({ op: 'edge', ...e });
  for (const c of s.callouts) ops.push({ op: 'callout', ...c });
  /* Before the flow, though a group op is happy either side of its steps:
     rebuilt ops read as the board being drawn again, and a phase is named
     before the steps that belong to it. */
  for (const [id, label] of Object.entries(s.groups || {})) ops.push({ op: 'group', id, label });
  if (s.flow.length) ops.push({ op: 'flow', steps: s.flow.slice() });
  for (const [i, line] of s.transcript.entries()) {
    if (isRemark(line)) {
      ops.push({ op: 'remark', text: line.text,
        ...(line.on != null ? { on: line.on } : {}),
        ...(line.line != null ? { line: line.line + 1 } : {}),
        ...(line.quote ? { quote: line.quote } : {}), said: line.at });
      if (line.gone) ops.push({ op: 'unremark', line: i + 1 });
      continue;
    }
    const say: SayOp = { op: 'say', text: line.text };
    const step = line.step ?? at[i];
    if (step != null) say.step = step + 1;
    if (line.edge) say.edge = line.edge;
    ops.push(say);
    if (line.untied) ops.push({ op: 'tag', line: i + 1, step: null });
  }
  if (s.settled) ops.push({ op: 'settle', positions: { ...s.placed },
    routes: Object.fromEntries(s.edges.filter(e => e.via?.length).map(e => [edgeId(e), (e.via || []).map(p => ({ ...p }))])),
  });
  if (s.active != null) ops.push({ op: 'focus', step: s.active });
  return ops;
}

export { edgeId };
