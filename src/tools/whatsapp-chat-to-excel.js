import { T, el, fmt, filePicker, run, addDownload, clearOutput, afterLoad, UserError, pickOne, picked } from '../common.js';
import { workerJobs, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { formWords, ymdOf, dateText, serialOf } from '../wa-chat-read.js';
import { HEAD, rowOf, cellText, fileNotes, COPY_SAYS, ORDER_WORDS, WHY_WORDS } from '../wa-chat-sheet.js';

// WhatsApp Chat to Excel. The person picks a chat exported as text (a .txt, or the export .zip with its .txt). A worker
// (src/wa-chat-worker.js, with src/wa-chat-read.js and src/wa-chat-sheet.js) reads it twice in pieces of bytes: first
// for the form its lines start with, then for the messages; it sends back per message its date numbers, time, sender
// and line, and the first 50 messages whole. The page shows the counts, what is not read as a message, the senders and
// the first rows, and asks which number of the date is the day when the file does not settle it. Start sends the file
// and the choices to a second worker, which reads it again and writes the .xlsx (Messages, Summary) or a CSV, row by row.
// Both show counted progress and have Stop (src/heavy.js). Every value from the file reaches the page as text
// (textContent through el()), never as HTML. Nothing of the chat is stored: closing the tab ends it.
const num = (n) => Number(n).toLocaleString('en-US');
// a count with its noun: '1 message', '2 messages' (tools.mjs whNoun…: one|many)
const count = (n, key) => { const [one, many] = T['whNoun' + key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const MB = (n) => (n / 1000000).toLocaleString('en-US', { maximumFractionDigits: 1 });
const CELL = 120, SENDERS_SHOWN = 10;
const QUIET = 120000;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, read, error, ctrl, stopped, line, order, ready }
let saving = null;

const url = import.meta.resolve('../wa-chat-worker.js');
const readJobs = workerJobs(url, { quiet: QUIET }), saveJobs = workerJobs(url, { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; readJobs.warm(); saveJobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'whEmpty', 'not-chat': 'whNotChat', 'too-big': 'whTooBig', 'too-many-senders': 'whSenders', 'too-many-messages': 'whMessages', 'zip-broken': 'whZipBroken', 'zip-no-text': 'whZipNoText',
  'zip-password': 'whZipPassword', 'zip-method': 'whZipMethod', memory: 'whMemory', unreadable: 'whUnreadable', time: 'whTime', crashed: 'whCrashed', engine: 'whEngine', changed: 'whChanged' };
const why = (name, e) => fmt(T[WHY[e.code] || 'whNotChat'], { file: name, limit: num(e.limit || 0), gib: num((e.limit || 0) / 1073741824), minutes: num(QUIET / 60000) });

// the order the dates are read in: the file's own when it settles it, else the one picked on the page (for this file)
const orderNow = (c) => (c && c.read && c.read.order.order) || (c && c.order) || null;
// the first and last date and time of the messages in that order, and the messages whose date is no calendar date
function span(r, order) {
  let lo = Infinity, hi = -Infinity, invalid = 0;
  if (!order) return { lo: '', hi: '', invalid: 0 };
  for (let i = 0; i < r.n; i++) {
    const ymd = ymdOf(r.f1[i], r.f2[i], r.f3[i], order, r.key);
    if (!ymd) { invalid++; continue; }
    const t = serialOf(...ymd) * 86400 + r.secs[i];
    if (t < lo) lo = t; if (t > hi) hi = t;
  }
  const text = (t) => { const d = Math.floor(t / 86400); const dt = new Date((d - 25569) * 86400000); return `${dateText([dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()])} ${cellText({ secs: t - d * 86400, sec: false })}`; };
  return Number.isFinite(lo) ? { lo: text(lo), hi: text(hi), invalid } : { lo: '', hi: '', invalid };
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'wh-progress', stopId: 'wh-stop', stopLabel: T.whStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); readJobs.stop(); } } });
    c.line.say(fmt(T.whReadingFile, { file: c.file.name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'wh-error' }, c.error)); return; }
  const r = c.read, kids = [];
  if (!r.order.order) {
    const ex = r.preview.find((m) => m.f1 !== m.f2) || r.preview[0];
    const sample = `${ex.f1}/${ex.f2}/${ex.f3}`;
    kids.push(pickOne('wh-order', fmt(T.whOrderLegend, {}), [['dmy', fmt(T.whOrderDmy, { d: dateText(ymdOf(ex.f1, ex.f2, ex.f3, 'dmy', r.key)) || T.whNoDate })], ['mdy', fmt(T.whOrderMdy, { d: dateText(ymdOf(ex.f1, ex.f2, ex.f3, 'mdy', r.key)) || T.whNoDate })]], null));
    const s = r.stats;
    const why1 = r.order.why === 'both' ? fmt(T.whAskBoth, { sample }) : fmt(T.whAskNeither, { dmy: num(s.bad.dmy), mdy: num(s.bad.mdy) });
    const hint = r.order.suggest ? fmt(T[r.order.why === 'both' ? 'whSuggestBack' : 'whSuggestBad'], { order: T[r.order.suggest === 'dmy' ? 'whDayFirst' : 'whMonthFirst'], dmy: num(r.order.why === 'both' ? s.back.dmy : s.bad.dmy), mdy: num(r.order.why === 'both' ? s.back.mdy : s.bad.mdy) }) : T.whSuggestNone;
    kids.push(el('p', { class: 'hint', id: 'wh-ask' }, why1, ' ', hint));
  }
  kids.push(el('label', { class: 'cx-wrap' }, T.whOutLabel, ' ', el('select', { id: 'wh-out' }, el('option', { value: 'xlsx' }, T.whOutXlsx), el('option', { value: 'csv' }, T.whOutCsv))));
  kids.push(el('div', { class: 'cx-list', id: 'wh-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  list();
}

// what is said about the file: first what the table leaves out or shows otherwise, then what is good to know
function notesFor(r, order, sp) {
  const first = [], rest = [];
  if (sp.invalid) first.push(fmt(T.whInvalid, { n: num(sp.invalid) }));
  for (const x of fileNotes(r.counts)) (x.first ? first : rest).push(fmt(T.whNote, { note: x.text }));
  if (r.zip) rest.push(zipLine(r));
  return { first, rest };
}
// the line about an export .zip: the .txt read, the other files counted (and how many are named), other .txt files
function zipLine(r) {
  const z = r.zip;
  return fmt(T[z.others > z.names.length ? 'whZipNamed' : 'whZipRead'], { entry: z.entry, others: num(z.others), k: num(z.names.length) })
    + (z.txts.length ? ' ' + fmt(T.whZipTxts, { names: z.txts.slice(0, 5).join(', ') + (z.txts.length > 5 ? fmt(T.whAndMore, { n: num(z.txts.length - 5) }) : '') }) : '');
}
// the line above the lines before the first message: how many, and how many are shown
const looseHead = (r) => fmt(T[r.counts.loose > r.counts.looseLines.length ? 'whLooseHead' : 'whLooseAll'], { n: num(r.counts.loose), k: num(r.counts.looseLines.length) });
function list() {
  const c = current, box = document.getElementById('wh-list');
  if (!c || !box || !c.read) return;
  const r = c.read, order = orderNow(c), sp = span(r, order), kids = [];
  const { first, rest } = notesFor(r, order, sp);
  if (first.length) kids.push(el('div', { id: 'wh-first' }, ...first.map((x) => el('p', { class: 'hint' }, x))));
  kids.push(el('p', { class: 'hint', id: 'wh-summary' }, fmt(T.whSummary, { file: c.file.name, messages: count(r.n, 'Message'), senders: count(r.senders.length, 'Sender'), system: count(r.counts.system, 'Line') }) + (order ? fmt(T.whSpan, { first: sp.lo, last: sp.hi }) : T.whSpanLater)));
  kids.push(el('p', { class: 'hint', id: 'wh-form' }, fmt(T.whForm, { form: formWords(r.key), n: num(r.forms[0][1]) }) + (r.order.order ? ' ' + fmt(T.whOrderSaid, { order: ORDER_WORDS[r.order.order], why: WHY_WORDS[r.order.why] }) : '')));
  if (r.senders.length) {
    const top = r.senders.map((name, i) => [name, r.perSender[i]]).sort((a, b) => b[1] - a[1]).slice(0, SENDERS_SHOWN);
    kids.push(el('p', { class: 'hint', id: 'wh-senders' }, T.whSenders1, ' ', top.map(([n, k]) => `${clip(n, 40).text} ${num(k)}`).join(', ') + (r.senders.length > SENDERS_SHOWN ? fmt(T.whAndMore, { n: num(r.senders.length - SENDERS_SHOWN) }) : '') + '.'));
  }
  for (const x of rest) kids.push(el('p', { class: 'hint' }, x));
  if (r.counts.loose) {
    kids.push(el('div', { id: 'wh-loose' }, el('p', { class: 'hint' }, looseHead(r)),
      el('ul', { class: 'wh-loose' }, ...r.counts.looseLines.map(([k, t]) => el('li', {}, fmt(T.whLooseLine, { line: num(k) }), ' ', el('bdi', {}, clip(t, CELL).text))))));
  }
  const rows = r.preview.map((m) => rowOf(m, r.key, order));
  const cap = fmt(T[r.n > rows.length ? 'whCaptionMore' : 'whCaption'], { n: num(rows.length), total: num(r.n) });
  // (above the table, not in its caption: a caption is as wide as the table and scrolls away with it on a phone)
  if (!order) kids.push(el('p', { class: 'hint', id: 'wh-nodates' }, T.whCaptionNoDates));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'wh-cap', tabindex: '0', 'data-result-preview': 'table', id: 'wh-table' },
    el('table', {}, el('caption', { id: 'wh-cap' }, cap),
      el('thead', {}, el('tr', {}, ...HEAD.map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((v) => el('td', {}, clip(cellText(v), CELL).text))))))));
  kids.push(el('p', { class: 'hint', id: 'wh-scroll', hidden: '' }, T.whScroll));
  box.replaceChildren(...kids);
  scrollHint();
}
function scrollHint() {
  const hint = document.getElementById('wh-scroll'), t = document.getElementById('wh-table');
  if (hint && t) hint.hidden = !(t.scrollWidth > t.clientWidth + 1);
}
addEventListener('resize', scrollHint);
// the order picked: kept with the file it was picked for (a file chosen after starts with none)
opts.addEventListener('change', (e) => {
  const c = current;
  if (!c || c.reading || c.error || e.target.name !== 'wh-order' || !document.getElementById('wh-order-box').contains(e.target)) return;
  c.order = picked('wh-order', null);
  list();
});

async function choose(file) {
  if (saving) { saving.abort(); saveJobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); readJobs.stop(); }
  if (current && current.file !== file) clearOutput(); // (the link and notes of a copy belong to the file chosen before)
  if (!file) { current = null; draw(); return; }
  const c = { file, reading: true, read: null, error: null, order: null, ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      const a = await readJobs.work({ kind: 'read', file }, { onProgress: (p) => {
        if (current !== c || !c.line) return;
        if (p.what === 'bytes') c.line.say(fmt(T.whProgress, { file: file.name, done: MB(p.done), total: MB(p.total), messages: num(p.messages) }), p.done === p.total, { done: p.done, total: p.total });
      } });
      if (a.error) {
        if (a.error.code === 'stopped' || c.ctrl.signal.aborted) { c.stopped = true; throw new UserError(T.whStopped); }
        throw new UserError(why(file.name, a.error));
      }
      if (a.read.error) throw new UserError(why(file.name, a.read.error));
      c.read = a.read;
    } catch (e) { c.error = e instanceof UserError ? e.message : fmt(T.whNotChat, { file: file.name }); if (!(e instanceof UserError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = '.txt,text/plain,.zip,application/zip';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.whSkipped, onChange: (files) => choose((files || [])[0] || null) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const file = picker.files[0];
  if (!file) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.file !== file) await choose(file);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const r = c.read, order = orderNow(c);
  if (!order) throw new UserError(T.whOrderFirst);
  const out = (document.getElementById('wh-out') || {}).value || 'xlsx';
  if (out === 'xlsx' && r.n > 1048575) throw new UserError(fmt(T.whXlsxRows, { n: num(r.n), limit: num(1048575) }));
  const sp = span(r, order);
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'wh-progress', stopId: 'wh-stop', stopLabel: T.whStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); saveJobs.stop(); } });
  line.say(fmt(T.whSaving, { done: '0', total: '…', rows: '0', all: num(r.n) }), true);
  document.getElementById('wh-list')?.append(line.box);
  const stem = fileStem(file.name, { ext: /\.(txt|zip)$/i, fallback: 'whatsapp-chat' });
  const name = `${stem}.${out}`;
  let a;
  try {
    a = await saveJobs.work({ kind: 'save', file, key: r.key, order, out, n: r.n,
      summary: { file: file.name, formWords: formWords(r.key), order, why: WHY_WORDS[r.order.why], first: sp.lo, last: sp.hi,
        read: { n: r.n, counts: r.counts, senders: r.senders, perSender: r.perSender, zip: r.zip } } },
    { onProgress: (x) => { if (x.what === 'save') line.say(fmt(T.whSaving, { done: MB(x.done), total: MB(x.total), rows: num(x.rows), all: num(r.n) }), x.done === 0 || x.done === x.total, { done: x.done, total: x.total }); } });
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  // another file chosen while saving: the run ends without a word of its own over what the page says of the new file
  if (current !== c || picker.files[0] !== file) return { say: document.getElementById('status').textContent, kind: '' };
  if (a.error) {
    if (a.error.code === 'stopped') throw new UserError(T.whSaveStopped);
    throw new UserError(why(file.name, a.error));
  }
  const link = addDownload(a.blob, name);
  link.parentElement.append(el('p', { class: 'sl-result', id: 'wh-done' }, fmt(T[out === 'xlsx' ? 'whDoneXlsx' : 'whDoneCsv'], { out: name, n: num(a.rows), order: ORDER_WORDS[order] })));
  const { first, rest } = notesFor(r, order, { invalid: a.invalid });
  for (const x of first) note(x);
  if (a.formulas) note(fmt(T.cxFormula, { n: num(a.formulas) }));
  if (out === 'csv' && r.counts.loose) note(fmt(T.whCsvLoose, { n: num(r.counts.loose) }));
  for (const x of COPY_SAYS) note(x);
  for (const x of rest) note(x);
}));
