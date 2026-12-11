// MP3 Volume Without Re-encoding: made-up MP3 frames for the tests, written here from the frame layout (not with the
// engine's code), and a second reader of their gain values.
//   frames({ version, mono, crc, gains, n, info, rate }) -> bytes of n Layer III frames whose side information is zero
//     except each part's global_gain, taken in turn from `gains` (one value per granule×channel part, in file order);
//     with info, a first frame with an "Info" header. The main data is zero: the frames decode as silence.
//   readGains(bytes) -> { frames, gains, crcOk, crcBad }: a reader that goes through the side information field by
//     field with a bit reader (as research/mp3-volume-without-re-encoding/check.py does), not by the engine's offsets
//   id3v2(n), id3v1(), ape(), wav(n), m4a(), freeFormat(n): other things around or instead of frames
const BR = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 2.5: [11025, 12000, 8000] };
const VBITS = { 1: 3, 2: 2, 2.5: 0 };

export function crc16(bytes) {
  let c = 0xffff;
  for (const x of bytes) { c ^= x << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff; }
  return c;
}
class BitWriter {
  constructor(b, at) { this.b = b; this.p = at * 8; }
  put(n, v) { for (let k = n - 1; k >= 0; k--) { if ((v >> k) & 1) this.b[this.p >> 3] |= 0x80 >> (this.p & 7); this.p++; } }
}
class BitReader {
  constructor(b, at) { this.b = b; this.p = at * 8; }
  take(n) { let v = 0; for (let k = 0; k < n; k++) { v = (v << 1) | ((this.b[this.p >> 3] >> (7 - (this.p & 7))) & 1); this.p++; } return v; }
}
const sideLength = (v1, mono) => (v1 ? (mono ? 17 : 32) : (mono ? 9 : 17));

// one frame: header, CRC (when asked), side information with the gains, zeros
// info: true or 'Info' (the tag right after the side information, after the CRC when crc), 'VBRI' (32 bytes after the
// header, as Fraunhofer writes it)
function frame({ version = 1, mono = false, crc = false, bri = 9, sri = 0, gains = [], info = false }) {
  const v1 = version === 1, br = BR[v1 ? 1 : 2][bri] * 1000, rate = RATES[version][sri];
  const len = Math.floor((v1 ? 144 : 72) * br / rate);
  const b = new Uint8Array(len);
  b[0] = 0xff; b[1] = 0xe0 | (VBITS[version] << 3) | (1 << 1) | (crc ? 0 : 1);
  b[2] = (bri << 4) | (sri << 2); b[3] = mono ? 0xc0 : 0x40; // joint stereo or mono
  const so = crc ? 6 : 4, side = sideLength(v1, mono);
  if (info === 'VBRI') { b.set([...'VBRI'].map((c) => c.charCodeAt(0)), 36); return b; }
  if (info) { b.set([...'Info'].map((c) => c.charCodeAt(0)), so + side); return b; }
  const w = new BitWriter(b, so), nch = mono ? 1 : 2;
  w.put(v1 ? 9 : 8, 0); w.put(v1 ? (mono ? 5 : 3) : (mono ? 1 : 2), 0); if (v1) w.put(4 * nch, 0);
  let g = 0;
  for (let gr = 0; gr < (v1 ? 2 : 1); gr++) for (let ch = 0; ch < nch; ch++) {
    w.put(12, 0); w.put(9, 0); w.put(8, gains[g++] ?? 0); w.put(v1 ? 4 : 9, 0); w.put(1, 0); w.put(5, 0); w.put(5, 0); w.put(5, 0); w.put(4, 0); w.put(3, 0); if (v1) w.put(1, 0); w.put(1, 0); w.put(1, 0);
  }
  if (crc) { const c = crc16([b[2], b[3], ...b.subarray(so, so + side)]); b[4] = c >> 8; b[5] = c & 0xff; }
  return b;
}
export const partsOf = (version, mono) => (version === 1 ? 2 : 1) * (mono ? 1 : 2);
// infoCrc: the Info frame with a CRC too (LAME with --crc writes it so); info 'VBRI': a VBRI frame instead
export function frames({ version = 1, mono = false, crc = false, gains = [150], n = 10, info = false, infoCrc = false, bri, sri } = {}) {
  const per = partsOf(version, mono), out = [];
  if (info) out.push(frame({ version, mono, crc: infoCrc, bri, sri, info }));
  for (let i = 0; i < n; i++) out.push(frame({ version, mono, crc, bri, sri, gains: Array.from({ length: per }, (_, k) => gains[(i * per + k) % gains.length]) }));
  return cat(...out);
}
export const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };
const ascii = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

// the second reader: every Layer III frame found by chaining from the first header after the tags (and by searching
// for a header that the next one agrees with after bytes that are not one)
export function readGains(b) {
  let start = 0;
  while (start + 10 <= b.length && b[start] === 0x49 && b[start + 1] === 0x44 && b[start + 2] === 0x33) start += 10 + ((b[start + 6] & 0x7f) << 21 | (b[start + 7] & 0x7f) << 14 | (b[start + 8] & 0x7f) << 7 | (b[start + 9] & 0x7f)) + (b[start + 3] === 4 && b[start + 5] & 0x10 ? 10 : 0);
  let end = b.length;
  for (let again = true; again && end > start;) {
    again = false;
    if (end - start >= 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) { end -= 128; again = true; continue; }
    if (end - start >= 32 && String.fromCharCode(...b.subarray(end - 32, end - 24)) === 'APETAGEX') {
      const dv = new DataView(b.buffer, b.byteOffset + end - 32, 32), size = dv.getUint32(12, true), flags = dv.getUint32(20, true);
      end -= size + (flags & 0x80000000 ? 32 : 0); again = true;
    }
  }
  const head = (i) => {
    if (i + 4 > end || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const vb = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, bri = b[i + 2] >> 4, sri = (b[i + 2] >> 2) & 3;
    if (vb === 1 || layer !== 1 || bri === 0 || bri === 15 || sri === 3) return null;
    const version = vb === 3 ? 1 : vb === 2 ? 2 : 2.5, v1 = version === 1;
    const len = Math.floor((v1 ? 144 : 72) * BR[v1 ? 1 : 2][bri] * 1000 / RATES[version][sri]) + ((b[i + 2] >> 1) & 1);
    return { v1, mono: (b[i + 3] >> 6) === 3, crc: !(b[i + 1] & 1), len, key: `${vb}/${sri}` };
  };
  const out = { frames: 0, info: 0, gains: [], crcOk: 0, crcBad: 0 };
  let i = start, chained = false;
  while (i + 4 <= end) {
    const h = head(i);
    let ok = !!h && i + h.len <= end;
    if (ok && !chained) { let j = i + h.len; for (let n = 0; n < 2 && ok; n++) { if (j === end) break; const g = head(j); if (!g || g.key !== h.key) ok = false; else j += g.len; } }
    if (!ok) { i++; chained = false; continue; }
    const side = sideLength(h.v1, h.mono), so = i + (h.crc ? 6 : 4);
    const tag = (o) => String.fromCharCode(...b.subarray(i + o, i + o + 4));
    if (['Xing', 'Info'].includes(tag(4 + side)) || ['Xing', 'Info'].includes(tag(6 + side)) || tag(36) === 'VBRI') out.info++;
    else {
      const r = new BitReader(b, so), nch = h.mono ? 1 : 2;
      r.take(h.v1 ? 9 : 8); r.take(h.v1 ? (h.mono ? 5 : 3) : (h.mono ? 1 : 2)); if (h.v1) r.take(4 * nch);
      for (let gr = 0; gr < (h.v1 ? 2 : 1); gr++) for (let ch = 0; ch < nch; ch++) {
        r.take(12); r.take(9); out.gains.push(r.take(8)); r.take(h.v1 ? 4 : 9);
        if (r.take(1)) { r.take(2); r.take(1); r.take(5); r.take(5); r.take(3); r.take(3); r.take(3); } else { r.take(5); r.take(5); r.take(5); r.take(4); r.take(3); }
        if (h.v1) r.take(1);
        r.take(1); r.take(1);
      }
      if (r.p !== (so + side) * 8) throw new Error('side information length');
      if (h.crc) { if (crc16([b[i + 2], b[i + 3], ...b.subarray(so, so + side)]) === ((b[i + 4] << 8) | b[i + 5])) out.crcOk++; else out.crcBad++; }
      out.frames++;
    }
    i += h.len; chained = true;
  }
  return out;
}

// ---------- around the frames ----------
// id3v2(n, { footer, body }): a tag of n bytes after its header (v2.3; with footer, v2.4 with the footer flag and the 10-byte
// footer "3DI" after the body); body: bytes put at the start of the tag's body (n grows to hold them)
export function id3v2(n = 100, { footer = false, body = null } = {}) {
  if (body) n = Math.max(n, body.length + 4);
  const b = new Uint8Array(10 + n + (footer ? 10 : 0)); b.set(ascii('ID3')); b[3] = footer ? 4 : 3; if (footer) b[5] = 0x10;
  for (const at of footer ? [0, 10 + n] : [0]) { b[at + 6] = (n >> 21) & 0x7f; b[at + 7] = (n >> 14) & 0x7f; b[at + 8] = (n >> 7) & 0x7f; b[at + 9] = n & 0x7f; }
  if (footer) { b.set(ascii('3DI'), 10 + n); b[10 + n + 3] = 4; b[10 + n + 5] = 0x10; }
  if (body) b.set(body, 10); else b.set(ascii('TIT2'), 10);
  return b;
}
// Lyrics3 v2: LYRICSBEGIN, fields (3-letter id, 5-digit size, text), the size of all that in 6 digits, LYRICS200
export function lyrics3(text = 'Sample lyrics') {
  const field = 'LYR' + String(text.length).padStart(5, '0') + text, all = 'LYRICSBEGIN' + field;
  return ascii(all + String(all.length).padStart(6, '0') + 'LYRICS200');
}
export function id3v1() { const b = new Uint8Array(128); b.set(ascii('TAG')); b.set(ascii('Title'), 3); return b; }
export function ape(items = [['Title', 'Sample']]) {
  const body = cat(...items.map(([k, v]) => { const kv = cat(ascii(k), new Uint8Array(1), ascii(v)); const h = new Uint8Array(8); new DataView(h.buffer).setUint32(0, v.length, true); return cat(h, kv); }));
  const part = (flags) => { const p = new Uint8Array(32); p.set(ascii('APETAGEX')); const dv = new DataView(p.buffer); dv.setUint32(8, 2000, true); dv.setUint32(12, body.length + 32, true); dv.setUint32(16, items.length, true); dv.setUint32(20, flags, true); return p; };
  return cat(part(0xa0000000), body, part(0x80000000));
}
export function wav(n = 4000) { const b = new Uint8Array(44 + n); b.set(ascii('RIFF')); new DataView(b.buffer).setUint32(4, 36 + n, true); b.set(ascii('WAVEfmt '), 8); b.set(ascii('data'), 36); return b; }
export function m4a() { const b = new Uint8Array(4000); b.set([0, 0, 0, 24]); b.set(ascii('ftypM4A '), 4); return b; }
// free format: a Layer III header with bitrate index 0, repeated at a fixed distance
export function freeFormat(n = 20, len = 300) { const f = new Uint8Array(len); f.set([0xff, 0xfb, 0x00, 0x40]); return cat(...Array.from({ length: n }, () => f)); }
