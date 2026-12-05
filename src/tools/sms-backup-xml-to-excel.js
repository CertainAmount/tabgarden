import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine, begun, clip, tally } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { messageRow, callRow, messageHead, CALL_HEAD, cellText, labelOf, matches, dayRange, dateText, showable, fileNotes, COPY_SAYS, CONVERSATIONS, UNSHOWN } from '../sms-sheet.js';
import { LIMITS as READ } from '../sms-read.js';

// SMS Backup XML to Excel. The person picks the backup files an Android app (SMS Backup & Restore) writes: sms-….xml
// and calls-….xml (or an .xml.zip without a password). A worker (src/sms-worker.js, with src/sms-read.js and
// src/sms-sheet.js) reads each in pieces of bytes and sends back, per record, its date, conversation and kind; the
// page shows the counts, what was left out, the first rows, and how many messages and calls the choices put in the copy.
// Start sends the files and the choices to a second worker, which reads them again and writes the .xlsx (Messages,
// Calls, Conversations, Summary) or a CSV, row by row as it reads. Both show counted progress and have Stop (src/heavy.js).
// Every value from a file reaches the page as text (textContent through el()), never as HTML. Nothing of the messages is
// stored (no IndexedDB, no localStorage): closing the tab ends it.
const num = (n) => Number(n).toLocaleString('en-US');
// a count with its noun: '1 message', '2 messages' (tools.mjs sbNoun…: one|many)
const count = (n, key) => { const [one, many] = T['sbNoun' + key[0].toUpperCase() + key.slice(1)].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const ROWS = 50, CELL = 120, QUIET = 120000;
// one choice of files: read up to these; one copy: write up to these (measured: 1,000,000 rows of 159 million
// characters in Node, research/sms-backup-xml-to-excel/measure.csv)
const TOTAL = { files: 500, records: READ.records, conversations: CONVERSATIONS };
const COPY = { rows: 1000000, chars: 160000000 };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read } | { name, why }], ctrl, stopped, line, entries, conv }
let saving = null;

const url = import.meta.resolve('../sms-worker.js');
const readJobs = workerJobs(url, { quiet: QUIET }), saveJobs = workerJobs(url, { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; readJobs.warm(); saveJobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'sbEmpty', 'not-xml': 'sbNotXml', 'not-backup': 'sbOtherRoot', utf16: 'sbUtf16', 'too-deep': 'sbDeep', 'too-many-records': 'sbRecords', 'too-many-conversations': 'sbConversations',
  'zip-password': 'sbZipPassword', 'zip-other': 'sbZipOther', 'zip-method': 'sbZipMethod', 'zip-empty': 'sbZipEmpty', 'zip-broken': 'sbZipBroken', memory: 'sbMemory', unreadable: 'sbUnreadable',
  time: 'sbTime', crashed: 'sbCrashed', engine: 'sbEngine', 'total-records': 'sbTotalRecords', 'total-conversations': 'sbTotalConversations', 'total-files': 'sbTooManyFiles' };
const why = (name, e) => fmt(T[WHY[e.code] || 'sbNotXml'], { file: name, root: e.root || '', limit: num(e.limit || 0), minutes: num(QUIET / 60000) });

function said(p) {
  const at = fmt(T.sbProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'bytes') return at + fmt(T.sbProgressBytes, { done: num(p.done), total: num(p.total), records: num(p.records) });
  return at;
}

// the conversations of all files read, one entry per key; each file's own conversation numbers turned into these
function merge(c) {
  const byKey = new Map(), entries = [];
  for (const d of c.docs) {
    if (!d.read) continue;
    const map = new Int32Array(d.read.entries.length);
    d.read.entries.forEach((e, k) => {
      let g = byKey.get(e.key);
      if (!g) { g = { ...e, id: entries.length }; byKey.set(e.key, g); entries.push(g); } else { if (!g.name && e.name) g.name = e.name; g.messages += e.messages; g.calls += e.calls; }
      map[k] = g.id;
    });
    d.conv = d.read.conv.map((x) => map[x]);
  }
  for (const e of entries) e.label = labelOf(e);
  c.entries = entries;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, TOTAL.files);
  const slots = new Array(n);
  const totals = tally({ records: { limit: TOTAL.records, code: 'total-records' } });
  const keys = new Set();
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  const take = (k, read) => {
    if (!read || read.error) { refuse(k, (read && read.error) || { code: 'not-xml' }); return; }
    const fresh = read.entries.filter((e) => !keys.has(e.key)).length;
    if (keys.size + fresh > TOTAL.conversations) { refuse(k, { code: 'total-conversations', limit: TOTAL.conversations }); return; }
    if (!totals.fits('records', read.n)) { refuse(k, { code: 'total-records', limit: TOTAL.records }); return; }
    totals.add('records', read.n);
    for (const e of read.entries) keys.add(e.key);
    slots[k] = { name: files[k].name, file: files[k], read };
  };
  for (let k = last; k < n; k++) refuse(k, { code: 'total-files', limit: TOTAL.files });
  let next = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await readJobs.work({ kind: 'read', files: files.slice(next, last), from: next, count: last }, { onProgress: (p) => {
      if (current !== c) return;
      if (p.what === 'read') { if (p.index - 1 === next) { take(next, p.read); next++; } return; }
      if (c.line) c.line.say(said(p), p.what === 'file' || (p.what === 'bytes' && p.done === p.total)); // (a file's start and its last count shown at once)
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.docs = slots.filter(Boolean);
  merge(c);
}

const value = (id, d) => { const x = document.getElementById(id); return x ? x.value : d; };
const settings = () => ({ out: value('sb-out', 'xlsx'), tz: value('sb-tz', 'device'), from: value('sb-from', ''), to: value('sb-to', ''), text: value('sb-text', '').trim() });

// which records the choices put in the copy: per file, 1 or 0 for each record; and the totals
function pick(c, s) {
  const [from, to] = dayRange(s.from, s.to, s.tz);
  const ok = new Uint8Array(c.entries.length);
  c.entries.forEach((e, i) => { ok[i] = matches(e, s.text) ? 1 : 0; });
  const dated = !!(s.from || s.to);
  let messages = 0, calls = 0, chars = 0, sent = false, noDate = 0, unshown = 0;
  const keep = [];
  for (const d of c.docs) {
    if (!d.read) continue;
    const r = d.read, k = new Uint8Array(r.n);
    for (let i = 0; i < r.n; i++) {
      const kind = r.flags[i] & 3, call = kind === 2;
      if ((s.out === 'messages' && call) || (s.out === 'calls' && !call)) continue;
      if (!ok[d.conv[i]]) continue;
      const t = r.date[i];
      if (dated) { if (!Number.isFinite(t)) { noDate++; continue; } if (t < from || t >= to) continue; }
      k[i] = 1; chars += r.chars[i];
      if (Number.isFinite(t) && !showable(t, s.tz)) unshown++;
      if (!call && Number.isFinite(r.sent[i]) && !showable(r.sent[i], s.tz)) unshown++; // (the Sent time cell: counted as saving counts it)
      if (call) calls++; else { messages++; if (r.flags[i] & 16) sent = true; }
    }
    keep.push(k);
  }
  return { keep, messages, calls, chars, sent, noDate, unshown, bad: s.from && s.to && from >= to };
}

// What is said about the files: first what the copy leaves out or shows otherwise, then what is good to know
function notesFor(c) {
  const first = [], rest = [];
  for (const d of c.docs) if (!d.read) first.push(fmt(T.sbLeftOut, { why: d.why }));
  for (const d of c.docs) if (d.read) for (const x of fileNotes(d.read.counts, d.read.encoding)) (x.first ? first : rest).push(fmt(T.sbFileNote, { file: d.name, note: x.text }));
  return { first, rest };
}
// the counted line: files, SMS, MMS, attachments, calls, conversations and the dates from first to last
function countsLine(c, tz) {
  const read = c.docs.filter((d) => d.read), sum = (f) => read.reduce((a, d) => a + f(d.read.counts), 0);
  let lo = Infinity, hi = -Infinity;
  for (const d of read) for (const t of d.read.date) if (showable(t, tz)) { if (t < lo) lo = t; if (t > hi) hi = t; } // (only dates a copy shows: no empty first or last)
  return fmt(T.sbSummary, { files: c.docs.length === 1 ? c.docs[0].name : count(c.docs.length, 'file'), read: num(read.length), sms: num(sum((x) => x.sms)), mms: num(sum((x) => x.mms)),
    attachments: count(sum((x) => x.attachments), 'attachment'), calls: count(sum((x) => x.calls), 'call'), conversations: count(c.entries.filter((e) => e.messages).length, 'conversation'),
    span: Number.isFinite(lo) ? fmt(T.sbSpan, { first: dateText(lo, tz), last: dateText(hi, tz) }) : '' });
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'sb-progress', stopId: 'sb-stop', stopLabel: T.sbStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); readJobs.stop(); } } });
    c.line.say(fmt(T.sbProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.sbReading, { files: count(c.files.length, 'backupFile') })), c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const read = c.docs.filter((d) => d.read);
  const hasMsg = read.some((d) => d.read.root === 'smses'), hasCalls = read.some((d) => d.read.root === 'calls');
  const out = el('select', { id: 'sb-out' }, el('option', { value: 'xlsx' }, T.sbOutXlsx),
    ...(hasMsg ? [el('option', { value: 'messages' }, T.sbOutMessages)] : []), ...(hasCalls ? [el('option', { value: 'calls' }, T.sbOutCalls)] : []));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const tz = el('select', { id: 'sb-tz' }, el('option', { value: 'device' }, fmt(T.sbTzDevice, { zone })), el('option', { value: 'utc' }, T.sbTzUtc));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.sbOutLabel, ' ', out),
    el('label', { class: 'cx-wrap' }, T.sbTzLabel, ' ', tz),
    el('label', { class: 'cx-wrap' }, T.sbFrom, ' ', el('input', { id: 'sb-from', type: 'date' })),
    el('label', { class: 'cx-wrap' }, T.sbTo, ' ', el('input', { id: 'sb-to', type: 'date' })),
    el('label', { class: 'cx-wrap' }, T.sbText, ' ', el('input', { id: 'sb-text', type: 'text', autocomplete: 'off', spellcheck: 'false' })),
    el('div', { class: 'cx-list', id: 'sb-list', 'aria-live': 'polite' }));
  list();
}

function table(id, captionId, caption, header, rows, tz) {
  const cell = (v) => clip(cellText(v, tz), CELL).text;
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': captionId, tabindex: '0', 'data-result-preview': 'table', id },
    el('table', {}, el('caption', { id: captionId }, caption),
      el('thead', {}, el('tr', {}, ...header.map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((v) => el('td', {}, cell(v))))))));
}
function list() {
  const c = current, s = settings(), box = document.getElementById('sb-list');
  if (!c || !box) return;
  const p = pick(c, s), kids = [];
  const { first, rest } = notesFor(c);
  if (first.length) kids.push(el('div', { id: 'sb-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'sb-summary' }, countsLine(c, s.tz)));
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  kids.push(el('p', { class: 'hint' }, T.sbNumbersSaid));
  if (p.bad) kids.push(el('p', { class: 'cx-err', id: 'sb-chosen' }, T.sbDatesBackwards));
  else kids.push(el('p', { class: 'hint', id: 'sb-chosen' }, fmt(T.sbChosen, { messages: count(p.messages, 'message'), calls: count(p.calls, 'call') }) + (p.noDate ? ' ' + fmt(T.sbNoDate, { n: num(p.noDate) }) : '') + (p.unshown ? ' ' + fmt(T.sbUnshown, { n: num(p.unshown) }) : '')));
  if (s.to) kids.push(el('p', { class: 'hint', id: 'sb-to-said' }, T.sbToSaid));
  // the first rows: from the first 50 messages and calls of each file, those the choices keep, in the copy's order
  const shown = { messages: [], calls: [] };
  const filtered = !!(s.text || s.from || s.to);
  let k = 0;
  for (const d of c.docs) {
    if (!d.read) continue;
    const keep = p.keep[k++], calls = d.read.root === 'calls', to = calls ? shown.calls : shown.messages;
    // (a file holds one kind: its preview rows are its first records, in order)
    (calls ? d.read.preview.calls : d.read.preview.messages).forEach((r, at) => {
      if (!keep[at] || to.length >= ROWS) return;
      to.push(calls ? callRow(r, { file: d.name }) : messageRow(r, { label: c.entries[d.conv[at]].label, file: d.name, sentCol: p.sent }));
    });
  }
  if (!p.bad) {
    const head = messageHead(p.sent);
    if (shown.messages.length || (s.out !== 'calls' && p.messages)) kids.push(table('sb-msgs', 'sb-cap', fmt(T[filtered ? 'sbCaptionFiltered' : p.messages > ROWS ? 'sbCaptionMore' : 'sbCaption'], { n: num(shown.messages.length), total: num(p.messages), what: T.sbWhatMessages }), head, shown.messages, s.tz));
    if (shown.calls.length || (s.out !== 'messages' && p.calls)) kids.push(table('sb-calls', 'sb-cap-calls', fmt(T[filtered ? 'sbCaptionFiltered' : p.calls > ROWS ? 'sbCaptionMore' : 'sbCaption'], { n: num(shown.calls.length), total: num(p.calls), what: T.sbWhatCalls }), CALL_HEAD, shown.calls, s.tz));
    kids.push(el('p', { class: 'hint', id: 'sb-scroll', hidden: '' }, T.sbScroll));
  }
  box.replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const hint = document.getElementById('sb-scroll');
  if (hint) hint.hidden = ![...document.querySelectorAll('#sb-list .cx-table')].some((b) => b.scrollWidth > b.clientWidth + 1);
}
addEventListener('resize', scrollHint);
const redraw = (e) => { if (current && !current.reading && !current.error && /^sb-/.test(e.target.id)) list(); };
opts.addEventListener('change', redraw);
opts.addEventListener('input', (e) => { if (e.target.id === 'sb-text') redraw(e); });

async function choose(files) {
  if (saving) { saving.abort(); saveJobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); readJobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.sbStopped); }
      if (!c.docs.some((d) => d.read)) c.error = c.docs.map((d) => d.why);
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.sbNotXml, { file: files.map((f) => f.name).join(', ') }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/xml,text/xml,.xml,application/zip,.zip';
const picker = filePicker({ accept: ACCEPT, multiple: true, reorder: false, skipped: T.sbSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) await choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const s = settings(), p = pick(c, s);
  if (p.bad) throw new UserError(T.sbDatesBackwards);
  if (!p.messages && !p.calls) throw new UserError(T.sbNothing);
  // the totals of the copy, before it is made (measured sizes: COPY)
  const t = tally({ rows: { limit: COPY.rows, code: 'rows' }, chars: { limit: COPY.chars, code: 'chars' } });
  if (!t.fits('rows', p.messages + p.calls)) throw new UserError(fmt(T.sbCopyRows, { rows: num(p.messages + p.calls), limit: num(COPY.rows) }));
  if (!t.fits('chars', p.chars)) throw new UserError(fmt(T.sbCopyChars, { limit: num(COPY.chars) }));
  const read = c.docs.filter((d) => d.read);
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'sb-progress', stopId: 'sb-stop', stopLabel: T.sbStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); saveJobs.stop(); } });
  line.say(fmt(T.sbSaving, { done: '0', total: '…', rows: '0', all: num(p.messages + p.calls) }), true);
  document.getElementById('sb-list')?.append(line.box);
  const stem = read.length === 1 ? fileStem(read[0].name.replace(/\.zip$/i, ''), { ext: /\.xml$/i, fallback: 'sms-backup' }) : 'sms-backup';
  const name = s.out === 'xlsx' ? `${stem}.xlsx` : `${stem}-${s.out}.csv`;
  let r;
  try {
    r = await saveJobs.work({ kind: 'save', out: s.out, tz: s.tz, files: read.map((d) => ({ file: d.file, root: d.read.root, name: d.name })), keep: p.keep,
      entries: c.entries.map(({ key, label, numbers, more, name: who, bot }) => ({ key, label, numbers, more, name: who, bot })), sentCol: p.sent, total: p.messages + p.calls,
      summary: { files: c.docs.map((d) => (d.read ? { name: d.name, kind: d.read.root, counts: d.read.counts, encoding: d.read.encoding } : { name: d.name, why: d.why })), from: s.from, to: s.to, text: s.text, messages: s.out === 'calls' ? 0 : p.messages, calls: s.out === 'messages' ? 0 : p.calls } },
    { onProgress: (x) => { if (x.what === 'save') line.say(fmt(T.sbSaving, { done: num(x.bytes), total: num(x.allBytes), rows: num(x.rows), all: num(x.total) }), x.bytes === 0 || x.bytes === x.allBytes); } });
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  if (r.error) {
    if (r.error.code === 'stopped') throw new UserError(T.sbSaveStopped);
    throw new UserError(r.error.code === 'changed' ? T.sbChanged : fmt(T[WHY[r.error.code] || 'sbCrashed'], { file: read.map((d) => d.name).join(', '), minutes: num(QUIET / 60000), limit: '' }));
  }
  const a = addDownload(r.blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, s.out === 'xlsx' ? fmt(T.sbDoneXlsx, { out: name, messages: count(p.messages, 'message'), calls: count(p.calls, 'call') }) : fmt(T.sbDoneCsv, { out: name, rows: count(r.rows, 'row') })));
  const { first, rest } = notesFor(c);
  for (const x of first) note(x);
  if (r.unshown) note(UNSHOWN.replace('{n}', num(r.unshown)) + '.');
  if (r.formulas) note(fmt(T.cxFormula, { n: num(r.formulas) }));
  note(fmt(T.sbZoneSaid, { zone: s.tz === 'utc' ? 'UTC' : fmt(T.sbTzDeviceSaid, { zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }) }));
  for (const x of COPY_SAYS) note(x);
  for (const x of rest) note(x);
}));
