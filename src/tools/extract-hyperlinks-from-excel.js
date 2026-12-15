import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, newCounts, shown } from '../xlsx-hyperlinks.js';
import { TYPE, HEAD, LOOKED, NOT_LOOKED, cellsOf, noteLines, overLine, overCharsLine, readWhole, csvBlob, tsvText, xlsxBlob } from '../xlsx-hyperlinks-sheet.js';

// Extract Hyperlinks from Excel. The person picks one or more workbooks; a worker (src/xlsx-hyperlinks-worker.js, with
// src/xlsx-hyperlinks.js) reads them one after another and sends the links it finds as it goes. The page shows, for
// each file, how many links of each type it holds, a table of the first links (sheet, cell, the text the cell shows,
// the address, the place in the workbook, the type, where the link comes from, its tooltip, the formula and notes),
// and every note about what was not read or not listed. Copy table puts the whole list on the clipboard as
// tab-separated text; Save list writes it as .xlsx or CSV. The worker, the progress line, Stop and the cut cells are the
// shared ones (src/heavy.js). Everything from a file reaches the page as text (textContent through el()), never as HTML
// and never as a link that can be followed.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
// SHOW: rows of a file on the screen; CELL: characters of a cell on the screen; FILES: files in one round; QUIET: the
// worker may send no progress for this long; COPY: characters Copy table puts on the clipboard at once (set, not
// measured: a longer list is saved instead)
const SHOW = 200, CELL = 160, FILES = 500, COPY = 5000000;
const QUIET = 120000;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read, rows, stopped } | { name, code, why }], ctrl, stopped, line }
let saving = null;

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../xlsx-hyperlinks-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'ehEmpty', 'too-big': 'ehTooBig', encrypted: 'ehEncrypted', 'zip-encrypted': 'ehEncrypted', xls: 'ehXls', xlsb: 'ehXlsb', ods: 'ehOds', xml2003: 'ehXml2003', html: 'ehHtml',
  docx: 'ehDocx', 'no-workbook': 'ehNoWorkbook', 'not-zip': 'ehNotZip', damaged: 'ehDamaged', entries: 'ehEntries', 'sheet-big': 'ehSheetBig', 'part-big': 'ehPartBig', 'rels-big': 'ehRelsBig', sheets: 'ehSheets', merges: 'ehMerges', strings: 'ehStrings',
  unpacked: 'ehUnpacked', unreadable: 'ehUnreadable', time: 'ehTime', crashed: 'ehCrashed', engine: 'ehEngine', 'too-many-files': 'ehTooManyFiles', stopped: 'ehNotReadStop' };
const why = (name, e) => fmt(T[WHY[e.code] || 'ehDamaged'], { file: name, mb: num((e.limit || 0) / MB), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), chars: num(e.chars || 0), minutes: num(QUIET / 60000) });

// what the progress line says: the file (counted), the part of it and the bytes read
function said(p) {
  const at = fmt(T.ehProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'part' && p.parts) return at + fmt(T.ehProgressPart, { part: num(Math.max(1, p.part)), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  return at;
}

const charsOf = (rows) => rows.reduce((a, r) => a + r.text.length + r.address.length + r.location.length + r.tooltip.length + r.formula.length + r.name.length, 0);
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
      else if (p.what === 'rows') { const s = slots[k]; if (s) { for (const x of p.rows) s.rows.push(x); kept += p.rows.length; keptChars += charsOf(p.rows); } }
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
  // Stop: the file being read keeps the links found before it (stopped — partial); the files after it are named
  for (let k = 0; k < last; k++) {
    const s = slots[k];
    if (s && s.reading) slots[k] = { name: s.name, rows: s.rows, stopped: true, read: { format: '', sheets: [], counts: { ...newCounts(), rows: s.rows.length, cut: s.rows.filter((x) => x.flags.includes('cut')).length }, partial: true } };
    else if (!s) refuse(k, { code: 'stopped' });
  }
  c.docs = slots.filter(Boolean);
}

const settings = () => ({
  out: document.getElementById('eh-out')?.value || 'xlsx',
  bom: document.getElementById('eh-bom') ? document.getElementById('eh-bom').checked : true,
});

function cellText(v) { return clip(String(v == null ? '' : v), CELL).text; }
// a row of the table on the page: characters that turn text around or are not seen shown as marks (src/xlsx-hyperlinks.js
// shown; the address and the place in the workbook mark tabs and line ends too). Copy table and the saved list keep them.
const shownCells = (r) => cellsOf(r).map((v, i) => shown(v, i === 3 || i === 4 ? 'address' : 'text'));
function tableOf(id, caption, rows) {
  return el('div', { class: 'cx-table eh-table', role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...HEAD.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v) => el('td', {}, cellText(v))))))));
}

// a read file's sentences about what it did not keep or read, in the order the section shows them: the links past the
// rows and the characters kept, then the reader's notes (src/xlsx-hyperlinks-sheet.js noteLines), those that leave
// something out first (tests/hostile-seeds runs these)
const noteTexts = (r) => [overLine(r), overCharsLine(r), ...noteLines(r).sort((a, b) => b.lead - a.lead).map((x) => x.text)].filter(Boolean);
// the summary line of a file: the links found, and how many of each type among those listed
function summary(d) {
  const r = d.read, by = {};
  for (const x of d.rows) by[x.type] = (by[x.type] || 0) + 1;
  const kinds = Object.keys(TYPE).filter((k) => by[k]).map((k) => `${TYPE[k]} ${num(by[k])}`).join(', ');
  const head = fmt(r.counts.rows === 1 ? T.ehFound1 : T.ehFound, { n: num(r.counts.rows), file: d.name });
  return kinds ? head + ' ' + fmt(d.rows.length === r.counts.rows ? T.ehKinds : T.ehKindsListed, { kinds }) : head;
}
function fileSection(d, k) {
  const sec = el('section', { class: 'eh-file', 'data-file': String(k + 1) }, el('h2', { class: 'eh-name' }, d.name));
  if (!d.read) { sec.append(el('p', { class: 'cx-err eh-refused' }, d.why)); return sec; }
  const r = d.read;
  const whole = readWhole(d);
  if (d.stopped) sec.append(el('p', { class: 'cx-err eh-stopped' }, fmt(T.ehStoppedPartial, { n: num(d.rows.length) })));
  if (!r.counts.rows) sec.append(el('p', { class: 'hint eh-summary eh-none' }, fmt(whole ? T.ehNone : T.ehNoneUnsure, { file: d.name })));
  else {
    sec.append(el('p', { class: 'hint eh-summary' }, summary(d)));
    if (!whole && !d.stopped) sec.append(el('p', { class: 'cx-err eh-unsure' }, T.ehNotWhole));
    if (d.rows.length) {
      const cap = d.rows.length > SHOW ? fmt(T.ehCapSome, { n: num(SHOW), total: num(d.rows.length) }) : fmt(T.ehCap, { n: num(d.rows.length) });
      sec.append(el('p', { class: 'hint eh-scroll' }, fmt(T.ehScroll, { n: num(HEAD.length) })));
      sec.append(tableOf(`eh-cap-${k}`, cap, d.rows.slice(0, SHOW).map(shownCells)));
      if (d.rows.length > SHOW) sec.append(el('p', { class: 'hint eh-more' }, fmt(T.ehMore, { n: num(d.rows.length - SHOW) })));
    }
  }
  const notes = noteTexts(r);
  if (notes.length) sec.append(el('ul', { class: 'eh-notes' }, ...notes.map((x) => el('li', {}, x))));
  return sec;
}

// Copy table: every file's list as tab-separated text on the clipboard, said next to the button
async function copyTable(c, saidAt) {
  const t = await tsvText(c.docs, { max: COPY });
  if (t.text === null) { saidAt.textContent = fmt(T.ehCopyLong, { n: num(COPY) }); return; }
  try {
    await navigator.clipboard.writeText(t.text);
    saidAt.textContent = fmt(T.ehCopied, { n: num(t.rows) }) + (t.formulas ? ' ' + fmt(T.ehCopyFormula, { n: num(t.formulas) }) : '');
  } catch { saidAt.textContent = T.ehCopyFail; }
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'eh-progress', stopId: 'eh-stop', stopLabel: T.ehStop, stopClass: 'btn small', boxClass: 'eh-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.ehProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'eh-error' }, c.error)); return; }
  const out = el('select', { id: 'eh-out' }, el('option', { value: 'xlsx' }, T.ehOutXlsx), el('option', { value: 'csv' }, T.ehOutCsv));
  const read = c.docs.filter((d) => d.read);
  const any = read.some((d) => d.rows.length);
  const looked = el('details', { class: 'eh-looked', id: 'eh-looked', ...(read.length && !any ? { open: '' } : {}) },
    el('summary', {}, T.ehLookedSum),
    el('p', {}, T.ehLookedHead), el('ul', {}, ...LOOKED.map((x) => el('li', {}, x))),
    el('p', {}, T.ehNotLookedHead), el('ul', { id: 'eh-not-looked' }, ...NOT_LOOKED.map((x) => el('li', {}, x))));
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'eh-stopped' }, T.ehStoppedAll));
  kids.push(el('p', { class: 'hint', id: 'eh-ready' }, fmt(T.ehReady, { read: num(read.length), n: num(c.docs.length) })));
  c.docs.slice(0, FILES).forEach((d, k) => kids.push(fileSection(d, k)));
  kids.push(looked);
  const copied = el('p', { class: 'hint eh-copied', id: 'eh-copied', 'aria-live': 'polite' });
  const copy = el('button', { type: 'button', class: 'btn', id: 'eh-copy', ...(any ? {} : { disabled: '' }) }, T.ehCopy);
  copy.addEventListener('click', () => copyTable(c, copied));
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.ehOutLabel, ' ', out),
    el('label', { class: 'cx-check' }, el('input', { id: 'eh-bom', type: 'checkbox', checked: true }), el('span', {}, T.ehBom)),
    el('div', { class: 'eh-copy' }, copy, copied),
    el('div', { class: 'eh-view', id: 'eh-list', 'aria-live': 'polite' }, ...kids));
}

async function choose(files) {
  if (saving) saving.abort();
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { files: files.slice(), reading: true, docs: [], ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try {
      await readAll(c);
      if (c.ctrl.signal.aborted) c.stopped = true;
    } catch (e) { c.error = fmt(T.ehDamaged, { file: files.map((f) => f.name).join(', ') }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb', multiple: true, reorder: false, skipped: T.ehSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'eh-save-progress', stopId: 'eh-save-stop', stopLabel: T.ehStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  document.getElementById('eh-list')?.append(line.box);
  const files = c.docs;
  const total = files.reduce((a, d) => a + (d.rows ? d.rows.length : 0), 0);
  line.say(fmt(T.ehSaving, { done: '0', total: num(total) }), true);
  let blob, name, formulas = 0;
  try {
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.ehSaving, { done: num(p.done || 0), total: num(p.total || total) })));
    const stem = files.length === 1 ? fileStem(files[0].name, { ext: /\.(xlsx|xlsm|xltx|xltm|xls|xlsb)$/i, fallback: 'workbook' }) + '-hyperlinks' : 'hyperlinks';
    if (s.out === 'xlsx') {
      let fflate;
      try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
      blob = await xlsxBlob(files, { fflate, pace });
      name = `${stem}.xlsx`;
    } else {
      const x = await csvBlob(files, { bom: s.bom, pace }); blob = x.blob; formulas = x.formulas;
      name = `${stem}.csv`;
    }
  } catch (e) {
    if (e instanceof StopError) throw new UserError(T.ehSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(s.out === 'xlsx' ? T.ehDoneXlsx : T.ehDoneCsv, { out: name, n: num(total) })));
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (c.stopped || files.some((d) => d.stopped)) note(T.ehSavedPartial);
}));
