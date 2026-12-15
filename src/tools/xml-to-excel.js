import { T, el, fmt, filePicker, run, addDownload, afterLoad, setStatus, UserError } from '../common.js';
import { workerJobs, progressLine, newest, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { aboutRows } from '../xml-table-read.js';

// XML to Excel. The person chooses one XML file (or pastes XML into the box, which becomes a file named pasted.xml);
// a worker (src/xml-table-worker.js, with src/xml-table-read.js) reads it in pieces and finds the elements that repeat.
// The page says which element became a row and how many values of the file are in the table, offers the other
// repeating elements, and shows the first rows. Start writes the .xlsx (read back before it is offered) or the CSV.
// Every value from the file reaches this page through el() as text, never as HTML. The worker, its progress line and
// Stop are the shared ones (src/heavy.js).
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 300000; // a job that has sent nothing for this long is stopped (ms)
const EDIT_MS = 600; // pasted text is read this long after the last change
const CELL = 120; // characters of a cell shown in the table
const MB = 1e6;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, error, scan, view, stopped }

const jobs = workerJobs(import.meta.resolve('../xml-table-worker.js'), { quiet: QUIET });
const work = (job, onProgress) => jobs.work(job, { onProgress });
const asks = newest();
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- the paste box (in a disclosure: one line until it is opened) ----------
const input = document.getElementById('file');
const pasteText = el('textarea', { id: 'xe-paste', rows: '8', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-describedby': 'xe-paste-hint', class: 'xe-paste' });
const pasteGo = el('button', { type: 'button', class: 'btn small', id: 'xe-paste-go' }, T.xePasteGo);
const pasteBox = el('details', { class: 'xe-more', id: 'xe-paste-box' }, el('summary', {}, T.xePasteSummary),
  el('label', { for: 'xe-paste', class: 'xe-label' }, T.xePasteLabel), pasteText, el('p', { class: 'hint', id: 'xe-paste-hint' }, T.xePasteHint), el('p', { class: 'xe-row' }, pasteGo));
const madeHere = new WeakSet();
let timer = 0;
function usePasted() {
  clearTimeout(timer);
  if (!pasteText.value.trim()) return;
  const f = new File([pasteText.value], 'pasted.xml', { type: 'application/xml' });
  madeHere.add(f);
  const dt = new DataTransfer(); dt.items.add(f);
  input.files = dt.files; input.dispatchEvent(new Event('change'));
}
pasteText.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(usePasted, EDIT_MS); });
pasteGo.addEventListener('click', usePasted);
opts.replaceChildren(pasteBox);

// ---------- progress ----------
const mb = (n) => (n / MB).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function said(pr, name) {
  if (pr.phase === 'read') return fmt(T.xeProgressRead, { file: name, done: mb(pr.done), total: mb(pr.total) });
  if (pr.phase === 'plan') return fmt(T.xeProgressPlan, { done: mb(pr.done), total: mb(pr.total) });
  if (pr.phase === 'write') return fmt(T.xeProgressWrite, { done: mb(pr.done), total: mb(pr.total) });
  return fmt(T.xeProgressCheck, { done: num(pr.done), total: num(pr.total) });
}
let line = null;
const finished = (pr) => pr.total > 0 && pr.done >= pr.total;
function busy(text, now = false, count = null) {
  if (!line || !line.box.isConnected) {
    if (line) line.end();
    line = progressLine({ id: 'xe-progress', stopId: 'xe-stop', stopLabel: T.xeStop, onStop: () => jobs.stop(), boxClass: 'xe-busy' });
    pasteBox.after(line.box);
    line.say(text, true);
    return;
  }
  line.say(text, now, count);
}
const counted = (pr) => ({ done: pr.done, total: pr.total, step: pr.phase }); // each eighth shown at once (src/heavy.js)
const idle = () => { if (line) { line.end(); line = null; } };

// ---------- what is said ----------
// a file not read or a table not made, in words: the reader's code (src/xml-table-read.js XmlTableError) or the
// worker runner's (src/heavy.js workerJobs)
const REFUSE = {
  empty: 'xeEmpty', big: 'xeBig', zip: 'xeZip', encoding: 'xeEncoding', 'encoding-mismatch': 'xeEncodingMismatch', 'bad-bytes': 'xeBadBytes', 'bad-char': 'xeBadChar',
  'text-outside': 'xeTextOutside', 'no-root': 'xeNoRoot', 'two-roots': 'xeTwoRoots', mismatch: 'xeMismatch', 'stray-end': 'xeStrayEnd', unclosed: 'xeUnclosed', cut: 'xeEndsEarly',
  markup: 'xeMarkup', 'lt-in-tag': 'xeMarkup', 'attr-twice': 'xeAttrTwice', 'bad-ref': 'xeBadRef', 'cdata-end': 'xeMarkup', comment: 'xeComment', doctype: 'xeDoctype', version: 'xeVersion',
  namespace: 'xeNamespace', unbound: 'xeUnbound', 'entity-loop': 'xeEntityLoop', entities: 'xeEntities', deep: 'xeDeep', paths: 'xePaths', tag: 'xeTag', attrs: 'xeAttrs', value: 'xeValue',
  'no-values': 'xeNoValues', columns: 'xeColumnsLimit', chars: 'xeChars', 'xlsx-rows': 'xeXlsxRows', 'xlsx-columns': 'xeXlsxColumns', 'xlsx-cells': 'xeXlsxCells', changed: 'xeChanged', 'no-path': 'xeChanged',
  memory: 'xeMemory', unreadable: 'xeUnreadable', time: 'xeTime', engine: 'xeEngine', crashed: 'xeCrashed', stopped: 'xeStopped',
};
const refusal = (name, e) => fmt(T[REFUSE[e.code] || 'xeInternal'], { file: name, line: num(e.line || 0), name: e.name || '', want: e.want || '', limit: num(e.limit || 0), mib: num((e.limit || 0) / 1048576), version: e.version || '', minutes: num(QUIET / 60000) });
// a table with no value in it (empty elements only, or rows that hold none of the file's values): said, no file made
const noValues = (c, v) => v.values ? fmt(T.xeNoValuesHere, { path: v.row.path, values: num(v.values), file: c.file.name }) : fmt(T.xeNoValues, { file: c.file.name });
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// the notes of the file (scan.counts) and of the table (view): left out first, then changed, then for reference
function notesOf(c, v, out) {
  const s = c.scan, k = s.counts, first = [], changed = [], info = [];
  const notIn = v.values - v.placed;
  if (notIn) {
    const shown = v.outside.slice(0, 10).map((x) => fmt(T.xeOutsidePath, { path: x.path, n: num(x.n) }));
    const more = v.outside.slice(10).reduce((a, x) => a + x.n, 0);
    first.push(fmt(T.xeOutside, { n: num(notIn), list: shown.join('; ') + (more ? fmt(T.xeOutsideMore, { n: num(more), paths: num(v.outside.length - 10) }) : '') }));
  }
  if (k.keptUndefined) first.push(fmt(T.xeKeptUndefined, { n: num(k.keptUndefined) }));
  if (k.keptExternal) first.push(fmt(T.xeKeptExternal, { n: num(k.keptExternal) }));
  if (k.keptMarkup) first.push(fmt(T.xeKeptMarkup, { n: num(k.keptMarkup) }));
  if (out === 'xlsx' && v.xlsx) first.push(refusal(c.file.name, v.xlsx));
  if (out === 'xlsx' && v.long) first.push(fmt(T.xeLong, { n: num(v.long) }));
  if (v.switched) changed.push(T.xeSwitched);
  for (const x of v.nsSplit) changed.push(fmt(T.xeNsSplit, { name: x.name, n: num(x.uris.length), uris: x.uris.join(', ') }));
  if (k.attlists) changed.push(fmt(T.xeAttlists, { n: num(k.attlists) }));
  if (k.paramEntities || k.paramRefs) changed.push(fmt(T.xeParam, { n: num(k.paramEntities + k.paramRefs) }));
  if (k.externalDtd) changed.push(T.xeExternalDtd);
  if (k.version) changed.push(fmt(T.xeVersionRead, { version: k.version }));
  if (v.joined) info.push(fmt(T.xeJoined, { n: num(v.joined) }));
  const kd = v.kinds, kept = [['zero', T.xeKindZero], ['long', T.xeKindLong], ['exponent', T.xeKindExponent], ['date', T.xeKindDate], ['form', T.xeKindForm]].filter(([key]) => kd[key]).map(([key, label]) => fmt(label, { n: num(kd[key]) }));
  if (kept.length) info.push(fmt(out === 'csv' ? T.xeKeptTextCsv : T.xeKeptText, { list: kept.join(', ') }));
  if (kd.number) info.push(fmt(out === 'csv' ? T.xeNumbersCsv : T.xeNumbers, { n: num(kd.number) }));
  if (k.refsExpanded) info.push(fmt(T.xeRefs, { n: num(k.refsExpanded) }));
  if (k.cdata) info.push(fmt(T.xeCdata, { n: num(k.cdata) }));
  if (k.comments || k.pis) info.push(fmt(T.xeComments, { comments: num(k.comments), pis: num(k.pis) }));
  if (k.nsDecls) info.push(fmt(T.xeNsDecls, { n: num(k.nsDecls) }));
  return { first, changed, info };
}

// ---------- drawing ----------
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(pasteBox); return; }
  if (c.reading) { opts.replaceChildren(pasteBox, el('p', { class: 'hint' }, fmt(T.xeReading, { file: c.file.name }))); busy(fmt(T.xeProgressStart, { file: c.file.name })); return; }
  if (c.error) { opts.replaceChildren(pasteBox, ...[].concat(c.error).map((x) => el('p', { class: 'cx-err' }, x))); return; }
  const s = c.scan;
  const kids = [pasteBox];
  kids.push(el('p', { class: 'hint xe-wide-row', id: 'xe-summary' }, fmt(T.xeSummary, { file: c.file.name, elements: plural(s.counts.elements, T.xeElementOne, T.xeElements), values: plural(s.values, T.xeValueOne, T.xeValues), texts: num(s.texts), attrs: num(s.attrs), encoding: s.encoding })));
  if (s.candidates.length) {
    const rowSel = el('select', { id: 'xe-row' }, ...s.candidates.map((x) => el('option', { value: String(x.id) }, fmt(T.xeRowOption, { path: x.path, n: num(x.count), values: num(x.values) }))));
    rowSel.value = String(s.pick.id);
    kids.push(el('label', { class: 'cx-wrap xe-wide-row' }, T.xeRowLabel, ' ', rowSel));
    if (s.more) kids.push(el('p', { class: 'hint xe-wide-row' }, fmt(T.xeRowMore, { n: num(s.more) })));
  }
  kids.push(el('label', { class: 'cx-wrap xe-wide-row' }, T.xeRepeatLabel, ' ', el('select', { id: 'xe-repeat' }, el('option', { value: 'columns' }, T.xeRepeatColumns), el('option', { value: 'join' }, T.xeRepeatJoin))));
  kids.push(el('label', { class: 'cx-check xe-wide-row' }, el('input', { id: 'xe-anc', type: 'checkbox' }), el('span', {}, T.xeAncestors)));
  kids.push(el('label', { class: 'cx-wrap' }, T.xeOutLabel, ' ', el('select', { id: 'xe-out' }, el('option', { value: 'xlsx' }, T.xeOutXlsx), el('option', { value: 'csv' }, T.xeOutCsv))));
  kids.push(el('label', { class: 'cx-wrap xe-csv', hidden: '' }, T.xeSepLabel, ' ', el('select', { id: 'xe-sep' }, el('option', { value: ',' }, T.xeSepComma), el('option', { value: ';' }, T.xeSepSemicolon), el('option', { value: 'tab' }, T.xeSepTab))));
  kids.push(el('label', { class: 'cx-check xe-csv xe-wide-row', hidden: '' }, el('input', { id: 'xe-bom', type: 'checkbox', checked: '' }), el('span', {}, T.xeBom)));
  kids.push(el('div', { class: 'cx-list', id: 'xe-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  outShown();
  list();
}
function settings() {
  const v = (id) => document.getElementById(id);
  return { row: v('xe-row') ? Number(v('xe-row').value) : current.scan.pick.id, repeat: v('xe-repeat') ? v('xe-repeat').value : 'columns', ancestors: !!(v('xe-anc') && v('xe-anc').checked) };
}
const outOf = () => { const o = document.getElementById('xe-out'); return o ? o.value : 'xlsx'; };
function outShown() { const csv = outOf() === 'csv'; for (const x of opts.querySelectorAll('.xe-csv')) x.hidden = !csv; }
async function list() {
  const c = current, box = document.getElementById('xe-list');
  if (!c || !box) return;
  const ask = asks();
  box.replaceChildren(el('p', { class: 'hint' }, T.xeLaying));
  const r = await work({ type: 'plan', settings: settings() }, (pr) => { if (current === c && ask()) busy(said(pr, c.file.name), finished(pr), counted(pr)); });
  if (current !== c || !ask()) return;
  idle();
  if (r.error && r.error.code === 'stopped') { c.stopped = true; box.replaceChildren(el('p', { class: 'cx-err', id: 'xe-stopped' }, T.xeStopped)); return; }
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err', id: 'xe-plan-err' }, refusal(c.file.name, r.error))); return; }
  c.view = r.view;
  viewDraw();
}
function viewDraw() {
  const c = current, v = c && c.view, box = document.getElementById('xe-list');
  if (!v || !box) return;
  const out = outOf();
  const kids = [];
  const name = v.row.path.slice(v.row.path.lastIndexOf('/') + 1);
  kids.push(el('p', { class: 'xe-said', id: 'xe-row-said' }, c.scan.pick.repeats ? fmt(T.xeRowSaid, { name, path: v.row.path, rows: plural(v.rows, T.xeRowOne, T.xeRows), cols: plural(v.names.length, T.xeColumnOne, T.xeColumns) })
    : fmt(T.xeNoRepeat, { name, path: v.row.path, cols: plural(v.names.length, T.xeColumnOne, T.xeColumns) })));
  if (!v.placed) kids.push(el('p', { class: 'cx-err', id: 'xe-no-values' }, noValues(c, v)));
  else kids.push(el('p', { class: v.placed === v.values ? 'xe-said' : 'xe-said xe-short', id: 'xe-values' }, fmt(v.placed === v.values ? T.xeValuesAll : T.xeValuesSome, { placed: num(v.placed), values: num(v.values) })));
  // a backup of SMS Backup & Restore (root smses or calls): the page made for it is a better fit; this one still lays it out
  const root = c.scan.pick.path.split('/')[1];
  if (root === 'smses' || root === 'calls') kids.push(el('p', { class: 'hint', id: 'xe-sms' }, fmt(T.xeSmsSaid, { root }), ' ', el('a', { href: '../sms-backup-xml-to-excel/' }, T.xeSmsLink), T.xeSmsAfter));
  const n = notesOf(c, v, out);
  const all = [...n.first.map((t) => ['xe-out', t]), ...n.changed.map((t) => ['xe-changed', t]), ...n.info.map((t) => ['xe-info', t])];
  if (all.length) kids.push(el('ul', { class: 'xe-notes', id: 'xe-notes' }, ...all.map(([cls, t]) => el('li', { class: cls }, t))));
  kids.push(table(v));
  kids.push(el('p', { class: 'hint xe-wide', id: 'xe-wide', hidden: '' }, T.xeWide));
  box.replaceChildren(...kids);
  wideHint();
}
function table(v) {
  const cols = Math.min(v.names.length, 50);
  const cap = fmt(v.rows > v.preview.length || v.names.length > cols ? T.xeTableSome : T.xeTableAll, { rows: num(v.preview.length), all: num(v.rows), cols: num(cols), allCols: num(v.names.length) });
  return el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'xe-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', { id: 'xe-table', class: 'xe-table' },
    el('caption', { id: 'xe-cap' }, cap),
    el('thead', {}, el('tr', {}, ...v.names.slice(0, cols).map((h) => el('th', { scope: 'col' }, clip(h, CELL).text)))),
    el('tbody', {}, ...v.preview.map((r) => el('tr', {}, ...r.slice(0, cols).map((x) => el('td', {}, clip(x, CELL).text)))))));
}
function wideHint() { const t = opts.querySelector('#xe-list .cx-table'), h = document.getElementById('xe-wide'); if (t && h) h.hidden = t.scrollWidth <= t.clientWidth + 1; }
addEventListener('resize', wideHint);
opts.addEventListener('change', (e) => {
  if (!current || !current.scan) return;
  if (e.target.id === 'xe-row' || e.target.id === 'xe-repeat' || e.target.id === 'xe-anc') list();
  else if (e.target.id === 'xe-out') { outShown(); viewDraw(); }
});

// ---------- choosing a file ----------
function choose(files) {
  jobs.stop();
  idle();
  const f = files[0];
  if (!f) { current = null; draw(); return null; }
  if (!madeHere.has(f)) { clearTimeout(timer); }
  warm();
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    const r = await work({ type: 'open', file: f }, (pr) => { if (current === c && c.reading) busy(said(pr, f.name), finished(pr), counted(pr)); });
    if (r.error && r.error.code === 'stopped') { c.error = T.xeStopped; c.stopped = true; }
    else if (r.error) c.error = refusal(f.name, r.error);
    else c.scan = r.scan;
    c.reading = false;
    if (current === c) { idle(); draw(); }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/xml,text/xml,.xml,application/rss+xml,.rss,application/atom+xml,.atom', multiple: false, reorder: false, skipped: T.xeSkipped, onChange: (files) => { setTimeout(() => choose(files)); } });

// the rows of the .xlsx sheet "About this table": what the page said, for a file opened without the page
const about = (c, v) => aboutRows(c.file.name, c.scan, v, T);

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFile);
  if (!current || current.stopped || current.file !== files[0]) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError([].concat(c.error).join(' '));
  if (!c.view) await list();
  if (!c.view) throw new UserError(document.getElementById('xe-list')?.textContent || T.xeStopped);
  const out = outOf(), v = c.view;
  if (out === 'xlsx' && v.xlsx) throw new UserError(refusal(c.file.name, v.xlsx) + ' ' + T.xeTryCsv);
  if (!v.rows) throw new UserError(fmt(T.xeNoRows, { path: v.row.path }));
  if (!v.placed) throw new UserError(noValues(c, v));
  const sep = (document.getElementById('xe-sep') || {}).value || ',', bom = !!(document.getElementById('xe-bom') || { checked: true }).checked;
  const r = await work({ type: 'save', settings: settings(), out, sep: sep === 'tab' ? '\t' : sep, bom, about: about(c, v) }, (pr) => { busy(said(pr, c.file.name), finished(pr), counted(pr)); setStatus(said(pr, c.file.name)); });
  idle();
  if (r.error && r.error.code === 'stopped') throw new UserError(T.xeSaveStopped);
  if (r.error) throw new UserError(refusal(c.file.name, r.error));
  const w = r.written;
  if (out === 'xlsx' && !r.same) throw new UserError(fmt(T.xeBackDiffer, { rows: num(w.last), cols: num(w.cols), cells: num(w.cells), backRows: num(r.back.rows || 0), backCols: num(r.back.cols || 0), backCells: num(r.back.cells || 0) }));
  const stem = fileStem(c.file.name, { ext: /\.(xml|rss|atom)$/i, fallback: 'table' });
  const name = `${stem}.${out === 'xlsx' ? 'xlsx' : 'csv'}`;
  addDownload(r.blob, name);
  const res = document.getElementById('output');
  res.append(el('p', { class: 'sl-result', id: 'xe-done' }, fmt(out === 'xlsx' ? T.xeDoneXlsx : T.xeDoneCsv, { out: name, rows: plural(w.rows, T.xeRowOne, T.xeRows), cols: plural(w.cols, T.xeColumnOne, T.xeColumns), placed: num(w.placed), values: num(w.values) })));
  if (out === 'xlsx') res.append(el('p', { class: 'hint', id: 'xe-back' }, fmt(T.xeBackSame, { rows: num(w.rows), cols: num(w.cols), cells: num(w.cells) })));
  const n = notesOf(c, v, out);
  for (const x of n.first) note(x);
  if (w.cut) note(fmt(T.xeCut, { n: num(w.cut) }));
  if (w.formulas) note(fmt(T.cxFormula, { n: num(w.formulas) }));
  for (const x of n.changed) note(x);
  if (out === 'csv') note(T.xeCsvSaid);
}));
