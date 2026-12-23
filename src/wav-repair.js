// Repair WAV engine: rewrites the header of a WAV file whose length fields are wrong (a recording that stopped
// without closing the file, a file over 4 GiB whose 32-bit sizes wrapped, a chunk whose length is off) and copies
// the audio bytes as they are. Pure functions on a Blob; nothing is decoded, and a large file is never held whole:
// the chunks before the audio are read (at most HEAD_MAX), at most the last TAIL_SEARCH bytes when a size is wrong, and
// runs of zeros in pieces that are not kept (Blob.slice). The result is a Blob made of the new header bytes and slices of
// the original. Written from the public descriptions of the format: the Microsoft RIFF/WAVE layout (chunk = 4-byte
// id, 32-bit little-endian size, body, one pad byte when the size is odd; 'fmt ' fields), EBU Tech 3306 (RF64:
// 'RF64' with size -1, a 'ds64' chunk first after 'WAVE' holding the 64-bit RIFF and data sizes and the sample count) and
// ITU-R BS.2088 (BW64: the same, with a dummy value where RF64 has the sample count, ignored when read, 0 when written).
//
// Where does the audio end? The first line that holds decides. "Said" is the size in the header; for a 32-bit size also
// that size plus 4 GiB, 8 GiB... (a size that wrapped). tests/wav-repair.mjs names its cases after these lines.
//
//    line          evidence                                                    the audio ends       the bytes after it
//    fileEnd       the file ends where the header says (or one pad byte on)    as said              -
//    shortRest     as said, whole frames, and fewer bytes than a frame follow  as said              left where they are
//    chunks        chunks follow from there to the end of the file             as said              kept as chunks
//    cutChunk      a chunk starts there, but it or a later one is cut short    as said              kept, the cut one's length
//                  by the end of the file, or other bytes follow (a name not                        corrected (left out when too
//                                                                                                   little of it is there: CUT_MIN)
//                  known counts when a known one, an ID3 tag or the end the                         other bytes left
//                  RIFF size gives comes after it)
//    tag           an ID3 tag starts there                                     as said              left where they are
//    zeros         the RIFF size ends there too and only 0 bytes follow        as said              left where they are, said
//  An ID3v1 tag at the end of the file is never read as a chunk (its letters and title could be a name and a size).
//  (from here on the size in the header is not used: 0, the placeholder, past the end, or audio goes on after it)
//    foundChunks   in the last 1 MiB, chunks that run exactly to the end of    where the first      kept as chunks
//                  the file (or to an ID3 tag there); names not known only     one starts
//                  after whole sample frames
//    foundCut      in the last 1 MiB, after whole sample frames, a known       where it starts      as for cutChunk
//                  chunk whose first bytes are those of such a chunk, cut
//                  short or with other bytes after
//    foundTag      after whole sample frames, an ID3 tag with something in     where it starts      left where they are
//                  it that ends with the file
//    toEnd         none of these                                               at the end of the    - (said, with what was
//                                                                              file                  looked at)
//
// Cutting sound off is worse than leaving a little noise at the end of it. So when the size is of no use, the name of a
// chunk is no evidence by itself (sound can hold any four letters): chunks have to run to the end of the file, or the bytes
// after the name have to be those of such a chunk. A name in the last 7 bytes, with nothing after it, stays in the audio.
//
// A header a recorder updates while it records has a data size and a RIFF size that agree and are both too small, so
// "the RIFF size agrees" alone is never enough to stop there (zeros asks for the 0 bytes too; toEnd says it: stale).
export class WavError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

const U32 = 0x100000000, MAX32 = 0xffffffff;
export const HEAD_MAX = 16 << 20; // chunks before the audio are read into memory; more than this is refused
export const CHUNKS_MAX = 10000; // before the audio, and after it
export const WRONG_MAX = 64; // chunks before the audio with a wrong length: each is followed by a search
export const TAIL_SEARCH = 1 << 20; // how far back from the end a chunk after the audio is looked for
const PIECE = 1 << 20; // runs of zeros are read in pieces of this size
// chunk ids seen in WAV files (RIFF INFO/adtl, Broadcast Wave, iXML, ID3, cue/smpl/inst, padding); used to tell a
// real chunk header from audio bytes when a length is wrong
const KNOWN = new Set(['fmt ', 'data', 'fact', 'LIST', 'bext', 'JUNK', 'junk', 'PAD ', 'FLLR', 'iXML', 'axml', 'id3 ', 'ID3 ', 'cue ', 'smpl', 'inst', 'plst', 'acid', 'cart', 'umid', 'levl', 'PEAK', 'chna', 'ds64', 'regn', 'minf', 'elm1', 'DISP', 'afsp', 'SyLp', '_PMX', 'olym', 'strc', 'labl', 'note', 'ltxt', 'mext', 'qlty', 'link', 'resu', 'dbmd', 'ixml']);
const IN_LIST = new Set(['labl', 'note', 'ltxt']); // these sit inside a LIST (adtl), not beside it
const NO_CHUNK = new Set(['data', 'fmt ', 'ds64', 'RIFF', 'RF64', 'BW64', 'WAVE', 'INFO', 'adtl']); // names no chunk after the audio has when it is looked for
// A chunk cut short is kept when at least this much of its body is there. With less, nothing in it can be read, and ffprobe
// (8.1.1) refuses the whole file for a LIST of under 4 bytes and a bext of under 337, afinfo (macOS 26.5) for a cut chna
// (tests/wav-repair.mjs cuts every known chunk at every byte). A LIST needs its type and one entry's header to say
// anything, a bext its fixed part.
const CUT_MIN = { LIST: 12, bext: 602, chna: Infinity };
const LIST_TYPES = ['INFO', 'adtl', 'wavl'];
export const CODECS = { 1: 'PCM', 3: 'float', 6: 'A-law', 7: 'mu-law' }; // formats whose sample frames are fixed-size and uncompressed
const GUID_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]; // KSDATAFORMAT_SUBTYPE_* after the 2-byte tag

const id4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const printable = (s) => /^[\x20-\x7e]{4}$/.test(s);
const nameLike = (s) => /^[A-Za-z0-9_]{2}[A-Za-z0-9_ ]{2}$/.test(s); // stricter: an unknown chunk name looked for among audio bytes
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * U32; // exact up to 2^53, far beyond any file a browser can hold
const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
const put64 = (b, o, v) => { put32(b, o, v % U32); put32(b, o + 4, Math.floor(v / U32)); };
const ascii = (b, o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
const textSize = (b, o) => [0, 1, 2, 3].every((k) => b[o + k] >= 0x20 && b[o + k] <= 0x7e); // four letters where a size should be: words in a comment, not a chunk header
const NONE = new Uint8Array(0);

// pace: called between reads; it may give the thread back, report a count and throw to stop (src/heavy.js pacer)
function reader(blob, pace) {
  const size = blob.size;
  let at = 0, win = NONE;
  const read = async (off, len) => { await pace(); return off >= size || len <= 0 ? NONE : new Uint8Array(await blob.slice(off, Math.min(size, off + len)).arrayBuffer()); };
  // small reads one after another (chunk headers) come from one piece of 4 KiB
  const peek = async (off, len) => {
    if (off < at || Math.min(size, off + len) > at + win.length) { win = await read(off, Math.max(len, 4096)); at = off; }
    return win.subarray(off - at, off - at + len);
  };
  return { size, read, peek, pace };
}

// A chunk header at p: a known id, or a printable id whose body fits in the file
async function headerAt(r, p, strict) {
  if (p + 8 > r.size) return null;
  const b = await r.peek(p, 8), id = id4(b, 0), size = u32(b, 4);
  if (KNOWN.has(id) || (!strict && printable(id) && p + 8 + size <= r.size + 1)) return { id, size };
  return null;
}

// Do the bytes at o look like the body of a chunk of that name and size? For a known name found among audio bytes or in
// a comment, where four letters alone prove little. b may end early (a chunk cut short): what is there must fit.
function looksLike(id, size, b, o) {
  const n = Math.max(0, b.length - o), has = (s) => { for (let k = 0; k < Math.min(4, s.length, n); k++) if (b[o + k] !== s.charCodeAt(k)) return false; return true; };
  if (id === 'LIST') return size >= 4 && LIST_TYPES.some(has);
  if (size > HEAD_MAX) return false;
  const count = n >= 4 ? u32(b, o) : -1, all = (len, ok) => { for (let k = 0; k < Math.min(len, n); k++) if (!ok(b[o + k])) return false; return true; };
  switch (id) {
    case 'id3 ': case 'ID3 ': return size >= 10 && has('ID3');
    case 'iXML': case 'ixml': case 'axml': case '_PMX': return size > 0 && all(1, (c) => c === 0x3c || c === 0xef);
    case 'bext': return size >= 602 && all(256, (c) => c === 0 || c >= 0x20 || c === 10 || c === 13);
    case 'cart': return size >= 2048 && all(4, (c) => c >= 0x30 && c <= 0x39);
    case 'cue ': return size >= 4 && (size - 4) % 24 === 0 && (count < 0 || count === (size - 4) / 24);
    case 'smpl': return size >= 36 && (n < 36 || size === 36 + 24 * u32(b, o + 28) + u32(b, o + 32));
    case 'fact': return size === 4;
    case 'inst': return size === 7;
    case 'acid': return size === 24;
    case 'PEAK': return size >= 16 && size < 4096 && (count < 0 || count === 1);
    case 'JUNK': case 'junk': case 'PAD ': case 'FLLR': return size > 0 && all(16, (c) => c === 0);
    case 'fmt ': { const f = n >= 16 ? parseFmt(b.subarray(o)) : null; return !!f && size >= 14 && !!CODECS[f.codec] && f.channels > 0 && f.rate > 0 && fits(f); }
    default: return false;
  }
}

// Enough of a body to tell by, for a name found among audio bytes: how many bytes of it must be there
const bodySeen = (id, size) => Math.min(size, { smpl: 36, bext: 32, JUNK: 16, junk: 16, 'PAD ': 16, FLLR: 16 }[id] || 4);

// An ID3 tag, which some programs put after the end of a WAV file: ID3v1 (128 bytes, the last ones of the file, with 227
// more before them that start with TAG+ when the title is a long one) or ID3v2 (its own length in its first 10 bytes)
const v1At = (b, o) => (b.length - o === 128 && b[o] === 0x54 && b[o + 1] === 0x41 && b[o + 2] === 0x47 ? (o >= 227 && id4(b, o - 227) === 'TAG+' ? 355 : 128) : 0); // its length, or 0
// Where the ID3v1 tag at the end of the file starts, or -1. "TAG" and a title read as a chunk header (TAGM, 'ix' as its
// size), so nothing that follows chunks reads on from there: the bytes of the tag stay as they are
async function v1Start(r) {
  if (r.v1 === undefined) { const from = Math.max(0, r.size - 355), b = await r.read(from, 355), n = v1At(b, b.length - 128); r.v1 = n ? r.size - n : -1; }
  return r.v1;
}
function v2At(b, o) {
  if (b.length - o < 10 || b[o] !== 0x49 || b[o + 1] !== 0x44 || b[o + 2] !== 0x33 || b[o + 3] < 2 || b[o + 3] > 4 || b[o + 4] === 255) return 0;
  if ((b[o + 6] | b[o + 7] | b[o + 8] | b[o + 9]) & 128) return 0;
  const n = ((b[o + 6] << 21) | (b[o + 7] << 14) | (b[o + 8] << 7) | b[o + 9]) + 10 + (b[o + 5] & 16 ? 10 : 0);
  return n > 10 ? n : 0;
}
// the same among audio bytes: a title, artist or album is there, in letters, and the year is digits, spaces or 0
const v1Full = (b, o) => { const n = v1At(b, o); if (!n) return 0; let letters = 0; for (let k = 3; k < 93; k++) { if (b[o + k] && b[o + k] < 0x20) return 0; letters += b[o + k] > 0x20; } for (let k = 93; k < 97; k++) { const c = b[o + k]; if (c && c !== 0x20 && (c < 0x30 || c > 0x39)) return 0; } return letters ? n : 0; };
async function tagAt(r, p) {
  if (p === (await v1Start(r))) return 'id3';
  const b = await r.peek(p, 10), n = v2At(b, 0);
  return n && p + n <= r.size ? 'id3' : null;
}
// Are the bytes from p to the end of the file all 0? (read until the first that is not)
async function onlyZeros(r, p) {
  for (let step = 4096; p < r.size; step = Math.min(PIECE, step * 4)) {
    const b = await r.read(p, step);
    for (let i = 0; i < b.length; i++) if (b[i]) return false;
    p += b.length;
    await r.pace({ what: 'zeros', done: p, total: r.size });
  }
  return true;
}

// The chunks that follow each other from p: their ids, where they stop (end) and why: at the end of the file (complete;
// the last pad byte may be missing), at a known chunk that says it is longer than what is left (cut), or at bytes that
// are no chunk header or an ID3v1 tag (rest). at: where each starts; gaps: where the pad byte of an odd chunk is missing
// (the last one of the file too)
async function walk(r, p) {
  const w = { ids: [], at: [], known: false, cut: null, end: p, complete: false, gaps: [] };
  for (;;) {
    if (w.end >= r.size) { w.complete = w.ids.length > 0; return w; }
    if (r.size - w.end <= 355 && [w.end, w.end - 1].includes(await v1Start(r))) return w; // (one byte on: asked with a pad byte that is not there)
    if (w.ids.length >= CHUNKS_MAX) throw new WavError('structure', { why: 'tail' });
    if (w.end + 8 > r.size) return w;
    const b = await r.peek(w.end, 8), id = id4(b, 0), size = u32(b, 4), to = w.end + 8 + size;
    if (id === 'fmt ' || !printable(id)) return w; // (a second data chunk is kept as it is, like any other chunk after the audio)
    if (to > r.size) { // longer than the file
      if (id !== 'data') { w.cut = { id, at: w.end, said: size, is: r.size - w.end - 8, known: KNOWN.has(id) || (w.known && nameLike(id) && size <= HEAD_MAX) }; w.known ||= w.cut.known; } // (a name not known counts after a known chunk)
      return w;
    }
    w.ids.push(id); w.at.push(w.end); w.known ||= KNOWN.has(id) && id !== 'data';
    w.end = to + (size & 1);
    if (size & 1 && (to === r.size || (await noPadAt(r, to)))) { w.end = to; w.gaps.push(to); }
  }
}
// Is the pad byte of an odd chunk that ends at p missing: does the next chunk, or a tag, start there and not one byte on?
async function noPadAt(r, p) {
  const at = async (o) => { if (o + 8 > r.size) return 0; const b = await r.peek(o, 8), id = id4(b, 0), n = u32(b, 4); return KNOWN.has(id) && !textSize(b, 4) ? 2 : nameLike(id) && o + 8 + n <= r.size ? 1 : 0; };
  if (r.size - p <= 356) { const t = await v1Start(r); if (t === p || t === p + 1) return t === p; } // (its first letters could be the name of a chunk)
  const here = await at(p);
  return here ? here > (await at(p + 1)) : !!(await tagAt(r, p)) && !(await tagAt(r, p + 1));
}
const evenly = (size) => size + (size & 1);

function parseFmt(body) {
  if (body.length < 16) return null;
  const f = { tag: u16(body, 0), channels: u16(body, 2), rate: u32(body, 4), byteRate: u32(body, 8), blockAlign: u16(body, 12), bits: u16(body, 14) };
  f.codec = f.tag;
  if (f.tag === 0xfffe && body.length >= 40 && GUID_TAIL.every((v, i) => body[26 + i] === v)) f.codec = u16(body, 24); // WAVE_FORMAT_EXTENSIBLE: the real format is in the subformat GUID
  return f;
}
// Do the format chunk's values fit together? A frame holds a whole number of bytes per channel, enough for the bits and
// at most 8, or exactly the bits of all channels (20-bit stereo in 5 bytes). A-law and mu-law are 8 bits whatever the
// chunk says (some programs write the 13, 14 or 16 bits the sound had). The bytes per second are not asked: a wrong value
// is said, not refused (ffprobe and afinfo open such files).
const bitsOf = (f) => (f.codec === 6 || f.codec === 7 ? 8 : f.bits);
function fits(f) {
  const bits = bitsOf(f), per = f.blockAlign / f.channels;
  return bits > 0 && ((Number.isInteger(per) && per >= Math.ceil(bits / 8) && per <= 8) || f.blockAlign * 8 === bits * f.channels);
}

// Is the length of this chunk right although the next one's header does not fit the file (its own length is wrong then)?
// Yes when a name and no words stand there, and this chunk ends there by what it holds.
async function endsThere(r, pos, id, size) {
  const next = pos + 8 + evenly(size), near = await r.read(next - 3, 14), h = near.subarray(3, 11);
  if (h.length < 8 || !nameLike(id4(h, 0)) || textSize(h, 4) || size > HEAD_MAX) return false;
  if (!KNOWN.has(id4(h, 0))) for (const k of [0, 1, 2, 4, 5, 6]) if (KNOWN.has(id4(near, k))) return false; // (letters of a name that starts a few bytes before or after)
  const b = await r.read(pos + 8, size);
  if (id !== 'LIST') return (id !== 'fmt ' || [16, 18, 40].includes(size)) && looksLike(id, size, b, 0);
  let t = 4;
  while (LIST_TYPES.includes(id4(b, 0)) && t + 8 <= size && printable(id4(b, t))) t += 8 + evenly(u32(b, t + 4));
  return size > 4 && evenly(t) === evenly(size);
}

// The chunk at pos (before the audio) has a wrong length: how many bytes into its body does the next chunk start?
// Words in a comment can hold the name of a chunk ("backup data from card"), so the places are weighed: a LIST is
// followed entry by entry; otherwise the data chunk is looked for by what its size says, and then the first chunk before
// it that leads to it or whose bytes are those of such a chunk. { g, places: places as good as the one taken }, g -1: none
const FACTS = 64; // places whose size is checked in the file
async function nextHeader(r, pos, id, size, hasFmt) {
  const start = pos + 8, b = await r.read(start, Math.min(TAIL_SEARCH, r.size - start)), last = b.length - 8;
  if (size & 1 && (await headerAt(r, start + size, true))) return { g: size }; // the length is right: its pad byte is missing
  const top = (t) => { const s = id4(b, t); return KNOWN.has(s) && !(id === 'LIST' && IN_LIST.has(s)); };
  if (id === 'fmt ') for (const t of [16, 18, 40, b.length >= 18 ? 18 + u16(b, 16) : -1]) if (t >= 0 && t <= last && (await headerAt(r, start + t, true))) return { g: t };
  if (id === 'LIST' && LIST_TYPES.includes(id4(b, 0))) {
    for (let t = 4; t <= last;) {
      if (top(t)) return { g: t };
      if (!printable(id4(b, t))) break;
      const n = u32(b, t + 4), even = t + 8 + evenly(n);
      t = n & 1 && even <= last && !printable(id4(b, even)) && printable(id4(b, even - 1)) ? even - 1 : even; // (an entry whose pad byte is missing)
    }
  }
  // the data chunk: 3 = the file or a chunk starts where its size ends, 2 = a size a recorder leaves (0, the placeholder),
  // 1.5 = fits in the file, 1 = more than the file holds, 0 = its size is four letters
  const from = id === 'bext' && b.length > 610 ? 602 : id === 'fmt ' ? 16 : 0; // (the fixed part of a bext chunk: names and descriptions)
  let best = -1, at = -1, places = 0, facts = 0, over = 0; const seen = [];
  for (let t = from; t <= last; t++) {
    if (b[t] !== 0x64 || b[t + 1] !== 0x61 || b[t + 2] !== 0x74 || b[t + 3] !== 0x61) continue; // 'data'
    const n = u32(b, t + 4), end = start + t + 8 + n;
    let s = n === 0 || n === MAX32 ? 2 : end > r.size ? 1 : 1.5;
    if (s === 1.5 && facts++ < FACTS && (end === r.size || evenly(n) + end - n === r.size || (await headerAt(r, end, true)) || (n & 1 && (await headerAt(r, end + 1, true))))) s = 3;
    if (s < 2 && textSize(b, t + 4)) s = 0;
    if (s >= 1) seen.push(t);
    if (s > best) { best = s; at = t; places = 1; over = n; } else if (s === best) { places++; if (s === 2 || (s === 1 && n < over)) { at = t; over = n; } } // (0 after the word "data" in a text field filled up with zeros: the header is the later one; more than the file holds: the smaller size)
  }
  const D = at < 0 ? last + 1 : at, leads = new Uint8Array(D + 1);
  if (at >= 0) leads[D] = 1;
  let g = -1, fallback = -1;
  for (let t = D - 1; t >= from; t--) {
    if (b[t] < 0x20 || b[t] > 0x7e || !top(t) || id4(b, t) === 'data') continue;
    fallback = t;
    const s = id4(b, t), n = u32(b, t + 4), to = t + 8 + evenly(n);
    if (s === 'fmt ' && hasFmt) continue;
    if (to <= D ? leads[to] || (n & 1 && leads[to - 1]) : at < 0 && !textSize(b, t + 4) && start + to <= r.size && facts++ < FACTS && (await headerAt(r, start + to, true))) { leads[t] = 1; g = t; }
    else if (!textSize(b, t + 4) && looksLike(s, n, b, t + 8)) g = t; // its own length is wrong too: put right in its turn
  }
  if (g < 0) g = at >= 0 ? at : fallback;
  if (best === 2) places = Math.max(places, 1 + seen.filter((t) => t > at).length); // (a size of 0 or the placeholder, and a place after it with a size of its own)
  return { g, places };
}

// The size in the header is of no use: is there a chunk, or an ID3 tag, after the audio, within the last TAIL_SEARCH
// bytes? { by, at } or null. One pass from the end marks the places from which chunks run exactly to the end (each
// looks one step ahead), one pass from the start takes the first good place, so the time grows with the bytes read.
async function findAfterAudio(r, dataAt, block) {
  const from = Math.max(dataAt, r.size - TAIL_SEARCH), b = await r.read(from, r.size - from);
  let L = b.length, tag = -1;
  const whole = (i) => { const n = from + i - dataAt; return n % block === 0 || (n % 2 === 0 && (n - 1) % block === 0); }; // whole sample frames before it (and the pad byte of an odd size)
  { const n = L > 128 ? v1Full(b, L - 128) : 0; if (n) tag = L -= n; }
  for (let i = 0; i + 10 <= L; i++) if (b[i] === 0x49 && b[i + 1] === 0x44 && v2At(b, i) === L - i && L - i >= 10) { tag = L = i; break; }
  // the places from which chunks run exactly to X (odd: or to one byte past it, the last pad byte missing at the end of the file or before its tag)
  const leadTo = (X, odd) => {
    const good = new Uint8Array(X + 2); good[X] = 1; if (odd) good[X + 1] = 1;
    for (let i = X - 8; i >= 0; i--) {
      if (b[i] < 0x20 || b[i] > 0x7e) continue;
      const n = u32(b, i + 4), to = i + 8 + evenly(n);
      if (to <= X + 1 && (good[to] || (n & 1 && to <= X && good[to - 1] && KNOWN.has(id4(b, to - 1)))) && printable(id4(b, i)) && id4(b, i) !== 'fmt ') good[i] = 1;
    }
    return good;
  };
  const other = (i) => u32(b, i + 4) >= 4 && nameLike(id4(b, i)) && !NO_CHUNK.has(id4(b, i)) && whole(i); // a name not known: only where it leads exactly to what was found
  // a known chunk at i that does not lead to the end: chunks with other names may come before it. first[i]: the first
  // chunk from which chunks run exactly to i. All places are worked out in one pass from the start when the first is asked
  // for (going back from each one asked took time that grew with the square of the bytes: 1.6 s at 128 KiB, 2026-12-23)
  let first = null;
  const cutAt = (i) => {
    if (!first) {
      first = new Int32Array(L + 2).fill(L); // L: none
      const on = first.slice(); // the same for a chunk read on from: its pad byte before it may be missing
      for (let k = 0; k + 8 <= L; k++) {
        if (b[k] < 0x20 || b[k] > 0x7e) continue;
        const id = id4(b, k); if (!printable(id) || id === 'fmt ') continue;
        const n = u32(b, k + 4), to = k + 8 + evenly(n), start = on[k] < L ? on[k] : b[k] > 0x20 && !NO_CHUNK.has(id) && (KNOWN.has(id) || other(k)) ? k : L;
        if (to > L || start === L) continue;
        first[to] = Math.min(first[to], start); on[to] = Math.min(on[to], start);
        if (n & 1 && KNOWN.has(id4(b, to - 1))) on[to - 1] = Math.min(on[to - 1], start);
      }
    }
    return { by: 'foundCut', at: from + (first[i] < L ? first[i] : i) };
  };
  const good = leadTo(L, L === b.length || tag >= 0);
  await r.pace();
  for (let i = 0; i + 8 <= L; i++) {
    if (b[i] < 0x20 || b[i] > 0x7e) continue;
    const id = id4(b, i), known = KNOWN.has(id), n = u32(b, i + 4);
    if (NO_CHUNK.has(id)) continue;
    if (good[i] && (known ? n > 0 || whole(i) : other(i))) return { by: 'foundChunks', at: from + i };
    if (known && L - i - 8 >= bodySeen(id, n) && looksLike(id, n, b, i + 8)) { const f = cutAt(i); if (whole(f.at - from)) return f; }
  }
  for (let i = Math.max(0, b.length - 7); L === b.length && i + 4 <= L; i++) if (KNOWN.has(id4(b, i)) && !NO_CHUNK.has(id4(b, i))) { const f = cutAt(i); if (f.at !== from + i && whole(f.at - from)) return f; } // cut within the 8 bytes of its header: only with a chunk before it that leads to it
  return tag >= 0 && whole(tag) ? { by: 'foundTag', at: from + tag } : null;
}

// Read the file's structure and work out the repair. Throws WavError for files it will not change.
// big: what to do when the audio does not fit a RIFF WAV (over 4 GiB): 'rf64' (one RF64 file) or 'split'
export async function planRepair(blob, { big = 'rf64', pace = async () => {} } = {}) {
  const r = reader(blob, pace);
  if (!r.size) throw new WavError('empty');
  if (r.size < 12) throw new WavError('notwav');
  const top = await r.read(0, 12), magic = id4(top, 0);
  if (magic === 'RIFX' || magic === 'FFIR') throw new WavError('bigendian');
  if (!['RIFF', 'RF64', 'BW64'].includes(magic) || id4(top, 8) !== 'WAVE') throw new WavError('notwav', { start: magic });
  const rf64In = magic !== 'RIFF';
  const problems = [], notes = []; // what is wrong and changed; what is said besides
  let ds64 = null, pos = 12, fmt = null, dataAt = -1, said = 0, headBytes = 0, wrong = 0;
  const pre = []; // chunks before the audio: { id, body }
  for (let n = 0; ; n++) {
    if (n > CHUNKS_MAX || headBytes > HEAD_MAX) throw new WavError('structure', { why: 'head' });
    if (pos + 8 > r.size) throw new WavError(fmt ? 'nodata' : 'nofmt');
    const h = await r.peek(pos, 8), id = id4(h, 0);
    let size = u32(h, 4);
    if (id === 'data') { dataAt = pos + 8; said = size; break; }
    if (!printable(id)) throw new WavError(fmt ? 'nodata' : 'nofmt');
    let next = pos + 8 + size + (size & 1);
    const after = next <= r.size ? await headerAt(r, next, false) : null, ok = after && !(next + 8 + after.size > r.size && textSize(await r.peek(next, 8), 4)); // (a name and then words: a comment)
    if (!ok && !(await endsThere(r, pos, id, size))) { // the length is wrong: find the next chunk header after this one
      if (++wrong > WRONG_MAX) throw new WavError('structure', { why: 'wrong' });
      const { g, places } = await nextHeader(r, pos, id, size, !!fmt);
      if (g < 0) throw new WavError(next >= r.size - 8 ? 'nodata' : 'structure', { why: 'chunk', id }); // nothing after it, or no chunk header found
      if (size === g && size & 1) problems.push({ code: 'noPad', id });
      else if (size !== g) problems.push({ code: 'chunk', id, said: size, is: g });
      if (places > 1) notes.push({ code: 'startGuess', n: places, id });
      size = g; next = pos + 8 + g;
    }
    if (size > HEAD_MAX) throw new WavError('structure', { why: 'head' });
    const raw = await r.read(pos + 8, size + (size & 1)), body = raw.subarray(0, size);
    body.pad = size & 1 && next === pos + 9 + size ? raw[size] : 0; // a pad byte kept as it was
    headBytes += size;
    if (n === 0 && rf64In && id === 'ds64') { if (body.length < 24) throw new WavError('structure', { why: 'ds64' }); ds64 = { riff: u64(body, 0), data: u64(body, 8), frames: u64(body, 16), body }; }
    else if (id === 'fmt ') { if (fmt) throw new WavError('structure', { why: 'twofmt' }); fmt = parseFmt(body); if (!fmt) throw new WavError('nofmt'); pre.push({ id, body }); }
    else pre.push({ id, body });
    pos = next;
  }
  if (!fmt) throw new WavError('nofmt', { dataAt });
  if (!fmt.channels || !fmt.rate || !fmt.blockAlign) throw new WavError('nofmt', { zero: true, dataAt });
  if (!CODECS[fmt.codec]) throw new WavError('codec', { tag: fmt.codec });
  if (!fits(fmt)) throw new WavError('fmtbad', { bits: fmt.bits, channels: fmt.channels, blockAlign: fmt.blockAlign, byteRate: fmt.byteRate, rate: fmt.rate, dataAt });
  if (rf64In && !ds64) throw new WavError('structure', { why: 'ds64' });

  // Where the audio ends: the table at the top of this file, line by line
  const avail = r.size - dataAt, block = fmt.blockAlign;
  if (avail < block) throw new WavError('noaudio');
  const wide = rf64In && said === MAX32;
  const declared = wide ? ds64.data : said;
  const riffSaid = u32(top, 4) === MAX32 && rf64In ? ds64.riff : u32(top, 4), riffEnd = riffSaid + 8;
  const sizes = []; // the size said, and for a 32-bit size what it is when it wrapped
  for (let c = declared; c <= avail && (!sizes.length || !wide); c += U32) sizes.push(c);
  const agrees = declared > 0 && declared <= avail && (riffEnd === dataAt + declared || riffEnd === dataAt + evenly(declared));
  let by = null, len = -1, wrapped = 0, endPad = false; // endPad: a pad byte after the audio, in the file already
  let w = null, tailAt = r.size, restAt = r.size, rest = null; // the chunks after the audio (w, from tailAt), then bytes that are no chunk (rest, from restAt)
  let stubBytes = 0;
  const sayRest = async (kind) => { if (restAt < r.size) rest = { bytes: r.size - restAt, kind: kind || (await tagAt(r, restAt)) || ((await onlyZeros(r, restAt)) ? 'zeros' : 'other') }; };
  for (const [k, c] of sizes.entries()) {
    const end = dataAt + c;
    if (end === r.size || (c & 1 && c % block === 0 && end + 1 === r.size)) { by = 'fileEnd'; len = c; wrapped = k; endPad = end + 1 === r.size; break; }
    const left = r.size - end - (c & 1); // (players skip these few bytes)
    if (k === 0 && c % block === 0 && left > 0 && left < block && !(await headerAt(r, end + (c & 1), false))) { by = 'shortRest'; len = c; endPad = !!(c & 1); tailAt = restAt = end + (c & 1); rest = { bytes: left, kind: 'short' }; break; }
    let t = c & 1 ? await walk(r, end + 1) : null, from = end + 1;
    if (!t || !t.complete) { t = await walk(r, end); from = end; }
    if (t.complete) { by = 'chunks'; len = c; w = t; tailAt = from; wrapped = k; endPad = from > end; break; }
  }
  for (const [k, c] of by ? [] : sizes.entries()) {
    const end = dataAt + c;
    for (const from of c & 1 ? [end + 1, end] : [end]) {
      const t = await walk(r, from);
      // a chunk with a name not known, cut short, counts when the RIFF size ends where that chunk says it does
      const riffSays = t.cut && nameLike(t.cut.id) && [t.cut.at + 8 + t.cut.said, t.cut.at + 8 + evenly(t.cut.said)].includes(riffEnd);
      if (t.cut && !t.cut.known && !riffSays) t.cut = null;
      // cut within the 8 bytes of its header: its name, or, with a RIFF size that ends past the end of the file, the start of one
      const b = t.end + 8 > r.size && c > 0 && c % block === 0 ? await r.peek(t.end, 8) : NONE, head = String.fromCharCode(...b.subarray(0, 4));
      const stub = head && head !== 'data' && (KNOWN.has(head) || (head.length < 4 && riffEnd > r.size && [...KNOWN].some((x) => x.startsWith(head))));
      if (stub || (c > 0 && (t.known || t.cut || (t.ids.length && (t.end === riffEnd || (await tagAt(r, t.end))))))) {
        by = 'cutChunk'; w = t; restAt = t.cut ? r.size : t.end;
        if (stub && head.length < 4) stubBytes = r.size - t.end; // (up to 3 letters of a name: no copy needs them, and after a right header they would be taken for audio)
      } else if (c > 0 && (await tagAt(r, from))) { by = 'tag'; restAt = from; }
      else if (k === 0 && c > 0 && c % block === 0 && agrees && (await onlyZeros(r, from))) { by = 'zeros'; restAt = from; }
      else continue;
      len = c; wrapped = k; tailAt = from; endPad = from > end;
      if (!stubBytes) await sayRest(by === 'zeros' ? 'zeros' : null);
      break;
    }
    if (by) break;
  }
  let left = 0; // audio bytes left out: part of a sample frame
  let searched = 0; // how much of the end was looked through, when the audio reaches further back and something was found
  if (!by) { // the size said does not fit the file: the audio runs to the end, or to what is found near the end
    const f = await findAfterAudio(r, dataAt, block);
    by = f ? f.by : 'toEnd';
    if (f) { tailAt = restAt = f.at; if (by !== 'foundTag') { w = await walk(r, f.at); if (w.cut && !w.cut.known) w.cut = null; restAt = w.cut ? r.size : w.end; } await sayRest(); }
    let raw = tailAt - dataAt, guessed = false;
    // one byte more than whole frames, where an odd-sized data chunk has its pad byte. In 8-bit mono that byte could be
    // one more sample: it is taken as the pad byte only when it is 0, and that is said. In other formats (24-bit mono) it
    // is no whole sample: before a chunk it is the pad byte, at the end of the file it is when it is 0
    if ((raw - 1) & 1 && (raw - 1) % block === 0) {
      const zero = (await r.read(tailAt - 1, 1))[0] === 0;
      if (zero || (f && block > 1)) { raw--; endPad = true; guessed = zero && (block === 1 || !f); }
    }
    len = raw - (raw % block);
    left = raw - len; // part of a sample frame at the end (the recording stopped mid-write)
    if (f && len & 1 && left && !(raw & 1)) { left--; endPad = true; } // ... and then the pad byte before the next chunk
    problems.push({ code: declared === 0 ? 'data0' : said === MAX32 && !rf64In ? 'dataFF' : declared > avail ? 'dataPast' : 'dataShort', where: wide ? 'ds64' : 'data', said: declared, avail, is: len });
    if (left) problems.push({ code: 'partial', bytes: left });
    if (guessed) problems.push({ code: 'padGuess' });
    // the audio runs further back than the bytes searched and no chunk was found in them: a chunk after the audio larger
    // than that (its header before them) cannot be told from audio, so the length taken is said with how far was looked
    // (2026-12-10 review: a LIST of 1.5 MiB after the audio was counted as audio without a word). With a chunk or a tag
    // found in them the same holds for one that starts further back (2026-12-24 review: that LIST with a small one or an
    // ID3 tag after it): said as a note, since a long recording with a small chunk at its end is the usual case
    const further = r.size - dataAt > TAIL_SEARCH;
    if (f && further) searched = TAIL_SEARCH;
    if (!f && further) problems.push({ code: 'tailUnsearched', searched: TAIL_SEARCH, is: len });
    else if (!f) notes.push({ code: 'toEnd' });
    else if (by === 'foundTag') notes.push({ code: 'foundTag' });
    if (!f && agrees) notes.push({ code: 'stale', bytes: avail - declared });
  } else {
    if (wrapped) problems.push({ code: 'dataWrap', said: declared, is: len, k: wrapped });
    if (len & 1 && w && !endPad) problems.push({ code: 'noPad', id: 'data' });
  }
  if (!len) throw new WavError('noaudio');
  let dropped = null; // a chunk cut short with too little of it left
  if (w && w.cut && w.cut.is < (CUT_MIN[w.cut.id] || 1)) { dropped = { id: w.cut.id, bytes: w.cut.is + 8 }; w.cut = null; }
  if (dropped) problems.push({ code: 'tailDrop', id: dropped.id, bytes: dropped.bytes });
  if (w && w.cut) problems.push({ code: 'tailCut', id: w.cut.id, said: w.cut.said, is: w.cut.is });
  // pad bytes missing after odd chunks between the audio and what follows it: written into the copy. The one after the last
  // chunk of the file (or after the audio, when nothing follows it) alone is no reason for a copy (programs read such a
  // file as it is), but a copy that is made gets it too
  const chunksTo = dropped ? w.end : restAt, gaps = w ? w.gaps.filter((g) => g < chunksTo) : [];
  const lastPad = w && w.ids.length && !w.cut ? w.gaps.includes(chunksTo) : (!w || !(w.ids.length || w.cut)) && len & 1 && !endPad;
  const inside = []; // the chunks after the audio as ranges, a pad byte wanted after each but the last
  if (w) for (const [k, g] of [...gaps, w.cut ? w.cut.at : chunksTo].entries()) { const a = k ? gaps[k - 1] : tailAt; if (g > a) inside.push({ from: a, to: g, pad: k < gaps.length }); }
  for (const g of gaps) problems.push({ code: 'noPad', id: w.ids[w.at.includes(g) ? w.at.indexOf(g) - 1 : w.ids.length - 1] });
  // looked for because the data size is of no use, and found by a name this page does not know: its bytes could be sound
  // that happens to read as a chunk, so it is said that they are not counted
  if (w && by.startsWith('found')) {
    const all = [...w.ids.map((id, k) => ({ id, bytes: (w.at[k + 1] ?? w.end) - w.at[k] })), ...(w.cut ? [{ id: w.cut.id, bytes: w.cut.is + 8 }] : [])], own = all.filter((x) => !KNOWN.has(x.id));
    if (own.length) notes.push({ code: 'ownName', n: own.length, ids: own.map((x) => x.id), bytes: own.reduce((a, x) => a + x.bytes, 0) });
  }
  if (rest) notes.push({ code: 'rest', bytes: rest.bytes, kind: rest.kind });
  if (searched) notes.push({ code: 'tailSearched', searched });
  const frames = Math.floor(len / block);
  const tail = w ? [...w.ids, ...(w.cut ? [w.cut.id] : [])] : [], chunkLen = chunksTo - tailAt + gaps.length, restLen = stubBytes || dropped ? 0 : r.size - restAt;
  const cutPad = w && w.cut ? w.cut.is & 1 : 0; // a chunk cut short to an odd size gets a pad byte

  // The output: one file, or (over 4 GiB, split) several RIFF files. Every accepted codec has fixed-size frames,
  // so the sample count (fact, ds64) is the frame count.
  const chunkBytes = (id, body) => { const c = new Uint8Array(8 + body.length + (body.length & 1)); ascii(c, 0, id); put32(c, 4, body.length); c.set(body, 8); if (body.length & 1) c[8 + body.length] = body.pad || 0; return c; };
  const withFact = (list, n) => list.map((c) => { if (c.id !== 'fact' || c.body.length < 4) return c; const b = c.body.slice(); put32(b, 0, Math.min(n, MAX32)); return { id: c.id, body: b }; });
  const factIn = pre.find((c) => c.id === 'fact');
  if (factIn && factIn.body.length >= 4 && u32(factIn.body, 0) !== Math.min(frames, MAX32)) problems.push({ code: 'fact', said: u32(factIn.body, 0), is: frames });
  if (pre.some((c) => c.id === 'ds64')) throw new WavError('structure', { why: 'ds64' });
  const dsLen = rf64In ? Math.max(28, ds64.body.length) : 28;
  let reserved = 0; // bytes of a JUNK chunk the ds64 chunk replaces

  const build = (rf, chunks, dataFrom, dataLen, last, padEnd = false) => { // padEnd: with the pad byte the file lacks at its end
    const fr = Math.floor(dataLen / block);
    let list = withFact(chunks, fr);
    if (rf && !rf64In && list[0] && list[0].id === 'JUNK' && list[0].body.length === 28) { list = list.slice(1); reserved = 28; } // the space EBU 3306 reserves for ds64
    const head = list.map((c) => chunkBytes(c.id, c.body));
    const nothingAfter = !chunkLen, pad = dataLen & 1 && (!last || endPad || !nothingAfter || padEnd) ? 1 : 0, endAdd = last && padEnd && !nothingAfter ? 1 : 0;
    const n = 12 + (rf ? 8 + dsLen : 0) + head.reduce((a, b) => a + b.length, 0) + 8;
    const riff = n + dataLen + pad + (last ? chunkLen + cutPad + endAdd : 0) - 8, size = riff + 8 + (last ? restLen : 0); // (bytes that are no chunk stay outside the RIFF size)
    const top = new Uint8Array(12); ascii(top, 0, rf ? (rf64In ? magic : 'RF64') : 'RIFF'); put32(top, 4, rf ? MAX32 : riff); ascii(top, 8, 'WAVE');
    const parts = [{ bytes: top }];
    if (rf) {
      const ds = new Uint8Array(8 + dsLen); if (rf64In) ds.set(ds64.body.subarray(0, dsLen), 8);
      ascii(ds, 0, 'ds64'); put32(ds, 4, dsLen); put64(ds, 8, riff); put64(ds, 16, dataLen); if (magic !== 'BW64') put64(ds, 24, fr); if (!rf64In) put32(ds, 32, 0);
      parts.push({ bytes: ds });
    }
    for (const b of head) parts.push({ bytes: b });
    // RF64 keeps a 32-bit data size the file already had right (EBU 3306 lets it hold the size when it fits)
    const dh = new Uint8Array(8); ascii(dh, 0, 'data'); put32(dh, 4, rf ? (rf64In && said !== MAX32 && said === dataLen ? said : MAX32) : dataLen);
    parts.push({ bytes: dh }, { from: dataFrom, to: dataFrom + dataLen });
    if (pad) parts.push(endPad && last ? { from: tailAt - 1, to: tailAt } : { bytes: new Uint8Array(1) }); // (the pad byte of the file: the last one before what follows)
    if (last && chunkLen) {
      for (const x of inside) { parts.push({ from: x.from, to: x.to }); if (x.pad) parts.push({ bytes: new Uint8Array(1) }); }
      if (w.cut) {
        const h = new Uint8Array(8); ascii(h, 0, w.cut.id); put32(h, 4, w.cut.is);
        parts.push({ bytes: h }, { from: w.cut.at + 8, to: restAt });
        if (cutPad) parts.push({ bytes: new Uint8Array(1) });
      }
      if (endAdd) parts.push({ bytes: new Uint8Array(1) });
    }
    if (last && restLen) parts.push({ from: restAt, to: r.size });
    return { parts, size, riff, frames: fr };
  };
  const preLen = pre.reduce((a, c) => a + 8 + c.body.length + (c.body.length & 1), 0);
  const riffTotal = 12 + preLen + 8 + len + (len & 1) + chunkLen + cutPad + 1;
  const fitsRiff = riffTotal - 8 <= MAX32 && len <= MAX32;
  const found = problems.slice(), dummy = magic === 'BW64';
  let mode, outputs, unchanged;
  const make = async (padEnd) => {
    problems.length = 0; problems.push(...found);
    mode = rf64In ? 'rf64' : 'riff';
    if (!fitsRiff && !rf64In && big === 'split') {
      // parts at frame boundaries, each at most 4 GiB - 1 byte (so it also fits a FAT32 drive); the first keeps the
      // chunks that came before the audio, the last the chunks after it; the others carry the format (and fact)
      const per = Math.floor((MAX32 - 12 - preLen - 8 - chunkLen - cutPad - restLen - 2) / block) * block;
      if (per < block) throw new WavError('structure', { why: 'tailBig' });
      outputs = [];
      for (let off = 0; off < len; off += per) outputs.push(build(false, off === 0 ? pre : pre.filter((c) => c.id === 'fmt ' || c.id === 'fact'), dataAt + off, Math.min(per, len - off), off + per >= len, padEnd));
      mode = 'split';
      problems.push({ code: 'big', to: 'split', parts: outputs.length });
    } else {
      if (!fitsRiff && !rf64In) { mode = 'rf64'; problems.push({ code: 'big', to: 'rf64' }); }
      outputs = [build(mode === 'rf64', pre, dataAt, len, true, padEnd)];
    }
    const o = outputs[0], whole = restLen > 0 && riffSaid === o.size - 8; // (a RIFF size that counts the bytes after the last chunk too is right as well)
    if (rf64In) { // the 64-bit values the file had
      if (whole) put64(o.parts[1].bytes, 8, riffSaid);
      else if (ds64.riff !== o.riff) problems.push({ code: 'riff', where: 'ds64', said: ds64.riff, is: o.riff });
      if (magic === 'RF64' && ds64.frames !== frames) problems.push({ code: 'frames', said: ds64.frames, is: frames });
    }
    if (mode === 'riff') {
      // a RIFF size that also counts a missing last pad byte is right too
      if (whole || (riffSaid === o.riff + 1 && o.size & 1 && !restLen && !problems.length)) put32(o.parts[0].bytes, 4, riffSaid);
      else if (riffSaid !== o.riff) problems.push({ code: 'riff', where: 'RIFF', said: riffSaid, is: o.riff });
    }
    unchanged = outputs.length === 1 && await sameAsInput(r, o.parts);
    if (unchanged) problems.length = 0;
    else {
      if (dummy) o.parts[1].bytes.fill(0, 24, 32); // the dummy value: ignored when read, 0 when written
      if (!problems.length) problems.push({ code: 'layout' }); // a change none of the checks above names (should not happen)
    }
  };
  await make(false);
  if (!unchanged && lastPad) await make(true);
  if (fmt.byteRate !== fmt.rate * block) notes.push({ code: 'byteRate', said: fmt.byteRate, is: fmt.rate * block, block });
  const format = { codec: CODECS[fmt.codec], channels: fmt.channels, rate: fmt.rate, bits: bitsOf(fmt), blockAlign: block, container: magic };
  return {
    unchanged, problems, notes, format, mode, frames, audioBytes: len, seconds: frames / fmt.rate, by,
    saidSeconds: said === MAX32 && !wide ? null : Math.floor(declared / block) / fmt.rate, // what the old header claimed (none for the placeholder 0xFFFFFFFF)
    kept: [...pre.filter((c) => c.id !== 'fmt ').map((c) => c.id), ...tail].slice(reserved ? 1 : 0), dataAt,
    leftOut: { audio: left, name: stubBytes, chunk: dropped ? dropped.bytes : 0, reserved }, // bytes of the original that are in no copy: part of a frame, the first letters of a chunk name, a chunk cut short with too little left, the body of a JUNK chunk ds64 replaces
    // parts: the new bytes and the ranges of the original, in order (the Blob is made of exactly these)
    outputs: outputs.map((o) => ({ size: o.size, frames: o.frames, seconds: o.frames / fmt.rate, parts: o.parts,
      get blob() { return unchanged ? null : (this._b ||= new Blob(o.parts.map((p) => p.bytes || blob.slice(p.from, p.to)), { type: 'audio/wav' })); } })),
  };
}

async function sameAsInput(r, parts) {
  let p = 0;
  for (const s of parts) {
    if (s.bytes) { const b = await r.read(p, s.bytes.length); if (b.length !== s.bytes.length || b.some((v, i) => v !== s.bytes[i])) return false; p += s.bytes.length; }
    else { if (s.from !== p) return false; p = s.to; }
  }
  return p === r.size;
}

// How much of the end of the audio is one value held: bytes of 0 (space set aside and not filled, or digital silence), or
// in 8-bit PCM bytes of 128, which is what silence is there. Read backwards from the end of the audio and stopped at the
// first other byte, so sound that goes on to the end costs one small read.
// q: { value: 0, 128 or null, bytes, done }; given back to go on from where it stopped (after `limit` more bytes, or when
// pace stopped it: q then says how far it got). p: what planRepair gave.
// Called again with a q that is being counted, it waits for that count to end and goes on from there.
const counting = new WeakMap(); // q -> the count going on
export function quietEnd(blob, p, { q = { value: undefined, bytes: 0, done: false }, ...o } = {}) {
  const before = counting.get(q), next = () => countQuiet(blob, p, q, o);
  const mine = before ? before.then(next, next) : next();
  counting.set(q, mine);
  return mine;
}
async function countQuiet(blob, p, q, { limit = Infinity, pace = async () => {} }) {
  const end = p.dataAt + p.audioBytes, most = Math.min(p.audioBytes, q.bytes + limit);
  for (let step = q.bytes ? PIECE : 4096; !q.done && q.bytes < most; step = Math.min(PIECE, step * 4)) {
    const to = end - q.bytes, from = Math.max(p.dataAt, to - step), b = new Uint8Array(await blob.slice(from, to).arrayBuffer());
    if (b.length !== to - from) throw new Error('read less than asked for');
    if (q.value === undefined) { const v = b[b.length - 1]; q.value = v === 0 || (v === 128 && p.format.bits === 8 && p.format.codec === 'PCM') ? v : null; }
    let i = b.length;
    if (q.value !== null) while (i > 0 && b[i - 1] === q.value) i--;
    q.bytes += b.length - i;
    q.done = i > 0 || q.bytes === p.audioBytes;
    await pace({ what: 'quiet', done: q.bytes, total: p.audioBytes });
  }
  return q;
}

// A small example: 2.5 seconds of a falling tone (16-bit, mono, 8,000 Hz) as a recorder leaves it when it stops while it
// writes: both sizes 0, and the first byte of one more sample at the end
export function exampleWav() {
  const n = 20000, b = new Uint8Array(44 + n * 2 + 1), v = new DataView(b.buffer);
  ascii(b, 0, 'RIFF'); ascii(b, 8, 'WAVE'); ascii(b, 12, 'fmt '); put32(b, 16, 16); v.setUint16(20, 1, true); v.setUint16(22, 1, true); put32(b, 24, 8000); put32(b, 28, 16000); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ascii(b, 36, 'data');
  for (let i = 0, a = 0; i < n; i++) { a += (2 * Math.PI * (660 - 330 * (i / n))) / 8000; v.setInt16(44 + i * 2, Math.round(9000 * Math.min(1, i / 200) * (1 - (0.8 * i) / n) * Math.sin(a)), true); }
  b[b.length - 1] = 7;
  return b;
}
