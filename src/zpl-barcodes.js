// ZPL Viewer: the barcode symbols it draws, written here from the symbologies' published rules (no library): Code 128,
// Code 39, QR Code (model 2) and Data Matrix (ECC 200). Each encoder returns modules only (which are dark), never
// pixels: src/zpl-engine.js turns them into dots with the label's module width. A value an encoder cannot hold throws
// BarcodeError with a code the page says in words. The symbols are read back by a decoder of another project in
// research/zpl-viewer/decode-check.mjs (tests/zpl-viewer.mjs compares its record with what this file draws now).
// Nothing here touches the page: the Node tests import it.

export class BarcodeError extends Error { constructor(code, info = {}) { super(code); this.name = 'BarcodeError'; this.code = code; this.info = info; } }

// ---------- Code 128 ----------
// widths of bar, space, bar, space, bar, space for values 0..105, and the stop pattern (7 elements, ends with a bar)
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 ' +
  '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 ' +
  '311141 411131 211412 211214 211232').split(' ');
export const C128_STOP = '2331112';
export const C128_PATTERNS = C128;
const START = { A: 103, B: 104, C: 105 }, FNC1 = 102, TO_C = 99, TO_B = 100, TO_A = 101;
// value of a character in subset B (32..127 -> 0..95), A (0..95: 32..95 -> 0..63, 0..31 -> 64..95)
const inB = (c) => c >= 32 && c <= 127;
const inA = (c) => c >= 0 && c <= 95;
const valB = (c) => c - 32, valA = (c) => (c >= 32 ? c - 32 : c + 64);

// ZPL's mode N field data: subset B unless a start code begins it (>9 A, >: B, >; C), invocation codes >5 (to C), >6
// (to B), >7 (to A), >8 (FNC1), >< and >0 (a ">"), >= ("~"). In subset C digits are taken in pairs: a pair whose
// second character is not a digit is dropped, a first character that is not a digit is dropped, a lone digit before a
// change of subset is dropped (the manual's rules for ^BC). Returns { values, text } (text: what the interpretation
// line shows) or throws BarcodeError('c128-char', 'c128-odd', 'empty').
export function code128ModeN(data) {
  let set = 'B', i = 0;
  const values = [], shown = [];
  if (data[0] === '>' && (data[1] === '9' || data[1] === ':' || data[1] === ';')) { set = data[1] === '9' ? 'A' : data[1] === ':' ? 'B' : 'C'; i = 2; }
  values.push(START[set]);
  let pend = '';
  while (i < data.length) {
    const ch = data[i];
    if (ch === '>' && i + 1 < data.length) {
      const k = data[i + 1];
      const change = { 5: 'C', 6: 'B', 7: 'A' }[k];
      if (change) { pend = ''; if (change !== set) { values.push(change === 'C' ? TO_C : change === 'B' ? TO_B : TO_A); set = change; } i += 2; continue; }
      if (k === '8') { if (pend) throw new BarcodeError('c128-odd'); values.push(FNC1); i += 2; continue; }
      const lit = k === '<' || k === '0' ? '>' : k === '=' ? '~' : null;
      if (lit) { if (set === 'C') throw new BarcodeError('c128-char', { char: lit }); const c = lit.charCodeAt(0); values.push(set === 'A' ? valA(c) : valB(c)); shown.push(lit); i += 2; continue; }
      throw new BarcodeError('c128-char', { char: '>' + k });
    }
    if (set === 'C') {
      if (!/[0-9]/.test(ch)) { pend = ''; i++; continue; }
      if (!pend) { pend = ch; i++; continue; }
      values.push(Number(pend + ch)); shown.push(pend + ch); pend = ''; i++; continue;
    }
    const c = ch.charCodeAt(0);
    if (set === 'A' ? !inA(c) : !inB(c) || c === 127) throw new BarcodeError('c128-char', { char: ch });
    values.push(set === 'A' ? valA(c) : valB(c)); shown.push(ch); i++;
  }
  // a lone digit at the end (or before FNC1): the guide says what a printer does only before a change of subset, so the
  // barcode is not drawn rather than drawn without that digit
  if (pend) throw new BarcodeError('c128-odd');
  if (values.length < 2) throw new BarcodeError('empty');
  return { values, text: shown.join('') };
}
// ZPL's mode A (automatic): subset C for runs of four or more digits (an even number of them; the odd one first goes
// in B), B for the rest (A where a control character needs it). Returns { values, text }.
export function code128Auto(data) {
  const codes = [...data].map((ch) => ch.codePointAt(0));
  for (const c of codes) if (c > 127) throw new BarcodeError('c128-char', { char: String.fromCodePoint(c) });
  const values = [];
  let set = null, i = 0;
  const digitsAt = (k) => { let n = 0; while (k + n < codes.length && codes[k + n] >= 48 && codes[k + n] <= 57) n++; return n; };
  const go = (s) => { if (set === s) return; values.push(set === null ? START[s] : s === 'C' ? TO_C : s === 'B' ? TO_B : TO_A); set = s; };
  while (i < codes.length) {
    const run = digitsAt(i);
    if (run >= 4 || (set === null && run >= 2 && run % 2 === 0 && run === codes.length)) {
      if (run % 2) { go(set === 'A' ? 'A' : 'B'); values.push(valB(codes[i])); i++; } // (a digit has the same value in A and B)
      go('C');
      for (let k = 0; k < run - (run % 2); k += 2) { values.push((codes[i] - 48) * 10 + codes[i + 1] - 48); i += 2; }
      continue;
    }
    const c = codes[i];
    if (c < 32) go('A'); else if (set !== 'A' || c > 95) go('B');
    values.push(set === 'A' ? valA(c) : valB(c)); i++;
  }
  if (!values.length) throw new BarcodeError('empty');
  return { values, text: data };
}
// values (start first, no check) -> module runs: [bar, space, bar, …] in modules, with the mod 103 check and the stop
export function code128Runs(values) {
  let sum = values[0];
  for (let k = 1; k < values.length; k++) sum += values[k] * k;
  const all = [...values, sum % 103];
  const runs = [];
  for (const v of all) for (const d of C128[v]) runs.push(Number(d));
  for (const d of C128_STOP) runs.push(Number(d));
  return runs;
}

// ---------- Code 39 ----------
// 9 elements (bar, space, …, bar), w = wide; the characters in value order (for the mod 43 check)
const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';
const C39 = {
  0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw', 5: 'wnnwwnnnn', 6: 'nnwwwnnnn', 7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', $: 'nwnwnwnnn',
  '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
};
export const C39_PATTERNS = C39;
// data -> { runs: [elements as 'n'/'w' with a narrow gap between characters], text } (start and stop * added)
export function code39(data, check = false) {
  for (const ch of data) if (!(ch in C39) || ch === '*') throw new BarcodeError('c39-char', { char: ch });
  let body = data;
  if (check) { let s = 0; for (const ch of data) s += C39_CHARS.indexOf(ch); body += C39_CHARS[s % 43]; }
  const all = '*' + body + '*';
  const els = [];
  for (let k = 0; k < all.length; k++) { if (k) els.push('g'); for (const e of C39[all[k]]) els.push(e); }
  return { elements: els, text: all };
}

// ---------- Reed-Solomon over GF(256) ----------
function gf(prim) {
  const exp = new Uint8Array(512), log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= prim; }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const mul = (a, b) => (a && b ? exp[log[a] + log[b]] : 0);
  return { exp, log, mul };
}
const GF_QR = gf(0x11d), GF_DM = gf(0x12d);
// generator with roots a^first .. a^(first+n-1); returns coefficients high to low without the leading 1
function rsGen(F, n, first) {
  let g = [1];
  for (let i = 0; i < n; i++) {
    const r = F.exp[i + first], next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= F.mul(g[j], r); }
    g = next;
  }
  return g.slice(1);
}
function rsRemainder(F, data, gen) {
  const rem = new Array(gen.length).fill(0);
  for (const d of data) {
    const f = d ^ rem.shift(); rem.push(0);
    if (f) for (let j = 0; j < gen.length; j++) rem[j] ^= F.mul(gen[j], f);
  }
  return rem;
}

// ---------- QR Code, model 2 ----------
const QR_ECC = { // codewords of error correction per block, blocks; index = version
  L: [[0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25]],
  M: [[0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28], [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49]],
  Q: [[0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68]],
  H: [[0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]],
};
const QR_LEVEL_BITS = { L: 1, M: 0, Q: 3, H: 2 };
const qrRawModules = (v) => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
const qrDataCodewords = (v, l) => Math.floor(qrRawModules(v) / 8) - QR_ECC[l][0][v] * QR_ECC[l][1][v];
const QR_ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const countBits = (mode, v) => ({ N: [10, 12, 14], A: [9, 11, 13], B: [8, 16, 16] }[mode][v <= 9 ? 0 : v <= 26 ? 1 : 2]);
// one segment: mode N (digits), A (QR_ALNUM) or B (bytes); bytes: Uint8Array or array of 0..255
export function qrSegment(mode, bytes) {
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  const s = mode === 'B' ? null : String.fromCharCode(...bytes);
  if (mode === 'N') {
    if (!/^[0-9]*$/.test(s)) throw new BarcodeError('qr-mode', { mode });
    for (let i = 0; i < s.length; i += 3) { const p = s.slice(i, i + 3); put(Number(p), p.length * 3 + 1); }
  } else if (mode === 'A') {
    for (const ch of s) if (!QR_ALNUM.includes(ch)) throw new BarcodeError('qr-mode', { mode });
    for (let i = 0; i < s.length; i += 2) { if (i + 1 < s.length) put(QR_ALNUM.indexOf(s[i]) * 45 + QR_ALNUM.indexOf(s[i + 1]), 11); else put(QR_ALNUM.indexOf(s[i]), 6); }
  } else for (const b of bytes) put(b, 8);
  return { mode, count: mode === 'B' ? bytes.length : s.length, bits };
}
// the smallest version (1..40) that holds the segments at that level -> modules (array of rows of 0/1)
export function qrEncode(segments, level = 'M', mask = 7) {
  if (!QR_ECC[level]) throw new BarcodeError('qr-level', { level });
  let version = 0, used = 0;
  for (let v = 1; v <= 40; v++) {
    let n = 0;
    for (const s of segments) { const cb = countBits(s.mode, v); if (s.count >= 1 << cb) { n = Infinity; break; } n += 4 + cb + s.bits.length; }
    if (n <= qrDataCodewords(v, level) * 8) { version = v; used = n; break; }
  }
  if (!version) throw new BarcodeError('qr-too-long');
  const cap = qrDataCodewords(version, level) * 8;
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  for (const s of segments) { put({ N: 1, A: 2, B: 4 }[s.mode], 4); put(s.count, countBits(s.mode, version)); for (const b of s.bits) bits.push(b); }
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k]; data.push(b); }
  // blocks and their error correction, interleaved
  const nb = QR_ECC[level][1][version], ecl = QR_ECC[level][0][version], raw = Math.floor(qrRawModules(version) / 8);
  const shortBlocks = nb - (raw % nb), shortLen = Math.floor(raw / nb);
  const gen = rsGen(GF_QR, ecl, 0), blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const len = shortLen - ecl + (i < shortBlocks ? 0 : 1);
    const dat = data.slice(k, k + len); k += len;
    blocks.push({ dat, ecc: rsRemainder(GF_QR, dat, gen) });
  }
  const cw = [];
  for (let i = 0; i <= shortLen - ecl; i++) for (let j = 0; j < nb; j++) if (i < shortLen - ecl || j >= shortBlocks) cw.push(blocks[j].dat[i]);
  for (let i = 0; i < ecl; i++) for (const b of blocks) cw.push(b.ecc[i]);
  return qrMatrix(version, level, cw, mask);
}
function qrMatrix(version, level, cw, mask) {
  const size = version * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(0));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { m[y][x] = dark ? 1 : 0; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy)); if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4); } };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  // alignment patterns
  const al = [];
  if (version > 1) {
    const n = Math.floor(version / 7) + 2, step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
    al.push(6); for (let p = size - 7; al.length < n; p -= step) al.splice(1, 0, p);
  }
  for (let i = 0; i < al.length; i++) for (let j = 0; j < al.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  // format (reserved now, written after masking) and version
  const format = (msk) => {
    const d = (QR_LEVEL_BITS[level] << 3) | msk;
    let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const bits = ((d << 10) | r) ^ 0x5412;
    const bit = (i) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let r = version; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const bits = (version << 12) | r;
    for (let i = 0; i < 18; i++) { const b = ((bits >>> i) & 1) === 1, a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, b); set(c, a, b); }
  }
  // data, in two-column zigzag from the bottom right
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
      if (!fn[y][x] && i < cw.length * 8) { m[y][x] = (cw[i >>> 3] >>> (7 - (i & 7))) & 1; i++; }
    }
  }
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];
  const msk = Number.isInteger(mask) && mask >= 0 && mask <= 7 ? mask : 7;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[msk](x, y)) m[y][x] ^= 1;
  format(msk);
  return { size, modules: m, version, level, mask: msk };
}

// ---------- Data Matrix, ECC 200 ----------
// [rows, cols, data codewords, error codewords, region rows, region cols, blocks]
const DM_SIZES = [
  [10, 10, 3, 5, 1, 1, 1], [12, 12, 5, 7, 1, 1, 1], [14, 14, 8, 10, 1, 1, 1], [16, 16, 12, 12, 1, 1, 1], [18, 18, 18, 14, 1, 1, 1],
  [20, 20, 22, 18, 1, 1, 1], [22, 22, 30, 20, 1, 1, 1], [24, 24, 36, 24, 1, 1, 1], [26, 26, 44, 28, 1, 1, 1], [32, 32, 62, 36, 2, 2, 1],
  [36, 36, 86, 42, 2, 2, 1], [40, 40, 114, 48, 2, 2, 1], [44, 44, 144, 56, 2, 2, 1], [48, 48, 174, 68, 2, 2, 1], [52, 52, 204, 84, 2, 2, 2],
  [64, 64, 280, 112, 4, 4, 2], [72, 72, 368, 144, 4, 4, 4], [80, 80, 456, 192, 4, 4, 4], [88, 88, 576, 224, 4, 4, 4], [96, 96, 696, 272, 4, 4, 4],
  [104, 104, 816, 336, 4, 4, 6], [120, 120, 1050, 408, 6, 6, 6], [132, 132, 1304, 496, 6, 6, 8], [144, 144, 1558, 620, 6, 6, 10],
  [8, 18, 5, 7, 1, 1, 1], [8, 32, 10, 11, 1, 2, 1], [12, 26, 16, 14, 1, 1, 1], [12, 36, 22, 18, 1, 2, 1], [16, 36, 32, 24, 1, 2, 1], [16, 48, 49, 28, 1, 2, 1],
];
export const DM_SQUARE = DM_SIZES.filter((s) => s[0] === s[1]).map((s) => s[0]);
// bytes -> ASCII encodation codewords (digit pairs packed, 128..255 with Upper Shift)
export function dmCodewords(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 48 && b <= 57 && i + 1 < bytes.length && bytes[i + 1] >= 48 && bytes[i + 1] <= 57) { out.push(130 + (b - 48) * 10 + bytes[i + 1] - 48); i++; continue; }
    if (b > 127) out.push(235, b - 127); else out.push(b + 1);
  }
  return out;
}
// codewords -> { rows, cols, modules } in the smallest symbol that holds them (square, or rectangular when asked), or
// in rows x cols when both are given and hold them
export function dmEncode(cw, { rectangular = false, rows = 0, cols = 0 } = {}) {
  const fits = DM_SIZES.filter((s) => (rows && cols ? s[0] === rows && s[1] === cols : rectangular ? s[0] !== s[1] : s[0] === s[1]) && s[2] >= cw.length);
  if (!fits.length) throw new BarcodeError(rows && cols ? 'dm-size' : 'dm-too-long');
  const [R, C, nd, ne, rr, rc, nb] = fits.sort((a, b) => a[2] - b[2])[0];
  const data = cw.slice();
  if (data.length < nd) data.push(129);
  while (data.length < nd) { const p = data.length + 1, v = 129 + ((149 * p) % 253) + 1; data.push(v > 254 ? v - 254 : v); }
  // error correction per block, interleaved: the codeword at place k of the whole stream (data, then error correction)
  // belongs to block k mod nb (in 144x144, 1,558 data codewords for 10 blocks, so its error correction starts at block 8)
  const ecPer = ne / nb, gen = rsGen(GF_DM, ecPer, 1), ecc = new Array(ne), E = [], taken = new Array(nb).fill(0);
  for (let k = 0; k < nb; k++) {
    const part = [];
    for (let i = k; i < nd; i += nb) part.push(data[i]);
    E.push(rsRemainder(GF_DM, part, gen));
  }
  for (let j = 0; j < ne; j++) { const b = (nd + j) % nb; ecc[j] = E[b][taken[b]++]; }
  const all = data.concat(ecc);
  // place in the mapping matrix (data area without the finder and timing), then add those
  const nrow = R - 2 * rr, ncol = C - 2 * rc;
  const grid = Array.from({ length: nrow }, () => new Array(ncol).fill(-1));
  const mod = (r, c, cwi, bit) => {
    if (r < 0) { r += nrow; c += 4 - ((nrow + 4) % 8); }
    if (c < 0) { c += ncol; r += 4 - ((ncol + 4) % 8); }
    grid[r][c] = (all[cwi] >>> (7 - bit)) & 1;
  };
  const utah = (r, c, k) => { mod(r - 2, c - 2, k, 0); mod(r - 2, c - 1, k, 1); mod(r - 1, c - 2, k, 2); mod(r - 1, c - 1, k, 3); mod(r - 1, c, k, 4); mod(r, c - 2, k, 5); mod(r, c - 1, k, 6); mod(r, c, k, 7); };
  const corner1 = (k) => { mod(nrow - 1, 0, k, 0); mod(nrow - 1, 1, k, 1); mod(nrow - 1, 2, k, 2); mod(0, ncol - 2, k, 3); mod(0, ncol - 1, k, 4); mod(1, ncol - 1, k, 5); mod(2, ncol - 1, k, 6); mod(3, ncol - 1, k, 7); };
  const corner2 = (k) => { mod(nrow - 3, 0, k, 0); mod(nrow - 2, 0, k, 1); mod(nrow - 1, 0, k, 2); mod(0, ncol - 4, k, 3); mod(0, ncol - 3, k, 4); mod(0, ncol - 2, k, 5); mod(0, ncol - 1, k, 6); mod(1, ncol - 1, k, 7); };
  const corner3 = (k) => { mod(nrow - 3, 0, k, 0); mod(nrow - 2, 0, k, 1); mod(nrow - 1, 0, k, 2); mod(0, ncol - 2, k, 3); mod(0, ncol - 1, k, 4); mod(1, ncol - 1, k, 5); mod(2, ncol - 1, k, 6); mod(3, ncol - 1, k, 7); };
  const corner4 = (k) => { mod(nrow - 1, 0, k, 0); mod(nrow - 1, ncol - 1, k, 1); mod(0, ncol - 3, k, 2); mod(0, ncol - 2, k, 3); mod(0, ncol - 1, k, 4); mod(1, ncol - 3, k, 5); mod(1, ncol - 2, k, 6); mod(1, ncol - 1, k, 7); };
  let k = 0, r = 4, c = 0;
  do {
    if (r === nrow && c === 0) corner1(k++);
    if (r === nrow - 2 && c === 0 && ncol % 4) corner2(k++);
    if (r === nrow - 2 && c === 0 && ncol % 8 === 4) corner3(k++);
    if (r === nrow + 4 && c === 2 && !(ncol % 8)) corner4(k++);
    do { if (r < nrow && c >= 0 && grid[r][c] < 0) utah(r, c, k++); r -= 2; c += 2; } while (r >= 0 && c < ncol);
    r += 1; c += 3;
    do { if (r >= 0 && c < ncol && grid[r][c] < 0) utah(r, c, k++); r += 2; c -= 2; } while (r < nrow && c >= 0);
    r += 3; c += 1;
  } while (r < nrow || c < ncol);
  if (grid[nrow - 1][ncol - 1] < 0) { grid[nrow - 1][ncol - 1] = grid[nrow - 2][ncol - 2] = 1; grid[nrow - 1][ncol - 2] = grid[nrow - 2][ncol - 1] = 0; }
  // regions with their finder (solid left and bottom) and timing (alternating top and right)
  const rh = nrow / rr, rw = ncol / rc;
  const out = Array.from({ length: R }, () => new Array(C).fill(0));
  for (let gy = 0; gy < rr; gy++) for (let gx = 0; gx < rc; gx++) {
    const oy = gy * (rh + 2), ox = gx * (rw + 2);
    for (let y = 0; y < rh + 2; y++) for (let x = 0; x < rw + 2; x++) {
      let v;
      if (x === 0 || y === rh + 1) v = 1;
      else if (y === 0) v = x % 2 === 0 ? 1 : 0;
      else if (x === rw + 1) v = y % 2 === 1 ? 1 : 0;
      else v = grid[gy * rh + y - 1][gx * rw + x - 1];
      out[oy + y][ox + x] = v;
    }
  }
  return { rows: R, cols: C, modules: out };
}
