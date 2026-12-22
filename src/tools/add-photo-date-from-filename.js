import { T, el, fmt, filePicker, run, setStatus, addDownload, afterLoad, preloadZip, zipBlob, progress, canvasToBlob, UserError } from '../common.js';
import { workerJobs, progressLine, zipCounted, StopError } from '../heavy.js';
import { rowText, sortRow, countsLine } from '../name-dates-text.js';
import { fileStem, uniqueNames } from '../safe-out.js';

// Photo Date from Filename. The person picks photos (often hundreds); a worker (src/name-dates-worker.js with
// src/name-dates.js) reads the date written in each name and the date inside each file, and the page shows a count of
// each kind and a table: name, the date in the name and which form of name it is, the date in the file now, and what
// happens. Start asks the worker for the copies: one file, or a link per file and a ZIP of all, each under its own
// name. Every value from a file reaches the page through el() as text. Before a file is chosen, a button puts three small
// pictures drawn here into the list, to see the table without photos of one's own.
preloadZip(); // fflate for the ZIP; fetched when idle after load, so the page still works offline later
const num = (n) => Number(n).toLocaleString('en-US');
const ROWS = 500;          // table rows drawn; the rest are counted and saved the same way
const QUIET = 120000;      // ms without a word from the worker (it reports after every file) before it is stopped
const MIB = 1048576;

const jobs = workerJobs(import.meta.resolve ? import.meta.resolve('../name-dates-worker.js') : new URL('../name-dates-worker.js', import.meta.url).href, { quiet: QUIET });
const saveData = !!(navigator.connection && navigator.connection.saveData);
if (!saveData) afterLoad(() => jobs.warm());

// ---------- the choices ----------
const opts = document.getElementById('options');
const box = (id, label, on) => { const i = el('input', { id, type: 'checkbox', ...(on ? { checked: '' } : {}) }); return [i, el('label', { class: 'cx-check pfn-check' }, i, el('span', {}, ' ' + label))]; };
const [number, numberL] = box('pfn-number', T.pfnNumber, true), [maybe, maybeL] = box('pfn-maybe', T.pfnMaybe, false), [overwrite, overwriteL] = box('pfn-overwrite', T.pfnOverwrite, false);
// drawn once files are chosen (no space is kept for them before: their height changes with the width of the screen)
const drawOptions = () => { if (!opts.querySelector('#pfn-meaning')) opts.append(el('p', { class: 'hint', id: 'pfn-meaning' }, T.pfnMeaning), numberL, maybeL, overwriteL); };
const view = el('div', { class: 'pfn-view', id: 'pfn-view', 'aria-live': 'polite' });
document.getElementById('run-hint').after(view); // below the button: the table grows with the files and would push it off a phone screen
const today = () => { const t = new Date(); return `${t.getFullYear()}:${String(t.getMonth() + 1).padStart(2, '0')}:${String(t.getDate()).padStart(2, '0')}`; };
const choices = () => ({ today: today(), number: number.checked, maybe: maybe.checked, overwrite: overwrite.checked });

// ---------- sentences (src/name-dates-text.js) ----------
const textOf = (row) => rowText(row, T, { number: number.checked, overwrite: overwrite.checked });
function table(rows) {
  const shown = rows.slice(0, ROWS);
  const wrap = el('div', { class: 'cx-table pfn-table', role: 'region', 'aria-labelledby': 'pfn-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', { id: 'pfn-rows' },
    el('caption', { id: 'pfn-cap' }, rows.length > ROWS ? fmt(T.pfnCaptionMore, { n: num(ROWS), total: num(rows.length) }) : T.pfnCaption),
    el('thead', {}, el('tr', {}, ...[T.pfnColFile, T.pfnColName, T.pfnColForm, T.pfnColNow, T.pfnColDo].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...shown.map((row) => { const x = textOf(row); return el('tr', { class: 'pfn-' + sortRow(row) }, el('th', { scope: 'row' }, x.name), el('td', {}, x.date), el('td', {}, x.form), el('td', {}, x.now), el('td', {}, x.does)); }))));
  return [wrap, el('p', { class: 'hint pfn-wide', hidden: '' }, T.pfnWide), ...(rows.length > ROWS ? [el('p', { class: 'hint' }, fmt(T.pfnMore, { n: num(rows.length - ROWS) }))] : [])];
}
const wide = () => { const t = view.querySelector('.pfn-table'), h = view.querySelector('.pfn-wide'); if (t && h) h.hidden = t.scrollWidth <= t.clientWidth + 1; };
addEventListener('resize', wide);
const REFUSE = { stopped: 'pfnStopped', time: 'pfnTime', engine: 'pfnEngine', crashed: 'pfnCrashed' };

// ---------- reading the files (the table), and Stop ----------
let current = null; // { files, rows, error, ask }
let line = null, zipping = null; // zipping: the AbortController of the ZIP being made
const busy = (text, now = false) => { if (!line) { line = progressLine({ id: 'pfn-progress', stopId: 'pfn-stop', stopLabel: T.pfnStop, onStop: () => { if (zipping) zipping.abort(); else jobs.stop(); }, boxClass: 'pfn-busy' }); opts.prepend(line.box); } line.say(text, now); };
const idle = () => { if (line) line.end(); line = null; };
const said = (pr, write) => fmt(write ? T.pfnProgressWrite : T.pfnProgress, { i: num(Math.min(pr.done + 1, pr.total)), n: num(pr.total), file: pr.file || '' });
let asks = 0;
async function scan(files) {
  const c = { files, rows: null, error: null, ask: ++asks };
  current = c;
  if (!files.length) { view.replaceChildren(); sampleRow.hidden = false; return c; }
  view.replaceChildren(el('p', { class: 'hint' }, fmt(T.pfnReading, { n: num(files.length) })));
  busy(said({ done: 0, total: files.length, file: files[0].name }));
  const r = await jobs.work({ files, opts: choices(), edit: false }, { onProgress: (pr) => { if (current === c) busy(said(pr), pr.done >= pr.total); } });
  if (current !== c) return c; // other files or choices since: their answer is drawn instead
  idle();
  if (r.error) { c.error = T[REFUSE[r.error.code]] || T.pfnEngine; view.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return c; }
  c.rows = r.rows;
  view.replaceChildren(el('p', { class: 'hint', id: 'pfn-counts' }, countsLine(c.rows, T)), ...table(c.rows));
  wide();
  return c;
}
// the three example pictures (drawn when the button is pressed: a sky, a sun and a hill with the file name written on
// it), read like any chosen file: a day and a number, a time to the second, no date. The row goes while files are chosen,
// so a second press cannot add them twice; Start is left to the person
const SAMPLES = [['IMG-20230514-WA0007.jpg', '#2c6fb3'], ['KakaoTalk_20230514_210312123.jpg', '#3d3a63'], ['holiday.jpg', '#3f7f8c']];
async function samplePicture([name, sky]) {
  const c = el('canvas'); c.width = 640; c.height = 480;
  const g = c.getContext('2d');
  g.fillStyle = sky; g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#f7c948'; g.beginPath(); g.arc(500, 120, 50, 0, 2 * Math.PI); g.fill();
  g.fillStyle = '#3f6e3a'; g.beginPath(); g.ellipse(260, 500, 460, 170, 0, 0, 2 * Math.PI); g.fill();
  g.fillStyle = '#ffffff'; g.font = '24px sans-serif'; g.fillText(name, 30, 240, 580);
  return new File([await canvasToBlob(c, 'image/jpeg', 0.9)], name, { type: 'image/jpeg' });
}
const sampleBtn = el('button', { type: 'button', id: 'pfn-sample', class: 'btn small' }, T.pfnSampleBtn);
const sampleRow = el('p', { class: 'hint pfn-sample' }, T.pfnSampleLead + ' ', sampleBtn);
opts.append(sampleRow);
sampleBtn.addEventListener('click', async () => {
  sampleBtn.disabled = true;
  try {
    const dt = new DataTransfer(), input = document.getElementById('file');
    for (const s of SAMPLES) dt.items.add(await samplePicture(s));
    if (chosen.length) return; // (files chosen while the pictures were drawn: not mixed with them)
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (e) { console.warn(e); setStatus(T.pfnSampleFail, 'err'); } finally { sampleBtn.disabled = false; }
});
let chosen = [];
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/gif,video/mp4,video/quicktime,.heic,.heif,.mov,.mp4', multiple: true, reorder: false, skipped: T.pfnSkipped, onChange: (files) => { chosen = files; jobs.stop(); if (!files.length) idle(); else { sampleRow.hidden = true; drawOptions(); } setTimeout(() => scan(chosen)); } }); // (other files chosen: the work on the files before ends as stopped)
for (const i of [number, maybe, overwrite]) i.addEventListener('change', () => { if (chosen.length) { jobs.stop(); scan(chosen); } });

// ---------- Start: the copies ----------
// the copy's date as the ZIP entry's local date and time (the ZIP format holds 1980 to 2107; fflate 1980 to 2099)
const asLocal = (d) => { const m = d && /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(d); if (!m || +m[1] < 1980 || +m[1] > 2099) return null; return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]); };
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  jobs.stop();
  const c = { files, ask: ++asks }; current = c;
  busy(said({ done: 0, total: files.length, file: files[0].name }, true));
  const r = await jobs.work({ files, opts: choices(), edit: true }, { onProgress: (pr) => { busy(said(pr, true), pr.done >= pr.total); progress(Math.min(pr.done + 1, pr.total), pr.total); } });
  idle();
  if (r.error && (r.error.code === 'outBig' || r.error.code === 'outMany')) // the worker's totals, before any copy came back (src/name-dates.js outputTotals)
    throw new UserError(fmt(r.error.code === 'outMany' ? T.pfnOutMany : T.pfnOutBig, { n: num(r.error.n), mb: num(Math.ceil(r.error.bytes / MIB)), limit: num(Math.ceil(r.error.limit / MIB)), max: num(r.error.limit) }));
  if (r.error) throw new UserError(T[REFUSE[r.error.code]] || T.pfnEngine);
  const rows = r.rows;
  view.replaceChildren(el('p', { class: 'hint', id: 'pfn-counts' }, countsLine(rows, T)), ...table(rows)); wide();
  const made = rows.filter((x) => x.blob);
  if (!made.length) throw new UserError(fmt(T.pfnNothing, { counts: countsLine(rows, T) }));
  // each copy under its own name (made safe to save, and different from the others: "a (2).jpg")
  const names = uniqueNames(made.map((x) => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(x.name); return fileStem(x.name, { ext: /\.[A-Za-z0-9]{1,8}$/ }) + '.' + (m ? m[1] : 'jpg'); }));
  const out = made.map((x, i) => ({ name: names[i], blob: x.blob, mtime: asLocal(x.read.date) }));
  // the ZIP first, with its own counted line and Stop (src/heavy.js zipCounted); the links only once it is made, so a
  // Stop leaves nothing half saved
  let zip = null, zipNote = null;
  if (out.length > 1) {
    const ctl = new AbortController(); zipping = ctl;
    const zsaid = (done, total) => fmt(T.pfnProgressZip, { done: mbs(done), total: mbs(total) });
    const total = out.reduce((n, o) => n + o.blob.size, 0);
    busy(zsaid(0, total), true);
    try {
      // the counted line takes every count (progressLine shows one at most every 100 ms); the bar under Start moves by
      // twentieths (moved with every count, it gave the ZIP step of 1,000 photos 2.4 s more main-thread work on a tab
      // slowed 4 times, 2026-12-03)
      let bar = -1;
      zip = await zipCounted(zipBlob, out, { signal: ctl.signal, onProgress: (done, all) => {
        busy(zsaid(done, all), done >= all);
        const at = Math.floor((done / Math.max(all, 1)) * 20);
        if (at !== bar) { bar = at; progress(Math.max(1, Math.round((done / Math.max(all, 1)) * 1000)), 1000); }
      } });
      if (!zip) zipNote = T.zipTooBig;
    } catch (e) {
      if (e instanceof StopError) throw new UserError(T.pfnZipStopped);
      zipNote = T.zipFailed;
    } finally { zipping = null; idle(); }
  }
  if (zip) addDownload(zip, 'photos-with-dates.zip', T.downloadAll, true);
  for (const o of out) addDownload(o.blob, o.name);
  note(fmt(made.length === 1 ? T.pfnDoneOne : T.pfnDone, { n: num(made.length), counts: countsLine(rows, T) }));
  note(T.pfnKeepOriginals);
  if (zipNote) note(zipNote);
  note(out.length > 1 ? T.pfnZipDates : T.pfnFileDate);
}));
// MiB with one decimal (1 MiB = 1,048,576 bytes)
// (one formatter made once: toLocaleString with options makes a new one at each call, and the ZIP line asks often)
const MBF = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const mbs = (n) => MBF.format(n / MIB);
