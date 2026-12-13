import { T, el, fmt, filePicker, run, addDownload, afterLoad, importAgain, baseName, withFile, readPdf, explain, makeCanvas, freeCanvas, UserError } from '../common.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { loadPdfjs, docOptions, drawPage, hasEncrypt } from '../pdf-preview.js';
import { parsePageList, PageListError } from '../page-size.js';
import { UNITS, MIN_SIDE, ZERO, SIDES, isZero, cropPages, inkBox, marginsOf, union } from '../pdf-crop.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument, PDFDict, PDFName, PDFNumber } = PL;

// Crop PDF: one PDF. A page is drawn by PDF.js (on this device, no font data fetched) with a box over it; the box,
// the four margin fields and the keyboard all set the same margins, measured from each edge of the page as it is
// shown. Save PDF writes a smaller CropBox on the chosen pages with pdf-lib (src/pdf-crop.js): the content outside
// stays in the file. Find white margins draws the chosen pages and puts the box around what is not white.

// ---------- options ----------
const opts = document.getElementById('options');
const STEP = { mm: UNITS.mm, in: 3.6, pt: 1 }; // keyboard step: 1 mm, 0.05 inch, 1 point (a tenth with Ctrl or Alt)
const DIGITS = { mm: 1, in: 2, pt: 1 };
const fields = {};
for (const k of SIDES) fields[k] = el('input', { id: 'cp-' + { t: 'top', r: 'right', b: 'bottom', l: 'left' }[k], type: 'number', min: '0', step: 'any', inputmode: 'decimal', value: '0' });
const field = (k, label) => el('label', { for: fields[k].id }, label + ' ', fields[k]);
const unit = el('select', { id: 'cp-unit' }, el('option', { value: 'mm' }, 'mm'), el('option', { value: 'in' }, T.cpdInches), el('option', { value: 'pt' }, T.cpdPoints));
const scope = el('select', { id: 'cp-scope' }, el('option', { value: 'all' }, T.cpdAll), el('option', { value: 'this' }, T.cpdThis), el('option', { value: 'list' }, T.cpdList));
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5', autocomplete: 'off' });
const rangesRow = el('label', { hidden: '' }, T.pages + ' ', ranges);
const findHow = el('select', { id: 'cp-find-how' }, el('option', { value: 'each' }, T.cpdFindEach), el('option', { value: 'all' }, T.cpdFindAll));
const btn = (id, label, fn) => el('button', { id, type: 'button', class: 'btn small', onclick: fn }, label);
const prev = btn('cp-prev', T.cpdPrev, () => show(cur - 1)), next = btn('cp-next', T.cpdNext, () => show(cur + 1));
const findBtn = btn('cp-find', T.cpdFind, () => findMargins()), resetBtn = btn('cp-reset', T.cpdReset, () => { own.clear(); M = { ...ZERO }; sync(); });
const canvas = el('canvas', { class: 'crop-canvas', 'aria-hidden': 'true' });
const box = el('div', { id: 'cp-box', class: 'crop-box', tabindex: '0', role: 'group', 'aria-label': T.cpdBox, 'aria-describedby': 'cp-info' },
  ...['nw', 'ne', 'sw', 'se'].map((h) => el('span', { class: 'crop-h ' + h, 'data-h': h })));
const stage = el('div', { class: 'crop-stage', hidden: '' }, canvas, box);
// Room for the page picture, empty, from the choice until the picture is in (and under a shorter one until the person's
// next press or key in the tool box): the picture is drawn after reading, which for a big file or a slow phone is more
// than half a second after the choice, and the fields under it then moved down in view (layout shift 0.15 at 360 px with
// reading held 700 ms, improve/data/2026-12-12-cls-after-file). As tall as an A4 page in portrait is drawn (the
// stylesheet fits the picture to the box width and half the screen height, .crop-canvas), and two lines of the line
// under it ("Opening …" then the page and the size kept, two lines on a phone)
const room = el('div', { class: 'cp-room', 'aria-hidden': 'true', hidden: '' });
const info = el('p', { id: 'cp-info', class: 'hint crop-info', 'aria-live': 'polite' });
const wrap = el('div', { class: 'crop cp', hidden: '' },
  el('div', { class: 'crop-turn', role: 'group', 'aria-label': T.cpdPages }, prev, next, findBtn, resetBtn),
  stage, room, info,
  el('div', { class: 'crop-nums', role: 'group', 'aria-label': T.cpdCut }, field('t', T.cpdTop), field('r', T.cpdRight), field('b', T.cpdBottom), field('l', T.cpdLeft)),
  el('div', { class: 'crop-nums' }, el('label', { for: 'cp-unit' }, T.cpdUnit + ' ', unit), el('label', { for: 'cp-scope' }, T.cpdApply + ' ', scope), rangesRow, el('label', { for: 'cp-find-how' }, T.cpdFindHow + ' ', findHow)));
opts.append(wrap);

// ---------- state ----------
let M = { ...ZERO }; // the margins, in points, for every page without its own
const own = new Map(); // page index -> its own margins (from Find white margins, each page its own)
let S = null; // the open file: { file, pdf (PDF.js), n, sizes: [[w, h]] in points as shown }
let cur = 0, token = 0;
const marginsAt = (i) => own.get(i) || M;
const sizeAt = (i) => (S && S.sizes[i]) || null;
const u = () => UNITS[unit.value];
const show1 = (pt) => (Math.round((pt / u()) * 10 ** DIGITS[unit.value]) / 10 ** DIGITS[unit.value]).toLocaleString('en-US', { maximumFractionDigits: DIGITS[unit.value], useGrouping: false });
const unitName = () => ({ mm: 'mm', in: 'in', pt: 'pt' })[unit.value];

// keeps every margin at 0 or more and the kept part at least MIN_SIDE wide and tall; `side` is the one being changed
function clamp(m, side) {
  const c = Object.fromEntries(SIDES.map((k) => [k, Math.max(0, Number(m[k]) || 0)]));
  const s = sizeAt(cur); if (!s) return c;
  const fit = (a, b, full) => { const over = c[a] + c[b] - (full - MIN_SIDE); if (over <= 0) return; const k = side === b ? b : side === a ? a : b; c[k] = Math.max(0, c[k] - over); const rest = c[a] + c[b] - (full - MIN_SIDE); if (rest > 0) c[k === a ? b : a] = Math.max(0, c[k === a ? b : a] - rest); };
  fit('l', 'r', s[0]); fit('t', 'b', s[1]);
  return c;
}
function setMargins(m, side, typing) {
  const c = clamp(m, side);
  if (own.has(cur)) own.set(cur, c); else M = c;
  sync(typing);
}
// the fields, the box and the line under the page from the current margins; `typing`: the field not to rewrite
function sync(typing) {
  const m = marginsAt(cur);
  for (const k of SIDES) if (fields[k] !== typing) fields[k].value = show1(m[k]);
  place(); describe();
}
function place() {
  const s = sizeAt(cur); if (!s || stage.hidden) return;
  const m = marginsAt(cur), k = canvas.clientWidth / s[0] || 0, target = inTargets(cur);
  Object.assign(box.style, { left: m.l * k + 'px', top: m.t * k + 'px', width: Math.max(0, s[0] - m.l - m.r) * k + 'px', height: Math.max(0, s[1] - m.t - m.b) * k + 'px' });
  box.classList.toggle('whole', isZero(m) || !target);
  box.classList.toggle('off', !target);
}
function describe() {
  if (!S) return;
  const s = sizeAt(cur), m = marginsAt(cur), parts = [fmt(T.cpdPageOf, { page: cur + 1, n: S.n })];
  if (s) parts.push(fmt(T.cpdKept, { w: show1(s[0] - m.l - m.r), h: show1(s[1] - m.t - m.b), pw: show1(s[0]), ph: show1(s[1]), unit: unitName() }));
  if (!inTargets(cur)) parts.push(T.cpdNotTarget);
  else if (own.has(cur)) parts.push(T.cpdOwn);
  info.textContent = parts.join(' ');
}
// the pages Save PDF crops; throws UserError for a page list it cannot use
function targets(n) {
  if (scope.value === 'this') return [Math.min(cur, n - 1)];
  if (scope.value === 'all') return [...Array(n).keys()];
  try { return [...parsePageList(ranges.value, n)].sort((a, b) => a - b); } catch (e) {
    if (!(e instanceof PageListError)) throw e;
    throw new UserError(e.reason === 'empty' ? T.cpdErrList : fmt(e.reason === 'out' ? T.errRangeOut : T.errRange, { part: e.part, n }));
  }
}
function inTargets(i) { if (!S) return true; try { return targets(S.n).includes(i); } catch { return true; } }

for (const k of SIDES) {
  fields[k].addEventListener('input', () => { const v = Number(fields[k].value.replace(',', '.')); if (fields[k].value.trim() === '' || !Number.isFinite(v) || v < 0) return; setMargins({ ...marginsAt(cur), [k]: v * u() }, k, fields[k]); });
  fields[k].addEventListener('change', () => sync());
}
unit.addEventListener('change', () => sync());
scope.addEventListener('change', () => { rangesRow.hidden = scope.value !== 'list'; place(); describe(); });
ranges.addEventListener('input', () => { place(); describe(); });
new ResizeObserver(() => place()).observe(stage);

// ---------- the file and its pages ----------
const SIZE = 900; // CSS px of the longer side of the page picture (the stylesheet fits it to the screen)
afterLoad(() => loadPdfjs().catch(() => {}));
async function open(file) {
  const my = ++token;
  if (S && S.pdf) S.pdf.destroy().catch(() => {});
  S = null; cur = 0; own.clear(); stage.hidden = true; info.textContent = ''; room.hidden = true; roomPx = 0;
  if (!file) return;
  info.textContent = fmt(T.cpdOpening, { file: file.name });
  keepRoom();
  try {
    // pdf-lib (which saves) refuses every encrypted PDF: say so before drawing, with the sentence Save PDF gives
    if (file.size && await hasEncrypt(file)) throw new UserError(fmt(T.errEncrypted, { file: file.name }));
    let lib;
    try { lib = await loadPdfjs(); } catch (e) { throw new UserError(T.cpdNoPreview, String((e && e.message) || e)); }
    const pdf = await withFile(file, 'pdf', async () => lib.pdfjs.getDocument({ worker: lib.worker, data: new Uint8Array(await file.arrayBuffer()), ...docOptions(false) }).promise);
    if (my !== token) { pdf.destroy().catch(() => {}); return; }
    if (!pdf.numPages) throw new UserError(fmt(T.cpdErrNoPages, { file: file.name }));
    S = { file, pdf, n: pdf.numPages, sizes: [] };
    await show(0);
  } catch (e) {
    if (my !== token) return;
    const x = explain(e, file, 'pdf'); if (x.detail) console.warn(e);
    stage.hidden = true; room.hidden = true; roomPx = 0; info.textContent = x.message;
  }
}
// the room: the height the picture will likely take, kept by the empty block (stage hidden), then by the picture and
// the block under it together; the box's flex gap (8 px, style.css .crop) comes with the picture. The line under them
// says "Opening …" meanwhile, so it stays below the room (put above it, it moved down with the picture: 0.0126 at
// 1440 px)
let roomPx = 0, infoPx = 0;
function keepRoom() {
  const w = wrap.clientWidth; if (!w) return;
  roomPx = Math.min(innerHeight / 2, w * Math.SQRT2) + 2 * (parseFloat(getComputedStyle(info).lineHeight) || 20);
  room.style.height = roomPx + 'px'; room.hidden = false; room.classList.add('wait'); infoPx = info.getBoundingClientRect().height;
  queueMicrotask(bringIntoView);
}
// After the shared code has put Save PDF in view at the choice (src/common.js showStart, later in the same task), the
// page buttons and the room are scrolled on screen instead: with the room there, showStart took the place of the picture
// off the top of a 360 x 800 phone. The tool box is held down to the bottom of the screen as it is after the scroll (the
// same --hold as src/common.js holdBelow), so what is under the box stays out of view.
function bringIntoView() {
  if (wrap.hidden || room.hidden) return;
  const top = wrap.getBoundingClientRect().top, bottom = room.getBoundingClientRect().bottom;
  const bar = document.querySelector('.run-bar'), end = Math.min(innerHeight, bar ? bar.getBoundingClientRect().top : innerHeight);
  if (!(top < 0 || bottom > end)) return;
  const by = top - 8, tool = wrap.closest('main > .tool');
  if (tool) {
    const r = tool.getBoundingClientRect(), want = Math.ceil(innerHeight + by - r.top);
    if (want > r.height && want > (parseFloat(tool.style.getPropertyValue('--hold')) || 0)) tool.style.setProperty('--hold', want + 'px');
  }
  scrollBy(0, by);
}
function fillRoom() {
  if (!roomPx || room.hidden) return;
  room.classList.remove('wait');
  const rest = roomPx - stage.getBoundingClientRect().height - 8 - (info.getBoundingClientRect().height - infoPx);
  if (rest >= 1) room.style.height = rest + 'px'; else { room.hidden = true; roomPx = 0; }
}
{ const tool = wrap.closest('main > .tool') || document;
  // let go only for a press or key on what is above the room (the buttons, the picture), which does not move: what is
  // below it would move under the finger (the first tap on Start then missed it, 2026-12-12)
  for (const ev of ['pointerdown', 'keydown']) tool.addEventListener(ev, (e) => { if (roomPx && !stage.hidden && e.target instanceof Node && room.compareDocumentPosition(e.target) & Node.DOCUMENT_POSITION_PRECEDING && !e.target.contains(room)) { room.hidden = true; roomPx = 0; } }, true); }
async function sizeOf(i) {
  if (S.sizes[i]) return S.sizes[i];
  const page = await S.pdf.getPage(i + 1); const vp = page.getViewport({ scale: 1 }); // with the page's /Rotate
  return (S.sizes[i] = [vp.width, vp.height]);
}
let drawing = 0;
async function show(i) {
  if (!S || i < 0 || i >= S.n) return;
  const my = ++drawing, st = S;
  // aria-disabled, not disabled: a button that is disabled while it has focus drops the focus to the page
  cur = i; prev.setAttribute('aria-disabled', String(i === 0)); next.setAttribute('aria-disabled', String(i === S.n - 1));
  const page = await st.pdf.getPage(i + 1);
  await sizeOf(i);
  if (my !== drawing || st !== S) return;
  await drawPage(page, SIZE, canvas);
  if (my !== drawing || st !== S) return;
  canvas.style.width = canvas.style.height = ''; // sized by the stylesheet (fits the screen, keeps the shape)
  stage.hidden = false; sync(); fillRoom(); // (after sync: the line under the page has its words)
}

// ---------- the box: dragging and keys ----------
const rectOf = (m, s) => ({ x: m.l, y: m.t, w: s[0] - m.l - m.r, h: s[1] - m.t - m.b });
const fromRect = (r, s) => ({ l: r.x, t: r.y, r: s[0] - r.x - r.w, b: s[1] - r.y - r.h });
function moveBy(dx, dy) {
  const s = sizeAt(cur), m = marginsAt(cur);
  const x = Math.min(Math.max(0, m.l + dx), m.l + m.r), y = Math.min(Math.max(0, m.t + dy), m.t + m.b);
  setMargins({ l: x, r: m.r + m.l - x, t: y, b: m.b + m.t - y });
  return s;
}
box.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d || !sizeAt(cur)) return;
  e.preventDefault();
  const st = STEP[unit.value] / (e.ctrlKey || e.altKey ? 10 : 1), m = marginsAt(cur);
  if (e.shiftKey) { if (d[0]) setMargins({ ...m, r: m.r - d[0] * st }, 'r'); else setMargins({ ...m, b: m.b - d[1] * st }, 'b'); } else moveBy(d[0] * st, d[1] * st);
});
// inside the box moves it, a corner resizes it, anywhere else on the page (or anywhere, while the whole page is kept)
// draws a new box
stage.addEventListener('pointerdown', (e) => {
  const s = sizeAt(cur); if (!s || e.button) return;
  const k = s[0] / canvas.clientWidth, at = canvas.getBoundingClientRect();
  const pt = (ev) => [Math.min(s[0], Math.max(0, (ev.clientX - at.left) * k)), Math.min(s[1], Math.max(0, (ev.clientY - at.top) * k))];
  const [x0, y0] = pt(e), start = rectOf(marginsAt(cur), s), h = e.target.dataset.h;
  const mode = h || (e.target === box && !isZero(marginsAt(cur)) ? 'move' : 'new');
  stage.setPointerCapture(e.pointerId); e.preventDefault(); box.focus({ preventScroll: true });
  const moveTo = (ev) => {
    const [x1, y1] = pt(ev), dx = x1 - x0, dy = y1 - y0;
    if (mode === 'move') { const m = marginsAt(cur), r = rectOf(m, s); moveBy(start.x + dx - r.x, start.y + dy - r.y); return; }
    if (mode === 'new') { if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return; return setMargins(fromRect({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(dx), h: Math.abs(dy) }, s)); }
    let { x, y, w, h: hh } = start;
    if (mode.includes('w')) { x = start.x + dx; w = start.w - dx; } else w = start.w + dx;
    if (mode.includes('n')) { y = start.y + dy; hh = start.h - dy; } else hh = start.h + dy;
    if (w < MIN_SIDE || hh < MIN_SIDE) return;
    setMargins(fromRect({ x, y, w, h: hh }, s), mode.includes('w') ? 'l' : 'r');
  };
  const up = () => { stage.removeEventListener('pointermove', moveTo); stage.removeEventListener('pointerup', up); stage.removeEventListener('pointercancel', up); };
  stage.addEventListener('pointermove', moveTo); stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
});

// ---------- Find white margins ----------
const FIND_PX_PER_PT = 2, FIND_MAX = 2400; // pixels per point for the search, and at most this many on the longer side
let finding = false;
async function findMargins() {
  if (!S) { info.textContent = T.cpdFindNeedsFile; return; }
  let list;
  try { list = targets(S.n); } catch (e) { info.textContent = e.message; return; }
  if (finding) return;
  const st = S; finding = true; findBtn.setAttribute('aria-busy', 'true');
  const found = new Map(), blank = [];
  try {
    for (const [j, i] of list.entries()) {
      info.textContent = fmt(T.cpdFinding, { page: i + 1, k: j + 1, n: list.length });
      const page = await st.pdf.getPage(i + 1), [w, h] = await sizeOf(i);
      const sc = Math.min(FIND_PX_PER_PT, FIND_MAX / Math.max(w, h)), vp = page.getViewport({ scale: sc });
      const W = Math.max(1, Math.round(vp.width)), H = Math.max(1, Math.round(vp.height));
      const [c, ctx] = makeCanvas(W, H, { willReadFrequently: true });
      try {
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const m = marginsOf(inkBox(ctx.getImageData(0, 0, W, H).data, W, H), W, H, w, h);
        if (m) found.set(i, m); else blank.push(i + 1);
      } finally { freeCanvas(c); page.cleanup(); }
      if (st !== S) return;
    }
  } catch (e) { if (st === S) { const x = explain(e, st.file, 'pdf'); console.warn(e); info.textContent = x.message; } return; } finally { finding = false; findBtn.removeAttribute('aria-busy'); }
  if (findHow.value === 'all' || list.length === 1) {
    own.clear(); M = union([...found.values()]);
  } else {
    own.clear(); for (const i of list) own.set(i, found.get(i) || { ...ZERO });
  }
  if (!list.includes(cur)) await show(list[0]); else sync();
  const said = [info.textContent, fmt(findHow.value === 'all' || list.length === 1 ? T.cpdFoundAll : T.cpdFoundEach, { n: list.length })];
  if (blank.length) said.push(fmt(T.cpdFoundBlank, { pages: blank.join(', ') }));
  info.textContent = said.join(' ');
}

// ---------- Save PDF ----------
// src/result-preview.js, fetched when a file is chosen (not with the page): pictures of the saved PDF's pages under its
// link. Offline before it was fetched, the PDF is saved the same way without them.
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { wrap.hidden = !files[0]; if (files[0]) loadPreview(); if (!S || S.file !== files[0]) open(files[0] || null); } });
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures

// A digital signature covers the bytes of the file; any change, this one too, makes it fail to verify
function signed(doc) {
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const f = form && form.lookupMaybe(PDFName.of('SigFlags'), PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}
const mmText = (pt) => (pt / UNITS.mm).toLocaleString('en-US', { maximumFractionDigits: 1 });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  let doc;
  try { doc = await readPdf(PDFDocument, file, { updateMetadata: false }); } catch (e) {
    if (e instanceof UserError && e.message === fmt(T.errNoPagesInPdf, { file: file.name })) throw new UserError(fmt(T.cpdErrNoPages, { file: file.name }));
    throw e;
  }
  const n = doc.getPageCount(), list = targets(n);
  const plan = list.map((index) => ({ index, m: marginsAt(index) })).filter((p) => !isZero(p.m));
  if (!plan.length) throw new UserError(T.cpdNone);
  const done = await withFile(file, 'pdfRead', () => cropPages(PL, doc, plan));
  if (done.refused.length) {
    const r = done.refused[0];
    throw new UserError(fmt(T.cpdTooSmall, { page: r.index + 1, file: file.name, w: mmText(r.w), h: mmText(r.h), more: done.refused.length - 1 }));
  }
  note(fmt(done.changed.length === 1 ? T.cpdDoneOne : T.cpdDone, { n: done.changed.length, total: n }));
  note(T.cpdStillThere);
  if (signed(doc)) note(fmt(T.cpdSigned, { file: file.name }));
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
  const blob = new Blob([bytes], { type: 'application/pdf' }), name = `${baseName(file.name)}-cropped.pdf`;
  addDownload(blob, name);
  const show = await loadPreview();
  if (show) show.pdf(blob, name, n); // the page picture above keeps using the PDF engine, so it is not unloaded
}));
