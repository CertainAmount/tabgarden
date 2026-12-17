// List Data Validation Rules in Excel: every data validation rule of a workbook (.xlsx, .xlsm, .xltx, .xltm), on every
// sheet, with its range, its type and condition, the source of a drop-down list and the items that source holds, and
// what is broken in it. Read only: the file is never changed. No DOM here: the worker (src/xlsx-validation-worker.js)
// and the Node tests (tests/xlsx-validation.mjs) both use it.
//
// From ECMA-376 Part 1: 18.3.1.32 dataValidation (type, operator, allowBlank, showDropDown, showInputMessage,
// showErrorMessage, errorStyle, errorTitle, error, promptTitle, prompt, sqref; formula1, formula2) inside 18.3.1.33
// dataValidations (disablePrompts), after the cells of a worksheet; 18.2.5 definedName (localSheetId); 18.2.19 sheet
// (state); 18.2.28 workbookPr (date1904); 18.5 tables (ref, headerRowCount, totalsRowCount, tableColumn); 18.14
// external links (externalBook and its relationship); 18.17 formulas (references, structured references). Microsoft's
// [MS-XLSX] 2.6.x for the x14:dataValidations of a worksheet's extLst (xm:sqref, xm:f inside x14:formula1 and
// x14:formula2), where Excel keeps a rule whose list is on another sheet. The ZIP and XML readers are the site's own
// (src/sheet-read/zip.js, xml.js) and the text a cell shows is the site's spreadsheet reader's (src/sheet-read/xlsx.js
// makeCell). Every part goes through gtGuard() before the XML reader (see there). A worksheet is read as a stream,
// never as a tree: once for its rules (they come after its cells), and a second time only when a drop-down list takes
// its items from cells of that sheet.
//
//   readValidations(input, { limits, onProgress, onRows, rowsLeft, charsLeft }) -> { error } or the result below
//   gtGuard() -> (text) -> text   the > inside quoted attribute values of tags written as &gt;, in one pass
//   parseRef(formula) -> { kind, … }  what a rule's formula names: list, ref, name, table, formula, empty
//   serialText(value, kind, date1904) -> the date or time a number of a date or time rule stands for
//
// A row (one rule): { n, sheet, state, range, ranges, type, op, f1, f2, blank, arrow, prompt: { show, title, text },
//   alert: { show, style, title, text }, from: main | x14, source, where, src, d1904, problems: [[code, what]],
//   flags: [[code, what]] }   d1904: the workbook counts dates from 1904
//   src: the id of the list source in result.sources (its items), or null
// A source (one list of items, shared by every rule that names the same cells or the same typed list):
//   { id, kind: typed | cells, where, sheet, items: [], count, cells, empty, order, over, cut }
// Keys: a range without a sheet name is on the rule's own sheet (the same range on two sheets is two sources); a name
// is looked for first among the names of the rule's sheet, then among the workbook's; two rules over the same cell are
// two rows, each marked; a rule kept in the extension list (x14) is a row like the others.

import { ReadError, byteSource, openZip, entryChunks, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, textDecoderFor, unescapeX, XML_LIMITS } from './sheet-read/xml.js';
const TAG_LIMIT = XML_LIMITS.tag; // the longest tag the shared XML reader takes
import { makeCell, LIMITS as SHEET_LIMITS } from './sheet-read/xlsx.js';
import { tally } from './heavy.js';

// The limits of one file. bytes: the file (set, not measured); entries: ZIP entries (the shared reader's); unpacked: the
// parts this page reads in one file together (each sheet counted once), added up from the ZIP before a sheet is read;
// sheet: one worksheet part, read as a stream; part: any other part, read whole (sheets in the workbook's list, shared
// strings and their characters: the shared reader's, src/sheet-read/xlsx.js LIMITS); cells: cells with a value in the
// columns and rows a list takes its items from, in one sheet (the shared reader's limit of cells in a sheet); rows:
// rules kept for the list of one run (the page gives what is left; rules past it are counted, not kept); chars:
// characters kept in the rules of one run; text: characters kept of one value (Excel's limit for a cell); items: items
// kept for one list source (all are counted); itemChars: characters of items kept in one file; overlap: ranges of one
// sheet compared with each other for cells two rules cover; gts: > characters inside the quoted attribute values of
// one tag (more is refused: see gtGuard). Measured: research/list-data-validation-rules-in-excel/limits.csv.
export const LIMITS = {
  bytes: 2000000000,
  entries: ZIP_LIMITS.entries,
  unpacked: 2 * 1024 * 1024 * 1024,
  sheet: 2 * 1024 * 1024 * 1024,
  part: 64 * 1024 * 1024,
  cells: SHEET_LIMITS.cells,
  rows: 100000,
  chars: 64 * 1024 * 1024,
  text: 32767,
  items: 1000,
  itemChars: 16 * 1024 * 1024,
  overlap: 10000,
  gts: 16,
};

export const TYPES = ['none', 'whole', 'decimal', 'list', 'date', 'time', 'textLength', 'custom'];
export const OPERATORS = ['between', 'notBetween', 'equal', 'notEqual', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual'];
const COLS = 16384, ROWS = 1048576;

// ---------- > inside attribute values ----------
// The shared XML reader finds the end of a tag by looking for > and counting the quotes from the tag's start each time
// it finds one; a > inside a quoted value makes it look again from the start, so a tag with many of them costs the
// square of its length (a tag of 60,000 of them: 4.35 s of processor time, 32,000: 1.24 s, 16,000: 0.33 s;
// research/list-data-validation-rules-in-excel/measure-xml.csv). gtGuard reads the text once, as that reader reads it
// (text, tags, quoted values, comments, CDATA, processing instructions), and writes each > inside a quoted value as
// &gt;, which the reader turns back into > in the value: the same values, read in time that grows with the text. A tag
// with more than LIMITS.gts of them is refused: Excel writes &gt; there, so a file with many is not one it saved, and
// each one written as &gt; makes the tag 3 characters longer (the reader's limit for one tag is 64 KiB).
export function gtGuard(limit = LIMITS.gts) {
  // st: 0 text, 1 just after <, 2 in a tag, 3 in a quoted value, 4 comment, 5 CDATA, 6 processing instruction
  let st = 0, q = 0, head = '', run = 0, gts = 0;
  return (s) => {
    let out = null, from = 0, i = 0;
    const n = s.length;
    while (i < n) {
      if (st === 0) { const k = s.indexOf('<', i); if (k < 0) break; i = k + 1; st = 1; head = ''; continue; }
      if (st === 1) {
        head += s[i++];
        if (head[0] === '?') { st = 6; run = 0; continue; }
        if (head[0] !== '!') { st = 2; gts = 0; i--; continue; } // the character is read again as part of the tag
        if (head === '!--') { st = 4; run = 0; continue; }
        if (head === '![CDATA[') { st = 5; run = 0; continue; }
        if (!'!--'.startsWith(head) && !'![CDATA['.startsWith(head)) { st = 2; gts = 0; i -= head.length - 1; head = ''; } // <!DOCTYPE and the like: the reader refuses them; read as a tag here
        continue;
      }
      if (st === 2) {
        const c = s.charCodeAt(i++);
        if (c === 34 || c === 39) { st = 3; q = c; } else if (c === 62) st = 0;
        continue;
      }
      if (st === 3) {
        const e = s.indexOf(q === 34 ? '"' : "'", i), end = e < 0 ? n : e;
        for (let g = s.indexOf('>', i); g >= 0 && g < end; g = s.indexOf('>', g + 1)) {
          if (++gts > limit) throw new ReadError('too-big', 'gts');
          (out ||= []).push(s.slice(from, g), '&gt;'); from = g + 1;
        }
        if (e < 0) { i = n; break; }
        i = e + 1; st = 2; continue;
      }
      // comment (-->), CDATA (]]>), processing instruction (?>): the characters before > counted as they come
      const c = s[i++];
      if (st === 4) { if (c === '-') run++; else { if (c === '>' && run >= 2) st = 0; run = 0; } }
      else if (st === 5) { if (c === ']') run++; else { if (c === '>' && run >= 2) st = 0; run = 0; } }
      else { if (c === '>' && run) st = 0; run = c === '?' ? 1 : 0; }
    }
    if (!out) return s;
    out.push(s.slice(from));
    return out.join('');
  };
}
// a part held whole, through the guard and the shared tokenizer
function parse(bytes, handler, limit = LIMITS.gts) {
  const dec = textDecoderFor(bytes), guard = gtGuard(limit), t = new XmlTokenizer(handler);
  const step = 1 << 22;
  for (let o = 0; o < bytes.length; o += step) t.feed(guard(dec.decode(bytes.subarray(o, Math.min(bytes.length, o + step)), { stream: true })));
  t.feed(guard(dec.decode()));
  t.end();
}

// ---------- references ----------
// A1 references: $A$1, A1:B5, $A:$A (whole columns), 1:1 (whole rows). -> { r1, c1, r2, c2 } (from 0) or null
const CELL = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/, COL = /^\$?([A-Za-z]{1,3})$/, ROW = /^\$?([0-9]{1,7})$/;
const colNum = (s) => { let c = 0; for (const ch of s.toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };
export function area(text) {
  const p = text.split(':');
  if (p.length > 2) return null;
  const a = p[0], b = p.length === 2 ? p[1] : p[0];
  let m1 = CELL.exec(a), m2 = CELL.exec(b);
  if (m1 && m2) {
    const r1 = Number(m1[2]) - 1, c1 = colNum(m1[1]), r2 = Number(m2[2]) - 1, c2 = colNum(m2[1]);
    if (r1 < 0 || r2 < 0 || r1 >= ROWS || r2 >= ROWS || c1 >= COLS || c2 >= COLS) return null;
    return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
  }
  if (p.length !== 2) return null;
  m1 = COL.exec(a); m2 = COL.exec(b);
  if (m1 && m2) { const c1 = colNum(m1[1]), c2 = colNum(m2[1]); if (c1 >= COLS || c2 >= COLS) return null; return { r1: 0, c1: Math.min(c1, c2), r2: ROWS - 1, c2: Math.max(c1, c2) }; }
  m1 = ROW.exec(a); m2 = ROW.exec(b);
  if (m1 && m2) { const r1 = Number(m1[1]) - 1, r2 = Number(m2[1]) - 1; if (r1 < 0 || r2 < 0 || r1 >= ROWS || r2 >= ROWS) return null; return { r1: Math.min(r1, r2), c1: 0, r2: Math.max(r1, r2), c2: COLS - 1 }; }
  return null;
}
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
export const areaText = (a) => (a.r1 === 0 && a.r2 === ROWS - 1 ? `${colName(a.c1)}:${colName(a.c2)}` : a.c1 === 0 && a.c2 === COLS - 1 ? `${a.r1 + 1}:${a.r2 + 1}` : a.r1 === a.r2 && a.c1 === a.c2 ? `${colName(a.c1)}${a.r1 + 1}` : `${colName(a.c1)}${a.r1 + 1}:${colName(a.c2)}${a.r2 + 1}`);
// a sheet name as a formula writes it: in quotes when it holds anything but letters, digits, _ and .
export const sheetRef = (s) => (/^[A-Za-z_\u00c0-\uffff][A-Za-z0-9_.\u00c0-\uffff]*$/.test(s) && !CELL.test(s) && !/^R\d*C\d*$/i.test(s) ? s : `'${s.replace(/'/g, "''")}'`);

const NAME = /^[A-Za-z_\\\u00a1-\uffff][A-Za-z0-9_.\\?\u00a1-\uffff]*$/;
// a table column's name in a structured reference: Col, [Col], [#Data],[Col] (' keeps the next character as it is)
const COL_PLAIN = /^((?:[^[\]']|'.)*)$/s, COL_BRACKET = /^\[((?:[^[\]']|'.)*)\]$/s, COL_DATA = /^\[#Data\],\s*\[((?:[^[\]']|'.)*)\]$/is;
// What a rule's formula names, as the formula is stored (no = in front; one is taken off if a writer put it there):
//   { kind: 'empty' }
//   { kind: 'list', items: [..] }                       a list typed in the rule: "Yes,No" (items split at commas)
//   { kind: 'ref', book, sheet, area, text }            a range; book: '[n]' or a file name of another workbook, sheet:
//                                                       null for the rule's own sheet; area: { r1, c1, r2, c2 } or null
//                                                       when it is #REF!
//   { kind: 'name', book, sheet, name }                 a defined name, maybe of one sheet (Sheet1!Name) or another book
//   { kind: 'table', table, column }                    a table's column: Table1[Col], Table1[[#Data],[Col]], or Table1
//   { kind: 'formula', ref }                            anything else (INDIRECT, OFFSET, &, …): not worked out; ref:
//                                                       whether #REF! is in it (outside text in quotes)
// One pass over the characters: a long formula costs its length.
// which parts of a range as written have no $: a column (relCol) or a row (relRow) that moves from cell to cell
export function relParts(text) {
  const t = String(text);
  return { relCol: /(^|[^$A-Za-z])[A-Za-z]/.test(t), relRow: /(^|[^$0-9])[0-9]/.test(t) };
}
export function parseRef(formula) {
  let f = String(formula == null ? '' : formula).trim();
  if (f[0] === '=') f = f.slice(1).trim();
  if (!f) return { kind: 'empty' };
  // a typed list: one text in quotes ("" a quote inside)
  if (f[0] === '"') {
    let i = 1;
    for (; i < f.length; i++) if (f[i] === '"') { if (f[i + 1] === '"') i++; else break; }
    if (i === f.length - 1) return { kind: 'list', items: f.slice(1, -1).replace(/""/g, '"').split(',') };
  }
  // #REF! outside text in quotes
  let hasRef = false;
  for (let i = 0, inQ = false; i < f.length; i++) {
    const c = f[i];
    if (c === '"') inQ = !inQ;
    else if (!inQ && c === '#' && f.startsWith('#REF!', i)) { hasRef = true; break; }
  }
  // [book] and sheet before !
  let i = 0, book = null, sheet = null;
  if (f[0] === "'") {
    let j = 1, s = '';
    for (; j < f.length; j++) { if (f[j] === "'") { if (f[j + 1] === "'") { s += "'"; j++; continue; } break; } s += f[j]; }
    if (j >= f.length || f[j + 1] !== '!') return { kind: 'formula', ref: hasRef };
    // 'Sheet 1:Sheet 3'!A1: a reference over several sheets (a 3D reference), which a list cannot take its items from
    // as one range: a formula, not a sheet that is missing
    if (/^[^\[]*:/.test(s) && !/[\\/]/.test(s)) return { kind: 'formula', ref: hasRef };
    const m = /^\[([^\]]*)\](.*)$/s.exec(s);
    if (m) { book = m[1]; sheet = m[2]; } else if (/[\\/]/.test(s)) { book = s.replace(/^.*[\\/]/, ''); sheet = ''; } else sheet = s;
    i = j + 2;
  } else {
    const bang = f.indexOf('!');
    if (bang > 0) {
      let pre = f.slice(0, bang);
      const m = /^\[([^\]]*)\](.*)$/s.exec(pre);
      if (m) { book = m[1]; pre = m[2]; }
      if (pre === '' && book !== null) sheet = null; // [1]!Name: a name of another workbook (or of this one, [0])
      else if (NAME.test(pre)) sheet = pre;
      else return { kind: 'formula', ref: hasRef };
      i = bang + 1;
    }
  }
  if (book === '0') book = null; // [0]: this workbook
  const rest = f.slice(i);
  if (rest === '#REF!') return { kind: 'ref', book, sheet, area: null, text: f };
  const a = area(rest);
  if (a) return { kind: 'ref', book, sheet, area: a, text: f, raw: rest, ...relParts(rest) };
  if (book === null && sheet === null) {
    // a table's column: Table1[Col], Table1[[Col]], Table1[[#Data],[Col]], or the table's name alone (below, as a name)
    const t = /^([A-Za-z_\\\u00a1-\uffff][A-Za-z0-9_.\\\u00a1-\uffff]*)\[(.*)\]$/s.exec(rest);
    if (t) {
      // the column's name: Col, [Col] or [#Data],[Col] (' before a character keeps it as it is: '# '[ '] '')
      const inner = t[2];
      const m = COL_PLAIN.exec(inner) || COL_BRACKET.exec(inner) || COL_DATA.exec(inner);
      const col = m && m[1] && !/^#/.test(m[1]) && !/[,:]/.test(m[1].replace(/'./g, '')) ? m[1].replace(/'(.)/g, '$1') : null;
      if (col !== null) return { kind: 'table', table: t[1], column: col };
      return { kind: 'formula', ref: hasRef };
    }
  }
  if (NAME.test(rest) && !/^(TRUE|FALSE)$/i.test(rest) && !/^R\d*C\d*$/i.test(rest)) return { kind: 'name', book, sheet, name: rest };
  return { kind: 'formula', ref: hasRef };
}

// ---------- dates and times of a date or time rule ----------
// value: the number as stored; kind: date or time. 1900 date system (with the day 1900-02-29 that Excel counts) or
// 1904. A value that is not a plain number, or outside 1 to 2,958,465 (9999-12-31) for a date, stays as it is.
const DOUBLE = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const pad = (x) => String(x).padStart(2, '0');
const clock = (secs) => `${pad(Math.floor(secs / 3600))}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}`;
export function serialText(value, kind, date1904) {
  const t = String(value == null ? '' : value).trim();
  if (!DOUBLE.test(t)) return null;
  const v = Number(t);
  if (!isFinite(v)) return null;
  if (kind === 'time') {
    if (v < 0) return null;
    return clock(Math.round(v * 86400));
  }
  let day = Math.floor(v), secs = Math.round((v - day) * 86400);
  if (secs === 86400) { day++; secs = 0; }
  const lo = date1904 ? 0 : 1, hi = date1904 ? 2957003 : 2958465;
  if (day < lo || day > hi) return null;
  let text;
  if (!date1904 && day === 60) text = '1900-02-29';
  else {
    const base = date1904 ? Date.UTC(1904, 0, 1) : day < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
    const d = new Date(base + day * 86400000);
    text = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return secs ? `${text} ${clock(secs)}` : text;
}

// ---------- the reading ----------
export async function readValidations(input, { limits = LIMITS, onProgress = null, onRows = null, rowsLeft = limits.rows, charsLeft = limits.chars } = {}) {
  const L = { ...LIMITS, ...limits };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 512)); } catch { return { error: { code: 'unreadable' } }; }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return compound(src);
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) {
    const t = new TextDecoder().decode(head).replace(/^\ufeff/, '').trimStart().toLowerCase();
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
      if (e.code === 'too-big' && why === 'sheets') return { error: { code: 'sheets', limit: SHEET_LIMITS.sheets } };
      if (e.code === 'too-big' && why === 'strings') return { error: { code: 'strings', limit: SHEET_LIMITS.strings, chars: SHEET_LIMITS.stringChars } };
      if (e.code === 'too-big' && why === 'cells') return { error: { code: 'cells', limit: L.cells } };
      if (e.code === 'too-big' && why === 'gts') return { error: { code: 'gts', limit: L.gts } };
      const over = /expands to \d+ bytes \(limit (\d+)\)/.exec(why);
      if (e.code === 'too-big' && over && Number(over[1]) === L.sheet && L.sheet !== L.part) return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && (why === 'part' || over)) return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'unsupported' && why === 'xlsb') return { error: { code: 'xlsb' } };
      if (e.code === 'unsupported' && why === 'ods') return { error: { code: 'ods' } };
      if (e.code === 'not-a-spreadsheet') return { error: { code: why === 'docx' ? 'docx' : 'no-workbook', detail: why } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      // a tag past the shared XML reader's length (src/sheet-read/xml.js LIMITS.tag): a rule over very many ranges
      // writes them all in one attribute; said as what it is, with the limit, not as a damaged file
      if (e.code === 'damaged' && /^XML: tag too long( or not closed)?$/.test(why)) return { error: { code: 'tag', limit: TAG_LIMIT } };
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

// What the reader counts in one file (each said on the page: src/xlsx-validation-sheet.js NOTES, and the summary line).
// rules: rules found (kept or not); over: rules past the rules kept, counted only; overChars: rules past the
// characters kept, counted only; cut: values cut at LIMITS.text in the list; broken: rules with a problem; x14: rules
// kept in a sheet's extension list; formulas: lists and conditions given by a formula this page does not work out;
// otherBook: lists in another workbook; notLine: lists from cells that are not one row or one column; overlaps: rules
// over a cell another rule of the sheet covers too; overlapUnchecked: sheets with more ranges than LIMITS.overlap, not
// compared; alertOff: rules whose error alert is off; promptOff: rules with an input message that is turned off;
// messageOnly: rules of any value with only a message; noCheck: rules of any value with no message either;
// emptyLists: rules whose list takes its items from cells that hold no value; hiddenRules: rules on hidden sheets; unreadSheets: sheets listed with no part, or a part of a kind not read;
// chartSheets: chart sheets; itemsOver: list sources with more items than LIMITS.items (the rest counted);
// itemChars: list sources whose items stopped at LIMITS.itemChars; order: list sources whose items could not be put
// in order (the rows of their sheet are not in order in the file); missingParts: tables or linked files named but
// not in the file; relative: rules over more than one cell whose reference has no $ for a row or column that moves
// over the rule's cells; relNames: lists through a name whose range has no $ (items not listed); noValue: rules whose
// list takes items from cells some of which hold a formula saved without its value.
export const newCounts = () => ({ rules: 0, over: 0, overChars: 0, cut: 0, broken: 0, emptyLists: 0, x14: 0, formulas: 0, otherBook: 0, notLine: 0, overlaps: 0, overlapUnchecked: 0, alertOff: 0, promptOff: 0, messageOnly: 0, noCheck: 0, hiddenRules: 0, unreadSheets: 0, chartSheets: 0, itemsOver: 0, itemChars: 0, order: 0, missingParts: 0, relative: 0, relNames: 0, noValue: 0 });

const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
const BOOL = (v) => v === '1' || v === 'true';
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target[0] === '#') return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const CT_MAIN = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'xltx',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'xlsm',
  'application/vnd.ms-excel.template.macroEnabled.main+xml': 'xltm',
};
const cut = (s, n) => { if (s.length <= n) return s; let m = n; const c = s.charCodeAt(m - 1); if (c >= 0xd800 && c <= 0xdbff) m--; return s.slice(0, m); };
const lower = (s) => s.toLowerCase();

class Reader {
  constructor(src, L, onProgress, onRows, rowsLeft, charsLeft) {
    this.src = src; this.L = L; this.onProgress = onProgress; this.onRows = onRows;
    this.keep = Math.max(0, rowsLeft); this.keepChars = Math.max(0, charsLeft);
    this.rows = []; this.batch = [];
    this.counts = newCounts();
    this.overlapUsed = 0; // ranges compared so far in this file (LIMITS.overlap holds for the file too)
    this.sources = []; this.sourceKey = new Map();
    this.itemChars = 0;
    this.done = 0; this.total = 0; this.part = 0; this.parts = 0;
    this.totals = tally({ unpacked: { limit: L.unpacked, code: 'unpacked' } });
    this.rule = 0;
  }

  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) || null : null; }
  parse(bytes, handler) { parse(bytes, handler, this.L.gts); }
  async whole(path, counted = true) {
    const e = this.entry(path);
    if (!e) return null;
    if (e.usize > this.L.part) throw new ReadError('too-big', 'part');
    const b = await entryBytes(this.src, e, this.L.part, { ...ZIP_LIMITS, entries: this.L.entries });
    if (counted && this.planned) { this.begin(path); this.step(e.usize); }
    return b;
  }
  async rels(part) {
    const out = new Map();
    const b = await this.whole(relsOf(part), false);
    if (b) this.parse(b, { open: (n, a) => { if (n === 'Relationship' && a.Id !== undefined) out.set(a.Id, { type: String(a.Type || '').replace(/^.*\//, ''), external: a.TargetMode === 'External', target: a.Target || '', path: a.TargetMode === 'External' ? null : partPath(part, a.Target || '') }); }, close() {}, text() {} });
    return out;
  }
  step(n) {
    this.done += n;
    if (this.onProgress && this.planned) this.onProgress({ what: 'part', part: this.part, parts: this.parts, name: this.partName, done: Math.min(this.done, this.total), total: this.total });
  }
  begin(path) { this.part++; this.partName = path; }

  // ---------- the order of the work ----------
  async run() {
    this.zip = await openZip(this.src, { ...ZIP_LIMITS, entries: this.L.entries });
    const has = (n) => this.zip.entries.has(n.toLowerCase());
    if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
    if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
    // content types and the workbook part
    const types = new Map();
    const ct = await this.whole('[Content_Types].xml', false);
    if (ct) this.parse(ct, { open: (n, a) => { if (n === 'Override' && a.PartName) types.set(lower(a.PartName.replace(/^\//, '')), a.ContentType || ''); }, close() {}, text() {} });
    const root = await this.rels('');
    const main = [...root.values()].find((r) => r.type === 'officeDocument' && r.path);
    const wbPath = main && this.entry(main.path) ? main.path : has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
    if (!wbPath) throw new ReadError('not-a-spreadsheet', 'no workbook part');
    const wct = types.get(lower(wbPath)) || '';
    if (/sheet\.binary/i.test(wct) || /\.bin$/i.test(wbPath)) throw new ReadError('unsupported', 'xlsb');
    if (/wordprocessingml|presentationml/i.test(wct)) throw new ReadError('not-a-spreadsheet', 'docx');
    this.format = CT_MAIN[wct] || 'xlsx';
    this.wbRels = await this.rels(wbPath);
    await this.workbook(wbPath);

    // the plan: every sheet twice (its rules, then the cells its lists take items from: a sheet no list takes items
    // from is counted as read the second time at once), the workbook and shared strings and styles, the relationships
    // of each sheet, and the tables and linked-file parts of the file; all sizes from the ZIP, so the count of bytes has
    // its total before a sheet is read and does not change
    const plan = [];
    for (const [k, sh] of this.sheets.entries()) {
      if (sh.kind === 'chart') { this.counts.chartSheets++; continue; }
      if (sh.kind === 'missing' || sh.kind === 'other' || !sh.path) { this.counts.unreadSheets++; continue; }
      const e = this.entry(sh.path);
      if (!e) { this.counts.unreadSheets++; sh.kind = 'missing'; continue; }
      if (e.usize > this.L.sheet) throw new ReadError('too-big', 'sheet');
      this.totals.add('unpacked', e.usize, { part: sh.path });
      const re = this.entry(relsOf(sh.path));
      plan.push({ sh, k, path: sh.path, size: e.usize, relsSize: re ? re.usize : 0 });
    }
    const extra = new Map(); // parts read whole that count: workbook, shared strings, styles, sheet relationships, tables, links
    const put = (p) => { const e = this.entry(p); if (e && !extra.has(lower(p))) { extra.set(lower(p), e.usize); this.totals.add('unpacked', e.usize, { part: p }); } };
    put(wbPath);
    for (const r of this.wbRels.values()) if ((r.type === 'sharedStrings' || r.type === 'styles' || r.type === 'externalLink') && r.path) put(r.path);
    for (const p of plan) if (p.relsSize) put(relsOf(p.path));
    for (const k of this.zip.entries.keys()) if (/^xl\/tables\/[^/]+\.xml$/.test(k)) put(k);
    this.total = plan.reduce((a, p) => a + p.size * 2, 0) + [...extra.values()].reduce((a, b) => a + b, 0);
    this.parts = plan.length * 2 + extra.size;
    this.planned = true;
    this.left = extra; // parts of the plan not read yet: counted as read at the end
    if (this.onProgress) this.onProgress({ what: 'part', part: 0, parts: this.parts, name: '', done: 0, total: this.total });
    this.readPart(wbPath);

    // the files of the workbook's list of linked files (a list can be in one), the tables of every sheet (a list can
    // name a table's column on any sheet), then each sheet's rules
    this.links = [];
    for (let n = 1; n <= this.linkIds.length; n++) this.links.push(await this.linkFile(n));
    this.tables = new Map();
    for (const p of plan) {
      if (!p.relsSize) continue;
      p.rels = await this.rels(p.path);
      this.readPart(relsOf(p.path));
      for (const r of p.rels.values()) if (r.type === 'table' && r.path) await this.table(r.path, p.k);
    }
    for (const p of plan) {
      await this.sheetRules(p);
      this.flush();
    }
    // the linked files a rule names, then the cells the lists take their items from
    await this.cellsOfSources(plan);
    for (const [k, n] of this.left) { this.begin(k); this.step(n); }
    this.left.clear();
    this.flush();
  }
  readPart(path) { const k = lower(path); if (this.left.has(k)) { this.begin(path); this.step(this.left.get(k)); this.left.delete(k); } }

  // ---------- workbook.xml: the date system, the sheets, the names and the list of linked files ----------
  async workbook(wbPath) {
    const b = await this.whole(wbPath, false);
    this.sheets = []; this.names = []; this.linkIds = []; this.date1904 = false;
    let name = null, text = [];
    this.parse(b, {
      open: (n, a) => {
        if (n === 'workbookPr') this.date1904 = BOOL(a.date1904);
        else if (n === 'sheet') {
          if (this.sheets.length >= SHEET_LIMITS.sheets) throw new ReadError('too-big', 'sheets');
          const rel = this.wbRels.get(idOf(a));
          const kind = !rel || !rel.path ? 'missing' : rel.type === 'worksheet' ? 'worksheet' : rel.type === 'chartsheet' ? 'chart' : rel.type === 'dialogsheet' ? 'dialog' : /macrosheet/i.test(rel.type) ? 'macro' : 'other';
          this.sheets.push({ name: unescapeX(a.name || ''), state: a.state === 'hidden' || a.state === 'veryHidden' ? a.state : 'visible', kind, path: rel ? rel.path : null });
        } else if (n === 'definedName') { name = { name: a.name || '', local: a.localSheetId !== undefined && /^\d+$/.test(a.localSheetId) ? Number(a.localSheetId) : null }; text = []; }
        else if (n === 'externalReference') this.linkIds.push(idOf(a));
      },
      close: (n) => { if (n === 'definedName' && name) { name.ref = text.join(''); this.names.push(name); name = null; } },
      text: (t) => { if (name && text.length < 4096) text.push(t); },
    });
    if (!this.sheets.length) throw new ReadError('damaged', 'the workbook lists no sheets');
    // names by their name in capitals (Excel's names do not tell capitals from small letters): a sheet's own, then the
    // workbook's; the first of two with the same name and scope is used
    this.nameMap = new Map();
    for (const nm of this.names) {
      const key = (nm.local === null ? '*' : nm.local) + '\u0000' + nm.name.toUpperCase();
      if (!this.nameMap.has(key)) this.nameMap.set(key, nm);
    }
    this.sheetByName = new Map();
    this.sheets.forEach((s, k) => { const key = s.name.toUpperCase(); if (!this.sheetByName.has(key)) this.sheetByName.set(key, k); });
  }

  // ---------- a table: its name, range and columns ----------
  async table(path, sheet) {
    const b = await this.whole(path, false);
    if (!b) { this.counts.missingParts++; return; }
    this.readPart(path);
    const t = { sheet, name: '', ref: null, head: 1, totals: 0, columns: [] };
    this.parse(b, { open: (n, a) => {
      if (n === 'table') { t.name = a.displayName || a.name || ''; t.ref = a.ref || null; t.head = a.headerRowCount !== undefined ? Number(a.headerRowCount) || 0 : 1; t.totals = a.totalsRowCount !== undefined ? Number(a.totalsRowCount) || 0 : 0; }
      else if (n === 'tableColumn' && t.columns.length < COLS) t.columns.push(unescapeX(a.name || ''));
    }, close() {}, text() {} });
    if (t.name && !this.tables.has(t.name.toUpperCase())) this.tables.set(t.name.toUpperCase(), t);
  }

  // ---------- a worksheet's rules (first reading) ----------
  async sheetRules(p) {
    const sh = p.sh, self = this, L = this.L;
    const rules = [];
    let ext = 0, dv = null, collect = null, prompts = true;
    // counts the ranges of an sqref as its text comes: a range starts at a character that is not white space after one
    // that is (or at the start)
    const h = {
      open(n, a) {
        if (n === 'ext') ext++;
        else if (n === 'dataValidations') { if (!ext && BOOL(a.disablePrompts)) prompts = false; }
        else if (n === 'dataValidation') {
          dv = { from: ext ? 'x14' : 'main', a, sqref: [], sqLen: 0, sqCut: false, ranges: 0, sp: true, f1: null, f2: null };
          if (a.sqref !== undefined) h.sq(a.sqref);
        } else if (dv && (n === 'formula1' || n === 'formula2')) collect = { k: n === 'formula1' ? 'f1' : 'f2', parts: [], len: 0 };
        else if (dv && n === 'sqref') collect = { k: 'sq' };
      },
      sq(t) {
        for (let i = 0; i < t.length; i++) { const w = t.charCodeAt(i) <= 32; if (!w && dv.sp) dv.ranges++; dv.sp = w; }
        if (dv.sqLen < L.text + 1) { const s = t.slice(0, L.text + 1 - dv.sqLen); dv.sqref.push(s); dv.sqLen += s.length; }
      },
      close(n) {
        if (n === 'ext') ext--;
        else if (collect && (n === 'formula1' || n === 'formula2') && collect.k !== 'sq') { dv[collect.k] = collect.parts.join(''); collect = null; }
        else if (collect && n === 'sqref') { collect = null; dv.sp = true; }
        else if (n === 'dataValidation' && dv) { rules.push(dv); dv = null; }
      },
      text(t) {
        if (!collect) return;
        if (collect.k === 'sq') { h.sq(t); return; }
        if (collect.len < L.text + 1) { const s = t.slice(0, L.text + 1 - collect.len); collect.parts.push(s); collect.len += s.length; }
      },
    };
    this.begin(p.path);
    await this.stream(p, h);
    // the rows of this sheet's rules, in the order of the file
    const out = rules.map((r) => this.row(r, sh, p.k, prompts));
    this.overlaps(out, rules);
    for (const row of out) this.add(row);
  }

  // the bytes of a sheet through the guard and the tokenizer; stop() ends the reading early (the bytes left are counted)
  async stream(p, h, stop = null) {
    const e = this.entry(p.path);
    let tok = null, dec = null, guard = null, k = 0, read = 0;
    for await (const chunk of entryChunks(this.src, e, this.L.sheet, { ...ZIP_LIMITS, entries: this.L.entries })) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); guard = gtGuard(this.L.gts); }
      tok.feed(guard(dec.decode(chunk, { stream: true })));
      read += chunk.length;
      this.step(chunk.length);
      if ((++k & 7) === 0) this.flush();
      if (stop && stop()) { this.step(e.usize - read); return; }
    }
    if (!tok) throw new ReadError('damaged', `${p.path} is empty`);
    tok.feed(guard(dec.decode()));
    tok.end();
  }

  // one rule as a row: its words are made by src/xlsx-validation-sheet.js from these fields
  row(r, sh, k, prompts) {
    const a = r.a, L = this.L, problems = [], flags = [];
    let sqref = r.sqref.join('');
    if (sqref.length > L.text) { sqref = cut(sqref, L.text); flags.push(['cut']); }
    const type = a.type === undefined ? 'none' : a.type;
    const op = a.operator === undefined ? 'between' : a.operator;
    const f1 = r.f1 === null ? '' : r.f1, f2 = r.f2 === null ? '' : r.f2;
    const row = {
      n: ++this.rule, sheet: sh.name, state: sh.state, range: sqref.trim().split(/\s+/).filter(Boolean).join(' '), ranges: r.ranges, type, op, f1, f2,
      blank: BOOL(a.allowBlank), arrow: type === 'list' ? !BOOL(a.showDropDown) : null,
      prompt: { show: BOOL(a.showInputMessage) && prompts, title: unescapeX(a.promptTitle || ''), text: unescapeX(a.prompt || '') },
      alert: { show: BOOL(a.showErrorMessage), style: a.errorStyle || 'stop', title: unescapeX(a.errorTitle || ''), text: unescapeX(a.error || '') },
      from: r.from, source: '', where: '', src: null, d1904: this.date1904, problems, flags,
    };
    if (r.from === 'x14') { flags.push(['x14']); this.counts.x14++; }
    if (sh.state !== 'visible') { flags.push(['hidden', sh.state]); this.counts.hiddenRules++; }
    if (!TYPES.includes(type)) flags.push(['type']);
    else if (type !== 'none' && type !== 'list' && type !== 'custom' && !OPERATORS.includes(op)) flags.push(['op']);
    const hasPrompt = !!(row.prompt.title || row.prompt.text), hasAlert = !!(row.alert.title || row.alert.text);
    if (type === 'none') {
      if (hasPrompt || hasAlert) { flags.push(['message']); this.counts.messageOnly++; } else { flags.push(['nocheck']); this.counts.noCheck++; }
    } else if (!row.alert.show) { flags.push(['alert-off']); this.counts.alertOff++; }
    if (hasPrompt && !row.prompt.show) { flags.push([prompts ? 'prompt-off' : 'prompts-off']); this.counts.promptOff++; }
    // the formulas: what they name, and what is broken in them
    if (type === 'list') this.listSource(row, f1, k);
    else if (type !== 'none') {
      for (const f of type === 'custom' ? [f1] : op === 'between' || op === 'notBetween' ? [f1, f2] : [f1]) this.check(row, f, k);
    }
    // a table with no data rows is an empty list, not a broken one
    if (problems.some((x) => x[0] !== 'no-rows')) this.counts.broken++;
    else if (problems.length) this.counts.emptyLists++;
    return row;
  }

  // a formula of a rule that is not a list: #REF!, a name that is not there, a sheet that is not there
  check(row, f, k) {
    const p = parseRef(f);
    if (p.kind === 'formula') { if (p.ref) this.problem(row, ['ref']); }
    else if (p.kind === 'ref') {
      if (!p.area) this.problem(row, ['ref']);
      else if (p.book === null && p.sheet !== null && !this.sheetByName.has(p.sheet.toUpperCase())) this.problem(row, ['no-sheet', p.sheet]);
      else this.relative(row, p);
    }
    else if (p.kind === 'name' && p.book === null) { const r = this.name(p, k); if (r.missing) this.problem(row, ['no-name', p.name]); else if (r.missingSheet) this.problem(row, ['no-sheet', p.sheet]); }
  }
  // a reference with no $ for a row (column) in a rule over more than one row (column): Excel moves it from cell to
  // cell, so what the file writes holds for one cell of the range only; said once per rule
  relative(row, p) {
    if (!(p.relRow || p.relCol) || row.flags.some((f) => f[0] === 'relative')) return;
    const as = row.range.split(' ').map(area).filter(Boolean);
    const rows = as.some((a) => a.r1 !== a.r2) || new Set(as.map((a) => a.r1)).size > 1;
    const cols = as.some((a) => a.c1 !== a.c2) || new Set(as.map((a) => a.c1)).size > 1;
    if ((p.relRow && rows) || (p.relCol && cols)) { row.flags.push(['relative']); this.counts.relative++; }
  }
  problem(row, p) { if (!row.problems.some((x) => x[0] === p[0] && x[1] === p[1])) row.problems.push(p); }

  // a defined name as a rule sees it: the name of the rule's sheet first, then the workbook's (a name written with a
  // sheet before it, Sheet1!Name, is that sheet's)
  name(p, k) {
    if (p.sheet !== null) {
      const s = this.sheetByName.get(p.sheet.toUpperCase());
      if (s === undefined) return { missingSheet: true };
      const nm = this.nameMap.get(s + '\u0000' + p.name.toUpperCase()) || this.nameMap.get(s + '\u0000_XLNM.' + p.name.toUpperCase());
      return nm ? { nm } : { missing: true };
    }
    // (a built-in name such as Print_Area is kept in the workbook as _xlnm.Print_Area)
    const up = p.name.toUpperCase();
    const nm = this.nameMap.get(k + '\u0000' + up) || this.nameMap.get('*\u0000' + up) || this.nameMap.get(k + '\u0000_XLNM.' + up) || this.nameMap.get('*\u0000_XLNM.' + up);
    if (nm) return { nm };
    if (this.tables.has(p.name.toUpperCase())) return { table: this.tables.get(p.name.toUpperCase()) };
    return { missing: true };
  }

  // the list of a list rule: where it is, and the source of its items
  listSource(row, f1, k) {
    let p = parseRef(f1), via = [], sheet = k, depth = 0;
    row.source = f1;
    for (;;) {
      if (p.kind === 'empty') { this.problem(row, ['no-list']); return; }
      if (p.kind === 'list') {
        row.where = 'typed';
        row.src = this.source('typed\u0000' + p.items.join(','), () => {
          const s = { kind: 'typed', where: '', items: [], count: p.items.length, cells: p.items.length, empty: 0, done: true };
          for (const x of p.items) this.item(s, x);
          return s;
        });
        return;
      }
      if (p.kind === 'formula') {
        if (p.ref) this.problem(row, ['ref']);
        else { row.flags.push(['formula']); this.counts.formulas++; }
        row.where = via.length ? via.join(' → ') : '';
        return;
      }
      if (p.kind === 'name' || (p.kind === 'ref' && p.book !== null) || p.kind === 'table') {
        if (p.kind !== 'table' && p.book !== null) { this.otherBook(row, p.book); return; }
        let target;
        if (p.kind === 'table') target = { table: this.tables.get(p.table.toUpperCase()), column: p.column };
        else target = this.name(p, sheet);
        if (target.missingSheet) { this.problem(row, ['no-sheet', p.sheet]); return; }
        if (target.missing) { this.problem(row, ['no-name', p.name]); return; }
        if (p.kind === 'table' && !target.table) { this.problem(row, ['no-name', p.table]); return; }
        if (target.table) {
          const t = target.table, col = target.column;
          const r = t.ref && area(t.ref);
          if (!t.colIndex) { t.colIndex = new Map(); t.columns.forEach((c, i) => { const u = c.toUpperCase(); if (!t.colIndex.has(u)) t.colIndex.set(u, i); }); }
          const ci = col === undefined || col === null ? (t.columns.length === 1 ? 0 : -1) : (t.colIndex.has(col.toUpperCase()) ? t.colIndex.get(col.toUpperCase()) : -1);
          if (col !== undefined && col !== null && ci < 0) { this.problem(row, ['no-column', `${t.name}[${col}]`]); return; }
          if (!r) { this.problem(row, ['ref']); return; }
          const body = { r1: r.r1 + t.head, r2: r.r2 - t.totals, c1: ci < 0 ? r.c1 : r.c1 + ci, c2: ci < 0 ? r.c2 : r.c1 + ci };
          via.push(p.kind === 'table' ? `${t.name}[${ci >= 0 ? t.columns[ci] : col}]` : p.name); // (the column as the table names it)
          if (body.r2 < body.r1) { this.problem(row, ['no-rows']); row.where = via.join(' → '); return; }
          this.cellsSource(row, t.sheet, body, via);
          return;
        }
        // a name: what it refers to, read the same way (a name of a name too, eight deep at most)
        via.push(p.name);
        if (++depth > 8) { row.flags.push(['formula']); this.counts.formulas++; row.where = via.join(' → '); return; }
        const nm = target.nm;
        if (nm.local !== null) sheet = nm.local;
        const q = parseRef(nm.ref);
        if (q.kind === 'ref' && !q.area) { this.problem(row, ['name-ref', p.name]); row.where = via.join(' → '); return; }
        if (q.kind === 'formula' && q.ref) { this.problem(row, ['name-ref', p.name]); row.where = via.join(' → '); return; }
        if (q.kind === 'empty') { this.problem(row, ['name-ref', p.name]); row.where = via.join(' → '); return; }
        // a name whose range has no $: it moves with the cell that uses it, from a cell this page does not know for
        // sure, so its items are not listed
        if (q.kind === 'ref' && q.area && q.book === null && (q.relRow || q.relCol)) {
          row.flags.push(['name-rel', p.name]); this.counts.relNames++;
          row.where = `${via.join(' → ')} → ${q.sheet !== null ? sheetRef(q.sheet) + '!' : ''}${q.raw}`;
          return;
        }
        p = q;
        continue;
      }
      // a range
      if (!p.area) { this.problem(row, ['ref']); return; }
      let s = sheet;
      if (p.sheet !== null) {
        s = this.sheetByName.get(p.sheet.toUpperCase());
        if (s === undefined) { this.problem(row, ['no-sheet', p.sheet]); row.where = via.join(' → '); return; }
      }
      if (!via.length) this.relative(row, p);
      this.cellsSource(row, s, p.area, via, p.raw);
      return;
    }
  }
  // a list in another workbook: [n] stands for the n-th file of the workbook's list of linked files; its items are
  // not read (the file is not here)
  otherBook(row, book) {
    let file = book;
    if (/^\d+$/.test(book)) {
      const n = Number(book);
      if (!(n >= 1 && n <= this.links.length)) { this.problem(row, ['no-link', `[${book}]`]); return; }
      file = this.links[n - 1] || `[${n}]`;
    }
    row.flags.push(['book', file]); this.counts.otherBook++;
  }
  // a list from cells: one source for each sheet and range, read in the second reading
  // (where: the range as the file writes it, with its $, after the sheet's name)
  cellsSource(row, s, a, via, raw) {
    const sh = this.sheets[s];
    const where = `${sheetRef(sh.name)}!${raw || areaText(a)}`;
    row.where = via.length ? `${via.join(' → ')} → ${where}` : where;
    if (a.r1 !== a.r2 && a.c1 !== a.c2) { row.flags.push(['not-line']); this.counts.notLine++; return; }
    if (sh.kind !== 'worksheet' && sh.kind !== 'macro' && sh.kind !== 'dialog') { this.problem(row, ['no-cells', sh.name]); return; }
    row.src = this.source(`${s}\u0000${a.r1},${a.c1},${a.r2},${a.c2}`, // (one source per sheet and range, however its $ are written: read once; the Items sheet names it as its first rule writes it)
       () => ({ kind: 'cells', where, sheet: s, area: a, items: [], count: 0, cells: (a.r2 - a.r1 + 1) * (a.c2 - a.c1 + 1), empty: 0, noValue: 0, done: false }));
  }
  source(key, make) {
    let id = this.sourceKey.get(key);
    if (id === undefined) { const s = make(); s.id = id = this.sources.length; s.rules = 0; this.sources.push(s); this.sourceKey.set(key, id); }
    this.sources[id].rules++;
    return id;
  }
  // an item kept, while the items of one source and the characters of all items allow
  item(s, text) {
    if (s.items.length >= this.L.items) { if (!s.over) { s.over = true; this.counts.itemsOver++; } return false; }
    const n = Math.max(1, text.length);
    // the items of one file (LIMITS.itemChars), and no more than the characters the run still keeps for rules (the page
    // takes the items of a file off what it keeps once the file is read: result itemChars)
    if (this.itemChars + n > this.L.itemChars || this.itemChars + n > this.keepChars) { if (!s.charsOver) { s.charsOver = true; this.counts.itemChars++; } return false; }
    this.itemChars += n;
    let t = text;
    if (t.length > this.L.text) { t = cut(t, this.L.text); s.cut = (s.cut || 0) + 1; this.counts.cut++; }
    s.items.push(t);
    return true;
  }

  // ---------- cells two rules of one sheet both cover ----------
  // Every range of the sheet's rules, sorted by first row; a range is compared with the ranges still open at its first
  // row. Two ranges of one rule are not compared. More than LIMITS.overlap ranges: not compared, counted.
  overlaps(rows, rules) {
    const rects = [];
    for (let i = 0; i < rows.length; i++) {
      for (const t of rows[i].range.split(' ')) {
        if (!t) continue;
        if (rects.length >= this.L.overlap || this.overlapUsed + rects.length >= this.L.overlap) { if (rows.length > 1) this.counts.overlapUnchecked++; return; }
        const a = area(t);
        if (a) rects.push({ ...a, i, t });
      }
    }
    this.overlapUsed += rects.length;
    rects.sort((x, y) => x.r1 - y.r1);
    let open = [];
    const hit = new Map();
    for (const x of rects) {
      if (open.length && open.some((o) => o.r2 < x.r1)) open = open.filter((o) => o.r2 >= x.r1);
      for (const o of open) {
        if (o.i === x.i || o.c2 < x.c1 || o.c1 > x.c2) continue;
        if (!hit.has(x.i)) hit.set(x.i, o.i);
        if (!hit.has(o.i)) hit.set(o.i, x.i);
      }
      open.push(x);
    }
    for (const [i, j] of hit) { rows[i].flags.push(['overlap', rows[j].range.split(' ')[0] + (rows[j].ranges > 1 ? ' …' : '')]); this.counts.overlaps++; }
  }

  // one row; past the rows or characters kept it is counted only
  add(row) {
    this.counts.rules++;
    if (this.keep <= 0) { this.counts.over++; return; }
    let chars = 0;
    const fit = (s) => { s = s == null ? '' : String(s); if (s.length > this.L.text) { s = cut(s, this.L.text); if (!row.flags.some((f) => f[0] === 'cut')) row.flags.push(['cut']); this.counts.cut++; } chars += s.length; return s; };
    row.f1 = fit(row.f1); row.f2 = fit(row.f2); row.source = fit(row.source); row.where = fit(row.where);
    for (const o of [row.prompt, row.alert]) { o.title = fit(o.title); o.text = fit(o.text); }
    chars += row.range.length;
    if (chars > this.keepChars) { this.counts.overChars++; return; }
    this.keep--; this.keepChars -= chars;
    if (this.onRows) { this.batch.push(row); if (this.batch.length >= 1000) this.flush(); } else this.rows.push(row);
  }
  flush() { if (this.onRows && this.batch.length) { this.onRows(this.batch); this.batch = []; } }


  // ---------- the second reading: the items of the lists that take them from cells ----------
  async cellsOfSources(plan) {
    const bySheet = new Map();
    for (const s of this.sources) if (s.kind === 'cells') { if (!bySheet.has(s.sheet)) bySheet.set(s.sheet, []); bySheet.get(s.sheet).push(s); }
    if (bySheet.size) await this.sharedText();
    for (const p of plan) {
      const list = bySheet.get(p.k);
      if (!list) { this.begin(p.path); this.step(p.size); continue; }
      await this.cells(p, list);
      this.flush();
    }
    for (const s of this.sources) {
      if (s.kind !== 'cells' || !s.done) continue;
      if (s.noValue) this.counts.noValue += s.rules;
      else if (s.count === 0) { s.empty = s.cells; this.counts.emptyLists += s.rules; }
    }
  }
  // the file the n-th part of the list of linked files names (externalBook, or an OLE link), or null
  async linkFile(n) {
    const rel = this.wbRels.get(this.linkIds[n - 1]);
    if (!rel || !rel.path || !this.entry(rel.path)) { this.counts.missingParts++; return null; }
    const b = await this.whole(rel.path, false);
    this.readPart(rel.path);
    const rels = await this.rels(rel.path);
    let target = null;
    this.parse(b, { open: (nn, a) => { if (target === null && (nn === 'externalBook' || nn === 'oleLink')) { const r = rels.get(idOf(a)); target = r ? r.target : ''; } }, close() {}, text() {} });
    return target || null;
  }
  // shared strings and number formats, for the text a source cell shows (src/sheet-read/xlsx.js makeCell)
  async sharedText() {
    const doc = { limits: { ...SHEET_LIMITS, text: this.L.text }, sst: [], xf: [], fmts: {}, date1904: this.date1904 };
    this.doc = doc;
    for (const r of this.wbRels.values()) {
      if (!r.path) continue;
      if (r.type === 'styles') {
        const b = await this.whole(r.path, false);
        this.readPart(r.path);
        let inXfs = false;
        if (b) this.parse(b, {
          open: (n, a) => {
            if (n === 'numFmt' && a.numFmtId !== undefined) doc.fmts[Number(a.numFmtId)] = unescapeX(a.formatCode || '');
            else if (n === 'cellXfs') inXfs = true;
            else if (n === 'xf' && inXfs) doc.xf.push(a.numFmtId !== undefined ? Number(a.numFmtId) : 0);
          },
          close: (n) => { if (n === 'cellXfs') inXfs = false; },
          text() {},
        });
      } else if (r.type === 'sharedStrings') {
        const b = await this.whole(r.path, false);
        this.readPart(r.path);
        let inSi = false, skip = 0, inT = false, cur = [], len = 0, chars = 0;
        if (b) this.parse(b, {
          open: (n) => { if (n === 'si') { inSi = true; cur = []; len = 0; } else if (n === 'rPh' || n === 'phoneticPr') skip++; else if (n === 't' && inSi && !skip) inT = true; },
          close: (n) => {
            if (n === 't') inT = false;
            else if (n === 'rPh' || n === 'phoneticPr') skip--;
            else if (n === 'si') {
              if (doc.sst.length >= SHEET_LIMITS.strings) throw new ReadError('too-big', 'strings');
              const s = cut(unescapeX(cur.join('')), this.L.text);
              chars += s.length;
              if (chars > SHEET_LIMITS.stringChars) throw new ReadError('too-big', 'strings');
              doc.sst.push(s); inSi = false;
            }
          },
          text: (t) => { if (inT && len <= this.L.text * 4) { cur.push(t); len += t.length; } },
        });
      }
    }
  }

  // The cells of one sheet that its sources cover. A source is one column (or one cell) or one row. For each column
  // (and row) the sources are kept in order of their first row (column); while the rows come in order, a source is open
  // from its first row and takes the text of each cell with a value until it holds LIMITS.items or its last row is
  // passed, so a cell costs the sources open at it that still take items. The count of cells with a value in each
  // source comes from the row numbers of the values of its column (or the column numbers of its row), sorted, so it is
  // right also when the rows are not in order (then its items are not listed, and that is counted). The whole sheet is
  // read: a sheet's rows may come in any order, so no row is passed over.
  async cells(p, list) {
    const doc = this.doc, L = this.L;
    const byCol = new Map(), byRow = new Map();
    for (const s of list) {
      const a = s.area, vertical = a.c1 === a.c2;
      const map = vertical ? byCol : byRow, key = vertical ? a.c1 : a.r1;
      if (!map.has(key)) map.set(key, { iv: [], p: 0, open: [], at: [], lo: Infinity, hi: -1, last: -1 });
      const g = map.get(key);
      g.iv.push({ s, from: vertical ? a.r1 : a.c1, to: vertical ? a.r2 : a.c2 });
      g.lo = Math.min(g.lo, vertical ? a.r1 : a.c1); g.hi = Math.max(g.hi, vertical ? a.r2 : a.c2);
    }
    for (const g of [...byCol.values(), ...byRow.values()]) g.iv.sort((x, y) => x.from - y.from);
    let row = -1, nextCol = 0, past = false, cells = 0;
    let cType = 'n', cS = 0, raw = [], rawLen = 0, hasV = false, hasF = false, inIs = false, skip = 0, collect = false, want = false, col = 0;
    let gRow = null;
    const take = (g, at, text) => {
      // the sources of this column (row) that start at or before here open; those past their end close; each open one
      // takes the text while it takes items
      while (g.p < g.iv.length && g.iv[g.p].from <= at) { const x = g.iv[g.p++]; if (!x.s.full) g.open.push(x); }
      for (let i = g.open.length - 1; i >= 0; i--) {
        const x = g.open[i];
        if (x.to < at || x.s.full) { g.open[i] = g.open[g.open.length - 1]; g.open.pop(); continue; }
        if (!this.item(x.s, text)) { x.s.full = true; g.open[i] = g.open[g.open.length - 1]; g.open.pop(); }
      }
    };
    // a value at row (or column) at of a group: its number kept for the count; its text to the open sources while the
    // numbers of the group come in order (a number not after the one before, the same cell twice included, sorts the
    // group at the end and leaves its items out)
    const record = (g, at, text) => {
      if (at < g.lo || at > g.hi) return;
      if (++cells > L.cells) throw new ReadError('too-big', 'cells');
      g.at.push(at);
      if (at > g.last) g.last = at; else g.unsorted = true;
      if (!g.unsorted) take(g, at, text);
    };
    // a formula cell saved without its value (a writer that leaves the calculation to the spreadsheet): its place kept,
    // to say how many of a source's cells this page does not know
    const noValue = (g, at) => { if (at >= g.lo && at <= g.hi) (g.fat || (g.fat = [])).push(at); };
    const h = {
      open(n, a) {
        if (n === 'row') {
          // (a row whose number is not a row number, or past the last row, is not read: its cells are no source's)
          const r = a.r !== undefined ? Number(a.r) - 1 : row + 1;
          row = Number.isInteger(r) && r >= 0 && r < ROWS ? r : -1;
          nextCol = 0;
          gRow = row >= 0 ? byRow.get(row) || null : null;
        } else if (n === 'c') {
          const c = a.r ? colOfRef(a.r) : nextCol;
          col = c; nextCol = c + 1;
          want = row >= 0 && c >= 0 && c < COLS && (byCol.has(c) || !!gRow);
          cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; raw = []; rawLen = 0; hasV = false; hasF = false;
        } else if (n === 'v') { collect = want; hasV = true; }
        else if (n === 'is') inIs = true;
        else if (n === 't') { if (inIs && !skip) { collect = want; hasV = true; } }
        else if (n === 'rPh') skip++;
        else if (n === 'f') hasF = true;
      },
      close(n) {
        if (n === 'v' || n === 't') collect = false;
        else if (n === 'c') {
          if (want && hasF && !hasV) { const gc = byCol.get(col); if (gc) noValue(gc, row); if (gRow) noValue(gRow, col); return; }
          if (!want || !hasV) return;
          const cell = makeCell(doc, raw.join(''), cType, cS, hasF, true);
          if (!cell) return;
          const text = textOf(cell);
          const gc = byCol.get(col);
          if (gc) record(gc, row, text);
          if (gRow) record(gRow, col, text);
        } else if (n === 'is') inIs = false;
        else if (n === 'rPh') skip--;
        else if (n === 'sheetData') past = true; // (a sheet holds one sheetData: no cell after it)
      },
      text(t) { if (collect && rawLen <= SHEET_LIMITS.text * 4) { raw.push(t); rawLen += t.length; } },
    };
    this.begin(p.path);
    await this.stream(p, h, () => past);
    // the counts: the values in each source's rows (or columns), from the sorted numbers
    for (const g of [...byCol.values(), ...byRow.values()]) {
      let at = g.at;
      if (g.unsorted) { at = Int32Array.from(at).sort(); const u = []; for (let i = 0; i < at.length; i++) if (i === 0 || at[i] !== at[i - 1]) u.push(at[i]); at = u; }
      for (const x of g.iv) {
        const s = x.s;
        if (s.done) continue;
        s.count = upper(at, x.to) - lowerBound(at, x.from);
        if (g.fat) { if (!g.fatSorted) { g.fat = Int32Array.from(g.fat).sort(); g.fatSorted = true; } s.noValue = upper(g.fat, x.to) - lowerBound(g.fat, x.from); }
        s.done = true;
        if (g.unsorted) { s.items = []; s.order = true; this.counts.order++; }
      }
    }
  }

  result() {
    return {
      format: this.format,
      sheets: (this.sheets || []).map((s) => ({ name: s.name, kind: s.kind, state: s.state })),
      rows: this.onRows ? null : this.rows,
      sources: this.sources.map((s) => ({ id: s.id, kind: s.kind, where: s.where, sheet: s.sheet === undefined ? null : s.sheet, items: s.items, count: s.count, cells: s.cells, empty: s.empty, noValue: s.noValue || 0, done: s.done, order: !!s.order, over: !!s.over, charsOver: !!s.charsOver, cut: s.cut || 0, rules: s.rules })),
      counts: this.counts,
      itemChars: this.itemChars,
      date1904: this.date1904,
      parts: this.parts,
      bytes: this.total,
    };
  }
}

// the characters a kept rule holds, as add() counts them (the worker counts what the page still keeps with it)
export const ruleChars = (r) => r.f1.length + r.f2.length + r.source.length + r.where.length + r.prompt.title.length + r.prompt.text.length + r.alert.title.length + r.alert.text.length + r.range.length;
const colOfRef = (ref) => { let c = 0, i = 0; for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; } return i > 0 && i <= 3 ? c - 1 : -1; };
const lowerBound = (a, v) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < v) lo = m + 1; else hi = m; } return lo; };
const upper = (a, v) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m + 1; else hi = m; } return lo; };
// the text a cell shows: its formatted value (src/sheet-read/xlsx.js makeCell), or the value itself
function textOf(cell) {
  if (cell.w !== undefined) return String(cell.w);
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  return String(cell.v);
}
