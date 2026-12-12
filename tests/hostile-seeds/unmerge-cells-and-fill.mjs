// Hostile seed of unmerge-cells-and-fill (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook whose
// first sheet has a range A1:B3, and the hostile body as the inline text of its top-left cell, which src/unmerge-cells.js
// unmergeBook reads, copies into the five cells the range covered and writes back into the sheet's XML.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { declare, pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/unmerge-cells.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const book = (sheet) => zip([
  { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
  { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>` },
  { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
  { name: 'xl/worksheets/sheet1.xml', data: sheet },
]);
const sheetOf = (cell, merges) => cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1">`, cell, `</row><row r="4"><c r="A4"><v>1</v></c></row></sheetData><mergeCells count="1">`, merges, '</mergeCells></worksheet>');
export function unmergeBook(body) {
  return book(sheetOf(cat('<c r="A1" t="inlineStr"><is><t xml:space="preserve">', utf8Of(body), '</t></is></c>'), '<mergeCell ref="A1:B3"/>'));
}

// ---------- over the limits of src/unmerge-cells.js (tests/hostile.mjs over) ----------
const b = (s) => new TextEncoder().encode(s);
const plain = () => unmergeBook(b('North'));
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentence for a refusal (src/tools/unmerge-cells-and-fill.js why(), with limitWords)
const page = () => pageCode('unmerge-cells-and-fill', ['mib', 'KIND', 'WHY', 'limitWords', 'why'], { LIMITS, QUIET: 120000, MAX_FILES: 100 });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e, o.value.detail) : null; };
const ranges = (n) => { let s = ''; for (let k = 0; k < n; k++) s += `<mergeCell ref="C${2 * k + 10}:C${2 * k + 11}"/>`; return s; };
export const over = {
  limits: ['src/unmerge-cells.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.file': { what: 'the most this page reads in one file', code: 'too-big', make: () => bigFile(LIMITS.file + 1, plain().subarray(0, 64), 'a.xlsx'), says: refused },
    // (the sheet's stored bytes padded so the size it declares is one deflate can give: else the reader calls it damaged)
    'LIMITS.sheetXml': { what: 'the most this page reads in one sheet', code: 'too-big', make: () => declare(unmergeBook(b('x'.repeat(Math.ceil(LIMITS.sheetXml / 1000)))), 'xl/worksheets/sheet1.xml', LIMITS.sheetXml + 1), says: refused },
    'LIMITS.part': { what: 'the most this page reads in one such part', code: 'too-big', make: () => declare(plain(), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.entries': { what: 'parts, more than this page reads', code: 'too-big', make: () => counted(plain(), LIMITS.entries + 1), says: refused },
    // one range more than the limit, two cells each (counted before the sheet is changed)
    'LIMITS.merges': { what: 'merged ranges together', code: 'too-big', make: () => book(sheetOf('<c r="A1"><v>1</v></c>', ranges(LIMITS.merges + 1))), says: refused },
    // one range covering more cells than the limit besides its top-left cell (4 columns)
    'LIMITS.cells': { what: 'cover more than', code: 'too-big', make: () => book(sheetOf('<c r="A1"><v>1</v></c>', `<mergeCell ref="A1:D${Math.ceil((LIMITS.cells + 2) / 4)}"/>`)), says: refused },
  },
};
