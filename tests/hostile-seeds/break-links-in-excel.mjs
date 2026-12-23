// Hostile seed of break-links-in-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with one
// linked workbook and a cell formula that uses it, and the hostile body as the text of a second cell formula, which
// src/xlsx-break.js breakLinks holds as one cell, looks through for references and names (a name to the linked workbook is
// there, so both readings of names run), and copies or changes.
import { deflateRawSync, crc32 as zcrc } from 'node:zlib';
import { zip, cat, utf8Of, le16, le32 } from './common.mjs';
import { declare, pageCode, bigFile } from './limits.mjs';
import { LIMITS, READ } from '../../src/xlsx-break-limits.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const X = '<?xml version="1.0" encoding="UTF-8"?>';
const SHEET_HEAD = `${X}<worksheet xmlns="${NS}"><sheetData>`, SHEET_TAIL = '</sheetData></worksheet>';
// the parts of the workbook but its sheet
const PARTS = [
  { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/></Types>` },
  { name: '_rels/.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets><externalReferences><externalReference r:id="rId2"/></externalReferences><definedNames><definedName name="Rate">[1]Data!$A$1</definedName></definedNames></workbook>` },
  { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>` },
  { name: 'xl/externalLinks/externalLink1.xml', data: `${X}<externalLink xmlns="${NS}" xmlns:r="${R}"><externalBook r:id="rId1"/></externalLink>` },
  { name: 'xl/externalLinks/_rels/externalLink1.xml.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/externalLinkPath" Target="Source.xlsx" TargetMode="External"/></Relationships>` },
];
const sheetOf = (rows) => ({ name: 'xl/worksheets/sheet1.xml', data: cat(SHEET_HEAD, rows, SHEET_TAIL) });
export function breakBook(body, more = '') {
  return zip([...PARTS, sheetOf(cat('<row r="1"><c r="A1"><f>[1]Data!A1</f><v>1</v></c><c r="B1"><f>', utf8Of(body), '</f><v>0</v></c>', more, '</row>'))]);
}

// ---------- over the limits of src/xlsx-break.js (tests/hostile.mjs over) ----------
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
// the page's sentences (src/tools/break-links-in-excel.js): a refusal (why(), with limitWords), and the lines that say
// what the report does not hold in full (overLine, cutLine)
const page = () => pageCode('break-links-in-excel', ['MB', 'SHOW', 'WHY', 'limitWords', 'why', 'overLine', 'cutLine'], { LIMITS, READ });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
const said = (fn) => async (o) => (o.value && !o.value.error ? (await page())[fn](o.value) : null);
// n linked cells, one a row (from row 2)
const linked = (n, f = () => '[1]Data!A1') => { const out = []; for (let i = 2; i < n + 2; i++) out.push(`<row r="${i}"><c r="A${i}"><f>${f(i)}</f><v>1</v></c></row>`); return out.join(''); };
const plainRows = (more) => b(`<row r="1"><c r="A1"><f>[1]Data!A1</f><v>1</v></c></row>${more}`);
const plain = (more = '') => zip([...PARTS, sheetOf(plainRows(more))]);
const longRef = (n) => '[1]Data!A1+' + '1'.repeat(n - 11);
export const over = {
  limits: ['src/xlsx-break-limits.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.bytes': { what: 'larger than', code: 'too-big', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', make: () => bigFile(LIMITS.bytes + 1, plain().subarray(0, 64), 'a.xlsx'), says: refused },
    'LIMITS.entries': { what: 'parts, more than this page reads in one file', code: 'too-big', make: () => counted(plain(), LIMITS.entries + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'too-big', make: () => declare(plain(), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'too-big', make: () => declare(plain(), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    // one cell whose saved result makes its XML one character past the limit (the sheet deflated, so the file stays small)
    'LIMITS.cell': { what: 'one cell whose XML', code: 'too-big', make: () => deflatedBook(cat(SHEET_HEAD, '<row r="1"><c r="A1" t="str"><f>[1]Data!A1</f><v>', new Uint8Array(LIMITS.cell).fill(120), '</v></c></row>', SHEET_TAIL)), says: refused },
    // one block of validation rules one character past the limit
    'LIMITS.block': { what: 'one block of rules', code: 'too-big', make: () => deflatedBook(cat(SHEET_HEAD, '<row r="1"><c r="A1"><f>[1]Data!A1</f><v>1</v></c></row></sheetData><dataValidations count="1"><dataValidation type="list" sqref="B1"><formula1>', new Uint8Array(LIMITS.block).fill(120), '</formula1></dataValidation></dataValidations></worksheet>')), says: refused },
    // cells changed past the rows the report lists: counted, and said with the limit (under: as many as it lists)
    'LIMITS.rows': { cut: true, what: 'counted but not listed one by one', count: 2, make: () => plain(linked(LIMITS.rows + 1)), under: () => plain(linked(LIMITS.rows - 1)), says: said('overLine') },
    // two formulas one character over, shortened in the report (under: of the limit's length)
    'LIMITS.text': { cut: true, what: 'are shortened in the report', count: 2, make: () => plain(linked(2, () => longRef(LIMITS.text + 1))), under: () => plain(linked(2, () => longRef(LIMITS.text))), says: said('cutLine') },
    'LIMITS.depth': { what: 'nests its XML elements', code: 'too-big', make: () => plain(`<row r="2"><c r="A2"><f>[1]Data!A1</f><v>1</v>${'<x>'.repeat(LIMITS.depth)}${'</x>'.repeat(LIMITS.depth)}</c></row>`), says: refused },
    'LIMITS.tag': { what: 'one piece of XML markup', code: 'too-big', make: () => plain(`<row r="2"><c r="A2" s="${'1'.repeat(LIMITS.tag + 1)}"><f>[1]Data!A1</f><v>1</v></c></row>`), says: refused },
  },
};
