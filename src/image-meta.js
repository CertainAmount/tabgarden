// The Exif and ICC blocks a converted picture carries over, written into the JPEG or PNG a canvas encoder gave. No DOM
// and no import: the image tools' workers (src/image-convert-worker.js) and their Node tests load it, and HEIC to JPG
// (src/heic-decode.js) uses the same functions, so both pages write the same bytes (tests/image-meta.mjs holds the
// functions as they were in src/heic-decode.js before they moved here, 2026-12-20, and wants the same bytes from both).
//
//   exifOf(kind, b)            the Exif TIFF block of a JPEG (first APP1 "Exif\0\0"), WebP (EXIF chunk) or PNG (eXIf)
//   fixExif(t, W, H)           a copy with Orientation 1 and the pixel size of the result
//   jpegWithMeta(jpg, t, icc)  the encoder's JPEG with Exif (APP1) and ICC (APP2 chunks) after SOI
//   pngWithMeta(png, t, icc)   the encoder's PNG with iCCP and eXIf before the image data

export class MetaError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// Blocks that do not start with a TIFF header are left out.
export const isTiff = (t) => !!t && t.length >= 8 && ((t[0] === 0x49 && t[1] === 0x49 && t[2] === 42 && t[3] === 0) || (t[0] === 0x4d && t[1] === 0x4d && t[2] === 0 && t[3] === 42));
// The Exif TIFF block of a picture, or null: JPEG (the first APP1 segment that starts "Exif\0\0", before the scan), WebP
// EXIF chunk, PNG eXIf chunk (before the image data).
export function exifOf(kind, b) {
  let t = null;
  if (kind === 'jpeg') {
    for (let o = 2; o + 4 <= b.length;) {
      if (b[o] !== 0xff) break;
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      if (m === 0xda || m === 0xd9) break;
      const n = u16(b, o + 2);
      if (n < 2 || o + 2 + n > b.length) break;
      if (m === 0xe1 && n >= 8 && fourcc(b, o + 4) === 'Exif' && b[o + 8] === 0 && b[o + 9] === 0) { t = b.subarray(o + 10, o + 2 + n); break; }
      o += 2 + n;
    }
  } else if (kind === 'webp') {
    for (let o = 12; o + 8 <= b.length;) { const id = fourcc(b, o), n = (b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24)) >>> 0; if (id === 'EXIF') { t = b.subarray(o + 8, o + 8 + n); if (fourcc(t, 0) === 'Exif') t = t.subarray(6); break; } o += 8 + n + (n & 1); }
  } else if (kind === 'png') {
    for (let o = 8; o + 12 <= b.length;) { const n = u32(b, o), id = fourcc(b, o + 4); if (id === 'eXIf') { t = b.subarray(o + 8, o + 8 + n); break; } if (id === 'IDAT' || id === 'IEND') break; o += 12 + n; }
  }
  return t && isTiff(t) ? t.slice() : null;
}

// In a copy of a TIFF block: Orientation (IFD0, 0x0112) -> 1, PixelXDimension/PixelYDimension (Exif IFD) -> the new
// size. Values are changed in place, so no offset moves.
export function fixExif(t, W, H) {
  const b = t.slice(), le = b[0] === 0x49;
  const r16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const r32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : u32(b, o));
  const w16 = (o, v) => { if (le) { b[o] = v & 255; b[o + 1] = v >> 8; } else { b[o] = v >> 8; b[o + 1] = v & 255; } };
  const w32 = (o, v) => { for (let i = 0; i < 4; i++) b[o + (le ? i : 3 - i)] = (v >>> (8 * i)) & 255; };
  const entries = (ifd) => { if (!ifd || ifd + 2 > b.length) return []; const n = r16(ifd), out = []; for (let i = 0; i < n && ifd + 2 + 12 * i + 12 <= b.length; i++) out.push(ifd + 2 + 12 * i); return out; };
  const set = (e, v) => { const type = r16(e + 2), cnt = r32(e + 4); if (cnt !== 1) return; if (type === 3 && v <= 65535) w16(e + 8, v); else if (type === 4) w32(e + 8, v); };
  let exifIfd = 0;
  for (const e of entries(r32(4))) { const tag = r16(e); if (tag === 0x0112) set(e, 1); if (tag === 0x8769) exifIfd = r32(e + 8); }
  for (const e of entries(exifIfd)) { const tag = r16(e); if (tag === 0xa002) set(e, W); if (tag === 0xa003) set(e, H); }
  return b;
}

// JPEG from the encoder + Exif (APP1) + ICC (APP2 chunks), placed right after SOI; the encoder's own APP0/APP1/APP2
// segments are left out. An Exif block over 65,527 bytes does not fit one APP1 segment and is not copied.
export function jpegWithMeta(jpg, tiff, icc) {
  if (jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new MetaError('encode', { why: 'not a JPEG' });
  const segs = [];
  const seg = (marker, payload) => { const s = new Uint8Array(4 + payload.length); s[0] = 0xff; s[1] = marker; s[2] = (payload.length + 2) >> 8; s[3] = (payload.length + 2) & 255; s.set(payload, 4); segs.push(s); };
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  let exifKept = false;
  if (tiff && tiff.length + 6 <= 65533) { const p = new Uint8Array(6 + tiff.length); p.set(ascii('Exif\0\0')); p.set(tiff, 6); seg(0xe1, p); exifKept = true; }
  if (icc && icc.length) {
    const CH = 65519, n = Math.ceil(icc.length / CH);
    if (n <= 255) for (let i = 0; i < n; i++) { const part = icc.subarray(i * CH, (i + 1) * CH), p = new Uint8Array(14 + part.length); p.set(ascii('ICC_PROFILE\0')); p[12] = i + 1; p[13] = n; p.set(part, 14); seg(0xe2, p); }
  }
  // skip the encoder's APPn segments after SOI
  let o = 2;
  while (o + 4 <= jpg.length && jpg[o] === 0xff && jpg[o + 1] >= 0xe0 && jpg[o + 1] <= 0xef) o += 2 + u16(jpg, o + 2);
  return { bytes: new Blob([jpg.subarray(0, 2), ...segs, jpg.subarray(o)], { type: 'image/jpeg' }), exifKept };
}

// PNG from the encoder + eXIf and iCCP chunks before IDAT (the encoder's own iCCP/sRGB/gAMA/cHRM are left out when a
// profile is added, so the file does not name two colour spaces)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (parts) => { let c = 0xffffffff; for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Uint8Array.from(type, (c) => c.charCodeAt(0)), h = new Uint8Array(8), e = new Uint8Array(4); new DataView(h.buffer).setUint32(0, data.length); h.set(t, 4); new DataView(e.buffer).setUint32(0, crc32([t, data])); return [h, data, e]; };
export async function pngWithMeta(png, tiff, icc) {
  const add = [];
  if (icc && icc.length) { const z = new Uint8Array(await new Response(new Blob([icc]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()), d = new Uint8Array(5 + z.length); d.set(Uint8Array.from('ICC\0', (c) => c.charCodeAt(0))); d[4] = 0; d.set(z, 5); add.push(...chunk('iCCP', d)); }
  if (tiff) add.push(...chunk('eXIf', tiff));
  const out = [png.subarray(0, 8)];
  let o = 8, placed = false;
  while (o + 12 <= png.length) {
    const n = u32(png, o), id = fourcc(png, o + 4), end = o + 12 + n;
    if (!placed && (id === 'IDAT' || id === 'PLTE')) { out.push(...add); placed = true; }
    if (!(icc && /^(iCCP|sRGB|gAMA|cHRM)$/.test(id)) && !(tiff && id === 'eXIf')) out.push(png.subarray(o, end));
    o = end;
  }
  return new Blob(out, { type: 'image/png' });
}
