// Hostile seed of export-excel-comments (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook whose first
// sheet has one note on A1 and one threaded comment on B1, and the hostile body as the text of both, which
// src/excel-comments-read.js readComments reads (the note's runs, the threaded comment's text) into the table.
import { zip, cat, utf8Of } from './common.mjs';
import { declare, pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/excel-comments-limits.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TC = 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const X = '<?xml version="1.0" encoding="UTF-8"?>';
// sheets: [{ notes: <bytes of the comments part> | null, threads: <bytes> | null }]
function book(sheets) {
  const files = [], over = [], wbRels = [], list = [];
  sheets.forEach((s, i) => {
    const n = i + 1, rels = [];
    over.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${CT}.worksheet+xml"/>`);
    wbRels.push(`<Relationship Id="rId${n}" Type="${R}/worksheet" Target="worksheets/sheet${n}.xml"/>`);
    list.push(`<sheet name="S${n}" sheetId="${n}" r:id="rId${n}"/>`);
    files.push({ name: `xl/worksheets/sheet${n}.xml`, data: `${X}<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>` });
    if (s.notes) { rels.push(`<Relationship Id="rId1" Type="${R}/comments" Target="../comments${n}.xml"/>`); files.push({ name: `xl/comments${n}.xml`, data: s.notes }); over.push(`<Override PartName="/xl/comments${n}.xml" ContentType="${CT}.comments+xml"/>`); }
    if (s.threads) { rels.push(`<Relationship Id="rId2" Type="${TC}" Target="../threadedComments/threadedComment${n}.xml"/>`); files.push({ name: `xl/threadedComments/threadedComment${n}.xml`, data: s.threads }); over.push(`<Override PartName="/xl/threadedComments/threadedComment${n}.xml" ContentType="application/vnd.ms-excel.threadedcomments+xml"/>`); }
    if (rels.length) files.push({ name: `xl/worksheets/_rels/sheet${n}.xml.rels`, data: `${X}<Relationships xmlns="${PR}">${rels.join('')}</Relationships>` });
  });
  return zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${over.join('')}</Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets>${list.join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${PR}">${wbRels.join('')}</Relationships>` },
    ...files,
  ]);
}
const notesOf = (body) => cat(`${X}<comments xmlns="${NS}"><authors><author>A</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t xml:space="preserve">`, body, '</t></r></text></comment></commentList></comments>');
const threadsOf = (body) => cat(`${X}<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="B1" dT="2024-01-02T03:04:05.00" personId="{00000000-0000-0000-0000-000000000001}" id="{00000000-0000-0000-0000-000000000002}"><text xml:space="preserve">`, body, '</text></threadedComment></ThreadedComments>');
export function commentsBook(body) {
  const b = utf8Of(body);
  return book([{ notes: notesOf(b), threads: threadsOf(b) }]);
}

// ---------- over the limits of src/excel-comments-read.js (tests/hostile.mjs over) ----------
const te = new TextEncoder();
const plain = () => commentsBook(te.encode('North'));
// the page's sentence for a refusal (src/tools/export-excel-comments.js why(), with limitWords)
const page = () => pageCode('export-excel-comments', ['mib', 'KIND', 'WHY', 'limitWords', 'why'], { LIMITS, QUIET: 120000, MAX_FILES: 100 });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e, o.value.detail) : null; };
// a comments part padded so the size it declares is one deflate can give (else the reader calls it damaged)
const padded = (size) => notesOf(te.encode('x'.repeat(Math.ceil(size / 1000))));
export const over = {
  limits: ['src/excel-comments-limits.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a ZIP's first bytes
    'LIMITS.file': { what: 'larger than', code: 'too-big', make: () => bigFile(LIMITS.file + 1, plain().subarray(0, 64), 'a.xlsx'), says: refused },
    'LIMITS.part': { what: 'the most this page reads in one such part', code: 'too-big', make: () => declare(book([{ notes: padded(LIMITS.part + 1) }]), 'xl/comments1.xml', LIMITS.part + 1), says: refused },
    // five sheets, each a comments part under the limit of one part, together over the limit of all of them (held from
    // the sizes the ZIP states, before any is unpacked)
    'LIMITS.parts': { what: 'comment parts unpack', code: 'too-big', make: () => { const each = Math.floor(LIMITS.parts / 5) + 1; let z = book(Array.from({ length: 5 }, () => ({ notes: padded(each) }))); for (let n = 1; n <= 5; n++) z = declare(z, `xl/comments${n}.xml`, each); return z; }, says: refused },
    // one note more than the limit, each with an empty text
    'LIMITS.items': { what: 'notes and comments, the most this page lists', code: 'too-big', make: () => book([{ notes: cat(`${X}<comments xmlns="${NS}"><authors><author>A</author></authors><commentList>`, '<comment ref="A1" authorId="0"><text/></comment>'.repeat(LIMITS.items + 1), '</commentList></comments>') }]), says: refused },
  },
};
