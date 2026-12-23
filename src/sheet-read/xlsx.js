// SpreadsheetML packages (.xlsx, .xlsm, .xltx, .xltm), from ECMA-376 Part 1 (18.2 workbook, 18.3 worksheets,
// 18.4 shared strings, 18.8 styles) and Part 2 (Open Packaging Conventions: content types and relationships), with
// [MS-OFFMACRO2] 2.2.1.3-2.2.1.4 for the macro-enabled workbook content types and the VBA project relationship.
// Worksheets are read as a stream: rows come out while the sheet is being decompressed and parsed, and no tree of
// the sheet is built.

import { ReadError, entryBytes, entryChunks, entryHead } from './zip.js';
import { XmlTokenizer, parseXml, textDecoderFor, unescapeX } from './xml.js';
import { BUILTIN, formatValue, isDateFormat, compileFormat, serialDate } from './numfmt.js';

export const LIMITS = {
  part: 64 * 1024 * 1024,    // a part read whole (workbook, styles, shared strings), uncompressed
  stringChars: 32 * 1024 * 1024, // characters in all shared strings together
  sheet: 2 * 1024 * 1024 * 1024, // a worksheet part, read as a stream
  strings: 2 * 1024 * 1024,  // shared strings
  cells: 8 * 1000 * 1000,    // cells with a value in one sheet
  ms: 60000,                 // time to read one sheet, in milliseconds
  text: 32767,               // characters in a cell (Excel's specifications and limits)
  rows: 1048576, cols: 16384,
  merges: 1000000,
  sheets: 4096,
};

const REL_END = (t) => (t || '').replace(/^.*\//, '');
const CT_MAIN = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'xltx',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'xlsm',
  'application/vnd.ms-excel.template.macroEnabled.main+xml': 'xltm',
};

function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null; // an absolute URI: outside the package
  let parts;
  if (target[0] === '/') parts = target.slice(1).split('/');
  else parts = base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };

async function readPart(doc, path) {
  const e = doc.zip.entries.get(path.toLowerCase());
  if (!e) return null;
  return entryBytes(doc.src, e, doc.limits.part);
}

function collect(bytes, onOpen) {
  parseXml(bytes, { open: onOpen, close() {}, text() {} });
}

async function readRels(doc, part) {
  const b = await readPart(doc, relsOf(part));
  const rels = [];
  if (!b) return rels;
  collect(b, (n, a) => { if (n === 'Relationship') rels.push({ id: a.Id, type: REL_END(a.Type), external: a.TargetMode === 'External', target: a.Target, path: a.TargetMode === 'External' ? null : partPath(part, a.Target) }); });
  return rels;
}

// A defined name's formula as written can hold a path on the author's computer ('C:\\dir\\[Book.xlsx]Sheet1'!A1).
// external: it refers to another workbook; refShown: the same text with folder paths taken out of quoted names.
// Read in one pass each (2026-12-09): the patterns /\[[^\]]*\]/, /'(?:[^']|'')*[\\/:](?:[^']|'')*'!/ and
// /'((?:[^']|'')*)'!/g looked from each quote to the end of the text (time in the square of a run of quotes, and in its
// cube for the second); the same answers from the positions of the quotes.
export function nameRef(ref) {
  const i = ref.indexOf('[');
  const external = (i >= 0 && ref.indexOf(']', i + 1) > 0) || quotedPathBang(ref);
  return { ref, external, refShown: shownRef(ref) };
}
// whether a quote, then characters with each quote doubled, one of them \ / or :, then '! is somewhere in the text: the
// places the pattern can be part way through, kept as bits while the text is read once (1 inside before \ / :, 2 after
// the first quote of a pair there, 4 inside after \ / :, 8 after the first quote of a pair there, 16 after the quote
// that closes)
function quotedPathBang(s) {
  let st = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k], q = c === "'";
    if (st & 16 && c === '!') return true;
    let nx = q ? 1 : 0;
    if (st & 1) nx |= q ? 2 : c === '\\' || c === '/' || c === ':' ? 5 : 1;
    if (st & 2 && q) nx |= 1;
    if (st & 4) nx |= q ? 24 : 4;
    if (st & 8 && q) nx |= 4;
    st = nx;
  }
  return false;
}
// the text with the folder path taken out of each quoted name before ! (ref.replace(/'((?:[^']|'')*)'!/g, …)): from an
// opening quote the name goes on through doubled quotes and ends at the last quote of the first run of quotes, counted
// from there, that is odd; it is a name when ! follows. Each run of quotes is looked at once for where that is.
function shownRef(s) {
  const runs = [];
  for (let k = 0; k < s.length;) { if (s[k] !== "'") { k++; continue; } let j = k; while (j < s.length && s[j] === "'") j++; runs.push([k, j]); k = j; }
  const odd = new Int32Array(runs.length + 1); odd[runs.length] = -1;   // the first run at or after each of odd length
  for (let r = runs.length - 1; r >= 0; r--) odd[r] = (runs[r][1] - runs[r][0]) % 2 ? r : odd[r + 1];
  const parts = [];
  let p = 0, r = 0, last = 0;
  while (r < runs.length) {
    const [a, b] = runs[r];
    if (b <= p) { r++; continue; }
    const st = Math.max(a, p);
    let end;
    if ((b - st - 1) % 2) end = b;
    else { const o = odd[r + 1]; if (o < 0) { p = st + 1; continue; } end = runs[o][1]; }
    if (s[end] !== '!') { p = st + 1; continue; }
    parts.push(s.slice(last, st), `'${s.slice(st + 1, end - 1).replace(/^.*[\\/]/, '')}'!`);
    last = p = end + 1;
  }
  parts.push(s.slice(last));
  return parts.join('');
}

export function cellRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  return { r: Number(m[2]) - 1, c: c - 1 };
}
export function rangeRef(ref) {
  const [a, b] = String(ref || '').split(':');
  const s = cellRef(a), e = b ? cellRef(b) : s;
  if (!s || !e) return null;
  return { s: { r: Math.min(s.r, e.r), c: Math.min(s.c, e.c) }, e: { r: Math.max(s.r, e.r), c: Math.max(s.c, e.c) } };
}
const colOf = (ref) => {
  let c = 0, i = 0;
  for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; }
  return i > 0 && i <= 3 ? c - 1 : -1;
};

export async function openXlsx(src, zip, limits = LIMITS) {
  const doc = { kind: 'xlsx', src, zip, limits, notes: [], sheets: [], names: [], date1904: false, sst: [], xf: [], fmts: {} };
  const note = (code, detail) => doc.notes.push(detail === undefined ? { code } : { code, detail });

  // content types and the main part
  const ctB = await readPart(doc, '[Content_Types].xml');
  const overrides = new Map(), defaults = new Map();
  if (ctB) collect(ctB, (n, a) => {
    if (n === 'Override' && a.PartName) overrides.set(a.PartName.replace(/^\//, '').toLowerCase(), a.ContentType || '');
    else if (n === 'Default' && a.Extension) defaults.set(a.Extension.toLowerCase(), a.ContentType || '');
  });
  const typeOf = (p) => overrides.get(p.toLowerCase()) || defaults.get(p.replace(/^.*\./, '').toLowerCase()) || '';
  const rootRels = await readRels(doc, '');
  const main = rootRels.find((r) => r.type === 'officeDocument' && r.path);
  let wbPath = main ? main.path : (zip.entries.has('xl/workbook.xml') ? 'xl/workbook.xml' : null);
  if (!wbPath || !zip.entries.has(wbPath.toLowerCase())) {
    if (zip.entries.has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    throw new ReadError('not-a-spreadsheet', 'no workbook part in the package');
  }
  const ct = typeOf(wbPath);
  if (/sheet\.binary/i.test(ct) || /\.bin$/i.test(wbPath)) throw new ReadError('unsupported', 'xlsb');
  if (/wordprocessingml|presentationml/i.test(ct)) throw new ReadError('not-a-spreadsheet', 'a word processing or presentation package');
  doc.format = CT_MAIN[ct] || 'xlsx';
  if (!CT_MAIN[ct]) note('content-type', ct || 'none');

  // workbook relationships
  const wbRels = await readRels(doc, wbPath);
  const relById = new Map(wbRels.map((r) => [r.id, r]));
  if (wbRels.some((r) => r.type === 'vbaProject') || [...zip.entries.keys()].some((k) => /vbaproject\.bin$/.test(k))) note('macros');
  const ext = wbRels.filter((r) => r.type === 'externalLink').length;
  if (ext) note('external-links', ext);

  // workbook.xml: date system, sheets, defined names
  const wbB = await readPart(doc, wbPath);
  let inName = null, nameText = '', extRefs = 0;
  parseXml(wbB, {
    open(n, a) {
      if (n === 'workbookPr') doc.date1904 = a.date1904 === '1' || a.date1904 === 'true';
      else if (n === 'sheet') {
        if (doc.sheets.length >= limits.sheets) throw new ReadError('too-big', 'too many sheets');
        const rid = Object.keys(a).find((k) => /(^|:)id$/.test(k) && k.indexOf(':') > 0);
        const rel = rid ? relById.get(a[rid]) : null;
        // a sheet whose relationship points outside the package (TargetMode="External") is not fetched
        const kind = !rel || !rel.path ? 'missing' : rel.type === 'worksheet' ? 'worksheet' : rel.type === 'chartsheet' ? 'chart' : rel.type === 'dialogsheet' ? 'dialog' : /macrosheet/i.test(rel.type) ? 'macro' : 'other';
        doc.sheets.push({ name: unescapeX(a.name || ''), state: a.state === 'hidden' || a.state === 'veryHidden' ? a.state : 'visible', kind, path: rel && rel.path, sheetId: a.sheetId });
      } else if (n === 'definedName') { inName = { name: a.name || '', sheet: a.localSheetId !== undefined ? Number(a.localSheetId) : null, hidden: a.hidden === '1' || a.hidden === 'true' }; nameText = ''; }
      else if (n === 'externalReference') extRefs++;
    },
    close(n) { if (n === 'definedName' && inName) { Object.assign(inName, nameRef(nameText)); doc.names.push(inName); inName = null; } },
    text(t) { if (inName) nameText += t; },
  });
  if (extRefs && !ext) note('external-links', extRefs);
  if (!doc.sheets.length) throw new ReadError('damaged', 'the workbook lists no sheets');

  // data connections: counted, never opened
  const conn = wbRels.find((r) => r.type === 'connections' && r.path);
  if (conn) {
    const b = await readPart(doc, conn.path);
    let k = 0, inside = 0; // an x15:connection inside a connection is the same one's extension (MS-XLSX 2.6.91), not another
    if (b) parseXml(b, { open(n) { if (n === 'connection' && !inside++) k++; }, close(n) { if (n === 'connection') inside--; }, text() {} });
    if (k) note('data-connections', k);
  }

  // styles: number formats and cell formats
  const st = wbRels.find((r) => r.type === 'styles' && r.path);
  if (st) {
    const b = await readPart(doc, st.path);
    if (b) {
      let inXfs = false;
      parseXml(b, {
        open(n, a) {
          if (n === 'numFmt' && a.numFmtId !== undefined) doc.fmts[Number(a.numFmtId)] = unescapeX(a.formatCode || '');
          else if (n === 'cellXfs') inXfs = true;
          else if (n === 'xf' && inXfs) doc.xf.push(a.numFmtId !== undefined ? Number(a.numFmtId) : 0);
        },
        close(n) { if (n === 'cellXfs') inXfs = false; },
        text() {},
      });
    }
  }

  // shared strings: plain and rich text items; phonetic runs (rPh) are left out
  const ss = wbRels.find((r) => r.type === 'sharedStrings' && r.path);
  if (ss) {
    const b = await readPart(doc, ss.path);
    if (b) {
      let inSi = false, skip = 0, inT = false, cur = '', cut = 0, chars = 0;
      parseXml(b, {
        open(n) {
          if (n === 'si') { inSi = true; cur = ''; }
          else if (n === 'rPh' || n === 'phoneticPr') skip++;
          else if (n === 't' && inSi && !skip) inT = true;
        },
        close(n) {
          if (n === 't') inT = false;
          else if (n === 'rPh' || n === 'phoneticPr') skip--;
          else if (n === 'si') {
            if (doc.sst.length >= limits.strings) throw new ReadError('too-big', 'too many shared strings');
            let s = unescapeX(cur);
            if (s.length > limits.text) { s = s.slice(0, limits.text); cut++; }
            chars += s.length;
            if (chars > limits.stringChars) throw new ReadError('too-big', `shared strings hold more than ${limits.stringChars} characters`);
            doc.sst.push(s); inSi = false;
          }
        },
        text(t) { if (inT) { cur += t; if (cur.length > limits.text * 4) throw new ReadError('too-big', 'a shared string is too long'); } },
      });
      if (cut) note('text-cut', cut);
    }
  }

  // dimensions: from the start of each worksheet
  for (const sh of doc.sheets) {
    sh.dims = null;
    if (sh.kind !== 'worksheet' || !sh.path) continue;
    const e = zip.entries.get(sh.path.toLowerCase());
    if (!e) { sh.kind = 'missing'; continue; }
    try {
      const head = await entryHead(src, e, 1 << 16, limits.sheet);
      const dec = textDecoderFor(head);
      const h = { stop: false, open(n, a) { if (n === 'dimension') { sh.dims = a.ref || null; this.stop = true; } else if (n === 'sheetData') this.stop = true; }, close() {}, text() {} };
      new XmlTokenizer(h).feed(dec.decode(head, { stream: true }));
    } catch (err) {
      if (err instanceof ReadError && err.code !== 'damaged') throw err;
      // a damaged start shows up again when the rows are read
    }
  }
  return doc;
}

// The format code for a style index.
export function formatOf(doc, s) {
  const id = doc.xf[s] !== undefined ? doc.xf[s] : 0;
  if (doc.fmts[id] !== undefined) return doc.fmts[id];
  if (BUILTIN[id] !== undefined) return BUILTIN[id];
  return null; // unknown id
}

// ISO 8601 date-time (ST_CellType "d") -> serial date-time in the workbook's date system.
export function isoToSerial(s, date1904) {
  const m = /^(?:(-?\d{4,})-(\d{2})-(\d{2}))?(?:T?(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(s.trim());
  if (!m || (!m[1] && !m[4])) return NaN;
  let days = 0;
  if (m[1]) {
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = Math.round(t / 86400000);
    if (date1904) days = d + 24107;
    else { days = d + 25569; if (days <= 60) days -= 1; }
  }
  const secs = m[4] ? Number(m[4]) * 3600 + Number(m[5]) * 60 + (m[6] ? Number(m[6]) : 0) + (m[7] ? Number(m[7]) : 0) : 0;
  return days + secs / 86400;
}

const BOOL = (v) => v === '1' || v === 'true';
const DOUBLE = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

// Turn a stored value into the cell object { v, t, w } (and z: format code, f: 1 when the cell has a formula).
export function makeCell(doc, raw, type, s, formula, display) {
  let v, t;
  switch (type) {
    case 's': {
      if (raw.trim() === '') return null; // an empty <v>: an empty cell, not string 0
      const i = /^\s*[0-9]+\s*$/.test(raw) ? Number(raw) : -1;
      v = doc.sst[i];
      if (v === undefined) { v = ''; doc.badRefs = (doc.badRefs || 0) + 1; }
      t = 's'; break;
    }
    case 'str': case 'inlineStr': v = unescapeX(raw); t = 's'; break;
    case 'b': v = BOOL(raw.trim()); t = 'b'; break;
    case 'e': v = raw.trim(); t = 'e'; break;
    case 'd': v = isoToSerial(raw, doc.date1904); t = 'd'; if (isNaN(v)) { v = raw; t = 's'; } break;
    default: {
      const r = raw.trim();
      if (r === '') return null;
      // the lexical form of XML Schema double (not JavaScript's Number syntax, which also takes 0x10 or 1_0)
      const x = DOUBLE.test(r) ? Number(r) : NaN;
      if (!isFinite(x)) { v = raw; t = 's'; doc.badNumbers = (doc.badNumbers || 0) + 1; } else { v = x; t = 'n'; }
    }
  }
  if (t === 's' && v.length > doc.limits.text) { v = v.slice(0, doc.limits.text); doc.cut = (doc.cut || 0) + 1; }
  const cell = { v, t };
  const code = formatOf(doc, s);
  if (code !== 'General' && code !== null) cell.z = code;
  if (t === 'n' && code && isDateFormat(code)) cell.t = 'd';
  if (formula) cell.f = 1;
  if (display) {
    if (t === 'e') cell.w = v;
    else if (code === null && t !== 'b') { const r = formatValue(v, 'General', doc); cell.w = r.text; cell.unread = 1; }
    else { const r = formatValue(v, code || 'General', doc); cell.w = r.text; if (!r.ok) cell.unread = 1; }
  }
  return cell;
}

// Rows of a worksheet, as an async generator of { row, cells, hidden }. info gets hiddenCols at the start and
// merges and dims as they are found (merges come after the cells in the file, so they are complete at the end).
export async function* xlsxRows(doc, sh, opts, info) {
  const display = opts.display !== false;
  const sparse = opts.sparse === true;
  const L = doc.limits;
  const e = doc.zip.entries.get(sh.path.toLowerCase());
  if (!e) throw new ReadError('damaged', `sheet part ${sh.path} is missing`);
  const out = [];
  let row = null, rowNum = 0, nextCol = 0;
  let cType = 'n', cS = 0, cCol = 0, cF = false, raw = '', collect = 0, inIs = false, skip = 0, hasV = false;
  let inData = false, cSkip = false, rowSkip = false, lastRow = 0, cells = 0, rowsSeen = 0;
  let outside = 0, rowsOut = 0, rowsBad = 0, backwards = 0;
  const t0 = performance.now();
  const h = {
    open(n, a, empty) {
      if (n === 'c') {
        cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; cF = false; raw = ''; hasV = false;
        // the column comes from the cell's reference; the row from the enclosing <row> (a row number in the cell's
        // reference that differs is not used)
        const col = a.r ? colOf(a.r) : nextCol;
        cSkip = rowSkip || !(col >= 0 && col < L.cols);
        if (cSkip && !rowSkip) outside++;
        if (!cSkip) { cCol = col; nextCol = col + 1; }
        if (!row) { rowNum++; row = { row: rowNum, cells: [] }; }
        if (empty) this.endCell();
      } else if (n === 'v') { collect = 1; hasV = true; }
      else if (n === 'is') inIs = true;
      else if (n === 't') { if (inIs && !skip) { collect = 1; hasV = true; } }
      else if (n === 'rPh') skip++;
      else if (n === 'f') cF = true;
      else if (n === 'row') {
        const r = a.r !== undefined ? Number(a.r) : rowNum + 1;
        nextCol = 0;
        // left out: a row past the last row, or one whose number is not a row number (r="abc", "0", "-1", "1.5"),
        // each counted as what it is (2026-12-10 review: the second were said as rows past row 1,048,576)
        const bad = !(Number.isInteger(r) && r >= 1);
        rowSkip = bad || r > L.rows;
        if (rowSkip) { outside++; if (bad) rowsBad++; else rowsOut++; row = { row: 0, cells: [] }; }
        else {
          if (r <= lastRow) backwards++;
          lastRow = r; rowNum = r;
          row = { row: r, cells: [] };
          if (BOOL(a.hidden)) row.hidden = true;
        }
        if (empty) this.endRow();
      } else if (n === 'sheetData') inData = true;
      else if (n === 'col' && !inData) {
        if (BOOL(a.hidden)) { const min = Number(a.min), max = Number(a.max); if (min >= 1 && max >= min) info.hiddenCols.push([min - 1, Math.min(max, L.cols) - 1]); }
      } else if (n === 'mergeCell') {
        if (info.merges.length >= L.merges) throw new ReadError('too-big', 'too many merged ranges');
        const m = rangeRef(a.ref); if (m) info.merges.push(m);
      } else if (n === 'dimension') info.dims = a.ref || null;
    },
    endCell() {
      if ((!hasV && !cF) || cSkip) return; // an empty or styled-only cell, or one outside the sheet
      const cell = hasV ? makeCell(doc, raw, cType, cS, cF, display) : null;
      // a formula saved without its result (some writers leave it to the spreadsheet to work out): no cell, counted
      if (!cell && cF) info.formulasNoValue = (info.formulasNoValue || 0) + 1;
      if (cell) {
        if (++cells > L.cells) throw new ReadError('too-big', `more than ${L.cells} cells in the sheet`);
        row.cells[cCol] = cell;
      }
    },
    endRow() {
      const c = row.cells;
      // sparse: the cells a row has, with holes between (a reader that visits the cells only: no cost for the empty
      // columns before a far one); otherwise each empty column is null
      if (!sparse) for (let i = 0; i < c.length; i++) if (c[i] === undefined) c[i] = null;
      if (!rowSkip && (c.length || row.hidden)) out.push(row);
      row = null; rowSkip = false;
      if ((++rowsSeen & 63) === 0 && performance.now() - t0 > L.ms) throw new ReadError('too-big', `reading the sheet took more than ${L.ms} ms`);
    },
    close(n) {
      if (n === 'v' || n === 't') collect = 0;
      else if (n === 'c') this.endCell();
      else if (n === 'row') { if (row) this.endRow(); }
      else if (n === 'is') inIs = false;
      else if (n === 'rPh') skip--;
      else if (n === 'sheetData') { inData = false; if (row) this.endRow(); }
    },
    text(t) { if (collect) { raw += t; if (raw.length > L.text * 4) throw new ReadError('too-big', 'a cell value is too long'); } },
  };
  const notes = () => {
    // (detail: all of them; what they are: whole rows past the last row, rows whose number could not be read, cells
    // past the last column)
    if (outside) info.notes.push({ code: 'cells-outside', detail: outside, rows: rowsOut, rowsBadNumber: rowsBad, cellsPastCol: outside - rowsOut - rowsBad });
    if (backwards) info.notes.push({ code: 'rows-out-of-order', detail: backwards });
    if (doc.badNumbers) { info.notes.push({ code: 'bad-numbers', detail: doc.badNumbers }); doc.badNumbers = 0; }
    // text cells (inline, or formula results) longer than limits.text, cut there: counted as the shared strings are
    if (doc.cut) { info.notes.push({ code: 'text-cut', detail: doc.cut }); doc.cut = 0; }
  };
  let tok = null, dec = null;
  try {
    for await (const chunk of entryChunks(doc.src, e, L.sheet)) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); }
      try { tok.feed(dec.decode(chunk, { stream: true })); } catch (err) {
        // the rows finished before the problem are valid: hand them out, then stop with the reason
        const batch = out.splice(0, out.length); for (const r of batch) yield r;
        throw err;
      }
      if (out.length) { const batch = out.splice(0, out.length); for (const r of batch) yield r; }
    }
    if (!tok) throw new ReadError('damaged', 'empty sheet part');
    tok.feed(dec.decode());
    tok.end();
    for (const r of out) yield r;
  } finally { notes(); }
}
