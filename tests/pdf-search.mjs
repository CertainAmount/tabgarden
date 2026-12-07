// Search Text in Multiple PDFs in Node: the rules that make words and text comparable, counting, line breaks read both
// ways, whole words, the words typed (src/pdf-search.js), the time on long and hostile pages (tests/timing.mjs linear:
// processor time of two sizes, a ratio), and the reader (src/pdf-search-read.js with PDF.js from node_modules) on the
// made-up PDFs of research/search-multiple-pdfs/make-samples.mjs against the counts written next to their text
// (expected.json), not read back from the files.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const S = await import(pathToFileURL(path.join(ROOT, 'src/pdf-search.js')).href);
const R = await import(pathToFileURL(path.join(ROOT, 'src/pdf-search-read.js')).href);
const N = await import(pathToFileURL(path.join(ROOT, 'tests/pdf-search-node.mjs')).href);
const { linear, bestOf } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const said = [];

// the finds of words (one per line) on lines of text
const find = (lines, words, opts = {}, keep = Infinity) => {
  const t = S.prepareTerms(words, opts);
  assert.ok(!t.error, JSON.stringify(t.error));
  const r = S.searchPage(S.compile(t.terms), S.pageText(lines), opts, keep);
  return { counts: [...r.counts], across: [...r.across], hits: r.hits, terms: t };
};

{ // the rules made comparable (both sides)
  eq(S.tidy('ﬁle ＡＢ ①'), 'file AB 1', 'NFKC: ligature, full-width, circled digit');
  eq(S.tidy('각'), '각', 'NFKC: Hangul jamo composed');
  eq(S.tidy('a‐b‑c‒d–e—f―g−h'), 'a-b-c-d-e-f-g-h', 'dashes U+2010..U+2015 and U+2212 as -');
  eq(S.tidy('a\u200bb\u200cc\u200dd\u200ee\u200ff\ufeffg\u00adh'), 'abcdefgh', 'invisible characters out');
  eq(S.tidy('  a \t  b　c  '), 'a b c', 'white space folded, ends trimmed');
  eq(S.fold('ABC').text, 'abc', 'fold');
  eq(S.fold('ΟΔΟΣ οδος').text, 'οδοσ οδοσ', 'final sigma folded to sigma');
  const f = S.fold('aİb');
  eq(f.text, 'ai̇b', 'U+0130 lower case is two units');
  eq([...f.from], [0, 1, 1, 2, 3], 'places of the folded text in the text');
  ok(f.from.length === f.text.length + 1, 'one place more at the end');
}
{ // the words typed
  const t = S.prepareTerms('  Invoice \n\n\u200b\ninvoice\nINVOICE\nreceipt\n   \n');
  eq(t.terms.map((x) => x.typed), ['Invoice', 'receipt'], 'trimmed, blank and invisible-only lines out, the same word once');
  eq([t.empty, t.merged], [1, 2], 'counted: one line with nothing left, two the same as one before');
  const c = S.prepareTerms('Invoice\ninvoice', { matchCase: true });
  eq(c.terms.length, 2, 'Match case: two words');
  eq(S.prepareTerms('1234–7845\n1234-7845').merged, 1, 'dashes the same word');
  const long = S.prepareTerms('x'.repeat(S.LIMITS.termChars + 1));
  eq(long.error && long.error.code, 'term-long', 'a word over the length limit is refused');
  eq(S.prepareTerms('x'.repeat(S.LIMITS.termChars)).terms.length, 1, 'a word at the length limit is taken');
  const many = S.prepareTerms(Array.from({ length: S.LIMITS.terms + 1 }, (_, i) => 'w' + i).join('\n'));
  eq(many.error && [many.error.code, many.error.count, many.error.limit], ['terms-many', S.LIMITS.terms + 1, S.LIMITS.terms], 'over the word limit is refused');
  eq(S.prepareTerms(Array.from({ length: S.LIMITS.terms }, (_, i) => 'w' + i).join('\n')).terms.length, S.LIMITS.terms, 'at the word limit');
  eq(S.prepareTerms('ﬁle').terms[0].key, 'file', 'the word made comparable as the text is');
}
{ // counting
  eq(find(['aaaa'], 'aa').counts, [2], 'the same word from the left without overlaps');
  eq(find(['aaaaa'], 'aa\naaa').counts, [2, 1], 'different words each on their own');
  eq(find(['abc'], 'ab\nbc').counts, [1, 1], 'different words overlapping both counted');
  eq(find(['Invoice invoice INVOICE'], 'invoice').counts, [3], 'case folded');
  eq(find(['Invoice invoice INVOICE'], 'invoice', { matchCase: true }).counts, [1], 'Match case');
  eq(find(['the cat, the category; cat.'], 'cat', { wholeWord: true }).counts, [2], 'whole words');
  eq(find(['C++ and C++11 and xC++'], 'C++', { wholeWord: true }).counts, [2], 'whole words: only the letter end is checked (C++11 found, xC++ not)');
  eq(find(['#1 #12 #1.'], '#1', { wholeWord: true }).counts, [2], 'whole words: #1 not in #12');
  eq(find(['cafés cafe'], 'cafe', { wholeWord: true }).counts, [1], 'a combining mark continues a word (after NFKC: é)');
  eq(find(['검색도구 검색'], '검색', { wholeWord: true }).counts, [1], 'whole words in Hangul: next to a letter');
}
{ // line breaks read both ways, each place once
  const L = ['discuss inter-', 'national rules'];
  eq(find(L, 'international\ninter-national\ninter\nnational').counts, [1, 1, 1, 1], 'a hyphen at a line end: joined and kept, parts once');
  eq(find(L, 'international').across, [1], 'counted as over a line break');
  eq(find(['parcel 1234-', '7845 left'], '1234-7845\n12347845').counts, [1, 1], 'a number broken after its hyphen');
  eq(find(['the e-', 'mail'], 'email\ne-mail').counts, [1, 1], 'e-mail both ways');
  eq(find(['line ends -', 'next'], 'ends -next\nends - next').counts, [0, 1], 'a hyphen after a space is not a broken word: the break is a space');
  eq(find(['파일 검색', '도구를'], '검색도구\n검색 도구').counts, [1, 1], 'Hangul over a line break: joined and with a space');
  eq(find(['漢字', '漢字'], '漢字漢字\n漢字 漢字').counts, [1, 1], 'Han over a line break');
  eq(find(['purchase', 'order'], 'purchase order\npurchaseorder').counts, [1, 0], 'any other line break is a space');
  const h = find(L, 'international').hits[0];
  eq([h.before, h.match, h.after], ['discuss ', 'inter- national', ' rules'], 'the text shown: the page as made comparable, a line break as a space');
  // a word found inside a word joined over a hyphen at a line end (bashref.pdf of macOS: "oth-" / "erwise" gives "the"
  // in "otherwise"): the find covers the page's text from its first letter to its last, the hyphen and the break with it
  const o = S.pageText(['non-zero oth-', 'erwise.']);
  const oh = S.searchPage(S.compile(S.prepareTerms('the').terms), o, {}).hits[0];
  eq([oh.at, oh.end, oh.match, o.text.slice(oh.at, oh.end)], [10, 15, 'th- e', 'th-\ne'], 'a word inside a joined word: at and end span the hyphen and the break, the match shows them');
  eq(find(['non-zero oth-', 'erwise.'], 'the', { wholeWord: true }).counts, [0], 'the same with Whole words only: not a word of its own, not found');
  eq(find(['abcdef'], 'cd', {}, 1).hits[0].match, 'cd', 'a find');
  eq(find(['a b a b a b'], 'a', {}, 2).hits.length, 2, 'finds kept: at most keep, counted all');
  eq(find(['a b a b a b'], 'a', {}, 2).counts, [3], 'counted all');
  const two = find(['x b a'], 'a\nb', {}, 5).hits.map((x) => x.match);
  eq(two, ['b', 'a'], 'finds in page order across words');
}
{ // places with letters of two units, and a fold that changes length
  const r = find(['\u{1F600} key \u{1F600}'], 'key', { context: 2 });
  eq([r.hits[0].before, r.hits[0].after], [' ', ' '], 'a pair of UTF-16 halves is not cut in two');
  const t = find(['xİy KEY'], 'key');
  eq(t.hits[0].match, 'KEY', 'the find shown in the case of the page (after a letter whose lower case is longer)');
  eq(find(['İstanbul'], 'i̇stanbul').counts, [1], 'U+0130 folded as toLowerCase does');
}
{ // a page without letters or digits
  ok(!S.pageText(['  ', '- . -']).hasText, 'no letters or digits: no text');
  ok(S.pageText(['- 3 -']).hasText, 'a page number is a digit: text');
}

// ---------- time: linear in the page's length (no square cost on hostile pages) ----------
{
  const run = (lines, words, opts = {}) => { const t = S.prepareTerms(words, opts); const m = S.compile(t.terms); return () => S.searchPage(m, S.pageText(lines), opts, 100); };
  const words50 = Array.from({ length: S.LIMITS.terms }, (_, i) => `w${i}x`).join('\n');
  const nested = Array.from({ length: S.LIMITS.terms }, (_, i) => 'a'.repeat(i + 1)).join('\n');
  const cases = [
    ['a common word on a long page', (k) => run(['the cat and the dog '.repeat(k / 20)], 'the')],
    ['the most words on a long page', (k) => run(['w1x w2y w49x lorem '.repeat(k / 20)], words50)],
    ['the most words, each a longer run of one letter, on one letter repeated (finds at every place)', (k) => run(['a'.repeat(k)], nested)],
    ['a long run of spaces', (k) => run(['a' + ' '.repeat(k) + 'b'], 'a b')],
    ['a long run of hyphens', (k) => run(['-'.repeat(k)], '--\n-')],
    ['many short lines each broken with a hyphen', (k) => run(Array.from({ length: k / 4 }, () => 'ab-'), 'abab\nab-ab')],
    ['many Hangul lines (each break read both ways)', (k) => run(Array.from({ length: k / 2 }, () => '가나'), '나가\n나 가')],
    ['whole words on one letter repeated', (k) => run(['a'.repeat(k)], 'a\naa', { wholeWord: true })],
    ['a fold that changes length', (k) => run(['İx'.repeat(k / 2)], 'i̇x')],
  ];
  for (const [name, make] of cases) {
    // (sizes where the smaller one takes over the 20 ms floor of linear() on this machine, so the ratio is compared)
    const r = await linear(ok, { name, make, sizes: [300000, 900000], cap: 60000 });
    said.push(`${name}: ${r.a.toFixed(1)} -> ${r.b.toFixed(1)} ms (x${(r.b / r.a).toFixed(2)})`);
  }
  // the words typed: a long text with many lines
  const r = await linear(ok, { name: 'the words typed: many lines', make: (k) => { const s = 'word\n'.repeat(k / 5); return () => S.prepareTerms(s, {}, { terms: Infinity, termChars: 200 }); } });
  said.push(`words typed: ${r.a.toFixed(1)} -> ${r.b.toFixed(1)} ms`);
}

// ---------- the reader on the made-up PDFs ----------
const DEV = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sp-node-'));
execFileSync(process.execPath, [path.join(ROOT, 'research/search-multiple-pdfs/make-samples.mjs'), DEV], { stdio: 'ignore' });
const expected = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const codeOf = { locked: 'locked', encryption: 'encryption', damaged: ['damaged', 'not-pdf'] };
let files = 0;
for (const [f, e] of Object.entries(expected)) {
  const words = Object.keys(e.terms || { invoice: 0 });
  const r = await N.search(path.join(DEV, f), words.join('\n'));
  files++;
  if (codeOf[e.status]) { ok(r.result.error && [].concat(codeOf[e.status]).includes(r.result.error.code), `${f}: refused as ${e.status} (${JSON.stringify(r.result)})`); continue; }
  if (e.status === 'damaged-or-partly') { ok(r.result.error || r.result.failed > 0, `${f}: not read whole`); continue; }
  ok(!r.result.error, `${f}: read (${JSON.stringify(r.result.error)})`);
  eq(Object.fromEntries(words.map((w, i) => [w, r.totals[i]])), e.terms, `${f}: the counts written next to its text`);
  if (e.across) for (const [w, k] of Object.entries(e.across)) eq(r.across[words.indexOf(w)], k, `${f}: ${w} over a line break`);
  if (e.pages !== undefined) eq(r.result.pages, e.pages, `${f}: pages`);
  if (e.noText !== undefined) eq(r.result.noText, e.noText, `${f}: pages without letters`);
  if (e.failed !== undefined) eq(r.result.failed, e.failed, `${f}: pages that failed`);
  if (e.missing !== undefined) eq([r.result.missing, r.result.declared], [e.missing, e.pages + e.missing], `${f}: pages the page list names that PDF.js did not open`);
  if (e.over !== undefined) eq([r.result.overPages, r.result.read], [e.over, e.pages - e.over], `${f}: pages over the letter limit (counted before reading) and pages read`);
  if (e.copy === false) { eq(r.result.copy, false, `${f}: copying not allowed`); eq(r.pages.flatMap((p) => p.hits || []).length, 0, `${f}: no text kept when copying is not allowed`); }
  if (e.whole) { const w = await N.search(path.join(DEV, f), Object.keys(e.whole).join('\n'), { wholeWord: true }); eq(Object.fromEntries(Object.keys(e.whole).map((x, i) => [x, w.totals[i]])), e.whole, `${f}: whole words`); }
  if (e.merged) for (const [a, b] of Object.entries(e.merged)) { const w = await N.search(path.join(DEV, f), `${b}\n${a}`); eq([w.terms.terms.length, w.terms.merged], [1, 1], `${f}: ${a} is the same word as ${b}`); }
}
{ // without Adobe's character maps the Korean of s05 is not read (why the page fetches them from this site)
  const w = await N.search(path.join(DEV, 's05-korean-cmap.pdf'), '견적서', { cmaps: false });
  eq(w.totals, [0], 's05 without character maps: the Korean word is not found');
}
// A page that draws form k, which draws form k-1 ten times, … down to form 0 with `letters` letters of text: the text
// PDF.js would read is letters x 10^k (2026-12-06 review: counting each form once missed it, and the count of 5 levels
// took 7.77 s). Objects: 1 catalog, 2 pages, 3 page, 4 content, 5 font, 6 + i form i.
function nestedForms(k, letters) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> /XObject << /X${k} ${6 + k} 0 R >> >> /Contents 4 0 R >>`,
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const streams = { 4: `q /X${k} Do Q` };
  for (let i = 0; i <= k; i++) {
    const body = i === 0 ? `BT /F1 10 Tf 10 10 Td (${'a'.repeat(letters)}) Tj ET` : Array(10).fill(`/X${i - 1} Do`).join('\n');
    const res = i === 0 ? '<< /Font << /F1 5 0 R >> >>' : `<< /XObject << /X${i - 1} ${5 + i} 0 R >> >>`;
    objs.push(null); streams[6 + i] = { body, dict: `/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Resources ${res}` };
  }
  let out = '%PDF-1.7\n';
  const offs = [];
  for (let n = 1; n <= objs.length; n++) {
    offs[n] = out.length;
    const st = streams[n];
    if (st !== undefined) { const body = typeof st === 'string' ? st : st.body, dict = typeof st === 'string' ? '' : st.dict; out += `${n} 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`; }
    else out += `${n} 0 obj\n${objs[n - 1]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
{ // forms drawn many times: counted times drawn x their text, in a time that does not grow with the times drawn
  for (const k of [2, 3, 4]) eq([...(await R.textBytesByPage(nestedForms(k, 100), R.LIMITS.pageChars)).sizes], [100 * 10 ** k], `forms ${k} levels deep: 100 x 10^${k} letters counted`);
  eq((await R.textBytesByPage(nestedForms(5, 100), R.LIMITS.pageChars)).sizes[0], R.LIMITS.pageChars + 1, '5 levels: 10,000,000 letters, over the limit');
  const r5 = await N.search(nestedForms(5, 100), 'a');
  eq([r5.result.overPages, r5.result.read], [1, 0], '5 levels: the page is not given to PDF.js');
  const loop = nestedForms(2, 10);
  ok((await R.textBytesByPage(loop, R.LIMITS.pageChars)).sizes[0] === 1000, 'a form drawn from many places is read once');
  const times = [];
  for (const k of [2, 3, 4, 5]) { const b = nestedForms(k, 100); times.push(await bestOf(() => R.textBytesByPage(b, R.LIMITS.pageChars))); }
  // the bytes grow by about 60 a level: the time must not grow with the times drawn (10 x a level before)
  ok(times[3] < 5 * times[0] + 20, `forms 2 to 5 levels: processor time ${times.map((t) => t.toFixed(1)).join(', ')} ms`);
  said.push(`nested forms k=2..5: ${times.map((t) => t.toFixed(1)).join(' / ')} ms`);
}
// A PDF from its objects (1-based): a string is written as it is, { dict, body } as a stream
function rawPdf(objs) {
  let out = '%PDF-1.7\n';
  const offs = [];
  objs.forEach((o, k) => {
    offs.push(out.length);
    out += typeof o === 'string' ? `${k + 1} 0 obj\n${o}\nendobj\n` : `${k + 1} 0 obj\n<< ${o.dict || ''} /Length ${o.body.length} >>\nstream\n${o.body}\nendstream\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0) & 255);
}
// pages: [{ content, res }] (res: the page's resource dictionary text); extra: more objects from number 4 + 2 x pages
const BIG = '/MediaBox [0 0 100000000 20000]'; // (PDF.js leaves out what is drawn outside the page's box)
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
function pagesPdf(pages, extra = []) {
  const first = 4 + pages.length * 2;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`, FONT];
  pages.forEach((p, i) => { objs.push(`<< /Type /Page /Parent 2 0 R ${BIG} /Resources ${p.res || '<< /Font << /F1 3 0 R >> >>'} /Contents ${5 + i * 2} 0 R >>`, { body: p.content }); });
  return { bytes: rawPdf([...objs, ...extra]), first };
}
const T = (text) => `BT /F1 10 Tf 10 10 Td (${text}) Tj ET`;
const form = (body, res) => ({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 100000000 20000]${res ? ' /Resources ' + res : ''}`, body });
// the letters PDF.js gives for each page, white space left out (pages listed in skip: not read, they are closed). PDF.js
// puts in spaces of its own between runs of text that are apart (a TJ offset, a move): the count before reading does
// not see those, at most one between two letters, so they are not compared.
async function realLetters(bytes, skip) {
  const lib = await N.pdfjs();
  const task = lib.getDocument({ data: bytes.slice(), ...N.nodeOptions(), verbosity: 0, isEvalSupported: false });
  const doc = await task.promise, out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (skip.has(p)) { out.push(null); continue; }
    const tc = await (await doc.getPage(p)).getTextContent();
    out.push(tc.items.reduce((a, it) => a + (typeof it.str === 'string' ? it.str.replace(/\s+/g, '').length : 0), 0));
  }
  await task.destroy();
  return out;
}
{ // the count before reading against what PDF.js then gives: on each page, the count is at least the letters PDF.js gives,
  // or the page is closed (over the limit, or a form drawn round a loop) and not given to PDF.js. The 2026-12-06 reviews
  // found counts that fell short twice (forms counted once; a form's total kept for one page and used for another).
  const LIM = 100000;
  const cases = {};
  cases.plain = pagesPdf([{ content: T('a'.repeat(5000)) }]);
  { const f = 4 + 2; cases['forms drawn many times'] = pagesPdf([{ content: '/X Do /X Do /X Do', res: `<< /Font << /F1 3 0 R >> /XObject << /X ${f} 0 R >> >>` }], [form(T('b'.repeat(3000)), '<< /Font << /F1 3 0 R >> >>')]); }
  { const f = 4 + 4; cases['a form shared by two pages'] = pagesPdf([{ content: '/X Do', res: `<< /Font << /F1 3 0 R >> /XObject << /X ${f} 0 R >> >>` }, { content: '/X Do /X Do', res: `<< /Font << /F1 3 0 R >> /XObject << /X ${f} 0 R >> >>` }], [form(T('c'.repeat(2000)), '<< /Font << /F1 3 0 R >> >>')]); }
  { const f = 4 + 2; cases['a form that draws itself'] = pagesPdf([{ content: '/X Do', res: `<< /Font << /F1 3 0 R >> /XObject << /X ${f} 0 R >> >>` }], [form(T('d') + ' /X Do', `<< /Font << /F1 3 0 R >> /XObject << /X ${f} 0 R >> >>`)]); }
  { const a = 4 + 2, b = a + 1; cases['two forms that draw each other'] = pagesPdf([{ content: '/A Do', res: `<< /Font << /F1 3 0 R >> /XObject << /A ${a} 0 R >> >>` }], [form(T('e') + ' /B Do', `<< /Font << /F1 3 0 R >> /XObject << /B ${b} 0 R >> >>`), form(T('f') + ' /A Do', `<< /Font << /F1 3 0 R >> /XObject << /A ${a} 0 R >> >>`)]); }
  { // a form without resources of its own draws /Y: on page 1 a small form, on page 2 a large one
    const w = 4 + 4, ys = w + 1, yl = w + 2;
    cases['inherited resources'] = pagesPdf([{ content: '/W Do', res: `<< /Font << /F1 3 0 R >> /XObject << /W ${w} 0 R /Y ${ys} 0 R >> >>` }, { content: '/W Do', res: `<< /Font << /F1 3 0 R >> /XObject << /W ${w} 0 R /Y ${yl} 0 R >> >>` }],
      [form('/Y Do'), form(T('g'), '<< /Font << /F1 3 0 R >> >>'), form(T('h'.repeat(LIM + 10)), '<< /Font << /F1 3 0 R >> >>')]);
  }
  cases['TJ arrays and hex strings'] = pagesPdf([{ content: 'BT /F1 10 Tf 10 10 Td [(ab) -120 (cd) 50 <6566> -3 (g\\)h)] TJ <696a6b> Tj ET' }]);
  cases['inline image with a false operator inside'] = pagesPdf([{ content: 'BI /W 4 /H 1 /BPC 8 /CS /G ID \x01(zz) Tj\x02EI Q ' + T('k'.repeat(2000)) }]);
  const rows = [];
  for (const [name, { bytes }] of Object.entries(cases)) {
    const c = await R.textBytesByPage(bytes, LIM);
    const closed = new Set([...c.sizes].map((v, i) => (v > LIM || (c.loops && c.loops[i]) ? i + 1 : 0)).filter(Boolean));
    const real = await realLetters(bytes, closed);
    real.forEach((n, i) => { if (n !== null) ok(c.sizes[i] >= n, `${name}, page ${i + 1}: counted ${c.sizes[i]} before reading, PDF.js gave ${n}`); });
    rows.push(`${name}: ${[...c.sizes].map((v, i) => (closed.has(i + 1) ? 'closed' : `${v}>=${real[i]}`)).join(', ')}`);
  }
  eq([...(await R.textBytesByPage(cases['a form that draws itself'].bytes, LIM)).loops], [1], 'a form that draws itself: the page is closed');
  eq([...(await R.textBytesByPage(cases['two forms that draw each other'].bytes, LIM)).loops], [1], 'two forms that draw each other: closed');
  eq([...(await R.textBytesByPage(cases['inherited resources'].bytes, LIM)).sizes].map((v) => v > LIM), [false, true], 'a form without resources: its total kept with the resources it used (page 2 over the limit)');
  const lp = await N.search(cases['a form that draws itself'].bytes, 'd');
  eq([lp.result.loopPages, lp.result.read], [1, 0], 'the looping page is not given to PDF.js');
  said.push('count before reading >= PDF.js letters: ' + rows.join('; '));
  // The known exception (named here, not hidden): a font whose /ToUnicode gives several letters for one code. The count
  // sees bytes, PDF.js gives more letters; the cut while reading (pageLines at the page limit) takes it, so the page is
  // Partly read, not No match (2026-12-06 review: counted 200, PDF.js about 2,760,000).
  const tu = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <' + '0061'.repeat(100) + '> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
  const tuPdf = pagesPdf([{ content: `BT /F1 10 Tf 10 10 Td (${'A'.repeat(2000)}) Tj ET`, res: '<< /Font << /F1 6 0 R >> >>' }], ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 7 0 R >>', { body: tu }]).bytes;
  const tc = await R.textBytesByPage(tuPdf, LIM), treal = await realLetters(tuPdf, new Set());
  ok(tc.sizes[0] === 2000 && treal[0] === 200000, `the ToUnicode exception: counted ${tc.sizes[0]}, PDF.js gave ${treal[0]}`);
  const ts = await N.search(tuPdf, 'a', { limits: { ...R.LIMITS, pageChars: LIM } });
  eq([ts.result.cutPages, ts.result.read], [1, 1], 'the ToUnicode exception: cut while reading at the limit (Partly read, not No match)');
}
{ // an encrypted file that opens without a password: decrypted in memory and counted like the others
  const e = await N.search(path.join(DEV, 's11-no-copy.pdf'), 'invoice', { limits: { ...R.LIMITS, pageChars: 140 } });
  eq([e.result.overPages, e.result.read, e.result.copy], [1, 1, false], 's11 (no copying): its pages counted before PDF.js, the long one left out');
  const u2 = await N.search(path.join(DEV, 's11-no-copy.pdf'), 'invoice', { decrypting: false, limits: { ...R.LIMITS, uncheckedBytes: 100 } });
  eq(u2.result.error && u2.result.error.code, 'unchecked', 'without the library: not counted, over the unchecked size not read');
  { // the decrypting library not fetched (offline): said as such, over the unchecked size (not read, not No match)
    const lib = await N.pdfjs();
    const t = S.prepareTerms('invoice'), m = S.compile(t.terms);
    const off = await R.searchFile(lib, await N.fileBlob(path.join(DEV, 's11-no-copy.pdf')), m, {}, { options: N.nodeOptions(), limits: { ...R.LIMITS, uncheckedBytes: 100 }, decrypt: async () => ({ unloaded: true }) });
    eq(off.error && off.error.code, 'decrypt-unloaded', 'library not fetched: decrypt-unloaded');
  }
  const big = await N.search(path.join(DEV, 's11-no-copy.pdf'), 'invoice', { limits: { ...R.LIMITS, encryptedBytes: 100 } });
  eq(big.result.error && big.result.error.code, 'encrypted-big', 'an encrypted file over the decrypted size is not read');
}
{ // limits: the pages of a file, the letters of a page (lowered here; the page's own values in research/…/limits.csv)
  const low = { ...R.LIMITS, pages: 1 };
  const p = await N.search(path.join(DEV, 's01-plain.pdf'), 'invoice', { limits: low });
  eq(p.result.error && [p.result.error.code, p.result.error.pages, p.result.error.limit], ['too-many-pages', 2, 1], 'a file over the page limit is not searched');
  const s = await N.scan(path.join(DEV, 's01-plain.pdf'), { limits: low });
  eq(s.error && s.error.code, 'too-many-pages', 'and said when it is opened');
  const c = await N.search(path.join(DEV, 's01-plain.pdf'), 'invoice\nreceipt', { limits: { ...R.LIMITS, pageChars: 60 } });
  eq([c.result.overPages, c.result.read, c.totals[0]], [2, 0, 0], 'pages whose text is over the letter limit are counted before reading and not given to PDF.js');
  const c2 = await N.search(path.join(DEV, 's01-plain.pdf'), 'invoice', { limits: { ...R.LIMITS, pageChars: 140 } });
  eq([c2.result.overPages, c2.result.read, c2.totals[0]], [1, 1, 2], 'page 1 (over 140 letters) left out, page 2 read');
  { // the letters of a page while reading, past the limit: cut (when the count before reading was under it)
    const lib = await N.pdfjs();
    const o = await R.openFile(lib, await N.fileBlob(path.join(DEV, 's01-plain.pdf')), N.nodeOptions());
    const got = await R.pageLines(await o.doc.getPage(1), 30);
    eq([got.cut, got.chars, got.lines.join('').length], [true, 30, 30], 'pageLines cuts at the limit and keeps reading the stream to its end');
    await o.task.destroy();
  }
  const u = await N.search(path.join(DEV, 's12-cut.pdf'), 'invoice', { limits: { ...R.LIMITS, uncheckedBytes: 100 } });
  eq(u.result.error && u.result.error.code, 'unchecked', 'a file whose structure cannot be walked here, over the unchecked size: not given to PDF.js');
  { // the count of string bytes: literal strings with escapes and nested parentheses, hex strings, not dictionaries, comments
    // or inline image data
    const te = new TextEncoder();
    eq(R.stringBytes(te.encode('BT (ab\\)c) Tj <616263> Tj [(x(y)z) 5 (w)] TJ << /K (q) >> % (comment)\nBI /W 1 ID (((( EI ET')), 4 + 3 + 5 + 1 + 1, 'string bytes: a, b, ) escaped and c; abc; x(y)z; w; q (a string in a dictionary counts too)');
    const r = await linear(ok, { name: 'stringBytes: nested parentheses, hex, comments', sizes: [3000000, 9000000], make: (k) => { const b = te.encode('((('.repeat(k / 6) + ')))'.repeat(k / 6) + '<41>%x\n'.repeat(k / 6)); return () => R.stringBytes(b); } });
    said.push(`stringBytes: ${r.a.toFixed(1)} -> ${r.b.toFixed(1)} ms`);
  }
  const b = await N.search(path.join(DEV, 's01-plain.pdf'), 'invoice', { limits: { ...R.LIMITS, bytes: 100 } });
  eq(b.result.error && b.result.error.code, 'too-big', 'a file over the byte limit is not opened');
  const sc = await N.scan(path.join(DEV, 's11-no-copy.pdf'));
  eq([sc.pages, sc.copy], [2, false], 'scan: pages and copying');
}
{ // a file cut at every 64th of its length: never thrown, read or said
  const whole = fs.readFileSync(path.join(DEV, 's01-plain.pdf'));
  const seen = new Map();
  for (let k = 1; k < 64; k++) {
    const r = await N.search(whole.subarray(0, Math.floor((whole.length * k) / 64)), 'invoice');
    const key = r.result.error ? r.result.error.code : `read ${r.result.read}/${r.result.pages}`;
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  ok([...seen.keys()].every((k) => /^(damaged|read \d+\/\d+)$/.test(k)), 'cut files: refused as damaged or read');
  said.push(`s01 cut at 63 places: ${[...seen].map(([k, v]) => `${k} ${v}`).join(', ')}`);
}
{ // PDF.js's space items (spaces only, no height) over a small gap between two runs of a line, as after a word in italics
  // (a typesetter's italic correction, about 0.17 of the font size): left out under R.SPACE_GAP of the height of the run
  // before (the rule of PDF to Text, src/pdf-search-read.js readPage), so "background, and" is found
  const page = (chunks) => ({ streamTextContent: () => { let k = 0; return { getReader: () => ({ read: async () => (k < chunks.length ? { value: { items: chunks[k++] }, done: false } : { done: true }), releaseLock() {} }) }; } });
  const run = (str, x, w, opt = {}) => ({ str, transform: [10, 0, 0, 10, x, opt.y ?? 700], width: w, height: opt.h ?? 10, hasEOL: !!opt.eol });
  const sp = (x, w, eol = false) => ({ str: ' ', transform: [1, 0, 0, 1, x, 700], width: w, height: 0, hasEOL: eol });
  const items = [[run('background', 100, 50), sp(150, 1.7), run(', and', 151.7, 20, { eol: true }), run('word', 100, 20), sp(120, 1.85), run('next', 121.85, 20, { eol: true })],
    [run('a', 100, 5), sp(105, 1.79)], [run('b', 106.79, 5, { eol: true }), run('end', 100, 15), sp(115, 1, true), run('same font , comma', 100, 80, { eol: true }), run('up', 100, 10), sp(110, 1), run('x', 111, 5, { y: 686, eol: true }), run('last', 100, 20), sp(120, 1)]];
  const g = await R.pageLines(page(items), 1000);
  eq(g.lines, ['background, and', 'word next', 'ab', 'end ', 'same font , comma', 'up x', 'last '], 'space items: a gap of 0.17 left out, 0.185 kept, across stream chunks, at a line end kept, inside one run kept, before another line kept, at the end kept');
  eq(g.chars, g.lines.join('').length, 'chars: the letters kept, the spaces left out not counted (as PDF to Text)');
  eq(R.SPACE_GAP, 0.18, 'SPACE_GAP');
  const c = await R.pageLines(page(items), 14);
  eq([c.lines, c.chars, c.cut], [['background, an'], 14, true], 'the letter limit counts the letters kept (the space left out is not one of them)');
  const f = find(g.lines, 'background, and\nword next\nsame font , comma');
  eq(f.counts, [1, 1, 1], 'found as the lines read');
  // a made-up PDF (Helvetica-Oblique, then Helvetica moved right by 0.167 and 0.25 of the font size; and a move of 0.167
  // inside one Helvetica run): what PDF.js gives, then what is found and shown
  const OBL = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>';
  const gaps = pagesPdf([{ content: 'BT /F2 10 Tf 10 100 Td (background) Tj /F1 10 Tf [-167 (, and does not wait.)] TJ ET BT /F2 10 Tf 10 80 Td (word) Tj /F1 10 Tf [-250 (apart by a gap.)] TJ ET BT /F1 10 Tf 10 60 Td [(same font) -167 (, comma)] TJ ET', res: `<< /Font << /F1 3 0 R /F2 ${4 + 2} 0 R >> >>` }], [OBL]).bytes;
  const s = await N.search(gaps, 'background, and\nbackground , and\nword apart\nsame font , comma');
  eq(s.totals, [1, 0, 1, 1], 'made-up PDF: the italic correction without a space, a wider gap and a space inside one run kept');
  const h = s.pages[0].hits.find((x) => x.term === 0);
  eq([h.before, h.match, h.after.startsWith(' does not wait.')], ['', 'background, and', true], 'the find shown (and written to matches.csv) as the line was read');
  eq(s.pages[0].chars, 'background, and does not wait.word apart by a gap.same font , comma'.length, 'chars of the made-up page');
  // a real file: the bash paper of this machine (/usr/share/doc/bash/rose94.pdf, macOS; not kept here). PDF.js gives
  // "background , and" on page 4; before this rule the search found "background, and" 0 times and "background , and" once.
  const ROSE = '/usr/share/doc/bash/rose94.pdf';
  if (fs.existsSync(ROSE)) {
    const r = await N.search(ROSE, 'background, and\nbackground , and');
    eq(r.totals, [1, 0], 'rose94.pdf: "background, and" found, "background , and" no longer');
    said.push(`rose94.pdf: "background, and" ${r.totals[0]}, "background , and" ${r.totals[1]}`);
  } else said.push('rose94.pdf: not on this machine, not checked');
}
{ // a page list whose /Count is under the pages it holds (2026-12-07): PDF.js opens as many pages as /Count, so the pages
  // past it were not searched and not said; the pages are counted in the list itself (declaredPages, shared with PDF to
  // Text) and the ones PDF.js did not open are said as a count
  const three = pagesPdf([{ content: T('Page one: invoice.') }, { content: T('Page two: invoice.') }, { content: T('The third page: invoice.') }]).bytes;
  const s = new TextDecoder('latin1').decode(three);
  ok(s.includes('/Count 3 >>'), 'the made-up file has /Count 3');
  const withCount = (c) => Uint8Array.from(s.replace('/Count 3 >>', `/Count ${c} >>`), (x) => x.charCodeAt(0)); // (one digit for one: the offsets hold)
  const under = await N.search(withCount(2), 'invoice\nthird');
  eq([under.result.pages, under.result.declared, under.result.missing, under.totals], [2, 3, 1, [2, 0]], '/Count 2 over 3 pages: 2 opened and searched, the list names 3, 1 said missing');
  const right = await N.search(three, 'invoice\nthird');
  eq([right.result.pages, right.result.declared, right.result.missing, right.totals], [3, 3, 0, [3, 1]], '/Count 3: nothing missing');
  const over = await N.search(withCount(5), 'invoice\nthird');
  eq([over.result.pages, over.result.missing, over.totals], [3, 0, [3, 1]], '/Count 5 over 3 pages: all 3 searched, nothing said missing');
  // the limits of the count: a node met again is counted once, MAX_DEPTH levels, maxNodes nodes
  const tree = (objs) => rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', ...objs]);
  const leaf = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>';
  eq(await R.declaredPages(tree(['<< /Type /Pages /Kids [3 0 R 3 0 R] /Count 2 >>', leaf])), 1, 'a page named twice in Kids: counted once');
  eq(await R.declaredPages(tree(['<< /Type /Pages /Kids [3 0 R 2 0 R] /Count 2 >>', leaf])), 1, 'a Pages node that names itself: no loop, its page counted');
  const chain = (depth) => tree([...Array.from({ length: depth }, (_, k) => `<< /Type /Pages /Kids [${k + 3} 0 R] /Count 1 >>`), leaf]); // (a page at `depth` levels below the top)
  eq([await R.declaredPages(chain(R.DECLARED_MAX_DEPTH)), await R.declaredPages(chain(R.DECLARED_MAX_DEPTH + 1))], [1, null], `a page ${R.DECLARED_MAX_DEPTH} levels down: counted; one more level: not readable (null)`);
  eq([await R.declaredPages(three, 4), await R.declaredPages(three, 3)], [3, null], 'maxNodes: the top and 3 pages are 4 nodes; 3 allowed: null');
  said.push('a /Count under and over the pages in the list; the page-list count once a node, its depth and node limits');
}
fs.rmSync(DEV, { recursive: true, force: true });
for (const l of said) console.log('  ' + l);
console.log(`pdf-search: ${n} checks passed (${files} made-up PDFs against their written counts)`);
