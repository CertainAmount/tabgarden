// Extract Hyperlinks from Excel: every hyperlink in a workbook (.xlsx, .xlsm, .xltx, .xltm) with its sheet, its cell,
// the text the cell shows and the address it opens. Read only: the file is never changed. No DOM here: the worker
// (src/xlsx-hyperlinks-worker.js) and the Node tests (tests/xlsx-hyperlinks.mjs) both use it.
//
// From ECMA-376 Part 1: 18.3.1.47 hyperlink (ref, r:id, location, display, tooltip) inside 18.3.1.48 hyperlinks, which
// comes after sheetData in a worksheet; 18.3.1.4 c, 18.3.1.40 f (shared and array formulas), 18.3.1.55 mergeCell;
// 18.17.7.172 HYPERLINK(link_location, [friendly_name]); 20.5 spreadsheet drawings with 21.1.2.3.5 hlinkClick on a
// shape's or picture's properties; Part 2 for relationships (Target, TargetMode External). The workbook, its sheets,
// shared strings and number formats are read by the site's spreadsheet reader (src/sheet-read/xlsx.js openXlsx, and its
// makeCell for the text a cell shows); the ZIP and XML readers are the site's own (src/sheet-read/zip.js, xml.js).
// A worksheet is read as a stream, never as a tree. A sheet's hyperlinks come after its cells, so a sheet with
// hyperlinks is read a second time for the text of their cells (only those cells are kept, and the reading stops once
// the last of them is passed when the rows come in order).
//
//   readHyperlinks(input, { limits, onProgress, onRows, rowsLeft, charsLeft }) -> { error } or the result below
//   hyperlinkCalls(formula) -> [{ at, address }]   the HYPERLINK calls of a formula as stored; address: the text of its
//                                                  first argument when that is a text in quotes, else null
//   linkType(address) -> one of TYPES
//
// A row (one link): { sheet, cell, text, address, location, type, from, tooltip, formula, name, flags: [] }
//   type  web, mail, file, inside, other, missing, computed (TYPES)
//   from  link (a cell's hyperlink), formula (a HYPERLINK formula), shape (a shape or picture with a link)
// Keys: a cell's hyperlink is found by its relationship id in the relationships of its own sheet (the same id on two
// sheets is two addresses); a cell can give two rows, its hyperlink and a HYPERLINK formula; a formula with two
// HYPERLINK calls gives two rows; a shape gives one row per address it links.

import { ReadError, byteSource, openZip, entryChunks, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, parseXml, textDecoderFor } from './sheet-read/xml.js';
import { openXlsx, makeCell, rangeRef, LIMITS as SHEET_LIMITS } from './sheet-read/xlsx.js';
import { tally } from './heavy.js';
import { linkKind } from './safe-out.js';

// The limits of one file. bytes: the file (set, not measured); entries: ZIP entries (the shared reader's); unpacked:
// the parts this page reads in one file together (sheets once, drawings, relationships), counted before a sheet is
// read; sheet: one worksheet part; rels: the list of relationships of one worksheet (read as a stream, held as a map of
// its links while the sheet is read: about 170 bytes for each link Excel saves, so 256 MiB is about 1.5 million links);
// part: any other part, read whole; merges: merged ranges in one sheet (the shared
// reader's); rows: links kept for the list of one run (the page gives what is left; links past it are counted, not
// kept); chars: characters of text, address, place, tooltip and formula kept together in one run (the page gives what
// is left); text: characters kept of one of those (Excel's limit for a cell); formula: characters of one formula looked
// at. Measured: research/extract-hyperlinks-from-excel/limits.csv.
export const LIMITS = {
  bytes: 2000000000,
  entries: ZIP_LIMITS.entries,
  unpacked: 2 * 1024 * 1024 * 1024,
  sheet: 2 * 1024 * 1024 * 1024,
  rels: 256 * 1024 * 1024,
  part: 64 * 1024 * 1024,
  merges: SHEET_LIMITS.merges,
  rows: 200000,
  chars: 64 * 1024 * 1024,
  text: 32767,
  formula: 65536,
};

export const TYPES = ['web', 'mail', 'file', 'inside', 'other', 'missing', 'computed'];
export const FROMS = ['link', 'formula', 'shape'];

// ---------- addresses ----------
// web: http, https, ftp; mail: mailto; file: file:, a drive path, a share, //host, or no scheme (a name or path next to
// the workbook); other: any other scheme (javascript:, tel:, data: …) or a control character in it (src/safe-out.js
// linkKind reads the scheme as a browser would); missing: no address at all
export function linkType(address) {
  const a = String(address);
  if (!a) return 'missing';
  // [workbook]Sheet!A1: a place in another workbook, written the way HYPERLINK takes it; the type is the workbook's
  const w = /^\[([^\]]+)\]/.exec(a);
  if (w) return linkType(w[1]);
  const k = linkKind(a);
  if (k === 'web') return /^[\s\u0000- ]*mailto:/i.test(a) ? 'mail' : 'web';
  if (k === 'unsafe') return 'other';
  return 'file';
}

// ---------- characters that turn text around or are not seen ----------
// The classes this site already shows as visible marks, not a new list: src/zip-names.js shownName (C0 and C1
// controls, DEL, and the direction controls U+200E, U+200F, U+202A-202E, U+2066-2069) and src/pdf-sig.js INVISIBLE
// (the class of NAME_INVISIBLE in src/safe-out.js: soft hyphen, U+061C, U+180E, zero widths U+200B-200F, U+202A-202E,
// U+2060-206F, the byte order mark, U+FFF9-FFFB). shown() marks them the way those two do: a C0 control as its control
// picture (U+2400 + code), DEL as U+2421, the others as [U+202E]. In the text and the tooltip a tab and a line end are
// what the cell or the tip holds and stay; in an address and a place they are marked too. tests/xlsx-hyperlinks.mjs
// compares shown() with shownName and INVISIBLE code point by code point. The list keeps the characters as the file
// has them (Copy table, CSV, .xlsx); the page's table shows the marks and a note counts the links.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;
const HIDDEN_G = new RegExp(HIDDEN.source, 'g');
const HIDDEN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;
const HIDDEN_TEXT_G = new RegExp(HIDDEN_TEXT.source, 'g');
const mark = (c) => { const k = c.charCodeAt(0); return k < 0x20 ? String.fromCharCode(0x2400 + k) : k === 0x7f ? '\u2421' : `[U+${k.toString(16).toUpperCase().padStart(4, '0')}]`; };
// field: 'address' and 'location' mark tabs and line ends too; other fields keep them
export function shown(s, field = 'text') {
  const t = s == null ? '' : String(s);
  return field === 'address' || field === 'location' ? t.replace(HIDDEN_G, mark) : t.replace(HIDDEN_TEXT_G, mark);
}
const hasHidden = (r) => HIDDEN.test(r.address || '') || HIDDEN.test(r.location || '') || HIDDEN_TEXT.test(r.text || '') || HIDDEN_TEXT.test(r.tooltip || '');

// ---------- HYPERLINK in a formula ----------
// One pass over the characters with a stack of the open brackets: text in double quotes ("" a quote inside), quoted
// sheet names ('' a quote inside) and the square brackets of table columns and other workbooks are stepped over; a
// HYPERLINK( not after a letter, digit, _ . or \ opens a call, and its first argument ends at the first , or ) at its own
// depth. The argument is a text address when it is one text in quotes with only spaces around it. A long formula costs
// its length, also with HYPERLINK( written many times inside itself.
const NAME_CH = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 92 || c >= 128;
const SPACE = (c) => c === 32 || c === 9 || c === 10 || c === 13;
export function hyperlinkCalls(f) {
  const out = [], stack = [], n = f.length;
  let i = 0;
  // a call's first argument ends at j: a text address when its first token is a text in quotes followed by spaces only
  const end = (fr, j) => {
    let address = null;
    if (fr.lit) { let k = fr.lit.end; while (k < j && SPACE(f.charCodeAt(k))) k++; if (k === j) address = f.slice(fr.lit.start, fr.lit.end - 1).replace(/""/g, '"'); }
    out.push({ at: fr.at, address });
    fr.done = true;
  };
  while (i < n) {
    const c = f.charCodeAt(i);
    const top = stack.length ? stack[stack.length - 1] : null;
    if (c === 34) { // "text"
      const s = i + 1;
      i++;
      while (i < n) { if (f.charCodeAt(i) === 34) { if (f.charCodeAt(i + 1) === 34) { i += 2; continue; } break; } i++; }
      i++;
      // the first token of a call's first argument: kept, to be read as the address if nothing else follows it
      if (top && top.call && !top.done && !top.seen) { top.seen = true; if (i <= n) top.lit = { start: s, end: i }; }
      continue;
    }
    if (top && top.call && !top.done && !top.seen && !SPACE(c) && c !== 44 && c !== 41) top.seen = true;
    if (c === 39) { // 'quoted name'
      i++;
      while (i < n) { if (f.charCodeAt(i) === 39) { if (f.charCodeAt(i + 1) === 39) { i += 2; continue; } break; } i++; }
      i++; continue;
    }
    if (c === 91) { // [ … ], nested; ' escapes the next character in a table's column name
      let d = 0;
      while (i < n) {
        const k = f.charCodeAt(i);
        if (k === 39) { i += 2; continue; }
        if (k === 91) d++;
        else if (k === 93) { d--; if (d === 0) { i++; break; } }
        i++;
      }
      continue;
    }
    if ((c === 72 || c === 104) && (i === 0 || !NAME_CH(f.charCodeAt(i - 1))) && i + 10 <= n && f.slice(i, i + 10).toUpperCase() === 'HYPERLINK(') {
      stack.push({ call: true, at: i, done: false, seen: false, lit: null });
      i += 10; continue;
    }
    if (c === 40 || c === 123) { stack.push({ call: false }); i++; continue; } // ( {
    if (c === 41 || c === 125) { // ) }
      const fr = stack.pop();
      if (fr && fr.call && !fr.done) end(fr, i);
      i++; continue;
    }
    if (c === 44 && top && top.call && !top.done) { end(top, i); i++; continue; }
    i++;
  }
  // calls left open (a formula cut short): their argument runs to the end
  for (const fr of stack) if (fr.call && !fr.done) end(fr, n);
  return out.sort((a, b) => a.at - b.at);
}

// ---------- the reading ----------
export async function readHyperlinks(input, { limits = LIMITS, onProgress = null, onRows = null, rowsLeft = limits.rows, charsLeft = limits.chars } = {}) {
  const L = { ...LIMITS, ...limits };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 512)); } catch { return { error: { code: 'unreadable' } }; }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return compound(src);
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) {
    const t = new TextDecoder().decode(head).replace(/^﻿/, '').trimStart().toLowerCase();
    if (/^<\?xml/.test(t) && /urn:schemas-microsoft-com:office:spreadsheet/.test(t)) return { error: { code: 'xml2003' } };
    if (/^<(!doctype html|html|table|meta)/.test(t)) return { error: { code: 'html' } };
    return { error: { code: 'not-zip' } };
  }
  const r = new Reader(src, L, onProgress, onRows, rowsLeft, charsLeft);
  try {
    await r.run();
  } catch (e) {
    if (e && e.name === 'LimitError') return { error: { code: e.code, limit: e.info.limit, got: e.info.got } };
    if (e instanceof ReadError) {
      const why = String(e.why || '');
      if (e.code === 'too-big' && /entries in the ZIP/.test(why)) return { error: { code: 'entries', limit: L.entries } };
      if (e.code === 'too-big' && why === 'sheet') return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && why === 'rels') return { error: { code: 'rels-big', limit: L.rels } };
      if (e.code === 'too-big' && why === 'merges') return { error: { code: 'merges', limit: L.merges } };
      if (e.code === 'too-big' && /too many sheets/.test(why)) return { error: { code: 'sheets', limit: SHEET_LIMITS.sheets } };
      if (e.code === 'too-big' && /shared string/.test(why)) return { error: { code: 'strings', limit: SHEET_LIMITS.strings, chars: SHEET_LIMITS.stringChars } };
      // a part's size over a limit, from the shared reader's words: the sheet's limit when it names that one (the start of
      // each sheet is read by openXlsx with it), else the limit of a part read whole
      const over = /expands to \d+ bytes \(limit (\d+)\)/.exec(why);
      if (e.code === 'too-big' && over && Number(over[1]) === L.sheet && L.sheet !== L.part) return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && (why === 'part' || over)) return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'unsupported' && why === 'xlsb') return { error: { code: 'xlsb' } };
      if (e.code === 'unsupported' && why === 'ods') return { error: { code: 'ods' } };
      if (e.code === 'not-a-spreadsheet') return { error: { code: why === 'docx' ? 'docx' : 'no-workbook', detail: why } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      return { error: { code: 'damaged', detail: why } };
    }
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
  return r.result();
}

// A compound file: a workbook protected with a password to open ([MS-OFFCRYPTO] 2.3.4: EncryptionInfo and
// EncryptedPackage streams), an .xls of Excel 97 to 2003, or another kind of compound file.
async function compound(src) {
  try {
    const { openCfb } = await import('./sheet-read/cfb.js');
    const cfb = await openCfb(src, {});
    const names = new Set(cfb.streams.keys());
    if (names.has('encryptioninfo') && names.has('encryptedpackage')) return { error: { code: 'encrypted' } };
    if ([...names].some((n) => n.startsWith('\u0006dataspaces/'))) return { error: { code: 'encrypted' } };
    if (names.has('workbook') || names.has('book')) return { error: { code: 'xls' } };
    return { error: { code: 'not-zip' } };
  } catch (e) {
    if (e instanceof ReadError && e.code === 'too-big') return { error: { code: 'xls' } };
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
}

// What the reader counts in one file (each said on the page: src/xlsx-hyperlinks-sheet.js NOTES, and the summary
// line). rows: links found (kept or not); over: links past the rows kept, counted only; overChars: links past the
// characters kept, counted only; cut: values cut at LIMITS.text in the list; longFormulas: formulas looked at only in
// part; computed: HYPERLINK formulas whose address is worked out by the formula; several: formulas with more than one
// HYPERLINK; noValue: HYPERLINK formulas saved without their result; display: links on an empty cell shown with the
// link's own display text; emptyCells: links on an empty cell without one; ranges: links over a range of cells (not
// one merged range); merged: links on a cell inside a merged range, shown with that range's text; missingTarget: links
// whose relationship is not in the file; other: addresses of another kind (javascript:, tel: …); unreadSheets: sheets
// listed with no part, or a part of a kind not read; missingParts: drawings named but not in the file; chartSheets:
// chart sheets, not read; legacy: older (VML) drawing parts, not read.
export const newCounts = () => ({ rows: 0, over: 0, overChars: 0, cut: 0, hidden: 0, longFormulas: 0, computed: 0, several: 0, noValue: 0, display: 0, emptyCells: 0, ranges: 0, merged: 0, missingTarget: 0, other: 0, unreadSheets: 0, missingParts: 0, chartSheets: 0, legacy: 0 });

const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
const colOf = (ref) => { let c = 0, i = 0; for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; } return i > 0 && i <= 3 ? c - 1 : -1; };
const COLS = 16384;
const keyOf = (r, c) => r * COLS + c;
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target[0] === '#') return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

class Reader {
  constructor(src, L, onProgress, onRows, rowsLeft, charsLeft) {
    this.src = src; this.L = L; this.onProgress = onProgress; this.onRows = onRows;
    this.keep = Math.max(0, rowsLeft); this.keepChars = Math.max(0, charsLeft);
    this.rows = []; this.batch = [];
    this.counts = newCounts();
    this.done = 0; this.total = 0; this.part = 0; this.parts = 0;
    this.totals = tally({ unpacked: { limit: L.unpacked, code: 'unpacked' } });
  }

  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) || null : null; }
  async whole(path) {
    const e = this.entry(path);
    if (!e) return null;
    if (e.usize > this.L.part) throw new ReadError('too-big', 'part');
    return entryBytes(this.src, e, this.L.part, { ...ZIP_LIMITS, entries: this.L.entries });
  }
  // the relationships of a part: a drawing's read whole (a few links), a sheet's as a stream (stream: true) with its bytes
  // counted, as a sheet with a link on each of 1,048,576 rows has about 170 MiB of them
  // want: the ids to keep (with the drawings), so a sheet's map holds only the links its list keeps
  async rels(part, { stream = false, want = null } = {}) {
    const out = new Map();
    const p = relsOf(part), e = this.entry(p);
    if (!e) return out;
    const h = { open: (n, a) => { if (n === 'Relationship' && a.Id !== undefined && (!want || want.has(a.Id) || /\/drawing$/.test(a.Type || ''))) out.set(a.Id, { type: String(a.Type || '').replace(/^.*\//, ''), external: a.TargetMode === 'External', target: a.Target || '', path: a.TargetMode === 'External' ? null : partPath(part, a.Target || '') }); }, close() {}, text() {} };
    if (!stream) { this.totals.add('unpacked', e.usize, { part: p }); parseXml(await this.whole(p), h); return out; }
    if (e.usize > this.L.rels) throw new ReadError('too-big', 'rels');
    this.begin(p);
    await this.stream({ path: p }, h, null, this.L.rels);
    return out;
  }
  step(n) {
    this.done += n;
    if (this.onProgress && this.planned) this.onProgress({ what: 'part', part: this.part, parts: this.parts, name: this.partName, done: Math.min(this.done, this.total), total: this.total });
  }
  begin(path) { this.part++; this.partName = path; }

  // one row; past the rows or characters kept it is counted only
  add(row) {
    this.counts.rows++;
    if (row.type === 'other') this.counts.other++;
    if (hasHidden(row)) { row.flags.push('hidden'); this.counts.hidden++; }
    if (this.keep <= 0) { this.counts.over++; return; }
    let chars = 0;
    for (const k of ['text', 'address', 'location', 'tooltip', 'formula', 'name']) {
      let s = row[k] == null ? '' : String(row[k]);
      if (s.length > this.L.text) {
        let m = this.L.text; const c = s.charCodeAt(m - 1); if (c >= 0xd800 && c <= 0xdbff) m--;
        s = s.slice(0, m); if (!row.flags.includes('cut')) row.flags.push('cut'); this.counts.cut++;
      }
      row[k] = s; chars += s.length;
    }
    if (chars > this.keepChars) { this.counts.overChars++; return; }
    this.keep--; this.keepChars -= chars;
    if (this.onRows) { this.batch.push(row); if (this.batch.length >= 1000) this.flush(); } else this.rows.push(row);
  }
  flush() { if (this.onRows && this.batch.length) { this.onRows(this.batch); this.batch = []; } }

  async run() {
    this.zip = await openZip(this.src, { ...ZIP_LIMITS, entries: this.L.entries });
    const has = (n) => this.zip.entries.has(n.toLowerCase());
    if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
    if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
    // the workbook, its sheets, shared strings and number formats: the site's spreadsheet reader
    this.doc = await openXlsx(this.src, this.zip, { ...SHEET_LIMITS, part: this.L.part, sheet: this.L.sheet, merges: this.L.merges });
    this.format = this.doc.format;
    this.counts.legacy = [...this.zip.entries.keys()].some((k) => /^xl\/drawings\/vmldrawing/.test(k) || /\.vml$/.test(k)) ? 1 : 0;

    // the plan: every sheet twice (its cells and links, then the text of the linked cells: a sheet without a link is
    // counted as read the second time at once) and its list of relationships once, between the two; and every drawing of the file (a
    // sheet's drawings are known only from its relationships, so all are in the total, and those no sheet read names
    // are counted as read at the end). All sizes are the ZIP's, so the count of bytes has its total before a sheet is
    // read and the total does not change.
    const plan = [];
    for (const sh of this.doc.sheets) {
      if (sh.kind === 'chart') { this.counts.chartSheets++; continue; }
      if (sh.kind === 'missing' || sh.kind === 'other' || !sh.path) { this.counts.unreadSheets++; continue; }
      const e = this.entry(sh.path);
      if (!e) { this.counts.unreadSheets++; continue; }
      if (e.usize > this.L.sheet) throw new ReadError('too-big', 'sheet');
      const re = this.entry(relsOf(sh.path));
      if (re && re.usize > this.L.rels) throw new ReadError('too-big', 'rels');
      this.totals.add('unpacked', e.usize, { part: sh.path });
      if (re) this.totals.add('unpacked', re.usize, { part: relsOf(sh.path) });
      plan.push({ sh, path: sh.path, size: e.usize, relsSize: re ? re.usize : 0 });
    }
    const drawings = new Map();
    for (const [k, e] of this.zip.entries) if (/^xl\/drawings\/[^/]+\.xml$/.test(k)) { drawings.set(k, e.usize); this.totals.add('unpacked', e.usize, { part: k }); }
    this.total = plan.reduce((a, p) => a + p.size * 2 + p.relsSize, 0) + [...drawings.values()].reduce((a, b) => a + b, 0);
    this.parts = plan.reduce((a, p) => a + 2 + (p.relsSize ? 1 : 0), 0) + drawings.size;
    this.planned = true;
    if (this.onProgress) this.onProgress({ what: 'part', part: 0, parts: this.parts, name: '', done: 0, total: this.total });
    const seen = new Set();
    for (const p of plan) {
      await this.sheet(p);
      for (const r of p.rels.values()) {
        if (r.type !== 'drawing' || !r.path) continue;
        const k = r.path.toLowerCase();
        const d = this.entry(r.path);
        if (!d) { this.counts.missingParts++; continue; }
        if (seen.has(k)) continue; // read already for another sheet
        seen.add(k); drawings.delete(k); // (one elsewhere than xl/drawings/ is read too; the count of bytes stays at its total)
        this.begin(r.path);
        await this.drawing({ path: r.path, size: d.usize, rels: await this.rels(r.path) }, p.sh.name);
      }
      p.rels = null;
      this.flush();
    }
    // the drawings no sheet named (a chart sheet's, or none): counted as read
    for (const [k, n] of drawings) { this.begin(k); this.step(n); }
    this.flush();
  }

  // ---------- a worksheet, macro sheet or dialog sheet ----------
  async sheet(p) {
    const sheet = p.sh.name, self = this, L = this.L, doc = this.doc;
    const links = [], merges = [], masters = new Map();
    let rowNum = 0, nextCol = 0, cRef = '', cType = 'n', cS = 0, raw = '', hasV = false, inIs = false, skip = 0, collect = false;
    let fText = null, fAttrs = null, hasF = false, inF = false;
    const h = {
      open(n, a) {
        if (n === 'row') { rowNum = a.r !== undefined ? Number(a.r) : rowNum + 1; nextCol = 0; }
        else if (n === 'c') {
          cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; raw = ''; hasV = false; hasF = false; fText = null; fAttrs = null;
          if (a.r) { cRef = a.r; nextCol = colOf(a.r) + 1; } else { cRef = colName(nextCol) + rowNum; nextCol++; }
        } else if (n === 'v') { collect = true; hasV = true; }
        else if (n === 'is') inIs = true;
        else if (n === 't') { if (inIs && !skip) { collect = true; hasV = true; } }
        else if (n === 'rPh') skip++;
        else if (n === 'f') { hasF = true; inF = true; fText = ''; fAttrs = a; }
        else if (n === 'mergeCell') {
          if (merges.length >= L.merges) throw new ReadError('too-big', 'merges');
          const m = rangeRef(a.ref); if (m) merges.push(m);
        } else if (n === 'hyperlink') {
          // kept until the cells' text is known (after the second reading); past what the list keeps, counted only
          if (links.length >= self.keep) { self.counts.rows++; self.counts.over++; return; }
          links.push({ ref: a.ref || '', rid: idOf(a), location: a.location, display: a.display, tooltip: a.tooltip || '' });
        }
      },
      endCell() {
        if (!hasF) return;
        let text = fText || '', attrs = fAttrs || {}, flags = [];
        if (attrs.t === 'shared' && attrs.si !== undefined) {
          if (text) masters.set(attrs.si, { text, cell: cRef });
          else { const m = masters.get(attrs.si); if (!m) return; text = m.text; if (m.cell !== cRef) flags = ['shared']; }
        } else if (attrs.t === 'array') flags = ['array'];
        if (!text || !/hyperlink/i.test(text)) return;
        let look = text;
        if (look.length > L.formula) { look = look.slice(0, L.formula); self.counts.longFormulas++; }
        const calls = hyperlinkCalls(look);
        if (!calls.length) return;
        if (calls.length > 1) { self.counts.several++; flags = [...flags, 'several']; }
        let shown = '';
        if (hasV) { const cell = makeCell(doc, raw, cType, cS, true, true); shown = cell ? textOf(cell) : ''; }
        else { self.counts.noValue++; flags = [...flags, 'novalue']; }
        for (const call of calls) {
          const row = { sheet, cell: cRef, text: shown, address: '', location: '', type: 'computed', from: 'formula', tooltip: '', formula: text, name: '', flags: [...flags] };
          if (call.address === null) self.counts.computed++;
          else if (call.address[0] === '#') { row.location = call.address.slice(1); row.type = 'inside'; }
          else { row.address = call.address; row.type = linkType(call.address); }
          self.add(row);
        }
      },
      close(n) {
        if (n === 'v' || n === 't') collect = false;
        else if (n === 'c') this.endCell();
        else if (n === 'is') inIs = false;
        else if (n === 'rPh') skip--;
        else if (n === 'f') inF = false;
      },
      text(t) {
        if (inF) { if (fText.length <= L.formula) fText += t; }
        else if (collect) { if (raw.length <= SHEET_LIMITS.text * 4) raw += t; }
      },
    };
    this.begin(p.path);
    await this.stream(p, h);
    // its relationships, after the cells: only the ids its kept links name, and its drawings
    p.rels = await this.rels(p.path, { stream: true, want: new Set(links.map((l) => l.rid).filter((x) => x !== undefined)) });
    if (!links.length) { this.begin(p.path); this.step(p.size); return; }
    await this.cellsOf(p, links, merges);
  }

  // the bytes of a sheet through the tokenizer; stop() ends the reading early (the bytes left are counted as read)
  async stream(p, h, stop = null, limit = this.L.sheet) {
    const e = this.entry(p.path);
    let tok = null, dec = null, k = 0, read = 0;
    for await (const chunk of entryChunks(this.src, e, limit, { ...ZIP_LIMITS, entries: this.L.entries })) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); }
      tok.feed(dec.decode(chunk, { stream: true }));
      read += chunk.length;
      this.step(chunk.length);
      if ((++k & 7) === 0) this.flush();
      if (stop && stop()) { this.step(e.usize - read); return; }
    }
    if (!tok) throw new ReadError('damaged', `${p.path} is empty`);
    tok.feed(dec.decode());
    tok.end();
  }

  // the second reading: the text of the cells the hyperlinks are on, then a row per hyperlink in the sheet's order
  async cellsOf(p, links, merges) {
    const doc = this.doc, rels = p.rels;
    const tops = new Set(merges.map((m) => keyOf(m.s.r, m.s.c)));
    const exact = new Set(merges.map((m) => `${m.s.r},${m.s.c},${m.e.r},${m.e.c}`));
    // where each link's text comes from: the first cell of its range, or the first cell of the merged range that cell
    // is inside (the merged ranges that cover a row do not overlap, so at a row they are kept in order of column)
    const plan = links.map((l, i) => ({ l, i, range: rangeRef(l.ref) }));
    const asked = plan.filter((x) => x.range && !tops.has(keyOf(x.range.s.r, x.range.s.c))).sort((a, b) => a.range.s.r - b.range.s.r || a.range.s.c - b.range.s.c);
    if (asked.length && merges.length) {
      const byStart = merges.slice().sort((a, b) => a.s.r - b.s.r);
      let next = 0, active = [];
      for (const x of asked) {
        const r = x.range.s.r, c = x.range.s.c;
        while (next < byStart.length && byStart[next].s.r <= r) { const m = byStart[next++]; let lo = 0, hi = active.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (active[mid].s.c < m.s.c) lo = mid + 1; else hi = mid; } active.splice(lo, 0, m); }
        if (active.some((m) => m.e.r < r)) active = active.filter((m) => m.e.r >= r);
        let lo = 0, hi = active.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (active[mid].s.c <= c) lo = mid + 1; else hi = mid; }
        const m = lo > 0 ? active[lo - 1] : null;
        if (m && m.e.c >= c) x.from = m;
      }
    }
    const want = new Map();
    let last = -1;
    for (const x of plan) {
      if (!x.range) continue;
      const r = x.from ? x.from.s.r : x.range.s.r, c = x.from ? x.from.s.c : x.range.s.c;
      x.key = keyOf(r, c); want.set(x.key, null); if (r > last) last = r;
    }
    // the second reading
    let rowNum = 0, nextCol = 0, key = -1, cType = 'n', cS = 0, raw = '', hasV = false, hasF = false, inIs = false, skip = 0, collect = false, prev = -1, inOrder = true, past = false;
    const h = {
      open(n, a) {
        if (n === 'row') {
          rowNum = a.r !== undefined ? Number(a.r) : rowNum + 1; nextCol = 0;
          // rows in order so far and past the last linked cell: the rest of the sheet holds none of them
          if (rowNum <= prev) inOrder = false;
          prev = rowNum;
          if (inOrder && rowNum - 1 > last) past = true;
        } else if (n === 'c') {
          const col = a.r ? colOf(a.r) : nextCol;
          nextCol = col + 1;
          key = keyOf(rowNum - 1, col);
          cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; raw = ''; hasV = false; hasF = false;
        } else if (n === 'v') { collect = true; hasV = true; }
        else if (n === 'is') inIs = true;
        else if (n === 't') { if (inIs && !skip) { collect = true; hasV = true; } }
        else if (n === 'rPh') skip++;
        else if (n === 'f') hasF = true;
      },
      endCell() {
        if (!hasV || !want.has(key) || want.get(key) !== null) return;
        const cell = makeCell(doc, raw, cType, cS, hasF, true);
        if (cell) want.set(key, textOf(cell));
      },
      close(n) {
        if (n === 'v' || n === 't') collect = false;
        else if (n === 'c') { this.endCell(); key = -1; }
        else if (n === 'is') inIs = false;
        else if (n === 'rPh') skip--;
        else if (n === 'sheetData') past = true;
      },
      text(t) { if (collect && want.has(key) && raw.length <= SHEET_LIMITS.text * 4) raw += t; },
    };
    this.begin(p.path);
    await this.stream(p, h, () => past);
    for (const x of plan) {
      const l = x.l, flags = [];
      let text = x.key !== undefined ? want.get(x.key) : null;
      if (x.from) { flags.push('merged'); this.counts.merged++; }
      if (x.range && (x.range.s.r !== x.range.e.r || x.range.s.c !== x.range.e.c) && !exact.has(`${x.range.s.r},${x.range.s.c},${x.range.e.r},${x.range.e.c}`)) { flags.push('range'); this.counts.ranges++; }
      if (text == null) {
        if (l.display !== undefined && l.display !== '') { text = l.display; flags.push('display'); this.counts.display++; }
        else { text = ''; flags.push('empty'); this.counts.emptyCells++; }
      }
      const row = { sheet: p.sh.name, cell: l.ref, text, address: '', location: l.location || '', type: 'missing', from: 'link', tooltip: l.tooltip, formula: '', name: '', flags };
      const rel = l.rid !== undefined ? rels.get(l.rid) : null;
      if (l.rid !== undefined && !rel) { this.counts.missingTarget++; row.flags.push('notarget'); }
      if (rel && rel.target) {
        if (rel.target[0] === '#' && !rel.external) { row.location = rel.target.slice(1); row.type = 'inside'; }
        else { row.address = rel.target + (l.location ? '#' + l.location : ''); row.type = linkType(rel.target); }
      } else if (!(l.rid !== undefined) && l.location) row.type = 'inside';
      this.add(row);
    }
  }

  // ---------- a drawing: shapes and pictures with a link ----------
  // The text of a shape (DrawingML text body, ECMA-376 Part 1 21.1.2): the a:t of its runs and fields (a:fld keeps the
  // text saved for the field) in order; runs next to each other join as they are. A paragraph end (a:p) and a line
  // break (a:br) are each one space between two pieces of text, so the list keeps one line per link: an empty
  // paragraph or two breaks in a row still give one space, and none is put before the first or after the last piece.
  // A tab typed in the text is a tab character inside a:t and stays; an a:tab element is a tab stop of a:tabLst and
  // holds no text. The text of a shape inside a group is added to the group's the same way.
  // mc:AlternateContent (Part 3, markup compatibility): the first mc:Choice is read and the others and mc:Fallback are
  // stepped over; with no mc:Choice the mc:Fallback is read. The two hold the same shape for older programs, so a
  // link in both is one link.
  async drawing(d, sheet) {
    const b = await this.whole(d.path);
    this.step(d.size);
    const OBJ = { sp: 1, pic: 1, graphicFrame: 1, cxnSp: 1, grpSp: 1 };
    const objs = [], done = [], alts = [];
    let anchor = false, from = null, field = null, cell = '', inT = 0, skip = 0;
    const put = (o, t) => { if (!t || o.text.length > this.L.text) return; if (o.sep && o.text) o.text += ' '; o.text += t; o.sep = false; };
    parseXml(b, {
      open: (n, a) => {
        if (skip) { skip++; return; }
        if (n === 'AlternateContent') { alts.push(false); return; }
        if ((n === 'Choice' || n === 'Fallback') && alts.length) {
          if (alts[alts.length - 1]) { skip = 1; return; }
          alts[alts.length - 1] = true; return;
        }
        if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') { anchor = true; cell = ''; }
        else if (n === 'from' && anchor && !cell) from = { col: '', row: '' };
        else if (from && (n === 'col' || n === 'row')) field = n;
        else if (OBJ[n]) objs.push({ name: '', text: '', sep: false, links: [] });
        else if (n === 'cNvPr' && objs.length && !objs[objs.length - 1].name) objs[objs.length - 1].name = a.name || '';
        else if (n === 'hlinkClick' && objs.length) {
          const id = idOf(a), o = objs[objs.length - 1];
          if (id) { const r = d.rels.get(id); const t = r ? r.target : null; if (!o.links.some((x) => x.target === t)) o.links.push({ target: t, external: r ? r.external : false, tooltip: a.tooltip || '' }); }
        } else if (n === 't' && objs.length) inT++;
        else if (n === 'br' && objs.length) objs[objs.length - 1].sep = true;
      },
      close: (n) => {
        if (skip) { skip--; return; }
        if (n === 'AlternateContent') { alts.pop(); return; }
        if (n === 'from' && from) { if (/^\d+$/.test(from.col) && /^\d+$/.test(from.row)) cell = colName(Number(from.col)) + (Number(from.row) + 1); from = null; }
        else if (n === 'col' || n === 'row') field = null;
        else if (n === 't' && inT) inT--;
        else if (n === 'p' && objs.length) objs[objs.length - 1].sep = true;
        else if (OBJ[n]) {
          const o = objs.pop();
          for (const l of o.links) done.push({ o, l, cell });
          if (objs.length) { const up = objs[objs.length - 1]; up.sep = true; put(up, o.text); up.sep = true; }
        } else if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') anchor = false;
      },
      text: (t) => {
        if (skip) return;
        if (from && field) from[field] += t.trim();
        else if (inT && objs.length) put(objs[objs.length - 1], t);
      },
    });
    for (const { o, l, cell: at } of done) {
      const row = { sheet, cell: at, text: o.text, address: '', location: '', type: 'missing', from: 'shape', tooltip: l.tooltip, formula: '', name: o.name, flags: [] };
      if (l.target === null) { this.counts.missingTarget++; row.flags.push('notarget'); }
      else if (l.target[0] === '#' && !l.external) { row.location = l.target.slice(1); row.type = 'inside'; }
      else { row.address = l.target; row.type = linkType(l.target); }
      this.add(row);
    }
  }

  result() {
    return {
      format: this.format,
      sheets: this.doc.sheets.map((s) => ({ name: s.name, kind: s.kind })),
      rows: this.onRows ? null : this.rows,
      counts: this.counts,
      parts: this.parts,
      bytes: this.total,
    };
  }
}

// the text a cell shows: its formatted value (src/sheet-read/xlsx.js makeCell), or the value itself
function textOf(cell) {
  if (cell.w !== undefined) return String(cell.w);
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.v);
}
