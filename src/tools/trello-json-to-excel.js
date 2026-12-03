import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip, tally } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { table, summary, csvBlob, xlsxBlob, longCells, sheetsOf, BOARD_NOTES, NOTE_COUNT, SECTION_WORDS } from '../trello-sheet.js';
import { CARD_HEAD } from '../trello-read.js';
import { LIMITS } from '../csv-excel.js';

// Trello JSON to Excel. The person picks one or more board exports (.json); a worker (src/trello-worker.js, with
// src/trello-read.js) parses each and turns its ids into names, one file after another, and sends each board as soon as
// it is read. The page shows the first card rows at once with the counts of each board and every note about what the
// copy leaves out or keeps as ids; Start writes the cards as CSV, or an .xlsx with the cards, the checklist items, the
// comments and a summary. The worker, the progress line, Stop, the totals and the cut preview cells are the shared ones
// (src/heavy.js). Every value from a file reaches the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const ROWS = 50, COLS = 60, CELL = 120, QUIET = 120000;
// all files of one choice together, counted as each board comes back (before the table is made): a board that would
// pass one of these is left out with a sentence, and the files after it are still read
// cells: cards x columns of the table of all boards; chars: the characters of their rows (src/trello-read.js counts them)
const TOTAL = { files: 2000, cards: 1000000, items: 1000000, comments: 1000000, columns: LIMITS.cols - CARD_HEAD.length, cells: 10000000, chars: 192 * MiB };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read } | { name, why, code }], ctrl, stopped, line }
let saving = null;

const jobs = workerJobs(import.meta.resolve('../trello-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'trEmpty', 'too-large': 'trBig', 'too-deep': 'trDeepLimit', 'not-json': 'trNotJson', 'not-trello': 'trNotTrello', 'too-many-cards': 'trCardsLimit', 'too-many-items': 'trItemsLimit',
  'too-many-comments': 'trCommentsLimit', 'too-many-fields': 'trFieldsLimit', 'text-too-long': 'trTextLimit', unreadable: 'trUnreadable', time: 'trTime', crashed: 'trCrashed', engine: 'trEngine',
  'total-cards': 'trTotalCards', 'total-items': 'trTotalItems', 'total-comments': 'trTotalComments', 'total-columns': 'trColumns', 'total-cells': 'trTotalCells', 'total-chars': 'trTotalChars', 'too-many-columns': 'trColumnsLimit', 'too-many-cells': 'trCellsLimit', 'output-too-large': 'trOutputLimit', memory: 'trMemory', 'total-files': 'trTooManyFiles' };
const why = (name, e) => fmt(T[WHY[e.code] || 'trNotJson'], { file: name, mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), minutes: num(QUIET / 60000) });

function said(p) {
  const at = fmt(T.trProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'cards' && p.total > 2000) return at + fmt(T.trProgressCards, { done: num(p.done), total: num(p.total) });
  return at;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, TOTAL.files);
  const slots = new Array(n);
  const totals = tally({ cards: { limit: TOTAL.cards, code: 'total-cards' }, items: { limit: TOTAL.items, code: 'total-items' }, comments: { limit: TOTAL.comments, code: 'total-comments' }, columns: { limit: TOTAL.columns, code: 'total-columns' }, chars: { limit: TOTAL.chars, code: 'total-chars' } });
  const names = new Set();
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  const take = (k, read) => {
    if (!read || read.error) { refuse(k, (read && read.error) || { code: 'not-json' }); return; }
    const fresh = new Set(read.fields.filter((x) => !names.has(x)));
    const add = [['cards', read.cards.length], ['items', read.items.length], ['comments', read.comments.length], ['columns', fresh.size], ['chars', read.chars]];
    if ((totals.used('cards') + read.cards.length) * (CARD_HEAD.length + names.size + fresh.size) > TOTAL.cells) { refuse(k, { code: 'total-cells', limit: TOTAL.cells }); return; }
    for (const [what, m] of add) if (!totals.fits(what, m)) { refuse(k, { code: `total-${what}`, limit: TOTAL[what] }); return; }
    for (const [what, m] of add) totals.add(what, m);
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
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('tr-out')?.value || 'xlsx',
  archived: document.getElementById('tr-archived') ? document.getElementById('tr-archived').checked : true,
  bom: document.getElementById('tr-bom') ? document.getElementById('tr-bom').checked : true,
});

// What is said about the boards: first what the copy leaves out or keeps as ids, then what is good to know. Every count
// of the reader has its sentence: BOARD_NOTES in src/trello-sheet.js and the counts line below.
function notesFor(c, t, s) {
  const first = [], rest = [];
  const read = c.docs.filter((d) => d.read);
  const files = (hit) => (hit.length === 1 ? hit[0].name : fmt(T.trFilesN, { n: num(hit.length) }));
  for (const d of c.docs) if (!d.read) first.push(fmt(T.trLeftOut, { why: d.why }));
  for (const d of read) if (d.read.missing.length) first.push(fmt(T.trSayMissing, { file: d.name, what: d.read.missing.map((k) => SECTION_WORDS[k]).join(', ') }));
  for (const [key, , str, lead] of BOARD_NOTES) {
    const hit = read.filter((d) => NOTE_COUNT[key](d.read));
    if (!hit.length) continue;
    const n = hit.reduce((a, d) => a + NOTE_COUNT[key](d.read), 0);
    (lead ? first : rest).push(fmt(T[str], { n: num(n), files: files(hit) }));
  }
  if (!t.archived && t.left) first.push(fmt(T.trSayLeftArchived, { n: num(t.left) }));
  for (const sh of (s.out === 'xlsx' ? sheetsOf(t, summary(c.docs)).slice(0, -1) : [{ name: 'Cards', rows: t.rows }])) {
    const long = longCells(sh.rows);
    if (long.length) first.push(fmt(T.trLong, { sheet: sh.name, n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? fmt(T.trAndMore, { n: num(long.length - 5) }) : '') }));
  }
  const empty = read.filter((d) => !d.read.counts.cards);
  if (empty.length) rest.push(fmt(T.trSayNoCards, { files: files(empty) }));
  return { first, rest };
}
// the counted line: boards, lists, cards, checklist items, comments (each reader count of these is read here)
function countsLine(c) {
  const read = c.docs.filter((d) => d.read), sum = (f) => read.reduce((a, d) => a + f(d.read.counts), 0);
  return fmt(T.trSummary, { files: c.docs.length === 1 ? c.docs[0].name : fmt(T.trFilesN, { n: num(c.docs.length) }), boards: num(read.length),
    lists: num(sum((x) => x.lists)), listsArchived: num(sum((x) => x.listsArchived)), cards: num(sum((x) => x.cards)), archived: num(sum((x) => x.cardsArchived)),
    inArchived: num(sum((x) => x.cardsInArchivedLists)), checklists: num(sum((x) => x.checklists)), items: num(sum((x) => x.checkItems)), comments: num(sum((x) => x.comments)) });
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'tr-progress', stopId: 'tr-stop', stopLabel: T.trStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.trProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.trReading, { n: num(c.files.length) })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const out = el('select', { id: 'tr-out' }, el('option', { value: 'xlsx' }, T.trOutXlsx), el('option', { value: 'csv' }, T.trOutCsv));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.trOutLabel, ' ', out),
    el('label', { class: 'cx-check tr-check' }, el('input', { id: 'tr-archived', type: 'checkbox', checked: true }), el('span', {}, T.trArchived)),
    el('label', { class: 'cx-check tr-check' }, el('input', { id: 'tr-bom', type: 'checkbox', checked: true }), el('span', {}, T.trBom)),
    el('div', { class: 'cx-list', id: 'tr-list', 'aria-live': 'polite' }));
  list();
}
let drawn = 0;
async function list() {
  const c = current, s = settings(), mine = ++drawn;
  let t;
  try { t = await table(c.docs, { archived: s.archived, pace: pacer(null, null) }); } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    if (mine === drawn && document.getElementById('tr-list')) document.getElementById('tr-list').replaceChildren(el('p', { class: 'cx-err' }, T.trMemoryAll));
    return;
  }
  if (mine !== drawn || current !== c || !document.getElementById('tr-list')) return;
  const kids = [];
  const { first, rest } = notesFor(c, t, s);
  if (first.length) kids.push(el('div', { id: 'tr-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'tr-summary' }, countsLine(c)));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  const cols = Math.min(t.header.length, COLS);
  const cell = (v) => clip(v, CELL).text;
  const shown = t.rows.slice(0, ROWS);
  const capKey = t.header.length > COLS ? (t.length > ROWS ? 'trCaptionMoreCols' : 'trCaptionCols') : t.length > ROWS ? 'trCaptionMore' : 'trCaption';
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'tr-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'tr-cap' }, fmt(T[capKey], { n: num(Math.min(ROWS, t.length)), total: num(t.length), cols: num(cols), allCols: num(t.header.length) })),
    el('thead', {}, el('tr', {}, ...t.header.slice(0, cols).map((h) => el('th', { scope: 'col' }, cell(h))))),
    el('tbody', {}, ...shown.map((row) => el('tr', {}, ...row.slice(0, cols).map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'tr-scroll', hidden: '' }, fmt(T.trScroll, { n: num(cols) })));
  document.getElementById('tr-list').replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const box = document.querySelector('#tr-list .cx-table'), hint = document.getElementById('tr-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^tr-/.test(e.target.id)) list(); });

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
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.trStopped); }
      if (!c.docs.some((d) => d.read)) c.error = c.docs.map((d) => d.why);
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.trNotJson, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/json,.json', multiple: true, reorder: false, skipped: T.trSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'tr-save-progress', stopId: 'tr-save-stop', stopLabel: T.trStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  line.say(fmt(T.trSaving, { done: '0', total: '…' }), true);
  document.getElementById('tr-list')?.append(line.box);
  let blob, name, formulas = 0, t;
  try {
    t = await table(c.docs, { archived: s.archived, pace: pacer(ctrl.signal, null) });
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.trSaving, { done: num(p.done || 0), total: num(p.total || t.length) })));
    const read = c.docs.filter((d) => d.read);
    const stem = read.length === 1 ? fileStem(read[0].name, { ext: /\.json$/i, fallback: 'board' }) : 'trello-boards';
    if (s.out === 'xlsx') {
      for (const sh of sheetsOf(t, summary(c.docs))) if (sh.rows.length + 1 > LIMITS.rows) throw new UserError(fmt(T.trRows, { sheet: sh.name, rows: num(sh.rows.length), limit: num(LIMITS.rows) }));
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(t, summary(c.docs), { fflate, pace });
      name = `${stem}.xlsx`;
    } else {
      const x = await csvBlob(t, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}-cards.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.trSaveStopped);
    if (e instanceof RangeError) throw new UserError(T.trMemoryAll);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, (s.out === 'xlsx'
    ? fmt(T.trDoneXlsx, { out: name, rows: num(t.length), items: num(t.items.length), comments: num(t.comments.length) })
    : fmt(T.trDoneCsv, { out: name, rows: num(t.length), cols: num(t.header.length) }) + ' ' + (s.bom ? T.trDoneCsvBom : T.trDoneCsvNoBom))));
  const { first, rest } = notesFor(c, t, s);
  for (const x of [...first, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  note(T.trDatesSaid);
  if (t.comments.length || c.docs.some((d) => d.read && d.read.counts.comments)) note(T.trCommentsSaid);
}));
