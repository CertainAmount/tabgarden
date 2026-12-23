// Reading and writing a CSV (or TSV, TXT) file for Excel: the reader, the separator, the counts and the writer of Fix CSV
// for Excel, Split CSV for Excel, Excel to VCF and VCF to Excel. The file is read in its encoding (src/text-encoding.js)
// and written again as (a) an Excel workbook (.xlsx) whose cells are all text, so Excel does not turn 010 into 10, a
// 16-digit number into 1.23E+15 or 3-4 into a date, or (b) the same text as UTF-8 with or without a byte order mark.
// Sources: RFC 4180 (quotes, "" inside quotes, line breaks inside quotes), ECMA-376 Part 1 SpreadsheetML (the minimum
// package: [Content_Types].xml, relationships, workbook, one worksheet with inline strings, a style with number format 49
// "@" = Text; _xHHHH_ escapes for characters XML cannot hold), Microsoft's "Excel specifications and limits".
// No DOM here. The file is read in slices (CHUNK) and never as a whole; the result is collected as Blob pieces.
//
// Nothing of the file goes missing without a count: the characters of the input are the characters of the cells, the
// separators, line ends and quotes of RFC 4180, and what `notes` and `sep` count (tests/csv-kept.mjs holds this against
// a reader written apart in Python). src/csv-excel.js keeps the limits, the sheet name and the formula rule that many
// tools share; its own older reader is not used any more (tests/csv-read.test.mjs keeps it so).
import { CsvError, LIMITS, formulaLike, sheetName } from './csv-excel.js';
import { SAMPLE, bomOf, countFffd, decoderFor, kindOf, readBytes, sampleText } from './text-encoding.js';

export { CsvError, LIMITS };
export const NO_SPLIT = 'none'; // every row is one cell
// the choices of the list; Automatic picks among the first three, and | only when none of them splits the file
export const DELIMITERS = [',', '\t', ';', '|', NO_SPLIT];
const CHUNK = 1 << 19; // bytes read at a time while converting (the page draws and hears Stop between two; 4 MiB until 2026-12-23)
// A cell is collected up to this many UTF-16 code units; past it the parser stops adding to it and says where (a quote
// that is not closed would otherwise gather the rest of the file into one string)
const FIELD_CAP = 1 << 20;
const PIECE = 32 << 20; // output bytes kept as arrays before they are put into one Blob piece

// ---------- CSV (RFC 4180, read leniently) ----------
// A quote opens a quoted field only at the start of a field; "" inside it is one quote; CR, LF and CRLF end a row outside
// quotes and are kept inside them. A quote elsewhere is kept as a character. A quoted field that goes on after its closing
// quote ("5" pipe") is outside the standard: the cell is kept as written, quotes included, up to the next separator or
// line end, and counted (odd); when its quotes also held a line break, the first quote took in lines that may be rows of
// their own, and that is counted apart (joined). onRow gets each row as an array of strings.
const STOPS = { ',': () => /[,\r\n"]/g, '\t': () => /[\t\r\n"]/g, ';': () => /[;\r\n"]/g, '|': () => /[|\r\n"]/g, [NO_SPLIT]: () => /[\r\n"]/g };
// What is counted about the quotes of a file, for the pages to say (csvSays):
const noQuotes = () => ({
  odd: { n: 0, row: 0 },              // cells that go on after their closing quote; the row of the first
  joined: { n: 0, row: 0, lines: 0 }, // those whose quotes held a line break; the row and the lines of the first
  multi: { n: 0, row: 0, lines: 0 },  // cells in quotes, closed as the standard has it, that hold a line break; the row and the lines of the longest
  unclosed: 0,                        // the row of a quote that is never closed (the rest of the file is its cell, without that quote)
});
export class CsvParser {
  constructor(delimiter, onRow, { maxField = FIELD_CAP } = {}) {
    this.d = delimiter; this.onRow = onRow; this.max = maxField;
    this.row = []; this.field = ''; this.started = false; this.inQ = false; this.quoteAtEnd = false; this.skipLf = false;
    this.rows = 0; this.openedAt = 0; this.unclosed = 0;
    this.overflow = null; // { row, col, quote }: the first cell that passed maxField (kept cut at maxField)
    this.stray = 0; // quotes kept as characters (not at the start of a field), counted for the separator guess
    this.breaks = 0; this.cr = false; // line breaks inside the quotes of the current field; whether its text so far ends in CR
    this.notes = noQuotes();
    this.re = STOPS[delimiter]();
  }
  add(t) {
    if (this.field.length + t.length <= this.max) { this.field += t; return; }
    if (!this.overflow) this.overflow = { row: this.rows + 1, col: this.row.length, quote: this.inQ ? this.openedAt : 0 };
    if (this.field.length < this.max) this.field += t.slice(0, this.max - this.field.length);
  }
  // text inside quotes: added, and its line breaks counted (CR LF as one)
  inside(t) {
    if (!t) return;
    for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) if (!(i ? t[i - 1] === '\r' : this.cr)) this.breaks++;
    for (let i = t.indexOf('\r'); i >= 0; i = t.indexOf('\r', i + 1)) this.breaks++;
    this.cr = t[t.length - 1] === '\r';
    this.add(t);
  }
  // the closing quote is behind; next: the character after it ('' at the end of the file)
  close(next) {
    this.inQ = false;
    const { odd, joined, multi } = this.notes, at = this.openedAt;
    if (next === '' || next === '\n' || next === '\r' || next === this.d) {
      if (this.breaks) { multi.n++; if (this.breaks >= multi.lines) { multi.row = at; multi.lines = this.breaks + 1; } }
      return;
    }
    if (this.breaks) { if (!joined.n++) { joined.row = at; joined.lines = this.breaks + 1; } } else if (!odd.n++) odd.row = at;
    const f = this.field; this.field = '';
    this.add(`"${f.replace(/"/g, '""')}"`);
  }
  endField() { this.row.push(this.field); this.field = ''; this.started = false; }
  endRow() { this.endField(); this.rows++; const r = this.row; this.row = []; this.onRow(r, this.rows); }
  push(s) {
    let i = 0;
    const n = s.length;
    if (!n) return;
    if (this.skipLf) { this.skipLf = false; if (s[0] === '\n' && !this.inQ) i = 1; }
    if (this.quoteAtEnd) { // a quote ended the last piece inside a quoted field: "" or the closing quote
      this.quoteAtEnd = false;
      if (s[0] === '"') { this.add('"'); this.cr = false; i = 1; } else this.close(s[0]);
    }
    const re = this.re;
    while (i < n) {
      if (this.inQ) {
        const j = s.indexOf('"', i);
        if (j < 0) { this.inside(s.slice(i)); return; }
        this.inside(s.slice(i, j));
        if (j + 1 >= n) { this.quoteAtEnd = true; return; }
        if (s[j + 1] === '"') { this.add('"'); this.cr = false; i = j + 2; } else { this.close(s[j + 1]); i = j + 1; }
        continue;
      }
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m) { this.add(s.slice(i)); this.started = true; return; }
      const k = m.index, c = s[k];
      if (k > i) { this.add(s.slice(i, k)); this.started = true; }
      i = k + 1;
      if (c === '"') {
        if (!this.started) { this.inQ = true; this.started = true; this.openedAt = this.rows + 1; this.breaks = 0; this.cr = false; } else { this.add('"'); this.stray++; }
      } else if (c === '\n') this.endRow();
      else if (c === '\r') { this.endRow(); if (i < n) { if (s[i] === '\n') i++; } else this.skipLf = true; }
      else this.endField(); // the separator
    }
  }
  end() {
    if (this.quoteAtEnd) { this.quoteAtEnd = false; this.close(''); }
    if (this.inQ) { this.unclosed = this.notes.unclosed = this.openedAt; this.inQ = false; }
    if (this.started || this.row.length || this.field) this.endRow();
    return this.rows;
  }
}

// ---------- the first line sep=; ----------
// Excel reads a first line sep= and one character as the separator of the file, not as a row (seen in files written for
// Excel; no standard has it). Taken when the character is one of the separators here; another one is said and the line
// stays a row. Returns { sep, ok, chars } (chars: the length of the line with its line end) or null.
export function sepLine(text) {
  const m = /^sep=([^\r\n])(\r\n|\r|\n|$)/i.exec(text.slice(0, 16));
  return m ? { sep: m[1], ok: m[1] !== '"' && Object.hasOwn(STOPS, m[1]), chars: m[0].length } : null;
}
export const sepOf = (head, encoding) => sepLine(sampleText(head.subarray(0, 64), encoding, false) || '');

// The separator: a first line sep=; says it. Otherwise each candidate (comma, tab, semicolon) splits the first rows of the
// sample, reading quotes, so a separator inside a quoted cell is not counted; its score is the share of those rows that
// have its most common number of columns, when that number is 2 or more, halved when it leaves quotes in the middle of
// cells. The highest score wins; a tie goes to the comma, then tab, then semicolon (tab first for a .tsv name), with one
// exception: comma and semicolon tie and, split by semicolons, at least half of the cells that hold a comma are numbers
// with a decimal comma (1,5 or -1.234,56), as in files saved where the comma is the decimal sign: then semicolon. The
// vertical bar is tried only when none of the three splits the file, and taken when it cuts every row into the same number
// of cells and no row has a space beside a bar (a list of page titles such as "Home | Shop" is one column).
const DECIMAL_COMMA = /^[-+]?\d{1,3}(?:\.\d{3})*,\d+$|^[-+]?\d+,\d+$/;
// an amount without its currency or percent sign: "\u20ac12,50", "12,50 EUR", "-3,5 %" -> 12,50, 12,50, -3,5
const MONEY_FIRST = /^([-+]?)\s*(?:R\$|\p{Sc}|[A-Z]{3}(?![A-Z])|kr\.?)/u, MONEY_LAST = /(?:\p{Sc}|[A-Z]{3}|kr\.?|z\u0142|K\u010d|Ft|%)$/u;
const bare = (v) => {
  if (v.length > 40) return v;
  const s = v.trim(), m = MONEY_FIRST.exec(s);
  return (m ? m[1] + s.slice(m[0].length).trimStart() : s).replace(MONEY_LAST, '').trimEnd();
};
export function guessDelimiter(text, name = '') {
  const sep = sepLine(text);
  if (sep && sep.ok) return { delimiter: sep.sep, found: true, sep };
  const order = /\.tsv$/i.test(name) ? ['\t', ',', ';'] : [',', '\t', ';'];
  const scores = {}, cells = {};
  const part = text.slice(sep ? sep.chars : 0, 200000);
  const split = (d) => {
    const counts = [], kept = [];
    const p = new CsvParser(d, (r) => { if (counts.length < 50 && !(r.length === 1 && r[0] === '')) { counts.push(r.length); kept.push(r); } });
    p.push(part);
    return { counts, kept, stray: p.stray, p };
  };
  for (const d of order) {
    const { counts, kept, stray } = split(d);
    if (counts.length > 1) { counts.pop(); kept.pop(); } // the last row of a sample may be cut
    cells[d] = kept.flat();
    if (!counts.length) { scores[d] = 0; continue; }
    const freq = new Map(); for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    let mode = 0, times = 0; for (const [c, t] of freq) if (t > times || (t === times && c > mode)) { mode = c; times = t; }
    scores[d] = mode < 2 ? 0 : (times / counts.length) * (stray ? 0.5 : 1);
  }
  let best = order[0];
  for (const d of order) if (scores[d] > scores[best] + 1e-9) best = d;
  if (best === ',' && scores[';'] > 0 && Math.abs(scores[';'] - scores[',']) <= 1e-9) {
    const withComma = cells[';'].filter((c) => c.includes(','));
    if (withComma.length && withComma.filter((c) => DECIMAL_COMMA.test(bare(c))).length * 2 >= withComma.length) best = ';';
  }
  if (!scores[best]) {
    const { counts, kept, p } = split('|');
    if (text.length < 200000) p.end(); // (all of the file: 1 MiB of sample is more characters than that)
    const spaced = kept.some((r) => r.some((v, i) => (i && /^\s/.test(v)) || (i < r.length - 1 && /\s$/.test(v))));
    if (counts.length > 1 && counts[0] > 1 && counts.every((c) => c === counts[0]) && !spaced) return { delimiter: '|', found: true, sep };
  }
  return { delimiter: best, found: scores[best] > 0, sep };
}

// The sentences about the quotes and a first line sep=, for every page that reads a CSV: T is the page's strings, fmt fills
// them in; whole: false when only the start of the file was read; sepAs: the sentence about the line sep= (what became of
// it there). Returns [{ text, warn }]; warn: the cells may not be what the file meant.
export function csvSays(T, fmt, { notes, sep }, { whole = true, sepAs = T.csSep } = {}) {
  const out = [], num = (n) => n.toLocaleString('en-US');
  const say = (text, v, warn) => out.push({ text: fmt(text, v) + (whole ? '' : ' ' + T.csStart), warn: !!warn });
  const { odd, joined, multi, unclosed } = notes;
  if (unclosed) say(T.cxUnclosed, { row: num(unclosed) }, true);
  if (joined.n) say(T.csJoined, { row: num(joined.row), lines: num(joined.lines), n: num(joined.n) }, true);
  if (odd.n) say(T.csOdd, { n: num(odd.n), row: num(odd.row) }, true);
  if (multi.n) say(T.csMulti, { n: num(multi.n), row: num(multi.row), lines: num(multi.lines) });
  if (sep) out.push({ text: fmt(sep.ok ? sepAs : T.csSepOther, { sep: sep.sep === '\t' ? T.csTab : sep.sep }), warn: !sep.ok });
  return out;
}

// ---------- a file that is not a CSV but a web page or XML ----------
// Report programs save a web page or an Excel 2003 XML spreadsheet under a .csv or .xls name; read as a CSV it would be
// a table of tags. 'html' | 'xml2003' | 'xml' | null, from the start of the text.
export function markupOf(text) {
  const s = text.slice(0, 65536).replace(/^\s+/, '');
  if (s[0] !== '<') return null;
  if (/^<\?xml[\s?]/i.test(s)) return s.includes('urn:schemas-microsoft-com:office:spreadsheet') ? 'xml2003' : /<html[\s>]/i.test(s) ? 'html' : 'xml';
  if (/^<(?:!doctype\s+html|html)[\s>]/i.test(s)) return 'html';
  if (/^<!--/.test(s) || /^<(?:table|meta|style|head|body|div|center|font)[\s>]/i.test(s)) return /<tr[\s>]/i.test(s) && /<t[dh][\s>]/i.test(s) ? 'html' : null;
  return null;
}

// ---------- cells Excel changes when it opens a CSV (Microsoft, "Keeping leading zeros and large numbers") ----------
// leading zero: digits starting with 0 (010, 01234); long: 16 or more digits (Excel keeps 15); exp: digits, E and digits
// (1E5, which Excel reads as the number 100000); date: what reads as a date or fraction in common settings (3-4, 1/2,
// 2024-01-05, 2024.01.05, MAR1, 1-Mar; not a decimal such as 1.50). Counted on the page, never changed.
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
const DATE_RE = new RegExp(`^(?:\\d{1,4}[-/]\\d{1,2}(?:[-/]\\d{1,4})?|\\d{2,4}\\.\\d{1,2}\\.\\d{1,2}|${MONTH}[ -]?\\d{1,4}|\\d{1,2}[ -]?${MONTH})$`, 'i');
export function cellKind(v) {
  if (/^0\d+$/.test(v)) return 'zero';
  if (/^\d{16,}$/.test(v)) return 'long';
  if (/^[-+]?\d+(?:\.\d*)?e[-+]?\d{1,3}$/i.test(v)) return 'exp';
  if (DATE_RE.test(v)) return 'date';
  return null;
}
const noKinds = () => ({ zero: 0, long: 0, exp: 0, date: 0, formula: 0 });
const addKinds = (kinds, r) => { for (const v of r) { const k = cellKind(v); if (k) kinds[k]++; if (formulaLike(v)) kinds.formula++; } };
// "Store plain numbers as numbers": an optional minus, no leading zero, at most 11 digits, no trailing zero after a
// decimal point (1.50 would be 1.5), no exponent: such a value means the same as a number and as text. Excel keeps 15
// digits, but a number of 12 or more digits can be shown in scientific notation in a General cell [not measured], so
// those stay text. In a file that writes decimals with a comma (separated by semicolons, or with a cell such as \u20ac12,50 or
// 1.234,56) a point groups thousands, so 1.234 is not 1.234 there: values with a point stay text and are counted. A cell
// such as 1,234 alone says nothing (it may be one thousand), and in a file with commas between its cells one cell such as
// 1,2 or 12,50 does not either (it may be a list of two): the second one does.
export const plainNumber = (v) => /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(v) && v !== '-0' && v.replace(/[-.]/g, '').replace(/^0+(?=\d)/, '').length <= 11;
export const commaDecimal = (v) => /^[-+]?(?:\d{1,3}(?:\.\d{3})+,\d+|\d+,\d{1,2}|\d+,\d{4,}|0,\d+|\d{4,},\d+)$/.test(bare(v));
const TWO_NUMBERS = /^[1-9]\d?,\d{1,2}$/;

// ---------- preview ----------
// The first rows as read with the given encoding and separator, and what the first 1 MiB holds besides: notes (the
// quotes), sep (a first line sep=). whole: that is all of the file. Throws CsvError('markup') for a web page or XML.
export async function preview(blob, { encoding, delimiter, name = '', rows = 20 } = {}) {
  const b = await readBytes(blob, 0, SAMPLE);
  const strict = sampleText(b, encoding, true);
  const text = strict ?? sampleText(b, encoding, false) ?? '';
  const markup = markupOf(text);
  if (markup) throw new CsvError('markup', { kind: markup });
  const guess = guessDelimiter(text, name), sep = guess.sep && { sep: guess.sep.sep, ok: guess.sep.ok };
  const use = delimiter && delimiter !== 'auto' ? { delimiter, found: true } : guess;
  const out = [];
  const p = new CsvParser(use.delimiter, (r) => { if (out.length <= rows) out.push(r); });
  p.push(guess.sep && guess.sep.ok ? text.slice(guess.sep.chars) : text);
  const whole = b.length >= blob.size;
  if (whole) p.end();
  const shown = out.slice(0, rows), kinds = noKinds();
  for (const r of shown) addKinds(kinds, r);
  return { rows: shown, more: out.length > rows || !whole, whole, delimiter: use.delimiter, delimiterFound: use.found, unreadable: strict === null ? countFffd(text) : 0, replacement: strict !== null ? countFffd(text) : 0, kinds, notes: p.notes, sep: sep || null, sampleBytes: b.length };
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
// Collects output bytes; every PIECE bytes they become one Blob, which the browser may keep outside the page's memory.
function sink(type) {
  const blobs = []; let parts = [], len = 0, total = 0;
  const flush = () => { if (parts.length) { blobs.push(new Blob(parts)); parts = []; len = 0; } };
  return { push(u) { if (!u.length) return; parts.push(u); len += u.length; total += u.length; if (len >= PIECE) flush(); }, get size() { return total; }, blob() { flush(); return new Blob(blobs, { type }); } };
}

// Converts the whole file. to: 'xlsx' | 'csv-bom' | 'csv'. numbers (xlsx only): plain numbers as numbers. sep: false when
// the text is not a file of the visitor's (a first line sep= would be a row of its own).
// fflate: the fflate module (Zip, ZipDeflate), needed for 'xlsx'. onProgress(done, total, again) after each slice; it may be
// async (the page lets the screen update there, and throws there to stop). again: true when the file is read once more.
// Decoding is strict first; if a slice further on cannot be read in this encoding, the conversion starts again
// with � for the bytes that cannot be read, and `unreadable` says how many � the copy holds (with any that were
// already in the file). After a strict pass, `replacement` counts the � the file already held. With numbers, it also
// starts again at the first cell with a decimal comma when a number with a point is already written (see plainNumber).
// Returns { blob, rows, cols, numbers, points: { n, row, comma }, kinds, notes, sep, unreadable, replacement, unclosed, sameBytes }:
// points: numbers with a point left as text, the row of the first, and the row of the decimal comma that said so (0: the
// semicolons did); sep: the first line sep= as in preview.
export async function convert(blob, opts = {}) {
  if (!blob.size) throw new CsvError('empty');
  if (opts.to === 'xlsx' && !opts.fflate) throw new CsvError('engine');
  const head = await readBytes(blob, 0, SAMPLE), bom = bomOf(head);
  if (!bom) { const k = kindOf(head); if (k === 'zip' || k === 'xls' || (k === 'binary' && !/^utf-16/.test(opts.encoding))) throw new CsvError(k); }
  const how = { fatal: true, again: false, comma: opts.delimiter === ';' ? 0 : -1, bom, sep: opts.sep === false ? null : sepOf(head, opts.encoding) };
  for (;;) {
    try { return await convertPass(blob, opts, how); } catch (e) {
      if (e instanceof CsvError && e.code === 'decode' && how.fatal) how.fatal = false;
      else if (e instanceof CsvError && e.code === 'comma' && how.comma < 0) how.comma = e.info.row;
      else throw e;
      how.again = true;
    }
  }
}
async function convertPass(blob, { encoding, delimiter, to = 'xlsx', numbers = false, name = '', fflate, onProgress }, { fatal, again, comma, bom, sep }) {
  const xlsx = to === 'xlsx';
  const out = sink(xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv;charset=utf-8');
  const enc = new TextEncoder();
  const kinds = noKinds(), points = { n: 0, row: 0, comma: Math.max(0, comma) };
  let cols = 0, nums = 0, pointNums = 0, zip = null, sheet = null, failed = null, xml = '', tooBig = null;
  if (xlsx) {
    zip = new fflate.Zip((err, dat) => { if (err) failed = err; else out.push(dat); });
    for (const [n, x] of Object.entries(STATIC(sheetName(name)))) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
    sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
    xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetData>`;
  } else if (to === 'csv-bom') out.push(new Uint8Array([0xef, 0xbb, 0xbf]));
  const letters = [];
  const flushXml = (final) => { if (xml.length >= 1 << 20 || final) { sheet.push(enc.encode(xml), final); xml = ''; } };
  // whether a plain number may be stored as one; the first decimal comma of the file decides about the points
  let maybe = 0; // the row of the first cell such as 1,2 in a file with commas between its cells
  const asNumber = (v, n) => {
    if (comma < 0 && v.includes(',') && commaDecimal(v)) {
      if (delimiter === ',' && !maybe && TWO_NUMBERS.test(v.trim())) maybe = n;
      else { if (pointNums) throw new CsvError('comma', { row: maybe || n }); comma = points.comma = maybe || n; }
    }
    if (!plainNumber(v)) return false;
    if (!v.includes('.')) return true;
    if (comma >= 0) { if (!points.n++) points.row = n; return false; }
    pointNums++; return true;
  };
  const onRow = (r, n) => {
    if (r.length > cols) cols = r.length;
    if (!xlsx) { addKinds(kinds, r); return; }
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
      const ref = (letters[i] ||= colName(i)) + n;
      if (numbers && asNumber(v, n)) { s += `<c r="${ref}"><v>${v}</v></c>`; nums++; } else s += `<c r="${ref}" t="inlineStr" s="1"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${cellText(v)}</t></is></c>`;
    }
    addKinds(kinds, r);
    xml += s + '</row>';
    flushXml(false);
  };
  // .xlsx: a cell past Excel's limit stops the conversion where it is found; CSV: cells are only counted, so a cell
  // is collected up to FIELD_CAP and the copy is the text itself
  const p = new CsvParser(delimiter, onRow, { maxField: xlsx ? LIMITS.cell : FIELD_CAP });
  const over = () => { const o = p.overflow; return new CsvError('cell', { row: o.row, col: colName(o.col), limit: LIMITS.cell, quote: o.quote }); };
  const d = decoderFor(encoding, fatal);
  let fffd = 0, skip = sep && sep.ok ? sep.chars : 0; // the line sep= is not a row; the CSV copy keeps it
  const total = Math.ceil(blob.size / CHUNK);
  for (let i = 0, off = 0; off < blob.size; i++, off += CHUNK) {
    const bytes = await readBytes(blob, off, off + CHUNK);
    let t;
    try { t = d.decode(bytes, { stream: off + CHUNK < blob.size }); } catch (e) { throw new CsvError('decode', { at: off }); }
    fffd += countFffd(t);
    if (!xlsx) out.push(enc.encode(t));
    if (skip) { const c = Math.min(skip, t.length); t = t.slice(c); skip -= c; }
    p.push(t);
    if (tooBig) throw tooBig;
    if (xlsx && p.overflow) throw over();
    if (failed) throw failed;
    if (onProgress) await onProgress(i + 1, total, again);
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
  // Whether the CSV copy is the file itself, byte for byte: UTF-8 read without an error is written back as it was, so only
  // the byte order mark can differ; in another encoding the copy can be the same only when every byte is ASCII
  let sameBytes = false;
  if (!xlsx && b.size === blob.size) {
    if (encoding === 'utf-8') sameBytes = fatal && (bom === 'utf-8') === (to === 'csv-bom');
    else if (blob.size <= SAMPLE) { const x = new Uint8Array(await b.arrayBuffer()), y = await readBytes(blob, 0, blob.size); sameBytes = x.every((v, i) => v === y[i]); }
  }
  return { blob: b, rows, cols, numbers: nums, points, kinds, notes: p.notes, sep: sep && { sep: sep.sep, ok: sep.ok }, unreadable: fatal ? 0 : fffd, replacement: fatal ? fffd : 0, unclosed: p.unclosed, sameBytes };
}
