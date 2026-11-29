import { T, el, fmt, importAgain, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, loadImage, canvasToBlob, humanSize, makeCanvas, freeCanvas, resizeCanvas, isCutOff, isAnimated, withFile, progress, mimeOf, FORMAT_LABEL, UserError } from '../common.js';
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

const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: () => {} });
const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif' };

// ---------- target size ----------
// Quality first: at the full size the highest quality from 70 up that fits. If even 70 does not fit, fewer pixels
// with Resize Image's function (src/common.js resizeCanvas) at quality RESIZE_Q, searched by width; if the smallest
// width (long side MIN_SIDE px) still does not fit, lower quality there down to Q_MIN. If that does not fit
// either, the smallest file is given back and the tool says how big it is.
// Each search guesses from the sizes seen so far (file size grows roughly with the pixel area and steeply with
// quality), keeps the best fit and stops once a result is within CLOSE of the target. The number of encodings
// and the time per image are capped: the full-size and width searches (with the quality raise after a width step)
// stop at MAX_ENCODES encodings or after TIME_BUDGET ms, whichever comes first; then at most 8 width steps down;
// then the smallest width, 1 encoding at Q_MIN plus at most 8 for the quality there. So at most 28 + 8 + 9 = 45
// encodings per image (plus the PNG→JPG retry in toTarget when a browser cannot write WebP), and a run always ends.
const Q_MIN = 30, Q_FULL_MIN = 70, RESIZE_Q = 75, MIN_SIDE = 320, CLOSE = 0.97, AIM = 0.985, MAX_ENCODES = 28, TIME_BUDGET = 6000;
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

// Returns { blob, q, w, h } with blob.size <= limit when that was reached, otherwise the smallest file tried.
async function fitTarget(img, type, limit) {
  const W = img.naturalWidth, H = img.naturalHeight, white = type === 'image/jpeg';
  // Chromium writes WebP at quality 1.0 in its other (VP8L) mode, where the size no longer follows the quality
  // (Chromium 129, 2026-11-28: a test canvas gave 56 KB at 0.99 and 8 KB at 1.0), so the search stops at 99
  const qMax = type === 'image/webp' ? 99 : 100;
  const t0 = performance.now(); let encodes = 0;
  const stop = () => encodes >= MAX_ENCODES || performance.now() - t0 > TIME_BUDGET;
  const enc = async (c, q) => {
    encodes++;
    const b = await canvasToBlob(c, type, q / 100);
    if (b.type && b.type !== type) throw new NoEncoder(); // this browser cannot write the format (it gave PNG)
    return b;
  };
  // 1. full size, quality from 70 up
  const [full, fctx] = makeCanvas(W, H);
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
  const atWidth = async (w, q) => { const c = resizeCanvas(img, w, hOf(w), white); try { return await enc(c, q); } finally { freeCanvas(c); } };
  let at = null; // width found at RESIZE_Q
  const seen = new Map();
  if (wMin < W) {
    const model = (p, aim) => p.x * Math.exp((aim - Math.log(p.blob.size)) / 2);
    at = await largestFitting({ a: wMin, b: W - 1, limit, known: [{ x: W, blob: first.blob }], model, stop,
      measure: async (w) => { const b = await atWidth(w, RESIZE_Q); seen.set(w, b); return b; } });
    if (at) {
      // a width step can leave room: raise the quality at that width
      if (at.blob.size < limit * 0.9 && !stop()) {
        const c = resizeCanvas(img, at.x, hOf(at.x), white);
        try {
          const r = await largestFitting({ a: RESIZE_Q, b: qMax, limit, measure: (x) => enc(c, x), known: [{ x: RESIZE_Q, blob: at.blob }], stop });
          return { blob: r.blob, q: r.x, w: at.x, h: hOf(at.x) };
        } finally { freeCanvas(c); }
      }
      return { blob: at.blob, q: RESIZE_Q, w: at.x, h: hOf(at.x) };
    }
    // the budget ran out before any width fitted (a slow device): step down by 30 % at a time instead of
    // jumping to the smallest width (each step is smaller and so faster than the one before)
    let w = Math.min(W, ...[...seen].filter(([, b]) => b.size > limit).map(([x]) => x));
    for (let n = 0; n < 8 && w > wMin + 1; n++) {
      w = Math.max(wMin, Math.floor(w * 0.7));
      const b = seen.get(w) || await atWidth(w, RESIZE_Q);
      if (b.size <= limit) return { blob: b, q: RESIZE_Q, w, h: hOf(w) };
      seen.set(w, b);
    }
  }
  // 3. smallest width, lower quality (the budget no longer applies: these encodings are small)
  const c = wMin < W ? resizeCanvas(img, wMin, hOf(wMin), white) : (() => { const [k, x] = makeCanvas(W, H); if (white) { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); } x.drawImage(img, 0, 0); return k; })();
  try {
    const low = { x: Q_MIN, blob: await enc(c, Q_MIN) };
    if (low.blob.size > limit) return { blob: low.blob, q: Q_MIN, w: c.width, h: c.height };
    const qTop = wMin < W ? RESIZE_Q : Q_FULL_MIN;
    const known = [low]; if (wMin < W && seen.has(wMin)) known.push({ x: RESIZE_Q, blob: seen.get(wMin) });
    let n = 0;
    const r = await largestFitting({ a: Q_MIN, b: qTop - 1, limit, measure: (x) => enc(c, x), known, stop: () => ++n > 8 });
    return { blob: r.blob, q: r.x, w: c.width, h: c.height };
  } finally { freeCanvas(c); }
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

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const limit = isPng() ? 0 : targetBytes(files);
  const target = limit ? `${tgt.value.trim()} ${unitSel.value}` : '';
  const out = [];
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    await withFile(f, 'image', async () => {
      if (fmtSel.value.startsWith('png')) return (await png()).one(f, fmtSel.value, note, out);
      if (await isCutOff(f)) note(fmt(T.warnTruncated, { file: f.name }));
      if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
      const src = mimeOf(f);
      const img = await loadImage(f);
      // The canvas encoder has no quality setting for PNG; "Auto" turns PNG, GIF, BMP and AVIF into WebP and keeps JPG/WebP
      let type = fmtSel.value === 'same' ? (src === 'image/jpeg' || src === 'image/webp' ? src : 'image/webp') : fmtSel.value;
      if (limit) { await toTarget(f, img, src, type, limit, target, note, out); return; }
      const [c, ctx] = makeCanvas(img.naturalWidth, img.naturalHeight);
      if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(img, 0, 0);
      let blob = await canvasToBlob(c, type, Number(q.value) / 100);
      freeCanvas(c);
      type = blob.type || type; // some browsers cannot encode WebP and return PNG instead
      if (blob.size >= f.size) { // never return a bigger file, and say so: the format stays the original one
        const as = FORMAT_LABEL[type] || type, from = FORMAT_LABEL[src] || src;
        note(fmt(as === from ? T.warnKeptOriginal : T.warnKeptFormat, { file: f.name, to: as, from }));
        blob = f; type = src;
      }
      const name = `${baseName(f.name)}-small.${EXT[type] || 'img'}`;
      out.push({ name, blob });
      addDownload(blob, name, `${T.before} ${humanSize(f.size)} → ${T.after}`);
    }, T.hintCanvasImage);
  }
  if (out.length > 1) await zipAndDownload(out, 'compressed-images.zip', note);
}));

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
  if (r.blob.size > limit) note(fmt(T.targetMissed, { file: f.name, size: kb(r.blob.size), target, q: r.q, w: r.w, h: r.h }));
  save(r.blob, type, `${T.before} ${humanSize(f.size)} → ${T.after} (${fmt(T.targetUsed, { q: r.q, w: r.w, h: r.h })})`);
}
