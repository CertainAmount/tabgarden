import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipAndDownload, progress, setStatus, UserError } from '../common.js';

// Merge & Split ICS. The person picks one or more .ics files (or Google Calendar's export ZIP); a worker
// (src/ics-merge-worker.js, with src/ics-merge.js) reads them, and the page shows what each file holds, what the new
// file or files will hold, and every note about what is left out or changed. Start asks the worker for the bytes: one
// .ics, or one .ics per part with a ZIP of them all. Every value from a file reaches this page through el() as text.
preloadZip(); // fflate for the ZIP of the parts; fetched when idle after load, so the page still works offline later
const num = (n) => Number(n).toLocaleString('en-US');
const ROWS = 50;
const QUIET = 300000; // a job that has not answered after this long is stopped (ms)
const MB = 1048576;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, skipped: [sentences], view, asked }

// ---------- the worker ----------
let worker = null, seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../ics-merge-worker.js'), { type: 'module' });
  w.onmessage = (e) => { const d = e.data || {}; const p = waiting.get(d.id); if (!p) return; if (d.progress) { if (p.onProgress) p.onProgress(d.progress); return; } waiting.delete(d.id); clearTimeout(p.timer); p.done(d); };
  w.onerror = (e) => { e.preventDefault(); for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ id, error: { code: 'engine' } }); } drop(w); };
  return (worker = w);
}
function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
// onProgress({ phase, done, total, file, index, count }): how far the job is, as the worker counts it
function work(job, onProgress) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) { drop(w); done({ id, error: { code: 'time' } }); } }, QUIET);
    waiting.set(id, { done, timer, onProgress });
    w.postMessage({ id, job });
  });
}
// Stop: the worker is ended (whatever it was doing stops at once), every job waiting on it ends with 'stopped', and the
// next file chosen starts a new worker
function stopWork() {
  const w = worker; if (!w) return;
  for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ id, error: { code: 'stopped' } }); }
  drop(w);
}
// how far a job is, in words: MB read of which file, items compared, files written (1 MB = 1,048,576 bytes)
const mb = (n) => (n / MB).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function said(pr) {
  if (pr.phase === 'read') return fmt(T.mxProgressRead, { file: pr.file, done: mb(pr.done), total: mb(pr.total), index: num(pr.index), count: num(pr.count) });
  if (pr.phase === 'compare') return fmt(T.mxProgressCompare, { done: num(pr.done), total: num(pr.total) });
  return fmt(T.mxProgressWrite, { done: num(pr.done), total: num(pr.total) });
}
// the line and the Stop button shown while the worker works on something that takes a while
function busy(text) {
  let box = document.getElementById('mx-busy');
  if (!box) {
    box = el('div', { class: 'mx-busy', id: 'mx-busy' }, el('p', { class: 'hint', id: 'mx-progress', 'aria-live': 'polite' }), el('button', { type: 'button', class: 'btn', id: 'mx-stop', onclick: () => { stopWork(); } }, T.mxStop));
    opts.prepend(box);
  }
  document.getElementById('mx-progress').textContent = text;
}
const idle = () => { const b = document.getElementById('mx-busy'); if (b) b.remove(); };
// the worker and its imports are fetched when the page is idle, so it still works after the connection drops
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; getWorker(); } };
if (!saveData) afterLoad(warm);

const REFUSE = { stopped: 'mxStopped', empty: 'mxEmpty', big: 'mxBig', total: 'mxTotalBig', notIcs: 'mxNotIcs', vcal: 'mxVcal', zip: 'mxZip', zipEmpty: 'mxZipEmpty', read: 'mxRead', memory: 'mxMemory', time: 'mxTime', engine: 'mxEngine', tooManyParts: 'mxTooManyParts', zipTotal: 'mxZipTotal', zipNothing: 'mxZipNothing', outBig: 'mxOutBig' };
// a ZIP whose calendar files were all refused: each file's reason after the sentence
const refusal = (name, e) => (e.reasons && e.reasons.length ? zipReasons(name, e) : refusalOne(name, e));
const zipReasons = (name, e) => [refusalOne(name, e), ...e.reasons.map((r) => refusalOne(r.entry, { code: r.code, file: r.entry, limit: r.limit }))].join(' ');
const refusalOne = (name, e) => fmt(T[REFUSE[e.code] || 'mxInternal'], { file: e.file || name, mib: num((e.limit || 0) / MB), parts: num(e.parts || 0), limit: num(e.limit || 0), mb: num(Math.ceil((e.bytes || 0) / MB)) });
// one line of text: line ends (CR, LF, NEL, U+2028, U+2029) and other control characters as spaces (the same set as
// src/ics-merge.js oneLine, kept here so the page does not load the reader)
const oneLine = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// the choices; null and a sentence when a number is not one this tool takes
function settings() {
  const v = (id, d) => (document.getElementById(id) ? document.getElementById(id).value : d);
  const notesBox = document.getElementById('mx-filenotes');
  const s = { dup: v('mx-dup', 'exact'), split: null, fileNotes: notesBox ? notesBox.checked : true };
  if (v('mx-do', 'merge') === 'split') {
    const by = v('mx-by', 'year');
    if (by === 'count') {
      const t = String(v('mx-count', '500')).trim().replace(/,(?=\d{3}(\D|$))/g, '');
      if (!/^\d{1,7}$/.test(t) || +t < 1 || +t > 1000000) return { error: T.mxBadCount };
      s.split = { by, count: +t };
    } else if (by === 'size') {
      const t = String(v('mx-mb', '1')).trim();
      if (!/^\d{0,4}(\.\d{1,3})?$/.test(t) || !t || t === '.' || +t < 0.01 || +t > 1024) return { error: T.mxBadSize };
      s.split = { by, bytes: Math.floor(+t * MB) };
    } else s.split = { by: 'year' };
  }
  return { s };
}
// a note's sentence
function sentence(x) {
  const v = {};
  for (const [k, val] of Object.entries(x.v)) v[k] = typeof val === 'number' ? num(val) : val;
  if (x.v.lines !== undefined) v.lines = x.v.lines + (x.v.more ? fmt(T.mxAndMore, { n: num(x.v.more) }) : '');
  else if (x.v.list !== undefined && x.v.more) v.list = x.v.list + fmt(T.mxAndMore, { n: num(x.v.more) });
  if (x.k === 'mxZipRefused') v.why = refusal(x.v.entry, { code: x.v.code, file: x.v.entry, limit: x.v.limit });
  return fmt(T[x.k], v);
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.mxReading, { file: c.files.map((f) => f.name).join(', ') }))); busy(T.mxProgressStart); return; }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; } // every file refused: a line each
  const doSel = el('select', { id: 'mx-do' }, el('option', { value: 'merge' }, T.mxDoMerge), el('option', { value: 'split' }, T.mxDoSplit));
  const dup = el('select', { id: 'mx-dup', 'aria-describedby': 'mx-dup-hint' }, el('option', { value: 'exact' }, T.mxDupExact), el('option', { value: 'newest' }, T.mxDupNewest));
  const by = el('select', { id: 'mx-by' }, el('option', { value: 'year' }, T.mxByYear), el('option', { value: 'count' }, T.mxByCount), el('option', { value: 'size' }, T.mxBySize));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.mxDoLabel, ' ', doSel),
    el('label', { class: 'cx-wrap' }, T.mxDupLabel, ' ', dup),
    el('p', { class: 'hint', id: 'mx-dup-hint' }, T.mxDupExactHint),
    el('label', { class: 'cx-check mx-merge' }, el('input', { id: 'mx-filenotes', type: 'checkbox', checked: '' }), el('span', {}, T.mxFileNotes)),
    el('label', { class: 'cx-wrap mx-split', hidden: '' }, T.mxByLabel, ' ', by),
    el('label', { class: 'cx-wrap mx-split mx-count', hidden: '' }, T.mxCountLabel, ' ', el('input', { id: 'mx-count', type: 'text', inputmode: 'numeric', value: '500', size: '9', autocomplete: 'off' })),
    el('label', { class: 'cx-wrap mx-split mx-size', hidden: '' }, T.mxSizeLabel, ' ', el('input', { id: 'mx-mb', type: 'text', inputmode: 'decimal', value: '1', size: '7', autocomplete: 'off' })),
    el('div', { class: 'cx-list', id: 'mx-list', 'aria-live': 'polite' }));
  list();
}
// which choices are shown: the split ones only when splitting, the number or size only for its kind
function shown() {
  const split = document.getElementById('mx-do').value === 'split', by = document.getElementById('mx-by').value;
  document.getElementById('mx-dup-hint').textContent = document.getElementById('mx-dup').value === 'newest' ? T.mxDupNewestHint : T.mxDupExactHint;
  for (const l of opts.querySelectorAll('.mx-merge')) l.hidden = split;
  for (const l of opts.querySelectorAll('.mx-split')) l.hidden = !split || (l.classList.contains('mx-count') && by !== 'count') || (l.classList.contains('mx-size') && by !== 'size');
}
function table(id, caption, head, rows, foot) {
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': id + '-cap', tabindex: '0', ...(id === 'mx-parts' ? { 'data-result-preview': 'table' } : {}) }, el('table', { id },
    el('caption', { id: id + '-cap' }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, el('th', { scope: 'row' }, r[0]), ...r.slice(1).map((v) => el('td', {}, v))))),
    ...(foot ? [el('tfoot', {}, el('tr', {}, el('th', { scope: 'row' }, foot[0]), ...foot.slice(1).map((v) => el('td', {}, v))))] : [])));
}
// the files, the new file(s) and the notes, for the current choices (asked of the worker; a newer ask wins)
async function list() {
  const c = current, box = document.getElementById('mx-list');
  shown();
  const r0 = settings();
  if (r0.error) { box.replaceChildren(el('p', { class: 'cx-err' }, r0.error)); return; }
  const s = r0.s; s.names = c.names; // the worker makes the file names from these (src/ics-merge.js stemFor)
  const ask = ++c.asked;
  const r = await work({ type: 'plan', settings: s }, (pr) => { if (current === c && ask === c.asked) busy(said(pr)); });
  idle();
  if (current !== c || ask !== c.asked) return;
  if (r.error && r.error.code === 'stopped') { c.stopped = true; box.replaceChildren(el('p', { class: 'cx-err' }, T.mxStopped)); return; }
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err' }, refusal(c.names[0], r.error))); return; }
  c.view = r.view;
  box.replaceChildren(...viewNodes(c, r.view, s));
  for (const t of box.querySelectorAll('.cx-table')) { const h = t.nextElementSibling; if (h && h.classList.contains('mx-wide')) h.hidden = t.scrollWidth <= t.clientWidth + 1; }
}
function viewNodes(c, v, s) {
  const kids = [];
  const files = c.names.length === 1 ? c.names[0] : plural(c.names.length, T.mxFileOne, T.mxFiles);
  const items = plural(v.items, T.mxItemOne, T.mxItems), events = plural(v.events, T.mxEventOne, T.mxEvents);
  kids.push(el('p', { class: 'hint', id: 'mx-summary' }, s.split
    ? fmt(T.mxSummarySplit, { files, parts: plural(v.parts.length, T.mxPartOne, T.mxParts), items, events })
    : fmt(T.mxSummaryMerge, { files, name: v.parts[0].name, items, events, zones: num(v.zones), size: num(v.parts[0].bytes) })));
  if (!v.items) kids.push(el('p', { class: 'cx-err' }, fmt(T.mxNothing, { file: c.names.join(', ') })));
  const notes = [...c.skipped.map((x) => ({ text: x, out: true })), ...v.notes.map((x) => ({ text: sentence(x), out: x.out }))];
  if (notes.length) kids.push(el('ul', { class: 'mx-notes', id: 'mx-notes' }, ...notes.map((x) => el('li', { class: x.out ? 'mx-out' : '' }, x.text))));
  // the new file or files
  const parts = v.parts.slice(0, ROWS);
  const cap = s.split ? fmt(v.parts.length > ROWS ? T.mxPartsCaptionMore : T.mxPartsCaption, { n: num(parts.length), total: num(v.parts.length) }) : T.mxPartCaption;
  kids.push(table('mx-parts', cap, [T.mxColPart, T.mxColItems, T.mxColEvents, T.mxColFrom, T.mxColTo, T.mxColZones, T.mxColSize],
    parts.map((p) => [p.name, num(p.items), num(p.events), p.from || '—', p.to || '—', num(p.zones), num(p.bytes)])));
  kids.push(el('p', { class: 'hint mx-wide', hidden: '' }, T.mxWide));
  // the files chosen
  const pf = v.perFile.slice(0, ROWS), sum = (k) => num(v.perFile.reduce((n, f) => n + f[k], 0));
  kids.push(table('mx-files', fmt(v.perFile.length > ROWS ? T.mxFilesCaptionMore : T.mxFilesCaption, { n: num(pf.length), total: num(v.perFile.length) }),
    [T.mxColFile, T.mxColEvents, T.mxColOther, T.mxColZones, T.mxColCopies, T.mxColReplaced, T.mxColLeftOut],
    pf.map((f) => [f.name, num(f.events), num(f.other), num(f.zones), num(f.copies), num(f.replaced), num(f.leftOut)]),
    v.perFile.length > 1 ? [T.mxTotal, sum('events'), sum('other'), sum('zones'), sum('copies'), sum('replaced'), sum('leftOut')] : null));
  kids.push(el('p', { class: 'hint mx-wide', hidden: '' }, T.mxWide));
  return kids;
}
addEventListener('resize', () => { for (const t of document.querySelectorAll('#mx-list .cx-table')) { const h = t.nextElementSibling; if (h && h.classList.contains('mx-wide')) h.hidden = t.scrollWidth <= t.clientWidth + 1; } });
let typing = null;
opts.addEventListener('change', (e) => { if (current && current.view !== undefined && /^mx-/.test(e.target.id)) list(); });
opts.addEventListener('input', (e) => { if (current && /^mx-(count|mb)$/.test(e.target.id)) { clearTimeout(typing); typing = setTimeout(() => list(), 250); } });

function choose(files) {
  if (!files.length) { current = null; draw(); return null; }
  warm();
  const c = { files: files.slice(), reading: true, skipped: [], asked: 0, names: [] };
  current = c; draw();
  c.ready = (async () => {
    const r = await work({ type: 'open', files: c.files }, (pr) => { if (current === c && c.reading) busy(said(pr)); });
    if (r.error && r.error.code === 'stopped') { c.error = T.mxStopped; c.stopped = true; }
    else if (r.error) c.error = refusal(c.files[0].name, r.error);
    else {
      const bad = r.read.filter((x) => x.error), good = r.read.filter((x) => !x.error);
      if (!good.length) c.error = bad.map((x) => refusal(x.name, x.error));
      else { c.names = good.map((x) => x.name); c.skipped = bad.map((x) => fmt(T.mxLeftOutFile, { why: refusal(x.name, x.error) })); c.view = null; }
    }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/calendar,application/ics,application/zip,application/x-zip-compressed,.ics,.ical,.ifb,.zip', multiple: true, reorder: true, skipped: T.mxSkippedType, onChange: (files) => { setTimeout(() => choose(files)); } });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const r0 = settings();
  if (r0.error) throw new UserError(r0.error);
  const s = r0.s; s.names = c.names;
  const r = await work({ type: 'save', settings: s }, (pr) => { busy(said(pr)); setStatus(said(pr)); if (pr.phase === 'write') progress(pr.done, pr.total); });
  idle();
  if (r.error && r.error.code === 'stopped') { c.stopped = true; throw new UserError(T.mxStopped); }
  if (r.error) throw new UserError(refusal(c.names[0], r.error));
  const v = r.view;
  if (!v.items) throw new UserError(fmt(T.mxNothing, { file: c.names.join(', ') }));
  const sentences = [...c.skipped, ...v.notes.map(sentence)];
  const items = plural(v.items, T.mxItemOne, T.mxItems), events = plural(v.events, T.mxEventOne, T.mxEvents);
  const files2 = c.names.length === 1 ? c.names[0] : plural(c.names.length, T.mxFileOne, T.mxFiles);
  if (!s.split) {
    const o = r.outputs[0];
    addDownload(o.blob, o.name).parentElement.append(el('p', { class: 'sl-result' }, fmt(T.mxDoneMerge, { out: o.name, items, events, files: files2, zones: num(v.zones) })));
  } else {
    for (const o of r.outputs) addDownload(o.blob, o.name);
    // the ZIP holds the parts and, when there are notes, notes.txt with the same sentences as the page
    const zipped = r.outputs.map((o) => ({ name: o.name, blob: o.blob }));
    if (sentences.length) zipped.push({ name: 'notes.txt', blob: new Blob([[T.mxNotesHead, '', ...sentences.map(oneLine), ''].join('\r\n')], { type: 'text/plain' }) }); // (one line each: a name holding a line end cannot start a line of its own)
    await zipAndDownload(zipped, `${v.stem}-parts.zip`, note);
    document.getElementById('output').append(el('p', { class: 'sl-result' }, fmt(T.mxDoneSplit, { n: num(r.outputs.length), first: r.outputs[0].name, last: r.outputs[r.outputs.length - 1].name, items, events })));
  }
  document.getElementById('output').append(el('p', { class: 'hint mx-check' }, T.mxCheckBefore));
  for (const x of sentences) note(x);
}));
