// Decoding filters other than FlateDecode (ISO 32000-1 7.4.2, 7.4.3, 7.4.4,
// 7.4.5). Used to read page content streams.
import { PdfError } from './parse.js';

const WS = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;

function grow(buf, len, need, max) {
  if (len + need <= buf.length) return buf;
  if (len + need > max) throw new PdfError('stream-too-large', `decoded stream is larger than ${max} bytes`);
  const n = new Uint8Array(Math.min(max, Math.max(buf.length * 2, len + need)));
  n.set(buf.subarray(0, len));
  return n;
}

export function asciiHex(b, max) {
  let out = new Uint8Array(Math.min(max, (b.length >> 1) + 1));
  let n = 0;
  let hi = -1;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 62) break;
    if (WS(c)) continue;
    let v;
    if (c >= 48 && c <= 57) v = c - 48;
    else if (c >= 65 && c <= 70) v = c - 55;
    else if (c >= 97 && c <= 102) v = c - 87;
    else throw new PdfError('filter-broken', 'bad character in ASCIIHexDecode data');
    if (hi < 0) hi = v;
    else { out = grow(out, n, 1, max); out[n++] = (hi << 4) | v; hi = -1; }
  }
  if (hi >= 0) { out = grow(out, n, 1, max); out[n++] = hi << 4; }
  return out.subarray(0, n);
}

export function ascii85(b, max) {
  let out = new Uint8Array(Math.min(max, b.length));
  let n = 0;
  const g = [];
  let i = 0;
  // A leading <~ is not part of ASCII85Decode data in PDF (7.4.3); renderers
  // read such a stream as empty, so it is refused rather than decoded.
  for (let k = 0; k < b.length && WS(b[k]); k++) i = k + 1;
  if (b[i] === 60 && b[i + 1] === 126) throw new PdfError('filter-broken', 'ASCII85Decode data starts with <~, which renderers do not decode');
  for (; i < b.length; i++) {
    const c = b[i];
    if (WS(c)) continue;
    if (c === 126) break; // ~>
    if (c === 122 && g.length === 0) { out = grow(out, n, 4, max); out[n++] = 0; out[n++] = 0; out[n++] = 0; out[n++] = 0; continue; }
    if (c < 33 || c > 117) throw new PdfError('filter-broken', 'bad character in ASCII85Decode data');
    g.push(c - 33);
    if (g.length === 5) {
      const v = (((g[0] * 85 + g[1]) * 85 + g[2]) * 85 + g[3]) * 85 + g[4];
      if (v > 0xffffffff) throw new PdfError('filter-broken', 'ASCII85 group out of range');
      out = grow(out, n, 4, max);
      out[n++] = v >>> 24; out[n++] = (v >>> 16) & 255; out[n++] = (v >>> 8) & 255; out[n++] = v & 255;
      g.length = 0;
    }
  }
  if (g.length === 1) throw new PdfError('filter-broken', 'ASCII85 final group of one character');
  if (g.length > 1) {
    const k = g.length;
    while (g.length < 5) g.push(84);
    const v = (((g[0] * 85 + g[1]) * 85 + g[2]) * 85 + g[3]) * 85 + g[4];
    const bytes = [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out = grow(out, n, k - 1, max);
    for (let j = 0; j < k - 1; j++) out[n++] = bytes[j];
  }
  return out.subarray(0, n);
}

export function lzw(b, early, max) {
  let out = new Uint8Array(Math.min(max, b.length * 3 + 16));
  let n = 0;
  let table = [];
  let next = 258;
  let width = 9;
  let prev = null;
  let bitBuf = 0;
  let bits = 0;
  let pos = 0;
  for (;;) {
    while (bits < width && pos < b.length) { bitBuf = ((bitBuf << 8) | b[pos++]) >>> 0; bits += 8; }
    if (bits < width) break;
    const code = (bitBuf >>> (bits - width)) & ((1 << width) - 1);
    bits -= width;
    bitBuf &= (1 << bits) - 1;
    if (code === 256) { table = []; next = 258; width = 9; prev = null; continue; }
    if (code === 257) break;
    let entry;
    if (code < 256) entry = Uint8Array.of(code);
    else if (code < next && table[code]) entry = table[code];
    else if (code === next && prev) { entry = new Uint8Array(prev.length + 1); entry.set(prev); entry[prev.length] = prev[0]; }
    else throw new PdfError('filter-broken', 'bad LZW code');
    out = grow(out, n, entry.length, max);
    out.set(entry, n);
    n += entry.length;
    if (prev && next < 4096) {
      const e = new Uint8Array(prev.length + 1);
      e.set(prev);
      e[prev.length] = entry[0];
      table[next++] = e;
    }
    prev = entry;
    if (next + early >= 1 << width && width < 12) width++;
  }
  return out.subarray(0, n);
}

export function runLength(b, max) {
  let out = new Uint8Array(Math.min(max, b.length * 2 + 16));
  let n = 0;
  let i = 0;
  while (i < b.length) {
    const L = b[i++];
    if (L === 128) break;
    if (L < 128) {
      const k = Math.min(L + 1, b.length - i);
      out = grow(out, n, k, max);
      out.set(b.subarray(i, i + k), n);
      n += k;
      i += k;
    } else {
      if (i >= b.length) break;
      const k = 257 - L;
      out = grow(out, n, k, max);
      out.fill(b[i++], n, n + k);
      n += k;
    }
  }
  return out.subarray(0, n);
}
