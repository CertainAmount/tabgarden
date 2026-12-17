// PDF Form Data to Excel: from what src/pdf-forms-read.js gives for each file to one table, and that table to a CSV or
// an .xlsx workbook (a Forms or Fields sheet, and a Summary sheet). No DOM here: the page
// (src/tools/pdf-form-data-to-excel.js) and the Node tests (tests/pdf-forms.mjs) both use it.
//   one row per form (the default): File, Pages, Fields, Notes, then one column for each field name, in the order the
//     names first come in the files (all files' names together; a file without one of them has the cell empty and
//     Notes says how many it lacks)
//   one row per field: File, Field, Type, Value, Shown as, Page, Notes
// A file that was not read keeps its row, with the reason in Notes. Every cell of the .xlsx is a text cell (number
// format 49): a value that starts with = stays text, 00123 keeps its zeros; nothing becomes a link or a formula.
// Building and writing give the thread back through the page's pace (src/heavy.js pacer) and stop on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';

export const KIND = { text: 'Text', check: 'Check box', radio: 'Radio buttons', combo: 'Drop-down', list: 'List', sig: 'Signature', other: 'No type', xfa: 'XFA data' };
export const FIXED = ['File', 'Pages', 'Fields', 'Notes'];
export const FIELD_HEAD = ['File', 'Field', 'Type', 'Value', 'Shown as', 'Page', 'Notes'];
// what a field's note says in the saved file (Notes), and the page's sentence for how many fields have it, in the order
// said: [flag, words in Notes, string key in tools.mjs, said first (the copy changes or may differ from the screen)]
export const FIELD_FLAGS = [
  ['as-differs', 'the stored value is used; the box on the page is shown the other way', 'pfSayAsDiffers', true],
  ['from-appearance', 'no stored value; read from how the box is shown', 'pfSayFromAppearance', true],
  ['from-index', 'no stored value; read from the chosen positions of the list', 'pfSayFromIndex', true],
  ['same-name-differs', 'other fields of the same name hold other values; the first is used', 'pfSaySameName', true],
  ['xfa-differs', 'the XFA data of the file stores another value for this field (a display format can make the two look the same on the form); the AcroForm value is used', 'pfSayXfaDiffers', true],
  ['odd-text', 'the text in the file is not whole; a broken last character was left out', 'pfSayOddText', true],
  ['rich-only', 'only formatted text in the file; its plain text is used', 'pfSayRich', false],
  ['formatted', 'the form shows this value through a format script (dates, numbers); here it is as stored', 'pfSayFormatted', false],
  ['shown-differs', 'the stored value; the list shows it as other text (Shown as, in one row per field)', 'pfSayShown', false],
  ['unnamed', 'the field has no name in the file', 'pfSayUnnamed', false],
];
const FLAG_WORDS = Object.fromEntries(FIELD_FLAGS.map(([f, w]) => [f, w]));
// what is said about a whole file, in Notes and on the Summary sheet (the page says the same in its notes):
// [test on the read, words, string key in tools.mjs, said first]
export const FILE_NOTES = [
  ['noFields', 'no form fields to read: the form may have been flattened (its answers printed into the page), or it is a scan', 'pfSayNoFields', true],
  ['xfaOnly', 'an XFA form without AcroForm fields: the values are read from its XFA data as stored, each named by the elements that hold it; no field type, script or layout of the form is read', 'pfSayXfaOnly', true],
  ['xfaNoData', 'an XFA form without AcroForm fields, and its XFA data holds no filled-in value', 'pfSayXfaNoData', true],
  ['xfaDamaged', 'its XFA data could not be read: its XML is damaged or a stream of it could not be unpacked', 'pfSayXfaDamaged', true],
  ['xfaTooLarge', 'its XFA data was not read, as it is over a limit this page sets: more than 16 MiB of text, 80,000 elements, elements nested more than 256 deep, 20,000 values, 8 MiB of value text in one file (counted with its AcroForm fields), a name of more than 1,000 characters (4,000 with the groups above it) or 2 MiB of names together, or more than 64 MiB unpacked from one file', 'pfSayXfaTooLarge', true],
  ['xfaMixed', 'text in the XFA data beside other elements, not the value of one field, not read: {n}', 'pfSayXfaMixed', true],
  ['xfaRenamed', 'values in the XFA data whose name came out the same as another\'s (an element name with a period in it), kept and named with (2), (3) and so on: {n}', 'pfSayXfaRenamed', true],
  ['xfaDynamic', 'also holds a dynamic XFA form; the values here are its AcroForm fields, which may be empty or out of date', 'pfSayXfaDynamic', true],
  ['xfa', 'also holds an XFA form; the values here are its AcroForm fields, which a program that fills the XFA form may not keep up to date', 'pfSayXfa', true],
  ['orphanWidgets', 'form boxes on the pages that the form does not list, not read: {n}', 'pfSayOrphans', true],
  ['pushButtons', 'buttons left out (they hold no value): {n}', 'pfSayButtons', false],
  ['loops', 'fields listed twice in the form, read once: {n}', 'pfSayLoops', false],
  ['xfaUnmatched', 'AcroForm fields not compared with the XFA data (no value or two values of the same name there, or a check box, radio button, drop-down or list value that needs the form\'s template to be told): {n}', 'pfSayXfaUnmatched', false],
  ['repaired', 'the file is cut off or damaged; its parts were found by searching it, so these values may not be from its last save', 'pfSayRepaired', true],
  ['encrypted', 'encrypted, opens without a password and allows copying, so its values were read', 'pfSayEncrypted', false],
];
const fileTest = {
  noFields: (r) => !r.fields.length && !r.xfa ? 1 : 0,
  xfaOnly: (r) => (r.fromXfa ? 1 : 0),
  xfaNoData: (r) => (!r.fields.length && r.xfa && (r.xfaData === 'none' || r.xfaData === 'read') ? 1 : 0),
  xfaDamaged: (r) => (r.xfa && r.xfaData === 'damaged' ? 1 : 0),
  xfaTooLarge: (r) => (r.xfa && r.xfaData === 'too-large' ? 1 : 0),
  xfaMixed: (r) => r.counts.xfaMixed || 0,
  xfaDynamic: (r) => (r.fields.length && !r.fromXfa && r.xfaDynamic ? 1 : 0),
  xfa: (r) => (r.fields.length && !r.fromXfa && r.xfa && !r.xfaDynamic ? 1 : 0),
  xfaUnmatched: (r) => r.counts.xfaUnmatched || 0,
  xfaRenamed: (r) => r.counts.xfaRenamed || 0,
  orphanWidgets: (r) => r.counts.orphanWidgets, pushButtons: (r) => r.counts.pushButtons, loops: (r) => r.counts.loops,
  repaired: (r) => (r.repaired ? 1 : 0), encrypted: (r) => (r.encrypted ? 1 : 0),
};
// counts of the reader that are not said, with why (tests/pdf-forms.mjs checks every count is said or here)
export const COUNTS_NOT_SAID = { text: 'a running total for the limit LIMITS.text; over it the file is refused in a sentence (pfTextLimit)' };
export const fileCount = (key, r) => fileTest[key](r);
export const MISSING_WORDS = 'fields of this table not in this file (their cells are empty): {n}';
const fill = (s, n) => s.replace('{n}', n.toLocaleString('en-US'));

// the notes of one read file (lead: true, the notes said first: what the copy leaves out or may show differently;
// false, the others; none: all, first ones first), and each field note with the names of the fields it is about
export function fileNotes(r, lead) {
  const out = [];
  for (const [k, w, , first] of FILE_NOTES) { const n = fileTest[k](r); if (n && (lead === undefined || lead === first)) out.push(fill(w, n)); }
  return lead === undefined ? [...fileNotes(r, true), ...fileNotes(r, false)] : out;
}
export function fieldNotes(fields, lead) {
  const out = [];
  for (const [f, w, , first] of FIELD_FLAGS) {
    if (lead !== undefined && lead !== first) continue;
    const names = fields.filter((x) => x.flags.includes(f)).map((x) => x.name);
    if (names.length) out.push(`${names.join(', ')}: ${w}`);
  }
  return out;
}

// docs: [{ name, read }] (read: the reader's form) or [{ name, why }] (not read: the page's sentence)
// Cells are strings or numbers. pace: the page's pacer (every few hundred rows). 'form' needs the union of names: the
// columns are counted while it is made.
export async function table(docs, { view = 'form', pace = noPace } = {}) {
  let k = 0;
  const step = async (total) => { k++; await pace({ what: 'table', done: k, total }); }; // (each row: a row can hold thousands of cells; pace gives the thread back only when its slice is up)
  if (view === 'field') {
    const rows = [];
    for (const d of docs) {
      await step(docs.length);
      if (!d.read) { rows.push([d.name, '', '', '', '', '', d.why]); continue; }
      const notes = fileNotes(d.read).join('; ');
      if (!d.read.fields.length) { rows.push([d.name, '', '', '', '', '', notes]); continue; }
      for (const f of d.read.fields) rows.push([d.name, f.name, KIND[f.kind] || f.kind, f.value, f.shown, f.page, f.flags.map((x) => FLAG_WORDS[x]).join('; ')]);
      if (notes) rows[rows.length - d.read.fields.length][6] = [notes, rows[rows.length - d.read.fields.length][6]].filter(Boolean).join('; ');
    }
    return { header: FIELD_HEAD.slice(), rows, length: rows.length, view, fields: 0, missingRows: 0, renamed: 0 };
  }
  const index = new Map(), names = [];
  for (const d of docs) if (d.read) for (const f of d.read.fields) if (!index.has(f.name)) { index.set(f.name, FIXED.length + names.length); names.push(f.name); }
  const width = FIXED.length + names.length, rows = [];
  let missingRows = 0;
  for (const d of docs) {
    await step(docs.length);
    const row = new Array(width).fill('');
    row[0] = d.name;
    if (!d.read) { row[3] = d.why; rows.push(row); continue; }
    row[1] = d.read.pages; row[2] = d.read.fields.length;
    for (const f of d.read.fields) row[index.get(f.name)] = f.value;
    const missing = names.length - d.read.fields.length;
    const notes = [...fileNotes(d.read, true), ...(missing > 0 && d.read.fields.length ? [fill(MISSING_WORDS, missing)] : []), ...fieldNotes(d.read.fields, true), ...fieldNotes(d.read.fields, false), ...fileNotes(d.read, false)];
    if (missing > 0 && d.read.fields.length) missingRows++;
    row[3] = notes.join('; ');
    rows.push(row);
  }
  // a field named like one of the first four columns gets " (field)" after its name in the header, so a column found
  // by its heading is never ambiguous (a review of 2026-12-03); counted for the page's note
  const taken = new Set(names);
  let renamed = 0;
  const heads = names.map((n) => { if (!FIXED.includes(n)) return n; renamed++; let h = n + ' (field)'; while (taken.has(h)) h += ' (field)'; taken.add(h); return h; });
  return { header: [...FIXED, ...heads], rows, length: rows.length, view, fields: names.length, missingRows, renamed };
}

// Counts for the Summary sheet and the line above the table
export function summary(docs) {
  let read = 0, left = 0, forms = 0, fields = 0, filled = 0;
  const perFile = [];
  for (const d of docs) {
    if (!d.read) { left++; perFile.push([d.name, '', '', '', d.why]); continue; }
    read++;
    const n = d.read.fields.length, full = d.read.fields.filter((f) => f.value !== '' && f.value !== 'Off' && f.value !== 'Not signed').length;
    if (n) forms++;
    fields += n; filled += full;
    perFile.push([d.name, d.read.pages, n, full, fileNotes(d.read).join('; ')]);
  }
  return { files: docs.length, read, left, forms, fields, filled, perFile };
}

// Rows of the first sheet (2 = the first file) that hold a cell longer than an Excel cell holds
export function longCells(t) {
  const at = [];
  for (let i = 0; i < t.rows.length; i++) for (const c of t.rows[i]) if (typeof c === 'string' && c.length > LIMITS.cell) { at.push(i + 2); break; }
  return at;
}

// CSV: UTF-8 (byte order mark optional), CRLF after each row; formulas: cells a spreadsheet may take as formulas
// (src/safe-out.js csvFormula), counted for the sentence after saving
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(t, { bom = true, pace = noPace } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  await pace({ what: 'save', done: 0, total: t.rows.length });
  for (const r of t.rows) {
    await pace({ what: 'save', done: n, total: t.rows.length });
    n++;
    const s = r.map((c) => String(c));
    for (const v of s) if (v && csvFormula(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  for (const h of t.header) if (h && csvFormula(h)) formulas++;
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 text with wrapping, 3 bold text.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
// every cell is text (pages and counts too: what the page shows), with wrapping when it holds a line break
const cell = (ref, v, head) => { const s = String(v); return `<c r="${ref}" t="inlineStr" s="${head ? 3 : s.includes('\n') ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`; };

export async function xlsxBlob(t, sum, { fflate, pace = noPace } = {}) {
  if (!fflate) throw new Error('no zip engine');
  if (t.length + 1 > LIMITS.rows) throw new RangeError('rows');
  if (t.header.length > LIMITS.cols) throw new RangeError('cols');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const first = sheetName(t.view === 'field' ? 'Fields' : 'Forms');
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${xlsxAttr(first)}" sheetId="1" r:id="rId1"/><sheet name="Summary" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const sheet = new fflate.ZipDeflate('xl/worksheets/sheet1.xml', { level: 6 }); zip.add(sheet);
  const WIDE = { __proto__: null, File: 28, Notes: 50, Field: 30, Value: 30, 'Shown as': 20, Type: 14 };
  const cols = t.header.map((h, i) => (i < FIXED.length || t.view === 'field' ? `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 8}" customWidth="1"/>` : '')).join('');
  const letters = t.header.map((h, i) => colName(i));
  const rowXml = (cells, n, head) => {
    let s = `<row r="${n}">`;
    for (let i = 0; i < cells.length; i++) if (cells[i] !== '') s += cell(letters[i] + n, cells[i], head);
    return s + '</row>';
  };
  let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>`;
  xml += rowXml(t.header, 1, true);
  let n = 1;
  await pace({ what: 'save', done: 0, total: t.rows.length });
  for (const r of t.rows) {
    await pace({ what: 'save', done: n - 1, total: t.rows.length });
    xml += rowXml(r, ++n);
    if (xml.length >= 1 << 20) { sheet.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
  }
  sheet.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  const s2 = new fflate.ZipDeflate('xl/worksheets/sheet2.xml', { level: 6 }); zip.add(s2);
  let y = 0;
  const line = (cells, head) => { y++; return `<row r="${y}">` + cells.map((c, i) => (c === '' ? '' : cell(colName(i) + y, c, head))).join('') + '</row>'; };
  let x2 = `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="4" width="12" customWidth="1"/><col min="5" max="5" width="80" customWidth="1"/></cols><sheetData>`;
  x2 += line(['Files chosen', sum.files]) + line(['Files read', sum.read]) + line(['Files not read', sum.left]) + line(['Files with form fields', sum.forms]) + line(['Fields (all files)', sum.fields]) + line(['Fields with a value', sum.filled]);
  x2 += line(['Values are as stored in each file: no script of the form was run, and signatures were not checked.']);
  y++; x2 += line(['File', 'Pages', 'Fields', 'With a value', 'Notes'], true);
  for (const row of sum.perFile) x2 += line(row);
  s2.push(enc.encode(x2 + '</sheetData></worksheet>'), true);
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
