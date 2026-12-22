import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { colName } from '../xlsx-compare.js';
import { KIND_NAME, GROUPS, NOTE, NOT_COMPARED_ALWAYS, sheetLine, howLine, readLines, otherRows } from '../xlsx-compare-sheet.js';

// Compare Two Excel Files. The person picks two workbooks (.xlsx, .xlsm, .xltx, .xltm or .xls): the first in the list
// is the older version, the second the newer one (Swap turns them round). A worker (src/xlsx-compare-worker.js, with
// src/xlsx-compare.js) reads both and compares them as soon as there are two; the page says, sheet by sheet, what
// changed, and lists the differences in a table that can be narrowed to a kind of change or to one sheet. Matching rows
// changes how rows are paired (lined up by content, by position, or by a key column) and compares again without
// reading the files again. Save differences writes the whole list as .xlsx (a Summary sheet, a sheet per sheet with
// differences, a Not compared sheet) or as CSV. Counted progress and Stop are the shared ones (src/heavy.js); every
// value from a file reaches the page as text (textContent through el()), never as HTML.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
// QUIET: the worker may send no progress for this long; SHOW: rows of the table on the screen (Save takes them all);
// CELL: characters of a value shown in the table
const QUIET = 120000, SHOW = 300, CELL = 120;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
// current: { files: [older, newer], working, line, result, error, stopped, view: { groups: Set, sheet } }
let current = null;
let picker = null;
let setting = { rows: 'auto', key: 0, out: 'xlsx', bom: true };

const jobs = workerJobs(import.meta.resolve('../xlsx-compare-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read, in words ----------
const UNSUPPORTED = { xlsb: 'xcWhyXlsb', ods: 'xcWhyOds', numbers: 'xcWhyNumbers', html: 'xcWhyHtml', xml2003: 'xcWhyXml2003', 'xls-biff2-4': 'xcWhyOldXls' };
function why(file, e) {
  const v = { file, minutes: num(QUIET / 60000) };
  switch (e.code) {
    case 'empty': return fmt(T.xcWhyEmpty, v);
    case 'encrypted': case 'zip-encrypted': return fmt(T.xcWhyEncrypted, v);
    case 'unsupported': return fmt(T[UNSUPPORTED[e.detail] || 'xcWhyNotBook'], v);
    case 'not-a-spreadsheet': return fmt(/Word or PowerPoint/.test(e.detail || '') ? T.xcWhyOffice : T.xcWhyNotBook, v);
    case 'unreadable': return fmt(T.xcWhyUnreadable, v);
    case 'memory': return fmt(T.xcWhyMemory, v);
    case 'time': return fmt(T.xcWhyTime, v);
    case 'crashed': return fmt(T.xcWhyCrashed, v);
    case 'engine': return fmt(T.xcWhyEngine, v);
    case 'too-big': {
      if (e.what === 'bytes') return fmt(T.xcWhyFileBig, { ...v, mb: num(e.limit / MB) });
      if (e.what === 'cells') return fmt(T.xcWhyCells, { ...v, limit: num(e.limit) });
      if (e.what === 'chars') return fmt(T.xcWhyChars, { ...v, limit: num(e.limit) });
      const m = /expands to \d+ bytes \(limit (\d+)\)/.exec(e.detail || '');
      if (m) return fmt(T.xcWhyPartBig, { ...v, mib: num(Number(m[1]) / MiB) });
      const c = /more than (\d+) cells/.exec(e.detail || '');
      if (c) return fmt(T.xcWhySheetCells, { ...v, limit: num(Number(c[1])) });
      if (/^limit:/.test(e.detail || '')) { const [, what, n] = e.detail.split(':'); return fmt(T.xcWhyXlsLimit, { ...v, what, limit: num(Number(n)) }); }
      return fmt(T.xcWhyBig, v);
    }
    default: return fmt(T.xcWhyDamaged, v);
  }
}

// ---------- the progress line ----------
function said(c, p) {
  if (p.what === 'read') {
    const which = p.file === 1 ? T.xcOlder : T.xcNewer;
    const at = fmt(T.xcReading, { which, file: p.name || c.files[p.file - 1].name });
    if (p.total) return [at + fmt(T.xcReadingMb, { sheet: num(p.sheet), sheets: num(p.sheets), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) }), { done: p.done, total: p.total, step: 'read' + p.file }];
    if (p.cells !== undefined) return [at + fmt(T.xcReadingCells, { sheet: num(p.sheet), sheets: num(p.sheets), cells: num(p.cells) }), null];
    return [at, null];
  }
  if (p.what === 'compare') return [fmt(T.xcComparing, { sheet: num(p.sheet), sheets: num(p.sheets), name: p.name }), { done: p.sheet, total: p.sheets, step: 'compare' }];
  if (p.what === 'save') return [fmt(T.xcSaving, { done: num(p.done || 0), total: num(p.total || 0) }), { done: p.done || 0, total: p.total || 0, step: 'save' }];
  return [T.xcWorking, null];
}

// ---------- comparing ----------
// c.done: settled when this comparison ends (Save differences pressed while it runs waits for it)
function compare(c) {
  c.done = compareNow(c);
  return c.done;
}
async function compareNow(c) {
  c.working = true; c.result = null; c.error = null; c.stopped = false;
  draw();
  warm();
  const [a, b] = c.files;
  const r = await jobs.work({ what: 'compare', old: a, new: b, rows: setting.rows, key: setting.key }, { onProgress: (p) => {
    if (current !== c || !c.line) return;
    const [text, count] = said(c, p);
    c.line.say(text, false, count);
  } });
  if (current !== c) return;
  c.working = false;
  if (r.error) {
    if (r.error.code === 'stopped') c.stopped = true;
    else {
      const f = r.error.file ? c.files[r.error.file - 1].name : c.files.map((x) => x.name).join(', ');
      c.error = why(f, r.error);
      c.errorFile = r.error.file || 0;
    }
  } else {
    c.result = r.result;
    c.view = { groups: new Set(GROUPS.map((g) => g[0])), sheet: '' };
    await loadView(c);
  }
  if (current === c) draw();
}
// the rows the table shows: asked of the worker, which holds the whole list
async function loadView(c) {
  const kinds = [...new Set(GROUPS.filter((g) => c.view.groups.has(g[0])).flatMap((g) => g[2]))];
  const r = await jobs.work({ what: 'view', kinds, sheet: c.view.sheet || null, max: SHOW });
  c.rows = r.error ? [] : r.rows;
  c.matching = r.error ? 0 : r.matching;
}

// ---------- drawing ----------
const shownCell = (v) => clip(v, CELL).text;
function sideCell(h, value, formula) {
  const kids = [];
  if (value !== '') kids.push(el('span', { class: 'xc-v' }, shownCell(value)));
  if (formula) kids.push(el('span', { class: 'xc-f' }, shownCell(formula)));
  return el('td', { 'data-h': h, ...(kids.length ? {} : { class: 'xc-blank' }) }, ...kids);
}
function tableRow(e) {
  const k = KIND_NAME[e.k] || e.k;
  const place = (x) => el('td', { 'data-h': x[0], class: x[1] ? 'xc-place' : 'xc-place xc-blank' }, x[1]);
  let oldPlace = '', newPlace = '', ov = '', nv = '', of = '', nf = '', note = '';
  switch (e.k) {
    case 'sheetAdded': case 'sheetRemoved': note = fmt(e.n === 1 ? T.xcSheetCellsOne : T.xcSheetCells, { n: num(e.n) }); break;
    case 'sheetRenamed': ov = e.from; nv = e.to; if (e.caseOnly) note = T.xcCaseOnly; break;
    case 'rowAdded': newPlace = fmt(T.xcRow, { n: num(e.nr + 1) }); nv = e.sample.join(' · '); break;
    case 'rowRemoved': oldPlace = fmt(T.xcRow, { n: num(e.or + 1) }); ov = e.sample.join(' · '); break;
    case 'colAdded': newPlace = fmt(T.xcCol, { c: colName(e.nc) }); nv = e.sample.join(' · '); break;
    case 'colRemoved': oldPlace = fmt(T.xcCol, { c: colName(e.oc) }); ov = e.sample.join(' · '); break;
    default:
      oldPlace = e.k === 'added' ? '' : colName(e.oc) + (e.or + 1);
      newPlace = e.k === 'removed' ? '' : colName(e.nc) + (e.nr + 1);
      ov = e.ov; nv = e.nv; of = e.of; nf = e.nf; note = e.note ? NOTE[e.note] : '';
  }
  return el('tr', { 'data-kind': e.k },
    el('td', { 'data-h': T.xcColSheet }, shownCell(e.sheet)),
    el('td', { 'data-h': T.xcColChange, class: 'xc-kind xc-k-' + e.k }, k),
    place([T.xcColOld, oldPlace]), place([T.xcColNew, newPlace]),
    sideCell(T.xcColOldValue, ov, of), sideCell(T.xcColNewValue, nv, nf),
    el('td', { 'data-h': T.xcColNote, ...(note ? {} : { class: 'xc-blank' }) }, note));
}
function tableOf(c) {
  const cols = [T.xcColSheet, T.xcColChange, T.xcColOld, T.xcColNew, T.xcColOldValue, T.xcColNewValue, T.xcColNote];
  const cap = c.matching > c.rows.length ? fmt(T.xcCaptionSome, { n: num(c.rows.length), all: num(c.matching) }) : fmt(c.matching === 1 ? T.xcCaptionOne : T.xcCaptionAll, { n: num(c.matching) });
  return el('div', { class: 'cx-table xc-table', role: 'region', 'aria-labelledby': 'xc-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'xc-cap' }, cap),
    el('thead', {}, el('tr', {}, ...cols.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...c.rows.map(tableRow))));
}
function totalLine(r) {
  const k = r.counts;
  const cells = k.value + k.formula + k.both + k.added + k.removed;
  const parts = [];
  if (cells) parts.push(fmt(cells === 1 ? T.xcCellsOne : T.xcCells, { n: num(cells) }));
  const rows = k.rowAdded + k.rowRemoved, colsN = k.colAdded + k.colRemoved, sheets = k.sheetAdded + k.sheetRemoved + k.sheetRenamed;
  if (rows) parts.push(fmt(rows === 1 ? T.xcRowsOne : T.xcRows, { n: num(rows) }));
  if (colsN) parts.push(fmt(colsN === 1 ? T.xcColsOne : T.xcCols, { n: num(colsN) }));
  if (sheets) parts.push(fmt(sheets === 1 ? T.xcSheetsChangedOne : T.xcSheetsChanged, { n: num(sheets) }));
  if (k.unsure) parts.push(fmt(k.unsure === 1 ? T.xcUnsureOne : T.xcUnsure, { n: num(k.unsure) }));
  const nv = r.extra.noValueBoth || 0;
  if (nv) parts.push(fmt(nv === 1 ? T.xcNoValueOne : T.xcNoValue, { n: num(nv) }));
  const pairs = r.sheets.filter((s) => s.status !== 'added' && s.status !== 'removed').length;
  const head = fmt(pairs === 1 ? T.xcComparedOne : T.xcCompared, { n: num(pairs) });
  return parts.length ? head + ' ' + fmt(T.xcFound, { list: parts.join(', ') }) : head + ' ' + T.xcNoDiff;
}
// the lines under the sheets: how each pair of sheets was lined up, what reading each file left out or cut, and the
// sheets that are not worksheets
function noteLines(r, names) {
  const notes = [...r.sheets.flatMap(howLine), ...readLines(r.notes.old, names.old), ...readLines(r.notes.new, names.new)];
  if (r.notWorksheets.old.length || r.notWorksheets.new.length) notes.push(fmt(T.xcNotWorksheets, { old: r.notWorksheets.old.join(', ') || T.xcNone, new: r.notWorksheets.new.join(', ') || T.xcNone }));
  if (r.date1904.old !== r.date1904.new) notes.push(fmt(T.xcDates1904, { file: r.date1904.old ? names.old : names.new }));
  return notes;
}

function resultView(c) {
  const r = c.result, kids = [];
  kids.push(el('p', { class: 'hint xc-total', id: 'xc-ready' }, totalLine(r)));
  if (r.over) kids.push(el('p', { class: 'cx-err', id: 'xc-over' }, fmt(T.xcOver, { n: num(r.listed), over: num(r.over) })));
  kids.push(el('ul', { class: 'xc-sheets', id: 'xc-sheets' }, ...r.sheets.map((s) => el('li', { class: 'xc-s-' + s.status }, sheetLine(s) + (s.hidden ? ' ' + T.xcHiddenMark : '')))));
  const notes = noteLines(r, { old: c.files[0].name, new: c.files[1].name });
  if (notes.length) kids.push(el('ul', { class: 'xc-notes', id: 'xc-notes' }, ...notes.map((x) => el('li', {}, x))));
  const listed = r.listed + r.over;
  if (listed) {
    // filters: the kinds of change (with their counts) and the sheet
    const k = r.counts;
    const boxes = GROUPS.map(([id, label, kinds]) => {
      const n = kinds.reduce((a, x) => a + (k[x] || 0), 0);
      const box = el('input', { type: 'checkbox', id: 'xc-g-' + id, ...(c.view.groups.has(id) ? { checked: true } : {}), ...(n ? {} : { disabled: '' }) });
      box.addEventListener('change', () => { if (box.checked) c.view.groups.add(id); else c.view.groups.delete(id); redrawTable(c); });
      return el('label', { class: 'cx-check xc-filter' }, box, el('span', {}, `${label} (${num(n)})`));
    });
    const withDiffs = r.sheets.filter((s) => s.status !== 'same' && s.status !== 'shown' && s.status !== 'unsure');
    const sel = el('select', { id: 'xc-sheet' }, el('option', { value: '' }, T.xcAllSheets), ...withDiffs.map((s) => el('option', { value: s.new !== null ? s.new : s.old }, s.new !== null ? s.new : s.old)));
    sel.value = c.view.sheet;
    sel.addEventListener('change', () => { c.view.sheet = sel.value; redrawTable(c); });
    kids.push(el('fieldset', { class: 'xc-filters' }, el('legend', {}, T.xcShow), ...boxes, el('label', { class: 'cx-wrap xc-sheet-pick' }, T.xcSheetLabel, ' ', sel)));
    kids.push(el('p', { class: 'hint cx-scroll', id: 'xc-scroll', hidden: '' }, T.xcScroll));
    kids.push(el('div', { id: 'xc-list' }, ...listParts(c)));
  }
  // what was not compared: the counts of each kind in the two files
  const rows = otherRows(r.other.old, r.other.new);
  kids.push(el('details', { class: 'xc-not', id: 'xc-not' }, el('summary', {}, T.xcNotSum),
    el('p', {}, NOT_COMPARED_ALWAYS),
    ...(rows.length ? [el('div', { class: 'cx-table xc-not-table', role: 'region', 'aria-labelledby': 'xc-not-cap', tabindex: '0' }, el('table', {},
      el('caption', { id: 'xc-not-cap' }, T.xcNotCap),
      el('thead', {}, el('tr', {}, ...[T.xcNotWhat, T.xcOlder, T.xcNewer].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, ...rows.map(([w, x, y]) => el('tr', {}, el('td', {}, w), el('td', {}, num(x)), el('td', {}, num(y)))))))] : [el('p', { class: 'hint' }, T.xcNotNone)])));
  return el('div', { class: 'xc-view', id: 'xc-result', 'aria-live': 'polite' }, ...kids);
}
function listParts(c) {
  if (!c.rows.length) return [el('p', { class: 'hint', id: 'xc-empty' }, T.xcNoneShown)];
  const out = [tableOf(c)];
  if (c.matching > c.rows.length) out.push(el('p', { class: 'hint', id: 'xc-more' }, fmt(T.xcMore, { n: num(c.matching - c.rows.length) })));
  return out;
}
async function redrawTable(c) {
  const ask = (c.asked = (c.asked || 0) + 1);
  await loadView(c);
  if (current !== c || ask !== c.asked) return;
  document.getElementById('xc-list')?.replaceChildren(...listParts(c));
  scrollHint();
}

// «Scroll sideways» only when the table is wider than its box (on a narrow screen its rows are stacked)
function scrollHint() {
  const hint = document.getElementById('xc-scroll');
  if (!hint) return;
  hint.hidden = ![...opts.querySelectorAll('.xc-table')].some((x) => x.scrollWidth > x.clientWidth + 1);
}
addEventListener('resize', scrollHint);

function settingsBox(c) {
  const rowsSel = el('select', { id: 'xc-rows' }, el('option', { value: 'auto' }, T.xcRowsAuto), el('option', { value: 'position' }, T.xcRowsPosition), el('option', { value: 'key' }, T.xcRowsKey));
  rowsSel.value = setting.rows;
  rowsSel.addEventListener('change', () => { setting.rows = rowsSel.value; if (current && current.files.length === 2) compare(current); });
  const parts = [el('label', { class: 'cx-wrap' }, T.xcRowsLabel, ' ', rowsSel)];
  if (setting.rows === 'key') {
    const heads = (c.result && c.result.heads) || [];
    const n = Math.max(heads.length, setting.key + 1, 1);
    const keySel = el('select', { id: 'xc-key' }, ...Array.from({ length: n }, (x, i) => { const h = heads[i] && heads[i].text; return el('option', { value: String(i) }, h ? `${colName(i)} · ${clip(h, 40).text}` : colName(i)); }));
    keySel.value = String(setting.key);
    keySel.addEventListener('change', () => { setting.key = Number(keySel.value) || 0; if (current && current.files.length === 2) compare(current); });
    parts.push(el('label', { class: 'cx-wrap' }, T.xcKeyLabel, ' ', keySel), el('p', { class: 'hint', id: 'xc-key-hint' }, T.xcKeyHint));
  }
  const out = el('select', { id: 'xc-out' }, el('option', { value: 'xlsx' }, T.xcOutXlsx), el('option', { value: 'csv' }, T.xcOutCsv));
  out.value = setting.out;
  const bom = el('label', { class: 'cx-check', id: 'xc-bom-box', ...(setting.out === 'csv' ? {} : { hidden: '' }) }, el('input', { id: 'xc-bom', type: 'checkbox', ...(setting.bom ? { checked: true } : {}) }), el('span', {}, T.xcBom));
  out.addEventListener('change', () => { setting.out = out.value; bom.hidden = out.value !== 'csv'; });
  bom.querySelector('input').addEventListener('change', (e) => { setting.bom = e.target.checked; });
  parts.push(el('label', { class: 'cx-wrap' }, T.xcOutLabel, ' ', out), bom);
  return el('div', { class: 'xc-settings' }, ...parts);
}

// two times a file was last changed, as this device's local day; with the time of day when the days are the same, the
// seconds when the minutes are too, and the milliseconds when the seconds are, so two different times never read the same
function whenChanged(x, y) {
  const p = (v) => String(v).padStart(2, '0');
  const parts = (t) => { const d = new Date(t); return [`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, `${p(d.getHours())}:${p(d.getMinutes())}`, p(d.getSeconds()), String(d.getMilliseconds()).padStart(3, '0')]; };
  const a = parts(x), b = parts(y);
  if (a[0] !== b[0]) return [a[0], b[0]];
  if (a[1] !== b[1]) return [`${a[0]} ${a[1]}`, `${b[0]} ${b[1]}`];
  if (a[2] !== b[2]) return [`${a[0]} ${a[1]}:${a[2]}`, `${b[0]} ${b[1]}:${b[2]}`];
  return [`${a[0]} ${a[1]}:${a[2]}.${a[3]}`, `${b[0]} ${b[1]}:${b[2]}.${b[3]}`];
}

function rolesBox(c) {
  const [a, b] = c.files;
  const swap = el('button', { type: 'button', class: 'btn small', id: 'xc-swap' }, T.xcSwap);
  swap.addEventListener('click', () => { if (picker) picker.move(1, 0, 'up'); });
  const kids = [el('p', { class: 'xc-roles', id: 'xc-roles' }, fmt(T.xcRoles, { old: a.name, new: b.name })), swap];
  if (a.lastModified > b.lastModified) { const [ta, tb] = whenChanged(a.lastModified, b.lastModified); kids.push(el('p', { class: 'hint', id: 'xc-order-hint' }, fmt(T.xcOrderHint, { new: b.name, newDay: tb, old: a.name, oldDay: ta }))); }
  return el('div', { class: 'xc-pair' }, ...kids);
}

function draw() {
  const c = current;
  if (c && c.line && !c.working) { c.line.end(); c.line = null; }
  if (!c || !c.files.length) { opts.replaceChildren(); return; }
  if (c.files.length === 1) { opts.replaceChildren(el('p', { class: 'hint', id: 'xc-need' }, fmt(T.xcNeedSecond, { file: c.files[0].name }))); return; }
  if (c.files.length > 2) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'xc-error' }, fmt(T.xcTooMany, { n: num(c.files.length) }))); return; }
  const kids = [rolesBox(c), settingsBox(c)];
  if (c.working) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'xc-progress', stopId: 'xc-stop', stopLabel: T.xcStop, stopClass: 'btn small', boxClass: 'xc-busy', onStop: () => { if (current === c) jobs.stop(); } });
    c.line.say(fmt(T.xcReading, { which: T.xcOlder, file: c.files[0].name }), true);
    kids.push(c.line.box);
  } else if (c.error) kids.push(el('p', { class: 'cx-err', id: 'xc-error' }, c.error));
  else if (c.stopped) {
    const again = el('button', { type: 'button', class: 'btn small', id: 'xc-again' }, T.xcAgain);
    again.addEventListener('click', () => compare(c));
    kids.push(el('p', { class: 'cx-err', id: 'xc-error' }, T.xcStopped), again);
  } else if (c.result) kids.push(resultView(c));
  opts.replaceChildren(...kids);
  scrollHint();
}

function choose(files) {
  if (current && current.working) jobs.stop();
  current = files.length ? { files: files.slice(), working: false } : null;
  if (current && files.length === 2) compare(current); else draw();
}
picker = filePicker({ accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods', multiple: true, reorder: true, skipped: T.xcSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c || c.files.length !== 2) throw new UserError(c && c.files.length > 2 ? fmt(T.xcTooMany, { n: num(c.files.length) }) : T.xcNeedTwo);
  // pressed while the files are being compared: the list is saved when the comparison ends
  if (c.working) await c.done;
  if (current !== c) return;
  if (c.error) throw new UserError(c.error);
  if (!c.result) throw new UserError(T.xcStopped);
  const line = progressLine({ id: 'xc-save-progress', stopId: 'xc-save-stop', stopLabel: T.xcStop, stopClass: 'btn small', onStop: () => jobs.stop() });
  document.getElementById('xc-result')?.append(line.box);
  const total = c.result.listed;
  line.say(fmt(T.xcSaving, { done: '0', total: num(total) }), true);
  const names = { old: c.files[0].name, new: c.files[1].name };
  const stem = (f) => fileStem(f.name, { ext: /\.(xlsx|xlsm|xltx|xltm|xls)$/i, fallback: 'workbook', maxChars: 40 });
  const name = `compare-${stem(c.files[0])}-vs-${stem(c.files[1])}.${setting.out === 'csv' ? 'csv' : 'xlsx'}`;
  let r;
  try {
    r = await jobs.work({ what: 'save', format: setting.out, bom: setting.bom, names }, { onProgress: (p) => { const [text, count] = said(c, p); line.say(text, false, count); } });
  } finally { line.end(); }
  if (r.error) {
    if (r.error.code === 'stopped') { c.result = null; c.stopped = true; draw(); throw new UserError(T.xcSaveStopped); }
    throw new UserError(r.error.code === 'memory' ? T.xcSaveMemory : T.xcSaveFailed, r.error.detail);
  }
  const a = addDownload(r.blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(setting.out === 'csv' ? T.xcDoneCsv : T.xcDoneXlsx, { out: name, n: num(r.rows) })));
  if (c.result.over) note(fmt(T.xcSavedOver, { n: num(c.result.listed), over: num(c.result.over) }));
  if (r.formulas) note(fmt(T.cxFormula, { n: num(r.formulas) }));
  if (r.cut) note(fmt(T.xcCut, { n: num(r.cut) }));
}));
