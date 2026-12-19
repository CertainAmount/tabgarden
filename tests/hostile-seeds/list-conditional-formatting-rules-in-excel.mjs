// Hostile seed of list-conditional-formatting-rules-in-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small
// workbook with a styles part of one format and a sheet of two rules (Data), and the hostile body as the text of the
// formula of the first rule, which src/xlsx-cfrules.js readRules reads through its guard and the shared XML reader and
// then rewrites as distances from the rule's first cell to compare it with the other rules.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { declare, pageCode, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-cfrules.js';
import { noteLines, overLine, overCharsLine } from '../../src/xlsx-cfrules-sheet.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const FORMAT = '<dxf><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>';
// body: the formula of the rule on Data!A1; rules: more rules of Data (after the two); other: the rules of a second
// sheet (Other, there when given); dxfs: the formats of the styles part in place of the one
export function cfBook(body, { rules = '', other = null, dxfs = FORMAT } = {}) {
  const parts = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/>${other !== null ? '<sheet name="Other" sheetId="2" r:id="rId2"/>' : ''}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/>${other !== null ? `<Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/>` : ''}<Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${NS}"><dxfs>`, dxfs, '</dxfs></styleSheet>') },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>5</v></c></row></sheetData><conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="0" priority="1"><formula>`, utf8Of(body), '</formula></cfRule></conditionalFormatting><conditionalFormatting sqref="B1"><cfRule type="cellIs" dxfId="0" priority="2" operator="greaterThan"><formula>100</formula></cfRule></conditionalFormatting>', rules, '</worksheet>') },
  ];
  if (other !== null) parts.push({ name: 'xl/worksheets/sheet2.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData/>`, other, '</worksheet>') });
  return zip(parts);
}

// ---------- over the limits of src/xlsx-cfrules.js (tests/hostile.mjs over) ----------
const b = (s) => new TextEncoder().encode(s); // (a body is bytes)
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences (src/tools/list-conditional-formatting-rules-in-excel.js): a refusal (why()) and the sentences
// under a file (noteTexts(): the rules past the rows and the characters kept, then the reader's notes)
const page = () => pageCode('list-conditional-formatting-rules-in-excel', ['MB', 'MiB', 'QUIET', 'WHY', 'why', 'noteTexts'], { LIMITS, noteLines, overLine, overCharsLine });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
const notes = (what) => async (o) => (o.value && !o.value.error ? (await page()).noteTexts(o.value).find((t) => t.includes(what)) || null : null);
const SEED = '$A1>0';
const book = (o) => cfBook(b(SEED), o);
// a rule on cell <at> whose formula is <f>, with priority p (after the seed's two)
const rule = (at, f, p, dxf = 0) => `<conditionalFormatting sqref="${at}"><cfRule type="expression" dxfId="${dxf}" priority="${p}"><formula>${f}</formula></cfRule></conditionalFormatting>`;
// one rule per cell of column <col>, rows 1 to n (n ranges of one sheet), each comparing its own cell with a number
const many = (n, col = 'D') => Array.from({ length: n }, (_, k) => rule(`${col}${k + 1}`, `${col}${k + 1}&gt;${k}`, k + 3)).join('');
// a formula of n characters (no reference in it)
const ones = (n) => '1'.repeat(n);
// rules whose characters kept (range, formula and 64 each, src/xlsx-cfrules.js ruleChars) sum to k: formulas at the
// text limit, then one for the rest
const keptChars = (k) => {
  const out = []; let left = k, i = 0;
  // (the last but one leaves at least 80 characters, so the last one, C and up to 7 digits, 64 and a formula, fits them)
  while (left > 0) {
    const at = `C${++i}`;
    let n = Math.min(LIMITS.text, left - at.length - 64);
    if (left - at.length - 64 - n > 0 && left - at.length - 64 - n < 80) n -= 80;
    out.push(rule(at, ones(n), i + 2)); left -= at.length + 64 + n;
  }
  return out.join('');
};
// the seed's own rules, as ruleChars counts them: A1 (its range, the formula) and B1 (its range, 100)
const SEED_CHARS = (2 + SEED.length + 64) + (2 + 3 + 64);
// a color scale of n thresholds and two colors: 1 + n + 2 elements kept (the colorScale element counts)
const scale = (at, n, p) => `<conditionalFormatting sqref="${at}"><cfRule type="colorScale" priority="${p}"><colorScale>${'<cfvo type="min"/>'.repeat(n)}<color rgb="FFFF0000"/><color rgb="FF00FF00"/></colorScale></cfRule></conditionalFormatting>`;
// formats of the styles part: n of them
const formats = (n) => '<dxf><font><b/></font></dxf>'.repeat(n);
export const over = {
  limits: ['src/xlsx-cfrules.js#LIMITS'],
  // the check of the file's size before it is read: the page gives the chosen file to its worker
  // (src/xlsx-cfrules-worker.js, through readRules), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'the most this page reads in one file', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.xlsx', check: async (file) => {
    const got = [];
    await workerJob('src/xlsx-cfrules-worker.js', { files: [file], from: 0, count: 1 }, got);
    const r = (got.find((p) => p.what === 'read') || {}).read || {};
    return r.error ? (await page()).why('a.xlsx', r.error) : null;
  } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (2,000,000,000 bytes); the page refuses a file over it from its size before reading it',
    'LIMITS.entries': { what: 'parts, more than this page', code: 'entries', make: () => counted(book(), LIMITS.entries + 1), says: refused },
    'LIMITS.unpacked': 'skip: the sizes the ZIP states are summed before a sheet is read, but a part that states more than deflate can reach from its packed size is refused as damaged first, so an input over 2 GiB unpacked would need more than 100 MB of input or 2 GiB of memory to make; tests/xlsx-cfrules.mjs holds it with the limit set to 1,000 bytes',
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'sheet-big', make: () => declare(book(), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'part-big', make: () => declare(book(), 'xl/styles.xml', LIMITS.part + 1), says: refused },
    // rules past those kept (two are in the sheet already, so two more): counted, and said with the limit (under: as
    // many as are kept)
    'LIMITS.rows': { cut: true, what: 'rules at once', count: 2, make: () => book({ rules: many(LIMITS.rows) }), under: () => book({ rules: many(LIMITS.rows - 2) }), says: notes('rules at once') },
    // characters kept: the seed's rules and rules that fill the limit to the character, then two more rules (under:
    // without the two)
    'LIMITS.chars': { cut: true, what: 'characters, the most', count: 2, make: () => book({ rules: keptChars(LIMITS.chars - SEED_CHARS) + rule('D1', ones(5), 900000) + rule('D2', ones(6), 900001) }), under: () => book({ rules: keptChars(LIMITS.chars - SEED_CHARS) }), says: notes('characters, the most') },
    // two formulas one character over the text limit, counted (under: one of the limit's length)
    'LIMITS.text': { cut: true, what: 'formula or range longer than', count: 2, make: () => book({ rules: rule('D1', ones(LIMITS.text + 1), 3) + rule('D2', ones(LIMITS.text + 1), 4) }), under: () => book({ rules: rule('D1', ones(LIMITS.text), 3) }), says: notes('formula or range longer than') },
    // formats past those read: the styles part holds two more, and two rules use them (under: as many as are read, and
    // a rule on the last)
    'LIMITS.dxfs': { cut: true, what: 'formats this page reads', count: 2, make: () => book({ dxfs: formats(LIMITS.dxfs + 2), rules: rule('D1', 'D1&gt;0', 3, LIMITS.dxfs) + rule('E1', 'E1&gt;1', 4, LIMITS.dxfs + 1) }), under: () => book({ dxfs: formats(LIMITS.dxfs), rules: rule('D1', 'D1&gt;0', 3, LIMITS.dxfs - 1) }), says: notes('formats this page reads') },
    // two color scales one element past those kept (under: one of as many as are kept)
    'LIMITS.nodes': { cut: true, what: 'parts, the most this page reads in one', count: 2, make: () => book({ rules: scale('D1:D9', LIMITS.nodes - 2, 3) + scale('E1:E9', LIMITS.nodes - 2, 4) }), under: () => book({ rules: scale('D1:D9', LIMITS.nodes - 3, 3) }), says: notes('parts, the most this page reads in one') },
    // two sheets each past the ranges compared (under: the two sheets together as many as are compared in one file;
    // the limit holds for the file)
    'LIMITS.overlap': { cut: true, what: 'ranges of rules in the file passed', count: 2, make: () => book({ rules: many(LIMITS.overlap - 1), other: many(LIMITS.overlap + 1) }), under: () => book({ rules: many(Math.floor(LIMITS.overlap / 2) - 2), other: many(Math.floor(LIMITS.overlap / 2)) }), says: notes('ranges of rules in the file passed') },
    // a tag of a sheet one character past the limit: a rule whose range (sqref) holds that many characters of areas
    // (a range up to it is read, its first 32,767 characters listed: tests/xlsx-cfrules.mjs)
    'LIMITS.tag': { what: 'a tag longer than', code: 'tag', make: () => { const head = '<conditionalFormatting sqref="'.length + 1; const n = LIMITS.tag - head + 2; return book({ rules: `<conditionalFormatting sqref="${'A1 '.repeat(Math.ceil(n / 3)).slice(0, n)}"><cfRule type="cellIs" dxfId="0" priority="3" operator="greaterThan"><formula>5</formula></cfRule></conditionalFormatting>` }); }, says: refused },
    'LIMITS.gts': { what: 'characters inside its quoted values', code: 'gts', make: () => book({ rules: `<conditionalFormatting sqref="D1"><cfRule type="containsText" text="${'>'.repeat(LIMITS.gts + 1)}" priority="3"><formula>1</formula></cfRule></conditionalFormatting>` }), says: refused },
  },
};
