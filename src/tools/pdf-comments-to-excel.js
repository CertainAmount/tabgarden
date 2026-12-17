import { T, el, fmt, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, unlockLink } from '../common.js';
import { loadPdfjs, unloadPdfjs, docOptions, hasEncrypt, onFontMissing } from '../pdf-preview.js';
import { readComments, LIMITS as READ } from '../pdf-comments-read.js';
import { pacer, StopError, progressLine, begun, clip } from '../heavy.js';
import { table, summary, cellText, csvBlob, xlsxBlob, longCells, SAY_FLAGS, SAY_COUNTS, MARKED_HEAD, notesPlan, notesText, notesBlob, NOTE_SAY } from '../pdf-comments-sheet.js';
import { LIMITS } from '../csv-excel.js';

// One or more PDFs. Choosing reads their comments at once (PDF.js parses in its worker; the text under each mark is
// placed on this thread from PDF.js's drawing list, only for pages with such marks, a slice at a time so the page keeps
// drawing and Stop answers) and shows the first rows of the table with the current choices; Start writes the whole
// table as one .xlsx or CSV. While reading and saving, a line counts how far it is and Stop ends the work (the shared
// line, Stop and slice pacer of src/heavy.js). Every value from a file reaches the page as text (textContent through
// el()), never as HTML. The two Notes choices of Save as show the start of the notes (the highlighted text page by
// page, src/pdf-comments-sheet.js notesPlan/notesText) instead of the table, and Copy highlights puts the whole notes on
// the clipboard (Markdown when Notes: Markdown is chosen, else plain text).
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
if (window.requestIdleCallback) requestIdleCallback(() => loadPdfjs().catch(() => {}), { timeout: 4000 }); else setTimeout(() => loadPdfjs().catch(() => {}), 200);

// NOTES: characters of the notes shown before Start; COPY: characters Copy highlights puts on the clipboard at once (set,
// not measured, as the other Copy buttons of this site: longer notes are saved as a file)
const ROWS = 50, CELL = 160, MAX_BYTES = 256 << 20, TIME = 180000, NOTES = 20000;
const COPY = 5000000;
const isNotes = (out) => out === 'md' || out === 'txt';
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
let current = null; // { files, reading, error, docs: [{ name, read }], skipped: [sentences], fonts, ctrl, stopped, line }
let fontsMissing = false;
onFontMissing(() => { fontsMissing = true; });
// The glyphs of the 14 standard fonts are not needed to place letters (PDF.js has their widths built in), so their font
// files are not fetched; character maps (for CJK fonts) still are, from this site.
class NoFontData { async fetch() { throw new Error('standard font files are not needed to read text'); } }
// the AbortController of the copy being written (choosing other files stops it too); declared before filePicker, which
// can call choose() while this module is still running (a file chosen before the script loaded)
let saving = null;
let notesShown = 0; // (the drawings of the list: the notes are drawn after an await, see listNotes)
// (readings and savings running, and those ended by Stop or by choosing other files: src/heavy.js begun(), read by the tests)
const readingLine = (f, i, n, s) => {
  if (!s.pages) return fmt(T.pcProgressOpen, { file: f.name, i: num(i + 1), n: num(n) });
  const at = fmt(T.pcProgress, { file: f.name, i: num(i + 1), n: num(n), page: num(s.page || 0), pages: num(s.pages || 0) });
  if (s.what === 'letters') return at + fmt(T.pcProgressLetters, { n: num(s.done || 0) });
  if (s.what === 'marks' && s.total > 1) return at + fmt(T.pcProgressMarks, { done: num(s.done || 0), total: num(s.total) });
  return at;
};

// a file the reader refused, in words: each code its sentence, with the limit it is over
const REFUSE = { password: 'errPassword', damaged: 'errBadPdf', 'too-many': 'pcMany', 'text-too-long': 'pcTextLimit', 'damaged-large': 'pcDamagedLarge', 'letters-too-many': 'pcLettersLimit', empty: 'errEmpty', 'not-pdf': 'pcNotPdf' };
const refusal = (file, code) => fmt(T[REFUSE[code] || 'errBadPdf'], { file, mib: num(READ.text / 1048576), unsafe: num(READ.unsafeBytes / 1048576), letters: num(READ.letters), limit: num(READ.comments) });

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
    if (current === c && c.line) c.line.say(readingLine(f, i, n, { page: 0, pages: 0 }), true);
    const read = await readComments(lib.pdfjs, bytes, { worker: lib.worker, ...docOptions(true), StandardFontDataFactory: NoFontData }, READ,
      { signal: ctrl.signal, onProgress: (s) => { if (current === c && c.line) c.line.say(readingLine(f, i, n, s), s.what === 'page' && s.pages > 0 && s.page === s.pages); } }); // (the last page's line at once)
    if (read.error && read.error.code === 'stopped') {
      if (timedOut) { await unloadPdfjs(); return { refuse: fmt(T.pcTime, { file: f.name }) }; }
      return { stopped: true };
    }
    if (read.error) return { refuse: refusal(f.name, read.error.code), locked: read.error.code === 'password' };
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

// The notes say what the table says in their own words where the table's sentence names its columns or rows, and leave
// out what the notes do not show (the hyphen taken out: the notes keep it, said below; author names missing: a comment
// is put without one; dates)
const NOTE_SKIP = ['hyphen-joined', 'no-author', 'date-no-zone', 'date-unread'];
const NOTE_KEYS = { 'no-text-page': 'pcNoteNoTextPage', 'no-text-under': 'pcNoteNoTextUnder', unmapped: 'pcNoteUnmapped', 'parent-missing': 'pcNoteParent', stateRows: 'pcNoteStates' };
// What is said about the files: first what the copy leaves out or changes, then what is good to know (SAY_FLAGS and
// SAY_COUNTS in src/pdf-comments-sheet.js: every count of the reader has its sentence)
function notesFor(c, t, s) {
  const first = [], rest = [...c.skipped], check = [], several = c.docs.length > 1, notes = isNotes(s.out);
  const plan = notes ? notesPlan(c.docs) : null;
  c.docs.forEach(({ name, read }, i) => {
    const at = several ? fmt(T.pcIn, { file: plan ? plan[i].title : name }) : '';
    if (!read.comments.length) { rest.push(at + T.pcNone); }
    for (const [flag, key, lead] of SAY_FLAGS) {
      if (notes && NOTE_SKIP.includes(flag)) continue;
      const n = read.comments.filter((x) => (flag === 'no-author' ? !x.author.trim() : flag === 'date-no-zone' ? x.mod && x.mod.zone === 'none' : flag === 'date-unread' ? (x.mod && x.mod.zone === 'bad') || (x.created && x.created.zone === 'bad') : x.flags.includes(flag))).length;
      if (n) (lead ? first : rest).push(at + fmt(T[(notes && NOTE_KEYS[flag]) || key], { n: num(n), checks: num(READ.checks), glyphs: num(READ.glyphsPerPage) }));
    }
    for (const [field, key, lead] of SAY_COUNTS) {
      const v = field === 'stateRows' ? read.stateRows : field === 'raw' ? (read.raw ? 0 : 1) : read.counts[field];
      if (v) (lead ? first : rest).push(at + fmt(T[(notes && NOTE_KEYS[field]) || key], { n: num(v), of: num(read.counts.textPages), glyphs: num(READ.glyphsPerPage), kinds: read.counts.otherKinds.map(([k, x]) => `${k} ${num(x)}`).join(', ') }));
    }
    if (notes) for (const [k, , key, lead] of NOTE_SAY) if (plan[i].said[k]) (key === 'pcNoteUnsure' ? check : lead ? first : rest).push(at + fmt(T[key], { n: num(plan[i].said[k]), g: num(READ.layoutLetters) }));
  });
  if (c.fonts) first.push(T.pcFonts);
  if (s.out === 'xlsx' && t) { const long = longCells(t); if (long.length) first.push(fmt(T.pcLong, { n: num(long.length), rows: long.slice(0, 5).join(', ') + (long.length > 5 ? fmt(T.pcAndMore, { n: num(long.length - 5) }) : '') })); }
  return { first: [...new Set(first)], rest: [...new Set(rest)], check: [...new Set(check)] };
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'pc-progress', stopId: 'pc-stop', stopLabel: T.pcStop, stopClass: 'btn small', onStop: () => { if (current === c) c.ctrl.abort(); } });
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.pcReading, { file: c.files.map((f) => f.name).join(', ') })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const out = el('select', { id: 'pc-out' }, el('option', { value: 'xlsx' }, T.pcOutXlsx), el('option', { value: 'csv' }, T.pcOutCsv), el('option', { value: 'md' }, T.pcOutMd), el('option', { value: 'txt' }, T.pcOutTxt));
  const copied = el('p', { class: 'hint', id: 'pc-copied', 'aria-live': 'polite' });
  const copy = el('button', { type: 'button', class: 'btn', id: 'pc-copy' }, T.pcCopy);
  copy.addEventListener('click', () => copyNotes(c, copied));
  const view = el('select', { id: 'pc-view' }, el('option', { value: 'flat' }, T.pcViewFlat), el('option', { value: 'thread' }, T.pcViewThread));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.pcOutLabel, ' ', out),
    el('label', { class: 'cx-wrap', id: 'pc-view-label' }, T.pcViewLabel, ' ', view),
    el('label', { class: 'cx-check', id: 'pc-bom-label' }, el('input', { id: 'pc-bom', type: 'checkbox', checked: true }), el('span', {}, T.pcBom)),
    el('div', { class: 'pc-copy' }, copy, copied),
    el('div', { class: 'cx-list', id: 'pc-list', 'aria-live': 'polite' }));
  list();
}
// Copy highlights: the whole notes of the files for the choice of Save as (Markdown for Notes: Markdown, else plain
// text) and what is said once they are copied, or only the sentence of why they are not
async function notesCopy(docs, out) {
  const md = out === 'md';
  const t = await notesText(notesPlan(docs), { md, limit: COPY });
  if (t.cut || t.length > COPY) return { say: fmt(T.pcCopyLong, { n: num(COPY) }) };
  if (!t.total) return { say: fmt(T.pcNotesNone, { file: docs.map((d) => d.name).join(', ') }) };
  const text = t.parts.join('');
  return { text, say: fmt(t.total === 1 ? T.pcCopiedOne : T.pcCopied, { n: num(t.total), as: md ? T.pcAsMd : T.pcAsTxt, chars: num(text.length) }) };
}
// …put on the clipboard, said next to the button
async function copyNotes(c, saidAt) {
  saidAt.textContent = '';
  const r = await notesCopy(c.docs, settings().out);
  if (r.text == null) { saidAt.textContent = r.say; return; }
  try {
    await navigator.clipboard.writeText(r.text);
    saidAt.textContent = r.say;
  } catch { saidAt.textContent = T.pcCopyFail; }
}

function list() {
  const c = current, s = settings();
  for (const [id, show] of [['pc-view-label', !isNotes(s.out)], ['pc-bom-label', s.out === 'csv' || s.out === 'xlsx']]) { const e = document.getElementById(id); if (e) e.hidden = !show; }
  const said = document.getElementById('pc-copied');
  if (said) said.textContent = '';
  const mine = ++notesShown; // (a slower drawing of the notes for an earlier choice is dropped)
  if (isNotes(s.out)) { listNotes(c, s, mine); return; }
  const t = table(c.docs, { view: s.view }), sum = summary(c.docs);
  const files = c.docs.length === 1 ? c.docs[0].name : fmt(T.pcFiles, { n: num(c.docs.length) });
  const kids = [];
  const { first, rest } = notesFor(c, t, s);
  if (first.length) kids.push(el('div', { id: 'pc-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'pc-summary' }, fmt(T.pcSummary, { files, total: num(sum.total), replies: sum.replies === 1 ? T.pcReplyOne : fmt(T.pcReplies, { n: num(sum.replies) }), marks: num(sum.marks), status: num(sum.status), authors: sum.authors.length === 1 ? T.pcAuthorOne : fmt(T.pcAuthors, { n: num(sum.authors.length) }) })));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (!t.length) { kids.push(el('p', { class: 'cx-err' }, fmt(T.pcNothing, { file: c.docs.map((d) => d.name).join(', ') }))); document.getElementById('pc-list').replaceChildren(...kids); return; }
  const cell = (v) => clip(v, CELL).text;
  const shown = t.rows.slice(0, ROWS).map((r) => r.map(cellText));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'pc-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'pc-cap' }, fmt(t.length > ROWS ? T.pcCaptionMore : T.pcCaption, { n: num(Math.min(ROWS, t.length)), total: num(t.length) })),
    el('thead', {}, el('tr', {}, ...t.header.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row) => el('tr', {}, ...row.map((v) => el('td', {}, cell(v)))))))));
  kids.push(el('p', { class: 'hint', id: 'pc-scroll', hidden: '' }, fmt(T.pcScroll, { n: num(t.header.length) })));
  document.getElementById('pc-list').replaceChildren(...kids);
  scrollHint();
}
// the start of the notes, as they will be saved (only the drawing for the latest choice is put on the page)
async function listNotes(c, s, mine) {
  const plan = notesPlan(c.docs);
  const t = await notesText(plan, { md: s.out === 'md', limit: NOTES });
  if (mine !== notesShown || current !== c) return;
  const at = document.getElementById('pc-list');
  if (!at) return;
  // the count and the pages whose order to check in view; the other sentences (what is left out, kept as printed,
  // ordered by columns) folded under them: the same sentences end the saved notes (About these notes)
  const kids = [];
  const { first, rest, check } = notesFor(c, null, s);
  // (nothing to put in: that sentence in place of the count of nothing)
  kids.push(t.total ? el('p', { class: 'hint', id: 'pc-summary' }, notesSummary(c.docs, plan)) : el('p', { class: 'cx-err' }, fmt(T.pcNotesNone, { file: c.docs.map((d) => d.name).join(', ') })));
  for (const x of check) kids.push(el('p', { class: 'hint pc-check' }, x));
  if (first.length + rest.length) kids.push(el('details', { class: 'pc-more', id: 'pc-more' }, el('summary', {}, fmt(T.pcNotesMore, { n: num(first.length + rest.length) })),
    ...(first.length ? [el('div', { id: 'pc-first' }, ...first.map((x) => el('p', { class: 'hint' }, x)))] : []), ...rest.map((x) => el('p', { class: 'hint' }, x))));
  if (t.total) {
    const text = clip(t.parts.join(''), NOTES);
    kids.push(el('div', { class: 'pc-notes', 'data-result-preview': 'text' },
      el('p', { class: 'hint', id: 'pc-notes-cap' }, t.cut || text.cut ? fmt(T.pcNotesCaptionMore, { n: num(NOTES) }) : T.pcNotesCaption),
      el('pre', { tabindex: '0', role: 'region', 'aria-labelledby': 'pc-notes-cap', id: 'pc-notes' }, text.text)));
  }
  at.replaceChildren(...kids);
}
// a.pdf: 1 marked passage and 2 other comments go into the notes… (plan: notesPlan of the files)
function notesSummary(docs, plan) {
  const files = docs.length === 1 ? docs[0].name : fmt(T.pcFiles, { n: num(docs.length) });
  const marks = plan.reduce((a, f) => a + f.said.marks, 0), other = plan.reduce((a, f) => a + f.said.other, 0);
  return fmt(T.pcNotesSummary, { files, marks: marks === 1 ? T.pcMarkOne : fmt(T.pcMarks, { n: num(marks) }), other: other === 1 ? T.pcOtherOne : fmt(T.pcOthers, { n: num(other) }) });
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
    const end = begun();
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
    end(!!c.stopped);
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
  if (c.error) throw new UserError(c.error, undefined, c.locked ? unlockLink() : undefined);
  const s = settings(), t = table(c.docs, { view: s.view });
  const names = c.docs.map((d) => d.name), stem = names.length === 1 ? baseName(names[0]) : 'pdf', out = names.length === 1 ? `${stem}-comments` : 'pdf-comments';
  if (!t.length) throw new UserError(fmt(T.pcNothing, { file: names.join(', ') }));
  if (isNotes(s.out)) return saveNotes(c, s, names, note);
  let blob, name, formulas = 0;
  const ctrl = (saving = new AbortController()), end = begun();
  // the line and Stop are there only while saving (a .btn shows even when hidden)
  const line = progressLine({ id: 'pc-save-progress', stopId: 'pc-save-stop', stopLabel: T.pcStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  line.say(fmt(T.pcSaving, { done: '0', total: num(t.length) }), true);
  document.getElementById('pc-list')?.append(line.box);
  const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.pcSaving, { done: num(p.done || 0), total: num(t.length) })));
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
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.length === 1 ? T.pcDoneOne : T.pcDone, { out: name, n: num(t.length), cols: num(t.header.length) }) + ' ' + (s.out === 'xlsx' ? T.pcDoneXlsx : s.bom ? T.pcDoneCsvBom : T.pcDoneCsv)));
  const { first, rest } = notesFor(c, t, s);
  for (const x of [...first, ...rest]) note(x);
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (t.header.includes(MARKED_HEAD)) note(T.pcMarkedSaid);
}));

// what is said under the saved notes
const notesDone = (name, total, md) => fmt(total === 1 ? T.pcDoneNotesOne : T.pcDoneNotes, { out: name, n: num(total) }) + ' ' + (md ? T.pcDoneMd : T.pcDoneTxt);
// Start with a Notes choice: the notes as .md or .txt, written a slice at a time with the counted line and Stop
async function saveNotes(c, s, names, note) {
  const md = s.out === 'md', plan = notesPlan(c.docs);
  const name = `${names.length === 1 ? baseName(names[0]) : 'pdf'}-highlights.${md ? 'md' : 'txt'}`;
  const total = plan.reduce((a, f) => a + f.pages.reduce((b, p) => b + p.entries.length, 0), 0);
  if (!total) throw new UserError(fmt(T.pcNotesNone, { file: names.join(', ') }));
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'pc-save-progress', stopId: 'pc-save-stop', stopLabel: T.pcStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  line.say(fmt(T.pcSavingNotes, { done: '0', total: num(total) }), true);
  document.getElementById('pc-list')?.append(line.box);
  const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.pcSavingNotes, { done: num(p.done || 0), total: num(total) })));
  let blob;
  try { blob = notesBlob(await notesText(plan, { md, pace }), md); } catch (e) {
    if (e instanceof StopError) throw new UserError(T.pcSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, notesDone(name, total, md)));
  const { first, rest, check } = notesFor(c, null, s);
  for (const x of [...check, ...first, ...rest]) note(x);
}
