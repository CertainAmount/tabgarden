// Crop and Rotate JPG: everything that does not need the page (no DOM). Used by the worker (src/crop-worker.js),
// by the page for the numbers it shows before a run, and by the tests in Node (tests/crop.mjs).
//
// JPEG: the DCT coefficients are moved by IJG libjpeg's transupp (src/jpegtran/jpegtran.wasm); this file chooses
// the transform, works out where the crop really starts (the top-left corner must sit on the iMCU grid, 8 or 16 px)
// and which metadata goes back into the file. PNG: decoded and written again here with the same colour type and
// bit depth, so every pixel stays the same. WebP is not handled here (the worker encodes it again with the browser).

// ---------- the eight orientations as [transpose, flip left-right, flip top-bottom], applied in that order ----------
// JXFORM codes of libjpeg's transupp.h: 0 none, 1 flip_h, 2 flip_v, 3 transpose, 4 transverse, 5 rot_90, 6 rot_180, 7 rot_270
const XFORM = ['000', '010', '001', '100', '111', '110', '011', '101'];
export const ID = [0, 0, 0];
export const OPS = { rotRight: [1, 1, 0], rotLeft: [1, 0, 1], flipH: [0, 1, 0], flipV: [0, 0, 1], rot180: [0, 1, 1] };
// EXIF Orientation 1-8 → the transform that turns the stored image into the one viewers show
const ORIENT = { 1: '000', 2: '010', 3: '011', 4: '001', 5: '100', 6: '110', 7: '111', 8: '101' };
export const orientOp = (o) => (ORIENT[o] || '000').split('').map(Number);
// a then b
export function compose(a, b) {
  const [sa, xa, ya] = a, [sb, xb, yb] = b;
  return [sa ^ sb, (sb ? ya : xa) ^ xb, (sb ? xa : ya) ^ yb];
}
export const xformOf = (op) => XFORM.indexOf(op.join(''));
export const turned = (op, w, h) => (op[0] ? [h, w] : [w, h]);
const TRIM_RIGHT = new Set([1, 4, 5, 6]), TRIM_BOTTOM = new Set([2, 4, 6, 7]);

// What libjpeg will do with a crop, worked out the same way as jtransform_request_workspace (transupp.c) so the page
// can show it before the run; the worker checks the engine's answer against it.
//   stored: { w, h, gw, gh } as stored in the file (gw × gh = iMCU), op: the whole transform (orientation, then the
//   user's turns), rect: { x, y, w, h } in the turned image or null for the whole image, fit: 'grow' (corner moved
//   up and left to the grid: more is kept, the default of jpegtran) or 'shrink' (corner moved down and right: only
//   what is inside the selection is kept).
export function planJpeg(stored, op, rect, fit = 'grow') {
  const xform = xformOf(op);
  const [W, H] = turned(op, stored.w, stored.h);
  const [gw, gh] = turned(op, stored.gw, stored.gh);
  // A transform that has to move a partly filled edge block drops it (jpegtran -trim). Every such transform turns
  // that edge to the left or top of the picture as shown, and libjpeg counts crop positions from the first whole
  // block after it: its x = 0 is offX px into the turned picture (offX = 0 when nothing is dropped).
  const offX = TRIM_RIGHT.has(xform) ? W % gw : 0, offY = TRIM_BOTTOM.has(xform) ? H % gh : 0;
  const r = rect && (rect.x || rect.y || rect.w !== W || rect.h !== H) ? rect : null;
  if (r && (r.x < 0 || r.y < 0 || r.w < 1 || r.h < 1 || r.x + r.w > W || r.y + r.h > H)) return { error: 'outside', W, H, gw, gh };
  const base = { xform, W, H, gw, gh, offX, offY };
  if (!r) return { ...base, crop: false, req: { x: 0, y: 0, w: W, h: H }, ex: 0, ey: 0, x: offX, y: offY, w: W - offX, h: H - offY, extra: [0, 0], cut: [0, 0, 0, 0], dropped: [offX, offY], hidden: [0, 0], hiddenColour: [0, 0] };
  // the part of the selection inside a dropped strip is lost; the rest in libjpeg's frame
  const lostL = Math.max(0, offX - r.x), lostT = Math.max(0, offY - r.y);
  if (r.w <= lostL || r.h <= lostT) return { ...base, error: 'narrow' };
  let ex = r.x + lostL - offX, ey = r.y + lostT - offY, ew = r.w - lostL, eh = r.h - lostT, cut = [0, 0, 0, 0];
  const FW = W - offX, FH = H - offY; // the picture in libjpeg's frame
  if (fit === 'shrink') {
    // nothing outside the selection may stay in the file: the corner moves down and right to the grid, and the right
    // and bottom ends move back to the grid too (the last block of a crop that ends inside it still holds the pixels
    // beyond the end), except where the selection reaches the edge of the picture itself
    const dx = (gw - (ex % gw)) % gw, dy = (gh - (ey % gh)) % gh;
    if (ew <= dx || eh <= dy) return { ...base, error: 'narrow' };
    ex += dx; ey += dy; ew -= dx; eh -= dy;
    const endX = ex + ew, endY = ey + eh;
    const dr = endX < FW ? endX % gw : 0, db = endY < FH ? endY % gh : 0;
    if (ew <= dr || eh <= db) return { ...base, error: 'narrow' };
    ew -= dr; eh -= db; cut = [dx, dy, dr, db];
  }
  const req = { x: ex, y: ey, w: ew, h: eh };
  const extra = [ex % gw, ey % gh];
  let x = ex - extra[0], y = ey - extra[1], w = ew + extra[0], h = eh + extra[1];
  // -trim in libjpeg's frame, against the full size (transupp.c trim_right_edge / trim_bottom_edge)
  let dr = 0, db = 0; const cols = Math.floor(w / gw), rows = Math.floor(h / gh);
  if (TRIM_RIGHT.has(xform) && cols > 0 && x / gw + cols === Math.floor(W / gw)) { dr = w - cols * gw; w = cols * gw; }
  if (TRIM_BOTTOM.has(xform) && rows > 0 && y / gh + rows === Math.floor(H / gh)) { db = h - rows * gh; h = rows * gh; }
  // pixels beyond the right and bottom ends that stay in the file's last blocks (viewers do not draw them, but a
  // program that ignores the size in the header can): the rest of the last 8-pixel brightness block in full, and the
  // colour up to the end of the iMCU (16 px when colour is stored at half size). None where the crop ends at the
  // picture's own edge (what lies beyond is the encoder's padding, not picture).
  const beyond = (end, full, n, g) => (end >= full ? [0, 0] : [Math.min((8 - (n % 8)) % 8, full - end), Math.min((g - (n % g)) % g, full - end)]);
  const [hx, cx] = beyond(x + w, FW, w, gw), [hy, cy] = beyond(y + h, FH, h, gh);
  return { ...base, crop: true, req, ex: x, ey: y, x: x + offX, y: y + offY, w, h, extra, cut, dropped: [lostL + dr, lostT + db], hidden: [hx, hy], hiddenColour: [cx, cy] };
}

// ---------- JPEG markers ----------
// Segments before the first SOS: { m (marker byte), start, end, data: [start, end) of the payload }
export function jpegSegments(b) {
  if (b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return null;
  const segs = []; let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xFF) return null;
    while (b[p + 1] === 0xFF && p + 2 < b.length) p++; // fill bytes
    const m = b[p + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2 || p + 2 + len > b.length) return null;
    segs.push({ m, start: p, end: p + 2 + len, data: [p + 4, p + 2 + len] });
    if (m === 0xDA) break;
    p += 2 + len;
  }
  return segs;
}
const ascii = (b, s, n) => String.fromCharCode(...b.subarray(s, Math.min(b.length, s + n)));
const startsWith = (b, s, str) => ascii(b, s, str.length) === str;
export const EXIF_ID = 'Exif\0\0', XMP_ID = 'http://ns.adobe.com/xap/1.0/\0', XMP_EXT_ID = 'http://ns.adobe.com/xmp/extension/\0', PS_ID = 'Photoshop 3.0\0', ICC_ID = 'ICC_PROFILE\0';
export function segKind(b, s) {
  const [d] = s.data;
  if (s.m === 0xE0) return startsWith(b, d, 'JFIF\0') ? 'jfif' : startsWith(b, d, 'JFXX\0') ? 'jfxx' : 'app0';
  if (s.m === 0xE1) return startsWith(b, d, EXIF_ID) ? 'exif' : startsWith(b, d, XMP_ID) ? 'xmp' : startsWith(b, d, XMP_EXT_ID) ? 'xmpext' : 'app1';
  if (s.m === 0xE2) return startsWith(b, d, ICC_ID) ? 'icc' : startsWith(b, d, 'MPF\0') ? 'mpf' : startsWith(b, d, 'FPXR\0') ? 'fpxr' : 'app2';
  if (s.m === 0xED) return startsWith(b, d, PS_ID) ? 'photoshop' : 'app13';
  if (s.m === 0xEE) return startsWith(b, d, 'Adobe') ? 'adobe' : 'app14';
  if (s.m === 0xFE) return 'com';
  if (s.m >= 0xE0 && s.m <= 0xEF) return 'app' + (s.m - 0xE0);
  return 'other';
}

// ---------- EXIF (TIFF inside APP1) ----------
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
function tiff(buf) { // buf: the TIFF bytes (after "Exif\0\0")
  if (buf.length < 8) return null;
  const le = buf[0] === 0x49 && buf[1] === 0x49, be = buf[0] === 0x4D && buf[1] === 0x4D;
  if (!le && !be) return null;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  const w16 = (o, x) => v.setUint16(o, x, le), w32 = (o, x) => v.setUint32(o, x, le);
  if (u16(2) !== 42) return null;
  const ok = (o, n) => o >= 8 && o + n <= buf.length;
  const ifd = (off) => { // entries of the IFD at off, or null
    if (!ok(off, 2)) return null; const n = u16(off); if (!ok(off, 2 + 12 * n + 4)) return null;
    const e = []; for (let i = 0; i < n; i++) { const p = off + 2 + 12 * i; const type = u16(p + 2), count = u32(p + 4); const size = (TYPE_SIZE[type] || 1) * count; e.push({ p, tag: u16(p), type, count, size, val: size <= 4 ? p + 8 : u32(p + 8) }); }
    return { off, n, e, next: u32(off + 2 + 12 * n), nextAt: off + 2 + 12 * n };
  };
  return { le, v, u16, u32, w16, w32, ifd, ok, first: u32(4) };
}
// Takes out entry `tag` of an IFD in place (later entries move up, the freed 12 bytes become zero) and zeroes its
// out-of-line value. Offsets of everything else stay valid.
function dropEntry(t, buf, d, tag) {
  const i = d.e.findIndex((x) => x.tag === tag); if (i < 0) return false;
  const en = d.e[i];
  if (en.size > 4 && t.ok(en.val, en.size)) buf.fill(0, en.val, en.val + en.size);
  const tail = d.off + 2 + 12 * d.n + 4;
  buf.copyWithin(en.p, en.p + 12, tail); buf.fill(0, tail - 12, tail);
  t.w16(d.off, d.n - 1);
  Object.assign(d, t.ifd(d.off));
  return true;
}
// Cleans the EXIF block for the new image. Returns { bytes (APP1 payload) or null, left: [what was taken out] }.
//   Orientation → 1 (the pixels are turned instead), PixelXDimension/PixelYDimension → the new size,
//   IFD1 (the thumbnail: a small copy of the whole original picture) taken out with its image bytes,
//   MakerNote taken out (some cameras keep a preview of the whole picture in it), and in IFD0 the tags that can
//   hold other images or XMP/Photoshop blocks (SubIFDs, JPEGInterchangeFormat, XMP, Photoshop) taken out.
export function cleanExif(payload, w, h) {
  const buf = payload.slice(); const T = buf.subarray(6); const left = [];
  const t = tiff(T); if (!t) return { bytes: null, left: ['EXIF (could not be read)'] };
  const d0 = t.ifd(t.first); if (!d0) return { bytes: null, left: ['EXIF (could not be read)'] };
  const setShortOrLong = (en, x) => { if (en.count !== 1) return; if (en.type === 3) t.w16(en.val, x); else if (en.type === 4) t.w32(en.val, x); };
  for (const en of d0.e) if (en.tag === 0x0112) setShortOrLong(en, 1);
  // IFD1 and everything it points at
  if (d0.next) {
    const d1 = t.ifd(d0.next);
    if (d1) {
      const g = (tag) => d1.e.find((x) => x.tag === tag);
      const jo = g(0x0201), jl = g(0x0202), so = g(0x0111), sc = g(0x0117);
      const val = (en, i = 0) => (en.type === 3 ? t.u16(en.val + 2 * i) : t.u32(en.val + 4 * i));
      if (jo && jl && t.ok(val(jo), val(jl))) T.fill(0, val(jo), val(jo) + val(jl));
      if (so && sc && so.count === sc.count) for (let i = 0; i < so.count; i++) if (t.ok(val(so, i), val(sc, i))) T.fill(0, val(so, i), val(so, i) + val(sc, i));
      for (const en of d1.e) if (en.size > 4 && t.ok(en.val, en.size)) T.fill(0, en.val, en.val + en.size);
      T.fill(0, d1.off, d1.nextAt + 4);
      left.push('the EXIF thumbnail (a small copy of the whole picture)');
    }
    t.w32(d0.nextAt, 0);
  }
  for (const [tag, what] of [[0x014A, 'extra pictures inside EXIF'], [0x0201, 'a preview inside EXIF'], [0x0202, null], [0x02BC, 'XMP data inside EXIF'], [0x8649, 'Photoshop data inside EXIF']]) if (dropEntry(t, T, d0, tag) && what) left.push(what);
  const sub = (tag) => { const en = d0.e.find((x) => x.tag === tag); return en ? t.ifd(t.u32(en.val)) : null; };
  const ex = sub(0x8769);
  if (ex) {
    for (const en of ex.e) { if (en.tag === 0xA002) setShortOrLong(en, w); if (en.tag === 0xA003) setShortOrLong(en, h); }
    if (dropEntry(t, T, ex, 0x927C)) left.push('the camera maker\'s notes (MakerNote, which can hold a preview)');
  }
  // the bytes still in use (all remaining IFDs and their values); what lies past them (e.g. the zeroed thumbnail) is cut off
  const keep = [d0, ex, sub(0x8825), ex && (() => { const en = ex.e.find((x) => x.tag === 0xA005); return en ? t.ifd(t.u32(en.val)) : null; })()].filter(Boolean);
  let end = 8; for (const d of keep) { end = Math.max(end, d.nextAt + 4); for (const en of d.e) if (en.size > 4 && t.ok(en.val, en.size)) end = Math.max(end, en.val + en.size); }
  return { bytes: buf.subarray(0, 6 + Math.min(T.length, end)), left };
}
// The EXIF orientation (1 to 8), or 1 when there is none. An Orientation entry that is not one SHORT of 1 to 8 (TIFF 6.0),
// or whose value lies outside the EXIF block, is read as no orientation without an exception (the pixels are fine, so
// the picture can still be cropped) and `seen.unread` is set, for the page to say it (live check 2026-12-03: a count
// of 3 with its value outside the block threw a RangeError and the page said nothing)
export function exifOrientation(b, segs, seen = null) {
  const unread = () => { if (seen) seen.unread = true; return 1; };
  for (const s of segs) {
    if (segKind(b, s) !== 'exif') continue;
    const t = tiff(b.slice(s.data[0] + 6, s.data[1])); if (!t) return 1;
    const d = t.ifd(t.first); const en = d && d.e.find((x) => x.tag === 0x0112);
    if (!en) return 1;
    if (en.type !== 3 || en.count !== 1 || !t.ok(en.val, 2)) return unread();
    const o = t.u16(en.val); return o >= 1 && o <= 8 ? o : unread();
  }
  return 1;
}

// ---------- XMP ----------
// What s.replace(new RegExp(String.raw`<([\w.-]+:[\w.-]+)\b[^>]*>${B64}<\/\1>`, 'g'), '') gives (B64 as in cleanXmp:
// 1,024 or more of [A-Za-z0-9+/=\s] or &#…; references), by index: the pattern looked from each <name of a tag that
// does not end to the next > (time in the square of the tag). From each <name: the first > after it (a name holds no
// >); after that >, the run of base64 (worked out once for each >; it ends at a <, which the run cannot hold, so the
// closing tag can only start there); there </ and the name or a part of it that ends where \b holds after it in the
// opening tag, then >. Each part of the name is read once from its own <, so the whole is in step with the text.
const B64_CH = new Uint8Array(128);
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/= \t\n\r\v\f') B64_CH[c.charCodeAt(0)] = 1;
const B64_SPACE = new Set([0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]); // the rest of \s
const isB64 = (x) => (x < 128 ? B64_CH[x] === 1 : B64_SPACE.has(x) || (x >= 0x2000 && x <= 0x200a));
const isWordCh = (s, k) => k >= 0 && k < s.length && /\w/.test(s[k]);
// from k: the end of the run of base64 and references, and how many of them (references counted once each)
function b64Run(s, k) {
  let count = 0;
  for (const n = s.length; k < n;) {
    const x = s.charCodeAt(k);
    if (isB64(x)) { k++; count++; continue; }
    if (x === 38 && s[k + 1] === '#') { // &#x0A; (1 or 2 hex digits) or &#10; (1 to 3 digits)
      let j = k + 2, d = 0;
      if (s[j] === 'x') { j++; while (d < 2 && /[0-9A-Fa-f]/.test(s[j] || '')) { j++; d++; } } else while (d < 3 && /[0-9]/.test(s[j] || '')) { j++; d++; }
      if (d > 0 && s[j] === ';') { k = j + 1; count++; continue; }
    }
    break;
  }
  return [k, count];
}
export function noEncodedElements(s) {
  const open = /<([\w.-]+):([\w.-]+)/g, after = new Map(); // > -> where its run ends when it is 1,024 or more, else -1
  let out = '', at = 0, gt = -1;
  for (let m; (m = open.exec(s));) {
    const a = m.index + m[0].length;
    if (gt < a) gt = s.indexOf('>', a);
    if (gt < 0) break;
    let end = after.get(gt);
    if (end === undefined) { const [e, c] = b64Run(s, gt + 1); end = c >= 1024 ? e : -1; after.set(gt, end); }
    let len = -1;
    if (end >= 0 && s.startsWith('</', end)) { // the closing name: as far as it is the same as the opening one, then >
      const name = m[1] + ':' + m[2], k = end + 2;
      let j = 0;
      while (j < name.length && s[k + j] === name[j]) j++;
      if (s[k + j] === '>' && j > m[1].length + 1 && isWordCh(s, m.index + j) !== isWordCh(s, m.index + 1 + j)) len = j;
    }
    if (len < 0) { open.lastIndex = m.index + 1; continue; }
    out += s.slice(at, m.index);
    at = open.lastIndex = end + 3 + len;
  }
  return out + s.slice(at);
}

// Takes out of the XMP text: xmp:Thumbnails, Google GImage/GDepth data (a second picture and a depth map), the
// note that an extended XMP block exists (it is left out), and any value of 1,024 or more base64 characters
// (images and other binary data written as text). tiff:Orientation is set to 1 and the pixel sizes to the new size.
export function cleanXmp(text, w, h) {
  const left = []; let s = text; const was = s;
  const drop = (re, what) => { const n = typeof re === 'function' ? re(s) : s.replace(re, ''); if (n !== s) { s = n; if (what && !left.includes(what)) left.push(what); } };
  drop(/<xmp:Thumbnails\b[^>]*\/>|<xmp:Thumbnails\b[\s\S]*?<\/xmp:Thumbnails>/g, 'an XMP thumbnail');
  drop(/\s(GImage|GDepth):Data\s*=\s*(["'])[\s\S]*?\2/g, 'a second picture or depth map stored in XMP');
  drop(/<(GImage|GDepth):Data\b[\s\S]*?<\/\1:Data>/g, 'a second picture or depth map stored in XMP');
  drop(/\sxmpNote:HasExtendedXMP\s*=\s*(["'])[\s\S]*?\1/g, null);
  drop(/<xmpNote:HasExtendedXMP\b[\s\S]*?<\/xmpNote:HasExtendedXMP>/g, null);
  // base64 may be broken into lines written as character references (&#xA; &#10; &#xD;) instead of raw newlines
  const B64 = String.raw`(?:[A-Za-z0-9+/=\s]|&#(?:x[0-9A-Fa-f]{1,2}|\d{1,3});){1024,}`;
  drop(new RegExp(String.raw`\s[\w.-]+:[\w.-]+\s*=\s*(["'])${B64}\1`, 'g'), 'encoded data stored in XMP');
  drop(noEncodedElements, 'encoded data stored in XMP');
  s = s.replace(/(tiff:Orientation\s*=\s*["'])\d(["'])/g, '$11$2').replace(/(<tiff:Orientation>)\d(<\/tiff:Orientation>)/g, '$11$2');
  for (const [k, v] of [['exif:PixelXDimension', w], ['exif:PixelYDimension', h]]) s = s.replace(new RegExp(`(${k}\\s*=\\s*["'])\\d+(["'])`, 'g'), `$1${v}$2`).replace(new RegExp(`(<${k}>)\\d+(</${k}>)`, 'g'), `$1${v}$2`);
  return { text: s, left, changed: s !== was };
}

// ---------- Photoshop (APP13): image resources; the thumbnails 0x0409 and 0x040C are taken out ----------
export function cleanPhotoshop(data) { // data: the resource blocks (after "Photoshop 3.0\0"), all APP13 parts joined
  const out = []; let p = 0; let left = false;
  while (p < data.length) {
    if (p + 12 > data.length || ascii(data, p, 4) !== '8BIM') return null;
    const id = (data[p + 4] << 8) | data[p + 5];
    let q = p + 6; const nl = data[q]; q += 1 + nl; if ((1 + nl) % 2) q++;
    if (q + 4 > data.length) return null;
    const size = ((data[q] << 24) | (data[q + 1] << 16) | (data[q + 2] << 8) | data[q + 3]) >>> 0; q += 4;
    let end = q + size; if (size % 2) end++;
    if (q + size > data.length) return null;
    if (id === 0x0409 || id === 0x040C) left = true; else out.push(data.subarray(p, Math.min(end, data.length)));
    p = end;
  }
  const n = out.reduce((a, x) => a + x.length, 0), r = new Uint8Array(n); let o = 0; for (const x of out) { r.set(x, o); o += x.length; }
  return { data: r, left };
}

const enc = new TextEncoder();
const segment = (m, payload) => { const r = new Uint8Array(4 + payload.length); r[0] = 0xFF; r[1] = m; r[2] = (payload.length + 2) >> 8; r[3] = (payload.length + 2) & 255; r.set(payload, 4); return r; };
const cat = (parts) => { const n = parts.reduce((a, x) => a + x.length, 0), r = new Uint8Array(n); let o = 0; for (const x of parts) { r.set(x, o); o += x.length; } return r; };

// The metadata segments that go into the new file, and the names of what was left out.
// Kept: EXIF (cleaned), XMP (cleaned), ICC profile, Photoshop/IPTC (without thumbnails), comments.
// Left out: extended XMP, MPF (the index of extra pictures stored after the end of the image, which are not copied
// either), FlashPix (FPXR), JFIF extension thumbnails (JFXX) and any other APPn block this tool does not read.
// libjpeg writes its own JFIF and Adobe markers.
export function keptMetadata(b, segs, w, h) {
  const out = [], left = []; const note = (x) => { if (!left.includes(x)) left.push(x); };
  const ps = []; let exifDone = false;
  for (const s of segs) {
    if (s.m === 0xDA) break;
    const k = segKind(b, s); const payload = b.subarray(s.data[0], s.data[1]);
    if (k === 'jfif' || k === 'adobe' || !(s.m >= 0xE0 && s.m <= 0xEF) && s.m !== 0xFE) continue;
    if (k === 'exif' && !exifDone) { exifDone = true; const r = cleanExif(payload, w, h); r.left.forEach(note); if (r.bytes) out.push(segment(0xE1, r.bytes)); continue; }
    if (k === 'xmp') {
      const head = XMP_ID.length; const r = cleanXmp(new TextDecoder().decode(payload.subarray(head)), w, h); r.left.forEach(note);
      const body = enc.encode(r.text); if (head + body.length <= 65533) out.push(segment(0xE1, cat([payload.subarray(0, head), body]))); else note('XMP (too large after cleaning)');
      continue;
    }
    if (k === 'icc' || k === 'com') { out.push(segment(s.m, payload)); continue; }
    if (k === 'photoshop') { ps.push(payload.subarray(PS_ID.length)); continue; }
    note(k === 'app11' && startsWith(b, s.data[0], 'JP') ? 'content credentials (C2PA)'
      : { xmpext: 'extended XMP data (can hold a second picture or depth map)', mpf: 'the index of extra pictures stored after the image (MPF), such as an HDR gain map', fpxr: 'FlashPix data (can hold a preview)', jfxx: 'the JFIF thumbnail' }[k] || `an unknown data block (APP${s.m - 0xE0})`);
  }
  if (ps.length) {
    const r = cleanPhotoshop(cat(ps));
    if (!r) note('Photoshop data (could not be read)');
    else {
      if (r.left) note('the Photoshop thumbnail');
      const max = 65533 - PS_ID.length; const id = enc.encode(PS_ID);
      for (let p = 0; p < r.data.length; p += max) out.push(segment(0xED, cat([id, r.data.subarray(p, p + max)])));
    }
  }
  return { segs: out, left };
}
// Puts the kept metadata into libjpeg's output: after SOI and libjpeg's own JFIF marker, if it wrote one.
export function insertMetadata(out, segs) {
  let p = 2; if (out[2] === 0xFF && out[3] === 0xE0) p = 4 + ((out[4] << 8) | out[5]);
  return cat([out.subarray(0, p), ...segs, out.subarray(p)]);
}
// ---------- running libjpeg (one instance per file: after an error the instance is dropped) ----------
const STATUS = { 1: 'fatal', 2: 'damaged', 3: 'crop', 4: 'args' };
export class EngineError extends Error { constructor(kind, code) { super(`libjpeg ${kind} ${code}`); this.kind = kind; this.code = code; } }
export async function jpegEngine(module) {
  const fail = (st, code) => { throw new EngineError(STATUS[st] || 'fatal', code); };
  const wasi = new Proxy({}, { get: (_, name) => () => { throw new EngineError('fatal', 'wasi ' + String(name)); } });
  const inst = await WebAssembly.instantiate(module, { env: { tg_fail: fail }, wasi_snapshot_preview1: wasi });
  const x = inst.exports;
  const put = (bytes) => { const p = x.tg_alloc(bytes.length); if (!p) throw new EngineError('memory', 0); new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes); return p; };
  return {
    header(bytes) { const p = put(bytes); try { x.tg_header(p, bytes.length); } finally { /* the instance is dropped after an error */ } x.tg_free(p); const i = (k) => x.tg_info(k); return { w: i(0), h: i(1), comps: i(2), gw: i(3), gh: i(4), progressive: !!i(5), colorspace: i(6), arith: !!i(7), precision: i(8) }; },
    run(bytes, plan) {
      const p = put(bytes);
      const q = plan.req; const st = x.tg_run(p, bytes.length, plan.xform, plan.crop ? 1 : 0, q.x, q.y, q.w, q.h);
      if (st) throw new EngineError(STATUS[st] || 'fatal', st);
      x.tg_free(p);
      const out = new Uint8Array(x.memory.buffer, x.tg_out_ptr(), x.tg_out_len()).slice();
      return { bytes: out, w: x.tg_out_w(), h: x.tg_out_h(), x: x.tg_info(2), y: x.tg_info(3) };
    },
  };
}

// Largest JPEG taken, checked from the frame header before anything is decoded (a header can declare a size far
// beyond what the file holds): 100 million pixels, as for PNG. 12-bit, lossless and arithmetic-coded JPEGs are
// refused too (libjpeg reads some of them, but they are outside what this tool was tested with).
export const JPEG_MAX_PIXELS = 100e6;
// The whole JPEG job: bytes in, { bytes, w, h, plan, left } out. op: the user's turns (on the picture as shown).
export async function cropJpeg(module, bytes, { op = ID, rect = null, fit = 'grow' } = {}) {
  const segs = jpegSegments(bytes); if (!segs) throw new EngineError('notjpeg', 0);
  const seen = {}, orient = exifOrientation(bytes, segs, seen);
  const fx = jpegFacts(bytes);
  if (fx && fx.w * fx.h > JPEG_MAX_PIXELS) throw new EngineError('bigjpeg', fx.w * fx.h);
  if (fx && (fx.precision !== 8 || fx.arith || fx.lossless)) throw new EngineError('unsupported', fx.precision);
  let eng = await jpegEngine(module); const hd = eng.header(bytes);
  const total = compose(orientOp(orient), op);
  const plan = planJpeg({ w: hd.w, h: hd.h, gw: hd.gw, gh: hd.gh }, total, rect, fit);
  if (plan.error) throw new EngineError(plan.error, 0);
  eng = await jpegEngine(module); // a fresh instance for the run (memory of the header read is not kept)
  const r = eng.run(bytes, plan);
  if (r.w !== plan.w || r.h !== plan.h || (plan.crop && (r.x !== plan.ex || r.y !== plan.ey))) throw new EngineError('plan', `${r.x},${r.y} ${r.w}x${r.h} vs ${plan.ex},${plan.ey} ${plan.w}x${plan.h}`);
  const meta = keptMetadata(bytes, segs, r.w, r.h);
  return { bytes: insertMetadata(r.bytes, meta.segs), w: r.w, h: r.h, plan, orient, orientUnread: !!seen.unread, header: hd, left: meta.left };
}

// ---------- PNG: same colour type and bit depth, every pixel the same ----------
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (parts) => { let c = 0xFFFFFFFF; for (const b of parts) for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const be32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
async function inflate(parts) { const ds = new DecompressionStream('deflate'); const w = ds.writable.getWriter(); (async () => { for (const p of parts) await w.write(p); await w.close(); })().catch(() => {}); return new Uint8Array(await new Response(ds.readable).arrayBuffer()); }
async function deflate(data) { const cs = new CompressionStream('deflate'); const w = cs.writable.getWriter(); w.write(data); w.close(); return new Uint8Array(await new Response(cs.readable).arrayBuffer()); }
export class PngError extends Error { constructor(kind) { super('png ' + kind); this.kind = kind; } }
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// Kept chunks (copied byte for byte): colour and size information. Text, EXIF, time and other chunks are left out.
const KEEP = new Set(['PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'pHYs', 'bKGD', 'mDCV', 'cLLI']);
export function pngChunks(b) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]; if (b.length < 8 || sig.some((x, i) => b[i] !== x)) throw new PngError('signature');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const out = []; let p = 8;
  while (p + 12 <= b.length) {
    const len = v.getUint32(p), type = ascii(b, p + 4, 4); if (p + 12 + len > b.length) throw new PngError('cut');
    if (crc32([b.subarray(p + 4, p + 8 + len)]) !== v.getUint32(p + 8 + len)) throw new PngError('crc');
    out.push({ type, data: b.subarray(p + 8, p + 8 + len), raw: b.subarray(p, p + 12 + len) }); p += 12 + len;
    if (type === 'IEND') return out;
  }
  throw new PngError('cut');
}
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
function unfilter(data, off, w, h, bpp, bits) { // returns rows (Uint8Array, stride bytes each) and the next offset
  const stride = Math.ceil(w * bits / 8), out = new Uint8Array(stride * h); let p = off;
  for (let y = 0; y < h; y++) {
    if (p + 1 + stride > data.length) throw new PngError('data');
    const f = data[p++], row = out.subarray(y * stride, (y + 1) * stride), prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const x = data[p + i], a = i >= bpp ? row[i - bpp] : 0, b = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
      row[i] = (f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : f === 4 ? x + paeth(a, b, c) : (() => { throw new PngError('filter'); })()) & 255;
    }
    p += stride;
  }
  return [out, p];
}
// pixel access for every bit depth: get(i) / set(i, v) on "units" (one sample for < 8 bits, one byte group otherwise)
function readPng(b) {
  const ch = pngChunks(b); const ih = ch[0]; if (!ih || ih.type !== 'IHDR' || ih.data.length !== 13) throw new PngError('header');
  const v = new DataView(ih.data.buffer, ih.data.byteOffset, 13);
  const w = v.getUint32(0), h = v.getUint32(4), depth = ih.data[8], ct = ih.data[9], il = ih.data[12];
  if (!CHANNELS[ct] || ![1, 2, 4, 8, 16].includes(depth) || !w || !h) throw new PngError('header');
  if (ch.some((c) => c.type === 'acTL')) throw new PngError('animated');
  return { ch, w, h, depth, ct, il, bits: CHANNELS[ct] * depth };
}
export async function pngInfo(b) { const r = readPng(b); return { w: r.w, h: r.h, depth: r.depth, ct: r.ct, interlaced: !!r.il }; }
export async function transformPng(b, { op = ID, rect = null } = {}) {
  const P = readPng(b); const { w, h, bits } = P;
  if (w * h > 100e6) throw new PngError('big');
  const raw = await inflate(P.ch.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const bpp = Math.max(1, bits >> 3);
  // pixels as one unit per pixel: bytes (bits >= 8) or sample values (bits < 8)
  const unit = bits >= 8 ? bits >> 3 : 1; const px = new Uint8Array(w * h * unit);
  const take = (rows, rw, rh, place) => { const stride = Math.ceil(rw * bits / 8); for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { const [dx, dy] = place(x, y); const d = (dy * w + dx) * unit; if (bits >= 8) px.set(rows.subarray(y * stride + x * unit, y * stride + x * unit + unit), d); else { const bit = x * bits; px[d] = (rows[y * stride + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1); } } };
  if (!P.il) { const [rows] = unfilter(raw, 0, w, h, bpp, bits); take(rows, w, h, (x, y) => [x, y]); }
  else { // Adam7
    const pass = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]; let off = 0;
    for (const [x0, y0, dx, dy] of pass) { const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy); if (pw <= 0 || ph <= 0) continue; const [rows, next] = unfilter(raw, off, pw, ph, bpp, bits); off = next; take(rows, pw, ph, (x, y) => [x0 + x * dx, y0 + y * dy]); }
  }
  const [W, H] = turned(op, w, h); const r = rect || { x: 0, y: 0, w: W, h: H };
  if (r.x < 0 || r.y < 0 || r.w < 1 || r.h < 1 || r.x + r.w > W || r.y + r.h > H) throw new PngError('outside');
  // output pixel (X, Y) in the turned picture → source pixel: undo the flips, then the transpose
  const [s, fx, fy] = op; const ow = r.w, oh = r.h; const stride = Math.ceil(ow * bits / 8);
  const filtered = new Uint8Array((stride + 1) * oh); const line = new Uint8Array(stride), prev = new Uint8Array(stride);
  const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let Y = 0; Y < oh; Y++) {
    line.fill(0);
    for (let X = 0; X < ow; X++) {
      let tx = r.x + X, ty = r.y + Y; if (fx) tx = W - 1 - tx; if (fy) ty = H - 1 - ty; const [sx, sy] = s ? [ty, tx] : [tx, ty];
      const d = (sy * w + sx) * unit;
      if (bits >= 8) line.set(px.subarray(d, d + unit), X * unit); else { const bit = X * bits; line[bit >> 3] |= px[d] << (8 - bits - (bit & 7)); }
    }
    // filter: the one with the smallest sum of absolute values (W3C PNG §12.8 heuristic); none for < 8 bits and palettes
    let best = 0;
    if (bits >= 8 && P.ct !== 3) {
      let bs = Infinity;
      for (let f = 0; f < 5; f++) { const c = cand[f]; let sum = 0; for (let i = 0; i < stride; i++) { const a = i >= bpp ? line[i - bpp] : 0, b2 = Y ? prev[i] : 0, cc = Y && i >= bpp ? prev[i - bpp] : 0; const v = (line[i] - (f === 0 ? 0 : f === 1 ? a : f === 2 ? b2 : f === 3 ? (a + b2) >> 1 : paeth(a, b2, cc))) & 255; c[i] = v; sum += v < 128 ? v : 256 - v; if (sum >= bs) break; } if (sum < bs) { bs = sum; best = f; } }
    } else cand[0].set(line);
    if (bits >= 8 && P.ct !== 3) { const c = cand[best]; for (let i = 0; i < stride; i++) { const a = i >= bpp ? line[i - bpp] : 0, b2 = Y ? prev[i] : 0, cc = Y && i >= bpp ? prev[i - bpp] : 0; c[i] = (line[i] - (best === 0 ? 0 : best === 1 ? a : best === 2 ? b2 : best === 3 ? (a + b2) >> 1 : paeth(a, b2, cc))) & 255; } }
    filtered[Y * (stride + 1)] = best; filtered.set(cand[best], Y * (stride + 1) + 1); prev.set(line);
  }
  const ihdr = P.ch[0].data.slice(); const iv = new DataView(ihdr.buffer); iv.setUint32(0, ow); iv.setUint32(4, oh); ihdr[12] = 0;
  const chunk = (type, data) => { const t = enc.encode(type); return cat([be32(data.length), t, data, be32(crc32([t, data]))]); };
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  const left = [];
  for (const c of P.ch.slice(1)) { if (c.type === 'IDAT' || c.type === 'IEND') continue; if (KEEP.has(c.type)) parts.push(c.raw); else if (!left.includes(c.type)) left.push(c.type); }
  parts.push(chunk('IDAT', await deflate(filtered)), chunk('IEND', new Uint8Array(0)));
  return { bytes: cat(parts), w: ow, h: oh, left };
}

// ---------- for the page ----------
// Size, iMCU and orientation from the JPEG header in plain JavaScript (the page plans with it before the worker
// runs; tests/crop.mjs checks it against libjpeg's own header read). null when no frame header is found.
export function jpegFacts(b) {
  const segs = jpegSegments(b); if (!segs) return null;
  const seen = {};
  for (const s of segs) {
    const m = s.m;
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      const d = s.data[0]; if (s.data[1] - d < 6) return null;
      const n = b[d + 5]; let mh = 1, mv = 1; const orient = exifOrientation(b, segs, seen);
      for (let i = 0; i < n; i++) { const hv = b[d + 6 + 3 * i + 1]; mh = Math.max(mh, hv >> 4); mv = Math.max(mv, hv & 15); }
      return { w: (b[d + 3] << 8) | b[d + 4], h: (b[d + 1] << 8) | b[d + 2], comps: n, gw: n === 1 ? 8 : mh * 8, gh: n === 1 ? 8 : mv * 8,
        precision: b[d], progressive: m === 0xC2 || m === 0xC6 || m === 0xCA || m === 0xCE, arith: m >= 0xC9, lossless: m === 0xC3 || m === 0xC7 || m === 0xCB || m === 0xCF,
        orient, orientUnread: !!seen.unread };
    }
  }
  return null;
}
// ---------- a copy of a picture that browsers draw as stored ----------
// Browsers turn a JPEG by its Exif orientation even when createImageBitmap is asked not to (imageOrientation 'none';
// measured 2026-12-20 in Chromium 128 and Chrome 143), and Chrome 143 turns a PNG by an eXIf chunk before its image data
// (not by one after it; Chromium 128 by neither). Code that needs the stored pixels (this page's preview, drawn turned by
// the same transform as the saved file; Compress PDF, where a PDF shows a JPEG's samples as stored) decodes a copy
// without those parts instead, which every one of them draws as stored.
// exifParts(b) -> [[start, end], …]: the byte ranges of b (the file's first bytes) that hold a JPEG's Exif APP1 segments
// before its scan or a PNG's eXIf chunks before its first IDAT; [] for anything else; null when b ends before the scan
// or the first IDAT (read more of the file, or, when b is the whole file, decode it as it is).
export function exifParts(b) {
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xD8) {
    const segs = jpegSegments(b);
    if (!segs || !segs.length || segs[segs.length - 1].m !== 0xDA) return null;
    return segs.filter((s) => segKind(b, s) === 'exif').map((s) => [s.start, s.end]);
  }
  if (b.length >= 8 && b[0] === 137 && ascii(b, 1, 3) === 'PNG') {
    const out = [];
    for (let p = 8; p + 8 <= b.length;) {
      const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0, type = ascii(b, p + 4, 4);
      if (type === 'IDAT') return out;
      if (type === 'eXIf') out.push([p, Math.min(b.length, p + 12 + len)]);
      p += 12 + len;
    }
    return null;
  }
  return [];
}
// x (a Blob or a Uint8Array) without the byte ranges `parts` (in order), as a Blob of `type`; the other bytes are not copied
export function withoutParts(x, parts, type) {
  const cut = (a, e) => (x instanceof Uint8Array ? x.subarray(a, e) : x.slice(a, e));
  const out = []; let at = 0;
  for (const [a, e] of parts) { out.push(cut(at, a)); at = e; }
  out.push(cut(at, x instanceof Uint8Array ? x.length : x.size));
  return new Blob(out, { type });
}

// Draws a picture (as stored) turned by op onto a 2D context: the picture's (x, y) lands where the turned picture has it.
export function drawTurned(g, src, op, scale = 1) {
  const w = src.width, h = src.height; const [W, H] = turned(op, w * scale, h * scale);
  let [a, b, c, d, e, f] = op[0] ? [0, scale, scale, 0, 0, 0] : [scale, 0, 0, scale, 0, 0];
  if (op[1]) { a = -a; c = -c; e = W - e; }
  if (op[2]) { b = -b; d = -d; f = H - f; }
  g.transform(a, b, c, d, e, f);
  g.drawImage(src, 0, 0);
}
