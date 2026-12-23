// Find External Links in Excel: the words of the list (link types, kinds of place, notes) and the list saved as a CSV
// or an .xlsx workbook (Places, Files and Notes sheets). No DOM here: the page (src/tools/find-external-links-in-excel.js)
// and the Node tests (tests/xlsx-links.mjs) both use it, so the screen and the saved list use the same words.
// Every cell of the .xlsx is a text cell (number format 49): a formula found in the workbook is written as its text,
// never as a formula or a link. Writing gives the thread back through the page's pace (src/heavy.js pacer) and stops on
// its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { LIMITS as READ } from './xlsx-links.js';

export const TYPE = { book: 'Workbook', dde: 'DDE', ole: 'OLE', conn: 'Data connection', file: 'File', unknown: 'Unknown' };
export const KIND = {
  cell: 'Cell formula', name: 'Defined name', validation: 'Data validation', format: 'Conditional format', sparkline: 'Sparkline',
  chart: 'Chart', shape: 'Shape or text box', control: 'Form control', object: 'Linked object', table: 'Table column',
  pivot: 'PivotTable', connection: 'Data connection', query: 'Query table', hyperlink: 'Hyperlink', picture: 'Linked picture', consolidate: 'Data consolidation', other: 'Other formula',
  part: 'Elsewhere in the file',
  listed: 'Listed only',
};
// what a row's flag says (Notes column, and the page's note under the table)
export const FLAG = {
  shared: 'a formula shared over this range; the range is one place',
  array: 'an array formula over this range',
  total: 'the total row formula of this column',
  hidden: 'a hidden name',
  macro: 'the macro this shape or control runs',
  camera: 'a picture of these cells',
  pivot: 'the PivotTable this chart is made from',
  function: 'a HYPERLINK formula',
  here: 'this workbook has a place written like this, but with no # and no [workbook name] in front, the text is the path and name of a file to open; Microsoft’s article on HYPERLINK writes a place as [Book1.xlsx]Sheet1!A10',
  self: 'the file’s own name, so a place in this workbook while the file keeps that name',
  data: 'the chart’s data is linked to this file',
  cut: 'the formula is longer than 255 characters; only its start is in this list',
};
export const LISTED_ONLY = 'in the file’s list of linked files, but no use was found in the places this page looks at';
// the same when the file was not read to the end: a use may be in what was not read
export const LISTED_UNSURE = 'in the file’s list of linked files; no use was found in what was read, but the file was not read to the end, so whether it is used is not known';
// a data connection's source that the connection does not tell apart
export const UNSURE = 'a file or folder, or a server with its instance: the connection does not say which';
export const NOT_WHOLE = 'This file was not read to the end, so a link or a use may be in what was not read.';

// Whether a file was read to the end: not stopped, and no sheet or part left unread, no formula looked at only in part.
// Only then may the page say that no link was found, or that a listed file has no use.
export const readWhole = (f) => !!f.read && !f.stopped && !f.read.partial && !f.read.counts.missingParts && !f.read.counts.unreadSheets && !f.read.counts.longFormulas && !f.read.counts.unsearched;

// The text of a target as shown and saved: as the file writes it (a DDE link as service|topic, as in a formula)
export function targetText(t) {
  if (t.type === 'unknown') return `Unknown (${t.target})`;
  if (t.unread) return `(link ${t.index}: its part is missing from the file)`;
  if (t.noAddress) return `(link ${t.index}: the file does not say where it is)`;
  return t.target;
}

// Every count the reader keeps and its sentence (n: the count); [key, test, words, said first]. The sentences go under
// the table on the page and onto the Notes sheet. (Counts not here: rows, said in the summary line; over, said with the
// limit; hiddenNames, said with the defined names.)
export const NOTES = [
  ['broken', (r) => r.counts.broken, 'References that name a linked file by a number ([n]) that is not in the file’s list: {n}. They are listed as Unknown.', true],
  ['missingParts', (r) => r.counts.missingParts, 'Parts that the workbook names but the file does not hold: {n}. What they held could not be looked at.', true],
  ['unreadSheets', (r) => r.counts.unreadSheets, 'Sheets in the workbook’s list that could not be looked at (no part, or a part of a kind this page does not read): {n}.', true],
  ['noAddress', (r) => r.counts.noAddress, 'Linked files in the workbook’s list that do not say where the file is: {n}.', true],
  ['unsearched', (r) => r.counts.unsearched, 'Parts of the file that could not be searched, because they are damaged or over a limit of this page: {n} ({names}).', true],
  ['longFormulas', (r) => r.counts.longFormulas, 'Formulas longer than 65,536 characters: {n}. Only their first 65,536 characters were looked at.', true],
  ['cut', (r) => r.counts.cut, 'Formulas in this list longer than 255 characters: {n}. They are cut there in the list; the file is not changed.', false],
  ['hiddenNames', (r) => r.counts.hiddenNames, 'Hidden defined names that point at other files: {n}.', false],
  ['web', (r) => r.counts.web, 'Hyperlinks to web pages, mail or other addresses (not files): {n}. They are counted, not listed.', false],
  ['macros', (r) => (r.present.macros ? 1 : 0), 'The workbook holds VBA macros; their code is not read, and a macro can open or link files this list cannot show.', true],
  ['model', (r) => (r.present.model ? 1 : 0), 'The workbook holds a Data Model; the sources of its queries are not read.', true],
  ['query', (r) => (r.present.query && !r.counts.queries ? 1 : 0), 'The workbook holds Power Query queries; the files and addresses they read are not looked at.', true],
  ['queries', (r) => r.counts.queries, 'Data connections of Power Query queries: {n}. The files and addresses the queries read are not looked at.', true],
  ['built', (r) => r.counts.built, 'HYPERLINK formulas whose address is put together from cells or texts: {n}. Where they lead is not known until Excel works them out, so they are counted, not listed.', true],
  ['indirect', (r) => r.counts.indirect, 'Formulas with INDIRECT that take a reference from a text put together, or from one that names another workbook: {n}. They are counted, not listed.', true],
  ['unsure', (r) => r.counts.unsure, 'Data connections whose source may be a file or folder, or a server with its instance: {n}. The connection does not say which, so the source is in the list with that note.', true],
  ['servers', (r) => r.counts.servers, 'Data connections that name no file or address (a database server, or data inside the workbook): {n}. They are counted, not listed.', false],
];
const namesOf = (l) => (l || []).slice(0, 5).join(', ') + ((l || []).length > 5 ? ', …' : '');
export const noteLines = (r) => NOTES.filter(([, test]) => test(r)).map(([, test, words, lead]) => ({ text: words.replace('{n}', Number(test(r)).toLocaleString('en-US')).replace('{names}', () => namesOf(r.unsearched)), lead }));

// The places this page looks at, and the ones it does not (the page lists both; so does the Notes sheet)
export const LOOKED = [
  'cell formulas on every worksheet and Excel 4.0 macro sheet, shared and array formulas included',
  'defined names, hidden ones included',
  'data validation rules and conditional formats, both the older and the newer (Excel 2010) kind',
  'sparklines',
  'charts on sheets and chart sheets, the newer types (waterfall, treemap and others) included: series, titles and labels, linked chart data, and text boxes drawn on a chart',
  'shapes and text boxes: their linked text and the macro they run; pictures of cells (Linked Picture, Camera)',
  'form controls and ActiveX controls: cell link, input range and macro; linked objects (OLE)',
  'the older VML drawing parts, where Excel keeps notes and a second copy of its controls',
  'table column formulas and total row formulas',
  'PivotTable sources, also of caches that no PivotTable uses',
  'data connections and query tables (text files, databases, web queries, .odc files)',
  'sources of Data > Consolidate',
  'hyperlinks to files on cells, shapes and pictures, and HYPERLINK formulas in cells and defined names with the address written in them (web addresses are counted only)',
  'pictures kept in a file outside the workbook',
  'the file’s own list of linked files, with the entries nothing uses',
  'the other parts of the file, slicers and timelines included, for a formula that names a linked file',
];
export const NOT_LOOKED = [
  'VBA macro code',
  'references built from text when the workbook calculates, such as INDIRECT("[Book.xlsx]Sheet1!A1") (counted only): text in quotes is not a reference',
  'where a HYPERLINK formula leads when its address is put together from cells or texts (counted only)',
  'Power Query queries and the Data Model',
  'the text of a database query (its SQL command) and the schema address of an XML map',
  'cell values and comments: a path typed as text is not a link',
  'files embedded inside the workbook',
];
export const FIXED = 'This table is what is written in the file; the file is not changed.';

// ---------- the rows of the saved list ----------
// files: [{ name, read: { targets, counts, present, … }, rows: [row], stopped } | { name, why }]
export const HEAD = ['Target', 'Link type', 'In the file’s list', 'Place type', 'Sheet', 'Place', 'Formula or text', 'Notes'];
export const FILES_HEAD = ['Target', 'Link type', 'Places', 'In the file’s list', 'Notes'];
export const notesOf = (flags, t) => [...flags.map((f) => FLAG[f]), t && t.unsure && UNSURE].filter(Boolean).join('; ');

export function placeRows(files) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    const pre = many ? [f.name] : [];
    if (!f.read) { out.push([...pre, '', '', '', '', '', '', '', 'Not read: ' + f.why]); continue; }
    const tg = f.read.targets;
    const listed = (t) => (t.listed ? 'Yes' : 'No');
    for (const r of f.rows) { const t = tg[r.t]; out.push([...pre, targetText(t), TYPE[t.type] || t.type, listed(t), KIND[r.kind] || r.kind, r.sheet, r.place, r.text, notesOf(r.flags, t)]); }
    const only = readWhole(f) ? LISTED_ONLY : LISTED_UNSURE;
    for (const t of tg) if (t.listed && !t.uses) out.push([...pre, targetText(t), TYPE[t.type] || t.type, listed(t), KIND.listed, '', '', '', only]);
    if (f.stopped) out.push([...pre, '', '', '', '', '', '', '', 'Stopped — partial: the places above were found before Stop.']);
    else if (!readWhole(f)) out.push([...pre, '', '', '', '', '', '', '', NOT_WHOLE]);
  }
  return { header: [...(many ? ['File'] : []), ...HEAD], rows: out };
}
export function fileRows(files) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    if (!f.read) continue;
    const only = readWhole(f) ? LISTED_ONLY : LISTED_UNSURE;
    for (const t of f.read.targets) out.push([...(many ? [f.name] : []), targetText(t), TYPE[t.type] || t.type, String(t.uses), t.listed ? 'Yes' : 'No', t.listed && !t.uses ? only : t.unsure ? UNSURE : '']);
  }
  return { header: [...(many ? ['File'] : []), ...FILES_HEAD], rows: out };
}
const countWords = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export function notesRows(files) {
  const out = [[FIXED], ['']];
  for (const f of files) {
    if (!f.read) { out.push([`${f.name}: not read. ${f.why}`]); continue; }
    out.push([`${f.name}: ${countWords(f.read.counts.rows, 'place', 'places')} pointing at ${countWords(f.read.targets.length, 'file or address', 'files or addresses')}.${f.stopped ? ' Stopped — partial.' : ''}`]);
    if (!readWhole(f)) out.push([NOT_WHOLE]);
    if (f.read.counts.over) out.push([`${f.read.counts.over.toLocaleString('en-US')} places past the ${LIST_LIMIT.toLocaleString('en-US')} this list keeps are counted above but not listed.`]);
    for (const n of noteLines(f.read)) out.push([n.text]);
  }
  out.push([''], ['Looked at:'], ...LOOKED.map((x) => ['- ' + x]), [''], ['Not looked at:'], ...NOT_LOOKED.map((x) => ['- ' + x]));
  return out;
}
export const LIST_LIMIT = READ.rows;

// ---------- CSV ----------
// UTF-8 (byte order mark optional), CRLF after each row; formulas: cells a spreadsheet may take as formulas (src/safe-out.js
// csvFormula), counted for the sentence after saving
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(files, { bom = true, pace = noPace } = {}) {
  const t = placeRows(files);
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
  const places = placeRows(files), targets = fileRows(files), notes = notesRows(files);
  if (places.rows.length + 1 > LIMITS.rows || targets.rows.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = ['Places', 'Files', 'Notes'].map(sheetName);
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${[1, 2, 3].map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, k) => `<sheet name="${xlsxAttr(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${[1, 2, 3].map((k) => `<Relationship Id="rId${k}" Type="${REL}/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId4" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const WIDE = { __proto__: null, File: 28, Target: 50, 'Link type': 16, 'Place type': 18, Sheet: 18, Place: 24, 'Formula or text': 60, Notes: 50, Places: 10, 'In the file’s list': 16 };
  let k = 0;
  for (const t of [places, targets, { header: null, rows: notes }]) {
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

// ---------- the example workbook ----------
// An .xlsx made in the tab for someone with no linked workbook at hand (the page's Try an example workbook): a small
// budget with a link of each common kind to made-up files. No spreadsheet program made it. fflate: the page's ZIP writer.
export const EXAMPLE_NAME = 'example-budget.xlsx';
export function exampleWorkbook(fflate) {
  const O = 'http://schemas.openxmlformats.org/', R = `${O}officeDocument/2006/relationships`, CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const rels = (l) => `<Relationships xmlns="${PKG_REL}">${l.map(([type, target, out], i) => `<Relationship Id="rId${i + 1}" Type="${R}/${type}" Target="${target}"${out ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
  const text = (r, t) => `<c r="${r}" t="inlineStr"><is><t>${t}</t></is></c>`, sum = (r, f, v) => `<c r="${r}"><f>${f}</f><v>${v}</v></c>`, n = (r, v) => `<c r="${r}"><v>${v}</v></c>`;
  const rows = [text('A1', 'Item') + text('B1', 'Last year') + text('C1', 'This year') + text('D1', 'Region'),
    text('A2', 'Rent') + sum('B2', '[1]Annual!$B$2', 12000) + sum('C2', 'B2*(1+Growth)', 12360),
    text('A3', 'Travel') + sum('B3', '[1]Annual!$B$3', 4000) + n('C3', 3500),
    text('A4', 'Total') + sum('B4', 'SUM(B2:B3)', 16000) + sum('C4', 'SUM(C2:C3)', 15860),
    text('A5', 'Notes')];
  const link = `<externalLink xmlns="${NS}" xmlns:r="${R}"><externalBook r:id="rId1"><sheetNames><sheetName val="SHEET"/></sheetNames></externalBook></externalLink>`;
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${O}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/>${[1, 2].map((k) => `<Override PartName="/xl/externalLinks/externalLink${k}.xml" ContentType="${CT}.externalLink+xml"/>`).join('')}</Types>`,
    '_rels/.rels': rels([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets><externalReferences><externalReference r:id="rId3"/><externalReference r:id="rId4"/></externalReferences><definedNames><definedName name="Growth">[2]Rates!$A$1</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml'], ['externalLink', 'externalLinks/externalLink1.xml'], ['externalLink', 'externalLinks/externalLink2.xml']]),
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r}</row>`).join('')}</sheetData><dataValidations count="1"><dataValidation type="list" allowBlank="1" sqref="D2:D3"><formula1>[2]Lists!$A$1:$A$4</formula1></dataValidation></dataValidations><hyperlinks><hyperlink ref="A5" r:id="rId1"/></hyperlinks></worksheet>`,
    'xl/worksheets/_rels/sheet1.xml.rels': rels([['hyperlink', 'file:///C:\\Reports\\notes.docx', 1]]),
    'xl/styles.xml': STYLES.slice(XML_HEAD.length),
    'xl/externalLinks/externalLink1.xml': link.replace('SHEET', 'Annual'),
    'xl/externalLinks/_rels/externalLink1.xml.rels': rels([['externalLinkPath', 'file:///C:\\Reports\\Annual%20report.xlsx', 1]]),
    'xl/externalLinks/externalLink2.xml': link.replace('<sheetName val="SHEET"/>', '<sheetName val="Rates"/><sheetName val="Lists"/>'),
    'xl/externalLinks/_rels/externalLink2.xml.rels': rels([['externalLinkPath', '../Shared/Rates.xlsx', 1]]),
  };
  return fflate.zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, fflate.strToU8(XML_HEAD + v)])));
}
