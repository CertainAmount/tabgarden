#!/usr/bin/env node
// The same sentence on most tool pages (2026-12-22, audit improve/2026-12-22-guideline-vs-device-audit.md row 5: "Built and
// measured by AI agents…" on 74 of 74, a measurement sentence on 30, the end headings "Guides for this tool" / "Related
// tools" on 73 of 74; nothing counted it, one check even asked for the line). Read from a built site.
//   sentence   a sentence of 6 words or more in the <main> lines of an English tool page (/en/<id>/ for each tools.mjs
//              id; scripts/page-text.mjs contentLines: without the tool's own controls, file picker and Start hint; cut
//              after . ! ?), dates as <DATE>
//   shared     on more than 40% (SHARE) of the English tool pages
//   allowed    tests/shared-sentences.json: the shared sentences as they were, each with its pages; a shared sentence
//              not in it fails, and the list may only shrink (LIST_MAX). A listed sentence on one more page passes: the
//              template puts those lines on every new page (decision of 2026-12-22); its count is printed, and a
//              listed one no longer shared is printed as "take it out"
//   end pair   the last two h2 of each English tool page, the most common pair and its pages: printed only (the
//              template adds them, a new page cannot leave them out; the template change waits in the site-wide bundle)
// Usage: node tests/shared-sentences.test.mjs [--dist <dir>]   without --dist only the broken-on-purpose cases on made-up
//        pages run (checks.sh runs it with --dist when dist/ is newer than the sources; deploy.sh on the release dist)
//        node tests/shared-sentences.test.mjs --dist <dir> --print   the shared sentences and the end pair, as JSON
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import { seen } from '../scripts/page-text.mjs';

export const SHARE = 0.40, WORDS = 6;
export const LIST_MAX = 3;                          // 2026-12-22: 3 shared sentences (75, 75 and 31 of 75 pages)
const RULE = 'guideline audit of 2026-12-22, row 5';
const DT = /(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}/g;
const words = (s) => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];

export const sentencesOf = (lines) => new Set(lines.flatMap((l) => l.replace(DT, '<DATE>').split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter((s) => words(s).length >= WORDS));
export function measure(pages) { // pages: [{ id, lines, h2 }]
  const count = new Map(), pairs = new Map();
  for (const p of pages) {
    for (const s of sentencesOf(p.lines)) count.set(s, (count.get(s) || 0) + 1);
    const k = JSON.stringify(p.h2.slice(-2)); pairs.set(k, (pairs.get(k) || 0) + 1);
  }
  const n = pages.length;
  const shared = Object.fromEntries([...count].filter(([, c]) => c / n > SHARE).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([s, c]) => [s, { pages: c, of: n }]));
  const [pair, pairPages] = [...pairs].sort((a, b) => b[1] - a[1])[0] || ['[]', 0];
  return { shared, count, n, end: { pair: JSON.parse(pair), pages: pairPages, of: n } };
}
export function check(m, allowed, max = { list: LIST_MAX }) {
  const fails = [], list = allowed.sentences || {};
  for (const [s, v] of Object.entries(m.shared)) {
    const a = list[s];
    if (!a) fails.push(`a sentence on ${v.pages} of ${v.of} tool pages (over ${SHARE * 100}%), not in tests/shared-sentences.json (${RULE}). Fix: say it in the page's own words, or keep it on fewer pages: ${s.slice(0, 160)}`);
  }
  if (Object.keys(list).length > max.list) fails.push(`tests/shared-sentences.json: ${Object.keys(list).length} sentences, at most ${max.list} (the list may only shrink)`);
  return fails;
}
// printed, not judged: each listed sentence's pages now, the listed ones no longer shared, the end pair
export const notesOf = (m, allowed) => [
  ...Object.entries(allowed.sentences || {}).map(([s, a]) => (m.shared[s] ? `listed: on ${m.shared[s].pages} of ${m.n} pages (written ${a.pages} of ${a.of}): ${s.slice(0, 80)}` : `listed but no longer shared (${m.count.get(s) || 0} of ${m.n} pages): take it out and lower LIST_MAX: ${s.slice(0, 80)}`)),
  `end pair ${JSON.stringify(m.end.pair)} on ${m.end.pages} of ${m.end.of} tool pages (printed only)`];
export function readDist(dist, ids) {
  return ids.map((id) => {
    const f = path.join(dist, 'en', id, 'index.html');
    if (!fs.existsSync(f)) throw new Error(`no built page ${f}`);
    const s = seen(fs.readFileSync(f, 'utf8'));
    return { id, lines: s.contentLines, h2: s.h2 };
  });
}

const argv = process.argv.slice(2), di = argv.indexOf('--dist');
const allowed = JSON.parse(fs.readFileSync(path.join(SITE, 'tests', 'shared-sentences.json'), 'utf8'));
let pages = null, real = null;
if (di >= 0) {
  const { TOOLS } = await import(path.join(SITE, 'tools.mjs'));
  pages = readDist(path.resolve(argv[di + 1]), TOOLS.map((t) => t.id));
  real = measure(pages);
  if (argv.includes('--print')) { console.log(JSON.stringify({ sentences: real.shared, end: real.end }, null, 1)); process.exit(0); }
  const fails = check(real, allowed);
  for (const x of notesOf(real, allowed)) console.log(x);
  assert.deepEqual(fails, [], 'shared sentences:\n' + fails.join('\n'));
}

// ---------- broken on purpose ----------
const SAME = 'Your file stays on this device while the page works on it.';
if (!pages) { // made-up pages: 10 tool pages, one sentence on all of them, one on 6, end pair on 8
  pages = Array.from({ length: 10 }, (_, i) => ({ id: 't' + i, lines: [SAME, `Tool ${i} reads the ${i}th kind of file and writes a table.`, ...(i < 6 ? ['Every run is checked against a second reader first.'] : [])], h2: ['How it works', i < 8 ? 'Guides for this tool' : `More ${i}`, i < 8 ? 'Related tools' : `Next ${i}`] }));
  real = measure(pages);
}
const base = { sentences: real.shared };
const ck = (ps, al = base) => check(measure(ps), al, { list: Object.keys(base.sentences).length });
assert.deepEqual(ck(pages), [], 'the pages as read, against their own list, pass');
const NEW = 'This new sentence is the same on many tool pages here.';
const k = Math.floor(pages.length * SHARE) + 1; // just over 40%
const cases = [
  ['a new shared sentence on just over 40% of the pages', pages.map((p, i) => (i < k ? { ...p, lines: [...p.lines, NEW] } : p)), base, true],
  ['the same on 40% or less', pages.map((p, i) => (i < Math.floor(pages.length * SHARE) ? { ...p, lines: [...p.lines, NEW] } : p)), base, false],
  ['a list line taken out while the sentence stays shared', pages, { sentences: Object.fromEntries(Object.entries(base.sentences).slice(1)) }, true],
  ['a line added to the list', pages, { sentences: { ...base.sentences, [NEW]: { pages: 99, of: 99 } } }, true],
  ['a listed sentence on one more page', (() => { const [s] = Object.keys(base.sentences).sort((a, b) => base.sentences[a].pages - base.sentences[b].pages); const i = pages.findIndex((p) => !sentencesOf(p.lines).has(s)); return i < 0 ? null : pages.map((p, j) => (j === i ? { ...p, lines: [...p.lines, s] } : p)); })(), base, false],
  ['a new page with the listed sentences', [...pages, { id: 'new', lines: [...new Set(pages.flatMap((p) => p.lines))].filter((l) => Object.keys(base.sentences).some((s) => l.includes(s))), h2: ['Own heading', 'Another own'] }], base, false],
  ['a new page with the common end pair', [...pages, { id: 'new', lines: ['A page of its own words only, nothing shared at all.'], h2: ['x', ...real.end.pair] }], base, false],
  ['a new page with its own words and headings', [...pages, { id: 'new', lines: [...Object.keys(base.sentences).filter((s) => base.sentences[s].pages === base.sentences[s].of), 'A page of its own words only, nothing shared at all.'], h2: ['Own heading', 'Another own'] }], base, false],
].filter(([, ps]) => ps);
let caught = 0;
for (const [what, ps, al, bad] of cases) { const got = ck(ps, al).length > 0; if (got === bad) caught++; else console.error(`not as written: ${what} (wanted ${bad ? 'a stop' : 'a pass'})`); }
assert.equal(caught, cases.length, `broken inputs judged as written: ${caught} of ${cases.length}`);
const ns = Object.keys(real.shared).length;
console.log(`shared-sentences.test: ${di >= 0 ? `${real.n} English tool pages, ${ns} shared sentences (all listed, at most ${LIST_MAX}), end pair ${JSON.stringify(real.end.pair)} on ${real.end.pages} (printed only)` : 'no --dist: made-up pages only'}; ${caught} of ${cases.length} broken inputs judged as written`);
