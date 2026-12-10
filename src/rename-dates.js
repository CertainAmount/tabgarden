// Rename Photos by Date Taken: the date reader. For one photo or video it reads the dates a new name can be made from,
// and nothing else: no picture is decoded, no file is written. No library, no network, no DOM (the page's worker and the
// Node tests use it). Only the parts that hold dates are read, through Blob.slice(), so a large video is not loaded.
//
// Photos (Exif, CIPA DC-008 "Exif Version 2.31", F. Tags Relating to Date and Time): DateTimeOriginal (0x9003),
// DateTimeDigitized (0x9004) in the Exif IFD and DateTime (0x0132) in IFD0, each "YYYY:MM:DD HH:MM:SS" (a clock time with
// no time zone), with their fractions of a second (SubSecTimeOriginal 0x9291, SubSecTimeDigitized 0x9292, SubSecTime
// 0x9290) and their offsets from UTC (OffsetTimeOriginal 0x9011, OffsetTimeDigitized 0x9012, OffsetTime 0x9010,
// "+HH:MM"). A date of blanks or zeros is "unknown" (the standard: "When the field is left blank, it is treated as
// unknown"); a text that is not a real date is kept as `bad` so the page can say why it was passed over.
// Where the Exif block is: JPEG APP1 "Exif\0\0"; PNG eXIf chunk; WebP EXIF chunk; HEIC/HEIF the item of type Exif
// (iinf, iloc; its first 4 bytes give the offset of the TIFF header); a TIFF file, and camera raw files built as TIFF
// (DNG, CR2, NEF, ARW …), are the block themselves: IFD0 and its Exif IFD are read where they are in the file. A date
// tag in IFD0 is also taken (TIFF/EP puts DateTimeOriginal there); the Exif IFD's wins.
//
// Videos (ISO base media / QuickTime: MP4, MOV): the movie header (moov/mvhd) creation time, seconds since 1904-01-01
// 00:00 (Apple, QuickTime File Format, "Movie header atom" and "Calendar date and time values"; version 0: 32 bits,
// version 1: 64 bits). Apple asks for it in UTC; a value of 0 is taken as no date. And Apple's metadata key
// com.apple.quicktime.creationdate (moov/meta, or moov/udta/meta as ffmpeg writes it, with keys and ilst), a text with
// the clock time and its offset, when there.
//
// readDates(blob) -> { kind, exif, video }
//   kind: jpeg | png | webp | heic | tiff | video | other (a kind this version reads no date from: GIF, BMP, CR3 …)
//   exif: null or { dto, dtd, dt, subO, subD, sub, offO, offD, off, bad: [{ field, value }] } (each a text or null)
//   video: null or { mvhd: null | { version, value, ms } (ms: the time in ms since 1970 UTC, null when value is 0),
//                    apple: null | { text, wall, offset } (wall: "YYYY:MM:DD HH:MM:SS" as written, offset "+HH:MM" or null) }
// Errors: RenameError with a code: empty, cut (the file ends inside a part it says is longer), damaged (with why),
// limit (with why and limit: more than this page reads before the picture).
export class RenameError extends Error {
  constructor(code, info = {}) { super(code + (info.why ? ': ' + info.why : '')); this.code = code; this.info = info; }
}

// the limits of one file's reading (each: what a real file holds is far less)
export const READ_LIMITS = {
  head: 16 << 20,      // bytes of JPEG blocks walked before the picture data (16 MB)
  segments: 10000,     // JPEG segments
  chunks: 200000,      // PNG or WebP chunks
  boxes: 100000,       // boxes at one level of an ISO file
  entries: 4096,       // entries of one TIFF directory
  item: 16 << 20,      // an Exif item of a HEIC file
  meta: 64 << 20,      // a HEIC meta box, or a video's moov/meta or moov/udta box read whole
  keys: 10000,         // keys of a video's metadata
};
const MB = (n) => `${Math.round(n / 1048576)} MB`;

// ---------- a Blob read through a window ----------
// Walking many small headers costs one slice() per window of 1 MB, not one per header. Copies are returned.
const WIN = 1 << 20;
function source(blob) {
  let c = null;
  return {
    size: blob.size,
    async get(off, len) {
      if (off < 0 || off >= blob.size || len <= 0) return new Uint8Array(0);
      const end = Math.min(off + len, blob.size);
      if (end - off > WIN) return new Uint8Array(await blob.slice(off, end).arrayBuffer());
      if (!c || off < c.off || end > c.off + c.buf.length) c = { off, buf: new Uint8Array(await blob.slice(off, Math.min(blob.size, off + WIN)).arrayBuffer()) };
      return c.buf.slice(off - c.off, end - c.off);
    },
  };
}
// the same over bytes already read (an Exif block)
const bytesSource = (b) => ({ size: b.length, get: async (off, len) => (off < 0 || off >= b.length || len <= 0 ? new Uint8Array(0) : b.subarray(off, Math.min(b.length, off + len))) });

const u16 = (b, o, le) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
const u32 = (b, o, le) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
const str = (b, o, n) => { let s = ''; for (let i = o; i < Math.min(b.length, o + n); i++) s += String.fromCharCode(b[i]); return s; };
const damaged = (why) => new RenameError('damaged', { why });

// ---------- dates ----------
const EXIF_DATE = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/;
// "2026:10:12 14:03:22" when it is a real date and time, else null (2026:02:30 and 24:00:00 are not)
export function exifDate(text) {
  const m = EXIF_DATE.exec(text || '');
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const t = new Date(Date.UTC(2000, mo - 1, d)); t.setUTCFullYear(y);
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? text : null;
}
const unknownDate = (t) => /^[\s:]*$/.test(t) || /^0000:00:00 00:00:00$/.test(t); // blanks (the standard's unknown) or zeros
const SUB = /^\d{1,9}$/, OFFSET = /^([+-])(\d\d):(\d\d)$/;
// "+09:00" -> 540 minutes, or null (outside -12:00 … +14:00, the range of the world's time zones)
export function offsetMinutes(text) {
  const m = OFFSET.exec(text || '');
  if (!m || +m[3] > 59) return null;
  const v = (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]);
  return v < -720 || v > 840 ? null : v;
}

// ---------- TIFF (an Exif block, or a whole TIFF file) ----------
const TAGS = { 0x0132: 'dt', 0x9003: 'dto', 0x9004: 'dtd', 0x9010: 'off', 0x9011: 'offO', 0x9012: 'offD', 0x9290: 'sub', 0x9291: 'subO', 0x9292: 'subD' };
const NAMES = { dto: 'DateTimeOriginal', dtd: 'DateTimeDigitized', dt: 'DateTime', subO: 'SubSecTimeOriginal', subD: 'SubSecTimeDigitized', sub: 'SubSecTime', offO: 'OffsetTimeOriginal', offD: 'OffsetTimeDigitized', off: 'OffsetTime' };
export const FIELD_NAMES = NAMES;
async function readIfd(src, at, le) {
  if (!at || at + 2 > src.size) return null;
  const n = u16(await src.get(at, 2), 0, le);
  if (n > READ_LIMITS.entries) throw damaged(`a directory of ${n.toLocaleString('en-US')} entries, more than the ${READ_LIMITS.entries.toLocaleString('en-US')} this page reads`);
  const b = await src.get(at + 2, n * 12);
  if (b.length < n * 12) return null;
  const list = [];
  for (let i = 0; i < n; i++) { const e = i * 12; list.push({ tag: u16(b, e, le), type: u16(b, e + 2, le), count: u32(b, e + 4, le), raw: b.subarray(e + 8, e + 12), value: u32(b, e + 8, le) }); }
  return list;
}
// the text of an ASCII entry (up to its first NUL), at most 64 bytes of it
async function asciiOf(src, e, le) {
  if (e.type !== 2 || !e.count) return null;
  const n = Math.min(e.count, 64);
  const b = e.count <= 4 ? e.raw.subarray(0, n) : await src.get(u32(e.raw, 0, le), n);
  let s = '';
  for (let i = 0; i < b.length && b[i]; i++) s += String.fromCharCode(b[i]);
  return s;
}
async function tiffDates(src) {
  const h = await src.get(0, 8);
  if (h.length < 8) throw damaged('a short Exif block');
  const bo = str(h, 0, 2), le = bo === 'II';
  if ((bo !== 'II' && bo !== 'MM') || u16(h, 2, le) !== 42) throw damaged('an Exif block with a damaged header');
  const ifd0 = await readIfd(src, u32(h, 4, le), le);
  if (!ifd0) throw damaged('an Exif directory that does not fit in its block');
  const ptr = ifd0.find((e) => e.tag === 0x8769 && (e.type === 4 || e.type === 13));
  const exif = ptr ? await readIfd(src, ptr.value, le) : null;
  const out = { dto: null, dtd: null, dt: null, subO: null, subD: null, sub: null, offO: null, offD: null, off: null, bad: [] };
  // IFD0 first, then the Exif IFD over it
  for (const dir of [ifd0, exif]) for (const e of dir || []) {
    const k = TAGS[e.tag];
    if (!k) continue;
    const t = await asciiOf(src, e, le);
    if (t == null) continue;
    const v = t.trim();
    // (a field left blank or unreadable in the Exif IFD does not take away the same field read in IFD0)
    if (k === 'dto' || k === 'dtd' || k === 'dt') {
      if (unknownDate(t)) continue;
      if (exifDate(v)) out[k] = v; else out.bad.push({ field: NAMES[k], value: v.slice(0, 32) });
    } else if (k.startsWith('sub')) { if (SUB.test(v)) out[k] = v; } else if (offsetMinutes(v) != null) out[k] = v;
  }
  return out;
}

// ---------- the containers ----------
async function jpegExif(src) {
  let walked = 0;
  for (let i = 2, n = 0; ;) {
    const h = await src.get(i, 4);
    if (h.length < 2) throw new RenameError('cut');
    if (h[0] !== 0xff) throw damaged('a JPEG marker was expected');
    const m = h[1];
    if (m === 0xff) { // fill bytes: a run of 0xFF read a window at a time, counted with the bytes walked (a file of 0xFF
      // alone ends at the limit, in steps of 64 KB, not one read per byte)
      const run = await src.get(i + 1, 65536);
      if (!run.length) throw new RenameError('cut');
      let k = 0;
      while (k < run.length && run[k] === 0xff) k++;
      i += k; walked += k;
      if (walked > READ_LIMITS.head) throw new RenameError('limit', { why: 'head', limit: READ_LIMITS.head });
      continue;
    }
    if (++n > READ_LIMITS.segments) throw new RenameError('limit', { why: 'segments', limit: READ_LIMITS.segments });
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) return null; // the picture (or its end) comes before any Exif block
    if (h.length < 4) throw new RenameError('cut');
    const len = u16(h, 2, false);
    if (len < 2 || i + 2 + len > src.size) throw new RenameError('cut');
    walked += 2 + len;
    if (walked > READ_LIMITS.head) throw new RenameError('limit', { why: 'head', limit: READ_LIMITS.head });
    if (m === 0xe1 && len >= 8) {
      const sig = await src.get(i + 4, 6);
      if (str(sig, 0, 6) === 'Exif\0\0') return tiffDates(bytesSource(await src.get(i + 10, len - 8)));
    }
    i += 2 + len;
  }
}
async function pngExif(src) {
  for (let i = 8, n = 0; ;) {
    if (++n > READ_LIMITS.chunks) throw new RenameError('limit', { why: 'chunks', limit: READ_LIMITS.chunks });
    const h = await src.get(i, 8);
    if (h.length < 8) throw new RenameError('cut');
    const len = u32(h, 0, false), type = str(h, 4, 4);
    if (i + 12 + len > src.size) throw new RenameError('cut');
    if (type === 'eXIf') {
      if (len > READ_LIMITS.item) throw new RenameError('limit', { why: 'item', limit: READ_LIMITS.item });
      const d = await src.get(i + 8, len), pre = str(d, 0, 6) === 'Exif\0\0' ? 6 : 0;
      return tiffDates(bytesSource(d.subarray(pre)));
    }
    if (type === 'IEND') return null;
    i += 12 + len;
  }
}
async function webpExif(src) {
  const h = await src.get(0, 12), end = Math.min(src.size, 8 + u32(h, 4, true));
  for (let i = 12, n = 0; i + 8 <= end;) {
    if (++n > READ_LIMITS.chunks) throw new RenameError('limit', { why: 'chunks', limit: READ_LIMITS.chunks });
    const c = await src.get(i, 8), len = u32(c, 4, true);
    if (i + 8 + len > end) throw new RenameError('cut');
    if (str(c, 0, 4) === 'EXIF') {
      if (len > READ_LIMITS.item) throw new RenameError('limit', { why: 'item', limit: READ_LIMITS.item });
      const d = await src.get(i + 8, len), pre = str(d, 0, 6) === 'Exif\0\0' ? 6 : 0;
      return tiffDates(bytesSource(d.subarray(pre)));
    }
    i += 8 + len + (len & 1);
  }
  return null;
}
// the boxes from `from` to `to` of a source, one level: [{ type, off, hl, end }] (hl: the header's length); until: stop
// after the first box of that type (a fragmented video has thousands of boxes after its moov at the top level)
async function boxesOf(src, from, to, until = null) {
  const out = [];
  for (let o = from; o + 8 <= to;) {
    if (out.length >= READ_LIMITS.boxes) throw new RenameError('limit', { why: 'boxes', limit: READ_LIMITS.boxes });
    const h = await src.get(o, 16);
    let size = u32(h, 0, false), hl = 8;
    if (size === 1) { if (h.length < 16) throw new RenameError('cut'); size = u32(h, 8, false) * 2 ** 32 + u32(h, 12, false); hl = 16; } else if (size === 0) size = to - o;
    if (size < hl) throw damaged('a box shorter than its header');
    if (o + size > to) throw new RenameError('cut');
    out.push({ type: str(h, 4, 4), off: o, hl, end: o + size });
    if (until && out[out.length - 1].type === until) break;
    o += size;
  }
  return out;
}
const nested = (src, box, skip = 0) => boxesOf(src, box.off + box.hl + skip, box.end);
async function heifExif(src) {
  const top = await boxesOf(src, 0, src.size, 'meta'), meta = top.find((b) => b.type === 'meta');
  if (!meta) return null;
  if (meta.end - meta.off > READ_LIMITS.meta) throw new RenameError('limit', { why: 'meta', limit: READ_LIMITS.meta });
  const mb = await src.get(meta.off, meta.end - meta.off), m = bytesSource(mb);
  const kids = await boxesOf(m, meta.hl + 4, mb.length); // meta is a full box: version and flags first
  const iinf = kids.find((k) => k.type === 'iinf'), iloc = kids.find((k) => k.type === 'iloc'), idat = kids.find((k) => k.type === 'idat');
  if (!iinf || !iloc) return null;
  let exifId = null;
  for (const e of await boxesOf(m, iinf.off + iinf.hl + 4 + (mb[iinf.off + iinf.hl] === 0 ? 2 : 4), iinf.end)) {
    if (e.type !== 'infe') continue;
    const v = mb[e.off + e.hl], p = e.off + e.hl + 4;
    if (v < 2 || p + (v === 2 ? 8 : 10) > e.end) continue; // (id, protection index, type)
    const id = v === 2 ? u16(mb, p, false) : u32(mb, p, false), type = str(mb, p + (v === 2 ? 2 : 4) + 2, 4);
    if (type === 'Exif') { exifId = id; break; }
  }
  if (exifId == null) return null;
  // iloc (ISO/IEC 14496-12 8.11.3): sizes of offset, length, base offset and index, then the items and their extents
  let p = iloc.off + iloc.hl;
  const v = mb[p]; p += 4;
  const rn = (n) => { if (p + n > iloc.end) throw damaged('an item list longer than its box'); let x = 0; for (let i = 0; i < n; i++) x = x * 256 + mb[p + i]; p += n; return x; };
  const os = mb[p] >> 4, ls = mb[p] & 15, bs = mb[p + 1] >> 4, is = v === 1 || v === 2 ? mb[p + 1] & 15 : 0; p += 2;
  const count = v < 2 ? rn(2) : rn(4);
  for (let i = 0; i < count; i++) {
    const id = v < 2 ? rn(2) : rn(4), method = v === 1 || v === 2 ? rn(2) & 15 : 0; rn(2);
    const base = rn(bs), n = rn(2), ext = [];
    if (id === exifId && n > 64) throw damaged('more than 64 pieces in one Exif item');
    for (let k = 0; k < n; k++) { rn(is); const o = rn(os), l = rn(ls); if (id === exifId) ext.push([base + o, l]); }
    if (id !== exifId) continue;
    if (!ext.length) return null;
    const total = ext.reduce((s, [, l]) => s + l, 0);
    if (total > READ_LIMITS.item) throw new RenameError('limit', { why: 'item', limit: READ_LIMITS.item });
    const d = new Uint8Array(total);
    let q = 0;
    for (const [o, l] of ext) {
      let piece;
      if (method === 1) { if (!idat || idat.off + idat.hl + o + l > idat.end) throw damaged('an Exif item outside its idat box'); piece = mb.subarray(idat.off + idat.hl + o, idat.off + idat.hl + o + l); }
      else if (method === 0) { if (!l || o + l > src.size) throw new RenameError('cut'); piece = await src.get(o, l); }
      else throw damaged('an Exif item stored by reference to another item');
      d.set(piece, q); q += piece.length;
    }
    if (d.length < 4) throw damaged('an Exif item with a damaged header');
    const skip = 4 + u32(d, 0, false);
    if (skip > d.length) throw damaged('an Exif item with a damaged header');
    // (a public motion photo's item says 0 and then holds "Exif\0\0" before its TIFF header; exiftool reads no Exif from
    // it either: named as it is, not read)
    if (str(d, skip, 6) === 'Exif\0\0') throw damaged(`an Exif item whose first 4 bytes say its data starts at ${skip - 4}, where "Exif" comes before the data instead`);
    return tiffDates(bytesSource(d.subarray(skip)));
  }
  return null;
}

// ---------- videos ----------
const EPOCH_1904 = 2082844800; // seconds from 1904-01-01 to 1970-01-01, both 00:00 UTC
const APPLE_KEY = 'com.apple.quicktime.creationdate';
// "2026-10-12T14:03:22+0900" (or +09:00, Z, with a fraction of a second) -> { wall, offset }; null when not that form
export function appleDate(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:[.,]\d+)?(Z|[+-]\d\d:?\d\d)?$/.exec(String(text || '').trim());
  if (!m) return null;
  const wall = exifDate(`${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6]}`);
  if (!wall) return null;
  let offset = null;
  if (m[7] === 'Z') offset = '+00:00';
  else if (m[7]) { const o = m[7].replace(':', ''); offset = `${o.slice(0, 3)}:${o.slice(3)}`; if (offsetMinutes(offset) == null) offset = null; }
  return { wall, offset };
}
async function videoDates(src) {
  const top = await boxesOf(src, 0, src.size, 'moov'), moov = top.find((b) => b.type === 'moov');
  const out = { mvhd: null, apple: null };
  if (!moov) return out;
  for (const k of await nested(src, moov)) {
    if (k.type === 'mvhd') {
      const b = await src.get(k.off + k.hl, 12), v = b[0];
      if (b.length < 8 || (v === 1 && b.length < 12)) throw new RenameError('cut');
      const value = v === 1 ? u32(b, 4, false) * 2 ** 32 + u32(b, 8, false) : u32(b, 4, false);
      const s = value - EPOCH_1904, ms = value === 0 || !Number.isSafeInteger(value) || Math.abs(s) > 8.64e12 ? null : s * 1000;
      out.mvhd = { version: v, value: Number.isSafeInteger(value) ? value : null, ms };
    }
    if (k.type === 'meta' && !out.apple) out.apple = await appleCreation(src, k);
    // (ffmpeg writes the same keys in moov/udta/meta)
    if (k.type === 'udta' && !out.apple) for (const u of await nested(src, k)) if (u.type === 'meta' && !out.apple) out.apple = await appleCreation(src, u);
  }
  return out;
}
// moov/meta (QuickTime metadata: hdlr, keys, ilst): the value of the key com.apple.quicktime.creationdate. A broken
// metadata box gives no date from it (the movie header's time is still used); only a limit passed is said as such.
async function appleCreation(src, meta) {
  try { return await appleKey(src, meta); } catch (e) { if (e instanceof RenameError && e.code !== 'limit') return null; throw e; }
}
async function appleKey(src, meta) {
  if (meta.end - meta.off > READ_LIMITS.meta) throw new RenameError('limit', { why: 'meta', limit: READ_LIMITS.meta });
  const mb = await src.get(meta.off, meta.end - meta.off), m = bytesSource(mb);
  // QuickTime writes meta as a plain box, ISO files as a full box (4 bytes of version and flags first)
  const full = str(mb, meta.hl + 4, 4) !== 'hdlr' && str(mb, meta.hl + 8, 4) === 'hdlr';
  const kids = await boxesOf(m, meta.hl + (full ? 4 : 0), mb.length);
  const keys = kids.find((k) => k.type === 'keys'), ilst = kids.find((k) => k.type === 'ilst');
  if (!keys || !ilst) return null;
  let p = keys.off + keys.hl + 4, index = 0;
  const n = u32(mb, p, false); p += 4;
  if (n > READ_LIMITS.keys) throw new RenameError('limit', { why: 'keys', limit: READ_LIMITS.keys });
  for (let i = 1; i <= n && p + 8 <= keys.end; i++) {
    const size = u32(mb, p, false);
    if (size < 8 || p + size > keys.end) break;
    if (size - 8 === APPLE_KEY.length && str(mb, p + 8, size - 8) === APPLE_KEY) { index = i; break; }
    p += size;
  }
  if (!index) return null;
  for (const item of await boxesOf(m, ilst.off + ilst.hl, ilst.end)) {
    if (u32(mb, item.off + 4, false) !== index) continue;
    for (const d of await boxesOf(m, item.off + item.hl, item.end)) {
      if (d.type !== 'data' || d.end - d.off < d.hl + 8) continue;
      const type = u32(mb, d.off + d.hl, false) & 0xffffff; // well-known type 1: UTF-8
      if (type !== 1) continue;
      const text = new TextDecoder().decode(mb.subarray(d.off + d.hl + 8, Math.min(d.end, d.off + d.hl + 8 + 64)));
      const a = appleDate(text);
      return { text: text.slice(0, 40), wall: a ? a.wall : null, offset: a ? a.offset : null };
    }
  }
  return null;
}

// ---------- the file ----------
const HEIF_BRANDS = /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif|avif|avis)$/;
export async function kindOf(blob) {
  const h = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'jpeg';
  if (h[0] === 0x89 && str(h, 1, 3) === 'PNG') return 'png';
  if (str(h, 0, 4) === 'RIFF' && str(h, 8, 4) === 'WEBP') return 'webp';
  if ((str(h, 0, 2) === 'II' && h[2] === 42 && h[3] === 0) || (str(h, 0, 2) === 'MM' && h[2] === 0 && h[3] === 42)) return 'tiff';
  if (str(h, 4, 4) === 'ftyp') {
    const brand = str(h, 8, 4);
    if (HEIF_BRANDS.test(brand)) return 'heic';
    if (brand === 'crx ') return 'other'; // Canon CR3: its dates are in Canon's own boxes, not read in this version
    return 'video';
  }
  if (/^(moov|mdat|wide|free|skip|pnot)$/.test(str(h, 4, 4))) return 'video'; // a QuickTime movie without ftyp
  return 'other';
}
export async function readDates(blob) {
  if (!blob.size) throw new RenameError('empty');
  const kind = await kindOf(blob), src = source(blob);
  const res = { kind, exif: null, video: null };
  if (kind === 'jpeg') res.exif = await jpegExif(src);
  else if (kind === 'png') res.exif = await pngExif(src);
  else if (kind === 'webp') res.exif = await webpExif(src);
  else if (kind === 'heic') res.exif = await heifExif(src);
  else if (kind === 'tiff') res.exif = await tiffDates(src);
  else if (kind === 'video') res.video = await videoDates(src);
  return res;
}
export const LIMIT_TEXT = { head: MB(READ_LIMITS.head), item: MB(READ_LIMITS.item), meta: MB(READ_LIMITS.meta) };
