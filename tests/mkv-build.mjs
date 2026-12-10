// Small Matroska files written element by element for the tests of the MKV track header tool (tests/mkv-tracks.mjs,
// tests/hostile-seeds/mkv-default-track.mjs, the samples of the browser test). Written here from RFC 8794 and RFC 9559,
// apart from src/mkv-tracks.js, so a fault of the engine's writer is not copied into the files it is tested on. The media
// in them is a few made-up blocks: what ffmpeg would play is tested on files ffmpeg makes (research/mkv-default-track/).
import zlib from 'node:zlib';

export const E = {
  EBML: 0x1A45DFA3, EBMLVersion: 0x4286, EBMLReadVersion: 0x42F7, EBMLMaxIDLength: 0x42F2, EBMLMaxSizeLength: 0x42F3,
  DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
  Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimestampScale: 0x2AD7B1, MuxingApp: 0x4D80, WritingApp: 0x5741,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83, CodecID: 0x86,
  FlagDefault: 0x88, FlagForced: 0x55AA, FlagEnabled: 0xB9, FlagLacing: 0x9C, Name: 0x536E, Language: 0x22B59C, LanguageBCP47: 0x22B59D,
  Cluster: 0x1F43B675, Timestamp: 0xE7, SimpleBlock: 0xA3, Void: 0xEC, CRC32: 0xBF, Tags: 0x1254C367,
};
export const u8 = (...a) => Uint8Array.from(a.flat());
export function cat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
export function idOf(id) { const o = []; for (let v = id; v > 0; v = Math.floor(v / 256)) o.unshift(v % 256); return u8(o); }
// a size in `len` bytes (the shortest when 0); -1: unknown (every value bit set)
export function sizeOf(n, len = 0) {
  if (n === -1) { const l = len || 1, o = new Uint8Array(l).fill(0xFF); o[0] = (0x80 >> (l - 1)) | ((1 << (8 - l)) - 1); return o; }
  if (!len) { len = 1; while (n >= 2 ** (7 * len) - 1) len++; }
  const o = new Uint8Array(len); let v = n;
  for (let i = len - 1; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); }
  o[0] |= 0x80 >> (len - 1);
  return o;
}
export const elem = (id, data, len = 0) => cat(idOf(id), sizeOf(data.length, len), data);
export const uint = (id, v, len = 0) => { const o = []; let x = v; do { o.unshift(x % 256); x = Math.floor(x / 256); } while (x > 0); while (o.length < len) o.unshift(0); return elem(id, u8(o)); };
export const str = (id, s) => elem(id, new TextEncoder().encode(s));
// the CRC-32 element of the bytes after it (node:zlib, not the engine's table)
export const crcOf = (data) => { const v = zlib.crc32(data) >>> 0, o = new Uint8Array(6); o[0] = 0xBF; o[1] = 0x84; new DataView(o.buffer).setUint32(2, v, true); return o; };
export const master = (id, kids, { crc = false, len = 0 } = {}) => { const data = cat(...kids); return elem(id, crc ? cat(crcOf(data), data) : data, len); };
export const voidOf = (total) => { for (let l = 1; l <= 8; l++) { const d = total - 1 - l; if (d >= 0 && d < 2 ** (7 * l) - 1) return cat(u8(0xEC), sizeOf(d, l), new Uint8Array(d)); } throw new Error('void ' + total); };

// a TrackEntry; t: { number, type (1 video, 2 audio, 0x11 subtitle), codec, flagDefault, flagForced, language, bcp47, name,
// lacing, enabled, extra: [bytes], voidIn: n } (undefined: not written; flags written only when given)
export function trackEntry(t, { crc = false, len = 0 } = {}) {
  const k = [uint(E.TrackNumber, t.number), uint(E.TrackUID, t.uid || 1000 + t.number), uint(E.TrackType, t.type), str(E.CodecID, t.codec || ({ 1: 'V_UNCOMPRESSED', 2: 'A_PCM/INT/LIT', 0x11: 'S_TEXT/UTF8' }[t.type] || 'X'))];
  if (t.enabled !== undefined) k.push(uint(E.FlagEnabled, t.enabled));
  if (t.flagDefault !== undefined) k.push(uint(E.FlagDefault, t.flagDefault));
  if (t.flagForced !== undefined) k.push(uint(E.FlagForced, t.flagForced));
  if (t.lacing !== undefined) k.push(uint(E.FlagLacing, t.lacing));
  if (t.language !== undefined) k.push(str(E.Language, t.language));
  if (t.bcp47 !== undefined) k.push(str(E.LanguageBCP47, t.bcp47));
  if (t.name !== undefined) k.push(typeof t.name === 'string' ? str(E.Name, t.name) : elem(E.Name, t.name));
  for (const x of t.extra || []) k.push(x);
  if (t.voidIn) k.push(voidOf(t.voidIn));
  return master(E.TrackEntry, k, { crc, len });
}
const block = (track, ts) => elem(E.SimpleBlock, u8(0x80 | track, (ts >> 8) & 255, ts & 255, 0x80, 1, 2, 3, 4, 5, 6, 7, 8));

// A Matroska file: EBML header, a Segment with SeekHead, Info, Tracks (o.tracksVoid bytes of Void after it), the
// clusters, and Tags; options: docType, crc (CRC-32 in the top-level elements), entryCrc, entryLen (size field length of
// the entries), tracksAfter (Tracks after the clusters, found through the SeekHead), noSeekTracks (no Seek entry for it),
// segmentUnknown, clusterUnknown (the last Cluster of unknown size: a live recording), clusters, trailing (bytes after the
// Segment), seekVoid (Void after the SeekHead), tracks (TrackEntry fields as trackEntry takes them), before (elements
// put before Tracks), tracksRaw (bytes in place of the Tracks element), headVoid (a Void of that many bytes in the EBML
// header), title (a Title in Info: text or bytes), infoVoidIn (a Void inside Info), infoVoid (a Void after Info), infoRaw
export function mkv(o = {}) {
  const tracks = o.tracks || [
    { number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', language: 'und' },
    { number: 2, type: 2, codec: 'A_AAC', language: 'eng', name: 'Main' },
    { number: 3, type: 2, codec: 'A_AAC', language: 'fre', name: 'Comment', flagDefault: 0 },
    { number: 4, type: 0x11, codec: 'S_TEXT/UTF8', language: 'eng', name: 'Full' },
    { number: 5, type: 0x11, codec: 'S_TEXT/UTF8', language: 'spa', name: 'Signs', flagDefault: 0, flagForced: 1 },
  ];
  const head = master(E.EBML, [uint(E.EBMLVersion, 1), uint(E.EBMLReadVersion, 1), uint(E.EBMLMaxIDLength, 4), uint(E.EBMLMaxSizeLength, o.maxSize || 8), str(E.DocType, o.docType || 'matroska'), uint(E.DocTypeVersion, 4), uint(E.DocTypeReadVersion, 2), ...(o.headVoid ? [voidOf(o.headVoid)] : [])]);
  const info = o.infoRaw || master(E.Info, [uint(E.TimestampScale, 1000000), ...(o.title !== undefined ? [typeof o.title === 'string' ? str(0x7BA9, o.title) : elem(0x7BA9, o.title)] : []), str(E.MuxingApp, 'test'), str(E.WritingApp, 'test'), ...(o.infoVoidIn ? [voidOf(o.infoVoidIn)] : [])], { crc: o.crc });
  const infoAfter = o.infoVoid ? voidOf(o.infoVoid) : new Uint8Array(0);
  const tr = o.tracksRaw || master(E.Tracks, tracks.map((t) => trackEntry(t, { crc: o.entryCrc, len: o.entryLen || 0 })), { crc: o.crc });
  const nClusters = o.clusters ?? 2;
  const clusters = Array.from({ length: nClusters }, (_, i) => {
    const kids = [uint(E.Timestamp, i * 1000), ...tracks.filter((t) => t.type === 1 || t.type === 2).map((t) => block(t.number, 0))];
    const last = i === nClusters - 1 && o.clusterUnknown;
    return last ? cat(idOf(E.Cluster), sizeOf(-1, 8), ...kids) : master(E.Cluster, kids);
  });
  const tags = master(E.Tags, [elem(0x7373, elem(0x67C8, cat(str(0x45A3, 'TITLE'), str(0x4487, 'test'))))]);
  const after = o.tracksVoid ? voidOf(o.tracksVoid) : new Uint8Array(0);
  const before = o.before || [];
  // the SeekHead with 8-byte positions (its size does not depend on them), laid out twice
  const seek = (pos) => master(E.SeekHead, [
    master(E.Seek, [elem(E.SeekID, idOf(E.Info)), uint(E.SeekPosition, pos.info, 8)]),
    ...(o.noSeekTracks ? [] : [master(E.Seek, [elem(E.SeekID, idOf(E.Tracks)), uint(E.SeekPosition, pos.tracks, 8)])]),
    ...(o.seekTracksAt !== undefined ? [master(E.Seek, [elem(E.SeekID, idOf(E.Tracks)), uint(E.SeekPosition, o.seekTracksAt, 8)])] : []),
  ], { crc: o.crc });
  const seekVoid = o.seekVoid ? voidOf(o.seekVoid) : new Uint8Array(0);
  // (an unknown-size Cluster runs to the end of the Segment: it is the last element)
  const known = o.clusterUnknown ? clusters.slice(0, -1) : clusters, open = o.clusterUnknown ? clusters.slice(-1) : [tags];
  const order = (sh) => (o.tracksAfter
    ? [sh, seekVoid, info, infoAfter, ...before, ...known, tr, after, ...open]
    : [sh, seekVoid, info, infoAfter, ...before, tr, after, ...known, ...open]);
  const sh0 = seek({ info: 0, tracks: 0 });
  const parts0 = order(sh0);
  const at = (x) => { let n = 0; for (const p of parts0) { if (p === x) return n; n += p.length; } throw new Error('not laid out'); };
  const sh = seek({ info: at(info), tracks: at(tr) });
  const body = cat(...order(sh));
  const seg = o.segmentUnknown || o.clusterUnknown ? cat(idOf(E.Segment), sizeOf(-1, 8), body) : elem(E.Segment, body, 8);
  return cat(head, seg, new Uint8Array(o.trailing || 0));
}
