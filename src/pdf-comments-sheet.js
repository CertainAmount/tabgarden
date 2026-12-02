// PDF Comments to Excel: from what src/pdf-comments-read.js gives for each file to one table, and that table to a CSV
// or an .xlsx workbook (a Comments sheet and a Summary sheet). No DOM here: the page (src/tools/pdf-comments-to-excel.js)
// and the Node tests (tests/pdf-comments.mjs) both use it. Writing gives the thread back every few thousand rows and
// stops on the page's Stop (pace, from src/pdf-comments-read.js). Every text cell of the .xlsx is a text cell (number format 49), so a
// comment that starts with = stays text; the UTC dates are Excel date-and-time cells; nothing becomes a link or a formula.
import { sheetName, formulaLike, LIMITS } from './csv-excel.js';
import { noPace } from './pdf-comments-read.js';

export const cellText = (c) => (typeof c === 'string' ? c : typeof c === 'number' ? String(c) : c.text);
// Rows of the Comments sheet (2 = the first comment) that hold a cell longer than an Excel cell holds
export function longCells(t) {
  const at = [];
  for (let i = 0; i < t.rows.length; i++) for (const c of t.rows[i]) if (typeof c === 'string' && c.length > LIMITS.cell) { at.push(i + 2); break; }
  return at;
}
// CSV: UTF-8 (byte order mark optional), CRLF after each row; formulas: cells a spreadsheet may take as formulas
// (counted), also when spaces, tabs or line breaks come before the =, +, - or @ (Fix CSV's formulaLike is not changed)
export const formulaish = (v) => formulaLike(v.replace(/^[ \t\r\n]+/, ''));
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(t, { bom = true, pace = noPace } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  await pace({ what: 'save', done: 0, total: t.rows.length });
  for (const r of t.rows) {
    if ((++n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
    const s = r.map(cellText);
    for (const v of s) if (v && formulaish(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}
export const MARKED_HEAD = 'Highlighted text';
export const MARKS = 10;
export const TYPE = { Text: 'Note', FreeText: 'Text box', Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikethrough', Squiggly: 'Squiggly underline', Line: 'Line', Square: 'Rectangle', Circle: 'Oval', Polygon: 'Polygon', PolyLine: 'Polyline', Stamp: 'Stamp', Caret: 'Insert mark', Ink: 'Pen drawing', FileAttachment: 'Attached file', Sound: 'Sound', Redact: 'Redaction mark' };
export const FLAG_TEXT = {
  'no-author': 'No author name in the file',
  hidden: 'Hidden in the file (viewers do not show it)',
  'parent-missing': 'Answers an annotation that is not in the file',
  'reply-loop': 'Replies point at each other in a loop; listed here as a comment of its own',
  group: 'Grouped with No. {g}; its note is the one of No. {g}',
  'rich-only': 'Comment taken from the formatted text (RC); the plain text (Contents) is empty',
  'no-text-page': 'Highlighted text left empty: the page has no text to read (a scan or a picture)',
  'no-text-under': 'Highlighted text left empty: no text of the page lies under the mark',
  partly: 'Part of the mark lies over no text; the highlighted text may be incomplete',
  'no-quads': 'The mark gives no line areas (QuadPoints); its text is read from its whole rectangle and may include more',
  'hyphen-joined': 'A hyphen at a line end was taken out to join a word; check words such as e-mail',
  unmapped: 'Some letters under the mark have no Unicode value in the PDF and are left out',
  slanted: 'The mark is on slanted text and only its upright box was known; the text may include more',
  'text-limit': 'Highlighted text not read: the marks of this file cover more text than this page checks',
  'page-cut': 'The page holds more than 2,000,000 letters; only the first 2,000,000 were searched for the highlighted text',
  'duplicate-id': 'Another annotation in the file has the same object number',
  'date-no-zone': 'Modified has no time zone in the file; kept as written, not turned into any clock',
  'date-unread': 'Modified could not be read as a date; kept as written',
  'created-unread': 'Created could not be read as a date; kept as written',
};
// What the page says about the rows of a file ({n}: how many), in the order said: [flag, string key in tools.mjs, said
// first (the copy leaves something out or changes it)]. Every flag of FLAG_TEXT is here (tests/pdf-comments.mjs).
export const SAY_FLAGS = [
  ['no-text-page', 'pcSayNoTextPage', true], ['no-text-under', 'pcSayNoTextUnder', true], ['partly', 'pcSayPartly', true],
  ['hyphen-joined', 'pcSayHyphen', true], ['unmapped', 'pcSayUnmapped', true], ['slanted', 'pcSaySlanted', true],
  ['no-quads', 'pcSayNoQuads', true], ['text-limit', 'pcSayTextLimit', true], ['page-cut', 'pcSayPageCut', true],
  ['group', 'pcSayGroup', true],
  ['hidden', 'pcSayHidden', false], ['parent-missing', 'pcSayParent', false], ['reply-loop', 'pcSayLoop', false],
  ['rich-only', 'pcSayRich', false], ['duplicate-id', 'pcSayDup', false], ['no-author', 'pcSayNoAuthor', false],
  ['date-no-zone', 'pcSayNoZone', false], ['date-unread', 'pcSayDateUnread', false],
];
// and about the file: [field of read.counts (stateRows, raw: of read), string key, said first]. Fields not said:
// COUNTS_NOT_SAID, with why.
export const SAY_COUNTS = [['cutPages', 'pcSayCutPages', true], ['raw', 'pcSayRaw', true], ['rawMissed', 'pcSayRawMissed', true], ['stateRows', 'pcSayStates', false], ['popups', 'pcSayPopups', false], ['links', 'pcSayLinks', false], ['fields', 'pcSayFields', false], ['other', 'pcSayOther', false]];
export const COUNTS_NOT_SAID = {
  otherKinds: 'named in the sentence of other',
  textPages: 'the pages read for text: part of the sentences of noTextPages',
  noTextPages: 'said per row: no-text-page',
  text: 'a running total for the limit LIMITS.text; over it the file is refused in a sentence',
  letters: 'a running total for the limit LIMITS.letters; over it the file is refused in a sentence',
};
const flagText = (k, c) => FLAG_TEXT[k].replace(/\{g\}/g, c.group);
// the notes of one row, in the order of FLAG_TEXT, with the attached file's name and the date notes
export function rowFlags(c) {
  const f = [...c.flags];
  if (!c.author.trim()) f.push('no-author');
  if (c.mod && c.mod.zone === 'none') f.push('date-no-zone');
  if (c.mod && c.mod.zone === 'bad') f.push('date-unread');
  if (c.created && c.created.zone === 'bad') f.push('created-unread');
  return Object.keys(FLAG_TEXT).filter((k) => f.includes(k));
}
export const typeOf = (c) => (TYPE[c.kind] || c.kind) + (c.stamp ? `: ${c.stamp}` : '');

// Rows in the order shown: 'flat' = page and the order of the page's annotations (No.), 'thread' = each comment followed
// by its replies
function ordered(list, view) {
  if (view !== 'thread') return list.map((c) => ({ c, level: 0 }));
  const kids = new Map(), byNo = new Map(list.map((c) => [c.no, c])), roots = [];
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

// files: [{ name, read }]. Cells: strings, numbers or { date, text }.
export function table(files, { view = 'flat' } = {}) {
  const several = files.length > 1;
  const all = files.flatMap((f) => f.read.comments);
  const utc = all.some((c) => c.mod && c.mod.utc), created = all.some((c) => c.created), labels = files.some((f) => f.read.labels), fill = all.some((c) => c.fill);
  const cols = [];
  if (several) cols.push(['File', (f) => f.name]);
  cols.push(['No.', (f, c) => c.no]);
  cols.push(['Page', (f, c) => c.page]);
  if (labels) cols.push(['Page label', (f, c) => (f.read.labels ? c.label : '')]);
  cols.push(['Type', (f, c) => typeOf(c)]);
  cols.push(['Author', (f, c) => c.author]);
  cols.push(['Modified (as stored)', (f, c) => (c.mod ? c.mod.text : '')]);
  if (utc) cols.push(['Modified (UTC)', (f, c) => (c.mod && c.mod.utc ? { date: c.mod.utc.serial, text: c.mod.utc.text } : '')]);
  if (created) cols.push(['Created (as stored)', (f, c) => (c.created ? c.created.text : '')]);
  cols.push(['Comment', (f, c, lv) => '↳ '.repeat(Math.min(lv, MARKS)) + c.text]);
  cols.push([MARKED_HEAD, (f, c) => (c.marked == null ? '' : c.marked)]);
  cols.push(['Reply to (No.)', (f, c) => (c.parent == null ? '' : c.parent)]);
  cols.push(['Level', (f, c) => c.depth]);
  cols.push(['Status', (f, c) => c.status]);
  cols.push(['Color', (f, c) => c.color]);
  if (fill) cols.push(['Fill color', (f, c) => c.fill]);
  cols.push(['Attached file', (f, c) => c.file || '']);
  cols.push(['Position (pt from top left)', (f, c) => c.pos]);
  cols.push(['Notes', (f, c) => rowFlags(c).map((k) => flagText(k, c)).join('; ')]);
  if (!all.some((c) => c.file)) cols.splice(cols.findIndex((x) => x[0] === 'Attached file'), 1);
  const rows = [], levels = [];
  for (const f of files) for (const { c, level } of ordered(f.read.comments, view)) { rows.push(cols.map(([, g]) => g(f, c, level))); levels.push(level); }
  const header = cols.map((c) => c[0]);
  return { header, rows, levels, length: rows.length, dateCols: header.map((h, i) => (h === 'Modified (UTC)' ? i : -1)).filter((i) => i >= 0) };
}

// Counts for the Summary sheet and the line above the table
export function summary(files) {
  const by = new Map(), kinds = new Map();
  let total = 0, replies = 0, status = 0, marks = 0, markedEmpty = 0;
  for (const f of files) for (const c of f.read.comments) {
    total++; if (c.parent != null) replies++; if (c.status) status++;
    if (c.marked != null) { marks++; if (!c.marked) markedEmpty++; }
    const k = c.author.trim() ? c.author : '(no name)';
    if (!by.has(k)) by.set(k, { comments: 0, replies: 0 });
    const a = by.get(k); a.comments++; if (c.parent != null) a.replies++;
    const t = TYPE[c.kind] || c.kind; kinds.set(t, (kinds.get(t) || 0) + 1);
  }
  const sort = (m, v) => [...m].sort((a, b) => v(b[1]) - v(a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { files: files.length, total, replies, status, marks, markedEmpty, authors: sort(by, (x) => x.comments), kinds: sort(kinds, (x) => x),
    perFile: files.map((f) => [f.name, f.read.pages, f.read.comments.length, fileNotes(f.read).join('; ')]) };
}

// what is said about a whole file on the Summary sheet (the page says the same in its notes)
export function fileNotes(r) {
  const n = r.counts, out = [];
  if (n.cutPages) out.push(`${n.cutPages} pages with more than 2,000,000 letters: only the first 2,000,000 searched for highlighted text`);
  if (n.noTextPages) out.push(`${n.noTextPages} of the ${n.textPages} pages with marks have no text to read`);
  if (r.stateRows) out.push(`${r.stateRows} status changes shown in Status, not as rows`);
  if (n.popups) out.push(`${n.popups} popup windows not listed (their text is the comment they belong to)`);
  if (n.links) out.push(`${n.links} links not listed`);
  if (n.fields) out.push(`${n.fields} form fields not listed`);
  if (n.other) out.push(`${n.other} other annotations not listed (${n.otherKinds.map(([k, v]) => `${k} ${v}`).join(', ')})`);
  if (!r.raw) out.push('the file\'s own annotation entries could not be read: Fill color, stamp names and marks outside their rectangle are missing');
  else if (n.rawMissed) out.push(`${n.rawMissed} annotations without an object number of their own: Fill color and stamp name not read`);
  return out;
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 date and time (yyyy-mm-dd hh:mm:ss), 3 text with wrapping, 4 bold text.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;');
const xText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f\ufffe\uffff]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const str = (ref, v, s = 1) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xText(fit(v))}</t></is></c>`;
const num = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;

export async function xlsxBlob(t, sum, { fflate, name = '', pace = noPace } = {}) {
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
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xmlAttr(first)}" sheetId="1" r:id="rId1"/><sheet name="${second}" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const WIDE = { Comment: 50, [MARKED_HEAD]: 45, Author: 18, File: 24, Type: 16, Notes: 40, Status: 22, 'Modified (as stored)': 25, 'Created (as stored)': 25, 'Position (pt from top left)': 14, 'Attached file': 20 };
  const widths = t.header.map((h, i) => (t.dateCols.includes(i) ? 19 : WIDE[h] || 0));
  const wrap = t.header.map((h) => h === 'Comment' || h === MARKED_HEAD);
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
  await pace({ what: 'save', done: 0, total: t.rows.length });
  for (const r of t.rows) {
    if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
    xml += rowXml(r, ++n);
    if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
  }
  sheet.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  const s2 = new fflate.ZipDeflate('xl/worksheets/sheet2.xml', { level: 6 }); zip.add(s2);
  let y = 0;
  const line = (cells, head) => { y++; return `<row r="${y}">` + cells.map((c, i) => (c === '' ? '' : typeof c === 'number' ? num(colName(i) + y, c) : str(colName(i) + y, c, head ? 4 : 1))).join('') + '</row>'; };
  let x2 = `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="3" width="12" customWidth="1"/><col min="4" max="4" width="80" customWidth="1"/></cols><sheetData>`;
  x2 += line(['Files', sum.files]) + line(['Comments and replies', sum.total]) + line(['Replies', sum.replies]) + line(['With a status', sum.status]) + line(['Marks on text', sum.marks]) + line(['Marks with Highlighted text empty', sum.markedEmpty]);
  y++; x2 += line(['Author', 'Comments', 'Replies'], true);
  for (const [a, v] of sum.authors) x2 += line([a, v.comments, v.replies]);
  y++; x2 += line(['Type', 'Count'], true);
  for (const [k, v] of sum.kinds) x2 += line([k, v]);
  y++; x2 += line(['File', 'Pages', 'Comments', 'Notes'], true);
  for (const [f, p, c, notes] of sum.perFile) x2 += line([f, p, c, notes]);
  s2.push(enc.encode(x2 + '</sheetData></worksheet>'), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
