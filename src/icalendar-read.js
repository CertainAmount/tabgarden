// ICS to CSV & Excel: reads calendar files in the iCalendar format (.ics, RFC 5545) and lays their events out as
// rows of a table: one row per occurrence of a repeating event within a chosen period (or one row per event), with
// dates and times in a chosen time zone. The table is written as an Excel workbook (.xlsx) whose date and time cells
// are Excel dates and times, a UTF-8 CSV with a byte order mark, or a CSV with the column names of Google Calendar's
// CSV import.
// Written from RFC 5545 only (content lines and folding 3.1, parameters 3.2, value types 3.3, components 3.6,
// properties 3.8), with RFC 6868 for ^n ^^ ^' in parameter values. No outside iCalendar library.
// No DOM here: the page (src/tools/ics-to-csv.js) and the Node tests (tests/icalendar.mjs) both use it.
//
// In four steps:
// 1. scan(): bytes -> physical lines (CR LF, LF or CR) -> content lines (a line that starts with a space or tab goes
//    on with the line before it, that one character removed; lines are joined as bytes, so a UTF-8 letter cut by a
//    fold is whole again before decoding) -> name, parameters and value -> nested components (BEGIN/END).
// 2. readCalendar(): events (VEVENT) with their dates, text, people and rules; time zones (VTIMEZONE) as lists of
//    UTC offset changes; what is not an event (to-dos, journal entries, alarms, free/busy) is counted.
// 3. plan(): which rows there are: repeating events expanded on the wall clock of their own time zone
//    (RFC 5545 3.3.10, 3.8.5), EXDATE removed, RDATE added, RECURRENCE-ID instances put in place of the ones they
//    change; each start turned into a UTC instant (the file's VTIMEZONE first, then the browser's time zone data for
//    a name it knows) and shown in the chosen zone.
// 4. rows(): the cells, in one of two layouts; csvBlob() and xlsxBlob() write them.

import { sheetName, formulaLike, LIMITS } from './csv-excel.js';

export class IcsError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const MAX_BYTES = 256 << 20; // 256 MiB: a larger file is refused before it is read
export const PER_EVENT = 50000; // occurrences listed for one repeating event, at most
export const CSV_ROWS = 2000000; // rows in one CSV, at most (an .xlsx stops at Excel's 1,048,576 rows with its header)
const DAY = 86400000;
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// ---------- step 1: lines, properties, components ----------
const utf8 = new TextDecoder('utf-8'); // not fatal: bytes that are not UTF-8 become U+FFFD, counted below
const fatal8 = new TextDecoder('utf-8', { fatal: true });
const concat = (parts) => { if (parts.length === 1) return parts[0]; let n = 0; for (const p of parts) n += p.length; const u = new Uint8Array(n); let o = 0; for (const p of parts) { u.set(p, o); o += p.length; } return u; };
const countFffd = (s) => { let n = 0, i = -1; while ((i = s.indexOf('�', i + 1)) >= 0) n++; return n; };

// RFC 6868: in a parameter value ^n is a line break, ^^ a caret and ^' a double quote
const caret = (s) => s.replace(/\^([n^'])/g, (m, c) => (c === 'n' ? '\n' : c === '^' ? '^' : '"'));

// One content line: name *(";" param) ":" value. The colon that ends the head is the first one outside double
// quotes. Parameter values are split at commas outside quotes, quotes removed. null when there is no such colon.
export function parseLine(s) {
  let q = false, at = -1;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '"') q = !q; else if (c === ':' && !q) { at = i; break; } }
  if (at < 0) return null;
  const head = s.slice(0, at), value = s.slice(at + 1);
  const parts = []; let cur = ''; q = false;
  for (const c of head) { if (c === '"') { q = !q; cur += c; } else if (c === ';' && !q) { parts.push(cur); cur = ''; } else cur += c; }
  parts.push(cur);
  const name = parts.shift().trim().toUpperCase();
  if (!name) return null;
  const params = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq < 0) continue; // a parameter without a value is not in the grammar: left out
    const pn = p.slice(0, eq).trim().toUpperCase();
    const vals = []; let v = ''; let qq = false;
    for (const c of p.slice(eq + 1)) { if (c === '"') qq = !qq; else if (c === ',' && !qq) { vals.push(v); v = ''; } else v += c; }
    vals.push(v);
    (params[pn] ||= []).push(...vals.map((x) => caret(x.trim())));
  }
  return { name, params, value };
}

// Reads the bytes of one file into components. Every component: { name, line, props: [{ name, params, value, line }],
// kids: [...] }. Returns { roots, stats } with what could not be placed counted and up to 5 line numbers of each.
export function scan(bytes) {
  const stats = { lines: 0, noColon: 0, noColonAt: [], outside: 0, outsideAt: [], strayEnd: 0, strayEndAt: [], unclosed: 0, unclosedAt: [], unreadable: 0, unreadableLines: 0 };
  const note = (k, line) => { stats[k]++; const a = stats[k + 'At']; if (a && a.length < 5) a.push(line); };
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3; // UTF-8 byte order mark
  const roots = [], stack = [];
  let parts = null, firstLine = 0;
  const logical = () => {
    if (!parts) return;
    const b = concat(parts); parts = null;
    let s = utf8.decode(b);
    if (s.includes('�')) { try { fatal8.decode(b); } catch { const before = countFffd(s); stats.unreadable += before; stats.unreadableLines++; } }
    if (!s.trim()) return;
    const p = parseLine(s);
    if (!p) { if (stack.length) note('noColon', firstLine); else note('outside', firstLine); return; }
    p.line = firstLine;
    if (p.name === 'BEGIN') {
      const c = { name: p.value.trim().toUpperCase(), line: firstLine, props: [], kids: [] };
      if (stack.length) stack[stack.length - 1].kids.push(c); else roots.push(c);
      stack.push(c); return;
    }
    if (p.name === 'END') {
      const n = p.value.trim().toUpperCase();
      const k = stack.map((c) => c.name).lastIndexOf(n);
      if (k < 0) { note('strayEnd', firstLine); return; }
      while (stack.length > k + 1) note('unclosed', stack.pop().line); // components left open inside it end here
      stack.pop(); return;
    }
    if (!stack.length) { note('outside', firstLine); return; }
    stack[stack.length - 1].props.push(p);
  };
  // physical lines: CR LF, LF, or CR alone
  let lineNo = 0, i = start, ls = start;
  const n = bytes.length;
  while (i <= n) {
    const c = i < n ? bytes[i] : -1;
    if (c !== 0x0a && c !== 0x0d && c !== -1) { i++; continue; }
    if (c === -1 && ls === n) break;
    const b = bytes.subarray(ls, i);
    lineNo++;
    if (b.length && (b[0] === 0x20 || b[0] === 0x09) && parts) parts.push(b.subarray(1)); // a folded line
    else if (b.length) { logical(); parts = [b]; firstLine = lineNo; }
    // an empty line ends nothing: a fold after it still goes on with the line before (blank lines are left out)
    if (c === 0x0d && i + 1 < n && bytes[i + 1] === 0x0a) i++;
    i++; ls = i;
  }
  logical();
  while (stack.length) note('unclosed', stack.pop().line);
  stats.lines = lineNo;
  return { roots, stats };
}

// ---------- values ----------
// TEXT (RFC 5545 3.3.11): \n or \N is a line break; \\ \; \, are the signs. A backslash before anything else is kept.
export const unText = (s) => s.replace(/\\([\\;,nN])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c)).replace(/\r\n?/g, '\n');
// a list of TEXT values (CATEGORIES): split at the commas that are not escaped
export function textList(s) {
  const out = []; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) { cur += c + s[i + 1]; i++; continue; }
    if (c === ',') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(unText).map((x) => x.trim()).filter(Boolean);
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
export const daysIn = (y, m) => (m === 2 ? (((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : 28) : [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]);
// A wall-clock time as a number: the milliseconds Date.UTC gives for it (so adding days never meets a clock change).
export function wall(y, m, d, h = 0, mi = 0, s = 0) { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); t.setUTCHours(h, mi, s, 0); return t.getTime(); }
export function fields(w) { const t = new Date(w); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() }; }
const dayOf = (w) => Math.floor(w / DAY) * DAY;
const wdOf = (w) => new Date(w).getUTCDay();

// DATE (8 digits) or DATE-TIME (8 digits, T, 6 digits, optional Z). Returns { date, wall, utc, tzid } or null.
// A second of 60 (a leap second) is read as 59.
const DT_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/i;
export function parseDT(v, params = {}) {
  const m = DT_RE.exec(String(v).trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
  if (m[4] === undefined) return { date: true, wall: wall(y, mo, d), utc: false, tzid: null };
  const h = +m[4], mi = +m[5], s = Math.min(59, +m[6]);
  if (h > 23 || mi > 59 || +m[6] > 60) return null;
  const utc = !!m[7];
  const tzid = !utc && params.TZID && params.TZID[0] ? params.TZID[0] : null;
  return { date: false, wall: wall(y, mo, d, h, mi, s), utc, tzid };
}
// a property's value as dates (EXDATE and RDATE hold lists; a PERIOD gives its start)
const dateList = (p) => p.value.split(',').map((x) => parseDT(x.split('/')[0], p.params));

// DURATION (3.3.6): [+/-]P then weeks, or days and/or T hours minutes seconds. Days and weeks are kept apart from the
// exact time: a day is a calendar day (the same clock time the next day), hours are exact.
export function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(v).trim());
  if (!m || /T$/i.test(v.trim()) || /^[+-]?P$/i.test(v.trim())) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const days = (+m[2] || 0) * 7 + (+m[3] || 0), secs = (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0);
  if (days * 86400 + secs > 3e11) return null; // more than about 9,500 years: past any date this page writes
  return { days: sign * days, secs: sign * secs };
}
// UTC offset (3.3.14): +HHMM or +HHMMSS, in seconds
export function parseOffset(v) {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(String(v).trim());
  if (!m || +m[3] > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 3600 + +m[3] * 60 + (+m[4] || 0));
}

// ---------- repeat rules (RFC 5545 3.3.10) ----------
// Expanded here: FREQ DAILY, WEEKLY, MONTHLY, YEARLY; INTERVAL, COUNT, UNTIL, BYDAY (with a number before the day
// for MONTHLY and YEARLY: 2MO the second Monday, -1FR the last Friday), BYMONTHDAY (negative counts from the end),
// BYMONTH, BYSETPOS, WKST. A rule with other parts is not expanded (`unsupported` names them).
const NOT_EXPANDED = new Set(['BYYEARDAY', 'BYWEEKNO', 'BYHOUR', 'BYMINUTE', 'BYSECOND', 'RSCALE', 'SKIP']);
export function parseRule(text) {
  const r = { text, freq: null, interval: 1, count: null, until: null, byday: null, bymonthday: null, bymonth: null, bysetpos: null, wkst: 1, unsupported: [], bad: [] };
  const ints = (v, lo, hi, zero) => { const a = v.split(',').map((x) => x.trim()); if (!a.every((x) => /^[+-]?\d+$/.test(x))) return null; const n = a.map(Number); return n.every((x) => Math.abs(x) >= lo && Math.abs(x) <= hi && (zero || x !== 0)) ? n : null; };
  for (const part of String(text).split(';')) {
    if (!part.trim()) continue;
    const eq = part.indexOf('=');
    if (eq < 0) { r.bad.push(part); continue; }
    const k = part.slice(0, eq).trim().toUpperCase(), v = part.slice(eq + 1).trim();
    if (k === 'FREQ') { const f = v.toUpperCase(); if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(f)) r.freq = f; else if (['SECONDLY', 'MINUTELY', 'HOURLY'].includes(f)) { r.freq = f; r.unsupported.push('FREQ=' + f); } else r.bad.push(part); }
    else if (k === 'INTERVAL') { if (/^\d+$/.test(v) && +v >= 1 && +v <= 1000) r.interval = +v; else r.bad.push(part); }
    else if (k === 'COUNT') { if (/^\d+$/.test(v) && +v >= 1) r.count = +v; else r.bad.push(part); }
    else if (k === 'UNTIL') { const u = parseDT(v); if (u) r.until = u; else r.bad.push(part); }
    else if (k === 'BYDAY') {
      const a = v.split(',').map((x) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(x.trim()));
      if (a.every((x) => x && (!x[1] || (Math.abs(+x[1]) >= 1 && Math.abs(+x[1]) <= 53)))) r.byday = a.map((x) => ({ n: x[1] ? +x[1] : 0, wd: WD.indexOf(x[2].toUpperCase()) })); else r.bad.push(part);
    }
    else if (k === 'BYMONTHDAY') { const n = ints(v, 1, 31); if (n) r.bymonthday = n; else r.bad.push(part); }
    else if (k === 'BYMONTH') { const n = ints(v, 1, 12); if (n && n.every((x) => x > 0)) r.bymonth = n; else r.bad.push(part); }
    else if (k === 'BYSETPOS') { const n = ints(v, 1, 366); if (n) r.bysetpos = n; else r.bad.push(part); }
    else if (k === 'WKST') { const w = WD.indexOf(v.toUpperCase()); if (w >= 0) r.wkst = w; else r.bad.push(part); }
    else if (NOT_EXPANDED.has(k)) r.unsupported.push(k);
    else if (!/^X-/.test(k)) r.bad.push(part);
  }
  if (!r.freq) r.bad.push('FREQ');
  return r;
}

// Does day w (a wall time at 00:00) match a BYDAY entry? n counts within the month or, for YEARLY without BYMONTH,
// within the year (from the end when negative).
function bydayHit(w, list, scopeYear) {
  const wd = wdOf(w), f = fields(w);
  let idx, len;
  if (scopeYear) { idx = Math.round((w - wall(f.y, 1, 1)) / DAY); len = Math.round((wall(f.y + 1, 1, 1) - wall(f.y, 1, 1)) / DAY); } else { idx = f.d - 1; len = daysIn(f.y, f.m); }
  const nth = Math.floor(idx / 7) + 1, back = -(Math.floor((len - 1 - idx) / 7) + 1);
  return list.some((b) => b.wd === wd && (b.n === 0 || b.n === nth || b.n === back));
}
const mdayHit = (w, list) => { const f = fields(w), len = daysIn(f.y, f.m); return list.some((x) => x === f.d || x === f.d - len - 1); };

// The candidate days (wall times at 00:00) of period k of a rule that starts on day `day0`, sorted, BYSETPOS applied.
function periodDays(r, day0, k) {
  const f0 = fields(day0);
  let days = [];
  if (r.freq === 'DAILY') {
    const d = day0 + k * r.interval * DAY;
    if ((!r.bymonth || r.bymonth.includes(fields(d).m)) && (!r.bymonthday || mdayHit(d, r.bymonthday)) && (!r.byday || r.byday.some((b) => b.wd === wdOf(d)))) days = [d];
  } else if (r.freq === 'WEEKLY') {
    const ws = day0 - ((wdOf(day0) - r.wkst + 7) % 7) * DAY + k * r.interval * 7 * DAY;
    for (let i = 0; i < 7; i++) {
      const d = ws + i * DAY;
      if (r.byday ? !r.byday.some((b) => b.wd === wdOf(d)) : wdOf(d) !== wdOf(day0)) continue;
      if (r.bymonth && !r.bymonth.includes(fields(d).m)) continue;
      if (r.bymonthday && !mdayHit(d, r.bymonthday)) continue;
      days.push(d);
    }
  } else if (r.freq === 'MONTHLY') {
    const mi = f0.y * 12 + (f0.m - 1) + k * r.interval, y = Math.floor(mi / 12), m = (mi % 12) + 1;
    if (!r.bymonth || r.bymonth.includes(m)) {
      if (!r.bymonthday && !r.byday) { if (f0.d <= daysIn(y, m)) days = [wall(y, m, f0.d)]; } else {
        for (let d = 1; d <= daysIn(y, m); d++) { const w = wall(y, m, d); if ((!r.bymonthday || mdayHit(w, r.bymonthday)) && (!r.byday || bydayHit(w, r.byday, false))) days.push(w); }
      }
    }
  } else if (r.freq === 'YEARLY') {
    const y = f0.y + k * r.interval;
    if (!r.bymonthday && !r.byday) {
      for (const m of r.bymonth || [f0.m]) if (f0.d <= daysIn(y, m)) days.push(wall(y, m, f0.d));
      days.sort((a, b) => a - b);
    } else {
      const months = r.bymonth ? [...new Set(r.bymonth)].sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
      for (const m of months) for (let d = 1; d <= daysIn(y, m); d++) {
        const w = wall(y, m, d);
        if ((!r.bymonthday || mdayHit(w, r.bymonthday)) && (!r.byday || bydayHit(w, r.byday, !r.bymonth))) days.push(w);
      }
    }
  }
  if (r.bysetpos && days.length) {
    const n = days.length, pick = new Set();
    for (const p of r.bysetpos) { const i = p > 0 ? p - 1 : n + p; if (i >= 0 && i < n) pick.add(days[i]); }
    days = [...pick].sort((a, b) => a - b);
  }
  return days;
}

// The starts of a rule as wall times, from `start` (DTSTART, which always counts as the first occurrence, RFC 5545
// 3.8.5.3) until COUNT, UNTIL (afterUntil(w) says when a start is past it) or the wall time `to`.
// Returns { starts, more: starts after `to` (counted up to `countCap`, -1: the rule has no end), periods }.
// The DTSTART counts towards COUNT whether or not the rule itself gives it. A rule that gives no day for 4,000
// periods in a row (BYMONTHDAY=30;BYMONTH=2) or reaches the year 10000 ends there.
const YEAR_END = wall(9999, 12, 31);
export function expandRule(r, start, { afterUntil, to = Infinity, cap = Infinity, countCap = 100000 } = {}) {
  const day0 = dayOf(start), tod = start - day0;
  const starts = [start];
  let n = 1, more = 0, empty = 0;
  const endless = !r.count && !r.until;
  if (r.count === 1 || (afterUntil && afterUntil(start))) return { starts, more: 0 };
  if (start > to) return { starts, more: endless ? -1 : 0 };
  for (let k = 0; ; k++) {
    const days = periodDays(r, day0, k);
    if (!days.length) { if (++empty > 4000) break; continue; }
    empty = 0;
    if (days[0] > YEAR_END) break;
    for (const d of days) {
      const w = d + tod;
      if (w <= start) continue;
      if (afterUntil && afterUntil(w)) return { starts, more };
      if (w > to || starts.length >= cap) {
        if (endless) return { starts, more: -1 };
        more++; n++;
        if ((r.count && n >= r.count) || more >= countCap) return { starts, more };
        continue;
      }
      starts.push(w); n++;
      if (r.count && n >= r.count) return { starts, more };
    }
  }
  return { starts, more };
}

// ---------- time zones ----------
// The browser's (or Node's) time zone data, through Intl: the UTC offset of zone `tz` at instant `utc`, in seconds.
const formatters = new Map();
export function knownZone(tz) {
  if (!tz) return false;
  if (formatters.has(tz)) return !!formatters.get(tz);
  let f = null;
  try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', era: 'short' }); } catch { f = null; }
  formatters.set(tz, f);
  return !!f;
}
export function intlOffset(tz, utc) {
  if (!knownZone(tz)) return null;
  const p = {};
  for (const x of formatters.get(tz).formatToParts(new Date(utc))) p[x.type] = x.value;
  let y = +p.year; if (/^B/.test(p.era || '')) y = 1 - y;
  const w = wall(y, +p.month, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((w - Math.floor(utc / 1000) * 1000) / 1000);
}
// A zone that answers offset(utc) in seconds.
export function intlZone(tz) { return knownZone(tz) ? { kind: 'intl', name: tz, offset: (u) => intlOffset(tz, u) } : null; }

// A VTIMEZONE as a sorted list of instants where the offset changes (RFC 5545 3.6.5): each STANDARD or DAYLIGHT part
// starts at its DTSTART (a wall time in the offset before it, TZOFFSETFROM) and repeats by its RRULE and RDATEs; after
// each change the offset is TZOFFSETTO. Before the first change, the first part's TZOFFSETFROM. null when no part can
// be read.
export function vtimezone(comp, untilYear = 2200) {
  const changes = [];
  let parts = 0;
  for (const k of comp.kids) {
    if (k.name !== 'STANDARD' && k.name !== 'DAYLIGHT') continue;
    const get = (n) => k.props.find((p) => p.name === n);
    const ds = get('DTSTART') && parseDT(get('DTSTART').value), from = get('TZOFFSETFROM') && parseOffset(get('TZOFFSETFROM').value), to = get('TZOFFSETTO') && parseOffset(get('TZOFFSETTO').value);
    if (!ds || ds.date || from == null || to == null) continue;
    parts++;
    const walls = [ds.wall];
    const rr = get('RRULE');
    if (rr) {
      const r = parseRule(rr.value);
      if (!r.bad.length && !r.unsupported.length) {
        const until = r.until ? (r.until.utc ? (w) => w - from * 1000 > r.until.wall : (w) => w > r.until.wall + (r.until.date ? DAY - 1 : 0)) : null;
        walls.push(...expandRule(r, ds.wall, { afterUntil: until, to: wall(untilYear, 1, 1), countCap: 0 }).starts.slice(1));
      }
    }
    for (const p of k.props.filter((x) => x.name === 'RDATE')) for (const d of dateList(p)) if (d) walls.push(d.wall);
    for (const w of walls) changes.push({ utc: w - from * 1000, from, to });
  }
  if (!parts) return null;
  changes.sort((a, b) => a.utc - b.utc);
  const utcs = changes.map((c) => c.utc);
  return {
    kind: 'file', changes,
    offset(u) {
      let lo = 0, hi = utcs.length - 1, at = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (utcs[mid] <= u) { at = mid; lo = mid + 1; } else hi = mid - 1; }
      return at < 0 ? changes[0].from : changes[at].to;
    },
  };
}

// A wall time in a zone -> the UTC instant (RFC 5545 3.3.5): a time that happens twice (clocks going back) is the
// first of the two; a time that does not exist (clocks going forward) is read with the offset before the gap.
// Returns { utc, gap, twice }.
export function toUtc(w, zone) {
  const before = zone.offset(w - DAY), after = zone.offset(w + DAY);
  const ok = [...new Set([before, after])].filter((o) => zone.offset(w - o * 1000) === o);
  if (ok.length === 2) return { utc: w - Math.max(...ok) * 1000, gap: false, twice: true };
  if (ok.length === 1) return { utc: w - ok[0] * 1000, gap: false, twice: false };
  // neither offset of the day before or after: the zone changes twice in two days, or the time is in a gap
  const mid = zone.offset(w);
  if (zone.offset(w - mid * 1000) === mid) return { utc: w - mid * 1000, gap: false, twice: false };
  return { utc: w - before * 1000, gap: true, twice: false };
}
export const toWall = (utc, zone) => utc + zone.offset(utc) * 1000;

// ---------- step 2: a calendar's events ----------
const SKIP_OTHER = new Set(['DTSTAMP', 'SEQUENCE', 'CREATED', 'LAST-MODIFIED', 'PRODID']);
const IN_COLUMNS = new Set(['SUMMARY', 'DTSTART', 'DTEND', 'DURATION', 'LOCATION', 'DESCRIPTION', 'ORGANIZER', 'ATTENDEE', 'STATUS', 'CATEGORIES', 'RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID', 'UID']);
const person = (p) => {
  const addr = unText(p.value.trim()).replace(/^mailto:/i, '');
  const cn = p.params.CN && p.params.CN[0] ? p.params.CN[0] : '';
  return cn && addr ? `${cn} <${addr}>` : cn || addr;
};

// One parsed file (or one file of a ZIP) -> { calendars: [{ name, events, zones }], counts }.
// source: the name shown in the Calendar column when the calendar has no X-WR-CALNAME (the file name, without .ics).
export function readCalendars(scanned, source) {
  const counts = { components: new Map(), alarms: 0, noStart: 0, noStartAt: [], badDates: 0, badDatesAt: [], badDuration: 0, badDurationAt: [], version1: 0, outsideComponents: 0 };
  const calendars = [];
  const fileZones = new Map();
  const count = (name) => counts.components.set(name, (counts.components.get(name) || 0) + 1);
  const noteAt = (k, line) => { counts[k]++; if (counts[k + 'At'].length < 5) counts[k + 'At'].push(line); };
  for (const root of scanned.roots) {
    if (root.name !== 'VCALENDAR') { counts.outsideComponents++; continue; }
    const vp = root.props.find((p) => p.name === 'VERSION');
    if (vp && vp.value.trim() === '1.0') counts.version1++;
    const cn = root.props.find((p) => p.name === 'X-WR-CALNAME');
    const cal = { name: cn && unText(cn.value).trim() ? unText(cn.value).trim() : source, events: [], zones: new Map(), line: root.line, version: vp ? vp.value.trim() : '' };
    for (const k of root.kids) if (k.name === 'VTIMEZONE') {
      const id = k.props.find((p) => p.name === 'TZID');
      if (!id) continue;
      const tz = vtimezone(k);
      const key = id.value.trim();
      if (tz && !cal.zones.has(key)) cal.zones.set(key, tz);
      if (tz && !fileZones.has(key)) fileZones.set(key, tz);
    }
    for (const k of root.kids) {
      if (k.name === 'VTIMEZONE') continue;
      if (k.name !== 'VEVENT') { count(k.name); continue; }
      const ev = { line: k.line, cal, summary: '', location: '', description: '', organizer: '', attendees: [], status: '', categories: [], rrules: [], rdates: [], exdates: [], rdateText: [], exdateText: [], rid: null, range: '', start: null, end: null, duration: null, uid: '', klass: '', other: [] };
      for (const p of k.props) {
        switch (p.name) {
          case 'SUMMARY': if (!ev.summary) ev.summary = unText(p.value); else ev.other.push(`SUMMARY: ${unText(p.value)}`); break;
          case 'LOCATION': if (!ev.location) ev.location = unText(p.value); else ev.other.push(`LOCATION: ${unText(p.value)}`); break;
          case 'DESCRIPTION': if (!ev.description) ev.description = unText(p.value); else ev.other.push(`DESCRIPTION: ${unText(p.value)}`); break;
          case 'STATUS': ev.status = p.value.trim().toUpperCase(); break;
          case 'UID': ev.uid = unText(p.value).trim(); break;
          case 'CLASS': ev.klass = p.value.trim().toUpperCase(); ev.other.push(`CLASS: ${p.value.trim()}`); break;
          case 'CATEGORIES': ev.categories.push(...textList(p.value)); break;
          case 'ORGANIZER': ev.organizer = person(p); break;
          case 'ATTENDEE': { const ps = p.params.PARTSTAT && p.params.PARTSTAT[0] ? ` (${p.params.PARTSTAT[0].toUpperCase()})` : ''; ev.attendees.push(person(p) + ps); break; }
          case 'DTSTART': { const d = parseDT(p.value, p.params); if (d) ev.start = d; else noteAt('badDates', p.line); break; }
          case 'DTEND': { const d = parseDT(p.value, p.params); if (d) ev.end = d; else noteAt('badDates', p.line); break; }
          case 'DURATION': { const d = parseDuration(p.value); if (d) ev.duration = d; else noteAt('badDuration', p.line); break; }
          case 'RRULE': ev.rrules.push(p.value.trim()); break;
          case 'RDATE': { const l = dateList(p); if (l.some((x) => !x)) noteAt('badDates', p.line); ev.rdates.push(...l.filter(Boolean)); ev.rdateText.push(p.value.trim()); break; }
          case 'EXDATE': { const l = dateList(p); if (l.some((x) => !x)) noteAt('badDates', p.line); ev.exdates.push(...l.filter(Boolean)); ev.exdateText.push(p.value.trim()); break; }
          case 'RECURRENCE-ID': { const d = parseDT(p.value, p.params); if (d) ev.rid = d; else noteAt('badDates', p.line); ev.range = p.params.RANGE ? String(p.params.RANGE[0]).toUpperCase() : ''; break; }
          default:
            if (SKIP_OTHER.has(p.name) || IN_COLUMNS.has(p.name)) break;
            ev.other.push(`${p.name}: ${/BASE64|^B$/i.test((p.params.ENCODING || [''])[0]) ? '[binary data, not exported]' : unText(p.value)}`);
        }
      }
      for (const a of k.kids) {
        if (a.name === 'VALARM') {
          counts.alarms++;
          const g = (n) => { const p = a.props.find((x) => x.name === n); return p ? p.value.trim() : ''; };
          ev.other.push(`Alarm: ${[g('TRIGGER'), g('ACTION')].filter(Boolean).join(' ')}`);
        } else count(a.name);
      }
      if (!ev.start) noteAt('noStart', k.line);
      cal.events.push(ev);
    }
    calendars.push(cal);
  }
  for (const c of calendars) c.fileZones = fileZones;
  return { calendars, counts };
}

// ---------- reading files ----------
const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const stem = (n) => String(n).replace(/^.*[\\/]/, '').replace(/\.(ics|ical|ifb|icalendar)$/i, '');
// One chosen file -> its parts: the file itself, or each calendar file of a ZIP (as Google Calendar exports them).
// fflate: needed for a ZIP only. Refuses (IcsError) what holds no calendar.
export async function readFile(file, { fflate } = {}) {
  if (!file.size) throw new IcsError('empty');
  if (file.size > MAX_BYTES) throw new IcsError('big', { limit: MAX_BYTES });
  const bytes = new Uint8Array(await file.arrayBuffer());
  let parts;
  if (isZip(bytes)) {
    if (!fflate) throw new IcsError('engine');
    let files;
    try { files = fflate.unzipSync(bytes, { filter: (f) => /\.(ics|ical|ifb|icalendar)$/i.test(f.name) && !/(^|\/)__MACOSX\//.test(f.name) && !/(^|\/)\._/.test(f.name) }); } catch (e) { throw new IcsError('zip', { detail: String(e && e.message) }); }
    const names = Object.keys(files).filter((n) => files[n].length).sort();
    if (!names.length) throw new IcsError('zipEmpty');
    parts = names.map((n) => ({ name: n, source: stem(n), bytes: files[n] }));
  } else parts = [{ name: file.name, source: stem(file.name), bytes }];
  const out = [];
  for (const p of parts) {
    let b = p.bytes;
    if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) b = new TextEncoder().encode(new TextDecoder(b[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(b));
    const scanned = scan(b);
    const read = readCalendars(scanned, p.source);
    out.push({ name: p.name, source: p.source, scanned, read });
  }
  const cals = out.flatMap((p) => p.read.calendars);
  if (!cals.length) throw new IcsError('notIcs');
  if (cals.every((c) => c.version === '1.0')) throw new IcsError('vcal');
  return { file: file.name, zip: isZip(bytes), parts: out };
}

// ---------- step 3: rows ----------
// The time zone of an event's TZID: the calendar's VTIMEZONE (or another calendar's in the same file), else the
// browser's data for that name; `alt` is the browser's when both exist, to count where they differ.
function zoneFor(cal, tzid) {
  if (!tzid) return { zone: null, alt: null };
  const f = cal.zones.get(tzid) || cal.fileZones.get(tzid) || null;
  const i = intlZone(tzid);
  return f ? { zone: f, alt: i } : { zone: i, alt: null };
}

// settings: { mode: 'occurrences' | 'events', from, to: 'YYYY-MM-DD' (occurrences), target: IANA name | 'asis' }
// Returns { items, notes }: items are { ev, start: wall time in the event's zone, override } in output order.
export function plan(found, settings) {
  const target = settings.target === 'asis' ? null : intlZone(settings.target);
  const notes = { events: 0, repeating: 0, notExpanded: 0, notExpandedWhy: new Map(), badRule: 0, thisAndFuture: 0, unknownZones: new Map(), zoneDiffer: 0, gap: 0, twice: 0, before: 0, after: 0, endless: 0, capped: 0, cancelled: 0, noStart: 0, endBefore: 0, calendars: 0, files: found.length };
  const toDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? wall(+m[1], +m[2], +m[3]) : null; };
  const from = settings.mode === 'occurrences' ? toDay(settings.from) : null, to = settings.mode === 'occurrences' ? toDay(settings.to) : null;
  if (settings.mode === 'occurrences' && (from === null || to === null || to < from)) throw new IcsError('period');
  const items = [];
  for (const f of found) for (const part of f.parts) for (const cal of part.read.calendars) {
    notes.calendars++;
    const byUid = new Map();
    for (const ev of cal.events) if (ev.rid && ev.uid) { if (!byUid.has(ev.uid)) byUid.set(ev.uid, []); byUid.get(ev.uid).push(ev); }
    // the repeating events that place their changed instances (RECURRENCE-ID) themselves; any other changed instance
    // is a row of its own
    const masters = new Set(cal.events.filter((e) => !e.rid && e.uid && e.start && (e.rrules.length || e.rdates.length)).map((e) => e.uid));
    const placed = new Set();
    const put = (o, master) => { if (placed.has(o)) return; placed.add(o); items.push({ ev: o, start: o.start ? o.start.wall : null, override: true, master, window: !!master }); };
    for (const ev of cal.events) {
      notes.events++;
      if (!ev.start) { notes.noStart++; items.push({ ev, start: null, override: !!ev.rid }); continue; }
      const z = ev.start.utc ? null : zoneFor(cal, ev.start.tzid);
      const zone = z ? z.zone : null;
      if (ev.start.tzid && !zone) notes.unknownZones.set(ev.start.tzid, (notes.unknownZones.get(ev.start.tzid) || 0) + 1);
      ev.zone = zone; ev.alt = z ? z.alt : null;
      const repeats = !ev.rid && (ev.rrules.length || ev.rdates.length);
      if (repeats) notes.repeating++;
      if (ev.rid) {
        if (ev.status === 'CANCELLED') notes.cancelled++;
        if (settings.mode === 'events' || !masters.has(ev.uid)) put(ev, null);
        continue; // else placed with its repeating event
      }
      if (settings.mode === 'events' || !repeats) { items.push({ ev, start: ev.start.wall, override: false }); continue; }
      // the rule: one of the expanded kind, else one row
      const rules = ev.rrules.map(parseRule);
      const overrides = byUid.get(ev.uid) || [];
      const thisAndFuture = overrides.some((o) => o.range === 'THISANDFUTURE');
      const why = rules.flatMap((r) => r.unsupported);
      if (rules.some((r) => r.bad.length)) { notes.badRule++; items.push({ ev, start: ev.start.wall, override: false }); for (const o of overrides) put(o, null); continue; }
      if (why.length || thisAndFuture) {
        notes.notExpanded++;
        if (thisAndFuture) { notes.thisAndFuture++; why.push('RANGE=THISANDFUTURE'); }
        for (const w of new Set(why)) notes.notExpandedWhy.set(w, (notes.notExpandedWhy.get(w) || 0) + 1);
        items.push({ ev, start: ev.start.wall, override: false }); for (const o of overrides) put(o, null);
        continue;
      }
      // values in other zones (UTC, another TZID) as wall times of this event's zone; dates as they are
      const local = (d) => {
        if (!d) return null;
        if (ev.start.date || d.date) return d.date ? d.wall : dayOf(d.wall); // a date event: compare days
        if (d.utc) return ev.start.utc ? d.wall : zone ? toWall(d.wall, zone) : d.wall;
        if (d.tzid && d.tzid !== ev.start.tzid) { const dz = zoneFor(cal, d.tzid).zone; if (dz) { const u = toUtc(d.wall, dz).utc; return ev.start.utc ? u : zone ? toWall(u, zone) : d.wall; } }
        return d.wall;
      };
      const lastDay = to === null ? Infinity : to + 2 * DAY; // the period, two days wider (a start moved to the chosen zone can change day)
      const firstDay = from === null ? -Infinity : from - 2 * DAY;
      let all = [ev.start.wall]; // the DTSTART is the first instance, also when only RDATE lines repeat the event
      let more = 0, endless = false;
      for (const r of rules) {
        const u = r.until;
        let afterUntil = null;
        if (u) {
          if (u.date) afterUntil = (w) => dayOf(w) > u.wall;
          else if (u.utc && !ev.start.utc && !ev.start.date) afterUntil = zone ? (w) => toUtc(w, zone).utc > u.wall : (w) => w > u.wall;
          else afterUntil = (w) => w > u.wall;
        }
        const x = expandRule(r, ev.start.wall, { afterUntil, to: lastDay, cap: PER_EVENT * 4 });
        all.push(...x.starts);
        if (x.more === -1) endless = true; else more += x.more;
      }
      for (const d of ev.rdates) { const w = local(d); if (w !== null) all.push(ev.start.date ? dayOf(w) : w); }
      // EXDATE: a date-time removes that start; a date removes every start on that day
      const ex = new Set(), exDays = new Set();
      for (const d of ev.exdates) { const w = local(d); if (w === null) continue; if (d.date && !ev.start.date) exDays.add(w); else ex.add(w); }
      all = [...new Set(all)].filter((w) => !ex.has(w) && !exDays.has(dayOf(w))).sort((a, b) => a - b);
      if (endless) notes.endless++;
      notes.after += more;
      // RECURRENCE-ID: the instance it names is replaced by that VEVENT
      const byStart = new Map();
      for (const o of overrides) { const w = local(o.rid); if (w !== null) byStart.set(w, o); }
      // a changed instance is listed by its own (new) start, so it goes to the period check below wherever it came from
      let listed = 0, capped = false;
      for (const w of all) {
        const o = byStart.get(w);
        if (o) { byStart.delete(w); put(o, ev); continue; }
        if (w < firstDay) { notes.before++; continue; }
        if (w > lastDay) { notes.after++; continue; }
        if (listed >= PER_EVENT) { capped = true; notes.after++; continue; }
        items.push({ ev, start: w, override: false, window: true });
        listed++;
      }
      if (capped) notes.capped++;
      for (const o of overrides) put(o, ev); // changed instances of starts the rule does not give (past the period, or removed)
    }
  }
  // each item's cells: start and end in the chosen zone
  const out = [];
  for (const it of items) {
    const c = cellsOf(it, target, notes);
    if (it.window && c.sortDay !== null && ((from !== null && c.sortDay < from) || (to !== null && c.sortDay > to))) { if (c.sortDay < from) notes.before++; else notes.after++; continue; }
    out.push(c);
  }
  out.sort((a, b) => (a.sortKey === null ? 1 : 0) - (b.sortKey === null ? 1 : 0) || (a.sortKey ?? 0) - (b.sortKey ?? 0));
  return { items: out, notes, target: settings.target };
}

// The values of one row. it.start: the start as a wall time of the event's own zone.
function cellsOf(it, target, notes) {
  const ev = it.ev, master = it.master || ev;
  const r = { ev, override: it.override, master };
  if (it.start === null || !ev.start) { r.allDay = false; r.start = null; r.end = null; r.tz = ''; r.duration = null; r.sortKey = null; r.sortDay = null; return r; }
  const s = ev.start;
  r.allDay = s.date;
  if (s.date) {
    // all-day: no time zone; the last day is DTEND minus one day (DTEND is the day after, RFC 5545 3.6.1)
    let days = 1;
    if (ev.end && ev.end.date) days = Math.round((ev.end.wall - s.wall) / DAY);
    else if (ev.end) days = Math.max(1, Math.ceil((ev.end.wall - s.wall) / DAY));
    else if (ev.duration) days = ev.duration.days + Math.ceil(ev.duration.secs / 86400);
    if (days < 1) { if (ev.end && ev.end.wall < s.wall) notes.endBefore++; days = 1; }
    r.start = { w: it.start, time: false }; r.end = { w: it.start + (days - 1) * DAY, time: false };
    r.tz = ''; r.duration = null; r.sortKey = it.start; r.sortDay = it.start;
    return r;
  }
  // timed: the start instant (null when floating or the zone is not known)
  const zone = s.utc ? null : ev.zone;
  let su = null;
  if (s.utc) su = it.start;
  else if (zone) {
    const t = toUtc(it.start, zone); su = t.utc;
    if (t.gap) notes.gap++; if (t.twice) notes.twice++;
    if (ev.alt && ev.alt !== zone && toUtc(it.start, ev.alt).utc !== su) notes.zoneDiffer++;
  }
  // the end: DURATION (days on the calendar, then exact time), else DTEND (the same length for every occurrence)
  let eu = null, ew = null, mins = null;
  if (ev.duration) {
    const dw = it.start + ev.duration.days * DAY;
    if (s.utc) eu = dw + ev.duration.secs * 1000; else if (zone) eu = toUtc(dw, zone).utc + ev.duration.secs * 1000;
    ew = dw + ev.duration.secs * 1000;
    mins = (ev.duration.days * 86400 + ev.duration.secs) / 60;
  } else if (ev.end) {
    const e = ev.end;
    let e0u = null, s0u = null;
    if (!e.date) {
      if (e.utc) e0u = e.wall; else { const ez = e.tzid ? (e.tzid === s.tzid ? zone : zoneFor(ev.cal, e.tzid).zone) : null; if (ez) e0u = toUtc(e.wall, ez).utc; }
      if (s.utc) s0u = s.wall; else if (zone) s0u = toUtc(s.wall, zone).utc;
    }
    if (e0u !== null && s0u !== null && su !== null) { eu = su + (e0u - s0u); mins = (e0u - s0u) / 60000; ew = it.start + (e.wall - s.wall); }
    else { ew = it.start + (e.wall - s.wall); mins = (e.wall - s.wall) / 60000; }
    if (mins < 0) notes.endBefore++;
  } else { eu = su; ew = it.start; mins = 0; } // no DTEND or DURATION: it ends when it starts (RFC 5545 3.6.1)
  if (eu === null && su !== null) eu = su + (ew - it.start); // the end's own zone is not known: the same clock length
  if (target && su !== null) {
    r.start = { w: toWall(su, target), time: true }; r.end = { w: toWall(eu, target), time: true }; r.tz = target.name;
  } else {
    // as written: the file's clock times (a UTC time stays UTC), or a zone this page cannot read (left as written)
    r.start = { w: it.start, time: true }; r.end = { w: ew, time: true };
    r.tz = s.utc ? 'UTC' : s.tzid || '';
  }
  r.duration = mins === null ? null : Math.round(mins * 100) / 100;
  r.sortKey = su !== null ? su : it.start; r.sortDay = dayOf(r.start.w);
  return r;
}

// ---------- step 4: cells ----------
export const STANDARD = ['Subject', 'Start Date', 'Start Time', 'End Date', 'End Time', 'All Day Event', 'Duration (minutes)', 'Time Zone', 'Location', 'Description', 'Organizer', 'Attendees', 'Attendee count', 'Status', 'Categories', 'Repeat rule', 'Changed occurrence', 'Calendar', 'UID'];
// Google Calendar's CSV import (support.google.com/calendar/answer/37118): these headers, in this order
export const GOOGLE = ['Subject', 'Start Date', 'Start Time', 'End Date', 'End Time', 'All Day Event', 'Description', 'Location', 'Private'];
const isoDate = (w) => { const f = fields(w); return `${pad(f.y, 4)}-${pad(f.m)}-${pad(f.d)}`; };
const isoTime = (w) => { const f = fields(w); return `${pad(f.h)}:${pad(f.mi)}${f.s ? ':' + pad(f.s) : ''}`; };
const usDate = (w) => { const f = fields(w); return `${pad(f.m)}/${pad(f.d)}/${pad(f.y, 4)}`; };
const usTime = (w) => { const f = fields(w); return `${f.h % 12 || 12}:${pad(f.mi)}${f.s ? ':' + pad(f.s) : ''} ${f.h < 12 ? 'AM' : 'PM'}`; };
// A cell: a string, or { date: w } / { time: w } / { num: n } for the typed cells of the .xlsx (text in a CSV).
export function rowCells(r, layout, { other = false } = {}) {
  const ev = r.ev, m = r.master;
  const repeat = m.rrules;
  if (layout === 'google') {
    return [ev.summary, r.start ? usDate(r.start.w) : '', r.start && r.start.time ? usTime(r.start.w) : '', r.end ? usDate(r.end.w) : '', r.end && r.end.time ? usTime(r.end.w) : '', r.start ? (r.allDay ? 'True' : 'False') : '', ev.description, ev.location, ev.klass === 'PRIVATE' || ev.klass === 'CONFIDENTIAL' ? 'True' : 'False'];
  }
  const rule = r.eventsMode ? [...ev.rrules, ...ev.rdateText.map((x) => 'RDATE:' + x), ...ev.exdateText.map((x) => 'EXDATE:' + x)].join('\n') : repeat.join('\n');
  const cells = [ev.summary, r.start ? { date: r.start.w } : '', r.start && r.start.time ? { time: r.start.w } : '', r.end ? { date: r.end.w } : '', r.end && r.end.time ? { time: r.end.w } : '', r.start ? (r.allDay ? 'True' : 'False') : '',
    r.duration === null || r.duration === undefined ? '' : { num: r.duration }, r.tz, ev.location, ev.description, ev.organizer, ev.attendees.join('\n'), ev.attendees.length ? { num: ev.attendees.length } : '', ev.status, ev.categories.join(', '),
    rule, r.override ? 'True' : 'False', ev.cal.name, ev.uid];
  if (other) cells.push(ev.other.join('\n'));
  return cells;
}
// a cell as text (CSV, preview, and the .xlsx with "Dates and times as text")
export const cellText = (c) => (typeof c === 'string' ? c : 'date' in c ? isoDate(c.date) : 'time' in c ? isoTime(c.time) : String(c.num));
export function table(p, { layout = 'standard', other = false, eventsMode = false } = {}) {
  const header = layout === 'google' ? GOOGLE.slice() : [...STANDARD, ...(other ? ['Other'] : [])];
  // Google's import has no status column, so a cancelled event would come in as a live one: those rows are left out
  const items = layout === 'google' ? p.items.filter((r) => r.ev.status !== 'CANCELLED') : p.items;
  const at = (i) => { const r = items[i]; r.eventsMode = eventsMode; return rowCells(r, layout, { other }); };
  return { header, length: items.length, leftOut: p.items.length - items.length, at, *rows() { for (let i = 0; i < items.length; i++) yield at(i); } };
}

// ---------- writing ----------
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
// UTF-8 with a byte order mark, CRLF after each row. Also counts the cells a spreadsheet may read as a formula.
export function csvBlob(t) {
  if (t.length > CSV_ROWS) throw new IcsError('csvRows', { rows: t.length, limit: CSV_ROWS });
  const enc = new TextEncoder(), parts = [new Uint8Array([0xef, 0xbb, 0xbf])];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0;
  for (const r of t.rows()) {
    const s = r.map(cellText);
    for (const v of s) if (v && formulaLike(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// Excel's date number (the 1900 date system): days since December 30, 1899, plus 1 before March 1, 1900 (the system
// counts a February 29, 1900 that did not exist). Dates before 1900 are not Excel dates: null.
export function excelDate(w) {
  const d = Math.floor(w / DAY), f = fields(w);
  if (f.y < 1900 || f.y > 9999) return null;
  const n = d + 25569; // 25569: days from December 30, 1899 to January 1, 1970
  return f.y === 1900 && f.m < 3 ? n - 1 : n;
}
export const excelTime = (w) => { const f = fields(w); return (f.h * 3600 + f.mi * 60 + f.s) / 86400; };

// The .xlsx, written for this page (not Fix CSV for Excel's writer, whose files stay as they are): the same package
// parts, with three more cell styles: 2 a date (yyyy-mm-dd), 3 a time (hh:mm), 4 a time with seconds (hh:mm:ss).
// Style 1 is text (number format 49, "@"); numbers use style 0 (General). Date columns are 11 characters wide so a
// date is not shown as ####. asText: every cell as text (style 1).
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;');
const xText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f￾￿]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
export const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="hh:mm:ss"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
export async function xlsxBlob(t, { fflate, name = '', asText = false, onProgress } = {}) {
  if (!fflate) throw new IcsError('engine');
  if (t.length + 1 > LIMITS.rows) throw new IcsError('rows', { rows: t.length, limit: LIMITS.rows });
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xmlAttr(sheetName(name))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const dateCols = t.header.map((h, i) => (/ Date$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const cols = asText || !dateCols.length ? '' : `<cols>${dateCols.map((i) => `<col min="${i + 1}" max="${i + 1}" width="11" customWidth="1"/>`).join('')}</cols>`;
  let xml = `${XML_HEAD}<worksheet xmlns="${NS}">${cols}<sheetData>`;
  const letters = t.header.map((h, i) => colName(i));
  const str = (ref, v) => `<c r="${ref}" t="inlineStr" s="1"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xText(v)}</t></is></c>`;
  const rowXml = (cells, n) => {
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i], ref = (letters[i] ||= colName(i)) + n;
      if (c === '') continue;
      if (typeof c === 'string' || asText) {
        const v = cellText(c);
        if (v.length > LIMITS.cell) throw new IcsError('cell', { row: n, col: colName(i), limit: LIMITS.cell });
        s += str(ref, v); continue;
      }
      if ('date' in c) { const d = excelDate(c.date); s += d === null ? str(ref, cellText(c)) : `<c r="${ref}" s="2"><v>${d}</v></c>`; }
      else if ('time' in c) s += `<c r="${ref}" s="${fields(c.time).s ? 4 : 3}"><v>${excelTime(c.time)}</v></c>`;
      else s += `<c r="${ref}"><v>${c.num}</v></c>`;
    }
    return s + '</row>';
  };
  xml += rowXml(t.header, 1);
  let n = 1;
  for (const r of t.rows()) {
    xml += rowXml(r, ++n);
    if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; if (onProgress) await onProgress(n, t.length + 1); }
  }
  xml += '</sheetData></worksheet>';
  sheet.push(enc.encode(xml), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- what the page shows before Start ----------
// The earliest start date in the files (as written), for the period's default From. 'YYYY-MM-DD' or ''.
export function earliest(found) {
  let min = Infinity;
  for (const f of found) for (const p of f.parts) for (const c of p.read.calendars) for (const e of c.events) if (e.start && e.start.wall < min) min = e.start.wall;
  return min === Infinity ? '' : isoDate(dayOf(min));
}
export const dayText = isoDate;
// All counts of what the files hold that is not a row (summed over files and calendars).
export function fileCounts(found) {
  const s = { lines: 0, noColon: 0, noColonAt: [], outside: 0, outsideAt: [], strayEnd: 0, strayEndAt: [], unclosed: 0, unclosedAt: [], unreadable: 0, unreadableLines: 0, components: new Map(), alarms: 0, badDates: 0, badDatesAt: [], badDuration: 0, badDurationAt: [], version1: 0, outsideComponents: 0, parts: 0 };
  for (const f of found) for (const p of f.parts) {
    s.parts++;
    const st = p.scanned.stats, c = p.read.counts;
    for (const k of ['lines', 'noColon', 'outside', 'strayEnd', 'unclosed', 'unreadable', 'unreadableLines']) s[k] += st[k];
    for (const k of ['noColonAt', 'outsideAt', 'strayEndAt', 'unclosedAt']) for (const x of st[k]) if (s[k].length < 5) s[k].push(f.parts.length > 1 || found.length > 1 ? `${p.name} ${x}` : x);
    for (const k of ['alarms', 'badDates', 'badDuration', 'version1', 'outsideComponents']) s[k] += c[k];
    for (const k of ['badDatesAt', 'badDurationAt']) for (const x of c[k]) if (s[k].length < 5) s[k].push(f.parts.length > 1 || found.length > 1 ? `${p.name} ${x}` : x);
    for (const [k, v] of c.components) s.components.set(k, (s.components.get(k) || 0) + v);
  }
  return s;
}
