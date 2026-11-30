/* ============================================================
   The reading profile (#223): the numbers that decide whether a board reads.

   Whether a board is readable is not a property of its drawing. The drawing is
   lettered in board units; what a person sees is those units after the page has
   fitted the board into a pane, on a screen the server never sees. So the
   judgement has numbers of its own — how small lettering may land before it is
   deciphered rather than read, the screen it is assumed to land on, how
   reluctantly the camera moves — and until now they were constants, one to a
   file, that nobody could try a different value of without editing code.

   They are one typed record here, so a board can be opened under another set
   and two sets compared side by side (`spiega compare`). That is all a profile
   is: **policy about viewing and judging, never about drawing.** Changing any
   number below leaves the SVG of every board byte for byte as it was, and that
   is the line that decides what is in here. `CLEARANCE` is not, although it
   reads like an audit threshold, because the router places lines by it. Nor is
   the type scale, nor the layout's gaps and penalties; moving those moves every
   committed picture, and that is a decision of its own. docs/reading-profile.md
   says the rest.

   The defaults are today's numbers exactly. A board that records no profile is
   read under `default`, so nothing that existed before changes.

   A profile that cannot be honoured is said so, as text for the page's banner
   (`problems`). It is never swallowed into the defaults: two boards compared
   under a misspelt profile would be the same board twice, with nothing to say
   the second was not what was asked for.

   Browser-safe, like everything else under src/render: no node builtins, no
   bare specifiers, and no `effect` — the MCP server reaches the audit, and the
   audit reads this. See AGENTS.md.
   ============================================================ */

/* Every field is a number, which is what lets one table below validate all of
   them and lets `?reading.<field>=<value>` and the log carry them as they are. */
export type ReadingProfile = {
  /* Lettering on a screen below this is deciphered rather than read. This is
     the floor for a box's label, the name a reader looks for, and #207 asserts
     it on rendered text; the two must not drift apart. 12 is where the by-eye
     test of 2026-11-28 put it: readable without leaning in, for dark and lit
     text alike. */
  readonly textFloor: number,
  /* The screen size, in px, Follow aims to bring a lit box's label up to when
     a step is lit (#207). 13 is where the by-eye test of 2026-11-28 put
     comfortable reading — 10 px edge tags at the same scale — without zooming
     a step so close that its neighbours vanish. */
  readonly textTarget: number,
  /* The same for a sub, the detail under a label. Smaller and greyed, and
     greyed lettering goes before ink does, so it has a floor of its own. 10 is
     what #209 set and every committed board clears it. */
  readonly subFloor: number,
  /* The screen the audit assumes a board is read on, and the one `spiega
     compare` frames it in unless told another: 1440×900, a laptop's usable
     window and the size these boards are mostly read at, often as one pane of
     a split. Wrong on a bigger screen the warning comes early; on a smaller one
     it comes late. The drawing is the same either way. */
  readonly viewW: number,
  readonly viewH: number,
  /* Breathing room, in screen pixels, the camera leaves around the lit boxes
     when it has to pull back to bring them into view. 30 is a box's own corner
     radius and a half: enough that the subject is not against the pane's edge. */
  readonly pad: number,
  /* How much room around the lit boxes counts as "in view with room to spare",
     so the camera holds still instead of re-centring on every step. Separate
     from `pad` although both are 30: pulling back and staying put are different
     decisions, and #207 will want to tune them apart. */
  readonly spare: number,
  /* How far, in screen pixels, a board may overhang its pane and still count
     as wholly on screen, which the camera does not move for. 2 is a stroke's
     width of rounding, not a margin. */
  readonly holdSlack: number,
  /* A pane smaller than this in either direction is mid-resize, or covered, and
     the camera declines to frame anything in it. 60 is under any pane a person
     can read in. */
  readonly minPane: number,
  /* The camera never zooms out past this, whatever it is asked to fit. 0.05
     keeps a wide board a drawable speck rather than a zero that divides. */
  readonly minZoom: number,
  /* Margin, in screen pixels, subtracted from the stage when fitting the whole
     board (16 px on each side, and top and bottom when there is no steps bar).
     32 keeps the board's outer ink off the frame without shrinking a wide board
     more than it must. */
  readonly fitMargin: number,
  /* Vertical margin, in screen pixels, reserved when fitting a board with a
     flow: the 32 px of ordinary margin plus 54 px for the floating steps bar
     at the bottom of the stage, so the last row of boxes does not sit behind
     the controls. */
  readonly fitStepsMargin: number,
  /* The furthest `fitView` will zoom in on a small board. 1.25 lets a two-box
     sketch breathe a little on a big monitor without turning its lettering into
     a billboard. */
  readonly fitMaxZoom: number,
  /* Minimum distance, in screen pixels, from the top edge of the stage when
     `fitView` places the board. 12 keeps a tall board's title clear of the
     pane's top chrome. */
  readonly fitTopInset: number,
};

export type ReadingField = keyof ReadingProfile;

/* The numbers a field may take, as [min, max]. Typed over every field, so a
   field added to the profile without a range here is a type error rather than
   a value anyone can set to anything. The ranges are sanity, not taste: they
   refuse `NaN`, a negative pane and a zoom of a thousand, and nothing a person
   would honestly want to try. */
const LIMITS: Readonly<Record<ReadingField, readonly [number, number]>> = {
  textFloor: [1, 100],
  textTarget: [1, 100],
  subFloor: [1, 100],
  viewW: [200, 10000],
  viewH: [200, 10000],
  pad: [0, 500],
  spare: [0, 500],
  holdSlack: [0, 100],
  minPane: [1, 1000],
  minZoom: [0.001, 1],
  fitMargin: [0, 500],
  fitStepsMargin: [0, 500],
  fitMaxZoom: [0.1, 10],
  fitTopInset: [0, 500],
};

export const READING_FIELDS = Object.keys(LIMITS) as ReadingField[];

const isField = (key: string): key is ReadingField => Object.hasOwn(LIMITS, key);

/* Today's numbers, exactly. They were `TEXT_FLOOR`, `SUB_FLOOR` and
   `REFERENCE_VIEW` in audit.ts, `PAD` and the camera and fit literals in
   camera.ts, plus the 13 px label target from #207. */
export const DEFAULT_PROFILE: ReadingProfile = Object.freeze({
  textFloor: 12,
  textTarget: 13,
  subFloor: 10,
  viewW: 1440,
  viewH: 900,
  pad: 30,
  spare: 30,
  holdSlack: 2,
  minPane: 60,
  minZoom: 0.05,
  fitMargin: 32,
  fitStepsMargin: 86,
  fitMaxZoom: 1.25,
  fitTopInset: 12,
});

/* The share of a reading profile that decides how far the whole board is scaled
   to fit a stage. Shared by `fitView` (the page) and `smallText` (the audit),
   so the two cannot disagree on how big a board's lettering lands (#207). */
export type FitPolicy = Pick<ReadingProfile, 'minZoom' | 'fitMargin' | 'fitStepsMargin' | 'fitMaxZoom'>;

export function fitScale(
  canvas: { w: number, h: number },
  stage: { w: number, h: number },
  hasFlow: boolean,
  policy: FitPolicy = DEFAULT_PROFILE,
): number | null {
  const W = Math.max(1, canvas.w);
  const H = Math.max(1, canvas.h);
  const aw = stage.w - policy.fitMargin;
  const ah = stage.h - (hasFlow ? policy.fitStepsMargin : policy.fitMargin);
  if (aw < 40 || ah < 40) return null;
  return Math.max(policy.minZoom, Math.min(policy.fitMaxZoom, aw / W, ah / H));
}

/* The named presets. Each is the default with the few numbers that make it
   worth naming; a preset says what it changes, so a reader of the registry
   does not have to diff two records to find out. */
const preset = (changes: Partial<ReadingProfile>): ReadingProfile => Object.freeze({ ...DEFAULT_PROFILE, ...changes });

export const PROFILES: Readonly<Record<string, ReadingProfile>> = Object.freeze({
  default: DEFAULT_PROFILE,
  /* The by-eye test put the comfortable size at 12–13. This asks for 13. */
  'floor-13': preset({ textFloor: 13 }),
  /* A small laptop, or a pane of a split on a bigger one. */
  'small-screen': preset({ viewW: 1280, viewH: 720 }),
  'wide-screen': preset({ viewW: 1920, viewH: 1080 }),
});

export const profileNames = (): string[] => Object.keys(PROFILES);

/* `Object.hasOwn`, because a profile named `constructor` or `__proto__` is a
   thing a URL can say. */
export const knownProfile = (name: unknown): name is string => typeof name === 'string' && Object.hasOwn(PROFILES, name);

const known = (): string => profileNames().join(', ');

/* What a board records about its profile, in its state, its export and its log:
   the name, and the numbers that name stood for when it was chosen. The values
   are what govern when present, so a replay or a screenshot is read under the
   numbers it was made with even if a later release retunes the preset — a
   partial record is filled in from the named preset, so a log written before a
   field existed still restores. */
export type ProfileRecord = {
  readonly name: string,
  readonly values?: Readonly<Record<string, number>>,
};

export type Resolved = {
  /* The name that was asked for, or `default` for a board that asked for none. */
  readonly name: string,
  readonly profile: ReadingProfile,
  /* What could not be honoured, one sentence each, for the banner. Empty when
     the profile is exactly what was asked for. */
  readonly problems: readonly string[],
};

/* A number in range for `field`, or the sentence for why not. */
function check(field: ReadingField, value: unknown): { ok: true, value: number } | { ok: false, why: string } {
  const [lo, hi] = LIMITS[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, why: 'is not a number' };
  if (value < lo || value > hi) return { ok: false, why: `must be between ${lo} and ${hi}` };
  return { ok: true, value };
}

/* The profile a board's record stands for.

   `who` is how the problems name the asker, since the same arithmetic serves a
   board's own record and a viewer's URL. A name this build has no preset for
   resolves to the default *and says so*; recorded values keep a name this build
   does not know from being a problem, since the numbers are all that was
   needed. */
export function resolveProfile(record: ProfileRecord | null | undefined, who = 'this board'): Resolved {
  const problems: string[] = [];
  const name = record?.name ?? 'default';
  const named = knownProfile(name);
  const values = record?.values;
  if (!named && !(values && typeof values === 'object')) {
    problems.push(`${who} asks for the reading profile "${name}", which this spiega does not have (it has: ${known()}) — showing it with the default profile instead`);
  }
  const out: Record<string, number> = { ...(named ? PROFILES[name] : DEFAULT_PROFILE) };
  // What a field that cannot be honoured falls back to, said with the number.
  const base = named ? name : 'default';
  if (values && typeof values === 'object') {
    for (const [key, value] of Object.entries(values)) {
      if (!isField(key)) { problems.push(`${who} sets reading.${key}, which is not a field of a reading profile — it is ignored and the rest applies`); continue; }
      const c = check(key, value);
      if (c.ok) out[key] = c.value;
      else problems.push(`${who} sets reading.${key} to ${JSON.stringify(value)}, which ${c.why} — ${key} uses the ${base} value (${out[key]}) and the rest of the values apply`);
    }
  }
  return { name, profile: out as ReadingProfile, problems };
}

/* The numbers of a profile as plain data, in field order, for a record. */
export const valuesOf = (profile: ReadingProfile): Record<string, number> =>
  Object.fromEntries(READING_FIELDS.map(f => [f, profile[f]]));

/* What `spiega open --profile NAME` records: the name, and what it stands for
   now. Null for a name nothing is registered under. */
export const recordOf = (name: string): ProfileRecord | null =>
  knownProfile(name) ? { name, values: valuesOf(PROFILES[name]) } : null;

/* A viewer's own choices, read off the board's URL: `?profile=<name>` and
   `?reading.<field>=<value>`. They steer that viewer's camera and nothing else
   — the board's audit is a fact about the board, recorded on it, and one
   person's window must not change what an agent is told about the drawing. */
export type Viewer = {
  readonly name: string | null,
  readonly values: Readonly<Record<string, number>>,
  readonly problems: readonly string[],
};

export const NO_VIEWER: Viewer = Object.freeze({ name: null, values: Object.freeze({}), problems: Object.freeze([]) });

const PREFIX = 'reading.';

export function parseViewer(search: string): Viewer {
  const params = new URLSearchParams(search);
  const problems: string[] = [];
  let name: string | null = null;
  const values: Record<string, number> = {};
  const asked = params.get('profile');
  if (asked !== null) {
    if (knownProfile(asked)) name = asked;
    else problems.push(`this URL asks for ?profile=${asked}, which this spiega does not have (it has: ${known()}) — ignored, the board's own profile is used instead`);
  }
  for (const key of new Set([...params.keys()])) {
    if (!key.startsWith(PREFIX)) continue;
    const field = key.slice(PREFIX.length);
    const raw = params.get(key) ?? '';
    if (!isField(field)) {
      problems.push(`this URL sets ?${key}, which is not a field of a reading profile (they are ${READING_FIELDS.join(', ')}) — it is ignored and the rest applies`);
      continue;
    }
    // Number('') is 0, and an empty value is a typo rather than a zero.
    const c = check(field, raw.trim() === '' ? NaN : Number(raw));
    if (c.ok) values[field] = c.value;
    else problems.push(`this URL sets ?${key}=${raw}, which ${c.why} — ${field} keeps the profile's own value and the rest of the URL's values apply`);
  }
  return { name, values, problems };
}

/* The profile this viewer's camera runs under: the board's, unless the URL
   chose another by name — whose numbers then replace the board's recorded ones
   rather than mixing with them — and then the URL's own numbers on top. */
export function viewerProfile(record: ProfileRecord | null | undefined, viewer: Viewer = NO_VIEWER): Resolved {
  const board = resolveProfile(record);
  const base = viewer.name !== null
    ? resolveProfile({ name: viewer.name })
    : board;
  const own = Object.keys(viewer.values).length
    ? resolveProfile({ name: base.name, values: { ...valuesOf(base.profile), ...viewer.values } })
    : base;
  return {
    name: viewer.name ?? board.name,
    profile: own.profile,
    problems: [...board.problems, ...viewer.problems],
  };
}

/* The sentence the page's banner carries, or null when there is nothing to say.
   Each problem says what became of the numbers itself — an unknown name shows
   the board under the default, a bad value falls back for that one field — since
   the two are different things and one closing clause cannot be true of both. */
export function readingBanner(problems: readonly string[]): string | null {
  return problems.length ? problems.join('. ') : null;
}
