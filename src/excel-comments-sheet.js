// Export Excel Comments: from what src/excel-comments-read.js gives for each workbook to one table, and that table to a
// CSV or an .xlsx workbook (a Comments sheet and a Summary sheet). No DOM here: the page
// (src/tools/export-excel-comments.js) and the Node tests (tests/export-excel-comments.mjs) both use it.
// Every text cell of the .xlsx is a text cell (number format 49), so a comment that starts with = stays text; Date (UTC)
// is an Excel date-and-time number; nothing becomes a link or a formula. The Summary sheet holds the counts and every
// sentence the page said about the files (given by the page), so the saved file says what the screen said.
// SpreadsheetML as in src/word-comments-sheet.js (ECMA-376 Part 1, 18; inline strings, _xHHHH_ escapes); text through
// src/safe-out.js xlsxText.
import { sheetName, LIMITS } from './csv-excel.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';

export const MARKS = 10; // ↳ marks before a reply in the view with replies under their comment, at most
export const CELL = LIMITS.cell; // 32,767 characters
const TYPE = { note: 'Note', comment: 'Comment', reply: 'Reply' };
const STATE = { hidden: 'hidden', veryHidden: 'very hidden' };
export const FLAG_TEXT = {
  'no-author': 'No author name in the file',
  'unknown-person': 'Its writer is not in the file’s list of people; the start of their id is shown',
  'no-date': 'No date in the file',
  'date-unread': 'Date in the file could not be read',
  'parent-missing': 'Answers a comment that is not in the file',
  'reply-loop': 'This reply answers itself, directly or through other replies (a loop); shown here as a comment of its own',
  'duplicate-id': 'Another threaded comment on this sheet has the same id',
  'bad-ref': 'Its cell reference is not a cell address',
  'reply-done': 'Marked resolved on this reply only, not on the thread',
  'placeholder-alone': 'Excel’s placeholder text for a threaded comment, but the file has no threaded comment for it',
  'value-not-read': 'The values of this sheet could not be read',
  cut: 'Comment cut at 32,767 characters, the most an Excel cell holds; the CSV keeps all of it',
};

// Rows in the order shown: 'flat' = the reader's order (No.), 'thread' = each comment followed by its replies (by No.)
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

// files: [{ name, read }] (read: the reader's result). opts: { view, hideResolved, values (the Cell value column),
// sheets (Set of 'file index:sheet index' chosen, or null for all), out ('xlsx' | 'csv': a comment longer than a cell is
// said in Notes for the .xlsx) }. Cells: strings, numbers, or { date, text }.
// The long loops (table, summary, CSV) are generators that yield every STEP items: table(), summary() and csvBlob() run
// them at once (the Node tests); tableAsync(), summaryAsync() and csvBlobAsync() call pace(step) at each yield, so on the
// page (src/heavy.js pacer) the thread is given back every 16 ms slice and the tab keeps drawing on 200,000 comments.
const STEP = 2048;
const drain = (g) => { let r; while (!(r = g.next()).done); return r.value; };
const drainAsync = async (g, pace) => { let r; while (!(r = g.next()).done) await pace(r.value); return r.value; };
export const table = (files, opts) => drain(tableSteps(files, opts));
export const tableAsync = (files, opts, pace) => drainAsync(tableSteps(files, opts), pace);
function* tableSteps(files, { view = 'flat', hideResolved = false, values = true, sheets = null, out = 'xlsx' } = {}) {
  const several = files.length > 1;
  const use = (fi, x) => !sheets || sheets.has(`${fi}:${x.sheet}`);
  let utc = false, hidden = false, n = 0;
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    for (const x of f.read.items) { if (use(fi, x)) { if (x.date) utc = true; if (f.read.sheets[x.sheet].state !== 'visible') hidden = true; } if (++n % STEP === 0) yield n; }
  }
  const cols = [];
  if (several) cols.push(['File', (f) => f.name]);
  cols.push(['No.', (f, x) => x.no]);
  cols.push(['Sheet', (f, x) => f.read.sheets[x.sheet].name]);
  if (hidden) cols.push(['Sheet state', (f, x) => STATE[f.read.sheets[x.sheet].state] || '']);
  cols.push(['Cell', (f, x) => x.ref]);
  cols.push(['Type', (f, x) => TYPE[x.kind]]);
  cols.push(['Author', (f, x) => x.author]);
  cols.push(['Date (as stored)', (f, x) => x.dateRaw]);
  if (utc) cols.push(['Date (UTC)', (f, x) => (x.date ? { date: x.date.serial, text: x.date.text } : '')]);
  cols.push(['Comment', (f, x, lv) => '↳ '.repeat(Math.min(lv, MARKS)) + x.text]);
  cols.push(['Resolved', (f, x) => (x.resolved ? 'yes' : '')]);
  cols.push(['Reply to (No.)', (f, x) => (x.parent == null ? '' : x.parent)]);
  cols.push(['Level', (f, x) => x.depth]);
  if (values) cols.push(['Cell value', (f, x) => x.value]);
  cols.push(['Notes', (f, x, lv) => { const k = x.flags.map((c) => FLAG_TEXT[c]); if (out === 'xlsx' && '↳ '.repeat(Math.min(lv, MARKS)).length + x.text.length > CELL) k.push(FLAG_TEXT.cut); return k.join('; '); }]);
  const rows = [], levels = [];
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    for (const { c, level } of ordered(f.read.items.filter((x) => use(fi, x)), view)) {
      if (++n % STEP === 0) yield n;
      if (hideResolved && c.resolved && !c.flags.includes('reply-done')) continue; // a thread resolved; a reply marked alone in an open thread stays
      rows.push(cols.map(([, g]) => g(f, c, level))); levels.push(level);
    }
  }
  const header = cols.map((c) => c[0]);
  return { header, rows, levels, length: rows.length, dateCols: header.map((h, i) => (/^Date \(UTC/.test(h) ? i : -1)).filter((i) => i >= 0) };
}

export const cellText = (c) => (typeof c === 'string' ? c : typeof c === 'number' ? String(c) : c.text);

// Counts for the Summary sheet and the page's line (every comment of the files, whatever the table leaves out)
export const summary = (files) => drain(summarySteps(files));
export const summaryAsync = (files, pace) => drainAsync(summarySteps(files), pace);
function* summarySteps(files) {
  const by = new Map(), sheets = [];
  let notes = 0, threads = 0, replies = 0, resolved = 0, n = 0;
  for (const f of files) {
    for (const s of f.read.sheets) if (s.notes || s.threads || s.replies) sheets.push([f.name, s.name, STATE[s.state] || '', s.notes, s.threads, s.replies, s.resolved]);
    for (const x of f.read.items) {
      if (++n % STEP === 0) yield n;
      if (x.kind === 'note') notes++; else if (x.kind === 'reply') replies++; else threads++;
      if (x.resolved) resolved++;
      const k = x.author.trim() ? x.author : '(no name)';
      if (!by.has(k)) by.set(k, { notes: 0, comments: 0, replies: 0 });
      const a = by.get(k); if (x.kind === 'note') a.notes++; else if (x.kind === 'reply') a.replies++; else a.comments++;
    }
  }
  const total = (v) => v.notes + v.comments + v.replies;
  const authors = [...by].sort((a, b) => total(b[1]) - total(a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { files: files.length, notes, threads, replies, resolved, total: notes + threads + replies, authors, sheets };
}

// Rows of the Comments sheet (2 = the first row under the header) whose Comment is longer than an Excel cell holds
export function longCells(t) {
  const at = [], k = t.header.indexOf('Comment');
  for (let i = 0; i < t.rows.length; i++) { const c = t.rows[i][k]; if (typeof c === 'string' && c.length > CELL) at.push(i + 2); }
  return at;
}

// ---------- CSV: UTF-8 (byte order mark optional), CRLF after each row ----------
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const csvBlob = (t, opts) => drain(csvSteps(t, opts));
export const csvBlobAsync = (t, opts, pace) => drainAsync(csvSteps(t, opts), pace);
function* csvSteps(t, { bom = true } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const r of t.rows) {
    if (++n % STEP === 0) yield n;
    const s = r.map(cellText);
    for (const v of s) if (v && csvFormula(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 date and time (yyyy-mm-dd hh:mm:ss), 3 text with wrapping (Comment), 4 bold text
// (headings).
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= CELL) return v; let n = CELL; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const str = (ref, v, s = 1) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(v))}</t></is></c>`;
const num = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;

// t: the table; sum: summary(files); said: the page's sentences about the files (written on the Summary sheet);
// onProgress(row, rows): awaited every MiB of XML, so a long table gives the page's thread back
export async function xlsxBlob(t, sum, said, { fflate, name = '', onProgress } = {}) {
  if (!fflate) throw new Error('no zip engine');
  if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const first = sheetName(name), second = first.toLowerCase() === 'summary' ? 'Summary 2' : 'Summary';
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xlsxAttr(first)}" sheetId="1" r:id="rId1"/><sheet name="${second}" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  // the Comments sheet
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const WIDE = { __proto__: null, Comment: 60, 'Cell value': 30, Author: 18, File: 24, Sheet: 16, Notes: 40, 'Date (as stored)': 24 };
  const widths = t.header.map((h, i) => (t.dateCols.includes(i) ? 19 : WIDE[h] || 0));
  const wrap = t.header.map((h) => h === 'Comment');
  const cols = widths.map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '')).join('');
  let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>`;
  const letters = t.header.map((h, i) => colName(i));
  const rowXml = (cells, n, head) => {
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c === '') continue;
      const ref = letters[i] + n;
      s += typeof c === 'string' ? str(ref, c, head ? 4 : wrap[i] ? 3 : 1) : typeof c === 'number' ? num(ref, c) : `<c r="${ref}" s="2"><v>${c.date}</v></c>`;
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
  if (onProgress) await onProgress(t.length + 1, t.length + 1);
  // the Summary sheet
  const s2 = new fflate.ZipDeflate('xl/worksheets/sheet2.xml', { level: 6 }); zip.add(s2);
  let y = 0;
  const line = (cells, head) => { y++; return `<row r="${y}">` + cells.map((c, i) => (c === '' ? '' : typeof c === 'number' ? num(colName(i) + y, c) : str(colName(i) + y, c, head ? 4 : 1))).join('') + '</row>'; };
  let x2 = `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="2" width="24" customWidth="1"/><col min="3" max="7" width="14" customWidth="1"/></cols><sheetData>`;
  x2 += line(['Files', sum.files]) + line(['Notes', sum.notes]) + line(['Threaded comments', sum.threads]) + line(['Replies', sum.replies]) + line(['Resolved (comments and replies)', sum.resolved]) + line(['Rows in the Comments sheet', t.length]);
  y++;
  x2 += line(['File', 'Sheet', 'Sheet state', 'Notes', 'Comments', 'Replies', 'Resolved'], true);
  for (const s of sum.sheets) x2 += line(s);
  y++;
  x2 += line(['Author', 'Notes', 'Comments', 'Replies'], true);
  for (const [a, v] of sum.authors) x2 += line([a, v.notes, v.comments, v.replies]);
  if (said && said.length) {
    y++;
    x2 += line(['What the page said about the files'], true);
    for (const s of said) x2 += line([s]);
  }
  s2.push(enc.encode(x2 + '</sheetData></worksheet>'), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
