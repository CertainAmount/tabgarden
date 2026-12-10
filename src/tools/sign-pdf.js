import { T, el, fmt, filePicker, run, addDownload, clearOutput, baseName, importAgain, setStatus, explain, unlockLink, loadImage, makeCanvas, freeCanvas, freeImage, canvasToBlob, UserError } from '../common.js';
import { loadPdfjs, openByRanges, drawPage } from '../pdf-preview.js';
import { lazyDraw } from '../reorder.js';

// Sign PDF: one PDF, its pages drawn on this device with PDF.js, and on them pictures the user makes here (a drawn,
// typed or chosen signature, a date, a short text) and check marks, each dragged into place and sized. Save writes
// them with src/pdf-append/ (the pdf-append engine, copied unchanged from its own folder): it appends one incremental
// update after the original bytes, so the saved file starts with the original file, byte for byte. Signatures, dates
// and texts go in as PNG pictures drawn here (what is on the screen is what goes into the file); a check mark is
// drawn by the engine as a line. Nothing is uploaded, and nothing is kept: the pictures live in this tab only.
// Both engines are fetched from this site when a file is chosen, not when the page opens.

// ---------- engines, fetched on the first file ----------
let engine = null, engineTries = 0;
const loadEngine = () => (engine ||= importAgain('../pdf-append/index.js', import.meta, engineTries++).catch((e) => { engine = null; throw new UserError(T.spErrEngine, String((e && e.message) || e)); }));

// ---------- the panel above the pages (made on the first file, so nothing moves while the page loads) ----------
const opts = document.getElementById('options');
const S = { built: false };
const opt = (v, t) => el('option', { value: v }, t);
function build() {
  if (S.built) return;
  S.built = true;
  S.info = el('p', { id: 'sg-info', class: 'hint', 'aria-live': 'polite' });
  S.warn = el('div', { id: 'sg-warn', class: 'sg-warn', hidden: '' });
  S.newSig = el('button', { type: 'button', id: 'sg-new-sig', class: 'btn small', 'aria-expanded': 'false', 'aria-controls': 'sg-maker' }, T.spNewSig);
  S.addDate = el('button', { type: 'button', id: 'sg-add-date', class: 'btn small' }, T.spAddDate);
  S.dateFmt = el('select', { id: 'sg-date-fmt' });
  S.text = el('input', { id: 'sg-text', type: 'text', maxlength: '200', autocomplete: 'off' });
  S.addText = el('button', { type: 'button', id: 'sg-add-text', class: 'btn small' }, T.spAddText);
  S.addCheck = el('button', { type: 'button', id: 'sg-add-check', class: 'btn small' }, T.spAddCheck);
  S.made = el('div', { id: 'sg-made', class: 'sg-made', role: 'group', 'aria-label': T.spMadeLabel, hidden: '' });
  S.remove = el('button', { type: 'button', id: 'sg-remove', class: 'btn small', 'aria-disabled': 'true' }, T.spRemove);
  S.every = el('button', { type: 'button', id: 'sg-every', class: 'btn small', 'aria-disabled': 'true' }, T.spEvery);
  S.keys = el('p', { id: 'sg-keys', class: 'hint' }, T.spKeys);
  S.pages = el('div', { id: 'sg-pages', class: 'sg-pages', role: 'group', 'aria-label': T.spPagesLabel });
  // the add buttons, your signatures and the buttons for the selected item stay at the top of a large screen while the
  // pages scroll under them (style.css); on a phone they scroll away with the page
  S.tools = el('div', { class: 'sg-tools' },
    el('div', { class: 'sg-bar', role: 'group', 'aria-label': T.spBarLabel }, S.newSig, el('span', { class: 'sg-pair' }, S.addDate, el('label', {}, T.spDateFmt + ' ', S.dateFmt)),
      el('span', { class: 'sg-pair' }, el('label', {}, T.spText + ' ', S.text), S.addText), S.addCheck),
    S.made, el('div', { class: 'sg-bar sg-sel', role: 'group', 'aria-label': T.spSelLabel }, S.remove, S.every));
  S.box = el('div', { class: 'sign', hidden: '' }, S.tools, maker(), S.keys, S.pages);
  new ResizeObserver(() => document.documentElement.style.setProperty('--sg-tools', `${S.tools.offsetHeight}px`)).observe(S.tools);
  opts.append(S.info, S.warn, S.box);
  fillDates();
  S.newSig.addEventListener('click', () => showMaker(S.maker.hidden));
  S.addDate.addEventListener('click', () => addTextItem(dateText(S.dateFmt.value), 'date'));
  S.addText.addEventListener('click', () => { const t = S.text.value.trim(); if (!t) { setStatus(T.spErrNoText, 'err'); S.text.focus(); return; } addTextItem(t, 'text'); });
  S.text.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); S.addText.click(); } });
  S.addCheck.addEventListener('click', () => addCheck());
  S.remove.addEventListener('click', () => { if (sel) removeItem(sel, true); });
  S.every.addEventListener('click', () => { if (sel) everyPage(sel); });
}

// ---------- dates ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n) => String(n).padStart(2, '0');
const DATE_FMTS = { iso: (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`, us: (d) => `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${d.getFullYear()}`, eu: (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`,
  long: (d) => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`, longEu: (d) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` };
const dateText = (k) => (DATE_FMTS[k] || DATE_FMTS.iso)(new Date());
function fillDates() { const d = new Date(); for (const k of Object.keys(DATE_FMTS)) S.dateFmt.append(opt(k, DATE_FMTS[k](d))); }

// ---------- pictures made here: PNG bytes (for the engine) and a URL (for the screen), kept in this tab only ----------
let made = []; // { id, kind: 'sig' | 'date' | 'text', bytes, url, w, h, label }
let madeNo = 0, sigNo = 0;
// the smallest box around every pixel that is not fully transparent; null for an empty picture
function inkBox(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}
// a copy of canvas c cut to its ink with `margin` px around it
function trimmed(c, margin) {
  const b = inkBox(c); if (!b) return null;
  const x0 = Math.max(0, b[0] - margin), y0 = Math.max(0, b[1] - margin), x1 = Math.min(c.width, b[2] + margin), y1 = Math.min(c.height, b[3] + margin);
  const [o, ctx] = makeCanvas(x1 - x0, y1 - y0);
  ctx.drawImage(c, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
  return o;
}
async function keep(c, kind, label) {
  const blob = await canvasToBlob(c, 'image/png');
  const m = { id: ++madeNo, kind, bytes: new Uint8Array(await blob.arrayBuffer()), url: URL.createObjectURL(blob), w: c.width, h: c.height, label };
  freeCanvas(c);
  made.push(m);
  return m;
}
const INK = { black: '#111111', blue: '#1a3a9c' };
// one line of text as a picture: 96 px letters, a little room around them
async function textPicture(text, font, color, kind, label) {
  const size = 96, [m, mctx] = makeCanvas(1, 1);
  mctx.font = `${font.replace('{px}', size + 'px')}`;
  const w = Math.min(8000, Math.ceil(mctx.measureText(text).width) + size); freeCanvas(m);
  const [c, ctx] = makeCanvas(Math.max(1, w), Math.ceil(size * 1.6));
  ctx.font = `${font.replace('{px}', size + 'px')}`; ctx.fillStyle = color; ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, c.height / 2);
  const t = trimmed(c, Math.round(size / 8)); freeCanvas(c);
  if (!t) return null;
  return keep(t, kind, label);
}
const TEXT_FONT = 'bold {px} system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
// handwriting-like faces many systems have; none is downloaded (the last, cursive, is the browser's own choice)
const SCRIPT_FONT = 'italic {px} "Snell Roundhand", "Segoe Script", "Brush Script MT", "Apple Chancery", "URW Chancery L", cursive';

// ---------- the signature maker: draw, type or choose a picture ----------
const pen = { strokes: [], cur: null };
function maker() {
  const radio = (v, t) => el('label', {}, el('input', { type: 'radio', name: 'sg-how', value: v, ...(v === 'draw' ? { checked: '' } : {}) }), ' ' + t);
  S.pad = el('canvas', { id: 'sg-pad', class: 'sg-pad', role: 'img', 'aria-label': T.spPadLabel });
  S.penSize = el('select', { id: 'sg-pen' }, opt('2.5', T.spPenThin), opt('5', T.spPenThick));
  S.ink = el('select', { id: 'sg-ink' }, opt('black', T.spInkBlack), opt('blue', T.spInkBlue));
  S.clear = el('button', { type: 'button', id: 'sg-clear', class: 'btn small' }, T.spClear);
  S.name = el('input', { id: 'sg-name', type: 'text', maxlength: '80', autocomplete: 'name', spellcheck: 'false' });
  S.typed = el('canvas', { id: 'sg-typed', class: 'sg-typed', 'aria-hidden': 'true' });
  S.picIn = el('input', { id: 'sg-pic', class: 'vh', type: 'file', accept: 'image/png,image/jpeg' });
  S.picBtn = el('label', { class: 'btn small sg-picbtn' }, T.spPicChoose, S.picIn);
  S.white = el('input', { id: 'sg-white', type: 'checkbox', checked: '' });
  S.picView = el('img', { id: 'sg-pic-view', class: 'sg-picview', alt: '', hidden: '' });
  S.picNote = el('p', { class: 'hint', 'aria-live': 'polite' }, T.spPicHint);
  S.makeBtn = el('button', { type: 'button', id: 'sg-make', class: 'btn small primary' }, T.spMake);
  S.cancel = el('button', { type: 'button', id: 'sg-cancel', class: 'btn small' }, T.spCancel);
  S.panes = {
    draw: el('div', { class: 'sg-pane', 'data-how': 'draw' }, el('p', { class: 'hint', id: 'sg-pad-hint' }, T.spPadHint), S.pad, el('div', { class: 'sg-row' }, el('label', {}, T.spPen + ' ', S.penSize), S.clear)),
    type: el('div', { class: 'sg-pane', 'data-how': 'type', hidden: '' }, el('label', {}, T.spName + ' ', S.name), S.typed),
    pic: el('div', { class: 'sg-pane', 'data-how': 'pic', hidden: '' }, el('div', { class: 'sg-row' }, S.picBtn, el('label', {}, S.white, ' ' + T.spWhite)), S.picView, S.picNote),
  };
  S.maker = el('div', { id: 'sg-maker', class: 'sg-maker', role: 'group', 'aria-label': T.spMakerLabel, hidden: '' },
    el('fieldset', { class: 'sg-how' }, el('legend', {}, T.spHow), radio('draw', T.spHowDraw), radio('type', T.spHowType), radio('pic', T.spHowPic)),
    S.panes.draw, S.panes.type, S.panes.pic, el('div', { class: 'sg-row' }, el('label', {}, T.spInk + ' ', S.ink), S.makeBtn, S.cancel));
  S.maker.addEventListener('change', (e) => {
    if (e.target.name === 'sg-how') { for (const [k, p] of Object.entries(S.panes)) p.hidden = k !== e.target.value; if (e.target.value === 'draw') sizePad(); }
    if (e.target === S.ink) { redrawPad(); drawTyped(); }
    if (e.target === S.penSize) redrawPad();
    if (e.target === S.white) showPic();
  });
  S.name.addEventListener('input', drawTyped);
  S.name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); S.makeBtn.click(); } });
  S.clear.addEventListener('click', () => { pen.strokes = []; redrawPad(); });
  S.cancel.addEventListener('click', () => { showMaker(false); S.newSig.focus(); });
  S.makeBtn.addEventListener('click', () => makeSignature().catch((e) => { const u = explain(e); if (u.detail) console.warn(e); setStatus(u.message, 'err'); }));
  S.picIn.addEventListener('change', () => { pic.file = S.picIn.files[0] || null; S.picIn.value = ''; showPic(); });
  // drawing: Pointer Events (mouse, pen, finger); the pad alone has touch-action: none, so the page still scrolls elsewhere
  S.pad.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); S.pad.setPointerCapture(e.pointerId);
    pen.cur = { id: e.pointerId, pts: [] }; pen.strokes.push(pen.cur.pts); addPoint(e);
  });
  S.pad.addEventListener('pointermove', (e) => { if (pen.cur && e.pointerId === pen.cur.id) { for (const x of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) addPoint(x); } });
  const end = (e) => { if (pen.cur && e.pointerId === pen.cur.id) pen.cur = null; };
  S.pad.addEventListener('pointerup', end); S.pad.addEventListener('pointercancel', end);
  return S.maker;
}
// the pad's pixels: 3 per CSS pixel, so a signature made on a phone is still sharp when it is made larger on the page
const PAD_PX = 3;
function sizePad() {
  const w = Math.max(1, Math.round(S.pad.clientWidth)), h = Math.max(1, Math.round(S.pad.clientHeight));
  if (S.pad.width !== w * PAD_PX || S.pad.height !== h * PAD_PX) { S.pad.width = w * PAD_PX; S.pad.height = h * PAD_PX; redrawPad(); }
}
function addPoint(e) {
  const r = S.pad.getBoundingClientRect();
  if (!r.width || !r.height) return;
  pen.cur.pts.push(((e.clientX - r.left) / r.width) * S.pad.width, ((e.clientY - r.top) / r.height) * S.pad.height);
  redrawPad();
}
function strokeAll(ctx, strokes, scale) {
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = INK[S.ink.value]; ctx.fillStyle = INK[S.ink.value];
  ctx.lineWidth = Number(S.penSize.value) * PAD_PX * scale;
  for (const s of strokes) {
    if (s.length === 2) { ctx.beginPath(); ctx.arc(s[0] * scale, s[1] * scale, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); continue; }
    ctx.beginPath(); ctx.moveTo(s[0] * scale, s[1] * scale);
    for (let i = 2; i < s.length; i += 2) ctx.lineTo(s[i] * scale, s[i + 1] * scale);
    ctx.stroke();
  }
}
function redrawPad() {
  if (!S.pad || !S.pad.width) return;
  const ctx = S.pad.getContext('2d'); ctx.clearRect(0, 0, S.pad.width, S.pad.height);
  strokeAll(ctx, pen.strokes, 1);
}
function drawTyped() {
  const c = S.typed, t = S.name.value.trim();
  const w = Math.max(1, Math.round(c.clientWidth || 300)), h = Math.max(1, Math.round(c.clientHeight || 80));
  c.width = w * 2; c.height = h * 2;
  const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height);
  if (!t) return;
  let px = c.height * 0.55; ctx.font = SCRIPT_FONT.replace('{px}', px + 'px');
  const mw = ctx.measureText(t).width; if (mw > c.width * 0.94) { px *= (c.width * 0.94) / mw; ctx.font = SCRIPT_FONT.replace('{px}', px + 'px'); }
  ctx.fillStyle = INK[S.ink.value]; ctx.textBaseline = 'middle'; ctx.fillText(t, c.width * 0.03, c.height / 2);
}
const pic = { file: null, img: null, url: null };
function showPic() {
  if (pic.url) { URL.revokeObjectURL(pic.url); pic.url = null; }
  S.picView.hidden = true;
  if (!pic.file) return;
  picCanvas().then((c) => { if (!c) return; return canvasToBlob(c, 'image/png').then((b) => { freeCanvas(c); pic.url = URL.createObjectURL(b); S.picView.src = pic.url; S.picView.hidden = false; S.picNote.textContent = fmt(T.spPicChosen, { file: pic.file.name }); }); })
    .catch((e) => { const u = explain(e, pic.file, 'image'); S.picNote.textContent = u.message; pic.file = null; });
}
// the chosen picture, at most 1,600 px on its longer side, with a white background made transparent if asked
const PIC_MAX = 1600;
async function picCanvas() {
  const f = pic.file; if (!f) return null;
  if (!/^image\/(png|jpeg)$/.test(f.type) && !/\.(png|jpe?g)$/i.test(f.name)) throw new UserError(fmt(T.spErrPicType, { file: f.name }));
  const img = await loadImage(f);
  try {
    const iw = img.naturalWidth, ih = img.naturalHeight, k = Math.min(1, PIC_MAX / Math.max(iw, ih));
    const [c, ctx] = makeCanvas(Math.max(1, Math.round(iw * k)), Math.max(1, Math.round(ih * k)), { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    if (S.white.checked) {
      const id = ctx.getImageData(0, 0, c.width, c.height), d = id.data;
      // near white goes fully transparent, light grey partly (soft edges around dark ink)
      for (let i = 0; i < d.length; i += 4) { const lo = Math.min(d[i], d[i + 1], d[i + 2]); if (lo >= 235) d[i + 3] = 0; else if (lo >= 200) d[i + 3] = Math.round((d[i + 3] * (235 - lo)) / 35); }
      ctx.putImageData(id, 0, 0);
    }
    const t = trimmed(c, 2); freeCanvas(c);
    if (!t) throw new UserError(fmt(T.spErrPicEmpty, { file: f.name }));
    return t;
  } finally { freeImage(img); }
}
function showMaker(on) {
  S.maker.hidden = !on; S.newSig.setAttribute('aria-expanded', String(on));
  if (on) { sizePad(); drawTyped(); const r = S.maker.querySelector('input[name=sg-how]:checked'); (r || S.makeBtn).focus({ preventScroll: true }); S.maker.scrollIntoView({ block: 'nearest' }); }
}
async function makeSignature() {
  const how = S.maker.querySelector('input[name=sg-how]:checked').value;
  let c = null;
  if (how === 'draw') {
    if (!pen.strokes.some((s) => s.length)) throw new UserError(T.spErrNoDrawing);
    const [d, ctx] = makeCanvas(S.pad.width, S.pad.height); strokeAll(ctx, pen.strokes, 1);
    c = trimmed(d, PAD_PX * 4); freeCanvas(d);
  } else if (how === 'type') {
    const t = S.name.value.trim();
    if (!t) { S.name.focus(); throw new UserError(T.spErrNoName); }
    const m = await textPicture(t, SCRIPT_FONT, INK[S.ink.value], 'sig', fmt(T.spSigN, { n: sigNo + 1 }));
    if (!m) throw new UserError(T.spErrNoName);
    return finishSig(m);
  } else {
    if (!pic.file) { S.picBtn.focus(); throw new UserError(T.spErrNoPic); }
    c = await picCanvas();
  }
  if (!c) throw new UserError(T.spErrNoDrawing);
  return finishSig(await keep(c, 'sig', fmt(T.spSigN, { n: sigNo + 1 })));
}
function finishSig(m) {
  sigNo++;
  const b = el('button', { type: 'button', class: 'btn small sg-made-btn', 'aria-label': fmt(T.spPlaceAgain, { name: m.label }) }, el('img', { src: m.url, alt: '' }));
  b.addEventListener('click', () => placePicture(m));
  S.made.append(b); S.made.hidden = false;
  pen.strokes = []; redrawPad();
  showMaker(false);
  placePicture(m);
}

// ---------- the document: engine summary, PDF.js pictures, and the items on its pages ----------
let st = null; // { file, bytes, doc, pdf, task, pages: [{ i, w, h, fig, layer, holder, canvas, note, blocked }], problem }
let token = 0, opening = null;
let items = []; // { n, made (or null for a check), kind: 'image' | 'check', page, x, y, w, h, el }
let itemNo = 0, sel = null, lastPage = null;
const lazy = lazyDraw({
  ready: () => !!(st && st.pdf), need: (p) => !p.canvas && !p.failed,
  order: (a, b) => a.i - b.i,
  release: (p) => { if (p.canvas) { freeCanvas(p.canvas); p.canvas.remove(); p.canvas = null; p.holder.classList.remove('drawn'); } },
  async draw(p, alive) {
    try {
      const page = await st.pdf.getPage(p.i + 1);
      if (!alive()) return;
      const vp = page.getViewport({ scale: 1 });
      // the preview and the engine must see the same page: same shape (crop box, rotation) or no items on it
      if (Math.abs(vp.width / vp.height - p.w / p.h) > 0.005 * (p.w / p.h)) { block(p, T.spBlockShape); console.warn(`page ${p.i + 1}: PDF.js ${vp.width} x ${vp.height}, engine ${p.w} x ${p.h}`); }
      const cssW = Math.max(40, p.fig.clientWidth || 300);
      const c = await drawPage(page, (cssW * Math.max(vp.width, vp.height)) / vp.width);
      if (!alive()) { freeCanvas(c); return; }
      c.style.width = ''; c.style.height = ''; c.setAttribute('aria-hidden', 'true');
      p.canvas = c; p.holder.prepend(c); p.holder.classList.add('drawn');
    } catch (e) { if (!alive()) return; p.failed = true; p.holder.classList.add('failed'); console.warn(e); }
  },
});
function block(p, why) {
  if (p.blocked) return;
  p.blocked = why; p.note.textContent = why; p.note.hidden = false; p.fig.classList.add('blocked');
  for (const it of items.filter((x) => x.page === p.i)) removeItem(it, false);
}
function clearDoc() {
  token++; lazy.reset();
  if (st && st.pages) for (const p of st.pages) if (p.canvas) freeCanvas(p.canvas); // (a refused file has no pages)
  if (st && st.task) st.task.destroy().catch(() => {});
  st = null; items = []; sel = null; lastPage = null; // (the figures go with the pages)
  if (S.built) { S.pages.replaceChildren(); S.warn.replaceChildren(); S.warn.hidden = true; S.box.hidden = true; S.info.textContent = ''; selBar(); }
}
const num = (n) => Number(n).toLocaleString('en-US');
// a size limit in MiB, as the other numbers of the page
const mib = (n) => `${num(n / 1048576)} MiB`;
// the limits the engine holds while it opens a file (src/pdf-append/doc.js DEFAULT_LIMITS, given as L), by the
// refusal's code and, where one code has several causes, its words: the sentence of what is over, with the limit's value
// (the file-size limit is also held from the file's size before it is read; a too-large of another cause, such as
// memory, keeps the general sentence)
const OPEN_LIMITS = [
  ['too-large', /^file is larger than/, 'spOverSize', (L) => mib(L.maxFileBytes)],
  ['too-many-objects', null, 'spOverObjects', (L) => num(L.maxObjects)],
  ['too-many-pages', null, 'spOverPages', (L) => num(L.maxPages)],
  ['xref-chain-too-long', null, 'spOverSections', (L) => num(L.maxXrefSections)],
  ['stream-too-large', null, 'spOverStream', (L) => mib(L.maxDecodedStream)],
  ['page-tree-broken', /^page tree is too deep$/, 'spOverDepth', (L) => num(L.maxTreeDepth)],
];
const openLimit = (file, e, L) => {
  const m = L && OPEN_LIMITS.find(([code, words]) => e.code === code && (!words || words.test(e.message || '')));
  return m ? fmt(T[m[2]], { file: file.name, limit: m[3](L) }) : null;
};
// the limits met again when items are saved (the engine reads then the parts open did not need, such as a page's
// resources packed in an object stream): said as not saved, never as not opened
const SAVE_LIMITS = [
  ['stream-too-large', null, 'spSaveStream', (L) => mib(L.maxDecodedStream)],
];
const saveLimit = (file, e, L) => {
  const m = L && SAVE_LIMITS.find(([code, words]) => e.code === code && (!words || words.test(e.message || '')));
  return m ? fmt(T[m[2]], { file: file.name, limit: m[3](L) }) : null;
};
// why items cannot be put on a page whose drawing instructions were not followed: over a limit of the engine (its
// words, src/pdf-append/content.js, and the limit's value), else the general sentence
const CONTENT_LIMITS = {
  'too many content streams': ['spWhatStreams', (L) => num(L.maxContentStreams)],
  'content too large': ['spWhatContent', (L) => mib(L.maxContentBytes)],
  'too many tokens': ['spWhatTokens', (L) => num(L.maxContentTokens)],
  'sections nested too deeply': ['spWhatNesting', (L) => num(L.maxContentNesting)],
  'too many Q without q': ['spWhatExtraQ', (L) => num(L.maxExtraQ)],
  'took too long': ['spWhatTime', (L) => num(L.maxContentMs)],
};
const contentWhy = (reason, L) => { const k = L && CONTENT_LIMITS[reason]; return k ? fmt(T.spBlockLimit, { what: T[k[0]], limit: k[1](L) }) : T.spBlockContent; };
// the line under an opened file: its pages, and how many of them take no items (pages: the engine's, as open blocks
// them: a page with a problem, or whose drawing instructions were not followed)
const readyLine = (name, pages) => {
  const n = pages.length, blocked = pages.filter((pg) => pg.problem || pg.contentState === 'unknown').length;
  return fmt(n === 1 ? T.spReadyOne : T.spReady, { file: name, n }) + (blocked ? ' ' + fmt(blocked === 1 ? T.spBlockedOne : T.spBlocked, { n: blocked }) : '');
};
// L: the engine's limits (E.DEFAULT_LIMITS); step: 'open' or 'save' (a limit met while saving is not said as not opened)
const engineError = (file, e, L, step = 'open') => {
  const c = e.code, v = { file: file.name };
  const over = step === 'save' ? saveLimit(file, e, L) : openLimit(file, e, L);
  if (over) return new UserError(over, `${c}: ${e.message}`);
  if (c === 'encrypted') return new UserError(fmt(T.spErrEncrypted, v), c, unlockLink());
  if (c === 'certified-no-changes') return new UserError(fmt(T.spErrCertified, v), c);
  if (c === 'content-unknown') return new UserError(fmt(T.spErrContent, { ...v, page: ((e.detail && e.detail.page) ?? 0) + 1 }), `${c}: ${(e.detail && e.detail.reason) || ''}`);
  if (c === 'output-too-large' || c === 'too-large' || c === 'too-many-objects' || c === 'too-many-pages' || c === 'stream-too-large' || c === 'too-many-items' || c === 'image-too-large' || c === 'too-many-points') return new UserError(fmt(T.spErrLimit, v), `${c}: ${e.message}`);
  if (c === 'too-slow') return new UserError(fmt(T.spErrSlow, v), c);
  if (c === 'no-pages') return new UserError(fmt(T.spErrNoPages, v), c);
  return new UserError(fmt(T.errBadPdf, v), `${c}: ${e.message}`);
};
// a file over the engine's size limit, from its size alone (nothing of it read): the error said, else null
const tooLarge = (file, L) => (file.size > L.maxFileBytes ? engineError(file, { code: 'too-large', message: `file is larger than ${L.maxFileBytes} bytes` }, L) : null);
// the chosen file opened by the engine (E): an empty file, and one over the engine's size limit, refused from its size
// before anything of it is read; the engine's refusal said in words. The page's only read of the chosen file's bytes
// (tests/hostile-seeds/sign-pdf.mjs runs it on a stand-in of a file over the limit)
async function openChosen(file, E) {
  if (!file.size) throw new UserError(fmt(T.errEmpty, { file: file.name }));
  const big = tooLarge(file, E.DEFAULT_LIMITS);
  if (big) throw big;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await E.open(bytes);
  if (doc.error) throw engineError(file, doc.error, E.DEFAULT_LIMITS);
  return { bytes, doc };
}
async function open(file) {
  // the last file's download link and result picture go at once: several documents are often signed one after another
  clearDoc(); build(); clearOutput();
  const my = token;
  S.info.textContent = fmt(T.spOpening, { file: file.name });
  try {
    const [E, P] = await Promise.all([loadEngine(), loadPdfjs().catch((e) => { throw new UserError(T.spErrViewer, String((e && e.detail) || e)); })]);
    if (my !== token) return;
    // over the engine's size limit: said from the file's size, before the whole file is read into memory (openChosen)
    const { bytes, doc } = await openChosen(file, E);
    if (my !== token) return;
    const sg = doc.signatures;
    if (sg.docMDP === 1) throw engineError(file, { code: 'certified-no-changes' });
    const task = openByRanges(P.pdfjs, P.worker, file, true);
    const pdf = await task.promise.catch((e) => { throw explain(e, file, 'pdf'); });
    if (my !== token) { task.destroy().catch(() => {}); return; }
    if (pdf.numPages !== doc.pages.length) { task.destroy().catch(() => {}); throw new UserError(fmt(T.errBadPdf, { file: file.name }), `pages: engine ${doc.pages.length}, PDF.js ${pdf.numPages}`); }
    st = { file, bytes, doc, E, pdf, task, pages: [] };
    showSignatures(file, sg, E.DEFAULT_LIMITS);
    const frag = document.createDocumentFragment();
    for (const pg of doc.pages) {
      const holder = el('div', { class: 'sg-sheet' });
      const layer = el('div', { class: 'sg-layer' });
      holder.append(layer);
      holder.style.aspectRatio = `${pg.width} / ${pg.height}`;
      const note = el('p', { class: 'sg-note', hidden: '' });
      const fig = el('figure', { class: 'sg-page', 'data-page': String(pg.index) }, holder, el('figcaption', {}, fmt(T.spPageN, { page: pg.index + 1, n: doc.pages.length })), note);
      // the page keeps the shape the engine reads, so items stay where they were put when the screen width changes
      fig.style.maxWidth = `${Math.min(720, Math.max(160, (pg.width / Math.max(pg.width, pg.height)) * 720))}px`;
      const p = { i: pg.index, w: pg.width, h: pg.height, fig, holder, layer, note, canvas: null, blocked: null, failed: false };
      if (pg.problem) block(p, pg.problem === 'rotate-not-multiple-of-90' ? T.spBlockRotate : T.spBlockShape);
      else if (pg.contentState === 'unknown') block(p, contentWhy(pg.contentReason, E.DEFAULT_LIMITS));
      fig.addEventListener('pointerdown', () => setPage(p));
      st.pages.push(p); frag.append(fig);
    }
    S.pages.append(frag);
    S.box.hidden = false;
    for (const p of st.pages) lazy.observe(p.fig, p);
    S.info.textContent = readyLine(file.name, doc.pages);
  } catch (e) {
    if (my !== token) return;
    const u = explain(e, file, 'pdf');
    if (u.detail) console.warn(e);
    st = { file, error: u };
    S.info.textContent = u.message;
    if (u.link) S.info.append(' ', el('a', { href: u.link.href }, u.link.text));
    if (u.detail) S.info.append(el('details', { class: 'tech' }, el('summary', {}, T.details), el('code', {}, String(u.detail))));
  }
}
// what the file's signatures allow (ISO 32000-1, 12.8.2.2): approval signatures get a note; a certification that
// allows form filling or notes only, and usage rights signatures, need the box ticked; P = 1 was refused above
// the warnings above the pages: signatures, forms, certification, and form fields past the engine's limits (L), which
// were not looked at for signatures
function sigLines(name, sg, L) {
  const lines = [];
  if (sg.signed > 0) lines.push(fmt(T.spSigned, { file: name }));
  if (sg.fieldsCut) lines.push(fmt(T.spFieldsCut, { file: name, fields: num(L.maxFields), depth: num(L.maxTreeDepth) }));
  if (sg.xfa) lines.push(T.spXfa);
  const strict = sg.docMDP === 2 || sg.docMDP === 3 || sg.usageRights;
  if (strict) lines.push(fmt(sg.docMDP === 2 ? T.spCertified2 : sg.docMDP === 3 ? T.spCertified3 : T.spUsageRights, { file: name }));
  return { lines, strict };
}
function showSignatures(file, sg, L) {
  S.warn.replaceChildren(); S.consent = null;
  const { lines, strict } = sigLines(file.name, sg, L);
  if (!lines.length) { S.warn.hidden = true; return; }
  for (const l of lines) S.warn.append(el('p', {}, l));
  if (strict) { S.consent = el('input', { type: 'checkbox', id: 'sg-consent' }); S.warn.append(el('label', {}, S.consent, ' ' + T.spConsent)); }
  S.warn.hidden = false;
}

// ---------- items ----------
const isOpen = () => st && !st.error && st.pages.length;
const pageOf = (i) => st.pages[i];
// the page to put a new item on: the one last touched (or holding the item last selected), else the most visible one
function setPage(p) {
  if (lastPage === p) return;
  if (lastPage && lastPage.fig) { lastPage.fig.classList.remove('cur'); lastPage.fig.removeAttribute('aria-current'); }
  lastPage = p;
  if (p) { p.fig.classList.add('cur'); p.fig.setAttribute('aria-current', 'true'); }
}
function targetPage() {
  const vis = (p) => { const r = p.holder.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * (r.right > 0 && r.left < innerWidth ? 1 : 0); };
  if (lastPage && !lastPage.blocked) return lastPage;
  let best = null, bv = -1;
  for (const p of st.pages) { if (p.blocked) continue; const v = vis(p); if (v > bv) { bv = v; best = p; } if (bv > 0 && v === 0 && best !== p) break; }
  return best;
}
// keeps an element on the screen, clear of the add bar at the top (when it stays there) and the Save band at the bottom
function inView(e) {
  const r = e.getBoundingClientRect(), bar = S.tools.getBoundingClientRect(), stuck = getComputedStyle(S.tools).position === 'sticky';
  const top = (stuck ? Math.max(0, bar.bottom) : 0) + 8, band = document.querySelector('.run-bar'), bottom = (band && getComputedStyle(band).position === 'sticky' ? Math.min(innerHeight, band.getBoundingClientRect().top) : innerHeight) - 8;
  if (r.top < top || r.bottom > bottom) scrollBy(0, (r.top + r.bottom) / 2 - (top + bottom) / 2);
}
const scaleOf = (p) => (p.holder.clientWidth || 1) / p.w; // CSS px per point
// the middle of the part of the page that is on the screen, in points
function visibleMiddle(p) {
  const r = p.holder.getBoundingClientRect(), k = r.height / p.h || 1;
  const top = Math.max(0, -r.top) / k, bottom = Math.min(p.h, (innerHeight - r.top) / k);
  return [p.w / 2, bottom > top ? (top + bottom) / 2 : p.h / 2];
}
function addItem(kind, m, w, h, page, at, quiet) {
  if (!isOpen()) { setStatus(st && st.error ? st.error.message : T.needFile, 'err'); return null; }
  const p = page || targetPage();
  if (!p) { setStatus(T.spErrNoPage, 'err'); return null; }
  // not larger than the page
  const k = Math.min(1, (p.w * 0.9) / w, (p.h * 0.9) / h); w *= k; h *= k;
  const [cx, cy] = at || visibleMiddle(p);
  const it = { n: ++itemNo, kind, made: m, page: p.i, w, h, x: cx - w / 2, y: cy - h / 2 };
  clamp(it);
  // a new item in the middle of the screen does not cover one already there: it goes below it (or above, near the end)
  // (compared as the boxes to press, at least 24 px on the screen: style.css; boxes that overlap are hard to press)
  if (!at) {
    const min = 24 / scaleOf(p), box = (o) => { const w = Math.max(o.w, min), h = Math.max(o.h, min); return [o.x - (w - o.w) / 2, o.y - (h - o.h) / 2, w, h]; };
    const hits = () => { const [x, y, w, h] = box(it); return items.filter((o) => { if (o.page !== p.i) return false; const [ox, oy, ow, oh] = box(o); return ox < x + w && x < ox + ow && oy < y + h && y < oy + oh; }); };
    for (let hs = hits(), k = 0; hs.length && k < 20; hs = hits(), k++) {
      const [, , , ih] = box(it), pad = (ih - it.h) / 2;
      const below = Math.max(...hs.map((o) => { const [, oy, , oh] = box(o); return oy + oh; })) + 2 + pad, above = Math.min(...hs.map((o) => box(o)[1])) - 2 - pad - it.h;
      if (below + it.h <= p.h) it.y = below; else if (above >= 0) it.y = above; else break;
    }
  }
  const name = kind === 'check' ? T.spCheckName : m.label;
  it.el = el('button', { type: 'button', class: 'sg-item', 'aria-describedby': 'sg-keys', 'data-n': String(it.n) },
    kind === 'check' ? checkSvg() : el('img', { src: m.url, alt: '', draggable: 'false' }), el('span', { class: 'sg-grip', 'aria-hidden': 'true' }));
  it.name = name;
  p.layer.append(it.el);
  items.push(it);
  wire(it); paint(it);
  ensureReadable(p);
  if (quiet) return it;
  select(it); setPage(p);
  changed(fmt(T.spPlaced, { name, page: p.i + 1 }));
  it.el.focus({ preventScroll: true });
  inView(it.el);
  return it;
}
function checkSvg() {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), l = document.createElementNS(NS, 'polyline');
  s.setAttribute('viewBox', '0 0 100 100'); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('aria-hidden', 'true');
  // the engine's check mark (pdf-append: 12 % line, round ends, points at these fractions of the box)
  l.setAttribute('points', '12,52 40,80 88,18'); l.setAttribute('fill', 'none'); l.setAttribute('stroke', '#000'); l.setAttribute('stroke-width', '12'); l.setAttribute('stroke-linecap', 'round'); l.setAttribute('stroke-linejoin', 'round');
  s.append(l); return s;
}
function clamp(it) {
  const p = pageOf(it.page);
  it.w = Math.max(4, Math.min(it.w, p.w)); it.h = Math.max(4, Math.min(it.h, p.h));
  it.x = Math.max(0, Math.min(p.w - it.w, it.x)); it.y = Math.max(0, Math.min(p.h - it.h, it.y));
}
const r1 = (v) => Math.round(v);
function paint(it) {
  const p = pageOf(it.page), s = it.el.style;
  // the place and size as shares of the page (style.css turns them into the visible box, and a box to press of at least
  // 24 x 24 px around it, WCAG 2.5.8: a small check mark stays small on the screen and in the file)
  s.setProperty('--x', String((it.x / p.w) * 100)); s.setProperty('--y', String((it.y / p.h) * 100)); s.setProperty('--w', String((it.w / p.w) * 100)); s.setProperty('--h', String((it.h / p.h) * 100));
  it.el.setAttribute('aria-label', fmt(T.spItemName, { name: it.name, page: it.page + 1, x: r1(it.x), y: r1(it.y), w: r1(it.w), h: r1(it.h) }));
  it.el.setAttribute('aria-pressed', String(it === sel));
}
function select(it) { const old = sel; sel = it; if (old && old !== it && old.el) paint(old); if (it) paint(it); for (const x of items) x.el.classList.toggle('sel', x === it); selBar(); }
function selBar() { for (const b of [S.remove, S.every]) if (sel) b.removeAttribute('aria-disabled'); else b.setAttribute('aria-disabled', 'true'); }
// the arrangement changed: an earlier result is out of date, so Save is the main button again (common.js listens on #options)
const changed = (msg) => { setStatus(msg); opts.dispatchEvent(new Event('change')); };
function removeItem(it, say) {
  const i = items.indexOf(it); if (i < 0) return;
  items.splice(i, 1); it.el.remove();
  if (sel === it) { sel = null; selBar(); }
  if (say) { changed(fmt(T.spRemoved, { name: it.name, page: it.page + 1 })); (S.remove.getAttribute('aria-disabled') === 'true' ? pageOf(it.page).fig.querySelector('.sg-item') || S.newSig : S.remove).focus(); }
}
function everyPage(it) {
  const src = pageOf(it.page); let n = 0;
  for (const p of st.pages) {
    if (p === src || p.blocked) continue;
    // the same place, measured from the top left of the page as a share of its size, and the same size in points
    const w = Math.min(it.w, p.w * 0.9), h = (it.h * w) / it.w;
    const at = [((it.x + it.w / 2) / src.w) * p.w, ((it.y + it.h / 2) / src.h) * p.h];
    if (addItem(it.kind, it.made, w, h, p, at, true)) n++;
  }
  select(it); it.el.focus({ preventScroll: true });
  changed(fmt(n === 1 ? T.spEveryDoneOne : T.spEveryDone, { name: it.name, n }));
}
// a page the engine did not read in its time budget at open: read it now; content it cannot follow takes the items off
function ensureReadable(p) {
  const s = st.doc.pages[p.i].contentState;
  if (s !== 'unread' || p.reading) return;
  p.reading = st.E.pageContentState(st.doc, p.i).then((r) => { if (r && (r.error || r.contentState === 'unknown')) { block(p, r.error ? T.spBlockContent : contentWhy(r.contentReason, st.E.DEFAULT_LIMITS)); setStatus(fmt(T.spBlockedNow, { page: p.i + 1 }), 'err'); } });
}
function placePicture(m) {
  if (!isOpen()) { setStatus(T.spPlaceLater); return; }
  // signatures 30 % of the page's width, at most 200 pt wide and 70 pt high
  const p = targetPage(); if (!p) { setStatus(T.spErrNoPage, 'err'); return; }
  let w = Math.min(200, p.w * 0.3), h = (w * m.h) / m.w;
  if (h > 70) { h = 70; w = (h * m.w) / m.h; }
  addItem('image', m, w, h, p);
}
async function addTextItem(text, kind) {
  if (!isOpen()) { setStatus(st && st.error ? st.error.message : T.needFile, 'err'); return; }
  const m = await textPicture(text, TEXT_FONT, '#111111', kind, kind === 'date' ? fmt(T.spDateName, { text }) : fmt(T.spTextName, { text: text.length > 30 ? text.slice(0, 29) + '…' : text }));
  if (!m) return;
  // letters about 12 pt high: the picture is cut to its ink plus a margin of 1/8 of the 96 px letters
  const h = 16, w = (h * m.w) / m.h;
  addItem('image', m, w, h);
}
function addCheck() { addItem('check', null, 16, 16); }

// dragging an item by its body, resizing it by its lower right corner (both keep it on its page; pictures keep their shape)
function wire(it) {
  it.el.addEventListener('focus', () => { if (sel !== it) select(it); setPage(pageOf(it.page)); });
  it.el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); it.el.focus({ preventScroll: true }); select(it); setPage(pageOf(it.page));
    const grip = e.target.closest('.sg-grip'), k = scaleOf(pageOf(it.page));
    const d = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: it.x, oy: it.y, ow: it.w, oh: it.h, moved: false };
    it.el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (ev.pointerId !== d.id) return;
      const dx = (ev.clientX - d.x) / k, dy = (ev.clientY - d.y) / k;
      if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 3) return;
      d.moved = true;
      if (grip) { const w = Math.max(6, d.ow + dx); it.w = w; it.h = (d.oh * w) / d.ow; it.x = d.ox; it.y = d.oy; const p = pageOf(it.page); if (it.x + it.w > p.w) { it.w = p.w - it.x; it.h = (d.oh * it.w) / d.ow; } if (it.y + it.h > p.h) { it.h = p.h - it.y; it.w = (d.ow * it.h) / d.oh; } }
      else { it.x = d.ox + dx; it.y = d.oy + dy; }
      clamp(it); paint(it);
    };
    const up = (ev) => {
      if (ev.pointerId !== d.id) return;
      it.el.removeEventListener('pointermove', move); it.el.removeEventListener('pointerup', up); it.el.removeEventListener('pointercancel', up);
      if (d.moved) changed(fmt(grip ? T.spResized : T.spMoved, { name: it.name, w: r1(it.w), h: r1(it.h), x: r1(it.x), y: r1(it.y) }));
    };
    it.el.addEventListener('pointermove', move); it.el.addEventListener('pointerup', up); it.el.addEventListener('pointercancel', up);
  });
  // keys: arrows move by 2 pt (10 with Ctrl), Shift + arrows resize (Right or Up larger, Left or Down smaller), Delete removes
  it.el.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); removeItem(it, true); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
    if (!dir || e.altKey || e.metaKey) return;
    e.preventDefault();
    if (e.shiftKey) {
      const grow = k === 'ArrowRight' || k === 'ArrowUp' ? 1 : -1, step = e.ctrlKey ? 20 : 4;
      const w = Math.max(6, it.w + grow * step), h = (it.h * w) / it.w, p = pageOf(it.page);
      if (w <= p.w - it.x && h <= p.h - it.y) { it.w = w; it.h = h; } else if (grow > 0) { const f = Math.min((p.w - it.x) / it.w, (p.h - it.y) / it.h); it.w *= f; it.h *= f; }
      clamp(it); paint(it);
      changed(fmt(T.spResized, { name: it.name, w: r1(it.w), h: r1(it.h), x: r1(it.x), y: r1(it.y) }));
    } else {
      const step = e.ctrlKey ? 10 : 2;
      it.x += dir[0] * step; it.y += dir[1] * step; clamp(it); paint(it);
      changed(fmt(T.spMoved, { name: it.name, w: r1(it.w), h: r1(it.h), x: r1(it.x), y: r1(it.y) }));
    }
  });
}

// ---------- choosing the file ----------
const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: (files) => { if (files[0] && (!st || files[0] !== st.file)) opening = open(files[0]); else if (!files[0]) { opening = null; clearDoc(); } } });

// ---------- saving ----------
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  if (opening) await opening;
  if (!st || st.file !== file) throw new UserError(T.needFile);
  if (st.error) throw st.error;
  if (!items.length) throw new UserError(T.spErrNothing);
  if (S.consent && !S.consent.checked) { S.consent.focus(); throw new UserError(fmt(T.spErrConsent, { file: file.name })); }
  for (const p of st.pages) if (p.reading) await p.reading;
  const list = items.filter((it) => !pageOf(it.page).blocked).sort((a, b) => a.page - b.page || a.n - b.n)
    .map((it) => (it.kind === 'check' ? { page: it.page, kind: 'check', x: it.x, y: it.y, width: it.w, height: it.h } : { page: it.page, kind: 'image', data: it.made.bytes, x: it.x, y: it.y, width: it.w, height: it.h }));
  if (!list.length) throw new UserError(T.spErrNothing);
  const out = await st.E.append(st.doc, list);
  if (out.error) throw engineError(file, out.error, st.E.DEFAULT_LIMITS, 'save');
  // the promise of this tool, checked on the result before it is offered: the original bytes come first, unchanged
  const src = st.bytes;
  let same = out.length > src.length;
  for (let i = 0; same && i < src.length; i++) if (out[i] !== src[i]) same = false;
  if (!same) throw new UserError(fmt(T.spErrNotKept, { file: file.name }), 'the result does not start with the original bytes');
  const blob = new Blob([out], { type: 'application/pdf' });
  addDownload(blob, `${baseName(file.name)}-signed.pdf`);
  const pages = [...new Set(list.map((x) => x.page))];
  note(fmt(T.spKept, { n: src.length.toLocaleString('en-US'), added: (out.length - src.length).toLocaleString('en-US'), items: list.length === 1 ? T.spOneItem : fmt(T.spNItems, { n: list.length }), pages: pages.length === 1 ? T.spOnePage : fmt(T.spNPages, { n: pages.length }) }));
  if (st.doc.signatures.signed > 0) note(T.spKeptSigned);
  await showResult(blob, pages);
}));

// the saved file drawn again, the pages that got items (at most 6), so what is checked is the file, not the screen
const RESULT_PAGES = 6;
async function showResult(blob, pages) {
  const out = document.getElementById('output');
  // marked as the result preview (data-result-preview, as src/result-preview.js marks its boxes), under the download link
  const box = el('div', { class: 'sg-result', 'data-result-preview': 'pages' }, el('p', { class: 'hint' }, fmt(pages.length > RESULT_PAGES ? T.spResultSome : T.spResult, { n: RESULT_PAGES })));
  const first = out.querySelector(':scope > .dl-row');
  if (first) first.after(box); else out.append(box);
  let task = null;
  try {
    const { pdfjs, worker } = await loadPdfjs();
    task = openByRanges(pdfjs, worker, blob, true);
    const pdf = await task.promise;
    for (const i of pages.slice(0, RESULT_PAGES)) {
      const page = await pdf.getPage(i + 1);
      const fig = el('figure', { class: 'sg-out', 'data-page': String(i) }, el('figcaption', {}, fmt(T.spResultPage, { page: i + 1 })));
      box.append(fig);
      const vp = page.getViewport({ scale: 1 }), w = Math.min(360, Math.max(120, box.clientWidth || 300));
      const c = await drawPage(page, (w * Math.max(vp.width, vp.height)) / vp.width);
      c.style.width = ''; c.style.height = ''; c.setAttribute('role', 'img'); c.setAttribute('aria-label', fmt(T.spResultPage, { page: i + 1 }));
      fig.prepend(c);
    }
  } catch (e) {
    console.warn(e);
    box.append(el('p', { class: 'hint' }, T.spResultFailed));
  } finally { if (task) task.destroy().catch(() => {}); }
}
