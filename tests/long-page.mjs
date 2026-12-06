// Node-only checks of src/long-page.js (the Split Long PDF Page engine), with generated files, Poppler as an outside
// reader and pdftoppm standing in for PDF.js to find the gaps (the page script draws with PDF.js):
// the content-stream reader (strings, inline images, comments); planCuts (blank strip, picture, forced; never in a
// text line while there is another place); whole files: every line of text comes out of pdftotext exactly once and
// in order, no cut goes through a line (Poppler's own line boxes), the file holds each text-showing operator once,
// pages that are not long stay byte for byte, a turned page is left alone, links, notes, bookmarks and named
// destinations go to the piece their place falls in, text in a form XObject and in ActualText is split too, a stream
// with unmatched Q stays clipped, custom height and "do not enlarge" give the page sizes asked for.
// Run: node tests/long-page.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere). Needs Poppler.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const LP = await import(pathToFileURL(path.join(HERE, '../src/long-page.js')).href);
const PS = await import(pathToFileURL(path.join(HERE, '../src/page-size.js')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFString, PDFArray, PDFDict, PDFRef } = L;
let n = 0; const fails = [];
const ok = (cond, what) => { n++; if (!cond) fails.push(what); };
const N = (s) => PDFName.of(s);

// ---------- test files (exported for tests/e2e.cjs) ----------
// a long page of numbered Helvetica lines with a link to a lower spot, a note, a bookmark and a named destination;
// before it an A4 page and after it a US Letter page (both short: left as they are)
export async function makeLong(Lib = L, { height = 3000, width = 595.28, lines = true, unbalanced = false } = {}) {
  const d = await Lib.PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(Lib.StandardFonts.Helvetica);
  const a = d.addPage([595.28, 841.89]); a.drawText('Short page A4', { x: 50, y: 780, size: 12, font: f });
  const p = d.addPage([width, height]);
  let k = 0;
  if (lines) for (let y = height - 40; y > 30; y -= 15) p.drawText(`Line ${++k} of the long page`, { x: 50, y, size: 11, font: f });
  const ctx = d.context;
  if (unbalanced) { // two stray Q first (they would undo the clip if it were not protected)
    const c = p.node.get(N('Contents'));
    p.node.set(N('Contents'), ctx.obj([ctx.register(ctx.flateStream('Q Q\n')), ...(c instanceof Lib.PDFArray ? c.asArray() : [c])]));
  }
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [500, 1000, 520, 1020], Contents: Lib.PDFString.of('note at 1000') }));
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, height - 30, 200, height - 15], Border: [0, 0, 0], Dest: [p.ref, 'XYZ', 0, 400, 0] }));
  p.node.set(N('Annots'), ctx.obj([note, link]));
  const item = ctx.register(ctx.obj({ Title: Lib.PDFString.of('Lower'), Dest: [p.ref, 'FitH', 1500] }));
  const outlines = ctx.register(ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  ctx.lookup(item).set(N('Parent'), outlines);
  d.catalog.set(N('Outlines'), outlines);
  d.catalog.set(N('Dests'), ctx.obj({ deep: ctx.obj([p.ref, 'XYZ', 0, 200, 0]) }));
  const l = d.addPage([612, 792]); l.drawText('Short page Letter', { x: 50, y: 730, size: 12, font: f });
  return d.save();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-lp-'));
// the gaps as the page script finds them, drawn here by pdftoppm (1.5 px per point)
function rasterFrom(file) {
  return (i, setup) => {
    const dpi = Math.min(108, 216000 / setup.vw) * setup.g.uu; // 1.5 px per point, at most 3,000 px wide (as the page script); Poppler draws user units as points
    const ppm = execFileSync('pdftoppm', ['-f', String(i + 1), '-l', String(i + 1), '-r', String(dpi), '-cropbox', file], { maxBuffer: 1 << 30 });
    let off = 0; const tok = [];
    while (tok.length < 4) { while (ppm[off] === 0x20 || ppm[off] === 0x0a) off++; const s = off; while (ppm[off] !== 0x20 && ppm[off] !== 0x0a) off++; tok.push(ppm.toString('latin1', s, off)); }
    off++;
    const w = +tok[1], h = +tok[2], rgb = ppm.subarray(off), rgba = new Uint8Array(w * h * 4);
    for (let p = 0; p < w * h; p++) { rgba[p * 4] = rgb[p * 3]; rgba[p * 4 + 1] = rgb[p * 3 + 1]; rgba[p * 4 + 2] = rgb[p * 3 + 2]; rgba[p * 4 + 3] = 255; }
    return { diffs: LP.rowDiffs(rgba, w, h), ranges: LP.rowRanges(rgba, w, h), rows: h, rpu: h / setup.height };
  };
}
async function split(bytes, opts, name) {
  const inFile = path.join(TMP, name + '-in.pdf'); fs.writeFileSync(inFile, bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const planned = await LP.plan(L, doc, opts, rasterFrom(inFile));
  const done = LP.apply(L, doc, planned);
  const out = Buffer.from(await doc.save({ updateFieldAppearances: false, addDefaultPage: false }));
  const outFile = path.join(TMP, name + '-out.pdf'); fs.writeFileSync(outFile, out);
  return { planned, done, out, outFile, inFile, doc: await PDFDocument.load(out, { updateMetadata: false }) };
}
const pdftext = (f, page) => execFileSync('pdftotext', [...(page ? ['-f', String(page), '-l', String(page)] : []), '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
const lineBoxes = (f, page) => [...execFileSync('pdftotext', ['-f', String(page), '-l', String(page), '-bbox-layout', f, '-'], { encoding: 'utf8' }).matchAll(/<line xMin="[\d.]+" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
const joined = (doc, page) => Buffer.from(LP.pageBytes(L, doc.context, page.node)).toString('latin1');
const showCount = (s) => (s.replace(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>/g, ' ').match(/(^|[\s\]>)])(Tj|TJ|'|")(?=\s|$)/g) || []).length;
const pageOfRef = (doc, ref) => doc.getPages().findIndex((p) => p.ref.toString() === ref.toString());

// ---------- the content-stream reader ----------
{
  const b = new TextEncoder().encode('q (a Q\\) Q) Tj % Q comment\n<51> Tj BI /W 1 /H 1 /BPC 8 /CS /G ID \x00Q EI\n Q /Na#6de Do << /A (Q) >> BDC EMC [(x) 3 (Q)] TJ 1 2 Td');
  const ops = LP.tokenize(b).map((o) => o.op);
  ok(JSON.stringify(ops) === JSON.stringify(['q', 'Tj', 'Tj', 'BI', 'Q', 'Do', 'BDC', 'EMC', 'TJ', 'Td']), 'tokenize: ' + JSON.stringify(ops));
  const doOp = LP.tokenize(b).find((o) => o.op === 'Do');
  ok(doOp.args[0].v.name === 'Name', 'tokenize: #-escape in a name');
}

// ---------- planCuts ----------
{
  const rows = 100, diffs = new Uint8Array(rows - 1).fill(0);
  for (let r = 20; r < 29; r++) diffs[r] = 200; // something drawn on rows 20..29
  let c = LP.planCuts({ height: 100, piece: 25, diffs, rows, rpu: 1 });
  ok(c.length >= 4 && c[0].kind === 'blank' && c[0].at <= 19 && c[0].at >= 13 && c.every((x, i) => x.at - (i ? c[i - 1].at : 0) <= 25), 'planCuts: first cut above the drawing ' + JSON.stringify(c));
  c = LP.planCuts({ height: 100, piece: 25, diffs: new Uint8Array(99).fill(0), rows, rpu: 1, texts: [{ lo: 22, hi: 30 }] });
  ok(c[0].at <= 21.5 && c[0].kind === 'blank', 'planCuts: a text line from the content stream is avoided ' + JSON.stringify(c[0]));
  c = LP.planCuts({ height: 100, piece: 25, diffs: new Uint8Array(99).fill(100), rows, rpu: 1, texts: [{ lo: 20, hi: 26 }] });
  ok(c[0].kind === 'picture' && c[0].at < 19.5, 'planCuts: no blank strip, cut through the picture but above the text ' + JSON.stringify(c[0]));
  c = LP.planCuts({ height: 100, piece: 25, diffs: new Uint8Array(99).fill(100), rows, rpu: 1, texts: [{ lo: 0, hi: 100 }] });
  ok(c.length === 3 && c.every((x) => x.kind === 'forced') && c[0].at === 25, 'planCuts: forced at the piece height ' + JSON.stringify(c));
  ok(LP.planCuts({ height: 25, piece: 25, diffs: new Uint8Array(24), rows: 25, rpu: 1 }).length === 0, 'planCuts: a page as tall as the piece is not cut');
}

{ // text boxes that overlap (lines set close) do not hide a blank strip that the pixels show; the cut goes up its
  // strip (here rows 40..49 blank, cut near 45 rather than at 49, next to the next line)
  const rows = 100, diffs = new Uint8Array(rows - 1).fill(100);
  for (let r = 40; r < 50; r++) diffs[r] = 0;
  const texts = Array.from({ length: 20 }, (_, i) => ({ lo: i * 5, hi: i * 5 + 6 })); // every row inside a text box
  // the rows are of one even colour there (an empty gap): used although the boxes cover it
  const ranges = Uint8Array.from({ length: rows }, (_, r) => (r >= 41 && r <= 49 ? 0 : 200));
  const c = LP.planCuts({ height: 100, piece: 52, diffs, rows, rpu: 1, texts, ranges });
  ok(c[0].kind === 'blank' && c[0].at >= 43 && c[0].at <= 47, 'planCuts: a pixel gap inside estimated text boxes is used, in its middle ' + JSON.stringify(c[0]));
  // the same rows alike but not of one colour (the inside of a tall letter's stems) inside a text box: not a gap
  const stems = LP.planCuts({ height: 100, piece: 52, diffs, rows, rpu: 1, texts, ranges: new Uint8Array(rows).fill(200) });
  ok(stems[0].kind !== 'blank', 'planCuts: rows alike inside a text line (letter stems) are not a gap ' + JSON.stringify(stems[0]));
  const f = LP.planCuts({ height: 100, piece: 25, diffs: Uint8Array.from({ length: 99 }, (_, i) => (i === 20 ? 30 : 200)), rows, rpu: 1, texts: [{ lo: 0, hi: 100 }] });
  ok(f[0].kind === 'forced' && f[0].at === 21, 'planCuts: no gap: the row with the least change ' + JSON.stringify(f[0]));
}

// ---------- a whole file ----------
{
  const bytes = await makeLong(L, { unbalanced: true });
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const { planned, done, outFile, doc } = await split(bytes, { paper: 'a4', noEnlarge: true }, 'long');
  const cuts = planned[1].cuts;
  ok(planned[0].setup.long === false && planned[2].setup.long === false && cuts && cuts.length === 3, 'plan: only the long page, 3 cuts: ' + JSON.stringify(cuts));
  ok(done.length === 1 && done[0].pieces === 4 && doc.getPageCount() === 6, 'pieces: 4, file 6 pages, got ' + doc.getPageCount());
  ok(cuts.every((c) => c.kind === 'blank'), 'cuts in blank strips: ' + cuts.map((c) => c.kind));
  const boxes = lineBoxes(path.join(TMP, 'long-in.pdf'), 2);
  const through = cuts.reduce((t, c) => t + boxes.filter(([a, b]) => a + 0.01 < c.at && c.at < b - 0.01).length, 0);
  ok(boxes.length > 150 && through === 0, `no cut through a Poppler line box: ${through} of ${boxes.length}`);
  // every line once, in order, and each piece holds a run of consecutive lines
  const all = [...pdftext(outFile).matchAll(/Line (\d+) of the long page/g)].map((m) => +m[1]);
  const want = [...pdftext(path.join(TMP, 'long-in.pdf')).matchAll(/Line (\d+) of the long page/g)].map((m) => +m[1]);
  ok(want.length > 150 && JSON.stringify(all) === JSON.stringify(want), `every line once and in order (${all.length} of ${want.length})`);
  for (let pg = 2; pg <= 5; pg++) { const ls = [...pdftext(outFile, pg).matchAll(/Line (\d+) /g)].map((m) => +m[1]); ok(ls.length > 10 && ls.every((x, i) => !i || x === ls[i - 1] + 1), `piece ${pg - 1}: consecutive lines ${ls[0]}..${ls[ls.length - 1]}`); }
  ok(/Short page A4/.test(pdftext(outFile, 1)) && /Short page Letter/.test(pdftext(outFile, 6)), 'short pages first and last');
  // each text-showing operator once in the file (not once per piece)
  const inShows = showCount(joined(src, src.getPage(1))), outShows = doc.getPages().slice(1, 5).reduce((t, p) => t + showCount(joined(doc, p)), 0);
  ok(inShows === outShows && inShows > 150, `text-showing operators in the file: ${inShows} -> ${outShows}`);
  // the short pages' content unchanged
  ok(joined(src, src.getPage(0)) === joined(doc, doc.getPage(0)) && joined(src, src.getPage(2)) === joined(doc, doc.getPage(5)), 'short pages: same content');
  // sizes: A4 pieces, short pages as they were
  const sizes = doc.getPages().map((p) => PS.visible(PS.geometry(L, p)).map((x) => Math.round(x * 100) / 100).join('x'));
  ok(JSON.stringify(sizes) === JSON.stringify(['595.28x841.89', '595.28x841.89', '595.28x841.89', '595.28x841.89', '595.28x841.89', '612x792']), 'sizes ' + sizes);
  // the stray Q at the start: every piece still starts with its clip, and Q never outnumbers q
  for (let i = 1; i <= 4; i++) { const qb = PS.qBalance(LP.pageBytes(L, doc.context, doc.getPage(i).node)); ok(qb.excess === 0 && qb.open === 0, `piece ${i}: q/Q balanced ${JSON.stringify(qb)}`); }
  // links and the rest: the note (y 1000 of 3000) on the piece holding y 1000, inside its page
  const top = 3000, bounds = [0, ...cuts.map((c) => c.at), 3000];
  const pieceOf = (y) => bounds.findIndex((b, j) => j < 4 && top - y >= b && top - y < bounds[j + 1]);
  const noteAt = doc.getPages().findIndex((p) => { const a = p.node.lookup(N('Annots')); return a instanceof PDFArray && a.asArray().some((r, i) => a.lookup(i).lookup(N('Subtype')) === N('Text')); });
  ok(noteAt === 1 + pieceOf(1010), `note on piece ${noteAt - 1}, expected ${pieceOf(1010)}`);
  const note = doc.getPage(noteAt).node.lookup(N('Annots')).asArray().map((r) => doc.context.lookup(r)).find((a) => a.lookup(N('Subtype')) === N('Text'));
  const nr = note.lookup(N('Rect')).asArray().map((x) => x.asNumber());
  ok(nr[1] >= 0 && nr[3] <= 841.89 && Math.abs(nr[3] - nr[1] - 20) < 1e-6, 'note inside its page: ' + nr);
  const link = doc.getPage(1).node.lookup(N('Annots')).asArray().map((r) => doc.context.lookup(r)).find((a) => a.lookup(N('Subtype')) === N('Link'));
  const dst = link.lookup(N('Dest'));
  ok(pageOfRef(doc, dst.get(0)) === 1 + pieceOf(400), `link to y 400 goes to piece ${pageOfRef(doc, dst.get(0)) - 1}, expected ${pieceOf(400)}`);
  const ly = dst.lookup(3).asNumber(); ok(ly > 0 && ly <= 841.89, 'link top inside the page: ' + ly);
  const item = doc.catalog.lookup(N('Outlines')).lookup(N('First'));
  ok(pageOfRef(doc, item.lookup(N('Dest')).get(0)) === 1 + pieceOf(1500), 'bookmark to y 1500 on its piece');
  ok(pageOfRef(doc, doc.catalog.lookup(N('Dests')).lookup(N('deep')).get(0)) === 1 + pieceOf(200), 'named destination to y 200 on its piece');
  // Poppler draws every page
  execFileSync('pdftoppm', ['-r', '10', outFile, path.join(TMP, 'r')]);
  ok(fs.readdirSync(TMP).filter((x) => x.startsWith('r-')).length === 6, 'pdftoppm drew 6 pages');
}

// ---------- text in a form XObject, ActualText, and a page drawn by one form whose text spans every piece ----------
{
  const d = await PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([595.28, 2600]);
  const fn = p.node.newFontDictionary('F1', f.ref).asString().slice(1);
  let body = '';
  for (let y = 2560, i = 1; y > 30; y -= 16, i++) body += i % 10 === 0 ? `/Span <</ActualText (Marked ${i})>> BDC BT /${fn} 11 Tf 50 ${y} Td (Marked ${i}) Tj ET EMC\n` : `BT /${fn} 11 Tf 50 ${y} Td (Form line ${i}) Tj ET\n`;
  const ctx = d.context, res = p.node.Resources();
  const fref = ctx.register(ctx.flateStream(body, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595.28, 2600], Resources: res }));
  res.set(N('XObject'), ctx.obj({ Fx1: fref }));
  p.node.set(N('Contents'), ctx.register(ctx.flateStream('q /Fx1 Do Q\n')));
  const { outFile, doc } = await split(Buffer.from(await d.save()), { paper: 'a4' }, 'form');
  const t = pdftext(outFile);
  const lines = [...t.matchAll(/(Form line|Marked) (\d+)/g)].map((m) => +m[2]);
  ok(lines.length === 159 && lines.every((x, i) => x === i + 1), `form: every line once, in order (${lines.length} of 159)`);
  ok(doc.getPageCount() === 4, 'form: 4 pieces, got ' + doc.getPageCount());
}

// ---------- options ----------
{
  const bytes = await makeLong(L, { height: 2000 });
  const c = await split(bytes, { paper: 'custom', customHeight: LP.mmToPt(100) }, 'custom');
  // every page taller than 100 mm is cut, the short A4 and Letter pages too; each piece keeps its page's width
  const hs = c.doc.getPages().map((p) => PS.visible(PS.geometry(L, p)));
  ok(c.done.length === 3 && hs.every(([w, h]) => (w === 595.28 || w === 612) && Math.abs(h - LP.mmToPt(100)) < 1e-9), 'custom 100 mm: ' + hs.length + ' pieces ' + JSON.stringify(hs));
  // a receipt-narrow page: not enlarged and centred, or enlarged to the paper width
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Courier);
  const r = d.addPage([226, 1600]); for (let y = 1580, i = 1; y > 10; y -= 13, i++) r.drawText(`ITEM ${i}`, { x: 10, y, size: 10, font: f });
  const rb = Buffer.from(await d.save());
  const keep = await split(rb, { paper: 'a4', noEnlarge: true }, 'narrow');
  const big = await split(rb, { paper: 'a4', noEnlarge: false }, 'wide');
  ok(keep.done[0].pieces === 2 && big.done[0].pieces === 6, `narrow page: ${keep.done[0].pieces} pieces kept size, ${big.done[0].pieces} enlarged`);
  const items = (o) => [...pdftext(o.outFile).matchAll(/ITEM (\d+)/g)].map((m) => +m[1]);
  ok([keep, big].every((o) => items(o).length === 121 && items(o).every((x, i) => x === i + 1)), 'narrow page: every item once, in order');
  // US Letter: the A4 page (1.06 times as tall as Letter) stays whole, only the long page is cut
  const lt = await split(bytes, { paper: 'letter', noEnlarge: true }, 'letter');
  ok(lt.done.length === 1 && lt.done[0].index === 1 && lt.planned[0].setup.long === false, 'US Letter: the A4 page is not cut');
  // a turned long page is not split
  const t = await PDFDocument.load(bytes); t.getPage(1).node.set(N('Rotate'), PDFNumber.of(90));
  const tr = await split(Buffer.from(await t.save()), { paper: 'a4' }, 'turned');
  ok(tr.done.length === 0 && tr.planned[1].setup.reason === 'rotated' && tr.doc.getPageCount() === 3, 'turned page left as it is');
}

// ---------- a tall heading of straight stems across the piece height: not cut through ----------
{
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const fb = await d.embedFont(StandardFonts.HelveticaBold);
  const p = d.addPage([595.28, 2400]);
  for (let y = 2360; y > 30; y -= 15) {
    const top = 2400 - y;
    if (top > 770 && top < 880) continue; // room for the heading
    p.drawText('Body line of text here', { x: 40, y, size: 11, font: f });
  }
  p.drawText('HIH IHI', { x: 40, y: 2400 - 860, size: 80, font: fb }); // letters from about 802 to 860 pt from the top
  const r = await split(Buffer.from(await d.save()), { paper: 'a4' }, 'heading');
  const c0 = r.planned[0].cuts[0];
  ok(c0.at < 800 || c0.at > 862, 'heading: the first cut is not inside the 80 pt letters ' + JSON.stringify(c0));
}

// ---------- a page-level gradient pattern stays with its content (8.7.2: patterns live in the page's default space) ----------
{
  const d = await PDFDocument.create(); const ctx = d.context;
  const p = d.addPage([595.28, 2400]);
  const sh = ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceGray', Coords: [0, 0, 0, 2400], Function: ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 }), Extend: [true, true] });
  const pat = ctx.register(ctx.obj({ Type: 'Pattern', PatternType: 2, Shading: sh, Matrix: [1, 0, 0, 1, 0, 0] }));
  p.node.Resources().set(N('Pattern'), ctx.obj({ G1: pat }));
  // three bands of gradient with blank strips between them, so the cuts fall in the strips
  p.node.set(N('Contents'), ctx.register(ctx.flateStream('/Pattern cs /G1 scn 40 1640 500 700 re f 40 860 500 700 re f 40 80 500 700 re f\n')));
  const bytes = Buffer.from(await d.save());
  const r = await split(bytes, { paper: 'a4' }, 'pattern');
  const ink = (f) => { execFileSync('pdftoppm', ['-r', '36', '-gray', f, path.join(TMP, 'ink')]); let t = 0; for (const x of fs.readdirSync(TMP).filter((x) => x.startsWith('ink') && x.endsWith('.pgm'))) { const b = fs.readFileSync(path.join(TMP, x)); fs.rmSync(path.join(TMP, x)); const h = b.toString('latin1', 0, 40).split(/\s+/); const n = +h[1] * +h[2]; const px = b.subarray(b.length - n); for (let i = 0; i < n; i++) t += 255 - px[i]; } return t; };
  const ratio = ink(r.outFile) / ink(r.inFile);
  ok(r.done[0].pieces === 3 && Math.abs(ratio - 1) < 0.01, `pattern: gradient ink after / before ${ratio.toFixed(4)} (${r.done[0].pieces} pieces)`);
}

// ---------- no gap between lines: cuts at the piece height, and the lines they go through keep their text ----------
{
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([595.28, 2000]);
  // descenders of one line reach the capitals of the next (11 pt every 8 pt): no empty pixel row anywhere
  for (let y = 1960, i = 1; y > 30; y -= 8, i++) p.drawText(`Dense ${i} end Jgpqy Tlkhb`.repeat(3), { x: 10, y, size: 11, font: f });
  const bytes = Buffer.from(await d.save());
  const r = await split(bytes, { paper: 'a4' }, 'dense');
  ok(r.planned[0].cuts.length === 2 && r.planned[0].cuts.every((c) => c.kind === 'forced'), 'dense: forced cuts ' + JSON.stringify(r.planned[0].cuts));
  const got = [...pdftext(r.outFile).matchAll(/Dense (\d+) end/g)].map((m) => +m[1]).filter((x, k, a) => a.indexOf(x) === k);
  const want = [...pdftext(r.inFile).matchAll(/Dense (\d+) end/g)].map((m) => +m[1]).filter((x, k, a) => a.indexOf(x) === k);
  const count = (f) => [...pdftext(f).matchAll(/Dense \d+ end/g)].length;
  ok(count(r.outFile) === count(r.inFile), `dense: pdftotext reads each copy once (${count(r.outFile)} of ${count(r.inFile)})`);
  ok(want.length > 200 && JSON.stringify(got) === JSON.stringify(want), `dense: every line once in pdftotext (${got.length} of ${want.length})`);
}

// ---------- a damaged content stream: an error, not a hang ----------
{
  const bytes = await makeLong(L, { height: 2000 });
  const d = await PDFDocument.load(bytes);
  const pg = d.getPage(1);
  pg.node.set(N('Contents'), d.context.register(d.context.stream(new Uint8Array([1, 2, 3, 4]), { Filter: 'FlateDecode' })));
  const f = path.join(TMP, 'bad.pdf'); fs.writeFileSync(f, await d.save());
  let threw = false;
  try { await split(fs.readFileSync(f), { paper: 'a4' }, 'bad'); } catch { threw = true; }
  ok(threw, 'damaged content stream: throws');
}

if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true }); else console.log(TMP);
if (fails.length) { console.log(`long-page: ${fails.length} of ${n} failing\n- ` + fails.join('\n- ')); process.exit(1); }
console.log(`long-page: ${n} checks passed`);
}
