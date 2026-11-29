// PNG compression for Compress Image: "PNG, same pixels" (lossless) and "PNG, fewer colours" (at most 256 colours).
// Loaded only when one of those two formats is chosen, together with its worker and WebAssembly module
// (src/png/: Rust built for wasm32, see src/png/README.md). Pages that never choose them download none of this.
// The two kinds are separate modules so "same pixels" does not download the colour quantizer.
// The page (src/tools/compress-image.js) imports this module when a PNG format is chosen (so the module, its
// worker and WebAssembly are fetched then, which also lets the format work offline later) and switches the
// quality slider off; Auto, JPG and WebP never load it.
import { T, fmt, mimeOf, baseName, humanSize, addDownload, setStatus, UserError } from './common.js';

// Sentences of the two formats. They are here and not in the page (tools.mjs) so a page that never uses them
// does not carry them; the page keeps only the two labels and the "could not be loaded" sentence.
const M = { en: {
  pngSameNote: 'PNG, same pixels: the PNG is stored more compactly and every pixel stays exactly as it was. Quality is not used. Text notes, EXIF data (camera, date, location) and the time stamp are removed; the colour profile, gamma and print size are kept.',
  pngFewerNote: 'PNG, fewer colours: the picture is redrawn with at most 256 colours, so pixels change. Smooth gradients and photos can show bands or a grainy look, so check the result. Quality is not used. PNGs with 256 colours or fewer, 16-bit PNGs and animated PNGs are not reduced. Metadata is handled as with same pixels.',
  pngNoTarget: 'Target size is not used either: these formats do not aim for a size. To aim for one, choose JPG or WebP.',
  pngKept: 'The new PNG for {file} would not be smaller, so you get the original file back unchanged.',
  pngKeptMeta: 'Its text notes, EXIF data and dates are therefore still in it.',
  pngAnimated: '{file} is an animated PNG; you get it back unchanged, so every frame is kept.',
  pngDeep: '{file} has 16 bits per channel, which PNG, fewer colours leaves alone; you get the original back. PNG, same pixels can make it smaller without changing it.',
  pngFew: '{file} already has only {n} colours, so none were merged: it was compressed with the same pixels.',
  pngGrayProfile: '{file} has a grey colour profile, which a palette of colours cannot carry, so it was compressed with the same pixels instead.',
  pngNotPng: '{file} is not a PNG file. The two PNG formats only change PNG files, so you get it back unchanged; choose Auto, JPG or WebP for it.',
  errPngBroken: '{file} is not a complete, valid PNG file ({why}), so it was not changed. Results listed above can still be saved.',
  pngWhy: ['it could not be read', 'it does not start like a PNG file', 'it ends too early', 'a checksum does not match, so part of it is damaged', 'its parts are not in the order PNG requires', 'its header holds values PNG does not allow', 'its compressed picture data is damaged', 'its picture data is incomplete'],
  errPngStopped: 'Work on {file} stopped part way and the browser did not say why. Try again; if it stops again, make the picture smaller with Resize Image first, or choose JPG or WebP.',
  errPngTooLarge: '{file} is {w} × {h} pixels ({mp} megapixels); the two PNG formats handle up to 40 megapixels. Make it smaller with Resize Image first, or choose JPG or WebP.',
} };
const L = M[document.documentElement.lang] || M.en;
const KIND = { 'png-same': 'same', 'png-fewer': 'fewer' };
// The format menu changed to a PNG format: explain it and start fetching its module (if still chosen)
export function choose(sel, noteEl) {
  const kind = KIND[sel.value];
  if (!kind) return;
  noteEl.textContent = L[kind === 'same' ? 'pngSameNote' : 'pngFewerNote'] + ' ' + L.pngNoTarget;
  prepare(kind).catch(() => { if (KIND[sel.value] === kind) noteEl.textContent = T.errPngEngine; });
}

const WASM = { same: './png/png-same.wasm', fewer: './png/png-fewer.wasm' };
const MODE = { same: 0, fewer: 1 };
const S = { SMALLER: 0, NOT_SMALLER: 1, ANIMATED: 2, DEEP: 3, FEW_SMALLER: 4, FEW_NOT_SMALLER: 5, GRAY_PROFILE: 6, GRAY_PROFILE_NOT_SMALLER: 7, BROKEN: -1, TOO_LARGE: -2 };
const resolve = (rel) => (import.meta.resolve ? import.meta.resolve(rel) : new URL(rel, import.meta.url).href);
const engines = {};
let tries = 0, nextId = 1;

// Starts the worker and the module download for one kind; the promise is kept, and dropped again on failure so
// the next try downloads again (with a query added: browsers may remember a failed request).
export function prepare(kind) {
  if (engines[kind]) return engines[kind];
  const n = tries++;
  const q = n ? `?retry=${n}` : '';
  let p = null;
  p = new Promise((ok, fail) => {
    let w;
    try { w = new Worker(resolve('./png-worker.js') + q); } catch (e) { fail(e); return; }
    const pending = new Map();
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.ready) { ok({ w, pending }); return; }
      if (m.loadError) { w.terminate(); fail(new Error(m.loadError)); return; }
      const job = pending.get(m.id);
      if (!job) return;
      if (m.progress !== undefined) { job.progress(m.progress); return; }
      pending.delete(m.id); job.done(m);
    };
    // the worker stopped (before it was ready, or later; the page is not told why, so no cause is named): its
    // jobs end, and the next file starts a new worker
    w.onerror = (ev) => {
      ev.preventDefault(); w.terminate(); fail(new Error('worker failed to start'));
      if (engines[kind] === p) delete engines[kind];
      for (const job of pending.values()) job.done({ error: 'worker stopped', stopped: true });
      pending.clear();
    };
    w.postMessage({ load: resolve(WASM[kind]) + q });
  });
  engines[kind] = p;
  p.catch(() => { if (engines[kind] === p) delete engines[kind]; });
  return p;
}

// A big PNG can take minutes: the module reports its progress (thousandths) and the progress bar shows it with
// the seconds so far, for one file as for several. The bar is aria-hidden; the status line (read out) changes
// only every 10%, like the "Working… n%" of runs with several files.
function progressBar() {
  const box = document.getElementById('progress');
  if (!box) return { set() {}, stop() {} };
  const bar = box.querySelector('progress'), span = box.querySelector('span'), t0 = performance.now();
  const single = box.hidden, before = { value: bar.value, text: span.textContent };
  let part = 0, said = 0;
  const show = () => {
    const s = `${Math.round(part / 10)}% · ${Math.round((performance.now() - t0) / 1000)} s`;
    span.textContent = single ? s : `${before.text} · ${s}`;
    if (single) bar.value = part / 1000;
  };
  if (single) { box.hidden = false; bar.value = 0; }
  show();
  const timer = setInterval(show, 1000);
  return {
    set(t) {
      part = t; show();
      const step = Math.floor(t / 100);
      if (single && step > said) { said = step; setStatus(`${T.working} ${step * 10}%`); }
    },
    stop() { clearInterval(timer); if (single) { box.hidden = true; bar.value = 0; span.textContent = ''; } else { bar.value = before.value; span.textContent = before.text; } },
  };
}

const kept = (f, info) => fmt(L.pngKept, { file: f.name }) + (info[3] ? ' ' + L.pngKeptMeta : '');

// Returns { blob, type } for one file, adding notes for the cases the user should know about; throws UserError
// (with the file name) when the file cannot be used.
export async function compressPng(file, kind, note) {
  if (mimeOf(file) !== 'image/png') { note(fmt(L.pngNotPng, { file: file.name })); return { blob: file, type: mimeOf(file) }; } // only PNG files are changed
  let eng;
  try { eng = await prepare(kind); } catch (e) { throw new UserError(T.errPngEngine, String((e && e.message) || e)); }
  const id = nextId++;
  const bar = progressBar();
  const r = await new Promise((done) => { eng.pending.set(id, { done, progress: bar.set }); eng.w.postMessage({ id, file, mode: MODE[kind] }); }).finally(bar.stop);
  if (r.error) {
    if (r.oom) throw new UserError(fmt(T.errMemory, { file: file.name }), r.error); // the module or the browser said so
    if (r.stopped) throw new UserError(fmt(L.errPngStopped, { file: file.name }), r.error);
    throw new UserError(fmt(T.errUnknownFile, { file: file.name }), r.error);
  }
  const [w, h, colours] = r.info;
  const same = () => ({ blob: file, type: 'image/png' });
  const made = () => ({ blob: r.blob, type: 'image/png' });
  switch (r.status) {
    case S.SMALLER: return made();
    case S.NOT_SMALLER: note(kept(file, r.info)); return same();
    case S.ANIMATED: note(fmt(L.pngAnimated, { file: file.name })); return same();
    case S.DEEP: note(fmt(L.pngDeep, { file: file.name })); return same();
    case S.FEW_SMALLER: note(fmt(L.pngFew, { file: file.name, n: colours })); return made();
    case S.FEW_NOT_SMALLER: note(fmt(L.pngFew, { file: file.name, n: colours }) + ' ' + kept(file, r.info)); return same();
    case S.GRAY_PROFILE: note(fmt(L.pngGrayProfile, { file: file.name })); return made();
    case S.GRAY_PROFILE_NOT_SMALLER: note(fmt(L.pngGrayProfile, { file: file.name }) + ' ' + kept(file, r.info)); return same();
    case S.TOO_LARGE: throw new UserError(fmt(L.errPngTooLarge, { file: file.name, w, h, mp: (Math.ceil(w * h / 1e5) / 10).toFixed(1) })); // rounded up: never "40.0" for more than 40 MP
    default: {
      if (!file.size) throw new UserError(fmt(T.errEmpty, { file: file.name }));
      throw new UserError(fmt(L.errPngBroken, { file: file.name, why: L.pngWhy[r.info[4]] || L.pngWhy[0] }), `status ${r.status} reason ${r.info[4]}`);
    }
  }
}

// One file of a Compress Image run: result (or the original) added to the list and to `out` for the ZIP.
export async function one(file, value, note, out) {
  const { blob, type } = await compressPng(file, KIND[value], note);
  const name = `${baseName(file.name)}-small.${type === 'image/png' ? 'png' : (/\.([a-z0-9]+)$/i.exec(file.name) || [, 'img'])[1].toLowerCase()}`;
  out.push({ name, blob });
  addDownload(blob, name, `${T.before} ${humanSize(file.size)} → ${T.after}`);
}
