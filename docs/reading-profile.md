# Reading profiles

Whether a board is readable is not a property of its drawing. The drawing is
lettered in board units; what a person sees is those units after the page has
fitted the board into a pane. A wide board is shown shrunk, and its words with
it. The numbers that judge that — how small lettering may land, the screen it
is assumed to land on, how reluctantly the camera moves — are a **reading
profile**: one typed record, in `src/render/reading.ts`, with a comment on each
field saying what it governs and why it has the value it has.

A profile is policy about *viewing and judging*, never about *drawing*. Changing
a number in it leaves the SVG of every board byte for byte as it was.

## What is in a profile

| field | default | what it governs |
|---|---|---|
| `textFloor` | 12 | the least a box's label may land at on screen, in px, before it is deciphered rather than read |
| `textTarget` | 13 | the screen size, in px, Follow aims to bring a lit box's label up to when a step is lit |
| `subFloor` | 10 | the same floor for the greyed sub under a label |
| `viewW`, `viewH` | 1440, 900 | the screen the audit assumes, and the viewport `spiega compare` frames in unless told another |
| `pad` | 30 | room the camera leaves round the lit boxes when it pulls back or zooms in to frame them |
| `spare` | 30 | room round the lit boxes that counts as "in view with room to spare", so the camera holds still |
| `holdSlack` | 2 | how far a board may overhang its pane and still count as wholly on screen |
| `minPane` | 60 | a pane smaller than this is mid-resize, and the camera declines to frame in it |
| `minZoom` | 0.05 | the camera never zooms out past this |
| `fitMargin` | 32 | screen-pixel margin subtracted around the board when fitting it into the stage |
| `fitStepsMargin` | 86 | vertical screen-pixel margin reserved when fitting a board with a steps bar |
| `fitMaxZoom` | 1.25 | the furthest `fitView` will zoom in on a small board |
| `fitTopInset` | 12 | minimum screen-pixel gap from the top of the stage when `fitView` places the board |

The audit reads `textFloor`, `subFloor`, `viewW`, `viewH`, `minZoom`, and the
fit margins and cap: a board that lands its labels under `textFloor` at
`viewW`×`viewH` — framed with the same fit arithmetic the page uses — is told
so, with the profile's own numbers in the sentence. The camera reads the rest.
The defaults are today's numbers exactly.

## What is not, and why

- **`CLEARANCE`** (how close a line may pass a box). It reads like an audit
  threshold, but the router places lines by it, so changing it changes the
  drawing.
- **The type scale** — the box label's 13.5, `TAG_SIZE`, `PILL_SPACING`.
- **Layout tuning** — the gaps and penalties in `layout.ts`, `floating.ts`,
  `edges.ts`.
- **Contrast and dimming**, which are #208.

Each of these moves a committed picture when it changes, so each is a separate
decision, made on its own and regenerating the pictures once.

## Choosing one

The presets are `default`, `floor-13`, `small-screen` and `wide-screen`; the
registry is `PROFILES` in `src/render/reading.ts`.

**For a board**, when it is opened:

```sh
spiega open --profile floor-13
```

The MCP `board_open` tool takes the same `profile`. The choice is a `profile`
op, so it lands in the board's state, in its op log, in a replay and in an
export, with the name and the numbers the name stood for — a screenshot can be
traced to its settings even if a preset is retuned later. The board's audit
warnings use it. A board with no profile recorded, which is every board from
before this existed, reads as `default`.

**For yourself**, as a viewer, in the board's URL:

```
http://127.0.0.1:4777/b/mine/?profile=small-screen
http://127.0.0.1:4777/b/mine/?reading.pad=60&reading.minZoom=0.1
```

This changes *your* camera and nothing else. The board's audit is a fact about
the board, recorded on it, and your window must not change what an agent is told
about the drawing. A URL profile replaces the board's numbers; `reading.<field>`
then sets single fields on top.

**A profile that cannot be honoured says so on the board.** An unknown name, an
unknown field or a value out of range is a banner across the top of the stage
saying what was asked and what happened to it. An unknown name honours nothing
in it, and the board is shown with the default profile. A bad value names the
field and the value; that field uses the profile's own value and the rest of the
values apply. It never falls back silently — a comparison under a misspelt
profile would otherwise be one board twice.

## Comparing two

```sh
spiega compare test/boards/issue-113-three-hops-one-pair.json --profiles default,floor-13
spiega compare spec.json --profiles default,floor-13 --viewport 1280x800 -o compare.html
```

This writes one static HTML page — no script, no server — with a panel per
profile. Each panel is the board as the page would frame it (the page's own fit
arithmetic, over a stage the size of the viewport), with where the lettering
lands in px, whether it clears the profile's floors, and the pane the board
would need for its labels to land on the floor. Each profile is framed in its
own `viewW`×`viewH` unless `--viewport` says one for all.

Panels are stacked, each at 1:1 inside a dashed frame the size of its viewport,
so the board's CSS px are the px printed and anything past the frame is overflow
you can scroll to. The page says at the top to set browser zoom to 100% (⌘0);
sizes are true only then.

An unknown profile name is an error, not a panel.
