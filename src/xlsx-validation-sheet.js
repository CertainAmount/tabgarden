// List Data Validation Rules in Excel: the words of the list (types, conditions, sources, problems, notes) and the list
// as a CSV, as tab-separated text for the clipboard, and as an .xlsx workbook (Rules, Items and Notes sheets). No DOM
// here: the page (src/tools/list-data-validation-rules-in-excel.js) and the Node tests (tests/xlsx-validation.mjs) both
// use it, so the screen, the copied text and the saved list use the same words and columns.
// Every cell of the .xlsx is a text cell (number format 49): a formula or an item from the workbook is written as its
// text, never as a formula or a link. Writing gives the thread back through the page's pace (src/heavy.js pacer) and
// stops on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { LIMITS as READ, serialText } from './xlsx-validation.js';

const num = (n) => Number(n).toLocaleString('en-US');
// (the tables below have no prototype: a type, operator or style from the file such as constructor or __proto__
// reads nothing from Object.prototype)
export const TYPE = { __proto__: null, none: 'Any value', whole: 'Whole number', decimal: 'Decimal', list: 'List', date: 'Date', time: 'Time', textLength: 'Text length', custom: 'Custom' };
const LEAD = { __proto__: null, whole: 'Whole number', decimal: 'Decimal', date: 'Date', time: 'Time', textLength: 'Length' };
const OP = { __proto__: null, between: 'between {1} and {2}', notBetween: 'not between {1} and {2}', equal: 'equal to {1}', notEqual: 'not equal to {1}', greaterThan: 'greater than {1}', lessThan: 'less than {1}', greaterThanOrEqual: 'greater than or equal to {1}', lessThanOrEqual: 'less than or equal to {1}' };
export const STYLE = { __proto__: null, stop: 'Stop', warning: 'Warning', information: 'Information' };
export const TYPED = 'Typed in the rule';
const PLAIN = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

// a value of a condition: a date or time rule's number as the date or time it stands for; another plain number as it
// is written; anything else is a formula or a reference, shown with = in front (the file keeps it without)
function value(f, r) {
  const t = String(f).trim();
  if (!t) return '(none)';
  if (PLAIN.test(t)) return ((r.type === 'date' || r.type === 'time') && serialText(t, r.type, r.d1904)) || t;
  return '=' + t;
}
// the condition of a rule in words
export function conditionOf(r) {
  if (r.type === 'none') return 'Any value';
  if (r.type === 'list') return 'A value from the list';
  if (r.type === 'custom') return r.f1 ? `The formula is TRUE: =${r.f1}` : 'The formula is TRUE: (none)';
  if (!LEAD[r.type]) return `Type “${r.type}”`;
  const words = OP[r.op];
  if (!words) return `${LEAD[r.type]}, operator “${r.op}”: ${value(r.f1, r)}${r.f2 ? ', ' + value(r.f2, r) : ''}`;
  return `${LEAD[r.type]} ${words.replace('{1}', value(r.f1, r)).replace('{2}', value(r.f2, r))}`;
}
const flag = (r, k) => r.flags.find((f) => f[0] === k);
// where a list's items come from (empty for a rule that is not a list)
export function whereOf(r) {
  if (r.type !== 'list') return '';
  if (r.where === 'typed') return TYPED;
  const b = flag(r, 'book');
  if (b) return `Another workbook: ${b[1]}`;
  // a list given by a formula, or a broken one: the formula as the file writes it (#REF! and all)
  return r.where || r.f1 || '';
}

// a problem of a rule, in words; what it says is certain from the file (a name that is not in it, a sheet that is not
// in it, #REF!, cells that hold no value)
export const PROBLEM = {
  __proto__: null,
  ref: () => 'Broken: the formula holds #REF!, a reference to cells that no longer exist',
  'no-name': (x) => `Broken: no name “${x}” in this workbook`,
  'name-ref': (x) => `Broken: the name “${x}” refers to #REF! or to nothing`,
  'no-sheet': (x) => `Broken: no sheet named “${x}” in this workbook`,
  'no-link': (x) => `Broken: ${x} is not in the workbook’s list of linked files`,
  'no-list': () => 'Broken: the rule holds no list',
  'no-column': (x) => `Broken: no column “${x}” in that table`,
  'no-cells': (x) => `Broken: the sheet “${x}” holds no cells this page can read`,
  'no-rows': () => 'Empty: the table has no data rows',
  empty: (n) => `Empty: none of the ${num(n)} source cells holds a value`,
};
export function problemsOf(r, s) {
  const out = r.problems.map(([k, x]) => (PROBLEM[k] ? PROBLEM[k](x) : k));
  if (s && s.kind === 'cells' && s.done && s.count === 0 && !s.noValue) out.push(PROBLEM.empty(s.cells));
  return out;
}
export const broken = (r, s) => problemsOf(r, s).length > 0;

// what a row's flag says (Notes column, and the page's table)
export const FLAG = {
  __proto__: null,
  x14: () => 'kept in the sheet’s extension list (x14)',
  hidden: (x) => (x === 'veryHidden' ? 'on a very hidden sheet' : 'on a hidden sheet'),
  type: () => 'a type this page does not know',
  op: () => 'an operator this page does not know',
  message: () => 'checks nothing; it only shows a message',
  nocheck: () => 'checks nothing and shows no message',
  'alert-off': () => 'the error alert is off, so a value outside the rule can be entered',
  'prompt-off': () => 'the input message is turned off',
  'prompts-off': () => 'input messages are turned off for the whole sheet',
  formula: () => 'the list comes from a formula, which this page does not work out',
  book: (x) => `the list is in another workbook${x ? ` (${x})` : ''}, which this page does not open`,
  'not-line': () => 'the source cells are not one row or one column, so their items are not listed',
  overlap: (x) => `covers a cell that another rule on this sheet covers too (${x})`,
  cut: () => 'a value here is longer than 32,767 characters; only its start is in this list',
  relative: () => 'the reference has no $ for a row or column, so Excel moves it from cell to cell of the range; it is shown here as the file writes it',
  'name-rel': (x) => `the name “${x}” refers to a range with no $, which moves with the cell that uses it, so its items are not listed`,
};
export function notesOf(r, s) {
  const out = r.flags.map(([k, x]) => (FLAG[k] ? FLAG[k](x) : k));
  if (s) {
    if (s.order) out.push('the rows of the source sheet are not in order in the file, so its items are counted but not listed');
    if (s.over) out.push(`the list holds more than the ${num(READ.items)} items this page keeps for one list; Item count counts them all`);
    if (s.charsOver) out.push('not all items are listed: the items kept reached the characters this page keeps');
    if (s.cut) out.push('an item is longer than 32,767 characters; only its start is listed');
    if (s.noValue) out.push(`source cells that hold a formula saved without its value, which this page does not calculate: ${num(s.noValue)}`);
    if (s.kind === 'cells' && s.done && s.cells > s.count + (s.noValue || 0) && (s.count > 0 || s.noValue)) out.push(`empty source cells: ${num(s.cells - s.count - (s.noValue || 0))} of ${num(s.cells)}`);
  } else if (r.src !== null && r.src !== undefined) out.push('the items were not read (reading stopped)');
  return out.join('; ');
}
const msg = (title, text) => (title && text ? `${title}: ${text}` : title || text || '');
// cap: the most characters of the Items cell (the saved .xlsx: a cell holds 32,767); past it the cell stops at an
// item's end and says how many more the Items sheet holds, and the Notes cell says so too
export const ITEMS_REST = (n) => ` … and ${num(n)} more, see the Items sheet`;
function itemsCell(items, cap) {
  const all = items.join('; ');
  if (!(all.length > cap)) return { text: all, left: 0 };
  let t = '', k = 0;
  for (; k < items.length; k++) {
    const next = (k ? t + '; ' : '') + items[k];
    if (next.length + ITEMS_REST(items.length - k - 1).length > cap) break;
    t = next;
  }
  return { text: t + ITEMS_REST(items.length - k), left: items.length - k };
}
export function cellsOf(r, s, { cap = Infinity } = {}) {
  const list = r.type === 'list';
  const ic = s ? itemsCell(s.items, cap) : { text: '', left: 0 };
  const items = ic.text;
  // (a source reaches the list only with the file's result, once its cells were read)
  // (left empty when some source cells hold a formula saved without its value: how many items there are is not known)
  const count = list && s && !s.noValue ? String(s.count) : '';
  return [r.sheet, r.range, TYPE[r.type] || r.type, conditionOf(r), whereOf(r), items, count, problemsOf(r, s).join('; '),
    list ? (r.arrow ? 'Yes' : 'No') : '', r.type === 'none' ? '' : r.blank ? 'Yes' : 'No', msg(r.prompt.title, r.prompt.text),
    r.type === 'none' ? (r.alert.title || r.alert.text ? msg(r.alert.title, r.alert.text) : '') : !r.alert.show ? 'Off' : `${STYLE[r.alert.style] || r.alert.style}${r.alert.title || r.alert.text ? ' — ' + msg(r.alert.title, r.alert.text) : ''}`,
    r.f1, r.f2, [notesOf(r, s), ic.left ? `the Items cell holds the first ${num(s.items.length - ic.left)} of ${num(s.items.length)} items listed; the Items sheet has them all` : ''].filter(Boolean).join('; ')];
}
// a list rule whose items are not all listed here, and not because it is broken: a formula, another workbook, cells
// that are not one row or column, a name with no $, formula cells without a value, rows out of order, more items
// than kept, or cells not read (said with its count on the page, so that "no rule is broken" does not read as "every
// list was listed")
export function partialList(r, s) {
  if (r.type !== 'list' || broken(r, s) || r.where === 'typed' && s && !s.over && !s.charsOver) return false;
  if (!s) return true;
  return !!(s.order || s.over || s.charsOver || s.noValue || (s.kind === 'cells' && !s.done));
}
export const HEAD = ['Sheet', 'Range', 'Type', 'Condition', 'Source', 'Items', 'Item count', 'Problem', 'In-cell dropdown', 'Ignore blank', 'Input message', 'Error alert', 'Formula 1', 'Formula 2', 'Notes'];

// a rule's type and condition in one phrase (the page's Rule column; the saved list keeps Type and Condition apart)
export function ruleOf(r) {
  if (r.type === 'list') return 'List';
  if (r.type === 'custom') return `Custom formula: ${r.f1 ? '=' + r.f1 : '(none)'}`;
  const c = conditionOf(r);
  return r.type === 'textLength' && c.startsWith('Length') ? 'Text length' + c.slice(6) : c;
}

// The sentences about one read file, written so that a count of 0, 1 or many reads the same way ("Label: n"); the
// page shows them and tests/xlsx-validation.mjs makes them for 0, 1, 2, 200, 201 and the rules kept + 1.
export const SAY = {
  found: (n) => `Data validation rules found: ${num(n)}.`,
  // n: every broken rule of the file; notKept: those among them past the rules kept (counted by the reader, not in the
  // table), so that a file whose only broken rule is past what is kept is not said to have none
  broken: (n, notKept = 0) => [`Broken rules: ${num(n)}.`, notKept ? `Broken rules past the rules kept, so not in the table, Copy table or the saved list: ${num(notKept)}.` : '',
    n > notKept ? 'The Problem column says what is missing or empty.' : ''].filter(Boolean).join(' '),
  brokenNone: 'No rule here is broken: the names, sheets, tables and linked files the rules name are all in the workbook.',
  listsPart: (n) => `Drop-down lists whose items are not all listed: ${num(n)}. The Notes column says why for each.`,
  listsAll: 'Each drop-down list here has its items listed.',
  // the same, when a list's reference has no $ over more than one cell: its items are those of the range as written
  listsAllRel: 'Each drop-down list here has its items listed. For a list whose Notes say its reference has no $, they are the items of the range as the file writes it; Excel moves that range from cell to cell.',
  cap: (n, total, bad) => (n < total ? `${bad ? 'Broken rules' : 'Rules'} shown: the first ${num(n)} of ${num(total)}` : `${bad ? 'Broken rules' : 'Rules'}: ${num(total)}`),
  more: (n) => `Rules not shown here: ${num(n)}. Copy table and the saved list have them.`,
};
const srcOf = (f, r) => (r.src !== null && r.src !== undefined && f.read && f.read.sources ? f.read.sources[r.src] : null);
// the lines under a file's summary: broken rules, then lists not all listed (those not broken: partialList), or that
// every list is listed, only when the file was read to the end with every rule kept; [class, text]
export function stateLines(f) {
  const out = [], r = f.read;
  if (!r || !r.counts.rules) return out;
  let nBad = 0, keptF = 0, lists = 0, part = 0, badLists = 0, rel = 0;
  for (const x of f.rows) {
    const s = srcOf(f, x), b = broken(x, s);
    if (b) nBad++;
    if (x.problems.some((p) => p[0] !== 'no-rows')) keptF++; // as the reader counts broken (counts.broken)
    if (x.type !== 'list') continue;
    lists++;
    if (b) badLists++; else if (partialList(x, s)) part++;
    else if (x.flags.some((g) => g[0] === 'relative')) rel++;
  }
  // the broken rules past the rules kept: the reader's count less those kept (not when the reading was stopped, as the
  // rows read last may not have reached the page yet)
  const notKept = f.stopped || r.partial ? 0 : Math.max(0, r.counts.broken - keptF);
  if (nBad + notKept) out.push(['cx-err dv-broken', SAY.broken(nBad + notKept, notKept)]);
  else if (r.sources) out.push(['hint dv-broken-none', SAY.brokenNone]);
  if (part) out.push(['hint dv-lists-part', SAY.listsPart(part)]);
  else if (lists && !badLists && r.sources && readWhole(f) && !r.counts.over && !r.counts.overChars) out.push(['hint dv-lists-all', rel ? SAY.listsAllRel : SAY.listsAll]);
  return out;
}

export const NOT_WHOLE = 'This file was not read to the end, so a rule may be in what was not read.';
export const NONE_HERE = 'No data validation rule was found on the sheets this page reads.';
// Whether a file was read to the end: not stopped, no sheet left unread. Only then may the page say that no rule was
// found.
export const readWhole = (f) => !!f.read && !f.stopped && !f.read.partial && !f.read.counts.unreadSheets;

// Every count the reader keeps and its sentence; [key, words, said first]. The sentences go under the table on the
// page and onto the Notes sheet. (Counts not here: rules, said in the summary line; over and overChars, said with their
// limits by overLine and overCharsLine.)
export const NOTES = [
  ['unreadSheets', 'Sheets in the workbook’s list that could not be read (no part, or a part of a kind this page does not read): {n}. A rule on them is not listed.', true],
  ['missingParts', 'Tables or linked files that the workbook names but does not hold: {n}.', true],
  ['overlapUnchecked', 'Sheets not compared for cells that two rules cover, because the ranges of rules in the file passed 10,000: {n}.', true],
  ['itemChars', 'Lists whose items were not all listed because the items kept reached the characters this page keeps (16,777,216 in one file, 67,108,864 with the rules of one run): {n}. Their Item count is still right.', true],
  ['order', 'Lists whose sheet keeps its rows out of order in the file: {n}. Their items are counted, not listed.', true],
  ['cut', 'Values longer than 32,767 characters: {n}. They are cut there in the list; the file is not changed.', true],
  ['broken', 'Rules with a broken formula: {n}. The Problem column says what is missing (a name, a sheet, a linked file, a list) or where #REF! is.', false],
  ['emptyLists', 'Rules whose list takes its items from cells that hold no value: {n}.', false],
  ['itemsOver', 'Lists with more than 1,000 items: {n}. The first 1,000 are listed; Item count counts them all.', false],
  ['formulas', 'Lists given by a formula such as INDIRECT or OFFSET: {n}. This page does not calculate, so their items are not listed.', false],
  ['otherBook', 'Lists in another workbook: {n}. That file is not opened, so their items are not listed.', false],
  ['notLine', 'Lists from cells that are not one row or one column: {n}. Their items are not listed.', false],
  ['relNames', 'Lists through a name whose range has no $ (it moves with the cell that uses it): {n}. Their items are not listed.', false],
  ['noValue', 'Lists whose source cells include formulas saved without their value: {n}. This page does not calculate them, so those items, and the Item count, are not known.', false],
  ['relative', 'Rules over more than one cell whose reference has no $: {n}. Excel moves such a reference from cell to cell; it is shown as the file writes it.', false],
  ['overlaps', 'Rules over a cell that another rule on the same sheet covers too: {n}.', false],
  ['alertOff', 'Rules whose error alert is off: {n}. A value outside such a rule can be entered.', false],
  ['promptOff', 'Rules with an input message that is turned off: {n}.', false],
  ['messageOnly', 'Rules that check nothing and only show a message: {n}.', false],
  ['noCheck', 'Rules that check nothing and show no message: {n}.', false],
  ['x14', 'Rules kept in a sheet’s extension list (x14): {n}. They are listed like the others.', false],
  ['hiddenRules', 'Rules on hidden or very hidden sheets: {n}.', false],
  ['chartSheets', 'Chart sheets: {n}. They hold no rules and are not read.', false],
];
// each count read by name (tests/stats-notes.mjs looks for every count of the reader read where its sentence is made)
export function noteLines(r) {
  const { unreadSheets, missingParts, overlapUnchecked, itemChars, order, cut, broken: bad, emptyLists, itemsOver, formulas, otherBook, notLine, relNames, noValue, relative, overlaps, alertOff, promptOff, messageOnly, noCheck, x14, hiddenRules, chartSheets } = r.counts;
  const n = { unreadSheets, missingParts, overlapUnchecked, itemChars, order, cut, broken: bad, emptyLists, itemsOver, formulas, otherBook, notLine, relNames, noValue, relative, overlaps, alertOff, promptOff, messageOnly, noCheck, x14, hiddenRules, chartSheets };
  return NOTES.filter(([k]) => n[k]).map(([k, words, lead]) => ({ key: k, text: words.replace('{n}', num(n[k])), lead }));
}
export const overLine = (r) => (r.counts.over ? `Rules found and counted but not kept, as this page keeps ${num(READ.rows)} rules at once: ${num(r.counts.over)}.` : null);
export const overCharsLine = (r) => (r.counts.overChars ? `Rules found and counted but not kept, as the rules kept already hold ${num(READ.chars)} characters, the most this page keeps at once: ${num(r.counts.overChars)}.` : null);

// What this page reads, and what it does not (the page lists both; so does the Notes sheet)
export const LOOKED = [
  'the data validation rules of every worksheet, those Excel keeps in a sheet’s extension list (x14) too',
  'each rule’s type, operator and values, with the dates and times of date and time rules',
  'the items of a drop-down list typed into the rule, or kept in cells of the workbook: through a range, a defined name or a table column',
  'the input message and the error alert of each rule',
];
export const NOT_LOOKED = [
  'lists and values worked out by a formula (INDIRECT, OFFSET and the like): the formula is listed',
  'lists kept in another workbook: the file is named',
  'whether the values in the cells follow the rules',
  'chart sheets, VBA macro code, and .xls, .xlsb and .ods files',
];

// ---------- the rows ----------
// files: [{ name, read: { counts, sources, … }, rows: [row], stopped } | { name, why }]
export function ruleRows(files, { cap = Infinity } = {}) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    const pre = many ? [f.name] : [];
    const blank = HEAD.slice(0, -1).map(() => '');
    if (!f.read) { out.push([...pre, ...blank, 'Not read: ' + f.why]); continue; }
    const src = (r) => (r.src !== null && r.src !== undefined && f.read.sources ? f.read.sources[r.src] : null);
    for (const r of f.rows) out.push([...pre, ...cellsOf(r, src(r), { cap })]);
    if (f.stopped) out.push([...pre, ...blank, 'Stopped — partial: the rules above were found before Stop.']);
    else if (!readWhole(f)) out.push([...pre, ...blank, NOT_WHOLE]);
    else if (!f.rows.length) out.push([...pre, ...blank, NONE_HERE]);
  }
  return { header: [...(many ? ['File'] : []), ...HEAD], rows: out };
}
// the items of each list that holds any, one row each (the Items sheet)
export function itemRows(files) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    if (!f.read || !f.read.sources) continue;
    for (const s of f.read.sources) {
      if (!s.items.length) continue;
      const where = s.kind === 'typed' ? `${TYPED}: ${s.items.join(',')}` : s.where;
      s.items.forEach((x, i) => out.push([...(many ? [f.name] : []), where, String(s.rules), String(i + 1), x]));
    }
  }
  return { header: [...(many ? ['File'] : []), 'Source', 'Rules using it', 'Item no.', 'Item'], rows: out };
}
export function notesRows(files) {
  const out = [['This list is what is written in the file; the workbook is not changed, and no formula is calculated.'], ['']];
  for (const f of files) {
    if (!f.read) { out.push([`${f.name}: not read. ${f.why}`]); continue; }
    out.push([`${f.name}: rules: ${num(f.read.counts.rules)}.${f.stopped ? ' Stopped — partial.' : ''}`]);
    if (!readWhole(f)) out.push([NOT_WHOLE]);
    for (const x of [overLine(f.read), overCharsLine(f.read)]) if (x) out.push([x]);
    for (const n of noteLines(f.read)) out.push([n.text]);
  }
  out.push([''], ['Looked at:'], ...LOOKED.map((x) => ['- ' + x]), [''], ['Not looked at:'], ...NOT_LOOKED.map((x) => ['- ' + x]));
  return out;
}

// ---------- CSV and copied text ----------
// CSV: UTF-8 (byte order mark optional), CRLF after each row. Copied text: tab between cells, CRLF between rows, a cell
// with a tab, a line end or a double quote put in double quotes (as spreadsheets paste it). formulas: cells a
// spreadsheet may take as formulas (src/safe-out.js csvFormula), counted for the sentence after saving or copying.
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const tsvCell = (s) => (/[\t"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export async function csvBlob(files, { bom = true, pace = noPace } = {}) {
  const t = ruleRows(files);
  const enc = new TextEncoder(), parts = bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : [];
  let buf = t.header.map(csvCell).join(',') + '\r\n', formulas = 0, n = 0;
  for (const r of t.rows) {
    if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
    n++;
    for (const v of r) if (v && csvFormula(v)) formulas++;
    buf += r.map((c) => csvCell(String(c))).join(',') + '\r\n';
    if (buf.length > 1 << 20) { parts.push(enc.encode(buf)); buf = ''; }
  }
  parts.push(enc.encode(buf));
  return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), formulas, rows: t.rows.length };
}
// the copied text, made in pieces; null when it would be longer than max characters (the page then says to save)
export async function tsvText(files, { max = Infinity, pace = noPace } = {}) {
  const t = ruleRows(files);
  const parts = [t.header.map(tsvCell).join('\t')];
  let chars = parts[0].length, formulas = 0, n = 0;
  for (const r of t.rows) {
    if ((n & 1023) === 0) await pace({ what: 'copy', done: n, total: t.rows.length });
    n++;
    for (const v of r) if (v && csvFormula(v)) formulas++;
    const line = r.map((c) => tsvCell(String(c))).join('\t');
    chars += line.length + 2;
    if (chars > max) return { text: null, rows: t.rows.length, formulas, chars };
    parts.push(line);
  }
  return { text: parts.join('\r\n') + '\r\n', rows: t.rows.length, formulas, chars };
}

// ---------- .xlsx ----------
// Styles: 0 General, 1 text (49), 2 bold text. Sheets: Rules, Items, Notes. A sheet holds at most 1,048,576 rows:
// items past it are left out and the Notes sheet says how many.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const cell = (ref, v, head) => { const s = String(v); return `<c r="${ref}" t="inlineStr" s="${head ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`; };

export async function xlsxBlob(files, { fflate, pace = noPace } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const rules = ruleRows(files, { cap: LIMITS.cell }), items = itemRows(files), notes = notesRows(files);
  if (rules.rows.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const left = Math.max(0, items.rows.length - (LIMITS.rows - 1));
  if (left) { items.rows = items.rows.slice(0, LIMITS.rows - 1); notes.splice(2, 0, [`The Items sheet holds the first ${num(LIMITS.rows - 1)} items; ${num(left)} more are left out (a sheet holds ${num(LIMITS.rows)} rows).`]); }
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = ['Rules', 'Items', 'Notes'].map(sheetName);
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${[1, 2, 3].map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, k) => `<sheet name="${xlsxAttr(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${[1, 2, 3].map((k) => `<Relationship Id="rId${k}" Type="${REL}/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId4" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const WIDE = { __proto__: null, File: 28, Sheet: 16, Range: 16, Type: 14, Condition: 40, Source: 30, Items: 40, 'Item count': 10, Problem: 40, 'In-cell dropdown': 10, 'Ignore blank': 10, 'Input message': 30, 'Error alert': 30, 'Formula 1': 30, 'Formula 2': 20, Notes: 50, 'Rules using it': 10, 'Item no.': 8, Item: 40 };
  let k = 0;
  for (const t of [rules, items, { header: null, rows: notes }]) {
    k++;
    const part = new fflate.ZipDeflate(`xl/worksheets/sheet${k}.xml`, { level: 6 }); zip.add(part);
    const cols = t.header ? t.header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDE[h] || 14}" customWidth="1"/>`).join('') : '<col min="1" max="1" width="120" customWidth="1"/>';
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}">${t.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}<cols>${cols}</cols><sheetData>`;
    let y = 0;
    const rowXml = (cells, head) => { y++; let s = `<row r="${y}">`; for (let i = 0; i < cells.length; i++) if (cells[i] !== '') s += cell(colName(i) + y, cells[i], head); return s + '</row>'; };
    if (t.header) xml += rowXml(t.header, true);
    let n = 0;
    for (const r of t.rows) {
      if ((n & 1023) === 0) await pace({ what: 'save', done: n, total: t.rows.length });
      n++;
      xml += rowXml(r);
      if (xml.length >= 1 << 20) { part.push(enc.encode(xml), false); xml = ''; if (failed) throw failed; }
    }
    part.push(enc.encode(xml + '</sheetData></worksheet>'), true);
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- characters that turn text around or are not seen ----------
// The page's table shows them as marks, the classes src/xlsx-hyperlinks.js shown() marks in a cell's text (C0 and C1
// controls but tab and line ends, DEL, soft hyphen, U+061C, U+180E, zero widths and direction controls U+200B-200F,
// U+202A-202E, U+2060-206F, the byte order mark, U+FFF9-FFFB): a C0 control as its control picture, DEL as U+2421, the
// others as [U+202E]. Copy table and the saved list keep the characters as the file has them.
const HIDDEN_G = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁯﻿￹-￻]/g;
const mark = (c) => { const k = c.charCodeAt(0); return k < 0x20 ? String.fromCharCode(0x2400 + k) : k === 0x7f ? '␡' : `[U+${k.toString(16).toUpperCase().padStart(4, '0')}]`; };
export const shown = (s) => (s == null ? '' : String(s)).replace(HIDDEN_G, mark);
