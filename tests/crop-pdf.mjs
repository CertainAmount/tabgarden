// Node-only checks of src/pdf-crop.js (the Crop PDF engine), with generated files and Poppler as an outside reader:
// - margins as shown go to the right side of the page's own box for /Rotate 0, 90, 180, 270 (a written-out table);
// - the saved CropBox is what was asked (pdfinfo -box), the MediaBox and the content streams are unchanged, TrimBox and
//   ArtBox end up inside the crop box, an inherited CropBox is the starting point, pages not in the plan are untouched;
// - Find white margins, end to end with Poppler's pictures: the ink of a page drawn by pdftoppm -cropbox (which applies
//   /Rotate and the crop box) is found, the page is cropped to it, and drawn again the ink touches all four edges;
// - text outside the new box is still in the file (pdftotext reads it from the media box) and is left out with -cropbox;
// - the white threshold, the padding, the union of several pages, and margins that leave too little are refused.
// Run: node tests/crop-pdf.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere). Needs Poppler.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const C = await import(pathToFileURL(path.join(HERE, '../src/pdf-crop.js')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber, rgb } = L;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-crop-'));
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
let n = 0; const fails = [];
const ok = (cond, what) => { n++; if (!cond) fails.push(what); };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;
const save = async (doc, name) => { const f = path.join(TMP, name); fs.writeFileSync(f, await doc.save()); return f; };
// pdfinfo -box: { page: { MediaBox: [..], CropBox: [..], TrimBox, ArtBox, rot } }
function boxes(file) {
  const out = {};
  for (const line of sh('pdfinfo', ['-box', '-f', '1', '-l', '999', file]).split('\n')) {
    let m = /^Page\s+(\d+)\s+(MediaBox|CropBox|BleedBox|TrimBox|ArtBox):\s+([-\d.\s]+)$/.exec(line);
    if (m) { (out[m[1]] ||= {})[m[2]] = m[3].trim().split(/\s+/).map(Number); continue; }
    m = /^Page\s+(\d+)\s+rot:\s+(\d+)/.exec(line); if (m) (out[m[1]] ||= {}).rot = +m[2];
  }
  return out;
}
// a page drawn by Poppler at 72 dpi as RGB pixels (PPM), with its own /Rotate and its crop box (-cropbox: pdftoppm
// draws the media box unless told)
function draw(file, page, dpi = 72) {
  const base = path.join(TMP, 'r'); for (const f of fs.readdirSync(TMP)) if (f.startsWith('r-') || f === 'r.ppm') fs.rmSync(path.join(TMP, f));
  sh('pdftoppm', ['-cropbox', '-r', String(dpi), '-f', String(page), '-l', String(page), '-singlefile', file, base]);
  const b = fs.readFileSync(base + '.ppm'); const head = b.subarray(0, 40).toString('latin1').match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  const w = +head[1], h = +head[2], px = b.subarray(head[0].length), rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = px[i * 3]; rgba[i * 4 + 1] = px[i * 3 + 1]; rgba[i * 4 + 2] = px[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  return { w, h, rgba };
}

// ---------- 1. the side table ----------
{
  const m = { t: 1, r: 2, b: 3, l: 4 }; // as shown
  // own sides [top, right, bottom, left] for each turn (90: the page's top shows on the right, its left on the top)
  const want = { 0: [1, 2, 3, 4], 90: [2, 3, 4, 1], 180: [3, 4, 1, 2], 270: [4, 1, 2, 3] };
  for (const r of [0, 90, 180, 270]) ok(JSON.stringify(C.ownInsets(m, r)) === JSON.stringify(want[r]), `ownInsets rot ${r}: ${C.ownInsets(m, r)}`);
  ok(JSON.stringify(C.ownInsets(m, 0, 2)) === JSON.stringify([0.5, 1, 1.5, 2]), 'UserUnit 2 halves the insets');
}
// ---------- 2. crop boxes and refusals ----------
{
  const info = { w: 595, h: 842, rot: 0, box: [0, 0, 595, 842], uu: 1 };
  ok(JSON.stringify(C.cropBoxFor(info, { t: 10, r: 20, b: 30, l: 40 }).box) === JSON.stringify([40, 30, 575, 832]), 'crop box rot 0');
  ok(C.cropBoxFor(info, { t: 0, r: 300, b: 0, l: 293 }).error === 'small', 'less than 3 pt left: refused');
  ok(!C.cropBoxFor(info, { t: 0, r: 296, b: 0, l: 296 }).error, 'exactly 3 pt left: allowed');
  ok(C.cropBoxFor(info, { t: -1, r: 0, b: 0, l: 0 }).error === 'bad', 'negative margin refused');
  const turned = { w: 842, h: 595, rot: 90, box: [0, 0, 595, 842], uu: 1 };
  // shown top 10 -> own left 10; shown right 20 -> own top 20; shown bottom 30 -> own right 30; shown left 40 -> own bottom 40
  ok(JSON.stringify(C.cropBoxFor(turned, { t: 10, r: 20, b: 30, l: 40 }).box) === JSON.stringify([10, 40, 565, 822]), 'crop box rot 90');
}
// ---------- 3. files: boxes as asked, the rest unchanged ----------
{
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  d.catalog.Pages().set(PDFName.of('CropBox'), d.context.obj([10, 10, 590, 830])); // inherited by every page
  const rots = [0, 90, 180, 270, 0];
  for (const [i, r] of rots.entries()) {
    const p = d.addPage([595, 842]);
    p.drawText(`Body text of page ${i + 1}`, { x: 100, y: 400, size: 20, font: f });
    p.drawText(`MARGINWORD${i + 1}`, { x: 100, y: 822, size: 6, font: f }); // in the page's own top margin, wholly outside the new box
    if (r) p.node.set(PDFName.of('Rotate'), PDFNumber.of(r));
  }
  d.getPages()[4].node.set(PDFName.of('TrimBox'), d.context.obj([0, 0, 595, 842]));
  d.getPages()[4].node.set(PDFName.of('ArtBox'), d.context.obj([500, 700, 595, 842]));
  const src = await save(d, 'src.pdf');
  const before = boxes(src), streams = (doc) => doc.getPages().map((p) => String(p.node.get(PDFName.of('Contents'))));
  const doc = await PDFDocument.load(fs.readFileSync(src)); const s0 = streams(doc);
  const m = { t: 15, r: 25, b: 35, l: 45 };
  const res = C.cropPages(L, doc, [0, 1, 2, 3, 4].filter((i) => i !== 2).map((index) => ({ index, m })));
  ok(JSON.stringify(res) === JSON.stringify({ changed: [0, 1, 3, 4], refused: [] }), 'changed pages: ' + JSON.stringify(res));
  ok(JSON.stringify(streams(doc)) === JSON.stringify(s0), 'content references unchanged');
  const out = await save(doc, 'out.pdf'), after = boxes(out);
  // start box [10 10 590 830]; own insets [top right bottom left] by rot, from the table in 1
  const own = { 0: [15, 25, 35, 45], 90: [25, 35, 45, 15], 270: [45, 15, 25, 35] };
  const exp = (r) => { const [T, R, B, Lf] = own[r]; return [10 + Lf, 10 + B, 590 - R, 830 - T]; };
  for (const [i, r] of rots.entries()) {
    const p = String(i + 1);
    ok(JSON.stringify(after[p].MediaBox) === JSON.stringify(before[p].MediaBox), `page ${p} MediaBox unchanged`);
    ok(after[p].rot === before[p].rot, `page ${p} rotation unchanged`);
    if (i === 2) { ok(JSON.stringify(after[p].CropBox) === JSON.stringify([10, 10, 590, 830]), 'page 3 not in the plan: inherited crop box as it was ' + after[p].CropBox); continue; }
    ok(after[p].CropBox.every((v, k) => near(v, exp(r)[k])), `page ${p} rot ${r} CropBox ${after[p].CropBox} want ${exp(r)}`);
  }
  ok(JSON.stringify(after['5'].TrimBox) === JSON.stringify(after['5'].CropBox), 'TrimBox cut to the crop box: ' + after['5'].TrimBox);
  ok(JSON.stringify(after['5'].ArtBox) === JSON.stringify([500, 700, 565, 815]), 'ArtBox: its part inside the crop box: ' + after['5'].ArtBox);
  // the text outside: still in the file; pdftotext reads it by default (media box) and not with -cropbox
  // pdftotext reads it as plain text, also with -cropbox (Poppler 26.11.0); its word boxes with -cropbox leave it out
  const all = sh('pdftotext', ['-f', '1', '-l', '1', out, '-']), plainCrop = sh('pdftotext', ['-cropbox', '-f', '1', '-l', '1', out, '-']), words = sh('pdftotext', ['-cropbox', '-bbox', '-f', '1', '-l', '1', out, '-']);
  ok(/MARGINWORD1/.test(all) && /MARGINWORD1/.test(plainCrop), 'page 1 margin word: still read from the file');
  ok(!/MARGINWORD1/.test(words) && /Body/.test(words), 'page 1 margin word: outside the crop box (pdftotext -cropbox -bbox)');
  const grew = fs.statSync(out).size - fs.statSync(src).size;
  ok(Math.abs(grew) < 600, 'file size change ' + grew + ' bytes');
  // refused: a margin that leaves too little on a smaller page; nothing changed on it
  const d2 = await PDFDocument.create(); d2.addPage([595, 842]); d2.addPage([200, 200]);
  const r2 = C.cropPages(L, d2, [0, 1].map((index) => ({ index, m: { t: 0, r: 0, b: 0, l: 199 } })));
  ok(JSON.stringify(r2.changed) === '[0]' && r2.refused.length === 1 && r2.refused[0].index === 1 && near(r2.refused[0].w, 200), 'small page refused: ' + JSON.stringify(r2));
  ok(!d2.getPages()[1].node.get(PDFName.of('CropBox')), 'refused page has no crop box written');
  ok(JSON.stringify(C.cropPages(L, d2, [{ index: 0, m: C.ZERO }])) === JSON.stringify({ changed: [], refused: [] }), 'zero margins: nothing to change');
}
// ---------- 4. the white-margin finder ----------
{
  const W = 20, H = 10, px = new Uint8Array(W * H * 4).fill(255);
  ok(C.inkBox(px, W, H) === null, 'all white: no box');
  const set = (x, y, v) => { px.set([v, 255, 255], (y * W + x) * 4); };
  set(5, 2, 240); ok(C.inkBox(px, W, H) === null, '240 counts as white');
  set(5, 2, 239); set(12, 7, 0);
  ok(JSON.stringify(C.inkBox(px, W, H)) === JSON.stringify({ x0: 5, y0: 2, x1: 13, y1: 8 }), 'ink box ' + JSON.stringify(C.inkBox(px, W, H)));
  // 20 x 10 pixels for a 40 x 20 pt page: 2 pt a pixel
  ok(JSON.stringify(C.marginsOf({ x0: 5, y0: 2, x1: 13, y1: 8 }, W, H, 40, 20, 1)) === JSON.stringify({ l: 9, t: 3, r: 13, b: 3 }), 'margins with 1 pt pad');
  ok(JSON.stringify(C.marginsOf({ x0: 0, y0: 0, x1: 20, y1: 10 }, W, H, 40, 20)) === JSON.stringify({ l: 0, t: 0, r: 0, b: 0 }), 'never below 0');
  ok(JSON.stringify(C.union([{ t: 5, r: 9, b: 1, l: 4 }, { t: 7, r: 2, b: 3, l: 4 }])) === JSON.stringify({ t: 5, r: 2, b: 1, l: 4 }), 'union: the smallest of each side');
  ok(JSON.stringify(C.union([])) === JSON.stringify(C.ZERO), 'union of none');
}
// ---------- 5. find and crop, end to end with Poppler's pictures, on turned pages ----------
{
  const d = await PDFDocument.create();
  const cases = [[0, [70, 120, 300, 500]], [90, [50, 60, 400, 300]], [180, [100, 200, 450, 700]], [270, [200, 90, 520, 260]]];
  for (const [r, [x0, y0, x1, y1]] of cases) {
    const p = d.addPage([595, 842]);
    p.drawRectangle({ x: x0, y: y0, width: x1 - x0, height: y1 - y0, color: rgb(0, 0, 0) });
    if (r) p.node.set(PDFName.of('Rotate'), PDFNumber.of(r));
  }
  const src = await save(d, 'ink.pdf');
  const doc = await PDFDocument.load(fs.readFileSync(src));
  const plan = [];
  for (let i = 0; i < cases.length; i++) {
    const pic = draw(src, i + 1), info = C.pageInfo(L, doc.getPages()[i]);
    plan.push({ index: i, m: C.marginsOf(C.inkBox(pic.rgba, pic.w, pic.h), pic.w, pic.h, info.w, info.h, 0) });
  }
  const done = C.cropPages(L, doc, plan);
  ok(done.changed.length === cases.length, 'find + crop: every page changed ' + JSON.stringify({ plan, done }));
  const out = await save(doc, 'ink-out.pdf');
  for (let i = 0; i < cases.length; i++) {
    const pic = draw(out, i + 1), b = C.inkBox(pic.rgba, pic.w, pic.h);
    const [x0, y0, x1, y1] = cases[i][1], shown = cases[i][0] % 180 ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
    ok(b && b.x0 === 0 && b.y0 === 0 && b.x1 === pic.w && b.y1 === pic.h, `rot ${cases[i][0]}: ink touches every edge after cropping (${JSON.stringify(b)} in ${pic.w} x ${pic.h})`);
    ok(Math.abs(pic.w - shown[0]) <= 1 && Math.abs(pic.h - shown[1]) <= 1, `rot ${cases[i][0]}: cropped page ${pic.w} x ${pic.h}, ink ${shown}`);
  }
}

fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) { console.log(fails.join('\n')); console.log(`crop-pdf (node): ${fails.length} of ${n} checks failed`); process.exit(1); }
console.log(`crop-pdf (node): ${n} checks passed (side table for /Rotate 0-270, CropBox by pdfinfo -box, TrimBox/ArtBox inside, inherited crop box, refusals, white threshold, find + crop + Poppler redraw on 4 turned pages, outside text still read by pdftotext)`);
