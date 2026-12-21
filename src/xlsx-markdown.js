// Excel to Markdown: the sheets of a workbook (.xlsx, .xlsm, .xltx, .xltm), or a table pasted from a spreadsheet, written
// as Markdown tables (GitHub Flavored Markdown, src/md-table.js). No DOM here: the worker (src/xlsx-markdown-worker.js),
// the page (src/tools/excel-to-markdown.js) and the Node tests use it.
//
// Reading a workbook (readBook): the workbook part, its sheets, number formats and shared strings by the site's
// spreadsheet reader (src/sheet-read/xlsx.js openXlsx, makeCell for each cell's value and the text its format gives);
// each worksheet is read once as a stream with the site's ZIP and XML readers, and its cells with a value are kept (up to
// LIMITS.cells and LIMITS.chars for the whole workbook), with what a Markdown table cannot hold counted. From ECMA-376
// Part 1: 18.3.1.4 c (r, s, t), 18.3.1.73 row (r, hidden), 18.3.1.13 col (min, max, hidden, width, customWidth),
// 18.3.1.55 mergeCell, 18.3.1.47 hyperlink (ref, r:id, location, display), 18.3.1.40 f (shared formulas: t="shared",
// si), 18.3.1.53 is and 18.4.4 r / 18.4.7 rPr (a rich text's runs, with 18.4.1 b, 18.4.2 i, 18.4.10 strike), 18.4.8 si
// (shared strings), 18.8.22 font, 18.8.20 fill, 18.8.4 border, 18.8.45 xf in 18.8.10 cellXfs with 18.8.1 alignment
// (horizontal), 18.17.7.172 HYPERLINK; 20.5 spreadsheet drawings (pictures, 20.5.2.25 pic; charts in a graphicFrame);
// 18.7 comments; Part 2 for relationships. A cell's hyperlink is found by its relationship id in its own sheet's
// relationships (the same id on two sheets is two addresses: keys are per sheet), as src/xlsx-hyperlinks.js reads them;
// a HYPERLINK formula's address is read with its hyperlinkCalls (only a text in quotes; an address worked out by the
// formula is not calculated and the cell keeps its text, counted).
//
// Writing (render): one sheet, or every worksheet under a "## name" heading, as a table: the used range (from the first
// to the last row and column with a value) or a range given in A1 form; hidden rows and columns kept or left out; merged
// ranges with their value in the first cell only, or repeated in every cell; empty rows and columns inside left out or
// kept; the first row as the header, or a header of empty cells or of the column letters; each column aligned as most of
// its cells under the header are (Excel's own rule for General: numbers and dates right, text left, TRUE/FALSE and errors
// centered), left, not at all, or right only where every value is a number; the values as their number formats show them
// (English (United States), src/sheet-read/numfmt.js) or as stored (src/xlsx-csv.js fieldOf, as XLSX to CSV writes
// them); a link as [text](address); bold, italic and strikethrough of the cell's font and of a rich text's runs. Every
// count is returned for the page to say.
import { ReadError, byteSource, openZip, entryChunks, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, parseXml, textDecoderFor, unescapeX, XML_LIMITS } from './sheet-read/xml.js';
import { openXlsx, makeCell, rangeRef, LIMITS as SHEET_LIMITS } from './sheet-read/xlsx.js';
import { fieldOf } from './xlsx-csv.js';
import { hyperlinkCalls, linkType } from './xlsx-hyperlinks.js';
import { tally, LimitError } from './heavy.js';
import { fileStem } from './safe-out.js';
import { escapeText, cellMarkdown, linkDestination, tableLines, readTsv, readHtmlTable } from './md-table.js';

// The limits. bytes: one file (Extract Hyperlinks from Excel's); cells and chars: the cells with a value kept from all
// sheets of one file together, and the characters of text in them (each a stored text and, when its format shows it
// otherwise, that text too); grid: rows times columns of one table before empty ones are left out; merged: cells of
// merged ranges visited for one table (XLSX to CSV's FILL_CELLS); links: cells given a link by links over a range,
// for one sheet; out: characters of Markdown made at once; paste: characters of pasted text or HTML read. The parts of
// the file: the spreadsheet reader's (SHEET_LIMITS: part, sheet, strings, stringChars, text, merges, sheets), the ZIP
// reader's (entries, ratio) and the XML reader's. Measured: research/excel-to-markdown/limits.csv.
export const LIMITS = {
  bytes: 2000000000,
  cells: 1000000,
  chars: 64 * 1048576,
  grid: 4000000,
  merged: 4000000,
  links: 1000000,
  out: 64 * 1048576,
  paste: 32 * 1048576,
};
export const PREVIEW = { rows: 100, cols: 30, chars: 300 };
const STEP = 2000; // rows written between two words of progress
const COLS = 16384;
const keyOf = (r, c) => r * COLS + c;

// ---------- what is counted ----------
// Per sheet, while it is read: cells (with a value, a total), formulas (cells with a formula and a saved result),
// noValue (formulas saved without a result: left empty), outside (cells or rows past Excel's last row or column),
// textCut (text cut at Excel's 32,767 characters), badNumbers (a number cell whose value is not a number: kept as its
// text), badRefs (a shared-string cell that points at no string: left empty), pictures, charts (in the sheet's
// drawings), comments (notes on cells), widths (columns with a width of their own), relsBig (a sheet whose list of
// relationships is over the part limit: its links not read), noTarget (a link whose relationship is missing),
// rangeCut (cells a link over a range would reach past LIMITS.links).
export const newReadCounts = () => ({ cells: 0, formulas: 0, noValue: 0, outside: 0, textCut: 0, badNumbers: 0, badRefs: 0, pictures: 0, charts: 0, comments: 0, widths: 0, relsBig: 0, noTarget: 0, rangeCut: 0 });
// Per table written: rows, cols (its size, data rows under the header), hiddenRows / hiddenCols (in the table's range,
// kept), hiddenRowsOut / hiddenColsOut (left out), merges (merged ranges that reach the table), mergedLeft (values
// inside a merged range but not its first cell, left out), filled (cells given their range's value), emptyRows / emptyCols (left out as empty), spaces (cells whose text starts or
// ends with white space, which a table cell trims), links (written as links), linksInside (links to a place in the
// workbook: text only), linksOther (javascript:, data: and other addresses: text only), linksComputed (HYPERLINK
// formulas whose address the formula works out: text only), linksNoText (a link on a cell without text: its address is
// the text), linksOff (links not
// written because the choice is off), linksEmpty (links on cells of the table without a value: not written), several (HYPERLINK formulas with more than one call: the first is used),
// styled (cells written with bold, italic or strikethrough), styleDropped (pieces of text whose marks could not be
// written where they are), styleOff (cells with bold, italic or strikethrough not written because the choice is off),
// headerBold (header cells whose bold is left to the header row), fills (cells with a fill colour), borders (cells
// with borders), fonts (cells whose font differs from the workbook's normal font in colour, size, typeface or
// underline), approx (shown values whose format is drawn only approximately, or by the computer's regional settings),
// notDate / subSecond (stored values: a date that is not written as a date, a time with parts of a second), errors
// (error values, written as text), formulasIn (cells with a formula in the table: their saved values are written),
// numbersRight (columns aligned right under the numbers choice).
export const newCounts = () => ({ rows: 0, cols: 0, hiddenRows: 0, hiddenCols: 0, hiddenRowsOut: 0, hiddenColsOut: 0, merges: 0, mergedLeft: 0, filled: 0, emptyRows: 0, emptyCols: 0, spaces: 0, links: 0, linksInside: 0, linksOther: 0, linksComputed: 0, linksNoText: 0, linksOff: 0, linksEmpty: 0, several: 0, styled: 0, styleDropped: 0, styleOff: 0, headerBold: 0, fills: 0, borders: 0, fonts: 0, approx: 0, notDate: 0, subSecond: 0, errors: 0, formulasIn: 0, numbersRight: 0 });

// ---------- reading a workbook ----------
const BOOL = (v) => v === undefined || v === '' || v === '1' || v === 'true' || v === 'on';
const ATTR_BOOL = (v) => v === '1' || v === 'true';
const colOf = (ref) => { let c = 0, i = 0; for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; } return i > 0 && i <= 3 ? c - 1 : -1; };
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target[0] === '#') return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
export class BookError extends Error { constructor(code, info = {}) { super(code); this.code = code; this.info = info; } }

// readBook(input, { onProgress, limits }) -> { error: { code, detail, limit } } | book
// book: { kind: 'xlsx', format, date1904, notes: [{ code, detail }], styles, sheets: [sheet] }
// sheet: { name, state, kind, error?, cells: Map(key -> { x, s, runs?, link? }), hiddenRows: Set, hiddenCols: Uint8Array,
//   merges: [{ s, e }], counts (newReadCounts), maxRow, maxCol, minRow, minCol }
// onProgress({ sheet, sheets, name, done, total }): bytes of worksheet parts unpacked so far, of all of them
export async function readBook(input, { onProgress = null, limits = null } = {}) {
  const L = { ...LIMITS, ...(limits || {}) };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big-file', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 4096)); } catch { return { error: { code: 'unreadable' } }; }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return compound(src);
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) return notZip(head);
  try {
    return await readZip(src, L, onProgress);
  } catch (e) {
    return { error: errorOf(e) };
  }
}
function errorOf(e) {
  if (e instanceof BookError) return { code: e.code, ...e.info };
  if (e instanceof LimitError) return { code: e.code, limit: e.info.limit };
  if (e instanceof ReadError) {
    if (e.code === 'unsupported') return { code: e.why === 'xlsb' ? 'xlsb' : e.why === 'ods' ? 'ods' : e.why === 'numbers' ? 'numbers' : 'unsupported', detail: e.why };
    if (e.code === 'encrypted') return { code: 'encrypted' };
    if (e.code === 'not-a-spreadsheet') return { code: 'not-a-book', detail: e.why };
    if (e.code === 'too-big') return { code: 'too-big', detail: e.why };
    if (e.code === 'damaged' && /^XML: tag too long/.test(e.why)) return { code: 'too-big', detail: e.why };
    return { code: 'damaged', detail: e.why };
  }
  if (e instanceof RangeError) return { code: 'memory' };
  if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { code: 'unreadable' };
  return { code: 'damaged', detail: String(e && e.message || e) };
}
// a compound file: protected with a password ([MS-OFFCRYPTO] 2.3.4), an .xls of Excel 97-2003, or another kind
async function compound(src) {
  try {
    const { openCfb } = await import('./sheet-read/cfb.js');
    const cfb = await openCfb(src, {});
    const names = new Set(cfb.streams.keys());
    if ((names.has('encryptioninfo') && names.has('encryptedpackage')) || [...names].some((x) => x.startsWith('\u0006dataspaces/'))) return { error: { code: 'encrypted' } };
    if (names.has('workbook') || names.has('book')) return { error: { code: 'xls' } };
    return { error: { code: 'not-a-book', detail: 'a compound file of another kind' } };
  } catch (e) {
    if (e instanceof ReadError && e.code === 'too-big') return { error: { code: 'xls' } };
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
}
// not a ZIP: text with tabs or commas (a CSV saved under any name), a web page, an XML Spreadsheet 2003, or other
function notZip(head) {
  const t = new TextDecoder().decode(head).replace(/^﻿/, '');
  const low = t.trimStart().toLowerCase();
  if (/^<\?xml/.test(low) && /urn:schemas-microsoft-com:office:spreadsheet/.test(low)) return { error: { code: 'xml2003' } };
  if (/^<(!doctype html|html|table|meta)/.test(low)) return { error: { code: 'html' } };
  const textLike = head.length > 0 && head.every((b) => b >= 9 && b !== 11 && b !== 12 && (b < 14 || b > 31));
  if (textLike) return { error: { code: 'text', detail: /\t/.test(t) ? 'tab' : 'csv' } };
  return { error: { code: 'not-a-book' } };
}

async function readZip(src, L, onProgress) {
  const zip = await openZip(src, ZIP_LIMITS);
  const has = (x) => zip.entries.has(x.toLowerCase());
  if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
  if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
  if (has('Index/Document.iwa') || has('Index.zip')) throw new ReadError('unsupported', 'numbers');
  if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
  if (!has('[Content_Types].xml')) throw new ReadError('not-a-spreadsheet', 'a ZIP archive without a spreadsheet package');
  const doc = await openXlsx(src, zip, SHEET_LIMITS);
  const entry = (p) => (p ? zip.entries.get(p.toLowerCase()) || null : null);
  const whole = async (p) => { const e = entry(p); if (!e) return null; return entryBytes(src, e, SHEET_LIMITS.part); };
  const rels = async (part) => {
    const out = new Map();
    const e = entry(relsOf(part));
    if (!e) return out;
    if (e.usize > SHEET_LIMITS.part) return null;
    parseXml(await whole(relsOf(part)), { open(n, a) { if (n === 'Relationship' && a.Id !== undefined) out.set(a.Id, { type: String(a.Type || '').replace(/^.*\//, ''), external: a.TargetMode === 'External', target: a.Target || '', path: a.TargetMode === 'External' ? null : partPath(part, a.Target || '') }); }, close() {}, text() {} });
    return out;
  };
  // the workbook part's own relationships: its styles and shared strings
  const rootRels = await rels('');
  const main = rootRels && [...rootRels.values()].find((r) => r.type === 'officeDocument' && r.path);
  const wbPath = main ? main.path : 'xl/workbook.xml';
  const wbRels = (await rels(wbPath)) || new Map();
  const styles = await readStyles(whole, [...wbRels.values()].find((r) => r.type === 'styles' && r.path));
  const sstRuns = await readRichStrings(whole, [...wbRels.values()].find((r) => r.type === 'sharedStrings' && r.path), doc);
  const st = { src, zip, doc, styles, sstRuns, L, entry, whole, rels, budget: tally({ cells: { limit: L.cells, code: 'cells' }, chars: { limit: L.chars, code: 'chars' } }) };
  const work = doc.sheets.filter((s) => s.kind === 'worksheet' && s.path && entry(s.path));
  const total = work.reduce((a, s) => a + entry(s.path).usize, 0);
  let done = 0, n = 0;
  const sheets = [];
  for (const sh of doc.sheets) {
    const base = { name: sh.name, state: sh.state, kind: sh.kind };
    if (sh.kind !== 'worksheet' || !sh.path || !entry(sh.path)) { sheets.push({ ...base, kind: sh.kind === 'worksheet' ? 'missing' : sh.kind }); continue; }
    n++;
    const tell = (d) => { if (onProgress) onProgress({ sheet: n, sheets: work.length, name: sh.name, done: Math.min(total, done + d), total }); };
    tell(0);
    let r;
    try {
      r = await readSheet(st, sh, tell);
    } catch (e) {
      const err = errorOf(e);
      if (err.code === 'memory' || e instanceof LimitError) throw e; // (cells and characters are kept for the whole file)
      r = { ...base, error: err };
    }
    done += entry(sh.path).usize;
    tell(0);
    sheets.push({ ...base, ...r });
  }
  const notes = doc.notes.filter((x) => x.code === 'macros' || x.code === 'external-links' || x.code === 'data-connections' || x.code === 'text-cut').map((x) => ({ code: x.code, detail: x.detail }));
  return { kind: 'xlsx', format: doc.format, date1904: doc.date1904, notes, styles, sheets };
}

// styles: for each cell format (cellXfs, in order: a cell's s is its index) its font's bold / italic / strike, whether
// its font differs from font 0 (colour, size, typeface, underline), whether it has a fill and borders, its horizontal
// alignment
async function readStyles(whole, rel) {
  const out = { xf: [] };
  if (!rel) return out;
  const b = await whole(rel.path);
  if (!b) return out;
  const fonts = [], fills = [], borders = [];
  let where = '', font = null, fill = null, border = null, xf = null, inXfs = false;
  parseXml(b, {
    open(n, a) {
      if (n === 'fonts' || n === 'fills' || n === 'borders') where = n;
      else if (n === 'cellXfs') inXfs = true;
      else if (where === 'fonts' && n === 'font') font = { b: false, i: false, s: false, u: false, sz: '', color: '', name: '' };
      else if (font && (n === 'b' || n === 'i' || n === 'strike')) font[n === 'strike' ? 's' : n] = BOOL(a.val);
      else if (font && n === 'u') font.u = a.val !== 'none';
      else if (font && n === 'sz') font.sz = a.val || '';
      else if (font && n === 'color') font.color = JSON.stringify(a);
      else if (font && (n === 'name' || n === 'rFont')) font.name = a.val || '';
      else if (where === 'fills' && n === 'fill') fill = { on: false };
      else if (fill && n === 'patternFill') fill.on = !!a.patternType && a.patternType !== 'none';
      else if (fill && n === 'gradientFill') fill.on = true;
      else if (where === 'borders' && n === 'border') border = { on: false };
      else if (border && /^(left|right|top|bottom|start|end|diagonal|vertical|horizontal)$/.test(n) && a.style && a.style !== 'none') border.on = true;
      else if (inXfs && n === 'xf') xf = { font: Number(a.fontId) || 0, fill: Number(a.fillId) || 0, border: Number(a.borderId) || 0, h: '' };
      else if (xf && n === 'alignment') xf.h = a.horizontal || '';
    },
    close(n) {
      if (n === 'fonts' || n === 'fills' || n === 'borders') where = '';
      else if (n === 'cellXfs') inXfs = false;
      else if (n === 'font' && font) { fonts.push(font); font = null; }
      else if (n === 'fill' && fill) { fills.push(fill); fill = null; }
      else if (n === 'border' && border) { borders.push(border); border = null; }
      else if (n === 'xf' && xf) { out.xf.push(xf); xf = null; }
    },
    text() {},
  });
  const f0 = fonts[0] || { u: false, sz: '', color: '', name: '' };
  out.xf = out.xf.map((x) => {
    const f = fonts[x.font] || f0;
    return { b: !!f.b, i: !!f.i, s: !!f.s, font: f.u !== f0.u || f.sz !== f0.sz || f.color !== f0.color || f.name !== f0.name, fill: !!(fills[x.fill] && fills[x.fill].on), border: !!(borders[x.border] && borders[x.border].on), h: x.h };
  });
  return out;
}

// The runs of a rich text: inside <si> or <is>, each <r> with its <rPr> (b, i, strike) and its <t>; a <t> outside any
// <r> is a run without marks; phonetic runs (rPh) are left out, as the reader leaves them out of the text.
function richReader(onItem) {
  let runs = null, run = null, inR = false, inRPr = false, inT = false, skip = 0, any = false;
  return {
    start() { runs = []; run = null; inR = false; inRPr = false; inT = false; any = false; },
    open(n, a) {
      if (n === 'rPh' || n === 'phoneticPr') { skip++; return; }
      if (skip) return;
      if (n === 'r') { inR = true; run = { t: '', b: null, i: null, s: null }; runs.push(run); any = true; }
      else if (n === 'rPr' && inR) inRPr = true;
      else if (inRPr && (n === 'b' || n === 'i' || n === 'strike')) run[n === 'strike' ? 's' : n] = BOOL(a.val);
      else if (n === 't') { inT = true; if (!inR) { run = { t: '', b: null, i: null, s: null }; runs.push(run); } }
    },
    close(n) {
      if (n === 'rPh' || n === 'phoneticPr') { skip--; return; }
      if (skip) return;
      if (n === 'r') { inR = false; run = null; }
      else if (n === 'rPr') inRPr = false;
      else if (n === 't') { inT = false; if (!inR) run = null; }
    },
    text(t) { if (inT && !skip && run) run.t += t; },
    end() { const r = runs; runs = null; if (!any || !r.some((x) => x.b !== null || x.i !== null || x.s !== null)) return onItem(null); return onItem(r.map((x) => ({ ...x, t: unescapeX(x.t) }))); },
  };
}
// the runs of the shared strings that have marks: [index] -> runs (only those; the text of each item is the reader's)
async function readRichStrings(whole, rel, doc) {
  const out = new Map();
  if (!rel) return out;
  const b = await whole(rel.path);
  if (!b) return out;
  let i = 0;
  const rr = richReader((runs) => {
    if (runs && runs.map((x) => x.t).join('') === doc.sst[i]) out.set(i, runs);
    i++;
  });
  let inSi = false;
  parseXml(b, {
    open(n, a) { if (n === 'si') { inSi = true; rr.start(); } else if (inSi) rr.open(n, a); },
    close(n) { if (n === 'si') { inSi = false; rr.end(); } else if (inSi) rr.close(n); },
    text(t) { if (inSi) rr.text(t); },
  });
  return out;
}

// One worksheet, read once as a stream.
async function readSheet(st, sh, tell) {
  const { doc, L, styles } = st;
  const S = SHEET_LIMITS;
  const k = newReadCounts();
  const cells = new Map(), hiddenRows = new Set(), hiddenCols = new Uint8Array(COLS), merges = [], hlinks = [];
  const masters = new Map();
  let rowNum = 0, nextCol = 0, rowSkip = false, inData = false;
  let cType = 'n', cS = 0, cCol = 0, cF = false, raw = '', hasV = false, inIs = false, skip = 0, collect = false, cSkip = false;
  let fText = null, fAttrs = null, inF = false;
  let minRow = Infinity, maxRow = 0, minCol = Infinity, maxCol = 0;
  const rich = richReader((r) => r);
  let runs = null;
  doc.badNumbers = 0; doc.cut = 0; doc.badRefs = 0;
  const h = {
    open(n, a, empty) {
      if (inIs && n !== 'is') { rich.open(n, a); if (n === 't' && !skip) { collect = true; hasV = true; } if (n === 'rPh') skip++; if (empty) this.close(n); return; }
      switch (n) {
        case 'row': {
          const r = a.r !== undefined ? Number(a.r) : rowNum + 1;
          nextCol = 0;
          const bad = !(Number.isInteger(r) && r >= 1);
          rowSkip = bad || r > S.rows;
          if (rowSkip) k.outside++;
          else { rowNum = r; if (ATTR_BOOL(a.hidden)) hiddenRows.add(r); }
          break;
        }
        case 'c': {
          cType = a.t || 'n'; cS = a.s ? Number(a.s) | 0 : 0; cF = false; raw = ''; hasV = false; fText = null; fAttrs = null; runs = null;
          const col = a.r ? colOf(a.r) : nextCol;
          cSkip = rowSkip || !(col >= 0 && col < S.cols);
          if (cSkip && !rowSkip) k.outside++;
          if (!cSkip) { cCol = col; nextCol = col + 1; }
          if (rowNum === 0 && !rowSkip) rowNum = 1;
          if (empty) this.endCell();
          break;
        }
        case 'v': collect = true; hasV = true; break;
        case 'is': inIs = true; rich.start(); break;
        case 'f': cF = true; inF = true; fText = ''; fAttrs = a; if (empty) inF = false; break;
        case 'sheetData': inData = true; break;
        case 'col':
          if (!inData) {
            const min = Number(a.min), max = Math.min(Number(a.max), S.cols);
            if (min >= 1 && max >= min) {
              if (ATTR_BOOL(a.hidden)) hiddenCols.fill(1, min - 1, max);
              if (ATTR_BOOL(a.customWidth)) k.widths += max - min + 1;
            }
          }
          break;
        case 'mergeCell': {
          if (merges.length >= S.merges) throw new ReadError('too-big', 'too many merged ranges');
          const m = rangeRef(a.ref);
          if (m) merges.push(m);
          break;
        }
        case 'hyperlink': {
          if (hlinks.length < L.links) { hlinks.push({ ref: a.ref || '', rid: idOf(a), location: a.location, display: a.display }); break; }
          const m = rangeRef(a.ref || ''); // (past the links kept: the cells it covers counted)
          if (m) k.rangeCut += (m.e.r - m.s.r + 1) * (m.e.c - m.s.c + 1);
          break;
        }
        default: break;
      }
    },
    endCell() {
      if ((!hasV && !cF) || cSkip) return;
      const x = hasV ? makeCell(doc, raw, cType, cS, cF, true) : null;
      if (!x) { if (cF) k.noValue++; return; }
      st.budget.add('cells', 1);
      st.budget.add('chars', (typeof x.v === 'string' ? x.v.length : 0) + (typeof x.w === 'string' && x.w !== x.v ? x.w.length : 0));
      k.cells++;
      if (cF) k.formulas++;
      const r = rowNum - 1;
      const rec = { x, s: cS, key: keyOf(r, cCol) };
      if (cType === 's' && st.sstRuns.size) { const i = Number(raw.trim()); const rr = st.sstRuns.get(i); if (rr) rec.runs = rr; }
      else if (runs && x.t === 's' && runs.map((g) => g.t).join('') === x.v) rec.runs = runs;
      // a HYPERLINK formula: its first call's address (a shared formula's text is its first cell's)
      if (cF) {
        let text = fText || '';
        if (fAttrs && fAttrs.t === 'shared' && fAttrs.si !== undefined) {
          if (text) { if (/hyperlink/i.test(text)) masters.set(fAttrs.si, text); }
          else text = masters.get(fAttrs.si) || '';
        }
        if (text && /hyperlink/i.test(text)) {
          const calls = hyperlinkCalls(text.length > 65536 ? text.slice(0, 65536) : text);
          if (calls.length) rec.flink = { address: calls[0].address, several: calls.length > 1 };
        }
      }
      cells.set(rec.key, rec);
      if (r < minRow) minRow = r; if (r > maxRow) maxRow = r;
      if (cCol < minCol) minCol = cCol; if (cCol > maxCol) maxCol = cCol;
    },
    close(n) {
      if (inIs && n !== 'is') { if (n === 't') collect = false; if (n === 'rPh') skip--; rich.close(n); return; }
      if (n === 'v') collect = false;
      else if (n === 'is') { inIs = false; runs = rich.end() || null; }
      else if (n === 'f') inF = false;
      else if (n === 'c') this.endCell();
      else if (n === 'row') rowSkip = false;
      else if (n === 'sheetData') inData = false;
    },
    text(t) {
      if (inF) { if (fText.length <= 65536) fText += t; return; }
      if (inIs) rich.text(t);
      if (collect) { raw += t; if (raw.length > S.text * 4) throw new ReadError('too-big', 'a cell value is too long'); }
    },
  };
  const e = st.entry(sh.path);
  let tok = null, dec = null, got = 0;
  for await (const chunk of entryChunks(st.src, e, S.sheet, ZIP_LIMITS)) {
    if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h, XML_LIMITS); }
    tok.feed(dec.decode(chunk, { stream: true }));
    got += chunk.length;
    tell(got);
  }
  if (!tok) throw new ReadError('damaged', 'empty sheet part');
  tok.feed(dec.decode());
  tok.end();
  k.textCut = doc.cut || 0; k.badNumbers = doc.badNumbers || 0; k.badRefs = doc.badRefs || 0;
  doc.cut = 0; doc.badNumbers = 0; doc.badRefs = 0;
  // the sheet's relationships: its links' addresses, its drawings (pictures and charts) and its comments
  const sr = await st.rels(sh.path);
  if (sr === null) { k.relsBig = 1; }
  const relMap = sr || new Map();
  for (const rel of relMap.values()) {
    if (rel.type === 'drawing' && rel.path) {
      try {
        const b = await st.whole(rel.path);
        if (b) parseXml(b, { open(n) { if (n === 'pic') k.pictures++; else if (n === 'chart') k.charts++; }, close() {}, text() {} });
      } catch { /* a drawing that cannot be read is not counted */ }
    } else if (rel.type === 'comments' && rel.path) {
      try {
        const b = await st.whole(rel.path);
        if (b) parseXml(b, { open(n) { if (n === 'comment') k.comments++; }, close() {}, text() {} });
      } catch { /* not counted */ }
    }
  }
  // the links of the cells: address and kind per cell key
  const links = new Map();
  let reach = 0;
  const put = (key, link) => { if (!links.has(key)) links.set(key, link); };
  if (!k.relsBig) {
    for (const l of hlinks) {
      const range = rangeRef(l.ref);
      if (!range) continue;
      const rel = l.rid !== undefined ? relMap.get(l.rid) : null;
      let link;
      if (l.rid !== undefined && !rel) { k.noTarget++; continue; }
      if (rel && rel.target) {
        if (rel.target[0] === '#' && !rel.external) link = { type: 'inside', address: rel.target.slice(1) };
        else { const address = rel.target + (l.location ? '#' + l.location : ''); link = { type: linkType(address), address }; }
      } else if (l.location) link = { type: 'inside', address: l.location };
      else continue;
      if (l.display) link.display = l.display;
      // the cells it covers, up to LIMITS.links for the sheet; the rest counted, not visited
      const size = (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
      let left = Math.max(0, L.links - reach);
      reach += size;
      if (size > left) k.rangeCut += size - left;
      for (let r = range.s.r; r <= range.e.r && left > 0; r++) for (let c = range.s.c; c <= range.e.c && left > 0; c++, left--) put(keyOf(r, c), link);
    }
  }
  return { cells, hiddenRows, hiddenCols, merges, links, counts: k, minRow, maxRow, minCol, maxCol, rows: maxRow + 1, empty: !cells.size };
}

// ---------- a pasted table ----------
// readPaste({ text, html }, { limits }) -> book with one sheet named 'Pasted' (or { error }). The HTML table when the
// clipboard has one (its spans as merged ranges, its links, its bold, italic and strikethrough, its alignment), else the
// tab-separated text. Every value is text; a text that reads as a number (digits with optional sign, thousands commas,
// decimals, a percent sign or a currency sign) counts as a number for the alignment.
export const NUMBER_TEXT = /^[-+]?[$€£¥₩]?[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$|^[-+]?[$€£¥₩]?\.\d+%?$/;
export function readPaste({ text = '', html = '' } = {}, { limits = null } = {}) {
  const L = { ...LIMITS, ...(limits || {}) };
  if (text.length > L.paste || html.length > L.paste) return { error: { code: 'paste-big', limit: L.paste } };
  const k = newReadCounts();
  const cells = new Map(), merges = [], links = new Map();
  let from = 'text', unclosed = false, noTabs = false;
  const t = html ? readHtmlTable(html) : null;
  let minRow = Infinity, maxRow = -1, minCol = Infinity, maxCol = -1;
  const budget = tally({ cells: { limit: L.cells, code: 'cells' }, chars: { limit: L.chars, code: 'chars' } });
  const place = (r, c, value, extra = {}) => {
    if (r >= SHEET_LIMITS.rows || c >= SHEET_LIMITS.cols) { k.outside++; return; }
    if (value === '' && !extra.runs) return;
    budget.add('cells', 1); budget.add('chars', value.length);
    const x = { v: value, t: NUMBER_TEXT.test(value.trim()) ? 'n' : 's', w: value, paste: 1 };
    cells.set(keyOf(r, c), { x, s: -1, key: keyOf(r, c), ...extra });
    k.cells++;
    if (r < minRow) minRow = r; if (r > maxRow) maxRow = r; if (c < minCol) minCol = c; if (c > maxCol) maxCol = c;
  };
  try {
    if (t) {
      from = 'html';
      // the spans laid out as a browser does: each row's cells go to the next column no span from above holds
      const taken = new Map();
      let spanned = 0; // cells covered by spans, all of them together (each is one entry of taken)
      t.rows.forEach((row, r) => {
        let c = 0;
        for (const cell of row) {
          while (taken.has(keyOf(r, c))) c++;
          const cs = cell.colspan, rs = cell.rowspan;
          if (cs > 1 || rs > 1) {
            spanned += cs * rs;
            if (spanned > L.merged) throw new BookError('merged', { limit: L.merged });
            merges.push({ s: { r, c }, e: { r: r + rs - 1, c: c + cs - 1 } });
            for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) taken.set(keyOf(r + i, c + j), 1);
          }
          const marked = cell.segs.some((g) => g.b || g.i || g.s);
          place(r, c, cell.t, { ...(marked ? { runs: cell.segs } : {}), ...(cell.align ? { align: cell.align } : {}) });
          if (cell.link !== null && cell.link !== undefined) { const address = cell.link; links.set(keyOf(r, c), address[0] === '#' ? { type: 'inside', address: address.slice(1) } : { type: linkType(address), address }); }
          c += cs;
        }
      });
    } else {
      const parsed = readTsv(text);
      unclosed = parsed.unclosed;
      noTabs = parsed.rows.length > 0 && parsed.rows.every((r) => r.length <= 1);
      parsed.rows.forEach((row, r) => row.forEach((v, c) => place(r, c, v)));
    }
  } catch (e) {
    return { error: errorOf(e) };
  }
  if (!cells.size) return { error: { code: 'paste-empty' } };
  const sheet = { name: 'Pasted', state: 'visible', kind: 'worksheet', cells, hiddenRows: new Set(), hiddenCols: new Uint8Array(COLS), merges, links, counts: k, minRow, maxRow, minCol, maxCol, rows: maxRow + 1, empty: false };
  return { kind: 'paste', from, unclosed, noTabs, format: from, date1904: false, notes: [], styles: { xf: [] }, sheets: [sheet] };
}

// ---------- a range in A1 form ----------
// 'B2:F40', 'C5' (one cell), 'A:D' (whole columns), '3:10' (whole rows); $ allowed, letters in either case, spaces
// around taken off. -> { r1, c1, r2, c2 } (0-based, inclusive; null for a side not given) or null when not a range
const A1 = /^\$?([A-Za-z]{1,3})?\$?(\d{1,7})?$/;
export function parseRange(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const parts = t.split(':');
  if (parts.length > 2) return null;
  const read = (p) => {
    const m = A1.exec(p.trim());
    if (!m || (!m[1] && !m[2])) return null;
    let c = null;
    if (m[1]) { c = 0; for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64; c--; if (c >= COLS) return null; }
    const r = m[2] ? Number(m[2]) - 1 : null;
    if (r !== null && (r < 0 || r >= SHEET_LIMITS.rows)) return null;
    return { r, c };
  };
  const a = read(parts[0]), b = parts.length > 1 ? read(parts[1]) : a;
  if (!a || !b) return null;
  // one side with a column only and the other with a row only is not a range ('A:3')
  if ((a.r === null) !== (b.r === null) || (a.c === null) !== (b.c === null)) return null;
  if (parts.length === 1 && (a.r === null || a.c === null)) return null;
  return { r1: a.r === null ? null : Math.min(a.r, b.r), r2: a.r === null ? null : Math.max(a.r, b.r), c1: a.c === null ? null : Math.min(a.c, b.c), c2: a.c === null ? null : Math.max(a.c, b.c) };
}
export const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };

// ---------- writing ----------
export const DEFAULTS = { sheet: 0, range: '', header: 'first', align: 'cells', merged: 'first', trim: 'trim', hidden: 'keep', values: 'shown', form: 'pretty', links: 'on', styles: 'on' };
export const CHOICES = {
  header: ['first', 'blank', 'letters'],
  align: ['cells', 'left', 'none', 'numbers'],
  merged: ['first', 'repeat'],
  trim: ['trim', 'keep'],
  hidden: ['keep', 'leave'],
  values: ['shown', 'stored'],
  form: ['pretty', 'compact'],
  links: ['on', 'off'],
  styles: ['on', 'off'],
};
const H_ALIGN = { left: 'left', fill: 'left', justify: 'left', distributed: 'left', center: 'center', centerContinuous: 'center', right: 'right' };
// what a cell is for alignment: a number (numbers and dates), text, or a value Excel centers (TRUE/FALSE, errors)
const typeOf = (x) => (x.t === 'n' || x.t === 'd' ? 'num' : x.t === 'b' || x.t === 'e' ? 'mid' : 'text');
const GENERAL = { num: 'right', text: 'left', mid: 'center' };

// render(book, options, { out, limits, onProgress }) -> { error } | { text, chars, tables: [{ sheet, name, rows, cols, counts, preview,
//   header, aligns }], skipped: [{ sheet, name, why }] }
// options: DEFAULTS; sheet: an index into book.sheets, or 'all' (every worksheet, each under ## name; the range is not
// used then). preview: the header and the first PREVIEW.rows data rows of the first PREVIEW.cols columns, each cell as
// { segs: [{ t, b, i, s }], link: address | null }.
export function render(book, options = {}, { out = LIMITS.out, limits = null, onProgress = null } = {}) {
  const o = { ...DEFAULTS, ...options };
  const L = { ...LIMITS, ...(limits || {}) };
  for (const key of Object.keys(CHOICES)) if (!CHOICES[key].includes(o[key])) return { error: { code: 'bad-choice', what: key } };
  const range = o.range && o.sheet !== 'all' ? parseRange(o.range) : null;
  if (o.range && o.sheet !== 'all' && !range) return { error: { code: 'bad-range', range: String(o.range) } };
  const list = o.sheet === 'all' ? book.sheets.map((s, i) => i).filter((i) => book.sheets[i].kind === 'worksheet') : [Number(o.sheet)];
  const size = tally({ out: { limit: out, code: 'out' } });
  const parts = [], tables = [], skipped = [];
  try {
    for (const i of list) {
      const sh = book.sheets[i];
      if (!sh || sh.kind !== 'worksheet') return { error: { code: 'bad-sheet' } };
      if (o.sheet === 'all') { const head = `## ${escapeText(sh.name, { heading: true }).trim() || escapeText(`Sheet ${i + 1}`)}`; size.add('out', head.length + 2); parts.push(head, ''); }
      if (sh.error) { skipped.push({ sheet: i, name: sh.name, why: sh.error }); if (o.sheet !== 'all') return { error: { code: 'sheet-error', why: sh.error, name: sh.name } }; continue; }
      const tell = onProgress ? (done, total) => onProgress({ phase: 'write', sheet: list.indexOf(i) + 1, sheets: list.length, name: sh.name, done, total }) : null;
      const t = table(book, sh, o, range, L, size, tell);
      if (t.error) { if (o.sheet !== 'all') return { error: t.error }; skipped.push({ sheet: i, name: sh.name, why: t.error }); continue; }
      tables.push({ sheet: i, name: sh.name, ...t.info });
      if (t.lines.length) { for (const l of t.lines) parts.push(l); parts.push(''); }
    }
  } catch (e) {
    if (e instanceof LimitError) return { error: { code: e.code, limit: e.info.limit } };
    throw e;
  }
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  const text = parts.length ? parts.join('\n') + '\n' : '';
  return { text, chars: text.length, tables, skipped };
}

// one table of one sheet
function table(book, sh, o, range, L, size, tell = null) {
  const k = newCounts();
  const xf = book.styles.xf;
  if (sh.empty) return { lines: [], info: { rows: 0, cols: 0, counts: k, preview: null, empty: true } };
  // the rows and columns of the table: the used range, or the range given (within the sheet's last row and column)
  const mergeTop = new Map(); // a merged range's first cell key -> range, for the ranges whose first cell has a value
  for (const m of sh.merges) if (sh.cells.has(keyOf(m.s.r, m.s.c))) mergeTop.set(keyOf(m.s.r, m.s.c), m);
  let r1 = sh.minRow, r2 = sh.maxRow, c1 = sh.minCol, c2 = sh.maxCol;
  // with values repeated, a merged range whose first cell has a value reaches as far as it goes
  if (o.merged === 'repeat') for (const m of mergeTop.values()) { r2 = Math.max(r2, Math.min(m.e.r, SHEET_LIMITS.rows - 1)); c2 = Math.max(c2, Math.min(m.e.c, COLS - 1)); }
  // a range given: its rows and columns (whole columns 'A:D' or rows '3:10' as far as the values go)
  if (range) {
    if (range.r1 !== null) { r1 = range.r1; r2 = range.r2; }
    if (range.c1 !== null) { c1 = range.c1; c2 = range.c2; }
  }
  const leave = o.hidden === 'leave';
  const rowList = [], colList = [];
  for (let c = c1; c <= c2; c++) { if (sh.hiddenCols[c]) { if (leave) { k.hiddenColsOut++; continue; } k.hiddenCols++; } colList.push(c); }
  if (!colList.length) return { lines: [], info: { rows: 0, cols: 0, counts: k, preview: null, empty: true } };
  const gridRows = r2 - r1 + 1;
  const hiddenIn = [...sh.hiddenRows].filter((r) => r - 1 >= r1 && r - 1 <= r2).length;
  if ((gridRows - (leave ? hiddenIn : 0)) * colList.length > L.grid) return { error: { code: 'grid', rows: gridRows, cols: colList.length, limit: L.grid } };
  for (let r = r1; r <= r2; r++) { if (sh.hiddenRows.has(r + 1)) { if (leave) { k.hiddenRowsOut++; continue; } k.hiddenRows++; } rowList.push(r); }
  if (!rowList.length) return { lines: [], info: { rows: 0, cols: 0, counts: k, preview: null, empty: true } };
  const R = rowList.length, C = colList.length;
  const rowAt = new Map(rowList.map((r, i) => [r, i])), colAt = new Int32Array(COLS).fill(-1);
  colList.forEach((c, j) => { colAt[c] = j; });
  // the cells: each position holds a record (or null)
  const grid = new Array(R * C).fill(null);
  for (const [key, rec] of sh.cells) {
    const r = Math.floor(key / COLS), c = key - r * COLS;
    const i = rowAt.get(r), j = colAt[c];
    if (i === undefined || j < 0) continue;
    grid[i * C + j] = rec;
  }
  // merged ranges: in the first cell only (the others' values left out), or repeated (a cell's own value kept)
  const visit = tally({ merged: { limit: L.merged, code: 'merged' } });
  const done = new Uint8Array(R * C);
  const sorted = sh.merges.slice().sort((a, b) => a.s.r - b.s.r || a.s.c - b.s.c);
  for (const m of sorted) {
    if (m.e.r < r1 || m.s.r > r2 || m.e.c < c1 || m.s.c > c2) continue;
    k.merges++;
    const top = sh.cells.get(keyOf(m.s.r, m.s.c)) || null;
    for (let r = Math.max(m.s.r, r1); r <= Math.min(m.e.r, r2); r++) {
      const i = rowAt.get(r);
      if (i === undefined) continue;
      for (let c = Math.max(m.s.c, c1); c <= Math.min(m.e.c, c2); c++) {
        const j = colAt[c];
        if (j < 0) continue;
        visit.add('merged', 1);
        if (r === m.s.r && c === m.s.c) continue;
        const at = i * C + j;
        if (done[at]) continue;
        done[at] = 1;
        // a value of its own in a cell under the range (Excel does not show it) is left out either way
        if (grid[at]) { k.mergedLeft++; grid[at] = null; }
        if (o.merged === 'repeat' && top) { grid[at] = { ...top, copy: 1 }; k.filled++; }
      }
    }
  }
  // links on cells of the table that are empty: a table cell needs text, so those are not written (counted)
  for (const key of sh.links.keys()) {
    const r = Math.floor(key / COLS), c = key - r * COLS;
    const i = rowAt.get(r), j = colAt[c];
    if (i === undefined || j < 0) continue;
    if (!grid[i * C + j] && !done[i * C + j]) k.linksEmpty++; // (a cell inside a merged range shows the range's first cell)
  }
  // empty rows and columns inside the table left out (or kept)
  let keepRow = new Uint8Array(R).fill(1), keepCol = new Uint8Array(C).fill(1);
  if (o.trim === 'trim') {
    const rowHas = new Uint8Array(R), colHas = new Uint8Array(C);
    // a cell of text that is only spaces, tabs or line ends shows nothing in a table cell (GFM trims it): empty here too,
    // unless it has a link (its address is then shown)
    const shows = (rec) => !!rec && !(rec.x.t === 's' && /^[ \t\n\r]*$/.test(String(rec.x.v)) && !sh.links.has(rec.key) && !rec.flink);
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) if (shows(grid[i * C + j])) { rowHas[i] = 1; colHas[j] = 1; }
    keepRow = rowHas; keepCol = colHas;
    for (let i = 0; i < R; i++) if (!rowHas[i]) k.emptyRows++;
    for (let j = 0; j < C; j++) if (!colHas[j]) k.emptyCols++;
  }
  const rowsOut = [], colsOut = [];
  for (let i = 0; i < R; i++) if (keepRow[i]) rowsOut.push(i);
  for (let j = 0; j < C; j++) if (keepCol[j]) colsOut.push(j);
  if (!rowsOut.length || !colsOut.length) return { lines: [], info: { rows: 0, cols: 0, counts: k, preview: null, empty: true } };
  // what one cell becomes: its text, its pieces with marks, its link; counted (copies of a merged range's value are
  // counted once, at the range's first cell, except for what the table shows)
  const date1904 = book.date1904;
  const tc = { approx: 0, notDate: 0, subSecond: 0, formulaText: 0 };
  const header = o.header === 'first';
  const made = (rec, isHead) => {
    if (!rec) return { md: '', segs: [], link: null, kind: null, align: null };
    const x = rec.x, copy = !!rec.copy;
    tc.approx = tc.notDate = tc.subSecond = 0;
    const text = x.paste ? String(x.v) : fieldOf(x, o.values, date1904, tc);
    if (!copy) {
      k.approx += tc.approx; k.notDate += tc.notDate; k.subSecond += tc.subSecond;
      if (x.t === 'e') k.errors++;
      if (x.f) k.formulasIn++;
      const st = rec.s >= 0 ? xf[rec.s] : null;
      if (st) { if (st.fill) k.fills++; if (st.border) k.borders++; if (st.font) k.fonts++; }
      // (spaces and tabs at the ends are what a table cell trims; a no-break space stays, a line end becomes <br>)
      if (/^[ \t]|[ \t]$/.test(text)) k.spaces++;
    }
    const style = rec.s >= 0 ? xf[rec.s] || null : null;
    const font = style ? { b: style.b, i: style.i, s: style.s } : { b: false, i: false, s: false };
    let segs;
    const runsFit = rec.runs && rec.runs.map((g) => g.t).join('') === text;
    if (runsFit) segs = rec.runs.map((g) => ({ t: g.t, b: g.b === null || g.b === undefined ? font.b : g.b, i: g.i === null || g.i === undefined ? font.i : g.i, s: g.s === null || g.s === undefined ? font.s : g.s }));
    else segs = [{ t: text, b: font.b, i: font.i, s: font.s }];
    const marked = segs.some((g) => g.t && (g.b || g.i || g.s));
    if (isHead && marked && segs.every((g) => !g.t.trim() || g.b)) { segs = segs.map((g) => ({ ...g, b: false })); if (!copy) k.headerBold++; }
    if (o.styles === 'off') { if (segs.some((g) => g.t && (g.b || g.i || g.s)) && !copy) k.styleOff++; segs = segs.map((g) => ({ t: g.t, b: false, i: false, s: false })); }
    // the link: a cell's hyperlink, else its HYPERLINK formula's address
    const key = rec.key;
    let link = null;
    const cellLink = key !== undefined ? sh.links.get(key) : undefined;
    if (cellLink) link = cellLink;
    else if (rec.flink) {
      if (rec.flink.several && !copy) k.several++;
      if (rec.flink.address === null) { if (!copy) k.linksComputed++; }
      else link = rec.flink.address[0] === '#' ? { type: 'inside', address: rec.flink.address.slice(1) } : { type: linkType(rec.flink.address), address: rec.flink.address };
    }
    let dest = null, linkOut = null;
    if (link) {
      if (o.links === 'off') { if (!copy) k.linksOff++; }
      else if (link.type === 'inside') { if (!copy) k.linksInside++; }
      else if (link.type === 'other' || link.type === 'missing') { if (!copy) k.linksOther++; }
      else {
        const d = linkDestination(link.address);
        dest = d.dest; linkOut = link.address;
        if (!text.trim()) { const shownText = link.display || link.address; segs = [{ t: shownText, b: false, i: false, s: false }]; if (!copy) k.linksNoText++; }
        if (!copy) k.links++;
      }
    }
    // a cell of spaces, tabs and line ends alone (and no link to show) is an empty table cell, not a run of <br>
    if (!linkOut && /^[ \t\n\r]*$/.test(text)) segs = [];
    const r = cellMarkdown(segs, { link: dest });
    if (!copy) { k.styleDropped += r.dropped; if (r.styled) k.styled++; }
    return { md: r.md, segs: segs.filter((g) => g.t), link: linkOut, kind: typeOf(x), align: rec.align || (style && H_ALIGN[style.h]) || null };
  };
  const lines = [];
  const first = header ? rowsOut[0] : -1;
  const body = header ? rowsOut.slice(1) : rowsOut;
  // (a copy of a merged range's value keeps the first cell's key, so it takes that cell's link)
  const cellAt = (i, j) => grid[i * C + j];
  const headCells = header ? colsOut.map((j) => made(cellAt(first, j), true)) : colsOut.map((j) => ({ md: o.header === 'letters' ? colName(colList[j]) : '', segs: o.header === 'letters' ? [{ t: colName(colList[j]) }] : [], link: null }));
  // the rows under the header, told every STEP rows (the page counts them: a large table takes a while)
  const bodyCells = new Array(body.length);
  if (tell) tell(0, body.length);
  for (let n = 0; n < body.length; n++) {
    bodyCells[n] = colsOut.map((j) => made(cellAt(body[n], j), false));
    if (tell && (n + 1) % STEP === 0) tell(n + 1, body.length);
  }
  if (tell) tell(body.length, body.length);
  // alignment of each column
  const aligns = colsOut.map((_, j) => {
    if (o.align === 'left') return 'left';
    if (o.align === 'none') return 'none';
    const kinds = bodyCells.map((r) => r[j]).filter((c) => c.kind);
    if (!kinds.length) return 'none';
    if (o.align === 'numbers') { const right = kinds.every((c) => c.kind === 'num'); if (right) k.numbersRight++; return right ? 'right' : 'none'; }
    const votes = { left: 0, center: 0, right: 0 };
    for (const c of kinds) votes[c.align || GENERAL[c.kind]]++;
    return votes.left >= votes.right && votes.left >= votes.center ? 'left' : votes.right >= votes.center ? 'right' : 'center';
  });
  // (each line counted against the limit before it is made: a table past the limit stops there, not after it is whole)
  const tl = tableLines(headCells.map((c) => c.md), aligns, bodyCells.map((r) => r.map((c) => c.md)), { pretty: o.form === 'pretty', add: (n) => size.add('out', n) });
  for (const l of tl) lines.push(l);
  k.rows = body.length; k.cols = colsOut.length;
  const pv = (c) => ({ segs: c.segs.map((g) => ({ t: g.t.length > PREVIEW.chars ? g.t.slice(0, PREVIEW.chars) + '…' : g.t, b: !!g.b, i: !!g.i, s: !!g.s })), link: c.link });
  const preview = {
    header: headCells.slice(0, PREVIEW.cols).map(pv),
    rows: bodyCells.slice(0, PREVIEW.rows).map((r) => r.slice(0, PREVIEW.cols).map(pv)),
    cols: Math.min(PREVIEW.cols, colsOut.length),
    rowNumbers: body.slice(0, PREVIEW.rows).map((i) => rowList[i] + 1),
    colLetters: colsOut.slice(0, PREVIEW.cols).map((j) => colName(colList[j])),
  };
  return { lines, info: { rows: k.rows, cols: k.cols, counts: k, preview, aligns, first: header ? rowList[first] + 1 : null, from: `${colName(colList[colsOut[0]])}${rowList[rowsOut[0]] + 1}`, to: `${colName(colList[colsOut[colsOut.length - 1]])}${rowList[rowsOut[rowsOut.length - 1]] + 1}` } };
}

// ---------- what the page is told of a book ----------
// summaryOf(book) -> { kind, format, from, date1904, notes, noTabs, unclosed, sheets: [{ name, state, kind, error, empty,
// size: [rows, cols], counts }] }: what the page says and offers (the cells stay in the worker)
export function summaryOf(book) {
  return {
    kind: book.kind, format: book.format, from: book.from || null, date1904: book.date1904, notes: book.notes, noTabs: !!book.noTabs, unclosed: !!book.unclosed,
    sheets: book.sheets.map((s) => ({ name: s.name, state: s.state, kind: s.kind, error: s.error || null, empty: !!s.empty, // (where its values are, as a place: a count of rows and columns here could differ from the table written, which
    // leaves out empty rows and columns)
    used: s.cells && !s.empty ? `${colName(s.minCol)}${s.minRow + 1}:${colName(s.maxCol)}${s.maxRow + 1}` : '', counts: s.counts || null })),
  };
}

// ---------- the file name ----------
// <workbook>-<sheet>.md for one sheet, <workbook>.md for every sheet, table.md for a pasted table; made safe for file
// names (src/safe-out.js fileStem)
export const BOOK_EXT = /\.(xlsx|xlsm|xltx|xltm)$/i;
export function mdName(book, sheet) {
  if (!book) return 'table.md';
  const b = fileStem(book, { ext: BOOK_EXT, fallback: 'workbook', maxBytes: 100 });
  if (sheet === null || sheet === undefined) return `${b}.md`;
  return `${b}-${fileStem(String(sheet).replace(/[\\/]/g, '_'), { fallback: 'sheet', maxBytes: 100 })}.md`;
}
