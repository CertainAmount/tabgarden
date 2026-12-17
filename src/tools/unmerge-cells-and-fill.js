import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, UserError, clearOutput, setStatus } from '../common.js';
import { workerJobs, progressLine, begun, clip, zipCounted, StopError } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { csvNames } from '../xlsx-csv.js';
import { LIMITS, parseCols, colsText, sheetCols, COLS_TEXT } from '../unmerge-cells.js';

// Unmerge Cells and Fill. The person picks .xlsx or .xlsm workbooks; a worker (src/unmerge-worker.js with
// src/unmerge-cells.js) reads each and sends back, sheet by sheet, how many merged ranges there are and of what shape.
// The page lists the sheets (those with ranges ticked, hidden ones not), the fill choice and the output; Start sends
// each file to the worker, which takes the ranges out of the chosen sheets, fills the cells they covered with the
// top-left value, and writes a new workbook (only the changed sheets' XML is new; every other part is copied as it is),
// or CSV files of those sheets. The page shows the rows around the first range before and after, read back from the
// new file, and says every count. Both steps show counted progress and have Stop (src/heavy.js). Every value from a
// file reaches the page as text (textContent through el()), never as HTML. The original files are not changed.
// Only these columns: a text box under the sheets. Empty, every range of the ticked sheets is unmerged; filled in (A:C,
// B, D), only the ranges that lie wholly inside those columns, on every ticked sheet of every file; the others stay
// merged and are named. Typing in it counts again from the ranges read (sheetCols), without reading the files again.
const num = (n) => Number(n).toLocaleString('en-US');
// a count with its noun: '1 cell', '2 cells' (tools.mjs umNoun…: one|many)
const count = (n, key) => { const [one, many] = T['umNoun' + key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const mib = (n) => `${num(n / 1048576)} MiB`;
// the bytes of a sheet unpacked so far, for a sheet of 1 MiB or more (smaller ones take no time to count)
const unpacked = (p) => (p && p.total >= 1048576 ? fmt(T.umProgressBytes, { done: (p.done / 1048576).toFixed(1), total: (p.total / 1048576).toFixed(1) }) : '');
const QUIET = 120000, CELL = 60;
// set, not measured: files read at once
const MAX_FILES = 100;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, docs: [{ name, file, scan } | { name, why }], ctrl, stopped, line, error }
let saving = null;
let colsValue = ''; // the text of Only these columns, kept when other files are chosen
let shownCols = null; // the text of the columns the results on the page were made with (null: no results)

const url = import.meta.resolve('../unmerge-worker.js');
const readJobs = workerJobs(url, { quiet: QUIET }), saveJobs = workerJobs(url, { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; readJobs.warm(); saveJobs.warm(); preloadZip(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read, in words ----------
const KIND = { ods: 'umKindOds', numbers: 'umKindNumbers', xlsb: 'umKindXlsb', 'xls-biff2-4': 'umKindOldXls', 'xls-biff5': 'umKindOldXls', 'xls-old': 'umKindOldXls', 'xml-spreadsheet-2003': 'umKindXml2003', html: 'umKindHtml' };
const WHY = { empty: 'umEmpty', encrypted: 'umEncrypted', damaged: 'umDamaged', 'not-a-spreadsheet': 'umNotBook', zip64: 'umZip64', utf16: 'umUtf16', memory: 'umMemory', unreadable: 'umUnreadable', time: 'umTime', crashed: 'umCrashed', engine: 'umEngine', failed: 'umFailed', 'too-many-files': 'umTooManyFiles', xls: 'umXls' };
// a limit of src/unmerge-cells.js LIMITS, said with its value: detail 'file:N', 'sheet:N', 'part:N', 'entries:N', 'merges:N', 'cells:N'
function limitWords(file, detail) {
  const [what] = String(detail || '').split(':');
  if (what === 'file') return fmt(T.umOverFile, { file, limit: mib(LIMITS.file) });
  if (what === 'entries') return fmt(T.umOverEntries, { file, limit: num(LIMITS.entries) });
  if (what === 'merges') return fmt(T.umOverMerges, { file, limit: num(LIMITS.merges) });
  if (what === 'cells') return fmt(T.umOverCells, { file, limit: num(LIMITS.cells) });
  if (what === 'sheet') return fmt(T.umOverSheet, { file, limit: mib(LIMITS.sheetXml) });
  if (what === 'part') return fmt(T.umOverPart, { file, limit: mib(LIMITS.part) });
  // a limit of the shared workbook reader (shared strings, sheets): its own words
  return fmt(T.umOverReader, { file, detail: String(detail || '') });
}
function why(file, code, detail) {
  if (code === 'unsupported') return fmt(T.umUnsupported, { file, kind: T[KIND[detail]] || detail });
  if (code === 'too-big') return limitWords(file, detail);
  return fmt(T[WHY[code] || 'umFailed'], { file, minutes: num(QUIET / 60000), limit: num(MAX_FILES) });
}
// a sheet that could not be read when the file was opened (its XML over the limit, damaged): in words
const sheetWhy = (e) => (e.error === 'too-big' ? fmt(T.umSheetBig, { limit: mib(LIMITS.sheetXml) }) : e.error === 'utf16' ? T.umSheetUtf16 : T.umSheetDamaged);

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, MAX_FILES);
  const slots = [];
  for (let k = 0; k < last && !c.ctrl.signal.aborted; k++) {
    const f = files[k];
    if (current === c && c.line) c.line.say(fmt(T.umProgress, { i: num(k + 1), n: num(n), file: f.name }), true);
    if (f.size > LIMITS.file) { slots.push({ name: f.name, why: why(f.name, 'too-big', 'file') }); continue; }
    const r = await readJobs.work({ kind: 'scan', file: f }, { onProgress: (p) => { if (current === c && c.line) c.line.say(fmt(T.umProgress, { i: num(k + 1), n: num(n), file: f.name }) + fmt(T.umProgressSheet, { sheet: num(p.sheet), sheets: num(p.sheets) }) + unpacked(p), p.done === 0 || p.done === p.total); } });
    if (r.error && r.error.code === 'stopped') { c.stopped = true; break; }
    slots.push(r.error ? { name: f.name, why: why(f.name, r.error.code, r.error.detail) } : { name: f.name, file: f, scan: r.scan });
  }
  for (let k = last; k < n; k++) slots.push({ name: files[k].name, why: why(files[k].name, 'too-many-files') });
  c.docs = slots;
}

// ---------- the choices ----------
const boxId = (d, s) => `um-s-${d}-${s}`;
const modeOf = () => { const x = opts.querySelector('input[name="um-mode"]:checked'); return x ? x.value : 'all'; };
const outOf = () => { const x = opts.querySelector('input[name="um-out"]:checked'); return x ? x.value : 'xlsx'; };
const has = (sheet) => sheet.kind === 'worksheet' && !sheet.error && sheet.stats && sheet.stats.ranges > 0;
// Only these columns, read: { cols: spans or null (every range), error: sentence or null }
function colsOf() {
  const box = document.getElementById('um-cols'), p = parseCols(box ? box.value : colsValue);
  if (!p || !p.error) return { cols: p, error: null };
  return { cols: null, error: p.error === 'cols-long' ? fmt(T.umColsLong, { limit: num(COLS_TEXT) }) : fmt(p.error === 'cols-over' ? T.umColsOver : T.umColsBad, { piece: p.detail }) };
}
// a sheet's ranges inside the columns (sheetCols), counted once for each text of the columns
function inside(sheet, cols) {
  const key = colsText(cols);
  if (sheet.colsKey !== key) { sheet.colsKey = key; sheet.colsView = sheetCols(sheet, cols); }
  return sheet.colsView;
}
// what Start would unmerge on a sheet: its ranges, or those inside the columns
const take = (sheet, cols) => (cols ? inside(sheet, cols) : { ranges: sheet.stats.ranges, stats: sheet.stats, outside: 0, outsideFirst: [], tables: sheet.tables, pivots: sheet.pivots });
// the columns in words: 'column A' for one, 'columns A:C' or 'columns B, D' for more
const colsWords = (cols) => fmt(cols.length === 1 && cols[0][0] === cols[0][1] ? T.umColOne : T.umColsMany, { cols: colsText(cols) });
// ranges named, the rest counted: 'A1:F1, B3:C3 and 2 more'
const names = (first, n) => first.join(', ') + (n > first.length ? fmt(T.umAndMore, { n: num(n - first.length) }) : '');
function chosen(c) {
  const out = [];
  c.docs.forEach((doc, d) => { if (doc.scan) doc.scan.sheets.forEach((sheet, s) => { const b = document.getElementById(boxId(d, s)); if (b && b.checked) out.push({ d, doc, sheet }); }); });
  return out;
}
const several = (c) => c.docs.filter((d) => d.scan).length > 1;
const where = (c, doc, sheet) => (several(c) ? fmt(T.umWhereFile, { file: doc.name, sheet: sheet.name }) : fmt(T.umWhere, { sheet: sheet.name }));

// the line beside a sheet: its ranges by shape and the largest; with columns, shorter: how many of its ranges are inside
// them (the first named) and how many stay merged
function sheetLine(sheet, cols = null) {
  const state = sheet.state === 'hidden' ? ` (${T.umHidden})` : sheet.state === 'veryHidden' ? ` (${T.umVeryHidden})` : '';
  if (sheet.kind !== 'worksheet') return fmt(T.umSheetNot, { name: sheet.name }) + state;
  if (sheet.error) return fmt(T.umSheetNotRead, { name: sheet.name, why: sheetWhy(sheet.error) }) + state;
  const st = sheet.stats;
  if (!st.ranges) return fmt(T.umSheetNone, { name: sheet.name }) + state;
  if (cols) {
    const v = inside(sheet, cols);
    return fmt(T.umSheetCols, { name: sheet.name, take: num(v.ranges), n: count(st.ranges, 'Range') }) + (v.ranges ? fmt(T.umSheetColsFirst, { first: names(v.insideFirst, v.ranges) }) : '') + (v.outside ? fmt(T.umSheetColsStay, { stay: num(v.outside) }) : '') + state;
  }
  const kinds = [['vertical', 'Down'], ['horizontal', 'Across'], ['block', 'Block'], ['single', 'Single']].filter(([k]) => st[k]).map(([k, w]) => fmt(T['umShape' + w], { n: num(st[k]) }));
  return fmt(T.umSheetRanges, { name: sheet.name, n: count(st.ranges, 'Range'), kinds: kinds.join(', '), cells: count(st.cells, 'Cell'), largest: st.largest.ref, size: count(st.largest.cells, 'Cell'), first: sheet.firstRanges.join(', ') }) + state;
}

// What is said before Start about the chosen sheets: first what will not be done or may surprise, then the rest. After
// Start (after: true) the entries that are not a range are left to the sentences of the result (doneNotes), said once.
function notesFor(c, list, cols = null, after = false) {
  const first = [], rest = [];
  for (const d of c.docs) if (!d.scan) first.push(d.why);
  for (const doc of c.docs) {
    if (!doc.scan) continue;
    if (doc.scan.format === 'xlsm' || doc.scan.notes.some((x) => x.code === 'macros')) rest.push(fmt(T.umMacros, { file: doc.name }));
    for (const sheet of doc.scan.sheets) if (sheet.kind === 'worksheet' && sheet.error) first.push(fmt(T.umSheetError, { where: where(c, doc, sheet), why: sheetWhy(sheet.error) }));
  }
  let merges = 0, cells = 0;
  for (const { doc, sheet } of list) {
    const w = where(c, doc, sheet);
    const v = take(sheet, cols);
    merges += v.ranges; cells += v.stats.cells;
    if (sheet.protected) rest.push(fmt(T.umProtected, { where: w }));
    if (v.tables) first.push(fmt(T.umTables, { where: w, n: count(v.tables, 'Range') }));
    if (v.pivots) first.push(fmt(T.umPivots, { where: w, n: count(v.pivots, 'Range') }));
    if (sheet.badRefs && !after) rest.push(fmt(cols ? T.umBadKeptBefore : T.umBadRefsBefore, { where: w, n: count(sheet.badRefs, 'Entry') }));
  }
  return { first, rest, merges, cells };
}
// the chosen sheets of one file over a limit (counted in the file: the worker refuses it the same way)
function overFor(list, cols = null) {
  const byDoc = new Map();
  for (const x of list) { const t = byDoc.get(x.doc) || { merges: 0, cells: 0 }, v = take(x.sheet, cols); t.merges += v.ranges; t.cells += v.stats.cells; byDoc.set(x.doc, t); }
  const out = [];
  for (const [doc, t] of byDoc) {
    if (t.merges > LIMITS.merges) out.push(limitWords(doc.name, 'merges'));
    else if (t.cells > LIMITS.cells) out.push(limitWords(doc.name, 'cells'));
  }
  return out;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'um-progress', stopId: 'um-stop', stopLabel: T.umStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); readJobs.stop(); } } });
    c.line.say(fmt(T.umProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.umReading, { files: count(c.files.length, 'File') })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err', id: 'um-error' }, x))); return; }
  const sets = [];
  c.docs.forEach((doc, d) => {
    if (!doc.scan) return;
    const rows = doc.scan.sheets.map((sheet, s) => {
      const text = el('span', { id: `um-l-${d}-${s}` }, sheetLine(sheet, colsOf().cols));
      return has(sheet) ? el('label', { class: 'cx-check' }, el('input', { type: 'checkbox', id: boxId(d, s), ...(sheet.state === 'visible' ? { checked: '' } : {}) }), ' ', text) : el('p', { class: 'hint' }, text);
    });
    sets.push(el('fieldset', { class: 'um-sheets' }, el('legend', {}, fmt(T.umSheetsOf, { file: doc.name })), ...rows));
  });
  const radio = (name, value, label, on) => el('label', { class: 'um-radio' }, el('input', { type: 'radio', name, value, id: `${name}-${value}`, ...(on ? { checked: '' } : {}) }), ' ', label);
  // Save as: two round buttons in a box like the ways to fill, not a select: the select's longer choice (The same
  // workbook, unmerged (.xlsx or .xlsm)) needs 340 px and was cut to 294 at 360 px wide (2026-12-12); a button's words wrap
  const colsBox = el('input', { type: 'text', id: 'um-cols', value: colsValue, maxlength: String(COLS_TEXT), autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters', 'aria-describedby': 'um-cols-hint' });
  opts.replaceChildren(
    ...sets,
    el('div', { class: 'um-cols' }, el('label', { for: 'um-cols' }, T.umColsLabel), colsBox, el('p', { class: 'hint', id: 'um-cols-hint' }, T.umColsHint), el('p', { class: 'cx-err', id: 'um-cols-error', hidden: '' })),
    el('fieldset', { class: 'um-modes' }, el('legend', {}, T.umModeLabel), radio('um-mode', 'all', T.umModeAll, true), radio('um-mode', 'down', T.umModeDown), radio('um-mode', 'right', T.umModeRight), radio('um-mode', 'none', T.umModeNone)),
    el('fieldset', { class: 'um-modes', id: 'um-out' }, el('legend', {}, T.umOutLabel), radio('um-out', 'xlsx', T.umOutXlsx, true), radio('um-out', 'csv', T.umOutCsv)),
    el('div', { class: 'cx-list', id: 'um-list', 'aria-live': 'polite' }));
  if (colsValue) colsSay();
  list();
}

// the line of what Start would do, with the columns: how many inside them on the ticked sheets, how many stay merged
function chosenLine(picked, cols) {
  const sheets = count(picked.length, 'Sheet');
  if (!cols) return [true, fmt(T.umChosen, { sheets, ranges: count(picked.reduce((a, x) => a + x.sheet.stats.ranges, 0), 'Range') })];
  let n = 0, stay = 0;
  for (const x of picked) { const v = inside(x.sheet, cols); n += v.ranges; stay += v.outside; }
  if (!n) return [false, fmt(T.umColsNone, { cols: colsWords(cols) })];
  return [true, fmt(T.umChosenCols, { sheets, cols: colsWords(cols), ranges: count(n, 'Range'), stay: stay ? fmt(T.umSheetColsStay, { stay: num(stay) }) : '' })];
}
function list() {
  const c = current, box = document.getElementById('um-list');
  if (!c || !box) return;
  const picked = chosen(c), kids = [], { cols, error } = colsOf();
  const { first, rest } = notesFor(c, picked, cols);
  const over = overFor(picked, cols);
  if (first.length || over.length) kids.push(el('div', { id: 'um-first' }, ...[...over, ...first].map((x) => el('p', { class: over.includes(x) ? 'cx-err' : 'hint' }, x))));
  const anyRanges = c.docs.some((d) => d.scan && d.scan.sheets.some(has));
  const [fine, line] = error ? [false, T.umColsFix] : picked.length ? chosenLine(picked, cols) : [false, T.umNoneChosen];
  kids.push(el('p', { class: anyRanges && fine ? 'hint' : 'cx-err', id: 'um-chosen' }, !anyRanges ? T.umNoRanges : line));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (outOf() === 'csv') kids.push(el('p', { class: 'hint' }, T.umCsvHow));
  box.replaceChildren(...kids);
}
// while a file is being saved the choices are locked and nothing is drawn again: the list holds the progress line and
// its Stop (review 2026-12-17: a choice changed then drew the list again and took them away)
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && !saving && /^um-/.test(e.target.id)) list(); });
let colsLate = false; // the columns typed while saving: counted again once it ends
// the sheets' boxes, the columns and the round buttons, locked (true) or given back (false); those locked before stay so
function lock(on) {
  for (const x of opts.querySelectorAll('input')) {
    if (on) { if (!x.disabled) { x.disabled = true; x.dataset.umLocked = ''; } } else if ('umLocked' in x.dataset) { x.disabled = false; delete x.dataset.umLocked; }
  }
}
// Only these columns: each sheet's line, the line under the box and the list counted again from the ranges read, once
// per frame however fast the keys come (the files are not read again)
let colsFrame = 0;
// the sentence under the box when the columns cannot be read, tied to the box (aria-invalid, aria-describedby)
function colsSay() {
  const box = document.getElementById('um-cols'), err = document.getElementById('um-cols-error'), r = colsOf();
  if (!box || !err) return r;
  err.textContent = r.error || ''; err.hidden = !r.error;
  if (r.error) { box.setAttribute('aria-invalid', 'true'); box.setAttribute('aria-describedby', 'um-cols-hint um-cols-error'); } else { box.removeAttribute('aria-invalid'); box.setAttribute('aria-describedby', 'um-cols-hint'); }
  return r;
}
function colsChanged() {
  colsFrame = 0;
  const c = current, box = document.getElementById('um-cols');
  if (!c || c.reading || c.error || !box) return;
  if (saving) { colsLate = true; return; }
  colsValue = box.value;
  // results made with other columns go: their links and sentences are not what Start would make now
  if (!saving && shownCols !== null && shownCols !== colsValue) { shownCols = null; clearOutput(); setStatus(''); }
  const { cols } = colsSay();
  c.docs.forEach((doc, d) => { if (doc.scan) doc.scan.sheets.forEach((sheet, s) => { const l = document.getElementById(`um-l-${d}-${s}`); if (l) l.textContent = sheetLine(sheet, cols); }); });
  list();
}
opts.addEventListener('input', (e) => { if (e.target.id === 'um-cols' && !colsFrame) colsFrame = requestAnimationFrame(colsChanged); });

async function choose(files) {
  if (saving) { saving.abort(); saveJobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); readJobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.umStopped); }
      const usable = c.docs.some((d) => d.scan && d.scan.sheets.some((x) => x.kind === 'worksheet' && !x.error));
      if (!usable) c.error = c.docs.map((d) => d.why || fmt(T.umNoSheets, { file: d.name }));
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.umFailed, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel,.xlsx,.xlsm,.xls';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.umSkipped, onChange: (files) => choose(files) });

// the rows before and after, side by side in one table per state (what the new file holds, read back)
function preview(r, label, id) {
  const cols = r.rows.length ? r.rows[0].cells.length : 0;
  const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': `${id}-cap`, tabindex: '0', id, ...(id === 'um-after' ? { 'data-result-preview': 'table' } : {}) },
    el('table', {}, el('caption', { id: `${id}-cap` }, fmt(label, { sheet: r.sheet })),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.umRowHead), ...Array.from({ length: cols }, (_, j) => el('th', { scope: 'col' }, colName(r.c0 + j))))),
      el('tbody', {}, ...r.rows.map((x) => el('tr', {}, el('th', { scope: 'row' }, num(x.row)), ...x.cells.map((v) => el('td', {}, clip(v, CELL).text)))))));
}
function scrollHint() {
  const hint = document.getElementById('um-scroll');
  if (!hint) return;
  hint.hidden = ![...document.querySelectorAll('#um-before, #um-after')].some((t) => t.scrollWidth > t.clientWidth + 1);
}
addEventListener('resize', scrollHint);

const extOf = (name) => (/\.xlsm$/i.test(name) ? '.xlsm' : '.xlsx');
const outName = (name) => `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-unmerged${extOf(name)}`;
// the sentences of one file after Start: what was done, then what was not filled and why
function doneNotes(c, doc, r, mode, cols = null) {
  const out = [];
  for (const s of r.sheets) {
    const sheet = doc.scan.sheets[s.index], w = where(c, doc, sheet), k = s.counts;
    if (s.skip) { out.push(fmt(T['umSkip_' + s.skip] || T.umSkip_damaged, { where: w })); continue; }
    if (!k) continue;
    if (k.kept) out.push(fmt(T.umKept, { where: w, n: count(k.kept, 'Cell') }));
    if (k.noResult) out.push(fmt(T.umNoResult, { where: w, n: count(k.noResult, 'Range'), cells: count(k.noResultCells, 'Cell') }));
    if (k.emptyTop) out.push(fmt(T.umEmptyTop, { where: w, n: count(k.emptyTop, 'Range') }));
    if (k.overlapping) out.push(fmt(T.umOverlapping, { where: w, n: count(k.overlapping, 'Cell') }));
    if (k.badRefs) out.push(fmt(T.umBadRefs, { where: w, n: count(k.badRefs, 'Entry') }));
    if (cols && k.outside) out.push(fmt(T.umOutside, { where: w, cols: colsWords(cols), n: count(k.outside, 'Range'), names: names(k.outsideFirst, k.outside) }));
    if (cols && k.badKept) out.push(fmt(T.umBadKept, { where: w, n: count(k.badKept, 'Entry') }));
    if (k.protected) out.push(fmt(T.umProtectedDone, { where: w }));
  }
  if (mode !== 'none') out.push(T.umFormulasSaid);
  return out;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  shownCols = null;
  const picked = chosen(c), mode = modeOf(), out = outOf(), { cols, error } = colsOf(), colsUsed = document.getElementById('um-cols')?.value ?? colsValue;
  if (!c.docs.some((d) => d.scan && d.scan.sheets.some(has))) throw new UserError(T.umNoRanges);
  if (!picked.length) throw new UserError(T.umNoneChosen);
  if (error) throw new UserError(error);
  if (cols) { const [fine, line] = chosenLine(picked, cols); if (!fine) throw new UserError(line); }
  const over = overFor(picked, cols);
  if (over.length) throw new UserError(over.join(' '));
  const byDoc = new Map(), untouched = [];
  for (const x of picked) { if (!byDoc.has(x.d)) byDoc.set(x.d, []); byDoc.get(x.d).push(x); }
  // with columns, a file none of whose ticked sheets has a range inside them is not sent: no new file is made for it
  if (cols) for (const [d, group] of [...byDoc]) if (!group.some((x) => inside(x.sheet, cols).ranges)) { byDoc.delete(d); untouched.push(fmt(T.umColsNoneFile, { file: group[0].doc.name, cols: colsWords(cols) })); }
  const ctrl = (saving = new AbortController()), end = begun();
  lock(true);
  const line = progressLine({ id: 'um-progress', stopId: 'um-stop', stopLabel: T.umStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); saveJobs.stop(); } });
  document.getElementById('um-list')?.append(line.box);
  const made = [], said = [], refused = [];
  let shown = null;
  try {
    let fi = 0;
    for (const group of byDoc.values()) {
      fi++;
      const doc = group[0].doc;
      const at = fmt(T.umSaving, { i: num(fi), n: num(byDoc.size), file: doc.name });
      line.say(at, true);
      const r = await saveJobs.work({ kind: 'unmerge', file: doc.file, mode, out, cols, sheets: group.map((x) => x.sheet.index) }, { onProgress: (p) => {
        if (p.what === 'sheet') line.say(at + fmt(T.umProgressSheet, { sheet: num(p.sheet), sheets: num(p.sheets) }) + (p.total !== undefined ? unpacked(p) : p.row ? fmt(T.umProgressRow, { row: num(p.row) }) : ''), p.row === 0 || p.done === 0 || p.done === p.total);
        else if (p.what === 'write') line.say(at + T.umProgressWrite, true);
        else if (p.what === 'preview') line.say(at + fmt(p.which === 'after' ? T.umProgressAfter : T.umProgressBefore, { row: num(p.row), of: num(p.of) }), p.row === 0 || p.row === p.of);
        else if (p.what === 'csv') line.say(at + fmt(T.umProgressCsv, { sheet: num(p.sheet), sheets: num(p.sheets) }) + (p.last ? fmt(T.umProgressRows, { row: num(Math.min(p.row, p.last)), last: num(p.last) }) : ''), p.row === 0);
      } });
      if (r.error && r.error.code === 'stopped') throw new UserError(T.umSaveStopped);
      if (r.error) { refused.push(r.error.code === 'csv-big' ? fmt(T.umCsvBig, { file: doc.name, mib: '640' }) : r.error.code === 'csv-order' ? fmt(T.umCsvOrder, { file: doc.name }) : why(doc.name, r.error.code, r.error.detail)); continue; }
      const filled = r.sheets.reduce((a, s) => a + (s.counts && !s.skip ? s.counts.filled : 0), 0);
      const ranges = r.sheets.reduce((a, s) => a + (s.counts && !s.skip ? s.counts.ranges : 0), 0);
      const changed = r.sheets.filter((s) => !s.skip && s.counts && s.counts.ranges).length;
      if (r.blob) made.push({ blob: r.blob, name: outName(doc.name), line: fmt(T.umDoneXlsx, { out: outName(doc.name), ranges: count(ranges, 'Range'), sheets: count(changed, 'Sheet'), cells: count(filled, 'Cell') }) });
      else {
        const { names } = csvNames(r.csv.map((x) => [doc.name, doc.scan.sheets[x.index].name]));
        r.csv.forEach((x, k) => made.push({ blob: x.blob, name: names[k], line: fmt(T.umDoneCsv, { out: names[k], sheet: doc.scan.sheets[x.index].name, cells: count(r.sheets.find((s) => s.index === x.index)?.counts?.filled || 0, 'Cell'), lines: count(x.rows, 'Line') }) }));
      }
      said.push(...doneNotes(c, doc, r, mode, cols));
      if (!shown && r.before && r.after) shown = r;
    }
    if (!made.length) throw new UserError(refused.join(' '));
    let zip = null;
    if (made.length > 1) {
      const zipName = `${fileStem(byDoc.size === 1 ? [...byDoc.values()][0][0].doc.name : 'workbooks', { ext: /\.(xlsx|xlsm|xltx|xltm|xls)$/i, fallback: 'workbook' })}-unmerged.zip`;
      try {
        const z = await zipCounted(zipBlob, made.map((m) => ({ name: m.name, blob: m.blob })), { signal: ctrl.signal, onProgress: (done, total) => line.say(fmt(T.umZipping, { done: num(done), total: num(total) }), done === 0 || done === total) });
        if (z) zip = { blob: z, name: zipName }; else note(T.zipTooBig);
      } catch (e) {
        if (e instanceof StopError) throw new UserError(T.umSaveStopped);
        console.warn(e); note(T.zipFailed);
      }
    }
    if (zip) addDownload(zip.blob, zip.name, T.downloadAll, true);
    for (const m of made) { const a = addDownload(m.blob, m.name); a.parentElement.append(el('p', { class: 'sl-result' }, m.line)); }
    if (shown) {
      const output = document.getElementById('output');
      output.append(el('div', { class: 'um-preview', id: 'um-preview' }, preview(shown.before, T.umBefore, 'um-before'), preview(shown.after, T.umAfter, 'um-after'), el('p', { class: 'hint', id: 'um-scroll', hidden: '' }, T.umScroll)));
      requestAnimationFrame(scrollHint);
    }
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
    lock(false);
    if (colsLate) { colsLate = false; colsChanged(); }
  }
  for (const x of refused) note(x);
  shownCols = colsUsed;
  for (const x of untouched) note(x);
  for (const x of said) note(x);
  const { first, rest } = notesFor(c, picked, cols, true);
  for (const x of first) note(x);
  for (const x of rest) note(x);
  note(T.umOriginal);
}));
