// Matroska (MKV, MKA, MKS, WebM) track headers: read the Tracks element of a file and write a changed one in its own
// place, so the audio, video and subtitles are not rewritten (no remux). Element IDs, types and defaults from RFC 8794
// (EBML) and RFC 9559 (Matroska); no other program's code was read for it.
//
//   readMkv(file, { signal })     the tracks of a file (a Blob or File: only its first elements, the SeekHead and the
//                                 Tracks element are read, in slices), or MkvError with a code
//   planEdit(model, edits, { title })  the bytes to write for the changes (Map track number -> { default, forced,
//                                 language, bcp47, name }; title: a new file title, null to take it out, undefined to
//                                 leave it), all inside the Tracks element and the Void elements right after it, and
//                                 inside the Info element (the file's title) and the Void elements right after that;
//                                 MkvError 'room' / 'title-room' when the new element does not fit there (nothing is
//                                 moved)
//   patchedBlob(file, plan)       the edited file as a Blob of the plan's bytes and slices of the original (not read)
//   writePlan(writable, plan)     the plan's writes through a FileSystemWritableFileStream (the original file's handle)
//   sameLanguage(code, tag), languageMatches(track, typed)   two language codes compared (jpn and ja are one language), and a
//                                 track's language (its LanguageBCP47 when it has one) against a typed code
//   exampleMkv()                  a small playable file to try the page with, made here (nothing is fetched)
//   expectedTracks(model, edits)  the tracks as they must read after the edit; checkTracks(model2, expected, title) the
//                                 differences found when the written file is read again (and its title, when given)
//
// Nothing is ever moved: a change that needs more room than the Tracks element and the Void after it have is refused
// with the sizes (a moved Tracks element is read through the SeekHead, and how players other than ffmpeg take that was
// not measured).

export const ID = {
  EBML: 0x1A45DFA3, DocType: 0x4282, EBMLMaxIDLength: 0x42F2, EBMLMaxSizeLength: 0x42F3,
  Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, Title: 0x7BA9, TimestampScale: 0x2AD7B1, Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackType: 0x83,
  FlagEnabled: 0xB9, FlagDefault: 0x88, FlagForced: 0x55AA, Name: 0x536E, Language: 0x22B59C, LanguageBCP47: 0x22B59D,
  CodecID: 0x86, Cluster: 0x1F43B675, Cues: 0x1C53BB6B, Void: 0xEC, CRC32: 0xBF,
  Attachments: 0x1941A469, Chapters: 0x1043A770, Tags: 0x1254C367,
};
// the children of a Segment (RFC 9559 section 5.1)
const TOP = new Set([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Attachments, ID.Chapters, ID.Tags, ID.Void, ID.CRC32]);
const UNKNOWN = -1;

// What this reader takes. Each is said with its number when a file is over it (src/tools/mkv-default-track.js).
export const LIMITS = {
  head: 4096,            // bytes of the EBML header (the first element of the file)
  topElements: 4096,     // top-level elements walked over to find the track header
  seekHead: 1048576,     // bytes of one SeekHead (the index of the top-level elements), read whole
  tracks: 4194304,       // bytes of the Tracks element (the track header), read whole
  trackEntries: 1000,    // tracks in the track header
  info: 1048576,         // bytes of the Info element (the segment information, which holds the file's title), read whole
};
// bytes after the Tracks element read with it (the start of the Void there, which a longer Tracks writes over)
const HELD_AFTER = 65536;

export class MkvError extends Error {
  constructor(code, info = {}) { super(code); this.name = 'MkvError'; this.code = code; this.info = info; }
}
export class MkvStop extends Error { constructor() { super('stopped'); this.name = 'MkvStop'; } }

// ---------- EBML numbers ----------
function vlen(b0) { for (let i = 0; i < 8; i++) if (b0 & (0x80 >> i)) return i + 1; return 0; }
function readId(buf, off) {
  const n = vlen(buf[off]);
  if (n === 0 || n > 4 || off + n > buf.length) return null;
  let v = 0; for (let i = 0; i < n; i++) v = v * 256 + buf[off + i];
  return { id: v, len: n };
}
function readSize(buf, off) {
  const n = vlen(buf[off]);
  if (n === 0 || off + n > buf.length) return null;
  let v = buf[off] & (0xFF >> n), allOnes = v === (0xFF >> n);
  for (let i = 1; i < n; i++) { v = v * 256 + buf[off + i]; if (buf[off + i] !== 0xFF) allOnes = false; }
  if (allOnes) return { size: UNKNOWN, len: n };
  if (v > Number.MAX_SAFE_INTEGER) return null;
  return { size: v, len: n };
}
function idBytes(id) { const o = []; let v = id; while (v > 0) { o.unshift(v & 0xFF); v = Math.floor(v / 256); } return o; }
// a size written in len bytes (the shortest when len is not given); null when it does not fit (the value with every bit
// set means "unknown" and is not used for a size)
function sizeBytes(size, len) {
  if (!len) { len = 1; while (len < 8 && size >= 2 ** (7 * len) - 1) len++; }
  if (len > 8 || size >= 2 ** (7 * len) - 1) return null;
  const o = new Array(len); let v = size;
  for (let i = len - 1; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); }
  o[0] |= 0x80 >> (len - 1); return o;
}
// (an empty element holds its default, RFC 8794 section 6.1: a FlagDefault of no bytes is 1, not 0)
const uintOr = (buf, dflt) => (buf.length ? readUint(buf) : dflt);
function readUint(buf) { let v = 0; for (const b of buf) v = v * 256 + b; return v; }
function cat(parts) { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
function el(id, data, sizeLen, maxLen = 8) {
  const s = sizeBytes(data.length, sizeLen && sizeLen <= maxLen ? sizeLen : 0);
  if (!s || s.length > maxLen) return null;
  return cat([Uint8Array.from(idBytes(id)), Uint8Array.from(s), data]);
}
// a Void element of exactly `total` bytes (2 or more): its ID, its size, then the bytes that are there (not written)
function voidHeader(total, maxLen = 8) {
  for (let len = 1; len <= maxLen; len++) { const d = total - 1 - len; if (d >= 0 && d < 2 ** (7 * len) - 1) return Uint8Array.from([0xEC, ...sizeBytes(d, len)]); }
  return null;
}
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
// the CRC-32 element of a parent's other children (RFC 8794 11.3.1: little-endian, first child)
function crcEl(data) { const v = crc32(data); return Uint8Array.from([0xBF, 0x84, v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]); }

// the children of a master element held in memory
function children(buf, start, end) {
  const out = [];
  let p = start;
  while (p < end) {
    const i = readId(buf, p); if (!i) throw new MkvError('structure', { what: 'element' });
    const s = readSize(buf, p + i.len); if (!s) throw new MkvError('structure', { what: 'element' });
    if (s.size === UNKNOWN) throw new MkvError('structure', { what: 'unknown-inside' });
    const ds = p + i.len + s.len, de = ds + s.size;
    if (de > end) throw new MkvError('structure', { what: 'overrun' });
    out.push({ id: i.id, start: p, ds, de, sizeLen: s.len });
    p = de;
  }
  return out;
}

// ---------- reading ----------
// read(pos, len) over a Blob, counting the bytes read; a Stop (signal) ends it at the next read
function reader(file, signal, count) {
  return async (pos, len) => {
    if (signal && signal.aborted) throw new MkvStop();
    let u;
    try { u = new Uint8Array(await file.slice(pos, pos + len).arrayBuffer()); } catch (e) { if (signal && signal.aborted) throw new MkvStop(); throw new MkvError('unreadable', { detail: String(e && e.message) }); }
    count.bytes += u.length; count.reads++;
    return u;
  };
}
async function header(read, pos, fileSize) {
  if (pos >= fileSize) return null;
  const b = await read(pos, Math.min(12, fileSize - pos));
  const i = readId(b, 0); if (!i) return null;
  const s = readSize(b, i.len); if (!s) return null;
  return { id: i.id, start: pos, ds: pos + i.len + s.len, size: s.size, sizeLen: s.len, idLen: i.len, de: s.size === UNKNOWN ? UNKNOWN : pos + i.len + s.len + s.size };
}
async function readSeekHead(read, sh, segDs) {
  if (sh.size === UNKNOWN) throw new MkvError('structure', { what: 'seekhead' });
  if (sh.de - sh.start > LIMITS.seekHead) throw new MkvError('seekhead', { limit: LIMITS.seekHead, got: sh.de - sh.start });
  const b = await read(sh.start, sh.de - sh.start);
  const kids = children(b, sh.ds - sh.start, b.length);
  const entries = [];
  for (const k of kids) if (k.id === ID.Seek) {
    let id = null, pos = null;
    for (const c of children(b, k.ds, k.de)) {
      if (c.id === ID.SeekID) id = readUint(b.subarray(c.ds, c.de));
      if (c.id === ID.SeekPosition) pos = readUint(b.subarray(c.ds, c.de));
    }
    if (id !== null && pos !== null) entries.push({ id, at: segDs + pos });
  }
  return entries;
}

const SHOWN = new Set([ID.FlagDefault, ID.FlagForced, ID.Language, ID.LanguageBCP47, ID.Name]); // the values of the page's table
export const KIND = { 1: 'video', 2: 'audio', 3: 'complex', 0x10: 'logo', 0x11: 'subtitle', 0x12: 'buttons', 0x20: 'control', 0x21: 'metadata' };
const td = new TextDecoder('utf-8', { fatal: false });
// (a string ends at its first NUL byte, and what follows it is ignored: RFC 8794 section 13)
const text = (v) => { const n = v.indexOf(0); return td.decode(n < 0 ? v : v.subarray(0, n)); };
// whether a master element's CRC-32 (its first child) matches the bytes after it; true when it has none
const crcHolds = (buf, kids, end) => { const c = kids[0]; if (!c || c.id !== ID.CRC32 || c.de - c.ds !== 4) return true; const v = crcEl(buf.subarray(c.de, end)); return [2, 3, 4, 5].every((i) => v[i] === buf[c.ds + i - 2]); };

// The tracks of a Matroska file. Reads the EBML header, the Segment's top-level elements up to the first Cluster (or
// further when the track header is not before it and no SeekHead points to it), every SeekHead, then the Tracks element
// and the Void elements right after it. A file that cannot be changed in place safely is refused with a code.
export async function readMkv(file, { signal = null } = {}) {
  const fileSize = file.size, count = { bytes: 0, reads: 0 }, read = reader(file, signal, count);
  if (!fileSize) throw new MkvError('empty');
  const h = await header(read, 0, fileSize);
  if (!h || h.id !== ID.EBML || h.size === UNKNOWN) throw new MkvError('not-mkv');
  if (h.size > LIMITS.head) throw new MkvError('head', { limit: LIMITS.head, got: h.size });
  if (h.de > fileSize) throw new MkvError('not-mkv');
  const hb = await read(h.ds, h.size);
  let docType = '', maxSize = 8;
  let hk;
  try { hk = children(hb, 0, hb.length); } catch { throw new MkvError('not-mkv'); }
  for (const c of hk) {
    const v = hb.subarray(c.ds, c.de);
    if (c.id === ID.DocType) docType = text(v);
    if (c.id === ID.EBMLMaxIDLength && readUint(v) > 4) throw new MkvError('structure', { what: 'id-length' });
    if (c.id === ID.EBMLMaxSizeLength) { maxSize = uintOr(v, 8); if (maxSize > 8) throw new MkvError('structure', { what: 'size-length' }); if (maxSize < 1) throw new MkvError('structure', { what: 'element' }); }
  }
  if (docType !== 'matroska' && docType !== 'webm') throw new MkvError('doctype', { docType: docType.slice(0, 40) });
  const seg = await header(read, h.de, fileSize);
  if (!seg || seg.id !== ID.Segment) throw new MkvError('no-segment');
  const segEnd = seg.size === UNKNOWN ? fileSize : seg.de;
  if (segEnd > fileSize) throw new MkvError('cut', { said: segEnd, is: fileSize });
  if (segEnd < fileSize) throw new MkvError('after-segment', { extra: fileSize - segEnd });

  const tops = [], seekAt = new Set(), seekEntries = [];
  let tracks = null, p = seg.ds, stoppedAt = null, walked = 0;
  const infos = [];
  const takeSeekHead = async (sh) => { if (seekAt.has(sh.start)) return; seekAt.add(sh.start); seekEntries.push(...await readSeekHead(read, sh, seg.ds)); };
  while (p < segEnd) {
    const e = await header(read, p, fileSize);
    if (!e) throw new MkvError('structure', { what: 'top', at: p });
    if (!TOP.has(e.id)) throw new MkvError('structure', { what: 'top-unknown', at: p });
    if (e.id === ID.CRC32 && p === seg.ds) throw new MkvError('segment-crc');
    if (++walked > LIMITS.topElements) throw new MkvError('top', { limit: LIMITS.topElements });
    // the first Cluster: stop when the track header is known (found, or named by a SeekHead read so far)
    if (e.id === ID.Cluster && (tracks || seekEntries.some((x) => x.id === ID.Tracks))) break;
    tops.push(e);
    if (e.size === UNKNOWN) { stoppedAt = p; break; } // (a live recording's Cluster of unknown size: nothing after it can be found by walking)
    if (e.de > segEnd) throw new MkvError('cut', { said: e.de, is: segEnd });
    if (e.id === ID.Tracks) { if (tracks) throw new MkvError('two-tracks'); tracks = e; }
    if (e.id === ID.Info) infos.push(e);
    if (e.id === ID.SeekHead) await takeSeekHead(e);
    p = e.de;
  }
  // a second SeekHead named by the first (each read once)
  for (const s of [...seekEntries]) if (s.id === ID.SeekHead && !seekAt.has(s.at)) {
    const x = await header(read, s.at, fileSize);
    if (x && x.id === ID.SeekHead) await takeSeekHead(x);
  }
  const named = [...new Set(seekEntries.filter((x) => x.id === ID.Tracks).map((x) => x.at))];
  if (named.length > 1 || (tracks && named.length && named[0] !== tracks.start)) throw new MkvError('seek-mismatch');
  let after = false;
  if (!tracks && named.length) {
    const t = await header(read, named[0], fileSize);
    if (!t || t.id !== ID.Tracks) throw new MkvError('seek-mismatch');
    tracks = t; after = true;
  }
  if (!tracks) throw new MkvError('no-tracks', { stopped: stoppedAt !== null });
  if (tracks.size === UNKNOWN) throw new MkvError('structure', { what: 'tracks-unknown' });
  if (tracks.de - tracks.start > LIMITS.tracks) throw new MkvError('tracks', { limit: LIMITS.tracks, got: tracks.de - tracks.start });
  if (tracks.de > segEnd) throw new MkvError('cut', { said: tracks.de, is: segEnd });
  // the room an element has: itself and the Void elements right after it
  const roomEnd = async (e) => {
    let end = e.de;
    for (let q = e.de; q < segEnd;) {
      const known = tops.find((x) => x.start === q);
      const v = known || await header(read, q, fileSize);
      if (!v || v.id !== ID.Void || v.size === UNKNOWN || v.de > segEnd) break;
      if (!known && ++walked > LIMITS.topElements) throw new MkvError('top', { limit: LIMITS.topElements });
      end = v.de; q = v.de;
    }
    return end;
  };
  const slotEnd = await roomEnd(tracks);
  const held = await read(tracks.start, Math.min(slotEnd, tracks.de + HELD_AFTER) - tracks.start);
  const tLen = tracks.de - tracks.start, buf = held.subarray(0, tLen);
  const kids = children(buf, tracks.ds - tracks.start, tLen);
  const entries = kids.filter((k) => k.id === ID.TrackEntry);
  if (entries.length > LIMITS.trackEntries) throw new MkvError('entries', { limit: LIMITS.trackEntries, got: entries.length });
  const list = [], numbers = new Set();
  let crc = kids.length > 0 && kids[0].id === ID.CRC32, crcBad = !crcHolds(buf, kids, tLen);
  for (const k of entries) {
    const f = { number: null, type: null, kind: 'other', codec: '', flagDefault: 1, flagForced: 0, enabled: true, twice: false, language: 'eng', bcp47: null, name: null, written: { default: false, forced: false, language: false } };
    const cs = children(buf, k.ds, k.de);
    if (cs.length && cs[0].id === ID.CRC32) { crc = true; if (!crcHolds(buf, cs, k.de)) crcBad = true; }
    const met = new Set(); // (a value written twice: the last is shown, as ffprobe reads it, though RFC 8794 section 12 would have the first; said on the page)
    for (const c of cs) {
      const v = buf.subarray(c.ds, c.de);
      if (SHOWN.has(c.id)) { if (met.has(c.id)) f.twice = true; met.add(c.id); }
      if (c.id === ID.TrackNumber) f.number = readUint(v);
      else if (c.id === ID.TrackType) { f.type = readUint(v); f.kind = KIND[f.type] || 'other'; }
      else if (c.id === ID.CodecID) f.codec = text(v);
      else if (c.id === ID.FlagDefault) { f.flagDefault = uintOr(v, 1); f.written.default = true; }
      else if (c.id === ID.FlagForced) { f.flagForced = readUint(v); f.written.forced = true; }
      else if (c.id === ID.Language) { f.language = v.length ? text(v) : 'eng'; f.written.language = v.length > 0; }
      else if (c.id === ID.FlagEnabled) f.enabled = uintOr(v, 1) !== 0;
      else if (c.id === ID.LanguageBCP47) f.bcp47 = text(v);
      else if (c.id === ID.Name) f.name = text(v);
    }
    if (!f.number || numbers.has(f.number)) throw new MkvError('structure', { what: 'track-number' });
    numbers.add(f.number);
    list.push(f);
  }
  const inner = { start: tracks.start, idLen: tracks.idLen, sizeLen: tracks.sizeLen, buf, kids, held, slotEnd, maxSize, lastModified: file.lastModified };
  const spare = spareOf(inner, entries, list, slotEnd - tracks.start);

  // the segment information (Info: the file's title). RFC 9559 lets it be written more than once (copies of the same);
  // a title is changed only where there is one Info, found walking or through the SeekHead
  const infoAt = new Map(infos.map((x) => [x.start, x]));
  for (const x of seekEntries) if (x.id === ID.Info && !infoAt.has(x.at)) {
    const e = await header(read, x.at, fileSize);
    if (e && e.id === ID.Info) infoAt.set(e.start, e);
  }
  let title = { state: 'none', value: null, room: { have: 0, now: 0, spare: 0 }, crc: false }, infoInner = null;
  if (infoAt.size > 1) title.state = 'two';
  else if (infoAt.size === 1) {
    const e = [...infoAt.values()][0];
    if (e.size === UNKNOWN) throw new MkvError('structure', { what: 'info-unknown' });
    if (e.de - e.start > LIMITS.info) throw new MkvError('info', { limit: LIMITS.info, got: e.de - e.start });
    if (e.de > segEnd) throw new MkvError('cut', { said: e.de, is: segEnd });
    if (e.start < tracks.start ? e.de > tracks.start : e.start < slotEnd) throw new MkvError('structure', { what: 'info-overlap' });
    const end = Math.min(await roomEnd(e), e.start < tracks.start ? tracks.start : segEnd);
    const iheld = await read(e.start, Math.min(end, e.de + HELD_AFTER) - e.start);
    const ib = iheld.subarray(0, e.de - e.start), ikids = children(ib, e.ds - e.start, ib.length);
    const t = ikids.filter((c) => c.id === ID.Title);
    infoInner = { start: e.start, sizeLen: e.sizeLen, buf: ib, kids: ikids, held: iheld, slotEnd: end, maxSize };
    if (!crcHolds(ib, ikids, ib.length)) crcBad = true;
    title = { state: t.length > 1 ? 'twice' : 'ok', value: t.length ? text(ib.subarray(t[0].ds, t[0].de)) : null, crc: ikids.length > 0 && ikids[0].id === ID.CRC32, room: { have: end - e.start, now: e.de - e.start, spare: 0 } };
    const small = buildInfo(infoInner, null, 3);
    title.room.spare = small ? Math.max(0, title.room.have - small.length) : 0;
    // the longest title (bytes of UTF-8) that fits: tried from the spare bytes less the Title element's ID and size
    // down, a few lengths (a gap of 1 byte fits no Void)
    title.room.max = 0;
    for (let n = Math.max(0, title.room.spare - 3), k = 0; n >= 0 && k < 16; n--, k++) {
      const data = infoData(infoInner, 'x'.repeat(n), 3);
      if (fit((len) => el(ID.Info, data, len, maxSize), title.room.have, maxSize, e.sizeLen)) { title.room.max = n; break; }
    }
  }
  return modelOf(fileSize, docType, list, after, crc || title.crc, crcBad, count, { have: slotEnd - tracks.start, now: tLen, spare }, title, { ...inner, info: infoInner });
}
// what readMkv gives (the page says after, crc, crcBad, room.spare, title and bytesRead under each table)
function modelOf(fileSize, docType, list, after, crc, crcBad, count, room, title, inner) {
  return { size: fileSize, docType, tracks: list, after, crc, crcBad, bytesRead: count.bytes, reads: count.reads, room, title, _: inner };
}

// The bytes by which the name or a code of any one track can grow, whichever track it is: tried on each track in lengths
// alone, with the other tracks as the last level writes them. (The room of the whole header is more, but a track that
// is changed no longer gives the 7 bytes of its own "eng", and a name where there was none takes 3 bytes for its ID and
// size.) 0 when a flag or a language that a track does not store yet would not fit
function spareOf(inner, entries, list, have) {
  const { maxSize } = inner, top = LEVELS.length - 1, all = tracksData({ _: inner }, new Map(), top).length;
  const sizeLen = (n) => { let l = 1; while (l <= maxSize && n >= 2 ** (7 * l) - 1) l++; return l > maxSize ? Infinity : l; };
  const elLen = (id, n) => idBytes(id).length + sizeLen(n) + n;
  // (as fit() below: the size field may be longer, and a Void must hold what is left)
  const fits = (n) => { for (let l = sizeLen(n); l <= maxSize; l++) { const gap = have - 4 - l - n; if (gap === 0 || (gap >= 2 && voidHeader(gap, maxSize))) return true; } return false; };
  let n = Math.max(0, Math.min(have - elLen(ID.Tracks, all), 2 ** (7 * maxSize) - 2));
  for (const [i, k] of entries.entries()) {
    if (!n) return 0;
    const e = entryBytes({ _: inner }, k, null, top, newCounts()), [x] = children(e, 0, e.length), now = children(e, x.ds, x.de), was = children(inner.buf, k.ds, k.de), t = list[i];
    const sum = (kids, id) => kids.reduce((a, c) => a + (c.id === id ? c.de - c.start : 0), 0);
    const ok = (id, len) => fits(all - e.length + elLen(ID.TrackEntry, x.de - x.ds - sum(now, id) + elLen(id, len)));
    for (const [id, len] of [[ID.FlagDefault, 1], [ID.FlagForced, 1], [ID.Language, 3]]) if (elLen(id, len) > sum(was, id) && !ok(id, len)) return 0;
    if (n > 2 && !ok(ID.Language, 6)) n = 2; // (por-br: the longest code is 3 letters longer)
    const long = (s) => enc.encode(s || '').length;
    while (n && !ok(ID.Name, long(t.name) + n)) n--;
    if (t.bcp47 !== null) while (n && !ok(ID.LanguageBCP47, long(t.bcp47) + n)) n--;
  }
  return n;
}

// ---------- the new track header ----------
// TrackEntry children that may be left out when they hold their RFC 9559 default (to make room in place)
const DEFAULTS = new Map([[ID.FlagEnabled, 1], [0x9C, 1] /* FlagLacing */, [0x55EE, 0] /* MaxBlockAdditionID */,
  [0x56BB, 0] /* SeekPreRoll */, [0x56AA, 0] /* CodecDelay */, [ID.FlagDefault, 1], [ID.FlagForced, 0]]);
const enc = new TextEncoder();
function wanted(edit) {
  const want = new Map();
  if ('default' in edit) want.set(ID.FlagDefault, Uint8Array.from([edit.default ? 1 : 0]));
  if ('forced' in edit) want.set(ID.FlagForced, Uint8Array.from([edit.forced ? 1 : 0]));
  if ('language' in edit) want.set(ID.Language, enc.encode(edit.language));
  if ('bcp47' in edit) want.set(ID.LanguageBCP47, edit.bcp47 ? enc.encode(edit.bcp47) : null);
  if ('name' in edit) want.set(ID.Name, edit.name ? enc.encode(edit.name) : null);
  return want;
}
const isEng = (id, bytes) => id === ID.Language && text(bytes) === 'eng';
const isDefault = (id, bytes) => DEFAULTS.has(id) && bytes.length <= 8 && readUint(bytes) === DEFAULTS.get(id);
// How much of the track header is rebuilt, tried in this order until the new one fits its room:
//   0 the changed entries only, each size field at its length
//   1 the changed entries only, their size fields at the shortest
//   2 every entry, Void elements inside the track header dropped, size fields at the shortest
//   3 as 2, and number elements that hold their RFC 9559 default left out (they read the same)
//   4 as 3, and a Language of "eng", its default, left out as well (7 bytes each: in a file with no empty space, what a
//     Default flag that is not stored yet needs)
export const LEVELS = ['', '-shorter-sizes', '-voids-dropped', '-defaults-dropped', '-eng-dropped'];
const INFO_LEVELS = 4; // (the Info element has no Language: levels 0 to 3)
// one TrackEntry: its bytes as they are when it has no change (levels 0 and 1); else rebuilt with its Void children
// dropped and its CRC-32 computed again. counts: what was left out
function entryBytes(model, k, edit, level, counts) {
  const { buf, maxSize } = model._;
  if (!edit && level < 2) return buf.subarray(k.start, k.de);
  const kids = children(buf, k.ds, k.de);
  const holds = (id, v) => (level >= 3 && isDefault(id, v)) || (level >= 4 && isEng(id, v)); // left out: it reads the same
  // (one written twice stays: with one copy gone, the other would be read)
  const once = (id) => kids.filter((c) => c.id === id).length === 1;
  const hadCrc = kids.length && kids[0].id === ID.CRC32;
  const want = edit ? wanted(edit) : new Map(), seen = new Set(), out = [];
  for (const c of kids) {
    if (c.id === ID.Void) { counts.voids += c.de - c.start; continue; }
    if (c.id === ID.CRC32) continue;
    const old = buf.subarray(c.ds, c.de);
    if (want.has(c.id)) {
      if (seen.has(c.id)) { counts.twice++; continue; } // a second copy of an element that occurs once
      seen.add(c.id);
      const v = want.get(c.id);
      if (v === null) continue;
      if (holds(c.id, v)) continue; // (a changed value equal to its default: written by leaving it out)
      out.push(must(el(c.id, v, 0, maxSize)));
    } else if (holds(c.id, old) && once(c.id)) counts.defaults++;
    else out.push(buf.subarray(c.start, c.de));
  }
  for (const [id, v] of want) if (!seen.has(id) && v !== null && !isDefault(id, v) && !(level >= 4 && isEng(id, v))) out.push(must(el(id, v, 0, maxSize))); // (an element left out holds its default)
  let data = cat(out);
  if (hadCrc) data = cat([crcEl(data), data]);
  return must((level === 0 && el(ID.TrackEntry, data, k.sizeLen, maxSize)) || el(ID.TrackEntry, data, 0, maxSize));
}
// an element whose size does not fit the file's longest size field (EBMLMaxSizeLength)
function must(bytes) { if (!bytes) throw new MkvError('internal', { what: 'size' }); return bytes; }
// (voids: bytes of the Void elements inside the header that the new one takes up)
const newCounts = () => ({ defaults: 0, twice: 0, voids: 0 });
// (the element's data is made once for each level; fit() then tries it under size fields of other lengths. Made anew for
// each length, a change on a track header of 4 MiB took 1.1 s of CPU time on every key typed, 2026-12-22)
const build = (model, edits, level) => el(ID.Tracks, tracksData(model, edits, level), 0, model._.maxSize);
function tracksData(model, edits, level, counts = newCounts()) {
  const { buf, kids } = model._;
  const hadCrc = kids.length && kids[0].id === ID.CRC32, out = [];
  for (const k of kids) {
    if (k.id === ID.CRC32) continue;
    if (k.id === ID.Void) { counts.voids += k.de - k.start; continue; }
    if (k.id === ID.TrackEntry) {
      const n = children(buf, k.ds, k.de).find((c) => c.id === ID.TrackNumber);
      out.push(entryBytes(model, k, edits.get(readUint(buf.subarray(n.ds, n.de))), level, counts));
    } else out.push(buf.subarray(k.start, k.de));
  }
  let data = cat(out);
  if (hadCrc) data = cat([crcEl(data), data]);
  return data;
}
// The new Info element with the title changed (title: text, or null to take it out), at the same levels as the track
// header: 0 and 1 keep every other child as it is (size field at its length, then at the shortest), 2 drops the Void
// elements inside it, 3 also leaves out TimestampScale when it holds its RFC 9559 default (1,000,000). Its CRC-32 is
// computed again.
const buildInfo = (info, title, level) => el(ID.Info, infoData(info, title, level), 0, info.maxSize);
function infoData(info, title, level, counts = newCounts()) {
  const { buf, kids, maxSize } = info;
  const hadCrc = kids.length && kids[0].id === ID.CRC32, out = [];
  let put = false;
  const scales = kids.filter((c) => c.id === ID.TimestampScale).length; // (written twice, both stay)
  for (const c of kids) {
    if (c.id === ID.CRC32) continue;
    if (c.id === ID.Void && level >= 2) { counts.voids += c.de - c.start; continue; }
    if (c.id === ID.Title) {
      if (put) { counts.twice++; continue; }
      put = true;
      if (title !== null) out.push(must(el(ID.Title, enc.encode(title), 0, maxSize)));
      continue;
    }
    if (level >= 3 && scales === 1 && c.id === ID.TimestampScale && c.de - c.ds <= 8 && readUint(buf.subarray(c.ds, c.de)) === 1000000) { counts.defaults++; continue; }
    out.push(buf.subarray(c.start, c.de));
  }
  if (!put && title !== null) out.push(must(el(ID.Title, enc.encode(title), 0, maxSize)));
  let data = cat(out);
  if (hadCrc) data = cat([crcEl(data), data]);
  return data;
}
// Taking the title out without moving anything: its element becomes a Void of the same length with zero bytes in
// place of the old text (the Info element keeps its size; its CRC-32 is computed again). Null when the Title element is
// shorter than a Void can be (1 byte) or is written twice.
function voidTitle(info) {
  const { buf, kids, maxSize } = info;
  const ts = kids.filter((c) => c.id === ID.Title);
  if (ts.length !== 1) return null;
  const t = ts[0], v = voidHeader(t.de - t.start, maxSize);
  if (!v) return null;
  const next = Uint8Array.from(buf);
  next.set(v, t.start); next.fill(0, t.start + v.length, t.de);
  if (kids.length && kids[0].id === ID.CRC32) { const k = kids[0]; next.set(crcEl(next.subarray(k.de, next.length)).subarray(2), k.ds); }
  return next;
}
// the writes that turn `held` (the bytes there now, from `start`) into `next`, each inside [start, start + have)
function diff(next, held, start, have) {
  const patches = [];
  for (let i = 0; i < next.length;) {
    if (i < held.length && held[i] === next[i]) { i++; continue; }
    let j = i; while (j < next.length && !(j < held.length && held[j] === next[j])) j++;
    patches.push({ pos: start + i, bytes: next.slice(i, j), old: j <= held.length ? held.slice(i, j) : null }); i = j;
  }
  for (const x of patches) if (x.pos < start || x.pos + x.bytes.length > start + have) throw new MkvError('internal', { what: 'outside' });
  return patches;
}
// the writes in place order, none over another (a check on this file's own planning)
function inOrder(patches) {
  const out = [...patches].sort((x, y) => x.pos - y.pos);
  for (let i = 1; i < out.length; i++) if (out[i].pos < out[i - 1].pos + out[i - 1].bytes.length) throw new MkvError('internal', { what: 'overlap' });
  return out;
}
// The bytes written for a fitted element: the element, the Void after it, and zeros in that Void up to where the old
// element ended (a shorter name or title leaves no copy of the old text in the file). `old`: the old element's length
function filled(got, old, have) {
  const used = got.bytes.length + (got.gap ? got.gap.length : 0);
  const out = new Uint8Array(Math.min(have, Math.max(used, old)));
  out.set(got.bytes); if (got.gap) out.set(got.gap, got.bytes.length);
  return out;
}
// (for tests/mkv-tracks.mjs: the two checks above, reached with made-up writes)
export const _checks = { diff: (next, held, start, have) => diff(next, held, start, have), inOrder: (p) => inOrder(p) };

// the new Tracks in exactly `have` bytes: as it is, or with a Void after it (2 bytes or more). Its size field is tried at
// the length it had, at the shortest, then longer (a gap of 1 byte is taken up by a longer size field)
function fit(make, have, maxSize, oldLen) {
  for (const len of [...new Set([oldLen, 0, 1, 2, 3, 4, 5, 6, 7, 8])].filter((x) => x <= maxSize)) {
    const bytes = make(len);
    if (!bytes) continue;
    const gap = have - bytes.length;
    if (gap === 0) return { bytes, gap: null };
    if (gap >= 2) { const v = voidHeader(gap, maxSize); if (v) return { bytes, gap: v }; }
  }
  return null;
}

const LANGUAGE = /^[a-z]{3}(-[a-z]{2})?$/;                                         // RFC 9559 section 12 (ISO 639-2, a country after a dash)
const BCP47 = /^[A-Za-z]{2,3}(-[A-Za-z]{4})?(-(?:[A-Za-z]{2}|[0-9]{3}))?(-(?:[A-Za-z0-9]{5,8}|[0-9][A-Za-z0-9]{3}))*$/; // RFC 5646 language, script, region, variants
const CONTROL = /[\u0000-\u001f\u007f]/;
export const validLanguage = (s) => typeof s === 'string' && LANGUAGE.test(s);
export const validBcp47 = (s) => typeof s === 'string' && s.length <= 35 && BCP47.test(s);

// Two language codes, three-letter (either ISO 639-2 form: fre or fra) or BCP 47, compared by what they name: the
// browser's own Intl.getCanonicalLocales gives one form for each language (jpn -> ja, ger and deu -> de)
const canonical = (s) => { try { return Intl.getCanonicalLocales(String(s).trim())[0] || ''; } catch { return ''; } };
// A code may also name the group its tag is one of: Cantonese is chi with yue, and ISO 639-2 has no code of its own for
// it. Each group and its languages: the "Macrolanguage" of the IANA Language Subtag Registry (File-Date 2026-11-30), without
// the languages that have an ISO 639-2 code themselves (ind, not may, for id, once written in) and the groups that have none. Norwegian is
// the one group kept with both: nor, nob and nno are written for one another (research/mkv-default-track/SOURCES.md)
const GROUPS = new Map((
  'ar aao abh abv acm acq acw acx acy adf aeb aec afb ajp apc apd arb arq ars ary arz auz avl ayh ayl ayn ayp bbz pga shu ssh; ' +
  'ay ayc ayr; az azb azj; bal bcc bgn bgp; bik bcl bhk bln bto cts fbl lbl rbl ubl; bua bxm bxr bxu; chm mhr mrj; ' +
  'cr crj crk crl crm csw cwd; del umu unm; den scs xsl; din dib dik dip diw dks; doi dgo xnr; et ekk vro; fa pes prs; ' +
  'ff ffm fub fuc fue fuf fuh fui fuq fuv; gba bdt gbp gbq gmm gso gya; gn gnw gug gui gun nhd; gon esg gno wsg; ' +
  'grb gbo gec grj grv gry; hai hax hdn; ' +
  'hmn cqd hea hma hmc hmd hme hmg hmh hmi hmj hml hmm hmp hmq hms hmw hmy hmz hnj hrm huj mmr muq mww sfm; ' +
  'ik esi esk; iu ike ikt; jrb ajt aju jye yhd yud; kg kng kwy ldi; kok gom knn; kpe gkp xpe; kr kby knc krt; ' +
  'ku ckb kmr sdh; kv koi kpv; lah hnd hno jat phr pmu pnb skr xhe; lv ltg lvs; man emk mku mlq mnk msc mwk myq; ' +
  'mg bhr bjq bmm bzc msh plt skg tdx tkg txy xmv xmw; mn khk mvf; ' +
  'ms bjn btj bve bvu coa dup hji jak jax kvb kvr kxd lce lcf liw max meo mfa mfb mqg msi mui orn ors pel pse tmw urk vkk vkt xmm zlm zmi zsm; ' +
  'mwr dhd mtr mve rwr swv wry; ne dty npi; no nb nn; oj ciw ojb ojc ojg ojs ojw otw; om gax gaz hae orc; or ory spv; ' +
  'ps pbt pbu pst; ' +
  'qu cqu qub qud quf qug quh quk qul qup qur qus quw qux quy quz qva qvc qve qvh qvi qvj qvl qvm qvn qvo qvp qvs qvw qvz qwa qwc qwh qws qxa qxc qxh qxl qxn qxo qxp qxr qxt qxu qxw; ' +
  'raj bgq gda gju hoj mup wbr; rom rmc rmf rml rmn rmo rmw rmy; sa cls vsn; sc sdc sdn src sro; sq aae aat aln als; ' +
  'sw swc swh; syr aii cld; tmh taq thv thz ttq; uz uzn uzs; yi ydd yih; ' +
  'za zch zeh zgb zgm zgn zhd zhn zlj zln zlq zqe zyb zyg zyj zyn zzj; ' +
  'zap zaa zab zac zad zae zaf zai zam zao zaq zar zas zat zav zaw zax zca zcd zoo zpa zpb zpc zpd zpe zpf zpg zph zpi zpj zpk zpl zpm zpn zpo zpp zpq zpr zps zpt zpu zpv zpw zpx zpy zpz zsr zte ztg ztl ztm ztn ztp ztq zts ztt ztu ztx zty; ' +
  'zh cdo cjy cmn cnp cpx csp czh czo gan hak hnm hsn luh lzh mnp nan sjc wuu yue; zza diq kiu'
).split('; ').map((g) => { const [group, ...of] = g.split(' '); return [group, new Set(of)]; }));
const inGroup = (group, language) => !!GROUPS.get(group)?.has(language);
export const sameLanguage = (code, tag) => { const x = canonical(code).split('-')[0], y = canonical(tag).split('-')[0]; return x !== '' && (x === y || inGroup(x, y) || (y === 'no' && inGroup('no', x))); };
// a track's language is its LanguageBCP47 when it has one (Language is then ignored, RFC 9559 section 12); a typed code
// with more parts (pt-BR, zh-Hant) needs them all, one without takes each country and script of the language
export function languageMatches(track, typed) {
  const want = canonical(typed), has = canonical(track.bcp47 || track.language);
  return want !== '' && (has === want || has.startsWith(want + '-'));
}

// The writes for a set of changes: { mode, patches: [{ pos, bytes }], written, defaults, twice }. edits: Map track number
// -> { default?, forced?, language?, bcp47?, name? } (only what changes). After a change of Language, LanguageBCP47 or
// both, the two must name one language (RFC 9559 section 12: a player reads LanguageBCP47 first, and one that does not
// reads Language): one changed alone, or both to two languages, is refused. por with pt-BR to pt-PT, or the tag taken
// out beside a code of the same language, may change alone; the tag taken out leaves the typed code free.
export function planEdit(model, edits, { title } = {}) {
  for (const [n, e] of edits) {
    const t = model.tracks.find((x) => x.number === n);
    if (!t) throw new MkvError('no-track', { number: n });
    if ('language' in e && !validLanguage(e.language)) throw new MkvError('language', { number: n, value: e.language });
    if ('bcp47' in e && e.bcp47 !== null && !validBcp47(e.bcp47)) throw new MkvError('bcp47', { number: n, value: e.bcp47 });
    if ('name' in e && e.name !== null && CONTROL.test(e.name)) throw new MkvError('name', { number: n });
    if ('language' in e || 'bcp47' in e) {
      const language = 'language' in e ? e.language : t.language, left = 'bcp47' in e ? e.bcp47 : t.bcp47, tag = left ?? ('language' in e ? null : t.bcp47);
      if (tag !== null && !sameLanguage(language, tag)) throw new MkvError('pair', { number: n, bcp47: tag, language });
    }
  }
  const T = model.title || { state: 'none' };
  if (title !== undefined) {
    if (title !== null && (typeof title !== 'string' || CONTROL.test(title))) throw new MkvError('title');
    if (T.state !== 'ok') throw new MkvError('title-' + T.state);
  }
  let patches = [], mode = '', level = 0, counts = newCounts();
  if (edits.size) {
    const { start, held, maxSize } = model._, have = model.room.have;
    let got = null;
    for (; level < LEVELS.length; level++) {
      const data = tracksData(model, edits, level, (counts = newCounts()));
      got = fit((len) => el(ID.Tracks, data, len, maxSize), have, maxSize, model._.sizeLen);
      if (got) { mode = (got.gap ? 'into-void' : 'same-size') + LEVELS[level]; break; }
    }
    if (!got) {
      const least = build(model, edits, LEVELS.length - 1), need = least ? Math.max(least.length, have + 1) : Infinity;
      throw new MkvError('room', { need, have, over: need - have });
    }
    patches = diff(filled(got, model.room.now, have), held, start, have);
  }
  let titleMode = '';
  if (title !== undefined && title !== T.value) {
    const info = model._.info, have = T.room.have;
    let next = null;
    if (title === null) { next = voidTitle(info); if (next) titleMode = 'title-voided'; }
    for (let lv = 0; !next && lv < INFO_LEVELS; lv++) {
      const c = newCounts(), data = infoData(info, title, lv, c);
      const got = fit((len) => el(ID.Info, data, len, info.maxSize), have, info.maxSize, info.sizeLen);
      if (got) { next = filled(got, T.room.now, have); titleMode = 'title-' + (got.gap ? 'into-void' : 'same-size') + LEVELS[lv]; counts.defaults += c.defaults; counts.voids += c.voids; counts.twice += c.twice; }
    }
    if (!next) {
      const need = buildInfo(info, title, 3);
      throw new MkvError('title-room', { need: need ? need.length : Infinity, have, spare: T.room.spare, max: T.room.max, got: enc.encode(title).length });
    }
    const tp = diff(next, info.held, info.start, have);
    patches = [...patches, ...tp];
  }
  patches = inOrder(patches);
  return { mode, level, titleMode, patches, written: patches.reduce((a, x) => a + x.bytes.length, 0), defaults: counts.defaults, twice: counts.twice, voids: counts.voids, size: model.size };
}

// the edited file: the plan's bytes between slices of the original (the original is not read here)
export function patchedBlob(file, plan, type = 'video/x-matroska') {
  const parts = [];
  let at = 0;
  for (const x of plan.patches) { if (x.pos > at) parts.push(file.slice(at, x.pos)); parts.push(x.bytes); at = x.pos + x.bytes.length; }
  if (at < file.size) parts.push(file.slice(at));
  return new Blob(parts, { type });
}
// the plan written through a FileSystemWritableFileStream opened with keepExistingData (the original file's handle);
// the caller closes it (the file changes then) or aborts it (the file stays as it was)
export async function writePlan(writable, plan, signal = null) {
  for (const x of plan.patches) {
    if (signal && signal.aborted) throw new MkvStop();
    await writable.write({ type: 'write', position: x.pos, data: x.bytes });
  }
}

// The plan written into the original file through its handle (File System Access: Chrome and Edge give one to a file
// chosen with showOpenFilePicker). In this order, so that a failure or Stop leaves the file as it was:
//   1 the file is the one that was read (same size and time of change), else 'changed'; asked again before step 4, as
//     the copy of a large file takes time and another program's change in between would be written over
//   2 createWritable({ keepExistingData: true }): the browser makes a temporary copy of the file and writes into it
//   3 the writes; on a failure or Stop the copy is thrown away (abort) and the file is not touched
//   4 close(): the copy takes the file's place (a Stop from here on comes too late for this file)
//   5 the file is read again; when it cannot be read, 'unread' (written, not checked); when its tracks are not the
//     expected ones, the old bytes are written back ('check'), but only over the bytes written in step 3: when those are
//     not there any more, another program has changed the file, and it is left alone (info.other); when the file changes
//     while they are being written back, that is given up and the file left alone (info.during)
// Gives the file as it was read again in step 5 and its model: what the next change of it is planned from.
// onStep(name) tells the page which step runs (the copy of step 2 takes time in step with the file's size).
export async function saveInPlace(handle, model, plan, expected, { signal = null, onStep = null, title = undefined } = {}) {
  const step = (s) => { if (onStep) onStep(s); };
  step('check');
  const now = await handle.getFile();
  if (now.size !== model.size || now.lastModified !== model._.lastModified) throw new MkvError('changed');
  if (signal && signal.aborted) throw new MkvStop();
  // the bytes a write covers past those held when the file was read (HELD_AFTER), read now, so that they can be put back
  for (const x of plan.patches) if (!x.old) x.old = new Uint8Array(await now.slice(x.pos, x.pos + x.bytes.length).arrayBuffer());
  step('copy');
  const w = await handle.createWritable({ keepExistingData: true });
  try {
    if (signal && signal.aborted) throw new MkvStop();
    step('write');
    await writePlan(w, plan, signal);
    const still = await handle.getFile();
    if (still.size !== now.size || still.lastModified !== now.lastModified) throw new MkvError('changed');
    if (signal && signal.aborted) throw new MkvStop();
  } catch (e) { try { await w.abort(); } catch { /* already closed */ } throw e; }
  step('close');
  await w.close();
  step('read');
  let diffs, file = null, back = null;
  try { file = await handle.getFile(); back = await readMkv(file); diffs = checkTracks(back, expected, title); } catch (e) {
    if (!(e instanceof MkvError) || e.code === 'unreadable') throw new MkvError('unread', { detail: String(e && e.message) });
    diffs = [{ number: 0, field: 'read', want: 'readable', got: e.code }];
  }
  if (!diffs.length) return { written: plan.written, file, model: back };
  // the old bytes back, from what was read before (each write keeps the bytes it covers when they were read)
  let undone = false, other = false, during = false, u = null;
  try {
    const cur = await handle.getFile();
    other = !(await holdsPlan(cur, plan));
    if (!other) {
      u = await handle.createWritable({ keepExistingData: true });
      for (const x of plan.patches) await u.write({ type: 'write', position: x.pos, data: x.old });
      const last = await handle.getFile();
      during = last.size !== cur.size || last.lastModified !== cur.lastModified;
      if (during) await u.abort(); else { await u.close(); undone = true; }
    }
  } catch { if (u) { try { await u.abort(); } catch { /* already closed */ } } }
  throw new MkvError('check', { diffs, undone, other, during });
}
// whether a file has its size and every byte of the plan's writes as they were written
async function holdsPlan(file, plan) {
  if (file.size !== plan.size) return false;
  for (const x of plan.patches) {
    const b = new Uint8Array(await file.slice(x.pos, x.pos + x.bytes.length).arrayBuffer());
    if (b.length !== x.bytes.length || b.some((v, i) => v !== x.bytes[i])) return false;
  }
  return true;
}

// the tracks as they must read after the edit
export function expectedTracks(model, edits) {
  return model.tracks.map((t) => {
    const e = edits.get(t.number) || {}, o = { number: t.number, flagDefault: t.flagDefault, flagForced: t.flagForced, language: t.language, bcp47: t.bcp47, name: t.name };
    if ('default' in e) o.flagDefault = e.default ? 1 : 0;
    if ('forced' in e) o.flagForced = e.forced ? 1 : 0;
    if ('language' in e) o.language = e.language;
    if ('bcp47' in e) o.bcp47 = e.bcp47 || null;
    if ('name' in e) o.name = e.name || null;
    return o;
  });
}
// the differences between a file read again and what it must hold: [{ number, field, want, got }]
export function checkTracks(model2, expected, title = undefined) {
  const out = [];
  if (title !== undefined && (model2.title ? model2.title.value : null) !== title) out.push({ number: 0, field: 'title', want: title, got: model2.title ? model2.title.value : null });
  if (model2.tracks.length !== expected.length) out.push({ number: 0, field: 'tracks', want: expected.length, got: model2.tracks.length });
  for (const w of expected) {
    const g = model2.tracks.find((x) => x.number === w.number);
    if (!g) { out.push({ number: w.number, field: 'track', want: 'present', got: 'missing' }); continue; }
    for (const f of ['flagDefault', 'flagForced', 'language', 'bcp47', 'name']) if (g[f] !== w[f]) out.push({ number: w.number, field: f, want: w[f], got: g[f] });
  }
  return out;
}

// ---------- the example file ----------
// A file to try the page with: 4 seconds, a grey picture with a bar that moves each second (uncompressed video, 160 x
// 90), two audio tracks that sound different (a 440 Hz tone, English, the default; an 880 Hz tone, Japanese), so that a
// player tells by ear which one it took, and two subtitle tracks. 300 bytes of empty space after the track header.
export function exampleMkv() {
  const u = (id, v, len = 1) => { const b = []; for (let i = 0, x = v; i < len || x > 0; i++, x = Math.floor(x / 256)) b.unshift(x % 256); return el(id, Uint8Array.from(b)); };
  const s = (id, v) => el(id, enc.encode(v)), f = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };
  const m = (id, ...kids) => el(id, cat(kids)), checked = (id, ...kids) => { const d = cat(kids); return el(id, cat([crcEl(d), d])); };
  const W = 160, H = 90, RATE = 8000, SECONDS = 4;
  const track = (n, type, codec, more) => m(ID.TrackEntry, u(ID.TrackNumber, n), u(0x73C5, 100 + n), u(ID.TrackType, type), u(0x9C, 0), ...more, s(ID.CodecID, codec));
  const audio = m(0xE1, f(0xB5, RATE), u(0x9F, 1), u(0x6264, 16));
  const tracks = checked(ID.Tracks,
    track(1, 1, 'V_UNCOMPRESSED', [s(ID.Language, 'und'), m(0xE0, u(0xB0, W), u(0xBA, H), el(0x2EB524, enc.encode('I420')))]),
    track(2, 2, 'A_PCM/INT/LIT', [u(ID.FlagDefault, 1), s(ID.Language, 'eng'), s(ID.Name, 'Low tone'), audio]),
    track(3, 2, 'A_PCM/INT/LIT', [u(ID.FlagDefault, 0), s(ID.Language, 'jpn'), s(ID.Name, 'High tone'), audio]),
    track(4, 0x11, 'S_TEXT/UTF8', [u(ID.FlagDefault, 1), s(ID.Language, 'eng'), s(ID.Name, 'Full')]),
    track(5, 0x11, 'S_TEXT/UTF8', [u(ID.FlagDefault, 0), u(ID.FlagForced, 1), s(ID.Language, 'eng'), s(ID.Name, 'Signs')]));
  const info = checked(ID.Info, u(ID.TimestampScale, 1000000), f(0x4489, SECONDS * 1000), s(ID.Title, 'Example file'), s(0x4D80, 'example'), s(0x5741, 'example'));
  const picture = (sec) => { const p = new Uint8Array(W * H * 3 / 2).fill(128); for (let y = 0; y < H; y++) p.fill(235, y * W + sec * 40, y * W + sec * 40 + 40); return p; };
  const tone = (hz, sec) => { const p = new Uint8Array(RATE * 2), d = new DataView(p.buffer); for (let i = 0; i < RATE; i++) d.setInt16(i * 2, Math.round(6000 * Math.sin(2 * Math.PI * hz * (sec + i / RATE))), true); return p; };
  const block = (n, data) => cat([Uint8Array.from([0x80 | n, 0, 0, 0x80]), data]); // (at the Cluster's own time; key frame, no lacing)
  const line = (n, words) => m(0xA0, el(0xA1, cat([Uint8Array.from([0x80 | n, 0, 0, 0]), enc.encode(words)])), u(0x9B, 1000));
  const clusters = Array.from({ length: SECONDS }, (_, k) => m(ID.Cluster, u(0xE7, k * 1000), el(0xA3, block(1, picture(k))), el(0xA3, block(2, tone(440, k))), el(0xA3, block(3, tone(880, k))), line(4, `Second ${k + 1}`), line(5, `Sign ${k + 1}`)));
  const room = new Uint8Array(300); room.set(voidHeader(300));
  const seek = (at) => m(ID.SeekHead, ...[[ID.Info, at.info], [ID.Tracks, at.tracks]].map(([id, pos]) => m(ID.Seek, el(ID.SeekID, Uint8Array.from(idBytes(id))), u(ID.SeekPosition, pos, 4))));
  const first = seek({ info: 0, tracks: 0 }).length; // (its length does not depend on the positions)
  const head = m(ID.EBML, u(0x4286, 1), u(0x42F7, 1), u(ID.EBMLMaxIDLength, 4), u(ID.EBMLMaxSizeLength, 8), s(ID.DocType, 'matroska'), u(0x4287, 4), u(0x4285, 2));
  return cat([head, m(ID.Segment, seek({ info: first, tracks: first + info.length }), info, tracks, room, ...clusters)]);
}
