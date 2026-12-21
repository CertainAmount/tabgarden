// Hostile seed of excel-to-markdown (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with a header
// row, and the hostile body as the text of one inline-string cell (with a bold run before it), which
// src/xlsx-markdown.js readBook keeps with its runs; render writes it into the table (escaped, its marks placed).
import { deflateRawSync, crc32 as zcrc } from 'node:zlib';
import { zip, cat, utf8Of, le16, le32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, render } from '../../src/xlsx-markdown.js';
import { LIMITS as SHEET_LIMITS } from '../../src/sheet-read/xlsx.js';
import { ZIP_LIMITS } from '../../src/sheet-read/zip.js';
import { XML_LIMITS } from '../../src/sheet-read/xml.js';
import { sheetLimit, overLimit } from '../../src/sheet-limits.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const X = '<?xml version="1.0" encoding="UTF-8"?>';
const SHEET_HEAD = `${X}<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>`;
const PARTS = [
  { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
  { name: '_rels/.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
];
const HEAD_ROW = '<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Text</t></is></c></row>';
export function markdownBook(body, { rows = '', tail = '' } = {}) {
  return zip([...PARTS, { name: 'xl/worksheets/sheet1.xml', data: cat(SHEET_HEAD, HEAD_ROW, '<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="B2" t="inlineStr"><is><r><rPr><b/></rPr><t>a</t></r><r><t xml:space="preserve">', utf8Of(body), '</t></r></is></c></row>', rows, '</sheetData>', tail, '</worksheet>') }]);
}

// ---------- over the limits of src/xlsx-markdown.js (tests/hostile.mjs over) ----------
const te = new TextEncoder(), b = (s) => te.encode(s);
// the workbook with its sheet deflated (a sheet that unpacks past a limit while the file stays small)
function deflatedBook(sheet) {
  const local = [], central = []; let off = 0;
  for (const { name, data } of [...PARTS.map((p) => ({ name: p.name, data: b(p.data) })), { name: 'xl/worksheets/sheet1.xml', data: sheet }]) {
    const n = b(name), d = new Uint8Array(deflateRawSync(data)), crc = zcrc(data) >>> 0;
    const head = cat([0x50, 0x4b, 3, 4], le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(d.length), le32(data.length), le16(n.length), le16(0), n);
    central.push(cat([0x50, 0x4b, 1, 2], le16(20), le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(d.length), le32(data.length), le16(n.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(off), n));
    local.push(head, d); off += head.length + d.length;
  }
  const cd = cat(...central);
  return cat(...local, cd, [0x50, 0x4b, 5, 6], le16(0), le16(0), le16(central.length), le16(central.length), le32(cd.length), le32(off), le16(0));
}
// a sheet of k rows of `per` cells each (numbers), deflated
function cellsBook(k, per, more = '') {
  const parts = [SHEET_HEAD];
  const cols = Array.from({ length: per }, (_, j) => String.fromCharCode(65 + j));
  for (let r = 1; r <= k; r++) parts.push(`<row r="${r}">${cols.map((c) => `<c r="${c}${r}"><v>1</v></c>`).join('')}</row>`);
  parts.push('</sheetData>', more, '</worksheet>');
  return deflatedBook(b(parts.join('')));
}
// the page's sentences (src/tools/excel-to-markdown.js): a refusal (refusal()) and the notes of a table (notesOf())
const page = () => pageCode('excel-to-markdown', ['MB', 'QUIET', 'KIND', 'mib', 'limitWords', 'refusal', 'plural', 'where', 'notesOf'], { LIMITS, SHEET_LIMITS, ZIP_LIMITS, XML_LIMITS, sheetLimit, overLimit });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).refusal('a.xlsx', e) : null; };
// the summary the page gets of a book (src/xlsx-markdown.js summaryOf), for the notes
const notes = (what) => async (o) => {
  const v = o.value;
  if (!v || v.error || !v.book) return null;
  const p = await page();
  const s = p.notesOf(v.summary, v.result, v.options);
  return [...s.first, ...s.rest].find((t) => t.includes(what)) || null;
};
const rendered = async (book) => {
  const { summaryOf } = await import('../../src/xlsx-markdown.js');
  const options = { sheet: 0 };
  const result = render(book, options);
  return result.error ? { error: result.error } : { book, summary: summaryOf(book), result, options: { sheet: 0, header: 'first', merged: 'first', hidden: 'keep', values: 'shown', links: 'on', styles: 'on' } };
};
// links over a range covering n cells of row 2 and down (rows of 16,384 cells), the address in the sheet's relationships
const linkBook = (cellsCovered) => {
  const rows = Math.ceil(cellsCovered / 16384), last = cellsCovered - (rows - 1) * 16384;
  const ranges = [];
  if (rows > 1) ranges.push(`<hyperlink ref="A2:XFD${rows}" r:id="rId9"/>`);
  ranges.push(`<hyperlink ref="A${rows + 1}:${colName(last - 1)}${rows + 1}" r:id="rId9"/>`);
  return zip([...PARTS, { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId9" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(SHEET_HEAD, HEAD_ROW, '</sheetData><hyperlinks>', ranges.join(''), '</hyperlinks></worksheet>') }]);
};
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
export const over = {
  limits: ['src/xlsx-markdown.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.bytes': { what: 'larger than', code: 'too-big-file', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', make: () => bigFile(LIMITS.bytes + 1, markdownBook('x').subarray(0, 64), 'a.xlsx'), says: refused },
    // 125,001 rows of 8 numbers: 8 cells past the cells kept
    'LIMITS.cells': { what: 'cells with values, more than this page keeps', code: 'cells', make: () => cellsBook(Math.floor(LIMITS.cells / 8) + 1, 8), says: refused },
    // texts of the longest a cell holds (32,767) until the characters kept are passed
    'LIMITS.chars': { what: 'characters of text in its cells', code: 'chars', make: () => { const t = 'a'.repeat(SHEET_LIMITS.text), k = Math.floor(LIMITS.chars / SHEET_LIMITS.text) + 1; const parts = [SHEET_HEAD]; for (let r = 1; r <= k; r++) parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${t}</t></is></c></row>`); parts.push('</sheetData></worksheet>'); return deflatedBook(b(parts.join(''))); }, says: refused },
    // a cell in the last row, column after enough: rows times columns of the table past the limit, refused when it is
    // written (1,048,576 rows by the columns that pass it)
    'LIMITS.grid': { what: 'cells this page writes in one table', code: 'grid', make: () => markdownBook('x', { rows: `<row r="1048576"><c r="${colName(Math.floor(LIMITS.grid / 1048576))}1048576"><v>1</v></c></row>` }), after: async (v) => rendered(v), says: refused },
    // merged ranges over the same cells, visited past the limit when the table is written (each range 4 x 1,000)
    'LIMITS.merged': { what: 'merged ranges of', code: 'merged', make: () => cellsBook(1000, 4, `<mergeCells>${'<mergeCell ref="A1:D1000"/>'.repeat(Math.floor(LIMITS.merged / 4000) + 1)}</mergeCells>`), after: async (v) => rendered(v), says: refused },
    // links over ranges that cover more cells than kept: the rest counted and said (under: as many as kept)
    'LIMITS.links': { cut: true, what: 'cells of links over ranges were left out', count: 2, make: () => linkBook(LIMITS.links + 2), under: () => linkBook(LIMITS.links), after: async (v) => rendered(v), says: notes('cells of links over ranges were left out') },
    // a table whose Markdown is longer than made at once while its text stays under what is kept: one cell of 32,767
    // pipes (65,534 characters written) and 1,024 rows of one letter under it, each padded to the same width (columns
    // lined up): 1,026 lines of 65,538 characters
    'LIMITS.out': { what: 'The Markdown would be longer than', code: 'out', make: () => { const k = Math.floor(LIMITS.out / (2 * SHEET_LIMITS.text + 4)) + 1; const pipes = '|'.repeat(SHEET_LIMITS.text); const parts = [SHEET_HEAD]; for (let r = 1; r <= k; r++) parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${pipes}</t></is></c></row>`); parts.push('</sheetData></worksheet>'); return deflatedBook(b(parts.join(''))); /* (every row a cell of escaped pipes: lines long of their own, not by padding, which stops at 60 columns) */ }, after: async (v) => rendered(v), says: refused },
    'LIMITS.paste': 'skip: pasted text does not go through readBook: readPaste refuses text or HTML longer than this (tests/xlsx-markdown.mjs holds it with the limit set low)',
  },
};
