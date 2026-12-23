import { T, el, fmt, filePicker, run, addDownload, preloadZip, zipBlob, baseName, loadImage, canvasToBlob, resizeCanvas, freeCanvas, freeImage, isCutOff, sniff, isAnimated, withFile, mimeOf, UserError, afterLoad } from '../common.js';
import { shownSize, naturalSize, SHOWN_HEAD, NATURAL_WAIT_MS } from '../exif-orientation.js';
import { workerJobs, progressLine, pacer, begun, zipCounted, StopError } from '../heavy.js';
import { sizePlan, SOURCE_MP, noPixel, whiteUnder } from '../resize-plan.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// Resize Image. Each chosen picture's row says its size and the size Start makes of it, read from the first bytes of
// the file (on the page's thread, with a counted line and Stop when the list is long). Start sends the pictures one by
// one to a worker (src/resize-worker.js), which decodes, draws in halving steps and writes each one, with a counted
// line and Stop (src/heavy.js); several results: a ZIP, counted in MB. A browser that cannot start the worker gets the
// same steps on the page's thread (src/common.js resizeCanvas), as before 2026-12-22.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const QUIET = 120000; // the worker's quiet time: no sign of progress for 2 minutes ends it (src/heavy.js workerJobs)
const opts = document.getElementById('options');
const mode = el('select', { id: 'mode' }, el('option', { value: 'px' }, 'px'), el('option', { value: 'pct' }, T.percent));
const w = el('input', { id: 'width', type: 'number', min: '1', value: '1200' });
const h = el('input', { id: 'height', type: 'number', min: '1', value: '' , placeholder: 'auto' });
const pct = el('input', { id: 'pct', type: 'number', min: '1', max: '400', value: '50' });
const keep = el('input', { id: 'keep', type: 'checkbox', checked: 'checked' });
const noUp = el('input', { id: 'noup', type: 'checkbox', checked: 'checked' }); // on by default: a smaller image is not blown up to 1200 px
const pxOnly = [el('label', {}, T.width + ' ', w), el('label', {}, T.height + ' ', h), el('label', {}, keep, ' ' + T.keepRatio)];
const pctOnly = [el('label', {}, T.percent + ' ', pct)];
// a picture to try the page with, drawn in this tab (nothing is fetched): it is added to the list like a chosen file
const sampleBtn = el('button', { type: 'button', id: 'rsz-sample', class: 'btn small' }, T.rsSampleBtn);
const sampleRow = el('p', { class: 'hint rsz-sample' }, T.rsSampleLead + ' ', sampleBtn);
opts.append(el('label', {}, T.unit + ' ', mode), ...pxOnly, ...pctOnly, el('label', {}, noUp, ' ' + T.noEnlarge), sampleRow);
// Only the fields of the chosen "Size by" are shown (hidden fields are also out of the Tab order and away from
// screen readers); their values are kept, so switching back restores them. Keep aspect ratio is a px setting.
const showMode = () => { for (const l of pxOnly) l.hidden = mode.value !== 'px'; for (const l of pctOnly) l.hidden = mode.value !== 'pct'; };
mode.addEventListener('change', showMode);
showMode();

const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };
const outType = (f) => (EXT[mimeOf(f)] ? mimeOf(f) : 'image/png'); // GIF, BMP, AVIF come out as PNG (browsers cannot write those)
const wanted = () => ({ mode: mode.value, w: Number(w.value), h: Number(h.value), pct: Math.min(400, Number(pct.value)), keep: keep.checked });

// ---------- the size of each chosen picture, before Start ----------
// Each row of the list gets a line "4000 × 3000 → 1200 × 900 px" from the moment it is made (first "Reading the
// size…", same height, so nothing moves when the size arrives), worked out again at once when a setting changes.
// The size is read from the first bytes of the file (src/exif-orientation.js shownSize: JPEG frame header and Exif
// orientation, PNG IHDR, WebP), 64 KB, then 1 MB, then 8 MiB for a JPEG with a long Exif or XMP block first; for what
// that does not settle (GIF, BMP, AVIF, a PNG or WebP with Exif) the browser is asked for the natural size of an Image,
// which it gives once the file is loaded, without drawing it (naturalSize, which gives up after 20 s). One file at a
// time, each read awaited and the thread given back every 16 ms (src/heavy.js pacer), so a choice of thousands keeps
// the page answering; past a quarter of a second the list gets a counted line with Stop. The line of a file that cannot
// be read says so and the next file goes on. The lines are not a live region: a screen reader reads them with the
// list, not at each change of a setting.
const sizes = new WeakMap(); // File -> { w, h, browser } or { err: 'empty' | 'bad' | 'head' | 'slow' }
const lines = new Map(); // File -> Set of its rows' lines
const rowFile = new WeakMap(); // li -> File
let chosen = []; // the list as the picker last gave it (onChange)
// (browser: the size is the page's Image's; 'png' or 'webp' when the file's first bytes say so, other kinds 'other')
const KIND_AT = [['png', [0x89, 0x50, 0x4e, 0x47]], ['webp', [0x52, 0x49, 0x46, 0x46]]];
const kindAt = (b) => (KIND_AT.find(([, m]) => m.every((x, i) => b[i] === x)) || ['other'])[0];
async function readSize(f) {
  if (!f.size) return { err: 'empty' };
  let kind = 'other';
  try {
    for (const n of [1 << 16, 1 << 20, SHOWN_HEAD]) {
      const b = new Uint8Array(await f.slice(0, Math.min(n, f.size)).arrayBuffer());
      kind = kindAt(b);
      const s = shownSize(b);
      if (s && s.error) return { err: s.error };
      if (s && !s.more) return { w: s.width, h: s.height };
      if (!s || b.length >= f.size) break;
    }
  } catch (e) { return { err: 'bad' }; }
  const n = await naturalSize(f);
  return n.err ? n : { ...n, browser: kind };
}
// the line of a file whose size was not read: why (empty, not a picture, the size past the first 8 MiB, no answer)
function errText(err) {
  if (err === 'empty') return T.rsEmpty;
  if (err === 'head') return fmt(T.rsHead, { mib: SHOWN_HEAD / 1048576 });
  if (err === 'slow') return fmt(T.rsSlow, { s: NATURAL_WAIT_MS / 1000 });
  return T.rsBad;
}
function lineText(s, f) {
  if (!s) return readStopped ? T.rsNotRead : T.rsReading;
  if (s.err) return errText(s.err);
  const p = sizePlan(s.w, s.h, wanted(), noUp.checked, outType(f)), v = { w: s.w, h: s.h, tw: p.tw, th: p.th, mp: SOURCE_MP };
  if (p.bad) return fmt(p.bad === 'width' ? T.rsNoWidth : T.rsNoPct, v);
  if (p.over) return fmt(T.rsOver, v); // (the picture itself: past SOURCE_MP it is not read)
  if (!p.fits) return fmt(T.rsTooBig, v); // (no target size here: with it the line took two lines at 320 px; Start names it)
  if (p.webp) return fmt(T.rsTooBigWebp, v); // (no limit here either: one line at 320 px; Start names it, rsWebpTarget)
  return fmt(p.kept ? T.rsKept : T.rsSize, v);
}
const show = (f) => { const t = lineText(sizes.get(f), f); for (const l of lines.get(f) || []) if (l.textContent !== t) l.textContent = t; };

// The reading of the list: one job at a time. A new choice (files added or taken away) ends the job before, counted as
// stopped (src/heavy.js begun), and starts one for the files not read yet; Stop ends it and says how far it got.
// <ul id="filelist" data-sizes="reading | read | stopped">: where the reading is (the tests wait on it).
const list = document.getElementById('filelist');
const readNote = el('p', { class: 'hint', id: 'rsz-read-note', hidden: '' });
list.after(readNote);
let reading = null, readStopped = false;
function readAll() {
  if (reading) { reading.ctrl.abort(); reading = null; } // (the job before ends at its next file, as stopped)
  readStopped = false; readNote.hidden = true; readNote.textContent = '';
  const files = chosen.slice(), todo = files.filter((f) => !sizes.has(f));
  if (!files.length) { delete list.dataset.sizes; return; }
  if (!todo.length) { list.dataset.sizes = 'read'; return; }
  list.dataset.sizes = 'reading';
  const ctrl = new AbortController(), job = { ctrl }, end = begun();
  reading = job;
  const say = (k) => fmt(T.rsReadingN, { k: num(k), n: num(todo.length) });
  const line = progressLine({ id: 'rsz-progress', stopId: 'rsz-stop', stopLabel: T.rsStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  // the counted line once the reading has taken a quarter of a second (a few files are read before it would show)
  const later = setTimeout(() => { if (reading === job) readNote.before(line.box); }, 250);
  const pace = pacer(ctrl.signal, (k) => line.say(say(k), false, { done: k, total: todo.length }));
  let k = 0;
  (async () => {
    try {
      for (; k < todo.length; k++) {
        await pace(k);
        const f = todo[k];
        if (sizes.has(f)) continue;
        const s = await readSize(f);
        if (ctrl.signal.aborted) throw new StopError();
        sizes.set(f, s);
        show(f);
      }
      line.say(say(todo.length), true, { done: todo.length, total: todo.length });
      await new Promise((r) => setTimeout(r, 0)); // (the total is on the line for a moment before it goes)
      end(false);
      if (reading === job) { reading = null; list.dataset.sizes = 'read'; }
    } catch (e) {
      end(true);
      if (reading !== job) return; // (a new choice took over: its own job says the rest)
      reading = null;
      if (!(e instanceof StopError)) console.warn(e);
      readStopped = true;
      readNote.textContent = fmt(T.rsReadStopped, { k: num(k), n: num(todo.length) });
      readNote.hidden = false;
      for (const f of files) if (!sizes.has(f)) show(f);
      list.dataset.sizes = 'stopped';
    } finally { clearTimeout(later); line.end(); }
  })();
}

// A row the picker makes gets its line in the same task: through onChange, which the picker calls after it has made the
// rows and before it scrolls Start into view (so the scroll counts the line; 2026-12-14, a line added a moment later
// pushed Start under the bottom edge of a 360 px screen), and through the observer for the rows it makes later, in
// steps, for a long list. (Above the picker: a file chosen while this script was loading calls onChange at once.)
function attach(recs) {
  for (const r of recs) for (const li of r.removedNodes) {
    const f = rowFile.get(li), set = f && lines.get(f);
    if (set && !li.isConnected) { set.delete(li.querySelector('.rsz-dims')); if (!set.size) lines.delete(f); }
  }
  const rows = list.children;
  for (let i = 0; i < rows.length; i++) {
    const li = rows[i];
    if (rowFile.has(li)) { const f = rowFile.get(li), l = li.querySelector('.rsz-dims'); if (l && !lines.get(f)?.has(l)) { if (!lines.has(f)) lines.set(f, new Set()); lines.get(f).add(l); } continue; }
    const f = chosen[i]; if (!f) continue;
    const l = el('span', { class: 'rsz-dims' }, lineText(sizes.get(f), f));
    rowFile.set(li, f); li.append(l);
    if (!lines.has(f)) lines.set(f, new Set());
    lines.get(f).add(l);
  }
}
new MutationObserver(attach).observe(list, { childList: true });
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: (files) => { chosen = files; attach([]); readAll(); } });
// a changed setting: every line again, in steps of 500 rows (a long list does not hold the page in one piece)
let redraw = 0;
const again = () => {
  cancelAnimationFrame(redraw);
  const files = [...lines.keys()];
  const step = (k) => { for (const f of files.slice(k, k + 500)) show(f); if (k + 500 < files.length) redraw = requestAnimationFrame(() => step(k + 500)); };
  step(0);
};
for (const ev of ['input', 'change']) opts.addEventListener(ev, again);

// ---------- the sample picture ----------
// 2400 x 1600 px, a JPG drawn here: a sky-to-ground gradient, a sun, hills, a grid of thin lines (fine detail that a
// careless reduction turns into moiré) and its own size written on it. Added to the list as "sample-2400x1600.jpg",
// read like any chosen file; it is the person's choice to press Start.
const SAMPLE = [2400, 1600];
async function samplePicture() {
  const [sw, sh] = SAMPLE, c = el('canvas'); c.width = sw; c.height = sh;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, sh); sky.addColorStop(0, '#2c6fb3'); sky.addColorStop(0.6, '#bcd9ef'); sky.addColorStop(1, '#f3e2b8');
  g.fillStyle = sky; g.fillRect(0, 0, sw, sh);
  g.fillStyle = '#f7c948'; g.beginPath(); g.arc(sw * 0.78, sh * 0.26, sh * 0.11, 0, 2 * Math.PI); g.fill();
  for (const [y, col] of [[0.66, '#5b8c51'], [0.76, '#3f6e3a'], [0.86, '#2d5129']]) {
    g.fillStyle = col; g.beginPath(); g.moveTo(0, sh);
    for (let x = 0; x <= sw; x += 40) g.lineTo(x, sh * y + Math.sin(x / (sw / 7) + y * 9) * sh * 0.05);
    g.lineTo(sw, sh); g.closePath(); g.fill();
  }
  g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1;
  for (let x = 120; x < 720; x += 3) { g.beginPath(); g.moveTo(x + 0.5, 120); g.lineTo(x + 0.5, 520); g.stroke(); }
  g.fillStyle = '#ffffff'; g.font = `bold ${Math.round(sh * 0.07)}px sans-serif`; g.fillText(`${sw} × ${sh} px`, sw * 0.06, sh * 0.47);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.9);
  freeCanvas(c);
  return new File([blob], `sample-${sw}x${sh}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}
sampleBtn.addEventListener('click', async () => {
  sampleBtn.disabled = true;
  try {
    const f = await samplePicture();
    const input = document.getElementById('file'), dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true })); // (the picker takes it as a choice: added to the list)
  } catch (e) { console.warn(e); } finally { sampleBtn.disabled = false; }
});

// ---------- the run ----------
const jobs = workerJobs(import.meta.resolve('../resize-worker.js'), { quiet: QUIET });
afterLoad(() => { if (!(navigator.connection && navigator.connection.saveData)) jobs.warm(); });
let onPage = false; // the worker could not be started (or cannot draw): the steps run on the page's thread
// A picture whose result would be wider or taller than a WebP holds, or that has more pixels than SOURCE_MP, is skipped,
// not written smaller: the others are still resized, and a line in the results, where its link would have been, says
// why. Only when every picture is skipped does Start end with an error, with the same sentences. (A line of text, not a
// link row: the page's style gives it the look of a hint; it wraps a long name as the status line does.)
class Skip extends UserError {}
// a file that ends early and of which the browser drew no pixel: skipped too, instead of an empty picture
const blank = (f) => new Skip(fmt(T.errBadImage, { file: f.name }), 'no pixel drawn of a file that ends early');
const skipRow = (text) => { const p = el('p', { class: 'hint img-skip' }, text); p.style.overflowWrap = 'anywhere'; document.getElementById('output').append(p); return p; };
// up to three names in full, then "and N more" (as Compress Image names files)
const namesOf = (files) => (files.length <= 3 ? files.map((f) => f.name).join(', ') : fmt(T.namesMore, { files: files.slice(0, 3).map((f) => f.name).join(', '), n: files.length - 3 }));
// After a run the page shows the results with their first row in view (src/common.js run); when the status line above
// them, which names what was skipped or noted, is then above the screen and it fits together with that first row, the
// page scrolls back up to it (a scroll, not a layout shift; measured 2026-12-20 at 360 px with one picture skipped, the
// status line ended 147 px above the screen in Compress Image and 227 px in Convert Image)
const headInView = () => {
  const s = document.getElementById('status').getBoundingClientRect(), first = document.getElementById('output').firstElementChild;
  if (first && s.top < 0 && first.getBoundingClientRect().bottom - s.top + 8 <= innerHeight) scrollBy(0, Math.floor(s.top) - 8);
};
// the size Start works from: the line's (read again if the reading was stopped before it)
async function sizeOf(f) {
  if (!sizes.has(f)) { sizes.set(f, await readSize(f)); show(f); }
  return sizes.get(f);
}
// The page's Image of a file. One that ends early: a JPEG with its end marker added (ITU-T T.81 EOI, FF D9), as
// src/resize-worker.js does, so that the part that is there is drawn and the rest is grey; a file the browser does not
// open at all (Chromium 128: a lossless WebP cut in half) is skipped like one it draws no pixel of.
async function openImage(f, cut) {
  if (!cut) return loadImage(f);
  const jpeg = (await sniff(f)) === 'image/jpeg';
  try { return await loadImage(jpeg ? new File([f, new Uint8Array([0xff, 0xd9])], f.name, { type: 'image/jpeg' }) : f); } catch { throw blank(f); }
}
// one picture drawn by the worker: from the file, or (what the page's Image turns otherwise, or a file the worker's
// decoder refuses) from the page's Image of it; { page: true } when the page's own steps must draw this one
async function inWorker(f, s, plan, type, cut, onStep) {
  const job = { tw: plan.tw, th: plan.th, type, quality: 0.92, cut };
  // a PNG or WebP whose size the page's Image gave (one with Exif): drawn from that Image, which turns it as the line says
  let r = s.browser === 'png' || s.browser === 'webp' ? { error: { code: 'turn' } } : await jobs.work({ ...job, file: f, expect: [s.w, s.h] }, { onProgress: onStep });
  if (r.error && (r.error.code === 'turn' || r.error.code === 'decode')) {
    const img = await openImage(f, cut); // (a picture the page's Image cannot open either: errBadImage, as before)
    if (img.naturalWidth !== s.w || img.naturalHeight !== s.h) { freeImage(img); throw new UserError(fmt(T.errBadImage, { file: f.name }), `size ${img.naturalWidth}x${img.naturalHeight}, read ${s.w}x${s.h}`); }
    let bitmap;
    // (an Image the browser draws but will not make a bitmap of: the page's own steps. A JPEG that ends early no longer comes
    // here: the worker draws it with its end marker added, src/resize-worker.js)
    try { bitmap = await createImageBitmap(img); } catch { return { page: true }; } finally { freeImage(img); }
    r = await jobs.work({ ...job, bitmap, expect: null }, { onProgress: onStep, transfer: [bitmap] });
  }
  return r;
}
// the same steps on the page's thread (src/common.js resizeCanvas, shared with Compress Image)
async function onThePage(f, plan, type, cut) {
  const img = await openImage(f, cut);
  try {
    const jpg = type === 'image/jpeg', c = resizeCanvas(img, plan.tw, plan.th, jpg && !cut); // halving steps for large reductions (src/common.js)
    try {
      if (cut) { const g = c.getContext('2d'); if (noPixel(g, c.width, c.height)) throw blank(f); if (jpg) whiteUnder(g, c.width, c.height); }
      return await canvasToBlob(c, type, 0.92);
    } finally { freeCanvas(c); }
  } finally { freeImage(img); }
}
const WORKER_ERR = { time: 'rsTime', crashed: 'rsCrashed', memory: 'rsCrashed', canvas: 'rsCanvas' };
// (ran: Start pressed with no file chosen returns from run() before the task starts, and the page stays where it is)
let ran = false;
document.getElementById('run').addEventListener('click', () => { ran = false; return run(async (note) => {
  ran = true;
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const bad = sizePlan(1, 1, wanted(), noUp.checked).bad;
  if (bad) throw new UserError(bad === 'width' ? T.errWidth : T.errPercent);
  const out = [], skipped = [];
  const ctrl = new AbortController(), end = begun();
  const line = progressLine({ id: 'rsz-progress', stopId: 'rsz-stop', stopLabel: T.rsStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('output').before(line.box); // (above the results, which are hidden while the run lasts)
  let zipStopped = false;
  try {
    for (const [k, f] of files.entries()) {
      if (ctrl.signal.aborted) break;
      const at = { file: f.name, k: num(k + 1), n: num(files.length) };
      line.say(fmt(T.rsResizing, at), k === 0 || k + 1 === files.length, { done: k + 1, total: files.length });
      try { await withFile(f, 'image', async () => {
        const s = await sizeOf(f);
        if (s.err === 'empty') throw new UserError(fmt(T.errEmpty, { file: f.name }));
        const cut = await isCutOff(f);
        if (s.err === 'bad') throw cut ? blank(f) : new UserError(fmt(T.errBadImage, { file: f.name })); // (one that ends early is left out by name, the others go on)
        // (a size not read from the file's first bytes or by an Image in 20 s: the page's Image is asked again, as before)
        const dims = s.err ? await loadImage(f).then((img) => { const d = { w: img.naturalWidth, h: img.naturalHeight, browser: 'other' }; freeImage(img); return d; }) : s;
        const type = outType(f);
        const p = sizePlan(dims.w, dims.h, wanted(), noUp.checked, type);
        if (p.bad) throw new UserError(p.bad === 'width' ? T.errWidth : T.errPercent); // (a field emptied while the run goes on)
        const { tw, th } = p;
        if (p.over) throw new Skip(fmt(T.rsOverSkip, { file: f.name, w: num(dims.w), h: num(dims.h), mp: num(SOURCE_MP) }));
        if (!p.fits) throw new UserError(fmt(T.errCanvasTarget, { file: f.name, w: tw, h: th }));
        if (p.webp) throw new Skip(fmt(T.rsWebpTarget, { file: f.name, w: tw, h: th, limit: p.webp.limit.toLocaleString('en-US') }));
        let blob = null;
        if (ctrl.signal.aborted) return; // (Stop pressed while this picture was being read: nothing is sent)
        if (!onPage) {
          const r = await inWorker(f, dims, p, type, cut, () => {});
          if (r.page) blob = await onThePage(f, p, type, cut);
          else if (r.error) {
            const c = r.error.code;
            if (c === 'stopped') return;
            if (c === 'blank') throw blank(f);
            if (c === 'engine' || c === 'nocanvas') onPage = true;
            else throw new UserError(fmt(T[WORKER_ERR[c] || 'errBadImage'], { file: f.name, minutes: num(QUIET / 60000) }), r.error.detail || c);
          } else blob = r.blob;
        }
        if (!blob && onPage) blob = await onThePage(f, p, type, cut);
        if (!blob) return;
        // (the notes are about a result: a file skipped has its own sentence)
        if (cut) note(fmt(T.warnTruncated, { file: f.name }));
        if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
        if (p.kept) note(fmt(T.warnNotEnlarged, { file: f.name, w: tw, h: th }));
        const ext = EXT[blob.type || type] || 'png'; // browsers without WebP encoding return PNG
        const name = `${baseName(f.name)}-${tw}x${th}.${ext}`;
        out.push({ name, blob });
        addDownload(blob, name);
      }); } catch (e) { if (!(e instanceof Skip)) throw e; skipped.push({ f, row: skipRow(e.message) }); }
    }
    if (out.length > 1 && !ctrl.signal.aborted) {
      const total = out.reduce((n, x) => n + x.blob.size, 0), mb = (n) => (n / MiB).toFixed(1);
      line.say(fmt(T.rsZipping, { done: mb(0), total: mb(total) }), true);
      try {
        const z = await zipCounted(zipBlob, out, { signal: ctrl.signal, onProgress: (d, t) => line.say(fmt(T.rsZipping, { done: mb(d), total: mb(t) }), d === 0 || d === t, { done: d, total: t }) });
        if (z) addDownload(z, 'resized-images.zip', T.downloadAll, true); else note(T.zipTooBig);
      } catch (e) { if (ctrl.signal.aborted) zipStopped = true; else { console.warn(e); note(T.zipFailed); } }
    }
  } finally {
    end(ctrl.signal.aborted);
    line.end();
  }
  if (ctrl.signal.aborted) {
    if (!out.length) { for (const s of skipped) s.row.remove(); throw new UserError(T.rsStoppedNone); }
    note(zipStopped ? T.rsZipStopped : fmt(T.rsStopped, { k: num(out.length + skipped.length), n: num(files.length) }));
  }
  if (!out.length && skipped.length) { for (const s of skipped) s.row.remove(); throw new UserError(skipped.map((s) => s.row.textContent).join(' ')); }
  if (skipped.length) note(fmt(T.rsSkipped, { files: namesOf(skipped.map((s) => s.f)) }));
}).then(() => { if (ran) headInView(); }); });
