import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, progress, setStatus, UserError } from '../common.js';
import { progressLine, pacer, begun, zipCounted, StopError } from '../heavy.js';
import { uniqueNames } from '../safe-out.js';
import { planRepair, quietEnd, exampleWav, WavError } from '../wav-repair.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const big = el('select', { id: 'wav-big' }, el('option', { value: 'rf64' }, T.wavBigRf64), el('option', { value: 'split' }, T.wavBigSplit));
const plan = el('ul', { id: 'wav-plan', class: 'wav-plan', 'aria-live': 'polite' });
// The example: a small broken recording made in this tab (src/wav-repair.js exampleWav; nothing is fetched), taken as a
// chosen file. Its line goes away once files are chosen.
const sample = el('button', { type: 'button', class: 'btn small', id: 'wav-sample' }, T.wavSample);
sample.addEventListener('click', () => {
  const dt = new DataTransfer(), input = document.getElementById('file');
  dt.items.add(new File([exampleWav()], 'example-recording.wav', { type: 'audio/wav', lastModified: Date.now() }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
const sampleRow = el('p', { class: 'hint wav-sample-row' }, T.wavSampleLead + ' ', sample);
opts.append(el('label', { class: 'wav-big' }, T.wavBig + ' ', big), sampleRow, plan);

// ---------- words ----------
const num = (n) => Number(n).toLocaleString('en-US');
const mib = (n) => (n / 1048576).toFixed(1);
const dur = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (s % 60).toFixed(3); return h ? `${h} h ${m} min ${x} s` : m ? `${m} min ${x} s` : `${x} s`; };
// a number and its unit stay on one line ("1.305 s" was cut before its s at 360 px); from: where the text after a file name starts
const tight = (t, from = 0) => t.slice(0, from) + t.slice(from).replace(/(\d) (?=(?:h|min|s|Hz|MiB|GiB)\b)/g, '$1\u00a0');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const CH = (n) => (n === 1 ? T.wavMono : n === 2 ? T.wavStereo : fmt(T.wavChannels, { n }));
const what = (p) => fmt(T.wavAudio, { d: dur(p.seconds), codec: p.format.codec, rate: num(p.format.rate), bits: p.format.bits, ch: CH(p.format.channels) });
// what is wrong with the file (planRepair problems), and what is said besides (its notes)
const PROBLEM = {
  riff: (x) => fmt(x.where === 'ds64' ? T.wavPRiff64 : T.wavPRiff, { said: num(x.said), is: num(x.is) }),
  data0: (x) => (x.where === 'ds64' ? T.wavPData0ds : T.wavPData0),
  dataFF: () => T.wavPDataFF,
  dataPast: (x) => fmt(T.wavPDataPast, { said: num(x.said), avail: num(x.avail) }),
  dataShort: (x) => fmt(T.wavPDataShort, { said: num(x.said), avail: num(x.avail) }),
  dataWrap: (x) => fmt(T.wavPDataWrap, { said: num(x.said), is: num(x.is), k: x.k }),
  chunk: (x) => fmt(T.wavPChunk, { id: x.id.trim(), said: num(x.said), is: num(x.is) }),
  noPad: (x) => fmt(T.wavPNoPad, { id: x.id.trim() }),
  tailCut: (x) => fmt(T.wavPTailCut, { id: x.id.trim(), said: num(x.said), is: num(x.is) }),
  tailDrop: (x) => fmt(T.wavPTailDrop, { id: x.id.trim(), n: num(x.bytes) }),
  partial: (x) => fmt(x.bytes === 1 ? T.wavPPartialOne : T.wavPPartial, { n: x.bytes }),
  fact: (x) => fmt(T.wavPFact, { said: num(x.said), is: num(x.is) }),
  frames: (x) => fmt(T.wavPFrames, { said: num(x.said), is: num(x.is) }),
  big: (x) => (x.to === 'split' ? fmt(T.wavPBigSplit, { n: x.parts }) : T.wavPBigRf64),
  padGuess: () => T.wavPPadGuess,
  tailUnsearched: (x) => fmt(T.wavPTailUnsearched, { mib: num(x.searched / 1048576), is: num(x.is) }),
  layout: () => T.wavPLayout,
};
const NOTE = {
  toEnd: () => T.wavNToEnd,
  tailSearched: (x) => fmt(T.wavNTailSearched, { mib: num(x.searched / 1048576) }),
  foundTag: () => T.wavNFoundTag,
  ownName: (x) => fmt(x.n === 1 ? T.wavNOwnName : T.wavNOwnNames, { list: [...new Set(x.ids.map((k) => k.trim()))].join(', '), n: num(x.bytes) }),
  byteRate: (x) => fmt(T.wavNByteRate, { said: num(x.said), is: num(x.is), block: x.block }),
  stale: (x) => fmt(T.wavNStale, { n: num(x.bytes) }),
  startGuess: (x) => fmt(T.wavNStartGuess, { n: num(x.n), id: x.id.trim() }),
  rest: (x) => fmt({ id3: T.wavNRestId3, zeros: T.wavNRestZeros, short: T.wavNRestShort, other: T.wavNRest }[x.kind], { n: num(x.bytes) }),
};
// "Length 0.000 s → 42 min 3.000 s": what the old header gave, and what the copy holds. A header whose sizes are the
// placeholder, or that says a wrong length for a chunk before the audio, gives none
function lenLine(p) {
  const was = p.saidSeconds == null || p.problems.some((x) => x.code === 'chunk') ? null : dur(p.saidSeconds), now = dur(p.seconds);
  return fmt(was === null ? T.wavLenNew : was === now ? T.wavLenSame : T.wavLen, { was, now });
}
// What of the end is zeros (or, in 8-bit PCM, 128): said from 1 second or a tenth of the audio on. q: quietEnd's answer,
// which may have been stopped before the first other byte: then "at least"
function quietLine(p, q) {
  if (!q || q.value == null) return '';
  const s = Math.floor(q.bytes / p.format.blockAlign) / p.format.rate, all = q.done && q.bytes === p.audioBytes;
  if (!s || (!all && s < 1 && q.bytes < p.audioBytes / 10)) return '';
  const v = { d: dur(s), codec: p.format.codec };
  if (q.value === 128) return fmt(all ? T.wavQuietAll128 : q.done ? T.wavQuietEnd128 : T.wavQuietLeast128, v);
  if (p.format.bits === 8) return fmt(all ? T.wavQuietAll8 : q.done ? T.wavQuietEnd8 : T.wavQuietLeast8, v);
  return fmt(all ? T.wavQuietAll : q.done ? T.wavQuietEnd : T.wavQuietLeast, v);
}
// What is wrong, what the copy holds, what is kept, what is left out, and what was seen besides: a sentence each
function points(p, done, q) {
  const n = p.outputs.length, out = [];
  if (!p.unchanged) {
    out.push(...p.problems.map((x) => cap(PROBLEM[x.code](x)) + '.'));
    out.push(fmt(n > 1 ? (done ? T.wavDoneN : T.wavPlanN) : done ? T.wavDone : T.wavPlan, { n, bytes: num(p.audioBytes), what: what(p) }));
    if (p.kept.length) out.push(fmt(T.wavKept, { list: [...new Set(p.kept.map((k) => k.trim()))].join(', ') }));
    out.push(p.leftOut.audio ? fmt(p.leftOut.audio === 1 ? T.wavLeftOne : T.wavLeft, { n: num(p.leftOut.audio) }) : T.wavLeftNone);
    if (p.leftOut.name) out.push(fmt(p.leftOut.name === 1 ? T.wavLeftNameOne : T.wavLeftName, { n: p.leftOut.name }));
    if (p.leftOut.reserved) out.push(fmt(T.wavLeftJunk, { n: num(p.leftOut.reserved) }));
  }
  return [...out, ...p.notes.map((x) => NOTE[x.code](x)), quietLine(p, q)].filter(Boolean);
}
const noneLine = (f, p) => fmt(p.notes.some((x) => x.code === 'rest') ? T.wavNoneRest : T.wavNone, { file: f.name, what: what(p) });
// the sentences as a list under the line of the file (a space between them, so the text read as one keeps them apart)
const list = (lines) => (lines.length ? [' ', el('ul', { class: 'wav-points' }, ...lines.flatMap((t, i) => (i ? [' ', el('li', {}, tight(t))] : [el('li', {}, tight(t))])))] : []);
const WHY = { head: T.wavWhyHead, chunk: T.wavWhyChunk, ds64: T.wavWhyDs64, twofmt: T.wavWhyTwoFmt, tail: T.wavWhyTail, wrong: T.wavWhyWrong, tailBig: T.wavWhyTailBig };
function sentence(e, f) {
  if (!(e instanceof WavError)) return null;
  const v = { file: f.name };
  if (e.code === 'empty') return fmt(T.errEmpty, v);
  if (e.code === 'codec') return fmt(T.wavCodec, { ...v, tag: '0x' + e.info.tag.toString(16).toUpperCase().padStart(4, '0') });
  if (e.code === 'structure') return fmt(T.wavStructure, { ...v, why: WHY[e.info.why] || '' });
  if (e.code === 'fmtbad') return fmt(T.wavFmtBad, { ...v, bits: num(e.info.bits), ch: num(e.info.channels), block: num(e.info.blockAlign) });
  const s = fmt({ notwav: T.wavNotWav, bigendian: T.wavBigEndian, nofmt: T.wavNoFmt, nodata: T.wavNoData, noaudio: T.wavNoAudio }[e.code] || T.errUnknownFile, v);
  return s;
}
// a file with no usable header or format chunk: the page that writes a new header for sound without one
const rawLink = (e) => (e instanceof WavError && ['notwav', 'nofmt', 'fmtbad'].includes(e.code) ? { href: `/${document.documentElement.lang || 'en'}/raw-pcm-to-wav/`, text: T.wavRawLink } : undefined);
// what to do there, beside the link: that page takes files by their name (its accept list has no .wav), so a copy is
// renamed; and where the audio starts, when it is known
const rawHow = (e) => (rawLink(e) ? [T.wavRawName, e.info.dataAt ? fmt(T.wavRawSkip, { n: num(e.info.dataAt) }) : ''].filter(Boolean).join(' ') : '');
// any other failure: the browser could not read the file, or ran out of memory
const failure = (e, f) => [sentence(e, f), rawHow(e)].filter(Boolean).join(' ') || fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name });

// ---------- after choosing (and when the 4 GiB choice changes) ----------
// Each header is read and the line says what Start will do; nothing is saved yet. The files are counted, with Stop. How
// much of the end of the audio is zeros is looked at after that: the first 16 MiB of it with the lines, more only when
// the zeros go on that far, counted, with Stop, and Start does not wait for it.
const QUICK = 16 << 20;
const quiet = new WeakMap(); // File -> { key, q }: how far quietEnd got, used again by Start
const quietOf = (f, p) => { const key = `${p.dataAt}/${p.audioBytes}`; let x = quiet.get(f); if (!x || x.key !== key) quiet.set(f, (x = { key, q: { value: undefined, bytes: 0, done: false } })); return x.q; };
// The results say for each file what its line above Start said, so that line is put away and nothing is there twice (on
// screen or read out): all of them as Start is pressed, where a move is the person's own (put away as the run ended, what
// is under the tool box moved in view, 0.10 at 360 px, tests/e2e.cjs section cls); when the run ends, the lines of the
// files it did not get to (Stop) come back. Files that are all refused keep their lines (see the end of the run). All are
// drawn anew when the files or the choice change. The list is a live region only while it is drawn after choosing: a line
// that comes back is not read out over the status line.
const lineOf = new Map(); // File -> { li, p }: its line, and its plan unless it is refused
function putAway(said) {
  const start = document.getElementById('run'), top = start.getBoundingClientRect().top;
  for (const [f, { li }] of lineOf) li.hidden = said.has(f);
  plan.hidden = lineOf.size > 0 && [...lineOf.keys()].every((f) => said.has(f));
  // Start and the status line stay where they are on the screen: without this, two files at 360 px ended in the middle of the results
  const by = start.getBoundingClientRect().top - top;
  if (by) scrollBy({ top: by, behavior: 'instant' });
}
// a counted line with Stop, put in once the work has taken a moment (a small file needs none): above the lines of the files
// while they are read, under the status line during a run. Above the lines it was off the screen after Start on a phone
// (two files at 360 px: 407 px above the top), and Stop with it.
function counted(ctrl, place = (box) => plan.before(box)) {
  const line = progressLine({ id: 'wav-progress', stopId: 'wav-stop', stopLabel: T.wavStop, stopClass: 'btn small', boxClass: 'wav-busy', onStop: () => ctrl.abort() });
  const t0 = Date.now();
  return { end: line.end, say: (text, now, count) => { if (!line.box.isConnected && Date.now() - t0 > 200) place(line.box); line.say(text, now, count); } };
}
const zerosLine = (f, x) => fmt(x.what === 'zeros' ? T.wavZerosLine : T.wavQuietLine, { file: f.name, done: mib(x.done), total: mib(x.total) });
let reading = null; // the AbortController of the reading now
async function preview(files) {
  if (reading) reading.abort();
  sampleRow.hidden = files.length > 0;
  plan.replaceChildren(); // the lines of the files chosen before: gone at once, not only when these are read
  lineOf.clear(); plan.hidden = false; plan.setAttribute('aria-live', 'polite');
  if (!files.length) { reading = null; return; }
  const ctrl = reading = new AbortController(), end = begun(), line = counted(ctrl), rows = [];
  let stopped = false;
  try {
    for (const [k, f] of files.entries()) {
      const at = () => line.say(fmt(T.wavReading, { i: num(k + 1), n: num(files.length), file: f.name }), false, { done: k, total: files.length });
      at();
      const pace = pacer(ctrl.signal, (x) => { if (x && x.what) line.say(zerosLine(f, x), false, { ...x, step: f.name }); else at(); });
      const tick = async (x) => pace(x || {});
      let p = null, e = null;
      try { p = await planRepair(f, { big: big.value, pace: tick }); await quietEnd(f, p, { q: quietOf(f, p), limit: QUICK, pace: tick }); } catch (x) { if (x instanceof StopError) throw x; e = x; }
      if (!p && !(e instanceof WavError)) console.warn(e);
      rows.push({ f, p, e, li: el('li', {}) });
      if (p) drawRow(rows[k]);
      else { const link = rawLink(e); rows[k].li.append(failure(e, f), ...(link ? [' ', el('a', { href: link.href }, link.text)] : [])); }
    }
  } catch (e) { if (!(e instanceof StopError)) throw e; stopped = true; }
  if (reading !== ctrl) { line.end(); end(true); return; } // other files, or Start: that reading draws the page
  for (const r of rows) lineOf.set(r.f, r);
  plan.replaceChildren(...rows.map((r) => r.li), ...(stopped ? [el('li', { id: 'wav-stopped' }, fmt(T.wavReadStopped, { n: num(rows.length), all: num(files.length) }))] : []));
  try { // zeros that go on: the rest of them
    for (const r of stopped ? [] : rows) {
      if (!r.p) continue;
      const q = quietOf(r.f, r.p);
      if (q.done || q.value == null) continue;
      const pace = pacer(ctrl.signal, (x) => line.say(zerosLine(r.f, x), false, { ...x, step: 'quiet ' + r.f.name }));
      try { await quietEnd(r.f, r.p, { q, pace }); } finally { if (reading === ctrl) drawRow(r); }
    }
  } catch (e) { if (e instanceof StopError) stopped = true; else console.warn(e); } // (the file could not be read further: "at least" what was seen)
  line.end(); end(stopped);
  if (reading === ctrl) reading = null;
}
// textContent only: file names are never read as HTML
function drawRow({ f, p, li }) {
  const q = quietOf(f, p);
  li.replaceChildren(p.unchanged ? tight(noneLine(f, p), f.name.length) : el('strong', { class: 'wav-len' }, `${f.name}: ${tight(lenLine(p))}`), ...list(points(p, false, q)));
}
// A Listen button under each copy's link. Pressed, it becomes an <audio controls> on the link's own Blob address (no
// second copy of the audio) and plays. Not an <audio preload="none"> from the start: Chromium 128 reads a blob: address
// at once whatever preload says (readyState 4 within 1.5 s, 2026-12-11), so every copy of a batch would be opened by
// the browser's media player as soon as the run ends; a player made only on a press reads only the copy asked for.
// Playing one copy pauses the others. A copy the browser does not play (in our test: 64-bit float) gets a sentence in
// place of the player. A new run first clears the results (src/common.js clearOutput revokes their addresses); the
// players made are then stopped and let go of here.
let players = [];
function letGo() {
  for (const [au, stop] of players) { stop.abort(); au.pause(); au.removeAttribute('src'); au.load(); }
  players = [];
}
function player(a, name) {
  const label = fmt(T.wavListen, { file: name });
  const btn = el('button', { type: 'button', class: 'btn wav-listen', 'aria-label': label }, T.wavListenBtn);
  const say = el('p', { class: 'wav-noplay', role: 'status' });
  btn.addEventListener('click', () => {
    const stop = new AbortController();
    const au = el('audio', { class: 'wav-play', controls: '', 'aria-label': label });
    au.addEventListener('error', () => { const held = document.activeElement === au; au.hidden = true; say.textContent = fmt(T.wavNoPlay, { file: name }); if (held) a.focus(); }, { signal: stop.signal }); // the hidden player cannot keep the focus: it goes to this copy's download link, not to the top of the page
    au.addEventListener('play', () => { for (const [o] of players) if (o !== au) o.pause(); }, { signal: stop.signal });
    au.src = a.href;
    players.push([au, stop]);
    btn.replaceWith(au);
    au.focus();
    au.play().catch(() => {}); // a copy it cannot play: the error event above says so
  }, { once: true });
  a.after(btn, say);
  a.parentElement.dataset.resultPreview = 'audio'; // tools.mjs RESULTS: the result shown on the page (tests/e2e.cjs)
}

const picker = filePicker({ accept: 'audio/wav,audio/x-wav,audio/wave,audio/vnd.wave,.wav,.wave,.bwf', multiple: true, reorder: false, skipped: T.wavSkipped, onChange: (files) => preview(files || []) });
big.addEventListener('change', () => preview(picker.files));

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  letGo();
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (reading) { reading.abort(); reading = null; } // what the reading after choosing has seen of the zeros is used as it is
  const ctrl = new AbortController(), end = begun(), line = counted(ctrl, (box) => document.getElementById('status').after(box)), output = document.getElementById('output');
  plan.setAttribute('aria-live', 'off');
  putAway(new Set(lineOf.size > 1 && [...lineOf.values()].every((r) => !r.p) ? [] : lineOf.keys()));
  { const s = document.getElementById('wav-stopped'); if (s) s.remove(); } // ("Start reads the rest": it does now)
  const made = [], failed = [], none = [], refused = [];
  let stopped = false, link, said = new Set(); // said: the files whose line the results repeat
  try {
    // 1. every file is planned: its copies are slices of the original, so this reads headers, not the audio
    for (const [k, f] of files.entries()) {
      progress(k + 1, files.length);
      if (files.length === 1) setStatus(fmt(T.wavWorking, { file: f.name }));
      const at = () => line.say(fmt(T.wavRepairing, { i: num(k + 1), n: num(files.length), file: f.name }), false, { done: k, total: files.length });
      at();
      const pace = pacer(ctrl.signal, (x) => { if (x && x.what) line.say(zerosLine(f, x), false, { ...x, step: f.name }); else at(); });
      const tick = async (x) => pace(x || {});
      try {
        const p = await planRepair(f, { big: big.value, pace: tick }), q = quietOf(f, p);
        if (!q.done && q.value === undefined) await quietEnd(f, p, { q, limit: QUICK, pace: tick });
        if (p.unchanged) none.push({ f, p, q }); else made.push({ f, p, q });
      } catch (e) {
        if (e instanceof StopError) { stopped = true; break; }
        if (!(e instanceof WavError)) console.warn(e);
        const why = failure(e, f);
        failed.push(why); refused.push({ f, why }); link ||= rawLink(e);
      }
    }
    // 2. names (two files of the same name give two names), links, one line per file
    const outs = made.flatMap((m) => m.p.outputs.map((o, i) => ({ m, o, i, last: i === m.p.outputs.length - 1, name: `${baseName(m.f.name)}-repaired${m.p.outputs.length > 1 ? `-part${i + 1}` : ''}.wav` })));
    uniqueNames(outs.map((x) => x.name)).forEach((name, k) => { outs[k].name = name; });
    for (const { m, o, i, last, name } of outs) {
      // the length before and after, the download, and under it the sentences
      const a = addDownload(o.blob, name), row = a.parentElement;
      if (!i) row.prepend(el('p', { class: 'wav-len' }, `${m.f.name}: ${tight(lenLine(m.p))}`));
      player(a, name);
      if (m.p.outputs.length > 1) row.append(el('p', { class: 'wav-part' }, tight(fmt(T.wavPart, { i: i + 1, n: m.p.outputs.length, d: dur(o.seconds) }))));
      if (last) row.append(...list(points(m.p, true, m.q)));
    }
    for (const { f, p, q } of none) output.append(el('div', { class: 'wav-result' }, tight(noneLine(f, p), f.name.length), ...list(points(p, true, q))));
    if (stopped) failed.unshift(fmt(T.wavStopped, { n: num(made.length + none.length + failed.length), all: num(files.length) }));
    said = new Set([...made, ...none, ...refused].map((x) => x.f));
    const noneNote = none.length ? fmt(none.length === 1 ? T.wavNoneCountOne : T.wavNoneCount, { n: num(none.length) }) : '';
    // several files refused and no copy: their sentences stay the list above Start, one line each with its link, and the
    // status line points there (as one paragraph under Start they were the same words again, and hard to read)
    if (!outs.length && refused.length > 1 && refused.every((x) => lineOf.has(x.f) && lineOf.get(x.f).li.textContent.startsWith(x.why))) {
      said = new Set(none.map((x) => x.f));
      throw new UserError([...(stopped ? failed.slice(0, 1) : []), fmt(T.wavNotRepaired, { n: num(refused.length) }), noneNote].filter(Boolean).join(' '));
    }
    if (!outs.length && failed.length) throw new UserError([...failed, noneNote].filter(Boolean).join(' '), undefined, link);
    if (!outs.length) { note(noneNote); return; }
    for (const s of failed) note(s);
    if (noneNote) note(noneNote);
    if (link) output.append(el('p', { class: 'err-link' }, el('a', { href: link.href }, link.text)));
    // 3. several copies: a ZIP of them too, counted in bytes, with Stop (the copies stay as separate links)
    if (outs.length > 1 && !stopped) {
      const zip = (list) => zipAndDownload(list, 'repaired-wav.zip', (m) => { if (!ctrl.signal.aborted) note(m); });
      try {
        await zipCounted(zip, outs.map((x) => ({ name: x.name, blob: x.o.blob })), { signal: ctrl.signal, onProgress: (d, t) => line.say(fmt(T.wavZipping, { done: mib(d), total: mib(t) }), d === 0 || d === t, { done: d, total: t, step: 'zip' }) });
      } catch (e) {
        if (!(e instanceof StopError)) throw e;
        stopped = true;
        if (!output.querySelector('a.dl[data-all]')) note(T.wavZipStopped); // (Stop pressed as the last bytes were written: the ZIP is there)
      }
    }
  } finally { line.end(); end(stopped); putAway(said); }
}));
