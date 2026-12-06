// TIFF to PDF engine (src/tiff-read.js, src/tiff-pdf.js) in Node. Unit checks of the unpackers on the examples of the
// TIFF 6.0 specification, then every file of research/tiff-to-pdf/make_samples.py through the engine, and the PDFs
// and pictures it made judged by research/tiff-to-pdf/check.py: Poppler (pdfimages, pdftoppm) reads the PDFs and
// Pillow reads the TIFF files, so the judgement does not use this engine's own reading.
//   node tests/tiff.mjs [--keep <folder>] [--big N]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { unLzw, unpackBits, decodeFax, jpegStream, jpegInfo, pageGeometry, resolution, FAX_TABLES, TiffError } from '../src/tiff-read.js';
import { toPdf, pagePicture, pagePng, directJpeg, openTiff, classify, num } from '../src/tiff-pdf.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/tiff-to-pdf');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const TMP = arg('--keep') || fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-'));
fs.mkdirSync(TMP, { recursive: true });
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// ---- unpackers ----
{
  // PackBits example of TIFF 6.0 Section 9 style: literal run, replicate run, no-op
  const src = Uint8Array.from([2, 1, 2, 3, 0xfd, 9, 0x80, 0, 7]);
  eq([...unpackBits(src, 8)], [1, 2, 3, 9, 9, 9, 9, 7], 'packbits');
  eq(unpackBits(Uint8Array.from([0xfe, 5]), 5).length, 3, 'packbits: short data gives fewer bytes');
  // LZW: the Section 13 example (pixels 7 7 7 8 8 7 7 6 6) written as codes Clear 7 258 8 8 258 6 6 EOI, 9 bits each
  const codes = [256, 7, 258, 8, 8, 258, 6, 6, 257];
  let bits = '';
  for (const c of codes) bits += c.toString(2).padStart(9, '0');
  while (bits.length % 8) bits += '0';
  const lz = Uint8Array.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  eq([...unLzw(lz, 9)], [7, 7, 7, 8, 8, 7, 7, 6, 6], 'lzw: the specification example');
  assert.throws(() => unLzw(Uint8Array.from([0x80, 0x40, 0xff, 0xff]), 10), TiffError); n++;
  // fax code tables: as many codes as T.4 lists, and none is the start of another of the same colour
  const t = (s) => s.split(' ');
  eq([t(FAX_TABLES.WHITE_TERM).length, t(FAX_TABLES.BLACK_TERM).length, t(FAX_TABLES.WHITE_MAKEUP).length, t(FAX_TABLES.BLACK_MAKEUP).length, t(FAX_TABLES.EXT_MAKEUP).length], [64, 64, 27, 27, 13], 'fax tables: sizes');
  for (const [term, mk] of [[FAX_TABLES.WHITE_TERM, FAX_TABLES.WHITE_MAKEUP], [FAX_TABLES.BLACK_TERM, FAX_TABLES.BLACK_MAKEUP]]) {
    const all = [...t(term), ...t(mk), ...t(FAX_TABLES.EXT_MAKEUP)];
    for (const a of all) for (const b of all) if (a !== b) assert.ok(!b.startsWith(a), `fax code ${a} starts ${b}`);
    n++;
  }
  // one white row of 8 pixels in T.6: V0 (1) for the end of the line → "1" then EOFB
  const g4 = decodeFax(Uint8Array.from([0b10000000, 0b00010000, 0b00000001]), 8, 1, 't6');
  eq([...g4], [0], 'fax: a white row');
  // JPEG tables put after the segment's start marker, the segment's other bytes unchanged
  const seg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34, 0xff, 0xd9]);
  const tab = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0, 3, 0, 0xff, 0xd9]);
  const j = jpegStream(seg, tab);
  eq([...j.subarray(0, 7)], [0xff, 0xd8, 0xff, 0xdb, 0, 3, 0], 'jpeg: tables first');
  eq([...j.subarray(7)], [...seg.subarray(2)], 'jpeg: segment bytes after the start marker unchanged');
  eq((({ w, h, nc, sof }) => [w, h, nc, sof])(jpegInfo(j)), [3, 2, 1, 0], 'jpeg: frame header');
  // resolution and page size: 204 × 98 dpi fax keeps its shape; no resolution → 72 dpi; cm; relative unit
  const pg = (o) => ({ W: 1728, H: 1100, orient: 1, xres: 204, yres: 98, unit: 2, ...o });
  const g = pageGeometry(pg());
  ok(Math.abs(g.W - (1728 * 72) / 204) < 1e-9 && Math.abs(g.H - (1100 * 72) / 98) < 1e-9, 'page size from 204 × 98 dpi');
  eq(resolution(pg({ xres: null, yres: null })).fallback, 'missing', 'no resolution');
  eq(resolution(pg({ unit: 3, xres: 40, yres: 40 })).dx, 101.6, 'cm');
  eq(resolution(pg({ unit: 1, xres: 100, yres: 200 })), { dx: 72, dy: 144, fallback: 'relative' }, 'relative unit');
  const turned = pageGeometry(pg({ orient: 6 }));
  ok(Math.abs(turned.W - g.H) < 1e-9 && Math.abs(turned.H - g.W) < 1e-9, 'orientation 6 turns the page');
  const a4 = pageGeometry(pg(), 'a4');
  ok(a4.W === 595.28 && a4.H === 841.89, 'A4 page');
  eq(num(-0.0000001), '0', 'num: -0'); eq(num(1 / 3), '0.333333', 'num');
}

// ---- every sample through the engine; the judge reads the results ----
execFileSync('python3', [path.join(RES, 'make_samples.py'), TMP, ...(arg('--big') ? ['--big', arg('--big')] : [])], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(TMP, 'expected.json'), 'utf8'));
const results = {};
const t0 = Date.now();
for (const name of Object.keys(EXP)) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(TMP, name)));
  const r = { pages: [], failed: [] };
  const started = process.hrtime.bigint();
  try {
    const res = await toPdf([{ src: bytes, name }], {});
    fs.writeFileSync(path.join(TMP, name + '.pdf'), Buffer.from(await res.blob.arrayBuffer()));
    r.pdfBytes = res.blob.size;
    r.pages = res.done.map((d) => ({ page: d.page, kind: d.kind, kept: d.kept, images: d.images, notes: d.notes, W: d.geo.W, H: d.geo.H, dx: d.geo.dx, dy: d.geo.dy }));
    r.failed = res.failed.map((f) => ({ page: f.page, code: f.error.code }));
    r.skipped = res.skipped;
  } catch (e) {
    if (!(e instanceof TiffError)) throw e;
    r.error = e.code; r.failed = (e.info.failed || []).map((f) => ({ page: f.page, code: f.error.code }));
  }
  r.ms = Number(process.hrtime.bigint() - started) / 1e6;
  // the pictures for PNG and JPG output: raw RGBA of each page before orientation (fax and unpacked pages)
  r.pictures = [];
  try {
    const t = await openTiff(bytes);
    for (const p of t.pages) {
      let info; try { info = classify(p); } catch { continue; }
      if (info.kind === 'jpeg') { const d = await directJpeg(bytes, p); if (d) { fs.writeFileSync(path.join(TMP, `${name}.p${p.index}.direct.jpg`), d); r.pictures.push({ page: p.index, direct: true }); } continue; }
      if (info.cs === 'cmyk') continue;
      const pic = await pagePicture(bytes, t, p);
      fs.writeFileSync(path.join(TMP, `${name}.p${p.index}.rgba`), pic.rgba);
      const png = await pagePng(bytes, t, p);
      fs.writeFileSync(path.join(TMP, `${name}.p${p.index}.png`), Buffer.from(await png.blob.arrayBuffer()));
      r.pictures.push({ page: p.index, w: pic.w, h: pic.h, reduced: pic.reduced, png: true });
    }
  } catch (e) { if (!(e instanceof TiffError)) throw e; }
  results[name] = r;
}
fs.writeFileSync(path.join(TMP, 'results.json'), JSON.stringify(results, null, 1));
const judge = execFileSync('python3', [path.join(RES, 'check.py'), TMP], { encoding: 'utf8', maxBuffer: 1 << 26 });
process.stdout.write(judge);
ok(/^JUDGE OK/m.test(judge), 'judge');
console.log(`tiff: ${n} checks, ${Object.keys(EXP).length} files through the engine in ${((Date.now() - t0) / 1000).toFixed(1)} s, judged by Poppler and Pillow (${TMP})`);
