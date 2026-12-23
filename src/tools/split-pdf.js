import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, importAgain, baseName, withFile, readPdf, progress, UserError, unlockLink } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { copyPagesClean, dropUnreachable, isTooDeep } from '../pdf-pages.js';
import { workerJobs, progressLine } from '../heavy.js';
import { parseSize } from '../pdf-size-split.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument } = PL;
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5' });
const each = el('input', { id: 'each', type: 'checkbox' });
ranges.setAttribute('aria-describedby', 'pages-hint');
// "One file per range": fills the field with three parts that fit the chosen file (1-4; 5-8; 9- for 12 pages), so the
// ";" form can be seen and edited instead of guessed; before a file is chosen, a general example
const perRange = el('button', { id: 'per-range', type: 'button', class: 'btn small', 'aria-describedby': 'pages-hint' }, T.spPerRange);
const pagesHint = el('p', { id: 'pages-hint', class: 'hint' }, T.pagesHint);
opts.append(el('label', {}, T.pages + ' ', ranges), perRange, el('label', {}, each, ' ' + T.eachPage), pagesHint);
// Split by file size (optional): a number and its unit, as Compress PDF's size limit; three common limits fill it in.
// Empty = the Pages field as before (the run below takes the same path). While a size is typed, Pages, its button and
// box and the ✂ marks are off: the parts are found by saving (src/pdf-size-split.js, in a worker).
const szInput = el('input', { id: 'sz-limit', type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', size: '6', 'aria-describedby': 'sz-help' });
const szUnit = el('select', { id: 'sz-unit', 'aria-label': T.szUnit }, el('option', { value: 'MB' }, 'MB'), el('option', { value: 'KB' }, 'KB'));
const szPresets = el('span', { class: 'sz-presets', role: 'group', 'aria-label': T.szPresets }, ...[10, 25, 50].map((v) => el('button', { type: 'button', class: 'btn small', 'data-mb': String(v) }, `${v} MB`)));
opts.append(el('label', {}, T.szLimit + ' ', szInput, ' ', szUnit, ' ' + T.szPerFile), szPresets, el('p', { id: 'sz-help', class: 'hint' }, T.szHelp));


export function suggest(n) {
  if (!(n >= 1)) return '1-3; 4-10; 11-';
  if (n <= 3) return Array.from({ length: n }, (_, k) => k + 1).join('; ');
  const a = Math.ceil(n / 3), b = Math.ceil((2 * n) / 3);
  const part = (x, y) => (x === y ? `${x}` : `${x}-${y}`);
  return `${part(1, a)}; ${part(a + 1, b)}; ${b + 1 === n ? n : `${b + 1}-`}`;
}
const counts = new WeakMap(); // file -> page count, read once
perRange.addEventListener('click', async () => {
  const [file] = picker.files;
  let n = 0;
  if (file) {
    n = counts.get(file) || 0;
    if (!n) { try { n = (await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })).getPageCount(); counts.set(file, n); } catch { n = 0; } }
  }
  ranges.value = suggest(n);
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

// "1-3, 5, 8-" -> zero-based indices within [0, n)
export function parseRanges(text, n) {
  const out = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else throw new UserError(fmt(T.spErrRange, { part }));
    if (a < 1 || a > b) throw new UserError(fmt(T.spErrRange, { part }));
    if (b > n) throw new UserError(fmt(T.errRangeOut, { part, n }));
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

// "1-3; 4-10; 11-" -> one list of indices per range group (";" starts the next file). Without ";" this is one group,
// read exactly as before. Empty groups ("1-3;" or ";;") are skipped like empty commas. A full-width ；counts as ;.
export function parseGroups(text, n) {
  return text.replace(/\uFF1B/g, ';').split(';').map((g) => parseRanges(g, n)).filter((g) => g.length);
}

// [2, 3, 4, 8] -> "3-5, 9": pages that more than one group asks for, for the note
function overlap(groups) {
  const seen = new Set(), twice = new Set();
  for (const g of groups) { for (const i of new Set(g)) { if (seen.has(i)) twice.add(i); seen.add(i); } }
  const l = [...twice].sort((a, b) => a - b), out = [];
  for (let k = 0; k < l.length; k++) { let e = k; while (e + 1 < l.length && l[e + 1] === l[e] + 1) e++; out.push(e > k ? `${l[k] + 1}-${l[e] + 1}` : `${l[k] + 1}`); k = e; }
  return out.join(', ');
}

// ---------- the pages, with a mark to press between two of them ----------
// Once a file is chosen its pages are listed in order (the count read with pdf-lib, as Start reads it). Between two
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
let cards = [], gridFile = null, gridToken = 0, doc = null, lazy = null, focusAt = 0;
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
async function pageCount(file) {
  let n = counts.get(file) || 0;
  if (!n) { try { n = (await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })).getPageCount(); counts.set(file, n); } catch { n = 0; } }
  return n;
}
// "1-3", "5", "8-9, 12" for a sorted or unsorted list of 0-based pages, in the order given
export function rangesText(idx) {
  const out = [];
  for (let k = 0; k < idx.length; k++) { let e = k; while (e + 1 < idx.length && idx[e + 1] === idx[e] + 1) e++; out.push(e > k ? `${idx[k] + 1}-${idx[e] + 1}` : `${idx[k] + 1}`); k = e; }
  return out.join(', ');
}
// What Start makes of the field and the box, as lists of 0-based pages per file (the same rules as the run below), or
// { error } with the sentence Start would give
export function planOf(text, n, eachOne) {
  const t = text.trim();
  if (!t) return { files: [...Array(n).keys()].map((i) => [i]), every: true };
  let groups;
  try { groups = parseGroups(t, n); } catch (e) { return { error: e.message }; }
  const idx = groups.flat();
  if (!idx.length) return { error: fmt(T.errNoPages, { text: t }) };
  if (eachOne) return { files: idx.map((i) => [i]), every: true };
  return { files: groups.length > 1 ? groups : [idx] };
}
// The plan as files of pages in order when the ✂ marks can stand for it: every page at most once, rising from the first
// file to the last (pages may be left out between and inside files: "2-3; 7-"). null when they cannot (a page twice,
// pages out of order, an error): the marks are then off and a line says why, and pressing one changes nothing.
export function groupsOf(plan) {
  if (!plan.files) return null;
  const flat = plan.files.flat();
  for (let k = 1; k < flat.length; k++) if (flat[k] <= flat[k - 1]) return null;
  return plan.files.map((f) => [...f]);
}
// the pages (1-based) after which a file ends, but for the last file: where the marks show as pressed
export const cutsOf = (groups) => groups.slice(0, -1).map((g) => g[g.length - 1] + 1);
// the field's text for cuts after these pages (1-based) of an n-page file, all pages kept
export function cutsText(cuts, n) {
  const ends = [...new Set(cuts)].filter((c) => c >= 1 && c < n).sort((a, b) => a - b).concat(n);
  let a = 1;
  return ends.map((e) => { const t = e > a ? `${a}-${e}` : `${a}`; a = e + 1; return t; }).join('; ');
}
// Pressing ✂ after page p (1-based): the files keep the pages they had (a left-out page stays out); only the split
// between the last kept page up to p and the first kept page after it is added or taken away. Returns the new field
// text, or { why } when nothing can change there. An empty field (every page its own file) becomes two files at p.
export function cutAt(text, n, eachOne, p) {
  if (!text.trim()) return cutsText([p], n);
  const groups = groupsOf(planOf(text, n, eachOne));
  if (!groups) return { why: 'off' };
  const left = groups.flat().filter((i) => i < p), right = groups.flat().filter((i) => i >= p);
  if (!left.length || !right.length) return { why: 'none' };
  const a = left[left.length - 1], b = right[0];
  const gi = groups.findIndex((g) => g.includes(a)), gj = groups.findIndex((g) => g.includes(b));
  if (gi === gj) { const g = groups[gi], k = g.indexOf(b); groups.splice(gi, 1, g.slice(0, k), g.slice(k)); } // split there
  else groups.splice(gi, 2, groups[gi].concat(groups[gj])); // join the two files
  return groups.map(rangesText).join('; ');
}
function showPlan() {
  const n = cards.length;
  if (!n) return;
  const plan = planOf(ranges.value, n, each.checked);
  const groups = ranges.value.trim() ? groupsOf(plan) : null;
  const cuts = new Set(groups ? cutsOf(groups) : []);
  cutNote.textContent = ranges.value.trim() && plan.files && !groups ? T.spCutOff : '';
  for (const c of cards) if (c.cut) { if (groups || !ranges.value.trim()) c.cut.removeAttribute('aria-disabled'); else c.cut.setAttribute('aria-disabled', 'true'); }
  const fileOf = new Map(); // page -> file numbers
  (plan.files || []).forEach((f, k) => { for (const i of f) { const l = fileOf.get(i) || []; if (!l.includes(k + 1)) l.push(k + 1); fileOf.set(i, l); } });
  for (const c of cards) {
    const l = fileOf.get(c.i) || [];
    c.file.textContent = !plan.files ? '' : !l.length ? T.spOut : l.length === 1 ? fmt(T.spFile, { k: l[0] }) : fmt(T.spFiles, { list: l.slice(0, 3).join(', ') + (l.length > 3 ? '…' : '') });
    c.li.classList.toggle('out', !!plan.files && !l.length);
    c.li.dataset.files = l.join(',');
    if (c.cut) { const on = cuts.has(c.i + 1); c.cut.setAttribute('aria-pressed', String(on)); c.li.classList.toggle('cut', on); }
  }
  if (plan.error) { planLine.textContent = plan.error; planLine.classList.add('warn'); return; }
  planLine.classList.remove('warn');
  const fs = plan.files;
  planLine.textContent = fs.length === 1 && fs[0].length === 1 ? fmt(T.spPlanPage, { page: fs[0][0] + 1 })
    : plan.every ? fmt(T.spPlanEach, { n: fs.length })
    : fs.length === 1 ? fmt(T.spPlanOne, { pages: rangesText(fs[0]) })
    : fmt(T.spPlan, { n: fs.length, list: fs.slice(0, 8).map(rangesText).join('; ') + (fs.length > 8 ? '; …' : '') });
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
  gridFile = null;
}
const THUMB = 88;
async function openGrid(file) {
  clearGrid();
  const my = gridToken;
  gridFile = file;
  gridBox.hidden = false;
  planLine.textContent = fmt(T.pagesLoading, { file: file.name });
  const n = await pageCount(file);
  if (my !== gridToken) return;
  if (!n) { gridBox.hidden = true; return; } // Start says what is wrong with the file
  grid.setAttribute('aria-label', fmt(T.spGrid, { file: file.name }));
  const frag = document.createDocumentFragment();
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
    cards.push(c); frag.append(li);
  }
  grid.append(frag);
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
// ---------- split by file size ----------
// The worker (src/pdf-size-split-worker.js) is started when a size is typed or a common limit pressed, so its scripts
// are fetched before Start; it stays quiet while pdf-lib opens or saves a large file in one call, hence the long wait.
// Choosing another file while it works stops it.
const szJobs = workerJobs(import.meta.resolve('../pdf-size-split-worker.js'), { quiet: 120000 });
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { if (szJobs.busy) szJobs.stop(); if (files[0] && files[0] !== gridFile) openGrid(files[0]); else if (!files[0]) clearGrid(); } });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
const szOn = () => szInput.value.trim() !== '';
function szSync() {
  const on = szOn();
  for (const x of [ranges, perRange, each]) x.disabled = on;
  gridBox.classList.toggle('sz-off', on); // the ✂ marks and "File k" under the pages would not be what Start makes
  // the hint under Pages says why Pages is grey and the pages are gone, and how to get them back
  pagesHint.textContent = on ? T.szPagesOff : T.pagesHint;
  if (on) szJobs.warm();
}
szInput.addEventListener('input', () => { szSync(); opts.dispatchEvent(new Event('change')); });
szUnit.addEventListener('change', szSync);
szPresets.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mb]'); if (!b) return;
  szInput.value = b.dataset.mb; szUnit.value = 'MB';
  szSync(); opts.dispatchEvent(new Event('change'));
});
const nf = (n) => n.toLocaleString('en-US');
// bytes in the unit of the typed limit (1 MB = 1,000,000 bytes, 1 KB = 1,000) with two decimals, rounded down for a
// file within the limit and up for one over it, so the shortened number never puts a file on the other side of the
// limit (2026-12-10 review: 202,029 bytes shown as 197.3 KB, counted in 1,024s, next to a limit of 203 KB)
const inUnit = (n, unit, up = false) => { const d = (unit === 'MB' ? 1e6 : 1e3) / 100; return `${((up ? Math.ceil(n / d) : Math.floor(n / d)) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0${unit}`; };
// a refusal or a worker that did not answer, in words (code -> string key)
const SZ_SAYS = { 'empty': 'errEmpty', 'too-large': 'szTooLarge', 'too-many-pages': 'szTooManyPages', 'encrypted': 'errEncrypted', 'damaged': 'errBadPdf', 'no-pages': 'errNoPagesInPdf', 'limit': 'szErrLimit', 'all-over': 'szAllOver', 'memory': 'errMemory', 'deep': 'pgTooDeep', 'unreadable': 'szUnreadable', 'engine': 'szEngine', 'time': 'szTime', 'crashed': 'szCrashed', 'failed': 'errUnknownFile' };
// the sentence of a refusal of the split by size (er: the worker's error; limitFull: the typed limit as said; size(n,
// up): bytes in the typed unit), run by tests/hostile-seeds/split-pdf.mjs as the page has it
const sizeRefusal = (er, name, limitFull, size) => {
  const v = { file: name, limit: nf(er.limit || 0), pages: nf(er.pages || 0), page: er.page, bytes: nf(er.smallest || 0), need: size(er.smallest || 0, true), size: limitFull };
  return fmt(T[er.code === 'all-over' && er.pages === 1 ? 'szAllOverOne' : SZ_SAYS[er.code] || 'errUnknownFile'], v);
};
const compressLink = () => ({ href: `/${document.documentElement.lang || 'en'}/compress-pdf/`, text: T.szCompress });
let szUrls = [];
async function bySize(file, note) {
  for (const u of szUrls.splice(0)) URL.revokeObjectURL(u);
  const lim = parseSize(szInput.value, szUnit.value);
  if (!lim || !lim.bytes) throw new UserError(fmt(T.szErrLimit, { file: file.name }));
  // a limit past the largest whole number a byte count is held in (9 PB): every file is within it, so it is given as
  // that number and said as typed (Number would write 1e23 as 99,999,999,999,999,990,000,000), without a byte count
  const huge = lim.bytes > Number.MAX_SAFE_INTEGER, unit = lim.unit, size = (n, up) => inUnit(n, unit, up);
  const typed = szInput.value.trim();
  const limitText = huge ? `${/[km]b$/i.test(typed) ? typed.slice(0, -2).trimEnd() : typed} ${unit}` :`${lim.value.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${unit}`;
  const limitFull = huge ? limitText : `${limitText} (${nf(lim.bytes)} bytes)`;
  const line = progressLine({ id: 'sz-progress', stopId: 'sz-stop', stopLabel: T.szStop, onStop: () => szJobs.stop(), boxClass: 'sz-line' });
  gridBox.before(line.box);
  line.say(fmt(T.szReading, { file: file.name }), true);
  const parts = [];
  let ans;
  try {
    ans = await szJobs.work({ file, limit: huge ? Number.MAX_SAFE_INTEGER : lim.bytes }, { onProgress: (p) => {
      if (p.what === 'try') line.say(fmt(T.szTrying, { part: p.part, placed: nf(p.placed), pages: nf(p.pages), range: p.from === p.to ? fmt(T.szPage, { page: p.from }) : fmt(T.szPages, { from: p.from, to: p.to }), saves: nf(p.saves + 1) }));
      else if (p.what === 'part') parts.push(p.part); // the next try, sent next, says how far it is
    } });
  } finally { line.end(); }
  if (ans.error) {
    const er = ans.error;
    if (er.code === 'stopped') return { say: fmt(T.szStopped, { file: file.name }), kind: 'ok' };
    throw new UserError(sizeRefusal(er, file.name, limitFull, size), er.detail, er.code === 'encrypted' ? unlockLink() : er.code === 'all-over' ? compressLink() : undefined);
  }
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
  if (done.cleared.length) note(fmt(done.cleared.length === 1 ? T.formClearedOne : T.formCleared, { n: done.cleared.length, fields: listNames(done.cleared) }));
  output.append(el('p', { class: 'hint', id: 'sz-summary' }, fmt(T.szSummary, { n: parts.length, pages: nf(done.pages), max: nf(Math.max(...within.map((x) => x.size))), limit: limitFull, saves: nf(done.saves) })));
  if (over.length) { const l = compressLink(); output.append(el('p', { class: 'err-link' }, el('a', { href: l.href }, l.text))); }
  const all = await zipAndDownload(out, `${stem}-parts.zip`, note);
  // the ZIP's size in the limit's unit too (1,000s, as the parts and their cards): the shared link writes it in 1,024s.
  // Its bytes from the length a fetch of a blob URL gives (Fetch standard, blob scheme), its body not read
  if (all) {
    try {
      const r = await fetch(all.href), n = Number(r.headers.get('content-length'));
      if (r.body) r.body.cancel().catch(() => {});
      if (r.headers.has('content-length') && Number.isSafeInteger(n)) all.textContent = `${T.downloadAll}: ${all.getAttribute('download')} (${size(n)})`;
    } catch { /* the shared line stays */ }
  }
  await previewFiles(out, { size: (item) => item.size });
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  if (szOn()) return bySize(file, note);
  const src = await readPdf(PDFDocument, file);
  const n = src.getPageCount();
  // Empty Pages field: every page as its own PDF (plus a ZIP). A copy of the whole file is never the result.
  // Pages listed: one PDF with those pages, or one PDF per listed page when the box is ticked.
  // With the box ticked, ";" counts like ",": every listed page is still its own file.
  // Ranges separated by ";": one PDF per group (plus a ZIP), made and saved one at a time.
  const all = !ranges.value.trim();
  const groups = all ? [[...Array(n).keys()]] : parseGroups(ranges.value, n);
  const idx = groups.flat();
  if (!idx.length) throw new UserError(fmt(T.errNoPages, { text: ranges.value.trim() })); // e.g. only commas: no empty PDF
  const stem = baseName(file.name);
  // radio buttons and check boxes whose chosen button is on a page a saved file leaves out: no option chosen there
  // (src/pdf-pages.js copied.cleared), said once after the files are made
  const cleared = new Set();
  const copy = async (d, g) => { const ps = await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, g).catch((e) => { throw isTooDeep(e) ? new UserError(fmt(T.pgTooDeep, { file: file.name }), String(e.message)) : e; })); for (const f of ps.cleared || []) cleared.add(f); return ps; };
  const sayCleared = () => { if (cleared.size) note(fmt(cleared.size === 1 ? T.formClearedOne : T.formCleared, { n: cleared.size, fields: listNames([...cleared]) })); };
  if (groups.length > 1 && !each.checked) {
    const out = [], w = String(groups.length).length;
    for (const [k, g] of groups.entries()) {
      progress(k + 1, groups.length);
      // one new PDF at a time: it is saved to a Blob and dropped before the next one is made
      const d = await PDFDocument.create();
      (await copy(d, g)).forEach((p) => d.addPage(p));
      dropUnreachable(PL, d);
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      const name = `${stem}-part${String(k + 1).padStart(w, '0')}.pdf`;
      out.push({ name, blob });
      addDownload(blob, name);
    }
    const twice = overlap(groups);
    if (twice) note(fmt(T.spOverlap, { pages: twice }));
    sayCleared();
    await zipAndDownload(out, `${stem}-parts.zip`, note);
    await previewFiles(out);
  } else if (all || each.checked) {
    const out = [];
    for (const [k, i] of idx.entries()) {
      progress(k + 1, idx.length);
      // copying a page reads the objects it uses, which can fail on a damaged file: only that step is put down to
      // the file ('pdfRead'); creating and saving the new PDF are ours, so their failures are not called a bad file
      const d = await PDFDocument.create();
      // copyPagesClean: no other page of the file comes along through links, notes or form fields (pdf-pages.js)
      const [p] = await copy(d, [i]);
      d.addPage(p);
      dropUnreachable(PL, d);
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      const name = `${stem}-p${String(i + 1).padStart(3, '0')}.pdf`;
      out.push({ name, blob });
      addDownload(blob, name);
    }
    sayCleared();
    if (out.length > 1) await zipAndDownload(out, `${stem}-pages.zip`, note);
    await previewFiles(out);
  } else {
    const d = await PDFDocument.create();
    (await copy(d, idx)).forEach((p) => d.addPage(p));
    dropUnreachable(PL, d);
    const blob = new Blob([await d.save()], { type: 'application/pdf' });
    addDownload(blob, `${stem}-extract.pdf`);
    sayCleared();
    const show = await loadPreview();
    if (show) show.pdf(blob, `${stem}-extract.pdf`, idx.length);
  }
}, { next: T.next })); // "Next:" and three tools under the results (tools.mjs `next`; none where the page has no T.next)
// field names in a sentence: the first five, then (+ the rest counted)
const listNames = (names) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` (+${names.length - 5})` : '');
// the first page and page count of each file made, under the links (one file: its pages)
// (opts.size: the size written on each card, for the split by size; else the cards' own)
async function previewFiles(out, opts) {
  const show = await loadPreview();
  if (!show) return;
  if (out.length === 1) show.pdf(out[0].blob, out[0].name, 1); else show.pdfFiles(out, opts);
}
