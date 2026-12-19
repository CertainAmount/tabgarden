import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, newCounts, ruleChars } from '../xlsx-cfrules.js';
import { TYPE_NAME, conditionOf, formatOf, sameOf, notesOf, groupLine, SAY, noteLines, overLine, overCharsLine, readWhole, LOOKED, NOT_LOOKED, KIND, shown, csvBlob, tsvText, xlsxBlob, cutCellsLine } from '../xlsx-cfrules-sheet.js';

// List Conditional Formatting Rules in Excel. The person picks one or more workbooks; a worker
// (src/xlsx-cfrules-worker.js, with src/xlsx-cfrules.js) reads them one after another and sends each sheet's rules once
// the sheet is read, in the order Excel applies them, numbered and grouped. The page shows, for each file, how many
// rules it holds and of which type, how many are one rule in pieces or copies, and a table of the first rules (sheet,
// range, the condition in words, the format with a chip of each color, priority, the group, notes), with a switch to
// show the grouped ones only and a list of the groups. Copy table puts the whole list on the clipboard as tab-separated
// text; Save list writes it as .xlsx (Rules, Groups and Notes sheets) or CSV. The worker, the progress line, Stop and
// the cut cells are the shared ones (src/heavy.js). Everything from a file reaches the page as text (textContent through
// el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
// SHOW: rules of a file on the screen; GROUPS: groups of a file listed on the screen; RANGES: ranges of one group
// listed there; CELL: characters of a cell on the screen; FILES: files in one round; QUIET: the worker may send no
// progress for this long; COPY: characters Copy table puts on the clipboard at once (set, not measured: a longer list is
// saved instead)
const SHOW = 200, GROUPS = 200, RANGES = 20, CELL = 160, FILES = 500, COPY = 5000000;
const QUIET = 120000;
// the columns of the table on the screen (Copy table and the saved list have all 22): Sheet, Applies to, Rule (the
// condition in words), Format, Priority, Stop (only in a file with a Stop If True rule), Same rule, Notes. On a narrow
// screen each rule is a block of labelled lines (src/style.css .cfr-table).
const COLS = (stop) => [['Sheet', (r) => r.sheet], ['Applies to', (r) => r.range], ['Rule', (r) => conditionOf(r)], ['Format', (r) => formatOf(r).words], ['Priority', (r) => (r.priority === null ? '' : String(r.priority))],
  ...(stop ? [['Stop', (r) => (r.stop ? 'Stop If True' : '')]] : []), ['Same rule', (r) => sameOf(r)], ['Notes', (r) => [notesOf(r), r.share ? 'shares cells with ' + r.share : ''].filter(Boolean).join('; ')]];
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read, rows, stopped } | { name, code, why }], ctrl, stopped, line, onlyGrouped }
let saving = null;

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../xlsx-cfrules-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'cfrEmpty', 'too-big': 'cfrTooBig', encrypted: 'cfrEncrypted', 'zip-encrypted': 'cfrEncrypted', xls: 'cfrXls', xlsb: 'cfrXlsb', ods: 'cfrOds', xml2003: 'cfrXml2003', html: 'cfrHtml',
  docx: 'cfrDocx', 'no-workbook': 'cfrNoWorkbook', 'not-zip': 'cfrNotZip', damaged: 'cfrDamaged', entries: 'cfrEntries', 'sheet-big': 'cfrSheetBig', 'part-big': 'cfrPartBig', sheets: 'cfrSheets', gts: 'cfrGts', tag: 'cfrTag', deep: 'cfrDeep', doctype: 'cfrDoctype',
  unpacked: 'cfrUnpacked', unreadable: 'cfrUnreadable', time: 'cfrTime', crashed: 'cfrCrashed', engine: 'cfrEngine', 'too-many-files': 'cfrTooManyFiles', stopped: 'cfrNotReadStop' };
const why = (name, e) => fmt(T[WHY[e.code] || 'cfrDamaged'], { file: name, mb: num((e.limit || 0) / MB), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), minutes: num(QUIET / 60000) });

// what the progress line says: the file (counted), the part of it and the bytes read
function said(p) {
  const at = fmt(T.cfrProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'part' && p.parts) return at + fmt(T.cfrProgressPart, { part: num(Math.max(1, p.part)), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  return at;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, FILES);
  const slots = new Array(n);
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  for (let k = last; k < n; k++) refuse(k, { code: 'too-many-files', limit: FILES });
  let next = 0, kept = 0, keptChars = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ files: files.slice(next, last), from: next, count: last, rowsLeft: LIMITS.rows - kept, charsLeft: LIMITS.chars - keptChars }, { onProgress: (p) => {
      if (current !== c) return;
      const k = p.index - 1;
      if (p.what === 'file') { slots[k] = { name: files[k].name, rows: [], reading: true }; }
      else if (p.what === 'rows') { const s = slots[k]; if (s) { for (const x of p.rows) { s.rows.push(x); keptChars += ruleChars(x); } kept += p.rows.length; } }
      else if (p.what === 'read') {
        const s = slots[k] || { name: files[k].name, rows: [] };
        if (!p.read || p.read.error) refuse(k, (p.read && p.read.error) || { code: 'damaged' });
        else slots[k] = { name: s.name, rows: s.rows, read: p.read };
        if (k === next) next++;
        return;
      }
      if (c.line && p.what !== 'rows') c.line.say(said(p), p.what === 'file' || (p.what === 'part' && p.done === p.total));
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    do { refuse(next, { code: r.error.code }); next++; } while (r.error.code === 'engine' && next < last);
  }
  // Stop: the file being read keeps the sheets read before it, each whole (stopped — partial); the files after it are
  // named
  for (let k = 0; k < last; k++) {
    const s = slots[k];
    if (s && s.reading) slots[k] = { name: s.name, rows: s.rows, stopped: true, read: { format: '', sheets: [], counts: { ...newCounts(), rules: s.rows.length }, partial: true } };
    else if (!s) refuse(k, { code: 'stopped' });
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('cfr-out')?.value || 'xlsx',
  bom: document.getElementById('cfr-bom') ? document.getElementById('cfr-bom').checked : true,
});

const cellText = (v) => clip(shown(v), CELL).text;
// a Format cell: its words, with a chip of each #RRGGBB color before it (drawn through the style object, not a style
// attribute; hidden from screen readers, which read the value next to it)
const HEX = /#[0-9A-F]{6}\b/g;
function formatCell(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(HEX)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const chip = el('span', { class: 'cfr-chip', 'aria-hidden': 'true' });
    chip.style.backgroundColor = m[0];
    out.push(chip, m[0]);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
// a Rule this short is kept on one line on a wide screen (style.css .cfr-line), as on List Data Validation Rules
const RULE_LINE = 34;
function tableOf(id, caption, rows, stop) {
  const cols = COLS(stop);
  const td = (r, [h, f]) => {
    let v = f(r);
    if (h === 'Sheet' && (r.state === 'hidden' || r.state === 'veryHidden')) v = fmt(r.state === 'hidden' ? T.cfrHiddenSheet : T.cfrVeryHiddenSheet, { name: v });
    const t = cellText(v);
    const cls = v === '' ? 'cfr-blank' : (h === 'Rule' && t.length <= RULE_LINE) || h === 'Same rule' || h === 'Priority' ? 'cfr-line' : '';
    return el('td', { 'data-h': h, ...(cls ? { class: cls } : {}) }, ...(h === 'Format' ? formatCell(t) : [t]));
  };
  return el('div', { class: 'cx-table cfr-table' + (stop ? ' cfr-has-stop' : ''), role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...cols.map(([h]) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', r.group ? { class: 'cfr-grouped' } : {}, ...cols.map((c) => td(r, c)))))));
}
// the groups of a file: each with its kind, its rules and their ranges (the first RANGES)
function groupsOf(d, k) {
  const gs = new Map();
  for (const r of d.rows) if (r.group) { if (!gs.has(r.group.id)) gs.set(r.group.id, []); gs.get(r.group.id).push(r); }
  if (!gs.size) return null;
  const items = [...gs].slice(0, GROUPS).map(([id, m]) => el('li', {}, fmt(T.cfrGroupItem, { g: 'G' + id, kind: KIND[m[0].group.kind], n: num(m.length), sheet: m[0].sheet,
    ranges: m.slice(0, RANGES).map((r) => r.range).join(', ') + (m.length > RANGES ? ' ' + fmt(T.cfrGroupMore, { n: num(m.length - RANGES) }) : ''), rule: clip(shown(conditionOf(m[0])), CELL).text })));
  return el('details', { class: 'cfr-groups', id: `cfr-groups-${k}` }, el('summary', {}, fmt(T.cfrGroupsSum, { n: num(gs.size) })),
    el('ul', {}, ...items), ...(gs.size > GROUPS ? [el('p', { class: 'hint' }, fmt(T.cfrGroupsMore, { n: num(gs.size - GROUPS) }))] : []));
}

const noteTexts = (r) => [overLine(r), overCharsLine(r), ...noteLines(r).filter((x) => x.key !== 'groups' && x.key !== 'grouped').sort((a, b) => b.lead - a.lead).map((x) => x.text)].filter(Boolean);
// the summary line of a file: the rules found, and how many of each type among those listed
function summary(d) {
  const r = d.read, by = {};
  for (const x of d.rows) { const t = x.type === null ? '' : x.type; by[t] = (by[t] || 0) + 1; }
  const kinds = Object.keys(by).sort((a, b) => by[b] - by[a]).map((k) => `${k === '' ? T.cfrNoType : TYPE_NAME[k] || k} ${num(by[k])}`).join(', ');
  const head = SAY.found(r.counts.rules);
  return kinds ? head + ' ' + fmt(d.rows.length === r.counts.rules ? T.cfrKinds : T.cfrKindsListed, { kinds }) : head;
}
function fileSection(d, k, onlyGrouped) {
  const sec = el('section', { class: 'cfr-file', 'data-file': String(k + 1) }, el('h2', { class: 'cfr-name' }, d.name));
  if (!d.read) { sec.append(el('p', { class: 'cx-err cfr-refused' }, d.why)); return sec; }
  const r = d.read;
  const whole = readWhole(d);
  if (d.stopped) sec.append(el('p', { class: 'cx-err cfr-stopped' }, fmt(T.cfrStoppedPartial, { n: num(d.rows.length) })));
  if (!r.counts.rules) sec.append(el('p', { class: 'hint cfr-summary cfr-none' }, whole ? T.cfrNone : T.cfrNoneUnsure));
  else {
    sec.append(el('p', { class: 'hint cfr-summary' }, summary(d)));
    const g = groupLine(d);
    if (g) sec.append(el('p', { class: g[0] }, g[1]));
    if (!whole && !d.stopped) sec.append(el('p', { class: 'cx-err cfr-unsure' }, T.cfrNotWhole));
    const list = onlyGrouped ? d.rows.filter((x) => x.group) : d.rows;
    if (list.length) {
      const cap = SAY.cap(Math.min(SHOW, list.length), list.length, onlyGrouped);
      sec.append(tableOf(`cfr-cap-${k}`, cap, list.slice(0, SHOW), d.rows.some((x) => x.stop)));
      if (list.length > SHOW) sec.append(el('p', { class: 'hint cfr-more' }, SAY.more(list.length - SHOW)));
    }
    const gs = groupsOf(d, k);
    if (gs) sec.append(gs);
  }
  const notes = noteTexts(r);
  if (notes.length) sec.append(el('ul', { class: 'cfr-notes' }, ...notes.map((x) => el('li', {}, x))));
  return sec;
}

// Copy table: every file's list as tab-separated text on the clipboard, said next to the button
async function copyTable(c, saidAt) {
  const t = await tsvText(c.docs, { max: COPY });
  if (t.text === null) { saidAt.textContent = fmt(T.cfrCopyLong, { n: num(COPY) }); return; }
  try {
    await navigator.clipboard.writeText(t.text);
    saidAt.textContent = fmt(T.cfrCopied, { n: num(t.rows) }) + (t.formulas ? ' ' + fmt(T.cfrCopyFormula, { n: num(t.formulas) }) : '');
  } catch { saidAt.textContent = T.cfrCopyFail; }
}

function listView(c) {
  const read = c.docs.filter((d) => d.read);
  const any = read.some((d) => d.rows.length);
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'cfr-stopped' }, T.cfrStoppedAll));
  kids.push(el('p', { class: 'hint', id: 'cfr-ready' }, fmt(T.cfrReady, { read: num(read.length), n: num(c.docs.length) })));
  if (any) kids.push(el('p', { class: 'hint cfr-scroll', id: 'cfr-scroll' }, T.cfrScroll));
  c.docs.slice(0, FILES).forEach((d, k) => kids.push(fileSection(d, k, c.onlyGrouped)));
  kids.push(el('details', { class: 'cfr-looked', id: 'cfr-looked', ...(read.length && !any ? { open: '' } : {}) },
    el('summary', {}, T.cfrLookedSum),
    el('p', {}, T.cfrLookedHead), el('ul', {}, ...LOOKED.map((x) => el('li', {}, x))),
    el('p', {}, T.cfrNotLookedHead), el('ul', { id: 'cfr-not-looked' }, ...NOT_LOOKED.map((x) => el('li', {}, x)))));
  return el('div', { class: 'cfr-view', id: 'cfr-list', 'aria-live': 'polite' }, ...kids);
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'cfr-progress', stopId: 'cfr-stop', stopLabel: T.cfrStop, stopClass: 'btn small', boxClass: 'cfr-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.cfrProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'cfr-error' }, c.error)); return; }
  const out = el('select', { id: 'cfr-out' }, el('option', { value: 'xlsx' }, T.cfrOutXlsx), el('option', { value: 'csv' }, T.cfrOutCsv));
  // the byte order mark is a CSV setting: its box shows only when CSV is chosen
  const bom = el('label', { class: 'cx-check', id: 'cfr-bom-box', hidden: '' }, el('input', { id: 'cfr-bom', type: 'checkbox', checked: true }), el('span', {}, T.cfrBom));
  out.addEventListener('change', () => { bom.hidden = out.value !== 'csv'; });
  const any = c.docs.some((d) => d.read && d.rows.length);
  const copied = el('p', { class: 'hint cfr-copied', id: 'cfr-copied', 'aria-live': 'polite' });
  const copy = el('button', { type: 'button', class: 'btn', id: 'cfr-copy', ...(any ? {} : { disabled: '' }) }, T.cfrCopy);
  copy.addEventListener('click', () => copyTable(c, copied));
  const only = el('input', { id: 'cfr-only-grouped', type: 'checkbox', ...(c.onlyGrouped ? { checked: true } : {}), ...(any ? {} : { disabled: '' }) });
  only.addEventListener('change', () => { c.onlyGrouped = only.checked; document.getElementById('cfr-list')?.replaceWith(listView(c)); });
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.cfrOutLabel, ' ', out),
    bom,
    el('label', { class: 'cx-check' }, only, el('span', {}, T.cfrOnlyGrouped)),
    el('div', { class: 'cfr-copy' }, copy, copied),
    listView(c));
}

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController(), onlyGrouped: false };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted) c.stopped = true;
    } catch (e) { c.error = fmt(T.cfrDamaged, { file: files.map((f) => f.name).join(', ') }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods', multiple: true, reorder: false, skipped: T.cfrSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'cfr-save-progress', stopId: 'cfr-save-stop', stopLabel: T.cfrStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  document.getElementById('cfr-list')?.append(line.box);
  const files = c.docs;
  const total = files.reduce((a, d) => a + (d.rows ? d.rows.length : 0), 0);
  line.say(fmt(T.cfrSaving, { done: '0', total: num(total) }), true);
  let blob, name, formulas = 0, cut = 0;
  try {
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.cfrSaving, { done: num(p.done || 0), total: num(p.total || total) })));
    const stem = files.length === 1 ? fileStem(files[0].name, { ext: /\.(xlsx|xlsm|xltx|xltm|xls|xlsb|ods)$/i, fallback: 'workbook' }) + '-conditional-formatting' : 'conditional-formatting';
    if (s.out === 'xlsx') {
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      const info = {};
      blob = await xlsxBlob(files, { fflate, pace, info });
      cut = info.cut;
      name = `${stem}.xlsx`;
    } else {
      const x = await csvBlob(files, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.cfrSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(s.out === 'xlsx' ? T.cfrDoneXlsx : T.cfrDoneCsv, { out: name, n: num(total) })));
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (cut) note(cutCellsLine(cut));
  if (c.stopped || files.some((d) => d.stopped)) note(T.cfrSavedPartial);
}));
