import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, loadImage, canvasToBlob, humanSize, makeCanvas, freeCanvas, isCutOff, isAnimated, withFile, progress, mimeOf, FORMAT_LABEL, UserError } from '../common.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const q = el('input', { id: 'quality', type: 'range', min: '30', max: '95', value: '75' });
const qv = el('span', {}, '75');
q.addEventListener('input', () => { qv.textContent = q.value; });
const fmtSel = el('select', { id: 'format' }, el('option', { value: 'same' }, 'Auto'), el('option', { value: 'image/jpeg' }, 'JPG'), el('option', { value: 'image/webp' }, 'WebP'));
opts.append(el('label', {}, T.quality + ' ', q, ' ', qv), el('label', {}, T.format + ' ', fmtSel));

const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: false, onChange: () => {} });
const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif' };

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const out = [];
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    await withFile(f, 'image', async () => {
      if (await isCutOff(f)) note(fmt(T.warnTruncated, { file: f.name }));
      if (await isAnimated(f)) note(fmt(T.warnAnimated, { file: f.name }));
      const src = mimeOf(f);
      const img = await loadImage(f);
      const [c, ctx] = makeCanvas(img.naturalWidth, img.naturalHeight);
      // Browsers have no quality setting for PNG; "Auto" turns PNG, GIF, BMP and AVIF into WebP and keeps JPG/WebP
      let type = fmtSel.value === 'same' ? (src === 'image/jpeg' || src === 'image/webp' ? src : 'image/webp') : fmtSel.value;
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
