// Hostile seed of list-data-validation-rules-in-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small
// workbook with a sheet of rules (Form) and a sheet of values (Lists, A1:A3), and the hostile body as the text of the
// first formula of a drop-down rule, which src/xlsx-validation.js readValidations reads through its guard and the shared
// XML reader and then parses for what the formula names (a range, a name, a table column, a typed list).
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { declare, pageCode, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/xlsx-validation.js';
import { noteLines, overLine, overCharsLine } from '../../src/xlsx-validation-sheet.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
// body: the first formula of the rule on Form!A1; rules: more rules of Form; lists: more rows of Lists (after row 3);
// listRules: rules of Lists; sheets: more sheet elements of the workbook's list; sst: a shared strings part
export function validationBook(body, { rules = '', lists = '', listRules = '', sheets = '', sst = null } = {}) {
  const parts = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Form" sheetId="1" r:id="rId1"/><sheet name="Lists" sheetId="2" r:id="rId2"/>${sheets}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/>${sst ? `<Relationship Id="rId3" Type="${R}/sharedStrings" Target="sharedStrings.xml"/>` : ''}</Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData/><dataValidations><dataValidation type="list" showErrorMessage="1" sqref="A1"><formula1>`, utf8Of(body), `</formula1></dataValidation><dataValidation type="list" sqref="B1"><formula1>Lists!$A$1:$A$3</formula1></dataValidation>`, rules, '</dataValidations></worksheet>') },
    { name: 'xl/worksheets/sheet2.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>North</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>South</t></is></c></row><row r="3"><c r="A3"><v>3</v></c></row>`, lists, '</sheetData>', listRules ? `<dataValidations>${listRules}</dataValidations>` : '', '</worksheet>') },
  ];
  if (sst) parts.push({ name: 'xl/sharedStrings.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><sst xmlns="${NS}">`, sst, '</sst>') });
  return zip(parts);
}

// ---------- over the limits of src/xlsx-validation.js (tests/hostile.mjs over) ----------
const b = (s) => new TextEncoder().encode(s); // (a body is bytes)
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences (src/tools/list-data-validation-rules-in-excel.js): a refusal (why()) and the sentences under a
// file (noteTexts(): the rules past the rows and the characters kept, then the reader's notes)
const page = () => pageCode('list-data-validation-rules-in-excel', ['MB', 'MiB', 'QUIET', 'WHY', 'why', 'noteTexts'], { LIMITS, noteLines, overLine, overCharsLine });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why('a.xlsx', e) : null; };
const notes = (what) => async (o) => (o.value && !o.value.error ? (await page()).noteTexts(o.value).find((t) => t.includes(what)) || null : null);
const book = (o) => validationBook(b('"Yes,No"'), o);
// a rule of the Whole number type on cell <at> whose first formula is n characters
const whole = (at, n) => `<dataValidation type="whole" operator="greaterThan" sqref="${at}"><formula1>${'1'.repeat(n)}</formula1></dataValidation>`;
// rules whose characters kept (range and formulas) sum to k: formulas at the text limit, then one for the rest
const keptChars = (k) => {
  const out = []; let left = k, i = 0;
  // (the last but one leaves at least 9 characters, so the last one, C and up to 7 digits and a formula, fits them)
  while (left > 0) {
    const at = `C${++i}`;
    let n = Math.min(LIMITS.text, left - at.length);
    if (left - at.length - n > 0 && left - at.length - n < 9) n -= 9;
    out.push(whole(at, n)); left -= at.length + n;
  }
  return out.join('');
};
// the seed's own rules, as src/xlsx-validation.js ruleChars counts them (a list rule keeps its formula twice, as the
// formula and as its source, and where its items are): A1 (range, "Yes,No" twice, "typed") and B1 (range, the formula
// twice, Lists!A1:A3)
const SEED_CHARS = (2 + 2 * '"Yes,No"'.length + 'typed'.length) + (2 + 2 * 'Lists!$A$1:$A$3'.length + 'Lists!$A$1:$A$3'.length); // (the source as the file writes it, $ kept: 2026-12-17)
// a typed list of n items, each the letter c (two lists of other letters are two lists)
const typed = (at, n, c) => `<dataValidation type="list" sqref="${at}"><formula1>"${Array.from({ length: n }, () => c).join(',')}"</formula1></dataValidation>`;
// one rule per cell of column D, rows 1 to n (n ranges of one sheet)
const many = (n) => Array.from({ length: n }, (_, k) => `<dataValidation type="whole" operator="greaterThan" sqref="D${k + 1}"><formula1>0</formula1></dataValidation>`).join('');
// a value of n characters in a row of Lists
const longCell = (r, col, n) => `<row r="${r}"><c r="${col}${r}" t="inlineStr"><is><t>${'x'.repeat(n)}</t></is></c></row>`;
// column E of Lists filled with values of the text limit up to the characters of items kept for a file, then two lists
// past it (F and G, further down); under: without the two
const ITEM_ROWS = Math.floor(LIMITS.itemChars / LIMITS.text);
const itemLists = (extra) => ({
  lists: Array.from({ length: ITEM_ROWS }, (_, k) => longCell(k + 10, 'E', LIMITS.text)).join('') + (extra ? longCell(ITEM_ROWS + 20, 'F', LIMITS.itemChars - ITEM_ROWS * LIMITS.text + 1) + longCell(ITEM_ROWS + 21, 'G', LIMITS.itemChars - ITEM_ROWS * LIMITS.text + 1) : ''),
  rules: `<dataValidation type="list" sqref="E1"><formula1>Lists!$E$10:$E$${ITEM_ROWS + 9}</formula1></dataValidation>` + (extra ? `<dataValidation type="list" sqref="F1"><formula1>Lists!$F$${ITEM_ROWS + 20}:$F$${ITEM_ROWS + 30}</formula1></dataValidation><dataValidation type="list" sqref="G1"><formula1>Lists!$G$${ITEM_ROWS + 20}:$G$${ITEM_ROWS + 30}</formula1></dataValidation>` : ''),
});
export const over = {
  limits: ['src/xlsx-validation.js#LIMITS'],
  // the check of the file's size before it is read: the page gives the chosen file to its worker
  // (src/xlsx-validation-worker.js, through readValidations), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'the most this page reads in one file', shows: '2,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.xlsx', check: async (file) => {
    const got = [];
    await workerJob('src/xlsx-validation-worker.js', { files: [file], from: 0, count: 1 }, got);
    const r = (got.find((p) => p.what === 'read') || {}).read || {};
    return r.error ? (await page()).why('a.xlsx', r.error) : null;
  } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (2,000,000,000 bytes); the page refuses a file over it from its size before reading it',
    'LIMITS.entries': { what: 'parts, more than this page', code: 'entries', make: () => counted(book(), LIMITS.entries + 1), says: refused },
    'LIMITS.unpacked': 'skip: the sizes the ZIP states are summed before a sheet is read, but a part that states more than deflate can reach from its packed size is refused as damaged first, so an input over 2 GiB unpacked would need more than 100 MB of input or 2 GiB of memory to make; tests/xlsx-validation.mjs holds it with the limit set to 1,000 bytes',
    'LIMITS.sheet': { what: 'a sheet that unpacks', code: 'sheet-big', make: () => declare(book(), 'xl/worksheets/sheet1.xml', LIMITS.sheet + 1), says: refused },
    'LIMITS.part': { what: 'a part (not a sheet)', code: 'part-big', make: () => declare(book(), 'xl/workbook.xml', LIMITS.part + 1), says: refused },
    'LIMITS.cells': 'skip: 8,000,001 cells with a value under the lists would need about 240 MB of sheet XML unpacked and minutes of processor time to make and read; tests/xlsx-validation.mjs holds it with the limit set to 5',
    // rules past those kept (two are in the sheet already, so two more): counted, and said with the limit (under: as
    // many as are kept)
    'LIMITS.rows': { cut: true, what: 'rules at once', count: 2, make: () => book({ rules: many(LIMITS.rows) }), under: () => book({ rules: many(LIMITS.rows - 2) }), says: notes('rules at once') },
    // characters kept: the seed's rules and rules that fill the limit to the character, then two more rules (under:
    // without the two)
    'LIMITS.chars': { cut: true, what: 'characters, the most', count: 2, make: () => book({ rules: keptChars(LIMITS.chars - SEED_CHARS) + whole('D1', 5) + whole('D2', 6) }), under: () => book({ rules: keptChars(LIMITS.chars - SEED_CHARS) }), says: notes('characters, the most') },
    // two formulas one character over the text limit, counted (under: one of the limit's length)
    'LIMITS.text': { cut: true, what: 'Values longer than', count: 2, make: () => book({ rules: whole('D1', LIMITS.text + 1) + whole('D2', LIMITS.text + 1) }), under: () => book({ rules: whole('D1', LIMITS.text) }), says: notes('Values longer than') },
    // two typed lists of one item more than are kept (under: one of as many as are kept)
    'LIMITS.items': { cut: true, what: 'Lists with more than', count: 2, make: () => book({ rules: typed('D1', LIMITS.items + 1, 'a') + typed('D2', LIMITS.items + 1, 'b') }), under: () => book({ rules: typed('D1', LIMITS.items, 'a') }), says: notes('Lists with more than') },
    // the items of one file: a column that fills the characters kept to near the limit, then two lists whose first item
    // goes past it (under: without the two)
    'LIMITS.itemChars': { cut: true, what: 'items kept reached', count: 2, make: () => book(itemLists(true)), under: () => book(itemLists(false)), says: notes('items kept reached') },
    // two sheets each past the ranges compared (under: the two sheets together as many as are compared in one file;
    // the limit holds for the file since 2026-12-17)
    'LIMITS.overlap': { cut: true, what: 'ranges of rules', count: 2, make: () => book({ rules: many(LIMITS.overlap - 1), listRules: many(LIMITS.overlap + 1) }), under: () => book({ rules: many(Math.floor(LIMITS.overlap / 2) - 2), listRules: many(Math.floor(LIMITS.overlap / 2)) }), says: notes('ranges of rules') },
    'LIMITS.gts': { what: 'characters inside its quoted values', code: 'gts', make: () => book({ rules: `<dataValidation prompt="${'>'.repeat(LIMITS.gts + 1)}" sqref="D1"/>` }), says: refused },
  },
};
