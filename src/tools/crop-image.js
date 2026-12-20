// Crop & Rotate Image: crop, turn by 90° and flip one picture. JPG is changed without compressing it again (IJG
// libjpeg's lossless transform in a worker, src/crop-worker.js); PNG keeps every pixel; WebP is encoded again.
// The selection is drawn over a small preview (never the full picture on the page) and can be set by dragging,
// by the number fields, or from the keyboard on the selection itself (arrows move it, Shift + arrows resize it).
import { T, el, fmt, filePicker, run, addDownload, clearOutput, baseName, sniff, withFile, UserError, setStatus, afterLoad, humanSize } from '../common.js';
import { ID, OPS, compose, orientOp, turned, planJpeg, jpegFacts, drawTurned, exifParts, withoutParts, JPEG_MAX_PIXELS } from '../crop-engine.js';

const resolve = (rel) => (import.meta.resolve ? import.meta.resolve(rel) : new URL(rel, import.meta.url).href);
const opts = document.getElementById('options');
const num = (id, label) => { const i = el('input', { id, type: 'number', min: '0', step: '1', inputmode: 'numeric' }); return [el('label', { for: id }, label + ' ', i), i]; };
const [lx, ix] = num('crop-x', T.cropX), [ly, iy] = num('crop-y', T.cropY), [lw, iw] = num('crop-w', T.width), [lh, ih] = num('crop-h', T.height);
const ratio = el('select', { id: 'crop-ratio' }, ...[['free', T.ratioFree], ['orig', T.ratioOriginal], ['1:1', '1:1'], ['4:3', '4:3'], ['3:4', '3:4'], ['3:2', '3:2'], ['2:3', '2:3'], ['16:9', '16:9'], ['9:16', '9:16']].map(([v, t]) => el('option', { value: v }, t)));
// the JPG block grid: two round buttons in a box, not a select: the select's longer choice (Keep a little more (corner
// moves up and left)) needs 326 px and was cut to 294 at 360 px wide (2026-12-12); a button's words wrap
const fitRadio = (value, label) => el('label', { class: 'crop-radio' }, el('input', { type: 'radio', name: 'crop-fit', value, id: 'crop-fit-' + value, ...(value === 'grow' ? { checked: '' } : {}) }), ' ', el('span', {}, label));
const lfit = el('fieldset', { class: 'crop-fit', id: 'crop-fit' }, el('legend', {}, T.fitLabel), fitRadio('grow', T.fitGrow), fitRadio('shrink', T.fitShrink));
const fitValue = () => { const x = lfit.querySelector('input:checked'); return x ? x.value : 'grow'; };
const btn = (id, label, fn) => el('button', { id, type: 'button', class: 'btn small', onclick: fn }, label);
const turnRow = el('div', { class: 'crop-turn', role: 'group', 'aria-label': T.turnGroup },
  btn('rot-left', T.rotLeft, () => turn(OPS.rotLeft)), btn('rot-right', T.rotRight, () => turn(OPS.rotRight)),
  btn('flip-h', T.flipH, () => turn(OPS.flipH)), btn('flip-v', T.flipV, () => turn(OPS.flipV)), btn('crop-all', T.cropAll, () => { setRect(null); }));
const canvas = el('canvas', { class: 'crop-canvas', 'aria-hidden': 'true' });
const snap = el('div', { class: 'crop-snap', 'aria-hidden': 'true' });
const box = el('div', { id: 'crop-box', class: 'crop-box', tabindex: '0', role: 'group', 'aria-label': T.cropBox, 'aria-describedby': 'crop-info' },
  ...['nw', 'ne', 'sw', 'se'].map((h) => el('span', { class: 'crop-h ' + h, 'data-h': h })));
const stage = el('div', { class: 'crop-stage' }, canvas, snap, box);
// Room for what the file brings (the preview, the line under it, the number fields, the block grid), empty, from the
// choice until they are in, and then for what is left of it down to the Start band until the person's next press or key
// above it. They are drawn after reading, which for a big picture or a slow phone is more than half a second after the
// choice: drawn then, and scrolled into view in the same frame, they moved the Start band, the status line and what is
// under the tool box in view (layout shift 0.37 at 360 px and 0.14 at 1440 px with reading held 700 ms,
// improve/data/2026-12-12-cls-after-file). So the turn buttons, the aspect ratio and this room are shown and scrolled into
// view at the choice itself; the room is a screen high, so the Start band (held at the screen's bottom, style.css
// .run-bar sticky) and all under it are below its edge, and what the file brings is put in above the room, which gives up
// as much: nothing in view moves. The room is the last thing in the box (2026-12-12): it stood under the line below the
// preview and stayed there as an empty band under a picture wider than its shape (360 x 800, 1600 x 400: 319 px between
// the line and the number fields); now what is left of it ends at the Start band's top edge (fillRoom).
const room = el('div', { class: 'crop-room', 'aria-hidden': 'true', hidden: '' });
const info = el('p', { id: 'crop-info', class: 'hint crop-info', 'aria-live': 'polite' });
const nums = el('div', { class: 'crop-nums' }, lx, ly, lw, lh);
// the aspect ratio sits with the turn buttons above the preview, so both are on screen with it (live check 2026-11-30:
// below the number fields it was off the first screen at 1280 x 800 and 360 x 740)
const wrap = el('div', { class: 'crop', hidden: '' }, turnRow, el('label', { for: 'crop-ratio' }, T.ratio + ' ', ratio), stage, info, nums, lfit, room);
opts.append(wrap);

let refused = ''; // why the chosen file cannot be used, when that is known before Start
let S = null; // the chosen picture: { file, kind, w, h (stored), gw, gh, orient, bmp (preview), pscale }
// the room's height when it was taken (keepRoom); declared before the picker is made, which takes a file chosen while
// this script was loading at once (src/common.js filePicker)
let roomPx = 0;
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
const planFor = (r) => planJpeg({ w: S.w, h: S.h, gw: S.gw, gh: S.gh }, total(), r, fitValue());
const plan = () => (S.kind === 'jpeg' ? planFor(rect) : null);

// choosing reads the header and draws the preview (async); Start waits for the latest choice to be read
let choosing = Promise.resolve();
// the latest choice: what an earlier one reads after another file was chosen is dropped. Declared before the picker: a
// file chosen before this script loaded is handed to choose() while filePicker() runs (tests/e2e.cjs early pick)
let seq = 0;
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp', multiple: false, reorder: false, onChange: (files) => { choosing = choose(files[0]); } });
// the worker and the WebAssembly module are fetched once the page has loaded, so the tool also works offline afterwards
afterLoad(() => startWorker().catch(() => {}));
// the sentence of a JPEG refused from its header's size (over JPEG_MAX_PIXELS), before anything is decoded; null when not
const tooBigJpeg = (name, facts) => (facts.w * facts.h > JPEG_MAX_PIXELS ? fmt(T.errCropBigJpeg, { file: name, w: facts.w, h: facts.h }) : null);
// Every write of the choice's state (S, refused, the status line, the controls) after an await is the latest choice's
// only: a file whose header is read slowly and refused must not leave its reason on the file chosen after it (Start then
// threw it), nor its error hide that file's controls (review 2026-12-12; tests/e2e.cjs "a slow earlier choice")
async function choose(f) {
  if (f && S && S.file === f) return; // the same file again: keep the turns and the selection
  const my = ++seq;
  try { await chooseNow(f, my); } catch (e) {
    if (my !== seq) return;
    console.warn(e); S = null; wrap.hidden = true; refused = fmt(T.errCropChoose, { file: f ? f.name : '' }); setStatus(refused, 'err');
  }
}
async function chooseNow(f, my) {
  refused = '';
  // the links of an earlier Save belong to the picture chosen before: left under a new one (or under the reason a new one
  // was refused) they read as its result (2026-12-12, 360 px: "Download: wide-1600x400.jpg" under "x02.jpg is not a JPG")
  clearOutput();
  if (S && S.bmp) S.bmp.close();
  S = null; user = ID; rect = null; wrap.hidden = true; room.hidden = true; roomPx = 0; wrap.inert = false;
  if (!f) return;
  keepRoom();
  // the header (type, size, turn) is read from the first bytes, about 10 ms after the choice here (the next frame came at
  // 4 ms): the preview's box is put in then at the size the picture will have, empty until the picture is decoded
  const h = await readHead(f);
  if (my !== seq) return;
  if (h.refuse) { if (h.block) refused = h.refuse; setStatus(h.refuse, 'err'); }
  else showBox(f, h);
  if (!h.refuse) await decode(f, h, my);
  if (my !== seq) return;
  wrap.inert = false;
  if (!S) { wrap.hidden = true; room.hidden = true; roomPx = 0; } // refused: no controls, the reason on the status line
}
// the room: shown with the controls (not usable yet: inert) at the choice, and scrolled into view right after the
// shared code has put Start in view (src/common.js showStart, later in the same task)
function keepRoom() {
  stage.hidden = true; info.textContent = ''; info.hidden = true; nums.hidden = true; lfit.hidden = true; wrap.inert = true; wrap.hidden = false;
  roomPx = innerHeight; room.style.height = roomPx + 'px'; room.hidden = false; room.classList.add('wait');
  queueMicrotask(bringIntoView);
}
// what the file brings, put in above the room
function showControls(kind) { info.hidden = false; nums.hidden = false; lfit.hidden = kind !== 'jpeg'; wrap.hidden = false; }
// once they are in: the room keeps only what reaches the Start band's top edge, where the band stands while its own place
// is below the screen (sticky): what is past that edge goes without moving anything in view. A band that is not held
// (screens under 480 px high) is not moved: the room keeps its bottom edge there
function fillRoom() {
  if (!roomPx || room.hidden) return;
  room.classList.remove('wait');
  const bar = document.querySelector('.run-bar'), r = room.getBoundingClientRect();
  const end = bar && getComputedStyle(bar).position === 'sticky' ? Math.min(r.bottom, innerHeight - bar.getBoundingClientRect().height - (parseFloat(getComputedStyle(bar).marginTop) || 0)) : r.bottom;
  const rest = Math.floor(end - r.top);
  if (rest >= 1) { roomPx = rest; room.style.height = rest + 'px'; } else { room.hidden = true; roomPx = 0; }
}
{ const tool = wrap.closest('main > .tool') || document;
  // let go only for a press or key on what is above the room (the buttons, the picture), which does not move: what is
  // below it would move under the finger (the first tap on Start then missed it, 2026-12-12)
  for (const ev of ['pointerdown', 'keydown']) tool.addEventListener(ev, (e) => { if (roomPx && !wrap.inert && e.target instanceof Node && room.compareDocumentPosition(e.target) & Node.DOCUMENT_POSITION_PRECEDING && !e.target.contains(room)) { room.hidden = true; roomPx = 0; } }, true); }
// the preview's size: the longer side at most 1,600 px (the same numbers as createImageBitmap's resize in decode)
const previewSize = (w, h) => { const k = Math.min(1, 1600 / Math.max(w, h)); return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]; };
// the header: type, size and (JPG) turn and block grid; { refuse: the reason, block: Start refuses it too } when the file
// is refused. It writes nothing: what it found is put in by chooseNow for the latest choice only
async function readHead(f) {
  const type = await sniff(f);
  const kind = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  if (!kind) return { refuse: fmt(T.errCropType, { file: f.name }) };
  let facts = { orient: 1 };
  if (kind === 'jpeg') {
    for (let n = 1 << 16; ; n *= 4) { // the header is usually in the first 64 KB; big EXIF or XMP blocks can push it further
      facts = jpegFacts(new Uint8Array(await f.slice(0, n).arrayBuffer()));
      if (facts || n >= f.size) break;
    }
    if (!facts) return { refuse: fmt(T.errCropJpeg, { file: f.name }), block: true };
    // refused from the header alone, before the browser decodes anything: a header can declare a huge size
    const big = tooBigJpeg(f.name, facts);
    if (big) return { refuse: big, block: true };
    if (facts.precision !== 8 || facts.arith || facts.lossless) return { refuse: fmt(T.errCropJpeg, { file: f.name }), block: true };
  }
  let w = facts.w, h = facts.h;
  try {
    if (kind === 'png') { const v = new DataView(await f.slice(16, 24).arrayBuffer()); w = v.getUint32(0); h = v.getUint32(4); }
    if (kind === 'webp') { const probe = await createImageBitmap(f, { imageOrientation: 'none' }); w = probe.width; h = probe.height; probe.close(); }
  } catch { w = h = 0; } // (no size: no preview, decode says so)
  return { kind, facts, w, h };
}
// the controls and the preview's box at its own size, empty (style.css .crop-canvas background) until decode draws in it;
// the selection, the numbers and the line under it work from the header's numbers already
function showBox(f, { kind, facts, w, h }) {
  if (!w || !h) return; // (no size known: decode puts the controls in)
  S = { file: f, kind, w, h, gw: facts.gw || 1, gh: facts.gh || 1, orient: facts.orient || 1, orientUnread: !!facts.orientUnread, bmp: null, pscale: previewSize(w, h)[0] / w, early: true };
  stage.hidden = false; showControls(kind); wrap.inert = false;
  draw(); setRect(null); fillRoom();
}
// the file as the preview decodes it: a JPEG or PNG without its Exif (src/crop-engine.js exifParts), read from the first
// 64 KB, then four times more each time until the scan or the first IDAT is reached (a WebP as it is: neither browser
// turned one by its Exif)
async function storedCopy(f, kind) {
  if (kind === 'webp') return f;
  for (let n = 1 << 16; ; n *= 4) {
    const parts = exifParts(new Uint8Array(await f.slice(0, Math.min(n, f.size)).arrayBuffer()));
    if (parts) return parts.length ? withoutParts(f, parts, f.type) : f;
    if (n >= f.size) return f;
  }
}
async function decode(f, { kind, facts, w, h }, my) {
  startWorker().catch(() => {}); // fetched now so the run does not wait for it
  let bmp = null;
  try {
    if (!w || !h) throw new Error('no size');
    const [pw, ph] = previewSize(w, h);
    // the stored pixels, which draw() turns as the saved file is turned: decoded from a copy without the parts browsers
    // turn a picture by (src/crop-engine.js exifParts; asked with imageOrientation 'none', Chromium 128 and Chrome 143
    // still turned a JPEG, so the preview was turned twice while the saved file was right, 2026-12-20)
    bmp = await createImageBitmap(await storedCopy(f, kind), { resizeWidth: pw, resizeHeight: ph, resizeQuality: 'medium' });
  } catch { bmp = null; }
  if (my !== seq) { if (bmp) bmp.close(); return; }
  // no preview: a PNG or WebP stops here; a JPG can still be turned (and libjpeg says whether it is damaged)
  if (!bmp && kind !== 'jpeg') { S = null; setStatus(fmt(T.errCropPreview, { file: f.name }), 'err'); return; }
  const kept = S && S.early; // the box is in already, and the person may have turned it or drawn a selection: both stay
  if (kept) { S.bmp = bmp; if (bmp) S.pscale = bmp.width / w; }
  else S = { file: f, kind, w: facts.w || w, h: facts.h || h, gw: facts.gw || 1, gh: facts.gh || 1, orient: facts.orient || 1, orientUnread: !!facts.orientUnread, bmp, pscale: bmp ? bmp.width / w : 1 };
  stage.hidden = !S.bmp; showControls(kind); draw();
  if (kept) place(); else setRect(null);
  fillRoom();
  if (!S.bmp) info.textContent = fmt(T.errCropPreview, { file: f.name }) + ' ' + info.textContent;
}
// Once a picture is chosen, the turn buttons, the aspect ratio and the preview are scrolled on screen together, above
// the Start band (live check 2026-11-30: on a 360 x 740 phone the preview began below the first screen, at 1280 x 800
// its lower 150 px were cut off). Only the page scrolls; focus stays where the user left it.
// (At the choice the room stands where the preview and the controls will be. The tool box is held down to the bottom of
// the screen as it is after the scroll, as src/common.js holdBelow does at the choice: what is under the box stays out of
// view.)
function bringIntoView() {
  if (wrap.hidden) return;
  const top = wrap.getBoundingClientRect().top, bottom = (stage.hidden ? room : stage).getBoundingClientRect().bottom; // (at the choice: the room)
  const bar = document.querySelector('.run-bar'), end = Math.min(innerHeight, bar ? bar.getBoundingClientRect().top : innerHeight);
  if (!(top < 0 || bottom > end)) return;
  const by = top - 8, tool = wrap.closest('main > .tool');
  if (tool) {
    const r = tool.getBoundingClientRect(), want = Math.ceil(innerHeight + by - r.top);
    if (want > r.height && want > (parseFloat(tool.style.getPropertyValue('--hold')) || 0)) tool.style.setProperty('--hold', want + 'px');
  }
  scrollBy(0, by);
}
// (before the picture is decoded, showBox: the canvas gets its size only, and nothing of the picture chosen before)
function draw() {
  if (!S.bmp && !S.early) return;
  const [W, H] = dims(); const s = S.pscale;
  canvas.width = Math.max(1, Math.round(W * s)); canvas.height = Math.max(1, Math.round(H * s));
  const g = canvas.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
  if (S.bmp) drawTurned(g, S.bmp, total());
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
lfit.addEventListener('change', () => { if (S) { place(); describe(); } });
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
    const r = await new Promise((res) => { waiting.set(id, res); worker.postMessage({ id, file: f, kind: S.kind, op: S.kind === 'jpeg' ? user : total(), rect, fit: fitValue() }); });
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
