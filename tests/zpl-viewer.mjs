// ZPL Viewer in Node: the engine (src/zpl-engine.js, src/zpl-barcodes.js) on the made-up files of
// research/zpl-viewer/make-samples.mjs against what each was written to hold (expected.json: labels, note codes), the
// dots of shapes and pictures counted against numbers worked out from their commands (not read back from the engine),
// turning, the whole label turned, the PNG and PDF it writes, its limits, and the barcodes: the dots drawn now are those
// another project's decoder read (research/zpl-viewer/decode.csv, SHA-256 of the dots) and the QR modules those of
// another encoder (research/zpl-viewer/qr-compare.csv). Text is drawn with the box font of the engine (no font in Node).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const E = await import(pathToFileURL(path.join(ROOT, 'src/zpl-engine.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
const { linear } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
const BC = await import(pathToFileURL(path.join(ROOT, 'research/zpl-viewer/barcode-cases.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const said = [];
const deps = { inflate: (b, cap) => E.inflateCapped(fflate, b, cap) };
const drawAll = (text, opts = { dpmm: 8, width: 812, height: 1218 }) => { const s = E.session(E.parseZpl(text), deps); return Array.from({ length: s.count }, (_, i) => s.render(i, opts)); };
const refused = (f) => { try { f(); return null; } catch (e) { if (e instanceof E.ZplError) return e; throw e; } };
// dark dots of a label inside x0..x1-1, y0..y1-1
const dark = (l, x0, y0, x1, y1) => { let c = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (l.bits[y * l.width + x]) c++; return c; };
const at = (l, x, y) => l.bits[y * l.width + x];

const DEV = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-zpl-'));
execFileSync(process.execPath, [path.join(ROOT, 'research/zpl-viewer/make-samples.mjs'), DEV, '--heavy']);
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const read = (f) => { const b = fs.readFileSync(path.join(DEV, f)); try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return b.toString('latin1'); } };

{ // every made-up file: its labels and the codes of its notes, or its refusal
  for (const [f, x] of Object.entries(EXP)) {
    if (x.error) { const e = refused(() => drawAll(read(f))); eq(e && e.code, x.error, `${f}: refused as ${x.error}`); continue; }
    const labels = drawAll(read(f));
    eq(labels.length, x.labels, `${f}: labels`);
    eq([...new Set(labels.flatMap((l) => l.notes.map((nt) => nt.code)))].sort(), x.notes, `${f}: note codes`);
  }
  said.push(`${Object.keys(EXP).length} made-up files: labels and note codes as written`);
}
{ // notes name the command and its line
  const [l] = drawAll(read('s06-not-drawn.zpl'));
  const text = read('s06-not-drawn.zpl').split('\n');
  const lineOf = (s) => text.findIndex((t) => t.includes(s)) + 1;
  const u = l.notes.find((nt) => nt.code === 'unsupported');
  eq([u.cmd, u.line], ['^ZZ', lineOf('^ZZ1,2')], 'unsupported: ^ZZ with its line');
  const b = l.notes.filter((nt) => nt.code === 'barcode').map((nt) => [nt.cmd, nt.line]);
  eq(b, [['^B7', lineOf('^B7N')], ['^BE', lineOf('^BEN')]], 'barcodes not drawn: their commands and lines');
  eq(l.notes.find((nt) => nt.code === 'quantity').n, 3, '^PQ3: 3 copies said');
  eq(l.notes.find((nt) => nt.code === 'no-effect').cmd, '^MM', '^MM outside the label: no effect on the picture');
}
{ // shapes: dots counted against the numbers of their commands (^LH20,20 moves every field)
  const [l] = drawAll(read('s02-shapes.zpl'));
  eq(dark(l, 20, 20, 220, 120), 200 * 100 - 190 * 90, '^GB200,100,5: its frame of 5 dots');
  eq(dark(l, 15, 15, 225, 125), 200 * 100 - 190 * 90, '^GB200,100,5: nothing outside it');
  ok(at(l, 20, 20) && at(l, 24, 24) && !at(l, 25, 25), '^GB200,100,5: thickness 5 inward from the corner');
  eq(dark(l, 20, 320, 420, 420), 400 * 100 - 300 * 60, '^GB400,100,100 then ^FR ^GB300,60,60: the inner box white');
  ok(!at(l, 70, 340) && at(l, 69, 340) && at(l, 70, 339), '^FR box: its corner at ^FO50,320 + ^LH');
  eq(dark(l, 20, 460, 220, 560), 0, '^GB..,W on white: nothing drawn');
  const c = dark(l, 500, 20, 600, 120);
  ok(c > 0 && dark(l, 495, 15, 605, 125) === c, '^GC100,6: inside its 100 x 100 square');
  eq([at(l, 550, 20), at(l, 550, 70), at(l, 500, 70)], [1, 0, 1], '^GC100,6: a ring (dark on its edge, white in its middle)');
  const t = E.turn(l, 90);
  eq([t.width, t.height], [l.height, l.width], 'turned 90: width and height swapped');
  eq(dark(t, 0, 0, t.width, t.height), dark(l, 0, 0, l.width, l.height), 'turned 90: the same dots');
  ok(at(t, l.height - 1 - 20, 20) === 1 && at(t, l.height - 1 - 119, 219) === 1, 'turned 90: dot (x, y) at (height - 1 - y, x)');
  const r = E.turn(l, 180);
  ok(at(r, l.width - 1 - 20, l.height - 1 - 20) === 1, 'turned 180');
  const [po] = drawAll(read('s02b-turned.zpl'));
  ok(at(po, 811, 1217) === 1 && at(po, 712, 1168) === 1 && at(po, 711, 1167) === 0 && at(po, 0, 0) === 0, '^POI: the box of 100 x 50 at the other corner');
  eq(dark(po, 0, 0, 812, 1218), 5000, '^POI: the same 5,000 dots');
}
{ // label size: ^PW / ^LL, the choice when typed, the choice when the code gives none
  const [a] = drawAll(read('s01-example.zpl'), { dpmm: 8, width: 400, height: 400 });
  eq([a.width, a.height, a.size.from], [812, 1218, 'zpl'], '^PW812 ^LL1218 win over the default');
  const [b] = drawAll(read('s01-example.zpl'), { dpmm: 8, width: 400, height: 300, fromUser: true });
  eq([b.width, b.height, b.size.from], [400, 300, 'choice'], 'a size typed wins over ^PW / ^LL');
  const [c] = drawAll(read('s07-unclosed.zpl'), { dpmm: 12, width: Math.round(101.6 * 12), height: Math.round(152.4 * 12) });
  eq([c.width, c.height, c.dpmm], [1219, 1829, 12], '4 x 6 in at 12 dots/mm: 101.6 mm x 12, 152.4 mm x 12');
}
{ // pictures: each of the five forms gives the checkerboard dot for dot (^XG at 2 x 2: four dots a dot)
  const [l] = drawAll(read('s04-pictures.zpl'));
  const board = (x, y) => (((x / 8) | 0) % 2 === ((y / 8) | 0) % 2 ? 1 : 0);
  for (const [x0, name] of [[20, '^GFA hex'], [120, '^GFA compressed hex'], [220, '^GFA :Z64:'], [320, '~DG + ^XG']]) {
    let same = true;
    for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) if (at(l, x0 + x, 20 + y) !== board(x, y)) same = false;
    ok(same, `${name}: the checkerboard dot for dot`);
  }
  let same = true;
  for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) if (at(l, 420 + x, 20 + y) !== board(x >> 1, y >> 1)) same = false;
  ok(same, '^XG..,2,2: each dot twice across and twice down');
}
{ // text: a field drawn where its command puts it; Korean under ^CI28 not drawn and said; a field off the label cut
  const [l] = drawAll(read('s03-text.zpl'));
  const lines = read('s03-text.zpl').split('\n');
  eq(l.notes.filter((x) => x.code === 'font-missing').map((x) => x.line), [lines.findIndex((t) => t.includes('한글')) + 1], '^CI28 Korean: said on its line, not drawn');
  ok(dark(l, 20, 820, 400, 860) === 0, '^CI28 Korean: no dots where it would be');
  ok(dark(l, 20, 20, 400, 60) > 0, 'font 0 text drawn at ^FO20,20');
}
{ // the PNG: 1 bit a dot, read back with fflate; its dots per metre; the sentence kept in it
  const [l] = drawAll(read('s02-shapes.zpl'));
  const png = E.pngBytes(l, fflate.zlibSync, 8, 'A drawing.');
  const dv = new DataView(png.buffer, png.byteOffset), chunks = {};
  for (let p = 8; p < png.length;) { const len = dv.getUint32(p), type = String.fromCharCode(...png.subarray(p + 4, p + 8)); chunks[type] = (chunks[type] || []).concat([png.subarray(p + 8, p + 8 + len)]); p += 12 + len; }
  eq([dv.getUint32(16), dv.getUint32(20), png[24], png[25]], [812, 1218, 1, 0], 'PNG: 812 x 1218, 1 bit grey');
  eq(new DataView(chunks.pHYs[0].buffer, chunks.pHYs[0].byteOffset).getUint32(0), 8000, 'PNG: 8,000 dots a metre');
  eq(Buffer.from(chunks.tEXt[0]).toString('latin1'), 'Comment\0A drawing.', 'PNG: the sentence in tEXt');
  const raw = fflate.unzlibSync(Buffer.concat(chunks.IDAT.map((c) => Buffer.from(c)))), rb = 102;
  let same = true;
  for (let y = 0; y < 1218 && same; y++) { if (raw[y * (rb + 1)] !== 0) same = false; for (let x = 0; x < 812; x++) if (((raw[y * (rb + 1) + 1 + (x >> 3)] >> (7 - (x & 7))) & 1) === l.bits[y * 812 + x]) { same = false; break; } }
  ok(same, 'PNG: every dot (0 = black) as drawn');
}
{ // the PDF of 51 labels: 51 pages of the label's size, the cross-reference table pointing at each object
  const labels = drawAll(read('labels-51.zpl'), { dpmm: 8, width: 812, height: 1218 });
  const pngs = labels.map((l) => E.pngBytes(l, fflate.zlibSync, 8));
  const pages = [];
  const pdf = Buffer.from(E.pdfFromPngs(pngs, pngs.map(() => 203), 'A drawing.', (k) => pages.push(k)));
  const s = pdf.toString('latin1');
  eq((s.match(/\/Type \/Page /g) || []).length, 51, 'PDF: 51 pages');
  eq(pages, Array.from({ length: 51 }, (_, k) => k + 1), 'PDF: a count after each page');
  eq((s.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/) || []).slice(1).map(Number), [212.808, 141.872], 'PDF: 600 x 400 dots at 203 dpi = 212.808 x 141.872 pt');
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]), rows = s.slice(xref).split('\n');
  const count = Number(/^0 (\d+)$/.exec(rows[1])[1]);
  let good = 0;
  for (let k = 1; k < count; k++) { const off = Number(rows[2 + k].slice(0, 10)); if (s.startsWith(`${k} 0 obj`, off)) good++; }
  eq(good, count - 1, 'PDF: each object where the table says');
  ok(/\/Subject \(A drawing\.\)/.test(s), 'PDF: the sentence as its subject');
}
{ // limits: each refused with its number, or the field said and the rest drawn
  const H = (f) => fs.readFileSync(path.join(DEV, 'heavy', f), 'utf8');
  const a = refused(() => drawAll(H('over-2001-labels.zpl')));
  eq([a.code, a.info.limit], ['too-many-labels', 2000], '2,001 labels: refused, 2,000 the limit');
  const b = refused(() => drawAll(H('over-side.zpl')));
  eq([b.code, b.info.w, b.info.limit], ['label-dots', 40000, 16000000], '^PW40000: refused with its size');
  const [c] = drawAll('^XA^FO10,10^GB5000,5000,3^FS^FO10,10^GB20,20,2^FS^XZ', { dpmm: 8, width: 100, height: 100 });
  eq([c.notes.map((x) => x.code), dark(c, 0, 0, 100, 100)], [['field-big'], 20 * 20 - 16 * 16], 'a box of 25,000,000 dots: said, the next field drawn');
  { // the dots of the fields of one label: past LIMITS.fieldDots the later fields are not drawn, counted in one note
    // (boxes of 4,000 x 4,000 dots, 16,000,000 each, on a label of 100 x 100: each counted at its own size)
    const per = 4000 * 4000, n = 80, drawn = Math.floor(E.LIMITS.fieldDots / per) + 1; // (the box that passes the limit is still drawn)
    const [f] = drawAll('^XA' + '^FO0,0^GB4000,4000,1^FS'.repeat(n) + '^FO0,0^A0N,30,20^FDTEXT^FS^FO0,0^BQN,2,3^FDQA,LATE^FS^XZ', { dpmm: 8, width: 100, height: 100 });
    const ft = f.notes.filter((x) => x.code === 'fields-total');
    eq([f.fields, ft.length, ft[0] && ft[0].n, ft[0] && ft[0].line], [drawn, 1, n - drawn + 2, 1], `fields past ${E.LIMITS.fieldDots.toLocaleString('en-US')} dots: ${drawn} boxes drawn, the other boxes, the text and the QR Code counted, said once`);
    const [g] = drawAll('^XA' + '^FO0,0^GB4000,4000,1^FS'.repeat(drawn) + '^XZ^XA^FO0,0^GB50,50,50^FS^XZ', { dpmm: 8, width: 100, height: 100 }).slice(1);
    eq([g.fields, g.notes.map((x) => x.code), dark(g, 0, 0, 100, 100)], [1, [], 2500], 'the count starts again in the next label');
    const lim = E.LIMITS.fieldDots.toLocaleString('en-US');
    ok(/zvFieldsTotal: '[^']*/.exec(fs.readFileSync(path.join(ROOT, 'tools.mjs'), 'utf8'))[0].includes(lim) && fs.readFileSync(path.join(ROOT, 'content/en/zpl-viewer.md'), 'utf8').includes(`Up to ${lim} dots of fields`), 'the sentence and the page give the limit of the code');
  }
  const [d] = drawAll('^XA^FO0,0^GFA,2000008,2000008,8,00^FS^XZ', { dpmm: 8, width: 100, height: 100 });
  eq(d.notes.map((x) => x.code), ['picture'], 'a picture of 16,000,064 dots: said, not unpacked');
  // field length: a text over LIMITS.field is said as field-long whether it is decoded or (data over 9 x the limit) not;
  // at the edge, the limit of 3-byte UTF-8 characters written as ^FH escapes (9 characters of data each) is still read
  const L = E.LIMITS.field, codes = (t) => drawAll(t, { dpmm: 8, width: 100, height: 100 })[0].notes.map((x) => x.code);
  eq(codes('^XA^FO0,0^A0N,10,10^FD' + 'a'.repeat(L + 1) + '^FS^XZ'), ['field-long'], 'a text of the limit + 1, decoded: field-long');
  eq(codes('^XA^FO0,0^A0N,10,10^FD' + 'a'.repeat(9 * L + 1) + '^FS^XZ'), ['field-long'], 'data over 9 x the limit, not decoded: field-long');
  ok(!codes('^XA^CI28^FO0,0^A0N,10,10^FH^FD' + '_E2_82_AC'.repeat(L) + '^FS^XZ').includes('field-long'), 'the limit of 3-byte characters as ^FH escapes (9 x the limit of data): not field-long');
  ok(codes('^XA^CI28^FO0,0^A0N,10,10^FH^FD' + '_E2_82_AC'.repeat(L) + 'a^FS^XZ').includes('field-long'), 'one more character: field-long');
  const big = refused(() => E.parseZpl('^XA' + 'x'.repeat(E.LIMITS.bytes) + '^XZ'));
  eq(big.code, 'too-big', 'more than 32 MiB of code: refused');
  // the page's sentence of it (src/tools/zpl-viewer.js refusal, run as the page has it): one byte over is said over the
  // limit, in the limit's unit (2026-12-10: "is 32 MiB; this page reads up to 32 MiB", the size rounded to the limit)
  {
    const { pageCode } = await import('./hostile-seeds/limits.mjs');
    const P = await pageCode('zpl-viewer', ['QUIET', 'REFUSED', 'MiB', 'refusal']);
    eq(P.refusal('too-big', { got: E.LIMITS.bytes + 1, limit: E.LIMITS.bytes }, 'a.zpl'), 'a.zpl is 32.1 MiB; this page reads up to 32 MiB of code at once.', 'a file one byte over 32 MiB: said as 32.1 MiB, over the 32 MiB');
    eq(P.refusal('too-big', { got: E.LIMITS.bytes + 1 }, 'a.zpl'), 'a.zpl is 32.1 MiB; this page reads up to 32 MiB of code at once.', 'the page\'s own check of the size (no limit given): the same');
  }
  const [p] = drawAll(H('picture-1600x1200.zpl'), { dpmm: 8, width: 100, height: 100 });
  eq([p.width, p.height, dark(p, 0, 0, 1600, 1200)], [1600, 1200, 1600 * 1200 / 2], 'a picture of 1,600 x 1,200 dots from Z64');
}
{ // no picture that differs from the code without a note
  const all = (t) => drawAll(t, { dpmm: 8, width: 400, height: 400 });
  const codes = (t) => all(t).map((l) => l.notes.map((x) => x.code));
  // ^FB: a word wider than the block is cut and said; J drawn as L and said; \\ and soft hyphens said
  eq(codes('^XA^FO10,10^A0N,30,20^FB100,3,0,L^FDABCDEFGHIJKLMNOPQRSTUVWXYZ^FS^XZ'), [['block-overflow']], '^FB: a word wider than the block is said');
  eq(codes('^XA^FO10,10^A0N,30,20^FB300,3,0,L^FDAB CD^FS^XZ'), [[]], '^FB: words that fit, nothing said');
  eq(codes('^XA^FO10,10^A0N,30,20^FB300,3,0,J^FDAB CD^FS^XZ'), [['block-justify']], '^FB J: said');
  eq(codes('^XA^FO10,10^A0N,30,20^FB300,3,0,L^FDAB\\-CD^FS^XZ'), [['block-escape']], '^FB soft hyphen: said');
  eq(codes('^XA^FO10,10^A0N,30,20^FB300,3,0,L^FDAB\\\\CD^FS^XZ'), [['block-escape']], '^FB backslash pair: said');
  eq(codes('^XA^FO10,10^A0N,30,20^FB300,3,0,L^FDAB\\&CD^FS^XZ'), [[]], '^FB \\& line break: drawn, nothing said');
  // ^FB: a word too long for a line broken with a hyphen at the block's edge, the rest on the next lines (the box font:
  // 12 dots a character, a cell 11 x 30; 100 dots hold 7 letters and the hyphen): ABCDEFG- HIJKLMN- OPQRSTU- VWXYZ
  {
    const [w] = all('^XA^FO10,10^A0N,30,20^FB100,4,0,L^FDABCDEFGHIJKLMNOPQRSTUVWXYZ^FS^XZ');
    eq([w.notes.map((x) => x.code), dark(w, 0, 10, 400, 40), dark(w, 106, 10, 400, 130), dark(w, 0, 100, 400, 130)], [[], 8 * 11 * 30, 0, 5 * 11 * 30], '^FB: a long word broken with a hyphen into 4 lines, nothing past the block, nothing said');
    const [x] = all('^XA^FO10,10^A0N,30,20^FB100,4,0,L^FDAB ABCDEFGHIJKLMNOPQ CD^FS^XZ');
    eq([x.notes.map((n) => n.code), [10, 40, 70, 100].map((y) => dark(x, 0, y, 400, y + 30) / (11 * 30))], [[], [2, 8, 8, 5]], '^FB: AB / ABCDEFG- / HIJKLMN- / OPQ CD (the long word from a line of its own, its rest shared with the next word)');
    eq(codes('^XA^FO10,10^A0N,30,20^FB100,3,0,L^FDAB ABCDEFGHIJKLMNOPQ CD^FS^XZ'), [['block-overflow']], '^FB: the same in 3 lines: a line too many, said');
    const t = await linear(ok, { name: '^FB: a word of n characters broken into lines', sizes: [10000, 30000], make: (k) => { const z = '^XA^FO0,0^A0N,30,20^FB100,9999,0,L^FD' + 'A'.repeat(k) + '^FS^XZ'; return () => all(z); } });
    said.push(`^FB word breaking: time ratio 10k→30k characters ${t.ratio.toFixed(1)}${t.compared ? '' : ' (not compared: under the floor)'}`);
  }
  // ^BX: the escape character the code does not name is the underscore on newer firmware and the tilde on older (the
  // maker's guide): data with either, and no named one, is not drawn and said; with one named, only that one counts
  const dm = (cmd, d) => { const l = all(`^XA^FO10,10${cmd}^FD${d}^FS^XZ`)[0]; return [l.notes.map((n) => [n.code, n.mode]), dark(l, 0, 0, 400, 400) > 0]; };
  eq(dm('^BXN,6,200', 'AB~CD'), [[['barcode-mode', 'escape-default']], false], '^BX, no escape named, a tilde in the data: not drawn, said');
  eq(dm('^BXN,6,200', 'AB_CD'), [[['barcode-mode', 'escape-default']], false], '^BX, no escape named, an underscore in the data: not drawn, said');
  eq(dm('^BXN,6,200,,,,#', 'AB_CD~EF'), [[], true], '^BX with # named: an underscore and a tilde are data, drawn');
  eq(dm('^BXN,6,200,,,,#', 'AB#CD'), [[['barcode-mode', 'escape']], false], '^BX with # named, a # in the data: not drawn, said');
  eq(dm('^BXN,6,200', 'ABCD'), [[], true], '^BX, plain data: drawn, nothing said');
  // Code 128 subset C: a lone digit at the end or before FNC1 is not drawn and said (not drawn as 1234)
  const c128 = (d) => all(`^XA^FO10,10^BY2^BCN,50,N,N,N^FD${d}^FS^XZ`)[0];
  for (const d of ['>;12345', '>;123>8', '>;1>8']) { const l = c128(d); eq([l.notes.map((x) => [x.code, x.why]), dark(l, 0, 0, 400, 400)], [[['barcode-data', 'c128-odd']], 0], `Code 128 ${d}: not drawn, said`); }
  const even = c128('>;1234');
  ok(even.notes.length === 0 && dark(even, 0, 0, 400, 400) > 0, 'Code 128 >;1234: drawn, nothing said');
  ok(c128('>;123>6A').notes.length === 0, 'Code 128 >;123>6A: the lone digit before a change of subset is left out as the guide says');
  // QR: empty data not drawn and said; ^BQ's error level against the data's
  for (const d of ['QA,', 'QM,N', 'QM,B0000']) { const l = all(`^XA^FO10,10^BQN,2,3^FD${d}^FS^XZ`)[0]; eq([l.notes.map((x) => [x.code, x.why]), dark(l, 0, 0, 400, 400)], [[['barcode-data', 'empty']], 0], `QR ${d}: not drawn, said`); }
  eq(codes('^XA^FO10,10^BQN,2,3,Q^FDQA,HELLO^FS^XZ'), [[]], 'QR: the same level in ^BQ and the data, nothing said');
  eq(codes('^XA^FO10,10^BQN,2,3,H^FDLA,HELLO^FS^XZ'), [['qr-level']], 'QR: a different level in ^BQ, said');
  ok(codes('^XA^FO10,10^BQN,2,3^FDQM,B0010HELLO^FS^XZ')[0].includes('barcode-data'), 'QR byte mode: a count over the data is said');
  // settings across labels: ^LH, ^FW, ^BY, ^LR, ^PO, ^PM and ^LL carried; ^CF, ^CI and ^PW not, and said
  const box = '^FO0,0^GB10,10,10^FS';
  const [a1, a2] = all(`^XA^LH50,50${box}^XZ^XA${box}^XZ`);
  eq([at(a1, 50, 50), at(a2, 50, 50), at(a2, 0, 0), a2.notes], [1, 1, 0, []], '^LH carried to the next label');
  const [, b2] = all(`^XA^LH50,50${box}^XZ^XA^LH0,0${box}^XZ`);
  eq([at(b2, 0, 0), at(b2, 50, 50)], [1, 0], 'a new ^LH in the next label is used');
  const [, f2] = all('^XA^FWR^XZ^XA^FO0,0^A0,20,20^FDAB^FS^XZ');
  const [, f2n] = all('^XA^XZ^XA^FO0,0^A0,20,20^FDAB^FS^XZ');
  ok(f2.width === f2n.width && f2.bits.some((v, k) => v !== f2n.bits[k]), '^FW carried (the text of the next label turned)');
  const bars = (t) => all(t)[1].bits.reduce((s, v) => s + v, 0);
  ok(bars('^XA^BY4^XZ^XA^FO0,0^BCN,50,N,N,N^FDAB^FS^XZ') > bars('^XA^XZ^XA^FO0,0^BCN,50,N,N,N^FDAB^FS^XZ'), '^BY carried (wider bars)');
  const [, r2] = all(`^XA^LRY^XZ^XA^FO0,0^GB20,20,20^FS${box}^XZ`);
  eq([at(r2, 5, 5), at(r2, 15, 15)], [0, 1], '^LR carried (the second box reverses the first)');
  const [, o2] = all(`^XA^POI^XZ^XA${box}^XZ`);
  eq([at(o2, 0, 0), at(o2, 399, 399)], [0, 1], '^PO I carried');
  const [, m2] = all(`^XA^PMY^XZ^XA${box}^XZ`);
  eq([at(m2, 0, 0), at(m2, 399, 0)], [0, 1], '^PM carried');
  const ll = E.session(E.parseZpl(`^XA^LL300^XZ^XA${box}^XZ`), deps);
  eq([ll.render(0, { dpmm: 8, width: 400, height: 400 }).height, ll.render(1, { dpmm: 8, width: 400, height: 400 }).height], [300, 300], '^LL carried');
  const pw = E.session(E.parseZpl(`^XA^PW300^XZ^XA${box}^XZ`), deps);
  const [p1, p2] = [pw.render(0, { dpmm: 8, width: 400, height: 400 }), pw.render(1, { dpmm: 8, width: 400, height: 400 })];
  eq([p1.width, p2.width, p2.notes.map((x) => [x.code, x.cmd])], [300, 400, [['not-carried', '^PW']]], '^PW not carried, said');
  eq(all(`^XA^CF0,40^CI28^XZ^XA${box}^XZ`)[1].notes.map((x) => [x.code, x.cmd]).sort(), [['not-carried', '^CF'], ['not-carried', '^CI']], '^CF and ^CI not carried, said');
  eq(all(`^XA^CF0,40^XZ^XA^CF0,20${box}^XZ`)[1].notes, [], 'a label that sets ^CF itself: nothing said');
}
{ // barcodes: the dots drawn now are the dots another project's decoder read (decode.csv); QR modules as another encoder's
  const rows = fs.readFileSync(path.join(ROOT, 'research/zpl-viewer/decode.csv'), 'utf8').trim().split('\n').slice(1).map((r) => r.split(','));
  const byId = new Map(rows.map((r) => [r[0], r]));
  const cases = BC.cases();
  eq(cases.map((c) => c.id), rows.map((r) => r[0]), 'decode.csv: every case, in order');
  for (const c of cases) eq(BC.draw(c).sha, byId.get(c.id)[4], `${c.id}: the dots drawn are those decode.csv read`);
  const per = {};
  for (const r of rows) { per[r[1]] = per[r[1]] || [0, 0]; per[r[1]][1]++; if (r.at(-1) === 'yes') per[r[1]][0]++; }
  said.push('decoder read back (decode.csv): ' + Object.entries(per).map(([k, v]) => `${k} ${v[0]}/${v[1]}`).join(', '));
  const q = fs.readFileSync(path.join(ROOT, 'research/zpl-viewer/qr-compare.csv'), 'utf8').trim().split('\n').slice(1).map((r) => r.split(','));
  eq(q.filter((r) => r[5] !== '0').length, 0, 'qr-compare.csv: every QR the same module for module as node-qrcode');
  // the encoder of today makes the modules node-qrcode made (their SHA-256 in the last column), input by input, so a
  // change to one mask's formula, a mode or the error correction fails here
  const inputs = BC.qrInputs();
  eq(q.map((r) => [r[0], r[6], r[1], r[2]].join()), inputs.map((c) => [c.lvl, c.mode, c.n, c.mask].join()), 'qr-compare.csv: every input of qrInputs(), in order');
  const B = await import(pathToFileURL(path.join(ROOT, 'src/zpl-barcodes.js')).href);
  const masks = new Set(), modes = new Set();
  inputs.forEach((c, k) => {
    const sym = B.qrEncode([B.qrSegment(c.mode, new TextEncoder().encode(c.data))], c.lvl, c.mask);
    eq([sym.version, BC.modulesSha(sym.modules)], [Number(q[k][3]), q[k][7]], `QR ${c.lvl} ${c.mode} ${c.n} mask ${c.mask}: the modules node-qrcode made`);
    masks.add(c.mask); modes.add(c.mode);
  });
  eq([[...masks].sort(), [...modes].sort()], [[0, 1, 2, 3, 4, 5, 6, 7], ['A', 'B', 'N']], 'qr-compare.csv: all 8 masks and the 3 input modes');
  said.push(`QR modules as node-qrcode (qr-compare.csv): ${q.length}/${q.length} (byte, numeric, alphanumeric)`);
}
// the reader the shared hostile-input test calls: labels and note codes, drawn at most 100 x 100 dots
{
  const r = E.readZpl(read('s06-not-drawn.zpl'));
  eq(r.labels, 1, 'readZpl: one label');
  ok(r.codes.barcode === 2, 'readZpl: note codes counted');
}
fs.rmSync(DEV, { recursive: true, force: true });
for (const l of said) console.log('  ' + l);
console.log(`zpl-viewer: ${n} checks passed`);
