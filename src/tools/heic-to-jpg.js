// HEIC to JPG: the page (options, the list of results, sentences). The decoding is src/heic-decode.js.
import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, importAgain, baseName, progress, setStatus, CanvasLimitError, UserError, explain } from '../common.js';
import { convert, HeicError } from '../heic-decode.js';

preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"
const opts = document.getElementById('options');
const fmtSel = el('select', { id: 'hj-format' }, el('option', { value: 'image/jpeg' }, 'JPG'), el('option', { value: 'image/png' }, 'PNG'));
const q = el('input', { id: 'quality', type: 'range', min: '50', max: '100', value: '90' });
const qv = el('span', {}, '90');
q.addEventListener('input', () => { qv.textContent = q.value; });
const qLabel = el('label', {}, T.quality + ' ', q, ' ', qv);
const keep = el('select', { id: 'hj-meta' }, el('option', { value: 'noloc' }, T.hjNoLocation), el('option', { value: 'all' }, T.hjKeepAll));
opts.append(el('label', {}, T.format + ' ', fmtSel), qLabel, el('label', {}, T.hjMeta + ' ', keep), el('p', { class: 'hint', id: 'hj-meta-hint' }, T.hjMetaHint));
const syncQ = () => { qLabel.hidden = fmtSel.value !== 'image/jpeg'; };
fmtSel.addEventListener('change', syncQ); syncQ();

const ACCEPT = 'image/heic,image/heif,image/avif,image/webp,image/png';
// The converted photos themselves, under the links (src/result-preview.js): that module is fetched when a file is chosen,
// not with the page; offline before then, the run gives its files without the pictures.
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.hjSkipped, onChange: (files) => { if (files.length) loadPreview(); } });

const sentence = (e, f) => {
  const v = { file: f.name };
  if (e instanceof CanvasLimitError) return fmt(T.errCanvas, { ...v, w: e.w, h: e.h });
  if (!(e instanceof HeicError)) return null;
  switch (e.code) {
    case 'empty': return fmt(T.errEmpty, v);
    case 'nodecoder': return fmt(T.hjNoDecoder, v);
    case 'isjpeg': return fmt(T.hjIsJpeg, v);
    case 'cut': return fmt(T.hjCut, v);
    case 'nostill': return fmt(T.hjNoStill, v);
    case 'codec': return fmt(T.hjCodec, { ...v, codec: e.info.codec });
    case 'unsupported': return fmt(T.hjUnsupported, { ...v, why: e.info.why || '' });
    case 'decode': case 'timeout': return fmt(T.hjDecodeFailed, v);
    case 'colour': return fmt(T.hjColour, v);
    case 'undecodable': return fmt(T.hjUndecodable, v);
    case 'broken': return fmt(T.hjBroken, { ...v, why: e.info.why || '' });
    default: return fmt(T.hjUnknown, v);
  }
};
const NOTE = { extra: 'hjExtra', alpha: 'hjAlpha', exifbig: 'hjExifBig', exifdropped: 'hjExifDropped' };

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const type = fmtSel.value, ext = type === 'image/png' ? 'png' : 'jpg';
  const o = { type, quality: Number(q.value) / 100, keep: keep.value };
  const out = [], failed = [], used = new Set();
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    if (files.length === 1) setStatus(fmt(T.hjWorking, { file: f.name }));
    try {
      const r = await convert(f, o);
      let name = `${baseName(f.name)}.${ext}`;
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${baseName(f.name)}-${i}.${ext}`; // IMG_1.heic and IMG_1.webp in one ZIP
      used.add(name.toLowerCase());
      out.push({ name, blob: r.blob });
      const a = addDownload(r.blob, name);
      const meta = !r.exif ? (r.notes.some((n) => n === 'exifbig' || n === 'exifdropped') ? '' : T.hjMetaNone) : o.keep === 'all' ? T.hjMetaAll : r.removed ? fmt(T.hjMetaRemoved, { n: r.removed }) : T.hjMetaNoLoc;
      const said = [fmt(r.via === 'webcodecs' ? T.hjDoneDevice : T.hjDoneBrowser, { file: f.name, w: r.W, h: r.H }), meta, r.icc ? T.hjIcc : ''].filter(Boolean).join(' ');
      const extra = r.notes.map((n) => fmt(T[NOTE[n]], { file: f.name }));
      a.parentElement.append(el('p', { class: 'sl-result' }, [said, ...extra].join(' '))); // textContent: file names are never read as HTML
    } catch (e) {
      const s = sentence(e, f);
      if (!s) { const u = explain(e, f, 'image'); console.warn(e); failed.push(u.message); } else failed.push(s);
    }
  }
  if (!out.length && failed.length) throw new UserError(failed.join(' '));
  for (const s of failed) note(s);
  if (out.length > 1) await zipAndDownload(out, ext === 'png' ? 'heic-to-png.zip' : 'heic-to-jpg.zip', note);
  const show = await loadPreview();
  if (show) show.images(out);
}));
