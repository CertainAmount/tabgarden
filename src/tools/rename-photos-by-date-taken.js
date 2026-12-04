import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, progress, UserError } from '../common.js';
import { workerJobs, progressLine, zipCounted, StopError, clip } from '../heavy.js';
import { plan, csvOf, zipParts, walkEntries, showDate, offsetText, zoneText } from '../rename-plan.js';
import { csvFormula, uniqueNames } from '../safe-out.js';

// Rename Photos by Date Taken. The person picks photos and videos (often hundreds or thousands, or a folder); a worker
// (src/rename-photos-worker.js with src/rename-dates.js) reads the dates in each file, and the page shows a count of
// where the dates came from and a table: old name, new name, the date used, where it came from (with its time zone), and
// what else decided the name (a pair, the same second, a repeated name). The names are made on the page by
// src/rename-plan.js, again at each change of the choices, without reading the files again. Start writes the copies,
// each file's bytes as they are under its new name, into a ZIP (or several, when one cannot hold them) with the list of
// names as CSV. The original files are not changed: the browser only reads them. Every value from a file reaches the
// page through el() as text.
preloadZip(); // fflate for the ZIP; fetched when idle after load, so the page still works offline later
const num = (n) => Number(n).toLocaleString('en-US');
const ROWS = 500;          // table rows drawn; the rest are counted and are in the list of names in the ZIP
const QUIET = 120000;      // ms without a word from the worker (it reports after every file) before it is stopped
const MB = 1048576;
const BATCH = 250;         // files handed to the worker in one message
const TYPE_PAUSE = 300;    // ms after the last key in the text before or after the date, then the names are drawn again

const jobs = workerJobs(import.meta.resolve ? import.meta.resolve('../rename-photos-worker.js') : new URL('../rename-photos-worker.js', import.meta.url).href, { quiet: QUIET });
const saveData = !!(navigator.connection && navigator.connection.saveData);
if (!saveData) afterLoad(() => jobs.warm());

// ---------- where each file came from (a folder chosen or dropped) ----------
// A File keeps its webkitRelativePath when chosen through the folder button; a dropped folder's files are read through
// FileSystemEntry (src/rename-plan.js walkEntries) and their paths kept here. Both go into the page's one file input, so
// the list, Remove and Start work as for files chosen one by one.
const paths = new WeakMap();
const pathOf = (f) => paths.get(f) || f.webkitRelativePath || f.name;
const input = document.getElementById('file');
const feed = (list) => {
  const dt = new DataTransfer();
  for (const [f, p] of list) { paths.set(f, p); dt.items.add(f); }
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
};
// the folder button, in the row of the drop box kept for it from the first paint (src/style.css, Rename Photos by Date
// Taken: a button put beside Choose files moved the page 0.036 at 768 px, where the line wraps)
const folderInput = el('input', { id: 'rnp-folder', class: 'vh', type: 'file', webkitdirectory: '', multiple: '' });
const folderLabel = el('label', { class: 'btn picker rnp-folder' }, T.rnpFolder, folderInput);
document.getElementById('drop').append(folderLabel);
// thousands of chosen files: the list keeps to a box of its own, so the choices and the table stay near the top (set
// here, as the list is still empty: nothing moves)
const fileList = document.getElementById('filelist');
fileList.style.maxHeight = '22rem'; fileList.style.overflowY = 'auto';
folderInput.addEventListener('change', () => { const fl = [...folderInput.files]; folderInput.value = ''; if (fl.length) feed(fl.map((f) => [f, f.webkitRelativePath || f.name])); });
// a dropped folder: read here before the page's own drop handler (which takes plain files only) sees the event
document.addEventListener('drop', (e) => {
  const items = e.dataTransfer && e.dataTransfer.items ? [...e.dataTransfer.items] : [];
  const entries = items.map((it) => (it.kind === 'file' && it.webkitGetAsEntry ? it.webkitGetAsEntry() : null));
  if (!entries.some((x) => x && x.isDirectory)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  document.getElementById('drop').classList.remove('over');
  walkEntries(entries).then(({ files }) => { if (files.length) feed(files); });
}, true);

// ---------- the choices ----------
const opts = document.getElementById('options');
const box = (id, label, on) => { const i = el('input', { id, type: 'checkbox', ...(on ? { checked: '' } : {}) }); return [i, el('label', { class: 'cx-check rnp-check' }, i, el('span', {}, ' ' + label))]; };
const format = el('select', { id: 'rnp-format' }, ...[['dash', '2026-10-12_14-03-22'], ['compact', '20261012_140322'], ['dots', '2026-10-12 14.03.22'], ['mixed', '2026-10-12_140322'], ['day', T.rnpFormatDay]].map(([v, t]) => el('option', { value: v }, t)));
const prefix = el('input', { id: 'rnp-prefix', type: 'text', maxlength: '40', autocomplete: 'off', spellcheck: 'false' });
const suffix = el('input', { id: 'rnp-suffix', type: 'text', maxlength: '40', autocomplete: 'off', spellcheck: 'false' });
const [keepName, keepL] = box('rnp-keep', T.rnpKeep, false), [number, numberL] = box('rnp-number', T.rnpNumber, false);
const [pairs, pairsL] = box('rnp-pairs', T.rnpPairs, true), [mtime, mtimeL] = box('rnp-mtime', T.rnpMtime, false);
// time zone for times kept in UTC: this device's, UTC, or an offset from -12:00 to +14:00 (the world's zones, with the
// half and three-quarter hours in use)
const OFFSETS = [-720, -660, -600, -570, -540, -480, -420, -360, -300, -240, -210, -180, -150, -120, -60, 0, 60, 120, 180, 210, 240, 270, 300, 330, 345, 360, 390, 420, 480, 525, 540, 570, 600, 630, 660, 720, 765, 780, 840];
const here = offsetText(-new Date().getTimezoneOffset());
const zone = el('select', { id: 'rnp-zone' }, el('option', { value: 'device' }, fmt(T.rnpZoneDevice, { zone: here })), el('option', { value: 'utc' }, T.rnpZoneUtc), ...OFFSETS.map((m) => el('option', { value: offsetText(m) }, 'UTC' + offsetText(m))));
const suggestLine = el('p', { class: 'hint', id: 'rnp-suggest', hidden: '' });
const field = (label, control, cls = '') => el('label', { class: 'cx-wrap ' + cls }, label + ' ', control);
// drawn once files are chosen (no space is kept for them before: their height changes with the width of the screen)
const drawOptions = () => {
  if (opts.querySelector('#rnp-format')) return;
  opts.append(field(T.rnpFormat, format), field(T.rnpPrefix, prefix, 'rnp-text'), field(T.rnpSuffix, suffix, 'rnp-text'), keepL, numberL, pairsL, mtimeL, field(T.rnpZone, zone), el('p', { class: 'hint', id: 'rnp-zone-hint' }, T.rnpZoneHint), suggestLine);
};
const choices = () => ({ format: format.value, prefix: prefix.value, suffix: suffix.value, keepName: keepName.checked, number: number.checked, pairs: pairs.checked, mtime: mtime.checked, zone: zone.value });
const view = el('div', { class: 'rnp-view', id: 'rnp-view', 'aria-live': 'polite' });
document.getElementById('run-hint').after(view); // below the button: the table grows with the files and would push it off a phone screen

// ---------- sentences ----------
const SOURCE = { DateTimeOriginal: 'rnpFromOriginal', DateTimeDigitized: 'rnpFromDigitized', DateTime: 'rnpFromDateTime', apple: 'rnpFromApple', mvhd: 'rnpFromMvhd', mtime: 'rnpFromMtime' };
const WHY = { error: 'rnpWhyError', kind: 'rnpWhyKind', zero: 'rnpWhyZero', video: 'rnpWhyVideo', bad: 'rnpWhyBad', fields: 'rnpWhyFields', noexif: 'rnpWhyNoExif' };
const ERR = { empty: 'rnpErrEmpty', cut: 'rnpErrCut', damaged: 'rnpErrDamaged', limit: 'rnpErrLimit', read: 'rnpErrRead', memory: 'rnpErrMemory', internal: 'rnpErrInternal' };
const LIMIT_WORDS = { head: 'rnpLimitHead', segments: 'rnpLimitSegments', chunks: 'rnpLimitChunks', boxes: 'rnpLimitBoxes', item: 'rnpLimitItem', meta: 'rnpLimitMeta', keys: 'rnpLimitKeys' };
const limitText = (e) => (e.why === 'head' || e.why === 'item' || e.why === 'meta' ? `${num(Math.round(e.limit / MB))} MB` : num(e.limit));
function fromCell(it) {
  if (!it.source) return T.rnpFromNone;
  let t = T[SOURCE[it.source]];
  if (it.lead) t = fmt(T.rnpFromPair, { file: it.lead, from: t });
  return t;
}
function zoneCell(it) {
  if (it.offset) return fmt(T.rnpZoneRecorded, { zone: 'UTC' + it.offset }); // (UTC first: a cell of ours never starts with + or -)
  if (it.zone && it.zone.from === 'UTC') return it.zone.to === '+00:00' ? T.rnpZoneKeptUtc : fmt(T.rnpZoneChanged, { zone: 'UTC' + it.zone.to });
  if (it.zone) return fmt(T.rnpZoneShownIn, { zone: 'UTC' + it.zone.to });
  return it.wall ? T.rnpZoneUnknown : '—';
}
// a gap in seconds as words: 3 h 20 min, 2 days, 4 years (365.25 days)
function gapText(s) {
  if (s >= 2 * 365.25 * 86400) return fmt(T.rnpGapYears, { n: num(Math.floor(s / (365.25 * 86400))) });
  if (s >= 2 * 86400) return fmt(T.rnpGapDays, { n: num(Math.floor(s / 86400)) });
  if (s >= 3600) return fmt(T.rnpGapHours, { h: num(Math.floor(s / 3600)), m: num(Math.floor((s % 3600) / 60)) });
  if (s >= 60) return fmt(T.rnpGapMinutes, { n: num(Math.floor(s / 60)) });
  return fmt(T.rnpGapSeconds, { n: num(s) });
}
function notesCell(it, row) {
  const out = [];
  if (!it.wall) {
    const w = T[WHY[it.why] || 'rnpWhyFields'];
    if (it.why === 'error' && row.error) {
      const e = row.error;
      out.push(fmt(T[ERR[e.code] || 'rnpErrInternal'], { why: e.why || T.rnpWhyUnknown, what: T[LIMIT_WORDS[e.why]] || '', limit: e.code === 'limit' ? limitText(e) : '' }));
    } else out.push(w);
    out.push(T.rnpKept);
  }
  if (it.bad.length) out.push(fmt(T.rnpBadDate, { list: it.bad.map((b) => `${b.field} “${clip(b.value, 32).text}”`).join(', ') }));
  if (it.burst === 'sub') out.push(T.rnpBurstSub);
  if (it.burst === 'name') out.push(T.rnpBurstName);
  if (it.seq) out.push(fmt(T.rnpSeq, { n: it.seq.n, of: it.seq.of }));
  if (it.dup) out.push(fmt(T.rnpDup, { n: it.dup }));
  if (it.apart) out.push(fmt(T.rnpApart, { file: it.apart.file, gap: gapText(it.apart.seconds) }));
  if (it.cleaned) out.push(T.rnpReplaced);
  return out.join(' ');
}
// the counts line: every count of src/rename-plan.js plan() counts, those above 0 (the files always)
function countsLine(c) {
  const parts = [fmt(T.rnpCounts, { n: num(c.files) })];
  const say = (n, key, more = {}) => { if (n) parts.push(fmt(T[key], { n: num(n), ...more })); };
  say(c.original, 'rnpCountOriginal'); say(c.digitized, 'rnpCountDigitized'); say(c.dateTime, 'rnpCountDateTime');
  say(c.apple, 'rnpCountApple'); say(c.utc, 'rnpCountUtc'); say(c.mtime, 'rnpCountMtime');
  say(c.paired, 'rnpCountPaired', { pairs: num(c.pairs) });
  say(c.kept, 'rnpCountKept'); say(c.unread, 'rnpCountUnread');
  if (c.bySub || c.byName) parts.push(fmt(T.rnpCountsBurst, { sub: num(c.bySub), name: num(c.byName) }));
  say(c.numbered, 'rnpCountsNumbered'); say(c.apart, 'rnpCountsApart'); say(c.dup, 'rnpCountsDup'); say(c.cleaned, 'rnpCountsReplaced'); say(c.badDates, 'rnpCountsBad');
  parts.push(fmt(T.rnpCountsZone, { n: num(c.zoneKnown) }));
  return parts.join(' ');
}
const cellPath = (it) => (it.dir ? it.path : it.oldName);
function table(p, rows) {
  const order = p.items.slice().sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || (a.newName < b.newName ? -1 : a.newName > b.newName ? 1 : 0)).slice(0, ROWS);
  const total = p.items.length;
  const wrap = el('div', { class: 'cx-table rnp-table', role: 'region', 'aria-labelledby': 'rnp-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', { id: 'rnp-rows' },
    el('caption', { id: 'rnp-cap' }, total > ROWS ? fmt(T.rnpCaptionMore, { n: num(ROWS), total: num(total) }) : T.rnpCaption),
    el('thead', {}, el('tr', {}, ...[T.rnpColOld, T.rnpColNew, T.rnpColDate, T.rnpColFrom, T.rnpColZone, T.rnpColNotes].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...order.map((it) => el('tr', { class: it.wall ? 'rnp-dated' : 'rnp-kept' }, el('th', { scope: 'row' }, clip(cellPath(it), 300).text), el('td', { class: 'rnp-new' }, clip(it.newName, 300).text),
      el('td', {}, it.wall ? showDate(it.wall) + (it.sub ? ` (.${it.sub})` : '') : '—'), el('td', {}, fromCell(it)), el('td', {}, zoneCell(it)), el('td', {}, notesCell(it, rows[it.i])))))));
  return [wrap, el('p', { class: 'hint rnp-wide', hidden: '' }, T.rnpWide), ...(total > ROWS ? [el('p', { class: 'hint' }, fmt(T.rnpMore, { n: num(total - ROWS) }))] : [])];
}
const wide = () => { const t = view.querySelector('.rnp-table'), h = view.querySelector('.rnp-wide'); if (t && h) h.hidden = t.scrollWidth <= t.clientWidth + 1; };
addEventListener('resize', wide);
const REFUSE = { stopped: 'rnpStopped', time: 'rnpTime', engine: 'rnpEngine', crashed: 'rnpCrashed' };

// ---------- reading the files, the table, Stop ----------
let current = null; // { files, rows, error, done: Promise }
let line = null, zipping = null; // zipping: the AbortController of the ZIP being made
const busy = (text, now = false) => { if (!line) { line = progressLine({ id: 'rnp-progress', stopId: 'rnp-stop', stopLabel: T.rnpStop, onStop: () => { if (zipping) zipping.abort(); else jobs.stop(); }, boxClass: 'rnp-busy' }); opts.prepend(line.box); } line.say(text, now); };
const idle = () => { if (line) line.end(); line = null; };
const said = (pr) => fmt(T.rnpProgress, { i: num(Math.min(pr.done + 1, pr.total)), n: num(pr.total), file: pr.file || '' });
const withPaths = (files, rows) => rows.map((r, i) => ({ ...r, path: pathOf(files[i]) }));
function draw() {
  const c = current;
  if (!c || !c.rows) return null;
  const rows = withPaths(c.files, c.rows), p = plan(rows, choices());
  suggestLine.hidden = !p.suggest;
  suggestLine.replaceChildren(...(p.suggest ? [fmt(T.rnpSuggest, { zone: 'UTC' + p.suggest }) + ' ', el('button', { type: 'button', class: 'btn small', id: 'rnp-use-zone', onclick: () => { zone.value = p.suggest; draw(); } }, fmt(T.rnpSuggestUse, { zone: 'UTC' + p.suggest }))] : []));
  view.replaceChildren(el('p', { class: 'hint', id: 'rnp-counts' }, countsLine(p.counts)), ...table(p, rows));
  wide();
  return { rows, p };
}
function scan(list) {
  const files = list.slice(), c = { files, rows: null, error: null };
  current = c;
  if (!files.length) { view.replaceChildren(); c.done = Promise.resolve(c); return c; }
  view.replaceChildren(el('p', { class: 'hint' }, fmt(T.rnpReading, { n: num(files.length) })));
  busy(said({ done: 0, total: files.length, file: files[0].name }));
  // the files go to the worker BATCH at a time: handing 3,000 files over in one message held the page 0.5 s on a tab
  // slowed 4 times (2026-12-04, Worker.postMessage timed in the page); the count runs on over the batches
  c.done = (async () => {
    const rows = [];
    for (let at = 0; at < files.length; at += BATCH) {
      const r = await jobs.work({ files: files.slice(at, at + BATCH) }, { onProgress: (pr) => { if (current === c) busy(said({ done: at + pr.done, total: files.length, file: pr.file }), at + pr.done >= files.length); } });
      if (current !== c) return c; // other files chosen since: their answer is drawn instead
      if (r.error) { idle(); c.error = T[REFUSE[r.error.code]] || T.rnpEngine; view.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return c; }
      for (const x of r.rows) rows.push(x);
    }
    idle();
    c.rows = rows;
    draw();
    return c;
  })();
  return c;
}
// the reading of these files: the one under way or done, else a new one (after Stop or an error, a new one)
const same = (a, b) => a.length === b.length && a.every((f, i) => f === b[i]);
const ensure = (files) => (current && same(current.files, files) && !current.error ? current : scan(files));
let chosen = [];
// photos, videos and the files that go with them (Apple's .AAE edits, .XMP side files, camera raw files); a file of
// another kind is left out with its name in the status line
const picker = filePicker({ accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/gif,image/bmp,image/tiff,video/mp4,video/quicktime,video/3gpp,video/x-msvideo,video/mp2t,image/x-adobe-dng,image/x-canon-cr2,image/x-canon-cr3,image/x-nikon-nef,image/x-nikon-nrw,image/x-sony-arw,image/x-olympus-orf,image/x-panasonic-rw2,image/x-fuji-raf,image/x-pentax-pef,image/x-samsung-srw,application/x-apple-aae,application/rdf+xml',
  multiple: true, reorder: false, skipped: T.rnpSkipped, onChange: (files) => { chosen = files; jobs.stop(); if (!files.length) { idle(); view.replaceChildren(); current = null; } else drawOptions(); setTimeout(() => { if (files === chosen) ensure(chosen); }); } }); // (other files chosen: the work on the files before ends as stopped)
for (const i of [format, keepName, number, pairs, mtime, zone]) i.addEventListener('change', () => draw());
// (typed text: the names are drawn again once typing stops for a moment, not at every key: each draw names every file)
let typing = 0;
for (const i of [prefix, suffix]) i.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(draw, TYPE_PAUSE); });

// ---------- Start: the copies under their new names ----------
// the ZIP entry's date: the file's own modified time (the ZIP format holds 1980 to 2107; fflate 1980 to 2099)
const asDate = (ms) => { const d = new Date(ms); return Number.isFinite(ms) && d.getFullYear() >= 1980 && d.getFullYear() <= 2099 ? d : null; };
const MBF = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const mbs = (n) => MBF.format(n / MB);
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  clearTimeout(typing); // (text typed a moment ago: the names are made from it now)
  const c = await ensure(files).done;
  if (c !== current || c.error || !c.rows) throw new UserError(c.error || T.rnpStopped);
  const { rows, p } = draw();
  const { parts, tooBig } = zipParts(p.items);
  if (!parts.length) throw new UserError(fmt(T.rnpTooBigAll, { n: num(tooBig.length) }));
  const zipName = (k) => (parts.length > 1 ? `photos-renamed-part${k + 1}-of-${parts.length}.zip` : 'photos-renamed.zip'), inZip = new Map();
  parts.forEach((part, k) => { for (const i of part) inZip.set(i, zipName(k)); });
  const list = csvOf(p.items, { formula: csvFormula, zipOf: (i) => inZip.get(i) });
  const listBlob = new Blob([list.text], { type: 'text/csv' });
  const rootNames = p.items.filter((it) => !it.dir).map((it) => it.newName);
  const listName = uniqueNames([...rootNames, 'rename-list.csv']).pop();
  const made = [];
  for (const [k, part] of parts.entries()) {
    const entries = part.map((i) => ({ name: (p.items[i].dir ? p.items[i].dir + '/' : '') + p.items[i].newName, blob: files[i], mtime: asDate(rows[i].lastModified) }));
    entries.push({ name: listName, blob: listBlob });
    const ctl = new AbortController(); zipping = ctl;
    const total = entries.reduce((n, o) => n + o.blob.size, 0);
    const zsaid = (done, all) => fmt(parts.length > 1 ? T.rnpProgressZipPart : T.rnpProgressZip, { k: k + 1, parts: parts.length, done: mbs(done), total: mbs(all) });
    busy(zsaid(0, total), true);
    let zip = null, bar = -1;
    try {
      zip = await zipCounted(zipBlob, entries, { signal: ctl.signal, onProgress: (done, all) => {
        busy(zsaid(done, all), done >= all);
        const at = Math.floor((done / Math.max(all, 1)) * 20);
        if (at !== bar) { bar = at; progress(Math.max(1, Math.round((done / Math.max(all, 1)) * 1000)), 1000); }
      } });
    } catch (e) {
      if (e instanceof StopError) { for (const a of made) a.remove(); throw new UserError(T.rnpZipStopped); }
      throw new UserError(T.rnpZipFailed);
    } finally { zipping = null; idle(); }
    if (!zip) throw new UserError(T.rnpZipFailed);
    const name = zipName(k);
    // (one ZIP: saved at once by run(); several: each from its own link, none at once)
    made.push(addDownload(zip, name, parts.length > 1 ? fmt(T.rnpDownloadPart, { k: k + 1, parts: parts.length }) : T.rnpDownload, parts.length === 1).parentElement);
  }
  // what is left out of the saved files or saved apart first, then what to know
  const moved = p.items.length - p.counts.kept - p.counts.unread - tooBig.filter((i) => p.items[i].wall).length;
  if (tooBig.length) note(fmt(T.rnpTooBig, { n: num(tooBig.length), files: tooBig.slice(0, 3).map((i) => p.items[i].oldName).join(', ') + (tooBig.length > 3 ? ' ' + fmt(T.rnpAndMore, { n: num(tooBig.length - 3) }) : '') }));
  if (parts.length > 1) note(fmt(T.rnpParts, { parts: num(parts.length) }));
  note(fmt(T.rnpDone, { n: num(moved), file: listName, counts: countsLine(p.counts) }));
  if (list.formulas) note(fmt(T.rnpFormulas, { n: num(list.formulas), file: listName }));
  note(T.rnpOriginals);
  note(T.rnpInsideSame);
  note(T.rnpShare);
}));
