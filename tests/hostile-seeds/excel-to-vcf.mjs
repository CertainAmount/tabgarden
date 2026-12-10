// Hostile seed of excel-to-vcf (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat, utf8Of } from './common.mjs';
import { pageCode } from './limits.mjs';
import { over as sheetOver, book } from './xlsx-to-csv.mjs';
import * as sheetRead from '../../src/sheet-read/index.js';
import { openTable, SheetError, width, MAX_BYTES, MAX_ROWS, MAX_COLS } from '../../src/contacts-sheet.js';
import { sheetLimit, overLimit } from '../../src/sheet-limits.js';
import { LIMITS as SHEET_LIMITS } from '../../src/sheet-read/xlsx.js';
import { ZIP_LIMITS } from '../../src/sheet-read/zip.js';
import { XML_LIMITS } from '../../src/sheet-read/xml.js';

// ---------- over the limits (tests/hostile.mjs over) ----------
// The shared reader opens the workbook (the declared reader); then, as the page does, the table is opened and its first
// sheet read (src/contacts-sheet.js openTable, load), and the page says what it refused or left out
// (src/tools/excel-to-vcf.js refusal, readNotes, colsNote). The inputs over the shared reader's limits are those of
// Excel to CSV (tests/hostile-seeds/xlsx-to-csv.mjs), which reads with the same reader.
const table = async (doc, input) => {
  try {
    const t = await openTable(new Blob([input]), { sheetRead, name: 'a.xlsx' });
    return { table: t, data: await t.load(0) };
  } catch (e) { if (e instanceof SheetError) return { error: e }; throw e; }
};
const page = () => pageCode('excel-to-vcf', ['limitWords', 'refusal', 'OUTSIDE', 'readNotes', 'colsNote'], { SheetError, MAX_BYTES, MAX_ROWS, MAX_COLS, sheetLimit, overLimit, width, LIM: { sheet: SHEET_LIMITS, zip: ZIP_LIMITS, xml: XML_LIMITS } });
const opening = () => pageCode('excel-to-vcf', ['openChosen'], { SheetError, openTable, LIM: {}, loadSheetRead: async () => sheetRead, loadLimits: async () => ({ sheet: SHEET_LIMITS, zip: ZIP_LIMITS, xml: XML_LIMITS }) });
const said = async (o) => {
  const P = await page(), f = { name: 'a.xlsx' };
  if (o.refused) return P.refusal(typeof o.error === 'string' ? new SheetError('book', { error: o.error, detail: o.value && o.value.detail }) : o.error, f);
  const v = o.value;
  return v && v.data ? [...P.readNotes(v).left, P.colsNote(v.data.rows)].filter(Boolean).join(' ') || null : null;
};
// (the text cut said in this page's words, the sheet with too many merged ranges read in part; rows past the last row
// and cells past the last column each said as what they are, 2026-12-10: both were cells or rows)
const WHAT = { 'LIMITS.text': 'were longer than the', 'LIMITS.merges': 'stopped early (it has more merged ranges', 'LIMITS.rows': 'rows past row', 'LIMITS.cols': 'cells past column' };
const fromSheet = (k) => { const c = sheetOver.cases[k]; return typeof c === 'string' ? c : { ...c, ...(WHAT[k] ? { what: WHAT[k] } : {}), after: table, says: said }; };
// rows of contacts: a column of names, n rows under it; cols columns in the first row
const rowsBook = (n) => book({ data: '<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row>' + Array.from({ length: n }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>${i}</v></c></row>`).join('') });
const colsBook = (n) => book({ data: `<row r="1">${Array.from({ length: n }, (_, i) => `<c r="${colOf(i + 1)}1"><v>${i}</v></c>`).join('')}</row>` });
const colOf = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export const over = {
  limits: [...sheetOver.limits, 'src/contacts-sheet.js#MAX_BYTES', 'src/contacts-sheet.js#MAX_ROWS', 'src/contacts-sheet.js#MAX_COLS'],
  // the page's own opening of a chosen file (src/tools/excel-to-vcf.js openChosen, which choose() calls), on a stand-in of
  // a workbook (2026-12-10 review, second: openTable alone was run, so a read the page put before it passed)
  sizeFirst: { MAX_BYTES: { what: 'this page reads.', name: 'a.xlsx', head: new Uint8Array([0x50, 0x4b, 3, 4]), check: async (file) => { const P = await page(), O = await opening(); try { await O.openChosen(file, {}); return null; } catch (e) { if (e instanceof SheetError) return P.refusal(e, file); throw e; } } } },
  cases: {
    ...Object.fromEntries(Object.keys(sheetOver.cases).map((k) => [k, fromSheet(k)])),
    MAX_BYTES: 'skip: more than 100 MB of input would be needed (100 MiB); the page refuses a file over it from its size before reading it',
    MAX_ROWS: { what: 'rows of contacts in this sheet', code: 'rows', make: () => rowsBook(MAX_ROWS + 1), after: table, says: said },
    // a first row two columns wider than those offered: said under the table (under: as many as are offered)
    MAX_COLS: { cut: true, what: 'columns are offered', make: () => colsBook(MAX_COLS + 2), under: () => colsBook(MAX_COLS), after: table, says: said },
  },
};
// Excel: a workbook with one sheet, the body as a text cell under a Name heading
export function xlsx(body) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: cat('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>', utf8Of(body), '</t></is></c></row></sheetData></worksheet>') },
  ]);
}
