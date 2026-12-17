// Trello JSON to Excel: from what src/trello-read.js gives for each board to the tables, and those to a CSV (the cards)
// or an .xlsx workbook (sheets Cards, Checklist items and Comments when there are any, and Summary). No DOM here: the
// page (src/tools/trello-json-to-excel.js) and the Node tests (tests/trello.mjs) both use it.
// Text cells are text (number format 49): a card named =1+1 or 00123 stays as written; counts (comments, attachments,
// the card number) are numbers. Nothing becomes a link or a formula. Building and writing give the thread back through
// the page's pace (src/heavy.js pacer) and stop on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { CARD_HEAD, ITEM_HEAD, COMMENT_HEAD, ARCHIVED, I_ARCHIVED, C_ARCHIVED } from './trello-read.js';

// what is said about a board, on the page and in the Summary sheet: [count, words in the file, string key in tools.mjs,
// said first (the copy leaves it out or shows it otherwise)]
export const BOARD_NOTES = [
  ['actions', 'holds {n} actions, as many as a JSON export keeps (the 1,000 most recent): older comments are not in the file', 'trSayActions', true],
  ['commentsShort', 'comments the cards count that the file does not hold: {n}', 'trSayShort', true],
  ['skipped', 'entries that are not objects, left out: {n}', 'trSaySkipped', true],
  ['badIds', 'ids that are not short text, left out: {n}', 'trSayBadIds', true],
  ['commentsOtherCards', 'comments on cards that are not in the file, left out: {n}', 'trSayOtherCards', true],
  ['checklistsLoose', 'checklists on no card of the file, left out: {n}', 'trSayLoose', true],
  ['unknownList', 'cards whose list is not in the file (its id is in the List column): {n}', 'trSayNoList', true],
  ['unknownLabels', 'label ids not in the file, kept as ids: {n}', 'trSayLabels', true],
  ['unknownMembers', 'member ids not in the file, kept as ids: {n}', 'trSayMembers', true],
  ['unknownChecklists', 'checklist ids not in the file: {n}', 'trSayChecklists', true],
  ['unknownFields', 'custom field values whose field is not in the file, each in a column named by its id: {n}', 'trSayFields', true],
  ['unknownOptions', 'drop-down values whose option is not in the file, kept as ids: {n}', 'trSayOptions', true],
  ['oddDates', 'dates not written as dates, left out of the UTC column and kept in the ISO column: {n}', 'trSayDates', true],
  ['oddValues', 'values that are not text where text belongs, left empty: {n}', 'trSayOdd', true],
  ['sameIds', 'ids given twice (a list, label, member, checklist or field: the first one is used; a card: both rows are kept): {n}', 'trSaySame', true],
  ['commentsNoText', 'comments without text, kept with an empty Comment cell: {n}', 'trSayNoText', false],
  ['renamed', 'custom fields named like a column of the table, with (custom field) after the name: {n}', 'trSayRenamed', false],
  ['repeatRefs', 'label or member ids listed more than once on a card, shown once: {n}', 'trSayRepeat', false],
  ['namesCut', 'names longer than the 32,767 characters a cell holds, cut there: {n}', 'trSayNamesCut', true],
];
// each count as read from a board (stats-notes: every count of the reader is read here or in summary())
export const NOTE_COUNT = {
  actions: (r) => (r.counts.actions >= 1000 ? r.counts.actions : 0), commentsShort: (r) => r.counts.commentsShort, skipped: (r) => r.counts.skipped,
  badIds: (r) => r.counts.badIds, commentsOtherCards: (r) => r.counts.commentsOtherCards, checklistsLoose: (r) => r.counts.checklistsLoose,
  unknownList: (r) => r.counts.unknownList, unknownLabels: (r) => r.counts.unknownLabels, unknownMembers: (r) => r.counts.unknownMembers,
  unknownChecklists: (r) => r.counts.unknownChecklists, unknownFields: (r) => r.counts.unknownFields, unknownOptions: (r) => r.counts.unknownOptions,
  oddDates: (r) => r.counts.oddDates, oddValues: (r) => r.counts.oddValues, sameIds: (r) => r.counts.sameIds, commentsNoText: (r) => r.counts.commentsNoText,
  renamed: (r) => r.counts.renamed, repeatRefs: (r) => r.counts.repeatRefs, namesCut: (r) => r.counts.namesCut,
};
export const SECTION_WORDS = { labels: 'labels', members: 'members', checklists: 'checklists', customFields: 'custom fields', actions: 'actions (comments)' };
export const MISSING_WORDS = 'no section of {what}: those columns are empty';
const fill = (s, n) => s.replace('{n}', n.toLocaleString('en-US'));
export function boardNotes(r) {
  const out = [];
  if (r.missing.length) out.push(MISSING_WORDS.replace('{what}', r.missing.map((k) => SECTION_WORDS[k]).join(', ')));
  for (const [k, w] of BOARD_NOTES) { const n = NOTE_COUNT[k](r); if (n) out.push(fill(w, n)); }
  return out;
}

// docs: [{ name, read }] (read: the reader's board) or [{ name, why }] (not read: the page's sentence)
// archived: keep the archived cards and the cards of archived lists (with their items and comments)
export async function table(docs, { archived = true, pace = noPace } = {}) {
  const index = new Map(), names = [];
  for (const d of docs) if (d.read) for (const f of d.read.fields) if (!index.has(f)) { index.set(f, CARD_HEAD.length + names.length); names.push(f); }
  const width = CARD_HEAD.length + names.length, rows = [], items = [], comments = [];
  let left = 0, k = 0;
  for (const d of docs) {
    if (!d.read) continue;
    const r = d.read, at = r.fields.map((f) => index.get(f)), board = r.name || d.name;
    for (const c of r.cards) {
      if (++k % 500 === 0) await pace({ what: 'table', done: k });
      if (!archived && c[ARCHIVED] !== '') { left++; continue; }
      const row = c.slice(0, CARD_HEAD.length);
      row[0] = board;
      if (width > CARD_HEAD.length) { row.length = width; row.fill('', CARD_HEAD.length); for (let i = 0; i < at.length; i++) row[at[i]] = c[CARD_HEAD.length + i]; }
      rows.push(row);
    }
    for (const x of r.items) if (archived || x[I_ARCHIVED] === '') items.push(board === x[0] ? x : [board, ...x.slice(1)]);
    for (const x of r.comments) if (archived || x[C_ARCHIVED] === '') comments.push(board === x[0] ? x : [board, ...x.slice(1)]);
  }
  return { header: [...CARD_HEAD, ...names], rows, items, comments, length: rows.length, fields: names.length, left, archived };
}

// Counts for the Summary sheet and the lines above the table
export function summary(docs) {
  let read = 0, notRead = 0;
  const perBoard = [];
  for (const d of docs) {
    if (!d.read) { notRead++; perBoard.push([d.name, '', '', '', '', '', '', '', '', '', d.why]); continue; }
    read++;
    const c = d.read.counts;
    perBoard.push([d.name, d.read.name, c.lists, c.listsArchived, c.cards, c.cardsArchived, c.cardsInArchivedLists, c.checklists, c.checkItems, c.comments, boardNotes(d.read).join('; ')]);
  }
  return { files: docs.length, read, notRead, perBoard };
}
export const SUMMARY_HEAD = ['File', 'Board', 'Lists', 'Archived lists', 'Cards', 'Archived cards', 'Cards in archived lists', 'Checklists', 'Checklist items', 'Comments', 'Notes'];

// Rows (2 = the first card) of a sheet that hold a cell longer than an Excel cell holds
export function longCells(rows) {
  const at = [];
  for (let i = 0; i < rows.length; i++) for (const c of rows[i]) if (typeof c === 'string' && c.length > LIMITS.cell) { at.push(i + 2); break; }
  return at;
}

// CSV of the cards: UTF-8 (byte order mark optional), CRLF after each row; formulas: cells a spreadsheet may take as
// formulas (src/safe-out.js csvFormula), counted for the sentence after saving
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(t, { bom = true, pace = noPace } = {}) {
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const h of t.header) if (h && csvFormula(h)) formulas++;
  await pace({ what: 'save', done: 0, total: t.rows.length });
  for (const r of t.rows) {
    await pace({ what: 'save', done: n, total: t.rows.length });
    n++;
    const s = r.map((c) => fit(String(c))); // (cut where an .xlsx cell is: the same copy in both forms)
    for (const v of s) if (v && csvFormula(v)) formulas++;
    buf += s.map(csvCell).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- .xlsx ----------
// Styles: 0 General (numbers), 1 text (49), 2 text with wrapping, 3 bold text.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const cell = (ref, v, head) => {
  if (typeof v === 'number' && Number.isFinite(v) && !head) return `<c r="${ref}"><v>${v}</v></c>`;
  const s = String(v);
  return `<c r="${ref}" t="inlineStr" s="${head ? 3 : s.includes('\n') ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`;
};
const WIDE = { __proto__: null, Board: 20, List: 18, Card: 36, Labels: 20, Members: 20, Description: 50, Notes: 40, Comment: 50, Item: 36, Checklist: 20, Author: 20, URL: 30, File: 28 };

// sheets: [{ name, header, rows }]; the first gets its header row and first column frozen
async function workbook(sheets, { fflate, pace }) {
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xlsxAttr(sheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 2}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${sheets.map((s, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const all = sheets.reduce((a, s) => a + s.rows.length, 0);
  let done = 0;
  for (let k = 0; k < sheets.length; k++) {
    const { header, rows } = sheets[k];
    const part = new fflate.ZipDeflate(`xl/worksheets/sheet${k + 1}.xml`, { level: 6 }); zip.add(part);
    const letters = header.map((h, i) => colName(i));
    const rowXml = (cells, n, head) => { let s = `<row r="${n}">`; for (let i = 0; i < cells.length; i++) if (cells[i] !== '' && cells[i] !== undefined) s += cell(letters[i] + n, cells[i], head); return s + '</row>'; };
    const cols = header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 12}" customWidth="1"/>`).join('');
    const pane = k === 0 ? '<sheetViews><sheetView workbookViewId="0"><pane xSplit="3" ySplit="1" topLeftCell="D2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' : '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}">${pane}<cols>${cols}</cols><sheetData>` + rowXml(header, 1, true);
    let n = 1;
    for (const r of rows) {
      await pace({ what: 'save', done: done, total: all });
      done++;
      xml += rowXml(r, ++n);
      if (xml.length >= 1 << 20) { part.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
    }
    part.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// the sheets of a copy: Cards, then Checklist items and Comments when there are any, then Summary
export function sheetsOf(t, sum) {
  const out = [{ name: 'Cards', header: t.header, rows: t.rows }];
  if (t.items.length) out.push({ name: 'Checklist items', header: ITEM_HEAD, rows: t.items });
  if (t.comments.length) out.push({ name: 'Comments', header: COMMENT_HEAD, rows: t.comments });
  const lines = [['Files chosen', sum.files], ['Boards read', sum.read], ['Files not read', sum.notRead], ['Cards in this copy', t.length],
    ['Archived cards', t.archived ? 'kept (see the Archived column)' : `left out: ${t.left.toLocaleString('en-US')}`],
    ['Dates are in UTC, as the file stores them; the ISO columns hold them as written.'], [''], SUMMARY_HEAD, ...sum.perBoard];
  out.push({ name: 'Summary', header: lines[0], rows: lines.slice(1) });
  return out;
}
export async function xlsxBlob(t, sum, { fflate, pace = noPace } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const sheets = sheetsOf(t, sum);
  for (const s of sheets) { if (s.rows.length + 1 > LIMITS.rows) throw new RangeError('rows'); if (s.header.length > LIMITS.cols) throw new RangeError('cols'); }
  return workbook(sheets, { fflate, pace });
}
