// Extract Hyperlinks from Excel: the words of the list (link types, where a link comes from, notes) and the list as a
// CSV, as tab-separated text for the clipboard, and as an .xlsx workbook (Links and Notes sheets). No DOM here: the page
// (src/tools/extract-hyperlinks-from-excel.js) and the Node tests (tests/xlsx-hyperlinks.mjs) both use it, so the
// screen, the copied text and the saved list use the same words and columns.
// Every cell of the .xlsx is a text cell (number format 49): an address or a formula from the workbook is written as its
// text, never as a link or a formula. Writing gives the thread back through the page's pace (src/heavy.js pacer) and
// stops on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { LIMITS as READ } from './xlsx-hyperlinks.js';

export const TYPE = { web: 'Web', mail: 'Email', file: 'File or folder', inside: 'In this workbook', other: 'Other', missing: 'No address', computed: 'Worked out by the formula' };
export const FROM = { link: 'Cell link', formula: 'HYPERLINK formula', shape: 'Shape or picture' };
// what a row's flag says (Notes column, and the note beside a row on the page)
export const FLAG = {
  shared: 'a shared formula; the formula is written in the first cell of its range',
  array: 'an array formula',
  several: 'one of several HYPERLINK calls in this formula; which one the cell opens depends on the calculation',
  novalue: 'the file holds no saved result for this formula, so the text is empty',
  merged: 'the cell is inside a merged range; the text is that range’s',
  range: 'the link covers a range of cells; the text is that of its first cell',
  display: 'the cell is empty; the text is the link’s own display text',
  empty: 'the cell is empty',
  notarget: 'the file does not hold this link’s address',
  cut: 'a value here is longer than 32,767 characters; only its start is in this list',
  hidden: 'holds characters that turn text around or are not seen; they are kept here as the file has them, and the table on the page shows each as a mark such as [U+202E]',
};
export const COMPUTED = 'the address is worked out when the workbook calculates; this page does not calculate it';
export const NOT_WHOLE = 'This file was not read to the end, so a link may be in what was not read.';
// a file read to the end without a link: named in the list too, so a list of several files shows it was read
export const NONE_HERE = 'No hyperlink was found: no cell link, HYPERLINK formula or linked shape on the sheets this page reads.';

// Whether a file was read to the end: not stopped, no sheet or drawing left unread, no formula looked at only in part.
// Only then may the page say that no link was found.
export const readWhole = (f) => !!f.read && !f.stopped && !f.read.partial && !f.read.counts.missingParts && !f.read.counts.unreadSheets && !f.read.counts.longFormulas;

// Every count the reader keeps and its sentence; [key, words, said first]. The sentences go under the table on the
// page and onto the Notes sheet. (Counts not here: rows, said in the summary line; over and overChars, said with their
// limits by the page and the Notes sheet.)
export const NOTES = [
  ['missingTarget', 'Links whose address is not in the file (their relationship is missing): {n}. They are listed with no address.', true],
  ['unreadSheets', 'Sheets in the workbook’s list that could not be read (no part, or a part of a kind this page does not read): {n}.', true],
  ['missingParts', 'Drawings that a sheet names but the file does not hold: {n}. Links on their shapes could not be looked for.', true],
  ['longFormulas', 'Formulas longer than 65,536 characters: {n}. Only their first 65,536 characters were looked at for HYPERLINK.', true],
  ['cut', 'Values in this list longer than 32,767 characters: {n}. They are cut there in the list; the file is not changed.', false],
  ['computed', 'HYPERLINK formulas whose address is worked out by the formula when the workbook calculates: {n}. The formula is listed and the address column is empty, as this page does not calculate.', false],
  ['several', 'Formulas with more than one HYPERLINK call: {n}. Each call has its own row.', false],
  ['noValue', 'HYPERLINK formulas saved without their result: {n}. Their text is empty.', false],
  ['display', 'Links on an empty cell, shown with the link’s own display text: {n}.', false],
  ['emptyCells', 'Links on an empty cell with no display text: {n}. Their text is empty.', false],
  ['ranges', 'Links over a range of cells: {n}. Each is one row with its range, and the text of its first cell.', false],
  ['merged', 'Links on a cell inside a merged range: {n}. Their text is the merged range’s.', false],
  ['hidden', 'Links whose address, text or tooltip holds characters that turn text around or are not seen (such as U+202E, which shows the letters after it backwards): {n}. The table shows each such character as a mark like [U+202E]; Copy table and the saved list keep the characters as the file has them, with a note in the Notes column.', true],
  ['other', 'Addresses of another kind than web, mail, file or a place in the workbook (such as javascript: or tel:): {n}. They are shown as text; nothing on this page opens them.', false],
  ['chartSheets', 'Chart sheets: {n}. They are not read.', false],
  ['legacy', 'The workbook holds older drawing parts (VML: notes, some buttons and form controls); a link kept only there is not found.', false],
];
// each count read by name (tests/stats-notes.mjs looks for every count of the reader read where its sentence is made)
export function noteLines(r) {
  const { missingTarget, unreadSheets, missingParts, longFormulas, cut, hidden, computed, several, noValue, display, emptyCells, ranges, merged, other, chartSheets, legacy } = r.counts;
  const n = { missingTarget, unreadSheets, missingParts, longFormulas, cut, hidden, computed, several, noValue, display, emptyCells, ranges, merged, other, chartSheets, legacy };
  return NOTES.filter(([k]) => n[k]).map(([k, words, lead]) => ({ key: k, text: words.replace('{n}', Number(n[k]).toLocaleString('en-US')), lead }));
}

// What this page reads, and what it does not (the page lists both; so does the Notes sheet)
export const LOOKED = [
  'hyperlinks on cells and ranges of every worksheet, macro sheet and dialog sheet: web pages, mail, files and folders, places in the workbook',
  'HYPERLINK formulas, shared and array formulas included',
  'shapes, text boxes and pictures that carry a link',
  'the text each linked cell shows, and each link’s tooltip',
];
export const NOT_LOOKED = [
  'addresses typed into a cell as plain text, which are not links',
  'the address a HYPERLINK formula works out from other cells or a calculation (its formula is listed)',
  'chart sheets, comments and notes, and the older VML drawing parts',
  'VBA macro code',
];

// ---------- the rows ----------
// files: [{ name, read: { counts, … }, rows: [row], stopped } | { name, why }]
export const HEAD = ['Sheet', 'Cell', 'Text', 'Address', 'Place in workbook', 'Type', 'From', 'Tooltip', 'Formula', 'Notes'];
export function notesOf(r) {
  const out = r.flags.map((f) => FLAG[f]).filter(Boolean);
  if (r.type === 'computed') out.unshift(COMPUTED);
  if (r.from === 'shape' && r.name) out.unshift(`shape “${r.name}”`);
  return out.join('; ');
}
export const cellsOf = (r) => [r.sheet, r.cell, r.text, r.address, r.location, TYPE[r.type] || r.type, FROM[r.from] || r.from, r.tooltip, r.formula, notesOf(r)];

export function linkRows(files) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    const pre = many ? [f.name] : [];
    const blank = HEAD.slice(0, -1).map(() => '');
    if (!f.read) { out.push([...pre, ...blank, 'Not read: ' + f.why]); continue; }
    for (const r of f.rows) out.push([...pre, ...cellsOf(r)]);
    if (f.stopped) out.push([...pre, ...blank, 'Stopped — partial: the links above were found before Stop.']);
    else if (!readWhole(f)) out.push([...pre, ...blank, NOT_WHOLE]);
    else if (!f.rows.length) out.push([...pre, ...blank, NONE_HERE]);
  }
  return { header: [...(many ? ['File'] : []), ...HEAD], rows: out };
}
export const LIST_LIMIT = READ.rows;
export const overLine = (r) => (r.counts.over ? `${r.counts.over.toLocaleString('en-US')} more links were found and counted but not kept: this page keeps ${READ.rows.toLocaleString('en-US')} links at once.` : null);
export const overCharsLine = (r) => (r.counts.overChars ? `${r.counts.overChars.toLocaleString('en-US')} more links were found and counted but not kept: the links kept already hold ${READ.chars.toLocaleString('en-US')} characters, the most this page keeps at once.` : null);
export function notesRows(files) {
  const out = [['This list is what is written in the file; the workbook is not changed, and no address is opened or checked.'], ['']];
  for (const f of files) {
    if (!f.read) { out.push([`${f.name}: not read. ${f.why}`]); continue; }
    out.push([`${f.name}: ${f.read.counts.rows.toLocaleString('en-US')} links.${f.stopped ? ' Stopped — partial.' : ''}`]);
    if (!readWhole(f)) out.push([NOT_WHOLE]);
    for (const x of [overLine(f.read), overCharsLine(f.read)]) if (x) out.push([x]);
    for (const n of noteLines(f.read)) out.push([n.text]);
  }
  out.push([''], ['Looked at:'], ...LOOKED.map((x) => ['- ' + x]), [''], ['Not looked at:'], ...NOT_LOOKED.map((x) => ['- ' + x]));
  return out;
}

// ---------- CSV and copied text ----------
// CSV: UTF-8 (byte order mark optional), CRLF after each row. Copied text: tab between cells, CRLF between rows, a cell
// with a tab, a line end or a double quote put in double quotes (as spreadsheets paste it). formulas: cells a
// spreadsheet may take as formulas (src/safe-out.js csvFormula), counted for the sentence after saving or copying.
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const tsvCell = (s) => (/[\t"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(files, { bom = true, pace = noPace } = {}) {
  const t = linkRows(files);
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const r of t.rows) {
    if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
    n++;
    for (const v of r) if (v && csvFormula(v)) formulas++;
    buf += r.map((c) => csvCell(String(c))).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas, rows: t.rows.length };
}
// the copied text, made in pieces; null when it would be longer than max characters (the page then says to save)
export async function tsvText(files, { max = Infinity, pace = noPace } = {}) {
  const t = linkRows(files);
  const parts = [t.header.map(tsvCell).join('\t')];
  let chars = parts[0].length, formulas = 0, n = 0;
  for (const r of t.rows) {
    if ((n & 1023) === 0) await pace({ what: 'copy', done: n, total: t.rows.length });
    n++;
    for (const v of r) if (v && csvFormula(v)) formulas++;
    const line = r.map((c) => tsvCell(String(c))).join('\t');
    chars += line.length + 2;
    if (chars > max) return { text: null, rows: t.rows.length, formulas, chars };
    parts.push(line);
  }
  return { text: parts.join('\r\n') + '\r\n', rows: t.rows.length, formulas, chars };
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 bold text.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const cell = (ref, v, head) => { const s = String(v); return `<c r="${ref}" t="inlineStr" s="${head ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`; };

export async function xlsxBlob(files, { fflate, pace = noPace } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const links = linkRows(files), notes = notesRows(files);
  if (links.rows.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = ['Links', 'Notes'].map(sheetName);
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${[1, 2].map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, k) => `<sheet name="${xlsxAttr(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${[1, 2].map((k) => `<Relationship Id="rId${k}" Type="${REL}/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const WIDE = { __proto__: null, File: 28, Sheet: 18, Cell: 10, Text: 32, Address: 50, 'Place in workbook': 22, Type: 18, From: 18, Tooltip: 24, Formula: 50, Notes: 50 };
  let k = 0;
  for (const t of [links, { header: null, rows: notes }]) {
    k++;
    const part = new fflate.ZipDeflate(`xl/worksheets/sheet${k}.xml`, { level: 6 }); zip.add(part);
    const cols = t.header ? t.header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 14}" customWidth="1"/>`).join('') : '<col min="1" max="1" width="120" customWidth="1"/>';
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}">${t.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}<cols>${cols}</cols><sheetData>`;
    let y = 0;
    const rowXml = (cells, head) => { y++; let s = `<row r="${y}">`; for (let i = 0; i < cells.length; i++) if (cells[i] !== '') s += cell(colName(i) + y, cells[i], head); return s + '</row>'; };
    if (t.header) xml += rowXml(t.header, true);
    let n = 0;
    for (const r of t.rows) {
      if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
      n++;
      xml += rowXml(r);
      if (xml.length >= 1 << 20) { part.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
    }
    part.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
