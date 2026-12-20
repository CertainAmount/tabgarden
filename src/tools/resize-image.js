import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, loadImage, canvasToBlob, resizeCanvas, freeCanvas, canvasFits, isCutOff, isAnimated, withFile, progress, mimeOf, UserError } from '../common.js';
import { shownSize, naturalSize, SHOWN_HEAD, NATURAL_WAIT_MS } from '../exif-orientation.js';
import { overWebp } from '../image-plan.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const mode = el('select', { id: 'mode' }, el('option', { value: 'px' }, 'px'), el('option', { value: 'pct' }, T.percent));
const w = el('input', { id: 'width', type: 'number', min: '1', value: '1200' });
const h = el('input', { id: 'height', type: 'number', min: '1', value: '' , placeholder: 'auto' });
const pct = el('input', { id: 'pct', type: 'number', min: '1', max: '400', value: '50' });
const keep = el('input', { id: 'keep', type: 'checkbox', checked: 'checked' });
const noUp = el('input', { id: 'noup', type: 'checkbox', checked: 'checked' }); // on by default: a smaller image is not blown up to 1200 px
const pxOnly = [el('label', {}, T.width + ' ', w), el('label', {}, T.height + ' ', h), el('label', {}, keep, ' ' + T.keepRatio)];
const pctOnly = [el('label', {}, T.percent + ' ', pct)];
opts.append(el('label', {}, T.unit + ' ', mode), ...pxOnly, ...pctOnly, el('label', {}, noUp, ' ' + T.noEnlarge));
// Only the fields of the chosen "Size by" are shown (hidden fields are also out of the Tab order and away from
// screen readers); their values are kept, so switching back restores them. Keep aspect ratio is a px setting.
const showMode = () => { for (const l of pxOnly) l.hidden = mode.value !== 'px'; for (const l of pctOnly) l.hidden = mode.value !== 'pct'; };
mode.addEventListener('change', showMode);
showMode();

const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };
const outType = (f) => (EXT[mimeOf(f)] ? mimeOf(f) : 'image/png'); // GIF, BMP, AVIF come out as PNG (browsers cannot write those)

// noUp: an image already smaller than the target (in either direction) keeps its own size
export function targetSize(iw, ih, { mode, w, h, pct, keep, noUp }) {
  const t = sizeFor(iw, ih, { mode, w, h, pct, keep });
  return noUp && (t[0] > iw || t[1] > ih) ? [iw, ih] : t;
}
function sizeFor(iw, ih, { mode, w, h, pct, keep }) {
  if (mode === 'pct') return [Math.max(1, Math.round(iw * pct / 100)), Math.max(1, Math.round(ih * pct / 100))];
  if (keep || !h) { const s = w / iw; return [Math.round(w), Math.max(1, Math.round(ih * s))]; }
  return [Math.round(w), Math.round(h)];
}

// The settings as Start reads them, and what Start makes of a picture of iw x ih with them: the one computation behind
// both the size each row of the list shows before Start and the run itself (so the list cannot say one size and the
// file come out at another; tests/resize-image-e2e.cjs compares the two on every sample)
//   { bad: 'width' | 'pct' }   no usable width or percent (Start stops with errWidth / errPercent)
//   { tw, th, kept, fits, webp }  the size made; kept: Do not enlarge kept the picture's own size; fits: the browser can
//                              draw it; webp: null, or why a WebP cannot be that size (src/image-plan.js overWebp: the
//                              browser writes a WebP wider than 16,383 px at 16,383 without a word, so it is refused)
const wanted = () => ({ mode: mode.value, w: Number(w.value), h: Number(h.value), pct: Math.min(400, Number(pct.value)), keep: keep.checked });
function sizePlan(iw, ih, want, enlargeOff, type) {
  if (want.mode === 'px' && !(want.w >= 1)) return { bad: 'width' };
  if (want.mode === 'pct' && !(want.pct >= 1)) return { bad: 'pct' };
  const [tw, th] = targetSize(iw, ih, { ...want, noUp: enlargeOff });
  const [fw, fh] = targetSize(iw, ih, want);
  const fits = canvasFits(tw, th);
  return { tw, th, kept: fw !== tw || fh !== th, fits, webp: fits && type === 'image/webp' ? overWebp(tw, th) : null };
}

// ---------- the size of each chosen picture, before Start ----------
// Each row of the list gets a line "4000 × 3000 → 1200 × 900 px" from the moment it is made (first "Reading the
// size…", same height, so nothing moves when the size arrives), worked out again at once when a setting changes.
// The size is read from the first bytes of the file (src/exif-orientation.js shownSize: JPEG frame header and Exif
// orientation, PNG IHDR, WebP), 64 KB, then 1 MB, then 8 MiB for a JPEG with a long Exif or XMP block first; for what
// that does not settle (GIF, BMP, AVIF, a PNG or WebP with Exif) the browser is asked for the natural size of an Image,
// which it gives once the file is loaded, without drawing it (naturalSize, which gives up after 20 s). One file at a time, each read awaited, so a choice of
// thousands keeps the page answering; the line of a file that cannot be read says so and the next file goes on.
// The lines are not a live region: a screen reader reads them with the list, not at each change of a setting.
const sizes = new WeakMap(); // File -> { w, h } or { err: 'empty' | 'bad' }
const lines = new Map(); // File -> Set of its rows' lines
const rowFile = new WeakMap(); // li -> File
let chosen = []; // the list as the picker last gave it (onChange)
async function readSize(f) {
  if (!f.size) return { err: 'empty' };
  try {
    for (const n of [1 << 16, 1 << 20, SHOWN_HEAD]) {
      const b = new Uint8Array(await f.slice(0, Math.min(n, f.size)).arrayBuffer());
      const s = shownSize(b);
      if (s && s.error) return { err: s.error };
      if (s && !s.more) return { w: s.width, h: s.height };
      if (!s || b.length >= f.size) break;
    }
  } catch (e) { return { err: 'bad' }; }
  return naturalSize(f);
}
// the line of a file whose size was not read: why (empty, not a picture, the size past the first 8 MiB, no answer)
function errText(err) {
  if (err === 'empty') return T.rsEmpty;
  if (err === 'head') return fmt(T.rsHead, { mib: SHOWN_HEAD / 1048576 });
  if (err === 'slow') return fmt(T.rsSlow, { s: NATURAL_WAIT_MS / 1000 });
  return T.rsBad;
}
function lineText(s, f) {
  if (!s) return T.rsReading;
  if (s.err) return errText(s.err);
  const p = sizePlan(s.w, s.h, wanted(), noUp.checked, outType(f)), v = { w: s.w, h: s.h, tw: p.tw, th: p.th };
  if (p.bad) return fmt(p.bad === 'width' ? T.rsNoWidth : T.rsNoPct, v);
  if (!p.fits) return fmt(T.rsTooBig, v); // (no target size here: with it the line took two lines at 320 px; Start names it)
  if (p.webp) return fmt(T.rsTooBigWebp, v); // (no limit here either: one line at 320 px; Start names it, rsWebpTarget)
  return fmt(p.kept ? T.rsKept : T.rsSize, v);
}
const show = (f) => { const t = lineText(sizes.get(f), f); for (const l of lines.get(f) || []) if (l.textContent !== t) l.textContent = t; };
let reading = false;
async function readAll() {
  if (reading) return;
  reading = true;
  try {
    for (let i = 0; i < chosen.length; i++) { // (the list as it is now: files chosen meanwhile are read too)
      const f = chosen[i];
      if (sizes.has(f)) continue;
      sizes.set(f, await readSize(f));
      show(f);
    }
  } finally { reading = false; }
}
// A row the picker makes gets its line in the same task: through onChange, which the picker calls after it has made the
// rows and before it scrolls Start into view (so the scroll counts the line; 2026-12-14, a line added a moment later
// pushed Start under the bottom edge of a 360 px screen), and through the observer for the rows it makes later, in
// steps, for a long list. (Above the picker: a file chosen while this script was loading calls onChange at once.)
const list = document.getElementById('filelist');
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
  readAll();
}
new MutationObserver(attach).observe(list, { childList: true });
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: (files) => { chosen = files; attach([]); } });
// a changed setting: every line again, in steps of 500 rows (a long list does not hold the page in one piece)
let redraw = 0;
const again = () => {
  cancelAnimationFrame(redraw);
  const files = [...lines.keys()];
  const step = (k) => { for (const f of files.slice(k, k + 500)) show(f); if (k + 500 < files.length) redraw = requestAnimationFrame(() => step(k + 500)); };
  step(0);
};
for (const ev of ['input', 'change']) opts.addEventListener(ev, again);

// A picture whose result would be wider or taller than a WebP holds is skipped, not written smaller: the others are still
// resized, and a line in the results, where its link would have been, says why. Only when every picture is skipped does
// Start end with an error, with the same sentences. (A line of text, not a link row: the page's style gives it the look of
// a hint; it wraps a long name as the status line does.)
class Skip extends UserError {}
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
// (ran: Start pressed with no file chosen returns from run() before the task starts, and the page stays where it is)
let ran = false;
document.getElementById('run').addEventListener('click', () => { ran = false; return run(async (note) => {
  ran = true;
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const bad = sizePlan(1, 1, wanted(), noUp.checked).bad;
  if (bad) throw new UserError(bad === 'width' ? T.errWidth : T.errPercent);
  const out = [], skipped = [];
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    try { await withFile(f, 'image', async () => {
      if (await isCutOff(f)) note(fmt(T.warnTruncated, { file: f.name }));
      if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
      const img = await loadImage(f);
      const type = outType(f);
      const p = sizePlan(img.naturalWidth, img.naturalHeight, wanted(), noUp.checked, type);
      if (p.bad) throw new UserError(p.bad === 'width' ? T.errWidth : T.errPercent); // (a field emptied while the run goes on)
      const { tw, th } = p;
      if (p.kept) note(fmt(T.warnNotEnlarged, { file: f.name, w: tw, h: th }));
      if (!p.fits) throw new UserError(fmt(T.errCanvasTarget, { file: f.name, w: tw, h: th }));
      if (p.webp) throw new Skip(fmt(T.rsWebpTarget, { file: f.name, w: tw, h: th, limit: p.webp.limit.toLocaleString('en-US') }));
      const c = resizeCanvas(img, tw, th, type === 'image/jpeg'); // halving steps for large reductions (src/common.js)
      const blob = await canvasToBlob(c, type, 0.92);
      freeCanvas(c);
      const ext = EXT[blob.type || type] || 'png'; // browsers without WebP encoding return PNG
      const name = `${baseName(f.name)}-${tw}x${th}.${ext}`;
      out.push({ name, blob });
      addDownload(blob, name);
    }); } catch (e) { if (!(e instanceof Skip)) throw e; skipped.push({ f, row: skipRow(e.message) }); }
  }
  if (!out.length && skipped.length) { for (const s of skipped) s.row.remove(); throw new UserError(skipped.map((s) => s.row.textContent).join(' ')); }
  if (skipped.length) note(fmt(T.rsSkipped, { files: namesOf(skipped.map((s) => s.f)) }));
  if (out.length > 1) await zipAndDownload(out, 'resized-images.zip', note);
}).then(() => { if (ran) headInView(); }); });
