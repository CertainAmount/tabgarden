// Hostile seed of find-external-links-in-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with
// one linked workbook, and the hostile body as the text of a cell formula, which src/xlsx-links.js findLinks reads in
// pieces and goes through for references ([n], quoted sheets, brackets) like every formula.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { declare, pageCode, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-links.js';
import { noteLines } from '../../src/xlsx-links-sheet.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
export function xlsxLinks(body, more = '') {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets><externalReferences><externalReference r:id="rId2"/></externalReferences></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>` },
    { name: 'xl/externalLinks/externalLink1.xml', data: `<?xml version="1.0" encoding="UTF-8"?><externalLink xmlns="${NS}" xmlns:r="${R}"><externalBook r:id="rId1"/></externalLink>` },
    { name: 'xl/externalLinks/_rels/externalLink1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/externalLinkPath" Target="Source.xlsx" TargetMode="External"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><f>[1]Data!A1</f><v>1</v></c><c r="B1"><f>`, utf8Of(body), '</f><v>0</v></c>', more, '</row></sheetData></worksheet>') },
  ]);
}

// ---------- over the limits of src/xlsx-links.js (tests/hostile.mjs over) ----------
const MB = 1000000, MiB = 1048576, b = (s) => new TextEncoder().encode(s); // (a body is bytes)
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences (src/tools/find-external-links-in-excel.js): a refusal (why()), the places past the list
// (overLine()) and the reader's notes under a file (noteTexts())
const page = () => pageCode('find-external-links-in-excel', ['MB', 'SHOW', 'WHY', 'why', 'overLine', 'noteTexts'], { LIMITS, noteLines });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
// the note of the case's limit among those the page shows (a formula over 65,536 characters is over 255 too, so both
// notes are shown for it)
const notes = (what) => async (o) => (o.value && !o.value.error ? (await page()).noteTexts(o.value).find((t) => t.includes(what)) || null : null);
const ref = '<c><f>[1]Data!A1</f><v>1</v></c>';
// a formula of n characters with a link in it; a cell of the formula given
const longRef = (n) => '[1]Data!A1+' + '1'.repeat(n - 11);
const cellOf = (f) => `<c><f>${f}</f><v>1</v></c>`;
export const over = {
  limits: ['src/xlsx-links.js#LIMITS'],
  // the check of the file's size before it is read: the page gives the chosen file to its worker (src/xlsx-links-worker.js,
  // through src/xlsx-links.js findLinks), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'the most this page reads in one file', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.xlsx', check: async (file) => {
    const got = [];
    await workerJob('src/xlsx-links-worker.js', { files: [file], from: 0, count: 1 }, got);
    const r = (got.find((p) => p.what === 'read') || {}).read || {};
    return r.error ? (await page()).why('a.xlsx', r.error) : null;
  } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (2,000,000,000 bytes); the page refuses a file over it from its size before reading it',
    'LIMITS.unpacked': 'skip: more than 100 MB of input would be needed (the bytes unpacked are counted as they come, to 2 GiB)',
    'LIMITS.entries': { what: 'parts, more than this page', code: 'entries', make: () => counted(xlsxLinks(b('[1]Data!B2')), LIMITS.entries + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'part-big', make: () => declare(xlsxLinks(b('[1]Data!B2')), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'sheet-big', make: () => declare(xlsxLinks(b('[1]Data!B2')), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    // places past those kept (two are in the sheet already, so two more): counted, and said with the limit (under: as
    // many as are kept)
    'LIMITS.rows': { cut: true, what: 'counted but not kept', count: 2, make: () => xlsxLinks(b('[1]Data!B2'), ref.repeat(LIMITS.rows)), under: () => xlsxLinks(b('[1]Data!B2'), ref.repeat(LIMITS.rows - 2)),
      says: async (o) => (o.value && !o.value.error ? (await page()).overLine(o.value) : null) },
    // two formulas one character over, counted (under: one of the limit's length)
    'LIMITS.text': { cut: true, what: 'Formulas in this list longer than', count: 2, make: () => xlsxLinks(b(longRef(LIMITS.text + 1)), cellOf(longRef(LIMITS.text + 1))), under: () => xlsxLinks(b(longRef(LIMITS.text))), says: notes('Formulas in this list longer than') },
    'LIMITS.formula': { cut: true, what: 'Only their first', count: 2, make: () => xlsxLinks(b(longRef(LIMITS.formula + 1)), cellOf(longRef(LIMITS.formula + 1))), under: () => xlsxLinks(b(longRef(LIMITS.formula))), says: notes('Only their first') },
  },
};
