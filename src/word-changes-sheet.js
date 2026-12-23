// Word Tracked Changes to Excel: from what src/word-changes-read.js gives for each file to one table, and that table to
// a CSV or an .xlsx workbook (a Changes sheet and a Summary sheet). No DOM here: the page
// (src/tools/word-tracked-changes-to-excel.js) and the Node tests (tests/word-changes.mjs) both use it.
// Every text cell of the .xlsx is a text cell (number format 49), so changed text that starts with = stays text;
// Date (as stored) is the file's text unchanged; Date (UTC), when the file has one, is an Excel date-and-time cell.
// Nothing becomes a link or a formula. Building and writing give the thread back through the page's pace (src/heavy.js
// pacer) and stop on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { KINDS } from './word-changes-read.js';
import { PAGE_HEAD, pageText } from './word-pages.js';

export { PAGE_HEAD };

// what each kind of mark is called in the Type column (and on the Summary sheet), in the order of KINDS
export const TYPE = {
  ins: 'Inserted', del: 'Deleted', moveFrom: 'Moved (from)', moveTo: 'Moved (to)',
  insMark: 'Paragraph mark inserted', delMark: 'Paragraph mark deleted', moveFromMark: 'Paragraph mark moved (from)', moveToMark: 'Paragraph mark moved (to)',
  rowIns: 'Table row inserted', rowDel: 'Table row deleted', cellIns: 'Table cell inserted', cellDel: 'Table cell deleted', cellMerge: 'Table cells merged',
  rPr: 'Formatting changed', markRPr: 'Paragraph mark formatting changed', pPr: 'Paragraph formatting changed', numbering: 'Numbering changed',
  sectPr: 'Section properties changed', tblPr: 'Table properties changed', tblPrEx: 'Table row exceptions changed', trPr: 'Table row properties changed',
  tcPr: 'Table cell properties changed', tblGrid: 'Table columns changed', style: 'Style formatting changed',
};
// the families counted on the page and the Summary sheet
export const FAMILY = { ins: 'inserted', del: 'deleted', moveFrom: 'moved', moveTo: 'moved', insMark: 'inserted', delMark: 'deleted', moveFromMark: 'moved', moveToMark: 'moved' };
const familyOf = (k) => FAMILY[k] || (['rPr', 'markRPr', 'pPr', 'numbering', 'style'].includes(k) ? 'formatting' : 'other');
const WHERE = { body: 'Body', footnote: 'Footnote', endnote: 'Endnote', header: 'Header', footer: 'Footer', comment: 'Comment', styles: 'Styles' };
export const whereText = (w) => { const [s, x] = w.split('-'); return (WHERE[s] || s) + (x === 'table' ? ' (table)' : x === 'box' ? ' (text box)' : ''); };
export const FLAG_TEXT = {
  'no-author': 'No author in the file',
  'no-date': 'No date in the file',
  'date-unread': 'The date in the file is not a date; kept as written',
  'utc-unread': 'The UTC date in the file could not be read',
  nested: 'Overlaps another tracked change (for example, inserted text that someone later deleted)',
  'move-no-name': 'A move without a move name in the file, so it is not paired',
  'move-unpaired': 'The other half of this move is not in the file',
  objects: 'Pictures and other objects are shown as [picture], [object], [symbol], [footnote] or [endnote]',
  'text-cut': 'Text cut short at the 32,767 characters an Excel cell holds',
  'short-text': 'The first 200 characters of the paragraph, table, row or cell are shown',
  'no-text': 'No text of its own there (an empty paragraph, row or cell, a comment mark or a field code, for example)',
  'mark-only': 'A paragraph mark (¶) only: an inserted one splits a paragraph, a deleted one joins two',
};
const FLAG_ORDER = Object.keys(FLAG_TEXT);
export const notesText = (flags) => flags.map((k) => FLAG_TEXT[k]).join('; ');
// what is said about a file, on the page and on the Summary sheet: [count key, words with {n}]
export const FILE_NOTES = [
  ['emptyMarks', 'insertions, deletions or moves around no text or object, not listed: {n}'],
  ['notListed', 'custom XML revision marks, not listed: {n}'],
  ['numberingDefs', 'tracked changes in the list definitions (numbering part), not listed: {n}'],
  ['unread', 'other revision marks, in places this page does not read (such as the document defaults), not listed: {n}'],
  ['stylesUnread', 'the styles part could not be read, so style changes and the Heading path are left out'],
];
// a file with no rows: whether it holds tracked changes of the kinds that are counted but not listed
export const unlisted = (read) => read.counts.emptyMarks + read.counts.notListed + read.counts.numberingDefs + read.counts.unread;
const nothingListed = (read) => (unlisted(read) ? 'no tracked changes of the kinds listed here' : 'no tracked changes');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fill = (s, n) => s.replace('{n}', Number(n).toLocaleString('en-US'));
export function fileNotes(read) {
  const out = [];
  if (!read.marks.length) out.push(nothingListed(read) + (read.trackOn ? '; Track Changes is turned on in the file' : '') + (read.counts.comments ? `; it has ${read.counts.comments.toLocaleString('en-US')} comment${read.counts.comments === 1 ? '' : 's'}` : ''));
  const c = read.counts, n = { emptyMarks: c.emptyMarks, notListed: c.notListed, numberingDefs: c.numberingDefs, unread: c.unread, stylesUnread: c.stylesUnread };
  for (const [k, w] of FILE_NOTES) if (n[k]) out.push(fill(w, n[k]));
  return out;
}

export const PAIRED = 20; // row numbers given in one Paired with (No.) cell
// One row per change (rows: 'joined', adjacent marks of a group together) or per revision mark in the file ('marks').
// only: 'all', or 'text' (insertions, deletions and moves, of text and of paragraph marks)
export function rowsOf(read, { rows = 'joined', only = 'all' } = {}) {
  // (the marks of a group need not be next to each other in the list: a formatting change inside an insertion, or the
  // paragraph mark's own formatting, comes between them; the row takes the place of its first mark)
  const out = [], open = new Map();
  for (const m of read.marks) {
    if (only === 'text' && !FAMILY[m.kind]) continue;
    const cur = rows === 'joined' ? open.get(m.group) : null;
    if (cur) {
      cur.parts.push(m.text); cur.ctxAfter = m.ctxAfter; cur.pieces++;
      if (!m.kind.endsWith('Mark')) cur.kind = m.kind;
      for (const f of m.flags) if (!cur.flags.includes(f)) cur.flags.push(f);
      continue;
    }
    const r = { ...m, flags: [...m.flags], pieces: 1, parts: [m.text] };
    out.push(r); open.set(m.group, r);
  }
  for (const r of out) {
    r.text = r.parts.length === 1 ? r.parts[0] : r.parts.join(''); r.parts = null;
    if (r.text.length > LIMITS.cell) { r.text = fit(r.text); if (!r.flags.includes('text-cut')) r.flags.push('text-cut'); } // (the same cut in the CSV as in the .xlsx)
    if (r.kind.endsWith('Mark')) r.flags.push('mark-only');
    if (!r.text && !FAMILY[r.kind] && r.kind !== 'sectPr' && r.kind !== 'style') r.flags.push('no-text'); // (a section row has no text by its kind)
    r.flags.sort((a, b) => FLAG_ORDER.indexOf(a) - FLAG_ORDER.indexOf(b));
  }
  // moves: each half names the rows of the other half with the same move name, the first PAIRED of them (one move of
  // thousands of paragraphs, a row each: every row with every number of the other half grew with the square of the rows)
  const by = new Map();
  out.forEach((r, i) => { r.no = i + 1; if (r.name != null && r.kind.startsWith('move')) { const k = r.name; if (!by.has(k)) by.set(k, { from: [], to: [] }); by.get(k)[r.kind.startsWith('moveFrom') ? 'from' : 'to'].push(r.no); } });
  const said = (list) => (list.length > PAIRED ? `${list.slice(0, PAIRED).join(', ')}, … (${list.length} rows)` : list.join(', '));
  for (const x of by.values()) { x.from = said(x.from); x.to = said(x.to); }
  for (const r of out) r.paired = r.name != null && r.kind.startsWith('move') ? by.get(r.name)[r.kind.startsWith('moveFrom') ? 'to' : 'from'] : '';
  return out;
}

// how many rows the choice "Only insertions, deletions and moves" leaves out: rows, not revision marks
function rowsLeft(read, rows) {
  const other = read.marks.filter((m) => !FAMILY[m.kind]);
  return rows === 'joined' ? new Set(other.map((m) => m.group)).size : other.length;
}

// docs: [{ name, read }] or [{ name, why }]; cells: strings, numbers, or { date, text }
export async function table(docs, { rows = 'joined', only = 'all', pace = noPace } = {}) {
  const read = docs.filter((d) => d.read), several = docs.length > 1;
  let utc = false;
  for (const d of read) for (const m of d.read.marks) if (m.dateUtc) { utc = true; break; }
  const header = [...(several ? ['File'] : []), 'No.', PAGE_HEAD, 'Type', 'Author', 'Date (as stored)', ...(utc ? ['Date (UTC)'] : []), 'Changed text', 'Formatting before', 'Formatting now', 'Context before', 'Context after', 'Where', 'Paragraph', 'Heading path', 'Move name', 'Paired with (No.)', 'Pieces', 'Notes'];
  const out = [];
  let k = 0, cut = 0, left = 0;
  // a text cell longer than an Excel cell holds is cut there in both forms and counted: cut (Changed text also says it in
  // its Notes; the others are such as a long author name or formatting). left: the rows that `only` leaves out
  const short = (v) => { if (typeof v !== 'string' || v.length <= LIMITS.cell) return v; cut++; return fit(v); };
  for (const d of read) {
    if (only === 'text') left += rowsLeft(d.read, rows);
    for (const r of rowsOf(d.read, { rows, only })) {
      if (++k % 500 === 0) await pace({ what: 'table', done: k });
      if (r.flags.includes('text-cut')) cut++;
      out.push([...(several ? [d.name] : []), r.no, r.page == null ? '' : r.page, TYPE[r.kind], r.author, r.dateRaw, ...(utc ? [r.dateUtc ? { date: r.dateUtc.serial, text: r.dateUtc.text, time: r.dateUtc.time } : ''] : []), r.text, r.before, r.now, r.ctxBefore, r.ctxAfter, whereText(r.where), r.para == null ? '' : r.para, r.heading, r.name ?? '', r.paired, r.pieces, notesText(r.flags)].map(short));
    }
  }
  return { header, rows: out, length: out.length, utc, cut, left, dateCols: utc ? [header.indexOf('Date (UTC)')] : [] };
}
export const cellText = (c) => (typeof c === 'string' ? c : typeof c === 'number' ? String(c) : c.text);

// Counts for the page and the Summary sheet: every mark of every file, whatever the choices hide
export function summary(docs, { rows = 'joined' } = {}) {
  const fams = ['inserted', 'deleted', 'moved', 'formatting', 'other'];
  const byKind = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const byAuthor = new Map(), perFile = [], pages = [];
  let changes = 0, marks = 0, read = 0;
  const named = new Set(); // authors with a name (the changes that name none are under '(no name)' in authors)
  const fam = Object.fromEntries(fams.map((f) => [f, 0]));
  for (const d of docs) {
    if (!d.read) { perFile.push([d.name, '', '', '', d.why]); continue; }
    read++;
    const list = rowsOf(d.read, { rows });
    changes += list.length; marks += d.read.marks.length;
    for (const r of list) {
      byKind[r.kind]++; fam[familyOf(r.kind)]++;
      const a = r.author.trim() ? r.author : '(no name)';
      if (r.author.trim()) named.add(r.author);
      if (!byAuthor.has(a)) byAuthor.set(a, Object.fromEntries(['total', ...fams].map((f) => [f, 0])));
      const x = byAuthor.get(a); x.total++; x[familyOf(r.kind)]++;
    }
    perFile.push([d.name, list.length, d.read.marks.length, d.read.trackOn ? 'on' : 'off', fileNotes(d.read).join('; ')]);
    pages.push([d.name, !d.read.marks.length ? cap(nothingListed(d.read)) : d.read.pages ? pageText(d.read.pages) : '']);
  }
  const authors = [...byAuthor].sort((a, b) => b[1].total - a[1].total || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { files: docs.length, read, changes, marks, byKind, fam, authors, named: named.size, perFile, pages };
}

// ---------- CSV: UTF-8 (byte order mark optional), CRLF after each row; formulas: cells a spreadsheet may take as
// formulas (src/safe-out.js csvFormula), counted for the sentence after saving ----------
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(t, { bom = true, pace = noPace } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const r of t.rows) {
    await pace({ what: 'save', done: n, total: t.rows.length });
    n++;
    const s = r.map(cellText);
    for (const v of s) if (v && csvFormula(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- .xlsx ----------
// Styles: 0 General (numbers), 1 text (49), 2 text with wrapping, 3 bold text, 4 date and time (yyyy-mm-dd hh:mm:ss),
// 5 date (yyyy-mm-dd)
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const cell = (ref, v, head, wrap) => {
  if (typeof v === 'number' && Number.isFinite(v) && !head) return `<c r="${ref}"><v>${v}</v></c>`;
  if (v && typeof v === 'object') return `<c r="${ref}" s="${v.time === false ? 5 : 4}"><v>${v.date}</v></c>`;
  const s = String(v);
  return `<c r="${ref}" t="inlineStr" s="${head ? 3 : wrap || s.includes('\n') ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`;
};
const WIDE = { __proto__: null, [PAGE_HEAD]: 12, File: 24, Type: 22, Author: 18, 'Date (as stored)': 22, 'Date (UTC)': 19, 'Changed text': 50, 'Formatting before': 28, 'Formatting now': 28, 'Context before': 30, 'Context after': 30, Where: 14, 'Heading path': 28, Notes: 40 };
const WRAP = new Set(['Changed text']);

async function workbook(sheets, { fflate, pace }) {
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xlsxAttr(sheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 2}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${sheets.map((s, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const all = sheets.reduce((a, s) => a + s.rows.length, 0);
  let done = 0;
  for (let k = 0; k < sheets.length; k++) {
    const { header, rows } = sheets[k];
    const part = new fflate.ZipDeflate(`xl/worksheets/sheet${k + 1}.xml`, { level: 6 }); zip.add(part);
    const width = k === 0 ? header.length : rows.reduce((w, r) => Math.max(w, r.length), header.length); // (Summary rows are of several widths)
    const letters = Array.from({ length: width }, (_, i) => colName(i)), wrap = letters.map((x, i) => k === 0 && WRAP.has(header[i]));
    const rowXml = (cells, n, head) => { let s = `<row r="${n}">`; for (let i = 0; i < cells.length; i++) if (cells[i] !== '' && cells[i] !== undefined) s += cell(letters[i] + n, cells[i], head, wrap[i]); return s + '</row>'; };
    const cols = (k === 0 ? header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 11}" customWidth="1"/>`) : [`<col min="1" max="1" width="34" customWidth="1"/><col min="2" max="${Math.max(2, width)}" width="14" customWidth="1"/>`]).join('');
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>` + rowXml(header, 1, true);
    let n = 1;
    for (const r of rows) {
      await pace({ what: 'save', done, total: all });
      done++;
      xml += rowXml(r, ++n, false);
      if (xml.length >= 1 << 20) { part.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
    }
    part.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// the Summary sheet: totals, by type, by author, by file (its header row is the first line)
export function summaryRows(t, sum, { rows = 'joined', only = 'all' } = {}) {
  const lines = [['Tracked changes: summary'], ['Files chosen', sum.files], ['Files read', sum.read], [rows === 'joined' ? 'Changes (adjacent pieces joined)' : 'Changes (one row per revision mark)', sum.changes], ['Revision marks in the files', sum.marks], ['Rows in this copy', t.length],
    [only === 'text' ? `Only insertions, deletions and moves are in this copy, as chosen (rows of formatting, table and other changes left out: ${t.left}); the counts below are of all changes.` : 'Every change listed is in this copy.'],
    ['Date (as stored) is the text the file holds; it is not moved to any time zone.'], [''], ['Type', 'Changes']];
  for (const k of KINDS) if (sum.byKind[k]) lines.push([TYPE[k], sum.byKind[k]]);
  lines.push([''], ['Author', 'Changes', 'Inserted', 'Deleted', 'Moved', 'Formatting', 'Other']);
  for (const [a, x] of sum.authors) lines.push([a, x.total, x.inserted, x.deleted, x.moved, x.formatting, x.other]);
  lines.push([''], ['File', 'Changes', 'Revision marks', 'Track Changes', 'Notes'], ...sum.perFile);
  lines.push([''], ['File', 'Page column'], ...sum.pages); // (files read: whether Page is filled, and why not)
  return lines;
}
export async function xlsxBlob(t, sum, { fflate, name = '', rows = 'joined', only = 'all', pace = noPace } = {}) {
  if (!fflate) throw new Error('no zip engine');
  if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const first = sheetName(name || 'Changes'), lines = summaryRows(t, sum, { rows, only });
  const sheets = [{ name: first, header: t.header, rows: t.rows }, { name: first.toLowerCase() === 'summary' ? 'Summary 2' : 'Summary', header: lines[0], rows: lines.slice(1) }];
  return workbook(sheets, { fflate, pace });
}

// ---------- the example document ----------
// A .docx made in the tab for someone with no reviewed document at hand (the page's Try an example document): a made-up
// agreement with a change of each common kind by two made-up editors. No word processor made it, so it holds no page
// marks and no page count. fflate: the page's ZIP writer.
export const EXAMPLE_NAME = 'example-agreement.docx';
export function exampleDocx(fflate) {
  const A = 'w:author="Editor One" w:date="2026-12-01T09:30:00Z"', B = 'w:author="Editor Two" w:date="2026-12-02T14:05:00Z"';
  let id = 0;
  const at = (who) => `w:id="${++id}" ${who}`;
  const r = (t, pr = '') => `<w:r>${pr && `<w:rPr>${pr}</w:rPr>`}<w:t xml:space="preserve">${t}</w:t></w:r>`;
  const ins = (who, t) => `<w:ins ${at(who)}>${r(t)}</w:ins>`;
  const del = (who, t) => `<w:del ${at(who)}><w:r><w:delText xml:space="preserve">${t}</w:delText></w:r></w:del>`;
  const p = (x, pr = '') => `<w:p>${pr && `<w:pPr>${pr}</w:pPr>`}${x}</w:p>`;
  const h = (t) => p(r(t), '<w:pStyle w:val="Heading1"/>');
  const move = (side, who, t) => { const k = ++id; return `<w:move${side}RangeStart w:id="${k}" ${who} w:name="move1"/><w:move${side} ${at(who)}>${r(t)}</w:move${side}><w:move${side}RangeEnd w:id="${k}"/>`; };
  const tc = (x) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(x)}</w:tc>`;
  const body = h('Delivery')
    + p(r('The supplier delivers the goods ') + ins(A, 'within 30 days ') + r('of the order.') + move('From', B, ' Each delivery comes with a signed note.'))
    + p(r('Late goods may be refused') + del(A, ' without notice') + r('.') + move('To', B, ' Each delivery comes with a signed note.'))
    + h('Payment')
    + p(r('Invoices are paid in ') + del(B, '60') + ins(B, '45') + r(' days, in ') + r('US dollars', `<w:b/><w:rPrChange ${at(A)}><w:rPr/></w:rPrChange>`) + r('.'))
    + `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${tc(r('Item'))}${tc(r('Price'))}</w:tr><w:tr><w:trPr><w:ins ${at(B)}/></w:trPr>${tc(ins(B, 'Packing'))}${tc(ins(B, '12.50'))}</w:tr></w:tbl>`
    + p(r('Prices are without tax.'));
  const O = 'http://schemas.openxmlformats.org/', W = `xmlns:w="${O}wordprocessingml/2006/main"`, CT = 'application/vnd.openxmlformats-';
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${O}package/2006/content-types"><Default Extension="rels" ContentType="${CT}package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}officedocument.wordprocessingml.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${O}package/2006/relationships"><Relationship Id="rId1" Type="${O}officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${O}package/2006/relationships"><Relationship Id="rId1" Type="${O}officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style></w:styles>`,
    'word/document.xml': `<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
  };
  return fflate.zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, fflate.strToU8(XML_HEAD + v)])));
}
