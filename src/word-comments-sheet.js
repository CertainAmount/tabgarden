// Word Comments to Excel: from what src/word-comments-read.js gives for each file to one table, and that table to a
// CSV or an .xlsx workbook (a Comments sheet and a Summary sheet). No DOM here: the page
// (src/tools/word-comments-to-excel.js) and the Node tests (tests/word-comments.mjs) both use it.
// Every text cell of the .xlsx is a text cell (number format 49), so a comment that starts with = stays text; dates are
// Excel date-and-time numbers of the time as the file states it; nothing becomes a link or a formula.
// SpreadsheetML as in src/bookmarks-sheet.js (ECMA-376 Part 1, 18; inline strings, _xHHHH_ escapes).
import { sheetName, formulaLike, LIMITS } from './csv-excel.js';

export const PAGE_HEAD = 'Page (as last saved, estimated)';
export const MARKS = 10; // ↳ marks before a reply in the view with replies under their comment, at most
const WHERE = { body: 'Body', table: 'Table', box: 'Text box', header: 'Header', footer: 'Footer', footnote: 'Footnote', endnote: 'Endnote' };
export const FLAG_TEXT = {
  'not-in-document': 'Not anchored anywhere in the document',
  'no-range': 'Marked at one point, no passage',
  'on-deleted': 'Its mark is in deleted text (tracked change)',
  'deleted-text': 'Deleted text (tracked change) left out of the passage',
  'inserted-text': 'The passage includes inserted text (tracked change)',
  'anchor-cut': 'Passage cut at 32,767 characters',
  'duplicate-id': 'Another comment in the file has the same id',
  'no-author': 'No author name in the file',
  'parent-missing': 'Answers a comment that is not in the file',
  'reply-loop': 'Replies point at each other in a loop; shown here as a comment of its own',
  'date-unread': 'Date in the file could not be read',
  placeholder: 'Marked in the file as a placeholder comment (intelligentPlaceholder)',
  'comment-objects': 'Pictures or objects in the comment are shown as [picture] or [object]',
  'comment-symbols': 'Symbol characters in the comment are left out',
};
// what each file's page state says in Notes and on the Summary sheet ({counted}, {stored}: the file's page counts)
export const PAGE_TEXT = {
  estimated: 'Page estimated from the page marks; the count agrees with the {stored} pages Word stored',
  mismatch: 'Page left empty: the page marks give {counted} pages, Word stored {stored}; the estimate cannot be trusted',
  'no-count': 'Page left empty: the file does not say how many pages Word counted, so the page marks ({counted} pages) cannot be checked',
  'no-marks': 'Page left empty: the file holds no page marks from Word\'s last layout',
};
export const pageText = (pages) => PAGE_TEXT[pages.mode].replace('{counted}', pages.counted).replace('{stored}', pages.stored);
const flagText = (k, c, f) => (k.startsWith('page-') ? pageText(f.read.pages) : FLAG_TEXT[k] + (k === 'date-unread' ? `: ${c.dateRaw}` : ''));

// Rows in the order shown: 'flat' = reading order (No.), 'thread' = each comment followed by its replies (by No.)
function ordered(list, view) {
  if (view !== 'thread') return list.map((c) => ({ c, level: 0 }));
  const kids = new Map(), byNo = new Map(list.map((c) => [c.no, c]));
  const roots = [];
  for (const c of list) { if (c.parent != null && byNo.has(c.parent)) { if (!kids.has(c.parent)) kids.set(c.parent, []); kids.get(c.parent).push(c); } else roots.push(c); }
  const out = [];
  for (const r of roots) {
    const stack = [[r, 0]];
    while (stack.length) {
      const [c, lv] = stack.pop(); out.push({ c, level: lv });
      const k = kids.get(c.no) || [];
      for (let i = k.length - 1; i >= 0; i--) stack.push([k[i], lv + 1]);
    }
  }
  return out;
}

// files: [{ name, read }] (read: the reader's result). Cells: strings, numbers, or { date, text }.
export function table(files, { view = 'flat', hideResolved = false } = {}) {
  const several = files.length > 1;
  let utc = false, initials = false;
  for (const f of files) for (const c of f.read.comments) { if (c.dateUtc) utc = true; if (c.initials) initials = true; }
  const cols = [];
  if (several) cols.push(['File', (f) => f.name]);
  cols.push(['No.', (f, c) => c.no]);
  cols.push([PAGE_HEAD, (f, c) => (c.page == null ? '' : c.page)]);
  cols.push(['Author', (f, c) => c.author]);
  if (initials) cols.push(['Initials', (f, c) => c.initials]);
  cols.push(['Date (as stored)', (f, c) => (c.date ? c.date.text : c.dateRaw)]); // text, as the file has it (an offset stays)
  if (utc) cols.push(['Date (UTC)', (f, c) => (c.dateUtc ? { date: c.dateUtc.serial, text: c.dateUtc.text, time: c.dateUtc.time } : '')]); // a date cell, for sorting
  cols.push(['Comment', (f, c, lv) => '↳ '.repeat(Math.min(lv, MARKS)) + c.text]); // at most MARKS marks: Level holds the depth
  cols.push(['Commented text', (f, c) => c.anchor]);
  cols.push(['Heading path', (f, c) => c.heading]);
  cols.push(['Reply to (No.)', (f, c) => (c.parent == null ? '' : c.parent)]);
  cols.push(['Level', (f, c) => c.depth]);
  cols.push(['Resolved', (f, c) => (c.resolved ? 'yes' : '')]);
  cols.push(['Paragraph', (f, c) => (c.para == null ? '' : c.para)]);
  cols.push(['Where', (f, c) => WHERE[c.where] || '']);
  cols.push(['Notes', (f, c) => c.flags.map((k) => flagText(k, c, f)).join('; ')]);
  const rows = [], levels = [];
  for (const f of files) {
    for (const { c, level } of ordered(f.read.comments, view)) {
      if (hideResolved && c.resolved) continue;
      rows.push(cols.map(([, g]) => g(f, c, level))); levels.push(level);
    }
  }
  const header = cols.map((c) => c[0]);
  return { header, rows, levels, length: rows.length, dateCols: header.map((h, i) => (/^Date \(/.test(h) ? i : -1)).filter((i) => i >= 0) };
}

export const cellText = (c) => (typeof c === 'string' ? c : typeof c === 'number' ? String(c) : c.text);

// Counts for the Summary sheet (all comments of the files, whatever is hidden in the table)
export function summary(files) {
  const by = new Map();
  let total = 0, replies = 0, resolved = 0;
  for (const f of files) for (const c of f.read.comments) {
    total++; if (c.parent != null) replies++; if (c.resolved) resolved++;
    const k = c.author.trim() ? c.author : '(no name)';
    if (!by.has(k)) by.set(k, { comments: 0, replies: 0, resolved: 0 });
    const a = by.get(k); a.comments++; if (c.parent != null) a.replies++; if (c.resolved) a.resolved++;
  }
  const authors = [...by].sort((a, b) => b[1].comments - a[1].comments || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { files: files.length, total, replies, resolved, open: total - resolved, authors, pages: files.map((f) => [f.name, f.read.comments.length ? pageText(f.read.pages) : 'No comments']) };
}

// ---------- CSV: UTF-8 (byte order mark optional), CRLF after each row ----------
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export function csvBlob(t, { bom = true } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0;
  for (const r of t.rows) {
    const s = r.map(cellText);
    for (const v of s) if (v && formulaLike(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// Rows of the Comments sheet (2 = the first comment) that hold a cell longer than an Excel cell holds
export function longCells(t) {
  const at = [];
  for (let i = 0; i < t.rows.length; i++) for (const c of t.rows[i]) if (typeof c === 'string' && c.length > LIMITS.cell) { at.push(i + 2); break; }
  return at;
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 date and time (yyyy-mm-dd hh:mm:ss), 3 text with wrapping (Comment, Commented
// text), 4 bold text (Summary headings), 5 date without a time (yyyy-mm-dd).
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;');
const xText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f￾￿]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const str = (ref, v, s = 1) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xText(fit(v))}</t></is></c>`;
const num = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;

export async function xlsxBlob(t, sum, { fflate, name = '', onProgress } = {}) {
  if (!fflate) throw new Error('no zip engine');
  if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const first = sheetName(name), second = first.toLowerCase() === 'summary' ? 'Summary 2' : 'Summary'; // sheet names are compared without case
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xmlAttr(first)}" sheetId="1" r:id="rId1"/><sheet name="${second}" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  // the Comments sheet
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const WIDE = { Comment: 60, 'Commented text': 45, 'Heading path': 30, Author: 18, File: 24, Notes: 40, [PAGE_HEAD]: 12 };
  const widths = t.header.map((h, i) => (t.dateCols.includes(i) ? 19 : WIDE[h] || 0));
  const wrap = t.header.map((h) => h === 'Comment' || h === 'Commented text');
  const cols = widths.map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '')).join('');
  let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>`;
  const letters = t.header.map((h, i) => colName(i));
  const rowXml = (cells, n, head) => {
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c === '') continue;
      const ref = letters[i] + n;
      s += typeof c === 'string' ? str(ref, c, head ? 4 : wrap[i] ? 3 : 1) : typeof c === 'number' ? num(ref, c) : `<c r="${ref}" s="${c.time === false ? 5 : 2}"><v>${c.date}</v></c>`;
    }
    return s + '</row>';
  };
  xml += rowXml(t.header, 1, true);
  let n = 1;
  for (const r of t.rows) {
    xml += rowXml(r, ++n);
    if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; if (onProgress) await onProgress(n, t.length + 1); }
  }
  sheet.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  // the Summary sheet
  const s2 = new fflate.ZipDeflate('xl/worksheets/sheet2.xml', { level: 6 }); zip.add(s2);
  let y = 0;
  const line = (cells, head) => { y++; return `<row r="${y}">` + cells.map((c, i) => (c === '' ? '' : typeof c === 'number' ? num(colName(i) + y, c) : str(colName(i) + y, c, head ? 4 : 1))).join('') + '</row>'; };
  let x2 = `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="5" width="14" customWidth="1"/></cols><sheetData>`;
  x2 += line(['Files', sum.files]) + line(['Comments and replies', sum.total]) + line(['Replies', sum.replies]) + line(['Resolved', sum.resolved]) + line(['Not resolved', sum.open]);
  y++;
  x2 += line(['Author', 'Comments', 'Replies', 'Resolved', 'Not resolved'], true);
  for (const [a, v] of sum.authors) x2 += line([a, v.comments, v.replies, v.resolved, v.comments - v.resolved]);
  y++;
  x2 += line(['File', 'Page column'], true);
  for (const [name, said] of sum.pages) x2 += line([name, said]);
  s2.push(enc.encode(x2 + '</sheetData></worksheet>'), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
