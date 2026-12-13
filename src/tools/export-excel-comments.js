import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, pickOne, picked, UserError } from '../common.js';
import { workerJobs, progressLine, begun, pacer, clip, StopError, newest } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { tableAsync, summaryAsync, cellText, csvBlobAsync, xlsxBlob, longCells } from '../excel-comments-sheet.js';
import { LIMITS } from '../excel-comments-limits.js'; // (not the reader: it runs in the worker)
import { LIMITS as SHEET } from '../csv-excel.js';

// Export Excel Comments. The person picks .xlsx, .xlsm, .xltx or .xltm workbooks; a worker (src/excel-comments-worker.js
// with src/excel-comments-read.js) reads each: its notes and threaded comments, the people who wrote them and the value
// of each commented cell, with a counted line and Stop (src/heavy.js). The page then lists the sheets with comments (each
// ticked), the choices, a line of counts, every sentence about what was unusual, and the first rows of the table; Start
// writes the whole table as one .xlsx (with a Summary sheet that repeats those sentences) or CSV. Every value from a file
// reaches the page as text (textContent through el()), never as HTML. The files are not changed.
preloadZip(); // fflate: writes the .xlsx; fetched when idle after load, so the page still works offline later
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));

const num = (n) => Number(n).toLocaleString('en-US');
const mib = (n) => `${num(n / 1048576)} MiB`;
// a count with its noun: '1 note', '2 notes' (tools.mjs ecNoun…: one|many)
const count = (n, key) => { const [one, many] = T['ecNoun' + key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const ROWS = 50, CELL = 160, QUIET = 120000;
const SAID_SHOWN = 3; // sentences about the files shown under the table; the others folded
// set, not measured: files read at once
const MAX_FILES = 100;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, docs: [{ name, read } | { name, why }], ctrl, stopped, line, error }

const jobs = workerJobs(import.meta.resolve('../excel-comments-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); preloadZip(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read, in words ----------
const KIND = { ods: 'ecKindOds', numbers: 'ecKindNumbers', xlsb: 'ecKindXlsb', 'xls-biff2-4': 'ecKindOldXls', 'xls-biff5': 'ecKindOldXls', 'xls-old': 'ecKindOldXls', 'xml-spreadsheet-2003': 'ecKindXml2003', html: 'ecKindHtml' };
const WHY = { empty: 'ecEmpty', encrypted: 'ecEncrypted', damaged: 'ecDamaged', 'not-a-spreadsheet': 'ecNotBook', xls: 'ecXls', memory: 'ecMemory', time: 'ecTime', crashed: 'ecCrashed', engine: 'ecEngine', failed: 'ecFailed', 'too-many-files': 'ecTooManyFiles' };
// a limit of src/excel-comments-limits.js LIMITS (or of the workbook reader), said with its value: detail 'file:N',
// 'part:N', 'parts:N', 'items:N', 'entries:N', 'depth:N', 'xmltext:N' or 'reader:<words>'
function limitWords(file, detail) {
  const [what, value] = String(detail || '').split(/:(.*)/s);
  const n = Number(value);
  if (what === 'file') return fmt(T.ecOverFile, { file, limit: mib(n) });
  if (what === 'part') return fmt(T.ecOverPart, { file, limit: mib(n) });
  if (what === 'parts') return fmt(T.ecOverParts, { file, limit: mib(n) });
  if (what === 'items') return fmt(T.ecOverItems, { file, limit: num(n) });
  if (what === 'entries') return fmt(T.ecOverEntries, { file, limit: num(n) });
  if (what === 'depth') return fmt(T.ecOverDepth, { file, limit: num(n) });
  if (what === 'xmltext') return fmt(T.ecOverXmlText, { file, limit: mib(n) });
  return fmt(T.ecOverReader, { file, detail: value || String(detail || '') });
}
function why(file, code, detail) {
  if (code === 'unsupported') return fmt(T.ecUnsupported, { file, kind: T[KIND[detail]] || detail });
  if (code === 'too-big') return limitWords(file, detail);
  return fmt(T[WHY[code] || 'ecFailed'], { file, minutes: num(QUIET / 60000), limit: num(MAX_FILES) });
}

// the sentence of the counted line: which file, which step, how far
const fileAt = (k, n, f) => fmt(T.ecProgress, { i: num(k), n: num(n), file: f.name });
function stepWords(p) {
  if (p.what === 'values') return fmt(T.ecProgressValues, { sheet: num(p.sheet), sheets: num(p.sheets), row: num(p.row), last: num(p.last) });
  return fmt(T.ecProgressParts, { sheet: num(p.sheet), sheets: num(p.sheets), items: count(p.items, 'Item') });
}
async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, MAX_FILES);
  const docs = [];
  for (let k = 0; k < last && !c.ctrl.signal.aborted; k++) {
    const f = files[k];
    if (current === c && c.line) c.line.say(fileAt(k + 1, n, f), true);
    if (f.size > LIMITS.file) { docs.push({ name: f.name, why: why(f.name, 'too-big', `file:${LIMITS.file}`) }); continue; } // before it is read
    const got = []; // read.items, sent by the worker in pieces before its answer (src/excel-comments-worker.js)
    const r = await jobs.work({ kind: 'read', file: f }, { onProgress: (p) => { if (p.what === 'items') { for (const x of p.items) got.push(x); return; } if (current === c && c.line) c.line.say(fileAt(k + 1, n, f) + stepWords(p), p.row === 0 || p.row === p.last); } });
    if (r.error && r.error.code === 'stopped') { c.stopped = true; break; }
    if (r.read) { if (r.read.sent !== got.length) r.error = { code: 'failed', detail: `items ${got.length} of ${r.read.sent}` }; else { r.read.items = got; delete r.read.sent; } }
    docs.push(r.error ? { name: f.name, why: why(f.name, r.error.code, r.error.detail) } : { name: f.name, read: r.read });
  }
  for (let k = last; k < n; k++) docs.push({ name: files[k].name, why: why(files[k].name, 'too-many-files') });
  c.docs = docs;
}

// ---------- what is said about the files ----------
// Every count of the reader in a sentence, the ones that change what the table holds first. The same sentences go on
// the Summary sheet of the .xlsx (the file is shared without the screen). where: the file's name when several are read.
function fileNotes(name, read, several) {
  const at = several ? fmt(T.ecIn, { file: name }) : '', k = read.counts, first = [], rest = [];
  const say = (list, key, n, extra = {}) => { if (n) list.push(at + fmt(T[n === 1 ? key + 'One' : key], { n: num(n), ...extra })); }; // (tools.mjs <key>One: the sentence for one)
  say(first, 'ecPlaceholder', k.placeholder);
  say(first, 'ecPlaceholderAlone', k.placeholderAlone);
  say(first, 'ecValuesNotRead', k.valuesNotRead, { sheets: read.sheets.filter((s) => s.valuesError).map((s) => `“${s.name}”`).join(', ') });
  say(first, 'ecOtherSheets', k.otherSheets);
  say(first, 'ecMissingParts', k.missingParts);
  say(first, 'ecBadRef', k.badRef);
  say(rest, 'ecHidden', k.hiddenSheets);
  say(rest, 'ecStripped', k.strippedAuthor);
  say(rest, 'ecRich', k.richText);
  if (k.notes) rest.push(at + fmt(T.ecNoDates, { n: count(k.notes, 'Note') }));
  say(rest, 'ecNoAuthor', k.noAuthor);
  say(rest, 'ecUnknownPerson', k.unknownPerson);
  say(rest, 'ecNoDate', k.noDate);
  say(rest, 'ecDateUnread', k.dateUnread);
  say(rest, 'ecOrphan', k.orphan);
  say(rest, 'ecLoop', k.loop);
  say(rest, 'ecDuplicate', k.duplicateId);
  say(rest, 'ecReplyDone', k.replyDone);
  return { first, rest };
}
// all of them, the files that were not read first; and, for the .xlsx, the comments cut to fit a cell
function notesFor(c, t, s) {
  const first = [], rest = [], read = c.docs.filter((d) => d.read), several = read.length > 1;
  for (const d of c.docs) if (!d.read) first.push(fmt(T.ecLeftOut, { why: d.why }));
  for (const d of read) { const x = fileNotes(d.name, d.read, several); first.push(...x.first); rest.push(...x.rest); }
  if (t && s.out === 'xlsx') { const long = longCells(t); if (long.length) first.push(fmt(long.length === 1 ? T.ecLongOne : T.ecLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? ' …' : '') })); }
  return { first, rest };
}

// ---------- the choices ----------
const boxId = (d, s) => `ec-s-${d}-${s}`;
const settings = () => ({
  out: picked('ec-out', 'xlsx'),
  view: picked('ec-view', 'flat'),
  hide: !!document.getElementById('ec-hide')?.checked,
  values: document.getElementById('ec-values') ? document.getElementById('ec-values').checked : true,
  bom: document.getElementById('ec-bom') ? document.getElementById('ec-bom').checked : true,
});
// the docs read, in order, and the sheets ticked as 'doc:sheet' (indexes among the docs read)
const readDocs = (c) => c.docs.filter((d) => d.read).map((d) => ({ name: d.name, read: d.read }));
function chosen(c) {
  const out = new Set();
  readDocs(c).forEach((d, i) => d.read.sheets.forEach((s, j) => { const b = document.getElementById(boxId(i, j)); if (b && b.checked) out.add(`${i}:${j}`); }));
  return out;
}
// on the page's thread in 16 ms slices (pace: src/heavy.js pacer), so the tab keeps drawing on a big workbook
const tableOf = (c, s, pace) => tableAsync(readDocs(c), { view: s.view, hideResolved: s.hide, values: s.values, sheets: chosen(c), out: s.out }, pace);
const has = (s) => s.notes || s.threads || s.replies;
// the line beside a sheet: its counts
function sheetLine(s) {
  const state = s.state === 'hidden' ? ` (${T.ecHiddenSheet})` : s.state === 'veryHidden' ? ` (${T.ecVeryHiddenSheet})` : '';
  const parts = [s.notes ? count(s.notes, 'Note') : '', s.threads ? count(s.threads, 'Comment') : '', s.replies ? count(s.replies, 'Reply') : '', s.resolved ? fmt(T.ecResolvedN, { n: num(s.resolved) }) : ''].filter(Boolean);
  return fmt(T.ecSheetLine, { name: s.name, counts: parts.join(', ') }) + state;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'ec-progress', stopId: 'ec-stop', stopLabel: T.ecStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fileAt(1, c.files.length, c.files[0]), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.ecReading, { files: count(c.files.length, 'File') })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('div', { id: 'ec-error', class: 'ec-error' }, ...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x)))); return; }
  const docs = readDocs(c), sets = [];
  docs.forEach((d, i) => {
    const rows = d.read.sheets.map((s, j) => (has(s) ? el('label', { class: 'cx-check' }, el('input', { type: 'checkbox', id: boxId(i, j), checked: '' }), ' ', el('span', {}, sheetLine(s))) : null)).filter(Boolean);
    if (rows.length) sets.push(el('fieldset', { class: 'ec-sheets' }, el('legend', {}, fmt(T.ecSheetsOf, { file: d.name })), ...rows));
  });
  opts.replaceChildren(
    ...sets,
    pickOne('ec-out', T.ecOutLabel, [['xlsx', T.ecOutXlsx], ['csv', T.ecOutCsv]]),
    pickOne('ec-view', T.ecViewLabel, [['flat', T.ecViewFlat], ['thread', T.ecViewThread]]),
    el('label', { class: 'cx-check' }, el('input', { id: 'ec-hide', type: 'checkbox' }), el('span', {}, T.ecHide)),
    el('label', { class: 'cx-check' }, el('input', { id: 'ec-values', type: 'checkbox', checked: '' }), el('span', {}, T.ecValues)),
    el('label', { class: 'cx-check' }, el('input', { id: 'ec-bom', type: 'checkbox', checked: '' }), el('span', {}, T.ecBom)),
    el('div', { class: 'cx-list', id: 'ec-list', 'aria-live': 'polite' }));
  list();
}
const listAsk = newest(); // a newer list() (other choices, other files) wins over one still making its table
async function list() {
  const c = current, box = document.getElementById('ec-list');
  if (!c || !box) return;
  const live = listAsk(), pace = pacer(null, null);
  const s = settings(), docs = readDocs(c), t = await tableOf(c, s, pace), sum = await summaryAsync(docs, pace);
  if (!live() || current !== c || !box.isConnected) return;
  const kids = [];
  const { first, rest } = notesFor(c, t, s), said = [...first, ...rest];
  const files = docs.length === 1 ? docs[0].name : count(docs.length, 'File');
  const withComments = docs.reduce((a, d) => a + d.read.sheets.filter(has).length, 0);
  kids.push(el('p', { class: 'hint', id: 'ec-summary' }, fmt(T.ecSummary, { files, sheets: count(withComments, 'Sheet'), notes: count(sum.notes, 'Note'), comments: count(sum.threads, 'Comment'), replies: count(sum.replies, 'Reply'), resolved: num(sum.resolved), authors: count(sum.authors.filter(([a]) => a !== '(no name)').length, 'Author') })));
  // the sentences about the files under the table: the first SAID_SHOWN (the ones that change what the table holds come
  // first), the others folded under a line that counts them
  const saidBox = () => {
    const more = said.slice(SAID_SHOWN), p = (x) => el('p', { class: 'hint' }, x);
    return el('div', { id: 'ec-first' }, ...said.slice(0, SAID_SHOWN).map(p),
      ...(more.length ? [el('details', { class: 'ec-more' }, el('summary', {}, fmt(more.length === 1 ? T.ecMoreNotesOne : T.ecMoreNotes, { n: num(more.length) })), ...more.map(p))] : []));
  };
  if (!t.length) {
    kids.push(el('p', { class: 'cx-err', id: 'ec-none' }, sum.total ? (s.hide ? T.ecAllHidden : T.ecNoneChosen) : fmt(T.ecNothing, { file: docs.map((d) => d.name).join(', '), sheets: count(docs.reduce((a, d) => a + d.read.sheets.length, 0), 'Sheet') })));
    if (said.length) kids.push(saidBox());
    box.replaceChildren(...kids); return;
  }
  const shown = t.rows.slice(0, ROWS).map((r) => r.map(cellText));
  kids.push(el('div', { class: 'cx-table ec-table', role: 'region', 'aria-labelledby': 'ec-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'ec-cap' }, fmt(t.length > ROWS ? T.ecCaptionMore : T.ecCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, ...t.header.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row, i) => el('tr', { class: t.levels[i] ? 'ec-reply' : '' }, ...row.map((v) => el('td', {}, clip(v, CELL).text))))))));
  kids.push(el('p', { class: 'hint', id: 'ec-scroll', hidden: '' }, fmt(T.ecScroll, { n: num(t.header.length) })));
  if (s.out === 'csv') kids.push(el('p', { class: 'hint', id: 'ec-csv-alone' }, T.ecCsvAlone));
  if (said.length) kids.push(saidBox());
  box.replaceChildren(...kids);
  scrollHint();
}
// a line under the table when it is wider than its box (on a phone, always): the table scrolls sideways
function scrollHint() {
  const b = document.querySelector('#ec-list .cx-table'), hint = document.getElementById('ec-scroll');
  if (b && hint) hint.hidden = b.scrollWidth <= b.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^ec-/.test(e.target.id)) list(); });

async function choose(files) {
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.ecStopped); }
      if (!c.docs.some((d) => d.read)) c.error = c.docs.map((d) => d.why);
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.ecFailed, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.ecSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const pace0 = pacer(null, null), s = settings(), docs = readDocs(c), t = await tableOf(c, s, pace0), sum = await summaryAsync(docs, pace0);
  if (!t.length) throw new UserError(sum.total ? (s.hide ? T.ecAllHidden : T.ecNoneChosen) : fmt(T.ecNothing, { file: docs.map((d) => d.name).join(', '), sheets: count(docs.reduce((a, d) => a + d.read.sheets.length, 0), 'Sheet') }));
  const stem = docs.length === 1 ? fileStem(docs[0].name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' }) : 'excel';
  const out = `${stem}-comments`;
  const { first, rest } = notesFor(c, t, s);
  let blob, name, formulas = 0;
  if (s.out === 'xlsx') {
    if (t.length + 1 > SHEET.rows) throw new UserError(fmt(T.ecRows, { rows: num(t.length), limit: num(SHEET.rows) }));
    let fflate;
    try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
    const ctrl = new AbortController(), end = begun();
    const line = progressLine({ id: 'ec-progress', stopId: 'ec-stop', stopLabel: T.ecStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
    document.getElementById('ec-list')?.append(line.box);
    const pace = pacer(ctrl.signal, null);
    try {
      blob = await xlsxBlob(t, sum, [...first, ...rest], { fflate, name: docs.length === 1 ? stem : 'Comments', onProgress: async (row, rows) => { line.say(fmt(T.ecWriting, { row: num(row), rows: num(rows) }), row === rows); await pace(row); } });
    } catch (e) { if (e instanceof StopError) throw new UserError(T.ecSaveStopped); throw e; } finally { end(ctrl.signal.aborted); line.end(); }
    name = `${out}.xlsx`;
  } else {
    const x = await csvBlobAsync(t, { bom: s.bom }, pace0); blob = x.blob; formulas = x.formulas;
    name = `${out}.csv`;
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.ecDoneOne : T.ecDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? T.ecDoneXlsx : s.bom ? T.ecDoneCsvBom : T.ecDoneCsv)));
  const n = first.length + rest.length; // listed by the table (and on the Summary sheet of the .xlsx): said here in one line
  if (n) note(fmt(s.out === 'xlsx' ? (n === 1 ? T.ecSaidXlsxOne : T.ecSaidXlsx) : (n === 1 ? T.ecSaidCsvOne : T.ecSaidCsv), { n: num(n) }));
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
}));
