import { T, el, fmt, filePicker, run, addDownload, afterLoad, pickOne, picked, UserError } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { explain, explainRow, MkvError } from '../mkv-remux.js';

// MKV to MP4. The person chooses a Matroska file (MKV, WebM); a worker (src/mkv-to-mp4-worker.js, with
// src/mkv-remux.js) reads its track header and the page shows at once a table of every track and whether it goes into
// the MP4 (and why not, for a track that does not). Then the worker walks the whole file once in slices, with a counted
// line and Stop, keeping where each frame lies. Convert makes the MP4 without re-encoding: by default a Blob of a new
// MP4 header, the converted text subtitles and one slice of the original file (the frames are not copied into memory);
// or, chosen, a compact MP4 of only the frames that go in (copied, with a counted line, up to LIMITS.compact). The result
// is offered with a table of what it holds and a Play button. Text from the file reaches the page as textContent only.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const QUIET = 120000;
const mib = (n) => (n / MiB).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
const jobs = workerJobs(import.meta.resolve('../mkv-to-mp4-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- words ----------
const KIND = (k) => T.m4Kind[k] || T.m4Kind.other;
const stem = (name) => fileStem(name, { ext: /\.(mkv|mk3d|webm|mka)$/i, fallback: 'video' });
// a file not read or not converted, in words: the reader's sentence (src/mkv-remux.js explain), or the worker runner's
function why(code, info, name) {
  const v = { file: name };
  switch (code) {
    case 'time': return fmt(T.m4Time, { ...v, minutes: num(QUIET / 60000) });
    case 'engine': return fmt(T.m4Engine, v);
    case 'crashed': return fmt(T.m4Crashed, v);
    case 'size': return fmt(T.m4SizeWrong, v);
    case 'failed': return fmt(T.m4Failed, v);
    default: return fmt(T.m4NotRead, { ...v, why: explain(new MkvError(code, info || {})) });
  }
}
// what one track is, in a few words: its size or its channels and rate
function detail(r) {
  if (r.kind === 'video' && r.width && r.height) return `${num(r.width)}×${num(r.height)}`;
  if (r.kind === 'audio' && r.channels) return fmt(T.m4Audio, { ch: num(r.channels), khz: (r.rate / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }) });
  return '';
}
// the counts of carried tracks by kind: "1 video, 2 audio, 1 subtitle"
function byKind(rows) {
  const n = {};
  for (const r of rows) n[r.kind] = (n[r.kind] || 0) + 1;
  return Object.entries(n).map(([k, c]) => `${num(c)} ${KIND(k)}`).join(', ');
}

// ---------- the file ----------
let current = null; // { file, key, rows, info, result, error, stopped, line, ctrl }
let seq = 0;
let resizeHooked = false;

// the table of every track: what goes into the MP4, before any frame is copied (and again after reading, with frames)
function table(c, id, caption, frames) {
  const cap = `${id}-cap`;
  const head = [T.m4ColTrack, T.m4ColKind, T.m4ColCodec, T.m4ColLanguage, T.m4ColName, T.m4ColMp4];
  return el('div', { class: 'cx-table m4-table', role: 'region', 'aria-labelledby': cap, tabindex: '0', id }, el('table', {},
    el('caption', { id: cap }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...c.rows.map((r) => {
      const d = detail(r), f = frames && frames[r.number];
      const goes = r.carry ? el('td', { class: 'm4-yes' }, fmt(f !== undefined ? T.m4YesFrames : T.m4Yes, { mp4: r.mp4, n: num(f || 0) }))
        : el('td', { class: 'm4-no' }, el('strong', {}, T.m4No), ' ', explainRow(r));
      return el('tr', {}, el('th', { scope: 'row' }, num(r.number)),
        el('td', {}, KIND(r.kind), d ? el('span', { class: 'm4-detail' }, d) : ''),
        el('td', { class: 'm4-codec' }, clip(r.codec || '?', 40).text),
        el('td', {}, clip(r.language || 'und', 40).text),
        el('td', { class: 'm4-name' }, el('bdi', {}, clip(r.name || '', 120).text)),
        goes);
    }))));
}
// what is left out of the MP4, counted (tracks, chapters, attached files), and the bytes of left-out tracks
function leftLines(c) {
  const out = [], rows = c.rows, gone = rows.filter((r) => !r.carry);
  if (gone.length) out.push(fmt(gone.length === 1 ? T.m4LeftTracks1 : T.m4LeftTracks, { n: num(gone.length), list: gone.map((r) => fmt(T.m4TrackOf, { n: num(r.number), codec: clip(r.codec || '?', 40).text })).join(', ') }));
  if (c.info.chapters) out.push(fmt(c.info.chapters === 1 ? T.m4LeftChapters1 : T.m4LeftChapters, { n: num(c.info.chapters) }));
  if (c.info.attachments) out.push(fmt(c.info.attachments === 1 ? T.m4LeftAttached1 : T.m4LeftAttached, { n: num(c.info.attachments) }));
  const r = c.result;
  if (r && r.unknownTrack) out.push(fmt(T.m4UnknownBlocks, { n: num(r.unknownTrack) }));
  return out;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  const kids = [];
  // a file not converted: its sentence, under the track table when the track list was read (none of its tracks go in, or a
  // limit met while its frames were read)
  const err = c.error ? el('p', { class: 'cx-err', id: 'm4-error' }, why(c.error.code, c.error.info, c.file.name)) : null;
  if (c.rows) {
    const carried = c.rows.filter((r) => r.carry);
    kids.push(el('p', { class: 'm4-sum', id: 'm4-plan' }, carried.length
      ? fmt(T.m4Plan, { n: num(carried.length), all: num(c.rows.length), kinds: byKind(carried) })
      : T.m4PlanNone));
    const t = table(c, 'm4-tracks', fmt(c.rows.length === 1 ? T.m4Table1 : T.m4Table, { n: num(c.rows.length), file: c.file.name }), c.result && c.result.frames);
    // a table wider than its box: a line that says to scroll it sideways (shown when it is, and again when the window changes)
    const wide = el('p', { class: 'hint', id: 'm4-wide', hidden: '' }, T.m4Scroll);
    const fit = () => { wide.hidden = t.scrollWidth <= t.clientWidth; };
    requestAnimationFrame(fit); if (!resizeHooked) { resizeHooked = true; window.addEventListener('resize', () => { const w = document.getElementById('m4-wide'), x = document.getElementById('m4-tracks'); if (w && x) w.hidden = x.scrollWidth <= x.clientWidth; }); }
    kids.push(t, wide);
    const left = leftLines(c);
    if (left.length) kids.push(el('ul', { class: 'm4-notes', id: 'm4-left' }, ...left.map((t) => el('li', {}, t))));
  }
  if (err) kids.push(err);
  if (c.line) kids.push(c.line.box);
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'm4-stopped' }, T.m4ReadStopped));
  if (c.result) {
    const s = c.result.sizes;
    kids.push(el('p', { class: 'hint', id: 'm4-ready' }, fmt(T.m4Ready, { frames: num(c.result.samples), mib: mib(c.file.size) })));
    const choice = pickOne('m4-layout', T.m4LayoutLegend, [
      ['inplace', fmt(T.m4LayoutInplace, { mib: mib(s.inplace) })],
      ['compact', s.compactOver ? fmt(T.m4LayoutCompactOver, { mib: mib(s.compact), limit: num(s.compactLimit / MiB) }) : fmt(T.m4LayoutCompact, { mib: mib(s.compact) })],
    ], c.layout || 'inplace');
    const compact = choice.querySelector('#m4-layout-compact');
    if (s.compactOver) { compact.disabled = true; compact.checked = false; choice.querySelector('#m4-layout-inplace').checked = true; }
    choice.addEventListener('change', () => { c.layout = picked('m4-layout', 'inplace'); });
    kids.push(choice);
    if (s.compactOver) kids.push(el('p', { class: 'hint', id: 'm4-compact-over' }, fmt(T.m4CompactOver, { mib: mib(s.compact), limit: num(s.compactLimit / MiB) })));
  }
  opts.replaceChildren(el('div', { class: 'm4-view', id: 'm4-view' }, ...kids));
}

async function choose(file) {
  if (current && current.line) { current.line.end(); }
  if (jobs.busy) jobs.stop();
  if (!file) { current = null; draw(); return; }
  const c = { file, key: ++seq, rows: null, info: null, result: null, error: null, stopped: false, line: null, layout: 'inplace' };
  current = c;
  c.line = progressLine({ id: 'm4-progress', stopId: 'm4-stop', stopLabel: T.m4Stop, stopClass: 'btn small', boxClass: 'm4-busy', every: 25, onStop: () => { if (current === c) jobs.stop(); } });
  c.line.say(fmt(T.m4ReadingHead, { file: file.name }), true);
  draw();
  warm();
  const r = await jobs.work({ type: 'read', file, key: c.key }, { onProgress: (p) => {
    if (current !== c) return;
    if (p.what === 'tracks') { c.rows = p.rows; c.info = p.info; draw(); }
    else if (p.what === 'scan' && c.line) c.line.say(fmt(T.m4Reading, { done: mib(p.done), total: mib(p.total) }), p.done >= p.total || p.done === 0);
    else if (p.what === 'order' && c.line) c.line.say(fmt(T.m4Ordering, { done: num(p.done), total: num(p.total) }), p.done >= p.total);
  } });
  if (current !== c) return;
  if (c.line) { c.line.end(); c.line = null; }
  if (r.error && r.error.code === 'stopped') c.stopped = true;
  else if (r.error) c.error = r.error;
  else { c.rows = r.rows; c.info = r.info; c.result = r; }
  draw();
}
filePicker({ accept: 'video/x-matroska,video/webm,.mkv,.mk3d,.webm', multiple: false, skipped: T.m4Skipped, onChange: (list) => choose((list || [])[0] || null) });

// ---------- converting ----------
// A Play button under the link: pressed, it becomes a <video controls> on the link's own Blob address (made only on a
// press, as Join MP3's Listen: a blob: address is read at once whatever preload says)
function play(a, name) {
  const btn = el('button', { type: 'button', class: 'btn m4-play-btn', id: 'm4-play-btn', 'aria-label': fmt(T.m4PlayOf, { file: name }) }, T.m4Play);
  const say = el('p', { class: 'hint', role: 'status', id: 'm4-noplay' });
  btn.addEventListener('click', () => {
    const v = el('video', { class: 'm4-video', id: 'm4-video', controls: '', playsinline: '', 'aria-label': fmt(T.m4PlayOf, { file: name }) });
    v.addEventListener('error', () => { const held = document.activeElement === v; v.hidden = true; say.textContent = T.m4NoPlay; if (held) a.focus(); });
    v.src = a.href;
    btn.replaceWith(v);
    v.focus();
    v.play().catch(() => {});
  }, { once: true });
  a.after(btn, say);
}
// the table of what the MP4 holds: one row per track, with its frames (samples)
function heldTable(c, r) {
  const rows = new Map(c.rows.map((x) => [x.number, x]));
  return el('div', { class: 'cx-table m4-table', role: 'region', 'aria-labelledby': 'm4-rcap', tabindex: '0', 'data-result-preview': 'table', id: 'm4-held' }, el('table', {},
    el('caption', { id: 'm4-rcap' }, fmt(T.m4HeldTable, { n: num(r.tracks.length) })),
    el('thead', {}, el('tr', {}, ...[T.m4ColMp4Track, T.m4ColFrom, T.m4ColKind, T.m4ColEntry, T.m4ColSamples, T.m4ColOn].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...r.tracks.map((t) => el('tr', {}, el('th', { scope: 'row' }, num(t.id)), el('td', {}, num(t.number)), el('td', {}, KIND((rows.get(t.number) || {}).kind)),
      el('td', {}, t.mp4), el('td', {}, num(t.samples)), el('td', {}, t.enabled ? T.m4OnYes : T.m4OnNo))))));
}
function resultNotes(r) {
  const n = r.notes, out = [];
  if (n.subtitleMarks) out.push(fmt(T.m4NoteMarks, { n: num(n.subtitleMarks) }));
  if (n.subtitleOverlaps) out.push(fmt(T.m4NoteOverlaps, { n: num(n.subtitleOverlaps) }));
  if (n.subtitleCut) out.push(fmt(T.m4NoteCut, { n: num(n.subtitleCut) }));
  if (n.empty && n.empty.length) out.push(fmt(T.m4NoteEmpty, { list: n.empty.map(num).join(', ') }));
  return out;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  if (c.error) throw new UserError(why(c.error.code, c.error.info, c.file.name));
  if (c.stopped) throw new UserError(T.m4ReadStopped);
  if (!c.result) throw new UserError(T.m4StillReading);
  if (!c.result.tracks.length) throw new UserError(T.m4PlanNone);
  const layout = c.result.sizes.compactOver ? 'inplace' : picked('m4-layout', 'inplace');
  const line = progressLine({ id: 'm4-progress', stopId: 'm4-stop', stopLabel: T.m4Stop, stopClass: 'btn small', boxClass: 'm4-busy', every: 25, onStop: () => jobs.stop() });
  document.getElementById('m4-view').append(line.box);
  line.say(T.m4Making, true);
  let r;
  try {
    r = await jobs.work({ type: 'make', file: c.file, key: c.key, layout }, { onProgress: (x) => {
      if (x.what === 'scan') line.say(fmt(T.m4Reading, { done: mib(x.done), total: mib(x.total) }), x.done >= x.total || x.done === 0);
      else if (x.what === 'order') line.say(fmt(T.m4Ordering, { done: num(x.done), total: num(x.total) }), x.done >= x.total);
      else if (x.what === 'write') line.say(fmt(T.m4Writing, { done: mib(x.done), total: mib(x.total) }), x.done >= x.total || x.done === 0);
    } });
  } finally { line.end(); }
  if (r.error) {
    if (r.error.code === 'stopped') throw new UserError(T.m4MakeStopped);
    throw new UserError(why(r.error.code, r.error.info, c.file.name));
  }
  const name = `${stem(c.file.name)}.mp4`;
  const a = addDownload(r.blob, name);
  const out = a.parentElement;
  play(a, name);
  const carried = c.rows.filter((x) => x.carry);
  out.append(el('p', { class: 'm4-done', id: 'm4-done' }, fmt(r.layout === 'inplace' ? T.m4DoneInplace : T.m4DoneCompact, { out: name, n: num(r.tracks.length), all: num(c.rows.length), kinds: byKind(carried.filter((x) => r.tracks.some((t) => t.number === x.number))), mib: mib(r.size) })));
  out.append(heldTable(c, r));
  const left = leftLines(c), notes = resultNotes(r);
  if (left.length || notes.length) out.append(el('ul', { class: 'm4-notes', id: 'm4-done-notes' }, ...left.map((t) => el('li', {}, t)), ...notes.map((t) => el('li', {}, t))));
  note(T.m4Keep);
}));

