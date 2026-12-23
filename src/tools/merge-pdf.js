import { T, el, fmt, filePicker, run, addDownload, baseName, withFile, readPdf, progress, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { copyPagesClean, dropUnreachable, isTooDeep } from '../pdf-pages.js';
import { loadPdfjs, unloadPdfjs, pdfjsLoaded, openByRanges, drawPage } from '../pdf-preview.js';
import { dragFiles, lazyDraw } from '../reorder.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument } = PL;

// ---------- the list: a small picture of each file's first page and its page count ----------
// Drawn on this device with PDF.js, one file at a time and only when its row comes near the screen. Each file is
// opened by byte ranges (pdf-preview.js), so a large scan is not read whole for one small picture, and the document
// is closed right after. The PDF engine is fetched from this site when the first file is added (not on page load, so
// the page stays light); offline before that, the list shows no pictures and the merge works the same. The pictures
// use no font data from the network, so drawing them makes no request once the engine is here.
// The rows keep a fixed space for the picture and one line for the page count, so nothing moves when they arrive.
const SIZE = 56; // longer side of a picture, CSS px
const OPEN_MS = 20000; // a file PDF.js has not opened by then gets "No preview" (the merge does not depend on it)
// after the picture of a file this large the PDF.js worker is ended and started again for the next file: a large
// file's first page can be one big picture, and the worker kept that memory (pdf-preview.js unloadPdfjs)
const BIG_FILE = 32 << 20;
const entries = new Map(); // File -> { file, thumb, meta, canvas, pages, st: wait | done | enc | fail | off | engine }
function entry(file) {
  let e = entries.get(file);
  if (!e) {
    e = { file, thumb: el('span', { class: 'fthumb', 'aria-hidden': 'true' }), meta: el('span', { class: 'fmeta' }), canvas: null, pages: 0, st: 'wait' };
    entries.set(file, e);
    lazy.observe(e.thumb, e);
  }
  return e;
}
const order = () => picker.files;
const show = (e, st, text) => { e.st = st; e.meta.textContent = text; e.meta.classList.toggle('warn', st === 'enc'); e.thumb.classList.toggle('drawn', !!e.canvas); e.thumb.classList.toggle('none', st !== 'done' && st !== 'enc' && st !== 'wait'); };
const pagesText = (n) => fmt(n === 1 ? T.mgPagesOne : T.mgPages, { n });
function release(e) {
  if (!e.canvas) return;
  const c = e.canvas; e.canvas = null;
  c.remove(); c.width = 0; c.height = 0;
  e.thumb.classList.remove('drawn');
  if (e.st === 'done' || e.st === 'enc') e.st = 'wait'; // drawn again when it comes back; the page count stays
}
const lazy = lazyDraw({
  need: (e) => e.st === 'wait' && entries.get(e.file) === e,
  order: (a, b) => order().indexOf(a.file) - order().indexOf(b.file),
  release,
  async draw(e) {
    if (!pdfjsLoaded() && navigator.onLine === false) { show(e, 'off', T.mgOffline); return; }
    let lib;
    try { lib = await loadPdfjs(); } catch (err) {
      console.warn(err);
      for (const x of entries.values()) if (x.st === 'wait') show(x, 'engine', T.mgNoEngine); // a later file tries again
      return;
    }
    const task = openByRanges(lib.pdfjs, lib.worker, e.file, false);
    let timer;
    try {
      const doc = await Promise.race([task.promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not opened within ${OPEN_MS / 1000} s`)), OPEN_MS); })]);
      const { info } = await doc.getMetadata();
      e.pages = doc.numPages;
      if (!e.pages) throw new Error('no pages');
      const c = await drawPage(await doc.getPage(1), SIZE);
      if (entries.get(e.file) !== e) { c.width = 0; c.height = 0; return; } // removed from the list meanwhile
      e.canvas = c; e.thumb.append(c);
      // pdf-lib refuses every encrypted PDF (also one that opens without a password): say so before Start
      if (info && info.EncryptFilterName) show(e, 'enc', T.mgEncrypted); else show(e, 'done', pagesText(e.pages));
    } catch (err) {
      if (err && err.name === 'PasswordException') show(e, 'enc', T.mgEncrypted);
      else { console.warn(err); show(e, 'fail', T.mgNoPreview); }
    } finally {
      clearTimeout(timer);
      await task.destroy().catch(() => {});
      if (e.file.size >= BIG_FILE) await unloadPdfjs();
    }
  },
});
// a file taken out of the list lets go of its picture
function forget(files) {
  const keep = new Set(files);
  for (const [f, e] of entries) if (!keep.has(f)) { lazy.unobserve(e.thumb); release(e); entries.delete(f); }
}

// under the list, shown with it (same task, so it moves nothing the list itself does not) and on touch screens only (style.css)
const touchHint = el('p', { class: 'hint touch-only', id: 'filelist-touch', hidden: '' }, T.mgTouchHint);
document.getElementById('filelist').after(touchHint);
const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: true, decorate: (f) => entry(f), onChange: (files) => { touchHint.hidden = files.length < 2; forget(files); } });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
dragFiles(picker);

document.getElementById('run').addEventListener('click', () => run(async () => {
  const files = picker.files;
  if (files.length < 2) throw new UserError(files.length ? T.needTwo : T.needFiles);
  const out = await PDFDocument.create();
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    // each file on its own, so a failure names the file
    const src = await readPdf(PDFDocument, f, { ignoreEncryption: false });
    const pages = await withFile(f, 'pdfRead', () => copyPagesClean(PL, src, out, src.getPageIndices()).catch((e) => { throw isTooDeep(e) ? new UserError(fmt(T.pgTooDeep, { file: f.name }), String(e.message)) : e; })); // only the copy is put down to the file; links between pages point at the copies (pdf-pages.js)
    pages.forEach((p) => out.addPage(p));
  }
  // named after the first file, so several merges in one download folder can be told apart
  // save() belongs to no single file: run() turns a memory failure into its own sentence
  dropUnreachable(PL, out);
  const bytes = await out.save();
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(files[0].name)}-merged.pdf`);
}));
