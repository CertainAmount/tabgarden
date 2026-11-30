import { T, el, fmt, filePicker, run, addDownload, importAgain, afterLoad, baseName, withFile, readPdf, makeCanvas, freeCanvas, UserError } from '../common.js';
import * as LP from '../long-page.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, PDFDict, PDFName, PDFNumber } = PL;

// Split Long PDF Page: one PDF; every page taller than the chosen paper (at the paper's width) is cut into pages of
// that paper, at gaps between lines of text (src/long-page.js). PDF.js draws each long page once, in strips, at about
// 1.5 pixels per point, only to find the gaps and to show where the cuts go; the saved file is made by pdf-lib from
// the page's own content, which is not drawn again. Nothing is uploaded.

// ---------- PDF.js (same loading scheme as organize-pdf.js) ----------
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
    .catch((e) => { lib = null; throw new UserError(T.errLpEngine, String((e && e.message) || e)); });
  return lib;
}
// fetched when the browser is idle after load, so the tool also works after the network is gone
afterLoad(() => loadPdfjs().catch(() => {}));
// No font data or character maps are fetched (no cMapUrl, no standardFontDataUrl): a font that is not inside the
// file is drawn with a stand-in or not at all, which is enough to see where lines are, and the lines are also read
// from the content stream itself (long-page.js pageTexts). So reading a file makes no network request.

// ---------- options ----------
const opts = document.getElementById('options');
const size = el('select', { id: 'lp-size' }, el('option', { value: 'a4' }, T.a4), el('option', { value: 'letter' }, T.letter), el('option', { value: 'custom' }, T.lpCustom));
const height = el('input', { id: 'lp-height', type: 'text', inputmode: 'decimal', value: '297', size: '6', autocomplete: 'off', 'aria-describedby': 'lp-height-hint' });
const heightRow = el('label', { hidden: '' }, T.lpHeight + ' ', height);
const heightHint = el('p', { id: 'lp-height-hint', class: 'hint', hidden: '' }, fmt(T.lpHeightHint, { min: 50, max: 5000 }));
const noEnlarge = el('input', { id: 'lp-noenlarge', type: 'checkbox', checked: '' });
const enlargeRow = el('label', { class: 'check' }, noEnlarge, ' ' + T.lpNoEnlarge);
const preview = el('div', { id: 'lp-preview', class: 'lp-preview' });
const previewNote = el('p', { id: 'lp-preview-note', class: 'hint', 'aria-live': 'polite' });
opts.append(el('label', {}, T.pageSize + ' ', size), heightRow, heightHint, enlargeRow, previewNote, preview);

const MIN_MM = 50, MAX_MM = 5000;
// the options as long-page.js takes them; throws UserError for a height it cannot use
function chosen() {
  if (size.value !== 'custom') return { paper: size.value, noEnlarge: noEnlarge.checked };
  const t = height.value.trim().replace(',', '.');
  const mm = /^(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : NaN;
  if (!(mm >= MIN_MM && mm <= MAX_MM)) throw new UserError(fmt(T.errLpHeight, { min: MIN_MM, max: MAX_MM }));
  return { paper: 'custom', customHeight: LP.mmToPt(mm), noEnlarge: true };
}
const paperName = (o) => (o.paper === 'a4' ? T.a4 : o.paper === 'letter' ? T.letter : fmt(T.lpCustomName, { mm: mmText(LP.ptToMm(o.customHeight)) }));
const mmText = (mm) => (Math.round(mm)).toLocaleString('en-US');
const mm1 = (mm) => mm.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); // limits shown to 0.1 mm, so a page just over one does not read as equal to it

// ---------- reading the file: a pdf-lib copy for planning, PDF.js for the gaps ----------
// Rows are drawn at about 1.5 px per point, at most MAX_W px wide, in strips of 2,048 rows; a page needing more than
// MAX_ROWS rows is drawn at a lower resolution. Below MIN_PX px per point the gaps between lines get too thin to see,
// so a page that needs less (wider than MAX_W / MIN_PX = 4,000 pt, or longer than MAX_ROWS / MIN_PX = 160,000 pt,
// about 56 m) is refused, with the reason that applies (fact check 2026-11-30: a 1,440 pt wide page was refused as
// "longer than 56 m" when MAX_W was 1,000).
const PX_PER_PT = 1.5, MAX_W = 3000, STRIP = 2048, MAX_ROWS = 120000, MIN_PX = 0.75;
const THUMB_W = 160, THUMB_MAX_H = 6000;
let state = null; // { file, bytes, pdf (PDF.js), rasters: Map(page index -> { diffs, ranges, rows, rpu, thumb }) }
let job = 0;
async function rasterOf(st, i, setup) {
  if (st.rasters.has(i)) return st.rasters.get(i);
  const page = await st.pdf.getPage(i + 1);
  const vp1 = page.getViewport({ scale: 1 });
  let px = Math.min(PX_PER_PT, MAX_W / setup.vw);
  if (px < MIN_PX) throw new UserError(fmt(T.errLpTooWide, { file: st.file.name, page: i + 1, mm: mm1(LP.ptToMm(setup.vw)), max: mm1(LP.ptToMm(MAX_W / MIN_PX)) }));
  if (setup.vh * px > MAX_ROWS) px = MAX_ROWS / setup.vh;
  if (px < MIN_PX) throw new UserError(fmt(T.errLpTooLong, { file: st.file.name, page: i + 1, m: (LP.ptToMm(setup.vh) / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }), max: Math.floor(LP.ptToMm(MAX_ROWS / MIN_PX) / 1000) }));
  const scale = (setup.vw * px) / vp1.width; // PDF.js viewport units to pixels (whether or not it applies UserUnit)
  const W = Math.max(1, Math.round(vp1.width * scale)), R = Math.max(2, Math.round(vp1.height * scale));
  const tw = Math.max(8, Math.min(THUMB_W, Math.floor((THUMB_MAX_H * W) / R))), th = Math.max(1, Math.round((R * tw) / W));
  const [thumb, tctx] = makeCanvas(tw, th);
  const diffs = new Uint8Array(R - 1), ranges = new Uint8Array(R);
  let at = 0, prev = null;
  st.shown = 0;
  const [c, ctx] = makeCanvas(W, Math.min(STRIP, R), { willReadFrequently: true });
  try {
    for (let top = 0; top < R; top += STRIP) {
      const h = Math.min(STRIP, R - top);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, c.height);
      const vp = page.getViewport({ scale, offsetY: -top });
      await page.render({ canvasContext: ctx, viewport: vp, annotationMode: 0, background: '#fff' }).promise;
      const px4 = ctx.getImageData(0, 0, W, h).data;
      const d = LP.rowDiffs(px4, W, h, prev);
      diffs.set(d, at); ranges.set(LP.rowRanges(px4, W, h), top); at += d.length;
      prev = px4.slice((h - 1) * W * 4, h * W * 4);
      tctx.drawImage(c, 0, 0, W, h, 0, (top * th) / R, tw, (h * th) / R);
      // a long page takes seconds: the note under the options says how far it is, in steps of 10% (review 2026-11-30)
      const pct = Math.floor(((top + h) / R) * 10) * 10;
      if (R > STRIP * 4 && pct < 100 && pct > (st.shown || 0)) { st.shown = pct; previewNote.textContent = fmt(T.lpFindingPct, { file: st.file.name, page: i + 1, pct }); }
    }
  } finally { freeCanvas(c); page.cleanup(); }
  const r = { diffs, ranges, rows: R, rpu: R / setup.height, thumb };
  st.rasters.set(i, r);
  return r;
}
async function open(file) {
  const my = ++job;
  if (state) { state.rasters.forEach((r) => freeCanvas(r.thumb)); state.pdf && state.pdf.destroy(); }
  state = null; preview.replaceChildren(); previewNote.textContent = '';
  if (!file) return null;
  previewNote.textContent = fmt(T.lpFinding, { file: file.name });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await readPdf(PDFDocument, file, { updateMetadata: false });
  const { pdfjs, worker } = await loadPdfjs();
  const pdf = await withFile(file, 'pdf', () => pdfjs.getDocument({ worker, data: bytes.slice(), isEvalSupported: false, useWorkerFetch: false, useSystemFonts: true }).promise);
  if (my !== job) { pdf.destroy(); return null; }
  state = { file, bytes, doc, pdf, rasters: new Map() };
  return state;
}

// ---------- the plan and its preview ----------
let planned = null; // { st, key, list } for the current file and options
const keyOf = (o) => JSON.stringify(o);
async function planFor(st, o) {
  const key = keyOf(o);
  if (planned && planned.st === st && planned.key === key) return planned.list;
  const list = await withFile(st.file, 'pdfRead', () => LP.plan(PL, st.doc, o, (i, setup) => rasterOf(st, i, setup)));
  planned = { st, key, list };
  return list;
}
function drawPreview(st, o, list) {
  preview.replaceChildren();
  const long = list.filter((p) => p.cuts);
  const turned = list.filter((p) => p.setup.reason === 'rotated' && p.setup.height > p.setup.piece);
  const lines = [];
  if (!long.length) lines.push(fmt(T.lpNoLong, { file: st.file.name, paper: paperName(o) }));
  for (const p of long.slice(0, 20)) {
    const { setup, cuts } = p;
    const mm = (u) => mmText(LP.ptToMm(u * setup.g.uu));
    // the exact cut places (in the page's own units, from the top) for tests and the research script
    const figure = el('figure', { class: 'lp-page', 'data-page': String(p.index), 'data-cuts': JSON.stringify(cuts.map((c) => c.at)), 'data-kinds': cuts.map((c) => c.kind[0]).join('') });
    const r = st.rasters.get(p.index);
    if (r && r.thumb) {
      const [c, ctx] = makeCanvas(r.thumb.width, r.thumb.height);
      ctx.drawImage(r.thumb, 0, 0);
      ctx.strokeStyle = '#d00'; ctx.lineWidth = 2;
      for (const cut of cuts) { const y = Math.round((cut.at / setup.height) * c.height) + 0.5; ctx.setLineDash(cut.kind === 'blank' ? [] : [6, 4]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(c.width, y); ctx.stroke(); }
      c.setAttribute('aria-hidden', 'true');
      figure.append(el('div', { class: 'lp-scroll', tabindex: '0', role: 'region', 'aria-label': fmt(T.lpPreviewLabel, { page: p.index + 1 }) }, c));
    }
    const caption = [fmt(cuts.length + 1 === 1 ? T.lpPlanOne : T.lpPlan, { page: p.index + 1, w: mm(setup.g.box[2] - setup.g.box[0]), h: mm(setup.height), n: cuts.length + 1, paper: paperName(o) }),
      fmt(T.lpCuts, { list: cuts.slice(0, 40).map((c) => mm(c.at)).join(', ') + (cuts.length > 40 ? ' ' + fmt(T.lpCutsMore, { n: cuts.length - 40 }) : '') })];
    const pic = cuts.map((c, k) => (c.kind === 'picture' ? k + 1 : 0)).filter(Boolean), forced = cuts.map((c, k) => (c.kind === 'forced' ? k + 1 : 0)).filter(Boolean);
    if (pic.length) caption.push(fmt(T.lpPicture, { list: pic.join(', ') }));
    if (forced.length) caption.push(fmt(T.lpForced, { list: forced.join(', ') }));
    figure.append(el('figcaption', {}, caption.join(' ')));
    preview.append(figure);
  }
  if (long.length > 20) lines.push(fmt(T.lpMorePages, { n: long.length - 20 }));
  if (turned.length) lines.push(fmt(T.lpRotated, { pages: turned.map((p) => p.index + 1).join(', ') }));
  previewNote.textContent = lines.join(' ');
}
// redone when the file or an option changes; a newer request wins
let showing = 0;
async function refresh(file) {
  const my = ++showing;
  try {
    const st = file === undefined ? state : await open(file);
    if (!st || my !== showing) return;
    let o;
    try { o = chosen(); } catch (e) { previewNote.textContent = e.message; preview.replaceChildren(); return; }
    const list = await planFor(st, o);
    if (my === showing && st === state) drawPreview(st, o, list);
  } catch (e) {
    if (my !== showing) return;
    preview.replaceChildren();
    previewNote.textContent = (e instanceof UserError ? e : new UserError(String((e && e.message) || e))).message;
    console.warn(e);
  } finally { const box = document.getElementById('progress'); if (box && my === showing) box.hidden = true; }
}

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { planned = null; refresh(files[0] || null); } });
size.addEventListener('change', () => { heightRow.hidden = heightHint.hidden = size.value !== 'custom'; enlargeRow.hidden = size.value === 'custom'; refresh(); });
noEnlarge.addEventListener('change', () => refresh());
let typing = 0;
height.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => refresh(), 400); });

// A digital signature covers the bytes of the file; splitting a page changes them
function signed(doc) {
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const f = form && form.lookupMaybe(PDFName.of('SigFlags'), PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}

// a run that stops with an error leaves no "Finding the gaps…" line behind (review 2026-11-30)
const clearFinding = () => { if (!preview.children.length) previewNote.textContent = ''; };
document.getElementById('run').addEventListener('click', () => run(async (note) => { try { await save(note); } catch (e) { clearFinding(); throw e; } }));
async function save(note) {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const o = chosen();
  ++showing; // a preview still being made for an older choice does not draw over this run's
  const st = state && state.file === file ? state : await open(file);
  if (!st) throw new UserError(T.needFile);
  const list = await planFor(st, o);
  if (!list.some((p) => p.cuts)) {
    // a long page that is turned is kept; say so rather than only "nothing to split"
    const turned = list.filter((p) => p.setup.reason === 'rotated' && p.setup.height > p.setup.piece).map((p) => p.index + 1);
    throw new UserError(turned.length ? fmt(T.lpOnlyRotated, { file: file.name, pages: turned.join(', ') }) : fmt(T.lpNoLong, { file: file.name, paper: paperName(o) }));
  }
  drawPreview(st, o, list);
  // a fresh copy to change (the planning copy stays as read)
  const doc = await withFile(file, 'pdfRead', () => PDFDocument.load(st.bytes, { updateMetadata: false }));
  const done = await withFile(file, 'pdfRead', async () => LP.apply(PL, doc, (await LP.plan(PL, doc, o, (i) => st.rasters.get(i)))));
  const pieces = done.reduce((t, d) => t + d.pieces, 0), others = list.length - done.length;
  // what became of the pages: a line above the download link (warnings go to the status line)
  const summary = [fmt(done.length === 1 ? T.lpDoneOne : T.lpDone, { long: done.length, n: pieces, paper: paperName(o), total: doc.getPageCount() })];
  if (others) summary.push(fmt(others === 1 ? T.lpOthersOne : T.lpOthers, { n: others }));
  const forced = done.reduce((t, d) => t + d.forced, 0), picture = done.reduce((t, d) => t + d.picture, 0);
  if (forced) note(fmt(T.lpForcedNote, { n: forced }));
  if (picture) note(fmt(T.lpPictureNote, { n: picture }));
  if (signed(doc)) note(fmt(T.lpSigned, { file: file.name }));
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
  const suffix = o.paper === 'custom' ? 'split' : o.paper;
  document.getElementById('output').append(el('p', { class: 'lp-summary' }, summary.join(' ')));
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(file.name)}-${suffix}.pdf`);
}
