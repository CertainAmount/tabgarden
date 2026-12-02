// Merge & Split ICS: puts the events of several calendar files (.ics, RFC 5545) into one file, or cuts one calendar
// into parts by year, by number of items or by size. The items themselves (VEVENT, VTODO, VJOURNAL, VFREEBUSY and any
// other component of the calendar) are moved as they are, line by line: folded lines stay folded where they were,
// unknown X- fields and alarms stay inside their item, and nothing is decoded and written again. Only three things are
// written new: the calendar's header (BEGIN:VCALENDAR, VERSION, PRODID, CALSCALE, METHOD and the header fields every
// file shares), which time zone definitions (VTIMEZONE) go with the items, and the line ends (CR LF, RFC 5545 3.1).
// Written from RFC 5545 (3.1 content lines, 3.4 the calendar object, 3.6 components, 3.6.5 VTIMEZONE, 3.7.2 METHOD,
// 3.8.4.4 RECURRENCE-ID, 3.8.4.7 UID, 3.8.7.4 SEQUENCE). The values that need reading (dates, parameters, time zone
// rules) are read with the parts of ICS to CSV & Excel's reader (src/icalendar-read.js), which is not changed.
// No DOM here: the worker (src/ics-merge-worker.js) and the Node tests (tests/ics-merge.mjs) both use it.
//
// In three steps:
// 1. readIcs(): bytes -> lines (CR LF, LF or CR; a line that starts with a space or tab goes on with the one before)
//    -> calendars, each with its header lines and its items as byte ranges of the file, plus what each item holds
//    that the next steps need (UID, RECURRENCE-ID, SEQUENCE, LAST-MODIFIED, start, the time zones it names, a
//    fingerprint of its content).
// 2. plan(): which items and time zone definitions go out, in which file: copies left out, newer versions kept,
//    time zone definitions written once, items grouped by UID so a repeating event and its changed dates stay together.
// 3. write(): the bytes of each output file, built from the original bytes of each item.
import { parseLine, parseDT, vtimezone, toUtc, knownZone } from './icalendar-read.js';

export class MergeError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const MAX_BYTES = 256 << 20; // one file: a larger one is refused before it is read
export const MAX_TOTAL = 512 << 20; // all chosen files together
export const MAX_PARTS = 5000; // parts of one split, at most
export const MIN_PART_BYTES = 10000; // the smallest size a part may be asked to stay under
export const PRODID = '-//TabGarden//Merge and Split ICS//EN';
// components that stand directly in the calendar (a BEGIN of one of these inside another item means that item had no END)
const TOP = new Set(['VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY', 'VTIMEZONE', 'VAVAILABILITY']);
// header fields written here, not copied
const OWN_HEADER = new Set(['VERSION', 'PRODID', 'CALSCALE', 'METHOD', 'X-TABGARDEN-NOTE']); // (a note of this page in a file merged before is written anew, not carried)
// METHOD values whose items are merged: none, PUBLISH (a published calendar), REQUEST (an invitation; merged without it)
const MERGED_METHODS = new Set(['', 'PUBLISH', 'REQUEST']);
const NAME_RE = /^([A-Za-z0-9-]+)[;:]/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

const utf8 = new TextDecoder('utf-8');
const fatal8 = new TextDecoder('utf-8', { fatal: true });
const enc = new TextEncoder();
const CRLF = new Uint8Array([13, 10]);
const textOf = (b) => utf8.decode(b);
const badUtf8 = (b, s) => { if (!s.includes('�')) return false; try { fatal8.decode(b); return false; } catch { return true; } };

// two 32-bit FNV-1a hashes of a string (different starting values), for fingerprints; equal fingerprints are always
// checked again on the bytes before an item counts as a copy of another
function hash2(s) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15); }
  return [a >>> 0, b >>> 0];
}

// ---------- step 1: reading one file ----------
// Physical lines of bytes[from, to): calls line(start, end, next) for each, where [start, end) is the line without its
// end and next is where the following line starts. Counts the kinds of line ends.
function eachLine(bytes, from, to, line, ends) {
  let i = from, s = from;
  while (i < to) {
    const c = bytes[i];
    if (c !== 10 && c !== 13) { i++; continue; }
    let next = i + 1;
    if (c === 13 && next < to && bytes[next] === 10) { next++; if (ends) ends.crlf++; } else if (ends) { if (c === 10) ends.lf++; else ends.cr++; }
    line(s, i, next);
    i = s = next;
  }
  if (s < to) { if (ends) ends.none++; line(s, to, to); }
}

// The output length of bytes[from, to) once its lines end in CR LF and empty lines are left out; clean: it is so already.
function outLength(bytes, from, to) {
  let n = 0, clean = true;
  eachLine(bytes, from, to, (s, e, next) => {
    if (e === s) { clean = false; return; }
    n += e - s + 2;
    if (next - e !== 2) clean = false;
  });
  return { n, clean };
}

// One file -> { name, size, encoding, calendars: [{ line, header: [{ name, text, s, e }], method, calscale, version,
// items: [item] }], zip?, stats }. An item: { kind, s, e, line, uid, rid, seq, modified, stamp, start, date, year,
// repeats, tzids, zone (VTIMEZONE: { tzid, tree }), fp (fingerprint), n (output bytes), clean, cal, file }.
// Refuses (MergeError) a file that holds no calendar, an empty one, and the older vCalendar 1.0.
// onProgress(done, total): bytes of this file read so far, about every MiB (the worker passes it on to the page).
// budget: how many bytes may still be read (MAX_TOTAL less what the files before took); a ZIP counts the sizes of its
// calendar files once unpacked, checked before they are unpacked. The result's `took` is what it counted.
export function readIcs(input, name, { fflate, onProgress, budget = MAX_TOTAL } = {}) {
  let bytes = input;
  if (!bytes.length) throw new MergeError('empty', { file: name });
  if (bytes.length > MAX_BYTES) throw new MergeError('big', { file: name, limit: MAX_BYTES });
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) return readZip(bytes, name, fflate, onProgress, budget);
  if (bytes.length > budget) throw new MergeError('total', { file: name, limit: MAX_TOTAL });
  let encoding = 'utf-8';
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    encoding = bytes[0] === 0xff ? 'utf-16le' : 'utf-16be';
    bytes = enc.encode(new TextDecoder(encoding).decode(bytes)); // (the decoder drops the byte order mark)
  }
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { start = 3; if (encoding === 'utf-8') encoding = 'utf-8-bom'; }
  const f = scanCalendars(bytes, start, name, onProgress);
  f.encoding = encoding; f.size = input.length; f.took = input.length;
  if (!f.calendars.length) throw new MergeError('notIcs', { file: name });
  if (f.calendars.every((c) => c.version === '1.0')) throw new MergeError('vcal', { file: name });
  return f;
}

// A ZIP of calendar files (Google Calendar's export of all calendars): each .ics inside is read as its own file,
// named "zip name / entry name". What is not read is counted: entries that are not calendar files by their name (a ZIP
// inside it among them), empty calendar files, and calendar files that were refused (each with its reason).
const ICS_NAME = /\.(ics|ical|ifb|icalendar)$/i, MAC_JUNK = /(^|\/)__MACOSX\/|(^|\/)\._/;
function readZip(bytes, name, fflate, onProgress, budget) {
  if (!fflate) throw new MergeError('engine', { file: name });
  const skipped = { other: 0, otherNames: [], zips: 0, zipNames: [], empty: 0, emptyNames: [], refused: [] };
  // first the list of entries with the sizes they declare, nothing unpacked: the unpacked total must fit the budget
  const listed = [];
  try { fflate.unzipSync(bytes, { filter: (f) => { listed.push({ name: f.name, size: f.originalSize }); return false; } }); } catch (e) { throw new MergeError('zip', { file: name, detail: String(e && e.message) }); }
  const want = new Set();
  let declared = 0;
  for (const f of listed) {
    if (/\/$/.test(f.name) || MAC_JUNK.test(f.name)) continue; // folders and the Finder's extra files
    if (!ICS_NAME.test(f.name)) {
      if (/\.zip$/i.test(f.name)) { skipped.zips++; if (skipped.zipNames.length < 5) skipped.zipNames.push(f.name); }
      else { skipped.other++; if (skipped.otherNames.length < 5) skipped.otherNames.push(f.name); }
      continue;
    }
    if (f.size > MAX_BYTES) { skipped.refused.push({ entry: f.name, code: 'big', limit: MAX_BYTES }); continue; }
    want.add(f.name); declared += f.size;
  }
  if (declared > budget) throw new MergeError('zipTotal', { file: name, limit: MAX_TOTAL, bytes: declared });
  let files;
  try { files = fflate.unzipSync(bytes, { filter: (f) => want.has(f.name) }); } catch (e) { throw new MergeError('zip', { file: name, detail: String(e && e.message) }); }
  // (a ZIP may declare less than it holds: the unpacked sizes count too)
  const took = Object.values(files).reduce((k, b) => k + b.length, 0);
  if (took > budget) throw new MergeError('zipTotal', { file: name, limit: MAX_TOTAL, bytes: took });
  const names = Object.keys(files).sort();
  for (const n of names) if (!files[n].length) { skipped.empty++; if (skipped.emptyNames.length < 5) skipped.emptyNames.push(n); }
  const full = names.filter((n) => files[n].length);
  if (!full.length && !skipped.refused.length) throw new MergeError('zipEmpty', { file: name });
  const parts = [];
  let before = 0;
  for (const n of full) {
    const b0 = before; before += files[n].length;
    try { parts.push(readIcs(files[n], `${name} / ${n}`, { onProgress: onProgress && ((d) => onProgress(b0 + d, took)) })); } catch (e) { if (e instanceof MergeError) skipped.refused.push({ entry: n, code: e.code, limit: e.info.limit || 0 }); else throw e; }
  }
  if (!parts.length) throw new MergeError(skipped.refused.length ? 'zipNothing' : 'zipEmpty', { file: name, reasons: skipped.refused });
  return { zip: true, name, size: bytes.length, took, parts, skipped };
}

function newStats() {
  return { lines: 0, ends: { crlf: 0, lf: 0, cr: 0, none: 0 }, blank: 0, outside: 0, outsideAt: [], strayEnd: 0, strayEndAt: [], unclosed: 0, unclosedAt: [], nestedOpen: 0, nestedOpenAt: [], noCalEnd: 0, otherRoots: new Map(), badLines: 0, badLinesAt: [], noColon: 0, noColonAt: [], controls: 0, controlsAt: [] };
}
const noteAt = (st, k, line) => { st[k]++; const a = st[k + 'At']; if (a.length < 5) a.push(line); };

function scanCalendars(bytes, from, name, onProgress) {
  const st = newStats(), calendars = [];
  const file = { name, calendars, stats: st, bytes };
  let cal = null, item = null, foreign = null; // foreign: a component outside any calendar (BEGIN:VCARD …), left out
  const R = new ItemReader();
  // the logical line being read: its first physical line [lStart, p1) and, when folded, its bytes so far in `joined`
  // (jn of them, grown by doubling: a line folded millions of times costs about twice its bytes, not a list of pieces)
  let lineNo = 0, lStart = -1, lEnd = -1, lLine = 0, p1 = -1, joined = null, jn = 0;
  const fold = (s, e) => {
    if (!joined) { joined = new Uint8Array(Math.max(256, 2 * (p1 - lStart + e - s))); joined.set(bytes.subarray(lStart, p1)); jn = p1 - lStart; }
    if (jn + e - s > joined.length) { const g = new Uint8Array(Math.max(2 * joined.length, jn + e - s)); g.set(joined.subarray(0, jn)); joined = g; }
    joined.set(bytes.subarray(s, e), jn); jn += e - s;
  };
  const closeItem = (endAt) => {
    item.e = endAt;
    if (item.patch) { let n = 0; emitItem(bytes, item, (b) => { n += b.length; }); item.n = n; item.clean = false; } else { const o = outLength(bytes, item.s, item.e); item.n = o.n; item.clean = o.clean; }
    R.finish();
    cal.items.push(item); item = null;
  };
  const dropItem = () => { noteAt(st, 'unclosed', item.line); item = null; R.it = null; };
  const closeCal = () => { if (item) dropItem(); calendars.push(cal); cal = null; };
  const logical = () => {
    if (lStart < 0) return;
    const b = joined === null ? bytes.subarray(lStart, p1) : joined.subarray(0, jn);
    const s = textOf(b), at = lLine, ls = lStart, le = lEnd;
    lStart = -1; joined = null;
    const bad = badUtf8(b, s);
    if (bad) { noteAt(st, 'badLines', at); if (item) patchOf(item).replace.set(ls, refold(enc.encode(s))); }
    if (CONTROL.test(s)) noteAt(st, 'controls', at); // NUL and other control characters (not tab): copied, but said
    const nm = nameOf(s), m = nm !== '';
    if (nm === 'BEGIN' || nm === 'END') {
      const v = s.slice(s.indexOf(':') + 1).trim().toUpperCase();
      if (nm === 'BEGIN') {
        if (foreign) { foreign.depth++; return; }
        if (item) {
          if (!TOP.has(v) && v !== 'VCALENDAR') { R.push(v); R.line(s, nm, R.stack.length); return; }
          dropItem(); // a new item (or calendar) starts: the open one had no END
        }
        if (v === 'VCALENDAR') {
          if (cal) { st.noCalEnd++; closeCal(); }
          cal = { line: at, header: [], items: [], method: '', calscale: '', version: '', file };
          return;
        }
        if (!cal) { foreign = { name: v, depth: 1 }; st.otherRoots.set(v, (st.otherRoots.get(v) || 0) + 1); return; }
        item = R.begin(newItem(v, ls, at, cal, file));
        return;
      }
      // END
      if (foreign) { if (--foreign.depth === 0) foreign = null; return; }
      if (item) {
        const k = R.open(v) ? R.stack.lastIndexOf(v) : -1; // (looked for only when a part of that name is open)
        // a part inside the item (an alarm) that this END passes was never ended: its END lines are written before this one
        if (k >= 0 && R.stack.length - 1 > k) { noteAt(st, 'nestedOpen', at); patchOf(item).insert.set(ls, R.stack.slice(k + 1).reverse()); }
        if (k === 0) { closeItem(le); return; }
        if (k > 0) { R.cut(k); R.line(s, nm, k + 1); return; }
        if (v !== 'VCALENDAR') { noteAt(st, 'strayEnd', at); patchOf(item).skip.add(ls); R.line(s, nm, R.stack.length); return; } // an END that ends nothing in the item: left out
        dropItem();
      }
      if (cal && v === 'VCALENDAR') { closeCal(); return; }
      noteAt(st, 'strayEnd', at);
      return;
    }
    if (foreign) return;
    if (item) { if (!m) noteAt(st, 'noColon', at); R.line(s, nm, R.stack.length); return; }
    if (cal) {
      if (!m) { noteAt(st, 'noColon', at); return; }
      const v = s.slice(s.indexOf(':') + 1).trim();
      cal.header.push({ name: nm, text: s, s: ls, e: le, fixed: bad ? refold(enc.encode(s)) : null });
      if (nm === 'METHOD') cal.method = v.toUpperCase();
      else if (nm === 'CALSCALE') cal.calscale = v.toUpperCase();
      else if (nm === 'VERSION') cal.version = v;
      return;
    }
    noteAt(st, 'outside', at);
  };
  let told = 0;
  eachLine(bytes, from, bytes.length, (s, e, next) => {
    lineNo++;
    if (onProgress && s - told >= 1 << 20) { told = s; onProgress(s, bytes.length); }
    if (e === s) { st.blank++; return; }
    if ((bytes[s] === 0x20 || bytes[s] === 0x09) && lStart >= 0) { fold(s + 1, e); lEnd = next; return; } // folded
    logical();
    lStart = s; p1 = e; lEnd = next; lLine = lineNo;
  }, st.ends);
  logical();
  if (item) dropItem();
  if (cal) { st.noCalEnd++; closeCal(); }
  st.lines = lineNo;
  if (onProgress) onProgress(bytes.length, bytes.length);
  return file;
}
// what an item needs besides its bytes: lines left out (an END that ends nothing), END lines written before a line (a
// part never ended), lines written again (bytes that are not UTF-8, as U+FFFD), each keyed by where the line starts
const patchOf = (it) => (it.patch ||= { skip: new Set(), insert: new Map(), replace: new Map() });
// a line written again: CR LF after every 75 bytes at most (RFC 5545 3.1), never inside a UTF-8 letter
const SP = new Uint8Array([32]);
export function refold(b) {
  const out = [];
  for (let i = 0, first = true; first || i < b.length; first = false) {
    let j = Math.min(b.length, i + (first ? 75 : 74));
    if (j < b.length) while (j > i + 1 && (b[j] & 0xc0) === 0x80) j--;
    if (!first) out.push(SP);
    out.push(b.subarray(i, j), CRLF);
    i = j;
  }
  return concatBytes(out);
}
// The output bytes of an item, given to put(): its lines with CR LF, empty lines left out, and its patch applied
function emitItem(bytes, it, put) {
  if (!it.patch) {
    if (it.clean) { put(bytes.subarray(it.s, it.e)); return; }
    eachLine(bytes, it.s, it.e, (s, e) => { if (e > s) { put(bytes.subarray(s, e)); put(CRLF); } });
    return;
  }
  const P = it.patch;
  let ls = -1, phys = null;
  const flush = () => {
    if (!phys) return;
    const ins = P.insert.get(ls);
    if (ins) for (const name of ins) put(ascii(`END:${name}\r\n`));
    if (!P.skip.has(ls)) { const r = P.replace.get(ls); if (r) put(r); else for (const [a, b] of phys) { put(bytes.subarray(a, b)); put(CRLF); } }
    phys = null;
  };
  eachLine(bytes, it.s, it.e, (s, e) => { if (e === s) return; if ((bytes[s] === 0x20 || bytes[s] === 0x09) && phys) phys.push([s, e]); else { flush(); ls = s; phys = [[s, e]]; } });
  flush();
}
// the name of a content line, upper case: letters, digits and - up to the first ; or : ('' when there is none)
function nameOf(s) {
  let i = 0;
  for (; i < s.length; i++) { const c = s.charCodeAt(i); if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45)) break; }
  if (i === 0 || i >= s.length) return '';
  const c = s.charCodeAt(i);
  if (c !== 58 && c !== 59) return '';
  const n = s.slice(0, i);
  return /[a-z]/.test(n) ? n.toUpperCase() : n;
}
function joinPieces(bytes, pieces) {
  let n = 0; for (const [a, b] of pieces) n += b - a;
  const u = new Uint8Array(n); let o = 0;
  for (const [a, b] of pieces) { u.set(bytes.subarray(a, b), o); o += b - a; }
  return u;
}

// An item: its place in the file and what the plan needs of it. One shape for every item (no field added later).
function newItem(kind, s, line, cal, file) {
  return { kind, s, e: s, line, cal, file, patch: null, uid: '', rid: '', seq: 0, modified: '', stamp: '', start: null, date: '', year: null, repeats: false, tzids: null, fp: '', n: 0, clean: true, zone: null, fi: -1, drop: false };
}
// the value of a content line: after the name when the line has no parameters, else through parseLine (a quoted
// parameter may hold a colon)
const valueOf = (text, nm) => { if (text.charCodeAt(nm.length) === 58) return text.slice(nm.length + 1); const p = parseLine(text); return p ? p.value : ''; };
// Reads the lines of the one item open at a time (lines after its BEGIN; depth 1: its own fields, deeper: a part
// inside it, such as VALARM). The fingerprint: the item's own lines as a multiset (their order means nothing), DTSTAMP
// left out (the time of the export, different in two exports of the same calendar); each part inside as its lines in order.
class ItemReader {
  begin(it) {
    this.it = it; this.stack = [it.kind]; this.names = new Map([[it.kind, 1]]); this.a = 0; this.b = 0; this.x = 0; this.count = 0; this.sub = null; this.tz = null;
    this.zone = it.kind === 'VTIMEZONE' ? { name: 'VTIMEZONE', props: [], kids: [], tzid: '' } : null; this.zstack = this.zone ? [this.zone] : null;
    return it;
  }
  // the open parts of the item by name, so an END that ends nothing costs no scan of the stack
  push(v) { this.stack.push(v); this.names.set(v, (this.names.get(v) || 0) + 1); }
  open(v) { return (this.names.get(v) || 0) > 0; }
  cut(k) { for (let i = k; i < this.stack.length; i++) this.names.set(this.stack[i], this.names.get(this.stack[i]) - 1); this.stack.length = k; }
  add(h) { this.a = (this.a + h[0]) >>> 0; this.b = (this.b + h[1]) >>> 0; this.x = (this.x ^ Math.imul(h[0], 31) ^ h[1]) >>> 0; this.count++; }
  line(text, nm, depth) {
    const it = this.it;
    if (depth >= 2) {
      this.sub = this.sub === null ? text : this.sub + '\n' + text;
      if (nm === 'END' && depth === 2) { this.add(hash2(this.sub)); this.sub = null; }
    } else {
      if (this.sub !== null) { this.add(hash2(this.sub)); this.sub = null; }
      if (nm !== 'DTSTAMP') this.add(hash2(text));
    }
    if (this.zone) { // the time zone definition, as the tree vtimezone() reads
      const zs = this.zstack;
      if (nm === 'BEGIN') { const k = { name: text.slice(text.indexOf(':') + 1).trim().toUpperCase(), props: [], kids: [] }; zs[zs.length - 1].kids.push(k); zs.push(k); }
      else if (nm === 'END') { if (zs.length > 1) zs.pop(); }
      else { const p = parseLine(text); if (p) zs[zs.length - 1].props.push(p); }
    }
    if (!nm) return;
    // the time zones the item names, at any depth (an alarm's absolute TRIGGER can name one)
    if (text.charCodeAt(nm.length) === 59 && /TZID/i.test(text)) {
      const p = parseLine(text);
      if (p && p.params.TZID && p.params.TZID[0]) (this.tz ||= new Set()).add(p.params.TZID[0]);
    }
    if (depth !== 1) return;
    switch (nm) {
      case 'UID': if (!it.uid) it.uid = valueOf(text, nm).trim(); break;
      case 'RECURRENCE-ID': { const p = parseLine(text); if (p) it.rid = `${(p.params.TZID || [''])[0]}|${p.value.trim().toUpperCase()}|${(p.params.RANGE || [''])[0].toUpperCase()}`; break; }
      case 'SEQUENCE': { const v = valueOf(text, nm).trim(); if (/^\d{1,9}$/.test(v)) it.seq = +v; break; }
      case 'LAST-MODIFIED': it.modified = valueOf(text, nm).trim().toUpperCase(); break;
      case 'DTSTAMP': it.stamp = valueOf(text, nm).trim().toUpperCase(); break;
      case 'DTSTART': case 'DUE': {
        if (nm === 'DUE' && it.start) break; // a to-do without DTSTART is placed by its DUE
        const p = parseLine(text), d = p && parseDT(p.value, p.params);
        if (d) it.start = d;
        break;
      }
      case 'RRULE': case 'RDATE': it.repeats = true; break;
      case 'TZID': if (this.zone && !this.zone.tzid) this.zone.tzid = valueOf(text, nm).trim(); break;
      default: break;
    }
  }
  finish() {
    const it = this.it;
    if (this.sub !== null) { this.add(hash2(this.sub)); this.sub = null; }
    it.fp = `${this.a}.${this.b}.${this.x}.${this.count}`;
    if (this.zone) it.zone = { tzid: this.zone.tzid, tree: this.zone };
    if (this.tz) it.tzids = [...this.tz];
    if (it.start) { const t = new Date(it.start.wall); it.year = t.getUTCFullYear(); it.date = t.toISOString().slice(0, 10); }
    this.it = null; this.zone = null; this.zstack = null; this.tz = null;
  }
}

// The files a chosen file stands for (a ZIP: each calendar file in it)
export const partsOf = (f) => (f.zip ? f.parts : [f]);

// ---------- comparing two items or two time zone definitions on their bytes ----------
// The item as the fingerprint sees it: its own lines (DTSTAMP left out) sorted, then its inner parts sorted
function contentOf(it, dec = textOf) {
  const bytes = it.file.bytes, own = [], subs = [];
  let depth = 0, cur = null, lines = [];
  // unfolded lines of the item
  let pieces = null;
  const flush = () => { if (pieces) { lines.push(dec(pieces.length === 1 ? bytes.subarray(pieces[0][0], pieces[0][1]) : joinPieces(bytes, pieces))); pieces = null; } };
  eachLine(bytes, it.s, it.e, (s, e) => { if (e === s) return; if ((bytes[s] === 0x20 || bytes[s] === 0x09) && pieces) pieces.push([s + 1, e]); else { flush(); pieces = [[s, e]]; } });
  flush();
  for (const t of lines.slice(1, -1)) {
    const m = NAME_RE.exec(t), nm = m ? m[1].toUpperCase() : '';
    if (nm === 'BEGIN') { depth++; cur = cur === null ? t : cur + '\n' + t; continue; }
    if (depth > 0) { cur += '\n' + t; if (nm === 'END') { depth--; if (!depth) { subs.push(cur); cur = null; } } continue; }
    if (nm !== 'DTSTAMP') own.push(t);
  }
  if (cur !== null) subs.push(cur);
  return own.sort().join('\n') + '\n\n' + subs.sort().join('\n\n');
}
// the same item once the lines are unfolded (the replacement character of an unreadable byte would make two different
// bytes look the same, so then the bytes themselves are compared, one character per byte)
function sameItem(a, b) {
  if (a.kind !== b.kind || a.fp !== b.fp) return false;
  const x = contentOf(a), y = contentOf(b);
  if (x !== y) return false;
  if (!x.includes('\uFFFD')) return true;
  return contentOf(a, latin1) === contentOf(b, latin1);
}
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
// the text of a time zone definition without its LAST-MODIFIED and TZURL lines, for "the same definition"
const zoneText = (it) => contentOf(it).split('\n').filter((l) => !/^(LAST-MODIFIED|TZURL)[;:]/i.test(l)).join('\n');

// Where two zones give different UTC offsets: a sorted list of [from, to) instants (ms), to = Infinity at the end.
function zoneDiff(z1, z2) {
  if (!z1 || !z2) return null;
  const pts = [...new Set([...z1.changes.map((c) => c.utc), ...z2.changes.map((c) => c.utc)])].sort((p, q) => p - q);
  const out = [];
  const probe = [pts.length ? pts[0] - 1 : 0, ...pts];
  for (let i = 0; i < probe.length; i++) {
    const t = probe[i];
    if (z1.offset(t) !== z2.offset(t)) {
      const from = i === 0 ? -Infinity : t, to = i + 1 < probe.length ? probe[i + 1] : Infinity;
      if (out.length && out[out.length - 1][1] === from) out[out.length - 1][1] = to; else out.push([from, to]);
    }
  }
  return out;
}
const inside = (ranges, t) => ranges.some(([a, b]) => t >= a && t < b);

// The explicit date-times of an item that name time zone tzid, as wall times (DTSTART, DTEND, DUE, RECURRENCE-ID,
// RDATE, EXDATE), read again from its bytes.
function timesIn(it, tzid) {
  const bytes = it.file.bytes, out = [];
  let pieces = null, depth = 0;
  const flush = () => {
    if (!pieces) return;
    const t = textOf(pieces.length === 1 ? bytes.subarray(pieces[0][0], pieces[0][1]) : joinPieces(bytes, pieces)); pieces = null;
    const m = NAME_RE.exec(t), nm = m ? m[1].toUpperCase() : '';
    if (nm === 'BEGIN') { depth++; return; } if (nm === 'END') { depth--; return; }
    if (depth !== 1 || !['DTSTART', 'DTEND', 'DUE', 'RECURRENCE-ID', 'RDATE', 'EXDATE'].includes(nm)) return;
    const p = parseLine(t);
    if (!p || !p.params.TZID || p.params.TZID[0] !== tzid) return;
    for (const v of p.value.split(',')) { const d = parseDT(v.split('/')[0], p.params); if (d && !d.date) out.push(d.wall); }
  };
  eachLine(bytes, it.s, it.e, (s, e) => { if (e === s) return; if ((bytes[s] === 0x20 || bytes[s] === 0x09) && pieces) pieces.push([s + 1, e]); else { flush(); pieces = [[s, e]]; } });
  flush();
  return out;
}

// ---------- step 2: the plan ----------
// files: readIcs() results in the order chosen. settings: { dup: 'exact' | 'newest', split: null | { by: 'year' |
// 'count' | 'size', count, bytes }, stem }. Returns { header, zones, items, parts, notes, perFile } (no bytes yet).
// onProgress(done, total): items compared so far, about every 20,000
export function plan(files, settings = {}, { onProgress } = {}) {
  const dup = settings.dup === 'newest' ? 'newest' : 'exact';
  const stem = settings.stem || (settings.names ? stemFor(settings.names, !!settings.split) : 'calendar');
  const sources = files.flatMap(partsOf);
  const notes = { methodDropped: [], methodLeftOut: [], calscaleLeftOut: [], headerDropped: new Map(), wrTimezones: new Set(), zonesSame: 0, zoneConflicts: [], zonesUnread: [], zonesNoId: [], borrowed: new Map(), undefinedZones: new Map(), unusedZones: 0, copies: 0, replaced: 0, sameIdKept: 0, sameIdKeptFiles: new Set(), tiesKept: 0, bigGroups: 0, overSize: [], repeatingInYear: 0, movedWithSeries: 0, items: 0, events: 0, zips: [] };
  for (const f of files) if (f.zip) notes.zips.push({ file: f.name, skipped: f.skipped });
  const perFile = sources.map((f) => ({ name: f.name, kinds: new Map(), items: 0, events: 0, zones: 0, copies: 0, replaced: 0, leftOut: 0, method: [...new Set(f.calendars.map((c) => c.method).filter(Boolean))].join(', '), encoding: f.encoding, stats: f.stats }));
  // calendars that are merged: METHOD none, PUBLISH or REQUEST, CALSCALE none or GREGORIAN, not vCalendar 1.0
  const cals = [];
  sources.forEach((f, fi) => {
    for (const c of f.calendars) {
      const pf = perFile[fi];
      const items = c.items.filter((x) => x.kind !== 'VTIMEZONE').length;
      if (c.version === '1.0') { pf.leftOut += items; continue; }
      if (c.calscale && c.calscale !== 'GREGORIAN') { notes.calscaleLeftOut.push({ file: f.name, calscale: c.calscale, n: items }); pf.leftOut += items; continue; }
      if (!MERGED_METHODS.has(c.method)) { notes.methodLeftOut.push({ file: f.name, method: c.method, n: items }); pf.leftOut += items; continue; }
      cals.push({ c, fi });
    }
  });
  // ---- the header: METHOD:PUBLISH only when every merged calendar has it; other fields only when every calendar has the same line
  const methods = cals.map((x) => x.c.method);
  const publish = cals.length > 0 && methods.every((m) => m === 'PUBLISH');
  for (const { c, fi } of cals) if (c.method === 'REQUEST' || (!publish && c.method === 'PUBLISH' && methods.some((m) => m !== 'PUBLISH'))) notes.methodDropped.push({ file: sources[fi].name, method: c.method, n: c.items.filter((x) => x.kind !== 'VTIMEZONE').length });
  const keptHeader = [];
  if (cals.length) {
    const first = cals[0].c, rest = cals.slice(1).map((x) => new Set(x.c.header.map((h) => h.text)));
    for (const h of first.header) {
      if (OWN_HEADER.has(h.name)) continue;
      if (rest.every((r) => r.has(h.text))) keptHeader.push({ h, file: first.file });
    }
    const kept = new Set(keptHeader.map((k) => k.h.text));
    for (const { c } of cals) for (const h of c.header) if (!OWN_HEADER.has(h.name) && !kept.has(h.text)) notes.headerDropped.set(h.name, (notes.headerDropped.get(h.name) || 0) + 1);
    for (const { c } of cals) for (const h of c.header) if (h.name === 'X-WR-TIMEZONE') notes.wrTimezones.add(h.text.slice(h.text.indexOf(':') + 1).trim());
  }
  const header = { publish, lines: keptHeader };
  // ---- time zone definitions: one per TZID, the first file's when two differ (RFC 5545 3.6.5: one VTIMEZONE for each TZID)
  const zones = new Map(); // tzid -> { it, fi, tz (vtimezone), text }
  const ownZones = sources.map(() => new Map()); // per file: tzid -> its own definition
  const conflicts = new Map(); // `${tzid}\0${fi}` -> { tzid, keptFile, file, kept, own, diff }
  for (const { c, fi } of cals) for (const it of c.items) {
    if (it.kind !== 'VTIMEZONE') continue;
    perFile[fi].zones++;
    const tzid = it.zone.tzid;
    if (!tzid) { notes.zonesNoId.push({ file: sources[fi].name, line: it.line }); continue; }
    const tz = vtimezone(it.zone.tree);
    // a definition without a readable STANDARD or DAYLIGHT part (RFC 5545 3.6.5: it MUST have one) is left out: a strict
    // reader refuses the whole file for it, the other files' events with it
    if (!tz) { notes.zonesUnread.push({ file: sources[fi].name, tzid }); continue; }
    if (!ownZones[fi].has(tzid)) ownZones[fi].set(tzid, { it, tz });
    const k = zones.get(tzid);
    if (!k) { zones.set(tzid, { it, fi, tz, text: zoneText(it) }); continue; }
    if (k.text === zoneText(it)) { notes.zonesSame++; continue; }
    const diff = zoneDiff(k.tz, tz);
    conflicts.set(`${tzid}\0${fi}`, { tzid, keptFile: sources[k.fi].name, file: sources[fi].name, fi, kept: k.tz, own: tz, diff, events: 0, moved: 0 });
  }
  // ---- items: copies left out; with dup 'newest', only the newest version of each UID and RECURRENCE-ID
  const items = [];
  const seen = new Map(); // kind|uid|rid|fp -> items kept with that key (compared on bytes)
  const total = cals.reduce((k, { c }) => k + c.items.length, 0); let done = 0;
  for (const { c, fi } of cals) for (const it of c.items) {
    if (onProgress && ++done % 20000 === 0) onProgress(done, total);
    if (it.kind === 'VTIMEZONE') continue;
    const pf = perFile[fi];
    pf.items++; pf.kinds.set(it.kind, (pf.kinds.get(it.kind) || 0) + 1); if (it.kind === 'VEVENT') pf.events++;
    const key = `${it.kind}\0${it.uid}\0${it.rid}\0${it.fp}`;
    const same = seen.get(key);
    if (same && same.some((o) => sameItem(o, it))) { pf.copies++; notes.copies++; continue; }
    if (same) same.push(it); else seen.set(key, [it]);
    it.fi = fi; it.drop = false;
    items.push(it);
  }
  // the same UID and RECURRENCE-ID, different content
  const byId = new Map();
  for (const it of items) if (it.uid) { const k = `${it.kind}\0${it.uid}\0${it.rid}`; if (!byId.has(k)) byId.set(k, []); byId.get(k).push(it); }
  for (const group of byId.values()) {
    if (group.length < 2) continue;
    if (dup === 'exact') { notes.sameIdKept += group.length; for (const g of group) notes.sameIdKeptFiles.add(sources[g.fi].name); continue; }
    // newest: the highest SEQUENCE, then the latest LAST-MODIFIED, then the latest DTSTAMP (UTC times compare as text)
    const utcOk = (v) => /^\d{8}T\d{6}Z$/.test(v);
    const cmp = (p, q) => (p.seq - q.seq) || ((utcOk(p.modified) && utcOk(q.modified)) ? (p.modified < q.modified ? -1 : p.modified > q.modified ? 1 : 0) : 0) || ((utcOk(p.stamp) && utcOk(q.stamp)) ? (p.stamp < q.stamp ? -1 : p.stamp > q.stamp ? 1 : 0) : 0);
    let best = [group[0]];
    for (const g of group.slice(1)) { const d = cmp(g, best[0]); if (d > 0) best = [g]; else if (d === 0) best.push(g); }
    if (best.length > 1) { notes.tiesKept += best.length; for (const g of best) notes.sameIdKeptFiles.add(sources[g.fi].name); }
    const keep = new Set(best);
    for (const g of group) if (!keep.has(g)) { g.drop = true; perFile[g.fi].replaced++; notes.replaced++; }
  }
  const kept = items.filter((x) => !x.drop);
  // ---- the zones the kept items name: borrowed from another file, defined nowhere, or defined differently in their own file
  const refs = new Map(); // tzid -> number of kept items naming it
  for (const it of kept) {
    notes.items++; if (it.kind === 'VEVENT') notes.events++;
    if (!it.tzids) continue;
    for (const tzid of it.tzids) {
      refs.set(tzid, (refs.get(tzid) || 0) + 1);
      const own = ownZones[it.fi].get(tzid), k = zones.get(tzid);
      if (!k) { const u = notes.undefinedZones.get(tzid) || { n: 0, known: knownZone(tzid) }; u.n++; notes.undefinedZones.set(tzid, u); continue; }
      if (!own) { const key = `${tzid}\0${sources[k.fi].name}`; notes.borrowed.set(key, { tzid, from: sources[k.fi].name, n: ((notes.borrowed.get(key) || {}).n || 0) + 1 }); continue; }
      const cf = conflicts.get(`${tzid}\0${it.fi}`);
      if (!cf) continue;
      cf.events++;
      // moved: an explicit time of the item reads as another UTC instant under the kept rules; a repeating item counts
      // when the two definitions differ anywhere after its start
      let moved = false;
      if (!cf.kept || !cf.own) moved = true;
      else {
        for (const w of timesIn(it, tzid)) if (toUtc(w, cf.kept).utc !== toUtc(w, cf.own).utc) { moved = true; break; }
        if (!moved && it.repeats && it.start && !it.start.date && cf.diff.length) { const u = toUtc(it.start.wall, cf.own).utc; moved = cf.diff.some(([, b]) => b > u); }
      }
      if (moved) cf.moved++;
    }
  }
  notes.zoneConflicts = [...conflicts.values()];
  // ---- parts, each with the time zone definitions its items name (and the one X-WR-TIMEZONE names); a definition no
  // item names is left out and counted
  const groups = groupsOf(kept);
  const wr = keptHeader.find((k) => k.h.name === 'X-WR-TIMEZONE');
  const wrZone = wr ? (parseLine(wr.h.text) || { value: '' }).value.trim() : '';
  // a merge into one file carries its two notes of most weight in the header (X-TABGARDEN-NOTE), so they travel with the
  // file: items a kept time zone definition may move, and items kept twice with one UID and date. The items' bytes are
  // not touched. settings.fileNotes === false leaves them out.
  if (!settings.split && settings.fileNotes !== false) header.notes = fileNotes(notes);
  const headBytes = headerBytes(header).length + 15; // + END:VCALENDAR CR LF
  let parts;
  if (!settings.split) {
    const set = new Set(); if (wrZone && zones.has(wrZone)) set.add(wrZone);
    for (const it of kept) for (const t of zonesFor([it], zones)) set.add(t);
    parts = [{ name: `${stem}.ics`, groups: kept.map((x) => [x]), zones: [...zones.keys()].filter((t) => set.has(t)).map((t) => zones.get(t)) }]; // a merge keeps the order of the files
  } else parts = splitGroups(groups, settings.split, zones, wrZone, headBytes, notes, stem);
  const used = new Set(parts.flatMap((p) => p.zones.map((z) => z.it.zone.tzid)));
  notes.unusedZones = [...zones.keys()].filter((t) => !used.has(t)).length;
  const outZones = [...zones.values()].filter((z) => used.has(z.it.zone.tzid));
  for (const p of parts) {
    p.items = p.groups.flat();
    p.bytes = headBytes + p.zones.reduce((n, z) => n + z.it.n, 0) + p.items.reduce((n, it) => n + it.n, 0);
    p.events = p.items.filter((x) => x.kind === 'VEVENT').length;
    const dates = p.items.map((x) => x.date).filter(Boolean).sort();
    p.from = dates[0] || ''; p.to = dates[dates.length - 1] || '';
  }
  // all the new files together, before any byte is written: a split puts the time zone definitions in every part, so a
  // small file can ask for far more (1,500 zone changes and 500 events in parts of one item: 178 KB in, 69.9 MB out)
  const outTotal = parts.reduce((n, p) => n + p.bytes, 0), outLimit = settings.maxOut || MAX_TOTAL;
  if (outTotal > outLimit) throw new MergeError('outBig', { bytes: outTotal, limit: outLimit, parts: parts.length });
  if (settings.split && settings.split.by === 'size') notes.overSize = parts.filter((p) => p.bytes > settings.split.bytes).map((p) => ({ name: p.name, bytes: p.bytes }));
  // repeating items and their changed dates stay in one part
  for (const g of groups) { if (g.some((x) => x.repeats && !x.rid)) notes.repeatingInYear++; notes.movedWithSeries += g.filter((x) => x.rid).length; }
  for (const pf of perFile) pf.kinds = [...pf.kinds];
  return { header, zones: outZones, items: kept, parts, notes, perFile, sources, refs, stem, splitBy: settings.split ? settings.split.by : null };
}

// Items in groups that are never parted: one group per UID (a repeating event, its changed dates, and any other item with
// that UID), in the order their first item comes; an item without a UID is a group of its own.
function groupsOf(items) {
  const byUid = new Map(), out = [];
  for (const it of items) {
    if (!it.uid) { out.push([it]); continue; }
    const g = byUid.get(it.uid);
    if (g) g.push(it); else { const n = [it]; byUid.set(it.uid, n); out.push(n); }
  }
  return out;
}
// the year a group goes to: its series' start (the item without RECURRENCE-ID), else its earliest start; null: no date
function groupYear(g) {
  const master = g.find((x) => !x.rid && x.year !== null);
  if (master) return master.year;
  const ys = g.map((x) => x.year).filter((y) => y !== null);
  return ys.length ? Math.min(...ys) : null;
}
const groupBytes = (g) => g.reduce((n, it) => n + it.n, 0);
// the time zone definitions a group needs (and the one X-WR-TIMEZONE names, which every part keeps)
function zonesFor(g, zones) { const out = new Set(); for (const it of g) if (it.tzids) for (const t of it.tzids) if (zones.has(t)) out.add(t); return out; }

function splitGroups(groups, split, zones, wrZone, headBytes, notes, stem) {
  const parts = [];
  const withWr = (set) => { if (wrZone && zones.has(wrZone)) set.add(wrZone); return set; };
  const finish = (p) => { p.zones = [...p.zoneSet].map((t) => zones.get(t)); delete p.zoneSet; parts.push(p); };
  if (split.by === 'year') {
    const byYear = new Map();
    for (const g of groups) { const y = groupYear(g); const k = y === null ? 'none' : String(y); if (!byYear.has(k)) byYear.set(k, []); byYear.get(k).push(g); }
    const keys = [...byYear.keys()].sort((a, b) => (a === 'none') - (b === 'none') || +a - +b);
    for (const k of keys) {
      const gs = byYear.get(k), set = withWr(new Set());
      for (const g of gs) for (const t of zonesFor(g, zones)) set.add(t);
      finish({ name: `${stem}-${k === 'none' ? 'no-date' : k.padStart(4, '0')}.ics`, key: k, groups: gs, zoneSet: set });
    }
  } else {
    const max = split.by === 'count' ? split.count : split.bytes;
    let cur = null, size = 0, count = 0;
    const open = () => { cur = { groups: [], zoneSet: withWr(new Set()) }; size = headBytes + [...cur.zoneSet].reduce((n, t) => n + zones.get(t).it.n, 0); count = 0; };
    open();
    for (const g of groups) {
      const need = [...zonesFor(g, zones)].filter((t) => !cur.zoneSet.has(t));
      const add = groupBytes(g) + need.reduce((n, t) => n + zones.get(t).it.n, 0);
      const fits = split.by === 'count' ? count + g.length <= max : size + add <= max;
      if (!fits && cur.groups.length) { finish(cur); open(); }
      if (split.by === 'count' && g.length > max) notes.bigGroups++;
      for (const t of zonesFor(g, zones)) if (!cur.zoneSet.has(t)) { cur.zoneSet.add(t); size += zones.get(t).it.n; }
      cur.groups.push(g); size += groupBytes(g); count += g.length;
    }
    if (cur.groups.length) finish(cur);
    const w = Math.max(2, String(parts.length).length);
    parts.forEach((p, i) => { p.name = `${stem}-part-${String(i + 1).padStart(w, '0')}.ics`; });
  }
  if (parts.length > MAX_PARTS) throw new MergeError('tooManyParts', { parts: parts.length, limit: MAX_PARTS });
  return parts;
}

// ---------- step 3: bytes ----------
const ascii = (s) => enc.encode(s);
function headerBytes(header) {
  const own = ascii(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:${PRODID}\r\nCALSCALE:GREGORIAN\r\n${header.publish ? 'METHOD:PUBLISH\r\n' : ''}`);
  const notes = (header.notes || []).map((t) => refold(enc.encode('X-TABGARDEN-NOTE:' + escText(t))));
  return concatBytes([own, ...header.lines.map(({ h, file }) => h.fixed || normalized(file.bytes, h.s, h.e)), ...notes]);
}
// TEXT as RFC 5545 3.3.11 writes it: backslash, semicolon, comma and line breaks escaped
// Every character a reader may take for a line end (CR, LF, NEL, U+2028, U+2029) and every other control character
// (C0 with tab, DEL, C1) becomes a space first: a file name or TZID from the input must not start a line of its own
export const oneLine = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
const escText = (t) => oneLine(t).replace(/[\\;,]/g, (c) => '\\' + c);
// the sentences put in the merged file (English, plain): one per time zone that may move items, one for items kept twice
export function fileNotes(n) {
  const out = [];
  for (const c of n.zoneConflicts) if (c.moved) out.push(`Time zone ${c.tzid} is defined differently in ${c.keptFile} and ${c.file}; this file keeps the definition from ${c.keptFile}, so ${c.moved} of ${c.events} items from ${c.file} may show at another time.`);
  if (n.sameIdKept) out.push(`${n.sameIdKept} items share a UID and date with another item but differ; all were kept, and a calendar program may keep only one of each.`);
  if (n.tiesKept) out.push(`${n.tiesKept} items share a UID and date and none is newer by SEQUENCE, LAST-MODIFIED or DTSTAMP; all were kept.`);
  return out;
}
function concatBytes(list) { let n = 0; for (const b of list) n += b.length; const u = new Uint8Array(n); let o = 0; for (const b of list) { u.set(b, o); o += b.length; } return u; }
// bytes[from, to) with every line ending in CR LF and empty lines left out
function normalized(bytes, from, to) {
  const out = [];
  eachLine(bytes, from, to, (s, e) => { if (e > s) { out.push(bytes.subarray(s, e)); out.push(CRLF); } });
  return concatBytes(out);
}

// Collects output bytes in blocks of 4 MiB, so a file of many small items is a few large pieces (a Blob of a hundred
// thousand small pieces took gigabytes of memory in Fix ZIP File Names, roles note).
const BLOCK = 4 << 20;
class Sink {
  constructor() { this.chunks = []; this.buf = new Uint8Array(BLOCK); this.n = 0; this.size = 0; }
  put(b) {
    let o = 0;
    while (o < b.length) {
      const k = Math.min(b.length - o, BLOCK - this.n);
      this.buf.set(b.subarray(o, o + k), this.n); this.n += k; o += k;
      if (this.n === BLOCK) { this.chunks.push(this.buf); this.buf = new Uint8Array(BLOCK); this.n = 0; }
    }
    this.size += b.length;
  }
  item(it) { emitItem(it.file.bytes, it, (b) => this.put(b)); }
  end() { if (this.n) this.chunks.push(this.buf.slice(0, this.n)); this.buf = null; return this.chunks; }
}

// The bytes of every output file of a plan: [{ name, chunks: [Uint8Array], size, items, events }]. onPart(i, n) is
// called after each part (for progress).
export function write(p, { onPart } = {}) {
  const head = headerBytes(p.header), tail = ascii('END:VCALENDAR\r\n'), out = [];
  p.parts.forEach((part, i) => {
    const sink = new Sink();
    sink.put(head);
    for (const z of part.zones) sink.item(z.it);
    for (const it of part.items) sink.item(it);
    sink.put(tail);
    const size = sink.size;
    out.push({ name: part.name, chunks: sink.end(), size, items: part.items.length, events: part.events });
    if (onPart) onPart(i + 1, p.parts.length);
  });
  return out;
}

// The stem of the new file names: the chosen file's name (with -merged for a merge), or merged-calendar for several
export const stemFor = (names, split) => (names.length === 1 ? stemOf(names[0]) + (split ? '' : '-merged') : 'merged-calendar');
// A file name stem from a chosen file's name: no folder, no characters Windows or macOS refuse, no control characters
// or invisible direction marks, at most 80 characters; a name Windows keeps for a device (CON, NUL, COM1 …) gets a "_".
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
export function stemOf(name, fallback = 'calendar') {
  let s = String(name || '').replace(/^.*[\\/]/, '').replace(/\.(ics|ical|ifb|icalendar|zip)$/i, '');
  s = [...s.slice(0, 400)].slice(0, 80).join('');
  s = s.replace(/[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  if (!s) return fallback;
  if (RESERVED.test(s.split('.')[0].trim())) s = '_' + s;
  // at most 200 bytes of UTF-8, so with a suffix (-no-date.ics, -parts.zip) a name stays under the 255 bytes file systems allow
  while (enc.encode(s).length > 200) s = [...s].slice(0, -1).join('');
  return s;
}

// ---------- what the page shows ----------
// The plan as plain data for the page (no Map, Set or bytes): the files, the output files, and the notes. A note is
// { k: the page's sentence (tools.mjs strings), v: its values, out: true when something is left out or changed in the
// saved file (shown first) }. Every count the plan keeps has a note here (tests/ics-merge.mjs checks each one).
export function viewOf(p) {
  const perFile = p.perFile.map((f) => ({ name: f.name, items: f.items, events: f.events, other: f.items - f.events, zones: f.zones, copies: f.copies, replaced: f.replaced, leftOut: f.leftOut }));
  const parts = p.parts.map((x) => ({ name: x.name, items: x.items.length, events: x.events, from: x.from, to: x.to, zones: x.zones.length, bytes: x.bytes }));
  return { perFile, parts, notes: notesOf(p), items: p.notes.items, events: p.notes.events, zones: p.zones.length, stem: p.stem };
}
const lineList = (at, total) => ({ lines: at.join(', '), more: Math.max(0, total - at.length) });
// the per-file counts of reading (stats) and the sentence each one gets
export const STAT_NOTES = [
  ['unclosed', 'mxUnclosed', true], ['outside', 'mxOutside', true], ['strayEnd', 'mxStrayEnd', true], ['noColon', 'mxNoColon', true],
  ['blank', 'mxBlank', true], ['nestedOpen', 'mxNestedOpen', true], ['badLines', 'mxBadLines', true], ['noCalEnd', 'mxNoCalEnd', false], ['controls', 'mxControls', false],
];
export function notesOf(p) {
  const n = p.notes, out = [], info = [];
  const say = (k, v, isOut) => (isOut ? out : info).push({ k, v, out: !!isOut });
  // left out or changed in the saved file
  for (const x of n.methodLeftOut) say('mxMethodLeftOut', { file: x.file, method: x.method, n: x.n }, true);
  for (const x of n.calscaleLeftOut) say('mxCalscale', { file: x.file, calscale: x.calscale, n: x.n }, true);
  for (const x of n.methodDropped) if (x.method === 'REQUEST') say('mxMethodRequest', { file: x.file, n: x.n }, true);
  const pub = n.methodDropped.filter((x) => x.method !== 'REQUEST');
  if (pub.length) say('mxMethodPublish', { n: pub.length, list: pub.map((x) => x.file).join(', ') }, true);
  if (n.copies) say('mxCopies', { n: n.copies }, true);
  if (n.replaced) say('mxReplaced', { n: n.replaced }, true);
  for (const c of n.zoneConflicts) if (c.moved) say('mxZoneMoved', { tzid: c.tzid, kept: c.keptFile, file: c.file, moved: c.moved, n: c.events }, true);
  if (n.headerDropped.size) say('mxHeaderDropped', { list: [...n.headerDropped].map(([k, m]) => `${k} (${m})`).join(', ') }, true);
  if (n.wrTimezones.size > 1) say('mxWrTimezones', { list: [...n.wrTimezones].join(', ') }, true);
  if (n.overSize.length) say('mxOverSize', { n: n.overSize.length, list: n.overSize.map((x) => x.name).join(', ') }, true);
  if (n.unusedZones) say('mxUnusedZones', { n: n.unusedZones }, true);
  for (const x of n.zonesNoId) say('mxZoneNoId', { file: x.file, line: x.line }, true);
  for (const x of n.zonesUnread) say('mxZoneUnread', { file: x.file, tzid: x.tzid }, true);
  for (const z of n.zips) {
    const k = z.skipped, more = (shown, total) => Math.max(0, total - shown.length);
    for (const r of k.refused) say('mxZipRefused', { file: z.file, entry: r.entry, code: r.code, limit: r.limit }, true);
    if (k.empty) say('mxZipEmptyEntries', { file: z.file, n: k.empty, list: k.emptyNames.join(', '), more: more(k.emptyNames, k.empty) }, true);
    if (k.zips) say('mxZipInZip', { file: z.file, n: k.zips, list: k.zipNames.join(', '), more: more(k.zipNames, k.zips) }, true);
    if (k.other) say('mxZipOther', { file: z.file, n: k.other, list: k.otherNames.join(', '), more: more(k.otherNames, k.other) }, true);
  }
  p.sources.forEach((f) => {
    if (f.encoding === 'utf-16le' || f.encoding === 'utf-16be') say('mxUtf16', { file: f.name }, true);
    if (f.encoding === 'utf-8-bom') say('mxBom', { file: f.name }, false);
    const st = f.stats;
    // each count of reading, written out (tests/stats-notes.mjs reads them here); STAT_NOTES lists the same for the Node test
    const at = (n, where) => ({ file: f.name, n, ...lineList(where, n) });
    if (st.unclosed) say('mxUnclosed', at(st.unclosed, st.unclosedAt), true);
    if (st.outside) say('mxOutside', at(st.outside, st.outsideAt), true);
    if (st.strayEnd) say('mxStrayEnd', at(st.strayEnd, st.strayEndAt), true);
    if (st.noColon) say('mxNoColon', at(st.noColon, st.noColonAt), true);
    if (st.blank) say('mxBlank', { file: f.name, n: st.blank }, true);
    if (st.nestedOpen) say('mxNestedOpen', at(st.nestedOpen, st.nestedOpenAt), true);
    if (st.badLines) say('mxBadLines', at(st.badLines, st.badLinesAt), true);
    if (st.noCalEnd) say('mxNoCalEnd', { file: f.name, n: st.noCalEnd }, false);
    if (st.controls) say('mxControls', at(st.controls, st.controlsAt), false);
    if (st.otherRoots.size) say('mxOtherRoots', { file: f.name, list: [...st.otherRoots].map(([k, m]) => `${k} (${m})`).join(', ') }, true);
    const ends = st.ends.lf + st.ends.cr;
    if (ends) say('mxLineEnds', { file: f.name, n: ends }, false);
  });
  // what to know
  for (const c of n.zoneConflicts) if (!c.moved) say(c.events ? 'mxZoneSameTimes' : 'mxZoneNotUsed', { tzid: c.tzid, kept: c.keptFile, file: c.file, n: c.events }, false);
  if (n.zonesSame) say('mxZonesSame', { n: n.zonesSame }, false);
  for (const x of n.borrowed.values()) say('mxBorrowed', { n: x.n, tzid: x.tzid, from: x.from }, false);
  for (const [tzid, x] of n.undefinedZones) say(x.known ? 'mxUndefinedKnown' : 'mxUndefinedUnknown', { n: x.n, tzid }, false);
  if (n.sameIdKept) say('mxSameIdKept', { n: n.sameIdKept, list: [...n.sameIdKeptFiles].join(', ') }, false);
  if (n.tiesKept) say('mxTies', { n: n.tiesKept, list: [...n.sameIdKeptFiles].join(', ') }, false);
  if (p.splitBy) {
    if (n.repeatingInYear) say(p.splitBy === 'year' ? 'mxRepeating' : 'mxRepeatingWhole', { n: n.repeatingInYear }, false);
    if (n.movedWithSeries) say('mxWithSeries', { n: n.movedWithSeries }, false);
    if (n.bigGroups) say('mxBigGroups', { n: n.bigGroups }, false);
    const none = p.parts.find((x) => x.key === 'none');
    if (none) say('mxUndated', { n: none.items.length, file: none.name }, false);
  }
  for (const f of p.perFile) if (!f.items && !f.leftOut) say('mxNoItems', { file: f.name }, false);
  return [...out, ...info];
}
