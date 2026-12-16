import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, UserError } from '../common.js';
import { workerJobs, progressLine, begun, clip, zipCounted, StopError } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { fieldOf, sizeOf, cellName, csvNames, fillBoxes, fillIndex, BOOK_EXT, DELIMS, FILLS, FILL_CELLS, PREVIEW_ROWS, PREVIEW_COLS, GATHER_CELLS, GATHER_CHARS } from '../xlsx-csv.js';
import { LIMITS as SHEET_LIMITS } from '../sheet-read/xlsx.js';
import { ZIP_LIMITS } from '../sheet-read/zip.js';
import { XML_LIMITS } from '../sheet-read/xml.js';
import { sheetLimit, overLimit } from '../sheet-limits.js';

// XLSX to CSV. The person picks workbooks (.xlsx, .xlsm, .xls); a worker (src/xlsx-csv-worker.js with src/xlsx-csv.js
// and the sheet-read engine) reads every worksheet once and sends back counts and the first rows. The page lists the
// sheets (visible ones ticked, hidden ones not), says what the CSVs will leave out or change, and shows the first lines
// of a chosen sheet as they will be saved. Start sends the files and the choices to a second worker, which reads each
// chosen sheet again and writes its CSV row by row. Both show counted progress and have Stop (src/heavy.js); several
// CSVs are also put in one ZIP. Every value from a file reaches the page as text (textContent through el()), never as
// HTML. Nothing of the workbooks is stored.
const num = (n) => Number(n).toLocaleString('en-US');
// a count with its noun: '1 cell', '2 cells' (tools.mjs xcNoun…: one|many)
const count = (n, key) => { const [one, many] = T['xcNoun' + key[0].toUpperCase() + key.slice(1)].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const QUIET = 120000, CELL = 120;
// set, not measured: files read at once
const MAX_FILES = 100;
// the CSVs of one Start together: at most this many bytes (measured: research/xlsx-to-csv/measure.csv)
const OUT_LIMIT = 640 * 1048576;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, file, scan } | { name, why }], ctrl, stopped, line }
let saving = null;

const url = import.meta.resolve('../xlsx-csv-worker.js');
const readJobs = workerJobs(url, { quiet: QUIET }), saveJobs = workerJobs(url, { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; readJobs.warm(); saveJobs.warm(); preloadZip(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read, in words ----------
const KIND = { ods: 'xcKindOds', numbers: 'xcKindNumbers', xlsb: 'xcKindXlsb', 'xls-biff2-4': 'xcKindOldXls', 'xls-biff5': 'xcKindXls5', 'xls-old': 'xcKindXlsOld', 'xml-spreadsheet-2003': 'xcKindXml2003', html: 'xcKindHtml' };
const WHY = { empty: 'xcEmptyFile', encrypted: 'xcEncrypted', damaged: 'xcDamaged', 'not-a-spreadsheet': 'xcNotBook', memory: 'xcMemory', unreadable: 'xcUnreadable', time: 'xcTime', crashed: 'xcCrashed', engine: 'xcEngine', 'too-many-files': 'xcTooManyFiles' };
async function refusal(f, code, detail) {
  if (code === 'unsupported') return fmt(T.xcUnsupported, { file: f.name, kind: T[KIND[detail]] || detail }) + (detail === 'html' || detail === 'xml-spreadsheet-2003' ? ' ' + T.xcTryXlsToXlsx : '');
  if (overLimit(code, detail)) return fmt(T.xcFileTooBig, { file: f.name, why: limitWords(detail) });
  if (code === 'not-a-spreadsheet' && f.size) {
    // text with commas or tabs saved under a spreadsheet name
    const head = new Uint8Array(await f.slice(0, 4096).arrayBuffer());
    if (head.length && head.every((b) => b >= 9 && b !== 11 && b !== 12 && (b < 14 || b > 31))) return fmt(T.xcText, { file: f.name });
  }
  return fmt(T[WHY[code] || 'xcNotBook'], { file: f.name, minutes: num(QUIET / 60000), limit: num(MAX_FILES) });
}
const mib = (n) => `${num(n / 1048576)} MiB`;
// the engine's reason for a limit (src/sheet-limits.js sheetLimit), in the page's words with the limit's number
function limitWords(detail) {
  const r = sheetLimit(detail, { sheet: SHEET_LIMITS, zip: ZIP_LIMITS, xml: XML_LIMITS });
  return fmt(T['xcLimit' + r.key], { limit: r.unit === 'mib' ? mib(r.limit) : num(r.limit ?? 0), minutes: num(r.minutes ?? 0) });
}

function said(p) {
  const at = fmt(T.xcProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what !== 'rows') return at;
  const where = fmt(T.xcProgressSheet, { sheet: num(p.sheet), sheets: num(p.sheets) });
  return at + where + (p.last ? fmt(T.xcProgressRows, { row: num(Math.min(p.row, p.last)), last: num(p.last) }) : fmt(T.xcProgressRowsOnly, { row: num(p.row) }));
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, MAX_FILES);
  const slots = new Array(n);
  const refuse = async (k, code, detail) => { slots[k] = { name: files[k].name, why: await refusal(files[k], code, detail) }; };
  for (let k = last; k < n; k++) await refuse(k, 'too-many-files');
  let next = 0;
  const got = [];
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await readJobs.work({ kind: 'scan', files: files.slice(next, last), from: next, count: last }, { onProgress: (p) => {
      if (current !== c) return;
      if (p.what === 'read') { if (p.index - 1 === next) { got.push([next, p.scan]); next++; } return; }
      if (c.line) c.line.say(said(p), p.what === 'file' || (p.what === 'rows' && p.last && p.row >= p.last));
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    do { await refuse(next, r.error.code); next++; } while (r.error.code === 'engine' && next < last);
  }
  for (const [k, scan] of got) {
    if (scan.error) await refuse(k, scan.error, scan.detail);
    else slots[k] = { name: files[k].name, file: files[k], scan };
  }
  c.docs = slots.filter(Boolean);
}

// ---------- the choices ----------
const value = (id, d) => { const x = document.getElementById(id); return x ? x.value : d; };
const settings = () => ({ mode: value('xc-mode', 'stored'), delim: value('xc-delim', 'comma'), bom: value('xc-bom', 'bom') === 'bom', hidden: value('xc-hidden', 'keep'), fill: value('xc-fill', 'top') });
const boxId = (d, s) => `xc-s-${d}-${s}`;
// the chosen sheets, in file and sheet order: [{ d, doc, sheet }]
function chosen(c) {
  const out = [];
  c.docs.forEach((doc, d) => { if (doc.scan) doc.scan.sheets.forEach((sheet, s) => { const b = document.getElementById(boxId(d, s)); if (b && b.checked) out.push({ d, doc, sheet }); }); });
  return out;
}
const several = (c) => c.docs.filter((d) => d.scan).length > 1;
const where = (c, doc, sheet) => (several(c) ? fmt(T.xcWhereFile, { file: doc.name, sheet: sheet.name }) : fmt(T.xcWhere, { sheet: sheet.name }));

// What is said about the chosen sheets: first what the CSVs leave out or change, then what is good to know. filledText
// (after saving): the sheets' filled cells whose text starts like a formula, said in the same line as the sheet's own
// such cells (2026-12-16: two lines ended with the same warning)
function notesFor(c, s, list, filledText = null) {
  s = { ...s, fill: s.fill || 'top' }; // (no choice given: the default, as before the choice)
  const first = [], rest = [], picked = new Set(list.map((y) => y.sheet));
  for (const d of c.docs) if (!d.scan) first.push(fmt(T.xcLeftOut, { why: d.why }));
  for (const doc of c.docs) {
    if (!doc.scan) continue;
    const sc = doc.scan, file = { file: doc.name };
    for (const sheet of sc.sheets) {
      const w = where(c, doc, sheet);
      if (sheet.kind !== 'worksheet') rest.push(fmt(T.xcNotWorksheet, { where: w, kind: T['xcSheetKind_' + sheet.kind] || T.xcSheetKind_other }));
      else if (sheet.error) first.push(fmt(T.xcSheetError, { where: w, why: overLimit(sheet.error.error, sheet.error.detail) ? limitWords(sheet.error.detail) : T.xcSheetDamaged }));
    }
    const hiddenOff = sc.sheets.filter((x) => x.kind === 'worksheet' && !x.error && x.state !== 'visible' && !picked.has(x));
    if (hiddenOff.length) rest.push(fmt(T.xcHiddenSheets, { ...file, list: hiddenOff.map((x) => `“${x.name}” (${x.state === 'veryHidden' ? T.xcVeryHidden : T.xcHidden})`).join(', ') }));
    if (sc.date1904) rest.push(fmt(T.xc1904, file));
    for (const x of sc.notes) {
      if (x.code === 'macros') rest.push(fmt(T.xcMacros, file));
      else if (x.code === 'external-links') rest.push(fmt(T.xcExternal, { ...file, n: count(x.detail, 'link') }));
      else if (x.code === 'data-connections') rest.push(fmt(T.xcConnections, { ...file, n: count(x.detail, 'connection') }));
      else if (x.code === 'text-cut') first.push(fmt(T.xcTextCut, { ...file, n: count(x.detail, 'text') }));
      else if (x.code === 'content-type') rest.push(fmt(T.xcContentType, file));
    }
  }
  for (const { doc, sheet } of list) {
    const k = sheet.counts, w = where(c, doc, sheet), leave = s.hidden === 'leave';
    const z = leave ? k.vis : k.all, zw = leave ? k.shownVis : k.shownAll;
    const say = (key, n, noun, to = first) => { if (n) to.push(fmt(T[key], { where: w, n: count(n, noun) })); };
    if (!k.rows) { rest.push(fmt(T.xcEmpty, { where: w })); continue; }
    say('xcNoValue', k.noValue, 'cell');
    if (s.mode === 'stored') { say('xcNotDate', z.notDate, 'cell'); say('xcSubSecond', z.subSecond, 'cell'); }
    else say('xcApprox', zw.approx, 'cell');
    const ft = s.mode === 'stored' ? z.formulaText : zw.formulaText, copies = (filledText && filledText.get(sheet)) || 0;
    if (ft && copies) first.push(fmt(T.xcFormulaTextFilled, { where: w, n: count(ft, 'cell'), m: count(copies, 'cell') }));
    else if (copies) first.push(fmt(T.xcFilledFormulaText, { where: w, n: count(copies, 'cell') }));
    else say('xcFormulaText', ft, 'cell');
    // (with merged ranges filled, the CSV may reach further rows and columns, and the hidden ones among them)
    const fk = s.fill !== 'top' && k.fill && k.fill[s.fill], hr = fk ? fk.hiddenRows : k.hiddenRows, hc = fk ? fk.hiddenCols : k.hiddenCols;
    if (hr) (leave ? first : rest).push(fmt(leave ? T.xcHiddenRowsOut : T.xcHiddenRowsIn, { where: w, n: count(hr, 'row') }));
    if (hc) (leave ? first : rest).push(fmt(leave ? T.xcHiddenColsOut : T.xcHiddenColsIn, { where: w, n: count(hc, 'column') }));
    say(s.fill === 'top' ? 'xcMerges' : 'xcMergesFill_' + s.fill, k.merges, 'range', rest);
    if (fillOver(sheet, s)) first.push(fillSaid(w, sheet, s));
    say('xcBadRefs', k.badRefs, 'cell');
    if (k.textCut) first.push(fmt(T.xcCellsCut, { where: w, n: count(k.textCut, 'cell'), limit: num(SHEET_LIMITS.text) }));
    // (2026-12-10: said as cells or rows; each kind the reader counted, with its limit)
    if (k.outsideRows) first.push(fmt(T.xcOutsideRows, { where: w, n: count(k.outsideRows, 'row'), rows: num(SHEET_LIMITS.rows) }));
    if (k.badRowNumbers) first.push(fmt(T.xcBadRowNumbers, { where: w, n: count(k.badRowNumbers, 'row') }));
    if (k.outsideRowCells) first.push(fmt(T.xcOutsideRows, { where: w, n: count(k.outsideRowCells, 'cell'), rows: num(SHEET_LIMITS.rows) }));
    if (k.outsideCols) first.push(fmt(T.xcOutsideCols, { where: w, n: count(k.outsideCols, 'cell'), cols: num(SHEET_LIMITS.cols) }));
    say('xcBadNumbers', k.badNumbers, 'cell', rest);
    say('xcOutOfOrder', k.outOfOrder, 'row', rest);
    if (gatherOver(sheet)) first.push(gatherSaid(w, sheet));
    say('xcErrors', z.errors, 'cell', rest);
    say(s.mode === 'stored' ? 'xcDifferStored' : 'xcDifferShown', z.differ, 'cell', rest);
    say('xcFormulas', z.formulas, 'cell', rest);
    const stated = endOf(sheet.dims);
    if (stated && (stated.row > k.rows || stated.col > k.cols)) rest.push(fmt(T.xcTrimmed, { where: w, end: cellName(k.rows, k.cols), dims: sheet.dims }));
  }
  return { first, rest };
}

// the last cell of a stated range ('A1:H120' -> { row: 120, col: 8 }), null when none
function endOf(dims) {
  const m = /([A-Za-z]{1,3})\$?([0-9]+)\s*$/.exec(String(dims || '').replace(/\$/g, ''));
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
  return { row: Number(m[2]), col };
}

// a sheet whose rows the file lists out of order is gathered in memory: over the cells or characters it may hold, it is
// not saved (said before saving, and Start says it while it is ticked)
const gatherOver = (sheet) => !!sheet.counts.outOfOrder && (sheet.counts.all.cells > GATHER_CELLS || sheet.counts.chars > GATHER_CHARS);
// filling merged ranges: at most FILL_CELLS cells in one sheet (src/xlsx-csv.js), said before saving like the above
const fillOver = (sheet, s) => !!s.fill && s.fill !== 'top' && !!sheet.counts.fill && !!sheet.counts.fill[s.fill] && sheet.counts.fill[s.fill].cells > FILL_CELLS;
const fillSaid = (w, sheet, s) => fmt(T.xcFillOver, { where: w, n: count(sheet.counts.fill[s.fill].cells, 'cell'), limit: num(FILL_CELLS) });
const gatherSaid = (w, sheet) => fmt(T.xcGatherOver, { where: w, n: count(sheet.counts.all.cells, 'cell'), chars: num(sheet.counts.chars), limit: num(GATHER_CELLS), limitChars: num(GATHER_CHARS) });

// the line before saving: how many sheets, CSV files and lines
function chosenLine(c, s, list) {
  if (!list.length) return T.xcNoneChosen;
  const lines = list.reduce((a, x) => a + sizeOf(x.sheet, s.hidden, s.fill).rows, 0);
  return fmt(T.xcChosen, { sheets: count(list.length, 'sheet'), lines: count(lines, 'line'), how: howLine(s) });
}
const howLine = (s) => fmt(T.xcHow, { delim: T['xcDelimName_' + s.delim], bom: s.bom ? T.xcWithBom : T.xcWithoutBom, values: s.mode === 'stored' ? T.xcValuesStored : T.xcValuesShown }) + (s.fill !== 'top' ? T['xcHowFill_' + s.fill] : '');

function sheetLine(sheet, s) {
  if (sheet.kind !== 'worksheet') return fmt(T.xcSheetNot, { name: sheet.name, kind: T['xcSheetKind_' + sheet.kind] || T.xcSheetKind_other });
  if (sheet.error) return fmt(T.xcSheetNotRead, { name: sheet.name });
  const z = sizeOf(sheet, s.hidden, s.fill);
  const state = sheet.state === 'hidden' ? ` (${T.xcHidden})` : sheet.state === 'veryHidden' ? ` (${T.xcVeryHidden})` : '';
  return z.rows ? fmt(T.xcSheetSize, { name: sheet.name, rows: count(z.rows, 'row'), cols: count(z.cols, 'column') }) + state : fmt(T.xcSheetEmpty, { name: sheet.name }) + state;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'xc-progress', stopId: 'xc-stop', stopLabel: T.xcStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); readJobs.stop(); } } });
    c.line.say(fmt(T.xcProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.xcReading, { files: count(c.files.length, 'file') })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const select = (id, label, choices) => el('label', { class: 'cx-wrap' }, label, ' ', el('select', { id }, ...choices.map(([v, t]) => el('option', { value: v }, t))));
  const sets = [];
  c.docs.forEach((doc, d) => {
    if (!doc.scan) return;
    const rows = doc.scan.sheets.map((sheet, s) => {
      const ok = sheet.kind === 'worksheet' && !sheet.error;
      const text = el('span', { id: boxId(d, s) + '-t' }, sheetLine(sheet, settings()));
      return ok ? el('label', { class: 'cx-check' }, el('input', { type: 'checkbox', id: boxId(d, s), ...(sheet.state === 'visible' ? { checked: '' } : {}) }), ' ', text) : el('p', { class: 'hint' }, text);
    });
    sets.push(el('fieldset', { class: 'xc-sheets' }, el('legend', {}, fmt(T.xcSheetsOf, { file: doc.name })), ...rows));
  });
  opts.replaceChildren(
    select('xc-mode', T.xcModeLabel, [['stored', T.xcModeStored], ['shown', T.xcModeShown]]),
    select('xc-delim', T.xcDelimLabel, Object.keys(DELIMS).map((k) => [k, T['xcDelim_' + k]])),
    select('xc-bom', T.xcBomLabel, [['bom', T.xcBom], ['plain', T.xcNoBom]]),
    select('xc-hidden', T.xcHiddenLabel, [['keep', T.xcHiddenKeep], ['leave', T.xcHiddenLeave]]),
    select('xc-fill', T.xcFillLabel, FILLS.map((k) => [k, T['xcFill_' + k]])),
    ...sets,
    el('div', { class: 'cx-list', id: 'xc-list', 'aria-live': 'polite' }));
  list();
}

// the preview: the first lines of one chosen sheet as they will be saved, field by field (the rows kept by the reader:
// the first rows of the sheet; a row without values is an empty line, numbered so a gap shows)
function table(doc, sheet, s) {
  const hid = new Uint8Array(PREVIEW_COLS);
  if (s.hidden === 'leave') for (const [a, b] of sheet.hiddenCols || []) for (let j = Math.max(0, a); j <= Math.min(PREVIEW_COLS - 1, b); j++) hid[j] = 1;
  const leave = s.hidden === 'leave', hiddenCol = (j) => hid[j] === 1;
  const { rows: lines, cols, lastRow, lastCol } = sizeOf(sheet, s.hidden, s.fill);
  const byRow = new Map(sheet.preview.map((r) => [r.row, r]));
  const kept = sheet.preview.length ? sheet.preview[sheet.preview.length - 1].row : 0;
  // merged ranges filled as the CSV will be (the same src/xlsx-csv.js fillIndex, over the rows the reader kept): rows
  // after the last one kept are drawn only when it is the sheet's last row in the file (then the rows after it are
  // rows a range fills, which the file does not have)
  const shown = Math.min(lastCol, PREVIEW_COLS);
  const plan = s.fill !== 'top' && !fillOver(sheet, s) ? fillBoxes(sheet.merges, s.fill, sheet.counts.rows, sheet.counts.cols).boxes.filter((b) => b.c1 < shown) : [];
  const filling = plan.length ? fillIndex(plan, shown) : null;
  const end = filling && kept === sheet.lastRow ? lastRow : Math.min(lastRow, kept);
  const drawn = [];
  for (let r = 1; r <= end && drawn.length < PREVIEW_ROWS; r++) {
    const x = byRow.get(r);
    if (filling) filling.row(r - 1, x ? x.cells : null);
    if (leave && x && x.hidden) continue;
    const fields = [];
    for (let j = 0; j < shown; j++) {
      if (hiddenCol(j)) continue;
      const own = x && x.cells[j] && !(x.cells[j].t === 's' && x.cells[j].v === '') ? x.cells[j] : null;
      const c = own || (filling && filling.at(j)) || (x && x.cells[j]) || null;
      fields.push(c ? fieldOf(c, s.mode, doc.scan.date1904, null) : '');
    }
    drawn.push([r, fields]);
  }
  const width = Math.max(0, ...drawn.map(([, f]) => f.length));
  const cap = fmt(lines > drawn.length || cols > width ? T.xcCaptionSome : T.xcCaptionAll, { lines: num(drawn.length), all: count(lines, 'line'), fields: num(width), cols: count(cols, 'field'), sheet: sheet.name });
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'xc-cap', tabindex: '0', 'data-result-preview': 'table', id: 'xc-table' },
    el('table', {}, el('caption', { id: 'xc-cap' }, cap),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.xcRowHead), ...Array.from({ length: width }, (_, j) => el('th', { scope: 'col' }, fmt(T.xcFieldHead, { n: num(j + 1) }))))),
      el('tbody', {}, ...drawn.map(([r, f]) => el('tr', {}, el('th', { scope: 'row' }, num(r)), ...f.map((v) => el('td', {}, clip(v, CELL).text)))))));
}

function list() {
  const c = current, s = settings(), box = document.getElementById('xc-list');
  if (!c || !box) return;
  c.docs.forEach((doc, d) => { if (doc.scan) doc.scan.sheets.forEach((sheet, i) => { const t = document.getElementById(boxId(d, i) + '-t'); if (t) t.textContent = sheetLine(sheet, s); }); });
  const picked = chosen(c), kids = [];
  const { first, rest } = notesFor(c, s, picked);
  if (first.length) kids.push(el('div', { id: 'xc-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: picked.length ? 'hint' : 'cx-err', id: 'xc-chosen' }, chosenLine(c, s, picked)));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (s.mode === 'shown') kids.push(el('p', { class: 'hint' }, T.xcShownSaid));
  const withRows = picked.filter((x) => x.sheet.counts.rows);
  if (withRows.length) {
    const prev = document.getElementById('xc-pv');
    const keep = prev ? prev.value : '';
    const opt = (x) => el('option', { value: `${x.d}:${x.sheet.index}`, title: x.sheet.name }, x.sheet.name);
    const docs = [...new Set(withRows.map((x) => x.d))];
    const pick = el('select', { id: 'xc-pv' }, ...(docs.length > 1 ? docs.map((d) => el('optgroup', { label: c.docs[d].name }, ...withRows.filter((x) => x.d === d).map(opt))) : withRows.map(opt)));
    if (withRows.some((x) => `${x.d}:${x.sheet.index}` === keep)) pick.value = keep;
    const one = withRows.find((x) => `${x.d}:${x.sheet.index}` === pick.value) || withRows[0];
    if (withRows.length > 1) { kids.push(el('label', { class: 'cx-wrap' }, T.xcPreviewLabel, ' ', pick)); new ResizeObserver(() => fit(pick)).observe(pick); }
    kids.push(table(one.doc, one.sheet, s));
    if (one.sheet.counts.merges) kids.push(el('p', { class: 'hint', id: 'xc-pv-merges' }, s.fill === 'top' ? T.xcPreviewMerges : T.xcPreviewFilled));
    kids.push(el('p', { class: 'hint', id: 'xc-scroll', hidden: '' }, T.xcScroll));
  }
  box.replaceChildren(...kids);
  scrollHint();
}
// a closed select shows its option on one line: a sheet name wider than the box (31 wide letters on a phone) is
// shortened in the middle to fit, measured as drawn; the whole name is the option's title and is in the table's caption
function fit(pick) {
  const room = pick.clientWidth - 40;
  if (room <= 0) return;
  const ctx = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(pick);
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  for (const o of pick.options) {
    const full = o.title;
    let t = full;
    for (let keep = full.length - 1; ctx.measureText(t).width > room && keep > 2; keep--) t = `${full.slice(0, Math.ceil(keep / 2))}…${full.slice(full.length - Math.floor(keep / 2))}`;
    if (o.text !== t) o.text = t;
  }
}
function scrollHint() {
  const hint = document.getElementById('xc-scroll'), t = document.getElementById('xc-table');
  if (hint && t) hint.hidden = !(t.scrollWidth > t.clientWidth + 1);
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^xc-/.test(e.target.id)) list(); });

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
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.xcStopped); }
      const usable = c.docs.some((d) => d.scan && d.scan.sheets.some((x) => x.kind === 'worksheet' && !x.error));
      if (!usable) c.error = c.docs.flatMap((d) => (d.scan ? d.scan.sheets.filter((x) => x.kind === 'worksheet' || x.error).map((x) => fmt(T.xcSheetError, { where: fmt(T.xcWhereFile, { file: d.name, sheet: x.name }), why: x.error ? (overLimit(x.error.error, x.error.detail) ? limitWords(x.error.detail) : T.xcSheetDamaged) : T.xcNoWorksheet })) : [d.why]));
      if (!usable && !c.error.length) c.error = c.docs.map((d) => fmt(T.xcNoWorksheets, { file: d.name }));
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.xcNotBook, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel,.xlsx,.xlsm,.xls';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.xcSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const s = settings(), picked = chosen(c);
  if (!picked.length) throw new UserError(T.xcNoneChosen);
  const over = picked.filter((x) => gatherOver(x.sheet));
  if (over.length) throw new UserError(over.map((x) => gatherSaid(where(c, x.doc, x.sheet), x.sheet)).join(' '));
  const overFill = picked.filter((x) => fillOver(x.sheet, s));
  if (overFill.length) throw new UserError(overFill.map((x) => fillSaid(where(c, x.doc, x.sheet), x.sheet, s)).join(' '));
  // the names: <workbook>-<sheet>.csv, made safe for file names and different from each other
  const { names, renamed } = csvNames(picked.map((x) => [x.doc.name, x.sheet.name]));
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'xc-progress', stopId: 'xc-stop', stopLabel: T.xcStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); saveJobs.stop(); } });
  document.getElementById('xc-list')?.append(line.box);
  const made = [];
  let failed = null;
  try {
    const byDoc = new Map();
    picked.forEach((x, i) => { if (!byDoc.has(x.d)) byDoc.set(x.d, []); byDoc.get(x.d).push({ ...x, out: names[i], renamed: renamed[i] }); });
    let left = OUT_LIMIT, fi = 0;
    for (const group of byDoc.values()) {
      fi++;
      const doc = group[0].doc;
      line.say(fmt(T.xcSaving, { i: num(fi), n: num(byDoc.size), file: doc.name }), true);
      const r = await saveJobs.work({ kind: 'save', file: doc.file, mode: s.mode, delim: DELIMS[s.delim], bom: s.bom, hidden: s.hidden, fill: s.fill, limit: left,
        sheets: group.map((x) => ({ index: x.sheet.index, scan: { name: x.sheet.name, counts: x.sheet.counts, merges: x.sheet.merges, lastRow: x.sheet.lastRow } })) },
      { onProgress: (p) => { if (p.what === 'save') line.say(fmt(T.xcSaving, { i: num(fi), n: num(byDoc.size), file: doc.name }) + fmt(T.xcProgressSheet, { sheet: num(p.sheet), sheets: num(p.sheets) }) + (p.last ? fmt(T.xcProgressRows, { row: num(Math.min(p.row, p.last)), last: num(p.last) }) : ''), p.row === 0 || p.row >= p.last); } });
      if (r.error) { failed = { ...r.error, doc }; break; }
      r.csv.forEach((x, k) => { made.push({ ...group[k], ...x }); left -= x.bytes; });
    }
    if (failed) {
      if (failed.code === 'stopped') throw new UserError(T.xcSaveStopped);
      if (failed.code === 'changed') throw new UserError(T.xcChanged);
      if (failed.code === 'too-big') throw new UserError(fmt(T.xcOutTooBig, { mib: num(OUT_LIMIT / 1048576) }));
      if (failed.code === 'out-of-order') throw new UserError(fmt(T.xcGatherOverSave, { file: failed.doc.name, limit: num(GATHER_CELLS), limitChars: num(GATHER_CHARS) }));
      if (failed.code === 'read') throw new UserError(fmt(T.xcSaveRead, { file: failed.doc.name }));
      if (failed.code === 'fill-over') throw new UserError(fmt(T.xcFillOverSave, { file: failed.doc.name, limit: num(failed.limit || FILL_CELLS) }));
      throw new UserError(fmt(T[WHY[failed.code] || 'xcCrashed'], { file: failed.doc.name, minutes: num(QUIET / 60000) }));
    }
    let zip = null;
    if (made.length > 1) {
      const zipName = `${fileStem(picked.length && byDoc.size === 1 ? picked[0].doc.name : 'workbooks', { ext: BOOK_EXT, fallback: 'workbook' })}-csv.zip`;
      try {
        const z = await zipCounted(zipBlob, made.map((m) => ({ name: m.out, blob: m.blob })), { signal: ctrl.signal, onProgress: (done, total) => line.say(fmt(T.xcZipping, { done: num(done), total: num(total) }), done === 0 || done === total) });
        if (z) zip = { blob: z, name: zipName };
        else note(T.zipTooBig);
      } catch (e) {
        if (e instanceof StopError) throw new UserError(T.xcSaveStopped);
        console.warn(e); note(T.zipFailed);
      }
    }
    if (zip) addDownload(zip.blob, zip.name, T.downloadAll, true);
    for (const m of made) {
      const a = addDownload(m.blob, m.out);
      a.parentElement.append(el('p', { class: 'sl-result' }, m.rows ? fmt(T.xcDone, { out: m.out, sheet: m.sheet.name, lines: count(m.rows, 'line'), fields: count(m.cols, 'field') }) : fmt(T.xcDoneEmpty, { out: m.out, sheet: m.sheet.name })));
    }
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const { first, rest } = notesFor(c, s, picked, new Map(made.map((m) => [m.sheet, m.filledFormulaText || 0])));
  for (const x of first) note(x);
  for (const m of made) if (m.mergedLeft) note(fmt(T.xcMergedLeft, { where: where(c, m.doc, m.sheet), n: count(m.mergedLeft, 'value') }));
  // with merged ranges filled: the cells filled and those that kept a value of their own (the copies of formula-like
  // text: in the sheet's line about such text, above)
  for (const m of made) {
    const w = where(c, m.doc, m.sheet);
    if (m.filled) note(fmt(T.xcFilled, { where: w, n: count(m.filled, 'cell') }));
    if (m.kept) note(fmt(T.xcFillKept, { where: w, n: count(m.kept, 'cell') }));
  }
  // a sheet whose name could not be used as it is in its file's name (characters file names refuse, or the same name twice)
  const moved = made.filter((m) => m.renamed);
  if (moved.length) note(fmt(T.xcRenamed, { list: moved.map((m) => `“${m.sheet.name}” → ${m.out}`).join(', ') }));
  note(fmt(T.xcSavedHow, { how: howLine(s) }));
  if (s.mode === 'shown') note(T.xcShownSaid);
  for (const x of rest) note(x);
}));
