import { T, el, fmt, filePicker, run, addDownload, importAgain, baseName, loadImage, canvasToBlob, makeCanvas, freeCanvas, sniff, isCutOff, isAnimated, withFile, progress, UserError } from '../common.js';
import { PDFDocument } from '../../vendor/pdf-lib.esm.min.js';
// EXIF orientation of a JPEG (1 = upright). Phones often store rotated pixels plus this tag. Read by the rule Crop &
// Rotate Image uses: only one SHORT with a value 1 to 8, inside its APP1; anything else (offsets past the end, odd
// values, another type or count) counts as upright, as browsers still show such files.
import { jpegOrientation } from '../exif-orientation.js';

// Page sizes in PDF points (1/72 inch), portrait. A4 = 210 × 297 mm, US Letter = 8.5 × 11 in.
export const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
// Margins in points: narrow 24 pt (8.5 mm, what A4 pages always had before the option existed), wide 54 pt (19 mm).
export const MARGIN = { none: 0, narrow: 24, wide: 54 };
const opts = document.getElementById('options');
const opt = (v, t) => el('option', { value: v }, t);
const size = el('select', { id: 'pagesize' }, opt('fit', T.fit), opt('a4', T.a4), opt('letter', T.letter));
const orient = el('select', { id: 'orientation' }, opt('portrait', T.portrait), opt('landscape', T.landscape), opt('auto', T.orientAuto));
const margin = el('select', { id: 'margin' }, opt('none', T.marginNone), opt('narrow', T.marginNarrow), opt('wide', T.marginWide));
const orientLabel = el('label', { hidden: '' }, T.orientation + ' ', orient);
opts.append(el('label', {}, T.pageSize + ' ', size), orientLabel, el('label', {}, T.margin + ' ', margin));
// Defaults keep the old behaviour: image-sized pages without margin; A4 (and Letter) portrait with a 24 pt margin.
// Until the user picks a margin, switching the page size switches the margin between those two defaults.
let marginTouched = false;
margin.addEventListener('change', () => { marginTouched = true; });
size.addEventListener('change', () => {
  orientLabel.hidden = size.value === 'fit';
  if (!marginTouched) margin.value = size.value === 'fit' ? 'none' : 'narrow';
});

// Where an image of iw × ih goes: page size [W, H] and the drawn box. Paper pages fit the image inside the
// margins without enlarging it; "fit" pages are the image plus the margin on every side.
export function layout(iw, ih, { size, orient, margin }) {
  const m = MARGIN[margin] || 0;
  if (!PAPER[size]) return { W: iw + 2 * m, H: ih + 2 * m, x: m, y: m, w: iw, h: ih };
  let [W, H] = PAPER[size];
  if (orient === 'landscape' || (orient === 'auto' && iw > ih)) [W, H] = [H, W];
  const s = Math.min((W - 2 * m) / iw, (H - 2 * m) / ih, 1);
  const w = iw * s, h = ih * s;
  return { W, H, x: (W - w) / 2, y: (H - h) / 2, w, h };
}

// src/result-preview.js, fetched when the first file is added (not with the page): a small picture and the size in pixels
// of each image in the list, so the page order can be checked by eye, dragging a row (as in Merge PDF), and after Start
// pictures of the PDF's pages. Offline before it was fetched, the list says so and the PDF is made the same way.
let rp = null, rpTries = 0, rpLoading = null;
let rpWhy = ''; // why there is no preview script: offline before it was fetched, or it could not be loaded
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? (rpWhy = T.mgOffline, Promise.resolve(null))
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); rpWhy = T.rpNoScript; return null; }).finally(() => { rpLoading = null; })));
// A JPEG that ends early (src/common.js isCutOff) with the end-of-image marker (ITU-T T.81 EOI, FF D9) added, as in
// src/resize-worker.js: the browser draws the part that is there and leaves the rest grey. As it is, the page's Image of
// it loads, but the canvas gets nothing of it (Chromium 128; until 2026-12-22: a white page).
const ended = (f) => new File([f, new Uint8Array([0xff, 0xd9])], f.name, { type: 'image/jpeg' });
// the picture of a row in the list; a JPEG that ends early is then drawn as its page will be (looked at one file after
// another: a JPEG with more data after its end is read whole for it)
let looking = Promise.resolve();
function watch(e, f) {
  thumbs.observe(e.thumb, f, e.meta);
  looking = looking.then(async () => {
    if (entries.get(f) !== e || (await sniff(f)) !== 'image/jpeg' || !(await isCutOff(f)) || entries.get(f) !== e) return;
    thumbs.forget(e.thumb); thumbs.observe(e.thumb, ended(f), e.meta);
  }).catch(() => {}); // (a file that cannot be read: Start says so)
}
const entries = new Map(); // File -> { thumb, meta }, kept while the file is in the list (the rows are drawn again on every change)
let thumbs = null;
function entry(f) {
  let e = entries.get(f);
  if (!e) {
    e = { thumb: el('span', { class: 'fthumb', 'aria-hidden': 'true' }), meta: el('span', { class: 'fmeta' }) };
    entries.set(f, e);
    if (thumbs) watch(e, f);
  }
  return e;
}
function listChanged(files) {
  const keep = new Set(files);
  for (const [f, e] of entries) if (!keep.has(f)) { if (thumbs) thumbs.forget(e.thumb); entries.delete(f); }
  if (!files.length) return;
  loadPreview().then((m) => {
    if (!m) { for (const e of entries.values()) if (!e.meta.textContent) { e.meta.textContent = rpWhy; e.thumb.classList.add('none'); } return; }
    if (thumbs) return;
    thumbs = m.fileThumbs();
    m.dragFiles(picker);
    for (const [f, e] of entries) watch(e, f);
  });
}
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', multiple: true, reorder: true, decorate: entry, onChange: (files) => listChanged(files) });

// Let the browser decode the image (any format it can show, EXIF rotation applied), then embed it as PNG.
// asJpeg: for photos (JPG sources), so a cut-off or rotated photo does not turn into a much larger PNG.
// cut: the file ends early. It is drawn before the white is put under it, so that a file of which no pixel is
// drawn is refused as damaged (transparency only is looked at: a picture drawn all white passes).
async function viaCanvas(doc, file, asJpeg = false, cut = false) {
  const img = await loadImage(cut && asJpeg ? ended(file) : file);
  const [c, ctx] = makeCanvas(img.naturalWidth, img.naturalHeight);
  if (asJpeg && !cut) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(img, 0, 0);
  if (cut) {
    if (isBlank(c, ctx)) { freeCanvas(c); throw new UserError(fmt(T.errBadImage, { file: file.name }), 'nothing drawn of a file that ends early'); }
    if (asJpeg) { ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  }
  const blob = await canvasToBlob(c, asJpeg ? 'image/jpeg' : 'image/png', 0.92);
  freeCanvas(c);
  const buf = await blob.arrayBuffer();
  return asJpeg ? doc.embedJpg(buf) : doc.embedPng(buf);
}

// no pixel that is not fully transparent? Read a strip at a time, up to the first one
function isBlank(c, ctx) {
  const n = Math.max(256, Math.floor(8e6 / c.width));
  for (let y = 0; y < c.height; y += n) {
    const d = ctx.getImageData(0, y, c.width, Math.min(n, c.height - y)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
  }
  return true;
}

async function embed(doc, file, note) {
  if (file.size === 0) return viaCanvas(doc, file); // loadImage gives the "empty file" message
  const type = await sniff(file); // the content decides, not the name
  const cut = await isCutOff(file);
  if (cut) note(fmt(T.warnTruncated, { file: file.name }));
  if (await isAnimated(file)) note(fmt(T.warnAnimated, { file: file.name }));
  if (type === 'image/jpeg') {
    const buf = await file.arrayBuffer();
    // embed as-is (no re-compression) unless the photo is rotated by its EXIF tag or cut off: then the browser
    // draws it (orientation applied, missing part filled) and it is re-encoded, like every other viewer shows it
    if (!cut && jpegOrientation(buf) === 1) return doc.embedJpg(buf);
    return viaCanvas(doc, file, true, cut);
  }
  // A cut-off PNG is not given to pdf-lib (its PNG reader never returns on one); the browser draws what is there.
  if (type === 'image/png' && !cut) return doc.embedPng(await file.arrayBuffer());
  // WebP, GIF, BMP, AVIF, cut-off PNG: re-encode to PNG in the browser (pdf-lib embeds JPG/PNG only)
  return viaCanvas(doc, file, false, cut);
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const doc = await PDFDocument.create();
  const set = { size: size.value, orient: orient.value, margin: margin.value };
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    const about = []; // (what is said of a picture is about its page: a picture refused has its own sentence)
    const im = await withFile(f, 'image', () => embed(doc, f, (t) => about.push(t)), T.hintCanvasImage);
    for (const t of about) note(t);
    const L = layout(im.width, im.height, set);
    doc.addPage([L.W, L.H]).drawImage(im, { x: L.x, y: L.y, width: L.w, height: L.h });
  }
  const bytes = await doc.save();
  // named after the first image: one image gives photo.pdf, several give photo-images.pdf
  const stem = baseName(files[0].name), name = files.length === 1 ? `${stem}.pdf` : `${stem}-images.pdf`;
  const blob = new Blob([bytes], { type: 'application/pdf' });
  addDownload(blob, name);
  const show = await loadPreview();
  if (show) show.pdf(blob, name, files.length, { unload: true }); // nothing else on this page uses the PDF engine
}));
