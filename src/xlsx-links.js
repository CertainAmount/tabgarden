// Find External Links in Excel: where a workbook (.xlsx, .xlsm, .xltx, .xltm) points at other files. Read only: the
// file is never changed. No DOM here: the worker (src/xlsx-links-worker.js) and the Node tests (tests/xlsx-links.mjs)
// both use it.
//
// From ECMA-376 Part 1 (SpreadsheetML: 18.2 workbook, 18.3 worksheets, 18.5 tables, 18.10 pivot tables, 18.13
// connections, 18.14 external links, 18.17 formulas; DrawingML charts 21.2 and spreadsheet drawings 20.5) and Part 2
// (packages and relationships), with Microsoft's extension parts [MS-XLSX] for the x14 data validations, conditional
// formats, sparklines and form control properties. The ZIP and XML readers are the site's own (src/sheet-read/zip.js
// and xml.js: sizes and CRC checked, no document type declaration, no entity but the five predefined ones). Parts are
// read one after the other; a worksheet is read as a stream, never as a tree.
//
// Two ways of looking, so that a place this file does not know by name is still found: each kind of place is read by
// what the format says about it (the Reader's *Part functions), and then every value of every part (attributes and
// text, but for the parts and elements that hold what people typed: TEXT_ROOTS, TEXT_ELEMENTS, TEXT_ATTRS) is searched
// for a reference to a linked file. What the second finds and the first did not list is listed as kind part, with the
// part and the element it is in; so is an outside file a relationship names and nothing above used. Which place of the
// format is read, searched or not looked at: research/find-external-links-in-excel/places.csv.
//
//   findLinks(input, { limits, onProgress, onRows, rowsLeft }) -> { error } or the result below
//   refsIn(formula) -> [{ index } | { book, path }]   the references to other workbooks in a formula as stored
//   searchPackage(input, each) -> { unsearched }      the second way alone, over a whole package (src/xlsx-break.js)
//
// A row (one place that points at one file): { t: target id, kind, sheet, place, text, flags: [] }
//   kind  cell, name, validation, format, sparkline, chart, shape, control, object, table, pivot, connection, query,
//         hyperlink, picture (stored outside the workbook), consolidate (a source of Data > Consolidate), other (a formula
//         of another place in a worksheet), part (found by the search of every value, or an outside file a relationship
//         names)
// A target (one file or address the workbook names): { id, type: book | dde | ole | conn | file | unknown, target,
//   index (its number in the workbook's list of linked files), listed (in that list), uses }

import { ReadError, byteSource, openZip, entryChunks, entryBytes, entryHead, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, parseXml, textDecoderFor, unescapeX } from './sheet-read/xml.js';
import { tally } from './heavy.js';
import { linkKind } from './safe-out.js';

// The limits of one file. bytes: the file (set, not measured); entries: ZIP entries (the shared reader's); unpacked:
// all parts this page reads in one file together, counted before any is read. Measured in Node 24 on this Mac
// (research/find-external-links-in-excel/limits.csv): 450 MB of parts in 9.2 s of processor time, 327 MiB at most, and
// (before the changes of December 7, 2026) 1,056 MB in 19.9 s, 480 MiB;
// 2 GiB, the same as one sheet, is then about 40 s (not measured at that size). sheet: one worksheet part (the shared
// reader's); part: any other part, read whole; rows: places kept for the list of one run (the page gives what is left;
// places past it are counted, not kept: 1,048,576 places kept took 243 MiB more than 200,000, same file); text:
// characters of a formula kept in a row; formula: characters of one formula looked at (set, not measured).
export const LIMITS = {
  bytes: 2000000000,
  entries: ZIP_LIMITS.entries,
  unpacked: 2 * 1024 * 1024 * 1024,
  sheet: 2 * 1024 * 1024 * 1024,
  part: 64 * 1024 * 1024,
  rows: 200000,
  text: 255,
  formula: 65536,
};

export const KINDS = ['cell', 'name', 'validation', 'format', 'sparkline', 'chart', 'shape', 'control', 'object', 'table', 'pivot', 'connection', 'query', 'hyperlink', 'picture', 'consolidate', 'other', 'part'];

const REL = (t) => String(t || '').replace(/^.*\//, '');
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
const colOf = (ref) => { let c = 0, i = 0; for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; } return i > 0 && i <= 3 ? c - 1 : -1; };

// ---------- references in a formula ----------
// A formula as SpreadsheetML stores it names another workbook as [n] (n: its place in the workbook's list of linked
// files, from 1; [0] is the workbook itself), before a sheet name or before ! (a name of that workbook): [1]Sheet1!A1,
// '[1]My sheet'!A1, [1]!Total. Some writers put the file itself in its place: '[Book2.xlsx]Sheet1'!A1,
// 'C:\Reports\[Budget.xlsx]Annual'!C10 (Microsoft's own example), and a quoted name with a folder in it,
// 'C:\Reports\Budget.xlsx'!Total. Not references: text in double quotes ("[1]"), and the brackets of a table's columns
// (Table1[Amount], Table1[[#This Row],[Amount]], [@Amount]), which follow a name or open with # [ @.
// One pass over the characters: no backtracking, so a long formula costs its length.
const NAME_CH = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 92 || c === 63 || c >= 128;
// Where the piece of a formula that starts at f[i] ends (the place after it), or -1 when the formula ends before it does:
// text in double quotes ("" a quote inside), a quoted sheet ('' a quote inside), or brackets, nested: a table's columns,
// where ' keeps the next character as it is ('# '[ '] '') and " is a character of a column's name, or a workbook's number.
// Every reading of a formula here and in xlsx-break.js asks this (2026-12-23 review: each had its own rules, and some did
// not know the brackets: they took the ' of Table1['# Items] for a quoted sheet and passed over the rest, so a name still
// in use was taken out of a copy, and a HYPERLINK after it was not seen).
export function pieceEnd(f, i) {
  const n = f.length, c = f.charCodeAt(i++);
  if (c === 91) {
    for (let d = 1; i < n; i++) { const k = f.charCodeAt(i); if (k === 39) i++; else if (k === 91) d++; else if (k === 93 && --d === 0) return i + 1; }
    return -1;
  }
  for (; i < n; i++) if (f.charCodeAt(i) === c) { if (f.charCodeAt(i + 1) === c) i++; else return i + 1; }
  return -1;
}
export const STARTS = (c) => c === 34 || c === 39 || c === 91; // " ' [
function quotedRef(inner) {
  const a = inner.lastIndexOf('['); // (a folder can have brackets in its name; a workbook and a sheet cannot)
  if (a >= 0) {
    const b = inner.indexOf(']', a + 1);
    if (b > a) {
      const pre = inner.slice(0, a), book = inner.slice(a + 1, b);
      if (!pre && /^[0-9]+$/.test(book)) return { index: Number(book) };
      if (book) return { book, path: pre + book };
    }
    return null;
  }
  if (/[\\/]/.test(inner)) return { book: inner.replace(/^.*[\\/]/, ''), path: inner };
  return null;
}
export function refsIn(f) {
  const out = [];
  const n = f.length;
  let i = 0, afterName = false;
  while (i < n) {
    const c = f.charCodeAt(i);
    if (c === 34 || c === 39) { // "text": skipped; 'quoted name': a reference when ! follows
      const e = pieceEnd(f, i);
      if (e < 0) break;
      if (c === 39 && f.charCodeAt(e) === 33) { const r = quotedRef(f.slice(i + 1, e - 1).replace(/''/g, "'")); if (r) out.push(r); }
      i = e; afterName = false; continue;
    }
    if (c === 91) { // [
      const next = f.charCodeAt(i + 1);
      if (afterName || next === 35 || next === 91 || next === 64) { // a table's columns: skipped
        i = pieceEnd(f, i);
        if (i < 0) break;
        afterName = true; continue;
      }
      const close = f.indexOf(']', i + 1);
      if (close < 0) break; // no ] after here: no reference after here either
      const inner = f.slice(i + 1, close);
      let j = close + 1;
      while (j < n && NAME_CH(f.charCodeAt(j))) j++;
      // (a 3-D reference: [1]Sheet1:Sheet3!A1)
      if (f.charCodeAt(j) === 58 && j + 1 < n && NAME_CH(f.charCodeAt(j + 1))) { j++; while (j < n && NAME_CH(f.charCodeAt(j))) j++; }
      if (f.charCodeAt(j) === 33 && inner && inner.indexOf('[') < 0) {
        if (/^[0-9]+$/.test(inner)) out.push({ index: Number(inner) });
        else out.push({ book: inner, path: inner });
      }
      i = j; afterName = false; continue;
    }
    afterName = NAME_CH(c) || c === 93;
    i++;
  }
  return out;
}

// The addresses of the HYPERLINK functions of a cell formula: { path } when the first argument is one text in quotes,
// { start } when it is put together (start: the text it begins with, '' when it begins with something else). One pass.
// The same for another function of a text (fn, in capitals): xlsx-break.js asks it for INDIRECT.
const OTHER_BOOK = /\.(?:xl[a-z]{1,3}|ods|csv)'?!/i;
export function hyperlinkCalls(f, fn = 'HYPERLINK') {
  const out = [], n = f.length;
  const text = (i) => { // the text that starts at the quote f[i]: [text, the place after it]
    let s = '', from = i + 1, j = from;
    while (j < n) { if (f.charCodeAt(j) === 34) { if (f.charCodeAt(j + 1) !== 34) break; s += f.slice(from, j + 1); j += 2; from = j; } else j++; }
    return [s + f.slice(from, j), j + 1];
  };
  const space = (i) => { while (i < n && f.charCodeAt(i) <= 32) i++; return i; };
  let i = 0, word = -1;
  while (i < n) {
    const c = f.charCodeAt(i);
    if (STARTS(c)) { i = pieceEnd(f, i); if (i < 0) break; word = -1; continue; }
    if (NAME_CH(c)) { if (word < 0) word = i; i++; continue; }
    if (c === 40 && word >= 0 && i - word === fn.length && f.slice(word, i).toUpperCase() === fn) {
      let j = space(i + 1);
      if (f.charCodeAt(j) === 34) {
        const [s, e] = text(j);
        j = space(e);
        const k = f.charCodeAt(j);
        out.push(k === 44 || k === 41 || k !== k ? { path: s } : { start: s });
        i = e; word = -1; continue;
      }
      out.push({ start: '' });
    }
    word = -1; i++;
  }
  return out;
}

// What a connection string reads (ECMA-376 Part 1, 18.13.3 dbPr connection, 18.13.8 olapPr localConnection; the keys are
// those of OLE DB and ODBC): { files, unsure }, the values of its file keys, those inside its Extended Properties
// included. A value alone does not always say what it is: data\csv is a folder to the text driver and an instance to SQL
// Server. So the provider, the driver and the Extended Properties (text, Excel 12.0, …) are asked first, then the form of
// the value (a drive, \\, a scheme://, an ending, ..\, |DataDirectory|, three names or more: a file; tcp:, a port,
// (localdb): a server). A value none of these tells is in unsure, and the list says so; it is not dropped as a server.
// A name without a \ or / is a server's or a data source's (SQL01), but for a driver that reads files.
const FILE_KEYS = /^(?:data source|datasource|dbq|file name|filedsn|attachdbfilename|sourcedb|database|defaultdir)$/;
const FILE_END = /\.(?:accd[abe]|md[abe]|xls[xmb]?|xl[ts][xm]?|csv|txt|tab|asc|prn|dbf|db3?|sqlite3?|cub|dsn|udl|odc|ods|xml|json|parquet|mdf)$/i;
const FILE_START = /^(?:[a-z]:[\\/]|\\\\|[a-z][a-z0-9+.-]*:\/\/|\/(?!\/)|\.\.[\\/]|\|[^|]+\||%[^%]+%)/i;
const EITHER_KEYS = /^(?:data source|datasource|dbq|database)$/;
const SERVER_FORM = /^(?:(?:tcp|np|lpc|admin):|\\\\[^\\]+\\pipe\\|\(local|(?:\/\/)?[^\\/:]+:\d+(?:\/|$)|[^\\/,]+(?:\\[^\\/,]+)?,\s*\d{2,5}$)/i;
const FILE_PROVIDER = /^(?:microsoft\.(?:ace|jet)\.oledb|vfpoledb)/i;
const SERVER_PROVIDER = /^(?:sqloledb|sqlncli|msoledbsql|msolap|msdaora|oraoledb|ibmdadb2|db2oledb)/i;
const FILE_DRIVER = /\*\.|\b(?:text|access|excel|dbase|paradox|foxpro|sqlite)/i;
const SERVER_DRIVER = /sql server|native client|oracle|mysql|mariadb|postgres|db2|informix|sybase|teradata|snowflake/i;
const FILE_DSN = /^(?:text files|excel files|ms access database|dbase files|paradox files|visual foxpro)/i; // (names Windows gives)
const FILE_FORMAT = /^(?:text|excel|dbase|paradox|foxpro|lotus|html)\b/i;
export function connectionSources(str, { local = false, deep = true } = {}) {
  const s = String(str || ''), n = s.length, pairs = [], files = [], unsure = [];
  let i = 0, eq = -1, brace = -1;
  while (i < n) {
    if (eq < i) eq = s.indexOf('=', i);
    const semi = s.indexOf(';', i);
    if (eq < 0) break;
    if (semi >= 0 && semi < eq) { i = semi + 1; continue; }
    const key = s.slice(i, eq).trim().toLowerCase();
    let j = eq + 1;
    while (j < n && s[j] === ' ') j++;
    let v = '';
    const q = s[j];
    if (q === '{' && brace <= j) { brace = s.indexOf('}', j); if (brace < 0) brace = n; }
    if (q === '{' && brace < n) { v = s.slice(j + 1, brace); j = s.indexOf(';', brace); if (j < 0) j = n; } // {ODBC's own quotes}
    else if (q === '"' || q === "'") {
      let from = ++j;
      while (j < n) { if (s[j] === q) { if (s[j + 1] !== q) break; v += s.slice(from, j + 1); j += 2; from = j; } else j++; }
      v += s.slice(from, j); j = s.indexOf(';', j); if (j < 0) j = n;
    } else { let e = s.indexOf(';', j); if (e < 0) e = n; v = s.slice(j, e); j = e; }
    pairs.push([key, v.trim()]); i = j + 1;
  }
  // what the provider, the driver and the format named in it read: 'file', 'server' or '' (not told)
  let provider = '', driver = '', format = '', server = false;
  for (const [key, v] of pairs) {
    if (key === 'provider') provider = FILE_PROVIDER.test(v) ? 'file' : SERVER_PROVIDER.test(v) ? 'server' : '';
    else if (key === 'driver') driver = FILE_DRIVER.test(v) ? 'file' : SERVER_DRIVER.test(v) ? 'server' : driver;
    else if (key === 'dsn') driver = driver || (FILE_DSN.test(v) ? 'file' : '');
    else if (key === 'driverid') driver = 'file'; // (a key of the Access, Excel, dBASE and text drivers)
    else if (key === 'extended properties' && FILE_FORMAT.test(v)) format = 'file';
    if (v && (key === 'server' || key === 'data source' || key === 'datasource')) server = true;
  }
  const kindOf = (key, v) => {
    const told = local ? 'file' : /^data ?source$/.test(key) ? provider || format || driver : driver || format || provider;
    if (!EITHER_KEYS.test(key)) return told === 'file' || /[\\/]/.test(v) || FILE_END.test(v) ? 'file' : '';
    if (told !== 'file' && SERVER_FORM.test(v)) return '';
    if (told === 'file' || FILE_END.test(v) || FILE_START.test(v)) return 'file';
    if (told === 'server' || !/[\\/]/.test(v) || (key === 'database' && server)) return '';
    if (/[\\/]$/.test(v) || v.split(/[\\/]+/).filter(Boolean).length > 2 || (key === 'dbq' && v.indexOf('\\') >= 0)) return 'file';
    return 'unsure';
  };
  let dir = null, dbq = false;
  for (const [key, v] of pairs) {
    if (key === 'extended properties') { if (deep && v.indexOf('=') >= 0) { const x = connectionSources(v, { deep: false }); for (const f of x.files) files.push(f); for (const u of x.unsure) unsure.push(u); } continue; }
    if (!v || v[0] === '$' || !FILE_KEYS.test(key)) continue;
    const kind = kindOf(key, v);
    if (!kind) continue;
    if (key === 'defaultdir') { dir = v; continue; }
    if (key === 'dbq') dbq = true;
    (kind === 'file' ? files : unsure).push(v);
  }
  if (dir && !dbq && !files.length && !unsure.length) files.push(dir);
  const sure = new Set(files);
  return { files: [...sure], unsure: [...new Set(unsure)].filter((v) => !sure.has(v)) };
}
export const filesInConnection = (str) => connectionSources(str).files;

// A web address written without http:// (www.example.com, www.example.com/a.xlsx): www. and a host of two names or more,
// the last not a number. www.xlsx and www.report.xlsx are file names: one name only, or the ending of a document.
const WWW_HOST = /^www\.(?:[^\s.\\/:?#]+\.)+[^\s.\\/:?#\d][^\s.\\/:?#]*(?::\d+)?(?=[/?#]|$)/i;
const DOC_END = /\.(?:do[ct][xm]?|pp[ts][xm]?|pdf|rtf|html?|msg|eml|zip|png|jpe?g|gif)$/i;
export function bareWeb(t, more = false) { // more: other text follows, so the host must be over already
  const m = WWW_HOST.exec(t);
  return !!m && (m[0].length < t.length || (!more && !FILE_END.test(t) && !DOC_END.test(t)));
}

// ---------- every value of a part, searched for a reference ----------
// Where a [1] is what someone typed, or belongs to another file's own list, and never this workbook's reference: whole
// parts by their root element (shared text, comments, styles, a theme, the calculation chain, the values a pivot cache
// keeps, the document's properties; an externalLink part, whose names are the other workbook's own), elements, and
// attributes. Everything else is searched, also in parts and elements this file has never heard of.
const TEXT_ROOTS = new Set(['sst', 'comments', 'ThreadedComments', 'personList', 'styleSheet', 'theme', 'externalLink', 'calcChain', 'pivotCacheRecords', 'Properties', 'coreProperties', 'Types', 'Relationships', 'DataMashup']);
const TEXT_ELEMENTS = new Set(['t', 'v', 'pt', 'delText', 'author', 'separator', 'formatCode', 'oddHeader', 'oddFooter', 'evenHeader', 'evenFooter', 'firstHeader', 'firstFooter']);
const TEXT_ATTRS = new Set(['name', 'displayName', 'uniqueName', 'uniqueParent', 'caption', 'cap', 'c', 'u', 'v', 'title', 'descr', 'tooltip', 'display', 'prompt', 'promptTitle', 'error', 'errorTitle', 'comment', 'description', 'help', 'statusBar', 'customMenu', 'alt', 'altText', 'altTextSummary', 'string', 'formatCode', 'totalsRowLabel', 'command']);
// (a source's name is a reference, though the attribute is called name; the values a filter or a scenario keeps are text)
const NAMED_SOURCE = new Set(['worksheetSource', 'rangeSet', 'dataRef', 'rangePr']);
const VALUE_HOLDER = new Set(['filter', 'customFilter', 'inputCells', 'sheetName']);
// (the words a rule of the kinds «contains», «begins with» looks for: cfRule text, 18.3.1.10)
const RULE_TEXT = (el, at) => el === 'cfRule' && at === 'text';
// a cheap look first: a value can only hold a reference when one of these is in the part as written
const MAY_REFER = /\[[0-9]|\.[A-Za-z]{2,5}\]|&#/;
const loc = (n) => { const i = n.indexOf(':'); return i < 0 ? n : n.slice(i + 1); };

// An XmlTokenizer handler: gives each(value, 'element' or 'element@attribute') for every value searched
class ValueSearch {
  constructor(each) { this.each = each; this.names = []; this.texts = []; this.root = null; this.stop = false; }
  open(n, a) {
    if (this.root === null) { this.root = n; if (TEXT_ROOTS.has(n)) this.stop = true; }
    this.names.push(n); this.texts.push('');
    if (this.stop) return;
    for (const k in a) {
      const v = a[k];
      if (v.indexOf('[') < 0) continue;
      const l = loc(k);
      if (TEXT_ATTRS.has(l) && !(l === 'name' && NAMED_SOURCE.has(n))) continue;
      if ((l === 'val' && VALUE_HOLDER.has(n)) || RULE_TEXT(n, l)) continue;
      this.each(v, `${n}@${l}`);
    }
  }
  close(n) { this.names.pop(); const t = this.texts.pop(); if (t && t.indexOf('[') >= 0 && !this.stop) this.each(t, n); }
  text(t) { const i = this.names.length - 1; if (i >= 0 && !TEXT_ELEMENTS.has(this.names[i]) && (this.texts[i] || /\S/.test(t))) this.texts[i] += t; }
}

// One XML part, as a stream: read once for the cheap look, and tokenized only when that finds something
async function searchXml(src, e, max, each, limits, onBytes) {
  let dec = null, head = '', root = null, hit = false, tail = '';
  for await (const chunk of entryChunks(src, e, max, limits)) {
    if (!dec) dec = textDecoderFor(chunk);
    const s = dec.decode(chunk, { stream: true });
    if (onBytes) onBytes(chunk.length);
    if (root === null) {
      head += s;
      const m = rootOf(head);
      if (m) { root = m; head = ''; if (TEXT_ROOTS.has(root)) return; } else if (head.length > 1 << 17) throw new ReadError('damaged', 'no root element');
    }
    if (MAY_REFER.test(tail + s)) { hit = true; break; }
    tail = s.slice(-16);
  }
  if (!dec) return;
  if (root === null && !hit) throw new ReadError('damaged', 'no root element');
  if (!hit) return;
  const h = new ValueSearch(each), tok = new XmlTokenizer(h);
  dec = null;
  for await (const chunk of entryChunks(src, e, max, limits)) {
    if (!dec) dec = textDecoderFor(chunk);
    tok.feed(dec.decode(chunk, { stream: true }));
    if (onBytes) onBytes(chunk.length);
    if (h.stop) return;
  }
  tok.feed(dec.decode());
  tok.end();
}
// the local name of the first element of a text, null when it is not there yet
function rootOf(s) {
  let i = 0;
  for (;;) {
    i = s.indexOf('<', i);
    if (i < 0) return null;
    const end = s.startsWith('<?', i) ? '?>' : s.startsWith('<!--', i) ? '-->' : null;
    if (end) { const j = s.indexOf(end, i + 2); if (j < 0) return null; i = j + end.length; continue; }
    let j = i + 1;
    while (j < s.length && !/[\s/>]/.test(s[j])) j++;
    return j < s.length ? loc(s.slice(i + 1, j)) : null;
  }
}

// An older VML drawing: often not well-formed XML (a <br> that is not closed), so it is gone through tag by tag, never
// refused. Gives each(value, 'element' or 'element@attribute', shape) for the values outside a text box; shape: the
// number Excel gives the shape and the ClientData type, for the place. One pass.
const BOX = new Set(['div', 'font', 'span', 'br', 'p', 'b', 'i', 'u', 's', 'a', 'td', 'tr', 'table', 'strong', 'em', 'sub', 'sup', 'textbox', 'title']);
const looseText = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});/g, (m, e) => {
  if (e[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
  const c = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
}));
export function searchVml(t, each) {
  const n = t.length, shape = { id: '', type: '' };
  let pos = 0, name = '', plain = false;
  const value = (v, at) => { const x = looseText(v); if (x.indexOf('[') >= 0) each(x, at, shape); };
  const attrsAt = (tag, el) => {
    for (let i = tag.indexOf('='); i >= 0; i = tag.indexOf('=', i)) {
      let k = i - 1, j = i + 1;
      while (k >= 0 && tag.charCodeAt(k) <= 32) k--;
      const e = k + 1;
      while (k >= 0 && /[\w:.-]/.test(tag[k])) k--;
      while (j < tag.length && tag.charCodeAt(j) <= 32) j++;
      const q = tag[j];
      if (q !== '"' && q !== "'") { i = j > i ? j : i + 1; continue; }
      const c = tag.indexOf(q, j + 1);
      if (c < 0) return;
      const a = loc(tag.slice(k + 1, e)), v = tag.slice(j + 1, c);
      if (a === 'id' && /_s[0-9]+$/.test(v)) shape.id = v.replace(/^.*_s/, '');
      else if (a === 'ObjectType') shape.type = v;
      else if (!TEXT_ATTRS.has(a)) value(v, `${el}@${a}`);
      i = c + 1;
    }
  };
  for (;;) {
    const lt = t.indexOf('<', pos), end = lt < 0 ? n : lt;
    if (end > pos && name && !BOX.has(name.toLowerCase())) value(t.slice(pos, end), name);
    if (lt < 0) return;
    if (t.startsWith('<!--', lt)) { const e = t.indexOf('-->', lt + 4); if (e < 0) return; pos = e + 3; continue; }
    if (t.startsWith('<![CDATA[', lt)) { const e = t.indexOf(']]>', lt + 9); if (e < 0) return; if (name) value(t.slice(lt + 9, e).replace(/&/g, '&amp;'), name); pos = e + 3; continue; }
    // the end of the tag, a > inside a quoted value passed over (a quote that never closes: from then on the next >)
    let e = -1;
    if (!plain) { let q = 0, j = lt + 1; for (; j < n; j++) { const c = t.charCodeAt(j); if (q) { if (c === q) q = 0; } else if (c === 34 || c === 39) q = c; else if (c === 62) { e = j; break; } } if (e < 0) plain = true; }
    if (e < 0) e = t.indexOf('>', lt);
    if (e < 0) return;
    const tag = t.slice(lt + 1, e);
    pos = e + 1;
    if (tag[0] === '/' || tag[0] === '!' || tag[0] === '?') { name = ''; continue; }
    let k = 0;
    while (k < tag.length && !/[\s/]/.test(tag[k])) k++;
    name = loc(tag.slice(0, k));
    if (/^(?:shape|rect|oval|line|roundrect|group|image)$/.test(name)) { shape.id = ''; shape.type = ''; }
    attrsAt(tag.slice(k), name);
    if (tag[tag.length - 1] === '/') name = '';
  }
}

// A binary part (the saved state of an ActiveX control): the texts in it that have the form of a reference to a linked
// file, in one-byte or two-byte (UTF-16) letters
const BIN_REF = /'?\[[0-9]{1,5}\][^\u0000-\u001f[\]!]{0,64}!/g;
function searchBin(b, each) {
  let s = '';
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
  for (const t of new Set([...(s.match(BIN_REF) || []), ...(s.replace(/\u0000/g, '').match(BIN_REF) || [])])) each(t, 'binary');
}

// Parts not searched, and why no reference of this workbook is lost: pictures and sound; workbooks and documents kept
// inside (their [n] are of their own lists); VBA (its code is not read, and the page says so); the Data Model; printer
// settings; the package's own lists; data other programs keep in it (customXml) and the document's properties
const NOT_SEARCHED = /(^|\/)(media|embeddings|printersettings|model|_rels)\/|^(docprops|customxml)\/|vbaproject[^/]{0,40}\.bin$|^\[content_types\]\.xml$|\.(png|jpe?g|gif|emf|wmf|tiff?|bmp|svg|ico|wdp|wav|mp3|mp4|m4a|avi|mov|wmv|rels)$|\/$/i;
const isVml = (p) => /\.vml$|vmldrawing[^/]{0,40}$/i.test(p);
// (an XML part is a stream, up to the limit of a worksheet; the others are held whole, up to that of a part)
async function searchPart(src, e, L, each, limits, onBytes = null) {
  if (isVml(e.name)) { const b = await entryBytes(src, e, L.part, limits); if (onBytes) onBytes(b.length); if (b.length) searchVml(textDecoderFor(b).decode(b), each); return; }
  if (!e.usize) return;
  const h = await entryHead(src, e, 64, L.sheet, limits);
  if (/^[\ufffd\s]*</.test(textDecoderFor(h).decode(h))) return searchXml(src, e, L.sheet, each, limits, onBytes);
  const b = await entryBytes(src, e, L.part, limits); if (onBytes) onBytes(b.length);
  searchBin(b, each);
}
// The whole package: each(part, value, at) for every value that has a [ in it; the parts that could not be searched
// (damaged, or over the limits) come back by name. It uses nothing of the Reader below: src/xlsx-break.js asks it whether
// a number is still used anywhere before a linked file is taken out of the list.
export async function searchPackage(input, each, { limits = LIMITS, onProgress = null } = {}) {
  const L = { ...LIMITS, ...limits }, zl = { ...ZIP_LIMITS, entries: L.entries }, src = byteSource(input), zip = await openZip(src, zl), unsearched = [];
  const list = [...zip.entries.values()].filter((e) => !NOT_SEARCHED.test(e.name));
  const total = list.reduce((a, e) => a + e.usize, 0);
  let part = 0, before = 0, seen = 0, told = 0;
  const say = (done) => { if (onProgress) onProgress({ what: 'part', part, parts: list.length, name: '', done: Math.min(done, total), total }); };
  for (const e of list) {
    part++; seen = 0;
    say(before);
    try {
      await searchPart(src, e, L, (v, at) => each(e.name, v, at), zl, (k) => { seen += k; if (before + seen - told > 1 << 20) { told = before + seen; say(before + Math.min(seen, e.usize)); } });
    } catch (err) { if (!(err instanceof ReadError)) throw err; unsearched.push(e.name); }
    before += e.usize; told = before;
  }
  say(total);
  return { unsearched };
}
// the numbers of linked files a value names ([0], the workbook itself, left out)
export const numbersIn = (v) => refsIn(v).filter((r) => r.index > 0).map((r) => r.index);

// ---------- the reading ----------
export async function findLinks(input, { limits = LIMITS, onProgress = null, onRows = null, rowsLeft = limits.rows } = {}) {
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
  const r = new Reader(src, L, onProgress, onRows, rowsLeft);
  if (typeof input.name === 'string') r.fileName = input.name;
  try {
    await r.run();
  } catch (e) {
    if (e && e.name === 'LimitError') return { error: { code: e.code, limit: e.info.limit, got: e.info.got } };
    if (e instanceof ReadError) {
      if (e.code === 'too-big' && /entries in the ZIP/.test(e.why)) return { error: { code: 'entries', limit: L.entries } };
      if (e.code === 'too-big' && e.why === 'sheet') return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && e.why === 'part') return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'too-big' && e.why === 'sheets') return { error: { code: 'sheets', limit: 4096 } };
      if (e.code === 'unsupported' && e.why === 'xlsb') return { error: { code: 'xlsb' } };
      if (e.code === 'unsupported' && e.why === 'ods') return { error: { code: 'ods' } };
      if (e.code === 'not-a-spreadsheet') return { error: { code: e.why === 'docx' ? 'docx' : 'no-workbook', detail: e.why } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      return { error: { code: 'damaged', detail: e.why } };
    }
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
  return r.result();
}

// A compound file: a workbook protected with a password to open (its package is encrypted in an EncryptionInfo and
// EncryptedPackage stream, [MS-OFFCRYPTO] 2.3.4), an .xls of Excel 97 to 2003, or another kind of compound file.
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

// What the reader counts in one file (the page says each: src/xlsx-links-sheet.js NOTES and the summary line).
// rows: places found (kept or not); over: places past the list's limit, counted only; broken: [n] not in the list of
// linked files; web: hyperlinks to web, mail and other addresses; missingParts: parts named but not in the file; cut:
// formulas cut in the list; longFormulas: formulas looked at only in part; hiddenNames: hidden names with a link;
// unreadSheets: sheets the workbook lists whose part it does not point at, or points at with a relationship of a kind
// this reader does not know (not looked at); noAddress: linked files of
// the list whose part does not say where the file is; unsearched: parts that could not be searched for a reference
// (damaged, or over the limits; the result names them); built: HYPERLINK formulas whose address is put together, so not
// known; servers: data connections that name no file or address; queries: data connections of Power Query queries;
// unsure: data connections whose source may be a file or a server (listed, with target.unsure);
// indirect: formulas with INDIRECT whose text is put together, or names another workbook.
export const newCounts = () => ({ rows: 0, over: 0, broken: 0, web: 0, missingParts: 0, cut: 0, longFormulas: 0, hiddenNames: 0, unreadSheets: 0, noAddress: 0, unsearched: 0, built: 0, servers: 0, queries: 0, indirect: 0, unsure: 0 });
// What the file holds that is not looked at: VBA, a Data Model, Power Query queries.
export const newPresent = () => ({ macros: false, model: false, query: false });

class Reader {
  constructor(src, L, onProgress, onRows, rowsLeft) {
    this.src = src; this.L = L; this.onProgress = onProgress; this.onRows = onRows;
    this.keep = Math.max(0, rowsLeft);
    this.targets = []; this.byKey = new Map(); this.links = []; // links[n - 1]: the target id of [n]
    this.rows = []; this.batch = [];
    this.changed = new Set(); // ids of targets new or changed since the last batch (a batch carries only those)
    this.linkIndex = null; // the listed workbooks by address and by file name, made once the link parts are read
    this.counts = newCounts();
    this.present = newPresent();
    this.notes = [];
    this.sheets = [];
    this.relCache = new Map();
    this.done = 0; this.total = 0; this.part = 0; this.parts = 0;
    this.totals = tally({ unpacked: { limit: L.unpacked, code: 'unpacked' } });
    this.fileName = '';
    this.unsearched = []; // names of the parts that could not be searched
    this.known = new Set(); // the texts of the part being read that its own reading has looked at (not cell formulas)
    this.usedRels = new Set(); // relationships to outside files that a place above used
    this.pivotSources = []; this.pivotNames = new Set();
  }
  // the relationship an element names; one to an outside file is marked as used (what is left is listed at the end)
  rel(part, rels, a) { return this.relById(part, rels, idOf(a)); }
  relById(part, rels, id) { const r = rels.byId.get(id); if (r && r.external) this.usedRels.add(part + '\u0000' + id); return r; }

  // ---------- parts ----------
  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) || null : null; }
  async whole(path, count = true) {
    const e = this.entry(path);
    if (!e) return null;
    if (e.usize > this.L.part) throw new ReadError('too-big', 'part');
    const b = await entryBytes(this.src, e, this.L.part, { ...ZIP_LIMITS, entries: this.L.entries });
    if (count) this.step(e.usize);
    return b;
  }
  async rels(part) {
    if (this.relCache.has(part)) return this.relCache.get(part);
    const out = [];
    const re = this.entry(relsOf(part));
    if (re) this.totals.add('unpacked', re.usize, { part: relsOf(part) });
    const b = await this.whole(relsOf(part), false);
    if (b) parseXml(b, { open: (n, a) => { if (n === 'Relationship') out.push({ id: a.Id, type: REL(a.Type), external: a.TargetMode === 'External', target: a.Target || '', path: a.TargetMode === 'External' ? null : partPath(part, a.Target) }); }, close() {}, text() {} });
    const map = new Map(out.map((r) => [r.id, r]));
    const v = { list: out, byId: map };
    this.relCache.set(part, v);
    return v;
  }
  step(n) {
    this.done += n;
    // (said once every part to read is known, so the total does not change while it is counted)
    if (this.onProgress && this.planned) this.onProgress({ what: 'part', part: this.part, parts: this.parts, name: this.partName, done: Math.min(this.done, this.total), total: this.total });
  }
  begin(path) { this.part++; this.partName = path; this.known = new Set(); }

  // ---------- targets and rows ----------
  targetFor(type, target, extra) {
    const key = type + '\u0000' + target;
    let t = this.byKey.get(key);
    if (!t) { t = { id: this.targets.length, type, target, listed: false, uses: 0, ...extra }; this.targets.push(t); this.byKey.set(key, t); this.changed.add(t.id); }
    return t;
  }
  // the target of a reference found in a formula
  resolve(ref) {
    if (ref.index !== undefined) {
      if (ref.index === 0) return null; // this workbook
      const id = this.links[ref.index - 1];
      if (id !== undefined) return this.targets[id];
      this.counts.broken++;
      return this.targetFor('unknown', `[${ref.index}]`, { index: ref.index });
    }
    const p = ref.path;
    // a path or a file name written in the formula: the linked file with that address, or with that file name (the
    // first in the list of each, as the list is in order; looked up in a map made once, not by going through the list)
    if (!this.linkIndex) {
      const full = new Map(), base = new Map();
      for (const id of this.links) {
        const t = this.targets[id];
        if (!t || t.type !== 'book') continue;
        if (!full.has(t.target)) full.set(t.target, t);
        const b = t.target.replace(/^.*[\\/]/, '');
        if (!base.has(b)) base.set(b, t);
      }
      this.linkIndex = { full, base };
    }
    const hit = this.linkIndex.full.get(p) || (!/[\\/]/.test(p) && this.linkIndex.base.get(p));
    if (hit) return hit;
    return this.targetFor('book', p);
  }
  add(t, kind, sheet, place, text, flags = []) {
    t.uses++;
    this.changed.add(t.id);
    this.counts.rows++;
    if (this.keep <= 0) { this.counts.over++; return; }
    this.keep--;
    let s = text == null ? '' : String(text);
    if (s.length > this.L.text) {
      let k = this.L.text; const c = s.charCodeAt(k - 1); if (c >= 0xd800 && c <= 0xdbff) k--;
      s = s.slice(0, k); flags = [...flags, 'cut']; this.counts.cut++;
    }
    const row = { t: t.id, kind, sheet, place, text: s, flags };
    if (this.onRows) { this.batch.push(row); if (this.batch.length >= 1000) this.flush(); } else this.rows.push(row);
  }
  flush() { if (this.onRows && this.batch.length) { this.onRows(this.batch, this.snapshot()); this.batch = []; } }
  // the targets new or changed since the last batch, as copies (the page keeps them by id): each batch costs what it
  // changed, not every target again
  snapshot() { const out = []; for (const id of this.changed) out.push({ ...this.targets[id] }); this.changed.clear(); return out; }
  // the rows of one formula: one per file it names (a file named twice in it gives one row)
  formula(text, kind, sheet, place, flags) {
    if (!text) return;
    if (kind !== 'cell') this.known.add(text);
    let f = text;
    if (f.length > this.L.formula) { f = f.slice(0, this.L.formula); this.counts.longFormulas++; }
    this.indirect([f]);
    if (f.indexOf('[') < 0 && f.indexOf("'") < 0) return;
    const seen = new Set();
    for (const r of refsIn(f)) {
      const t = this.resolve(r);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      this.add(t, kind, sheet, place, text, flags);
    }
  }
  // a place whose INDIRECT takes a text put together from cells or texts, or one that names another workbook: what it
  // reads is not known from the file (counted, once for the place); a text that names a place of this workbook is not
  // (a name of another workbook has no brackets: Book.xlsx!Total)
  indirect(list) {
    for (const f of list) if (f && /indirect\(/i.test(f)) {
      if (hyperlinkCalls(f, 'INDIRECT').some((c) => c.path === undefined || OTHER_BOOK.test(c.path) || refsIn(c.path).some((r) => r.index !== 0))) { this.counts.indirect++; return; }
    }
  }
  // a hyperlink's address: a file (one row), or a web, mail or other address (counted); # and a place: this workbook
  hyperlink(target, sheet, place, text, flags = []) {
    if (target[0] === '#') return;
    const k = linkKind(target);
    if (!flags.includes('here') && (k === 'web' || k === 'unsafe' || bareWeb(target))) this.counts.web++; // (A1:B2 is no scheme)
    else this.add(this.targetFor('file', target), 'hyperlink', sheet, place, text, flags);
  }
  // the HYPERLINK functions of a cell formula or a defined name: an address written in it as one text is read; one put together from
  // cells or texts is not known before Excel works it out (counted; its first text can still say web, or this workbook)
  hyperlinkFormula(f, sheet, place) {
    if (f.length > this.L.formula) f = f.slice(0, this.L.formula); // (counted by formula())
    for (const c of hyperlinkCalls(f)) {
      if (c.path === undefined) {
        if (c.start[0] === '#') continue;
        const k = /^[a-z][a-z0-9+.-]+:/i.test(c.start) ? linkKind(c.start) : '';
        if (k === 'web' || k === 'unsafe' || bareWeb(c.start, true)) this.counts.web++; else this.counts.built++;
        continue;
      }
      // ([Book.xlsx]Sheet1!A1, with or without a folder, is the form for a place in another workbook)
      // (any other text is a file or a folder beside the workbook, also without a \ or an ending: "subfolder"; only one that
      // starts with # is a place in this workbook)
      const m = /^\[([^\]]+)\]/.exec(c.path), hash = c.path.indexOf('#');
      const t = m ? m[1] : hash > 0 && linkKind(c.path) !== 'web' ? c.path.slice(0, hash) : c.path;
      if (!t.trim()) continue;
      this.hyperlink(t, sheet, place, f, ['function', ...(m ? (this.fileName && t.toLowerCase() === this.fileName.toLowerCase() ? ['self'] : []) : hash < 0 && this.isHere(t) ? ['here'] : [])]);
    }
  }
  // whether a text is written as a place of this workbook: a sheet of it and !, a cell or a range, or one of its names
  isHere(t) {
    if (!this.here) this.here = { sheets: new Set(this.sheets.map((x) => x.name.toLowerCase())), names: new Set((this.names || []).map((x) => x.name.toLowerCase())) };
    const at = t.lastIndexOf('!');
    if (at > 0) { const q = t.slice(0, at); return this.here.sheets.has((q[0] === "'" && q[q.length - 1] === "'" ? q.slice(1, -1).replace(/''/g, "'") : q).toLowerCase()); }
    const cells = t.split(':');
    return this.here.names.has(t.toLowerCase()) || (cells.length < 3 && cells.every((c) => { const m = /^\$?([a-z]{1,3})\$?([1-9][0-9]{0,6})$/i.exec(c); return !!m && (m[1].length < 3 || m[1].toLowerCase() <= 'xfd') && Number(m[2]) <= 1048576; }));
  }
  // a value the search of every value found, not looked at by name above: a reference to a listed file by its number, or
  // to a file written in it with its extension
  found(value, at, sheet, place) {
    if (this.known.has(value)) return;
    const seen = new Set();
    let f = value;
    if (f.length > this.L.formula) { f = f.slice(0, this.L.formula); this.counts.longFormulas++; }
    for (const r of refsIn(f)) {
      if (r.index === undefined && !/\.[A-Za-z]{2,5}$/.test(r.book)) continue;
      const t = this.resolve(r);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      this.add(t, 'part', sheet, `${place} (${at})`, value, []);
    }
  }
  // a part this reader does not refuse the file for: one it cannot read is named, and the rest is read
  async soft(p, work) {
    const before = this.done;
    try { await work(); } catch (e) {
      if (!(e instanceof ReadError)) throw e;
      this.counts.unsearched++; this.unsearched.push(p.path);
    }
    const left = p.size - (this.done - before);
    if (left > 0) this.step(left);
  }

  // ---------- the order of the work ----------
  async run() {
    this.zip = await openZip(this.src, { ...ZIP_LIMITS, entries: this.L.entries });
    const has = (n) => this.zip.entries.has(n.toLowerCase());
    if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
    if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
    const root = await this.rels('');
    const main = root.list.find((r) => r.type === 'officeDocument' && r.path);
    const wbPath = main && this.entry(main.path) ? main.path : has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
    if (!wbPath) throw new ReadError('not-a-spreadsheet', 'no workbook part');
    this.wbPath = wbPath;
    this.format = 'xlsx';
    const ct = await this.whole('[Content_Types].xml', false);
    if (ct) parseXml(ct, { open: (n, a) => { if (n === 'Override' && a.PartName && a.PartName.replace(/^\//, '').toLowerCase() === wbPath.toLowerCase()) { const c = a.ContentType || ''; this.format = /template\.macroEnabled/i.test(c) ? 'xltm' : /macroEnabled/i.test(c) ? 'xlsm' : /template/i.test(c) ? 'xltx' : /binary/i.test(c) ? 'xlsb' : 'xlsx'; } }, close() {}, text() {} });
    if (this.format === 'xlsb') throw new ReadError('unsupported', 'xlsb');
    const names = [...this.zip.entries.keys()];
    this.present.macros = names.some((k) => /vbaproject\.bin$/.test(k));
    this.present.model = names.some((k) => k.startsWith('xl/model/'));
    // (a Power Query's own part: customXml, its root element DataMashup)
    for (const k of names) if (/^customxml\/item[0-9]*\.xml$/.test(k) && !this.present.query) {
      const e = this.zip.entries.get(k);
      try { const b = await entryHead(this.src, e, 1024, this.L.part, ZIP_LIMITS); if (rootOf(textDecoderFor(b).decode(b)) === 'DataMashup') this.present.query = true; } catch (err) { if (!(err instanceof ReadError)) throw err; }
    }

    // the plan: every part to be read, found through the relationships (small parts), so the count of bytes has its
    // total before the first large part is read, and the total is checked against the limit before anything else
    const wbRels = await this.rels(wbPath);
    this.wbRels = wbRels;
    const plan = [];
    const want = (path, what, extra = {}) => { const e = this.entry(path); if (!e) { this.counts.missingParts++; return null; } const p = { path, what, size: e.usize, ...extra }; plan.push(p); return p; };
    // the workbook first (sheets, names, the list of linked files, pivot caches)
    plan.push({ path: wbPath, what: 'workbook', size: this.entry(wbPath).usize });
    this.plan = plan;
    for (const p of plan) this.totals.add('unpacked', p.size, { part: p.path });
    this.total = plan.reduce((a, p) => a + p.size, 0);
    this.parts = 1;
    this.begin(wbPath);
    await this.workbook(await this.whole(wbPath));

    const more = [], added = new Set();
    // soft: a part that is not one of those a file is refused for (it is named when it cannot be read)
    const add = (path, what, extra) => { const e = this.entry(path); if (!e) { this.counts.missingParts++; return; } const key = what + '\u0000' + path; if (added.has(key)) return; added.add(key); more.push({ path, what, size: e.usize, ...extra }); };
    for (const l of this.linkParts) add(l.path, 'link', { n: l.n });
    for (const r of wbRels.list) if (r.type === 'connections' && r.path) add(r.path, 'connections');
    for (const c of this.cacheParts) add(c.path, 'cache', { cacheId: c.cacheId });
    for (const sh of this.sheets) {
      if (!sh.path) continue;
      if (!this.entry(sh.path)) { this.counts.missingParts++; continue; }
      add(sh.path, sh.kind === 'chart' ? 'chartsheet' : 'sheet', { sheet: sh });
      const rs = await this.rels(sh.path);
      sh.rels = rs;
      for (const r of rs.list) {
        if (!r.path) continue;
        if (r.type === 'drawing') await this.planDrawing(add, r.path, sh);
        else if (r.type === 'table') { add(r.path, 'table', { sheet: sh }); const tr = await this.rels(r.path); for (const q of tr.list) if (q.type === 'queryTable' && q.path) add(q.path, 'query', { sheet: sh }); }
        else if (r.type === 'pivotTable') add(r.path, 'pivotTable', { sheet: sh });
        else if (r.type === 'queryTable') add(r.path, 'query', { sheet: sh });
        else if (r.type === 'ctrlProp') add(r.path, 'control', { sheet: sh, rid: r.id });
      }
      // (after the sheet's own controls and shapes: Excel writes those again in the older drawing)
      for (const r of rs.list) if (r.path && r.type === 'vmlDrawing') add(r.path, 'vml', { sheet: sh, soft: true });
    }
    // every other part, searched value by value (one that holds typed text or cached values only is left at its first element)
    const planned = new Set(more.map((p) => p.path.toLowerCase()));
    planned.add(wbPath.toLowerCase());
    for (const [k, e] of this.zip.entries) if (!planned.has(k) && !NOT_SEARCHED.test(k)) more.push({ path: e.name, what: 'search', size: e.usize, soft: true });
    // a sheet over the limit of one sheet is said as that before the total (the same 2 GiB: the total would say it first)
    for (const p of more) if (p.what === 'sheet' && p.size > this.L.sheet) throw new ReadError('too-big', 'sheet');
    for (const p of more) {
      if (p.soft && !this.totals.fits('unpacked', p.size)) { p.what = 'skip'; this.counts.unsearched++; this.unsearched.push(p.path); p.size = 0; continue; }
      this.totals.add('unpacked', p.size, { part: p.path });
    }
    this.total += more.reduce((a, p) => a + p.size, 0);
    this.parts = 1 + more.length;
    this.planned = true;
    if (this.onProgress) this.onProgress({ what: 'part', part: 1, parts: this.parts, name: wbPath, done: this.done, total: this.total });

    // the list of linked files, then what refers to them, in the order of the workbook
    this.connections = new Map(); // id -> { name, targets: [target] }
    this.caches = new Map(); // cache part path -> [{ t, text }]
    this.charts = new Map(); // chart part path -> { sheet, place }
    for (const p of more) {
      this.begin(p.path);
      if (p.soft) { await this.soft(p, () => this.softPart(p)); continue; }
      switch (p.what) {
        case 'link': await this.linkPart(p); break;
        case 'connections': await this.connectionsPart(p); break;
        case 'cache': await this.cachePart(p); break;
        case 'sheet': await this.sheetPart(p.path, p.sheet); break;
        case 'chartsheet': this.step(p.size); break;
        case 'drawing': await this.drawingPart(p); break;
        case 'chart': await this.chartPart(p); break;
        case 'table': await this.tablePart(p); break;
        case 'pivotTable': await this.pivotTablePart(p); break;
        case 'query': await this.queryPart(p); break;
        case 'control': await this.controlPart(p); break;
        default: this.step(p.size);
      }
      // the same part again, every value of it (a worksheet: while it was read; a link part: the other workbook's own)
      if (p.what !== 'sheet' && p.what !== 'link') await this.searchRead(p.path, p.sheet);
    }
    this.namesDone();
    this.known = new Set(this.names.map((x) => x.text));
    await this.searchRead(wbPath);
    this.pivotSourcesDone();
    // pivot caches that no PivotTable of the sheets uses: their source is still a link
    for (const [path, srcs] of this.caches) if (!this.usedCaches || !this.usedCaches.has(path)) for (const s of srcs) this.add(s.t, 'pivot', '', path.replace(/^.*\//, ''), s.text);
    await this.otherFiles();
    this.flush();
  }

  async planDrawing(add, path, sh) {
    add(path, 'drawing', { sheet: sh });
    const dr = await this.rels(path);
    for (const r of dr.list) {
      if (!r.path || (r.type !== 'chart' && r.type !== 'chartEx')) continue;
      add(r.path, 'chart', { sheet: sh, drawing: path, rid: r.id, ...(r.type === 'chartEx' ? { soft: true } : {}) });
      // the shapes drawn on a chart have a part of their own
      if (this.entry(r.path)) for (const u of (await this.rels(r.path)).list) if (u.type === 'chartUserShapes' && u.path) add(u.path, 'shapes', { sheet: sh, chart: r.path, soft: true });
    }
  }
  async softPart(p) {
    if (p.what === 'skip') return;
    if (p.what === 'vml') { await this.vmlPart(p); return; }
    if (p.what === 'chart') await this.chartPart(p);
    else if (p.what === 'shapes') await this.drawingPart(p);
    await this.searchRead(p.path, p.sheet, p.what === 'search');
  }
  // every value of a part, but the ones its own reading has looked at
  async searchRead(path, sh = null, first = false) {
    const e = this.entry(path);
    await searchPart(this.src, e, this.L, (v, at) => this.found(v, at, sh ? sh.name : '', path), { ...ZIP_LIMITS, entries: this.L.entries });
    if (first) this.step(e.usize);
  }
  // the outside files a relationship names that nothing read above used: a picture of a header, a link in a SmartArt, …
  // (a listed file's part names it once more when Excel keeps its other addresses there: the same file)
  async otherFiles() {
    const lists = new Set(this.linkParts.map((l) => l.path.toLowerCase())), diagram = new Set();
    for (const e of this.zip.entries.values()) {
      const m = /^(.*?)_rels\/([^/]*)\.rels$/i.exec(e.name);
      if (!m) continue;
      const part = m[1] + m[2];
      if (lists.has(part.toLowerCase()) || (part && !this.entry(part)) || /(^|\/)embeddings\//i.test(part)) continue;
      const own = this.entry(part) ? this.entry(part).name : part;
      let rels = null;
      try { rels = await this.rels(own); } catch (err) { if (!(err instanceof ReadError)) throw err; this.counts.unsearched++; this.unsearched.push(e.name); continue; }
      for (const r of rels.list) {
        if (!r.external || !r.target || this.usedRels.has(own + '\u0000' + r.id)) continue;
        // (a SmartArt keeps the same link in its data and in its drawing)
        if (/(^|\/)diagrams\//i.test(own)) { const k = r.type + '\u0000' + r.target; if (diagram.has(k)) continue; diagram.add(k); }
        if (r.type === 'hyperlink') this.hyperlink(r.target, '', own, '');
        else this.add(this.targetFor(r.type === 'externalLinkPath' ? 'book' : 'file', r.target), 'part', '', `${own} (${r.type})`, '', []);
      }
    }
  }

  // ---------- workbook.xml ----------
  async workbook(b) {
    const sheets = this.sheets, names = [], refs = [], caches = [];
    let name = null, text = '';
    const up = []; // the elements above: a name alone does not say what an element is (an extension may use it again)
    parseXml(b, {
      open: (n, a) => {
        const parent = up[up.length - 1];
        up.push(n);
        if (n === 'sheet' && parent === 'sheets') {
          if (sheets.length >= 4096) throw new ReadError('too-big', 'sheets');
          const rel = this.wbRels.byId.get(idOf(a));
          const kind = !rel || !rel.path ? 'missing' : rel.type === 'worksheet' ? 'sheet' : rel.type === 'chartsheet' ? 'chart' : rel.type === 'dialogsheet' ? 'dialog' : /macrosheet/i.test(rel.type) ? 'macro' : 'other';
          // (its relationship is not there, or is of a kind this reader does not know: not looked at)
          if (kind === 'missing' || kind === 'other') this.counts.unreadSheets++;
          sheets.push({ name: unescapeX(a.name || ''), kind, path: kind === 'missing' || kind === 'other' ? null : rel.path });
        } else if (n === 'definedName' && parent === 'definedNames') { name = { name: a.name || '', local: a.localSheetId !== undefined ? Number(a.localSheetId) : null, hidden: a.hidden === '1' || a.hidden === 'true' }; text = ''; }
        else if (n === 'externalReference' && parent === 'externalReferences') refs.push(idOf(a));
        else if (n === 'pivotCache') caches.push({ cacheId: a.cacheId, rid: idOf(a) });
      },
      close: (n) => { up.pop(); if (n === 'definedName' && name) { name.text = text; names.push(name); name = null; } },
      text: (t) => { if (name) { text += t; if (text.length > this.L.formula * 2) text = text.slice(0, this.L.formula * 2); } },
    });
    // the list of linked files: [n] is the n-th externalReference
    this.linkParts = [];
    refs.forEach((rid, k) => {
      const rel = this.wbRels.byId.get(rid);
      if (rel && rel.path) this.linkParts.push({ path: rel.path, n: k + 1 });
      else this.counts.missingParts++;
    });
    // until a link part is read its file is not known: a placeholder that the part fills in. Two entries of the list
    // that name the same part are the same file: [n] of both goes to one target (the part is read once)
    const byPart = new Map();
    this.linkParts.forEach((l) => {
      let id = byPart.get(l.path);
      if (id === undefined) { id = this.targetFor('pending', String(l.n), { index: l.n, listed: true }).id; byPart.set(l.path, id); }
      this.links[l.n - 1] = id;
    });
    this.cacheParts = [];
    for (const c of caches) { const rel = this.wbRels.byId.get(c.rid); if (rel && rel.path) this.cacheParts.push({ path: rel.path, cacheId: c.cacheId }); }
    this.names = names;
  }
  // the defined names are looked at once the linked files are known (after the link parts)
  namesDone() {
    if (this.namesSeen) return;
    this.namesSeen = true;
    const known = this.known; this.known = new Set(); // (the names are the workbook part's, not of the part being read)
    for (const nm of this.names || []) {
      const sheet = nm.local !== null && this.sheets[nm.local] ? this.sheets[nm.local].name : '';
      const before = this.counts.rows;
      this.formula(nm.text, 'name', sheet, nm.name, nm.hidden ? ['hidden'] : []);
      if (/hyperlink\(/i.test(nm.text)) this.hyperlinkFormula(nm.text, sheet, nm.name);
      if (nm.hidden && this.counts.rows > before) this.counts.hiddenNames++;
    }
    this.known = known;
  }

  // ---------- xl/externalLinks/externalLinkN.xml ----------
  async linkPart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    let kind = null, target = '', progId = '';
    parseXml(b, { open: (n, a) => {
      if (kind) return;
      if (n === 'externalBook') { kind = 'book'; const r = rels.byId.get(idOf(a)); target = r ? r.target : ''; }
      else if (n === 'ddeLink') { kind = 'dde'; target = `${a.ddeService || ''}|${a.ddeTopic || ''}`; }
      else if (n === 'oleLink') { kind = 'ole'; const r = rels.byId.get(idOf(a)); target = r ? r.target : ''; progId = a.progId || ''; }
    }, close() {}, text() {} });
    const t = this.targets[this.links[p.n - 1]];
    t.type = kind || 'book'; t.target = target; if (progId) t.progId = progId;
    this.changed.add(t.id); this.linkIndex = null;
    if (!kind) t.unread = true;
    // a linked workbook or object whose part does not say where it is (no relationship, or an empty one)
    else if (kind !== 'dde' && !target) { t.noAddress = true; this.counts.noAddress++; }
    if (!this.byKey.has(t.type + '\u0000' + t.target)) this.byKey.set(t.type + '\u0000' + t.target, t);
  }

  // ---------- xl/connections.xml ----------
  async connectionsPart(p) {
    this.namesDone();
    const b = await this.whole(p.path);
    let cur = null;
    const take = (cands) => {
      const seen = new Set();
      for (const [what, v, unsure] of cands) {
        if (!v || seen.has(v)) continue;
        seen.add(v);
        const t = this.targetFor('conn', v, { unsure: true });
        if (!unsure) t.unsure = false; else cur.unsure = true;
        cur.targets.push({ t, what });
      }
    };
    // a connection is a child of <connections>; Excel 2013 writes a second element of the same name inside it, in an
    // extension (x15:connection, [MS-XLSX]), which adds to the outer one and never takes its place
    const up = [], maybe = [];
    const sources = (what, text, local) => { const x = connectionSources(text, { local }); for (const v of x.files) cur.cands.push([what, v]); for (const v of x.unsure) maybe.push([what, v, true]); };
    parseXml(b, {
      open: (n, a) => {
        const parent = up[up.length - 1];
        up.push(n);
        if (n === 'connection' && parent === 'connections') { cur = { id: a.id, name: a.name || '', cands: [['sourceFile', a.sourceFile], ['odcFile', a.odcFile]], targets: [] }; return; }
        if (!cur) return;
        if (n === 'dbPr' || n === 'oledbPr' || n === 'dataFeedPr') { sources('Data Source', a.connection, false); if (/Microsoft\.Mashup/i.test(a.connection || '')) this.present.query = cur.query = true; }
        else if (n === 'olapPr') sources('localConnection', a.localConnection, true);
        else if (n === 'webPr') cur.cands.push(['url', a.url], ['editPage', a.editPage]);
        else if (n === 'textPr') cur.cands.push(['sourceFile', a.sourceFile]);
      },
      close: (n) => {
        up.pop();
        if (n === 'connection' && up[up.length - 1] === 'connections' && cur) {
          take([...cur.cands, ...maybe.splice(0)]);
          if (cur.unsure) this.counts.unsure++;
          if (!cur.targets.length) { if (cur.query) this.counts.queries++; else this.counts.servers++; }
          this.connections.set(String(cur.id), cur);
          for (const { t, what } of cur.targets) this.add(t, 'connection', '', cur.name, what);
          cur = null;
        }
      },
      text() {},
    });
  }

  // ---------- pivot caches: xl/pivotCache/pivotCacheDefinitionN.xml ----------
  async cachePart(p) {
    this.namesDone();
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    const out = [];
    let conn = null;
    parseXml(b, { open: (n, a) => {
      if (n === 'cacheSource' && a.connectionId !== undefined) conn = String(a.connectionId);
      else if (n === 'worksheetSource' || n === 'rangeSet') {
        const r = this.rel(p.path, rels, a);
        if (r && r.external) out.push({ t: this.targetFor('book', r.target), text: a.name ? a.name : `${a.sheet ? `'${a.sheet}'!` : ''}${a.ref || ''}` });
      }
    }, close() {}, text() {} });
    if (conn !== null) { const c = this.connections && this.connections.get(conn); if (c) for (const { t } of c.targets) out.push({ t, text: c.name }); }
    this.caches.set(p.path, out);
  }

  // ---------- a worksheet, macro sheet or dialog sheet, read as a stream ----------
  async sheetPart(path, sh) {
    this.namesDone();
    const e = this.entry(path);
    if (e.usize > this.L.sheet) throw new ReadError('too-big', 'sheet');
    const sheet = sh.name, self = this;
    sh.controls = new Map();
    const stack = [];
    let inCell = false, cellRef = '', rowNum = 0, nextCol = 0;
    let fText = null, fAttrs = null;
    let dv = null, cf = null, spark = null, collect = null, other = null;
    const rels = sh.rels || { byId: new Map() };
    const objects = new Set(), macros = new Set();
    let control = null, object = '', ext = 0; // (ext: inside an extension of a cell, where a formula is not the cell's)
    sh.texts = new Set(); // what controls, linked objects and shapes of the sheet name: the older drawing says it again
    // every value outside the cells, searched as in the other parts
    const values = [], search = new ValueSearch((v, at) => values.push([v, at]));
    const h = {
      open(n, a, empty) {
        const parent = stack[stack.length - 1];
        stack.push(n);
        if (inCell && n === 'extLst' && !ext) ext = stack.length;
        if (ext || (!inCell && n !== 'row' && !(n === 'c' && parent === 'row'))) search.open(n, a);
        if (n === 'row') { rowNum = a.r !== undefined ? Number(a.r) : rowNum + 1; nextCol = 0; }
        else if (n === 'c' && parent === 'row') {
          inCell = true;
          if (a.r) { cellRef = a.r; const c = colOf(a.r); nextCol = c + 1; }
          else { cellRef = colName(nextCol) + rowNum; nextCol++; }
        } else if (n === 'f' && inCell && !ext) { fText = ''; fAttrs = a; }
        else if (n === 'dataValidation') { dv = { sqref: a.sqref || '', formulas: [] }; }
        else if (n === 'conditionalFormatting') { cf = { sqref: a.sqref || '', formulas: [] }; }
        else if (n === 'sparkline') { spark = { sqref: '', formulas: [] }; }
        else if ((n === 'formula1' || n === 'formula2') && dv) collect = { into: dv.formulas, text: '' };
        else if (n === 'formula' && cf) collect = { into: cf.formulas, text: '' };
        // (the limits of colour scales, data bars and icon sets: a number or a formula in val)
        else if (n === 'cfvo' && cf) { if (a.val) cf.formulas.push(a.val); }
        else if (ext) return;
        else if (n === 'f' && (cf || spark) && !collect) collect = { into: (cf || spark).formulas, text: '' };
        else if (n === 'f' && !inCell && !collect && !dv) other = { text: '', where: stack[stack.length - 2] || n };
        else if (n === 'sqref' && (dv || cf || spark)) collect = { sqref: dv || cf || spark, text: '' };
        else if (n === 'hyperlink') {
          const r = self.rel(path, rels, a);
          if (r && r.external) self.hyperlink(r.target, sheet, a.ref || '', a.location ? '#' + a.location : '');
        } else if (n === 'oleObject') {
          object = a.shapeId ? `shape ${a.shapeId}` : (a.progId || '');
          if (a.link) { sh.texts.add(a.link); self.known.add(a.link); if (!objects.has(a.shapeId)) { objects.add(a.shapeId); self.formula(a.link, 'object', sheet, object, []); } }
        } else if (n === 'objectPr') {
          if (a.macro) { sh.texts.add(a.macro); const k = object + '\u0000' + a.macro; if (!macros.has(k)) { macros.add(k); self.formula(a.macro, 'object', sheet, object, ['macro']); } }
        } else if (n === 'control') {
          // (written twice, for newer and older programs, with the same relationship)
          const id = idOf(a) || `shape ${a.shapeId}`;
          control = sh.controls.get(id);
          if (!control) sh.controls.set(id, control = { name: '', texts: new Set() });
          if (!control.name) control.name = a.name || '';
          control.place = control.name || (a.shapeId ? `shape ${a.shapeId}` : '');
        } else if (n === 'controlPr' && control) {
          for (const k of ['linkedCell', 'listFillRange', 'macro']) self.controlText(sh, control, a[k], control.place, k === 'macro' ? ['macro'] : []);
        } else if (n === 'dataRef') {
          const r = self.rel(path, rels, a);
          if (r && r.external) self.add(self.targetFor('book', r.target), 'consolidate', sheet, a.name || [a.sheet, a.ref].filter(Boolean).join('!'), '', []);
        }
      },
      close(n) {
        stack.pop();
        if (ext) { search.close(n); if (stack.length < ext) ext = 0; return; }
        const cell = inCell;
        if (n === 'c' && stack[stack.length - 1] === 'row') inCell = false;
        if (!cell && n !== 'row') search.close(n);
        if (cell && !inCell) return;
        if (n === 'f' && inCell && fText !== null) {
          const t = fAttrs.t, place = (t === 'shared' || t === 'array') && fAttrs.ref ? fAttrs.ref : cellRef;
          if (fText) self.formula(fText, 'cell', sheet, place, t === 'shared' && fAttrs.ref ? ['shared'] : t === 'array' ? ['array'] : []);
          if (fText.length > 11 && /hyperlink\(/i.test(fText)) self.hyperlinkFormula(fText, sheet, place);
          fText = null;
        } else if (collect && (n === 'formula1' || n === 'formula2' || n === 'formula' || n === 'f' || n === 'sqref')) {
          if (collect.sqref) collect.sqref.sqref = collect.text.trim(); else collect.into.push(collect.text);
          collect = null;
        } else if (n === 'f' && other) { self.formula(other.text, 'other', sheet, other.where, []); other = null; }
        else if (n === 'dataValidation' && dv) { self.formulas(dv.formulas, 'validation', sheet, dv.sqref); dv = null; }
        else if (n === 'conditionalFormatting' && cf) { self.formulas(cf.formulas, 'format', sheet, cf.sqref); cf = null; }
        else if (n === 'sparkline' && spark) { self.formulas(spark.formulas, 'sparkline', sheet, spark.sqref); spark = null; }
      },
      text(t) {
        if (!inCell || ext) { search.text(t); if (ext) return; }
        if (fText !== null) { if (fText.length < self.L.formula + 1) fText += t; }
        else if (collect) { if (collect.text.length < self.L.formula + 1) collect.text += t; }
        else if (other) { if (other.text.length < self.L.formula + 1) other.text += t; }
      },
    };
    let tok = null, dec = null, k = 0;
    for await (const chunk of entryChunks(this.src, e, this.L.sheet, { ...ZIP_LIMITS, entries: this.L.entries })) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); }
      tok.feed(dec.decode(chunk, { stream: true }));
      this.step(chunk.length);
      if ((++k & 7) === 0) this.flush();
    }
    if (!tok) throw new ReadError('damaged', `${path} is empty`);
    tok.feed(dec.decode());
    tok.end();
    for (const [v, at] of values) this.found(v, at, sheet, path);
  }
  // what a form control or ActiveX control names: its cell link, its input range, its macro. The sheet and the control's
  // own part both hold them: the same text of one control is one place
  controlText(sh, control, f, place, flags = []) {
    if (!f) return;
    this.known.add(f); sh.texts.add(f);
    if (control.texts.has(f)) return;
    control.texts.add(f);
    this.formula(f, 'control', sh.name, place, flags);
  }
  // one row per file a place's formulas name (data validation, conditional format, sparkline)
  formulas(list, kind, sheet, place) {
    const seen = new Set();
    this.indirect(list.map((f) => (f && f.length > this.L.formula ? f.slice(0, this.L.formula) : f)));
    for (const f of list) {
      if (f) this.known.add(f);
      if (!f || (f.indexOf('[') < 0 && f.indexOf("'") < 0)) continue;
      let g = f;
      if (g.length > this.L.formula) { g = g.slice(0, this.L.formula); this.counts.longFormulas++; }
      for (const r of refsIn(g)) {
        const t = this.resolve(r);
        if (!t || seen.has(t.id)) continue;
        seen.add(t.id);
        this.add(t, kind, sheet, place, f, []);
      }
    }
  }

  // ---------- drawings and charts ----------
  async drawingPart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    const sheet = p.sheet.name;
    const objs = [], on = p.chart && this.charts.get(p.chart); // (on: the shapes drawn on a chart, placed by the chart)
    const at = (name) => (on ? `${name || 'shape'} on ${on.place}` : placeOf(name, cell));
    const texts = p.sheet.texts || new Set();
    let anchor = null, from = null, field = null, cell = '';
    const seen = new Set();
    parseXml(b, {
      open: (n, a) => {
        if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') { anchor = true; cell = ''; }
        else if (n === 'from' && anchor && !cell) from = { col: '', row: '' };
        else if (from && (n === 'col' || n === 'row')) field = n;
        else if (n === 'sp' || n === 'pic' || n === 'graphicFrame' || n === 'cxnSp' || n === 'grpSp') objs.push({ n, texts: [[a.textlink, []], [a.macro, ['macro']]], files: [], links: [], name: '' });
        else if (n === 'cNvPr' && objs.length && !objs[objs.length - 1].name) objs[objs.length - 1].name = a.name || '';
        else if (n === 'chart' && objs.length) { const r = rels.byId.get(idOf(a)); if (r && r.path && !this.charts.has(r.path)) this.charts.set(r.path, { sheet, place: placeOf(objs[objs.length - 1].name, cell) }); }
        // a picture of cells (Excel's Linked Picture and Camera: a14:cameraTool, [MS-ODRAWXML] 2.3.3.1; the newer formula)
        else if (n === 'cameraTool' && objs.length) objs[objs.length - 1].texts.push([a.cellRange, ['camera']]);
        else if (n === 'imageFormula' && objs.length) objs[objs.length - 1].texts.push([a.formula, ['camera']]);
        else if ((n === 'hlinkClick' || n === 'hlinkHover') && objs.length) { const r = this.rel(p.path, rels, a); if (r && r.external) objs[objs.length - 1].links.push(r.target); }
        // a picture, sound or video kept in a file of its own (r:link)
        if (objs.length) for (const k in a) if (/:link$/.test(k)) { const r = this.relById(p.path, rels, a[k]); if (r && r.external) objs[objs.length - 1].files.push(r.target); }
      },
      close: (n) => {
        if (n === 'from' && from) { if (/^\d+$/.test(from.col) && /^\d+$/.test(from.row)) cell = colName(Number(from.col)) + (Number(from.row) + 1); from = null; }
        else if (n === 'col' || n === 'row') field = null;
        else if (n === 'sp' || n === 'pic' || n === 'graphicFrame' || n === 'cxnSp' || n === 'grpSp') {
          const o = objs.pop();
          const place = at(o.name);
          const once = (what, f) => { const key = place + '\u0000' + what + '\u0000' + f; if (seen.has(key)) return false; seen.add(key); return true; };
          for (const [f, flag] of o.texts) {
            if (!f) continue;
            this.known.add(f); texts.add(f);
            if (once(flag[0] || 'text', f)) this.formula(f, 'shape', sheet, place, flag);
          }
          for (const f of o.files) if (once('file', f)) this.add(this.targetFor('file', f), 'picture', sheet, place, '', []);
          for (const f of o.links) if (once('link', f)) this.hyperlink(f, sheet, place, '');
        } else if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') anchor = null;
      },
      text: (t) => { if (from && field) from[field] += t.trim(); },
    });
  }
  async chartPart(p) {
    const b = await this.whole(p.path);
    const at = this.charts.get(p.path) || { sheet: p.sheet.name, place: p.path.replace(/^.*\//, '') };
    const rels = await this.rels(p.path);
    let f = null, pivot = null;
    const seen = new Set();
    // (f: c:f, cx:f and Microsoft's later copies of them; nf: a number format's formula in the newer charts; sqref: the
    // reference of a series that is filtered out or shown in part, [MS-ODRAWXML])
    const isF = (n) => n === 'f' || n === 'nf' || n === 'sqref';
    parseXml(b, {
      open: (n, a) => {
        if (isF(n)) f = '';
        else if (n === 'pivotSource') pivot = '';
        else if (n === 'externalData') { const r = this.rel(p.path, rels, a); if (r && r.external) this.add(this.targetFor('file', r.target), 'chart', at.sheet, at.place, '', ['data']); }
      },
      close: (n) => {
        if (isF(n) && f !== null) {
          if (!seen.has(f)) { seen.add(f); this.formula(f, 'chart', at.sheet, at.place, []); }
          f = null;
        } else if (n === 'pivotSource' && pivot !== null) { const s = pivot.trim(); this.known.add(s); this.known.add(pivot); if (s) this.pivotSources.push({ text: s, at }); pivot = null; }
      },
      text: (t) => { if (f !== null) { if (f.length < this.L.formula + 1) f += t; } else if (pivot !== null && pivot.length < 4096 && /\S/.test(t)) pivot += t; },
    });
  }
  // A chart made from a PivotTable names it as [Book.xlsx]Sheet!PivotTable1 (21.2.2.144), with this workbook's own name
  // as it was when saved. The PivotTable is looked for here first: only one this workbook does not hold is in another file
  pivotSourcesDone() {
    for (const { text, at } of this.pivotSources) {
      const r = refsIn(text)[0], cut = text.lastIndexOf('!');
      if (!r || cut < 0) continue;
      const pre = text.slice(0, cut).replace(/^'|'$/g, '').replace(/''/g, "'");
      const sheet = pre.slice(pre.indexOf(']') + 1), name = text.slice(cut + 1).replace(/^'|'$/g, '');
      if (r.index === undefined && (r.book.toLowerCase() === this.fileName.toLowerCase() || this.pivotNames.has(sheet + '\u0000' + name))) continue;
      const t = this.resolve(r);
      if (t) this.add(t, 'chart', at.sheet, at.place, text, ['pivot']);
    }
  }
  // the older drawing of a sheet (VML): Excel keeps its notes there, and a second copy of what its controls and linked
  // pictures name; only what the parts read before it do not hold is a place of its own
  async vmlPart(p) {
    const b = await this.whole(p.path);
    const sh = p.sheet, bare = (s) => s.trim().replace(/^=/, '');
    const had = new Set([...(sh.texts || [])].map(bare)), seen = new Set();
    searchVml(textDecoderFor(b).decode(b), (v, at, shape) => {
      const f = bare(v), place = [shape.type, shape.id && `shape ${shape.id}`].filter(Boolean).join(', ') || p.path;
      const key = place + '\u0000' + f;
      if (had.has(f) || seen.has(key)) return;
      seen.add(key);
      if (refsIn(f).some((r) => r.index !== undefined || /\.[A-Za-z]{2,5}$/.test(r.book))) this.formula(f, 'control', sh.name, place, /macro/i.test(at) ? ['macro'] : []);
    });
  }

  // ---------- tables, PivotTables, query tables, form controls ----------
  async tablePart(p) {
    const b = await this.whole(p.path);
    let table = '', col = '', f = null;
    parseXml(b, {
      open: (n, a) => {
        if (n === 'table' && !table) table = a.displayName || a.name || ''; // (an extension holds an x14:table of its own)
        else if (n === 'tableColumn') col = a.name || '';
        else if (n === 'calculatedColumnFormula' || n === 'totalsRowFormula') f = '';
      },
      close: (n) => { if ((n === 'calculatedColumnFormula' || n === 'totalsRowFormula') && f !== null) { this.formula(f, 'table', p.sheet.name, `${table}[${unescapeX(col)}]`, n === 'totalsRowFormula' ? ['total'] : []); f = null; } },
      text: (t) => { if (f !== null && f.length < this.L.formula + 1) f += t; },
    });
  }
  async pivotTablePart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    // (the root element and its own <location>: Excel 2010 writes an x14:pivotTableDefinition without a name in an extension)
    let name = null, ref = null;
    parseXml(b, { open: (n, a) => { if (n === 'pivotTableDefinition' && name === null) name = a.name || ''; else if (n === 'location' && ref === null) ref = a.ref || ''; }, close() {}, text() {} });
    this.pivotNames.add(p.sheet.name + '\u0000' + (name || ''));
    const cache = rels.list.find((r) => r.type === 'pivotCacheDefinition' && r.path);
    if (!cache) return;
    (this.usedCaches ||= new Set()).add(cache.path);
    for (const s of this.caches.get(cache.path) || []) this.add(s.t, 'pivot', p.sheet.name, placeOf(name || '', ref || ''), s.text);
  }
  async queryPart(p) {
    const b = await this.whole(p.path);
    // (the root element alone: Excel 2013 writes an x15:queryTable without a connection in an extension)
    let name = '', conn = null, top = true;
    parseXml(b, { open: (n, a) => { if (n === 'queryTable' && top) { top = false; name = a.name || ''; conn = a.connectionId !== undefined ? String(a.connectionId) : null; } }, close() {}, text() {} });
    const c = conn !== null && this.connections && this.connections.get(conn);
    if (c) for (const { t } of c.targets) this.add(t, 'query', p.sheet.name, name, c.name);
  }
  async controlPart(p) {
    const b = await this.whole(p.path);
    const file = p.path.replace(/^.*\//, ''), control = (p.sheet.controls && p.sheet.controls.get(p.rid)) || { name: '', texts: new Set() };
    parseXml(b, { open: (n, a) => {
      if (n !== 'formControlPr') return;
      for (const k of Object.keys(a)) if (/^fmla/.test(k)) this.controlText(p.sheet, control, a[k], control.place || file);
    }, close() {}, text() {} });
  }

  result() {
    // a link part that was never read (missing): its number stays, its file is not known
    for (const t of this.targets) if (t.type === 'pending') { t.type = 'book'; t.target = ''; t.unread = true; }
    return {
      format: this.format,
      sheets: this.sheets.map((s) => ({ name: s.name, kind: s.kind })),
      targets: this.targets,
      rows: this.onRows ? null : this.rows,
      counts: this.counts,
      present: this.present,
      unsearched: this.unsearched,
      parts: this.parts,
      bytes: this.total,
    };
  }
}
const placeOf = (name, cell) => (name && cell ? `${name} (${cell})` : name || cell || '');
