import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, newCounts, ruleChars } from '../xlsx-validation.js';
import { TYPE, cellsOf, ruleOf, broken, stateLines, SAY, noteLines, overLine, overCharsLine, readWhole, LOOKED, NOT_LOOKED, shown, csvBlob, tsvText, xlsxBlob } from '../xlsx-validation-sheet.js';

// List Data Validation Rules in Excel. The person picks one or more workbooks; a worker (src/xlsx-validation-worker.js,
// with src/xlsx-validation.js) reads them one after another and sends the rules it finds as it goes, then the items of
// each drop-down list once the file is read. The page shows, for each file, how many rules it holds and of which type,
// how many are broken, and a table of the first rules (sheet, range, type, the condition in words, where a list takes
// its items from, the items, the problem and notes), with a switch to show the broken ones only. Copy table puts the
// whole list on the clipboard as tab-separated text; Save list writes it as .xlsx (Rules, Items and Notes sheets) or
// CSV. The worker, the progress line, Stop and the cut cells are the shared ones (src/heavy.js). Everything from a file
// reaches the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
// SHOW: rules of a file on the screen; CELL: characters of a cell on the screen; FILES: files in one round; QUIET: the
// worker may send no progress for this long; COPY: characters Copy table puts on the clipboard at once (set, not
// measured: a longer list is saved instead)
const SHOW = 200, CELL = 160, FILES = 500, COPY = 5000000;
const QUIET = 120000;
// the columns of the table on the screen, made from the 15 of the list (Copy table and the saved list have them all):
// Sheet, Range, Rule (type and condition in one), Problem (only in a file with a broken rule), Items, Source, Item
// count, Notes. On a narrow screen each rule is a block of labelled lines (src/style.css .dv-table), so the sheet, the
// range and the items or the problem show without scrolling sideways.
const COLS = (bad) => [['Sheet', (c) => c[0]], ['Range', (c) => c[1]], ['Rule', (c, r) => ruleOf(r)], ...(bad ? [['Problem', (c) => c[7]]] : []),
  ['Items', (c) => c[5]], ['Source', (c) => c[4]], ['Item count', (c) => c[6]], ['Notes', (c) => c[14]]];
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read, rows, stopped } | { name, code, why }], ctrl, stopped, line, onlyBad }
let saving = null;

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../xlsx-validation-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'dvEmpty', 'too-big': 'dvTooBig', encrypted: 'dvEncrypted', 'zip-encrypted': 'dvEncrypted', xls: 'dvXls', xlsb: 'dvXlsb', ods: 'dvOds', xml2003: 'dvXml2003', html: 'dvHtml',
  docx: 'dvDocx', 'no-workbook': 'dvNoWorkbook', 'not-zip': 'dvNotZip', damaged: 'dvDamaged', entries: 'dvEntries', 'sheet-big': 'dvSheetBig', 'part-big': 'dvPartBig', sheets: 'dvSheets', strings: 'dvStrings', cells: 'dvCells', gts: 'dvGts', tag: 'dvTag',
  unpacked: 'dvUnpacked', unreadable: 'dvUnreadable', time: 'dvTime', crashed: 'dvCrashed', engine: 'dvEngine', 'too-many-files': 'dvTooManyFiles', stopped: 'dvNotReadStop' };
const why = (name, e) => fmt(T[WHY[e.code] || 'dvDamaged'], { file: name, mb: num((e.limit || 0) / MB), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), chars: num(e.chars || 0), minutes: num(QUIET / 60000) });

// what the progress line says: the file (counted), the part of it and the bytes read
function said(p) {
  const at = fmt(T.dvProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'part' && p.parts) return at + fmt(T.dvProgressPart, { part: num(Math.max(1, p.part)), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  return at;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, FILES);
  const slots = new Array(n);
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  for (let k = last; k < n; k++) refuse(k, { code: 'too-many-files', limit: FILES });
  let next = 0, kept = 0, keptChars = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ files: files.slice(next, last), from: next, count: last, rowsLeft: LIMITS.rows - kept, charsLeft: LIMITS.chars - keptChars }, { onProgress: (p) => {
      if (current !== c) return;
      const k = p.index - 1;
      if (p.what === 'file') { slots[k] = { name: files[k].name, rows: [], reading: true }; }
      else if (p.what === 'rows') { const s = slots[k]; if (s) { for (const x of p.rows) { s.rows.push(x); keptChars += ruleChars(x); } kept += p.rows.length; } }
      else if (p.what === 'read') {
        const s = slots[k] || { name: files[k].name, rows: [] };
        if (!p.read || p.read.error) refuse(k, (p.read && p.read.error) || { code: 'damaged' });
        else { slots[k] = { name: s.name, rows: s.rows, read: p.read }; keptChars += p.read.itemChars || 0; }
        if (k === next) next++;
        return;
      }
      if (c.line && p.what !== 'rows') c.line.say(said(p), p.what === 'file' || (p.what === 'part' && p.done === p.total));
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  // Stop: the file being read keeps the rules found before it (stopped — partial), without the items of its lists;
  // the files after it are named
  for (let k = 0; k < last; k++) {
    const s = slots[k];
    if (s && s.reading) slots[k] = { name: s.name, rows: s.rows, stopped: true, read: { format: '', sheets: [], sources: null, counts: { ...newCounts(), rules: s.rows.length }, partial: true } };
    else if (!s) refuse(k, { code: 'stopped' });
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('dv-out')?.value || 'xlsx',
  bom: document.getElementById('dv-bom') ? document.getElementById('dv-bom').checked : true,
});

const sourceOf = (d, r) => (r.src !== null && r.src !== undefined && d.read && d.read.sources ? d.read.sources[r.src] : null);
function cellText(v) { return clip(shown(v), CELL).text; }
// a rule on the screen: the columns of COLS; a hidden sheet's name says so
function screenCells(d, r, cols) {
  const all = cellsOf(r, sourceOf(d, r));
  if (r.state === 'hidden' || r.state === 'veryHidden') all[0] = fmt(r.state === 'hidden' ? T.dvHiddenSheet : T.dvVeryHiddenSheet, { name: all[0] });
  return cols.map(([, f]) => f(all, r));
}
// a Rule this short is kept on one line on a wide screen (style.css .dv-line): about 16em, the width of
// "Decimal between =D2 and =F2". 2026-12-17: wrapped as "Text length greater / than 0", a 1440 px screen showed 7 rules
// in the box instead of 11, while an empty Notes column took about 390 px
const RULE_LINE = 34;
function tableOf(id, caption, d, rows, bad) {
  const cols = COLS(bad);
  return el('div', { class: 'cx-table dv-table' + (bad ? ' dv-has-bad' : ''), role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...cols.map(([h]) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', broken(r, sourceOf(d, r)) ? { class: 'dv-bad' } : {}, ...screenCells(d, r, cols).map((v, i) => el('td', { 'data-h': cols[i][0], ...(v === '' ? { class: 'dv-blank' } : cols[i][0] === 'Rule' && cellText(v).length <= RULE_LINE ? { class: 'dv-line' } : {}) }, cellText(v))))))));
}

// a read file's sentences about what it did not keep or read, in the order the section shows them: the rules past the
// rows and the characters kept, then the reader's notes (src/xlsx-validation-sheet.js noteLines), those that leave
// something out first (tests/hostile-seeds runs these)
const noteTexts = (r) => [overLine(r), overCharsLine(r), ...noteLines(r).sort((a, b) => b.lead - a.lead).map((x) => x.text)].filter(Boolean);
// the summary line of a file: the rules found, and how many of each type among those listed
function summary(d) {
  const r = d.read, by = {};
  for (const x of d.rows) by[x.type] = (by[x.type] || 0) + 1;
  const kinds = Object.keys(TYPE).filter((k) => by[k]).map((k) => `${TYPE[k]} ${num(by[k])}`).join(', ');
  const head = SAY.found(r.counts.rules);
  return kinds ? head + ' ' + fmt(d.rows.length === r.counts.rules ? T.dvKinds : T.dvKindsListed, { kinds }) : head;
}
function fileSection(d, k, onlyBad) {
  const sec = el('section', { class: 'dv-file', 'data-file': String(k + 1) }, el('h2', { class: 'dv-name' }, d.name));
  if (!d.read) { sec.append(el('p', { class: 'cx-err dv-refused' }, d.why)); return sec; }
  const r = d.read;
  const whole = readWhole(d);
  if (d.stopped) sec.append(el('p', { class: 'cx-err dv-stopped' }, fmt(T.dvStoppedPartial, { n: num(d.rows.length) })));
  if (!r.counts.rules) sec.append(el('p', { class: 'hint dv-summary dv-none' }, whole ? T.dvNone : T.dvNoneUnsure));
  else {
    sec.append(el('p', { class: 'hint dv-summary' }, summary(d)));
    const bad = d.rows.filter((x) => broken(x, sourceOf(d, x)));
    for (const [cls, text] of stateLines(d)) sec.append(el('p', { class: cls }, text));
    if (!whole && !d.stopped) sec.append(el('p', { class: 'cx-err dv-unsure' }, T.dvNotWhole));
    const list = onlyBad ? bad : d.rows;
    if (list.length) {
      const cap = SAY.cap(Math.min(SHOW, list.length), list.length, onlyBad);
      sec.append(tableOf(`dv-cap-${k}`, cap, d, list.slice(0, SHOW), bad.length > 0));
      if (list.length > SHOW) sec.append(el('p', { class: 'hint dv-more' }, SAY.more(list.length - SHOW)));
    }
  }
  const notes = noteTexts(r);
  if (notes.length) sec.append(el('ul', { class: 'dv-notes' }, ...notes.map((x) => el('li', {}, x))));
  return sec;
}

// Copy table: every file's list as tab-separated text on the clipboard, said next to the button
async function copyTable(c, saidAt) {
  const t = await tsvText(c.docs, { max: COPY });
  if (t.text === null) { saidAt.textContent = fmt(T.dvCopyLong, { n: num(COPY) }); return; }
  try {
    await navigator.clipboard.writeText(t.text);
    saidAt.textContent = fmt(T.dvCopied, { n: num(t.rows) }) + (t.formulas ? ' ' + fmt(T.dvCopyFormula, { n: num(t.formulas) }) : '');
  } catch { saidAt.textContent = T.dvCopyFail; }
}

function listView(c) {
  const read = c.docs.filter((d) => d.read);
  const any = read.some((d) => d.rows.length);
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'dv-stopped' }, T.dvStoppedAll));
  kids.push(el('p', { class: 'hint', id: 'dv-ready' }, fmt(T.dvReady, { read: num(read.length), n: num(c.docs.length) })));
  // (said once, not with each file's table)
  if (any) kids.push(el('p', { class: 'hint dv-scroll', id: 'dv-scroll' }, T.dvScroll));
  c.docs.slice(0, FILES).forEach((d, k) => kids.push(fileSection(d, k, c.onlyBad)));
  kids.push(el('details', { class: 'dv-looked', id: 'dv-looked', ...(read.length && !any ? { open: '' } : {}) },
    el('summary', {}, T.dvLookedSum),
    el('p', {}, T.dvLookedHead), el('ul', {}, ...LOOKED.map((x) => el('li', {}, x))),
    el('p', {}, T.dvNotLookedHead), el('ul', { id: 'dv-not-looked' }, ...NOT_LOOKED.map((x) => el('li', {}, x)))));
  return el('div', { class: 'dv-view', id: 'dv-list', 'aria-live': 'polite' }, ...kids);
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'dv-progress', stopId: 'dv-stop', stopLabel: T.dvStop, stopClass: 'btn small', boxClass: 'dv-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.dvProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'dv-error' }, c.error)); return; }
  const out = el('select', { id: 'dv-out' }, el('option', { value: 'xlsx' }, T.dvOutXlsx), el('option', { value: 'csv' }, T.dvOutCsv));
  // the byte order mark is a CSV setting: its box shows only when CSV is chosen
  const bom = el('label', { class: 'cx-check', id: 'dv-bom-box', hidden: '' }, el('input', { id: 'dv-bom', type: 'checkbox', checked: true }), el('span', {}, T.dvBom));
  out.addEventListener('change', () => { bom.hidden = out.value !== 'csv'; });
  const any = c.docs.some((d) => d.read && d.rows.length);
  const copied = el('p', { class: 'hint dv-copied', id: 'dv-copied', 'aria-live': 'polite' });
  const copy = el('button', { type: 'button', class: 'btn', id: 'dv-copy', ...(any ? {} : { disabled: '' }) }, T.dvCopy);
  copy.addEventListener('click', () => copyTable(c, copied));
  const only = el('input', { id: 'dv-only-bad', type: 'checkbox', ...(c.onlyBad ? { checked: true } : {}), ...(any ? {} : { disabled: '' }) });
  only.addEventListener('change', () => { c.onlyBad = only.checked; document.getElementById('dv-list')?.replaceWith(listView(c)); });
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.dvOutLabel, ' ', out),
    bom,
    el('label', { class: 'cx-check' }, only, el('span', {}, T.dvOnlyBad)),
    el('div', { class: 'dv-copy' }, copy, copied),
    listView(c));
}

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController(), onlyBad: false };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted) c.stopped = true;
    } catch (e) { c.error = fmt(T.dvDamaged, { file: files.map((f) => f.name).join(', ') }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods', multiple: true, reorder: false, skipped: T.dvSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'dv-save-progress', stopId: 'dv-save-stop', stopLabel: T.dvStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  document.getElementById('dv-list')?.append(line.box);
  const files = c.docs;
  const total = files.reduce((a, d) => a + (d.rows ? d.rows.length : 0), 0);
  line.say(fmt(T.dvSaving, { done: '0', total: num(total) }), true);
  let blob, name, formulas = 0;
  try {
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.dvSaving, { done: num(p.done || 0), total: num(p.total || total) })));
    const stem = files.length === 1 ? fileStem(files[0].name, { ext: /\.(xlsx|xlsm|xltx|xltm|xls|xlsb|ods)$/i, fallback: 'workbook' }) + '-validation-rules' : 'validation-rules';
    if (s.out === 'xlsx') {
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(files, { fflate, pace });
      name = `${stem}.xlsx`;
    } else {
      const x = await csvBlob(files, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.dvSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(s.out === 'xlsx' ? T.dvDoneXlsx : T.dvDoneCsv, { out: name, n: num(total) })));
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (c.stopped || files.some((d) => d.stopped)) note(T.dvSavedPartial);
}));
