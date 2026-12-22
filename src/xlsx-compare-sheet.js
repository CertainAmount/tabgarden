// Compare Two Excel Files: the words of the result (kinds of change, notes, what was not compared) and the list of
// differences as a CSV file and as an .xlsx workbook (a Summary sheet, a sheet of differences for each pair of sheets
// with any, a Not compared sheet). No DOM here: the worker (src/xlsx-compare-worker.js) writes the files, the page
// (src/tools/compare-excel-files.js) draws the same rows, and the Node tests (tests/xlsx-compare.mjs) read both. Every
// cell of the .xlsx is a text cell (number format 49): a formula from a workbook is written as its text, never as a
// formula. Writing gives the thread back through the given pace (src/heavy.js) and stops on its Stop.
import { sheetName, LIMITS as XL } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula, uniqueNames } from './safe-out.js';
import { cellName, colName, LIMITS } from './xlsx-compare.js';

const num = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => (n === 1 ? `1 ${one}` : `${num(n)} ${many}`);

// ---------- words ----------
export const KIND_NAME = {
  __proto__: null,
  sheetAdded: 'Sheet added', sheetRemoved: 'Sheet removed', sheetRenamed: 'Sheet renamed',
  colAdded: 'Column added', colRemoved: 'Column removed', rowAdded: 'Row added', rowRemoved: 'Row removed',
  value: 'Value changed', formula: 'Formula changed, same value', both: 'Value and formula changed',
  added: 'Cell added', removed: 'Cell removed', unsure: 'Not compared',
};
// the filter groups of the page, in order, each with its kinds
export const GROUPS = [
  ['values', 'Values', ['value', 'both']],
  ['formulas', 'Formulas', ['formula', 'both']],
  ['cells', 'Cells added or removed', ['added', 'removed']],
  ['lines', 'Rows and columns added or removed', ['rowAdded', 'rowRemoved', 'colAdded', 'colRemoved']],
  ['sheets', 'Sheets added, removed or renamed', ['sheetAdded', 'sheetRemoved', 'sheetRenamed']],
  ['unsure', 'Not compared', ['unsure']],
];
export const NOTE = {
  __proto__: null,
  valueUnsure: 'A formula here has no saved result in the file, so the values were not compared.',
  formulaUnsure: 'A formula here could not be read in full, so the formulas were not compared.',
};
// what each workbook holds that the page does not compare, counted (src/xlsx-compare.js newOther)
// [count, words, how it is read from the counts of one file]
export const OTHER = [
  ['merges', 'Merged ranges', (o) => o.merges], ['comments', 'Notes on cells', (o) => o.comments], ['threads', 'Threaded comments', (o) => o.threads],
  ['charts', 'Charts', (o) => o.charts], ['pictures', 'Pictures', (o) => o.pictures], ['validations', 'Data validation rules', (o) => o.validations],
  ['condFormats', 'Conditional formatting rules', (o) => o.condFormats], ['hyperlinks', 'Links on cells', (o) => o.hyperlinks], ['names', 'Defined names', (o) => o.names],
  ['macros', 'Macros (VBA project)', (o) => o.macros], ['externalLinks', 'Links to other workbooks', (o) => o.externalLinks], ['connections', 'Data connections', (o) => o.connections],
  ['chartSheets', 'Chart sheets', (o) => o.chartSheets], ['otherSheets', 'Other sheets (dialog or macro sheets)', (o) => o.otherSheets],
];
export const NOT_COMPARED_ALWAYS = 'Cell formatting (fonts, fills, borders, column widths and row heights), comments, charts and pictures are not compared; the counts of each kind in the two files are listed.';

// a row of the list: [Sheet, Change, Old cell, New cell, Old value, New value, Old formula, New formula, Note]
export const HEAD = ['Sheet', 'Change', 'Old cell', 'New cell', 'Old value', 'New value', 'Old formula', 'New formula', 'Note'];
const join = (s) => s.join(' · ');
export function rowOf(e) {
  const k = KIND_NAME[e.k] || e.k;
  switch (e.k) {
    case 'sheetAdded': return [e.sheet, k, '', '', '', '', '', '', `${plural(e.n, 'cell', 'cells')} with a value or formula, not listed one by one`];
    case 'sheetRemoved': return [e.sheet, k, '', '', '', '', '', '', `${plural(e.n, 'cell', 'cells')} with a value or formula, not listed one by one`];
    case 'sheetRenamed': return [e.sheet, k, '', '', e.from, e.to, '', '', e.caseOnly ? 'Only capital letters differ' : 'Paired by the cells the two sheets share'];
    case 'rowAdded': return [e.sheet, k, '', `row ${num(e.nr + 1)}`, '', join(e.sample), '', '', plural(e.n, 'cell', 'cells')];
    case 'rowRemoved': return [e.sheet, k, `row ${num(e.or + 1)}`, '', join(e.sample), '', '', '', plural(e.n, 'cell', 'cells')];
    case 'colAdded': return [e.sheet, k, '', `column ${colName(e.nc)}`, '', join(e.sample), '', '', plural(e.n, 'cell', 'cells')];
    case 'colRemoved': return [e.sheet, k, `column ${colName(e.oc)}`, '', join(e.sample), '', '', '', plural(e.n, 'cell', 'cells')];
    default: return [e.sheet, k, e.k === 'added' ? '' : cellName(e.or, e.oc), e.k === 'removed' ? '' : cellName(e.nr, e.nc), e.ov, e.nv, e.of, e.nf, e.note ? NOTE[e.note] : ''];
  }
}

// the sentences of a sheet pair's line
export function sheetLine(s) {
  const c = s.counts || {};
  if (s.status === 'added') return `“${s.new}”: added in the newer file (${plural(s.cells, 'cell', 'cells')}).`;
  if (s.status === 'removed') return `“${s.old}”: not in the newer file (it had ${plural(s.cells, 'cell', 'cells')}).`;
  const name = s.old !== s.new ? `“${s.old}” → “${s.new}”` : `“${s.new}”`;
  const parts = [];
  const cellsChanged = (c.value || 0) + (c.formula || 0) + (c.both || 0) + (c.added || 0) + (c.removed || 0);
  if (cellsChanged) parts.push(plural(cellsChanged, 'cell changed', 'cells changed'));
  if (c.rowAdded) parts.push(plural(c.rowAdded, 'row added', 'rows added'));
  if (c.rowRemoved) parts.push(plural(c.rowRemoved, 'row removed', 'rows removed'));
  if (c.colAdded) parts.push(plural(c.colAdded, 'column added', 'columns added'));
  if (c.colRemoved) parts.push(plural(c.colRemoved, 'column removed', 'columns removed'));
  if (c.unsure) parts.push(plural(c.unsure, 'cell not compared', 'cells not compared'));
  if (c.noValueBoth) parts.push(`${plural(c.noValueBoth, 'cell', 'cells')} with the same formula and no saved result in either file (${c.noValueBoth === 1 ? 'its value' : 'their values'} not compared)`);
  const head = parts.length ? `${name}: ${parts.join(', ')}.` : `${name}: no difference in values or formulas.`;
  return head;
}
// how the rows of a pair were lined up, said when it is not the plain case
export function howLine(s) {
  const out = [];
  if (s.renamed === 'case') out.push(`“${s.old}” and “${s.new}” differ only in capital letters, so they were compared as one sheet.`);
  else if (s.renamed === 'content') out.push(`“${s.old}” was compared with “${s.new}”: the names differ, and half or more of their cells are the same.`);
  if (s.fell === 'rows' || s.fell === 'cols') out.push(`“${s.new}”: the two versions differ in so many places that lining up its ${s.fell === 'rows' ? 'rows' : 'columns'} would take more than ${num(LIMITS.align)} steps, so its cells were compared by position (row 5 with row 5). Rows or columns put in show as changed cells under them.`);
  if (s.rough) out.push(`“${s.new}”: a long run of changed rows was paired in order, not by likeness, to keep within the steps this page takes.`);
  if (s.keyMissing) out.push(`“${s.new}”: the key column has no matching column in the older file, so rows were compared by position (row 5 with row 5).`);
  if (s.dupKeys) out.push(`“${s.new}”: ${plural(s.dupKeys, 'key value appears', 'key values appear')} more than once; rows with the same key were paired in the order they come.`);
  if (s.moved) out.push(`“${s.new}”: ${plural(s.moved, 'row is', 'rows are')} in another place than in the older file (found by the key; a move is not listed as a change).`);
  if (s.counts && s.counts.shownOnly) out.push(`“${s.new}”: ${plural(s.counts.shownOnly, 'cell holds', 'cells hold')} the same value shown another way (number or date format); not listed, as formats are not compared.`);
  return out;
}
// lines about reading (counted in src/xlsx-compare.js newNotes), for one file
export function readLines(n, file) {
  const out = [];
  if (n.noValue) out.push(`${file}: ${plural(n.noValue, 'formula has', 'formulas have')} no saved result; ${n.noValue === 1 ? 'its value was' : 'their values were'} not compared (open the file in Excel and save it to store the results).`);
  if (n.formulaCut) out.push(`${file}: ${plural(n.formulaCut, 'formula is', 'formulas are')} longer than ${num(LIMITS.formula)} characters and ${n.formulaCut === 1 ? 'was' : 'were'} not compared.`);
  if (n.formulaUnread) out.push(`${file}: ${plural(n.formulaUnread, 'formula', 'formulas')} could not be read as text (a part this page does not read); ${n.formulaUnread === 1 ? 'it was' : 'they were'} not compared.`);
  if (n.sharedUnknown) out.push(`${file}: ${plural(n.sharedUnknown, 'cell names', 'cells name')} a shared formula whose first cell is missing; not compared.`);
  if (n.dataTables) out.push(`${file}: ${plural(n.dataTables, 'cell is', 'cells are')} part of a data table (What-If Analysis); ${n.dataTables === 1 ? 'its formula is' : 'their formulas are'} not compared.`);
  if (n.textCut) out.push(`${file}: ${plural(n.textCut, 'text is', 'texts are')} longer than 32,767 characters, the most a cell holds, and ${n.textCut === 1 ? 'was' : 'were'} read to that length.`);
  if (n.outside) out.push(`${file}: ${plural(n.outside, 'cell or row', 'cells or rows')} outside the sheet’s 1,048,576 rows and 16,384 columns ${n.outside === 1 ? 'was' : 'were'} left out.`);
  if (n.badNumbers) out.push(`${file}: ${plural(n.badNumbers, 'cell holds', 'cells hold')} a number Excel would not save; read as text.`);
  return out;
}

// the counts of what was not compared, as rows [what, older, newer]
export function otherRows(a, b) {
  const out = [];
  for (const [, w, of] of OTHER) { const x = of(a) || 0, y = of(b) || 0; if (x || y) out.push([w, x, y]); }
  return out;
}

// ---------- the saved files ----------
// CSV: UTF-8 (byte order mark optional), CRLF after each row, one table with the Sheet column. formulas: cells a
// spreadsheet may take as formulas (src/safe-out.js csvFormula), counted for the sentence after saving.
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(list, { bom = true, pace = noPace } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = HEAD.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const e of list) {
    if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: list.length });
    n++;
    const r = rowOf(e);
    for (const v of r) if (v && csvFormula(v)) formulas++;
    buf += r.map((c) => csvCell(String(c))).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas, rows: list.length };
}

// .xlsx: Summary, then a sheet for each pair of sheets with a difference (at most SHEETS; the rest go on one sheet
// named More differences), then Not compared. Styles: 0 General, 1 text (49), 2 bold text.
export const SHEETS = 100;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= XL.cell) return { s: v, cut: false }; let n = XL.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return { s: v.slice(0, n), cut: true }; };
const WIDE = { __proto__: null, Sheet: 18, Change: 22, 'Old cell': 10, 'New cell': 10, 'Old value': 28, 'New value': 28, 'Old formula': 32, 'New formula': 32, Note: 48 };

// summary rows (one column of sentences, then the not-compared table): made by the worker from the result
export function summaryRows(r, names) {
  const out = [[`Older file: ${names.old}`], [`Newer file: ${names.new}`], [`Rows matched: ${r.mode === 'key' ? `by the values in column ${colName(r.key)}` : r.mode === 'position' ? 'by position' : 'automatically (rows put in or taken out are lined up)'}`], ['']];
  const total = r.list.length + r.over;
  out.push([`Differences listed: ${num(total)}${r.over ? ` (the first ${num(r.list.length)} are in this file; ${num(r.over)} more were counted)` : ''}.`], ['']);
  for (const s of r.sheets) out.push([sheetLine(s)]);
  const how = r.sheets.flatMap(howLine);
  if (how.length) { out.push(['']); for (const x of how) out.push([x]); }
  const reads = [...readLines(r.notes.old, names.old), ...readLines(r.notes.new, names.new)];
  if (r.extra.unsureValue || r.extra.unsureFormula) reads.push(`Cells not compared, or compared on one side only: ${num(r.extra.unsureValue)} with no saved result, ${num(r.extra.unsureFormula)} with a formula not read in full.`);
  if (reads.length) { out.push(['']); for (const x of reads) out.push([x]); }
  if (r.notWorksheets.old.length || r.notWorksheets.new.length) out.push([''], [`Sheets that are not worksheets (not compared): older ${r.notWorksheets.old.length ? r.notWorksheets.old.join(', ') : 'none'}; newer ${r.notWorksheets.new.length ? r.notWorksheets.new.join(', ') : 'none'}.`]);
  out.push([''], [NOT_COMPARED_ALWAYS]);
  return out;
}

export async function xlsxBlob(r, names, { fflate, pace = noPace, info = null } = {}) {
  if (!fflate) throw new Error('no zip engine');
  // the sheets of the file: Summary, one per pair of sheets with differences (by the new name, or the old one for a
  // removed sheet), More differences, Not compared
  const bySheet = new Map();
  for (const e of r.list) { if (!bySheet.has(e.sheet)) bySheet.set(e.sheet, []); bySheet.get(e.sheet).push(e); }
  const own = [...bySheet.keys()].slice(0, SHEETS), rest = [...bySheet.keys()].slice(SHEETS);
  const base = ['Summary', ...own, ...(rest.length ? ['More differences'] : []), 'Not compared'];
  const outNames = uniqueNames(base.map((n) => sheetName(n + '.x'))).map((n) => (n.length > 31 ? n.slice(0, 31) : n));
  const tables = [
    { name: outNames[0], head: null, rows: summaryRows(r, names) },
    ...own.map((s, k) => ({ name: outNames[k + 1], head: HEAD, list: bySheet.get(s) })),
    ...(rest.length ? [{ name: outNames[own.length + 1], head: HEAD, list: rest.flatMap((s) => bySheet.get(s)) }] : []),
    { name: outNames[outNames.length - 1], head: ['What', 'Older file', 'Newer file'], rows: [...otherRows(r.other.old, r.other.new).map((x) => x.map(String)), [], [NOT_COMPARED_ALWAYS]] },
  ];
  let cut = 0;
  const cell = (ref, v, head) => { const f = fit(String(v)); if (f.cut) cut++; const s = f.s; return `<c r="${ref}" t="inlineStr" s="${head ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(s)}</t></is></c>`; };
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const ks = tables.map((t, k) => k + 1);
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${ks.map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${tables.map((t, k) => `<sheet name="${xlsxAttr(t.name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${ks.map((k) => `<Relationship Id="rId${k}" Type="${REL}/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId${ks.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const total = r.list.length;
  let done = 0;
  for (const [k, t] of tables.entries()) {
    const part = new fflate.ZipDeflate(`xl/worksheets/sheet${k + 1}.xml`, { level: 6 }); zip.add(part);
    const cols = t.head ? t.head.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 16}" customWidth="1"/>`).join('') : '<col min="1" max="1" width="120" customWidth="1"/>';
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}">${t.head ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}<cols>${cols}</cols><sheetData>`;
    let y = 0;
    const rowXml = (cells, head) => { y++; let s = `<row r="${y}">`; for (let i = 0; i < cells.length; i++) if (cells[i] !== '' && cells[i] !== undefined) s += cell(colName(i) + y, cells[i], head); return s + '</row>'; };
    if (t.head) xml += rowXml(t.head, true);
    const rows = t.rows || t.list;
    if (rows.length + 1 > XL.rows) throw new RangeError('rows');
    for (const x of rows) {
      if (t.list) { if ((done & 1023) === 0) await pace({ what: 'save', done, total }); done++; }
      xml += rowXml(t.list ? rowOf(x) : x);
      if (xml.length >= 1 << 20) { part.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
    }
    part.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  if (info) { info.cut = cut; info.sheets = tables.map((t) => t.name); }
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
