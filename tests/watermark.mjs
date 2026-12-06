// Node-only checks of src/pdf-stamp.js (the Watermark PDF engine), with generated files and Poppler as an outside
// reader: the watermark comes out of pdftotext as the words typed, is text (no image added), sits in the middle of
// each page as a reader shows it (pdftoppm applies /Rotate) and runs the way asked; the rest of the file stays:
// page count, sizes, /Rotate, the original words, notes, form values, bookmarks, document information (same keys,
// same values); a small file grows by at most 5 KB and a 300-page one by at most 10 %; only the chosen pages change;
// characters outside the font are refused.
// Run: node tests/watermark.mjs   (PDF_LIB=<path to pdf-lib.esm.js> when node_modules is elsewhere). Needs Poppler.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const W = await import(pathToFileURL(path.join(HERE, '../src/pdf-stamp.js')).href);
const { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFString, PDFDict, PDFArray, degrees } = L;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wm-'));
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
let n = 0; const fails = [];
const ok = (cond, what) => { n++; if (!cond) fails.push(what); };

// ---------- test files ----------
async function textDoc(pages, { sizes, info = true } = {}) {
  const d = await PDFDocument.create({ updateMetadata: false });
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = d.addPage(sizes ? sizes[i % sizes.length] : [595, 842]);
    p.drawText(`Original page ${i + 1} keepword${i + 1}`, { x: 30, y: p.getHeight() - 60, size: 14, font: f });
  }
  if (info) { d.setTitle('Quarterly report'); d.setAuthor('Test Author'); d.setSubject('Subject line'); d.setKeywords(['alpha', 'beta']); d.setCreator('Some editor'); d.setProducer('Some producer'); d.setCreationDate(new Date('2020-01-02T03:04:05Z')); }
  return d;
}
const files = {};
files.small = Buffer.from(await (await textDoc(3)).save());
files.long = Buffer.from(await (await textDoc(300, { info: false })).save());
{ // /Rotate on pages (0, 90, 180, 270, -90, 450), one inherited from the page tree, one with a CropBox off the origin
  const d = await textDoc(8, { sizes: [[400, 600]] });
  const ps = d.getPages();
  [0, 90, 180, 270, -90, 450].forEach((r, i) => ps[i].node.set(PDFName.of('Rotate'), PDFNumber.of(r)));
  d.catalog.Pages().set(PDFName.of('Rotate'), PDFNumber.of(90)); // page 7 has none of its own: it inherits 90
  ps[7].node.set(PDFName.of('CropBox'), d.context.obj([100, 300, 400, 600])); // page 8: the top right quarter-ish
  ps[7].node.set(PDFName.of('Rotate'), PDFNumber.of(0));
  files.rotated = Buffer.from(await d.save());
}
{ // notes, a filled form field, bookmarks; page 2 has no Resources of its own (inherited) and an array of contents;
  // page 3 has no contents at all and an XObject already named TgWm; page 1's content leaves a transform and a colour
  // set without restoring them (the watermark must not inherit them)
  const d = await textDoc(3, { sizes: [[500, 700]] });
  const ctx = d.context, ps = d.getPages();
  const form = d.getForm(); const tf = form.createTextField('name'); tf.setText('Filled value 42'); tf.addToPage(ps[0], { x: 40, y: 500, width: 200, height: 24 });
  for (const p of ps) { const a = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('A sticky note') })); const an = p.node.Annots(); if (an) an.push(a); else p.node.set(PDFName.of('Annots'), ctx.obj([a])); }
  const outline = ctx.nextRef(), o1 = ctx.nextRef(), o2 = ctx.nextRef();
  ctx.assign(o1, ctx.obj({ Title: PDFString.of('Chapter 1'), Parent: outline, Next: o2, Dest: [ps[0].ref, PDFName.of('Fit')] }));
  ctx.assign(o2, ctx.obj({ Title: PDFString.of('Chapter 2'), Parent: outline, Prev: o1, Dest: [ps[1].ref, PDFName.of('Fit')] }));
  ctx.assign(outline, ctx.obj({ Type: 'Outlines', First: o1, Last: o2, Count: 2 }));
  d.catalog.set(PDFName.of('Outlines'), outline);
  const unbalanced = ctx.register(ctx.flateStream('3 0 0 3 0 0 cm 1 0 0 rg 0 0 0 RG 9 w\n'));
  const c0 = ps[0].node.get(PDFName.of('Contents'));
  ps[0].node.set(PDFName.of('Contents'), ctx.obj([...(ctx.lookup(c0) instanceof PDFArray ? ctx.lookup(c0).asArray() : [c0]), unbalanced]));
  const res2 = ps[1].node.get(PDFName.of('Resources'));
  d.catalog.Pages().set(PDFName.of('Resources'), res2); ps[1].node.delete(PDFName.of('Resources'));
  ps[2].node.delete(PDFName.of('Contents'));
  const dummy = ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
  const r3 = ctx.lookup(ps[2].node.get(PDFName.of('Resources')), PDFDict); r3.set(PDFName.of('XObject'), ctx.obj({ TgWm: dummy }));
  files.form = Buffer.from(await d.save());
}

// ---------- readers ----------
const write = (name, buf) => { const f = path.join(TMP, name); fs.writeFileSync(f, buf); return f; };
const perPageText = (f, pages) => Array.from({ length: pages }, (_, i) => sh('pdftotext', ['-layout', '-f', String(i + 1), '-l', String(i + 1), f, '-']));
const words = (t) => { const c = new Map(); for (const w of t.split(/\s+/).filter(Boolean)) c.set(w, (c.get(w) || 0) + 1); return c; };
const imageCount = (f) => Math.max(0, sh('pdfimages', ['-list', f]).trim().split('\n').length - 2);
function renders(f, tag) {
  const pre = path.join(TMP, tag);
  sh('pdftoppm', ['-r', '24', '-gray', '-cropbox', f, pre]); // the crop box is what readers show (pdftoppm's default is the media box)
  return fs.readdirSync(TMP).filter((x) => x.startsWith(tag + '-') && x.endsWith('.pgm')).sort().map((x) => {
    const b = fs.readFileSync(path.join(TMP, x)); fs.rmSync(path.join(TMP, x));
    const [, w, h] = b.toString('latin1', 0, 40).split(/\s+/).map(Number);
    return { w, h, px: b.subarray(b.length - w * h) };
  });
}
// new ink on a shown page: { cx, cy } of its bounding box (0..1), slope sign ('up' rises to the right), count;
// darker by more than `thr`, and for the colour check, the mean darkness change
function ink(a, b, thr = 8) {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, x0 = b.w, x1 = -1, y0 = b.h, y1 = -1;
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
    if (a.px[y * b.w + x] - b.px[y * b.w + x] > thr) { n++; sx += x; sy += y; sxx += x * x; sxy += x * y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (!n) return { n: 0 };
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
  return { n, cx: (x0 + x1) / 2 / b.w, cy: (y0 + y1) / 2 / b.h, dir: Math.abs(slope) < 0.05 ? 'level' : slope < 0 ? 'up' : 'down', w: (x1 - x0) / b.w, h: (y1 - y0) / b.h };
}
async function facts(buf) {
  const d = await PDFDocument.load(buf, { updateMetadata: false });
  const ctx = d.context, ps = d.getPages();
  const info = ctx.lookupMaybe(ctx.trailerInfo.Info, PDFDict);
  const out = d.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  let field = null; try { field = d.getForm().getTextField('name').getText(); } catch { /* no form */ }
  return {
    pages: ps.length, sizes: ps.map((p) => `${p.getWidth()}x${p.getHeight()}`).join(' '), rot: ps.map((p) => p.getRotation().angle).join(' '),
    annots: ps.map((p) => (p.node.Annots() ? p.node.Annots().size() : 0)).join(' '), field, outline: out ? out.get(PDFName.of('Count'))?.toString() : null,
    info: info ? info.entries().map(([k, v]) => `${k.asString()}=${ctx.lookup(v).toString()}`).sort().join('\n') : '',
  };
}
async function stamp(buf, opts) {
  const d = await PDFDocument.load(buf, { updateMetadata: false });
  const font = await d.embedFont(StandardFonts.Helvetica);
  const r = await W.addWatermark(L, d, font, opts);
  return { buf: Buffer.from(await d.save({ updateFieldAppearances: false, addDefaultPage: false })), r };
}

// ---------- checks ----------
async function check(name, src, opts, expect) {
  const { buf, r } = await stamp(src, opts);
  const fi = write(name + '-in.pdf', src), fo = write(name + '-out.pdf', buf);
  const f0 = await facts(src), f1 = await facts(buf);
  for (const k of ['pages', 'sizes', 'rot', 'annots', 'field', 'outline', 'info']) ok(f0[k] === f1[k], `${name}: ${k} changed: ${f0[k]} -> ${f1[k]}`);
  ok(imageCount(fo) === imageCount(fi), `${name}: an image was added`);
  const t0 = perPageText(fi, f0.pages), t1 = perPageText(fo, f0.pages);
  const r0 = renders(fi, name + 'a'), r1 = renders(fo, name + 'b');
  const chosen = new Set(opts.pages || [...Array(f0.pages).keys()]);
  for (let i = 0; i < f0.pages; i++) {
    const w0 = words(t0[i]), w1 = words(t1[i]);
    for (const [w, c] of w0) ok((w1.get(w) || 0) >= c, `${name} p${i + 1}: original word "${w}" missing`);
    const added = [...w1].filter(([w, c]) => c > (w0.get(w) || 0));
    const want = opts.text.split(/\s+/);
    const m = ink(r0[i], r1[i]);
    if (!chosen.has(i)) { ok(!added.length && m.n === 0, `${name} p${i + 1}: not chosen but changed (${added}, ink ${m.n})`); continue; }
    ok(want.every((x) => added.some(([w]) => w === x)), `${name} p${i + 1}: watermark words not extracted (added: ${added.map(([w, c]) => w + '×' + c).join(' ')})`);
    ok(added.every(([w]) => want.includes(w)), `${name} p${i + 1}: other words added: ${added.map(([w]) => w).join(' ')}`);
    ok(m.n > 0, `${name} p${i + 1}: no new ink`);
    if (expect.center) ok(Math.abs(m.cx - 0.5) < 0.06 && Math.abs(m.cy - 0.5) < 0.06, `${name} p${i + 1}: not in the middle (${m.cx?.toFixed(3)}, ${m.cy?.toFixed(3)})`);
    if (expect.dir) ok(m.dir === expect.dir, `${name} p${i + 1}: runs ${m.dir}, want ${expect.dir}`);
    if (expect.inside) ok(m.w <= 0.9 + 0.02 && m.h <= 0.9 + 0.02, `${name} p${i + 1}: watermark spans ${m.w?.toFixed(2)} x ${m.h?.toFixed(2)} of the page (cut off?)`);
    if (expect.cover) ok(m.w > 0.9 && m.h > 0.9, `${name} p${i + 1}: repeated watermark covers only ${m.w?.toFixed(2)} x ${m.h?.toFixed(2)}`);
  }
  if (expect.maxGrow != null) ok(buf.length - src.length <= expect.maxGrow, `${name}: grew by ${buf.length - src.length} bytes (limit ${expect.maxGrow})`);
  if (expect.maxRatio != null) ok(buf.length / src.length <= expect.maxRatio, `${name}: ratio ${(buf.length / src.length).toFixed(3)} (limit ${expect.maxRatio})`);
  return { buf, r, grow: buf.length - src.length };
}

const lines = [];
const base = { text: 'CONFIDENTIAL', size: 'medium', opacity: 0.3, angle: 'diagonal', layout: 'center' };
{ const x = await check('small', files.small, base, { center: true, dir: 'up', inside: true, maxGrow: 5120 }); lines.push(`small 3 pages: +${x.grow} bytes, ${x.r.groups} placement`); }
{ const x = await check('level', files.small, { ...base, angle: 'horizontal', size: 'large' }, { center: true, dir: 'level', inside: true, maxGrow: 5120 }); lines.push(`level, large: +${x.grow} bytes`); }
{ const x = await check('tile', files.small, { ...base, text: 'DRAFT', layout: 'tile' }, { cover: true, maxGrow: 5120 }); lines.push(`repeated: +${x.grow} bytes, ${x.r.copies} copies`); }
{ const x = await check('rotated', files.rotated, { ...base, text: 'DRAFT' }, { center: true, dir: 'up', inside: true, maxGrow: 5120 }); lines.push(`rotated (0, 90, 180, 270, -90, 450, inherited 90, cropped): +${x.grow} bytes, ${x.r.groups} placements`); }
{ const x = await check('rotated-level', files.rotated, { ...base, text: 'DRAFT', angle: 'horizontal' }, { center: true, dir: 'level', inside: true }); lines.push('rotated, level: ok'); }
{ const x = await check('range', files.small, { ...base, text: 'Brouillon Café', pages: [1] }, { center: true, dir: 'up', inside: true }); lines.push(`pages 2 only, accented text: +${x.grow} bytes`); }
{ const x = await check('form', files.form, { ...base, text: 'DRAFT' }, { center: true, dir: 'up', inside: true, maxGrow: 5120 }); lines.push(`notes, form, bookmarks, inherited resources, no contents, name taken, unbalanced state: +${x.grow} bytes`);
  // the XObject that already had the name stays, the watermark gets another name
  const d = await PDFDocument.load(x.buf); const xo = d.context.lookup(d.getPage(2).node.Resources().get(PDFName.of('XObject')), PDFDict);
  ok(xo.has(PDFName.of('TgWm')) && xo.has(PDFName.of('TgWm1')), 'form: existing XObject name kept, watermark under TgWm1: ' + xo.keys().map(String).join(' '));
  // the watermark is drawn in its own colour: on page 1 (whose content leaves red fill and a 3x transform), the new
  // ink is grey, not red, and the same size as on page 2
  const r1 = renders(write('form-out2.pdf', x.buf), 'formc'); const r0 = renders(write('form-in2.pdf', files.form), 'formd');
  const a = ink(r0[0], r1[0]), b = ink(r0[1], r1[1]);
  ok(Math.abs(a.w - b.w) < 0.03 && Math.abs(a.h - b.h) < 0.03, `form: page 1 watermark ${a.w?.toFixed(2)}x${a.h?.toFixed(2)} vs page 2 ${b.w?.toFixed(2)}x${b.h?.toFixed(2)} (left-over transform?)`);
}
{ const x = await check('long', files.long, { ...base, text: 'DRAFT' }, { maxRatio: 1.10 }); lines.push(`300 pages: ${files.long.length} -> ${x.buf.length} bytes (${(x.buf.length / files.long.length).toFixed(3)}), ${x.r.groups} placement`); }
{ // characters outside the font: named, and the engine refuses them too
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  ok(JSON.stringify(W.unsupported(f, '비밀문서 DRAFT 비')) === JSON.stringify(['비', '밀', '문', '서']), 'unsupported: Korean letters named once each: ' + W.unsupported(f, '비밀문서 DRAFT 비'));
  ok(W.unsupported(f, 'Café Über € “quotes” – 50%').length === 0, 'unsupported: Windows-1252 letters accepted: ' + W.unsupported(f, 'Café Über € “quotes” – 50%'));
  ok(W.unsupported(f, 'Ωμέγα Привет').length === 11, 'unsupported: Greek and Cyrillic refused, each letter once: ' + W.unsupported(f, 'Ωμέγα Привет').join(''));
  ok(W.normalizeText(' A\u2003B\tC\u2028D\u00a0E\u3000F\n ') === 'A B C D E F', 'normalizeText: every kind of white space -> one space, ends trimmed: ' + JSON.stringify(W.normalizeText(' A\u2003B\tC\u2028D\u00a0E\u3000F\n ')));
  ok(W.unsupported(f, W.normalizeText('DRAFT\u2003\u2028COPY')).length === 0, 'unsupported: normalized white space is writable');
  ok(JSON.stringify(W.unsupported(f, 'DR\u200bAFT\u2003')) === JSON.stringify(['\u200b', '\u2003']), 'unsupported: white space is no longer skipped (zero-width and em space named): ' + JSON.stringify(W.unsupported(f, 'DR\u200bAFT\u2003')));
  ok(W.charName('\u200b') === 'U+200B' && W.charName('비') === '비', 'charName');
  { const d2 = await PDFDocument.create(); d2.addPage(); const f2 = await d2.embedFont(StandardFonts.Helvetica); let err = null; try { await W.addWatermark(L, d2, f2, { ...base, text: 'A\u2003B\tC' }); await d2.save(); } catch (e) { err = e; } ok(!err, 'addWatermark writes text with em space and tab: ' + err); }
  let threw = false; try { await W.addWatermark(L, d, f, { ...base, text: '대외비' }); } catch { threw = true; }
  ok(threw, 'addWatermark refuses text the font cannot write');
  lines.push('characters: Korean, Greek, Cyrillic refused by name; Windows-1252 accepted');
}
{ // geometry: on screen the text runs along the shown page's diagonal (a 400 x 600 page turned 90° shows 600 x 400),
  // the same size for the same shown shape, and as large as fits inside 65 % of the shown width and height (Medium)
  const m = { w: 3, top: 0.7, bot: 0.2 };
  const seen = [0, 90, 180, 270].map((rot) => { const p = W.placements([0, 0, 400, 600], rot, m, {}); const [sw, shh] = rot % 180 ? [600, 400] : [400, 600]; const shown = ((p.phi * 180 / Math.PI - rot) % 360 + 360) % 360, t = shown * Math.PI / 180;
    return { pt: p.pt, shown, want: Math.atan2(shh, sw) * 180 / Math.PI, fit: Math.max((p.pt * (m.w * Math.cos(t) + 0.9 * Math.sin(t))) / sw, (p.pt * (m.w * Math.sin(t) + 0.9 * Math.cos(t))) / shh) }; });
  ok(seen.every((s) => Math.abs(s.shown - s.want) < 1e-6 && Math.abs(s.fit - 0.65) < 1e-9) && Math.abs(seen[0].pt - seen[2].pt) < 1e-6 && Math.abs(seen[1].pt - seen[3].pt) < 1e-6, 'placements: shown angle and size per rotation: ' + JSON.stringify(seen));
  ok(W.normRotate(450) === 90 && W.normRotate(-90) === 270 && W.normRotate(45) === 0, 'normRotate');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`\n${n} assertions, ${fails.length} failing`);
if (fails.length) { console.log(fails.slice(0, 30).join('\n')); process.exit(1); }
