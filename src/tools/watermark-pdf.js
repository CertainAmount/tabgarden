import { T, el, fmt, filePicker, run, addDownload, importAgain, baseName, withFile, readPdf, progress, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { addWatermark, unsupported, normalizeText, charName } from '../pdf-stamp.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, StandardFonts, PDFDict, PDFName, PDFNumber } = PL;

// Watermark PDF: one PDF, a word or a short line, and a few choices; Save PDF writes the same PDF with that text on
// the chosen pages, as text (Helvetica, one of the fonts every PDF reader has), not as a picture (src/pdf-stamp.js).
// The file is read from this device's memory and not uploaded. Saving uses pdf-lib only; the preview of a page (below)
// also uses PDF.js, fetched from this site when a file is chosen.

const opts = document.getElementById('options');
const sel = (id, label, items, value) => {
  const s = el('select', { id });
  for (const [v, t] of items) { const o = el('option', { value: v }, t); if (v === value) o.selected = true; s.append(o); }
  return [el('label', {}, label + ' ', s), s];
};
const text = el('input', { id: 'wm-text', type: 'text', value: 'CONFIDENTIAL', maxlength: '80', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'wm-text-hint' });
const textHint = el('p', { id: 'wm-text-hint', class: 'hint' }, T.wmTextHint);
const [sizeL, size] = sel('wm-size', T.wmSize, [['small', T.sizeSmall], ['medium', T.sizeMedium], ['large', T.sizeLarge]], 'medium');
const [opL, opacity] = sel('wm-opacity', T.wmOpacity, [['0.1', '10%'], ['0.2', '20%'], ['0.3', '30%'], ['0.5', '50%'], ['0.75', '75%'], ['1', '100%']], '0.3');
const [angL, angle] = sel('wm-angle', T.wmAngle, [['diagonal', T.angleDiagonal], ['horizontal', T.angleLevel]], 'diagonal');
const [layL, layout] = sel('wm-layout', T.wmLayout, [['center', T.layoutCenter], ['tile', T.layoutTile]], 'center');
const COLORS = { gray: [0.5, 0.5, 0.5], red: [0.8, 0.1, 0.1], blue: [0.1, 0.25, 0.75], black: [0, 0, 0] };
const [colL, color] = sel('wm-color', T.wmColor, [['gray', T.colorGray], ['red', T.colorRed], ['blue', T.colorBlue], ['black', T.colorBlack]], 'gray');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5', 'aria-describedby': 'pages-hint' });
opts.append(el('label', { class: 'wide' }, T.wmText + ' ', text), textHint, sizeL, opL, angL, layL, colL,
  el('label', {}, T.pages + ' ', ranges), el('p', { id: 'pages-hint', class: 'hint' }, T.wmPagesHint));

// The font's character set, read once from a throwaway document, so the text field can say at once which characters
// cannot be written (before any file is read)
let probe = null;
const fontProbe = () => (probe ||= PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica)));
const badChars = async (t) => unsupported(await fontProbe(), normalizeText(t)).map(charName);
let last = 0;
text.addEventListener('input', async () => {
  const my = ++last, bad = await badChars(text.value);
  if (my !== last) return;
  textHint.textContent = bad.length ? fmt(T.wmBadChars, { chars: bad.join(' ') }) : T.wmTextHint;
  textHint.classList.toggle('warn', bad.length > 0);
});

// ---------- preview: the first chosen page as Save PDF will write it (under the button) ----------
// The page is copied into a one-page PDF (src/pdf-pages.js copyPagesClean, as Split PDF copies pages), the watermark is
// put on it by the same addWatermark call Save PDF makes with the same settings, and that file is drawn with PDF.js
// (src/result-preview.js, with src/pdf-pages.js fetched when a file is chosen; offline before then, no preview and
// Save PDF works the same). Drawn again a moment after any setting changes; a newer drawing replaces an older one.
const pvFrame = el('div', { class: 'rp-frame', role: 'img', 'aria-label': fmt(T.wmPreviewOf, { page: 1 }) });
const pvCap = el('p', { class: 'rp-meta', id: 'wm-preview-cap' });
const pvBox = el('div', { class: 'wm-preview rp rp-one', 'data-result-preview': 'pages', hidden: '' }, pvFrame, pvCap);
// under Save PDF (not among the options), so choosing a file does not push the button off a phone's screen
(document.getElementById('run-hint') || document.getElementById('run')).after(pvBox);
let rp = null, rpTries = 0, rpLoading = null, pagesMod = null, pagesTries = 0;
let rpWhy = ''; // why there is no preview script: offline before it was fetched, or it could not be loaded
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? (rpWhy = T.mgOffline, Promise.resolve(null))
  : (rpLoading ||= Promise.all([importAgain('../result-preview.js', import.meta, rpTries++), pagesMod || importAgain('../pdf-pages.js', import.meta, pagesTries++)])
    .then(([m, pm]) => { pagesMod = pm; return (rp = m); }, (e) => { console.warn(e); rpWhy = T.rpNoScript; return null; }).finally(() => { rpLoading = null; })));
let src = null; // { file, doc: Promise of the pdf-lib document } of the chosen file, read once for the previews
let pvGen = 0, pvTimer = 0;
const pvSay = (t) => { pvCap.textContent = t; };
function pvClear() { for (const c of pvFrame.querySelectorAll('canvas')) { c.width = 0; c.height = 0; } pvFrame.replaceChildren(); pvBox.dataset.page = ''; }
function schedule(wait = 200) { clearTimeout(pvTimer); pvTimer = setTimeout(drawPreview, wait); }
async function drawPreview() {
  const my = ++pvGen, [file] = picker.files;
  if (!file) return;
  const words = normalizeText(text.value);
  const bad = words ? await badChars(words) : [];
  if (!words || bad.length) { if (my === pvGen) { pvClear(); pvSay(words ? fmt(T.wmBadChars, { chars: bad.join(' ') }) : T.wmPreviewText); } return; }
  const m = await loadPreview();
  if (my !== pvGen) return;
  if (!m) { pvClear(); pvSay(rpWhy); return; }
  if (!src || src.file !== file) src = { file, doc: file.arrayBuffer().then((b) => PDFDocument.load(b, { updateMetadata: false })) };
  let bytes, idx = 0, n = 0;
  try {
    const doc = await src.doc;
    n = doc.getPageCount();
    if (!n) throw new Error('no pages');
    // a Pages field Save PDF would refuse: no picture, and the same sentence Save PDF gives
    let why = '';
    try { const l = ranges.value.trim() ? parseRanges(ranges.value, n) : [0]; if (l.length) idx = l[0]; else why = fmt(T.errNoPages, { text: ranges.value.trim() }); } catch (e) { why = e.message; }
    if (my !== pvGen) return;
    if (why) { pvClear(); pvSay(why); return; }
    pvSay(fmt(T.wmPreviewWait, { page: idx + 1 }));
    const d = await PDFDocument.create();
    const [pg] = await pagesMod.copyPagesClean(PL, doc, d, [idx]);
    d.addPage(pg);
    await addWatermark(PL, d, await d.embedFont(StandardFonts.Helvetica), { ...settings(words), pages: [0] });
    bytes = await d.save({ updateFieldAppearances: false, addDefaultPage: false });
  } catch (e) { if (my === pvGen) { console.warn(e); pvClear(); pvSay(T.mgNoPreview); } return; }
  if (my !== pvGen) return;
  let task = null;
  try {
    if (!m.pdfjsLoaded() && navigator.onLine === false) { pvClear(); pvSay(T.mgOffline); return; }
    let lib;
    try { lib = await m.loadPdfjs(); } catch (e) { if (my === pvGen) { console.warn(e); pvClear(); pvSay(T.mgNoEngine); } return; }
    const { pdfjs, worker } = lib;
    task = m.openByRanges(pdfjs, worker, new Blob([bytes], { type: 'application/pdf' }), false);
    const page = await (await task.promise).getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const fit = Math.min(pvFrame.clientWidth / vp.width, pvFrame.clientHeight / vp.height) * Math.max(vp.width, vp.height);
    const c = await m.drawPage(page, fit);
    if (my !== pvGen) { c.width = 0; c.height = 0; return; }
    c.setAttribute('aria-hidden', 'true');
    pvClear(); pvFrame.append(c);
    pvFrame.setAttribute('aria-label', fmt(T.wmPreviewOf, { page: idx + 1 }));
    pvBox.dataset.page = String(idx + 1); pvBox.dataset.size = String(fit); // the longer side in CSS px (tests draw the saved page the same way)
    pvSay(fmt(T.wmPreview, { page: idx + 1, n }));
  } catch (e) { if (my === pvGen) { console.warn(e); pvClear(); pvSay(T.mgNoPreview); } } finally { if (task) task.destroy().catch(() => {}); }
}
for (const ev of ['input', 'change']) opts.addEventListener(ev, (e) => { if (!pvBox.contains(e.target) && picker.files.length) schedule(); });
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => {
  pvBox.hidden = !files.length; pvGen++; clearTimeout(pvTimer); pvClear();
  if (!files.length) { src = null; return; }
  pvSay(fmt(T.wmPreviewWait, { page: 1 })); schedule(0);
} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

// "1-3, 5, 8-" -> zero-based page indices within [0, n) (the same rules and sentences as Split PDF)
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

// the watermark settings, the same for Save PDF and the preview
const settings = (words) => ({ text: words, size: size.value, opacity: Number(opacity.value), angle: angle.value, layout: layout.value, color: COLORS[color.value] });

// A digital signature covers the bytes of the file; any change, this one too, makes it fail to verify
function signed(doc) {
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const f = form && form.lookupMaybe(PDFName.of('SigFlags'), PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const words = normalizeText(text.value);
  if (!words) throw new UserError(T.errWmText);
  const bad = await badChars(words);
  if (bad.length) throw new UserError(fmt(T.errWmChars, { chars: bad.join(' ') }));
  // updateMetadata: false, so the document information is written back as it was (no Producer, dates or Creator added)
  let doc;
  try { doc = await readPdf(PDFDocument, file, { updateMetadata: false }); } catch (e) {
    // readPdf's sentence for a PDF without pages is about taking pages out (Split PDF); say it for this tool
    if (e instanceof UserError && e.message === fmt(T.errNoPagesInPdf, { file: file.name })) throw new UserError(fmt(T.errWmNoPages, { file: file.name }));
    throw e;
  }
  const n = doc.getPageCount();
  const pages = ranges.value.trim() ? parseRanges(ranges.value, n) : [...Array(n).keys()];
  if (!pages.length) throw new UserError(fmt(T.errNoPages, { text: ranges.value.trim() }));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  await withFile(file, 'pdfRead', () => addWatermark(PL, doc, font, {
    ...settings(words), pages,
    // a long file: show where it is, and let the page draw now and then
    onPage: async (i, total) => { progress(i, total); if (i % 100 === 0) await new Promise((r) => setTimeout(r, 0)); },
  }));
  if (signed(doc)) note(fmt(T.warnSigned, { file: file.name }));
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(file.name)}-watermarked.pdf`);
}));
