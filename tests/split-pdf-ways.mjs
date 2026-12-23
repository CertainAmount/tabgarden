// Node checks of Split PDF's ways of splitting (src/split-plan.js, src/pdf-split.js), without a browser:
// - the Pages field: what may be typed (en and em dash, full-width digits and marks, "-" alone refused), the names of the
//   files (no two alike, in page order past page 999), every N pages, one file for each bookmark;
// - what a new file holds of the document, read back with other programs (Poppler's pdfinfo, PDF.js): page labels, document
//   information without a date made up, language, viewer settings; and what it does not hold is counted and said: every
//   count of leftOf has its line (a value put in each), and the lines of a file that has everything name everything;
// - a file with a bookmark tree of 3,000, one page out of each of 2,000 pages, a file cut short, an encrypted one;
// - changes to the two modules that must fail these checks (mutants).
// The same pictures as in the original, and no pictures of other pages: tests/pdf-used.mjs. By file size: tests/split-pdf-size.mjs.
// Run: node tests/split-pdf-ways.mjs   Needs Poppler.
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), NM = path.join(HERE, '../node_modules');
const imp = (p) => import(pathToFileURL(p).href);
const L = await imp(process.env.PDF_LIB || path.join(NM, 'pdf-lib/dist/pdf-lib.esm.js'));
const { TOOLS, UI } = await imp(path.join(HERE, '../tools.mjs'));
const T = { ...UI.en, ...TOOLS.find((t) => t.id === 'split-pdf').strings.en };
const fmt = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)); // as src/common.js
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- a file with everything a document can say about its pages ----------
export async function everything({ pages = 8 } = {}) {
  const d = await L.PDFDocument.create({ updateMetadata: false }), c = d.context, N = (s) => L.PDFName.of(s), S = (s) => L.PDFString.of(s), H = (s) => L.PDFHexString.fromText(s);
  const R = (o) => c.register(c.obj(o)), font = await d.embedFont(L.StandardFonts.Helvetica), cat = d.catalog;
  const ps = Array.from({ length: pages }, (_, i) => { const p = d.addPage([300, 400]); p.drawText(`PAGE ${i + 1}`, { x: 50, y: 350, size: 20, font }); return p; });
  cat.set(N('PageLabels'), c.obj({ Kids: [R({ Limits: [0, 3], Nums: [0, { S: 'r' }, 3, { S: 'D' }] }), R({ Limits: [6, 6], Nums: [6, { S: 'D', P: S('A-'), St: 5 }] })] })); // i ii iii 1 2 3 A-5 A-6
  // bookmarks: one book title over four chapters, one with sections, one that only heads others, one that leads nowhere
  const root = c.nextRef(), book = c.nextRef(), ch = [0, 1, 2, 3, 4].map(() => c.nextRef()), sec = c.nextRef();
  const to = (i, ...how) => [ps[i].ref, ...(how.length ? how : ['Fit'])];
  c.assign(root, c.obj({ Type: 'Outlines', First: book, Last: book, Count: 7 }));
  c.assign(book, c.obj({ Title: S('The Book'), Parent: root, First: ch[0], Last: ch[4], Count: 6, Dest: to(0) }));
  c.assign(ch[0], c.obj({ Title: H('1장: 시작/끝?'), Parent: book, Next: ch[1], Dest: to(1) }));
  c.assign(ch[1], c.obj({ Title: S('Two'), Parent: book, Prev: ch[0], Next: ch[2], First: sec, Last: sec, Count: 1 })); // no target of its own
  c.assign(sec, c.obj({ Title: S('Section'), Parent: ch[1], A: { S: 'GoTo', D: S('mid') } }));
  c.assign(ch[2], c.obj({ Title: S('Three'), Parent: book, Prev: ch[1], Next: ch[3], Dest: to(6, 'XYZ', null, 380, null) }));
  c.assign(ch[3], c.obj({ Title: S('Same page'), Parent: book, Prev: ch[2], Next: ch[4], Dest: to(6) }));
  c.assign(ch[4], c.obj({ Title: S('On the web'), Parent: book, Prev: ch[3], A: { S: 'URI', URI: S('https://example.com/') } }));
  cat.set(N('Outlines'), root); cat.set(N('PageMode'), N('FullScreen'));
  const add = (i, o) => { const r = R({ Type: 'Annot', ...o }); ps[i].node.addAnnot(r); return r; };
  add(0, { Subtype: 'Link', Rect: [40, 300, 200, 320], Dest: to(3) });
  add(0, { Subtype: 'Link', Rect: [40, 270, 200, 290], Dest: S('mid') });
  add(0, { Subtype: 'Link', Rect: [40, 240, 200, 260], A: { S: 'URI', URI: S('page.html') } });
  const push = add(0, { Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: S('go'), Rect: [220, 300, 280, 320], A: { S: 'GoTo', D: to(3) }, AP: { N: c.register(c.stream('0 0 60 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 20] })) } });
  const form = d.getForm(), tf = form.createTextField('name'); tf.setText('typed'); tf.addToPage(ps[0], { x: 40, y: 180, width: 200, height: 30 });
  const bare = add(0, { Subtype: 'Widget', FT: 'Tx', T: S('bare'), V: S('no picture'), Rect: [40, 120, 240, 150] });
  const sig = add(0, { Subtype: 'Widget', FT: 'Sig', T: S('sig'), Rect: [40, 60, 200, 90], V: R({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 1, 2, 3], Contents: L.PDFHexString.of('00') }) });
  cat.lookup(N('AcroForm')).set(N('XFA'), S('<x/>'));
  for (const r of [push, bare, sig]) cat.lookup(N('AcroForm')).lookup(N('Fields')).push(r);
  const ocg = R({ Type: 'OCG', Name: S('Answers') });
  cat.set(N('OCProperties'), c.obj({ OCGs: [ocg], D: { OFF: [ocg] } }));
  ps[1].node.normalizedEntries().Resources.set(N('Properties'), c.obj({ oc: ocg }));
  ps[1].node.addContentStream(c.register(c.stream('/OC /oc BDC 50 100 200 60 re f EMC')));
  const spec = (n) => ({ Type: 'Filespec', F: S(n), EF: { F: c.register(c.stream('x', { Type: 'EmbeddedFile' })) } });
  cat.set(N('Names'), c.obj({ Dests: { Names: [S('mid'), to(3, 'FitH', 100)] }, EmbeddedFiles: { Names: [S('a'), spec('a.xml'), S('b'), spec('b.xml')] }, JavaScript: { Names: [S('j'), { S: 'JavaScript', JS: S('1') }] }, Renditions: { Names: [] } }));
  cat.set(N('OpenAction'), c.obj({ S: 'JavaScript', JS: S('2') })); cat.set(N('AA'), c.obj({ WC: { S: 'JavaScript', JS: S('3') } }));
  cat.set(N('Lang'), S('ko-KR')); cat.set(N('MarkInfo'), c.obj({ Marked: true })); cat.set(N('StructTreeRoot'), R({ Type: 'StructTreeRoot', K: [R({ Type: 'StructElem', S: 'P' })] }));
  cat.set(N('ViewerPreferences'), c.obj({ Direction: 'R2L', DisplayDocTitle: true, PrintPageRange: [0, 1] })); cat.set(N('PageLayout'), N('TwoPageRight')); cat.set(N('URI'), c.obj({ Base: S('https://example.com/a/') }));
  cat.set(N('OutputIntents'), c.obj([{ Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: S('sRGB') }])); cat.set(N('Metadata'), c.register(c.stream('<x/>', { Type: 'Metadata', Subtype: 'XML' })));
  cat.set(N('Threads'), c.obj([R({ Type: 'Thread', I: { Title: S('t') } })])); cat.set(N('MyOwn'), c.obj({}));
  c.trailerInfo.Info = R({ Title: H('제목'), Author: S('An Author'), Subject: S('S'), Keywords: S('k1; k2'), Creator: S('A Writer'), Company: S('A Company'), GTS_PDFXVersion: S('PDF/X-3:2003'), Producer: S('Old Producer') }); // no CreationDate
  return Buffer.from(await d.save({ updateFieldAppearances: false }));
}

const info = (bytes, dir, ...more) => { const f = path.join(dir, 'i.pdf'); fs.writeFileSync(f, bytes); return execFileSync('pdfinfo', [...more, f], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); };
const field = (t, k) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(t) || [])[1];
async function labels(bytes) {
  const { getDocument } = await imp(path.join(NM, 'pdfjs-dist/legacy/build/pdf.mjs'));
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 }), doc = await task.promise;
  try { return await doc.getPageLabels(); } finally { await task.destroy(); }
}

// ---------- the checks: a list of what is wrong ----------
export async function problems(P, S, { dir, quick = false }) {
  const bad = [], ok = (c, what) => { count++; if (!c) bad.push(what); };
  let count = 0;
  // the Pages field
  const read = (t, n = 12) => { const p = P.planOf(t, n, false); return p.files ? p.files.map(P.rangesText).join('; ') : p.none ? 'none' : p.error.code; };
  for (const [typed, want] of [['1-3', '1-3'], ['1\u20133', '1-3'], ['1\u20143', '1-3'], ['1 \u2212 3', '1-3'], ['1~3', '1-3'], ['1\uff5e3', '1-3'], ['1\u301c3', '1-3'], ['\uff11\uff0d\uff13\uff0c\uff15', '1-3, 5'], ['1\u30fc3', '1-3'], ['1\u30012', '1-2'], ['1-2\uff1b\uff13', '1-2; 3'], ['\u30001 -\u00a03', '1-3'],
    ['-3', '1-3'], ['11-', '11-12'], ['-', 'range'], ['\u2013', 'range'], ['1;-', 'range'], ['3-1', 'range'], ['0', 'range'], ['0-2', 'range'], ['13', 'out'], ['2-13', 'out'], ['20-', 'out'], ['1-2-3', 'range'], ['a', 'range'], ['1.5', 'range'], [' , ;', 'none'], ['1,1', '1, 1'], ['1-2; 2-3', '1-2; 2-3'], ['3,1', '3, 1'], ['1e1', 'range']])
    ok(read(typed) === want, `"${typed}" read as ${read(typed)}, expected ${want}`);
  ok(P.planOf('1\u20133, x\u2013y', 12, false).error.info.part === 'x\u2013y', 'a refused part is shown as it was typed');
  ok(P.planOf('', 12, false).files.length === 12 && P.planOf('', 12, false).every, 'an empty field: every page');
  // names: no two alike, in page order when sorted by name
  for (const [text, each, n, want] of [['1,1', true, 5, ['a-p001.pdf', 'a-p001-2.pdf']], ['1-2; 2-3', true, 5, ['a-p001.pdf', 'a-p002.pdf', 'a-p002-2.pdf', 'a-p003.pdf']], ['1; 1000', true, 1200, ['a-p0001.pdf', 'a-p1000.pdf']], ['1-2; 2-3', false, 5, ['a-part1.pdf', 'a-part2.pdf']], ['1,1', false, 5, ['a-extract.pdf']]]) {
    const got = P.fileNames('a', P.planOf(text, n, each), n);
    ok(same(got, want), `names of ${text}: ${got}`);
  }
  { const n = 10001, got = P.fileNames('a', P.planOf('', n, false), n); ok(new Set(got).size === n && same([...got].sort(), got), '10,001 single pages: names in page order, no two alike'); }
  { const stem = '가'.repeat(100), got = P.fileNames(stem, { files: [[0], [1]], names: ['나'.repeat(40), null] }, 2); ok(got.every((x) => Buffer.byteLength(x) <= 255), `Korean names within 255 bytes: ${got.map((x) => Buffer.byteLength(x))}`); }
  // every N pages
  ok(same(P.everyPages(5, 2), [[0, 1], [2, 3], [4]]) && same(P.everyPages(4, 2), [[0, 1], [2, 3]]), 'every 2 pages');
  ok(same(['2', ' \uff12 ', '0', '', '-2', '2.5', 'x', '1'].map(P.pagesPerFile), [2, 2, null, null, null, null, null, 1]), 'pages in each file as typed');

  // a file with everything
  const all = await everything(), doc = await S.openPdf(L, all), m = S.bookmarksOf(L, doc);
  ok(m.count === 7 && m.level === 2 && same(m.over, ['The Book']), `bookmarks ${m.count}, level ${m.level}, over ${m.over}`);
  ok(same(m.list.map((x) => [x.title, x.page, x.low]), [['1장: 시작/끝?', 1, false], ['Two', 3, true], ['Three', 6, false], ['Same page', 6, false], ['On the web', null, false]]), `bookmark targets ${JSON.stringify(m.list)}`);
  const by = P.byBookmarks(m, doc.pages);
  ok(same(by.files.map(P.rangesText), ['1', '2-3', '4-6', '7-8']) && by.front === 1 && same(by.same, ['Same page']) && same(by.lost, ['On the web']) && same(by.low, [{ title: 'Two', page: 4 }]), `by bookmarks: ${JSON.stringify(by)}`);
  ok(same(P.fileNames('book', by, 8), ['book-01-before-first-bookmark.pdf', 'book-02-1장_ 시작-끝_.pdf', 'book-03-Two.pdf', 'book-04-Three.pdf']), `their names: ${P.fileNames('book', by, 8)}`);
  ok(same(P.byBookmarks({ list: [] }, 8).files, []), 'no bookmarks: no files');
  const out = [], left = await S.splitFiles(L, doc, by.files, { onFile: (k, b) => out.push(b) });
  // what goes along
  const before = info(all, dir), after = info(out[2], dir), custom = info(out[2], dir, '-custom');
  for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'CreationDate']) ok(field(before, k) === field(after, k), `${k}: ${field(before, k)} -> ${field(after, k)}`);
  ok(/Company:\s+A Company/.test(custom) && !/GTS_/.test(custom) && !/Old Producer/.test(after), 'an entry of its own goes along, the old Producer and the PDF/X mark do not');
  if (!quick) {
    const lab = []; for (const b of out) lab.push(await labels(b));
    ok(same(lab, [['i'], ['ii', 'iii'], ['1', '2', '3'], ['A-5', 'A-6']]), `page labels: ${JSON.stringify(lab)}`);
    const mixed = []; await S.splitFiles(L, doc, [[7, 0, 1, 4]], { onFile: (k, b) => mixed.push(b) });
    ok(same(await labels(mixed[0]), ['A-6', 'i', 'ii', '2']), `labels of pages 8, 1, 2, 5: ${await labels(mixed[0])}`);
  }
  { const d = await L.PDFDocument.load(out[2], { updateMetadata: false }), g = (k) => String(d.catalog.lookup(L.PDFName.of(k)));
    ok(g('Lang') === '(ko-KR)' && g('PageLayout') === '/TwoPageRight' && /R2L/.test(g('ViewerPreferences')) && !/PrintPageRange/.test(g('ViewerPreferences')) && /example\.com\/a/.test(g('URI')) && g('PageMode') === 'undefined', `the catalog: ${d.catalog}`); }
  // what does not, counted
  const want = { bookmarks: 7, places: 1, view: true, files: 2, xfa: true, tags: true, signatures: 1, actions: 3, xmp: true, intents: true, threads: 1, labels: false, other: ['MyOwn', 'Renditions'], links: 2, buttons: 1, fields: 2, bare: 1, cleared: [], unsure: [], hidden: ['Answers'], layers: false };
  ok(same(left, want), `left out: ${JSON.stringify(left)}`);
  // every count has its line, one for one thing and one for several, with nothing left in braces
  for (const k of Object.keys(want)) for (const v of Array.isArray(want[k]) ? [k === 'unsure' ? [3] : ['Zed'], k === 'unsure' ? [3, 4, 9] : ['Zed', 'Yan']] : typeof want[k] === 'boolean' ? [true] : [1, 1234]) {
    const none = Object.fromEntries(Object.entries(want).map(([x, y]) => [x, Array.isArray(y) ? [] : typeof y === 'boolean' ? false : 0]));
    const l = P.leftLines({ ...none, [k]: v }, T, fmt, 'a.pdf');
    const must = Array.isArray(v) ? (k === 'unsure' ? (v.length > 1 ? '3-4, 9' : '3') : v.join(', ')) : v === 1234 ? '1,234' : '';
    ok(l.length === 1 && l[0].includes(must) && !/[{}]|undefined/.test(l[0]), `${k} = ${JSON.stringify(v)}: ${JSON.stringify(l)}`);
    ok(!P.leftLines(none, T, fmt, 'a.pdf').length, 'nothing left out, nothing said');
  }
  ok(P.LEFT.length === Object.keys(want).length && P.LEFT.every(([of]) => of(want) !== undefined), 'no line for a count that is not made');
  // a plain file: nothing to say
  { const d = await L.PDFDocument.create(); d.addPage(); d.addPage(); const o = await S.openPdf(L, await d.save()); const l = await S.splitFiles(L, o, [[0]], { onFile: () => {} }); ok(!P.leftLines(l, T, fmt, 'a.pdf').length, `a plain file: ${P.leftLines(l, T, fmt, 'a.pdf')}`); }
  // labels that cannot be read are said, and the file is made all the same
  { const d = await L.PDFDocument.load(all, { updateMetadata: false }); d.catalog.set(L.PDFName.of('PageLabels'), L.PDFName.of('x')); const o = await S.openPdf(L, await d.save({ updateFieldAppearances: false })); const l = await S.splitFiles(L, o, [[0]], { onFile: () => {} }); ok(l.labels === true, 'labels in no form that can be read'); }
  if (quick) return { bad, count };
  // long ones
  { const { chain } = await imp(path.join(HERE, 'pdf-chains.mjs')).catch(() => ({})); if (chain) { const o = await S.openPdf(L, chain('bookmarks', 3000)); ok(S.bookmarksOf(L, o).count === 3000, '3,000 bookmarks in a row'); } }
  { const d = await L.PDFDocument.create(), f = await d.embedFont(L.StandardFonts.Helvetica); for (let i = 0; i < 2000; i++) d.addPage([200, 200]).drawText(`p ${i + 1}`, { x: 9, y: 9, size: 9, font: f });
    const o = await S.openPdf(L, await d.save()), t0 = process.cpuUsage(); let n = 0; await S.splitFiles(L, o, P.planOf('', 2000, false).files, { onFile: () => { n++; } }); const t = process.cpuUsage(t0);
    ok(n === 2000, '2,000 files of one page'); console.log(`  2,000 pages, each its own file: ${Math.round((t.user + t.system) / 1000)} ms CPU`); }
  // refusals
  const code = async (b) => { try { await S.openPdf(L, b); return 'opened'; } catch (e) { return e.code; } };
  ok(await code(new Uint8Array(0)) === 'empty' && await code(Buffer.from('not a pdf')) === 'damaged', 'empty, not a PDF');
  { const d = await L.PDFDocument.create(); d.addPage(); d.context.trailerInfo.Encrypt = d.context.obj({ Filter: 'Standard' }); ok(await code(await d.save()) === 'encrypted', 'encrypted'); }
  { const cut = all.subarray(0, Math.floor(all.length * 0.6)); const c = await code(cut); ok(['opened', 'damaged', 'no-pages'].includes(c), `cut short: ${c}`); }
  { const got = []; await S.openPdf(L, all, { onRead: (a, b) => got.push([a, b]) }); ok(got.length && got[0][0] === 0 && got.every(([a, b]) => a <= b && b === all.length), 'bytes read are counted'); }
  return { bad, count };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ways-')), SRC = path.join(HERE, '../src');
  let { bad, count } = await problems(await imp(path.join(SRC, 'split-plan.js')), await imp(path.join(SRC, 'pdf-split.js')), { dir });
  const MUTANTS = [
    ['split-plan.js', 'a dash alone means every page', "if (m && (m[1] || m[2])) {", 'if (m) {'],
    ['split-plan.js', 'the same page twice, one name', "`-${c}` : ''", "'' : ''"],
    ['split-plan.js', 'three digits whatever the length', 'Math.max(3, String(n).length)', '3'],
    ['split-plan.js', 'pages before the first bookmark lost', 'if (starts.length && starts[0] > 0) add(0, starts[0], null);', ''],
    ['split-plan.js', 'a line left out', "[(l) => l.buttons, 'spLButtons', 'spLButtonsOne'], ", ''],
    ['pdf-split.js', 'a creation date made up', "for (const k of ['Creator', 'CreationDate']) info.delete(N(k));", ''],
    ['pdf-split.js', 'labels start again in each file', 'if (l.n !== 1) r.set', 'if (false) r.set'],
    ['pdf-split.js', 'a heading without a target of its own lost', 'todo = [first(d)];', 'todo = [];'],
    ['pdf-split.js', 'an unknown entry not said', '.filter((k) => !Object.hasOwn(CATALOG, k))', '.filter(() => false)'],
    ['pdf-split.js', 'links not counted', 'said.links = copied.links;', ''],
  ];
  for (const [file, what, from, to] of MUTANTS) {
    count++;
    const m = fs.mkdtempSync(path.join(dir, 'mut-')); fs.mkdirSync(path.join(m, 'src'));
    for (const f of ['pdf-pages.js', 'pdf-used.js', 'pdf-reach.js', 'pdf-split.js', 'split-plan.js', 'safe-out.js', 'csv-excel.js']) fs.copyFileSync(path.join(SRC, f), path.join(m, 'src', f));
    const code = fs.readFileSync(path.join(SRC, file), 'utf8');
    if (code.split(from).length !== 2) { bad.push(`mutant "${what}": its text stands ${code.split(from).length - 1} times`); continue; }
    fs.writeFileSync(path.join(m, 'src', file), code.replace(from, () => to));
    let got; try { got = (await problems(await imp(path.join(m, 'src/split-plan.js')), await imp(path.join(m, 'src/pdf-split.js')), { dir, quick: !/labels/.test(what) })).bad; } catch (e) { got = [String(e.message)]; }
    if (!got.length) bad.push(`mutant "${what}" passed the checks`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(bad, [], `split-pdf-ways: ${bad.length} of ${count} failed`);
  console.log(`split-pdf-ways: ${count} checks passed`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
