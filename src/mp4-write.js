// MP4 (ISO base media file format) boxes for a file whose samples are copied as they are (no re-encoding): the file
// type box, the movie box with one track box per carried track, and the media data box header. Written from public
// descriptions only; no other program's code was read for it:
//   - ISO/IEC 14496-12 (ISO base media file format), the box layouts; the 2015 edition is publicly available from the
//     ISO/IEC Publicly Available Standards list (https://standards.iso.org/ittf/PubliclyAvailableStandards/).
//     Apple's QuickTime File Format reference describes the same boxes (moov, trak, tkhd, mdhd, hdlr, stbl, stts, ctts,
//     stsc, stsz, stco, co64, stss, elst): https://developer.apple.com/documentation/quicktime-file-format
//   - ISO/IEC 14496-14 (MP4 file format) and 14496-1 (the ES descriptor in esds, its tags 3, 4, 5 and 6)
//   - ISO/IEC 14496-15: avcC (AVCDecoderConfigurationRecord), hvcC (HEVCDecoderConfigurationRecord) in 'avc1'/'hvc1'
//   - AV1 Codec ISO Media File Format Binding, https://aomediacodec.github.io/av1-isobmff/ ('av01', 'av1C')
//   - Encapsulation of Opus in ISO Base Media File Format, https://opus-codec.org/docs/opus_in_isobmff.html ('Opus', 'dOps')
//   - Encapsulation of FLAC in ISO Base Media File Format, https://github.com/xiph/flac/blob/master/doc/isoflac.txt ('fLaC', 'dfLa')
//   - ETSI TS 102 366 (AC-3 and E-AC-3), Annex F: 'ac-3' with 'dac3', 'ec-3' with 'dec3'
//     (https://www.etsi.org/deliver/etsi_ts/102300_102399/102366/)
//   - 3GPP TS 26.245 (timed text): 'tx3g' sample entry and text samples (https://www.3gpp.org/DynaReport/26245.htm)
//
//   moovBytes(tracks, opts)  the movie box. tracks: [{ id, handler ('vide' | 'soun' | 'sbtl'), timescale, entry (the
//                            sample entry box bytes), language (ISO 639-2/T, 3 letters), elng (BCP 47 text or null),
//                            name, enabled, altGroup, width, height, edits ([{ duration (movie ticks), mediaTime }]),
//                            duration (media ticks), table }] where table = { count, size (Uint32Array), delta
//                            (Float64Array: decode-time steps, ticks), cto (Float64Array or null: composition offsets),
//                            sync (Uint8Array or null: 1 for a sync sample; null when all are), chunks: { count, first
//                            (Uint32Array: index of the chunk's first sample), offset (Float64Array: byte offsets) } }
//   headBytes(...)           ftyp + moov + the mdat header, with chunk offsets set from the head's own length
// Every number that does not fit its box field is either written in the 64-bit form of that box (mvhd, tkhd, mdhd,
// elst version 1; co64 for chunk offsets; mdat largesize) or refused with Mp4Error.

export class Mp4Error extends Error {
  constructor(code, info = {}) { super(code); this.name = 'Mp4Error'; this.code = code; this.info = info; }
}

const U32 = 0x100000000;
const enc = new TextEncoder();

// ---------- a byte writer ----------
class W {
  constructor(n = 256) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); this.n = 0; }
  room(k) {
    if (this.n + k <= this.b.length) return;
    let m = this.b.length * 2; while (m < this.n + k) m *= 2;
    const b = new Uint8Array(m); b.set(this.b.subarray(0, this.n)); this.b = b; this.v = new DataView(b.buffer);
  }
  u8(x) { this.room(1); this.b[this.n++] = x & 255; return this; }
  u16(x) { this.room(2); this.v.setUint16(this.n, x); this.n += 2; return this; }
  i16(x) { this.room(2); this.v.setInt16(this.n, x); this.n += 2; return this; }
  u24(x) { this.u8(x >>> 16); this.u16(x & 0xFFFF); return this; }
  u32(x) {
    if (!(x >= 0 && x < U32 && Number.isInteger(x))) throw new Mp4Error('field', { value: x });
    this.room(4); this.v.setUint32(this.n, x); this.n += 4; return this;
  }
  i32(x) { this.room(4); this.v.setInt32(this.n, x); this.n += 4; return this; }
  u64(x) {
    if (!(x >= 0 && Number.isSafeInteger(x))) throw new Mp4Error('field', { value: x });
    this.u32(Math.floor(x / U32)); this.u32(x % U32); return this;
  }
  i64(x) { if (x < 0) { this.u32(Math.floor((x + 2 ** 64) / U32) >>> 0); this.u32(((x % U32) + U32) % U32); return this; } return this.u64(x); }
  bytes(a) { this.room(a.length); this.b.set(a, this.n); this.n += a.length; return this; }
  str4(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i)); return this; }
  zeros(k) { this.room(k); this.b.fill(0, this.n, this.n + k); this.n += k; return this; }
  out() { return this.b.slice(0, this.n); }
}
// a box: its 32-bit size, its type and the payload parts (byte arrays or other boxes). Kept as a tree and written out
// once by serialize (a large table is not copied again at every level it is nested in)
const len = (p) => (p instanceof Uint8Array ? p.length : p.n);
export function box(type, ...parts) {
  let n = 8; for (const p of parts) n += len(p);
  if (n >= U32) throw new Mp4Error('box-size', { type, size: n });
  return { type, parts, n };
}
function full(type, version, flags, ...parts) { const h = new W(4); h.u8(version).u24(flags); return box(type, h.out(), ...parts); }
export function serialize(...nodes) {
  let n = 0; for (const x of nodes) n += len(x);
  const out = new Uint8Array(n), v = new DataView(out.buffer); let k = 0;
  const put = (x) => {
    if (x instanceof Uint8Array) { out.set(x, k); k += x.length; return; }
    v.setUint32(k, x.n); for (let i = 0; i < 4; i++) out[k + 4 + i] = x.type.charCodeAt(i); k += 8;
    for (const p of x.parts) put(p);
  };
  for (const x of nodes) put(x);
  return out;
}
const fits32 = (x) => x < U32;

// ---------- the file type box ----------
// major brand 'isom' with 'iso2' (the edit list's 64-bit form, co64), 'mp41' and the codec brands players look for
export function ftypBytes(brands = []) {
  const w = new W(); w.str4('isom').u32(0x200);
  for (const b of ['isom', 'iso2', ...brands, 'mp41']) w.str4(b);
  return box('ftyp', w.out());
}

// ---------- sample entries ----------
function visual(type, width, height, children) {
  const w = new W(78);
  w.zeros(6).u16(1);                 // reserved, data_reference_index
  w.u16(0).u16(0).zeros(12);         // pre_defined, reserved, pre_defined[3]
  w.u16(width).u16(height);
  w.u32(0x00480000).u32(0x00480000); // 72 dpi
  w.u32(0).u16(1);                   // reserved, frame_count
  w.zeros(32);                       // compressorname
  w.u16(0x0018).i16(-1);             // depth, pre_defined
  return box(type, w.out(), ...children);
}
function audio(type, channels, rate, children, sampleSize = 16) {
  const w = new W(28);
  w.zeros(6).u16(1).zeros(8);         // reserved, data_reference_index, reserved[2]
  w.u16(channels).u16(sampleSize).u16(0).u16(0);
  w.u32(rate > 0 && rate < 65536 ? Math.round(rate) * 65536 : 0); // samplerate 16.16 (0 when it does not fit)
  return box(type, w.out(), ...children);
}
// pixel aspect ratio when the display size is not the stored size
function pasp(width, height, dw, dh) {
  if (!dw || !dh || dw * height === dh * width) return [];
  let h = dw * height, v = dh * width; const g = gcd(h, v); h /= g; v /= g;
  if (!fits32(h) || !fits32(v)) return [];
  return [box('pasp', new W(8).u32(h).u32(v).out())];
}
export function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; }

export const entries = {
  avc1: (t, cfg) => visual('avc1', t.width, t.height, [box('avcC', cfg), ...pasp(t.width, t.height, t.dw, t.dh)]),
  hvc1: (t, cfg) => visual('hvc1', t.width, t.height, [box('hvcC', cfg), ...pasp(t.width, t.height, t.dw, t.dh)]),
  av01: (t, cfg) => visual('av01', t.width, t.height, [box('av1C', cfg), ...pasp(t.width, t.height, t.dw, t.dh)]),
  // AAC (objectTypeIndication 0x40) and MPEG audio layer 3 (0x6B MPEG-1, 0x69 MPEG-2) in 'mp4a' with esds
  mp4a: (t, oti, dsi) => audio('mp4a', t.channels, t.rate, [esds(oti, dsi)]),
  ac3: (t, dac3) => audio('ac-3', t.channels, t.rate, [box('dac3', dac3)]),
  ec3: (t, dec3) => audio('ec-3', t.channels, t.rate, [box('dec3', dec3)]),
  opus: (t, dops) => audio('Opus', t.channels, 48000, [box('dOps', dops)]),
  flac: (t, dfla, bits) => audio('fLaC', t.channels, t.rate, [full('dfLa', 0, 0, dfla)], bits || 16),
  tx3g: () => {
    const w = new W(38);
    w.zeros(6).u16(1);
    w.u32(0);                          // displayFlags
    w.u8(1).u8(0xFF);                  // horizontal-justification centre, vertical-justification bottom
    w.u32(0);                          // background-color-rgba
    w.u16(0).u16(0).u16(0).u16(0);     // default text box (top, left, bottom, right)
    w.u16(0).u16(0).u16(1).u8(0).u8(0x12).u32(0xFFFFFFFF); // style: startChar, endChar, font-ID, face, size, colour
    const ftab = box('ftab', new W(12).u16(1).u16(1).u8(10).bytes(enc.encode('Sans-Serif')).out());
    return box('tx3g', w.out(), ftab);
  },
};

// ES descriptor (ISO/IEC 14496-1): sizes written in the shortest expandable form
function desc(tag, ...parts) {
  let n = 0; for (const p of parts) n += p.length;
  const len = []; let v = n; do { len.unshift(v & 0x7F); v >>>= 7; } while (v > 0);
  for (let i = 0; i < len.length - 1; i++) len[i] |= 0x80;
  const w = new W(); w.u8(tag).bytes(Uint8Array.from(len)); for (const p of parts) w.bytes(p); return w.out();
}
function esds(oti, dsi) {
  const dcd = new W(13).u8(oti).u8((5 << 2) | 1).u24(0).u32(0).u32(0).out(); // streamType audio, bufferSizeDB, max/avg bitrate unknown
  const dc = desc(4, dcd, ...(dsi && dsi.length ? [desc(5, dsi)] : []));
  const es = desc(3, new W(3).u16(0).u8(0).out(), dc, desc(6, Uint8Array.from([2])));
  return full('esds', 0, 0, es);
}

// ---------- the movie box ----------
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
function packLang(code) {
  const c = /^[a-z]{3}$/.test(code || '') ? code : 'und';
  return ((c.charCodeAt(0) - 0x60) << 10) | ((c.charCodeAt(1) - 0x60) << 5) | (c.charCodeAt(2) - 0x60);
}
function mvhd(timescale, duration, nextId) {
  const v1 = !fits32(duration), w = new W(108);
  if (v1) w.u64(0).u64(0).u32(timescale).u64(duration); else w.u32(0).u32(0).u32(timescale).u32(duration);
  w.u32(0x00010000).u16(0x0100).zeros(10); // rate 1.0, volume 1.0, reserved
  for (const m of MATRIX) w.u32(m);
  w.zeros(24).u32(nextId);
  return full('mvhd', v1 ? 1 : 0, 0, w.out());
}
function tkhd(t, movieDuration) {
  const v1 = !fits32(movieDuration), w = new W(92);
  if (v1) w.u64(0).u64(0).u32(t.id).u32(0).u64(movieDuration); else w.u32(0).u32(0).u32(t.id).u32(0).u32(movieDuration);
  w.zeros(8).u16(0).u16(t.altGroup || 0).u16(t.handler === 'soun' ? 0x0100 : 0).u16(0);
  for (const m of MATRIX) w.u32(m);
  const vw = t.handler === 'vide' ? (t.dw || t.width) : 0, vh = t.handler === 'vide' ? (t.dh || t.height) : 0;
  w.u32(Math.min(vw, 65535) * 65536).u32(Math.min(vh, 65535) * 65536);
  // flags: enabled (1), in movie (2), in preview (4)
  return full('tkhd', v1 ? 1 : 0, (t.enabled ? 1 : 0) | 2 | 4, w.out());
}
function elst(edits) {
  const v1 = edits.some((e) => !fits32(e.duration) || e.mediaTime >= 2 ** 31), w = new W();
  w.u32(edits.length);
  for (const e of edits) {
    if (v1) w.u64(e.duration).i64(e.mediaTime); else w.u32(e.duration).i32(e.mediaTime);
    w.u16(1).u16(0); // media_rate 1.0
  }
  return box('edts', full('elst', v1 ? 1 : 0, 0, w.out()));
}
function mdhd(t) {
  const v1 = !fits32(t.duration), w = new W(32);
  if (v1) w.u64(0).u64(0).u32(t.timescale).u64(t.duration); else w.u32(0).u32(0).u32(t.timescale).u32(t.duration);
  w.u16(packLang(t.language)).u16(0);
  return full('mdhd', v1 ? 1 : 0, 0, w.out());
}
function hdlr(type, name) {
  const w = new W(); w.u32(0).str4(type).zeros(12).bytes(enc.encode(name || '')).u8(0);
  return full('hdlr', 0, 0, w.out());
}
function runs(arr, n) { // run-length pairs (count, value) of the first n values
  const out = []; let i = 0;
  while (i < n) { let j = i + 1; while (j < n && arr[j] === arr[i]) j++; out.push([j - i, arr[i]]); i = j; }
  return out;
}
function stbl(t, co64, base) {
  const tb = t.table, n = tb.count, parts = [];
  parts.push(full('stsd', 0, 0, new W(4).u32(1).out(), t.entry));
  const st = runs(tb.delta, n); let w = new W(4 + st.length * 8); w.u32(st.length);
  for (const [c, v] of st) w.u32(c).u32(v);
  parts.push(full('stts', 0, 0, w.out()));
  if (tb.cto) {
    const ct = runs(tb.cto, n); w = new W(4 + ct.length * 8); w.u32(ct.length);
    for (const [c, v] of ct) w.u32(c).u32(v);
    parts.push(full('ctts', 0, 0, w.out()));
  }
  if (tb.sync) {
    let k = 0; for (let i = 0; i < n; i++) if (tb.sync[i]) k++;
    w = new W(4 + 4 * k); w.u32(k); for (let i = 0; i < n; i++) if (tb.sync[i]) w.u32(i + 1);
    parts.push(full('stss', 0, 0, w.out()));
  }
  // stsc: (first chunk, samples per chunk, description 1), a new entry where the count changes
  const ch = tb.chunks, per = new Float64Array(ch.count);
  for (let c = 0; c < ch.count; c++) per[c] = (c + 1 < ch.count ? ch.first[c + 1] : n) - ch.first[c];
  w = new W(); let entriesN = 0; const sc = new W();
  for (let c = 0; c < ch.count; c++) if (c === 0 || per[c] !== per[c - 1]) { sc.u32(c + 1).u32(per[c]).u32(1); entriesN++; }
  w.u32(entriesN).bytes(sc.out());
  parts.push(full('stsc', 0, 0, w.out()));
  // stsz: one size per sample (sample_size 0)
  w = new W(8 + 4 * n); w.u32(0).u32(n); for (let i = 0; i < n; i++) w.u32(tb.size[i]);
  parts.push(full('stsz', 0, 0, w.out()));
  w = new W(4 + ch.count * (co64 ? 8 : 4)); w.u32(ch.count);
  for (let c = 0; c < ch.count; c++) { if (co64) w.u64(ch.offset[c] + base); else w.u32(ch.offset[c] + base); }
  parts.push(full(co64 ? 'co64' : 'stco', 0, 0, w.out()));
  return box('stbl', ...parts);
}
function trak(t, movieTimescale, co64, base) {
  // the track's length on the movie's time line: the sum of its edits, else its media duration
  const movieDur = t.edits && t.edits.length ? t.edits.reduce((a, e) => a + e.duration, 0) : Math.round(t.duration * movieTimescale / t.timescale);
  const mhd = t.handler === 'vide' ? full('vmhd', 0, 1, new Uint8Array(8)) : t.handler === 'soun' ? full('smhd', 0, 0, new Uint8Array(4)) : full('nmhd', 0, 0);
  const dinf = box('dinf', full('dref', 0, 0, new W(4).u32(1).out(), full('url ', 0, 1)));
  const minf = box('minf', mhd, dinf, stbl(t, co64, base));
  const mdia = box('mdia', mdhd(t), hdlr(t.handler, t.name), ...(t.elng ? [full('elng', 0, 0, enc.encode(t.elng), Uint8Array.of(0))] : []), minf);
  const kids = [tkhd(t, movieDur)];
  if (t.edits && t.edits.length) kids.push(elst(t.edits));
  kids.push(mdia);
  return { bytes: box('trak', ...kids), movieDur };
}
// base: added to every chunk offset as it is written (the offsets in the tables are relative to the media data)
export function moovBytes(tracks, { movieTimescale, co64 = false, base = 0 }) {
  const traks = tracks.map((t) => trak(t, movieTimescale, co64, base));
  const dur = traks.reduce((m, x) => Math.max(m, x.movieDur), 0);
  return box('moov', mvhd(movieTimescale, dur, tracks.length + 1), ...traks.map((x) => x.bytes));
}
// The mdat header for a payload of n bytes: 8 bytes, or 16 with the 64-bit size
export function mdatHeader(n) {
  if (n + 8 < U32) return new W(8).u32(n + 8).str4('mdat').out(); // (a plain byte array, not a box node)
  return new W(16).u32(1).str4('mdat').u64(n + 16).out();
}
// ftyp + moov + mdat header. Chunk offsets in the tables are relative to the start of the mdat payload; they are moved
// by the head's own length here (the moov is built again when the offsets need co64, which makes it longer).
export function headBytes(tracks, { movieTimescale, payload, brands }) {
  const ft = ftypBytes(brands), mh = mdatHeader(payload);
  let maxRel = 0; for (const t of tracks) for (let c = 0; c < t.table.chunks.count; c++) if (t.table.chunks.offset[c] > maxRel) maxRel = t.table.chunks.offset[c];
  // (offsets that do not fit 32 bits even before the head is added: co64 from the start)
  let co64 = maxRel >= U32, moov = moovBytes(tracks, { movieTimescale, co64 });
  if (!co64 && len(ft) + moov.n + mh.length + maxRel >= U32) { co64 = true; moov = moovBytes(tracks, { movieTimescale, co64 }); }
  const base = len(ft) + moov.n + mh.length;
  moov = null;
  const final = moovBytes(tracks, { movieTimescale, co64, base });
  if (len(ft) + final.n + mh.length !== base) throw new Mp4Error('moov-size');
  return { head: serialize(ft, final, mh), co64, base };
}
