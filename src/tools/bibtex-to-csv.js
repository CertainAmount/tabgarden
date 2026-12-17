import { T, el, fmt, filePicker, run, addDownload, clearOutput, afterLoad, UserError, pickOne, picked } from '../common.js';
import { workerJobs, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { notesOf, problemLine, COPY_SAYS, READ_KEYS, COPY_KEYS, LISTED_KEYS, KIND_COUNT, PROBLEM_WORDS } from '../bib-sheet.js';
import { LIMITS } from '../bib-read.js';

// BibTeX to CSV or Excel. The person picks one or more .bib files; a worker (src/bib-worker.js, with src/bib-read.js,
// src/bib-tex.js and src/bib-sheet.js) reads them in order as one file and sends back the columns, the first 50 rows,
// the first problems and the counts. The page shows how many entries were read, the first rows, then the places to
// check in the files (each with its line) and what the table leaves out or shows otherwise, each said once. Start has
// the same worker write the .xlsx (Entries,
// Problems, Notes) or a CSV, one entry or one author per row. Both show counted progress and have Stop (src/heavy.js).
// Every value from a file reaches the page as text (textContent through el()), never as HTML. Nothing is stored:
// closing the tab ends it.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = (n) => (n / 1000000).toLocaleString('en-US', { maximumFractionDigits: 1 });
const CELL = 120;
const QUIET = 120000; // ms without a sign of life from the worker before it is stopped
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, token, reading, view, error, ctrl, stopped, line, ready }
let saving = null, tokens = 0;

const jobs = workerJobs(import.meta.resolve('../bib-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// files not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'bbEmpty', 'no-entries': 'bbNoEntries', nothing: 'bbNothing', 'file-bytes': 'bbFileBytes', 'total-bytes': 'bbTotalBytes', entries: 'bbEntries', chars: 'bbChars', fields: 'bbFields', rows: 'bbRows', output: 'bbOutput',
  memory: 'bbMemory', unreadable: 'bbUnreadable', time: 'bbTime', crashed: 'bbCrashed', engine: 'bbEngine' };
const why = (e, files) => fmt(T[WHY[e.code] || 'bbCrashed'], { file: e.file || (files.length === 1 ? files[0].name : fmt(T.bbFilesN, { n: num(files.length) })), limit: num(e.limit || 0), n: num(e.rows || 0), mib: num((e.limit || 0) / 1048576), minutes: num(QUIET / 60000) });

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'bb-progress', stopId: 'bb-stop', stopLabel: T.bbStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.bbReadingFile, { file: c.files.length === 1 ? c.files[0].name : fmt(T.bbFilesN, { n: num(c.files.length) }) }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'bb-error' }, c.error)); return; }
  // (nothing read as an entry: no choice of copy, only the list of what was not read)
  opts.replaceChildren(...(c.view.entries ? [
    pickOne('bb-out', T.bbOutLabel, [['xlsx', T.bbOutXlsx], ['csv', T.bbOutCsv]], 'xlsx'),
    pickOne('bb-rows', T.bbRowsLabel, [['entry', T.bbRowsEntry], ['author', fmt(T.bbRowsAuthor, { n: num(c.view.rowsPerAuthor) })]], 'entry')] : []),
    el('div', { class: 'cx-list', id: 'bb-list', 'aria-live': 'polite' }));
  list();
}

// what is said about the files read: first what the table leaves out or shows otherwise, then what is good to know.
// The kinds of problem are on the list below the table, not said again here (their numbers come with the list when it
// is cut), and the files read as Windows-1252 are named, not counted. "deep" is said: it is not a kind of its own but
// the page's limit on braces, with how many it kept out.
function notesFor(v) {
  const first = [], rest = [];
  if (v.noEntries.length) first.push(fmt(T.bbNoEntriesIn, { files: v.noEntries.join(', ') }) + '.');
  for (const s of v.skipped || []) first.push(fmt(T.bbSkippedEmpty, { file: s.name }) + '.');
  for (const f of v.files) if (f.encoding === 'windows-1252') first.push(fmt(T.bbLatin, { file: f.name }));
  const keys = READ_KEYS.filter((k) => k !== 'latin' && !LISTED_KEYS.includes(k));
  for (const x of notesOf(v.counts, keys)) (x.first ? first : rest).push(x.text + '.');
  return { first, rest };
}
// the line above the list of places to check: how many, how many shown, how many the Problems sheet lists; when the
// list is cut, the number of each kind once
function problemsHead(v) {
  const n = v.problemsTotal, k = v.problems.length;
  if (n <= k) return fmt(T.bbProblemsAll, { n: num(n) });
  const kinds = Object.entries(KIND_COUNT).filter(([, c]) => v.counts[c]).map(([kind, c]) => `${PROBLEM_WORDS[kind]}: ${num(v.counts[c])}`).join(' · ');
  return fmt(T[n > LIMITS.listed ? 'bbProblemsOver' : 'bbProblemsHead'], { n: num(n), k: num(k), listed: num(LIMITS.listed), kinds });
}
// the same in one sentence after saving: the list on the page holds the first of them, the Problems sheet the first
// LIMITS.listed, so each is said with its number when it does not hold them all
function placesLine(v, out) {
  const n = v.problemsTotal, k = v.problems.length;
  if (!n) return '';
  const key = out === 'csv' ? (n > k ? 'bbDonePlacesCsvCut' : 'bbDonePlacesCsv') : n > LIMITS.listed ? 'bbDonePlacesOver' : n > k ? 'bbDonePlacesCut' : 'bbDonePlaces';
  return ' ' + fmt(T[key], { n: num(n), k: num(k), listed: num(LIMITS.listed) });
}
function list() {
  const c = current, box = document.getElementById('bb-list');
  if (!c || !box || !c.view) return;
  const v = c.view, kids = [], many = v.files.length > 1;
  const { first, rest } = notesFor(v);
  const files = many ? fmt(T.bbFilesN, { n: num(v.files.length) }) : v.files[0].name;
  // 1. what was read; 2. the table (what the person came for); 3. the places to check; 4. what the table leaves out
  // or shows otherwise
  if (!v.entries) kids.push(el('p', { class: 'cx-err', id: 'bb-summary' }, fmt(T.bbNothingRead, { files, n: num(v.counts.unreadable), blocks: num(v.counts.badBlocks) })));
  else {
    kids.push(el('p', { class: 'hint', id: 'bb-summary' }, fmt(T.bbSummary, {
      files, entries: num(v.entries), columns: num(v.columns),
      problems: v.problemsTotal ? fmt(T.bbSummaryProblems, { n: num(v.problemsTotal) }) : T.bbSummaryNone })));
    const rows = v.preview;
    const cap = fmt(T[v.entries > rows.length ? 'bbCaptionMore' : 'bbCaption'], { n: num(rows.length), total: num(v.entries) });
    kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'bb-cap', tabindex: '0', 'data-result-preview': 'table', id: 'bb-table' },
      el('table', {}, el('caption', { id: 'bb-cap' }, cap),
        el('thead', {}, el('tr', {}, ...v.head.map((h) => el('th', { scope: 'col' }, clip(h, CELL).text)))),
        el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((x) => el('td', {}, clip(x, CELL).text))))))));
    kids.push(el('p', { class: 'hint', id: 'bb-scroll', hidden: '' }, T.bbScroll));
  }
  if (v.problems.length) {
    kids.push(el('div', { id: 'bb-problems' }, el('p', { class: 'hint' }, problemsHead(v)),
      el('ul', { class: 'bb-problems' }, ...v.problems.map((p) => el('li', {}, el('bdi', {}, clip(problemLine(p, many), 200).text))))));
  }
  if (first.length) kids.push(el('div', { id: 'bb-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  box.replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const hint = document.getElementById('bb-scroll'), t = document.getElementById('bb-table');
  if (hint && t) hint.hidden = !(t.scrollWidth > t.clientWidth + 1);
}
addEventListener('resize', scrollHint);

async function choose(files) {
  if (saving) { saving.abort(); jobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  clearOutput(); // (the link and notes of a copy belong to the files chosen before)
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), token: ++tokens, reading: true, view: null, error: null, ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      const a = await jobs.work({ kind: 'read', files: c.files, token: c.token }, { onProgress: (p) => {
        if (current !== c || !c.line || p.what !== 'read') return;
        c.line.say(fmt(T.bbProgress, { i: num(p.index), n: num(p.count), file: p.name, done: MB(p.done), total: MB(p.total), entries: num(p.entries) }), p.done === p.total, { done: p.done, total: p.total });
      } });
      if (a.error) {
        if (a.error.code === 'stopped' || c.ctrl.signal.aborted) { c.stopped = true; throw new UserError(T.bbStopped); }
        throw new UserError(why(a.error, c.files));
      }
      c.view = a.view;
    } catch (e) { c.error = e instanceof UserError ? e.message : why({ code: 'crashed' }, c.files); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = '.bib,.bibtex,text/x-bibtex,application/x-bibtex';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.bbSkipped, onChange: (files) => choose(files || []) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const v = c.view, out = picked('bb-out', 'xlsx'), perAuthor = picked('bb-rows', 'entry') === 'author';
  if (!v.entries) throw new UserError(why({ code: 'nothing' }, c.files));
  // (a sheet's rows: the worker refuses a copy over them before it writes a row, with the number of rows)
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'bb-progress', stopId: 'bb-stop', stopLabel: T.bbStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  line.say(fmt(T.bbSaving, { done: '0', total: num(v.entries) }), true);
  document.getElementById('bb-list')?.append(line.box);
  const stem = c.files.length === 1 ? fileStem(c.files[0].name, { ext: /\.(bib|bibtex)$/i, fallback: 'bibtex-entries' }) : 'bibtex-entries';
  const name = `${stem}${perAuthor ? '-authors' : ''}.${out}`;
  let a;
  try {
    a = await jobs.work({ kind: 'save', files: c.files, token: c.token, out, perAuthor }, { onProgress: (x) => {
      if (x.what === 'save') line.say(fmt(T.bbSaving, { done: num(x.done), total: num(x.total) }), x.done === 0 || x.done === x.total, { done: x.done, total: x.total });
      else if (x.what === 'read') line.say(fmt(T.bbProgress, { i: num(x.index), n: num(x.count), file: x.name, done: MB(x.done), total: MB(x.total), entries: num(x.entries) }), x.done === x.total, { done: x.done, total: x.total });
    } });
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  // other files chosen while saving: the run ends without a word of its own over what the page says of the new ones
  if (current !== c) return { say: document.getElementById('status').textContent, kind: '' };
  if (a.error) {
    if (a.error.code === 'stopped') throw new UserError(T.bbSaveStopped);
    throw new UserError(why(a.error, c.files));
  }
  const link = addDownload(a.blob, name);
  // the places to check, in one sentence (the list itself is above): none, all on the Problems sheet, or its first
  // LIMITS.listed of all
  link.parentElement.append(el('p', { class: 'sl-result', id: 'bb-done' }, fmt(T[out === 'xlsx' ? 'bbDoneXlsx' : 'bbDoneCsv'], { out: name, n: num(a.rows), entries: num(v.entries), places: placesLine(v, out) })));
  // what only the copy knows (the counts of the files are said above, with the table)
  for (const x of notesOf(a.counts, COPY_KEYS)) if (x.first) note(x.text + '.');
  if (a.formulas) note(fmt(T.cxFormula, { n: num(a.formulas) }));
  for (const x of COPY_SAYS) note(x);
  for (const x of notesOf(a.counts, COPY_KEYS)) if (!x.first) note(x.text + '.');
}));
