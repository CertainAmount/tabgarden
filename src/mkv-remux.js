// Matroska (MKV, WebM) to MP4 without re-encoding: the frames of each track are copied as they are into an MP4 file.
// Written from public descriptions only; no other program's code was read for it:
//   - RFC 8794 (EBML), https://www.rfc-editor.org/rfc/rfc8794.txt: variable-length IDs and sizes, unknown sizes
//   - RFC 9559 (Matroska), https://www.rfc-editor.org/rfc/rfc9559.txt: element IDs; 10 (Block structure, lacing:
//     Xiph, fixed-size and EBML), 11 (timestamps: Cluster Timestamp + the Block's signed 16-bit value, times
//     TimestampScale in nanoseconds), 5.1.4.1.31 ContentEncodings (encryption, compression), CodecDelay
//   - Matroska codec mappings, https://www.matroska.org/technical/codec_specs.html: CodecPrivate of V_MPEG4/ISO/AVC is
//     the avcC record, of V_MPEGH/ISO/HEVC the hvcC record, of V_AV1 the av1C record, of A_AAC the AudioSpecificConfig,
//     of A_OPUS the OpusHead, of A_FLAC "fLaC" and the metadata blocks; S_TEXT/UTF8 blocks hold the subtitle text only
//   - the MP4 side: src/mp4-write.js
//
//   openMkv(file, { signal })    the file's tracks, chapters and attachments and where its clusters start (a Blob or
//                                File, read in slices); MkvError with a code for a file this does not take
//   carryTable(model)            one row per track: { number, kind, codec, language, name, isDefault, forced, carry,
//                                why (code), mp4 (sample entry type) }: what the MP4 will hold, said before any frame is
//                                copied
//   scanMkv(file, model, opts)   walks every cluster in slices and keeps, per carried track, each frame's byte offset,
//                                size, time and key flag (typed arrays; frames are not kept); opts: { signal,
//                                onProgress(bytesDone, total), limits }
//   planMp4(file, model, scan, { layout, signal, onProgress })  the MP4: layout 'inplace' puts the original's cluster bytes in the media data as they
//                                are (frames pointed at where they lie; nothing is read again), 'compact' writes only the
//                                carried frames one after another (read again in slices; putting the frames in file
//                                order calls onProgress(framesDone, frames) and checks Stop every 65,536 frames). Returns
//                                { head, generated, size, ... }
//   mp4Blob(file, plan)          the 'inplace' MP4 as a Blob of the head, the converted subtitle samples and one slice of
//                                the original
//   compactChunks(file, plan)    the 'compact' MP4 as an async series of byte arrays (for a stream writer)
//   readToPlan(file, opts)       openMkv, scanMkv and planMp4 in one call
//   explain(error)               the sentence for a refusal, with its numbers

import { entries, headBytes, gcd, Mp4Error } from './mp4-write.js';

export const LIMITS = {
  head: 4096,              // bytes of the EBML header
  topElements: 100000,     // top-level elements walked before the first Cluster (SeekHead, Info, Tracks, Void, ...)
  meta: 16777216,          // bytes of one Info, Tracks, Chapters or SeekHead element, read whole
  tracks: 1000,            // tracks in the track header
  codecPrivate: 1048576,   // bytes of one track's codec configuration
  samples: 3000000,        // frames kept for the MP4 (measured in Node: about 55 bytes each kept, about 100 at the peak
                           // of writing the MP4 header; research/mkv-to-mp4/memory.csv)
  lacedBlock: 16777216,    // bytes of a laced block (read whole to find its frame sizes)
  subtitleBytes: 16777216, // bytes of converted text subtitles (held in memory)
  frame: 0xFFFFFFFF,       // bytes of one frame (an MP4 sample size is a 32-bit number)
  compact: 1073741824,     // bytes of a 'compact' MP4: its frames are copied into the tab's memory (an operating value
                           // under Chromium's 2 GB in-memory Blob limit of 64-bit desktops; the 'inplace' MP4 has none,
                           // its frames stay in the original file)
};

export class MkvError extends Error {
  constructor(code, info = {}) { super(code); this.name = 'MkvError'; this.code = code; this.info = info; }
}
export class MkvStop extends Error { constructor() { super('stopped'); this.name = 'MkvStop'; } }

const ID = {
  EBML: 0x1A45DFA3, DocType: 0x4282, EBMLMaxIDLength: 0x42F2, EBMLMaxSizeLength: 0x42F3,
  Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimestampScale: 0x2AD7B1, Duration: 0x4489, Title: 0x7BA9,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83, FlagEnabled: 0xB9,
  FlagDefault: 0x88, FlagForced: 0x55AA, DefaultDuration: 0x23E383, Name: 0x536E, Language: 0x22B59C,
  LanguageBCP47: 0x22B59D, CodecID: 0x86, CodecPrivate: 0x63A2, CodecDelay: 0x56AA,
  Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA, DisplayWidth: 0x54B0, DisplayHeight: 0x54BA, DisplayUnit: 0x54B2,
  Audio: 0xE1, SamplingFrequency: 0xB5, OutputSamplingFrequency: 0x78B5, Channels: 0x9F, BitDepth: 0x6264,
  ContentEncodings: 0x6D80, ContentEncoding: 0x6240, ContentEncodingType: 0x5033, ContentCompression: 0x5034,
  ContentEncryption: 0x5035, BlockAdditionMapping: 0x41E4,
  Cluster: 0x1F43B675, Timestamp: 0xE7, SimpleBlock: 0xA3, BlockGroup: 0xA0, Block: 0xA1, BlockDuration: 0x9B,
  ReferenceBlock: 0xFB, EncryptedBlock: 0xAF,
  Cues: 0x1C53BB6B, Attachments: 0x1941A469, AttachedFile: 0x61A7, Chapters: 0x1043A770, EditionEntry: 0x45B9,
  ChapterAtom: 0xB6, Tags: 0x1254C367, Void: 0xEC, CRC32: 0xBF,
};
const TOP = new Set([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Attachments, ID.Chapters, ID.Tags, ID.Void, ID.CRC32]);
// the top-level elements that end a Cluster of unknown size (Void and CRC-32 may be inside a Cluster)
const ENDS_CLUSTER = new Set([...TOP].filter((x) => x !== ID.Void && x !== ID.CRC32));
const UNKNOWN = -1;

// ---------- EBML numbers ----------
function vlen(b0) { for (let i = 0; i < 8; i++) if (b0 & (0x80 >> i)) return i + 1; return 0; }
function readId(b, o) {
  if (o >= b.length) return null;
  const n = vlen(b[o]); if (n === 0 || n > 4 || o + n > b.length) return null;
  let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i];
  return { id: v, len: n };
}
function readSize(b, o) {
  if (o >= b.length) return null;
  const n = vlen(b[o]); if (n === 0 || o + n > b.length) return null;
  let v = b[o] & (0xFF >> n), ones = v === (0xFF >> n);
  for (let i = 1; i < n; i++) { v = v * 256 + b[o + i]; if (b[o + i] !== 0xFF) ones = false; }
  if (ones) return { size: UNKNOWN, len: n };
  if (v > Number.MAX_SAFE_INTEGER) return null;
  return { size: v, len: n };
}
const uintOf = (b) => { let v = 0; for (const x of b) v = v * 256 + x; return v; };
function floatOf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  return b.length === 4 ? v.getFloat32(0) : b.length === 8 ? v.getFloat64(0) : 0;
}
const td = new TextDecoder('utf-8', { fatal: false });
const textOf = (b) => { let n = b.length; while (n > 0 && b[n - 1] === 0) n--; return td.decode(b.subarray(0, n)); };
function kids(b, s, e) {
  const out = [];
  for (let p = s; p < e;) {
    const i = readId(b, p), z = i && readSize(b, p + i.len);
    if (!i || !z || z.size === UNKNOWN) throw new MkvError('structure', { at: p });
    const ds = p + i.len + z.len, de = ds + z.size;
    if (de > e) throw new MkvError('structure', { at: p });
    out.push({ id: i.id, ds, de, v: b.subarray(ds, de) });
    p = de;
  }
  return out;
}

// ---------- reading in slices ----------
// bytes(pos, n): n bytes at pos (fewer at the end of the file) from a window of the file; a window is read again only
// when the bytes asked for are not in it. After a jump past the window (a frame bigger than what was left of it) the
// next window is small, so large frames are passed over without being read; reading on from the window's end, it is
// large again
function source(file, signal, win = 1 << 20, small = 65536) {
  let ws = 0, wb = new Uint8Array(0);
  const st = { bytesRead: 0, reads: 0 };
  st.bytes = async (pos, n) => {
    if (pos >= ws && pos + n <= ws + wb.length) return wb.subarray(pos - ws, pos - ws + n);
    if (signal && signal.aborted) throw new MkvStop();
    const jumped = st.reads > 0 && pos > ws + wb.length;
    const end = Math.min(file.size, pos + Math.max(n, jumped ? small : win));
    try { wb = new Uint8Array(await file.slice(pos, end).arrayBuffer()); } catch (e) {
      if (signal && signal.aborted) throw new MkvStop();
      throw new MkvError('unreadable', { detail: String(e && e.message).slice(0, 200) });
    }
    ws = pos; st.bytesRead += wb.length; st.reads++;
    return wb.subarray(0, Math.min(n, wb.length));
  };
  st.header = async (pos, limit) => {
    if (pos >= limit) return null;
    const b = await st.bytes(pos, Math.min(12, limit - pos));
    const i = readId(b, 0), z = i && readSize(b, i.len);
    if (!i || !z) return null;
    const ds = pos + i.len + z.len;
    return { id: i.id, start: pos, ds, size: z.size, de: z.size === UNKNOWN ? UNKNOWN : ds + z.size };
  };
  return st;
}

// ---------- the file's head ----------
export async function openMkv(file, { signal = null, limits = LIMITS } = {}) {
  const L = { ...LIMITS, ...limits }, size = file.size, src = source(file, signal);
  if (!size) throw new MkvError('empty');
  const h = await src.header(0, size);
  if (!h || h.id !== ID.EBML || h.size === UNKNOWN) throw new MkvError('not-mkv');
  if (h.size > L.head) throw new MkvError('head', { limit: L.head });
  if (h.de > size) throw new MkvError('not-mkv');
  let docType = '';
  try {
    for (const c of kids(await src.bytes(h.ds, h.size), 0, h.size)) {
      if (c.id === ID.DocType) docType = textOf(c.v);
      if (c.id === ID.EBMLMaxIDLength && uintOf(c.v) > 4) throw new MkvError('structure', { at: c.ds });
      if (c.id === ID.EBMLMaxSizeLength && uintOf(c.v) > 8) throw new MkvError('structure', { at: c.ds });
    }
  } catch (e) { if (e instanceof MkvError && e.code === 'structure') throw new MkvError('not-mkv'); throw e; }
  if (docType !== 'matroska' && docType !== 'webm') throw new MkvError('doctype', { docType: docType.slice(0, 40) });
  const seg = await src.header(h.de, size);
  if (!seg || seg.id !== ID.Segment) throw new MkvError('no-segment');
  const segEnd = seg.size === UNKNOWN ? size : seg.de;
  if (segEnd > size) throw new MkvError('cut', { said: segEnd, is: size });

  const found = new Map(), seeks = [];
  let firstCluster = null, walked = 0, p = seg.ds;
  const take = (e) => { if (!found.has(e.id)) found.set(e.id, e); };
  const readMeta = async (e) => {
    if (e.size === UNKNOWN) throw new MkvError('structure', { at: e.start });
    if (e.de - e.ds > L.meta) throw new MkvError('meta', { limit: L.meta, what: e.id });
    if (e.de > segEnd) throw new MkvError('cut', { said: e.de, is: segEnd });
    return (await src.bytes(e.ds, e.de - e.ds)).slice();
  };
  while (p < segEnd) {
    const e = await src.header(p, segEnd);
    if (!e || !TOP.has(e.id)) throw new MkvError('structure', { at: p });
    if (++walked > L.topElements) throw new MkvError('top', { limit: L.topElements });
    if (e.id === ID.Cluster) { firstCluster = p; break; }
    if (e.size === UNKNOWN) throw new MkvError('structure', { at: p });
    if (e.de > segEnd) throw new MkvError('cut', { said: e.de, is: segEnd });
    take(e);
    if (e.id === ID.SeekHead) {
      for (const s of kids(await readMeta(e), 0, e.de - e.ds)) if (s.id === ID.Seek) {
        let id = null, pos = null;
        for (const c of kids(s.v, 0, s.v.length)) { if (c.id === ID.SeekID) id = uintOf(c.v); if (c.id === ID.SeekPosition) pos = uintOf(c.v); }
        if (id !== null && pos !== null) seeks.push({ id, at: seg.ds + pos });
      }
    }
    p = e.de;
  }
  // elements after the clusters, named by the SeekHead (each kind once)
  for (const s of seeks) if (!found.has(s.id) && [ID.Info, ID.Tracks, ID.Chapters, ID.Attachments].includes(s.id) && s.at < segEnd) {
    const e = await src.header(s.at, segEnd);
    if (e && e.id === s.id) take(e);
  }
  if (!found.has(ID.Tracks)) throw new MkvError('no-tracks');
  if (firstCluster === null) throw new MkvError('no-clusters');
  // the segment information
  let scale = 1000000, duration = null, title = null;
  if (found.has(ID.Info)) {
    const b = await readMeta(found.get(ID.Info));
    for (const c of kids(b, 0, b.length)) {
      if (c.id === ID.TimestampScale) scale = uintOf(c.v);
      if (c.id === ID.Duration) duration = floatOf(c.v);
      if (c.id === ID.Title) title = textOf(c.v);
    }
  }
  if (!(scale >= 1 && scale <= 1e9 && Number.isInteger(scale))) throw new MkvError('scale', { scale });
  // the tracks
  const tb = await readMeta(found.get(ID.Tracks)), tracks = [], numbers = new Map();
  let encrypted = false;
  for (const k of kids(tb, 0, tb.length)) if (k.id === ID.TrackEntry) {
    if (tracks.length >= L.tracks) throw new MkvError('tracks', { limit: L.tracks });
    const t = { number: 0, uid: null, type: 0, kind: 'other', codec: '', priv: null, isDefault: true, forced: false, enabled: true,
      language: 'eng', bcp47: null, name: null, defaultDuration: null, codecDelay: 0, width: 0, height: 0, dw: 0, dh: 0,
      rate: 8000, outRate: null, channels: 1, bits: 0, compressed: false, encrypted: false, blockAdditions: false };
    for (const c of kids(tb, k.ds, k.de)) {
      switch (c.id) {
        case ID.TrackNumber: t.number = uintOf(c.v); break;
        case ID.TrackUID: t.uid = uintOf(c.v); break;
        case ID.TrackType: t.type = uintOf(c.v); t.kind = { 1: 'video', 2: 'audio', 0x11: 'subtitle' }[t.type] || 'other'; break;
        case ID.CodecID: t.codec = textOf(c.v).slice(0, 64); break;
        case ID.CodecPrivate: if (c.v.length > L.codecPrivate) throw new MkvError('codec-private', { limit: L.codecPrivate }); t.priv = c.v.slice(); break;
        case ID.FlagDefault: t.isDefault = uintOf(c.v) === 1; break;
        case ID.FlagForced: t.forced = uintOf(c.v) === 1; break;
        case ID.FlagEnabled: t.enabled = uintOf(c.v) === 1; break;
        case ID.Language: t.language = textOf(c.v).slice(0, 16); break;
        case ID.LanguageBCP47: t.bcp47 = textOf(c.v).slice(0, 64); break;
        case ID.Name: t.name = textOf(c.v).slice(0, 1000); break;
        case ID.DefaultDuration: t.defaultDuration = uintOf(c.v); break;
        case ID.CodecDelay: t.codecDelay = uintOf(c.v); break;
        case ID.BlockAdditionMapping: t.blockAdditions = true; break;
        case ID.Video: for (const v of kids(tb, c.ds, c.de)) {
          if (v.id === ID.PixelWidth) t.width = uintOf(v.v); else if (v.id === ID.PixelHeight) t.height = uintOf(v.v);
          else if (v.id === ID.DisplayWidth) t.dw = uintOf(v.v); else if (v.id === ID.DisplayHeight) t.dh = uintOf(v.v);
          else if (v.id === ID.DisplayUnit && uintOf(v.v) !== 0) t.displayUnitOther = true;
        } break;
        case ID.Audio: for (const a of kids(tb, c.ds, c.de)) {
          if (a.id === ID.SamplingFrequency) t.rate = floatOf(a.v); else if (a.id === ID.OutputSamplingFrequency) t.outRate = floatOf(a.v);
          else if (a.id === ID.Channels) t.channels = uintOf(a.v); else if (a.id === ID.BitDepth) t.bits = uintOf(a.v);
        } break;
        case ID.ContentEncodings: for (const ce of kids(tb, c.ds, c.de)) if (ce.id === ID.ContentEncoding) {
          let type = 0, hasEnc = false;
          for (const x of kids(tb, ce.ds, ce.de)) { if (x.id === ID.ContentEncodingType) type = uintOf(x.v); if (x.id === ID.ContentEncryption) hasEnc = true; }
          if (type === 1 || hasEnc) t.encrypted = true; else t.compressed = true;
        } break;
        default: break;
      }
    }
    if (t.displayUnitOther) { t.dw = 0; t.dh = 0; }
    if (!t.number) throw new MkvError('track-number', { number: 0 });
    if (numbers.has(t.number)) throw new MkvError('track-number-twice', { number: t.number });
    numbers.set(t.number, t);
    if (t.encrypted) encrypted = true;
    tracks.push(t);
  }
  if (!tracks.length) throw new MkvError('no-tracks');
  if (encrypted) throw new MkvError('encrypted');
  // chapters and attachments: counted for the table (this page does not carry them)
  let chapters = 0, attachments = 0;
  if (found.has(ID.Chapters)) {
    const b = await readMeta(found.get(ID.Chapters));
    for (const ed of kids(b, 0, b.length)) if (ed.id === ID.EditionEntry) for (const a of kids(b, ed.ds, ed.de)) if (a.id === ID.ChapterAtom) chapters++;
  }
  if (found.has(ID.Attachments)) {
    const a = found.get(ID.Attachments);
    if (a.size !== UNKNOWN && a.de <= segEnd) {
      // only the child headers are walked (an attached file can be large)
      for (let q = a.ds; q < a.de;) { const e = await src.header(q, a.de); if (!e || e.size === UNKNOWN) break; if (e.id === ID.AttachedFile) attachments++; q = e.de; }
    }
  }
  const model = { size, docType, scale, duration, title, tracks, chapters, attachments, segDs: seg.ds, segEnd, segmentUnknown: seg.size === UNKNOWN, firstCluster, bytesRead: src.bytesRead };
  // the first frames of the tracks whose MP4 description is made from their data (AC-3, E-AC-3)
  model.firstFrames = await firstFrames(file, model, signal, L);
  return model;
}

// ---------- what the MP4 can hold ----------
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
// ISO 639-2/B codes that differ from the /T codes MP4's media header holds (ISO 639-2 list, Library of Congress,
// https://www.loc.gov/standards/iso639-2/php/code_list.php)
const B_TO_T = { alb: 'sqi', arm: 'hye', baq: 'eus', bur: 'mya', chi: 'zho', cze: 'ces', dut: 'nld', fre: 'fra', geo: 'kat', ger: 'deu',
  gre: 'ell', ice: 'isl', mac: 'mkd', mao: 'mri', may: 'msa', per: 'fas', rum: 'ron', slo: 'slk', tib: 'bod', wel: 'cym' };
export function mp4Language(t) {
  const m = /^([a-z]{3})(?:-|$)/.exec((t.language || '').toLowerCase());
  const c = m ? (B_TO_T[m[1]] || m[1]) : 'und';
  return c;
}
// the row of a track: carry (true/false) and the code of the reason (said by explainRow)
function judge(t, model) {
  const c = t.codec;
  if (t.compressed) return { carry: false, why: 'compressed' };
  if (t.kind === 'video') {
    if (!t.width || !t.height || t.width > 65535 || t.height > 65535) return { carry: false, why: 'no-size' };
    if (c === 'V_MPEG4/ISO/AVC') return t.priv && t.priv.length >= 7 && t.priv[0] === 1 ? { carry: true, mp4: 'avc1' } : { carry: false, why: 'no-config' };
    if (c === 'V_MPEGH/ISO/HEVC') return t.priv && t.priv.length >= 23 && t.priv[0] === 1 ? { carry: true, mp4: 'hvc1' } : { carry: false, why: 'no-config' };
    if (c === 'V_AV1') return t.priv && t.priv.length >= 4 && t.priv[0] === 0x81 ? { carry: true, mp4: 'av01' } : { carry: false, why: 'no-config' };
    if (c === 'V_VP9' || c === 'V_VP8') return { carry: false, why: 'not-yet' };
    return { carry: false, why: 'no-mp4' };
  }
  if (t.kind === 'audio') {
    if (c === 'A_AAC' || c.startsWith('A_AAC/')) return aacConfig(t) ? { carry: true, mp4: 'mp4a' } : { carry: false, why: 'no-config' };
    if (c === 'A_MPEG/L3') return { carry: true, mp4: 'mp4a' };
    if (c === 'A_AC3') return ac3Config(model.firstFrames.get(t.number)) ? { carry: true, mp4: 'ac-3' } : { carry: false, why: 'no-frame' };
    if (c === 'A_EAC3') {
      const e = ec3Config(model.firstFrames.get(t.number));
      return e && e.ok ? { carry: true, mp4: 'ec-3' } : { carry: false, why: e ? e.why : 'no-frame' };
    }
    if (c === 'A_OPUS') return opusConfig(t) ? { carry: true, mp4: 'Opus' } : { carry: false, why: 'no-config' };
    if (c === 'A_FLAC') return flacConfig(t) ? { carry: true, mp4: 'fLaC' } : { carry: false, why: 'no-config' };
    if (c === 'A_VORBIS') return { carry: false, why: 'no-mp4' };
    if (c.startsWith('A_DTS') || c === 'A_TRUEHD' || c.startsWith('A_PCM') || c === 'A_ALAC' || c === 'A_MPEG/L2') return { carry: false, why: 'not-yet' };
    return { carry: false, why: 'no-mp4' };
  }
  if (t.kind === 'subtitle') {
    if (c === 'S_TEXT/UTF8') return { carry: true, mp4: 'tx3g' };
    if (c === 'S_TEXT/ASS' || c === 'S_TEXT/SSA' || c === 'S_ASS' || c === 'S_SSA') return { carry: false, why: 'styled-text' };
    if (c === 'S_HDMV/PGS' || c === 'S_VOBSUB' || c === 'S_DVBSUB') return { carry: false, why: 'picture-subtitles' };
    if (c === 'S_TEXT/WEBVTT') return { carry: false, why: 'not-yet' };
    return { carry: false, why: 'no-mp4' };
  }
  return { carry: false, why: 'kind' };
}
export function carryTable(model) {
  return model.tracks.map((t) => {
    const j = judge(t, model);
    return { number: t.number, kind: t.kind, codec: t.codec, language: t.bcp47 || t.language, name: t.name, isDefault: t.isDefault, forced: t.forced, carry: j.carry, why: j.why || null, mp4: j.mp4 || null };
  });
}

// AudioSpecificConfig: the CodecPrivate, or made from the codec ID, the rate and the channels (older files)
function aacConfig(t) {
  if (t.priv && t.priv.length >= 2) return t.priv;
  const m = /^A_AAC\/MPEG[24]\/(MAIN|LC|SSR|LTP|LC\/SBR)$/.exec(t.codec);
  if (!m) return null;
  const aot = { MAIN: 1, LC: 2, SSR: 3, LTP: 4, 'LC/SBR': 2 }[m[1]];
  const sfi = AAC_RATES.indexOf(Math.round(t.rate)), ch = t.channels === 8 ? 7 : t.channels;
  if (sfi < 0 || ch < 1 || ch > 7) return null;
  const v = (aot << 11) | (sfi << 7) | (ch << 3);
  return Uint8Array.of(v >> 8, v & 255);
}
// OpusHead (little-endian) to dOps (big-endian)
function opusConfig(t) {
  const p = t.priv;
  if (!p || p.length < 19 || textOf(p.subarray(0, 8)) !== 'OpusHead') return null;
  const ch = p[9], fam = p[18];
  if (fam !== 0 && p.length < 21 + ch) return null;
  const n = fam === 0 ? 11 : 13 + ch, o = new Uint8Array(n), v = new DataView(o.buffer), pv = new DataView(p.buffer, p.byteOffset, p.length);
  o[0] = 0; o[1] = ch; v.setUint16(2, pv.getUint16(10, true)); v.setUint32(4, pv.getUint32(12, true)); v.setInt16(8, pv.getInt16(16, true)); o[10] = fam;
  if (fam !== 0) { o[11] = p[19]; o[12] = p[20]; o.set(p.subarray(21, 21 + ch), 13); }
  return o;
}
// "fLaC" and the metadata blocks; the last block's flag set on the last one kept (STREAMINFO first)
function flacConfig(t) {
  const p = t.priv;
  if (!p || p.length < 4 + 4 + 34 || textOf(p.subarray(0, 4)) !== 'fLaC') return null;
  const blocks = [];
  for (let q = 4; q + 4 <= p.length;) {
    const type = p[q] & 0x7F, len = (p[q + 1] << 16) | (p[q + 2] << 8) | p[q + 3];
    if (q + 4 + len > p.length) return null;
    if (type !== 127) blocks.push(p.subarray(q, q + 4 + len));
    q += 4 + len;
    if (p[q - 4 - len] & 0x80) break;
  }
  if (!blocks.length || (blocks[0][0] & 0x7F) !== 0 || ((blocks[0][1] << 16) | (blocks[0][2] << 8) | blocks[0][3]) !== 34) return null;
  const n = blocks.reduce((a, b) => a + b.length, 0), o = new Uint8Array(n); let k = 0;
  blocks.forEach((b, i) => { o.set(b, k); o[k] = (b[0] & 0x7F) | (i === blocks.length - 1 ? 0x80 : 0); k += b.length; });
  return o;
}
// bits from a byte array
function bitsOf(b, start = 0) {
  let pos = start * 8;
  return { read(n) { let v = 0; for (let i = 0; i < n; i++) { const by = b[pos >> 3]; if (by === undefined) throw new MkvError('bits'); v = v * 2 + ((by >> (7 - (pos & 7))) & 1); pos++; } return v; } };
}
const AC3_CH = [2, 1, 2, 3, 3, 4, 4, 5];
// dac3 (ETSI TS 102 366 F.4) from the first AC-3 syncframe: fscod, bsid, bsmod, acmod, lfeon, bit_rate_code
function ac3Config(f) {
  if (!f || f.length < 8 || f[0] !== 0x0B || f[1] !== 0x77) return null;
  try {
    const r = bitsOf(f, 4), fscod = r.read(2), frmsizecod = r.read(6), bsid = r.read(5), bsmod = r.read(3), acmod = r.read(3);
    if (fscod === 3 || bsid > 8 || frmsizecod > 37) return null;
    if ((acmod & 1) && acmod !== 1) r.read(2);
    if (acmod & 4) r.read(2);
    if (acmod === 2) r.read(2);
    const lfeon = r.read(1);
    const v = (fscod << 22) | (bsid << 17) | (bsmod << 14) | (acmod << 11) | (lfeon << 10) | ((frmsizecod >> 1) << 5);
    return { box: Uint8Array.of(v >>> 16, (v >>> 8) & 255, v & 255), rate: [48000, 44100, 32000][fscod], channels: AC3_CH[acmod] + lfeon };
  } catch { return null; }
}
// dec3 (ETSI TS 102 366 F.6) for one independent substream without dependent substreams, from the syncframes of the
// first frame (bsmod is not in the E-AC-3 bit stream header; written 0, "main audio service")
function ec3Config(f) {
  if (!f || f.length < 6 || f[0] !== 0x0B || f[1] !== 0x77) return null;
  try {
    let first = null, q = 0, ind = 0, dep = 0;
    while (q + 6 <= f.length && f[q] === 0x0B && f[q + 1] === 0x77) {
      const r = bitsOf(f, q + 2), strmtyp = r.read(2), sub = r.read(3), frmsiz = r.read(11), fscod = r.read(2);
      let numblkscod = 3, fscod2 = null;
      if (fscod === 3) fscod2 = r.read(2); else numblkscod = r.read(2);
      const acmod = r.read(3), lfeon = r.read(1), bsid = r.read(5);
      if (bsid < 11 || bsid > 16) return null;
      if (strmtyp === 1) dep++; else { ind++; if (sub !== 0) return { ok: false, why: 'substreams' }; }
      if (!first) first = { fscod, fscod2, numblkscod, acmod, lfeon, bsid, frmsiz };
      q += (frmsiz + 1) * 2;
    }
    if (!first || ind !== 1) return ind > 1 ? { ok: false, why: 'substreams' } : null;
    if (dep) return { ok: false, why: 'substreams' };
    const rate = first.fscod === 3 ? [24000, 22050, 16000][first.fscod2] : [48000, 44100, 32000][first.fscod];
    if (!rate) return null;
    const blocks = [1, 2, 3, 6][first.numblkscod], bytes = (first.frmsiz + 1) * 2;
    const kbps = Math.round(bytes * 8 * rate / (blocks * 256) / 1000);
    const fs = first.fscod === 3 ? 3 : first.fscod;
    // data_rate 13, num_ind_sub 3 (0 = one), then fscod 2, bsid 5, reserved 1, asvc 1, bsmod 3, acmod 3, lfeon 1, reserved 3, num_dep_sub 4, reserved 1
    const w = [kbps & 0x1FFF, 13, 0, 3, fs, 2, first.bsid, 5, 0, 1, 0, 1, 0, 3, first.acmod, 3, first.lfeon, 1, 0, 3, 0, 4, 0, 1];
    const out = []; let acc = 0, nb = 0;
    for (let i = 0; i < w.length; i += 2) for (let k = w[i + 1] - 1; k >= 0; k--) { acc = (acc << 1) | ((w[i] >> k) & 1); if (++nb === 8) { out.push(acc); acc = 0; nb = 0; } }
    return { ok: true, box: Uint8Array.from(out), rate, channels: AC3_CH[first.acmod] + first.lfeon };
  } catch { return null; }
}

// ---------- blocks ----------
// a block's header: track number, relative time, flags, and its frames as [offset, size] in the file
function blockFrames(b, at, size, L) {
  const tn = readSize(b, 0);
  if (!tn || tn.size === UNKNOWN || tn.len + 3 > b.length) throw new MkvError('block', { at });
  const p = tn.len, rel = (b[p] << 8 | b[p + 1]) << 16 >> 16, flags = b[p + 2], lacing = (flags >> 1) & 3;
  let q = p + 3;
  if (lacing === 0) return { track: tn.size, rel, flags, frames: [[at + q, size - q]] };
  if (q >= b.length) throw new MkvError('block', { at });
  const n = b[q++] + 1, sizes = [];
  if (lacing === 1) { // Xiph
    for (let i = 0; i < n - 1; i++) { let s = 0, x; do { if (q >= b.length) throw new MkvError('lacing', { at }); x = b[q++]; s += x; } while (x === 255); sizes.push(s); }
  } else if (lacing === 3) { // EBML: the first size, then signed differences
    let z = readSize(b, q); if (!z || z.size === UNKNOWN) throw new MkvError('lacing', { at });
    sizes.push(z.size); q += z.len;
    for (let i = 1; i < n - 1; i++) {
      z = readSize(b, q); if (!z || z.size === UNKNOWN) throw new MkvError('lacing', { at });
      const d = z.size - (2 ** (7 * z.len - 1) - 1);
      sizes.push(sizes[i - 1] + d); q += z.len;
    }
  }
  const rest = size - q;
  if (lacing === 2) { if (rest % n) throw new MkvError('lacing', { at }); for (let i = 0; i < n - 1; i++) sizes.push(rest / n); }
  const used = sizes.reduce((a, s) => a + s, 0);
  if (sizes.some((s) => s < 0) || used > rest) throw new MkvError('lacing', { at });
  sizes.push(rest - used);
  const frames = []; let o = at + q;
  for (const s of sizes) { frames.push([o, s]); o += s; }
  return { track: tn.size, rel, flags, frames, laced: true };
}

// growable per-track frame table
class Table {
  constructor() { this.n = 0; this.cap = 0; this.grow(1024); }
  grow(c) {
    const f = (A, old) => { const a = new A(c); if (old) a.set(old.subarray(0, this.n)); return a; };
    this.off = f(Float64Array, this.off); this.size = f(Uint32Array, this.size); this.ts = f(Float64Array, this.ts);
    this.dur = f(Float64Array, this.dur); this.key = f(Uint8Array, this.key); this.cap = c;
  }
  push(off, size, ts, dur, key) {
    if (this.n === this.cap) this.grow(this.cap * 2);
    const i = this.n++; this.off[i] = off; this.size[i] = size; this.ts[i] = ts; this.dur[i] = dur; this.key[i] = key;
  }
}

// Walks the clusters. visit(block) gets { track, ts (cluster time + relative, in TimestampScale units), key, dur
// (BlockDuration or NaN), frames, laced }
async function walkClusters(file, model, { signal, onProgress, L, visit, stopAfter = Infinity }) {
  const src = source(file, signal), end = model.segEnd;
  let p = model.firstCluster, clusters = 0, lastTick = 0;
  const count = { clusters: 0, blocks: 0 };
  while (p < end) {
    const e = await src.header(p, end);
    if (!e) { if (end - p < 12 && model.segmentUnknown) break; throw new MkvError('structure', { at: p }); }
    if (!TOP.has(e.id)) throw new MkvError('structure', { at: p });
    if (e.id !== ID.Cluster) {
      if (e.size === UNKNOWN) throw new MkvError('structure', { at: p });
      if (e.de > end) throw new MkvError('cut', { said: e.de, is: end });
      p = e.de; continue;
    }
    if (e.de !== UNKNOWN && e.de > end) throw new MkvError('cut', { said: e.de, is: end });
    if (signal && signal.aborted) throw new MkvStop(); // (a window may hold many clusters: Stop is looked at for each)
    const cEnd = e.de === UNKNOWN ? end : e.de;
    let q = e.ds, cts = null;
    clusters++; count.clusters = clusters;
    while (q < cEnd) {
      const c = await src.header(q, cEnd);
      if (!c) throw new MkvError('cut', { said: q + 12, is: cEnd });
      if (e.de === UNKNOWN && (ENDS_CLUSTER.has(c.id) || c.id === ID.Segment)) break; // the unknown-size cluster ends at the next top-level element
      if (c.size === UNKNOWN) throw new MkvError('structure', { at: q });
      if (c.de > cEnd) throw new MkvError('cut', { said: c.de, is: cEnd });
      if (c.id === ID.Timestamp) cts = uintOf(await src.bytes(c.ds, c.de - c.ds));
      else if (c.id === ID.EncryptedBlock) throw new MkvError('encrypted');
      else if (c.id === ID.SimpleBlock || c.id === ID.BlockGroup) {
        if (cts === null) throw new MkvError('cluster-time', { at: q });
        let bs = c.ds, be = c.de, dur = NaN, key = true;
        if (c.id === ID.BlockGroup) {
          let blk = null;
          for (let g = c.ds; g < c.de;) {
            const x = await src.header(g, c.de);
            if (!x || x.size === UNKNOWN || x.de > c.de) throw new MkvError('structure', { at: g });
            if (x.id === ID.Block) blk = x;
            else if (x.id === ID.BlockDuration) dur = uintOf(await src.bytes(x.ds, x.de - x.ds));
            else if (x.id === ID.ReferenceBlock) key = false;
            g = x.de;
          }
          if (!blk) throw new MkvError('block', { at: q });
          bs = blk.ds; be = blk.de;
        }
        const bsize = be - bs;
        const head = await src.bytes(bs, Math.min(bsize, 16));
        let peek = head;
        if (head.length >= 4 && ((head[(readSize(head, 0) || { len: 1 }).len + 2] >> 1) & 3)) {
          if (bsize > L.lacedBlock) throw new MkvError('laced-block', { limit: L.lacedBlock });
          peek = await src.bytes(bs, bsize);
        }
        const bl = blockFrames(peek, bs, bsize, L);
        if (c.id === ID.SimpleBlock) key = (bl.flags & 0x80) !== 0;
        count.blocks++;
        if (visit({ track: bl.track, ts: cts + bl.rel, key, dur, frames: bl.frames, laced: !!bl.laced }) === false || count.blocks >= stopAfter) return count;
      }
      q = c.de;
    }
    p = q;
    if (onProgress && (p - lastTick > 4194304 || p >= end)) { lastTick = p; onProgress(p, model.size); }
  }
  count.bytesRead = src.bytesRead; count.reads = src.reads;
  return count;
}

// the first frame of each AC-3 / E-AC-3 track, from the first clusters (up to 64 blocks per such track)
async function firstFrames(file, model, signal, L) {
  const want = new Set(model.tracks.filter((t) => t.codec === 'A_AC3' || t.codec === 'A_EAC3').map((t) => t.number)), got = new Map();
  if (!want.size) return got;
  const pending = [];
  try {
    await walkClusters(file, model, { signal, L, stopAfter: 4096, visit: (b) => {
      if (want.has(b.track) && !got.has(b.track)) { got.set(b.track, null); pending.push([b.track, b.frames[0]]); }
      return got.size < want.size;
    } });
  } catch (e) { if (e instanceof MkvStop) throw e; }
  for (const [n, [o, s]] of pending) got.set(n, new Uint8Array(await file.slice(o, o + Math.min(s, 65536)).arrayBuffer()));
  return got;
}

// ---------- the frame tables ----------
export async function scanMkv(file, model, { signal = null, onProgress = null, limits = LIMITS } = {}) {
  const L = { ...LIMITS, ...limits }, table = carryTable(model);
  const keep = new Map(), info = { unknownTrack: 0, dropped: new Map(), lacedSpread: 0, emptyFrames: 0 };
  for (const r of table) if (r.carry) keep.set(r.number, { t: model.tracks.find((x) => x.number === r.number), tb: new Table(), pending: [] });
  let total = 0;
  const dd = (k) => k.t.defaultDuration ? k.t.defaultDuration / model.scale : NaN; // DefaultDuration in TimestampScale units
  // frames of a laced block after the first: spaced by DefaultDuration, or spread evenly up to the track's next block
  const settle = (k, nextTs) => {
    for (const pnd of k.pending) {
      const step = (nextTs - pnd.ts) / pnd.n;
      for (let i = 1; i < pnd.n; i++) k.tb.ts[pnd.i + i] = pnd.ts + step * i;
      info.lacedSpread += pnd.n - 1;
    }
    k.pending.length = 0;
  };
  const count = await walkClusters(file, model, { signal, onProgress, L, visit: (b) => {
    const k = keep.get(b.track);
    if (!k) {
      if (model.tracks.some((t) => t.number === b.track)) { const d = info.dropped.get(b.track) || { blocks: 0, bytes: 0 }; d.blocks++; for (const f of b.frames) d.bytes += f[1]; info.dropped.set(b.track, d); }
      else info.unknownTrack++;
      return true;
    }
    if (k.pending.length) settle(k, b.ts);
    if (total + b.frames.length > L.samples) throw new MkvError('samples', { limit: L.samples });
    const step = dd(k), first = k.tb.n;
    b.frames.forEach(([o, s], i) => {
      if (s > L.frame) throw new MkvError('frame', { limit: L.frame });
      if (s === 0) info.emptyFrames++;
      const ts = i === 0 ? b.ts : (Number.isFinite(step) ? b.ts + step * i : NaN);
      const dur = b.frames.length === 1 ? b.dur : (Number.isFinite(step) ? step : NaN);
      k.tb.push(o, s, ts, dur, b.key ? 1 : 0);
    });
    total += b.frames.length;
    if (b.frames.length > 1 && !Number.isFinite(step)) k.pending.push({ i: first, n: b.frames.length, ts: b.ts, dur: b.dur });
    return true;
  } });
  // laced frames at the very end of a track without DefaultDuration: spread over the block's duration when written,
  // else they keep the block's time
  for (const k of keep.values()) for (const pnd of k.pending) settle({ ...k, pending: [pnd] }, pnd.ts + (Number.isFinite(pnd.dur) ? pnd.dur : 0));
  const tracks = new Map();
  for (const [n, k] of keep) tracks.set(n, k.tb);
  return { tracks, table, info, samples: total, clusters: count.clusters, blocks: count.blocks, bytesRead: count.bytesRead, reads: count.reads };
}

// ---------- the MP4 ----------
const textEnc = new TextEncoder();
// S_TEXT/UTF8 text to a tx3g sample: the text with HTML-like marks (<i>, <b>, <u>, <font ...>) taken off and counted
// (one pass over the text, no backtracking pattern)
export function tx3gText(s) {
  const parts = []; let marks = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) !== 60) continue; // '<'
    // a mark is at most 64 characters: the '>' is looked for that far only (an unclosed '<' costs 64 steps, not the rest)
    let j = -1; for (let k = i + 1, e = Math.min(s.length, i + 64); k < e; k++) if (s.charCodeAt(k) === 62) { j = k; break; }
    if (j > 0 && MARK.test(s.slice(i, j + 1))) { parts.push(s.slice(from, i)); marks++; from = j + 1; i = j; }
  }
  parts.push(s.slice(from));
  const bytes = textEnc.encode(parts.join('').replace(/\r\n?/g, '\n'));
  return { bytes: bytes.length > 0xFFFF ? bytes.subarray(0, 0xFFFF) : bytes, marks, cut: bytes.length > 0xFFFF };
}
const MARK = /^<\/?(?:i|b|u|s|font)(?:\s[^<>]*)?>$/i;

const toTicks = (ts, r) => Math.round(ts * r);
const ORDER_STEP = 65536; // compact: frames put in order between two progress calls and Stop checks
// The block size (samples) of a FLAC frame from its header (RFC 9639 9.1): sync 0xFFF8/0xFFF9, the block size code,
// the coded frame or sample number (1 to 7 bytes), the uncommon block size, the uncommon rate, and the header's CRC-8
// (polynomial 0x07) over all of it; null when any of it does not hold
export function flacBlockSize(b) {
  if (b.length < 6 || b[0] !== 0xFF || (b[1] & 0xFE) !== 0xF8) return null;
  const bs = b[2] >> 4, sr = b[2] & 15;
  if (bs === 0 || sr === 15 || (b[3] & 1)) return null;
  let i = 4, lead = b[4], extra = 0;
  if (lead < 0x80) extra = 0; else if (lead >= 0xC0 && lead < 0xFE) { extra = lead >= 0xFC ? 5 : lead >= 0xF8 ? 4 : lead >= 0xF0 ? 3 : lead >= 0xE0 ? 2 : 1; if (lead === 0xFE) return null; } else return null;
  i += 1 + extra;
  for (let k = 5; k < i; k++) if (k >= b.length || (b[k] & 0xC0) !== 0x80) return null;
  let n;
  if (bs === 1) n = 192; else if (bs <= 5) n = 576 << (bs - 2); else if (bs === 6) { if (i >= b.length) return null; n = b[i] + 1; i += 1; }
  else if (bs === 7) { if (i + 1 >= b.length) return null; n = (b[i] << 8 | b[i + 1]) + 1; i += 2; } else n = 256 << (bs - 8);
  i += sr === 12 ? 1 : sr === 13 || sr === 14 ? 2 : 0;
  if (i >= b.length) return null;
  let crc = 0;
  for (let k = 0; k < i; k++) { crc ^= b[k]; for (let j = 0; j < 8; j++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 255 : (crc << 1) & 255; }
  return crc === b[i] ? n : null;
}
// The MP4 plan. layout: 'inplace' (the original's bytes from the first carried frame to the last one in the media data,
// frames pointed at where they are) or 'compact' (only the carried frames, in file order)
export async function planMp4(file, model, scan, { layout = 'inplace', limits = LIMITS, signal = null, onProgress = null } = {}) {
  const L = { ...LIMITS, ...limits };
  if (!scan.tracks.size) throw new MkvError('nothing-to-carry');
  const g = gcd(model.scale, 1e9), timescale = 1e9 / g, r = model.scale / g; // ticks per TimestampScale unit (exact)
  if (!Number.isSafeInteger(timescale) || timescale >= 2 ** 32) throw new MkvError('scale', { scale: model.scale });
  // the earliest time of all carried tracks is the MP4's 0 when it is below 0 (negative times)
  let minTs = Infinity;
  for (const tb of scan.tracks.values()) for (let i = 0; i < tb.n; i++) if (tb.ts[i] < minTs) minTs = tb.ts[i];
  const shift = minTs < 0 ? -minTs : 0;
  const notes = { shiftedBy: shift, subtitleMarks: 0, subtitleCut: 0, subtitleOverlaps: 0, empty: [] };
  const rows = new Map(scan.table.map((x) => [x.number, x]));
  const out = [], gen = [];
  let genLen = 0;
  // span of the original's bytes (inplace) or the order of frames (compact)
  let spanStart = Infinity, spanEnd = 0;
  for (const [n, tb] of scan.tracks) { if (model.tracks.find((t) => t.number === n).kind === 'subtitle') continue; for (let i = 0; i < tb.n; i++) { if (tb.off[i] < spanStart) spanStart = tb.off[i]; if (tb.off[i] + tb.size[i] > spanEnd) spanEnd = tb.off[i] + tb.size[i]; } }
  if (spanStart === Infinity) { spanStart = 0; spanEnd = 0; }
  const altCount = { soun: 0, sbtl: 0 };
  let id = 0;
  for (const t of model.tracks) {
    const tb = scan.tracks.get(t.number); if (!tb) continue;
    if (tb.n === 0) { notes.empty.push(t.number); continue; }
    const row = rows.get(t.number), n = tb.n, handler = t.kind === 'video' ? 'vide' : t.kind === 'audio' ? 'soun' : 'sbtl';
    // the track's time unit: an audio track counts in samples (Opus: 48 kHz) when every Matroska time is a whole number
    // of them (then laced frames and the codec delay are exact too); else the movie's unit
    const rate = row.mp4 === 'Opus' ? 48000 : Math.round(t.rate);
    const tts = handler === 'soun' && rate >= 1 && rate < 2 ** 32 && Number.isInteger(t.rate || rate) && (rate * model.scale) % 1e9 === 0 ? rate : timescale;
    const tr = tts === timescale ? r : rate * model.scale / 1e9; // track ticks per TimestampScale unit (whole)
    const toMovie = (x) => Math.round(x * timescale / tts);
    // presentation times in ticks, relative to 0 = the MP4's start
    let pts = new Float64Array(n), dur = new Float64Array(n);
    for (let i = 0; i < n; i++) { pts[i] = toTicks(tb.ts[i] + shift, tr); dur[i] = Number.isFinite(tb.dur[i]) ? toTicks(tb.dur[i], tr) : NaN; }
    let size = tb.size, offRel = null, gens = null, sync = null;
    if (handler === 'sbtl') {
      // text samples: each line from its time to its end (or the next line), empty samples in the gaps from 0
      const cues = [];
      for (let i = 0; i < n; i++) cues.push([pts[i], Number.isFinite(dur[i]) ? pts[i] + dur[i] : NaN, i]);
      cues.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      const sp = [], sd = [], sb = [];
      let at = 0;
      const textBytes = [];
      for (let ci = 0; ci < cues.length; ci++) {
        const [s0, e0, i] = cues[ci];
        let e = Number.isFinite(e0) ? e0 : (ci + 1 < cues.length ? cues[ci + 1][0] : s0 + toTicks(2e9 / model.scale, tr));
        if (ci + 1 < cues.length && e > cues[ci + 1][0]) { e = cues[ci + 1][0]; notes.subtitleOverlaps++; }
        if (s0 > at) { sp.push(at); sd.push(s0 - at); sb.push(Uint8Array.of(0, 0)); }
        const start = Math.max(s0, at);
        if (signal && signal.aborted) throw new MkvStop();
        const raw = new Uint8Array(await file.slice(tb.off[i], tb.off[i] + tb.size[i]).arrayBuffer());
        const tx = tx3gText(textOf(raw)); notes.subtitleMarks += tx.marks; if (tx.cut) notes.subtitleCut++;
        const smp = new Uint8Array(2 + tx.bytes.length); smp[0] = tx.bytes.length >> 8; smp[1] = tx.bytes.length & 255; smp.set(tx.bytes, 2);
        textBytes.push(smp.length);
        if (e > start) { sp.push(start); sd.push(e - start); sb.push(smp); at = e; }
      }
      pts = Float64Array.from(sp); dur = Float64Array.from(sd);
      size = Uint32Array.from(sb.map((b) => b.length));
      offRel = new Float64Array(sb.length);
      let k = 0; for (const b of sb) k += b.length;
      if (genLen + k > L.subtitleBytes) throw new MkvError('subtitle-bytes', { limit: L.subtitleBytes });
      for (let i = 0; i < sb.length; i++) { offRel[i] = genLen; gen.push(sb[i]); genLen += sb[i].length; }
      gens = true;
    } else if (handler === 'vide') {
      let all = true; for (let i = 0; i < n; i++) if (!tb.key[i]) { all = false; break; }
      if (!all) sync = tb.key.slice(0, n);
    }
    const m = pts.length;
    // decode times: the presentation times in order (frames are stored in decode order); composition offsets when a
    // frame is shown after a later-stored one (B-frames), with an edit that starts the track at its first shown frame
    let ordered = true; for (let i = 1; i < m; i++) if (pts[i] < pts[i - 1]) { ordered = false; break; }
    const start = ordered ? pts[0] : pts.reduce((a, x) => Math.min(a, x), Infinity);
    const dts = ordered ? pts.map((x) => x - start) : Float64Array.from(pts).sort().map((x) => x - start);
    let delay = 0, cto = null;
    if (!ordered) { for (let i = 0; i < m; i++) delay = Math.max(delay, dts[i] - (pts[i] - start)); cto = new Float64Array(m); for (let i = 0; i < m; i++) cto[i] = pts[i] - start - dts[i] + delay; }
    const delta = new Float64Array(m);
    for (let i = 0; i + 1 < m; i++) delta[i] = dts[i + 1] - dts[i];
    // the last frame: its own duration, else the step before it
    const lastI = ordered ? m - 1 : (() => { let b = 0; for (let i = 0; i < m; i++) if (pts[i] >= pts[b]) b = i; return b; })();
    // (FLAC without BlockDuration: the block size in the last frame's header, RFC 9639 9.1, when the header is valid;
    // a fixed-size stream's last block is often shorter than the others)
    let lastFlac = null;
    if (t.codec === 'A_FLAC' && !(Number.isFinite(dur[lastI]) && dur[lastI] > 0) && t.rate > 0) {
      const head = new Uint8Array(await file.slice(tb.off[lastI], tb.off[lastI] + Math.min(tb.size[lastI], 16)).arrayBuffer());
      const samples = flacBlockSize(head);
      // (a fixed-size stream, 0xFFF8: the last block is no longer than the step before it, which stays the upper bound
      // when the file's times and the header disagree)
      if (samples) lastFlac = Math.max(1, Math.min(toTicks(samples / t.rate * 1e9 / model.scale, tr), head[1] === 0xF8 && m > 1 ? delta[m - 2] : Infinity));
    }
    delta[m - 1] = Number.isFinite(dur[lastI]) && dur[lastI] > 0 ? dur[lastI] : lastFlac || (m > 1 ? delta[m - 2] : toTicks(t.defaultDuration ? t.defaultDuration / model.scale : 0, tr));
    let mediaDur = 0; for (let i = 0; i < m; i++) mediaDur += delta[i];
    // presentation span: from the first shown frame to the end of the last
    // the codec's built-in delay (CodecDelay, RFC 9559 5.1.4.1.24: subtracted from each block's time): left out of the
    // shown part by the edit
    const codecDelay = t.codecDelay ? Math.min(toTicks(t.codecDelay / model.scale, tr), mediaDur) : 0;
    const edits = [];
    // (edit durations count in the movie's unit, media times in the track's)
    if (start > 0) edits.push({ duration: toMovie(start), mediaTime: -1 });
    if (start > 0 || delay > 0 || codecDelay > 0) edits.push({ duration: toMovie(mediaDur - codecDelay), mediaTime: delay + codecDelay });
    // chunks: consecutive frames lying one after another in the file (inplace) are one chunk
    let chunks;
    if (gens) chunks = { count: 1, first: Uint32Array.of(0), offset: Float64Array.of(offRel[0]), gen: true };
    else {
      let c = 0; for (let i = 0; i < m; i++) if (i === 0 || tb.off[i] !== tb.off[i - 1] + tb.size[i - 1]) c++;
      const first = new Uint32Array(c), off = new Float64Array(c);
      c = 0; for (let i = 0; i < m; i++) if (i === 0 || tb.off[i] !== tb.off[i - 1] + tb.size[i - 1]) { first[c] = i; off[c++] = tb.off[i]; }
      chunks = { count: c, first, offset: off, file: true };
    }
    const entry = sampleEntry(t, row, model);
    const isAlt = handler !== 'vide';
    out.push({ id: ++id, number: t.number, handler, timescale: tts, entry: entry.box, language: mp4Language(t), elng: t.bcp47 || null, name: t.name || '',
      altGroup: handler === 'soun' ? 1 : handler === 'sbtl' ? 2 : 0, enabled: false, isDefault: t.isDefault, forced: t.forced,
      width: t.width, height: t.height, dw: t.dw, dh: t.dh, edits, duration: mediaDur,
      table: { count: m, size, delta, cto, sync, chunks }, brand: entry.brand, mp4: row.mp4 });
    if (isAlt) altCount[handler]++;
  }
  if (!out.length) throw new MkvError('nothing-to-carry');
  // enabled: video; in each group the first default track (else the first); subtitles only when default or forced
  for (const h of ['soun', 'sbtl']) {
    const grp = out.filter((x) => x.handler === h); if (!grp.length) continue;
    const pick = grp.find((x) => x.isDefault) || (h === 'soun' ? grp[0] : grp.find((x) => x.forced));
    if (pick) pick.enabled = true;
  }
  for (const x of out) if (x.handler === 'vide') x.enabled = true;
  // the media data: generated samples, then the frames
  let payload;
  if (layout === 'inplace') {
    for (const x of out) if (x.table.chunks.file) { const o = x.table.chunks.offset; for (let c = 0; c < o.length; c++) o[c] = genLen + (o[c] - spanStart); }
    payload = genLen + (spanEnd - spanStart);
  } else if (layout === 'compact') {
    // the frames in file order (merged across tracks), each track's runs as chunks
    const fileTracks = out.filter((x) => x.table.chunks.file).map((x) => ({ x, tb: scan.tracks.get(x.number), i: 0 }));
    // (the order as two typed arrays: 12 bytes a frame)
    let total = 0; for (const f of fileTracks) total += f.tb.n;
    const order = { n: total, off: new Float64Array(total), size: new Uint32Array(total) }; let pos = genLen, k = 0;
    const firsts = new Map(fileTracks.map((f) => [f.x, []])), offs = new Map(fileTracks.map((f) => [f.x, []]));
    // a binary heap of the tracks by the file position of their next frame (ties: the earlier track), so each frame
    // costs log(tracks), not tracks; every ORDER_STEP frames the progress (done, total) and Stop are checked
    const heap = fileTracks.filter((f) => f.tb.n > 0).map((f, j) => (f.j = j, f));
    const less = (a, b) => a.tb.off[a.i] < b.tb.off[b.i] || (a.tb.off[a.i] === b.tb.off[b.i] && a.j < b.j);
    const down = (q) => { for (;;) { const l = 2 * q + 1, r = l + 1; let m = q; if (l < heap.length && less(heap[l], heap[m])) m = l; if (r < heap.length && less(heap[r], heap[m])) m = r; if (m === q) return; [heap[q], heap[m]] = [heap[m], heap[q]]; q = m; } };
    for (let q = (heap.length >> 1) - 1; q >= 0; q--) down(q);
    let prev = null;
    while (heap.length) {
      const best = heap[0];
      if (prev !== best) { firsts.get(best.x).push(best.i); offs.get(best.x).push(pos); }
      order.off[k] = best.tb.off[best.i]; order.size[k] = best.tb.size[best.i]; k++;
      pos += best.tb.size[best.i]; best.i++; prev = best;
      if (best.i >= best.tb.n) { const last = heap.pop(); if (heap.length) heap[0] = last; }
      if (heap.length) down(0);
      if (k % ORDER_STEP === 0) {
        if (signal && signal.aborted) throw new MkvStop();
        if (onProgress) onProgress(k, total);
      }
    }
    if (onProgress) onProgress(k, total);
    for (const f of fileTracks) f.x.table.chunks = { count: firsts.get(f.x).length, first: Uint32Array.from(firsts.get(f.x)), offset: Float64Array.from(offs.get(f.x)) };
    payload = pos;
    if (payload > L.compact) throw new MkvError('compact', { limit: L.compact, size: payload });
    out.order = order;
  } else throw new MkvError('layout');
  const brands = [...new Set(out.map((x) => x.brand).filter(Boolean))];
  let head;
  try { head = headBytes(out, { movieTimescale: timescale, payload, brands }); } catch (e) {
    if (e instanceof Mp4Error) throw new MkvError('mp4-field', { detail: e.code });
    throw e;
  }
  const generated = new Uint8Array(genLen); { let k = 0; for (const b of gen) { generated.set(b, k); k += b.length; } }
  return { layout, head: head.head, co64: head.co64, generated, spanStart, spanEnd, order: out.order || null,
    size: head.head.length + payload, tracks: out.map((x) => ({ id: x.id, number: x.number, handler: x.handler, mp4: x.mp4, samples: x.table.count, enabled: x.enabled })),
    timescale, notes };
}
function sampleEntry(t, row, model) {
  const c = t.codec;
  switch (row.mp4) {
    case 'avc1': return { box: entries.avc1(t, t.priv), brand: 'avc1' };
    case 'hvc1': return { box: entries.hvc1(t, t.priv), brand: null };
    case 'av01': return { box: entries.av01(t, t.priv), brand: 'av01' };
    case 'mp4a': if (c === 'A_MPEG/L3') return { box: entries.mp4a(t, t.rate >= 32000 ? 0x6B : 0x69, null), brand: null };
      return { box: entries.mp4a({ ...t, rate: t.rate }, 0x40, aacConfig(t)), brand: null };
    case 'ac-3': { const a = ac3Config(model.firstFrames.get(t.number)); return { box: entries.ac3({ channels: a.channels, rate: a.rate }, a.box), brand: null }; }
    case 'ec-3': { const a = ec3Config(model.firstFrames.get(t.number)); return { box: entries.ec3({ channels: a.channels, rate: a.rate }, a.box), brand: null }; }
    case 'Opus': return { box: entries.opus(t, opusConfig(t)), brand: 'Opus' };
    case 'fLaC': return { box: entries.flac(t, flacConfig(t).slice(), t.bits), brand: null };
    case 'tx3g': return { box: entries.tx3g(), brand: null };
    default: throw new MkvError('codec', { codec: c });
  }
}

// The three steps in one call (the hostile-input test reads a file this way; the page's worker runs them one by one for
// its progress lines): the MP4 plan of a file, or the MkvError that refuses it
export async function readToPlan(file, { layout = 'inplace', limits = LIMITS, signal = null, onProgress = null } = {}) {
  const model = await openMkv(file, { signal, limits });
  const scan = await scanMkv(file, model, { signal, onProgress, limits });
  return planMp4(file, model, scan, { layout, limits, signal });
}
// The inplace MP4 as a Blob: nothing of the frames is read or copied into memory (the slice refers to the file)
export function mp4Blob(file, plan) {
  if (plan.layout !== 'inplace') throw new MkvError('layout');
  return new Blob([plan.head, plan.generated, file.slice(plan.spanStart, plan.spanEnd)], { type: 'video/mp4' });
}
// The compact MP4 in pieces: the head, the generated samples, then the frames read in windows of about `win` bytes
export async function* compactChunks(file, plan, { signal = null, win = 4 << 20 } = {}) {
  if (plan.layout !== 'compact') throw new MkvError('layout');
  yield plan.head; if (plan.generated.length) yield plan.generated;
  const { n: count, off, size } = plan.order;
  for (let i = 0; i < count;) {
    if (signal && signal.aborted) throw new MkvStop();
    const a = off[i]; let j = i, b = a;
    while (j < count && off[j] >= a && off[j] + size[j] - a <= win) { b = Math.max(b, off[j] + size[j]); j++; }
    if (j === i) { b = a + size[i]; j = i + 1; }
    const buf = new Uint8Array(await file.slice(a, b).arrayBuffer());
    let n = 0; for (let k = i; k < j; k++) n += size[k];
    const piece = new Uint8Array(n); let w = 0;
    for (let k = i; k < j; k++) { piece.set(buf.subarray(off[k] - a, off[k] - a + size[k]), w); w += size[k]; }
    yield piece; i = j;
  }
}

// ---------- sentences ----------
const nf = (n) => Number(n).toLocaleString('en-US');
const MiB = (n) => `${nf(Math.round(n / 1048576))} MiB`;
export function explain(e) {
  if (e instanceof MkvStop) return 'Stopped. Nothing was saved.';
  if (!(e instanceof MkvError)) return 'This file could not be read: ' + String(e && e.message).slice(0, 200);
  const i = e.info || {};
  switch (e.code) {
    case 'empty': return 'This file is empty (0 bytes).';
    case 'not-mkv': return 'This is not a Matroska file: it does not start with an EBML header.';
    case 'doctype': return `This EBML file is a "${i.docType}" file, not Matroska or WebM.`;
    case 'head': return `The file's EBML header is over ${nf(i.limit)} bytes; this page does not read it.`;
    case 'no-segment': return 'The file has an EBML header but no Matroska Segment after it.';
    case 'cut': return `The file is cut short: an element says it ends at byte ${nf(i.said)}, but the file ends at byte ${nf(i.is)}.`;
    case 'structure': return `The file is damaged at byte ${nf(i.at)}: an element there cannot be read.`;
    case 'top': return `More than ${nf(i.limit)} elements come before the first cluster; this page stops there.`;
    case 'meta': return `A header element of the file is over ${MiB(i.limit)}; this page reads at most that much of one.`;
    case 'no-tracks': return 'The file has no track list, so there is nothing to put in an MP4.';
    case 'no-clusters': return 'The file has a track list but no audio or video data (no clusters).';
    case 'scale': return `The file's timestamp scale (${nf(i.scale)} ns) is not one this page can turn into MP4 times.`;
    case 'tracks': return `The file has more than ${nf(i.limit)} tracks.`;
    case 'codec-private': return `A track's codec setup is over ${MiB(i.limit)}.`;
    case 'track-number': return 'A track in the file has no track number.';
    case 'track-number-twice': return `Two tracks in the file have the same track number (${nf(i.number)}), so which frames belong to which cannot be told. Nothing was changed.`;
    case 'encrypted': return 'This file is encrypted. This page does not open encrypted or copy-protected files.';
    case 'cluster-time': return `A cluster has frames before its timestamp (byte ${nf(i.at)}); their times cannot be known.`;
    case 'block': return `A frame block at byte ${nf(i.at)} is damaged.`;
    case 'lacing': return `The frame sizes inside the block at byte ${nf(i.at)} do not add up to the block's size.`;
    case 'laced-block': return `A block of several frames is over ${MiB(i.limit)}; this page reads at most that much of one.`;
    case 'samples': return `The tracks to carry have more than ${nf(i.limit)} frames in all; this page stops there so the tab does not run out of memory.`;
    case 'frame': return `A frame is over ${nf(i.limit)} bytes, more than an MP4 can describe.`;
    case 'subtitle-bytes': return `The text subtitles to carry are over ${MiB(i.limit)}.`;
    case 'compact': return `The compact MP4 would be over ${MiB(i.limit)}, the most this page copies into memory; the other layout keeps the frames in the original file and has no such limit.`;
    case 'nothing-to-carry': return 'None of the tracks in this file can go into an MP4 on this page (see the table).';
    case 'unreadable': return 'The browser could not read the file (it may have been moved or changed).';
    default: return `This file could not be converted (${e.code}).`;
  }
}
// the reason a track stays out (the table's last column)
export function explainRow(row) {
  if (row.carry) return '';
  switch (row.why) {
    case 'compressed': return 'Its frames are stored with Matroska compression, which MP4 has no place for.';
    case 'no-size': return 'The track does not say its picture size.';
    case 'no-config': return 'The track lacks the codec setup MP4 needs.';
    case 'no-frame': return 'The first frame could not be read to describe it.';
    case 'substreams': return 'It has several E-AC-3 substreams; this page writes one.';
    case 'not-yet': return 'MP4 can hold it, but this page does not write it.';
    case 'no-mp4': return 'MP4 has no common way to hold this codec.';
    case 'styled-text': return 'ASS/SSA styles and positions have no place in MP4 text subtitles.';
    case 'picture-subtitles': return 'Picture subtitles (PGS, VobSub, DVB) have no common place in MP4.';
    case 'kind': return 'Not audio, video or subtitles.';
    default: return 'Not carried.';
  }
}
