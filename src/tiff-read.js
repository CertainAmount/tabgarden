// TIFF to PDF: reading TIFF files, written from the TIFF 6.0 specification (Adobe, 1992), TIFF Technical Note #2
// (JPEG compression 7), the BigTIFF design note of the LibTIFF documentation, and ITU-T Recommendation T.4 (07/2003)
// for the fax code tables and the two-dimensional coding. No DOM: the page script and the Node tests both use it.
//
// What it does with a page (classify):
//   'ccitt'  fax compression 2, 3 or 4: the coded strips go into the PDF as they are (CCITTFaxDecode); decoded here
//            too, to check them and for PNG or JPG output
//   'jpeg'   compression 7: each strip or tile is a JPEG stream; it goes into the PDF as it is (DCTDecode), with the
//            shared JPEGTables put in after its start marker when the file has them
//   'pixels' no compression, LZW, Deflate or PackBits: unpacked here, then stored again without loss (FlateDecode)
// Anything else is refused for that page only, with a reason (TiffError code and info).

export class TiffError extends Error {
  constructor(code, info = {}) { super(`tiff ${code}${info.why ? ': ' + info.why : ''}`); this.code = code; this.info = info; }
}

export const LIMITS = {
  pages: 5000, // pages read from one file
  entries: 4096, // entries in one directory
  segments: 1 << 20, // strips or tiles of one page
  valueBytes: 64 << 20, // bytes read for tag values in one file
  pageBytes: 512 << 20, // unpacked bytes of one page on the 'pixels' path (one buffer)
  side: 1 << 20, // pixels on a side
  page: 14400, // largest PDF page side in points (the PDF 1.7 implementation limit)
};

// names for messages: compression schemes this file does not read
export const COMPRESSION_NAMES = { 6: 'old-style JPEG (compression 6)', 9: 'JBIG (compression 9)', 10: 'JBIG2 (compression 10)', 32766: 'NeXT', 32771: 'CCITT RLE word-aligned', 32809: 'ThunderScan', 32895: 'IT8 CT', 32896: 'IT8 LW', 32897: 'IT8 HC', 32898: 'IT8 BL', 32908: 'Pixar film', 32909: 'Pixar log', 32947: 'Kodak DCS', 34661: 'JBIG (compression 34661)', 34676: 'SGI LogLuv', 34677: 'SGI LogLuv 24-bit', 34712: 'JPEG 2000', 34887: 'LERC', 34925: 'LZMA', 50000: 'Zstandard', 50001: 'WebP', 50002: 'JPEG XL', 34892: 'lossy JPEG (DNG)' };
export const PHOTOMETRIC_NAMES = { 4: 'transparency mask', 6: 'YCbCr', 8: 'CIE L*a*b*', 9: 'ICC L*a*b*', 10: 'ITU L*a*b*', 32803: 'colour filter array (camera raw)', 32844: 'LogL', 32845: 'LogLuv', 34892: 'linear raw' };

// ---------- reading bytes ----------
// src: a Blob (File) or a Uint8Array
async function readAt(src, off, len) {
  if (src instanceof Uint8Array) return src.subarray(off, off + len);
  return new Uint8Array(await src.slice(off, off + len).arrayBuffer());
}
const sizeOf = (src) => (src instanceof Uint8Array ? src.length : src.size);

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

function reader(u, le) {
  const v = new DataView(u.buffer, u.byteOffset, u.byteLength);
  return {
    u16: (o) => v.getUint16(o, le), u32: (o) => v.getUint32(o, le),
    u64: (o) => { const lo = v.getUint32(o + (le ? 0 : 4), le), hi = v.getUint32(o + (le ? 4 : 0), le); return hi * 4294967296 + lo; },
    i16: (o) => v.getInt16(o, le), i32: (o) => v.getInt32(o, le), f32: (o) => v.getFloat32(o, le), f64: (o) => v.getFloat64(o, le),
  };
}

// one value array of a directory entry as numbers (rationals as [num, den] pairs flattened)
function decodeValues(type, count, bytes, le) {
  const r = reader(bytes, le), out = [];
  const n = TYPE_SIZE[type];
  for (let i = 0; i < count; i++) {
    const o = i * n;
    switch (type) {
      case 1: case 2: case 7: out.push(bytes[o]); break;
      case 6: out.push((bytes[o] << 24) >> 24); break;
      case 3: out.push(r.u16(o)); break;
      case 8: out.push(r.i16(o)); break;
      case 4: case 13: out.push(r.u32(o)); break;
      case 9: out.push(r.i32(o)); break;
      case 5: out.push(r.u32(o), r.u32(o + 4)); break;
      case 10: out.push(r.i32(o), r.i32(o + 4)); break;
      case 11: out.push(r.f32(o)); break;
      case 12: out.push(r.f64(o)); break;
      case 16: case 18: out.push(r.u64(o)); break;
      case 17: out.push(r.u64(o)); break; // signed 64-bit: not used by the fields read here
      default: break;
    }
  }
  return out;
}

// tags read here; others are skipped without reading their values
const TAGS = { 254: 'subfile', 256: 'width', 257: 'length', 258: 'bps', 259: 'compression', 262: 'photometric', 266: 'fillOrder', 273: 'stripOffsets', 274: 'orientation', 277: 'spp', 278: 'rowsPerStrip', 279: 'stripCounts', 282: 'xres', 283: 'yres', 284: 'planar', 292: 't4', 293: 't6', 296: 'unit', 317: 'predictor', 320: 'colormap', 322: 'tileWidth', 323: 'tileLength', 324: 'tileOffsets', 325: 'tileCounts', 332: 'inkSet', 338: 'extra', 339: 'sampleFormat', 347: 'jpegTables', 530: 'subsampling', 34675: 'icc' };
const RAW_TAGS = new Set([347, 34675]); // kept as bytes

// Reads the header and the chain of directories (one per page). Pages marked as reduced-resolution copies
// (NewSubfileType bit 0) or transparency masks (bit 2) are counted and left out.
export async function openTiff(src) {
  const size = sizeOf(src);
  if (!size) throw new TiffError('empty');
  const head = await readAt(src, 0, 16);
  if (head.length < 8) throw new TiffError('notTiff');
  const le = head[0] === 0x49 && head[1] === 0x49, be = head[0] === 0x4d && head[1] === 0x4d;
  if (!le && !be) throw new TiffError('notTiff');
  const h = reader(head, le);
  const version = h.u16(2);
  let big = false, first;
  if (version === 42) first = h.u32(4);
  else if (version === 43) {
    if (head.length < 16 || h.u16(4) !== 8 || h.u16(6) !== 0) throw new TiffError('notTiff', { why: 'BigTIFF header with an offset size other than 8' });
    big = true; first = h.u64(8);
  } else throw new TiffError('notTiff');
  const pages = [], seen = new Set();
  let skippedReduced = 0, skippedMask = 0, valueBytes = 0, off = first, broken = null;
  const entrySize = big ? 20 : 12, countSize = big ? 8 : 2, offSize = big ? 8 : 4;
  while (off) {
    if (seen.has(off)) { broken = 'loop'; break; } // a directory chain that points back
    seen.add(off);
    if (pages.length + skippedReduced + skippedMask >= LIMITS.pages) throw new TiffError('tooManyPages', { n: LIMITS.pages });
    if (off + countSize > size) { broken = 'cut'; break; }
    const cb = await readAt(src, off, countSize), cr = reader(cb, le);
    const n = big ? cr.u64(0) : cr.u16(0);
    if (n === 0) { broken = 'entries'; break; }
    if (n > LIMITS.entries) { broken = 'tooManyEntries'; break; } // said with the limit (the page's note, or the refusal below)
    if (off + countSize + n * entrySize + offSize > size) { broken = 'cut'; break; }
    const eb = await readAt(src, off + countSize, n * entrySize + offSize), er = reader(eb, le);
    const t = {};
    for (let i = 0; i < n; i++) {
      const e = i * entrySize;
      const tag = er.u16(e), type = er.u16(e + 2), count = big ? er.u64(e + 4) : er.u32(e + 4);
      if (!TAGS[tag] || !TYPE_SIZE[type]) continue;
      const bytes = TYPE_SIZE[type] * count, inline = big ? 8 : 4;
      let vb;
      if (bytes <= inline) vb = eb.subarray(e + (big ? 12 : 8), e + (big ? 12 : 8) + bytes);
      else {
        const vo = big ? er.u64(e + 12) : er.u32(e + 8);
        if (vo + bytes > size) { t[TAGS[tag]] = { bad: true }; continue; }
        valueBytes += bytes;
        if (valueBytes > LIMITS.valueBytes) throw new TiffError('tooBig', { why: 'directory values', limit: LIMITS.valueBytes });
        vb = await readAt(src, vo, bytes);
      }
      t[TAGS[tag]] = RAW_TAGS.has(tag) ? { raw: vb.slice() } : { v: decodeValues(type, count, vb, le), type };
    }
    const nextOff = big ? er.u64(n * entrySize) : er.u32(n * entrySize);
    const sub = t.subfile && t.subfile.v ? t.subfile.v[0] : 0;
    if (sub & 1) skippedReduced++;
    else if (sub & 4) skippedMask++;
    else pages.push(makePage(t, pages.length, size));
    off = nextOff;
  }
  if (!pages.length && broken === 'tooManyEntries') throw new TiffError('tooManyEntries', { n: LIMITS.entries });
  if (!pages.length) throw new TiffError(broken ? 'damaged' : 'noPages', { why: broken || '' });
  return { le, big, pages, skippedReduced, skippedMask, broken, size };
}

const one = (t, k, d) => (t[k] && t[k].v && t[k].v.length ? t[k].v[0] : d);
const ratio = (t, k) => { const x = t[k]; if (!x || !x.v || x.v.length < 2) return null; if (x.type === 11 || x.type === 12) return x.v[0]; return x.v[1] ? x.v[0] / x.v[1] : null; };

// A page's fields, with defaults from the specification, and its strips or tiles as rectangles.
function makePage(t, index, fileSize) {
  const p = { index, problems: [] };
  p.W = one(t, 'width', 0); p.H = one(t, 'length', 0);
  p.spp = one(t, 'spp', 1);
  p.bpsList = t.bps && t.bps.v ? t.bps.v : [1];
  p.bps = p.bpsList[0];
  p.comp = one(t, 'compression', 1);
  p.photo = one(t, 'photometric', -1);
  p.fill = one(t, 'fillOrder', 1);
  p.orient = one(t, 'orientation', 1);
  if (!(p.orient >= 1 && p.orient <= 8)) p.orient = 1;
  p.planar = one(t, 'planar', 1);
  p.pred = one(t, 'predictor', 1);
  p.t4 = one(t, 't4', 0); p.t6 = one(t, 't6', 0);
  p.inkSet = one(t, 'inkSet', 1);
  p.extra = t.extra && t.extra.v ? t.extra.v : [];
  p.sampleFormat = t.sampleFormat && t.sampleFormat.v ? t.sampleFormat.v[0] : 1;
  p.colormap = t.colormap && t.colormap.v ? t.colormap.v : null;
  p.jpegTables = t.jpegTables && t.jpegTables.raw ? t.jpegTables.raw : null;
  p.icc = t.icc && t.icc.raw ? t.icc.raw : null;
  p.xres = ratio(t, 'xres'); p.yres = ratio(t, 'yres'); p.unit = one(t, 'unit', 2);
  p.segs = [];
  const tiled = !!(t.tileOffsets || t.tileWidth);
  p.tiled = tiled;
  if (!(p.W > 0 && p.H > 0)) { p.problems.push('size'); return p; }
  if (p.W > LIMITS.side || p.H > LIMITS.side) { p.problems.push('tooLarge'); return p; }
  const planes = p.planar === 2 ? p.spp : 1;
  const offs = tiled ? t.tileOffsets : t.stripOffsets, counts = tiled ? t.tileCounts : t.stripCounts;
  if (!offs || !offs.v || offs.bad || !counts || !counts.v || counts.bad) { p.problems.push('noData'); return p; }
  if (tiled) {
    const tw = one(t, 'tileWidth', 0), th = one(t, 'tileLength', 0);
    if (!(tw > 0 && th > 0)) { p.problems.push('noData'); return p; }
    p.tw = tw; p.th = th;
    const across = Math.ceil(p.W / tw), down = Math.ceil(p.H / th), per = across * down;
    if (per * planes > LIMITS.segments) { p.problems.push('segments'); return p; }
    if (offs.v.length < per * planes || counts.v.length < per * planes) { p.problems.push('noData'); return p; }
    for (let s = 0; s < planes; s++) for (let i = 0; i < per; i++) {
      const k = s * per + i;
      p.segs.push({ off: offs.v[k], len: counts.v[k], x: (i % across) * tw, y: Math.floor(i / across) * th, w: tw, h: th, plane: s });
    }
  } else {
    let rps = one(t, 'rowsPerStrip', 0xffffffff);
    if (!(rps > 0) || rps > p.H) rps = p.H;
    p.rps = rps;
    const per = Math.ceil(p.H / rps);
    if (per * planes > LIMITS.segments) { p.problems.push('segments'); return p; }
    if (offs.v.length < per * planes || counts.v.length < per * planes) { p.problems.push('noData'); return p; }
    for (let s = 0; s < planes; s++) for (let i = 0; i < per; i++) {
      const k = s * per + i;
      p.segs.push({ off: offs.v[k], len: counts.v[k], x: 0, y: i * rps, w: p.W, h: Math.min(rps, p.H - i * rps), plane: s });
    }
  }
  for (const s of p.segs) if (!(s.len > 0) || s.off + s.len > fileSize) { p.problems.push(s.len > 0 ? 'cut' : 'noData'); break; }
  return p;
}

// ---------- what can be done with a page ----------
// Returns { kind, nc (colour components), cs ('gray' | 'rgb' | 'cmyk' | 'indexed'), alpha (index of the alpha
// sample or -1), premult, dropped (extra samples left out) } or throws a TiffError naming the reason.
export function classify(p) {
  if (p.problems.includes('size')) throw new TiffError('badSize');
  if (p.problems.includes('tooLarge')) throw new TiffError('tooLarge', { n: LIMITS.side });
  if (p.problems.includes('segments')) throw new TiffError('tooManySegments', { n: LIMITS.segments });
  if (p.problems.includes('noData')) throw new TiffError('noData');
  if (p.problems.includes('cut')) throw new TiffError('cut');
  if (p.bpsList.some((b) => b !== p.bps)) throw new TiffError('mixedBits');
  if (p.sampleFormat === 3) throw new TiffError('float');
  if (p.sampleFormat !== 1 && p.sampleFormat !== 4) throw new TiffError('signed');
  const c = p.comp;
  if (c === 2 || c === 3 || c === 4) {
    if (p.bps !== 1 || p.spp !== 1) throw new TiffError('ccittBits');
    if (p.photo !== 0 && p.photo !== 1 && p.photo !== -1) throw new TiffError('photometric', { name: PHOTOMETRIC_NAMES[p.photo] || String(p.photo) });
    if (c === 3 && (p.t4 & 2)) throw new TiffError('ccittUncompressed');
    if (c === 4 && (p.t6 & 2)) throw new TiffError('ccittUncompressed');
    return { kind: 'ccitt', nc: 1, cs: 'gray', alpha: -1, dropped: 0 };
  }
  if (c === 7) {
    if (p.bps !== 8) throw new TiffError('bits', { bits: p.bps });
    if (p.planar === 2 && p.spp > 1) throw new TiffError('jpegPlanar');
    const ph = p.photo;
    let nc, cs;
    if (ph === 0 || ph === 1) { nc = 1; cs = 'gray'; } else if (ph === 2 || ph === 6) { nc = 3; cs = 'rgb'; } else if (ph === 5) { nc = 4; cs = 'cmyk'; if (p.inkSet !== 1) throw new TiffError('inks'); } else throw new TiffError('photometric', { name: PHOTOMETRIC_NAMES[ph] || String(ph) });
    if (p.spp !== nc) throw new TiffError('jpegSamples');
    return { kind: 'jpeg', nc, cs, alpha: -1, dropped: 0 };
  }
  if (![1, 5, 8, 32946, 32773].includes(c)) throw new TiffError('compression', { name: COMPRESSION_NAMES[c] || `compression ${c}` });
  if (p.pred === 3) throw new TiffError('float');
  if (p.pred !== 1 && p.pred !== 2) throw new TiffError('predictor', { n: p.pred });
  const ph = p.photo;
  let nc, cs;
  if (ph === 0 || ph === 1 || ph === -1) { nc = 1; cs = 'gray'; } else if (ph === 2) { nc = 3; cs = 'rgb'; } else if (ph === 3) { nc = 1; cs = 'indexed'; } else if (ph === 5) { nc = 4; cs = 'cmyk'; if (p.inkSet !== 1) throw new TiffError('inks'); } else throw new TiffError('photometric', { name: PHOTOMETRIC_NAMES[ph] || String(ph) });
  if (ph === -1 && p.spp !== 1) throw new TiffError('photometric', { name: 'missing' });
  if (![1, 2, 4, 8, 16].includes(p.bps)) throw new TiffError('bits', { bits: p.bps });
  if (cs === 'indexed') {
    if (p.bps > 8) throw new TiffError('bits', { bits: p.bps });
    if (!p.colormap || p.colormap.length < 3 * (1 << p.bps)) throw new TiffError('noColormap');
  }
  if (p.spp < nc) throw new TiffError('samples');
  const extras = p.spp - nc;
  let alpha = -1, premult = false, dropped = 0;
  if (extras > 0) {
    if (p.bps < 8) throw new TiffError('bits', { bits: p.bps }); // extra samples next to 1, 2 or 4-bit samples: not read here
    const kind = p.extra[0];
    if (kind === 1 || kind === 2) { alpha = nc; premult = kind === 1; dropped = extras - 1; } else dropped = extras;
  }
  if (p.planar === 2 && p.spp > 1 && p.bps < 8) throw new TiffError('bits', { bits: p.bps });
  if (p.pred === 2 && p.bps < 8) throw new TiffError('predictor', { n: 2 });
  return { kind: 'pixels', nc, cs, alpha, premult, dropped };
}

// Resolution in dots per inch, and whether a default was used: { dx, dy, fallback: '' | 'missing' | 'relative' }.
export function resolution(p) {
  const ok = (r) => r && Number.isFinite(r) && r >= 1 && r <= 100000;
  let x = p.xres, y = p.yres;
  if (!ok(x) && ok(y)) x = y; // one of the two given: square pixels
  if (!ok(y) && ok(x)) y = x;
  if (!ok(x) || !ok(y)) return { dx: 72, dy: 72, fallback: 'missing' };
  if (p.unit === 1) return { dx: 72, dy: (72 * y) / x, fallback: 'relative' }; // no absolute unit: keep the shape, 72 dpi across
  if (p.unit === 3) return { dx: x * 2.54, dy: y * 2.54, fallback: '' };
  return { dx: x, dy: y, fallback: '' };
}

// ---------- unpacking ----------
// PackBits (Section 9): fills exactly `want` bytes or returns fewer when the data ends first
export function unpackBits(src, want) {
  const out = new Uint8Array(want);
  let i = 0, o = 0;
  while (o < want && i < src.length) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) { const k = Math.min(n + 1, want - o, src.length - i); out.set(src.subarray(i, i + k), o); i += n + 1; o += k; }
    else if (n !== -128) { if (i >= src.length) break; const k = Math.min(1 - n, want - o); out.fill(src[i++], o, o + k); o += k; }
  }
  return o === want ? out : out.subarray(0, o);
}

// LZW (Section 13): codes stored high bit first, 9 to 12 bits, code width growing after entries 510, 1022 and 2046
export function unLzw(src, want) {
  const out = new Uint8Array(want);
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
  let next = 258, width = 9, old = -1, o = 0;
  let bitbuf = 0, bits = 0, i = 0;
  const get = () => {
    while (bits < width) { if (i >= src.length) return 257; bitbuf = ((bitbuf << 8) | src[i++]) >>> 0; bits += 8; }
    bits -= width;
    return (bitbuf >>> bits) & ((1 << width) - 1);
  };
  const write = (code) => {
    const L = len[code];
    let end = o + L, c = code;
    if (end > want) { // more data than the strip holds: keep what fits
      for (let k = L - 1; k >= 0; k--) { if (o + k < want) out[o + k] = suffix[c]; c = prefix[c]; }
      o = want; return;
    }
    for (let k = end - 1; k >= o; k--) { out[k] = suffix[c]; c = prefix[c]; }
    o = end;
  };
  const add = (pre, ch) => {
    if (next >= 4096) return;
    prefix[next] = pre; suffix[next] = ch; first[next] = first[pre]; len[next] = len[pre] + 1; next++;
    if (next === 511) width = 10; else if (next === 1023) width = 11; else if (next === 2047) width = 12;
  };
  while (o < want) {
    let code = get();
    if (code === 257) break;
    if (code === 256) {
      next = 258; width = 9;
      code = get();
      if (code === 257) break;
      if (code > 255) throw new TiffError('damaged', { why: 'LZW code after a clear code' });
      write(code); old = code; continue;
    }
    if (old < 0) { if (code > 255) throw new TiffError('damaged', { why: 'LZW data without a clear code' }); write(code); old = code; continue; }
    if (code < next) { write(code); add(old, first[code]); }
    else if (code === next) { add(old, first[old]); write(code); }
    else throw new TiffError('damaged', { why: 'LZW code out of range' });
    old = code;
  }
  return o === want ? out : out.subarray(0, o);
}

// zlib data (Deflate, compression 8 and 32946) through the platform's DecompressionStream. Bytes some writers
// leave after the end of the stream make the stream fail after it has given everything: what came out is kept.
export async function unDeflate(src, want) {
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(src).catch(() => {}); w.close().catch(() => {});
  const r = ds.readable.getReader();
  const out = new Uint8Array(want);
  let o = 0;
  try {
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      const k = Math.min(value.length, want - o);
      out.set(value.subarray(0, k), o); o += k;
      if (o >= want) { r.cancel().catch(() => {}); break; }
    }
  } catch (e) { if (o < want) throw new TiffError('damaged', { why: 'Deflate data: ' + (e && e.message) }); }
  return o === want ? out : out.subarray(0, o);
}

// bits of each byte reversed (FillOrder 2: the first bit of the data is the low bit of the byte)
const REV = new Uint8Array(256);
for (let i = 0; i < 256; i++) { let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 1 << (7 - b); REV[i] = r; }
export function reverseBits(u) { const o = new Uint8Array(u.length); for (let i = 0; i < u.length; i++) o[i] = REV[u[i]]; return o; }

// The unpacked bytes of one strip or tile (rows of the segment's width, each row padded to a byte), predictor undone,
// 16-bit samples in the file's byte order. Throws 'damaged' when the data gives fewer bytes than the segment holds.
export async function unpackSegment(p, seg, raw, le) {
  const perPixel = p.planar === 2 ? 1 : p.spp;
  const rowBytes = Math.ceil((seg.w * perPixel * p.bps) / 8);
  const want = rowBytes * seg.h;
  if (p.fill === 2) raw = reverseBits(raw);
  let u;
  if (p.comp === 1) u = raw.length >= want ? raw.subarray(0, want) : raw;
  else if (p.comp === 5) u = unLzw(raw, want);
  else if (p.comp === 8 || p.comp === 32946) u = await unDeflate(raw, want);
  else if (p.comp === 32773) u = unpackBits(raw, want);
  else throw new TiffError('compression', { name: COMPRESSION_NAMES[p.comp] || `compression ${p.comp}` });
  if (u.length < want) throw new TiffError('damaged', { why: `${u.length} of ${want} bytes` });
  if (p.pred === 2) { u = u === raw ? u.slice() : u; undoPredictor(u, seg.w, seg.h, perPixel, p.bps, le); }
  return u;
}

// Horizontal differencing (Section 14): each sample minus the same sample of the pixel to its left, per row
function undoPredictor(u, w, h, n, bps, le) {
  if (bps === 8) {
    const rb = w * n;
    for (let y = 0; y < h; y++) { const r = y * rb; for (let i = n; i < rb; i++) u[r + i] = (u[r + i] + u[r + i - n]) & 255; }
  } else if (bps === 16) {
    const v = new DataView(u.buffer, u.byteOffset, u.byteLength), rb = w * n * 2;
    for (let y = 0; y < h; y++) { const r = y * rb; for (let i = n; i < w * n; i++) { const o = r + i * 2; v.setUint16(o, (v.getUint16(o, le) + v.getUint16(o - n * 2, le)) & 0xffff, le); } }
  }
}

// The whole page's samples, interleaved (planes put together), rows padded to a byte, 16-bit samples big-endian
// (the PDF order). onSegment(done, total) after each strip or tile, may be async.
export async function readPixels(src, p, le, onSegment) {
  const spp = p.spp, planes = p.planar === 2 && spp > 1;
  const rowBytes = Math.ceil((p.W * spp * p.bps) / 8);
  const total = rowBytes * p.H;
  if (total > LIMITS.pageBytes) throw new TiffError('pageTooBig', { bytes: total, limit: LIMITS.pageBytes });
  const page = new Uint8Array(total);
  const B = p.bps / 8; // bytes per sample when 8 or 16 bits
  for (let k = 0; k < p.segs.length; k++) {
    const s = p.segs[k];
    const raw = await readAt(src, s.off, s.len);
    const u = await unpackSegment(p, s, raw, le);
    const w = Math.min(s.w, p.W - s.x), h = Math.min(s.h, p.H - s.y);
    if (!planes) {
      const srb = Math.ceil((s.w * spp * p.bps) / 8), cb = Math.ceil((w * spp * p.bps) / 8), xb = (s.x * spp * p.bps) / 8;
      for (let y = 0; y < h; y++) page.set(u.subarray(y * srb, y * srb + cb), (s.y + y) * rowBytes + xb);
    } else { // one plane: each sample to its place among the pixel's samples (8 or 16 bits)
      const sb = B, srb = s.w * sb;
      for (let y = 0; y < h; y++) {
        let o = (s.y + y) * rowBytes + (s.x * spp + s.plane) * sb, i = y * srb;
        for (let x = 0; x < w; x++, o += spp * sb, i += sb) { page[o] = u[i]; if (sb === 2) page[o + 1] = u[i + 1]; }
      }
    }
    if (onSegment) await onSegment(k + 1, p.segs.length);
  }
  if (p.bps === 16 && le) for (let i = 0; i + 1 < total; i += 2) { const a = page[i]; page[i] = page[i + 1]; page[i + 1] = a; }
  return page;
}

// Split interleaved page samples into the colour samples and the alpha samples (8 or 16 bits); extra samples
// other than alpha are left out. Without extra samples the page buffer itself is the colour data.
export function splitSamples(page, p, info) {
  if (p.spp === info.nc) return { color: page, alpha: null };
  const B = p.bps / 8, n = p.W * p.H, spp = p.spp, nc = info.nc;
  const color = new Uint8Array(n * nc * B), alpha = info.alpha >= 0 ? new Uint8Array(n * B) : null;
  for (let i = 0; i < n; i++) {
    const s = i * spp * B;
    color.set(page.subarray(s, s + nc * B), i * nc * B);
    if (alpha) { alpha[i * B] = page[s + nc * B]; if (B === 2) alpha[i * B + 1] = page[s + nc * B + 1]; }
  }
  return { color, alpha };
}

// ---------- fax codes (ITU-T T.4 Tables 2, 3a, 3b and 4) ----------
const WHITE_TERM = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100';
const BLACK_TERM = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111';
const WHITE_MAKEUP = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011';
const BLACK_MAKEUP = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101';
const EXT_MAKEUP = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111'; // 1792 to 2560 by 64, both colours

// 13-bit lookup tables: entry = code length << 16 | run length + 1 (0: no code starts with these bits)
function runTable(term, makeup) {
  const t = new Uint32Array(1 << 13);
  const put = (code, run) => { const L = code.length, v = parseInt(code, 2) << (13 - L); for (let i = 0; i < 1 << (13 - L); i++) t[v + i] = (L << 16) | (run + 1); };
  term.split(' ').forEach((c, i) => put(c, i));
  makeup.split(' ').forEach((c, i) => put(c, 64 * (i + 1)));
  EXT_MAKEUP.split(' ').forEach((c, i) => put(c, 1792 + 64 * i));
  return t;
}
export const FAX_TABLES = { WHITE_TERM, BLACK_TERM, WHITE_MAKEUP, BLACK_MAKEUP, EXT_MAKEUP };
let WT = null, BT = null;
// two-dimensional modes (Table 4): [code, mode]; mode: 'P', 'H', or a vertical offset -3..3
const MODES = [['0001', 'P'], ['001', 'H'], ['1', 0], ['011', 1], ['000011', 2], ['0000011', 3], ['010', -1], ['000010', -2], ['0000010', -3]];
let MT = null;

// Decodes one strip or tile of fax data to rows of bits, 1 = a pixel of a black run (as the fax codes name them),
// rows padded to a byte. mode: 'mh' (compression 2), 't4' (compression 3, t4 = T4Options), 't6' (compression 4).
// Rows a T.6 stream ends early (end-of-block) are left white, as the TIFF specification allows.
export function decodeFax(src, w, rows, mode, t4 = 0) {
  if (!WT) { WT = runTable(WHITE_TERM, WHITE_MAKEUP); BT = runTable(BLACK_TERM, BLACK_MAKEUP); MT = new Uint32Array(1 << 7); for (const [c, m] of MODES) { const L = c.length, v = parseInt(c, 2) << (7 - L); for (let i = 0; i < 1 << (7 - L); i++) MT[v + i] = (L << 8) | (m === 'P' ? 10 : m === 'H' ? 11 : m + 4); } }
  const rb = (w + 7) >> 3, out = new Uint8Array(rb * rows);
  const nbits = src.length * 8;
  let pos = 0;
  const peek = (n) => { // n <= 24 bits from pos, zeros past the end
    let v = 0;
    for (let k = 0; k < n; k++) { const b = pos + k; v = (v << 1) | (b < nbits ? (src[b >> 3] >> (7 - (b & 7))) & 1 : 0); }
    return v;
  };
  const peek13 = () => { // faster path for 13 bits
    const b = pos >> 3, s = pos & 7;
    const x = ((src[b] || 0) << 16) | ((src[b + 1] || 0) << 8) | (src[b + 2] || 0);
    return (x >> (11 - s)) & 0x1fff;
  };
  const fail = (why, y) => { throw new TiffError('damaged', { why: `fax data, row ${y + 1}: ${why}` }); };
  const run = (black, y) => { // one run: make-up codes then a terminating code
    let total = 0;
    for (;;) {
      if (pos >= nbits) fail('data ends inside a row', y);
      const e = (black ? BT : WT)[peek13()];
      if (!e) fail('unknown code', y);
      pos += e >>> 16;
      const r = (e & 0xffff) - 1;
      total += r;
      if (r < 64) return total;
    }
  };
  const isEol = () => peek(12) === 1;
  // skip fill bits (zeros) and one EOL code word if one is there; true when an EOL was taken
  const takeEol = () => {
    if (peek(11) !== 0) return false;
    let k = 0;
    while (pos + k < nbits && ((src[(pos + k) >> 3] >> (7 - ((pos + k) & 7))) & 1) === 0) k++;
    if (k < 11 || pos + k >= nbits) return false;
    pos += k + 1; return true;
  };
  let ref = new Int32Array(w + 4), refN = 0, cur = new Int32Array(w + 4), curN = 0;
  const setRun = (y, a, b) => { // pixels a..b-1 of row y black
    const o = y * rb;
    for (let x = a; x < b;) {
      if ((x & 7) === 0 && b - x >= 8) { out[o + (x >> 3)] = 255; x += 8; } else { out[o + (x >> 3)] |= 0x80 >> (x & 7); x++; }
    }
  };
  const row1D = (y) => {
    let a = 0, black = false; curN = 0;
    while (a < w) {
      const r = run(black, y);
      if (a + r > w) fail('row longer than the image', y);
      if (black) setRun(y, a, a + r);
      a += r; cur[curN++] = a; black = !black;
    }
  };
  const row2D = (y) => {
    // reference line changes with three end markers, so b1 and b2 always exist
    ref[refN] = w; ref[refN + 1] = w; ref[refN + 2] = w;
    let a0 = -1, color = 0, i = 0; curN = 0;
    while (a0 < w) {
      // b1: the first change on the reference line right of a0 to the other colour (even index: to black)
      while (i > 0 && ref[i - 1] > a0) i--;
      while (ref[i] <= a0) i++;
      if ((i & 1) !== color) i++;
      const b1 = ref[i], b2 = ref[i + 1];
      const e = MT[peek(7)];
      if (!e) {
        if (peek(10) === 0b0000001111) throw new TiffError('ccittUncompressed');
        fail(peek(12) === 1 ? 'end of data inside a row' : 'unknown mode', y);
      }
      pos += e >> 8;
      const m = e & 0xff;
      const start = a0 < 0 ? 0 : a0;
      if (m === 10) { // pass
        if (color) setRun(y, start, b2);
        a0 = b2;
      } else if (m === 11) { // horizontal
        const r1 = run(color === 1, y), r2 = run(color === 0, y);
        let a1 = start + r1, a2 = a1 + r2;
        if (a2 > w) fail('row longer than the image', y);
        if (color) setRun(y, start, a1); else setRun(y, a1, a2);
        cur[curN++] = a1; cur[curN++] = a2; a0 = a2;
      } else { // vertical
        const a1 = b1 + (m - 4);
        if (a1 < start || a1 > w) fail('position outside the row', y);
        if (color) setRun(y, start, a1);
        cur[curN++] = a1; a0 = a1; color ^= 1;
      }
    }
    const t = ref; ref = cur; cur = t; refN = curN;
  };
  const twoD = mode === 't6' || (mode === 't4' && (t4 & 1));
  for (let y = 0; y < rows; y++) {
    if (mode === 't6') {
      if (y === 0) refN = 0;
      if (isEol()) { pos += 12; if (isEol()) break; fail('end-of-line in the middle of the data', y); } // EOFB: the rest stays white
      row2D(y);
    } else if (mode === 'mh') {
      row1D(y); pos = (pos + 7) & ~7;
    } else {
      const eol = takeEol();
      let one = true;
      if (twoD) { if (!eol && y > 0) fail('two-dimensional data without an end-of-line code', y); one = eol ? peek(1) === 1 : true; if (eol) pos += 1; }
      if (pos >= nbits) break;
      if (one) { row1D(y); const t = ref; ref = cur; cur = t; refN = curN; } else row2D(y);
    }
  }
  return out;
}

// ---------- JPEG streams (compression 7) ----------
// The JPEG stream of one strip or tile as a PDF or a JPEG viewer needs it: the JPEGTables entries (between their
// start and end markers) put in right after the segment's start marker. The coded picture data is not touched.
export function jpegStream(seg, tables) {
  if (seg.length < 4 || seg[0] !== 0xff || seg[1] !== 0xd8) throw new TiffError('damaged', { why: 'JPEG segment without a start marker' });
  if (!tables || tables.length < 4) return seg;
  let end = tables.length;
  if (tables[end - 2] === 0xff && tables[end - 1] === 0xd9) end -= 2;
  const body = tables.subarray(tables[0] === 0xff && tables[1] === 0xd8 ? 2 : 0, end);
  const out = new Uint8Array(seg.length + body.length);
  out.set(seg.subarray(0, 2), 0); out.set(body, 2); out.set(seg.subarray(2), 2 + body.length);
  return out;
}

// Reads a JPEG stream's frame header: { sof, precision, w, h, nc, adobe (transform byte or -1), dataStart (offset of
// the first byte after the first scan header) }. Throws when there is no frame or the process is one PDF cannot read.
export function jpegInfo(u) {
  let i = 2, info = null, adobe = -1;
  while (i + 4 <= u.length) {
    if (u[i] !== 0xff) throw new TiffError('damaged', { why: 'JPEG marker expected' });
    const m = u[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const L = (u[i + 2] << 8) | u[i + 3];
    if (m === 0xee && L >= 14 && String.fromCharCode(u[i + 4], u[i + 5], u[i + 6], u[i + 7], u[i + 8]) === 'Adobe') adobe = u[i + 15];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 10 > u.length) throw new TiffError('damaged', { why: 'JPEG frame header cut' });
      info = { sof: m - 0xc0, precision: u[i + 4], h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8], nc: u[i + 9] };
    }
    if (m === 0xda) { if (!info) break; return { ...info, adobe, dataStart: i + 2 + L }; }
    if (m === 0xd9) break;
    i += 2 + L;
  }
  throw new TiffError('damaged', { why: 'JPEG stream without a frame or scan' });
}

// ---------- page geometry ----------
// The page in points and the matrix from image pixel space (x right, y down, 0..W, 0..H) to PDF page space.
// Orientation (tag 274) is applied as the TIFF and Exif values say where row 0 and column 0 are seen;
// paper: 'orig' (size from the resolution), 'a4' or 'letter' (the picture fitted inside, centred, turned paper for wide pictures).
export const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
export function pageGeometry(p, paper = 'orig') {
  const { dx, dy, fallback } = resolution(p);
  const pw = 72 / dx, ph = 72 / dy; // points per pixel across and down
  const Wp = p.W * pw, Hp = p.H * ph;
  const turned = p.orient >= 5;
  let dispW = turned ? Hp : Wp, dispH = turned ? Wp : Hp;
  // stored point (U, V), V down → shown point (x, y), y down: [a b c d e f] as x = aU + cV + e, y = bU + dV + f
  const O = {
    1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, Wp, 0], 3: [-1, 0, 0, -1, Wp, Hp], 4: [1, 0, 0, -1, 0, Hp],
    5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, Hp, 0], 7: [0, -1, -1, 0, Hp, Wp], 8: [0, -1, 1, 0, 0, Wp],
  }[p.orient];
  let s = 1, W, H, ox = 0, oy = 0, shrunk = false;
  if (PAPER[paper]) {
    [W, H] = PAPER[paper];
    if (dispW > dispH) [W, H] = [H, W];
    s = Math.min(W / dispW, H / dispH);
    ox = (W - dispW * s) / 2; oy = (H - dispH * s) / 2;
  } else {
    const big = Math.max(dispW, dispH);
    if (big > LIMITS.page) { s = LIMITS.page / big; shrunk = true; }
    W = dispW * s; H = dispH * s;
  }
  // pixel (u, v) → stored point (u*pw, v*ph) → shown (x, y) → page (ox + s x, H - oy - s y)
  const toStored = [pw, 0, 0, ph, 0, 0];
  const toPage = [s, 0, 0, -s, ox, H - oy];
  const M = mul(mul(toStored, O), toPage);
  return { W, H, M, dx, dy, fallback, shrunk, dispW, dispH };
}
// apply A, then B (PDF matrices as [a b c d e f])
export function mul(A, B) {
  return [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3], A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5]];
}

export { readAt, sizeOf };
