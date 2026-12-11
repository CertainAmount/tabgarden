#!/usr/bin/env node
// The words people search with must be in the head of the page that answers them (2026-12-11).
// tests/head-terms.json lists, per English tool or guide page, the words its head has to carry; the head is the
// <title>, the h1, the meta description, the first paragraph and the "Short answer" paragraph (tests/head-text.mjs reads
// them from tools.mjs and content/en the way build.mjs does). A word counts when the head holds it or a form of it
// (pages/page, separated/separate). Why: a page went out without a word most of its searches used ("separate"), found
// only from Search Console after it was live.
//   - every word of a listed page is in its head; a listed word is not a filler word (head-text.mjs STOP)
//   - every English tool and guide page has a list, or is in "debt"; the debt may only shrink (DEBT_MAX), a debt page
//     that now has a list, or that no longer exists, fails (take it out) — so a new page cannot go out without a list
//   - a listed page that no longer exists fails
//   node tests/head-terms.test.mjs                 the check on the sources, then the mutation cases
//   node tests/head-terms.test.mjs --dist <dir>    also: the built pages' <title>, h1 and meta description are the ones read
//                                                  from the sources (so the check reads what the build writes)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { SITE, pageHeads, headText, stems, stem, STOP, FIELDS } from './head-text.mjs';

const DEBT_MAX = 40; // 2026-12-11: 69 pages, 29 with a list (the pages Search Console showed with queries)

export function check(heads, data, debtMax = DEBT_MAX) {
  const fails = [];
  const lists = data.pages || {}, debt = data.debt || [];
  for (const [page, terms] of Object.entries(lists)) {
    if (!heads[page]) { fails.push(`${page}: listed but no such page`); continue; }
    if (!Array.isArray(terms) || !terms.length) { fails.push(`${page}: empty list`); continue; }
    const have = stems(headText(heads[page]));
    for (const w of terms) {
      if (STOP.has(w.toLowerCase())) fails.push(`${page}: "${w}" is a filler word, not a term`);
      else if (!have.has(stem(w))) fails.push(`${page}: "${w}" is not in the title, h1, description, first paragraph or Short answer`);
    }
  }
  for (const page of Object.keys(heads)) if (!lists[page] && !debt.includes(page)) fails.push(`${page}: no head terms (add the words its searchers use to tests/head-terms.json)`);
  for (const page of debt) {
    if (lists[page]) fails.push(`${page}: has a list and is still in debt (take it out of debt)`);
    if (!heads[page]) fails.push(`${page}: in debt but no such page (take it out)`);
  }
  if (new Set(debt).size !== debt.length) fails.push('debt: a page written twice');
  if (debt.length > debtMax) fails.push(`debt: ${debt.length} pages, at most ${debtMax} (the debt may only shrink)`);
  return fails;
}

const un = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function distCheck(heads, dist) {
  const fails = [];
  for (const [page, h] of Object.entries(heads)) {
    const f = path.join(dist, 'en', page, 'index.html');
    if (!fs.existsSync(f)) { fails.push(`${page}: no built page`); continue; }
    const html = fs.readFileSync(f, 'utf8');
    const title = un((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
    const h1 = un(((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '').replace(/<[^>]*>/g, ''));
    const desc = un((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '');
    if (!title.startsWith(h.title)) fails.push(`${page}: built title "${title}" is not "${h.title}"`);
    if (h1 !== h.h1) fails.push(`${page}: built h1 "${h1}" is not "${h.h1}"`);
    if (desc !== h.description) fails.push(`${page}: built description "${desc}" is not "${h.description}"`);
  }
  return fails;
}

const heads = await pageHeads();
const data = JSON.parse(fs.readFileSync(path.join(SITE, 'tests', 'head-terms.json'), 'utf8'));
const fails = check(heads, data);
assert.deepEqual(fails, [], 'head terms (tests/head-terms.json):\n' + fails.join('\n'));
const di = process.argv.indexOf('--dist');
if (di > 0) {
  const df = distCheck(heads, process.argv[di + 1]);
  assert.deepEqual(df, [], 'head terms, built pages:\n' + df.join('\n'));
}

// mutation cases: each break must make the check fail
const clone = (x) => JSON.parse(JSON.stringify(x));
const listed = Object.keys(data.pages);
let caught = 0;
const cases = [];
for (const page of listed) {
  // every listed word, taken out of every head field of its page (as a word, in any of its forms)
  for (const w of data.pages[page]) {
    const h = clone(heads); const s = stem(w);
    for (const k of FIELDS) h[page][k] = h[page][k].replace(/[\p{L}\p{N}]+(?:['’]\p{L}+)?/gu, (x) => (stem(x) === s ? 'zz' : x));
    cases.push([`${page} without "${w}"`, h, data]);
  }
}
{ const h = clone(heads); h['new-tool'] = { ...h[listed[0]] }; cases.push(['a new page with no list', h, data]); }
{ const d = clone(data); d.debt.push(listed[0]); cases.push(['a listed page in debt', heads, d]); }
{ const d = clone(data); d.debt.push('gone-tool'); cases.push(['a debt page that does not exist', heads, d]); }
{ const d = clone(data); d.pages['gone-tool'] = ['pdf']; cases.push(['a list for a page that does not exist', heads, d]); }
{ const d = clone(data); d.pages[listed[0]] = [...d.pages[listed[0]], 'the']; cases.push(['a filler word as a term', heads, d]); }
{ const d = clone(data); d.pages[listed[0]] = []; cases.push(['an empty list', heads, d]); }
{ const d = clone(data); const p = d.debt.shift(); delete d.pages[p]; cases.push(['a debt page dropped from debt without a list', heads, d]); }
{ const d = clone(data); const p = listed[0]; delete d.pages[p]; d.debt.push(p); cases.push(['the debt grown by one', heads, d]); }
for (const [name, h, d] of cases) {
  if (check(h, d).length) caught++;
  else console.error('not caught: ' + name);
}
assert.equal(caught, cases.length, `mutation cases caught ${caught} of ${cases.length}`);
// and a change that keeps the words passes: a reworded head with the same terms
{ const h = clone(heads); const p = listed[0]; h[p].first = h[p].first + ' ' + data.pages[p].join(' '); h[p].title = 'x'; h[p].h1 = 'x'; h[p].description = 'x'; assert.deepEqual(check(h, data), [], 'the same words in another field pass'); }
const nTerms = listed.reduce((n, p) => n + data.pages[p].length, 0);
console.log(`head terms: ${listed.length} pages with ${nTerms} words all in their heads, ${data.debt.length} pages in debt (at most ${DEBT_MAX})${di > 0 ? ', built titles, h1 and descriptions match the sources' : ''}; ${caught} of ${cases.length} mutations caught`);
