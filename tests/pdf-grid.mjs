// Node-only checks of src/long-page.js (Split Long PDF Page, "Cut into a grid"), with generated files. The engine writes
// with pdf-lib; the results are read back two other ways:
//   - PDF.js (pdfjs-dist legacy build): each piece's visible box and turn, mapped through the original page's own
//     viewport into the original as shown. The pieces must cover it exactly (area sum = the whole, no two overlapping,
//     the outer edges the same), come in reading order (top to bottom, then left to right, as shown), keep the turn, and
//     each piece as shown must be one cell's size. Turns 0, 90, 180 and 270, own and inherited, a crop box inside the
//     media box, a box written upside down with negative numbers, and a page with UserUnit.
//   - Poppler pdftoppm: the original drawn at 72 dpi and every piece drawn at 72 dpi, put back together in reading
//     order, must give the same picture (pixel by pixel, a small tolerance for edge smoothing).
// Also: the page list rules, the refusals (1 × 1, too many pieces, too small, bad and out-of-range lists), pages not
// chosen stay as they were, annotations go to the piece that holds their centre (a pop-up with its parent), links,
// bookmarks and named destinations into the page go to the piece that holds their place, and the pieces of a page share
// its content stream (the file barely grows).
// Run: node tests/pdf-grid.mjs   (PDF_LIB=<pdf-lib.esm.js>; PDF_GRID_SRC=<another copy of src/long-page.js>, for the
// mutation check). Needs Poppler.
import './tmp-root.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const GR = await import(pathToFileURL(process.env.PDF_GRID_SRC || path.join(HERE, '../src/long-page.js')).href);
const pdfjs = await import(pathToFileURL(path.join(HERE, '../node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFArray, PDFDict, PDFRef, PDFString, rgb } = L;
const N = (s) => PDFName.of(s);
let n = 0; const fails = [];
const ok = (cond, what) => { n++; if (!cond) fails.push(what); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-grid-'));

// ---------- test files ----------
// one page w × h (in its own units) drawn with a coloured band in each of a 4 × 4 grid of its visible box, a dark
// diagonal across it and a word in each band, so every piece looks different and a piece in the wrong place shows
async function makePage(d, f, { w = 400, h = 300, box = null, rotate = 0, userUnit = 0 } = {}) {
  const b = box || [0, 0, w, h];
  const [x0, y0, x1, y1] = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
  const p = d.addPage([w, h]);
  p.node.set(N('MediaBox'), d.context.obj(b));
  const bw = (x1 - x0) / 4, bh = (y1 - y0) / 4;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    p.drawRectangle({ x: x0 + i * bw + 3, y: y0 + j * bh + 3, width: bw - 6, height: bh - 6, color: rgb((i * 60 + 20) / 255, (j * 60 + 20) / 255, ((i + j) * 25 + 40) / 255) });
    p.drawText(`c${i}r${j}`, { x: x0 + i * bw + 8, y: y0 + j * bh + 10, size: 9, font: f, color: rgb(1, 1, 1) });
  }
  p.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 4, color: rgb(0.1, 0.1, 0.1) });
  if (rotate) p.node.set(N('Rotate'), PDFNumber.of(rotate));
  if (userUnit) p.node.set(N('UserUnit'), PDFNumber.of(userUnit));
  return p;
}
async function oneFile(opts = {}) {
  const d = await PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(StandardFonts.Helvetica);
  await makePage(d, f, opts);
  return d;
}

// ---------- reading back ----------
async function jsPages(bytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) { const p = await doc.getPage(i); out.push({ view: p.view.slice(), rotate: p.rotate, vp: p.getViewport({ scale: 1 }) }); }
  await doc.destroy();
  return out;
}
// a box [x0 y0 x1 y1] in the page's units as a rectangle of the page as shown (viewport of the original)
const shown = (vp, b) => {
  const pts = [[b[0], b[1]], [b[2], b[3]], [b[0], b[3]], [b[2], b[1]]].map(([x, y]) => vp.convertToViewportPoint(x, y));
  return [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))];
};
const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const close = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));

// The tiling of the original page `orig` (PDF.js reading of the source) by `pieces` (PDF.js readings of the result)
function tiling(name, orig, pieces, cols, rows) {
  const vp = orig.vp, W = vp.width, H = vp.height;
  const rects = pieces.map((p) => shown(vp, p.view));
  // each piece keeps the original's turn, and as shown it is one cell
  ok(pieces.every((p) => p.rotate === orig.rotate), `${name}: the pieces keep the turn ${orig.rotate}: ${pieces.map((p) => p.rotate)}`);
  ok(pieces.every((p) => close(p.vp.width, W / cols, 1e-9) && close(p.vp.height, H / rows, 1e-9)), `${name}: each piece is shown ${W / cols} × ${H / rows}: ${pieces.map((p) => `${p.vp.width}×${p.vp.height}`)}`);
  // the union: the outer edges and the area add up, and no two overlap
  const sum = rects.reduce((t, r) => t + area(r), 0);
  ok(close(sum, W * H, 1e-9), `${name}: pieces cover ${sum} of ${W * H}`);
  let overlap = 0;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) overlap += area(meet(rects[i], rects[j]));
  ok(overlap <= 1e-9 * W * H, `${name}: overlap ${overlap}`);
  const outer = [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];
  ok(close(outer[0], 0) && close(outer[1], 0) && close(outer[2], W) && close(outer[3], H), `${name}: outer edges ${outer} of ${W} × ${H}`);
  // reading order: piece k is at column k % cols, row floor(k / cols) as shown
  const placed = rects.map((r, k) => close(r[0], ((k % cols) * W) / cols, 1e-9) && close(r[1], (Math.floor(k / cols) * H) / rows, 1e-9));
  ok(placed.every(Boolean), `${name}: reading order, pieces out of place: ${placed.map((x, k) => (x ? '' : k + 1)).filter(Boolean)} (${rects.map((r) => r.map((v) => Math.round(v)).join(',')).join(' | ')})`);
  return rects;
}

// Poppler drawing at 72 dpi: [w, h, rgb bytes]
function ppm(file, page, crop = true) {
  const out = path.join(tmp, `r${Math.random().toString(36).slice(2)}`);
  execFileSync('pdftoppm', ['-r', '72', '-f', String(page), '-l', String(page), '-singlefile', ...(crop ? ['-cropbox'] : []), file, out]);
  const b = fs.readFileSync(out + '.ppm');
  fs.rmSync(out + '.ppm');
  // P6 <w> <h> <max>\n<data>
  let at = 0; const words = [];
  while (words.length < 4) { while (b[at] === 32 || b[at] === 10 || b[at] === 13 || b[at] === 9) at++; let s = ''; while (!(b[at] === 32 || b[at] === 10 || b[at] === 13 || b[at] === 9)) s += String.fromCharCode(b[at++]); words.push(s); }
  return { w: +words[1], h: +words[2], px: b.subarray(at + 1) };
}
// the pieces drawn and put back side by side compared with the original drawn: pixels that differ by more than 48 in a
// channel (edge smoothing along a cut may differ by a little), out of all
function pictureMatch(name, srcFile, srcPage, outFile, firstPiece, cols, rows) {
  const o = ppm(srcFile, srcPage);
  let off = 0, total = o.w * o.h, sizeOk = true;
  const cw = o.w / cols, ch = o.h / rows;
  for (let k = 0; k < cols * rows; k++) {
    const p = ppm(outFile, firstPiece + k);
    if (p.w !== Math.round(cw) || p.h !== Math.round(ch)) { sizeOk = false; continue; }
    const ox = Math.round((k % cols) * cw), oy = Math.round(Math.floor(k / cols) * ch);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const a = ((oy + y) * o.w + ox + x) * 3, c = (y * p.w + x) * 3;
      if (Math.abs(o.px[a] - p.px[c]) > 48 || Math.abs(o.px[a + 1] - p.px[c + 1]) > 48 || Math.abs(o.px[a + 2] - p.px[c + 2]) > 48) off++;
    }
  }
  ok(sizeOk, `${name}: pieces drawn at ${Math.round(cw)} × ${Math.round(ch)} px`);
  ok(off / total < 0.002, `${name}: ${off} of ${total} pixels differ from the original when the pieces are put back`);
  return off;
}

const save = (d) => d.save({ addDefaultPage: false, updateFieldAppearances: false });
const write = (name, bytes) => { const f = path.join(tmp, name); fs.writeFileSync(f, bytes); return f; };
async function cut(src, cols, rows, pagesText = '') {
  const doc = await PDFDocument.load(src, { updateMetadata: false });
  const pages = GR.gridPages(pagesText, doc.getPageCount());
  const plan = GR.gridPlan(L, doc, { cols, rows, pages });
  const done = await GR.applyGrid(L, doc, plan);
  return { doc, plan, done, bytes: await save(doc) };
}
const summary = [];

// ---------- 1. the cells themselves (no file) ----------
{
  const g = { box: [0, 0, 400, 300], rot: 0, uu: 1 };
  const c = GR.gridCells(g, 2, 2).map((x) => x.box);
  ok(JSON.stringify(c) === JSON.stringify([[0, 150, 200, 300], [200, 150, 400, 300], [0, 0, 200, 150], [200, 0, 400, 150]]), 'cells 2 × 2 of 400 × 300, top left first: ' + JSON.stringify(c));
  const e = GR.gridEdges(0, 100, 3);
  ok(e.length === 4 && e[0] === 0 && e[3] === 100, 'edges end exactly at both ends: ' + e);
  const g90 = { box: [0, 0, 400, 300], rot: 90, uu: 1 };
  // turned 90° clockwise, the shown top left is the page's own bottom left: the first piece holds x 0..150 (shown
  // height 400 / 2 ... no: shown 300 wide × 400 tall, so across runs along y, down along x)
  ok(JSON.stringify(GR.gridCells(g90, 2, 1).map((x) => x.box)) === JSON.stringify([[0, 0, 400, 150], [0, 150, 400, 300]]), 'cells 2 × 1 turned 90°: ' + JSON.stringify(GR.gridCells(g90, 2, 1).map((x) => x.box)));
}

// ---------- 2. turns, boxes and the pictures put back ----------
const cases = [
  { name: 'A3-like 2 × 1', opts: { w: 1190.55, h: 841.89 }, cols: 2, rows: 1, picture: false },
  { name: 'turn 0, 2 × 2', opts: {}, cols: 2, rows: 2 },
  { name: 'turn 90, 2 × 2', opts: { rotate: 90 }, cols: 2, rows: 2 },
  { name: 'turn 180, 2 × 2', opts: { rotate: 180 }, cols: 2, rows: 2 },
  { name: 'turn 270, 2 × 2', opts: { rotate: 270 }, cols: 2, rows: 2 },
  { name: 'turn 90, 3 × 2', opts: { w: 600, h: 300, rotate: 90 }, cols: 2, rows: 3 },
  { name: 'turn 270, 1 × 4', opts: { w: 400, h: 200, rotate: 270 }, cols: 1, rows: 4 },
  { name: 'turn -90 (as 270), 2 × 2', opts: { rotate: -90 }, cols: 2, rows: 2 },
  { name: 'upside-down box with negative numbers, 2 × 2', opts: { box: [200, 150, -200, -150] }, cols: 2, rows: 2 },
  { name: 'upside-down negative box turned 90, 2 × 4', opts: { box: [200, 150, -200, -150], rotate: 90 }, cols: 2, rows: 4 },
  { name: 'UserUnit 2, 2 × 2', opts: { userUnit: 2 }, cols: 2, rows: 2, picture: false },
];
for (const cs of cases) {
  const src = await save(await oneFile(cs.opts));
  const r = await cut(src, cs.cols, cs.rows);
  const [orig] = await jsPages(src), out = await jsPages(r.bytes);
  ok(out.length === cs.cols * cs.rows, `${cs.name}: ${out.length} pages`);
  tiling(cs.name, orig, out, cs.cols, cs.rows);
  if (cs.picture !== false) { const off = pictureMatch(cs.name, write(`s-${n}.pdf`, src), 1, write(`o-${n}.pdf`, r.bytes), 1, cs.cols, cs.rows); summary.push(`${cs.name}: ${off} px off`); }
}

// a crop box inside the media box (the visible part is cut, the rest stays outside every piece), turned 90
{
  const d = await oneFile({ w: 500, h: 400, rotate: 90 });
  d.getPage(0).node.set(N('CropBox'), d.context.obj([50, 50, 450, 350]));
  d.getPage(0).node.set(N('TrimBox'), d.context.obj([60, 60, 440, 340]));
  d.getPage(0).node.set(N('ArtBox'), d.context.obj([0, 0, 500, 400]));
  const src = await save(d);
  const r = await cut(src, 2, 2);
  const [orig] = await jsPages(src), out = await jsPages(r.bytes);
  ok(JSON.stringify(orig.view) === JSON.stringify([50, 50, 450, 350]), 'crop box read by PDF.js: ' + orig.view);
  // Poppler's own reading of each piece's boxes: crop, trim and art box are the media box (none left from the whole page)
  const info = execFileSync('pdfinfo', ['-box', '-f', '1', '-l', '4', write('crop-o-info.pdf', r.bytes)], { encoding: 'utf8' });
  const boxes = {};
  for (const m of info.matchAll(/^Page\s+(\d+)\s+(MediaBox|CropBox|BleedBox|TrimBox|ArtBox):\s+([-\d.\s]+)$/gm)) (boxes[m[1]] ||= {})[m[2]] = m[3].trim().split(/\s+/).map(Number).join(',');
  const same = Object.values(boxes).filter((b) => b.MediaBox && ['CropBox', 'BleedBox', 'TrimBox', 'ArtBox'].every((k) => b[k] === b.MediaBox)).length;
  ok(same === 4, 'Poppler: each piece has crop, bleed, trim and art box equal to its media box: ' + JSON.stringify(boxes));
  tiling('crop box, turned 90', orig, out, 2, 2);
  summary.push(`crop box turned 90: ${pictureMatch('crop box, turned 90', write('crop-s.pdf', src), 1, write('crop-o.pdf', r.bytes), 1, 2, 2)} px off`);
}
// a crop box that does not meet the media box counts as the media box (as PDF.js does)
{
  const d = await oneFile({});
  d.getPage(0).node.set(N('CropBox'), d.context.obj([1000, 1000, 1100, 1100]));
  const src = await save(d);
  const r = await cut(src, 2, 2);
  tiling('crop box outside the media box', (await jsPages(src))[0], await jsPages(r.bytes), 2, 2);
}
// turn, media box and resources inherited from the page tree; the new pages get them on themselves
{
  const d = await oneFile({});
  const pg = d.getPage(0), root = d.catalog.lookup(N('Pages'), PDFDict);
  root.set(N('Rotate'), PDFNumber.of(90));
  root.set(N('MediaBox'), pg.node.get(N('MediaBox'))); pg.node.delete(N('MediaBox'));
  root.set(N('Resources'), pg.node.get(N('Resources'))); pg.node.delete(N('Resources'));
  const src = await save(d);
  const [orig] = await jsPages(src);
  ok(orig.rotate === 90 && orig.view[2] === 400, 'inherited turn and box read by PDF.js: ' + orig.rotate + ' ' + orig.view);
  const r = await cut(src, 2, 2);
  tiling('inherited turn, box and resources', orig, await jsPages(r.bytes), 2, 2);
  summary.push(`inherited: ${pictureMatch('inherited turn, box and resources', write('inh-s.pdf', src), 1, write('inh-o.pdf', r.bytes), 1, 2, 2)} px off`);
  const back = await PDFDocument.load(r.bytes);
  ok(back.getPages().slice(1).every((p) => p.node.get(N('Rotate')) instanceof PDFNumber) && back.getPages().every((p) => p.node.get(N('Resources')) !== undefined), 'each new piece has its turn written on itself, every piece its resources');
}

// ---------- 3. several pages, a list, what is not chosen stays ----------
{
  const d = await PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(StandardFonts.Helvetica);
  await makePage(d, f, { w: 300, h: 200 }); await makePage(d, f, { w: 600, h: 300, rotate: 180 }); await makePage(d, f, { w: 200, h: 300 });
  const src = await save(d);
  const r = await cut(src, 3, 2, '2');
  const js = await jsPages(r.bytes), orig = await jsPages(src);
  ok(js.length === 2 + 6, 'only page 2 is cut: ' + js.length);
  ok(JSON.stringify(js[0].view) === JSON.stringify(orig[0].view) && JSON.stringify(js[7].view) === JSON.stringify(orig[2].view) && js[7].rotate === 0, 'pages 1 and 3 keep their boxes');
  tiling('page 2 of 3, turned 180, 3 × 2', orig[1], js.slice(1, 7), 3, 2);
  const s = write('multi-s.pdf', src), o = write('multi-o.pdf', r.bytes);
  pictureMatch('page 2 of 3', s, 2, o, 2, 3, 2);
  pictureMatch('page 1 untouched', s, 1, o, 1, 1, 1);
  pictureMatch('page 3 untouched', s, 3, o, 8, 1, 1);
  ok(r.done.pages === 1 && r.done.pieces === 6, 'counts: ' + JSON.stringify(r.done));
}
{
  ok(JSON.stringify(GR.gridPages('', 3)) === '[0,1,2]', 'empty list: every page');
  ok(JSON.stringify(GR.gridPages('3, 1-2, 2', 5)) === '[0,1,2]', 'a list in any order, each page once, in page order');
  ok(JSON.stringify(GR.gridPages('4-', 5)) === '[3,4]' && JSON.stringify(GR.gridPages('-2', 5)) === '[0,1]', 'open ranges');
  const code = (f) => { try { f(); return 'none'; } catch (e) { return e instanceof GR.GridError ? `${e.code}:${JSON.stringify(e.info)}` : 'other:' + e.message; } };
  ok(code(() => GR.gridPages('1-x', 5)) === 'range:{"part":"1-x"}', 'not a range');
  ok(code(() => GR.gridPages('3-2', 5)) === 'range:{"part":"3-2"}', 'backwards range');
  ok(code(() => GR.gridPages('0', 5)) === 'range:{"part":"0"}', 'page 0');
  ok(code(() => GR.gridPages('2, 6', 5)) === 'rangeOut:{"part":"6","n":5}', 'past the end');
  const d = await oneFile({});
  ok(code(() => GR.gridPlan(L, d, { cols: 1, rows: 1, pages: [0] })) === 'one:{}', '1 × 1 is refused');
  ok(code(() => GR.gridPlan(L, d, { cols: 11, rows: 1, pages: [0] })).startsWith('side:'), '11 across is refused');
  ok(code(() => GR.gridPlan(L, d, { cols: 2, rows: 1, pages: [] })) === 'none:{}', 'no page');
  const many = Array.from({ length: 101 }, () => 0);
  ok(code(() => GR.gridPlan(L, d, { cols: 10, rows: 10, pages: many })) === `pieces:{"got":10100,"limit":${GR.GRID_MAX_PIECES}}`, 'over 10,000 pieces is refused before anything');
  ok(code(() => GR.gridPlan(L, d, { cols: 10, rows: 10, pages: many.slice(1) })) === 'none', 'exactly 10,000 pieces is planned');
  const tiny = await oneFile({ w: 20, h: 50 });
  ok(code(() => GR.gridPlan(L, tiny, { cols: 10, rows: 2, pages: [0] })) === 'small:{"page":1,"w":2,"h":25}', 'a piece under 3 pt is refused: ' + code(() => GR.gridPlan(L, tiny, { cols: 10, rows: 2, pages: [0] })));
  ok(code(() => GR.gridPlan(L, tiny, { cols: 6, rows: 2, pages: [0] })) === 'none', 'a piece of 3.33 pt is planned');
  const three = await oneFile({ w: 30, h: 30 });
  ok(code(() => GR.gridPlan(L, three, { cols: 10, rows: 10, pages: [0] })) === 'none', 'a piece of exactly 3 pt (the limit) is planned');
}

// ---------- 4. annotations, links, bookmarks, named destinations ----------
{
  const d = await oneFile({});
  const ctx = d.context, page = d.getPage(0);
  // a link in the bottom right cell going to a place in the top right cell; a note in the top left cell with a pop-up
  // in the bottom left cell (it goes with its note); a named destination and a bookmark to the bottom left cell
  const dest = ctx.obj([page.ref, N('XYZ'), 300, 280, null]);
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [250, 20, 350, 60], Dest: dest, P: page.ref }));
  const note = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [20, 250, 40, 270], Contents: PDFString.of('note'), P: page.ref });
  const noteRef = ctx.register(note);
  const pop = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [20, 20, 120, 80], Parent: noteRef, P: page.ref }));
  note.set(N('Popup'), pop);
  const off = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [900, 900, 950, 950], P: page.ref }));
  page.node.set(N('Annots'), ctx.obj([link, noteRef, pop, off]));
  d.catalog.set(N('Dests'), ctx.obj({ low: ctx.obj([page.ref, N('FitH'), 40]) }));
  const outline = ctx.obj({ Title: PDFString.of('B'), Dest: ctx.obj([page.ref, N('XYZ'), 50, 100, 0]) });
  const oRef = ctx.register(outline);
  const outlines = ctx.register(ctx.obj({ Type: 'Outlines', First: oRef, Last: oRef, Count: 1 }));
  outline.set(N('Parent'), outlines);
  d.catalog.set(N('Outlines'), outlines);
  d.catalog.set(N('OpenAction'), ctx.obj([page.ref, N('FitV'), 350]));
  const src = await save(d);
  const r = await cut(src, 2, 2);
  const back = await PDFDocument.load(r.bytes);
  const refs = back.getPages().map((p) => p.ref.toString());
  const subtypesOn = back.getPages().map((p) => { const a = p.node.lookup(N('Annots')); return a instanceof PDFArray ? a.asArray().map((x) => back.context.lookup(x).lookup(N('Subtype')).decodeText()).join(',') : ''; });
  ok(JSON.stringify(subtypesOn) === JSON.stringify(['Text,Popup,Square', '', '', 'Link']), 'annotations by their centre (pop-up with its note, the one outside on the first piece): ' + JSON.stringify(subtypesOn));
  const linkBack = back.getPage(3).node.lookup(N('Annots')).lookup(0);
  ok(linkBack.get(N('P')).toString() === refs[3], 'the link names its new page');
  const target = (arr) => refs.indexOf(arr.get(0).toString());
  ok(target(linkBack.lookup(N('Dest'))) === 1, 'the link goes to the top right piece (XYZ 300 280)');
  ok(target(back.catalog.lookup(N('Dests')).lookup(N('low'))) === 2, 'the named destination (FitH 40) goes to the first bottom piece');
  const ol = back.catalog.lookup(N('Outlines')).lookup(N('First'));
  ok(target(ol.lookup(N('Dest'))) === 2, 'the bookmark (XYZ 50 100) goes to the bottom left piece');
  ok(target(back.catalog.lookup(N('OpenAction'))) === 1, 'the open action (FitV 350) goes to the first right piece');
  const pd = back.getPage(1).node.get(N('Contents')).toString();
  ok(back.getPages().every((p) => p.node.get(N('Contents')).toString() === pd), 'the four pieces share one content stream');
  ok(r.bytes.length - src.length < 1500, `the file grows by little: ${src.length} -> ${r.bytes.length}`);
  summary.push(`links: ${src.length} -> ${r.bytes.length} bytes`);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fails.length) { console.log(fails.join('\n')); console.log(`pdf-grid: ${fails.length} of ${n} checks failed`); process.exit(1); }
console.log(summary.join('; '));
console.log(`pdf-grid: ${n} checks passed (turns 0/90/180/270, crop box, upside-down box, inherited turn; tiling read by PDF.js, pictures put back with Poppler)`);
