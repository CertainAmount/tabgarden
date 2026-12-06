// Node-only check of src/page-size.js (the Page size option of Organize PDF Pages), run the way the tool runs it:
// copyPagesClean -> user turns -> resizeSaved -> dropUnreachable -> save -> readBack. Synthetic PDFs made here with
// pdf-lib: mixed sizes, /Rotate 90 / 180 / 450 / -90, a crop box, a media box away from (0, 0), UserUnit 2, a link
// with an /XYZ destination, a highlight with QuadPoints, a form field and bookmarks.
// What is checked against values worked out here from the page sizes (not from page-size.js): every changed page has
// the paper size (orientation rule), unchanged pages keep box, rotation and content; text per page from pdftotext
// -raw is the same; one page object per page; annotation rectangles and the destination moved with the page; the
// matrix is written without rounding; the page list and margin fields; bookmarks and fields counted.
// Run: node tests/page-size.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere)
// tests/e2e.cjs imports makeMixed to run the same file through the tool in a browser.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MM = 72 / 25.4;
// source pages: [MediaBox, /Rotate, extra]; vis = visible size in pt (worked out by hand from the boxes)
export const PAGES = [
  { mb: [0, 0, 148 * MM, 210 * MM], vis: [148 * MM, 210 * MM] }, // A5
  { mb: [0, 0, 792, 612], vis: [792, 612] }, // Letter landscape, no rotation
  { mb: [0, 0, 210 * MM, 297 * MM], rot: 90, vis: [297 * MM, 210 * MM] }, // A4 turned: shown landscape
  { mb: [100, 50, 712, 842], crop: [150, 100, 600, 800], vis: [450, 700] }, // origin away from 0, crop box
  { mb: [0, 0, 300, 400], uu: 2, vis: [600, 800] }, // UserUnit 2
  { mb: [0, 0, 200, 300], rot: 450, vis: [300, 200] }, // 450 = 90
  { mb: [0, 0, 612, 792], rot: -90, vis: [792, 612] }, // -90 = 270
  { mb: [0, 0, 612, 792], rot: 180, vis: [612, 792] }, // with the form field
];
export async function makeMixed(PL) {
  const { PDFDocument, StandardFonts, PDFName, PDFNumber } = PL;
  const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica), ctx = d.context, N = (n) => PDFName.of(n);
  const pages = PAGES.map((p, i) => {
    const pg = d.addPage([p.mb[2] - p.mb[0], p.mb[3] - p.mb[1]]);
    pg.setMediaBox(p.mb[0], p.mb[1], p.mb[2] - p.mb[0], p.mb[3] - p.mb[1]);
    if (p.crop) pg.setCropBox(p.crop[0], p.crop[1], p.crop[2] - p.crop[0], p.crop[3] - p.crop[1]);
    if (p.rot) pg.node.set(N('Rotate'), PDFNumber.of(p.rot));
    if (p.uu) pg.node.set(N('UserUnit'), PDFNumber.of(p.uu));
    const x = (p.crop || p.mb)[0] + 30, y = (p.crop || p.mb)[1] + 60;
    pg.drawText(`Sizes page ${i + 1} inside`, { x, y, size: 12, font });
    pg.drawRectangle({ x, y: y + 30, width: 80, height: 40, borderWidth: 1 });
    if (p.crop) pg.drawText(`Cut away ${i + 1}`, { x: p.mb[0] + 2, y: p.mb[1] + 2, size: 8, font }); // outside the crop box
    return pg;
  });
  const annot = (pg, o) => { const r = ctx.register(ctx.obj({ Type: 'Annot', ...o })); pg.node.addAnnot(r); return r; };
  annot(pages[0], { Subtype: 'Link', Rect: [40, 100, 140, 120], Border: [0, 0, 0], Dest: [pages[2].ref, N('XYZ'), 50, 500, 0] });
  annot(pages[0], { Subtype: 'Link', Rect: [40, 140, 140, 160], Border: [0, 0, 0], A: { S: 'URI', URI: PL.PDFString.of('https://example.com/') } });
  annot(pages[1], { Subtype: 'Highlight', Rect: [100, 100, 300, 120], QuadPoints: [100, 120, 300, 120, 100, 100, 300, 100], C: [1, 1, 0], Contents: PL.PDFString.of('note') });
  const field = ctx.nextRef();
  const w = annot(pages[7], { Subtype: 'Widget', Rect: [100, 600, 300, 630], Parent: field, P: pages[7].ref });
  ctx.assign(field, ctx.obj({ FT: 'Tx', DA: PL.PDFString.of('/Helv 10 Tf 0 g'), T: PL.PDFString.of('name'), V: PL.PDFString.of('Sample'), Kids: [w] }));
  d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [field] }));
  const outl = ctx.nextRef(), o1 = ctx.nextRef(), o2 = ctx.nextRef();
  ctx.assign(o1, ctx.obj({ Title: PL.PDFString.of('One'), Parent: outl, Next: o2, Dest: [pages[0].ref, N('Fit')] }));
  ctx.assign(o2, ctx.obj({ Title: PL.PDFString.of('Three'), Parent: outl, Prev: o1, Dest: [pages[2].ref, N('Fit')] }));
  ctx.assign(outl, ctx.obj({ Type: 'Outlines', First: o1, Last: o2, Count: 2 }));
  d.catalog.set(N('Outlines'), outl);
  return d.save();
}

// 2026-11-30, content and annotations outside the visible box: 3 pages 600 x 800 with crop box [100 100 500 700]
// (one with /Rotate 90, one with Q Q at the start of its content). Just outside each edge red text and a red square;
// annotations (named by /NM): a red FreeText note wholly outside with its pop-up, a link wholly outside, a link that
// partly meets the box, a link inside, /Text notes given as a point inside, on the edge and outside, and an unseen
// signature widget [0 0 0 0]. OUTSIDE_KEPT: what stays on each page in order; OUTSIDE_GONE: taken off per page,
// pop-ups not counted. tests/e2e.cjs runs the same file through the tool.
export const OUTSIDE_KEPT = ['Link:partly', 'Link:inside', 'Text:point-in', 'Text:point-edge', 'Widget:unseen'];
export const OUTSIDE_GONE = 3; // note-out, link-out, point-out (and note-out's pop-up)
export async function makeOutside(PL) {
  const { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFArray, PDFString, rgb } = PL;
  const d = await PDFDocument.create(), ctx = d.context, font = await d.embedFont(StandardFonts.Helvetica), red = rgb(1, 0, 0), N = (n) => PDFName.of(n);
  for (const [rot, qq] of [[0, false], [90, false], [0, true]]) {
    const pg = d.addPage([600, 800]); pg.setCropBox(100, 100, 400, 600);
    if (rot) pg.node.set(N('Rotate'), PDFNumber.of(rot));
    pg.drawText('Inside words', { x: 130, y: 400, size: 14, font });
    pg.drawText('OUTLEFT', { x: 40, y: 400, size: 10, font, color: red }); pg.drawText('OUTRIGHT', { x: 504, y: 400, size: 10, font, color: red });
    pg.drawText('OUTTOP', { x: 300, y: 704, size: 10, font, color: red }); pg.drawText('OUTBOTTOM', { x: 300, y: 86, size: 10, font, color: red });
    for (const [x, y] of [[88, 120], [502, 120], [120, 702], [120, 88]]) pg.drawRectangle({ x, y, width: 10, height: 10, color: red });
    if (qq) { const cur = pg.node.get(N('Contents')); pg.node.set(N('Contents'), ctx.obj([ctx.register(ctx.stream('Q Q\n')), ...(cur instanceof PDFArray ? cur.asArray() : [cur])])); }
    const A = (o) => ctx.register(ctx.obj({ Type: 'Annot', ...o, NM: PDFString.of(o.NM) }));
    const ap = ctx.register(ctx.stream('1 0 0 rg 0 0 60 20 re f BT /F1 8 Tf 0 0 0 rg 2 6 Td (NOTEOUT) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 20], Resources: { Font: { F1: font.ref } } }));
    const note = A({ Subtype: 'FreeText', NM: 'note-out', Rect: [505, 300, 565, 320], Contents: PDFString.of('NOTEOUT'), DA: PDFString.of('/Helv 8 Tf 0 g'), AP: { N: ap } });
    const pop = A({ Subtype: 'Popup', NM: 'pop-out', Rect: [505, 330, 590, 400], Parent: note, Open: true });
    ctx.lookup(note).set(N('Popup'), pop);
    const link = (nm, r) => A({ Subtype: 'Link', NM: nm, Rect: r, Border: [0, 0, 0], C: [1, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com/') } });
    const point = (nm, x, y) => A({ Subtype: 'Text', NM: nm, Rect: [x, y, x, y], Contents: PDFString.of(nm) }); // no appearance: viewers draw their own icon
    pg.node.set(N('Annots'), ctx.obj([note, pop, link('link-out', [150, 705, 250, 720]), link('partly', [480, 500, 540, 520]), link('inside', [150, 500, 250, 520]),
      point('point-in', 300, 300), point('point-edge', 500, 600), point('point-out', 560, 600), A({ Subtype: 'Widget', NM: 'unseen', Rect: [0, 0, 0, 0], F: 2 })]));
  }
  return d.save();
}

// the tool's save path (src/tools/organize-pdf.js), without the browser
export async function save(PL, PS, PP, bytes, size, keep) {
  const src = await PL.PDFDocument.load(bytes, { updateMetadata: false });
  keep ||= src.getPages().map((_, orig) => ({ orig, rot: 0 }));
  const out = await PL.PDFDocument.create();
  const copied = await PP.copyPagesClean(PL, src, out, keep.map((p) => p.orig));
  copied.forEach((pg, k) => { if (keep[k].rot) pg.setRotation(PL.degrees((PS.normRotate(pg.getRotation().angle) + keep[k].rot) % 360)); out.addPage(pg); });
  PP.copyInfo(PL, src, out);
  let done = null;
  if (size) done = PS.resizeSaved(PL, out, copied, keep, PS.paperFor(size.spec, PS.savedSizes(PL, src, keep)), size.opts, size.selected || null);
  PP.dropUnreachable(PL, out);
  const saved = await out.save();
  return { saved, done, back: await PS.readBack(PL, saved) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const assert = (await import('node:assert')).default;
  const libPath = process.env.PDF_LIB || path.join(HERE, '..', 'node_modules/pdf-lib/dist/pdf-lib.esm.js');
  const PL = await import(pathToFileURL(libPath).href);
  const PP = await import(pathToFileURL(path.join(HERE, '..', 'src/pdf-pages.js')).href);
  const PS = await import(pathToFileURL(path.join(HERE, '..', 'src/page-size.js')).href);
  const { PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } = PL;
  const N = (n) => PDFName.of(n);
  let checks = 0, fails = 0;
  const ok = (cond, what) => { checks++; if (!cond) { fails++; console.log('FAIL ' + what); } };
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ps-'));
  const text = (bytes, tag) => { const f = path.join(tmp, tag + '.pdf'); fs.writeFileSync(f, bytes); return PAGES.map((_, i) => spawnSync('pdftotext', ['-raw', '-f', String(i + 1), '-l', String(i + 1), f, '-'], { encoding: 'utf8' }).stdout); };
  const src = await makeMixed(PL);
  const srcText = text(src, 'src');
  ok(srcText.every((t, i) => t.replace(/\s+/g, '').includes(`Sizespage${i + 1}inside`)), 'source text readable');
  const PAPER = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55], a5: [419.53, 595.28] }; // PREREG table, pdf-lib PageSizes
  const area = (v) => v[0] * v[1];
  const largest = PAGES.reduce((m, p) => (area(p.vis) > area(m.vis) ? p : m)).vis;
  PAPER.first = [Math.min(...PAGES[0].vis), Math.max(...PAGES[0].vis)]; PAPER.largest = [Math.min(...largest), Math.max(...largest)];
  const want = (vis, paper, orient) => ((orient === 'landscape' || (orient === 'auto' && vis[0] > vis[1])) ? [paper[1], paper[0]] : [paper[0], paper[1]]);
  const pageObjs = (d) => { let n = 0; for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(N('Type')) === N('Page')) n++; return n; };
  const contentOf = (d, pg) => { const c = pg.node.lookup(N('Contents')); const parts = c instanceof PDFArray ? c.asArray().map((r) => d.context.lookup(r)) : [c]; return parts.map((s) => Buffer.from(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents()).toString('latin1')).join('\n'); };
  const runs = [];
  for (const spec of PS.SPECS) for (const mode of ['fit', 'shrink']) for (const orient of ['auto', 'portrait', 'landscape']) for (const margin of [0, 36]) runs.push({ spec, opts: { mode, orient, margin } });
  for (const r of runs) {
    const tag = `${r.spec}-${r.opts.mode}-${r.opts.orient}-${r.opts.margin}`;
    const { saved, done, back } = await save(PL, PS, PP, src, r);
    const d = await PL.PDFDocument.load(saved);
    ok(d.getPageCount() === PAGES.length && pageObjs(d) === PAGES.length, tag + ': one page object per page');
    ok(done.changed === PAGES.length, tag + ': every page changed');
    PAGES.forEach((p, i) => {
      const [W, H] = want(p.vis, PAPER[r.spec], r.opts.orient);
      ok(near(back[i][0], W) && near(back[i][1], H), `${tag} p${i + 1}: ${back[i]} want ${W},${H}`);
      ok(near(done.expect[i][0], W) && near(done.expect[i][1], H), `${tag} p${i + 1}: expected size reported`);
      const pg = d.getPage(i);
      ok(!pg.node.has(N('CropBox')) && !pg.node.has(N('UserUnit')), `${tag} p${i + 1}: no crop box or UserUnit left`);
      ok(PS.normRotate(pg.getRotation().angle) === PS.normRotate(p.rot || 0), `${tag} p${i + 1}: /Rotate as it was (shown the same way up)`);
      // the matrix: scale s and centring, worked out here
      let s = Math.min((W - 2 * r.opts.margin) / p.vis[0], (H - 2 * r.opts.margin) / p.vis[1]);
      if (r.opts.mode === 'shrink') s = Math.min(1, s);
      const m = contentOf(d, pg).match(/^q (\S+) 0 0 (\S+) (\S+) (\S+) cm (\S+) (\S+) (\S+) (\S+) re W n\n/);
      ok(!!m, `${tag} p${i + 1}: wrapped content`);
      if (m) {
        const k = Number(m[1]), uu = p.uu || 1, box = p.crop || p.mb;
        ok(near(k, s * uu, 1e-12), `${tag} p${i + 1}: scale ${k} want ${s * uu}`);
        const [uw, uh] = (PS.normRotate(p.rot || 0) % 180) ? [H, W] : [W, H];
        ok(near(k * box[0] + Number(m[3]) + k * (box[2] - box[0]) / 2, uw / 2, 1e-9) && near(k * box[1] + Number(m[4]) + k * (box[3] - box[1]) / 2, uh / 2, 1e-9), `${tag} p${i + 1}: centred`);
        ok(m.slice(1, 5).every((x) => !/e/i.test(x) && Number.isFinite(Number(x))), `${tag} p${i + 1}: numbers without exponent: ${m.slice(1, 5)}`); // precision: the scale and centring checks above
      }
    });
    const t = text(saved, tag);
    PAGES.forEach((p, i) => ok(p.crop ? t[i].includes(`Sizes page ${i + 1} inside`) && !/[^\s\w]/.test(t[i]) : t[i] === srcText[i], `${tag} p${i + 1}: same text (pdftotext -raw)`));
    // annotations: the link on page 1 and the highlight on page 2 moved with their page; the destination on page 3
    const mat = (i) => { const m = contentOf(d, d.getPage(i)).match(/^q (\S+) 0 0 \S+ (\S+) (\S+) cm/); return m.slice(1).map(Number); };
    const nums = (a) => a.asArray().map((x) => x.asNumber());
    const a1 = d.getPage(0).node.Annots(), a2 = d.getPage(1).node.Annots();
    ok(a1 && a1.size() === 2 && a2 && a2.size() === 1, tag + ': annotations kept');
    const [k0, x0, y0] = mat(0), link = a1.lookup(0, PDFDict);
    ok(nums(link.lookup(N('Rect'))).every((v, j) => near(v, [40, 100, 140, 120][j] * k0 + (j % 2 ? y0 : x0), 1e-9)), tag + ': link rectangle moved');
    const [k2, x2, y2] = mat(2), dst = link.lookup(N('Dest'), PDFArray);
    ok(dst.get(0) === d.getPage(2).ref && near(dst.lookup(2).asNumber(), 50 * k2 + x2, 1e-9) && near(dst.lookup(3).asNumber(), 500 * k2 + y2, 1e-9), tag + ': destination moved with page 3');
    const [k1, x1, y1] = mat(1), hl = a2.lookup(0, PDFDict);
    ok(nums(hl.lookup(N('QuadPoints'))).every((v, j) => near(v, [100, 120, 300, 120, 100, 100, 300, 100][j] * k1 + (j % 2 ? y1 : x1), 1e-9)), tag + ': highlight QuadPoints moved');
    // nothing new in the catalog or document info (row 20 of the criteria)
    ok(d.catalog.keys().every((x) => [N('Type'), N('Pages')].includes(x)), tag + ': catalog keys ' + d.catalog.keys().map(String));
    ok(saved.length <= src.length + 15 * 1024, tag + `: size ${saved.length} vs ${src.length}`);
    runs.done = (runs.done || 0) + 1;
  }
  { // only some pages: the others keep their boxes, rotation and content stream; a user's turn counts for the paper
    const { saved: plain } = await save(PL, PS, PP, src, null);
    const { saved, done, back } = await save(PL, PS, PP, src, { spec: 'a4', opts: { mode: 'fit', orient: 'auto', margin: 0 }, selected: new Set([0, 2]) }, PAGES.map((_, orig) => ({ orig, rot: orig === 2 ? 90 : 0 })));
    const d = await PL.PDFDocument.load(saved), p0 = await PL.PDFDocument.load(plain);
    ok(done.changed === 2 && done.expect.filter(Boolean).length === 2, 'selected: 2 pages changed');
    ok(near(back[0][0], PAPER.a4[0]) && near(back[2][0], PAPER.a4[0]) && near(back[2][1], PAPER.a4[1]), 'selected: page 3 turned by the user back to portrait gets A4 portrait ' + back[2]);
    for (const i of [1, 3, 4, 5, 6, 7]) {
      const a = d.getPage(i).node, b = p0.getPage(i).node;
      ok(['MediaBox', 'CropBox', 'Rotate', 'UserUnit'].every((k) => String(a.lookup(N(k))) === String(b.lookup(N(k)))), `unselected p${i + 1}: boxes as without the option`);
      ok(contentOf(d, d.getPage(i)) === contentOf(p0, p0.getPage(i)), `unselected p${i + 1}: content as without the option`);
    }
    ok(text(saved, 'sel').every((t, i) => i === 3 || t === srcText[i]), 'selected: same text on every page');
  }
  { // shrink: a page smaller than the paper keeps scale 1; larger ones are fitted
    const { saved } = await save(PL, PS, PP, src, { spec: 'a3', opts: { mode: 'shrink', orient: 'auto', margin: 0 } });
    const d = await PL.PDFDocument.load(saved);
    ok(PAGES.every((p, i) => Number(contentOf(d, d.getPage(i)).match(/^q (\S+)/)[1]) === (p.uu || 1)), 'shrink to A3: every page here is smaller, scale stays 1');
  }
  // review 2026-11-29, 1: a content stream with more Q than q (or q left open) must not undo the scale and clip put
  // around it. Rendered with pdftoppm at 72 dpi: the black box of a 300 x 200 page lands where the matrix puts it.
  const darkBox = (bytes, tag) => {
    const f = path.join(tmp, tag + '.pdf'); fs.writeFileSync(f, bytes);
    spawnSync('pdftoppm', ['-r', '72', '-gray', '-f', '1', '-l', '1', f, path.join(tmp, tag)]);
    const fn = fs.readdirSync(tmp).find((x) => x.startsWith(tag + '-') && x.endsWith('.pgm'));
    const b = fs.readFileSync(path.join(tmp, fn)); fs.unlinkSync(path.join(tmp, fn));
    const m = b.toString('latin1', 0, 30).match(/^P5\s+(\d+)\s+(\d+)\s+255\s/); const W = +m[1], H = +m[2], off = m[0].length;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (b[off + y * W + x] < 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    return { W, H, x0, y0, x1, y1 };
  };
  const RECT = '0 0 0 rg 10 10 280 180 re f';
  for (const [label, parts, flate] of [['balanced', [RECT]], ['Q first', ['Q Q ' + RECT]], ['Q in a second stream', ['Q', 'Q ' + RECT]], ['Q compressed', ['Q ' + RECT], true],
    ['q left open', ['q q ' + RECT]], ['Q after a string and a name', ['BT ET (Q) pop /Q pop q Q Q ' + RECT]], ['Q after an inline image', ['q 100 0 0 100 50 50 cm BI /W 1 /H 1 /BPC 8 /CS /G ID Q EI Q Q ' + RECT]]]) {
    const d = await PL.PDFDocument.create(), pg = d.addPage([300, 200]), ctx = d.context;
    pg.node.set(N('Contents'), ctx.obj(parts.map((s) => ctx.register(flate ? ctx.flateStream(s) : ctx.stream(s)))));
    const { saved } = await save(PL, PS, PP, await d.save(), { spec: 'a4', opts: { mode: 'fit', orient: 'auto', margin: 0 } });
    const s = Math.min(841.89 / 300, 595.28 / 200), tx = (841.89 - 300 * s) / 2, ty = (595.28 - 200 * s) / 2; // A4 landscape, worked out here
    const want = [10 * s + tx, 595.28 - (190 * s + ty), 290 * s + tx, 595.28 - (10 * s + ty)];
    // the new page's whole content (our q ... Q around the old streams) must itself balance: no Q left over
    const out = await PL.PDFDocument.load(saved), qbOut = PS.qBalance(Buffer.from(contentOf(out, out.getPage(0)), 'latin1'));
    ok(qbOut.excess === 0 && qbOut.open === 0, `unbalanced q/Q, ${label}: result content balanced ${JSON.stringify(qbOut)} want excess 0, open 0`);
    const bb = darkBox(saved, 'q-' + label.replace(/\W+/g, '-'));
    ok([bb.x0, bb.y0, bb.x1, bb.y1].every((v, j) => Math.abs(v - want[j]) <= 2), `unbalanced q/Q, ${label}: black box ${[bb.x0, bb.y0, bb.x1, bb.y1]} want ${want.map(Math.round)}`);
  }
  { // the q/Q count itself: tokens only, not inside strings, names, comments or inline image data
    const qb = (t) => (typeof PS.qBalance === 'function' ? PS.qBalance(new TextEncoder().encode(t)) : null);
    for (const [t, excess, open] of [['q Q', 0, 0], ['Q', 1, 0], ['Q q', 1, 1], ['q q Q', 0, 1], ['(Q) Tj', 0, 0], ['(a\\) Q) Tj Q', 1, 0], ['/Q gs', 0, 0], ['% Q\nq', 0, 1], ['<51> Tj <</Q 1>> BDC', 0, 0],
      ['BI /W 1 ID QQ EI Q', 1, 0], ['q Qq', 0, 1], ['[(Q)] TJ Q', 1, 0], ['q\rQ\r\nQ', 1, 0]]) {
      const r = qb(t); ok(r && r.excess === excess && r.open === open, `qBalance "${t}": ${JSON.stringify(r)} want excess ${excess}, open ${open}`);
    }
  }
  { // review 2026-11-29, 5: one annotation listed in the /Annots of two pages that get different matrices
    const d = await PL.PDFDocument.create(), ctx = d.context, p1 = d.addPage([300, 400]), p2 = d.addPage([500, 300]);
    for (const p of [p1, p2]) p.drawRectangle({ x: 5, y: 5, width: 20, height: 20 });
    const a = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 20, 110, 40], Border: [0, 0, 0], A: { S: 'URI', URI: PL.PDFString.of('https://example.com/') } }));
    p1.node.set(N('Annots'), ctx.obj([a])); p2.node.set(N('Annots'), ctx.obj([a]));
    const bytes = await d.save();
    for (const sel of [null, new Set([1])]) {
      const tag = sel ? 'shared annotation, page 2 only' : 'shared annotation';
      const { saved, done } = await save(PL, PS, PP, bytes, { spec: 'a4', opts: { mode: 'fit', orient: 'auto', margin: 0 }, selected: sel });
      const o = await PL.PDFDocument.load(saved);
      const lists = o.getPages().map((pg) => { const an = pg.node.Annots(); return an ? an.asArray().map((_, i) => an.lookup(i)) : []; });
      ok(lists[0].length === 1 && lists[1].length === 0, `${tag}: kept on the first page that lists it only (${lists.map((l) => l.length)})`);
      const m = contentOf(o, o.getPage(0)).match(/^q (\S+) 0 0 \S+ (\S+) (\S+) cm/);
      const [k, x, y] = m ? m.slice(1).map(Number) : [1, 0, 0];
      ok(lists[0][0] && lists[0][0].lookup(N('Rect')).asArray().every((v, j) => near(v.asNumber(), [10, 20, 110, 40][j] * k + (j % 2 ? y : x), 1e-9)), `${tag}: rectangle moved with page 1`);
      ok(done && done.shared === 1, `${tag}: reported as 1 (${done && done.shared})`);
    }
    // both pages left as they are: nothing to fix, the annotation stays on both
    const { saved, done } = await save(PL, PS, PP, bytes, { spec: 'a4', opts: { mode: 'fit', orient: 'auto', margin: 0 }, selected: new Set() });
    const o = await PL.PDFDocument.load(saved);
    ok(o.getPages().every((pg) => pg.node.Annots() && pg.node.Annots().size() === 1) && done.shared === 0, 'shared annotation, no page changed: on both pages, nothing reported');
  }
  { // review 2026-11-29, 3 and 4: bookmarks and form fields counted for the saved pages only; signature fields
    const sd = await PL.PDFDocument.load(src); // bookmarks point at pages 1 and 3; the field is on page 8
    for (const [kept, outline, fields] of [[[0, 1, 2, 3, 4, 5, 6, 7], 2, 1], [[0, 1], 1, 0], [[2, 7], 1, 1], [[1, 3], 0, 0]]) {
      const k = new Set(kept), o = PS.countOutline(PL, sd, k), f = PS.countFields(PL, sd, k);
      ok(o === outline && f === fields, `counts for pages ${kept.map((x) => x + 1)}: ${o} bookmarks, ${f} fields, want ${outline}, ${fields}`);
    }
    const d = await PL.PDFDocument.create(), ctx = d.context, pg = [d.addPage([300, 400]), d.addPage([300, 400]), d.addPage([300, 400])];
    const w = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PL.PDFString.of('sig'), Rect: [10, 10, 100, 50] }));
    pg[2].node.set(N('Annots'), ctx.obj([w]));
    const tw = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PL.PDFString.of('name'), Rect: [10, 10, 100, 50] }));
    pg[0].node.set(N('Annots'), ctx.obj([tw]));
    const named = ctx.nextRef(), o1 = ctx.nextRef(), o2 = ctx.nextRef(), o3 = ctx.nextRef();
    ctx.assign(o1, ctx.obj({ Title: PL.PDFString.of('named'), Parent: named, Next: o2, Dest: PL.PDFString.of('third') }));
    ctx.assign(o2, ctx.obj({ Title: PL.PDFString.of('action'), Parent: named, Prev: o1, Next: o3, A: { S: 'GoTo', D: [pg[1].ref, N('Fit')] } }));
    ctx.assign(o3, ctx.obj({ Title: PL.PDFString.of('web'), Parent: named, Prev: o2, A: { S: 'URI', URI: PL.PDFString.of('https://example.com/') } }));
    ctx.assign(named, ctx.obj({ Type: 'Outlines', First: o1, Last: o3, Count: 3 }));
    d.catalog.set(N('Outlines'), named);
    d.catalog.set(N('Names'), ctx.obj({ Dests: ctx.obj({ Names: [PL.PDFString.of('third'), ctx.obj([pg[2].ref, N('Fit')])] }) }));
    d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [w, tw], SigFlags: 3 }));
    const sg = await PL.PDFDocument.load(await d.save());
    const sig = (k) => (typeof PS.countSignatures === 'function' ? PS.countSignatures(PL, sg, new Set(k)) : null);
    ok(sig([0, 1, 2]) === 1 && sig([0, 1]) === 0 && sig([2]) === 1 && PS.countFields(PL, sg, new Set([0, 1])) === 1, `signature fields on saved pages: ${sig([0, 1, 2])}, ${sig([0, 1])}, ${sig([2])}`);
    ok(PS.countOutline(PL, sg, new Set([0, 1, 2])) === 3 && PS.countOutline(PL, sg, new Set([0])) === 1 && PS.countOutline(PL, sg, new Set([1])) === 2 && PS.countOutline(PL, sg, new Set([2])) === 2,
      `bookmarks by named destination, GoTo action, none: ${[[0, 1, 2], [0], [1], [2]].map((k) => PS.countOutline(PL, sg, new Set(k)))}`);
    ok(sig([0, 1, 2, 3, 4, 5, 6, 7].slice(0, 3)) === 1 && (typeof PS.countSignatures === 'function' && PS.countSignatures(PL, sd, new Set(PAGES.keys())) === 0), 'no signature field in the mixed file');
  }
  // document info (criteria row 20): the saved file's Info has only keys the source had, plus Producer and ModDate;
  // the values of Title, Author, Subject, Keywords, Creator and CreationDate are the source's; no XMP is made
  {
    const PSTR = (x) => PL.PDFString.of(x);
    const make = async (info, xmp) => {
      const d = await PL.PDFDocument.create({ updateMetadata: false });
      d.addPage([200, 200]).drawText('info', { x: 20, y: 100, size: 12 });
      if (info) d.context.trailerInfo.Info = d.context.register(d.context.obj(Object.fromEntries(Object.entries(info).map(([k, v]) => [k, typeof v === 'string' ? PSTR(v) : v]))));
      if (xmp) d.catalog.set(N('Metadata'), d.context.register(d.context.flateStream('<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })));
      return d.save();
    };
    const infoOf = async (bytes) => { const d = await PL.PDFDocument.load(bytes, { updateMetadata: false }); const i = d.context.lookup(d.context.trailerInfo.Info); return { d, i: i instanceof PDFDict ? i : null }; };
    const keysOf = (i) => (i ? [...i.keys()].map((k) => k.asString().slice(1)).sort() : []);
    const cases = {
      producerOnly: { info: { Producer: 'pypdf' } },
      noInfo: { info: null },
      full: { info: { Title: 'T one', Author: 'A two', Subject: 'S', Keywords: 'k1 k2', Creator: 'Writer 7', CreationDate: 'D:20200102030405Z', Trapped: N('False') } },
      creatorOnly: { info: { Creator: 'Writer 7' }, xmp: true },
    };
    for (const [name, c] of Object.entries(cases)) for (const size of [null, { spec: 'a4', opts: { mode: 'fit', orient: 'auto', margin: 0 } }]) {
      const bytes = await make(c.info, c.xmp), tag = `info ${name} ${size ? 'a4' : 'no size'}`;
      const before = keysOf((await infoOf(bytes)).i);
      const { saved } = await save(PL, PS, PP, bytes, size);
      const { d, i } = await infoOf(saved);
      const added = keysOf(i).filter((k) => !before.includes(k) && k !== 'Producer' && k !== 'ModDate');
      ok(added.length === 0, `${tag}: no new Info keys besides Producer and ModDate (source ${before.join(',') || 'none'}, added ${added.join(',')})`);
      for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'CreationDate']) if (c.info && typeof c.info[k] === 'string') {
        const v = i && i.lookup(N(k)); ok(v && v.decodeText() === c.info[k], `${tag}: ${k} kept (${v && v.decodeText()})`);
      }
      ok(!d.catalog.get(N('Metadata')), `${tag}: no XMP in the saved file`);
    }
  }
  { // 2026-11-30: nothing that was outside the visible box may show after the change (makeOutside() above). Rendered
    // with pdftoppm (colour, 36 dpi): no red pixel; pdftotext -raw: no note text; /Annots: the annotations that meet
    // the box (or, with no area, touch it; or an unseen widget); done.offBox = annotations really taken off, counted
    // here from /Annots before and after (pop-ups not counted). Content text outside the box is clipped (not drawn)
    // but still in the stream: pdftotext reads it when it now lies on the larger page; counted below, not asserted.
    const bytes = await makeOutside(PL);
    const srcDoc = await PL.PDFDocument.load(bytes);
    const kinds = (pg) => { const an = pg.node.Annots(); const o = []; if (an) for (let j = 0; j < an.size(); j++) { const a = an.lookup(j, PDFDict); o.push(`${a.lookup(N('Subtype')).decodeText()}:${a.lookup(N('NM')) ? a.lookup(N('NM')).decodeText() : ''}`); } return o; };
    const srcKinds = srcDoc.getPages().map(kinds);
    const redOf = (b, tag) => { // red pixels per page
      const f = path.join(tmp, tag + '.pdf'); fs.writeFileSync(f, b); spawnSync('pdftoppm', ['-r', '36', f, path.join(tmp, tag)]);
      return fs.readdirSync(tmp).filter((x) => x.startsWith(tag + '-') && x.endsWith('.ppm')).sort().map((fn) => {
        const px = fs.readFileSync(path.join(tmp, fn)); fs.unlinkSync(path.join(tmp, fn));
        const m = px.toString('latin1', 0, 30).match(/^P6\s+(\d+)\s+(\d+)\s+255\s/); let n = 0;
        for (let o = m[0].length; o + 2 < px.length; o += 3) if (px[o] > 150 && px[o + 1] < 110 && px[o + 2] < 110) n++;
        return n;
      });
    };
    const words = (b, tag, i) => { const f = path.join(tmp, tag + '.pdf'); fs.writeFileSync(f, b); return spawnSync('pdftotext', ['-raw', '-f', String(i + 1), '-l', String(i + 1), f, '-'], { encoding: 'utf8' }).stdout; };
    let runsOut = 0, clippedRead = 0;
    for (const spec of ['a4', 'letter', 'first']) for (const mode of ['fit', 'shrink']) for (const margin of [0, 36]) for (const turn of [0, 90]) {
      const tag = `outside-${spec}-${mode}-${margin}-${turn}`;
      const { saved, done } = await save(PL, PS, PP, bytes, { spec, opts: { mode, orient: 'auto', margin } }, [0, 1, 2].map((orig) => ({ orig, rot: turn })));
      runsOut++;
      const rp = redOf(saved, tag), od = await PL.PDFDocument.load(saved);
      ok(rp.length === 3 && rp.every((n) => n === 0), `${tag}: no red pixel from outside the old visible box (${rp})`);
      let lost = 0;
      for (let i = 0; i < 3; i++) {
        const t = words(saved, tag, i);
        ok(t.includes('Inside words') && !t.includes('NOTEOUT'), `${tag} p${i + 1}: inside text kept, note text gone`);
        if (/OUT(LEFT|RIGHT|TOP|BOTTOM)/.test(t)) clippedRead++;
        const k = kinds(od.getPage(i));
        ok(JSON.stringify(k) === JSON.stringify(OUTSIDE_KEPT), `${tag} p${i + 1}: kept ${k.join(' ')} want ${OUTSIDE_KEPT.join(' ')}`);
        lost += srcKinds[i].filter((x) => !x.startsWith('Popup')).length - k.filter((x) => !x.startsWith('Popup')).length;
      }
      ok(done.offBox === lost && lost === 3 * OUTSIDE_GONE, `${tag}: offBox ${done.offBox} = annotations really taken off ${lost} (want ${3 * OUTSIDE_GONE})`);
    }
    runs.outside = `${runsOut} runs of 3 pages, clipped text still read by pdftotext on ${clippedRead} of ${runsOut * 3} pages`;
  }
  // the page list (criteria row 13) and its errors (row 12)
  const L = (t, n) => { try { return [...PS.parsePageList(t, n)].sort((a, b) => a - b).map((x) => x + 1).join(','); } catch (e) { return e instanceof PS.PageListError ? 'ERR ' + e.reason : 'THROW ' + e; } };
  for (const [t, n, w] of [['1', 8, '1'], ['1-3', 8, '1,2,3'], ['1,3', 8, '1,3'], ['1-3,5', 8, '1,2,3,5'], [' 2 - 4 ', 8, '2,3,4'], ['1-3,2-4', 8, '1,2,3,4'], ['1', 1, '1'], ['8', 8, '8'], ['01', 8, '1'],
    ['9', 8, 'ERR out'], ['', 8, 'ERR empty'], ['  ', 8, 'ERR empty'], ['0', 8, 'ERR bad'], ['3-1', 8, 'ERR bad'], ['a', 8, 'ERR bad'], ['1,,2', 8, 'ERR bad'], ['1,', 8, 'ERR bad'], ['-', 8, 'ERR bad'], ['6-', 8, '6,7,8'], ['2-9', 8, 'ERR out']]) ok(L(t, n) === w, `page list "${t}" of ${n}: ${L(t, n)} want ${w}`);
  const a4 = PS.PAPERS.a4;
  for (const [t, u, w] of [['', 'mm', 0], ['0', 'mm', 0], ['10', 'mm', 10 * MM], ['0.5', 'in', 36], ['52.5', 'mm', 52.5 * MM], ['52.6', 'mm', null], ['-5', 'mm', null], ['abc', 'mm', null], ['1e1', 'mm', null], ['3', 'in', null]]) {
    const m = PS.marginPoints(t, u, a4); ok(w === null ? m === null : near(m, w), `margin "${t}" ${u}: ${m} want ${w}`);
  }
  const sd = await PL.PDFDocument.load(src);
  ok(PS.countOutline(PL, sd) === 2 && PS.countFields(PL, sd) === 1, `counts: ${PS.countOutline(PL, sd)} bookmarks, ${PS.countFields(PL, sd)} fields`);
  ok(PS.num(1e-7) === '0.0000001' && PS.num(-0) === '0' && PS.num(0.1 + 0.2) === '0.30000000000000004', 'num() without exponent or rounding');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`page-size: ${checks - fails}/${checks} checks passed (${runs.done} runs of ${PAGES.length} pages: ${PS.SPECS.length} sizes x 2 modes x 3 orientations x 2 margins, plus page lists, margins, selected pages, shrink; outside the visible box: ${runs.outside})`);
  process.exit(fails ? 1 : 0);
}
