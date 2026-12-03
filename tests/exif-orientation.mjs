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
console.log(lines.join('\n'));
console.log(`exif orientation: ${cases.length} blocks, src/exif-orientation.js = src/crop-engine.js on each, ${changed} read differently from before 2026-12-03; ${checks} checks passed`);
