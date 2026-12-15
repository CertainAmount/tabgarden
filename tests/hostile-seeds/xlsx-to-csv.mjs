// Hostile seed of xlsx-to-csv (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with the hostile body
// put where its reader has to go through it: a text cell, read by scanBook (both modes, the counts) like every cell.
import { deflateRawSync, crc32 } from 'node:zlib';
import { zip, cat, utf8Of, te, le16, le32 } from './common.mjs';
import { declare, pageCode } from './limits.mjs';
import { LIMITS as SHEET_LIMITS } from '../../src/sheet-read/xlsx.js';
import { ZIP_LIMITS } from '../../src/sheet-read/zip.js';
import { XML_LIMITS } from '../../src/sheet-read/xml.js';
import { sheetLimit, overLimit } from '../../src/sheet-limits.js';
import { cellName, GATHER_CELLS, GATHER_CHARS, FILL_CELLS } from '../../src/xlsx-csv.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export function xlsx(body) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><dimension ref="A1:B2"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c><c r="B1"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>`, utf8Of(body), '</t></is></c></row></sheetData></worksheet>') },
  ]);
}

// ---------- over the limits (tests/hostile.mjs over) ----------
// A ZIP of the entries given, each deflated (a part far larger than its packed size stays small on disk)
export function zipDeflated(entries) {
  const local = [], central = []; let off = 0;
  for (const { name, data } of entries) {
    const n = te.encode(name), d = typeof data === 'string' ? te.encode(data) : data, z = deflateRawSync(d), crc = crc32(d);
    const head = cat([0x50, 0x4b, 3, 4], le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(z.length), le32(d.length), le16(n.length), le16(0), n);
    central.push(cat([0x50, 0x4b, 1, 2], le16(20), le16(20), le16(0x800), le16(8), le16(0), le16(0x21), le32(crc), le32(z.length), le32(d.length), le16(n.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(off), n));
    local.push(head, z); off += head.length + z.length;
  }
  const cd = cat(...central);
  return cat(...local, cd, [0x50, 0x4b, 5, 6], le16(0), le16(0), le16(entries.length), le16(entries.length), le32(cd.length), le32(off), le16(0));
}
const repeat = (s, n) => { const u = te.encode(s), o = new Uint8Array(u.length * n); for (let i = 0; i < n; i++) o.set(u, i * u.length); return o; };
const XML = '<?xml version="1.0" encoding="UTF-8"?>';
// a workbook: the workbook part's sheets, one sheet's data (and what follows sheetData), shared strings when given
export function book({ sheets = '<sheet name="Data" sheetId="1" r:id="rId1"/>', workbook = null, data = '<row r="1"><c r="A1"><v>1</v></c></row>', after = '', sst = null } = {}) {
  return zipDeflated([
    { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${sst ? '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' : ''}</Types>` },
    { name: '_rels/.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: workbook || `${XML}<workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>${sst ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' : ''}</Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`${XML}<worksheet xmlns="${NS}"><sheetData>`, data, '</sheetData>', after, '</worksheet>') },
    ...(sst ? [{ name: 'xl/sharedStrings.xml', data: cat(`${XML}<sst xmlns="${NS}">`, sst, '</sst>') }] : []),
  ]);
}
// the workbook part as given (for the XML reader's limits)
const wb = (inner) => book({ workbook: cat(`${XML}<workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`, inner, '<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>') });
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's own sentences (src/tools/xlsx-to-csv.js): a file refused, or the notes about its sheets (each sheet chosen)
const page = () => pageCode('xlsx-to-csv', ['QUIET', 'MAX_FILES', 'KIND', 'WHY', 'mib', 'limitWords', 'refusal', 'count', 'several', 'where', 'endOf', 'gatherOver', 'gatherSaid', 'fillOver', 'fillSaid', 'notesFor'],
  { SHEET_LIMITS, ZIP_LIMITS, XML_LIMITS, sheetLimit, overLimit, cellName, GATHER_CELLS, GATHER_CHARS, FILL_CELLS });
const said = async (o) => {
  const P = await page();
  if (o.refused) return P.refusal({ name: 'a.xlsx', size: 1, slice: () => new Blob([]) }, o.value.error, o.value.detail);
  const doc = { name: 'a.xlsx', scan: o.value }, sheets = o.value.sheets.filter((x) => x.kind === 'worksheet' && !x.error);
  const n = P.notesFor({ docs: [doc] }, { mode: 'stored', hidden: 'keep' }, sheets.map((sheet) => ({ doc, sheet })));
  return n.first.join(' ');
};
const L = SHEET_LIMITS;
const textCell = (c, n) => `<c r="${c}1" t="inlineStr"><is><t>${'a'.repeat(n)}</t></is></c>`;
const col = (n) => cellName(1, n).replace(/\d+$/, '');
const merged = (n) => book({ after: cat('<mergeCells>', repeat('<mergeCell ref="A1:B1"/>', n), '</mergeCells>') });
export const over = {
  limits: ['src/sheet-read/xlsx.js#LIMITS', 'src/sheet-read/zip.js#ZIP_LIMITS', 'src/sheet-read/xml.js#XML_LIMITS'],
  cases: {
    // a part read whole, and the sheet, declaring one byte more unpacked than the limit (held before unpacking)
    'LIMITS.part': { what: 'a part of it unpacks', make: () => declare(book(), 'xl/workbook.xml', L.part + 1), says: said },
    'LIMITS.sheet': { what: 'a part of it unpacks', make: () => declare(book(), 'xl/worksheets/sheet1.xml', L.sheet + 1), says: said },
    // shared strings of the most characters a string keeps, together one string over the limit
    'LIMITS.stringChars': { what: 'its shared texts hold', make: () => book({ sst: repeat(`<si><t>${'a'.repeat(L.text)}</t></si>`, Math.ceil(L.stringChars / L.text) + 1) }), says: said },
    'LIMITS.strings': { what: 'more shared texts than', make: () => book({ sst: repeat('<si><t>a</t></si>', L.strings + 1) }), says: said },
    'LIMITS.cells': 'skip: reaching it means reading 8,000,001 cells of one sheet, past the 5,000 ms of processor time a case may take (src/xlsx-csv.js: such a sheet takes minutes)',
    'LIMITS.ms': 'skip: a time limit (and this page reads a sheet for up to 30 minutes, src/xlsx-csv.js READ_LIMITS), reached by taking that long',
    // a text cell of the sheet one character over: cut there, said
    // (each cut: two past the limit, counted; under: one at the limit)
    'LIMITS.text': { cut: true, what: 'text longer than', count: 2, make: () => book({ data: `<row r="1">${textCell('A', L.text + 1)}${textCell('B', L.text + 1)}</row>` }), under: () => book({ data: `<row r="1">${textCell('A', L.text)}</row>` }), says: said },
    // cells one row past the last row, and one column past the last column: left out, said
    'LIMITS.rows': { cut: true, what: 'rows past row', count: 2, make: () => book({ data: `<row r="1"><c r="A1"><v>1</v></c></row><row r="${L.rows + 1}"><c r="A${L.rows + 1}"><v>1</v></c></row><row r="${L.rows + 2}"><c r="A${L.rows + 2}"><v>1</v></c></row>` }),
      // (under: with rows whose number is not a row number, which are not past the last row: 2026-12-10 review, second)
      under: () => book({ data: `<row r="1"><c r="A1"><v>1</v></c></row>${['abc', '0', '-1', '1.5'].map((r) => `<row r="${r}"><c><v>1</v></c></row>`).join('')}<row r="${L.rows}"><c r="A${L.rows}"><v>1</v></c></row>` }), says: said },
    'LIMITS.cols': { cut: true, what: 'cells past column', count: 2, make: () => book({ data: `<row r="1"><c r="A1"><v>1</v></c><c r="${col(L.cols + 1)}1"><v>1</v></c></row><row r="2"><c r="${col(L.cols + 1)}2"><v>1</v></c></row>` }),
      under: () => book({ data: `<row r="1"><c r="A1"><v>1</v></c><c r="${col(L.cols)}1"><v>1</v></c></row>` }), says: said },
    // a sheet of more merged ranges than are read: that sheet not read, said (under: as many as are read)
    'LIMITS.merges': { cut: true, what: 'more merged ranges', make: () => merged(L.merges + 1), under: () => merged(L.merges), says: said },
    'LIMITS.sheets': { what: 'more sheets than', make: () => book({ sheets: Array.from({ length: L.sheets + 1 }, (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId1"/>`).join('') }), says: said },
    'ZIP_LIMITS.entries': { what: 'ZIP package holds', make: () => counted(book(), ZIP_LIMITS.entries + 1), says: said },
    // the sheet claiming to unpack to more than the ratio times its packed size (and over the size the ratio is held from)
    'ZIP_LIMITS.ratio': { what: 'times its packed size', make: () => declare(book(), 'xl/worksheets/sheet1.xml', ZIP_LIMITS.ratioFloor + 1), says: said },
    'ZIP_LIMITS.ratioFloor': 'skip: not a limit of an input but the unpacked size from which the ratio is held; the ratio case is over both',
    'XML_LIMITS.depth': { what: 'its XML is nested', make: () => wb(cat(repeat('<x>', XML_LIMITS.depth + 1), repeat('</x>', XML_LIMITS.depth + 1))), says: said },
    'XML_LIMITS.tag': { what: 'tag in it is longer', make: () => wb(`<x a="${'a'.repeat(XML_LIMITS.tag + 1)}"/>`), says: said },
    'XML_LIMITS.attrs': { what: 'attributes, more than', make: () => wb(`<x ${Array.from({ length: XML_LIMITS.attrs + 1 }, (_, i) => `a${i}="1"`).join(' ')}/>`), says: said },
    // (the text is read in pieces of 4 MiB; a run without a tag is held to the limit when the next piece comes)
    'XML_LIMITS.text': { what: 'a run of XML text', make: () => wb(cat('<x>', new Uint8Array(XML_LIMITS.text + (1 << 22) + 1).fill(97), '</x>')), says: said },
  },
};
