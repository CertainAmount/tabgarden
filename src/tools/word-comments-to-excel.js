import { T, el, fmt, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError } from '../common.js';
import { table, summary, cellText, csvBlob, xlsxBlob, longCells, PAGE_HEAD } from '../word-comments-sheet.js';
import { LIMITS } from '../csv-excel.js';
import { pagesWord } from '../word-pages.js';

// One or more Word documents. Choosing reads them at once, in a worker (src/word-comments-worker.js), and shows the
// first rows of the table with the current choices; Start writes the whole table as one .xlsx or CSV. Every value
// from a file reaches the page as text (textContent through el()), never as HTML.
preloadZip(); // fflate: writes the .xlsx; fetched when idle after load, so the page still works offline later
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));

const ROWS = 50, CELL = 160, MAX_BYTES = 256 << 20, TIME = 180000;
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
let current = null; // { files, reading, error, docs: [{ name, read }], skipped: [sentences] }

// ---------- the worker ----------
let worker = null, seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../word-comments-worker.js'), { type: 'module' });
  w.onmessage = (e) => { const d = e.data || {}; const p = waiting.get(d.id); if (p) { waiting.delete(d.id); clearTimeout(p.timer); p.done(d.read); } };
  w.onerror = (e) => { e.preventDefault(); for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ error: { code: 'engine' } }); } drop(w); };
  return (worker = w);
}
function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
function readInWorker(bytes) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) { drop(w); done({ error: { code: 'time' } }); } }, TIME);
    waiting.set(id, { done, timer });
    w.postMessage({ id, bytes }, [bytes]);
  });
}
// the worker is started once the page is idle, so choosing a file does not wait for it
if (window.requestIdleCallback) requestIdleCallback(() => getWorker(), { timeout: 4000 }); else setTimeout(() => getWorker(), 200);

// a refusal of the reader, in words
function refusal(name, e) {
  const k = { empty: 'wcEmpty', doc: 'wcDoc', encrypted: 'wcEncrypted', 'cfb-other': 'wcCfb', rtf: 'wcRtf', xml: 'wcXml', other: 'wcNotZip', xlsx: 'wcXlsx', pptx: 'wcPptx', odf: 'wcOdf', 'not-word': 'wcNotWord', dtd: 'wcDtd', 'too-big': 'wcBig', 'too-many': 'wcMany', 'too-deep': 'wcDeep', cut: 'wcCut', damaged: 'wcDamaged', unsupported: 'wcDamaged', time: 'wcTime', engine: 'wcEngine' }[e.code] || 'wcDamaged';
  return fmt(T[k], { file: name, mib: num(MAX_BYTES / 1048576) });
}
const settings = () => ({
  out: document.getElementById('wc-out')?.value || 'xlsx',
  view: document.getElementById('wc-view')?.value || 'flat',
  hide: !!document.getElementById('wc-hide')?.checked,
  bom: document.getElementById('wc-bom') ? document.getElementById('wc-bom').checked : true,
});
const tableOf = (c, s) => table(c.docs, { view: s.view, hideResolved: s.hide });

// a page note with its counts (1 page / N pages: src/word-pages.js pagesWord)
const pageNote = (say, pg) => fmt(say, { countedPages: pagesWord(pg.counted, num(pg.counted)), stored: num(pg.stored) });

// What is said about the files: the page column first (as asked for most), then the rest
function notesFor(c, t, s) {
  const pages = [], rest = [...c.skipped], several = c.docs.length > 1;
  for (const { name, read } of c.docs) {
    const at = several ? fmt(T.wcIn, { file: name }) : '';
    const n = read.comments.length;
    if (!n) { rest.push(at + (read.hasPart ? T.wcNoneEmpty : T.wcNone)); continue; }
    const pg = read.pages, body = read.comments.some((x) => x.where === 'body' || x.where === 'table');
    const say = { 'no-marks': T.wcPagesNone, 'no-count': T.wcPagesUnchecked, mismatch: T.wcPagesOff }[pg.mode];
    if (body && say) pages.push(at + pageNote(say, pg));
    const count = (k) => read.comments.filter((x) => x.flags.includes(k)).length;
    const tell = (key, v) => { if (v) rest.push(at + fmt(T[key], { n: num(v) })); };
    tell('wcFlagNowhere', count('not-in-document'));
    tell('wcFlagPoint', count('no-range'));
    tell('wcFlagDeleted', count('deleted-text') + count('on-deleted') - read.comments.filter((x) => x.flags.includes('deleted-text') && x.flags.includes('on-deleted')).length);
    tell('wcFlagInserted', count('inserted-text'));
    tell('wcFlagDup', count('duplicate-id'));
    tell('wcFlagNoAuthor', count('no-author'));
    tell('wcFlagParent', count('parent-missing'));
    tell('wcFlagLoop', count('reply-loop'));
    tell('wcFlagDate', count('date-unread'));
    tell('wcFlagPlaceholder', count('placeholder'));
    tell('wcFlagObjects', count('comment-objects'));
    tell('wcFlagSymbols', count('comment-symbols'));
    tell('wcOrphans', read.orphanMarks);
    const outside = read.comments.filter((x) => !['body', 'table', ''].includes(x.where)).length;
    tell('wcOutside', outside);
  }
  if (s.out === 'xlsx') { const long = longCells(t); if (long.length) rest.push(fmt(T.wcLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? ' …' : '') })); }
  return { pages: [...new Set(pages)], rest: [...new Set(rest)] };
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.wcReading, { file: c.files.map((f) => f.name).join(', ') }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const out = el('select', { id: 'wc-out' }, el('option', { value: 'xlsx' }, T.wcOutXlsx), el('option', { value: 'csv' }, T.wcOutCsv));
  const view = el('select', { id: 'wc-view' }, el('option', { value: 'flat' }, T.wcViewFlat), el('option', { value: 'thread' }, T.wcViewThread));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.wcOutLabel, ' ', out),
    el('label', { class: 'cx-wrap' }, T.wcViewLabel, ' ', view),
    el('label', { class: 'cx-check' }, el('input', { id: 'wc-hide', type: 'checkbox' }), el('span', {}, T.wcHide)),
    el('label', { class: 'cx-check' }, el('input', { id: 'wc-bom', type: 'checkbox', checked: true }), el('span', {}, T.wcBom)),
    el('div', { class: 'cx-list', id: 'wc-list', 'aria-live': 'polite' }));
  list();
}
function list() {
  const c = current, s = settings();
  const t = tableOf(c, s), sum = summary(c.docs);
  const files = c.docs.length === 1 ? c.docs[0].name : fmt(T.wcFiles, { n: num(c.docs.length) });
  const kids = [];
  const { pages, rest } = notesFor(c, t, s);
  if (pages.length) kids.push(el('div', { class: 'wc-pages', id: 'wc-pages' }, ...pages.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'wc-summary' }, fmt(T.wcSummary, { files, total: num(sum.total), replies: sum.replies === 1 ? T.wcReplyOne : fmt(T.wcReplies, { n: num(sum.replies) }), resolved: num(sum.resolved), open: num(sum.open), authors: sum.authors.length === 1 ? T.wcAuthorOne : fmt(T.wcAuthors, { n: num(sum.authors.length) }) })));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (!t.length) { kids.push(el('p', { class: 'cx-err' }, sum.total ? T.wcAllHidden : fmt(T.wcNothing, { file: c.docs.map((d) => d.name).join(', ') }))); document.getElementById('wc-list').replaceChildren(...kids); return; }
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const shown = t.rows.slice(0, ROWS).map((r) => r.map(cellText));
  kids.push(el('div', { class: 'cx-table wc-table', role: 'region', 'aria-labelledby': 'wc-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'wc-cap' }, fmt(t.length > ROWS ? T.wcCaptionMore : T.wcCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, ...t.header.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row, i) => el('tr', { class: t.levels[i] ? 'wc-reply' : '' }, ...row.map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'wc-scroll', hidden: '' }, fmt(T.wcScroll, { n: num(t.header.length) })));
  document.getElementById('wc-list').replaceChildren(...kids);
  scrollHint();
}
// a line under the table when it is wider than its box (on a phone, always): the table scrolls sideways
function scrollHint() {
  const box = document.querySelector('#wc-list .cx-table'), hint = document.getElementById('wc-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^wc-/.test(e.target.id)) list(); });

async function choose(files) {
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, skipped: [] };
  current = c; draw();
  c.ready = (async () => {
    try {
      const docs = [], errs = [];
      for (const f of files) {
        if (f.size > MAX_BYTES) { errs.push(refusal(f.name, { code: 'too-big' })); continue; } // before it is read into memory
        const read = await readInWorker(await f.arrayBuffer());
        if (read.error) errs.push(refusal(f.name, read.error)); else docs.push({ name: f.name, read });
      }
      if (!docs.length) throw new UserError(errs.join(' '));
      c.docs = docs; c.skipped = errs.map((x) => fmt(T.wcLeftOut, { why: x }));
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.wcDamaged, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-word.document.macroEnabled.12,application/vnd.openxmlformats-officedocument.wordprocessingml.template,application/vnd.ms-word.template.macroEnabled.12,application/msword,.docx,.docm,.dotx,.dotm,.doc', multiple: true, reorder: false, skipped: T.wcSkippedType, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), t = tableOf(c, s);
  const names = c.docs.map((d) => d.name), stem = names.length === 1 ? baseName(names[0]) : 'word', out = names.length === 1 ? `${stem}-comments` : 'word-comments'; // several files: word-comments.xlsx
  if (!t.length) throw new UserError(summary(c.docs).total ? T.wcAllHidden : fmt(T.wcNothing, { file: names.join(', ') }));
  let blob, name, formulas = 0;
  if (s.out === 'xlsx') {
    if (t.length + 1 > LIMITS.rows) throw new UserError(fmt(T.wcRows, { rows: num(t.length), limit: num(LIMITS.rows) }));
    let fflate;
    try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
    blob = await xlsxBlob(t, summary(c.docs), { fflate, name: names.length === 1 ? stem : 'Comments' });
    name = `${out}.xlsx`;
  } else {
    const x = csvBlob(t, { bom: s.bom }); blob = x.blob; formulas = x.formulas;
    name = `${out}.csv`;
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.wcDoneOne : T.wcDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? T.wcDoneXlsx : s.bom ? T.wcDoneCsvBom : T.wcDoneCsv)));
  const { pages, rest } = notesFor(c, t, s);
  for (const x of [...pages, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (t.rows.some((r) => r[t.header.indexOf(PAGE_HEAD)] !== '')) note(T.wcPagesSaid);
}));
