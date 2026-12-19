// What a picture file says about itself before it is drawn, for Convert Image (src/tools/convert-image.js): its kind by
// its first bytes (not its name), its size in pixels, bits per channel, whether it can hold transparent areas, its
// colour profile (ICC) and that profile's name, CMYK, its Exif orientation and whether the Exif holds a GPS location,
// whether it is animated, and whether the file ends early. Read from the format specifications: JPEG (ITU-T T.81 markers;
// JFIF; Exif 2.32 APP1; ICC.1 Annex B, the profile in APP2 chunks; the Adobe APP14 segment), PNG (W3C PNG third edition
// chunks), WebP (RFC 9649 RIFF chunks), GIF (GIF89a blocks), BMP (BITMAPINFOHEADER to BITMAPV5HEADER), AVIF (ISO/IEC
// 14496-12 boxes, HEIF 23008-12 items and properties), and the ICC profile header, tag table and description tag
// (ICC.1: header of 128 bytes, tag count and entries after it; the description as 'desc' (version 2 profiles) or 'mluc'
// (version 4)). No DOM and no network: the page's worker (src/image-convert-worker.js) and the Node tests load it.
//
// imageInfo(file) -> info (below), or throws InfoError(code, info) with code: 'empty', 'big' (more bytes than
// LIMITS.bytes), 'unknown' (no picture this page reads), 'heic', 'tiff', 'svg' (kinds another page takes), 'iccBig' (a
// PNG profile that unpacks past LIMITS.iccBytes). A file whose structure is not understood is read as far as it goes
// (broken: true) and left to the browser to draw.
// Every loop goes forward through the file once; chunk, box and item counts are bounded by the file's length or LIMITS.
import { tiffOrientation } from './exif-orientation.js';

export class InfoError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}
// bytes: the most one file may have (it is read whole; 300 MiB);
// iccBytes: the most a PNG's compressed colour profile may unpack to (more: the file is refused with 'iccBig', not
// unpacked further; profiles are usually well under 1 MiB, and a zlib stream can unpack to a thousand times its size)
export const LIMITS = { bytes: 300 * 1048576, iccBytes: 8 * 1048576 };
// the most AVIF boxes looked at in one list, and items and properties read (the loops end at the file's end anyway)
const MAX_REFS = 65536; // item references read in an AVIF's iref box
const MAX_BOXES = 4096;

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const l16 = (b, o) => b[o] | (b[o + 1] << 8);
const l24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const l32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
const cc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// The kind by the first bytes: 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', and the kinds this page sends elsewhere:
// 'heic' (HEIC and other HEIF), 'tiff', 'svg'; '' for anything else
export function kindOf(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && u32(b, 0) === 0x89504e47 && u32(b, 4) === 0x0d0a1a0a) return 'png';
  if (b.length >= 12 && cc(b, 0) === 'RIFF' && cc(b, 8) === 'WEBP') return 'webp';
  if (b.length >= 6 && (cc(b, 0) === 'GIF8') && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif';
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d && [12, 40, 52, 56, 64, 108, 124].includes(l32(b, 14))) return 'bmp';
  if (b.length >= 16 && cc(b, 4) === 'ftyp') {
    const size = Math.min(u32(b, 0), b.length, 256), brands = [cc(b, 8)];
    for (let o = 16; o + 4 <= size; o += 4) brands.push(cc(b, o));
    if (brands.some((x) => x === 'avif' || x === 'avis')) return 'avif';
    if (brands.some((x) => /^(he(ic|ix|im|is|vc|vx|vm|vs)|mif1|msf1|mif2|heif)$/.test(x))) return 'heic';
    return '';
  }
  if (b.length >= 8 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 42 && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 42))) return 'tiff';
  // an SVG: text that starts (after a byte order mark, spaces and an XML declaration or comments) with <svg
  const head = String.fromCharCode(...b.subarray(0, Math.min(b.length, 512))).replace(/^﻿|^\xef\xbb\xbf/, '');
  // (walked part by part with indexOf, so the time grows with the 512 characters and no more)
  let at = 0;
  const space = () => { while (at < head.length && /\s/.test(head[at])) at++; };
  const skip = (open, close) => { if (head.slice(at, at + open.length).toLowerCase() !== open) return false; const e = head.indexOf(close, at + open.length); if (e < 0) return false; at = e + close.length; return true; };
  space(); if (skip('<?xml', '?>')) space();
  while (skip('<!--', '-->')) space();
  if (skip('<!doctype svg', '>')) space();
  if (/^<svg[\s>]/i.test(head.slice(at, at + 5))) return 'svg';
  return '';
}
export const TYPE_OF = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif' };

// ---------- the ICC profile ----------
// { size, space, cls, version, name } of a profile (name: the description tag, '' when there is none or it cannot be
// read; at most 64 characters, control characters left out), or null when it is no ICC profile
export function iccFacts(p) {
  if (!p || p.length < 132 || cc(p, 36) !== 'acsp') return null;
  const out = { size: p.length, space: cc(p, 16).trim(), cls: cc(p, 12), version: p[8], name: '' };
  const n = u32(p, 128);
  for (let i = 0; i < n && 132 + 12 * i + 12 <= p.length; i++) {
    const e = 132 + 12 * i;
    if (cc(p, e) !== 'desc') continue;
    const off = u32(p, e + 4), len = u32(p, e + 8);
    if (off + 12 > p.length || len < 12 || off + len > p.length) break;
    const t = p.subarray(off, off + len), type = cc(t, 0);
    let s = '';
    if (type === 'desc') { const k = Math.min(u32(t, 8), t.length - 12); for (let j = 0; j < k && t[12 + j]; j++) s += String.fromCharCode(t[12 + j]); }
    else if (type === 'mluc') {
      const recs = u32(t, 8), rsize = u32(t, 12);
      let pick = -1;
      for (let r = 0; r < recs && 16 + rsize * r + 12 <= t.length && rsize >= 12; r++) { const at = 16 + rsize * r; if (pick < 0 || cc(t, at) === 'enUS') pick = at; if (cc(t, at) === 'enUS') break; }
      if (pick >= 0) { const sl = u32(t, pick + 4), so = u32(t, pick + 8); for (let j = so; j + 1 < so + sl && j + 1 < t.length && s.length < 256; j += 2) s += String.fromCharCode(u16(t, j)); }
    }
    out.name = [...s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/g, '')].slice(0, 64).join('').trim();
    break;
  }
  return out;
}
// A profile whose name says it is sRGB (the colours are already those of the page): its colours need no change
export const srgbName = (name) => /\bs\s?RGB\b|IEC\s?61966-2[.-]1/i.test(name || '');

// zlib (RFC 1950) data unpacked, at most `max` bytes; OVER when it is longer, null when it is broken
const OVER = Symbol('over');
async function inflate(z, max) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const r = new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate')).getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      n += value.length;
      if (n > max) { r.cancel().catch(() => {}); return OVER; }
      parts.push(value);
    }
    const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  } catch { return null; }
}

// ---------- Exif ----------
// orientation (1 to 8; 1 when unread), and whether IFD0 or IFD1 points to a GPS IFD (a pointer in IFD1, where Exif
// does not put it, is still read by viewers and by src/location-meta.js; one that points outside the block counts too)
function exifFacts(t) {
  const out = { orientation: tiffOrientation(t).o, gps: false };
  if (!t || t.length < 8) return out;
  const le = t[0] === 0x49, r16 = (o) => (le ? l16(t, o) : u16(t, o)), r32 = (o) => (le ? l32(t, o) : u32(t, o));
  let ifd = r32(4);
  for (let k = 0; k < 2 && ifd >= 8 && ifd + 2 <= t.length; k++) { // IFD0, then IFD1
    const n = r16(ifd);
    for (let i = 0; i < n && ifd + 2 + 12 * i + 12 <= t.length; i++) if (r16(ifd + 2 + 12 * i) === 0x8825) out.gps = true;
    const next = ifd + 2 + 12 * n;
    ifd = next + 4 <= t.length ? r32(next) : 0;
  }
  return out;
}
const isTiff = (t) => t.length >= 8 && ((t[0] === 0x49 && t[1] === 0x49 && t[2] === 42 && t[3] === 0) || (t[0] === 0x4d && t[1] === 0x4d && t[2] === 0 && t[3] === 42));

// ---------- the formats ----------
function jpeg(b, out) {
  let o = 2, iccParts = [], frame = false;
  out.cut = true; // until its end marker (EOI) is reached; data after EOI (a motion photo's video) is fine
  while (o + 2 <= b.length) {
    if (b[o] !== 0xff) { out.broken = true; out.cut = false; break; } // structure not understood: no guess about its end
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    if (m === 0xd9) { out.cut = false; break; }
    if (o + 4 > b.length) break;
    const n = u16(b, o + 2);
    if (n < 2) { out.broken = true; return; }
    if (o + 2 + n > b.length) break;
    const s = b.subarray(o + 4, o + 2 + n);
    if (m === 0xe1 && !out.exifBytes && s.length >= 14 && cc(s, 0) === 'Exif' && s[4] === 0 && s[5] === 0 && isTiff(s.subarray(6))) out.exifBytes = s.length - 6, Object.assign(out, exifFacts(s.subarray(6)));
    else if (m === 0xe2 && s.length > 14 && String.fromCharCode(...s.subarray(0, 12)) === 'ICC_PROFILE\0') iccParts.push([s[12], s.subarray(14)]);
    else if (m === 0xee && s.length >= 12 && cc(s, 0) === 'Adob' && s[4] === 0x65) { out.adobe = true; out.adobeTransform = s[11]; }
    else if (!frame && m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && s.length >= 6) {
      frame = true; out.depth = s[0]; out.h = u16(s, 1); out.w = u16(s, 3); out.channels = s[5];
      out.cmyk = s[5] === 4; out.gray = s[5] === 1;
    }
    o += 2 + n;
    if (m === 0xda) { // the scan: entropy-coded bytes up to the next marker that is not a stuffed 00 or a restart marker
      while (o + 1 < b.length && !(b[o] === 0xff && b[o + 1] !== 0 && !(b[o + 1] >= 0xd0 && b[o + 1] <= 0xd7))) o++;
      if (o + 1 >= b.length) break;
    }
  }
  if (iccParts.length) {
    iccParts.sort((x, y) => x[0] - y[0]);
    out.iccBytes = iccParts.reduce((k, p) => k + p[1].length, 0);
    const p = new Uint8Array(out.iccBytes); let at = 0; for (const [, d] of iccParts) { p.set(d, at); at += d.length; }
    out.icc = iccFacts(p) || { size: p.length, space: '', cls: '', version: 0, name: '' };
  }
  if (!frame) out.broken = true;
}

async function png(b, out) {
  let o = 8, ihdr = false, idat = false;
  out.cut = true;
  while (o + 8 <= b.length) {
    const n = u32(b, o), t = cc(b, o + 4);
    if (o + 12 + n > b.length) break;
    const d = b.subarray(o + 8, o + 8 + n);
    if (t === 'IHDR' && n >= 13) { ihdr = true; out.w = u32(d, 0); out.h = u32(d, 4); out.depth = d[8]; out.colourType = d[9]; out.interlaced = !!d[12]; out.alpha = d[9] === 4 || d[9] === 6; out.palette = d[9] === 3; out.gray = d[9] === 0 || d[9] === 4; }
    else if (t === 'tRNS') out.alpha = true;
    else if (t === 'iCCP' && !idat && !out.icc) { // (the first one only, as a PNG may hold one: later copies are not unpacked)
      let k = 0; while (k < d.length && k < 80 && d[k]) k++;
      out.iccBytes = d.length - k - 2;
      const p = k + 2 < d.length ? await inflate(d.subarray(k + 2), LIMITS.iccBytes) : null;
      if (p === OVER) throw new InfoError('iccBig', { limit: LIMITS.iccBytes });
      out.icc = (p && iccFacts(p)) || { size: p ? p.length : 0, space: '', cls: '', version: 0, name: '' };
    } else if (t === 'sRGB') out.srgbChunk = true;
    else if (t === 'gAMA') out.gama = true;
    else if (t === 'cHRM') out.chrm = true;
    else if (t === 'cICP') out.cicp = true;
    else if (t === 'eXIf' && !idat && !out.exifBytes && isTiff(d)) out.exifBytes = d.length, Object.assign(out, exifFacts(d));
    else if (t === 'acTL' && n >= 8 && !idat) { out.frames = u32(d, 0); out.animated = out.frames > 1; }
    else if (t === 'IDAT') idat = true;
    else if (t === 'IEND') { out.cut = false; break; }
    o += 12 + n;
  }
  if (!ihdr || (!idat && out.cut === false)) out.broken = true;
}

function webp(b, out) {
  const end = Math.min(b.length, 8 + l32(b, 4));
  out.cut = 8 + l32(b, 4) > b.length;
  let o = 12, frames = 0, sized = false;
  while (o + 8 <= end) {
    const t = cc(b, o), n = l32(b, o + 4), d = b.subarray(o + 8, Math.min(o + 8 + n, b.length));
    if (o + 8 + n > b.length) out.cut = true;
    if (t === 'VP8X' && d.length >= 10) { const f = d[0]; out.alpha = !!(f & 0x10); out.animated = !!(f & 0x02); out.w = l24(d, 4) + 1; out.h = l24(d, 7) + 1; sized = true; }
    else if (t === 'VP8 ' && d.length >= 10 && !sized) { out.w = l16(d, 6) & 0x3fff; out.h = l16(d, 8) & 0x3fff; sized = true; }
    else if (t === 'VP8L' && d.length >= 5 && d[0] === 0x2f && !sized) { const v = l32(d, 1); out.w = (v & 0x3fff) + 1; out.h = ((v >>> 14) & 0x3fff) + 1; out.alpha = !!((v >>> 28) & 1); sized = true; }
    else if (t === 'ICCP') { out.iccBytes = d.length; out.icc = iccFacts(d) || { size: d.length, space: '', cls: '', version: 0, name: '' }; }
    else if (t === 'EXIF' && !out.exifBytes) { let x = d; if (cc(x, 0) === 'Exif') x = x.subarray(6); if (isTiff(x)) { out.exifBytes = x.length; Object.assign(out, exifFacts(x)); } }
    else if (t === 'ANMF') frames++;
    o += 8 + n + (n & 1);
  }
  if (frames) out.frames = frames;
  if (out.animated && frames < 2) out.animated = frames !== 1;
  out.depth = 8;
  if (!sized) out.broken = true;
}

function gif(b, out) {
  out.w = l16(b, 6); out.h = l16(b, 8); out.depth = 8; out.palette = true;
  let o = 13, frames = 0, gce = false;
  if (b[10] & 0x80) o += 3 << ((b[10] & 7) + 1);
  out.cut = true;
  const blocks = () => { while (o < b.length && b[o] !== 0) o += b[o] + 1; o++; };
  while (o < b.length) {
    const k = b[o];
    if (k === 0x21) { if (b[o + 1] === 0xf9 && !frames && o + 4 < b.length && (b[o + 3] & 1)) gce = true; o += 2; blocks(); }
    else if (k === 0x2c) {
      if (o + 10 > b.length) break;
      if (!frames && (l16(b, o + 1) > 0 || l16(b, o + 3) > 0 || l16(b, o + 5) < out.w || l16(b, o + 7) < out.h)) out.alpha = true; // the first picture does not cover the screen: the rest is transparent
      frames++;
      const p = b[o + 9]; o += 10;
      if (p & 0x80) o += 3 << ((p & 7) + 1);
      o++; blocks();
    } else if (k === 0x3b) { out.cut = false; break; } else break;
  }
  if (o > b.length) out.cut = true;
  if (gce) out.alpha = true;
  out.frames = frames; out.animated = frames > 1;
  if (!frames) out.broken = true;
}

function bmp(b, out) {
  const hs = l32(b, 14), core = hs === 12;
  out.w = core ? l16(b, 18) : Math.abs(i32(b, 18));
  out.h = core ? l16(b, 20) : Math.abs(i32(b, 22));
  const bpp = core ? l16(b, 24) : l16(b, 28), comp = core ? 0 : l32(b, 30);
  out.depth = bpp > 8 ? 8 : bpp; out.bpp = bpp; out.palette = bpp <= 8; // (16 bits a pixel are 5 or 6 bits a channel, not 16)
  out.alpha = bpp === 32 && (comp === 6 || (hs >= 56 && b.length >= 14 + 56 && l32(b, 14 + 52) !== 0) || comp === 0);
  // an embedded profile (BITMAPV5HEADER, CSType 'MBED'): its offset counts from the start of the header
  if (hs >= 124 && b.length >= 14 + 124 && cc(b, 14 + 56) === 'DEBM') {
    const at = 14 + l32(b, 14 + 112), n = l32(b, 14 + 116);
    if (n && at + n <= b.length) { out.iccBytes = n; out.icc = iccFacts(b.subarray(at, at + n)) || { size: n, space: '', cls: '', version: 0, name: '' }; }
  }
  const data = l32(b, 10), row = Math.floor((bpp * out.w + 31) / 32) * 4;
  out.cut = (comp === 0 || comp === 3 || comp === 6) && data + row * out.h > b.length;
  if (!out.w || !out.h || ![1, 2, 4, 8, 16, 24, 32].includes(bpp)) out.broken = true;
}

// AVIF: the primary item's properties (ispe size, colr profile or nclx, pixi depth, irot/imir, an alpha auxiliary
// item) and its Exif item
function avif(b, out) {
  out.cut = false;
  const boxes = (s, e, fn) => {
    let o = s, k = 0;
    while (o + 8 <= e && k++ < MAX_BOXES) {
      let n = u32(b, o), h = 8;
      const t = cc(b, o + 4);
      if (n === 1) { if (o + 16 > e) { out.cut = true; return; } n = u32(b, o + 8) * 4294967296 + u32(b, o + 12); h = 16; } else if (n === 0) n = e - o;
      if (n < h) { out.broken = true; return; }
      if (o + n > e) { out.cut = true; n = e - o; }
      if (fn(t, o + h, o + n) === false) return;
      o += n;
    }
  };
  let meta = null;
  const brands = [];
  boxes(0, b.length, (t, s, e) => { if (t === 'ftyp') for (let o = s; o + 4 <= e; o += 4) if (o !== s + 4) brands.push(cc(b, o)); if (t === 'meta') { meta = [s + 4, e]; return false; } return true; });
  if (brands.includes('avis') && !brands.includes('avif')) out.animated = true; // a sequence only
  else if (brands.includes('avis')) out.animated = true;
  if (!meta) { if (!out.animated) out.broken = true; return; }
  let primary = 0, refs = 0, quarter = 0; const ipco = [], assoc = new Map(), types = new Map(), auxl = [], cdsc = [], loc = new Map();
  boxes(meta[0], meta[1], (t, s, e) => {
    const v = b[s];
    if (t === 'pitm') primary = v === 0 ? u16(b, s + 4) : u32(b, s + 4);
    else if (t === 'iinf') {
      boxes(s + 4 + (v === 0 ? 2 : 4), e, (t2, s2) => { if (t2 !== 'infe') return true; const ev = b[s2]; if (ev < 2) return true; const w = ev === 2 ? 2 : 4, id = w === 2 ? u16(b, s2 + 4) : u32(b, s2 + 4); types.set(id, cc(b, s2 + 4 + w + 2)); return true; });
    } else if (t === 'iref') {
      const w = v === 0 ? 2 : 4;
      // (references read are counted across the box and stop at MAX_REFS: a box of millions of pairs is not walked or kept)
      boxes(s + 4, e, (t2, s2, e2) => { if (s2 + w + 2 > e2) return true; if (t2 !== 'auxl' && t2 !== 'cdsc') return true; const from = w === 2 ? u16(b, s2) : u32(b, s2), n = u16(b, s2 + w); for (let k = 0; k < n && s2 + w + 2 + (k + 1) * w <= e2; k++) { if (refs++ >= MAX_REFS) return false; const to = w === 2 ? u16(b, s2 + w + 2 + k * w) : u32(b, s2 + w + 2 + k * w); if (t2 === 'auxl') auxl.push([from, to]); if (t2 === 'cdsc') cdsc.push([from, to]); } return true; });
    } else if (t === 'iprp') {
      boxes(s, e, (t2, s2, e2) => {
        if (t2 === 'ipco') boxes(s2, e2, (t3, s3, e3) => { ipco.push([t3, s3, e3]); return ipco.length < MAX_BOXES; });
        else if (t2 === 'ipma') {
          const yv = b[s2], yf = b[s2 + 3]; let p = s2 + 4; const n = u32(b, p); p += 4;
          for (let i = 0; i < n && i < MAX_BOXES && p + (yv < 1 ? 3 : 5) <= e2; i++) {
            const id = yv < 1 ? u16(b, p) : u32(b, p); p += yv < 1 ? 2 : 4;
            const k = b[p++], list = [];
            for (let j = 0; j < k && p + ((yf & 1) ? 2 : 1) <= e2; j++) { const x = (yf & 1) ? u16(b, p) & 0x7fff : b[p] & 0x7f; p += (yf & 1) ? 2 : 1; if (x) list.push(x); }
            assoc.set(id, list);
          }
        }
        return true;
      });
    } else if (t === 'iloc') {
      const a = b[s + 4], c = b[s + 5], os = a >> 4, ls = a & 15, bs = c >> 4, is = v === 1 || v === 2 ? c & 15 : 0;
      let p = s + 6; const rd = (n) => { let x = 0; for (let i = 0; i < n; i++) x = x * 256 + (p < e ? b[p++] : (out.broken = true, 0)); return x; };
      const count = rd(v < 2 ? 2 : 4);
      for (let i = 0; i < count && i < MAX_BOXES && p < e; i++) {
        const id = rd(v < 2 ? 2 : 4); const method = v === 1 || v === 2 ? rd(2) & 15 : 0; rd(2);
        const base = rd(bs), n = rd(2), ext = [];
        for (let k = 0; k < n && p < e; k++) { if (is) rd(is); ext.push([base + rd(os), rd(ls)]); }
        loc.set(id, { method, ext });
      }
    }
    return true;
  });
  const props = (id) => (assoc.get(id) || []).map((x) => ipco[x - 1]).filter(Boolean);
  for (const [t, s, e] of props(primary)) {
    if (t === 'ispe' && e - s >= 12) { out.w = u32(b, s + 4); out.h = u32(b, s + 8); }
    else if (t === 'colr' && e - s >= 4) { const k = cc(b, s); if ((k === 'prof' || k === 'rICC') && !out.icc) { const p = b.subarray(s + 4, e); out.iccBytes = p.length; out.icc = iccFacts(p) || { size: p.length, space: '', cls: '', version: 0, name: '' }; } else if (k === 'nclx') out.nclx = true; }
    else if (t === 'pixi' && e - s >= 5) out.depth = b[s + 5];
    else if (t === 'irot' || t === 'imir') { out.turned = true; if (t === 'irot' && e > s) quarter = b[s] & 3; }
  }
  // irot of a quarter or three quarters (anti-clockwise): the picture is shown with its sides swapped (ISO/IEC 23008-12
  // §6.5.10); imir mirrors and keeps the size
  if (quarter & 1) [out.w, out.h] = [out.h, out.w];
  out.alpha = auxl.some(([from, to]) => to === primary && props(from).some(([t, s, e]) => t === 'auxC' && /auxid:1$|auxiliary:alpha$/.test(String.fromCharCode(...b.subarray(s + 4, Math.min(e, s + 68))).split('\0')[0])));
  const ex = cdsc.find(([from, to]) => to === primary && types.get(from) === 'Exif');
  const exId = ex ? ex[0] : [...types].find(([, t]) => t === 'Exif')?.[0];
  const L = exId !== undefined && loc.get(exId);
  if (L && L.method === 0 && L.ext.length === 1) {
    const [off, len] = L.ext[0];
    if (off + len <= b.length && len > 4) { const d = b.subarray(off, off + len), skip = u32(d, 0); const t = d.subarray(Math.min(d.length, 4 + skip)); if (isTiff(t)) { out.exifBytes = t.length; out.exifAt = [off + 4 + skip, off + len]; Object.assign(out, exifFacts(t)); } }
  }
  if (!out.depth) out.depth = 8;
  if (!out.w) out.broken = true;
}

// The facts of one file: { kind, w, h, depth, alpha, palette, gray, cmyk, adobe, icc: { size, space, cls, version, name }
// | null, iccBytes, srgbChunk, gama, chrm, cicp, orientation, gps, exifBytes, animated, frames, cut, broken, turned }
export async function imageInfo(file) {
  if (!file || !file.size && !file.length) throw new InfoError('empty');
  const size = file.size !== undefined ? file.size : file.length;
  if (size > LIMITS.bytes) throw new InfoError('big', { limit: LIMITS.bytes, size });
  const b = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
  const kind = kindOf(b);
  if (kind === 'heic' || kind === 'tiff' || kind === 'svg') throw new InfoError(kind);
  if (!kind) throw new InfoError('unknown');
  const out = { kind, w: 0, h: 0, depth: 8, alpha: false, palette: false, gray: false, cmyk: false, adobe: false, icc: null, iccBytes: 0, orientation: 1, gps: false, exifBytes: 0, animated: false, frames: 1, cut: false, broken: false };
  if (kind === 'jpeg') jpeg(b, out);
  else if (kind === 'png') await png(b, out);
  else if (kind === 'webp') webp(b, out);
  else if (kind === 'gif') gif(b, out);
  else if (kind === 'bmp') bmp(b, out);
  else avif(b, out);
  if (out.icc) out.icc.srgb = srgbName(out.icc.name);
  return out;
}
