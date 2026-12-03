// The Exif orientation of a picture (tag 0x0112 in the first IFD of the TIFF block), read one way for Images to PDF
// (a JPEG's APP1) and HEIC to JPG (the Exif of a PNG or WebP). The rule is the one Crop & Rotate Image reads by
// (src/crop-engine.js exifOrientation, which runs in its worker and keeps its own copy; tests/exif-orientation.mjs
// gives both the same blocks and wants the same answers): the tag counts only when it is one SHORT (type 3, count 1)
// with a value 1 to 8, and its IFD lies whole inside the block. A tag of another type or count, or another value, is
// read as no turn (1) and marked unread; a block that cannot be read (too short, no II or MM, an IFD outside it) has
// no orientation (1). (Before 2026-12-03 these two readers took the value of a tag of any type or count: a tag with
// count 3 and its value stored elsewhere still turned the picture.) No DOM here: Node tests import it.

// tiffOrientation(t): { o, unread } for the TIFF bytes t (Uint8Array, from "II" or "MM" on)
export function tiffOrientation(t) {
  const none = { o: 1, unread: false };
  if (!t || t.length < 8) return none;
  const le = t[0] === 0x49 && t[1] === 0x49, be = t[0] === 0x4d && t[1] === 0x4d;
  if (!le && !be) return none;
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  if (u16(2) !== 42) return none;
  const ok = (o, n) => o >= 8 && o + n <= t.length;
  const ifd = u32(4);
  if (!ok(ifd, 2)) return none;
  const n = u16(ifd);
  if (!ok(ifd, 2 + 12 * n + 4)) return none;
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + 12 * i;
    if (u16(p) !== 0x0112) continue;
    if (u16(p + 2) !== 3 || u32(p + 4) !== 1) return { o: 1, unread: true };
    const o = u16(p + 8);
    return o >= 1 && o <= 8 ? { o, unread: false } : { o: 1, unread: true };
  }
  return none;
}

// jpegOrientation(buf): the orientation of a JPEG (ArrayBuffer or Uint8Array), 1 = upright. The first APP1 that
// starts "Exif\0\0" is read, and only within its own length; a file that ends inside that segment counts as upright.
export function jpegOrientation(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return 1;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2 || p + 2 + len > b.length) return 1;
    if (m === 0xe1 && len >= 8 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66 && b[p + 8] === 0 && b[p + 9] === 0) {
      return tiffOrientation(b.subarray(p + 10, p + 2 + len)).o;
    }
    if (m === 0xda) return 1;
    p += 2 + len;
  }
  return 1;
}
