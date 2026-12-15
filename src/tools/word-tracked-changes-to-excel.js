import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip, tally } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { table, summary, csvBlob, xlsxBlob, fileNotes, FLAG_TEXT, PAGE_HEAD } from '../word-changes-sheet.js';
import { LIMITS } from '../csv-excel.js';
import { pagesWord } from '../word-pages.js';

// Word Tracked Changes to Excel. The person picks one or more Word documents; a worker (src/word-changes-worker.js, with
// src/word-changes-read.js) reads each one's tracked changes, one file after another, and sends each as soon as it is
// read. The page shows the first rows at once with the counts and every note about what the copy leaves out or marks;
// Start writes one table of every file as .xlsx (a Changes sheet and a Summary sheet) or CSV. The worker, the progress
// line, Stop, the totals and the cut preview cells are the shared ones (src/heavy.js). Every value from a file reaches
// the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const ROWS = 50, CELL = 160, QUIET = 120000;
// all files of one choice together, counted as each file comes back (before the table is made): a file that would pass
// one of these is left out with a sentence, and the files after it are still read
const TOTAL = { files: 2000, marks: 2000000, chars: 192 * MiB };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read } | { name, why, code }], ctrl, stopped, line }
let saving = null;

const jobs = workerJobs(import.meta.resolve('../word-changes-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'wtEmpty', doc: 'wtDoc', encrypted: 'wtEncrypted', 'cfb-other': 'wtCfb', rtf: 'wtRtf', xml: 'wtXml', other: 'wtNotZip', xlsx: 'wtXlsx', pptx: 'wtPptx', odf: 'wtOdf', 'not-word': 'wtNotWord',
  dtd: 'wtDtd', 'too-big': 'wtBig', 'too-many': 'wtMany', 'too-deep': 'wtDeep', cut: 'wtCut', damaged: 'wtDamaged', unsupported: 'wtDamaged', unreadable: 'wtUnreadable',
  time: 'wtTime', crashed: 'wtCrashed', engine: 'wtEngine', 'total-marks': 'wtTotalMarks', 'total-chars': 'wtTotalChars', 'total-files': 'wtTooManyFiles' };
const why = (name, e) => fmt(T[WHY[e.code] || 'wtDamaged'], { file: name, mib: num(256), limit: num(e.limit || 0), what: e.what || '', minutes: num(QUIET / 60000) });

function said(p) {
  let s = fmt(T.wtProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'part' && p.parts > 1) s += fmt(T.wtProgressPart, { p: num(p.part), q: num(p.parts) });
  if (p.what === 'xml') s += fmt(T.wtProgressXml, { k: num(p.elements) });
  return s;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, TOTAL.files);
  const slots = new Array(n);
  const totals = tally({ marks: { limit: TOTAL.marks, code: 'total-marks' }, chars: { limit: TOTAL.chars, code: 'total-chars' } });
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  const take = (k, read) => {
    if (!read || read.error) { refuse(k, (read && read.error) || { code: 'damaged' }); return; }
    const add = [['marks', read.marks.length], ['chars', read.chars]];
    for (const [what, m] of add) if (!totals.fits(what, m)) { refuse(k, { code: `total-${what}`, limit: TOTAL[what] }); return; }
    for (const [what, m] of add) totals.add(what, m);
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
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('wt-out')?.value || 'xlsx',
  rows: document.getElementById('wt-rows')?.value || 'joined',
  only: document.getElementById('wt-only')?.checked ? 'text' : 'all',
  bom: document.getElementById('wt-bom') ? document.getElementById('wt-bom').checked : true,
});

// What is said about the files: first what the copy leaves out or cuts, then what is good to know. Every count of the
// reader has its sentence here (counts: FILE_NOTES through fileNotes; flags of the marks: FLAG_TEXT counted below), and
// why Page is empty for a file with changes in the body whose page count could not be checked.
const FIRST = ['text-cut', 'objects'];
const PAGE_SAY = { 'no-marks': 'wtPagesNone', 'no-count': 'wtPagesUnchecked', mismatch: 'wtPagesOff' };
// a page note with its counts (1 page / N pages: src/word-pages.js pagesWord)
const pageNote = (say, pg) => fmt(say, { countedPages: pagesWord(pg.counted, num(pg.counted)), stored: num(pg.stored) });
function notesFor(c, t, s) {
  const first = [], rest = [];
  const read = c.docs.filter((d) => d.read), several = c.docs.length > 1;
  for (const d of c.docs) if (!d.read) first.push(fmt(T.wtLeftOut, { why: d.why }));
  for (const d of read) {
    const at = several ? fmt(T.wtIn, { file: d.name }) : '';
    const pg = d.read.pages, say = pg && PAGE_SAY[pg.mode];
    if (say && d.read.marks.some((m) => m.where === 'body' || m.where === 'body-table')) rest.push(at + pageNote(T[say], pg));
    for (const x of fileNotes(d.read)) (x.startsWith('no tracked changes') ? rest : first).push(at + x.charAt(0).toUpperCase() + x.slice(1) + '.');
  }
  const flagCount = new Map();
  for (const d of read) for (const m of d.read.marks) for (const f of m.flags) flagCount.set(f, (flagCount.get(f) || 0) + 1);
  for (const [f, k] of flagCount) (FIRST.includes(f) ? first : rest).push(fmt(T.wtFlag, { what: FLAG_TEXT[f], n: num(k) }));
  if (s.only === 'text') { const left = read.reduce((a, d) => a + d.read.marks.filter((m) => !/^(ins|del|move)/.test(m.kind)).length, 0); if (left) first.push(fmt(T.wtOnlyLeft, { n: num(left) })); }
  if (t && t.cut) first.push(fmt(T.wtCellsCut, { n: num(t.cut) }));
  return { first, rest };
}
function countsLine(c, s) {
  const sum = summary(c.docs, { rows: s.rows });
  const files = c.docs.length === 1 ? c.docs[0].name : fmt(T.wtFilesN, { n: num(c.docs.length) });
  return fmt(T.wtSummary, { files, changes: num(sum.changes), marks: num(sum.marks), authors: sum.authors.length === 1 ? T.wtAuthorOne : fmt(T.wtAuthors, { n: num(sum.authors.length) }),
    inserted: num(sum.fam.inserted), deleted: num(sum.fam.deleted), moved: num(sum.fam.moved), formatting: num(sum.fam.formatting), other: num(sum.fam.other) });
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'wt-progress', stopId: 'wt-stop', stopLabel: T.wtStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.wtProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.wtReading, { n: num(c.files.length) })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const out = el('select', { id: 'wt-out' }, el('option', { value: 'xlsx' }, T.wtOutXlsx), el('option', { value: 'csv' }, T.wtOutCsv));
  const rows = el('select', { id: 'wt-rows' }, el('option', { value: 'joined' }, T.wtRowsJoined), el('option', { value: 'marks' }, T.wtRowsMarks));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.wtOutLabel, ' ', out),
    el('label', { class: 'cx-wrap' }, T.wtRowsLabel, ' ', rows),
    el('label', { class: 'cx-check wt-check' }, el('input', { id: 'wt-only', type: 'checkbox' }), el('span', {}, T.wtOnly)),
    el('label', { class: 'cx-check wt-check' }, el('input', { id: 'wt-bom', type: 'checkbox', checked: true }), el('span', {}, T.wtBom)),
    el('div', { class: 'cx-list', id: 'wt-list', 'aria-live': 'polite' }));
  list();
}
let drawn = 0;
async function list() {
  const c = current, s = settings(), mine = ++drawn;
  let t;
  try { t = await table(c.docs, { rows: s.rows, only: s.only, pace: pacer(null, null) }); } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    if (mine === drawn && document.getElementById('wt-list')) document.getElementById('wt-list').replaceChildren(el('p', { class: 'cx-err' }, T.wtMemoryAll));
    return;
  }
  if (mine !== drawn || current !== c || !document.getElementById('wt-list')) return;
  const kids = [];
  const { first, rest } = notesFor(c, t, s);
  if (first.length) kids.push(el('div', { id: 'wt-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'wt-summary' }, countsLine(c, s)));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (!t.length) {
    const any = c.docs.some((d) => d.read && d.read.marks.length);
    kids.push(el('p', { class: 'cx-err', id: 'wt-nothing' }, any ? T.wtAllLeftOut : fmt(T.wtNothing, { file: c.docs.filter((d) => d.read).map((d) => d.name).join(', ') })));
    document.getElementById('wt-list').replaceChildren(...kids);
    return;
  }
  const cell = (v) => clip(typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v.text, CELL).text;
  const shown = t.rows.slice(0, ROWS);
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'wt-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'wt-cap' }, fmt(t.length > ROWS ? T.wtCaptionMore : T.wtCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, ...t.header.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row) => el('tr', {}, ...row.map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'wt-scroll', hidden: '' }, fmt(T.wtScroll, { n: num(t.header.length) })));
  document.getElementById('wt-list').replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const box = document.querySelector('#wt-list .cx-table'), hint = document.getElementById('wt-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^wt-/.test(e.target.id)) list(); });

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.wtStopped); }
      if (!c.docs.some((d) => d.read)) c.error = c.docs.map((d) => d.why);
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.wtDamaged, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-word.document.macroEnabled.12,application/vnd.openxmlformats-officedocument.wordprocessingml.template,application/vnd.ms-word.template.macroEnabled.12,application/msword,.docx,.docm,.dotx,.dotm,.doc', multiple: true, reorder: false, skipped: T.wtSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'wt-save-progress', stopId: 'wt-save-stop', stopLabel: T.wtStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  line.say(fmt(T.wtSaving, { done: '0', total: '…' }), true);
  document.getElementById('wt-list')?.append(line.box);
  let blob, name, formulas = 0, t;
  try {
    t = await table(c.docs, { rows: s.rows, only: s.only, pace: pacer(ctrl.signal, null) });
    const read = c.docs.filter((d) => d.read);
    if (!t.length) throw new UserError(read.some((d) => d.read.marks.length) ? T.wtAllLeftOut : fmt(T.wtNothing, { file: read.map((d) => d.name).join(', ') }));
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.wtSaving, { done: num(p.done || 0), total: num(p.total || t.length) })));
    const stem = read.length === 1 ? fileStem(read[0].name, { ext: /\.(docx|docm|dotx|dotm)$/i, fallback: 'document' }) : 'word';
    const sum = summary(c.docs, { rows: s.rows });
    if (s.out === 'xlsx') {
      if (t.length + 1 > LIMITS.rows) throw new UserError(fmt(T.wtRows, { rows: num(t.length), limit: num(LIMITS.rows) }));
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(t, sum, { fflate, name: read.length === 1 ? stem : 'Changes', rows: s.rows, only: s.only, pace });
      name = `${stem}-tracked-changes.xlsx`;
    } else {
      const x = await csvBlob(t, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}-tracked-changes.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.wtSaveStopped);
    if (e instanceof RangeError) throw new UserError(T.wtMemoryAll);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.wtDoneOne : T.wtDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? T.wtDoneXlsx : s.bom ? T.wtDoneCsvBom : T.wtDoneCsv)));
  const { first, rest } = notesFor(c, t, s);
  for (const x of [...first, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  note(T.wtDatesSaid);
  if (t.rows.some((r) => r[t.header.indexOf(PAGE_HEAD)] !== '')) note(T.wtPagesSaid);
  note(s.rows === 'joined' ? T.wtRowsSaid : T.wtMarksSaid);
}));
