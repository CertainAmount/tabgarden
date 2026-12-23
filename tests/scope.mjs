#!/usr/bin/env node
// Which e2e sections a change needs, worked out from the changed files (never from someone's judgement).
// Output: an E2E_SCOPE value for tests/e2e.cjs: full | pages | tools:<id>,<id>, either of the last two optionally
// followed by ;sections:<name>,<name> (sections run by name besides; see SECTIONS in e2e.cjs)
// (A builder's part run, E2E_SCOPE=only:<section>,…[;tools:<id>,…], is read by parsePartScope below; this script never
// prints it and `record` refuses it.)
//
//   node tests/scope.mjs [--base <ref>] [--head <ref>] [--json]
//       base defaults to the merge base with master; without --head the working tree (with untracked files) is compared
//   node tests/scope.mjs decide --deploy-txt <file> --head <sha> --state <file> [--force full]
//       for deploy.sh stage c: base = the commit of DEPLOY.txt's last successful deploy line, or of a deploy that stopped
//       at stage f or g after its commit (e2e exit 0) was live (lastDeployCommit); prints "<scope>\t<why>",
//       <why> ending in "영향받음: [tools] / 건너뜀: [tools] / 이유: <file> -> <result>; …"
//       when the versions of Node, playwright-core or the Chromium build differ from the last record: full
//   The full run apart from deploys (once a day, or when called): bets/webtools/e2e-full.sh (a clean copy of HEAD, a
//   release build first, then E2E_SCOPE=full E2E_JOBS=4 node tests/e2e.cjs, then record with its log)
//   node tests/scope.mjs record --state <file> --scope <scope> --commit <sha> [--log <e2e log>]
//       after a passed e2e: notes a full run (only with --log of a passed full run), or counts one more scoped run;
//       the commit must be this clean checkout's HEAD; the test tools' versions are kept
//   node tests/scope.mjs age --state <file>
//       "full-run: <n>h old" or "full-run: never", and a tab + "stale" when over FULL_HOURS (for deploy.sh's record)
//
// Rules (unknown -> full):
//   site files every page or tool depends on (build.mjs, src/common.js, src/nav.js, src/style.css, package*.json, vendor/,
//   the test harness, tools.mjs UI strings or anything outside the parts named below, anything not listed below) -> full
//   src/tools/<id>.js, content/en/<id>.md, a tool's entry in tools.mjs                           -> that tool
//   research/<id>/ of a tool: a file the build publishes (build.mjs RESEARCH_EXT, top level of the folder, at most
//     RESEARCH_MAX bytes) -> that tool; any other file there (samples, pictures) -> that tool when a test names
//     research/<id>, else nothing
//   research/<id>/ of a guide (content/en/guides/<id>.md, no tool <id>; 2026-12-19): a published file -> pages; any
//     other -> the scope of the tests that name research/<id> (the folder's own scripts are not readers), else nothing
//   tools.mjs, compared part by part (not by diff lines; 2026-12-01):
//     a tool's line in RESULTS             -> that tool
//     a new tool's line in FILE_TYPES      -> that tool + the old tools whose script or entry writes one of its types
//                                             (a file of that type is named so on every page now); an extension already
//                                             named (src/common.js or another line), a changed or removed line, a line
//                                             of an old tool -> full
//     a new entry in TOOLS (a new tool)    -> that tool + NEW_TOOL_SECTIONS (lists and tables over every tool: the
//                                             32nd deploy's FORMAT_LABEL miss)
//     only `coming:` of GROUPS lines       -> COMING_SECTIONS (home, the tool list above every footer, layout)
//     only whole-line comments             -> pages
//     a removed tool, reordered tools, any other change (UI strings, GROUPS ids or near, MEASURED, LANGS) -> full
//   a shared script (src/…): the tools whose tools.mjs `uses` name it, or whose scripts reach it by name -> those tools;
//     reached from src/common.js or src/nav.js, or from no tool                                  -> full
//   lines inside one e2e section function (or its SECTIONS line) of tools/e2e.cjs naming only tools -> those tools
//     (the innermost function holding the line; a function ends at the } matching its body's {, bracketsOf: a body whose
//     end is not sure, or a line after the section table, the run loop, catch, finally -> full; 2026-12-20)
//   e2e.cjs, read by name (2026-12-20, readersOf: every statement outside the functions, helper and test file that reads
//     the name, followed to a fixed point; build.mjs or src/ naming one, or an '@smoke' / '@all' section reading one
//     with no tool of the change -> full):
//     - an existing tool's TOOL_TESTS line edited, data only, same id, line for line -> that tool, plus the tool
//       sections that read the table (by name, through helpers and the values built from it)
//     - one top-level line const NAME = <data>; edited, NAME written nowhere else -> the sections that read NAME
//     (a new tool's inserted lines are read first by the rule for new tools below)
//   a test helper or test data folder used only inside such sections                             -> those tools
//   test data outside the build (improve/data/…, fixtures/…, a test folder): the sections that read it, found by its
//     folder path in the tests (deepest folder first; a parent folder only where a test names that whole folder; a
//     folder name with a dot right after it is another name, improve/data/indexnow/ is not ./indexnow.json),
//     through the test helpers that read it (a helper's own scope); read by no test -> nothing; read by e2e.cjs outside
//     a section, by build.mjs or src/ -> full. A helper in tests/hostile-seeds/ is followed by who runs it, not by the
//     folder's name (2026-12-10, seedReaders): tests/hostile.mjs runs every seed ('@pages': pages), plus the scope of
//     each file outside the folder that names a seed reaching it; a TOOL_TESTS hostile declaration is not such a file
//     (so improve/data/deploy-pages/last.json, which every deploy rewrites and scripts/page-dates.mjs dates pages by, is
//     nothing here: its path comes from deploy.sh in LAST_DEPLOY_PAGES, and section site, in every scope, checks the dates)
//   other content/ and research/ -> pages; notes and records of bets/webtools/ (top-level .md, DEPLOY.txt, improve/ outside
//   improve/data) and files outside bets/webtools/ -> nothing; engines/<name>/ -> the tools whose `uses` name src/<name>/
//   (their copy tests), none -> full
//   the scripts at the top of bets/webtools/ (*.py, *.sh, *.mjs, *.cjs) and the record folders beside the site
//   (discovery/, demand/, process/, research-growth/), 2026-12-10: by who reads them, found by name (outsideScope) — a
//   deploy script (deploy.sh, publish-engine.sh, e2e-full.sh, after-deploy.sh) or a test file one of them runs, build.mjs or
//   src/ -> full; e2e sections (directly or through their helpers) -> those sections; read by none -> nothing. A deploy
//   script itself -> full. Also full when the site's scripts/, its top-level scripts, wrangler.jsonc or the scripts of
//   package.json name it. Any other path under bets/webtools/ -> full
//   A folder found by name (test data, these folders): its name right before a dot is another name (refScope folder:
//   indexnow/ is not indexnow.json). A comment is a // or # line, or the lines of a /* … */ block; a line starting with
//   * outside a block is code.
//   Not found by a name search: a read that puts the name together (a glob, readdir, adding strings) or goes through
//   two steps. Whoever adds such a read writes its path into these rules.
//   bets/webtools/tool-meta.json (per-tool records, read as JSON values, not lines; 2026-12-03): the sections whose code
//     names `tool-meta` (found like test data; outside a section, in build.mjs or src/ -> full) see every change; on top,
//     each new key that is a tool id -> that tool. So: new entries only -> those tools; an old entry's value changed, an
//     entry gone or entries moved -> those sections (none while no test reads the file); not JSON, not an object of
//     entries, or the file added or gone -> full
//   tests/e2e-jobs.cjs (2026-12-03): only new keys in its one-line WEIGHTS table (every old key kept with its value, in
//     its order; every other line the same to the byte), each the name of a section that tests/e2e.cjs has at head and
//     not at base -> the scope of those sections. Anything else there (an old weight changed, a key gone, keys moved, a
//     comment, another spacing, a key for an old or unknown section) -> as any test helper (full)
// A set of tools that covers every tool is full. Nothing at all is pages (the smallest run).
//
// Additions for a new tool leave the other tools alone (operator 2026-12-02: 「새도구가 늘어도 영향 없는 도구는 넘겨야지」).
// A "new tool" is an id in this tools.mjs that the base's tools.mjs does not have; an "added file" is one the base does
// not have. Read from the changed text, not from the file name:
//   a change that only inserts text (word by word, git diff --word-diff) where every inserted run names a new tool id
//   or an added file -> the new tools only. A key written again (anywhere at the top level of what was put in, not only the first)
//   overwrites an old entry: full. A new tool's per-tool data in e2e.cjs is one line of TOOL_TESTS (data only, its
//   notes / hostile / indep fields too; no call and no + in it: full). Applies to the files that would otherwise be full (build.mjs, src/common.js,
//   src/nav.js, tools.mjs outside the entries, e2e.cjs lines outside a tool section) and to e2e.cjs lines in '@smoke' /
//   '@all' sections (their per-tool lists).
//   src/style.css: only whole rules inserted (no line of an existing rule changed, @media / @supports / @container
//   around them allowed), and each selector holds a class or id that no existing page can carry: its prefix up to the
//   first '-' (or the whole name without one) is not written at the start of a word in any existing script, page text
//   or build file (src/**/*.js, build.mjs, tools.mjs, content/), outside the new tools' own files and the added files
//   (tokens inside :not(), :is(), :where() do not count). A selector without such a name -> the tools whose files
//   write its names (shared files: their tools; build.mjs, tools.mjs, src/common.js, src/nav.js -> full).
//   Anything else about these files -> as before (full).
//   src/style.css, any change (2026-12-07): the rules that came, went, changed or moved, each by its selectors (a rule
//   changes only the elements it matches): a selector with [data-tool=<id>] -> that tool, while build.mjs is the only
//   writer of data-tool (data-tool="${tool.id}", on a tool page); else by its names as above, but when a rule of base
//   changed, went or moved, a name that no file of the site writes -> full (a library's script may write it). An
//   at-rule other than @media / @supports / @container coming, going or changing -> full.
//   A path named on a whole TOOL_TESTS entry line of e2e.cjs ('<id>': { … },) -> that tool (2026-12-07): the table is
//   read at the top (samples, every run), by '@pages' sections and by per-tool loops that run only the scope's tools.
// Every scope runs the '@pages' sections (the site, the header menu, page checks, accessibility); '@smoke' and '@all'
// sections run their per-tool loops only for the tools of the scope (e2e.cjs runsTool). E2E_SCOPE=full runs all.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE = path.join(HERE, '..');
export const FULL_EVERY = 5;            // after this many scoped deploy runs the next one is full
export const FULL_HOURS = 24;           // or when the last full run is older than this
// sections named on top of a new tool's own: the checks that loop over every tool's entry or page (format names of
// accept lists, errors and lists), the home and tool lists, the sitemap and the manifest counts
export const NEW_TOOL_SECTIONS = ['errors-and-lists', 'research-guides', 'site', 'isolation-assets', 'source'];
// sections that read GROUPS coming names: the home sections and the list above every page's footer (research-guides),
// and the page layout checks the longer list can move (cls, wide-layout, a11y), plus the page scan (site)
export const COMING_SECTIONS = ['research-guides', 'cls', 'wide-layout', 'a11y', 'site'];

// core.quotepath=off: git otherwise prints non-ASCII paths quoted and escaped ("…\\355…"), and such a path would not
// match any rule below and fall through as a file outside the site
const git = (cwd, ...a) => execFileSync('git', ['-c', 'core.quotepath=off', ...a], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
// reading a file at a commit where it may not be (a file new since base, gone at head): the caller takes the failure as
// null, so git's "fatal: path … exists on disk, but not in …" is not printed into the deploy log (2026-12-10)
const gitQuiet = (cwd, ...a) => execFileSync('git', ['-c', 'core.quotepath=off', ...a], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

// ---------- reading e2e.cjs and tools.mjs ----------
// SECTIONS entries: { name: '…', tools: [ … ], run: … }, one per line between the SECTIONS-BEGIN and -END markers
export function sectionsOf(text) {
  const lines = text.split('\n'), out = [];
  const a = lines.findIndex((l) => l.includes('// SECTIONS-BEGIN')), b = lines.findIndex((l) => l.includes('// SECTIONS-END'));
  if (a < 0 || b < a) throw new Error('e2e.cjs: no SECTIONS-BEGIN / SECTIONS-END');
  for (let i = a + 1; i < b; i++) {
    const m = /^\s*\{ name: '([a-z0-9-]+)', tools: \[([^\]]*)\], run: (.+?) \},(\s*\/\/.*)?$/.exec(lines[i]);
    if (!m) throw new Error(`e2e.cjs:${i + 1}: SECTIONS line not in the form { name: '…', tools: [ … ], run: … },`);
    const tools = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    out.push({ name: m[1], tools, run: m[3], fn: /^[A-Za-z_$][\w$]*$/.test(m[3]) ? m[3] : null, line: i + 1 });
  }
  return out;
}
// The brackets of a script, matched (2026-12-20): one pass over the text that skips quoted strings, template literals (and
// counts the brackets of their ${…}), // and /* */ comments and regular expressions (a / where a value cannot end: after
// an operator, an opening bracket, a comma, a keyword such as return). Returns { close: Map(offset of an opening bracket
// -> offset of its closing one), ok } — ok is false when the brackets do not pair up, a string or comment is left open, or
// a closing bracket is not the kind that opened: then no range read from it is trusted.
const KEYWORD_BEFORE_VALUE = /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
export function bracketsOf(text) {
  const close = new Map(), stack = [], tpl = [], skips = [];   // tpl: for each open template, the stack depth where its ${
  // opened; skips: [from, to) of text that is not code (a template's text, a /* */ comment)
  let i = 0, last = '';                            // last: the last token of code (a word, or one character)
  const n = text.length, bad = { close, ok: false };
  const pair = { '(': ')', '[': ']', '{': '}' };
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) return bad; skips.push([i, e + 2]); i = e + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1; while (j < n && text[j] !== c) { if (text[j] === '\\') j++; else if (text[j] === '\n') return bad; j++; }
      if (j >= n) return bad; i = j + 1; last = 'x'; continue;
    }
    if (c === '`' || (c === '}' && tpl.length && tpl[tpl.length - 1] === stack.length)) {
      // a template literal from here (or its text again after a ${…}): to its end or to the next ${
      if (c === '}') { tpl.pop(); const o = stack.pop(); if (!o || o.ch !== '${') return bad; close.set(o.at, i); }
      let j = i + 1;
      for (; j < n; j++) {
        if (text[j] === '\\') { j++; continue; }
        if (text[j] === '`') break;
        if (text[j] === '$' && text[j + 1] === '{') break;
      }
      if (j >= n) return bad;
      skips.push([i + 1, j]);
      if (text[j] === '`') { i = j + 1; last = 'x'; continue; }
      stack.push({ ch: '${', at: j + 1 }); tpl.push(stack.length); i = j + 2; last = '('; continue;
    }
    if (c === '/') {
      const value = /^[)\]}x]$/.test(last);       // after a value: division; after a keyword or an operator: a regex
      if (!value) {                                 // a regular expression: to its closing / (a [class] may hold one)
        let j = i + 1, cls = false;
        for (; j < n; j++) {
          const d = text[j];
          if (d === '\\') { j++; continue; }
          if (d === '\n') return bad;
          if (cls) { if (d === ']') cls = false; continue; }
          if (d === '[') cls = true; else if (d === '/') break;
        }
        if (j >= n) return bad;
        j++; while (j < n && /[a-z]/.test(text[j])) j++;
        i = j; last = 'x'; continue;
      }
      i++; last = '/'; continue;
    }
    if (c === '(' || c === '[' || c === '{') { stack.push({ ch: c, at: i }); i++; last = c; continue; }
    if (c === ')' || c === ']' || c === '}') {
      const o = stack.pop(); if (!o || pair[o.ch] !== c) return bad;
      close.set(o.at, i); i++; last = c; continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (/[A-Za-z0-9_$]/.test(c)) {                // a name or a number (0.9, 1e3): a value, unless a keyword before one
      let j = i; while (j < n && (/[A-Za-z0-9_$]/.test(text[j]) || (text[j] === '.' && /[0-9]/.test(text[i])))) j++;
      last = KEYWORD_BEFORE_VALUE.test(text.slice(i, j)) ? 'kw' : 'x'; i = j; continue;
    }
    last = c; i++;
  }
  return stack.length || tpl.length ? bad : { close, skips, ok: true };
}
// function bodies of e2e.cjs: top-level ones of the main block ("  async function x(…) {", "  function x(…) { … }" on one
// line too) and the runs wrapped in place inside the try block ("    async function x() {", before the section table).
// Ranges are 1-based, [start, end] = the header line and the line of the body's closing brace, found by matching the
// brackets (2026-12-20; before, the end was the next line "  }" or the next wrapped run: a one-line function such as
// runsTool reached 364 lines down, and pageChecklistChecks, whose body closes at "    }", ran past the section table to the
// end of the file, so the run loop, catch and finally after the table counted as a section: a change there ran `pages`).
// A body that does not close on its header line or on a line of its own ("}" first), or a script whose brackets cannot
// be matched, gives end = start: no line is inside it, and a change there is outside every section (full).
export function functionsOf(text) {
  const lines = text.split('\n'), out = [];
  const table = lines.findIndex((l) => l.includes('// SECTIONS-BEGIN'));
  const br = bracketsOf(text);
  const offs = [0]; for (let k = 0; k < lines.length; k++) offs.push(offs[k] + lines[k].length + 1);
  const lineAt = (off) => { let lo = 0, hi = lines.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offs[mid] <= off) lo = mid; else hi = mid - 1; } return lo; };
  // [end, unknown]: unknown when the brackets say nothing sure (then end = start, as for a one-line function)
  const endOf = (i, m) => {
    if (!br.ok) return [i + 1, true];
    const open = offs[i] + m.index + m[0].length - 1, params = br.close.get(open);   // the ( of the parameters
    if (params === undefined) return [i + 1, true];
    let b = params + 1; while (b < text.length && /\s/.test(text[b])) b++;
    if (text[b] !== '{' || !br.close.has(b)) return [i + 1, true];
    const e = br.close.get(b), j = lineAt(e);
    if (j === i) return [i + 1, false];                                           // one line: nothing below is inside
    return e === offs[j] + lines[j].search(/\S/) ? [j + 1, false] : [i + 1, true]; // the } that ends the body begins its line
  };
  for (let i = 0; i < lines.length; i++) {
    let m = /^  (?:async )?function ([A-Za-z_$][\w$]*)\(/.exec(lines[i]);
    if (m) { const [end, unknown] = endOf(i, m); out.push({ name: m[1], start: i + 1, end, ...(unknown ? { unknown } : {}) }); continue; }
    m = /^    async function ([A-Za-z_$][\w$]*)\(/.exec(lines[i]);
    if (m && i < table && /\(\) \{$/.test(lines[i])) { const [end, unknown] = endOf(i, m); out.push({ name: m[1], start: i + 1, end, ...(unknown ? { unknown } : {}) }); }
  }
  return out;
}
// tool entries of tools.mjs: "  {" … "  }," inside "export const TOOLS = ["
export function toolBlocksOf(text) {
  const lines = text.split('\n'), out = [];
  let i = lines.findIndex((l) => /^export const TOOLS = \[/.test(l));
  if (i < 0) throw new Error('tools.mjs: no TOOLS');
  for (i++; i < lines.length && lines[i] !== '];'; i++) {
    if (lines[i] !== '  {') continue;
    let j = i + 1; while (j < lines.length && lines[j] !== '  },') j++;
    const id = /^\s+id: '([a-z0-9-]+)'/m.exec(lines.slice(i, j).join('\n'));
    out.push({ id: id && id[1], start: i + 1, end: j + 1 });
    i = j;
  }
  return out;
}

// tools.mjs in parts: each TOOLS entry by id, the lines of GROUPS, and the rest; whole-line comments apart
const isComment = (l) => /^\s*\/\//.test(l);
export function toolsPartsOf(text) {
  const lines = text.split('\n'), blocks = toolBlocksOf(text), inBlock = new Set();
  const entries = new Map(), order = [];
  for (const b of blocks) {
    for (let k = b.start; k <= b.end; k++) inBlock.add(k);
    if (!b.id || entries.has(b.id)) return null;
    entries.set(b.id, lines.slice(b.start - 1, b.end).join('\n')); order.push(b.id);
  }
  const g = lines.findIndex((l) => /^export const GROUPS = \[$/.test(l));
  const ge = g < 0 ? -1 : lines.findIndex((l, k) => k > g && l === '];');
  // RESULTS: one line per tool ("  'id': { … },"), what each tool gives back (no page shows it); FILE_TYPES: one line per
  // tool, the file types it brings (on every tool page). A line is one flat entry ({ … } with no other braces in it): a
  // second entry on the same line ('new': { … }, 'old': { … },) is not a tool's line and stays in the rest
  const blockOf = (name) => { const a = lines.findIndex((l) => l === `export const ${name} = {`); return [a, a < 0 ? -1 : lines.findIndex((l, k) => k > a && l === '};')]; };
  const [r, re] = blockOf('RESULTS'), [ft, fte] = blockOf('FILE_TYPES');
  const groups = [], rest = [], comments = [], results = new Map(), types = new Map();
  lines.forEach((l, k) => {
    if (inBlock.has(k + 1)) return;
    let m;
    if (isComment(l)) comments.push(l);
    else if (g >= 0 && k > g && k < ge) groups.push(l);
    else if (r >= 0 && k > r && k < re && (m = /^  '([a-z0-9-]+)': \{[^{}]*\},$/.exec(l)) && !results.has(m[1])) results.set(m[1], l);
    else if (ft >= 0 && k > ft && k < fte && (m = /^  '([a-z0-9-]+)': \{[^{}]*\},$/.exec(l)) && !types.has(m[1])) types.set(m[1], l);
    else rest.push(l);
  });
  return { entries, order, groups, rest, comments, results, types };
}
const COMING = /coming: \[[^\]]*\]/;

// ---------- inserted text only (a new tool's lines in shared files) ----------
// git diff --no-index on two texts. Word mode: the inserted runs, or null when anything was taken out or changed.
function gitDiffTexts(base, head, args) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tg-scope-diff-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), base); fs.writeFileSync(path.join(dir, 'b'), head);
    try { return execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '--no-index', '--no-color', '-U0', ...args, 'a', 'b'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 }); }
    catch (e) { if (e.status === 1) return e.stdout; throw e; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Each inserted run comes as its pieces, one per line of head: { text, line (that whole line of head), at (column) }.
export function insertedRuns(base, head) {
  if (base === head) return [];
  const out = gitDiffTexts(base, head, ['--word-diff=porcelain', '--word-diff-regex=[A-Za-z0-9_$]+|[^[:space:]]']);
  const runs = []; let run = null, line = '', pieces = [], inHunk = false, lead = true;
  const endLine = () => { for (const x of pieces) x.line = line; pieces = []; line = ''; lead = true; };
  for (const l of out.split('\n')) {
    if (l.startsWith('@@')) { if (line || pieces.length) endLine(); inHunk = true; run = null; continue; }
    if (!inHunk) continue;
    if (l.startsWith('-')) { if (l.slice(1).trim()) return null; continue; }      // taken out (only spaces may go)
    if (l.startsWith('+')) {
      const t = l.slice(1);
      if (!run) { run = []; runs.push(run); }
      const piece = { text: t, at: line.length }; run.push(piece); pieces.push(piece); line += t; lead = false;
      continue;
    }
    if (l === '~') { endLine(); continue; }                                       // a line of head ends; a run may go on
    if (l.startsWith(' ')) { line += l.slice(1); run = null; lead = false; }    // a common word ends the run
  }
  endLine();
  const got = runs.map((r) => r.filter((x) => x.text.trim())).filter((r) => r.length);
  return got.length ? got : null;                                                // only spaces changed: inside a string they show
}
// whether a piece sits in a comment of its line (// after the code, outside quotes; or a line of a /* */ block)
export function inComment(p) {
  const t = p.line.trimStart();
  if (/^(\/\/|\/\*|\*)/.test(t)) return true;
  let q = null;
  for (let i = 0; i < p.line.length; i++) {
    const c = p.line[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && p.line[i + 1] === '/' && (i === 0 || /\s/.test(p.line[i - 1]))) return p.at >= i;
  }
  return false;
}
// where the // comment of a line starts (outside quotes), or -1
function commentAt(line) {
  if (/^\s*(\/\/|\/\*|\*)/.test(line)) return line.search(/\S/);
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && line[i + 1] === '/' && (i === 0 || /\s/.test(line[i - 1]))) return i;
  }
  return -1;
}
// the quoted strings of a line, as a multiset (string -> count)
function literalsOf(line) { const m = new Map(); for (const x of line.match(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g) || []) m.set(x, (m.get(x) || 0) + 1); return m; }
// tokens of a line of code: quoted strings whole, names, numbers, single other characters
const tokensOf = (t) => t.match(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d[\w.]*|\S/g) || [];
// the tokens of `after` that are not in `before` (longest common subsequence)
function addedTokens(before, after) {
  const a = tokensOf(before), b = tokensOf(after), L = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (j < b.length) { if (i < a.length && a[i] === b[j]) { i++; j++; } else if (i < a.length && L[i + 1][j] >= L[i][j + 1]) i++; else out.push(b[j++]); }
  return L[0][0] === a.length ? out : null;                                       // something of `before` went: not an insertion
}
// one more item of a list or table: only quoted strings, numbers, keys and , : [ ] { } (no call, operator or statement)
// (+ only between two quoted strings, review 2 2026-12-02)
const isStr = (t) => /^['"`]/.test(t || '');
const isItem = (tokens) => tokens.length > 0 && tokens.every((t, i) => /^['"`\d]|^[A-Za-z_$][\w$]*$|^[,:[\]{}]$/.test(t) || (t === '+' && isStr(tokens[i - 1]) && isStr(tokens[i + 1]))) && !tokens.some((t) => /^(?:if|return|await|function|new|const|let|var|throw|for|while|true|false|null|undefined|delete|typeof|void|in|of|instanceof)$/.test(t));
// a whole line that spreads a computed list into a list (...fs.readdirSync(path.join(ROOT, 'src/new-dir'))…map(…),):
// it only adds items; no assignment, no statement end
const isSpreadItem = (line) => /^\s*\.\.\.[^;]*,\s*$/.test(line) && !/[^=!<>]=[^=>]/.test(line.replace(/=>/g, ''));
// a line that does something only for the new tool: `if (id === '<id>') …;` or `case '<id>':`
const guardRe = (ids) => new RegExp(`^\\s*(?:if \\((?:[\\w$]+\\.)?[\\w$]+ === '(?:${ids.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})'\\) [^{]*;|case '(?:${ids.join('|')})':.*)\\s*$`);
// the ; of a line outside quoted strings (a guard line is one statement: one ;, at its end; review 2 2026-12-02)
const semicolons = (line) => (line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''").match(/;/g) || []).length;
const oneStatement = (line) => { const t = line.trimEnd(); return /^\s*case '/.test(t) ? semicolons(t) <= 1 && (!semicolons(t) || t.endsWith(';')) : semicolons(t) === 1 && t.endsWith(';'); };
// the keys at the top level of the inserted tokens (key: … / 'key': …, outside the brackets the insertion opens): the
// first one, and any after it ('new': { … }, 'old': { … } puts a second entry on the same line)
const topKeys = (tokens) => {
  const out = []; let d = 0;
  tokens.forEach((t, i) => {
    if (/^[[{(]$/.test(t)) d++; else if (/^[\]})]$/.test(t)) d = Math.max(0, d - 1);
    else if (!d && tokens[i + 1] === ':' && (i === 0 || tokens[i - 1] === ',' || tokens[i - 1] === '{') && /^(?:[A-Za-z_$][\w$]*|'[^']*'|"[^"]*")$/.test(t)) out.push(t.replace(/^['"]|['"]$/g, ''));
  });
  return out;
};
// every run is about the new tools only (2026-12-02 review: narrowed):
//  - a piece in a comment changes nothing; a name of a new tool in an end-of-line comment does not count either
//  - no quoted string of the line may change (text put into an existing label, 'Choose files new-tool', is a change)
//  - the inserted text names a new tool id, an added file, a new package or a word only the new tools brought
//  - with { code: true } (scripts: build.mjs, src/common.js, src/nav.js, tests/e2e.cjs, tools.mjs): the inserted text is
//    one more item of a list or table, or a whole line that acts only for a new id (`if (id === '<id>') …;`,
//    `case '<id>':`); any other statement (a call, a condition, a return) is a change for every tool
export function runsNameNew(runs, nw, opts = {}) {
  if (!runs || !runs.length) return !!runs;
  runs = runs.map((r) => (typeof r === 'string' ? r.split('\n').map((x) => ({ text: x, line: x, at: 0 })) : r)); // (plain text in the tests)
  const ids = nw.ids.map((id) => new RegExp(`(^|[^a-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`));
  const paths = [];
  for (const p of nw.files) { paths.push(p); if (p.startsWith('src/')) paths.push(p.slice(4)); }
  for (const d of nw.dirs || []) { paths.push(d + '/'); if (d.startsWith('src/')) paths.push(d.slice(4) + '/'); }
  paths.push(...(nw.bases || []), ...(nw.pkgs || []).map((x) => `node_modules/${x}/`), ...(nw.pkgs || []).map((x) => `${x}@`));
  const words = (nw.tokens || []).map((t) => new RegExp(`(^|[^A-Za-z0-9_])${t}($|[^A-Za-z0-9_])`));
  const names = (x) => ids.some((re) => re.test(x)) || paths.some((p) => x.includes(p)) || words.some((re) => re.test(x));
  const guard = nw.ids.length ? guardRe([...nw.ids, ...(nw.tokens || []).filter((t) => /^[a-z]+$/.test(t))]) : null;
  // the pieces grouped by the line of head they are on
  const lines = new Map();
  for (const r of runs) for (const p of r) { if (!lines.has(p.line)) lines.set(p.line, []); lines.get(p.line).push(p); }
  for (const [line, ps] of lines) {
    const ci = commentAt(line), cut = ci < 0 ? line.length : ci;
    // the inserted code of this line (comment parts left out)
    const code = ps.filter((p) => p.at < cut).map((p) => p.text.slice(0, Math.max(0, cut - p.at))).join('');
    if (!code.trim() || /^[\])},;\s]+$/.test(code)) continue;                    // only comments or closing brackets
    // the line as it was: the head line without the inserted pieces
    let before = line; for (const p of [...ps].sort((a, b) => b.at - a.at)) before = before.slice(0, p.at) + before.slice(p.at + p.text.length);
    const had = literalsOf(before), has = literalsOf(line);
    for (const [x, n] of had) if ((has.get(x) || 0) < n) return false;            // an existing string changed
    const codeLine = line.slice(0, cut);
    const whole = !before.slice(0, Math.min(before.length, cut)).trim();           // the line is new as a whole
    // what was put in, as tokens (a piece of the word diff can start inside a string: 'mp3-tag-encoding', 'fix-)
    const added = whole ? tokensOf(codeLine) : addedTokens(before.slice(0, Math.min(before.length, cut)), codeLine);
    if (!added) return false;
    if (!names(added.join(' '))) return false;
    if (opts.code) {
      // a key the base file already has, written again, overwrites it for every tool (choose: 'Pick … files',); every key
      // at the top level of what was put in counts, not only the first ('new-x': { … }, 'old-y': { … },)
      if (opts.base != null && topKeys(added).some((key) => new RegExp(`(^|[^\\w$'"-])['"]?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*:`, 'm').test(opts.base))) return false;
      // in the test harness an item is data only: no + at all (TOOL_TESTS fields are read as literals by
      // tests/tool-tests.mjs; a value put together, 'library:' + x, is a change: 2026-12-02)
      // a TOOL_TESTS line ('<id>': { … },): names only as keys, no value taken from a name (indep: INDEP)
      const table = opts.harness && whole && /^  '[a-z0-9-]+': \{/.test(codeLine);
      const dataOnly = !(opts.harness && added.includes('+')) && (!table || added.every((t, i) => !/^[A-Za-z_$][\w$]*$/.test(t) || added[i + 1] === ':'));
      const ok = (isItem(added) && dataOnly) || (whole && guard && guard.test(codeLine) && oneStatement(codeLine)) || (whole && isSpreadItem(codeLine))
        // the test harness (e2e.cjs): a new constant for the new tool's test files, a name the base never had, whose value
        // is a literal (strings, numbers, arrays, objects; + only between strings)
        || (opts.harness && whole && (() => { const m = /^\s*const ([A-Za-z_$][\w$]*) = ([^;]*);\s*$/.exec(codeLine); return m && !new RegExp(`\\b${m[1]}\\b`).test(opts.harness) && isItem(tokensOf(m[2])); })());
      if (!ok) return false;
    }
  }
  return true;
}
// JSON that only grew: objects keep every key (values grown the same way), arrays keep their items in order with new ones
// between, other values equal
export function jsonGrew(b, h) {
  if (Array.isArray(b)) { if (!Array.isArray(h)) return false; let i = 0; for (const x of h) if (i < b.length && JSON.stringify(x) === JSON.stringify(b[i])) i++; return i === b.length; }
  if (b && typeof b === 'object') { if (!h || typeof h !== 'object' || Array.isArray(h)) return false; return Object.keys(b).every((k) => k in h && jsonGrew(b[k], h[k])); }
  return b === h;
}
const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
// package.json: only new keys in the dependency lists; package-lock.json: only new package blocks (the root entry may
// list the new ones); anything else (scripts, a version of an existing package, a field inside an existing block) no
export function packagesOnlyAdded(f, base, head) {
  let b, h; try { b = JSON.parse(base); h = JSON.parse(head); } catch { return false; }
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const depsGrew = (x, y) => DEP_KEYS.every((k) => !(k in x) || (k in y && Object.keys(x[k]).every((n) => y[k][n] === x[k][n])));
  const rest = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !DEP_KEYS.includes(k)));
  if (f === 'package.json') return depsGrew(b, h) && same(rest(b), rest(h));
  const { packages: bp = {}, ...bo } = b, { packages: hp = {}, ...ho } = h;
  if (!same(bo, ho)) return false;
  return Object.keys(bp).every((k) => k in hp && (k === '' ? depsGrew(bp[k], hp[k]) && same(rest(bp[k]), rest(hp[k])) : same(bp[k], hp[k])));
}

// ---------- src/style.css: whole rules added, with names no existing page carries ----------
// the rules of a style sheet in order: { chain (the @media / @supports / @container preludes around it), prelude,
// body (comments out, spaces folded), at (an at-rule that is not such a wrapper: @import, @font-face, @keyframes, …) };
// null when the braces do not match
const WRAPPERS = /^@(media|supports|container)\b/;
export function cssRules(text) {
  const t = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [], chain = []; let pre = '', i = 0;
  while (i < t.length) {
    const c = t[i];
    if (c === '"' || c === "'") { let j = i + 1; while (j < t.length && t[j] !== c) { if (t[j] === '\\') j++; j++; } pre += t.slice(i, j + 1); i = j + 1; continue; }
    if (c === '{') {
      const p = pre.trim().replace(/\s+/g, ' '); pre = '';
      if (WRAPPERS.test(p)) { chain.push(p); i++; continue; }
      let d = 1, j = i + 1;                                                          // a rule or another at-rule: to its end
      while (j < t.length && d) { if (t[j] === '{') d++; else if (t[j] === '}') d--; j++; }
      if (d) return null;
      rules.push({ chain: [...chain], prelude: p, body: t.slice(i + 1, j - 1).replace(/\s+/g, ' ').trim(), at: p.startsWith('@') });
      i = j; continue;
    }
    if (c === '}') { if (!chain.length) return null; chain.pop(); pre = ''; i++; continue; }
    if (c === ';') { const p = pre.trim(); if (p) rules.push({ chain: [...chain], prelude: p, body: '', at: true }); pre = ''; i++; continue; }
    pre += c; i++;
  }
  return chain.length || pre.trim() ? null : rules;
}
// the selectors of the rules head has on top of base, or null when a rule of base went, changed or moved, or head adds
// something else than style rules (an at-rule other than the wrappers)
export function newCssSelectors(base, head) {
  const b = cssRules(base), h = cssRules(head); if (!b || !h) return null;
  const key = (r) => `${r.chain.join(' > ')} | ${r.prelude} {${r.body}}`;
  const bk = b.map(key); let i = 0; const fresh = [];
  for (const r of h) { if (i < bk.length && key(r) === bk[i]) i++; else fresh.push(r); }
  if (i < bk.length || fresh.some((r) => r.at)) return null;
  return [...new Set(fresh.map((r) => r.prelude))];
}
// the rules of head and base that are not in both (in order: a rule moved shows on both sides), or null when the braces
// do not match or such a rule is an at-rule other than the wrappers (@keyframes, @font-face, @import: not tied to the
// elements a selector matches). A changed rule changes the styles only of the elements its selector matches, on the
// pages where they are, before and after (2026-12-07)
export function cssChangedRules(base, head) {
  const b = cssRules(base), h = cssRules(head); if (!b || !h) return null;
  const key = (r) => `${r.chain.join(' > ')} | ${r.prelude} {${r.body}}`;
  const bk = b.map(key), hk = h.map(key);
  // longest common subsequence of the rule keys (the shared head and tail first: most changes are a few rules)
  let s = 0; while (s < bk.length && s < hk.length && bk[s] === hk[s]) s++;
  let e = 0; while (e < bk.length - s && e < hk.length - s && bk[bk.length - 1 - e] === hk[hk.length - 1 - e]) e++;
  const B = bk.slice(s, bk.length - e), H = hk.slice(s, hk.length - e);
  if (B.length * H.length > 4e7) return null;
  const L = Array.from({ length: B.length + 1 }, () => new Int32Array(H.length + 1));
  for (let i = B.length - 1; i >= 0; i--) for (let j = H.length - 1; j >= 0; j--) L[i][j] = B[i] === H[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const gone = [], fresh = []; let i = 0, j = 0;
  while (i < B.length || j < H.length) {
    if (i < B.length && j < H.length && B[i] === H[j]) { i++; j++; }
    else if (j >= H.length || (i < B.length && L[i + 1][j] >= L[i][j + 1])) gone.push(b[s + i++]);
    else fresh.push(h[s + j++]);
  }
  if ([...gone, ...fresh].some((r) => r.at)) return null;
  return { gone, fresh };
}
// class and id names of a selector that constrain what it matches (not those inside :not(), :is(), :where())
const stripLoose = (sel) => { let s = sel, prev; do { prev = s; s = s.replace(/:(not|is|where|matches)\((?:[^()]|\([^()]*\))*\)/g, ''); } while (s !== prev); return s; };
export function selectorNames(sel) {
  return [...stripLoose(sel).matchAll(/[.#](-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);
}
// the tool ids a selector requires as [data-tool=<id>] (exact value, = only; not inside :not(), :is(), :where()): every
// element it matches is on a page that has an element with that attribute
export function selectorDataTools(sel) {
  return [...stripLoose(sel).matchAll(/\[\s*data-tool\s*=\s*(?:([a-z0-9-]+)|"([a-z0-9-]+)"|'([a-z0-9-]+)')\s*\]/g)].map((m) => m[1] || m[2] || m[3]);
}
// data-tool is written only by build.mjs, once, as the tool page's id (data-tool="${tool.id}"): then [data-tool=<id>] is on
// that tool's pages only. Any other writer (a script, a page text, a second place in build.mjs) -> not provable
export function dataToolOnlyByBuild(ctx) {
  const build = code(ctx.headText('build.mjs') || '');
  if ((build.match(/data-tool|dataset\.tool|dataTool/g) || []).length !== 1 || !build.includes('data-tool="${tool.id}"')) return false;
  return !ctx.headFiles.some((f) => f !== 'build.mjs' && (/^src\/.*\.(m?js|cjs|html)$/.test(f) || f === 'tools.mjs' || /^content\/.*\.md$/.test(f))
    && /data-tool|dataset\.tool|dataTool/.test(ctx.headText(f) || ''));
}
export function splitSelectors(prelude) {
  const out = []; let d = 0, cur = '';
  for (const c of prelude) { if (c === '(' || c === '[') d++; if (c === ')' || c === ']') d--; if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c; }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// where a name is written: the prefix of a hyphenated name at the start of a word in a string, a class list or code
const nameRe = (n) => { const h = n.indexOf('-'); const key = h > 0 ? n.slice(0, h + 1) : n; const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return h > 0 ? new RegExp(`(^|[^A-Za-z0-9_-])${esc}`) : new RegExp(`(^|[^A-Za-z0-9_-])${esc}($|[^A-Za-z0-9_-])`); };
function cssScope(ctx, nw) {
  const base = ctx.baseText('src/style.css'), head = ctx.headText('src/style.css');
  if (base == null || head == null) return { r: 'full', why: 'style.css missing on one side' };
  const ch = cssChangedRules(base, head);
  if (!ch) return { r: 'full', why: 'an at-rule other than @media / @supports / @container came, went or changed (or the braces do not match)' };
  // only rules added: as before. A rule of base changed, went or moved: its selectors before and after are read the same
  // way, but a name no file of ours writes may come from a library's script (vendor/): full (2026-12-07)
  const onlyNew = !ch.gone.length;
  const sels = [...new Set([...ch.fresh, ...ch.gone].map((r) => r.prelude))];
  const skip = new Set([...nw.files, ...nw.ids.map((id) => `src/tools/${id}.js`), ...nw.ids.map((id) => `content/en/${id}.md`)]);
  const corpus = ctx.headFiles.filter((f) => !skip.has(f) && (/^src\/.*\.(m?js|cjs|html)$/.test(f) || f === 'build.mjs' || f === 'tools.mjs' || /^content\/.*\.md$/.test(f)));
  const rs = [], hits = [];
  let byBuild;
  for (const prelude of sels) for (const sel of splitSelectors(prelude)) {
    // [data-tool=<id>] (build.mjs writes it on a tool page's options box, nothing else writes it): that tool's pages only
    const dt = [...new Set(selectorDataTools(sel))];
    if (dt.length) {
      if (byBuild === undefined) byBuild = dataToolOnlyByBuild(ctx);
      if (byBuild) {
        // two different ids at once match no page; an id that is no tool matches no page
        const ids = dt.length === 1 && ctx.ids.includes(dt[0]) ? dt : [];
        hits.push(`${sel} <- [data-tool] (${ids.length ? 'tool ' + ids[0] : 'no page'})`);
        rs.push(ids.length ? ids : 'pages'); continue;
      }
    }
    const names = selectorNames(sel);
    if (!names.length) return { r: 'full', why: `selector without a class or id: ${sel}` };
    // page text (content/*.md, the words of tools.mjs) carries a class or id only in its HTML: there, only class="…" and id="…" values count
    const textOf = (f) => (f.endsWith('.md') || f === 'tools.mjs' ? [...(ctx.headText(f) || '').matchAll(/\b(?:class|id)=["']([^"']*)["']/g)].map((m) => ' ' + m[1] + ' ').join('\n') : code(ctx.headText(f) || ''));
    const writers = names.map((n) => corpus.filter((f) => nameRe(n).test(textOf(f))));
    if (writers.some((w) => !w.length)) {                                        // a name no existing page can carry
      if (onlyNew) continue;
      return { r: 'full', why: `a changed rule's name that no file of the site writes (a library may): ${sel}` };
    }
    // which pages can carry every name of the selector at once: a tool page has the shared page files (build.mjs,
    // tools.mjs, src/common.js, src/nav.js, its text) and its own scripts (src/tools/<id>.js and what they reach); other
    // pages have the shared files and their text. Where every name has a writer -> those tools / pages.
    const kind = (f) => {
      let m;
      if ((m = /^src\/tools\/([a-z0-9-]+)\.js$/.exec(f)) && ctx.ids.includes(m[1])) return [m[1]];
      if ((m = /^content\/[a-z]{2}\/([a-z0-9-]+)\.md$/.exec(f)) && ctx.ids.includes(m[1])) return [m[1]];
      if (f.startsWith('content/')) return 'pages';
      if (f.startsWith('src/') && !['src/common.js', 'src/nav.js'].includes(f)) { const r = srcScope(f, ctx); return r; }
      return 'all';                                                              // on every page
    };
    const per = writers.map((w) => w.map(kind));                                 // per name: where its writers are
    const onAll = (k) => k === 'all' || k === 'full';
    const toolsOf = (ks) => ks.some(onAll) ? ctx.ids : [...new Set(ks.filter(Array.isArray).flat())];
    const tools = ctx.ids.filter((id) => per.every((ks) => toolsOf(ks).includes(id)));
    const pagesToo = per.every((ks) => ks.some((k) => onAll(k) || k === 'pages'));
    hits.push(`${sel} <- ${[...new Set(writers.flat())].slice(0, 3).join(', ')}${tools.length ? ` (tools ${tools.length === ctx.ids.length ? 'all' : tools.join(',')})` : ''}${pagesToo ? ' (other pages)' : ''}`);
    if (tools.length === ctx.ids.length) return { r: 'full', why: `a new rule can match on every tool page: ${hits.at(-1)}` };
    if (tools.length) rs.push(tools);
    if (pagesToo) rs.push('pages');
  }
  const r = merge([...rs, nw.ids.length ? nw.ids : 'pages']);
  return { r, why: hits.length ? `existing names: ${hits.slice(0, 4).join('; ')}${hits.length > 4 ? ' …' : ''}` : `${sels.length} new rules, names no existing page carries` };
}
// tools.mjs: base and head compared part by part (see the rules at the top)
function toolsMjsScope(ctx) {
  const headText = ctx.headText('tools.mjs'), baseText = ctx.baseText('tools.mjs');
  if (!headText || !baseText) return 'full';
  let h, b;
  try { h = toolsPartsOf(headText); b = toolsPartsOf(baseText); } catch { return 'full'; }
  if (!h || !b) return 'full';
  if (b.order.some((id) => !h.entries.has(id))) return 'full';                         // a tool removed
  const kept = h.order.filter((id) => b.entries.has(id));
  if (kept.join() !== b.order.join()) return 'full';                                  // tools in another order
  const nw = newOf(ctx);
  // UI strings, MEASURED, LANGS, …: only inserted text naming the new tools
  // (a key is looked for in the whole base file: a line put among the rest can name the id of an entry, a RESULTS or a
  // FILE_TYPES line)
  if (h.rest.join('\n') !== b.rest.join('\n') && !runsNameNew(insertedRuns(b.rest.join('\n'), h.rest.join('\n')), nw, { code: true, base: baseText })) return 'full';
  const g0 = (p) => p.groups.map((l) => l.replace(COMING, '')).join('\n');
  if (g0(h) !== g0(b) && !runsNameNew(insertedRuns(g0(b), g0(h)), nw, { code: true, base: g0(b) })) return 'full';
  // a RESULTS or FILE_TYPES line of a tool that is not (or no longer) in TOOLS: full (the build stops on it)
  for (const p of [h, b]) for (const id of [...p.results.keys(), ...p.types.keys()]) if (!p.entries.has(id)) return 'full';
  // FILE_TYPES: every tool page names files by all lines together (src/common.js mimeOf), so a line changed or taken
  // out, or a line for an old tool, changes every page: full. A new tool's line adds extensions no page named before;
  // a file of those kinds now gets that type on every page, which matters where a tool accepts that type: the old tools
  // whose script or entry writes one of its types run too (typesReach)
  for (const id of b.types.keys()) if (h.types.get(id) !== b.types.get(id)) return 'full';
  const typeTools = [];
  for (const [id, line] of h.types) {
    if (b.types.has(id)) continue;
    if (!nw.ids.includes(id)) return 'full';
    const r = typesReach(line, ctx, nw, b);
    if (r === 'full') return 'full';
    typeTools.push(...r);
  }
  const tools = [], sections = new Set();
  for (const id of h.order) {
    if (!b.entries.has(id)) { tools.push(id); NEW_TOOL_SECTIONS.forEach((x) => sections.add(x)); }
    else if (h.entries.get(id) !== b.entries.get(id) || h.results.get(id) !== b.results.get(id)) tools.push(id);
  }
  if (h.groups.join('\n') !== b.groups.join('\n')) COMING_SECTIONS.forEach((x) => sections.add(x));
  if (h.rest.join('\n') !== b.rest.join('\n') || g0(h) !== g0(b)) nw.ids.forEach((id) => { if (!tools.includes(id)) tools.push(id); });
  typeTools.forEach((id) => { if (!tools.includes(id)) tools.push(id); });
  if (!tools.length && !sections.size) return h.comments.join('\n') !== b.comments.join('\n') ? 'pages' : 'none';
  return { tools, sections: [...sections] };
}
// the old tools a new tool's FILE_TYPES line can reach: an extension that src/common.js's table or another line already
// names -> full (the build stops on it; a second value would rename those files); each type it gives: written in an old
// tool's script (src/tools/<id>.js, its accept list) or its tools.mjs entry -> that tool; in another script of src/ -> the
// tools of that script (src/common.js, src/nav.js: full). Text in whole-line comments does not count.
const PAIR = /([A-Za-z0-9_$]+|'[A-Za-z0-9_$]+'): '([^'\\]*)'/g, KEY = /([A-Za-z0-9_$]+|'[^'\\]*'|"[^"\\]*")\s*:\s*['"]/g;
export function typesReach(line, ctx, nw, base) {
  // the line must be nothing but `key: 'text'` pairs in braces: a value put together ('application/' + 'zip', a template
  // string, a name) or written with a backslash escape is not read here as the type the page gets -> full
  const body = line.replace(/^  '[a-z0-9-]+': /, '');
  if (body.includes('\\') || body.replace(PAIR, '').replace(/[{},\s]/g, '')) return 'full';
  const pairs = [...body.matchAll(PAIR)].map((m) => [m[1].replace(/^'|'$/g, ''), m[2]]);
  if (!pairs.length) return 'full';
  const core = /^const EXT_TYPE = \{([^{}]*)\};/m.exec(ctx.headText('src/common.js') || '');
  if (!core) return 'full';
  // keys of src/common.js's table and of the other lines, quoted or not ('3gp': …)
  const named = new Set([...core[1].matchAll(KEY)].map((m) => m[1].replace(/^['"]|['"]$/g, '')));
  for (const l of base.types.values()) for (const m of l.replace(/^  '[a-z0-9-]+': /, '').matchAll(KEY)) named.add(m[1].replace(/^['"]|['"]$/g, ''));
  if (pairs.some(([ext]) => named.has(ext))) return 'full';
  const own = new Set([...nw.files, ...nw.ids.map((id) => `src/tools/${id}.js`)]);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const res = [...new Set(pairs.map(([, t]) => t))].map((t) => new RegExp(`(^|[^A-Za-z0-9.+/_-])${esc(t)}($|[^A-Za-z0-9.+/_-])`, 'i'));
  const writes = (text) => res.some((re) => re.test(code(text || '')));
  const out = new Set();
  for (const [id, entry] of toolsPartsOf(ctx.headText('tools.mjs') || '')?.entries || []) if (!nw.ids.includes(id) && writes(entry)) out.add(id);
  for (const f of ctx.headFiles) {
    if (own.has(f) || !/^src\/.*\.(m?js|cjs)$/.test(f) || !writes(ctx.headText(f))) continue;
    if (f === 'src/common.js' || f === 'src/nav.js') return 'full';
    const m = /^src\/tools\/([a-z0-9-]+)\.js$/.exec(f);
    if (m && ctx.ids.includes(m[1])) { out.add(m[1]); continue; }
    const r = srcScope(f, ctx); if (r === 'full') return 'full';
    r.forEach((id) => { if (!nw.ids.includes(id)) out.add(id); });
  }
  return ctx.ids.filter((id) => out.has(id));
}
// what the build publishes of research/<slug>/: read from build.mjs (RESEARCH_EXT, RESEARCH_MAX, top-level files only);
// null when build.mjs no longer has that form (then every file there counts as published)
export function researchRuleOf(buildText) {
  const ext = /^const RESEARCH_EXT = \/(.+)\/([a-z]*);/m.exec(buildText || ''), max = /^const RESEARCH_MAX = (\d+) \* 1024;/m.exec(buildText || '');
  const flat = (buildText || '').includes("fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && RESEARCH_EXT.test(e.name))");
  if (!ext || !max || !flat) return null;
  try { return { ext: new RegExp(ext[1], ext[2]), max: +max[1] * 1024 }; } catch { return null; }
}

// the new tools (ids of head's tools.mjs that base's has not) and the added site files, worked out once per ctx
const newCache = new WeakMap();
export function newOf(ctx) {
  if (newCache.has(ctx)) return newCache.get(ctx);
  let ids = [];
  try { const b = toolsPartsOf(ctx.baseText('tools.mjs') || ''), h = toolsPartsOf(ctx.headText('tools.mjs') || ''); if (b && h) ids = h.order.filter((id) => !b.entries.has(id)); } catch { ids = []; }
  const files = [...(ctx.added || [])];
  const dirs = [...new Set(files.map((f) => path.posix.dirname(f)))].filter((d) => d !== '.' && !ctx.headFiles.some((g) => g.startsWith(d + '/') && !files.includes(g)));
  // an added file also by its own name when no other file has that name (e2e.cjs requires './xslt-e2e.cjs')
  const bases = files.map((f) => path.posix.basename(f)).filter((b) => /[-.]/.test(b) && ctx.headFiles.filter((g) => path.posix.basename(g) === b).length === 1);
  // packages added to package.json (a new tool's library), when nothing else of it changed
  let pkgs = [];
  try {
    const bp = JSON.parse(ctx.baseText('package.json') || '{}'), hp = JSON.parse(ctx.headText('package.json') || '{}');
    const deps = (x) => ({ ...(x.dependencies || {}), ...(x.devDependencies || {}) });
    pkgs = Object.keys(deps(hp)).filter((k) => !(k in deps(bp)));
  } catch { pkgs = []; }
  // names only the new tools brought into tools.mjs (their entries and RESULTS lines): a UI key such as toolMeasuredXslt,
  // a new kind of preview ('frame'); a word that the base's tools.mjs has anywhere does not count
  let tokens = [];
  try {
    const h = toolsPartsOf(ctx.headText('tools.mjs') || ''), baseWords = new Set((ctx.baseText('tools.mjs') || '').match(/[A-Za-z_][A-Za-z0-9_]*/g) || []);
    const own = ids.flatMap((id) => [h.entries.get(id) || '', h.results.get(id) || '']).join('\n');
    // camelCase keys (toolMeasuredXslt, xvSkippedType), and the values of the new RESULTS lines no old RESULTS line has
    tokens = [...new Set(own.match(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g) || [])].filter((w) => !baseWords.has(w));
    const b = toolsPartsOf(ctx.baseText('tools.mjs') || ''), oldVals = new Set([...b.results.values()].flatMap((l) => l.match(/'[^']*'/g) || []));
    for (const id of ids) for (const v of (h.results.get(id) || '').match(/: '[^']*'/g) || []) { const q = v.slice(2); if (!oldVals.has(q) && /^'[a-z]{3,}'$/.test(q)) tokens.push(q.slice(1, -1)); }
  } catch { tokens = []; }
  const nw = { ids, files, dirs, bases, pkgs, tokens };
  newCache.set(ctx, nw);
  return nw;
}
// ---------- tests/e2e-jobs.cjs WEIGHTS, bets/webtools/tool-meta.json: what a new tool adds ----------
// the one WEIGHTS line of e2e-jobs.cjs (`const WEIGHTS = { key: 12, 'key-2': 3 };`) as [[key, number], …] and the file
// without that line; null when there is not exactly one such line, it is in another form (a comment, a value that is
// not a whole number, other spacing) or a key is written twice
export function weightsOf(text) {
  const lines = (text || '').split('\n'), at = [];
  lines.forEach((l, i) => { if (/^\s*(?:const|let|var)\s+WEIGHTS\b/.test(l)) at.push(i); });
  if (at.length !== 1) return null;
  const m = /^const WEIGHTS = \{ (.+) \};$/.exec(lines[at[0]]);
  if (!m) return null;
  const entries = [];
  for (const item of m[1].split(', ')) {
    const x = /^(?:([a-z][a-z0-9]*)|'([a-z0-9-]+)'): (\d+)$/.exec(item);
    if (!x) return null;
    entries.push([x[1] || x[2], +x[3]]);
  }
  if (new Set(entries.map(([k]) => k)).size !== entries.length) return null;
  return { entries, rest: [...lines.slice(0, at[0]), '\u0000', ...lines.slice(at[0] + 1)].join('\n') };
}
// e2e-jobs.cjs from base to head, given the SECTIONS of e2e.cjs on both sides: { r, why } (r 'full' unless only new
// WEIGHTS keys for new sections came in)
export function weightsScope(base, head, baseSecs, headSecs) {
  if (base == null || head == null) return { r: 'full', why: 'the file is new or gone' };
  if (base === head) return { r: 'none', why: 'the same text' };
  const b = weightsOf(base), h = weightsOf(head);
  if (!b || !h) return { r: 'full', why: 'WEIGHTS is not one line of key: number pairs on both sides' };
  if (b.rest !== h.rest) return { r: 'full', why: 'a line outside WEIGHTS changed' };
  const had = new Map(b.entries), fresh = h.entries.filter(([k]) => !had.has(k)), kept = h.entries.filter(([k]) => had.has(k));
  if (kept.length !== b.entries.length || kept.some(([k, v], i) => k !== b.entries[i][0] || v !== b.entries[i][1])) return { r: 'full', why: 'an old WEIGHTS key changed its value, went or moved' };
  if (!fresh.length || !baseSecs || !headSecs || !baseSecs.length) return { r: 'full', why: 'no section table to compare' };
  const rs = [];
  for (const [k] of fresh) {
    const s = headSecs.find((x) => x.name === k);
    if (!s || baseSecs.some((x) => x.name === k)) return { r: 'full', why: `WEIGHTS key ${k} is not a section new in tests/e2e.cjs` };
    rs.push(sectionResult(s));
  }
  return { r: merge(rs), why: `new WEIGHTS keys for new sections: ${fresh.map(([k]) => k).join(', ')}` };
}
// tool-meta.json from base to head: { r, why }. readers() is the scope of the tests that read the file (none when none)
export function metaScope(base, head, ids, readers) {
  if (base == null || head == null) return { r: 'full', why: 'the file is new or gone' };
  let b, h;
  try { b = JSON.parse(base); h = JSON.parse(head); } catch { return { r: 'full', why: 'not JSON on one side' }; }
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!isObj(b) || !isObj(h)) return { r: 'full', why: 'not an object of entries on one side' };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k), same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const fresh = Object.keys(h).filter((k) => !has(b, k));
  const gone = Object.keys(b).filter((k) => !has(h, k)), changed = Object.keys(b).filter((k) => has(h, k) && !same(b[k], h[k]));
  const moved = Object.keys(h).filter((k) => has(b, k)).join('\n') !== Object.keys(b).filter((k) => has(h, k)).join('\n');
  if (!fresh.length && !gone.length && !changed.length && !moved) return { r: 'none', why: 'the same values' };
  const r = readers();
  if (r === 'full') return { r: 'full', why: 'read outside a tool section (e2e.cjs top, build.mjs or src/)' };
  const tools = fresh.filter((k) => ids.includes(k)).map((k) => [k]);
  const said = [fresh.length && `new: ${fresh.join(', ')}`, changed.length && `changed: ${changed.join(', ')}`, gone.length && `gone: ${gone.join(', ')}`, moved && 'moved'].filter(Boolean).join('; ');
  return { r: merge([r, ...tools]), why: said };
}

// a file that would be full: still none of the old tools' business when it only gained text naming the new tools
function insertsForNew(ctx, f) {
  const nw = newOf(ctx); if (!nw.ids.length && !nw.files.length) return null;
  const b = ctx.baseText(f), h = ctx.headText(f);
  if (b == null || h == null) return null;
  if (f.endsWith('.json')) { let ok = false; try { ok = jsonGrew(JSON.parse(b), JSON.parse(h)) && runsNameNew(insertedRuns(b, h), nw); } catch { ok = false; } return ok ? (nw.ids.length ? [...nw.ids] : 'pages') : null; }
  return runsNameNew(insertedRuns(b, h), nw, { code: true, base: b }) ? (nw.ids.length ? [...nw.ids] : 'pages') : null;
}

// ---------- the rules ----------
// a change: { path (repo-relative), hunks: [{ oldStart, oldCount, newStart, newCount }] (only needed for e2e.cjs) }
// ctx: { site (repo-relative site folder), ids, uses: { id: [files] }, headText(p), baseText(p), headFiles (site-relative
// list), headSize(p) (bytes at head, null when gone) }
// a rule's result: 'full' | 'pages' | 'none' | [tool ids] | { tools: [ids], sections: [names] }
// returns { scope, why: [[path, result]] }
export function scopeOf(changes, ctx) {
  const why = [];
  const S = ctx.site.replace(/\/$/, '') + '/';
  const W = S.replace(/site\/$/, '');                   // bets/webtools/
  const FULL = 'full', PAGES = 'pages', NONE = 'none';
  // read only when a rule needs it; an e2e.cjs without a readable section table (older commits) makes those rules full
  let e2eHeadInfo, e2eBase = null, research;
  const e2eHead = () => { if (e2eHeadInfo === undefined) { try { e2eHeadInfo = sectionInfo(ctx.headText('tests/e2e.cjs')); } catch { e2eHeadInfo = null; } } return e2eHeadInfo; };
  const refOr = (needle, nowhere, helper, opts) => e2eHead() ? refScope(needle, e2eHead(), ctx, nowhere, helper, opts) : FULL;
  const tools = new Set(), sections = new Set(); let full = false;
  const said = (r) => Array.isArray(r) ? 'tools:' + r.join(',') : typeof r === 'object' ? `${r.tools.length ? 'tools:' + r.tools.join(',') : 'pages'}${r.sections.length ? ';sections:' + r.sections.join(',') : ''}` : r;
  const add = (p, r) => {
    why.push([p, said(r)]);
    if (r === FULL) full = true;
    else if (Array.isArray(r)) r.forEach((t) => tools.add(t));
    else if (r && typeof r === 'object') { r.tools.forEach((t) => tools.add(t)); r.sections.forEach((x) => sections.add(x)); }
  };
  // test data outside the build: its folder path from the deepest folder up (a parent only where a test names it whole)
  // (a folder name right before a dot is another name: improve/data/indexnow/ is not build.mjs's ./indexnow.json, 2026-12-10)
  const dataScope = (rel) => {
    const parts = rel.split('/').slice(0, -1), rs = [];
    for (let k = parts.length; k >= 1; k--) {
      const r = refOr(parts.slice(0, k).join('/'), NONE, false, { whole: k < parts.length, deep: NONE, folder: true });
      if (r !== NONE) rs.push(r);
    }
    return rs.length ? merge(rs) : NONE;
  };
  // Outside the e2e (2026-12-19): a name whose readers are only test files that nothing in the e2e reaches (a Node test
  // of an engine with no page yet, run by hand or by checks.sh, which is not a gate of deploy.sh) changes nothing the
  // deploy e2e runs. `old` is the rule's result before; only a full result is looked at again, and it becomes `none`
  // (or `nowhere`: pages for a published research file) when all of these hold, else it stays full:
  //   - the deploy route does not read the name (routeReader: deploy scripts, the site's top scripts, package.json
  //     scripts, a test file a deploy script runs that reaches it; unknown -> full)
  //   - every file naming it (but itself, its own folder, the scope files and e2e.cjs) is under tests/: a research script
  //     of another folder, build.mjs or src/ keeps full
  //   - followed through those test files (refScope with deep 'none': a reader read by no one counts as none), no e2e
  //     section line or line outside the sections reaches it (a line outside -> full, a section -> its scope)
  // If wrong, what leaks: a test file that an e2e section runs by a name put together (readdir, a glob, adding strings)
  // would be left out of the scope. Guarded by structure, not by a wider rule (2026-12-20): glued reads in tests/ and
  // e2e.cjs are found (gluedReads) and held to GLUED_READS, folder reads are followed to the folder they name (dirOf) and
  // held to TESTS_DIR_READERS / READDIR_UNKNOWN; anything new or unknown keeps full here and fails scope.test.mjs.
  // Still unseen: a read whose whole name is built far from the call (a function's return value, a glob library).
  // (2026-12-20, review) Names the search below cannot match keep full: a file that names it only in another case
  // (./ZQ-X.cjs: one file on this Mac's disk) or only without its extension in a require/import (./zq-y for zq-y.js or
  // .json); a read by a name put together or a folder read in tests/ that may reach it, or one not listed (hiddenReaders)
  const outsideE2E = (needle, old, nowhere, own, helper = false, p = needle) => {
    if (old !== FULL || !e2eHead()) return old;
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^A-Za-z0-9_.-])${esc}($|[^A-Za-z0-9_-])`);
    if (routeReader(re, needle, ctx, W)) return FULL;
    const stem = /\.[A-Za-z0-9]+$/.test(path.posix.basename(needle)) ? esc.replace(/\\\.[A-Za-z0-9]+$/, '') : null;
    const loose = [new RegExp(re.source, 'i'), ...(stem ? [new RegExp(`(?:require|import)\\s*\\(\\s*(['"\`])[^'"\`]*(?:^|/)${stem}\\1|\\bfrom\\s*(['"])[^'"]*/${stem}\\2`, 'i')] : [])];
    const scripts = ctx.headFiles.filter((g) => /\.(m?js|cjs|py|sh)$/.test(g) && !own(g) && !['tests/scope.mjs', 'tests/scope.test.mjs'].includes(g));
    if (scripts.some((g) => { const t = code(ctx.headText(g) || ''); return !re.test(t) && loose.some((l) => l.test(t)); })) return FULL;
    if (hiddenReaders(ctx, p).length) return FULL;
    const readers = scripts.filter((g) => g !== 'tests/e2e.cjs' && re.test(code(ctx.headText(g) || '')));
    if (readers.some((g) => !g.startsWith('tests/'))) return FULL;
    const r = refScope(needle, e2eHead(), ctx, nowhere, helper, { deep: NONE, skip: own });
    return r === FULL ? FULL : r;
  };

  for (const ch of changes) {
    const p = ch.path;
    if (!p.startsWith(S)) {                             // outside the site
      if ([W + 'deploy.sh', W + 'publish-engine.sh'].includes(p) || p.startsWith(W + 'engine-public/')) { add(p, FULL); continue; }
      // test data kept outside the site (improve/data/…, fixtures/…): the tests that read it
      const d = /^(improve\/data|fixtures)\/(.+)$/.exec(p.startsWith(W) ? p.slice(W.length) : '');
      if (d) { add(p, d[2].includes('/') ? dataScope(d[2]) : NONE); continue; }
      // an engine (bets/webtools/engines/<name>/): the site keeps a copy in src/<name>/ and tests that the copy is the
      // engine byte for byte; the tools whose tools.mjs `uses` name src/<name>/ run those tests. No such tool: full
      const e = /^engines\/([a-z0-9_-]+)\//.exec(p.startsWith(W) ? p.slice(W.length) : '');
      if (e) { const users = ctx.ids.filter((id) => (ctx.uses[id] || []).some((u) => u.startsWith(`src/${e[1]}/`))); add(p, users.length ? users : FULL); continue; }
      // the per-tool records (rules at the top): compared as JSON values; the tests that read it, found by its name
      if (p === W + 'tool-meta.json') {
        const text = (side) => (ctx[side] ? ctx[side](p) : null);
        const m = metaScope(text('baseRepoText'), text('headRepoText'), ctx.ids, () => refOr('tool-meta', NONE));
        add(p, m.r); if (m.r === FULL) why.push([p, 'tool-meta.json: ' + m.why]); continue;
      }
      // the rest of bets/webtools/: notes and records (top-level .md, DEPLOY.txt, improve/ notes) and the search-console
      // scripts are not in the build and read by no test (2026-12-02 review); deploy-stats.py too (2026-12-19: after-deploy.sh
      // runs it after the live check to rewrite DEPLOYS.md, a record; it reads the deploy logs and writes nothing the build,
      // the e2e or a deploy stage reads); any other path there: by who reads it
      // (outsideScope, 2026-12-10)
      if (p.startsWith(W)) {
        const r = p.slice(W.length);
        if (/^[^/]+\.md$/.test(r) || r === 'DEPLOY.txt' || /^improve\/[^/]+\.md$/.test(r) || /^improve\/(?!data\/)/.test(r) || ['gsc.py', 'gsc_submit.py', 'traffic.py', 'deploy-stats.py'].includes(r)) { add(p, NONE); continue; }
        const o = outsideScope(r, ctx, W, e2eHead);
        add(p, o.r); if (o.r === FULL) why.push([p, 'outside the site: ' + o.why]); continue;
      }
      add(p, NONE); continue;                         // outside bets/webtools/ (notes, records, other work): not in the build
    }
    const f = p.slice(S.length);
    let m;
    if ((m = /^src\/tools\/([a-z0-9-]+)\.js$/.exec(f)) && ctx.ids.includes(m[1])) { add(p, [m[1]]); continue; }
    if ((m = /^content\/[a-z]{2}\/([a-z0-9-]+)\.md$/.exec(f)) && ctx.ids.includes(m[1])) { add(p, [m[1]]); continue; }
    if (f.startsWith('content/')) { add(p, PAGES); continue; }
    if ((m = /^research\/([a-z0-9_-]+)\/(.+)$/.exec(f))) {
      if (research === undefined) research = researchRuleOf(ctx.headText('build.mjs'));
      const size = ctx.headSize ? ctx.headSize(f) : null;
      const published = !research || (!m[2].includes('/') && research.ext.test(m[2]) && (size === null || size <= research.max));
      if (ctx.ids.includes(m[1])) {
        if (published) { add(p, [m[1]]); continue; }
        // a sample or picture the build leaves out: only the tests read it
        const named = ctx.headFiles.some((g) => /^tests\/.*\.(m?js|cjs)$/.test(g) && g !== 'tests/scope.mjs' && g !== 'tests/scope.test.mjs' && (ctx.headText(g) || '').includes(`research/${m[1]}`));
        add(p, named ? [m[1]] : NONE); continue;
      }
      // a guide's folder (content/en/guides/<id>.md, no tool of that id; 2026-12-19, deploy 119 full): as a tool's above —
      // a file the build publishes is on the guide's page (its link and size) -> pages; any other file -> the tests that
      // name research/<id> (each in its scope, as test data), none -> nothing. The folder's own scripts name it in their
      // usage lines ("Run: python3 research/<id>/x.py") and are run by no test: they do not count as readers (before,
      // a reader no test names made it full). Build.mjs or src/ naming it stays full; unknown stays full.
      if (ctx.headFiles.includes(`content/en/guides/${m[1]}.md`)) {
        const own = `research/${m[1]}/`;
        add(p, refOr(`research/${m[1]}`, published ? PAGES : NONE, false, { skip: (g) => g.startsWith(own) }));
        continue;
      }
      // a folder of no tool and no guide (2026-12-19, deploy 122 full: research/mkv-head/, the measurements of an engine no
      // page uses yet, read only by its own scripts and by Node tests that nothing in the e2e runs): outsideE2E below
      { const own = `research/${m[1]}/`;
        add(p, outsideE2E(`research/${m[1]}`, refOr(`research/${m[1]}`, published ? PAGES : NONE, false, { skip: (g) => g.startsWith(own) }), published ? PAGES : NONE, (g) => g.startsWith(own), false, f));
        continue; }
    }
    if (f.startsWith('research/')) { add(p, refOr(f, PAGES)); continue; }
    if (f === 'tools.mjs') { add(p, toolsMjsScope(ctx)); continue; }
    if (f === 'tests/e2e.cjs') {
      try { e2eBase ||= sectionInfo(ctx.baseText('tests/e2e.cjs') || ''); } catch { e2eBase = null; }
      add(p, e2eHead() && e2eBase ? e2eScope(ch, e2eHead(), e2eBase, newOf(ctx), ctx) : FULL); continue;
    }
    // the job runner: only new WEIGHTS keys for sections new in e2e.cjs -> those sections; else the rule below (full)
    if (f === 'tests/e2e-jobs.cjs') {
      let bs = null, hs = null;
      try { const bt = ctx.baseText('tests/e2e.cjs'), ht = ctx.headText('tests/e2e.cjs'); if (bt && ht) { bs = sectionsOf(bt); hs = sectionsOf(ht); } } catch { bs = hs = null; }
      const w = weightsScope(ctx.baseText(f), ctx.headText(f), bs, hs);
      if (w.r !== FULL) { add(p, w.r); continue; }
      why.push([p, 'e2e-jobs.cjs: ' + w.why]);
    }
    // a tool's hostile seeds (2026-12-03): tests/hostile-seeds/<id>.mjs -> that tool (tests/hostile.mjs holds each tool's
    // TOOL_TESTS hostile.seed to its own file), and the tools whose seed files import it; a file there that no tool's
    // file imports and that is no tool's -> the rule below (full). Every scope runs tests/hostile.mjs itself (section
    // tool-harness, '@pages'). Another test that names the file adds its own scope (seedScope, 2026-12-10).
    if ((m = /^tests\/hostile-seeds\/([a-z0-9-]+)\.mjs$/.exec(f))) { add(p, seedScope(f, ctx, e2eHead)); continue; }
    if (f.startsWith('tests/') && f !== 'tests/serve.cjs' && f !== 'tests/paths.cjs' && f !== 'tests/scope.mjs') {
      const d = /^tests\/[^/]+/.exec(f)[0]; const name = d.slice('tests/'.length);
      // a Node test or helper that nothing in the e2e reaches (2026-12-19): outsideE2E below
      const r = d === f ? outsideE2E(name, refOr(name, FULL, true), NONE, (g) => g === f, true, f) : refOr(name, FULL, true);
      // a test file the new tool brought (it did not exist before): it tests the new tool; where e2e.cjs reads it outside a
      // section (making its samples at the start) that runs in every scope anyway
      if (r === FULL && (ctx.added || []).includes(f) && newOf(ctx).ids.length) { add(p, [...newOf(ctx).ids]); continue; }
      add(p, r); continue;
    }
    if (f.startsWith('src/') && !['src/common.js', 'src/nav.js', 'src/style.css'].includes(f)) { add(p, srcScope(f, ctx)); continue; }
    if (f === 'src/style.css') { const c = cssScope(ctx, newOf(ctx)); add(p, c.r); if (c.r === FULL) why.push([p, 'style.css: ' + c.why]); continue; }
    if (['build.mjs', 'src/common.js', 'src/nav.js', 'third-party.json'].includes(f)) { const r = insertsForNew(ctx, f); add(p, r || FULL); continue; }
    // a new tool's library: package.json and its lock only gained text (no version of an existing package moved)
    if ((f === 'package.json' || f === 'package-lock.json') && newOf(ctx).ids.length && newOf(ctx).pkgs.length) {
      const b = ctx.baseText(f), h = ctx.headText(f); add(p, b != null && h != null && packagesOnlyAdded(f, b, h) ? [...newOf(ctx).ids] : FULL); continue;
    }
    // a licence file added with a new library: the notices checks ('@pages') read them
    if (/^licenses\/[^/]+$/.test(f) && (ctx.added || []).includes(f)) { add(p, PAGES); continue; }
    add(p, FULL);
  }
  // sections named by a rule: each must be in this e2e.cjs; those every scope runs ('@pages') or that the tools pick
  // anyway are not named again
  const named = [];
  if (!full && sections.size) {
    const info = e2eHead();
    for (const name of sections) {
      const s = info && info.sections.find((x) => x.name === name);
      if (!s) { full = true; why.push(['(sections)', `section ${name} is not in tests/e2e.cjs: full`]); break; }
      if (s.tools.includes('@pages')) continue;
      if (tools.size && s.tools.some((t) => t === '@smoke' || t === '@all' || tools.has(t))) continue;
      named.push(name);
    }
  }
  let scope;
  if (full) scope = FULL;
  else if (ctx.ids.every((id) => tools.has(id))) { scope = FULL; why.push(['(all)', 'the changes name every tool: full']); }
  else {
    scope = tools.size ? 'tools:' + ctx.ids.filter((id) => tools.has(id)).join(',') : PAGES;
    if (named.length) scope += ';sections:' + named.join(',');
  }
  return { scope, why };
}
// an E2E_SCOPE value -> { full, pages, tools: [ids], sections: [names] } (null when it is not in that form)
export function parseScope(scope) {
  if (scope === 'full') return { full: true, tools: [], sections: [] };
  const m = /^(pages|tools:([a-z0-9-]+(?:,[a-z0-9-]+)*))(?:;sections:([a-z0-9-]+(?:,[a-z0-9-]+)*))?$/.exec(scope || '');
  if (!m) return null;
  return { full: false, tools: m[2] ? m[2].split(',') : [], sections: m[3] ? m[3].split(',') : [] };
}
// whether a SECTIONS entry runs under a parsed scope (the same rule as e2e.cjs)
export function picks(section, sc) {
  return sc.full || section.tools.includes('@pages') || sc.sections.includes(section.name)
    || (sc.tools.length > 0 && section.tools.some((t) => t === '@smoke' || t === '@all' || sc.tools.includes(t)));
}
// ---------- a part run (2026-12-13): a builder on a branch runs one section or a few, never a gate ----------
//   E2E_SCOPE=only:<section>,<section>[;tools:<id>,<id>]
// runs just those sections (in table order), plus the sections they read state from (PART_PREP). Without ;tools: the
// per-tool loops inside them run every tool, as in full; with it, only those tools. parseScope() does not read this form,
// so `record` refuses it, `decide` cannot print it (its output is checked with parseScope) and deploy.sh's pattern
// (stage c) does not match it; e2e.cjs ends such a run with "E2E PART OK (only: …) — not a gate", never "E2E OK".
// a section -> the sections that must run before it in the same process (what they leave behind, read by it). Keep in
// step with tests/e2e-jobs.cjs TOGETHER (scope.test.mjs compares them)
export const PART_PREP = { 'page-checklist': ['site-builds'] };
export function parsePartScope(scope) {
  const m = /^only:([a-z0-9-]+(?:,[a-z0-9-]+)*)(?:;tools:([a-z0-9-]+(?:,[a-z0-9-]+)*))?$/.exec(scope || '');
  if (!m) return null;
  return { part: true, sections: m[1].split(','), tools: m[2] ? m[2].split(',') : [] };
}
// the sections a part run takes from the table ([{ name }] in order): { picked: names in table order, prep: names added
// for PART_PREP, unknown: asked names not in the table, badTools: ;tools: ids not in `ids` (when given) }
export function partPicks(table, ps, ids = null) {
  const names = table.map((s) => s.name), want = new Set(ps.sections), prep = [];
  const unknown = ps.sections.filter((n) => !names.includes(n));
  for (let grew = true; grew;) {
    grew = false;
    for (const n of [...want]) for (const p of PART_PREP[n] || []) if (!want.has(p)) { want.add(p); prep.push(p); grew = true; }
  }
  return { picked: names.filter((n) => want.has(n)), prep, unknown, badTools: ids ? ps.tools.filter((t) => !ids.includes(t)) : [] };
}
// what decide may print: a scope of the gate forms (full | pages | tools:…[;sections:…]), never a part run (only:)
export function gateScope(scope) {
  if (parsePartScope(scope) || !parseScope(scope)) throw new Error(`decide: ${scope} is not a gate scope`);
  return scope;
}
// a part run's plan, or why it cannot start (unknown names; the known sections listed): e2e.cjs and e2e-jobs.cjs check it
// before the server, the browser and the test files
export function partPlan(scope, table, ids) {
  const ps = parsePartScope(scope), known = `\nsections: ${table.map((s) => s.name).join(' ')}`;
  if (!ps) return { error: `E2E_SCOPE=${scope}: use only:<section>,<section> with names from SECTIONS, optionally ;tools:<id>,<id> with ids from tools.mjs${known}` };
  const pp = partPicks(table, ps, ids);
  if (pp.unknown.length || pp.badTools.length) return { error: `E2E_SCOPE=${scope}:${pp.unknown.length ? ` not sections: ${pp.unknown.join(', ')};` : ''}${pp.badTools.length ? ` not tools of tools.mjs: ${pp.badTools.join(', ')};` : ''} nothing run${known}` };
  return { ...ps, ...pp };
}
// the last line of a passed part run (never "E2E OK": deploy.sh and passedFullLog look for that line)
export function partOkLine(plan) {
  return `E2E PART OK (only: ${plan.sections.join(',')}${plan.prep.length ? ` + ${plan.prep.join(',')} before them` : ''}${plan.tools.length ? `; tools: ${plan.tools.join(',')}` : ''}) — not a gate`;
}

// (kept for the last few texts: scope.test.mjs and a deploy's rules read the same e2e.cjs many times)
const infoCache = new Map();
function sectionInfo(text) {
  if (!text) return { sections: [], fns: [], lines: [], toolTests: new Map(), text: '' };
  if (infoCache.has(text)) return infoCache.get(text);
  const info = { sections: sectionsOf(text), fns: functionsOf(text), lines: text.split('\n'), toolTests: toolTestLinesOf(text), text };
  if (infoCache.size >= 4) infoCache.delete(infoCache.keys().next().value);
  infoCache.set(text, info);
  return info;
}

// ---------- e2e.cjs: who reads a name, followed through its declarations (2026-12-20) ----------
// Two kinds of line outside the sections came back in deploy after deploy as the reason for a full run (2026-12-20 count
// over 31 deploys and 60 commits): a tool's own TOOL_TESTS line edited (an existing tool; 6 commits, deploy 16a87c0) and a
// constant at the top that only sections read (TOC_WIDE, 2 commits). Both are data read by name, so their readers can be
// found by name: the sections whose code (function body or SECTIONS line) names the constant, or names something declared
// from it, followed to the end (DEV and toolFile are built from TOOL_TESTS; tool() calls toolSetup, which reads it).
//   Declarations followed: const / let / var at any depth outside the functions of functionsOf (all the lines of a
//   statement that runs on over several lines: deeper brackets, or a line starting with . ? : + - * / & |), a function or
//   class declared there, and the helpers of functionsOf that are not sections (their whole body). A statement there that
//   writes to a name (x = …, x.y = …, x[k] = …, x.push / set / add / unshift / splice / assign(…), Object.assign(x, …)) and
//   names a followed name makes that name followed too. Any other statement there runs in every scope (the top of the
//   file, the main block, the run loop), so it is no reader that a scope can leave out.
//   Test files: a file of tests/ whose code names a followed name's file (e.g. tool-tests.mjs, which reads TOOL_TESTS from
//   this file's text) is followed by its file name, as refScope follows helpers.
// Not followed (the limit of a name search, as for refScope): a value handed to a function that keeps it somewhere else
// (a closure, a property of an argument) and read there later; a name built at run time. The daily full run
// (e2e-full.sh) runs every section apart from deploys.
// Returns { full: why } or { secs: [sections that read it] }.
const IDENT = /^[A-Za-z_$][\w$]*$/;
const nameRe2 = (w) => (IDENT.test(w) ? new RegExp(`(?<![\\w$])${escRe(w)}(?![\\w$])`) : new RegExp(`(^|[^A-Za-z0-9_.-])${escRe(w)}($|[^A-Za-z0-9_-])`));
const WRITES = /([A-Za-z_$][\w$]*)(?:\s*(?:\.[A-Za-z_$][\w$]*|\[[^\]\n]*\]))*\s*(?:[-+*\/%&|^]|\*\*|\|\||&&|\?\?|<<|>>>?)?=(?![=>])|([A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)*\.(?:push|set|add|unshift|splice|assign|fill|sort|reverse|copyWithin)\(|Object\.assign\(\s*([A-Za-z_$][\w$]*)/g;
function statementsOf(info) {
  if (info.stmts !== undefined) return info.stmts;
  const br = bracketsOf(info.text);
  if (!br.ok) return (info.stmts = null);
  const lines = info.lines, offs = [0];
  for (let k = 0; k < lines.length; k++) offs.push(offs[k] + lines[k].length + 1);
  // the bracket depth at each line's start, and whether it starts in code (not in a template's text or a /* */ comment)
  const ev = [];
  for (const [a, b] of br.close) { ev.push([a + 1, 1]); ev.push([b + 1, -1]); }
  ev.sort((x, y) => x[0] - y[0]);
  const depth = [], inCode = [];
  let e = 0, d = 0, s = 0;
  const skips = [...br.skips].sort((x, y) => x[0] - y[0]);
  for (let k = 0; k < lines.length; k++) {
    while (e < ev.length && ev[e][0] <= offs[k]) d += ev[e++][1];
    depth.push(d);
    while (s < skips.length && skips[s][1] <= offs[k]) s++;
    inCode.push(!(s < skips.length && skips[s][0] <= offs[k]));
  }
  info.depth = depth;
  const inFn = (ln) => info.fns.some((f) => f.start <= ln && ln <= f.end && f.end > f.start) || info.fns.some((f) => f.start === ln);
  const isSecLine = new Set(info.sections.map((x) => x.line));
  const cut = (l) => { const c = commentAt(l); return (c < 0 ? l : l.slice(0, c)).trim(); };
  const out = [];
  for (let k = 0; k < lines.length; k++) {
    const ln = k + 1, t = cut(lines[k]);
    // (a line of the section table is its section's, sectionAt: sectionsOf allows no other line between the markers)
    if (!t || !inCode[k] || inFn(ln) || isSecLine.has(ln) || /^[\])}]+[,;)]*$/.test(t)) continue;
    const writesOf = (txt) => { const ns = []; for (const w of txt.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''").matchAll(WRITES)) { const x = w[1] || w[2] || w[3]; if (x && !/^(?:const|let|var|return|if|for|while|this)$/.test(x)) ns.push(x); } return ns; };
    const decl = /^(?:export\s+)?(?:const|let|var|async\s+function|function|class)\b/.test(t);
    // a line that opens a block or a function given as a value ((async () => {, for (…) {, JOBS.main({) and writes no
    // name: alone (its inside is read line by line); the names its head declares (for (const [id, t] of …)) go with it
    let j = k, block = null;
    if (!decl && /\{$/.test(t) && !writesOf(t).length) {
      // the block it opens (to the } that closes its last {): what the block writes goes with this line's names
      const ci = commentAt(lines[k]), open = offs[k] + (ci < 0 ? lines[k] : lines[k].slice(0, ci)).trimEnd().length - 1;
      const e = br.close.get(open);
      if (e === undefined) return (info.stmts = null);
      let bl = k; while (bl + 1 < lines.length && offs[bl + 1] <= e) bl++;
      block = code(lines.slice(k + 1, bl + 1).join('\n'));
    } else {
      // the lines of this statement: deeper ones after it, ones that go on with an operator, or (a line that ends in none
      // of ; { } ,) more indented ones
      const ind = (x) => x.search(/\S/);
      while (j + 1 < lines.length && (depth[j + 1] > depth[k] || !inCode[j + 1]
        || (/^[.?:+\-*\/&|]/.test(lines[j + 1].trim()) && !/^\/\//.test(lines[j + 1].trim()))
        || (lines[j + 1].trim() && !/[;{},]$/.test(cut(lines[j])) && ind(lines[j + 1]) > ind(lines[k])))) j++;
    }
    const text = code(lines.slice(k, j + 1).join('\n'));
    // the names this statement binds: a declaration's own names (not the locals of a function it holds), the names a
    // block's head declares (for (const [id, t] of …)), a function's or class's name; and, read below, the names it writes
    const names = new Set();
    { const m = /^(?:export\s+)?(?:const|let|var)\s+(\{[^}]*\}|\[[^\]]*\]|[A-Za-z_$][\w$]*)/.exec(t); if (m) for (const x of m[1].match(/[A-Za-z_$][\w$]*/g) || []) if (!/^(?:const|let|var)$/.test(x)) names.add(x); }
    { const m = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^class\s+([A-Za-z_$][\w$]*)/.exec(t); if (m) names.add(m[1] || m[2]); }
    out.push({ start: ln, end: j + 1, text, names: [...names], writes: decl ? [] : writesOf(block === null ? text : text + '\n' + block) });
    k = j;
  }
  // a statement that is no declaration makes followed only the names it writes that are bound outside the functions
  // (x = …, MAP[id] = …, list.push(…)); a local of a function it holds (pg, l, i) is no such name
  const bound = new Set([...out.flatMap((x) => x.names), ...info.fns.map((f) => f.name)]);
  for (const x of out) for (const w of x.writes) if (bound.has(w) && !x.names.includes(w)) x.names.push(w);
  return (info.stmts = out);
}
export function readersOf(seeds, info, ctx) {
  const stmts = statementsOf(info);
  if (!stmts) return { full: 'tests/e2e.cjs: its brackets could not be matched' };
  { const u = info.fns.find((f) => f.unknown); if (u) return { full: `tests/e2e.cjs: where ${u.name}() ends is not sure` }; }
  const W = new Set(seeds), test = (t) => [...W].some((w) => nameRe2(w).test(t));
  // test files that name a followed file or name (their own names are followed too), and other files of the site
  const tests = ctx.headFiles.filter((f) => /^tests\/.*\.(m?js|cjs)$/.test(f) && !['tests/e2e.cjs', 'tests/scope.mjs', 'tests/scope.test.mjs'].includes(f));
  const helpers = info.fns.filter((f) => !info.sections.some((x) => x.fn === f.name));
  const body = (f) => code(info.lines.slice(f.start - 1, f.end).join('\n'));
  for (let grew = true; grew;) {
    grew = false;
    const add = (x) => { if (!W.has(x)) { W.add(x); grew = true; } };
    for (const st of stmts) if (st.names.some((x) => !W.has(x)) && test(st.text)) st.names.forEach(add);
    for (const f of helpers) if (!W.has(f.name) && test(body(f))) add(f.name);
    // another file sees no name of e2e.cjs but the seeds (read from its text, as tests/tool-tests.mjs reads TOOL_TESTS)
    // and the test files followed so far (by their file names)
    const outer = [...W].filter((w) => seeds.includes(w) || /\.(m?js|cjs)$/.test(w));
    for (const f of tests) { const b = path.posix.basename(f); if (!W.has(b) && outer.some((w) => nameRe2(w).test(code(ctx.headText(f) || '')))) add(b); }
  }
  const outer = [...W].filter((w) => seeds.includes(w) || /\.(m?js|cjs)$/.test(w));
  const other = ctx.headFiles.find((f) => (f === 'build.mjs' || /^src\/.*\.(m?js|cjs)$/.test(f)) && outer.some((w) => nameRe2(w).test(code(ctx.headText(f) || ''))));
  if (other) return { full: `${other} names ${outer.filter((w) => nameRe2(w).test(code(ctx.headText(other) || ''))).slice(0, 2).join(', ')}` };
  // A section's function that declares a followed name itself, at the top of its own body (const DEV = path.join(…) in
  // the crop, location, dates, heic and ZIP name sections), reads its own: in JavaScript that declaration holds for the
  // whole body (the outer one is not reachable there), so the name does not count in that function
  const own = (f) => {
    const d = info.depth[f.start];                                               // the depth of the body's first line
    const got = new Set();
    for (let ln = f.start + 1; ln < f.end; ln++) {
      if (info.depth[ln - 1] !== d) continue;
      // const a = …, b = …; : the names before each = at the line's own bracket level (what brackets hold taken out)
      const c0 = commentAt(info.lines[ln - 1]), line = (c0 < 0 ? info.lines[ln - 1] : info.lines[ln - 1].slice(0, c0)).trim();
      const m = /^(?:const|let)\s+(.*);$/.exec(line);
      if (!m) continue;
      let flat = m[1].replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''"), prev;
      do { prev = flat; flat = flat.replace(/\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/g, '0'); } while (flat !== prev);
      for (const piece of flat.split(',')) { const x = /^\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/.exec(piece); if (x && W.has(x[1])) got.add(x[1]); }
    }
    return got;
  };
  const reads = (f) => { const o = own(f); return [...W].some((w) => !o.has(w) && nameRe2(w).test(body(f))); };
  const secs = info.sections.filter((x) => test(info.lines[x.line - 1].replace(/\s+\/\/.*$/, '')) || (x.fn && info.fns.some((f) => f.name === x.fn && f.end > f.start && reads(f))));
  return { secs, followed: [...W] };
}
// what a scope needs to run those readers on top of `ids` (tools of the scope): the sections that would not run anyway
function readersScope(r, ids) {
  if (r.full) return 'full';
  // an '@smoke' / '@all' section runs its per-tool loops only for the scope's tools (e2e.cjs runsTool): with no tool of
  // its own, a change it reads reaches every tool's run there
  if (!ids.length && r.secs.some((x) => !x.tools.includes('@pages') && x.tools.some((t) => t === '@smoke' || t === '@all'))) return 'full';
  const named = r.secs.filter((x) => !x.tools.includes('@pages') && !(ids.length && x.tools.some((t) => t === '@smoke' || t === '@all' || ids.includes(t))));
  if (named.length) return { tools: [...ids], sections: named.map((x) => x.name) };
  return ids.length ? [...ids] : 'pages';
}
// a whole TOOL_TESTS line of an existing tool, edited (the same id on both sides, line for line, data only: names only as
// keys, no +, no ${…}): that tool, plus the sections that read the table by name and would not run with it
const dataOnlyLine = (line) => {
  const c = commentAt(line), t = tokensOf((c < 0 ? line : line.slice(0, c)).trim());
  return t.length > 0 && !t.includes('+') && t.every((x, i) => !IDENT.test(x) || t[i + 1] === ':') && !t.some((x) => x.startsWith('`') && x.includes('${'));
};
function toolTestsEdit(h, head, base, ctx) {
  if (!h.oldCount || h.oldCount !== h.newCount || !ctx) return null;
  const ids = [];
  for (let k = 0; k < h.oldCount; k++) {
    const a = base.toolTests.get(h.oldStart + k), b = head.toolTests.get(h.newStart + k);
    if (!a || a !== b || !ctx.ids.includes(a) || !dataOnlyLine(base.lines[h.oldStart + k - 1]) || !dataOnlyLine(head.lines[h.newStart + k - 1])) return null;
    ids.push(a);
  }
  return readersScope(readersOf(['TOOL_TESTS'], head, ctx), ids);
}
// a constant outside every function, declared on one line and the same name on both sides, whose value is data (strings,
// numbers, brackets, keys; names only as keys, no +, no ${…}): the sections that read it by name (TOC_WIDE)
function constEdit(h, head, base, ctx) {
  if (h.oldCount !== 1 || h.newCount !== 1 || !ctx) return null;
  const re = /^(\s*)const ([A-Za-z_$][\w$]*) = (.+);$/, cutc = (l) => { const c = commentAt(l); return (c < 0 ? l : l.slice(0, c)).trimEnd(); };
  const a = re.exec(cutc(base.lines[h.oldStart - 1])), b = re.exec(cutc(head.lines[h.newStart - 1]));
  if (!a || !b || a[1] !== b[1] || a[2] !== b[2]) return null;
  for (const [info, ln, m] of [[base, h.oldStart, a], [head, h.newStart, b]]) {
    if (fnAt(info, ln) || info.fns.some((f) => f.start === ln) || info.sections.some((x) => x.line === ln) || info.toolTests.has(ln)) return null;
    const br = bracketsOf(m[3]); if (!br.ok || !dataOnlyLine(m[3])) return null;
  }
  // the name must not be written again anywhere (one declaration, no assignment: the value read is this line's)
  if ((head.text.match(new RegExp(`(?<![\\w$.])${escRe(b[2])}\\s*(?:\\.[\\w$]+|\\[[^\\]\\n]*\\])*\\s*(?:[-+*\\/%&|^]|\\|\\||&&|\\?\\?)?=(?![=>])`, 'g')) || []).length !== 1) return null;
  return readersScope(readersOf([b[2]], head, ctx), []);
}
// the lines of e2e.cjs's TOOL_TESTS table that are one whole entry each ("  '<id>': { … },", braces closed on the line,
// outside quoted strings): 1-based line -> id (2026-12-07). A path named on such a line is that tool's test data: the
// table is read at the top (the samples every run makes), by '@pages' sections, and by the per-tool loops of '@smoke' /
// '@all' sections, which run a tool only when it is in the scope (runsTool). A line in another form is not in the map
export function toolTestLinesOf(text) {
  const lines = text.split('\n'), out = new Map();
  const a = lines.findIndex((l) => l === 'const TOOL_TESTS = {');
  if (a < 0) return out;
  for (let i = a + 1; i < lines.length && lines[i] !== '};'; i++) {
    const m = /^  '([a-z0-9-]+)': \{/.exec(lines[i]);
    if (!m) continue;
    const ci = commentAt(lines[i]), body = (ci < 0 ? lines[i] : lines[i].slice(0, ci)).trimEnd();
    const bare = body.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''");
    // the entry's braces open at its first { and close only at the }, that ends the line (one entry, nothing after it)
    const rest = bare.slice(bare.indexOf('{'));
    let d = 0, closed = -1, bad = false;
    for (let k = 0; k < rest.length; k++) {
      const c = rest[k];
      if (c === '{' || c === '[') d++; else if (c === '}' || c === ']') d--;
      if (d < 0 || (closed >= 0 && c !== ',' && c.trim())) bad = true;
      if (d === 0 && closed < 0) closed = k;
    }
    if (!bad && d === 0 && closed === rest.length - 2 && rest.endsWith('},') && !/`/.test(body)) out.set(i + 1, m[1]);
  }
  return out;
}
// which scope runs a section (so a change to its code or its data is tested): '@pages' sections run in every scope ->
// pages; tool ids only -> those tools; '@smoke' / '@all' without '@pages' -> full (no single tool stands for them)
function sectionResult(s) {
  const marks = s.tools.filter((t) => t.startsWith('@')), ids = s.tools.filter((t) => !t.startsWith('@'));
  if (marks.includes('@pages')) return 'pages';
  if (!marks.length && ids.length) return ids;
  return 'full';
}
// the section a 1-based line of e2e.cjs belongs to: inside the body of a section's function or on its SECTIONS line
// (the innermost function that holds the line, 2026-12-20: koPagesChecks sits inside the lines of the wrapped run before
// it; the header line is not inside, the closing line is when it is only "}")
export function fnAt(info, line) {
  let best = null;
  for (const x of info.fns) {
    if (!(x.start < line && (line < x.end || (line === x.end && x.end > x.start && info.lines[x.end - 1].trim() === '}')))) continue;
    if (!best || x.start > best.start) best = x;
  }
  return best;
}
function sectionAt(info, line) {
  const s = info.sections.find((x) => x.line === line); if (s) return s;
  const fn = fnAt(info, line);
  return fn ? info.sections.find((x) => x.fn === fn.name) || null : null;
}
// text without whole-line comments (// … , # …, * …): a name only mentioned in a comment is not a use
const codeCache = new Map();
// A line starting with * is a comment only inside a /* … */ block (followed from its start to its end): elsewhere it is
// code going on from the line before (`2\n * (await import(…))`, 2026-12-10)
const uncomment = (t) => {
  let block = false;
  return t.split('\n').filter((l) => {
    if (block) { if (l.includes('*/')) block = false; return false; }
    if (/^\s*\/\*/.test(l)) { if (!l.slice(l.indexOf('/*') + 2).includes('*/')) block = true; return false; }
    return !/^\s*(\/\/|#)/.test(l);
  }).join('\n');
};
const code = (t) => { let c = codeCache.get(t); if (c === undefined) { c = uncomment(t); if (t.length > 200) codeCache.set(t, c); } return c; };
// results put together: full wins; else the tools and named sections of all; else pages when one is pages, else none
function merge(rs) {
  if (rs.includes('full')) return 'full';
  const tools = new Set(), sections = new Set();
  for (const r of rs) {
    if (Array.isArray(r)) r.forEach((t) => tools.add(t));
    else if (r && typeof r === 'object') { r.tools.forEach((t) => tools.add(t)); r.sections.forEach((x) => sections.add(x)); }
  }
  if (sections.size) return { tools: [...tools], sections: [...sections] };
  if (tools.size) return [...tools];
  return rs.includes('pages') ? 'pages' : 'none';
}
// the changed lines of e2e.cjs, on both sides of each hunk, must each be inside one section (by name, the same on both sides)
function e2eScope(ch, head, base, nw = { ids: [], files: [] }, ctx = null) {
  if (!ch.hunks || !ch.hunks.length) return 'full';
  const rs = [];
  for (const h of ch.hunks) {
    // only text naming the new tools inserted (TOOL_IDS, a per-tool list of an '@smoke' / '@all' section, …)
    if (nw.ids.length || nw.files.length) {
      const o = base.lines.slice(h.oldStart - 1, h.oldStart - 1 + h.oldCount).join('\n'), n = head.lines.slice(h.newStart - 1, h.newStart - 1 + h.newCount).join('\n');
      if (runsNameNew(insertedRuns(o, n), nw, { code: true, harness: base.lines.join('\n'), base: base.lines.join('\n') })) { rs.push(nw.ids.length ? [...nw.ids] : 'pages'); continue; }
    }
    // an existing tool's TOOL_TESTS line, or a data constant only sections read (2026-12-20): their readers by name
    { const r = toolTestsEdit(h, head, base, ctx) || constEdit(h, head, base, ctx); if (r && r !== 'full') { rs.push(r); continue; } }
    // lines only added, all inside one section of head (a new section's function): that section
    if (!h.oldCount && h.newCount) {
      const inFn = (l) => { const fn = head.fns.filter((x) => x.start <= l && l <= x.end).sort((a, b) => b.start - a.start)[0]; return fn ? head.sections.find((x) => x.fn === fn.name) || null : null; };
      const secs = Array.from({ length: h.newCount }, (_, k) => sectionAt(head, h.newStart + k) || inFn(h.newStart + k));
      if (secs.every((x) => x) && new Set(secs.map((x) => x.name)).size === 1) { rs.push(sectionResult(secs[0])); continue; }
    }
    for (const [info, start, count] of [[head, h.newStart, h.newCount], [base, h.oldStart, h.oldCount]]) {
      // count 0: lines were added or removed between line start and start + 1 (both must be in the same section)
      const at = count ? Array.from({ length: count }, (_, k) => start + k) : [start, start + 1];
      const secs = at.map((l) => sectionAt(info, l));
      if (secs.some((s) => !s) || new Set(secs.map((s) => s.name)).size !== 1) return 'full';
      rs.push(sectionResult(secs[0]));
    }
  }
  return merge(rs);
}
// a folder or file name used by the tests: only inside sections naming tools -> those tools; used in e2e.cjs outside a
// section, in build.mjs or src/ -> full; used in another test helper or a research script -> where that file is used
// (followed the same way; one the tests never name -> opts.deep, full unless told otherwise); used nowhere -> `nowhere`.
// With `helper` a test helper's own file name (tests/x.mjs referenced as './x.mjs' or 'x.mjs'). opts.whole: only where
// the name is a whole folder (not followed by /<more>): a parent folder of test data. opts.skip(file): files not read as
// readers at this level (a guide folder's own scripts).
function refScope(needle, info, ctx, nowhere, helper = false, opts = {}) {
  const deep = opts.deep || 'full', seen = opts.seen || new Set([needle]);
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // opts.folder: the needle is a folder, so a dot right after it makes another name (indexnow.json is not indexnow/);
  // opts.re: the caller's own pattern for the needle (outsideScope: a folder as a path segment)
  const re = opts.re || (opts.whole ? new RegExp(`(^|[^A-Za-z0-9_.-])${esc}/?(?=$|[^A-Za-z0-9_./-])`) : new RegExp(`(^|[^A-Za-z0-9_.-])${esc}($|[^A-Za-z0-9_${opts.folder ? '.' : ''}-])`));
  const rs = [];
  // a line outside the sections: full, but a whole TOOL_TESTS entry of a tool is that tool's (toolTestLinesOf)
  info.lines.forEach((l, i) => {
    if (!re.test(code(l))) return;
    const s = sectionAt(info, i + 1), t = !s && info.toolTests && info.toolTests.get(i + 1);
    rs.push(s ? sectionResult(s) : t && ctx.ids.includes(t) ? [t] : 'full');
  });
  const others = ctx.headFiles.filter((f) => (f.startsWith('tests/') && f !== 'tests/e2e.cjs' && f !== 'tests/scope.mjs' && f !== 'tests/scope.test.mjs' && !(helper && f === 'tests/' + needle))
    || f === 'build.mjs' || /^src\/.*\.(m?js|cjs)$/.test(f) || /^research\/.*\.(m?js|cjs|py|sh)$/.test(f)).filter((f) => !(opts.skip && opts.skip(f)));
  for (const f of others) {
    if (!/\.(m?js|cjs|py|sh)$/.test(f) || !re.test(code(ctx.headText(f) || ''))) continue;
    if (f === 'build.mjs' || f.startsWith('src/')) { rs.push('full'); break; }
    { const m = /^research\/([a-z0-9-]+)\//.exec(f); if (m && ctx.ids.includes(m[1])) { rs.push([m[1]]); continue; } } // a tool's own research script: that tool
    // a file of tests/hostile-seeds/ (a seed or a helper of seeds): by who runs it (seedReaders), not by the folder's name,
    // which every tool's hostile declaration names (2026-12-10: a public sample reached tests/tool-tests.mjs, imported by
    // tests/hostile-seeds/limits.mjs, and the folder name made every tool with a seed)
    if (f.startsWith(SEED_DIR)) {
      if (seen.has(f)) continue;
      seen.add(f);
      rs.push(seedReaders(f, info, ctx, deep, seen));
      if (rs.at(-1) === 'full') break;
      continue;
    }
    const name = f.startsWith('tests/') ? f.split('/')[1] : f;   // a helper by its name under tests/, a research script by its path
    if (seen.has(name)) continue;
    seen.add(name);
    rs.push(refScope(name, info, ctx, deep, f.startsWith('tests/'), { deep, seen }));
    if (rs.at(-1) === 'full') break;
  }
  if (!rs.length) return nowhere;
  return merge(rs);
}
// ---------- bets/webtools/ outside the site: by who reads the path (2026-12-10) ----------
// The deploy route: deploy.sh and publish-engine.sh build, test and publish; e2e-full.sh runs the same build and e2e apart
// and records the full run the scope rules trust; after-deploy.sh runs after the live check. A change to one of them -> full.
export const DEPLOY_SCRIPTS = ['deploy.sh', 'publish-engine.sh', 'e2e-full.sh', 'after-deploy.sh'];
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// how a reader names a path of bets/webtools/ by its first part: a file (a name with a dot: process.py, checks.sh) as a
// word, as refScope reads test files; a folder (discovery, demand, process) only as a path segment: followed by a slash,
// after a slash (and not going on as a longer name: process.py, indexnow.json), or a whole quoted string (a path.join
// piece). A bare word is not a folder: `process.env`, `typeof process`, the word list `|discovery|` of the public copy check
export function outsideRe(top) {
  const e = escRe(top);
  if (top.includes('.')) return new RegExp(`(^|[^A-Za-z0-9_.-])${e}($|[^A-Za-z0-9_-])`);
  return new RegExp(`(^|[^A-Za-z0-9_.$-])${e}/|/${e}(?![A-Za-z0-9_.-])|(['"\`])${e}\\2`);
}
// Does the deploy route read a name (2026-12-10, from outsideScope; shared with the rules for files outside the e2e,
// 2026-12-19)? A deploy script that names it, the site's top-level scripts, scripts/ or wrangler.jsonc, the scripts of
// package.json, or a test file one of those deploy scripts runs that reaches the name (directly or through other test
// files, by file name). Returns the reason (full) or null. Unknown is a reason: deploy.sh or publish-engine.sh unreadable.
export function routeReader(re, top, ctx, W) {
  if (!ctx.headRepoText) return 'the deploy scripts cannot be read here';
  const scripts = [];
  for (const s of DEPLOY_SCRIPTS) {
    const t = ctx.headRepoText(W + s);
    if (t == null) { if (s === 'deploy.sh' || s === 'publish-engine.sh') return `${s} cannot be read`; continue; }
    if (re.test(code(t))) return `${s} names ${top}`;
    scripts.push([s, code(t)]);
  }
  const top0 = ctx.headFiles.find((f) => (/^[^/]+\.(m?js|cjs)$/.test(f) || /^scripts\/.*\.(m?js|cjs)$/.test(f) || f === 'wrangler.jsonc') && re.test(code(ctx.headText(f) || '')));
  if (top0) return `site ${top0} names ${top}`;
  { const t = ctx.headText('package.json');
    if (t != null) {
      let cmds; try { cmds = Object.values(JSON.parse(t).scripts || {}).join('\n'); } catch { return 'site package.json is not JSON'; }
      if (re.test(cmds)) return `site package.json scripts name ${top}`;
    } }
  const tests = ctx.headFiles.filter((f) => /^tests\/.*\.(m?js|cjs|py|sh)$/.test(f) && !['tests/scope.mjs', 'tests/scope.test.mjs', 'tests/e2e.cjs'].includes(f));
  const reach = new Set(tests.filter((f) => re.test(code(ctx.headText(f) || ''))));
  for (let grew = true; grew;) {
    grew = false;
    for (const f of tests) {
      if (reach.has(f)) continue;
      const t = code(ctx.headText(f) || '');
      if ([...reach].some((g) => new RegExp(`(^|[^A-Za-z0-9_.-])${escRe(path.posix.basename(g))}($|[^A-Za-z0-9_-])`).test(t))) { reach.add(f); grew = true; }
    }
  }
  for (const f of reach) {
    const b = new RegExp(`(^|[^A-Za-z0-9_.-])${escRe(path.posix.basename(f))}($|[^A-Za-z0-9_-])`);
    const s = scripts.find(([, t]) => b.test(t));
    if (s) return `${s[0]} runs ${f}, which reaches ${top}`;
  }
  return null;
}
// A path of bets/webtools/ outside the site that no other rule names: { r, why }. Readers are looked for by name (the
// first part of the path), as test data is (refScope): a deploy script that names it, or a test file such a script runs
// (tests/live-same.mjs, …, followed through the test files that name each other) -> full; build.mjs or src/ -> full;
// e2e.cjs outside a section -> full; inside sections, or through the helpers they run -> those sections; read by none -> none.
// Unknown stays full: a context that cannot read deploy.sh / publish-engine.sh or e2e.cjs
// Only kinds of path named here are read this way (unknown -> full stays): the scripts at the top of bets/webtools/
// (*.py, *.sh, *.mjs, *.cjs) and the folders of records kept beside the site (OUTSIDE_FOLDERS)
export const OUTSIDE_FOLDERS = ['discovery', 'demand', 'process', 'research-growth'];
// test files that read the tests folder itself (readdir, a walk): a name search cannot see what they read, so the rule
// for files outside the e2e (outsideE2E in scopeOf) holds only while each of them runs in '@pages' sections or in none
// (those run in every scope). scope.test.mjs checks both: the list holds every such reader it can find, each runs so.
export const TESTS_DIR_READERS = ['harness.test.mjs', 'tool-tests.mjs', 'run-maker.test.cjs', 'wait.test.cjs', 'tmp-root.test.cjs', 'regex-scan.test.mjs'];
// Reads by a name put together (2026-12-20, review of the rule for files outside the e2e): require( / import( /
// readFileSync( whose path is glued from pieces -- a string piece joined to another with no '/' between ('./zq-' + x,
// x + '.cjs', `./${n}.cjs`, ['zq', 'x'].join('-')), directly or through a variable assigned so in the same file. A name
// search cannot see what such a read reads. Each such read in tests/ or e2e.cjs is listed in GLUED_READS (file -> what it
// may read, as a RegExp over a site path, and why); outsideE2E keeps full for a name one of them may read, and for any
// name while a file holds a glued read that is not listed (scope.test.mjs fails then too). The list only shrinks.
export const GLUED_READS = {
  // n: how many glued reads the file holds now; may: the site paths they can read (null: only files the test itself
  // writes in a temporary folder)
  'e2e.cjs': { n: 8, may: /^(fixtures\/leftout-[^/]+\.pdf|src\/tools\/[^/]+\.js)$/, why: 'PDFs it writes in temporary folders (pdftoppm output, saved copies), the leftout-<case>.pdf samples it writes into fixtures/ at the start, src/tools/<id>.js for every tool, and one string that tests importsOf' },
  'source-static.test.mjs': { n: 3, may: /^src\/tools\/[^/]+\.js$/, why: 'src/tools/<id>.js for every tool; two strings that test importsOf / unwritten' },
  'head-text.mjs': { n: 1, may: /^content\/en\/[^/]+\.md$/, why: 'content/en/<id>.md for every tool' },
  'xlsx-date-system.mjs': { n: 2, may: /^(tests\/hostile-seeds\/[^/]+\.mjs|content\/en\/[^/]+\.md)$/, why: 'its own tool\'s seed file and page (ID)' },
  'png-wasm.mjs': { n: 2, may: /^src\/png\/png-[^/]+\.wasm$/, why: 'the built src/png/png-<k>.wasm' },
  'notices.test.mjs': { n: 1, may: /^fonts\/liberation-fonts-[^/]+\/LiberationSans-[^/]+\.ttf$/, why: 'the Liberation Sans files the notices declaration names' },
  'crop-pdf.mjs': { n: 1, may: null, why: 'pdftoppm output in its temporary folder' },
  'pdf-grid.mjs': { n: 1, may: null, why: 'pdftoppm output in its temporary folder' },
  'export-excel-comments.mjs': { n: 1, may: null, why: 'files it saves in its output folder' },
  'json-to-excel.mjs': { n: 2, may: null, why: 'files it writes in its temporary folder' },
  'machine-slots.cjs': { n: 1, may: null, why: 'slot files in the slot folder' },
  'page-numbers.mjs': { n: 3, may: null, why: 'files it saves in its temporary folder' },
  'pdf-comments-e2e.cjs': { n: 1, may: null, why: 'downloads it saves' },
  'raw-pcm.mjs': { n: 1, may: null, why: 'raw files it writes in its temporary folder' },
  'vcard.mjs': { n: 1, may: null, why: 'files it saves in its temporary folder' },
  'word-changes.mjs': { n: 2, may: null, why: 'files it saves in its output folder, big samples it makes in a temporary folder' },
  'xlsx-break.mjs': { n: 1, may: null, why: 'samples it makes in its temporary folder' },
  'xlsx-cfrules.mjs': { n: 1, may: null, why: 'samples it makes in its temporary folder' },
  'xlsx-validation.mjs': { n: 1, may: null, why: 'samples it makes in its temporary folder' },
};
// readdirSync calls in tests/ whose folder dirOf cannot tell (a function's parameter, a folder made at run time, the
// samples a maker writes), with what they read; none reads the tests folder or research/. The list only shrinks:
// scope.test.mjs holds it to exactly the files with such a call (TESTS_DIR_READERS aside), and outsideE2E keeps full
// while a file not listed here holds one.
const MADE_SAMPLES = 'the samples its maker writes (a temporary folder)';
export const READDIR_UNKNOWN = {
  'e2e.cjs': 'folders it makes (mkdtemp), the made samples (DEV), content/<lang>/<sub>, src/png/rust',
  'eml-e2e.cjs': MADE_SAMPLES, 'epub-e2e.cjs': MADE_SAMPLES, 'image-convert-e2e.cjs': MADE_SAMPLES, 'image-convert-heavy.cjs': MADE_SAMPLES, 'epub-heavy.cjs': MADE_SAMPLES, 'json-to-excel-e2e.cjs': MADE_SAMPLES,
  'mkv-e2e.cjs': MADE_SAMPLES, 'mkv-heavy.cjs': MADE_SAMPLES, 'pdf-forms-e2e.cjs': MADE_SAMPLES, 'pdf-search-heavy.cjs': MADE_SAMPLES,
  'pdf-text-heavy.cjs': MADE_SAMPLES, 'vcs-to-ics-e2e.cjs': MADE_SAMPLES, 'xml-to-excel-e2e.cjs': MADE_SAMPLES,
  'mkv-head.mjs': 'the samples folder (MKV_SAMPLES or a temporary folder)',
  'hwp-read.mjs': '../fixtures/public-samples/hwp and HWP_SAMPLES folders',
  'json-to-excel.mjs': 'node_modules folders (the reference library)',
  'live-same.mjs': 'dist/ (a walk)',
  'machine-slots.cjs': 'the slot folder', 'machine-slots.test.cjs': 'the slot folder it is given',
  'md-inline.test.mjs': 'content/ (a walk)',
  'privacy-hosts.test.mjs': 'src/ (a walk)',
  'rename-photos.mjs': '../fixtures/public-samples/<set>',
  'run-maker.cjs': 'an output folder it clears',
  'safe-out.mjs': 'src/ (a walk)',
  'search-out.test.mjs': 'the built site it is given (--dist)',
  'tiff-e2e.cjs': 'folders it makes (mkdtemp)',
  'tmp-root.cjs': 'the system temporary folder',
  'word-changes.mjs': 'an app\'s Contents/Resources (a walk)',
  'xlsx-break.mjs': '../fixtures/public-samples/xlsx-*', 'xlsx-cfrules.mjs': '../fixtures/public-samples/xlsx-*',
  'xlsx-hyperlinks.mjs': '../fixtures/public-samples/xlsx-*', 'xlsx-validation.mjs': '../fixtures/public-samples/xlsx-*',
};
// What the name search cannot see in the test files (glued reads, folder reads), for outsideE2E: the reasons a name
// must stay full, or [] when none ('tests/…' paths; p: the changed site path)
const hiddenCache = new Map();   // file -> { t, gl, rd } (a file's text decides both; another text is read again)
const hiddenOf = (t, g) => {
  let h = hiddenCache.get(g);
  if (!h || h.t !== t) { h = { t, gl: gluedReads(t), rd: /readdirSync/.test(t) ? readdirsOf(t, g) : [] }; hiddenCache.set(g, h); }
  return h;
};
export function hiddenReaders(ctx, p) {
  const why = [];
  for (const g of ctx.headFiles) {
    if (!/^tests\/.*\.(m?js|cjs)$/.test(g) || /^tests\/scope(\.test)?\.mjs$/.test(g)) continue;
    const t = ctx.headText(g) || '', name = g.slice('tests/'.length), h = hiddenOf(t, g);
    const gl = h.gl, e = GLUED_READS[name];
    if (gl.length && (!e || gl.length > e.n)) why.push(`${g} reads by a name put together (${gl[0].call}(${gl[0].arg})), not in GLUED_READS`);
    else if (gl.length && e && e.may && e.may.test(p)) why.push(`${g} may read ${p} by a name put together`);
    if (TESTS_DIR_READERS.includes(name)) continue;
    for (const r of h.rd) {
      if (r.dir === null) { if (!(name in READDIR_UNKNOWN)) why.push(`${g} reads a folder it names by readdirSync(${r.arg}), unknown, not in READDIR_UNKNOWN`); }
      else if (r.dir !== 'TMP' && (r.dir === '' || p.startsWith(r.dir + '/'))) why.push(`${g} reads ${r.dir || 'the site'} by readdirSync`);
    }
  }
  return why;
}
const NAME_CH = /[A-Za-z0-9_.-]/;
function argEnd(t, i, stmt = false) {
  let depth = 0, q = null;
  for (; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth === 0) return i; depth--; }
    else if (depth === 0 && (c === ',' || (stmt && (c === ';' || c === '\n')))) return i;
  }
  return i;
}
// is an expression a name glued from pieces (see above)?
export function isGlued(arg) {
  // a string piece and '+' with a name character at the joint: 'zq-' + x, x + '.cjs' (not DIR + '/' + f)
  if (/(['"`])(?:(?!\1)[^\\\n]|\\.)*[A-Za-z0-9_.-]\1\s*\+/.test(arg)) return true;
  if (/\+\s*(['"`])[A-Za-z0-9_.-]/.test(arg)) return true;
  // a template whose ${} touches a name character: `./${n}.cjs` (not `${ROOT}/x.cjs`)
  for (const m of arg.matchAll(/`(?:[^`\\]|\\.)*`/g)) {
    const s = m[0];
    for (const x of s.matchAll(/\$\{/g)) {
      const before = s[x.index - 1]; let i = x.index + 2, depth = 1;
      for (; i < s.length && depth; i++) { if (s[i] === '{') depth++; else if (s[i] === '}') depth--; }
      if ((before && NAME_CH.test(before)) || NAME_CH.test(s[i] || '')) return true;
    }
  }
  // pieces of an array joined into one name: ['zq', 'x'].join('-') (not path.join, not .join('/'))
  if (/\]\s*\.join\(\s*(?:\)|(['"`])(?!\/\1)[^'"`]*\1\s*\))/.test(arg)) return true;
  return false;
}
// the glued reads of a script's text: [{ call, arg }]
export function gluedReads(text) {
  const t = code(text), out = [];
  for (const m of t.matchAll(/(?<![A-Za-z0-9_$])(require|import|readFileSync)\s*\(/g)) {
    const s = m.index + m[0].length, arg = t.slice(s, argEnd(t, s)).trim();
    let glued = isGlued(arg);
    // a bare variable: the expression it is declared with in this file (const/let/var x = ...)
    if (!glued && /^[A-Za-z_$][\w$]*$/.test(arg)) {
      for (const a of t.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${escRe(arg)}\\s*=(?!=)\\s*`, 'g'))) {
        const b = a.index + a[0].length;
        if (isGlued(t.slice(b, argEnd(t, b, true)))) { glued = true; break; }
      }
    }
    if (glued) out.push({ call: m[1], arg: arg.replace(/\s+/g, ' ').slice(0, 120) });
  }
  return out;
}
// The folder a path expression of a script names, as a site path ('' = the site, 'tests', '../fixtures/x'), 'TMP' for a
// temporary folder, or null (unknown): string pieces, __dirname and the folder of import.meta.url, path.join / resolve,
// and names declared in the same file (const/let/var x = …, followed; a name declared more than once to different
// folders: 'tests' if one of them is, else unknown). (2026-12-20: readdirSync(DIR), readdirSync(TESTS),
// readdirSync(path.join(ROOT, 'tests'), {…}) were not seen as reads of the tests folder.)
export function dirOf(expr, text, file, depth = 0) {
  const e = expr.trim(), here = path.posix.dirname(file);
  if (depth > 16) return null;
  let m;
  if ((m = /^(['"])((?:(?!\1)[^\\])*)\1$/.exec(e)) || (m = /^(`)([^`$\\]*)`$/.exec(e))) return m[2];
  if (e === '__dirname' || /^(?:path\.)?dirname\(\s*(?:fileURLToPath|url\.fileURLToPath)\(\s*import\.meta\.url\s*\)\s*\)$/.test(e)
    || /^(?:fileURLToPath|url\.fileURLToPath)\(\s*new URL\(\s*(['"])\.\/?\1\s*,\s*import\.meta\.url\s*\)\s*\)$/.test(e)
    || /^(?:path\.)?dirname\(\s*new URL\(\s*import\.meta\.url\s*\)\.pathname\s*\)$/.test(e)) return here;
  if (/^(?:os\.)?tmpdir\(\)$|^(?:fs\.)?mkdtempSync\(/.test(e)) return 'TMP';
  // an environment value with a default (process.env.X || path): the default, the folder of a normal run
  if ((m = /^process\.env\.\w+\s*\|\|\s*([\s\S]+)$/.exec(e))) return dirOf(m[1], text, file, depth + 1);
  if ((m = /^(?:path\.)?(?:join|resolve)\(([\s\S]*)\)$/.exec(e))) {
    const parts = []; let s = 0;
    for (;;) {
      const i = argEnd(m[1], s); parts.push(m[1].slice(s, i));
      if (i >= m[1].length) break;
      if (m[1][i] !== ',') return null;            // a ')' of its own: path.join(a).x(b) is not one call
      s = i + 1;
    }
    const got = parts.filter((x) => x.trim()).map((x) => dirOf(x, text, file, depth + 1));
    if (got.some((x) => x == null)) return null;
    if (got[0] === 'TMP' || got.slice(1).includes('TMP')) return 'TMP';
    const j = path.posix.normalize(path.posix.join(...got.map((x) => x || '.')));
    return j === '.' ? '' : j.replace(/\/$/, '');
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const seen = new Set();
    for (const a of text.matchAll(new RegExp(`(?:(?<![\\w$.])(?:const|let|var)\\s+|,\\s*)${escRe(e)}\\s*=(?![=>])\\s*`, 'g'))) {
      const b = a.index + a[0].length; seen.add(dirOf(text.slice(b, argEnd(text, b, true)), text, file, depth + 1));
    }
    if (seen.has('tests')) return 'tests';
    return seen.size === 1 ? [...seen][0] : null;
  }
  return null;
}
// the readdirSync calls of a script: [{ arg, dir }] (dir: dirOf, null when unknown)
export function readdirsOf(text, file) {
  const t = code(text), out = [];
  for (const m of t.matchAll(/(?<![A-Za-z0-9_$])readdirSync\s*\(/g)) {
    const s = m.index + m[0].length, arg = t.slice(s, argEnd(t, s)).trim();
    out.push({ arg: arg.replace(/\s+/g, ' ').slice(0, 120), dir: dirOf(arg, t, file) });
  }
  return out;
}
export function outsideScope(r, ctx, W, e2eHead) {
  if (DEPLOY_SCRIPTS.includes(r)) return { r: 'full', why: `${r} is a deploy script` };
  if (!/^[^/]+\.(py|sh|mjs|cjs)$/.test(r) && !OUTSIDE_FOLDERS.some((d) => r.startsWith(d + '/'))) return { r: 'full', why: `${r.split('/')[0]} is not a known kind of path` };
  const top = r.split('/')[0], re = outsideRe(top);
  const route = routeReader(re, top, ctx, W);
  if (route) return { r: 'full', why: route };
  const info = e2eHead();
  if (!info) return { r: 'full', why: 'tests/e2e.cjs has no readable section table' };
  const got = refScope(top, info, ctx, 'none', false, { re, deep: 'none' });
  return { r: got, why: got === 'full' ? `${top} is read by build.mjs, src/ or e2e.cjs outside a section` : '' };
}
// a hostile seed file (tests/hostile-seeds/<name>.mjs): its own tool when <name> is one, plus the tools whose seed files
// import it (followed through imports between seed files, at head and at base, so a file taken out still names its
// importers); 'full' when that gives no tool. tests/hostile.mjs loads every seed through the TOOL_TESTS declarations and
// runs in every scope (section tool-harness, '@pages'). Another file that names it (in code, not in a comment) adds its
// own scope (2026-12-10; before: full): a test file -> the sections that run it (refScope: tests/vcard.mjs -> the
// section of vcf-to-excel), a TOOL_TESTS line -> that tool, an e2e section -> that section; build.mjs, src/, e2e.cjs
// outside a section, a test file no test runs, any other file of the site, or no readable e2e.cjs -> full
export function seedScope(f, ctx, e2eHead = () => null) {
  const dir = 'tests/hostile-seeds/', owners = new Set(), seen = new Set();
  const files = [...new Set([...ctx.headFiles, ...(ctx.baseFiles || [])])].filter((g) => g.startsWith(dir) && g.endsWith('.mjs'));
  const base = path.posix.basename(f), needle = 'hostile-seeds/' + base;
  const re = new RegExp(`(^|[^A-Za-z0-9_.-])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-])`);
  const outside = ctx.headFiles.filter((g) => /\.(m?js|cjs)$/.test(g) && !g.startsWith(dir) && !['tests/hostile.mjs', 'tests/scope.mjs', 'tests/scope.test.mjs'].includes(g)
    && re.test(code(ctx.headText(g) || '')));
  let readers = 'none';
  if (outside.length) {
    // the files refScope follows: tests/, build.mjs, src/, research scripts; anything else that names it -> full
    if (outside.some((g) => !(g.startsWith('tests/') || g === 'build.mjs' || g.startsWith('src/') || /^research\/.*\.(m?js|cjs)$/.test(g)))) return 'full';
    const info = e2eHead();
    if (!info) return 'full';
    readers = refScope(needle, info, ctx, 'none', false, { deep: 'full' });
    if (readers === 'full') return 'full';
  }
  const walk = (file) => {
    if (seen.has(file)) return; seen.add(file);
    const id = path.posix.basename(file, '.mjs');
    if (ctx.ids.includes(id)) owners.add(id);
    const name = path.posix.basename(file), re = new RegExp(`from\\s*['"]\\./${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`);
    for (const g of files) if (g !== file && [ctx.headText(g), ctx.baseText ? ctx.baseText(g) : null].some((t) => t && re.test(t))) walk(g);
  };
  walk(f);
  if (!owners.size) return 'full';
  return merge([ctx.ids.filter((id) => owners.has(id)), readers]);
}
// Who runs a file of tests/hostile-seeds/ when it is reached as a helper (refScope: test data or a helper it names; not
// a change to the file itself, which seedScope takes). The seed files that import it (followed through imports between
// seed files) all run inside tests/hostile.mjs (section tool-harness, '@pages', every scope): that is 'pages'. On top,
// a file outside the folder that names one of them (in code) adds its scope: a test file -> where that test runs
// (refScope), build.mjs or src/ -> full, e2e.cjs inside a section -> that section, e2e.cjs outside the sections -> full,
// except a whole TOOL_TESTS line: there it is a tool's hostile declaration, read by tests/hostile.mjs. The owners rule of
// seedScope (a seed's tool) is for a change to the seed's own code; the tool's sections do not run the seed
export const SEED_DIR = 'tests/hostile-seeds/';
function seedReaders(f, info, ctx, deep, seen) {
  const inDir = ctx.headFiles.filter((g) => g.startsWith(SEED_DIR) && g.endsWith('.mjs'));
  const reach = new Set([f]);
  for (let grew = true; grew;) {
    grew = false;
    for (const g of inDir) {
      if (reach.has(g)) continue;
      const t = code(ctx.headText(g) || '');
      if ([...reach].some((r) => new RegExp(`['"]\\./${escRe(path.posix.basename(r))}['"]`).test(t))) { reach.add(g); grew = true; }
    }
  }
  const rs = ['pages'];
  for (const g of reach) {
    const needle = 'hostile-seeds/' + path.posix.basename(g);
    const re = new RegExp(`(^|[^A-Za-z0-9_.-])${escRe(needle)}($|[^A-Za-z0-9_-])`);
    info.lines.forEach((l, i) => {
      if (!re.test(code(l))) return;
      const s = sectionAt(info, i + 1);
      if (s) rs.push(sectionResult(s));
      else if (!(info.toolTests && info.toolTests.has(i + 1))) rs.push('full');
    });
    for (const h of ctx.headFiles) {
      if (h.startsWith(SEED_DIR) || ['tests/e2e.cjs', 'tests/hostile.mjs', 'tests/scope.mjs', 'tests/scope.test.mjs'].includes(h)) continue;
      if (!/\.(m?js|cjs)$/.test(h) || !re.test(code(ctx.headText(h) || ''))) continue;
      if (!h.startsWith('tests/')) return 'full';      // build.mjs, src/, a research script or any other file of the site
      const name = h.split('/')[1];
      if (seen.has(name)) continue;
      seen.add(name);
      rs.push(refScope(name, info, ctx, deep, true, { deep, seen }));
    }
    if (rs.includes('full')) return 'full';
  }
  return merge(rs);
}
// a shared script: the tools whose `uses` name it, plus the tools whose scripts reach it through others by name
function srcScope(f, ctx) {
  const owners = new Set(ctx.ids.filter((id) => (ctx.uses[id] || []).includes(f)));
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return true; seen.add(file);
    const base = path.posix.basename(file);
    const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), re = new RegExp(`(^|[^A-Za-z0-9_.-])${esc}($|[^A-Za-z0-9_-])`);
    let found = false;
    for (const g of ctx.headFiles) {
      if (g === file || !/^src\/.*\.(m?js|cjs)$/.test(g) || !re.test(code(ctx.headText(g) || ''))) continue;
      found = true;
      if (g === 'src/common.js' || g === 'src/nav.js') return false;
      const m = /^src\/tools\/([a-z0-9-]+)\.js$/.exec(g);
      if (m && ctx.ids.includes(m[1])) owners.add(m[1]); else if (!walk(g)) return false;
    }
    return found || owners.size > 0;
  };
  if (!walk(f) || !owners.size) return 'full';
  return ctx.ids.filter((id) => owners.has(id));
}

// ---------- git ----------
export function hunksOf(diff) {
  const out = {}; let cur = null;
  for (const l of diff.split('\n')) {
    let m;
    if ((m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l))) { cur = m[2]; out[cur] ||= []; continue; }
    if ((m = /^\+\+\+ b\/(.+)$/.exec(l))) { cur = m[1]; out[cur] ||= []; continue; }
    if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)) && cur) out[cur].push({ oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4] });
  }
  return out;
}
// changes between base and head (head null = the working tree, untracked files included), with a context to read files
export async function fromGit(base, head = null) {
  const repo = git(SITE, 'rev-parse', '--show-toplevel').trim();
  const site = path.relative(repo, SITE).split(path.sep).join('/');
  const range = head ? [base, head] : [base];
  const names = git(repo, 'diff', '--no-renames', '--name-only', ...range).split('\n').filter(Boolean);
  if (!head) names.push(...git(repo, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean));
  const lineFiles = [`${site}/tests/e2e.cjs`].filter((p) => names.includes(p));
  const hunks = lineFiles.length ? hunksOf(git(repo, 'diff', '--no-renames', '-U0', ...range, '--', ...lineFiles)) : {};
  const show = (ref, p) => { try { return ref ? gitQuiet(repo, 'show', `${ref}:${site}/${p}`) : fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { return null; } };
  // at a commit: names and sizes in one call (ls-tree -l: "<mode> <type> <sha> <size>\t<path>"; a submodule's size is -)
  const sizes = new Map();
  const headFiles = head ? git(repo, 'ls-tree', '-r', '-l', head, '--', site).split('\n').filter(Boolean).map((l) => {
    const tab = l.indexOf('\t'), p = l.slice(tab + 1).slice(site.length + 1), sz = l.slice(0, tab).trim().split(/\s+/)[3];
    if (/^\d+$/.test(sz)) sizes.set(p, +sz);
    return p;
  })
    : git(SITE, 'ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean);
  const cache = {};
  // the scripts the rules read (tests, src, research, build.mjs), all in one git call instead of one per file
  if (head) {
    const want = headFiles.filter((f) => f === 'build.mjs' || f === 'tools.mjs' || /^(tests|src|research)\/.*\.(m?js|cjs|py|sh)$/.test(f));
    const out = execFileSync('git', ['cat-file', '--batch'], { cwd: repo, input: want.map((f) => `${head}:${site}/${f}`).join('\n') + '\n', maxBuffer: 1 << 30 });
    let at = 0;
    for (const f of want) {
      const nl = out.indexOf(10, at), hdr = out.subarray(at, nl).toString();
      const m = / blob (\d+)$/.exec(hdr);
      if (!m) { at = nl + 1; continue; }                   // "<name> missing": read later with git show (null)
      cache[f] = out.subarray(nl + 1, nl + 1 + +m[1]).toString('utf8'); at = nl + 1 + +m[1] + 1;
    }
  }
  const headText = (p) => (p in cache ? cache[p] : (cache[p] = show(head, p)));
  const toolsSrc = headText('tools.mjs');
  const { TOOLS } = await import(toolsModuleUrl(toolsSrc));
  const headSize = (p) => { if (head && sizes.has(p)) return sizes.get(p); try { return head ? +gitQuiet(repo, 'cat-file', '-s', `${head}:${site}/${p}`).trim() : fs.statSync(path.join(SITE, p)).size; } catch { return null; } };
  const added = git(repo, 'diff', '--no-renames', '--name-only', '--diff-filter=A', ...range).split('\n').filter((p) => p.startsWith(site + '/')).map((p) => p.slice(site.length + 1));
  if (!head) added.push(...git(repo, 'ls-files', '--others', '--exclude-standard', '--', site).split('\n').filter((p) => p.startsWith(site + '/')).map((p) => p.slice(site.length + 1)));
  // files outside the site by their path in the repository (bets/webtools/tool-meta.json)
  const showRepo = (ref, p) => { try { return ref ? gitQuiet(repo, 'show', `${ref}:${p}`) : fs.readFileSync(path.join(repo, p), 'utf8'); } catch { return null; } };
  // each file read from git once (2026-12-20: the rules ask for the same base text again and again, e.g. every seed file
  // for every seed: 798 git calls, 16 s of a 115 s scope.test run)
  const once = (fn) => { const m = new Map(); return (p) => { if (!m.has(p)) m.set(p, fn(p)); return m.get(p); }; };
  const ctx = { site, ids: TOOLS.map((t) => t.id), uses: Object.fromEntries(TOOLS.map((t) => [t.id, t.uses || []])), headText, baseText: once((p) => show(base, p)), headFiles, headSize: once(headSize), added,
    baseRepoText: once((p) => showRepo(base, p)), headRepoText: once((p) => showRepo(head, p)) };
  return { changes: [...new Set(names)].map((p) => ({ path: p, hunks: hunks[p] })), ctx };
}
// tools.mjs of the compared commit, imported from a copy (it imports nothing)
const tmpDirs = [];
function toolsModuleUrl(text) {
  const dir = fs.mkdtempSync(path.join((process.env.TMPDIR || '/tmp'), 'tg-scope-'));
  const f = path.join(dir, 'tools.mjs'); fs.writeFileSync(f, text);
  if (!tmpDirs.length) process.on('exit', () => tmpDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  tmpDirs.push(dir);
  return pathToFileURL(f).href;
}

// ---------- deploy.sh: base commit, full-run state ----------
// the commit of DEPLOY.txt's "last deploy:" line, when that line records a finished deploy, or a deploy that stopped after
// the live site was seen to be that commit (2026-12-19): deploy.sh writes "DEPLOYED to <url>, then STOPPED[ by SIG…] at
// stage <stage> (exit n); e2e exit <n>; …" when it stops after stage d. At stage f (live-console) or g (publish-engine)
// with e2e exit 0, the commit passed its e2e and stage e saw every file of its dist served live, so a diff from it holds
// every change that has not passed an e2e and gone out. A stop at stage e (live site not yet the same), "outcome
// unknown" (stage d), a dry run or any other STOPPED line gives no commit (full).
const STOPPED_LIVE = /^last deploy: [^,]+, commit ([0-9a-f]{40}), DEPLOYED to https:\/\/[a-z0-9-]+\.tabgarden\.pages\.dev, then STOPPED(?: by SIG[A-Z]+)? at stage ([fg]) [a-z -]+ \(exit \d+\); e2e exit 0; logs \S+$/;
export function lastDeployCommit(deployTxt) {
  const l = deployTxt.split('\n').find((x) => x.startsWith('last deploy:'));
  if (!l) return { commit: null, why: 'no "last deploy:" line in DEPLOY.txt' };
  if (!/outcome unknown|DRY RUN|dry run/.test(l)) {
    const s = STOPPED_LIVE.exec(l);
    if (s) return { commit: s[1], why: `the last deploy stopped at stage ${s[2]} after its commit was live (e2e exit 0)` };
  }
  if (/STOPPED|outcome unknown|DRY RUN|dry run/.test(l)) return { commit: null, why: 'the last deploy line is not a finished deploy' };
  const m = /^last deploy: [^,]+, commit ([0-9a-f]{40}), e2e exit 0\b/.exec(l);
  return m ? { commit: m[1], why: '' } : { commit: null, why: 'no commit with e2e exit 0 on the last deploy line' };
}
export function readState(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
// The full run is no longer forced into a deploy (operator 2026-12-02: deploys run the regression set, the full run goes
// apart, once a day or when called: E2E_SCOPE=full node tests/e2e.cjs, then `scope.mjs record … --scope full`). A
// scoped result stays scoped; when the last full run is missing, too old or too many scoped runs ago, `why` says so
// (the deploy line shows it).
export function escalate(scope, state, now = Date.now()) {
  if (scope === 'full') return { scope, why: '' };
  if (!state || !state.fullAt) return { scope, why: 'no full run recorded yet: run the full e2e apart' };
  const hours = (now - Date.parse(state.fullAt)) / 3600e3;
  if (!(hours >= 0 && hours < FULL_HOURS)) return { scope, why: hours < 0 ? 'the last full run is dated in the future (clock moved back?)' : `last full run ${hours.toFixed(0)} h ago (${String(state.fullCommit || '').slice(0, 7)}), over ${FULL_HOURS} h: run the full e2e apart` };
  if ((state.scopedSince || 0) >= FULL_EVERY) return { scope, why: `${state.scopedSince} scoped runs since the last full one (${FULL_EVERY} or more): run the full e2e apart` };
  return { scope, why: '' };
}
// one line for the deploy record: which tools a scope runs, which it leaves out, and why (the changed files' results)
export function affectedLine(scope, ids, why) {
  const sc = parseScope(scope);
  if (!sc) return `영향받음: ? / 건너뜀: ? / 이유: scope ${scope} not readable`;
  const run = sc.full ? ids : ids.filter((id) => sc.tools.includes(id)), skip = ids.filter((id) => !run.includes(id));
  const reasons = why.filter(([, r]) => r !== 'none').map(([p, r]) => `${p.replace(/^bets\/webtools\/site\//, '')} -> ${r}`);
  return `영향받음: [${run.join(', ')}] / 건너뜀: [${skip.join(', ')}] / 이유: ${reasons.slice(0, 12).join('; ')}${reasons.length > 12 ? ` … (${reasons.length} files)` : ''}`;
}
export function nextState(state, scope, commit, now = new Date(), versions = undefined) {
  const v = versions ? { versions } : {};
  if (scope === 'full') return { fullAt: now.toISOString(), fullCommit: commit, scopedSince: 0, lastScope: scope, lastCommit: commit, ...v };
  return { ...(state || {}), scopedSince: ((state && state.scopedSince) || 0) + 1, lastScope: scope, lastCommit: commit, ...v };
}
// the test tools outside the repository (a diff does not show them): Node, playwright-core, the Chromium build
export function testToolVersions() {
  const req = createRequire(import.meta.url), paths = req('./paths.cjs');
  let pw = null; try { pw = JSON.parse(fs.readFileSync(path.join(paths.pwCore, 'package.json'), 'utf8')).version; } catch { pw = null; }
  const rev = /chromium-(\d+)/.exec(paths.chromeBin);
  return { node: process.version, playwrightCore: pw, chromium: rev ? rev[1] : null };
}
export function versionsChanged(state, now) {
  if (!state || !state.versions) return 'versions of the test tools not recorded yet';
  const diff = Object.keys(now).filter((k) => state.versions[k] !== now[k]);
  return diff.length ? `test tools changed since the last recorded run: ${diff.map((k) => `${k} ${state.versions[k]} -> ${now[k]}`).join(', ')}` : '';
}
// how old the last full run is, one word for the deploy record: "full-run: 50h old" or "full-run: never"
export function fullRunAge(state, now = Date.now()) {
  if (!state || !state.fullAt) return { said: 'full-run: never', stale: true };
  const h = Math.floor((now - Date.parse(state.fullAt)) / 3600e3);
  return { said: `full-run: ${h}h old`, stale: !(h >= 0 && h < FULL_HOURS) };
}
// a log of a passed full run: an "E2E OK" line and, last, "E2E SCOPE full …"
export function passedFullLog(text) {
  const l = text.split('\n').filter((x) => x.trim());
  return l.includes('E2E OK') && !l.some((x) => x.startsWith('E2E FAIL')) && /^E2E SCOPE full · /.test(l[l.length - 1] || '');
}

async function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = git(SITE, 'rev-parse', '--show-toplevel').trim();
  if (argv[0] === 'age') { const a = fullRunAge(readState(opt('--state') || '/nonexistent')); console.log(`${a.said}${a.stale ? '\tstale' : ''}`); return; }
  if (argv[0] === 'record') {
    const file = opt('--state'), scope = opt('--scope'), commit = opt('--commit'), log = opt('--log');
    if (!file || !scope || !commit) throw new Error('record needs --state, --scope and --commit (and --log for a full run)');
    if (parsePartScope(scope)) throw new Error(`record: --scope ${scope} is a part run (only:), not a gate; nothing recorded`);
    if (!parseScope(scope)) throw new Error(`record: --scope ${scope} is not a scope (full | pages | tools:<id>,… [;sections:…])`);
    if (scope === 'full') {
      if (!log) throw new Error('record: a full run needs --log <its e2e log>');
      if (!passedFullLog(fs.readFileSync(log, 'utf8'))) throw new Error(`record: ${log} does not end in a passed full run (E2E OK, then E2E SCOPE full …)`);
    }
    // the commit tested must be what the files are: a checkout with changed tracked files is not that commit
    const headNow = git(repo, 'rev-parse', 'HEAD').trim();
    if (!headNow.startsWith(commit) && !commit.startsWith(headNow)) throw new Error(`record: --commit ${commit} is not this checkout's HEAD ${headNow.slice(0, 7)}`);
    if (git(repo, 'status', '--porcelain', '--untracked-files=no').trim()) throw new Error('record: this checkout has uncommitted changes to tracked files; its HEAD is not what was tested');
    const s = nextState(readState(file), scope, commit, new Date(), testToolVersions());
    fs.writeFileSync(file + '.part', JSON.stringify(s, null, 1) + '\n'); fs.renameSync(file + '.part', file);
    console.log(`e2e state: ${scope === 'full' ? 'full run ' + commit.slice(0, 7) : `${s.scopedSince} scoped since the last full run`}`);
    return;
  }
  if (argv[0] === 'decide') {
    const head = opt('--head'), state = readState(opt('--state') || '/nonexistent');
    if (!head) throw new Error('decide needs --head');
    // each decision also goes as one JSON line into decide-log.jsonl beside the state file (the deploy logs' folder), for
    // bets/webtools/deploy-stats.py: why a deploy ran full, counted (2026-12-19). A failure to write it is said, not fatal.
    let base = null, fulls = [];
    const say = (scope, why) => {
      const st = opt('--state');
      if (st) try { fs.appendFileSync(path.join(path.dirname(st), 'decide-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), head, base, scope: gateScope(scope), why, fulls }) + '\n'); } catch (e) { console.error(`scope.mjs: decide-log.jsonl not written (${e.code || e.message})`); }
      console.log(`${gateScope(scope)}\t${why}`);
    };
    if (opt('--force') === 'full') return say('full', 'E2E_SCOPE=full asked');
    const last = lastDeployCommit(fs.readFileSync(opt('--deploy-txt'), 'utf8')), why = last.why;
    base = last.commit;
    if (!base) return say('full', why);
    try { git(repo, 'cat-file', '-e', base + '^{commit}'); git(repo, 'merge-base', '--is-ancestor', base, head); } catch { return say('full', `last deploy ${base.slice(0, 7)} is not an ancestor of ${head.slice(0, 7)}`); }
    const { changes, ctx } = await fromGit(base, head);
    const r = scopeOf(changes, ctx);
    let e = escalate(r.scope, state);
    const vc = versionsChanged(state, testToolVersions());
    if (vc && e.scope !== 'full') e = { scope: 'full', why: `${vc} (full)` };
    fulls = r.why.filter(([, x]) => x === 'full').map(([p]) => p);
    const reason = (r.scope === 'full' ? `${fulls.length} of ${changes.length} changed files need all: ${fulls.slice(0, 3).join(' ')}${fulls.length > 3 ? ' …' : ''}`
      : `changed files since ${base.slice(0, 7)}${why ? ` (${why})` : ''}: ${changes.length}`) + (e.why ? `; ${e.why}` : '');
    return say(e.scope, `${reason}; ${affectedLine(e.scope, ctx.ids, r.why)}`);
  }
  let base = opt('--base');
  const head = opt('--head') || null;
  if (!base) base = git(repo, 'merge-base', 'master', head || 'HEAD').trim();
  const { changes, ctx } = await fromGit(base, head);
  const r = scopeOf(changes, ctx);
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 1)); else { console.log(r.scope); if (argv.includes('--why')) console.log(affectedLine(r.scope, ctx.ids, r.why)); }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error('scope.mjs: ' + e.message); process.exit(2); });
}
