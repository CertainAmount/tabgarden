#!/usr/bin/env node
// Which e2e sections a change needs, worked out from the changed files (never from someone's judgement).
// Output: an E2E_SCOPE value for tests/e2e.cjs: full | pages | tools:<id>,<id>  (see SECTIONS in e2e.cjs)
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
//   the test harness, tools.mjs outside one tool's entry, anything not listed below)            -> full
//   src/tools/<id>.js, content/en/<id>.md, research/<id>/ of a tool, lines inside one tool's entry of tools.mjs -> that tool
//   a shared script (src/…): the tools whose tools.mjs `uses` name it, or whose scripts reach it by name -> those tools;
//     reached from src/common.js or src/nav.js, or from no tool                                  -> full
//   lines inside one e2e section function (or its SECTIONS line) of tools/e2e.cjs naming only tools -> those tools
//   a test helper or test data folder used only inside such sections                             -> those tools
//   test data outside the site (improve/data/<dir>, fixtures/<dir>): by where the tests name <dir>, else pages
//   other content/ and research/, files outside the site (logs, notes, plans)                     -> pages
// A set of tools that covers every tool is full.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE = path.join(HERE, '..');
export const FULL_EVERY = 5;            // after this many scoped deploy runs the next one is full
export const FULL_HOURS = 24;           // or when the last full run is older than this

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

// ---------- the rules ----------
// a change: { path (repo-relative), hunks: [{ oldStart, oldCount, newStart, newCount }] (only needed for tools.mjs and e2e.cjs) }
// ctx: { site (repo-relative site folder), ids, uses: { id: [files] }, headText(p), baseText(p), headFiles (site-relative list) }
// returns { scope, why: [[path, result]] }
export function scopeOf(changes, ctx) {
  const why = [];
  const S = ctx.site.replace(/\/$/, '') + '/';
  const W = S.replace(/site\/$/, '');                   // bets/webtools/
  const FULL = 'full', PAGES = 'pages';
  // read only when a rule needs it; an e2e.cjs without a readable section table (older commits) makes those rules full
  let e2eHeadInfo, e2eBase = null;
  const e2eHead = () => { if (e2eHeadInfo === undefined) { try { e2eHeadInfo = sectionInfo(ctx.headText('tests/e2e.cjs')); } catch { e2eHeadInfo = null; } } return e2eHeadInfo; };
  const refOr = (needle, nowhere, helper) => e2eHead() ? refScope(needle, e2eHead(), ctx, nowhere, helper) : FULL;
  const tools = new Set(); let full = false;
  const add = (p, r) => { why.push([p, Array.isArray(r) ? 'tools:' + r.join(',') : r]); if (r === FULL) full = true; else if (Array.isArray(r)) r.forEach((t) => tools.add(t)); };

  for (const ch of changes) {
    const p = ch.path;
    if (!p.startsWith(S)) {                             // outside the site
      // test data kept outside the site: by its folder name (improve/data/<dir>/…, fixtures/<dir>/…)
      const d = /^(?:improve\/data|fixtures)\/([^/]+)\//.exec(p.slice(W.length));
      if (p.startsWith(W) && d) { add(p, refOr(d[1], PAGES)); continue; }
      if ([W + 'deploy.sh', W + 'publish-engine.sh'].includes(p) || p.startsWith(W + 'engine-public/')) { add(p, FULL); continue; }
      add(p, PAGES); continue;
    }
    const f = p.slice(S.length);
    let m;
    if ((m = /^src\/tools\/([a-z0-9-]+)\.js$/.exec(f)) && ctx.ids.includes(m[1])) { add(p, [m[1]]); continue; }
    if ((m = /^content\/[a-z]{2}\/([a-z0-9-]+)\.md$/.exec(f)) && ctx.ids.includes(m[1])) { add(p, [m[1]]); continue; }
    if (f.startsWith('content/')) { add(p, PAGES); continue; }
    if ((m = /^research\/([a-z0-9-]+)\//.exec(f)) && ctx.ids.includes(m[1])) { add(p, [m[1]]); continue; }
    if (f.startsWith('research/')) { const d = /^research\/[^/]+/.exec(f); add(p, d ? refOr(d[0], PAGES) : PAGES); continue; }
    if (f === 'tools.mjs') { add(p, toolsMjsScope(ch, ctx)); continue; }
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
  let scope;
  if (full) scope = FULL;
  else if (!tools.size) scope = PAGES;
  else if (ctx.ids.every((id) => tools.has(id))) { scope = FULL; why.push(['(all)', 'the changes name every tool: full']); }
  else scope = 'tools:' + ctx.ids.filter((id) => tools.has(id)).join(',');
  return { scope, why };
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
const code = (t) => t.split('\n').filter((l) => !/^\s*(\/\/|#|\*|\/\*)/.test(l)).join('\n');
const merge = (rs) => rs.includes('full') ? 'full' : rs.every((r) => r === 'pages') ? 'pages' : [...new Set(rs.filter(Array.isArray).flat())];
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
// section, in another test helper, build.mjs or src/ -> full; used nowhere -> `nowhere`. With `helper` a test helper's
// own file name (tests/x.mjs referenced as './x.mjs' or 'x.mjs').
function refScope(needle, info, ctx, nowhere, helper = false) {
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^A-Za-z0-9_.-])${esc}($|[^A-Za-z0-9_-])`);
  const rs = [];
  info.lines.forEach((l, i) => { if (re.test(code(l))) { const s = sectionAt(info, i + 1); rs.push(s ? sectionResult(s) : 'full'); } });
  const others = ctx.headFiles.filter((f) => (f.startsWith('tests/') && f !== 'tests/e2e.cjs' && f !== 'tests/scope.mjs' && f !== 'tests/scope.test.mjs' && !(helper && f === 'tests/' + needle)) || f === 'build.mjs' || /^src\/.*\.(m?js|cjs)$/.test(f));
  for (const f of others) { if (/\.(m?js|cjs|py|sh)$/.test(f) && re.test(code(ctx.headText(f) || ''))) { rs.push('full'); break; } }
  if (!rs.length) return nowhere;
  return merge(rs);
}
// tools.mjs: each changed line (both sides) inside one tool's entry, the same tool for the whole hunk
function toolsMjsScope(ch, ctx) {
  if (!ch.hunks || !ch.hunks.length) return 'full';
  const head = toolBlocksOf(ctx.headText('tools.mjs')), baseText = ctx.baseText('tools.mjs');
  if (!baseText) return 'full';
  const base = toolBlocksOf(baseText), out = new Set();
  for (const h of ch.hunks) {
    for (const [blocks, start, count] of [[head, h.newStart, h.newCount], [base, h.oldStart, h.oldCount]]) {
      const inside = count ? (b) => b.start < start && start + count - 1 < b.end : (b) => b.start <= start && start < b.end;
      const b = blocks.find(inside);
      if (!b || !b.id || !ctx.ids.includes(b.id)) return 'full';
      out.add(b.id);
    }
  }
  return [...out];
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
  const lineFiles = [`${site}/tools.mjs`, `${site}/tests/e2e.cjs`].filter((p) => names.includes(p));
  const hunks = lineFiles.length ? hunksOf(git(repo, 'diff', '--no-renames', '-U0', ...range, '--', ...lineFiles)) : {};
  const show = (ref, p) => { try { return ref ? git(repo, 'show', `${ref}:${site}/${p}`) : fs.readFileSync(path.join(SITE, p), 'utf8'); } catch { return null; } };
  const headFiles = head ? git(repo, 'ls-tree', '-r', '--name-only', head, '--', site).split('\n').filter(Boolean).map((p) => p.slice(site.length + 1))
    : git(SITE, 'ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean);
  const cache = {};
  const headText = (p) => (p in cache ? cache[p] : (cache[p] = show(head, p)));
  const toolsSrc = headText('tools.mjs');
  const { TOOLS } = await import(toolsModuleUrl(toolsSrc));
  const ctx = { site, ids: TOOLS.map((t) => t.id), uses: Object.fromEntries(TOOLS.map((t) => [t.id, t.uses || []])), headText, baseText: (p) => show(base, p), headFiles };
  return { changes: [...new Set(names)].map((p) => ({ path: p, hunks: hunks[p] })), ctx };
}
// tools.mjs of the compared commit, imported from a copy (it imports nothing)
function toolsModuleUrl(text) {
  const dir = fs.mkdtempSync(path.join((process.env.TMPDIR || '/tmp'), 'tg-scope-'));
  const f = path.join(dir, 'tools.mjs'); fs.writeFileSync(f, text);
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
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
