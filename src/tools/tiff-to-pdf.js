// TIFF to PDF: the page (options, sentences, PNG and JPG drawing). Reading TIFF is src/tiff-read.js, the PDF is
// written by src/tiff-pdf.js; neither needs a library (Deflate is the browser's own CompressionStream).
import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, progress, setStatus, humanSize, makeCanvas, freeCanvas, canvasToBlob, CanvasLimitError, UserError, explain } from '../common.js';
import { openTiff, classify, TiffError, LIMITS } from '../tiff-read.js';
import { toPdf, pagePicture, pagePng, directJpeg } from '../tiff-pdf.js';

preloadZip(); // the ZIP writer, fetched when idle after load and used only for several results
const opts = document.getElementById('options');
const opt = (v, t) => el('option', { value: v }, t);
const out = el('select', { id: 'tt-out' }, opt('pdf', T.ttOutPdf), opt('pdfEach', T.ttOutPdfEach), opt('png', T.ttOutPng), opt('jpg', T.ttOutJpg));
const paper = el('select', { id: 'tt-paper' }, opt('orig', T.ttPaperOrig), opt('a4', T.a4), opt('letter', T.letter));
const paperLabel = el('label', {}, T.pageSize + ' ', paper);
opts.append(el('label', {}, T.ttOut + ' ', out), paperLabel);
const sync = () => { paperLabel.hidden = out.value === 'png' || out.value === 'jpg'; };
out.addEventListener('change', sync); sync();

const picker = filePicker({ accept: 'image/tiff', multiple: true, reorder: true, skipped: T.ttSkipped, onChange: () => {} });
const num = (n) => Number(n).toLocaleString('en-US');
const count = (n) => (n === 1 ? T.ttPage : fmt(T.ttPages, { n: num(n) }));
const pages = (list) => list.slice(0, 8).map((i) => num(i + 1)).join(', ') + (list.length > 8 ? fmt(T.ttAndMore, { n: num(list.length - 8) }) : '');

// a sentence for a file or page the engine refused
function why(e) {
  const i = e.info || {};
  const k = 'ttWhy_' + e.code;
  return T[k] ? fmt(T[k], { name: i.name || '', bits: i.bits, n: i.n == null ? i.n : num(i.n), why: i.why || '', mb: i.bytes ? num(Math.ceil(i.bytes / 1048576)) : '', limit: i.limit ? num(i.limit / 1048576) : '' }) : fmt(T.ttWhy_damaged, { why: e.code });
}
function fileSentence(e, f) {
  if (e instanceof TiffError) {
    if (e.code === 'empty') return fmt(T.errEmpty, { file: f.name });
    if (e.code === 'notTiff') return fmt(T.ttNotTiff, { file: f.name });
    if (e.code === 'tooManyPages') return fmt(T.ttTooManyPages, { file: f.name, n: num(e.info.n) });
    if (e.code === 'tooManyEntries') return fmt(T.ttTooManyEntries, { file: f.name, n: num(e.info.n) });
    if (e.code === 'tooBig' && e.info.limit) return fmt(T.ttTooBigValues, { file: f.name, mib: num(e.info.limit / 1048576) });
    if (e.code === 'noPages') return fmt(T.ttNoPages, { file: f.name });
    return fmt(T.ttBroken, { file: f.name, why: e.info.why || e.code });
  }
  return explain(e, f, 'image').message;
}
const pageSentence = (file, page, e) => fmt(T.ttPageLeft, { file, page: num(page + 1), why: why(e) });

// what the reader skipped or met in a file (not pages)
function fileNotes(name, t) {
  const n = [];
  if (t.reduced) n.push(fmt(T.ttReduced, { file: name, n: num(t.reduced) }));
  if (t.masks) n.push(fmt(T.ttMasks, { file: name, n: num(t.masks) }));
  if (t.broken) n.push(fmt(t.broken === 'cut' ? T.ttEndsEarly : t.broken === 'tooManyEntries' ? T.ttEntriesLeft : T.ttChainBroken, { file: name, n: num(LIMITS.entries) }));
  return n;
}
const NOTE_KEYS = ['unpremultiplied', 'noResolution', 'relativeResolution', 'shrunk', 'orientation', 'extraDropped', 'alpha', 'bitOrder', 'icc'];

// the summary and notes of one PDF: done pages of one or more files
function pdfSentences(done, failed, skipped, note) {
  const byFile = new Map();
  for (const d of done) { if (!byFile.has(d.file)) byFile.set(d.file, []); byFile.get(d.file).push(d); }
  const lines = [];
  for (const [file, list] of byFile) {
    const kept = list.filter((d) => d.kind !== 'pixels').length, rounded = list.filter((d) => d.notes.includes('unpremultiplied')).length;
    const how = [kept && fmt(T.ttHowKept, { n: num(kept) }), list.length - kept - rounded && fmt(T.ttHowPacked, { n: num(list.length - kept - rounded) }), rounded && fmt(T.ttHowRounded, { n: num(rounded) })].filter(Boolean).join('; ');
    lines.push(fmt(T.ttDone, { file, pages: count(list.length), how }));
    for (const k of NOTE_KEYS) {
      const at = list.filter((d) => d.notes.includes(k)).map((d) => d.page);
      if (at.length) note(fmt(T['ttNote_' + k], { file, pages: pages(at) }));
    }
  }
  for (const s of skipped) for (const m of fileNotes(s.file, { reduced: s.reduced, masks: s.masks, broken: s.broken })) note(m);
  for (const f of failed) note(f.page < 0 ? fileSentence(f.error, { name: f.file }) : pageSentence(f.file, f.page, f.error));
  return lines;
}

const NAME = (stem, ext, used) => { let n = `${stem}.${ext}`; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${stem}-${i}.${ext}`; used.add(n.toLowerCase()); return n; };
const ORIENT = { 2: [-1, 0, 0, 1, 1, 0], 3: [-1, 0, 0, -1, 1, 1], 4: [1, 0, 0, -1, 0, 1], 5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, 1, 0], 7: [0, -1, -1, 0, 1, 1], 8: [0, -1, 1, 0, 0, 1] };

// One page as a PNG or JPG Blob: the engine's RGBA (or the browser's JPEG decoder for JPEG pages), turned as the
// Orientation field says. A JPEG page saved as JPG without turning comes back as it was (directJpeg).
async function pageImage(f, t, p, type, notes) {
  if (type === 'image/jpeg' && p.orient === 1) { const d = await directJpeg(f, p); if (d) { notes.kept.push(p.index); return new Blob([d], { type }); } }
  if (type === 'image/png') { // written here, not by a canvas: every sample as read (a canvas stores colours premultiplied and 8-bit)
    const r = await pagePng(f, t, p);
    if (r) { if (p.orient !== 1) notes.turned.push(p.index); if (r.rounded) notes.rounded.push(p.index); return r.blob; }
  }
  const pic = await pagePicture(f, t, p);
  const [a, actx] = makeCanvas(pic.w, pic.h);
  try {
    if (pic.jpegs) {
      for (const j of pic.jpegs) { const bm = await createImageBitmap(new Blob([j.bytes], { type: 'image/jpeg' })); actx.drawImage(bm, j.x, j.y); bm.close(); }
      if (pic.invert) { const d = actx.getImageData(0, 0, pic.w, pic.h); for (let i = 0; i < d.data.length; i += 4) { d.data[i] = 255 - d.data[i]; d.data[i + 1] = 255 - d.data[i + 1]; d.data[i + 2] = 255 - d.data[i + 2]; } actx.putImageData(d, 0, 0); }
    } else actx.putImageData(new ImageData(pic.rgba, pic.w, pic.h), 0, 0);
    if (pic.reduced) notes.reduced.push(p.index);
    const turn = ORIENT[p.orient];
    const W = p.orient >= 5 ? pic.h : pic.w, H = p.orient >= 5 ? pic.w : pic.h;
    let c = a, ctx = actx;
    if (turn || type === 'image/jpeg') {
      [c, ctx] = makeCanvas(W, H);
      if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); if (classify(p).alpha >= 0) notes.white.push(p.index); }
      if (turn) ctx.setTransform(turn[0], turn[1], turn[2], turn[3], turn[4] * W, turn[5] * H);
      ctx.drawImage(a, 0, 0);
    }
    if (turn) notes.turned.push(p.index);
    try { return await canvasToBlob(c, type, 0.92); } finally { if (c !== a) freeCanvas(c); }
  } finally { freeCanvas(a); }
}

async function pictures(files, type, note) {
  const ext = type === 'image/png' ? 'png' : 'jpg', results = [], used = new Set(), failed = [];
  let total = 0;
  const opened = [];
  for (const f of files) {
    try { const t = await openTiff(f); opened.push([f, t]); total += t.pages.length; for (const m of fileNotes(f.name, { reduced: t.skippedReduced, masks: t.skippedMask, broken: t.broken })) note(m); } catch (e) { failed.push(fileSentence(e, f)); }
  }
  let k = 0;
  for (const [f, t] of opened) {
    const notes = { kept: [], reduced: [], white: [], turned: [], rounded: [] };
    let made = 0;
    for (const p of t.pages) {
      progress(++k, total);
      if (total === 1 || k === 1) setStatus(fmt(T.ttWorking, { file: f.name, page: num(p.index + 1), n: num(t.pages.length) }));
      try {
        const blob = await pageImage(f, t, p, type, notes);
        const stem = t.pages.length === 1 ? baseName(f.name) : `${baseName(f.name)}-p${String(p.index + 1).padStart(String(t.pages.length).length, '0')}`;
        const name = NAME(stem, ext, used);
        results.push({ name, blob }); addDownload(blob, name); made++;
      } catch (e) {
        if (e instanceof TiffError) failed.push(pageSentence(f.name, p.index, e));
        else if (e instanceof CanvasLimitError) failed.push(fmt(T.ttPageLeft, { file: f.name, page: num(p.index + 1), why: fmt(T.ttWhy_canvas, { w: num(e.w), h: num(e.h) }) }));
        else { console.warn(e); failed.push(fmt(T.ttPageLeft, { file: f.name, page: num(p.index + 1), why: explain(e, f, 'image').message })); }
      }
    }
    if (made) note(fmt(T.ttDonePictures, { file: f.name, pages: count(made), fmt: ext.toUpperCase() }));
    if (notes.kept.length) note(fmt(T.ttNote_jpegKept, { file: f.name, pages: pages(notes.kept) }));
    if (notes.reduced.length) note(fmt(T.ttNote_reduced, { file: f.name, pages: pages(notes.reduced) }));
    if (notes.white.length) note(fmt(T.ttNote_white, { file: f.name, pages: pages(notes.white) }));
    if (notes.turned.length) note(fmt(T.ttNote_orientation, { file: f.name, pages: pages(notes.turned) }));
    if (notes.rounded.length) note(fmt(T.ttNote_unpremultiplied, { file: f.name, pages: pages(notes.rounded) }));
  }
  if (!results.length) throw new UserError(failed.join(' ') || T.ttNothing);
  for (const s of failed) note(s);
  if (results.length > 1) await zipAndDownload(results, `${baseName(files[0].name)}-${ext}.zip`, note);
}

async function pdfs(files, each, note) {
  const groups = each ? files.map((f) => [f]) : [files];
  const made = [], used = new Set(), errors = [];
  let inBytes = 0, outBytes = 0;
  for (const g of groups) {
    let r;
    try {
      r = await toPdf(g.map((f) => ({ src: f, name: f.name })), { paper: paper.value, onPage: (i, n, file, page) => { progress(i, n); if (i === 1 || n < 20) setStatus(fmt(T.ttWorking, { file, page: num(page + 1), n: num(n) })); } });
    } catch (e) {
      if (!(e instanceof TiffError) || e.code !== 'nothing') throw e;
      for (const f of e.info.failed) errors.push(f.page < 0 ? fileSentence(f.error, files.find((x) => x.name === f.file) || { name: f.file }) : pageSentence(f.file, f.page, f.error));
      continue;
    }
    const stem = baseName(g[0].name);
    const name = NAME(g.length === 1 ? stem : `${stem}-combined`, 'pdf', used);
    const a = addDownload(r.blob, name);
    made.push({ name, blob: r.blob });
    const lines = pdfSentences(r.done, r.failed, r.skipped, note);
    a.parentElement.append(el('p', { class: 'sl-result' }, lines.join(' ')));
    const ins = g.reduce((s, f) => s + f.size, 0);
    inBytes += ins; outBytes += r.blob.size;
  }
  if (!made.length) throw new UserError(errors.join(' ') || T.ttNothing);
  for (const s of errors) note(s);
  if (outBytes > inBytes) note(fmt(T.ttBigger, { out: humanSize(outBytes), in: humanSize(inBytes) }));
  if (made.length > 1) await zipAndDownload(made, `${baseName(files[0].name)}-pdf.zip`, note);
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const o = out.value;
  if (o === 'png' || o === 'jpg') return pictures(files, o === 'png' ? 'image/png' : 'image/jpeg', note);
  return pdfs(files, o === 'pdfEach', note);
}));
