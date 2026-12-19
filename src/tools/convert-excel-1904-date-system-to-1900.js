import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError, clearOutput } from '../common.js';
import { workerJobs, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';

// Convert Excel 1904 Date System to 1900. The person picks one .xlsx, .xlsm, .xltx or .xltm workbook; a worker
// (src/xlsx-date-system-worker.js) reads it with src/xlsx-date-system.js and the page says which date system it counts
// in, how many date cells it has, how the first of them read now, with only the setting changed and in the converted
// copy, and what a conversion leaves alone, counted. Convert sends the file to the worker again: either 1,462 days are
// added to each date cell and the workbook is set to the 1900 system (the dates look as they did), or only the setting
// changes (the dates read 4 years and 1 day off from before). The file chosen is never changed. Counted progress and
// Stop are the shared ones (src/heavy.js); every value from the file reaches the page as text (textContent through
// el()), never as HTML.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
const QUIET = 120000;
const CELL = 60, NOTES_SHOWN = 4;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, read, error, stopped, line }
let converting = null;

const jobs = workerJobs(import.meta.resolve('../xlsx-date-system-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read or not converted, in words ----------
const WHY = { empty: 'dsEmpty', encrypted: 'dsEncrypted', xls: 'dsXls', xlsb: 'dsXlsb', ods: 'dsOds', xml2003: 'dsXml2003', html: 'dsHtml', docx: 'dsDocx',
  'no-workbook': 'dsNoWorkbook', 'not-zip': 'dsNotZip', damaged: 'dsDamaged', unreadable: 'dsUnreadable', time: 'dsTime', crashed: 'dsCrashed', engine: 'dsEngine',
  memory: 'dsMemory', zip64: 'dsZip64', utf16: 'dsUtf16', ignored: 'dsIgnored', 'not-1904': 'dsNot1904' };
// a limit of the engine (src/xlsx-date-system.js LIMITS), said with its value: detail 'bytes:N', 'entries:N', 'part:N',
// 'sheet:N', 'cell:N', 'block:N', 'depth:N', 'tag:N', 'attrs:N'
function limitWords(file, detail) {
  const [what, value] = String(detail || '').split(':'), n = Number(value);
  if (what === 'bytes') return fmt(T.dsTooBig, { file, mb: num(n / MB) });
  if (what === 'entries') return fmt(T.dsEntries, { file, limit: num(n) });
  if (what === 'sheet') return fmt(T.dsSheetBig, { file, mib: num(n / MiB) });
  if (what === 'cell') return fmt(T.dsCellBig, { file, mib: num(n / MiB) });
  if (what === 'block') return fmt(T.dsBlockBig, { file, mib: num(n / MiB) });
  if (what === 'depth') return fmt(T.dsDepth, { file, limit: num(n) });
  if (what === 'tag') return fmt(T.dsTag, { file, kib: num(n / 1024) });
  if (what === 'attrs') return fmt(T.dsAttrs, { file, limit: num(n) });
  if (what === 'part') return fmt(T.dsPartBig, { file, mib: num(n / MiB) });
  return fmt(T.dsDamaged, { file });
}
function why(file, e) {
  if (e.code === 'too-big') return limitWords(file, e.detail);
  return fmt(T[WHY[e.code] || 'dsDamaged'], { file, minutes: num(QUIET / 60000) });
}

// ---------- what a conversion leaves alone, counted (the same sentences before and after Convert) ----------
const sheetsWord = (n) => (n === 1 ? T.dsSheetOne : fmt(T.dsSheets, { n: num(n) }));
const placesText = (r) => r.places.map((p) => `${p.sheet}!${p.cell}`).join(', ') + (r.counts.formulaNumbers > r.places.length ? fmt(T.dsMorePlaces, { n: num(r.counts.formulaNumbers - r.places.length) }) : '');
// the charts first (they keep values a conversion does not change), then the cells left, then the rest
function chartLine(r, done) {
  const k = r.counts;
  if (!k.charts) return null;
  if (r.system === 1904 && (!done || done.mode === 'shift')) return fmt(T.dsChartsShift, { n: num(k.charts), axes: num(k.chartsDateAxis) });
  return fmt(T.dsChartsFlag, { n: num(k.charts) });
}
function leftLines(r) {
  const k = r.counts, out = [];
  const say = (key, n, more = {}) => { if (n) out.push(fmt(T[key], { n: num(n), ...more })); };
  if (r.system === 1904) {
    say('dsLeftFormulas', k.formulaNumbers, { places: placesText(r) });
    say('dsLeftGeneral', k.generalNear);
    say('dsLeftNames', k.names);
    say('dsLeftRuleFormulas', k.validationFormulas);
    say('dsLeftRuleNumbers', k.validationOddNumbers);
    say('dsLeftFormats', k.formatRules);
    say('dsLeftFilters', k.filters);
  }
  say('dsLocaleDates', k.localeDates);
  say('dsConditionFormats', k.conditionFormats);
  say('dsLeftLocale', k.localeSplit);
  say('dsLeftTime', k.timeOnly);
  say('dsLeftElapsed', k.elapsed);
  say('dsLeftRange', k.outOfRange);
  say('dsLeftBad', k.badNumbers);
  say('dsLeftUnknown', k.unknownFormat);
  say('dsLeftStyle', k.badStyle);
  say('dsLeftText', k.textDates);
  say('dsLeftIso', k.isoDates);
  say('dsLeftPivots', k.pivotCaches);
  say('dsLeftSparklines', k.sparklineDates);
  say('dsLeftSlicers', k.slicers);
  say('dsLeftLinks', k.externalLinks);
  say('dsLeftConnections', k.connections);
  say('dsLeftQueries', k.queryTables);
  if (r.system === 1900) say('dsOverMax', k.overMax1904);
  if (r.manual) out.push(T.dsManual);
  if (r.macros) out.push(T.dsMacros);
  return out;
}

const cellText = (v) => clip(String(v == null ? '' : v), CELL).text;
function tableOf(id, caption, head, rows, cls = '') {
  return el('div', { class: 'cx-table ds-table ' + cls, role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v, k) => el('td', { 'data-h': head[k] }, cellText(v))))))));
}
// sentences, the first NOTES_SHOWN shown and the rest folded under a line that counts them
function notesBox(id, list) {
  const p = (x) => el('p', { class: 'hint' }, x), more = list.slice(NOTES_SHOWN);
  return el('div', { id }, ...list.slice(0, NOTES_SHOWN).map(p),
    ...(more.length ? [el('details', { class: 'ds-more' }, el('summary', {}, fmt(more.length === 1 ? T.dsMoreOne : T.dsMore, { n: num(more.length) })), ...more.map(p))] : []));
}

// ---------- reading the file chosen ----------
function stepWords(file, p) {
  if (p.what === 'scan' || p.what === 'write') return fmt(p.what === 'scan' ? T.dsReadingSheet : T.dsWriting, { file, sheet: num(p.sheet), sheets: num(p.sheets), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  if (p.what === 'charts') return fmt(T.dsCharts, { file, part: num(p.part), parts: num(p.parts) });
  if (p.what === 'package') return fmt(T.dsPackage, { file });
  return null;
}
async function readBook(c) {
  let result = null;
  const r = await jobs.work({ file: c.file, mode: 'scan' }, { onProgress: (p) => {
    if (current !== c) return;
    if (p.what === 'done') { result = p.result; return; }
    const t = stepWords(c.file.name, p);
    if (t && c.line) c.line.say(t, p.done === 0 || p.done === p.total, p.total ? { done: p.done, total: p.total, step: p.sheet } : null);
  } });
  if (r.error) { if (r.error.code === 'stopped') c.stopped = true; else c.error = why(c.file.name, r.error); return; }
  if (!result || result.error) { c.error = why(c.file.name, (result && result.error) || { code: 'damaged' }); return; }
  c.read = result;
}

// the summary of a file read: its system and dates, the first date cells three ways, the charts, what stays, the choice
function summary(r, file) {
  if (r.ignored) return fmt(T.dsSummaryIgnored, { file });
  const where = { file, n: num(r.counts.dates), sheets: sheetsWord(r.counts.dateSheets) };
  if (!r.counts.dates) return fmt(r.system === 1904 ? T.dsNoDates1904 : T.dsNoDates1900, { file });
  return fmt(r.system === 1904 ? T.dsSummary1904 : T.dsSummary1900, where);
}
function examplesTable(r) {
  if (!r.examples.length) return null;
  const is1904 = r.system === 1904;
  const head = [T.dsColSheet, T.dsColCell, T.dsColStored, T.dsColNow, is1904 ? T.dsColFlip1900 : T.dsColFlip1904, ...(is1904 ? [T.dsColCopy] : [])];
  const rows = r.examples.map((x) => [x.sheet, x.cell, x.value, x.now, x.flip, ...(is1904 ? [x.copy] : [])]);
  return tableOf('ds-excap', fmt(T.dsExCap, { n: num(r.examples.length) }), head, rows, 'ds-examples');
}
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'ds-progress', stopId: 'ds-stop', stopLabel: T.dsStop, stopClass: 'btn small', onStop: () => { if (current === c) jobs.stop(); } });
    c.line.say(fmt(T.dsReading, { file: c.file.name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.stopped) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'ds-error' }, T.dsStopped)); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'ds-error' }, c.error)); return; }
  const r = c.read, kids = [el('p', { class: 'hint ds-summary', id: 'ds-ready' }, summary(r, c.file.name))];
  if (r.ignored) { opts.replaceChildren(el('div', { class: 'ds-view', id: 'ds-view', 'aria-live': 'polite' }, ...kids)); return; }
  const cl = chartLine(r, null);
  if (cl) kids.push(el('p', { class: 'ds-charts', id: 'ds-charts' }, cl));
  const ex = examplesTable(r);
  if (ex) kids.push(ex);
  const left = leftLines(r);
  if (left.length) kids.push(el('p', { class: 'hint ds-left-head' }, T.dsLeftHead), notesBox('ds-left', left));
  const radio = (id, label, on) => el('label', { class: 'cx-check' }, el('input', { id, type: 'radio', name: 'ds-mode', value: id === 'ds-shift' ? 'shift' : 'flag', ...(on ? { checked: '' } : {}) }), el('span', {}, label));
  const choices = r.system === 1904
    ? [radio('ds-shift', T.dsShift, true), radio('ds-flag', T.dsFlag1904, false)]
    : [radio('ds-flag', T.dsFlag1900, true)];
  opts.replaceChildren(
    el('div', { class: 'ds-view', id: 'ds-view', 'aria-live': 'polite' }, ...kids),
    el('fieldset', { class: 'ds-choices' }, el('legend', {}, T.dsChoice), ...choices,
      el('p', { class: 'hint', id: 'ds-which' }, r.system === 1904 ? T.dsWhich1904 : T.dsWhich1900)),
    el('p', { class: 'hint ds-warn', id: 'ds-warn' }, T.dsWarn));
}

async function choose(files) {
  if (converting) { converting.abort(); jobs.stop(); }
  if (current && current.reading) jobs.stop();
  // (a new file, or none: the copy and notes of the one before go — run() clears #output when Convert starts)
  clearOutput();
  if (!files.length) { current = null; draw(); return; }
  const c = { file: files[0], reading: true };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try { await readBook(c); } catch (e) { c.error = fmt(T.dsDamaged, { file: c.file.name }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.dsSkipped, onChange: (files) => choose(files) });

// ---------- converting ----------
const extOf = (name) => { const m = /\.(xlsx|xlsm|xltx|xltm)$/i.exec(name); return m ? `.${m[1].toLowerCase()}` : '.xlsx'; };
const outName = (name, mode, to) => `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-${mode === 'shift' ? '1900-dates' : `${to}-date-setting`}${extOf(name)}`;
// the line that answers «what did it do»
function doneLine(x, out) {
  if (x.mode === 'shift') return fmt(T.dsDoneShift, { out, n: num(x.counts.dates), sheets: sheetsWord(x.counts.dateSheets) });
  return fmt(x.to === 1900 ? T.dsDoneFlag1900 : T.dsDoneFlag1904, { out, n: num(x.counts.dates) });
}
function doneRows(x) {
  const k = x.counts, rows = [];
  if (x.mode === 'shift') {
    rows.push([T.dsDidDates, num(k.dates)]);
    if (k.formulaResults) rows.push([T.dsDidFormulas, num(k.formulaResults)]);
    if (k.viaDouble) rows.push([T.dsDidDouble, num(k.viaDouble)]);
    if (k.validationMoved) rows.push([T.dsDidRules, num(k.validationMoved)]);
  }
  rows.push([T.dsDidSetting, x.to === 1900 ? T.dsTo1900 : T.dsTo1904]);
  if (k.charts) rows.push([T.dsDidCharts, fmt(T.dsOfCharts, { n: num(k.chartsFlagged), all: num(k.charts) })]);
  rows.push([T.dsDidCalc, T.dsDidCalcValue]);
  rows.push([T.dsDidParts, fmt(T.dsParts, { changed: num(x.changed.length), copied: num(x.copied) })]);
  return rows;
}
const mode = () => document.querySelector('input[name="ds-mode"]:checked')?.value || null;

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.file !== files[0]) await choose(files);
  const c = current;
  await c.ready;
  if (c.stopped) throw new UserError(T.dsStopped);
  if (c.error) throw new UserError(c.error);
  if (c.read.ignored) throw new UserError(fmt(T.dsIgnored, { file: c.file.name }));
  const m = mode() || (c.read.system === 1904 ? 'shift' : 'flag'), name = c.file.name;
  const ctrl = (converting = new AbortController()), end = begun();
  // (the same ids as the line of reading, which is gone by now: one counted line and one Stop on the page at a time)
  const line = progressLine({ id: 'ds-progress', stopId: 'ds-stop', stopLabel: T.dsStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('ds-view')?.append(line.box);
  line.say(fmt(T.dsConverting, { file: name }), true);
  let x = null;
  try {
    const r = await jobs.work({ file: c.file, mode: m }, { onProgress: (p) => {
      if (p.what === 'done') { x = p.result; return; }
      const t = stepWords(name, p);
      if (t) line.say(t, p.done === 0 || p.done === p.total, p.total ? { done: p.done, total: p.total, step: p.sheet } : null);
    } });
    if (r.error) throw new UserError(r.error.code === 'stopped' ? T.dsConvertStopped : why(name, r.error));
    if (!x || x.error) throw new UserError(why(name, (x && x.error) || { code: 'damaged' }));
  } finally {
    converting = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  if (current !== c) return; // another file was chosen meanwhile
  const output = document.getElementById('output');
  const out = outName(name, x.mode, x.to);
  output.append(el('p', { class: 'ds-done-line', id: 'ds-done-line' }, doneLine(x, out)));
  const cl = chartLine(x, x);
  if (cl) output.append(el('p', { class: 'ds-charts', id: 'ds-charts-done' }, cl));
  const a = addDownload(x.blob, out);
  a.id = 'ds-download';
  output.append(tableOf('ds-dcap', T.dsDoneCap, [T.dsColWhat, T.dsColCount], doneRows(x), 'ds-done'));
  const said = [...leftLines(x), T.dsRecalc];
  output.append(el('p', { class: 'hint ds-left-head' }, T.dsLeftHead), notesBox('ds-notes', said));
  note(T.dsOriginal);
}));
