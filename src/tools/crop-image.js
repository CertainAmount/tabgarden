// Crop & Rotate Image: crop, turn by 90° and flip one picture. JPG is changed without compressing it again (IJG
// libjpeg's lossless transform in a worker, src/crop-worker.js); PNG keeps every pixel; WebP is encoded again.
// The selection is drawn over a small preview (never the full picture on the page) and can be set by dragging,
// by the number fields, or from the keyboard on the selection itself (arrows move it, Shift + arrows resize it).
import { T, el, fmt, filePicker, run, addDownload, baseName, sniff, withFile, UserError, setStatus, afterLoad, humanSize } from '../common.js';
import { ID, OPS, compose, orientOp, turned, planJpeg, jpegFacts, drawTurned, JPEG_MAX_PIXELS } from '../crop-engine.js';

const resolve = (rel) => (import.meta.resolve ? import.meta.resolve(rel) : new URL(rel, import.meta.url).href);
const opts = document.getElementById('options');
const num = (id, label) => { const i = el('input', { id, type: 'number', min: '0', step: '1', inputmode: 'numeric' }); return [el('label', { for: id }, label + ' ', i), i]; };
const [lx, ix] = num('crop-x', T.cropX), [ly, iy] = num('crop-y', T.cropY), [lw, iw] = num('crop-w', T.width), [lh, ih] = num('crop-h', T.height);
const ratio = el('select', { id: 'crop-ratio' }, ...[['free', T.ratioFree], ['orig', T.ratioOriginal], ['1:1', '1:1'], ['4:3', '4:3'], ['3:4', '3:4'], ['3:2', '3:2'], ['2:3', '2:3'], ['16:9', '16:9'], ['9:16', '9:16']].map(([v, t]) => el('option', { value: v }, t)));
const fit = el('select', { id: 'crop-fit' }, el('option', { value: 'grow' }, T.fitGrow), el('option', { value: 'shrink' }, T.fitShrink));
const lfit = el('label', { for: 'crop-fit' }, T.fitLabel + ' ', fit);
const btn = (id, label, fn) => el('button', { id, type: 'button', class: 'btn small', onclick: fn }, label);
const turnRow = el('div', { class: 'crop-turn', role: 'group', 'aria-label': T.turnGroup },
  btn('rot-left', T.rotLeft, () => turn(OPS.rotLeft)), btn('rot-right', T.rotRight, () => turn(OPS.rotRight)),
  btn('flip-h', T.flipH, () => turn(OPS.flipH)), btn('flip-v', T.flipV, () => turn(OPS.flipV)), btn('crop-all', T.cropAll, () => { setRect(null); }));
const canvas = el('canvas', { class: 'crop-canvas', 'aria-hidden': 'true' });
const snap = el('div', { class: 'crop-snap', 'aria-hidden': 'true' });
const box = el('div', { id: 'crop-box', class: 'crop-box', tabindex: '0', role: 'group', 'aria-label': T.cropBox, 'aria-describedby': 'crop-info' },
  ...['nw', 'ne', 'sw', 'se'].map((h) => el('span', { class: 'crop-h ' + h, 'data-h': h })));
const stage = el('div', { class: 'crop-stage' }, canvas, snap, box);
// Room for the preview, empty, from the choice until the preview is in (and under a shorter one until the person's next
// press or key in the tool box). The preview is drawn after reading, which for a big picture or a slow phone is more than
// half a second after the choice: drawn then, and scrolled into view in the same frame, it moved the Start band, the
// status line and what is under the tool box in view (layout shift 0.37 at 360 px and 0.14 at 1440 px with reading held
// 700 ms, improve/data/2026-12-12-cls-after-file). So the controls and this room are shown and scrolled into view at the
// choice itself, and the preview and the line under it (empty until then, three lines on a phone) take the room's place.
// Half the screen height, the most the stylesheet gives a preview (.crop-canvas), and three lines of that line.
const room = el('div', { class: 'crop-room', 'aria-hidden': 'true', hidden: '' });
const info = el('p', { id: 'crop-info', class: 'hint crop-info', 'aria-live': 'polite' });
// the aspect ratio sits with the turn buttons above the preview, so both are on screen with it (live check 2026-11-30:
// below the number fields it was off the first screen at 1280 x 800 and 360 x 740)
const wrap = el('div', { class: 'crop', hidden: '' }, turnRow, el('label', { for: 'crop-ratio' }, T.ratio + ' ', ratio), stage, info, room, el('div', { class: 'crop-nums' }, lx, ly, lw, lh), lfit);
opts.append(wrap);

let refused = ''; // why the chosen file cannot be used, when that is known before Start
let S = null; // the chosen picture: { file, kind, w, h (stored), gw, gh, orient, bmp (preview), pscale }
// the room's height and the line's height when it was taken (keepRoom); declared before the picker is made, which takes
// a file chosen while this script was loading at once (src/common.js filePicker)
let roomPx = 0, infoPx = 0;
let user = ID, rect = null; // the user's turns, and the selection in the turned picture (null = whole picture)
let worker = null, workerReady = null, jobs = 0; const waiting = new Map();
function startWorker() {
  if (workerReady) return workerReady;
  workerReady = new Promise((res, rej) => {
    try { worker = new Worker(resolve('../crop-worker.js'), { type: 'module' }); } catch (e) { rej(e); return; }
    worker.onmessage = (ev) => { const m = ev.data; if (m.ready) res(); else if (m.loadError) rej(new Error(m.loadError)); else if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
    worker.onerror = (e) => { rej(new Error(e.message || 'worker')); for (const f of waiting.values()) f({ error: 'worker stopped', kind: 'memory' }); waiting.clear(); };
    worker.postMessage({ load: { wasm: resolve('../jpegtran/jpegtran.wasm'), engine: resolve('../crop-engine.js') } });
  }).catch((e) => { workerReady = null; worker = null; throw e; });
  return workerReady;
}
const total = () => (S && S.kind === 'jpeg' ? compose(orientOp(S.orient), user) : user);
const dims = () => turned(total(), S.w, S.h);
const planFor = (r) => planJpeg({ w: S.w, h: S.h, gw: S.gw, gh: S.gh }, total(), r, fit.value);
const plan = () => (S.kind === 'jpeg' ? planFor(rect) : null);

// choosing reads the header and draws the preview (async); Start waits for the latest choice to be read
let choosing = Promise.resolve();
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp', multiple: false, reorder: false, onChange: (files) => { choosing = choose(files[0]).catch((e) => { console.warn(e); S = null; wrap.hidden = true; refused = fmt(T.errCropChoose, { file: files[0] ? files[0].name : '' }); setStatus(refused, 'err'); }); } });
// the worker and the WebAssembly module are fetched once the page has loaded, so the tool also works offline afterwards
afterLoad(() => startWorker().catch(() => {}));
// the sentence of a JPEG refused from its header's size (over JPEG_MAX_PIXELS), before anything is decoded; null when not
const tooBigJpeg = (name, facts) => (facts.w * facts.h > JPEG_MAX_PIXELS ? fmt(T.errCropBigJpeg, { file: name, w: facts.w, h: facts.h }) : null);
async function choose(f) {
  if (f && S && S.file === f) return; // the same file again: keep the turns and the selection
  refused = '';
  if (S && S.bmp) S.bmp.close();
  S = null; user = ID; rect = null; wrap.hidden = true; room.hidden = true; roomPx = 0; wrap.inert = false;
  if (!f) return;
  keepRoom(f);
  await read(f);
  wrap.inert = false;
  if (!S) { wrap.hidden = true; room.hidden = true; roomPx = 0; } // refused: no controls, the reason on the status line
}
// the room: shown with the controls (not usable yet: inert) at the choice, and scrolled into view right after the
// shared code has put Start in view (src/common.js showStart, later in the same task)
function keepRoom(f) {
  stage.hidden = true; info.textContent = ''; wrap.inert = true; wrap.hidden = false;
  lfit.hidden = !(f.type === 'image/jpeg' || /\.jpe?g$/i.test(f.name)); // (the fit choice is for JPG only; read below)
  roomPx = innerHeight / 2 + 3 * (parseFloat(getComputedStyle(info).lineHeight) || 20); room.style.height = roomPx + 'px'; room.hidden = false; room.classList.add('wait');
  infoPx = info.getBoundingClientRect().height;
  queueMicrotask(bringIntoView);
}
// once the preview is in: the room (under the line, so the line stays with the preview) keeps what the preview and the
// longer line do not take; the box's flex gap (8 px, style.css .crop) comes with the preview
function fillRoom() {
  if (!roomPx || room.hidden) return;
  room.classList.remove('wait');
  // (no preview: the room goes, so the line that says so is not under an empty band)
  const rest = stage.hidden ? 0 : roomPx - stage.getBoundingClientRect().height - 8 - (info.getBoundingClientRect().height - infoPx);
  if (rest >= 1) room.style.height = rest + 'px'; else { room.hidden = true; roomPx = 0; }
}
{ const tool = wrap.closest('main > .tool') || document;
  // let go only for a press or key on what is above the room (the buttons, the picture), which does not move: what is
  // below it would move under the finger (the first tap on Start then missed it, 2026-12-12)
  for (const ev of ['pointerdown', 'keydown']) tool.addEventListener(ev, (e) => { if (roomPx && !wrap.inert && e.target instanceof Node && room.compareDocumentPosition(e.target) & Node.DOCUMENT_POSITION_PRECEDING && !e.target.contains(room)) { room.hidden = true; roomPx = 0; } }, true); }
async function read(f) {
  const type = await sniff(f);
  const kind = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  if (!kind) { setStatus(fmt(T.errCropType, { file: f.name }), 'err'); return; }
  let facts = { orient: 1 };
  if (kind === 'jpeg') {
    for (let n = 1 << 16; ; n *= 4) { // the header is usually in the first 64 KB; big EXIF or XMP blocks can push it further
      facts = jpegFacts(new Uint8Array(await f.slice(0, n).arrayBuffer()));
      if (facts || n >= f.size) break;
    }
    if (!facts) { refused = fmt(T.errCropJpeg, { file: f.name }); setStatus(refused, 'err'); return; }
    // refused from the header alone, before the browser decodes anything: a header can declare a huge size
    const big = tooBigJpeg(f.name, facts);
    if (big) { refused = big; setStatus(refused, 'err'); return; }
    if (facts.precision !== 8 || facts.arith || facts.lossless) { refused = fmt(T.errCropJpeg, { file: f.name }); setStatus(refused, 'err'); return; }
  }
  startWorker().catch(() => {}); // fetched now so the run does not wait for it
  let bmp;
  try {
    let w = facts.w, h = facts.h;
    if (kind === 'png') { const v = new DataView(await f.slice(16, 24).arrayBuffer()); w = v.getUint32(0); h = v.getUint32(4); }
    if (kind === 'webp') { const probe = await createImageBitmap(f, { imageOrientation: 'none' }); w = probe.width; h = probe.height; probe.close(); }
    const k = Math.min(1, 1600 / Math.max(w, h));
    bmp = await createImageBitmap(f, { imageOrientation: 'none', resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'medium' });
    S = { file: f, kind, w, h, gw: facts.gw || 1, gh: facts.gh || 1, orient: facts.orient || 1, orientUnread: !!facts.orientUnread, bmp, pscale: bmp.width / w };
  } catch {
    // no preview: a PNG or WebP stops here; a JPG can still be turned (and libjpeg says whether it is damaged)
    if (kind !== 'jpeg') { setStatus(fmt(T.errCropPreview, { file: f.name }), 'err'); return; }
    S = { file: f, kind, w: facts.w, h: facts.h, gw: facts.gw, gh: facts.gh, orient: facts.orient, orientUnread: !!facts.orientUnread, bmp: null, pscale: 1 };
  }
  lfit.hidden = kind !== 'jpeg';
  stage.hidden = !S.bmp; wrap.hidden = false; draw(); setRect(null); fillRoom();
  if (!S.bmp) info.textContent = fmt(T.errCropPreview, { file: f.name }) + ' ' + info.textContent;
}
// Once a picture is chosen, the turn buttons, the aspect ratio and the preview are scrolled on screen together, above
// the Start band (live check 2026-11-30: on a 360 x 740 phone the preview began below the first screen, at 1280 x 800
// its lower 150 px were cut off). Only the page scrolls; focus stays where the user left it.
// (At the choice the room stands where the preview will be. The tool box is held down to the bottom of the screen as it
// is after the scroll, as src/common.js holdBelow does at the choice: what is under the box stays out of view.)
function bringIntoView() {
  if (wrap.hidden) return;
  const top = wrap.getBoundingClientRect().top, bottom = (stage.hidden ? room : stage).getBoundingClientRect().bottom;
  const bar = document.querySelector('.run-bar'), end = Math.min(innerHeight, bar ? bar.getBoundingClientRect().top : innerHeight);
  if (!(top < 0 || bottom > end)) return;
  const by = top - 8, tool = wrap.closest('main > .tool');
  if (tool) {
    const r = tool.getBoundingClientRect(), want = Math.ceil(innerHeight + by - r.top);
    if (want > r.height && want > (parseFloat(tool.style.getPropertyValue('--hold')) || 0)) tool.style.setProperty('--hold', want + 'px');
  }
  scrollBy(0, by);
}
function draw() {
  if (!S.bmp) return;
  const [W, H] = dims(); const s = S.pscale;
  canvas.width = Math.max(1, Math.round(W * s)); canvas.height = Math.max(1, Math.round(H * s));
  const g = canvas.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
  drawTurned(g, S.bmp, total());
}
function turn(op) {
  if (!S) return;
  const [W, H] = dims(); const r = rect || { x: 0, y: 0, w: W, h: H };
  // the selection turns with the picture
  const [s, fx, fy] = op; let { x, y, w, h } = r;
  if (s) { [x, y, w, h] = [y, x, h, w]; }
  const [W2, H2] = s ? [H, W] : [W, H];
  if (fx) x = W2 - x - w; if (fy) y = H2 - y - h;
  user = compose(user, op); draw();
  setRect(rect ? { x, y, w, h } : null);
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
// the chosen aspect ratio as two whole numbers, reduced (Same as the picture: its width and height), or null for Free
function ratioPair() {
  if (!S || ratio.value === 'free') return null;
  const [a, b] = ratio.value === 'orig' ? dims() : ratio.value.split(':').map(Number); const g = gcd(a, b); return [a / g, b / g];
}
// JPG with an aspect ratio (live check 2026-11-30: 1:1 on a 1000 x 750 photo saved 763 x 750, because the crop's corner
// moves to the block grid): the selection itself is put where the saved picture has exactly that ratio, a whole
// multiple of it with its corner on the grid (and, for Keep only…, its end too), the nearest such size to the one asked
// for, centred where the selection was. null when the grid allows none; the line under the preview then says so.
function exactRect(r) {
  const pr = ratioPair(); if (!pr || S.kind !== 'jpeg') return r;
  const [a, b] = pr, [W, H] = dims(), { gw, gh, offX, offY } = planFor(null);
  const mMax = Math.floor(Math.min(W / a, H / b)); if (mMax < 1) return null;
  const m0 = Math.max(1, Math.min(mMax, Math.round(r.w / a)));
  // grid positions for a side of `size` around the selection's middle `c`, nearest first
  const near = (c, size, full, g, off) => { const t = Math.min(Math.max(c - size / 2, 0), full - size), k = Math.floor((t - off) / g);
    return [off + k * g, off + (k + 1) * g].filter((v, i, l) => v >= 0 && v + size <= full && l.indexOf(v) === i).sort((u, v) => Math.abs(u - t) - Math.abs(v - t)); };
  for (let d = 0; d <= mMax; d++) for (const m of d ? [m0 - d, m0 + d] : [m0]) {
    if (m < 1 || m > mMax) continue;
    const w = a * m, h = b * m;
    for (const x of near(r.x + r.w / 2, w, W, gw, offX)) for (const y of near(r.y + r.h / 2, h, H, gh, offY)) {
      const p = planFor({ x, y, w, h });
      if (!p.error && p.w === w && p.h === h && p.x === x && p.y === y) return { x, y, w, h };
    }
  }
  return null;
}
const ratioOf = () => { if (ratio.value === 'free') return 0; if (ratio.value === 'orig') { const [W, H] = dims(); return W / H; } const [a, b] = ratio.value.split(':').map(Number); return a / b; };
function clampRect(r, anchor = 'move') {
  const [W, H] = dims(); let { x, y, w, h } = r;
  if (anchor === 'x') { x = Math.max(0, Math.min(W - 1, Math.round(x))); w = Math.min(w, W - x); anchor = 'w'; }
  if (anchor === 'y') { y = Math.max(0, Math.min(H - 1, Math.round(y))); h = Math.min(h, H - y); anchor = 'h'; }
  w = Math.max(1, Math.min(W, Math.round(w))); h = Math.max(1, Math.min(H, Math.round(h)));
  const q = ratioOf();
  if (q && anchor !== 'move') { if (anchor === 'h') w = Math.max(1, Math.min(W, Math.round(h * q))); else h = Math.max(1, Math.min(H, Math.round(w / q))); if (h === H && Math.round(h * q) < w) w = Math.round(h * q); }
  x = Math.max(0, Math.min(W - w, Math.round(x))); y = Math.max(0, Math.min(H - h, Math.round(y)));
  return { x, y, w, h };
}
let rounded = false; // the selection keeps a rounded shape (setRect): the line under the preview says so, not the grid
function setRect(r, anchor) {
  const [W, H] = dims();
  rect = r ? clampRect(r, anchor) : null;
  // a JPG whose own shape has no smaller whole-number multiple (1601 x 1199 with Same as the picture) would snap every
  // smaller selection back to the whole picture, so Shift + arrows did nothing: such a selection keeps the rounded shape
  rounded = false;
  if (rect && S.kind === 'jpeg' && ratio.value !== 'free') { const e = exactRect(rect); if (e && e.w === W && e.h === H && (rect.w < W || rect.h < H)) rounded = true; else if (e) rect = e; }
  if (rect && !rect.x && !rect.y && rect.w === W && rect.h === H) rect = null;
  const v = rect || { x: 0, y: 0, w: W, h: H };
  ix.value = v.x; iy.value = v.y; iw.value = v.w; ih.value = v.h; ix.max = W - 1; iy.max = H - 1; iw.max = W; ih.max = H;
  place(); describe();
}
function place() {
  const [W, H] = dims(); const v = rect || { x: 0, y: 0, w: W, h: H };
  const k = canvas.clientWidth / W || 0; const put = (e, r) => Object.assign(e.style, { left: r.x * k + 'px', top: r.y * k + 'px', width: r.w * k + 'px', height: r.h * k + 'px' });
  put(box, v); box.classList.toggle('whole', !rect);
  const p = plan(); snap.hidden = !(p && !p.error && rect && (p.x !== v.x || p.y !== v.y || p.w !== v.w || p.h !== v.h));
  if (!snap.hidden) put(snap, p);
}
// With Same as the picture the reduced ratio can be two large numbers (1601:1199), so the line names the shape instead
const nearText = () => (ratio.value === 'orig' ? T.cropShapeNear : T.cropRatioNear);
const offText = () => (ratio.value === 'orig' ? T.cropShapeOff : T.cropRatioOff);
// The sentence under the preview: what is selected and what the saved file will hold, in numbers
function describe() {
  const [W, H] = dims(); const v = rect || { x: 0, y: 0, w: W, h: H }; const p = plan(); const parts = [];
  parts.push(rect ? fmt(T.cropSel, { w: v.w, h: v.h, x: v.x, y: v.y }) : fmt(T.cropWhole, { w: W, h: H }));
  if (p && p.error === 'narrow') parts.push(fmt(T.cropNarrow, { gw: p.gw, gh: p.gh }));
  else if (p && !p.error) {
    if (p.extra[0] || p.extra[1]) parts.push(fmt(T.cropGrew, { w: p.w, h: p.h, x: p.x, y: p.y, gw: p.gw, gh: p.gh, l: p.extra[0], t: p.extra[1] }));
    if (p.cut.some(Boolean)) parts.push(fmt(T.cropShrunk, { w: p.w, h: p.h, x: p.x, y: p.y, gw: p.gw, gh: p.gh, l: p.cut[0], t: p.cut[1], r: p.cut[2], b: p.cut[3] }));
    if (p.dropped[0] || p.dropped[1]) parts.push(fmt(T.cropDropped, { r: p.dropped[0], b: p.dropped[1], w: p.w, h: p.h }));
    if (parts.length === 1) parts.push(fmt(T.cropExact, { w: p.w, h: p.h })); // no sentence above gave the saved size
    if ([...p.hidden, ...p.hiddenColour].some(Boolean)) parts.push(fmt(p.hiddenColour[0] > p.hidden[0] || p.hiddenColour[1] > p.hidden[1] ? T.cropHiddenColour : T.cropHidden, { r: p.hidden[0], b: p.hidden[1], cr: p.hiddenColour[0], cb: p.hiddenColour[1] }));
    const pr = ratioPair();
    if (pr && p.w * pr[1] !== p.h * pr[0]) parts.push(fmt(rounded ? nearText() : offText(), { ratio: pr.join(':'), w: p.w, h: p.h }));
  } else {
    parts.push(fmt(T.cropExact, { w: v.w, h: v.h }));
    // PNG and WebP: the other side is rounded to whole pixels (16:9 at 1188 px wide is 1188 x 668), so say so
    const pr = ratioPair(); if (pr && v.w * pr[1] !== v.h * pr[0]) parts.push(fmt(nearText(), { ratio: pr.join(':'), w: v.w, h: v.h }));
  }
  if (S && S.orientUnread) parts.push(T.cropOrientUnread);
  info.textContent = parts.join(' ');
}
for (const [i, k] of [[ix, 'x'], [iy, 'y'], [iw, 'w'], [ih, 'h']]) i.addEventListener('change', () => { if (!S) return; const [W, H] = dims(); const v = { ...(rect || { x: 0, y: 0, w: W, h: H }) }; v[k] = Number(i.value) || 0; setRect(v, k); });
ratio.addEventListener('change', () => { if (!S) return; const [W, H] = dims(); const q = ratioOf(); if (!q) return; let w = W, h = Math.round(W / q); if (h > H) { h = H; w = Math.round(H * q); } setRect({ x: (W - w) / 2, y: (H - h) / 2, w, h }, 'w'); });
fit.addEventListener('change', () => { if (S) { place(); describe(); } });
new ResizeObserver(() => { if (S) place(); }).observe(stage);

// keyboard on the selection: arrows move it, Shift + arrows change its width and height; steps of one grid cell
// (8 or 16 px for JPG) or 1 % of the picture for PNG and WebP; Ctrl/Alt for single pixels
box.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d || !S) return;
  e.preventDefault();
  const [W, H] = dims(); const p = plan(); const v = { ...(rect || { x: 0, y: 0, w: W, h: H }) };
  const sx = e.ctrlKey || e.altKey ? 1 : p ? p.gw : Math.max(1, Math.round(W / 100)), sy = e.ctrlKey || e.altKey ? 1 : p ? p.gh : Math.max(1, Math.round(H / 100));
  if (e.shiftKey) { v.w += d[0] * sx; v.h += d[1] * sy; setRect(v, d[1] ? 'h' : 'w'); } else { v.x += d[0] * sx; v.y += d[1] * sy; setRect(v, 'move'); }
});
// dragging: inside the selection moves it, a corner resizes it, anywhere else on the picture draws a new one; while the
// whole picture is selected (at the start) there is no "else", so a drag inside it draws a new selection too
stage.addEventListener('pointerdown', (e) => {
  if (!S || e.button) return;
  const [W, H] = dims(); const k = W / canvas.clientWidth; const at = canvas.getBoundingClientRect();
  const pt = (ev) => [(ev.clientX - at.left) * k, (ev.clientY - at.top) * k];
  const [x0, y0] = pt(e); const start = { ...(rect || { x: 0, y: 0, w: W, h: H }) }; const h = e.target.dataset.h;
  const mode = h || (e.target === box && rect ? 'move' : 'new');
  stage.setPointerCapture(e.pointerId); e.preventDefault(); box.focus({ preventScroll: true });
  const moveTo = (ev) => {
    const [x1, y1] = pt(ev); const dx = x1 - x0, dy = y1 - y0;
    if (mode === 'move') return setRect({ ...start, x: start.x + dx, y: start.y + dy }, 'move');
    if (mode === 'new') { const x = Math.max(0, Math.min(x0, x1)), y = Math.max(0, Math.min(y0, y1)); return setRect({ x, y, w: Math.max(1, Math.abs(dx)), h: Math.max(1, Math.abs(dy)) }, 'w'); }
    let { x, y, w, h: hh } = start;
    if (mode.includes('w')) { x = start.x + dx; w = start.w - dx; } else w = start.w + dx;
    if (mode.includes('n')) { y = start.y + dy; hh = start.h - dy; } else hh = start.h + dy;
    if (w < 1 || hh < 1) return;
    setRect({ x, y, w, h: hh }, 'w');
  };
  const up = () => { stage.removeEventListener('pointermove', moveTo); stage.removeEventListener('pointerup', up); stage.removeEventListener('pointercancel', up); };
  stage.addEventListener('pointermove', moveTo); stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
});

const ERR = { damaged: 'errCropJpeg', fatal: 'errCropJpeg', notjpeg: 'errCropJpeg', narrow: 'errCropNarrow', outside: 'errCropOutside', signature: 'errCropPng', cut: 'errCropPng', crc: 'errCropPng', header: 'errCropPng', data: 'errCropPng', filter: 'errCropPng', animated: 'errCropAnimated', big: 'errCropBig', bigjpeg: 'errCropBigJpeg', unsupported: 'errCropJpeg', memory: 'errMemory' };
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  await choosing;
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFiles);
  if (refused) throw new UserError(refused);
  if (!S || S.file !== f) throw new UserError(fmt((await sniff(f)) === 'image/jpeg' ? T.errCropJpeg : T.errCropType, { file: f.name }));
  await withFile(f, 'image', async () => {
    await startWorker();
    const id = ++jobs; const p = plan();
    if (p && p.error) throw new UserError(fmt(T[ERR[p.error]], { file: f.name, gw: p.gw, gh: p.gh }));
    // a WebP that is neither cropped nor turned would only be encoded again (and grow): nothing to save
    if (S.kind === 'webp' && !rect && !total().some(Boolean)) throw new UserError(fmt(T.errWebpNoChange, { file: f.name }));
    const r = await new Promise((res) => { waiting.set(id, res); worker.postMessage({ id, file: f, kind: S.kind, op: S.kind === 'jpeg' ? user : total(), rect, fit: fit.value }); });
    if (r.error) {
      if (r.kind === 'memory') { worker.terminate(); worker = null; workerReady = null; }
      throw new UserError(fmt(T[ERR[r.kind] || 'errCropJpeg'], { file: f.name, gw: S.gw, gh: S.gh }), r.error);
    }
    const ext = r.blob.type === 'image/jpeg' ? 'jpg' : r.blob.type === 'image/webp' ? 'webp' : 'png';
    if (S.kind === 'jpeg') {
      if (r.orient !== 1) note(T.noteUpright);
      if (r.orientUnread) note(T.cropOrientUnread);
      if (r.plan.extra[0] || r.plan.extra[1]) note(fmt(T.noteGrew, { l: r.plan.extra[0], t: r.plan.extra[1] }));
      if (r.plan.cut.some(Boolean)) note(fmt(T.noteShrunk, { l: r.plan.cut[0], t: r.plan.cut[1], r: r.plan.cut[2], b: r.plan.cut[3] }));
      // the same two pairs of numbers as the line under the preview before saving (it said 6 and the colour 14, this note
      // said only 14: live check 2026-11-30)
      const hd = r.plan.hidden, hc = r.plan.hiddenColour;
      if ([...hd, ...hc].some(Boolean)) note(fmt(hc[0] > hd[0] || hc[1] > hd[1] ? T.noteHiddenColour : T.noteHidden, { r: hd[0], b: hd[1], cr: hc[0], cb: hc[1] }));
      if (r.plan.dropped[0] || r.plan.dropped[1]) note(fmt(T.noteDropped, { r: r.plan.dropped[0], b: r.plan.dropped[1] }));
    }
    if (S.kind === 'webp') note(ext === 'webp' ? T.noteWebp : T.noteWebpPng);
    if (S.kind === 'webp' && r.blob.size > f.size) note(fmt(T.noteWebpGrew, { before: humanSize(f.size), after: humanSize(r.blob.size) }));
    if (r.left && r.left.length) note(fmt(T.noteLeftOut, { list: r.left.join(', ') }));
    addDownload(r.blob, `${baseName(f.name)}-${r.w}x${r.h}.${ext}`);
  });
}));
