import { T, importAgain, UserError } from './common.js';

// PDF.js for previews drawn on this device (Organize PDF Pages: every page; Merge PDF: the first page of each file).
// The engine and its worker come from this site; nothing leaves the device. Moved here from organize-pdf.js
// (2026-11-30) unchanged, so both tools load, open and draw the same way.

// ---------- the engine ----------
const WORKER_WAIT_MS = 30000;
let lib = null, mod = null, modTries = 0; // the engine with its worker; the engine module alone (kept by unloadPdfjs)
export const libUrl = (p) => (import.meta.resolve ? import.meta.resolve(p) : new URL(p, import.meta.url).href);
function startWorker() {
  const port = new Worker(libUrl('../vendor/pdfjs/pdf.worker.min.mjs'), { type: 'module' });
  return new Promise((resolve, reject) => {
    const done = (ok, why) => { clearTimeout(timer); port.removeEventListener('message', onMsg); port.removeEventListener('error', onErr); if (ok) resolve(port); else { port.terminate(); reject(new Error(why)); } };
    const onMsg = () => done(true);
    const onErr = (e) => { e.preventDefault(); done(false, 'PDF.js worker failed to load'); };
    const timer = setTimeout(() => done(false, `PDF.js worker did not start within ${WORKER_WAIT_MS / 1000} s`), WORKER_WAIT_MS);
    port.addEventListener('message', onMsg);
    port.addEventListener('error', onErr);
  });
}
export const pdfjsLoaded = () => !!lib;
export function loadPdfjs() {
  mod ||= importAgain('../vendor/pdfjs/pdf.min.mjs', import.meta, modTries++).catch((e) => { mod = null; throw e; });
  lib ||= Promise.all([mod, startWorker()])
    .then(([pdfjs, port]) => ({ pdfjs, worker: new pdfjs.PDFWorker({ port }), port }))
    .catch((e) => { lib = null; throw new UserError(T.errPreviewEngine, String((e && e.message) || e)); });
  return lib;
}

// Ends the worker, which gives back all of its memory at once. Merge PDF does this after the picture of a large
// file: after drawing the first pages of two 100 MB files with one large uncompressed picture each, the browser held
// about 780 MB more than at page load until Start (with the restart: 54 to 186 MB more; improve/data/2026-11-30-merge-ui,
// memory-no-restart.csv and memory.csv), memory the merge itself then needs. The next loadPdfjs() starts a
// new worker from the same address (the browser's cache has its script); the engine module stays loaded.
export async function unloadPdfjs() {
  const l = lib; lib = null;
  if (!l) return;
  try { const { worker, port } = await l; worker.destroy(); port.terminate(); } catch {}
}

// ---------- font data ----------
// Font data for PDFs whose fonts are not inside the file: fetched from this site only when a page needs it,
// on the page (not in the worker), so a failure (offline) leaves that text out of the preview instead of an error.
const fontData = new Map();
let fontHook = () => {};
export const onFontMissing = (f) => { fontHook = f; }; // some preview text could not be drawn (font data not loaded)
async function getFontData(url) {
  if (fontData.has(url)) return fontData.get(url);
  const r = await fetch(url).catch((e) => { fontHook(); throw e; });
  if (!r.ok) fontHook();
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
// No font data at all (Merge PDF's small first-page pictures): such text is left out of the picture, and nothing is
// fetched. PDF.js falls back to the device's own fonts for the 14 standard ones.
class NoCMap { async fetch({ name }) { throw new Error('no character map for small previews: ' + name); } }
class NoFont { async fetch({ filename }) { throw new Error('no font data for small previews: ' + filename); } }

// JPEG pictures in a page are decoded by PDF.js itself, not by the browser's ImageDecoder: that decoder turns a
// camera photo by its Exif orientation, but a PDF's JPEG is shown with its pixels as stored (as Poppler draws it),
// so with it a photo marked "orientation 6" was drawn a quarter turn off. PDF.js's own default leaves the decoder
// out only where the page has a `chrome` object; this makes every browser draw the same page.
export const JPEG_AS_STORED = { isImageDecoderSupported: false };

// The options every preview document is opened with. fonts: false for previews that must make no request.
export function docOptions(fonts = true) {
  return fonts
    ? { cMapUrl: libUrl('../vendor/pdfjs/cmaps/'), cMapPacked: true, standardFontDataUrl: libUrl('../vendor/pdfjs/standard_fonts/'), isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: CMapFactory, StandardFontDataFactory: FontFactory, ...JPEG_AS_STORED }
    : { cMapUrl: null, cMapPacked: true, standardFontDataUrl: null, isEvalSupported: false, useWorkerFetch: false, CMapReaderFactory: NoCMap, StandardFontDataFactory: NoFont, ...JPEG_AS_STORED };
}

// Opens a file without reading all of it: PDF.js asks for the byte ranges it needs (for one page of a large scan,
// a small part of the file), and each is read with file.slice. disableAutoFetch keeps it from reading the rest in the
// background. Returns the loading task (its .promise is the document; .destroy() lets go of everything).
export function openByRanges(pdfjs, worker, file, fonts) {
  const t = new pdfjs.PDFDataRangeTransport(file.size, null);
  let task = null;
  t.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer().then((b) => t.onDataRange(begin, new Uint8Array(b)), (e) => { console.warn(e); if (task) task.destroy(); });
  };
  task = pdfjs.getDocument({ worker, range: t, length: file.size, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 18, ...docOptions(fonts) });
  return task;
}

// ---------- drawing ----------
// Draws one page into canvas c (a new one if none is given) so that its longer side is `size` CSS px, times the
// screen's pixel ratio (at most 2), on white. The page's own /Rotate is part of the picture.
export async function drawPage(page, size, c = document.createElement('canvas')) {
  const vp1 = page.getViewport({ scale: 1 }); // includes the page's own /Rotate
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const scale = (size * ratio) / Math.max(vp1.width, vp1.height);
  const vp = page.getViewport({ scale });
  c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
  c.style.width = `${c.width / ratio}px`; c.style.height = `${c.height / ratio}px`;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  return c;
}

// Does the file name an /Encrypt dictionary (in its trailer or cross-reference stream)? Read in 4 MB pieces
// that overlap by 16 bytes, so a large file is not held twice.
export async function hasEncrypt(file) {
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
