// XLSX to CSV: the sheets of a workbook (.xlsx, .xlsm, .xls) written as CSV files. The workbook is read with the
// sheet-read engine (src/sheet-read/, a copy of the sheet-read engine) as a stream of rows; nothing of a
// sheet is kept but counts and its first rows. Two passes over each file: scanBook() reads every worksheet once to count
// what the page says before saving (rows and columns, hidden rows, merged ranges, formulas without a saved result,
// error values, dates that are not written as dates, …); writeSheet() reads one sheet again and writes its CSV, row by
// row, into Blob pieces. No DOM here: the page's worker (src/xlsx-csv-worker.js), the page (src/tools/xlsx-to-csv.js:
// the preview uses fieldOf) and the Node tests (tests/xlsx-csv.mjs) use it.
//
// What a cell becomes (the same function, fieldOf, for the preview and the file):
//   mode 'stored' (the default): text as it is; TRUE / FALSE; an error value as its text (#N/A); a number in the
//     shortest decimal that gives the same double, never in exponent form; a date or time cell (by its number format,
//     the engine's isDateFormat) as YYYY-MM-DD, YYYY-MM-DD hh:mm:ss or, for a value from 0 to under 1 whose format has no
//     date part, hh:mm:ss, rounded to the second, in the workbook's own date system (1900 or 1904), with no time zone.
//     Not turned into a date, and counted: a 1900-system number under 61 (before 1900-03-01, where the 1900 system
//     counts a February 29 that never was: [MS-XLS] 2.5.65), a negative number, one past 9999-12-31, and a cell whose
//     format counts elapsed time ([h], [m], [s]).
//   mode 'shown': the text the cell's number format gives (the engine's formatValue, English (United States)); a cell
//     whose format it draws only approximately is counted, and so is a cell under a short date format that Excel shows
//     by the computer's regional settings (built-in 14 and 22, [$-F800], [$-F400]).
// A CSV line: RFC 4180 quoting (a field holding the delimiter, a double quote, CR or LF is put in double quotes, and a
// double quote in it is written twice), CRLF after every line, every line as wide as the sheet's used columns; the
// first line is row 1 and the first field column A, so a row or column without values in between stays an empty line
// or field. Empty rows and columns after the last value are not written. A value inside a merged range but not in its
// top-left cell is left out and counted. A text cell that a spreadsheet may take as a formula is counted with the site's
// one rule (safe-out.js csvFormula) and written as it is.
// Merged ranges filled (a choice, `fill`; the default 'top' is the rule above): 'all' writes the value of each range's
// top-left cell into every cell of the range, 'down' into the cells below it in the range's first column, 'right' into
// the cells right of it in the range's first row; the rule of Unmerge Cells and Fill (src/unmerge-cells.js): the
// top-left cell's value as saved (a formula gives its saved result, a date stays a date), and a cell of the range that
// holds a value of its own keeps it and is counted. Where ranges overlap (a damaged file), each cell is filled once, from
// the range whose top-left cell comes first (top row, then left column), as on that page; when that cell is empty, so
// is this one.
import { open, rows, BUILTIN, serialDate } from './sheet-read/index.js';
import { compileFormat, MAX_SERIAL } from './sheet-read/numfmt.js';
import { csvFormula, fileStem, uniqueNames } from './safe-out.js';
import { tally } from './heavy.js';

export const DELIMS = { comma: ',', semicolon: ';', tab: '\t' };
export const PREVIEW_ROWS = 20, PREVIEW_COLS = 30, PREVIEW_CHARS = 200;
// the engine's limit on the time to read one sheet is raised from 60 seconds: the page shows the rows read and has Stop
export const READ_LIMITS = { ms: 30 * 60 * 1000 };
const PIECE = 32 << 20; // output bytes kept as arrays before they are put into one Blob piece
const BUF = 1 << 20;    // characters of CSV text gathered before they are encoded

// ---------- one field ----------
// the shortest decimal that gives the same double, without an exponent (String(1e21) is "1e+21")
export function decimal(x) {
  if (Object.is(x, -0)) return '0';
  const s = String(x);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const digits = m[2] + (m[3] || ''), e = Number(m[4]);
  if (e >= 0) {
    const at = 1 + e;
    return m[1] + (digits.length <= at ? digits + '0'.repeat(at - digits.length) : `${digits.slice(0, at)}.${digits.slice(at)}`);
  }
  return `${m[1]}0.${'0'.repeat(-e - 1)}${digits}`;
}

// what a date format has: a date part (y, m month, d), a time part (h, minute, s, AM/PM, parts of a second), elapsed time
const shapes = new Map();
export function formatShape(code) {
  if (!code) return null;
  let s = shapes.get(code);
  if (s) return s;
  let toks = [];
  try { const f = compileFormat(code); toks = f.nums.length ? f.nums[0].toks : []; } catch { toks = []; }
  s = {
    date: toks.some((k) => k.k === 'date' && (k.u === 'y' || k.u === 'm' || k.u === 'd')),
    time: toks.some((k) => (k.k === 'date' && (k.u === 'h' || k.u === 'M' || k.u === 's')) || k.k === 'ampm' || k.k === 'sub'),
    elapsed: toks.some((k) => k.k === 'abs'),
  };
  if (shapes.size > 2000) shapes.clear();
  shapes.set(code, s);
  return s;
}
// formats Excel shows by the computer's regional settings: built-in 14 and 22 (the engine draws them as M/D/YYYY) and
// the system long date and time
const REGIONAL = new Set([BUILTIN[14], BUILTIN[22]]);
export const regional = (code) => !!code && (REGIONAL.has(code) || /\[\$-F[48]00\]/i.test(code));

const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (secs) => `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
// a date or time cell as stored: { text, notDate, subSecond }
export function dateField(v, code, date1904) {
  const shape = formatShape(code) || { date: v >= 1, time: false, elapsed: false }; // (no format: a cell of type d, ISO 8601 in the file)
  if (!Number.isFinite(v) || shape.elapsed) return { text: Number.isFinite(v) ? decimal(v) : String(v), notDate: true };
  const exact = v * 86400, total = Math.round(exact);
  const subSecond = Math.abs(exact - total) > 0.001;
  // a time of day that rounds up to the next midnight is 00:00:00 (a cell without a date part does not move to a next day)
  if (!shape.date && v >= 0 && v < 1) return { text: clock(total % 86400), subSecond };
  const max = MAX_SERIAL[date1904 ? 1 : 0];
  const day = Math.floor(total / 86400), secs = total - day * 86400;
  if (v < 0 || (!date1904 && v < 61) || day > max) return { text: decimal(v), notDate: true };
  const d = serialDate(day, date1904);
  const date = `${pad(d.y, 4)}-${pad(d.m)}-${pad(d.d)}`;
  return { text: secs === 0 && !shape.time ? date : `${date} ${clock(secs)}`, subSecond };
}

// The field of a cell (null: an empty cell) in a mode; k: counts to add to (or null)
export function fieldOf(c, mode, date1904, k = null) {
  if (!c) return '';
  if (mode === 'shown') {
    const t = c.w !== undefined ? c.w : c.t === 'b' ? (c.v ? 'TRUE' : 'FALSE') : String(c.v);
    if (k) {
      if (c.unread || ((c.t === 'd' || c.t === 'n') && regional(c.z))) k.approx++;
      if (c.t === 's' && csvFormula(t)) k.formulaText++;
    }
    return t;
  }
  switch (c.t) {
    case 's': if (k && csvFormula(c.v)) k.formulaText++; return c.v;
    case 'b': return c.v ? 'TRUE' : 'FALSE';
    case 'e': return String(c.v);
    case 'd': { const r = dateField(c.v, c.z, date1904); if (k) { if (r.notDate) k.notDate++; if (r.subSecond) k.subSecond++; } return r.text; }
    default: return typeof c.v === 'number' ? decimal(c.v) : String(c.v);
  }
}
const isValue = (c) => !!c && !(c.t === 's' && c.v === '');

// ---------- one line ----------
const QUOTE = { ',': /[",\r\n]/, ';': /[";\r\n]/, '\t': /["\t\r\n]/ };
export function csvLine(fields, delim) {
  const q = QUOTE[delim] || new RegExp(`["\\r\\n${delim.replace(/[\\\]^-]/g, '\\$&')}]`);
  let s = '';
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (i) s += delim;
    s += q.test(f) ? `"${f.replace(/"/g, '""')}"` : f;
  }
  return s + '\r\n';
}

// ---------- counts ----------
// per mode and per choice about hidden rows and columns: all cells, or those in visible rows and columns (vis)
const cellCounts = () => ({ cells: 0, formulas: 0, errors: 0, formulaText: 0, notDate: 0, subSecond: 0, differ: 0 });
export const newCounts = () => ({
  all: cellCounts(), vis: cellCounts(),
  shownAll: { approx: 0, formulaText: 0 }, shownVis: { approx: 0, formulaText: 0 },
  rows: 0, cols: 0,                         // the used range: the last row and column with a value (1-based)
  rowsVis: 0, colsVis: 0,                   // the same over the cells in rows and columns that are not hidden
  hiddenRows: 0, hiddenCols: 0,             // hidden (or filtered out) within the used range
  hiddenRowsVis: 0, hiddenColsVis: 0,       // hidden within rowsVis and colsVis (the lines and fields left out)
  merges: 0, noValue: 0, outsideRows: 0, badRowNumbers: 0, outsideRowCells: 0, outsideCols: 0, outOfOrder: 0, badNumbers: 0, badRefs: 0,
  textCut: 0,                               // text cells of the sheet longer than the engine's limit, cut there (sheet-read text-cut)
  chars: 0,                                 // characters of text in the cells with a value (what gathering rows holds)
});

function hiddenMask(info) {
  const m = new Uint8Array(16384);
  for (const [a, b] of info.hiddenCols) for (let c = Math.max(0, a); c <= Math.min(16383, b); c++) m[c] = 1;
  return m;
}

// The engine's open() with this page's limits; the sheets with what scanBook found
async function openBook(input, limits = null) { return open(input, { limits: { ...READ_LIMITS, ...(limits || {}) } }); }

// scanBook(input, { onProgress, limits }) -> { error, detail } | { format, date1904, notes, sheets } (limits: the
// reader's limits changed, for the tests: a sheet over 8,000,000 cells takes minutes to read)
// sheets: [{ name, state, kind, dims, counts, preview: [{ row, hidden, cells }], merges, lastRow, error }]
// onProgress({ sheet, sheets, name, row, last }): the row being read of the sheet's stated last row (last: 0 when the
// file states none), every 1,000 rows and at the end of each sheet.
export async function scanBook(input, { onProgress = null, limits = null } = {}) {
  const doc = await openBook(input, limits);
  if (doc.error) return { error: doc.error, detail: doc.detail };
  const work = doc.sheets.map((s, i) => [s, i]).filter(([s]) => s.kind === 'worksheet');
  const out = [];
  let n = 0;
  for (const [sh, i] of doc.sheets.map((s, k) => [s, k])) {
    const base = { name: sh.name, state: sh.state, kind: sh.kind, dims: sh.dims };
    if (sh.kind !== 'worksheet') { out.push(base); continue; }
    n++;
    const last = lastRowOf(sh.dims);
    const tell = (row) => { if (onProgress) onProgress({ sheet: n, sheets: work.length, name: sh.name, row, last }); };
    tell(0);
    const k = newCounts(), preview = [], hiddenRowList = [];
    const it = rows(doc, i);
    let mask = null, prevRow = 0, seen = 0, previewVis = 0;
    const tS = { formulaText: 0, notDate: 0, subSecond: 0 }, tW = { approx: 0, formulaText: 0 };
    for await (const r of it) {
      if (!mask) mask = hiddenMask(it.info);
      if (r.row <= prevRow) k.outOfOrder++;
      prevRow = Math.max(prevRow, r.row);
      if (r.hidden) hiddenRowList.push(r.row);
      const cells = r.cells;
      for (let c = 0; c < cells.length; c++) {
        const x = cells[c];
        if (!isValue(x)) continue;
        const vis = !r.hidden && !mask[c];
        tS.formulaText = tS.notDate = tS.subSecond = 0; tW.approx = tW.formulaText = 0;
        const stored = fieldOf(x, 'stored', doc.date1904, tS), shown = fieldOf(x, 'shown', doc.date1904, tW);
        if (typeof x.v === 'string') k.chars += x.v.length;
        for (let j = vis ? 2 : 1; j--;) {
          const z = j ? k.vis : k.all, w = j ? k.shownVis : k.shownAll;
          z.cells++;
          if (x.f) z.formulas++;
          if (x.t === 'e') z.errors++;
          if (stored !== shown) z.differ++;
          z.formulaText += tS.formulaText; z.notDate += tS.notDate; z.subSecond += tS.subSecond;
          w.approx += tW.approx; w.formulaText += tW.formulaText;
        }
        if (r.row > k.rows) k.rows = r.row;
        if (c + 1 > k.cols) k.cols = c + 1;
        if (vis) { if (r.row > k.rowsVis) k.rowsVis = r.row; if (c + 1 > k.colsVis) k.colsVis = c + 1; }
      }
      if (preview.length < PREVIEW_ROWS * 2 && (previewVis < PREVIEW_ROWS || preview.length < PREVIEW_ROWS)) {
        preview.push({ row: r.row, hidden: !!r.hidden, cells: cells.slice(0, PREVIEW_COLS).map(clipCell) });
        if (!r.hidden) previewVis++;
      }
      if ((++seen % 1000) === 0) tell(r.row);
    }
    const info = it.info;
    if (!mask) mask = hiddenMask(info);
    tell(last || prevRow);
    for (const x of new Set(hiddenRowList)) { if (x <= k.rows) k.hiddenRows++; if (x <= k.rowsVis) k.hiddenRowsVis++; }
    for (let c = 0; c < k.cols; c++) if (mask[c]) { k.hiddenCols++; if (c < k.colsVis) k.hiddenColsVis++; }
    k.merges = info.merges.length;
    k.noValue = info.formulasNoValue || 0;
    // the size of the CSV when merged ranges are filled, for each way of filling (the ranges and hidden rows are known now)
    if (info.merges.length && k.rows) k.fill = fillSizes(info.merges, k, hiddenRowList, mask);
    for (const x of info.notes) {
      // (what they are: whole rows past the last row (.xlsx), cells past the last row (.xls), cells past the last column)
      if (x.code === 'cells-outside') { k.outsideRows += x.rows || 0; k.badRowNumbers += x.rowsBadNumber || 0; k.outsideRowCells += x.cellsPastRow || 0; k.outsideCols += x.cellsPastCol || 0; }
      else if (x.code === 'bad-numbers') k.badNumbers += x.detail;
      else if (x.code === 'text-cut') k.textCut += x.detail;
      else if (x.code === 'bad-string-refs') k.badRefs += x.detail;
    }
    out.push({ ...base, index: i, dims: info.dims || sh.dims, counts: k, preview, merges: info.merges, hiddenCols: info.hiddenCols, lastRow: prevRow, error: info.error });
  }
  // the engine's notes on the whole workbook; bad-string-refs is per sheet above (the engine adds it to the workbook's
  // list once per sheet read)
  const notes = doc.notes.filter((x) => x.code !== 'bad-string-refs').map((x) => ({ ...x }));
  return { format: doc.format, date1904: doc.date1904, notes, sheets: out };
}
// the last row of a stated range ('A1:H120' -> 120), 0 when none: the digits that end the text, white space after them
// left out (trimEnd takes off the characters of \s), read from the end by index: the pattern ([0-9]+)\s*$ looked from
// each digit of a long run of digits to the end of the text
export function lastRowOf(dims) {
  const s = String(dims || '').trimEnd();
  let a = s.length;
  while (a > 0 && s.charCodeAt(a - 1) >= 48 && s.charCodeAt(a - 1) <= 57) a--;
  return a < s.length ? Number(s.slice(a)) : 0;
}
// a range's text from 1-based last row and column ('H120')
export function cellName(row, col) {
  let s = '';
  for (let c = col; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s + row;
}
function clipCell(x) {
  if (!x) return null;
  const c = { v: x.v, t: x.t };
  if (x.z !== undefined) c.z = x.z;
  if (x.w !== undefined) c.w = x.w;
  if (x.f) c.f = 1;
  if (x.unread) c.unread = 1;
  if (typeof c.v === 'string' && c.v.length > PREVIEW_CHARS) { c.v = c.v.slice(0, PREVIEW_CHARS); c.cut = 1; }
  if (typeof c.w === 'string' && c.w.length > PREVIEW_CHARS) { c.w = c.w.slice(0, PREVIEW_CHARS); c.cut = 1; }
  return c;
}

// The size of a sheet's CSV for a choice about hidden rows and columns: { rows, cols } (lines and fields, the hidden
// ones left out when hidden is 'leave') and { lastRow, lastCol } (the sheet's last row and column written, 1-based)
export function sizeOf(sheet, hidden, fill = 'top') {
  const k = sheet.counts;
  const f = fill !== 'top' && k.fill && k.fill[fill];
  if (f) return { ...f[hidden === 'leave' ? 'leave' : 'keep'] };
  if (hidden !== 'leave') return { rows: k.rows, cols: k.cols, lastRow: k.rows, lastCol: k.cols };
  return { rows: k.rowsVis - k.hiddenRowsVis, cols: k.colsVis - k.hiddenColsVis, lastRow: k.rowsVis, lastCol: k.colsVis };
}

// ---------- file names ----------
// <workbook>-<sheet>.csv for each [workbook file name, sheet name], made safe for file names (safe-out.js fileStem, at
// most 100 bytes each part) and different from each other as a file system that ignores case sees them (uniqueNames);
// renamed: the sheet names that could not be used as they are
export const BOOK_EXT = /\.(xlsx|xlsm|xltx|xltm|xls)$/i;
export function csvNames(pairs) {
  const books = pairs.map(([book]) => fileStem(book, { ext: BOOK_EXT, fallback: 'workbook', maxBytes: 100 }));
  // (a sheet name is not a path: / and \ become _ like the other characters a file name cannot hold, before fileStem, which
  // would keep only what follows the last one)
  const names = uniqueNames(pairs.map(([, sheet], i) => `${books[i]}-${fileStem(String(sheet).replace(/[\\/]/g, '_'), { fallback: 'sheet', maxBytes: 100 })}.csv`));
  return { names, renamed: names.map((n, i) => n !== `${books[i]}-${pairs[i][1]}.csv`) };
}

// ---------- merged ranges, found as the rows go by ----------
// mergeIndex(merges) -> { row(r), inside(c) }: row(r) moves to row r (0-based, rows in increasing order); inside(c) is true
// when the cell (r, c) lies in a merged range other than at that range's own top-left cell. A Fenwick tree over the columns
// counts the ranges that cover each column (a range is added when its first row is reached and taken off after its last),
// and the top-left corners of the ranges starting on this row are counted per column: inside = covered by more ranges
// than it is the corner of. So ranges that overlap (Excel does not make them; a file may list them) follow one rule: a
// cell is kept only when it is the top-left corner of every range that covers it. Each range is added and taken off
// once and a cell costs log(columns) (a scan of every range over the row for each cell took square time: 80,000
// overlapping ranges, 38.6 s; review 2026-12-06).
export function mergeIndex(list, cols = 16384) {
  // a range written with its corners swapped (a damaged .xls can say first row 9, last row 2) is the same range: put right,
  // so it cannot cover the wrong rows and hide or keep other values
  const merges = list.map((m) => ({ s: { r: Math.min(m.s.r, m.e.r), c: Math.min(m.s.c, m.e.c) }, e: { r: Math.max(m.s.r, m.e.r), c: Math.max(m.s.c, m.e.c) } }));
  const starts = merges.slice().sort((a, b) => a.s.r - b.s.r), ends = merges.slice().sort((a, b) => a.e.r - b.e.r);
  const tree = new Int32Array(cols + 1);
  const add = (i, d) => { for (i++; i <= cols; i += i & -i) tree[i] += d; };
  const span = (m, d) => { const a = Math.max(0, Math.min(cols - 1, m.s.c)), b = Math.max(0, Math.min(cols - 1, m.e.c)); add(a, d); if (b + 1 < cols) add(b + 1, -d); };
  const at = (i) => { let s = 0; for (i++; i > 0; i -= i & -i) s += tree[i]; return s; };
  let si = 0, ei = 0, live = 0, corners = new Map();
  return {
    row(r) {
      corners = new Map();
      for (; si < starts.length && starts[si].s.r <= r; si++) { const m = starts[si]; span(m, 1); live++; if (m.s.r === r) corners.set(m.s.c, (corners.get(m.s.c) || 0) + 1); }
      for (; ei < ends.length && ends[ei].e.r < r; ei++) { span(ends[ei], -1); live--; }
    },
    inside: (c) => live > 0 && c < cols && at(c) > (corners.get(c) || 0),
  };
}
// ---------- merged ranges filled with their top-left value (a choice) ----------
export const FILLS = ['top', 'all', 'down', 'right'];
// cells one sheet may fill, counted before writing (each range's cells but its top-left one, overlapping ranges each
// counted): the same number as Unmerge Cells and Fill's limit of covered cells (src/unmerge-cells.js LIMITS.cells). Time
// at that number: research/xlsx-to-csv/fill-measure.csv
export const FILL_CELLS = 4000000;
const MAX_COL = 16384, MAX_ROW = 1048576;
// The ranges a way of filling can give values to: those whose top-left cell lies within the sheet's values (rows and
// cols: the last row and column with a value, 1-based; a top-left cell past them is empty), each as the box of the cells
// it gives a value to with its top-left cell { r1, c1, r2, c2 } (0-based), in order of top row then left column.
// cells: the cells they fill together, the top-left ones not counted.
export function fillBoxes(merges, fill, rows, cols) {
  const out = [];
  let cells = 0;
  if (fill === 'top' || !FILLS.includes(fill)) return { boxes: out, cells };
  for (const m of merges || []) {
    const r1 = Math.min(m.s.r, m.e.r), c1 = Math.min(m.s.c, m.e.c);
    if (r1 + 1 > rows || c1 + 1 > cols) continue;
    const r2 = Math.min(Math.max(m.s.r, m.e.r), MAX_ROW - 1), c2 = Math.min(Math.max(m.s.c, m.e.c), MAX_COL - 1);
    const b = fill === 'all' ? { r1, c1, r2, c2 } : fill === 'down' ? { r1, c1, r2, c2: c1 } : { r1, c1, r2: r1, c2 };
    const n = (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1) - 1;
    if (n <= 0) continue;
    cells += n;
    out.push(b);
  }
  out.sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1);
  return { boxes: out, cells };
}

// The sizes of the CSV with ranges filled, for each way: { all: { cells, keep, leave, hiddenRows, hiddenCols }, … }
// (keep/leave as sizeOf gives them). A filled range is taken to reach its whole box, so a range whose top-left cell is
// empty but lies among the values (the file may hold one) makes the CSV as large as if it had a value: its cells are
// empty fields. hiddenRows: the numbers of the hidden rows (1-based, as the reader gave them); mask: hidden columns.
export function fillSizes(merges, k, hiddenRows, mask) {
  const hid = [...new Set(hiddenRows)].sort((a, b) => a - b);
  // the start of the run of hidden rows each hidden row is in, so the last visible row up to a row is found by halving
  const runStart = new Int32Array(hid.length);
  for (let i = 0; i < hid.length; i++) runStart[i] = i && hid[i - 1] === hid[i] - 1 ? runStart[i - 1] : hid[i];
  const find = (row) => { let lo = 0, hi = hid.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (hid[mid] === row) return mid; if (hid[mid] < row) lo = mid + 1; else hi = mid - 1; } return -1; };
  const visRow = (row) => { const i = find(row); return i < 0 ? row : runStart[i] - 1; }; // 1-based; 0: none
  const below = (row) => { let lo = 0, hi = hid.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (hid[mid] <= row) lo = mid + 1; else hi = mid; } return lo; }; // hidden rows up to row
  const prevVis = new Int32Array(MAX_COL);
  for (let c = 0, last = -1; c < MAX_COL; c++) { if (!mask[c]) last = c; prevVis[c] = last; }
  const hiddenColsTo = (n) => { let h = 0; for (let c = 0; c < n; c++) if (mask[c]) h++; return h; };
  const out = {};
  for (const fill of FILLS.slice(1)) {
    const { boxes, cells } = fillBoxes(merges, fill, k.rows, k.cols);
    let rows = k.rows, cols = k.cols, rowsVis = k.rowsVis, colsVis = k.colsVis;
    for (const b of boxes) {
      rows = Math.max(rows, b.r2 + 1); cols = Math.max(cols, b.c2 + 1);
      const vr = visRow(b.r2 + 1), vc = prevVis[b.c2];
      // the box's last visible row and column, when it has a visible cell at all
      if (vr >= b.r1 + 1 && vc >= b.c1) { rowsVis = Math.max(rowsVis, vr); colsVis = Math.max(colsVis, vc + 1); }
    }
    out[fill] = {
      cells,
      keep: { rows, cols, lastRow: rows, lastCol: cols },
      leave: { rows: rowsVis - below(rowsVis), cols: colsVis - hiddenColsTo(colsVis), lastRow: rowsVis, lastCol: colsVis },
      hiddenRows: below(rows), hiddenCols: hiddenColsTo(cols),
    };
  }
  return out;
}

// fillIndex(boxes, cols) -> { row(r, cells), at(c) }: row(r, cells) moves to row r (0-based, rows in increasing order,
// rows the file does not have given with cells null) and takes the top-left values of the ranges that start there;
// at(c) is the cell whose value (r, c) gets, or null. A cell belongs to the first range that reaches it, also when that
// range's top-left cell is empty (then it gets nothing). Each row costs the cells its ranges fill there (and the ranges
// that start on it), so a sheet costs the cells counted against FILL_CELLS.
export function fillIndex(boxes, cols) {
  let si = 0, active = [], cur = -1;
  const stamp = new Int32Array(cols), who = new Array(cols).fill(null);
  return {
    row(r, cells) {
      cur = r;
      for (; si < boxes.length && boxes[si].r1 <= r; si++) {
        const b = boxes[si];
        // (a range whose top row the file does not have, or whose top-left cell is empty, gives nothing but still holds
        // its cells)
        active.push({ ...b, top: b.r1 === r && cells && isValue(cells[b.c1]) ? cells[b.c1] : null });
      }
      let gone = false;
      for (const b of active) {
        if (b.r2 < r) { gone = true; continue; }
        for (let c = b.c1, end = Math.min(b.c2, cols - 1); c <= end; c++) {
          if (r === b.r1 && c === b.c1) continue;
          if (stamp[c] !== r + 1) { stamp[c] = r + 1; who[c] = b.top; }
        }
      }
      if (gone) active = active.filter((b) => b.r2 >= r);
    },
    any: () => active.some((b) => b.top),
    at: (c) => (c < cols && stamp[c] === cur + 1 ? who[c] : null),
  };
}

// a sheet whose rows the file lists out of order is gathered in memory to be written in row order: at most this many
// cells with values and this many characters of text in them (measured: research/xlsx-to-csv/measure.csv, rows listed
// backwards; the characters in research/xlsx-to-csv/measure-text.csv: 16,803,812 characters backwards, a peak of
// 163 MiB against 113 MiB in order; one cell may hold 32,767 of them)
export const GATHER_CELLS = 1000000, GATHER_CHARS = 16 * 1048576;

// ---------- writing one sheet ----------
export class WriteError extends Error { constructor(code, info = {}) { super(code); this.code = code; this.info = info; } }

// writeSheet(input, index, { mode, delim, bom, hidden, fill, scan, limit }, { onProgress }) -> { blob, rows, cols, bytes,
// mergedLeft, filled, kept, filledFormulaText }
// fill: 'top' (the default) or a way of filling merged ranges (FILLS); over FILL_CELLS: WriteError 'fill-over' before a
// line is written. filled: cells written with their range's top-left value; kept: cells inside a range, not its top-left
// one, that hold a value of their own and keep it (with fill; without, such values are left out: mergedLeft);
// filledFormulaText: filled cells whose text a spreadsheet may take as a formula (csvFormula)
// scan: this sheet's entry of scanBook (its used range, hidden rows/columns and merged ranges); limit: bytes the CSV may
// reach (over it: WriteError 'too-big' before more is kept). Rows the file lists out of order are gathered and written
// in row order, at most `gather` cells with values and `gatherChars` characters of text (over either: WriteError
// 'out-of-order' with the limit, info.what 'gathered' or 'gatheredChars'). onProgress({ row, last }) every 1,000 rows and at the end.
export async function writeSheet(input, index, { mode = 'stored', delim = ',', bom = true, hidden = 'keep', fill = 'top', scan, limit = Infinity, gather = GATHER_CELLS, gatherChars = GATHER_CHARS } = {}, { onProgress = null } = {}) {
  if (!FILLS.includes(fill)) throw new WriteError('bad-input');
  const k0 = scan.counts || { rows: 0, cols: 0 };
  const plan = fillBoxes(scan.merges || [], fill, k0.rows, k0.cols);
  if (plan.cells > FILL_CELLS) throw new WriteError('fill-over', { limit: FILL_CELLS, got: plan.cells });
  const doc = await openBook(input);
  if (doc.error) throw new WriteError('changed');
  const sh = doc.sheets[index];
  if (!sh || sh.name !== scan.name || sh.kind !== 'worksheet') throw new WriteError('changed');
  const leave = hidden === 'leave';
  // hidden rows are known only as they come (the engine gives a hidden row even without values, so it is in this set
  // before the empty lines around it are written)
  const hiddenRowSet = new Set();
  const { rows: lines, cols: width, lastRow: height, lastCol } = sizeOf(scan, hidden, plan.boxes.length ? fill : 'top');
  // a CSV is known before writing to need at least its delimiters and line ends (every line has all its fields): over the
  // limit, refused now as it would be part way. With ranges filled (a range across a whole row over many rows; 2026-12-16
  // review: A1:XFD1 over 100,000 rows took about 49 s of processor time before the same refusal) and without (a sheet
  // whose last column is XFD over 40,960 rows: about 30 s before the refusal, research/xlsx-to-csv/early-refusal.csv)
  if (Number.isFinite(limit)) {
    const least = (bom ? 3 : 0) + lines * (width > 0 ? width + 1 : 2);
    if (least > limit) throw new WriteError('too-big', { what: 'bytes', limit, got: least });
  }
  const enc = new TextEncoder();
  const blobs = [];
  // the bytes of the CSV, added before each piece is kept: over the limit, the writing stops before it holds more
  const out = tally({ bytes: { limit: Number.isFinite(limit) ? limit : Number.MAX_SAFE_INTEGER, code: 'too-big' }, gathered: { limit: gather, code: 'out-of-order' }, gatheredChars: { limit: gatherChars, code: 'out-of-order' } }, { error: (code, info) => new WriteError(code, info) });
  let arrays = [], held = 0, buf = '';
  const flush = (end) => {
    if (buf) { const b = enc.encode(buf); buf = ''; out.add('bytes', b.length); arrays.push(b); held += b.length; }
    if (held >= PIECE || (end && arrays.length)) { blobs.push(new Blob(arrays)); arrays = []; held = 0; }
  };
  // a run of empty lines (rows without values) is written in pieces too, so a far row cannot make one huge string; with
  // ranges filled, a row the file does not have but a range reaches is written with its filled fields
  const emptyLines = (from, to) => { for (let n = from; n <= to; n++) { if (filling) { filling.row(n - 1, null); if (filling.any()) { written = n - 1; writeRow({ row: n, cells: [], hidden: false }, true); if (onProgress && (n % 1000) === 0) onProgress({ row: n, last: lastTold }); continue; } } if (!(leave && hiddenRowSet.has(n))) { buf += empty; if (buf.length >= BUF) flush(false); } } };
  if (bom) { out.add('bytes', 3); arrays.push(new Uint8Array([0xef, 0xbb, 0xbf])); held += 3; }
  // merged ranges: a value in one that is not its top-left cell is left out
  const merged = mergeIndex(scan.merges || []);
  const filling = plan.boxes.length ? fillIndex(plan.boxes, lastCol) : null;
  // with a way of filling chosen, a cell inside a range that holds a value of its own keeps it, also when this way gives
  // the sheet nothing to fill (a range one row high filled down, one column wide filled across): 2026-12-16 review
  const keepOwn = fill !== 'top';
  // the last row the count goes to: the sheet's last row, or with ranges filled the CSV's last line when that is further
  // (one value at the top of a tall range fills rows the file does not have: they are counted as they are written)
  const lastTold = Math.max(scan.lastRow || 0, filling ? height : 0);
  let mergedLeft = 0, filled = 0, kept = 0, filledFormulaText = 0;
  const it = rows(doc, index, { display: mode === 'shown' });
  let mask = null, written = 0, keep = [], seen = 0, hiddenCols = null;
  const sorted = !(scan.counts && scan.counts.outOfOrder);
  const empty = width > 0 ? delim.repeat(width - 1) + '\r\n' : '\r\n';
  const fields = new Array(width);
  // (gap: a row the file does not have, already moved to by emptyLines)
  const writeRow = (r, gap = false) => {
    // the lines of rows without values before it
    emptyLines(written + 1, Math.min(r.row - 1, height));
    written = Math.max(written, r.row);
    // (a range's top-left value is taken from its row also when that row is hidden or past the lines written)
    if (filling && !gap) filling.row(r.row - 1, r.cells);
    if (r.row > height || (leave && r.hidden)) return;
    merged.row(r.row - 1);
    let w = 0;
    for (let c = 0; c < lastCol; c++) {
      if (leave && hiddenCols[c]) continue;
      let x = r.cells[c] || null;
      if (keepOwn) {
        if (isValue(x)) { if (merged.inside(c)) kept++; }
        else if (filling) { const t = filling.at(c); if (t) { x = t; filled++; fields[w++] = fieldOf(x, mode, doc.date1904, null); if (x.t === 's' && csvFormula(fields[w - 1])) filledFormulaText++; continue; } }
      } else if (x && merged.inside(c)) { if (isValue(x)) mergedLeft++; x = null; }
      fields[w++] = fieldOf(x, mode, doc.date1904, null);
    }
    for (; w < width; w++) fields[w] = '';
    buf += width > 0 ? csvLine(fields, delim) : '\r\n';
    if (buf.length >= BUF) flush(false);
  };
  for await (const r of it) {
    if (!mask) { mask = hiddenMask(it.info); hiddenCols = mask; }
    if (r.hidden) hiddenRowSet.add(r.row);
    if (!sorted) {
      let n = 0, chars = 0;
      for (const x of r.cells) if (isValue(x)) { n++; if (typeof x.v === 'string') chars += x.v.length; if (typeof x.w === 'string') chars += x.w.length; }
      out.add('gathered', n); out.add('gatheredChars', chars); keep.push(r); continue;
    }
    writeRow(r);
    if ((++seen % 1000) === 0 && onProgress) onProgress({ row: Math.min(r.row, lastTold || r.row), last: lastTold });
  }
  if (it.info.error) throw new WriteError('read', it.info.error);
  if (!mask) hiddenCols = hiddenMask(it.info);
  if (!sorted) {
    // rows out of order: in row order, the cells of a row listed twice put together (a later value wins)
    const byRow = new Map();
    for (const r of keep) { const o = byRow.get(r.row); if (!o) byRow.set(r.row, { ...r, cells: r.cells.slice() }); else { r.cells.forEach((x, c) => { if (x) o.cells[c] = x; }); if (r.hidden) o.hidden = true; } }
    keep = null;
    for (const r of [...byRow.values()].sort((a, b) => a.row - b.row)) writeRow(r);
  }
  // the empty lines after the last row given (hidden rows without values, at the end)
  emptyLines(written + 1, height);
  flush(true);
  if (onProgress) onProgress({ row: lastTold, last: lastTold });
  return { blob: new Blob(blobs, { type: 'text/csv;charset=utf-8' }), rows: lines, cols: width, bytes: out.used('bytes'), mergedLeft, filled, kept, filledFormulaText };
}
