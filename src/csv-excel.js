// Fix CSV for Excel: reads a CSV (or TSV, TXT) file in its encoding and writes it again as (a) an Excel workbook
// (.xlsx) whose cells are all text, so Excel does not turn 010 into 10, a 16-digit number into 1.23E+15 or 3-4
// into a date, or (b) the same text as UTF-8 with or without a byte order mark (BOM).
// Sources: WHATWG Encoding (TextDecoder; the label "euc-kr" also covers "windows-949", so browsers decode the CP949
// extension), RFC 4180 (quotes, "" inside quotes, line breaks inside quotes), ECMA-376 Part 1 SpreadsheetML (the
// minimum package: [Content_Types].xml, relationships, workbook, one worksheet with inline strings, a style with
// number format 49 "@" = Text; _xHHHH_ escapes for characters XML cannot hold), Microsoft's "Excel specifications
// and limits" (1,048,576 rows by 16,384 columns, 32,767 characters in a cell).
// No DOM here: the page (src/tools/fix-csv-for-excel.js) and the Node tests (tests/csv-excel.mjs) both use it.
// The file is read in slices (CHUNK) and never as a whole; the result is collected as Blob pieces.

export class CsvError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

// choices offered for the encoding (ids are TextDecoder labels)
export const ENCODINGS = ['utf-8', 'euc-kr', 'shift_jis', 'utf-16le', 'utf-16be'];
// offered in the list only, never chosen by Automatic (labels as WHATWG Encoding names them)
export const MORE_ENCODINGS = ['gb18030', 'big5', 'euc-jp', 'windows-1252'];
export const DELIMITERS = [',', '\t', ';'];
export const LIMITS = { rows: 1048576, cols: 16384, cell: 32767 }; // Excel specifications and limits (Microsoft)
const SAMPLE = 1 << 20; // bytes read to guess the encoding and the separator and to draw the preview
const CHUNK = 4 << 20; // bytes read at a time while converting
const DOUBT_BYTES = 64; // at most this many bytes outside ASCII: a file too short to be sure it is UTF-8 and not CP949
// A cell is collected up to this many UTF-16 code units; past it the parser stops adding to it and says where (a quote
// that is not closed would otherwise gather the rest of the file into one string)
const FIELD_CAP = 1 << 20;
const PIECE = 32 << 20; // output bytes kept as arrays before they are put into one Blob piece

// Node's ICU decoder for euc-kr does not know the CP949 extension that browsers decode, so the Node tests put in
// their own decoders; the page uses the browser's.
let makeDecoder = (label, fatal) => new TextDecoder(label, { fatal });
export const setDecoderFactory = (f) => { makeDecoder = f; setsMade = null; };

const readBytes = async (blob, from, to) => new Uint8Array(await blob.slice(from, Math.min(to, blob.size)).arrayBuffer());

// ---------- what kind of file it is ----------
// Byte order marks (WHATWG Encoding, "BOM sniff"): EF BB BF UTF-8, FE FF UTF-16BE, FF FE UTF-16LE.
export function bomOf(b) {
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
  return null;
}
// Files that are not text: an .xlsx (a ZIP), an old .xls (OLE2 compound file), or bytes with zeros where text has none.
// UTF-16 without a BOM is told by its zeros: mostly-ASCII UTF-16 has a zero in every other byte.
function kindOf(b) {
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) return 'zip';
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1) return 'xls';
  const n = Math.min(b.length & ~1, 8192);
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (b[i] === 0) even++; if (b[i + 1] === 0) odd++; }
  const pairs = n / 2;
  if (pairs >= 2 && odd >= pairs * 0.3 && even <= pairs * 0.05) return 'utf-16le';
  if (pairs >= 2 && even >= pairs * 0.3 && odd <= pairs * 0.05) return 'utf-16be';
  for (let i = 0; i < Math.min(b.length, 8192); i++) if (b[i] === 0) return 'binary';
  return 'text';
}

// ---------- guessing between the two legacy encodings ----------
// Both CP949 and Shift_JIS accept many of each other's byte pairs without an error (Japanese kana in Shift_JIS read
// as CP949 extension syllables; Korean in CP949 read as Shift_JIS half-width katakana and kanji), so a file that
// decodes in both is scored as Fix ZIP File Names scores names (src/zip-names.js charScore): each character outside
// ASCII counts +1 when it is a common letter of that language (the 2,350 Hangul syllables of KS X 1001; kana, the
// symbol row and JIS level-1 kanji), +0.5 when it is a rarer one (CP949 extension syllables and Hanja; JIS level-2
// kanji), -1 for half-width katakana, 0 otherwise. The mean wins; a tie goes to Korean. Unlike file names, a CSV
// often has Hangul next to ASCII letters, so the names' "letter next to an ASCII letter" penalty is not used.
let setsMade = null;
function sets() {
  if (setsMade) return setsMade;
  const one = (label, a, b) => { try { return makeDecoder(label, true).decode(new Uint8Array([a, b])); } catch { return null; } };
  const ksx = new Set(), jis1 = new Set();
  for (let a = 0xb0; a <= 0xc8; a++) for (let b = 0xa1; b <= 0xfe; b++) { const c = one('euc-kr', a, b); if (c) ksx.add(c); }
  for (let a = 0x88; a <= 0x98; a++) for (let b = 0x40; b <= 0xfc; b++) { if (b === 0x7f || (a << 8 | b) < 0x889f || (a << 8 | b) > 0x9872) continue; const c = one('shift_jis', a, b); if (c && c.length === 1) jis1.add(c); }
  return (setsMade = { ksx, jis1 });
}
const HAN = (u) => u >= 0x4e00 && u <= 0x9fff;
function textScore(enc, s) {
  const { ksx, jis1 } = sets();
  let sum = 0, n = 0;
  for (const ch of s) {
    const u = ch.codePointAt(0);
    if (u < 0x80) continue;
    let v = 0;
    if (u >= 0xff61 && u <= 0xff9f) v = -1; // half-width katakana
    else if (enc === 'euc-kr') v = u >= 0xac00 && u <= 0xd7a3 ? (ksx.has(ch) ? 1 : 0.5) : HAN(u) ? 0.5 : 0;
    else if (enc === 'shift_jis') v = (u >= 0x3040 && u <= 0x30ff) || (u >= 0x3000 && u <= 0x303f) ? 1 : HAN(u) ? (jis1.has(ch) ? 1 : 0.5) : 0;
    sum += v; n++;
  }
  return n ? sum / n : 0;
}

// decodes bytes as a sample: stream mode, so a character cut at the end of the sample is not an error
function sampleText(b, enc, fatal) {
  try { return makeDecoder(enc, fatal).decode(b, { stream: true }); } catch { return null; }
}
const ascii = (b) => { for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return false; return true; };
const countFffd = (s) => { let n = 0, i = -1; while ((i = s.indexOf('\ufffd', i + 1)) >= 0) n++; return n; };

// The encoding of a file: a BOM decides; otherwise UTF-16 by its zero bytes; plain ASCII and valid UTF-8 are read as
// UTF-8; otherwise CP949 (euc-kr) or Shift_JIS, whichever decodes without an error, scored when both do. When none
// decodes cleanly, the one with the fewest characters it cannot read. The sample is the first 1 MiB, or, when that
// is all ASCII, 1 MiB from the first byte that is not (found by reading on in 4 MiB slices).
// Returns { encoding, how: 'bom' | 'zeros' | 'ascii' | 'utf-8' | 'guess' | 'only' | 'unreadable', bom, valid: [...] }.
export async function detect(blob) {
  if (!blob.size) throw new CsvError('empty');
  let b = await readBytes(blob, 0, SAMPLE);
  const bom = bomOf(b);
  if (bom) return { encoding: bom, how: 'bom', bom, valid: [bom] };
  const kind = kindOf(b);
  if (kind === 'zip' || kind === 'xls' || kind === 'binary') throw new CsvError(kind);
  if (kind === 'utf-16le' || kind === 'utf-16be') return { encoding: kind, how: 'zeros', bom: null, valid: [kind] };
  if (ascii(b)) {
    let at = -1;
    for (let off = b.length; off < blob.size && at < 0; off += CHUNK) {
      const c = await readBytes(blob, off, off + CHUNK);
      for (let i = 0; i < c.length; i++) if (c[i] > 0x7f) { at = off + i; break; }
    }
    if (at < 0) return { encoding: 'utf-8', how: 'ascii', bom: null, valid: ['utf-8'] };
    const from = Math.max(0, at - 1024);
    b = await readBytes(blob, from, from + SAMPLE);
    if (from > 0) { let i = 0; while (i < b.length && b[i] > 0x7f) i++; b = b.subarray(i); } // start on an ASCII byte
  }
  const u8 = sampleText(b, 'utf-8', true);
  if (u8 !== null) {
    // A short file whose few letters outside ASCII read as UTF-8 only as Latin-1 signs or controls (U+0080-U+00FF), and
    // that CP949 also reads without an error, may be Korean (CP949 징 = C2 A1, which is UTF-8 for ¡). Automatic keeps
    // UTF-8 (changing it would misread real UTF-8 files) and the page says so.
    let high = 0; for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) high++;
    const doubt = high <= DOUBT_BYTES && [...u8].every((c) => c.codePointAt(0) < 0x100) && sampleText(b, 'euc-kr', true) !== null ? 'euc-kr' : null;
    return { encoding: 'utf-8', how: 'utf-8', bom: null, valid: ['utf-8'], doubt };
  }
  const valid = ['euc-kr', 'shift_jis'].filter((e) => sampleText(b, e, true) !== null);
  if (valid.length === 1) return { encoding: valid[0], how: 'only', bom: null, valid };
  if (valid.length === 2) {
    const ko = textScore('euc-kr', sampleText(b, 'euc-kr', true)), ja = textScore('shift_jis', sampleText(b, 'shift_jis', true));
    return { encoding: ja > ko + 1e-9 ? 'shift_jis' : 'euc-kr', how: 'guess', bom: null, valid, scores: { 'euc-kr': ko, shift_jis: ja } };
  }
  let best = 'utf-8', least = Infinity;
  for (const e of ['utf-8', 'euc-kr', 'shift_jis']) { const n = countFffd(sampleText(b, e, false)); if (n < least) { least = n; best = e; } }
  return { encoding: best, how: 'unreadable', bom: null, valid: [] };
}

// ---------- CSV (RFC 4180, read leniently) ----------
// A quote opens a quoted field only at the start of a field; "" inside it is one quote; CR, LF and CRLF end a row
// outside quotes and are kept inside them. A quote elsewhere is kept as a character, and text after a closing quote
// is added to the field (as spreadsheet programs read such files). onRow gets each row as an array of strings.
export class CsvParser {
  constructor(delimiter, onRow, { maxField = FIELD_CAP } = {}) {
    this.d = delimiter; this.onRow = onRow; this.max = maxField;
    this.row = []; this.field = ''; this.started = false; this.inQ = false; this.quoteAtEnd = false; this.skipLf = false;
    this.rows = 0; this.openedAt = 0; this.unclosed = 0;
    this.overflow = null; // { row, col, quote }: the first cell that passed maxField (kept cut at maxField)
    this.stray = 0; // quotes kept as characters (not at the start of a field), counted for the separator guess
    this.re = new RegExp(`[${delimiter === '\t' ? '\\t' : delimiter}\\r\\n"]`, 'g');
  }
  add(t) {
    if (this.field.length + t.length <= this.max) { this.field += t; return; }
    if (!this.overflow) this.overflow = { row: this.rows + 1, col: this.row.length, quote: this.inQ ? this.openedAt : 0 };
    if (this.field.length < this.max) this.field += t.slice(0, this.max - this.field.length);
  }
  endField() { this.row.push(this.field); this.field = ''; this.started = false; }
  endRow() { this.endField(); this.rows++; const r = this.row; this.row = []; this.onRow(r, this.rows); }
  push(s) {
    let i = 0;
    const n = s.length;
    if (this.skipLf) { this.skipLf = false; if (n && s[0] === '\n' && !this.inQ) i = 1; }
    if (this.quoteAtEnd) { // a quote ended the last piece inside a quoted field: "" or the closing quote
      this.quoteAtEnd = false;
      if (n && s[0] === '"') { this.add('"'); i = 1; } else this.inQ = false;
    }
    const re = this.re;
    while (i < n) {
      if (this.inQ) {
        const j = s.indexOf('"', i);
        if (j < 0) { this.add(s.slice(i)); return; }
        this.add(s.slice(i, j));
        if (j + 1 >= n) { this.quoteAtEnd = true; return; }
        if (s[j + 1] === '"') { this.add('"'); i = j + 2; } else { this.inQ = false; i = j + 1; }
        continue;
      }
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m) { this.add(s.slice(i)); this.started = true; return; }
      const k = m.index, c = s[k];
      if (k > i) { this.add(s.slice(i, k)); this.started = true; }
      i = k + 1;
      if (c === '"') {
        if (!this.started) { this.inQ = true; this.started = true; this.openedAt = this.rows + 1; } else { this.add('"'); this.stray++; }
      } else if (c === '\n') this.endRow();
      else if (c === '\r') { this.endRow(); if (i < n) { if (s[i] === '\n') i++; } else this.skipLf = true; }
      else this.endField(); // the separator
    }
  }
  end() {
    if (this.quoteAtEnd) { this.quoteAtEnd = false; this.inQ = false; }
    if (this.inQ) { this.unclosed = this.openedAt; this.inQ = false; }
    if (this.started || this.row.length || this.field) this.endRow();
    return this.rows;
  }
}

// The separator: each candidate (comma, tab, semicolon) splits the first rows of the sample, reading quotes, so a
// separator inside a quoted cell is not counted; its score is the share of those rows that have its most common number
// of columns, when that number is 2 or more, halved when it leaves quotes in the middle of cells. The highest score
// wins; a tie goes to the comma, then tab, then semicolon (tab first for a .tsv name), with one exception: comma and
// semicolon tie and, split by semicolons, at least half of the cells that hold a comma are numbers with a decimal comma
// (1,5 or -1.234,56), as in files saved where the comma is the decimal sign: then semicolon.
const DECIMAL_COMMA = /^[-+]?\d{1,3}(?:\.\d{3})*,\d+$|^[-+]?\d+,\d+$/;
export function guessDelimiter(text, name = '') {
  const order = /\.tsv$/i.test(name) ? ['\t', ',', ';'] : DELIMITERS;
  const scores = {}, cells = {};
  for (const d of order) {
    const counts = [], kept = [];
    const p = new CsvParser(d, (r) => { if (counts.length < 50 && !(r.length === 1 && r[0] === '')) { counts.push(r.length); kept.push(r); } });
    p.push(text.slice(0, 200000));
    if (counts.length > 1) { counts.pop(); kept.pop(); } // the last row of a sample may be cut
    cells[d] = kept.flat();
    if (!counts.length) { scores[d] = 0; continue; }
    const freq = new Map(); for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    let mode = 0, times = 0; for (const [c, t] of freq) if (t > times || (t === times && c > mode)) { mode = c; times = t; }
    scores[d] = mode < 2 ? 0 : (times / counts.length) * (p.stray ? 0.5 : 1);
  }
  let best = order[0];
  for (const d of order) if (scores[d] > scores[best] + 1e-9) best = d;
  if (best === ',' && scores[';'] > 0 && Math.abs(scores[';'] - scores[',']) <= 1e-9) {
    const withComma = cells[';'].filter((c) => c.includes(','));
    if (withComma.length && withComma.filter((c) => DECIMAL_COMMA.test(c.trim())).length * 2 >= withComma.length) best = ';';
  }
  return { delimiter: best, found: scores[best] > 0 };
}

// ---------- cells Excel changes when it opens a CSV (Microsoft, "Keeping leading zeros and large numbers") ----------
// leading zero: digits starting with 0 (010, 01234); long: 16 or more digits (Excel keeps 15); date: what reads as a
// date or fraction in common settings (3-4, 1/2, 2024-01-05, 2024.01.05, MAR1, 1-Mar; not a decimal such as 1.50).
// Counted on the page, never changed.
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
const DATE_RE = new RegExp(`^(?:\\d{1,4}[-/]\\d{1,2}(?:[-/]\\d{1,4})?|\\d{2,4}\\.\\d{1,2}\\.\\d{1,2}|${MONTH}[ -]?\\d{1,4}|\\d{1,2}[ -]?${MONTH})$`, 'i');
export function cellKind(v) {
  if (/^0\d+$/.test(v)) return 'zero';
  if (/^\d{16,}$/.test(v)) return 'long';
  if (DATE_RE.test(v)) return 'date';
  return null;
}
// "Store plain numbers as numbers": an optional minus, no leading zero, at most 11 digits, no trailing zero after a
// decimal point (1.50 would be 1.5), no exponent: such a value means the same as a number and as text. Excel keeps 15
// digits, but a number of 12 or more digits can be shown in scientific notation in a General cell [not measured], so
// those stay text.
export const plainNumber = (v) => /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(v) && v !== '-0' && v.replace(/[-.]/g, '').replace(/^0+(?=\d)/, '').length <= 11;
// A cell a spreadsheet may read as a formula when it opens a CSV: it starts with =, +, - or @, also after spaces, tabs
// and line breaks, and is not a number (a number needs at least one digit: -e5 is a cell reference to a spreadsheet,
// so it counts) or a lone - or +. Counted only (the copy keeps it as written); in the .xlsx every such cell is a text
// string. The one rule of the site: src/safe-out.js csvFormula is this function (PDF Comments to Excel review
// 2026-12-03, F: " =1+1" and "\n=SUM(A1)" were not counted; the tools that used this function missed them too).
export const formulaLike = (v) => { const t = v.replace(/^[ \t\r\n]+/, ''); return /^[=+\-@]/.test(t) && !/^(?:[-+]|[-+]?(?:\d+(?:,\d+)*(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)$/.test(t); };

// ---------- preview ----------
// The first rows as read with the given encoding and separator, from the first 1 MiB.
export async function preview(blob, { encoding, delimiter, name = '', rows = 20 } = {}) {
  const b = await readBytes(blob, 0, SAMPLE);
  const strict = sampleText(b, encoding, true);
  const text = strict ?? sampleText(b, encoding, false) ?? '';
  const sep = delimiter && delimiter !== 'auto' ? { delimiter, found: true } : guessDelimiter(text, name);
  const out = [];
  const p = new CsvParser(sep.delimiter, (r) => { if (out.length <= rows) out.push(r); });
  p.push(text);
  const whole = b.length >= blob.size;
  if (whole) p.end();
  const shown = out.slice(0, rows);
  const kinds = { zero: 0, long: 0, date: 0, formula: 0 };
  for (const r of shown) for (const v of r) { const k = cellKind(v); if (k) kinds[k]++; if (formulaLike(v)) kinds.formula++; }
  return { rows: shown, more: out.length > rows || !whole, delimiter: sep.delimiter, delimiterFound: sep.found, unreadable: strict === null ? countFffd(text) : 0, replacement: strict !== null ? countFffd(text) : 0, kinds, sampleBytes: b.length };
}

// ---------- writing ----------
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STATIC = (sheetName) => ({
  '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xmlAttr(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  // style 0: General; style 1: number format 49, the built-in "@" (Text) format
  'xl/styles.xml': `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
});
// Text in XML: & < > escaped; characters XML 1.0 cannot hold (controls other than tab and LF, U+FFFE, U+FFFF) and CR
// (an XML reader turns CR into LF) as _xHHHH_, and a literal _xHHHH_ in the data as _x005F_xHHHH_ so it is not read
// as an escape (ECMA-376 Part 1, ST_Xstring).
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
// every underscore that starts an _xHHHH_ run is escaped (a look-ahead, so _x0041_x0042_ escapes both runs)
const cellText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f\ufffe\uffff]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// A sheet name from the file name: without characters XML cannot hold (controls, U+FFFE, U+FFFF, unpaired surrogates),
// with _ for each of \ / ? * [ ] :, without apostrophes at either end, at most 31 UTF-16 code units (Excel's limit;
// a surrogate pair is never cut in two), and "Sheet1" when nothing is left or the name is "History"
export function sheetName(fileName) {
  let s = String(fileName || '').replace(/\.[^.]+$/, '')
    .replace(/[\u0000-\u001f\u007f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/[\\/?*[\]:]/g, '_').trim().replace(/^'+|'+$/g, '').trim();
  if (s.length > 31) { s = s.slice(0, 31); if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, 30); }
  s = s.replace(/'+$/, '').trim();
  return !s || /^history$/i.test(s) ? 'Sheet1' : s;
}

// Collects output bytes; every PIECE bytes they become one Blob, which the browser may keep outside the page's memory.
function sink(type) {
  const blobs = []; let parts = [], len = 0, total = 0;
  const flush = () => { if (parts.length) { blobs.push(new Blob(parts)); parts = []; len = 0; } };
  return { push(u) { if (!u.length) return; parts.push(u); len += u.length; total += u.length; if (len >= PIECE) flush(); }, get size() { return total; }, blob() { flush(); return new Blob(blobs, { type }); } };
}

// Converts the whole file. to: 'xlsx' | 'csv-bom' | 'csv'. numbers (xlsx only): plain numbers as numbers.
// fflate: the fflate module (Zip, ZipDeflate), needed for 'xlsx'. onProgress(done, total) after each slice; it may be
// async (the page lets the screen update there).
// Decoding is strict first; if a slice further on cannot be read in this encoding, the conversion starts again
// with � for the bytes that cannot be read, and `unreadable` says how many � the copy holds (with any that were
// already in the file). After a strict pass, `replacement` counts the � the file already held.
// Returns { blob, rows, cols, numbers, kinds, unreadable, replacement, unclosed, sameBytes }.
export async function convert(blob, opts = {}) {
  if (!blob.size) throw new CsvError('empty');
  if (opts.to === 'xlsx' && !opts.fflate) throw new CsvError('engine');
  const head = await readBytes(blob, 0, SAMPLE);
  if (!bomOf(head)) { const k = kindOf(head); if (k === 'zip' || k === 'xls' || k === 'binary') throw new CsvError(k); }
  try { return await convertPass(blob, opts, true); } catch (e) {
    if (!(e instanceof CsvError && e.code === 'decode')) throw e;
    return convertPass(blob, opts, false);
  }
}
async function convertPass(blob, { encoding, delimiter, to = 'xlsx', numbers = false, name = '', fflate, onProgress }, fatal) {
  const xlsx = to === 'xlsx';
  const out = sink(xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv;charset=utf-8');
  const enc = new TextEncoder();
  const kinds = { zero: 0, long: 0, date: 0, formula: 0 };
  let cols = 0, nums = 0, zip = null, sheet = null, failed = null, xml = '', tooBig = null;
  if (xlsx) {
    zip = new fflate.Zip((err, dat) => { if (err) failed = err; else out.push(dat); });
    for (const [n, x] of Object.entries(STATIC(sheetName(name)))) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
    sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
    xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetData>`;
  } else if (to === 'csv-bom') out.push(new Uint8Array([0xef, 0xbb, 0xbf]));
  const letters = [];
  const flushXml = (final) => { if (xml.length >= 1 << 20 || final) { sheet.push(enc.encode(xml), final); xml = ''; } };
  const onRow = (r, n) => {
    if (r.length > cols) cols = r.length;
    if (!xlsx) { for (const v of r) { const k = cellKind(v); if (k) kinds[k]++; if (formulaLike(v)) kinds.formula++; } return; }
    if (tooBig) return;
    if (n > LIMITS.rows) { tooBig = new CsvError('rows', { limit: LIMITS.rows }); return; }
    if (r.length > LIMITS.cols) { tooBig = new CsvError('cols', { row: n, n: r.length, limit: LIMITS.cols }); return; }
    if (r.length === 1 && r[0] === '') { xml += `<row r="${n}"/>`; flushXml(false); return; }
    let s = `<row r="${n}">`;
    for (let i = 0; i < r.length; i++) {
      const v = r[i];
      if (v === '') continue;
      // counted in UTF-16 code units (the parser stops a cell there; whether Excel counts the same way is not checked)
      if (v.length > LIMITS.cell) { tooBig = new CsvError('cell', { row: n, col: colName(i), limit: LIMITS.cell, quote: 0 }); return; }
      const k = cellKind(v); if (k) kinds[k]++;
      if (formulaLike(v)) kinds.formula++;
      const ref = (letters[i] ||= colName(i)) + n;
      if (numbers && plainNumber(v)) { s += `<c r="${ref}"><v>${v}</v></c>`; nums++; } else s += `<c r="${ref}" t="inlineStr" s="1"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${cellText(v)}</t></is></c>`;
    }
    xml += s + '</row>';
    flushXml(false);
  };
  // .xlsx: a cell past Excel's limit stops the conversion where it is found; CSV: cells are only counted, so a cell
  // is collected up to FIELD_CAP and the copy is the text itself
  const p = new CsvParser(delimiter, onRow, { maxField: xlsx ? LIMITS.cell : FIELD_CAP });
  const over = () => { const o = p.overflow; return new CsvError('cell', { row: o.row, col: colName(o.col), limit: LIMITS.cell, quote: o.quote }); };
  const d = makeDecoder(encoding, fatal);
  let fffd = 0;
  const total = Math.ceil(blob.size / CHUNK);
  for (let i = 0, off = 0; off < blob.size; i++, off += CHUNK) {
    const bytes = await readBytes(blob, off, off + CHUNK);
    let t;
    try { t = d.decode(bytes, { stream: off + CHUNK < blob.size }); } catch (e) { throw new CsvError('decode', { at: off }); }
    fffd += countFffd(t);
    p.push(t);
    if (!xlsx) out.push(enc.encode(t));
    if (tooBig) throw tooBig;
    if (xlsx && p.overflow) throw over();
    if (failed) throw failed;
    if (onProgress) await onProgress(i + 1, total);
  }
  const rows = p.end();
  if (tooBig) throw tooBig;
  if (xlsx && p.overflow) throw over();
  if (xlsx) {
    xml += '</sheetData></worksheet>';
    flushXml(true);
    zip.end();
    if (failed) throw failed;
  }
  const b = out.blob();
  let sameBytes = false;
  if (!xlsx && b.size === blob.size && blob.size <= SAMPLE) { const x = new Uint8Array(await b.arrayBuffer()), y = await readBytes(blob, 0, blob.size); sameBytes = x.every((v, i) => v === y[i]); }
  return { blob: b, rows, cols, numbers: nums, kinds, unreadable: fatal ? 0 : fffd, replacement: fatal ? fffd : 0, unclosed: p.unclosed, sameBytes };
}
