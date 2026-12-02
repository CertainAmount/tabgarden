import { T, el, fmt, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, unlockLink } from '../common.js';
import { loadPdfjs, unloadPdfjs, docOptions, hasEncrypt, onFontMissing } from '../pdf-preview.js';
import { readComments, pacer, StopError, LIMITS as READ } from '../pdf-comments-read.js';
import { table, summary, cellText, csvBlob, xlsxBlob, longCells, SAY_FLAGS, SAY_COUNTS, MARKED_HEAD } from '../pdf-comments-sheet.js';
import { LIMITS } from '../csv-excel.js';

// One or more PDFs. Choosing reads their comments at once (PDF.js parses in its worker; the text under each mark is
// placed on this thread from PDF.js's drawing list, only for pages with such marks, a slice at a time so the page keeps
// drawing and Stop answers) and shows the first rows of the table with the current choices; Start writes the whole
// table as one .xlsx or CSV. While reading and saving, a line counts how far it is and Stop ends the work. Every value
// from a file reaches the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
if (window.requestIdleCallback) requestIdleCallback(() => loadPdfjs().catch(() => {}), { timeout: 4000 }); else setTimeout(() => loadPdfjs().catch(() => {}), 200);

const ROWS = 50, CELL = 160, MAX_BYTES = 256 << 20, TIME = 180000, SAY_EVERY = 100;
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
let current = null; // { files, reading, error, docs: [{ name, read }], skipped: [sentences], fonts, ctrl, stopped }
let fontsMissing = false;
onFontMissing(() => { fontsMissing = true; });
// The glyphs of the 14 standard fonts are not needed to place letters (PDF.js has their widths built in), so their font
// files are not fetched; character maps (for CJK fonts) still are, from this site.
class NoFontData { async fetch() { throw new Error('standard font files are not needed to read text'); } }
// how many readings are running and how many ended by Stop or by choosing other files (read by the tests)
let active = 0, stoppedReads = 0;
// the AbortController of the copy being written (choosing other files stops it too); declared before filePicker, which
// can call choose() while this module is still running (a file chosen before the script loaded)
let saving = null;
const mark = () => { opts.dataset.pcActive = String(active); opts.dataset.pcStopped = String(stoppedReads); };

// the line that counts how far reading or saving is: at most every SAY_EVERY ms, and the latest count is shown when that
// time is up (none is dropped for good)
let saidAt = 0, later = null, waiting = null;
function say(id, text, now = false) {
  const show = () => { saidAt = Date.now(); later = null; const p = document.getElementById(id); if (p) p.textContent = text; };
  waiting = { id, text };
  if (now || Date.now() - saidAt >= SAY_EVERY) { clearTimeout(later); show(); return; }
  if (!later) later = setTimeout(() => { const w = waiting; later = null; if (w) say(w.id, w.text, true); }, SAY_EVERY - (Date.now() - saidAt));
}
const readingLine = (f, i, n, s) => {
  if (!s.pages) return fmt(T.pcProgressOpen, { file: f.name, i: num(i + 1), n: num(n) });
  const at = fmt(T.pcProgress, { file: f.name, i: num(i + 1), n: num(n), page: num(s.page || 0), pages: num(s.pages || 0) });
  if (s.what === 'letters') return at + fmt(T.pcProgressLetters, { n: num(s.done || 0) });
  if (s.what === 'marks' && s.total > 1) return at + fmt(T.pcProgressMarks, { done: num(s.done || 0), total: num(s.total) });
  return at;
};

async function readOne(f, i, n, c) {
  if (!f.size) return { refuse: fmt(T.errEmpty, { file: f.name }) };
  if (f.size > MAX_BYTES) return { refuse: fmt(T.pcBig, { file: f.name, mib: num(MAX_BYTES / 1048576) }) };
  const ctrl = new AbortController(), off = () => ctrl.abort();
  c.ctrl.signal.addEventListener('abort', off);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, TIME);
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) return { refuse: fmt(T.pcNotPdf, { file: f.name }) };
    if (await hasEncrypt(f)) return { refuse: fmt(T.errEncrypted, { file: f.name }), locked: true };
    let lib;
    try { lib = await loadPdfjs(); } catch (e) { return { refuse: T.pcEngine }; }
    say('pc-progress', readingLine(f, i, n, { page: 0, pages: 0 }), true);
    const read = await readComments(lib.pdfjs, bytes, { worker: lib.worker, ...docOptions(true), StandardFontDataFactory: NoFontData }, READ,
      { signal: ctrl.signal, onProgress: (s) => { if (current === c) say('pc-progress', readingLine(f, i, n, s)); } });
    if (read.error && read.error.code === 'stopped') {
      if (timedOut) { await unloadPdfjs(); return { refuse: fmt(T.pcTime, { file: f.name }) }; }
      return { stopped: true };
    }
    if (read.error) {
      const k = { password: 'errPassword', damaged: 'errBadPdf', 'too-many': 'pcMany', 'text-too-long': 'pcTextLimit', 'damaged-large': 'pcDamagedLarge', 'letters-too-many': 'pcLettersLimit', empty: 'errEmpty', 'not-pdf': 'pcNotPdf' }[read.error.code] || 'errBadPdf';
      return { refuse: fmt(T[k], { file: f.name, mib: num(READ.text / 1048576), unsafe: num(READ.unsafeBytes / 1048576), letters: num(READ.letters) }), locked: read.error.code === 'password' };
    }
    return { read };
  } catch (e) {
    // anything else about this file (the reader is written not to throw; this keeps the other files readable if it does)
    console.warn(e);
    return { refuse: fmt(T.errBadPdf, { file: f.name }) };
  } finally {
    clearTimeout(timer);
    c.ctrl.signal.removeEventListener('abort', off);
  }
}

const settings = () => ({
  out: document.getElementById('pc-out')?.value || 'xlsx',
  view: document.getElementById('pc-view')?.value || 'flat',
  bom: document.getElementById('pc-bom') ? document.getElementById('pc-bom').checked : true,
});

// What is said about the files: first what the copy leaves out or changes, then what is good to know (SAY_FLAGS and
// SAY_COUNTS in src/pdf-comments-sheet.js: every count of the reader has its sentence)
function notesFor(c, t, s) {
  const first = [], rest = [...c.skipped], several = c.docs.length > 1;
  for (const { name, read } of c.docs) {
    const at = several ? fmt(T.pcIn, { file: name }) : '';
    if (!read.comments.length) { rest.push(at + T.pcNone); }
    for (const [flag, key, lead] of SAY_FLAGS) {
      const n = read.comments.filter((x) => (flag === 'no-author' ? !x.author.trim() : flag === 'date-no-zone' ? x.mod && x.mod.zone === 'none' : flag === 'date-unread' ? (x.mod && x.mod.zone === 'bad') || (x.created && x.created.zone === 'bad') : x.flags.includes(flag))).length;
      if (n) (lead ? first : rest).push(at + fmt(T[key], { n: num(n) }));
    }
    for (const [field, key, lead] of SAY_COUNTS) {
      const v = field === 'stateRows' ? read.stateRows : field === 'raw' ? (read.raw ? 0 : 1) : read.counts[field];
      if (v) (lead ? first : rest).push(at + fmt(T[key], { n: num(v), of: num(read.counts.textPages), kinds: read.counts.otherKinds.map(([k, x]) => `${k} ${num(x)}`).join(', ') }));
    }
  }
  if (c.fonts) first.push(T.pcFonts);
  if (s.out === 'xlsx') { const long = longCells(t); if (long.length) first.push(fmt(T.pcLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? fmt(T.pcAndMore, { n: num(long.length - 5) }) : '') })); }
  return { first: [...new Set(first)], rest: [...new Set(rest)] };
}

const stopButton = (id, onClick) => { const b = el('button', { type: 'button', class: 'btn small', id }, T.pcStop); b.addEventListener('click', onClick); return b; };
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) {
    opts.replaceChildren(
      el('p', { class: 'hint' }, fmt(T.pcReading, { file: c.files.map((f) => f.name).join(', ') })),
      el('p', { class: 'hint', id: 'pc-progress' }, ''),
      stopButton('pc-stop', () => { if (current === c) c.ctrl.abort(); }));
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const out = el('select', { id: 'pc-out' }, el('option', { value: 'xlsx' }, T.pcOutXlsx), el('option', { value: 'csv' }, T.pcOutCsv));
  const view = el('select', { id: 'pc-view' }, el('option', { value: 'flat' }, T.pcViewFlat), el('option', { value: 'thread' }, T.pcViewThread));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.pcOutLabel, ' ', out),
    el('label', { class: 'cx-wrap' }, T.pcViewLabel, ' ', view),
    el('label', { class: 'cx-check' }, el('input', { id: 'pc-bom', type: 'checkbox', checked: true }), el('span', {}, T.pcBom)),
    el('div', { class: 'cx-list', id: 'pc-list', 'aria-live': 'polite' }));
  list();
}
function list() {
  const c = current, s = settings();
  const t = table(c.docs, { view: s.view }), sum = summary(c.docs);
  const files = c.docs.length === 1 ? c.docs[0].name : fmt(T.pcFiles, { n: num(c.docs.length) });
  const kids = [];
  const { first, rest } = notesFor(c, t, s);
  if (first.length) kids.push(el('div', { id: 'pc-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'pc-summary' }, fmt(T.pcSummary, { files, total: num(sum.total), replies: sum.replies === 1 ? T.pcReplyOne : fmt(T.pcReplies, { n: num(sum.replies) }), marks: num(sum.marks), status: num(sum.status), authors: sum.authors.length === 1 ? T.pcAuthorOne : fmt(T.pcAuthors, { n: num(sum.authors.length) }) })));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (!t.length) { kids.push(el('p', { class: 'cx-err' }, fmt(T.pcNothing, { file: c.docs.map((d) => d.name).join(', ') }))); document.getElementById('pc-list').replaceChildren(...kids); return; }
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const shown = t.rows.slice(0, ROWS).map((r) => r.map(cellText));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'pc-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'pc-cap' }, fmt(t.length > ROWS ? T.pcCaptionMore : T.pcCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, ...t.header.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row) => el('tr', {}, ...row.map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'pc-scroll', hidden: '' }, fmt(T.pcScroll, { n: num(t.header.length) })));
  document.getElementById('pc-list').replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const box = document.querySelector('#pc-list .cx-table'), hint = document.getElementById('pc-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^pc-/.test(e.target.id)) list(); });

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) current.ctrl.abort(); // the reading of the files chosen before stops (not only its drawing)
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, skipped: [], ctrl: new AbortController() };
  current = c; draw();
  c.ready = (async () => {
    active++; mark();
    try {
      const docs = [], errs = [];
      fontsMissing = false;
      for (let i = 0; i < files.length; i++) {
        if (c.ctrl.signal.aborted) break;
        const r = await readOne(files[i], i, files.length, c);
        if (r.stopped) break;
        if (r.refuse) { errs.push(r.refuse); if (r.locked) c.locked = true; } else docs.push({ name: files[i].name, read: r.read });
      }
      if (c.ctrl.signal.aborted) { c.stopped = true; throw new UserError(T.pcStopped); }
      if (!docs.length) throw new UserError(errs.join(' '));
      c.docs = docs; c.skipped = errs.map((x) => fmt(T.pcLeftOut, { why: x })); c.fonts = fontsMissing;
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.errBadPdf, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    active--; if (c.stopped) stoppedReads++; mark();
    if (current === c) draw();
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
  if (c.error) throw new UserError(c.error, undefined, c.locked ? unlockLink() : undefined);
  const s = settings(), t = table(c.docs, { view: s.view });
  const names = c.docs.map((d) => d.name), stem = names.length === 1 ? baseName(names[0]) : 'pdf', out = names.length === 1 ? `${stem}-comments` : 'pdf-comments';
  if (!t.length) throw new UserError(fmt(T.pcNothing, { file: names.join(', ') }));
  let blob, name, formulas = 0;
  const ctrl = (saving = new AbortController());
  // the line and Stop are there only while saving (a .btn shows even when hidden)
  const line = el('p', { class: 'hint', id: 'pc-save-progress' }, fmt(T.pcSaving, { done: '0', total: num(t.length) }));
  const stop = stopButton('pc-save-stop', () => ctrl.abort());
  document.getElementById('pc-list')?.append(line, stop);
  const pace = pacer(ctrl.signal, (p) => say('pc-save-progress', fmt(T.pcSaving, { done: num(p.done || 0), total: num(t.length) })));
  try {
    if (s.out === 'xlsx') {
      if (t.length + 1 > LIMITS.rows) throw new UserError(fmt(T.pcRows, { rows: num(t.length), limit: num(LIMITS.rows) }));
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(t, summary(c.docs), { fflate, name: names.length === 1 ? stem : 'Comments', pace });
      name = `${out}.xlsx`;
    } else {
      const x = await csvBlob(t, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${out}.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.pcSaveStopped);
    throw e;
  } finally {
    saving = null;
    line.remove(); stop.remove();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.pcDoneOne : T.pcDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? T.pcDoneXlsx : s.bom ? T.pcDoneCsvBom : T.pcDoneCsv)));
  const { first, rest } = notesFor(c, t, s);
  for (const x of [...first, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (t.header.includes(MARKED_HEAD)) note(T.pcMarkedSaid);
}));
mark();
