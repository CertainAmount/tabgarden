// Compare Two Excel Files: the engine. Reads two workbooks (.xlsx, .xlsm, .xltx, .xltm, and .xls) into their cells
// (value, type, number format, formula text), pairs their sheets, lines up their columns and rows, and lists what
// changed cell by cell. No DOM here: the worker (src/xlsx-compare-worker.js) and the Node tests (tests/xlsx-compare.mjs)
// both run it, so the page and the tests see the same result.
//
//   const book = await readBook(fileOrBytes, { onProgress, limits })   // { format, date1904, sheets, other, notes } or { error }
//   const result = compareBooks(oldBook, newBook, { rows: 'auto' | 'position' | 'key', key: 0, onProgress })
//
// Reading. An .xlsx package is opened with the shared reader (src/sheet-read/xlsx.js openXlsx: the parts, shared
// strings, number formats, date system) and each worksheet is read here as a stream with the shared XML tokenizer and
// cell maker (makeCell), keeping the text of each formula, which the shared row reader does not keep. A shared formula
// (ECMA-376 Part 1, 18.3.1.40 f, t="shared") is written once, in its first cell, with the range it covers; the other
// cells of the range name it by its si number, and their formula is the first cell's with its relative references moved
// by the distance between the two cells (walkRefs below). An .xls workbook is read with the shared BIFF8 reader
// (src/sheet-read/xls-book.js readBook), which writes its formulas as the text an .xlsx holds.
//
// Lining up. Rows (and columns) are matched by their content, not their number, so a row put in near the top does not
// make every row under it a change: first the rows that are the same in both and appear once in each (a patience
// diff), then the rest between them with Myers' shortest edit script (E. W. Myers, "An O(ND) difference algorithm and
// its variations", Algorithmica 1, 1986), each within a step limit. Rows left over between two matched rows are paired
// by how many of their cells agree (a banded table, Needleman-Wunsch style) when their numbers differ, and in order
// when they are the same. When a sheet would take more steps than LIMITS.align, its rows are compared by position, and
// the result says so. Columns are lined up the same way first, so a column put in does not make every row differ.
//
// A formula that moved with its row is not a change: the old formula's references are moved by the same pairing
// (the old row of each reference to its new row, on its own sheet, and a sheet's old name to its new one) before the
// two texts are compared, as Excel moves references when rows or columns are put in or taken out.

import { ReadError, byteSource, openZip, entryChunks, entryBytes } from './sheet-read/zip.js';
import { XmlTokenizer, textDecoderFor, parseXml } from './sheet-read/xml.js';
import { openXlsx, makeCell, LIMITS as XLSX_LIMITS } from './sheet-read/xlsx.js';
import { formatValue, isDateFormat, BUILTIN } from './sheet-read/numfmt.js';
import { readBook as readXlsBook } from './sheet-read/xls-book.js';

// LIMITS (each refused or said in words, research/compare-excel-files/limits.csv):
//   bytes   one file's size
//   cells   cells with a value or a formula kept from one workbook (both workbooks are held at once)
//   chars   characters of text and formulas kept from one workbook
//   formula characters of one formula (Excel's own limit is 8,192); a longer one is cut there and not compared
//   align   steps of lining up the rows of one pair of sheets (and its columns); past it, by position
//   list    differences listed (kept for the table and the saved file); past it, counted
export const LIMITS = { bytes: 2000000000, cells: 1000000, chars: 64 * 1024 * 1024, formula: 8192, align: 40000000, list: 1000000 };
const MAX_ROWS = 1048576, MAX_COLS = 16384;

export const newOther = () => ({ merges: 0, comments: 0, threads: 0, charts: 0, pictures: 0, validations: 0, condFormats: 0, hyperlinks: 0, names: 0, macros: 0, externalLinks: 0, connections: 0, chartSheets: 0, otherSheets: 0 });
export const newNotes = () => ({ noValue: 0, textCut: 0, formulaCut: 0, formulaUnread: 0, sharedUnknown: 0, dataTables: 0, outside: 0, badNumbers: 0 });

export function colName(c) { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
export const cellName = (r, c) => colName(c) + (r + 1);

// ---------- references in a formula ----------
// walkRefs(text, each) -> text with each reference given back by each(ref) put in its place. ref: { sheet (the name
// as written, quotes taken off, or null), kind: 'cell' | 'cols' | 'rows', c, r (0-based; -1 for the part a column or
// row reference does not have), ac, ar (true when $ fixes the column, the row) }. each returns the ref changed
// ({ c, r, sheet? }), null to keep it as written, or false for a reference that is gone (written #REF!). Strings in
// double quotes, names in brackets (another workbook [1], a table's columns Table1[Amount]), and references across
// several sheets (Sheet1:Sheet3!A1) are kept as written. The text is read once, character by character.
const isIdent = (ch) => (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95 || ch === 46 || ch === 36 || ch === 92 || ch === 63 || ch > 127;
function cellToken(t) { // $A$1 -> { c, r, ac, ar } or null
  let i = 0; const ac = t[i] === '$'; if (ac) i++;
  let c = 0, n = 0;
  while (i < t.length) { const k = t.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; i++; n++; }
  if (n < 1 || n > 3) return null;
  const ar = t[i] === '$'; if (ar) i++;
  const ds = i; let r = 0;
  while (i < t.length) { const k = t.charCodeAt(i); if (k < 48 || k > 57) break; r = r * 10 + k - 48; i++; }
  if (i !== t.length || i === ds || i - ds > 7 || t[ds] === '0') return null;
  if (c > MAX_COLS || r > MAX_ROWS) return null;
  return { c: c - 1, r: r - 1, ac, ar };
}
function colToken(t) { let i = 0; const a = t[i] === '$'; if (a) i++; let c = 0, n = 0; while (i < t.length) { const k = t.charCodeAt(i) | 32; if (k < 97 || k > 122) return null; c = c * 26 + k - 96; i++; n++; } return n >= 1 && n <= 3 && c <= MAX_COLS ? { c: c - 1, a } : null; }
function rowToken(t) { let i = 0; const a = t[i] === '$'; if (a) i++; let r = 0; const ds = i; while (i < t.length) { const k = t.charCodeAt(i); if (k < 48 || k > 57) return null; r = r * 10 + k - 48; i++; } return i > ds && i - ds <= 7 && t[ds] !== '0' && r <= MAX_ROWS ? { r: r - 1, a } : null; }
// R1C1-like: R, then digits, then C or c, then digits (each part may be missing), read without a pattern that backtracks
const r1c1Like = (t) => { if (t[0] !== 'R' && t[0] !== 'r') return false; let i = 1; while (i < t.length && t.charCodeAt(i) >= 48 && t.charCodeAt(i) <= 57) i++; if (t[i] === 'C' || t[i] === 'c') i++; while (i < t.length && t.charCodeAt(i) >= 48 && t.charCodeAt(i) <= 57) i++; return i === t.length; };
const quoteSheet = (name) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !r1c1Like(name) && !/^(TRUE|FALSE)$/i.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
export { quoteSheet };

export function walkRefs(text, each) {
  const out = [];
  const n = text.length;
  let i = 0, sheet = null, sheetRaw = '', carry = false; // carry: the sheet of a range's first end goes on to its second
  const token = (at) => { let j = at; while (j < n && isIdent(text.charCodeAt(j))) j++; return j; };
  const writeCell = (x) => `${x.ac ? '$' : ''}${colName(x.c)}${x.ar ? '$' : ''}${x.r + 1}`;
  const emit = (ref, raw, prefix) => {
    const got = each(ref);
    if (got === null || got === undefined) { out.push(prefix + raw); return; }
    const pre = got.sheet !== undefined && got.sheet !== null && ref.sheet !== null ? quoteSheet(got.sheet) + '!' : prefix;
    if (got === false) { out.push(pre + '#REF!'); return; }
    const x = { ...ref, ...got };
    if (ref.kind === 'cell') out.push(pre + writeCell(x));
    else if (ref.kind === 'cols') out.push(pre + `${ref.ac ? '$' : ''}${colName(x.c)}:${ref.ac2 ? '$' : ''}${colName(x.c2)}`);
    else out.push(pre + `${ref.ar ? '$' : ''}${x.r + 1}:${ref.ar2 ? '$' : ''}${x.r2 + 1}`);
  };
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 34) { // "string"
      let j = i + 1;
      for (;;) { const q = text.indexOf('"', j); if (q < 0) { j = n; break; } if (text.charCodeAt(q + 1) === 34) { j = q + 2; continue; } j = q + 1; break; }
      out.push(text.slice(i, j)); i = j; carry = false; continue;
    }
    if (ch === 91) { // [ … ] with nesting: another workbook's number, or a table's columns
      let depth = 0, j = i;
      for (; j < n; j++) { const k = text.charCodeAt(j); if (k === 91) depth++; else if (k === 93 && --depth === 0) { j++; break; } else if (k === 39 && text.charCodeAt(j + 1) === 39) j++; }
      out.push(text.slice(i, j)); i = j;
      // [1]Sheet1!A1: the sheet and its reference are another workbook's, kept as written
      const e = token(i);
      if (e > i && text[e] === '!') { const e2 = token(e + 1); out.push(text.slice(i, e2)); i = e2; }
      carry = false; continue;
    }
    if (ch === 39) { // 'quoted sheet name'!
      let j = i + 1;
      for (;;) { const q = text.indexOf("'", j); if (q < 0) { j = -1; break; } if (text.charCodeAt(q + 1) === 39) { j = q + 2; continue; } j = q; break; }
      if (j < 0) { out.push(text.slice(i)); break; }
      const name = text.slice(i + 1, j).replace(/''/g, "'");
      if (text[j + 1] !== '!') { out.push(text.slice(i, j + 1)); i = j + 1; carry = false; continue; }
      if (/^\[/.test(name) || name.indexOf(':') >= 0) { const e2 = token(j + 2); out.push(text.slice(i, e2)); i = e2; carry = false; continue; } // another workbook, or several sheets
      sheet = name; sheetRaw = text.slice(i, j + 2); i = j + 2;
      if (!isIdent(text.charCodeAt(i))) { out.push(sheetRaw); sheet = null; continue; }
      carry = 'pending';
      continue;
    }
    if (isIdent(ch)) {
      const e = token(i);
      const t = text.slice(i, e);
      const prefix = carry === 'pending' ? sheetRaw : '';
      const own = carry === 'pending' ? sheet : carry === true ? sheet : null;
      if (carry !== 'pending' && text[e] === '!') { // Sheet1!
        sheet = t; sheetRaw = t + '!'; i = e + 1;
        if (!isIdent(text.charCodeAt(i))) { out.push(sheetRaw); sheet = null; carry = false; continue; }
        carry = 'pending'; continue;
      }
      if (carry !== 'pending' && text[e] === ':' && isIdent(text.charCodeAt(e + 1))) { // Sheet1:Sheet3!A1, several sheets: kept
        const e2 = token(e + 1);
        if (text[e2] === '!') { const e3 = token(e2 + 1); out.push(text.slice(i, e3)); i = e3; carry = false; continue; }
      }
      if (text[e] === '(') { out.push(prefix + t); i = e; carry = false; continue; } // a function
      const cell = cellToken(t);
      if (cell) {
        emit({ sheet: own, kind: 'cell', ...cell }, t, prefix);
        i = e;
        carry = text[i] === ':' && own !== null ? true : false;
        if (carry) { out.push(':'); i++; }
        continue;
      }
      if (text[e] === ':') {
        const e2 = token(e + 1), t2 = text.slice(e + 1, e2);
        const ca = colToken(t), cb = colToken(t2);
        if (ca && cb) { emit({ sheet: own, kind: 'cols', c: ca.c, c2: cb.c, ac: ca.a, ac2: cb.a, r: -1, ar: false }, text.slice(i, e2), prefix); i = e2; carry = false; continue; }
        const ra = rowToken(t), rb = rowToken(t2);
        if (ra && rb) { emit({ sheet: own, kind: 'rows', r: ra.r, r2: rb.r, ar: ra.a, ar2: rb.a, c: -1, ac: false }, text.slice(i, e2), prefix); i = e2; carry = false; continue; }
      }
      out.push(prefix + t); i = e; carry = false; continue;
    }
    out.push(text[i]); i++;
    if (ch !== 32) carry = false; // (a space between the two ends of a range is not written by Excel; any other character ends the range)
  }
  return out.join('');
}

// The formula of a cell of a shared formula's range: the first cell's text with its relative references moved by
// (dr, dc); a reference moved off the sheet is #REF! (as Excel writes it).
export function shiftFormula(text, dr, dc) {
  if (!dr && !dc) return text;
  return walkRefs(text, (x) => {
    if (x.kind === 'cell') { const c = x.ac ? x.c : x.c + dc, r = x.ar ? x.r : x.r + dr; return c < 0 || r < 0 || c >= MAX_COLS || r >= MAX_ROWS ? false : { c, r }; }
    if (x.kind === 'cols') { const c = x.ac ? x.c : x.c + dc, c2 = x.ac2 ? x.c2 : x.c2 + dc; return c < 0 || c2 < 0 || c >= MAX_COLS || c2 >= MAX_COLS ? false : { c, c2 }; }
    const r = x.ar ? x.r : x.r + dr, r2 = x.ar2 ? x.r2 : x.r2 + dr; return r < 0 || r2 < 0 || r >= MAX_ROWS || r2 >= MAX_ROWS ? false : { r, r2 };
  });
}
// The text compared and shown: without the _xlfn. and _xlws. prefixes newer functions carry in the file (Excel does not
// show them), with = in front.
// the same formula with each sheet name quoted as Excel quotes it ('Q1'!A1 and Q1!A1 are one reference)
export const normF = (f) => walkRefs(f, (x) => (x.sheet !== null ? { sheet: x.sheet } : null));
export const formulaShown = (f) => '=' + String(f).replace(/_xl(?:fn|ws|pm)\./g, '');

// ---------- reading ----------
const ERR = (code, detail, extra = {}) => ({ error: { code, detail, ...extra } });
function fail(err) {
  if (err instanceof ReadError) return ERR(err.code, err.why);
  if (err instanceof RangeError) return ERR('memory', String(err.message || err));
  if (err && err.name === 'NotReadableError') return ERR('unreadable', String(err.message || err));
  return ERR('damaged', String(err && err.message || err));
}
const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

// readBook(input, { onProgress, limits }) -> the workbook, or { error: { code, detail, limit? } }
//   { format, date1904, sheets: [{ name, state, kind, rows: Map(row -> cells[]), cells, maxRow, maxCol }], other, notes }
//   a cell: { v, t: 'n' | 'd' | 's' | 'b' | 'e', z? (number format), f? (formula text), fz? (why its formula was not
//   read), nv? (a formula with no saved result) }
// onProgress({ what: 'read', sheet, sheets, name, done, total }): bytes of the sheet's part read, of all sheet parts
export async function readBook(input, { onProgress = null, limits: L = LIMITS } = {}) {
  try {
    const size = input && typeof input.size === 'number' ? input.size : input && input.byteLength;
    if (size === 0) return ERR('empty', 'the file is empty');
    if (size > L.bytes) return ERR('too-big', 'file', { limit: L.bytes, what: 'bytes' });
    const src = byteSource(input);
    const head = await src.read(0, Math.min(src.size, 512));
    if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7)) return await readXlsx(src, L, onProgress);
    if (CFB_SIG.every((v, k) => head[k] === v)) return await readXls(input, L, onProgress);
    return ERR(...sniffOther(head));
  } catch (err) { return fail(err); }
}
function sniffOther(head) {
  if (head[0] === 0x09 && (head[1] === 0x00 || head[1] === 0x02 || head[1] === 0x04 || head[1] === 0x08) && head[2] <= 0x10) return ['unsupported', 'xls-biff2-4'];
  const text = new TextDecoder().decode(head.subarray(0, 512)).replace(/^\ufeff/, '').trimStart().toLowerCase();
  if (/^<\?xml/.test(text) && /urn:schemas-microsoft-com:office:spreadsheet|<workbook/.test(text)) return ['unsupported', 'xml2003'];
  if (/^<(!doctype html|html|table|meta)/.test(text) || /<html/.test(text)) return ['unsupported', 'html'];
  return ['not-a-spreadsheet', 'not an .xlsx or .xls file'];
}

// a tally of what one workbook keeps
function keeper(L) {
  let cells = 0, chars = 0;
  return {
    cell(n = 1) { if ((cells += n) > L.cells) throw Object.assign(new ReadError('too-big', 'cells'), { limit: L.cells, what: 'cells' }); },
    chars(n) { if ((chars += n) > L.chars) throw Object.assign(new ReadError('too-big', 'chars'), { limit: L.chars, what: 'chars' }); },
    get cells() { return cells; },
  };
}
const limited = (err) => (err && err.limit ? ERR(err.code, err.why, { limit: err.limit, what: err.what }) : null);

async function readXlsx(src, L, onProgress) {
  let doc;
  const zip = await openZip(src);
  const has = (n) => zip.entries.has(n.toLowerCase());
  if (has('xl/workbook.bin')) return ERR('unsupported', 'xlsb');
  if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) return ERR('unsupported', 'ods');
  if ([...zip.entries.keys()].some((k) => k.endsWith('.iwa'))) return ERR('unsupported', 'numbers');
  if (has('word/document.xml') || has('ppt/presentation.xml')) return ERR('not-a-spreadsheet', 'a Word or PowerPoint file');
  if (!has('[Content_Types].xml')) return ERR('not-a-spreadsheet', 'a ZIP archive without a spreadsheet package');
  try { doc = await openXlsx(src, zip, { ...XLSX_LIMITS }); } catch (err) { return fail(err); }
  const keep = keeper(L);
  const other = newOther(), notes = newNotes();
  for (const n of doc.notes) {
    if (n.code === 'macros') other.macros = 1;
    else if (n.code === 'external-links') other.externalLinks = Number(n.detail) || 0;
    else if (n.code === 'data-connections') other.connections = Number(n.detail) || 0;
    else if (n.code === 'text-cut') notes.textCut += Number(n.detail) || 0;
  }
  other.names = doc.names.length;
  // the parts beside the sheets, counted: notes on cells, threaded comments, charts, pictures
  for (const [name, e] of zip.entries) {
    if (/^xl\/charts\/chart[^/]*\.xml$/.test(name)) other.charts++;
    else if (/^xl\/media\//.test(name) && !name.endsWith('/')) other.pictures++;
    else if (/^xl\/comments[^/]*\.xml$/.test(name) || /^xl\/threadedcomments\/[^/]*\.xml$/.test(name)) {
      const threaded = name.startsWith('xl/threadedcomments/');
      try {
        const b = await entryBytes(src, e, XLSX_LIMITS.part);
        parseXml(b, { open(n) { if (n === (threaded ? 'threadedComment' : 'comment')) other[threaded ? 'threads' : 'comments']++; }, close() {}, text() {} });
      } catch { /* a part that cannot be read is not counted */ }
    }
  }
  const sheets = [];
  const parts = doc.sheets.filter((s) => s.kind === 'worksheet' && s.path && zip.entries.get(s.path.toLowerCase()));
  const total = parts.reduce((a, s) => a + zip.entries.get(s.path.toLowerCase()).usize, 0);
  let before = 0, k = 0;
  for (const sh of doc.sheets) {
    if (sh.kind !== 'worksheet') {
      if (sh.kind === 'chart') other.chartSheets++; else other.otherSheets++;
      sheets.push({ name: sh.name, state: sh.state, kind: sh.kind, rows: new Map(), cells: 0, maxRow: -1, maxCol: -1 });
      continue;
    }
    const e = sh.path && zip.entries.get(sh.path.toLowerCase());
    if (!e) { sheets.push({ name: sh.name, state: sh.state, kind: 'missing', rows: new Map(), cells: 0, maxRow: -1, maxCol: -1 }); other.otherSheets++; continue; }
    k++;
    const tell = onProgress ? (done) => onProgress({ what: 'read', sheet: k, sheets: parts.length, name: sh.name, done: before + done, total }) : null;
    try {
      sheets.push(await readXlsxSheet(doc, sh, e, keep, other, notes, L, tell));
    } catch (err) { return limited(err) || fail(err); }
    before += e.usize;
  }
  return { format: doc.format, date1904: doc.date1904, sheets, other, notes, cells: keep.cells };
}

async function readXlsxSheet(doc, sh, entry, keep, other, notes, L, tell) {
  const rows = new Map();
  const out = { name: sh.name, state: sh.state, kind: 'worksheet', rows, cells: 0, maxRow: -1, maxCol: -1 };
  const masters = new Map(); // si -> { text, r, c }
  let row = null, rowNum = 0, nextCol = 0, rowSkip = false;
  let cType = 'n', cS = 0, cCol = 0, cF = false, fAttrs = null, fText = '', inF = false, raw = '', collect = 0, inIs = false, skip = 0, hasV = false, cSkip = false;
  const h = {
    open(n, a, empty) {
      if (n === 'c') {
        cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; cF = false; fAttrs = null; fText = ''; raw = ''; hasV = false;
        let col = nextCol;
        if (a.r) { let c = 0, i = 0; const s = a.r; for (; i < s.length; i++) { const x = s.charCodeAt(i) | 32; if (x < 97 || x > 122) break; c = c * 26 + x - 96; } col = i > 0 && i <= 3 ? c - 1 : -1; }
        cSkip = rowSkip || !(col >= 0 && col < MAX_COLS);
        if (cSkip && !rowSkip) notes.outside++;
        if (!cSkip) { cCol = col; nextCol = col + 1; }
        if (!row) { rowNum++; row = { r: rowNum - 1, cells: [] }; }
        if (empty) this.endCell();
      } else if (n === 'v') { collect = 1; hasV = true; }
      else if (n === 'is') inIs = true;
      else if (n === 't') { if (inIs && !skip) { collect = 1; hasV = true; } }
      else if (n === 'rPh') skip++;
      else if (n === 'f') { cF = true; fAttrs = a; fText = ''; inF = !empty; }
      else if (n === 'row') {
        const r = a.r !== undefined ? Number(a.r) : rowNum + 1;
        nextCol = 0;
        rowSkip = !(Number.isInteger(r) && r >= 1 && r <= MAX_ROWS);
        if (rowSkip) notes.outside++;
        else rowNum = r;
        row = { r: rowSkip ? -1 : r - 1, cells: [] };
        if (empty) this.endRow();
      }
      else if (n === 'mergeCell') other.merges++;
      else if (n === 'hyperlink') other.hyperlinks++;
      else if (n === 'dataValidation') other.validations++;
      else if (n === 'cfRule') other.condFormats++;
    },
    endCell() {
      if ((!hasV && !cF) || cSkip) return;
      const r = row.r;
      let cell = hasV ? makeCell(doc, raw, cType, cS, false, false) : null;
      if (!cell && !cF) return;
      if (!cell) { cell = { v: null, t: 'z' }; cell.nv = 1; notes.noValue++; }
      if (cF) {
        const ft = fAttrs && fAttrs.t;
        let text = fText;
        if (ft === 'shared' && fAttrs.si !== undefined) {
          if (text) masters.set(fAttrs.si, { text, r, c: cCol });
          else { const m = masters.get(fAttrs.si); if (m) text = shiftFormula(m.text, r - m.r, cCol - m.c); else { cell.fz = 'shared'; notes.sharedUnknown++; } }
        } else if (ft === 'dataTable') { cell.fz = 'data-table'; notes.dataTables++; text = ''; }
        if (text) {
          if (text.length > L.formula) { text = text.slice(0, L.formula); cell.fz = 'cut'; notes.formulaCut++; }
          cell.f = text; keep.chars(text.length);
        } else if (!cell.fz) { cell.fz = 'empty'; notes.formulaUnread++; }
      }
      if (cell.t === 's') keep.chars(cell.v.length);
      keep.cell();
      out.cells++;
      row.cells[cCol] = cell;
    },
    endRow() {
      if (row && !rowSkip && row.cells.length) {
        const prev = rows.get(row.r);
        if (prev) { for (let i = 0; i < row.cells.length; i++) if (row.cells[i]) prev[i] = row.cells[i]; } // (a row number written twice: one row)
        else rows.set(row.r, row.cells);
        if (row.r > out.maxRow) out.maxRow = row.r;
        if (row.cells.length - 1 > out.maxCol) out.maxCol = row.cells.length - 1;
      }
      row = null; rowSkip = false;
    },
    close(n) {
      if (n === 'v' || n === 't') collect = 0;
      else if (n === 'f') inF = false;
      else if (n === 'c') this.endCell();
      else if (n === 'row') { if (row) this.endRow(); }
      else if (n === 'is') inIs = false;
      else if (n === 'rPh') skip--;
      else if (n === 'sheetData') { if (row) this.endRow(); }
    },
    text(t) {
      if (inF) { if (fText.length <= L.formula * 4) fText += t; return; }
      if (collect) { raw += t; if (raw.length > XLSX_LIMITS.text * 4) throw new ReadError('too-big', 'a cell value is too long'); }
    },
  };
  let tok = null, dec = null, done = 0, told = 0;
  for await (const chunk of entryChunks(doc.src, entry, XLSX_LIMITS.sheet)) {
    if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); }
    tok.feed(dec.decode(chunk, { stream: true }));
    done += chunk.length;
    if (tell && (done - told > 1048576 || done === entry.usize)) { told = done; tell(done); }
  }
  if (!tok) throw new ReadError('damaged', 'empty sheet part');
  tok.feed(dec.decode());
  tok.end();
  if (doc.badNumbers) { notes.badNumbers += doc.badNumbers; doc.badNumbers = 0; }
  if (doc.cut) { notes.textCut += doc.cut; doc.cut = 0; }
  if (tell) tell(entry.usize);
  return out;
}

async function readXls(input, L, onProgress) {
  const book = await readXlsBook(input, { onProgress: onProgress ? (p) => onProgress({ what: 'read', sheet: p.sheet, sheets: p.sheets, name: '', cells: p.cells }) : null });
  if (book.error) return ERR(book.error, book.detail);
  const keep = keeper(L);
  const other = newOther(), notes = newNotes();
  const c = book.counts;
  other.macros = c.macros ? 1 : 0; other.externalLinks = (c.externalLinks || 0) + (c.ddeLinks || 0); other.connections = c.dataConnections || 0; // (an .xlsx keeps a link to another program as an external link too)
  other.comments = c.comments || 0; other.validations = c.validations || 0; other.condFormats = c.condFormats || 0;
  other.names = book.names.length;
  for (const [k2, n] of c.objects || []) { if (k2 === 'chart') other.charts += n; else if (k2 === 'picture' || k2 === 'object') other.pictures += n; } // (an embedded object is drawn as a picture)
  for (const [k2, n] of c.sheetsLeft || []) { if (k2 === 'chart') other.chartSheets += n; else other.otherSheets += n; }
  notes.textCut += c.textCut || 0;
  const fmtOf = (s) => { const x = book.xfs[s]; const id = x ? x.fmt : 0; return book.fmts[id] !== undefined ? book.fmts[id] : BUILTIN[id] !== undefined ? BUILTIN[id] : null; };
  const sheets = [];
  for (const sh of book.sheets) {
    const rows = new Map();
    const out = { name: sh.origName, state: sh.state, kind: 'worksheet', rows, cells: 0, maxRow: -1, maxCol: -1 };
    other.merges += sh.merges.length; other.hyperlinks += sh.links.length;
    for (const [r, x] of [...sh.rows].sort((a, b) => a[0] - b[0])) {
      const cells = [];
      for (let ci = 0; ci < x.cells.length; ci++) {
        const y = x.cells[ci];
        if (!y || y.t === 'z') continue;
        const z = fmtOf(y.s);
        const cell = { v: y.v, t: y.t };
        if (z !== 'General' && z !== null) cell.z = z;
        if (y.t === 'n' && z && isDateFormat(z)) cell.t = 'd';
        if (y.f !== undefined) { let f = y.f; if (f.length > L.formula) { f = f.slice(0, L.formula); cell.fz = 'cut'; notes.formulaCut++; } cell.f = f; keep.chars(f.length); }
        else if (y.fwhy) { cell.fz = y.fwhy; notes.formulaUnread++; }
        if (cell.t === 's') keep.chars(cell.v.length);
        try { keep.cell(); } catch (err) { return limited(err); }
        out.cells++;
        cells[ci] = cell;
      }
      if (cells.length) { rows.set(r, cells); if (r > out.maxRow) out.maxRow = r; if (cells.length - 1 > out.maxCol) out.maxCol = cells.length - 1; }
    }
    sheets.push(out);
  }
  return { format: 'xls', date1904: book.date1904, sheets, other, notes, cells: keep.cells };
}

// ---------- values ----------
// A cell's value as compared: dates by the day they show (a 1904 workbook's serial plus 1,462 days, the distance
// between the two systems), numbers as stored, text exactly (case and spaces count), TRUE/FALSE, error values by name.
// A formula whose result is not saved has no value to compare (null).
function canon(cell, date1904) {
  if (!cell || cell.nv) return null;
  if (cell.t === 'n' || cell.t === 'd') { const x = date1904 && cell.t === 'd' ? cell.v + 1462 : cell.v; return 'n' + (Object.is(x, -0) ? 0 : x); }
  if (cell.t === 's') return 's' + cell.v;
  if (cell.t === 'b') return cell.v ? 'b1' : 'b0';
  return 'e' + cell.v;
}
// the text of a cell's value as the workbook shows it (its number format, its date system)
export function shown(cell, date1904) {
  if (!cell) return '';
  if (cell.nv) return '';
  if (cell.t === 's') return cell.v;
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  if (cell.t === 'e') return String(cell.v);
  return formatValue(cell.v, cell.z || 'General', { date1904 }).text;
}
const stored = (cell) => (cell.t === 'n' || cell.t === 'd' ? String(cell.v) : shown(cell, false));
// a cell for lining up rows and columns: its value and formula, the same in both books when they are the same
const keyOf = (cell, date1904) => (cell ? (canon(cell, date1904) ?? 'x') + '\u0001' + (cell.f !== undefined ? formulaShown(cell.f) : '') : '');
// the same for lining up, with the formula's relative references written as distances from the cell (so =A5*2 in row 5
// and =A6*2 in row 6, the same formula moved down a row, give one key); kept on the cell (its place does not change)
const REL_R = 500000, REL_C = 8000;
function alignKey(cell, date1904, r, c) {
  if (!cell) return '';
  if (cell.k !== undefined) return cell.k;
  return (cell.k = (canon(cell, date1904) ?? 'x') + '\u0001' + (cell.f !== undefined ? shiftFormula(cell.f, REL_R - r, REL_C - c) : ''));
}

// ---------- lining up two lists ----------
// pairs(a, b, budget) -> [[i, j], …] (increasing in both) of equal ids, or null when it would take more steps than
// budget.left. a, b: Int32Array of ids. Patience first (ids that appear once in each part, the longest increasing run
// of them), then Myers in each part between, with at most MYERS_D edits each (a part that needs more keeps no pairs:
// its rows are then paired by likeness).
const MYERS_D = 600;
export function linePairs(a, b, budget) {
  const pairs = [];
  const stack = [[0, a.length, 0, b.length]];
  const spend = (n) => { budget.left -= n; if (budget.left < 0) throw new BudgetError(); };
  try {
    while (stack.length) {
      let [a0, a1, b0, b1] = stack.pop();
      spend(4);
      while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) { pairs.push([a0++, b0++]); spend(1); }
      while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) { pairs.push([--a1, --b1]); spend(1); }
      if (a0 >= a1 || b0 >= b1) continue;
      // ids that appear once in each part
      const seen = new Map();
      for (let i = a0; i < a1; i++) { const x = seen.get(a[i]); if (x === undefined) seen.set(a[i], [1, i, 0, -1]); else x[0]++; }
      for (let j = b0; j < b1; j++) { const x = seen.get(b[j]); if (x !== undefined) { x[2]++; x[3] = j; } }
      spend((a1 - a0) + (b1 - b0));
      const uniq = [];
      for (let i = a0; i < a1; i++) { const x = seen.get(a[i]); if (x[0] === 1 && x[2] === 1) uniq.push([i, x[3]]); }
      if (uniq.length) {
        const run = longestRun(uniq);
        spend(uniq.length * 2);
        let pa = a0, pb = b0;
        for (const [i, j] of run) { stack.push([pa, i, pb, j]); pairs.push([i, j]); pa = i + 1; pb = j + 1; }
        stack.push([pa, a1, pb, b1]);
        continue;
      }
      for (const p of myers(a, a0, a1, b, b0, b1, spend)) pairs.push(p);
    }
  } catch (e) { if (e instanceof BudgetError) return null; throw e; }
  pairs.sort((x, y) => x[0] - y[0]);
  return pairs;
}
class BudgetError extends Error {}
// the longest run of pairs increasing in j (patience sorting; pairs come increasing in i)
function longestRun(ps) {
  const tails = [], prev = new Int32Array(ps.length), tailIdx = [];
  for (let k = 0; k < ps.length; k++) {
    const j = ps[k][1];
    let lo = 0, hi = tails.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < j) lo = m + 1; else hi = m; }
    tails[lo] = j; tailIdx[lo] = k; prev[k] = lo ? tailIdx[lo - 1] : -1;
  }
  const out = [];
  for (let k = tailIdx[tails.length - 1]; k >= 0; k = prev[k]) out.push(ps[k]);
  return out.reverse();
}
// Myers' greedy forward search with the V arrays kept for the walk back; at most MYERS_D edits
function myers(a, a0, a1, b, b0, b1, spend) {
  const n = a1 - a0, m = b1 - b0, max = Math.min(n + m, MYERS_D), off = max + 1;
  const trace = [];
  let v = new Int32Array(2 * max + 3);
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    const nv = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k, steps = 0;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; steps++; }
      nv[off + k] = x;
      spend(1 + steps);
      if (x >= n && y >= m) { found = d; break; }
    }
    v = nv;
  }
  if (found < 0) return [];
  // walk back
  const out = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d]; const base = -d - 1; // t holds v[off + k] for k in [-d-1, d+1] of the round before d
    const at = (k) => t[k - base];
    const k = x - y;
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(pk), py = px - pk;
    while (x > px && y > py) { x--; y--; out.push([a0 + x, b0 + y]); }
    x = px; y = py;
  }
  while (x > 0 && y > 0) { x--; y--; out.push([a0 + x, b0 + y]); }
  return out;
}

// Rows (or columns) left over between two matched ones: paired by likeness. A table over the pairs near the diagonal
// (BAND around the line from corner to corner) keeps the pairing with the most agreement, a pair counting only when at
// least LIKE of its cells agree. With the same number on each side, cells edited in place are the usual case: when the
// table pairs each row only with the one in its own place (or with none), all are paired in order, each with the one in
// its place; when it pairs a row with one in another place (a row taken out on one side of it and one put in on the
// other), those pairs are kept, and the rows between them that are as many on each side are paired in order.
const BAND = 24, LIKE = 0.3;
function pairLeftovers(olds, news, like, budget) {
  const n = olds.length, m = news.length;
  if (!n || !m) return [];
  if (n === m) {
    if (n === 1) return [[olds[0], news[0]]];
    // (olds and news are runs of positions one after another: a place is its distance from the first)
    const at = (list, v) => v - list[0];
    const t = likeTable(olds, news, like, budget);
    if (!t || t.every(([o, x]) => at(olds, o) === at(news, x))) return olds.map((o, k) => [o, news[k]]);
    const out = [];
    let pa = 0, pb = 0;
    const inOrder = (a1, b1) => { if (a1 - pa === b1 - pb) for (let k = 0; k < a1 - pa; k++) out.push([olds[pa + k], news[pb + k]]); };
    for (const [o, x] of t) { const i = at(olds, o), j = at(news, x); inOrder(i, j); out.push([o, x]); pa = i + 1; pb = j + 1; }
    inOrder(n, m);
    return out;
  }
  return likeTable(olds, news, like, budget) || (() => { const k = Math.min(n, m); return olds.slice(0, k).map((o, i) => [o, news[i]]); })();
}
// the pairs of the table (null when it is too large for the steps left: then budget.rough)
function likeTable(olds, news, like, budget) {
  const n = olds.length, m = news.length;
  const w = Math.abs(n - m) + BAND;
  if (n * (2 * w + 1) > budget.left / 4) { budget.rough = true; return null; }
  // score[i][j] over j in [lo(i), hi(i)]
  const lo = (i) => Math.max(0, Math.floor((i * m) / n) - w), hi = (i) => Math.min(m, Math.floor((i * m) / n) + w);
  const S = [], C = [];
  for (let i = 0; i <= n; i++) { const l = lo(i), h = hi(i); S.push(new Float64Array(h - l + 1).fill(-Infinity)); C.push(new Int8Array(h - l + 1)); }
  const get = (i, j) => { const l = lo(i); return j < l || j > hi(i) ? -Infinity : S[i][j - l]; };
  S[0][0 - lo(0)] = 0;
  for (let i = 0; i <= n; i++) {
    const l = lo(i), h = hi(i);
    for (let j = l; j <= h; j++) {
      if (i === 0 && j === 0) continue;
      let best = -Infinity, how = 0;
      if (i > 0 && j > 0) { const p = get(i - 1, j - 1); if (p > -Infinity) { const s = like(olds[i - 1], news[j - 1]); budget.left -= 4; const x = s >= LIKE ? p + s : -Infinity; if (x > best) { best = x; how = 1; } } }
      if (i > 0) { const p = get(i - 1, j); if (p > best) { best = p; how = 2; } }
      if (j > 0) { const p = get(i, j - 1); if (p > best) { best = p; how = 3; } }
      S[i][j - l] = best; C[i][j - l] = how;
    }
  }
  if (get(n, m) === -Infinity) return null;
  const out = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const how = C[i][j - lo(i)];
    if (how === 1) { out.push([olds[i - 1], news[j - 1]]); i--; j--; } else if (how === 2) i--; else j--;
  }
  return out.reverse();
}

// all pairs of two lists of ids: the equal ones, then the leftovers paired by likeness
function lineUp(aIds, bIds, like, budget) {
  const eq = linePairs(aIds, bIds, budget);
  if (!eq) return null;
  const out = [];
  let pa = 0, pb = 0;
  const gap = (a1, b1) => {
    if (a1 > pa && b1 > pb) {
      const olds = [], news = [];
      for (let i = pa; i < a1; i++) olds.push(i);
      for (let j = pb; j < b1; j++) news.push(j);
      for (const p of pairLeftovers(olds, news, like, budget)) out.push(p);
      if (budget.left < 0) throw new BudgetError();
    }
  };
  try {
    for (const [i, j] of eq) { gap(i, j); out.push([i, j]); pa = i + 1; pb = j + 1; }
    gap(aIds.length, bIds.length);
  } catch (e) { if (e instanceof BudgetError) return null; throw e; }
  return out;
}

// the first row with a value of a workbook's first worksheet, column by column (for choosing a key column): [{ c, text }]
export function headsOf(book, max = 60) {
  const s = book.sheets.find((x) => x.kind === 'worksheet' && x.rows.size);
  if (!s) return [];
  const r = rowList(s)[0], cells = s.rows.get(r), out = [];
  const last = Math.min(Math.max(s.maxCol + 1, 1), max);
  for (let c = 0; c < last; c++) out.push({ c, text: cells[c] ? shown(cells[c], book.date1904) : '' });
  return out;
}

// ---------- comparing ----------
// kinds of a listed difference
export const KINDS = ['sheetAdded', 'sheetRemoved', 'sheetRenamed', 'colAdded', 'colRemoved', 'rowAdded', 'rowRemoved', 'value', 'formula', 'both', 'added', 'removed', 'unsure'];

// Sheets: by name; then by name with case not counted (Excel's own sheet names are unique that way); then the rest by
// how many cell values they share (half or more: one sheet renamed); the others are added or removed.
function pairSheets(A, B) {
  const aw = A.sheets.map((s, i) => i).filter((i) => A.sheets[i].kind === 'worksheet');
  const bw = B.sheets.map((s, i) => i).filter((i) => B.sheets[i].kind === 'worksheet');
  const pairs = [], usedA = new Set(), usedB = new Set();
  for (const i of aw) { const j = bw.find((x) => !usedB.has(x) && B.sheets[x].name === A.sheets[i].name); if (j !== undefined) { pairs.push({ a: i, b: j, how: 'name' }); usedA.add(i); usedB.add(j); } }
  for (const i of aw) { if (usedA.has(i)) continue; const lo = A.sheets[i].name.toLowerCase(); const j = bw.find((x) => !usedB.has(x) && B.sheets[x].name.toLowerCase() === lo); if (j !== undefined) { pairs.push({ a: i, b: j, how: 'case' }); usedA.add(i); usedB.add(j); } }
  const restA = aw.filter((i) => !usedA.has(i)), restB = bw.filter((j) => !usedB.has(j));
  if (restA.length && restB.length) {
    const bag = (s, d) => { const m = new Map(); let n = 0; for (const cells of s.rows.values()) { for (const c of cells) if (c) { const k = keyOf(c, d); m.set(k, (m.get(k) || 0) + 1); if (++n >= 20000) return m; } } return m; };
    const bags = new Map();
    for (const i of restA) bags.set('a' + i, bag(A.sheets[i], A.date1904));
    for (const j of restB) bags.set('b' + j, bag(B.sheets[j], B.date1904));
    const sims = [];
    for (const i of restA) for (const j of restB) {
      const x = bags.get('a' + i), y = bags.get('b' + j);
      let both = 0, all = 0;
      for (const [k, n] of x) { const o = y.get(k) || 0; both += Math.min(n, o); all += Math.max(n, o); }
      for (const [k, n] of y) if (!x.has(k)) all += n;
      if (all && both / all >= 0.5) sims.push([both / all, i, j]);
    }
    sims.sort((p, q) => q[0] - p[0] || p[1] - q[1]);
    for (const [, i, j] of sims) if (!usedA.has(i) && !usedB.has(j)) { pairs.push({ a: i, b: j, how: 'content' }); usedA.add(i); usedB.add(j); }
  }
  pairs.sort((p, q) => p.b - q.b);
  return { pairs, removed: aw.filter((i) => !usedA.has(i)), added: bw.filter((j) => !usedB.has(j)) };
}

// the rows of a sheet in order, and its columns with a cell
const rowList = (s) => [...s.rows.keys()].sort((x, y) => x - y);
function colList(s) { const seen = new Uint8Array(Math.max(0, s.maxCol + 1)); for (const cells of s.rows.values()) for (let c = 0; c < cells.length; c++) if (cells[c]) seen[c] = 1; const out = []; for (let c = 0; c < seen.length; c++) if (seen[c]) out.push(c); return out; }

// one pair of sheets lined up: { rows: [[oldRow|null, newRow|null]], cols: [[oldCol|null, newCol|null]], how, fell }
function alignSheets(sa, sb, A, B, opts, budget) {
  const ra = rowList(sa), rb = rowList(sb), ca = colList(sa), cb = colList(sb);
  const ids = new Map(); const id = (s) => { let x = ids.get(s); if (x === undefined) { x = ids.size; ids.set(s, x); } return x; };
  const position = () => {
    const rows = [], cols = [];
    const all = (x, y) => { const s = new Set([...x, ...y]); return [...s].sort((p, q) => p - q); };
    for (const r of all(ra, rb)) rows.push([sa.rows.has(r) ? r : null, sb.rows.has(r) ? r : null, true]);
    for (const c of all(ca, cb)) cols.push([c, c, true]); // (by position: a column is the same column on both sides)
    return { rows, cols, how: 'position' };
  };
  if (opts.rows === 'position') return position();
  // columns: each column's cells from top to bottom
  // (the column's cells from top to bottom, empty ones left out: a row put in above leaves the column the same)
  const rowsA = rowList(sa), rowsB = rowList(sb);
  const colKey = (s, d, c, rs) => { const parts = []; for (const r of rs) { const cell = s.rows.get(r)[c]; if (cell) parts.push(alignKey(cell, d, r, c)); } return parts.join('\u0002'); };
  const colBag = (s, d, c, rs) => { const m = new Set(); let n = 0; for (const r of rs) { const cell = s.rows.get(r)[c]; if (cell) { m.add(alignKey(cell, d, r, c)); if (++n >= 2000) break; } } return m; };
  const caIds = Int32Array.from(ca, (c) => id('c' + colKey(sa, A.date1904, c, rowsA)));
  const cbIds = Int32Array.from(cb, (c) => id('c' + colKey(sb, B.date1904, c, rowsB)));
  budget.left -= sa.cells + sb.cells;
  const bagsA = new Map(), bagsB = new Map();
  const likeCol = (i, j) => {
    let x = bagsA.get(i); if (!x) bagsA.set(i, (x = colBag(sa, A.date1904, ca[i], rowsA)));
    let y = bagsB.get(j); if (!y) bagsB.set(j, (y = colBag(sb, B.date1904, cb[j], rowsB)));
    let both = 0; for (const k of x) if (y.has(k)) both++;
    const all = x.size + y.size - both; budget.left -= x.size;
    return all ? both / all : 1;
  };
  const colPairs = lineUp(caIds, cbIds, likeCol, budget);
  if (!colPairs) return { ...position(), fell: 'cols' };
  const cols = merge(colPairs, ca, cb);
  const paired = cols.filter((x) => x[0] !== null && x[1] !== null);
  // rows: the cells of the paired columns
  const rowKey = (s, d, r, side) => { const cells = s.rows.get(r); const parts = []; for (const p of paired) { const c = p[side], cell = cells[c]; parts.push(cell ? alignKey(cell, d, r, c) : ''); } return parts.join('\u0002'); };
  if (opts.rows === 'key') {
    const kc = opts.key | 0;
    const pk = cols.find((x) => x[1] === kc);
    if (!pk || pk[0] === null) return { rows: position().rows, cols, how: 'key', keyMissing: true }; // (no key column in the old sheet: rows by position)
    return { ...keyRows(sa, sb, A, B, ra, rb, pk[0], kc), cols, how: 'key' };
  }
  const raIds = Int32Array.from(ra, (r) => id('r' + rowKey(sa, A.date1904, r, 0)));
  const rbIds = Int32Array.from(rb, (r) => id('r' + rowKey(sb, B.date1904, r, 1)));
  budget.left -= ra.length + rb.length;
  const likeRow = (i, j) => {
    const x = sa.rows.get(ra[i]), y = sb.rows.get(rb[j]);
    let same = 0, any = 0;
    for (const p of paired) { const u = x[p[0]], v = y[p[1]]; if (!u && !v) continue; any++; if (u && v && alignKey(u, A.date1904, ra[i], p[0]) === alignKey(v, B.date1904, rb[j], p[1])) same++; }
    budget.left -= paired.length;
    return any ? same / any : 1;
  };
  const rowPairs = lineUp(raIds, rbIds, likeRow, budget);
  if (!rowPairs) { const p = position(); return { rows: p.rows, cols, how: 'position', fell: 'rows' }; }
  return { rows: merge(rowPairs, ra, rb), cols, how: 'auto', rough: !!budget.rough };
}
// pairs of positions -> the full list of [old|null, new|null] in order (an old one with no pair is put before the next
// new one at or after its place)
function merge(pairs, xa, xb) {
  const out = [];
  let pa = 0, pb = 0;
  for (const [i, j] of pairs) {
    while (pa < i) out.push([xa[pa++], null]);
    while (pb < j) out.push([null, xb[pb++]]);
    out.push([xa[i], xb[j]]); pa = i + 1; pb = j + 1;
  }
  while (pa < xa.length) out.push([xa[pa++], null]);
  while (pb < xb.length) out.push([null, xb[pb++]]);
  return out;
}
// rows paired by the value in one column (the key): the n-th row with a key value in the old sheet with the n-th row
// with that value in the new one; rows with no key value in order among themselves
function keyRows(sa, sb, A, B, ra, rb, kcA, kcB) {
  const k = (s, d, r, c) => { if (c === null) return null; const cell = s.rows.get(r)[c]; const x = cell ? canon(cell, d) : null; return x === null ? null : x; };
  const byKey = new Map(); const noKeyA = [];
  let dupKeys = 0;
  const countA = new Map(), countB = new Map();
  for (const r of ra) { const x = k(sa, A.date1904, r, kcA); if (x === null) { noKeyA.push(r); continue; } countA.set(x, (countA.get(x) || 0) + 1); if (!byKey.has(x)) byKey.set(x, []); byKey.get(x).push(r); }
  const rows = []; const used = new Set(); let noKeyAt = 0;
  for (const r of rb) {
    const x = k(sb, B.date1904, r, kcB);
    if (x === null) { if (noKeyAt < noKeyA.length) { const o = noKeyA[noKeyAt++]; used.add(o); rows.push([o, r]); } else rows.push([null, r]); continue; }
    countB.set(x, (countB.get(x) || 0) + 1);
    const list = byKey.get(x);
    if (list && list.length) { const o = list.shift(); used.add(o); rows.push([o, r]); } else rows.push([null, r]);
  }
  for (const [x, n] of countA) if (n > 1 || (countB.get(x) || 0) > 1) dupKeys++;
  for (const [x, n] of countB) if (n > 1 && !countA.has(x)) dupKeys++;
  let moved = 0, last = -1;
  for (const p of rows) if (p[0] !== null) { if (p[0] < last) moved++; last = p[0]; }
  for (const r of ra) if (!used.has(r)) rows.push([r, null]);
  return { rows, dupKeys, moved };
}

// a mapper of the old sheets' row and column numbers to the new ones (for formulas): each pair of sheets keeps its
// matched rows and columns; a row between two matched ones moves with the one above it (or below it, at the top); a
// row that is gone gives null
function mapper(al) {
  if (al.how === 'position') return { row: (x) => x, col: (x) => x };
  const mk = (list) => {
    const olds = [], news = [], gone = new Set();
    for (const [o, n] of list) { if (o !== null && n !== null) { olds.push(o); news.push(n); } else if (o !== null) gone.add(o); }
    const ord = olds.map((o, k) => k).sort((x, y) => olds[x] - olds[y]);
    const so = Int32Array.from(ord, (k) => olds[k]), sn = Int32Array.from(ord, (k) => news[k]);
    return (x) => {
      if (gone.has(x)) return null;
      if (!so.length) return x;
      let lo = 0, hi = so.length - 1, at = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (so[m] <= x) { at = m; lo = m + 1; } else hi = m - 1; }
      if (at >= 0) return sn[at] + (x - so[at]);
      return sn[0] - (so[0] - x);
    };
  };
  return { row: mk(al.rows), col: mk(al.cols) };
}

// compareBooks(A, B, { rows, key, onProgress, limits }) -> { sheets: [...], list: [...], counts, over, … }
// onProgress({ what: 'compare', sheet, sheets, name }) for each pair of sheets
export function compareBooks(A, B, { rows: mode = 'auto', key = 0, onProgress = null, limits: L = LIMITS } = {}) {
  const sp = pairSheets(A, B);
  const list = [];
  let over = 0;
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const extra = { shownOnly: 0, unsureValue: 0, unsureFormula: 0, sameCells: 0, noValueBoth: 0 };
  const add = (e) => { counts[e.k]++; if (list.length < L.list) list.push(e); else over++; };
  const sheets = [];
  // the pairing of each pair of sheets, first, so formulas that point at another sheet can be moved too
  const aligned = new Map();
  const total = sp.pairs.length;
  sp.pairs.forEach((p, k) => {
    const sa = A.sheets[p.a], sb = B.sheets[p.b];
    if (onProgress) onProgress({ what: 'compare', sheet: k + 1, sheets: total, name: sb.name });
    const budget = { left: L.align, rough: false };
    aligned.set(p.a, { pair: p, al: alignSheets(sa, sb, A, B, { rows: mode, key }, budget) });
  });
  const maps = new Map(); // old sheet name (lower case) -> { name: new name, row, col }
  for (const { pair, al } of aligned.values()) maps.set(A.sheets[pair.a].name.toLowerCase(), { name: B.sheets[pair.b].name, renamed: A.sheets[pair.a].name !== B.sheets[pair.b].name, ...mapper(al) });
  const goneSheets = new Set(sp.removed.map((i) => A.sheets[i].name.toLowerCase()));

  for (const i of sp.removed) { const s = A.sheets[i]; add({ k: 'sheetRemoved', sheet: s.name, n: s.cells }); sheets.push({ old: s.name, new: null, status: 'removed', cells: s.cells, hidden: s.state !== 'visible' }); }
  for (const j of sp.added) { const s = B.sheets[j]; add({ k: 'sheetAdded', sheet: s.name, n: s.cells }); sheets.push({ old: null, new: s.name, status: 'added', cells: s.cells, hidden: s.state !== 'visible' }); }

  for (const { pair, al } of aligned.values()) {
    const sa = A.sheets[pair.a], sb = B.sheets[pair.b];
    const here = { ...Object.fromEntries(KINDS.map((k) => [k, 0])), shownOnly: 0, unsure: 0, noValueBoth: 0 };
    const sheetName = sb.name;
    const before = list.length + over;
    const put = (e) => { e.sheet = sheetName; here[e.k]++; add(e); };
    if (pair.how !== 'name') put({ k: 'sheetRenamed', from: sa.name, to: sb.name, caseOnly: pair.how === 'case' });
    const own = maps.get(sa.name.toLowerCase());
    // the old formula with its references moved as the rows and columns were
    const moveF = (f) => walkRefs(f, (x) => {
      const target = x.sheet === null ? own : maps.get(x.sheet.toLowerCase());
      if (!target) return x.sheet !== null && goneSheets.has(x.sheet.toLowerCase()) ? false : x.sheet !== null ? { sheet: x.sheet } : null;
      const sheet = x.sheet === null ? undefined : target.renamed ? target.name : x.sheet;
      if (x.kind === 'cell') { const r = target.row(x.r), c = target.col(x.c); return r === null || c === null ? false : { r, c, sheet }; }
      if (x.kind === 'cols') { const c = target.col(x.c), c2 = target.col(x.c2); return c === null || c2 === null ? false : { c, c2, sheet }; }
      const r = target.row(x.r), r2 = target.row(x.r2); return r === null || r2 === null ? false : { r, r2, sheet };
    });
    const colPairs = al.cols.filter((x) => x[0] !== null && x[1] !== null);
    // columns added and removed (their cells are in that line, not each listed)
    for (const [o, n] of al.cols) {
      if (o !== null && n !== null) continue;
      const s = o !== null ? sa : sb, c = o !== null ? o : n, d = o !== null ? A.date1904 : B.date1904;
      let cells = 0; const sample = [];
      for (const r of rowList(s)) { const cell = s.rows.get(r)[c]; if (cell) { cells++; if (sample.length < 6) sample.push(cellName(r, c) + ' ' + shownOrFormula(cell, d)); } }
      put({ k: o !== null ? 'colRemoved' : 'colAdded', oc: o, nc: n, n: cells, sample });
    }
    for (const [o, n] of al.rows) {
      if (o === null || n === null) {
        const s = o !== null ? sa : sb, r = o !== null ? o : n, d = o !== null ? A.date1904 : B.date1904;
        const cells = s.rows.get(r); let k2 = 0; const sample = [];
        for (let c = 0; c < cells.length; c++) if (cells[c]) { k2++; if (sample.length < 6) sample.push(cellName(r, c) + ' ' + shownOrFormula(cells[c], d)); }
        put({ k: o !== null ? 'rowRemoved' : 'rowAdded', or: o, nr: n, n: k2, sample });
        continue;
      }
      const x = sa.rows.get(o), y = sb.rows.get(n);
      for (const [co, cn] of colPairs) {
        const u = x[co] || null, v = y[cn] || null;
        if (!u && !v) continue;
        const e = { or: o, oc: co, nr: n, nc: cn };
        if (!u || !v) { Object.assign(e, sides(u, v, A.date1904, B.date1904)); e.k = u ? 'removed' : 'added'; put(e); continue; }
        const vu = canon(u, A.date1904), vv = canon(v, B.date1904);
        const vEq = vu === null || vv === null ? null : vu === vv;
        let fEq;
        if (u.f === undefined && v.f === undefined) fEq = u.fz || v.fz ? null : true;
        else if (u.f === undefined || v.f === undefined) fEq = (u.fz && u.f === undefined) || (v.fz && v.f === undefined) ? null : false;
        else if (u.fz === 'cut' || v.fz === 'cut' || u.fz === 'shared' || v.fz === 'shared') fEq = null;
        else { const fu = formulaShown(u.f), fv = formulaShown(v.f); fEq = fu === fv || formulaShown(moveF(u.f)) === formulaShown(normF(v.f)); }
        // the same formula and no saved result in either file: nothing to list, and not the same either (its value was
        // not compared): counted for the sheet's line and the total, not cell by cell
        if (fEq === true && vEq === null && u.nv && v.nv) { extra.noValueBoth++; here.noValueBoth++; continue; }
        if (vEq === true && fEq === true) {
          extra.sameCells++;
          if ((u.z || 'General') !== (v.z || 'General') && shown(u, A.date1904) !== shown(v, B.date1904)) { extra.shownOnly++; here.shownOnly++; }
          continue;
        }
        Object.assign(e, sides(u, v, A.date1904, B.date1904));
        if (vEq === false && fEq === false) e.k = 'both';
        else if (vEq === false) { e.k = 'value'; if (fEq === null) { e.note = 'formulaUnsure'; extra.unsureFormula++; } }
        else if (fEq === false) { e.k = 'formula'; if (vEq === null) { e.note = 'valueUnsure'; extra.unsureValue++; } }
        else { e.k = 'unsure'; e.note = vEq === null ? 'valueUnsure' : 'formulaUnsure'; if (vEq === null) extra.unsureValue++; else extra.unsureFormula++; }
        put(e);
      }
    }
    const listed = list.length + over - before;
    sheets.push({ old: sa.name, new: sb.name, status: listed ? 'changed' : here.noValueBoth ? 'unsure' : here.shownOnly ? 'shown' : 'same', how: al.how, fell: al.fell || null, rough: !!al.rough, keyMissing: !!al.keyMissing, dupKeys: al.dupKeys || 0, moved: al.moved || 0, renamed: pair.how !== 'name' ? pair.how : null, counts: here, cellsOld: sa.cells, cellsNew: sb.cells, hidden: sa.state !== 'visible' || sb.state !== 'visible' });
  }
  // the order of the sheet list: the new workbook's order, the removed ones where they were
  const orderOf = (s) => { const j = s.new !== null ? B.sheets.findIndex((x) => x.name === s.new) : -1; if (j >= 0) return j; const i = A.sheets.findIndex((x) => x.name === s.old); return i - 0.5; };
  sheets.sort((p, q) => orderOf(p) - orderOf(q));
  const notWorksheets = { old: A.sheets.filter((s) => s.kind !== 'worksheet').map((s) => s.name), new: B.sheets.filter((s) => s.kind !== 'worksheet').map((s) => s.name) };
  return { sheets, list, over, counts, extra, notWorksheets, mode, key, notes: { old: A.notes, new: B.notes }, other: { old: A.other, new: B.other }, date1904: { old: A.date1904, new: B.date1904 }, formats: { old: A.format, new: B.format } };
}
function shownOrFormula(cell, d) { if (cell.f !== undefined) return formulaShown(cell.f) + (cell.nv ? '' : ' → ' + shown(cell, d)); return shown(cell, d); }
// the words of the two sides of a changed cell: shown values (stored values when the shown ones are the same), formulas
function sides(u, v, du, dv) {
  let ov = u ? shown(u, du) : '', nv = v ? shown(v, dv) : '';
  if (u && v && ov === nv && canon(u, du) !== canon(v, dv)) { ov = stored(u); nv = stored(v); if (ov === nv) { ov = typeName(u) + ' ' + ov; nv = typeName(v) + ' ' + nv; } }
  if (u && u.t === 's' && u.v === '') ov = '(empty text)';
  if (v && v.t === 's' && v.v === '') nv = '(empty text)';
  if (u && u.nv) ov = '(no saved result)';
  if (v && v.nv) nv = '(no saved result)';
  return { ov, nv, of: u && u.f !== undefined ? formulaShown(u.f) : '', nf: v && v.f !== undefined ? formulaShown(v.f) : '' };
}
const typeName = (c) => ({ n: '(number)', d: '(date)', s: '(text)', b: '(TRUE/FALSE)', e: '(error)' }[c.t] || '');
