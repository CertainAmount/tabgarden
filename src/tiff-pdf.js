// TIFF to PDF: writing the PDF (ISO 32000-1) and the pictures for PNG or JPG output. No DOM (Node tests use it).
// Fax strips and JPEG strips go into the PDF byte for byte (CCITTFaxDecode, DCTDecode; JPEG strips get the file's
// shared tables put in after their start marker). Other pages are unpacked and stored again with FlateDecode,
// which keeps every sample. The PDF is collected as Blob parts page by page, so large files are not held as one array.
import { openTiff, classify, readAt, readPixels, splitSamples, decodeFax, jpegStream, jpegInfo, pageGeometry, mul, reverseBits, TiffError, LIMITS } from './tiff-read.js';

const latin1 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
// numbers in content streams: at most 6 decimals, no exponent, no -0
export const num = (x) => { const r = Math.round(x * 1e6) / 1e6; if (Object.is(r, -0) || r === 0) return '0'; return String(r.toFixed(6)).replace(/\.?0+$/, ''); };

// zlib data (what FlateDecode reads) from the platform's CompressionStream
export async function deflate(u) {
  const cs = new CompressionStream('deflate');
  const w = cs.writable.getWriter();
  w.write(u).catch(() => {}); w.close().catch(() => {});
  const r = cs.readable.getReader(), parts = [];
  let n = 0;
  for (;;) { const { value, done } = await r.read(); if (done) break; parts.push(value); n += value.length; }
  return { parts, length: n };
}

export class PdfOut {
  constructor() {
    this.parts = []; this.blobs = []; this.pos = 0; this.offsets = []; this.next = 1;
    this.push(latin1('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n'));
  }
  alloc() { return this.next++; }
  push(u) { this.parts.push(u); this.pos += u.length; }
  // one object; data: undefined, a Uint8Array, or { parts, length }
  obj(id, dict, data) {
    this.offsets[id] = this.pos;
    if (data === undefined) { this.push(latin1(`${id} 0 obj\n${dict}\nendobj\n`)); return id; }
    const d = data instanceof Uint8Array ? { parts: [data], length: data.length } : data;
    this.push(latin1(`${id} 0 obj\n<< ${dict} /Length ${d.length} >>\nstream\n`));
    for (const p of d.parts) this.push(p);
    this.push(latin1('\nendstream\nendobj\n'));
    return id;
  }
  // parts so far into one Blob (the browser may keep large Blobs on disk)
  flush() { if (this.parts.length) { this.blobs.push(new Blob(this.parts)); this.parts = []; } }
  finish(rootId) {
    const xref = this.pos, n = this.next;
    let s = `xref\n0 ${n}\n0000000000 65535 f \n`;
    for (let i = 1; i < n; i++) s += `${String(this.offsets[i] ?? 0).padStart(10, '0')} 00000 ${this.offsets[i] === undefined ? 'f' : 'n'} \n`;
    s += `trailer\n<< /Size ${n} /Root ${rootId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    this.push(latin1(s)); this.flush();
    return new Blob(this.blobs, { type: 'application/pdf' });
  }
}

const DEVICE = { gray: '/DeviceGray', rgb: '/DeviceRGB', cmyk: '/DeviceCMYK' };
const ICC_SPACE = { gray: 'GRAY', rgb: 'RGB ', cmyk: 'CMYK' };
const hash = (u) => { let h = 2166136261; for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619); return `${u.length}:${h >>> 0}`; };

// The colour space entry for a page's colour samples; an ICC profile in the file (tag 34675) goes in when it is
// for the same colour space. Profiles are written once per PDF (cache: Map from bytes hash to object number).
function colourSpace(out, p, info, cache) {
  if (info.cs === 'indexed') {
    const n = 1 << p.bps, cm = p.colormap;
    let hex = '';
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) hex += (cm[c * n + i] >> 8).toString(16).padStart(2, '0');
    return { cs: `[/Indexed /DeviceRGB ${n - 1} <${hex}>]`, icc: false };
  }
  const icc = p.icc;
  if (icc && icc.length > 132 && String.fromCharCode(icc[16], icc[17], icc[18], icc[19]) === ICC_SPACE[info.cs]) {
    const k = hash(icc);
    let id = cache.get(k);
    if (!id) { id = out.alloc(); out.obj(id, `/N ${info.nc} /Alternate ${DEVICE[info.cs]}`, icc); cache.set(k, id); }
    return { cs: `[/ICCBased ${id} 0 R]`, icc: true };
  }
  return { cs: DEVICE[info.cs], icc: false };
}

const FAX_MODE = { 2: 'mh', 3: 't4', 4: 't6' };

// colour samples c of premultiplied pixels to straight ones: round(c * max / a), at most max; 0 where a is 0
export function unpremultiply(color, alpha, nc, bps) {
  if (bps === 8) {
    for (let i = 0, n = alpha.length; i < n; i++) { const a = alpha[i]; if (a === 255) continue; for (let c = 0; c < nc; c++) { const k = i * nc + c; color[k] = a ? Math.min(255, Math.round((color[k] * 255) / a)) : 0; } }
  } else {
    for (let i = 0, n = alpha.length / 2; i < n; i++) {
      const a = (alpha[2 * i] << 8) | alpha[2 * i + 1]; if (a === 65535) continue;
      for (let c = 0; c < nc; c++) { const k = 2 * (i * nc + c); const v = a ? Math.min(65535, Math.round((((color[k] << 8) | color[k + 1]) * 65535) / a)) : 0; color[k] = v >> 8; color[k + 1] = v & 255; }
    }
  }
}

// Adds one TIFF page to the PDF. Returns what was done: { kind, kept (bytes put in unchanged, fax and JPEG),
// images, notes, geo }. Throws a TiffError for a page that cannot be converted (nothing of it is written then).
export async function addPage(out, pagesId, src, tiff, p, { paper = 'orig', iccCache = new Map(), onStep } = {}) {
  const info = classify(p);
  const geo = pageGeometry(p, paper);
  const notes = [];
  if (geo.fallback) notes.push(geo.fallback === 'missing' ? 'noResolution' : 'relativeResolution');
  if (geo.shrunk) notes.push('shrunk');
  if (p.orient !== 1) notes.push('orientation');
  if (info.dropped) notes.push('extraDropped');
  const images = []; // [object number, x, y, w, h] in pixel space; objects are written once the whole page has worked
  const pending = [];
  let kept = 0;
  if (info.kind === 'ccitt') {
    const mode = FAX_MODE[p.comp];
    const K = mode === 't6' ? -1 : mode === 't4' && (p.t4 & 1) ? 1 : 0;
    const black1 = p.photo === 1; // BlackIsZero: the fax "white" runs are shown black (TIFF 6.0 Section 10)
    if (p.fill === 2) notes.push('bitOrder');
    for (let k = 0; k < p.segs.length; k++) {
      const s = p.segs[k];
      let raw = await readAt(src, s.off, s.len);
      if (p.fill === 2) raw = reverseBits(raw);
      decodeFax(raw, s.w, s.h, mode, p.t4); // throws on damaged data
      const parms = `<< /K ${K} /Columns ${s.w} /Rows ${s.h} /BlackIs1 ${black1} /EndOfBlock false${mode === 'mh' ? ' /EncodedByteAlign true' : ''} >>`;
      pending.push([`/Type /XObject /Subtype /Image /Width ${s.w} /Height ${s.h} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms ${parms}`, raw, s.x, s.y, s.w, s.h]);
      if (p.fill !== 2) kept += raw.length;
      if (onStep) await onStep(k + 1, p.segs.length);
    }
  } else if (info.kind === 'jpeg') {
    const cs = colourSpace(out, p, info, iccCache);
    const ct = p.photo === 2 ? 0 : p.photo === 6 ? 1 : info.cs === 'cmyk' ? 0 : -1;
    if (p.fill === 2) throw new TiffError('jpegBitOrder');
    for (let k = 0; k < p.segs.length; k++) {
      const s = p.segs[k];
      const raw = await readAt(src, s.off, s.len);
      const j = jpegStream(raw, p.jpegTables);
      const ji = jpegInfo(j);
      if (ji.sof !== 0 && ji.sof !== 1) throw new TiffError('jpegProcess', { sof: ji.sof });
      if (ji.precision !== 8) throw new TiffError('bits', { bits: ji.precision });
      if (ji.nc !== info.nc) throw new TiffError('jpegSamples');
      if (info.cs === 'cmyk' && ji.adobe >= 0) throw new TiffError('cmykAdobe');
      if (!(ji.w > 0 && ji.h > 0)) throw new TiffError('damaged', { why: 'JPEG size 0' });
      const decode = p.photo === 0 ? ' /Decode [1 0]' : '';
      const parms = ct >= 0 ? ` /DecodeParms << /ColorTransform ${ct} >>` : '';
      pending.push([`/Type /XObject /Subtype /Image /Width ${ji.w} /Height ${ji.h} /ColorSpace ${cs.cs} /BitsPerComponent 8 /Filter /DCTDecode${parms}${decode}`, j, s.x, s.y, ji.w, ji.h]);
      kept += raw.length;
      if (onStep) await onStep(k + 1, p.segs.length);
    }
    if (cs.icc) notes.push('icc');
  } else {
    const page = await readPixels(src, p, tiff.le, onStep);
    const { color, alpha } = splitSamples(page, p, info);
    const cs = colourSpace(out, p, info, iccCache);
    if (cs.icc) notes.push('icc');
    // WhiteIsZero grey: every sample (and the row padding) turned into max - sample, a one-to-one change, so the PDF
    // has ordinary grey (0 = black) without a /Decode array (macOS's PDF renderer drew 4-bit grey with /Decode [1 0]
    // nearly black, research/tiff-to-pdf/SOURCES.md)
    if (info.cs === 'gray' && p.photo === 0) for (let i = 0; i < color.length; i++) color[i] ^= 255;
    let smask = '';
    if (alpha) {
      // associated (premultiplied) alpha: colours divided back by alpha, rounded, so readers that do not apply /Matte
      // (macOS's did not) show them right; that rounding is a change, so this page is not counted as stored without loss
      if (info.premult) { unpremultiply(color, alpha, info.nc, p.bps); notes.push('unpremultiplied'); }
      const sid = out.alloc();
      const z = await deflate(alpha);
      out.obj(sid, `/Type /XObject /Subtype /Image /Width ${p.W} /Height ${p.H} /ColorSpace /DeviceGray /BitsPerComponent ${p.bps} /Filter /FlateDecode`, z);
      smask = ` /SMask ${sid} 0 R`;
      notes.push('alpha');
    }
    const z = await deflate(color);
    pending.push([`/Type /XObject /Subtype /Image /Width ${p.W} /Height ${p.H} /ColorSpace ${cs.cs} /BitsPerComponent ${p.bps}${smask} /Filter /FlateDecode`, z, 0, 0, p.W, p.H]);
  }
  for (const [dict, data, x, y, w, h] of pending) images.push([out.obj(out.alloc(), dict, data), x, y, w, h]);
  // content: page matrix, clip to the picture, then each strip or tile in its place
  const M = geo.M.map(num).join(' ');
  let c = `q ${M} cm 0 0 ${p.W} ${p.H} re W n\n`;
  images.forEach(([, x, y, w, h], i) => { c += `q ${w} 0 0 ${-h} ${x} ${y + h} cm /I${i} Do Q\n`; });
  c += 'Q\n';
  const cid = out.obj(out.alloc(), '', latin1(c));
  const res = images.map(([id], i) => `/I${i} ${id} 0 R`).join(' ');
  const pid = out.alloc();
  out.obj(pid, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(geo.W)} ${num(geo.H)}] /Resources << /XObject << ${res} >> >> /Contents ${cid} 0 R >>`);
  out.flush();
  return { pid, kind: info.kind, kept, images: images.length, notes, geo, cs: info.cs, bits: p.bps };
}

// Several TIFF files into one PDF, pages in file order then page order. files: [{ src (Blob or Uint8Array), name }].
// Returns { blob, done: [{ file, page, ...addPage result }], failed: [{ file, page, error }], skipped: per file counts }
// or throws a TiffError when no page could be converted. A file that cannot be read at all is in failed with page -1.
export async function toPdf(files, { paper = 'orig', onPage } = {}) {
  const out = new PdfOut();
  const pagesId = out.alloc(), catId = out.alloc();
  const kids = [], done = [], failed = [], skipped = [], iccCache = new Map();
  let total = 0;
  const opened = [];
  for (const f of files) {
    try { const t = await openTiff(f.src); opened.push([f, t]); total += t.pages.length; if (t.skippedReduced || t.skippedMask || t.broken) skipped.push({ file: f.name, reduced: t.skippedReduced, masks: t.skippedMask, broken: t.broken }); } catch (e) { if (!(e instanceof TiffError)) throw e; failed.push({ file: f.name, page: -1, error: e }); }
  }
  let k = 0;
  for (const [f, t] of opened) {
    for (const p of t.pages) {
      k++;
      if (onPage) await onPage(k, total, f.name, p.index);
      try {
        const r = await addPage(out, pagesId, f.src, t, p, { paper, iccCache });
        kids.push(r.pid); done.push({ file: f.name, page: p.index, ...r });
      } catch (e) { if (!(e instanceof TiffError)) throw e; failed.push({ file: f.name, page: p.index, error: e }); }
    }
  }
  if (!kids.length) throw new TiffError('nothing', { failed });
  out.obj(pagesId, `<< /Type /Pages /Kids [${kids.map((i) => `${i} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  out.obj(catId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  return { blob: out.finish(catId), done, failed, skipped, total };
}

// ---------- pictures for PNG and JPG output ----------
// A JPEG page that can be saved as it is: one strip or tile covering the page, upright, grey shown with 0 as black,
// YCbCr or RGB. RGB data gets an Adobe marker saying "no colour transform" so viewers do not take it for YCbCr.
// Returns the JPEG bytes or null.
export async function directJpeg(src, p) {
  let info;
  try { info = classify(p); } catch { return null; }
  if (info.kind !== 'jpeg' || p.segs.length !== 1 || p.orient !== 1 || p.fill === 2 || p.photo === 0 || info.cs === 'cmyk') return null;
  const s = p.segs[0];
  const j = jpegStream(await readAt(src, s.off, s.len), p.jpegTables);
  const ji = jpegInfo(j);
  if (ji.w !== p.W || ji.h !== p.H || (ji.sof !== 0 && ji.sof !== 1) || ji.precision !== 8 || ji.nc !== info.nc) return null;
  if (p.photo !== 2 || ji.adobe >= 0) return j;
  const app14 = new Uint8Array([0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0]);
  const o = new Uint8Array(j.length + app14.length);
  o.set(j.subarray(0, 2), 0); o.set(app14, 2); o.set(j.subarray(2), 2 + app14.length);
  return o;
}

// The page as 8-bit RGBA, before orientation: { w, h, rgba, reduced (16-bit samples cut to 8) } for fax and unpacked
// pages; { w, h, jpegs: [{ x, y, bytes }] } for JPEG pages (the caller's image decoder draws them). CMYK is refused
// (no colour profile conversion here).
export async function pagePicture(src, tiff, p, onStep) {
  const info = classify(p);
  if (info.cs === 'cmyk') throw new TiffError('cmykPicture');
  const { W, H } = p;
  if (W * H * 4 > 1 << 30) throw new TiffError('pageTooBig', { bytes: W * H * 4 });
  if (info.kind === 'jpeg') {
    const jpegs = [];
    for (const s of p.segs) {
      const j = jpegStream(await readAt(src, s.off, s.len), p.jpegTables);
      const ji = jpegInfo(j);
      if (ji.sof !== 0 && ji.sof !== 1) throw new TiffError('jpegProcess', { sof: ji.sof });
      let bytes = j;
      if (p.photo === 2 && ji.adobe < 0) { bytes = new Uint8Array(j.length + 16); bytes.set(j.subarray(0, 2)); bytes.set([0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0], 2); bytes.set(j.subarray(2), 18); }
      jpegs.push({ x: s.x, y: s.y, bytes });
    }
    return { w: W, h: H, jpegs, invert: p.photo === 0 };
  }
  const rgba = new Uint8ClampedArray(W * H * 4);
  if (info.kind === 'ccitt') {
    const mode = FAX_MODE[p.comp], black1 = p.photo === 1;
    for (let k = 0; k < p.segs.length; k++) {
      const s = p.segs[k];
      let raw = await readAt(src, s.off, s.len);
      if (p.fill === 2) raw = reverseBits(raw);
      const bits = decodeFax(raw, s.w, s.h, mode, p.t4), rb = (s.w + 7) >> 3;
      const w = Math.min(s.w, W - s.x), h = Math.min(s.h, H - s.y);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const b = (bits[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = (b === 1) !== black1 ? 0 : 255, o = ((s.y + y) * W + s.x + x) * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = v; rgba[o + 3] = 255;
      }
      if (onStep) await onStep(k + 1, p.segs.length);
    }
    return { w: W, h: H, rgba, reduced: false };
  }
  const page = await readPixels(src, p, tiff.le, onStep);
  const B = p.bps === 16 ? 2 : 1, spp = p.spp, n = W * H;
  const rowBytes = Math.ceil((W * spp * p.bps) / 8);
  const sample = (x, y, c) => { // 8-bit value of sample c of pixel (x, y)
    if (p.bps >= 8) return page[y * rowBytes + (x * spp + c) * B];
    const bit = (x * spp + c) * p.bps, byte = page[y * rowBytes + (bit >> 3)];
    return (byte >> (8 - p.bps - (bit & 7))) & ((1 << p.bps) - 1);
  };
  const scale = p.bps === 1 ? 255 : p.bps === 2 ? 85 : p.bps === 4 ? 17 : 1;
  const cm = p.colormap, pn = info.cs === 'indexed' ? 1 << p.bps : 0;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    const o = i * 4;
    if (info.cs === 'indexed') { const v = sample(x, y, 0); rgba[o] = cm[v] >> 8; rgba[o + 1] = cm[pn + v] >> 8; rgba[o + 2] = cm[2 * pn + v] >> 8; }
    else if (info.cs === 'gray') { let v = sample(x, y, 0) * scale; if (p.photo === 0) v = 255 - v; rgba[o] = rgba[o + 1] = rgba[o + 2] = v; }
    else { rgba[o] = sample(x, y, 0); rgba[o + 1] = sample(x, y, 1); rgba[o + 2] = sample(x, y, 2); }
    if (info.alpha >= 0) {
      const a = sample(x, y, info.alpha);
      rgba[o + 3] = a;
      if (info.premult && a > 0 && a < 255) for (let c = 0; c < 3; c++) rgba[o + c] = Math.round((rgba[o + c] * 255) / a);
    } else rgba[o + 3] = 255;
  }
  void n;
  return { w: W, h: H, rgba, reduced: p.bps === 16 };
}

// ---------- PNG written here (no canvas): every sample as read, 1- to 16-bit, palette, transparency as stored ----------
const CRC_T = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; }
const crc32 = (u, c = 0xffffffff) => { for (let i = 0; i < u.length; i++) c = CRC_T[(c ^ u[i]) & 255] ^ (c >>> 8); return c; };
function pngChunk(type, data) {
  const o = new Uint8Array(12 + data.length), v = new DataView(o.buffer);
  v.setUint32(0, data.length); for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i);
  o.set(data, 8); v.setUint32(8 + data.length, (crc32(o.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
  return o;
}
const CHANS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// rows: packed rows of w pixels (each row padded to a byte), as PNG stores them before filtering
export async function encodePng(w, h, ct, depth, rows, plte) {
  const rb = Math.ceil((w * CHANS[ct] * depth) / 8), bpp = Math.max(1, (CHANS[ct] * depth) >> 3);
  const raw = new Uint8Array((rb + 1) * h);
  const sub = depth >= 8; // filter 1 (Sub) for whole-byte samples, none for packed ones
  for (let y = 0; y < h; y++) {
    const o = y * (rb + 1), r = y * rb;
    raw[o] = sub ? 1 : 0;
    if (!sub) { raw.set(rows.subarray(r, r + rb), o + 1); continue; }
    for (let i = 0; i < rb; i++) raw[o + 1 + i] = (rows[r + i] - (i >= bpp ? rows[r + i - bpp] : 0)) & 255;
  }
  const z = await deflate(raw);
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, w); v.setUint32(4, h); ihdr[8] = depth; ihdr[9] = ct;
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr)];
  if (plte) parts.push(pngChunk('PLTE', plte));
  const idat = new Uint8Array(z.length); let k = 0; for (const q of z.parts) { idat.set(q, k); k += q.length; }
  parts.push(pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0)));
  return new Blob(parts, { type: 'image/png' });
}

// Pixels of a packed picture (bytes per pixel bpp >= 1) turned as an Orientation value says
function turn(buf, W, H, bpp, o) {
  if (o === 1) return { buf, w: W, h: H };
  const t = o >= 5, w = t ? H : W, h = t ? W : H, out = new Uint8Array(w * h * bpp);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let X, Y;
    switch (o) { case 2: X = W - 1 - x; Y = y; break; case 3: X = W - 1 - x; Y = H - 1 - y; break; case 4: X = x; Y = H - 1 - y; break;
      case 5: X = y; Y = x; break; case 6: X = H - 1 - y; Y = x; break; case 7: X = H - 1 - y; Y = W - 1 - x; break; default: X = y; Y = W - 1 - x; }
    const s = (y * W + x) * bpp, d = (Y * w + X) * bpp;
    for (let c = 0; c < bpp; c++) out[d + c] = buf[s + c];
  }
  return { buf: out, w, h };
}
// 1-, 2- and 4-bit rows to one byte per sample (grey values spread to 0-255; palette indexes kept)
function unpackRows(rows, W, H, depth, spread) {
  const rb = Math.ceil((W * depth) / 8), out = new Uint8Array(W * H), max = (1 << depth) - 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bit = x * depth, v = (rows[y * rb + (bit >> 3)] >> (8 - depth - (bit & 7))) & max;
    out[y * W + x] = spread ? Math.round((v * 255) / max) : v;
  }
  return out;
}

// A fax or unpacked page as a PNG Blob, turned as its Orientation field says: { blob, w, h, rounded } or null for a
// JPEG page (the caller draws those with the browser's decoder). Grey stays grey at its bit depth (1-bit fax pages
// as 1-bit PNG), palettes stay palettes, 16-bit stays 16-bit, transparency as stored (premultiplied: divided back, rounded).
export async function pagePng(src, tiff, p, onStep) {
  const info = classify(p);
  if (info.kind === 'jpeg') return null;
  if (info.cs === 'cmyk') throw new TiffError('cmykPicture');
  const { W, H } = p;
  let ct, depth, rows, plte = null, rounded = false;
  if (info.kind === 'ccitt') {
    const mode = FAX_MODE[p.comp], rb = (W + 7) >> 3;
    rows = new Uint8Array(rb * H);
    for (let k = 0; k < p.segs.length; k++) {
      const s = p.segs[k];
      let raw = await readAt(src, s.off, s.len);
      if (p.fill === 2) raw = reverseBits(raw);
      const bits = decodeFax(raw, s.w, s.h, mode, p.t4), srb = (s.w + 7) >> 3;
      const w = Math.min(s.w, W - s.x), h = Math.min(s.h, H - s.y);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((bits[y * srb + (x >> 3)] >> (7 - (x & 7))) & 1) rows[(s.y + y) * rb + ((s.x + x) >> 3)] |= 0x80 >> ((s.x + x) & 7);
      if (onStep) await onStep(k + 1, p.segs.length);
    }
    if (p.photo !== 1) for (let i = 0; i < rows.length; i++) rows[i] ^= 255; // fax black runs are 1 here; PNG grey 0 is black
    ct = 0; depth = 1;
  } else {
    const page = await readPixels(src, p, tiff.le, onStep);
    const { color, alpha } = splitSamples(page, p, info);
    if (info.cs === 'gray' && p.photo === 0) for (let i = 0; i < color.length; i++) color[i] ^= 255;
    depth = p.bps;
    if (info.cs === 'indexed') {
      ct = 3; const n = 1 << p.bps, cm = p.colormap; plte = new Uint8Array(3 * n);
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) plte[3 * i + c] = cm[c * n + i] >> 8;
    } else ct = info.cs === 'gray' ? 0 : 2;
    rows = color;
    if (alpha) {
      if (info.premult) { unpremultiply(color, alpha, info.nc, p.bps); rounded = true; }
      const B = p.bps / 8, nc = info.nc, px = W * H; ct = ct === 0 ? 4 : 6;
      rows = new Uint8Array(px * (nc + 1) * B);
      for (let i = 0; i < px; i++) { rows.set(color.subarray(i * nc * B, (i + 1) * nc * B), i * (nc + 1) * B); rows[(i * (nc + 1) + nc) * B] = alpha[i * B]; if (B === 2) rows[(i * (nc + 1) + nc) * B + 1] = alpha[i * B + 1]; }
    }
  }
  if (p.orient !== 1) {
    if (depth < 8) { rows = unpackRows(rows, W, H, depth, ct !== 3); depth = 8; }
    const r = turn(rows, W, H, (CHANS[ct] * depth) >> 3, p.orient);
    return { blob: await encodePng(r.w, r.h, ct, depth, r.buf, plte), w: r.w, h: r.h, rounded };
  }
  return { blob: await encodePng(W, H, ct, depth, rows, plte), w: W, h: H, rounded };
}

export { openTiff, classify, LIMITS, TiffError };
