import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, importAgain, baseName, canvasToBlob, canvasFits, makeCanvas, freeCanvas, withFile, progress, humanSize, UserError, CanvasLimitError, explain } from '../common.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// PDF.js (about 1.4 MB with its worker) is not part of the first page load: it is fetched when the browser is
// idle after the page has loaded, and its worker is started right then. Before this, the worker was fetched
// when Start was pressed, so the tool failed if the connection had dropped in between (the other five tools
// already worked offline). Pressing Start before the idle preload has finished simply waits for the same load.
// The worker counts as started only when it has sent its first message ("ready"). If its script cannot be
// fetched (connection lost before the preload finished) the Worker fires "error"; a worker that neither
// answers nor fails is given up after WORKER_WAIT_MS. Either way the cached promise is dropped, so the next
// Start tries again, and the user gets a sentence instead of a "Working…" that never ends.
const WORKER_WAIT_MS = 30000;
let lib = null, libTries = 0;
// Library URLs go through the page's import map, which points them to the content-hashed copies the site caches
// for a year (build.mjs); without import map support they stay the plain paths beside this file.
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
  lib ||= Promise.all([importAgain('../../vendor/pdfjs/pdf.min.mjs', import.meta, libTries++), startWorker()]).then(([pdfjs, port]) => (
    // one PDFWorker for the whole visit; passing it to getDocument means pdf.destroy() does not end it
    { pdfjs, worker: new pdfjs.PDFWorker({ port }) }
  )).catch((e) => { lib = null; throw new UserError(T.errEngine, String((e && e.message) || e)); });
  return lib;
}
// Font data (character maps for CJK text whose font is not inside the PDF, and PDF.js's standard fonts) is
// fetched from this site only when a PDF needs it. These factories fetch it on the page instead of in the
// worker, keep what was loaded for the rest of the visit, and remember what could not be loaded (for example
// offline), so the result says that some text may be missing instead of a plain "Done.".
const fontData = new Map(), fontMissing = new Set();
async function getFontData(url, key) {
  if (fontData.has(url)) return fontData.get(url);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = new Uint8Array(await r.arrayBuffer());
    fontData.set(url, d);
    return d;
  } catch (e) { fontMissing.add(key); throw e; }
}
class CMapFactory {
  constructor({ baseUrl, isCompressed = true }) { this.baseUrl = baseUrl; this.isCompressed = isCompressed; }
  async fetch({ name }) { return { cMapData: await getFontData(this.baseUrl + name + (this.isCompressed ? '.bcmap' : ''), name), isCompressed: this.isCompressed }; }
}
class FontFactory {
  constructor({ baseUrl }) { this.baseUrl = baseUrl; }
  async fetch({ filename }) { return getFontData(this.baseUrl + filename, filename); }
}
const whenIdle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 200));
if (document.readyState === 'complete') whenIdle(() => loadPdfjs().catch(() => {}));
else addEventListener('load', () => whenIdle(() => loadPdfjs().catch(() => {})), { once: true });

const opts = document.getElementById('options');
const fmtSel = el('select', { id: 'format' }, el('option', { value: 'image/png' }, 'PNG'), el('option', { value: 'image/jpeg' }, 'JPG'));
const DPI = { 1: '72 dpi', 2: '144 dpi', 3: '216 dpi' };
const scale = el('select', { id: 'scale' }, el('option', { value: '1' }, DPI[1]), el('option', { value: '2', selected: 'selected' }, DPI[2]), el('option', { value: '3' }, DPI[3]));
opts.append(el('label', {}, T.format + ' ', fmtSel), el('label', {}, T.scale + ' ', scale));

// The pictures themselves, under the links (src/result-preview.js): that module is fetched when a file is chosen, not
// with the page; offline before then, the run gives its files without the pictures.
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { if (files.length) loadPreview(); } });

// How many bytes of finished images we keep in the tab before stopping with a message instead of letting
// the browser kill the tab. All results stay in memory until the tab is closed or the tool is run again.
// A fixed safety margin, lower on devices that report little memory (navigator.deviceMemory: Chromium only,
// in GB, capped at 8). Safari and Firefox do not report it, and phones are where memory runs out, so the
// fallback is the conservative 512 MB (what a 4 GB device gets), not the 1 GB a desktop Chrome gets.
function outputBudget() {
  const gb = navigator.deviceMemory || 4;
  return Math.min(1024, gb * 128) * 1024 * 1024;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  fontMissing.clear();
  const { pdfjs, worker } = await loadPdfjs();
  // isImageDecoderSupported false: a page's JPEG is drawn with its pixels as stored, not turned by its Exif orientation
  // (as PDF viewers show it; the same option as the previews in src/pdf-preview.js)
  const pdf = await withFile(file, 'pdf', async () => pdfjs.getDocument({ worker, data: new Uint8Array(await file.arrayBuffer()), cMapUrl: libUrl('../../vendor/pdfjs/cmaps/'), cMapPacked: true, standardFontDataUrl: libUrl('../../vendor/pdfjs/standard_fonts/'), isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: CMapFactory, StandardFontDataFactory: FontFactory, isImageDecoderSupported: false }).promise);
  // a PDF with no pages: a sentence like Merge and Split give, not a "Done." with nothing to download
  if (!pdf.numPages) { await pdf.destroy(); throw new UserError(fmt(T.errNoPagesInPdf, { file: file.name })); }
  const ext = fmtSel.value === 'image/png' ? 'png' : 'jpg';
  const s = Number(scale.value), n = pdf.numPages, budget = outputBudget();
  const out = [];
  let total = 0, canvas = null;
  // the preview box goes up now, one cell per page with its name; each picture arrives as its page is done
  const show = await loadPreview(), ready = [];
  const nameOf = (i) => `${baseName(file.name)}-${String(i).padStart(3, '0')}.${ext}`;
  const pv = show ? show.images(Array.from({ length: n }, (_, k) => ({ name: nameOf(k + 1), ready: new Promise((r) => ready.push(r)) }))) : null;
  try {
    for (let i = 1; i <= n; i++) {
      progress(i, n);
      const page = await withFile(file, 'pdf', () => pdf.getPage(i));
      const vp = page.getViewport({ scale: s });
      const w = Math.floor(vp.width), h = Math.floor(vp.height);
      if (!canvasFits(w, h)) { // say which resolution would work, before drawing anything
        const fits = [1, 2, 3].filter((k) => { const v = page.getViewport({ scale: k }); return canvasFits(Math.floor(v.width), Math.floor(v.height)); });
        const lower = fits.filter((k) => k < s);
        throw new UserError(fmt(T.errPageTooBig, { page: i, w, h, dpi: DPI[s] }) + ' ' + (lower.length ? fmt(T.tryDpi, { dpi: DPI[lower[lower.length - 1]] }) : T.noDpiFits));
      }
      let blob;
      try {
        // one canvas for all pages: resizing it clears it and frees the old pixels. Inside this try, so a canvas
        // the browser refuses (memory) gets the same sentences as a failed drawing, with the file name.
        if (!canvas) [canvas] = makeCanvas(w, h); else { canvas.width = w; canvas.height = h; }
        const ctx = canvas.getContext('2d');
        if (ext === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        blob = await canvasToBlob(canvas, fmtSel.value, 0.92);
      } catch (e) {
        // The browser could not give a canvas this large (memory, not the size rule above): on the first page,
        // say which file and resolution, and what to choose instead.
        if (i === 1 && (e instanceof CanvasLimitError || /memory|allocation/i.test(String(e && e.message)))) {
          throw new UserError(s > 1 ? fmt(T.errFirstPage, { file: file.name, dpi: DPI[s], lower: DPI[s - 1] }) : fmt(T.errFirstPageLow, { file: file.name }), String(e && e.message));
        }
        throw explain(e, file, 'pdf');
      }
      page.cleanup(); // drop this page's decoded images and fonts
      total += blob.size;
      // Stop early, with the pages done so far still downloadable, if the whole document would not fit.
      const estimate = (total / i) * n;
      if (i === 1 && estimate > budget) {
        throw new UserError(fmt(T.errTooMuch, { n, size: humanSize(estimate), limit: humanSize(budget) }));
      }
      if (total > budget) {
        out.push({ name: `${baseName(file.name)}-${String(i).padStart(3, '0')}.${ext}`, blob });
        addDownload(blob, out[out.length - 1].name);
        // the pages done so far also get their ZIP (it points to the same pictures, so it adds little memory);
        // run() saves it even though the task stopped
        const stopped = [];
        if (out.length > 1) await zipAndDownload(out, `${baseName(file.name)}-images.zip`, (m) => stopped.push(m));
        throw new UserError([fmt(T.errStopped, { i, n, size: humanSize(total), limit: humanSize(budget) }), ...stopped].join(' '));
      }
      const name = nameOf(i);
      out.push({ name, blob });
      addDownload(blob, name);
      if (ready[i - 1]) ready[i - 1](blob);
    }
  } catch (e) { if (pv) pv.remove(); throw e; } finally {
    freeCanvas(canvas);
    await pdf.destroy();
  }
  if (fontMissing.size) { note(fmt(T.warnFontData, { file: file.name })); fontMissing.clear(); }
  if (out.length > 1) await zipAndDownload(out, `${baseName(file.name)}-images.zip`, note);
}));
