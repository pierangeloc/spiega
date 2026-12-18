---
name: spiega
description: Draw on a live hand-drawn board while explaining software architecture — services, queues, datastores, boundaries, and a numbered request flow you can walk through step by step. Use whenever you are explaining how a system works, comparing designs, tracing a request, reviewing an architecture, or answering "how does X talk to Y" — anything where a picture beside the words would help. Also use when the user says board, draw it, sketch it, show me the architecture, or diagram this.
---

# spiega

A board in a browser pane that you draw on **while you are talking**, the way
someone explains a system at a whiteboard. You keep answering in the terminal;
the board carries the boxes, the arrows and the keywords.

## The one rule

**Draw as you talk, not after.** Say a sentence, draw the thing that sentence is
about, say the next one. Never compose the whole diagram and push it in one
call — that is a picture, and the person loses the thread it was supposed to
carry. Small ops, interleaved with your prose, are the entire point.

Your terminal answer stays the explanation. The board is not a transcript of it
and not a summary of it: it holds the few nouns and arrows that are hard to keep
in your head while reading.

**The person can write back on it.** They remark on a box, an arrow or a line of
the script, often on a few words of it, and nothing tells you they did. Before
you answer **any follow-up about a board you drew** — or when they say they left
a remark, a note or a comment — read them: `board_remarks` (MCP) or
`spiega remarks`. See "When the person writes back" below.

## Starting

```bash
spiega draw '{"op":"title","text":"Placing an order"}'
```

That starts a board if none is running and prints its URL.

If an MCP server named spiega is available, prefer its tools over the CLI
throughout: they do the same things and do not depend on `spiega` being on
PATH, which in an agent's tool shell it frequently is not — installed under
nvm it exists only in shells that source nvm's init. If `spiega` is missing
and there is no MCP server either, **say so in one line** and carry on in
prose. Do not fall back silently: a board that could not be opened looks
exactly like one you never considered, and the person has no way to tell the
difference or to fix it.

Then give it a window, once, at the start:

```bash
spiega open --size 1200x900
```

That is a chromeless window of its own, which is where panning and zooming are
comfortable. Mention it in a few words and move on — do not read the URL out.

If the person prefers the board inside their terminal, `terminal-browser open
"$(spiega url)" --split right --size 0.5` puts it in a pane. Good for
glancing and for stepping a flow; poor at zooming, since the pane pushes every
frame through the TTY. Offer it, do not default to it.

## Drawing

One op at a time, as the thing comes up in what you are saying.

```bash
spiega draw '{"op":"node","id":"gw","kind":"gateway","label":"API Gateway","sub":"authn + rate limit"}'
spiega draw '{"op":"node","id":"orders","kind":"service","label":"OrderService",
  "ref":{"file":"src/orders/OrderService.ts","lines":[54,68]}}'
spiega draw '{"op":"edge","from":"gw","to":"orders","label":"gRPC"}'
spiega say  "The gateway does **authn** and rate limiting, then hands off."
```

`OrderService` is a class in the code being explained, so it carries a `ref`:
the board draws a pill that opens those lines. See
[Linking to source code](#linking-to-source-code).

`node` kinds, each with its own drawing:

| kind | use it for |
|---|---|
| `client` | a browser, an app, whoever is calling |
| `gateway` | an API gateway, a load balancer, an ingress |
| `service` | an ordinary service or module |
| `compute` | a replica set, a worker pool (`"replicas": 3`) |
| `datastore` | a database, a bucket, anything durable |
| `cache` | a cache, a read replica, a copy of truth from elsewhere |
| `queue` | a topic, a queue, a stream (`"depth": 4` fills slots) |
| `external` | a third party, drawn as a cloud |
| `field` | a named value: a CSV column, a field of a message, a config key |
| `note` | your own handwriting: a keyword, a caveat, a number |
| `formula` | an equation that *is* the explanation |
| `blob` | a body, a region, a mass with no fixed form |
| `vessel` | a container: a cell, a tank, a reservoir |
| `particle` | a molecule, a drop, one unit of a substance |
| `source` | the sun, a spring, wherever something comes from |

**A shape is a claim, and a wrong one is a false statement.** A cylinder says
*durable storage*; a row of slots says *a queue*; a rounded box says *a
component*. Drawn on a field name, each of those says something the
explanation does not mean, and the board is wrong about what it is drawing.
So pick the shape that says what you mean, and if nothing in the table fits,
say so in words instead of reaching for the nearest one.

A `field` is for a named value: a column of a CSV, a field of a message on a
topic, a key in a config, a member of a DTO. It is about software and is not
a piece of infrastructure, which is why it has a shape of its own rather than
borrowing one. Its notch is on the side the value runs, so the two sides of a
mapping mirror each other — you do not have to say which is which.

The last four carry no software meaning. Use them when a figure is not about
software — `source` for the sun, `vessel` for water, `particle` for a gas,
`blob` for an organism — so the shapes do not say database or topic.

Other ops:

```bash
# a keyword or an aside, stuck on the board
spiega draw '{"op":"note","label":"idempotency key\nlives 24h"}'

# an enclosure around things that share a trust zone or a deployment
spiega draw '{"op":"boundary","label":"our VPC","members":["gw","orders","db"]}'

# a remark about one thing, on a leader line pointing at it
spiega draw '{"op":"callout","at":"gw>orders","label":"retried 3 times"}'

# an async hop: drawn as a dashed line
spiega draw '{"op":"edge","from":"orders","to":"bus","label":"publish","async":true}'

# several at once, when they really are one thought
spiega draw '[{"op":"node","id":"db","kind":"datastore","label":"Postgres"},
                 {"op":"edge","from":"orders","to":"db","label":"INSERT"}]'
```

Ids are optional — a label becomes one (`"API Gateway"` → `api-gateway`). Pass
`id` when you will refer to it in an edge, which is most of the time.

You never place anything. Columns come from the edges: a node sits one column
right of whatever points at it. Draw the node, then the edge into it, and it
lands where it belongs. Nodes already on the board keep their lane.

## Linking to source code

**If a label is a code identifier, it gets a ref.** When a box or arrow is a
class, function, file, query or config key in the code you are explaining,
attach a `ref` to its `node`, `note`, or `edge` rather than writing `LINE 54`
in plain text. The pill is the evidence: it is how the person checks that the
box says what the code does, and prose line numbers are something they have to
go and look up.

```bash
spiega draw '{"op":"node","id":"billing","label":"Billing","kind":"service",
  "ref":{"file":"src/billing/Billing.scala","lines":[54,68]}}'
```

The server captures those lines (with context) from the local working tree at
draw time, highlights them once on Node, and renders a clickable pill on the
board (`Billing.scala:54–68`) that opens a syntax-highlighted source peek —
with a commit-pinned "Open on GitHub" link when inside a git repo, and an
export option to strip snippets before sharing outside the team. Use `line`
for a single line or `lines: [start, end]` for a range.

The lines are read from **the working tree the board's server sees**, at draw
time. A file that is not there is not an error: the box is drawn with no
working pill, and nothing in the reply says so. So the code you explain has to
be the code on disk.

### Explaining a PR or branch

1. **Get the code on disk.** If the branch is not checked out, ask to check it
   out (or use a worktree) before drawing anything. Refs into a tree that does
   not have the change open the wrong lines or none.
2. **Pin what you are reading.** Say the head commit in your first line, so the
   board and the pills are read against the same change.
3. **Give every node that is code a ref**, at the lines the change touches.
4. **Make the flow out of `step` ops** and tag each spoken line with its step
   (see [Walking a flow](#walking-a-flow)). A `step` on an `edge` op only sets
   the number on the arrow; it adds no step to walk.
5. **One chapter per part of the change** that does not share boxes with the
   rest, rather than one crowded board.

## When the mathematics is the point

Some explanations are an equation. Put it on the board as a `formula` node:

```bash
spiega draw '{"op":"node","kind":"formula","id":"bernoulli",
  "label":"p + \\tfrac{1}{2}\\rho v^2 + \\rho g h = \\text{const}"}'
```

Write a `formula` node's `label` **bare** — no `$...$`, `$$...$$`, or `\(...\)`
delimiters. On the live board and in interactive exports, `formula` nodes are
typeset with KaTeX. Static SVG snapshots fall back to a smaller built-in LaTeX
subset (`^` `_`, `\frac`, `\sqrt`, `\vec{}`, Greek, `\nabla` `\partial` `\oint`,
`\text{}`, common functions), so keeping equations whiteboard-sized ensures both
renderings stay clean.

In the **script** (`spiega say` / `board_say`), wrap inline mathematics in
`$...$` (or `$$...$$` for display math) — it typesets with the same KaTeX engine
as the board:

```bash
spiega say "The gain $K = \frac{P^{-}}{P^{-} + R}$ weighs model uncertainty against sensor noise." --step 1
```

Backtick spans like `` `$HOME` `` stay monospace and currency like `$5` is left
untouched.

## Walking a flow

When the point is the *order things happen in*, add steps, then walk them.

```bash
spiega draw '[{"op":"step","edge":"browser>gw","step":"Browser posts the order"},
                 {"op":"step","edge":"gw>orders","step":"Gateway authenticates and forwards"},
                 {"op":"step","edge":"orders>db","step":"Write the order row"}]'
spiega step 1     # that hop turns orange, both ends halo, the rest dims
spiega step next
```

Each step's number appears on its line, so the board and your prose share one
numbering. Walk a step as you explain it, not all at once — the person can also
walk them with the arrow keys.

Two boxes that talk more than once are one arrow with a pill per hop. Give each
hop its own `edge` op **with its `step`** — `{"op":"edge","from":"ch","to":"corr",
"label":"listApprovedUpcoming","step":5}` — and add a `step` op naming `ch>corr`
each time. Without the `step`, a second edge between the same two boxes
replaces the first one's label instead. Do not cram the hops into one label.

### Steps are also how a dense board is read

Order is not the only reason to number something. Six nutrients mapping onto
four functions is ten lines and no sequence at all, and drawn flat it is a
tangle nobody can trace — the eye has to follow one line through nine others.
Stepping it dims all but one relationship at a time, which is the only way
that picture ever becomes readable.

So reach for steps whenever the board is **dense**, not only when it is
sequential: a mapping, a dependency web, a comparison with lines across it.
The step text says what the relationship *is* rather than what happens next —
`{"op":"step","edge":"iron>oxygen","step":"Iron carries the oxygen"}` — and
you walk them in whatever order explains best.

### Tag the line with the step it explains

**Whenever a line you say is about one step, say which step.** The board has two
halves: the script on the left, the drawing on the right. Stepping the flow
lights one hop of the drawing — and if your lines are tagged, the matching
sentences light with it and the rest of the script recedes. Untagged, the
reader is left matching sentence to picture by hand, which on a six-step flow
is most of the work.

```bash
spiega say "The browser **POSTs** the order; nothing is trusted yet." --step 1
spiega say "The gateway checks the token, then forwards over \`gRPC\`." --step 2
spiega say "Only after the commit does it publish \`order.placed\`." --step 4
```

`--step N` is the number as it appears on the board. `--edge browser>gw` names
the hop instead, which survives steps being added or reordered later.

Three rules, and they are easy:

0. **Say the lines in step order, when the flow is the spine.** The rail shows
   what you said, in the order you said it. Explain the change topic by topic
   while tagging each line with whatever step it touches, and the numbers come
   out 2, 1, 3, 3, 4, 3, 6 — which reads as a sorting fault, though nothing
   sorted anything. Walk the flow in order and narrate as you go.

- A line about one hop of the flow gets that step's number. Do this for every
  such line, not some of them — a half-tagged script highlights unevenly.
- **Tag a line because it is about that hop, not because it mentions something
  the hop touches.** "Roles changed: only administrators may link now" is about
  the change, not about the step where the link is written. An over-tagged
  script is as unhelpful as an untagged one, and it is how tags end up out of
  order.
- An opening or closing remark — "six hops from the browser to the ledger",
  "the whole path is idempotent" — gets **no** tag. It is about the board as a
  whole and should never dim.
- If you narrate *while* walking (`spiega step 2`, then say the line for it),
  the link is recorded for you and the tag is optional. Tagging is still
  better: it survives the person walking the steps themselves afterwards.

Nothing is guessed. A board whose lines carry no tags simply does not
highlight, so an untagged explanation is a worse explanation, not a broken one.

### Fixing it afterwards

You will sometimes finish an explanation and only then see which lines went
with which step — or be asked why the script does not light up. Tag it then;
the board keeps the lines, so nothing has to be drawn or said again.

```bash
spiega script                              # the lines, numbered, and what each is tied to
spiega tag 4 --step 3                      # by number
spiega tag --match "Flyway V25" --step 6   # by its words, which is what you actually have
spiega tag 1 --step off                    # an opening remark belongs to no step
```

`spiega script` is also the honest check on your own work. If it says most
lines are tied to nothing, the person is reading an unlit rail; if it says the
tags run backwards, the script and the flow are telling two different stories
and the reader has to reconcile them.

## When the subject moves on: chapters

An explanation with parts — four topics in a chapter of a book, three
subsystems in a design, the files of a review — is one explanation, not four
boards. Break it:

```bash
spiega chapter "Enzymes"
```

MCP: `board_chapter`. What is on the board is set aside whole — its drawing,
its script, its steps, all still walkable — and you get a clean surface under
the same title. The board grows a strip of tabs, so the person can see that
the earlier parts exist and walk back to them, and `replay` plays straight
through the breaks as one thing.

The strip leads with a **map** tab: every chapter as its own drawing shrunk
down, joined to the chapters that turn out to be about the same box, and a
click on one opens it. Nothing to declare — the links are read off what was
drawn — but it is worth a sentence when you hand over a chaptered board,
because a reader who did not watch it being drawn will take the tabs for four
unrelated pictures. `/b/<name>#map` links straight to it.

Name the first chapter before you draw it, so the strip reads as an
explanation rather than as "untitled, Enzymes".

Three things to know:

- **Each chapter is its own namespace.** `gw` in this chapter is not the `gw`
  of the last one, so you can re-use the obvious ids.
- **Going back is aimed, not entered.** To add to a chapter already taught, or
  fix something in it, aim the ops at it:

  ```bash
  spiega draw '{"op":"node","id":"protein","label":"Protein"}' --chapter 1
  ```

  MCP: `board_amend`. The ops are the ordinary ones — drawing the same id again
  corrects it — and what you are drawing now is untouched. **Say that you have
  done it**: the person may be looking at a different chapter, and a board
  changing quietly behind them is worse than one sentence telling them.
- **`clear` is not this.** `clear` wipes the board and is for starting a
  *different* explanation. Reaching for it between the parts of one is what
  this replaces, and it destroys what the person was just shown.

Reach for a chapter when the subject moves on, and when the board is filling
up: ten boxes is a board someone can hold in their head, and the next ten
belong on the next chapter rather than crammed into this one.

## Playing it back

A board keeps the order it was drawn in, so the explanation can be run again
for nothing:

```bash
spiega replay
```

Every box, line and spoken word in sequence, camera following, captions over
the picture. **Never re-draw an explanation in order to show it again** — the
log is already there. Offer a replay when a long explanation lands all at once,
or when someone asks to see it once more; it is the cheapest thing in the tool.

## When the person writes back

The board page lets the person answer the explanation: a remark on a box or an
arrow (the remark button over the drawing, then click it), or on a line of the
script (the remark button on the line, with some of its words selected to pick
them out). A remark is theirs. It is drawn in blue ink beside what it is about,
and it stays lit whichever step is lit. You never see it unless you ask:

```bash
spiega remarks          # what you have not been shown yet, oldest first
spiega remarks --all    # every remark still on the board, when they say "look again"
```

MCP: `board_remarks`, with `all: true` for the second. Call it **before you
answer any follow-up about a board you drew**, and whenever they mention having
left something on it. Each remark comes with its chapter and line, what it is
about, and the words it picked out — "this term, not that one" is the most
useful thing anyone says about a formula. Where those words have gone from the
board, the remark says so and is still about that box or line.

Answer it in your next explanation — say what you think of it, and amend the
drawing if they are right. You cannot remove, edit or write a remark: the board
server refuses `remark` and `unremark` unless the request comes from the board
page itself, and says so. Only the person can take their own back. What you were
shown once is not shown again, and you cannot reset that. Each remark comes back
with its raw anchor too — `on` (a box id or `from>to`) or `line` (a line of the
script) — and the `quote`, so you can find the words it picked out.

## Finishing

When the explanation is over, hand the board to the person:

```bash
spiega settle
```

MCP: `board_settle`. The board tidies ranks and in-column order once, then
freezes the result so feedback can add boxes without moving the ones being
read. Do not settle between batches while you are still explaining. Replay,
narrate and snapshot also settle a board that has not settled yet, and replay
keeps the incremental drawing followed by that final reflow.

```bash
spiega snapshot -o docs/order-flow.html
```

One standalone file: the drawing with its full ink-and-paper texture, what was
said, and the numbered steps. Good in a PR or a doc. Offer it when the
explanation was worth keeping; do not save one every time.

## Judgement

- **A board earns its place or it does not get drawn.** Three boxes and two
  arrows that make a dependency obvious: yes. A restatement of a list you just
  wrote: no. If the words are already clear, skip the board and say so.
- **You do not wait to be asked.** The test is a countable one — three or more
  named things and the relationships between them — and it is yours to apply
  while you are writing the answer, not the person's to apply before it. If
  drawing genuinely is a detour, say so in one line and offer: *want this on
  the board?* A silent skip decides for them, and they cannot decide
  otherwise, because nothing on their screen says a board was an option.
- **Fewer boxes.** Eight or ten is a board someone can hold in their head.
  Twenty is a map, and a map is a different, worse answer to "how does this
  work". Draw the part under discussion, not the system.
- **Label the arrows.** `gRPC`, `INSERT`, `publish` — an unlabelled arrow only
  says that two things are connected, which the person already knew.
- **`sub` is for the thing that changes the design**: `3 replicas`,
  `authn + rate limit`, `idempotency`. Not a restatement of the label.
- **Use `note` for the sentence the diagram cannot hold** — the constraint, the
  gotcha, the reason the order matters.
- Colour is assigned by kind and means something across the whole board. Only
  pass `body` (`tomato` `mustard` `mint` `cobalt` `blush` `slate` `paper`) when
  you are deliberately grouping things that the kinds do not already group.
- Starting a new explanation? `spiega clear` first. A board holding two
  unrelated systems is worse than no board. The *next part of the same*
  explanation is `spiega chapter` instead, which keeps what you have drawn.

## What the reply tells you about the picture

You never see the board you are drawing. The reply to a draw says how many
boxes and lines are on it, and then, when the drawing came out crowded, a line
or two about what it came out like:

```
2 arrows cross a box that is not an end of it: r7>ext through risk, r7>ext through n2
1 label sits on a line that is not its own: "burns fast" on fat>energy
```

The second one means a reader cannot tell which arrow that label belongs to.
It is worth a word out loud — *"the label on the carbohydrate arrow is sitting
across the fat one"* — because the person is looking at the picture and you
are not.

That is a measurement, not a refusal: everything you drew is on the board. It
is also not a verdict — *"two arrows cross a box"* is a fact, *"this board is
unreadable"* is not something the board can know.

**It is about the next thing you draw, not the last one.** Stop adding to this
board, and say so: *"this is getting crowded — the arrow from rule 7 runs
under the note. Want me to clear and take the rest fresh, or keep going?"*
They are the one looking at the pane, and how much board they want is theirs
to decide. If one arrow in particular is buried, do not then walk that step as
though it were visible; say that hop in words.

Redrawing the same ops is the one thing that cannot help: layout is derived,
so the same board gives you the same picture. Changing the board — one fewer
note, a shorter label, the decorative edge dropped — is not redrawing it, and
does.

Two remedies you can apply on the spot. A count of crossings usually means
**step it**: a dense board is unreadable flat and readable one relationship at
a time, so add the steps and walk them. A board that has simply grown too big
wants **the next chapter** — `spiega chapter "<what comes next>"` keeps
everything already explained and gives the rest its own surface.

## When something is wrong

Drawing the same `id` again updates it instead of adding a second one, so a
correction is just the op again with the right fields. `spiega draw
'{"op":"remove","id":"gw"}'` takes a thing off. Nothing you draw is permanent
and nothing needs to be right first time — correcting the board out loud is
what a real whiteboard session looks like.
