// List Conditional Formatting Rules in Excel: the words of the list (conditions, formats, the groups of one rule in
// pieces, notes) and the list as a CSV, as tab-separated text for the clipboard, and as an .xlsx workbook (Rules,
// Groups and Notes sheets). No DOM here: the page (src/tools/list-conditional-formatting-rules-in-excel.js) and the Node
// tests (tests/xlsx-cfrules.mjs) both use it, so the screen, the copied text and the saved list use the same words.
// Every cell of the .xlsx is a text cell (number format 49): a formula from the workbook is written as its text, never
// as a formula. Writing gives the thread back through the page's pace (src/heavy.js pacer) and stops on its Stop.
import { sheetName, LIMITS } from './csv-excel.js';
import { noPace } from './heavy.js';
import { xlsxText, xlsxAttr, csvFormula } from './safe-out.js';
import { LIMITS as READ } from './xlsx-cfrules.js';
export { shown } from './xlsx-validation-sheet.js';

const num = (n) => Number(n).toLocaleString('en-US');
const cap = (s) => (s && s[0] !== '(' ? s[0].toUpperCase() + s.slice(1) : s);
const kid = (t, n) => (t ? t.k.find((x) => x.n === n) : undefined);
const kids = (t, n) => (t ? t.k.filter((x) => x.n === n) : []);
const on = (t) => t.a.val === undefined || t.a.val === '1' || t.a.val === 'true';
const yes = (v) => v === '1' || v === 'true';

// ---------- colors ----------
// A red-green-blue value is written #RRGGBB (the page draws a chip of it). A theme color is named by its number and its
// tint, a palette color by its number: their shade comes from the workbook's theme or palette, which this page does not
// draw (ECMA-376 Part 1 18.8.3 color: rgb, theme, tint, indexed, auto).
export function colorOf(c) {
  if (!c) return 'color not stored';
  const a = c.a;
  if (a.rgb !== undefined) {
    if (/^[0-9A-Fa-f]{8}$/.test(a.rgb)) return '#' + a.rgb.slice(2).toUpperCase();
    if (/^[0-9A-Fa-f]{6}$/.test(a.rgb)) return '#' + a.rgb.toUpperCase();
    return `color “${a.rgb}”`;
  }
  if (a.theme !== undefined) {
    const t = Number(a.tint || 0);
    const p = Number.isFinite(t) ? Math.round(Math.abs(t) * 100) : 0;
    return `theme color ${a.theme}${t > 0 ? ` lighter ${p}%` : t < 0 ? ` darker ${p}%` : ''}`;
  }
  if (a.indexed !== undefined) return `palette color ${a.indexed}`;
  if (yes(a.auto)) return 'automatic color';
  return 'color not stored';
}

// ---------- a format (dxf) in words ----------
const FONT = [['b', 'bold'], ['i', 'italic'], ['strike', 'strikethrough'], ['u', null], ['outline', 'outline'], ['shadow', 'shadow'], ['condense', 'condense'], ['extend', 'extend']];
const UNDER = { __proto__: null, single: 'underline', double: 'double underline', none: 'underline off' };
const SIDES = ['left', 'right', 'top', 'bottom', 'diagonal', 'vertical', 'horizontal', 'start', 'end'];
// -> { words, fill, font }: the words of the Format column, and of the Fill and Font color columns
export function dxfWords(d) {
  const parts = [];
  let fill = '', font = '';
  const f = kid(d, 'font');
  if (f) {
    for (const [tag, word] of FONT) {
      const x = kid(f, tag);
      if (!x) continue;
      if (tag === 'u') { const v = x.a.val === undefined ? 'single' : x.a.val; parts.push(UNDER[v] || `underline (${v})`); }
      else parts.push(on(x) ? word : word + ' off');
    }
    const va = kid(f, 'vertAlign');
    if (va) parts.push(va.a.val === undefined ? 'baseline' : va.a.val);
    const c = kid(f, 'color');
    if (c) { font = colorOf(c); parts.push('font color ' + font); }
    const sz = kid(f, 'sz');
    if (sz) parts.push('font size ' + (sz.a.val || '?'));
    const nm = kid(f, 'name');
    if (nm) parts.push('font ' + (nm.a.val || '?'));
  }
  const fl = kid(d, 'fill');
  if (fl) {
    const p = fl.k.find((x) => x.n === 'patternFill' || x.n === 'gradientFill');
    if (!p) parts.push('fill not stored');
    else if (p.n === 'gradientFill') {
      const cs = kids(p, 'stop').map((s) => colorOf(kid(s, 'color'))).join(' → ');
      parts.push('gradient fill ' + cs); fill = 'gradient ' + cs;
    } else {
      const t = p.a.patternType, fg = kid(p, 'fgColor'), bg = kid(p, 'bgColor');
      if (t === 'none') { parts.push('no fill'); fill = 'no fill'; }
      else if (t === undefined || t === 'solid') {
        // (a rule's solid fill is its background color; Excel keeps the same in both when it writes a pattern type)
        const c = bg || fg;
        if (!c) { parts.push('fill color not stored'); fill = 'color not stored'; } else { fill = colorOf(c); parts.push('fill ' + fill); }
      } else {
        const ws = [`pattern ${t}`];
        if (fg) ws.push('pattern color ' + colorOf(fg));
        if (bg) ws.push('background ' + colorOf(bg));
        fill = ws.join(', ');
        parts.push('pattern fill ' + fill.slice('pattern '.length));
      }
    }
  }
  const b = kid(d, 'border');
  if (b) for (const s of SIDES) { const x = kid(b, s); if (x) { const c = kid(x, 'color'); parts.push(`${s} border ${x.a.style || 'none'}${c ? ' ' + colorOf(c) : ''}`); } }
  const nf = kid(d, 'numFmt');
  if (nf) parts.push('number format ' + (nf.a.formatCode !== undefined ? nf.a.formatCode : 'id ' + nf.a.numFmtId));
  const al = kid(d, 'alignment');
  if (al) {
    const a = al.a;
    if (a.horizontal) parts.push('align ' + a.horizontal);
    if (a.vertical) parts.push('vertical ' + a.vertical);
    if (yes(a.wrapText)) parts.push('wrap text');
    if (yes(a.shrinkToFit)) parts.push('shrink to fit');
    if (a.indent) parts.push('indent ' + a.indent);
    if (a.textRotation) parts.push('text rotation ' + a.textRotation);
  }
  const pr = kid(d, 'protection');
  if (pr) {
    if (pr.a.locked !== undefined) parts.push(yes(pr.a.locked) ? 'locked' : 'unlocked');
    if (yes(pr.a.hidden)) parts.push('formula hidden');
  }
  return { words: parts.length ? cap(parts.join(', ')) : '(no change)', fill, font };
}

// the Format of a rule: its color scale, data bar or icon set, or its dxf; -> { words, fill, font }
export const NO_FORMAT = '(no format stored)', NOT_FOUND = '(format not found in the workbook)', NOT_READ = '(format not read: past the formats this page reads)', NOT_READ_BIG = `(not read: more than ${num(READ.nodes)} parts)`;
export function formatOf(r) {
  const t = r.inner;
  if (r.big || r.fmt.kind === 'big') return { words: NOT_READ_BIG, fill: '', font: '' };
  if (r.type === 'colorScale') return { words: cap(kids(t, 'color').map(colorOf).join(' → ')) || '(no colors stored)', fill: '', font: '' };
  if (r.type === 'dataBar') return { words: 'Bar color ' + colorOf(kid(t, 'color')), fill: '', font: '' };
  if (r.type === 'iconSet') return { words: `Icons ${t && t.a.iconSet ? t.a.iconSet : '(default)'}${t && yes(t.a.reverse) ? ', reversed' : ''}${t && (t.a.showValue === '0' || t.a.showValue === 'false') ? ', icon only' : ''}`, fill: '', font: '' };
  if (r.fmt.kind === 'missing') return { words: NOT_FOUND, fill: '', font: '' };
  if (r.fmt.kind === 'unread') return { words: NOT_READ, fill: '', font: '' };
  if (r.fmt.kind === 'none') return { words: NO_FORMAT, fill: '', font: '' };
  return dxfWords(r.fmt.tree);
}

// ---------- a condition in words ----------
// (the words of Excel's New Formatting Rule dialog for a cell value rule)
const OPS = { __proto__: null, lessThan: 'less than', lessThanOrEqual: 'less than or equal to', equal: 'equal to', notEqual: 'not equal to', greaterThanOrEqual: 'greater than or equal to', greaterThan: 'greater than' };
const TEXT = { __proto__: null, containsText: 'Text contains', notContainsText: 'Text does not contain', beginsWith: 'Text begins with', endsWith: 'Text ends with' };
const PLAIN_TYPES = { __proto__: null, containsBlanks: 'Cell is blank', notContainsBlanks: 'Cell is not blank', containsErrors: 'Cell has an error', notContainsErrors: 'Cell has no error', uniqueValues: 'Unique values', duplicateValues: 'Duplicate values' };
const PERIOD = { __proto__: null, today: 'today', yesterday: 'yesterday', tomorrow: 'tomorrow', last7Days: 'in the last 7 days', thisWeek: 'this week', lastWeek: 'last week', nextWeek: 'next week', thisMonth: 'this month', lastMonth: 'last month', nextMonth: 'next month' };
export const TYPE_NAME = { __proto__: null, expression: 'Formula', cellIs: 'Cell value', colorScale: 'Color scale', dataBar: 'Data bar', iconSet: 'Icon set', top10: 'Top/bottom', uniqueValues: 'Unique values', duplicateValues: 'Duplicate values', containsText: 'Text contains', notContainsText: 'Text does not contain', beginsWith: 'Text begins with', endsWith: 'Text ends with', containsBlanks: 'Blanks', notContainsBlanks: 'No blanks', containsErrors: 'Errors', notContainsErrors: 'No errors', timePeriod: 'Date occurring', aboveAverage: 'Above/below average' };
const NUMBER = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
// a value of a condition: a plain number as it is written; anything else is a formula or a reference, with = in front
// (the file keeps it without)
const value = (f) => { const t = String(f == null ? '' : f).trim(); return !t ? '(none)' : NUMBER.test(t) ? t : '=' + t; };
// a threshold of a color scale, data bar or icon set (cfvo: its value in val, or in an xm:f of the extension list)
const CFVO = { __proto__: null, min: 'lowest value', max: 'highest value', autoMin: 'automatic minimum', autoMax: 'automatic maximum' };
const CFVO_NUM = { __proto__: null, num: 'number', percent: 'percent', percentile: 'percentile' };
function point(c) {
  const t = c.a.type;
  const fx = kid(c, 'f');
  const v = c.a.val !== undefined ? c.a.val : fx ? fx.t : undefined;
  if (CFVO[t]) return CFVO[t];
  if (CFVO_NUM[t]) return `${CFVO_NUM[t]} ${v !== undefined ? v : '(none)'}`;
  if (t === 'formula') return 'formula ' + value(v);
  return `“${t}” ${v !== undefined ? v : '(none)'}`;
}
export function conditionOf(r) {
  const t = r.type, f1 = r.f[0] || '';
  if (t === null) return 'Rule type not stored';
  if (r.big) return `${TYPE_NAME[t] || 'Rule'}: settings not read, more than ${num(READ.nodes)} parts`;
  if (t === 'expression') return 'Formula: ' + (f1 ? '=' + f1 : '(none)');
  if (t === 'cellIs') {
    if (r.op === 'between' || r.op === 'notBetween') return `Cell value ${r.op === 'between' ? 'between' : 'not between'} ${value(f1)} and ${value(r.f[1])}`;
    if (OPS[r.op]) return `Cell value ${OPS[r.op]} ${value(f1)}`;
    if (r.op === null) return 'Cell value, operator not stored: ' + value(f1);
    return `Cell value, operator “${r.op}”: ${r.f.map(value).join(', ') || '(none)'}`;
  }
  if (TEXT[t]) return r.text !== null ? `${TEXT[t]} "${r.text}"` : `${TEXT[t]} (no text stored)`;
  if (PLAIN_TYPES[t]) return PLAIN_TYPES[t];
  if (t === 'top10') return `${r.bottom ? 'Bottom' : 'Top'} ${r.rank === null ? '(rank not stored)' : r.rank + (r.percent ? '%' : '')}`;
  if (t === 'aboveAverage') {
    const sd = r.stdDev;
    if (sd !== null && sd !== '' && sd !== '0') return `${sd} standard deviation${sd === '1' ? '' : 's'} ${r.above ? 'above' : 'below'} average`;
    return r.above ? (r.equal ? 'Equal to or above average' : 'Above average') : (r.equal ? 'Equal to or below average' : 'Below average');
  }
  if (t === 'timePeriod') return r.period === null ? 'Date occurring (period not stored)' : PERIOD[r.period] ? 'Date occurring ' + PERIOD[r.period] : `Date occurring “${r.period}”`;
  if (t === 'colorScale') { const p = kids(r.inner, 'cfvo').map(point); return `Color scale, ${p.length} colors: ${p.join(' → ')}`; }
  if (t === 'dataBar') return 'Data bar: ' + kids(r.inner, 'cfvo').map(point).join(' → ');
  if (t === 'iconSet') {
    const p = kids(r.inner, 'cfvo').map((c, i) => (i ? (c.a.gte === '0' || c.a.gte === 'false' ? '> ' : '≥ ') : '') + point(c));
    return `Icon set ${r.inner && r.inner.a.iconSet ? r.inner.a.iconSet : '(default)'}: ${p.join(' / ')}`;
  }
  return `Unknown rule type “${t}”`;
}

// ---------- one rule in pieces ----------
export const KIND = { __proto__: null, split: 'pieces', duplicate: 'copies', mixed: 'pieces and copies' };
export function sameOf(r) {
  const g = r.group;
  if (!g) return '';
  return `G${g.id} · ${g.kind === 'split' ? 'piece ' : g.kind === 'duplicate' ? 'copy ' : ''}${g.k} of ${g.of}`;
}

// what a row's flag says (Notes column, and the page's table)
const WHY = {
  __proto__: null,
  moves: 'counted from its own first cell, its formula points to other cells, so it is another rule',
  'own-range': 'Excel works out this kind of rule over its own range, so over other cells it is another rule',
  pivot: 'not compared: a PivotTable rule',
  format: 'not compared: its format is not in the file or not read',
  cut: 'not compared: a formula or range is cut',
  big: 'not compared: it holds more parts than this page reads',
  range: 'not compared: its range is not one this page reads',
  'text-ref': 'not compared: INDIRECT, OFFSET, CELL or INFO make a reference from text',
  table: 'not compared: a table reference or @',
  hash: 'not compared: a # (a spill range or an error)',
  'name-rel': 'not compared: a name whose range has no $ moves with the cell that uses it',
  'name-unsure': 'not compared: a name here leads to other names that could not be followed to their end',
  areas: 'not compared: a reference with no $ in a rule over several areas (which cell it counts from is not certain)',
};
export const FLAG = {
  __proto__: null,
  x14: () => 'kept in the sheet’s extension list (x14)',
  x14ext: () => 'more data bar settings are kept in the sheet’s extension list (x14); they are part of this rule',
  hidden: (x) => (x === 'veryHidden' ? 'on a very hidden sheet' : 'on a hidden sheet'),
  pivot: () => 'a PivotTable rule',
  'no-priority': () => 'no priority stored; listed after the rules that have one',
  'priority-repeat': (p) => `another rule on this sheet has priority ${p} too; listed in the order of the file`,
  type: () => 'a rule type this page does not know',
  op: () => 'an operator this page does not know',
  cut: () => 'a formula here is longer than 32,767 characters; only its start is listed',
  'range-cut': (kept, all) => `its range holds ${num(all)} areas, longer than the 32,767 characters kept of a range: the first ${num(kept)} are listed`,
  'format-missing': () => 'its format number is not in the workbook’s styles',
  big: () => `its color scale, data bar, icon set or format holds more than ${num(READ.nodes)} parts, so it is not read`,
  'format-unread': () => `its format is past the ${num(READ.dxfs)} formats this page reads`,
  'named-color': () => 'a color here is a theme or palette number, named rather than drawn: its shade comes from the workbook',
  'text-formula': (x) => `the formula stored with this rule does not hold its text "${x}"`,
  alike: (n, why) => `reads like rule ${n} but is not one rule with it: ${WHY[why] || why}`,
};
export function notesOf(r) { return r.flags.map(([k, x, y]) => (FLAG[k] ? FLAG[k](x, y) : k)).join('; '); }

export const HEAD = ['Sheet', 'Sheet state', 'Rule no.', 'Source', 'Priority', 'Applies to', 'Areas', 'Type', 'Condition', 'Format', 'Fill', 'Font color', 'Stop if true', 'PivotTable', 'Formula 1', 'Formula 2', 'Formula 3', 'Group', 'Group kind', 'Rules in group', 'Shares cells with', 'Notes'];
const STATE = { __proto__: null, visible: 'Visible', hidden: 'Hidden', veryHidden: 'Very hidden' };
export function cellsOf(r) {
  const f = formatOf(r);
  return [r.sheet, STATE[r.state] || r.state, String(r.n), r.from === 'x14' ? 'x14' : 'Main', r.priority === null ? '' : String(r.priority), r.range, String(r.ranges),
    r.type === null ? '' : TYPE_NAME[r.type] || r.type, conditionOf(r), f.words, f.fill, f.font, r.stop ? 'Yes' : '', r.pivot ? 'Yes' : '',
    r.f[0] || '', r.f[1] || '', r.f.slice(2).join(' | '), r.group ? 'G' + r.group.id : '', r.group ? KIND[r.group.kind] : '', r.group ? String(r.group.of) : '', r.share, notesOf(r)];
}

// The sentences about one read file, written so that a count of 0, 1 or many reads the same way ("Label: n").
export const SAY = {
  found: (n) => `Conditional formatting rules found: ${num(n)}.`,
  groups: (rules, groups) => `Rules that are one rule in pieces or copies: ${num(rules)}, in ${num(groups)} ${groups === 1 ? 'group' : 'groups'}. The Same rule column numbers them (G1, G2 …).`,
  groupsNone: 'No two rules here were found to be one rule in pieces or copies.',
  cap: (n, total, only) => (n < total ? `${only ? 'Grouped rules' : 'Rules'} shown: the first ${num(n)} of ${num(total)}` : `${only ? 'Grouped rules' : 'Rules'}: ${num(total)}`),
  more: (n) => `Rules not shown here: ${num(n)}. Copy table and the saved list have them.`,
};
export const NOT_WHOLE = 'This file was not read to the end, so a rule may be in what was not read.';
export const NONE_HERE = 'No conditional formatting rule was found on the sheets this page reads.';
export const readWhole = (f) => !!f.read && !f.stopped && !f.read.partial && !f.read.counts.unreadSheets;
// the group line under a file's summary: said only when there is a group, or when the file was read to the end with
// every rule kept (so that "none" is not said of a part)
export function groupLine(f) {
  const r = f.read;
  if (!r || !r.counts.rules) return null;
  const ids = new Set(), n = f.rows.reduce((a, x) => { if (x.group) { ids.add(x.group.id); return a + 1; } return a; }, 0);
  if (n) return ['hint cfr-groups', SAY.groups(n, ids.size)];
  if (readWhole(f) && !r.counts.over && !r.counts.overChars) return ['hint cfr-groups-none', SAY.groupsNone];
  return null;
}

// Every count the reader keeps and its sentence; [key, words, said first]. The sentences go under the table on the
// page and onto the Notes sheet. (Not here: rules, said in the summary line; over and overChars, said with their
// limits by overLine and overCharsLine; groups and grouped, said by groupLine from the rows and here for the Notes sheet.)
export const NOTES = [
  ['unreadSheets', 'Sheets in the workbook’s list that could not be read (no part, or a part of a kind this page does not read): {n}. A rule on them is not listed.', true],
  ['overlapUnchecked', 'Sheets not compared for cells two rules share, because the ranges of rules in the file passed 10,000: {n}.', true],
  ['cut', 'Rules with a formula or range longer than 32,767 characters: {n}. Only its start is listed; the file is not changed.', true],
  ['dxfsOver', `Rules whose format is past the ${num(READ.dxfs)} formats this page reads: {n}.`, true],
  ['bigParts', `Rules whose color scale, data bar, icon set or format holds more than ${num(READ.nodes)} parts, the most this page reads in one: {n}. Those settings are not listed, and the rules are not compared.`, true],
  ['formatMissing', 'Rules whose format number is not in the workbook’s styles: {n}.', true],
  ['x14Ignored', 'Rules in a sheet’s extension list (x14) with no priority and no rule of the main list to go with them: {n}. Excel shows nothing for them; they are not listed.', false],
  ['unknownType', 'Rules of a type this page does not know, or with no type stored: {n}.', false],
  ['unknownOp', 'Rules with an operator this page does not know: {n}.', false],
  ['noPriority', 'Rules with no priority stored: {n}. They are listed after the others.', false],
  ['priorityRepeat', 'Rules whose priority another rule on the same sheet has too: {n}. They are listed in the order of the file.', false],
  ['textFormula', 'Text rules whose stored formula does not hold their text: {n}.', false],
  ['notCompared', 'Rules not compared with the others for being one rule (PivotTable rules, INDIRECT or OFFSET, table references, a name with no $, a format not found, and the like): {n}.', false],
  ['noFormat', 'Rules that store no format: {n}.', false],
  ['themeColors', 'Rules with a color given as a theme or palette number: {n}. Its shade comes from the workbook, so it is named, not drawn.', false],
  ['overlaps', 'Rules that share cells with another rule on the same sheet: {n}. Excel applies them in order of priority.', false],
  ['stop', 'Rules with Stop If True: {n}.', false],
  ['pivot', 'PivotTable rules: {n}.', false],
  ['x14', 'Rules kept in a sheet’s extension list (x14) with a priority of their own: {n}. They are listed like the others.', false],
  ['x14Ext', 'Data bars with more settings in a sheet’s extension list (x14): {n}. Each is one rule.', false],
  ['hiddenRules', 'Rules on hidden or very hidden sheets: {n}.', false],
  ['chartSheets', 'Chart sheets: {n}. They hold no rules and are not read.', false],
  ['grouped', 'Rules found to be one rule in pieces or copies: {n}.', false],
  ['groups', 'Groups of such rules: {n}.', false],
];
// each count read by name (tests/stats-notes.mjs looks for every count of the reader read where its sentence is made)
export function noteLines(r) {
  const { unreadSheets, overlapUnchecked, cut, dxfsOver, bigParts, formatMissing, x14Ignored, unknownType, unknownOp, noPriority, priorityRepeat, textFormula, notCompared, noFormat, themeColors, overlaps, stop, pivot, x14, x14Ext, hiddenRules, chartSheets, grouped, groups } = r.counts;
  const n = { unreadSheets, overlapUnchecked, cut, dxfsOver, bigParts, formatMissing, x14Ignored, unknownType, unknownOp, noPriority, priorityRepeat, textFormula, notCompared, noFormat, themeColors, overlaps, stop, pivot, x14, x14Ext, hiddenRules, chartSheets, grouped, groups };
  return NOTES.filter(([k]) => n[k]).map(([k, words, lead]) => ({ key: k, text: words.replace('{n}', num(n[k])), lead }));
}
export const overLine = (r) => (r.counts.over ? `Rules found and counted but not kept (not listed, not compared), as this page keeps ${num(READ.rows)} rules at once: ${num(r.counts.over)}.` : null);
export const overCharsLine = (r) => (r.counts.overChars ? `Rules found and counted but not kept, as the rules kept already hold ${num(READ.chars)} characters, the most this page keeps at once: ${num(r.counts.overChars)}.` : null);

// What this page reads, and what it does not (the page lists both; so does the Notes sheet)
export const LOOKED = [
  'the conditional formatting rules of the workbook’s worksheets, those Excel keeps in a sheet’s extension list (x14) too',
  'each rule’s range, type, condition, priority and Stop If True, and the format it applies',
  'which rules are one rule in pieces or copies (how it tells is set out on this page, under “When this page calls two rules one rule”)',
];
export const NOT_LOOKED = [
  'which cells a rule colors now: no formula is calculated',
  'the shade of a theme or palette color: it is named',
  'merging, deleting or changing rules: the workbook is not changed',
  'chart sheets, VBA macro code, and .xls, .xlsb and .ods files',
];

// ---------- the rows ----------
// files: [{ name, read: { counts, … }, rows: [row], stopped } | { name, why }]
export function ruleRows(files) {
  const many = files.length > 1, out = [];
  const blank = HEAD.slice(0, -1).map(() => '');
  for (const f of files) {
    const pre = many ? [f.name] : [];
    if (!f.read) { out.push([...pre, ...blank, 'Not read: ' + f.why]); continue; }
    for (const r of f.rows) out.push([...pre, ...cellsOf(r)]);
    if (f.stopped) out.push([...pre, ...blank, 'Stopped — partial: the rules above were found before Stop.']);
    else if (!readWhole(f)) out.push([...pre, ...blank, NOT_WHOLE]);
    else if (!f.rows.length) out.push([...pre, ...blank, NONE_HERE]);
  }
  return { header: [...(many ? ['File'] : []), ...HEAD], rows: out };
}
// one row per group: its sheet, kind, rules, and the ranges of its rules (the first 50)
export function groupRows(files) {
  const many = files.length > 1, out = [];
  for (const f of files) {
    if (!f.read) continue;
    const gs = new Map();
    for (const r of f.rows) if (r.group) { if (!gs.has(r.group.id)) gs.set(r.group.id, []); gs.get(r.group.id).push(r); }
    for (const [id, m] of gs) {
      const rs = m.slice(0, 50).map((r) => r.range);
      out.push([...(many ? [f.name] : []), 'G' + id, m[0].sheet, KIND[m[0].group.kind], String(m.length), m.slice(0, 50).map((r) => r.n).join(', ') + (m.length > 50 ? ` … and ${num(m.length - 50)} more` : ''),
        rs.join(', ') + (m.length > 50 ? ` … and ${num(m.length - 50)} more` : ''), conditionOf(m[0]), formatOf(m[0]).words]);
    }
  }
  return { header: [...(many ? ['File'] : []), 'Group', 'Sheet', 'Kind', 'Rules', 'Rule no.', 'Applies to', 'Condition of the first rule', 'Format'], rows: out };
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
// with a tab, a line end or a double quote put in double quotes. formulas: cells a spreadsheet may take as formulas
// (src/safe-out.js csvFormula), counted for the sentence after saving or copying.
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
// Styles: 0 General, 1 text (49), 2 bold text. Sheets: Rules, Groups, Notes.
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const fit = (v) => { if (v.length <= LIMITS.cell) return v; let n = LIMITS.cell; if (/[\ud800-\udbff]/.test(v[n - 1])) n--; return v.slice(0, n); };
const cell = (ref, v, head) => { const s = String(v); return `<c r="${ref}" t="inlineStr" s="${head ? 2 : 1}"><is><t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${xlsxText(fit(s))}</t></is></c>`; };

// cells of the saved workbook longer than a cell holds (32,767 characters, Excel's limit): cut there; the CSV and the
// copied text keep them whole
// the cells of the Rules and Groups sheets past what a cell of Excel holds (cutOf: of rows already made)
const cutOf = (...tables) => { let n = 0; for (const t of tables) for (const r of t.rows) for (const v of r) if (String(v).length > LIMITS.cell) n++; return n; };
export const cutCells = (files) => cutOf(ruleRows(files), groupRows(files));
export const cutCellsLine = (n) => `Cells cut at ${num(LIMITS.cell)} characters, the most a cell of Excel holds (the CSV keeps them whole): ${num(n)}.`;

// info (optional): given the number of cells cut (info.cut), counted once on the rows written
export async function xlsxBlob(files, { fflate, pace = noPace, info = null } = {}) {
  if (!fflate) throw new Error('no zip engine');
  const rules = ruleRows(files), groups = groupRows(files), notes = notesRows(files);
  const cutN = cutOf(rules, groups);
  if (info) info.cut = cutN;
  if (cutN) notes.splice(2, 0, [cutCellsLine(cutN)], ['']);
  if (rules.rows.length + 1 > LIMITS.rows) throw new RangeError('rows');
  const enc = new TextEncoder(), chunks = [];
  let failed = null;
  const zip = new fflate.Zip((err, dat) => { if (err) failed = err; else chunks.push(dat); });
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = ['Rules', 'Groups', 'Notes'].map(sheetName);
  const statics = {
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>${[1, 2, 3].map((k) => `<Override PartName="/xl/worksheets/sheet${k}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, k) => `<sheet name="${xlsxAttr(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${[1, 2, 3].map((k) => `<Relationship Id="rId${k}" Type="${REL}/worksheet" Target="worksheets/sheet${k}.xml"/>`).join('')}<Relationship Id="rId4" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const [n, x] of Object.entries(statics)) { const f = new fflate.ZipDeflate(n, { level: 6 }); zip.add(f); f.push(enc.encode(x), true); }
  const WIDE = { __proto__: null, File: 28, Sheet: 16, 'Sheet state': 10, 'Rule no.': 8, Source: 8, Priority: 8, 'Applies to': 20, Areas: 7, Type: 16, Condition: 44, Format: 40, Fill: 16, 'Font color': 14, 'Stop if true': 8, PivotTable: 8, 'Formula 1': 30, 'Formula 2': 20, 'Formula 3': 14, Group: 8, 'Group kind': 14, 'Rules in group': 8, 'Shares cells with': 22, Notes: 60, Kind: 14, Rules: 8, 'Condition of the first rule': 44 };
  let k = 0;
  for (const t of [rules, groups, { header: null, rows: notes }]) {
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
