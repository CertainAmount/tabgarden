// Break Links in Excel: the words of the page and of the report it saves (what each kind of place gets, why a link is
// left, how to clear it in Excel) and the report as a CSV. No DOM here: the page (src/tools/break-links-in-excel.js) and
// the Node tests (tests/xlsx-break.mjs) both use it, so the screen and the saved report say the same.
import { noPace } from './heavy.js';
import { csvFormula } from './safe-out.js';
import { KIND, TYPE, UNSURE, targetText } from './xlsx-links-sheet.js';

export { KIND, TYPE, targetText };

// What the copy gets for each kind of place the reader finds (src/xlsx-links.js KINDS): the column «In the copy»
export const DOES = {
  cell: 'Turned into the result saved with it, when the file has one',
  name: 'Removed when nothing else in the workbook uses it (box below)',
  validation: 'Removed only if you tick the box below',
  format: 'Removed only if you tick the box below',
  sparkline: 'Left as it is (listed)',
  chart: 'Left as it is (listed)',
  shape: 'Left as it is (listed)',
  control: 'Left as it is (listed)',
  object: 'Left as it is (listed)',
  table: 'Left as it is (listed)',
  pivot: 'Left as it is (listed)',
  connection: 'Left as it is (listed)',
  query: 'Left as it is (listed)',
  hyperlink: 'Left as it is: a hyperlink, not a workbook link',
  picture: 'Left as it is (listed)',
  consolidate: 'Left as it is (listed)',
  other: 'Left as it is (listed)',
  part: 'Left as it is (listed)',
};

// Why a cell formula that names another workbook is left (src/xlsx-break.js counts)
export const CELL_WHY = {
  noValue: 'the file holds no saved result for this formula, so there is no number to keep',
  sharedLeft: 'a formula shared by several cells, and one of them has no saved result: the cells are left together',
  metadata: 'a dynamic array or linked data type (the cell carries metadata this page does not rewrite)',
  oddType: 'the cell is stored in a way this page does not rewrite',
  dataTable: 'a what-if data table',
  called: 'it calls a name that points into another workbook, a function there perhaps, so it is not turned into a value',
};
// Why a defined name that names another workbook is left (src/xlsx-break.js breakLinks names[].why)
export const NAME_WHY = {
  used: 'something in the workbook still uses this name, or has the same word (a function, a table’s column, a sheet)',
  builtin: 'one of Excel’s own names (a print area, print titles or a filter range)',
  off: 'the box to remove names was not ticked',
  macros: 'the workbook has macros, which may use the name',
  unsure: 'part of the workbook could not be searched for uses of the name',
};
// Why other kinds are left, and how to clear each in Excel for Windows (Microsoft's article on breaking a link names
// charts, shapes, names and query parameters as places to look; the routes are the menus of Excel for Windows)
export const KIND_WHY = {
  validation: 'a data validation rule: removing it takes the drop-down or check away, so it is removed only when you tick the box',
  format: 'a conditional formatting rule: removing it takes the formatting away, so it is removed only when you tick the box',
  sparkline: 'a sparkline’s source range',
  chart: 'a chart series, title or label (this page does not rewrite charts yet)',
  shape: 'a shape or text box linked to a cell, a picture of cells, or the macro a shape runs',
  control: 'a control’s linked cell, list range or macro',
  object: 'a linked object (OLE)',
  table: 'a table column formula',
  pivot: 'a PivotTable’s source',
  connection: 'a data connection',
  query: 'a query table',
  picture: 'a picture kept in a file outside the workbook, not a workbook link',
  consolidate: 'a source of Data > Consolidate',
  other: 'another formula in a sheet',
  part: 'a part of the file this page searches but does not change',
  listed: 'an entry of the file’s list of linked files that comes before an entry still in use',
};
// Why an entry of the list of linked files that no place uses stays (src/xlsx-break.js listWhy, named)
export const LISTED_WHY = {
  before: KIND_WHY.listed,
  named: 'its number is still named in a part this page does not change',
  notWhole: 'the copy could not be read to the end, so whether something uses it is not known',
  unsearched: 'a part of the workbook could not be searched for its number',
  missing: 'an entry of the list names a part that is not in the file, so the list is left as it is',
  check: 'without it the copy did not read as well as with it, so the list is left as it is',
};
export const EXCEL = {
  cell: 'Copy the cell, then Home > Paste > Paste Values.',
  name: 'Formulas > Name Manager: select the name, then Delete.',
  validation: 'Select the cells, Data > Data Validation, then Clear All or change the Source.',
  format: 'Home > Conditional Formatting > Manage Rules: edit or delete the rule.',
  sparkline: 'Select the sparkline, Sparkline > Edit Data, and point it at this workbook.',
  chart: 'Select the series or title and change its formula in the formula bar, or copy the chart and paste it as a picture.',
  shape: 'Select the shape and clear the formula bar; for a button, right-click > Assign Macro.',
  control: 'Right-click the control > Format Control > Control, and change the cell link or input range; for a macro, right-click > Assign Macro.',
  object: 'Select the object and delete it, or paste it again as a picture.',
  table: 'Select the column, then Home > Paste > Paste Values over it.',
  pivot: 'PivotTable Analyze > Change Data Source, or copy the PivotTable and paste values.',
  connection: 'Data > Queries and Connections: right-click the connection, then Delete.',
  query: 'Data > Queries and Connections: right-click the query, then Delete.',
  picture: 'Select the picture and delete it, or put in a picture stored in the workbook.',
  consolidate: 'Data > Consolidate: select the reference, then Delete.',
  other: 'Look at the sheet in Excel: the formula is outside the cells this page changes.',
  part: 'We have no Excel steps for it; the place names the part of the file it is in.',
  listed: 'Data > Queries and Connections > Workbook Links: the menu (...) beside the workbook, then Break links.',
};
// a place left in the copy: { why, excel } (reason: the engine's for a cell or a name)
export function leftWords(kind, reason) {
  if (kind === 'cell') return { why: CELL_WHY[reason] || CELL_WHY.oddType, excel: EXCEL.cell };
  if (kind === 'listed') return { why: LISTED_WHY[reason] || LISTED_WHY.before, excel: EXCEL.listed };
  if (kind === 'name') return { why: NAME_WHY[reason] || NAME_WHY.used, excel: EXCEL.name };
  return { why: KIND_WHY[kind] || KIND_WHY.other, excel: EXCEL[kind] || EXCEL.other };
}

// What the copy holds that the reader does not look into, or counts only: a link can be there without a place in the list.
// The words of each, for the line under «Links left in the copy»
const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
export function unseen({ counts: c, present: p }) {
  const out = [];
  if (c.indirect) out.push(many(c.indirect, 'formula with INDIRECT that takes its reference from a text', 'formulas with INDIRECT that take their reference from a text'));
  if (c.built) out.push(many(c.built, 'HYPERLINK formula with an address put together', 'HYPERLINK formulas with an address put together'));
  if (c.queries) out.push(many(c.queries, 'data connection of a Power Query query', 'data connections of Power Query queries'));
  else if (p.query) out.push('Power Query queries');
  if (c.servers) out.push(many(c.servers, 'data connection that names no file (a server, for example)', 'data connections that name no file (a server, for example)'));
  if (p.model) out.push('a Data Model');
  if (p.macros) out.push('VBA macros');
  return out;
}

// What is left in the copy, from the reader's list of the copy (src/xlsx-links.js findLinks, rows kept) and the engine's
// reasons: x is the result of src/xlsx-break.js breakLinks. Adds to x: leftRows [{ kind, sheet, place, target, text,
// why, excel }], leftBy { kind: n }, listedBy { reason: n }, hyperlinks (links to files that are hyperlinks: not workbook links, left), broken
// (places taken away), whole (the copy was read to the end), unseen (what it does not look into).
export function outcome(x) {
  const copy = x.copy, byId = new Map(copy.targets.map((t) => [t.id, t]));
  const names = new Map(x.names.filter((n) => n.action === 'left').map((n) => [`${n.sheet}\u0000${n.name}`, n.why]));
  const leftRows = [], leftBy = {};
  let hyperlinks = 0;
  for (const r of copy.rows || []) {
    if (r.kind === 'hyperlink') { hyperlinks++; continue; }
    const reason = r.kind === 'cell' ? x.left.get(`cell\u0000${r.sheet}\u0000${r.place}`) : r.kind === 'name' ? names.get(`${r.sheet}\u0000${r.place}`) : null;
    const t = byId.get(r.t);
    leftRows.push({ kind: r.kind, sheet: r.sheet, place: r.place, target: t ? targetText(t) : '', text: r.text, ...leftWords(r.kind, reason), ...(t && t.unsure ? { why: `${KIND_WHY[r.kind] || KIND_WHY.other}; its source is ${UNSURE}` } : {}) });
    leftBy[r.kind] = (leftBy[r.kind] || 0) + 1;
  }
  // the formulas that call a name of another workbook (Fx(2), Fx being [1]!Fx): the reader lists the name, not these cells
  for (const c of x.called || []) { leftRows.push({ kind: 'cell', sheet: c.sheet, place: c.place, target: '', text: c.text, ...leftWords('cell', 'called') }); leftBy.cell = (leftBy.cell || 0) + 1; }
  // entries of the list that nothing uses but stay, because an entry after them is used (their numbers would move)
  // or for another reason: the number was found in a part the reader does not read, or that could not be told
  const named = new Map((x.named || []).map((n) => [n.index, n.part])), listedBy = {};
  for (const t of copy.targets) if (t.listed && !t.uses) {
    const why = named.has(t.index) ? 'named' : x.listWhy || 'before', w = leftWords('listed', why);
    const where = why === 'named' ? named.get(t.index) : why === 'unsearched' ? x.unsearched.slice(0, 3).join(', ') : '';
    leftRows.push({ kind: 'listed', sheet: '', place: `[${t.index}]`, target: targetText(t), text: '', ...w, why: where ? `${w.why} (${where})` : w.why });
    leftBy.listed = (leftBy.listed || 0) + 1;
    listedBy[why] = (listedBy[why] || 0) + 1;
  }
  const over = (copy.counts.over || 0) + ((x.counts.called || 0) - (x.called || []).length);
  const broken = x.counts.frozen + x.counts.namesRemoved + x.counts.validationRemoved + x.counts.formatsRemoved;
  return Object.assign(x, { leftRows, leftBy, listedBy, hyperlinks, over, broken, unseen: unseen(copy), leftCount: leftRows.length + over, whole: !copy.counts.missingParts && !copy.counts.unreadSheets && !copy.counts.longFormulas && !copy.counts.unsearched });
}

// ---------- the report ----------
// rows: [action, place type, sheet, place, target or name, formula before, value kept, why]
export const HEAD = ['Action', 'Place type', 'Sheet', 'Place', 'Target or name', 'Formula before', 'Value kept', 'Why'];
const TYPE_WORD = { n: 'number', str: 'text', b: 'TRUE/FALSE', e: 'error', d: 'date' };
const valueWord = (r) => (r.type === 'b' ? (r.value === '1' ? 'TRUE' : 'FALSE') : r.value);
export function reportRows(x) {
  const out = [];
  for (const r of x.frozen) out.push(['Turned into its saved value', KIND.cell, r.sheet, r.cell, '', r.formula, valueWord(r), `the result saved in the file (${TYPE_WORD[r.type] || r.type})`]);
  if (x.counts.over) out.push(['Turned into its saved value', KIND.cell, '', '', '', '', '', `${x.counts.over.toLocaleString('en-US')} more cells, counted but not listed here`]);
  for (const n of x.names) if (n.action === 'removed') out.push(['Removed', KIND.name, n.sheet, n.name, n.name, n.text, '', 'it names another workbook and nothing in this workbook uses it']);
  for (const r of x.rules) out.push(['Removed', KIND[r.kind], r.sheet, r.place, '', '', '', 'you ticked the box to remove these rules']);
  for (const l of x.leftRows) out.push(['Left', KIND[l.kind] || l.kind, l.sheet, l.place, l.target, l.text, '', `${l.why} — ${l.excel}`]);
  for (const p of x.removed) out.push(['Part taken out', '', '', p, '', '', '', p.toLowerCase().endsWith('calcchain.xml') ? 'the calculation chain; Excel builds it again' : 'a part of the list of linked files nothing uses any more']);
  for (const p of x.changed) out.push(['Part written again', '', '', p, '', '', '', '']);
  out.push(['Parts copied unchanged', '', '', '', '', '', '', `${x.copied.toLocaleString('en-US')} parts, byte for byte as compressed in the file`]);
  return out;
}
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function reportCsv(x, { bom = true, pace = noPace } = {}) {
  const rows = reportRows(x), enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = HEAD.join(',') + '\r\n', formulas = 0, n = 0;
  for (const r of rows) {
    if ((n & 1023) === 0) await pace({ done: n, total: rows.length });
    n++;
    for (const v of r) if (v && csvFormula(v)) formulas++;
    buf += r.map((c) => csvCell(String(c))).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas, rows: rows.length };
}
