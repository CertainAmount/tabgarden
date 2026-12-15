// Hostile seed of extract-hyperlinks-from-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with
// one cell link (its address in the sheet's relationships), and the hostile body as the text of a cell formula, which
// src/xlsx-hyperlinks.js readHyperlinks reads in pieces and goes through for HYPERLINK calls (texts in quotes, quoted
// names, brackets) like every formula that names HYPERLINK.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { declare, pageCode, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-hyperlinks.js';
import { noteLines, overLine, overCharsLine } from '../../src/xlsx-hyperlinks-sheet.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
// body: the formula of B1 (after HYPERLINK(, so the call stays open over it); cells: more cells of row 1; links: more
// hyperlink elements; after: more of the sheet after its hyperlinks (merged ranges go before them)
export function hyperlinkBook(body, { cells = '', links = '', merges = '' } = {}) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Site</t></is></c><c r="B1"><f>HYPERLINK(`, utf8Of(body), '</f><v>0</v></c>', cells, `</row></sheetData>${merges}<hyperlinks><hyperlink ref="A1" r:id="rId1"/>`, links, '</hyperlinks></worksheet>') },
  ]);
}

// ---------- over the limits of src/xlsx-hyperlinks.js (tests/hostile.mjs over) ----------
const b = (s) => new TextEncoder().encode(s); // (a body is bytes)
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences (src/tools/extract-hyperlinks-from-excel.js): a refusal (why()) and the sentences under a file
// (noteTexts(): the links past the rows and the characters kept, then the reader's notes)
const page = () => pageCode('extract-hyperlinks-from-excel', ['MB', 'MiB', 'QUIET', 'WHY', 'why', 'noteTexts'], { LIMITS, noteLines, overLine, overCharsLine });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
const notes = (what) => async (o) => (o.value && !o.value.error ? (await page()).noteTexts(o.value).find((t) => t.includes(what)) || null : null);
const book = () => hyperlinkBook(b('"https://example.com/b")'));
// a link to a place in the workbook with a place of n characters and a tooltip of t characters (no relationship)
const place = (n, t = 0) => `<hyperlink ref="C1" location="${'x'.repeat(n)}"${t ? ` tooltip="${'y'.repeat(t)}"` : ''}/>`;
// a formula of n characters with a HYPERLINK call at its end (past the formula limit when n is over it)
const CALL = 'HYPERLINK("https://e.x")';
const longF = (n, at) => `<c r="${at}"><f>${'1+'.repeat((n - CALL.length) >> 1)}${(n - CALL.length) & 1 ? ' ' : ''}${CALL}</f><v>0</v></c>`;
// links to places whose fields sum to k characters: a place at the text limit and a tooltip of 32,000 each (a tag of
// the shared XML reader holds at most 64 KiB, src/sheet-read/xml.js XML_LIMITS.tag)
const TIP = 32000;
const keptChars = (k) => {
  const full = LIMITS.text + TIP, out = []; let left = k;
  while (left >= full) { out.push(place(LIMITS.text, TIP)); left -= full; }
  if (left) out.push(place(left));
  return out.join('');
};
// the seed's own links: Site (A1, 4 + 20 characters) and the call of B1 (its formula, its address and its text 0)
const SEED_CHARS = (() => { const f = 'HYPERLINK("https://example.com/b")'; return 4 + 'https://example.com/'.length + f.length + 'https://example.com/b'.length + 1; })();
export const over = {
  limits: ['src/xlsx-hyperlinks.js#LIMITS'],
  // the check of the file's size before it is read: the page gives the chosen file to its worker
  // (src/xlsx-hyperlinks-worker.js, through readHyperlinks), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'the most this page reads in one file', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.xlsx', check: async (file) => {
    const got = [];
    await workerJob('src/xlsx-hyperlinks-worker.js', { files: [file], from: 0, count: 1 }, got);
    const r = (got.find((p) => p.what === 'read') || {}).read || {};
    return r.error ? (await page()).why('a.xlsx', r.error) : null;
  } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (2,000,000,000 bytes); the page refuses a file over it from its size before reading it',
    'LIMITS.entries': { what: 'parts, more than this page', code: 'entries', make: () => counted(book(), LIMITS.entries + 1), says: refused },
    'LIMITS.unpacked': 'skip: the sizes the ZIP states are summed before a sheet is read, but a part that states more than deflate can reach from its packed size is refused as damaged first, so an input over 2 GiB unpacked would need more than 100 MB of input or 2 GiB of memory to make; tests/xlsx-hyperlinks.mjs holds it with the limit set to 100,000 bytes',
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'sheet-big', make: () => declare(book(), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    'LIMITS.rels': { what: 'list of links and other relationships', code: 'rels-big', make: () => declare(book(), 'xl/worksheets/_rels/sheet1.xml.rels', LIMITS.rels + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'part-big', make: () => declare(book(), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.merges': { what: 'merged ranges, more than this page', code: 'merges', make: () => hyperlinkBook(b('"https://e.x")'), { merges: `<mergeCells>${'<mergeCell ref="E1:F1"/>'.repeat(LIMITS.merges + 1)}</mergeCells>` }), says: refused },
    // links past those kept (two are in the sheet already, the cell link and the formula's call, so two more): counted,
    // and said with the limit (under: as many as are kept)
    'LIMITS.rows': { cut: true, what: 'links at once', count: 2, make: () => hyperlinkBook(b('"https://e.x")'), { links: place(1).repeat(LIMITS.rows) }), under: () => hyperlinkBook(b('"https://e.x")'), { links: place(1).repeat(LIMITS.rows - 2) }),
      says: notes('links at once') },
    // characters kept: the seed's links and places that fill the limit to the character, then two more links (under:
    // without the two)
    'LIMITS.chars': { cut: true, what: 'characters, the most', count: 2, make: () => hyperlinkBook(b('"https://example.com/b")'), { links: keptChars(LIMITS.chars - SEED_CHARS) + place(5) + place(6) }), under: () => hyperlinkBook(b('"https://example.com/b")'), { links: keptChars(LIMITS.chars - SEED_CHARS) }),
      says: notes('characters, the most') },
    // two places one character over the text limit, counted (under: one of the limit's length)
    'LIMITS.text': { cut: true, what: 'Values in this list longer than', count: 2, make: () => hyperlinkBook(b('"https://e.x")'), { links: place(LIMITS.text + 1) + place(LIMITS.text + 1) }), under: () => hyperlinkBook(b('"https://e.x")'), { links: place(LIMITS.text) }), says: notes('Values in this list longer than') },
    'LIMITS.formula': { cut: true, what: 'Only their first', count: 2, make: () => hyperlinkBook(b('"https://e.x")'), { cells: longF(LIMITS.formula + 1, 'D1') + longF(LIMITS.formula + 1, 'E1') }), under: () => hyperlinkBook(b('"https://e.x")'), { cells: longF(LIMITS.formula, 'D1') }), says: notes('Only their first') },
  },
};
