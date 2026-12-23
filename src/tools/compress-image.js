import { ssim } from '../ssim.js';
import { overWebp } from '../image-plan.js';
import { T, el, fmt, importAgain, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, loadImage, canvasToBlob, humanSize, makeCanvas, freeCanvas, freeImage, resizeCanvas, isCutOff, isAnimated, sniff, canvasFits, withFile, progress, mimeOf, FORMAT_LABEL, UserError } from '../common.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const q = el('input', { id: 'quality', type: 'range', min: '30', max: '95', value: '75' });
const qv = el('span', {}, '75');
q.addEventListener('input', () => { qv.textContent = q.value; });
const fmtSel = el('select', { id: 'format' }, el('option', { value: 'same' }, 'Auto'), el('option', { value: 'image/jpeg' }, 'JPG'), el('option', { value: 'image/webp' }, 'WebP'),
  el('option', { value: 'png-same' }, T.pngSameLabel), el('option', { value: 'png-fewer' }, T.pngFewerLabel));
const fmtNote = el('p', { id: 'format-note', class: 'hint', 'aria-live': 'polite' });
// Target size (optional): one number and its unit. Empty = the Quality setting is used as before, byte for byte.
const tgt = el('input', { id: 'target', type: 'number', min: '0', step: 'any', inputmode: 'decimal', 'aria-describedby': 'target-help' });
const unitSel = el('select', { id: 'target-unit', 'aria-label': T.targetUnit }, el('option', { value: 'KB' }, 'KB'), el('option', { value: 'MB' }, 'MB'));
opts.append(el('label', {}, T.quality + ' ', q, ' ', qv), el('label', {}, T.format + ' ', fmtSel), fmtNote, el('label', {}, T.targetSize + ' ', tgt, ' ', unitSel),
  el('p', { id: 'target-help', class: 'hint' }, T.targetHelp));
// PNG formats use neither Quality nor a target (the format note says why, not target-help); with a target the search sets quality
const isPng = () => fmtSel.value.startsWith('png');
const syncQuality = () => {
  const p = isPng();
  tgt.disabled = unitSel.disabled = p;
  tgt.setAttribute('aria-describedby', p ? 'format-note' : 'target-help');
  if (p) unitSel.setAttribute('aria-describedby', 'format-note'); else unitSel.removeAttribute('aria-describedby');
  q.disabled = p || tgt.value.trim() !== '';
  if (q.disabled) q.setAttribute('aria-describedby', p ? 'format-note' : 'target-help'); else q.removeAttribute('aria-describedby');
};
tgt.addEventListener('input', syncQuality);
// PNG formats: src/png-compress.js, loaded only when chosen
let pngMod = null, pngTries = 0;
const png = () => (pngMod ||= importAgain('../png-compress.js', import.meta, pngTries++).catch((e) => { pngMod = null; throw new UserError(T.errPngEngine, String(e)); }));
const onFormat = () => { syncQuality(); fmtNote.textContent = ''; if (isPng()) png().then((m) => m.choose(fmtSel, fmtNote)).catch((e) => { fmtNote.textContent = e.message; }); };
fmtSel.addEventListener('change', onFormat);
onFormat();

// Each original next to its result, under the links (src/result-preview.js): that module is fetched when a file is
// chosen, not with the page; offline before then, the run gives its files without the pictures.
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: (files) => { if (files.length) loadPreview(); } });
const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif' };

// ---------- target size ----------
// Quality first: at the full size the highest quality from 70 up that fits. If even 70 does not fit, fewer pixels
// with Resize Image's function (src/common.js resizeCanvas) at quality RESIZE_Q, searched by width; if the smallest
// width (long side MIN_SIDE px) still does not fit, lower quality there down to Q_MIN. If that does not fit
// either, the smallest file is given back and the tool says how big it is.
// With fewer pixels, how close a result looks to the original is measured (SSIM of the two in gray at LOOK_W px
// wide, src/ssim.js). Below GOOD, wider versions at lower quality (down to Q_MIN) that also fit are tried, WIDER
// times wider each step, and the one that looks closest is kept (a step must gain BETTER to count). This matters
// for pictures with fine detail such as text, where (on our development pictures) a narrow picture lost more than a
// lower quality did.
// When the kept result still looks far from the original (below LOSS_NOTE), the tool says so.
// Each search guesses from the sizes seen so far (file size grows roughly with the pixel area and steeply with
// quality), keeps the best fit and stops once a result is within CLOSE of the target. The number of encodings
// and the time per image are capped: the full-size and width searches (with the quality raise after a width step)
// stop at MAX_ENCODES encodings or after TIME_BUDGET ms, whichever comes first; then at most 8 width steps down;
// then the smallest width, 1 encoding at Q_MIN plus at most 8 for the quality there. So at most 28 + 8 + 9 = 45
// encodings per image (plus the PNG→JPG retry in toTarget when a browser cannot write WebP), and a run always ends.
// The wider tries add at most WIDER_STEPS x 9 encodings and stop starting new widths after LOOK_BUDGET ms.
// Pixels are drawn on canvases that are read back (willReadFrequently): the browser keeps them in main memory and
// not also on the graphics side. On a 50 MP photo with a 200 KB target (Chromium 128, macOS, 2026-11-30) the
// browser's memory peaked at 1.53-1.65 GB before and 0.95-1.01 GB with this. Without a target the canvas stays as
// it was, so those results keep the same bytes.
const Q_MIN = 30, Q_FULL_MIN = 70, RESIZE_Q = 75, MIN_SIDE = 320, CLOSE = 0.97, AIM = 0.985, MAX_ENCODES = 28, TIME_BUDGET = 6000;
const LOOK_W = 1280, GOOD = 0.97, BETTER = 0.005, LOSS_NOTE = 0.85, WIDER = 1.2, WIDER_STEPS = 5, LOOK_BUDGET = 4000;
const READ = { willReadFrequently: true };
class NoEncoder extends Error {}

// Largest integer x in [a, b] whose encoding is at most limit bytes, assuming size grows with x.
// known: points already measured ({ x, blob }); model(p, aim): a guess for x from one point.
async function largestFitting({ a, b, limit, measure, known = [], model, stop }) {
  let lo = null, hi = null, bisect = false;
  const add = (p) => { if (p.blob.size <= limit) { if (!lo || p.x > lo.x) lo = p; } else if (!hi || p.x < hi.x) hi = p; };
  known.forEach(add);
  const aim = Math.log(limit * AIM);
  for (;;) {
    if (lo && lo.blob.size >= limit * CLOSE) break;
    const L = lo ? lo.x : a - 1, R = hi ? hi.x : b + 1;
    if (R - L <= 1 || stop()) break;
    let x;
    if (bisect) x = (L + R) / 2;
    else if (lo && hi) { const ls = Math.log(lo.blob.size), hs = Math.log(hi.blob.size); x = hs > ls ? lo.x + (aim - ls) / (hs - ls) * (hi.x - lo.x) : (L + R) / 2; }
    else x = model ? model(lo || hi, aim) : (L + R) / 2;
    x = Math.min(R - 1, Math.max(L + 1, Math.round(x)));
    add({ x, blob: await measure(x) });
    const width = (hi ? hi.x : b + 1) - (lo ? lo.x : a - 1);
    bisect = !bisect && width > (R - L) / 2; // a guess that did not halve the range is followed by a halving step
  }
  return lo;
}

// Returns { blob, q, w, h } with blob.size <= limit when that was reached, otherwise the smallest file tried;
// when fewer pixels or a quality under 70 were needed, also look: how close it looks to the original (see above).
async function fitTarget(img, type, limit) {
  const W = img.naturalWidth, H = img.naturalHeight, white = type === 'image/jpeg';
  // Chromium writes WebP at quality 1.0 in its other (VP8L) mode, where the size no longer follows the quality
  // (Chromium 129, 2026-11-28: a test canvas gave 56 KB at 0.99 and 8 KB at 1.0), so the search stops at 99
  const qMax = type === 'image/webp' ? 99 : 100;
  // the comparison size: LOOK_W wide (or the picture's own width when smaller), height by the picture's shape
  const cw = Math.min(LOOK_W, W), ch = Math.max(1, Math.round(H * cw / W));
  let ref = null, res;
  const t0 = performance.now(); let encodes = 0;
  const stop = () => encodes >= MAX_ENCODES || performance.now() - t0 > TIME_BUDGET;
  const enc = async (c, q) => {
    encodes++;
    const b = await canvasToBlob(c, type, q / 100);
    if (b.type && b.type !== type) throw new NoEncoder(); // this browser cannot write the format (it gave PNG)
    return b;
  };
  // 1. full size, quality from 70 up
  const [full, fctx] = makeCanvas(W, H, READ);
  let first;
  try {
    if (white) { fctx.fillStyle = '#fff'; fctx.fillRect(0, 0, W, H); }
    fctx.drawImage(img, 0, 0);
    first = { x: Q_FULL_MIN, blob: await enc(full, Q_FULL_MIN) };
    if (first.blob.size <= limit) {
      const r = await largestFitting({ a: Q_FULL_MIN, b: qMax, limit, measure: (x) => enc(full, x), known: [first], stop });
      return { blob: r.blob, q: r.x, w: W, h: H };
    }
  } finally { freeCanvas(full); }
  // 2. fewer pixels (same aspect ratio and rounding as Resize Image's width field)
  const hOf = (w) => Math.max(1, Math.round(H * w / W));
  const wMin = Math.min(W, Math.max(1, Math.ceil(W >= H ? MIN_SIDE : MIN_SIDE * W / H)));
  const atWidth = async (w, q) => { const c = resizeCanvas(img, w, hOf(w), white, READ); try { return await enc(c, q); } finally { freeCanvas(c); } };
  let at = null; // width found at RESIZE_Q
  const seen = new Map();
  if (wMin < W) {
    const model = (p, aim) => p.x * Math.exp((aim - Math.log(p.blob.size)) / 2);
    at = await largestFitting({ a: wMin, b: W - 1, limit, known: [{ x: W, blob: first.blob }], model, stop,
      measure: async (w) => { const b = await atWidth(w, RESIZE_Q); seen.set(w, b); return b; } });
    if (at) {
      // a width step can leave room: raise the quality at that width
      if (at.blob.size < limit * 0.9 && !stop()) {
        const c = resizeCanvas(img, at.x, hOf(at.x), white, READ);
        let r;
        try { r = await largestFitting({ a: RESIZE_Q, b: qMax, limit, measure: (x) => enc(c, x), known: [{ x: RESIZE_Q, blob: at.blob }], stop }); } finally { freeCanvas(c); }
        return wider({ blob: r.blob, q: r.x, w: at.x, h: hOf(at.x) });
      }
      return wider({ blob: at.blob, q: RESIZE_Q, w: at.x, h: hOf(at.x) });
    }
    // the budget ran out before any width fitted (a slow device): step down by 30 % at a time instead of
    // jumping to the smallest width (each step is smaller and so faster than the one before)
    let w = Math.min(W, ...[...seen].filter(([, b]) => b.size > limit).map(([x]) => x));
    for (let n = 0; n < 8 && w > wMin + 1; n++) {
      w = Math.max(wMin, Math.floor(w * 0.7));
      const b = seen.get(w) || await atWidth(w, RESIZE_Q);
      if (b.size <= limit) return looked({ blob: b, q: RESIZE_Q, w, h: hOf(w) });
      seen.set(w, b);
    }
  }
  // 3. smallest width, lower quality (the budget no longer applies: these encodings are small)
  const c = wMin < W ? resizeCanvas(img, wMin, hOf(wMin), white, READ) : (() => { const [k, x] = makeCanvas(W, H, READ); if (white) { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); } x.drawImage(img, 0, 0); return k; })();
  try {
    const low = { x: Q_MIN, blob: await enc(c, Q_MIN) };
    if (low.blob.size > limit) return { blob: low.blob, q: Q_MIN, w: c.width, h: c.height };
    const qTop = wMin < W ? RESIZE_Q : Q_FULL_MIN;
    const known = [low]; if (wMin < W && seen.has(wMin)) known.push({ x: RESIZE_Q, blob: seen.get(wMin) });
    let n = 0;
    const r = await largestFitting({ a: Q_MIN, b: qTop - 1, limit, measure: (x) => enc(c, x), known, stop: () => ++n > 8 });
    res = { blob: r.blob, q: r.x, w: c.width, h: c.height };
  } finally { freeCanvas(c); }
  return looked(res);

  // how close a result looks to the original (1 = the same); the original's gray copy is made once, when first needed
  async function look(blob) {
    if (cw <= 10 || ch <= 10) return 1; // too small to compare (src/ssim.js needs more than 10 px each way)
    if (!ref) { const c = resizeCanvas(img, cw, ch, white, READ); try { ref = gray(c); } finally { freeCanvas(c); } }
    const bm = await createImageBitmap(blob);
    let c;
    try { c = resizeCanvas(bm, cw, ch, white, READ); } finally { bm.close(); }
    try { return ssim(ref, gray(c), cw, ch); } finally { freeCanvas(c); }
  }
  async function looked(r) { return { ...r, look: await look(r.blob) }; }
  // the same number of bytes spent on more pixels at a lower quality, kept when it looks closer to the original
  async function wider(r) {
    let best = await looked(r);
    const t1 = performance.now();
    // the highest quality that fits at width w, or null when even Q_MIN does not
    const atBest = async (w) => {
      const c = resizeCanvas(img, w, hOf(w), white, READ);
      try {
        const low = { x: Q_MIN, blob: await enc(c, Q_MIN) };
        if (low.blob.size > limit) return null;
        let n = 0;
        return await largestFitting({ a: Q_MIN, b: qMax, limit, measure: (x) => enc(c, x), known: [low], stop: () => ++n > 8 });
      } finally { freeCanvas(c); }
    };
    const consider = async (w, fit) => { const s = await look(fit.blob); if (s > best.look + BETTER) best = { blob: fit.blob, q: fit.x, w, h: hOf(w), look: s }; return s; };
    let last = r.w, prev = best.look;
    for (let k = 0; k < WIDER_STEPS && best.look < GOOD && last < W && performance.now() - t1 < LOOK_BUDGET; k++) {
      const w = Math.min(W, Math.round(last * WIDER)), fit = await atBest(w);
      if (!fit) { // even the lowest quality does not fit at this width, so no wider one will; one try halfway back
        const m = Math.round((last + w) / 2), f2 = m > last && m < w ? await atBest(m) : null;
        if (f2) await consider(m, f2);
        break;
      }
      const s = await consider(w, fit);
      if (s < prev) break; // past the best width
      last = w; prev = s;
    }
    return best;
  }
}

// The gray (ITU-R 601 luma) values of a canvas, for src/ssim.js
function gray(c) {
  const d = c.getContext('2d', READ).getImageData(0, 0, c.width, c.height).data, g = new Float32Array(c.width * c.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

// The chosen files by name for a sentence: up to three names in full (with extension, as listed under the
// picker), then "and N more". Names are not cut: the status line wraps them and shows them as text, not HTML.
const NAMES_SHOWN = 3;
const namesOf = (files) => files.length <= NAMES_SHOWN ? files.map((f) => f.name).join(', ')
  : fmt(T.namesMore, { files: files.slice(0, NAMES_SHOWN).map((f) => f.name).join(', '), n: files.length - NAMES_SHOWN });

// The target field as a number of bytes, or 0 when it is empty. Letters, 0 and negative numbers are refused
// with a sentence that names the files that were not compressed.
function targetBytes(files) {
  const raw = tgt.value.trim();
  const bad = () => new UserError(fmt(T.errTarget, { files: namesOf(files) }));
  if (tgt.validity.badInput) throw bad();
  if (raw === '') return 0;
  const v = Number(raw), bytes = Math.floor(v * (unitSel.value === 'MB' ? 1024 * 1024 : 1024));
  if (!Number.isFinite(v) || !(bytes >= 1)) throw bad();
  return bytes;
}
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
// A picture too wide or tall for WebP is skipped, not written smaller: the others are still compressed, and a line in the
// results, where its link would have been, says why. Only when every picture is skipped does Compress end with an error,
// with the same sentences. (A line of text, not a link row: the page's style gives it the look of a hint; it wraps a long
// name as the status line does.)
class Skip extends UserError {}
const skipRow = (text) => { const p = el('p', { class: 'hint img-skip' }, text); p.style.overflowWrap = 'anywhere'; document.getElementById('output').append(p); return p; };

// ---------- a file that ends early (src/common.js isCutOff) ----------
// The page's Image of a JPEG without its end loads (its size is in the header), but a canvas made without
// willReadFrequently gets nothing of it (Chromium 128, 2026-12-22, half of an 800 x 600 JPEG: 0 % of the pixels, 47.7 % with
// READ): the result was white all over, and being so small it was the one given back. With the end-of-image marker (ITU-T T.81 EOI, FF D9) added, as
// src/resize-worker.js does, the browser draws the part that is there and leaves the rest grey. Only the copy that is
// drawn gets the marker: sizes, and an original given back, are those of the chosen file.
async function drawable(f) {
  if ((await sniff(f)) !== 'image/jpeg') return f;
  const g = new File([f, new Uint8Array([0xff, 0xd9])], f.name, { type: 'image/jpeg' });
  Object.defineProperty(g, 'size', { value: f.size }); // (the size the comparison under the links writes)
  return g;
}
// Is there no pixel at all in what the browser draws of it? Such a file is refused as damaged: a result with no
// drawn pixel is not given (transparency only is looked at: a picture drawn all white passes). Asked on the kind of canvas the result is drawn on (kind: its options; the two kinds differ, see above). Read a
// strip at a time, up to the first pixel that is not fully transparent.
function drawsNothing(img, kind) {
  const w = img.naturalWidth, h = img.naturalHeight;
  if (!canvasFits(w, h)) return false; // (the run says so itself, with the size)
  const [c, x] = makeCanvas(w, Math.min(h, Math.max(256, Math.floor(8e6 / w))), kind);
  try {
    for (let y = 0; y < h; y += c.height) {
      x.clearRect(0, 0, w, c.height); x.drawImage(img, 0, -y);
      const d = x.getImageData(0, 0, w, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
    }
    return true;
  } finally { freeCanvas(c); }
}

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
  const limit = isPng() ? 0 : targetBytes(files);
  const target = limit ? `${tgt.value.trim()} ${unitSel.value}` : '';
  const out = [], pairs = [], skipped = [];
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    const had = out.length;
    let view = f; // the chosen file as it is drawn: the file itself, or its copy with an end when it ends early
    try { await withFile(f, 'image', async () => {
      const cut = await isCutOff(f);
      if (cut) view = await drawable(f);
      if (fmtSel.value.startsWith('png')) return (await png()).one(f, fmtSel.value, note, out);
      const src = mimeOf(f), about = [];
      const img = await loadImage(view);
      try {
        // (left out by name, as a file too wide for WebP: the other pictures go on)
        if (cut && drawsNothing(img, limit ? READ : undefined)) throw new Skip(fmt(T.errBadImage, { file: f.name }), 'nothing drawn of a file that ends early');
        await compressOne(f, img, src, limit, target, (t) => about.push(t), out);
      } finally { freeImage(img); }
      // (these notes are about a result: a file with none has its own sentence)
      if (cut) note(fmt(T.warnTruncated, { file: f.name }));
      if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
      for (const t of about) note(t);
    }, T.hintCanvasImage); } catch (e) { if (!(e instanceof Skip)) throw e; skipped.push({ f, row: skipRow(e.message) }); }
    for (const o of out.slice(had)) pairs.push({ before: view, after: o.blob === f ? view : o.blob, name: o.name }); // the file each result came from
  }
  if (!out.length && skipped.length) { for (const s of skipped) s.row.remove(); throw new UserError(skipped.map((s) => s.row.textContent).join(' ')); }
  if (skipped.length) note(fmt(T.cmSkipped, { files: namesOf(skipped.map((s) => s.f)) }));
  if (out.length > 1) await zipAndDownload(out, 'compressed-images.zip', note);
  const show = await loadPreview();
  if (show) show.compare(pairs);
}).then(() => { if (ran) headInView(); }); });

async function compressOne(f, img, src, limit, target, note, out) {
  // The canvas encoder has no quality setting for PNG; "Auto" turns PNG, GIF, BMP and AVIF into WebP and keeps JPG/WebP
  let type = fmtSel.value === 'same' ? (src === 'image/jpeg' || src === 'image/webp' ? src : 'image/webp') : fmtSel.value;
  // a WebP wider or taller than it can hold: the browser would write it at 16,383 px without a word (src/image-plan.js
  // overWebp; measured 2026-12-20: a 20,000 x 100 PNG came out as a 16,383 x 100 WebP), so it is not written (Skip)
  const over = type === 'image/webp' ? overWebp(img.naturalWidth, img.naturalHeight) : null;
  if (over) throw new Skip(fmt(T.cmWebpSide, { file: f.name, w: over.w, h: over.h, limit: over.limit.toLocaleString('en-US') }));
  if (limit) return toTarget(f, img, src, type, limit, target, note, out);
  const [c, ctx] = makeCanvas(img.naturalWidth, img.naturalHeight);
  let blob;
  try {
    if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(img, 0, 0);
    blob = await canvasToBlob(c, type, Number(q.value) / 100);
  } finally { freeCanvas(c); }
  type = blob.type || type; // some browsers cannot encode WebP and return PNG instead
  if (blob.size >= f.size) { // never return a bigger file, and say so: the format stays the original one
    const as = FORMAT_LABEL[type] || type, from = FORMAT_LABEL[src] || src;
    note(fmt(as === from ? T.warnKeptOriginal : T.warnKeptFormat, { file: f.name, to: as, from }));
    blob = f; type = src;
  }
  const name = `${baseName(f.name)}-small.${EXT[type] || 'img'}`;
  out.push({ name, blob });
  addDownload(blob, name, `${T.before} ${humanSize(f.size)} → ${T.after}`);
}

async function toTarget(f, img, src, type, limit, target, note, out) {
  const save = (blob, t, label) => { const name = `${baseName(f.name)}-small.${EXT[t] || 'img'}`; out.push({ name, blob }); addDownload(blob, name, label); };
  if (f.size <= limit && type === src) { // already small enough in the wanted format: unchanged
    note(fmt(T.targetAlready, { file: f.name, size: kb(f.size), target }));
    save(f, src, `${T.before} ${humanSize(f.size)} → ${T.after}`);
    return;
  }
  let r;
  try { r = await fitTarget(img, type, limit); } catch (e) {
    if (!(e instanceof NoEncoder) || type === 'image/jpeg') throw e;
    note(fmt(T.targetJpg, { file: f.name, to: FORMAT_LABEL[type] }));
    type = 'image/jpeg';
    r = await fitTarget(img, type, limit);
  }
  if (r.blob.size >= f.size) { // never bigger than the input: the original comes back, as without a target
    const as = FORMAT_LABEL[type] || type, from = FORMAT_LABEL[src] || src;
    note(fmt(as === from ? T.warnKeptOriginal : T.warnKeptFormat, { file: f.name, to: as, from }));
    if (f.size > limit) note(fmt(T.targetMissedKept, { file: f.name, size: kb(f.size), target }));
    save(f, src, `${T.before} ${humanSize(f.size)} → ${T.after}`);
    return;
  }
  if (r.blob.size <= limit && r.look < LOSS_NOTE) note(fmt(T.targetLossy, { file: f.name, target, q: r.q, w: r.w, h: r.h }));
  if (r.blob.size > limit) note(fmt(T.targetMissed, { file: f.name, size: kb(r.blob.size), target, q: r.q, w: r.w, h: r.h }));
  save(r.blob, type, `${T.before} ${humanSize(f.size)} → ${T.after} (${fmt(T.targetUsed, { q: r.q, w: r.w, h: r.h })})`);
}
