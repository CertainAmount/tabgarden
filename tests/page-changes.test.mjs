#!/usr/bin/env node
// tests/page-changes.mjs on made-up deploys (no network, no build): each case must stop or go as written. Also the
// reading of a page (scripts/page-text.mjs): the own date is apart from the text, script and style are not text.
// Usage: node tests/page-changes.test.mjs   exit 0 = every case as written
import assert from 'node:assert/strict';
import { compare, indexState, pageOf, hash, stateProblem, SITEWIDE_PAGES } from './page-changes.mjs';
import { exceptionsFor, addDays } from './guard-common.mjs';

const T = '2026-12-22';
const page = (body, date = '2026-12-01T10:00:00+09:00') => `<html><head><title>T</title><meta name="description" content="D"><script>var x=${Math.random()}</script></head><body><main><h1>H</h1><p>${body}</p><p class="meta">Built: <a href="/">about</a>. Last updated: <time datetime="${date}">${date.slice(0, 10)}</time></p></main><footer>Foot</footer></body></html>`;
let n = 0;
// the reading
{
  const a = pageOf(page('same words', '2026-12-01T10:00:00+09:00'), 'L1'), b = pageOf(page('same words', '2026-12-05T10:00:00+09:00'), 'L1');
  assert.equal(a.text, b.text, 'the own date is not part of the text'); assert.notEqual(a.time, b.time, 'the own date is read apart'); n += 2;
  assert.equal(pageOf(page('x').replace('var x', 'var yy'), 'L').text, pageOf(page('x'), 'L').text, 'a script is not text'); n++;
  assert.notEqual(pageOf(page('x').replace('Foot', 'Foot2'), 'L').text, pageOf(page('x'), 'L').text, 'the footer is text (a menu or footer change is a change)'); n++;
  const list = (d) => `<html><body><main><ul><li>A <time datetime="${d}">${d}</time></li></ul></main></body></html>`;
  assert.notEqual(pageOf(list('2026-12-01'), 'L').text, pageOf(list('2026-12-02'), 'L').text, 'a listed date that is not the page\'s own (sitemap page) is text'); n++;
}

// made-up deploys: P pages, each { text, lastmod, time }
const pages = (k, f = () => null) => Object.fromEntries(Array.from({ length: k }, (_, i) => { const p = `/en/p${i}/`; return [p, f(i) || { text: hash('t' + i), lastmod: 'L' + i, time: 'L' + i }]; }));
const prev = (extra = {}) => ({ pages: pages(30), sitewide: [], ...extra });
const edit = (k, also = {}) => pages(30, (i) => (i < k ? { text: hash('new' + i), lastmod: 'M' + i, time: 'M' + i, ...also } : null));
const R = (pairs) => pairs.map(([date, ratio]) => ({ date, indexed: Math.round(ratio * 100), tools: 100, ratio }));
const calm = R([['2026-12-20', 0.80], ['2026-12-21', 0.80], [T, 0.81]]);
const fell = R([['2026-12-20', 0.88], ['2026-12-21', 0.667], [T, 0.627]]);             // the readings of 12-20..22
const fellStable = R([['2026-12-18', 0.88], ['2026-12-19', 0.66], ['2026-12-20', 0.64], ['2026-12-21', 0.65]]);
const fellOnce = R([['2026-12-20', 0.88], ['2026-12-21', 0.66], [T, 0.65]]);           // only one reading after the fall
const CH = '## 2026-12-20 예시\n- 운영자 말(그대로): 「이번 주 틀 변경은 한 번 더 해도 된다」';
const exc = (q, guard = 'sitewide', until = '2026-12-30') => exceptionsFor('sitewide', T, { exceptions: [{ guard, until, quote: q }] }, CH);
const CASES = [
  // [what, prev state, next pages, options, stop?]
  ['nothing changed', prev(), pages(30), { reads: fell }, false],
  ['same text, lastmod moved', prev(), pages(30, (i) => (i === 3 ? { text: hash('t3'), lastmod: 'X', time: 'X' } : null)), { reads: calm }, true],
  ['same text, only the shown date moved', prev(), pages(30, (i) => (i === 3 ? { text: hash('t3'), lastmod: 'L3', time: 'X' } : null)), { reads: calm }, true],
  ['other text, same lastmod', prev(), pages(30, (i) => (i === 3 ? { text: hash('z'), lastmod: 'L3', time: 'L3' } : null)), { reads: calm }, true],
  ['other text, an earlier lastmod', { pages: { '/en/a/': { text: hash('a'), lastmod: '2026-12-20T10:00:00+09:00', time: null } } }, { '/en/a/': { text: hash('b'), lastmod: '2026-12-19T10:00:00+09:00', time: null } }, { reads: calm }, true],
  ['other text, a later lastmod', { pages: { '/en/a/': { text: hash('a'), lastmod: '2026-12-20T10:00:00+09:00', time: null } } }, { '/en/a/': { text: hash('b'), lastmod: '2026-12-20T02:00:00Z', time: null } }, { reads: calm }, false],
  ['9 pages changed, index fell', prev(), edit(SITEWIDE_PAGES - 1), { reads: fell }, false],
  ['10 pages changed, index fell and not stable', prev(), edit(SITEWIDE_PAGES), { reads: fell }, true],
  ['10 pages changed, one reading after the fall', prev(), edit(SITEWIDE_PAGES), { reads: fellOnce }, true],
  ['10 pages changed, stable twice after the fall', prev(), edit(SITEWIDE_PAGES), { reads: fellStable }, false],
  ['10 pages changed, index calm', prev(), edit(SITEWIDE_PAGES), { reads: calm }, false],
  ['10 pages changed, a site-wide deploy 6 days ago', prev({ sitewide: [{ date: '2026-12-16', changed: 40 }] }), edit(SITEWIDE_PAGES), { reads: calm }, true],
  ['10 pages changed, a site-wide deploy 7 days ago', prev({ sitewide: [{ date: '2026-12-15', changed: 40 }] }), edit(SITEWIDE_PAGES), { reads: calm }, false],
  ['10 pages changed, a stale reading', prev(), edit(SITEWIDE_PAGES), { reads: R([['2026-12-10', 0.9]]) }, true],
  ['10 pages changed, no reading', prev(), edit(SITEWIDE_PAGES), { reads: [] }, true],
  ['only new pages added (20)', prev(), { ...pages(30), ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/en/n${i}/`, { text: hash('n' + i), lastmod: 'N', time: 'N' }])) }, { reads: fell }, false],
  ['a new tool: 1 new page + home, list and 3 neighbours changed', prev(), { ...edit(5), '/en/new/': { text: hash('new'), lastmod: 'N', time: 'N' } }, { reads: fell }, false],
  ['10 pages changed, index fell, the operator quoted', prev(), edit(SITEWIDE_PAGES), { reads: fell, exc: exc('이번 주 틀 변경은 한 번 더 해도 된다') }, false],
  ['10 pages changed, index fell, a quote not in changes.md', prev(), edit(SITEWIDE_PAGES), { reads: fell, exc: exc('틀 변경은 언제든 해도 된다') }, true],
  ['10 pages changed, index fell 5.0 points exactly (not more than 5)', prev(), edit(SITEWIDE_PAGES), { reads: R([['2026-12-20', 0.90], ['2026-12-21', 0.85], [T, 0.85]]) }, false],
  ['10 pages changed, index fell 5.1 points', prev(), edit(SITEWIDE_PAGES), { reads: R([['2026-12-20', 0.90], ['2026-12-21', 0.849], [T, 0.849]]) }, true],
  ['10 pages changed, index slid 4.9 points a day for 5 days', prev(), edit(SITEWIDE_PAGES), { reads: R([['2026-12-17', 0.90], ['2026-12-18', 0.851], ['2026-12-19', 0.802], ['2026-12-20', 0.753], ['2026-12-21', 0.704], [T, 0.655]]) }, true],
  ['10 pages changed, index rose and settled (no fall)', prev(), edit(SITEWIDE_PAGES), { reads: R([['2026-12-17', 0.80], ['2026-12-18', 0.82], ['2026-12-19', 0.83], ['2026-12-20', 0.83], ['2026-12-21', 0.84], [T, 0.84]]) }, false],
  ['10 pages changed, index fell, an exception quoting a piece of the operator\'s words', prev(), edit(SITEWIDE_PAGES), { reads: fell, exc: exc('틀 변경은 한 번 더 해도 된다') }, true],
  ['10 pages changed, index fell, a pace exception only', prev(), edit(SITEWIDE_PAGES), { reads: fell, exc: exc('이번 주 틀 변경은 한 번 더 해도 된다', 'pace') }, true],
  ['the operator quoted, but a date moved without text', prev(), pages(30, (i) => (i === 3 ? { text: hash('t3'), lastmod: 'X', time: 'X' } : null)), { reads: calm, exc: exc('이번 주 틀 변경은 한 번 더 해도 된다') }, true],
];
for (const [what, p, next, o, stop] of CASES) {
  const r = compare(p, next, { today: T, ...o });
  assert.equal(r.fails.length > 0, stop, `broken on purpose (${what}): wanted ${stop ? 'a stop' : 'a go'}, got ${JSON.stringify(r.fails).slice(0, 300) || 'no stop'}`);
  n++;
}
// own content (main) beside the whole seen text: a menu or list line on every page is not a change of the pages
{
  const M = (k, f = () => null) => Object.fromEntries(Array.from({ length: k }, (_, i) => [`/en/p${i}/`, f(i) || { text: hash('t' + i), main: hash('m' + i), lastmod: 'L' + i, time: 'L' + i }]));
  const pv = { pages: M(30), sitewide: [] };
  const MC = [
    ['a menu line on all 30 pages (whole text changed, own content and dates the same)', M(30, (i) => ({ text: hash('menu' + i), main: hash('m' + i), lastmod: 'L' + i, time: 'L' + i })), false],
    ['own content of 10 pages changed with their dates, index fell', M(30, (i) => (i < 10 ? { text: hash('x' + i), main: hash('y' + i), lastmod: 'M' + i, time: 'M' + i } : null)), true],
    ['own content of 9 pages changed with their dates, index fell', M(30, (i) => (i < 9 ? { text: hash('x' + i), main: hash('y' + i), lastmod: 'M' + i, time: 'M' + i } : null)), false],
    ['a menu line only, but the date moved', M(30, (i) => (i === 2 ? { text: hash('menu'), main: hash('m2'), lastmod: 'X', time: 'X' } : null)), true],
    ['own content changed, date the same', M(30, (i) => (i === 2 ? { text: hash('t2'), main: hash('other'), lastmod: 'L2', time: 'L2' } : null)), true],
  ];
  for (const [what, next, stop] of MC) {
    const r = compare(pv, next, { today: T, reads: fell });
    assert.equal(r.fails.length > 0, stop, `broken on purpose (${what}): wanted ${stop ? 'a stop' : 'a go'}, got ${JSON.stringify(r.fails).slice(0, 300) || 'no stop'}`);
    n++;
  }
  const r = compare(pv, MC[0][1], { today: T, reads: fell });
  assert.equal(r.nextState.seen_changed, 30, 'the whole seen text change is recorded'); assert.equal(r.nextState.sitewide.length, 0, 'a menu line is not a site-wide deploy'); n += 2;
  CASES.push(...MC);
}
// (c) titles: made-up deploys with heads
{
  const H = (i, t = 'T' + i) => ({ title: t, description: 'D' + i, h1: 'H' + i });
  const st = (since = {}) => ({ sitewide: [], pages: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/en/p${i}/`, { text: hash('t' + i), lastmod: 'L' + i, time: 'L' + i, head: H(i), headSince: since[i] ?? null }])) });
  const nx = (k, over = {}) => Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/en/p${i}/`, i < k ? { text: hash('n' + i), lastmod: 'M' + i, time: 'M' + i, head: { ...H(i), title: 'New ' + i, ...over } } : { text: hash('t' + i), lastmod: 'L' + i, time: 'L' + i, head: H(i) }]));
  const tc = (q, guard = 'titles') => exceptionsFor('titles', T, { exceptions: [{ guard, until: '2026-12-30', quote: q }] }, CH.replace('틀 변경은 한 번 더 해도 된다', '제목 하나 더 바꿔도 된다'));
  const TC = [
    ['one live title changed, never changed before', st(), nx(1), {}, false],
    ['one live title changed, changed 59 days ago', st({ 0: addDays(T, -59) }), nx(1), {}, true],
    ['one live title changed, changed 60 days ago', st({ 0: addDays(T, -60) }), nx(1), {}, false],
    ['two live titles changed in one deploy', st(), nx(2), {}, false],
    ['three live titles changed in one deploy', st(), nx(3), {}, true],
    ['only the description of three pages', st(), Object.fromEntries(Object.entries(nx(3)).map(([p, v], i) => [p, i < 3 ? { ...v, head: { ...H(i), description: 'other' } } : v])), {}, true],
    ['only the h1 of one page changed again', st({ 0: addDays(T, -10) }), Object.fromEntries(Object.entries(nx(1)).map(([p, v], i) => [p, i < 1 ? { ...v, head: { ...H(i), h1: 'other' } } : v])), {}, true],
    ['new pages with their first titles (5)', st(), { ...nx(0), ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`/en/n${i}/`, { text: hash('x' + i), lastmod: 'N', time: 'N', head: H(90 + i) }])) }, {}, false],
    ['three titles, the operator quoted', st(), nx(3), { excTitles: tc('이번 주 제목 하나 더 바꿔도 된다') }, false],
    ['three titles, only a piece of the operator\'s quote', st(), nx(3), { excTitles: tc('제목 하나 더 바꿔도 된다') }, true],
    ['three titles, no such operator line', st(), nx(3), { excTitles: tc('제목은 언제든 바꿔도 된다') }, true],
    ['three titles, a sitewide exception only', st(), nx(3), { excTitles: tc('이번 주 제목 하나 더 바꿔도 된다', 'sitewide') }, true],
  ];
  for (const [what, p, next, o, stop] of TC) {
    const r = compare(p, next, { today: T, reads: calm, ...o });
    assert.equal(r.fails.length > 0, stop, `broken on purpose (${what}): wanted ${stop ? 'a stop' : 'a go'}, got ${JSON.stringify(r.fails).slice(0, 300) || 'no stop'}`);
    n++;
  }
  // the next state: a changed head gets today, an unchanged one keeps its day, a new page has none
  const r = compare(st({ 1: '2026-11-30' }), { ...nx(1), '/en/new/': { text: 'n', lastmod: 'N', time: 'N', head: H(9) } }, { today: T, reads: calm });
  assert.deepEqual([r.nextState.pages['/en/p0/'].headSince, r.nextState.pages['/en/p1/'].headSince, r.nextState.pages['/en/p2/'].headSince, r.nextState.pages['/en/new/'].headSince], [T, '2026-11-30', null, null]); n++;
  CASES.push(...TC);
}
// the record of a site-wide deploy goes into the next state; a small one does not
assert.equal(compare(prev(), edit(SITEWIDE_PAGES), { today: T, reads: calm }).nextState.sitewide.length, 1); n++;
assert.equal(compare(prev(), edit(3), { today: T, reads: calm }).nextState.sitewide.length, 0); n++;
// the index state of the real readings shape: fell 88 -> 66.7, then 62.7: not stable
{ const s = indexState(fell, T); assert.ok(s.fallen && !s.stable && !s.stale); n++; }
// the real readings of 2026-12-20..22 (91.7, 67.6, 62.7): fallen, not stable
{ const s = indexState(R([['2026-12-19', 0.930], ['2026-12-20', 66 / 72], ['2026-12-21', 50 / 74], [T, 47 / 75]]), T); assert.ok(s.fallen && !s.stable && !s.stale); n++; }
// a last-deploy state with no pages cannot be compared with (every page would pass as new): cannot tell
for (const bad of [{}, { pages: {} }, { pages: [] }, null, { pages: { '/a/': {} } }]) { assert.ok(stateProblem(bad), `state ${JSON.stringify(bad)} taken as comparable`); n++; }
assert.equal(stateProblem(prev()), null); n++;
// a reading dated after today lets nothing through (stale)
{ const s = indexState(R([[T, 0.9], ['2026-12-23', 0.9]]), T); assert.ok(s.stale && s.future); n++; }
// a page without <main> is counted by its whole seen text, not as an empty own content, and is named in the log
{
  const doc = (body, dt) => `<html><head><title>T</title><meta name="description" content="D"></head><body><div><h1>H</h1><p>${body}</p><p class="meta">Last updated: <time datetime="${dt}">x</time></p></div></body></html>`;
  const a = pageOf(doc('one', '2026-12-01'), 'A'), b = pageOf(doc('two', '2026-12-01'), 'A');
  assert.notEqual(a.main, b.main, 'a page without <main>: a body change is a change'); n++;
  const r = compare({ pages: { '/n/': a } }, { '/n/': b }, { today: T, reads: calm });
  assert.ok(r.fails.some((f) => f.includes('/n/')) && r.notes.some((x) => x.includes('without <main>') && x.includes('/n/')), 'no-main page: a stop for text without a date, and named in the log'); n++;
}
// the site map page (a list of the other pages' days): not dated by its text but by the newest date it lists, and only it
{
  const at = '/en/sitemap/', D1 = '2026-12-22T02:00:00+09:00', D2 = '2026-12-22T11:00:00+09:00', D0 = '2026-12-20T02:00:00+09:00';
  const map = (...ds) => `<html><head><title>Site map</title></head><body><main><h1>Site map</h1><ul>${ds.map((d, i) => `<li><a href="/en/p${i}/">p${i}</a> <span class="meta">Last updated: <time datetime="${d}">${d.slice(0, 10)}</time></span></li>`).join('')}</ul></main></body></html>`;
  const was = { pages: { [at]: pageOf(map(D0, D1), D1) } };
  assert.equal(pageOf(map(D0, D1), D1).main, pageOf(map(D0, D2), D2).main, 'two times on one day read the same'); n++;
  for (const [what, p, html, lastmod, stop] of [
    ['a listed date moved within the day, the page with it', at, map(D0, D2), D2, false],
    ['a listed date moved within the day, the page not', at, map(D0, D2), D1, true],
    ['a page added to the list with an earlier date', at, map(D0, D1, D0), D1, false],
    ['a page added to the list, dated by the day of the change', at, map(D0, D1, D0), D2, true],
    ['the newest page gone: the date goes back', at, map(D0), D0, false],
    ['the newest page gone, the date kept', at, map(D0), D1, true],
    ['nothing changed but the date', at, map(D0, D1), D2, true],
    ['no date listed', at, map(), D1, true],
    ['another page with listed dates: rule (7) as for all, text without a date', '/en/list/', map(D0, D1, D0), D1, true],
    ['another page with listed dates: rule (7) as for all, a date without text', '/en/list/', map(D0, D2), D2, true],
  ]) {
    const r = compare({ pages: { [p]: was.pages[at] } }, { [p]: pageOf(html, lastmod) }, { today: T, reads: calm });
    assert.equal(r.fails.length > 0, stop, `site map page (${what}): wanted ${stop ? 'a stop' : 'a go'}, got ${JSON.stringify(r.fails).slice(0, 300) || 'no stop'}`); n++;
  }
}
console.log(`page-changes.test: ${CASES.length} made-up deploys judged as written; ${n} checks`);
