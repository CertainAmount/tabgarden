import { T, el, fmt, filePicker, run, addDownload, importAgain, baseName, withFile, readPdf, progress, explain, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { POSITIONS, UNITS, LIMITS, numberItems, addPageNumbers, label } from '../page-numbers.js';
import { unsupported, normalizeText, charName } from '../pdf-stamp.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, StandardFonts, PDFDict, PDFName, PDFNumber } = PL;

// Add Page Numbers: one PDF, a place and a format; Save PDF writes the same PDF with a number on each chosen page, as
// text in Helvetica (src/page-numbers.js), upright as the page is shown and inside its visible area. The file is read
// from this device's memory and not uploaded. Saving uses pdf-lib only; the preview (under the button) also uses
// PDF.js, fetched from this site when a file is chosen.

const opts = document.getElementById('options');
const sel = (id, labelText, items, value) => {
  const s = el('select', { id });
  for (const [v, t] of items) { const o = el('option', { value: v }, t); if (v === value) o.selected = true; s.append(o); }
  return [el('label', {}, labelText + ' ', s), s];
};
const numIn = (id, value, attrs = {}) => el('input', { id, type: 'number', value: String(value), inputmode: 'decimal', ...attrs });
const [posL, pos] = sel('pn-pos', T.pnPos, POSITIONS.map((p) => [p, T['pnPos_' + p.replace('-', '_')]]), 'bottom-center');
const [fmtL, format] = sel('pn-format', T.pnFormat, [['{n}', '1, 2, 3'], ['Page {n}', 'Page 1'], ['{n} / {total}', '1 / N'], ['Page {n} of {total}', 'Page 1 of N'], ['custom', T.pnCustomOpt]], '{n}');
const custom = el('input', { id: 'pn-custom', type: 'text', value: '- {n} -', maxlength: '60', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'pn-custom-hint' });
const customHint = el('p', { id: 'pn-custom-hint', class: 'hint' }, T.pnCustomHint);
const customL = el('label', { class: 'wide' }, T.pnCustom + ' ', custom);
const start = numIn('pn-start', 1, { min: '0', max: String(LIMITS.start[1]), step: '1', inputmode: 'numeric' });
const skip = numIn('pn-skip', 0, { min: '0', step: '1', inputmode: 'numeric' });
const [cntL, counted] = sel('pn-counted', T.pnCounted, [['no', T.pnCountedNo], ['yes', T.pnCountedYes]], 'no');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5', 'aria-describedby': 'pages-hint' });
const [sizeL, size] = sel('pn-size', T.pnSize, [8, 9, 10, 11, 12, 14, 16, 18, 24].map((v) => [String(v), `${v} pt`]), '10');
const margin = numIn('pn-margin', 10, { min: '0', step: 'any' });
const [unitL, unit] = sel('pn-unit', T.pnUnit, [['mm', 'mm'], ['in', T.pnInch], ['pt', 'pt']], 'mm');
const COLORS = { black: [0, 0, 0], gray: [0.45, 0.45, 0.45], white: [1, 1, 1] };
const [colL, color] = sel('pn-color', T.pnColor, [['black', T.colorBlack], ['gray', T.colorGray], ['white', T.pnWhite]], 'black');
const swap = el('input', { id: 'pn-swap', type: 'checkbox' });
opts.append(posL, fmtL, customL, customHint, el('label', {}, T.pnStart + ' ', start), el('label', {}, T.pnSkip + ' ', skip), cntL,
  el('label', {}, T.pages + ' ', ranges), el('p', { id: 'pages-hint', class: 'hint' }, T.pnPagesHint),
  sizeL, el('label', {}, T.pnMargin + ' ', margin), unitL, colL, el('label', { class: 'check' }, swap, ' ' + T.pnSwap));
const showCustom = () => { customL.hidden = customHint.hidden = format.value !== 'custom'; };
showCustom();
format.addEventListener('change', showCustom);
// a new unit keeps the same distance: the number in the field is converted
let unitWas = unit.value;
unit.addEventListener('change', () => {
  const v = Number(margin.value);
  if (margin.value.trim() && Number.isFinite(v)) margin.value = String(+((v * UNITS[unitWas]) / UNITS[unit.value]).toFixed(unit.value === 'in' ? 3 : 1));
  unitWas = unit.value;
});

// The font's character set, read once from a throwaway document, so the pattern field can say at once which characters
// cannot be written (as in Watermark PDF)
let probe = null;
const fontProbe = () => (probe ||= PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica)));
const pattern = () => (format.value === 'custom' ? custom.value : format.value);
const badChars = async (p) => unsupported(await fontProbe(), label(p, 0, 0)).map(charName);
let last = 0;
custom.addEventListener('input', async () => {
  const my = ++last, bad = await badChars(custom.value);
  if (my !== last) return;
  customHint.textContent = bad.length ? fmt(T.pnBadChars, { chars: bad.join(' ') }) : T.pnCustomHint;
  customHint.classList.toggle('warn', bad.length > 0);
});

// "1-3, 5, 8-" -> zero-based page indices within [0, n) (the same rules and sentences as Split PDF and Watermark PDF)
export function parseRanges(s, n) {
  const out = [];
  for (const part of s.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; } else if (/^\d+$/.test(part)) { a = b = +part; } else throw new UserError(fmt(T.errRange, { part }));
    if (a < 1 || a > b) throw new UserError(fmt(T.errRange, { part }));
    if (b > n) throw new UserError(fmt(T.errRangeOut, { part, n }));
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

const whole = (input, lo, hi, msg) => { const t = input.value.trim(); const v = Number(t); if (!/^\d+$/.test(t) || v < lo || v > hi) throw new UserError(msg); return v; };
// Every setting, checked; the same for Save PDF and the preview. n: pages in the file.
async function settings(n) {
  const p = pattern();
  if (!/\{n\}/.test(p)) throw new UserError(T.pnErrPattern);
  const bad = await badChars(p);
  if (bad.length) throw new UserError(fmt(T.pnErrChars, { chars: bad.join(' ') }));
  const first = whole(start, LIMITS.start[0], LIMITS.start[1], fmt(T.pnErrStart, { max: LIMITS.start[1] }));
  const k = whole(skip, 0, 1e9, T.pnErrSkip);
  const mv = Number(margin.value), maxU = +(LIMITS.margin[1] / UNITS[unit.value]).toFixed(2);
  if (!margin.value.trim() || !Number.isFinite(mv) || mv < 0 || mv > maxU) throw new UserError(fmt(T.pnErrMargin, { max: maxU, unit: unit.options[unit.selectedIndex].textContent }));
  const pages = ranges.value.trim() ? parseRanges(ranges.value, n) : null;
  if (pages && !pages.length) throw new UserError(fmt(T.errNoPages, { text: ranges.value.trim() }));
  const o = { pattern: p, start: first, skip: k, countSkipped: counted.value === 'yes', pages, swapEven: swap.checked };
  const { items, total } = numberItems(n, o);
  if (!items.length) throw new UserError(pages ? fmt(T.pnNoneLeftPages, { skip: k }) : fmt(T.pnNoneLeft, { n, skip: k }));
  return { items, total, style: { size: Number(size.value), color: COLORS[color.value], pos: pos.value, margin: mv * UNITS[unit.value] } };
}

// ---------- preview: a page as Save PDF will write it, and its number enlarged (under the button) ----------
// The page is copied into a one-page PDF (src/pdf-pages.js copyPagesClean), numbered by the same addPageNumbers call with
// the same settings and words, and that file is drawn with PDF.js (src/result-preview.js, the shared result preview,
// fetched when a file is chosen; offline before then there is no preview and Save PDF works the same). Beside it, the part
// of the page around the number is drawn again larger, so the digits can be read. Previous and Next go through every page
// of the file, the ones without a number too. Drawn again a moment after any setting changes; a newer drawing wins.
// When a setting is refused, the pictures fold away and the sentence is shown once: here until Save PDF is pressed, then
// only in the status line.
const pvBtn = (id, text) => el('button', { type: 'button', class: 'btn small pn-nav', id }, text);
const pvPrev = pvBtn('pn-prev', T.pnPrev), pvNext = pvBtn('pn-next', T.pnNext);
const pvWhere = el('span', { class: 'pn-where', id: 'pn-where' });
const pvBar = el('div', { class: 'pn-bar' }, pvPrev, pvNext, pvWhere);
const pvFrame = el('div', { class: 'pn-frame', role: 'img', 'aria-label': T.pnPreviewNone });
const pvZoom = el('div', { class: 'pn-zoom', role: 'img', 'aria-label': T.pnPreviewNone });
const pvView = el('div', { class: 'pn-view' }, pvFrame, pvZoom);
const pvCap = el('p', { class: 'hint', id: 'pn-preview-cap', 'aria-live': 'polite' });
const pvBox = el('div', { class: 'pn-preview', 'data-result-preview': 'pages', hidden: '' }, pvBar, pvView, pvCap);
(document.getElementById('run-hint') || document.getElementById('run')).after(pvBox);
let pv = null, pvTries = 0, pvLoading = null, pvWhy = '', pagesMod = null;
const loadPreview = () => (pv ? Promise.resolve(pv) : navigator.onLine === false ? (pvWhy = T.pnPreviewOffline, Promise.resolve(null))
  : (pvLoading ||= Promise.all([importAgain('../result-preview.js', import.meta, pvTries), importAgain('../pdf-pages.js', import.meta, pvTries++)])
    .then(([m, pm]) => { pagesMod = pm; return (pv = m); }, (e) => { console.warn(e); pvWhy = T.pnPreviewNoEngine; return null; }).finally(() => { pvLoading = null; })));
let src = null; // { file, doc: Promise of the pdf-lib document } of the chosen file, read once for the previews
let pvGen = 0, pvTimer = 0, pvAt = null, pvCount = 0; // the page shown (zero-based; null: the first numbered one), pages in the file
const pvSay = (t) => { pvCap.textContent = t; };
const freeIn = (box) => { for (const c of box.querySelectorAll('canvas')) { c.width = 0; c.height = 0; } box.replaceChildren(); };
function pvClear() { freeIn(pvFrame); freeIn(pvZoom); pvBox.dataset.page = ''; pvFrame.setAttribute('aria-label', T.pnPreviewNone); pvZoom.setAttribute('aria-label', T.pnPreviewNone); }
// a refused setting or an unreadable file: no empty boxes, only the sentence
let pvQuiet = ''; // a sentence the status line already shows after Save PDF
function pvFail(t) { pvClear(); pvBar.hidden = pvView.hidden = true; pvSay(t === pvQuiet ? '' : t); }
function pvShow() { pvBar.hidden = pvView.hidden = false; pvQuiet = ''; }
function pvNav() {
  pvWhere.textContent = pvAt === null || !pvCount ? '' : fmt(T.pnWhere, { page: pvAt + 1, n: pvCount });
  pvPrev.disabled = pvAt === null || pvAt <= 0; pvNext.disabled = pvAt === null || pvAt >= pvCount - 1;
}
pvPrev.addEventListener('click', () => { if (pvAt > 0) { pvAt--; pvNav(); schedule(0); } });
pvNext.addEventListener('click', () => { if (pvAt < pvCount - 1) { pvAt++; pvNav(); schedule(0); } });
function schedule(wait = 200) { clearTimeout(pvTimer); pvTimer = setTimeout(drawPreview, wait); }

// The part of the page around the number, larger: the box of the words (from the matrix the number was written with)
// in the shown page's pixels at scale 1, then a scale that makes the words about 26 px tall (at most what fits the box)
// and a window of the zoom box's size centred on them, kept on the page where it can be, so the nearby edges show (the
// page white, around it grey with a line at the edge); only that window is drawn.
async function drawZoom(m, page, p) {
  const vp1 = page.getViewport({ scale: 1 });
  const [a, b, c, d, e, f] = p.m;
  const pts = [[0, -p.desc], [p.w, -p.desc], [0, p.asc], [p.w, p.asc]].map(([x, y]) => vp1.convertToViewportPoint(e + a * x + c * y, f + b * x + d * y));
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const bx = Math.min(...xs), by = Math.min(...ys), bw = Math.max(...xs) - bx, bh = Math.max(...ys) - by;
  const zw = pvZoom.clientWidth, zh = pvZoom.clientHeight, ratio = Math.min(2, window.devicePixelRatio || 1);
  const z = Math.max(1, Math.min(8, 26 / Math.max(1, Math.min(bw, bh)), (zw - 32) / Math.max(1, bw), (zh - 24) / Math.max(1, bh)));
  const pw = vp1.width * z, ph = vp1.height * z;
  const fit = (cen, win, full) => (full <= win ? (full - win) / 2 : Math.max(-12, Math.min(full - win + 12, cen - win / 2))); // up to 12 px past the edge, so it shows
  const left = fit((bx + bw / 2) * z, zw, pw), top = fit((by + bh / 2) * z, zh, ph);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(zw * ratio)); cv.height = Math.max(1, Math.round(zh * ratio));
  cv.style.width = `${zw}px`; cv.style.height = `${zh}px`;
  const g = cv.getContext('2d');
  const px = -left * ratio, py = -top * ratio, pW = pw * ratio, pH = ph * ratio;
  g.fillStyle = '#d5d9e0'; g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = '#fff'; g.fillRect(px, py, pW, pH);
  await page.render({ canvasContext: g, background: 'rgba(0,0,0,0)', viewport: page.getViewport({ scale: z * ratio, offsetX: px, offsetY: py }) }).promise;
  g.strokeStyle = '#7c869a'; g.lineWidth = ratio; g.strokeRect(px, py, pW, pH);
  return cv;
}

async function drawPreview() {
  const my = ++pvGen, [file] = picker.files;
  if (!file) return;
  const m = await loadPreview();
  if (my !== pvGen) return;
  if (!m) { pvFail(pvWhy); return; }
  if (!src || src.file !== file) src = { file, doc: file.arrayBuffer().then((b) => PDFDocument.load(b, { updateMetadata: false })) };
  let bytes, it, placed = null, n = 0;
  try {
    let doc;
    try { doc = await src.doc; n = doc.getPageCount(); } catch (e) { throw new UserError(explain(e, file, 'pdfRead').message); }
    if (!n) throw new UserError(fmt(T.pnNoPagesInPdf, { file: file.name }));
    const s = await settings(n); // a setting Save PDF would refuse: no picture, and the same sentence
    if (my !== pvGen) return;
    pvCount = n;
    if (pvAt === null || pvAt >= n) pvAt = s.items[0].i;
    pvNav();
    it = s.items.find((x) => x.i === pvAt);
    pvSay(fmt(T.pnPreviewWait, { page: pvAt + 1 }));
    const d = await PDFDocument.create();
    const [pg] = await pagesMod.copyPagesClean(PL, doc, d, [pvAt]); // as Split PDF copies a page
    d.addPage(pg);
    if (it) placed = (await addPageNumbers(PL, d, await d.embedFont(StandardFonts.Helvetica), [{ ...it, i: 0 }], s.style)).placed[0];
    bytes = await d.save({ updateFieldAppearances: false, addDefaultPage: false });
  } catch (e) { if (my === pvGen) { if (!(e instanceof UserError)) console.warn(e); pvFail(e instanceof UserError ? e.message : T.pnPreviewNone); } return; }
  if (my !== pvGen) return;
  pvShow();
  let task = null;
  try {
    if (!m.pdfjsLoaded() && navigator.onLine === false) { pvFail(T.pnPreviewOffline); return; }
    let lib;
    try { lib = await m.loadPdfjs(); } catch (e) { if (my === pvGen) { console.warn(e); pvFail(T.pnPreviewNoEngine); } return; }
    task = m.openByRanges(lib.pdfjs, lib.worker, new Blob([bytes], { type: 'application/pdf' }), false);
    const page = await (await task.promise).getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const fit = Math.min(pvFrame.clientWidth / vp.width, pvFrame.clientHeight / vp.height) * Math.max(vp.width, vp.height);
    const c = await m.drawPage(page, fit);
    const z = placed ? await drawZoom(m, page, placed) : null;
    if (my !== pvGen) { for (const x of [c, z]) if (x) { x.width = 0; x.height = 0; } return; }
    c.setAttribute('aria-hidden', 'true');
    pvClear(); pvFrame.append(c);
    if (z) { z.setAttribute('aria-hidden', 'true'); pvZoom.append(z); pvZoom.setAttribute('aria-label', fmt(T.pnZoomOf, { page: pvAt + 1, words: it.text })); }
    else pvZoom.append(el('p', { class: 'pn-bare' }, T.pnZoomBare));
    pvFrame.setAttribute('aria-label', it ? fmt(T.pnPreviewOf, { page: pvAt + 1, words: it.text }) : fmt(T.pnPreviewOfBare, { page: pvAt + 1 }));
    pvBox.dataset.page = String(pvAt + 1); pvBox.dataset.size = String(fit); // the longer side in CSS px (tests draw the saved page the same way)
    pvSay(it ? fmt(T.pnPreview, { page: pvAt + 1, n, words: it.text }) : fmt(T.pnPreviewBare, { page: pvAt + 1, n }));
  } catch (e) { if (my === pvGen) { console.warn(e); pvFail(T.pnPreviewNone); } } finally { if (task) task.destroy().catch(() => {}); }
}
for (const ev of ['input', 'change']) opts.addEventListener(ev, () => { if (picker.files.length) schedule(); });
// a new file starts at its first numbered page; Skip and Pages move the preview there too
for (const f of [skip, ranges]) f.addEventListener('input', () => { pvAt = null; });
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => {
  pvBox.hidden = !files.length; pvGen++; clearTimeout(pvTimer); pvClear(); pvAt = null; pvCount = 0; pvNav();
  if (!files.length) { src = null; return; }
  pvSay(fmt(T.pnPreviewWait, { page: 1 })); schedule(0);
} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

// A digital signature covers the bytes of the file; any change, this one too, makes it fail to verify
function signed(doc) {
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const f = form && form.lookupMaybe(PDFName.of('SigFlags'), PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}

// after a refused Save PDF the status line says it; the same sentence is not repeated under the preview
const runOnce = (fn) => run(fn).then(() => { const st = document.getElementById('status'); pvQuiet = ''; if (st.classList.contains('err') && pvCap.textContent && st.textContent.includes(pvCap.textContent)) { pvQuiet = pvCap.textContent; pvSay(''); } });
document.getElementById('run').addEventListener('click', () => runOnce(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  if (!/\{n\}/.test(pattern())) throw new UserError(T.pnErrPattern);
  // updateMetadata: false, so the document information is written back as it was (no Producer, dates or Creator added)
  let doc;
  try { doc = await readPdf(PDFDocument, file, { updateMetadata: false }); } catch (e) {
    if (e instanceof UserError && e.message === fmt(T.errNoPagesInPdf, { file: file.name })) throw new UserError(fmt(T.pnNoPagesInPdf, { file: file.name }));
    throw e;
  }
  const s = await settings(doc.getPageCount());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const r = await withFile(file, 'pdfRead', () => addPageNumbers(PL, doc, font, s.items, s.style,
    // a long file: show where it is, and let the page draw now and then
    async (i, total) => { progress(i, total); if (i % 100 === 0) await new Promise((go) => setTimeout(go, 0)); }));
  if (r.smaller) note(fmt(r.smaller === 1 ? T.pnSmallerOne : T.pnSmaller, { n: r.smaller }));
  else if (r.moved) note(fmt(r.moved === 1 ? T.pnMovedOne : T.pnMoved, { n: r.moved }));
  if (signed(doc)) note(fmt(T.pnSigned, { file: file.name }));
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(file.name)}-numbered.pdf`);
}));
