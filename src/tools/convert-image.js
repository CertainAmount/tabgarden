import { T, el, fmt, filePicker, run, addDownload, afterLoad, humanSize, zipBlob, importAgain, pickOne, picked, UserError, clearOutput } from '../common.js';
import { workerJobs, progressLine, begun, zipCounted, tally } from '../heavy.js';
import { fileStem, uniqueNames } from '../safe-out.js';
import { planOf, EXT, LABEL, OUT_LIMIT, zipShare } from '../image-plan.js';
import { LIMITS } from '../image-info.js';

// Convert Image. The person picks pictures (JPG, PNG, WebP, GIF, BMP, AVIF); a worker (src/image-convert-worker.js)
// reads each file's header with src/image-info.js and the page shows, under the options and before Convert, what will
// happen to each one (src/image-plan.js planOf: transparent areas, colour profile, orientation, Exif, animation). Convert
// sends the pictures to the worker one at a time: each is drawn upright, written as JPG, PNG or WebP by the browser,
// and its Exif put back; each result has its line with its size before and after and what was done. Several results:
// a ZIP of them too. Counted progress and Stop are the shared ones (src/heavy.js); names from files reach the page as
// text (el() sets textContent), never as HTML.
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576; // the ZIP's count in MB as src/common.js humanSize writes sizes (MB of 1,048,576 bytes); the limits in MiB
const QUIET = 120000;
const PLAN_SHOWN = 8;
const BATCH = 100; // files handed to the worker in one message while they are read
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);

const jobs = workerJobs(import.meta.resolve('../image-convert-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- the choices ----------
// Can this browser write WebP? (a canvas asked for WebP gives PNG where it cannot: MDN HTMLCanvasElement.toBlob)
const canWebp = (() => { try { const c = document.createElement('canvas'); c.width = c.height = 1; return c.toDataURL('image/webp').startsWith('data:image/webp'); } catch { return false; } })();
// format and Exif as round buttons (src/common.js pickOne: a select was cut at 360 px on other pages)
const fmtBox = pickOne('ci-format', T.ciFormat, [['image/jpeg', 'JPG'], ['image/png', 'PNG'], ['image/webp', 'WebP']]);
if (!canWebp) { const w = fmtBox.querySelector('input[value="image/webp"]'); w.disabled = true; w.setAttribute('aria-describedby', 'ci-nowebp'); }
const fmtNow = () => picked('ci-format', 'image/jpeg');
const setFormat = (t) => { const r = fmtBox.querySelector(`input[value="${t}"]`); if (r) r.checked = true; };
const q = el('input', { id: 'ci-quality', type: 'range', min: '50', max: '100', value: '90' });
const qv = el('output', { for: 'ci-quality', id: 'ci-qv' }, '90');
q.addEventListener('input', () => { qv.textContent = q.value; });
const qLabel = el('label', { class: 'ci-quality' }, T.ciQuality + ' ', q, ' ', qv);
const bg = el('input', { id: 'ci-bg', type: 'color', value: '#ffffff' });
const bgLabel = el('label', { class: 'ci-bg' }, T.ciBg + ' ', bg);
const keepBox = pickOne('ci-meta', T.ciMeta, [['noloc', T.ciMetaNoLoc], ['all', T.ciMetaAll], ['none', T.ciMetaNone]]);
const fmtHint = el('p', { class: 'hint', id: 'ci-format-hint', 'aria-live': 'polite' });
// under the Exif choice while "Keep, without location" is on, the Exif is written (JPG, PNG) and a chosen picture has
// Exif (its header, read before Convert): what the location step does not reach, in the words Remove Location uses (its
// engine, src/location-meta.js, does not walk maker notes). The choice is described by it only while it is shown (a
// hidden element named in aria-describedby is still read out)
const metaHint = el('p', { class: 'hint', id: 'ci-meta-hint', hidden: '' }, T.ciMetaNoLocHint);
let current = null; // the chosen files and what was read of them: { files, infos: [], reading, stopped, error, line }
const hasExif = () => !!(current && !current.reading && current.infos.some((x) => x && x.info && x.info.exifBytes));
function syncMetaHint() {
  const on = fmtNow() !== 'image/webp' && picked('ci-meta', 'noloc') === 'noloc' && hasExif();
  metaHint.hidden = !on;
  if (on) keepBox.setAttribute('aria-describedby', 'ci-meta-hint'); else keepBox.removeAttribute('aria-describedby');
}
const choices = el('div', { class: 'ci-choices' }, fmtBox, fmtHint, ...(canWebp ? [] : [el('p', { class: 'hint', id: 'ci-nowebp' }, T.ciNoWebp)]), qLabel, bgLabel, keepBox, metaHint);
const planBox = el('div', { id: 'ci-view', class: 'ci-view', 'aria-live': 'polite' });
// drawn with the first file chosen (no room is kept for them before: tests/e2e.cjs flag options-after-file)
const showChoices = () => { if (!choices.isConnected) opts.append(choices, planBox); };
let formatTouched = false;
const choice = () => ({ type: fmtNow(), quality: Number(q.value) / 100, bg: bg.value, keep: picked('ci-meta', 'noloc') });
function syncChoices() {
  const t = fmtNow();
  qLabel.hidden = t === 'image/png';
  bgLabel.hidden = t !== 'image/jpeg';
  fmtHint.textContent = t === 'image/png' ? T.ciPngHint : t === 'image/webp' ? T.ciWebpHint : T.ciJpgHint;
  syncMetaHint();
}
fmtBox.addEventListener('change', () => { formatTouched = true; syncChoices(); drawPlan(); });
bg.addEventListener('change', () => drawPlan());
keepBox.addEventListener('change', () => { syncChoices(); drawPlan(); });
syncChoices();

// ---------- sentences ----------
const kindLabel = (k) => LABEL[k] || String(k || '').toUpperCase();
// a refusal (from the header, the plan or the worker), in words; link: the page that takes such a file
const LINKS = { same: ['compress-image', 'ciLinkCompress'], heic: ['heic-to-jpg', 'ciLinkHeic'], tiff: ['tiff-to-pdf', 'ciLinkTiff'], pixels: ['resize-image', 'ciLinkResize'], side: ['resize-image', 'ciLinkResize'] };
const WHY = { empty: 'ciEmpty', big: 'ciBig', iccBig: 'ciIccBig', unknown: 'ciUnknown', heic: 'ciHeic', tiff: 'ciTiff', svg: 'ciSvg', same: 'ciSame', pixels: 'ciPixels', side: 'ciSide', webpSide: 'ciWebpSide',
  decode: 'ciDecode', nowebp: 'ciNoWebpFile', encode: 'ciEncode', canvas: 'ciCanvas', memory: 'ciMemory', unreadable: 'ciUnreadable', failed: 'ciFailed', time: 'ciTime', crashed: 'ciCrashed', engine: 'ciEngine' };
// a limit as the sentence writes it: MiB for bytes; megapixels and px as the plan gives them
const limitWords = (e) => num(e.code === 'iccBig' ? e.limit / MiB : e.limit || 0);
function why(file, e, type) {
  const key = e.code === 'decode' && e.cmyk ? 'ciDecodeCmyk' : WHY[e.code] || 'ciFailed';
  return fmt(T[key], { file, kind: kindLabel(e.kind), to: kindLabel(type), w: num(e.w || 0), h: num(e.h || 0), mp: num(Math.ceil((e.w || 0) * (e.h || 0) / 1e4) / 100), // (rounded up: a picture past the limit never reads as the limit)
    limit: limitWords(e), mb: num(LIMITS.bytes / MiB), minutes: num(QUIET / 60000) });
}
const linkOf = (code) => { const l = LINKS[code]; return l ? el('a', { href: `/${document.documentElement.lang || 'en'}/${l[0]}/` }, T[l[1]]) : null; };
// what will happen (and, after Convert, what was done) to a picture, one phrase each
const ITEM = {
  anim: (x) => fmt(x.frames > 1 ? T.ciAnim : T.ciAnimOne, { n: num(x.frames) }), fill: (x) => fmt(T.ciFill, { bg: x.bg }), keepAlpha: () => T.ciKeepAlpha,
  iccConv: (x) => fmt(T.ciIccConv, { name: x.name }), iccSrgb: (x) => fmt(T.ciIccSrgb, { name: x.name }), iccUnnamed: () => T.ciIccUnnamed, cmyk: () => T.ciCmyk,
  depth16: (x) => fmt(T.ciDepth, { n: num(x.depth) }), orient: (x) => fmt(T.ciOrient, { o: x.o }), turned: () => T.ciTurned, gamma: () => T.ciGamma,
  exifWebp: () => T.ciExifWebp, exifRemoved: () => T.ciExifRemoved, exifNoLoc: () => T.ciExifNoLoc, exifAll: () => T.ciExifAll, exifKept: () => T.ciExifKept,
  // (cut: a cut JPEG is drawn as far as it goes, tests/image-convert-e2e.cjs s13; other kinds are not measured)
  cut: (x) => (x.kind === 'jpeg' ? T.ciCut : T.ciCutOther), named: (x) => fmt(T.ciNamed, { ext: x.ext, kind: kindLabel(x.kind) }), jpgPng: () => T.ciJpgPng, unsized: () => T.ciUnsized,
};
// what the worker adds once the picture is written
const EXTRA = { exifBig: 'ciExifBig', exifDropped: 'ciExifDropped' };
const itemsText = (items) => (items.length ? items.map((x) => ITEM[x.code](x)).join('; ') : T.ciNothing);
const sizeText = (w, h) => (w && h ? fmt(T.ciPx, { w: num(w), h: num(h) }) : '');

// ---------- reading the chosen files ----------
let converting = null;
function stepWords(c, p) { return fmt(T.ciReading, { k: num(p.index + 1), n: num(c.files.length) }); }
// BATCH files at a time: 1,500 handed over in one message held the page 0.32 s on a tab slowed 4 times (2026-12-23, the
// copy postMessage makes of each File); the count runs on over the batches. The next batch is sent in the same turn the
// one before ends in, so a job always waits while files are read and Stop finds it.
async function readAll(c) {
  for (let from = 0; from < c.files.length; from += BATCH) {
    const r = await jobs.work({ mode: 'inspect', files: c.files.slice(from, from + BATCH) }, { onProgress: (p) => {
      if (current !== c || p.what !== 'info') return;
      const index = from + p.index;
      c.infos[index] = p.info ? { info: p.info } : { error: p.error };
      if (c.line) c.line.say(stepWords(c, { index }), index === 0 || index + 1 === c.files.length, { done: index + 1, total: c.files.length });
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') c.stopped = true;
    else { const at = c.files[c.infos.filter(Boolean).length] || c.files[0]; c.error = why(at.name, r.error); }
    return;
  }
}
// o: the choices (choice()), read from the page once for all the lines
function lineOf(c, k, o) {
  const type = o.type;
  const f = c.files[k], got = c.infos[k];
  if (!got) return el('li', { class: 'warn' }, fmt(T.ciNotRead, { file: f.name }));
  if (got.error) { const a = linkOf(got.error.code); return el('li', { class: 'warn' }, why(f.name, got.error, type), ...(a ? [' ', a] : [])); }
  const info = got.info, p = planOf(info, { ...o, name: f.name });
  if (p.refuse) { const a = linkOf(p.refuse.code); return el('li', { class: 'warn' }, why(f.name, { kind: info.kind, ...p.refuse }, type), ...(a ? [' ', a] : [])); }
  const head = fmt(T.ciPlanLine, { file: f.name, kind: kindLabel(info.kind), size: sizeText(p.W, p.H) });
  return el('li', {}, el('span', { class: 'ci-name' }, head), ' ', itemsText(p.items));
}
function drawPlan() {
  syncMetaHint();
  const c = current;
  if (!c || c.reading) return;
  if (c.stopped) { planBox.replaceChildren(el('p', { class: 'cx-err', id: 'ci-error' }, T.ciReadStopped)); return; }
  if (c.error) { planBox.replaceChildren(el('p', { class: 'cx-err', id: 'ci-error' }, c.error)); return; }
  // every chosen picture a JPG and the format not chosen yet: PNG is what such a choice asks for
  const read = c.infos.filter((x) => x && x.info);
  let switched = false;
  if (!formatTouched && read.length && read.every((x) => x.info.kind === 'jpeg') && fmtNow() === 'image/jpeg') { setFormat('image/png'); syncChoices(); switched = true; }
  // the choices read once: read again for each of 1,500 pictures, they were looked up through the whole page, list of
  // files and all, 3,000 times and held it 0.5 s on a tab slowed 4 times (2026-12-23)
  const o = choice(), type = o.type;
  let ok = 0;
  for (let k = 0; k < c.files.length; k++) { const g = c.infos[k]; if (g && g.info && !planOf(g.info, { ...o, name: c.files[k].name }).refuse) ok++; }
  const list = el('ul', { id: 'ci-plan', class: 'ci-plan' }, ...c.files.slice(0, PLAN_SHOWN).map((_, k) => lineOf(c, k, o)));
  const kids = [el('p', { class: 'hint ci-summary', id: 'ci-ready' }, fmt(c.files.length === 1 ? T.ciSummaryOne : T.ciSummary, { n: num(c.files.length), ok: num(ok), no: num(c.files.length - ok), to: kindLabel(type) })),
    ...(switched ? [el('p', { class: 'hint', id: 'ci-switched' }, T.ciSwitched)] : []), el('p', { class: 'ci-plan-head' }, T.ciPlanHead), list];
  if (c.files.length > PLAN_SHOWN) {
    // the rest of the lines, made when the fold is opened (a choice of a thousand pictures does not hold the page)
    const rest = el('ul', { class: 'ci-plan' }), more = el('details', { class: 'ci-more' }, el('summary', {}, fmt(T.ciMore, { n: num(c.files.length - PLAN_SHOWN) })), rest);
    more.addEventListener('toggle', () => { if (more.open && !rest.firstChild) rest.append(...c.files.slice(PLAN_SHOWN).map((_, j) => lineOf(c, PLAN_SHOWN + j, o))); });
    kids.push(more);
  }
  planBox.replaceChildren(...kids);
}
async function choose(files) {
  if (converting) { converting.abort(); jobs.stop(); }
  if (current && current.reading) jobs.stop();
  clearOutput(); // (a new choice: the results and notes of the one before go)
  if (!files.length) { current = null; syncMetaHint(); planBox.replaceChildren(); return; }
  showChoices();
  const c = { files: files.slice(), infos: [], reading: true };
  current = c;
  syncMetaHint();
  c.line = progressLine({ id: 'ci-progress', stopId: 'ci-stop', stopLabel: T.ciStop, stopClass: 'btn small', onStop: () => { if (current === c) jobs.stop(); } });
  c.line.say(fmt(T.ciReading, { k: num(0), n: num(files.length) }), true);
  planBox.replaceChildren(c.line.box);
  warm();
  c.ready = (async () => {
    try { await readAll(c); } catch (e) { c.error = fmt(T.ciFailed, { file: files[0].name }); console.warn(e); }
    c.reading = false;
    if (c.line) { c.line.end(); c.line = null; }
    if (current === c) drawPlan();
  })();
  return c.ready;
}
// (HEIC, TIFF and SVG are taken so the page can say where they go, rather than skipping them without a word)
const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif,image/heic,image/heif,image/tiff,image/svg+xml';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.ciSkipped, onChange: (files) => choose(files) });
// the converted pictures next to the originals, under the links (src/result-preview.js), fetched when files are chosen
let rp = null, rpTries = 0, rpLoading = null;
const loadPreview = () => (rp ? Promise.resolve(rp) : navigator.onLine === false ? Promise.resolve(null)
  : (rpLoading ||= importAgain('../result-preview.js', import.meta, rpTries++).then((m) => (rp = m), (e) => { console.warn(e); return null; }).finally(() => { rpLoading = null; })));

// ---------- converting ----------
const STEPS = ['ciStep1', 'ciStep2', 'ciStep3', 'ciStep4'];
// the items begin a sentence of their own after the sizes
const upper = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function doneLine(f, name, r, type, q) {
  const parts = [fmt(T.ciDone, { file: f.name, out: name, size: sizeText(r.W, r.H), before: humanSize(f.size), after: humanSize(r.blob.size), pct: num(Math.round((r.blob.size / Math.max(1, f.size)) * 100)) }), upper(itemsText(r.items)) + '.'];
  if (r.removed) parts.push(fmt(T.ciRemoved, { n: num(r.removed) }));
  for (const x of r.extra) parts.push(T[EXTRA[x]]);
  if (r.blob.size > f.size) parts.push(type === 'image/png' ? T.ciBiggerPng : fmt(T.ciBiggerLossy, { q: num(Math.round(q * 100)) }));
  return parts.join(' ');
}

// After a run the page shows the results with their first row in view (src/common.js run); when the status line above
// them, which names what was skipped or noted, is then above the screen and it fits together with that first row, the
// page scrolls back up to it (a scroll, not a layout shift; measured 2026-12-20 at 360 px with one picture skipped, the
// status line ended 147 px above the screen in Compress Image and 227 px in Convert Image)
const headInView = () => {
  const s = document.getElementById('status').getBoundingClientRect(), first = document.getElementById('output').firstElementChild;
  if (first && s.top < 0 && first.getBoundingClientRect().bottom - s.top + 8 <= innerHeight) scrollBy(0, Math.floor(s.top) - 8);
};
// (ran: Start pressed with no file chosen returns from run() before the task starts, and the page stays where it is)
let ran = false;
document.getElementById('run').addEventListener('click', () => { ran = false; return run(async (note) => {
  ran = true;
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, k) => f !== files[k])) await choose(files);
  const c = current;
  await c.ready;
  if (c.stopped) throw new UserError(T.ciReadStopped);
  if (c.error) throw new UserError(c.error);
  const o = choice(), ext = EXT[o.type];
  // the files this choice can convert, in order; the others are said by the list above and again in the notes
  const todo = [], refused = [];
  for (let k = 0; k < c.files.length; k++) {
    const f = c.files[k], g = c.infos[k];
    if (!g || g.error) { refused.push(g ? why(f.name, g.error, o.type) : fmt(T.ciNotRead, { file: f.name })); continue; }
    const p = planOf(g.info, { ...o, name: f.name });
    if (p.refuse) refused.push(why(f.name, { kind: g.info.kind, ...p.refuse }, o.type)); else todo.push(f);
  }
  if (!todo.length) throw new UserError([fmt(T.ciNoneLeft, { to: kindLabel(o.type) }), ...refused].join(' '));
  loadPreview();
  const names = uniqueNames(todo.map((f) => `${fileStem(f.name, { ext: /\.[^.]{1,10}$/, fallback: 'picture' })}.${ext}`));
  const ctrl = (converting = new AbortController()), end = begun();
  const line = progressLine({ id: 'ci-progress', stopId: 'ci-stop', stopLabel: T.ciStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('ci-view').append(line.box);
  const out = [], pairs = [], failed = [];
  // the results together, counted as each is made (its size is known only then) and as the ZIP writer counts them
  // (zipShare: with its name in the ZIP): one that would take them past OUT_LIMIT
  // is let go, and the run stops there with a sentence that names the limit and the first picture not converted
  const kept = tally({ out: { limit: OUT_LIMIT, code: 'outBig' } });
  let outBig = null;
  let lineText = '', stepAt = 0, tick = 0;
  // a step that lasts: the seconds it has taken, on the line (the encoder of a large picture says nothing while it works)
  const secs = () => { const s = Math.floor((performance.now() - stepAt) / 1000); if (s >= 2) line.say(lineText + fmt(T.ciSecs, { s: num(s) }), true); };
  try {
    for (let k = 0; k < todo.length && !ctrl.signal.aborted; k++) {
      const f = todo[k];
      const say = (s) => { lineText = fmt(T.ciConverting, { file: f.name, k: num(k + 1), n: num(todo.length), s: num(s), step: T[STEPS[s - 1]] }); stepAt = performance.now(); line.say(lineText, s === 1 && (k === 0 || k + 1 === todo.length), { done: k + 1, total: todo.length }); };
      say(1);
      clearInterval(tick); tick = setInterval(secs, 1000);
      const r = await jobs.work({ mode: 'convert', file: f, ...o }, { onProgress: (p) => { if (p.what === 'step') say(p.step); } });
      clearInterval(tick);
      if (r.error) { if (r.error.code === 'stopped') break; failed.push(why(f.name, r.error, o.type)); continue; }
      if (!kept.fits('out', zipShare(r.blob.size, names[k]))) { outBig = fmt(out.length ? T.ciOutBig : T.ciOutBigFirst, { k: num(out.length), n: num(todo.length), limit: num(OUT_LIMIT / MiB), file: f.name }); break; }
      kept.add('out', zipShare(r.blob.size, names[k]));
      const name = names[k];
      out.push({ name, blob: r.blob }); pairs.push({ before: f, after: r.blob, name });
      const a = addDownload(r.blob, name);
      a.parentElement.append(el('p', { class: 'ci-did' }, doneLine(f, name, r, o.type, o.quality)));
    }
    if (out.length > 1 && !ctrl.signal.aborted) {
      const total = out.reduce((n, x) => n + x.blob.size, 0);
      line.say(fmt(T.ciZipping, { done: '0.0', total: (total / MiB).toFixed(1) }), true);
      try {
        const z = await zipCounted(zipBlob, out, { signal: ctrl.signal, onProgress: (d, t) => line.say(fmt(T.ciZipping, { done: (d / MiB).toFixed(1), total: (t / MiB).toFixed(1) }), d === 0 || d === t, { done: d, total: t }) });
        if (z) addDownload(z, 'converted-images.zip', T.downloadAll, true); else note(T.zipTooBig);
      } catch (e) { if (!ctrl.signal.aborted) { console.warn(e); note(T.zipFailed); } }
    }
  } finally {
    clearInterval(tick);
    converting = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  // other files chosen while converting: the run ends without a word of its own over what the page says of the new ones
  if (current !== c) return { say: document.getElementById('status').textContent, kind: '' };
  for (const s of [...refused, ...failed]) note(s);
  if (outBig) { if (!out.length) throw new UserError(outBig); note(outBig); }
  if (ctrl.signal.aborted) {
    if (!out.length) throw new UserError(T.ciStoppedNone);
    note(fmt(T.ciStopped, { k: num(out.length), n: num(todo.length) }));
  } else if (!out.length) throw new UserError(failed.join(' '));
  note(T.ciOriginal);
  const show = await loadPreview();
  if (show) show.compare(pairs);
}).then(() => { if (ran) headInView(); }); });
