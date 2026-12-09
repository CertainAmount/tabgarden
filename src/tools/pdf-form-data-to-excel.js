import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError, unlockLink } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip, tally } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { table, summary, csvBlob, xlsxBlob, longCells, FIELD_FLAGS, FILE_NOTES, fileCount, FIXED } from '../pdf-forms-sheet.js';
import { LIMITS } from '../csv-excel.js';

// PDF Form Data to Excel. The person picks one or more filled PDF forms; a worker (src/pdf-forms-worker.js, with
// src/pdf-forms-read.js) reads their fields one file after another and sends each file's form as soon as it is read.
// The page shows the first rows of the table at once (one row per form, or one row per field) and every note about what
// the copy leaves out or may show differently; Start writes the whole table as .xlsx or CSV. The worker, the progress
// line, Stop, the totals and the cut preview cells are the shared ones (src/heavy.js). Every value from a file reaches
// the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const ROWS = 50, COLS = 60, CELL = 120, QUIET = 120000;
// all files of one choice together, counted as each file comes back (before the table is made): a file that would pass
// one of these is left out with a sentence, and the files after it are still read
const TOTAL = { files: 5000, fields: 1000000, text: 64 * MiB, columns: LIMITS.cols - FIXED.length };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read } | { name, why, code }], ctrl, stopped, line }
let saving = null; // the AbortController of the copy being written

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../pdf-forms-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'pfEmpty', 'not-pdf': 'pfNotPdf', 'too-large': 'pfBig', damaged: 'pfDamaged', password: 'pfPassword', 'no-copy': 'pfNoCopy', encryption: 'pfEncryption',
  'text-too-long': 'pfTextLimit', 'too-many-fields': 'pfFieldsLimit', 'too-many-pages': 'pfPagesLimit', 'unpacked-too-large': 'pfUnpacked', memory: 'pfMemory', unreadable: 'pfUnreadable',
  unverifiable: 'pfUnverifiable', 'name-too-long': 'pfNameLimit', 'names-too-long': 'pfNamesLimit', 'too-many-parts': 'pfPartsLimit', 'too-many-choices': 'pfChoicesLimit', 'too-deep': 'pfDepthLimit', time: 'pfTime', crashed: 'pfCrashed', engine: 'pfEngine', 'total-fields': 'pfTotalFields', 'total-text': 'pfTotalText', 'total-columns': 'pfColumns', 'total-files': 'pfTooManyFiles' };
const why = (name, e) => fmt(T[e.code === 'unverifiable' && e.why === 'names' ? 'pfUnverifiableNames' : WHY[e.code] || 'pfDamaged'], { file: name, mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), minutes: num(QUIET / 60000) });
const LOCKED = ['password', 'no-copy'];

// what the progress line says: the file (counted), and inside a large one how far its reader is
function said(p) {
  const at = fmt(T.pfProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'values' && p.total > 1) return at + fmt(T.pfProgressFields, { done: num(p.done), total: num(p.total) });
  return at;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, TOTAL.files);
  const slots = new Array(n); // one entry per file chosen, in the order chosen
  const totals = tally({ fields: { limit: TOTAL.fields, code: 'total-fields' }, text: { limit: TOTAL.text, code: 'total-text' }, columns: { limit: TOTAL.columns, code: 'total-columns' } });
  const names = new Set();
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  const take = (k, read) => {
    if (!read || read.error) { refuse(k, (read && read.error) || { code: 'damaged' }); return; }
    // the totals of the whole choice, before the table is made
    const fresh = new Set(read.fields.map((x) => x.name).filter((x) => !names.has(x)));
    for (const [what, add] of [['fields', read.fields.length], ['text', read.counts.text], ['columns', fresh.size]]) {
      if (!totals.fits(what, add)) { refuse(k, { code: `total-${what}`, limit: TOTAL[what] }); return; }
    }
    totals.add('fields', read.fields.length); totals.add('text', read.counts.text); totals.add('columns', fresh.size);
    for (const x of fresh) names.add(x);
    slots[k] = { name: files[k].name, read };
  };
  for (let k = last; k < n; k++) refuse(k, { code: 'total-files', limit: TOTAL.files });
  let next = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ files: files.slice(next, last), from: next, count: last }, { onProgress: (p) => {
      if (current !== c) return;
      if (p.what === 'read') { if (p.index - 1 === next) { take(next, p.read); next++; } return; }
      if (c.line) c.line.say(said(p), p.what === 'file' && p.index === p.count);
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    // the file being read when the worker ended or went quiet is left out in words; the next job starts after it
    // (no worker at all: every file left is said)
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('pf-out')?.value || 'xlsx',
  view: document.getElementById('pf-view')?.value || 'form',
  bom: document.getElementById('pf-bom') ? document.getElementById('pf-bom').checked : true,
});

// What is said about the files: first what the copy leaves out or may show differently, then what is good to know.
// Every count of the reader has its sentence: FIELD_FLAGS and FILE_NOTES in src/pdf-forms-sheet.js.
function notesFor(c, t, s) {
  const first = [], rest = [];
  for (const d of c.docs) if (!d.read) first.push(fmt(T.pfLeftOut, { why: d.why }));
  const read = c.docs.filter((d) => d.read);
  for (const [key, , str, lead] of FILE_NOTES) {
    const hit = read.filter((d) => fileCount(key, d.read));
    if (!hit.length) continue;
    const n = hit.reduce((a, d) => a + fileCount(key, d.read), 0);
    (lead ? first : rest).push(fmt(T[str], { n: num(n), files: hit.length === 1 ? hit[0].name : fmt(T.pfFilesN, { n: num(hit.length) }) }));
  }
  for (const [flag, , str, lead] of FIELD_FLAGS) {
    const n = read.reduce((a, d) => a + d.read.fields.filter((f) => f.flags.includes(flag)).length, 0);
    if (n) (lead ? first : rest).push(fmt(T[str], { n: num(n) }));
  }
  if (t.view === 'form' && t.missingRows) first.push(fmt(T.pfSayMissing, { n: num(t.missingRows) }));
  if (t.renamed) rest.push(fmt(T.pfSayRenamed, { n: num(t.renamed) }));
  if (s.out === 'xlsx') { const long = longCells(t); if (long.length) first.push(fmt(T.pfLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? fmt(T.pfAndMore, { n: num(long.length - 5) }) : '') })); }
  return { first, rest };
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'pf-progress', stopId: 'pf-stop', stopLabel: T.pfStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.pfProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.pfReading, { n: num(c.files.length) })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x)), ...(c.locked ? [el('p', { class: 'err-link' }, el('a', { href: unlockLink().href }, unlockLink().text))] : [])); return; }
  const view = el('select', { id: 'pf-view' }, el('option', { value: 'form' }, T.pfViewForm), el('option', { value: 'field' }, T.pfViewField));
  const out = el('select', { id: 'pf-out' }, el('option', { value: 'xlsx' }, T.pfOutXlsx), el('option', { value: 'csv' }, T.pfOutCsv));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.pfViewLabel, ' ', view),
    el('label', { class: 'cx-wrap' }, T.pfOutLabel, ' ', out),
    el('label', { class: 'cx-check pf-check' }, el('input', { id: 'pf-bom', type: 'checkbox', checked: true }), el('span', {}, T.pfBom)),
    el('div', { class: 'cx-list', id: 'pf-list', 'aria-live': 'polite' }));
  list();
}
let drawn = 0;
async function list() {
  const c = current, s = settings(), mine = ++drawn;
  const t = await table(c.docs, { view: s.view, pace: pacer(null, null) });
  if (mine !== drawn || current !== c || !document.getElementById('pf-list')) return; // (a newer choice was drawn meanwhile)
  const sum = summary(c.docs);
  const kids = [];
  const { first, rest } = notesFor(c, t, s);
  if (first.length) kids.push(el('div', { id: 'pf-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  if (c.docs.some((d) => LOCKED.includes(d.code))) kids.push(el('p', { class: 'err-link' }, el('a', { href: unlockLink().href }, unlockLink().text)));
  kids.push(el('p', { class: 'hint', id: 'pf-summary' }, fmt(T.pfSummary, { files: c.docs.length === 1 ? c.docs[0].name : fmt(T.pfFilesN, { n: num(c.docs.length) }), read: num(sum.read), forms: num(sum.forms), fields: num(sum.fields), filled: num(sum.filled), cols: num(t.view === 'form' ? t.fields : t.length) }) + (t.view === 'form' ? '' : ' ' + T.pfSummaryRows)));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  const cols = Math.min(t.header.length, COLS);
  const cell = (v) => clip(v, CELL).text;
  const shown = t.rows.slice(0, ROWS);
  const capKey = t.header.length > COLS ? (t.length > ROWS ? 'pfCaptionMoreCols' : 'pfCaptionCols') : t.length > ROWS ? 'pfCaptionMore' : 'pfCaption';
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'pf-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'pf-cap' }, fmt(T[capKey], { n: num(Math.min(ROWS, t.length)), total: num(t.length), cols: num(cols), allCols: num(t.header.length) })),
    el('thead', {}, el('tr', {}, ...t.header.slice(0, cols).map((h) => el('th', { scope: 'col' }, cell(h))))),
    el('tbody', {}, ...shown.map((row) => el('tr', {}, ...row.slice(0, cols).map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'pf-scroll', hidden: '' }, fmt(T.pfScroll, { n: num(cols) })));
  document.getElementById('pf-list').replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const box = document.querySelector('#pf-list .cx-table'), hint = document.getElementById('pf-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^pf-/.test(e.target.id)) list(); });

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); } // the reading of the files chosen before stops
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  // (the reading is counted as running or stopped by the worker runner itself: src/heavy.js workerJobs)
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.pfStopped); }
      if (!c.docs.some((d) => d.read)) { c.locked = c.docs.some((d) => LOCKED.includes(d.code)); c.error = c.docs.map((d) => d.why); }
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.pfDamaged, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/pdf,.pdf', multiple: true, reorder: false, skipped: T.skippedPdf, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '), undefined, c.locked ? unlockLink() : undefined);
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  // the line and Stop are there only while saving
  const line = progressLine({ id: 'pf-save-progress', stopId: 'pf-save-stop', stopLabel: T.pfStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  line.say(fmt(T.pfSaving, { done: '0', total: num(c.docs.length) }), true);
  document.getElementById('pf-list')?.append(line.box);
  let blob, name, formulas = 0, t;
  try {
    t = await table(c.docs, { view: s.view, pace: pacer(ctrl.signal, null) });
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.pfSaving, { done: num(p.done || 0), total: num(t.length) })));
    const stem = c.docs.length === 1 ? fileStem(c.docs[0].name, { ext: /\.pdf$/i, fallback: 'form' }) + '-form-data' : 'pdf-form-data';
    if (s.out === 'xlsx') {
      if (t.length + 1 > LIMITS.rows) throw new UserError(fmt(T.pfRows, { rows: num(t.length), limit: num(LIMITS.rows) }));
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(t, summary(c.docs), { fflate, pace });
      name = `${stem}.xlsx`;
    } else {
      const x = await csvBlob(t, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.pfSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  const sum = summary(c.docs);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.view === 'form' ? T.pfDoneForms : T.pfDoneFields, { out: name, rows: num(t.length), cols: num(t.header.length), read: num(sum.read) }) + ' ' + (s.out === 'xlsx' ? T.pfDoneXlsx : s.bom ? T.pfDoneCsvBom : T.pfDoneCsv)));
  const { first, rest } = notesFor(c, t, s);
  for (const x of [...first, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  note(T.pfStoredSaid);
  if (c.docs.some((d) => d.read && d.read.fields.some((f) => f.kind === 'sig'))) note(T.pfSignedSaid);
}));
