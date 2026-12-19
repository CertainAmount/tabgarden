// Matroska files written element by element for tests/mkv-head.mjs, from RFC 8794 and RFC 9559, apart from
// research/mkv-head/engine/mkv-head.js (no code shared with the engine): the layouts ffmpeg does not write. A PCM audio track (any bytes
// play) and a text subtitle track, so ffprobe can read every packet; Clusters with Position, PrevSize and CRC-32; Cues
// before or after the Clusters with CueRelativePosition and CueCodecState; a second SeekHead after the Clusters naming
// them (9559 6.3); Chapters before or after the Clusters, nested, hidden, in several languages and editions; Attachments
// and Tags after the Clusters; a Segment and Clusters of unknown size (a live recording).
import { E, u8, cat, idOf, sizeOf, elem, uint, str, master, voidOf } from './mkv-build.mjs';

export const X = {
  ...E, Audio: 0xE1, SamplingFrequency: 0xB5, Channels: 0x9F, BitDepth: 0x6264, Position: 0xA7, PrevSize: 0xAB,
  Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueTrack: 0xF7, CueClusterPosition: 0xF1,
  CueRelativePosition: 0xF0, CueCodecState: 0xEA, Chapters: 0x1043A770, EditionEntry: 0x45B9, EditionUID: 0x45BC,
  EditionFlagDefault: 0x45DB, EditionFlagOrdered: 0x45DD, ChapterAtom: 0xB6, ChapterUID: 0x73C4, ChapterStringUID: 0x5654,
  ChapterTimeStart: 0x91, ChapterTimeEnd: 0x92, ChapterFlagHidden: 0x98, ChapterSegmentUUID: 0x6E67, ChapterDisplay: 0x80,
  ChapString: 0x85, ChapLanguage: 0x437C, ChapLanguageBCP47: 0x437D, ChapCountry: 0x437E, Attachments: 0x1941A469,
  AttachedFile: 0x61A7, FileName: 0x466E, FileMediaType: 0x4660, FileData: 0x465C, FileUID: 0x46AE,
};
// a float element of 8 bytes (big-endian IEEE 754)
const float8 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return elem(id, b); };
const u64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v)); return elem(id, b); };
// deterministic bytes (a linear congruential sequence)
export function bytesOf(seed, n) { const o = new Uint8Array(n); let x = seed >>> 0; for (let i = 0; i < n; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; o[i] = x >>> 24; } return o; }

// one chapter atom from { uid, start, end, hidden, names: [{ name, langs, bcp47, country }], chapters, stringUid, linked, crc }
export function atomOf(a) {
  const k = [u64(X.ChapterUID, a.uid)];
  if (a.stringUid) k.push(str(X.ChapterStringUID, a.stringUid));
  k.push(uint(X.ChapterTimeStart, a.start));
  if (a.end !== undefined && a.end !== null) k.push(uint(X.ChapterTimeEnd, a.end));
  if (a.hidden !== undefined) k.push(uint(X.ChapterFlagHidden, a.hidden));
  if (a.linked) k.push(elem(X.ChapterSegmentUUID, bytesOf(7, 16)));
  for (const n of a.names || []) {
    const d = [];
    if (n.name !== undefined) d.push(str(X.ChapString, n.name));
    for (const l of n.langs || []) d.push(str(X.ChapLanguage, l));
    for (const l of n.bcp47 || []) d.push(str(X.ChapLanguageBCP47, l));
    if (n.country) d.push(str(X.ChapCountry, n.country));
    k.push(master(X.ChapterDisplay, d));
  }
  for (const c of a.chapters || []) k.push(atomOf(c));
  return master(X.ChapterAtom, k, { crc: !!a.crc });
}
export function chaptersOf(editions, { crc = false, voidIn = 0 } = {}) {
  return master(X.Chapters, [...editions.map((e) => master(X.EditionEntry, [
    ...(e.uid ? [u64(X.EditionUID, e.uid)] : []), ...(e.default !== undefined ? [uint(X.EditionFlagDefault, e.default)] : []),
    ...(e.ordered !== undefined ? [uint(X.EditionFlagOrdered, e.ordered)] : []), ...e.chapters.map(atomOf)], { crc: !!e.crc })), ...(voidIn ? [voidOf(voidIn)] : [])], { crc });
}
// the chapters as research/mkv-head/check.py gives them
export function expectOf(editions) {
  const a = (c) => ({ uid: String(BigInt(c.uid)), start: c.start, end: c.end ?? null, hidden: c.hidden || 0, names: (c.names || []).map((n) => ({ name: n.name ?? null, languages: n.langs || [], bcp47: n.bcp47 || [], other: n.country ? ['0x437e'] : [] })), chapters: (c.chapters || []).map(a), other: [...(c.stringUid ? ['0x5654'] : []), ...(c.linked ? ['0x6e67'] : [])] });
  return editions.map((e) => ({ uid: e.uid ? String(BigInt(e.uid)) : null, default: e.default || 0, ordered: e.ordered || 0, chapters: e.chapters.map(a) }));
}

const SAMPLE = 1600; // bytes of one block: 100 ms of 8 kHz 16-bit mono PCM
// A file. o: { clusters (n), blocks (per Cluster), position, prevSize, clusterCrc, crc (top-level CRC-32), cues: 'front' |
// 'back' | null, relative (CueRelativePosition to the 3rd block), codecState, chapters: editions | null, chaptersAt:
// 'head' | 'after', chaptersCrc, chaptersVoid (Void after Chapters), seekVoid (Void after the SeekHead), seek2 (a
// second SeekHead after the Clusters, naming them), attachAt: 'head' | 'tail' | null, tagsAt: 'head' | 'tail' | null,
// subtitles, unknown (Segment and Clusters of unknown size; no Cues), unknownSeg (the Segment only), chaptersRaw (the bytes of a Chapters element), noSeek (no SeekHead), trackName, positionLen }
export function buildFile(o = {}) {
  const nC = o.clusters ?? 6, nB = o.blocks ?? 10;
  const audio = master(X.TrackEntry, [uint(X.TrackNumber, 1), uint(X.TrackUID, 11), uint(X.TrackType, 2), str(X.CodecID, 'A_PCM/INT/LIT'),
    ...(o.trackName !== undefined ? [str(X.Name, o.trackName)] : []), uint(X.FlagLacing, 0), master(X.Audio, [float8(X.SamplingFrequency, 8000), uint(X.Channels, 1), uint(X.BitDepth, 16)])], { crc: !!o.crc });
  const sub = master(X.TrackEntry, [uint(X.TrackNumber, 2), uint(X.TrackUID, 12), uint(X.TrackType, 0x11), str(X.CodecID, 'S_TEXT/UTF8'), str(X.Language, 'kor'), uint(X.FlagLacing, 0)]);
  const tracks = master(X.Tracks, [audio, ...(o.subtitles ? [sub] : [])], { crc: !!o.crc });
  const info = master(X.Info, [uint(X.TimestampScale, 1000000), str(X.MuxingApp, 'mkv-head-build'), str(X.WritingApp, 'mkv-head-build'), float8(0x4489, nC * 1000)], { crc: !!o.crc });
  const chapters = o.chaptersRaw || (o.chapters ? chaptersOf(o.chapters, { crc: !!o.chaptersCrc }) : null);
  const chVoid = o.chaptersVoid ? voidOf(o.chaptersVoid) : null;
  const attach = o.attachAt ? master(X.Attachments, [master(X.AttachedFile, [str(X.FileName, 'note.txt'), str(X.FileMediaType, 'text/plain'), elem(X.FileData, new TextEncoder().encode('attachment body\n'.repeat(20))), uint(X.FileUID, 77)])], { crc: !!o.crc }) : null;
  const tags = o.tagsAt ? master(X.Tags, [elem(0x7373, cat(master(0x63C0, [uint(0x63C4, 1001)]), elem(0x67C8, cat(str(0x45A3, 'TITLE'), str(0x4487, 'tagged chapter')))))], { crc: !!o.crc }) : null;
  const posLen = o.positionLen || 8;

  // Clusters from their positions (pos: Segment Position of each; prev: sizes)
  const clusterOf = (i, pos, prevSize) => {
    const k = [uint(X.Timestamp, i * 1000)];
    if (o.position) { const b = new Uint8Array(posLen); let v = BigInt(pos); for (let j = posLen - 1; j >= 0; j--) { b[j] = Number(v & 255n); v >>= 8n; } k.push(elem(X.Position, b)); }
    if (o.prevSize && i > 0) k.push(u64(X.PrevSize, prevSize));
    for (let j = 0; j < nB; j++) {
      k.push(elem(X.SimpleBlock, cat(u8(0x81, ((j * 100) >> 8) & 255, (j * 100) & 255, 0x80), bytesOf(i * 1000 + j + 1, SAMPLE))));
      if (o.subtitles && j === 2) k.push(elem(X.SimpleBlock, cat(u8(0x82, 0, 200, 0x80), new TextEncoder().encode(`line ${i} 자막`))));
    }
    if (o.unknown) return cat(idOf(X.Cluster), sizeOf(-1, 8), ...k);
    return master(X.Cluster, k, { crc: !!o.clusterCrc });
  };
  const cuesOf = (cpos, rels) => master(X.Cues, cpos.map((p, i) => master(X.CuePoint, [uint(X.CueTime, i * 1000), master(X.CueTrackPositions, [uint(X.CueTrack, 1), u64(X.CueClusterPosition, p),
    ...(o.relative ? [u64(X.CueRelativePosition, rels[i].rel)] : []), ...(o.codecState ? [u64(X.CueCodecState, p + rels[i].codec)] : [])])])), { crc: !!o.crc });
  const seekOf = (list, withCrc) => master(X.SeekHead, list.map(([id, p]) => master(X.Seek, [elem(X.SeekID, idOf(id)), u64(X.SeekPosition, p ?? 0)])), { crc: withCrc });

  // two passes: lay out with zero positions (every position is 8 bytes, so sizes do not change), then with the real ones
  const lay = (pos) => {
    const clusters = []; let prev = 0;
    for (let i = 0; i < nC; i++) { const c = clusterOf(i, pos.clusters ? pos.clusters[i] : 0, prev); clusters.push(c); prev = c.length; }
    // the 3rd block's offset from the start of the Cluster's data, and a point inside the Cluster (CueCodecState)
    const rels = [];
    clusters.forEach((c, i) => {
      // walk the Cluster: header (4-byte ID, 8-byte size for unknown; master() uses the shortest size), then children
      const idl = 4, sz = c[idl]; let sl = 1; while (sl <= 8 && !(sz & (0x80 >> (sl - 1)))) sl++;
      let p = idl + sl, k = 0, blockStart = null;
      while (p < c.length) {
        const id = c[p] === 0xA3 ? 0xA3 : null; const idLen = c[p] >= 0x80 ? 1 : c[p] >= 0x40 ? 2 : c[p] >= 0x20 ? 3 : 4;
        const s0 = c[p + idLen]; let l = 1; while (l <= 8 && !(s0 & (0x80 >> (l - 1)))) l++;
        let v = s0 & (0xFF >> l); for (let j = 1; j < l; j++) v = v * 256 + c[p + idLen + j];
        if (id === 0xA3) { k++; if (k === 3) blockStart = p - (idl + sl); }
        p += idLen + l + v;
      }
      rels[i] = { rel: blockStart, codec: idl + sl + blockStart }; // (CueCodecState: the first byte of the 3rd block)
    });
    const cues = o.cues ? cuesOf(pos.clusters || clusters.map(() => 0), rels) : null;
    const seek2 = o.seek2 ? seekOf(clusters.map((_, i) => [X.Cluster, pos.clusters ? pos.clusters[i] : 0]), !!o.crc) : null;
    const order = [];
    const put = (name, b) => { if (b) order.push([name, b]); };
    // first SeekHead: every top-level element but the Clusters (those are in seek2 when asked)
    const firstList = (P) => [[X.Info, P.info], [X.Tracks, P.tracks], ...(chapters ? [[X.Chapters, P.chapters]] : []), ...(cues ? [[X.Cues, P.cues]] : []), ...(attach ? [[X.Attachments, P.attach]] : []), ...(tags ? [[X.Tags, P.tags]] : []), ...(seek2 ? [[X.SeekHead, P.seek2]] : [])];
    const seek1 = o.noSeek ? null : seekOf(firstList(pos), !!o.crc);
    put('seek1', seek1); put('seekVoid', o.seekVoid ? voidOf(o.seekVoid) : null);
    put('info', info); put('tracks', tracks);
    if (o.chaptersAt !== 'after') { put('chapters', chapters); put('chVoid', chVoid); }
    if (o.attachAt === 'head') put('attach', attach);
    if (o.tagsAt === 'head') put('tags', tags);
    if (o.cues === 'front') put('cues', cues);
    clusters.forEach((c, i) => put('cluster' + i, c));
    if (o.cues === 'back') put('cues', cues);
    if (o.chaptersAt === 'after') { put('chapters', chapters); put('chVoid', chVoid); }
    if (o.attachAt === 'tail') put('attach', attach);
    if (o.tagsAt === 'tail') put('tags', tags);
    put('seek2', seek2);
    const P = { clusters: [] }; let p = 0;
    for (const [n, b] of order) { if (n.startsWith('cluster')) P.clusters.push(p); else P[n] = p; p += b.length; }
    return { order, P };
  };
  const first = lay({});
  const second = lay(first.P);
  const third = lay(second.P); // (Cluster Position values are now final too)
  for (const k of Object.keys(third.P)) if (JSON.stringify(third.P[k]) !== JSON.stringify(second.P[k])) throw new Error('layout moved: ' + k);
  const body = cat(...third.order.map((x) => x[1]));
  const head = master(X.EBML, [uint(X.EBMLVersion, 1), uint(X.EBMLReadVersion, 1), uint(X.EBMLMaxIDLength, 4), uint(X.EBMLMaxSizeLength, 8), str(X.DocType, o.docType || 'matroska'), uint(X.DocTypeVersion, 4), uint(X.DocTypeReadVersion, 2)]);
  const seg = o.unknown || o.unknownSeg ? cat(idOf(X.Segment), sizeOf(-1, 8), body) : elem(X.Segment, body, 8);
  return { bytes: cat(head, seg), positions: third.P };
}
