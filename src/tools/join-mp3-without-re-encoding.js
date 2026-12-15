import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, SYNC, planJoin, kindParts } from '../mp3-join.js';

// Join MP3 Without Re-encoding. The person adds MP3 files; a worker (src/mp3-join-worker.js, with src/mp3-join.js) walks
// each one's frames once, a piece at a time, with a counted line and Stop, and reads its tags. The list says, before
// Join is pressed, what each file is (MPEG version, sample rate, channels, bit rate, length) or why it will not be joined
// (another sample rate, MPEG version or number of channels than most files: joining those needs the sound encoded
// again, which this page does not do). The order is the list's (Up and Down, or the keyboard on those buttons). Before
// Join the page also says what happens at each join: the silence the encoders added (from each file's LAME header) and,
// for a file cut from a longer MP3, the frames after the join that can sound wrong. Join writes one new Xing/Info header
// and an ID3v2 tag (the first file's, with a chapter for each file if asked) in front of the files' audio frames, reads
// the joined file back, and offers it with a Listen button. Text from the files reaches the page as textContent only.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576, KB = 1024, MB = 1000000;
const QUIET = 120000;
const opts = document.getElementById('options');
// The line that says what will be joined is drawn again with the list; a live region made new each time is not read out,
// so after a move (Up, Down, a drag) or a removal the same sentence also goes into this region, which stays on the page (review
// 2026-12-12). A sentence the same as the one before gets a no-break space added or taken away, so it is read again.
const readySaid = el('p', { class: 'vh', id: 'mj-ready-said', 'aria-live': 'polite' });
opts.after(readySaid);
const sayReady = (t) => { readySaid.textContent = readySaid.textContent === t ? t + '\u00a0' : t; };
const saveData = !!(navigator.connection && navigator.connection.saveData);
const jobs = workerJobs(import.meta.resolve('../mp3-join-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- words ----------
const time = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const ms = (x) => num(Math.round(x));
const khz = (rate) => (rate / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
const kindText = (k) => { const p = kindParts(k); return fmt(T.mjKindText, { v: p.version, rate: khz(p.rate), ch: p.channels === 1 ? T.mjMono : T.mjStereo }); };
const stem = (name) => fileStem(name, { ext: /\.mp3$/i, fallback: 'joined' });
// a file not read, or not joined, in words (codes of src/mp3-join.js Mp3Error, planJoin and the worker runner)
function why(code, info, name) {
  const i = info || {}, v = { file: name };
  switch (code) {
    case 'empty': return fmt(T.mjEmpty, v);
    case 'too-big': return fmt(T.mjTooBig, { ...v, mib: num(LIMITS.file / MiB) });
    case 'other': return fmt(T.mjOther, { ...v, format: T.mjFormat[i.format] || T.mjFormat.other });
    case 'layer12': return fmt(T.mjLayer12, v);
    case 'free': return fmt(T.mjFree, v);
    case 'not-mp3': return fmt(T.mjNotMp3, { ...v, mib: num(SYNC / MiB) });
    case 'no-frames': return fmt(T.mjNoFrames, v);
    case 'unreadable': return fmt(T.mjUnreadable, v);
    case 'time': return fmt(T.mjTime, { ...v, minutes: num(QUIET / 60000) });
    case 'engine': return fmt(T.mjEngine, v);
    case 'crashed': return fmt(T.mjCrashed, v);
    case 'stopped': return fmt(T.mjNotReadStop, v);
    case 'kind': return fmt(T.mjKind, { ...v, kind: kindText(i.kind), want: kindText(i.want), n: num(i.others) });
    case 'mixed': return fmt(T.mjMixed, { ...v, a: kindText(i.kinds[0]), b: kindText(i.kinds[1]), at: num(i.at + 1) });
    case 'files': return fmt(T.mjOverFiles, { ...v, n: num(LIMITS.files) });
    case 'total': return fmt(T.mjOverTotal, { ...v, mib: num(LIMITS.total / MiB) });
    default: return fmt(T.mjFailed, v);
  }
}
function infoLine(s) {
  const p = kindParts(s.kind);
  return fmt(T.mjInfo, { time: time(s.samples / p.rate), kind: kindText(s.kind), br: s.bitrate ? fmt(T.mjCbr, { kbps: num(s.bitrate / 1000) }) : T.mjVbr });
}
// the length of the joined file: its samples, less the encoder delay of the first file and the padding of the last
// when the new header says them (players that read it leave them out)
const lengthOf = (plan) => (plan.samples - (plan.lame ? plan.lame.delay + plan.lame.padding : 0)) / kindParts(plan.kind).rate;

// ---------- the files ----------
// File -> { file, scan, titles, error, meta } (read once; a File chosen twice is one entry)
const files = new Map();
let current = null; // { files, reading, ctrl, line, stopped }
let saving = null;
const order = () => (current ? current.files : []);
function entry(file) {
  let e = files.get(file);
  if (!e) { e = { file, scan: null, titles: null, error: null, thumb: el('span', { class: 'fthumb drawn mj-icon', 'aria-hidden': 'true' }, 'MP3'), meta: el('span', { class: 'fmeta' }) }; files.set(file, e); }
  return e;
}
function forget(list) { const keep = new Set(list); for (const f of files.keys()) if (!keep.has(f)) files.delete(f); }
const decorate = (f) => { const e = entry(f); return { thumb: e.thumb, meta: e.meta }; };

function plan() {
  return planJoin(order().map((f) => { const e = entry(f); return { name: f.name, scan: e.scan, error: e.error || (!e.scan && current && current.stopped ? { code: 'stopped' } : null) }; }));
}
function describe(p) {
  for (const r of p.rows) {
    const e = entry(order()[r.index]);
    let text, warn = false;
    if (r.code) { text = why(r.code, r.info, r.name); warn = true; }
    else if (!r.scan) text = T.mjWaiting;
    else text = infoLine(r.scan);
    e.meta.textContent = text; e.meta.title = text;
    e.meta.classList.toggle('warn', warn);
  }
}

// ---------- reading ----------
async function readNew(c) {
  const todo = c.files.filter((f) => { const e = entry(f); return !e.scan && !e.error; });
  const all = todo.reduce((a, f) => a + f.size, 0);
  let before = 0;
  for (const [k, f] of todo.entries()) {
    if (c.ctrl.signal.aborted) break;
    const e = entry(f), at = { i: num(k + 1), n: num(todo.length), file: f.name };
    if (!f.size) e.error = { code: 'empty' };
    else if (f.size > LIMITS.file) e.error = { code: 'too-big' };
    else {
      if (c.line) c.line.say(fmt(T.mjReading, { ...at, done: num(Math.ceil(before / KB)), total: num(Math.ceil(all / KB)) }), true);
      const r = await jobs.work({ type: 'scan', file: f, before, all }, { onProgress: (p) => {
        if (c.line && p.what === 'scan') c.line.say(fmt(T.mjReading, { ...at, done: num(Math.ceil(p.done / KB)), total: num(Math.ceil(p.total / KB)) }), p.done >= p.total, { done: p.done, total: p.total, step: 'scan' });
      } });
      if (r.error && r.error.code === 'stopped') { c.stopped = true; break; }
      if (r.error) e.error = r.error; else { e.scan = r.scan; e.titles = r.titles; }
    }
    before += f.size;
    if (current === c) describe(plan());
  }
}

// ---------- the options ----------
let form = null; // kept between draws so what was typed stays
let titled = false; // the title typed by the person (not filled in again)
const chapterTyped = new Map(); // File -> the chapter title typed
function makeForm() {
  const title = el('input', { id: 'mj-title', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: String(LIMITS.title) });
  title.addEventListener('input', () => { titled = true; });
  const chapters = el('input', { id: 'mj-chapters', type: 'checkbox', checked: true });
  const list = el('ol', { class: 'mj-chaplist', id: 'mj-chaplist' });
  chapters.addEventListener('change', () => { list.hidden = !chapters.checked; });
  const box = el('fieldset', { class: 'mj-file' }, el('legend', {}, T.mjFileLegend),
    el('label', { class: 'cx-wrap' }, T.mjTitle, ' ', title),
    el('label', { class: 'cx-check' }, chapters, el('span', {}, T.mjChapters)),
    el('p', { class: 'hint', id: 'mj-chapters-hint' }, T.mjChaptersHint), list);
  return { title, chapters, list, box };
}
const defaultTitle = (r) => (r ? (r.e.titles && (r.e.titles.album || r.e.titles.title)) || stem(r.name) : '');
const chapterDefault = (e) => (e.titles && e.titles.title) || stem(e.file.name);
function fill(p) {
  const ok = p.joined.map((r) => ({ ...r, e: entry(order()[r.index]) }));
  if (!titled) form.title.value = defaultTitle(ok[0]);
  const over = ok.length > LIMITS.chapters;
  form.chapters.disabled = over || ok.length < 2;
  const rows = over ? [el('li', { class: 'hint', id: 'mj-chapters-over' }, fmt(T.mjChaptersOver, { n: num(LIMITS.chapters) }))] : ok.map((r, k) => {
    const input = el('input', { type: 'text', id: `mj-chap-${k}`, autocomplete: 'off', spellcheck: 'false', maxlength: String(LIMITS.title), 'aria-label': fmt(T.mjChapterOf, { i: num(k + 1), file: r.name }) });
    input.value = chapterTyped.has(r.e.file) ? chapterTyped.get(r.e.file) : chapterDefault(r.e);
    input.addEventListener('input', () => chapterTyped.set(r.e.file, input.value));
    return el('li', {}, el('span', { class: 'mj-chapname' }, el('bdi', {}, clip(r.name, 80).text)), input);
  });
  form.list.replaceChildren(...rows);
  form.list.hidden = !form.chapters.checked;
}

// what happens at each join and what is left out, said before Join (and again with the result)
function seamNotes(p) {
  const out = [];
  const gaps = p.seams.filter((s) => s.gap !== null), unknown = p.seams.length - gaps.length;
  if (gaps.length) {
    const lo = Math.min(...gaps.map((s) => s.gapMs)), hi = Math.max(...gaps.map((s) => s.gapMs));
    // the only join: "At the join" (review 2026-12-12: "At the 1 joins"); one known among several: "At 1 of the 2 joins"
    out.push(fmt(p.seams.length === 1 ? T.mjGapsSingle : gaps.length === 1 ? T.mjGapsOf1 : lo === hi || ms(lo) === ms(hi) ? T.mjGapsOne : T.mjGaps, { n: num(gaps.length), total: num(p.seams.length), lo: ms(lo), hi: ms(hi) }));
  }
  if (unknown) out.push(fmt(unknown === 1 ? T.mjGapsUnknown1 : T.mjGapsUnknown, { n: num(unknown) }));
  for (const s of p.seams) if (s.broken) out.push(fmt(T.mjSeam, { i: num(s.after + 1), file: p.rows[s.after].name, n: num(s.broken), ms: ms(s.brokenMs) }));
  return out;
}
function leftNotes(p) {
  const out = [];
  const ok = p.joined;
  if (ok.some((r) => r.scan.marker)) out.push(T.mjNoteHeaders);
  // the tags of the files after the first are not copied (their titles can become chapter titles); tags at the end of
  // the first file are left out too (an ID3v1 tag's artist and album go into a new tag when the first has no ID3v2)
  const others = ok.slice(1).filter((r) => r.scan.left.ends.length || r.scan.left.tagsFront).length;
  if (others) out.push(fmt(others === 1 ? T.mjNoteTags1 : T.mjNoteTags, { n: num(others) }));
  const end0 = ok[0].scan.left.ends;
  if (end0.length) out.push(fmt(T.mjNoteEnd, { list: [...new Set(end0)].map((x) => T.mjEndName[x] || x).join(', ') }));
  for (const r of ok) {
    const l = r.scan.left, v = { i: num(r.index + 1), file: r.name };
    if (l.skipped) out.push(fmt(T.mjNoteSkipped, { ...v, n: num(l.skipped) }));
    if (l.layer12) out.push(fmt(T.mjNoteLayer12, { ...v, n: num(l.layer12) }));
    if (l.cut) out.push(fmt(T.mjNoteCut, v));
    if (l.extraInfo) out.push(fmt(T.mjNoteExtraInfo, { ...v, n: num(l.extraInfo) }));
  }
  return out;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  const p = plan();
  describe(p);
  if (c.reading) {
    if (!c.line) {
      c.line = progressLine({ id: 'mj-progress', stopId: 'mj-stop', stopLabel: T.mjStop, stopClass: 'btn small', boxClass: 'mj-busy', every: 25, onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
      c.line.say(fmt(T.mjReading, { i: '1', n: num(c.files.filter((f) => !entry(f).scan && !entry(f).error).length || 1), file: c.files[0].name, done: '0', total: num(Math.ceil(c.files.reduce((a, f) => a + f.size, 0) / KB)) }), true);
    }
    if (opts.firstChild !== c.line.box) opts.replaceChildren(c.line.box);
    return;
  }
  if (c.line) { c.line.end(); c.line = null; }
  form ||= makeForm();
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'mj-stopped' }, T.mjReadStopped));
  const n = p.joined.length;
  const ready = n >= 2 ? fmt(T.mjWillJoin, { n: num(n), all: num(p.rows.length), kind: kindText(p.kind) }) : T.mjNeedTwo;
  kids.push(el('p', { class: 'hint', id: 'mj-ready' }, ready));
  if (c.moved) { c.moved = false; sayReady(ready); }
  if (n >= 2) {
    kids.push(el('p', { class: 'mj-sum', id: 'mj-sum' }, fmt(T.mjSum, { time: time(lengthOf(p)), frames: num(p.frames), mb: (p.bytes / MB).toFixed(1), br: p.cbr ? fmt(T.mjCbr, { kbps: num(p.cbr / 1000) }) : T.mjVbr })));
    const seams = seamNotes(p);
    if (seams.length) kids.push(el('ul', { class: 'mj-notes', id: 'mj-seams' }, ...seams.map((t) => el('li', {}, t))));
  }
  const refused = p.rows.filter((r) => r.code).map((r) => el('li', { class: 'cx-err' }, why(r.code, r.info, r.name)));
  const left = n >= 1 ? leftNotes(p).map((t) => el('li', {}, t)) : [];
  if (refused.length || left.length) kids.push(el('ul', { class: 'mj-notes', id: 'mj-notes' }, ...refused, ...left));
  if (n >= 1) fill(p);
  opts.replaceChildren(el('div', { class: 'mj-view', id: 'mj-view' }, ...kids), ...(n >= 2 ? [form.box] : []));
}

async function choose(list) {
  if (saving) saving.abort();
  forget(list);
  for (const f of [...chapterTyped.keys()]) if (!files.has(f)) chapterTyped.delete(f);
  if (current && current.reading) { current.ctrl.abort(); jobs.stop(); }
  if (!list.length) { current = null; titled = false; draw(); return; }
  // (a move or a removal: every file is read already, the list is drawn at once without a reading line)
  const fresh = list.some((f) => { const e = entry(f); return !e.scan && !e.error; });
  const c = { files: list.slice(), reading: fresh, ctrl: new AbortController(), stopped: false, line: null };
  current = c;
  if (!fresh) { c.moved = true; c.ready = Promise.resolve(); draw(); return c.ready; }
  draw();
  warm();
  c.ready = (async () => {
    try { await readNew(c); } catch (e) { console.warn(e); }
    if (c.ctrl.signal.aborted) c.stopped = true;
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'audio/mpeg,audio/mp3,.mp3', multiple: true, reorder: true, skipped: T.mjSkipped, decorate, onChange: (list) => choose(list || []) });

// ---------- joining ----------
// A Listen button under the link: pressed, it becomes an <audio controls> on the link's own Blob address and plays (made
// only on a press: Chromium reads a blob: address at once whatever preload says; src/tools/repair-wav.js)
let player = null;
function listen(a, name) {
  const label = fmt(T.mjListenOf, { file: name });
  const btn = el('button', { type: 'button', class: 'btn wav-listen mj-listen', id: 'mj-listen', 'aria-label': label }, T.mjListen); // (wav-listen: Repair WAV's Listen, counted as the audio preview by tests/e2e.cjs)
  const say = el('p', { class: 'hint mj-noplay', role: 'status', id: 'mj-noplay' });
  btn.addEventListener('click', () => {
    const au = el('audio', { class: 'mj-play', id: 'mj-play', controls: '', 'aria-label': label });
    au.addEventListener('error', () => { const held = document.activeElement === au; au.hidden = true; say.textContent = T.mjNoPlay; if (held) a.focus(); });
    au.src = a.href;
    player = au;
    btn.replaceWith(au);
    au.focus();
    au.play().catch(() => {});
  }, { once: true });
  a.after(btn, say);
}
function letGo() { if (player) { player.pause(); player.removeAttribute('src'); player.load(); player = null; } }

function chaptersTable(p, titles) {
  let at = 0;
  const { rate } = kindParts(p.kind);
  const rows = p.joined.map((r, k) => { const a = at; at += r.scan.samples; return [num(k + 1), time(a / rate), titles[k]]; });
  const shown = rows.slice(0, 200);
  return el('div', { class: 'cx-table mj-table', role: 'region', 'aria-labelledby': 'mj-rcap', tabindex: '0' }, el('table', {},
    el('caption', { id: 'mj-rcap' }, rows.length > shown.length ? fmt(T.mjChapTableSome, { n: num(shown.length), all: num(rows.length) }) : fmt(T.mjChapTable, { n: num(rows.length) })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.mjColNo), el('th', { scope: 'col' }, T.mjColStart), el('th', { scope: 'col' }, T.mjColTitle))),
    el('tbody', {}, ...shown.map((r) => el('tr', {}, el('td', {}, r[0]), el('td', {}, r[1]), el('td', {}, clip(r[2], 160).text))))));
}
function tagLine(t, first) {
  const chap = t.chapters ? fmt(T.mjTagChapters, { n: num(t.chapters) }) : '';
  if (t.from === 'copied') return fmt(T.mjTagCopied, { v: num(t.version), file: first, kept: num(t.kept), dropped: num(t.dropped), ids: t.droppedIds.length ? t.droppedIds.join(', ') : T.mjNone, chap });
  return fmt(T.mjTagNew, { why: T.mjTagWhy[t.why] || T.mjTagWhy.none, chap });
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  if (c.reading) throw new UserError(T.mjStillReading);
  await c.ready;
  const p = plan();
  if (p.joined.length < 2) throw new UserError(T.mjNeedTwo);
  letGo();
  const title = form.title.value.trim() || defaultTitle({ ...p.joined[0], e: entry(order()[p.joined[0].index]) });
  const titles = p.joined.map((r, k) => { const x = document.getElementById(`mj-chap-${k}`); return (x && x.value.trim()) || chapterDefault(entry(order()[r.index])); });
  const withChapters = form.chapters.checked && p.joined.length <= LIMITS.chapters;
  const ctrl = (saving = new AbortController());
  const line = progressLine({ id: 'mj-progress', stopId: 'mj-stop', stopLabel: T.mjStop, stopClass: 'btn small', boxClass: 'mj-busy', every: 25, onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('mj-view').append(line.box);
  // (the first count comes from the worker at once: the joined file's size, with its new tag and header, is known only there)
  let r;
  try {
    r = await jobs.work({ type: 'join', files: order(), plan: p, title, chapters: withChapters ? titles : null }, { onProgress: (x) => {
      if (x.what === 'check') line.say(fmt(T.mjChecking, { done: num(Math.ceil(x.done / KB)), total: num(Math.ceil(x.total / KB)) }), x.done >= x.total, { done: x.done, total: x.total, step: 'check' });
    } });
  } finally { saving = null; line.end(); }
  if (r.error) {
    const e = r.error;
    if (e.code === 'stopped') throw new UserError(T.mjJoinStopped);
    if (e.code === 'time') throw new UserError(fmt(T.mjTimeJoin, { minutes: num(QUIET / 60000) }));
    if (e.code === 'crashed') throw new UserError(T.mjCrashedJoin);
    if (e.code === 'engine') throw new UserError(T.mjEngineJoin);
    if (e.code === 'unreadable') throw new UserError(T.mjUnreadableJoin);
    throw new UserError(T.mjFailedJoin, e.info && e.info.detail);
  }
  const ch = r.check, wrong = Object.keys(ch).filter((k) => !ch[k]);
  if (wrong.length) throw new UserError(fmt(T.mjCheckWrong, { list: wrong.map((k) => T.mjCheckName[k]).join('; ') }));
  const name = `${stem(p.rows[p.joined[0].index].name)} (joined).mp3`;
  const a = addDownload(r.blob, name);
  const out = a.parentElement;
  out.dataset.resultPreview = 'audio'; // tools.mjs RESULTS: the result shown on the page (tests/e2e.cjs)
  listen(a, name);
  out.append(el('p', { class: 'sl-result', id: 'mj-done' }, fmt(T.mjDone, { n: num(p.joined.length), out: name, time: time(lengthOf(p)), frames: num(r.frames), mb: (r.blob.size / MB).toFixed(1) })));
  out.append(el('p', { class: 'hint', id: 'mj-check' }, fmt(T.mjCheckOk, { frames: num(r.frames), marker: p.cbr ? 'Info' : 'Xing' })));
  out.append(el('p', { class: 'hint', id: 'mj-tag' }, tagLine({ ...r.tag, chapters: withChapters ? p.joined.length : 0 }, p.rows[p.joined[0].index].name)));
  const after = seamNotes(p);
  if (after.length) out.append(el('ul', { class: 'mj-notes', id: 'mj-seams-done' }, ...after.map((t) => el('li', {}, t))));
  if (withChapters) out.append(chaptersTable(p, titles));
  if (form.chapters.checked && !withChapters && p.joined.length > LIMITS.chapters) note(fmt(T.mjChaptersOver, { n: num(LIMITS.chapters) }));
  const refused = p.rows.filter((x) => x.code);
  for (const x of refused) note(why(x.code, x.info, x.name));
  note(T.mjKeep);
}));
