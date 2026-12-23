import { T, el, fmt, filePicker, run, setStatus, clearOutput, addDownload, importAgain, afterLoad, baseName, withFile, explain, readPdf, makeCanvas, freeCanvas, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import * as LP from '../long-page.js';
import { pacer, progressLine, workerJobs, begun, StopError } from '../heavy.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, PDFDict, PDFName, PDFNumber } = PL;

// Split Long PDF Page: one PDF; every page taller than the chosen paper (at the paper's width) is cut into pages of
// that paper, at gaps between lines of text (src/long-page.js). PDF.js draws each long page once, in strips, at about
// 1.5 pixels per point, only to find the gaps and to show where the cuts go; the saved file is made by pdf-lib from
// the page's own content, which is not drawn again, in a worker (src/long-page-worker.js). Nothing is uploaded.
// Second way, "Cut into a grid" (src/long-page.js, its last part): each chosen page becomes pieces across × pieces down of the same
// size, by giving each piece smaller page boxes over the same content; PDF.js only draws a small preview with the lines.

// ---------- PDF.js (same loading scheme as organize-pdf.js) ----------
const WORKER_WAIT_MS = 30000;
let lib = null, libTries = 0;
const libUrl = (p) => (import.meta.resolve ? import.meta.resolve(p) : new URL(p, import.meta.url).href);
function startWorker() {
  const port = new Worker(libUrl('../../vendor/pdfjs/pdf.worker.min.mjs'), { type: 'module' });
  return new Promise((resolve, reject) => {
    const done = (ok, why) => { clearTimeout(timer); port.removeEventListener('message', onMsg); port.removeEventListener('error', onErr); if (ok) resolve(port); else { port.terminate(); reject(new Error(why)); } };
    const onMsg = () => done(true);
    const onErr = (e) => { e.preventDefault(); done(false, 'PDF.js worker failed to load'); };
    const timer = setTimeout(() => done(false, `PDF.js worker did not start within ${WORKER_WAIT_MS / 1000} s`), WORKER_WAIT_MS);
    port.addEventListener('message', onMsg);
    port.addEventListener('error', onErr);
  });
}
function loadPdfjs() {
  lib ||= Promise.all([importAgain('../../vendor/pdfjs/pdf.min.mjs', import.meta, libTries++), startWorker()])
    .then(([pdfjs, port]) => ({ pdfjs, worker: new pdfjs.PDFWorker({ port }) }))
    .catch((e) => { lib = null; throw new UserError(T.errLpEngine, String((e && e.message) || e)); });
  return lib;
}
// fetched when the browser is idle after load, so the tool also works after the network is gone
afterLoad(() => loadPdfjs().catch(() => {}));
// No font data or character maps are fetched (no cMapUrl, no standardFontDataUrl): a font that is not inside the
// file is drawn with a stand-in or not at all, which is enough to see where lines are, and the lines are also read
// from the content stream itself (long-page.js pageTexts). So reading a file makes no network request.
// The worker that reads a page's instructions and writes the new pages: fetched when idle too, ended by Stop. It is quiet
// while pdf-lib opens or saves a large file, hence the long wait.
const jobs = workerJobs(import.meta.resolve('../long-page-worker.js'), { quiet: 120000 });
afterLoad(() => { if (!(navigator.connection && navigator.connection.saveData)) jobs.warm(); });

// ---------- options ----------
const opts = document.getElementById('options');
const size = el('select', { id: 'lp-size' }, el('option', { value: 'a4' }, T.a4), el('option', { value: 'letter' }, T.letter), el('option', { value: 'custom' }, T.lpCustom));
const height = el('input', { id: 'lp-height', type: 'text', inputmode: 'decimal', value: '297', size: '6', autocomplete: 'off', 'aria-describedby': 'lp-height-hint' });
const heightRow = el('label', { hidden: '' }, T.lpHeight + ' ', height);
const heightHint = el('p', { id: 'lp-height-hint', class: 'hint', hidden: '' }, fmt(T.lpHeightHint, { min: 50, max: 5000 }));
const noEnlarge = el('input', { id: 'lp-noenlarge', type: 'checkbox', checked: '' });
const enlargeRow = el('label', { class: 'check' }, noEnlarge, ' ' + T.lpNoEnlarge);
const preview = el('div', { id: 'lp-preview', class: 'lp-preview' });
const previewNote = el('p', { id: 'lp-preview-note', class: 'hint', 'aria-live': 'polite' });
// under the note while a long file is looked through before Save PDF is pressed: the counted rows and Stop (findLine)
const findBox = el('div', { class: 'lp-find' });
// the way of cutting: by height (the first way, the default) or into a grid; radio buttons, so the arrow keys change it
const modeHeight = el('input', { id: 'lp-mode-height', type: 'radio', name: 'lp-mode', value: 'height', checked: '' });
const modeGrid = el('input', { id: 'lp-mode-grid', type: 'radio', name: 'lp-mode', value: 'grid' });
// a group with its title on a line of its own, then the two choices (review 2026-12-12: the title sat beside or under them)
const modeBox = el('fieldset', { class: 'lp-mode' }, el('legend', {}, T.lgMode),
  el('label', { class: 'check' }, modeHeight, ' ' + T.lgModeHeight), el('label', { class: 'check' }, modeGrid, ' ' + T.lgModeGrid));
const sizeRow = el('label', {}, T.pageSize + ' ', size);
const count = (id) => el('select', { id }, ...Array.from({ length: LP.GRID_MAX_SIDE }, (_, k) => el('option', { value: String(k + 1) }, String(k + 1))));
const cols = count('lg-cols'), rows = count('lg-rows');
cols.value = '2'; rows.value = '2';
const gPages = el('input', { id: 'lg-pages', type: 'text', size: '10', autocomplete: 'off', 'aria-describedby': 'lg-pages-hint' });
// Overlap: how much two neighbouring pieces share, in mm as the custom height above; 0 (the start) cuts edge to edge.
// Its refusal is the sentence right under it, tied to the box (aria-invalid, aria-describedby).
const gOverlap = el('input', { id: 'lg-overlap', type: 'text', inputmode: 'decimal', value: '0', size: '6', autocomplete: 'off', 'aria-describedby': 'lg-overlap-hint' });
const gOverlapHint = el('p', { id: 'lg-overlap-hint', class: 'hint', hidden: '' }, T.lgOverlapHint);
const gOverlapErr = el('p', { id: 'lg-overlap-error', class: 'hint warn', hidden: '' });
const gridRows = [el('label', { hidden: '' }, T.lgCols + ' ', cols), el('label', { hidden: '' }, T.lgRows + ' ', rows),
  el('label', { hidden: '' }, T.lgOverlap + ' ', gOverlap), gOverlapHint, gOverlapErr, el('label', { hidden: '' }, T.pages + ' ', gPages),
  el('p', { id: 'lg-pages-hint', class: 'hint', hidden: '' }, T.lgPagesHint)];
const gridPreview = el('div', { id: 'lg-preview', class: 'lp-preview', hidden: '' });
// A file with no page long enough to cut by height (an A4 page to be cut into 2 or 4, say) is no error: the way to the other
// cut is said, with its button, where the preview would be, as soon as the file is read; Save PDF says the same on the
// status line and takes the button with it, so both are on the page once
const toGrid = el('button', { type: 'button', id: 'lp-to-grid', class: 'btn small', onclick: () => { modeGrid.checked = true; modeGrid.dispatchEvent(new Event('change', { bubbles: true })); cols.focus(); } }, T.lgModeGrid);
const output = document.getElementById('output');
const dropOffer = () => { if (output.contains(toGrid)) { toGrid.remove(); setStatus(''); } }; // its settings or file changed
// the words for it, null when a page is long enough; setups: LP.pageSetup of every page
function nothingLong(setups) {
  if (setups.some((s) => s.long)) return null;
  const turned = setups.map((s, i) => (s.reason === 'rotated' ? i + 1 : 0)).filter(Boolean); // a long page lying on its side is named
  return [...(turned.length ? [fmt(T.lpRotated, { pages: turned.join(', ') })] : []), T.lpNoLong].join(' ');
}
opts.append(modeBox, sizeRow, heightRow, heightHint, enlargeRow, ...gridRows, previewNote, findBox, preview, gridPreview);
const gridMode = () => modeGrid.checked;
function showMode() {
  const g = gridMode();
  sizeRow.hidden = preview.hidden = g;
  heightRow.hidden = heightHint.hidden = g || size.value !== 'custom';
  enlargeRow.hidden = g || size.value === 'custom';
  for (const e of [...gridRows, gridPreview]) e.hidden = !g;
  gOverlapErr.hidden = !g || !gOverlapErr.textContent;
}
// the overlap typed, in points; a refusal is said under the box (and thrown, for Save PDF's status line)
function overlapPt() {
  const r = LP.readLength(gOverlap.value);
  if (r.error) throw overlapSay(r.error === 'comma' ? fmt(T.lpComma, { field: T.lgOverlap, text: gOverlap.value.trim() }) : T.lgOverlapBad);
  overlapSay('');
  return LP.mmToPt(r.value || 0);
}
function overlapSay(msg) {
  gOverlapErr.textContent = msg; gOverlapErr.hidden = !msg || !gridMode();
  if (msg) { gOverlap.setAttribute('aria-invalid', 'true'); gOverlap.setAttribute('aria-describedby', 'lg-overlap-hint lg-overlap-error'); } else { gOverlap.removeAttribute('aria-invalid'); gOverlap.setAttribute('aria-describedby', 'lg-overlap-hint'); }
  return new UserError(msg);
}

const MIN_MM = 50, MAX_MM = 5000;
// the options as long-page.js takes them; throws UserError for a height it cannot use
function chosen() {
  if (size.value !== 'custom') return { paper: size.value, noEnlarge: noEnlarge.checked };
  const r = LP.readLength(height.value);
  if (r.error === 'comma') throw new UserError(fmt(T.lpComma, { field: T.lpHeight, text: height.value.trim() }));
  const mm = r.value === null || r.error ? NaN : r.value;
  if (!(mm >= MIN_MM && mm <= MAX_MM)) throw new UserError(fmt(T.errLpHeight, { min: MIN_MM, max: MAX_MM }));
  return { paper: 'custom', customHeight: LP.mmToPt(mm), noEnlarge: true };
}
const paperName = (o) => (o.paper === 'a4' ? T.a4 : o.paper === 'letter' ? T.letter : fmt(T.lpCustomName, { mm: mmText(LP.ptToMm(o.customHeight)) }));
const mmText = (mm) => (Math.round(mm)).toLocaleString('en-US');
const mm1 = (mm) => mm.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); // limits shown to 0.1 mm, so a page just over one does not read as equal to it

// ---------- reading the file: a pdf-lib copy for planning, PDF.js for the gaps ----------
// Rows are drawn at about 1.5 px per point, at most MAX_W px wide, in strips of 2,048 rows; a page needing more than
// MAX_ROWS rows is drawn at a lower resolution. Below MIN_PX px per point the gaps between lines get too thin to see,
// so a page that needs less (wider than MAX_W / MIN_PX = 4,000 pt, or longer than MAX_ROWS / MIN_PX = 160,000 pt,
// about 56 m) is refused, with the reason that applies (fact check 2026-11-30: a 1,440 pt wide page was refused as
// "longer than 56 m" when MAX_W was 1,000).
const PX_PER_PT = 1.5, MAX_W = 3000, STRIP = 2048, MAX_ROWS = 120000, MIN_PX = 0.75;
const THUMB_W = 160, THUMB_MAX_H = 6000;
let state = null; // { file, key, doc, pdf (PDF.js), rasters: Map(page index -> { diffs, ranges, rows, rpu, thumb }), going: Map(page index -> its drawing under way), drawn: Map(page index -> its rows drawn so far), ctrl, saw }
let job = 0;
// how a page is drawn: { px: pixels per point, rows }; refuses a page too large to look through
function drawing(st, i, setup) {
  let px = Math.min(PX_PER_PT, MAX_W / setup.vw);
  if (px < MIN_PX) throw new UserError(fmt(T.errLpTooWide, { file: st.file.name, page: i + 1, mm: mm1(LP.ptToMm(setup.vw)), max: mm1(LP.ptToMm(MAX_W / MIN_PX)) }));
  if (setup.vh * px > MAX_ROWS) px = MAX_ROWS / setup.vh;
  if (px < MIN_PX) throw new UserError(fmt(T.errLpTooLong, { file: st.file.name, page: i + 1, m: (LP.ptToMm(setup.vh) / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }), max: Math.floor(LP.ptToMm(MAX_ROWS / MIN_PX) / 1000) }));
  return { px, rows: Math.max(2, Math.round(setup.vh * px)) };
}
// a page's rows, drawn once: a second look (another paper, Save PDF pressed meanwhile) takes the drawing under way
function rasterOf(st, i, setup, saw) {
  if (st.rasters.has(i)) return st.rasters.get(i);
  if (!st.going.has(i)) { const p = drawRows(st, i, setup); st.going.set(i, p); p.catch(() => {}).finally(() => { if (st.going.get(i) === p) st.going.delete(i); }); }
  st.saw = saw;
  return st.going.get(i);
}
async function drawRows(st, i, setup) {
  const { px } = drawing(st, i, setup), signal = st.ctrl.signal;
  const page = await st.pdf.getPage(i + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = (setup.vw * px) / vp1.width; // PDF.js viewport units to pixels (whether or not it applies UserUnit)
  const W = Math.max(1, Math.round(vp1.width * scale)), R = Math.max(2, Math.round(vp1.height * scale));
  const tw = Math.max(8, Math.min(THUMB_W, Math.floor((THUMB_MAX_H * W) / R))), th = Math.max(1, Math.round((R * tw) / W));
  const [thumb, tctx] = makeCanvas(tw, th);
  const diffs = new Uint8Array(R - 1), ranges = new Uint8Array(R), pace = pacer(signal);
  let at = 0, prev = null, drawn = false;
  const [c, ctx] = makeCanvas(W, Math.min(STRIP, R), { willReadFrequently: true });
  try {
    for (let top = 0; top < R; top += STRIP) {
      if (signal.aborted) throw new StopError();
      const h = Math.min(STRIP, R - top);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, c.height);
      const vp = page.getViewport({ scale, offsetY: -top });
      // annotationMode 1: marks, stamps and filled form fields are drawn too (0, until 2026-12-23, left them out, so a cut
      // through a filled field looked like a gap and the preview showed nothing there)
      const task = page.render({ canvasContext: ctx, viewport: vp, annotationMode: 1, background: '#fff' }), end = () => task.cancel();
      signal.addEventListener('abort', end);
      try { await task.promise; } catch (e) { throw signal.aborted ? new StopError() : e; } finally { signal.removeEventListener('abort', end); }
      const px4 = ctx.getImageData(0, 0, W, h).data;
      const d = LP.rowDiffs(px4, W, h, prev);
      diffs.set(d, at); ranges.set(LP.rowRanges(px4, W, h), top); at += d.length;
      prev = px4.slice((h - 1) * W * 4, h * W * 4);
      tctx.drawImage(c, 0, 0, W, h, 0, (top * th) / R, tw, (h * th) / R);
      st.drawn.set(i, top + h < R ? top + h : Infinity); // (all of it, whatever the rounding of its rows)
      if (st.saw) st.saw(i);
      await pace(); // the page draws its count and takes a press of Stop between two strips
    }
    drawn = true;
  } finally { freeCanvas(c); if (!drawn) { freeCanvas(thumb); st.drawn.delete(i); } page.cleanup(); }
  const r = { diffs, ranges, rows: R, rpu: R / setup.height, thumb };
  st.rasters.set(i, r);
  return r;
}
async function open(file) {
  const my = ++job;
  if (state) { state.ctrl.abort(); state.rasters.forEach((r) => freeCanvas(r.thumb)); state.pdf && state.pdf.destroy(); }
  if (jobs.busy) jobs.stop(); // what it does for the file before is not wanted any more
  state = null; look = null; closeFind(); preview.replaceChildren(); previewNote.textContent = '';
  if (!file) return null;
  previewNote.textContent = fmt(gridMode() ? T.lgReading : T.lpFinding, { file: file.name });
  const doc = await readPdf(PDFDocument, file, { updateMetadata: false });
  const { pdfjs, worker } = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer()); // given to PDF.js, which keeps it in its worker
  // a page's JPEG as stored, not turned by its Exif orientation (as PDF viewers show it; see src/pdf-preview.js)
  const pdf = await withFile(file, 'pdf', () => pdfjs.getDocument({ worker, data, isEvalSupported: false, useWorkerFetch: false, useSystemFonts: true, isImageDecoderSupported: false }).promise);
  if (my !== job) { pdf.destroy(); return null; }
  state = { file, key: my, doc, pdf, rasters: new Map(), going: new Map(), drawn: new Map(), ctrl: new AbortController(), saw: null };
  return state;
}

// ---------- the plan and its preview ----------
let planned = null; // { st, key, list } for the current file and options
let look = null; // { st, key, promise, kept } the plan being made; a newer choice ends it, unless Save PDF waits for it (kept)
let stops = 0; // how many times Stop was pressed
let runLine = null; // the counted line of the run going on (progressLine), which then says how far the look is
let findLine = null; // the counted line of a look before Save PDF is pressed
function closeFind() { if (findLine) findLine.end(); findLine = null; }
const keyOf = (o) => JSON.stringify(o);
// a job of the worker that did not give an answer, in words
function jobFailed(st, er) {
  if (er.code === 'stopped') return new StopError();
  const v = { file: st.file.name, page: (er.index || 0) + 1, limit: nf(er.limit || 0) };
  const key = { engine: 'errLpEngine', unreadable: 'errLpUnreadable', time: 'errLpTime', crashed: 'errLpCrashed', steps: 'errLpSteps' }[er.code];
  return key ? new UserError(fmt(T[key], v)) : new Error(er.detail || er.code); // (an Error: withFile puts it in words)
}
// kept: asked by Save PDF, whose line then says how far it is, and which no newer choice ends
function planFor(st, o, kept = false) {
  const key = keyOf(o);
  if (planned && planned.st === st && planned.key === key) return planned.list;
  if (look && look.st === st && look.key === key) { look.kept ||= kept; return look.promise; }
  const mine = (look = { st, key, kept, promise: null }), at = stops, end = begun();
  let stopped = false;
  mine.promise = (async () => {
    // how much there is to look through: the rows of every long page not looked through yet (one under way counts whole)
    const todo = new Map();
    st.doc.getPages().forEach((p, i) => { const s = LP.pageSetup(PL, p, o); if (s.long && !st.rasters.has(i)) todo.set(i, drawing(st, i, s).rows); });
    let rows = 0; for (const r of todo.values()) rows += r;
    const saw = (i) => {
      if (rows <= STRIP * 4) return; // a moment: the note is enough
      let seen = 0; for (const [k, r] of todo) seen += Math.min(r, st.rasters.has(k) ? r : st.drawn.get(k) || 0);
      if (!mine.kept && look === mine && !findLine) { findLine = progressLine({ id: 'lp-progress', stopId: 'lp-stop', stopLabel: T.lgStop, onStop: stopAll }); findBox.append(findLine.box); }
      const line = mine.kept ? runLine : look === mine ? findLine : null;
      if (line) line.say(fmt(T.lpFindingRows, { page: i + 1, done: nf(seen), total: nf(rows) }), seen === rows, { done: seen, total: rows });
    };
    if (todo.size) saw([...todo.keys()][0]); // the line and Stop at once: the first strip of a large page takes the longest
    const ask = async (index) => { const a = await jobs.work({ what: 'facts', file: st.file, key: st.key, index }); if (a.error) throw jobFailed(st, { ...a.error, index }); return a.facts; };
    const list = await LP.plan(PL, st.doc, o, (i, setup) => { if (at !== stops || st !== state || (look !== mine && !mine.kept)) throw new StopError(); return rasterOf(st, i, setup, saw); }, ask);
    if (look === mine) planned = { st, key, list };
    return list;
  })().catch((e) => { stopped = e instanceof StopError; throw stopped ? e : explained(st, e); }).finally(() => { end(stopped); if (look === mine) { look = null; closeFind(); } });
  mine.promise.catch(() => {}); // (said by whoever waits for it)
  return mine.promise;
}
const explained = (st, e) => explain(e, st.file, 'pdfRead');
// Stop: the drawing, the plan and the worker; what is drawn already is kept, and the next look goes on from there
function stopAll() {
  stops++;
  if (state) { state.ctrl.abort(); state.ctrl = new AbortController(); state.going.clear(); }
  look = null; closeFind();
  jobs.stop();
}
const SEEN_H = 418, FEW = 5, THIN = 40; // the height of the preview's box inside its lines (.lp-scroll, .lp-whole in style.css), px
function drawPreview(st, o, list) {
  preview.replaceChildren();
  const long = list.filter((p) => p.cuts);
  const none = nothingLong(list.map((p) => p.setup));
  if (none) { previewNote.textContent = none; preview.append(toGrid); return; }
  const turned = list.filter((p) => p.setup.reason === 'rotated');
  const lines = [];
  if (long.slice(0, 20).some((p) => p.annots.length)) lines.push(T.lpFrames);
  for (const p of long.slice(0, 20)) {
    const { setup, cuts } = p;
    const mm = (u) => mmText(LP.ptToMm(u * setup.g.uu));
    // the exact cut places (in the page's own units, from the top) for tests and the research script
    const figure = el('figure', { class: 'lp-page', 'data-page': String(p.index), 'data-cuts': JSON.stringify(cuts.map((c) => c.at)), 'data-kinds': cuts.map((c) => c.kind[0]).join('') });
    const r = st.rasters.get(p.index);
    let whole = true;
    if (r && r.thumb) {
      const [c, ctx] = makeCanvas(r.thumb.width, r.thumb.height);
      ctx.drawImage(r.thumb, 0, 0);
      // The whole page in view, so every cut is seen (until 2026-12-23 a page of 3 pieces showed one of its two cut lines, the
      // other below the edge of the box), unless it has more than FEW cuts and would be a strip under THIN px wide: then the box
      // shows the top, says so and scrolls. The lines are drawn thicker by as much as the picture is made smaller.
      whole = cuts.length <= FEW || (c.width * SEEN_H) / c.height >= THIN;
      const thick = whole ? Math.max(1, c.height / SEEN_H) : 1;
      // where links, notes, marks and form fields are: a link draws nothing, so without its frame a cut through it does not show
      ctx.strokeStyle = '#06c'; ctx.lineWidth = thick;
      const sx = (c.width * setup.g.uu) / setup.vw, sy = c.height / setup.height;
      for (const a of p.annots.slice(0, 2000)) ctx.strokeRect(a.l * sx + 0.5, a.lo * sy + 0.5, Math.max(2, (a.r - a.l) * sx - 1), Math.max(2, (a.hi - a.lo) * sy - 1));
      ctx.strokeStyle = '#d00'; ctx.lineWidth = 2 * thick;
      for (const cut of cuts) { const y = Math.round((cut.at / setup.height) * c.height) + 0.5; ctx.setLineDash(cut.kind === 'blank' ? [] : [6 * thick, 4 * thick]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(c.width, y); ctx.stroke(); }
      c.setAttribute('aria-hidden', 'true');
      const box = el('div', { class: `lp-scroll ${whole ? 'lp-whole' : 'lp-part'}`, tabindex: '0', role: 'region', 'aria-label': fmt(T.lpPreviewLabel, { page: p.index + 1 }) }, c);
      if (!whole) { // an arrow on its lower edge until the end is reached
        const more = el('div', { class: 'lp-more', 'aria-hidden': 'true' }, '↓');
        box.append(more); box.addEventListener('scroll', () => more.classList.toggle('lp-end', box.scrollTop + box.clientHeight >= box.scrollHeight - 4), { passive: true });
      }
      figure.append(box);
    }
    const caption = [fmt(cuts.length + 1 === 1 ? T.lpPlanOne : T.lpPlan, { page: p.index + 1, w: mm(setup.vw / setup.g.uu), h: mm(setup.height), n: cuts.length + 1, paper: paperName(o) }),
      ...(whole ? [] : [T.lpPart]),
      fmt(T.lpCuts, { list: cuts.slice(0, 40).map((c) => mm(c.at)).join(', ') + (cuts.length > 40 ? ' ' + fmt(T.lpCutsMore, { n: cuts.length - 40 }) : '') })];
    const pic = cuts.map((c, k) => (c.kind === 'picture' ? k + 1 : 0)).filter(Boolean), forced = cuts.map((c, k) => (c.kind === 'forced' ? k + 1 : 0)).filter(Boolean);
    if (pic.length) caption.push(fmt(T.lpPicture, { list: pic.join(', ') }));
    if (forced.length) caption.push(fmt(T.lpForced, { list: forced.join(', ') }));
    const through = cuts.map((c, k) => (c.annots ? k + 1 : 0)).filter(Boolean);
    if (through.length) caption.push(fmt(T.lpThrough, { list: through.join(', ') }));
    figure.append(el('figcaption', {}, caption.join(' ')));
    preview.append(figure);
  }
  if (long.length > 20) lines.push(fmt(T.lpMorePages, { n: long.length - 20 }));
  if (turned.length) lines.push(fmt(T.lpRotated, { pages: turned.map((p) => p.index + 1).join(', ') }));
  previewNote.textContent = lines.join(' ');
}
// redone when the file or an option changes; a newer request wins. An option changed while the file is still being read
// waits for that read (it was the newer request, so the read's own refresh stops): before, the preview never came
// (e2e 2026-12-12, Cut into a grid chosen right after the file)
let showing = 0, opening = null;
async function refresh(file) {
  const my = ++showing;
  dropOffer();
  try {
    const st = file !== undefined ? await (opening = open(file)) : state || (opening && await opening);
    if (!st || my !== showing) return;
    if (gridMode()) { await drawGrid(st, () => my === showing && st === state); return; }
    let o;
    try { o = chosen(); } catch (e) { previewNote.textContent = e.message; preview.replaceChildren(); return; }
    const list = await planFor(st, o);
    if (my === showing && st === state) drawPreview(st, o, list);
  } catch (e) {
    if (my !== showing) return;
    preview.replaceChildren(); gridPreview.replaceChildren();
    if (e instanceof StopError) { previewNote.textContent = T.lpFindStopped; return; }
    previewNote.textContent = (e instanceof UserError ? e : new UserError(String((e && e.message) || e))).message;
    console.warn(e);
  } finally { const box = document.getElementById('progress'); if (box && my === showing) box.hidden = true; }
}

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { planned = null; refresh(files[0] || null); } });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
size.addEventListener('change', () => { showMode(); refresh(); });
noEnlarge.addEventListener('change', () => refresh());
let typing = 0;
height.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => refresh(), 400); });
// a refusal of Overlap does not stay on the box once it is hidden or changed; the next preview says it again if it still holds
for (const r of [modeHeight, modeGrid]) r.addEventListener('change', () => { if (look && !look.kept) stopAll(); overlapSay(''); showMode(); previewNote.textContent = ''; refresh(); });
cols.addEventListener('change', () => refresh());
rows.addEventListener('change', () => refresh());
gPages.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => refresh(), 400); });
gOverlap.addEventListener('input', () => { overlapSay(''); clearTimeout(typing); typing = setTimeout(() => refresh(), 400); });

// ---------- cut into a grid ----------
const mm1g = (pt) => (Math.round(LP.ptToMm(pt) * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
const nf = (n) => n.toLocaleString('en-US');
// the grid's settings and its plan for this file, in the page's words when they cannot be used
function gridPlanFor(doc, name) {
  const c = Number(cols.value), r = Number(rows.value), n = doc.getPageCount();
  if (!n) throw new UserError(fmt(T.errNoPagesInPdf, { file: name }));
  const overlap = overlapPt();
  try {
    const pages = LP.gridPages(gPages.value, n);
    return { c, r, pages, overlap, list: LP.gridPlan(PL, doc, { cols: c, rows: r, pages, overlap }) };
  } catch (e) {
    if (!(e instanceof LP.GridError)) throw e;
    const i = e.info;
    if (e.code === 'range') throw new UserError(fmt(T.errRange, { part: i.part }));
    if (e.code === 'rangeOut') throw new UserError(fmt(T.errRangeOut, { part: i.part, n: i.n }));
    if (e.code === 'one') throw new UserError(T.lgOne);
    if (e.code === 'pieces') throw new UserError(fmt(T.lgTooMany, { pages: nf(i.got / (c * r)), cols: c, rows: r, got: nf(i.got), limit: nf(i.limit) }));
    if (e.code === 'small') throw new UserError(fmt(T.lgSmall, { page: i.page, cols: c, rows: r, w: mm1g(i.w), h: mm1g(i.h), min: mm1g(LP.GRID_MIN_PIECE_PT) }));
    if (e.code === 'overlap') throw overlapSay(fmt(T.lgOverlapBig, { o: mm1g(i.overlap), page: i.page, w: mm1g(i.w), h: mm1g(i.h) }));
    if (e.code === 'overlapValue') throw overlapSay(T.lgOverlapBad);
    throw new UserError(fmt(T.errNoPagesInPdf, { file: name })); // 'none' (a file without pages: readPdf refuses it first)
  }
}
// The preview: the first chosen pages drawn small by PDF.js (as shown, turned by their rotation setting), with the cut
// lines and each piece's number in the order Save PDF writes them
const GRID_THUMB = 180, GRID_SHOWN = 4;
async function drawGrid(st, current) {
  let g;
  // (an overlap that cannot be used is said under its box only; Save PDF says it again on the status line)
  try { g = gridPlanFor(st.doc, st.file.name); } catch (e) { gridPreview.replaceChildren(); previewNote.textContent = gOverlap.hasAttribute('aria-invalid') ? '' : e.message; return; }
  const figs = [];
  for (const p of g.list.slice(0, GRID_SHOWN)) {
    if (!current()) return; // a newer preview owns the note line (review 2026-12-12)
    previewNote.textContent = fmt(T.lgDrawing, { page: p.index + 1, file: st.file.name });
    const page = await st.pdf.getPage(p.index + 1);
    if (!current()) return;
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: GRID_THUMB / Math.max(vp1.width, vp1.height) });
    const [c, ctx] = makeCanvas(Math.max(8, Math.round(vp.width)), Math.max(8, Math.round(vp.height)));
    try {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp, annotationMode: 1, background: '#fff' }).promise;
    } finally { page.cleanup(); }
    if (!current()) { freeCanvas(c); return; }
    // the strips two neighbours share, shaded across the cut line (half on each side), before the lines
    if (g.overlap) {
      const sx = c.width / (p.w * g.c), sy = c.height / (p.h * g.r);
      ctx.fillStyle = 'rgba(221, 0, 0, 0.25)';
      for (let k = 1; k < g.c; k++) { const x = (k * c.width) / g.c, d = Math.max(1, g.overlap * sx); ctx.fillRect(x - d / 2, 0, d, c.height); }
      for (let k = 1; k < g.r; k++) { const y = (k * c.height) / g.r, d = Math.max(1, g.overlap * sy); ctx.fillRect(0, y - d / 2, c.width, d); }
    }
    ctx.strokeStyle = '#d00'; ctx.lineWidth = 2;
    ctx.beginPath();
    for (let k = 1; k < g.c; k++) { const x = Math.round((k * c.width) / g.c) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, c.height); }
    for (let k = 1; k < g.r; k++) { const y = Math.round((k * c.height) / g.r) + 0.5; ctx.moveTo(0, y); ctx.lineTo(c.width, y); }
    ctx.stroke();
    const fs = Math.max(9, Math.min(16, Math.floor(Math.min(c.width / g.c, c.height / g.r) / 2)));
    ctx.font = `bold ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#d00';
    for (let k = 0; k < g.c * g.r; k++) { const x = ((k % g.c) + 0.5) * (c.width / g.c), y = (Math.floor(k / g.c) + 0.5) * (c.height / g.r); ctx.strokeText(String(k + 1), x, y); ctx.fillText(String(k + 1), x, y); }
    c.setAttribute('aria-hidden', 'true');
    const [sw, sh] = [p.w * g.c, p.h * g.r];
    const caption = [fmt(T.lgPlan, { page: p.index + 1, w: mm1g(sw), h: mm1g(sh), n: g.c * g.r, pw: mm1g(p.w), ph: mm1g(p.h) })];
    if (g.overlap) caption.push(fmt(T.lgOverlapPlan, { o: mm1g(g.overlap), pw: mm1g(p.w + (g.overlap / 2) * Math.min(2, g.c - 1)), ph: mm1g(p.h + (g.overlap / 2) * Math.min(2, g.r - 1)) }));
    if (p.g.rot) caption.push(fmt(T.lgTurned, { deg: p.g.rot }));
    // the exact boxes, in the page's own units and in the order of the pieces, for tests
    figs.push(el('figure', { class: 'lp-page', 'data-page': String(p.index), 'data-cells': JSON.stringify(p.cells.map((x) => x.box)) },
      el('div', { class: 'lp-scroll', tabindex: '0', role: 'region', 'aria-label': fmt(T.lpPreviewLabel, { page: p.index + 1 }) }, c),
      el('figcaption', {}, caption.join(' '))));
  }
  if (!current()) return;
  gridPreview.replaceChildren(...figs);
  const more = g.list.length - figs.length;
  previewNote.textContent = [fmt(g.list.length === 1 ? T.lgSumOne : T.lgSum, { pages: nf(g.list.length), n: nf(g.list.length * g.c * g.r) }), more > 0 ? fmt(T.lgMorePages, { n: nf(more) }) : ''].filter(Boolean).join(' ');
}

let gridStop = null; // the AbortController of the grid run going on
async function saveGrid(note, file) {
  ++showing;
  const st = state && state.file === file ? state : await open(file);
  if (!st) throw new UserError(T.needFile);
  gridPlanFor(st.doc, file.name); // the settings' refusals before anything is read again
  const doc = await readPdf(PDFDocument, file, { updateMetadata: false }); // a copy of its own: the cut changes it
  const g = gridPlanFor(doc, file.name);
  const ctrl = (gridStop = new AbortController());
  const line = progressLine({ id: 'lg-progress', stopId: 'lg-stop', stopLabel: T.lgStop, onStop: () => ctrl.abort() });
  output.append(line.box);
  const total = g.list.length;
  let bytes, stopped = false;
  try {
    line.say(fmt(T.lgWorking, { done: 0, total: nf(total) }), true);
    const pace = pacer(ctrl.signal, (k) => line.say(fmt(T.lgWorking, { done: nf(k), total: nf(total) })));
    const done = await withFile(file, 'pdfRead', () => LP.applyGrid(PL, doc, g.list, pace).catch((x) => { if (x instanceof StopError) stopped = true; throw x; }));
    line.say(fmt(T.lgWriting, { n: nf(doc.getPageCount()) }), true);
    if (ctrl.signal.aborted) throw new StopError();
    bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
    if (ctrl.signal.aborted) throw new StopError(); // Stop pressed while the file was written: it is not kept
    const others = doc.getPageCount() - done.pieces;
    const pages = [fmt(done.pages === 1 ? T.lgDoneOne : T.lgDone, { pages: nf(done.pages), n: nf(done.pieces), cols: g.c, rows: g.r, total: nf(doc.getPageCount()) })];
    if (others) pages.push(fmt(others === 1 ? T.lpOthersOne : T.lpOthers, { n: nf(others) }));
    if (done.across) note(fmt(done.across === 1 ? T.lpAcrossOne : T.lpAcross, { n: nf(done.across) }));
    if (signed(doc)) note(fmt(T.lpSigned, { file: file.name }));
    results(pages.join(' '), [T.lgHidden, ...saidOf({ labels: done.labels, tags: tagged(doc), left: { thumb: done.thumbs > 0 } })], bytes, `${baseName(file.name)}-${g.c}x${g.r}.pdf`);
  } catch (e) {
    if (stopped || e instanceof StopError) return { say: T.lgStopped, kind: 'ok' };
    throw e;
  } finally { line.end(); if (gridStop === ctrl) gridStop = null; }
  return undefined;
}

// A digital signature covers the bytes of the file; splitting a page changes them
function signed(doc) {
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const f = form && form.lookupMaybe(PDFName.of('SigFlags'), PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}

// a run that stops with an error leaves no "Finding the gaps…" line behind (review 2026-11-30)
const clearFinding = () => { if (!(gridMode() ? gridPreview : preview).children.length) previewNote.textContent = ''; };
// the results: what became of the pages, the download, then what else there is to know, one line each. What the status line
// says (a link across a cut, ...) is not in the list.
function results(pages, rest, bytes, name) {
  output.append(el('p', { class: 'lp-summary' }, pages));
  addDownload(new Blob([bytes], { type: 'application/pdf' }), name);
  if (rest.length) output.append(el('ul', { class: 'lp-notes' }, ...rest.map((s) => el('li', {}, s))));
}
// Save PDF pressed for a file with nothing to cut by height, known without looking for gaps: said at once (not as a run,
// which would make the first file saved after it "Done again (run 2)")
function offered() {
  const [file] = picker.files;
  if (!file || gridMode() || !state || state.file !== file) return false;
  let words;
  try { const o = chosen(); words = nothingLong(state.doc.getPages().map((p) => LP.pageSetup(PL, p, o))); } catch { return false; } // (the run says why)
  if (!words) return false;
  ++showing; clearOutput(); offerNow(); setStatus(words);
  document.getElementById('status').focus({ preventScroll: true }); toGrid.scrollIntoView({ block: 'nearest' });
  return true;
}
function offerNow() { preview.replaceChildren(); previewNote.textContent = ''; output.append(toGrid); }
document.getElementById('run').addEventListener('click', () => offered() || run(async (note) => { try { return await save(note); } catch (e) { clearFinding(); throw e; } }));
async function save(note) {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  return gridMode() ? saveGrid(note, file) : saveHeight(note, file);
}
const tagged = (doc) => doc.catalog.has(PDFName.of('StructTreeRoot'));
// what became of the rest of the file, for the summary: page names, tags, and what the new pages did not get
function saidOf({ labels, tags, left }) {
  const out = [], gone = [left.thumb && T.lpLeftThumb, left.scale && T.lpLeftScale, left.app && T.lpLeftApp].filter(Boolean);
  if (labels) out.push(labels.label ? fmt(T.lpLabels, { page: labels.page, label: labels.label }) : T.lpLabelsKept);
  if (tags) out.push(T.lpTags);
  if (gone.length) out.push(fmt(T.lpLeft, { list: gone.join(', ') }));
  return out;
}
async function saveHeight(note, file) {
  const o = chosen();
  ++showing; // a preview still being made for an older choice does not draw over this run's
  // a counted line with Stop from the first moment: the look for the gaps, then the new pages, then the file
  closeFind();
  const at = stops, line = (runLine = progressLine({ id: 'lp-progress', stopId: 'lp-stop', stopLabel: T.lgStop, onStop: stopAll })), end = begun();
  let stopped = false;
  const go = () => { if (at !== stops) throw new StopError(); };
  output.append(line.box);
  try {
    line.say(fmt(T.lpFinding, { file: file.name }), true);
    const st = state && state.file === file ? state : await open(file);
    go();
    if (!st) throw new UserError(T.needFile);
    const list = await planFor(st, o, true);
    go();
    const none = nothingLong(list.map((p) => p.setup)); // (pressed before the file was read)
    if (none) { offerNow(); return { say: none, kind: ' ' }; } // (a plain line: run() takes an empty kind for 'ok')
    drawPreview(st, o, list);
    const plan = list.filter((p) => p.cuts).map(({ index, setup, cuts }) => ({ index, setup, cuts }));
    const ans = await jobs.work({ what: 'split', file: st.file, key: st.key, plan }, { onProgress: (p) => {
      if (p.writing) line.say(fmt(T.lgWriting, { n: nf(p.writing) }), true);
      else line.say(fmt(T.lpWorking, { page: p.index + 1, done: nf(p.done), total: nf(p.total) }), false, { done: p.done, total: p.total, step: p.index });
    } });
    if (ans.error) throw jobFailed(st, ans.error);
    const { done, labels, tags, pages, bytes } = ans.split;
    const sum = (f) => done.reduce((t, d) => t + f(d), 0);
    const others = list.length - done.length;
    // what became of the pages above the download link, the rest under it (what is cut or lost first, on the status line)
    const made = [fmt(done.length === 1 ? T.lpDoneOne : T.lpDone, { long: done.length, n: sum((d) => d.pieces), paper: paperName(o), total: pages })];
    if (others) made.push(fmt(others === 1 ? T.lpOthersOne : T.lpOthers, { n: others }));
    const rest = [];
    if (done.some((d) => d.drawings)) rest.push(T.lpHidden);
    if (done.some((d) => d.undivided)) rest.push(T.lpUndivided);
    const outside = sum((d) => d.outside), across = sum((d) => d.across);
    if (outside) rest.push(fmt(outside === 1 ? T.lpOutsideOne : T.lpOutside, { n: nf(outside) }));
    const had = (k) => done.some((d) => d.left[k]);
    rest.push(...saidOf({ labels, tags, left: { thumb: had('thumb'), scale: had('scale'), app: had('app') } }));
    const forced = sum((d) => d.forced), picture = sum((d) => d.picture);
    if (forced) note(fmt(T.lpForcedNote, { n: forced }));
    if (picture) note(fmt(T.lpPictureNote, { n: picture }));
    if (across) note(fmt(across === 1 ? T.lpAcrossOne : T.lpAcross, { n: nf(across) }));
    if (signed(st.doc)) note(fmt(T.lpSigned, { file: file.name }));
    const suffix = o.paper === 'custom' ? 'split' : o.paper;
    results(made.join(' '), rest, bytes, `${baseName(file.name)}-${suffix}.pdf`);
  } catch (e) {
    if (e instanceof StopError) { stopped = true; if (!preview.children.length) previewNote.textContent = T.lpFindStopped; return { say: T.lgStopped, kind: 'ok' }; }
    throw state && state.file === file ? explained(state, e) : e;
  } finally { runLine = null; line.end(); end(stopped); }
  return undefined;
}
