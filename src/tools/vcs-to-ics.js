import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipAndDownload, setStatus, UserError } from '../common.js';
import { workerJobs, progressLine, newest } from '../heavy.js';

// VCS to ICS. The person picks one or more .vcs files; a worker (src/vcs-worker.js, with src/vcs-read.js) reads them,
// converts them and reads the new files back, and the page shows how many events, to-dos, alarms and repeat rules each
// holds, the first items of each file, and every note about what was left out or changed, above Start. Start offers the
// new .ics files (one per file, with a ZIP of them all, or one for all files). Every value from a file reaches this page
// through el() as text. The worker, its progress line and Stop are the shared ones (src/heavy.js).
preloadZip(); // fflate for the ZIP of several new files; fetched when idle after load, so the page still works offline later
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 300000; // a job that has sent nothing for this long is stopped (ms)
const MB = 1048576;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, skipped, names, view, charsetShown }

const jobs = workerJobs(import.meta.resolve('../vcs-worker.js'), { quiet: QUIET });
const work = (job, onProgress) => jobs.work(job, { onProgress });
const stopWork = () => jobs.stop();
const asks = newest();
const mb = (n) => (n / 1e6).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); // (MB of 1,000,000 bytes, as the page text says)
function said(pr) {
  if (pr.phase === 'read') return fmt(T.vxProgressRead, { file: pr.file, done: mb(pr.done), total: mb(pr.total), index: num(pr.index), count: num(pr.count) });
  if (pr.phase === 'convert') return fmt(T.vxProgressConvert, { done: num(pr.done), total: num(pr.total) });
  if (pr.phase === 'write') return fmt(T.vxProgressWrite, { done: num(pr.done), total: num(pr.total) });
  return fmt(T.vxProgressCheck, { done: num(pr.done), total: num(pr.total) });
}
let line = null;
const done = (pr) => pr.total > 0 && pr.done >= pr.total;
function busy(text, now = false) {
  if (!line || !line.box.isConnected) {
    if (line) line.end();
    line = progressLine({ id: 'vx-progress', stopId: 'vx-stop', stopLabel: T.vxStop, onStop: stopWork, boxClass: 'vx-busy' });
    opts.prepend(line.box);
    line.say(text, true);
    return;
  }
  line.say(text, now);
}
const idle = () => { if (line) { line.end(); line = null; } };
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file refused, in words
const REFUSE = { stopped: 'vxStopped', empty: 'vxEmpty', big: 'vxBig', total: 'vxTotalBig', items: 'vxItemsBig', notCal: 'vxNotCal', vcard: 'vxVcard', ical2: 'vxIcal2', version: 'vxVersion', read: 'vxRead', memory: 'vxMemory', time: 'vxTime', engine: 'vxEngine', crashed: 'vxCrashed', outBig: 'vxOutBig', lines: 'vxLinesBig' };
const refusal = (name, e) => fmt(T[REFUSE[e.code] || 'vxInternal'], { file: e.file || name, mib: num((e.limit || 0) / MB), limit: num(e.limit || 0), version: e.version || '' });
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });
const countsText = (x) => [plural(x.events, T.vxEventOne, T.vxEvents), plural(x.todos, T.vxTodoOne, T.vxTodos), plural(x.alarms, T.vxAlarmOne, T.vxAlarms), plural(x.rules, T.vxRuleOne, T.vxRules)].join(', ');

// Notes: the sentence of each kind (a code, and for some a reason), in three groups: left out or not carried first,
// then changed, then for reference. A note about places lists them under its sentence.
const NOTE = {
  noStart: ['out', 'vxNoStart'], badStart: ['out', 'vxBadStart'], badDate: ['out', 'vxBadDate'], endForm: ['out', 'vxEndForm'], endBefore: ['out', 'vxEndBefore'],
  repeat: ['out', { ruleMinutes: 'vxRuleMinutes', ruleExtended: 'vxRuleExtended', ruleGrammar: 'vxRuleGrammar', ruleInterval: 'vxRuleInterval', ruleEmpty: 'vxRuleEmpty', repExrule: 'vxRepExrule', repForm: 'vxRepForm', repBadDate: 'vxRepBadDate', repNoStart: 'vxRepNoStart', ruleRange: 'vxRuleRange' }],
  alarm: ['out', { procedure: 'vxAlarmProcedure', noTime: 'vxAlarmNoTime', badTime: 'vxAlarmBadTime', noAnchor: 'vxAlarmNoAnchor', form: 'vxAlarmForm', noText: 'vxAlarmNoText', noAddress: 'vxAlarmNoAddress' }],
  field: ['out', { value: 'vxFieldValue', status: 'vxFieldStatus', priority: 'vxFieldPriority', transp: 'vxFieldTransp', transpTodo: 'vxFieldTranspTodo', notUtc: 'vxFieldNotUtc', completedEvent: 'vxFieldCompletedEvent', rnum: 'vxFieldRnum', geo: 'vxFieldGeo', dueInEvent: 'vxFieldDueInEvent', endInTodo: 'vxFieldEndInTodo' }],
  unknown: ['out', 'vxUnknown'], second: ['out', 'vxSecond'], attendee: ['out', 'vxAttendee'], part: ['out', 'vxPart'], b64Bad: ['out', 'vxB64Bad'], calField: ['out', 'vxCalField'],
  attach: ['out', { big: 'vxAttachBig', cid: 'vxAttachCid', text: 'vxAttachText' }],
  unclosed: ['out', 'vxUnclosed'], outside: ['out', 'vxOutside'], noColon: ['out', 'vxNoColon'], strayEnd: ['out', 'vxStrayEnd'], long: ['out', 'vxLong'], otherRoot: ['out', 'vxOtherRoot'], calPart: ['out', 'vxCalPart'], ical2Part: ['out', 'vxIcal2Part'], versionPart: ['out', 'vxVersionPart'],
  alarmRepeat: ['changed', 'vxAlarmRepeat'], alarmSound: ['changed', { big: 'vxAlarmSoundBig', b64: 'vxAlarmSoundB64', cid: 'vxAlarmSoundCid' }], attendeeParam: ['changed', 'vxAttendeeParam'],
  untilDropZ: ['changed', 'vxUntilDropZ'], untilAddZ: ['changed', 'vxUntilAddZ'], untilDate: ['changed', 'vxUntilDate'], untilDayEnd: ['changed', 'vxUntilDayEnd'], count2: ['changed', 'vxCount2'], countPeriods: ['changed', 'vxCountPeriods'], weekMonday: ['info', 'vxWeekMonday'], untilBefore: ['info', 'vxUntilBefore'],
  offset: ['changed', 'vxOffset'], endSame: ['changed', 'vxEndSame'], endSameDate: ['changed', 'vxEndSameDate'], unmarked: ['changed', 'vxUnmarked'], charsetUnknown: ['changed', 'vxCharsetUnknown'], charsetBad: ['changed', 'vxCharsetBad'], qpBad: ['changed', 'vxQpBad'], utf16: ['changed', 'vxUtf16'],
  offRule: ['info', 'vxOffRule'], midnight: ['info', 'vxMidnight'], uidMade: ['info', 'vxUidMade'], xKept: ['info', 'vxXKept'], zone: ['info', 'vxZone'], floating: ['info', 'vxFloating'], utf8: ['info', 'vxUtf8'], noVersion: ['info', 'vxNoVersion'], noCalEnd: ['info', 'vxNoCalEnd'], uidTwice: ['info', 'vxUidTwice'],
};
const ORDER = { out: 0, changed: 1, info: 2 };
const keyOf = (n) => { const d = NOTE[n.code]; if (!d) return 'vxInternal'; return typeof d[1] === 'string' ? d[1] : d[1][n.why] || 'vxInternal'; };
const groupOf = (n) => (NOTE[n.code] ? NOTE[n.code][0] : 'out');
// one place of a note: "Line 12, “Team meeting”: RRULE W1 MO$ #4"
function place(p) {
  let t = fmt(T.vxLine, { line: num(p.line) });
  if (p.title) t += fmt(T.vxTitle, { title: p.title });
  const what = [p.what, p.value].filter(Boolean).join(' ');
  if (what) t += ': ' + what;
  if (p.token && p.token !== p.value) t += fmt(T.vxToken, { token: p.token });
  if (p.name) t += fmt(T.vxNamed, { name: p.name });
  return t;
}
// the sentence of a note of a file (or of a new file: out)
function sentence(n, file) {
  const v = { file, n: num(n.n || 0), line: num(n.line || 0), items: num(n.items || 0), version: n.version || '', name: n.name || '', list: n.list || '', charset: n.charset || '', mib: num((n.limit || 0) / MB) };
  if (n.lines) v.lines = n.lines.map(num).join(', ') + (n.n > n.lines.length ? fmt(T.vxAndMore, { n: num(n.n - n.lines.length) }) : '');
  if (n.more) v.list += fmt(T.vxAndMore, { n: num(n.more) });
  if (n.places && n.places[0] && n.places[0].limit) v.mib = num(n.places[0].limit / MB);
  return fmt(T[keyOf(n)], v);
}
function notesList(all) {
  // (each: { note, file }) sorted: left out first, then changed, then for reference; the file order kept within
  const sorted = all.map((x, i) => ({ ...x, i })).sort((a, b) => ORDER[groupOf(a.note)] - ORDER[groupOf(b.note)] || a.i - b.i);
  return el('ul', { class: 'vx-notes', id: 'vx-notes' }, ...sorted.map(({ note: n, file }) => el('li', { class: 'vx-' + groupOf(n) },
    (all.length > 1 && file ? file + ': ' : '') + sentence(n, file),
    ...(n.places && n.places.length ? [el('ul', {}, ...n.places.map((p) => el('li', {}, place(p))), ...(n.n > n.places.length ? [el('li', {}, fmt(T.vxMorePlaces, { n: num(n.n - n.places.length) }))] : []))] : []))));
}

// a date as the table shows it: 2024-01-05 09:00 (UTC when it has Z)
const shown = (t) => { if (!t) return '—'; const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(t); if (!m) return t; return `${m[1]}-${m[2]}-${m[3]}` + (m[4] ? ` ${m[4]}:${m[5]}${m[6] !== '00' ? ':' + m[6] : ''}${m[7] ? ' UTC' : ''}` : ''); };

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.vxReading, { file: c.files.map((f) => f.name).join(', ') }))); busy(T.vxProgressStart); return; }
  if (c.error) { opts.replaceChildren(...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const kids = [];
  if (c.names.length > 1) kids.push(el('label', { class: 'cx-check vx-check' }, el('input', { id: 'vx-combine', type: 'checkbox' }), el('span', {}, T.vxCombine)));
  kids.push(el('label', { class: 'cx-wrap vx-charset', hidden: '' }, T.vxCharsetLabel, ' ', el('select', { id: 'vx-charset', 'aria-describedby': 'vx-charset-hint' }, ...CHARSETS.map(([v, label]) => el('option', { value: v }, label)))));
  kids.push(el('p', { class: 'hint vx-charset', id: 'vx-charset-hint', hidden: '' }, T.vxCharsetHint));
  kids.push(el('div', { class: 'cx-list', id: 'vx-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  list();
}
// the character sets offered for 8-bit text without CHARSET (labels of the WHATWG Encoding Standard)
const CHARSETS = [['windows-1252', 'Western (windows-1252)'], ['iso-8859-2', 'Central Europe (ISO-8859-2)'], ['windows-1250', 'Central Europe (windows-1250)'], ['windows-1251', 'Cyrillic (windows-1251)'], ['koi8-r', 'Cyrillic (KOI8-R)'], ['iso-8859-7', 'Greek (ISO-8859-7)'], ['windows-1254', 'Turkish (windows-1254)'], ['iso-8859-8', 'Hebrew (ISO-8859-8)'], ['shift_jis', 'Japanese (Shift_JIS)'], ['euc-jp', 'Japanese (EUC-JP)'], ['euc-kr', 'Korean (EUC-KR)'], ['gbk', 'Chinese, simplified (GBK)'], ['big5', 'Chinese, traditional (Big5)']];
function settings() {
  const v = (id) => document.getElementById(id);
  return { charset: v('vx-charset') ? v('vx-charset').value : 'windows-1252', combine: !!(v('vx-combine') && v('vx-combine').checked) };
}
function table(f) {
  const id = 'vx-t' + f.k;
  const total = f.rows.length + f.more;
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': id + '-cap', tabindex: '0', ...(f.k === 0 ? { 'data-result-preview': 'table' } : {}) }, el('table', { id, class: 'vx-table' },
    el('caption', { id: id + '-cap' }, f.more ? fmt(T.vxTableMore, { file: f.name, n: num(f.rows.length), total: num(total) }) : fmt(T.vxTable, { file: f.name, total: plural(total, T.vxItemOne, T.vxItems) })),
    el('thead', {}, el('tr', {}, ...[T.vxColLine, T.vxColKind, T.vxColTitle, T.vxColStart, T.vxColEnd, T.vxColRepeat, T.vxColAlarms].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...f.rows.map((r) => el('tr', {}, el('th', { scope: 'row' }, num(r.line)), el('td', {}, r.kind === 'VEVENT' ? T.vxEvent : T.vxTodo), el('td', {}, r.title || T.vxNoTitle), el('td', {}, shown(r.start)), el('td', {}, shown(r.end)), el('td', {}, r.repeat || '—'), el('td', {}, num(r.alarms)))))));
}
function wideHints(box) { for (const t of box.querySelectorAll('.cx-table')) { const h = t.nextElementSibling; if (h && h.classList.contains('vx-wide')) h.hidden = t.scrollWidth <= t.clientWidth + 1; } }
async function list() {
  const c = current, box = document.getElementById('vx-list');
  const s = settings();
  const ask = asks();
  const r = await work({ type: 'plan', settings: s }, (pr) => { if (current === c && ask()) busy(said(pr), done(pr)); });
  if (current !== c || !ask()) return;
  idle();
  if (r.error && r.error.code === 'stopped') { c.stopped = true; box.replaceChildren(el('p', { class: 'cx-err', id: 'vx-stopped' }, T.vxStopped)); return; }
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err' }, refusal(c.names[0], r.error))); return; }
  const v = c.view = r.view;
  if (v.needsCharset || c.charsetShown) { c.charsetShown = true; for (const x of opts.querySelectorAll('.vx-charset')) x.hidden = false; } // (once shown it stays: choosing a set that reads every field leaves it there)
  box.replaceChildren(...viewNodes(c, v));
  wideHints(box);
}
function viewNodes(c, v) {
  const kids = [];
  const sum = (k) => v.outputs.reduce((a, o) => a + o[k], 0);
  const total = { events: sum('events'), todos: sum('todos'), alarms: sum('alarms'), rules: sum('rules') };
  const files = c.names.length === 1 ? c.names[0] : plural(c.names.length, T.vxFileOne, T.vxFiles);
  kids.push(el('p', { class: 'hint', id: 'vx-summary' }, fmt(T.vxSummary, { files, outs: v.outputs.map((o) => o.name).join(', '), counts: countsText(total) })));
  if (!total.events && !total.todos) kids.push(el('p', { class: 'cx-err', id: 'vx-nothing' }, fmt(T.vxNothing, { file: c.names.join(', ') })));
  // read back before saving
  for (const o of v.outputs) {
    const b = o.back;
    kids.push(o.same ? el('p', { class: 'hint vx-back' }, fmt(T.vxBackSame, { out: o.name, counts: countsText(o) }))
      : el('p', { class: 'cx-err vx-back' }, fmt(T.vxBackDiffer, { out: o.name, counts: countsText(o), back: countsText(b), bad: num(b.badRules + b.long + b.unreadable + b.unclosed + b.outside) })));
  }
  const notes = [...c.skipped, ...(v.failed || []).map((x) => fmt(T.vxLeftOutFile, { why: refusal(x.name, x.error) }))].map((x) => ({ note: { code: 'skippedFile' }, file: '', text: x }));
  const all = [];
  for (const f of v.files) for (const n of f.notes) all.push({ note: n, file: f.name });
  for (const o of v.outputs) for (const n of o.notes) all.push({ note: n, file: o.name });
  if (notes.length) kids.push(el('ul', { class: 'vx-notes', id: 'vx-skipped' }, ...notes.map((x) => el('li', { class: 'vx-out' }, x.text))));
  if (all.length) kids.push(notesList(all));
  for (const [k, f] of v.files.entries()) { kids.push(table({ ...f, k })); kids.push(el('p', { class: 'hint vx-wide', hidden: '' }, T.vxWide)); }
  return kids;
}
addEventListener('resize', () => { const b = document.getElementById('vx-list'); if (b) wideHints(b); });
opts.addEventListener('change', (e) => { if (current && current.view !== undefined && /^vx-/.test(e.target.id)) list(); });

function choose(files) {
  stopWork();
  idle();
  if (!files.length) { current = null; draw(); return null; }
  warm();
  const c = { files: files.slice(), reading: true, skipped: [], names: [], charsetShown: false };
  current = c; draw();
  c.ready = (async () => {
    const r = await work({ type: 'open', files: c.files }, (pr) => { if (current === c && c.reading) busy(said(pr), done(pr)); });
    if (r.error && r.error.code === 'stopped') { c.error = T.vxStopped; c.stopped = true; }
    else if (r.error) c.error = refusal(c.files[0].name, r.error);
    else {
      const bad = r.read.filter((x) => x.error), good = r.read.filter((x) => !x.error);
      if (!good.length) c.error = bad.map((x) => refusal(x.name, x.error));
      else { c.names = good.map((x) => x.name); c.skipped = bad.map((x) => fmt(T.vxLeftOutFile, { why: refusal(x.name, x.error) })); c.view = null; }
    }
    c.reading = false;
    if (current === c) { idle(); draw(); }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/x-vcalendar,text/calendar,.vcs,.vcal,.ics', multiple: true, reorder: true, skipped: T.vxSkippedType, onChange: (files) => { setTimeout(() => choose(files)); } });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  const r = await work({ type: 'save', settings: settings() }, (pr) => { busy(said(pr), done(pr)); setStatus(said(pr)); });
  idle();
  if (r.error && r.error.code === 'stopped') { c.stopped = true; throw new UserError(T.vxStopped); }
  if (r.error) throw new UserError(refusal(c.names[0], r.error));
  const v = r.view;
  const outs = v.outputs.map((o, k) => ({ ...o, blob: r.outputs[k].blob }));
  const differ = (o) => fmt(T.vxBackDiffer, { out: o.name, counts: countsText(o), back: countsText(o.back), bad: num(o.back.badRules + o.back.long + o.back.unreadable + o.back.unclosed + o.back.outside) });
  const keep = outs.filter((o) => o.events + o.todos > 0 && o.same && o.blob); // (a file that does not read back as written is not offered)
  if (!keep.length) throw new UserError(outs.some((o) => !o.same) ? outs.filter((o) => !o.same).map(differ).join(' ') : fmt(T.vxNothing, { file: c.names.join(', ') }));
  for (const o of keep) addDownload(o.blob, o.name);
  if (keep.length > 1) await zipAndDownload(keep.map((o) => ({ name: o.name, blob: o.blob })), 'calendars-from-vcs.zip', note);
  const out = document.getElementById('output');
  for (const o of keep) out.append(el('p', { class: 'sl-result' }, fmt(T.vxDone, { out: o.name, counts: countsText(o), from: o.from.join(', ') })));
  for (const o of outs) if (!o.same) note(differ(o));
  for (const o of outs) if (!(o.events + o.todos)) note(fmt(T.vxNothing, { file: o.from.join(', ') }));
  const lost = v.files.reduce((a, f) => a + f.notes.filter((n) => groupOf(n) === 'out').reduce((b, n) => b + (n.n || 1), 0), 0);
  if (lost) note(fmt(T.vxLostSummary, { n: num(lost) }));
  for (const x of c.skipped) note(x);
  for (const x of v.failed || []) note(fmt(T.vxLeftOutFile, { why: refusal(x.name, x.error) }));
  out.append(el('p', { class: 'hint vx-keep' }, T.vxKeep));
}));
