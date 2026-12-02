/* ============================================================
   Server-side code reference capture & syntax highlighting (#233).

   When an agent attaches `ref: { file, lines: [start, end] }` to a node, note,
   or edge, the server reads those lines (plus a few lines of context) from the
   local working tree at draw time, tokenizes them once on Node, and attaches
   the result as `ref._snippet`.

   Why capture locally and highlight on Node:
   - Private repositories work with zero tokens or hosted proxies, including
     uncommitted working-tree edits.
   - Standalone HTML exports stay self-contained offline with zero syntax
     highlighting JS in the browser bundle.
   - No runtime dependency is added; the tokenizer is small, synchronous, and
     emits plain `{ t, c? }` runs that React renders without raw HTML.
   ============================================================ */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Board, Chapter, CodeRef, CodeSnippet, Edge, LogEntry, Node } from './state.js';

export type TokenRun = { t: string, c?: string };

const CONTEXT_LINES = 5;
const MAX_CAPTURE_LINES = 60;
const MAX_FILE_BYTES = 512 * 1024;

const EXT_LANG: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.scala': 'scala', '.sc': 'scala', '.sbt': 'scala',
  '.java': 'java',
  '.kt': 'kotlin', '.kts': 'kotlin',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.sql': 'sql',
  '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell',
  '.json': 'json',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.css': 'css',
  '.html': 'html', '.htm': 'html', '.xml': 'html', '.svg': 'html',
};

export function detectLang(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return EXT_LANG[ext] ?? 'plain';
}

const KEYWORDS: Record<string, Set<string>> = {
  typescript: new Set([
    'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
    'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
    'let', 'new', 'null', 'of', 'private', 'protected', 'public', 'readonly', 'return',
    'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof',
    'undefined', 'var', 'void', 'while', 'yield',
  ]),
  javascript: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally',
    'for', 'from', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new',
    'null', 'of', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true',
    'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
  ]),
  scala: new Set([
    'abstract', 'case', 'catch', 'class', 'def', 'do', 'else', 'enum', 'export',
    'extends', 'false', 'final', 'finally', 'for', 'given', 'if', 'implicit',
    'import', 'lazy', 'match', 'new', 'null', 'object', 'opaque', 'open', 'override',
    'package', 'private', 'protected', 'return', 'sealed', 'super', 'then', 'this',
    'throw', 'trait', 'true', 'try', 'type', 'using', 'val', 'var', 'while', 'with', 'yield',
  ]),
  java: new Set([
    'abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'continue',
    'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally',
    'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long',
    'new', 'null', 'package', 'private', 'protected', 'public', 'record', 'return', 'sealed',
    'short', 'static', 'super', 'switch', 'this', 'throw', 'throws', 'true', 'try', 'var',
    'void', 'while',
  ]),
  kotlin: new Set([
    'as', 'break', 'by', 'catch', 'class', 'companion', 'const', 'continue', 'data', 'do',
    'else', 'enum', 'false', 'final', 'finally', 'for', 'fun', 'if', 'import', 'in', 'init',
    'interface', 'internal', 'is', 'lateinit', 'null', 'object', 'open', 'override', 'package',
    'private', 'protected', 'public', 'return', 'sealed', 'super', 'suspend', 'this', 'throw',
    'true', 'try', 'typealias', 'val', 'var', 'when', 'while',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield',
  ]),
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'else', 'enum', 'extern',
    'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut',
    'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true',
    'type', 'unsafe', 'use', 'where', 'while',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'false', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'nil', 'package',
    'range', 'return', 'select', 'struct', 'switch', 'true', 'type', 'var',
  ]),
  sql: new Set([
    'add', 'all', 'alter', 'and', 'as', 'asc', 'between', 'by', 'case', 'create', 'delete',
    'desc', 'distinct', 'drop', 'else', 'end', 'exists', 'false', 'from', 'group', 'having',
    'in', 'index', 'inner', 'insert', 'into', 'is', 'join', 'left', 'like', 'limit', 'not',
    'null', 'offset', 'on', 'or', 'order', 'outer', 'primary', 'right', 'select', 'set',
    'table', 'then', 'true', 'union', 'update', 'values', 'when', 'where', 'with',
  ]),
  shell: new Set([
    'case', 'do', 'done', 'elif', 'else', 'esac', 'export', 'fi', 'for', 'function',
    'if', 'in', 'local', 'readonly', 'return', 'set', 'then', 'unset', 'until', 'while',
  ]),
};

const HASH_COMMENTS = new Set(['python', 'shell', 'yaml']);
const DASH_COMMENTS = new Set(['sql']);
const SLASH_COMMENTS = new Set(['typescript', 'javascript', 'scala', 'java', 'kotlin', 'rust', 'go', 'css']);
const BLOCK_COMMENTS = new Set(['typescript', 'javascript', 'scala', 'java', 'kotlin', 'rust', 'go', 'sql', 'css']);

function pushRun(runs: TokenRun[], text: string, cls?: string): void {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && last.c === cls) last.t += text;
  else runs.push(cls ? { t: text, c: cls } : { t: text });
}

function scanString(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === '\\') { i += 2; continue; }
    if (line[i] === quote) return i + 1;
    i++;
  }
  return line.length;
}

export function tokenizeCode(lines: readonly string[], lang: string): TokenRun[][] {
  if (lang === 'plain') {
    return lines.map(line => (line ? [{ t: line }] : []));
  }
  if (lang === 'json') {
    return lines.map(tokenizeJsonLine);
  }
  if (lang === 'yaml') {
    return lines.map(tokenizeYamlLine);
  }
  if (lang === 'html') {
    return lines.map(tokenizeHtmlLine);
  }

  const kws = KEYWORDS[lang] ?? null;
  const isSql = lang === 'sql';
  const hasSlash = SLASH_COMMENTS.has(lang);
  const hasHash = HASH_COMMENTS.has(lang);
  const hasDash = DASH_COMMENTS.has(lang);
  const hasBlock = BLOCK_COMMENTS.has(lang);

  let inBlock = false;
  return lines.map(line => {
    const runs: TokenRun[] = [];
    let i = 0;
    const n = line.length;

    while (i < n) {
      if (inBlock) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          pushRun(runs, line.slice(i), 'cmt');
          break;
        }
        pushRun(runs, line.slice(i, end + 2), 'cmt');
        i = end + 2;
        inBlock = false;
        continue;
      }

      const ch = line[i];
      const next = line[i + 1];

      if (hasBlock && ch === '/' && next === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end === -1) {
          pushRun(runs, line.slice(i), 'cmt');
          inBlock = true;
          break;
        }
        pushRun(runs, line.slice(i, end + 2), 'cmt');
        i = end + 2;
        continue;
      }

      if ((hasSlash && ch === '/' && next === '/') ||
          (hasHash && ch === '#') ||
          (hasDash && ch === '-' && next === '-')) {
        pushRun(runs, line.slice(i), 'cmt');
        break;
      }

      if (ch === '"' || ch === '\'' || (ch === '`' && (lang === 'typescript' || lang === 'javascript' || lang === 'go' || lang === 'shell'))) {
        const end = scanString(line, i, ch);
        pushRun(runs, line.slice(i, end), 'str');
        i = end;
        continue;
      }

      if ((ch >= '0' && ch <= '9') && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
        let j = i + 1;
        while (j < n && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++;
        pushRun(runs, line.slice(i, j), 'num');
        i = j;
        continue;
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(line[j])) j++;
        const word = line.slice(i, j);
        const lookup = isSql ? word.toLowerCase() : word;
        if (kws?.has(lookup)) {
          pushRun(runs, word, 'kw');
        } else if (word.length > 1 && word[0] >= 'A' && word[0] <= 'Z' && /[a-z]/.test(word)) {
          pushRun(runs, word, 'typ');
        } else if (line[j] === '(') {
          pushRun(runs, word, 'fn');
        } else {
          pushRun(runs, word);
        }
        i = j;
        continue;
      }

      pushRun(runs, ch);
      i++;
    }
    return runs;
  });
}

function tokenizeJsonLine(line: string): TokenRun[] {
  const runs: TokenRun[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (ch === '"') {
      const end = scanString(line, i, '"');
      let k = end;
      while (k < n && line[k] === ' ') k++;
      pushRun(runs, line.slice(i, end), line[k] === ':' ? 'kw' : 'str');
      i = end;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '-' && i + 1 < n && line[i + 1] >= '0' && line[i + 1] <= '9')) {
      let j = i + 1;
      while (j < n && /[0-9.eE+-]/.test(line[j])) j++;
      pushRun(runs, line.slice(i, j), 'num');
      i = j;
      continue;
    }
    if (/[a-z]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[a-z]/.test(line[j])) j++;
      const word = line.slice(i, j);
      pushRun(runs, word, word === 'true' || word === 'false' || word === 'null' ? 'kw' : undefined);
      i = j;
      continue;
    }
    pushRun(runs, ch);
    i++;
  }
  return runs;
}

function tokenizeYamlLine(line: string): TokenRun[] {
  const runs: TokenRun[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    pushRun(runs, line, 'cmt');
    return runs;
  }
  const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(:)(.*)$/.exec(line);
  if (keyMatch) {
    pushRun(runs, keyMatch[1]);
    pushRun(runs, keyMatch[2], 'kw');
    pushRun(runs, keyMatch[3]);
    const rest = keyMatch[4];
    const hash = rest.indexOf(' #');
    const val = hash >= 0 ? rest.slice(0, hash) : rest;
    const cmt = hash >= 0 ? rest.slice(hash) : '';
    const vTrim = val.trim();
    if (/^(?:true|false|null|~)$/.test(vTrim)) pushRun(runs, val, 'kw');
    else if (/^-?\d+(?:\.\d+)?$/.test(vTrim)) pushRun(runs, val, 'num');
    else if (vTrim.startsWith('"') || vTrim.startsWith('\'')) pushRun(runs, val, 'str');
    else pushRun(runs, val);
    if (cmt) pushRun(runs, cmt, 'cmt');
    return runs;
  }
  pushRun(runs, line);
  return runs;
}

function tokenizeHtmlLine(line: string): TokenRun[] {
  const runs: TokenRun[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      const stop = end === -1 ? n : end + 3;
      pushRun(runs, line.slice(i, stop), 'cmt');
      i = stop;
      continue;
    }
    if (line[i] === '<') {
      const m = /^<\/?[A-Za-z][A-Za-z0-9:-]*/.exec(line.slice(i));
      if (m) {
        pushRun(runs, m[0], 'kw');
        i += m[0].length;
        continue;
      }
    }
    if (line[i] === '"' || line[i] === '\'') {
      const end = scanString(line, i, line[i]);
      pushRun(runs, line.slice(i, end), 'str');
      i = end;
      continue;
    }
    pushRun(runs, line[i]);
    i++;
  }
  return runs;
}

/* ---------- Git provenance (cached per workspace) ---------- */

type GitInfo = {
  root: string | null,
  sha: string | null,
  githubBase: string | null,
};

const gitCache = new Map<string, GitInfo>();

export function parseGitHubRemote(remote: string): string | null {
  const trimmed = remote.trim();
  const ssh = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/.exec(trimmed);
  if (ssh) return `https://github.com/${ssh[1]}/${ssh[2]}`;
  const https = /^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(trimmed);
  if (https) return `https://github.com/${https[1]}/${https[2]}`;
  return null;
}

function readGitInfo(cwd: string): GitInfo {
  const cached = gitCache.get(cwd);
  if (cached) return cached;
  const run = (args: string[]): string | null => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }).trim() || null;
    } catch { return null; }
  };
  const root = run(['rev-parse', '--show-toplevel']);
  const sha = root ? run(['rev-parse', 'HEAD']) : null;
  const remote = root ? run(['remote', 'get-url', 'origin']) : null;
  const info: GitInfo = { root, sha, githubBase: remote ? parseGitHubRemote(remote) : null };
  gitCache.set(cwd, info);
  return info;
}

function githubUrlFor(absFile: string, git: GitInfo, start: number, end: number): string | undefined {
  if (!git.root || !git.sha || !git.githubBase) return undefined;
  let realFile = absFile;
  try { realFile = fs.realpathSync(absFile); } catch { /* keep absFile */ }
  const rel = path.relative(git.root, realFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  const posixRel = rel.split(path.sep).map(encodeURIComponent).join('/');
  const anchor = end > start ? `L${start}-L${end}` : `L${start}`;
  return `${git.githubBase}/blob/${git.sha}/${posixRel}#${anchor}`;
}

/* ---------- Local capture ---------- */

function realOrResolve(p: string): string {
  const resolved = path.resolve(p);
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(realOrResolve(root), realOrResolve(candidate));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  // Never read inside a repository's .git metadata directory.
  const first = rel.split(path.sep)[0];
  return first !== '.git';
}

function resolveSafeFile(
  file: string,
  baseDir: string,
  baseGit: GitInfo,
): { abs: string, git: GitInfo } | null {
  if (!file || file.includes('\0')) return null;
  const base = path.resolve(baseDir);
  if (!path.isAbsolute(file)) {
    const candidate = path.resolve(base, file);
    const allowedRoots = [base, ...(baseGit.root ? [baseGit.root] : [])];
    return allowedRoots.some(root => isInsideRoot(root, candidate))
      ? { abs: candidate, git: baseGit }
      : null;
  }
  const candidate = path.resolve(file);
  const allowedRoots = [base, ...(baseGit.root ? [baseGit.root] : [])];
  if (allowedRoots.some(root => isInsideRoot(root, candidate))) {
    return { abs: candidate, git: baseGit };
  }
  /* An agent in a polyrepo session — or talking to a shared board daemon whose
     own cwd is another repo — often passes an absolute path into a sibling git
     checkout. Allow absolute paths that live inside a local git repository
     (still refusing system files like /etc/passwd or ~/.ssh/*). */
  const fileGit = readGitInfo(path.dirname(candidate));
  if (fileGit.root && isInsideRoot(fileGit.root, candidate)) {
    return { abs: candidate, git: fileGit };
  }
  return null;
}

export function captureCodeRef(ref: CodeRef, cwd: string | null): CodeRef {
  if (ref._snippet || !ref.file) return ref;
  const baseDir = cwd || process.cwd();
  const baseGit = readGitInfo(baseDir);
  const resolved = resolveSafeFile(ref.file, baseDir, baseGit);
  if (!resolved) return ref;
  const { abs, git } = resolved;

  let text: string;
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return ref;
    const buf = fs.readFileSync(abs);
    // Skip binary files (NUL byte in first 4 KB).
    const probe = buf.subarray(0, Math.min(buf.length, 4096));
    if (probe.includes(0)) return ref;
    text = buf.toString('utf8');
  } catch {
    return ref;
  }

  const allLines = text.replace(/\r\n/g, '\n').split('\n');
  // Drop trailing empty line caused by final newline when counting lines.
  if (allLines.length > 1 && allLines[allLines.length - 1] === '') allLines.pop();
  const total = allLines.length;
  if (!total) return ref;

  const rawStart = ref.lines ? ref.lines[0] : (ref.line ?? 1);
  const rawEnd = ref.lines ? ref.lines[1] : (ref.line ?? Math.min(total, rawStart + 15));
  const start = Math.max(1, Math.min(total, Math.floor(Math.min(rawStart, rawEnd))));
  const end = Math.max(start, Math.min(total, Math.floor(Math.max(rawStart, rawEnd))));

  const fromLine = Math.max(1, start - CONTEXT_LINES);
  const toLine = Math.min(total, Math.min(end + CONTEXT_LINES, fromLine + MAX_CAPTURE_LINES - 1));
  const slice = allLines.slice(fromLine - 1, toLine);
  const lang = detectLang(ref.file);
  const tokenized = tokenizeCode(slice, lang);
  const url = githubUrlFor(abs, git, start, end);

  /* Store a repo-relative display path when an absolute path was passed so the
     popover header shows the file instead of truncating /Users/<name>/... and
     exports do not leak local home paths. */
  let displayFile = ref.file;
  if (path.isAbsolute(ref.file) && git.root) {
    let realAbs = abs;
    try { realAbs = fs.realpathSync(abs); } catch { /* keep abs */ }
    const rel = path.relative(git.root, realAbs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      displayFile = rel.split(path.sep).join('/');
    }
  }

  const snippet: CodeSnippet = {
    lang,
    start,
    end,
    lines: tokenized.map((runs, idx) => ({ n: fromLine + idx, runs })),
    ...(url ? { url } : {}),
  };

  return { ...ref, file: displayFile, _snippet: snippet };
}

/* ---------- Op batch enrichment (zero overhead when no ref is present) ---------- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function needsCapture(v: unknown): boolean {
  if (!isRecord(v)) return false;
  if (v.op === 'amend' && v.ops != null) {
    const inner = Array.isArray(v.ops) ? v.ops : [v.ops];
    return inner.some(needsCapture);
  }
  const ref = v.ref;
  return isRecord(ref) && typeof ref.file === 'string' && ref._snippet === undefined;
}

function enrichOp(op: unknown, cwd: string | null): unknown {
  if (!isRecord(op)) return op;
  if (op.op === 'amend' && op.ops != null) {
    const inner = Array.isArray(op.ops) ? op.ops : [op.ops];
    if (!inner.some(needsCapture)) return op;
    return { ...op, ops: Array.isArray(op.ops) ? inner.map(o => enrichOp(o, cwd)) : enrichOp(op.ops, cwd) };
  }
  if (!needsCapture(op)) return op;
  const captured = captureCodeRef(op.ref as CodeRef, cwd);
  return captured === op.ref ? op : { ...op, ref: captured };
}

export function enrichBodyRefs(body: unknown, cwd: string | null): unknown {
  if (Array.isArray(body)) {
    return body.some(needsCapture) ? body.map(o => enrichOp(o, cwd)) : body;
  }
  if (!isRecord(body)) return body;
  if (body.ops !== undefined) {
    const list = Array.isArray(body.ops) ? body.ops : [body.ops];
    if (!list.some(needsCapture)) return body;
    return {
      ...body,
      ops: Array.isArray(body.ops) ? list.map(o => enrichOp(o, cwd)) : enrichOp(body.ops, cwd),
    };
  }
  return needsCapture(body) ? enrichOp(body, cwd) : body;
}

/* ---------- Export privacy: strip _snippet from every ref ---------- */

function stripRef(ref: CodeRef | undefined): CodeRef | undefined {
  if (!ref || ref._snippet === undefined) return ref;
  const { _snippet: _, ...rest } = ref;
  return rest;
}

function stripNode(n: Node): Node {
  return n.ref?._snippet !== undefined ? { ...n, ref: stripRef(n.ref) } : n;
}

function stripEdge(e: Edge): Edge {
  return e.ref?._snippet !== undefined ? { ...e, ref: stripRef(e.ref) } : e;
}

function stripLogEntry(entry: LogEntry): LogEntry {
  const ref = entry.ref;
  if (isRecord(ref) && ref._snippet !== undefined) {
    const { _snippet: _, ...rest } = ref;
    return { ...entry, ref: rest };
  }
  if (entry.op === 'amend' && entry.ops != null) {
    const list = Array.isArray(entry.ops) ? entry.ops : [entry.ops];
    const next = list.map(item => (isRecord(item) && isRecord(item.ref) && item.ref._snippet !== undefined
      ? { ...item, ref: (({ _snippet: _, ...rest }) => rest)(item.ref) }
      : item));
    return { ...entry, ops: Array.isArray(entry.ops) ? next : next[0] };
  }
  return entry;
}

function stripChapter(ch: Chapter): Chapter {
  return {
    ...ch,
    nodes: ch.nodes.map(stripNode),
    edges: ch.edges.map(stripEdge),
  };
}

export function stripBoardSnippets(board: Board): Board {
  return {
    ...board,
    nodes: board.nodes.map(stripNode),
    edges: board.edges.map(stripEdge),
    chapters: board.chapters.map(stripChapter),
    log: board.log.map(stripLogEntry),
  };
}
