import { T, el, fmt, filePicker, run, addDownload, baseName, withFile, readPdf, progress, setStatus, humanSize, UserError, importAgain, afterLoad } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { dropUnreachable } from '../pdf-pages.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFNumber, PDFStream } = PL;

// Compress PDF: every picture inside the PDF is made no sharper than the chosen resolution for the size it is drawn
// on its page (Lanczos resampling), then saved again as JPEG. Each saved picture is compared with the original
// picture at the new size (SSIM, SSIM of detailed parts, PSNR, colour difference; src/compress-core.js), and every
// page it is drawn on is compared with the original page as a PDF viewer draws it at 100% zoom (96 dpi; Better
// quality also at 200%, 192 dpi), in grey, by SSIM. When either misses the floor of the chosen setting, the picture is
// saved again at the next higher JPEG quality, then resampled with a softer filter and tried again; a picture that
// misses the floors at every step of the setting is tried with the steps of the gentler settings after it (Smaller file:
// Balanced, then Better quality; Balanced: Better quality), still against the chosen setting's floors, so that a smaller
// setting does not leave a picture larger than a gentler one would save it; one that misses them all, or does not get
// smaller, is left exactly as it was.
// Everything else stays: text (still selectable), fonts, vector drawings, links, form fields, document details.
// The file is changed in place and saved once (no page copying, so no page can come along hidden).
// The floors and the measurements behind the settings: research/compress-pdf (published with this site).
// Not re-encoded (kept as they are): CMYK, indexed, spot-colour and Lab images, masks and images that serve as
// another image's mask, images with a /Decode array, JBIG2, CCITT and JPEG 2000 images, and pictures whose pages
// cannot be checked (drawn at an angle, inside patterns, annotations or other places this tool does not read, or drawn
// so large that the check would cover more than VIEW_MAX screen pixels: src/compress-core.js).
// dpi: the most pixels per inch a picture keeps; start: the pixels per inch a picture above dpi gets first (at least
// 0.9 times dpi, so that every resized picture stays between 0.90 and 1.05 times the dpi the setting names); q: JPEG
// qualities tried in turn at each size; floor: what every saved picture keeps; view: what the pages keep, drawn at 96
// (and 192) dpi: the lowest page SSIM (min), the mean over the pages (mean) and the mean over their detailed parts
// (detail), as the measurement plan scores them.
export const LEVELS = {
  smaller: { dpi: 133, q: [55, 65, 75, 85, 95], start: 120, floor: { ssim: 0.90, detail: 0.88, psnr: 28, chroma: 4.5 }, view: { 96: { min: 0.85 } } },
  balanced: { dpi: 165, q: [72, 80, 87, 92, 95], start: 150, floor: { ssim: 0.92, detail: 0.92, psnr: 30, chroma: 4.0 }, view: { 96: { min: 0.90, mean: 0.93, detail: 0.88 } } },
  better: { dpi: 300, q: [85, 90, 95], start: 300, floor: { ssim: 0.95, detail: 0.95, psnr: 34, chroma: 3.0 }, view: { 96: { min: 0.90, mean: 0.93, detail: 0.88 }, 192: { mean: 0.92, detail: 0.88 } } },
};
// the sizes and filters a picture above dpi is tried at, in turn: the start size, then the setting's dpi, then the
// setting's dpi with a softer filter (less sharp, closer to the original as a viewer draws it smaller)
// how JPEG size grows with quality, roughly: only used to put the steps in order (a higher resolution can cost less than a
// higher quality, for example on a noisy scan)
const QCOST = (q) => 1 / Math.sqrt(1 - q / 100);
const stagesOf = (L) => [[L.start, 'lanczos'], ...(L.dpi > L.start ? [[L.dpi, 'lanczos']] : []), [L.dpi, 'triangle']];
// The check in this tab reads the JPEG back with the browser's decoder; a stricter margin keeps the same picture above
// the floor when another decoder reads it (measured on the development set: research/compress-pdf).
const MARGIN = { ssim: 0.004, detail: 0.004, psnr: 0.3, chroma: -0.2 };
// The page check draws only the pictures (text and drawings are the same on both sides) with a model of a PDF viewer
// that matched Poppler's drawing to within 2 grey levels on the development set (research/compress-pdf/view-model.csv);
// its page SSIM was at most 0.0006 above Poppler's there (view-pairs.csv: 0.00052 at most), and a margin of 0.001
// sits on top of the page floors.
const VIEW_MARGIN = 0.001;
const PAD = 16; // white screen pixels kept around the pictures of a view: more than the 11 x 11 window of SSIM needs
const ROUNDS = 10; // rounds of raising pictures before the rest of a page that still misses is left as it was
// time a worker gets for one picture before it counts as stopped: generous (slow phones), it only guards against a hang
const WORKER_MS = 60000, WORKER_MS_PER_PX = 0.01;
const STILL_MS = 10000; // see round(): how long the status line may stay the same while a picture is worked on
const MIN_GAIN = 0.15; // see the end of the run: a smaller saving returns the original
const DEFAULT_LEVEL = 'balanced'; // the rule for the default, fixed before measuring, applied to the development set (research/compress-pdf/default-rule.csv)

const opts = document.getElementById('options');
const option = (v, name) => el('option', { value: v }, fmt(T.cpOption, { name, dpi: LEVELS[v].dpi, q: LEVELS[v].q[0] }));
const level = el('select', { id: 'level', 'aria-describedby': 'level-hint' },
  option('smaller', T.cpSmaller), option('balanced', T.cpBalanced), option('better', T.cpBetter));
level.value = DEFAULT_LEVEL;
const NAMES = { smaller: T.cpSmaller, balanced: T.cpBalanced, better: T.cpBetter };
// the hint under the select says the chosen setting's numbers again, in a line that can wrap (a narrow screen or a
// wider fallback font could cut the closed select's text)
const hint = el('p', { id: 'level-hint', class: 'hint' });
const showHint = () => { const v = LEVELS[level.value]; hint.textContent = fmt(T.cpHint, { name: NAMES[level.value], dpi: v.dpi, first: v.start < v.dpi ? fmt(T.cpHintFirst, { start: v.start }) : '', q: v.q[0], qmax: v.q.at(-1), then: level.value !== 'better' ? T.cpHintGentler : T.cpHintKeep }); };
level.addEventListener('change', showHint); showHint();
opts.append(el('label', { class: 'wide' }, T.cpLevel + ' ', level), hint); /* full width on narrow screens: the setting name, dpi and JPEG quality keep room to spare */
// Size limit (optional): a number and its unit. Empty = the Compression setting, exactly as before (the run below
// takes the same path and gives the same bytes). A text field, not type=number: "4,5" and "4 MB" are read too
// (src/compress-core.js parseLimit), where a number field would refuse them without saying why.
const tgt = el('input', { id: 'cp-target', type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', size: '8', 'aria-describedby': 'cp-target-help' });
const unitSel = el('select', { id: 'cp-target-unit', 'aria-label': T.cpTargetUnit }, el('option', { value: 'MB' }, 'MB'), el('option', { value: 'KB' }, 'KB'));
const syncLimit = () => {
  const on = tgt.value.trim() !== '';
  level.disabled = on; // with a limit the search picks the resolution and quality, so the setting does not apply
  level.setAttribute('aria-describedby', on ? 'cp-target-help' : 'level-hint');
  if (on) hint.textContent = T.cpHintLimit; else showHint(); // the setting's numbers do not apply while a limit is typed
};
tgt.addEventListener('input', syncLimit);
opts.append(el('label', {}, T.cpTarget + ' ', tgt, ' ', unitSel), el('p', { id: 'cp-target-help', class: 'hint' }, T.cpTargetHelp)); // its numbers: LIMIT_STEPS and LIMIT_TRIES in src/compress-core.js (the e2e test compares them)

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: () => {} });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

// Pictures are worked on off the page's thread (decoded, resampled, encoded, read back and checked): module workers running src/compress-core.js,
// started once the page is idle after loading (so they are ready before a file is chosen and a task makes no request, also offline). If they do
// not start (no module workers, blocked, failed to load), the same functions run in this thread, one picture at a time.
const POOL = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
let pool = null;
function startPool() {
  if (pool) return pool;
  pool = (async () => {
    if (typeof Worker === 'undefined') return null;
    const url = import.meta.resolve('../compress-core.js');
    const spawn = () => new Promise((res) => {
      let w;
      try { w = new Worker(url, { type: 'module' }); } catch (e) { res(null); return; }
      const t = setTimeout(() => { w.terminate(); res(null); }, 10000);
      w.onerror = () => { clearTimeout(t); w.terminate(); res(null); };
      w.onmessage = (e) => { if (e.data && e.data.ready) { clearTimeout(t); w.onerror = null; res(w); } };
    });
    const ws = await Promise.all(Array.from({ length: POOL }, spawn));
    if (ws.some((w) => !w)) { ws.forEach((w) => w && w.terminate()); return null; }
    // Each worker answers its own jobs. A worker that fails (error or unreadable message) or does not answer in
    // time (it may have been stopped by the browser, for example for memory) is ended and marked stopped: its open
    // jobs and any later ones for it fail at once, and the run does those pictures in this thread instead.
    let next = 0;
    const slots = ws.map((w) => ({ w, stopped: false, waiting: new Map() }));
    const stop = (s, why) => { if (s.stopped) return; s.stopped = true; s.w.terminate(); for (const [, p] of s.waiting) { clearTimeout(p.t); p.rej(new Error(why)); } s.waiting.clear(); };
    for (const s of slots) {
      s.w.onmessage = (e) => { const p = s.waiting.get(e.data.id); if (!p) return; s.waiting.delete(e.data.id); clearTimeout(p.t); if (e.data.err) p.rej(new Error(e.data.err)); else p.res(e.data.r); };
      s.w.onerror = (e) => { e.preventDefault?.(); stop(s, 'worker failed: ' + (e.message || 'error')); };
      s.w.onmessageerror = () => stop(s, 'worker message could not be read');
    }
    return { size: slots.length, call: (slot, op, a, ms, transfer) => new Promise((res, rej) => {
      const s = slots[slot % slots.length];
      if (s.stopped) { rej(new Error('worker stopped')); return; }
      const id = ++next;
      s.waiting.set(id, { res, rej, t: setTimeout(() => stop(s, `worker gave no answer within ${Math.round(ms / 1000)} s`), ms) });
      s.w.postMessage({ id, op, a }, transfer); // the picture's bytes are moved, not copied (memory); a retry reads them again
    }) };
  })().catch(() => null);
  return pool;
}
// The picture code (src/compress-core.js) is loaded, and the workers started, once the page is idle after loading:
// not in the way of the first paint, and ready before a file is chosen (offline too). A run that starts earlier
// loads them itself; a failed load is tried again (under a new URL: browsers remember a failed import) on the next run.
let core = null, coreTries = 0;
const loadCore = () => (core ||= importAgain('../compress-core.js', import.meta, coreTries++).catch((e) => { core = null; throw new UserError(T.errCompressEngine, String((e && e.message) || e)); }));
afterLoad(() => { loadCore().catch(() => {}); startPool(); });

const N = (s) => PDFName.of(s);
const one = (v) => (v instanceof PDFArray ? (v.size() === 1 ? v.get(0) : null) : v); // a single filter / parameter set

// The colour space of an image, as far as this tool can re-encode it: 1 (grey) or 3 (RGB) components, else 0.
function components(doc, cs) {
  cs = doc.context.lookup(cs);
  if (cs === N('DeviceRGB')) return 3;
  if (cs === N('DeviceGray')) return 1;
  if (cs instanceof PDFArray && cs.size() === 2) {
    const kind = doc.context.lookup(cs.get(0));
    if (kind === N('CalRGB')) return 3;
    if (kind === N('CalGray')) return 1;
    if (kind === N('ICCBased')) {
      const s = doc.context.lookup(cs.get(1));
      const n = s instanceof PDFStream ? s.dict.lookup(N('N')) : null;
      const k = n instanceof PDFNumber ? n.asNumber() : 0;
      return k === 1 || k === 3 ? k : 0;
    }
  }
  return 0;
}

async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function deflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
// decoded data of a content stream (page or form): unfiltered or Flate without a predictor; null for anything else
async function streamBytes(st) {
  if (!(st instanceof PDFRawStream)) return typeof st.getUnencodedContents === 'function' ? st.getUnencodedContents() : null;
  const f = st.dict.lookup(N('Filter')), filter = f ? one(f) : null;
  if (f && !filter) return null;
  if (!filter) return st.contents;
  if (filter !== N('FlateDecode') || st.dict.get(N('DecodeParms'))) return null;
  try { return await inflate(st.contents); } catch (e) { return null; }
}
// PNG row filters (FlateDecode /Predictor 10-15): undo them in place, giving rows without the filter byte
function unpredict(data, rowBytes, bpp, rows) {
  const out = new Uint8Array(rowBytes * rows);
  if (data.length < (rowBytes + 1) * rows) return null;
  for (let y = 0; y < rows; y++) {
    const f = data[y * (rowBytes + 1)], src = y * (rowBytes + 1) + 1, o = y * rowBytes, up = o - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? out[o + x - bpp] : 0, b = y ? out[up + x] : 0, c = y && x >= bpp ? out[up + x - bpp] : 0;
      let v = data[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; } else if (f !== 0) return null;
      out[o + x] = v & 255;
    }
  }
  return out;
}

// What a picture's job needs to read it: { jpeg } (its JPEG bytes, copied out of the file) or { px } (pixels: grey
// plane or RGBA, own buffer). null when this tool does not handle its kind.
async function source(doc, stream, comps) {
  const d = stream.dict, w = d.lookup(N('Width'))?.asNumber?.(), h = d.lookup(N('Height'))?.asNumber?.();
  if (!w || !h) return null;
  const f0 = d.lookup(N('Filter'));
  if (f0 instanceof PDFArray && f0.size() > 1) return null; // a chain of filters: not handled
  const filter = f0 ? one(f0) : null;
  // slice: stream.contents can be a view into the whole file, and a worker message would copy all of it
  if (filter === N('DCTDecode')) return { jpeg: stream.contents.slice() };
  let raw;
  if (!filter) raw = stream.contents;
  else if (filter === N('FlateDecode')) {
    const parms = d.lookup(N('DecodeParms'));
    if (parms instanceof PDFArray && parms.size() !== 1) return null;
    const p = parms instanceof PDFArray ? doc.context.lookup(parms.get(0)) : parms;
    raw = await inflate(stream.contents);
    const pred = p instanceof PDFDict ? p.lookup(N('Predictor'))?.asNumber?.() || 1 : 1;
    if (pred >= 10) {
      const colors = p.lookup(N('Colors'))?.asNumber?.() || 1, bpc = p.lookup(N('BitsPerComponent'))?.asNumber?.() || 8, cols = p.lookup(N('Columns'))?.asNumber?.() || 1;
      if (colors !== comps || bpc !== 8 || cols !== w) return null;
      raw = unpredict(raw, w * comps, comps, h);
      if (!raw) return null;
    } else if (pred !== 1) return null;
  } else return null;
  if (raw.length < w * h * comps) return null;
  if (comps === 1) return { px: raw.slice(0, w * h) };
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += 3) { px[i * 4] = raw[j]; px[i * 4 + 1] = raw[j + 1]; px[i * 4 + 2] = raw[j + 2]; px[i * 4 + 3] = 255; }
  return { px };
}

// A picture left as it was before it is read (src/compress-core.js PictureError): 'pixels' when the PDF's Width x Height,
// or its JPEG's frame header, is over PICTURE_MAX_PIXELS; 'size' when its JPEG's frame header gives another size than
// the PDF (until 2026-12-20 both were said with the sentence of the kinds this tool does not re-encode); null otherwise
function leftBefore(C, img, w, h) {
  if (C.overPixels(w, h)) return 'pixels';
  const f = img.dict.lookup(N('Filter'));
  if (!(img instanceof PDFRawStream) || !f || one(f) !== N('DCTDecode')) return null;
  try { C.jpegCheck(img.contents, w, h); } catch (e) { if (e instanceof C.PictureError) return e.code; throw e; }
  return null;
}
// their sentences: left = { size, pixels } (how many of each), most = PICTURE_MAX_PIXELS
function leftNotes(left, file, total, most) {
  const out = [];
  if (left.size) out.push(fmt(T.cpSizeOdd, { file, n: left.size, total }));
  if (left.pixels) out.push(fmt(T.cpTooLarge, { file, n: left.pixels, total, most: nf(most) }));
  return out;
}

// keys of an image dictionary that describe the old encoding; everything else (SMask, OC, Intent, Interpolate,
// Metadata, StructParent ...) is carried over to the new image unchanged
const ENCODING_KEYS = new Set(['Length', 'Filter', 'DecodeParms', 'Width', 'Height', 'BitsPerComponent', 'ColorSpace', 'Decode', 'DL'].map(N));

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  if (tgt.value.trim() !== '') return toLimit(file, await loadCore(), note); // a size limit: its own path (below)
  const C = await loadCore(), { processPicture, drawnSizes, drawnPpi, placement, VIEW_MAX } = C;
  const key = LEVELS[level.value] ? level.value : DEFAULT_LEVEL, L = LEVELS[key];
  // the chosen setting, then the gentler ones (see the top of this file)
  const chain = Object.keys(LEVELS).slice(Object.keys(LEVELS).indexOf(key)).map((k) => LEVELS[k]);
  // document details (title, author, dates, producer) stay exactly as they are: pdf-lib would otherwise set its own
  const doc = await readPdf(PDFDocument, file, { updateMetadata: false });
  const ctx = doc.context;
  const stem = baseName(file.name);
  const out = await withFile(file, 'pdf', async () => {
    dropUnreachable(PL, doc); // objects nothing points at any more (left by earlier edits) are not saved again
    // before any picture changes: the pages' own drawing sizes, and where each picture is drawn
    const { sizes, pages, walked, unread } = await drawnSizes(PL, doc, streamBytes);
    // pictures: image objects that are not another image's transparency mask (a mask is part of its picture and
    // stays exact, so it is neither re-encoded nor counted)
    const masks = new Set(), signed = { v: false }, all = [];
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      const dict = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
      if (!dict) continue;
      if (dict.lookup(N('FT')) === N('Sig') && dict.get(N('V'))) signed.v = true;
      if (!(o instanceof PDFStream) || dict.lookup(N('Subtype')) !== N('Image')) continue;
      all.push([ref, o]);
      for (const k of ['SMask', 'Mask']) { const m = dict.get(N(k)); if (m instanceof PDFRef) masks.add(m.toString()); }
    }
    const images = all.filter(([ref]) => !masks.has(ref.toString()));
    const floor = Object.fromEntries(Object.entries(L.floor).map(([k, v]) => [k, v + MARGIN[k]]));
    // Pictures whose pages cannot be checked stay as they are: one listed anywhere but in the XObject resources of page
    // content that was read (a pattern, an annotation, a page whose content could not be read ...), or drawn turned
    // by an angle that is not a quarter turn, or on a page with its own unit size.
    const targets = new Set(images.map(([ref]) => ref.toString())), unchecked = new Set();
    const visit = (v, container) => {
      if (v instanceof PDFRef) { const k = v.toString(); if (targets.has(k) && !(container && walked.has(container))) unchecked.add(k); }
      else if (v instanceof PDFDict) { for (const [, x] of v.entries()) visit(x, v); }
      else if (v instanceof PDFArray) { for (const x of v.asArray()) visit(x, null); }
    };
    for (const [, o] of ctx.enumerateIndirectObjects()) visit(o instanceof PDFStream ? o.dict : o, null);
    for (const k of unread) if (targets.has(k)) unchecked.add(k);
    // the views: for each page that shows a picture and each view dpi of the setting, the part of the page with the
    // picture's drawings on it (in screen pixels)
    const dpis = Object.keys(L.view).map(Number);
    const crop = new Map(); // "page dpi" -> pixels SSIM is averaged over (the page without its 5-pixel border)
    const viewsOf = new Map(); // ref -> [{ key, dpi, pages: [page index], sx, sy, sw, sh, draws }]
    const byRef = new Map(), large = new Map(); // large: ref -> page indexes
    pages.forEach((pg, pi) => { for (const d of pg.draws || []) { if (!targets.has(d.ref)) continue; if (!byRef.has(d.ref)) byRef.set(d.ref, []); byRef.get(d.ref).push([pi, d]); } });
    for (const [ref, list] of byRef) {
      if (unchecked.has(ref)) continue;
      const views = new Map();
      for (const dpi of dpis) {
        const perPage = new Map();
        for (const [pi, d] of list) {
          const pg = pages[pi], p = pg.unit === 1 ? placement(d, pg, dpi) : null;
          if (!p) { unchecked.add(ref); break; }
          crop.set(pi + ' ' + dpi, Math.max(0, p.W - 10) * Math.max(0, p.H - 10));
          if (p.x0 >= p.W || p.y0 >= p.H || p.x0 + p.dw <= 0 || p.y0 + p.dh <= 0) continue; // off the page: not seen
          if (!perPage.has(pi)) perPage.set(pi, []);
          perPage.get(pi).push(p);
        }
        if (unchecked.has(ref)) break;
        for (const [pi, ds] of perPage) {
          const W = ds[0].W, H = ds[0].H;
          const sx = Math.max(0, Math.min(...ds.map((p) => p.x0)) - PAD), sy = Math.max(0, Math.min(...ds.map((p) => p.y0)) - PAD);
          const ex = Math.min(W, Math.max(...ds.map((p) => p.x0 + p.dw)) + PAD), ey = Math.min(H, Math.max(...ds.map((p) => p.y0 + p.dh)) + PAD);
          const draws = ds.map(({ W: _w, H: _h, ...p }) => p);
          const v = { dpi, sx, sy, sw: ex - sx, sh: ey - sy, draws };
          const key = JSON.stringify([W, H, v]); // the same picture drawn the same way on many pages: one view
          if (!views.has(key)) views.set(key, { ...v, key, pages: [] });
          views.get(key).pages.push(pi);
        }
      }
      if (unchecked.has(ref)) continue;
      // a picture drawn so large that its views would need too much memory to check: left as it was (see VIEW_MAX)
      const vs = [...views.values()];
      if (vs.reduce((t, v) => t + v.sw * v.sh, 0) > VIEW_MAX) { large.set(ref, [...new Set(vs.flatMap((v) => v.pages))]); continue; }
      viewsOf.set(ref, vs);
    }

    const left = { size: 0, pixels: 0 };
    let done = 0, kindSkipped = 0, qualityKept = 0, viewUnknown = 0, viewLarge = 0, raised = 0, gentler = 0, failed = 0;
    const largePages = new Set();
    // pictures done in this thread go one at a time: each one finishes (and moves the progress line) before the next
    let pageQueue = Promise.resolve();
    const inPage = (f) => { const p = pageQueue.then(f); pageQueue = p.catch(() => {}); return p; };
    const P = await startPool();
    // what each picture is and needs, worked out once
    const info = images.map(([ref, img]) => {
      const d = img.dict, key = ref.toString();
      const comps = components(doc, d.get(N('ColorSpace')));
      const smask = ctx.lookup(d.get(N('SMask')));
      const usable = img instanceof PDFRawStream && comps && d.lookup(N('BitsPerComponent'))?.asNumber?.() === 8
        && !d.lookup(N('ImageMask'))?.asBoolean?.() && !d.get(N('Decode')) && !(d.get(N('Mask')) instanceof PDFArray)
        && !(smask instanceof PDFStream && smask.dict.get(N('Matte')));
      const w = d.lookup(N('Width'))?.asNumber?.(), h = d.lookup(N('Height'))?.asNumber?.();
      // no more pixels per inch than the setting, at the largest size the picture is drawn
      const ppi = usable && w && h ? drawnPpi(sizes.get(key), w, h) : 0;
      // each setting of the chain in turn: its sizes, and its steps, cheapest first by a rough guess of the JPEG size
      // (pixels x QCOST), the softer filter after all others; a size or step an earlier setting already has is not repeated.
      // own: how many steps are the chosen setting's (the later ones are the gentler settings')
      const stages = [], steps = [], seen = new Set(); let own = 0;
      for (const [c, Lc] of chain.entries()) {
        const mine = ppi > Lc.dpi ? stagesOf(Lc).map(([dpi, filter]) => ({ tw: Math.max(1, Math.round(w * dpi / ppi)), th: Math.max(1, Math.round(h * dpi / ppi)), filter })) : [{ tw: w, th: h, filter: 'lanczos' }];
        const idx = mine.map((st) => { const i = stages.findIndex((x) => x.tw === st.tw && x.th === st.th && x.filter === st.filter); if (i >= 0) return i; stages.push(st); return stages.length - 1; });
        const group = (f) => mine.flatMap((st, k) => (st.filter === f ? Lc.q.map((q) => [idx[k], q, st.tw * st.th * QCOST(q)]) : [])).sort((a, b) => a[2] - b[2] || a[0] - b[0]);
        for (const [si, q] of [...group('lanczos'), ...group('triangle')]) if (!seen.has(si + ' ' + q)) { seen.add(si + ' ' + q); steps.push([si, q]); }
        if (c === 0) own = steps.length;
      }
      return { ref, img, key, comps, usable, w, h, stages, steps, own, views: viewsOf.get(key) || [], state: 'todo', r: null, why: usable && w && h ? leftBefore(C, img, w, h) : null };
    });
    // where each page and view dpi stands: the SSIM sums of every picture saved again on it (see compress-core.js)
    const onPage = new Map(); // "page dpi" -> Map(picture index -> { sumS, nS, sumD, nD })
    const at = (pk) => { if (!onPage.has(pk)) onPage.set(pk, new Map()); return onPage.get(pk); };
    const forget = (i) => { for (const m of onPage.values()) m.delete(i); };
    const lossOf = (pk, except) => { let t = 0; for (const [j, m] of onPage.get(pk) || []) if (j !== except) t += m.nS - m.sumS; return t; };
    const pageSsim = (pk) => 1 - lossOf(pk, -1) / (crop.get(pk) || 1);
    // how much SSIM (summed over pixels) a picture may lose on each of its views: the lowest-page floor of the setting,
    // less what the other pictures on those pages lose now; null where the setting has no lowest-page floor
    const budgets = (i) => info[i].views.map((v) => {
      const f = L.view[v.dpi].min;
      if (f == null) return null;
      return Math.max(0, Math.min(...v.pages.map((pi) => { const pk = pi + ' ' + v.dpi; return (1 - f - VIEW_MARGIN) * (crop.get(pk) || 0) - lossOf(pk, i); })));
    });
    const work = async (i, from, slot) => {
      const I = info[i], { img, comps, w, h } = I;
      if (I.why) return { skip: I.why }; // (before its bytes are read)
      const src = I.usable ? await source(doc, img, comps).catch((e) => { console.warn('compress-pdf: image not decoded', e); return null; }) : null;
      if (!src) return { skip: 'kind' };
      const b = budgets(i);
      const jobOf = (s) => ({ ...s, w, h, ch: comps === 3 ? 4 : 1, qs: L.q, floor, maxBytes: img.contents.length, stages: I.stages, steps: I.steps, from,
        views: I.views.map(({ sx, sy, sw, sh, draws }, k) => ({ sx, sy, sw, sh, draws, budget: b[k] })) });
      let r = null, job = jobOf(src);
      // a worker that fails or gives no answer in time: the picture is done again in this thread, once. Its bytes went
      // to the worker (moved, so they are not held twice), so they are read again from the PDF for the retry.
      if (P) {
        r = await P.call(slot, 'picture', job, WORKER_MS + w * h * WORKER_MS_PER_PX * (1 + I.views.length), [(job.jpeg || job.px).buffer]).catch((e) => { console.warn('compress-pdf: worker did not finish a picture, trying it in the page', e); return null; });
        if (!r) { const again = await source(doc, img, comps).catch(() => null); job = again && jobOf(again); }
      }
      if (!r && job) r = await inPage(() => processPicture(job)).catch((e) => { console.warn('compress-pdf: picture not processed', e); return null; });
      return r || { failed: true };
    };
    const settle = (i, r) => {
      const I = info[i];
      forget(i);
      if (r.failed) { I.state = 'failed'; I.r = null; return; } // an error, not a kind of picture this tool leaves alone: counted and said apart
      if (r.skip) { I.state = 'skip'; I.why = r.skip; I.r = null; return; }
      if (r.kept) { I.state = 'kept'; I.r = null; return; }
      I.state = 'saved'; I.r = r;
      I.views.forEach((v, k) => { for (const pi of v.pages) at(pi + ' ' + v.dpi).set(i, r.views[k]); });
    };
    // a few pictures at once (one per worker), with at most BUDGET source pixels in work together so that memory stays
    // bounded (a bigger picture waits until it can run alone); the result does not depend on the order they finish in
    const BUDGET = 36e6;
    let inUse = 0; const wake = [];
    const take = async (n) => { n = Math.min(n, BUDGET); while (inUse + n > BUDGET) await new Promise((r) => wake.push(r)); inUse += n; return n; };
    const give = (n) => { inUse -= n; wake.splice(0).forEach((r) => r()); };
    // one round: the given pictures (index -> first step), each answer settled as it comes
    // progress counts finished pictures (several start at once, so counting starts would jump ahead and then stall)
    const round = async (tasks) => {
      const list = [...tasks]; let started = 0, finished = 0, last = performance.now();
      progress(1, list.length);
      // one picture can take long (drawn very large): after STILL_MS without a finished picture, the status line says
      // so every STILL_MS, with the seconds, so that the tab visibly keeps working
      const still = setInterval(() => { const s = (performance.now() - last) / 1000; if (s * 1000 >= STILL_MS) setStatus(fmt(T.cpStill, { done: finished, n: list.length, s: Math.round(s) })); }, STILL_MS);
      try { await Promise.all(Array.from({ length: P ? P.size : 1 }, async (_, slot) => {
        while (started < list.length) {
          const [i, from] = list[started++];
          // the picture's own pixels and the screen pixels of its views (both held while it is worked on)
          const n = await take((info[i].w || 0) * (info[i].h || 0) + info[i].views.reduce((t, v) => t + v.sw * v.sh, 0));
          try { settle(i, await work(i, from, slot)); } finally { give(n); last = performance.now(); progress(Math.min(++finished + 1, list.length), list.length); }
        }
      })); } finally { clearInterval(still); }
    };
    const first = new Map();
    info.forEach((I, i) => { if (unchecked.has(I.key) && I.usable) I.state = 'unchecked'; else if (large.has(I.key) && I.usable) I.state = 'large'; else first.set(i, 0); });
    await round(first);
    // Then the pages: where a page, or the whole file, misses a floor of the setting, the picture that loses the most
    // there is tried again from its next step; after ROUNDS rounds, the pictures that still lose the most are left as
    // they were until every floor is kept.
    const raise = (i) => { const I = info[i]; const next = I.r.step + 1; if (next < I.steps.length) return next; forget(i); I.state = 'kept'; I.r = null; return -1; };
    const pageKeys = (dpi) => pages.map((_, pi) => pi + ' ' + dpi);
    const worst = (pk) => { let best = -1, bl = -1; for (const [j, m] of onPage.get(pk) || []) { const l = m.nS - m.sumS; if (l > bl) { bl = l; best = j; } } return best; };
    // the file as a whole: mean page SSIM (pages without a changed picture count as the same) and mean SSIM of the
    // detailed parts over the pages that have them in a changed picture (other pages are left out of the mean, which
    // can only make it lower than the scoring's)
    const fileScore = (dpi) => {
      let s = 0, d = 0, nd = 0;
      for (const pk of pageKeys(dpi)) { s += pageSsim(pk); let a = 0, n = 0; for (const m of (onPage.get(pk) || new Map()).values()) { a += m.sumD; n += m.nD; } if (n) { d += a / n; nd++; } }
      return { mean: s / pages.length, detail: nd ? d / nd : 1 };
    };
    // the pictures that would raise a file score the most, most first
    const ranked = (dpi, what) => {
      const c = new Map();
      for (const pk of pageKeys(dpi)) {
        const m = onPage.get(pk); if (!m) continue;
        let n = 0; for (const x of m.values()) n += x.nD;
        for (const [j, x] of m) c.set(j, (c.get(j) || 0) + (what === 'mean' ? (x.nS - x.sumS) / (crop.get(pk) || 1) : n ? (x.nD - x.sumD) / n : 0));
      }
      return [...c].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    };
    const misses = () => {
      const pagesLow = [];
      for (const dpi of dpis) {
        const f = L.view[dpi];
        if (f.min != null) for (const pk of pageKeys(dpi)) if (onPage.get(pk)?.size && pageSsim(pk) < f.min + VIEW_MARGIN) pagesLow.push(pk);
      }
      if (pagesLow.length) return { pages: pagesLow };
      for (const dpi of dpis) {
        const f = L.view[dpi], sc = fileScore(dpi);
        for (const what of ['mean', 'detail']) if (f[what] != null && sc[what] < f[what] + VIEW_MARGIN) return { dpi, what, short: f[what] + VIEW_MARGIN - sc[what] };
      }
      return null;
    };
    // When the pictures saved again cannot make the file 15% smaller even with every uncompressed stream gone, raising
    // them (which only makes them larger) cannot either: they are left as they were, which keeps every floor, and the
    // file is judged by the usual rule below.
    const gainNow = info.reduce((t, I) => t + (I.state === 'saved' ? I.img.contents.length - I.r.jpeg.length : 0), 0);
    let flateMost = 0; for (const [, o] of ctx.enumerateIndirectObjects()) if (o instanceof PDFRawStream && !o.dict.get(N('Filter'))) flateMost += o.contents.length;
    if (misses() && gainNow + flateMost < MIN_GAIN * file.size) for (const [i, I] of info.entries()) if (I.state === 'saved') { forget(i); I.state = 'kept'; I.r = null; }
    for (let k = 0, m = misses(); m; k++, m = misses()) {
      const pick = new Set();
      if (m.pages) for (const pk of m.pages) { const j = worst(pk); if (j >= 0) pick.add(j); }
      else { // enough of the pictures that lose the most to make up the shortfall, if each won back half of its loss
        const r = ranked(m.dpi, m.what), share = m.what === 'mean' ? 1 / pages.length : 1;
        // (at least one picture per worker, so that a round keeps them all busy)
        let got = 0; for (const [j, v] of r) { pick.add(j); got += (v * share) / 2; if (got >= m.short && pick.size >= (P ? P.size : 1)) break; }
      }
      if (!pick.size) break;
      if (k >= ROUNDS) { // no more rounds: the picture that loses the most is left as it was (its pages then lose nothing)
        const [j] = pick; forget(j); info[j].state = 'kept'; info[j].r = null; continue;
      }
      const again = new Map();
      for (const j of pick) { const next = raise(j); if (next >= 0) again.set(j, next); }
      if (again.size) await round(again);
    }
    for (const I of info) {
      if (I.state === 'skip') { if (I.why in left) left[I.why]++; else kindSkipped++; }
      else if (I.state === 'failed') failed++;
      else if (I.state === 'kept') qualityKept++;
      else if (I.state === 'unchecked') viewUnknown++;
      else if (I.state === 'large') { viewLarge++; for (const pi of large.get(I.key)) largePages.add(pi + 1); }
      else if (I.state === 'saved') {
        const r = I.r, d = I.img.dict, nd = ctx.obj({});
        for (const [key, v] of d.entries()) if (!ENCODING_KEYS.has(key)) nd.set(key, v);
        nd.set(N('Width'), PDFNumber.of(r.w)); nd.set(N('Height'), PDFNumber.of(r.h));
        nd.set(N('BitsPerComponent'), PDFNumber.of(8)); nd.set(N('Filter'), N('DCTDecode'));
        // the browser writes 3-component JPEG files; an RGB colour space (with its profile) can stay, grey becomes RGB
        nd.set(N('ColorSpace'), I.comps === 3 ? d.get(N('ColorSpace')) : N('DeviceRGB'));
        ctx.assign(I.ref, PDFRawStream.of(nd, r.jpeg));
        done++; if (r.step >= I.own) gentler++; else if (r.step) raised++;
      }
    }
    // other streams stored without compression (page contents, fonts, images of a kind not re-encoded above) are
    // compressed losslessly when that helps; XMP metadata stays readable as text, as the PDF standard recommends
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      if (!(o instanceof PDFRawStream) || o.dict.get(N('Filter')) || o.dict.get(N('DecodeParms')) || o.contents.length < 64) continue;
      if (o.dict.lookup(N('Type')) === N('Metadata')) continue;
      const z = await deflate(o.contents);
      if (z.length >= o.contents.length) continue;
      const nd = ctx.obj({});
      for (const [key, v] of o.dict.entries()) if (key !== N('Length')) nd.set(key, v);
      nd.set(N('Filter'), N('FlateDecode'));
      ctx.assign(ref, PDFRawStream.of(nd, z));
    }
    if (kindSkipped) note(fmt(T.cpKindSkipped, { file: file.name, n: kindSkipped, total: images.length }));
    for (const t of leftNotes(left, file.name, images.length, C.PICTURE_MAX_PIXELS)) note(t);
    if (failed) note(fmt(T.cpFailed, { file: file.name, n: failed, total: images.length }));
    if (viewUnknown) note(fmt(T.cpViewUnknown, { file: file.name, n: viewUnknown, total: images.length }));
    if (viewLarge) {
      const ps = [...largePages].sort((a, b) => a - b), list = ps.slice(0, 5).join(', ') + (ps.length > 5 ? ' …' : '');
      note(fmt(images.length === 1 ? T.cpViewLargeOnly : viewLarge === 1 ? T.cpViewLargeOne : T.cpViewLarge, { file: file.name, n: viewLarge, total: images.length, pages: fmt(ps.length > 1 ? T.cpOnPages : T.cpOnPage, { list }) }));
    }
    return { bytes: await doc.save({ useObjectStreams: true }), done, total: images.length, qualityKept, raised, gentler, signed: signed.v };
  });
  const name = `${stem}-compressed.pdf`;
  let blob = new Blob([out.bytes], { type: 'application/pdf' });
  // Never a bigger file, and not a re-saved file for a small gain: below MIN_GAIN the original comes back unchanged
  // (a re-saved file has re-encoded pictures and loses a digital signature, which a few percent do not justify).
  // 15% is also the smallest saving our measurement plan, written before the tool was tuned, counts as "made smaller".
  if (blob.size > file.size * (1 - MIN_GAIN)) {
    const smaller = blob.size < file.size, pctWas = Math.round((1 - blob.size / file.size) * 1000) / 10;
    note(fmt(smaller ? T.cpSmallGain : out.total ? T.cpKeptOriginal : T.cpKeptOriginalNoImages, { file: file.name, pct: pctWas, min: MIN_GAIN * 100 }));
    // why: pictures that no setting from the chosen one to Better quality could save without losing too much detail
    if (out.qualityKept) note(fmt(out.total === 1 ? T.cpKeptWhyOnly : T.cpKeptWhy, { file: file.name, n: out.qualityKept, total: out.total }));
    blob = file; out.done = 0; out.qualityKept = 0; out.raised = 0; out.gentler = 0; // nothing in the returned file was saved again
  } else if (out.signed) note(fmt(T.cpSigned, { file: file.name })); // only a re-saved file loses its signature
  // the original given back keeps its own name (a "-compressed" name would say it was compressed) and the status
  // line starts with "Not changed"
  const same = blob === file;
  addDownload(blob, same ? file.name : name, `${T.before} ${humanSize(file.size)} → ${T.after}`);
  const pct = Math.round((1 - blob.size / file.size) * 1000) / 10;
  document.getElementById('output').append(el('p', { class: 'hint', id: 'cp-summary' }, fmt(T.cpSummary, { file: file.name, before: humanSize(file.size), after: humanSize(blob.size), pct, done: out.done, total: out.total })
    + (out.raised ? ' ' + fmt(T.cpRaised, { n: out.raised }) : '') + (out.gentler ? ' ' + fmt(T.cpGentler, { n: out.gentler }) : '') + (out.qualityKept ? ' ' + fmt(T.cpQualityKept, { n: out.qualityKept }) : '')));
  return { notChanged: same };
}));

// ---------- size limit ----------
// With a limit typed in, the pictures are saved at one step of LIMIT_STEPS (src/compress-core.js: a resolution and a
// JPEG quality, from 300 dpi, JPEG 95 down to 30 dpi, JPEG 25), the same step for every picture, and the step is
// searched by halving the list: the highest step whose file is within the limit is kept, then what lies between it and the step above (betweenSteps). There is no quality floor on
// this path (the limit decides), so a note says so when the step is below the Smaller file setting's first try
// (LEVELS.smaller: 120 dpi, JPEG 55), the lowest the settings go and whose page floor was measured
// (research/compress-pdf). A picture is replaced only where its new JPEG is smaller than what the file holds now.
// Only picture streams change (and streams stored without compression are compressed losslessly, as without a
// limit), so text, fonts, drawings and links stay as they were.
// Sizes during the search are estimates: the file saved with its pictures as they are, less those pictures' bytes,
// plus their new bytes (pdf-lib writes a stream's bytes as they are, so the sum follows the saved size); the step that
// would be returned is saved for real and its bytes compared with the limit, so "within the limit" is always the file
// you get. Without any of the pictures it can save again the file would still be about FLOOR bytes: when that is
// over the limit, no step can fit, so the tool does not search and gives the original back with that reason.
const LOSS_DPI = LEVELS.smaller.start, LOSS_Q = LEVELS.smaller.q[0];
const STREAM_SLACK = 64; // bytes a replaced picture's dictionary may add (new Width, Height, Filter, ColorSpace)
const nf = (n) => n.toLocaleString('en-US');
function bar(i, n) { // the progress bar only (the status line says which step is being tried)
  const box = document.getElementById('progress');
  if (!box || n < 1) return;
  box.hidden = false; box.querySelector('progress').value = i / n; box.querySelector('span').textContent = `${i}/${n}`;
}
async function toLimit(file, C, note) {
  const { parseLimit, searchSteps, betweenSteps, encodePicture, drawnSizes, drawnPpi, LIMIT_STEPS, LIMIT_TRIES } = C;
  const lim = parseLimit(tgt.value, unitSel.value);
  if (!lim || !lim.bytes) throw new UserError(fmt(T.cpErrTarget, { file: file.name }));
  const limit = lim.bytes, limitText = `${tgt.value.trim().replace(/\s*(kb|mb)$/i, '')} ${lim.unit}`, limitFull = fmt(T.cpLimitBytes, { limit: limitText, bytes: nf(limit) });
  const name = `${baseName(file.name)}-compressed.pdf`;
  // read first, with the same sentences as without a limit: an empty, damaged, encrypted or non-PDF file is refused
  // even when it is small enough (it would otherwise come back as "already within your limit")
  const doc = await readPdf(PDFDocument, file, { updateMetadata: false });
  if (file.size <= limit) { // already within: unchanged, as Compress Image does with a target
    note(fmt(T.cpLimitAlready, { file: file.name, size: humanSize(file.size), bytes: nf(file.size), limit: limitFull }));
    addDownload(file, file.name, `${T.before} ${humanSize(file.size)} → ${T.after}`);
    document.getElementById('output').append(el('p', { class: 'hint', id: 'cp-summary' }, fmt(T.cpLimitSummaryAlready, { file: file.name, size: humanSize(file.size), bytes: nf(file.size), limit: limitFull })));
    return { notChanged: true };
  }
  const ctx = doc.context;
  const out = await withFile(file, 'pdf', async () => {
    dropUnreachable(PL, doc);
    const { sizes } = await drawnSizes(PL, doc, streamBytes);
    // lossless first (as the run without a limit ends): streams stored without compression
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      if (!(o instanceof PDFRawStream) || o.dict.get(N('Filter')) || o.dict.get(N('DecodeParms')) || o.contents.length < 64) continue;
      if (o.dict.lookup(N('Type')) === N('Metadata')) continue;
      const z = await deflate(o.contents);
      if (z.length >= o.contents.length) continue;
      const nd = ctx.obj({});
      for (const [key, v] of o.dict.entries()) if (key !== N('Length')) nd.set(key, v);
      nd.set(N('Filter'), N('FlateDecode'));
      ctx.assign(ref, PDFRawStream.of(nd, z));
    }
    const masks = new Set(), all = []; let signed = false;
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      const dict = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
      if (!dict) continue;
      if (dict.lookup(N('FT')) === N('Sig') && dict.get(N('V'))) signed = true;
      if (!(o instanceof PDFStream) || dict.lookup(N('Subtype')) !== N('Image')) continue;
      all.push([ref, o]);
      for (const k of ['SMask', 'Mask']) { const m = dict.get(N(k)); if (m instanceof PDFRef) masks.add(m.toString()); }
    }
    const images = all.filter(([ref]) => !masks.has(ref.toString()));
    const pics = [], left = { size: 0, pixels: 0 };
    let kindSkipped = 0;
    for (const [ref, img] of images) {
      const d = img.dict, comps = components(doc, d.get(N('ColorSpace'))), smask = ctx.lookup(d.get(N('SMask')));
      const usable = img instanceof PDFRawStream && comps && d.lookup(N('BitsPerComponent'))?.asNumber?.() === 8
        && !d.lookup(N('ImageMask'))?.asBoolean?.() && !d.get(N('Decode')) && !(d.get(N('Mask')) instanceof PDFArray)
        && !(smask instanceof PDFStream && smask.dict.get(N('Matte')));
      const w = d.lookup(N('Width'))?.asNumber?.(), h = d.lookup(N('Height'))?.asNumber?.();
      if (!usable || !w || !h) { kindSkipped++; continue; }
      const why = leftBefore(C, img, w, h);
      if (why) { left[why]++; continue; }
      pics.push({ ref, img, comps, w, h, ppi: drawnPpi(sizes.get(ref.toString()), w, h), cur: img.contents.length });
    }
    const asIsBytes = await doc.save({ useObjectStreams: true }), asIs = asIsBytes.length;
    const base = asIs - pics.reduce((t, p) => t + p.cur, 0); // the file without the pictures' bytes
    if (asIs <= limit) return { bytes: asIsBytes, done: 0, total: images.length, kindSkipped, left, signed, step: null, base, fit: true };
    // over the limit even without these pictures: crushing them to the lowest step would give a file that is still over
    // and of no use, so the original comes back unchanged and the reason is said
    if (base > limit) return { floorOver: true, base, total: images.length, kindSkipped, left, done: 0 };
    const P = await startPool();
    let pageQueue = Promise.resolve();
    const inPage = (f) => { const p = pageQueue.then(f); pageQueue = p.catch(() => {}); return p; };
    const BUDGET = 36e6; let inUse = 0; const wake = [];
    const take = async (n) => { n = Math.min(n, BUDGET); while (inUse + n > BUDGET) await new Promise((r) => wake.push(r)); inUse += n; return n; };
    const give = (n) => { inUse -= n; wake.splice(0).forEach((r) => r()); };
    const failed = new Set(), decoded = new Set();
    const one = async (p, dpi, q, slot) => {
      const tw = p.ppi > dpi ? Math.max(1, Math.round(p.w * dpi / p.ppi)) : p.w, th = p.ppi > dpi ? Math.max(1, Math.round(p.h * dpi / p.ppi)) : p.h;
      const src = await source(doc, p.img, p.comps).catch(() => null);
      if (!src) return null;
      const job = { ...src, w: p.w, h: p.h, ch: p.comps === 3 ? 4 : 1, tw, th, q };
      let r = null;
      if (P) r = await P.call(slot, 'encode', job, WORKER_MS + p.w * p.h * WORKER_MS_PER_PX, [(job.jpeg || job.px).buffer]).catch((e) => { console.warn('compress-pdf: worker did not finish a picture, trying it in the page', e); return null; });
      if (!r) { const again = P ? await source(doc, p.img, p.comps).catch(() => null) : { ...src }; if (again) r = await inPage(() => encodePicture({ ...again, w: p.w, h: p.h, ch: job.ch, tw, th, q })).catch((e) => { console.warn('compress-pdf: picture not encoded', e); return null; }); }
      return r && r.jpeg ? r : null;
    };
    // the pictures at step k: index -> { jpeg, w, h } where smaller than now (others stay). steps: LIMIT_STEPS, then
    // the steps tried in between (betweenSteps), so that every step tried has its own index
    const steps = [...LIMIT_STEPS], made = new Map(); let shown = 0;
    const measure = async (k) => {
      const [dpi, q] = steps[k], res = new Map(); let started = 0, finished = 0, last = performance.now();
      shown++;
      const say = () => setStatus(fmt(T.cpLimitTrying, { dpi, q, k: shown, max: LIMIT_TRIES, done: finished, n: pics.length }));
      say(); bar(0, pics.length);
      const still = setInterval(() => { const s = (performance.now() - last) / 1000; if (s * 1000 >= STILL_MS) setStatus(fmt(T.cpStill, { done: finished, n: pics.length, s: Math.round(s) })); }, STILL_MS);
      try { await Promise.all(Array.from({ length: P ? P.size : 1 }, async (_, slot) => {
        while (started < pics.length) {
          const i = started++, p = pics[i];
          const n = await take(p.w * p.h);
          try {
            const r = await one(p, dpi, q, slot);
            if (!r) failed.add(i); else { decoded.add(i); if (r.jpeg.length < p.cur) res.set(i, r); }
          } finally { give(n); last = performance.now(); bar(++finished, pics.length); if (finished % Math.max(1, Math.ceil(pics.length / 10)) === 0) say(); }
        }
      })); } finally { clearInterval(still); }
      const est = base + pics.reduce((t, p, i) => t + (res.has(i) ? res.get(i).jpeg.length + STREAM_SLACK : p.cur), 0);
      made.set(k, res); estOf.set(k, est);
      if (smallestKept < 0 || est < estOf.get(smallestKept)) smallestKept = k;
      for (const key of [...made.keys()]) if (key !== k && key !== best && key !== smallestKept) made.delete(key); // memory: this step, the best fit and the smallest so far
      return est;
    };
    // put step k's pictures into the file (and the others back as they were), then save
    const apply = (k) => {
      const res = made.get(k);
      pics.forEach((p, i) => {
        const r = res.get(i);
        if (!r) { ctx.assign(p.ref, p.img); return; }
        const d = p.img.dict, nd = ctx.obj({});
        for (const [key, v] of d.entries()) if (!ENCODING_KEYS.has(key)) nd.set(key, v);
        nd.set(N('Width'), PDFNumber.of(r.w)); nd.set(N('Height'), PDFNumber.of(r.h));
        nd.set(N('BitsPerComponent'), PDFNumber.of(8)); nd.set(N('Filter'), N('DCTDecode'));
        nd.set(N('ColorSpace'), p.comps === 3 ? d.get(N('ColorSpace')) : N('DeviceRGB'));
        ctx.assign(p.ref, PDFRawStream.of(nd, r.jpeg));
      });
    };
    let best = -1, smallestKept = -1, saved = null; const estOf = new Map();
    const confirm = async (k) => { apply(k); const b = await doc.save({ useObjectStreams: true }); if (b.length <= limit) { best = k; saved = b; } return b.length; };
    const found = await searchSteps({ n: LIMIT_STEPS.length, limit, measure, confirm });
    let tries = found.tries;
    // a step that fits right below one that does not: what lies between them, while tries are left
    if (found.fit > 0) {
      for (const st of betweenSteps(LIMIT_STEPS, found.fit)) {
        if (tries >= LIMIT_TRIES) break;
        steps.push(st); const j = steps.length - 1; tries++;
        if (await measure(j) <= limit && await confirm(j) <= limit) break;
      }
    }
    const k = best >= 0 ? best : smallestKept; let bytes;
    if (best >= 0 && saved) bytes = saved;
    else { apply(k); bytes = await doc.save({ useObjectStreams: true }); }
    const [dpi, q] = steps[k];
    return { bytes, done: made.get(k).size, total: images.length, kindSkipped, left, failed: [...failed].filter((i) => !decoded.has(i)).length, signed, step: { dpi, q }, tries, base, fit: bytes.length <= limit };
  });
  if (out.floorOver) {
    if (out.kindSkipped) note(fmt(T.cpKindSkipped, { file: file.name, n: out.kindSkipped, total: out.total }));
    for (const t of leftNotes(out.left, file.name, out.total, C.PICTURE_MAX_PIXELS)) note(t);
    note(fmt(T.cpLimitFloor, { file: file.name, floor: humanSize(out.base), fbytes: nf(out.base), limit: limitFull }));
    addDownload(file, file.name, `${T.before} ${humanSize(file.size)} → ${T.after}`);
    document.getElementById('output').append(el('p', { class: 'hint', id: 'cp-summary' }, fmt(T.cpLimitSummaryOver, { file: file.name, before: humanSize(file.size), after: humanSize(file.size), bytes: nf(file.size), pct: 0, done: 0, total: out.total, limit: limitFull })));
    return { notChanged: true };
  }
  let blob = new Blob([out.bytes], { type: 'application/pdf' });
  if (out.kindSkipped) note(fmt(T.cpKindSkipped, { file: file.name, n: out.kindSkipped, total: out.total }));
  for (const t of leftNotes(out.left, file.name, out.total, C.PICTURE_MAX_PIXELS)) note(t);
  if (out.failed) note(fmt(T.cpFailed, { file: file.name, n: out.failed, total: out.total }));
  const st = out.step;
  if (blob.size <= limit) {
    if (st && out.done && (st.dpi < LOSS_DPI || st.q < LOSS_Q)) note(fmt(T.cpLimitLossy, { file: file.name, limit: limitFull, dpi: st.dpi, q: st.q, sdpi: LOSS_DPI, sq: LOSS_Q }));
    if (out.done && out.signed) note(fmt(T.cpSigned, { file: file.name }));
  } else {
    // not within the limit: never said to be; the smallest result and why
    if (blob.size >= file.size) { note(fmt(T.cpLimitMissedKept, { file: file.name, limit: limitFull, size: humanSize(file.size) })); blob = file; out.done = 0; }
    else {
      note(fmt(T.cpLimitMissed, { file: file.name, limit: limitFull, size: humanSize(blob.size), bytes: nf(blob.size), how: out.done ? fmt(T.cpLimitHow, { dpi: st.dpi, q: st.q }) : '' }));
      note(fmt(T.cpLimitMissedWhy, { floor: humanSize(out.base), fbytes: nf(out.base), pics: humanSize(Math.max(0, blob.size - out.base)) }));
      if (st && out.done && (st.dpi < LOSS_DPI || st.q < LOSS_Q)) note(fmt(T.cpLimitLossyOver, { file: file.name, dpi: st.dpi, q: st.q, sdpi: LOSS_DPI, sq: LOSS_Q }));
      if (out.signed && out.done) note(fmt(T.cpSigned, { file: file.name }));
    }
  }
  const fits = blob.size <= limit, same = blob === file;
  addDownload(blob, same ? file.name : name, `${T.before} ${humanSize(file.size)} → ${T.after}`);
  const pct = Math.round((1 - blob.size / file.size) * 1000) / 10;
  document.getElementById('output').append(el('p', { class: 'hint', id: 'cp-summary' }, fmt(fits ? T.cpLimitSummary : T.cpLimitSummaryOver, { file: file.name, before: humanSize(file.size), after: humanSize(blob.size), bytes: nf(blob.size), pct, done: out.done, total: out.total, limit: limitFull })
    + (st && out.done ? ' ' + fmt(T.cpLimitStep, { dpi: st.dpi, q: st.q, tries: out.tries }) : '')));
  return { notChanged: same };
}
