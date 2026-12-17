import { T, el, fmt, filePicker, run, addDownload, baseName, clearOutput, afterLoad, setStatus, UserError, pickOne, picked } from '../common.js';
import { workerJobs, progressLine, newest, clip } from '../heavy.js';
import { LIMITS, EXCEL, PREVIEW } from '../json-table.js';

// JSON to Excel. The person pastes JSON into the box (read a moment after the typing stops, as a file named data.json)
// or chooses a .json or .jsonl file; a worker (src/json-worker.js, with src/json-table.js and src/json-read.js) reads it
// in pieces. The page says how many values the file holds and where each of them went (the values' account), shows the
// first rows of each sheet, and, when the file has lists of objects, offers the three ways to lay them out (a sheet for
// each list, one sheet with rows repeated, or the list kept in its cell). Start writes the .xlsx (read back before it is
// offered) or CSV. Every value from the file reaches this page through el() as text, never as HTML. The worker, its
// progress line and Stop are the shared ones (src/heavy.js).
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 300000; // a job that has sent nothing for this long is stopped (ms)
const EDIT_MS = 600; // pasted text is read this long after the last change
const CELL = 120; // characters of a cell shown in the table
const MB = 1e6;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, error, scan, view, stopped, sheet }

const jobs = workerJobs(import.meta.resolve('../json-worker.js'), { quiet: QUIET });
const work = (job, onProgress) => jobs.work(job, { onProgress });
const asks = newest();
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- the paste box (open at load: the first thing on the page with the file chooser) ----------
const input = document.getElementById('file');
const pasteText = el('textarea', { id: 'je-paste', rows: '6', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-describedby': 'je-paste-hint', class: 'je-paste' });
const pasteBox = el('div', { class: 'je-box', id: 'je-paste-box' }, el('label', { for: 'je-paste', class: 'je-label' }, T.jePasteLabel), pasteText, el('p', { class: 'hint', id: 'je-paste-hint' }, T.jePasteHint));
let timer = 0;
function usePasted() {
  clearTimeout(timer); timer = 0;
  if (!pasteText.value.trim()) return;
  const f = new File([pasteText.value], 'data.json', { type: 'application/json' });
  const dt = new DataTransfer(); dt.items.add(f);
  input.files = dt.files; input.dispatchEvent(new Event('change'));
}
pasteText.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(usePasted, EDIT_MS); });
opts.replaceChildren(pasteBox);

// ---------- progress ----------
const mb = (n) => (n / MB).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function said(pr, name) {
  if (pr.phase === 'scan') return fmt(T.jeProgressRead, { file: name, done: mb(pr.done), total: mb(pr.total) });
  if (pr.phase === 'plan') return fmt(T.jeProgressPlan, { done: mb(pr.done), total: mb(pr.total) });
  if (pr.phase === 'write') return fmt(T.jeProgressWrite, { done: mb(pr.done), total: mb(pr.total) });
  return fmt(T.jeProgressCheck, { done: num(pr.done), total: num(pr.total) });
}
let line = null;
const finished = (pr) => pr.total > 0 && pr.done >= pr.total;
function busy(text, now = false, count = null) {
  if (!line || !line.box.isConnected) {
    if (line) line.end();
    line = progressLine({ id: 'je-progress', stopId: 'je-stop', stopLabel: T.jeStop, onStop: () => jobs.stop(), boxClass: 'je-busy' });
    pasteBox.after(line.box);
    line.say(text, true);
    return;
  }
  line.say(text, now, count);
}
const counted = (pr) => ({ done: pr.done, total: pr.total, step: pr.phase });
const idle = () => { if (line) { line.end(); line = null; } };

// ---------- what is said ----------
// why a file was not read, by the reader's code (src/json-read.js, src/json-table.js) or the worker runner's (src/heavy.js)
const WHY = {
  value: 'jeWhyValue', key: 'jeWhyKey', colon: 'jeWhyColon', comma: 'jeWhyComma', extra: 'jeWhyExtra', string: 'jeWhyString', control: 'jeWhyControl',
  escape: 'jeWhyEscape', unicode: 'jeWhyUnicode', number: 'jeWhyNumber',
};
const REFUSE = {
  empty: 'jeEmpty', deep: 'jeDeep', long: 'jeLong', big: 'jeBig', paths: 'jePaths', sheets: 'jeSheets', columns: 'jeColumns', names: 'jeNames', cells: 'jeCells', chars: 'jeChars',
  'cell-text': 'jeCellText', rows: 'jeRows', account: 'jeAccountDiffer', changed: 'jeChanged', 'no-file': 'jeChanged', 'no-plan': 'jeChanged', job: 'jeChanged',
  memory: 'jeMemory', unreadable: 'jeUnreadable', time: 'jeTime', engine: 'jeEngine', crashed: 'jeCrashed', stopped: 'jeStopped',
};
// a JSON Lines line not read, or the place a JSON file stops: line, column and why
const where = (e) => fmt(e.atEnd ? T.jeWhyEnd : T[WHY[e.code]], { line: num(e.line), col: num(e.col) });
function refusal(name, e) {
  if (WHY[e.code]) return fmt(T.jeNotJson, { file: name, line: num(e.line), col: num(e.col), why: where(e) });
  return fmt(T[REFUSE[e.code] || 'jeInternal'], { file: name, line: num(e.line || 0), col: num(e.col || 0), limit: num(e.limit || 0), mib: num((e.limit || 0) / 1048576), sheet: e.sheet || '', rows: num(e.rows || 0), minutes: num(QUIET / 60000), values: num(e.values || 0), placed: num(e.placed || 0), nulls: num(e.nulls || 0), inside: num(e.inside || 0) });
}
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// the line under the box: the file, its values, how it was read
function summary(name, s) {
  const k = s.counts;
  const values = plural(k.values, T.jeValueOne, T.jeValues);
  if (s.jsonl) return fmt(T.jeSummaryLines, { file: name, lines: plural(k.records, T.jeLineOne, T.jeLines), values, encoding: s.encoding });
  return fmt(s.top === 'array' ? T.jeSummaryArray : s.top === 'object' ? T.jeSummaryObject : T.jeSummaryValue, { file: name, values, encoding: s.encoding });
}
// the values' account: every value of the file is in a cell, an empty cell (null) or inside a list kept as JSON text
// (no list kept in a cell: the sentence leaves out its 0)
const accountSaid = (g) => fmt(g.arrays || g.inside ? T.jeAccount : T.jeAccountFlat, { values: num(g.values), placed: num(g.placed), nulls: plural(g.nulls, T.jeNullOne, T.jeNullsN), inside: num(g.inside), arrays: plural(g.arrays, T.jeListOne, T.jeListsN) });
// the counted nouns: one sentence each, so 1 row and 2 rows each read right (run by pageCode in tests/json-to-excel.mjs)
const listItem = (x) => fmt(T.jeListItem, { path: x.path, objects: plural(x.items, T.jeObjectOne, T.jeObjectsN) });
const sizeSaid = (rows, cols) => fmt(T.jeAboutSheetSize, { rows: plural(rows, T.jeRowOne, T.jeRowsN), cols: plural(cols, T.jeColumnOne, T.jeColumnsN) });
function tableCap(s, cols) {
  if (s.rows > s.preview.length || s.names.length > cols) return fmt(T.jeTableSome, { sheet: s.name, rows: num(s.preview.length), all: num(s.rows), cols: num(cols), allCols: num(s.names.length) });
  return fmt(T.jeTableAll, { sheet: s.name, all: plural(s.rows, T.jeRowOne, T.jeRowsN), allCols: plural(s.names.length, T.jeColumnOne, T.jeColumnsN) });
}
const doneSaid = (out, name, sheets, cells) => fmt(out === 'xlsx' ? T.jeDoneXlsx : sheets > 1 ? T.jeDoneZip : T.jeDoneCsv, { out: name, sheets: plural(sheets, T.jeSheetOne, T.jeSheetsN), cells: plural(cells, T.jeCellOne, T.jeCellsN) });
const backSaid = (sheets, cells) => fmt(T.jeBackSame, { sheets: plural(sheets, T.jeSheetOne, T.jeSheetsN), cells: plural(cells, T.jeCellOne, T.jeCellsN) });

// the notes: what was left out or changed first, then what is kept as it is, for reference
function notesOf(s, v, out) {
  const k = s.counts, c = v.counts, first = [], changed = [], info = [];
  if (k.badLines) {
    // the first 10 here, the first LIMITS.lines on the sheet About this workbook, the rest counted only
    const more = k.badLines > LIMITS.lines ? ' ' + fmt(T.jeBadMore, { n: num(k.badLines - s.bad.length), listed: num(s.bad.length) }) : k.badLines > 10 ? ' ' + T.jeBadShown : '';
    first.push(fmt(T.jeBadLines, { n: num(k.badLines), list: s.bad.slice(0, 10).map((b) => fmt(T.jeBadLine, { line: num(b.line), why: where(b) })).join(' ') }) + more);
  }
  if (v.mode === 'sheets' && s.left && !s.touched) first.push(fmt(T.jeSheetsLeft, { n: num(s.left), limit: num(LIMITS.sheets) }));
  if (k.unreadable) first.push(fmt(T.jeUnreadableBytes, { n: num(k.unreadable) }));
  if (k.halves) first.push(fmt(T.jeHalves, { n: num(k.halves) }));
  if (c.outOfRange) changed.push(fmt(T.jeOutOfRange, { n: num(c.outOfRange) }));
  if (c.renamed) changed.push(fmt(T.jeRenamed, { n: num(c.renamed) }));
  if (c.sheetNames) changed.push(fmt(T.jeSheetNames, { n: num(c.sheetNames) }));
  if (c.negZero) changed.push(fmt(T.jeNegZero, { n: num(c.negZero) }));
  if (c.longNames) changed.push(fmt(T.jeLongNames, { n: num(c.longNames) }));
  if (c.notArray) changed.push(fmt(T.jeNotArray, { n: num(c.notArray) }));
  if (c.longNumbers) info.push(fmt(out === 'csv' ? T.jeLongNumbersCsv : T.jeLongNumbers, { n: num(c.longNumbers) }));
  if (c.digits) info.push(fmt(T.jeDigits, { n: num(c.digits) }));
  if (c.dates) info.push(fmt(out === 'csv' ? T.jeDatesCsv : T.jeDates, { n: num(c.dates) }));
  if (k.dupKeys) info.push(fmt(T.jeDupKeys, { n: num(k.dupKeys) }));
  if (c.arrays) info.push(fmt(T.jeArrays, { n: num(c.arrays), inside: num(c.inside) }));
  if (c.scalarItems) info.push(fmt(v.mode === 'one' ? T.jeScalarItemsOne : T.jeScalarItems, { n: num(c.scalarItems) }));
  if (c.emptyArrays) info.push(fmt(T.jeEmptyArrays, { n: num(c.emptyArrays) }));
  if (c.emptyObjects) info.push(fmt(T.jeEmptyObjects, { n: num(c.emptyObjects) }));
  if (c.missing) info.push(fmt(T.jeMissing, { n: num(c.missing) }));
  if (k.nulls) info.push(fmt(T.jeNulls, { n: num(k.nulls) }));
  if (c.made) info.push(fmt(T.jeMade, { n: num(c.made) }));
  if (c.repeated) info.push(fmt(T.jeRepeated, { n: num(c.repeated) }));
  if (k.blankLines) info.push(fmt(T.jeBlankLines, { n: num(k.blankLines) }));
  if (s.bom) info.push(T.jeBom);
  return { first, changed, info };
}
// after saving: what the written file holds that the plan could not say (counted as the cells were written)
function writtenNotes(w, out) {
  const n = [];
  if (out === 'xlsx' && w.long) n.push(fmt(T.jeCut, { n: num(w.long) }));
  if (out === 'xlsx' && w.controls) n.push(fmt(T.jeControls, { n: num(w.controls) }));
  if (out === 'csv' && w.formulas) n.push(fmt(T.cxFormula, { n: num(w.formulas) }));
  return n;
}
// the rows of the last sheet, About this workbook: what the page said, for the file opened without the page
function aboutRows(name, s, v, out) {
  const g = v.account, k = s.counts, rows = [[T.jeAboutWhat, T.jeAboutValue], [T.jeAboutFile, name], [T.jeAboutRead, s.jsonl ? fmt(T.jeAboutJsonl, { encoding: s.encoding }) : s.encoding], [T.jeAboutMode, T[{ sheets: 'jeModeSheets', one: 'jeModeOne', cell: 'jeModeCell' }[v.mode]]]];
  rows.push([T.jeAboutValues, g.values], [T.jeAboutPlaced, g.placed], [T.jeAboutNulls, g.nulls], [T.jeAboutInside, g.inside]);
  for (const sh of v.sheets) rows.push([fmt(T.jeAboutSheet, { sheet: sh.name }), sizeSaid(sh.rows, sh.names.length)]);
  for (const sh of v.sheets) if (sh.carried) rows.push([fmt(T.jeAboutCarried, { sheet: sh.name }), sh.carried]);
  const n = notesOf(s, v, out);
  for (const t of [...n.first, ...n.changed, ...n.info]) rows.push([t, '']);
  for (const b of s.bad) rows.push([fmt(T.jeBadLine, { line: num(b.line), why: where(b) }), '']);
  return rows;
}

// ---------- drawing ----------
function draw() {
  const c = current;
  // a file chosen and nothing pasted: the box shrinks to two lines, so the table comes nearer the top
  pasteBox.classList.toggle('je-small', !!c && !pasteText.value.trim());
  if (!c) { opts.replaceChildren(pasteBox); return; }
  if (c.reading) { opts.replaceChildren(pasteBox); busy(fmt(T.jeProgressStart, { file: c.file.name })); return; }
  if (c.error) { opts.replaceChildren(pasteBox, el('p', { class: 'cx-err', id: 'je-error' }, c.error)); return; }
  // the count of values and the table first, the choices under them (2026-12-17: with the three choices above it, the
  // table's header row was at 1,039 px on a 1440 x 900 screen, out of view); changing the way redraws the table just
  // above the choices
  const s = c.scan, kids = [pasteBox, el('p', { class: 'hint je-wide-row', id: 'je-summary' }, summary(c.file.name, s))];
  kids.push(el('div', { class: 'cx-list je-wide-row', id: 'je-view', 'aria-live': 'polite' }));
  if (s.tables.length) {
    kids.push(pickOne('je-mode', T.jeModeLegend, [['sheets', T.jeModeSheets], ['one', T.jeModeOne], ['cell', T.jeModeCell]], c.mode || 'sheets'));
    kids.push(el('div', { id: 'je-lists', class: 'je-lists je-wide-row' }));
  }
  kids.push(pickOne('je-out', T.jeOutLegend, [['xlsx', T.jeOutXlsx], ['csv', T.jeOutCsv]], c.out || 'xlsx'));
  opts.replaceChildren(...kids);
  listsDraw();
  plan();
}
// the lists of objects, each with a box: a sheet of its own (own-sheets mode); a list under one not ticked is in its cell
function listsDraw() {
  const c = current, box = document.getElementById('je-lists');
  if (!box) return;
  const mode = picked('je-mode', 'sheets');
  box.hidden = mode !== 'sheets';
  if (mode !== 'sheets') return;
  const on = c.chosen || new Set(c.scan.first);
  const shown = c.scan.tables.slice(0, LIMITS.sheets * 2);
  box.replaceChildren(el('p', { class: 'je-legend' }, T.jeListsLegend), ...shown.map((x) => el('label', { class: 'cx-check je-list' },
    el('input', { type: 'checkbox', 'data-path': String(x.id), ...(on.has(x.id) ? { checked: '' } : {}), ...(x.parent !== 0 && !on.has(x.parent) ? { disabled: '' } : {}) }),
    el('span', {}, listItem(x)))));
  if (c.scan.tables.length > shown.length) box.append(el('p', { class: 'hint' }, fmt(T.jeListsMore, { n: num(c.scan.tables.length - shown.length) })));
}
function settings() {
  const c = current, mode = c.scan.tables.length ? picked('je-mode', 'sheets') : 'cell';
  const chosen = [...(c.chosen || new Set(c.scan.first))];
  return { mode, chosen, keys: Object.fromEntries(c.keys || []) };
}
async function plan() {
  const c = current, box = document.getElementById('je-view');
  if (!c || !box) return;
  const ask = asks();
  c.view = null;
  box.replaceChildren(el('p', { class: 'hint' }, T.jeLaying));
  const r = await work({ type: 'plan', settings: settings() }, (pr) => { if (current === c && ask()) busy(said(pr, c.file.name), finished(pr), counted(pr)); });
  if (current !== c || !ask()) return;
  idle();
  if (r.error && r.error.code === 'stopped') { c.stopped = true; box.replaceChildren(el('p', { class: 'cx-err', id: 'je-stopped' }, T.jeStopped)); return; }
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err', id: 'je-plan-err' }, refusal(c.file.name, r.error))); return; }
  c.view = r.view;
  if (c.view.mode === 'sheets') c.oneRows = c.view.oneRows;
  viewDraw();
}
function viewDraw() {
  const c = current, v = c && c.view, box = document.getElementById('je-view');
  if (!v || !box) return;
  const out = picked('je-out', 'xlsx'), kids = [];
  kids.push(el('p', { class: v.account.same ? 'je-said' : 'cx-err', id: 'je-values' }, v.account.same ? accountSaid(v.account) : refusal(c.file.name, { code: 'account', ...v.account })));
  // one sheet with rows repeated: offered only when it fits an Excel sheet (or as CSV)
  const one = document.getElementById('je-mode-one');
  if (one && c.oneRows !== undefined) {
    const over = c.oneRows + 1 > EXCEL.rows;
    one.closest('label').title = over ? fmt(T.jeOneOver, { rows: num(c.oneRows), limit: num(EXCEL.rows) }) : '';
    if (over) kids.push(el('p', { class: 'hint', id: 'je-one-over' }, fmt(T.jeOneOver, { rows: num(c.oneRows), limit: num(EXCEL.rows) })));
  }
  const n = notesOf(c.scan, v, out);
  const xl = out === 'xlsx' ? v.sheets.filter((s) => s.rows + 1 > EXCEL.rows || s.names.length > EXCEL.columns) : [];
  for (const s of xl) n.first.unshift(refusal(c.file.name, s.rows + 1 > EXCEL.rows ? { code: 'rows', sheet: s.name, rows: s.rows, limit: EXCEL.rows } : { code: 'columns', sheet: s.name, limit: EXCEL.columns }));
  // what is left out or changed: above the table; the rest, for reference, under it (the table near the top of the result)
  const top = [...n.first.map((t) => ['je-out', t]), ...n.changed.map((t) => ['je-changed', t])], under = n.info.map((t) => ['je-info', t]);
  if (top.length) kids.push(el('ul', { class: 'je-notes', id: 'je-notes' }, ...top.map(([cls, t]) => el('li', { class: cls }, t))));
  // the sheets, one tab each, and the first rows of the one shown
  if (!v.sheets.some((s) => s.id === c.sheet)) c.sheet = v.sheets[0].id;
  if (v.sheets.length > 1) kids.push(el('div', { class: 'je-tabs', role: 'group', 'aria-label': T.jeTabs }, ...v.sheets.map((s) => el('button', { type: 'button', class: 'btn small je-tab', 'data-sheet': String(s.id), 'aria-pressed': String(s.id === c.sheet) }, fmt(T.jeTab, { sheet: s.name, rows: num(s.rows) })))));
  kids.push(table(v.sheets.find((s) => s.id === c.sheet)));
  kids.push(el('p', { class: 'hint je-wide', id: 'je-wide', hidden: '' }, T.jeWide));
  if (under.length) kids.push(el('ul', { class: 'je-notes', id: top.length ? 'je-notes-more' : 'je-notes' }, ...under.map(([cls, t]) => el('li', { class: cls }, t))));
  // the column carried into the sheets under each sheet that has some
  for (const s of v.sheets) if (s.keyChoices.length) {
    const want = (c.keys && c.keys.get(s.id)) || 'auto';
    const sel = el('select', { 'data-sheet': String(s.id), class: 'je-key' }, el('option', { value: 'auto' }, s.carried && want === 'auto' ? fmt(T.jeKeyAutoIs, { key: s.carried }) : T.jeKeyAuto), el('option', { value: 'none' }, T.jeKeyNone),
      ...s.keyChoices.map((k) => el('option', { value: JSON.stringify([k.key, k.dup]) }, k.name)), ...(s.keyMore ? [el('option', { disabled: '' }, fmt(T.jeKeyMore, { n: num(s.keyMore) }))] : []));
    sel.value = typeof want === 'string' ? want : JSON.stringify(want);
    kids.push(el('label', { class: 'cx-wrap je-wide-row' }, fmt(T.jeKeyLabel, { sheet: s.name }), ' ', sel));
  }
  box.replaceChildren(...kids);
  wideHint();
}
const shownCell = (x) => (x[1] === 'b' ? (x[2] ? 'TRUE' : 'FALSE') : String(x[2]));
function table(s) {
  const cols = Math.min(s.names.length, PREVIEW.columns);
  const cap = tableCap(s, cols);
  const body = s.preview.map((p) => { const r = new Array(cols).fill(''); for (const x of p.cells) if (x[0] < cols) r[x[0]] = shownCell(x); return r; });
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'je-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', { id: 'je-table', class: 'je-table' },
    el('caption', { id: 'je-cap' }, cap),
    el('thead', {}, el('tr', {}, ...s.names.slice(0, cols).map((h) => el('th', { scope: 'col' }, clip(h, CELL).text)))),
    el('tbody', {}, ...body.map((r) => el('tr', {}, ...r.map((x) => el('td', {}, clip(x, CELL).text)))))));
}
function wideHint() { const t = opts.querySelector('#je-view .cx-table'), h = document.getElementById('je-wide'); if (t && h) h.hidden = t.scrollWidth <= t.clientWidth + 1; }
addEventListener('resize', wideHint);
opts.addEventListener('change', (e) => {
  const c = current;
  if (!c || !c.scan) return;
  const t = e.target;
  if (t.name === 'je-mode') { c.mode = t.value; listsDraw(); plan(); }
  else if (t.name === 'je-out') { c.out = t.value; viewDraw(); }
  else if (t.dataset.path) {
    // a list ticked or not: those under one not ticked are in its cell, and their boxes are off
    const on = c.chosen || (c.chosen = new Set(c.scan.first)), id = Number(t.dataset.path);
    c.scan.touched = true; // (the note on lists left by the limit is about the first choice only)
    if (t.checked && on.size + 1 < LIMITS.sheets) on.add(id);
    else if (t.checked) { t.checked = false; setStatus(fmt(T.jeSheetsMost, { limit: num(LIMITS.sheets) })); return; }
    else { const off = new Set([id]); for (const x of c.scan.tables) if (off.has(x.parent)) off.add(x.id); for (const x of off) on.delete(x); }
    listsDraw(); plan();
  } else if (t.classList.contains('je-key')) {
    if (!c.keys) c.keys = new Map();
    c.keys.set(Number(t.dataset.sheet), t.value === 'auto' || t.value === 'none' ? t.value : JSON.parse(t.value));
    plan();
  }
});
opts.addEventListener('click', (e) => {
  const b = e.target.closest('.je-tab');
  if (!b || !current || !current.view) return;
  current.sheet = Number(b.dataset.sheet);
  viewDraw();
  document.querySelector(`.je-tab[data-sheet="${b.dataset.sheet}"]`)?.focus();
});

// ---------- choosing a file ----------
function choose(files) {
  jobs.stop();
  idle();
  // a new file or text: the links of the result before go (they were for another file)
  clearOutput();
  const f = files[0], was = current;
  if (!f) { current = null; draw(); return null; }
  warm();
  const c = { file: f, reading: true };
  // the same file read again (after Stop): the choices made for it stay
  if (was && was.file === f) for (const k of ['mode', 'chosen', 'keys', 'out', 'sheet']) if (was[k] !== undefined) c[k] = was[k];
  current = c; draw();
  c.ready = (async () => {
    const r = await work({ type: 'open', file: f }, (pr) => { if (current === c && c.reading) busy(said(pr, f.name), finished(pr), counted(pr)); });
    if (r.error && r.error.code === 'stopped') { c.error = T.jeStopped; c.stopped = true; }
    else if (r.error) c.error = refusal(f.name, r.error);
    else c.scan = r.scan;
    c.reading = false;
    if (current === c) { idle(); draw(); }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/json,.json,application/jsonl,.jsonl,.ndjson,application/x-ndjson,text/plain,.txt', multiple: false, reorder: false, skipped: T.jeSkipped, onChange: (files) => { setTimeout(() => { if (!current || current.file !== files[0]) choose(files); }); } });

// text pasted a moment ago and not read yet: read now, before Start looks at the chosen file, so Start saves what is in
// the box (2026-12-17: within the 600 ms the text before was saved). Capture: before run() checks that a file is chosen
document.getElementById('run').addEventListener('click', () => { if (timer) usePasted(); }, true);
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.jeNeedFile);
  if (!current || current.stopped || current.file !== files[0]) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  if (!c.view) await plan();
  if (!c.view) throw new UserError(document.getElementById('je-view')?.textContent || T.jeStopped);
  const out = picked('je-out', 'xlsx'), v = c.view;
  if (!v.account.same) throw new UserError(refusal(c.file.name, { code: 'account', ...v.account }));
  const r = await work({ type: 'save', out, about: aboutRows(c.file.name, c.scan, v, out) }, (pr) => { busy(said(pr, c.file.name), finished(pr), counted(pr)); setStatus(said(pr, c.file.name)); });
  idle();
  // stopped while saving: the worker was ended with what it had read, so the next Start reads the file again
  if (r.error && r.error.code === 'stopped') { c.stopped = true; throw new UserError(T.jeSaveStopped); }
  if (r.error) throw new UserError(refusal(c.file.name, r.error) + (out === 'xlsx' && r.error.code === 'rows' ? ' ' + T.jeTryCsv : ''));
  if (out === 'xlsx' && !r.same) throw new UserError(T.jeBackDiffer);
  // the saved name: the engine's (the file's name without .json) with what Windows and macOS refuse in a name taken out
  const name = baseName(r.name) + r.name.slice(r.name.lastIndexOf('.'));
  addDownload(r.blob, name);
  const res = document.getElementById('output'), w = r.written;
  res.append(el('p', { class: 'sl-result', id: 'je-done' }, doneSaid(out, name, r.names.length, w.cells)));
  res.append(el('p', { class: 'hint', id: 'je-done-values' }, accountSaid(r.account)));
  if (out === 'xlsx') res.append(el('p', { class: 'hint', id: 'je-back' }, backSaid(r.sheets.length, r.sheets.reduce((a, s) => a + s.backCells, 0))));
  const n = notesOf(c.scan, v, out);
  for (const x of n.first) note(x);
  for (const x of writtenNotes(w, out)) note(x);
  for (const x of n.changed) note(x);
  if (out === 'csv') note(T.jeCsvSaid);
}));
