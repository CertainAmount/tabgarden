// Photo Date from Filename engine: reads the date written in a photo's file name (IMG-20230514-WA0007.jpg,
// KakaoTalk_20230514_210312123.jpg, Screenshot 2023-05-14 at 21.03.12.png …) and puts it into a JPEG as its Exif date
// taken (DateTimeOriginal), DateTimeDigitized and DateTime. No library, no network, no DOM (the page's worker and the
// Node tests use it).
//
// What a name's date means: the app that named the file wrote the date it saved the file. For a photo sent through a
// messenger that is the day it was sent or received, not always the day it was taken; this engine only moves the date
// written in the name into the file, and the page says so.
//
// The date goes in as written in the name, a clock time without a time zone, as Exif DateTimeOriginal holds one (CIPA
// DC-008-2016, 4.6.5: "YYYY:MM:DD HH:MM:SS"). OffsetTimeOriginal is not written. A name that holds a Unix time (an
// instant, counted in UTC) is turned into a clock time with the time zone the caller gives (localOf), and is only read
// when the caller asks for the "maybe" forms.
//
// Writing (JPEG only): the picture data is never decoded or written again. The new or rebuilt Exif segment (APP1) goes
// in where the old one was, or after the start of the file (and after a JFIF APP0 there: crop-engine.js
// insertMetadata); every other byte of the file is copied as it was, as slices of the original Blob.
//   - no Exif segment: a new one, built from nothing (TIFF header, IFD0, Exif IFD) with the fields CIPA DC-008-2016
//     marks mandatory for a compressed picture (tables 17 and 18: XResolution, YResolution, ResolutionUnit,
//     YCbCrPositioning, ExifVersion, ComponentsConfiguration, FlashpixVersion, ColorSpace, PixelX/YDimension) and the
//     three dates. Size from the frame header (SOF), resolution from the JFIF header when it gives one in dots per inch
//     or cm (else 72 dpi, the standard's default), ColorSpace 1 (sRGB) or 0xFFFF (uncalibrated) when the file carries an
//     ICC profile.
//   - an Exif segment without a date taken: its bytes stay where they are; a new IFD0 and Exif IFD are added after
//     them, each a copy of the old one's entries with the date entries put in, and the header points to the new IFD0.
//     Values stored elsewhere in the block keep their offsets (maker notes too), the old directories are left unused.
//   - a date taken already there: left alone, unless `overwrite` (then its three dates are replaced the same way). A
//     date taken in XMP is never overwritten (this engine does not change XMP); such a file is left alone.
//   - a date taken field that holds something else than an Exif date ("2020-01-02 03:04:05", "2020:01:02"): a date taken
//     too, left alone unless `overwrite`; it is not taken for an empty field.
//
// dateFromName(name, { today, number, maybe, localOf }) -> null | { form, maybe, text, date, why, time, number, left, others }
// photoDate(blob, name, { date, overwrite, edit }) -> { kind, now, nowField, has, xmp, zone, notes, action, changes, blob }
// Errors: DateError (src/photo-dates.js) with a code: empty, unknown, mismatch, cut, damaged, exifFull, mpf.
import { shiftDates, DateError, exifMs } from './photo-dates.js';
import { jpegSegments, segKind, insertMetadata } from './crop-engine.js';
import { tally } from './heavy.js';
export { DateError };

// ---------- the forms of names ----------
// One line per form: which app writes it, an example, whether the name gives the time (time: 'name'), only the day
// (number: the day and a running number, noon: the day alone) or a Unix time ('unix'); maybe: read only when asked
// (a run of digits that is a date only by its look). Patterns are tried in this order; the first form that matches
// wins, and a match of a later form that overlaps it is not counted as a second date. The names are compared after
// Unicode NFKC (macOS gives Korean names decomposed, and puts U+202F before AM and PM). An AM or PM right after a time
// is read for every form that gives a time (halfAfter below), so no pattern here holds it; own12: the app writes AM or PM
// there itself, so "am" is that also with a word after it ("... at 12.03.12 am copy.png" of a Mac). bare: the form
// starts with the year itself, so digits in front of it may be the day and month of a date written the other way round
// (DAY_FIRST).
const N = '(?<![0-9])', E = '(?![0-9])';
export const NAME_FORMS = [
  { id: 'whatsapp', app: 'WhatsApp (Android)', example: 'IMG-20230514-WA0007.jpg', time: 'number',
    re: [new RegExp(`(?<![A-Za-z0-9])(?:IMG|VID|AUD|PTT|STK|DOC)-(\\d{4})(\\d\\d)(\\d\\d)-WA(\\d{4})${E}`, 'gi')], get: (m) => [m[1], m[2], m[3], null, null, null, m[4]] },
  { id: 'whatsapp-named', app: 'WhatsApp (iPhone, computer)', example: 'WhatsApp Image 2023-05-14 at 21.03.12.jpeg', time: 'name', own12: true,
    re: [/WhatsApp (?:Image|Video|Audio|Ptt|Sticker|GIF|Document) (\d{4})-(\d\d)-(\d\d) at (\d{1,2})\.(\d\d)\.(\d\d)(?![0-9])/gi], get: (m) => m.slice(1, 7) },
  { id: 'kakaotalk', app: 'KakaoTalk', example: 'KakaoTalk_20230514_210312123.jpg', time: 'name',
    re: [new RegExp(`KakaoTalk_(\\d{4})(\\d\\d)(\\d\\d)_(\\d\\d)(\\d\\d)(\\d\\d)(?:\\d{3})?${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'kakaotalk-photo', app: 'KakaoTalk', example: 'KakaoTalk_Photo_2023-05-14-21-03-12.jpeg', time: 'name',
    re: [new RegExp(`KakaoTalk_Photo_(\\d{4})-(\\d\\d)-(\\d\\d)-(\\d\\d)-(\\d\\d)-(\\d\\d)${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'screenshot-android', app: 'Android screenshot', example: 'Screenshot_20230514-210312.png', time: 'name',
    re: [new RegExp(`Screenshot_(\\d{4})(\\d\\d)(\\d\\d)[-_](\\d\\d)(\\d\\d)(\\d\\d)${E}`, 'gi'), new RegExp(`Screenshot_(\\d{4})-(\\d\\d)-(\\d\\d)-(\\d\\d)-(\\d\\d)-(\\d\\d)${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'screenshot-mac', app: 'Mac screenshot', example: 'Screenshot 2023-05-14 at 21.03.12.png', time: 'name', own12: true,
    re: [/Screen ?shot (\d{4})-(\d\d)-(\d\d) at (\d{1,2})\.(\d\d)\.(\d\d)(?![0-9])/gi], get: (m) => m.slice(1, 7) },
  { id: 'screenshot-mac-ko', app: 'Mac screenshot (Korean)', example: '스크린샷 2023-05-14 오후 9.03.12.png', time: 'name',
    re: [/스크린샷 (\d{4})-(\d\d)-(\d\d) (오전|오후) (\d{1,2})\.(\d\d)\.(\d\d)(?![0-9])/g], half: true, get: (m) => [m[1], m[2], m[3], clock12(m[5], m[4] === '오전' ? 'A' : 'P'), m[6], m[7]] },
  { id: 'pixel', app: 'Pixel camera', example: 'PXL_20230514_210312123.jpg', time: 'name',
    re: [new RegExp(`PXL_(\\d{4})(\\d\\d)(\\d\\d)_(\\d\\d)(\\d\\d)(\\d\\d)(?:\\d{3})?${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'android-camera', app: 'Android camera', example: 'IMG_20230514_210312.jpg', time: 'name',
    re: [new RegExp(`(?<![A-Za-z0-9])(?:IMG|VID|PANO)_(\\d{4})(\\d\\d)(\\d\\d)_(\\d\\d)(\\d\\d)(\\d\\d)(?:\\d{3})?${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'camera-digits', app: 'Camera (date_time)', example: '20230514_210312.jpg', time: 'name',
    re: [new RegExp(`${N}(\\d{4})(\\d\\d)(\\d\\d)_(\\d\\d)(\\d\\d)(\\d\\d)(?:\\d{3})?${E}`, 'g')], get: (m) => m.slice(1, 7) },
  { id: 'telegram', app: 'Telegram (computer)', example: 'photo_2023-05-14_21-03-12.jpg', time: 'name',
    re: [new RegExp(`(?<![A-Za-z0-9])(?:photo|video)_(\\d{4})-(\\d\\d)-(\\d\\d)_(\\d\\d)-(\\d\\d)-(\\d\\d)${E}`, 'gi')], get: (m) => m.slice(1, 7) },
  { id: 'date-dots', app: 'Camera upload (date and dotted time)', example: '2023-05-14 21.03.12.jpg', time: 'name', bare: true,
    re: [new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d) (\\d\\d)\\.(\\d\\d)\\.(\\d\\d)${E}`, 'g')], get: (m) => m.slice(1, 7) },
  // the three parts of the time are parted the same way or not at all: with a separator allowed between any two,
  // "2023-05-14-2023-05-16" (two days) was read as 2023-05-14 20:23:05. An hour of one digit only with AM or PM after it
  { id: 'other-date-time', app: 'Other: a date and a time', example: 'signal-2023-05-14-210312.jpg', time: 'name', bare: true,
    re: [new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d\\d)-(\\d\\d)-(\\d\\d)${E}`, 'g'),
      new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d\\d)\\.(\\d\\d)\\.(\\d\\d)${E}`, 'g'),
      new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d\\d):(\\d\\d):(\\d\\d)${E}`, 'g'),
      new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d\\d)_(\\d\\d)_(\\d\\d)${E}`, 'g'),
      new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d\\d)(\\d\\d)(\\d\\d)${E}`, 'g'),
      new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)[ _T-](\\d)([-.:_])(\\d\\d)\\5(\\d\\d)(?=[ _-]?[APap]\\.? ?[Mm](?![A-Za-z0-9]))`, 'g'),
      new RegExp(`${N}(\\d{4})(\\d\\d)(\\d\\d)[ T-](\\d\\d)(\\d\\d)(\\d\\d)${E}`, 'g')], get: (m) => m.slice(1).filter((x) => /\d/.test(x)) },
  { id: 'other-date', app: 'Other: a date with dashes', example: 'scan 2023-05-14.jpg', time: 'noon', bare: true,
    re: [new RegExp(`${N}(\\d{4})-(\\d\\d)-(\\d\\d)${E}`, 'g')], get: (m) => [m[1], m[2], m[3]] },
  { id: 'digits-date', app: 'Maybe: eight digits', example: 'IMG20230514.jpg', time: 'noon', maybe: true,
    re: [new RegExp(`${N}(\\d{4})(\\d\\d)(\\d\\d)${E}`, 'g')], get: (m) => [m[1], m[2], m[3]] },
  { id: 'unix-ms', app: 'Maybe: Unix time in milliseconds', example: '1684098192123.jpg', time: 'unix', maybe: true,
    re: [new RegExp(`${N}([12]\\d{12})${E}`, 'g')], get: (m) => ({ unix: Number(m[1]) }) },
  { id: 'unix-s', app: 'Maybe: Unix time in seconds', example: '1684098192.jpg', time: 'unix', maybe: true,
    re: [new RegExp(`${N}([12]\\d{9})${E}`, 'g')], get: (m) => ({ unix: Number(m[1]) * 1000 }) },
];
// 12-hour clock (half: 'A' or 'P'): 12 AM is 0 h, 12 PM is 12 h; an hour of 13 or more, and 0 AM, is a 24-hour clock's
// and stays; 0 PM is no time (null)
function clock12(h, half) {
  const n = Number(h), am = half.toUpperCase() === 'A';
  if (n > 12 || (n < 1 && am)) return h;
  if (n < 1) return null;
  return String(am ? n % 12 : (n % 12) + 12);
}
// AM or PM after a time ("9.03.12 PM", "9.03.12 p.m.", "9.03.12 p. m.", "09-03-12_PM", "09-03-12-PM"), not the start of a
// word ("9.03.12 Amy"): the match, or null. "am" or "Am" with a word after it is the German word ("12-30-00 am Meer"),
// but not in a name whose app writes AM or PM itself (own12)
const HALF = /^[ _-]?([AP])\.? ?M(?![A-Za-z0-9])/i, GERMAN = /^[ _-]?[Aa]m[ _-]+\p{L}/u;
function halfAfter(rest, form) {
  const m = HALF.exec(rest);
  return m && (form.own12 || !GERMAN.test(rest)) ? m : null;
}
// two numbers of one or two digits right before a year, parted from each other and from the year by the same mark: they
// may be a day and a month, and the year would be read with the numbers after it ("14-05-2023-10-11", "14 05 2023-10-11").
// Said of two numbers of two digits, and of shorter ones when the mark is the hyphen that also follows the year
// ("5-14-2023-10-11"); "v1.2_2023-05-14" and "IMG_1_2_2023-05-14" are read. Not the end of a date that starts with its
// year ("2023-05-14-2023-05-16"). The length of those numbers and marks, or 0
const DAY_FIRST = /(?:^|[^0-9])(?<!\d{4}(?: ?[-._] ?| ))((\d{1,2})( ?[-._] ?| )(\d{1,2})\3)$/;
function dayFirstLength(before) {
  const m = DAY_FIRST.exec(before);
  return m && ((m[2].length === 2 && m[4].length === 2) || m[3] === '-') ? m[1].length : 0;
}
// digits after a date without a time that may be one ("21h03" is not: at least four, each at most one mark apart)
const DIGITS_LEFT = /\d(?:[-._: ]?\d){3,20}/;
export const FIRST_YEAR = 1990;
const pad = (n, w = 2) => String(n).padStart(w, '0');
// the local clock time of a Unix time in ms: the device's time zone by default (the worker runs in the page's)
const LOCAL = (ms) => { const t = new Date(ms); return [t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()]; };
export const LIMIT_NAME = 1024; // characters of a name looked at (file systems allow 255 bytes)

// a candidate's date as Exif text, or why it is not one: order (numbers in front, as in a date that starts with its day),
// calendar (no such day), clock (no such time), old, future
function judge(c, { today, number, localOf }) {
  if (c.dayFirst) return { why: 'order' };
  let p = c.parts, n = null;
  const time = c.form.time;
  if (p && p.unix !== undefined) p = localOf(p.unix);
  if (!Array.isArray(p) || p.slice(0, 3).some((x) => x == null)) return { why: 'calendar' };
  let [y, mo, d, h, mi, s] = p.map((x) => (x == null ? null : Number(x)));
  const day = `${pad(y, 4)}:${pad(mo)}:${pad(d)}`;
  if (exifMs(day + ' 00:00:00') == null) return { why: 'calendar', text: day };
  if (time === 'name' && (h == null || mi == null || s == null)) return { why: 'clock', text: day };
  if (time === 'noon' || time === 'number') { h = 12; mi = 0; s = 0; }
  if (time === 'number') { n = Number(p[6]); if (number) { mi = Math.floor(n / 60); s = n % 60; h += Math.floor(mi / 60); mi %= 60; } }
  const text = `${day} ${pad(h)}:${pad(mi)}:${pad(s)}`;
  if (exifMs(text) == null) return { why: 'clock', text: day };
  if (y < FIRST_YEAR) return { why: 'old', text };
  if (today && text.slice(0, 10) > today) return { why: 'future', text };
  return { date: text, n };
}
// dateFromName: the date in a name, or null when no form matches. today: "YYYY:MM:DD" (a later day is refused);
// number: WhatsApp's running number as seconds after noon (keeps the order of one day's files); maybe: also the forms
// marked maybe; localOf(ms) -> [y, mo, d, h, mi, s] for a Unix time.
// left: for a date read without a time, the digits after it that were not read as one ("2103" of IMG_20230514_2103), so
// the page does not say the name holds no time; others: the other dates of the name (a form marked maybe only when it is
// a date).
export function dateFromName(name, { today = null, number = true, maybe = false, localOf = LOCAL } = {}) {
  const s = String(name == null ? '' : name).slice(0, LIMIT_NAME).normalize('NFKC');
  const found = [];
  NAME_FORMS.forEach((form, order) => {
    for (const re of form.re) for (const m of s.matchAll(re)) {
      const parts = form.get(m);
      let start = m.index, end = m.index + m[0].length, dayFirst = false;
      const half = form.time === 'name' && !form.half && halfAfter(s.slice(end, end + 12), form);
      if (half) { parts[3] = clock12(parts[3], half[1]); end += half[0].length; }
      // (a day in one run of digits, "12_03_20230514-210312", can only start with its year)
      const before = form.bare && s[start + 4] === '-' ? dayFirstLength(s.slice(Math.max(0, start - 20), start)) : 0;
      if (before) { dayFirst = true; start -= before; }
      found.push({ form, order, start, end, text: s.slice(start, end), parts, dayFirst });
    }
  });
  if (!found.length) return null;
  found.sort((a, b) => a.order - b.order || a.start - b.start);
  // the matches of later forms that overlap a match kept before are the same date read another way: dropped
  const kept = [];
  for (const c of found) if (!kept.some((k) => c.start < k.end && k.start < c.end)) kept.push(c);
  const c = kept.find((k) => !k.form.maybe) || kept[0], j = judge(c, { today, number, localOf });
  const others = kept.filter((k) => k !== c).map((o) => { const x = judge(o, { today, number, localOf }); return { text: o.text, form: o.form.id, maybe: !!o.form.maybe, date: x.date || null, why: x.why || null }; }).filter((o) => !o.maybe || o.date);
  let left = null;
  if (c.form.time === 'noon') {
    const m = DIGITS_LEFT.exec(s.slice(c.end).replace(/\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,5}$/, '')), at = m && c.end + m.index;
    if (m && !kept.some((k) => k !== c && at < k.end && k.start < at + m[0].length)) left = m[0];
  }
  return {
    form: c.form.id, maybe: !!c.form.maybe, text: c.text, date: (c.form.maybe && !maybe) ? null : j.date || null, why: j.why || ((c.form.maybe && !maybe) ? 'maybe' : null),
    seen: j.date || j.text || null, time: c.form.time, number: j.n, left, others,
  };
}

// ---------- bytes ----------
const u16 = (b, o, le) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
const u32 = (b, o, le) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
const str = (b, o, n) => { let x = ''; for (let i = o; i < Math.min(b.length, o + n); i++) x += String.fromCharCode(b[i]); return x; };
const read = async (blob, off, len) => new Uint8Array(await blob.slice(off, off + len).arrayBuffer());
const damaged = (why) => new DateError('damaged', { why });
// a little writer of TIFF values in the block's byte order
function writer(le) {
  const bytes = [];
  const w16 = (v) => { if (le) bytes.push(v & 255, (v >> 8) & 255); else bytes.push((v >> 8) & 255, v & 255); };
  const w32 = (v) => { const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; bytes.push(...(le ? b.reverse() : b)); };
  return { bytes, w16, w32, raw: (a) => { for (const x of a) bytes.push(x); }, get length() { return bytes.length; } };
}
// an IFD entry as 12 bytes: tag, type, count, value (inline when it fits in 4 bytes, else its offset)
function entry(le, tag, type, count, value) {
  const w = writer(le); w.w16(tag); w.w16(type); w.w32(count);
  if (Array.isArray(value)) { const v = value.slice(0, 4); while (v.length < 4) v.push(0); w.raw(v); } // inline bytes (UNDEFINED, ASCII of 4 or fewer)
  else if (type === 3 && count === 1) { w.w16(value); w.w16(0); } // one SHORT, left-justified
  else w.w32(value);
  return Uint8Array.from(w.bytes);
}
const ascii20 = (date) => { const a = []; for (let i = 0; i < 19; i++) a.push(date.charCodeAt(i)); a.push(0); return a; };
// an IFD from 12-byte entries (sorted by tag here), then the offset of the next IFD
function ifd(le, entries, next) {
  const w = writer(le);
  const list = [...entries].sort((a, b) => u16(a, 0, le) - u16(b, 0, le));
  w.w16(list.length);
  for (const e of list) w.raw(e);
  w.w32(next);
  return w.bytes;
}
export const MAX_TIFF = 65533 - 6; // an APP1 segment holds 65,535 bytes with its length; "Exif\0\0" comes first

// The mandatory fields of an Exif IFD for a compressed picture other than the dates (CIPA DC-008-2016 table 18):
// ExifVersion 0231, ComponentsConfiguration Y Cb Cr (the standard's value for anything but uncompressed RGB),
// FlashpixVersion 0100, ColorSpace, PixelXDimension and PixelYDimension (the size in the frame header)
const exifMandatory = (le, { w, h, icc }) => [entry(le, 0x9000, 7, 4, [...'0231'].map((c) => c.charCodeAt(0))), entry(le, 0x9101, 7, 4, [1, 2, 3, 0]),
  entry(le, 0xa000, 7, 4, [...'0100'].map((c) => c.charCodeAt(0))), entry(le, 0xa001, 3, 1, icc ? 0xffff : 1), entry(le, 0xa002, 4, 1, w), entry(le, 0xa003, 4, 1, h)];
// A new Exif block (TIFF, big-endian) for a JPEG that has none
export function newExif({ date, w, h, xres = [72, 1], yres = [72, 1], unit = 2, icc = false }) {
  const le = false, dt = ascii20(date);
  // layout: header 8 | IFD0 (6 entries) 78 | XResolution 8 | YResolution 8 | DateTime 20 | Exif IFD (8 entries) 102 | 2 x 20
  const ifd0At = 8, xAt = ifd0At + 2 + 6 * 12 + 4, yAt = xAt + 8, dtAt = yAt + 8, exifAt = dtAt + 20, dtoAt = exifAt + 2 + 8 * 12 + 4, dtdAt = dtoAt + 20;
  const ifd0 = ifd(le, [
    entry(le, 0x011a, 5, 1, xAt), entry(le, 0x011b, 5, 1, yAt), entry(le, 0x0128, 3, 1, unit), entry(le, 0x0132, 2, 20, dtAt),
    entry(le, 0x0213, 3, 1, 1), entry(le, 0x8769, 4, 1, exifAt)], 0);
  const exif = ifd(le, [entry(le, 0x9003, 2, 20, dtoAt), entry(le, 0x9004, 2, 20, dtdAt), ...exifMandatory(le, { w, h, icc })], 0);
  const t = writer(le);
  t.raw([0x4d, 0x4d]); t.w16(42); t.w32(ifd0At);
  t.raw(ifd0); t.w32(xres[0]); t.w32(xres[1]); t.w32(yres[0]); t.w32(yres[1]); t.raw(dt);
  if (t.length !== exifAt) throw new Error('newExif layout');
  t.raw(exif); t.raw(dt); t.raw(dt);
  return Uint8Array.from(t.bytes);
}

// The dates of an Exif block that has one, put in by adding a new IFD0 and Exif IFD after the old bytes (see the top)
// tags: which of 0x0132, 0x9003, 0x9004 to write
export const MAX_ENTRIES = 4096;
function readEntries(t, off, le) {
  if (!off || off + 2 > t.length) return null;
  const n = u16(t, off, le);
  if (n > MAX_ENTRIES || off + 2 + n * 12 + 4 > t.length) return null;
  const list = [];
  for (let i = 0; i < n; i++) list.push(t.subarray(off + 2 + i * 12, off + 14 + i * 12));
  return { list, next: u32(t, off + 2 + n * 12, le) };
}
const tagOf = (e, le) => u16(e, 0, le);
// the text of a date entry (ASCII, at least 19 characters), or null
function dateText(t, e, le) {
  const type = u16(e, 2, le), count = u32(e, 4, le);
  if (type !== 2 || count < 19) return null;
  const at = u32(e, 8, le);
  return at + 19 <= t.length ? str(t, at, 19) : null;
}
// a value of the file as the page shows it, and '' when there is nothing in it but blanks and zeros (an unknown date)
const clean = (x) => x.split('\0')[0].replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 40);
const filled = (x) => { const c = clean(x); return /^[ 0:./TZ+-]*$/.test(c) ? '' : c; };
// whatever a date entry holds, as text (a date written another way, a short one, one of another type), or '' when it is
// blank, zeros or not text: a date taken that is there but is not an Exif date must not pass for an empty field
function anyText(t, e, le) {
  const count = u32(e, 4, le), n = Math.min(count, 64);
  return filled(count <= 4 ? str(e, 8, n) : str(t, u32(e, 8, le), n));
}
// what an Exif block holds that shiftDates (src/photo-dates.js) does not report. any: a date taken as text, whatever the
// type or the length of its field, in the Exif directory or the main one; far: the same in the thumbnail's directory,
// which addToExif does not write; zone: the time zone of the date taken (OffsetTimeOriginal)
function exifExtras(t) {
  const le = str(t, 0, 2) === 'II', i0 = readEntries(t, u32(t, 4, le), le), ptr = i0 && i0.list.find((e) => tagOf(e, le) === 0x8769);
  const ie = ptr && readEntries(t, u32(ptr, 8, le), le), i1 = i0 && readEntries(t, i0.next, le);
  const dateIn = (...dirs) => {
    for (const d of dirs) for (const [tag, field] of [[0x9003, 'DateTimeOriginal'], [0x9004, 'CreateDate']]) for (const e of d ? d.list : []) { const value = tagOf(e, le) === tag && anyText(t, e, le); if (value) return { field, value }; }
    return null;
  };
  const z = ie && ie.list.find((e) => tagOf(e, le) === 0x9011), n = z ? u32(z, 4, le) : 0, zone = n > 4 ? /^[+-]\d\d:\d\d/.exec(str(t, u32(z, 8, le), Math.min(n, 6))) : null;
  return { any: dateIn(ie, i0), far: dateIn(i1), zone: zone && zone[0] };
}
export function addToExif(t, date, { overwrite = false, facts = { w: 0, h: 0, icc: false } } = {}) {
  if (t.length < 8) throw damaged('a short Exif block');
  const bo = str(t, 0, 2), le = bo === 'II';
  if ((bo !== 'II' && bo !== 'MM') || u16(t, 2, le) !== 42) throw damaged('an Exif block with a damaged header');
  const i0 = u32(t, 4, le) < 8 ? null : readEntries(t, u32(t, 4, le), le); // (a directory inside the 8-byte header is none)
  if (!i0) throw damaged('an Exif directory that does not fit in its block');
  const ptr = i0.list.find((e) => tagOf(e, le) === 0x8769), exifOff = ptr ? u32(ptr, 8, le) : 0;
  const ie = exifOff ? readEntries(t, exifOff, le) : { list: [], next: 0 };
  if (!ie) throw damaged('an Exif directory that does not fit in its block');
  const valid = (list, tag) => { const e = list.find((x) => tagOf(x, le) === tag); const v = e && dateText(t, e, le); return v != null && exifMs(v) != null ? v : null; };
  // (a date taken in the main directory, where it does not belong: replaced like one in the Exif directory)
  const before = { 0x0132: valid(i0.list, 0x0132), 0x9003: valid(ie.list, 0x9003) ?? valid(i0.list, 0x9003), 0x9004: valid(ie.list, 0x9004) ?? valid(i0.list, 0x9004) };
  // (a DateTime that holds something else than an Exif date is there all the same: kept)
  const dt = i0.list.find((e) => tagOf(e, le) === 0x0132), dtThere = !!dt && (before[0x0132] != null || anyText(t, dt, le) !== '');
  const write = [0x0132, 0x9003, 0x9004].filter((tag) => overwrite || (tag === 0x0132 ? !dtThere : before[tag] == null));
  // the new bytes after the old ones (on an even offset): the date texts, the Exif IFD, IFD0
  const start = t.length + (t.length & 1);
  const at = {}; let p = start;
  for (const tag of write) { at[tag] = p; p += 20; }
  const exifEntries = ie.list.filter((e) => !write.includes(tagOf(e, le))).map((e) => Uint8Array.from(e));
  for (const tag of [0x9003, 0x9004]) if (write.includes(tag)) exifEntries.push(entry(le, tag, 2, 20, at[tag]));
  // a new Exif IFD (the block had IFD0 only): with the fields the standard marks mandatory, as in newExif
  if (!exifOff) exifEntries.push(...exifMandatory(le, facts));
  const exifAt = p, exifIfd = ifd(le, exifEntries, ie.next);
  p += exifIfd.length;
  const ifd0Entries = i0.list.filter((e) => tagOf(e, le) !== 0x8769 && !write.includes(tagOf(e, le))).map((e) => Uint8Array.from(e));
  if (write.includes(0x0132)) ifd0Entries.push(entry(le, 0x0132, 2, 20, at[0x0132]));
  ifd0Entries.push(entry(le, 0x8769, 4, 1, exifAt));
  const ifd0At = p, ifd0b = ifd(le, ifd0Entries, i0.next);
  p += ifd0b.length;
  if (p > MAX_TIFF) throw new DateError('exifFull', { size: p });
  const out = new Uint8Array(p);
  out.set(t);
  for (const tag of write) out.set(ascii20(date), at[tag]);
  out.set(exifIfd, exifAt); out.set(ifd0b, ifd0At);
  const h = writer(le); h.w32(ifd0At); out.set(h.bytes, 4);
  const names = { 0x0132: 'DateTime', 0x9003: 'DateTimeOriginal', 0x9004: 'DateTimeDigitized' };
  return { bytes: out, changes: write.map((tag) => ({ field: names[tag], from: before[tag], to: date })) };
}

// ---------- the file ----------
export const MAX_HEAD = 16 << 20; // the bytes before the picture data that are read (Exif, XMP, ICC … come there)
async function jpegHead(blob) {
  for (let n = 1 << 18; ; n *= 4) {
    const head = await read(blob, 0, Math.min(n, blob.size));
    const segs = jpegSegments(head);
    if (segs && segs.some((s) => s.m === 0xda)) return { head, segs };
    if (head.length >= blob.size) throw damaged('no picture data was found');
    if (n >= MAX_HEAD) throw damaged(`more than ${MAX_HEAD / 1048576} MiB of data before the picture`);
  }
}
// the picture's size from its frame header (SOF0 to SOF15 but DHT, JPG and DAC). Not crop-engine.js jpegFacts: that
// also reads the Exif orientation, and throws a RangeError on an orientation entry whose value lies outside the block
// (found by the mutated files of tests/name-dates.mjs, 2026-12-03)
function frameSize(head, segs) {
  const s = segs.find((x) => x.m >= 0xc0 && x.m <= 0xcf && x.m !== 0xc4 && x.m !== 0xc8 && x.m !== 0xcc);
  if (!s || s.data[1] - s.data[0] < 6) return null;
  const d = s.data[0];
  return { w: u16(head, d + 3, false), h: u16(head, d + 1, false) };
}
// resolution from a JFIF header: dots per inch (units 1) or per cm (2); else null
function jfifRes(head, segs) {
  const s = segs[0];
  if (!s || s.m !== 0xe0 || s.start !== 2 || segKind(head, s) !== 'jfif' || s.data[1] - s.data[0] < 12) return null;
  const d = s.data[0], units = head[d + 7], x = u16(head, d + 8, false), y = u16(head, d + 10, false);
  return (units === 1 || units === 2) && x && y ? { unit: units === 1 ? 2 : 3, xres: [x, 1], yres: [y, 1] } : null;
}
const DATE_TAKEN = /^(DateTimeOriginal|CreateDate)$/, XMP_TAKEN = /^XMP (exif:DateTimeOriginal|exif:DateTimeDigitized|photoshop:DateCreated|xmp:CreateDate)$/; // (XMP's forms of the Exif dates taken and digitized; xmp:ModifyDate, like Exif ModifyDate, is not a date taken)
// kinds this engine reads but does not write (the page says "not in this version")
async function otherKind(blob) {
  const h = await read(blob, 0, 12);
  if (str(h, 0, 4) === 'GIF8') return 'gif';
  if (str(h, 4, 4) === 'ftyp' && !/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif|avif|avis)$/.test(str(h, 8, 4))) return str(h, 8, 2) === 'qt' ? 'mov' : 'mp4';
  return null;
}
export const WRITES = ['jpeg'];
// what shiftDates notes that matters here: dates this tool leaves as they are (IPTC), and XMP it could not look into
// for a date taken (so a date there may stay beside the new one). The GPS notes are
// about moving GPS times: not used. photoDate adds 'zone' itself.
export const NOTES = ['iptc', 'xmp16', 'xmpPacked', 'xmpExtended'];
// photoDate: what the file holds now, and (date given) what this tool does with it; edit: the copy as a Blob
//   kind: jpeg | png | webp | heic | gif | mp4 | mov
//   now: the date taken shown for the file (Exif form, or as written when it is not one) or null, nowField: where it is
//   has: a date taken is there (Exif DateTimeOriginal or DateTimeDigitized, or XMP), xmp: one is in XMP
//   action (date given): add | overwrite | same | has | odd (a date taken not written as an Exif date) | far (overwrite
//   asked, but a date taken is where this engine does not write: a second Exif block, the thumbnail) | xmp | format
//   changes: [{ field, from, to }] (from null: the field was not there or not a date), notes: from shiftDates, and 'zone':
//   the file has a time zone for its date taken (zone: "+09:00"), which stays as it is beside the date written
export async function photoDate(blob, name, { date = null, overwrite = false, edit = false } = {}) {
  if (!blob.size) throw new DateError('empty');
  const other = await otherKind(blob);
  if (other) return { kind: other, now: null, nowField: null, has: false, xmp: false, zone: null, notes: [], action: date ? 'format' : null, changes: [], blob: null };
  const r = await shiftDates(blob, name, { seconds: 0 }); // what is there now (and a file cut short or damaged refused)
  const taken = r.changes.filter((c) => (c.where === 'Exif' && DATE_TAKEN.test(c.field)) || (c.where === 'XMP' && XMP_TAKEN.test(c.field)));
  // a date taken field that holds something else than a date shiftDates can move ("2020-01-02 03:04:05" in Exif, a year
  // alone in XMP); blanks and zeros are an unknown date, not one
  const odd = r.skipped.filter((c) => c.why !== 'blank' && filled(c.value) && ((c.where === 'Exif' && DATE_TAKEN.test(c.field)) || (c.where === 'XMP' && XMP_TAKEN.test(c.field))));
  const xmp = [...taken, ...odd].some((c) => c.where === 'XMP');
  const res = { kind: r.kind, now: r.main, nowField: null, has: taken.length + odd.length > 0, xmp, zone: null, notes: r.notes.filter((x) => NOTES.includes(x)), action: null, changes: [], blob: null };
  const m = ['DateTimeOriginal', 'CreateDate', 'ModifyDate'].map((f) => r.changes.find((c) => c.where === 'Exif' && c.field === f && c.from === r.main)).find(Boolean) || r.changes.find((c) => c.where === 'XMP');
  if (r.main && m) res.nowField = m.field;
  // a date taken only in XMP, without a time (photoshop:DateCreated="2020-01-02"): shiftDates gives no main date for it;
  // it is shown as written
  if (!res.now && taken.length) { res.now = taken[0].from; res.nowField = taken[0].field; }
  if (!taken.length && odd.length) { res.now = filled(odd[0].value); res.nowField = odd[0].field; }
  if (!date) return res;
  if (r.kind !== 'jpeg') { res.action = 'format'; return res; }
  const dto = taken.find((c) => c.where === 'Exif' && c.field === 'DateTimeOriginal');
  if (res.has && !overwrite) { res.action = dto && dto.from === date ? 'same' : xmp ? 'xmp' : taken.length ? 'has' : 'odd'; return res; }
  if (xmp) { res.action = 'xmp'; return res; } // overwrite asked, but the date taken in XMP would stay: left alone
  res.action = res.has ? (dto && dto.from === date && !odd.length && taken.every((c) => c.from === date) ? 'same' : 'overwrite') : 'add';
  if (res.action === 'same') return res;
  const { head, segs } = await jpegHead(blob);
  const exs = segs.filter((s) => s.m === 0xe1 && segKind(head, s) === 'exif'), ex = exs[0], tiffOf = (s) => head.subarray(s.data[0] + 6, s.data[1]);
  const t = ex ? tiffOf(ex) : null, extra = t ? exifExtras(t) : null;
  if (res.action === 'add' && extra && extra.any) { // a date taken of another type or too short, which shiftDates did not report
    Object.assign(res, { has: true, now: extra.any.value, nowField: extra.any.field, action: overwrite ? 'overwrite' : 'odd' });
    if (!overwrite) return res;
  }
  // a date taken this engine would leave beside the new one: in a second Exif block (shiftDates reads the first), or in the
  // thumbnail's directory. There is a date taken then; it is not replaced
  const far = extra && (extra.far || exs.slice(1).map((s) => exifExtras(tiffOf(s)).any).find(Boolean));
  if (far) { Object.assign(res, { has: true, now: far.value, nowField: far.field, action: overwrite ? 'far' : 'has' }); return res; }
  let parts;
  const fx = frameSize(head, segs), icc = segs.some((s) => s.m === 0xe2 && segKind(head, s) === 'icc');
  if (!fx || !fx.w || !fx.h) throw damaged('no frame header before the picture data');
  // the new APP1 segment and the bytes of the file it takes the place of ([at, end): the old Exif segment, or nothing)
  let seg, at, end, before;
  if (ex) {
    if (extra.zone) { res.zone = extra.zone; res.notes.push('zone'); }
    const a = addToExif(t, date, { overwrite: res.action === 'overwrite', facts: { w: fx.w, h: fx.h, icc } });
    res.changes = a.changes;
    seg = app1(a.bytes); at = ex.start; end = ex.end; before = blob.slice(0, at);
  } else {
    const res0 = jfifRes(head, segs) || {};
    const fresh = newExif({ date, w: fx.w, h: fx.h, ...res0, icc });
    res.changes = ['DateTime', 'DateTimeOriginal', 'DateTimeDigitized'].map((field) => ({ field, from: null, to: date }));
    // after the start of the file, and after an APP0 (JFIF) right there (crop-engine.js insertMetadata)
    at = end = segs[0] && segs[0].m === 0xe0 && segs[0].start === 2 ? segs[0].end : 2;
    seg = app1(fresh);
    before = insertMetadata(head.subarray(0, at), []);
  }
  // A Multi-Picture block (MPF, APP2: Ultra HDR gain maps, other pictures stored after this one) gives the length of
  // this first picture; the others are found by offsets from the MPF block itself, which move with it. So a change
  // before the MPF block makes the first length longer by the same bytes; a change after it would move the other
  // pictures away from their offsets: not written in this version.
  const mpf = segs.find((x) => x.m === 0xe2 && segKind(head, x) === 'mpf');
  let mpfSeg = null;
  if (mpf) {
    if (mpf.start < end) throw new DateError('mpf', { why: 'its Exif block comes after its Multi-Picture block' });
    mpfSeg = mpfLonger(head.subarray(mpf.start, mpf.end), seg.length - (end - at));
  }
  if (!edit) return res;
  parts = mpf ? [before, seg, blob.slice(end, mpf.start), mpfSeg, blob.slice(mpf.end)] : [before, seg, blob.slice(end)];
  res.blob = new Blob(parts, { type: 'image/jpeg' });
  return res;
}
// The totals of the copies, checked before any result is offered: what one ZIP made on the page can hold without ZIP64
// (src/common.js zipBlob: under 4 GiB with its headers, at most 65,535 files). Per copy its bytes and its entry's
// headers (two of about 50 bytes with the name, written twice). Over a limit: DateError outBig or outMany with
// { limit, got, n }, before the limit is passed (src/heavy.js tally).
export const OUT_LIMITS = { bytes: 0xffffffff - 0x1000000, items: 65535 };
export function outputTotals(items, limits = OUT_LIMITS) {
  const t = tally({ items: { limit: limits.items, code: 'outMany' }, bytes: { limit: limits.bytes, code: 'outBig' } }, { error: (code, info) => new DateError(code, { limit: info.limit, got: info.got, n: items.length }) });
  for (const it of items) { t.add('items', 1); t.add('bytes', it.size + 100 + 3 * String(it.name || '').length); }
  return { bytes: t.used('bytes'), n: t.used('items') };
}
// a copy of an MPF segment (FF E2, length, "MPF\0", TIFF) whose first MP entry's image size is longer by `delta`
// (CIPA DC-007, MP Entry: 16 bytes each, the size at +4, the first entry the picture this file starts with)
export function mpfLonger(segBytes, delta) {
  const out = segBytes.slice(), t = out.subarray(8), bad = () => new DateError('mpf', { why: 'its Multi-Picture block could not be read' });
  if (str(out, 4, 4) !== 'MPF\0' || t.length < 8) throw bad();
  const le = str(t, 0, 2) === 'II';
  if ((!le && str(t, 0, 2) !== 'MM') || u16(t, 2, le) !== 42) throw bad();
  const d = readEntries(t, u32(t, 4, le), le), e = d && d.list.find((x) => tagOf(x, le) === 0xb002);
  if (!e || u16(e, 2, le) !== 7) throw bad();
  const count = u32(e, 4, le), off = u32(e, 8, le);
  if (count < 16 || off + 16 > t.length) throw bad();
  const size = u32(t, off + 4, le) + delta;
  if (size <= 0 || size > 0xffffffff) throw bad();
  const w = writer(le); w.w32(size); t.set(w.bytes, off + 4);
  return out;
}
function app1(tiff) {
  const n = tiff.length + 10, s = new Uint8Array(n); // marker 2, length 2, "Exif\0\0" 6
  s[0] = 0xff; s[1] = 0xe1; s[2] = (n - 2) >> 8; s[3] = (n - 2) & 255;
  s.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4); s.set(tiff, 10);
  return s;
}
