import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, progress, setStatus, UserError } from '../common.js';
import { planRepair, WavError } from '../wav-repair.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const big = el('select', { id: 'wav-big' }, el('option', { value: 'rf64' }, T.wavBigRf64), el('option', { value: 'split' }, T.wavBigSplit));
const plan = el('ul', { id: 'wav-plan', class: 'wav-plan', 'aria-live': 'polite' });
opts.append(el('label', { class: 'wav-big' }, T.wavBig + ' ', big), plan);

const num = (n) => Number(n).toLocaleString('en-US');
const dur = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (s % 60).toFixed(3); return h ? `${h} h ${m} min ${x} s` : m ? `${m} min ${x} s` : `${x} s`; };
const CH = (n) => (n === 1 ? T.wavMono : n === 2 ? T.wavStereo : fmt(T.wavChannels, { n }));
const what = (p) => fmt(T.wavAudio, { d: dur(p.seconds), codec: p.format.codec, rate: num(p.format.rate), bits: p.format.bits, ch: CH(p.format.channels) });
const PROBLEM = {
  riff: (x) => fmt(x.where === 'ds64' ? T.wavPRiff64 : T.wavPRiff, { said: num(x.said), is: num(x.is) }),
  data0: (x) => (x.where === 'ds64' ? T.wavPData0ds : T.wavPData0),
  dataFF: () => T.wavPDataFF,
  dataPast: (x) => fmt(T.wavPDataPast, { said: num(x.said), avail: num(x.avail) }),
  dataShort: (x) => fmt(T.wavPDataShort, { said: num(x.said), avail: num(x.avail) }),
  dataWrap: (x) => fmt(T.wavPDataWrap, { said: num(x.said), is: num(x.is), k: x.k }),
  chunk: (x) => fmt(T.wavPChunk, { id: x.id.trim(), said: num(x.said), is: num(x.is) }),
  partial: (x) => fmt(x.bytes === 1 ? T.wavPPartialOne : T.wavPPartial, { n: x.bytes }),
  fact: (x) => fmt(T.wavPFact, { said: num(x.said), is: num(x.is) }),
  frames: (x) => fmt(T.wavPFrames, { said: num(x.said), is: num(x.is) }),
  big: (x) => (x.to === 'split' ? fmt(T.wavPBigSplit, { n: x.parts }) : T.wavPBigRf64),
  padGuess: () => T.wavPPadGuess,
  tailUnsearched: (x) => fmt(T.wavPTailUnsearched, { mib: num(x.searched / 1048576), is: num(x.is) }),
  layout: () => T.wavPLayout,
};
// "{file}: the data chunk says 0 bytes...; ... The copy: ..." — what is wrong, what changes, what the copy holds
function line(f, p, done) {
  if (p.unchanged) return fmt(T.wavNone, { file: f.name, what: what(p) });
  const said = p.saidSeconds != null && p.saidSeconds !== p.seconds ? ' ' + fmt(T.wavSaid, { d: dur(p.saidSeconds) }) : '';
  const kept = p.kept.length ? ' ' + fmt(T.wavKept, { list: [...new Set(p.kept.map((k) => k.trim()))].join(', ') }) : '';
  const n = p.outputs.length;
  return fmt(n > 1 ? (done ? T.wavDoneN : T.wavPlanN) : done ? T.wavDone : T.wavPlan, { file: f.name, n, problems: p.problems.map((x) => PROBLEM[x.code](x)).join('; '), bytes: num(p.audioBytes), what: what(p) }) + said + kept;
}
const WHY = { head: T.wavWhyHead, chunk: T.wavWhyChunk, ds64: T.wavWhyDs64, twofmt: T.wavWhyTwoFmt };
function sentence(e, f) {
  if (!(e instanceof WavError)) return null;
  const v = { file: f.name };
  if (e.code === 'empty') return fmt(T.errEmpty, v);
  if (e.code === 'codec') return fmt(T.wavCodec, { ...v, tag: '0x' + e.info.tag.toString(16).toUpperCase().padStart(4, '0') });
  if (e.code === 'structure') return fmt(T.wavStructure, { ...v, why: WHY[e.info.why] || '' });
  return fmt({ notwav: T.wavNotWav, bigendian: T.wavBigEndian, nofmt: T.wavNoFmt, nodata: T.wavNoData, noaudio: T.wavNoAudio }[e.code] || T.errUnknownFile, v);
}

// after choosing (and when the 4 GiB choice changes): read each header and say what Start will do; nothing is saved yet
let shown = 0;
async function preview(files) {
  const n = ++shown;
  const lines = [];
  for (const f of files) {
    let t;
    try { t = line(f, await planRepair(f, { big: big.value }), false); } catch (e) { t = sentence(e, f) || fmt(T.errUnknownFile, { file: f.name }); }
    lines.push(t);
  }
  if (n !== shown) return; // a newer choice is being read
  plan.replaceChildren(...lines.map((t) => el('li', {}, t))); // textContent: file names are never read as HTML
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
  const out = [], failed = [];
  let none = 0;
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    if (files.length === 1) setStatus(fmt(T.wavWorking, { file: f.name }));
    try {
      const p = await planRepair(f, { big: big.value });
      if (p.unchanged) { none++; document.getElementById('output').append(el('p', { class: 'wav-result' }, line(f, p, true))); continue; }
      const several = p.outputs.length > 1;
      let a;
      for (const [i, o] of p.outputs.entries()) {
        const name = `${baseName(f.name)}-repaired${several ? `-part${i + 1}` : ''}.wav`;
        out.push({ name, blob: o.blob });
        a = addDownload(o.blob, name);
        player(a, name);
        if (several) a.parentElement.append(el('p', { class: 'wav-part' }, fmt(T.wavPart, { i: i + 1, n: p.outputs.length, d: dur(o.seconds) })));
      }
      a.parentElement.append(el('p', { class: 'wav-result' }, line(f, p, true)));
    } catch (e) {
      const s = sentence(e, f);
      if (!s) { console.warn(e); failed.push(fmt(/allocation|memory|array length/i.test(String(e && e.message)) ? T.errMemory : T.errUnknownFile, { file: f.name })); }
      else failed.push(s);
    }
  }
  if (!out.length && failed.length) throw new UserError(failed.join(' ') + (none ? ' ' + fmt(none === 1 ? T.wavNoneCountOne : T.wavNoneCount, { n: none }) : ''));
  if (!out.length && !failed.length) { note(fmt(none === 1 ? T.wavNoneCountOne : T.wavNoneCount, { n: none })); return; }
  for (const s of failed) note(s);
  if (none) note(fmt(none === 1 ? T.wavNoneCountOne : T.wavNoneCount, { n: none }));
  if (out.length > 1) await zipAndDownload(out, 'repaired-wav.zip', note);
}));
