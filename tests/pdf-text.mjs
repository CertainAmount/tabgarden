// PDF to Text in Node: the page range, the lines and paragraphs of a page, the letters a text file holds, the time on
// long and hostile input (tests/timing.mjs linear: processor time of two sizes, a ratio), and the reader
// (src/pdf-text.js with PDF.js from node_modules) on the made-up PDFs of research/pdf-to-text/make-samples.mjs against
// the text written into them (expected.json, the generator's own values, not read back from the files).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = await import(pathToFileURL(path.join(ROOT, 'src/pdf-text.js')).href);
const N = await import(pathToFileURL(path.join(ROOT, 'tests/pdf-text-node.mjs')).href);
const { makeSamples, makePdf } = await import(pathToFileURL(path.join(ROOT, 'research/pdf-to-text/make-samples.mjs')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const said = [];

{ // the page range
  eq(P.parseRange(''), null, 'empty: every page');
  eq(P.parseRange('  '), null, 'spaces: every page');
  eq(P.parseRange('1-3, 7').ranges, [[1, 3], [7, 7]], '1-3, 7');
  eq(P.parseRange('7, 1-3').ranges, [[1, 3], [7, 7]], 'in order');
  eq(P.parseRange('10-').ranges, [[10, Infinity]], 'open end');
  eq(P.parseRange('-4').ranges, [[1, 4]], 'open start');
  eq(P.parseRange('2-5, 4-8, 9').ranges, [[2, 9]], 'overlapping and touching ranges merged');
  eq(P.parseRange('1,,2').ranges, [[1, 2]], 'empty parts left out');
  eq(P.parseRange('1–3，5').ranges, [[1, 3], [5, 5]], 'an en dash and a full-width comma');
  for (const bad of ['a', '3-1', '0', '1-2-3', '1 2', '-', '1.5', '1234567890']) ok(P.parseRange(bad).error, 'refused: ' + bad);
  eq(P.parseRange('x7').error.part, 'x7', 'the part named');
  const big = P.pagesOf(P.parseRange('2-999999999').ranges, 5);
  eq([[...big.list], big.outside], [[2, 3, 4, 5], 999999994], 'a range far past the last page: no list of its numbers, the pages past it counted');
  const of = P.pagesOf(P.parseRange('1-3, 7, 9-10, 12-').ranges, 8);
  eq([[...of.list], of.outside], [[1, 2, 3, 7], 2], 'pages of a file of 8: 9-10 past it counted, 12- names none');
  eq([...P.pagesOf(null, 3).list], [1, 2, 3], 'no range: every page');
  eq(P.pageGroups([2, 5, 6, 7, 8, 9, 11]), '2, 5-9, 11', 'page groups');
  eq(P.pageGroups([]), '', 'no pages');
}
{ // the letters a text file holds
  eq(P.clean('a\u0001b\u0007c\u001bd\u0085e\u2028f\u2029g'), { text: 'a b c d e f g', replaced: 6 }, 'controls and separators as spaces, counted');
  eq(P.clean('x\ud800y\udc00z😀'), { text: 'x�y�z😀', replaced: 2 }, 'a half of a pair alone as U+FFFD, a whole pair kept');
  eq(P.clean('tab\there\nand\rthere'), { text: 'tab here and there', replaced: 3 }, 'tab and line ends from a font map as spaces');
  eq(P.clean('plain text, 한글, ﬁ'), { text: 'plain text, 한글, ﬁ', replaced: 0 }, 'other letters as they are (a ligature is not changed)');
  eq(P.endSpaces('a b   '), 'a b', 'spaces at the end of a line');
}
{ // paragraphs
  const L = (text, y, h = 10) => ({ text, y, h });
  eq(P.paragraphs([L('one', 700), L('two', 686), L('three', 672)]), ['one two three'], 'lines one step apart: one paragraph');
  eq(P.paragraphs([L('one', 700), L('two', 686), L('three', 658), L('four', 644)]), ['one two', 'three four'], 'a step of twice the usual: a new paragraph');
  eq(P.paragraphs([L('one', 700), L('', null), L('two', 686)]), ['one', 'two'], 'an empty line ends a paragraph');
  eq(P.paragraphs([L('left', 700), L('end.', 686), L('right', 700)]), ['left end.', 'right'], 'a line higher up: another column, a new paragraph');
  eq(P.paragraphs([L('the inter-', 700), L('national', 686)]), ['the inter-national'], 'a hyphen after a letter at a line end: joined without a space, the hyphen kept');
  eq(P.paragraphs([L('pages 12 -', 700), L('15', 686)]), ['pages 12 - 15'], 'a hyphen after a space: joined with a space');
  eq(P.paragraphs([L('東京の', 700), L('会議', 686)]), ['東京の会議'], 'between two Japanese or Chinese letters: no space');
  eq(P.paragraphs([L('검토', 700), L('결과', 686)]), ['검토 결과'], 'between two Korean letters: a space');
  eq(P.paragraphs([L('no place', null), L('either', null)]), ['no place either'], 'lines without a place: joined');
  // a hyphen that stands for a word left out ("short- and long-term"): the next line starts with a joining word
  eq(P.paragraphs([L('for short-', 700), L('and long-term use', 686)]), ['for short- and long-term use'], 'a hyphen before "and" on the next line: joined with a space');
  eq(P.paragraphs([L('pre-', 700), L('or post-war', 686), L('Ein-', 672), L('und Ausgang', 658), L('neither one-', 644), L('nor two-way', 630)]), ['pre- or post-war Ein- und Ausgang neither one- nor two-way'], 'before "or", "und", "nor": joined with a space');
  eq(P.paragraphs([L('the inter-', 700), L('android', 686), L('re-', 672), L('order', 658), L('co-', 644), L('and', 630)]), ['the inter-android re-order co- and'], 'a word that only starts with those letters: joined without a space; the word alone at the line: with one');
  // (2026-12-07) the joining word followed by a comma, semicolon, colon or slash ("and/or", "or,"): with a space; by a
  // hyphen or another letter (a word that goes on: "rock-and-roll", "or-ange"), by a full stop or a bracket: without
  eq(P.paragraphs([L('short-', 700), L('and/or long-term', 686), L('pre-', 672), L('or, as some say, post-war', 658), L('one-', 644), L('nor; two-way', 630), L('Ein-', 616), L('oder: Ausgang', 602)]), ['short- and/or long-term pre- or, as some say, post-war one- nor; two-way Ein- oder: Ausgang'], 'before "and/", "or,", "nor;", "oder:": joined with a space');
  eq(P.paragraphs([L('rock-', 700), L('and-roll', 686), L('re-', 672), L('or-der', 658), L('x-', 644), L('and.', 630), L('y-', 616), L('or)', 602), L('z-', 588), L('and2', 574)]), ['rock-and-roll re-or-der x-and. y-or) z-and2'], 'before "and-", "or-", "and.", "or)", "and2": joined without a space (as before)');
}
{ // a page's lines from PDF.js's text content (a made-up stream of runs): line ends, places, heights, the letter limit
  const page = (chunks) => ({ streamTextContent: () => { let k = 0; return { getReader: () => ({ read: async () => (k < chunks.length ? { value: { items: chunks[k++] }, done: false } : { done: true }), releaseLock() {} }) }; } });
  const it = (str, y, h, hasEOL = false) => ({ str, transform: [1, 0, 0, 1, 72, y], height: h, hasEOL });
  const r = await P.readPage(page([[it('', 700, 0), it('Hello ', 700, 10), it('world', 700, 12, true)], [it('next', 686, 10, true), { type: 'beginMarkedContent' }, it('last', 672, 9)]]), 100);
  eq(r, { lines: [{ text: 'Hello world', y: 700, h: 12 }, { text: 'next', y: 686, h: 10 }, { text: 'last', y: 672, h: 9 }], chars: 19, cut: false }, 'runs into lines at hasEOL, place of the first run with letters, tallest run');
  const c = await P.readPage(page([[it('abcdef', 700, 10, true), it('ghij', 686, 10)], [it('never read', 672, 10)]]), 8);
  eq([c.lines.map((l) => l.text), c.chars, c.cut], [['abcdef', 'gh'], 8, true], 'the letter limit: cut there, the rest of the stream read and dropped');
  // PDF.js's space items (spaces only, no height) over a gap between runs: left out under SPACE_GAP of the height of the
  // run before, kept from it on; kept when the run after is on another line, has no place or is missing
  const run = (str, x, w, opt = {}) => ({ str, transform: [10, 0, 0, 10, x, opt.y ?? 700], width: w, height: opt.h ?? 10, hasEOL: !!opt.eol });
  const sp = (x, w) => ({ str: ' ', transform: [1, 0, 0, 1, x, 700], width: w, height: 0, hasEOL: false });
  const g = await P.readPage(page([[run('background', 100, 50), sp(150, 1.7), run(', and', 151.7, 20, { eol: true }), run('word', 100, 20), sp(120, 1.85), run('next', 121.85, 20, { eol: true })], [run('a', 100, 5), sp(105, 1.79)], [run('b', 106.79, 5, { eol: true }), run('end', 100, 15), sp(115, 1), run('x', 0, 5, { y: 686, eol: true }), run('last', 100, 20), sp(120, 1)]]), 1000);
  eq(g.lines.map((l) => l.text), ['background, and', 'word next', 'ab', 'end x', 'last '], 'space items: a gap of 0.17 left out, 0.185 kept, across stream chunks, another line kept, at the end kept');
  eq(g.chars, 'background, andword nextabend xlast '.length, 'the spaces left out are not counted');
  eq(P.SPACE_GAP, 0.18, 'SPACE_GAP');
}
{ // the end of a file's text
  eq(P.fileEnd({}), '\n', 'read to the end: a line end');
  eq(P.fileEnd({ declared: 3, missing: 1 }), "\n\n[the file's page list names 3 pages; 1 of them could not be opened and is not in this text]\n", 'pages missing');
  eq(P.fileEnd({ how: 'stopped', page: 2, pages: 9, declared: 12, missing: 3 }), "\n\n[stopped at page 2 of 9: the pages after it were not read]\n\n[the file's page list names 12 pages; 3 of them could not be opened and are not in this text]\n", 'Stop and pages missing: both lines');
  eq(P.fileEnd({ how: 'time', page: 4, pages: 9 }), '\n\n[reading ended at page 4 of 9: the pages after it were not read]\n', 'another reason');
}
{ // what one page puts in the file
  const lines = [{ text: 'a  ', y: 700, h: 10 }, { text: 'b', y: 686, h: 10 }];
  eq(P.pageBlock(3, { lines }, { first: true, sep: true, join: false }).text, '----- Page 3 -----\na\nb', 'page line, lines');
  eq(P.pageBlock(3, { lines }, { first: false, sep: false, join: true }).text, '\n\na b', 'no page line, a paragraph, a blank line before');
  eq(P.pageBlock(3, { lines: [] }, { first: true, sep: true, join: false }), { text: '----- Page 3 -----\n[no text on this page]', chars: 0, noText: true, replaced: 0 }, 'no text, with page lines');
  eq(P.pageBlock(3, { lines: [{ text: '   ', y: 1, h: 1 }] }, { first: true, sep: false, join: false }).text, '[no text on page 3]', 'only spaces: no text, the page named without page lines');
  eq(P.pageBlock(4, { failed: true }, { first: true, sep: false, join: false }).text, '[could not read page 4]', 'a page that failed');
  eq(P.pageBlock(4, { over: true }, { first: true, sep: true, join: false }).text, '----- Page 4 -----\n[not read: more than 1,500,000 letters of text on this page]', 'a page over the letter limit');
  eq(P.pageBlock(2, { lines: [{ text: 'x', y: 1, h: 1 }], cut: true }, { first: true, sep: true, join: false }).text, '----- Page 2 -----\nx\n[the rest of this page was not read: more than 1,500,000 letters of text]', 'a page cut at the limit');
  eq(P.pageBlock(1, { lines: [{ text: '', y: null, h: 0 }, { text: 'mid', y: 5, h: 1 }, { text: '', y: null, h: 0 }, { text: 'end', y: 3, h: 1 }, { text: '', y: null, h: 0 }] }, { first: true, sep: false, join: false }).text, 'mid\n\nend', 'empty lines at the ends left out, between kept');
  eq(P.pageBlock(1, { lines }, { first: true, sep: false, join: false }).chars, 2, 'chars: the letters of the lines, line ends and end spaces not counted');
}
{ // time in step with the input: paragraphs, cleaning, a page's block (sizes of 100,000 and 300,000 lines or letters)
  const r1 = await linear(ok, { name: 'paragraphs of n lines, each ending in a hyphen', make: (k) => { const ls = Array.from({ length: k }, (_, i) => ({ text: 'word-', y: 1e7 - i * 14, h: 10 })); return () => P.paragraphs(ls); } });
  const r2 = await linear(ok, { name: 'clean of n letters, every other one a control character or half a pair', make: (k) => { const t = 'a\u0001\ud800'.repeat(k / 3); return () => P.clean(t); } });
  const r3 = await linear(ok, { name: 'a page of n empty lines then one line, n spaces before a letter', make: (k) => { const ls = [...Array.from({ length: k }, () => ({ text: '', y: null, h: 0 })), { text: ' '.repeat(k) + 'x' + ' '.repeat(k), y: 1, h: 1 }]; return () => P.pageBlock(1, { lines: ls }, { first: true, sep: true, join: false }); } });
  said.push(`time ratios 100k→300k: paragraphs ${r1.ratio.toFixed(1)}, clean ${r2.ratio.toFixed(1)}, page block ${r3.ratio.toFixed(1)}`);
}

// ---------- the made-up PDFs ----------
const DEV = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-p2t-node-'));
try {
  const EXP = await makeSamples(DEV);
  const D = (f) => path.join(DEV, f);
  // the pages of a text file written with page lines: { page: text }
  const split = (t) => { const out = {}; const re = /(?:^|\n\n)----- Page (\d+) -----\n/g; let m, last = null, at = 0; while ((m = re.exec(t))) { if (last !== null) out[last] = t.slice(at, m.index); last = Number(m[1]); at = re.lastIndex; } if (last !== null) out[last] = t.slice(at).replace(/\n\n\[(stopped at|reading ended|the text stops|the file's page list)[^\n]*\]\n$/, '').replace(/\n$/, ''); return out; }; // (the file's last line, when it ends early, is not part of its last page)
  let pagesChecked = 0;
  for (const [f, e] of Object.entries(EXP)) {
    const r = await N.fileText(D(f));
    const res = r.result;
    if (e.status === 'locked') { eq(res.error && res.error.code, 'locked', f); continue; }
    if (e.status === 'no-copy') { eq([res.error && res.error.code, res.pages], ['nocopy', e.pages], f + ': copying not allowed, nothing read'); eq(r.pages.length, 0, f + ': no page read'); continue; }
    if (e.status === 'damaged') { eq(res.error && res.error.code, e.why, f); continue; }
    if (e.status === 'damaged-or-partly') { ok(res.error || res.failed > 0, f + ': ' + JSON.stringify(res)); continue; }
    eq(res.pages, e.pages, f + ': pages');
    eq(res.noTextPages, e.noText, f + ': pages without text');
    const pages = split(r.text);
    eq(Object.keys(pages).map(Number), Array.from({ length: e.pages }, (_, i) => i + 1), f + ': a page line for each page');
    for (const p of e.noText) eq(pages[p], '[no text on this page]', `${f}: page ${p} says it has no text`);
    if (e.text) e.text.forEach((lines, i) => { if (lines && lines.join('').trim()) { eq(pages[i + 1], lines.join('\n'), `${f}: page ${i + 1} as written`); pagesChecked++; } });
    if (e.failed) { eq(res.failedPages, e.failed, f + ': pages that failed'); for (const p of e.failed) eq(pages[p], '[could not read this page]', f + ': failed page said'); }
    if (e.over) { eq(res.overPages, e.over.length, f + ': pages over the letter limit'); for (const p of e.over) ok(pages[p].startsWith('[not read: more than 1,500,000 letters'), f + ': over said'); }
    if (e.declared) { eq([res.declared, res.missing], [e.declared, e.declared - e.pages], f + ': the page list names more pages than PDF.js opened'); ok(r.text.endsWith(`[the file's page list names ${e.declared} pages; 1 of them could not be opened and is not in this text]\n`), f + ': said at the end of the file'); }
    if (e.controls !== undefined) eq(res.replaced, e.controls, f + ': control characters counted');
    if (e.status === 'no-text') eq(res.noText, res.pages, f + ': every page without text');
    ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\r]/.test(r.text) && !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(r.text), f + ': no control character or half pair in the text file');
    // the chars of the result = the letters of the lines written (for the files whose every page was read)
    if (e.text && !e.failed && !e.over && e.controls === undefined) eq(res.chars, e.text.flat().reduce((a, l) => a + [...l].length, 0), f + ': characters counted');
  }
  said.push(`${Object.keys(EXP).length} made-up files: ${pagesChecked} pages equal to the lines written, pages without text and failed pages named as made`);
  { // the choices on the made-up files
    const t = (await N.fileText(D('t01-plain.pdf'), { join: true })).text;
    const pages = split(t);
    EXP['t01-plain.pdf'].paragraphs.forEach((ps, i) => eq(pages[i + 1], ps.join('\n\n'), `paragraphs, page ${i + 1}`));
    const noSep = (await N.fileText(D('t02-mixed-scan.pdf'), { sep: false })).text;
    ok(!noSep.includes('----- Page'), 'no page lines');
    eq((noSep.match(/\[no text on page (\d+)\]/g) || []).map((x) => Number(/\d+/.exec(x)[0])), [4, 7, 8], 'without page lines, each page without text is named by its number');
    eq(noSep.split('\n\n').length, 12, 'a blank line between pages');
    const rg = await N.fileText(D('t02-mixed-scan.pdf'), { ranges: P.parseRange('3-4, 8, 11-20').ranges });
    eq(Object.keys(split(rg.text)).map(Number), [3, 4, 8, 11, 12], 'a page range: those pages, in order');
    eq([rg.result.asked, rg.result.outside, rg.result.noTextPages], [5, 8, [4, 8]], 'a page range: pages asked, pages past the end counted, pages without text among them');
    const stop = await N.fileText(D('t02-mixed-scan.pdf'), { stopAfter: 5 });
    ok(stop.text.endsWith('\n\n[stopped at page 5 of 12: the pages after it were not read]\n') && Object.keys(split(stop.text)).length === 5, 'Stop: the pages read, then the line that says where it stopped');
    const over = await N.fileText(D('t02-mixed-scan.pdf'), { limits: { ...P.READ, pageChars: 10 } });
    eq([over.result.overPages, over.result.read, over.result.noTextPages], [9, 3, [4, 7, 8]], 'a lower letter limit: each page with more text, counted from the file first, is not read and is counted');
    const enc = await N.fileText(D('t11-encrypted-copy-allowed.pdf'));
    eq(split(enc.text)[1], EXP['t11-encrypted-copy-allowed.pdf'].text[0].join('\n'), 'encrypted, no open password, copying allowed: read');
    const cm = await N.fileText(D('t03-korean.pdf'), { cmaps: false });
    ok(!split(cm.text)[1].includes('견적서'), 'without the character maps, the Korean that needs them is not read (the page says so: cmaps)');
    said.push('paragraphs as written by hand, no page lines, a page range with pages past the end counted, Stop, the letter limit, an encrypted copy');
  }
  { // the two-column pages: the order the file draws them (column by column: each column whole; row by row: mixed)
    const c = split((await N.fileText(D('t04-columns.pdf'))).text)[1].split('\n');
    eq(c.slice(1, 13), [...Array.from({ length: 6 }, (_, k) => `Left column, line ${k + 1}.`), ...Array.from({ length: 6 }, (_, k) => `Right column, line ${k + 1}.`)], 'two columns drawn column by column: the left one, then the right one');
    const rows = split((await N.fileText(D('t05-columns-by-row.pdf'))).text)[1].split('\n');
    eq(rows.slice(1), EXP['t05-columns-by-row.pdf'].left.map((l, k) => `${l} ${EXP['t05-columns-by-row.pdf'].right[k]}`), 'two columns drawn row by row: each line of the left column with the right one beside it');
    const tb = split((await N.fileText(D('t06-table.pdf'))).text)[1].split('\n');
    eq(tb, EXP['t06-table.pdf'].table.map((r) => r.join(' ')), 'a table drawn row by row: one line a row, cells apart by a space');
    said.push('columns drawn column by column read in order; drawn row by row read side by side; a table one line a row');
  }
  { // the hostile reader used by the shared check: an answer, not a throw
    const r = await N.readBytes(new TextEncoder().encode('%PDF-1.7\n' + '<<'.repeat(1000)));
    ok(r.error || r.result, 'hostile: an answer');
  }
  { // a page list whose /Count is not the number of pages in it (the pages are counted in the list itself)
    const three = [{ lines: ['One.'] }, { lines: ['Two.'] }, { lines: ['Three.'] }];
    const counted = (c, opts = {}) => { const s = Buffer.from(makePdf({ pages: three, ...opts })).toString('latin1'); ok(s.includes('/Count 3 >>'), 'the made-up file has /Count 3'); return new Uint8Array(Buffer.from(s.replace('/Count 3 >>', `/Count ${c} >>`), 'latin1')); }; // (one digit for one: the offsets of the file stay right)
    const big = await N.fileText(counted(5));
    eq([big.result.pages, big.result.missing, Object.keys(split(big.text)).length], [3, 0, 3], '/Count 5 over 3 pages: all 3 read, no page said missing');
    ok(!big.text.includes("page list names"), '/Count 5 over 3 pages: no line of missing pages');
    const small = await N.fileText(counted(2));
    eq([small.result.pages, small.result.declared, small.result.missing], [2, 3, 1], '/Count 2 over 3 pages: PDF.js opens 2, the list names 3, 1 said missing');
    ok(small.text.endsWith("[the file's page list names 3 pages; 1 of them could not be opened and is not in this text]\n"), '/Count 2 over 3 pages: said at the end of the file');
    const absent = await N.fileText(counted(9, { missing: [2] }));
    eq([absent.result.declared, absent.result.missing], [3, 1], 'a page absent and /Count 9: the list names 3, as with a right /Count');
    // a soft hyphen at a line end, given by the font's map: PDF.js leaves it out (see src/pdf-text.js paragraphs)
    const shy = await N.fileText(makePdf({ pages: [{ lines: [['the inter', { u: '­', glyph: 'hyphen' }], 'national order'] }] }));
    eq(split(shy.text)[1], 'the inter\nnational order', 'a soft hyphen at a line end: not given by PDF.js 4.10.38');
    said.push('a /Count over and under the pages in the list, a soft hyphen at a line end');
  }
} finally { fs.rmSync(DEV, { recursive: true, force: true }); }
console.log(said.join('\n'));
console.log(`pdf-text: ${n} checks`);
