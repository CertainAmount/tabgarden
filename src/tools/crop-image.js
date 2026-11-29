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
const info = el('p', { id: 'crop-info', class: 'hint crop-info', 'aria-live': 'polite' });
const wrap = el('div', { class: 'crop', hidden: '' }, turnRow, stage, info, el('div', { class: 'crop-nums' }, lx, ly, lw, lh), el('label', { for: 'crop-ratio' }, T.ratio + ' ', ratio), lfit);
opts.append(wrap);

let refused = ''; // why the chosen file cannot be used, when that is known before Start
let S = null; // the chosen picture: { file, kind, w, h (stored), gw, gh, orient, bmp (preview), pscale }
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
const plan = () => (S.kind === 'jpeg' ? planJpeg({ w: S.w, h: S.h, gw: S.gw, gh: S.gh }, total(), rect, fit.value) : null);

// choosing reads the header and draws the preview (async); Start waits for the latest choice to be read
let choosing = Promise.resolve();
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp', multiple: false, reorder: false, onChange: (files) => { choosing = choose(files[0]).catch(() => {}); } });
// the worker and the WebAssembly module are fetched once the page has loaded, so the tool also works offline afterwards
afterLoad(() => startWorker().catch(() => {}));
async function choose(f) {
  if (f && S && S.file === f) return; // the same file again: keep the turns and the selection
  refused = '';
  if (S && S.bmp) S.bmp.close();
  S = null; user = ID; rect = null; wrap.hidden = true;
  if (!f) return;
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
    if (facts.w * facts.h > JPEG_MAX_PIXELS) { refused = fmt(T.errCropBigJpeg, { file: f.name, w: facts.w, h: facts.h }); setStatus(refused, 'err'); return; }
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
    S = { file: f, kind, w, h, gw: facts.gw || 1, gh: facts.gh || 1, orient: facts.orient || 1, bmp, pscale: bmp.width / w };
  } catch {
    // no preview: a PNG or WebP stops here; a JPG can still be turned (and libjpeg says whether it is damaged)
    if (kind !== 'jpeg') { setStatus(fmt(T.errCropPreview, { file: f.name }), 'err'); return; }
    S = { file: f, kind, w: facts.w, h: facts.h, gw: facts.gw, gh: facts.gh, orient: facts.orient, bmp: null, pscale: 1 };
  }
  lfit.hidden = kind !== 'jpeg';
  stage.hidden = !S.bmp; wrap.hidden = false; draw(); setRect(null);
  if (!S.bmp) info.textContent = fmt(T.errCropPreview, { file: f.name }) + ' ' + info.textContent;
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
function setRect(r, anchor) {
  const [W, H] = dims();
  rect = r ? clampRect(r, anchor) : null;
  if (rect && !rect.x && !rect.y && rect.w === W && rect.h === H) rect = null;
  const v = rect || { x: 0, y: 0, w: W, h: H };
  ix.value = v.x; iy.value = v.y; iw.value = v.w; ih.value = v.h; ix.max = W - 1; iy.max = H - 1; iw.max = W; ih.max = H;
  place(); describe();
}
function place() {
  const [W, H] = dims(); const v = rect || { x: 0, y: 0, w: W, h: H };
  const k = canvas.clientWidth / W || 0; const put = (e, r) => Object.assign(e.style, { left: r.x * k + 'px', top: r.y * k + 'px', width: r.w * k + 'px', height: r.h * k + 'px' });
  put(box, v);
  const p = plan(); snap.hidden = !(p && !p.error && rect && (p.x !== v.x || p.y !== v.y || p.w !== v.w || p.h !== v.h));
  if (!snap.hidden) put(snap, p);
}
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
  } else parts.push(fmt(T.cropExact, { w: v.w, h: v.h }));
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
// dragging: inside the selection moves it, a corner resizes it, anywhere else on the picture draws a new one
stage.addEventListener('pointerdown', (e) => {
  if (!S || e.button) return;
  const [W, H] = dims(); const k = W / canvas.clientWidth; const at = canvas.getBoundingClientRect();
  const pt = (ev) => [(ev.clientX - at.left) * k, (ev.clientY - at.top) * k];
  const [x0, y0] = pt(e); const start = { ...(rect || { x: 0, y: 0, w: W, h: H }) }; const h = e.target.dataset.h;
  const mode = h || (e.target === box ? 'move' : 'new');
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
      if (r.plan.extra[0] || r.plan.extra[1]) note(fmt(T.noteGrew, { l: r.plan.extra[0], t: r.plan.extra[1] }));
      if (r.plan.cut.some(Boolean)) note(fmt(T.noteShrunk, { l: r.plan.cut[0], t: r.plan.cut[1], r: r.plan.cut[2], b: r.plan.cut[3] }));
      if ([...r.plan.hidden, ...r.plan.hiddenColour].some(Boolean)) note(fmt(T.noteHidden, { r: Math.max(r.plan.hidden[0], r.plan.hiddenColour[0]), b: Math.max(r.plan.hidden[1], r.plan.hiddenColour[1]) }));
      if (r.plan.dropped[0] || r.plan.dropped[1]) note(fmt(T.noteDropped, { r: r.plan.dropped[0], b: r.plan.dropped[1] }));
    }
    if (S.kind === 'webp') note(ext === 'webp' ? T.noteWebp : T.noteWebpPng);
    if (S.kind === 'webp' && r.blob.size > f.size) note(fmt(T.noteWebpGrew, { before: humanSize(f.size), after: humanSize(r.blob.size) }));
    if (r.left && r.left.length) note(fmt(T.noteLeftOut, { list: r.left.join(', ') }));
    addDownload(r.blob, `${baseName(f.name)}-${r.w}x${r.h}.${ext}`);
  });
}));
