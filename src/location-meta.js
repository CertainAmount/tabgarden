// Removes location metadata from photo and video files without re-encoding anything, written from the format
// specifications (JPEG/JFIF markers, TIFF 6.0 and Exif 2.32 IFDs, XMP, IPTC IIM in Photoshop resources, PNG chunks,
// RIFF WebP chunks, ISO base media file format boxes for HEIC/HEIF, MOV and MP4). No library, no network.
// Works on a Blob (a File in the browser) and reads only the parts it needs with slice(), so a 4 GB video is not
// loaded into memory: the result is a Blob made of slices of the original plus the few changed bytes.
// The image data (JPEG scan, PNG IDAT, WebP VP8/VP8L, HEIC items other than Exif/XMP) and the media data of videos
// (mdat, sample tables) are never touched, so they stay byte for byte the same.
//
// Design (after two code reviews on 2026-11-30):
// (A) Names: a field counts as location when a word of its name says so (isLocationName below), whatever the
//     namespace or case, not when it is on a fixed list. The rule was checked against exiftool's tag tables
//     (research/remove-location/name-rules.csv).
// (B) Structure: every IFD reachable from IFD0 is walked (next links, Exif IFD, Interop, SubIFDs; not maker notes)
//     to find GPS IFDs; XMP is read wherever it sits (JPEG APP1 and extended XMP, any PNG text chunk, ImageMagick raw
//     profiles, WebP, HEIC items and uuid boxes, video uuid and XMP_ boxes at any depth) in UTF-8 or UTF-16; IPTC
//     whatever carries it (APP13, PNG raw profiles iptc/8bim).
// (C) A net that does not depend on those readers: the whole file is searched for things that look like metadata
//     (an XMP packet, an Exif or TIFF header, a Photoshop IPTC resource) outside the parts this module read, and the
//     copy for ISO 6709 position text; anything found gives a warning ('unread'), so a file is never called clean
//     because a reader missed something. And the values taken out are searched for in the copy.
// (D) Limits are per file (bytes unpacked, XMP bytes, item extents), and every scanner is linear in its input.
//
// stripLocation(blob, name) -> { blob, kind, removed: [{ where, field }], unchanged, warnings, places }
// scanLocation(blob, name)  -> { fields, warnings }
// Errors are LocError with a code: empty, unknown, mismatch, cut, unsupported, left, left2.

export class LocError extends Error {
  constructor(code, info = {}) { super(code + (info.why ? ': ' + info.why : '')); this.code = code; this.info = info; }
}

// ---------- small byte helpers ----------
// Reads go through a 1 MB window per Blob, so walking many small boxes, chunks or segments does not cost one
// slice() per header. Large reads bypass it. Copies are returned.
const WIN = 1 << 20, CACHE = new WeakMap();
const rd = async (blob, off, len) => {
  if (len > WIN) return new Uint8Array(await blob.slice(off, off + len).arrayBuffer());
  const end = Math.min(off + len, blob.size);
  let c = CACHE.get(blob);
  if (!c || off < c.off || end > c.off + c.buf.length) { c = { off, buf: new Uint8Array(await blob.slice(off, off + WIN).arrayBuffer()) }; CACHE.set(blob, c); }
  return c.buf.slice(off - c.off, Math.max(off, end) - c.off);
};
const u16 = (b, o, le) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
const u32 = (b, o, le) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
const w16 = (b, o, v, le) => { if (le) { b[o] = v & 255; b[o + 1] = v >> 8; } else { b[o] = v >> 8; b[o + 1] = v & 255; } };
const w32 = (b, o, v, le) => { const x = [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; for (let i = 0; i < 4; i++) b[o + i] = le ? x[3 - i] : x[i]; };
const LATIN1 = new TextDecoder('latin1'); // one character per byte, so positions stay byte offsets (it is windows-1252: bytes 0x80-0x9F are other characters, so compare those as bytes)
const str = (b, o, n) => LATIN1.decode(b.subarray(o, Math.min(b.length, o + n)));
// a true Latin-1 view (char code = byte), for text whose bytes must be got back exactly
const bin = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
const unbin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const UTF8 = new TextDecoder('utf-8');
const utf8OrLatin1 = (b) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return bin(b); } };
const unescapeXml = (t) => t.replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const utf16 = (t, le) => { const b = new Uint8Array(t.length * 2); for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); b[2 * i + (le ? 0 : 1)] = c & 255; b[2 * i + (le ? 1 : 0)] = c >> 8; } return b; };
// a value to look for in the copy, in every way it may be written there: UTF-8, UTF-16 (both byte orders) and, for
// text that is not plain ASCII, as XML character references (&#xC11C; &#xc11c; &#50460;)
function needleOf(name, raw) {
  const t = String(name), enc = new TextEncoder(), needles = [enc.encode(t), utf16(t, true), utf16(t, false)];
  if (/[^\x00-\x7f]/.test(t)) for (const f of [(c) => `&#x${c.toString(16).toUpperCase()};`, (c) => `&#x${c.toString(16)};`, (c) => `&#${c};`]) needles.push(enc.encode([...t].map((ch) => (ch.codePointAt(0) > 127 ? f(ch.codePointAt(0)) : ch)).join('')));
  if (raw) needles.push(raw);
  return { name: t, needles };
}
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
const be32 = (v) => { const b = new Uint8Array(4); w32(b, 0, v, false); return b; };
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const printable = (s) => String(s).replace(/[^\x20-\x7e\xa9]/g, '?'); // box names in sentences: no control characters; © stays (©xyz, ©plc)
let CRC_T = null;
function crc32(parts) {
  if (!CRC_T) { CRC_T = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_T[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- limits (per file) ----------
export const LIMITS = {
  boxes: 200000, // boxes at one level (the top of a file, or inside a box read whole)
  walk: 2000000, // boxes walked in a video
  chunks: 200000, // PNG or WebP chunks
  segments: 10000, // JPEG segments
  fill: 4096, // fill bytes between two JPEG markers
  depth: 12, // boxes nested in a video
  unpacked: 8 << 20, // packed metadata unpacked in one file
  xmp: 8 << 20, // XMP in one file
  ifds: 256, // Exif directories
  entries: 100000, // Exif entries, in all directories
  extents: 64, // pieces of one HEIC metadata item
  itemBytes: 16 << 20, // HEIC Exif and XMP items
  appBytes: 32 << 20, // JPEG metadata segments
  box: 64 << 20, // a box read whole: a HEIC meta box, a video's udta or meta box (a larger uuid box is not read)
};
const MAX_BOXES = LIMITS.boxes, MAX_WALK = LIMITS.walk, MAX_CHUNKS = LIMITS.chunks, MAX_SEGMENTS = LIMITS.segments, MAX_FILL = LIMITS.fill, MAX_DEPTH = LIMITS.depth;
const MAX_UNPACKED = LIMITS.unpacked, MAX_XMP = LIMITS.xmp, MAX_IFDS = LIMITS.ifds, MAX_ENTRIES = LIMITS.entries, MAX_EXTENTS = LIMITS.extents, MAX_ITEM_BYTES = LIMITS.itemBytes, MAX_APP_BYTES = LIMITS.appBytes;
const MB = (n) => `${n / 1048576} MB`; // (the page counts 1 MB as 1,048,576 bytes)
const tooMany = (what) => new LocError('unsupported', { why: `more than ${what}` });
const newCtx = () => ({ fields: [], warn: new Set(), placeFields: new Set(), handled: [], media: [], unpacked: 0, xmp: 0 });

// ---------- (A) which names are location ----------
// Words of a name (camelCase, dots, dashes, underscores): GPSLatitude -> gps latitude, shotLocation -> shot location,
// com.apple.quicktime.location.ISO6709 -> com apple quicktime location iso6709.
const words = (n) => (String(n).match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g) || []).map((w) => w.toLowerCase());
const LOC_WORDS = new Set(['latitude', 'longitude', 'lat', 'lon', 'lng', 'longtitude', 'location', 'locations', 'locality', 'city', 'country', 'province', 'sublocation', 'altitude', 'coordinates', 'coordinate', 'coords', 'geography']);
// Names written in one case with no word breaks (shotlocation, COUNTRYNAME, creatorcity) have no camelCase to split,
// so each such run is also checked as a whole: it counts when it contains a long place word (STRONG; short ones such
// as city, state, lat or geo are not used this way: capacity, statement), or when it ends in city, country or
// province (not -acity/-ocity/-icity: capacity, velocity, electricity). Measured on exiftool's tag names written in
// lower case, upper case, snake_case and kebab-case (research/remove-location/name-rules.csv).
const STRONG = /gps|latitude|longitude|longtitude|geoloc|geotag|geograph|georef|geodetic|location|locality|countrycode|countryname|provincestate|stateprovince|stateorprovince|altitude|coordinate|iso6709/;
const oneCase = (seg) => /[a-z]/i.test(seg) && (seg === seg.toLowerCase() || seg === seg.toUpperCase());
export function isLocationName(name) {
  const w = words(name);
  if (w.some((x) => LOC_WORDS.has(x) || /^(geo|gps|locat)/.test(x))) return true;
  if (/iso\s*6709/i.test(name)) return true;
  // "State" alone (photoshop:State) or with Province; not RequestState, SyncState or a Lightroom retouch state
  if (w.includes('state') && (w.length === 1 || w.includes('province'))) return true;
  for (const seg of String(name).split(/[^A-Za-z0-9]+/)) {
    if (!oneCase(seg)) continue;
    const c = seg.toLowerCase();
    if (STRONG.test(c) || /(?<![aio])city$|country$|province$/.test(c)) return true;
  }
  return false;
}
const isTimeName = (name) => words(name).some((x) => x === 'time' || x === 'date' || x === 'stamp' || x === 'timestamp' || x === 'datestamp');
const PLACE_WORDS = /^(city|country|province|state|locality|location|sublocation|place|name|region|area|address)$/;
// the texts the pattern /[+-]?\d{1,3}(?:[.,]\d+)*[.,]\d{3,}[NSEW]?(?:[+-]\d{1,3}[.,]\d{3,}(?:[+-][\d.]+)?\/?)?/g finds,
// read once from the start: the pattern looked from each digit of a long run of digits and separators to the end of the
// run (1.1.1.1…: time in the square of the run). From a start, the digits (1 to 3, a longer run fails) and the blocks
// of a separator and digits after them up to the last block of 3 or more digits; then a letter N S E W, and a second
// coordinate (sign, 1 to 3 digits, separator, 3 or more digits, a sign and digits and dots, /). A start that fails
// because no block of 3 digits follows fails for every start up to the end of those blocks too.
export function coordsIn(s) {
  const out = [], n = s.length;
  const dig = (k) => { const c = s.charCodeAt(k); return c >= 48 && c <= 57; };
  const sep = (k) => s[k] === '.' || s[k] === ',';
  const sign = (k) => s[k] === '+' || s[k] === '-';
  const run = (k) => { while (k < n && dig(k)) k++; return k; };
  let i = 0;
  while (i < n) {
    let j = i;
    if (sign(i) && dig(i + 1)) j = i + 1;
    else if (!dig(i)) { i++; continue; }
    const e0 = run(j);
    if (e0 - j > 3) { i = Math.max(i + 1, e0 - 3); continue; }
    let k = e0, last = -1;
    while (sep(k) && dig(k + 1)) { const e = run(k + 1); if (e - k - 1 >= 3) last = e; k = e; }
    if (last < 0) { i = k; continue; }
    let p = last;
    if (s[p] === 'N' || s[p] === 'S' || s[p] === 'E' || s[p] === 'W') p++;
    if (sign(p)) {
      const a = p + 1, e = run(a);
      if (e > a && e - a <= 3 && sep(e)) {
        const f = run(e + 1);
        if (f - e - 1 >= 3) {
          let q = f;
          if (sign(q) && (dig(q + 1) || s[q + 1] === '.')) { q++; while (q < n && (dig(q) || s[q] === '.')) q++; }
          if (s[q] === '/') q++;
          p = q;
        }
      }
    }
    out.push(s.slice(i, p));
    i = p;
  }
  return out;
}
// values of a removed field to look for in the copy: coordinates (decimal numbers with 3+ decimals, ISO 6709) and
// place names (from name-like fields); times and dates are not values to look for (they also sit in CreateDate)
function valuesOf(name, text) {
  const coords = [], places = [];
  if (isTimeName(name)) return { coords, places };
  const w = words(name), placeField = w.some((x) => PLACE_WORDS.test(x)) && !w.some((x) => /^(gps|lat|lon|latitude|longitude|altitude)$/.test(x));
  for (const c of coordsIn(String(text))) coords.push(needleOf(c));
  // a place is a whole text value (one text node or attribute: "Olympic Park", not "Park")
  if (placeField) for (const v of String(text).split(/[\n\r\t]|\s{2,}/)) {
    const t = v.trim();
    if (t.length >= 4 && /\p{L}/u.test(t) && !/^(data|mdta|free)$/.test(t) && !/^\d{2,4}[-:]/.test(t)) places.push(needleOf(t));
  }
  return { coords, places };
}

// ---------- TIFF / Exif ----------
// All changes are made in place, so no offset inside the Exif block moves (maker notes often hold absolute
// offsets): each GPS pointer entry is taken out of its IFD by shifting the later entries up 12 bytes, and the GPS
// IFD with its values is overwritten with zeros.
const GPS_NAMES = ['GPSVersionID', 'GPSLatitudeRef', 'GPSLatitude', 'GPSLongitudeRef', 'GPSLongitude', 'GPSAltitudeRef', 'GPSAltitude', 'GPSTimeStamp', 'GPSSatellites', 'GPSStatus', 'GPSMeasureMode', 'GPSDOP', 'GPSSpeedRef', 'GPSSpeed', 'GPSTrackRef', 'GPSTrack', 'GPSImgDirectionRef', 'GPSImgDirection', 'GPSMapDatum', 'GPSDestLatitudeRef', 'GPSDestLatitude', 'GPSDestLongitudeRef', 'GPSDestLongitude', 'GPSDestBearingRef', 'GPSDestBearing', 'GPSDestDistanceRef', 'GPSDestDistance', 'GPSProcessingMethod', 'GPSAreaInformation', 'GPSDateStamp', 'GPSDifferential', 'GPSHPositioningError'];
function tiffInfo(t) {
  if (t.length < 8) return null;
  const bo = str(t, 0, 2);
  if (bo !== 'II' && bo !== 'MM') return null;
  const le = bo === 'II';
  if (u16(t, 2, le) !== 42) return null;
  return { le, ifd0: u32(t, 4, le) };
}
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
function readIfd(t, off, le) {
  if (!off || off + 2 > t.length) return null;
  const n = u16(t, off, le);
  if (off + 2 + n * 12 + 4 > t.length) return null;
  const entries = [];
  for (let i = 0; i < n; i++) {
    const e = off + 2 + i * 12, type = u16(t, e + 2, le), count = u32(t, e + 4, le), size = (TYPE_SIZE[type] || 1) * count;
    entries.push({ at: e, tag: u16(t, e, le), type, count, size, valueAt: size > 4 ? u32(t, e + 8, le) : e + 8, value: u32(t, e + 8, le) });
  }
  return { off, n, entries, next: u32(t, off + 2 + n * 12, le) };
}
// every IFD reachable from IFD0: next links, Exif IFD (0x8769), Interop (0xA005), SubIFDs (0x014A); maker notes
// (0x927C) are not entered. GPS IFDs are the targets of 0x8825 in any of them.
function allIfds(t, info) {
  const out = [], seen = new Set(), queue = [info.ifd0];
  let entries = 0; // in total: 255 overlapping directories of 65,535 entries each took 2.4 GB before
  while (queue.length) {
    const o = queue.shift();
    if (!o || seen.has(o)) continue;
    if (seen.size >= MAX_IFDS) throw tooMany(`${MAX_IFDS} Exif directories`);
    seen.add(o);
    if (o + 2 <= t.length && (entries += u16(t, o, info.le)) > MAX_ENTRIES) throw tooMany(`${MAX_ENTRIES.toLocaleString('en')} Exif entries`);
    const d = readIfd(t, o, info.le);
    if (!d) continue;
    out.push(d); queue.push(d.next);
    for (const e of d.entries) {
      if (e.tag === 0x8769 || e.tag === 0xa005) queue.push(e.value);
      if (e.tag === 0x014a) for (let k = 0; k < Math.min(e.count, 64); k++) { const at = e.count === 1 ? e.at + 8 : e.valueAt + 4 * k; if (at + 4 <= t.length) queue.push(u32(t, at, info.le)); }
    }
  }
  return out;
}
// tiffProcess: GPS fields (and an XMP packet in tag 700) of a TIFF block; with edit, they are removed in place
function tiffProcess(t, ctx, edit) {
  const info = tiffInfo(t);
  if (!info) throw new LocError('unsupported', { why: 'an Exif block with a damaged header' });
  const le = info.le, ifds = allIfds(t, info);
  let found = 0;
  for (const d of ifds) {
    for (const e of d.entries) if (e.tag === 0x927c) ctx.warn.add('makernote');
    const ptrs = d.entries.filter((e) => e.tag === 0x8825);
    for (const p of ptrs) {
      const g = readIfd(t, p.value, le);
      if (!g) { ctx.fields.push({ where: 'Exif GPS', field: 'GPSInfo' }); found++; continue; }
      for (const x of g.entries) {
        const coord = [2, 4, 20, 22].includes(x.tag) && x.size >= 8 && x.valueAt + x.size <= t.length ? [{ name: '', needles: [t.slice(x.valueAt, x.valueAt + x.size)] }] : [];
        ctx.fields.push({ where: 'Exif GPS', field: GPS_NAMES[x.tag] || `GPS tag 0x${x.tag.toString(16)}`, coords: coord }); found++;
      }
      if (!g.entries.length) { ctx.fields.push({ where: 'Exif GPS', field: 'GPSInfo' }); found++; }
      if (edit) {
        for (const x of g.entries) if (x.size > 4 && x.valueAt + x.size <= t.length) t.fill(0, x.valueAt, x.valueAt + x.size);
        t.fill(0, g.off, g.off + 2 + g.n * 12 + 4);
      }
    }
    if (edit && ptrs.length) { // take the pointer entries out: later entries move up, the count drops, the next-IFD offset follows
      let n = d.n;
      for (let i = d.n - 1; i >= 0; i--) {
        if (u16(t, d.off + 2 + i * 12, le) !== 0x8825) continue;
        const end = d.off + 2 + n * 12 + 4, at = d.off + 2 + i * 12;
        t.copyWithin(at, at + 12, end); t.fill(0, end - 12, end); n--;
      }
      w16(t, d.off, n, le);
    }
  }
  const d0 = ifds[0], x = d0 && d0.entries.find((e) => e.tag === 0x02bc);
  if (x && x.valueAt + x.size <= t.length) xmpProcess(t.subarray(x.valueAt, x.valueAt + x.size), ctx, edit, 'XMP in Exif');
  return found;
}

// ---------- XMP ----------
// Location properties are overwritten with spaces, so the packet keeps its length. The packet's encoding is found
// from its byte order mark or its first characters (UTF-8, UTF-16 little or big endian); positions stay byte offsets.
// The scanner reads tags with quoted attribute values (a ">" inside a value does not end a tag), comments, CDATA and
// processing instructions in one pass (linear in the size; a block that ends inside one of them is refused).
function xmpView(b) {
  let off = 0, w = 1, le = false;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) off = 3;
  else if (b[0] === 0xff && b[1] === 0xfe) { off = 2; w = 2; le = true; }
  else if (b[0] === 0xfe && b[1] === 0xff) { off = 2; w = 2; }
  else if (b.length > 3 && b[1] === 0 && b[3] === 0 && b[0] && b[2]) { w = 2; le = true; }
  else if (b.length > 3 && b[0] === 0 && b[2] === 0 && b[1] && b[3]) w = 2;
  const body = b.subarray(off, off + ((b.length - off) & (w === 2 ? ~1 : ~0)));
  const s = w === 1 ? bin(body) : new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(body);
  return { s, w, le, off, b };
}
function blank(v, start, end) {
  for (let i = start; i < end; i++) {
    const p = v.off + i * v.w;
    if (v.w === 1) v.b[p] = 0x20; else if (v.le) { v.b[p] = 0x20; v.b[p + 1] = 0; } else { v.b[p] = 0; v.b[p + 1] = 0x20; }
  }
}
function xmlTokens(s) { // [{ close, self, name, start, end, attrs: [{ name, start, end, value }] }], bad
  const out = [], n = s.length;
  let i = 0;
  for (;;) {
    const lt = s.indexOf('<', i);
    if (lt < 0) return { out, bad: false };
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) return { out, bad: true }; i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) return { out, bad: true }; i = e + 3; continue; }
    if (s.startsWith('<?', lt)) { const e = s.indexOf('?>', lt + 2); if (e < 0) return { out, bad: true }; i = e + 2; continue; }
    let j = lt + 1, q = 0;
    for (; j < n; j++) { const c = s.charCodeAt(j); if (q) { if (c === q) q = 0; } else if (c === 34 || c === 39) q = c; else if (c === 62) break; }
    if (j >= n) return { out, bad: true };
    i = j + 1;
    if (s[lt + 1] === '!') continue;
    const close = s[lt + 1] === '/';
    let k = lt + 1 + (close ? 1 : 0);
    const ns = k;
    while (k < j && !/[\s/>]/.test(s[k])) k++;
    const name = s.slice(ns, k);
    if (!name) return { out, bad: true };
    const self = !close && s[j - 1] === '/', attrs = [];
    while (k < j) { // attributes: name = "value"
      while (k < j && /[\s/]/.test(s[k])) k++;
      const a0 = k;
      while (k < j && !/[\s=/>]/.test(s[k])) k++;
      const an = s.slice(a0, k);
      while (k < j && /\s/.test(s[k])) k++;
      if (!an || s[k] !== '=') { if (k < j) k++; continue; }
      k++;
      while (k < j && /\s/.test(s[k])) k++;
      const qc = s[k];
      if (qc !== '"' && qc !== "'") { k++; continue; }
      const e = s.indexOf(qc, k + 1);
      if (e < 0 || e > j) return { out, bad: true };
      attrs.push({ name: an, start: a0, end: e + 1, value: s.slice(k + 1, e) });
      k = e + 1;
    }
    out.push({ close, self, name, start: lt, end: j + 1, attrs });
  }
}
const localName = (q) => q.slice(q.indexOf(':') + 1);
// fields where a place may be written that are not removed (dc:coverage holds a place or a period): reported
const PLACEISH = /^(coverage)$/i;
// mobile network cell identifiers (cell:cellid, cgi, lac = LocationAreaCode, mcc, mnc) locate a phone: removed like location
const CELLISH = /^(cellid|cgi|lac|mcc|mnc|cellidentity)$/i;
const xmpLoc = (n) => isLocationName(n) || CELLISH.test(n);
const textOf = (x) => x.replace(/<[^>]*>/g, '\n'); // text nodes stay apart (each is one value)
function xmpProcess(b, ctx, edit, where = 'XMP') {
  ctx.xmp += b.length;
  if (ctx.xmp > MAX_XMP) throw tooMany(`${MB(MAX_XMP)} of XMP in one file`);
  const v = xmpView(b), { out: toks, bad } = xmlTokens(v.s);
  if (bad) throw new LocError('unsupported', { why: 'an XMP block that is not well formed (it ends inside a tag, a comment or a similar part)' });
  const hits = [], stack = [];
  let inside = 0;
  for (const t of toks) {
    if (t.close) { const top = stack.pop(); if (top && top.loc) { inside--; hits.push({ start: top.start, end: t.end, field: top.field, text: textOf(v.s.slice(top.bodyAt, t.start)) }); } continue; }
    if (inside) { if (!t.self) stack.push({ loc: false }); continue; }
    const name = localName(t.name);
    if (xmpLoc(name)) {
      if (t.self) hits.push({ start: t.start, end: t.end, field: name, text: t.attrs.map((a) => a.value).join(' ') });
      else { stack.push({ loc: true, start: t.start, bodyAt: t.end, field: name }); inside++; }
      continue;
    }
    if (PLACEISH.test(name)) ctx.placeFields.add(t.name);
    if (!t.self) stack.push({ loc: false });
    for (const a of t.attrs) if (PLACEISH.test(localName(a.name))) ctx.placeFields.add(a.name);
    for (const a of t.attrs) if (!/^xmlns(:|$)/.test(a.name) && xmpLoc(localName(a.name))) hits.push({ start: a.start, end: a.end, field: localName(a.name), text: a.value });
  }
  for (const h of hits) {
    // the value as Unicode text: a one-byte packet is UTF-8 read byte by byte, so its bytes are decoded again
    const { coords, places } = valuesOf(h.field, unescapeXml(v.w === 1 ? UTF8.decode(unbin(h.text)) : h.text));
    ctx.fields.push({ where, field: h.field, coords, places });
    if (edit) blank(v, h.start, h.end);
  }
  return hits.length;
}
const looksLikeXmp = (b) => { const s = LATIN1.decode(b.subarray(0, Math.min(b.length, 1 << 16))); return /<x:xmpmeta|<rdf:RDF|x\0:\0x\0m\0p\0m\0e\0t\0a|\0x\0:\0x\0m\0p\0m\0e\0t\0a/.test(s); };

// ---------- IPTC IIM (in Photoshop resources or bare) ----------
// IIM record 2 datasets: 26 Content Location Code, 27 Content Location Name, 90 City, 92 Sub-location,
// 95 Province/State, 100 Country Code, 101 Country Name
const IPTC_LOC = { 26: 'ContentLocationCode', 27: 'ContentLocationName', 90: 'City', 92: 'Sub-location', 95: 'Province-State', 100: 'Country-PrimaryLocationCode', 101: 'Country-PrimaryLocationName' };
function iptcDatasets(b) {
  const out = [];
  for (let i = 0; i + 5 <= b.length && b[i] === 0x1c;) {
    let len = u16(b, i + 3, false), h = 5;
    if (len & 0x8000) { const n = len & 0x7fff; if (n > 4) break; len = 0; for (let k = 0; k < n; k++) len = len * 256 + b[i + 5 + k]; h += n; }
    out.push({ at: i, rec: b[i + 1], ds: b[i + 2], hl: i + h, end: i + h + len });
    i += h + len;
  }
  return out;
}
function psResources(p) {
  const out = [];
  for (let i = 0; i + 12 <= p.length && str(p, i, 4) === '8BIM';) {
    const id = u16(p, i + 4, false), nl = p[i + 6], nameLen = (nl + 2) & ~1, sizeAt = i + 6 + nameLen, size = u32(p, sizeAt, false), data = sizeAt + 4, end = data + size + (size & 1);
    if (data + size > p.length) break;
    out.push({ start: i, id, head: p.subarray(i, sizeAt), data: p.subarray(data, data + size), end });
    i = end;
  }
  return out;
}
const PS_SIG = 'Photoshop 3.0\0';
function iimProcess(d, ctx, edit) { // bare IIM datasets -> new bytes
  const keep = [];
  let n = 0;
  for (const x of iptcDatasets(d)) {
    if (x.rec === 2 && IPTC_LOC[x.ds]) { const v = d.subarray(x.hl, x.end); ctx.fields.push({ where: 'IPTC', field: IPTC_LOC[x.ds], places: v.length >= 4 ? [needleOf(utf8OrLatin1(v), v.slice())] : [] }); n++; }
    else keep.push(d.subarray(x.at, x.end));
  }
  return { n, bytes: n && edit ? cat(...keep) : d };
}
function psProcess(p, ctx, edit) { // Photoshop resources (8BIM…) -> new bytes; resource 0x0404 is IIM
  const parts = [];
  let last = 0, n = 0;
  for (const r of psResources(p)) {
    if (r.id !== 0x0404) continue;
    const x = iimProcess(r.data, ctx, edit);
    n += x.n;
    if (x.n && edit) { parts.push(p.subarray(last, r.start), r.head, be32(x.bytes.length), x.bytes, x.bytes.length & 1 ? new Uint8Array(1) : new Uint8Array(0)); last = r.end; }
  }
  if (!n || !edit) return { n, bytes: p };
  parts.push(p.subarray(last));
  return { n, bytes: cat(...parts) };
}
function iptcProcess(b, ctx, edit) { // APP13 payload, a raw profile "8bim" or "iptc": whatever it starts with
  if (str(b, 0, 14) === PS_SIG) { const r = psProcess(b.subarray(14), ctx, edit); return { n: r.n, read: true, bytes: r.n && edit ? cat(ascii(PS_SIG), r.bytes) : b }; }
  if (str(b, 0, 4) === '8BIM') return { ...psProcess(b, ctx, edit), read: true };
  if (b[0] === 0x1c) return { ...iimProcess(b, ctx, edit), read: true };
  return { n: 0, bytes: b, read: false };
}

// ---------- JPEG ----------
const XMP_SIG = 'http://ns.adobe.com/xap/1.0/\0', XMP_EXT_SIG = 'http://ns.adobe.com/xmp/extension/\0';
async function jpegSegments(blob) {
  const segs = []; let i = 2, fill = 0, appBytes = 0;
  for (;;) {
    const h = await rd(blob, i, 4);
    if (h.length < 4) throw new LocError('cut');
    if (h[0] !== 0xff) throw new LocError('unsupported', { why: 'a JPEG marker was expected' });
    const m = h[1];
    if (m === 0xff) { if (++fill > MAX_FILL) throw tooMany(`${MAX_FILL} fill bytes between JPEG markers`); i++; continue; }
    fill = 0;
    if (segs.length >= MAX_SEGMENTS) throw tooMany(`${MAX_SEGMENTS.toLocaleString('en')} JPEG segments`);
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9) throw new LocError('unsupported', { why: 'no image data in this JPEG' });
    const len = u16(h, 2, false);
    if (len < 2 || i + 2 + len > blob.size) throw new LocError('cut');
    const meta = (m >= 0xe0 && m <= 0xef) || m === 0xfe;
    if (meta && (appBytes += len) > MAX_APP_BYTES) throw tooMany(`${MB(MAX_APP_BYTES)} of JPEG metadata segments`);
    segs.push({ m, off: i, len: len + 2, data: meta ? await rd(blob, i + 4, len - 2) : null });
    i += 2 + len;
    if (m === 0xda) return { segs, scan: i };
  }
}
// Where the image ends: the first EOI marker (FFD9) after the scan data (inside entropy-coded data FF is only
// followed by 00 or a restart marker). -1 if the file is cut off before it.
async function jpegEnd(blob, scan) {
  const STEP = 4 << 20;
  let prev = 0;
  for (let o = scan; o < blob.size; o += STEP) {
    const b = await rd(blob, o, STEP + 1);
    if (prev === 0xff && b[0] === 0xd9) return o + 1;
    for (let k = 0; k + 1 < b.length; k++) if (b[k] === 0xff && b[k + 1] === 0xd9) return o + k + 2;
    prev = b[b.length - 1];
  }
  return -1;
}
const segBytes = (m, payload) => { const b = new Uint8Array(4 + payload.length); b[0] = 0xff; b[1] = m; w16(b, 2, payload.length + 2, false); b.set(payload, 4); return b; };
const isExifSeg = (s) => s.m === 0xe1 && str(s.data, 0, 6) === 'Exif\0\0';
const isXmpSeg = (s) => s.m === 0xe1 && str(s.data, 0, 29) === XMP_SIG;
const isExtSeg = (s) => s.m === 0xe1 && str(s.data, 0, 35) === XMP_EXT_SIG;
async function jpeg(blob, ctx, edit) {
  const { segs, scan } = await jpegSegments(blob);
  const end = await jpegEnd(blob, scan);
  if (end < 0) throw new LocError('cut');
  if (end < blob.size) { // data after the image: pictures (MPF), a motion-photo video; a few newline or zero bytes are not
    const tail = await rd(blob, end, Math.min(blob.size - end, 4096));
    if (blob.size - end > 4096 || tail.some((x) => x !== 0 && x !== 0x0a && x !== 0x0d && x !== 0x20)) ctx.warn.add('attached');
  }
  const out = segs.map((s) => ({ s, bytes: null })); // bytes: replacement (null = unchanged)
  let changed = false;
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    if (!s.data) continue;
    if (s.m === 0xe2 && str(s.data, 0, 4) === 'MPF\0') { ctx.warn.add('attached'); ctx.handled.push([s.off, s.off + s.len]); }
    if (s.m === 0xfe) ctx.warn.add('comment');
    if (isExifSeg(s)) {
      // an Exif block that goes on in the following APP1 segments (no header of their own, or a header with no valid
      // TIFF after it) is read as one: GPS values stored in the continuation are zeroed there too
      const group = [k];
      for (let j = k + 1; j < segs.length && segs[j].m === 0xe1 && segs[j].data && !isXmpSeg(segs[j]) && !isExtSeg(segs[j]); j++) {
        if (isExifSeg(segs[j]) && tiffInfo(segs[j].data.subarray(6))) break;
        group.push(j);
      }
      const pieces = group.map((g, n) => { const d = segs[g].data; return n && isExifSeg(segs[g]) ? 6 : n ? 0 : 6; });
      const joined = cat(...group.map((g, n) => segs[g].data.subarray(pieces[n])));
      const before = joined.slice();
      tiffProcess(joined, ctx, edit);
      for (const g of group) ctx.handled.push([segs[g].off, segs[g].off + segs[g].len]);
      if (edit && !sameBytes(before, joined)) {
        let p = 0;
        group.forEach((g, n) => { const d = segs[g].data.slice(), len = d.length - pieces[n]; d.set(joined.subarray(p, p + len), pieces[n]); p += len; out[g].bytes = segBytes(0xe1, d); });
        changed = true;
      }
      k = group[group.length - 1];
      continue;
    }
    if (isXmpSeg(s)) {
      const d = s.data.slice();
      if (xmpProcess(d.subarray(29), ctx, edit) && edit) { out[k].bytes = segBytes(0xe1, d); changed = true; }
      ctx.handled.push([s.off, s.off + s.len]);
      continue;
    }
    if (s.m === 0xed) {
      const r = iptcProcess(s.data, ctx, edit);
      if (r.n && edit) { out[k].bytes = segBytes(0xed, r.bytes); changed = true; }
      if (r.read) ctx.handled.push([s.off, s.off + s.len]); // a non-Photoshop APP13 is not read, so the net looks into it
    }
  }
  // extended XMP: chunks of one packet across several APP1 segments, keyed by GUID; joined, edited, put back
  const groups = new Map();
  segs.forEach((s, k) => { if (s.data && isExtSeg(s)) { const g = str(s.data, 35, 32); if (!groups.has(g)) groups.set(g, []); groups.get(g).push({ k, off: u32(s.data, 71, false) }); ctx.handled.push([s.off, s.off + s.len]); } });
  for (const list of groups.values()) {
    list.sort((a, b) => a.off - b.off);
    const joined = cat(...list.map((x) => segs[x.k].data.subarray(75)));
    if (xmpProcess(joined, ctx, edit) && edit) {
      let p = 0;
      for (const x of list) { const d = segs[x.k].data.slice(), len = d.length - 75; d.set(joined.subarray(p, p + len), 75); p += len; out[x.k].bytes = segBytes(0xe1, d); }
      changed = true;
    }
  }
  if (!edit || !changed) return null;
  // assemble: SOI, the segments (changed ones rebuilt), then the rest of the file from the scan data on
  const parts = [ascii('\xff\xd8')];
  let pos = 2, newPos = 2; const moved = [];
  for (const x of out) {
    const b = x.bytes || (await rd(blob, x.s.off, x.s.len));
    moved.push([x.s.off, newPos, x.s, b]);
    parts.push(b); newPos += b.length; pos = x.s.off + x.s.len;
  }
  // MPF (CIPA DC-007): offsets count from the MP header inside APP2; the extra images sit after this image. If
  // segments after the MP header changed length (IPTC), non-zero offsets move by that much; the first entry's size
  // (this image) changes by the total.
  const shiftTail = newPos - pos;
  for (const [oldOff, nOff, s, b] of moved) {
    if (s.m !== 0xe2 || str(b, 4, 4) !== 'MPF\0' || !shiftTail) continue;
    const t = b.subarray(8), info = tiffInfo(t), d = info && readIfd(t, info.ifd0, info.le);
    const e = d && d.entries.find((x) => x.tag === 0xb002);
    if (!e || e.valueAt + e.count > t.length) continue;
    const delta = shiftTail - (nOff - oldOff);
    for (let k = 0; k < Math.floor(e.count / 16); k++) {
      const at = e.valueAt + k * 16;
      if (k === 0) w32(t, at + 4, u32(t, at + 4, info.le) + shiftTail, info.le);
      const v = u32(t, at + 8, info.le); if (v && delta) w32(t, at + 8, v + delta, info.le);
    }
  }
  parts.push(blob.slice(pos));
  return new Blob(parts, { type: 'image/jpeg' });
}

// ---------- PNG ----------
async function pngChunks(blob) {
  const sig = await rd(blob, 0, 8);
  if (str(sig, 1, 3) !== 'PNG') throw new LocError('unknown');
  const out = []; let i = 8;
  for (;;) {
    if (out.length >= MAX_CHUNKS) throw tooMany(`${MAX_CHUNKS.toLocaleString('en')} PNG chunks`);
    const h = await rd(blob, i, 8);
    if (h.length < 8) throw new LocError('cut');
    const len = u32(h, 0, false), type = str(h, 4, 4);
    if (i + 12 + len > blob.size) throw new LocError('cut');
    const meta = type === 'eXIf' || type === 'iTXt' || type === 'tEXt' || type === 'zTXt';
    out.push({ off: i, len, type, data: meta ? await rd(blob, i + 8, len) : null });
    i += 12 + len;
    if (type === 'IEND') return out;
  }
}
const pngChunk = (type, data) => { const t = ascii(type), c = new Uint8Array(12 + data.length); w32(c, 0, data.length, false); c.set(t, 4); c.set(data, 8); w32(c, 8 + data.length, crc32([t, data]), false); return c; };
// zlib streams are unpacked up to 8 MB per file in total (a 987 KB PNG of many packed chunks took 74 s and 1.4 GB)
async function inflate(b, ctx) {
  try {
    const r = new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate')).getReader(), parts = [];
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      ctx.unpacked += value.length;
      if (ctx.unpacked > MAX_UNPACKED) { r.cancel().catch(() => {}); throw tooMany(`${MB(MAX_UNPACKED)} of packed metadata in one file once unpacked`); }
      parts.push(value);
    }
    return cat(...parts);
  } catch (e) { if (e instanceof LocError) throw e; throw new LocError('unsupported', { why: 'a packed metadata block that could not be unpacked' }); }
}
async function deflate(b) { return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); }
async function pngText(c, ctx) { // { key, text, write(text) }
  const d = c.data, k = d.indexOf(0);
  if (k < 0) return null;
  const key = str(d, 0, k);
  if (c.type === 'tEXt') return { key, text: d.slice(k + 1), write: (t) => pngChunk('tEXt', cat(d.subarray(0, k + 1), t)) };
  if (c.type === 'zTXt') return { key, text: await inflate(d.subarray(k + 2), ctx), write: async (t) => pngChunk('zTXt', cat(d.subarray(0, k + 2), await deflate(t))) };
  const flag = d[k + 1]; let p = k + 3;
  p = d.indexOf(0, p) + 1; if (p <= 0) return null; p = d.indexOf(0, p) + 1; if (p <= 0) return null;
  const text = flag ? await inflate(d.subarray(p), ctx) : d.slice(p);
  const head = d.slice(0, p); head[k + 1] = 0; head[k + 2] = 0;
  return { key, text, write: (t) => pngChunk('iTXt', cat(head, t)) };
}
// ImageMagick raw profile: "\n<type>\n<length>\n<hex…>"
function rawDecode(text) {
  const s = LATIN1.decode(text), hex = s.split('\n').slice(3).join('').replace(/[^0-9a-f]/gi, '');
  const bytes = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(2 * i, 2), 16);
  return bytes;
}
function rawEncode(type, bytes) {
  let hex = ''; const H = '0123456789abcdef';
  for (let i = 0; i < bytes.length; i++) { hex += H[bytes[i] >> 4] + H[bytes[i] & 15]; if (i % 36 === 35) hex += '\n'; }
  return ascii(`\n${type}\n${String(bytes.length).padStart(8)}\n${hex}\n`);
}
async function png(blob, ctx, edit) {
  const chunks = await pngChunks(blob);
  const parts = [await rd(blob, 0, 8)];
  let changed = false;
  for (const c of chunks) {
    let repl = null;
    if (c.type === 'eXIf') {
      ctx.handled.push([c.off, c.off + 12 + c.len]);
      const d = c.data.slice(), t = str(d, 0, 6) === 'Exif\0\0' ? d.subarray(6) : d;
      if (tiffProcess(t, ctx, edit) && edit) repl = pngChunk('eXIf', d);
    } else if (c.data) {
      const x = await pngText(c, ctx);
      if (x) {
        const raw = /^raw profile type (\w+)$/i.exec(x.key);
        if (/^xml:com\.adobe\.xmp$/i.test(x.key) || looksLikeXmp(x.text)) {
          ctx.handled.push([c.off, c.off + 12 + c.len]);
          if (xmpProcess(x.text, ctx, edit) && edit) repl = await x.write(x.text);
        } else if (raw && /^(exif|app1|xmp|iptc|8bim)$/i.test(raw[1])) {
          ctx.handled.push([c.off, c.off + 12 + c.len]);
          const type = raw[1].toLowerCase(); let bytes = rawDecode(x.text), n = 0;
          if (type === 'xmp') n = xmpProcess(bytes, ctx, edit);
          else if (type === 'iptc' || type === '8bim') { const r = iptcProcess(bytes, ctx, edit); n = r.n; bytes = r.bytes; }
          else { const t = str(bytes, 0, 6) === 'Exif\0\0' ? bytes.subarray(6) : bytes; n = tiffProcess(t, ctx, edit); }
          if (n && edit) repl = await x.write(rawEncode(raw[1], bytes));
        } else if (isLocationName(x.key)) { // a text chunk named Location, City, GPS…: the whole chunk goes
          ctx.handled.push([c.off, c.off + 12 + c.len]);
          ctx.fields.push({ where: 'PNG text', field: x.key, ...valuesOf('Location', utf8OrLatin1(x.text)) });
          if (edit) repl = new Uint8Array(0);
        } else {
          if (/^(comment|description)$/i.test(x.key) && x.text.length) ctx.placeFields.add(`PNG ${x.key}`);
          if (c.type !== 'tEXt' && x.text.length && netHits(x.text)) ctx.warn.add('unread'); // packed text the net cannot see
        }
      }
    }
    if (repl) { parts.push(repl); changed = true; } else parts.push(blob.slice(c.off, c.off + 12 + c.len));
  }
  if (!edit || !changed) return null;
  const last = chunks[chunks.length - 1]; parts.push(blob.slice(last.off + 12 + last.len));
  return new Blob(parts, { type: 'image/png' });
}

// ---------- WebP ----------
async function webp(blob, ctx, edit) { // chunks keep their length (in-place edits), so the RIFF size and VP8X flags stay
  const h = await rd(blob, 0, 12);
  if (str(h, 0, 4) !== 'RIFF' || str(h, 8, 4) !== 'WEBP') throw new LocError('unknown');
  const end = 8 + u32(h, 4, true);
  if (end > blob.size) throw new LocError('cut');
  const patches = []; let n = 0;
  for (let i = 12; i + 8 <= end;) {
    if (++n > MAX_CHUNKS) throw tooMany(`${MAX_CHUNKS.toLocaleString('en')} WebP chunks`);
    const c = await rd(blob, i, 8), len = u32(c, 4, true), type = str(c, 0, 4);
    if (i + 8 + len > end) throw new LocError('cut');
    if (type === 'EXIF' || type === 'XMP ') {
      ctx.handled.push([i, i + 8 + len]);
      const d = await rd(blob, i + 8, len), t = type === 'EXIF' && str(d, 0, 6) === 'Exif\0\0' ? d.subarray(6) : d;
      const found = type === 'EXIF' ? tiffProcess(t, ctx, edit) : xmpProcess(d, ctx, edit);
      if (found && edit) patches.push([i + 8, d]);
    }
    i += 8 + len + (len & 1);
  }
  return edit && patches.length ? patchBlob(blob, patches, 'image/webp') : null;
}
function patchBlob(blob, patches, type) { // same-length replacements at absolute offsets
  patches.sort((a, b) => a[0] - b[0]);
  const parts = []; let pos = 0;
  for (const [o, b] of patches) { parts.push(blob.slice(pos, o), b); pos = o + b.length; }
  parts.push(blob.slice(pos));
  return new Blob(parts, { type });
}

// ---------- ISO base media boxes (HEIC/HEIF, MOV, MP4) ----------
async function boxAt(blob, off, end) {
  const h = await rd(blob, off, 16);
  if (h.length < 8) return null;
  let size = u32(h, 0, false), hl = 8;
  const type = str(h, 4, 4);
  if (size === 1) { if (h.length < 16) return null; size = u32(h, 8, false) * 0x100000000 + u32(h, 12, false); hl = 16; } else if (size === 0) size = end - off;
  return { off, size, hl, type, end: off + size };
}
async function topBoxes(blob) {
  const out = [];
  for (let o = 0; o < blob.size;) {
    if (out.length >= MAX_BOXES) throw tooMany(`${MAX_BOXES.toLocaleString('en')} boxes at the top of the file`);
    const b = await boxAt(blob, o, blob.size);
    if (!b || b.size < b.hl) throw new LocError(out.length ? 'cut' : 'unknown');
    if (b.end > blob.size) throw new LocError('cut');
    out.push(b); o = b.end;
  }
  return out;
}
function childBoxes(b, from, to) { // boxes inside an in-memory buffer; null if they do not fit exactly
  const out = [];
  for (let o = from; o < to;) {
    if (o + 8 > to) { if (b.subarray(o, to).every((x) => x === 0)) break; return null; } // QuickTime lists may end in a 32-bit zero
    if (out.length >= MAX_BOXES) throw tooMany(`${MAX_BOXES.toLocaleString('en')} boxes inside one box`); // (said, not read as a box that runs past its parent)
    let size = u32(b, o, false), hl = 8; const type = str(b, o + 4, 4);
    if (size === 1) { if (o + 16 > to) return null; size = u32(b, o + 8, false) * 0x100000000 + u32(b, o + 12, false); hl = 16; } else if (size === 0) size = to - o;
    if (size < hl || o + size > to) return null;
    out.push({ off: o, size, hl, type, end: o + size });
    o += size;
  }
  return out;
}
const kidsOrFail = (b, from, to, what) => { const k = childBoxes(b, from, to); if (!k) throw new LocError('unsupported', { why: `a box inside ${printable(what)} runs past its parent` }); return k; };
// meta is a full box in ISO files (4 bytes of version and flags first) and a plain one in QuickTime: whichever reading
// gives children that fit is used
function metaKids(b, m) {
  for (const skip of [0, 4]) { const k = childBoxes(b, m.off + m.hl + skip, m.end); if (k && k.every((x) => /^[\x20-\x7e\xa9]{4}$/.test(x.type))) return { start: m.off + m.hl + skip, kids: k }; }
  throw new LocError('unsupported', { why: 'a meta box whose contents could not be read' });
}
const freeBox = (n) => { const b = new Uint8Array(n); w32(b, 0, n, false); b.set(ascii('free'), 4); return b; };
const XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
const isXmpUuid = (b, x) => x.type === 'uuid' && sameBytes(b.subarray(x.off + x.hl, x.off + x.hl + 16), XMP_UUID);

// ---------- HEIC / HEIF ----------
function heifItems(meta, base, ctx) { // Exif and XMP items (any 'mime' item whose data looks like XMP is checked later)
  const { kids } = metaKids(meta, { off: 0, hl: 8, end: meta.length });
  const items = new Map();
  const iinf = kids.find((k) => k.type === 'iinf');
  if (iinf) {
    const v = meta[iinf.off + 8], first = iinf.off + 12 + (v === 0 ? 2 : 4);
    for (const e of kidsOrFail(meta, first, iinf.end, 'iinf')) {
      if (e.type !== 'infe') continue;
      const ev = meta[e.off + 8]; if (ev < 2) continue;
      let p = e.off + 12; const id = ev === 2 ? u16(meta, p, false) : u32(meta, p, false); p += ev === 2 ? 2 : 4; p += 2;
      const itype = str(meta, p, 4);
      if (itype === 'Exif' || itype === 'mime') items.set(id, { id, kind: itype === 'Exif' ? 'exif' : 'mime', extents: [] });
    }
  }
  const iloc = kids.find((k) => k.type === 'iloc'), idat = kids.find((k) => k.type === 'idat');
  if (iloc) {
    let p = iloc.off + 8; const v = meta[p]; p += 4;
    const os = meta[p] >> 4, ls = meta[p] & 15, bs = meta[p + 1] >> 4, is = v ? meta[p + 1] & 15 : 0; p += 2;
    const rdN = (n) => { if (p + n > iloc.end) throw new LocError('unsupported', { why: 'an item list longer than its box' }); let x = 0; for (let i = 0; i < n; i++) x = x * 256 + meta[p + i]; p += n; return x; };
    const count = v < 2 ? rdN(2) : rdN(4);
    let total = 0;
    for (let i = 0; i < count; i++) { // the count comes from the file: the box length is what limits it
      const id = v < 2 ? rdN(2) : rdN(4);
      const method = v ? rdN(2) & 15 : 0; rdN(2);
      const bo = rdN(bs), n = rdN(2);
      const it = items.get(id);
      if (it && n > MAX_EXTENTS) throw tooMany(`${MAX_EXTENTS} pieces in one metadata item`);
      const ex = [];
      for (let k = 0; k < n; k++) { rdN(is); const o = rdN(os), l = rdN(ls); if (it) { ex.push([bo + o, l]); total += l; } }
      if (total > MAX_ITEM_BYTES) throw tooMany(`${MB(MAX_ITEM_BYTES)} of Exif and XMP items`);
      if (!it) continue;
      if (method === 1) { if (!idat) throw new LocError('unsupported', { why: 'an item in idat without idat' }); it.extents = ex.map(([o, l]) => [base + idat.off + idat.hl + o, l]); }
      else if (method === 0) it.extents = ex;
      else throw new LocError('unsupported', { why: 'an item stored by reference to another item' });
    }
  }
  return { items: [...items.values()], kids };
}
async function heic(blob, ctx, edit) {
  const top = await topBoxes(blob);
  const meta = top.find((b) => b.type === 'meta');
  if (!meta) throw new LocError('unsupported', { why: 'no meta box' });
  if (meta.size > LIMITS.box) throw new LocError('unsupported', { why: `a meta box over ${MB(LIMITS.box)}` });
  const mb = await rd(blob, meta.off, meta.size);
  ctx.handled.push([meta.off, meta.end]);
  const { items, kids } = heifItems(mb, meta.off, ctx);
  const patches = [];
  for (const it of items) {
    for (const [o, l] of it.extents) { if (!l) throw new LocError('unsupported', { why: 'an item extent of length 0' }); if (o + l > blob.size) throw new LocError('cut'); }
    const data = cat(...(await Promise.all(it.extents.map(([o, l]) => rd(blob, o, l))))), d = data.slice();
    let found = 0;
    if (it.kind === 'exif') { const off = u32(d, 0, false); if (4 + off > d.length) throw new LocError('unsupported', { why: 'an Exif item with a damaged header' }); found = tiffProcess(d.subarray(4 + off), ctx, edit); }
    else if (looksLikeXmp(d)) found = xmpProcess(d, ctx, edit);
    else continue;
    for (const [o, l] of it.extents) ctx.handled.push([o, o + l]);
    if (found && edit && !sameBytes(d, data)) { let p = 0; for (const [o, l] of it.extents) { patches.push([o, d.subarray(p, p + l)]); p += l; } }
  }
  // XMP in uuid boxes: at the top of the file and inside meta
  for (const x of kids) if (isXmpUuid(mb, x)) { const c = mb.slice(x.off, x.end); if (xmpProcess(c.subarray(x.hl + 16), ctx, edit) && edit) patches.push([meta.off + x.off, c]); }
  for (const b of top) if (b.type === 'uuid' && b.size < LIMITS.box) {
    const c = await rd(blob, b.off, b.size);
    if (!isXmpUuid(c, { ...b, off: 0 })) continue;
    ctx.handled.push([b.off, b.end]);
    if (xmpProcess(c.subarray(b.hl + 16), ctx, edit) && edit) patches.push([b.off, c]);
  }
  return edit && patches.length ? patchBlob(blob, patches, blob.type || 'image/heic') : null;
}

// ---------- MOV / MP4 ----------
// Every udta and meta box is read, at the top of the file and at any depth of the containers that can hold them;
// so are XMP boxes (uuid, XMP_) anywhere. Each rewritten box keeps its size: a location atom becomes a free box of
// the same size, and a meta box that lost keys and items is followed by a free box that takes up the bytes it gave
// back. So nothing after it moves and the sample offsets (stco/co64) still point at the same media data.
const ATOM_LOC = new Set(['\xa9xyz', '@xyz', 'loci']);
const ATOM_PLACEISH = new Set(['\xa9plc', '\xa9adr', '\xa9loc']); // free-text place or address atoms: reported, not removed
const VIDEO_CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'edts', 'mvex', 'moof', 'traf']);
const DATA_HANDLERS = new Set(['meta', 'text', 'sbtl', 'subt', 'clcp', 'data', 'camm', 'gpmd']);
function atomText(p) { // the readable text of a value atom (UTF-8; runs without control characters, one per line)
  return UTF8.decode(p).replace(/[\u0000-\u001f\u007f\ufffd]+/g, '\n');
}
function metaBox(b, m, ctx, edit, base = 0) { // new bytes for the meta box m inside b (shorter or same length)
  const { start, kids } = metaKids(b, m);
  ctx.handled.push([base + m.off, base + start]);
  for (const k of kids) if (/^(hdlr|keys|ilst|XMP_)$/.test(k.type) || isXmpUuid(b, k)) ctx.handled.push([base + k.off, base + k.end]); // only what is parsed
  const keys = kids.find((k) => k.type === 'keys');
  let keep = null, remap = null; const removedKeys = new Map();
  if (keys) {
    const n = u32(b, keys.off + 12, false); keep = []; remap = new Map();
    let p = keys.off + 16;
    for (let i = 1; i <= n && p + 8 <= keys.end; i++) {
      const sz = u32(b, p, false);
      if (sz < 8 || p + sz > keys.end) break;
      const name = new TextDecoder().decode(b.subarray(p + 8, p + sz));
      if (isLocationName(name)) removedKeys.set(i, name); else { keep.push(b.subarray(p, p + sz)); remap.set(i, keep.length); }
      p += sz;
    }
    if (!removedKeys.size) { keep = null; remap = null; }
  }
  let changed = !!keep;
  const out = [b.subarray(m.off, start)];
  for (const k of kids) {
    if (k.type === 'keys' && keep) { const body = cat(b.subarray(k.off + 8, k.off + 12), be32(keep.length), ...keep); out.push(cat(be32(body.length + 8), ascii('keys'), body)); continue; }
    if (k.type === 'ilst') {
      const items = []; let drop = false;
      for (const it of kidsOrFail(b, k.off + k.hl, k.end, 'ilst')) {
        const idx = u32(b, it.off + 4, false);
        if (remap && it.type.charCodeAt(0) === 0 && idx > 0) { // keyed item: its type is the 1-based key index
          if (removedKeys.has(idx)) { const name = removedKeys.get(idx); ctx.fields.push({ where: 'QuickTime keys', field: name, ...valuesOf(name, atomText(b.subarray(it.off + it.hl, it.end))) }); removedKeys.delete(idx); drop = true; continue; }
          if (remap.has(idx)) { const c = b.slice(it.off, it.end); w32(c, 4, remap.get(idx), false); items.push(c); continue; }
        }
        if (ATOM_LOC.has(it.type) || (it.type === '----' && isLocationName(atomText(b.subarray(it.off, it.end))))) { ctx.fields.push({ where: 'MP4 metadata', field: printable(it.type.replace('\xa9', '©')), ...valuesOf('Location', atomText(b.subarray(it.off + it.hl, it.end))) }); drop = true; continue; }
        if (ATOM_PLACEISH.has(it.type)) ctx.placeFields.add(it.type.replace('\xa9', '©'));
        items.push(b.subarray(it.off, it.end));
      }
      if (drop || remap) { changed = true; const body = cat(...items); out.push(cat(be32(body.length + 8), ascii('ilst'), body)); continue; }
    }
    if (k.type === 'XMP_' || isXmpUuid(b, k)) { const c = b.slice(k.off, k.end); if (xmpProcess(c.subarray(k.hl + (k.type === 'uuid' ? 16 : 0)), ctx, edit)) { changed = true; out.push(c); continue; } }
    out.push(b.subarray(k.off, k.end));
  }
  for (const name of removedKeys.values()) ctx.fields.push({ where: 'QuickTime keys', field: name, coords: [], places: [] }); // a key with no value
  if (!changed || !edit) return b.subarray(m.off, m.end);
  const nb = cat(...out); w32(nb, 0, nb.length, false);
  return nb;
}
function fitBox(nb, size) { // a box rewritten to nb, padded with a free box back to size
  if (nb.length === size) return nb;
  const gap = size - nb.length;
  if (gap < 8) throw new LocError('unsupported', { why: 'no room for padding' });
  return cat(nb, freeBox(gap));
}
function udtaBox(b, ctx, edit, base = 0) { // b: the whole udta box; returns new bytes of the same length
  const c = b.slice();
  for (const k of kidsOrFail(c, 8, c.length, 'udta')) {
    if (ATOM_PLACEISH.has(k.type)) ctx.placeFields.add(k.type.replace('\xa9', '©'));
    if (ATOM_LOC.has(k.type) || k.type === 'XMP_' || isXmpUuid(c, k)) ctx.handled.push([base + k.off, base + k.end]); // only what is parsed: the net still looks into other children
    if (ATOM_LOC.has(k.type)) {
      ctx.fields.push({ where: 'QuickTime user data', field: printable(k.type.replace('\xa9', '©')), ...(k.type === 'loci' ? lociValues(c.subarray(k.off + k.hl, k.end)) : valuesOf('Location', atomText(c.subarray(k.off + k.hl, k.end)))) });
      if (edit) { c.fill(0, k.off, k.end); w32(c, k.off, k.size, false); c.set(ascii('free'), k.off + 4); }
    } else if (k.type === 'meta') { const nb = fitBox(metaBox(c, k, ctx, edit, base), k.size); if (edit) c.set(nb, k.off); }
    else if (k.type === 'gps ') ctx.warn.add('gpsbox');
    else if (k.type === 'XMP_' || isXmpUuid(c, k)) xmpProcess(c.subarray(k.off + k.hl + (k.type === 'uuid' ? 16 : 0), k.end), ctx, edit);
  }
  return c;
}
function lociValues(p) { // 3GPP loci: name, then longitude, latitude and altitude as 16.16 fixed point
  const out = { coords: [], places: [] };
  if (p.length < 7) return out;
  let z = p.indexOf(0, 6); if (z < 0) z = p.length;
  if (z - 6 >= 4) out.places.push(needleOf(utf8OrLatin1(p.subarray(6, z)), p.slice(6, z)));
  if (z + 14 <= p.length) out.coords.push({ name: '', needles: [p.slice(z + 2, z + 14)] });
  return out;
}
async function video(blob, ctx, edit) {
  const top = await topBoxes(blob);
  if (!top.some((b) => b.type === 'moov')) throw new LocError('unsupported', { why: 'no moov box' });
  const found = [];
  let walked = 0;
  const walk = async (from, to, parent, depth) => {
    if (depth > MAX_DEPTH) throw new LocError('unsupported', { why: `boxes nested more than ${MAX_DEPTH} deep` });
    for (let o = from; o + 8 <= to;) {
      if (++walked > MAX_WALK) throw tooMany(`${MAX_WALK.toLocaleString('en')} boxes`);
      const b = await boxAt(blob, o, to);
      if (!b || b.size < b.hl || b.end > to) throw new LocError('unsupported', { why: `a box inside ${printable(parent)} runs past its parent` });
      if (b.type === 'udta' || b.type === 'meta' || b.type === 'uuid' || b.type === 'XMP_') found.push(b);
      else if (VIDEO_CONTAINERS.has(b.type)) await walk(b.off + b.hl, b.end, b.type, depth + 1);
      else if (b.type === 'hdlr' && parent === 'mdia') { const h = await rd(blob, b.off + b.hl + 8, 4); if (DATA_HANDLERS.has(str(h, 0, 4))) ctx.warn.add('track'); }
      o = b.end;
    }
  };
  for (const b of top) {
    if (b.type === 'udta' || b.type === 'meta' || b.type === 'uuid' || b.type === 'XMP_') found.push(b);
    else if (VIDEO_CONTAINERS.has(b.type)) await walk(b.off + b.hl, b.end, b.type, 1);
    else if (b.type === 'mdat') ctx.media.push([b.off + b.hl, b.end]);
    else if (b.type === 'gps ') ctx.warn.add('gpsbox'); // a dashboard-camera index of GPS data in the media data
  }
  const patches = [];
  for (const bx of found) {
    if (bx.size > LIMITS.box) { if (bx.type === 'uuid') continue; throw new LocError('unsupported', { why: `a ${printable(bx.type)} box over ${MB(LIMITS.box)}` }); }
    const b = await rd(blob, bx.off, bx.size);
    let nb;
    if (bx.type === 'uuid') { if (!isXmpUuid(b, { ...bx, off: 0 })) continue; nb = b.slice(); xmpProcess(nb.subarray(bx.hl + 16), ctx, edit); }
    else if (bx.type === 'XMP_') { nb = b.slice(); xmpProcess(nb.subarray(bx.hl), ctx, edit); }
    else if (bx.type === 'udta') nb = udtaBox(b, ctx, edit, bx.off);
    else nb = fitBox(metaBox(b, { off: 0, size: bx.size, hl: bx.hl, type: 'meta', end: bx.size }, ctx, edit, bx.off), bx.size);
    if (bx.type === 'uuid' || bx.type === 'XMP_') ctx.handled.push([bx.off, bx.end]); // udta and meta: only their parsed children
    if (edit && !sameBytes(nb, b)) patches.push([bx.off, nb]);
  }
  return edit && patches.length ? patchBlob(blob, patches, blob.type) : null;
}

// ---------- detection ----------
const EXT_KIND = { jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', heif: 'heic', hif: 'heic', mov: 'video', mp4: 'video', m4v: 'video', qt: 'video' };
export const KIND_LABEL = { jpeg: 'JPG', png: 'PNG', webp: 'WebP', heic: 'HEIC', video: 'MOV/MP4' };
const KIND_EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', heic: 'heic', video: 'mov or .mp4' };
async function sniffKind(blob) {
  const b = await rd(blob, 0, 16), s = str(b, 0, 16);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && str(b, 1, 7) === 'PNG\r\n\x1a\n') return 'png';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'webp';
  if (s.slice(4, 8) === 'ftyp') {
    const brand = s.slice(8, 12);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif)$/.test(brand)) return 'heic';
    if (/^(avif|avis)$/.test(brand)) return 'avif';
    return 'video';
  }
  if (/^(moov|mdat|wide|free|skip|pnot)$/.test(s.slice(4, 8))) return 'video';
  return '';
}
export const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1]?.toLowerCase() || '';
export async function kindOf(blob, name) {
  if (!blob.size) throw new LocError('empty');
  const real = await sniffKind(blob), byName = EXT_KIND[extOf(name)];
  if (!real) throw new LocError('unknown', { expected: byName });
  if (real === 'avif') throw new LocError('unsupported', { why: 'AVIF' });
  if (byName && byName !== real) throw new LocError('mismatch', { real, ext: extOf(name), realExt: KIND_EXT[real] });
  return real;
}
const READERS = { jpeg, png, webp, heic, video };

// ---------- (C) the net ----------
// Things that look like metadata: an XMP packet (UTF-8 or UTF-16), an Exif header, a TIFF header with its first
// directory at offset 8, a Photoshop IPTC resource. Found outside the parts the readers above read -> 'unread'.
// ISO 6709 position text found anywhere outside media data in the copy -> 'unread' as well.
const u16s = (s, le) => [...s].map((c) => (le ? c + '\0' : '\0' + c)).join('');
const SIGS = ['<x:xmpmeta', '<rdf:RDF', u16s('<x:xmpmeta', true), u16s('<x:xmpmeta', false), u16s('<rdf:RDF', true), u16s('<rdf:RDF', false), 'Exif\0\0', 'II*\0\x08\0\0\0', 'MM\0*\0\0\0\x08', '8BIM\x04\x04'];
// ISO 6709 positions: degrees, degrees and minutes, or degrees, minutes and seconds, with decimals, or whole numbers
// ending in the standard's '/' (+37.57+126.98/, +3733.99+12658.68/, +373359.4+1265841.2/, +37+127/)
const ISO_SRC = '[+-]\\d{2}(?:\\d{2}){0,2}\\.\\d+[+-]\\d{3}(?:\\d{2}){0,2}\\.\\d+|[+-]\\d{2}(?:\\d{2}){0,2}(?:\\.\\d+)?[+-]\\d{3}(?:\\d{2}){0,2}(?:\\.\\d+)?(?:[+-]\\d+(?:\\.\\d+)?)?(?:CRS[\\w:]+)?\\/';
const ISO_RE = new RegExp(ISO_SRC + '|lat(?:itude)?\\s*[=:]\\s*[+-]?\\d{1,2}\\.\\d{3,}', 'gi');
function netHits(bytes) { const s = LATIN1.decode(bytes); return SIGS.some((x) => s.includes(x)) || new RegExp(ISO_SRC).test(s); }
const inside = (ranges, p) => ranges.some(([a, b]) => p >= a && p < b);
// one pass over a blob: needles (values to look for), signatures outside `handled`, ISO 6709 text; media ranges skipped
async function sweep(blob, { needles = [], handled = null, media = [] }) {
  const ns = [...new Set(needles.filter((n) => n && n.length >= 4 && new Set(n).size >= 3).map((n) => LATIN1.decode(n)))];
  const keep = Math.max(16, ...ns.map((n) => n.length)) - 1, STEP = 8 << 20, found = new Set(), net = new Set();
  let prev = '', base = 0;
  for (let o = 0; o < blob.size; o += STEP) {
    const t = prev + LATIN1.decode(new Uint8Array(await blob.slice(o, o + STEP).arrayBuffer()));
    base = o - prev.length;
    for (const n of ns) if (t.includes(n)) found.add(n);
    if (handled) for (const sg of SIGS) for (let i = t.indexOf(sg); i >= 0; i = t.indexOf(sg, i + 1)) { const p = base + i; if (!inside(handled, p) && !inside(media, p)) { net.add('sig'); break; } }
    ISO_RE.lastIndex = 0;
    for (let m; (m = ISO_RE.exec(t));) if (!inside(media, base + m.index)) { net.add('iso'); break; }
    prev = t.slice(-keep);
  }
  return { found: [...found], net };
}

// ---------- scan and strip ----------
async function read(blob, name, edit) {
  const kind = await kindOf(blob, name), ctx = newCtx();
  const out = await READERS[kind](blob, ctx, edit);
  return { kind, ctx, out };
}
export async function scanLocation(blob, name) {
  const { ctx } = await read(blob, name, false);
  return { fields: ctx.fields, warnings: [...ctx.warn], ctx };
}

export async function stripLocation(blob, name) {
  const { kind, ctx, out } = await read(blob, name, true);
  const removed = ctx.fields.map((f) => ({ where: f.where, field: f.field }));
  const warnings = new Set(ctx.warn);
  if (!out) { // nothing removed: the net decides whether "none was found" can be said without a warning
    const s = await sweep(blob, { handled: ctx.handled, media: ctx.media });
    if (s.net.size) warnings.add('unread');
    if (removed.length) throw new LocError('unsupported', { why: 'location fields that could not be removed' });
    if (ctx.placeFields.size) warnings.add('placefield');
    return { blob, kind, removed, unchanged: true, warnings: [...warnings], places: [], placeFields: [...ctx.placeFields] };
  }
  const copy = new Blob([out], { type: out.type });
  // 1. read the copy again with the same readers: any location field still there means no copy
  const again = await read(copy, name, false);
  if (again.ctx.fields.length) throw new LocError('left', { left: again.ctx.fields.map((f) => f.field) });
  // 2. the net and the values taken out, in one pass over the copy (in-place formats) or two (JPG, PNG: sizes change)
  const coords = ctx.fields.flatMap((f) => f.coords || []), places = ctx.fields.flatMap((f) => f.places || []);
  const left = (v) => v.needles.some((n) => s.found.includes(LATIN1.decode(n)));
  const inPlace = kind !== 'jpeg' && kind !== 'png';
  const s = await sweep(copy, { needles: [...coords, ...places].flatMap((v) => v.needles), handled: inPlace ? ctx.handled : again.ctx.handled, media: ctx.media });
  const coordLeft = coords.filter(left);
  if (coordLeft.length) throw new LocError('left2', { value: (coordLeft.find((c) => c.name) || { name: '' }).name });
  const placeLeft = [...new Set(places.filter(left).map((p) => p.name))];
  if (placeLeft.length) warnings.add('place');
  if (s.net.size) warnings.add('unread');
  if (ctx.placeFields.size) warnings.add('placefield');
  return { blob: out, kind, removed, unchanged: false, warnings: [...warnings], places: placeLeft, placeFields: [...ctx.placeFields] };
}
export const LOCATION_RULES = { words: [...LOC_WORDS], gps: GPS_NAMES, iptc: Object.values(IPTC_LOC), atoms: [...ATOM_LOC] };
// for tests: one XMP packet on its own (in place)
export function xmpStrip(b) { const ctx = newCtx(); xmpProcess(b, ctx, true); return ctx.fields.map((f) => ({ where: f.where, field: f.field })); }
export function xmpScan(b) { const ctx = newCtx(); xmpProcess(b, ctx, false); return ctx.fields.map((f) => ({ where: f.where, field: f.field })); }
