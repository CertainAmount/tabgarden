#!/usr/bin/env node
// Which e2e sections a change needs, worked out from the changed files (never from someone's judgement).
// Output: an E2E_SCOPE value for tests/e2e.cjs: full | pages | tools:<id>,<id>, either of the last two optionally
// followed by ;sections:<name>,<name> (sections run by name besides; see SECTIONS in e2e.cjs)
//
//   node tests/scope.mjs [--base <ref>] [--head <ref>] [--json]
//       base defaults to the merge base with master; without --head the working tree (with untracked files) is compared
//   node tests/scope.mjs decide --deploy-txt <file> --head <sha> --state <file> [--force full]
//       for deploy.sh stage c: base = the commit of DEPLOY.txt's last successful deploy line; prints "<scope>\t<why>"
//   node tests/scope.mjs record --state <file> --scope <scope> --commit <sha>
//       after a passed e2e of a deploy: notes a full run, or counts one more scoped run
//
// Rules (unknown -> full):
//   site files every page or tool depends on (build.mjs, src/common.js, src/nav.js, src/style.css, package*.json, vendor/,
//   the test harness, tools.mjs UI strings or anything outside the parts named below, anything not listed below) -> full
//   src/tools/<id>.js, content/en/<id>.md, a tool's entry in tools.mjs                           -> that tool
//   research/<id>/ of a tool: a file the build publishes (build.mjs RESEARCH_EXT, top level of the folder, at most
//     RESEARCH_MAX bytes) -> that tool; any other file there (samples, pictures) -> that tool when a test names
//     research/<id>, else nothing
//   tools.mjs, compared part by part (not by diff lines; 2026-12-01):
//     a tool's line in RESULTS             -> that tool
//     a new entry in TOOLS (a new tool)    -> that tool + NEW_TOOL_SECTIONS (lists and tables over every tool: the
//                                             32nd deploy's FORMAT_LABEL miss)
//     only `coming:` of GROUPS lines       -> COMING_SECTIONS (home, the tool list above every footer, layout)
//     only whole-line comments             -> pages
//     a removed tool, reordered tools, any other change (UI strings, GROUPS ids or near, MEASURED, LANGS) -> full
//   a shared script (src/…): the tools whose tools.mjs `uses` name it, or whose scripts reach it by name -> those tools;
//     reached from src/common.js or src/nav.js, or from no tool                                  -> full
//   lines inside one e2e section function (or its SECTIONS line) of tools/e2e.cjs naming only tools -> those tools
//   a test helper or test data folder used only inside such sections                             -> those tools
//   test data outside the build (improve/data/…, fixtures/…, a test folder): the sections that read it, found by its
//     folder path in the tests (deepest folder first; a parent folder only where a test names that whole folder),
//     through the test helpers that read it (a helper's own scope); read by no test -> nothing; read by e2e.cjs outside
//     a section, by build.mjs or src/ -> full
//   other content/ and research/ -> pages; files outside the site (logs, notes, plans) -> nothing
// A set of tools that covers every tool is full. Nothing at all is pages (the smallest run).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
// function bodies of e2e.cjs: top-level ones of the main block ("  async function x() {" … "  }") and the runs wrapped in
// place inside the try block ("    async function x() {" up to the next one or the section table). Ranges are 1-based,
// [start, end] = the header line and the last line.
export function functionsOf(text) {
  const lines = text.split('\n'), out = [];
  const table = lines.findIndex((l) => l.includes('// SECTIONS-BEGIN'));
  for (let i = 0; i < lines.length; i++) {
    let m = /^  (?:async )?function ([A-Za-z_$][\w$]*)\(/.exec(lines[i]);
    if (m) { let j = i + 1; while (j < lines.length && lines[j] !== '  }') j++; out.push({ name: m[1], start: i + 1, end: j + 1 }); continue; }
    m = /^    async function ([A-Za-z_$][\w$]*)\(\) \{$/.exec(lines[i]);
    if (m && i < table) {
      let j = i + 1; while (j < table && !/^    async function /.test(lines[j]) && !/^    \/\/ ---------- sections/.test(lines[j])) j++;
      out.push({ name: m[1], start: i + 1, end: j });
    }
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
  // RESULTS: one line per tool ("  'id': { … },"), what each tool gives back (no page shows it)
  const r = lines.findIndex((l) => /^export const RESULTS = \{$/.test(l));
  const re = r < 0 ? -1 : lines.findIndex((l, k) => k > r && l === '};');
  const groups = [], rest = [], comments = [], results = new Map();
  lines.forEach((l, k) => {
    if (inBlock.has(k + 1)) return;
    let m;
    if (isComment(l)) comments.push(l);
    else if (g >= 0 && k > g && k < ge) groups.push(l);
    else if (r >= 0 && k > r && k < re && (m = /^  '([a-z0-9-]+)': \{.*\},$/.exec(l)) && !results.has(m[1])) results.set(m[1], l);
    else rest.push(l);
  });
  return { entries, order, groups, rest, comments, results };
}
const COMING = /coming: \[[^\]]*\]/;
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
  if (h.rest.join('\n') !== b.rest.join('\n')) return 'full';                         // UI strings, MEASURED, LANGS, …
  if (h.groups.length !== b.groups.length || h.groups.some((l, k) => l.replace(COMING, '') !== b.groups[k].replace(COMING, ''))) return 'full';
  // a RESULTS line of a tool that is not (or no longer) in TOOLS: full (the build stops on it)
  for (const p of [h, b]) for (const id of p.results.keys()) if (!p.entries.has(id)) return 'full';
  const tools = [], sections = new Set();
  for (const id of h.order) {
    if (!b.entries.has(id)) { tools.push(id); NEW_TOOL_SECTIONS.forEach((x) => sections.add(x)); }
    else if (h.entries.get(id) !== b.entries.get(id) || h.results.get(id) !== b.results.get(id)) tools.push(id);
  }
  if (h.groups.join('\n') !== b.groups.join('\n')) COMING_SECTIONS.forEach((x) => sections.add(x));
  if (!tools.length && !sections.size) return h.comments.join('\n') !== b.comments.join('\n') ? 'pages' : 'none';
  return { tools, sections: [...sections] };
}
// what the build publishes of research/<slug>/: read from build.mjs (RESEARCH_EXT, RESEARCH_MAX, top-level files only);
// null when build.mjs no longer has that form (then every file there counts as published)
export function researchRuleOf(buildText) {
  const ext = /^const RESEARCH_EXT = \/(.+)\/([a-z]*);/m.exec(buildText || ''), max = /^const RESEARCH_MAX = (\d+) \* 1024;/m.exec(buildText || '');
  const flat = (buildText || '').includes("fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && RESEARCH_EXT.test(e.name))");
  if (!ext || !max || !flat) return null;
  try { return { ext: new RegExp(ext[1], ext[2]), max: +max[1] * 1024 }; } catch { return null; }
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
  const said = (r) => Array.isArray(r) ? 'tools:' + r.join(',') : typeof r === 'object' ? `${r.tools.length ? 'tools:' + r.tools.join(',') : 'pages'};sections:${r.sections.join(',')}` : r;
  const add = (p, r) => {
    why.push([p, said(r)]);
    if (r === FULL) full = true;
    else if (Array.isArray(r)) r.forEach((t) => tools.add(t));
    else if (r && typeof r === 'object') { r.tools.forEach((t) => tools.add(t)); r.sections.forEach((x) => sections.add(x)); }
  };
  // test data outside the build: its folder path from the deepest folder up (a parent only where a test names it whole)
  const dataScope = (rel) => {
    const parts = rel.split('/').slice(0, -1), rs = [];
    for (let k = parts.length; k >= 1; k--) {
      const r = refOr(parts.slice(0, k).join('/'), NONE, false, { whole: k < parts.length, deep: NONE });
      if (r !== NONE) rs.push(r);
    }
    return rs.length ? merge(rs) : NONE;
  };

  for (const ch of changes) {
    const p = ch.path;
    if (!p.startsWith(S)) {                             // outside the site
      if ([W + 'deploy.sh', W + 'publish-engine.sh'].includes(p) || p.startsWith(W + 'engine-public/')) { add(p, FULL); continue; }
      // test data kept outside the site (improve/data/…, fixtures/…): the tests that read it
      const d = /^(improve\/data|fixtures)\/(.+)$/.exec(p.startsWith(W) ? p.slice(W.length) : '');
      if (d) { add(p, d[2].includes('/') ? dataScope(d[2]) : NONE); continue; }
      add(p, NONE); continue;                         // notes, logs, plans: not in the build, read by no test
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
      add(p, refOr(`research/${m[1]}`, published ? PAGES : NONE)); continue;
    }
    if (f.startsWith('research/')) { add(p, refOr(f, PAGES)); continue; }
    if (f === 'tools.mjs') { add(p, toolsMjsScope(ctx)); continue; }
    if (f === 'tests/e2e.cjs') {
      try { e2eBase ||= sectionInfo(ctx.baseText('tests/e2e.cjs') || ''); } catch { e2eBase = null; }
      add(p, e2eHead() && e2eBase ? e2eScope(ch, e2eHead(), e2eBase) : FULL); continue;
    }
    if (f.startsWith('tests/') && f !== 'tests/serve.cjs' && f !== 'tests/paths.cjs' && f !== 'tests/scope.mjs') {
      const d = /^tests\/[^/]+/.exec(f)[0]; add(p, refOr(d.slice('tests/'.length), FULL, true)); continue;
    }
    if (f.startsWith('src/') && !['src/common.js', 'src/nav.js', 'src/style.css'].includes(f)) { add(p, srcScope(f, ctx)); continue; }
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

function sectionInfo(text) {
  if (!text) return { sections: [], fns: [], lines: [] };
  return { sections: sectionsOf(text), fns: functionsOf(text), lines: text.split('\n') };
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
function sectionAt(info, line) {
  const s = info.sections.find((x) => x.line === line); if (s) return s;
  const fn = info.fns.find((x) => x.start < line && line < x.end + (info.lines[x.end - 1] === '  }' ? 0 : 1));
  return fn ? info.sections.find((x) => x.fn === fn.name) || null : null;
}
// text without whole-line comments (// … , # …, * …): a name only mentioned in a comment is not a use
const codeCache = new Map();
const code = (t) => { let c = codeCache.get(t); if (c === undefined) { c = t.split('\n').filter((l) => !/^\s*(\/\/|#|\*|\/\*)/.test(l)).join('\n'); if (t.length > 200) codeCache.set(t, c); } return c; };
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
function e2eScope(ch, head, base) {
  if (!ch.hunks || !ch.hunks.length) return 'full';
  const rs = [];
  for (const h of ch.hunks) {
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
// the name is a whole folder (not followed by /<more>): a parent folder of test data.
function refScope(needle, info, ctx, nowhere, helper = false, opts = {}) {
  const deep = opts.deep || 'full', seen = opts.seen || new Set([needle]);
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = opts.whole ? new RegExp(`(^|[^A-Za-z0-9_.-])${esc}/?(?=$|[^A-Za-z0-9_./-])`) : new RegExp(`(^|[^A-Za-z0-9_.-])${esc}($|[^A-Za-z0-9_-])`);
  const rs = [];
  info.lines.forEach((l, i) => { if (re.test(code(l))) { const s = sectionAt(info, i + 1); rs.push(s ? sectionResult(s) : 'full'); } });
  const others = ctx.headFiles.filter((f) => (f.startsWith('tests/') && f !== 'tests/e2e.cjs' && f !== 'tests/scope.mjs' && f !== 'tests/scope.test.mjs' && !(helper && f === 'tests/' + needle))
    || f === 'build.mjs' || /^src\/.*\.(m?js|cjs)$/.test(f) || /^research\/.*\.(m?js|cjs|py|sh)$/.test(f));
  for (const f of others) {
    if (!/\.(m?js|cjs|py|sh)$/.test(f) || !re.test(code(ctx.headText(f) || ''))) continue;
    if (f === 'build.mjs' || f.startsWith('src/')) { rs.push('full'); break; }
    const name = f.startsWith('tests/') ? f.split('/')[1] : f;   // a helper by its name under tests/, a research script by its path
    if (seen.has(name)) continue;
    seen.add(name);
    rs.push(refScope(name, info, ctx, deep, f.startsWith('tests/'), { deep, seen }));
    if (rs.at(-1) === 'full') break;
  }
  if (!rs.length) return nowhere;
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
  const show = (ref, p) => { try { return ref ? git(repo, 'show', `${ref}:${site}/${p}`) : fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { return null; } };
  const headFiles = head ? git(repo, 'ls-tree', '-r', '--name-only', head, '--', site).split('\n').filter(Boolean).map((p) => p.slice(site.length + 1))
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
  const headSize = (p) => { try { return head ? +git(repo, 'cat-file', '-s', `${head}:${site}/${p}`).trim() : fs.statSync(path.join(SITE, p)).size; } catch { return null; } };
  const ctx = { site, ids: TOOLS.map((t) => t.id), uses: Object.fromEntries(TOOLS.map((t) => [t.id, t.uses || []])), headText, baseText: (p) => show(base, p), headFiles, headSize };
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
// the commit of DEPLOY.txt's "last deploy:" line, only when that line records a finished deploy
export function lastDeployCommit(deployTxt) {
  const l = deployTxt.split('\n').find((x) => x.startsWith('last deploy:'));
  if (!l) return { commit: null, why: 'no "last deploy:" line in DEPLOY.txt' };
  if (/STOPPED|outcome unknown|DRY RUN|dry run/.test(l)) return { commit: null, why: 'the last deploy line is not a finished deploy' };
  const m = /^last deploy: [^,]+, commit ([0-9a-f]{40}), e2e exit 0\b/.exec(l);
  return m ? { commit: m[1], why: '' } : { commit: null, why: 'no commit with e2e exit 0 on the last deploy line' };
}
export function readState(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
// a scoped result becomes full when the last full run is missing, too old or too many scoped runs ago
export function escalate(scope, state, now = Date.now()) {
  if (scope === 'full') return { scope, why: '' };
  if (!state || !state.fullAt) return { scope: 'full', why: 'no full run recorded yet' };
  const hours = (now - Date.parse(state.fullAt)) / 3600e3;
  if (!(hours >= 0 && hours < FULL_HOURS)) return { scope: 'full', why: hours < 0 ? 'the last full run is dated in the future (clock moved back?)' : `last full run ${hours.toFixed(0)} h ago (${String(state.fullCommit || '').slice(0, 7)}), over ${FULL_HOURS} h` };
  if ((state.scopedSince || 0) >= FULL_EVERY) return { scope: 'full', why: `${state.scopedSince} scoped runs since the last full one (limit ${FULL_EVERY})` };
  return { scope, why: '' };
}
export function nextState(state, scope, commit, now = new Date()) {
  if (scope === 'full') return { fullAt: now.toISOString(), fullCommit: commit, scopedSince: 0, lastScope: scope, lastCommit: commit };
  return { ...(state || {}), scopedSince: ((state && state.scopedSince) || 0) + 1, lastScope: scope, lastCommit: commit };
}

async function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = git(SITE, 'rev-parse', '--show-toplevel').trim();
  if (argv[0] === 'record') {
    const file = opt('--state'), scope = opt('--scope'), commit = opt('--commit');
    if (!file || !scope || !commit) throw new Error('record needs --state, --scope and --commit');
    const s = nextState(readState(file), scope, commit);
    fs.writeFileSync(file + '.part', JSON.stringify(s, null, 1) + '\n'); fs.renameSync(file + '.part', file);
    console.log(`e2e state: ${scope === 'full' ? 'full run ' + commit.slice(0, 7) : `${s.scopedSince} scoped since the last full run`}`);
    return;
  }
  if (argv[0] === 'decide') {
    const head = opt('--head'), state = readState(opt('--state') || '/nonexistent');
    if (!head) throw new Error('decide needs --head');
    const say = (scope, why) => console.log(`${scope}\t${why}`);
    if (opt('--force') === 'full') return say('full', 'E2E_SCOPE=full asked');
    const { commit: base, why } = lastDeployCommit(fs.readFileSync(opt('--deploy-txt'), 'utf8'));
    if (!base) return say('full', why);
    try { git(repo, 'cat-file', '-e', base + '^{commit}'); git(repo, 'merge-base', '--is-ancestor', base, head); } catch { return say('full', `last deploy ${base.slice(0, 7)} is not an ancestor of ${head.slice(0, 7)}`); }
    const { changes, ctx } = await fromGit(base, head);
    const r = scopeOf(changes, ctx);
    const e = escalate(r.scope, state);
    const fulls = r.why.filter(([, x]) => x === 'full').map(([p]) => p);
    const reason = e.why || (r.scope === 'full' ? `${fulls.length} of ${changes.length} changed files need all: ${fulls.slice(0, 3).join(' ')}${fulls.length > 3 ? ' …' : ''}`
      : `changed files since ${base.slice(0, 7)}: ${changes.length}`);
    return say(e.scope, reason);
  }
  let base = opt('--base');
  const head = opt('--head') || null;
  if (!base) base = git(repo, 'merge-base', 'master', head || 'HEAD').trim();
  const { changes, ctx } = await fromGit(base, head);
  const r = scopeOf(changes, ctx);
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 1)); else console.log(r.scope);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error('scope.mjs: ' + e.message); process.exit(2); });
}
