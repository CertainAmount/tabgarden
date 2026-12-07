// TOOL_TESTS of tests/e2e.cjs read without running e2e.cjs (it starts a server and makes test files when loaded), and
// small readers of the site's source, for the shared checks over every tool: tests/stats-notes.mjs, tests/hostile.mjs.
// TOOL_TESTS is data only (strings, numbers, lists, objects; tests/scope.mjs keeps a new tool's line that way), so its
// text between "const TOOL_TESTS = {" and the first line "};" is evaluated as a literal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function toolTestsOf(text) {
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l === 'const TOOL_TESTS = {'), b = lines.findIndex((l, k) => k > a && l === '};');
  if (a < 0 || b < 0) throw new Error('tests/e2e.cjs: no "const TOOL_TESTS = {" … "};" block');
  const body = lines.slice(a + 1, b).join('\n');
  // only literals: no names outside quotes other than keys, no calls, no operators but , : [ ] { }
  const bare = body.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "''").replace(/\/\/.*$/gm, '');
  const stray = bare.replace(/[A-Za-z_$][\w$]*\s*:/g, ':').replace(/-?\d+(\.\d+)?/g, '').replace(/''|[\s,:[\]{}]/g, '');
  if (stray) throw new Error(`tests/e2e.cjs TOOL_TESTS: not only literals (${stray.slice(0, 40)})`);
  return Function(`"use strict"; return ({${body}\n});`)();
}
export const toolTests = (site = SITE) => toolTestsOf(fs.readFileSync(path.join(site, 'tests/e2e.cjs'), 'utf8'));

// '<file under the site>#<name>' -> { file, name }
// '<file under the site>#<name>()' -> { file, name, call: true }; '#<name>.push()' too (calls of a method of name)
// '#*' (with whole): the whole file
export function ref(s, what, { calls = false, whole = false } = {}) {
  const m = /^((?:src|tests)\/[A-Za-z0-9_./-]+\.(?:m?js|cjs))#(\*|[A-Za-z_$][\w$]*(?:\.(?:push|add))?)(\(\)|:return)?$/.exec(s || '');
  if (!m || m[1].includes('..') || (m[3] && !calls) || (!m[3] && m[2].includes('.')) || (m[3] === ':return' && m[2].includes('.')) || (m[2] === '*' && (!whole || m[3]))) throw new Error(`${what}: '${s}' is not '<src/… or tests/… file>#<name>'${calls ? " or '#<function>()' or '#<function>:return'" : ''}${whole ? " or '#*'" : ''}`);
  return { file: m[1], name: m[2], call: m[3] === '()', returns: m[3] === ':return', whole: m[2] === '*' };
}

// The end of a bracketed block starting at text[at] ('{', '(' or '['): strings, template literals, comments and
// regular expression literals skipped. -1 when it does not close.
export function blockEnd(text, at) {
  const stack = [];
  let prev = '';                                        // last significant character (to tell a regex from a division)
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2) + 1; if (i <= 0) return -1; continue; }
    if (c === "'" || c === '"') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; prev = c; continue; }
    if (c === '`') { i = templateEnd(text, i); if (i < 0) return -1; prev = c; continue; }
    if (c === '/' && (!prev || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of)$/.test(text.slice(Math.max(0, i - 8), i).trimEnd()))) {
      let cls = false;                                  // a regular expression literal
      for (i++; i < text.length; i++) { const d = text[i]; if (d === '\\') { i++; continue; } if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break; else if (d === '\n') return -1; }
      prev = '/x'; continue;
    }
    if (c === '{' || c === '(' || c === '[') stack.push(c);
    else if (c === '}' || c === ')' || c === ']') { stack.pop(); if (!stack.length) return i; }
    if (!/\s/.test(c)) prev = c;
  }
  return -1;
}
function templateEnd(text, at) {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '`') return i;
    if (text[i] === '$' && text[i + 1] === '{') { const e = blockEnd(text, i + 1); if (e < 0) return -1; i = e; }
  }
  return -1;
}
// the text of a function or constant `name` of a module: function name(…) {…}, const name = (…) => …, const name = {…}
export function definitionOf(text, name) {
  const esc = name.replace(/\$/g, '\\$');
  const re = new RegExp(`^(?:export )?(?:async )?function\\*? ${esc}\\s*\\(|^(?:export )?(?:const|let|var) ${esc}\\s*=`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  if (/\($/.test(m[0])) { const p = blockEnd(text, i - 1); if (p < 0) return null; i = text.indexOf('{', p); const e = i < 0 ? -1 : blockEnd(text, i); return e < 0 ? null : text.slice(m.index, e + 1); }
  // a constant: up to the end of its value (the first ; or line end outside brackets)
  let j = i;
  for (; j < text.length; j++) {
    const c = text[j];
    if ('{(['.includes(c)) { j = blockEnd(text, j); if (j < 0) return null; continue; }
    if (c === "'" || c === '"') { for (j++; j < text.length && text[j] !== c; j++) if (text[j] === '\\') j++; continue; }
    if (c === '`') { j = templateEnd(text, j); if (j < 0) return null; continue; }
    if (c === ';' || (c === '\n' && !/[=,(&|?:+]\s*$/.test(text.slice(i, j)))) break;
  }
  return text.slice(m.index, j);
}
export const readSite = (file, site = SITE) => fs.readFileSync(path.join(site, file), 'utf8');

// indep: a check of the tool's reader that its own samples and judges are not part of (2026-12-02: seven times a reader
// written here agreed only with samples and judges written here). 'library:<package>@<version>' files made by a
// public library and read by a test (version 'unrecorded' when the record has none), 'public:<real files>' real files
// read by a test or a recorded check, 'none: <why>' (say the same under "Not tested" on the tool's page)
export function indepProblem(id, v) {
  if (v === undefined) return `TOOL_TESTS ${id}: no indep field. Name a check of its reader that its own samples and judges are not part of: indep: 'library:<package>@<version>' (files a public library made, read by a test), 'public:<real files read>', or 'none: <why>' (and the page says it under "Not tested") (tests/tool-tests.mjs)`;
  if (typeof v !== 'string' || !/^(library:@?[^@\s]+@\S+.*|public:\S.*|none: \S.{7,})$/.test(v)) return `TOOL_TESTS ${id}: indep '${v}' is not library:<package>@<version>, public:<files> or none: <why>`;
  return null;
}

// heavy: the four rules for heavy files (operator 2026-12-03: the tab does not freeze, progress is counted and keeps
// moving, it can be stopped, an input over a limit is said with the limit and the next file is taken), measured on the
// tool by tests/heavy-e2e.cjs. A tool that takes files says one of:
//   { big: 'tests/<file>.cjs#<function>' }  the function makes its big input and says where its page shows the work
//   'debt: <what is missing>'                not there yet (their number may only shrink: tests/harness.test.mjs)
//   'none: <why>'                            no heavy input at all (in tests/tool-exemptions.json none.heavy, after a judge)
export function heavyProblem(id, v, { site = SITE } = {}) {
  if (v === undefined) return `TOOL_TESTS ${id}: no heavy field. Say how the tool keeps the four rules for heavy files (tests/heavy-e2e.cjs): heavy: { big: 'tests/<file>.cjs#<function>' } (the function makes its big input and names the progress line, Stop and the limit case), 'debt: <what is missing>' or 'none: <why>' (tests/tool-tests.mjs)`;
  if (typeof v === 'string') return /^(debt|none): \S.{7,}$/.test(v) ? null : `TOOL_TESTS ${id}: heavy '${v}' is not { big: … }, 'debt: <what is missing>' or 'none: <why>'`;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `TOOL_TESTS ${id}: heavy is not { big: … } or a string`;
  const extra = Object.keys(v).filter((k) => k !== 'big');
  if (extra.length) return `TOOL_TESTS ${id}: heavy has unknown fields ${extra.join(', ')}`;
  let r;
  try { r = ref(v.big, `TOOL_TESTS ${id} heavy.big`); } catch (e) { return e.message; }
  if (!/^tests\/.+\.cjs$/.test(r.file)) return `TOOL_TESTS ${id}: heavy.big '${v.big}' is not in a tests/*.cjs file`;
  let text = '';
  try { text = fs.readFileSync(path.join(site, r.file), 'utf8'); } catch { return `TOOL_TESTS ${id}: heavy.big: no file ${r.file}`; }
  if (!new RegExp(`^(?:async )?function ${r.name.replace(/\$/g, '\\$')}\\s*\\(`, 'm').test(text) || !new RegExp(`module\\.exports\\s*=\\s*\\{[^}]*\\b${r.name}\\b`).test(text)) return `TOOL_TESTS ${id}: heavy.big: ${r.file} has no exported function ${r.name}`;
  return null;
}

// The fields beyond their form (2026-12-02 judge: a made-up reason, library or sample set passed):
//  - every none: reason must be in tests/tool-exemptions.json word for word (added there only after a judge reads it)
//  - library:<name>@<version>: the name (and the version, unless 'unrecorded') written in research/*/SOURCES.md or in a
//    record of bets/webtools/improve/*.md
//  - public:<set>: a folder fixtures/public-samples/<set> next to the site that a test under tests/ names
//  - hostile none on a tool whose scripts (tools.mjs uses, its page script) read bytes themselves (DataView, getUint…):
//    only with a reason in tool-exemptions.json byteReadsWithoutHostile
export const BYTE_READS = /\bDataView\b|\.get(?:Ui|I)nt(?:8|16|32)\(/;
export async function exemptionProblems(tests, { site = SITE, exemptions = null, tools = null } = {}) {
  const ex = exemptions || JSON.parse(fs.readFileSync(path.join(site, 'tests/tool-exemptions.json'), 'utf8'));
  const TOOLS = tools || (await import(path.join(site, 'tools.mjs'))).TOOLS;
  const out = [], read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
  const records = (() => {
    const texts = [];
    const res = path.join(site, 'research');
    for (const d of fs.existsSync(res) ? fs.readdirSync(res) : []) texts.push(read(path.join(res, d, 'SOURCES.md')));
    const imp = path.join(site, '../improve');
    for (const f of fs.existsSync(imp) ? fs.readdirSync(imp).filter((x) => x.endsWith('.md')) : []) texts.push(read(path.join(imp, f)));
    return texts.join('\n');
  })();
  // the tests that read samples (not the rules about paths, nor this check's own test), whole-line comments left out
  const testText = fs.readdirSync(path.join(site, 'tests')).filter((f) => /\.(mjs|cjs)$/.test(f) && !/^(scope|harness)/.test(f)).map((f) => read(path.join(site, 'tests', f)).split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')).join('\n');
  for (const [id, t] of Object.entries(tests)) {
    for (const k of ['notes', 'hostile', 'indep', 'heavy']) {
      const v = t[k];
      if (typeof v !== 'string' || !v.startsWith('none: ')) continue;
      const want = ex.none && ex.none[k] && ex.none[k][id];
      if (want !== v.slice(6)) out.push(`TOOL_TESTS ${id}: ${k} '${v}' is not in tests/tool-exemptions.json none.${k} (${want ? `it says '${want}'` : 'no entry'}): a none: reason is added there only after a judge reads it`);
    }
    const ind = t.indep;
    if (typeof ind === 'string' && ind.startsWith('library:')) {
      const m = /^library:(@?[^@\s]+)@(\S+)/.exec(ind);
      if (m && !records.includes(m[1])) out.push(`TOOL_TESTS ${id}: indep ${ind}: ${m[1]} is in no research/*/SOURCES.md and no record of improve/`);
      else if (m && m[2] !== 'unrecorded' && !records.includes(m[2])) out.push(`TOOL_TESTS ${id}: indep ${ind}: version ${m[2]} is in no record (write unrecorded when the record has none)`);
    }
    if (typeof ind === 'string' && ind.startsWith('public:')) {
      const set = ind.slice(7).trim();
      if (!/^[a-z0-9-]+$/.test(set) || !fs.existsSync(path.join(site, '../fixtures/public-samples', set))) out.push(`TOOL_TESTS ${id}: indep ${ind}: no sample set fixtures/public-samples/${set}`);
      else if (!testText.includes(`public-samples/${set}`) && !testText.includes(`public-samples', '${set}`)) out.push(`TOOL_TESTS ${id}: indep ${ind}: no test under tests/ reads fixtures/public-samples/${set}`);
    }
    if (typeof t.hostile === 'string') {
      const tool = TOOLS.find((x) => x.id === id);
      const files = [...((tool && tool.uses) || []), `src/tools/${id}.js`].filter((f) => /\.m?js$/.test(f));
      const hits = files.filter((f) => BYTE_READS.test(read(path.join(site, f))));
      if (hits.length && !(ex.byteReadsWithoutHostile || {})[id]) out.push(`TOOL_TESTS ${id}: hostile none, but ${hits.join(', ')} read bytes themselves: declare hostile { read: … } for that reader, or give the reason in tests/tool-exemptions.json byteReadsWithoutHostile`);
    }
  }
  for (const k of ['notes', 'hostile', 'indep', 'heavy']) for (const id of Object.keys((ex.none || {})[k] || {})) if (!tests[id] || tests[id][k] !== 'none: ' + ex.none[k][id]) out.push(`tests/tool-exemptions.json none.${k}.${id}: the tool no longer says it: take it out`);
  for (const id of Object.keys(ex.byteReadsWithoutHostile || {})) if (!tests[id] || typeof tests[id].hostile !== 'string') out.push(`tests/tool-exemptions.json byteReadsWithoutHostile.${id}: the tool declares hostile now (or is gone): take it out`);
  return out;
}
// every debt: of heavy, for the e2e summary
export const heavyDebts = (tests) => Object.entries(tests).filter(([, t]) => typeof t.heavy === 'string' && t.heavy.startsWith('debt: ')).map(([id, t]) => `${id}: ${t.heavy.slice(6)}`);
// every none: reason, for the e2e summary and --survey
export const noneReasons = (tests) => Object.entries(tests).flatMap(([id, t]) => ['notes', 'hostile', 'indep', 'heavy'].filter((k) => typeof t[k] === 'string' && t[k].startsWith('none: ')).map((k) => `${id} ${k}: ${t[k].slice(6)}`));
