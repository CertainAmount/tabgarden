#!/usr/bin/env node
// scripts/page-dates.mjs on a small made-up site (no network, no build, no git): which date each page gets when it is
// built after a deploy, and what the check of a deploy (tests/page-changes.mjs) says of the result. The same cases run
// on copies of the script broken on purpose: each broken copy must fail at least one.
// Usage: node tests/page-dates.test.mjs [--deploy <deploy script> --full <full-run script>]   exit 0 = every case as written
//   with --deploy: the order of the deploy's stages and the one record its build, check and e2e share, read from the text
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as REAL from '../scripts/page-dates.mjs';
import { compare, pageOf } from './page-changes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.join(HERE, '..');
const TODAY = '2026-12-23', OLD = '2026-12-20T10:00:00+09:00', NEW = '2026-12-23T02:17:04+09:00', PAST = '2026-12-19T08:00:00+09:00', LATER = '2026-12-23T11:00:00+09:00';
const reads = [21, 22, 23].map((d) => ({ date: `2026-12-${d}`, indexed: 80, tools: 100, ratio: 0.8 }));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-page-dates-'));

// ---------- the made-up site: three tool pages, a page with no date of its own, and the site map page listing their dates ----------
const BASE = { a: { words: 'joins files', git: OLD }, b: { words: 'splits files', git: OLD }, c: { words: 'turns pages', git: OLD }, home: { words: 'the tools', git: OLD, plain: true } };
const doc = (id, p, date) => `<html><head><title>${id}</title><meta name="description" content="About ${id}"><script type="application/ld+json">{"dateModified":"${date}"}</script><script src="/${p.script || 'x'}.js"></script></head><body><nav>${p.menu || 'Menu'}</nav><main><h1>${id}</h1><p>${p.words}</p>${p.plain ? '' : `<p class="meta">Built: <a href="/">about</a>. Last updated: <time datetime="${date}">${date.slice(0, 10)}</time></p>`}<aside><ul><li>${p.menu || 'Other page'}</li></ul></aside></main></body></html>`;
// built with PD (the script, or a broken copy) after the deploy `record` (null: not given)
function build(PD, record, site) {
  const out = {};
  const put = (at, git, render) => { const r = PD.datePage(record, at, git, render); out[at] = { html: r.html, lastmod: r.date, how: r.how }; };
  for (const [id, p] of Object.entries(site)) put(`/en/${id}/`, p.git, (d) => doc(id, p, d));
  const listed = Object.entries(out).map(([at, x]) => [at, x.lastmod]);
  const newest = listed.map((x) => x[1]).reduce((x, y) => (Date.parse(y) > Date.parse(x) ? y : x));
  put('/en/sitemap/', newest, () => `<html><head><title>Site map</title></head><body><main><h1>Site map</h1><ul>${listed.map(([at, d]) => `<li><a href="${at}">${at}</a> <time datetime="${d}">${d.slice(0, 10)}</time></li>`).join('')}</ul></main></body></html>`);
  return out;
}
const stateOf = (out) => ({ commit: 'c0', sitewide: [], pages: Object.fromEntries(Object.entries(out).map(([at, x]) => [at, pageOf(x.html, x.lastmod)])) });
const change = (over) => Object.fromEntries(Object.entries({ ...BASE, ...over }).filter(([, p]) => p).map(([id, p]) => [id, { ...BASE[id], ...p }]));
const LIVE = stateOf(build(REAL, null, BASE)); // the last deploy

// [what, the site now, { page: [date, how] } wanted, pages the check stops on (null: goes), the site of the last deploy (BASE)]
// the site map page is dated by the newest date it lists, never by the record ('listed')
const same = [OLD, 'kept'], map = [OLD, 'listed'];
const CASES = [
  ['nothing changed', BASE, { a: same, home: same, sitemap: map }, null],
  ['the same words, a script committed since', change({ a: { git: NEW, script: 'y' }, home: { git: NEW } }), { a: same, b: same, home: same, sitemap: map }, null],
  ['other words with their commit', change({ a: { git: NEW, words: 'joins files and keeps bookmarks' } }), { a: [NEW, 'changed'], b: same, sitemap: [NEW, 'listed'] }, null],
  ['other words on a page that shows no date', change({ home: { git: NEW, words: 'more tools' } }), { home: [NEW, 'changed'], a: same, sitemap: [NEW, 'listed'] }, null],
  ['other words, the git date not newer', change({ a: { words: 'joins files, new text' } }), { a: [OLD, 'changed'] }, ['/en/a/']],
  ['other words, the git date earlier', change({ a: { git: PAST, words: 'joins files, new text' } }), { a: [PAST, 'changed'] }, ['/en/a/']],
  ['a new page', change({ d: { git: NEW, words: 'a new tool' } }), { d: [NEW, 'new'], a: same, sitemap: [NEW, 'listed'] }, null],
  ['a menu and list line on every page, scripts committed since', Object.fromEntries(Object.entries(BASE).map(([id, p]) => [id, { ...p, git: NEW, menu: 'New tool' }])), { a: same, b: same, c: same, home: same, sitemap: map }, null],
  // the site map page shows days, not times: its text can stay while a date it lists moves, and change while its newest does not
  ['a second change on the same day', change({ a: { git: LATER, words: 'joins files, again' } }), { a: [LATER, 'changed'], b: same, sitemap: [LATER, 'listed'] }, null, change({ a: { git: NEW } })],
  ['a new page committed before the newest date of the last deploy', change({ a: { git: NEW }, d: { git: PAST, words: 'a new tool' } }), { d: [PAST, 'new'], a: [NEW, 'kept'], sitemap: [NEW, 'listed'] }, null, change({ a: { git: NEW } })],
  ['a page taken away', change({ c: null }), { a: same, sitemap: map }, null],
  ['the page with the newest date taken away', change({ c: null }), { a: same, sitemap: map }, null, change({ c: { git: NEW } })],
  ['the same words, the git date earlier', change({ b: { git: PAST } }), { b: same, sitemap: map }, null],
];
// -> the sentences of what is not as written
function judge(PD) {
  const bad = [];
  const want = (ok, s) => { if (!ok) bad.push(s); };
  for (const [what, site, dates, stops, before] of CASES) {
    const live = before ? stateOf(build(REAL, null, before)) : LIVE, out = build(PD, live, site);
    for (const [id, [date, how]] of Object.entries(dates)) {
      const x = out[`/en/${id}/`];
      want(x.lastmod === date && x.how === how, `${what}: ${id} dated ${x.lastmod} (${x.how}), wanted ${date} (${how})`);
      const shown = [...x.html.matchAll(/<p class="meta">.*?<time datetime="([^"]+)">|"dateModified":"([^"]+)"/g)].map((m) => m[1] || m[2]);
      want(shown.every((d) => d === x.lastmod), `${what}: ${id} shows ${shown.join(', ')}, lastmod ${x.lastmod}`);
    }
    const r = compare(live, stateOf(out).pages, { today: TODAY, reads });
    want(r.dateOnly.length === 0, `${what}: the check finds a date moved without text: ${r.dateOnly.join(' ')}`);
    if (stops) want(r.fails.length > 0 && stops.every((p) => r.textOnly.includes(p)), `${what}: the check does not stop on ${stops.join(' ')}`);
    else want(r.fails.length === 0, `${what}: the check stops: ${r.fails.join(' ').slice(0, 200)}`);
  }
  { // not given: every page by git, as before there was a record
    const out = build(PD, PD.readRecord(undefined), change({ a: { git: NEW } }));
    want(out['/en/a/'].lastmod === NEW && out['/en/b/'].lastmod === OLD && Object.entries(out).every(([at, x]) => x.how === (at === '/en/sitemap/' ? 'listed' : 'git')), 'no record given: git dates');
  }
  { // a state written before `main` was kept is compared by the whole seen text
    const old = structuredClone(LIVE); for (const p of Object.values(old.pages)) delete p.main;
    const out = build(PD, old, change({ a: { git: NEW }, b: { git: NEW, words: 'other' } }));
    want(out['/en/a/'].how === 'kept' && out['/en/b/'].how === 'changed', 'a state without own-content hashes: compared by the whole text');
  }
  // a record that was named must be usable: nothing is guessed
  const file = path.join(tmp, 'record.json'), whole = JSON.stringify(LIVE);
  const cannot = (what, text) => {
    if (text === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, text);
    let e = null; try { PD.readRecord(file); } catch (x) { e = x; }
    want(e && e.message.includes('LAST_DEPLOY_PAGES='), `a record that is ${what} was taken as usable`);
  };
  cannot('missing', null); cannot('cut', whole.slice(0, whole.length >> 1)); cannot('empty', ''); cannot('without pages', '{}'); cannot('of no page', '{"pages":{}}');
  { const s = structuredClone(LIVE); delete s.pages['/en/b/'].lastmod; cannot('without a page\'s date', JSON.stringify(s)); }
  { const s = structuredClone(LIVE); delete s.pages['/en/b/'].text; cannot('without a page\'s hash', JSON.stringify(s)); }
  fs.writeFileSync(file, whole); want(Object.keys(PD.readRecord(file).pages).length === 5, 'a whole record is read');
  return bad;
}
assert.deepEqual(judge(REAL), []);

// ---------- broken on purpose: copies of the script with one change each ----------
const src = fs.readFileSync(path.join(SITE, 'scripts/page-dates.mjs'), 'utf8');
const KEEP = 'return sameOwn(was, { text: hash(s.text), main: ownHash(s) }) ? was.lastmod : null;';
const MUTANTS = [
  ['the recorded date is never used', KEEP, 'return null;'],
  ['the recorded date is used although the text changed', KEEP, 'return was.lastmod;'],
  ['pages compared by the whole text, menus and lists included', KEEP, 'return was.text === hash(s.text) ? was.lastmod : null;'],
  ['a page keeps the date in the list but shows the git date', 'html: kept === gitDate ? html : render(kept)', 'html'],
  ['a page without a recorded date is let through', 'if (bad) stop(', 'if (false) stop('],
  ['a state without own-content hashes never matches', ': a.text === b.text);', ': false);'],
  ['the site map page dated by the record like the others', "if (isSiteMap(pagePath)) return {", 'if (false) return {'],
  ['the site map page\'s rule on every page', "if (isSiteMap(pagePath)) return {", 'if (true) return {'],
  ['an unreadable record is taken as none', 'if (why ||= stateProblem(s)) stop(why);', 'if (why ||= stateProblem(s)) return null;'],
];
let k = 0;
for (const [what, from, to] of MUTANTS) {
  assert.equal(src.split(from).length, 2, `the line to break is not in scripts/page-dates.mjs once: ${from}`);
  const f = path.join(tmp, `broken-${++k}.mjs`);
  fs.writeFileSync(f, src.replace(from, () => to).replace("'./page-text.mjs'", JSON.stringify(pathToFileURL(path.join(SITE, 'scripts/page-text.mjs')).href)));
  const copy = await import(pathToFileURL(f).href); let bad; try { bad = judge(copy); } catch (e) { bad = [String(e)]; } // (a page left without a date cannot be drawn: noticed too)
  assert.ok(bad.length > 0, `broken on purpose (${what}): no case noticed`);
}

// ---------- the build: every page of the sitemap goes through putPage, so none has a date of its own ----------
const code = fs.readFileSync(path.join(SITE, 'build.mjs'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
assert.equal((code.match(/\baddUrl\(/g) || []).length, 2, 'build.mjs: addUrl is called by putPage only (its definition and one call)');
assert.ok((code.match(/\bputPage\(/g) || []).length >= 7, 'build.mjs: home, tools, guides, guide list, the other pages and the site map through putPage');

// ---------- the deploy script (its path from the caller; not in a copy of the public code) ----------
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i < 0 ? null : fs.readFileSync(process.argv[i + 1], 'utf8'); };
const lines = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').replace(/\\\n\s*/g, '');
let said = 'deploy script not given';
// what of the deploy script's text is not as it must be (null: nothing)
function deployProblem(text) {
  const d = lines(text), order = ['cp "$PC_STATE" "$PC_PREV"', 'node build.mjs --release', 'stage "c2 page changes"', 'page-changes.mjs check', 'shared-sentences.test.mjs --dist dist', 'PAGES_SHA=$(pages_sha)', 'stage "c e2e"', 'node tests/e2e.cjs', '"$(pages_sha)" = "$PAGES_SHA"', 'stage "d wrangler deploy"', 'DEPLOYED=1; DEPLOYED_AT=', 'cp "$PC_NEXT" "$PC_STATE"', 'stage "e propagation"'];
  const pos = order.map((x) => d.indexOf(x));
  for (const [i, x] of order.entries()) if (pos[i] < 0 || d.indexOf(x, pos[i] + 1) >= 0) return `not there once: ${x}`;
  if (pos.some((x, i) => i && x < pos[i - 1])) return 'the build, the page check, the e2e, the upload, and only then the new record: not in this order: ' + order.join(' < ');
  for (const cmd of ['node build.mjs --release', 'node tests/e2e.cjs']) { const l = given(d, cmd); if (l.length !== 1 || !/"\$\{CLEAN_ENV\[@\]\}" LAST_DEPLOY_PAGES="\$PC_PREV" /.test(l[0])) return `${cmd} is not given the copy of the record`; }
  if (!d.includes('--state "$PC_PREV" --next "$PC_NEXT"') || !/-u LAST_DEPLOY_PAGES\b/.test(d)) return 'the check does not read the same copy, or the caller\'s shell can name another';
  // a failed check of stage c2 ends the deploy: its else branch calls fail, and fail exits
  if (!/^fail\(\) \{[^\n]*; exit 1; \}$/m.test(d)) return 'fail does not exit 1';
  for (const cmd of ['page-changes.mjs check', 'shared-sentences.test.mjs --dist dist']) {
    const m = new RegExp(`^if run_bg [^\\n]*${cmd.replace(/\./g, '\\.')}[^\\n]*; then :; else\\n([\\s\\S]*?);? fi$`, 'm').exec(d);
    if (!m || !/(^|;)\s*fail "[^"]*/.test(m[1])) return `${cmd}: a failure does not stop the deploy`;
  }
  return null;
}
const given = (t, cmd) => t.split('\n').filter((l) => l.includes(cmd) && l.includes('CLEAN_ENV[@]'));
if (arg('deploy')) {
  const text = arg('deploy');
  assert.equal(deployProblem(text), null, 'deploy script');
  const broken = [['the page check only reported', 'fail "page changes against', 'echo "page changes against'], ['the shared sentences only reported', 'fail "shared sentences on this dist', 'echo "shared sentences on this dist'],
    ['the build without the record', 'LAST_DEPLOY_PAGES="$PC_PREV" PRIVATE', 'PRIVATE'], ['the new record written before the upload', 'PAGES_SHA=$(pages_sha)', 'PAGES_SHA=$(pages_sha); cp "$PC_NEXT" "$PC_STATE"'], ['fail that goes on', '>&2; exit 1; }\nstage()', '>&2; }\nstage()']];
  for (const [what, from, to] of broken) { assert.equal(text.split(from).length, 2, `the deploy script has once: ${from}`); assert.ok(deployProblem(text.replace(from, () => to)), `deploy script broken on purpose (${what}): not noticed`); }
  said = `deploy script: stages in order, one record, ${broken.length} broken copies noticed`;
  if (arg('full')) {
    const f = lines(arg('full'));
    for (const cmd of ['node build.mjs --release', 'node tests/e2e.cjs']) { const l = given(f, cmd); assert.ok(l.length === 1 && l[0].includes('LAST_DEPLOY_PAGES="$TMP/last-deploy-pages.json"'), `full-run script: ${cmd} is given the record`); }
    said += ', the full run too';
  }
}
console.log(`page-dates.test: ${CASES.length} made-up builds dated as written, 7 unusable records refused, ${MUTANTS.length} broken copies noticed; ${said}`);
