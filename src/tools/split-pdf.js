import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, importAgain, afterLoad, baseName, pickOne, picked, UserError, unlockLink } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { workerJobs, progressLine, zipCounted, pacer, StopError } from '../heavy.js';
import { planOf, groupsOf, cutsOf, cutAt, rangesText, repeated, suggest, pagesPerFile, everyPages, byBookmarks, fileNames, zipName, leftLines, listNames, parseSize } from '../split-plan.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// ---------- the ways to split: one is chosen, and only its own fields are shown ----------
const opts = document.getElementById('options');
const wayBox = pickOne('sp-way', T.spWay, [['pages', T.spWayPages], ['every', T.spWayEvery], ['marks', T.spWayMarks], ['size', T.spWaySize]]);
const way = () => picked('sp-way', 'pages');
// Pages: a list of pages and ranges
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5' });
const each = el('input', { id: 'each', type: 'checkbox' });
ranges.setAttribute('aria-describedby', 'pages-hint');
// "One file per range": fills the field with three parts that fit the chosen file (1-4; 5-8; 9- for 12 pages), so the
// ";" form can be seen and edited instead of guessed; before a file is chosen, a general example
const perRange = el('button', { id: 'per-range', type: 'button', class: 'btn small', 'aria-describedby': 'pages-hint' }, T.spPerRange);
// Every so many pages
const every = el('input', { id: 'sp-every', type: 'text', inputmode: 'numeric', autocomplete: 'off', size: '4', value: '2', 'aria-describedby': 'sp-every-hint' });
// By bookmarks: nothing to type; the line says what the chosen file has
const marksLine = el('p', { id: 'sp-marks', class: 'hint', 'aria-live': 'polite' }, T.spMarksHint);
// By file size: a number and its unit, as Compress PDF's size limit; three common limits fill it in. The parts are found by
// saving them (src/pdf-size-split.js), so the page cannot say before Start which pages go together
const szInput = el('input', { id: 'sz-limit', type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', size: '6', 'aria-describedby': 'sz-help' });
const szUnit = el('select', { id: 'sz-unit', 'aria-label': T.szUnit }, el('option', { value: 'MB' }, 'MB'), el('option', { value: 'KB' }, 'KB'));
const szPresets = el('span', { class: 'sz-presets', role: 'group', 'aria-label': T.szPresets }, ...[10, 25, 50].map((v) => el('button', { type: 'button', class: 'btn small', 'data-mb': String(v) }, `${v} MB`)));
const boxes = {
  pages: el('div', { class: 'sp-way' }, el('label', {}, T.pages + ' ', ranges), perRange, el('label', {}, each, ' ' + T.eachPage), el('p', { id: 'pages-hint', class: 'hint' }, T.pagesHint)),
  every: el('div', { class: 'sp-way' }, el('label', {}, T.spEveryN + ' ', every), el('p', { id: 'sp-every-hint', class: 'hint' }, T.spEveryHint)),
  marks: el('div', { class: 'sp-way' }, marksLine),
  size: el('div', { class: 'sp-way' }, el('label', {}, T.szLimit + ' ', szInput, ' ', szUnit, ' ' + T.szPerFile), szPresets, el('p', { id: 'sz-help', class: 'hint' }, T.szHelp)),
};
opts.append(wayBox, ...Object.values(boxes));

// ---------- the chosen file, read in a worker ----------
// src/pdf-split-worker.js opens the file once, when it is chosen, and keeps it for Start: the page itself never holds a
// PDF library, so it keeps answering however long a file takes. A step pdf-lib does in one call (saving a very large part)
// says nothing meanwhile, hence the long wait before the worker is taken for dead.
const jobs = workerJobs(import.meta.resolve('../pdf-split-worker.js'), { quiet: 600000 });
afterLoad(() => jobs.warm());
const files = new WeakMap(); // file -> { key, got: { pages, marks } once read, wait: the job reading it }
let keys = 0;
const reading = new Set(); // who hears how many bytes are read
const openFile = (file) => {
  let f = files.get(file);
  if (!f) files.set(file, f = { key: ++keys, got: null, wait: null });
  if (f.got) return Promise.resolve({ done: f.got });
  return (f.wait ||= jobs.work({ what: 'open', key: f.key, file }, { onProgress: (p) => { for (const h of reading) h(p); } }).then((a) => { f.wait = null; if (a.done) f.got = a.done; return a; }));
};
const nf = (n) => n.toLocaleString('en-US');
const mb = (n) => (n / 1e6).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const readText = (file, p) => (p.total ? fmt(T.spReading, { file: file.name, done: mb(p.done), total: mb(p.total) }) : fmt(T.szReading, { file: file.name }));

perRange.addEventListener('click', async () => {
  const [file] = picker.files, a = file ? await openFile(file) : null;
  ranges.value = suggest(a && a.done ? a.done.pages : 0);
  each.checked = false; // with the box ticked every page would be its own file again
  showPlan();
  ranges.focus();
  ranges.setSelectionRange(ranges.value.length, ranges.value.length);
});

// Korean and Japanese keyboards type a full-width semicolon (；); pasted lines would be joined by the text field
// (it drops line breaks), so a pasted list of one range per line becomes ranges divided by ";"
ranges.addEventListener('paste', (e) => {
  const t = e.clipboardData && e.clipboardData.getData('text/plain');
  if (!t || !/[\r\n]/.test(t.trim())) return;
  e.preventDefault();
  const v = t.trim().split(/\s*[\r\n]+\s*/).filter(Boolean).join('; ');
  ranges.setRangeText(v, ranges.selectionStart, ranges.selectionEnd, 'end');
  ranges.dispatchEvent(new Event('input', { bubbles: true }));
});

// ---------- the plan ----------
// What Start would make of the choices for a file of n pages: { files, every, names, … } (src/split-plan.js), or { error }
// with the sentence Start would give. By size there is no plan before the parts are saved: null
function planNow(n, marks) {
  const w = way();
  if (w === 'size') return null;
  if (w === 'every') {
    const size = pagesPerFile(every.value);
    if (!size) return { error: fmt(T.spErrEvery, { text: every.value.trim() }) };
    if (size >= n) return { error: fmt(n === 1 ? T.spOnePage : T.spEveryAll, { n: nf(n), size: nf(size) }) };
    return { files: everyPages(n, size), every: size === 1 };
  }
  if (w === 'marks') {
    if (!marks.count) return { error: T.spNoMarks };
    const p = byBookmarks(marks, n);
    if (!p.files.length) return { error: T.spMarksNowhere };
    if (p.files.length === 1) return { error: fmt(T.spMarksOne, { title: p.titles[0] || T.spLNoName }) };
    return p;
  }
  const p = planOf(ranges.value, n, each.checked);
  if (p.none) return { error: fmt(T.errNoPages, { text: ranges.value.trim() }) };
  if (p.error) return { error: fmt(p.error.code === 'out' ? T.errRangeOut : T.spErrRange, p.error.info) };
  return p;
}

// ---------- the pages, with a mark to press between two of them ----------
// Once a file is chosen its pages are listed in order (the count read in the worker, as Start reads it). Between two
// pages sits a ✂ button: pressing it splits there, and the Pages field is rewritten as the parts ("1-3; 4-10; 11-12").
// Typing in the field (or ticking the box) moves the marks and the "File k" line under each page, so the field and
// the pages always say the same; Start reads the field as before. The small pictures are drawn with PDF.js from this
// site (src/result-preview.js, fetched when a file is chosen), only near the screen, and given back far from it, so a
// file of hundreds of pages stays light; offline before they were fetched, the pages show their numbers only.
const help = el('p', { id: 'sp-cut-help', class: 'hint' }, T.spCutHelp);
const planLine = el('p', { class: 'sp-plan', 'aria-live': 'polite' });
const cutNote = el('p', { class: 'hint sp-note', 'aria-live': 'polite' }); // why a ✂ cannot change anything, before or when it is pressed
const grid = el('ol', { class: 'sp-grid' });
const gridBox = el('div', { class: 'sp-pages', hidden: '' }, help, planLine, cutNote, grid);
// under Start (not among the options), so a long file's pages do not push the button down the page
(document.getElementById('run-hint') || document.getElementById('run')).after(gridBox);
let cards = [], gridFile = null, gridMarks = null, gridToken = 0, doc = null, lazy = null, focusAt = 0;
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
function showPlan() {
  const n = cards.length;
  if (!n) return;
  const plan = planNow(n, gridMarks), byPages = way() === 'pages', typed = byPages && ranges.value.trim();
  planLine.classList.toggle('warn', !!(plan && plan.error));
  if (!plan) { planLine.textContent = ''; return; } // (by size: the pages are not shown)
  const groups = typed ? groupsOf(plan) : null;
  const cuts = new Set(groups ? cutsOf(groups) : []);
  cutNote.textContent = typed && plan.files && !groups ? T.spCutOff : '';
  for (const c of cards) if (c.cut) { if (groups || !typed) c.cut.removeAttribute('aria-disabled'); else c.cut.setAttribute('aria-disabled', 'true'); }
  const fileOf = new Map(); // page -> file numbers
  (plan.files || []).forEach((f, k) => { for (const i of f) { const l = fileOf.get(i) || []; if (!l.includes(k + 1)) l.push(k + 1); fileOf.set(i, l); } });
  for (const c of cards) {
    const l = fileOf.get(c.i) || [];
    c.file.textContent = !plan.files ? '' : !l.length ? T.spOut : l.length === 1 ? fmt(T.spFile, { k: l[0] }) : fmt(T.spFiles, { list: l.slice(0, 3).join(', ') + (l.length > 3 ? '…' : '') });
    c.li.classList.toggle('out', !!plan.files && !l.length);
    c.li.dataset.files = l.join(',');
    if (c.cut) { const on = cuts.has(c.i + 1); c.cut.setAttribute('aria-pressed', String(on)); c.li.classList.toggle('cut', on); }
  }
  if (plan.error) { planLine.textContent = plan.error; return; }
  const fs = plan.files, some = (f) => fs.slice(0, 8).map(f).join('; ') + (fs.length > 8 ? '; …' : '');
  planLine.textContent = fs.length === 1 && fs[0].length === 1 ? fmt(T.spPlanPage, { page: fs[0][0] + 1 })
    : plan.every ? fmt(T.spPlanEach, { n: nf(fs.length) })
    : plan.names ? fmt(T.spPlanMarks, { n: nf(fs.length), list: some((f, k) => `${rangesText(f)} ${plan.names[k] === null ? T.spFront : plan.titles[k] || T.spLNoName}`) })
    : fs.length === 1 ? fmt(T.spPlanOne, { pages: rangesText(fs[0]) })
    : fmt(T.spPlan, { n: nf(fs.length), list: some((f) => rangesText(f)) });
}
// the line of the bookmarks way: what the chosen file has
function showMarks() {
  const m = gridMarks;
  marksLine.textContent = !m ? T.spMarksHint : !m.count ? T.spNoMarks
    : [fmt(m.list.length === 1 ? T.spMarksHasOne : T.spMarksHas, { n: nf(m.list.length) }), ...(m.over.length ? [fmt(T.spMarksUnder, { title: m.over[m.over.length - 1] || T.spLNoName })] : []), T.spMarksNames].join(' ');
}
function toggleCut(page) {
  const r = cutAt(ranges.value, cards.length, each.checked, page);
  if (typeof r !== 'string') { cutNote.textContent = r.why === 'off' ? T.spCutOff : fmt(T.spCutNone, { page }); return; } // nothing changed: say why
  ranges.value = r;
  each.checked = false; // the files are now written out in the field; with the box ticked every page would be its own file again
  showPlan();
  opts.dispatchEvent(new Event('change')); // the shown results are from the old settings (src/common.js listens on #options)
}
function clearGrid() {
  gridToken++;
  if (lazy) lazy.reset();
  for (const c of cards) if (c.canvas) { c.canvas.width = 0; c.canvas.height = 0; }
  cards = []; grid.replaceChildren(); gridBox.hidden = true; planLine.textContent = ''; cutNote.textContent = '';
  if (doc) { doc.task.destroy().catch(() => {}); doc = null; }
  gridFile = null; gridMarks = null; showMarks();
}
const THUMB = 88;
async function openGrid(file) {
  clearGrid();
  const my = gridToken;
  gridFile = file;
  gridBox.hidden = false;
  planLine.classList.remove('warn');
  planLine.textContent = fmt(T.pagesLoading, { file: file.name });
  let heard = 0; // (once a second: a screen reader reads this line out)
  const hear = (p) => { if (p.what === 'read' && p.total && Date.now() - heard >= 1000) { heard = Date.now(); planLine.textContent = readText(file, p); } };
  reading.add(hear);
  const a = await openFile(file);
  reading.delete(hear);
  if (my !== gridToken) return;
  if (!a.done) { gridBox.hidden = true; gridFile = null; return; } // Start says what is wrong with the file, or reads it again after Stop
  const n = a.done.pages, pace = pacer(null, null);
  gridMarks = a.done.marks; showMarks();
  grid.setAttribute('aria-label', fmt(T.spGrid, { file: file.name }));
  const made = [];
  for (let i = 0; i < n; i++) {
    const box = el('span', { class: 'sp-box', 'aria-hidden': 'true' });
    const lab = el('span', { class: 'sp-file' });
    const li = el('li', { class: 'sp-page' }, box, el('span', { class: 'sp-num' }, String(i + 1)), lab);
    li.dataset.page = String(i + 1);
    const c = { i, li, box, file: lab, cut: null, canvas: null };
    if (i < n - 1) {
      c.cut = el('button', { type: 'button', class: 'sp-cut', 'aria-pressed': 'false', 'aria-label': fmt(T.spCut, { page: i + 1 }), 'aria-describedby': 'sp-cut-help', tabindex: i === 0 ? '0' : '-1' }, '✂');
      li.append(c.cut);
    }
    made.push(c);
    if (i % 200 === 199) { await pace(); if (my !== gridToken) return; } // (thousands of pages: made in slices, so the page keeps answering)
  }
  const frag = document.createDocumentFragment();
  for (const c of made) frag.append(c.li);
  cards = made; grid.append(frag);
  focusAt = 0;
  showPlan();
  const m = await loadPreview();
  if (my !== gridToken || !m) return;
  lazy = m.lazyDraw({
    ready: () => !!doc, need: (c) => !c.canvas && !c.failed, order: (a, b) => a.i - b.i,
    release: (c) => { if (!c.canvas) return; c.canvas.width = 0; c.canvas.height = 0; c.canvas.remove(); c.canvas = null; c.box.classList.remove('drawn'); },
    async draw(c, alive) {
      try {
        const page = await doc.doc.getPage(c.i + 1);
        if (!alive()) return;
        const cv = await m.drawPage(page, THUMB);
        if (!alive()) { cv.width = 0; cv.height = 0; return; }
        c.canvas = cv; c.box.append(cv); c.box.classList.add('drawn');
      } catch (e) { if (alive()) { c.failed = true; c.box.classList.add('none'); console.warn(e); } }
    },
  });
  for (const c of cards) lazy.observe(c.li, c);
  if (!m.pdfjsLoaded() && navigator.onLine === false) return;
  try {
    const { pdfjs, worker } = await m.loadPdfjs();
    if (my !== gridToken) return;
    const task = m.openByRanges(pdfjs, worker, file, false);
    const d = await task.promise;
    if (my !== gridToken) { task.destroy().catch(() => {}); return; }
    doc = { doc: d, task };
    lazy.pump();
  } catch (e) { if (my === gridToken) { console.warn(e); for (const c of cards) c.box.classList.add('none'); } }
}
grid.addEventListener('click', (e) => {
  const b = e.target.closest('.sp-cut'); if (!b) return;
  const c = cards.find((x) => x.cut === b); if (!c) return;
  rove(c.i);
  toggleCut(c.i + 1);
});
// one ✂ in the Tab order; arrow keys, Home and End move between them (a file of 300 pages is not 299 Tab stops)
function rove(i, focus = false) {
  const last = cards.length - 2;
  if (last < 0) return;
  i = Math.max(0, Math.min(last, i));
  if (cards[focusAt] && cards[focusAt].cut) cards[focusAt].cut.tabIndex = -1;
  focusAt = i; cards[i].cut.tabIndex = 0;
  if (focus) cards[i].cut.focus();
}
grid.addEventListener('keydown', (e) => {
  const c = cards.find((x) => x.cut === e.target); if (!c || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key, to = k === 'ArrowLeft' || k === 'ArrowUp' ? c.i - 1 : k === 'ArrowRight' || k === 'ArrowDown' ? c.i + 1 : k === 'Home' ? 0 : k === 'End' ? cards.length - 2 : null;
  if (to === null) return;
  e.preventDefault(); rove(to, true);
});
ranges.addEventListener('input', showPlan);
each.addEventListener('change', showPlan);
every.addEventListener('input', showPlan);

// ---------- choosing a file, choosing a way ----------
// Another file while the worker is busy stops it; no file any more lets go of the one it keeps
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (list) => {
  if (list[0] && list[0] === gridFile) return;
  if (jobs.busy) jobs.stop(); else if (!list[0]) jobs.work({ what: 'drop' });
  if (list[0]) openGrid(list[0]); else clearGrid();
} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
function waySync() {
  const w = way();
  for (const [k, box] of Object.entries(boxes)) { box.hidden = k !== w; for (const x of box.querySelectorAll('input, select, button')) x.disabled = k !== w; }
  gridBox.classList.toggle('sz-off', w === 'size'); // "File k" under the pages would not be what Start makes
  gridBox.classList.toggle('no-cut', w !== 'pages'); // the ✂ marks write into the Pages field
  showPlan();
}
wayBox.addEventListener('change', waySync);
waySync();
szPresets.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mb]'); if (!b) return;
  szInput.value = b.dataset.mb; szUnit.value = 'MB';
  opts.dispatchEvent(new Event('change'));
});
// bytes in the unit of the typed limit (1 MB = 1,000,000 bytes, 1 KB = 1,000) with two decimals, rounded down for a
// file within the limit and up for one over it, so the shortened number never puts a file on the other side of the
// limit (2026-12-10 review: 202,029 bytes shown as 197.3 KB, counted in 1,024s, next to a limit of 203 KB)
const inUnit = (n, unit, up = false) => { const d = (unit === 'MB' ? 1e6 : 1e3) / 100; return `${((up ? Math.ceil(n / d) : Math.floor(n / d)) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0${unit}`; };
// a refusal or a worker that did not answer, in words (code -> string key)
const SZ_SAYS = { 'empty': 'errEmpty', 'too-large': 'szTooLarge', 'too-many-pages': 'szTooManyPages', 'encrypted': 'errEncrypted', 'damaged': 'errBadPdf', 'no-pages': 'errNoPagesInPdf', 'limit': 'szErrLimit', 'all-over': 'szAllOver', 'memory': 'errMemory', 'deep': 'pgTooDeep', 'unreadable': 'szUnreadable', 'engine': 'szEngine', 'time': 'szTime', 'crashed': 'szCrashed', 'failed': 'errUnknownFile' };
// the sentence of a refusal (er: the worker's error; limitFull: the typed limit as said; size(n, up): bytes in the typed
// unit; without these two: of the other ways), run by tests/hostile-seeds/split-pdf.mjs as the page has it
const sizeRefusal = (er, name, limitFull, size) => {
  const v = { file: name, limit: nf(er.limit || 0), pages: nf(er.pages || 0), page: er.page, bytes: nf(er.smallest || 0), need: size ? size(er.smallest || 0, true) : '', size: limitFull };
  return fmt(T[er.code === 'all-over' && er.pages === 1 ? 'szAllOverOne' : er.code === 'too-large' && !size ? 'spTooLarge' : SZ_SAYS[er.code] || 'errUnknownFile'], v);
};
const compressLink = () => ({ href: `/${document.documentElement.lang || 'en'}/compress-pdf/`, text: T.szCompress });

// ---------- a run ----------
// The counted line with Stop, for every way. A step that has said nothing for two seconds (pdf-lib saving a large part in
// one call) is followed by how long it has taken, so the line never looks dead. Under the status line, where the page goes
// when a run starts: above the pictures of the pages it was off the screen of a phone, and Stop with it.
function counted() {
  const stop = new AbortController();
  const line = progressLine({ id: 'sz-progress', stopId: 'sz-stop', stopLabel: T.szStop, onStop: () => { stop.abort(); jobs.stop(); }, boxClass: 'sz-line' });
  let text = '', since = Date.now();
  const say = (t, now, count) => { text = t; since = Date.now(); line.say(t, now, count); };
  const tick = setInterval(() => { const s = Math.round((Date.now() - since) / 1000); if (s >= 2) line.say(`${text} ${fmt(T.spStill, { s: nf(s) })}`); }, 1000);
  document.getElementById('status').after(line.box);
  // By file size folds the pages away, so the status line may be in view already, low on the screen, and nothing scrolls:
  // the line is brought up once, with room for five lines of text (a long file name on a phone); not again while it runs
  const at = line.box.getBoundingClientRect(), by = Math.min(at.bottom + 112 - innerHeight, at.top - 8);
  if (by > 0) scrollBy({ top: by, behavior: 'instant' });
  return { say, signal: stop.signal, end: () => { clearInterval(tick); line.end(); } };
}
// The ZIP of the files, with its bytes counted and Stop: stopped there, the files made stay
async function zipAll(out, name, note, line) {
  const total = mb(out.reduce((n, f) => n + f.blob.size, 0));
  try {
    return await zipCounted((list) => zipAndDownload(list, name, (m) => { if (!line.signal.aborted) note(m); }), out,
      { signal: line.signal, onProgress: (done, all) => line.say(fmt(T.spZipping, { done: mb(done), total }), false, { done, total: all, step: 'zip' }) });
  } catch (e) { if (!(e instanceof StopError)) throw e; note(T.spZipStopped); return null; }
}
// What the file has and the new files do not, and what to know about them, as a list under the results (src/split-plan.js
// leftLines); one note points to it
function sayLeft(left, file, note) {
  const lines = left ? leftLines(left, T, fmt, file.name) : [];
  if (!lines.length) return;
  document.getElementById('output').append(el('div', { id: 'sp-left' }, el('p', { class: 'hint' }, fmt(T.spLHead, { file: file.name })), el('ul', { class: 'notes' }, ...lines.map((t) => el('li', {}, t)))));
  note(fmt(lines.length === 1 ? T.spLSeeOne : T.spLSee, { n: lines.length }));
}
const failed = (er, file, limitFull, size) => new UserError(sizeRefusal(er, file.name, limitFull, size), er.detail, er.code === 'encrypted' ? unlockLink() : er.code === 'all-over' ? compressLink() : undefined);
const stoppedSay = (file) => ({ say: fmt(T.szStopped, { file: file.name }), kind: 'ok' });

async function byPlan(file, note, line) {
  const { key, got } = files.get(file), n = got.pages, plan = planNow(n, got.marks);
  if (plan.error) throw new UserError(plan.error);
  const stem = baseName(file.name), names = fileNames(stem, plan, n), out = [];
  const ans = await jobs.work({ what: 'split', key, file, files: plan.files }, { onProgress: (p) => {
    if (p.what === 'make') line.say(fmt(p.pages === 1 ? T.spMakingOne : T.spMaking, { k: nf(p.k + 1), n: nf(p.n), pages: nf(p.pages) }), false, { done: p.k, total: p.n, step: 'make' });
    else if (p.what === 'file') out.push({ name: names[p.k], blob: new Blob([p.bytes], { type: 'application/pdf' }) });
    else if (p.what === 'read') line.say(readText(file, p));
  } });
  if (ans.error) { if (ans.error.code === 'stopped') return stoppedSay(file); throw failed(ans.error, file); }
  const pace = pacer(null, null);
  for (const [k, x] of out.entries()) { addDownload(x.blob, x.name); if (k % 50 === 49) await pace(); }
  const [across, inside] = repeated(plan.files);
  if (plan.every ? across.length : inside.length) note(fmt(plan.every ? T.spTwiceEach : T.spTwice, { pages: rangesText(plan.every ? across : inside) }));
  if (across.length && !plan.every) note(fmt(T.spOverlap, { pages: rangesText(across) }));
  if (plan.names) {
    if (plan.front) note(fmt(plan.front === 1 ? T.spMarksFrontOne : T.spMarksFront, { n: nf(plan.front), file: names[0] }));
    if (plan.low.length) note(fmt(T.spMarksLow, { list: listNames(plan.low.map((x) => `${x.title || T.spLNoName} (${x.page})`)) }));
    if (plan.same.length) note(fmt(T.spMarksSame, { list: listNames(plan.same.map((x) => x || T.spLNoName)) }));
    if (plan.lost.length) note(fmt(T.spMarksLost, { list: listNames(plan.lost.map((x) => x || T.spLNoName)) }));
  }
  if (out.length > 1) await zipAll(out, zipName(stem, plan), note, line);
  await previewFiles(out, plan.files[0].length);
  sayLeft(ans.done.left, file, note);
}

const szUrls = []; // the links of the split by size: the parts they hold are let go when the next run starts, whatever its way
async function bySize(file, note, line, lim) {
  // a limit past the largest whole number a byte count is held in (9 PB): every file is within it, so it is given as
  // that number and said as typed (Number would write 1e23 as 99,999,999,999,999,990,000,000), without a byte count
  const huge = lim.bytes > Number.MAX_SAFE_INTEGER, unit = lim.unit, size = (n, up) => inUnit(n, unit, up);
  const typed = szInput.value.trim();
  const limitText = huge ? `${/[km]b$/i.test(typed) ? typed.slice(0, -2).trimEnd() : typed} ${unit}` :`${lim.value.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${unit}`;
  const limitFull = huge ? limitText : `${limitText} (${nf(lim.bytes)} bytes)`;
  const parts = [];
  const ans = await jobs.work({ what: 'size', key: files.get(file).key, file, limit: huge ? Number.MAX_SAFE_INTEGER : lim.bytes }, { onProgress: (p) => {
    if (p.what === 'try') line.say(fmt(T.szTrying, { part: p.part, placed: nf(p.placed), pages: nf(p.pages), range: p.from === p.to ? fmt(T.szPage, { page: p.from }) : fmt(T.szPages, { from: p.from, to: p.to }), saves: nf(p.saves + 1) }), false, { done: p.placed, total: p.pages, step: 'size' });
    else if (p.what === 'part') parts.push(p.part); // the next try, sent next, says how far it is
    else if (p.what === 'read') line.say(readText(file, p));
  } });
  if (ans.error) { if (ans.error.code === 'stopped') return stoppedSay(file); throw failed(ans.error, file, limitFull, size); }
  const done = ans.done;
  if (done.within) return { say: fmt(T.szWithin, { file: file.name, bytes: nf(done.size), size: size(done.size), limit: limitFull }), kind: 'ok' };
  const stem = baseName(file.name), w = String(parts.length).length, out = [], output = document.getElementById('output');
  for (const [k, x] of parts.entries()) {
    const name = `${stem}-part${String(k + 1).padStart(w, '0')}.pdf`, blob = new Blob([x.bytes], { type: 'application/pdf' });
    x.bytes = null; out.push({ name, blob, size: size(blob.size, x.over) }); // size: on its card too, as in the list
    const url = URL.createObjectURL(blob); szUrls.push(url);
    const a = el('a', { href: url, download: name, class: 'dl btn' }, fmt(T.szLink, { label: T.download, file: name, bytes: nf(blob.size) }));
    const info = fmt(x.over ? T.szInfoOver : T.szInfo, { range: x.from === x.to ? fmt(T.szPage, { page: x.from }) : fmt(T.szPages, { from: x.from, to: x.to }), size: size(blob.size, x.over), limit: limitText });
    output.append(el('div', { class: 'dl-row sz-row' }, a, el('span', { class: 'hint sz-info' }, info)));
  }
  const over = parts.filter((x) => x.over), within = parts.filter((x) => !x.over);
  // what is not within the limit first, then the forms, then the summary under the links
  if (over.length === 1) note(fmt(T.szOverOne, { page: over[0].from, bytes: nf(over[0].size), size: size(over[0].size, true), limit: limitText, file: out[parts.indexOf(over[0])].name }));
  else if (over.length > 1) note(fmt(T.szOverMany, { n: over.length, list: over.slice(0, 8).map((x) => x.from).join(', ') + (over.length > 8 ? ` (+${over.length - 8})` : ''), limit: limitText }));
  output.append(el('p', { class: 'hint', id: 'sz-summary' }, fmt(T.szSummary, { n: parts.length, pages: nf(done.pages), max: nf(Math.max(...within.map((x) => x.size))), limit: limitFull, saves: nf(done.saves) })));
  if (over.length) { const l = compressLink(); output.append(el('p', { class: 'err-link' }, el('a', { href: l.href }, l.text))); }
  const all = await zipAll(out, `${stem}-parts.zip`, note, line);
  // the ZIP's size in the limit's unit too (1,000s, as the parts and their cards): the shared link writes it in 1,024s.
  // Its bytes from the length a fetch of a blob URL gives (Fetch standard, blob scheme), its body not read
  if (all) {
    try {
      const r = await fetch(all.href), n = Number(r.headers.get('content-length'));
      if (r.body) r.body.cancel().catch(() => {});
      if (r.headers.has('content-length') && Number.isSafeInteger(n)) all.textContent = `${T.downloadAll}: ${all.getAttribute('download')} (${size(n)})`;
    } catch { /* the shared line stays */ }
  }
  await previewFiles(out, 1, { size: (item) => item.size });
  sayLeft(done.left, file, note);
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const lim = way() === 'size' ? parseSize(szInput.value, szUnit.value) : null;
  if (way() === 'size' && (!lim || !lim.bytes)) throw new UserError(fmt(T.szErrLimit, { file: file.name }));
  for (const u of szUrls.splice(0)) URL.revokeObjectURL(u);
  const line = counted(), hear = (p) => { if (p.what === 'read') line.say(readText(file, p)); };
  line.say(fmt(T.szReading, { file: file.name }), true);
  reading.add(hear);
  try {
    const a = await openFile(file);
    if (a.error) { if (a.error.code === 'stopped') return stoppedSay(file); throw failed(a.error, file); }
    return await (lim ? bySize(file, note, line, lim) : byPlan(file, note, line));
  } finally { reading.delete(hear); line.end(); if (gridFile !== file && picker.files[0] === file && files.get(file).got) openGrid(file); }
}, { next: T.next })); // "Next:" and three tools under the results (tools.mjs `next`; none where the page has no T.next)
// the first page and page count of each file made, under the links (one file: its pages)
// (opts.size: the size written on each card, for the split by size; else the cards' own)
async function previewFiles(out, pages, opts) {
  const show = await loadPreview();
  if (!show) return;
  if (out.length === 1) show.pdf(out[0].blob, out[0].name, pages); else show.pdfFiles(out, opts);
}
