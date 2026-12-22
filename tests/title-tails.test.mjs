#!/usr/bin/env node
// The same tail on many titles (2026-12-22, audit improve/2026-12-22-guideline-vs-device-audit.md row 9: "No Upload" /
// "Without Uploading" on 22 of 81 pages; one of the stamped-out looks of the audit's "찍어낸 사이트" list). Read from
// tools.mjs as build.mjs makes the English tool titles (tests/page-meta.test.mjs metaOf).
//   tail     the words after the last ':', '—', '–' or ',' of a title (the whole title when it has none), lower case,
//            without end punctuation
//   share    the pages whose tail is one of the 3 most common tails / all English tool pages
//   ratchet  the share may not grow over TOP3_MAX (its value on 2026-12-22); it may shrink, and then TOP3_MAX is lowered
//            to the new value by hand (a title that drops a common tail makes room for no other)
// Usage: node tests/title-tails.test.mjs   exit 0 = the share is at most TOP3_MAX
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TOOLS, UI } = await import(path.join(SITE, 'tools.mjs'));
// the English title as build.mjs makes it: tests/page-meta.test.mjs metaOf (not imported: that file runs its checks on import)
const metaOf = (tool) => ({ title: tool.title?.en || `${tool.name.en} — ${UI.en.siteName}` });

// 2026-12-22: 75 English tool pages, the 3 most common tails ("no upload" 19, "without uploading" 3, "without a macro" 2) on 24
export const TOP3_PAGES = 24, TOP3_OF = 75, TOP3_MAX = TOP3_PAGES / TOP3_OF;
const RULE = 'guideline audit of 2026-12-22, row 9';

export const tailOf = (title) => {
  const k = Math.max(...[':', '—', '–', ','].map((c) => title.lastIndexOf(c)));
  return (k >= 0 ? title.slice(k + 1) : title).trim().toLowerCase().replace(/[.!?]+$/, '');
};
export function measure(titles) {
  const count = new Map();
  for (const t of titles) { const x = tailOf(t); count.set(x, (count.get(x) || 0) + 1); }
  const top = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3);
  const pages = top.reduce((n, [, c]) => n + c, 0);
  return { top, pages, of: titles.length, share: titles.length ? pages / titles.length : 0 };
}
export const over = (m, max = TOP3_MAX) => m.share > max + 1e-9;

const titles = TOOLS.map((t) => metaOf(t).title);
const m = measure(titles);
const said = `${m.pages} of ${m.of} English tool titles end in the 3 most common tails (${m.top.map(([t, c]) => `"${t}" ${c}`).join(', ')})`;
assert.ok(!over(m), `title tails: ${said}, share ${(m.share * 100).toFixed(1)}% over the cap ${(TOP3_MAX * 100).toFixed(1)}% (${TOP3_PAGES}/${TOP3_OF}; ${RULE}). Fix: give the new or changed title a tail of its own`);

// ---------- broken on purpose ----------
let n = 0;
const top1 = m.top[0][0];
const withTitle = (t) => measure([...titles, t]);
assert.ok(over(withTitle(`Some New Tool: ${top1}`)), 'a new title with the most common tail not caught'); n++;
assert.ok(over(withTitle(`Some New Tool, ${m.top[2][0]}`)), 'a new title with the third tail not caught'); n++;
assert.ok(over(measure(titles.map((t, i) => (i === titles.findIndex((x) => !m.top.some(([y]) => y === tailOf(x))) ? `${t.split(/[:—–,]/)[0]}: ${top1}` : t)))), 'a title changed to the most common tail not caught'); n++;
assert.ok(!over(withTitle('Some New Tool: Its Own Words Here')), 'a new title with a tail of its own refused'); n++;
assert.equal(tailOf('Merge PDF Files in Your Browser, No Upload Needed'), 'no upload needed'); n++;
assert.equal(tailOf('Check a PDF\'s Digital Signature — Offline, No Upload'), 'no upload'); n++;
console.log(`title-tails.test: ${said}; share ${(m.share * 100).toFixed(1)}% (cap ${(TOP3_MAX * 100).toFixed(1)}%); ${n} broken titles judged as written`);
