// Bookmarks to CSV & Excel: from the rows of the bookmarks reader (src/bookmarks/, a copy of the engine in
// bets/webtools/engines/bookmarks, not edited here) to one table, and that table to a CSV or an .xlsx. Firefox's own
// files (a .jsonlz4 or .json bookmark backup, a .jsonlz4 session file) are read by src/bookmarks-firefox.js first.
// No DOM here: the page (src/tools/bookmarks-to-csv.js) and the Node tests (tests/bookmarks.mjs) both use it.
// Addresses are written as text only: the .xlsx has no hyperlinks, so a javascript:, data: or file: bookmark never
// becomes something to click. Every text cell of the .xlsx is a text cell (number format 49), so a title that starts
// with = stays text; dates are Excel date-and-time numbers.
import { open, merge, LIMITS as READ_LIMITS } from './bookmarks/index.js';
import { readFirefox, FirefoxError, LimitError } from './bookmarks-firefox.js';
import { sheetName, formulaLike, LIMITS } from './csv-excel.js';

export const MAX_BYTES = READ_LIMITS.bytes; // 64 MiB: larger files are refused before they are read
export const SEP = ' / '; // between folder names in Folder path
const DAY = 86400;

// One chosen file: a Firefox backup or session file (src/bookmarks-firefox.js), else what the engine makes of it.
// Returns a result, or { error: { code, … } } (never throws: a file that breaks a reader is refused as 'internal').
export function openOne(bytes, { source } = {}) {
  try {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const fx = readFirefox(b, { source });
    return fx || open(b, { source });
  } catch (e) {
    if (e instanceof FirefoxError) return { error: { code: e.code, ...e.info } };
    if (e instanceof LimitError) return { error: { code: 'jsonlz4-too-large', limit: e.info.limit, declared: e.info.got } };
    return { error: { code: 'internal', detail: String(e && e.message) } };
  }
}

// Reads the chosen files: [{ name, bytes }] -> { docs: [{ name, doc }], refused: [{ name, error }], rows }.
// With one file the rows are that file's; with several, merge() puts them in one list with a source name on each
// row and marks addresses that repeat across files. A session file (open tabs, not bookmarks) is read only when it is
// the one file chosen: then { session: { name, doc }, rows: its tabs }.
export function readAll(files) {
  const docs = [], refused = [], sessions = [];
  for (const f of files) {
    const doc = openOne(f.bytes, { source: f.name });
    if (doc.error) refused.push({ name: f.name, error: doc.error }); else if (doc.kind === 'session') sessions.push({ name: f.name, doc }); else docs.push({ name: f.name, doc });
  }
  if (sessions.length === 1 && !docs.length) return { docs, refused, session: sessions[0], rows: sessions[0].doc.rows, duplicateGroups: 0, several: false };
  for (const x of sessions) refused.push({ name: x.name, error: { code: 'session-with-others' } });
  let rows = [], duplicateGroups = 0;
  if (docs.length === 1) {
    rows = docs[0].doc.rows;
    const n = docs[0].doc.notes.find((x) => x.code === 'duplicate-urls');
    duplicateGroups = n ? n.groups : 0;
  } else if (docs.length > 1) {
    const m = merge(docs);
    rows = m.rows; duplicateGroups = m.duplicateGroups;
  }
  return { docs, refused, rows, duplicateGroups, several: docs.length > 1 };
}

// what each kind of address is called in the Type column (engine kinds: README of the engine)
export const TYPE = { web: 'web', script: 'bookmarklet', data: 'data', file: 'file', query: 'place query', ftp: 'ftp', mail: 'mail', browser: 'browser page', relative: 'relative', empty: 'no address', other: 'other' };

// Local wall-clock seconds of a UTC time: zone 'UTC', or 'local' (this device, through Date).
const wall = (sec, zone) => (zone === 'UTC' ? sec : sec - new Date(sec * 1000).getTimezoneOffset() * 60);
const pad = (n, w = 2) => String(n).padStart(w, '0');
export function dateText(sec, zone) {
  const d = new Date(wall(sec, zone) * 1000);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
// Excel's date number (1900 date system): days since December 30, 1899. The reader keeps dates within 1970-2099, so
// the 1900 leap-year quirk never applies.
export const excelDate = (sec, zone) => wall(sec, zone) / DAY + 25569;

// The table for the current choices.
//   levels: Folder 1 ... Folder n columns, one folder name each (n = the deepest folder that holds a bookmark)
//   icon: an Icon column (yes / empty); the icon data itself is never put in the table
//   zone: 'local' or 'UTC'; zoneName: what the date headings say ('UTC' or this device's zone name)
// A cell is a string or { date: seconds }.
export function table(read, { levels = true, icon = false, zone = 'local', zoneName = 'UTC' } = {}) {
  const rows = read.rows;
  if (read.session) return tabTable(rows, { zone, zoneName });
  let depth = 0, modified = false, tags = false, keyword = false, description = false;
  for (const r of rows) {
    if (r.folders.length > depth) depth = r.folders.length;
    if (r.modified !== null) modified = true;
    if (r.tags.length) tags = true;
    if (r.keyword) keyword = true;
    if (r.description) description = true;
  }
  const when = `(${zone === 'UTC' ? 'UTC' : zoneName})`;
  const cols = [['Title', (r) => r.title], ['URL', (r) => r.url], ['Folder path', (r) => r.folders.join(SEP)]];
  if (levels) for (let i = 0; i < depth; i++) cols.push([`Folder ${i + 1}`, (r) => r.folders[i] ?? '']);
  cols.push([`Added ${when}`, (r) => (r.added === null ? '' : { date: r.added })]);
  if (modified) cols.push([`Modified ${when}`, (r) => (r.modified === null ? '' : { date: r.modified })]);
  if (tags) cols.push(['Tags', (r) => r.tags.join(', ')]);
  if (keyword) cols.push(['Keyword', (r) => r.keyword || '']);
  if (description) cols.push(['Description', (r) => r.description || '']);
  cols.push(['Type', (r) => TYPE[r.kind] || r.kind]);
  cols.push(['Duplicate', (r) => (r.duplicate ? `${r.duplicate.nth} of ${r.duplicate.count}` : '')]);
  if (read.several) cols.push(['Source file', (r) => r.source]);
  if (icon) cols.push(['Icon', (r) => (r.hasIcon ? 'yes' : '')]);
  return tableOf(cols, rows, { depth, zone });
}
const tableOf = (cols, rows, { depth = 0, zone, session = false }) => {
  const header = cols.map((c) => c[0]), get = cols.map((c) => c[1]);
  const at = (i) => { const r = rows[i]; return get.map((g) => g(r)); };
  return { header, length: rows.length, depth, zone, session, dateCols: header.map((h, i) => (/^(Added|Modified|Last accessed) \(/.test(h) ? i : -1)).filter((i) => i >= 0), at, *rows() { for (let i = 0; i < rows.length; i++) yield at(i); } };
};
// The tabs of a Firefox session file: Window and Tab (their order in the file, from 1) first, so the saved copy says
// what it lists; Pinned only when a tab is pinned.
function tabTable(rows, { zone, zoneName }) {
  const when = `(${zone === 'UTC' ? 'UTC' : zoneName})`;
  const cols = [['Window', (r) => String(r.window)], ['Tab', (r) => String(r.tab)], ['Title', (r) => r.title], ['URL', (r) => r.url], [`Last accessed ${when}`, (r) => (r.lastAccessed === null ? '' : { date: r.lastAccessed })]];
  if (rows.some((r) => r.pinned)) cols.push(['Pinned', (r) => (r.pinned ? 'yes' : '')]);
  cols.push(['Type', (r) => TYPE[r.kind] || r.kind]);
  return tableOf(cols, rows, { zone, session: true });
}
export const cellText = (c, zone) => (typeof c === 'string' ? c : dateText(c.date, zone));

// ---------- CSV: UTF-8 with a byte order mark, CRLF after each row, dates as 2025-12-01 09:00:09 ----------
// Values are written as they are; cells a spreadsheet may take as formulas are counted (the page says how many).
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export function csvBlob(t) {
  const enc = new TextEncoder(), parts = [new Uint8Array([0xef, 0xbb, 0xbf])];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0;
  for (const r of t.rows()) {
    const s = r.map((c) => cellText(c, t.zone));
    for (const v of s) if (v && formulaLike(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// Cells longer than an Excel cell holds (32,767 characters; long data: addresses), by row number of the sheet.
export function longCells(t) {
  const at = [];
  for (let i = 0; i < t.length; i++) for (const c of t.at(i)) if (typeof c === 'string' && c.length > LIMITS.cell) { at.push(i + 2); break; }
  return at;
}

// ---------- .xlsx ----------
// One sheet, header row frozen. Styles: 0 General, 1 text (number format 49), 2 date and time (yyyy-mm-dd hh:mm).
// Date columns are 17 characters wide so the date is not shown as ####. Text longer than 32,767 characters is cut
// there (longCells lists the rows; the CSV keeps it whole). No hyperlinks and no formulas are written.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlAttr = (s) => xmlText(s).replace(/"/g, '&quot;');
// characters XML 1.0 cannot hold are written as _xHHHH_ (and a literal _xHHHH_ is escaped), as Excel reads them
// (CR too: an XML reader turns a CR in text into LF). A lone surrogate becomes U+FFFD through TextEncoder.
const xText = (s) => xmlText(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_').replace(/[\u0000-\u0008\u000b-\u001f￾￿]/g, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`));
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
export const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
// cut to the cell limit without splitting a surrogate pair
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
export async function xlsxBlob(t, { fflate, name = '', onProgress } = {}) {
  if (!fflate) throw new Error('no zip engine');
  if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xmlAttr(sheetName(name))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const widths = t.header.map((h, i) => (t.dateCols.includes(i) ? 17 : h === 'Title' || h === 'URL' ? 40 : h === 'Folder path' ? 30 : 0));
  const cols = widths.map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '')).join('');
  let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>`;
  const letters = t.header.map((h, i) => colName(i));
  const str = (ref, v) => `<c r="${ref}" t="inlineStr" s="1"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xText(fit(v))}</t></is></c>`;
  const rowXml = (cells, n) => {
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c === '') continue;
      const ref = letters[i] + n;
      s += typeof c === 'string' ? str(ref, c) : `<c r="${ref}" s="2"><v>${excelDate(c.date, t.zone)}</v></c>`;
    }
    return s + '</row>';
  };
  xml += rowXml(t.header, 1);
  let n = 1;
  for (const r of t.rows()) {
    xml += rowXml(r, ++n);
    if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; if (onProgress) await onProgress(n, t.length + 1); }
  }
  xml += '</sheetData></worksheet>';
  sheet.push(enc.encode(xml), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
