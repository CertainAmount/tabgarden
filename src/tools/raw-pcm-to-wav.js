import { T, el, fmt, filePicker, run, addDownload, UserError, afterLoad } from '../common.js';
import { workerJobs, progressLine, newest } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { TYPES, LIMITS, SIZES, SMOOTH, planWav, decode, rateFromName, clock } from '../raw-pcm.js';

// Raw PCM to WAV. One file with no header is chosen; the worker (src/raw-pcm-worker.js) reads pieces of it and ranks
// every reading (sample type, channels) by how smooth it is; the best one is set in the boxes, and the sample rate is
// taken from the file's name when it holds one. The whole file is then drawn with that reading (counted, with Stop),
// and a part of it is ready to play: each change to a box plays the same part read the new way. Save writes a WAV: the
// header, then the file's bytes as they are (a slice of the file, no copy), or, for big-endian and signed 8-bit samples,
// the bytes changed in the worker a piece at a time (counted, with Stop). Text from the file's name reaches the page as
// textContent only.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const QUIET = 120000;
const opts = document.getElementById('options');
const jobs = workerJobs(import.meta.resolve('../raw-pcm-worker.js'), { quiet: QUIET });
afterLoad(() => jobs.warm());
const ask = newest();

// ---------- words ----------
const KINDS = ['u8', 's8', 's16', 's24', 's32', 'f32', 'ulaw', 'alaw']; // the type box; 16 bits and up take an order
const typeOf = (kind, order) => (TYPES[kind] ? kind : kind + order);
const kindOf = (type) => (TYPES[type].bytes > 1 ? type.slice(0, -2) : type);
const orderOf = (type) => (TYPES[type].bytes > 1 ? type.slice(-2) : 'le');
const chName = (n) => (n === 1 ? T.pcmMono : n === 2 ? T.pcmStereo : fmt(T.pcmChannelsN, { n: num(n) }));
const readingName = (type, ch) => `${T.pcmKind[kindOf(type)]}${TYPES[type].bytes > 1 ? `, ${T.pcmOrder[orderOf(type)]}` : ''}, ${chName(ch)}`;
const time = clock;
const score = (v) => (v < 0.01 ? v.toFixed(4) : v < 10 ? v.toFixed(3) : v.toFixed(1));
// a refusal of the boxes or of the file, in words (codes of src/raw-pcm.js RawError and of the worker runner)
function why(e, name) {
  const i = (e && e.info) || {}, v = { file: name };
  switch (e && e.code) {
    case 'empty': return i.size ? fmt(T.pcmShort, { ...v, n: num(i.size - i.skip), frame: num(i.frame) }) : fmt(T.pcmEmpty, v);
    case 'skip': return Number.isInteger(i.skip) && i.skip >= 0 ? fmt(T.pcmSkipPast, { ...v, skip: num(i.skip), size: num(i.size) }) : T.pcmSkipWhole;
    case 'rate': return Number.isFinite(i.rate) && i.rate > LIMITS.rateMax ? fmt(T.pcmRateHigh, { max: num(LIMITS.rateMax) }) : fmt(T.pcmRateLow, { min: num(LIMITS.rateMin) });
    case 'channels': return fmt(T.pcmChannelsOut, { max: num(LIMITS.channels) });
    case 'too-big': return fmt(T.pcmTooBig, { ...v, total: num(i.total), size: num(i.size), limit: num(i.limit) });
    case 'time': return fmt(T.pcmTime, { ...v, minutes: num(QUIET / 60000) });
    case 'engine': return fmt(T.pcmEngine, v);
    case 'crashed': return fmt(T.pcmCrashed, v);
    default: return fmt(T.pcmUnreadable, v);
  }
}

// ---------- the state ----------
let file = null;
const FIRST = { type: 's16le', channels: 1, rate: 44100, skip: 0 };
let reading = { ...FIRST };
let rateSaid = '';         // how the rate was set: from the name, G.711, or a first value
let rateFrom = '';         // name, g711, first, typed or picked: a change of type then says whether the G.711 rate still fits
let estimates = [];        // the readings ranked when the file was chosen
let picture = null;        // { min, max, frames, key } of the whole file for the reading of `key`
let drawing = null;        // { ctrl } while the whole file is read for the picture
let from = 0;              // where the part played starts, in seconds
let looking = null;        // the reading of the file just chosen (Save WAV pressed meanwhile waits for it)
let boxError = '';         // the sentence of a value in the boxes that was refused: Save WAV says it too, and saves nothing
const LAW = ['ulaw', 'alaw'];
const keyOf = (r) => `${r.type}/${r.channels}/${r.skip}`;

// ---------- the boxes ----------
let ui = null;
function boxes() {
  const type = el('select', { id: 'pcm-type' }, ...KINDS.map((k) => el('option', { value: k }, T.pcmKind[k])));
  const order = el('select', { id: 'pcm-order' }, el('option', { value: 'le' }, T.pcmOrder.le), el('option', { value: 'be' }, T.pcmOrder.be));
  const ch = el('select', { id: 'pcm-ch' }, ...Array.from({ length: LIMITS.channels }, (_, k) => el('option', { value: String(k + 1) }, k === 0 ? `1 · ${T.pcmMono}` : k === 1 ? `2 · ${T.pcmStereo}` : String(k + 1))));
  const rate = el('input', { type: 'number', id: 'pcm-rate', min: String(LIMITS.rateMin), max: String(LIMITS.rateMax), step: '1', inputmode: 'numeric', 'aria-describedby': 'pcm-rate-said' });
  const skip = el('input', { type: 'number', id: 'pcm-skip', min: '0', step: '1', inputmode: 'numeric' });
  const presets = el('div', { class: 'pcm-presets', role: 'group', 'aria-label': T.pcmPresets },
    ...T.pcmPresetList.map(([hz, label]) => el('button', { type: 'button', class: 'btn small pcm-preset', 'data-rate': String(hz), 'aria-pressed': 'false' }, label)));
  const rateSaidEl = el('p', { class: 'hint pcm-rate-said', id: 'pcm-rate-said' });
  const said = el('p', { class: 'pcm-said', id: 'pcm-said', 'aria-live': 'polite' });
  const bad = el('p', { class: 'cx-err pcm-bad', id: 'pcm-bad', role: 'alert', hidden: '' });
  const est = el('div', { class: 'pcm-est', id: 'pcm-est' });
  const play = el('button', { type: 'button', class: 'btn pcm-play', id: 'pcm-play', 'aria-pressed': 'false' }, T.pcmPlay);
  const at = el('input', { type: 'range', id: 'pcm-from', min: '0', max: '0', step: '0.1', value: '0', 'aria-label': T.pcmFromLabel, 'aria-describedby': 'pcm-at' });
  const atSaid = el('span', { class: 'hint pcm-at', id: 'pcm-at' });
  const canvas = el('canvas', { class: 'pcm-canvas', id: 'pcm-canvas', role: 'img', 'aria-label': T.pcmPictureLabel });
  const wave = el('div', { class: 'pcm-wave', id: 'pcm-wave' }, canvas);
  // events of boxes that are no longer the current ones (a new file chosen meanwhile: a change sent as a box leaves) do nothing
  const mine = (f) => (...a) => { if (ui && ui.box === box && file) f(...a); };
  const box = el('div', { class: 'pcm', id: 'pcm' },
    est,
    el('fieldset', { class: 'pcm-form' }, el('legend', {}, T.pcmLegend),
      el('label', {}, T.pcmTypeLabel + ' ', type), el('label', {}, T.pcmOrderLabel + ' ', order), el('label', {}, T.pcmChLabel + ' ', ch),
      el('div', { class: 'pcm-rate' }, el('label', {}, T.pcmRateLabel + ' ', rate, ' Hz'), presets, rateSaidEl),
      el('label', {}, T.pcmSkipLabel + ' ', skip)),
    said, bad,
    el('div', { class: 'pcm-listen' }, play, el('label', { class: 'pcm-from' }, el('span', {}, T.pcmFromLabel), at), atSaid),
    wave);
  type.addEventListener('change', mine(() => set({ type: typeOf(type.value, order.value) })));
  order.addEventListener('change', mine(() => set({ type: typeOf(type.value, order.value) })));
  ch.addEventListener('change', mine(() => set({ channels: Number(ch.value) })));
  rate.addEventListener('change', mine(() => { const v = Number(rate.value); set({ rate: Number.isFinite(v) ? Math.round(v) : NaN }, T.pcmRateTyped); }));
  skip.addEventListener('change', mine(() => { const v = Number(skip.value); set({ skip: skip.value.trim() === '' ? 0 : Number.isFinite(v) ? Math.round(v) : NaN }); }));
  presets.addEventListener('click', mine((e) => { const b = e.target.closest('button[data-rate]'); if (b) set({ rate: Number(b.dataset.rate) }, T.pcmRatePreset); }));
  play.addEventListener('click', mine(() => (playing ? stopPlaying() : listen())));
  at.addEventListener('input', mine(() => { from = Number(at.value); sayAt(); if (playing) listen(); else drawPicture(); }));
  canvas.addEventListener('click', mine((e) => {
    const r = canvas.getBoundingClientRect(), d = seconds();
    if (!d || !r.width) return;
    from = Math.max(0, Math.min(d, ((e.clientX - r.left) / r.width) * d));
    at.value = String(from); sayAt(); if (playing) listen(); else drawPicture();
  }));
  return { box, type, order, ch, rate, skip, presets, rateSaidEl, said, bad, est, play, at, atSaid, canvas, wave };
}
// the boxes show the reading in use
function show() {
  const r = reading;
  ui.type.value = kindOf(r.type); ui.order.value = orderOf(r.type); ui.order.disabled = TYPES[r.type].bytes === 1;
  ui.ch.value = String(r.channels); ui.rate.value = String(r.rate); ui.skip.value = String(r.skip);
  for (const b of ui.presets.children) b.setAttribute('aria-pressed', String(Number(b.dataset.rate) === r.rate));
  ui.rateSaidEl.textContent = rateSaid;
}
const seconds = () => { try { return planWav(file.size, reading).seconds; } catch { return 0; } };
function sayAt() {
  const d = seconds();
  ui.at.max = String(Math.max(0, d)); ui.at.value = String(Math.min(from, d));
  ui.atSaid.textContent = fmt(T.pcmAt, { at: time(Math.min(from, d)), all: time(d) });
}

// a change to the boxes: checked, said, the picture drawn again when the bytes are read another way, the part played again
function set(change, how) {
  const next = { ...reading, ...change };
  if ('rate' in change && how) { rateSaid = fmt(how, { rate: num(next.rate) }); rateFrom = 'chosen'; }
  else if ('type' in change && rateFrom === 'g711' && !LAW.includes(next.type)) { rateSaid = fmt(T.pcmRateG711Other, { rate: num(next.rate) }); rateFrom = 'g711-other'; }
  else if ('type' in change && rateFrom === 'g711-other' && LAW.includes(next.type)) { rateSaid = T.pcmRateG711; rateFrom = 'g711'; }
  let plan;
  try { plan = planWav(file.size, next); } catch (e) {
    ui.bad.hidden = false; ui.bad.textContent = boxError = why(e, file.name);
    stopPlaying(); show(); ui.rate.value = String(next.rate); ui.skip.value = String(next.skip);
    return;
  }
  ui.bad.hidden = true; ui.bad.textContent = boxError = '';
  const before = keyOf(reading);
  reading = next;
  show(); markEstimates(); sayReading(plan); sayAt();
  if (keyOf(reading) !== before) drawWhole();
  else drawPicture();
  if (playing) listen();
}
function sayReading(plan) {
  const lines = [fmt(T.pcmReading, { what: readingName(reading.type, reading.channels), rate: num(reading.rate), d: time(plan.seconds), frames: num(plan.frames) })];
  if (reading.skip) lines.push(fmt(T.pcmSkipped, { n: num(reading.skip) }));
  if (plan.dropped) lines.push(fmt(plan.dropped === 1 ? T.pcmDropped1 : T.pcmDropped, { n: num(plan.dropped), frame: num(plan.frameBytes) }));
  if (reading.channels > 2) lines.push(T.pcmMixed);
  ui.said.textContent = lines.join(' ');
}

// ---------- the estimates ----------
function drawEstimates() {
  const top = estimates.slice(0, 3);
  if (!top.length) { ui.est.replaceChildren(el('p', { class: 'hint', id: 'pcm-est-none' }, T.pcmNoEstimate)); return; }
  const items = top.map((x, k) => {
    const use = el('button', { type: 'button', class: 'btn small pcm-use', 'data-k': String(k), 'aria-label': fmt(T.pcmUseLabel, { k: k + 1, what: readingName(x.type, x.channels) }) }, T.pcmUse);
    use.addEventListener('click', () => set({ type: x.type, channels: x.channels }));
    return el('li', { class: 'pcm-est-item' }, el('span', { class: 'pcm-est-what' }, readingName(x.type, x.channels)), ' ', el('span', { class: 'hint pcm-est-score' }, fmt(T.pcmScore, { s: score(x.score) })), ' ', use);
  });
  const kids = [el('p', { class: 'pcm-est-head' }, T.pcmEstHead), el('ol', { class: 'pcm-est-list', id: 'pcm-est-list' }, ...items), el('p', { class: 'hint pcm-est-note' }, T.pcmEstNote)];
  if (top[0].score >= SMOOTH) kids.push(el('p', { class: 'cx-err pcm-est-rough', id: 'pcm-est-rough' }, T.pcmRough));
  ui.est.replaceChildren(...kids);
  markEstimates();
}
function markEstimates() {
  if (!ui) return;
  for (const li of ui.est.querySelectorAll('.pcm-est-item')) {
    const b = li.querySelector('.pcm-use'), k = Number(b.dataset.k), x = estimates[k], on = x.type === reading.type && x.channels === reading.channels;
    li.classList.toggle('on', on);
    b.textContent = on ? T.pcmInUse : T.pcmUse;
    b.setAttribute('aria-label', fmt(on ? T.pcmInUseLabel : T.pcmUseLabel, { k: k + 1, what: readingName(x.type, x.channels) })); // (the name starts with the words shown)
  }
}

// ---------- the picture of the whole file ----------
async function drawWhole() {
  if (drawing) { drawing.ctrl.abort(); jobs.stop(); drawing = null; }
  picture = null;
  ui.wave.classList.remove('drawn');
  drawPicture();
  const mine = { ctrl: new AbortController() }, r = { ...reading }, f = file;
  drawing = mine;
  const line = progressLine({ id: 'pcm-progress', stopId: 'pcm-stop', stopLabel: T.pcmStop, stopClass: 'btn small', boxClass: 'pcm-busy', onStop: () => { mine.ctrl.abort(); jobs.stop(); } });
  ui.wave.after(line.box);
  const total = num(Math.ceil((f.size - r.skip) / MB));
  line.say(fmt(T.pcmDrawing, { done: '0', total }), true);
  let res;
  try {
    res = await jobs.work({ type: 'overview', file: f, skip: r.skip, kind: r.type, channels: r.channels }, { onProgress: (p) => {
      if (drawing === mine) line.say(fmt(T.pcmDrawing, { done: num(Math.floor(p.done / MB)), total: num(Math.ceil(p.total / MB)) }), p.done >= p.total, { done: p.done, total: p.total, step: 'overview' });
    } });
  } finally { line.end(); }
  if (drawing !== mine) return;
  drawing = null;
  if (res.error && res.error.code === 'stopped') { ui.wave.classList.add('drawn', 'stopped'); setWaveNote(T.pcmDrawStopped, 'pcm-stopped'); return; }
  if (res.error) { ui.wave.classList.add('drawn'); setWaveNote(why(res.error, f.name), 'pcm-draw-error'); return; }
  picture = { ...res.overview, key: keyOf(r) };
  ui.wave.classList.remove('stopped'); ui.wave.classList.add('drawn');
  setWaveNote(res.overview.bad ? fmt(T.pcmBadValues, { n: num(res.overview.bad) }) : '', 'pcm-wave-note');
  // the first sound: where the part played starts when the file begins with silence (only before the person moved it)
  if (from === 0 && !firstMoved) {
    const cols = picture.min.length, d = seconds();
    for (let c = 0; c < cols; c++) if (picture.max[c] - picture.min[c] > 0.01) { from = c && d ? (c / cols) * d : 0; break; }
    if (from) { firstMoved = true; sayAt(); ui.atSaid.textContent += ' ' + T.pcmFirstSound; }
  }
  drawPicture();
}
let firstMoved = false;
function setWaveNote(text, id) {
  let p = document.getElementById('pcm-wave-say');
  if (!p) { p = el('p', { class: 'hint pcm-wave-say', id: 'pcm-wave-say', 'aria-live': 'polite' }); ui.wave.after(p); }
  p.textContent = text; p.dataset.what = id;
}
function drawPicture() {
  const c = ui.canvas, w = Math.max(1, Math.round(c.clientWidth * (devicePixelRatio || 1))), h = Math.max(1, Math.round(c.clientHeight * (devicePixelRatio || 1)));
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  const g = c.getContext('2d'), css = getComputedStyle(document.documentElement);
  g.clearRect(0, 0, w, h);
  g.fillStyle = css.getPropertyValue('--line').trim() || '#ddd';
  g.fillRect(0, Math.floor(h / 2), w, 1);
  const d = seconds();
  if (d) { // the part played
    const a = (Math.min(from, d) / d) * w, b = (Math.min(d, from + listenSeconds()) / d) * w;
    g.fillStyle = css.getPropertyValue('--soft').trim() || '#f4f6fa';
    g.fillRect(a, 0, Math.max(1, b - a), h);
  }
  if (!picture || picture.key !== keyOf(reading)) return;
  g.fillStyle = css.getPropertyValue('--accent').trim() || '#2563eb';
  const cols = picture.min.length;
  for (let x = 0; x < w; x++) {
    const c0 = Math.floor((x * cols) / w), c1 = Math.max(c0 + 1, Math.floor(((x + 1) * cols) / w));
    let lo = 0, hi = 0;
    for (let k = c0; k < c1 && k < cols; k++) { lo = Math.min(lo, picture.min[k]); hi = Math.max(hi, picture.max[k]); }
    const y0 = Math.round((1 - hi) * (h / 2)), y1 = Math.round((1 - lo) * (h / 2));
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}
addEventListener('resize', () => { if (ui && ui.box.isConnected) drawPicture(); });

// ---------- listening ----------
// One AudioContext; the part played is read from the file (Blob.slice), decoded here and played through an
// AudioBuffer at the chosen rate: more than 2 channels are mixed into one.
let ac = null, playing = null;
const listenSeconds = () => Math.min(SIZES.listenSeconds, SIZES.listenSamples / (reading.rate * reading.channels)); // samples of every channel read: 32 channels of 32 bits read 24 MB at most
function stopPlaying() {
  if (!playing) return;
  const p = playing; playing = null;
  try { p.src.stop(); } catch { /* ended */ }
  if (ui) { ui.play.textContent = T.pcmPlay; ui.play.setAttribute('aria-pressed', 'false'); }
}
async function listen() {
  const r = { ...reading }, f = file;
  let plan;
  try { plan = planWav(f.size, r); } catch { return; }
  const want = Math.min(plan.frames, Math.ceil(listenSeconds() * r.rate)), start = Math.min(Math.floor(from * r.rate), Math.max(0, plan.frames - want));
  const bytes = new Uint8Array(await f.slice(r.skip + start * plan.frameBytes, r.skip + (start + want) * plan.frameBytes).arrayBuffer());
  if (f !== file || keyOf(r) !== keyOf(reading) || r.rate !== reading.rate) return; // changed meanwhile: that change plays
  const x = decode(bytes, r.type, r.channels, want), out = Math.min(2, r.channels) === 2 && r.channels === 2 ? 2 : 1;
  let buf;
  try {
    ac ||= new AudioContext();
    buf = ac.createBuffer(out, Math.max(1, want), r.rate);
  } catch { ui.bad.hidden = false; ui.bad.textContent = fmt(T.pcmNoPlay, { rate: num(r.rate) }); return; }
  const clean = (v) => (v >= -1 && v <= 1 ? v : v > 1 ? 1 : v < -1 ? -1 : 0); // a float past full scale or not a number: not played as it is
  if (out === 2) for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < want; i++) d[i] = clean(x[i * 2 + c]); }
  else { const d = buf.getChannelData(0), n = r.channels; for (let i = 0; i < want; i++) { let s = 0; for (let c = 0; c < n; c++) s += clean(x[i * n + c]); d[i] = s / n; } }
  if (ac.state === 'suspended') await ac.resume().catch(() => {});
  if (playing) { try { playing.src.stop(); } catch { /* ended */ } }
  const src = ac.createBufferSource();
  src.buffer = buf; src.connect(ac.destination);
  playing = { src };
  src.onended = () => { if (playing && playing.src === src) stopPlaying(); };
  src.start();
  ui.play.textContent = T.pcmStopPlaying; ui.play.setAttribute('aria-pressed', 'true');
  document.documentElement.dataset.pcmPlayed = String(Number(document.documentElement.dataset.pcmPlayed || 0) + 1); // (the e2e sees a part was played)
  drawPicture();
}

// ---------- choosing a file ----------
async function open(f) {
  const current = ask();
  stopPlaying();
  if (drawing) { drawing.ctrl.abort(); jobs.stop(); drawing = null; }
  // every state of the file before goes: a Save WAV pressed after a Stop or an error has no reading to save (review 2026-12-16:
  // the boxes of the file before were kept, and its reading saved the new file)
  file = f || null; picture = null; estimates = []; from = 0; firstMoved = false; boxError = '';
  ui = null; reading = { ...FIRST }; rateSaid = ''; rateFrom = '';
  if (!file) { opts.replaceChildren(); return; }
  if (!file.size) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'pcm-error' }, fmt(T.pcmEmpty, { file: file.name }))); return; }
  const line = progressLine({ id: 'pcm-progress', stopId: 'pcm-stop', stopLabel: T.pcmStop, stopClass: 'btn small', boxClass: 'pcm-busy', onStop: () => jobs.stop() });
  opts.replaceChildren(line.box);
  line.say(fmt(T.pcmLooking, { file: file.name }), true);
  const look = looking = jobs.work({ type: 'look', file, skip: 0 });
  const res = await look;
  if (looking === look) looking = null;
  line.end();
  if (!current()) return;
  if (res.error && res.error.code === 'stopped') { opts.replaceChildren(el('p', { class: 'cx-err', id: 'pcm-error' }, T.pcmLookStopped)); return; }
  if (res.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'pcm-error' }, why(res.error, file.name))); return; }
  estimates = res.readings;
  const best = estimates[0] || { type: 's16le', channels: 1 };
  const named = rateFromName(file.name);
  const law = LAW.includes(best.type);
  if (named) { reading = { type: best.type, channels: best.channels, rate: named.rate, skip: 0 }; rateSaid = fmt(T.pcmRateName, { rate: num(named.rate), text: named.text }); rateFrom = 'name'; }
  else if (law) { reading = { type: best.type, channels: best.channels, rate: 8000, skip: 0 }; rateSaid = T.pcmRateG711; rateFrom = 'g711'; }
  else { reading = { type: best.type, channels: best.channels, rate: FIRST.rate, skip: 0 }; rateSaid = fmt(T.pcmRateFirst, { rate: num(FIRST.rate) }); rateFrom = 'first'; } // (each file starts here, not at the rate of the file before)
  ui = boxes();
  opts.replaceChildren(ui.box);
  drawEstimates();
  set({});
  drawWhole();
  ui.play.focus({ preventScroll: true });
}
filePicker({ accept: '.raw,.pcm,.bin,.dat,.sln,.l16,.ul,.ulaw,.al,.alaw,.u8,.s8,.s16,.s24,.s32,.f32,audio/x-raw,application/octet-stream', multiple: false, reorder: false, skipped: T.pcmSkippedType, onChange: (files) => { open((files || [])[0]); } });

// ---------- saving ----------
const outName = (name, r) => `${fileStem(name, { ext: /\.[A-Za-z0-9]{1,5}$/ })}-${r.type}-${r.channels}ch-${r.rate}hz.wav`;
let saving = null;
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  if (!file) throw new UserError(T.pcmNeed);
  if (looking) await looking; // chosen a moment ago: the boxes come with the end of the reading
  if (!ui) throw new UserError(document.getElementById('pcm-error')?.textContent || T.pcmNeed);
  if (boxError) throw new UserError(boxError); // the boxes hold a value that was refused: the reading before it is not saved in its place
  const r = { ...reading }, f = file;
  let plan;
  try { plan = planWav(f.size, r); } catch (e) { throw new UserError(why(e, f.name)); }
  stopPlaying();
  let blob;
  if (plan.format.change === 'none') blob = new Blob([plan.head, f.slice(r.skip, r.skip + plan.audio), ...(plan.pad ? [new Uint8Array(1)] : [])], { type: 'audio/wav' });
  else {
    const ctrl = new AbortController();
    saving = ctrl;
    const line = progressLine({ id: 'pcm-progress', stopId: 'pcm-stop', stopLabel: T.pcmStop, stopClass: 'btn small', boxClass: 'pcm-busy', onStop: () => { ctrl.abort(); jobs.stop(); } });
    ui.box.append(line.box);
    const total = num(Math.ceil(plan.audio / MB));
    line.say(fmt(T.pcmWriting, { done: '0', total }), true);
    let res;
    try {
      if (drawing) { drawing.ctrl.abort(); jobs.stop(); drawing = null; ui.wave.classList.add('drawn', 'stopped'); setWaveNote(T.pcmDrawStopped, 'pcm-stopped'); }
      res = await jobs.work({ type: 'write', file: f, kind: r.type, channels: r.channels, plan: { head: plan.head, skip: r.skip, audio: plan.audio, pad: plan.pad, format: plan.format } }, { onProgress: (p) => {
        line.say(fmt(T.pcmWriting, { done: num(Math.floor(p.done / MB)), total: num(Math.ceil(p.total / MB)) }), p.done >= p.total, { done: p.done, total: p.total, step: 'write' });
      } });
    } finally { line.end(); saving = null; }
    if (res.error && res.error.code === 'stopped') throw new UserError(T.pcmWriteStopped);
    if (res.error) throw new UserError(why(res.error, f.name));
    blob = res.blob;
  }
  const name = outName(f.name, r);
  const a = addDownload(blob, name);
  const what = readingName(r.type, r.channels);
  const lines = [fmt(T.pcmDone, { file: name, what, rate: num(r.rate), d: time(plan.seconds), frames: num(plan.frames), bytes: num(plan.audio) })];
  lines.push(plan.format.change === 'swap' ? fmt(T.pcmSwapped, { n: num(TYPES[r.type].bytes) }) : plan.format.change === 'sign' ? T.pcmSigned : T.pcmAsIs);
  lines.push(fmt(T.pcmChosen, { what, rate: num(r.rate), skip: num(r.skip) }));
  if (plan.format.extensible) lines.push(r.channels > 2 ? (r.channels <= 18 ? T.pcmExtensibleSpeakers : T.pcmExtensibleNoSpeakers) : T.pcmExtensible);
  if (plan.dropped) lines.push(fmt(plan.dropped === 1 ? T.pcmDropped1 : T.pcmDropped, { n: num(plan.dropped), frame: num(plan.frameBytes) }));
  a.parentElement.append(el('p', { class: 'pcm-result', id: 'pcm-result' }, lines.join(' ')));
  player(a, name);
  note(T.pcmKeep);
}));

// A Listen button under the WAV's link: pressed, it becomes an <audio controls> on the link's own Blob address and plays
// (the browser's own reading of the WAV; a browser that cannot play it gets a sentence in place of the player)
function player(a, name) {
  const label = fmt(T.pcmListenWav, { file: name });
  const btn = el('button', { type: 'button', class: 'btn wav-listen', 'aria-label': label }, T.pcmListenBtn);
  const say = el('p', { class: 'pcm-noplay', role: 'status' });
  btn.addEventListener('click', () => {
    stopPlaying();
    const au = el('audio', { class: 'pcm-audio', controls: '', 'aria-label': label });
    au.addEventListener('error', () => { const held = document.activeElement === au; au.hidden = true; say.textContent = fmt(T.pcmWavNoPlay, { file: name }); if (held) a.focus(); });
    au.src = a.href;
    btn.replaceWith(au);
    au.focus();
    au.play().catch(() => {});
  }, { once: true });
  a.after(btn, say);
  a.parentElement.dataset.resultPreview = 'audio'; // tools.mjs RESULTS: the result shown on the page (tests/e2e.cjs)
}
