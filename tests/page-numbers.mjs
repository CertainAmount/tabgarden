// Node-only checks of src/page-numbers.js (the Add Page Numbers engine): the counting rules (start, skipped pages
// counted or not, the Pages field, {n} and {total}), the placement maths, and the saved files read back by Poppler
// through research/add-page-numbers/judge.mjs: on every page of the generated test files (4 sizes x 4 turns x with
// and without a smaller CropBox, odd page boxes, a page that leaves a scale and a colour set, inherited resources
// with the font name already taken) the number is in the chosen corner at the chosen distance, upright as a reader
// shows the page, and pdftotext finds it; even pages swap left and right when asked; pages that must stay without a
// number get no ink. The rest of the file stays: page count, sizes, /Rotate, the original words.
// Run: node tests/page-numbers.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere;
// PN_ENGINE=<path> to run the same checks on another copy of the engine). Needs Poppler.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/add-page-numbers');
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const P = await import(pathToFileURL(process.env.PN_ENGINE || path.join(HERE, '../src/page-numbers.js')).href);
const J = await import(pathToFileURL(path.join(RES, 'judge.mjs')).href);
const { makeSamples } = await import(pathToFileURL(path.join(RES, 'samples.mjs')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber } = L;
const tmp = J.makeTmp();
let n = 0; const fails = [];
const ok = (cond, what) => { n++; if (!cond) fails.push(what); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// ---------- counting ----------
eq(P.label('Page {n} of {total}', 3, 12), 'Page 3 of 12', 'label');
eq(P.label('{n}/{total} {n}', 7, 9), '7/9 7', 'label repeats');
eq(P.label('  p.\t{n} ', 2, 2), 'p. 2', 'label white space');
eq(P.label('{x} {N}', 1, 2), '{x} {N}', 'label leaves other braces');
eq(P.plan(4, {}), { items: [{ i: 0, n: 1 }, { i: 1, n: 2 }, { i: 2, n: 3 }, { i: 3, n: 4 }], total: 4 }, 'plan default');
eq(P.plan(4, { start: 10 }), { items: [{ i: 0, n: 10 }, { i: 1, n: 11 }, { i: 2, n: 12 }, { i: 3, n: 13 }], total: 13 }, 'plan start');
eq(P.plan(5, { skip: 2 }), { items: [{ i: 2, n: 1 }, { i: 3, n: 2 }, { i: 4, n: 3 }], total: 3 }, 'plan skip, not counted');
eq(P.plan(5, { skip: 2, countSkipped: true }), { items: [{ i: 2, n: 3 }, { i: 3, n: 4 }, { i: 4, n: 5 }], total: 5 }, 'plan skip, counted');
eq(P.plan(5, { skip: 1, start: 0 }), { items: [{ i: 1, n: 0 }, { i: 2, n: 1 }, { i: 3, n: 2 }, { i: 4, n: 3 }], total: 3 }, 'plan start 0');
eq(P.plan(5, { pages: [1, 3] }), { items: [{ i: 1, n: 2 }, { i: 3, n: 4 }], total: 5 }, 'plan pages: others counted');
eq(P.plan(5, { pages: [0, 1, 4], skip: 1 }), { items: [{ i: 1, n: 1 }, { i: 4, n: 4 }], total: 4 }, 'plan pages and skip');
eq(P.plan(3, { skip: 9 }).items, [], 'plan skip past the end: no page (the page refuses this with a sentence)');
eq(P.numberItems(4, { pattern: '{n}', swapEven: true }).items.map((x) => x.swap), [false, true, false, true], 'even pages of the file swap');
eq(P.numberItems(4, { pattern: '{n}', swapEven: true, skip: 1 }).items.map((x) => [x.i, x.swap]), [[1, true], [2, false], [3, true]], 'swap goes by page of the file, not by number');
eq(P.numberItems(3, { pattern: '{n}' }).items.map((x) => x.swap), [false, false, false], 'no swap unless asked');

// ---------- placement maths (exact: a 600 x 400 box at 100 50; text 50 wide, 7 high, margin 20) ----------
const box = [100, 50, 700, 450], m = { w: 50, asc: 7 };
const at = (rot, pos, swap) => P.textMatrix(box, rot, m, { pos, margin: 20 }, swap).m.map((v) => +v.toFixed(3));
eq(at(0, 'bottom-left'), [1, 0, 0, 1, 120, 70], 'rot 0 bottom-left');
eq(at(0, 'top-right'), [1, 0, 0, 1, 630, 423], 'rot 0 top-right');
eq(at(0, 'bottom-center'), [1, 0, 0, 1, 375, 70], 'rot 0 bottom-center');
eq(at(0, 'bottom-left', true), [1, 0, 0, 1, 630, 70], 'swap: left becomes right');
eq(at(0, 'bottom-center', true), [1, 0, 0, 1, 375, 70], 'swap leaves centre');
// turned 90: shown 400 wide, 600 high; shown x runs up the page, shown y runs to the left; lower left = (700, 50)
eq(at(90, 'bottom-left'), [0, 1, -1, 0, 680, 70], 'rot 90 bottom-left');
eq(at(90, 'top-right'), [0, 1, -1, 0, 127, 380], 'rot 90 top-right');
eq(at(180, 'bottom-left'), [-1, 0, 0, -1, 680, 430], 'rot 180 bottom-left');
eq(at(270, 'bottom-left'), [0, -1, 1, 0, 120, 430], 'rot 270 bottom-left');
{ const t = P.textMatrix([0, 0, 60, 30], 0, m, { pos: 'top-right', margin: 20 }); eq([t.fit, t.m.map((v) => +v.toFixed(3))], [false, [1, 0, 0, 1, 0, 3]], 'too small: moved in'); }
{ const t = P.textMatrix(box, 0, { ...m, desc: 2 }, { pos: 'bottom-left', margin: 0 }); eq([t.fit, t.m.map((v) => +v.toFixed(3))], [false, [1, 0, 0, 1, 100, 52]], 'distance 0 at the bottom: letters below the baseline stay on the page'); }

// ---------- saved files, judged by Poppler ----------
const { files, grid } = await makeSamples(L);
const src = Object.fromEntries(Object.entries(files).map(([k, b]) => { const f = path.join(tmp, k); fs.writeFileSync(f, b); return [k, f]; }));
async function numbered(name, o) {
  const doc = await PDFDocument.load(files[name], { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const { items } = P.numberItems(doc.getPageCount(), { start: 1, ...o });
  const r = await P.addPageNumbers(L, doc, font, items, { size: o.size, color: [0, 0, 0], pos: o.pos, margin: o.margin });
  const f = path.join(tmp, `out-${name}`); fs.writeFileSync(f, await doc.save({ updateFieldAppearances: false, addDefaultPage: false }));
  return { f, items, r };
}
async function judgeAll(name, o, what) {
  const { f, items, r } = await numbered(name, o);
  const by = new Map(items.map((it) => [it.i, it]));
  const count = (await PDFDocument.load(fs.readFileSync(f))).getPageCount();
  let good = 0;
  for (let i = 0; i < count; i++) {
    const it = by.get(i);
    const row = await J.judge(L, src[name], f, i + 1, it ? { words: it.text, size: o.size, pos: o.pos, margin: o.margin, swap: it.swap } : { words: null }, tmp);
    const g = name === 'grid.pdf' ? ` (${grid[i].size}, /Rotate ${grid[i].rot}, ${grid[i].crop ? 'CropBox' : 'no CropBox'})` : '';
    ok(row.ok, `${what} page ${i + 1}${g}: ${JSON.stringify(row)}`);
    if (row.ok) good++;
  }
  J.forget();
  return { f, good, count, r };
}
const MM = P.UNITS.mm, OF = 'Page {n} of {total}';
const runs = [];
runs.push(['grid, top-left', await judgeAll('grid.pdf', { pattern: OF, pos: 'top-left', size: 10, margin: 10 * MM }, 'grid top-left')]);
const sw = await judgeAll('grid.pdf', { pattern: OF, pos: 'bottom-right', size: 10, margin: 10 * MM, swapEven: true }, 'grid bottom-right, even pages swapped');
runs.push(['grid, bottom-right with even pages swapped', sw]);
ok(sw.r.smaller > 0 && sw.r.moved >= sw.r.smaller, 'grid: some tiny turned pages needed smaller words: ' + JSON.stringify(sw.r));
runs.push(['grid, digits at the top centre, 18 pt, 0 distance', await judgeAll('grid.pdf', { pattern: '{n}', pos: 'top-center', size: 18, margin: 0 }, 'grid top-center 18 pt')]);
for (const pos of ['bottom-center', 'top-right']) runs.push([`odd boxes, ${pos}`, await judgeAll('odd.pdf', { pattern: '{n} / {total}', pos, size: 11, margin: 0.5 * 72 }, 'odd ' + pos)]);
const sk = await judgeAll('three.pdf', { pattern: OF, pos: 'bottom-left', size: 10, margin: 10 * MM, skip: 1, countSkipped: true, start: 7 }, 'skip 1 counted, start 7');
runs.push(['three, skip 1 counted, start 7', sk]);
eq([1, 2, 3].map((p) => J.pageText(sk.f, p).match(/Page \d+ of \d+/g)), [null, ['Page 8 of 9'], ['Page 9 of 9']], 'skip 1 counted, start 7: words');
runs.push(['three, bottom-left at distance 0, 18 pt', await judgeAll('three.pdf', { pattern: OF, pos: 'bottom-left', size: 18, margin: 0 }, 'bottom-left 18 pt distance 0')]);
{ const r = await numbered('three.pdf', { pattern: '{n}', pos: 'bottom-center', size: 10, margin: 0 }); eq(r.r.moved, 0, 'digits only at distance 0: no room kept under the baseline, nothing moved'); }
runs.push(['three, digits at the bottom centre, distance 0', await judgeAll('three.pdf', { pattern: '{n}', pos: 'bottom-center', size: 10, margin: 0 }, 'digits at distance 0')]);
const pg = await judgeAll('three.pdf', { pattern: OF, pos: 'top-center', size: 10, margin: 10 * MM, pages: [0, 2], skip: 0 }, 'pages 1 and 3');
runs.push(['three, pages 1 and 3', pg]);
eq([1, 2, 3].map((p) => J.pageText(pg.f, p).match(/Page \d+ of \d+/g)), [['Page 1 of 3'], null, ['Page 3 of 3']], 'pages 1 and 3: words');

// the rest of the file stays: page count, shown sizes, /Rotate as stored, the original words
async function facts(f) {
  const d = await PDFDocument.load(fs.readFileSync(f), { updateMetadata: false });
  return d.getPages().map((p) => [p.getMediaBox(), p.getCropBox(), p.getRotation().angle, p.node.get(PDFName.of('Rotate')) instanceof PDFNumber]);
}
for (const [name, f] of [['grid.pdf', sw.f], ['odd.pdf', (await numbered('odd.pdf', { pattern: '{n}', pos: 'bottom-left', size: 10, margin: 20 })).f]]) {
  eq(await facts(f), await facts(src[name]), name + ': boxes and /Rotate unchanged');
  const pages = (await facts(f)).length;
  for (let p = 1; p <= pages; p++) {
    const before = J.pageText(src[name], p), after = J.pageText(f, p);
    for (const w of before.split(' ').filter(Boolean)) ok(after.includes(w), `${name} page ${p}: original word ${w} kept`);
  }
  const imgs = execFileSync('pdfimages', ['-list', f], { encoding: 'utf8' }).trim().split('\n').length - 2;
  eq(imgs, 0, name + ': no image added');
}
// size: about a hundred bytes a page
{
  const b = files['three.pdf'], d = await PDFDocument.load(b); const resaved = (await d.save()).length;
  const { f } = await numbered('three.pdf', { pattern: OF, pos: 'bottom-center', size: 10, margin: 20 });
  const grow = fs.statSync(f).size - resaved;
  ok(grow > 0 && grow < 1500, `three pages grew by ${grow} bytes (over a plain re-save)`);
}
// characters Helvetica cannot write are refused, not dropped
{
  const doc = await PDFDocument.load(files['three.pdf']); const font = await doc.embedFont(StandardFonts.Helvetica);
  let err = null; try { await P.addPageNumbers(L, doc, font, [{ i: 0, text: '쪽 1' }], { size: 10, pos: 'bottom-center', margin: 20 }); } catch (e) { err = e.message; }
  ok(/cannot write: 쪽/.test(String(err)), 'Korean refused: ' + err);
}
// a font name already in use on the page is not reused (odd.pdf page 7 has a font named TgPn)
{
  const { f } = await numbered('odd.pdf', { pattern: '{n}', pos: 'bottom-left', size: 10, margin: 20 });
  const d = await PDFDocument.load(fs.readFileSync(f));
  const fonts = d.getPages()[6].node.Resources().lookup(PDFName.of('Font'));
  ok(fonts.get(PDFName.of('TgPn1')) && d.context.lookup(fonts.get(PDFName.of('TgPn'))).get(PDFName.of('BaseFont')).asString() === '/Courier', 'TgPn kept, number font as TgPn1');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fails.length) { console.log(fails.slice(0, 30).join('\n')); console.log(`page-numbers: ${fails.length} of ${n} checks failed`); process.exit(1); }
const judged = runs.reduce((s, [, r]) => s + r.count, 0);
console.log(`page-numbers (Node): ${n} checks passed; ${judged} pages judged by Poppler in ${runs.length} runs (${runs.map(([k, r]) => `${k} ${r.good}/${r.count}`).join('; ')})`);
