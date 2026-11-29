import { T, el, fmt, filePicker, run, addDownload, importAgain, baseName, withFile, readPdf, explain, setStatus, UserError } from '../common.js';
import { copyPagesClean, dropUnreachable, copyInfo } from '../pdf-pages.js';
import * as PS from '../page-size.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, degrees } = PL;

// Organize PDF pages: one PDF, a grid of page previews drawn on this device with PDF.js, and per page a rotation
// (90° steps), a "leave out" mark and a position. Save PDF copies the kept pages in the new order into a new PDF
// with pdf-lib. Nothing is sent anywhere: the previews come from the file in memory, the PDF engine is fetched
// from this site when the browser is idle after load (as in PDF to Images), so the tool also works offline.

// ---------- PDF.js, loaded when idle (same scheme as pdf-to-images.js) ----------
const WORKER_WAIT_MS = 30000;
let lib = null, libTries = 0;
const libUrl = (p) => (import.meta.resolve ? import.meta.resolve(p) : new URL(p, import.meta.url).href);
function startWorker() {
  const port = new Worker(libUrl('../../vendor/pdfjs/pdf.worker.min.mjs'), { type: 'module' });
  return new Promise((resolve, reject) => {
    const done = (ok, why) => { clearTimeout(timer); port.removeEventListener('message', onMsg); port.removeEventListener('error', onErr); if (ok) resolve(port); else { port.terminate(); reject(new Error(why)); } };
    const onMsg = () => done(true);
    const onErr = (e) => { e.preventDefault(); done(false, 'PDF.js worker failed to load'); };
    const timer = setTimeout(() => done(false, `PDF.js worker did not start within ${WORKER_WAIT_MS / 1000} s`), WORKER_WAIT_MS);
    port.addEventListener('message', onMsg);
    port.addEventListener('error', onErr);
  });
}
function loadPdfjs() {
  lib ||= Promise.all([importAgain('../../vendor/pdfjs/pdf.min.mjs', import.meta, libTries++), startWorker()])
    .then(([pdfjs, port]) => ({ pdfjs, worker: new pdfjs.PDFWorker({ port }) }))
    .catch((e) => { lib = null; throw new UserError(T.errPreviewEngine, String((e && e.message) || e)); });
  return lib;
}
// Font data for PDFs whose fonts are not inside the file: fetched from this site only when a page needs it,
// on the page (not in the worker), so a failure (offline) leaves that text out of the preview instead of an error.
const fontData = new Map();
let fontMissing = false; // some preview text could not be drawn (font data not loaded, for example offline)
async function getFontData(url) {
  if (fontData.has(url)) return fontData.get(url);
  const r = await fetch(url).catch((e) => { fontMissing = true; showFontNote(); throw e; });
  if (!r.ok) { fontMissing = true; showFontNote(); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = new Uint8Array(await r.arrayBuffer());
  fontData.set(url, d);
  return d;
}
class CMapFactory {
  constructor({ baseUrl, isCompressed = true }) { this.baseUrl = baseUrl; this.isCompressed = isCompressed; }
  async fetch({ name }) { return { cMapData: await getFontData(this.baseUrl + name + (this.isCompressed ? '.bcmap' : '')), isCompressed: this.isCompressed }; }
}
class FontFactory {
  constructor({ baseUrl }) { this.baseUrl = baseUrl; }
  async fetch({ filename }) { return getFontData(this.baseUrl + filename); }
}
const whenIdle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 200));
if (document.readyState === 'complete') whenIdle(() => loadPdfjs().catch(() => {}));
else addEventListener('load', () => whenIdle(() => loadPdfjs().catch(() => {})), { once: true });

// ---------- rotation ----------
// The page's own /Rotate, read the way PDF.js reads it (so the preview and the saved file agree): a value that is
// not a multiple of 90 counts as 0, others are brought into 0..270 (450 -> 90, -90 -> 270).
export const normRotate = (r) => { r = Number(r) || 0; return r % 90 ? 0 : ((r % 360) + 360) % 360; };

// ---------- page grid ----------
const opts = document.getElementById('options');
const info = el('p', { id: 'pages-info', class: 'hint', role: 'status' });
const big = el('p', { id: 'pages-big', class: 'hint', hidden: '' });
const bar = el('div', { class: 'pg-bar', role: 'group', 'aria-label': T.pageTools, 'aria-controls': 'pages' });
const help = el('p', { id: 'pages-help', class: 'hint' }, T.pagesHelp);
const grid = el('ul', { id: 'pages', class: 'pages', 'aria-label': T.pagesLabel, 'aria-describedby': 'pages-help' });
const box = el('div', { class: 'organizer', hidden: '' }, bar, big, grid, help);

// ---------- page size (optional): one paper size for all or some pages, see page-size.js ----------
// Shown once a file is chosen (hidden before, so nothing below moves while the page loads); the settings other than
// the size itself sit in a closed disclosure, so on a phone the row of page tools stays near the top.
const opt = (v, t) => el('option', { value: v }, t);
const psSize = el('select', { id: 'ps-size' }, opt('keep', T.psKeep), opt('a4', T.a4), opt('letter', T.letter), opt('legal', T.psLegal), opt('a3', T.psA3), opt('a5', T.psA5), opt('first', T.psFirst), opt('largest', T.psLargest));
const psMode = el('select', { id: 'ps-mode' }, opt('fit', T.psFit), opt('shrink', T.psShrink));
const psOrient = el('select', { id: 'ps-orient' }, opt('auto', T.psOrientAuto), opt('portrait', T.portrait), opt('landscape', T.landscape));
const psMargin = el('input', { id: 'ps-margin', type: 'text', inputmode: 'decimal', value: '0', autocomplete: 'off' });
const psUnit = el('select', { id: 'ps-unit', 'aria-label': T.psUnit }, opt('mm', 'mm'), opt('in', 'in'));
const psWhich = el('select', { id: 'ps-which' }, opt('all', T.psAll), opt('list', T.psListed));
const psPages = el('input', { id: 'ps-pages', type: 'text', placeholder: '1-3, 5', autocomplete: 'off' });
const psPagesLabel = el('label', { hidden: '' }, T.psPages + ' ', psPages);
const psMore = el('details', { class: 'ps-more', hidden: '' }, el('summary', {}, T.psMore),
  el('div', { class: 'ps-set' }, el('label', {}, T.psScaling + ' ', psMode), el('label', {}, T.orientation + ' ', psOrient),
    el('label', {}, T.margin + ' ', psMargin, psUnit), el('label', {}, T.psApply + ' ', psWhich), psPagesLabel));
const psRow = el('div', { class: 'ps', hidden: '' }, el('label', {}, T.pageSize + ' ', psSize), psMore);
// the settings link (and the settings once opened) can land under the Save PDF band on a phone: bring it up
const clearOfRunBar = (what, keep) => { const over = what.getBoundingClientRect().bottom - (visibleBottom() - 8); if (over > 0) scrollBy(0, Math.max(0, Math.min(over, keep.getBoundingClientRect().top - 8))); };
psSize.addEventListener('change', () => { psMore.hidden = psSize.value === 'keep'; if (!psMore.hidden) clearOfRunBar(psMore, psSize); });
psMore.addEventListener('toggle', () => { if (psMore.open) clearOfRunBar(psMore, psMore.firstChild); });
psWhich.addEventListener('change', () => { psPagesLabel.hidden = psWhich.value !== 'list'; });
for (const f of [psMargin, psPages]) f.addEventListener('input', () => f.removeAttribute('aria-invalid'));
opts.append(info, psRow, box);
const tbtn = (action, label, key) => el('button', { type: 'button', class: 'btn small', 'data-act': action, 'aria-keyshortcuts': key }, label);
const B = { left: tbtn('left', T.rotateLeft, 'Shift+R'), right: tbtn('right', T.rotateRight, 'R'), earlier: tbtn('earlier', T.moveEarlier, 'Shift+ArrowLeft'), later: tbtn('later', T.moveLater, 'Shift+ArrowRight'), remove: tbtn('remove', T.removePage, 'Delete') };
// Save PDF is also in this row, which stays at the top of the screen while the grid scrolls, so a long PDF
// does not need a scroll to the button under the grid; it presses that button and copies its look
const runBtn = document.getElementById('run');
const saveTop = el('button', { type: 'button', class: 'btn small', 'data-act': 'save' }, runBtn.textContent);
const mirror = () => { saveTop.classList.toggle('primary', runBtn.classList.contains('primary')); saveTop.disabled = runBtn.disabled; if (saveTop.textContent !== runBtn.textContent) saveTop.textContent = runBtn.textContent; };
new MutationObserver(mirror).observe(runBtn, { attributes: true, attributeFilter: ['class', 'disabled'], childList: true, characterData: true, subtree: true });
bar.append(B.left, B.right, B.earlier, B.later, B.remove, saveTop);
// Save PDF sits in a band (build.mjs) kept at the bottom of the screen while the grid runs past it (style.css), so a
// long grid does not push it off the screen; focus keeps clear of it (clearOfBar, scroll-padding-bottom)
const runBar = runBtn.parentElement;
const runBarStuck = () => getComputedStyle(runBar).position === 'sticky';
// the lowest point of the screen not under the band
const visibleBottom = () => (runBarStuck() ? Math.min(innerHeight, runBar.getBoundingClientRect().top) : innerHeight);
new ResizeObserver(() => document.documentElement.style.setProperty('--run-bar', `${runBar.offsetHeight}px`)).observe(runBar);

let doc = null, docFile = null, token = 0; // the open PDF.js document, the file it came from, and a counter that cancels old loads
let pages = []; // in the current order: { orig (0-based page number in the file), rot (90° steps added by the user), removed, li, btn, cap, state, canvas }
let current = null; // the selected page (the one the toolbar and the keys act on)

const posOf = (p) => pages.indexOf(p);
const label = (p) => {
  const n = pages.length, pos = posOf(p) + 1;
  let s = fmt(T.pageName, { page: p.orig + 1, n });
  if (pos !== p.orig + 1) s += ', ' + fmt(T.pageMoved, { pos });
  if (p.rot) s += ', ' + fmt(T.pageRotated, { deg: p.rot });
  if (p.removed) s += ', ' + T.pageRemoved;
  return s;
};
function paint(p) {
  p.btn.setAttribute('aria-label', label(p));
  if (p === current) p.btn.setAttribute('aria-current', 'true'); else p.btn.removeAttribute('aria-current');
  p.li.classList.toggle('removed', p.removed);
  p.li.classList.toggle('sel', p === current);
  // the button shows only the number its name contains (WCAG 2.5.3); turn and "left out" on the line under it
  p.cap.textContent = String(p.orig + 1);
  p.state.textContent = [p.rot ? `${p.rot}°` : '', p.removed ? T.removedShort : ''].filter(Boolean).join(' · ');
  if (p.canvas) p.canvas.style.transform = p.rot ? `rotate(${p.rot}deg)` : '';
  p.rm.textContent = p.removed ? '↶' : '✕';
  p.rm.setAttribute('aria-label', fmt(p.removed ? T.keepPageN : T.removePageN, { page: p.orig + 1 }));
}
const paintAll = () => pages.forEach(paint);
function updateBar() {
  const i = current ? posOf(current) : -1;
  const off = (b, v) => { if (v) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); };
  off(B.left, !current); off(B.right, !current); off(B.remove, !current);
  off(B.earlier, i <= 0); off(B.later, i < 0 || i >= pages.length - 1);
  B.remove.textContent = current && current.removed ? T.keepPage : T.removePage;
}
// the arrangement changed: the earlier result is out of date, so Save PDF is the main button again (common.js
// listens for change events on #options)
const changed = (msg) => { setStatus(msg); opts.dispatchEvent(new Event('change')); };
const kept = () => pages.filter((p) => !p.removed).length;

// Keeps a card fully in view and clear of the row of page tools, which stays at the top of the screen on wide
// screens (position: sticky; on narrow or low screens it scrolls away with the page, see style.css). Focus that
// ends up under that row would be hidden (WCAG 2.4.11). The row's height also goes to --org-bar for scroll-padding.
function clearOfBar(li) {
  const stuck = getComputedStyle(bar).position === 'sticky';
  const top = (stuck ? Math.max(0, bar.getBoundingClientRect().bottom) : 0) + 8;
  const r = li.getBoundingClientRect(), bottom = visibleBottom() - 8;
  if (r.top < top) scrollBy(0, r.top - top);
  else if (r.bottom > bottom) scrollBy(0, Math.min(r.bottom - bottom, r.top - top));
}
new ResizeObserver(() => document.documentElement.style.setProperty('--org-bar', `${bar.offsetHeight}px`)).observe(bar);
function showFontNote() { if (!info.textContent.includes(T.previewFonts)) info.textContent += ' ' + T.previewFonts; }
function select(p, focus = true) {
  const old = current;
  current = p;
  if (old && old !== p) { old.btn.tabIndex = -1; paint(old); }
  if (p) { p.btn.tabIndex = 0; paint(p); if (focus) { p.btn.focus({ preventScroll: true }); clearOfBar(p.li); } }
  updateBar();
}
function rotate(p, by) {
  p.rot = (p.rot + by + 360) % 360;
  paint(p);
  changed(fmt(T.saidRotated, { page: p.orig + 1, deg: p.rot }));
}
function toggleRemove(p) {
  p.removed = !p.removed;
  paint(p); updateBar();
  changed(fmt(p.removed ? T.saidRemoved : T.saidKept, { page: p.orig + 1, k: kept(), n: pages.length }));
}
// move page p to position `to` (0-based); the focus stays on it (moving a focused element in the DOM drops focus)
function moveTo(p, to) {
  const from = posOf(p);
  to = Math.max(0, Math.min(pages.length - 1, to));
  if (from < 0 || to === from) return;
  const hadFocus = document.activeElement === p.btn;
  pages.splice(from, 1); pages.splice(to, 0, p);
  grid.insertBefore(p.li, pages[to + 1] ? pages[to + 1].li : null);
  paintAll(); updateBar();
  if (hadFocus || current === p) p.btn.focus({ preventScroll: true });
  clearOfBar(p.li);
  changed(fmt(T.saidMoved, { page: p.orig + 1, pos: to + 1, n: pages.length }));
}
const act = (a, p = current) => {
  if (!p) return;
  if (a === 'left') rotate(p, -90);
  else if (a === 'right') rotate(p, 90);
  else if (a === 'remove') toggleRemove(p);
  else if (a === 'earlier') moveTo(p, posOf(p) - 1);
  else if (a === 'later') moveTo(p, posOf(p) + 1);
};
bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || b.getAttribute('aria-disabled') === 'true') return; if (b === saveTop) runBtn.click(); else act(b.dataset.act); });

// columns in the grid right now (for Up and Down): cards whose top is the same as the first card's
const columns = () => { const top = pages[0] && pages[0].li.offsetTop; let c = 0; for (const p of pages) { if (p.li.offsetTop !== top) break; c++; } return Math.max(1, c); };
grid.addEventListener('focusin', (e) => { const li = e.target.closest('.pages > li'); if (li && e.target.matches(':focus-visible')) clearOfBar(li); });
grid.addEventListener('keydown', (e) => {
  const p = pages.find((x) => x.btn === e.target);
  if (!p || e.ctrlKey || e.metaKey || e.altKey) return;
  const i = posOf(p), k = e.key;
  let to = null;
  if (e.shiftKey && (k === 'ArrowLeft' || k === 'ArrowUp')) { act('earlier', p); e.preventDefault(); return; }
  if (e.shiftKey && (k === 'ArrowRight' || k === 'ArrowDown')) { act('later', p); e.preventDefault(); return; }
  if (k === 'ArrowLeft') to = i - 1; else if (k === 'ArrowRight') to = i + 1;
  else if (k === 'ArrowUp') to = i - columns(); else if (k === 'ArrowDown') to = i + columns();
  else if (k === 'Home') to = 0; else if (k === 'End') to = pages.length - 1;
  else if (k === 'r' || k === 'R') { act(e.shiftKey ? 'left' : 'right', p); e.preventDefault(); return; }
  else if (k === 'Delete' || k === 'Backspace') { act('remove', p); e.preventDefault(); return; }
  if (to === null) return;
  e.preventDefault();
  to = Math.max(0, Math.min(pages.length - 1, to));
  select(pages[to]);
});

// ---------- dragging with a mouse or pen (touch keeps scrolling the page; the Move buttons do the same job) ----------
let drag = null, swallowClick = false;
const clearMark = () => grid.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
function dropTarget(x, y) {
  const li = document.elementFromPoint(x, y)?.closest('.pages > li');
  const t = li && pages.find((p) => p.li === li);
  if (!t) return null;
  const r = li.getBoundingClientRect();
  return { t, after: x > r.left + r.width / 2 };
}
grid.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || e.button !== 0 || e.target.closest('.pg-act')) return;
  const li = e.target.closest('.pages > li'), p = li && pages.find((x) => x.li === li);
  if (p) drag = { p, x: e.clientX, y: e.clientY, on: false, id: e.pointerId };
});
grid.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
    drag.on = true; drag.p.li.classList.add('dragging'); grid.setPointerCapture(e.pointerId);
  }
  e.preventDefault();
  clearMark();
  const d = dropTarget(e.clientX, e.clientY);
  if (d && d.t !== drag.p) d.t.li.classList.add(d.after ? 'drop-after' : 'drop-before');
  if (e.clientY < 48) scrollBy(0, -24); else if (e.clientY > visibleBottom() - 48) scrollBy(0, 24);
});
const endDrag = (e, cancel) => {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  const { p, on } = drag; drag = null;
  clearMark(); p.li.classList.remove('dragging');
  if (!on) return;
  swallowClick = true; setTimeout(() => { swallowClick = false; }, 0);
  if (cancel) return;
  const d = dropTarget(e.clientX, e.clientY);
  if (!d || d.t === p) { select(p); return; }
  let to = posOf(d.t) + (d.after ? 1 : 0);
  if (to > posOf(p)) to--;
  select(p);
  moveTo(p, to);
};
grid.addEventListener('pointerup', (e) => endDrag(e, false));
grid.addEventListener('pointercancel', (e) => endDrag(e, true));
grid.addEventListener('click', (e) => {
  if (swallowClick) { e.stopPropagation(); e.preventDefault(); return; }
  const b = e.target.closest('button'); if (!b) return;
  const li = b.closest('.pages > li'), p = li && pages.find((x) => x.li === li);
  if (!p) return;
  if (b.dataset.act === 'rotate') { select(p, false); rotate(p, 90); }
  else if (b.dataset.act === 'toggle') { select(p, false); toggleRemove(p); }
  else select(p);
}, true);

// ---------- previews: drawn when a card comes near the screen, small, released when far away ----------
// Each preview is a canvas whose longer side is THUMB css px (times the screen's pixel ratio, at most 2), drawn one
// page at a time. A card that scrolls far out of view gives its canvas back (its pixels are freed by setting the
// size to 0) to a pool the next preview reuses, so a long PDF does not keep hundreds of canvases alive.
const THUMB = 112;
const pool = [];
let queue = new Set(), drawing = false;
const near = new IntersectionObserver((es) => { for (const x of es) { const p = x.target.__page; if (x.isIntersecting) { if (!p.canvas) queue.add(p); } else queue.delete(p); } pump(); }, { rootMargin: '400px 0px' });
const far = new IntersectionObserver((es) => { for (const x of es) { const p = x.target.__page; p.far = !x.isIntersecting; if (p.far) release(p); } }, { rootMargin: '2400px 0px' });
function release(p) {
  if (!p.canvas) return;
  const c = p.canvas; p.canvas = null;
  c.remove(); c.width = 0; c.height = 0; c.style.transform = '';
  if (pool.length < 24) pool.push(c);
  p.thumb.classList.remove('drawn');
}
async function pump() {
  if (drawing || !doc) return;
  drawing = true;
  const my = token;
  try {
    while (queue.size && my === token) {
      // nearest to the top of the screen first, in page order
      const p = [...queue].sort((a, b) => posOf(a) - posOf(b))[0];
      queue.delete(p);
      if (p.canvas) continue;
      try {
        const page = await doc.getPage(p.orig + 1);
        if (my !== token) break;
        const vp1 = page.getViewport({ scale: 1 }); // includes the page's own /Rotate
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const scale = (THUMB * ratio) / Math.max(vp1.width, vp1.height);
        const vp = page.getViewport({ scale });
        const c = pool.pop() || document.createElement('canvas');
        c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
        c.style.width = `${c.width / ratio}px`; c.style.height = `${c.height / ratio}px`;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        if (my !== token) { c.width = 0; c.height = 0; break; }
        c.setAttribute('aria-hidden', 'true');
        p.canvas = c; p.thumb.prepend(c); p.thumb.classList.add('drawn');
        paint(p);
        if (p.far) release(p); // scrolled far away while it was being drawn: give it back at once
      } catch (e) {
        if (my !== token) break;
        p.thumb.classList.add('failed'); // the card keeps its page number; saving still copies the page as it is
        console.warn(e);
      }
    }
  } finally { drawing = false; }
  if (queue.size) pump(); // a newer file's previews may have queued up while an old page was drawing
}

function clearGrid() {
  token++;
  queue = new Set(); near.disconnect(); far.disconnect();
  for (const p of pages) release(p);
  pages = []; current = null;
  grid.replaceChildren(); box.hidden = true; big.hidden = true; info.textContent = '';
  if (doc) { doc.destroy().catch(() => {}); doc = null; }
  docFile = null;
}
const BIG_PDF = 500;
async function open(file) {
  clearGrid();
  const my = token;
  fontMissing = false;
  info.textContent = fmt(T.pagesLoading, { file: file.name });
  try {
    // pdf-lib (which saves) refuses every encrypted PDF, also ones that open without a password: say so before
    // drawing anything, with the same sentence Save PDF would give
    if (file.size && await hasEncrypt(file)) throw new UserError(fmt(T.errEncrypted, { file: file.name }));
    if (my !== token) return;
    const { pdfjs, worker } = await loadPdfjs();
    const d = await withFile(file, 'pdf', async () => pdfjs.getDocument({ worker, data: new Uint8Array(await file.arrayBuffer()), cMapUrl: libUrl('../../vendor/pdfjs/cmaps/'), cMapPacked: true, standardFontDataUrl: libUrl('../../vendor/pdfjs/standard_fonts/'), isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: CMapFactory, StandardFontDataFactory: FontFactory }).promise);
    if (my !== token) { d.destroy().catch(() => {}); return; }
    doc = d; docFile = file;
    const n = d.numPages;
    if (!n) throw new UserError(fmt(T.errNoPagesInPdf, { file: file.name }));
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const btn = el('button', { type: 'button', class: 'pg-thumb', tabindex: '-1' });
      const cap = el('span', { class: 'pg-num', 'aria-hidden': 'true' });
      btn.append(el('span', { class: 'pg-box' }), cap);
      const thumb = btn.firstChild;
      const rot = el('button', { type: 'button', class: 'btn small pg-act', 'data-act': 'rotate', tabindex: '-1', 'aria-label': fmt(T.rotatePageN, { page: i + 1 }) }, '↻');
      const rm = el('button', { type: 'button', class: 'btn small pg-act', 'data-act': 'toggle', tabindex: '-1' });
      const state = el('span', { class: 'pg-state', 'aria-hidden': 'true' });
      const li = el('li', {}, btn, state, el('span', { class: 'pg-acts' }, rot, rm));
      const p = { orig: i, rot: 0, removed: false, li, btn, cap, state, thumb, rm, canvas: null };
      li.__page = p;
      pages.push(p); frag.append(li);
    }
    grid.append(frag);
    box.hidden = false;
    if (n >= BIG_PDF) { big.textContent = fmt(T.pagesBig, { n }); big.hidden = false; }
    select(pages[0], false); paintAll(); mirror();
    for (const p of pages) { near.observe(p.li); far.observe(p.li); }
    info.textContent = fmt(n === 1 ? T.pagesReadyOne : T.pagesReady, { file: file.name, n });
    if (fontMissing) showFontNote();
  } catch (e) {
    if (my !== token) return;
    const u = explain(e, file, 'pdf');
    if (u.detail) console.warn(e);
    box.hidden = true; grid.replaceChildren(); pages = []; current = null;
    // a file that cannot be saved has no page size to choose; without the preview engine Save PDF still works
    if (u.message !== T.errPreviewEngine) psRow.hidden = true;
    info.textContent = u.message;
  }
}
// Does the file name an /Encrypt dictionary (in its trailer or cross-reference stream)? Read in 4 MB pieces
// that overlap by 16 bytes, so a large file is not held twice.
async function hasEncrypt(file) {
  const STEP = 4 << 20, pat = [47, 69, 110, 99, 114, 121, 112, 116]; // "/Encrypt"
  for (let off = 0; off < file.size; off += STEP) {
    const u = new Uint8Array(await file.slice(off, Math.min(file.size, off + STEP + 16)).arrayBuffer());
    for (let i = u.indexOf(47); i >= 0 && i + 8 <= u.length; i = u.indexOf(47, i + 1)) {
      let k = 1; while (k < 8 && u[i + k] === pat[k]) k++;
      if (k === 8) return true;
    }
  }
  return false;
}

// Save waits for the grid of the file being opened: on a slow phone a Save pressed before the previews were ready
// finished first, then the grid (747 px tall for 3 pages at 360 px wide) was put in above the result,
// which had already been scrolled into view, and pushed the download link off the screen. Bounded, so a preview engine
// that never starts cannot hold Save; past the bound every page is kept as it is (the plan below).
const OPEN_WAIT_MS = 10000;
let opening = null;
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { psRow.hidden = !files[0]; if (files[0] && files[0] !== docFile) opening = open(files[0]); else if (!files[0]) { opening = null; clearGrid(); } } });

// The page size settings, checked against the file (its page count goes into every sentence about a field).
// Returns null when the sizes are kept as they are.
const countText = (n) => fmt(n === 1 ? T.psCountOne : T.psCount, { n });
const example = (n) => (n >= 5 ? '1-3, 5' : n >= 2 ? `1-${n}` : '1');
function fieldError(field, msg) { psMore.open = true; field.setAttribute('aria-invalid', 'true'); return new UserError(msg); }
function sizeSettings(n, keep, src) {
  if (psSize.value === 'keep') return null;
  let selected = null;
  if (psWhich.value === 'list') {
    try { selected = PS.parsePageList(psPages.value, n); } catch (e) {
      if (!(e instanceof PS.PageListError)) throw e;
      const v = { part: e.part, count: countText(n), n, example: example(n) };
      throw fieldError(psPages, fmt(e.reason === 'empty' ? T.psErrPagesEmpty : e.reason === 'out' ? T.psErrPagesOut : T.psErrPagesBad, v));
    }
  }
  const paper = PS.paperFor(psSize.value, PS.savedSizes(PL, src, keep));
  const unit = psUnit.value, margin = PS.marginPoints(psMargin.value, unit, paper);
  if (margin === null) {
    const max = Math.floor((paper[0] / 4 / PS.UNITS[unit]) * 100 + 1e-6) / 100; // 52.5 mm for A4, not 52.49
    throw fieldError(psMargin, fmt(T.psErrMargin, { text: psMargin.value.trim(), max: String(max), unit, example: unit === 'in' ? '0.5' : '10', count: countText(n) }));
  }
  return { paper, selected, opts: { mode: psMode.value, orient: psOrient.value, margin } };
}
// "595.28 × 841.89 pt": at most two decimals, as pdfinfo and most viewers show page sizes
const pt = (x) => String(Math.round(x * 100) / 100);
const PAPER_NAME = { a4: T.a4, letter: T.letter, legal: T.psLegal, a3: T.psA3, a5: T.psA5 };
const paperName = { a4: T.a4, letter: T.letter, legal: T.psLegal, a3: T.psA3, a5: T.psA5 };
const sizeName = (w, h) => { const k = paperName[psSize.value]; return `${pt(w)} × ${pt(h)} pt${k ? ` (${k} ${(w > h ? T.landscape : T.portrait).toLowerCase()})` : ''}`; };
// What the saved file says, read again from its bytes: the size of every changed page (grouped), the others, and
// what the document had that is not in the new file
function sizeNotes(note, expect, back, changed, lost) {
  const groups = new Map(), wrong = [];
  expect.forEach((e, i) => {
    if (!e) return;
    const [w, h] = back[i];
    if (Math.abs(w - e[0]) > 0.01 || Math.abs(h - e[1]) > 0.01) wrong.push(fmt(T.psWrong, { page: i + 1, got: `${pt(w)} × ${pt(h)} pt`, want: `${pt(e[0])} × ${pt(e[1])} pt` }));
    const key = sizeName(w, h); groups.set(key, (groups.get(key) || 0) + 1);
  });
  const list = [...groups].map(([k, c]) => `${countText(c)} ${k}`).join(', ');
  note(fmt(T.psDone, { changed: countText(changed), sizes: list }) + (expect.length > changed ? ' ' + fmt(expect.length - changed === 1 ? T.psOthersOne : T.psOthers, { n: expect.length - changed }) : ''));
  wrong.forEach(note);
  const gone = [lost.outline && fmt(lost.outline === 1 ? T.psBookmarkOne : T.psBookmarks, { n: lost.outline }), lost.fields && fmt(lost.fields === 1 ? T.psFieldOne : T.psFields, { n: lost.fields })].filter(Boolean);
  if (gone.length) note(fmt(T.psLost, { list: gone.join(T.psAnd) }));
  if (lost.shared) note(lost.shared === 1 ? T.psSharedOne : fmt(T.psShared, { n: lost.shared }));
  if (lost.offBox) note(lost.offBox === 1 ? T.psOffBoxOne : fmt(T.psOffBox, { n: lost.offBox }));
  if (lost.signatures) note(lost.signatures === 1 ? T.psSignedOne : fmt(T.psSigned, { n: lost.signatures }));
}

// ---------- save ----------
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  if (opening) { let t; await Promise.race([opening, new Promise((r) => { t = setTimeout(r, OPEN_WAIT_MS); })]); clearTimeout(t); }
  // updateMetadata: false, so the source's info is read as it is in the file (copyInfo below)
  const src = await readPdf(PDFDocument, file, { updateMetadata: false });
  // the grid is the plan; without it (previews could not be opened) every page is kept as it is
  const plan = docFile === file && pages.length ? pages : [...Array(src.getPageCount()).keys()].map((orig) => ({ orig, rot: 0, removed: false }));
  const keep = plan.filter((p) => !p.removed);
  if (!keep.length) throw new UserError(T.errAllRemoved);
  if (plan === pages && src.getPageCount() !== pages.length) throw new UserError(fmt(T.errBadPdf, { file: file.name }), `pdf-lib reads ${src.getPageCount()} pages, PDF.js ${pages.length}`);
  // page size: settings checked before anything is copied (a field error names the field and the page count)
  const size = await withFile(file, 'pdfRead', async () => sizeSettings(src.getPageCount(), keep, src));
  const out = await PDFDocument.create();
  // links, notes and form fields that point to other pages are re-pointed, or dropped with a left-out page (pdf-pages.js)
  const copied = await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, out, keep.map((p) => p.orig)));
  copied.forEach((pg, k) => {
    // the user's turn is added to the page's own rotation; an untouched page keeps its /Rotate entry as it was
    if (keep[k].rot) pg.setRotation(degrees((normRotate(pg.getRotation().angle) + keep[k].rot) % 360));
    out.addPage(pg);
  });
  // the document's title, author, subject, keywords, creator and creation date come along; no info key the source did
  // not have is added except Producer and ModDate (bookmarks and forms do not come along: see the article)
  copyInfo(PL, src, out);
  const done = size && PS.resizeSaved(PL, out, copied, keep, size.paper, size.opts, size.selected);
  dropUnreachable(PL, out);
  const bytes = await out.save();
  // bookmarks and fields of the saved pages only (one that points at a left-out page would not be there anyway)
  const savedPages = new Set(keep.map((p) => p.orig));
  if (size) sizeNotes(note, done.expect, await PS.readBack(PL, bytes), done.changed, { outline: PS.countOutline(PL, src, savedPages), fields: PS.countFields(PL, src, savedPages), signatures: PS.countSignatures(PL, src, savedPages), shared: done.shared, offBox: done.offBox });
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(file.name)}-organized.pdf`);
}));
