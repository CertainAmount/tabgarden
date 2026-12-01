// Image inputs for the appended content.
// JPEG: only the frame header is read (ITU-T T.81 B.2); the bytes go into the
// PDF unchanged under DCTDecode (ISO 32000-1 7.4.8).
// PNG: decoded here (RFC 2083) into 8-bit gray or RGB samples plus an optional
// 8-bit alpha channel, which becomes a soft mask (ISO 32000-1 11.6.5.3).
import { PdfError } from './parse.js';
import { inflate, unfilter } from './flate.js';

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

export function sniff(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  if (bytes.length > 8 && PNG_SIG.every((v, i) => bytes[i] === v)) return 'png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  return null;
}

export function readJpeg(b) {
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) throw new PdfError('image-broken', 'JPEG marker expected');
    while (p < b.length && b[p] === 0xff) p++;
    if (p >= b.length) break;
    const m = b[p++];
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (m === 0xd9 || m === 0xda) break;
    if (p + 2 > b.length) break;
    const len = (b[p] << 8) | b[p + 1];
    if (len < 2 || p + len > b.length) throw new PdfError('image-broken', 'JPEG segment runs past the end');
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (m !== 0xc0 && m !== 0xc1 && m !== 0xc2) throw new PdfError('image-unsupported', 'JPEG coding process other than baseline, extended or progressive Huffman');
      if (len < 8) throw new PdfError('image-broken', 'JPEG frame header too short');
      const precision = b[p + 2];
      const height = (b[p + 3] << 8) | b[p + 4];
      const width = (b[p + 5] << 8) | b[p + 6];
      const comps = b[p + 7];
      if (precision !== 8) throw new PdfError('image-unsupported', 'JPEG with other than 8-bit samples');
      if (width === 0 || height === 0) throw new PdfError('image-unsupported', 'JPEG without a height in the frame header');
      if (comps !== 1 && comps !== 3) throw new PdfError('image-unsupported', `JPEG with ${comps} components (only gray and color are taken)`);
      return { width, height, colorSpace: comps === 1 ? 'DeviceGray' : 'DeviceRGB' };
    }
    p += len;
  }
  throw new PdfError('image-broken', 'JPEG has no frame header');
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b, s, e) {
  let c = 0xffffffff;
  for (let i = s; i < e; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

// Returns { width, height, gray, color: Uint8Array, alpha: Uint8Array|null }.
export async function readPng(b, maxPixels) {
  let p = 8;
  let ihdr = null;
  let plte = null;
  let trns = null;
  const idat = [];
  let idatLen = 0;
  let ended = false;
  while (p + 12 <= b.length) {
    const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (len > b.length - p - 12) throw new PdfError('image-broken', `PNG chunk ${type} runs past the end`);
    const ds = p + 8;
    const de = ds + len;
    const crc = ((b[de] << 24) | (b[de + 1] << 16) | (b[de + 2] << 8) | b[de + 3]) >>> 0;
    if (crc32(b, p + 4, de) !== crc) throw new PdfError('image-broken', `PNG chunk ${type} has a bad CRC`);
    if (type === 'IHDR') {
      if (len !== 13) throw new PdfError('image-broken', 'bad PNG IHDR');
      ihdr = {
        width: ((b[ds] << 24) | (b[ds + 1] << 16) | (b[ds + 2] << 8) | b[ds + 3]) >>> 0,
        height: ((b[ds + 4] << 24) | (b[ds + 5] << 16) | (b[ds + 6] << 8) | b[ds + 7]) >>> 0,
        depth: b[ds + 8], ct: b[ds + 9], comp: b[ds + 10], filter: b[ds + 11], interlace: b[ds + 12],
      };
    } else if (type === 'PLTE') plte = b.subarray(ds, de);
    else if (type === 'tRNS') trns = b.subarray(ds, de);
    else if (type === 'IDAT') { idat.push(b.subarray(ds, de)); idatLen += len; }
    else if (type === 'IEND') { ended = true; break; }
    p = de + 4;
  }
  if (!ihdr) throw new PdfError('image-broken', 'PNG has no IHDR');
  if (!ended && idat.length === 0) throw new PdfError('image-broken', 'PNG has no image data');
  const { width: W, height: H, depth, ct, interlace } = ihdr;
  if (!(ct in CHANNELS) || !DEPTHS[ct].includes(depth) || ihdr.comp !== 0 || ihdr.filter !== 0 || interlace > 1) {
    throw new PdfError('image-unsupported', 'PNG header has an unknown combination');
  }
  if (W === 0 || H === 0 || W * H > maxPixels) throw new PdfError('image-too-large', `PNG is empty or has more than ${maxPixels} pixels`);
  if (ct === 3 && (!plte || plte.length % 3 !== 0 || plte.length === 0)) throw new PdfError('image-broken', 'PNG palette missing');
  const ch = CHANNELS[ct];
  const bitsPP = ch * depth;
  const bpp = Math.max(1, bitsPP >> 3);

  const passes = interlace ? ADAM7 : [[0, 0, 1, 1]];
  const dims = passes.map(([x0, y0, dx, dy]) => {
    const pw = W > x0 ? Math.ceil((W - x0) / dx) : 0;
    const ph = H > y0 ? Math.ceil((H - y0) / dy) : 0;
    return { pw, ph, rowBytes: Math.ceil((pw * bitsPP) / 8) };
  });
  let need = 0;
  for (const d of dims) if (d.pw && d.ph) need += d.ph * (d.rowBytes + 1);

  const z = new Uint8Array(idatLen);
  let q = 0;
  for (const c of idat) { z.set(c, q); q += c.length; }
  const { data } = await inflate(z, need + 1024);
  if (data.length < need) throw new PdfError('image-broken', 'PNG image data is shorter than its size says');

  const gray = ct === 0 || ct === 4;
  const outCh = gray ? 1 : 3;
  const color = new Uint8Array(W * H * outCh);
  const hasAlpha = ct === 4 || ct === 6 || !!trns;
  const alpha = hasAlpha ? new Uint8Array(W * H).fill(255) : null;
  const maxV = (1 << Math.min(depth, 8)) - 1;
  let tKey = null;
  if (trns && ct === 0 && trns.length >= 2) tKey = [(trns[0] << 8) | trns[1]];
  if (trns && ct === 2 && trns.length >= 6) tKey = [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]];
  const nPal = plte ? plte.length / 3 : 0;

  const smp = new Int32Array(4);
  const to8 = (v) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / maxV));
  let pos = 0;
  for (let pi = 0; pi < passes.length; pi++) {
    const [x0, y0, dx, dy] = passes[pi];
    const { pw, ph, rowBytes } = dims[pi];
    if (!pw || !ph) continue;
    const rows = new Uint8Array(ph * rowBytes);
    pos = unfilter(data, pos, ph, rowBytes, bpp, rows, 0);
    for (let y = 0; y < ph; y++) {
      const r = y * rowBytes;
      const oy = y0 + y * dy;
      for (let x = 0; x < pw; x++) {
        const ox = x0 + x * dx;
        const o = oy * W + ox;
        // read ch samples
        const s = smp;
        for (let c = 0; c < ch; c++) {
          if (depth === 16) {
            const i = r + (x * ch + c) * 2;
            s[c] = (rows[i] << 8) | rows[i + 1];
          } else if (depth === 8) s[c] = rows[r + x * ch + c];
          else {
            const bit = (x * ch + c) * depth;
            s[c] = (rows[r + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxV;
          }
        }
        if (ct === 3) {
          const idx = s[0];
          if (idx >= nPal) throw new PdfError('image-broken', 'PNG palette index out of range');
          color[o * 3] = plte[idx * 3];
          color[o * 3 + 1] = plte[idx * 3 + 1];
          color[o * 3 + 2] = plte[idx * 3 + 2];
          if (alpha) alpha[o] = idx < trns.length ? trns[idx] : 255;
        } else if (gray) {
          color[o] = to8(s[0]);
          if (ct === 4) alpha[o] = to8(s[1]);
          else if (tKey && s[0] === tKey[0]) alpha[o] = 0;
        } else {
          color[o * 3] = to8(s[0]);
          color[o * 3 + 1] = to8(s[1]);
          color[o * 3 + 2] = to8(s[2]);
          if (ct === 6) alpha[o] = to8(s[3]);
          else if (tKey && s[0] === tKey[0] && s[1] === tKey[1] && s[2] === tKey[2]) alpha[o] = 0;
        }
      }
    }
  }
  let keepAlpha = false;
  if (alpha) for (let i = 0; i < alpha.length; i++) if (alpha[i] !== 255) { keepAlpha = true; break; }
  return { width: W, height: H, gray, color, alpha: keepAlpha ? alpha : null };
}
