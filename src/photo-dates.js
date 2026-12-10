// Shift Photo Dates engine: moves the capture dates of photos by a relative amount (+9 hours, -1 day 3 hours 20
// minutes), in place. The date fields (tag numbers, types, the GPS time as UTC) follow exiftool's public tag reference
// (exiftool.org/TagNames, a secondary source; the CIPA Exif standard itself was not read); the containers (JPEG markers,
// TIFF directories, XMP, PNG chunks, RIFF WebP chunks, HEIC meta/iinf/iloc boxes) are read the way the site's Remove
// Location code reads them. No library, no network.
//
// Every value it changes keeps its length: an Exif date is 19 ASCII characters ("YYYY:MM:DD HH:MM:SS"), a time zone
// field 6 ("+09:00"), a GPS time three rationals; an XMP date is changed only when the new text has the same length.
// So no byte outside those values moves, the picture data is never decoded or written again, and the file keeps
// its size. The only other bytes that change are the CRC of a PNG chunk whose dates changed.
//
// shiftDates(blob, name, { seconds, offsets, gps, edit }) -> { kind, changes, skipped, notes, main, mainAfter, blob }
//   changes: [{ where, field, from, to }] (the values that move), skipped: [{ where, field, value, why }],
//   notes: ['iptc', 'xmp16', 'xmpPacked', ...], main: the capture date shown for the file (Exif form) or null.
//   With edit false nothing is written (the preview table); with edit true, blob is the shifted copy, or null when
//   nothing changed.
// Errors are DateError with a code: empty, unknown, mismatch, cut, damaged, range, tzrange, tzseconds.

export class DateError extends Error {
  constructor(code, info = {}) { super(code + (info.why ? ': ' + info.why : '')); this.code = code; this.info = info; }
}

// ---------- dates ----------
// Dates are counted as UTC milliseconds only to add seconds: an Exif date has no time zone and no daylight saving
// change can fall inside it, so "+1 day" is always 86,400 seconds of the written clock time.
const EXIF_DATE = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/;
const pad = (n, w = 2) => String(n).padStart(w, '0');
function toMs(y, mo, d, h = 0, mi = 0, s = 0) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const t = new Date(0); t.setUTCFullYear(y, mo - 1, d); t.setUTCHours(h, mi, s, 0);
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.getTime() : null; // 2024:02:30 is not a date
}
function partsOf(ms) {
  const t = new Date(ms), y = t.getUTCFullYear();
  if (y < 1 || y > 9999) throw new DateError('range', { year: y });
  return { y, mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
}
const exifText = (p) => `${pad(p.y, 4)}:${pad(p.mo)}:${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`;
// "2024:05:01 10:20:30" -> ms, or null when it is not a real date (blanks, zeros, 2024:02:30, 24:00:00)
export function exifMs(text) {
  const m = EXIF_DATE.exec(text);
  return m ? toMs(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]) : null;
}
export function shiftExifDate(text, seconds) {
  const ms = exifMs(text);
  if (ms == null) return null;
  return exifText(partsOf(ms + seconds * 1000));
}
// the difference, in seconds, that moves the Exif date `from` to the date and time `to` (both as written, no zone)
export function secondsBetween(from, to) { const a = exifMs(from), b = exifMs(to); return a == null || b == null ? null : Math.round((b - a) / 1000); }
// an unknown date: Exif 2.32 writes blanks in place of the digits (and some cameras zeros)
const isBlankDate = (text) => /^[ :]*$/.test(text) || /^0000:00:00 00:00:00$/.test(text);

// time zone fields (OffsetTime, OffsetTimeOriginal, OffsetTimeDigitized): "+09:00". The new offset must stay within
// -12:00 and +14:00, the range of the world's time zones.
const OFFSET = /^([+-])(\d\d):(\d\d)$/;
export function shiftOffset(text, seconds) {
  const m = OFFSET.exec(text);
  if (!m) return null;
  const min = (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) + seconds / 60;
  if (min < -720 || min > 840) throw new DateError('tzrange', { value: min });
  const a = Math.abs(min);
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

// XMP dates (ISO 8601 as XMP writes them): YYYY, YYYY-MM, YYYY-MM-DD, then Thh:mm, :ss, .fraction and a time zone
// (Z or +hh:mm). The written clock time moves like an Exif date; the fraction stays. A time zone moves only when the
// time zone fields are moved too, and only when the new text has the same length: Z cannot become +09:00 in place.
const XMP_DATE = /^(\d{4})(?:-(\d\d)(?:-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?)?)?$/;
export function shiftXmpDate(text, seconds, moveZone) {
  const m = XMP_DATE.exec(text);
  if (!m) return { why: 'notdate' };
  if (m[4] == null) { // a day without a time: only whole days can move it
    if (m[3] == null) return { why: 'noday' };
    if (seconds % 86400) return { why: 'notime' };
  } else if (m[6] == null && seconds % 60) return { why: 'noseconds' };
  const ms = toMs(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (ms == null) return { why: 'notdate' };
  const p = partsOf(ms + seconds * 1000);
  let zone = m[8] || '';
  if (moveZone && zone) {
    if (zone === 'Z') return { why: 'length' };
    zone = shiftOffset(zone, seconds);
  }
  const out = m[4] == null ? `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`
    : `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}${m[6] != null ? ':' + pad(p.s) + (m[7] || '') : ''}${zone}`;
  return out.length === text.length ? { value: out } : { why: 'length' };
}
// "2024-05-01T10:20:30+09:00" -> "2024:05:01 10:20:30" (for the preview line), or null
function xmpAsExif(text) {
  const m = XMP_DATE.exec(text);
  return m && m[4] != null ? `${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}` : null;
}

// ---------- bytes ----------
const u16 = (b, o, le) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
const u32 = (b, o, le) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
const w32 = (b, o, v, le) => { for (let i = 0; i < 4; i++) b[o + (le ? i : 3 - i)] = (v / 2 ** (8 * i)) & 255; };
const str = (b, o, n) => { let s = ''; for (let i = o; i < Math.min(b.length, o + n); i++) s += String.fromCharCode(b[i]); return s; };
const putStr = (b, o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
const read = async (blob, off, len) => new Uint8Array(await blob.slice(off, off + len).arrayBuffer());
let CRC_T = null;
function crc32(b, from, to) {
  if (!CRC_T) { CRC_T = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const damaged = (why) => new DateError('damaged', { why });

// ---------- Exif (a TIFF block) ----------
const DATE_TAGS = { 0x0132: 'ModifyDate', 0x9003: 'DateTimeOriginal', 0x9004: 'CreateDate' };
const ZONE_TAGS = { 0x9010: 'OffsetTime', 0x9011: 'OffsetTimeOriginal', 0x9012: 'OffsetTimeDigitized' };
// what one file's reading goes through at most (each far more than a real photo holds); past one, the file is refused
// as damaged with the limit in its reason
export const LIMITS = {
  entries: 4096, // entries of one Exif directory; real ones hold a few dozen
  segments: 10000, // JPEG segments
  chunks: 200000, // PNG or WebP chunks
  boxes: 100000, // boxes at one level of a HEIC file
  meta: 64 << 20, // a HEIC meta box, read whole
  item: 16 << 20, // a HEIC Exif or XMP item
  pieces: 64, // pieces of one HEIC metadata item
};
const n0 = (n) => n.toLocaleString('en-US'), mib = (n) => `${n / 1048576} MiB`;
function readIfd(t, off, le) {
  if (!off || off + 2 > t.length) return null;
  const n = u16(t, off, le);
  // (a directory that fits in its block but has more entries than the limit is refused; one that does not fit is a
  // pointer into other data, left out as before)
  if (n > LIMITS.entries && off + 2 + n * 12 + 4 <= t.length) throw damaged(`an Exif directory of ${n0(n)} entries, more than the ${n0(LIMITS.entries)} this tool reads`);
  if (n > LIMITS.entries || off + 2 + n * 12 + 4 > t.length) return null;
  const entries = [];
  for (let i = 0; i < n; i++) {
    const e = off + 2 + i * 12, type = u16(t, e + 2, le), count = u32(t, e + 4, le);
    const size = ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4][type] || 1) * count;
    entries.push({ tag: u16(t, e, le), type, count, size, at: size > 4 ? u32(t, e + 8, le) : e + 8, value: u32(t, e + 8, le) });
  }
  return { entries, next: u32(t, off + 2 + n * 12, le) };
}
// The directories that hold dates: IFD0 and the thumbnail's IFD1 (ModifyDate), the Exif IFD (the other two and the
// time zones), the GPS IFD. Maker notes (0x927C) are not entered: their layout belongs to each camera maker.
function tiffDates(t, ctx, where) {
  if (t.length < 8) throw damaged('a short Exif block');
  const bo = str(t, 0, 2), le = bo === 'II';
  if ((bo !== 'II' && bo !== 'MM') || u16(t, 2, le) !== 42) throw damaged('an Exif block with a damaged header');
  const ifd0 = readIfd(t, u32(t, 4, le), le);
  if (!ifd0) throw damaged('an Exif directory that does not fit in its block');
  const dirs = [ifd0], seen = new Set([u32(t, 4, le)]);
  for (let d = ifd0, k = 0; d.next && k < 4 && !seen.has(d.next); k++) { seen.add(d.next); d = readIfd(t, d.next, le); if (!d) break; dirs.push(d); }
  const ptr = (tag) => { const e = ifd0.entries.find((x) => x.tag === tag); return e && e.value; };
  const exif = ptr(0x8769) && readIfd(t, ptr(0x8769), le), gps = ptr(0x8825) && readIfd(t, ptr(0x8825), le);
  if (ptr(0x8769) && !exif) throw damaged('an Exif directory that does not fit in its block');
  if (exif) dirs.push(exif);
  const fits = (e, n) => e.type === 2 && e.count >= n && e.at + n <= t.length;
  for (const d of dirs) for (const e of d.entries) {
    if (DATE_TAGS[e.tag] && fits(e, 19)) {
      const field = DATE_TAGS[e.tag], text = str(t, e.at, 19);
      ctx.dates.push({ where, field, text, put: (v) => putStr(t, e.at, v) });
    }
    if (d === exif && ZONE_TAGS[e.tag] && fits(e, 6)) ctx.zones.push({ where, field: ZONE_TAGS[e.tag], text: str(t, e.at, 6), put: (v) => putStr(t, e.at, v) });
  }
  if (gps) {
    const ds = gps.entries.find((e) => e.tag === 0x1d && fits(e, 10)), ts = gps.entries.find((e) => e.tag === 0x07 && e.type === 5 && e.count === 3 && e.at + 24 <= t.length);
    if (ds || ts) ctx.gps.push({ where, date: ds && { text: str(t, ds.at, 10), put: (v) => putStr(t, ds.at, v) }, time: ts && { t, at: ts.at, le } });
  }
}
// GPS date and time are UTC (Exif 2.32 GPSTimeStamp: three rationals, hour, minute, second). They move by the same
// amount when asked; each rational keeps its denominator, so a time like 01:20:30.5 (61/2 seconds) stays exact.
function shiftGps(g, seconds) {
  const { t, at, le } = g.time || {};
  let r = null;
  if (g.time) {
    r = [0, 1, 2].map((k) => [u32(t, at + 8 * k, le), u32(t, at + 8 * k + 4, le)]);
    if (r.some(([, d]) => !d) || r[0][0] % r[0][1] || r[1][0] % r[1][1]) return { why: 'gpsodd' };
  }
  const h = r ? r[0][0] / r[0][1] : 0, mi = r ? r[1][0] / r[1][1] : 0, sd = r ? r[2][1] : 1, sn = r ? r[2][0] : 0;
  if (h > 23 || mi > 59 || sn >= 60 * sd) return { why: 'gpsodd' };
  let day = null;
  if (g.date) { const m = /^(\d{4}):(\d\d):(\d\d)$/.exec(g.date.text); day = m && toMs(+m[1], +m[2], +m[3]); if (day == null) return { why: 'gpsodd' }; }
  // units of 1/sd second since midnight
  const units = (h * 3600 + mi * 60) * sd + sn + seconds * sd, perDay = 86400 * sd;
  const days = Math.floor(units / perDay), rest = units - days * perDay;
  if (days && day == null) return { why: 'gpsnodate' }; // the time would pass midnight, and there is no date to move
  if (!g.time && seconds % 86400) return { why: 'gpsnotime' };
  const out = {};
  if (day != null) { const p = partsOf(day + days * 86400000); out.date = `${pad(p.y, 4)}:${pad(p.mo)}:${pad(p.d)}`; }
  if (r) { const nh = Math.floor(rest / (3600 * sd)), nm = Math.floor((rest - nh * 3600 * sd) / (60 * sd)); out.time = [nh * r[0][1], nm * r[1][1], rest - nh * 3600 * sd - nm * 60 * sd]; }
  return out;
}
const gpsShow = (date, v) => `${date ? date + ' ' : ''}${v ? `${pad(v[0])}:${pad(v[1])}:${v[2] < 10 ? '0' : ''}${+v[2].toFixed(3)}` : ''}`.trim();
const gpsText = (g) => { const { t, at, le } = g.time || {}; return gpsShow(g.date && g.date.text, g.time && [0, 1, 2].map((k) => u32(t, at + 8 * k, le) / (u32(t, at + 8 * k + 4, le) || 1))); };

// ---------- XMP ----------
// Only these properties are moved: they hold the same three dates as Exif (exiftool's XMP tags of the same names).
// Prefixes are found from the packet's xmlns declarations, so a packet that names a namespace differently still works.
const XMP_PROPS = [['http://ns.adobe.com/xap/1.0/', 'xmp', ['CreateDate', 'ModifyDate']], ['http://ns.adobe.com/photoshop/1.0/', 'photoshop', ['DateCreated']],
  ['http://ns.adobe.com/exif/1.0/', 'exif', ['DateTimeOriginal', 'DateTimeDigitized']]];
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
// what new RegExp(`<${q}(?:\\s[^>]*)?>([^<]*)</${q}\\s*>`, 'g') finds (q the name lit written for a pattern), as
// [where the text starts, the text], read by index: the pattern looked from each <name of a tag that does not end to the
// next > (time in the square of the tag). From each <name: a > right after it, or white space and the next >; the text up
// to the next <; there </name, white space and >. All that follows the > is the same for every <name before that >, so
// it is worked out once for each >
export function elementTexts(s, lit) {
  const out = [], open = '<' + lit, close = '</' + lit, n = s.length, ws = (k) => k < n && /\s/.test(s[k]);
  const after = new Map(); // > -> [text end, match end] or null
  const tail = (gt) => {
    if (after.has(gt)) return after.get(gt);
    let lt = s.indexOf('<', gt + 1), r = null;
    if (lt < 0) lt = n;
    if (s.startsWith(close, lt)) { let k = lt + close.length; while (ws(k)) k++; if (s[k] === '>') r = [lt, k + 1]; }
    after.set(gt, r);
    return r;
  };
  let pos = 0, gt = -1;
  for (;;) {
    const p = s.indexOf(open, pos);
    if (p < 0) break;
    const a = p + open.length;
    let end = -1;
    if (s[a] === '>') end = a;
    else if (ws(a)) { if (gt < a) gt = s.indexOf('>', a); if (gt < 0) break; end = gt; }
    const r = end < 0 ? null : tail(end);
    if (!r) { pos = p + 1; continue; }
    out.push([end + 1, s.slice(end + 1, r[0])]);
    pos = r[1];
  }
  return out;
}
function xmpDates(b, ctx, where) {
  if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0xff && b[1] === 0xfe) || (b.length > 3 && (b[0] === 0 || b[1] === 0))) { ctx.notes.add('xmp16'); return; }
  const s = str(b, 0, b.length), prefixes = new Map();
  for (const m of s.matchAll(/xmlns:([A-Za-z_][\w.-]*)\s*=\s*["']([^"']*)["']/g)) for (const [uri, std] of XMP_PROPS) if (m[2] === uri) prefixes.set(m[1], std);
  const seen = new Set();
  for (const [p, std] of prefixes) {
    const names = XMP_PROPS.find((x) => x[1] === std)[2];
    for (const n of names) {
      const q = `${reEsc(p)}:${n}`, field = `XMP ${std}:${n}`;
      const add = (at, text) => { const v = text.trim(), o = at + text.indexOf(v); if (!v || seen.has(o)) return; seen.add(o); ctx.xmp.push({ where, field, text: v, put: (x) => putStr(b, o, x) }); };
      for (const m of s.matchAll(new RegExp(`(?<![\\w:.-])${q}\\s*=\\s*(["'])([^"'<>]*)\\1`, 'g'))) add(m.index + m[0].length - 1 - m[2].length, m[2]);
      for (const [at, text] of elementTexts(s, `${p}:${n}`)) add(at, text);
    }
  }
}

// ---------- containers ----------
// A block is a copy of the bytes the dates sit in plus where each piece of it came from in the file; after the edit
// each piece goes back as a patch of the same length.
const block = (bytes, pieces) => ({ bytes, orig: bytes.slice(), pieces });
const XMP_SIG = 'http://ns.adobe.com/xap/1.0/\0';
async function jpegBlocks(blob, ctx) {
  const blocks = [];
  for (let i = 2, segs = 0; ;) {
    const h = await read(blob, i, 4);
    if (h.length < 4) throw new DateError('cut');
    if (h[0] !== 0xff) throw damaged('a JPEG marker was expected');
    const m = h[1];
    if (m === 0xff) { i++; continue; }
    if (++segs > LIMITS.segments) throw damaged(`more than ${n0(LIMITS.segments)} JPEG segments`);
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9) throw damaged('no picture in this JPEG');
    const len = u16(h, 2, false);
    if (len < 2 || i + 2 + len > blob.size) throw new DateError('cut');
    if (m === 0xda) { ctx.scan = i; break; }
    if (m === 0xe1 || m === 0xed) {
      const d = await read(blob, i + 4, len - 2);
      if (m === 0xe1 && str(d, 0, 6) === 'Exif\0\0' && !blocks.some((x) => x.kind === 'exif')) blocks.push({ kind: 'exif', ...block(d.subarray(6), [[i + 10, len - 8]]) });
      else if (m === 0xe1 && str(d, 0, 29) === XMP_SIG && !blocks.some((x) => x.kind === 'xmp')) blocks.push({ kind: 'xmp', ...block(d.subarray(29), [[i + 33, len - 31]]) });
      else if (m === 0xe1 && str(d, 0, 35) === 'http://ns.adobe.com/xmp/extension/\0') ctx.notes.add('xmpExtended');
      else if (m === 0xed && hasIptcDate(d)) ctx.notes.add('iptc');
    }
    i += 2 + len;
  }
  // the picture data must end in an end-of-image marker: a file cut short is refused (it would stay cut short)
  const STEP = 4 << 20;
  let prev = 0, end = false;
  for (let o = ctx.scan; o < blob.size && !end; o += STEP) {
    const b = await read(blob, o, STEP);
    if (prev === 0xff && b[0] === 0xd9) end = true;
    for (let k = 0; k + 1 < b.length && !end; k++) if (b[k] === 0xff && b[k + 1] === 0xd9) end = true;
    prev = b[b.length - 1];
  }
  if (!end) throw new DateError('cut');
  return blocks;
}
// IPTC (Photoshop resource 0x0404) has its own date and time datasets (2:55, 2:60, 2:62, 2:63); they are not moved
// (a block of them carries a checksum that would then be wrong), so the line says they are there
function hasIptcDate(d) {
  if (str(d, 0, 14) !== 'Photoshop 3.0\0') return false;
  for (let p = 14; p + 12 <= d.length;) {
    if (str(d, p, 4) !== '8BIM') return false;
    const id = u16(d, p + 4, false), nl = d[p + 6], q = p + 6 + ((nl + 2) & ~1), size = u32(d, q, false), at = q + 4;
    if (at + size > d.length) return false;
    if (id === 0x0404) for (let k = at; k + 5 <= at + size; k += 5 + u16(d, k + 3, false)) { if (d[k] !== 0x1c) break; if (d[k + 1] === 2 && [55, 60, 62, 63].includes(d[k + 2])) return true; }
    p = at + size + (size & 1);
  }
  return false;
}
async function pngBlocks(blob, ctx) {
  const blocks = [];
  for (let i = 8, n = 0; ;) {
    if (++n > LIMITS.chunks) throw damaged(`more than ${n0(LIMITS.chunks)} PNG chunks`);
    const h = await read(blob, i, 8);
    if (h.length < 8) throw new DateError('cut');
    const len = u32(h, 0, false), type = str(h, 4, 4);
    if (i + 12 + len > blob.size) throw new DateError('cut');
    if (type === 'eXIf' || type === 'iTXt') {
      const d = await read(blob, i + 8, len);
      if (type === 'eXIf') { const pre = str(d, 0, 6) === 'Exif\0\0' ? 6 : 0; blocks.push({ kind: 'exif', ...block(d.subarray(pre), [[i + 8 + pre, len - pre]]), png: { off: i, len, type } }); }
      else {
        const k = d.indexOf(0);
        if (k > 0 && str(d, 0, k) === 'XML:com.adobe.xmp') {
          if (d[k + 1]) ctx.notes.add('xmpPacked');
          else { let p = d.indexOf(0, k + 3) + 1; p = p > 0 ? d.indexOf(0, p) + 1 : 0; if (p > 0) blocks.push({ kind: 'xmp', ...block(d.subarray(p), [[i + 8 + p, len - p]]), png: { off: i, len, type } }); }
        }
      }
    }
    if (type === 'zTXt' || type === 'tEXt') { const d = await read(blob, i + 8, Math.min(len, 32)); if (/^XML:com\.adobe\.xmp\0/.test(str(d, 0, 18))) ctx.notes.add('xmpPacked'); }
    i += 12 + len;
    if (type === 'IEND') return blocks;
  }
}
async function webpBlocks(blob) {
  const h = await read(blob, 0, 12), end = 8 + u32(h, 4, true), blocks = [];
  if (end > blob.size) throw new DateError('cut');
  for (let i = 12, n = 0; i + 8 <= end;) {
    if (++n > LIMITS.chunks) throw damaged(`more than ${n0(LIMITS.chunks)} WebP chunks`);
    const c = await read(blob, i, 8), len = u32(c, 4, true), type = str(c, 0, 4);
    if (i + 8 + len > end) throw new DateError('cut');
    if (type === 'EXIF' || type === 'XMP ') {
      const d = await read(blob, i + 8, len), pre = type === 'EXIF' && str(d, 0, 6) === 'Exif\0\0' ? 6 : 0;
      blocks.push({ kind: type === 'EXIF' ? 'exif' : 'xmp', ...block(d.subarray(pre), [[i + 8 + pre, len - pre]]) });
    }
    i += 8 + len + (len & 1);
  }
  return blocks;
}
// HEIC: the Exif and XMP items listed in the meta box (iinf names them, iloc says where their bytes are)
function boxes(b, from, to) {
  const out = [];
  for (let o = from; o + 8 <= to;) {
    let size = u32(b, o, false), hl = 8;
    if (size === 1) { if (o + 16 > to) return null; size = u32(b, o + 8, false) * 2 ** 32 + u32(b, o + 12, false); hl = 16; } else if (size === 0) size = to - o;
    if (out.length > LIMITS.boxes) throw damaged(`more than ${n0(LIMITS.boxes)} boxes in one box`);
    if (size < hl || o + size > to) return null;
    out.push({ type: str(b, o + 4, 4), off: o, hl, end: o + size }); o += size;
  }
  return out;
}
async function heicBlocks(blob) {
  let meta = null;
  for (let o = 0, n = 0; o < blob.size; n++) {
    if (n > LIMITS.boxes) throw damaged(`more than ${n0(LIMITS.boxes)} boxes`);
    const h = await read(blob, o, 16);
    if (h.length < 8) throw new DateError('cut');
    let size = u32(h, 0, false); if (size === 1) size = u32(h, 8, false) * 2 ** 32 + u32(h, 12, false); else if (size === 0) size = blob.size - o;
    if (size < 8 || o + size > blob.size) throw new DateError('cut');
    if (str(h, 4, 4) === 'meta') { meta = { off: o, size }; break; }
    o += size;
  }
  if (!meta) throw damaged('no meta box');
  if (meta.size > LIMITS.meta) throw damaged(`a meta box over ${mib(LIMITS.meta)}`);
  const mb = await read(blob, meta.off, meta.size), kids = boxes(mb, 12, mb.length);
  if (!kids) throw damaged('a box inside meta that runs past it');
  const items = new Map(), iinf = kids.find((k) => k.type === 'iinf'), iloc = kids.find((k) => k.type === 'iloc'), idat = kids.find((k) => k.type === 'idat');
  if (iinf) {
    const v = mb[iinf.off + 8], list = boxes(mb, iinf.off + 12 + (v === 0 ? 2 : 4), iinf.end) || [];
    for (const e of list) {
      if (e.type !== 'infe' || mb[e.off + 8] < 2) continue;
      const ev = mb[e.off + 8], p = e.off + 12, id = ev === 2 ? u16(mb, p, false) : u32(mb, p, false), q = p + (ev === 2 ? 2 : 4) + 2, itype = str(mb, q, 4);
      if (itype === 'Exif') items.set(id, { kind: 'exif', ext: [] });
      if (itype === 'mime' && /application\/rdf\+xml/.test(str(mb, q + 4, Math.min(80, e.end - q - 4)))) items.set(id, { kind: 'xmp', ext: [] });
    }
  }
  if (iloc && items.size) {
    let p = iloc.off + 8; const v = mb[p]; p += 4;
    const os = mb[p] >> 4, ls = mb[p] & 15, bs = mb[p + 1] >> 4, is = v ? mb[p + 1] & 15 : 0; p += 2;
    const rn = (n) => { if (p + n > iloc.end) throw damaged('an item list longer than its box'); let x = 0; for (let i = 0; i < n; i++) x = x * 256 + mb[p + i]; p += n; return x; };
    const count = v < 2 ? rn(2) : rn(4);
    for (let i = 0; i < count; i++) {
      const id = v < 2 ? rn(2) : rn(4), method = v ? rn(2) & 15 : 0; rn(2);
      const base = rn(bs), n = rn(2), it = items.get(id), ex = [];
      if (it && n > LIMITS.pieces) throw damaged(`more than ${n0(LIMITS.pieces)} pieces in one metadata item`);
      for (let k = 0; k < n; k++) { rn(is); const o = rn(os), l = rn(ls); ex.push([base + o, l]); }
      if (!it) continue;
      if (method === 1) { if (!idat) throw damaged('an item in idat without idat'); it.ext = ex.map(([o, l]) => [meta.off + idat.off + idat.hl + o, l]); }
      else if (method === 0) it.ext = ex; else throw damaged('an item stored by reference to another item');
    }
  }
  const blocks = [];
  for (const it of items.values()) {
    if (!it.ext.length) continue;
    let total = 0;
    for (const [o, l] of it.ext) { if (!l) throw damaged('an item piece of length 0'); if (o + l > blob.size) throw new DateError('cut'); total += l; }
    if (total > LIMITS.item) throw damaged(`a metadata item over ${mib(LIMITS.item)}`);
    const parts = await Promise.all(it.ext.map(([o, l]) => read(blob, o, l))), d = new Uint8Array(total);
    let q = 0; for (const x of parts) { d.set(x, q); q += x.length; }
    if (it.kind === 'exif') {
      const skip = 4 + u32(d, 0, false); // Exif item: a 4-byte offset to the TIFF header (ISO/IEC 23008-12 A.2.1)
      if (skip > d.length) throw damaged('an Exif item with a damaged header');
      blocks.push({ kind: 'exif', ...block(d, it.ext), from: skip });
    } else blocks.push({ kind: 'xmp', ...block(d, it.ext) });
  }
  return blocks;
}

// ---------- the file ----------
const EXT_KIND = { jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', heif: 'heic', hif: 'heic' };
export const KIND_LABEL = { jpeg: 'JPG', png: 'PNG', webp: 'WebP', heic: 'HEIC' };
const KIND_EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', heic: 'heic' };
export const extOf = (name) => { const m = /\.([a-z0-9]+)$/i.exec(name || ''); return m ? m[1].toLowerCase() : ''; };
async function kindOf(blob) {
  const h = await read(blob, 0, 32);
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'jpeg';
  if (str(h, 1, 3) === 'PNG' && h[0] === 0x89) return 'png';
  if (str(h, 0, 4) === 'RIFF' && str(h, 8, 4) === 'WEBP') return 'webp';
  if (str(h, 4, 4) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif)$/.test(str(h, 8, 4))) return 'heic';
  return null;
}
const MAIN_ORDER = ['DateTimeOriginal', 'CreateDate', 'ModifyDate'];
export async function shiftDates(blob, name, { seconds = 0, offsets = false, gps = false, edit = false } = {}) {
  if (!blob.size) throw new DateError('empty');
  const kind = await kindOf(blob), ext = extOf(name);
  if (!kind) throw new DateError('unknown');
  if (EXT_KIND[ext] && EXT_KIND[ext] !== kind) throw new DateError('mismatch', { real: kind, ext, realExt: KIND_EXT[kind] });
  if (!Number.isSafeInteger(seconds)) throw new DateError('range');
  if (offsets && seconds % 60) throw new DateError('tzseconds');
  const ctx = { dates: [], zones: [], gps: [], xmp: [], notes: new Set() };
  const blocks = await { jpeg: jpegBlocks, png: pngBlocks, webp: webpBlocks, heic: heicBlocks }[kind](blob, ctx);
  for (const b of blocks) {
    if (b.kind === 'exif') tiffDates(b.from ? b.bytes.subarray(b.from) : b.bytes, ctx, 'Exif');
    else xmpDates(b.bytes, ctx, 'XMP');
  }
  const changes = [], skipped = [];
  for (const d of ctx.dates) {
    if (isBlankDate(d.text)) { skipped.push({ where: d.where, field: d.field, value: d.text, why: 'blank' }); continue; }
    const to = shiftExifDate(d.text, seconds);
    if (to == null) { skipped.push({ where: d.where, field: d.field, value: d.text, why: 'notdate' }); continue; }
    changes.push({ where: d.where, field: d.field, from: d.text, to }); if (edit) d.put(to);
  }
  if (offsets) for (const z of ctx.zones) {
    const to = shiftOffset(z.text, seconds);
    if (to == null) { if (!/^[ :]*$/.test(z.text)) skipped.push({ where: z.where, field: z.field, value: z.text, why: 'notzone' }); continue; }
    changes.push({ where: z.where, field: z.field, from: z.text, to }); if (edit) z.put(to);
  }
  for (const x of ctx.xmp) {
    const r = shiftXmpDate(x.text, seconds, offsets);
    if (r.why) { skipped.push({ where: x.where, field: x.field, value: x.text, why: r.why }); continue; }
    changes.push({ where: x.where, field: x.field, from: x.text, to: r.value }); if (edit) x.put(r.value);
  }
  let gpsLeft = false;
  for (const g of ctx.gps) {
    if (!gps) { gpsLeft = true; continue; }
    const from = gpsText(g), r = shiftGps(g, seconds);
    if (r.why) { skipped.push({ where: 'Exif', field: 'GPS date and time', value: from, why: r.why }); continue; }
    if (edit) {
      if (r.date) g.date.put(r.date);
      if (r.time) r.time.forEach((v, k) => w32(g.time.t, g.time.at + 8 * k, v, g.time.le));
    }
    const den = (k) => u32(g.time.t, g.time.at + 8 * k + 4, g.time.le) || 1;
    const to = gpsShow(r.date, r.time && r.time.map((v, k) => v / den(k)));
    changes.push({ where: 'Exif', field: 'GPS date and time', from, to });
  }
  if (gpsLeft && !changes.length && !ctx.dates.length && !ctx.xmp.length) ctx.notes.add('gpsOnly');
  else if (gpsLeft) ctx.notes.add('gpsLeft');
  // the date shown for the file: the first of DateTimeOriginal, CreateDate, ModifyDate, then XMP
  const mainOf = (list) => { for (const f of MAIN_ORDER) { const c = list.find((x) => x.field === f && x.where === 'Exif'); if (c) return c; } return list.find((x) => x.where === 'XMP' && xmpAsExif(x.from)); };
  const m = mainOf(changes);
  const main = m ? (m.where === 'XMP' ? xmpAsExif(m.from) : m.from) : null, mainAfter = m ? (m.where === 'XMP' ? xmpAsExif(m.to) : m.to) : null;
  const result = { kind, changes, skipped, notes: [...ctx.notes], main, mainAfter, blob: null };
  if (!edit || !changes.length) return result;
  // patches: each block's changed pieces back at their place; a PNG chunk gets its new CRC
  const patches = [];
  for (const b of blocks) {
    if (b.bytes.every((x, i) => x === b.orig[i])) continue;
    let p = 0;
    for (const [o, l] of b.pieces) { patches.push([o, b.bytes.slice(p, p + l)]); p += l; }
    if (b.png) {
      const head = await read(blob, b.png.off + 4, 4 + b.png.len), pre = b.png.len - b.bytes.length;
      head.set(b.bytes, 4 + pre);
      const c = new Uint8Array(4); w32(c, 0, crc32(head, 0, head.length), false);
      patches.push([b.png.off + 8 + b.png.len, c]);
    }
  }
  patches.sort((a, b) => a[0] - b[0]);
  const parts = []; let pos = 0;
  for (const [o, b] of patches) { parts.push(blob.slice(pos, o), b); pos = o + b.length; }
  parts.push(blob.slice(pos));
  result.blob = new Blob(parts, { type: blob.type || { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' }[kind] });
  return result;
}
