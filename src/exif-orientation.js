// The Exif orientation of a picture (tag 0x0112 in the first IFD of the TIFF block), read one way for Images to PDF
// (a JPEG's APP1) and HEIC to JPG (the Exif of a PNG or WebP); and the size in pixels a picture's header gives
// (pictureInfo: Edit EPUB Metadata's cover pictures; shownSize: Resize Image's list, before Start). The rule is the one Crop & Rotate Image reads by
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

// ---------- the size in pixels a header gives ----------
// (pictureInfo was in src/epub-edit.js until 2026-12-14; it reads the same as there)
const be16 = (b, o) => (b[o] << 8) | b[o + 1], be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const le16 = (b, o) => b[o] | (b[o + 1] << 8), le24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
// the type and size in pixels a picture's header gives (PNG IHDR; JPEG: the first SOFn frame header; GIF logical screen;
// WebP VP8, VP8L or VP8X); null when the bytes are none of these or the header is cut off
export function pictureInfo(b) {
  if (!b || b.length < 12) return null;
  const ok = (type, width, height) => (width > 0 && height > 0 ? { type, width, height } : null);
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b.length >= 24 && ascii(b, 12, 4) === 'IHDR') return ok('image/png', be32(b, 16), be32(b, 20));
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let p = 2; p + 4 <= b.length;) {
      if (b[p] !== 0xff) return null;
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      if (m === 0xd9 || m === 0xda) return null;
      const len = be16(b, p + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return p + 9 <= b.length ? ok('image/jpeg', be16(b, p + 7), be16(b, p + 5)) : null;
      p += 2 + len;
    }
    return null;
  }
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return ok('image/gif', le16(b, 6), le16(b, 8));
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' && b.length >= 30) {
    const c = ascii(b, 12, 4);
    if (c === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok('image/webp', le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
    if (c === 'VP8L' && b[20] === 0x2f) { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return ok('image/webp', (v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1); }
    if (c === 'VP8X') return ok('image/webp', le24(b, 24) + 1, le24(b, 27) + 1);
  }
  return null;
}

// shownSize(b): the width and height the browser shows a picture at (its naturalWidth and naturalHeight, what Resize
// Image draws from), read from the first bytes b of the file without decoding it (at most SHOWN_HEAD of them), as
//   { width, height }   a JPEG (the first SOFn, the sides swapped for Exif orientation 5 to 8, read by jpegOrientation:
//                       the rule the browser turns a JPEG by), a PNG without eXIf before its image data, a WebP with no
//                       Exif (VP8, VP8L, or VP8X without the Exif flag). (A PNG's eXIf after its image data is not looked
//                       for: Chromium does not turn the picture by it, tests/resize-image-e2e.cjs exif6-late.png)
//   { more: true }      a JPEG whose frame header is not within b (a long Exif or XMP block first): read more bytes
//   { error: 'head' }   a JPEG whose frame header is not within its first SHOWN_HEAD bytes (the page says so)
//   null                anything else: a PNG with eXIf (or with chunks running past b before its data), a WebP with
//                       Exif, GIF, BMP, AVIF, not a picture. Whether a browser turns those by their Exif, or takes a
//                       GIF's screen or frame size, is left to the browser: the caller asks it (naturalSize below)
export const SHOWN_HEAD = 8 * 1048576;
export function shownSize(b) {
  if (!b || b.length < 12) return null;
  if (b.length > SHOWN_HEAD) b = b.subarray(0, SHOWN_HEAD);
  if (b[0] === 0xff && b[1] === 0xd8) {
    const i = pictureInfo(b);
    if (!i) return !frameAfter(b) ? null : b.length >= SHOWN_HEAD ? { error: 'head' } : { more: true };
    const o = jpegOrientation(b);
    return o >= 5 ? { width: i.height, height: i.width } : { width: i.width, height: i.height };
  }
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') {
    for (let p = 8; p + 8 <= b.length;) {
      const t = ascii(b, p + 4, 4);
      if (t === 'eXIf') return null;
      if (t === 'IDAT') { const i = pictureInfo(b); return i ? { width: i.width, height: i.height } : null; }
      p += 12 + be32(b, p);
    }
    return null;
  }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    if (ascii(b, 12, 4) === 'VP8X' && (b.length < 21 || b[20] & 0x08)) return null;
    const i = pictureInfo(b);
    return i ? { width: i.width, height: i.height } : null;
  }
  return null;
}
// a JPEG whose markers are well formed up to the end of b with no frame header or scan yet (so more bytes may hold it)
function frameAfter(b) {
  for (let p = 2; ;) {
    if (p + 4 > b.length) return true;
    if (b[p] !== 0xff) return false;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    if (m === 0xd9 || m === 0xda) return false;
    const len = be16(b, p + 2);
    if (len < 2) return false;
    p += 2 + len;
  }
}

// naturalSize(blob, env): the size the browser gives an Image of the file once it has loaded it (not drawn), for what
// shownSize leaves to the browser: { w, h }, or { err: 'bad' } (not a picture it opens), or { err: 'slow' } when neither
// load nor error has come within NATURAL_WAIT_MS (the Image is let go then, so the next file is read). env holds what it
// uses of the page (Image, URL, setTimeout, clearTimeout): the page gives globalThis, tests/exif-orientation.mjs an Image
// that never answers and a clock of its own.
export const NATURAL_WAIT_MS = 20000;
export function naturalSize(blob, env = globalThis) {
  return new Promise((resolve) => {
    const url = env.URL.createObjectURL(blob), img = new env.Image();
    let timer = null, over = false;
    const done = (r) => { if (over) return; over = true; env.clearTimeout(timer); env.URL.revokeObjectURL(url); img.onload = img.onerror = null; img.src = ''; resolve(r); };
    img.onload = () => done(img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : { err: 'bad' });
    img.onerror = () => done({ err: 'bad' });
    timer = env.setTimeout(() => done({ err: 'slow' }), NATURAL_WAIT_MS);
    img.src = url;
  });
}
