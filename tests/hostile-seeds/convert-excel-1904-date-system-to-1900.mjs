// Hostile seed of convert-excel-1904-date-system-to-1900 (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small
// 1904 workbook with one date cell, and the hostile body as the text of a second date cell's formula (once: the cell
// stays under the 4 MiB a cell may hold at the sizes tried), which src/xlsx-date-system.js dateSystem holds as one cell
// and looks through for date-sized numbers.
import { deflateRawSync, crc32 as zcrc } from 'node:zlib';
import { zip, cat, utf8Of, le16, le32 } from './common.mjs';
import { declare, pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-date-system.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const X = '<?xml version="1.0" encoding="UTF-8"?>';
const SHEET_HEAD = `${X}<worksheet xmlns="${NS}"><sheetData>`, SHEET_TAIL = '</sheetData></worksheet>';
// the parts of the workbook but its sheet
const PARTS = [
  { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
  { name: '_rels/.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><workbookPr date1904="1"/><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>` },
  { name: 'xl/styles.xml', data: `${X}<styleSheet xmlns="${NS}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>` },
];
const sheetOf = (rows) => ({ name: 'xl/worksheets/sheet1.xml', data: cat(SHEET_HEAD, rows, SHEET_TAIL) });
export function dateBook(body, more = '') {
  const b = utf8Of(body);
  return zip([...PARTS, sheetOf(cat('<row r="1"><c r="A1" s="1"><v>39267</v></c><c r="B1" s="1"><f>', b, '</f><v>39268</v></c>', more, '</row>'))]);
}

// ---------- over the limits of src/xlsx-date-system.js (tests/hostile.mjs over) ----------
const te = new TextEncoder(), b = (s) => te.encode(s);
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the same workbook with its sheet deflated (a sheet that unpacks past a limit while the file stays small)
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
// the page's sentence for a refusal (src/tools/convert-excel-1904-date-system-to-1900.js why(), with limitWords)
const page = () => pageCode('convert-excel-1904-date-system-to-1900', ['MB', 'MiB', 'QUIET', 'WHY', 'limitWords', 'why'], { LIMITS });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
const plain = (more = '') => zip([...PARTS, sheetOf(b(`<row r="1"><c r="A1" s="1"><v>39267</v></c></row>${more}`))]);
export const over = {
  limits: ['src/xlsx-date-system.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.bytes': { what: 'larger than', code: 'too-big', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', make: () => bigFile(LIMITS.bytes + 1, plain().subarray(0, 64), 'a.xlsx'), says: refused },
    'LIMITS.entries': { what: 'parts, more than this page reads in one file', code: 'too-big', make: () => counted(plain(), LIMITS.entries + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'too-big', make: () => declare(plain(), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'too-big', make: () => declare(plain(), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    // one date cell whose XML is one character past the limit (the sheet deflated, so the file stays small)
    'LIMITS.cell': { what: 'one cell whose XML', code: 'too-big', make: () => deflatedBook(cat(SHEET_HEAD, '<row r="1"><c r="A1" s="1"><v>', new Uint8Array(LIMITS.cell).fill(49), '</v></c></row>', SHEET_TAIL)), says: refused },
    // one block of validation rules one character past the limit
    'LIMITS.block': { what: 'a block of rules or extensions', code: 'too-big', make: () => deflatedBook(cat(SHEET_HEAD, '<row r="1"><c r="A1" s="1"><v>39267</v></c></row></sheetData><dataValidations count="1"><dataValidation type="date" sqref="B1"><formula1>', new Uint8Array(LIMITS.block).fill(49), '</formula1></dataValidation></dataValidations></worksheet>')), says: refused },
    'LIMITS.depth': { what: 'nests its XML elements', code: 'too-big', make: () => plain(`<row r="2"><c r="A2" s="1"><v>1</v>${'<x>'.repeat(LIMITS.depth)}${'</x>'.repeat(LIMITS.depth)}</c></row>`), says: refused },
    'LIMITS.tag': { what: 'one piece of XML markup', code: 'too-big', make: () => plain(`<row r="2"><c r="A2" s="${'1'.repeat(LIMITS.tag + 1)}"><v>1</v></c></row>`), says: refused },
  },
};
