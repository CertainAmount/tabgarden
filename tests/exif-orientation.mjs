// The Exif orientation read one way: src/exif-orientation.js (Images to PDF, HEIC to JPG) and Crop & Rotate Image's own
// copy in its worker (src/crop-engine.js exifOrientation) get the same TIFF blocks and must give the same answers,
// in both byte orders; then the JPEG walk (jpegOrientation) on the same blocks inside an APP1. The blocks: every
// value 0 to 9 as one SHORT, and the damaged forms of the 2026-12-03 reviews (count 3 with the value inline or
// stored elsewhere inside or past the block, LONG, SSHORT, the IFD running past the block, an IFD offset under 8,
// no tag, a cut block, a block that is not TIFF). Before that day, Images to PDF and HEIC to JPG read count 3 with
// value 6 as 6 (the "was" column below; this test fails on that reading).
// Run: node tests/exif-orientation.mjs
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), SRC = path.join(HERE, '..', 'src');
const X = await import(pathToFileURL(path.join(SRC, 'exif-orientation.js')).href);
const C = await import(pathToFileURL(path.join(SRC, 'crop-engine.js')).href);

// a TIFF block: header, IFD0 at `ifdAt` with the entries given ([tag, type, count, value or offset]), next IFD 0,
// then `tail` bytes (a place for values stored elsewhere)
function block(le, entries, { ifdAt = 8, tail = 16, cut = 0, magic = 42, n = entries.length } = {}) {
  const size = ifdAt + 2 + 12 * entries.length + 4 + tail;
  const b = new Uint8Array(size), v = new DataView(b.buffer);
  b.set(le ? [0x49, 0x49] : [0x4d, 0x4d]);
  v.setUint16(2, magic, le); v.setUint32(4, ifdAt, le);
  if (ifdAt + 2 <= size) v.setUint16(ifdAt, n, le);
  entries.forEach(([tag, type, count, val], i) => {
    const p = ifdAt + 2 + 12 * i;
    v.setUint16(p, tag, le); v.setUint16(p + 2, type, le); v.setUint32(p + 4, count, le);
    if (type === 3 && count <= 2) v.setUint16(p + 8, val, le); else v.setUint32(p + 8, val, le);
  });
  for (let i = size - tail; i < size; i += 2) v.setUint16(i, 6, le); // a 6 wherever a value stored elsewhere points
  return cut ? b.subarray(0, size - cut) : b;
}
const OR = 0x0112;
const cases = [];
for (const le of [true, false]) {
  const o = le ? 'II' : 'MM';
  for (let k = 0; k <= 9; k++) cases.push([`${o} SHORT ${k}`, block(le, [[0x010f, 2, 4, 0], [OR, 3, 1, k]])]);
  const at = 8 + 2 + 24 + 4; // the tail of a two-entry IFD
  cases.push([`${o} count 3, value inline`, block(le, [[0x010f, 2, 4, 0], [OR, 3, 3, 6]])]);
  cases.push([`${o} count 3, value in the block`, block(le, [[0x010f, 2, 4, 0], [OR, 3, 3, at]])]);
  cases.push([`${o} count 3, value past the block`, block(le, [[0x010f, 2, 4, 0], [OR, 3, 3, 5000]])]);
  cases.push([`${o} count 2`, block(le, [[OR, 3, 2, 6]])]);
  cases.push([`${o} count 0`, block(le, [[OR, 3, 0, 6]])]);
  cases.push([`${o} LONG 6`, block(le, [[OR, 4, 1, 6]])]);
  cases.push([`${o} SSHORT 6`, block(le, [[OR, 8, 1, 6]])]);
  cases.push([`${o} no tag`, block(le, [[0x010f, 2, 4, 0]])]);
  cases.push([`${o} IFD says 40 entries`, block(le, [[OR, 3, 1, 6]], { n: 40 })]);
  cases.push([`${o} IFD cut before next pointer`, block(le, [[OR, 3, 1, 6]], { tail: 0, cut: 2 })]);
  cases.push([`${o} IFD offset 4`, block(le, [[OR, 3, 1, 6]], { ifdAt: 4, tail: 32 })]);
  cases.push([`${o} not TIFF (magic 43)`, block(le, [[OR, 3, 1, 6]], { magic: 43 })]);
  cases.push([`${o} 6 bytes`, block(le, [[OR, 3, 1, 6]]).subarray(0, 6)]);
}
cases.push(['XX byte order', Uint8Array.of(0x58, 0x58, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0)]);

// the same block inside a JPEG: SOI, APP0, APP1 "Exif\0\0" + block, then SOS and EOI
function jpeg(t) {
  const app0 = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const len = 2 + 6 + t.length;
  return Uint8Array.from([0xff, 0xd8, ...app0, 0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...t, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
}
// the reading before 2026-12-03 (images-to-pdf.js jpegOrientation): the first entry with the tag, its SHORT value
function was(t) {
  try {
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength), le = v.getUint16(0) === 0x4949;
    const ifd = v.getUint32(4, le), n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (v.getUint16(e, le) === OR) { const o = v.getUint16(e + 8, le); return o >= 1 && o <= 8 ? o : 1; } }
  } catch { /* outside the block */ }
  return 1;
}

const lines = [];
let checks = 0, changed = 0;
for (const [name, t] of cases) {
  const x = X.tiffOrientation(t);
  const j = jpeg(t), segs = C.jpegSegments(j), seen = {};
  const c = C.exifOrientation(j, segs, seen);
  assert.deepEqual([x.o, x.unread], [c, !!seen.unread], `${name}: exif-orientation.js ${x.o}/${x.unread}, crop-engine.js ${c}/${!!seen.unread}`); checks++;
  assert.equal(X.jpegOrientation(j), x.o, `${name}: jpegOrientation`); checks++;
  assert.equal(X.jpegOrientation(j.buffer), x.o, `${name}: jpegOrientation of an ArrayBuffer`); checks++;
  const w = was(t);
  if (w !== x.o) changed++;
  lines.push(`${name.padEnd(36)} ${String(x.o).padStart(2)}${x.unread ? ' unread' : '       '}  was ${w}`);
}
// the rule itself (not only the two copies agreeing)
const get = (name) => X.tiffOrientation(cases.find(([n]) => n === name)[1]);
for (const o of ['II', 'MM']) {
  for (let k = 1; k <= 8; k++) assert.deepEqual(get(`${o} SHORT ${k}`), { o: k, unread: false }, `${o} SHORT ${k}`);
  for (const n of [`${o} SHORT 0`, `${o} SHORT 9`, `${o} count 3, value inline`, `${o} count 3, value in the block`, `${o} count 3, value past the block`, `${o} LONG 6`, `${o} SSHORT 6`, `${o} count 2`, `${o} count 0`]) assert.deepEqual(get(n), { o: 1, unread: true }, n);
  for (const n of [`${o} no tag`, `${o} IFD says 40 entries`, `${o} IFD cut before next pointer`, `${o} IFD offset 4`, `${o} not TIFF (magic 43)`, `${o} 6 bytes`]) assert.deepEqual(get(n), { o: 1, unread: false }, n);
  checks += 23;
}
// a JPEG walk that stops where it should: the segment longer than the file, an APP1 "Exif" without its two NULs, a fill
// byte before the marker, a JPEG without SOI
const t6 = block(true, [[OR, 3, 1, 6]]), j6 = jpeg(t6);
assert.equal(X.jpegOrientation(j6), 6); checks++;
assert.equal(X.jpegOrientation(j6.subarray(0, 40)), 1, 'APP1 longer than the file'); checks++;
const noNul = j6.slice(); noNul[20 + 8] = 0x41; assert.equal(X.jpegOrientation(noNul), 1, '"Exif" not followed by two NULs'); checks++;
const fill = Uint8Array.from([0xff, 0xd8, 0xff, ...j6.subarray(2)]); assert.equal(X.jpegOrientation(fill), 6, 'fill byte before APP0'); checks++;
assert.equal(X.jpegOrientation(j6.subarray(2)), 1, 'no SOI'); checks++;

// shownSize (Resize Image's list): the size from the first bytes, sides swapped for orientation 5 to 8 in a JPEG; "more"
// when a JPEG's frame header lies past the bytes given; null where the browser must say (PNG or WebP with Exif, GIF,
// BMP, not a picture). The page checks the same against the files it saves (tests/resize-image-e2e.cjs).
const sof = (w, h) => [0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
const seg = (m, n) => { const len = n + 2; return [0xff, m, len >> 8, len & 255, ...new Array(n).fill(0x41)]; };
const jpg = (pre, w, h) => Uint8Array.from([0xff, 0xd8, ...pre, ...sof(w, h), 0xff, 0xda, 0, 2, 0xff, 0xd9]);
const app1 = (t) => { const len = 2 + 6 + t.length; return [0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...t]; };
const shown = [];
for (let k = 1; k <= 8; k++) for (const le of [true, false]) shown.push([`JPEG ${le ? 'II' : 'MM'} orientation ${k}`, jpg(app1(block(le, [[OR, 3, 1, k]])), 400, 300), k >= 5 ? { width: 300, height: 400 } : { width: 400, height: 300 }]);
shown.push(['JPEG orientation as LONG (not read)', jpg(app1(block(true, [[OR, 4, 1, 6]])), 400, 300), { width: 400, height: 300 }]);
shown.push(['JPEG without Exif', jpg([], 65535, 1), { width: 65535, height: 1 }]);
const longApp = [...seg(0xe2, 65000), ...seg(0xe2, 65000)];
const bigHead = jpg([...app1(block(true, [[OR, 3, 1, 8]])), ...longApp], 1200, 800);
shown.push(['JPEG, frame header after 130 KB, first 64 KB', bigHead.subarray(0, 1 << 16), { more: true }]);
shown.push(['JPEG, frame header after 130 KB, whole', bigHead, { width: 800, height: 1200 }]);
shown.push(['JPEG cut inside its frame header', jpg([], 400, 300).subarray(0, 8), null]); // (12 bytes needed at least)
const cutSof = jpg(seg(0xe0, 4), 400, 300); shown.push(['JPEG cut inside its frame header (after APP0)', cutSof.subarray(0, 14), { more: true }]);
shown.push(['JPEG: scan before any frame header', Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]), null]);
shown.push(['JPEG: height 0 (set by DNL)', jpg([], 400, 0), null]);
const be32b = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chunk = (type, data) => [...be32b(data.length), ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
const PNGSIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ihdr = (w, h) => chunk('IHDR', [...be32b(w), ...be32b(h), 8, 2, 0, 0, 0]);
const tiff6 = [...block(false, [[OR, 3, 1, 6]])];
shown.push(['PNG', Uint8Array.from([...PNGSIG, ...ihdr(500, 200), ...chunk('IDAT', [1, 2, 3]), ...chunk('IEND', [])]), { width: 500, height: 200 }]);
shown.push(['PNG with eXIf before its data', Uint8Array.from([...PNGSIG, ...ihdr(500, 200), ...chunk('eXIf', tiff6), ...chunk('IDAT', [1]), ...chunk('IEND', [])]), null]);
shown.push(['PNG with text before its data', Uint8Array.from([...PNGSIG, ...ihdr(500, 200), ...chunk('tEXt', [...'Comment\0hi'].map((c) => c.charCodeAt(0))), ...chunk('IDAT', [1])]), { width: 500, height: 200 }]);
shown.push(['PNG whose chunks run past the bytes before IDAT', Uint8Array.from([...PNGSIG, ...ihdr(500, 200), ...be32b(100000), 0x7a, 0x54, 0x58, 0x74, 1, 2]), null]);
const le24b = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const riff = (body) => Uint8Array.from([0x52, 0x49, 0x46, 0x46, ...le24b(body.length + 4), 0, 0x57, 0x45, 0x42, 0x50, ...body]);
const vp8x = (flags, w, h) => [0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, flags, 0, 0, 0, ...le24b(w - 1), ...le24b(h - 1)];
shown.push(['WebP VP8X without Exif', riff([...vp8x(0x10, 640, 480), ...new Array(8).fill(0)]), { width: 640, height: 480 }]);
shown.push(['WebP VP8X with Exif', riff([...vp8x(0x08, 640, 480), ...new Array(8).fill(0)]), null]);
const vp8l = (w, h) => { const v = ((w - 1) | ((h - 1) << 14)) >>> 0; return [0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f, v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255, 0, 0, 0, 0, 0]; };
shown.push(['WebP VP8L', riff(vp8l(300, 7)), { width: 300, height: 7 }]);
shown.push(['GIF', Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 20, 0, 0, 0, 0, 0x3b]), null]);
shown.push(['BMP', Uint8Array.from([0x42, 0x4d, ...new Array(52).fill(0)]), null]);
shown.push(['not a picture', new TextEncoder().encode('hello, this is text'), null]);
shown.push(['8 bytes', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0, 0]), null]);
shown.push(['PNG with eXIf after its data (not looked for: Chromium does not turn by it)', Uint8Array.from([...PNGSIG, ...ihdr(500, 200), ...chunk('IDAT', [1]), ...chunk('eXIf', tiff6), ...chunk('IEND', [])]), { width: 500, height: 200 }]);
{ // the first SHOWN_HEAD bytes: a frame header just inside them is read, one just past them is said ({ error: 'head' })
  const fill = (n) => { const out = []; while (n > 0) { const k = Math.min(n, 65533); out.push(seg(0xe2, k - 4)); n -= k; } return out.flat(); };
  const H = X.SHOWN_HEAD, inside = jpg(fill(H - 2 - 200), 640, 480), past = jpg(fill(H + 1000), 640, 480);
  shown.push(['JPEG, frame header inside the first SHOWN_HEAD bytes', inside, { width: 640, height: 480 }]);
  shown.push(['JPEG, frame header past the first SHOWN_HEAD bytes', past, { error: 'head' }]);
  shown.push(['the same, given only its first SHOWN_HEAD - 1 bytes', past.subarray(0, H - 1), { more: true }]);
}
for (const [name, b, want] of shown) { assert.deepEqual(X.shownSize(b), want, `shownSize: ${name}`); checks++; }
// naturalSize: what the browser says of an Image, and an end when it says nothing (a clock of its own: no waiting here)
{
  const fakeEnv = (behave) => {
    const env = { timers: [], revoked: 0, cleared: 0, made: [] };
    env.URL = { createObjectURL: () => 'blob:x', revokeObjectURL: () => { env.revoked++; } };
    env.setTimeout = (fn, ms) => { env.timers.push({ fn, ms }); return env.timers.length; };
    env.clearTimeout = () => { env.cleared++; };
    env.Image = class { constructor() { env.made.push(this); } set src(v) { this._src = v; if (v && behave !== 'never') queueMicrotask(() => (behave === 'load' ? (this.naturalWidth = 1200, this.naturalHeight = 900, this.onload && this.onload()) : this.onerror && this.onerror())); } get src() { return this._src; } };
    return env;
  };
  const e1 = fakeEnv('load'); assert.deepEqual(await X.naturalSize({}, e1), { w: 1200, h: 900 }, 'naturalSize: load'); assert.equal(e1.revoked, 1); assert.equal(e1.cleared, 1);
  const e2 = fakeEnv('error'); assert.deepEqual(await X.naturalSize({}, e2), { err: 'bad' }, 'naturalSize: error'); assert.equal(e2.revoked, 1);
  const e3 = fakeEnv('never'); const p3 = X.naturalSize({}, e3); await null;
  assert.equal(e3.timers.length, 1, 'naturalSize: one timer'); assert.equal(e3.timers[0].ms, X.NATURAL_WAIT_MS, 'naturalSize: waits NATURAL_WAIT_MS');
  e3.timers[0].fn(); assert.deepEqual(await p3, { err: 'slow' }, 'naturalSize: no answer -> slow'); assert.equal(e3.revoked, 1); assert.equal(e3.made[0].src, '', 'naturalSize: the Image let go');
  e3.made[0].onload?.(); // a late answer changes nothing (handlers taken away)
  checks += 11;
}
// pictureInfo moved here from src/epub-edit.js (2026-12-14): the page of Edit EPUB Metadata still gets the same function
const E = await import(pathToFileURL(path.join(SRC, 'epub-edit.js')).href);
assert.equal(E.pictureInfo, X.pictureInfo, 'epub-edit.js exports the pictureInfo of exif-orientation.js'); checks++;
console.log(lines.join('\n'));
console.log(`exif orientation: ${cases.length} blocks, ${shown.length} headers read by shownSize, src/exif-orientation.js = src/crop-engine.js on each, ${changed} read differently from before 2026-12-03; ${checks} checks passed`);
