// What a tool gives back, shown next to its download links before anyone opens the files (2026-12-01;
// the expected result comes first): pictures as pictures, PDFs as pictures of their pages, sound to play.
// Everything is drawn from the result itself (the Blob the link saves), on this device; nothing is sent anywhere.
//
// Tool pages load this module when a file is chosen (not with the page, so the first load does not grow) and only while
// online or once it is here: offline before that, the results come without a preview, as before.
//
// How it stays light and still:
// - each box is put on the page in the same frame as the links (inside the tool's run), with every picture frame at its
//   final size, so nothing moves when the pictures arrive later (layout shift 0);
// - pictures are drawn only near the screen and given back far from it (reorder.js lazyDraw), at most STEP at first;
//   "Show more" adds STEP at a time;
// - a picture is opened as an <img> (its size, with the EXIF orientation applied, is known without decoding every pixel),
//   drawn once into a canvas the size of its frame with drawImage, and let go;
//   only the small copy stays. PDFs are opened by byte ranges (pdf-preview.js openByRanges), so a large result is not
//   read whole for a few small pages, and without font data from the network (no request while drawing);
// - a box taken off the page (a new run clears the results) closes its PDF documents and stops and lets go of its sound.
// Words from files (names) go in as text only.
import { T, el, fmt, humanSize } from './common.js';
import { loadPdfjs, unloadPdfjs, pdfjsLoaded, openByRanges, drawPage } from './pdf-preview.js';
import { lazyDraw, dragFiles } from './reorder.js';
// split-pdf.js and watermark-pdf.js draw their own page pictures with the same engine and the same lazy drawing;
// Images to PDF's list is dragged as Merge PDF's is
export { loadPdfjs, pdfjsLoaded, openByRanges, drawPage, lazyDraw, dragFiles };

export const STEP = 12; // cells shown at first and added by each "Show more"
const ratio = () => Math.min(2, window.devicePixelRatio || 1);

// ---------- boxes leaving the page ----------
const live = new Map(); // box -> clean-up function
let watching = false;
function onGone(box, fn) {
  live.set(box, fn);
  if (watching) return;
  watching = true;
  new MutationObserver(() => { for (const [b, f] of live) if (!b.isConnected) { live.delete(b); try { f(); } catch (e) { console.warn(e); } } })
    .observe(document.getElementById('output'), { childList: true });
}

// Puts a box under the first result line (the ZIP of all, or the only file), so the picture sits next to the link
// that saves it; the single links of a batch follow under it.
export function place(box) {
  const out = document.getElementById('output');
  const first = out.querySelector(':scope > .dl-row');
  if (first) first.after(box); else out.append(box);
  return box;
}

// ---------- drawing ----------
// Draws a picture (an <img> of w x h, orientation applied) into `frame` (fit inside its box, never enlarged; s: the scale,
// when two pictures share one), as a new canvas at the screen's pixel ratio (at most 2). The frame keeps its size; the
// canvas is centred in it by style.css. drawImage straight from the <img>, not createImageBitmap(..., { resizeWidth }):
// Chromium 128 resizes a bitmap before turning it by its EXIF orientation, so a photo turned by 90 degrees (orientation
// 5 to 8) came out squeezed with the lower third left transparent (review 2026-12-01). For a 50 MP JPEG this way also
// needs less memory: +90 MB at the peak against +240 to 310 MB through a full ImageBitmap (Chromium 128, 2026-12-01).
function paint(frame, img, w, h, fw = frame.clientWidth || 1, fh = frame.clientHeight || 1, s = Math.min(1, fw / w, fh / h)) {
  const r = ratio();
  const cw = Math.max(1, Math.round(w * s * r)), ch = Math.max(1, Math.round(h * s * r));
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch;
  c.style.width = `${cw / r}px`; c.style.height = `${ch / r}px`;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, cw, ch);
  c.setAttribute('aria-hidden', 'true');
  frame.replaceChildren(c);
  return c;
}
function free(frame) { for (const c of frame.querySelectorAll('canvas')) { c.width = 0; c.height = 0; c.remove(); } }
// A picture as browsers show it (EXIF orientation applied): { img, w, h, done() }; done() lets go of it.
function open1(blob) {
  const url = URL.createObjectURL(blob), img = new Image();
  const done = () => { img.onload = img.onerror = null; img.removeAttribute('src'); URL.revokeObjectURL(url); };
  return new Promise((ok, no) => {
    img.onload = () => ok({ img, w: img.naturalWidth, h: img.naturalHeight, done });
    img.onerror = () => { done(); no(new Error('image decode failed')); };
    img.src = url;
  });
}
const px = (w, h) => fmt(T.rpPx, { w: w.toLocaleString('en-US'), h: h.toLocaleString('en-US') });
function failed(frame, text) { free(frame); frame.classList.add('none'); frame.replaceChildren(el('span', { class: 'rp-why' }, text)); }

// ---------- a list of cells with "Show more" ----------
// kind: what data-result-preview says (image | pages | audio | cards); items; make(item, i) -> { li, draw(alive), release() }
function grid(kind, items, make, { one = false, head: headText } = {}) {
  const box = el('div', { class: 'rp' + (one ? ' rp-one' : ''), 'data-result-preview': kind, role: 'group', 'aria-label': T.rpTitle });
  const head = el('p', { class: 'rp-head' });
  const list = el('ul', { class: 'rp-grid' });
  const more = el('button', { type: 'button', class: 'btn small rp-more', hidden: '' });
  box.append(head, list, more);
  box.dataset.count = String(items.length);
  const lazy = lazyDraw({ draw: (it, alive) => it.draw(alive), release: (it) => { it.drawn = false; it.release(); }, need: (it) => !it.drawn, order: (a, b) => a.i - b.i });
  const cells = [];
  let shown = 0;
  const say = () => { head.textContent = headText ? headText(shown) : items.length > 1 && shown < items.length ? fmt(T.rpSome, { k: shown, n: items.length }) : T.rpTitle; };
  const add = () => {
    const end = Math.min(items.length, shown + STEP);
    for (; shown < end; shown++) {
      const it = make(items[shown], shown);
      it.i = shown; it.drawn = false;
      const draw = it.draw;
      it.draw = async (alive) => { it.drawn = true; try { await draw(alive); } catch (e) { console.warn(e); } };
      cells.push(it); list.append(it.li); lazy.observe(it.li, it);
    }
    say();
    more.hidden = shown >= items.length;
    if (!more.hidden) more.textContent = fmt(T.rpMore, { k: Math.min(STEP, items.length - shown) });
  };
  more.addEventListener('click', add);
  add();
  box.refresh = say;
  onGone(box, () => { lazy.reset(); for (const it of cells) { it.release(); if (it.close) it.close(); } });
  return { box, cells, lazy };
}

const cell = (cls, label) => {
  const frame = el('div', { class: 'rp-frame', role: 'img', 'aria-label': label });
  return { frame, li: el('li', { class: cls }, frame) };
};

// ---------- pictures ----------
// items: [{ blob, name }]. Each cell names its file and says the size read from the decoded result (data-w, data-h).
// A tool that makes its results one by one (PDF to Images) puts the box up before the first one, with { name, ready }
// items (ready: a Promise of the Blob): the links it adds while it works then come below the box instead of being
// pushed down by it at the end (a layout shift of 0.09 at 1280 px when the box came last, 2026-12-01).
export function images(items) {
  return place(grid('image', items, (item) => {
    const { frame, li } = cell('rp-cell', fmt(T.rpOf, { file: item.name }));
    const dims = el('span', {}), bytes = el('span', {}, item.blob ? humanSize(item.blob.size) : ''), meta = el('span', { class: 'rp-meta' }, dims, el('br'), bytes);
    li.append(el('span', { class: 'rp-name' }, item.name), meta);
    li.dataset.name = item.name;
    return {
      li,
      async draw(alive) {
        const blob = item.blob || await item.ready;
        if (!alive()) return;
        li.dataset.bytes = String(blob.size); bytes.textContent = humanSize(blob.size);
        let p;
        try { p = await open1(blob); } catch (e) { failed(frame, T.mgNoPreview); throw e; }
        try {
          li.dataset.w = String(p.w); li.dataset.h = String(p.h);
          dims.textContent = px(p.w, p.h);
          if (alive()) paint(frame, p.img, p.w, p.h);
        } finally { p.done(); }
      },
      release() { free(frame); },
    };
  }, { one: items.length === 1 }).box);
}

// Before and after, side by side, at the same scale: pairs [{ before: File, after: Blob, name }]. Each half says its
// size in pixels and bytes; the after half carries data-w, data-h and data-bytes of the result.
export function compare(pairs) {
  const g = grid('image', pairs, (p) => {
    const half = (label, blob, name) => {
      const frame = el('div', { class: 'rp-frame', role: 'img', 'aria-label': fmt(T.rpOf, { file: `${label}: ${name}` }) });
      const dims = el('span', {}), meta = el('span', { class: 'rp-meta' }, dims, el('br'), humanSize(blob.size));
      const fig = el('div', { class: 'rp-half' }, el('span', { class: 'rp-side' }, label), frame, meta);
      return { frame, dims, fig, blob };
    };
    const a = half(T.before, p.before, p.before.name), b = half(T.after, p.after, p.name);
    const li = el('li', { class: 'rp-pair' }, el('span', { class: 'rp-name' }, p.name), el('div', { class: 'rp-halves' }, a.fig, b.fig));
    li.dataset.name = p.name; li.dataset.bytes = String(p.after.size);
    return {
      li,
      async draw(alive) {
        // both opened first, then drawn at one scale (the larger picture fills its frame), so the two can be compared
        const ps = [];
        try {
          for (const h of [a, b]) { try { ps.push(await open1(h.blob)); } catch (e) { failed(h.frame, T.mgNoPreview); ps.push(null); } }
          if (ps[1]) { li.dataset.w = String(ps[1].w); li.dataset.h = String(ps[1].h); }
          [a, b].forEach((h, k) => { if (ps[k]) h.dims.textContent = px(ps[k].w, ps[k].h); });
          const ok = ps.filter(Boolean), W = Math.max(...ok.map((x) => x.w)), H = Math.max(...ok.map((x) => x.h));
          for (const [k, h] of [a, b].entries()) {
            const p = ps[k]; if (!p || !alive()) continue;
            // the smaller one (a result with fewer pixels) is drawn smaller by the same factor
            const fw = h.frame.clientWidth || 1, fh = h.frame.clientHeight || 1;
            paint(h.frame, p.img, p.w, p.h, fw, fh, Math.min(1, fw / W, fh / H));
          }
        } finally { for (const x of ps) if (x) x.done(); }
      },
      release() { free(a.frame); free(b.frame); },
    };
  }, { one: pairs.length === 1 });
  g.box.classList.add('rp-pairs');
  return place(g.box);
}

// ---------- PDFs ----------
// The engine: loaded when the first page is drawn. Offline before it was ever loaded, no request is tried.
async function engine() {
  if (!pdfjsLoaded() && navigator.onLine === false) throw Object.assign(new Error('offline'), { why: T.mgOffline });
  try { return await loadPdfjs(); } catch (e) { throw Object.assign(e, { why: T.mgNoEngine }); }
}
const OPEN_MS = 20000;
async function open(blob) {
  const { pdfjs, worker } = await engine();
  const task = openByRanges(pdfjs, worker, blob, false);
  let timer;
  try {
    const doc = await Promise.race([task.promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not opened within ${OPEN_MS / 1000} s`)), OPEN_MS); })]);
    return { doc, task };
  } catch (e) { task.destroy().catch(() => {}); throw e; } finally { clearTimeout(timer); }
}
// draws page `index` (0-based) of an open document to fit `frame`
async function drawInto(frame, doc, index) {
  const page = await doc.getPage(index + 1);
  const vp = page.getViewport({ scale: 1 });
  const size = Math.max(1, Math.min(frame.clientWidth / vp.width, frame.clientHeight / vp.height) * Math.max(vp.width, vp.height));
  const c = await drawPage(page, size);
  c.setAttribute('aria-hidden', 'true');
  free(frame); frame.replaceChildren(c);
  return c;
}

// One PDF: its first pages, `n` the page count the tool made (cells are laid out before the file is opened). data-pages
// on the box is the page count PDF.js reads from the result.
// The document is closed again once no page has been drawn for IDLE ms (the next one drawn opens it again): open, PDF.js
// keeps what it decoded, and a PDF of 40 photos of 50 megapixels held the browser at 1.9 GB after the run instead of
// 0.5 GB (2026-12-01, improve/data/2026-12-01-result-preview/mem-images-to-pdf.csv). unload: also end the PDF.js worker
// then, which gives the rest back (pdf-preview.js unloadPdfjs, as Merge PDF does); only for a page where nothing else
// uses the engine at that time (Images to PDF).
const IDLE = 1500;
export function pdf(blob, name, n, { unload = false } = {}) {
  let opened = null, busy = 0, timer = 0;
  const close = () => { const o = opened; opened = null; if (o) o.then((x) => x.task.destroy(), () => {}).then(() => (unload && !opened && !busy ? unloadPdfjs() : null)) /* not if a page began to draw meanwhile */.catch(() => {}); };
  const idle = () => { clearTimeout(timer); timer = setTimeout(() => { if (!busy) close(); }, IDLE); };
  const doc = () => (opened ||= open(blob).then((o) => { box.dataset.pages = String(o.doc.numPages); return o; }));
  const items = [...Array(Math.max(1, n)).keys()];
  const g = grid('pages', items, (i) => {
    const { frame, li } = cell('rp-cell rp-page', fmt(T.rpPageOf, { page: i + 1, n }));
    li.append(el('span', { class: 'rp-meta' }, fmt(T.rpPageOf, { page: i + 1, n })));
    return {
      li,
      async draw(alive) {
        busy++;
        try {
          let o;
          try { o = await doc(); } catch (e) { failed(frame, e.why || T.mgNoPreview); throw e; }
          if (!alive() || i >= o.doc.numPages) return;
          try { await drawInto(frame, o.doc, i); } catch (e) { failed(frame, T.mgNoPreview); throw e; }
        } finally { busy--; idle(); }
      },
      release() { free(frame); },
    };
  }, { one: n === 1, head: (k) => (n > 1 ? `${fmt(T.rpTitle)}: ${name}, ${fmt(T.mgPages, { n })}${k < n ? ' ' + fmt(T.rpFirst, { k }) : ''}` : `${T.rpTitle}: ${name}`) });
  const box = g.box;
  box.dataset.name = name;
  onGone(box, () => { clearTimeout(timer); g.lazy.reset(); for (const it of g.cells) it.release(); close(); });
  return place(box);
}

// Several PDFs (Split PDF's parts): the first page of each, its name and its page count read from the file (data-pages).
// Each file is opened, drawn and closed again. size(item): the size text of a card when the page writes it in its own
// unit (Split PDF by size: the unit of the typed limit, 1,000s); without it, humanSize as on every other page.
export function pdfFiles(items, { size = null } = {}) {
  return place(grid('pages', items, (item) => {
    const { frame, li } = cell('rp-cell rp-page', fmt(T.rpOf, { file: item.name }));
    const count = el('span', {}), meta = el('span', { class: 'rp-meta' }, count, el('br'), size ? size(item) : humanSize(item.blob.size));
    li.append(el('span', { class: 'rp-name' }, item.name), meta);
    li.dataset.name = item.name;
    return {
      li,
      async draw(alive) {
        let o;
        try { o = await open(item.blob); } catch (e) { failed(frame, e.why || T.mgNoPreview); throw e; }
        try {
          const n = o.doc.numPages;
          li.dataset.pages = String(n);
          count.textContent = fmt(n === 1 ? T.mgPagesOne : T.mgPages, { n });
          if (alive()) await drawInto(frame, o.doc, 0);
        } catch (e) { failed(frame, T.mgNoPreview); throw e; } finally { await o.task.destroy().catch(() => {}); }
      },
      release() { free(frame); },
    };
  }, { one: items.length === 1 }).box);
}

// ---------- sound ----------
// A Play button for a WAV (or any sound the browser decodes). Written when the site's Content-Security-Policy let media
// load from this site only, not from blob: addresses, so there is no <audio> element: the result is decoded with the Web
// Audio API when Play is pressed and played from memory (the whole sound decoded at once); data-seconds is its length as
// decoded. Since 2026-12-11 the CSP has media-src blob:, and Repair WAV makes an <audio> on its link's Blob when Listen
// is pressed (src/tools/repair-wav.js: it streams the copy instead of decoding all of it).
export function audio(blob, name) {
  const play = fmt(T.rpPlay, { file: name });
  const btn = el('button', { type: 'button', class: 'btn rp-play', 'aria-pressed': 'false' }, play);
  const meta = el('span', { class: 'rp-meta' });
  const box = el('div', { class: 'rp rp-audio', 'data-result-preview': 'audio', role: 'group', 'aria-label': T.rpTitle },
    el('p', { class: 'rp-head' }, `${T.rpTitle}: ${name}`), btn, meta);
  let ac = null, buf = null, src = null;
  const stopped = () => { src = null; btn.setAttribute('aria-pressed', 'false'); btn.textContent = play; };
  btn.addEventListener('click', async () => {
    if (src) { src.stop(); return; }
    try {
      ac ||= new AudioContext();
      buf ||= await ac.decodeAudioData(await blob.arrayBuffer());
    } catch (e) { console.warn(e); meta.textContent = T.mgNoPreview; return; }
    box.dataset.seconds = String(buf.duration);
    meta.textContent = fmt(T.rpLength, { s: buf.duration.toFixed(1) });
    src = ac.createBufferSource(); src.buffer = buf; src.connect(ac.destination); src.onended = stopped; src.start();
    btn.setAttribute('aria-pressed', 'true'); btn.textContent = T.rpStop;
  });
  onGone(box, () => { if (src) src.stop(); buf = null; if (ac) ac.close().catch(() => {}); });
  return place(box);
}

// ---------- contact cards (Excel to VCF) ----------
// items: [{ title, lines: [[what, value]] }], text only; head(shown) gives the line above them. Not placed: the page puts
// the box where its preview goes (before Start, with the choices that change it).
export function cards(items, { head } = {}) {
  const g = grid('cards', items, (it) => ({
    li: el('li', { class: 'rp-card' }, el('p', { class: 'rp-card-name' }, it.title), el('ul', {}, ...it.lines.map(([k, v]) => el('li', {}, el('span', { class: 'rp-card-k' }, k), ' ', v)))),
    draw() {}, release() {},
  }), { head });
  g.box.classList.add('rp-cards');
  return g.box;
}

// ---------- small pictures in a file list (Images to PDF) ----------
// fileThumbs().observe(thumb, file, meta): draws `file` into the span `thumb` (style.css .fthumb) when its row comes near
// the screen and writes its size in pixels into `meta`; forget(thumb) when the file leaves the list. The picture is
// drawn as the result will use it (orientation from EXIF applied).
const THUMB = 56; // the list's picture box (style.css .filelist.thumbs .fthumb canvas)
export function fileThumbs() {
  const lazy = lazyDraw({
    need: (it) => !it.drawn && it.thumb.isConnected,
    order: (a, b) => a.n - b.n,
    release: (it) => { it.drawn = false; free(it.thumb); it.thumb.classList.remove('drawn'); },
    async draw(it, alive) {
      it.drawn = true;
      let p;
      try { p = await open1(it.file); } catch { it.thumb.classList.add('none'); it.meta.textContent = T.mgNoPreview; return; }
      try {
        it.meta.textContent = px(p.w, p.h);
        if (alive()) { paint(it.thumb, p.img, p.w, p.h, THUMB, THUMB); it.thumb.classList.add('drawn'); }
      } finally { p.done(); }
    },
  });
  const items = new Map();
  let n = 0;
  return {
    observe(thumb, file, meta) { if (items.has(thumb)) return; const it = { thumb, file, meta, drawn: false, n: n++ }; items.set(thumb, it); lazy.observe(thumb, it); },
    forget(thumb) { const it = items.get(thumb); if (!it) return; lazy.unobserve(thumb); free(thumb); items.delete(thumb); },
  };
}
