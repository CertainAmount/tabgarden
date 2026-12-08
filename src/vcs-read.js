// VCS to ICS: reads calendar files in the vCalendar 1.0 format (.vcs) and writes their events and to-dos as iCalendar
// (.ics, RFC 5545), one new file per file chosen or one for all. Each field is carried over only in a form RFC 5545
// has for it; what has none is left out and listed with its original value, so nothing is changed without a word.
// Written from the vCalendar 1.0 text (versit Consortium, September 18, 1996: 2.1.3 delimiters and folding, 2.1.4
// encodings, 2.1.5 character set, 2.1.7 date and time, 2.1.11 the basic recurrence rule grammar and its policies,
// 2.2 calendar properties, 2.3 event and to-do properties, 2.5 the formal definition) and RFC 5545 (3.1 content lines,
// 3.3.10 recurrence rules, 3.3.11 text, 3.6.1 and 3.6.2 events and to-dos, 3.6.6 alarms, 3.8 properties, appendix A).
// No DOM here: the worker (src/vcs-worker.js) and the Node tests (tests/vcs-to-ics.mjs) both use it.
//
// In three steps:
// 1. readVcs(): bytes -> physical lines (CR LF, LF or CR) -> content lines: a line that starts with a space or tab
//    goes on with the one before, the space kept (vCalendar 1.0 2.1.3: CRLF and the space count as the space); a
//    quoted-printable value that ends in = goes on with the next line (RFC 1521 soft line break); a base64 value goes
//    on until an empty line -> name, parameters and the value as bytes -> calendars with their events and to-dos.
// 2. convert(): each value decoded (QUOTED-PRINTABLE, BASE64, CHARSET, or the character set the person chose for
//    8-bit text with no CHARSET), each field turned into its RFC 5545 form, the repeat rules into RRULE, the four
//    kinds of alarm into VALARM, and every field that could not be carried listed with why.
// 3. write(): the lines of the new file, each folded at 75 bytes without cutting a UTF-8 letter (src/ics-merge.js
//    refold), then read back with ICS to CSV & Excel's reader (src/icalendar-read.js scan, parseRule) and counted.

import { scan, parseRule } from './icalendar-read.js';
import { refold } from './ics-merge.js';
import { oneLine, icsText } from './safe-out.js';

// (2026-12-09) by index, the same as two patterns that looked from each place of a long run of white space to its end
// (time in the square of the run):
// v.split(/\s*;\s*/): the parts between the ; with the white space next to each ; taken off (trim: the characters of \s)
export function splitSemi(v) {
  const a = v.split(';'), last = a.length - 1;
  return last ? a.map((x, k) => (k === 0 ? x.trimEnd() : k === last ? x.trimStart() : x.trim())) : a;
}
// /^(.*?)\s*<([^<>]+)>\s*$/.exec(v) as [whole, name, address] or null: the text ends (white space aside) with > and the
// last < before it, something other than < > between; before the <, the name with the white space after it left out,
// on one line (the . of the pattern does not take a line end)
export function nameAndAddress(v) {
  const t = v.trimEnd(), e = t.length - 1;
  if (e < 0 || t[e] !== '>') return null;
  const p = t.lastIndexOf('<', e - 1);
  if (p < 0 || p === e - 1 || t.indexOf('>', p + 1) !== e) return null;
  const name = t.slice(0, p).trimEnd();
  if (/[\n\r\u2028\u2029]/.test(name)) return null;
  return [v, name, t.slice(p + 1, e)];
}
export class VcsError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const MAX_BYTES = 64 << 20; // one file: a larger one is refused before it is read
export const MAX_TOTAL = 128 << 20; // all files chosen together
export const MAX_ITEMS = 100000; // events and to-dos in all files together (100,000 measured: research/vcs-to-ics/measure.csv)
export const MAX_LINE = 16 << 20; // one field with its folded lines (bytes); a longer one is left out
export const MAX_ATTACH = 4 << 20; // one attachment or alarm sound, as written in the file (bytes); a larger one is left out
export const MAX_OUT = 256 << 20; // the new files together (bytes)
export const MAX_LINES = 1000000; // lines of the new files, all files chosen together (alarms make several each)
export const NOTE_KEEP = 1000; // notes kept of each kind about places; the others are counted
export const PRODID = '-//TabGarden//VCS to ICS//EN';
export const ROWS = 200; // items listed on the page for each file
export const NOTE_ROWS = 20; // places listed for each kind of note

const DAY = 86400000;
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const pad = (n, w = 2) => String(n).padStart(w, '0');

// ---------- step 1: lines and fields ----------
const isSp = (c) => c === 0x20 || c === 0x09;
const concat = (parts) => { if (parts.length === 1) return parts[0]; let n = 0; for (const p of parts) n += p.length; const u = new Uint8Array(n); let o = 0; for (const p of parts) { u.set(p, o); o += p.length; } return u; };
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
const ENCODINGS = new Set(['QUOTED-PRINTABLE', 'BASE64', '8BIT', '7BIT', 'B', 'Q']);
const LOCATIONS = new Set(['INLINE', 'URL', 'CONTENT-ID', 'CID']);

// The head of a field (its name and parameters, before the first colon) -> { name, params }; null when the name is not
// one of letters, digits and dashes. vCalendar 1.0 2.1.2: a parameter is name=value or a value alone ("QUOTED-PRINTABLE",
// "WAVE"); a semicolon in a value is written \;. A name may have a group before a dot (2.5 groups): the group is dropped.
export function parseHead(head) {
  const parts = []; let cur = '';
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c === '\\' && head[i + 1] === ';') { cur += ';'; i++; continue; }
    if (c === ';') { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  let name = parts.shift().trim().toUpperCase();
  const dot = name.lastIndexOf('.');
  if (dot >= 0) name = name.slice(dot + 1);
  if (!/^[A-Z0-9-]+$/.test(name)) return null;
  const params = {};
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    let k, v;
    if (eq < 0) { v = p; const u = p.toUpperCase(); k = ENCODINGS.has(u) ? 'ENCODING' : LOCATIONS.has(u) ? 'VALUE' : 'TYPE'; }
    else { k = p.slice(0, eq).trim().toUpperCase(); v = p.slice(eq + 1).trim(); }
    (params[k] ||= []).push(v);
  }
  return { name, params };
}
const param = (p, k) => (p.params[k] && p.params[k][0] !== undefined ? String(p.params[k][0]) : '');
const encodingOf = (p) => { const e = param(p, 'ENCODING').toUpperCase(); return e === 'Q' ? 'QUOTED-PRINTABLE' : e === 'B' ? 'BASE64' : e; };

// the byte offset of the first colon (the end of a field's head), -1 when there is none
function colonAt(b) { for (let i = 0; i < b.length; i++) if (b[i] === 0x3a) return i; return -1; }
// whether the head of a line (the bytes before the first colon, as ASCII) names QUOTED-PRINTABLE or BASE64
function modeOf(bytes, s, e) {
  let k = s; while (k < e && bytes[k] !== 0x3a) k++;
  if (k >= e || k - s > 4096) return 'plain';
  const h = latin1(bytes.subarray(s, k)).toUpperCase();
  if (/(^|;)\s*(ENCODING\s*=\s*)?(QUOTED-PRINTABLE|Q)\s*(;|$)/.test(h)) return 'qp';
  if (/(^|;)\s*(ENCODING\s*=\s*)?(BASE64|B)\s*(;|$)/.test(h)) return 'b64';
  return 'plain';
}
// a line of base64 alone (letters, digits, + / =)
function b64Line(bytes, s, e) {
  for (let i = s; i < e; i++) { const c = bytes[i]; if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47 || c === 61)) return false; }
  return e > s;
}
// where a quoted-printable soft line break starts (the = at the end, spaces after it allowed), -1 when there is none
function softAt(bytes, s, e) { let k = e; while (k > s && isSp(bytes[k - 1])) k--; return k > s && bytes[k - 1] === 0x3d ? k - 1 : -1; }
// a line that starts BEGIN:V or END:V (a calendar's own line): never part of a quoted-printable value
function marksPart(bytes, s, e) {
  const t = latin1(bytes.subarray(s, Math.min(e, s + 6))).toUpperCase();
  return t.startsWith('BEGIN:') || t.startsWith('END:');
}

// What one file holds: { name, size, calendars: [{ line, version, props, items, closed }], notes, other }
// A calendar's props are its own fields (VERSION, PRODID, TZ, DAYLIGHT, GEO, X-…); an item is { kind: 'VEVENT' |
// 'VTODO', line, s, e (its bytes in the file, for a UID made from them), props, parts (names of parts inside it) }.
// A field: { name, params, value (bytes), line }. Refuses (VcsError) an empty file, a file with no calendar, and one
// whose calendars are all of another version. onProgress(done, total): bytes read, about every MiB.
export function readVcs(input, name = '', { onProgress } = {}) {
  let bytes = input;
  if (!bytes.length) throw new VcsError('empty', { file: name });
  if (bytes.length > MAX_BYTES) throw new VcsError('big', { file: name, limit: MAX_BYTES });
  const notes = [];
  const note = (n) => notes.push(n);
  let start = 0;
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    bytes = new TextEncoder().encode(new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes));
    note({ code: 'utf16' });
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const calendars = [], other = new Map(); // other: names of parts outside any calendar (a vCard among them)
  let cal = null, item = null, skip = [], itemCount = 0;
  const counts = { outside: 0, outsideAt: [], noColon: 0, noColonAt: [], strayEnd: 0, strayEndAt: [], unclosed: [], long: 0, longAt: [], blank: 0, calParts: new Map() };
  const at = (k, line) => { counts[k]++; if (counts[k + 'At'].length < 5) counts[k + 'At'].push(line); };
  const endItem = (closed, line) => {
    if (!item) return;
    if (closed) { item.e = line.e; cal.items.push(item); }
    else counts.unclosed.push({ kind: item.kind, line: item.line });
    item = null;
  };
  const endCal = (closed) => { if (!cal) return; endItem(false); cal.closed = closed; calendars.push(cal); cal = null; };
  // one content line: its pieces of bytes joined once
  const field = (pieces, line, s, e) => {
    let n = 0; for (const p of pieces) n += p.length;
    if (n > MAX_LINE) { at('long', line); return; }
    const b = concat(pieces);
    const ci = colonAt(b);
    if (ci < 0) { at('noColon', line); return; }
    const head = parseHead(latin1(b.subarray(0, ci)));
    if (!head) { at('noColon', line); return; }
    const value = b.subarray(ci + 1);
    if (head.name === 'BEGIN' || head.name === 'END') {
      const what = latin1(value).trim().toUpperCase();
      if (skip.length) { // inside a part that is left out: only its own BEGIN and END count
        if (head.name === 'BEGIN') skip.push(what);
        else if (skip[skip.length - 1] === what) skip.pop();
        return;
      }
      if (head.name === 'BEGIN') {
        if (what === 'VCALENDAR') { endCal(false); cal = { line, version: '', props: [], items: [], closed: false }; return; }
        if (!cal) { other.set(what, (other.get(what) || 0) + 1); skip.push(what); return; }
        if (what === 'VEVENT' || what === 'VTODO') {
          endItem(false); // an item that had no END: left out (vCalendar 1.0 2.1.1.1: items are not nested)
          if (++itemCount > MAX_ITEMS) throw new VcsError('items', { file: name, limit: MAX_ITEMS });
          item = { kind: what, line, s, e, props: [], parts: [] };
          return;
        }
        if (item) item.parts.push(what); else counts.calParts.set(what, (counts.calParts.get(what) || 0) + 1);
        skip.push(what);
        return;
      }
      // END
      if (item && what === item.kind) { endItem(true, { e }); return; }
      if (cal && what === 'VCALENDAR') { endCal(true); return; }
      at('strayEnd', line);
      return;
    }
    if (skip.length) return;
    const p = { name: head.name, params: head.params, value, line };
    if (item) item.props.push(p);
    else if (cal) { if (p.name === 'VERSION') { if (!cal.version) cal.version = latin1(value).trim(); } else if (p.name !== 'PRODID') cal.props.push(p); } // (VERSION and PRODID are written new)
    else at('outside', line);
  };
  // physical lines -> content lines
  let cur = null; // { pieces, line, s, mode, soft }
  const flush = (e) => { if (!cur) return; const c = cur; cur = null; field(c.pieces, c.line, c.s, e); };
  const n = bytes.length;
  let lineNo = 0, i = start, ls = start, nextTell = 1 << 20, lastEnd = start;
  while (i <= n) {
    const c = i < n ? bytes[i] : -1;
    if (c !== 0x0a && c !== 0x0d && c !== -1) { i++; continue; }
    if (c === -1 && ls === n) break;
    const s = ls, e = i;
    lineNo++;
    if (c === 0x0d && i + 1 < n && bytes[i + 1] === 0x0a) i++;
    i++; ls = i;
    if (e === s) { // an empty line ends a field (the end of a base64 value: 2.5)
      if (!cur || cur.mode !== 'b64') counts.blank++;
      flush(lastEnd); continue;
    }
    if (cur && cur.mode === 'qp' && cur.soft >= 0 && !marksPart(bytes, s, e)) {
      // a soft line break: the = goes, the next line follows directly (RFC 1521 5.1 rule 5)
      const last = cur.pieces.length - 1; cur.pieces[last] = cur.pieces[last].subarray(0, cur.soft - cur.from);
      cur.pieces.push(bytes.subarray(s, e)); cur.from = s; cur.soft = softAt(bytes, s, e); lastEnd = e; continue;
    }
    if (cur && isSp(bytes[s])) { // folding: the space stays (vCalendar 1.0 2.1.3)
      cur.pieces.push(bytes.subarray(s, e)); cur.from = s; if (cur.mode === 'qp') cur.soft = softAt(bytes, s, e); lastEnd = e; continue;
    }
    if (cur && cur.mode === 'b64' && b64Line(bytes, s, e)) { cur.pieces.push(bytes.subarray(s, e)); cur.from = s; lastEnd = e; continue; }
    flush(lastEnd);
    const mode = modeOf(bytes, s, e);
    cur = { pieces: [bytes.subarray(s, e)], line: lineNo, s, from: s, mode, soft: mode === 'qp' ? softAt(bytes, s, e) : -1 };
    lastEnd = e;
    if (onProgress && i >= nextTell) { nextTell = i + (1 << 20); onProgress(i, n); }
  }
  flush(lastEnd);
  endCal(false);
  if (onProgress) onProgress(n, n);
  if (!calendars.length) throw new VcsError(other.has('VCARD') ? 'vcard' : 'notCal', { file: name });
  const v1 = calendars.filter((c) => c.version === '1.0' || c.version === '');
  if (!v1.length) {
    if (calendars.some((c) => c.version === '2.0')) throw new VcsError('ical2', { file: name });
    throw new VcsError('version', { file: name, version: calendars[0].version });
  }
  // what reading found, as notes for the page (each with the lines it is about)
  // (one note per kind, with the first lines: a file of many calendars gives a few notes, not one for each)
  const agg = () => ({ n: 0, lines: [], items: 0 });
  const add = (x, c) => { x.n++; x.items += c.items.length; if (x.lines.length < 5) x.lines.push(c.line); };
  const ical2 = agg(), noVer = agg(), noEnd = agg(), otherVer = new Map();
  for (const c of calendars) {
    if (c.version === '2.0') add(ical2, c);
    else if (c.version && c.version !== '1.0') { if (!otherVer.has(c.version)) otherVer.set(c.version, agg()); add(otherVer.get(c.version), c); }
    else if (!c.version) add(noVer, c);
    if (!c.closed) add(noEnd, c);
  }
  if (ical2.n) note({ code: 'ical2Part', n: ical2.n, lines: ical2.lines, items: ical2.items });
  for (const [version, x] of otherVer) note({ code: 'versionPart', version, n: x.n, lines: x.lines, items: x.items });
  if (noVer.n) note({ code: 'noVersion', n: noVer.n, lines: noVer.lines });
  if (noEnd.n) note({ code: 'noCalEnd', n: noEnd.n, lines: noEnd.lines });
  if (counts.unclosed.length) note({ code: 'unclosed', n: counts.unclosed.length, lines: counts.unclosed.slice(0, 5).map((x) => x.line) });
  if (counts.outside) note({ code: 'outside', n: counts.outside, lines: counts.outsideAt });
  if (counts.noColon) note({ code: 'noColon', n: counts.noColon, lines: counts.noColonAt });
  if (counts.strayEnd) note({ code: 'strayEnd', n: counts.strayEnd, lines: counts.strayEndAt });
  if (counts.long) note({ code: 'long', n: counts.long, lines: counts.longAt, limit: MAX_LINE });
  for (const [k, v] of other) note({ code: 'otherRoot', name: k, n: v });
  for (const [k, v] of counts.calParts) note({ code: 'calPart', name: k, n: v });
  return { name, size: input.length, bytes, calendars: v1, notes, lines: lineNo, blank: counts.blank };
}

// ---------- step 2: values ----------
// windows-1252 as the WHATWG Encoding Standard defines it (its 0x80-0x9F row), decoded here: Chromium 128's own
// decoder gave C1 control characters for those bytes after a run of ASCII (roles' tool notes, engines/id3 guess.js)
const W1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
function decode1252(b) { let s = ''; for (let i = 0; i < b.length; i += 4096) { const a = []; const end = Math.min(b.length, i + 4096); for (let k = i; k < end; k++) { const c = b[k]; a.push(c >= 0x80 && c <= 0x9f ? W1252[c - 0x80] : c); } s += String.fromCharCode.apply(null, a); } return s; }
// The canonical name of a character set label (WHATWG), or null when the browser does not know it
export function charsetName(label) { try { return new TextDecoder(String(label).trim()).encoding; } catch { return null; } }
// bytes -> text in a character set; { text, bad } (bad: bytes that are not of that set, read as U+FFFD)
export function decodeAs(b, label) {
  const enc = charsetName(label);
  if (!enc) return null;
  if (enc === 'windows-1252') return { text: decode1252(b), bad: false };
  try { return { text: new TextDecoder(enc, { fatal: true }).decode(b), bad: false }; } catch { return { text: new TextDecoder(enc).decode(b), bad: true }; }
}
const ascii = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return false; return true; };
const fatal8 = new TextDecoder('utf-8', { fatal: true });
// quoted-printable -> bytes (soft line breaks were taken out when the lines were joined); bad: an = not followed by
// two hexadecimal digits, kept as written
export function unQp(b) {
  const out = new Uint8Array(b.length); let o = 0, bad = 0;
  const hex = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 0x3d) {
      const h = i + 2 < b.length ? hex(b[i + 1]) : -1, l = i + 2 < b.length ? hex(b[i + 2]) : -1;
      if (h >= 0 && l >= 0) { out[o++] = h * 16 + l; i += 2; continue; }
      bad++;
    }
    out[o++] = c;
  }
  return { bytes: out.subarray(0, o), bad };
}
// base64 -> bytes, spaces and line ends left out; null when it is not base64
export function unB64(b) {
  const t = latin1(b).replace(/[\s]+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t) || t.length % 4 === 1) return null;
  const bin = atob(t.replace(/=+$/, '') + '='.repeat((4 - (t.replace(/=+$/, '').length % 4)) % 4));
  const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

// ---------- dates (vCalendar 1.0 2.1.7: ISO 8601, basic or extended) ----------
// -> { date: true, y, m, d } | { date: false, y, m, d, h, mi, s, utc, offset (minutes, when the value gave one) } | null
const VDATE = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2})(?::?(\d{2}))?(?:[.,]\d+)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const dim = (y, m) => (m === 2 ? (((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : 28) : [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]);
export function parseVDate(v) {
  const m = VDATE.exec(String(v).trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > dim(y, mo)) return null;
  if (m[4] === undefined) return { date: true, y, m: mo, d };
  const h = +m[4], mi = +m[5], s = m[6] === undefined ? 0 : Math.min(59, +m[6]);
  if (h > 23 || mi > 59 || (m[6] !== undefined && +m[6] > 60)) return null;
  const z = m[7] || '';
  const r = { date: false, y, m: mo, d, h, mi, s, utc: false, offset: null };
  if (/^z$/i.test(z)) r.utc = true;
  else if (z) {
    const om = /^([+-])(\d{2}):?(\d{2})?$/.exec(z); const off = (om[1] === '-' ? -1 : 1) * (+om[2] * 60 + (+om[3] || 0));
    if (Math.abs(off) > 18 * 60) return null;
    const t = Date.UTC(y + 400, mo - 1, d, h, mi, s) - 146097 * DAY - off * 60000, u = new Date(t); // (400 years on and back, as utc below)
    return { date: false, y: u.getUTCFullYear(), m: u.getUTCMonth() + 1, d: u.getUTCDate(), h: u.getUTCHours(), mi: u.getUTCMinutes(), s: u.getUTCSeconds(), utc: true, offset: off };
  }
  return r;
}
// a date as RFC 5545 writes it (3.3.4 DATE, 3.3.5 DATE-TIME: floating or UTC)
export const icsDate = (t) => (t.date ? `${pad(t.y, 4)}${pad(t.m)}${pad(t.d)}` : `${pad(t.y, 4)}${pad(t.m)}${pad(t.d)}T${pad(t.h)}${pad(t.mi)}${pad(t.s)}${t.utc ? 'Z' : ''}`);
// a wall-clock time as milliseconds (Date.UTC of its fields; a date counts from 00:00)
// Date.UTC reads a year under 100 as 19xx: the Gregorian calendar repeats every 400 years (146,097 days), so the
// date 400 years on, less those days, is the date itself
const Y400 = 146097 * DAY;
const utc = (y, mo, d = 1, h = 0, mi = 0, s = 0) => Date.UTC(y + 400, mo, d, h, mi, s) - Y400;
const ms = (t) => utc(t.y, t.m - 1, t.d, t.date ? 0 : t.h, t.date ? 0 : t.mi, t.date ? 0 : t.s);
const formOf = (t) => (t.date ? 'date' : t.utc ? 'utc' : 'floating');
const fromMs = (w, utc) => { const u = new Date(w); return { date: false, y: u.getUTCFullYear(), m: u.getUTCMonth() + 1, d: u.getUTCDate(), h: u.getUTCHours(), mi: u.getUTCMinutes(), s: u.getUTCSeconds(), utc, offset: null }; };

// ISO 8601 duration (vCalendar 1.0 2.1.8) -> { y, mo, w, d, h, mi, s } | null
export function parseVDuration(v) {
  const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(v).trim());
  if (!m || /T$/i.test(v.trim()) || /^P$/i.test(v.trim())) return null;
  return { y: +m[1] || 0, mo: +m[2] || 0, w: +m[3] || 0, d: +m[4] || 0, h: +m[5] || 0, mi: +m[6] || 0, s: +m[7] || 0 };
}
// a signed number of milliseconds as an RFC 5545 duration (3.3.6): [-]P[nD][T[nH][nM][nS]], at least PT0S
export function icsDuration(msv) {
  const neg = msv < 0; let r = Math.round(Math.abs(msv) / 1000);
  const d = Math.floor(r / 86400); r -= d * 86400;
  const h = Math.floor(r / 3600); r -= h * 3600;
  const mi = Math.floor(r / 60), s = r - mi * 60;
  let t = 'P' + (d ? d + 'D' : '');
  if (h || mi || s || !d) t += 'T' + (h ? h + 'H' : '') + (mi ? mi + 'M' : '') + (s || (!h && !mi) ? s + 'S' : '');
  return (neg ? '-' : '') + t;
}

// ---------- repeat rules (vCalendar 1.0 2.1.11) -> RFC 5545 RRULE ----------
// rule: the text of RRULE; start: the item's start (parseVDate). Returns { rrule, changes: [codes], offRule } or
// { why: reason code, token }. The basic grammar only (D W MP MD YM YD with their modifiers, #count, an end date);
// a rule of the extended grammar of section 6 (minutes, times of day, $, several rules in a row) is not carried.
export function convertRule(text, start) {
  const tokens = String(text).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { why: 'ruleEmpty' };
  const first = /^(MP|MD|YM|YD|D|W)(\d+)$/i.exec(tokens[0]);
  if (!first) return { why: /^M\d+$/i.test(tokens[0]) ? 'ruleMinutes' : 'ruleGrammar', token: tokens[0] };
  const type = first[1].toUpperCase(), interval = +first[2];
  if (interval < 1 || interval > 1000) return { why: 'ruleInterval', token: tokens[0] };
  let count = null, countText = '', until = null, phase = 0; // phase 0: modifiers; 1: after #n or the end date
  const mods = [];
  for (const t of tokens.slice(1)) {
    if (t.includes('$')) return { why: 'ruleExtended', token: t };
    const dur = /^#(\d+)$/.exec(t);
    if (dur) { if (count !== null) return { why: 'ruleExtended', token: t }; count = +dur[1]; countText = t; phase = 1; continue; }
    if (/^\d{8}(T|$)/i.test(t) || /^\d{4}-\d{2}-\d{2}/.test(t)) {
      const u = parseVDate(t); if (!u || until) return { why: 'ruleGrammar', token: t };
      until = u; phase = 1; continue;
    }
    if (phase) return { why: 'ruleExtended', token: t }; // something after the count or end date: a rule in a row
    if (/^\d{4}$/.test(t)) return { why: 'ruleExtended', token: t }; // a time of day (section 6)
    mods.push(t);
  }
  const hadCount = count !== null;
  const parts = [`FREQ=${{ D: 'DAILY', W: 'WEEKLY', MP: 'MONTHLY', MD: 'MONTHLY', YM: 'YEARLY', YD: 'YEARLY' }[type]}`];
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  const day0 = ms({ ...start, date: true });
  const sw = new Date(day0).getUTCDay(), sDoy = Math.round((day0 - utc(start.y, 0, 1)) / DAY) + 1;
  let offRule = false;
  const wday = (t) => WD.indexOf(t.toUpperCase());
  // the dates each period of the rule gives: weekdays (W), positions in the month (MP), days of the month (MD),
  // months (YM, on the start's day), days of the year (YD); without modifiers, the start's
  let wdays = [sw], mp = [], mdays = [start.d], months = [start.m], ydays = [sDoy];
  if (type === 'D') { if (mods.length) return { why: 'ruleGrammar', token: mods[0] }; }
  else if (type === 'W') {
    if (mods.some((t) => wday(t) < 0)) return { why: 'ruleGrammar', token: mods.find((t) => wday(t) < 0) };
    if (mods.length) { const days = [...new Set(mods.map((t) => t.toUpperCase()))]; parts.push(`BYDAY=${days.join(',')}`); offRule = !days.includes(WD[sw]); wdays = days.map(wday); }
  } else if (type === 'MP') {
    const groups = []; let g = null;
    for (const t of mods) {
      const o = /^([1-5])([+-])$/.exec(t);
      if (o) { if (!g || g.wd.length) { g = { occ: [], wd: [] }; groups.push(g); } g.occ.push(o[2] === '-' ? -o[1] : +o[1]); continue; }
      if (wday(t) >= 0 && g) { g.wd.push(t.toUpperCase()); continue; }
      return { why: 'ruleGrammar', token: t };
    }
    const nth = Math.ceil(start.d / 7);
    if (!groups.length) groups.push({ occ: [nth], wd: [] });
    const list = [];
    for (const x of groups) for (const o of x.occ) for (const w of (x.wd.length ? x.wd : [WD[sw]])) list.push(`${o}${w}`);
    const by = [...new Set(list)];
    parts.push(`BYDAY=${by.join(',')}`);
    mp = by.map((x) => ({ o: parseInt(x, 10), w: wday(x.replace(/^-?\d/, '')) }));
    const back = -(Math.floor((dim(start.y, start.m) - start.d) / 7) + 1);
    offRule = !by.includes(`${nth}${WD[sw]}`) && !by.includes(`${back}${WD[sw]}`);
  } else if (type === 'MD') {
    const days = [];
    for (const t of mods) {
      if (/^LD$/i.test(t)) { days.push(-1); continue; }
      const d = /^(\d{1,2})([+-])?$/.exec(t);
      if (!d || +d[1] < 1 || +d[1] > 31) return { why: 'ruleGrammar', token: t };
      days.push(d[2] === '-' ? -d[1] : +d[1]);
    }
    if (days.length) {
      const by = [...new Set(days)]; parts.push(`BYMONTHDAY=${by.join(',')}`); mdays = by;
      offRule = !by.includes(start.d) && !by.includes(start.d - dim(start.y, start.m) - 1);
    }
  } else if (type === 'YM') {
    const list = [];
    for (const t of mods) { if (!/^\d{1,2}$/.test(t) || +t < 1 || +t > 12) return { why: 'ruleGrammar', token: t }; list.push(+t); }
    if (list.length) { const by = [...new Set(list)]; parts.push(`BYMONTH=${by.join(',')}`); offRule = !by.includes(start.m); months = by; }
  } else if (type === 'YD') {
    const days = [];
    for (const t of mods) { if (!/^\d{1,3}$/.test(t) || +t < 1 || +t > 366) return { why: 'ruleGrammar', token: t }; days.push(+t); }
    if (days.length) ydays = [...new Set(days)];
    parts.push(`BYYEARDAY=${ydays.join(',')}`);
    offRule = !ydays.includes(sDoy);
  }
  const changes = [];
  // the end date in the start's own form (RFC 5545 3.3.10: UNTIL as DTSTART, a date, or UTC if DTSTART is)
  let u = null;
  if (until) {
    const sf = formOf(start), uf = formOf(until);
    if (sf === 'date') { u = { date: true, y: until.y, m: until.m, d: until.d }; if (uf !== 'date') changes.push('untilDate'); }
    else if (uf === 'date') { u = { date: false, y: until.y, m: until.m, d: until.d, h: 23, mi: 59, s: 59, utc: sf === 'utc' }; changes.push('untilDayEnd'); }
    else if (sf === uf) u = until;
    else { u = { ...until, utc: sf === 'utc' }; changes.push(sf === 'utc' ? 'untilAddZ' : 'untilDropZ'); }
    if (ms(u) < ms(start)) changes.push('untilBefore');
  }
  const perPeriod = { D: 1, W: wdays.length, MP: mp.length, MD: mdays.length, YM: months.length, YD: ydays.length }[type];
  // weeks run from Monday here (RFC 5545's WKST when none is given): vCalendar 1.0 does not say where a week starts,
  // which matters for a Sunday among several weekdays every 2nd week or more, or with a # count
  if (type === 'W' && perPeriod > 1 && wdays.includes(0) && (interval > 1 || hadCount)) changes.push('weekMonday');
  // period k of the rule (k = 0: the start's): [its first day, the day after its last] as ms at 00:00
  const mon0 = day0 - ((sw + 6) % 7) * DAY;
  const periodOf = (k) => {
    const j = k * interval;
    if (type === 'D') return [day0 + j * DAY, day0 + (j + 1) * DAY];
    if (type === 'W') return [mon0 + j * 7 * DAY, mon0 + (j + 1) * 7 * DAY];
    if (type === 'MP' || type === 'MD') return [utc(start.y, start.m - 1 + j, 1), utc(start.y, start.m + j, 1)];
    return [utc(start.y + j, 0, 1), utc(start.y + j + 1, 0, 1)];
  };
  // the days period k gives, in order (a month without the 31st or without a fifth Friday gives none of those)
  const datesIn = (k) => {
    const [a] = periodOf(k);
    if (type === 'D') return [a];
    if (type === 'W') return wdays.map((w) => a + ((w + 6) % 7) * DAY).sort((x, z) => x - z);
    const t = new Date(a), y = t.getUTCFullYear(), m0 = t.getUTCMonth(), n = dim(y, m0 + 1), out = [];
    if (type === 'MD') for (const d of mdays) { const x = d > 0 ? d : n + d + 1; if (x >= 1 && x <= n) out.push(utc(y, m0, x)); }
    else if (type === 'MP') { const fw = t.getUTCDay(); for (const { o, w } of mp) { const f1 = 1 + ((w - fw + 7) % 7); const x = o > 0 ? f1 + (o - 1) * 7 : f1 + Math.floor((n - f1) / 7) * 7 + (o + 1) * 7; if (x >= 1 && x <= n) out.push(utc(y, m0, x)); } }
    else if (type === 'YM') { for (const M of months) if (start.d <= dim(y, M)) out.push(utc(y, M - 1, start.d)); }
    else { const days = dim(y, 2) === 29 ? 366 : 365; for (const d of ydays) if (d <= days) out.push(utc(y, 0, d)); }
    return [...new Set(out)].sort((x, z) => x - z);
  };
  // whether each period gives at least one date
  const full = type === 'D' || type === 'W' || (type === 'MP' && mp.some((x) => Math.abs(x.o) <= 4)) || (type === 'MD' && mdays.some((d) => Math.abs(d) <= 28))
    || (type === 'YM' && months.some((M) => start.d <= (M === 2 ? 28 : dim(2001, M)))) || (type === 'YD' && ydays.some((d) => d <= 365));
  const dropUntil = () => { for (const c of ['untilDate', 'untilDayEnd', 'untilAddZ', 'untilDropZ', 'untilBefore']) if (changes.includes(c)) changes.splice(changes.indexOf(c), 1); };
  const END = utc(10000, 0, 1); // the day after 9999-12-31, the last date RFC 5545 can write
  if (count === null && !u) { count = 2; changes.push('count2'); } // 2.1.11.7: "D4 is equivalent to D4 #2"
  if (count) {
    // vCalendar 1.0 reads #n two ways. 2.1.11.7: "the total number of events the rule generates, including the first
    // event", and a date a month lacks (a fifth Friday, the 31st) "does not count against the duration"; the example
    // of 2.1.11, "W2 TU TH #4", is 8 occurrences: n weeks. With one date a period both give n dates, written as
    // COUNT, which RFC 5545 counts the same way (it skips the dates a month lacks). With several dates a period the
    // example is followed: n periods, a period without one of its dates not counted, written as the end of the last
    // (UNTIL). The start's period counts: the start is the first occurrence. With an end date too, the one that comes
    // first ends it (2.1.11.7).
    const nth = () => { // the period of the count-th date (one a period) or period; -1 when past the year 9999
      if (full) { const k = count - 1; return periodOf(k)[1] <= END ? k : -1; }
      let seen = 1, k = 0;
      while (seen < count) { k++; if (!(periodOf(k)[1] <= END)) return -1; if (datesIn(k).length) seen++; }
      return k;
    };
    // a count past what a number holds exactly, or whose last date or period would be past the year 9999: the rule
    // is not carried (an end date that comes first still is)
    const tooFar = { why: 'ruleRange', token: countText };
    if (!Number.isSafeInteger(count)) { if (!u) return tooFar; parts.push(`UNTIL=${icsDate(u)}`); }
    else if (perPeriod === 1 && !u) { if (nth() < 0) return tooFar; parts.push(`COUNT=${count}`); }
    else if (perPeriod === 1) {
      const k = nth();
      const occ = k < 0 ? Infinity : k === 0 ? ms(start) : datesIn(k)[0] + (ms(start) - day0);
      if (ms(u) < occ) parts.push(`UNTIL=${icsDate(u)}`); else { dropUntil(); parts.push(`COUNT=${count}`); }
    } else {
      const k = nth();
      const after = k < 0 ? NaN : periodOf(k)[1];
      const last = Number.isFinite(after) ? (start.date ? { ...fromMs(after - DAY, false), date: true } : fromMs(after - 1000, start.utc)) : null;
      if (u && (!last || ms(u) <= ms(last))) parts.push(`UNTIL=${icsDate(u)}`);
      else if (!last) return tooFar; // its last period would be past the year 9999
      else { dropUntil(); parts.push(`UNTIL=${icsDate(last)}`); changes.push('countPeriods'); }
    }
  } else if (u) parts.push(`UNTIL=${icsDate(u)}`);
  return { rrule: parts.join(';'), changes, offRule };
}

// ---------- the fields of an item ----------
// Fields that may occur once in an RFC 5545 event or to-do (3.6.1, 3.6.2): a second one is left out and listed
const ONCE = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'CLASS', 'PRIORITY', 'STATUS', 'URL', 'UID', 'DTSTART', 'DTEND', 'DUE', 'SEQUENCE', 'TRANSP', 'DCREATED', 'LAST-MODIFIED', 'COMPLETED']);
const TEXT_FIELDS = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'RELATED-TO']);
const LISTS = new Set(['CATEGORIES', 'RESOURCES']);
const KNOWN = new Set(['ATTACH', 'ATTENDEE', 'AALARM', 'CATEGORIES', 'CLASS', 'DCREATED', 'COMPLETED', 'DESCRIPTION', 'DALARM', 'DUE', 'DTEND', 'EXDATE', 'EXRULE', 'LAST-MODIFIED', 'LOCATION', 'MALARM', 'RNUM', 'PRIORITY', 'PALARM', 'RELATED-TO', 'RDATE', 'RRULE', 'RESOURCES', 'SEQUENCE', 'DTSTART', 'STATUS', 'SUMMARY', 'TRANSP', 'URL', 'UID', 'GEO']);
const PARTSTAT = { ACCEPTED: 'ACCEPTED', 'NEEDS ACTION': 'NEEDS-ACTION', 'NEEDS-ACTION': 'NEEDS-ACTION', TENTATIVE: 'TENTATIVE', DECLINED: 'DECLINED', DELEGATED: 'DELEGATED', COMPLETED: 'COMPLETED' };
const STATUS = { VEVENT: { TENTATIVE: 'TENTATIVE', CONFIRMED: 'CONFIRMED', CANCELLED: 'CANCELLED' }, VTODO: { 'NEEDS ACTION': 'NEEDS-ACTION', 'NEEDS-ACTION': 'NEEDS-ACTION', COMPLETED: 'COMPLETED', CANCELLED: 'CANCELLED', 'IN-PROCESS': 'IN-PROCESS' } };

// a TEXT value (RFC 5545 3.3.11): each line through safe-out's icsText, the lines joined with \n
export const textValue = (t) => String(t).replace(/\r\n?/g, '\n').split('\n').map(icsText).join('\\n');
// a parameter value: quoted, with RFC 6868's ^^ ^' ^n for the caret, the double quote and a line break
export const paramValue = (t) => '"' + oneLine(String(t).replace(/\^/g, '^^').replace(/"/g, "^'").replace(/\r\n?|\n/g, '^n')) + '"';
// the parts of a value with fields split at semicolons (vCalendar 1.0 2.5 strnosemi: \; is a semicolon in a field)
export function semiParts(t) {
  const out = []; let cur = '';
  for (let i = 0; i < t.length; i++) { const c = t[i]; if (c === '\\' && t[i + 1] === ';') { cur += ';'; i++; continue; } if (c === ';') { out.push(cur); cur = ''; continue; } cur += c; }
  out.push(cur);
  return out;
}
const unSemi = (t) => t.replace(/\\;/g, ';');
const clipText = (t, n = 120) => { const s = String(t); return s.length > n ? s.slice(0, n) + '…' : s; };

// FNV-1a over bytes, two seeds, for a UID made from an item's own bytes (the same file gives the same UIDs again)
function fnv(b, from, to, h) { for (let i = from; i < to; i++) { h ^= b[i]; h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }

// One file (readVcs) -> { items: [{ kind, lines: [content lines], label, row }], notes, counts }
// charset: the label for 8-bit text without CHARSET that is not UTF-8; now: the conversion's time (DTSTAMP);
// onItem(done): items read so far, every 2,000
export function convertFile(f, { charset = 'windows-1252', now = new Date(), onItem = null, linesBefore = 0, maxLines = MAX_LINES } = {}) {
  const notes = [...f.notes];
  // notes about places: the first NOTE_KEEP of each kind kept, the others counted (more), so a file of many
  // notes of one kind does not hold one object for each
  const kept = new Map(), more = {};
  const note = (n) => {
    if (n.at) { const key = n.code + '|' + (n.why || ''); const c = (kept.get(key) || 0) + 1; kept.set(key, c); if (c > NOTE_KEEP) { more[key] = (more[key] || 0) + 1; return; } }
    notes.push(n);
  };
  let used = linesBefore; // lines of the new files so far (MAX_LINES)
  const room = (n) => { if (used + n > maxLines) throw new VcsError('lines', { file: f.name, limit: maxLines }); };
  const stamp = icsDate(fromMs(Math.floor(now.getTime() / 1000) * 1000, true));
  const out = [], header = [];
  const counts = { events: 0, todos: 0, alarms: 0, rules: 0, floating: 0, unmarked: 0, utf8: 0 };
  const fallback = charsetName(charset) || 'windows-1252';
  const zones = [];
  let index = 0;
  // the text of a field with its ENCODING and CHARSET applied (null: base64 that is not base64), worked out once per
  // field so its notes are made once
  const memo = new Map();
  const textOf = (p, label) => {
    if (!memo.has(p)) memo.set(p, textOnce(p, label));
    return memo.get(p);
  };
  const textOnce = (p, label) => {
    const enc = encodingOf(p);
    let b = p.value;
    if (enc === 'QUOTED-PRINTABLE') { const q = unQp(b); b = q.bytes; if (q.bad) note({ code: 'qpBad', at: label, what: p.name, value: clipText(latin1(p.value)) }); }
    else if (enc === 'BASE64') { const d = unB64(b); if (!d) { note({ code: 'b64Bad', at: label, what: p.name }); return null; } b = d; }
    const cs = param(p, 'CHARSET');
    if (cs) {
      const r = decodeAs(b, cs);
      if (!r) { counts.unmarked++; note({ code: 'charsetUnknown', at: label, what: p.name, name: clipText(cs, 40) }); return decodeAs(b, fallback).text; }
      if (r.bad) note({ code: 'charsetBad', at: label, what: p.name, name: clipText(cs, 40) });
      return r.text;
    }
    if (ascii(b)) return latin1(b);
    try { const t = fatal8.decode(b); counts.utf8++; return t; } catch { counts.unmarked++; return decodeAs(b, fallback).text; }
  };
  // calendar fields
  for (const cal of f.calendars) {
    for (const p of cal.props) {
      const at = { line: p.line };
      if (p.name === 'VERSION' || p.name === 'PRODID') continue; // written new
      if (p.name === 'TZ' || p.name === 'DAYLIGHT') { zones.push(`${p.name}:${clipText(oneLine(textOf(p, at) || ''), 80)}`); continue; }
      if (/^X-/.test(p.name)) { const t = textOf(p, at); if (t !== null) header.push(`${p.name}:${textValue(t)}`); note({ code: 'xKept', at, what: p.name }); continue; }
      note({ code: 'calField', at, what: p.name, value: clipText(oneLine(textOf(p, at) || '')) });
    }
  }
  for (const cal of f.calendars) for (const it of cal.items) {
    index++;
    memo.clear();
    if (onItem && index % 2000 === 0) onItem(index);
    const kind = it.kind;
    const once = new Map();
    const get = (n) => it.props.find((p) => p.name === n);
    const sumP = get('SUMMARY');
    const title = sumP ? oneLine(textOf(sumP, { line: sumP.line }) || '') : '';
    const at = { line: it.line, title: clipText(title, 80) };
    const lines = [], tail = [], alarms = [];
    // single fields: the first is used, the others are listed
    for (const p of it.props) {
      if (!ONCE.has(p.name)) continue;
      if (once.has(p.name)) note({ code: 'second', at, what: p.name, value: clipText(oneLine(textOf(p, at) || '')) }); else once.set(p.name, p);
    }
    const dateOf = (n) => {
      const p = once.get(n); if (!p) return null;
      const v = latin1(p.value).trim(); const d = parseVDate(v);
      if (!d) { if (n !== 'DTSTART' || kind !== 'VEVENT') note({ code: 'badDate', at, what: n, value: clipText(v) }); return null; }
      if (typeof d.offset === 'number') note({ code: 'offset', at, what: n, value: v });
      return d;
    };
    const start = dateOf('DTSTART');
    if (kind === 'VEVENT' && !start) { note({ code: once.has('DTSTART') ? 'badStart' : 'noStart', at }); continue; }
    if (start && formOf(start) === 'floating') counts.floating++;
    // the end (events) or due date (to-dos): the start's form and later than the start (RFC 5545 3.8.2.2, 3.8.2.3,
    // appendix A.1 4); an end equal to the start is left out: RFC 5545 3.6.1 reads an event with a start time and no
    // end as ending at its start, but one that starts on a date as lasting that day (listed apart)
    const endName = kind === 'VEVENT' ? 'DTEND' : 'DUE';
    let end = dateOf(endName);
    const wrongEnd = kind === 'VEVENT' ? 'DUE' : 'DTEND';
    if (once.has(wrongEnd)) note({ code: 'field', at, what: wrongEnd, value: clipText(latin1(once.get(wrongEnd).value).trim()), why: kind === 'VEVENT' ? 'dueInEvent' : 'endInTodo' });
    if (end && start) {
      if (formOf(end) !== formOf(start)) { note({ code: 'endForm', at, what: endName, value: icsDate(end) }); end = null; }
      else if (ms(end) < ms(start)) { note({ code: 'endBefore', at, what: endName, value: icsDate(end) }); end = null; }
      else if (ms(end) === ms(start)) { if (start.date) note({ code: 'endSameDate', at, what: endName }); else note({ code: 'endSame', at, what: endName }); end = null; }
    }
    if (end && formOf(end) === 'floating' && !start) counts.floating++;
    if (start && end && !start.date && start.h === 0 && start.mi === 0 && start.s === 0 && end.h === 0 && end.mi === 0 && end.s === 0 && (ms(end) - ms(start)) % DAY === 0) note({ code: 'midnight', at });
    // UID: the item's, or one made from its bytes and place
    const uidP = once.get('UID');
    let uid = uidP ? (textOf(uidP, at) || '').trim() : '';
    if (!uid) { const a = fnv(f.bytes, it.s, it.e, 2166136261), b = fnv(f.bytes, it.s, it.e, 0x9747b28c ^ index); uid = `vcs-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}-${index}`; note({ code: 'uidMade', at }); }
    lines.push(`BEGIN:${kind}`, `UID:${icsText(uid)}`, `DTSTAMP:${stamp}`);
    if (start) lines.push(start.date ? `DTSTART;VALUE=DATE:${icsDate(start)}` : `DTSTART:${icsDate(start)}`);
    if (end) lines.push(end.date ? `${endName};VALUE=DATE:${icsDate(end)}` : `${endName}:${icsDate(end)}`);
    // repeats: RRULE, EXRULE, RDATE, EXDATE together; one that cannot be carried leaves the item without repeats
    const rep = []; let repWhy = null; // (each item's lines are pushed one by one below: a spread of a long array would overflow the stack)
    for (const p of it.props) {
      if (!['RRULE', 'EXRULE', 'RDATE', 'EXDATE'].includes(p.name) || repWhy) continue;
      const v = oneLine(latin1(p.value).trim());
      if (!start) { repWhy = { why: 'repNoStart', what: p.name, value: v }; break; }
      if (p.name === 'EXRULE') { repWhy = { why: 'repExrule', what: p.name, value: v }; break; }
      if (p.name === 'RRULE') {
        const r = convertRule(v, start);
        if (r.why) { repWhy = { why: r.why, what: p.name, value: v, token: r.token || '' }; break; }
        rep.push(`RRULE:${r.rrule}`);
        if (r.changes.includes('untilDate')) note({ code: 'untilDate', at, value: v });
        if (r.changes.includes('untilDayEnd')) note({ code: 'untilDayEnd', at, value: v });
        if (r.changes.includes('untilAddZ')) note({ code: 'untilAddZ', at, value: v });
        if (r.changes.includes('untilDropZ')) note({ code: 'untilDropZ', at, value: v });
        if (r.changes.includes('count2')) note({ code: 'count2', at, value: v });
        if (r.changes.includes('countPeriods')) note({ code: 'countPeriods', at, value: v });
        if (r.changes.includes('weekMonday')) note({ code: 'weekMonday', at, value: v });
        if (r.changes.includes('untilBefore')) note({ code: 'untilBefore', at, value: v });
        if (r.offRule) note({ code: 'offRule', at, value: v });
        continue;
      }
      const vals = splitSemi(v).filter(Boolean).map(parseVDate);
      if (!vals.length || vals.some((x) => !x)) { repWhy = { why: 'repBadDate', what: p.name, value: v }; break; }
      if (vals.some((x) => formOf(x) !== formOf(start))) { repWhy = { why: 'repForm', what: p.name, value: v }; break; }
      rep.push(`${p.name}${start.date ? ';VALUE=DATE' : ''}:${vals.map(icsDate).join(',')}`);
    }
    if (repWhy) note({ code: 'repeat', at, ...repWhy });
    else { for (const l of rep) lines.push(l); counts.rules += rep.filter((l) => l.startsWith('RRULE:')).length; }
    // the other fields, in the order of the file
    for (const p of it.props) {
      const n = p.name;
      room(lines.length + tail.length);
      if (['DTSTART', 'DTEND', 'DUE', 'UID', 'RRULE', 'EXRULE', 'RDATE', 'EXDATE'].includes(n)) continue;
      if (ONCE.has(n) && once.get(n) !== p) continue;
      if (/^[ADMP]ALARM$/.test(n)) { alarms.push(p); continue; }
      const lang = param(p, 'LANGUAGE');
      const langP = lang && /^[A-Za-z0-9-]{1,35}$/.test(lang) ? `;LANGUAGE=${lang}` : '';
      if (TEXT_FIELDS.has(n)) { const t = textOf(p, at); if (t !== null) tail.push(`${n}${langP}:${textValue(unSemi(t))}`); continue; }
      if (LISTS.has(n)) { const t = textOf(p, at); if (t === null) continue; const l = semiParts(t).map((x) => x.trim()).filter(Boolean); if (l.length) tail.push(`${n}${langP}:${l.map(icsText).join(',')}`); continue; }
      if (/^X-/.test(n)) {
        const t = textOf(p, at); if (t === null) continue;
        const xp = Object.entries(p.params).filter(([k]) => /^X-[A-Z0-9-]+$/.test(k) || k === 'LANGUAGE').map(([k, v]) => `;${k}=${v.map(paramValue).join(',')}`).join('');
        tail.push(`${n}${xp}:${textValue(t)}`); note({ code: 'xKept', at, what: n }); continue;
      }
      const raw = () => clipText(oneLine(textOf(p, at) || ''));
      const val = () => (textOf(p, at) || '').trim();
      switch (n) {
        case 'CLASS': { const v = val().toUpperCase(); if (['PUBLIC', 'PRIVATE', 'CONFIDENTIAL'].includes(v) || /^X-[A-Z0-9-]+$/.test(v)) tail.push(`CLASS:${v}`); else note({ code: 'field', at, what: n, value: raw(), why: 'value' }); break; }
        case 'STATUS': { const v = val().toUpperCase().replace(/\s+/g, ' '); const m = STATUS[kind][v]; if (m) tail.push(`STATUS:${m}`); else note({ code: 'field', at, what: n, value: raw(), why: 'status' }); break; }
        case 'PRIORITY': { const v = val(); if (/^\d+$/.test(v) && +v <= 9) tail.push(`PRIORITY:${+v}`); else note({ code: 'field', at, what: n, value: raw(), why: 'priority' }); break; }
        case 'SEQUENCE': { const v = val(); if (/^\d{1,9}$/.test(v)) tail.push(`SEQUENCE:${+v}`); else note({ code: 'field', at, what: n, value: raw(), why: 'value' }); break; }
        case 'TRANSP': { const v = val(); if (kind !== 'VEVENT') note({ code: 'field', at, what: n, value: raw(), why: 'transpTodo' }); else if (v === '0' || v === '1') tail.push(`TRANSP:${v === '0' ? 'OPAQUE' : 'TRANSPARENT'}`); else note({ code: 'field', at, what: n, value: raw(), why: 'transp' }); break; }
        case 'DCREATED': case 'LAST-MODIFIED': case 'COMPLETED': {
          const name2 = n === 'DCREATED' ? 'CREATED' : n;
          const d = parseVDate(val());
          if (n === 'COMPLETED' && kind !== 'VTODO') note({ code: 'field', at, what: n, value: raw(), why: 'completedEvent' });
          else if (d && !d.date && d.utc) tail.push(`${name2}:${icsDate(d)}`); // RFC 5545 3.8.7.1, 3.8.7.3, 3.8.2.1: UTC only
          else note({ code: 'field', at, what: n, value: raw(), why: d ? 'notUtc' : 'value' });
          break;
        }
        case 'URL': { const v = oneLine(val()); if (/^[A-Za-z][A-Za-z0-9+.-]*:\S/.test(v)) tail.push(`URL:${v}`); else note({ code: 'field', at, what: n, value: raw(), why: 'value' }); break; }
        case 'ATTENDEE': attendee(p, val(), tail, at); break;
        case 'ATTACH': attach(p, tail, at); break;
        case 'RNUM': note({ code: 'field', at, what: n, value: raw(), why: 'rnum' }); break;
        case 'GEO': note({ code: 'field', at, what: n, value: raw(), why: 'geo' }); break;
        case 'TZ': case 'DAYLIGHT': zones.push(`${n}:${clipText(oneLine(val()), 80)}`); break;
        default: note({ code: 'unknown', at, what: n, value: raw() });
      }
    }
    for (const l of tail) lines.push(l);
    // alarms (vCalendar 1.0 2.3.3, 2.3.9, 2.3.16, 2.3.19 -> RFC 5545 3.6.6)
    let nAlarms = 0;
    for (const p of alarms) {
      const a = alarm(p, kind, start, end, at);
      if (a) { for (const l of a) lines.push(l); nAlarms++; room(lines.length); }
    }
    for (const part of it.parts) note({ code: 'part', at, what: part });
    lines.push(`END:${kind}`);
    room(lines.length); used += lines.length;
    if (kind === 'VEVENT') counts.events++; else counts.todos++;
    counts.alarms += nAlarms;
    out.push({ kind, uid, lines, line: it.line, row: { kind, title: at.title, start: start ? icsDate(start) : '', end: end ? icsDate(end) : '', repeat: repWhy ? '' : rep.filter((l) => l.startsWith('RRULE:')).map((l) => l.slice(6)).join(' + ') || (rep.length ? 'RDATE' : ''), alarms: nAlarms, line: it.line } });
  }
  if (zones.length) note({ code: 'zone', list: [...new Set(zones)].slice(0, 6).join(', ') });
  if (counts.floating) note({ code: 'floating', n: counts.floating });
  if (counts.unmarked) note({ code: 'unmarked', n: counts.unmarked, charset: fallback });
  if (counts.utf8 && !f.notes.some((n) => n.code === 'utf16')) note({ code: 'utf8', n: counts.utf8 }); // (a UTF-16 file is UTF-8 by now)
  counts.lines = used - linesBefore;
  return { items: out, header, notes, more, counts };

  // ATTENDEE (2.3.2): "Name <address>", an address, or a link (VALUE=URL) -> RFC 5545 3.8.4.1 with CN, RSVP, PARTSTAT
  function attendee(p, v, tail, at) {
    const ps = [];
    let addr = v, cn = '';
    const m = nameAndAddress(v);
    if (m) { cn = m[1].trim(); if (/^"[^"]*"$/.test(cn)) cn = cn.slice(1, -1).trim(); addr = m[2].trim(); } // ("Name" <address>: the quotes taken off as a pair)
    let uri;
    if (param(p, 'VALUE').toUpperCase() === 'URL' || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(addr)) uri = oneLine(addr);
    else if (/^[^\s@]+@[^\s@]+$/.test(addr)) uri = 'mailto:' + oneLine(addr);
    if (!uri) { note({ code: 'attendee', at, value: clipText(oneLine(v)) }); return; }
    if (cn) ps.push(`;CN=${paramValue(cn)}`);
    const st = param(p, 'STATUS').toUpperCase().replace(/\s+/g, ' ');
    const left = [];
    if (st) { if (PARTSTAT[st]) ps.push(`;PARTSTAT=${PARTSTAT[st]}`); else left.push(`STATUS=${st}`); }
    const rsvp = param(p, 'RSVP').toUpperCase();
    if (rsvp === 'YES' || rsvp === 'NO') ps.push(`;RSVP=${rsvp === 'YES' ? 'TRUE' : 'FALSE'}`);
    const role = param(p, 'ROLE').toUpperCase();
    if (role && role !== 'ATTENDEE') left.push(`ROLE=${role}`);
    const ex = param(p, 'EXPECT').toUpperCase();
    if (ex && ex !== 'FYI') left.push(`EXPECT=${ex}`);
    if (left.length) note({ code: 'attendeeParam', at, value: clipText(oneLine(left.join(';'))) });
    tail.push(`ATTENDEE${ps.join('')}:${uri}`);
  }
  // ATTACH (2.3.1): a link (VALUE=URL), or data in base64 -> RFC 5545 3.8.1.1; a CONTENT-ID (a part of an e-mail that
  // is not in this file) or plain text cannot be carried
  function attach(p, tail, at) {
    const loc = param(p, 'VALUE').toUpperCase(), enc = encodingOf(p);
    if (p.value.length > MAX_ATTACH) { note({ code: 'attach', at, why: 'big', limit: MAX_ATTACH, bytes: p.value.length }); return; }
    if (enc === 'BASE64') { const d = unB64(p.value); if (!d) { note({ code: 'b64Bad', at, what: 'ATTACH' }); return; } tail.push(`ATTACH;ENCODING=BASE64;VALUE=BINARY:${latin1(p.value).replace(/\s+/g, '')}`); return; }
    const v = oneLine((textOf(p, at) || '').trim());
    if (loc === 'CONTENT-ID' || loc === 'CID') { note({ code: 'attach', at, why: 'cid', value: clipText(v) }); return; }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\S/.test(v)) { tail.push(`ATTACH:${v}`); return; }
    note({ code: 'attach', at, why: 'text', value: clipText(v) });
  }
  // one alarm -> the lines of a VALARM, or null (listed with why)
  function alarm(p, kind, start, end, at) {
    const n = p.name, enc = encodingOf(p);
    let parts;
    if (n === 'AALARM' && enc === 'BASE64') parts = semiParts(latin1(p.value));
    else { const t = textOf(p, at); if (t === null) return null; parts = semiParts(t); }
    const original = clipText(oneLine(n === 'AALARM' && enc === 'BASE64' ? parts.slice(0, 3).join(';') + ';…' : parts.join(';')));
    const no = (why) => { note({ code: 'alarm', at, what: n, why, value: original }); return null; };
    if (n === 'PALARM') return no('procedure'); // RFC 5545 appendix A.3: ACTION:PROCEDURE can no longer be used
    const run = parseVDate((parts[0] || '').trim());
    if (!run) return no((parts[0] || '').trim() ? 'badTime' : 'noTime');
    let trigger;
    if (run.date) return no('badTime');
    if (run.utc) trigger = `TRIGGER;VALUE=DATE-TIME:${icsDate(run)}`; // 3.8.6.3: an absolute trigger is in UTC
    else {
      // a time without Z: as a time before or after the start (or the due date of a to-do without a start) on the
      // same clock; RFC 5545 has no absolute trigger in local time
      const anchor = start || (kind === 'VTODO' ? end : null);
      if (!anchor) return no('noAnchor');
      if (formOf(anchor) === 'utc') return no('form');
      trigger = `TRIGGER${anchor === start ? '' : ';RELATED=END'}:${icsDuration(ms(run) - ms(anchor))}`;
    }
    const lines = ['BEGIN:VALARM'];
    if (n === 'DALARM') {
      const text = (parts[3] || '').trim();
      if (!text) return no('noText');
      lines.push('ACTION:DISPLAY', `DESCRIPTION:${textValue(text)}`);
    } else if (n === 'MALARM') {
      const addr = (parts[3] || '').trim().replace(/^mailto:/i, ''), text = (parts.slice(4).join(';') || '').trim();
      if (!/^[^\s@<>]+@[^\s@<>]+$/.test(addr)) return no('noAddress');
      if (!text) return no('noText');
      lines.push('ACTION:EMAIL', `SUMMARY:${textValue(text)}`, `DESCRIPTION:${textValue(text)}`, `ATTENDEE:mailto:${oneLine(addr)}`);
    } else { // AALARM
      lines.push('ACTION:AUDIO');
      const sound = parts.slice(3).join(';').trim(), loc = param(p, 'VALUE').toUpperCase();
      if (sound) {
        if (enc === 'BASE64') {
          if (sound.length > MAX_ATTACH) note({ code: 'alarmSound', at, why: 'big', limit: MAX_ATTACH });
          else if (!unB64(new TextEncoder().encode(sound))) note({ code: 'alarmSound', at, why: 'b64' });
          else lines.push(`ATTACH;ENCODING=BASE64;VALUE=BINARY:${sound.replace(/\s+/g, '')}`);
        } else if (loc !== 'CONTENT-ID' && loc !== 'CID' && /^[A-Za-z][A-Za-z0-9+.-]*:\S/.test(sound)) lines.push(`ATTACH:${oneLine(sound)}`);
        else note({ code: 'alarmSound', at, why: 'cid', value: clipText(oneLine(sound)) });
      }
    }
    lines.push(trigger);
    // snooze and repeat count -> DURATION and REPEAT, which RFC 5545 3.6.6 wants together
    const snooze = (parts[1] || '').trim(), times = (parts[2] || '').trim();
    if (times && /^\d+$/.test(times) && +times > 0) {
      const d = snooze ? parseVDuration(snooze) : null;
      if (d && !d.y && !d.mo) {
        const msv = ((((d.w * 7 + d.d) * 24 + d.h) * 60 + d.mi) * 60 + d.s) * 1000;
        if (msv > 0) lines.push(`DURATION:${icsDuration(msv)}`, `REPEAT:${+times}`); else note({ code: 'alarmRepeat', at, what: n, value: original });
      } else note({ code: 'alarmRepeat', at, what: n, value: original });
    } else if (times && !/^\d+$/.test(times)) note({ code: 'alarmRepeat', at, what: n, value: original });
    lines.push('END:VALARM');
    return lines;
  }
}

// UIDs written more than once in one new file (from one file or several): counted, not merged
export function uidNotes(parts) {
  const seen = new Map(), out = [];
  const note = (n) => out.push(n);
  for (const p of parts) for (const it of p.items) seen.set(it.uid, (seen.get(it.uid) || 0) + 1);
  const twice = [...seen].filter(([, c]) => c > 1);
  if (twice.length) note({ code: 'uidTwice', n: twice.reduce((a, [, c]) => a + c, 0), list: twice.slice(0, 5).map(([u]) => clipText(u, 60)).join(', '), more: Math.max(0, twice.length - 5) });
  return out;
}

// ---------- step 3: the new file ----------
const enc8 = new TextEncoder();
const CRLF = new Uint8Array([13, 10]);
// files: convertFile results with their names, in one calendar. -> { chunks: [Uint8Array], size, items, events, todos,
// alarms, rules }. onItem(done, total) about every 2,000 items.
export function write(parts, { onItem } = {}) {
  const chunks = [];
  let size = 0;
  const put = (b) => { chunks.push(b); size += b.length; };
  const line = (s) => put(refold(enc8.encode(s)));
  const total = parts.reduce((n, p) => n + p.items.length, 0);
  line('BEGIN:VCALENDAR'); line('VERSION:2.0'); line(`PRODID:${PRODID}`);
  for (const p of parts) for (const h of p.header) line(h);
  let done = 0; const c = { items: 0, events: 0, todos: 0, alarms: 0, rules: 0 };
  for (const p of parts) for (const it of p.items) {
    for (const l of it.lines) line(l);
    c.items++; if (it.kind === 'VEVENT') c.events++; else c.todos++;
    c.alarms += it.row.alarms; c.rules += it.lines.filter((l) => l.startsWith('RRULE:')).length;
    if (size > MAX_OUT) throw new VcsError('outBig', { limit: MAX_OUT });
    if (onItem && ++done % 2000 === 0) onItem(done, total);
  }
  line('END:VCALENDAR');
  if (onItem) onItem(total, total);
  return { chunks, size, ...c };
}

// The new file read back with ICS to CSV & Excel's reader, a slice of items at a time (each slice put in a calendar of
// its own, so the count can be shown as it goes): events, to-dos, alarms, repeat rules (and rules that reader finds
// wrong), lines longer than 75 bytes, lines that are not UTF-8. -> { events, todos, alarms, rules, badRules, long, unreadable, unclosed }
export function readBack(chunks, { onSlice } = {}) {
  const got = { events: 0, todos: 0, alarms: 0, rules: 0, badRules: 0, long: 0, unreadable: 0, unclosed: 0, outside: 0 };
  const all = concat(chunks);
  // the items' byte ranges: each BEGIN:VEVENT / BEGIN:VTODO at the start of a line up to the next one
  const head = enc8.encode('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'), foot = enc8.encode('END:VCALENDAR\r\n');
  let ls = 0;
  const starts = [];
  for (let i = 0; i <= all.length; i++) {
    if (i < all.length && all[i] !== 10) continue;
    const len = i - ls - (i > ls && all[i - 1] === 13 ? 1 : 0);
    if (len > 75) got.long++;
    if (all[ls] === 0x42 && (startsWith(all, ls, 'BEGIN:VEVENT\r') || startsWith(all, ls, 'BEGIN:VTODO\r'))) starts.push(ls);
    ls = i + 1;
  }
  const endAt = lastIndexOf(all, 'END:VCALENDAR');
  const SLICE = 2000;
  for (let k = 0; k < starts.length; k += SLICE) {
    const from = starts[k], to = k + SLICE < starts.length ? starts[k + SLICE] : endAt;
    const s = scan(concat([head, all.subarray(from, to), foot]));
    for (const r of s.roots) for (const it of r.kids) {
      if (it.name === 'VEVENT') got.events++; else if (it.name === 'VTODO') got.todos++;
      for (const p of it.props) if (p.name === 'RRULE') { got.rules++; const pr = parseRule(p.value); if (pr.bad.length) got.badRules++; }
      for (const a of it.kids) if (a.name === 'VALARM') got.alarms++;
    }
    got.unreadable += s.stats.unreadable; got.unclosed += s.stats.unclosed; got.outside += s.stats.outside;
    if (onSlice) onSlice(Math.min(k + SLICE, starts.length), starts.length);
  }
  return got;
}
function startsWith(b, at, t) { for (let i = 0; i < t.length; i++) if (b[at + i] !== t.charCodeAt(i)) return false; return true; }
function lastIndexOf(b, t) { for (let i = b.length - t.length; i >= 0; i--) if (startsWith(b, i, t)) return i; return b.length; }

// the same counts both ways: what was written against what was read back
export const sameAsWritten = (w, r) => r.events === w.events && r.todos === w.todos && r.alarms === w.alarms && r.rules === w.rules && !r.badRules && !r.long && !r.unreadable && !r.unclosed && !r.outside;
