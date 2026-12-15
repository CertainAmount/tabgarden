import { T, el, fmt, filePicker, run, addDownload, clearOutput, UserError, zipBlob, preloadZip, afterLoad } from '../common.js';
import { workerJobs, progressLine, StopError, zipCounted, tally } from '../heavy.js';
import { uniqueNames, fileStem } from '../safe-out.js';
import { STEP_DB, MAX_STEPS, LIMITS, stepsOf, roomOf, loudestSteps } from '../mp3-gain.js';
import { overAt } from '../mp3-peak.js';

// MP3 Volume Without Re-encoding. The person chooses one or more MP3 files; a worker (src/mp3-gain-worker.js) goes
// through each file's frames once (src/mp3-gain.js) and decodes its audio (src/mp3-peak.js, a WebAssembly decoder), a
// piece at a time, with a counted line and Stop: how many frames, the range of their gain values, the loudest sample
// and, for every step, how many samples would go over full scale. The person picks a change in dB (the nearest step of
// 1.505 dB is used and said), sees for each file whether it would clip, and listens to the loudest part of a file with
// the change (Web Audio: the decoded samples played through a gain of 2^(steps/4), which is what the saved file decodes
// to). Save writes a copy of each file with only the gain values (and the CRC of frames that carry one) changed, reads
// it back, and offers it; several copies also come in a ZIP. Text from the files reaches the page as textContent only.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const KB = 1024;
const QUIET = 120000;
const LISTEN_S = 15, BEFORE_S = 2; // the part played: 15 seconds, from 2 seconds before the loudest sample
const opts = document.getElementById('options');
const WASM = import.meta.resolve('../mp3peak/mp3peak.wasm');
const jobs = workerJobs(import.meta.resolve('../mp3-gain-worker.js'), { quiet: QUIET });
const saveData = !!(navigator.connection && navigator.connection.saveData);
// the decoder's bytes, fetched once by the page and given to the worker with each job (a worker made again after Stop
// needs no network: the page works offline once it has loaded)
let wasmBytes = null;
const wasm = () => (wasmBytes ||= fetch(WASM).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }).catch((e) => { wasmBytes = null; throw e; }));
if (!saveData) afterLoad(() => { jobs.warm(); wasm().catch(() => {}); });
preloadZip();

// ---------- words ----------
const DB = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const dbText = (k) => `${DB.format(k * STEP_DB)} dB`;
const dbfs = (peak) => DB.format(20 * Math.log10(peak));
const pct = (n, all) => { const p = (100 * n) / all; return p >= 0.01 ? `${p.toFixed(2)} %` : '< 0.01 %'; };
const time = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
// a file not changed, in words (codes of src/mp3-gain.js Mp3Error and of the worker runner)
function why(e, name) {
  const i = (e && e.info) || {}, v = { file: name };
  switch (e && e.code) {
    case 'empty': return fmt(T.mgEmpty, v);
    case 'too-big': return fmt(T.mgTooBig, { ...v, mib: num(LIMITS.file / MiB) });
    case 'other': return fmt(T.mgOther, { ...v, format: T.mgFormat[i.format] || T.mgFormat.other });
    case 'layer12': return fmt(T.mgLayer12, v);
    case 'free': return fmt(T.mgFree, v);
    case 'not-mp3': return fmt(T.mgNotMp3, { ...v, mib: num(LIMITS.sync / MiB) });
    case 'no-frames': return fmt(T.mgNoFrames, v);
    case 'unreadable': return fmt(T.mgUnreadable, v);
    case 'time': return fmt(T.mgTime, { ...v, minutes: num(QUIET / 60000) });
    case 'engine': return fmt(T.mgEngine, v);
    case 'crashed': return fmt(T.mgCrashed, v);
    default: return fmt(T.mgFailed, v);
  }
}

// ---------- the files ----------
let items = [];   // { file, scan, error, line, clip, held, btn }
let reading = null; // { ctrl }
let steps = 0, capped = false, original = false;

// the steps a file gets: the change chosen, or (capped, going up) at most as loud as it goes without clipping
function stepsFor(x) {
  if (!capped || steps <= 0) return steps;
  return Math.max(0, Math.min(steps, loudestSteps(x.scan.peak)));
}
// the gain values that would stop at 255 or 0 at k steps (counted from the file's range; exact counts come with Save)
function holds(x, k) {
  const room = roomOf(x.scan.counts);
  return k > 0 ? k > room.up : k < 0 ? -k > room.down : false;
}
// what a file's lines say for the change now
function refresh(x) {
  if (!x.scan) return;
  const k = stepsFor(x), s = x.scan, over = overAt(s.firstOver, k), all = s.decoded.samples * s.decoded.channels;
  const head = k !== steps ? fmt(T.mgLowered, { db: dbText(k), want: dbText(steps) }) : k ? fmt(T.mgThis, { db: dbText(k) }) : T.mgNone;
  const was = overAt(s.firstOver, 0);
  let clipText;
  if (!s.peak) clipText = T.mgSilent;
  else if (over === 0) clipText = T.mgNoClip;
  else if (k > 0 && was && over === was) clipText = fmt(T.mgClipSame, { n: num(over), pct: pct(over, all) });
  else clipText = fmt(over === 1 ? T.mgClip1 : T.mgClip, { n: num(over), pct: pct(over, all) });
  x.clip.textContent = `${head} ${clipText}`;
  x.clip.className = over > was && k > 0 ? 'cx-err mg-clip' : 'hint mg-clip';
  x.held.hidden = !holds(x, k);
  x.held.textContent = x.held.hidden ? '' : fmt(k > 0 ? T.mgHeldUp : T.mgHeldDown, { max: num(k > 0 ? roomOf(s.counts).up : roomOf(s.counts).down), db: dbText(k > 0 ? roomOf(s.counts).up : -roomOf(s.counts).down) });
}
function infoLine(s) {
  const c = s.counts, secs = c.samples / c.rate;
  const ch = c.mono && c.stereo ? T.mgMixedCh : c.mono ? T.mgMono : T.mgStereo;
  return fmt(T.mgInfo, { time: time(secs), rate: (c.rate / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }), ch, frames: num(c.frames), vbr: c.vbr ? T.mgVbr : T.mgCbr });
}
function loudLine(s) {
  if (!s.peak) return T.mgSilentFile;
  const room = loudestSteps(s.peak), was = overAt(s.firstOver, 0), all = s.decoded.samples * s.decoded.channels;
  if (was) return fmt(T.mgAlreadyOver, { dbfs: dbfs(s.peak), n: num(was), pct: pct(was, all) });
  return fmt(room > 0 ? T.mgLoudest : T.mgLoudestNoRoom, { dbfs: dbfs(s.peak), db: dbText(room), n: num(room) });
}
// what reading found besides (each said once, only when it is so)
function notesOf(s) {
  const c = s.counts, L = [];
  if (c.info) L.push(T.mgNoteInfo);
  if (c.crc) L.push(fmt(c.crcBad ? T.mgNoteCrcBad : T.mgNoteCrc, { n: num(c.crc), bad: num(c.crcBad) }));
  if (c.skipped) L.push(fmt(T.mgNoteSkipped, { n: num(c.skipped) }));
  if (c.cut) L.push(T.mgNoteCut);
  if (c.layer12) L.push(fmt(T.mgNoteLayer12, { n: num(c.layer12) }));
  if (c.kinds > 1 || s.decoded.mixed) L.push(T.mgNoteKinds);
  if (c.zeros) L.push(fmt(T.mgNoteZeros, { n: num(c.zeros) }));
  if (s.decoded.bad) L.push(fmt(T.mgNoteBad, { n: num(s.decoded.bad) }));
  return L;
}

// ---------- listening ----------
// One AudioContext; the part of one file decoded at a time (its samples dropped when another file is played).
let ac = null, gain = null, playing = null, heard = null; // heard: { x, buffer }
const level = () => (playing && !original ? 2 ** (stepsFor(playing.x) / 4) : 1);
function stopPlaying() {
  if (!playing) return;
  const p = playing; playing = null;
  try { p.src.stop(); } catch { /* ended */ }
  p.x.btn.textContent = T.mgListen; p.x.btn.setAttribute('aria-pressed', 'false');
}
async function listen(x) {
  if (playing && playing.x === x) { stopPlaying(); return; }
  stopPlaying();
  const s = x.scan, c = s.counts, bytesPerS = (s.range.end - s.range.start) / Math.max(1e-9, c.samples / c.rate);
  if (!heard || heard.x !== x) {
    heard = null;
    x.say.textContent = T.mgDecoding;
    const from = Math.max(s.range.start, Math.floor(s.peakAt - BEFORE_S * bytesPerS)), to = Math.min(s.range.end, Math.ceil(from + LISTEN_S * bytesPerS));
    const bytes = await wasm().catch(() => null);
    if (!bytes) { x.say.textContent = T.mgNoListen; return; }
    const r = await jobs.work({ type: 'listen', file: x.file, wasm: bytes, from, to, keep: Math.ceil(LISTEN_S * c.rate * 2) });
    if (r.error || !r.listen) { x.say.textContent = T.mgNoListen; return; }
    const k = r.listen;
    ac ||= new AudioContext();
    const n = Math.floor(k.samples.length / k.channels), b = ac.createBuffer(k.channels, Math.max(1, n), k.rate);
    for (let ch = 0; ch < k.channels; ch++) { const d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = k.samples[i * k.channels + ch]; b.copyToChannel(d, ch); }
    heard = { x, buffer: b };
    x.say.textContent = fmt(T.mgHeard, { s: (n / k.rate).toFixed(1), at: time(Math.max(0, (from - s.range.start) / bytesPerS)) });
  }
  ac ||= new AudioContext();
  if (ac.state === 'suspended') await ac.resume().catch(() => {});
  gain ||= ac.createGain();
  gain.connect(ac.destination);
  const src = ac.createBufferSource();
  src.buffer = heard.buffer; src.connect(gain);
  playing = { x, src };
  gain.gain.value = level();
  src.onended = () => { if (playing && playing.src === src) stopPlaying(); };
  src.start();
  x.btn.textContent = T.mgStopListening; x.btn.setAttribute('aria-pressed', 'true');
}
const relevel = () => { if (gain && playing) gain.gain.value = level(); };

// ---------- the change ----------
let dbBox = null, range = null, stepLine = null;
function setSteps(k, from) {
  steps = Math.max(-MAX_STEPS, Math.min(MAX_STEPS, k));
  if (from !== 'db') dbBox.value = (steps * STEP_DB).toFixed(1);
  if (from !== 'range') range.value = String(Math.max(Number(range.min), Math.min(Number(range.max), steps)));
  stepLine.textContent = steps ? fmt(Math.abs(steps) === 1 ? T.mgStep1 : T.mgSteps, { db: dbText(steps), n: num(Math.abs(steps)) }) : T.mgZero;
  for (const x of items) refresh(x);
  relevel();
}
function changeBox() {
  dbBox = el('input', { type: 'number', id: 'mg-db', step: '0.1', min: String(-(MAX_STEPS * STEP_DB).toFixed(1)), max: String((MAX_STEPS * STEP_DB).toFixed(1)), inputmode: 'decimal', 'aria-describedby': 'mg-step' });
  range = el('input', { type: 'range', id: 'mg-range', min: '-20', max: '20', step: '1', 'aria-label': T.mgRangeLabel, 'aria-describedby': 'mg-step' });
  stepLine = el('p', { class: 'hint mg-step', id: 'mg-step', 'aria-live': 'polite' });
  dbBox.addEventListener('input', () => { const v = Number(dbBox.value); if (dbBox.value.trim() !== '' && Number.isFinite(v)) setSteps(stepsOf(v), 'db'); });
  dbBox.addEventListener('change', () => setSteps(steps));
  range.addEventListener('input', () => setSteps(Number(range.value), 'range'));
  const loudest = el('button', { type: 'button', class: 'btn small', id: 'mg-loudest' }, T.mgLoudestBtn);
  loudest.addEventListener('click', () => {
    const ok = items.filter((x) => x.scan && x.scan.peak);
    if (!ok.length) return;
    // one change for every file: the most that none of them clips with (the quietest headroom)
    setSteps(Math.max(-MAX_STEPS, Math.min(...ok.map((x) => loudestSteps(x.scan.peak)))));
  });
  const cap = el('input', { type: 'checkbox', id: 'mg-cap' });
  cap.checked = capped;
  cap.addEventListener('change', () => { capped = cap.checked; for (const x of items) refresh(x); relevel(); });
  const orig = el('input', { type: 'checkbox', id: 'mg-original' });
  orig.checked = original;
  orig.addEventListener('change', () => { original = orig.checked; relevel(); });
  const box = el('fieldset', { class: 'mg-change', id: 'mg-change' }, el('legend', {}, T.mgLegend),
    el('label', { class: 'mg-db' }, T.mgDbLabel, ' ', dbBox, ' dB'), el('label', { class: 'mg-range' }, el('span', { class: 'vh' }, T.mgRangeLabel), range),
    stepLine, el('span', { class: 'mg-btns' }, loudest),
    el('label', { class: 'cx-check' }, cap, el('span', {}, T.mgCap)), el('label', { class: 'cx-check' }, orig, el('span', {}, T.mgOriginal)));
  return box;
}

// ---------- drawing ----------
function row(x, k) {
  if (x.error) return el('li', { class: 'mg-file' }, el('p', { class: 'cx-err' }, why(x.error, x.file.name)));
  const s = x.scan;
  x.clip = el('p', { class: 'hint mg-clip', id: `mg-clip-${k}`, 'aria-live': 'polite' });
  x.held = el('p', { class: 'cx-err mg-held', id: `mg-held-${k}`, hidden: '' });
  x.say = el('span', { class: 'hint mg-say', id: `mg-say-${k}`, 'aria-live': 'polite' });
  x.btn = el('button', { type: 'button', class: 'btn small mg-listen', id: `mg-listen-${k}`, 'aria-pressed': 'false', 'aria-label': fmt(T.mgListenOf, { file: x.file.name }) }, T.mgListen);
  x.btn.addEventListener('click', () => listen(x).catch((e) => { console.warn(e); x.say.textContent = T.mgNoListen; }));
  const notes = notesOf(s);
  return el('li', { class: 'mg-file', id: `mg-file-${k}` },
    el('p', { class: 'mg-name' }, el('bdi', {}, x.file.name), ' · ', infoLine(s)),
    el('p', { class: 'hint mg-loud', id: `mg-loud-${k}` }, loudLine(s)),
    x.clip, x.held,
    el('p', { class: 'mg-play' }, x.btn, ' ', x.say),
    ...(notes.length ? [el('ul', { class: 'mg-notes', id: `mg-notes-${k}` }, ...notes.map((t) => el('li', {}, t)))] : []));
}
function draw() {
  const ok = items.filter((x) => x.scan).length;
  const kids = [el('p', { class: 'hint', id: 'mg-ready' }, fmt(items.length === 1 ? T.mgRead1 : T.mgRead, { n: num(ok), all: num(items.length) }))];
  if (ok) kids.push(changeBox());
  kids.push(el('ul', { class: 'mg-files', id: 'mg-files' }, ...items.map((x, k) => row(x, k))));
  opts.replaceChildren(el('div', { class: 'mg-view', id: 'mg-view' }, ...kids));
  if (ok) setSteps(steps); else for (const x of items) refresh(x);
}

// read the chosen files one after another in the worker, counted, with Stop (choosing other files stops this reading)
async function readAll(files) {
  if (reading) { reading.ctrl.abort(); jobs.stop(); }
  stopPlaying(); heard = null;
  clearOutput();
  if (!files.length) { reading = null; items = []; opts.replaceChildren(); return; }
  const mine = { ctrl: new AbortController() };
  reading = mine;
  const list = files.map((file) => ({ file, scan: null, error: null }));
  items = [];
  const line = progressLine({ id: 'mg-progress', stopId: 'mg-stop', stopLabel: T.mgStop, stopClass: 'btn small', boxClass: 'mg-busy', onStop: () => { mine.ctrl.abort(); jobs.stop(); } });
  opts.replaceChildren(el('div', { class: 'mg-view', id: 'mg-view' }, line.box));
  let stopped = false;
  try {
    for (const [k, x] of list.entries()) {
      if (mine.ctrl.signal.aborted) { stopped = true; break; }
      const at = { i: num(k + 1), n: num(list.length), file: x.file.name };
      line.say(fmt(T.mgReadingStart, at), true);
      if (!x.file.size) { x.error = { code: 'empty' }; continue; }
      if (x.file.size > LIMITS.file) { x.error = { code: 'too-big' }; continue; }
      const bytes = await wasm().catch(() => null);
      if (!bytes) { x.error = { code: 'engine' }; continue; }
      const r = await jobs.work({ type: 'scan', file: x.file, wasm: bytes }, { onProgress: (p) => {
        if (reading === mine && p.what === 'scan') line.say(fmt(T.mgReading, { ...at, done: num(Math.ceil(p.done / KB)), total: num(Math.ceil(p.total / KB)) }), p.done >= p.total);
      } });
      if (r.error && r.error.code === 'stopped') { stopped = true; break; }
      if (r.error) x.error = r.error; else { x.scan = r.scan; x.scan.firstOver = new Map(x.scan.firstOver); }
    }
  } finally { line.end(); }
  if (mine !== reading) return; // other files were chosen meanwhile: their reading draws the page
  reading = null;
  if (stopped || mine.ctrl.signal.aborted) {
    const n = list.filter((x) => x.scan || x.error).length;
    opts.replaceChildren(el('div', { class: 'mg-view', id: 'mg-view' }, el('p', { class: 'cx-err', id: 'mg-stopped' }, fmt(list.length === 1 ? T.mgStopped1 : T.mgStopped, { n: num(n), all: num(list.length) }))));
    return;
  }
  items = list;
  draw();
}
filePicker({ accept: 'audio/mpeg,audio/mp3,.mp3', multiple: true, reorder: false, skipped: T.mgSkipped, onChange: (files) => { readAll(files || []); } });

// ---------- saving ----------
const outName = (name, k) => `${fileStem(name, { ext: /\.mp3$/i })} (${dbText(k)}).mp3`;
function savedWhy(e, name) {
  if (!e) return fmt(T.mgFailed, { file: name });
  if (e.code === 'check') return fmt(T.mgCheckFailed, { file: name });
  return why(e, name);
}
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  if (reading) throw new UserError(T.mgStillReading);
  if (!items.length) throw new UserError(T.needFiles);
  const ready = items.filter((x) => x.scan), unread = items.filter((x) => x.error).map((x) => why(x.error, x.file.name));
  if (!ready.length) throw new UserError(unread.join(' '));
  const todo = ready.map((x) => [x, stepsFor(x)]).filter(([, k]) => k !== 0);
  const zero = ready.length - todo.length;
  if (!todo.length) throw new UserError(steps ? T.mgNothingCapped : T.mgNothing);
  // the copies together, before any is made
  const t = tally({ out: { limit: LIMITS.out, code: 'out' } });
  try { for (const [x] of todo) t.add('out', x.file.size); } catch { throw new UserError(fmt(T.mgOverOut, { mib: num(LIMITS.out / MiB) })); }
  stopPlaying();
  const ctrl = new AbortController();
  // (Save goes through a 24 MB file in about 0.2 s here: the line is redrawn every 25 ms, not 100, so the count is seen
  // going on and not only its start and end; heavy-e2e (7))
  const line = progressLine({ id: 'mg-progress', stopId: 'mg-stop', stopLabel: T.mgStop, stopClass: 'btn small', boxClass: 'mg-busy', every: 25, onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('mg-view').append(line.box);
  const done = [], failed = [], copies = [];
  let stopped = false;
  try {
    for (const [i, [x, k]] of todo.entries()) {
      if (ctrl.signal.aborted) { stopped = true; break; }
      const at = { i: num(i + 1), n: num(todo.length), file: x.file.name };
      const total = num(x.scan.counts.frames);
      line.say(fmt(T.mgSaving, { ...at, done: '0', total }), true);
      // a step shorter than the line's 100 ms pace (reading a file back takes a quarter of a second) would show its start
      // and end only: the count is also shown at once each time it passes another eighth of the total
      let step = '', eighth = 0;
      const r = await jobs.work({ type: 'save', file: x.file, steps: k, frames: x.scan.counts.frames }, { onProgress: (p) => {
        if (p.what !== step) { step = p.what; eighth = 0; }
        const e = p.total > 0 ? Math.floor(p.done * 8 / p.total) : 8, now = e > eighth || p.done >= p.total;
        eighth = Math.max(eighth, e);
        line.say(fmt(p.what === 'check' ? T.mgChecking : T.mgSaving, { ...at, done: num(p.done), total: num(p.total) }), now);
      } });
      if (r.error && r.error.code === 'stopped') { stopped = true; break; }
      if (r.error) { failed.push(savedWhy(r.error, x.file.name)); continue; }
      const ok = r.check.size && r.check.frames && r.check.gains && r.check.crc;
      if (!ok) { failed.push(savedWhy({ code: 'check' }, x.file.name)); continue; }
      copies.push({ x, k, blob: r.blob, counts: r.counts });
    }
    if (stopped) throw new UserError(fmt(todo.length === 1 ? T.mgSaveStopped1 : T.mgSaveStopped, { n: num(copies.length), all: num(todo.length) }));
    const names = uniqueNames(copies.map((c) => outName(c.x.file.name, c.k)));
    copies.forEach((c, i) => { c.name = names[i]; });
    if (copies.length > 1) {
      let zip = null;
      try {
        zip = await zipCounted(zipBlob, copies.map((c) => ({ name: c.name, blob: c.blob })), { signal: ctrl.signal, onProgress: (d, all) => line.say(fmt(T.mgZipping, { done: num(Math.ceil(d / KB)), total: num(Math.ceil(all / KB)) }), d >= all) });
        if (!zip) note(T.zipTooBig);
      } catch (e) {
        if (e instanceof StopError) throw new UserError(T.mgZipStopped);
        console.warn(e); note(T.zipFailed);
      }
      if (zip) addDownload(zip, 'mp3-volume-changed.zip', T.downloadAll, true);
    }
    for (const c of copies) {
      addDownload(c.blob, c.name);
      const n = c.counts;
      done.push(fmt(n.held ? T.mgDoneHeld : T.mgDone, { file: c.name, db: dbText(c.k), changed: num(n.changed), fields: num(n.fields - n.zeros), zeros: num(n.zeros), frames: num(n.frames), held: num(n.held), back: dbText(-c.k) }));
    }
  } finally { line.end(); }
  if (!copies.length) throw new UserError([...failed, ...unread].join(' '));
  const out = document.getElementById('output');
  out.append(el('ul', { class: 'mg-done', id: 'mg-done' }, ...done.map((d) => el('li', {}, d))));
  out.append(resultPreview(copies));
  note(fmt(copies.length === 1 && items.length === 1 ? T.mgSavedOnly : T.mgSaved, { n: num(copies.length), all: num(items.length) }));
  if (zero) note(fmt(zero === 1 ? T.mgZeroFiles1 : T.mgZeroFiles, { n: num(zero) }));
  for (const f of failed) note(f);
  for (const u of unread) note(u);
  note(T.mgKeep);
}));

// the saved copies played back: the same part as before, decoded from the saved copy itself (no gain added)
function resultPreview(copies) {
  const shown = copies.slice(0, 20);
  const box = el('div', { class: 'rp rp-audio mg-result', 'data-result-preview': 'audio', role: 'group', 'aria-label': T.mgResultTitle },
    el('p', { class: 'rp-head' }, copies.length > shown.length ? fmt(T.mgResultHeadMore, { n: num(shown.length), all: num(copies.length) }) : T.mgResultHead));
  let current = null;
  for (const [i, c] of shown.entries()) {
    const btn = el('button', { type: 'button', class: 'btn small rp-play', id: `mg-result-play-${i}`, 'aria-pressed': 'false' }, fmt(T.mgPlayCopy, { file: c.name }));
    const say = el('span', { class: 'rp-meta', id: `mg-result-say-${i}` });
    btn.addEventListener('click', async () => {
      if (current && current.btn === btn) { try { current.src.stop(); } catch { /* ended */ } return; }
      if (current) { try { current.src.stop(); } catch { /* ended */ } }
      stopPlaying();
      const s = c.x.scan, n = s.counts, bytesPerS = (s.range.end - s.range.start) / Math.max(1e-9, n.samples / n.rate);
      const from = Math.max(s.range.start, Math.floor(s.peakAt - BEFORE_S * bytesPerS)), to = Math.min(s.range.end, Math.ceil(from + LISTEN_S * bytesPerS));
      say.textContent = T.mgDecoding;
      const bytes = await wasm().catch(() => null);
      if (!bytes) { say.textContent = T.mgNoListen; return; }
      const r = await jobs.work({ type: 'listen', file: c.blob, wasm: bytes, from, to, keep: Math.ceil(LISTEN_S * n.rate * 2) });
      if (r.error || !r.listen) { say.textContent = T.mgNoListen; return; }
      const k = r.listen;
      ac ||= new AudioContext();
      if (ac.state === 'suspended') await ac.resume().catch(() => {});
      const m = Math.floor(k.samples.length / k.channels), b = ac.createBuffer(k.channels, Math.max(1, m), k.rate);
      let peak = 0;
      for (let ch = 0; ch < k.channels; ch++) { const d = new Float32Array(m); for (let j = 0; j < m; j++) { d[j] = k.samples[j * k.channels + ch]; peak = Math.max(peak, Math.abs(d[j])); } b.copyToChannel(d, ch); }
      box.dataset.peak = String(peak);
      say.textContent = fmt(T.mgHeardCopy, { s: (m / k.rate).toFixed(1), dbfs: peak ? dbfs(peak) : '-∞' });
      const src = ac.createBufferSource();
      src.buffer = b; src.connect(ac.destination);
      current = { btn, src };
      src.onended = () => { if (current && current.src === src) { current = null; btn.setAttribute('aria-pressed', 'false'); } };
      src.start();
      btn.setAttribute('aria-pressed', 'true');
    });
    box.append(el('p', { class: 'mg-result-row' }, btn, ' ', say));
  }
  return box;
}
