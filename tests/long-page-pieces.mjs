// Node-only checks of what each new page of Split Long PDF Page (src/long-page.js) holds, beside tests/long-page.mjs
// (where the cuts go, every line once). Each part but through and worker is a defect found on 2026-12-23 and fails on the
// code before it:
//   held      a page taken out holds no text of another piece in any object: forms with text on several pieces, forms
//             inside forms, one list of resources for the page and all its forms, ActualText in the /Properties list, a
//             list of a tile pattern, a soft mask or a font of drawn letters (read by research/split-long-pdf-page/pieces.py: Poppler's pdfseparate and a
//             PDF reader of its own in Python, no code shared with the engine). Pictures are on every piece, and said so; a piece of the
//             grid holds everything
//   around    a name that a stream uses and its own list lacks is looked up in the lists around it, so it stays there: a
//             form whose list lacks the form it draws, a form without a list inside one that has one, a name with a "#"
//             in it (all three came out empty on 2026-12-23); text that stays on other pieces for that, in a mask or
//             slanted across a cut, is said; the work grows with the number of forms that share a list, not with its square
//   across    cuts go around links, notes and form fields; what cannot be avoided is counted, not silent
//   labels    page labels (PDF.js getPageLabels): 7, 7-2, 7-3, and the pages after keep theirs; both ways of cutting
//   turned    a page shown tall by its /Rotate is cut as shown (90, 180, 270): the pieces drawn by Poppler are the
//             original's slices pixel for pixel, annotations too, the lines in order, links on their piece
//   mixed     text that changes hands more than 300 times: the file stays small (with few pieces and with many), nothing
//             is lost, the picture is the same; a page drawn by one form: the same, and every copy of the form is a
//             counted step (all of them were one step until 2026-12-23: 20 s with the count standing still)
//   through   cuts through lines (also in a form): each piece shows its part, none holds the rest
//   worker    src/long-page-worker.js gives the same places and the same bytes, counted, and says what it cannot do
//   outside   an annotation outside the crop box stays out of sight on a sheet wider than the page, and is counted; a link
//             is cut to the part of the page that its piece shows
//   left      the first piece does not keep the whole page's small picture, measuring scale or another program's data
//   example   the list of the example on the page is what the tool makes of that file
//   words     the page's sentence about a cut with no gap says what planCuts does (the row that changes least)
// Run: node tests/long-page-pieces.mjs   (PDF_LIB=<pdf-lib.esm.js>, LONG_PAGE_SRC=<another copy of src/long-page.js>).
// ONLY=held,labels runs those parts, KEEP=<folder> copies
// the files made there. Needs Poppler and Python 3.
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const LP = await import(pathToFileURL(process.env.LONG_PAGE_SRC || path.join(HERE, '../src/long-page.js')).href);
const pdfjs = await import(pathToFileURL(path.join(HERE, '../node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFString, PDFArray, PDFDict, rgb } = L;
const N = (s) => PDFName.of(s);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-lpp-'));
const part = (name) => !process.env.ONLY || process.env.ONLY.split(',').includes(name);
let n = 0; const fails = [];
const check = (what, fn) => { n++; try { fn(); } catch (e) { fails.push(`${what}: ${String(e.message).split('\n').slice(0, 12).join('\n    ')}`); } };
const same = (a, b, what) => check(what, () => assert.deepEqual(a, b));
const yes = (v, what) => check(what, () => assert.ok(v, what));

// ---------- reading back ----------
// a page drawn by Poppler: { w, h, px } in RGB; annotations are drawn too
function draw(file, page, dpi = 72) {
  const b = execFileSync('pdftoppm', ['-f', String(page), '-l', String(page), '-r', String(dpi), '-cropbox', file], { maxBuffer: 1 << 28 });
  let off = 0; const tok = [];
  while (tok.length < 4) { while (b[off] === 32 || b[off] === 10) off++; const s = off; while (b[off] !== 32 && b[off] !== 10) off++; tok.push(b.toString('latin1', s, off)); }
  return { w: +tok[1], h: +tok[2], px: b.subarray(off + 1) };
}
const raster = (file) => (i, setup) => {
  const { w, h, px } = draw(file, i + 1, Math.min(108, 216000 / (setup.vw || setup.g.box[2] - setup.g.box[0])) * setup.g.uu), a = new Uint8Array(w * h * 4).fill(255);
  for (let p = 0; p < w * h; p++) { a[p * 4] = px[p * 3]; a[p * 4 + 1] = px[p * 3 + 1]; a[p * 4 + 2] = px[p * 3 + 2]; }
  return { diffs: LP.rowDiffs(a, w, h), ranges: LP.rowRanges(a, w, h), rows: h, rpu: h / setup.height };
};
// cuts: places to cut at instead of the ones planned (whole points, so a slice can be compared pixel for pixel)
async function split(name, bytes, opts, cuts = null) {
  const inFile = path.join(TMP, name + '-in.pdf'), outFile = path.join(TMP, name + '-out.pdf'); fs.writeFileSync(inFile, bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false }), planned = await LP.plan(L, doc, opts, raster(inFile)), ticks = [];
  if (cuts) for (const p of planned) if (p.cuts) p.cuts = cuts.map((at) => ({ at, kind: 'forced' }));
  const done = LP.apply(L, doc, planned, (index, k, total) => ticks.push([index, k, total]));
  const out = Buffer.from(await doc.save({ updateFieldAppearances: false, addDefaultPage: false })); fs.writeFileSync(outFile, out);
  return { planned, done, ticks, inFile, outFile, bytes: out, doc: await PDFDocument.load(out, { updateMetadata: false }) };
}
const pdftext = (f, page) => execFileSync('pdftotext', [...(page ? ['-f', String(page), '-l', String(page)] : []), '-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
const pieces = (f, find) => JSON.parse(execFileSync('python3', ['-I', path.join(HERE, '../research/split-long-pdf-page/pieces.py'), f, '--find', find], { encoding: 'utf8', maxBuffer: 1 << 28 }));
const labels = async (bytes) => { const d = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise; const l = await d.getPageLabels(); await d.destroy(); return l; };
const annotsOf = (doc, i) => { const a = doc.getPage(i).node.lookup(N('Annots')); return a instanceof PDFArray ? a.asArray().map((r, k) => a.lookup(k)) : []; };
const rectOf = (a) => a.lookup(N('Rect')).asArray().map((x) => x.asNumber());
// pixels of the pieces (pages from first on) that differ from the slice of the original page they stand for
function differing(r, page, first, bounds) {
  const o = draw(r.inFile, page); let bad = 0;
  for (let j = 0; j + 1 < bounds.length; j++) {
    const p = draw(r.outFile, first + j);
    assert.equal(p.w, o.w, 'the same width');
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w * 3; x += 3) {
      const at = (y * p.w) * 3 + x, inside = y < bounds[j + 1] - bounds[j], from = ((y + bounds[j]) * o.w) * 3 + x;
      for (let c = 0; c < 3; c++) if (Math.abs(p.px[at + c] - (inside ? o.px[from + c] : 255)) > 8) { bad++; break; }
    }
  }
  return bad;
}
const newDoc = async () => { const d = await PDFDocument.create({ updateMetadata: false }); return { d, f: await d.embedFont(StandardFonts.Helvetica), ctx: d.context }; };
const save = async (d) => Buffer.from(await d.save({ useObjectStreams: false, updateFieldAppearances: false }));
// an annotation with an appearance: a filled rectangle that a program draws
const mark = (ctx, rect, more = {}) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', F: 4, Rect: rect, ...more,
  AP: { N: ctx.register(ctx.flateStream(`0.9 0.2 0.1 rg 0 0 ${rect[2] - rect[0]} ${rect[3] - rect[1]} re f 1 1 1 rg 4 4 6 6 re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]] })) } }));

// ---------- held ----------
if (part('held')) {
  const { d, f, ctx } = await newDoc();
  const H = 2400, p = d.addPage([595.28, H]);
  const font = p.node.newFontDictionary('F1', f.ref).asString().slice(1), res = p.node.Resources();
  const line = (word, k, y) => `BT /${font} 11 Tf 50 ${y} Td (${word}${k}) Tj ET\n`;
  const form = (body, resources) => ctx.register(ctx.flateStream(body, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595.28, H], ...(resources ? { Resources: resources } : {}) }));
  // one list for the page and every form in it, as some producers write it
  let long = ''; for (let y = H - 40, k = 1; y > 1300; y -= 16, k++) long += line('Spans', k, y);
  const deep = form(line('Deep', 1, 700) + line('Deep', 2, 1500), res);
  const holder = form(`q /Inner Do Q\n${line('Outer', 1, 690)}`, ctx.obj({ Font: res.get(N('Font')), XObject: { Inner: deep, Never: form(line('Unused', 1, 100), res) } }));
  const logo = form('0.2 0.4 0.8 rg 400 40 60 60 re f 400 2300 60 60 re f', res);
  res.set(N('XObject'), ctx.obj({ Long: form(long, res), Low: form(line('Low', 1, 300) + line('Low', 2, 280), res), Holder: holder, Logo: logo }));
  res.set(N('Properties'), ctx.obj({ P1: { ActualText: PDFString.of('Said1') }, P2: { ActualText: PDFString.of('Said2') } }));
  // a tile whose own list names a form it does not draw
  const tile = ctx.register(ctx.flateStream('0.8 g 0 0 10 10 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 20, 20], XStep: 20, YStep: 20, Resources: { XObject: { Left: form(line('Tile', 1, 5), res) } } }));
  // a second tile, a soft mask and a font of drawn letters (Type 3), each with the page's own list as its list
  const tile2 = ctx.register(ctx.flateStream('0.5 g 0 0 5 5 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 9, 9], XStep: 9, YStep: 9, Resources: res }));
  res.set(N('Pattern'), ctx.obj({ T1: tile, T2: tile2 }));
  const group = ctx.register(ctx.flateStream('0.7 g 0 0 595.28 2400 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595.28, H], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: res }));
  res.set(N('ExtGState'), ctx.obj({ G1: { SMask: { S: 'Luminosity', G: group } } }));
  res.lookup(N('Font')).set(N('T3'), ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 97, LastChar: 97, Widths: [1000], Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, CharProcs: { a: ctx.register(ctx.flateStream('1000 0 0 0 1000 1000 d1 0 0 800 800 re f')) }, Resources: res })));
  p.node.set(N('Contents'), ctx.register(ctx.flateStream(`/Pattern cs /T1 scn 300 1000 200 100 re f /T2 scn 300 1200 200 100 re f 0 g\nq /G1 gs 0 0 1 rg 520 60 40 2200 re f Q BT /T3 20 Tf 450 2200 Td (aaa) Tj 0 -2000 Td (aa) Tj ET\nq /Long Do Q q /Low Do Q q /Holder Do Q q /Logo Do Q\n/Span /P1 BDC ${line('Drawn', 1, 2000)} EMC\n/Span /P2 BDC ${line('Drawn', 2, 200)} EMC\n`)));
  const r = await split('held', await save(d), { paper: 'a4' });
  const got = pieces(r.outFile, '[A-Z][a-z]+\\d+');
  same(got.map((g) => g.not_read), [0, 0, 0], 'held: every stream of the three pieces read');
  // what a piece holds and does not show; ActualText is held and read in place of the drawn word, so both names count
  const said = { Drawn1: 'Said1', Drawn2: 'Said2' };
  same(got.map((g) => g.held.filter((w) => !g.shown.includes(w) && !g.shown.includes(said[w]))), [[], [], []], 'held: no text of another piece in any object of a piece');
  const all = got.flatMap((g) => g.shown);
  const before = pieces(r.inFile, '[A-Z][a-z]+\\d+')[0];
  same([...all].sort(), before.shown, 'held: every word that the page shows is on one piece');
  yes(before.shown.length > 70 && before.held.includes('Unused1') && before.held.includes('Tile1'), 'held: the page itself has the forms nobody draws');
  yes(got.every((g) => g.forms >= 1), 'held: the drawing without text (a logo) is still on every piece');
  same([r.done[0].drawings, r.done[0].undivided], [true, false], 'held: said that drawings are on every piece, and nothing of text that stays');
  const cut = r.planned[0].cuts.map((c) => Math.round(c.at)), even = await split('held-even', fs.readFileSync(r.inFile), { paper: 'custom', customHeight: 900 }, [cut[0], cut[1]]);
  check('held: the pieces are the page\'s slices, pixel for pixel', () => assert.equal(differing(even, 1, 1, [0, cut[0], cut[1], H]), 0));
}
if (part('held')) { // text only: nothing to say about pictures; one picture: on every piece
  const a = await newDoc(), p = a.d.addPage([595.28, 1800]); for (let y = 1760, k = 1; y > 30; y -= 16) p.drawText(`Text ${k++}`, { x: 50, y, size: 11, font: a.f });
  const r = await split('text-only', await save(a.d), { paper: 'a4' });
  same(r.done[0].drawings, false, 'held: a page of text only has no drawings to speak of');
  const b = await newDoc(), q = b.d.addPage([595.28, 1800]);
  const px = b.ctx.register(b.ctx.flateStream(new Uint8Array(300).map((_, i) => (i * 37) % 251), { Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  q.node.Resources().set(N('XObject'), b.ctx.obj({ Im1: px })); q.node.set(N('Contents'), b.ctx.register(b.ctx.flateStream('q 300 0 0 300 50 1400 cm /Im1 Do Q')));
  const s = await split('picture', await save(b.d), { paper: 'a4' });
  same([s.done[0].drawings, pieces(s.outFile, 'x').map((g) => g.pictures)], [true, [1, 1, 1]], 'held: a picture on the first piece is in all three, and that is said');
  // the grid only makes the page smaller: a piece shows its part and holds the text of the whole page, as the page says
  const g = await PDFDocument.load(await save(a.d), { updateMetadata: false }); await LP.applyGrid(L, g, LP.gridPlan(L, g, { cols: 1, rows: 2, pages: [0], overlap: 0 }));
  const gf = path.join(TMP, 'grid-out.pdf'); fs.writeFileSync(gf, await save(g)); const gp = pieces(gf, 'Text \\d+');
  same([gp.map((x) => x.held.length), gp.map((x) => x.shown.length)], [[109, 109], [54, 55]], 'held: a grid piece holds everything and shows its part');
}

// ---------- around ----------
if (part('around')) {
  const H = 900, BB = [0, 0, 300, H], cuts = [300, 600];
  // text and a bar on each of the three pieces
  const bars = [850, 550, 250].map((y) => `0.2 0.4 0.8 rg 20 ${y - 30} 200 12 re f\n`).join('');
  const marks = (word) => [850, 550, 250].map((y, k) => `0.2 0.4 0.8 rg 20 ${y - 30} 200 12 re f 0 g BT /F 20 Tf 30 ${y} Td (${word}${k + 1}) Tj ET\n`).join('');
  const make = async (build) => {
    const { d, f, ctx } = await newDoc(), p = d.addPage([300, H]), fonts = { Font: { F: f.ref } };
    const form = (body, resources, more = {}) => ctx.register(ctx.flateStream(body, { Type: 'XObject', Subtype: 'Form', BBox: BB, ...(resources ? { Resources: resources } : {}), ...more }));
    const { list, body } = build({ ctx, form, fonts }); p.node.set(N('Resources'), ctx.obj({ ...fonts, ...list })); p.node.set(N('Contents'), ctx.register(ctx.flateStream(body)));
    return save(d);
  };
  const named = (ctx, entries) => { const x = ctx.obj({}); for (const [key, v] of entries) x.set(N(key), v); return x; };
  // [name, the file, whether text of a piece stays on others]
  const cases = [
    ['a form whose own list lacks the form it draws', ({ form, fonts }) => { const B = form(marks('Lacks'), fonts), A = form('q /B Do Q', { ProcSet: ['PDF'] }); return { list: { XObject: { A, B } }, body: '/A Do' }; }, true],
    ['a form without a list, in a form that has one', ({ form, fonts }) => { const B = form(marks('Parent'), fonts), A = form('/B Do'), P = form('/A Do', { XObject: { A, B } }); return { list: { XObject: { P } }, body: '/P Do' }; }, false],
    ['a drawing without a list, in forms of which one has a list', ({ form }) => { const B = form(bars), A = form('/B Do'), P = form('/A Do', { XObject: { A, B } }); return { list: { XObject: { P } }, body: '/P Do' }; }, false],
    ['a name with a # in it', ({ ctx, form, fonts }) => ({ list: { XObject: named(ctx, [['a#2341', form(marks('Hash'), fonts)], ['b#2341', form('0.9 0.1 0.1 rg 240 20 40 860 re f')]]) }, body: '/a#2341 Do /b#2341 Do' }), false],
    ['a name written in two ways', ({ form, fonts }) => ({ list: { XObject: { Fm1: form(marks('Ways'), fonts), Fm2: form('0.9 0.1 0.1 rg 240 20 40 860 re f') } }, body: '/F#6d1 Do /#46m2 Do' }), false],
    ['a slanted line that a cut goes through', () => ({ list: {}, body: 'BT /F 20 Tf 0.98 0.17 -0.17 0.98 30 603 Tm (Slant1) Tj ET' }), true],
    ['text in a soft mask', ({ form, fonts }) => { const G = form(`1 g 0 0 300 ${H} re f 0 g ${marks('Mask')}`, fonts, { Group: { S: 'Transparency', CS: 'DeviceGray' } }); return { list: { ExtGState: { M: { SMask: { S: 'Luminosity', G } } } }, body: `q /M gs 0.1 0.6 0.2 rg 0 0 300 ${H} re f Q` }; }, true],
  ];
  for (const [what, build, stays] of cases) {
    const r = await split('around', await make(build), { paper: 'custom', customHeight: 300 }, cuts);
    check(`around: ${what}: the pieces are the page's slices, pixel for pixel`, () => assert.equal(differing(r, 1, 1, [0, ...cuts, H]), 0));
    const got = pieces(r.outFile, '[A-Z][a-z]+\\d+'), more = got.some((g, j) => g.held.some((w) => !w.endsWith(String(j + 1))));
    same([more, r.done[0].undivided], [stays, stays], `around: ${what}: text of other pieces ${stays ? 'stays, and that is said' : 'does not stay'}`);
  }
  // with two pieces as well: each holds the whole of such a line, the letters of the other out of sight
  const two = await split('around-two', await make(() => ({ list: {}, body: 'BT /F 20 Tf 0.98 0.17 -0.17 0.98 30 453 Tm (Slant1) Tj ET' })), { paper: 'custom', customHeight: 450 }, [450]);
  same([pieces(two.outFile, 'Slant\\d').map((g) => g.held.length), two.done[0].undivided], [[1, 1], true], 'around: a slanted line across the cut of two pieces is in both, and that is said');
  // how often lists are looked into, for 200 and for 800 forms that share one: about 4 times as often, not 16 times
  const looks = async (count) => {
    const { d, f, ctx } = await newDoc(), p = d.addPage([300, 1800]), x = ctx.obj({}), res = ctx.register(ctx.obj({ Font: { F: f.ref }, XObject: x })); let body = '';
    for (let i = 0; i < count; i++) { x.set(N('X' + i), ctx.register(ctx.flateStream(`BT /F 9 Tf 10 ${1790 - (i % 160) * 11} Td (t${i}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 1800], Resources: res }))); body += `/X${i} Do\n`; }
    p.node.set(N('Resources'), res); p.node.set(N('Contents'), ctx.register(ctx.flateStream(body)));
    const doc = await PDFDocument.load(await save(d), { updateMetadata: false }), setup = LP.pageSetup(L, doc.getPage(0), { paper: 'custom', customHeight: 300 }), had = {}; let c = 0;
    for (const k of ['get', 'has', 'entries']) { had[k] = PDFDict.prototype[k]; PDFDict.prototype[k] = function (...a) { const v = had[k].apply(this, a); c += k === 'entries' ? v.length : 1; return v; }; }
    try { LP.apply(L, doc, [{ index: 0, setup, cuts: [300, 600, 900, 1200, 1500].map((at) => ({ at, kind: 'forced' })) }]); } finally { Object.assign(PDFDict.prototype, had); }
    return c;
  };
  const few = await looks(200), many = await looks(800);
  check('around: 800 forms with one list between them cost about 4 times what 200 do', () => assert.ok(many < few * 6, `${few} looks into lists for 200 forms, ${many} for 800 (${(many / few).toFixed(1)} times)`));
}

// ---------- across ----------
if (part('across')) {
  const { d, f, ctx } = await newDoc();
  const H = 2400, p = d.addPage([595.28, H]);
  for (let y = H - 40, k = 1; y > 30; y -= 30, k++) p.drawText(`Line ${k}`, { x: 50, y, size: 11, font: f });
  // around the first cut (842 from the top): a link over two lines; around the second a field; a hidden note is no obstacle
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, H - 860, 300, H - 800], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com/') } }));
  const field = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('name'), F: 4, Rect: [50, H - 1650, 300, H - 1590], AP: { N: ctx.register(ctx.flateStream('0.7 g 0 0 250 60 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 250, 60] })) } }));
  const gone = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', F: 2, Rect: [0, 100, 500, 2300] }));
  p.node.set(N('Annots'), ctx.obj([link, field, gone])); d.catalog.set(N('AcroForm'), ctx.obj({ Fields: [field] }));
  const r = await split('across', await save(d), { paper: 'a4' });
  const parts = r.doc.getPages().map((q, i) => annotsOf(r.doc, i).filter((a) => a.lookup(N('Subtype')) !== N('Square')).map((a) => rectOf(a)).filter(([, y0, , y1]) => y0 < -0.5 || y1 > q.getHeight() + 0.5)).flat();
  same(parts, [], 'across: no link or field goes past the edge of its page');
  same([r.done[0].across, r.planned[0].cuts.map((c) => c.kind)], [0, ['blank', 'blank']], 'across: none counted, both cuts still in gaps');
  // a link as tall as a column of the page: not worth most of a sheet, so the cuts stay where they would be, and it is counted
  const w = await newDoc(), wp = w.d.addPage([595.28, H]); for (let y = H - 40; y > 30; y -= 16) wp.drawText('Column', { x: 50, y, size: 11, font: w.f });
  const plain = await split('across-column-0', await save(w.d), { paper: 'a4' });
  wp.node.set(N('Annots'), w.ctx.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [50, 300, 200, 1900], Border: [0, 0, 0] }]));
  const col = await split('across-column', await save(w.d), { paper: 'a4' });
  same([col.planned[0].cuts.map((c) => [c.at, c.annots]), col.done[0].across], [plain.planned[0].cuts.map((c) => [c.at, 1]), 1], 'across: a link over most of the page does not leave sheets half empty');
  // a mark 1,000 pt tall cannot be avoided: counted, and named at its cut
  p.node.lookup(N('Annots')).push(mark(ctx, [400, H - 1500, 440, H - 500]));
  const u = await split('across-one', await save(d), { paper: 'a4' });
  same([u.done[0].across, u.planned[0].cuts.map((c) => c.annots || 0)], [1, [0, 1, 0]], 'across: a mark taller than a page is counted, and its cut named');
  // the grid cuts at equal distances: it cannot avoid them, so it counts them
  const g = await PDFDocument.load(await save(d), { updateMetadata: false }), list = LP.gridPlan(L, g, { cols: 1, rows: 2, pages: [0], overlap: 0 });
  same((await LP.applyGrid(L, g, list)).across, 1, 'across: the grid counts the mark over its middle');
}

// ---------- labels ----------
if (part('labels')) {
  const pagesOf = async (sizes, nums) => { const { d, f } = await newDoc(); sizes.forEach((h, i) => { const p = d.addPage([595.28, h]); for (let y = h - 40; y > 30; y -= 60) p.drawText(`p${i}`, { x: 50, y, size: 11, font: f }); }); if (nums) d.catalog.set(N('PageLabels'), d.context.obj({ Nums: nums(d.context) })); return save(d); };
  const S = 800, T = 2400, cases = [
    ['roman then numbers', [S, S, T, S, S], () => [0, { S: 'r' }, 2, { S: 'D' }], ['i', 'ii', '1', '1-2', '1-3', '2', '3']],
    ['a prefix and a start', [T, S], () => [0, { S: 'D', P: PDFString.of('A-'), St: 5 }], ['A-5', 'A-5-2', 'A-5-3', 'A-6']],
    ['the last roman page', [S, T, S], () => [0, { S: 'R', St: 3 }, 2, { S: 'D', St: 10 }], ['III', 'IV', 'IV-2', 'IV-3', '10']],
    ['letters past z', [S, T, S], () => [0, { S: 'a', St: 26 }], ['z', 'aa', 'aa-2', 'aa-3', 'bb']],
    ['a cover without a label', [T, S, S], () => [0, { P: PDFString.of('') }, 1, { S: 'D' }], ['', '', '', '1', '2']],
    ['a name only', [T, S], () => [0, { P: PDFString.of('Cover') }, 1, { S: 'D' }], ['Cover', 'Cover-2', 'Cover-3', '1']],
    ['two long pages', [T, T], () => [0, { S: 'D' }], ['1', '1-2', '1-3', '2', '2-2', '2-3']],
  ];
  for (const [what, sizes, nums, want] of cases) {
    const bytes = await pagesOf(sizes, nums), r = await split('labels', bytes, { paper: 'a4' });
    same(await labels(r.bytes), want, `labels: ${what}`);
    // the grid, all long pages in three
    const doc = await PDFDocument.load(bytes, { updateMetadata: false }), long = sizes.map((h, i) => (h === T ? i : -1)).filter((i) => i >= 0);
    await LP.applyGrid(L, doc, LP.gridPlan(L, doc, { cols: 1, rows: 3, pages: long, overlap: 0 }));
    same(await labels(await doc.save()), want, `labels in a grid: ${what}`);
  }
  const none = await split('labels-none', await pagesOf([S, T], null), { paper: 'a4' });
  same([await labels(none.bytes), none.done.labels], [null, null], 'labels: a file without them gets none');
  // a tree with /Kids, a first range that does not start at page 0, and a loop back to itself
  const { d, f, ctx } = await newDoc(); for (const h of [S, T, S]) { const p = d.addPage([595.28, h]); for (let y = h - 40; y > 30; y -= 60) p.drawText('x', { x: 50, y, size: 11, font: f }); }
  const leaf = ctx.register(ctx.obj({ Nums: [1, { S: 'D', St: 7 }], Limits: [1, 1] })), root = ctx.register(ctx.obj({ Kids: [leaf] })); ctx.lookup(leaf).set(N('Kids'), ctx.obj([root]));
  d.catalog.set(N('PageLabels'), root);
  const k = await split('labels-tree', await save(d), { paper: 'a4' });
  same((await labels(k.bytes) || []).slice(1), ['7', '7-2', '7-3', '8'], 'labels: a tree of ranges');
  same(k.done.labels, { page: 2, label: '7' }, 'labels: said of the first cut page');
}

// ---------- turned ----------
// A page shown 400 × 1000 (visible box away from the origin): numbered lines upright as shown, a bar across, a mark with
// an appearance over a cut and one on the last piece, a link, a bookmark to a place 700 pt down
if (part('turned')) for (const turn of [0, 90, 180, 270]) {
  const { d, f, ctx } = await newDoc(), W = 400, H = 1000, side = turn % 180 !== 0, [x0, y0] = [30, 20], [bw, bh] = side ? [H, W] : [W, H];
  const p = d.addPage([bw + 60, bh + 50]); p.setCropBox(x0, y0, bw, bh); p.node.set(N('Rotate'), PDFNumber.of(turn));
  // (across, down) as shown -> the page's own units; dir: the text matrix that is upright as shown
  const own = { 0: (a, b) => [x0 + a, y0 + bh - b], 90: (a, b) => [x0 + b, y0 + a], 180: (a, b) => [x0 + bw - a, y0 + b], 270: (a, b) => [x0 + bw - b, y0 + bh - a] }[turn];
  const dir = { 0: '1 0 0 1', 90: '0 1 -1 0', 180: '-1 0 0 -1', 270: '0 -1 1 0' }[turn];
  const box = (a, b, w, h) => { const [px, py] = own(a, b), [qx, qy] = own(a + w, b + h); return [Math.min(px, qx), Math.min(py, qy), Math.max(px, qx), Math.max(py, qy)]; };
  const font = p.node.newFontDictionary('F1', f.ref).asString().slice(1);
  let body = ''; for (let k = 1; k <= 60; k++) body += `BT /${font} 10 Tf ${dir} ${own(40, k * 16).join(' ')} Tm (Line ${k} turned ${turn}) Tj ET\n`;
  const bar = box(300, 100, 20, 800); body += `0.1 0.3 0.8 rg ${bar[0]} ${bar[1]} ${bar[2] - bar[0]} ${bar[3] - bar[1]} re f\n`;
  p.node.set(N('Contents'), ctx.register(ctx.flateStream(body)));
  const to = own(0, 700), link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: box(200, 900, 60, 20), Dest: [p.ref, 'XYZ', ...to, 0] }));
  p.node.set(N('Annots'), ctx.obj([mark(ctx, box(330, 120, 40, 30)), mark(ctx, box(200, 800, 50, 20)), link]));
  const item = ctx.register(ctx.obj({ Title: PDFString.of('Lower'), Dest: [p.ref, side ? 'FitV' : 'FitH', side ? to[0] : to[1]] })), outlines = ctx.register(ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  ctx.lookup(item).set(N('Parent'), outlines); d.catalog.set(N('Outlines'), outlines);
  const bytes = await save(d), cuts = [296, 588, 876], r = await split(`turned-${turn}`, bytes, { paper: 'custom', customHeight: 300 }, cuts);
  same([r.done.length, r.doc.getPageCount()], [1, 4], `turned ${turn}: cut into 4`);
  if (r.doc.getPageCount() !== 4) continue;
  check(`turned ${turn}: the pieces are the page's slices, pixel for pixel`, () => assert.equal(differing(r, 1, 1, [0, ...cuts, H]), 0));
  same([...pdftext(r.outFile).matchAll(/Line (\d+) turned/g)].map((m) => +m[1]), Array.from({ length: 60 }, (_, k) => k + 1), `turned ${turn}: every line once, in order`);
  same(annotsOf(r.doc, 2).length + annotsOf(r.doc, 0).length, 2, `turned ${turn}: the two marks on pieces 1 and 3`);
  const pageAt = (dest) => r.doc.getPages().findIndex((q) => q.ref === dest.get(0)), num = (dest, k) => dest.lookup(k).asNumber();
  const lk = annotsOf(r.doc, 3)[0].lookup(N('Dest')), bm = r.doc.catalog.lookup(N('Outlines')).lookup(N('First')).lookup(N('Dest'));
  // 700 from the top is 112 below the top of the third slice (588): measured in the new page's own units
  const wantAt = { 0: 300 - 112, 90: 112, 180: 112, 270: 300 - 112 }[turn];
  same([pageAt(lk), pageAt(bm), num(lk, side ? 2 : 3), num(bm, 2)], [2, 2, wantAt, wantAt], `turned ${turn}: a link and a bookmark to 700 pt down`);
}
if (part('turned')) { // long in its own units but shown lying on its side: kept whole, with the reason; an A4 sheet set crosswise the same
  const { d } = await newDoc(); d.addPage([595.28, 3000]).node.set(N('Rotate'), PDFNumber.of(270));
  const r = await split('lying', await save(d), { paper: 'a4' });
  same([r.done.length, r.planned[0].setup.reason], [0, 'rotated'], 'turned: a page shown wide is kept, reason rotated');
}

// ---------- mixed ----------
// lines of two columns from the top and the bottom by turns, so neighbouring lines in the instructions are never on the
// same piece; each inside its own q … Q with a clip, as printers write them, a drawing between every tenth
if (part('mixed')) {
  const make = async (h, step) => {
    const { d, f, ctx } = await newDoc(), p = d.addPage([400, h]), font = p.node.newFontDictionary('F1', f.ref).asString().slice(1), ys = []; let body = '';
    for (let y = h - 20; y > 20; y -= step) ys.push(y);
    const at = (y, k) => `q 0 0 400 ${h} re W n /Span <</MCID ${k}>> BDC BT /${font} 9 Tf 20 ${y} Td (Mixed ${k}) Tj ET EMC Q\n`;
    for (let i = 0, j = ys.length - 1; i <= j; i++, j--) { body += at(ys[i], i + 1); if (j > i) body += at(ys[j], j + 1); if (i % 10 === 0) body += `0.8 0.8 0.${i % 9} rg 200 ${ys[i]} 100 6 re f 0 g\n`; }
    p.node.set(N('Contents'), ctx.register(ctx.stream(body)));
    return { bytes: await save(d), lines: ys.length, body: body.length };
  };
  const m = await make(6000, 12), cuts = Array.from({ length: 19 }, (_, i) => (i + 1) * 300 - 1), r = await split('mixed', m.bytes, { paper: 'custom', customHeight: 300 }, cuts);
  const held = pieces(r.outFile, 'Mixed \\d+');
  same(held.map((g) => g.held.filter((w) => !g.shown.includes(w))).flat(), [], 'mixed: no piece holds another piece\'s lines');
  same(held.flatMap((g) => g.shown).length, m.lines, `mixed: all ${m.lines} lines, each on one piece`);
  check('mixed: the pieces are the page\'s slices, pixel for pixel', () => assert.equal(differing(r, 1, 1, [0, ...cuts, 6000]), 0));
  // lines in mixed order, one instruction group each: the file stays smaller than four times the page's own, both with
  // compressed instructions, with 6, 20 and 80 pieces
  for (const [many, count] of [[6, 480], [20, 1000], [80, 4000]]) {
    const { d, f, ctx } = await newDoc(), h = many * 300, q = d.addPage([300, h]), rows = Math.ceil(count / 5); let step = 7919; while (rows % step === 0) step++;
    q.node.set(N('Resources'), ctx.obj({ Font: { F: f.ref } }));
    q.node.set(N('Contents'), ctx.register(ctx.flateStream(Array.from({ length: count }, (_, i) => { const at = (i * step) % count; return `BT /F 9 Tf ${10 + (at % 5) * 50} ${(h - 20 - Math.floor(at / 5) * ((h - 30) / rows)).toFixed(1)} Td (w${at}) Tj ET\n`; }).join(''))));
    const bytes = await save(d), s = await split(`mixed-${many}`, bytes, { paper: 'custom', customHeight: 300 }, Array.from({ length: many - 1 }, (_, i) => (i + 1) * 300));
    check(`mixed: ${count} lines on ${many} pieces, the size of the file`, () => assert.ok(s.bytes.length < bytes.length * 4, `${s.bytes.length} bytes from ${bytes.length} (${(s.bytes.length / bytes.length).toFixed(1)} times)`));
    if (process.env.SHOW) console.log(`mixed: ${count} lines, ${many} pieces: ${bytes.length} -> ${s.bytes.length} bytes`);
  }
  const raw = r.doc.getPages().reduce((t, p) => t + LP.pageBytes(L, r.doc.context, p.node).length, 0);
  check('mixed: the instructions of all pieces together stay near the page\'s own', () => assert.ok(raw < m.body * 3, `${raw} bytes from ${m.body} (${(raw / m.body).toFixed(1)} times)`));
  check('mixed: counted steps, up to the total', () => { assert.ok(r.ticks.length > 20 && r.ticks.every(([i, k, t], x) => i === 0 && k <= t && (!x || k >= r.ticks[x - 1][1]))); const [, k, t] = r.ticks[r.ticks.length - 1]; assert.equal(k, t); });
}

if (part('mixed')) { // the whole page in one form, each line in a group of its own, as programs that save a page as one form write it
  const { d, f, ctx } = await newDoc(), H = 6000, p = d.addPage([400, H]); let body = '', lines = 0;
  for (let y = H - 20; y > 20; y -= 12) body += `q 0 0 400 ${H} re W n BT /F1 9 Tf 20 ${y} Td (Held ${++lines}) Tj ET Q\n`;
  const X = ctx.register(ctx.flateStream(body + '0.8 0.3 0.2 rg 200 40 60 5900 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, H], Resources: { Font: { F1: f.ref } } }));
  p.node.set(N('Resources'), ctx.obj({ XObject: { X } })); p.node.set(N('Contents'), ctx.register(ctx.flateStream('/X Do')));
  const bytes = await save(d), cuts = Array.from({ length: 19 }, (_, i) => (i + 1) * 300 - 1), r = await split('one-form', bytes, { paper: 'custom', customHeight: 300 }, cuts), held = pieces(r.outFile, 'Held \\d+');
  same([held.flatMap((g) => g.held.filter((w) => !g.shown.includes(w))), new Set(held.flatMap((g) => g.shown)).size], [[], lines], 'one form: each piece holds the lines it shows, none is lost');
  check('one form: the pieces are the page\'s slices, pixel for pixel', () => assert.equal(differing(r, 1, 1, [0, ...cuts, H]), 0));
  check('one form: the size of the file', () => assert.ok(r.bytes.length < bytes.length * 4, `${r.bytes.length} bytes from ${bytes.length} (${(r.bytes.length / bytes.length).toFixed(1)} times)`));
  const doc = await PDFDocument.load(bytes, { updateMetadata: false }), write = doc.context.flateStream; let since = 0, most = 0, sum = 0; const steps = [];
  doc.context.flateStream = function (...a) { since += a[0].length; sum += a[0].length; return write.apply(this, a); };
  LP.apply(L, doc, [{ ...r.planned[0], cuts: cuts.map((at) => ({ at, kind: 'forced' })) }], (i, k, total) => { most = Math.max(most, since); since = 0; steps.push([k, total]); });
  check('one form: the work is spread over the counted steps, up to the total', () => { assert.ok(most < sum / 5, `${most} of ${sum} bytes written in one step`); assert.ok(steps.every(([k, t], i) => k === i + 1 && t === steps.length), JSON.stringify(steps.slice(0, 5))); });
}

// ---------- through ----------
// cuts through lines of text, on the page and in a form: every piece shows its part, the text belongs to one piece for a
// program that follows ActualText, and a piece holds only the lines it shows a part of; a slanted line on its own piece
if (part('through')) {
  const { d, f, ctx } = await newDoc(), p = d.addPage([400, 1200]), font = p.node.newFontDictionary('F1', f.ref).asString().slice(1), res = p.node.Resources();
  const lines = (word, x) => { let t = ''; for (let y = 1190, k = 1; y > 5; y -= 9, k++) t += `BT /${font} 11 Tf ${x} ${y} Td (${word}${k}) Tj ET\n`; return t; };
  res.set(N('XObject'), ctx.obj({ Fx: ctx.register(ctx.flateStream(lines('Form', 150), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 1200], Resources: res })) }));
  p.node.set(N('Contents'), ctx.register(ctx.flateStream(`${lines('Page', 20)}/Fx Do\nBT /${font} 30 Tf 0.7 0.7 -0.7 0.7 280 700 Tm (Slant1) Tj ET\n`)));
  const cuts = [298, 595, 890, 1186], r = await split('through', await save(d), { paper: 'custom', customHeight: 300 }, cuts), got = pieces(r.outFile, '(?:Page|Form|Slant)\\d+');
  check('through: the pieces are the page\'s slices, pixel for pixel', () => assert.equal(differing(r, 1, 1, [0, ...cuts, 1200]), 0));
  const near = (w, j) => { const at = 10 + 9 * (+w.slice(4) - 1), a = j ? cuts[j - 1] : 0, b = cuts[j] || 1200; return /^Slant/.test(w) ? j === 1 : at > a - 14 && at < b + 14; };
  same(got.map((g, j) => g.held.filter((w) => !near(w, j))), [[], [], [], [], []], 'through: a piece holds the lines it shows');
  const words = [...pdftext(r.outFile).matchAll(/(Page|Form)\d+/g)].map((m) => m[0]);
  same([words.length, new Set(words).size], [264, 264], 'through: pdftotext reads every line once');
}

// ---------- worker ----------
// src/long-page-worker.js in Node: the same places and the same bytes as the functions called here, its counted messages
// and its words for what it cannot do
if (part('worker')) {
  const hooks = registerHooks({ resolve: (s, c, next) => next(s === '../vendor/pdf-lib.esm.min.js' ? pathToFileURL(path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.min.js')).href : s, c) });
  const said = [], had = globalThis.self; let id = 0; globalThis.self = { postMessage: (m) => said.push(m) };
  await import(pathToFileURL(path.join(HERE, '../src/long-page-worker.js')).href); hooks.deregister();
  const ask = async (job) => { const mine = ++id; globalThis.self.onmessage({ data: { id: mine, job } }); while (!said.some((m) => m.id === mine && !m.progress)) await new Promise((ok) => setImmediate(ok)); return { answer: said.find((m) => m.id === mine && !m.progress), steps: said.filter((m) => m.id === mine && m.progress).map((m) => m.progress) }; };
  const { d, f, ctx } = await newDoc(), p = d.addPage([595.28, 2400]); for (let y = 2360, k = 1; y > 30; y -= 16) p.drawText(`Line ${k++}`, { x: 50, y, size: 11, font: f });
  p.node.set(N('Annots'), ctx.obj([mark(ctx, [300, 1500, 330, 1530])]));
  const bytes = await save(d), file = new File([bytes], 'a.pdf'), here = await split('worker', bytes, { paper: 'a4' });
  const facts = (await ask({ what: 'facts', file, key: 1, index: 0 })).answer.facts;
  same(facts, structuredClone(LP.pageFacts(L, d, 0)), 'worker: the same places as read here');
  const plan = structuredClone(here.planned.map(({ index, setup, cuts }) => ({ index, setup, cuts }))), two = [await ask({ what: 'split', file, key: 1, plan }), await ask({ what: 'split', file, key: 1, plan })];
  for (const [k, { answer, steps }] of two.entries()) {
    check(`worker: the same file as made here (run ${k + 1})`, () => assert.ok(answer.split && Buffer.from(answer.split.bytes).equals(here.bytes)));
    same([answer.split.done, answer.split.labels, answer.split.pages], [structuredClone([...here.done]), null, 3], `worker: the same account of it (run ${k + 1})`);
    check(`worker: counted steps, then the writing (run ${k + 1})`, () => { const c = steps.filter((s) => s.total); assert.ok(c.length >= 2 && c.every((s) => s.index === 0 && s.done >= 1 && s.done <= s.total) && c[c.length - 1].done === c[0].total); assert.deepEqual(steps[steps.length - 1], { writing: 3 }); });
  }
  const code = async (job) => { const e = (await ask(job)).answer.error; return e && e.code; };
  same(await code({ what: 'facts', file: { arrayBuffer: async () => { throw new Error('gone'); } }, key: 2, index: 0 }), 'unreadable', 'worker: a file that is gone');
  same(await code({ what: 'facts', file: new File(['not a pdf'], 'b.pdf'), key: 3, index: 0 }), 'failed', 'worker: not a PDF');
  same((await ask({ what: 'facts', file, key: 1, index: 0 })).answer.facts.annots.length, 1, 'worker: the next file after a refusal');
  globalThis.self = had;
}

// ---------- outside ----------
if (part('outside')) {
  const { d, f, ctx } = await newDoc(), p = d.addPage([595.28, 2000]); p.setCropBox(148, 0, 300, 2000);
  for (let y = 1960, k = 1; y > 30; y -= 16) p.drawText(`Line ${k++}`, { x: 160, y, size: 11, font: f });
  const pop = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [460, 1700, 560, 1740] })), note = mark(ctx, [468, 1750, 498, 1780], { Popup: pop }); ctx.lookup(pop).set(N('Parent'), note);
  p.node.set(N('Annots'), ctx.obj([note, pop, mark(ctx, [300, 1500, 330, 1530])]));
  const r = await split('outside', await save(d), { paper: 'a4', noEnlarge: true });
  const pic = draw(r.outFile, 1); let ink = 0, red = 0;
  for (let y = 0; y < pic.h; y++) for (let x = 0; x < pic.w; x++) { const i = (y * pic.w + x) * 3, v = 255 - Math.min(pic.px[i], pic.px[i + 1], pic.px[i + 2]); if (x < 147 || x > 449) ink += v; else if (pic.px[i] > 200 && pic.px[i + 1] < 90) red++; }
  same(ink, 0, 'outside: the margins of the sheet stay white');
  yes(red > 500, 'outside: the mark inside the visible part is still drawn');
  same([r.done[0].outside, annotsOf(r.doc, 0).map((a) => (a.lookup(N('F')) ? a.lookup(N('F')).asNumber() & 2 : 0))], [1, [2, 2, 0]], 'outside: one counted; it and its pop-up are hidden, the other is not');
  // links: one past the side of the visible part, one over a cut, one inside; the note beside them keeps its size
  const q = await newDoc(), w = q.d.addPage([595.28, 2000]); w.setCropBox(148, 0, 300, 2000);
  const link = (rect, more = {}) => q.ctx.register(q.ctx.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: rect, ...more }));
  w.node.set(N('Contents'), q.ctx.register(q.ctx.flateStream('0.5 g 148 20 300 1960 re f')));
  w.node.set(N('Annots'), q.ctx.obj([link([100, 1900, 200, 1920], { QuadPoints: [100, 1920, 200, 1920, 100, 1900, 200, 1900] }), link([160, 1500, 200, 1520]), link([160, 1100, 200, 1240]), mark(q.ctx, [160, 1130, 190, 1250])]));
  const s = await split('outside-links', await save(q.d), { paper: 'custom', customHeight: 400 }, [400, 800, 1200, 1600]), was = (i) => annotsOf(s.doc, i).map((a) => rectOf(a).map(Math.round));
  same([was(0), was(1), was(2)], [[[0, 300, 52, 320]], [[12, 300, 52, 320]], [[12, 300, 52, 400], [12, 330, 42, 450]]], 'outside: a link ends where its piece does, a note does not');
  same(annotsOf(s.doc, 0)[0].lookup(N('QuadPoints')).asArray().map((v) => Math.round(v.asNumber())), [0, 320, 52, 320, 0, 300, 52, 300], 'outside: the areas of a link too');
}

// ---------- left ----------
if (part('left')) {
  const { d, ctx, f } = await newDoc(), p = d.addPage([595.28, 2000]); for (let y = 1960, k = 1; y > 30; y -= 16) p.drawText(`Line ${k++}`, { x: 50, y, size: 11, font: f });
  const thumb = ctx.register(ctx.flateStream(new Uint8Array(12), { Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  p.node.set(N('Thumb'), thumb); p.node.set(N('PieceInfo'), ctx.obj({ App: { LastModified: PDFString.of('D:20260101'), Private: { Text: PDFString.of('Line 1 Line 90 whole') } } })); p.node.set(N('VP'), ctx.obj([{ BBox: [0, 0, 595, 2000] }]));
  const bytes = await save(d), r = await split('left', bytes, { paper: 'a4' });
  same(r.doc.getPages().map((q) => ['Thumb', 'PieceInfo', 'VP'].filter((k) => q.node.has(N(k)))), [[], [], []], 'left: none of the three on a piece');
  same(r.done[0].left, { thumb: true, scale: true, app: true }, 'left: said which');
  const g = await PDFDocument.load(bytes, { updateMetadata: false }), out = await LP.applyGrid(L, g, LP.gridPlan(L, g, { cols: 2, rows: 1, pages: [0], overlap: 0 }));
  same([g.getPages().filter((q) => q.node.has(N('Thumb'))).length, out.thumbs], [0, 1], 'left: the grid takes the small picture away too');
}

// ---------- too much ----------
if (part('too-much')) { // a form of ten forms of ten … : a small file and an endless page, refused with its page, not walked to the end
  const { d, ctx } = await newDoc(), p = d.addPage([595.28, 2000]); let inner = ctx.register(ctx.flateStream('n '.repeat(1000), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
  for (let k = 0; k < 8; k++) inner = ctx.register(ctx.flateStream('/X Do '.repeat(10), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { X: inner } } }));
  p.node.Resources().set(N('XObject'), ctx.obj({ X: inner })); p.node.set(N('Contents'), ctx.register(ctx.flateStream('/X Do')));
  let e = null; try { if (LP.pageFacts) LP.pageFacts(L, d, 0); } catch (x) { e = x; }
  same([e && e.code, e && e.info.limit], ['steps', LP.READ_MAX], 'too much: refused at the limit');
}

// ---------- example ----------
// the example on the page: made here and read back by Poppler, PDF.js and pieces.py, its list must be the page's
if (part('example')) {
  const { makeExample, exampleLines, exampleOnPage, NAME } = await import('./long-page-example.mjs');
  const r = await split('example', await makeExample(L), { paper: 'a4', noEnlarge: true }), pageOf = (dest) => r.doc.getPages().findIndex((q) => q.ref === dest.get(0)) + 1;
  const lines = r.doc.getPages().map((_, i) => [...pdftext(r.outFile, i + 1).matchAll(/Line (\d+) of the trip/g)].map((m) => +m[1]));
  const want = exampleLines({ name: NAME.replace('.pdf', '-a4.pdf'), pages: r.doc.getPageCount(), labels: await labels(r.bytes), lines, cuts: r.planned[0].cuts.map((c) => Math.round(LP.ptToMm(c.at))), pictures: pieces(r.outFile, 'x').map((g) => g.pictures),
    bookmark: pageOf(r.doc.catalog.lookup(N('Outlines')).lookup(N('First')).lookup(N('Dest'))), link: r.doc.getPages().findIndex((_, i) => annotsOf(r.doc, i).length) + 1 });
  if (process.env.SHOW) console.log(want.map((l) => '- ' + l).join('\n'), r.planned[0].cuts.map((c) => LP.ptToMm(c.at).toFixed(2)));
  same(lines.map((a) => a.every((x, i) => !i || x === a[i - 1] + 1)), lines.map(() => true), 'example: the lines of each page follow each other');
  same([r.done[0].across, r.planned[0].cuts.map((c) => c.kind)], [0, ['blank', 'blank']], 'example: both cuts in gaps, no link cut');
  same(exampleOnPage(), want, 'example: the list on the page is what came out');
}

// ---------- words ----------
if (part('words')) {
  const c = LP.planCuts({ height: 2000, piece: 842, diffs: Uint8Array.from({ length: 1999 }, (_, i) => (i === 699 ? 40 : 200)), rows: 2000, rpu: 1, texts: [{ lo: 0, hi: 2000 }] })[0];
  same([c.kind, c.at], ['forced', 700], 'words: with no gap the cut is at the row that changes least, here 142 pt above the page height');
  const { UI } = await import(pathToFileURL(path.join(HERE, '../tools.mjs')).href);
  yes(UI.en.lpForced && /changes least/.test(UI.en.lpForced) && !/exactly at the page height/.test(UI.en.lpForced), 'words: the page says so');
}

if (process.env.KEEP) fs.cpSync(TMP, process.env.KEEP, { recursive: true });
fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) { console.log(`long-page-pieces: ${fails.length} of ${n} failing\n- ` + fails.join('\n- ')); process.exit(1); }
console.log(`long-page-pieces: ${n} checks passed`);
