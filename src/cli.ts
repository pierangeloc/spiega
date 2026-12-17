#!/usr/bin/env node
/* ============================================================
   spiega CLI — what the agent actually calls.

   The commands are shaped for an agent mid-sentence, not for a build script:
   one short call adds one thing to the board and returns immediately. If no
   board is running, `draw` starts one, so an agent never has to check first.
   ============================================================ */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BoardSpec } from './spec.js';
import type { Board } from './board/state.js';
import type { Remark } from './board/remarks.js';
import type { Registered } from './board/server.js';

/* The first thing that runs, before any of the modules below are imported.

   Those modules use syntax a Node older than the engines floor will refuse to
   parse, so without this check an old node fails several modules deep with a
   SyntaxError that names a file nobody typed and never mentions the version.
   The floor is read from package.json rather than repeated, so there is one
   place to change it. */
{
  let floor = 20;
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const found = String((pkg.engines && pkg.engines.node) || '').match(/\d+/);
    floor = Number(found && found[0]) || floor;
  } catch { /* a checkout without package.json keeps the known floor */ }
  const major = Number(process.versions.node.split('.')[0]);
  if (major < floor) {
    console.error(`spiega needs Node ${floor} or newer, but the node running it is ${process.versions.node} (${process.execPath}), so run it with a newer node or reinstall spiega under one.`);
    process.exit(1);
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
let argv = process.argv.slice(2);

/* Flags may come before the command. `spiega --board api draw ...` and
   `spiega draw --board api ...` are the same thing, and a person who types
   the first and is told there is no such command "--board" has been failed by
   the parser, not by themselves. The command is rotated to the front; flag()
   and positional() see the array they expect. */
{
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-')) {
    const takesValue = argv[i + 1] != null && !argv[i + 1].startsWith('-');
    i += takesValue ? 2 : 1;
  }
  if (i > 0 && i < argv.length) argv = [argv[i], ...argv.slice(0, i), ...argv.slice(i + 1)];
}
const cmd = argv[0];

/* Anything in argv that is shaped like a flag is treated as one, by flag()
   below and by the check further down in equal measure. They have to agree:
   a token one of them reads as a value and the other as a flag is how an
   unknown flag would slip through, or a known one be refused. `-` on its own
   is stdin and a bare `--` is not a name, so a flag needs a letter after its
   dashes. */
const isFlag = (a: string): boolean => /^--?[A-Za-z]/.test(a);

/* One name, two dialects. The CLI says `--keep-title` and the MCP tool says
   `keepTitle` for the same option (src/mcp/server.ts), so somebody who has
   read one and is typing at the other is not wrong, only in the wrong dialect
   — and until both spellings answer, the two vocabularies are free to drift
   apart one option at a time. Comparing on the kebab form makes them the same
   flag at the one place it matters, the lookup. */
const canon = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const flagName = (a: string): string => canon(a.replace(/^--?/, '').split('=')[0]);

/* Accepts both `--out x` and the short `-o x`, since the help advertises both,
   and `--out=x`, which positional() has always known to step over but flag()
   could not read — so it was accepted and then ignored, which is the whole
   complaint. argv[0] is the command, never a flag, because of the rotation
   above. */
function flag(name: string): string | true | null;
function flag<D>(name: string, def: D): string | true | D;
function flag(name: string, def: unknown = null): unknown {
  const want = canon(name);
  const i = argv.findIndex((a, at) => at > 0 && isFlag(a) && flagName(a) === want);
  if (i < 0) return def;
  const eq = argv[i].indexOf('=');
  if (eq >= 0) return argv[i].slice(eq + 1) || true;
  const v = argv[i + 1];
  return v && !v.startsWith('-') ? v : true;
}

/* A flag that takes a value, read as one. Given bare — `--out` with nothing
   after it — it has no value, and reads as absent: the default applies, rather
   than `true` reaching a call that wants a path. */
const value = (v: string | true | null): string | null => (v === true ? null : v);
const positional = () => argv.slice(1).filter((a, i, all) =>
  !a.startsWith('--') && !(i > 0 && all[i - 1].startsWith('--') && !all[i - 1].includes('=')));

const die: (msg: string, code?: number) => never = (msg, code = 1) => { console.error(msg); process.exit(code); };

/* ---------- flags a command will answer for ---------- */

/* Every command asks for the flags it knows, by name, and nothing ever looked
   at what was left over — so a flag nobody asked for was not rejected, it was
   never looked at at all. On most commands that is merely unhelpful. On clear
   it destroys work: `spiega clear --keepTitle` wiped the title and printed it
   on the way out, which reads like a confirmation that it was kept.

   Hence this table, which is the one place that knows what a command accepts.
   It is a list and not something inferred from the flag() calls, because those
   run inside the command: `serve` returns early when a board is already up and
   never reaches `--open`, so nothing a running command can observe about
   itself tells you which flags were legitimate.

   Keep it in step with HELP, and with the switch below. A flag added to a
   command and not to its row here is refused before the command runs. */
const GLOBAL_FLAGS = ['board', 'name'];
const FLAGS: Record<string, string[]> = {
  serve: ['port', 'open', 'solo', 'foreground', 'quiet', 'tab', 'size', 'browser'],
  open: ['tab', 'size', 'pos', 'browser', 'new', 'profile'],
  focus: ['tab', 'size', 'browser'],
  install: ['detect', 'list', 'path', 'no-path', 'bin-dir'],
  'mcp-config': ['shape'],
  bench: ['list', 'models', 'out', 'timeout'],
  draw: ['chapter'], op: ['chapter'],
  say: ['step', 'edge'],
  tag: ['step', 'edge', 'match'],
  step: [], script: [], replay: [], settle: [],
  remarks: ['all'],
  chapter: [], chapters: [],
  clear: ['keep-title', 'force'],
  render: ['o', 'out', 'step'],
  compare: ['profiles', 'viewport', 'o', 'out'],
  snapshot: ['o', 'out'],
  boards: [], url: [], doctor: [], migrate: [],
  stop: ['all', 'server'],
  version: [], '--version': [], '-v': [],
  help: [], '--help': [], '-h': [],
};

/* Only to say "did you mean". A suggestion that is not the flag the person
   meant is worse than no suggestion, so what counts as near scales with the
   length of the name: two edits away from `keep-title` is still recognisably
   that flag, while two edits away from `name` is any four-letter word. */
const distance = (a: string, b: string): number => {
  let prev = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
};

/* Before the command runs, not inside it: a `clear` that has already cleared
   has nothing left to refuse. */
if (cmd != null && Object.hasOwn(FLAGS, cmd) && !argv.slice(1).some(a => a === '--help' || a === '-h')) {
  const allowed = [...FLAGS[cmd], ...GLOBAL_FLAGS].map(canon);
  const known = new Set(allowed);
  const bad = argv.slice(1).filter(a => isFlag(a) && !known.has(flagName(a)));
  if (bad.length) {
    const spell = (n: string): string => (n.length === 1 ? '-' : '--') + n;   // the help advertises `-o`
    const lines = bad.map(a => {
      const want = flagName(a);
      const near = allowed
        .filter(n => distance(want, n) <= Math.max(1, Math.floor(Math.max(want.length, n.length) / 4))
          || (want.length >= 3 && n.startsWith(want)))
        .sort((x, y) => distance(want, x) - distance(want, y))[0];
      return `unknown flag ${a.split('=')[0]}${near ? `; did you mean ${spell(near)}?` : ''}`;
    });
    die(`spiega ${cmd}: ${lines.join('\n  ')}\n`
      + `  nothing was done. ${cmd} takes ${allowed.map(spell).join(' ')}`);
  }
}

/* `--board NAME` picks which board this command talks to. `--name NAME` means
   the same thing, because that is what people type at `spiega serve` when they
   want a board called beta. Ignoring it there registered the board under the
   session's name instead, so the `stop --board beta` that followed was asked
   to stop something that had never been created. It is set into the
   environment rather than threaded through every call site, because that is
   also how a harness selects one: the MCP registration sets SPIEGA_BOARD,
   and a Claude session and an opencode session then draw on different boards
   without either knowing the other exists. */
const boardFlag = flag('board') ?? flag('name');
if (boardFlag && boardFlag !== true) process.env.SPIEGA_BOARD = String(boardFlag);

/* ---------- talking to a running board ---------- */

/* The board this command is for, started if it is not up yet. One server holds
   every board, so "starting" one is usually a map entry on a process that is
   already running — see resolveBoard. */
async function boardURL(opts: { autostart: true }): Promise<string>;
async function boardURL(opts?: { autostart?: boolean }): Promise<string | null>;
async function boardURL({ autostart = false }: { autostart?: boolean } = {}): Promise<string | null> {
  const { resolveBoard } = await import('./board/server.js');
  const url = await resolveBoard(undefined, { start: autostart });
  if (!url && autostart) die('spiega: could not start a board (see $TMPDIR/spiega.log)');
  return url;
}

const alive = async (url: string): Promise<boolean> => (await import('./board/server.js')).alive(url);

/* What a person needs to see before a command changes a board: the name it
   resolved to, the title on it, and the url. Two boards can have the same
   name-shaped answer to "which one?", and only the title tells them apart. */
async function boardIdentity(url: string): Promise<{ name: string, title: string | null, url: string }> {
  const read = async (p: string): Promise<{ name?: string, title?: string }> => {
    try {
      return await (await fetch(url + p, { signal: AbortSignal.timeout(900) })).json();
    } catch { return {}; }
  };
  const [who, state] = await Promise.all([read('/whoami'), read('/state')]);
  const fromUrl = (String(url).match(/\/b\/([^/]+)\/?$/) || [])[1];
  return {
    name: who.name || (fromUrl ? decodeURIComponent(fromUrl) : 'board'),
    title: state.title || null,
    url,
  };
}

const describeBoard = (b: { name: string, title?: string | null, url: string }): string =>
  `"${b.name}"${b.title ? ` \u2014 "${b.title}"` : ' \u2014 untitled'}  ${b.url}`;

/* What POST /op answers, as far as this reads it. */
interface OpReply {
  errors?: string[];
  warnings?: string[];
  nodes?: number;
  edges?: number;
  steps?: number;
  amended?: { chapter: number, title?: string, nodes: number, edges: number, steps: number };
  audit?: { lines?: string[] } | null;
}

async function send(ops: unknown[], { quiet = false, audit = false }: { quiet?: boolean, audit?: boolean } = {}): Promise<OpReply> {
  const url = await boardURL({ autostart: true });
  const res = await fetch(url + '/op', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ops, ...(audit ? { audit: true } : {}) }),
  });
  const body: OpReply = await res.json().catch(() => ({}));
  if (!quiet) {
    if (body.errors?.length) console.error(body.errors.join('\n'));
    if (body.warnings?.length) console.error(body.warnings.join('\n'));
    if (body.audit?.lines?.length) console.error(body.audit.lines.join('\n'));
    const a = body.amended;
    console.log(a
      ? `${url}  chapter ${a.chapter} "${a.title || 'untitled'}"  ${a.nodes} boxes, ${a.edges} lines, ${a.steps} steps`
      : `${url}  ${body.nodes ?? 0} boxes, ${body.edges ?? 0} lines, ${body.steps ?? 0} steps`);
  }
  // A rejected op must not leave a zero exit behind the summary line: scripts
  // and agents read the status, and "it printed something" is not success.
  if (body.errors?.length) process.exitCode = 1;
  return body;
}

/* Ops may arrive as one object, an array, JSON on stdin, or a file path. */
async function readOps(arg: string | undefined): Promise<unknown[]> {
  let raw = arg;
  if (!raw || raw === '-') raw = fs.readFileSync(0, 'utf8');
  else if (!raw.trimStart().startsWith('{') && !raw.trimStart().startsWith('[') && fs.existsSync(raw)) {
    raw = fs.readFileSync(raw, 'utf8');
  }
  let parsed: unknown[] | (BoardSpec & { ops?: unknown[] });
  try { parsed = JSON.parse(raw); }
  catch (e) { die(`spiega: that is not valid JSON (${(e as Error).message})`); }
  if (Array.isArray(parsed)) return parsed;
  if (parsed.ops) return parsed.ops;
  // A whole spec, not an op list: turn it into the ops that would build it.
  // Imported here rather than at the top of the file so the Node version check
  // above still runs before anything in src/ is parsed.
  if (parsed.nodes || parsed.edges) return (await import('./spec.js')).specToOps(parsed);
  return [parsed];
}

/* ---------- commands ---------- */

const HELP = `spiega — a hand-drawn board an agent draws on while it explains

  spiega <command> --help       show that command's options (including --board)
  spiega help <command>         same help, by command name

  serve [--port N] [--open]     start the board in the background (--solo: own process)
        [--foreground]          hold the terminal instead; stop --server ends either
  open [--tab] [--size WxH]     show the board: raise its window, or open one
       [--new]                  a second window of the same board
       [--profile NAME]         judge and frame it by another reading profile
  version                       which copy this is, and where it came from
  doctor                        check that agents are reading the current version
  migrate                       move everything over from the old handwave name
  install [targets...]          wire it into your agents (--detect to see what it would do)
                                asks before touching your shell startup files
                                (--path / --no-path to answer in advance;
                                --bin-dir DIR to link the command somewhere else)
  mcp-config [--shape S]        print the MCP entry to paste into any other harness
  bench <prompt> --models a,b   draw the same explanation with several models
  draw <json|file|->            add to the board (one op, or a list, or a whole spec)
       [--chapter N|title]      aim them at a chapter already taught instead
  op <json|file|->              alias for draw
  say  <text> [--step N]        put a line in the transcript beside the drawing
  step [N|next|prev|off]        light up one step of the flow
  script                        list the lines, numbered, with the step each is tied to
  remarks [--all]               what the reader wrote back on the board that you have not seen yet
  tag <N> --step M              tie line N to step M (--match TEXT, --step off)
  replay                        play the board back from its own log, as a movie
  settle                        tidy the finished board once and freeze its positions
  chapter <title>               start the next chapter, keeping the one just drawn
  chapters                      the chapters of this explanation, and which is live
  clear [--keep-title]          wipe the board
  render <spec.json> -o F.html  render a spec to a standalone file, no server
  compare <spec.json> --profiles A,B   the spec framed under each reading profile, side by side
  snapshot [-o F.html]          save the live board as a standalone file
  boards                        every board running, and which one this shell uses
  focus                         bring this session's board to the front (opens one if needed)
  url                           print the running board's URL
  stop [--all|--server]         stop this shell's board, every one, or the server

Every command takes --board NAME (or --name, or SPIEGA_BOARD) and talks to
that board, starting it if it is not running. One board per conversation: a
Claude session and an opencode session drawing on the same board interleave
two explanations into one picture. "spiega install" gives each harness its own
name, so this happens without anyone thinking about it.

A flag it does not know stops the command rather than being ignored, and a
two-word flag answers to either spelling: --keep-title and --keepTitle are the
same flag, because the MCP tools name that option the second way.

One process serves them all, on port 4777, each board under /b/<name>. Eight
boards cost one Node runtime rather than eight, and all of them run the code
that is on disk. "serve --solo" gives a board a process of its own if you ever
need one isolated from the rest.

Ops are small JSON objects:
  {"op":"node","id":"gw","kind":"gateway","label":"API Gateway","sub":"authn"}
  {"op":"edge","from":"gw","to":"orders","label":"gRPC","async":false}
  {"op":"note","label":"idempotency key\\nlives 24h"}
  {"op":"boundary","label":"our VPC","members":["gw","orders"]}
  {"op":"step","edge":"gw>orders","step":"Gateway forwards the call"}
  {"op":"say","text":"The gateway checks the token first.","step":2}
  {"op":"tag","match":"Flyway V25","step":6}   (or {"line":7}; "step":null unties)

A "say" with a step lights that line in the script while that step is walked;
a line about the whole board carries no step and never dims.

kinds: client gateway service compute datastore cache queue external note

install targets: claude codex gemini opencode pi copilot cursor windsurf zed
                 vscode claude_desktop herdr project
  spiega install                 whatever is on this machine
  spiega install --detect        what that would be, without doing it
  spiega install --list          every target and what it writes
  spiega install project         an AGENTS.md block in the current repo
  spiega install codex gemini    just those

Skills are symlinked, not copied, so they track the repo. MCP entries point at
this checkout, so a new agent session always starts on the current code.

"open" gives the board a chromeless window of its own (Chrome/Brave/Edge app mode),
which is the right place to pan and zoom. A terminal pane has to push every frame
through the TTY, so it is good for glancing and for stepping a flow, not for roaming.
  --tab          an ordinary browser tab instead of its own window
  --size 1100x900 --pos 60,60
  --profile floor-13   judge and frame the board by another reading profile (docs/reading-profile.md)
  --browser brave`;

const FLAG_HELP: Record<string, readonly [string, string]> = {
  board: ['NAME', 'select a saved or running board (default: this session’s board)'],
  name: ['NAME', 'alias for --board'],
  port: ['N', 'server port (default: 4777)'],
  open: ['', 'open the browser after serving'],
  solo: ['', 'serve this board in its own process'],
  foreground: ['', 'run the server in this terminal instead of the background'],
  quiet: ['', 'suppress status output'],
  tab: ['', 'use an ordinary browser tab instead of an app window'],
  size: ['WxH', 'window size, e.g. 1100x900'],
  pos: ['X,Y', 'window position, e.g. 60,60'],
  browser: ['NAME', 'browser to launch (e.g. brave)'],
  new: ['', 'open a second window instead of raising the existing one'],
  profile: ['NAME', 'reading profile to judge and frame the board by (default, floor-13, small-screen, wide-screen)'],
  chapter: ['N|TITLE', 'target a chapter already taught'],
  step: ['N|OFF', 'tie a line to a step, or select a render step'],
  edge: ['FROM>TO', 'tie a line to an edge'],
  match: ['TEXT', 'find a transcript line by text'],
  'keep-title': ['', 'retain the current title'],
  force: ['', 'skip the clear confirmation'],
  profiles: ['A,B', 'comma-separated reading profiles to frame the board under'],
  viewport: ['WxH', 'frame every panel in this viewport (default: each profile’s own, 1440x900)'],
  o: ['FILE', 'output file'], out: ['FILE', 'output file (alias for -o on render and snapshot)'],
  all: ['', 'stop all boards, or read every remark again'], server: ['', 'stop the shared server'],
  detect: ['', 'show detected install targets without writing files'],
  list: ['', 'list available install targets or benchmark models'],
  path: ['', 'update shell PATH'], 'no-path': ['', 'leave shell PATH unchanged'],
  'bin-dir': ['DIR', 'directory for the command link'],
  shape: ['FORMAT', 'MCP format: stdio, servers, opencode, zed, pi, toml'],
  models: ['A,B', 'comma-separated model names'], timeout: ['SECONDS', 'benchmark timeout'],
};

const COMMAND_HELP: Record<string, readonly [string, string]> = {
  serve: ['[--port N] [--open] [--foreground]', 'Start the board in the background, or in this terminal with --foreground.'],
  open: ['', 'Raise this board’s window or open one. A saved board is restored as it was.'],
  focus: ['', 'Bring this session’s board to the front, opening it if needed.'],
  install: ['[TARGETS...]', 'Wire spiega into the named agents, or detect installed agents.'],
  'mcp-config': ['', 'Print an MCP entry for another harness.'],
  bench: ['<PROMPT> --models A,B', 'Draw the same explanation with several models.'],
  draw: ['<JSON|FILE|->', 'Add an op, list of ops, or spec to the board.'],
  op: ['<JSON|FILE|->', 'Alias for draw.'],
  say: ['<TEXT>', 'Put a line in the transcript beside the drawing.'],
  tag: ['<N> --step M', 'Tie a transcript line to a step (or use --match TEXT and --step off).'],
  step: ['[N|next|prev|off]', 'Light a step in the flow.'],
  script: ['', 'List transcript lines with their step links.'],
  remarks: ['[--all]', 'Print what the reader wrote on the board that you have not seen yet; --all reads them again.'],
  replay: ['', 'Play the board back from its op log.'],
  settle: ['', 'Tidy the board once and freeze its positions.'],
  chapter: ['<TITLE>', 'Start the next chapter, keeping the current one.'],
  chapters: ['', 'List chapters and the live chapter.'],
  clear: ['', 'Wipe this board.'],
  render: ['<SPEC.JSON>', 'Render a spec to a standalone HTML file, without a server.'],
  compare: ['<SPEC.JSON> --profiles A,B', 'Frame a spec under several reading profiles, side by side, in one HTML file.'],
  snapshot: ['', 'Save the live board as standalone HTML.'],
  boards: ['', 'List running and saved boards and this shell’s board.'],
  url: ['', 'Print this board’s URL.'],
  doctor: ['', 'Check that agents are reading this version.'],
  migrate: ['', 'Move configuration from the old handwave name.'],
  stop: ['', 'Stop this board, all boards, or the server.'],
  version: ['', 'Show the version and installation location.'],
  help: ['[COMMAND]', 'Show the full guide, or help for one command.'],
};

/* The accepted flags are the source of truth. If a new command or option is
   added without help, fail loudly rather than serving a partial guide. */
for (const [name, options] of Object.entries(FLAGS)) {
  if (!Object.hasOwn(COMMAND_HELP, name) && !['--version', '-v', '--help', '-h'].includes(name))
    throw new Error(`spiega ${name} has no command help`);
  for (const option of [...options, ...GLOBAL_FLAGS])
    if (!Object.hasOwn(FLAG_HELP, option)) throw new Error(`spiega ${name} has no help for ${option}`);
}

function commandHelp(name: string): string {
  const [args, description] = COMMAND_HELP[name === '--version' || name === '-v' ? 'version' :
    name === '--help' || name === '-h' ? 'help' : name];
  const options = [...FLAGS[name], ...GLOBAL_FLAGS];
  return `Usage: spiega ${name}${args ? ` ${args}` : ''} [options]\n\n${description}\n\nOptions:\n${options.map(option => {
    const [value, detail] = FLAG_HELP[option];
    return `  ${((option.length === 1 ? '-' : '--') + option + (value ? ` ${value}` : '')).padEnd(23)} ${detail}`;
  }).join('\n')}\n  ${'--help, -h'.padEnd(23)} show this help\n\n` +
    (name === 'open' ? 'Example: spiega open --board city-hubs-api-2\n\n' : '') +
    'Use spiega help for the full guide.';
}

const main = async () => {
  if (cmd && Object.hasOwn(FLAGS, cmd) && argv.slice(1).some(a => a === '--help' || a === '-h')) {
    console.log(commandHelp(cmd));
    return;
  }
  switch (cmd) {
    /* The flags are read by @spiega/cli, on effect/cli (#158). The table
       above has already refused anything it does not know, so what reaches
       there is only ever `serve`'s own flags, exactly as before. */
    case 'serve': {
      const { runServe } = await import('../packages/cli/src/index.js');
      await runServe(argv.slice(1));
      return;
    }

    /* Is what is running the thing that is on disk? Four different kinds of
       thing go stale in four different ways, and the one that bites is the
       process that has been alive since before the change. */
    case 'doctor': {
      // A checkout without dist/, or an unpacked build without dependencies,
      // cannot load effect/cli. Diagnose it before importing the command.
      const built = fs.existsSync(path.join(HERE, '../packages/cli/src/index.js'));
      let installed = true;
      try { import.meta.resolve('effect/cli'); } catch { installed = false; }
      if (!built || !installed) {
        // The full doctor is Effect, which is exactly what is missing here,
        // so this is the one diagnosis that can still run: say what is broken
        // and how to fix it, in the doctor's own shape.
        const { c, sym, pad, heading } = await import('./term.js');
        const g = sym();
        const rows = [];
        if (!built) rows.push({ level: 'bad', what: 'build', detail: 'compiled CLI is missing', fix: 'pnpm install && pnpm run build' });
        if (!installed) rows.push({ level: 'bad', what: 'dependencies', detail: 'effect/cli is not installed', fix: 'pnpm install' });
        const w = Math.max(...rows.map(r => r.what.length)) + 2;
        console.log(heading('spiega doctor'));
        for (const r of rows) console.log(`  ${c.accent(g.bad)} ${c.bold(pad(r.what, w))}${r.detail}`);
        console.log(`\n  ${c.bold('To fix')}`);
        for (const f of [...new Set(rows.map(r => r.fix))]) console.log(`    ${c.dim(g.arrow)} ${f}`);
        console.log('');
        process.exitCode = 1;
        return;
      }
      const { runDoctor } = await import('../packages/cli/src/index.js');
      await runDoctor(argv.slice(1));
      return;
    }

    /* The move from the old name. Safe to run twice and reports what it
       could not do itself, because a silent half-migration is the failure
       this exists to prevent. */
    case 'migrate': {
      const { migrate } = await import('./migrate.js');
      const { c, sym, pad, heading } = await import('./term.js');
      const g = sym();
      const rows = migrate();
      const mark = { done: c.good(g.ok), skip: c.dim(g.idle), todo: c.warn(g.warn) };
      const w = Math.max(...rows.map(r => r.what.length)) + 2;
      console.log(heading('spiega migrate \u2014 from handwave'));
      for (const r of rows) console.log(`  ${mark[r.level]} ${c.bold(pad(r.what, w))}${c.dim(r.detail)}`);
      const left = rows.filter(r => r.level === 'todo');
      console.log(left.length
        ? `\n  ${c.warn(g.warn)} ${left.length} thing(s) need you \u2014 then run ${c.plain('spiega install')}\n`
        : `\n  ${c.dim(`Now run ${c.plain('spiega install')} to register under the new name.`)}\n`);
      return;
    }

    case 'install': {
      const { runInstall } = await import('../packages/cli/src/index.js');
      await runInstall(argv.slice(1));
      return;
    }

    /* Every harness worth the name speaks MCP, but they keep their config in
       different files and shapes. For the ones `install` knows, it writes them.
       For anything else — a harness that did not exist last week — print the
       entry so it can be pasted, rather than leaving the person to guess. */
    case 'mcp-config': {
      const entry = path.join(HERE, 'mcp', 'server.js');
      const { piMcpEntry } = await import('./pi.js');
      const shape = String(flag('shape') || 'stdio');
      const shapes: Record<string, object | null> = {
        stdio: { mcpServers: { spiega: { type: 'stdio', command: 'node', args: [entry] } } },
        servers: { servers: { spiega: { type: 'stdio', command: 'node', args: [entry] } } },
        opencode: { mcp: { spiega: { type: 'local', command: ['node', entry], enabled: true } } },
        zed: { context_servers: { spiega: { source: 'custom', command: 'node', args: [entry] } } },
        pi: { mcpServers: { spiega: piMcpEntry(entry) } },
        toml: null,
      };
      if (shape === 'toml') return void console.log(`[mcp_servers.spiega]\ncommand = "node"\nargs = ["${entry}"]`);
      if (!shapes[shape]) die(`spiega mcp-config: unknown shape "${shape}" (stdio, servers, opencode, zed, pi, toml)`);
      console.log(JSON.stringify(shapes[shape], null, 2));
      return;
    }

    case 'bench': {
      const { bench, listModels } = await import('./bench.js');
      if (flag('list')) return void console.log((await listModels()).join('\n'));
      const prompt = argv.slice(1).find(a => !a.startsWith('-')
        && argv[argv.indexOf(a) - 1] !== '--models' && argv[argv.indexOf(a) - 1] !== '--out');
      if (!prompt) die('spiega bench: give me something to explain');
      await bench(prompt, {
        models: String(flag('models') || '').split(',').map(s => s.trim()).filter(Boolean),
        out: value(flag('out')) || 'bench',
        timeout: Number(flag('timeout', 180)),
      });
      return;
    }

    /* The flags are read by @spiega/cli, on effect/cli (#158); the board-name
       refusal stays here because it is about positional(), not a flag. */
    case 'open': {
      if (positional().length) die('spiega open: board names require --board NAME (try spiega open --help); nothing was opened.');
      const { runOpen } = await import('../packages/cli/src/index.js');
      await runOpen(argv.slice(1));
      return;
    }

    /* `--chapter` aims the same ops at a chapter already taught: the box that
       was forgotten, the label that was wrong. Without it they land where the
       drawing is happening now. */
    case 'draw': case 'op': {
      const ops = await readOps(positional()[0]);
      const at = flag('chapter');
      if (at == null) return void (await send(ops, { audit: true }));
      const chapter = /^\d+$/.test(String(at).trim()) ? Number(at) : at;
      return void (await send([{ op: 'amend', chapter, ops }], { audit: true }));
    }

    case 'settle':
      return void (await send([{ op: 'settle' }], { audit: true }));

    /* The break that keeps what came before. `clear` is still there for a new
       subject; this is for the next part of the same explanation. */
    case 'chapter': {
      const title = positional().join(' ');
      if (!title) die('spiega chapter: name the chapter');
      return void (await send([{ op: 'chapter', title }]));
    }

    case 'chapters': {
      const url = await boardURL({ autostart: false });
      if (!url) die('spiega chapters: no board is running');
      const b: Board = await (await fetch(url + '/state')).json();
      const { c, sym, heading } = await import('./term.js');
      const g = sym();
      const all = [...(b.chapters || []).map(ch => ({ ...ch, live: false })),
        { title: b.chapter, nodes: b.nodes, transcript: b.transcript, live: true }];
      if (all.length === 1 && !b.chapter) return void console.log('one board, no chapters');
      console.log(heading('spiega chapters'));
      all.forEach((ch, i) => {
        const name = ch.title || c.dim('untitled');
        const size = c.dim(`${ch.nodes.length} boxes ${g.dot} ${ch.transcript.length} lines`);
        console.log(`  ${c.dim(String(i + 1).padStart(3))} ${ch.live ? c.accent(g.dot) : ' '} ${name}  ${size}`);
      });
      // Where a reader sees all of this at once, with the chapters that share
      // a box joined up. It is the first tab, but nothing in a terminal says so.
      console.log(`\n  ${c.dim('all of them at once:')} ${url}#map`);
      return;
    }

    case 'say': {
      const step = flag('step'), edge = flag('edge');
      const text = positional().join(' ');      // positional() already drops `--flag value` pairs
      if (!text) die('spiega say: nothing to say');
      // tying the line to a step lets the rail light it when that step is lit
      const op: Record<string, unknown> = { op: 'say', text };
      if (step) op.step = Number(step);
      if (edge) op.edge = edge;
      return void (await send([op]));
    }

    /* The board already holds every op in order, so playing the explanation
       again is a request, not a redraw: nothing is re-thought and nothing is
       re-sent. Useful straight after a long answer — "watch that again" — and
       cheap enough for the agent to offer it itself. */
    case 'replay': {
      const url = await boardURL({ autostart: false });
      if (!url) die('spiega replay: no board is running');
      const res = await fetch(url + '/replay');
      // A board started before this command existed answers 404; say so, since
      // the fix is to restart it and that is not guessable from a stack trace.
      if (!res.ok) die('spiega replay: the running board is older than this command \u2014 `spiega stop`, then start it again');
      const r: { ops: number, viewers: number } = await res.json();
      if (!r.ops) die('spiega replay: nothing has been drawn yet');
      if (!r.viewers) console.error('spiega: no window is watching — run `spiega open` to see it');
      return void console.log(`replaying ${r.ops} ops for ${r.viewers} viewer${r.viewers === 1 ? '' : 's'}`);
    }

    /* Tie a line that is already on the board to a step, or untie it. The
       explanation does not have to be run again to fix a tag. */
    case 'tag': {
      const step = flag('step'), edge = flag('edge'), match = flag('match');
      const line = positional()[0];
      if (!line && !match) die('spiega tag: which line? `spiega script` lists them, or use --match');
      if (!step && !edge) die('spiega tag: --step N, --edge a>b, or --step off to untie it');
      const op: Record<string, unknown> = { op: 'tag' };
      if (match) op.match = match; else op.line = Number(line);
      if (edge) op.edge = edge;
      if (step) op.step = step === 'off' || step === true ? null : Number(step);
      return void (await send([op]));
    }

    /* The script as the board holds it, numbered, with what each line is tied
       to. The numbers are what `spiega tag` takes. */
    case 'script': {
      const url = await boardURL({ autostart: false });
      if (!url) die('spiega script: no board is running');
      const b: Board = await (await fetch(url + '/state')).json();
      const { scriptSteps, tagReport } = await import('./board/script.js');
      const { c, sym, pad, heading } = await import('./term.js');
      const g = sym();
      const at = scriptSteps(b);
      if (!b.transcript.length) return void console.log('nothing said yet');

      console.log(heading('spiega script'));
      at.forEach((step, i) => {
        const tag = step == null ? c.dim(` ${g.dot} `) : c.accent(` ${String(step + 1).padStart(2)}`);
        const line = b.transcript[i];
        const text = line.text.replace(/\n/g, ' ');
        // the reader's remarks are numbered with the lines, since `tag` counts them, but they are not the script
        if (line.by === 'reader') return void console.log(`  ${c.dim(String(i + 1).padStart(3))}${c.dim(' \u21b3 ')} ${c.dim(`reader: ${text.slice(0, 80)}`)}`);
        console.log(`  ${c.dim(String(i + 1).padStart(3))}${tag}  ${text.slice(0, 88)}`);
      });

      const r = tagReport(b);
      console.log(`\n  ${r.lines} lines ${c.dim(g.dot)} ${r.tagged} tied to a step ${c.dim(g.dot)} ${r.steps} steps`);
      if (r.steps && r.tagged < r.lines && !r.tagged) {
        console.log(`  ${c.dim('Nothing is tagged, so the rail highlights nothing. Tag the lines that explain one hop.')}`);
      }
      /* The rail shows what was said, in order. Tags that run backwards are
         not a rendering fault, they are the narration order — worth saying,
         because from the board it looks like a sort gone wrong. */
      if (!r.ordered) {
        const where = r.backwards.map(x => `line ${x.line} (step ${x.step} after step ${x.after})`).join(', ');
        console.log(`  ${c.warn(g.warn)} ${c.plain('the tags run backwards:')} ${c.dim(where)}`);
        console.log(`  ${c.dim('The rail shows what was said, in order, so the numbers will look jumbled.')}`);
        console.log(`  ${c.dim('If the flow is the spine of this explanation, say the lines in step order;')}`);
        console.log(`  ${c.dim(`otherwise untag the ones that are not about a single hop (${c.plain('spiega tag N --step off')}).`)}`);
      }
      console.log('');
      return;
    }

    /* What the person looking at the board wrote back on it (#44). The same
       watermark as the MCP tool's, on the server: asking advances it, and
       nothing here can move it back. */
    case 'remarks': {
      const url = await boardURL({ autostart: false });
      if (!url) die('spiega remarks: no board is running');
      const all = !!flag('all');
      const r = await fetch(url + '/remarks', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ all }),
      });
      if (!r.ok) {
        const why: { error?: string } | null = await r.json().catch(() => null);
        die(`spiega remarks: the board answered ${r.status} ${why?.error ?? r.statusText}`);
      }
      const { remarks }: { remarks: Remark[] } = await r.json();
      const { sayRemarks } = await import('./board/remarks.js');
      return void console.log(sayRemarks(remarks, { all }));
    }

    case 'step': {
      const a = positional()[0];
      const url = await boardURL({ autostart: true });
      const state: { active?: number | null } = await (await fetch(url + '/state')).json();
      let step: number | null;
      if (a === 'off' || a === 'none') step = null;
      else if (a === 'next') step = state.active == null ? 0 : state.active + 1;
      else if (a === 'prev') step = Math.max(0, (state.active ?? 0) - 1);
      else if (a == null) step = 0;
      else step = Number(a) - 1;                   // humans count from 1
      return void (await send([{ op: 'focus', step }]));
    }

    /* clear is the one command that undoes work rather than adding to it. A
       board picked by the session pointer is not the same as one the person
       named, and the difference is invisible until the drawing is gone. So it
       says which board it resolved to, and refuses to wipe one nobody asked
       for by name unless --force says they meant it. */
    case 'clear': {
      const forced = !!flag('force');
      const named = !!(boardFlag && boardFlag !== true)
        || !!(process.env.SPIEGA_URL || process.env.HANDWAVE_URL);
      // Do not start a board just to clear it. If none is running there is
      // nothing to wipe, and creating one would be a surprising side effect.
      const url = await boardURL({ autostart: named });
      if (!url) die('spiega clear: no board is running');
      const who = await boardIdentity(url);
      if (!named && !forced) {
        console.error(`spiega clear: ${describeBoard(who)}`);
        die(`spiega clear: that board was not named explicitly, so nothing was cleared.\n`
          + `  Name it \u2014 spiega clear --board ${who.name} \u2014 or pass --force.\n`
          + `  Setting SPIEGA_URL to its url also counts as naming it.`);
      }
      const keepTitle = !!flag('keep-title');
      console.log(`clearing ${describeBoard(who)}${!named ? '  (--force)' : ''}`);
      await send([{ op: 'clear', keepTitle }]);
      /* The line above names the title on its way past, which on its own reads
         like a promise to keep it. Say which it was: this is the only command
         that takes something away, and the two outcomes looked identical. */
      if (who.title) console.log(`cleared "${who.name}" — title ${keepTitle ? 'kept' : 'dropped'}`);
      return;
    }

    case 'render': {
      const file = positional()[0];
      if (!file) die('spiega render: give me a spec file');
      const spec: BoardSpec = JSON.parse(fs.readFileSync(file, 'utf8'));
      const { emptyBoard, applyOps } = await import('./board/state.js');
      const { snapshotHTML } = await import('./board/snapshot.js');
      const { specToOps } = await import('./spec.js');
      const board = emptyBoard();
      applyOps(board, specToOps(spec));
      const html = snapshotHTML(board, { active: flag('step') ? Number(flag('step')) - 1 : null });
      const out = value(flag('o')) || value(flag('out')) || file.replace(/\.json$/, '') + '.html';
      fs.writeFileSync(out, html);
      console.log(out);
      return;
    }

    /* One static page, a panel per profile (#223). A name it does not know is
       refused outright: a panel quietly using the defaults would make the
       comparison show two identical boards. */
    case 'compare': {
      const file = positional()[0];
      if (!file) die('spiega compare: give me a spec file');
      const names = String(flag('profiles') || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!names.length) die('spiega compare: say which profiles with --profiles A,B (try spiega open --help for their names)');
      const size = flag('viewport') ? /^(\d+)x(\d+)$/i.exec(String(flag('viewport'))) : null;
      if (flag('viewport') && !size) die('spiega compare: --viewport is WxH, e.g. 1440x900');
      const spec: BoardSpec = JSON.parse(fs.readFileSync(file, 'utf8'));
      const { emptyBoard, applyOps } = await import('./board/state.js');
      const { compareHTML } = await import('./board/compare.js');
      const { specToOps } = await import('./spec.js');
      const board = emptyBoard();
      applyOps(board, specToOps(spec));
      let html: string;
      try {
        html = compareHTML(board, names, size ? { w: Number(size[1]), h: Number(size[2]) } : null);
      } catch (e) { return die(`spiega compare: ${(e as Error).message}`); }
      const out = value(flag('o')) || value(flag('out')) || file.replace(/\.json$/, '') + '-compare.html';
      fs.writeFileSync(out, html);
      console.log(path.resolve(out));
      return;
    }

    case 'snapshot': {
      const url = await boardURL();
      if (!url) die('spiega: no board is running');
      const html = await (await fetch(url + '/snapshot')).text();
      const out = value(flag('o')) || value(flag('out')) || 'board.html';
      fs.writeFileSync(out, html);
      console.log(path.resolve(out));
      return;
    }

    case 'url': {
      const url = await boardURL();
      if (!url) die('spiega: no board is running', 2);
      console.log(url);
      return;
    }

    case 'stop': {
      const { SESSION_FILE, SERVER_FILE, listBoards, unregisterBoard, boardName, readServer, DEFAULT_BOARD, alive: up } =
        await import('./board/server.js');
      const all = listBoards();
      const srv = readServer();
      /* One process holds every board, so stopping one is a request to drop it
         and stopping the server is a kill. Telling them apart by pid keeps a
         `--solo` board, and a board from before all this, working the old way:
         if nothing else is on that pid, the kill is the drop. */
      const shared = (b: { pid?: number } | undefined): boolean => !!srv && b?.pid === srv.pid;
      const killServer = !!(flag('all') || flag('server'));
      const names = flag('server') ? [] : flag('all') ? Object.keys(all) : [boardName()];

      /* A close and a signal both take a moment to land. Give a board that
         still answers a short grace period before declaring it stopped, so a
         tidy shutdown is not mistaken for a failure and kept in the registry. */
      const gone = async (url: string): Promise<boolean> => {
        for (let i = 0; i < 8; i++) {
          if (!(await up(url))) return true;
          await new Promise(r => setTimeout(r, 50));
        }
        return false;
      };

      const stopped = new Set<string>();      // urls we actually took down
      let n = 0;
      for (const name of names) {
        const b = all[name];
        if (!b) continue;
        // Say which board before touching it: a stop is not undoable either.
        const who = { ...(await boardIdentity(b.url)), name };
        console.log(`stopping ${describeBoard(who)}`);

        // --all is about to end the process anyway; no point asking it politely
        if (shared(b) && !killServer) {
          try { await fetch(b.url + '/close', { method: 'POST' }); } catch { /* gone */ }
        } else if (!shared(b) && b.pid) {
          try { process.kill(b.pid); } catch { /* already gone */ }
        }

        /* A failed close, or a signal a solo server ignored, must not leave a
           board running with no registry entry: then nothing in the CLI can
           name it again. Keep the entry and say it did not stop. */
        if (!killServer && !(await gone(b.url))) {
          console.error(`spiega: "${name}" is still running at ${b.url}; keeping it in the board list`);
          continue;
        }

        unregisterBoard(name);
        stopped.add(b.url);
        console.log(`stopped ${name === DEFAULT_BOARD ? 'the board' : `"${name}"`}`);
        n++;
      }

      if (killServer && srv) {
        try { process.kill(srv.pid); } catch { /* already gone */ }
        try { fs.unlinkSync(SERVER_FILE); } catch { /* none */ }
        console.log('stopped the server');
        n++;
      }

      // a board from before the registry existed
      if (!n && !killServer) {
        try {
          const sess: { url: string, pid: number } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
          const who = await boardIdentity(sess.url);
          console.log(`stopping "default"${who.title ? ` \u2014 "${who.title}"` : ''}  ${sess.url}`);
          process.kill(sess.pid);
          stopped.add(sess.url);
          n++;
          console.log('stopped');
        } catch { die('spiega: nothing to stop'); }
      }
      if (!n) die('spiega: nothing to stop');

      /* session.json is the old single pointer. Deleting it while it still
         names a board that is answering is how a stop used to strand the
         other one: the board kept drawing, and the CLI had no name for it.
         Only remove the pointer when the board it names is gone. */
      try {
        const sess: { url?: string } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
        const stillThere = sess.url && !stopped.has(sess.url)
          && (killServer ? !(await gone(sess.url)) : await up(sess.url));
        if (!stillThere) {
          try { fs.unlinkSync(SESSION_FILE); } catch { /* none */ }
        }
      } catch { /* no pointer, or already gone */ }
      return;
    }

    /* Bring this session's board to the front. With eight tasks in flight the
       window you want is behind seven others, and hunting for it is exactly
       the friction the board was meant to remove. */
    case 'focus': {
      /* "I have lost my board" has three shapes and one intent, so this
         handles all three: the window is buried (raise it), the window was
         closed but the board is still serving (make a window — the drawing is
         untouched, a board is a server), or there is no board yet (start one).
         Being told `spiega open` by a command you ran to see your board is
         a refusal dressed as help. */
      const { boardName } = await import('./board/server.js');
      const { focusBoard, openBoard } = await import('./board/open.js');
      const name = boardName();

      let url = await boardURL({ autostart: false });
      const started = !url;
      if (!url) url = await boardURL({ autostart: true });

      if (!started) {
        const r = await focusBoard(name, url);
        if (r.ok) return void console.log(`${name}  ${url}  (${r.how})`);
      }
      // no window to raise: give it one
      const o = await openBoard(url, { app: !flag('tab'), size: value(flag('size')), browser: value(flag('browser')) });
      // The launcher focus and open share (window.ts) is the same one serve
      // and open go through, so a browser gone between the check and the
      // launch (#186) is reported here too, rather than left to crash this.
      if (!o.ok) die(`spiega focus: ${o.how}`);
      return void console.log(`${name}  ${url}  (new ${o.how})`);
    }

    /* Which boards exist, and who is watching them. */
    case 'boards': {
      const { listBoards, savedBoards, boardName, readServer, DEFAULT_BOARD, SESSION_FILE, alive: up } =
        await import('./board/server.js');
      const { c, sym, pad, shortPath, heading } = await import('./term.js');
      const g = sym();
      /* A row of the registry, or the one board from before it, which has a url
         and nothing else. */
      const all: Record<string, Partial<Registered> & { url: string, legacy?: boolean }> = listBoards();
      /* A board started before the registry existed is in session.json and
         nowhere else. Saying "no boards running" while one is plainly open on
         screen is worse than saying nothing. */
      if (!all[DEFAULT_BOARD]) {
        try {
          const sess: { url?: string } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
          if (sess.url && await up(sess.url)) all[DEFAULT_BOARD] = { url: sess.url, legacy: true };
        } catch { /* none */ }
      }
      const names = Object.keys(all);
      /* The boards that are only on disk. A restart prunes the registry down
         to whatever the new server holds, so without these the answer to
         "which boards do I have" is "the one that survived", and twelve
         drawings that are sitting in ~/.spiega/boards go unmentioned. */
      const closed = savedBoards().filter(s => !(s.name in all));
      if (!names.length && !closed.length) {
        return void console.log(`\n  ${c.dim('No boards running.')} ${c.dim(`${g.arrow} spiega open`)}\n`);
      }

      const here = boardName();
      const srv = readServer();
      // a name is a task name, so it can be long
      const w = Math.max(0, ...names.map(n => n.length), ...closed.map(s => s.name.length)) + 2;
      console.log(heading('spiega boards'));
      for (const name of names) {
        const { url } = all[name];
        let note = c.accent('not answering'), size = '';
        try {
          const st: Board = await (await fetch(url + '/state', { signal: AbortSignal.timeout(900) })).json();
          size = `${st.nodes.length} ${g.dot} ${st.edges.length}`;
          note = st.title ? c.plain(st.title) : c.dim('untitled');
        } catch { /* left as not answering */ }
        const mine = name === here;
        /* The port, not the path: with one server the url is the same for
           every row apart from the name that is already in the first column.
           A board on its own port is the only one worth pointing out. */
        const where = (url.match(/:(\d+)/) || [, '?'])[1];
        const tail = all[name].legacy
          ? c.dim('  (started before boards had names)')
          : c.dim(`  ${shortPath(all[name].cwd || '', 34)}`);
        console.log(`  ${mine ? c.accent(g.arrow) : ' '} ${c.bold(pad(name, w))}` +
          `${c.dim(pad(':' + where, 8))}${pad(c.dim(size), 10)}${note}${tail}`);
      }
      /* Saved and not open, under the live ones and visibly quieter: the
         drawing is on disk and opening it is all it takes. Dimmed rather than
         left out, because the state they are in is "nobody is holding this
         right now", not "this is gone". */
      if (closed.length) {
        /* When it was last drawn on, which is the only thing that tells two
           old boards apart once the names have stopped meaning anything. */
        const ago = (at: number): string => {
          const m = Math.round((Date.now() - at) / 60000);
          if (m < 1) return 'just now';
          if (m < 60) return `${m}m ago`;
          if (m < 60 * 36) return `${Math.round(m / 60)}h ago`;
          return `${Math.round(m / 1440)}d ago`;
        };
        if (names.length) console.log('');
        console.log(`  ${c.dim('saved, not open')}`);
        for (const s of closed) console.log(`    ${c.dim(pad(s.name, w))}${c.dim(ago(s.written))}`);
      }
      const own = names.filter(n => !all[n].legacy && srv && all[n].pid !== srv.pid).length;
      console.log(`\n  ${c.accent(g.arrow)} ${c.dim("this shell's board")}   ` +
        `${c.dim(`boxes ${g.dot} lines   \u2014 switch with --board NAME`)}`);
      if (closed.length) {
        console.log(`  ${c.dim(`A saved board comes back as it was   ${g.arrow} spiega open --board NAME`)}`);
      }
      if (srv) {
        console.log(`  ${c.dim(`One server on :${(srv.url.match(/:(\d+)/) || [, '?'])[1]} holds ` +
          `${names.length - own} of them${own ? `; ${own} on ${own === 1 ? 'its' : 'their'} own` : ''}.`)}`);
      }
      console.log('');
      return;
    }

    /* `spiega --version` is the first thing anybody types to find out whether
       the thing on their PATH is the one they think it is, and until now it
       was "no such command". Which copy is answering matters here more than
       the number does: this tool is installed from npm by its users and run
       from a checkout by the person developing it, and the two look identical
       from the outside. So the path and its provenance go on the second line.
       The number is alone on the first, where `spiega --version | head -1`
       and the eye both expect it. */
    case 'version': case '--version': case '-v': {
      const pkg: { version: string } = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
      console.log(`spiega ${pkg.version}`);

      // The same check doctor uses, not a second guess at it: `git -C` walks
      // up, so a plain `rev-parse` inside an npm prefix under nvm answers
      // about nvm's own clone. That bug shipped once already.
      const { isCheckout } = await import('./checkout.js');
      const root = path.resolve(HERE, '..');
      let where = 'installed from npm';
      if (isCheckout()) {
        const cp = await import('node:child_process');
        let head = '';
        try {
          head = cp.execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch { /* a checkout with no commits yet still is one */ }
        where = head ? `a checkout at ${head}` : 'a checkout';
      }
      console.log(`${root} — ${where}`);
      console.log(`node ${process.version}`);
      return;
    }

    case 'help': case '--help': case '-h': case undefined:
      if (cmd === 'help' && positional().length) {
        const name = positional()[0];
        if (!Object.hasOwn(COMMAND_HELP, name)) die(`spiega help: no such command "${name}"`);
        return void console.log(commandHelp(name));
      }
      return void console.log(HELP);

    default:
      die(`spiega: no such command "${cmd}"\n\n${HELP}`);
  }
};

main().catch((e: Error) => die('spiega: ' + (e.stack || e.message)));
