/* ============================================================
   The ops, defined once.

   Until now an op's shape lived in two places that could not check each other:
   prose in docs/vocabulary.md, and the reducer's switch. An agent that got one
   wrong was told `not an op` or nothing at all, mid-sentence, with no path to
   the field that was wrong — and the thing about being mid-sentence is that
   there is no second chance to ask. This is the definition both the server and
   the MCP tool schemas read, so what an agent is told and what the board
   accepts cannot drift.

   Three decisions worth knowing before changing anything here.

   **Discriminated on `op`, not on `_tag`.** Effect's default would have been a
   second spelling of the same field, and every op log already on disk, every
   skill, every example and every integration says `op`. The wire format does
   not move.

   **Refuse what would draw nothing; describe the rest.** The reducer
   deliberately draws a kind it has no glyph for as a service box and warns,
   rather than refusing an op in the middle of somebody talking — a wrong
   outline beats a missing one, and there is no second chance to ask. So `kind`
   is a string with the known kinds in its description, where a model will read
   them, and not a literal union that would turn today's warning into a
   refusal. Numeric strings are accepted wherever the reducer reads a number
   through `Number()`, for the same reason.

   Three things are refused here that the board used to accept and then do
   nothing about, which is the failure this file exists to end: an `edge`
   missing either end, a `remove` naming nothing, and a `flow` whose `steps`
   are not a list — that last one emptied the flow in silence. Each of them
   returned `ok` to an agent that had drawn nothing.

   **Extra fields survive.** `node` and `edge` spread whatever they are given
   onto the board, and the renderer reads fields this file does not name.
   Decoding would strip them, so the server validates and passes the original
   object on. Nothing here is a filter.
   ============================================================ */

import { Schema } from 'effect';

import type { Mutable } from './mutable.js';

/* A cell, as a settled board freezes it. Finite rather than Int: the reducer
   asks only for finiteness, and a half-column is a layout the renderer can
   draw. Exported for board.ts, which freezes the same cell — an op carrying a
   position and a board holding one are the same two numbers. */
export const Cell = Schema.Struct({ col: Schema.Finite, row: Schema.Finite });

/* The waypoints a settled long edge keeps, so a restore and a browser replay
   show the same lanes without loading dagre. */
const Waypoints = Schema.Array(Cell);

const Ids = Schema.Array(Schema.String);

const str = Schema.optionalKey(Schema.String);

/* A number, or the string an agent sends instead of one. The reducer reads
   these through `Number()`, so `"3"` has always worked and a schema that
   refused it would lose a line of somebody's script to pedantry.

   Exported, like Cell, because the board holds what the op carried: a `col`
   that arrived as `"3"` is on the board as `"3"`. */
export const Num = Schema.Union([Schema.Finite, Schema.String]).annotate({
  description: 'a number; a numeric string is accepted',
});
const num = Schema.optionalKey(Num);

/* The step a line or a hop is about. `null` is how a tag is taken back, and
   the rail reads it as "tied to nothing". */
const StepRef = Schema.optionalKey(Schema.NullOr(Num));

/* The kinds with a glyph, as a model is told them. Exported because the MCP
   tool's own prose names them as well, through tools/op-schema.js — a second
   list typed out there hid `field` from every agent for as long as it was
   stale (#136). The glyph table in src/render/glyphs.ts is what the reducer
   checks against, and the suite holds the two equal. */
export const KINDS = ['service', 'gateway', 'datastore', 'queue', 'cache', 'client', 'external',
  'compute', 'note', 'formula', 'field', 'blob', 'vessel', 'particle', 'source'] as const;

/* One struct per op, in the order docs/vocabulary.md lists them, because that
   table and this file are the same document said twice and a reader will have
   one of them open beside the other. */

/* A structured code reference on a node, note, or edge (#233).
   Agents send `file` and optionally `lines: [start, end]` or `line`. The
   server captures the referenced lines (plus a few lines of context) from the
   local working tree at draw time, highlights them once on Node, and attaches
   the result under `_snippet`. The leading underscore hides `_snippet` from
   the MCP tool schema (tools/op-schema.js) while letting logs, replays and
   offline exports carry it cleanly. */
const TokenRun = Schema.Struct({
  t: Schema.String,
  c: Schema.optionalKey(Schema.String),
});

const CodeLine = Schema.Struct({
  n: Schema.Finite,
  runs: Schema.Array(TokenRun),
});

export const CodeSnippet = Schema.Struct({
  lang: Schema.String,
  start: Schema.Finite,
  end: Schema.Finite,
  lines: Schema.Array(CodeLine),
  url: Schema.optionalKey(Schema.String),
});

export const CodeRef = Schema.Struct({
  file: Schema.String.annotate({ description: 'path to the source file, relative to the workspace root' }),
  lines: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite]).annotate({
    description: '1-based inclusive [start, end] line range',
  })),
  line: Schema.optionalKey(Schema.Finite.annotate({
    description: 'single 1-based line number (shorthand for lines: [n, n])',
  })),
  _snippet: Schema.optionalKey(CodeSnippet),
}).annotate({
  description: 'optional code reference rendered as a clickable pill that opens a syntax-highlighted source peek',
});

const NodeFields = {
  id: str,
  label: str,
  sub: str,
  /* Any string. A kind with no glyph is drawn as a service and warned about,
     which is the reducer's decision and not this file's to overturn. */
  kind: Schema.optionalKey(Schema.String.annotate({ description: `one of: ${KINDS.join(', ')}` })),
  lines: Schema.optionalKey(Ids.annotate({ description: 'lines of text, not ids' })),
  body: Schema.optionalKey(Schema.String.annotate({
    description: 'body colour: tomato, mustard, mint, cobalt, blush, slate, linen or paper',
  })),
  // Layout hints. `col` and `row` win over everything; `place` is relative.
  col: num,
  row: num,
  place: Schema.optionalKey(Schema.String.annotate({
    description: 'relative placement: right-of:<id>, left-of:<id>, above:<id>, below:<id>',
  })),
  // Measured from the words unless given. Undocumented, and real.
  w: num,
  h: num,
  // Per-kind decoration: stacked boxes, slots and how many are filled, the
  // notched corner of a field, the colour of the body.
  replicas: num,
  slots: num,
  depth: num,
  notch: Schema.optionalKey(Schema.String.annotate({ description: 'left or right' })),
  tint: str,
  ref: Schema.optionalKey(CodeRef),
};

const NodeOp = Schema.Struct({ op: Schema.Literal('node'), ...NodeFields });

/* Handwriting in the margin. The same fields: the reducer runs both through
   one branch and forces the kind, so a `note` carrying a `kind` is not an
   error, it is simply overruled. */
const NoteOp = Schema.Struct({ op: Schema.Literal('note'), ...NodeFields });

const EdgeOp = Schema.Struct({
  op: Schema.Literal('edge'),
  /* Required, where the rest of this file is permissive. An edge missing
     either end used to be dropped in silence — no error, no line, and nothing
     to tell the agent which of its arrows never arrived. */
  from: Schema.String,
  to: Schema.String,
  label: str,
  async: Schema.optionalKey(Schema.Boolean),
  // The older spelling of `async: true`, and the only value read.
  style: Schema.optionalKey(Schema.String.annotate({ description: 'async' })),
  /* A badge number written on this arrow, overriding the flow's own
     numbering. It is also what tells a second hop between the same two boxes
     from a correction to the first (#113): a new label with a step the arrow
     does not carry yet is a further stop along it, and anything else lands on
     the hop already there. */
  step: Schema.optionalKey(Schema.NullOr(Num).annotate({
    description: 'the step this hop is; another edge between the same two boxes with a step of its own ' +
      'draws as a further stop on the one arrow',
  })),
  /* Every hop after the first, said at once. What a compacted log writes, and
     what an agent may write instead of one `edge` op per hop. Replaces the
     stops the arrow had. */
  then: Schema.optionalKey(Schema.Array(Schema.Struct({ label: str, step: StepRef })).annotate({
    description: 'later hops along this same arrow, in order, after the one label and step describe',
  })),
  via: Schema.optionalKey(Waypoints),
  bend: Schema.optionalKey(Schema.String.annotate({ description: 'straight, to route it as drawn' })),
  ref: Schema.optionalKey(CodeRef),
});

const BoundaryOp = Schema.Struct({
  op: Schema.Literal('boundary'),
  id: str,
  label: str,
  members: Schema.optionalKey(Ids),
});

const CalloutOp = Schema.Struct({
  op: Schema.Literal('callout'),
  id: str,
  at: str,
  label: str,
  /* A preference, not a command: the renderer may put it somewhere else, and
     an unrecognised side becomes `below` rather than an error. */
  side: Schema.optionalKey(Schema.String.annotate({
    description: 'above, below, left, right, above-left, above-right, below-left, below-right — ' +
      'or the compass letters n, s, e, w, ne, nw, se, sw',
  })),
  wrap: num,
});

/* The reader talking back (#44). A remark is written by the person looking at
   the board, never by the agent that drew it, so it is its own op rather than a
   callout with a flag: nothing the agent can send removes one, and it is not
   advertised to the agent as something to draw (tools/op-schema.js).

   `on` and not `at`, though a callout says `at`. Every log entry is stamped
   with `at: Date.now()` as it is recorded, so a field called `at` is overwritten
   by the clock the moment the op is logged.

   Anchored to a box or an arrow by `on` (an id, or `from>to`), or to a line of
   the script by `line` (counted from 1 as the rail shows them), and optionally
   to some of its words by `quote`. A quote, never an offset: an offset breaks
   silently under any redraw, and a quote that stops matching degrades to its
   parent and says so. */
const RemarkOp = Schema.Struct({
  op: Schema.Literal('remark'),
  on: str,
  line: num,
  quote: str,
  text: Schema.String,
  /* When it was written, in ms. Stamped by the reducer on the first landing and
     carried by the logged op from then on, so a restore or a compaction gives
     the remark back the moment it was made and not the moment it was replayed:
     "what has the agent been shown" is keyed on it. */
  said: num,
});

/* A person taking back their own remark. `line` is the remark's place in the
   script, as the rail counts it. Nothing advertises this to an agent: an agent
   answers a remark and never deletes one. */
const UnremarkOp = Schema.Struct({ op: Schema.Literal('unremark'), line: Num });

/* A hop of the flow. `step` is what is drawn in the tag, which is a label and
   not an index — a hop numbered `2a` is somebody's perfectly good
   explanation. */
const StepFields = {
  edge: str,
  step: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
  lights: Schema.optionalKey(Ids),
  group: str,
  label: str,
  /* Written onto the live flow by the renderer as it numbers the hops, and
     re-emitted inside a `flow` op when a long board is compacted — so a log
     this schema has to read back carries them.

     The leading underscore is load-bearing: tools/op-schema.js drops
     `_`-prefixed fields from what MCP advertises, so these are accepted and
     never offered (#201). A model told about `_n` has learnt noise at best,
     and at worst that it may number the hops itself. */
  _n: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  _i: num,
};

const StepOp = Schema.Struct({ op: Schema.Literal('step'), ...StepFields });

const GroupOp = Schema.Struct({
  op: Schema.Literal('group'),
  id: Schema.String,
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const FlowOp = Schema.Struct({
  op: Schema.Literal('flow'),
  /* A flow replaces every hop at once. Anything but a list of them used to
     empty the flow quietly, which is the loudest thing on the board
     disappearing without a word. */
  steps: Schema.optionalKey(Schema.Array(Schema.Struct(StepFields))),
});

const SayOp = Schema.Struct({
  op: Schema.Literal('say'),
  text: str,
  step: StepRef,
  edge: str,
});

const TagOp = Schema.Struct({
  op: Schema.Literal('tag'),
  // Which line: counted from 1 as the rail shows them, or found by its words.
  line: num,
  match: str,
  /* `null`, `false` and `"off"` all take a tag back. Three spellings because
     the op is a correction and a correction is typed in a hurry. */
  step: Schema.optionalKey(Schema.Union([Num, Schema.Null, Schema.Boolean]).annotate({
    description: 'the step, counting from 1; null, false or "off" unties the line',
  })),
  edge: str,
});

const TitleOp = Schema.Struct({ op: Schema.Literal('title'), text: str });

const FocusOp = Schema.Struct({ op: Schema.Literal('focus'), step: StepRef });

const RemoveOp = Schema.Struct({
  op: Schema.Literal('remove'),
  // Required for the reason edge's ends are: a remove with no id removed
  // nothing and said nothing.
  id: Schema.String,
});

const ClearOp = Schema.Struct({
  op: Schema.Literal('clear'),
  keepTitle: Schema.optionalKey(Schema.Boolean),
});

const ChapterOp = Schema.Struct({ op: Schema.Literal('chapter'), title: str });

/* Which reading profile the board is read under (#223), recorded as an op so
   the log, a replay and a compaction all carry it. `values` are the numbers the
   name stood for when it was chosen (src/render/reading.ts); the reducer reads
   them over the named preset, so a screenshot is traceable to its settings. The
   name is any string: one this build has no preset for is shown on the board as
   a banner, and refusing it here would only lose the log line. */
const ProfileOp = Schema.Struct({
  op: Schema.Literal('profile'),
  name: Schema.String,
  values: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
});

const SettleOp = Schema.Struct({
  op: Schema.Literal('settle'),
  /* Optional, because the two spellings arrive at the same route. An agent
     asks for a settle with a bare `{"op":"settle"}` and never writes
     coordinates; `applySettlingOps` resolves that into the recorded answer
     before the reducer sees it, which is why a log carries positions and a
     request does not. The reducer refuses a bare one for exactly that reason,
     and it is right to — by then it should have been resolved. */
  positions: Schema.optionalKey(Schema.Record(Schema.String, Cell)),
  routes: Schema.optionalKey(Schema.Record(Schema.String, Waypoints)),
});

/* Ops aimed at a chapter already taught.

   The ops it carries are checked one at a time rather than as a union here,
   and `reasonFor` below is where that happens. Two reasons, and both are about
   what the agent is told. A union's complaint about one bad inner op is a list
   of the sixteen members it is not, which is a wall of JSON where a field name
   was wanted. And an inner op that is *shaped* perfectly well may still be
   refused for being the wrong kind of thing to put in an amendment — `title`
   and `clear` are about the whole explanation — which is the reducer's rule,
   stated there in a sentence worth keeping. So this says only what an
   amendment looks like from the outside; its contents are somebody else's
   sentence to finish. */
const Payload = Schema.Record(Schema.String, Schema.Unknown);

const AmendOp = Schema.Struct({
  op: Schema.Literal('amend'),
  chapter: Schema.optionalKey(Schema.Union([Num, Schema.String]).annotate({
    description: 'the chapter: its number on the strip, counting from 1, or its exact title',
  })),
  ops: Schema.optionalKey(Schema.Union([Payload, Schema.Array(Payload)])),
});

/* The members by the name they go by on the wire. One table rather than a
   bare union, because an op that names itself can be checked *as that op*: a
   union mismatch can only list every member it is not, which for seventeen
   members is a wall of JSON where a model needed one field name. */
export const OPS = {
  node: NodeOp,
  note: NoteOp,
  edge: EdgeOp,
  boundary: BoundaryOp,
  callout: CalloutOp,
  remark: RemarkOp,
  unremark: UnremarkOp,
  step: StepOp,
  group: GroupOp,
  flow: FlowOp,
  say: SayOp,
  tag: TagOp,
  title: TitleOp,
  focus: FocusOp,
  remove: RemoveOp,
  chapter: ChapterOp,
  profile: ProfileOp,
  amend: AmendOp,
  clear: ClearOp,
  settle: SettleOp,
} as const;

export const OP_NAMES = Object.keys(OPS) as (keyof typeof OPS)[];

/** Every op there is. The type the board, the reducer and the tools all speak. */
export const Op = Schema.Union(Object.values(OPS));
export type Op = Mutable<typeof Op.Type>;

/* Compiled once, here, rather than per request: these are on the critical path
   of somebody talking. A guard is ~0.1 µs, against a 200 µs budget for the
   whole of POST /op, and the message — which allocates and formats — is built
   only for an op that is actually wrong. */
const guards = new Map(OP_NAMES.map(name => [name, Schema.is(OPS[name])] as const));
const decoders = new Map(OP_NAMES.map(name => [name, Schema.decodeUnknownResult(OPS[name])] as const));

/* Why an op cannot be drawn, or null when it can.

   Silent about anything that is not an op at all: a value with no string `op`
   is the reducer's to refuse, and it says it well — `applyOps` promises never
   to throw on input and that promise is where the sentence belongs. This
   answers the question the reducer cannot: which field, and what was expected
   there instead. */
export const reasonFor = (op: unknown): string | null => {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return null;
  const name = (op as { op?: unknown }).op;
  if (typeof name !== 'string') return null;

  const guard = guards.get(name as keyof typeof OPS);
  if (!guard) return `unknown op "${name}": the vocabulary has ${OP_NAMES.join(', ')}`;

  /* An amendment's own shape says nothing about the ops it carries — see
     Payload — so each of them is asked the same question here, before the
     amendment is judged as a whole. An inner op the Schema has no complaint
     about may still be refused by the reducer for being the wrong kind of
     thing to amend with, and that sentence is the reducer's to say. */
  if (name === 'amend') {
    const inner = (op as { ops?: unknown }).ops;
    const list = inner == null ? [] : Array.isArray(inner) ? inner : [inner];
    for (const [i, one] of list.entries()) {
      const why = reasonFor(one);
      if (why) return `amend: ops[${i}] — ${why}`;
    }
  }

  if (guard(op)) return null;

  const result = decoders.get(name as keyof typeof OPS)!(op);
  // Effect puts the path on its own indented line. One line, because this ends
  // up in a JSON array an agent reads in a terminal.
  const why = result._tag === 'Failure'
    ? result.failure.message.replace(/\s*\n\s*/g, ' ')
    : 'it does not match its own shape';
  return `${name}: ${why}`;
};
