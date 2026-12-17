# What an agent can draw

Every handle the agent has over the board, and — further down — what the board
does not model, because that is the part you find out the hard way.

All of it is small JSON objects sent with `spiega draw`, or the `board_draw`
MCP tool. Ops are applied in order and the board is their accumulation.

## The ops

| op | what it does | fields |
|---|---|---|
| `node` | a box on the board | `id` `label` `kind` `sub` and the layout hints below |
| `note` | your own handwriting, in the left margin | `label` (`\n` for line breaks; up to 12 lines) |
| `edge` | a labelled line between two boxes | `from` `to` `label` `async` `step` `then[]` |
| `boundary` | a dashed enclosure around several boxes | `label` `members[]` |
| `callout` | a label joined to a point by a leader line | `at` `label` `side` |
| `remark` | the *reader's* words on a box, an arrow or a line of the script; written from the board page, never drawn by an agent, read with `board_remarks` | `on` \| `line`, `quote`, `text` |
| `unremark` | the reader taking their own remark back; an agent cannot send or advertise it | `line` |
| `step` | one numbered hop of the flow | `edge` `step` `lights[]` `group` |
| `group` | name a phase several steps belong to | `id` `label` |
| `flow` | replace the whole flow at once | `steps[]` |
| `say` | a line of the script, beside the drawing | `text` `step` \| `edge` |
| `tag` | tie a line already said to a step | `line` \| `match`, `step` \| `edge` |
| `title` | the board's title | `text` |
| `focus` | light one step; `null` clears | `step` (0-based) |
| `remove` | delete a node and everything touching it | `id` |
| `chapter` | set this surface aside and start the next one, under the same title | `title` |
| `profile` | which reading profile the board is judged and framed by; set by `spiega open --profile`, see [reading-profile.md](reading-profile.md) | `name`, `values` |
| `amend` | aim ops at a chapter already taught | `chapter` (number or title), `ops` |
| `clear` | wipe the board | `keepTitle` |
| `settle` | tidy the finished board once, then freeze positions and edge lanes | `positions`, `routes` (recorded result; omit when asking to settle) |

`id` is optional — a label becomes one, so `"API Gateway"` is `api-gateway`.
Pass it when you will refer to the node in an edge, which is most of the time.
Drawing the same `id` twice updates it rather than adding a second.

**Write labels as you would say them, and identifiers as they are spelled.**
Labels are lettered in capitals — except each word that carries a boundary
capitals would destroy: `InvoiceBuilderNCC`, `invoice_builder`,
`orders.created`, `run()`, `Map<String, Int>` are drawn exactly as written,
while `Local input data` becomes `LOCAL INPUT DATA`. A label of both keeps
both: `writes to InvoiceBuilderNCC` → `WRITES TO InvoiceBuilderNCC`. The same
goes for edge labels and boundary labels.

**How long a note may be.** A note's label wraps at 24 characters and runs to
**12 lines** — some three hundred characters, which is more than anybody writes
on a scrap of paper, so an honest caveat never meets the limit. Past it the
note is cut at a line boundary and a line holding nothing but `…` is drawn
beneath what was kept, so the board shows that there was more. Hitting that is
a sign the text wanted to be several notes, or a `callout`, or the script.

## Node kinds

Fifteen, each with its own drawing. Eight are software's furniture, `field` is
a named value, `note` and `formula` are writing on the board, and the last
four carry no infrastructure meaning — so a figure that is not about software
does not have to lie: water is not a database, and a gas is not a queue. An
unknown kind falls back to `service`. [shapes.md](shapes.md) shows what each
one looks like.

| kind | drawn as | use it for |
|---|---|---|
| `client` | a window with a title bar | a browser, an app, whoever is calling |
| `gateway` | a box with a thick left edge | an API gateway, a load balancer, an ingress |
| `service` | a plain rounded box | an ordinary service or module |
| `compute` | stacked boxes | a replica set, a worker pool |
| `datastore` | a cylinder | a database, a bucket, anything durable |
| `cache` | a cylinder, lighter | a cache, a read replica, a copy of truth |
| `queue` | a row of slots | a topic, a queue, a stream |
| `external` | a cloud | a third party, something you do not own |
| `field` | a card with a corner notched | a named value: a CSV column, a message field, a config key |
| `note` | a torn-off scrap | a keyword, a caveat, a number |
| `formula` | set mathematics, underlined | an equation that *is* the explanation |
| `blob` | an uneven, organic mass | a body, a region, a substance with no fixed shape |
| `vessel` | an open pot with a dark rim | a container: a cell, a tank, a reservoir |
| `particle` | a small speck with two neighbours | a molecule, a drop, one unit of a substance |
| `source` | a disc throwing rays | the sun, a spring, wherever something comes from |

**Every shape is a claim.** A cylinder says "durable storage" and a row of
slots says "a queue", whether or not that is what you meant; drawn on a field
name, either one says something the explanation does not. A shape that fits
nothing is a false statement, so when nothing in the table fits, that is a
signal to say so in words rather than to reach for the nearest one.

A `field` is the shape for a named value: a column of a CSV, a field of a
message on a topic, a key in a config, a member of a DTO. It is about software
and is not a piece of infrastructure, which the eight furniture kinds cannot
say — they all assert that the thing is a component and what kind. The field
is a card with one corner notched, and the notch is on the side the value
runs: a field that gives a value notches right, towards whatever it feeds,
and a field that only receives one notches left, back towards whatever it came
from. On a mapping board that mirrors the two sides against each other, so
source and target are told apart by the shape and not by a colour.

Four fields only some kinds read:

| field | kinds | effect |
|---|---|---|
| `sub` | all but `note` | a second, smaller line under the label |
| `replicas` | `compute` | how many boxes are stacked |
| `depth` | `queue` | how many slots are drawn filled |
| `notch` | `field` | which corner is notched: `left` or `right` |

## The reader talking back

A `remark` is the person's, not yours, and it is its own op so that nothing an
agent can send removes or forges one: `POST /op` refuses `remark` and `unremark`,
inside an `amend` too, unless the request carries a same-origin `Origin` header —
which the board page sends and the MCP server and the CLI do not. It lands in the script beside what was said, in the
order it happened, with `by: "reader"`. `on` is a box id or an arrow (`from>to`);
`line` is a line of the script, counted from 1 as the rail shows them; `quote`
picks out some of its words. `on` rather than `at` because every logged op is
stamped with `at`, the time it landed.

`said` is the moment it was made, stamped on first landing and carried by the
logged op, so a restore does not re-stamp it. Where the quoted words are on a
box, an arrow's label or a note, they are washed and underlined in the reader's
pen and the leader starts at them; a formula cannot be measured, so there the
words lead the remark instead.

A quote is never an offset. When the words no longer match — the label was
amended — the remark falls back to the whole box or line and says so; it never
disappears. `board_remarks` / `spiega remarks` return what the agent has not
been shown yet, oldest first, and keep the watermark on the server where the
agent cannot reset it; `all` re-reads everything standing. The reader's remarks
are not spoken by the narrator and do not count as lines said, so a remark in
the middle of a script does not move any line off its step.

## Saying something *about* a thing

Every other label is attached to what it names — inside a box, or riding on an
edge. A `callout` is the exception: the words sit in clear space and a thin
line points at what they are about.

```json
{"op":"callout","at":"gw>orders","label":"retried 3 times, then dead-lettered"}
{"op":"callout","at":"db","side":"below","label":"the only durable thing here"}
```

`at` is a node id or an edge (`from>to`). `side` is `below` (the default),
`above`, `left` or `right`, or a corner of the node: `above-left`,
`above-right`, `below-left`, `below-right`. The compass letters `n` `s` `e`
`w` `ne` `nw` `se` `sw` mean the same eight. `side` is a preference: when
that side would put the words on a box, a note, an edge's tag or another
callout, or the words or the leader on a routed line, the callout takes the
first side that is clear. When none is, it takes the one that covers least,
and it will sit across a line before it sits on anybody's words. There are
**no coordinates** — the point is derived, and the canvas grows if a label
falls outside the board.

Use it for the caveat that would otherwise be crammed into an edge label, or
exiled to a note that points at nothing. A callout dims with its target when
another step is lit, because it is part of what that step means.

## Mathematics

A `formula` node sets a small subset of LaTeX. It is drawn, not typeset by a
library: the glyphs are the board's own monospace and the rules — fraction
bars, radicals — are hand-drawn with the same wobble as the boxes, so a
formula sits on the board rather than on top of it.

```json
{"op":"node","kind":"formula","id":"bernoulli",
 "label":"p + \\tfrac{1}{2}\\rho v^2 + \\rho g h = \\text{const}"}
```

| supported | |
|---|---|
| superscripts, subscripts | `v^2`, `a_i`, `x^{n+1}` |
| fractions | `\frac{a}{b}`, `\tfrac`, `\dfrac` |
| roots | `\sqrt{x^2 + y^2}` |
| Greek | `\rho` `\theta` `\Sigma` … upper and lower case |
| operators | `\cdot` `\times` `\approx` `\leq` `\neq` `\pm` `\sum` `\prod` `\int` `\oint` `\iint` `\partial` `\nabla` `\infty` `\to` `\Rightarrow` `\in` `\cup` `\cap` `\perp` … |
| vectors | `\vec{E}` — an arrow drawn over it; `\mathbf{E}` for the bold convention |
| accents | `\hat{n}`, `\bar{x}`, `\overline{}` |
| upright words | `\text{const}`, `\mathrm{}` |
| function names | `\log` `\ln` `\sin` `\exp` `\min` `\max` … |
| spacing | `\,` `\:` `\;` `\!` — thin, medium, thick, negative; `\quad` `\qquad` |

The label is written bare. There are no delimiters: `$...$`, `$$...$$` or
`\(...\)` around it set as the dollars and brackets themselves.

Spacing is derived, not copied: as in LaTeX, a space in the source is ignored
and spacing comes from the operators, so `a+b` and `a + b` set identically.
The spacing macros are the exception, since they ask for a gap of a stated
size rather than repeating one that is already there.

Enough for vector calculus — all four of Maxwell's equations render, in
differential or integral form:

```
\nabla \times \vec{E} = -\frac{\partial \vec{B}}{\partial t}
\oint \vec{E} \cdot d\vec{A} = \frac{Q}{\varepsilon_0}
```

The arrow over a vector is *drawn*, not a character, so it wavers like every
other stroke. `\mathbf` works but SF Mono shows little between weight 600 and
800 — prefer `\vec`.

**Anything else is shown as written, dimmed.** `\begin{pmatrix}` appears
literally on the board rather than as half a matrix, because a formula that is
silently wrong is worse than one that visibly did not render. Matrices,
aligned environments, limits set above and below a sum, and stretchy
delimiters are all outside the subset — this is for the formulas people put on
a whiteboard while explaining something, not for a paper.

## Where things go

**You never place anything.** Columns come from the edges: a node sits one
column to the right of whatever points at it. Draw the box, then the edge into
it, and it lands where it belongs. Nodes already on the board keep their lane,
so a board drawn incrementally does not reshuffle under the reader.

Notes are the exception — they have no edges, so they go in a margin column of
their own, left of everything.

**Loops work, and need nothing special.** Point an edge back at a node already
drawn — `{"from":"sensor","to":"sum"}` — and that *is* the statement "the same
one, not a new one". The edge that closes the cycle is set aside when columns
are worked out, so the signal path still reads left to right, and it is routed
below the row and up into its target, which is what a loop looks like. Retries,
reconciliation, sagas and control loops all come out this way.

When the derived layout is wrong, three escape hatches exist, in the order the
layout consults them:

| field | meaning |
|---|---|
| `col`, `row` | absolute position. Wins over everything |
| `place: "right-of:gw"` | also `left-of`, `above`, `below` |
| *(nothing)* | derived from the edges, which is almost always right |

Reach for these last. A layout you pinned by hand stops adapting as the board
grows, and the common reason for wanting them — "this box is in the wrong
place" — is usually an edge that has not been drawn yet.

### Handing it over

`spiega settle` (MCP: `board_settle`, op: `{"op":"settle"}`) gives dagre one
turn at the ranks and the order inside each rank, when the explanation is
finished. Not between draw batches, and not after a timer: thinking is not
finishing. The renderer still owns pixels, tag-sized gutters and boundaries.

The op records its result as `positions: {id: {col, row}}` and writes those
coordinates onto the nodes. Replay shows the incremental drawing first and
that reflow last, even after a restart or a dagre update. Explicit `col` and
`row` hints stay fixed; `place` relations constrain the new placement. Absolute
coordinates win if a hint contradicts them. New boxes use free slots without
moving the frozen ones. `clear` starts an unsettled explanation again.

The server resolves a fresh request before passing the op to state. State,
restore and browser replay require recorded `positions` and never load dagre.
Compaction copies the stored frozen positions, leaving feedback nodes that have
not been settled unpinned; a compacted settle may therefore name only a subset.

Snapshot, narrate and replay settle implicitly if the board has never settled.
They do not reflow it again after feedback adds another box. A whole-file spec
can ask for the same final moment with `"settle": true`.

Long edges also keep dagre's intermediate dummy slots as
`routes: {"from>to": [{col, row}, ...]}` on the recorded op. State copies each
chain to its edge's `via` field. These slots reserve room between the boxes in
each intermediate column; the renderer supplies pixels and routes through them
without loading dagre. An edge with `bend: "straight"` still draws straight,
and a back edge still returns along the floor. Boards without `via` keep the
incremental routing unchanged. This is not a general obstacle-avoidance solver.

## The flow, and the script

These two are what make a board an explanation rather than a diagram.

A `step` names one hop: `{"op":"step","edge":"gw>orders","step":"Gateway
forwards the call"}`. Steps are numbered in the order they were added, each
number appears on its line, and `focus` lights one — its line turns orange,
both ends get a halo, everything else dims. `lights` adds nodes that should
light with it but are not its endpoints.

A `say` puts a line of the explanation in the rail beside the drawing. Give it
a `step` and walking that step lights those words with that hop; leave it
untagged and it never dims, which is right for an opening or closing remark.

An edge is named `from>to`, which is how `step` and `tag` refer to one.

Two boxes that talk more than once — a request, then a poll, then a write back
— are one arrow carrying several hops. Draw each hop as its own `edge` with the
`step` it is in the flow, and name the arrow in a `step` op once per hop:

```json
{"op":"edge","from":"ch","to":"corr","label":"createCorrection","step":3}
{"op":"edge","from":"ch","to":"corr","label":"listApprovedUpcoming","step":5}
{"op":"edge","from":"ch","to":"corr","label":"linkCorrectionsToInvoiceRun","step":7}
```

Each hop gets its own pill along the arrow, in order from source to target,
and walking step 5 lights the line and the middle pill only. It is the step
that makes a hop a new one: a second `edge` between the same two boxes with a
new label and no step, or a step the arrow already carries, replaces that hop's
words — which is how a typo is fixed — and the board says so when words are
lost. `then` is the same thing said in one op: `"then":[{"label":"…","step":5}]`
lists every hop after the first, and replaces the ones the arrow had.

### Phases of a longer explanation

Four steps that are all one thing — a reaction, a handshake, a retry — can say
so. A step names the phase it belongs to, and a `group` op carries the name to
show for it:

```json
{"op":"group","id":"combustion","label":"Verbranding"}
{"op":"step","edge":"glucose>cell","step":"Glucose enters","group":"combustion"}
```

The rail puts a header over the run of lines whose steps belong to one phase.
A step names its group and a group never lists its steps, so steps can be
added to a phase later without anything being restated. `label` is optional
and defaults to the `id`; the `group` op may arrive before or after the steps
that name it, and a step naming a group nobody declared is not an error — it
groups under that id and is headed with it.

On the drawing, walking a step that belongs to a phase leaves the rest of that
phase at full strength and dims everything else. That is two things said by two
means rather than three shades of one: opacity says what is part of the phase,
and the accent and halo say which single hop is happening now. The rest of the
phase is drawn exactly as it is on a board with no step lit at all, so what
moves is the board around it.

Lines are shown in the order they were said, which grouping does not reorder,
so a phase whose lines are interrupted by something else gets one header per
stretch rather than one header spanning lines it is not about.

## Chapters

One explanation, several surfaces:

```json
{"op":"chapter","title":"Enzymes"}
```

What is on the board is set aside whole — its drawing, its script, its steps,
all still walkable — and a clean surface is started under the same title. The
board grows a strip of tabs, one per chapter, and `/b/<name>#2` opens at one
of them. `replay` plays straight through the breaks, so a long explanation is
still one thing to watch.

The strip leads with a map — every chapter as its own drawing shrunk down,
joined to the chapters that draw the same box, and a click on one opens it.
It is derived, not declared: there is no op for it. `/b/<name>#map` opens
there, as does `m` on the board, and a window opening on an explanation that
already has several chapters starts there.

Called before anything is drawn, it names the chapter you are on rather than
setting an empty one aside.

A board belongs to its session and outlives one explanation, so a second
explanation in the same conversation begins on the first one's surface and a
`chapter` there adds to what is already on the strip. That is often what you
want; when it is not, it is invisible from the outside, so once there is a
chapter behind it `chapter` — and `title`, which names every chapter at once —
reads the strip back in the reply's warnings: `the strip now reads 1 Nutrients,
2 Enzymes (being drawn)`. Check that all of it is the explanation you are
giving now, and `clear` if it is not. A chapter never starts a new explanation.

Each chapter is its own namespace: `gw` in chapter 3 is a different box from
`gw` in chapter 1, and drawing it again does not reach back. Ops land in the
chapter being drawn on now unless they are aimed somewhere else:

```json
{"op":"amend","chapter":1,"ops":[{"op":"node","id":"protein","label":"Protein"}]}
{"op":"amend","chapter":"Enzymes","ops":{"op":"node","id":"fat","label":"Fat (38 kJ/g)"}}
```

`chapter` is the number on the strip, counting from one, or the exact title.
The ops are the ordinary ones and behave as they always do — drawing the same
id again corrects it — except that they land in that chapter and change
nothing about the one being drawn on now. Its tab marks itself, so a reader
somewhere else can see that something was added back there.

An amendment is aimed, never entered: there is no "go back to chapter one"
mode to forget to leave. `amend`, `chapter`, `clear` and `title` are about the
whole explanation and are refused inside one.

Use it when the subject moves on within one explanation, and when a board has
got too full to read. Use `clear` only to start a different explanation: it
destroys what is on screen, which chapters exist to stop.

## What the board does not model

The board draws **a system, and a path through it**. Not every diagram is that
shape, and the ones that are not come out as something else rather than as an
error.

| you may want | what you get | why |
|---|---|---|
| a UML **sequence diagram** | the same topology with numbered hops | there is no time axis. Participants are boxes in space, not lifelines down a page, so ordering is a label on an edge, not a position |
| a **state machine** | boxes and arrows, no semantics | no notion of a state versus a transition, no guards, no initial or final markers |
| an **ER diagram** | boxes and labelled lines | no cardinality, no keys, no attribute lists |
| a **class diagram** | boxes with one sub-line | no members, no inheritance arrows |
| **swimlanes** | one grid | no lane concept; `boundary` groups visually but does not partition |
| a **gantt** or timeline | nothing useful | no dates, no durations |
| **nesting** | a dashed enclosure | `boundary` draws around boxes; it does not contain them, and does not nest |
| **self-calls**, loops on one box | nothing | an edge needs two distinct ends |
| **styling** | the palette's choice | colour comes from `kind`. There is no per-node colour, and that is deliberate |

### The sequence-diagram question specifically

A sequence diagram puts **time on the vertical axis**: participants are
lifelines, and a message's position *is* its ordering. spiega puts **structure
on the page** and expresses ordering as a numbered flow laid over it — you walk
the same picture rather than reading down a page.

So the two express overlapping things differently: both can say "A calls B,
then B calls C". A sequence diagram shows the ordering as geometry; spiega
shows it as steps 1 and 2 that you step through. What spiega cannot express at
all is what the geometry buys you: activation bars, nested calls, a return
arrow distinct from a call, messages crossing, duration.

If the request is genuinely about the order of messages in time, say so and
draw the topology with a flow over it — that is the honest translation. Do not
emit a picture that looks like a sequence diagram and is not one.

### What it is good at

Worth naming, since the list above is all negatives: a request path across
services, what talks to what and how, where a trust boundary falls, which hop
is synchronous and which is not, where the durable state lives, what changed
between two designs, and walking any of it one step at a time while you talk.
