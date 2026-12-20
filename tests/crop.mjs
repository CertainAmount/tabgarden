// Crop & Rotate Image engine in Node (src/crop-engine.js + src/jpegtran/jpegtran.wasm), checked against the
// development set of round 16 (improve/data/round16-lossless-crop/dev, never the judging set) with the judge
// script of that round (judge_crop.py: djpeg -nosmooth and Pillow) and libjpeg-turbo's jpegtran as the reference.
// Needs python3 with Pillow and numpy, djpeg, jpegtran and exiftool on PATH (measuring tools only; none is in the site).
// Prints one line per group and "crop engine: N checks passed" at the end; exit 1 on the first failure.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import crypto from 'crypto'; import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..');
const R16 = path.join(ROOT, '../improve/data/round16-lossless-crop'), DEV = path.join(R16, 'dev');
const E = await import(path.join(ROOT, 'src/crop-engine.js'));
const cleanXmpText = (t) => E.cleanXmp(t, 1, 1).text;
const WASM = fs.readFileSync(path.join(ROOT, 'src/jpegtran/jpegtran.wasm'));
const mod = await WebAssembly.compile(WASM);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-crop-'));
// On this Mac, python3 (a universal build) started from Node runs as x86_64 and the arm64-only numpy fails to load;
// started from a shell it runs as arm64. Ask for arm64 on Apple-silicon Macs.
const PY = process.platform === 'darwin' && os.cpus()[0] && /Apple/.test(os.cpus()[0].model) && fs.existsSync('/usr/bin/arch') ? ['/usr/bin/arch', ['-arm64', 'python3']] : ['python3', []];
const python = (args, opts) => execFileSync(PY[0], [...PY[1], ...args], opts);
let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };
const judge = (...a) => JSON.parse(python([path.join(R16, 'scripts/judge_crop.py'), ...a.map(String)], { encoding: 'utf8' }));
// pixels beyond the right and bottom ends that a header with a larger size brings back (research/crop-image/hidden.py)
const hiddenPx = (src, res, op, p) => python([path.join(ROOT, 'research/crop-image/hidden.py'), src, res, ...op, p.x, p.y, p.gw, p.gh], { encoding: 'utf8' }).trim().split(' ').map(Number);
let nHidden = 0;
const write = (name, bytes) => { const p = path.join(tmp, name); fs.writeFileSync(p, bytes); return p; };
const man = JSON.parse(fs.readFileSync(path.join(DEV, 'MANIFEST.json'), 'utf8'));
const TR = { 1: [], 3: ['-rotate', '180'], 6: ['-rotate', '90'], 8: ['-rotate', '270'] };
// as in ref_crop.py: the reference turns by the orientation first, then its tag is set to 1
const ref = (src, args, name) => { const p = path.join(tmp, 'ref-' + name); execFileSync('jpegtran', ['-copy', 'all', ...args, '-outfile', p, src]); execFileSync('exiftool', ['-q', '-overwrite_original', '-IFD0:Orientation#=1', p]); return p; };
const out = [];

// 0. the committed module is the one in SHA256SUMS
const sums = fs.readFileSync(path.join(ROOT, 'src/jpegtran/SHA256SUMS'), 'utf8').trim().split(/\s+/);
ok(sums[0] === crypto.createHash('sha256').update(WASM).digest('hex'), 'jpegtran.wasm matches SHA256SUMS');

// 1. the page's header read (plain JavaScript) gives what libjpeg reads
for (const f of fs.readdirSync(DEV).filter((x) => /^[ct]\d.*\.jpg$/.test(x))) {
  const b = new Uint8Array(fs.readFileSync(path.join(DEV, f))); const js = E.jpegFacts(b); const lj = (await E.jpegEngine(mod)).header(b);
  ok(js.w === lj.w && js.h === lj.h && js.gw === lj.gw && js.gh === lj.gh, `${f}: header ${JSON.stringify(js)} vs libjpeg ${JSON.stringify(lj)}`);
}
out.push('header read = libjpeg on every development JPEG');

// 2. crops (L1-L4): same decode as the reference jpegtran, same area as the original (0 without orientation, <= 3 with)
let worstPlain = 0, worstTurned = 0, nCrop = 0;
for (const [name, m] of Object.entries(man.files)) {
  if (!name.endsWith('.jpg') || !m.crops) continue;
  const src = path.join(DEV, name); const b = new Uint8Array(fs.readFileSync(src));
  for (const [i, c] of m.crops.entries()) {
    const r = await E.cropJpeg(mod, b, { rect: c });
    const res = write(`crop-${i}-${name}`, r.bytes);
    const p = r.plan; // the numbers the page shows: requested corner moved down to the grid, right and bottom ends kept
    ok(p.x === c.x - (c.x % p.gw) && p.y === c.y - (c.y % p.gh) && p.w === c.w + (c.x % p.gw) && p.h === c.h + (c.y % p.gh) && r.w === p.w && r.h === p.h, `${name} crop ${i}: plan ${JSON.stringify(p)}`);
    ok(c.aligned === !(p.extra[0] || p.extra[1]), `${name} crop ${i}: grid note only for unaligned crops`);
    const rf = ref(src, [...TR[m.orientation], '-crop', `${c.w}x${c.h}+${c.x}+${c.y}`], `crop-${i}-${name}`);
    const cr = judge('cmpref', rf, res); ok(cr.diff_vs_ref_nosmooth && cr.diff_vs_ref_nosmooth[0] === 0, `${name} crop ${i}: vs reference ${JSON.stringify(cr)}`);
    const cp = judge('crop', src, res, p.x, p.y, p.w, p.h);
    ok(cp.size_match && cp.diff_nosmooth[0] <= (m.orientation === 1 ? 0 : 3) && cp.diff_default_interior[0] <= (m.orientation === 1 ? 0 : 4), `${name} crop ${i}: vs original ${JSON.stringify(cp)}`);
    // F4: the hidden pixels the page announces are the ones a larger header brings back
    const hp = hiddenPx(src, res, E.ID, p); ok(hp[0] === p.hidden[0] && hp[1] === p.hidden[1] && p.hiddenColour[0] >= p.hidden[0] && p.hiddenColour[1] >= p.hidden[1], `${name} crop ${i}: hidden shown ${p.hidden} measured ${hp}`); nHidden++;
    if (m.orientation === 1) worstPlain = Math.max(worstPlain, cp.diff_nosmooth[0]); else worstTurned = Math.max(worstTurned, cp.diff_nosmooth[0]);
    ok(E.exifOrientation(r.bytes, E.jpegSegments(r.bytes)) === 1, `${name}: orientation 1 after the run`);
    nCrop++;
  }
}
out.push(`${nCrop} crops: reference diff 0, original diff ${worstPlain} (no orientation) / ${worstTurned} (orientation 6, 8)`);

// 3. turns and flips (L1, L5, L6): reference with -trim, dropped px = what the page announces, four turns decode the same
const ROT = { rotRight: ['rot90', ['-rotate', '90']], rot180: ['rot180', ['-rotate', '180']], rotLeft: ['rot270', ['-rotate', '270']], flipH: ['flipH', ['-flip', 'horizontal']], flipV: ['flipV', ['-flip', 'vertical']] };
let nRot = 0; const dropped = [];
for (const name of ['c01-q90-420.jpg', 'c04-q95-422.jpg', 'c05-q85-gray.jpg', 'c06-q85-420-progressive.jpg', 'c07-q90-420-odd-size.jpg']) {
  const src = path.join(DEV, name); const b = new Uint8Array(fs.readFileSync(src));
  for (const [op, [jop, args]] of Object.entries(ROT)) {
    const r = await E.cropJpeg(mod, b, { op: E.OPS[op] }); const res = write(`rot-${op}-${name}`, r.bytes);
    const cr = judge('cmpref', ref(src, [...args, '-trim'], `rot-${op}-${name}`), res); ok(cr.diff_vs_ref_nosmooth && cr.diff_vs_ref_nosmooth[0] === 0, `${name} ${op}: vs reference ${JSON.stringify(cr)}`);
    const rr = judge('rot', src, res, jop); ok(rr.diff_nosmooth[0] <= 3 && rr.dropped_px[0] === r.plan.dropped[0] && rr.dropped_px[1] === r.plan.dropped[1], `${name} ${op}: ${JSON.stringify(rr)} plan ${JSON.stringify(r.plan.dropped)}`);
    if (r.plan.dropped[0] || r.plan.dropped[1]) dropped.push(`${op} ${r.plan.dropped.join('/')}`);
    const hp = hiddenPx(src, res, E.OPS[op], r.plan); ok(hp[0] === 0 && hp[1] === 0 && !r.plan.hidden.some(Boolean), `${name} ${op}: pixels beyond the edge left in the file ${hp}`); nHidden++;
    nRot++;
  }
  if (name.startsWith('c07')) continue;
  let x = b; for (let k = 0; k < 4; k++) x = (await E.cropJpeg(mod, x, { op: E.OPS.rotRight })).bytes;
  const four = judge('cmpref', src, write(`four-${name}`, x)); ok(four.diff_vs_ref_nosmooth[0] === 0, `${name}: four turns ${JSON.stringify(four)}`);
}
out.push(`${nRot} turns/flips: reference diff 0; c07 dropped px ${dropped.join(', ')}; four turns decode the same (4/4)`);

// 4. "keep only what is inside": the corner moves down and right, the saved area lies inside the selection
for (const [name, c] of [['c01-q90-420.jpg', { x: 453, y: 407, w: 536, h: 401 }], ['c05-q85-gray.jpg', { x: 53, y: 231, w: 429, h: 321 }], ['c02-q75-420-orient6.jpg', { x: 709, y: 87, w: 536, h: 401 }]]) {
  const src = path.join(DEV, name); const b = new Uint8Array(fs.readFileSync(src)); const r = await E.cropJpeg(mod, b, { rect: c, fit: 'shrink' }); const p = r.plan;
  ok(p.x >= c.x && p.y >= c.y && p.x + p.w + p.cut[2] === c.x + c.w && p.y + p.h + p.cut[3] === c.y + c.h && p.x % p.gw === 0 && p.y % p.gh === 0 && p.w % p.gw === 0 && p.h % p.gh === 0 && p.cut[0] === p.x - c.x && p.cut[1] === p.y - c.y && ![...p.hidden, ...p.hiddenColour].some(Boolean), `${name} shrink: ${JSON.stringify(p)}`);
  const sres = write('shrink-' + name, r.bytes); const hp = hiddenPx(src, sres, E.ID, p); ok(hp[0] === 0 && hp[1] === 0, `${name} shrink: ${hp} px brought back`); nHidden++;
  const m = man.files[name]; const rf = ref(src, [...TR[m.orientation], '-crop', `${p.w}x${p.h}+${p.x}+${p.y}`], 'shrink-' + name);
  ok(judge('cmpref', rf, sres).diff_vs_ref_nosmooth[0] === 0, `${name} shrink vs reference`);
}
await assert.rejects(E.cropJpeg(mod, new Uint8Array(fs.readFileSync(path.join(DEV, 'c01-q90-420.jpg'))), { rect: { x: 1, y: 1, w: 10, h: 10 }, fit: 'shrink' }), (e) => e.kind === 'narrow'); checks++;
// the edge of the picture itself: a keep-inside crop that reaches it keeps it (nothing of the picture lies beyond)
{ const b = new Uint8Array(fs.readFileSync(path.join(DEV, 'c07-q90-420-odd-size.jpg'))); const r = await E.cropJpeg(mod, b, { rect: { x: 1000, y: 700, w: 601, h: 499 }, fit: 'shrink' }); ok(r.plan.x + r.w === 1601 && r.plan.y + r.h === 1199 && r.plan.cut[2] === 0 && r.plan.cut[3] === 0, 'shrink to the picture edge ' + JSON.stringify(r.plan)); }
out.push('keep-inside: start and end on the block grid inside the selection (or at the picture edge), 0 px brought back by a larger header, reference diff 0; a selection smaller than one block refused');

// 5. the page's plan = libjpeg's answer for random turns, crops and both fits (cropJpeg throws "plan" otherwise)
let seed = 7, placed = 0; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const ALL = [E.ID, E.OPS.rotRight, E.OPS.rotLeft, E.OPS.rot180, E.OPS.flipH, E.OPS.flipV, [1, 0, 0], [1, 1, 1]];
for (const name of ['c04-q95-422.jpg', 'c05-q85-gray.jpg', 'c07-q90-420-odd-size.jpg', 'c03-q90-444-orient8.jpg']) {
  const b = new Uint8Array(fs.readFileSync(path.join(DEV, name))); const fx = E.jpegFacts(b);
  for (let k = 0; k < 40; k++) {
    const op = ALL[rnd(8)]; const [W, H] = E.turned(E.compose(E.orientOp(fx.orient), op), fx.w, fx.h);
    const w = 20 + rnd(W - 20), h = 20 + rnd(H - 20), rect = { x: rnd(W - w + 1), y: rnd(H - h + 1), w, h };
    let r = null; try { r = await E.cropJpeg(mod, b, { op, rect, fit: rnd(2) ? 'grow' : 'shrink' }); checks++; } catch (e) { ok(e.kind === 'narrow', `${name} ${op} ${JSON.stringify(rect)}: ${e.message}`); }
    // every 4th: the saved pixels are the turned picture's pixels at the place the page shows (plan.x, plan.y)
    if (r && k % 4 === 0) { const res = write('rnd.jpg', r.bytes); const [, , mx] = python([path.join(ROOT, 'research/crop-image/compare.py'), path.join(DEV, name), res, ...op, r.plan.x, r.plan.y], { encoding: 'utf8' }).trim().split(' '); ok(Number(mx) <= 3, `${name} op ${op} ${JSON.stringify(rect)} plan ${JSON.stringify(r.plan)}: max diff ${mx}`); placed++;
      const hp = hiddenPx(path.join(DEV, name), res, op, r.plan); ok(hp[0] === r.plan.hidden[0] && hp[1] === r.plan.hidden[1], `${name} op ${op} ${JSON.stringify(rect)}: hidden shown ${r.plan.hidden} measured ${hp}`); nHidden++; }
  }
}
out.push(`plan = libjpeg on 160 random turns and crops; ${placed} of them compared with the turned original at the shown place, max diff <= 3`);

// 6. metadata (L7, L8 and the other embedded pictures)
const exif = (p) => { const j = JSON.parse(execFileSync('exiftool', ['-j', '-G1', '-a', '-x', 'System:all', '-x', 'File:all', '-x', 'Composite:all', p], { encoding: 'utf8' }))[0]; delete j.SourceFile; return j; };
const SKIP = /^(IFD0:Orientation|ExifIFD:ExifImage(Width|Height)|IFD1:.*|ExifTool:.*)$/;
for (const name of ['c01-q90-420.jpg', 'c02-q75-420-orient6.jpg', 'c03-q90-444-orient8.jpg', 'c08-q88-420-24mp.jpg']) {
  const a = exif(path.join(DEV, name)), b = exif(path.join(tmp, `crop-0-${name}`));
  const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !SKIP.test(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  ok(!diff.length, `${name}: metadata changed: ${diff.map((k) => `${k}: ${a[k]} -> ${b[k]}`).join('; ')}`);
  ok(b['GPS:GPSLatitude'] === a['GPS:GPSLatitude'] && a['GPS:GPSLatitude'], `${name}: GPS stays`);
}
const t01 = new Uint8Array(fs.readFileSync(path.join(DEV, 't01-thumb.jpg')));
const thumb = execFileSync('exiftool', ['-b', '-ThumbnailImage', path.join(DEV, 't01-thumb.jpg')]);
const has = (hay, needle) => { const n = needle.subarray(Math.floor(needle.length / 3), Math.floor(needle.length / 3) + 48); return Buffer.from(hay).indexOf(n) >= 0; };
const t = await E.cropJpeg(mod, t01, { rect: { x: 96, y: 64, w: 400, h: 300 } }); const tp = write('t01-crop.jpg', t.bytes);
ok(thumb.length > 1000 && has(t01, thumb) && !has(t.bytes, thumb), 't01: the EXIF thumbnail bytes are gone');
ok(!execFileSync('exiftool', ['-b', '-ThumbnailImage', tp]).length && t.left.includes('the EXIF thumbnail (a small copy of the whole picture)'), 't01: no ThumbnailImage, and the page names it');
// a file with every kind of embedded picture this tool knows, each holding the thumbnail's bytes (base64 in XMP)
const seg = (m, s) => { const p = typeof s === 'string' ? Buffer.from(s, 'latin1') : Buffer.from(s); const h = Buffer.alloc(4); h[0] = 0xFF; h[1] = m; h.writeUInt16BE(p.length + 2, 2); return Buffer.concat([h, p]); };
const b64 = thumb.toString('base64');
const xmp = `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpGImg="http://ns.adobe.com/xap/1.0/g/img/" xmlns:GImage="http://ns.google.com/photos/1.0/image/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:xmpNote="http://ns.adobe.com/xmp/note/" tiff:Orientation="1" GImage:Mime="image/jpeg" GImage:Data="${b64}" xmpNote:HasExtendedXMP="0123"><dc:rights><rdf:Alt><rdf:li xml:lang="x-default">Test rights</rdf:li></rdf:Alt></dc:rights><xmp:Thumbnails><rdf:Alt><rdf:li rdf:parseType="Resource"><xmpGImg:format>JPEG</xmpGImg:format><xmpGImg:image>${b64}</xmpGImg:image></rdf:li></rdf:Alt></xmp:Thumbnails><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${b64}</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
const res8 = (id, data) => { const h = Buffer.alloc(12); h.write('8BIM', 0, 'latin1'); h.writeUInt16BE(id, 4); h.writeUInt16BE(0, 6); h.writeUInt32BE(data.length, 8); return Buffer.concat([h, data, Buffer.alloc(data.length % 2)]); };
const iptc = Buffer.from([0x1C, 0x02, 0x78, 0x00, 0x0B, ...Buffer.from('Test credit', 'latin1')]);
const ps = Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), res8(0x0404, iptc), res8(0x040C, Buffer.concat([Buffer.alloc(28), thumb]))]);
const mpf = Buffer.concat([Buffer.from('MPF\0', 'latin1'), Buffer.alloc(40)]);
// EXIF with a MakerNote that holds the picture, and IFD1 (from t01)
const mkExif = () => { // big-endian TIFF: IFD0 { Orientation 6, ExifIFD }, ExifIFD { PixelX, PixelY, MakerNote }, IFD1 { JPEG thumbnail }
  const ifd = (entries, next) => { const b = Buffer.alloc(2 + 12 * entries.length + 4); b.writeUInt16BE(entries.length, 0); entries.forEach(([tag, type, count, v], i) => { const o = 2 + 12 * i; b.writeUInt16BE(tag, o); b.writeUInt16BE(type, o + 2); b.writeUInt32BE(count, o + 4); if (type === 3 && count === 1) b.writeUInt16BE(v, o + 8); else b.writeUInt32BE(v, o + 8); }); b.writeUInt32BE(next, 2 + 12 * entries.length); return b; };
  const o0 = 8, oe = o0 + 2 + 24 + 4, mn = oe + 2 + 36 + 4, o1 = mn + thumb.length, th = o1 + 2 + 24 + 4;
  return Buffer.concat([Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08', 'latin1'), ifd([[0x0112, 3, 1, 6], [0x8769, 4, 1, oe]], o1), ifd([[0xA002, 4, 1, 1600], [0xA003, 4, 1, 1200], [0x927C, 7, thumb.length, mn]], 0), thumb, ifd([[0x0201, 4, 1, th], [0x0202, 4, 1, thumb.length]], 0), thumb]);
};
const c01 = fs.readFileSync(path.join(DEV, 'c01-q90-420.jpg'));
const body = c01.subarray(E.jpegSegments(new Uint8Array(c01)).find((s) => s.m === 0xDB).start);
const rich = Buffer.concat([Buffer.from([0xFF, 0xD8]), seg(0xE1, mkExif()), seg(0xE1, xmp), seg(0xE1, 'http://ns.adobe.com/xmp/extension/\0' + b64.slice(0, 4000)), seg(0xE2, mpf), seg(0xED, ps), seg(0xE0, Buffer.concat([Buffer.from('JFXX\0\x10', 'latin1'), thumb.subarray(0, 2000)])), seg(0xEB, Buffer.concat([Buffer.from('JP\0', 'latin1'), thumb.subarray(0, 2000)])), seg(0xFE, 'Test comment'), body, thumb]);
const richP = write('rich.jpg', rich); ok(has(rich, thumb), 'rich.jpg carries the picture');
const rr = await E.cropJpeg(mod, new Uint8Array(rich), { rect: { x: 0, y: 0, w: 640, h: 480 } }); const rp = write('rich-crop.jpg', rr.bytes);
const outB = Buffer.from(rr.bytes);
ok(!has(outB, thumb) && outB.indexOf(Buffer.from(b64.slice(1000, 1100))) < 0 && outB.indexOf(thumb.subarray(0, 600)) < 0, 'rich.jpg: no copy of the picture left (raw or base64)');
const ex = exif(rp);
ok(ex['XMP-dc:Rights'] === 'Test rights' && ex['IPTC:Caption-Abstract'] === 'Test credit' && outB.indexOf(Buffer.from('Test comment')) > 0, `rich.jpg: XMP rights, IPTC caption and the comment kept ${JSON.stringify(ex).slice(0, 400)}`);
ok(ex['IFD0:Orientation'] === 'Horizontal (normal)' && ex['ExifIFD:ExifImageWidth'] === rr.w && ex['ExifIFD:ExifImageHeight'] === rr.h && !ex['ExifIFD:MakerNoteUnknownBinary'] && !Object.keys(ex).some((k) => /Thumbnail|Preview|MPF|MPImage/.test(k)), `rich.jpg: EXIF after ${JSON.stringify(ex)}`);
ok(['the EXIF thumbnail (a small copy of the whole picture)', "the camera maker's notes (MakerNote, which can hold a preview)", 'an XMP thumbnail', 'a second picture or depth map stored in XMP', 'encoded data stored in XMP', 'extended XMP data (can hold a second picture or depth map)', 'the index of extra pictures stored after the image (MPF), such as an HDR gain map', 'the Photoshop thumbnail', 'the JFIF thumbnail', 'content credentials (C2PA)'].every((x) => rr.left.includes(x)), 'rich.jpg: the page names what was left out: ' + rr.left.join(', '));
const rc = judge('cmpref', ref(richP, ['-rotate', '90', '-crop', '640x480+0+0'], 'rich'), rp); ok(rc.diff_vs_ref_nosmooth[0] === 0, 'rich.jpg: orientation 6 from the EXIF block, reference diff 0 ' + JSON.stringify(rc));
out.push(`metadata: EXIF/ICC/GPS kept on 4 files (orientation, size and IFD1 aside); t01 thumbnail gone; rich.jpg left out ${rr.left.length} kinds, no copy of the picture left`);

// base64 in XMP broken into lines with character references (&#xA;) is found too
{ const lines = b64.match(/.{1,76}/g).join('&#xA;'); const x = cleanXmpText(`<rdf:Description xmlns:a="u" a:Img="${lines}" a:Keep="yes"/>`); ok(!x.includes(b64.slice(400, 476)) && x.includes('a:Keep="yes"'), 'XMP base64 with &#xA; taken out'); }
// refused before libjpeg runs: a header that declares more than 100 million pixels, 12-bit and arithmetic-coded JPEGs
{ const big = Buffer.from(fs.readFileSync(path.join(DEV, 'x01-truncated.jpg'))); const sof = E.jpegSegments(new Uint8Array(big)).find((s) => s.m === 0xC0); big.writeUInt16BE(16000, sof.data[0] + 1); big.writeUInt16BE(16000, sof.data[0] + 3);
  await assert.rejects(E.cropJpeg(mod, new Uint8Array(big)), (e) => e.kind === 'bigjpeg'); checks++;
  const ar = path.join(tmp, 'arith.jpg'); execFileSync('jpegtran', ['-arithmetic', '-outfile', ar, path.join(DEV, 'c01-q90-420.jpg')]);
  await assert.rejects(E.cropJpeg(mod, new Uint8Array(fs.readFileSync(ar))), (e) => e.kind === 'unsupported'); checks++;
  const p12 = path.join(tmp, 'p12.jpg'); execFileSync('sh', ['-c', `djpeg -pnm "${path.join(DEV, 'c05-q85-gray.jpg')}" | cjpeg -precision 12 > "${p12}"`]);
  await assert.rejects(E.cropJpeg(mod, new Uint8Array(fs.readFileSync(p12))), (e) => e.kind === 'unsupported'); checks++; }
out.push('refused before decoding: a 16000 x 16000 header in a 187 KB file, arithmetic-coded and 12-bit JPEGs; XMP base64 with &#xA; found');

// 7. PNG (L9): every pixel the same as the original area, for the development PNG and other colour types
const py = (code, ...a) => python(['-c', code, ...a], { encoding: 'utf8' }).trim();
const PNGCMP = `import sys, numpy as np
from PIL import Image
o = np.array(Image.open(sys.argv[1])); r = np.array(Image.open(sys.argv[2])); s, fx, fy = map(int, sys.argv[3:6]); x, y, w, h = map(int, sys.argv[6:10])
if s: o = np.swapaxes(o, 0, 1)
if fx: o = o[:, ::-1]
if fy: o = o[::-1]
e = o[y:y+h, x:x+w]
print('same' if e.shape == r.shape and (e == r).all() and Image.open(sys.argv[1]).mode == Image.open(sys.argv[2]).mode else f'diff {e.shape} {r.shape}')`;
const pngs = [path.join(DEV, 'p01.png')];
py(`import sys, numpy as np
from PIL import Image
rng = np.random.default_rng(3); d = sys.argv[1]
Image.fromarray((rng.random((67, 91, 4)) * 65535).astype('uint16')[:, :, 0], 'I;16').save(d + '/g16.png')
Image.fromarray((rng.random((67, 91, 4)) * 255).astype('uint8'), 'RGBA').save(d + '/rgba.png')
Image.fromarray((rng.random((67, 91, 2)) * 255).astype('uint8'), 'LA').save(d + '/la.png')
p = Image.fromarray((rng.random((67, 91)) * 15).astype('uint8'), 'L').convert('P'); p.putpalette([i * 16 % 256 for i in range(48)]); p.save(d + '/p4.png', bits=4)
Image.fromarray(rng.random((67, 91)) > .5).save(d + '/bw.png')`, tmp);
for (const f of ['g16', 'rgba', 'la', 'p4', 'bw']) pngs.push(path.join(tmp, f + '.png'));
for (const src of pngs) {
  const b = new Uint8Array(fs.readFileSync(src)); const info = await E.pngInfo(b);
  for (const [op, rect] of [[E.ID, { x: 5, y: 3, w: Math.floor(info.w / 2), h: Math.floor(info.h / 2) }], [E.OPS.rotRight, null], [E.OPS.flipH, { x: 1, y: 2, w: 20, h: 9 }], [[1, 1, 1], null]]) {
    const r = await E.transformPng(b, { op, rect }); const [W, H] = E.turned(op, info.w, info.h); const q = rect || { x: 0, y: 0, w: W, h: H };
    const res = write('png-out.png', r.bytes); ok(py(PNGCMP, src, res, ...op, q.x, q.y, q.w, q.h) === 'same', `${path.basename(src)} ${op} ${JSON.stringify(rect)}`);
  }
}
out.push(`PNG: ${pngs.length} files (RGB, 16-bit gray, RGBA, gray+alpha, 4-bit palette, 1-bit) x 4 turns/crops, every pixel the same`);

// 8. damaged and wrong files (L11)
await assert.rejects(E.cropJpeg(mod, new Uint8Array(fs.readFileSync(path.join(DEV, 'x01-truncated.jpg')))), (e) => e.kind === 'damaged' || e.kind === 'fatal'); checks++;
await assert.rejects(E.cropJpeg(mod, new Uint8Array(fs.readFileSync(path.join(DEV, 'x02-text-named.jpg')))), (e) => e.kind === 'notjpeg'); checks++;
const cut = new Uint8Array(fs.readFileSync(path.join(DEV, 'p01.png'))).slice(0, 50000);
await assert.rejects(E.transformPng(cut), (e) => e.kind === 'cut'); checks++;
out.push('x01 (cut off) and x02 (text) refused, a cut-off PNG refused');
// an Orientation entry the TIFF rules do not allow (3 SHORTs at an offset outside the EXIF block; a value of 9): read as
// no orientation, said through orientUnread, and the picture still cropped (live check 2026-12-03: a RangeError on
// choosing, and nothing on the page)
{
  const le16 = (n) => [n & 255, n >> 8], le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
  const withExif = (src, type, count, val) => { const t = [0x49, 0x49, ...le16(42), ...le32(8), ...le16(1), ...le16(0x0112), ...le16(type), ...le32(count), ...le32(val), ...le32(0)]; const exif = [...Buffer.from('Exif\0\0', 'latin1'), ...t]; return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif, ...src.subarray(2)]); };
  const src = new Uint8Array(fs.readFileSync(path.join(DEV, 'c01-q90-420.jpg')));
  for (const [what, b] of [['3 SHORTs outside the block', withExif(src, 3, 3, 0xffffff00)], ['a value of 9', withExif(src, 3, 1, 9)], ['a LONG', withExif(src, 4, 1, 6)]]) {
    const fx = E.jpegFacts(b);
    ok(fx && fx.orient === 1 && fx.orientUnread === true, `${what}: no orientation, said as unread (${JSON.stringify(fx && [fx.orient, fx.orientUnread])})`);
    const r = await E.cropJpeg(mod, b, { rect: { x: 0, y: 0, w: 64, h: 64 } });
    ok(r.orient === 1 && r.orientUnread === true && r.w === 64 && r.h === 64 && r.bytes[0] === 0xff && r.bytes[1] === 0xd8, `${what}: cropped all the same (${r.w} x ${r.h})`);
  }
  const good = new Uint8Array(fs.readFileSync(path.join(DEV, 'c02-q75-420-orient6.jpg')));
  ok(E.jpegFacts(good).orient === 6 && E.jpegFacts(good).orientUnread === false, 'a right orientation (6): read, not said as unread');
  out.push('orientation entries against the TIFF rules (3 SHORTs outside the block, 9, a LONG): read as none and said, the picture cropped; a right one read');
}

{ // exifParts and withoutParts: the copy the preview (and Compress PDF) decodes as stored, without the Exif a browser turns by
  const jpg = new Uint8Array(fs.readFileSync(path.join(DEV, 'c02-q75-420-orient6.jpg')));
  const parts = E.exifParts(jpg), segs = E.jpegSegments(jpg);
  ok(parts.length === segs.filter((s) => E.segKind(jpg, s) === 'exif').length && parts.length >= 1, `JPEG: one range per Exif APP1 (${JSON.stringify(parts)})`);
  const cut = new Uint8Array(await E.withoutParts(jpg, parts, 'image/jpeg').arrayBuffer());
  ok(cut.length === jpg.length - parts.reduce((n, [a, b]) => n + b - a, 0) && E.jpegFacts(cut).orient === 1 && E.jpegFacts(cut).w === E.jpegFacts(jpg).w, 'JPEG without its Exif: the rest byte for byte, no orientation, the same frame');
  ok(Buffer.from(cut.subarray(cut.length - 1000)).equals(Buffer.from(jpg.subarray(jpg.length - 1000))), 'JPEG without its Exif: the scan untouched');
  // the same from a Blob, and from first bytes that stop before the scan (null: read more)
  const viaBlob = new Uint8Array(await E.withoutParts(new Blob([jpg]), parts, 'image/jpeg').arrayBuffer());
  ok(Buffer.from(viaBlob).equals(Buffer.from(cut)), 'withoutParts of a Blob = of the bytes');
  const sos = segs.find((s) => s.m === 0xda);
  ok(E.exifParts(jpg.subarray(0, sos.start)) === null && E.exifParts(jpg.subarray(0, sos.start + 4)) === null && JSON.stringify(E.exifParts(jpg.subarray(0, sos.end))) === JSON.stringify(parts), 'JPEG first bytes before the scan header ends: null (read more); with it: the ranges');
  // a PNG: eXIf before IDAT is a range, eXIf after it is not (Chrome 143 turns by the first only, 2026-12-20)
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const body = Buffer.concat([Buffer.from(t, 'latin1'), d]), o = Buffer.alloc(4); o.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(body)); return Buffer.concat([o, body, c]); };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr = chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])), ex = chunk('eXIf', Buffer.from('MM\x00\x2a\x00\x00\x00\x08\x00\x00', 'latin1'));
  const idat = chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])), iend = chunk('IEND', Buffer.alloc(0));
  const early = new Uint8Array(Buffer.concat([sig, ihdr, ex, idat, iend])), late = new Uint8Array(Buffer.concat([sig, ihdr, idat, ex, iend]));
  const at = sig.length + ihdr.length;
  ok(JSON.stringify(E.exifParts(early)) === JSON.stringify([[at, at + ex.length]]) && JSON.stringify(E.exifParts(late)) === '[]', `PNG: eXIf before IDAT a range, after it none (${JSON.stringify([E.exifParts(early), E.exifParts(late)])})`);
  ok(Buffer.from(await E.withoutParts(early, E.exifParts(early), 'image/png').arrayBuffer()).equals(Buffer.concat([sig, ihdr, idat, iend])), 'PNG without its eXIf: the other chunks byte for byte');
  ok(E.exifParts(early.subarray(0, at + 4)) === null && JSON.stringify(E.exifParts(new Uint8Array([0x52, 0x49, 0x46, 0x46]))) === '[]', 'PNG cut before IDAT: null; not a JPEG or PNG: []');
  // only the Exif goes (2026-12-20: a sample of Exif alone would pass a filter that took XMP too): a JPEG with an
  // XMP APP1, an ICC APP2, another APP1 and a second Exif APP1 around the first keeps every segment but the two Exif ones
  {
    const seg = (m, payload) => { const p = Buffer.from(payload, 'latin1'); return Buffer.concat([Buffer.from([0xff, m, (p.length + 2) >> 8, (p.length + 2) & 255]), p]); };
    const xmp = seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><tiff:Orientation>6</tiff:Orientation></x:xmpmeta>');
    const icc = seg(0xe2, 'ICC_PROFILE\0\x01\x01' + 'p'.repeat(300)), other = seg(0xe1, 'OTHER\0 an APP1 of no known kind');
    const ex2 = seg(0xe1, 'Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x03\0\0\0\0\0\0');
    const mixed = new Uint8Array(Buffer.concat([Buffer.from(jpg.subarray(0, 2)), xmp, icc, Buffer.from(jpg.subarray(2, sos.start)), other, ex2, Buffer.from(jpg.subarray(sos.start))]));
    const ms = E.jpegSegments(mixed), kinds = (b) => E.jpegSegments(b).map((s) => E.segKind(b, s));
    const mp = E.exifParts(mixed), left = new Uint8Array(await E.withoutParts(mixed, mp, 'image/jpeg').arrayBuffer());
    ok(JSON.stringify(mp) === JSON.stringify(ms.filter((s) => E.segKind(mixed, s) === 'exif').map((s) => [s.start, s.end])) && mp.length === parts.length + 1, `JPEG with XMP, ICC and two Exif: the ranges are the Exif segments only (${JSON.stringify(mp)})`);
    ok(JSON.stringify(kinds(left)) === JSON.stringify(kinds(mixed).filter((k) => k !== 'exif')) && kinds(left).includes('xmp') && kinds(left).includes('icc') && kinds(left).includes('app1'), `JPEG with XMP, ICC and two Exif: every other segment stays (${kinds(mixed).join(' ')} -> ${kinds(left).join(' ')})`);
    for (const s of [xmp, icc, other]) ok(Buffer.from(left).includes(s), `JPEG with XMP, ICC and two Exif: the ${s.subarray(4, 15).toString('latin1').replace(/\0/g, '')} segment byte for byte`);
    ok(left.length === mixed.length - mp.reduce((n, [a, b]) => n + b - a, 0) && Buffer.from(left.subarray(left.length - 1000)).equals(Buffer.from(mixed.subarray(mixed.length - 1000))), 'JPEG with XMP, ICC and two Exif: the rest byte for byte');
  }
  out.push('exifParts / withoutParts: JPEG Exif APP1 and PNG eXIf before IDAT taken out, the rest byte for byte (XMP, ICC and other APP1 kept); first bytes before the scan or IDAT ask for more');
}

out.push(`hidden pixels (F4): shown = brought back by a larger header in ${nHidden} results; 0 for keep-inside crops and for turns and flips`);
fs.rmSync(tmp, { recursive: true, force: true });
for (const l of out) console.log(l);
console.log(`crop engine: ${checks} checks passed`);
