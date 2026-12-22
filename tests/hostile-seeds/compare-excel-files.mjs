// Hostile seed of compare-excel-files (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with a
// header row, and the hostile body as the text of one inline-string cell and as the text of a formula next to it;
// src/xlsx-compare.js readBook keeps both (the formula as text, for comparing).
import { deflateRawSync, crc32 as zcrc } from 'node:zlib';
import { zip, cat, utf8Of, le16, le32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-compare.js';
import { LIMITS as SHEET_LIMITS } from '../../src/sheet-read/xlsx.js';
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
// The body is cut into pieces of at most 30,000 bytes (never inside a UTF-8 character), one text cell each, under a
// cell's 32,767 characters (src/sheet-read/xlsx.js LIMITS.text: one longer cell refuses the whole file); the first piece
// is also the text of a formula next to it (past 8,192 characters it is kept as not compared, and said).
const PIECE = 30000;
export function compareBook(body, { rows = '' } = {}) {
  const b = utf8Of(body), parts = [SHEET_HEAD, HEAD_ROW];
  let at = 0, r = 2;
  do {
    let end = Math.min(b.length, at + PIECE);
    while (end < b.length && end > at && (b[end] & 0xc0) === 0x80) end--;
    const piece = b.subarray(at, end);
    parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t xml:space="preserve">`, piece, '</t></is></c>', ...(r === 2 ? ['<c r="B2" t="str"><f>', piece, '</f><v>x</v></c>'] : []), '</row>');
    at = end; r++;
  } while (at < b.length);
  parts.push(rows, '</sheetData></worksheet>');
  return zip([...PARTS, { name: 'xl/worksheets/sheet1.xml', data: cat(...parts) }]);
}

// ---------- over the limits of src/xlsx-compare.js (tests/hostile.mjs over) ----------
const te = new TextEncoder(), enc = (s) => te.encode(s);
// the workbook with its sheet deflated (a sheet that unpacks past a limit while the file stays small)
function deflatedBook(sheet) {
  const local = [], central = []; let off = 0;
  for (const { name, data } of [...PARTS.map((p) => ({ name: p.name, data: enc(p.data) })), { name: 'xl/worksheets/sheet1.xml', data: sheet }]) {
    const n = enc(name), d = new Uint8Array(deflateRawSync(data)), crc = zcrc(data) >>> 0;
    const head = cat([0x50, 0x4b, 3, 4], le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(d.length), le32(data.length), le16(n.length), le16(0), n);
    central.push(cat([0x50, 0x4b, 1, 2], le16(20), le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(d.length), le32(data.length), le16(n.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(off), n));
    local.push(head, d); off += head.length + d.length;
  }
  const cd = cat(...central);
  return cat(...local, cd, [0x50, 0x4b, 5, 6], le16(0), le16(0), le16(central.length), le16(central.length), le32(cd.length), le32(off), le16(0));
}
// a sheet of k rows of `per` numbers, deflated
function cellsBook(k, per) {
  const parts = [SHEET_HEAD];
  const cols = Array.from({ length: per }, (_, j) => String.fromCharCode(65 + j));
  for (let r = 1; r <= k; r++) parts.push(`<row r="${r}">${cols.map((c) => `<c r="${c}${r}"><v>1</v></c>`).join('')}</row>`);
  parts.push('</sheetData></worksheet>');
  return deflatedBook(enc(parts.join('')));
}
// a sheet of n formulas of the given length (each =1+1+…)
function formulasBook(n, len) {
  const f = '1' + '+1'.repeat(Math.floor((len - 1) / 2)) + (len % 2 === 0 ? '0' : '');
  const parts = [SHEET_HEAD];
  for (let r = 1; r <= n; r++) parts.push(`<row r="${r}"><c r="A${r}"><f>${f.slice(0, len)}</f><v>2</v></c></row>`);
  parts.push('</sheetData></worksheet>');
  return deflatedBook(enc(parts.join('')));
}
// the page's sentences (src/tools/compare-excel-files.js why(), and the notes of reading in src/xlsx-compare-sheet.js)
const page = () => pageCode('compare-excel-files', ['MB', 'MiB', 'QUIET', 'UNSUPPORTED', 'why'], {});
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
// a note of reading as the page writes it (src/tools/compare-excel-files.js noteLines), the workbook read as the older file
const noted = (what) => async (o) => {
  const v = o.value;
  if (!v || v.error) return null;
  const { howLine, readLines } = await import('../../src/xlsx-compare-sheet.js');
  const { newNotes } = await import('../../src/xlsx-compare.js');
  const p = await pageCode('compare-excel-files', ['noteLines'], { howLine, readLines });
  const r = { sheets: [], notes: { old: v.notes, new: newNotes() }, notWorksheets: { old: [], new: [] }, date1904: { old: false, new: false } };
  return p.noteLines(r, { old: 'a.xlsx', new: 'b.xlsx' }).find((t) => t.includes(what)) || null;
};
export const over = {
  limits: ['src/xlsx-compare.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.bytes': { what: 'more than this page reads', code: 'too-big', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', make: () => bigFile(LIMITS.bytes + 1, compareBook('x').subarray(0, 64), 'a.xlsx'), says: refused },
    // rows of 10 numbers: 10 cells past the cells kept
    'LIMITS.cells': { what: 'cells with a value or formula', code: 'too-big', make: () => cellsBook(Math.floor(LIMITS.cells / 10) + 1, 10), says: refused },
    // texts of the longest a cell holds (32,767) until the characters kept are passed
    'LIMITS.chars': { what: 'characters of text and formulas', code: 'too-big', make: () => { const t = 'a'.repeat(SHEET_LIMITS.text), k = Math.floor(LIMITS.chars / SHEET_LIMITS.text) + 1; const parts = [SHEET_HEAD]; for (let r = 1; r <= k; r++) parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${t}</t></is></c></row>`); parts.push('</sheetData></worksheet>'); return deflatedBook(enc(parts.join(''))); }, says: refused },
    // two formulas one character over the length compared: kept as not compared, and said (under: at the limit)
    'LIMITS.formula': { cut: true, what: 'characters and were not compared', count: 2, make: () => formulasBook(2, LIMITS.formula + 1), under: () => formulasBook(2, LIMITS.formula), says: noted('characters and were not compared') },
    'LIMITS.align': 'skip: a limit of compareBooks, not of readBook: tests/xlsx-compare.mjs holds it with the steps set low (the sentence and the cells compared by position)',
    'LIMITS.list': 'skip: a limit of compareBooks, not of readBook: tests/xlsx-compare.mjs holds it with the list set low (the differences counted past it, the sentence)',
  },
};
