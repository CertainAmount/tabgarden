// The build's inline markdown (scripts/md-inline.mjs): cases, and every article's visible text with no *word* left.
// 2026-12-17: *x* was not read, and 51 places on 12 English pages showed the stars (*Notes: Markdown (.md)*).
// Usage: node tests/md-inline.test.mjs [module]   (module: another copy of md-inline.mjs, to show the test fails on it)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { inline } = await import(pathToFileURL(path.resolve(process.argv[2] || path.join(SITE, 'scripts/md-inline.mjs'))).href);
let n = 0;
const is = (src, want) => { assert.equal(inline(src), want, src); n++; };

// emphasis
is('set *Notes: Markdown (.md)* or', 'set <em>Notes: Markdown (.md)</em> or');
is('*One row per field*', '<em>One row per field</em>');
is('(*matches*), *a* and *b*.', '(<em>matches</em>), <em>a</em> and <em>b</em>.');
is('— *Stopped — partial*', '— <em>Stopped — partial</em>');
is('**Save as** to *Notes*', '<strong>Save as</strong> to <em>Notes</em>');
is('*a **b** c*', '<em>a <strong>b</strong> c</em>');
is('[*x*](/en/a/)', '<a href="/en/a/"><em>x</em></a>');
// left as written: code, products, patterns, a star inside a word, escaped stars, a star alone
is('`*x*` and `**y**`', '<code>*x*</code> and <code>**y**</code>');
is('`a * b` then *c*', '<code>a * b</code> then <em>c</em>');
is('a * b * c', 'a * b * c');
is('2*3*4', '2*3*4');
is('files *.xlsx or *.csv', 'files *.xlsx or *.csv');
is('*.xlsx, *.xlsm', '*.xlsx, *.xlsm');
is('L\\*a\\*b\\*', 'L*a*b*'); // the backslashes were shown until 2026-12-17
is('\\*not em\\* and `\\*`', '*not em* and <code>\\*</code>');
is('5 * 3', '5 * 3');
is('a*b*c', 'a*b*c');
is('**', '**');
is('* not a list', '* not a list');
// the other rules, as before
is('`<b>` & "q"', '<code>&lt;b&gt;</code> &amp; &quot;q&quot;');
is('see [`a.js`](/x/) {ko:한글}', 'see <a href="/x/"><code>a.js</code></a> <span lang="ko">한글</span>');
is('**bold** and `code`', '<strong>bold</strong> and <code>code</code>');

// every article, as the build reads it: ``` blocks left out, a paragraph's lines joined, list and heading marks and
// table pipes taken off; then the visible text (code taken out, tags taken off) holds no *word*
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.md')) files.push(p); } };
walk(path.join(SITE, 'content'));
const left = []; let blocks = 0, ems = 0;
for (const f of files) {
  const out = []; let para = [], fence = false;
  const flush = () => { if (para.length) out.push(para.join(' ')); para = []; };
  for (const raw of fs.readFileSync(f, 'utf8').split('\n')) {
    const line = raw.trim();
    if (/^```/.test(line)) { flush(); fence = !fence; continue; }
    if (fence) continue;
    if (!line) { flush(); continue; }
    if (/^\|.*\|$/.test(line)) { flush(); out.push(...line.replace(/^\||\|$/g, '').split('|')); continue; }
    const m = line.match(/^(?:#{2,3}|-|\d+\.)\s+(.*)$/);
    if (m) { flush(); out.push(m[1]); continue; }
    para.push(line);
  }
  flush();
  for (const b of out) {
    blocks++;
    const h = inline(b);
    ems += (h.match(/<em>/g) || []).length;
    const seen = h.replace(/<code>[\s\S]*?<\/code>/g, ' ').replace(/<[^>]+>/g, '');
    for (const x of seen.matchAll(/(?:^|[^\p{L}\p{N}\\*])\*[^\s*][^*]*?[^\s*\\]\*(?![\p{L}\p{N}*])|(?:^|[^\p{L}\p{N}\\*])\*[^\s*\\]\*(?![\p{L}\p{N}*])/gu)) left.push(`${path.relative(SITE, f)}: ${x[0].trim()}`);
  }
}
assert.deepEqual(left, [], `stars shown around words: ${left.length}`);
assert.ok(ems > 0, 'no emphasis read in the articles (51 places on 12 English pages on 2026-12-17)');
console.log(`md-inline: ${n} cases; ${files.length} articles, ${blocks} blocks, ${ems} emphasis, 0 *word* shown`);
