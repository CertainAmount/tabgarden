#!/usr/bin/env node
// A tool's registration in the shared files, read from the source in a second, before a merge: what the browser test
// found only after its build and minutes of pages (2026-12-06: TOOLS order not the sitemap order, the shared scripts
// in `uses` in another order, fewer than 2 related guides, no Korean name; each a stop of tests/e2e.cjs).
//   order     tools.mjs TOOLS ids, in order = tests/e2e.cjs TOOL_IDS then CALC_IDS (the sitemap, the home page and the
//             menus follow TOOLS; e2e.cjs expects PAGE_IDS); each id once; each group one of GROUPS
//   uses      the shared scripts of all `uses`, first appearance in TOOLS order = the list e2e.cjs expects
//             ("shared scripts declared in tools.mjs uses"), each a file under src/
//   files     content/en/<id>.md and src/tools/<id>.js; a RESULTS line; a TOOL_TESTS line for each of TOOL_IDS (e2e.cjs
//             "TOOL_TESTS: one line for each of TOOL_IDS"); each file tool named in a SECTIONS line
//   guides    every slug in `guides` is a guide (content/en/guides/<slug>.md); a tool page that is not a calculator links
//             2 guides or more (its `guides` and the guide links of its article: e2e.cjs "related guides")
//   ko name   a name for the Korean pages' menus: name.ko, or UI.ko.toolNames[id] (else an English name on a Korean page)
//   keys      no key written twice in one object of tools.mjs (tests/tool-strings.test.mjs, run from here)
//   home      the home page's short list (UI.en.homeStart) names tools only, none of them kept out of search
//   records   with --records <json file>: an entry for each tool id with track (rare, general, new: the three lanes of DISCOVERY.md §0, 2026-12-21; or unknown), live_since
//             (a date or null) and note (the per-tool records kept next to the site, read only when named)
//   search    with --records: the tools kept out of search results in tools.mjs (`search: false`: noindex and not in
//             sitemap.xml) are exactly the ones whose record says so, { state: 'out', since: <date>, why }. A tool cannot
//             leave the search, or come back, by one line in one of the two files (2026-12-23). The record of one that
//             came back is { state: 'in', … } or no `search`. The built pages: tests/search-out.test.mjs
// Each rule is also run on copies broken on purpose, which must each fail on that rule alone.
// Usage: node tests/registration.test.mjs [--records <file>] [--list]   exit 0 when every tool is registered
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { SITE, toolTestsOf } from './tool-tests.mjs';

const argv = process.argv.slice(2), recordsFile = argv.includes('--records') ? argv[argv.indexOf('--records') + 1] : null;
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(SITE, f));

// ---------- what e2e.cjs expects, read from its text ----------
const lineValue = (text, name) => {
  const l = text.split('\n').find((x) => x.startsWith(`const ${name} = [`));
  if (!l) throw new Error(`tests/e2e.cjs: no line "const ${name} = [`);
  return Function(`"use strict"; return ${l.slice(l.indexOf('=') + 1).replace(/;\s*(\/\/.*)?$/, '')};`)();
};
export function e2eExpects(text) {
  const at = text.indexOf('assert.deepEqual(declared, ['), end = text.indexOf("], 'shared scripts declared in tools.mjs uses')", at);
  const png = text.match(/^\s*const PNG_EXTRA = (\[[^\]]*\]);/m);
  if (at < 0 || end < 0 || !png) throw new Error('tests/e2e.cjs: the list of declared shared scripts (or PNG_EXTRA) not found');
  const declared = Function('PNG_EXTRA', `"use strict"; return ${text.slice(at + 'assert.deepEqual(declared, '.length, end + 1)};`)(Function(`"use strict"; return ${png[1]};`)());
  const s = text.indexOf('// SECTIONS-BEGIN'), e = text.indexOf('];', s);
  const sectionTools = new Set([...text.slice(s, e).matchAll(/tools: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])));
  return { toolIds: lineValue(text, 'TOOL_IDS'), calcIds: lineValue(text, 'CALC_IDS'), declared, toolTests: toolTestsOf(text), sectionTools };
}

// ---------- the rules: [rule, what is wrong] for each problem ----------
export function problems({ TOOLS, GROUPS, RESULTS, UI, e2e, exists, read, records }) {
  const out = [], bad = (rule, what) => out.push([rule, what]);
  const ids = TOOLS.map((t) => t.id), want = [...e2e.toolIds, ...e2e.calcIds];
  if (ids.join(' ') !== want.join(' ')) {
    const k = ids.findIndex((id, i) => id !== want[i]);
    bad('order', `tools.mjs TOOLS and e2e.cjs TOOL_IDS + CALC_IDS part at place ${k + 1}: ${ids[k] ?? '(end)'} / ${want[k] ?? '(end)'}`);
  }
  for (const id of ids.filter((x, i) => ids.indexOf(x) !== i)) bad('order', `${id} twice in TOOLS`);
  for (const t of TOOLS) if (!GROUPS.some((g) => g.id === t.group)) bad('order', `${t.id}: group ${t.group} is not in GROUPS`);
  const declared = [...new Set(TOOLS.flatMap((t) => t.uses || []))];
  if (declared.join(' ') !== e2e.declared.join(' ')) {
    const k = declared.findIndex((u, i) => u !== e2e.declared[i]);
    bad('uses', `the shared scripts of uses in TOOLS order and the list in e2e.cjs part at place ${k + 1}: ${declared[k] ?? '(end)'} / ${e2e.declared[k] ?? '(end)'}`);
  }
  for (const u of declared) if (!exists(u)) bad('uses', `${u}: in uses, no such file`);
  for (const t of TOOLS) {
    const calc = e2e.calcIds.includes(t.id);
    for (const f of [`content/en/${t.id}.md`, `src/tools/${t.id}.js`]) if (!exists(f)) bad('files', `${t.id}: no ${f}`);
    if (!RESULTS[t.id]) bad('files', `${t.id}: no RESULTS line`);
    if (!calc && !e2e.sectionTools.has(t.id)) bad('files', `${t.id}: in no SECTIONS line of e2e.cjs`);
    const own = (t.guides || []).filter((g) => exists(`content/en/guides/${g}.md`));
    for (const g of (t.guides || []).filter((x) => !own.includes(x))) bad('guides', `${t.id}: guide ${g} does not exist`);
    const article = exists(`content/en/${t.id}.md`) ? read(`content/en/${t.id}.md`) : '';
    const linked = (article.match(/\]\(\/en\/guides\/[^)\s/]+\/\)/g) || []).length;
    if (!calc && own.length + linked < 2) bad('guides', `${t.id}: ${own.length + linked} related guide links on its page (2 or more)`);
    if (!(t.name && t.name.ko) && !(UI.ko && UI.ko.toolNames && UI.ko.toolNames[t.id])) bad('ko name', `${t.id}: no name.ko and no UI.ko.toolNames entry`);
  }
  const tt = Object.keys(e2e.toolTests);
  for (const id of e2e.toolIds.filter((x) => !tt.includes(x))) bad('files', `${id}: no TOOL_TESTS line`);
  for (const id of tt.filter((x) => !e2e.toolIds.includes(x))) bad('files', `TOOL_TESTS line ${id}: not in TOOL_IDS`);
  // the home page's short list: every id a tool, none of them kept out of search (e2e reads the same on the built page;
  // 2026-12-24: a tool taken out of search was still in the list, and only the full run before a deploy said so)
  for (const id of UI.en.homeStart.ids) {
    const t = TOOLS.find((x) => x.id === id);
    if (!t || t.search === false) bad('home', `${id}: in the home page's short list (UI.en.homeStart), but ${t ? 'kept out of search' : 'not a tool'}`);
  }
  if (records) {
    for (const id of ids) {
      const r = records[id];
      if (!r) { bad('records', `${id}: no entry`); continue; }
      if (!['rare', 'general', 'new', 'unknown'].includes(r.track)) bad('records', `${id}: track ${JSON.stringify(r.track)}`);
      if (!(r.live_since === null || /^\d{4}-\d\d-\d\d$/.test(r.live_since || ''))) bad('records', `${id}: live_since ${JSON.stringify(r.live_since)}`);
      if (!r.note) bad('records', `${id}: no note`);
    }
    for (const t of TOOLS.filter((x) => records[x.id])) {
      const s = records[t.id].search;
      if (s !== undefined && !(s && ['out', 'in'].includes(s.state) && /^\d{4}-\d\d-\d\d$/.test(s.since || '') && typeof s.why === 'string' && s.why.trim())) bad('search', `${t.id}: its record's search is ${JSON.stringify(s)}; wanted { state: 'out' or 'in', since: <date>, why: <text> }`);
      else if (t.search === false && s?.state !== 'out') bad('search', `${t.id}: search: false in tools.mjs, but its record does not say it is out of search`);
      else if (t.search !== false && s?.state === 'out') bad('search', `${t.id}: its record says it is out of search, but tools.mjs has no search: false`);
    }
  }
  return out;
}

// ---------- the site as it is ----------
const M = await import(pathToFileURL(path.join(SITE, 'tools.mjs')).href);
const e2e = e2eExpects(read('tests/e2e.cjs'));
const records = recordsFile ? JSON.parse(fs.readFileSync(path.resolve(recordsFile), 'utf8')) : null;
const real = { TOOLS: M.TOOLS, GROUPS: M.GROUPS, RESULTS: M.RESULTS, UI: M.UI, e2e, exists, read, records };
let n = 0;

// ---------- copies broken on purpose: each fails on its rule, and on no other ----------
const T = (f) => M.TOOLS.map((t, i) => f(t, i) ?? t);
const id = (k) => M.TOOLS[k].id;
// a records file in good form: every tool, the ones kept out of search named so
const goodRecords = (f = (t, r) => r) => Object.fromEntries(M.TOOLS.map((t, i) => [t.id, f(t, { track: 'general', live_since: null, note: 'x', ...(t.search === false ? { search: { state: 'out', since: '2026-12-23', why: 'x' } } : {}) }, i)]));
const outTool = M.TOOLS.find((t) => t.search === false), inTool = M.TOOLS.find((t) => t.search !== false && !M.UI.en.homeStart.ids.includes(t.id)); // not one of the home page's short list: that is a rule of its own
// a file tool whose article links no guide and whose list has 2 or more
const noLinks = M.TOOLS.find((t) => !e2e.calcIds.includes(t.id) && (t.guides || []).length >= 2 && !/\]\(\/en\/guides\//.test(read(`content/en/${t.id}.md`)));
assert.ok(noLinks, 'a tool to break: guides in its list only'); n++;
const SELF = [
  ['two tools swapped', { TOOLS: (() => { const t = [...M.TOOLS]; [t[3], t[4]] = [t[4], t[3]]; return t; })(), e2e: { ...e2e, declared: (() => { const t = [...M.TOOLS]; [t[3], t[4]] = [t[4], t[3]]; return [...new Set(t.flatMap((x) => x.uses || []))]; })() } }, 'order'],
  ['a tool in a group that does not exist', { TOOLS: T((t, i) => (i === 2 ? { ...t, group: 'nope' } : null)) }, 'order'],
  ['a shared script moved in a uses list', { TOOLS: T((t) => ((t.uses || []).length >= 2 ? { ...t, uses: [...t.uses].reverse() } : null)) }, 'uses'],
  ['a tool with one related guide (its article links none)', { TOOLS: T((t) => (t.id === noLinks.id ? { ...t, guides: t.guides.slice(0, 1) } : null)) }, 'guides', (rs) => rs.length === 1 && rs[0][1].startsWith(noLinks.id + ':')],
  ['a guide that does not exist', { TOOLS: T((t) => (t.id === 'merge-pdf' ? { ...t, guides: [...t.guides, 'no-such-guide'] } : null)) }, 'guides'],
  ['a tool without a Korean name', { TOOLS: T((t) => (t.id === 'merge-pdf' ? { ...t, name: { en: t.name.en } } : null)) }, 'ko name'],
  ['a Korean name only in UI.ko.toolNames, taken out', { UI: { ...M.UI, ko: { ...M.UI.ko, toolNames: {} } } }, 'ko name', (rs) => rs.length === Object.keys(M.UI.ko.toolNames || {}).length && rs.length > 0],
  ['a tool of the home page\'s short list taken out of search', { TOOLS: T((t) => (t.id === M.UI.en.homeStart.ids[0] ? { ...t, search: false } : null)) }, 'home', (rs) => rs.length === 1],
  ['a name in the home page\'s short list that is no tool', { UI: { ...M.UI, en: { ...M.UI.en, homeStart: { ...M.UI.en.homeStart, ids: [...M.UI.en.homeStart.ids, 'no-such-tool'] } } } }, 'home', (rs) => rs.length === 1],
  ['no RESULTS line', { RESULTS: Object.fromEntries(Object.entries(M.RESULTS).filter(([k]) => k !== id(5))) }, 'files'],
  ['no TOOL_TESTS line', { e2e: { ...e2e, toolTests: Object.fromEntries(Object.entries(e2e.toolTests).filter(([k]) => k !== id(6))) } }, 'files'],
  ['no SECTIONS line', { e2e: { ...e2e, sectionTools: new Set([...e2e.sectionTools].filter((x) => x !== id(7))) } }, 'files'],
  ['no tool script', { exists: (f) => f !== `src/tools/${id(8)}.js` && exists(f) }, 'files'],
  ['a records file without one tool', { records: Object.fromEntries(Object.entries(goodRecords()).slice(1)) }, 'records'],
  ['a records entry with a made-up track', { records: goodRecords((t, r, i) => ({ ...r, track: i ? 'rare' : 'popular', live_since: '2026-12-01' })) }, 'records'],
  ['a tool flagged search: false that its record does not name', { TOOLS: T((t) => (t === inTool ? { ...t, search: false } : null)), records: goodRecords() }, 'search', (rs) => rs.length === 1],
  ['a record that says out of a tool with no flag', { records: goodRecords((t, r) => (t === inTool ? { ...r, search: { state: 'out', since: '2026-12-23', why: 'x' } } : r)) }, 'search', (rs) => rs.length === 1],
  ['a record of search without a reason', { records: goodRecords((t, r) => (t === inTool ? { ...r, search: { state: 'in', since: '2026-12-23', why: '' } } : r)) }, 'search', (rs) => rs.length === 1],
  ...(outTool ? [
    ['a flag taken out of tools.mjs, its record left', { TOOLS: T((t) => { if (t !== outTool) return null; const { search, ...o } = t; return o; }), records: goodRecords() }, 'search', (rs) => rs.length === 1],
    ['a record taken out, its flag left', { records: goodRecords((t, r) => { if (t !== outTool) return r; const { search, ...o } = r; return o; }) }, 'search', (rs) => rs.length === 1],
  ] : []),
];
for (const [what, over, rule, more] of SELF) {
  const rs = problems({ ...real, records: null, ...over });
  assert.ok(rs.length > 0 && rs.every(([r]) => r === rule) && (!more || more(rs)), `broken on purpose (${what}): wanted only "${rule}", got ${JSON.stringify(rs).slice(0, 400)}`);
  n++;
}
// a records file with every tool in good form: no problem
assert.deepEqual(problems({ ...real, records: goodRecords() }), []); n++;
// one that came back to search, with its record kept
assert.deepEqual(problems({ ...real, records: goodRecords((t, r) => (t === inTool ? { ...r, search: { state: 'in', since: '2027-01-05', why: 'x' } } : r)) }), []); n++;

// ---------- the site ----------
const found = problems(real);
if (argv.includes('--list')) for (const [r, w] of found) console.log(`${r}: ${w}`);
assert.deepEqual(found.map(([r, w]) => `${r}: ${w}`), [], `tools not registered in full (${found.length})`); n++;
// the duplicate keys of tools.mjs: its own test
const ts = spawnSync(process.execPath, [path.join(SITE, 'tests', 'tool-strings.test.mjs')], { encoding: 'utf8' });
assert.equal(ts.status, 0, 'tests/tool-strings.test.mjs:\n' + ts.stdout + ts.stderr); n++;
console.log(`registration.test: ${M.TOOLS.length} tools registered (order, uses, files, guides, Korean names${records ? `, records of ${recordsFile}, ${M.TOOLS.filter((t) => t.search === false).length} out of search there and in tools.mjs` : ''}; ${SELF.length} copies broken on purpose each caught by its rule; ${ts.stdout.trim().split('\n').pop()}), ${n} checks`);
