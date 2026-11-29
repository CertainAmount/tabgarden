import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, loadImage, canvasToBlob, resizeCanvas, freeCanvas, canvasFits, isCutOff, isAnimated, withFile, progress, mimeOf, UserError } from '../common.js';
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

const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: () => {} });
const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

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

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (mode.value === 'px' && !(Number(w.value) >= 1)) throw new UserError(T.errWidth);
  if (mode.value === 'pct' && !(Number(pct.value) >= 1)) throw new UserError(T.errPercent);
  const out = [];
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    await withFile(f, 'image', async () => {
      if (await isCutOff(f)) note(fmt(T.warnTruncated, { file: f.name }));
      if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
      const img = await loadImage(f);
      const want = { mode: mode.value, w: Number(w.value), h: Number(h.value), pct: Math.min(400, Number(pct.value)), keep: keep.checked };
      const [tw, th] = targetSize(img.naturalWidth, img.naturalHeight, { ...want, noUp: noUp.checked });
      const [fw, fh] = targetSize(img.naturalWidth, img.naturalHeight, want);
      if (fw !== tw || fh !== th) note(fmt(T.warnNotEnlarged, { file: f.name, w: tw, h: th }));
      if (!canvasFits(tw, th)) throw new UserError(fmt(T.errCanvasTarget, { file: f.name, w: tw, h: th }));
      const type = EXT[mimeOf(f)] ? mimeOf(f) : 'image/png'; // GIF, BMP, AVIF come out as PNG (browsers cannot write those)
      const c = resizeCanvas(img, tw, th, type === 'image/jpeg'); // halving steps for large reductions (src/common.js)
      const blob = await canvasToBlob(c, type, 0.92);
      freeCanvas(c);
      const ext = EXT[blob.type || type] || 'png'; // browsers without WebP encoding return PNG
      const name = `${baseName(f.name)}-${tw}x${th}.${ext}`;
      out.push({ name, blob });
      addDownload(blob, name);
    });
  }
  if (out.length > 1) await zipAndDownload(out, 'resized-images.zip', note);
}));
