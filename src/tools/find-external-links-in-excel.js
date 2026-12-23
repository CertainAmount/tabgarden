import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, importAgain, setStatus, UserError } from '../common.js';
import { workerJobs, pacer, StopError, progressLine, begun, clip } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, newCounts, newPresent } from '../xlsx-links.js';
import { TYPE, KIND, UNSURE, notesOf, FIXED, LOOKED, NOT_LOOKED, targetText, noteLines, readWhole, csvBlob, xlsxBlob, exampleWorkbook, EXAMPLE_NAME } from '../xlsx-links-sheet.js';

// Find External Links in Excel. The person picks one or more workbooks; a worker (src/xlsx-links-worker.js, with
// src/xlsx-links.js) reads them one after another and sends the places it finds as it goes. The page shows, for each
// file, the files and addresses it points at, the first places that point at them (hyperlinks to files apart, folded),
// every note about what was not looked at or not listed, and how to find each kind of place in Excel; the Save button
// writes the whole list as .xlsx or CSV. The worker, the progress line, Stop and the cut cells are the shared ones
// (src/heavy.js). Everything from a file reaches the page as text (textContent through el()), never as HTML.
preloadZip();
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000, MiB = 1048576;
const SHOW = 200, CELL = 160, FILES = 500, QUIET = 120000;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { files, reading, error, docs: [{ name, read, rows, stopped } | { name, code, why }], ctrl, stopped, line }
let saving = null;

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../xlsx-links-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a file not read, in words: the reader's or the worker runner's code
const WHY = { empty: 'fxEmpty', 'too-big': 'fxTooBig', encrypted: 'fxEncrypted', 'zip-encrypted': 'fxEncrypted', xls: 'fxXls', xlsb: 'fxXlsb', ods: 'fxOds', xml2003: 'fxXml2003', html: 'fxHtml',
  docx: 'fxDocx', 'no-workbook': 'fxNoWorkbook', 'not-zip': 'fxNotZip', damaged: 'fxDamaged', entries: 'fxEntries', 'sheet-big': 'fxSheetBig', 'part-big': 'fxPartBig', sheets: 'fxSheets',
  unpacked: 'fxUnpacked', unreadable: 'fxUnreadable', time: 'fxTime', crashed: 'fxCrashed', engine: 'fxEngine', 'too-many-files': 'fxTooManyFiles', stopped: 'fxNotReadStop' };
const why = (name, e) => fmt(T[WHY[e.code] || 'fxDamaged'], { file: name, mb: num((e.limit || 0) / MB), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), minutes: num(QUIET / 60000) });

// what the progress line says: the file (counted), the part of it and the bytes read
function said(p) {
  const at = fmt(T.fxProgress, { i: num(p.index), n: num(p.count), file: p.name });
  if (p.what === 'part' && p.parts) return at + fmt(T.fxProgressPart, { part: num(p.part), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  return at;
}

async function readAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, FILES);
  const slots = new Array(n);
  const refuse = (k, e) => { slots[k] = { name: files[k].name, code: e.code, why: why(files[k].name, e) }; };
  for (let k = last; k < n; k++) refuse(k, { code: 'too-many-files', limit: FILES });
  let next = 0, kept = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ files: files.slice(next, last), from: next, count: last, rowsLeft: LIMITS.rows - kept }, { onProgress: (p) => {
      if (current !== c) return;
      const k = p.index - 1;
      if (p.what === 'file') { slots[k] = { name: files[k].name, rows: [], targets: [], reading: true }; }
      // (a batch carries the files new or changed since the one before; they are kept by their id)
      else if (p.what === 'rows') { const s = slots[k]; if (s) { for (const x of p.rows) s.rows.push(x); for (const t of p.targets) s.targets[t.id] = t; kept += p.rows.length; } }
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
  // Stop: the file being read keeps the places found before it (stopped — partial); the files after it are named
  for (let k = 0; k < last; k++) {
    const s = slots[k];
    if (s && s.reading) slots[k] = { name: s.name, rows: s.rows, stopped: true, read: partial(s) };
    else if (!s) refuse(k, { code: 'stopped' });
  }
  c.docs = slots.filter(Boolean);
}
// the result of a file stopped part way: what was found until then
function partial(s) {
  // (a target's id is its place in the reader's list; a linked file whose part was not read yet is left out)
  const targets = (s.targets || []).filter((t) => t && t.type !== 'pending');
  const ids = new Map(); targets.forEach((t, i) => ids.set(t.id, i));
  const rows = s.rows.filter((r) => ids.has(r.t)).map((r) => ({ ...r, t: ids.get(r.t) }));
  s.rows = rows;
  return { format: '', sheets: [], targets: targets.map((t, i) => ({ ...t, id: i })), counts: { ...newCounts(), rows: rows.length, cut: rows.filter((r) => r.flags.includes('cut')).length }, present: newPresent(), partial: true };
}

const settings = () => ({
  out: document.getElementById('fx-out')?.value || 'xlsx',
  bom: document.getElementById('fx-bom') ? document.getElementById('fx-bom').checked : true,
});

// how to find each kind of place in Excel (Microsoft's articles; kinds with no article get none)
const ROUTES = { cell: 'fxRouteCell', name: 'fxRouteName', shape: 'fxRouteShape', chart: 'fxRouteChart', validation: 'fxRouteValidation', format: 'fxRouteFormat' };

function cellText(v) { return clip(String(v == null ? '' : v), CELL).text; }
function tableOf(id, caption, head, rows) {
  return el('div', { class: 'cx-table fx-table xl-cards', role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v, i) => el('td', { 'data-h': head[i], ...(cellText(v) === '' ? { class: 'xl-blank' } : {}) }, cellText(v))))))));
}

// a read file's sentences about what it did not keep: the places past the list's limit, and the reader's notes
// (src/xlsx-links-sheet.js noteLines) in the order the section shows them (tests/hostile-seeds runs these two)
const overLine = (r) => (r.counts.over ? fmt(T.fxOver, { n: num(r.counts.over), limit: num(LIMITS.rows) }) : null);
const noteTexts = (r) => noteLines(r).sort((a, b) => b.lead - a.lead).map((x) => x.text);
// the line over a table of places: how many of them it shows
const capOf = (n) => (n > SHOW ? fmt(T.fxPlacesCapSome, { n: num(SHOW), total: num(n) }) : n === 1 ? T.fxPlacesCap1 : fmt(T.fxPlacesCap, { n: num(n) }));
function fileSection(d, k) {
  const sec = el('section', { class: 'fx-file', 'data-file': String(k + 1) }, el('h2', { class: 'fx-name' }, d.name));
  if (!d.read) { sec.append(el('p', { class: 'cx-err fx-refused' }, d.why)); return sec; }
  const r = d.read, tg = r.targets;
  const seen = tg.filter((t) => t.uses || t.listed);
  // read to the end (not stopped, nothing left unread): only then «none found» and «no use found» may be said
  const whole = readWhole(d);
  if (d.stopped) sec.append(el('p', { class: 'cx-err fx-stopped' }, fmt(T.fxStoppedPartial, { n: num(d.rows.length) })));
  if (!r.counts.rows && !seen.length) {
    sec.append(el('p', { class: 'hint fx-summary fx-none' }, fmt(whole ? T.fxNone : T.fxNoneUnsure, { file: d.name })));
  } else {
    // the places: hyperlinks to files apart, folded (the summary says how many, so the table's count adds up)
    const main = d.rows.filter((x) => x.kind !== 'hyperlink'), links = d.rows.filter((x) => x.kind === 'hyperlink');
    const sum = fmt(T.fxSummary, { places: fmt(r.counts.rows === 1 ? T.fxPlace1 : T.fxPlaces, { n: num(r.counts.rows) }), targets: fmt(seen.length === 1 ? T.fxTarget1 : T.fxTargets, { n: num(seen.length) }) });
    sec.append(el('p', { class: 'hint fx-summary' }, links.length ? sum + ' ' + fmt(T.fxSummaryLinks, { n: num(links.length) }) : sum));
    if (!whole && !d.stopped) sec.append(el('p', { class: 'cx-err fx-unsure' }, T.fxNotWhole));
    // the files and addresses: as written, the type, how many places, the mark of a listed file nothing uses
    // (the first 200, as the places)
    const trows = seen.map((t) => [targetText(t), TYPE[t.type] || t.type, num(t.uses), t.listed && !t.uses ? (whole ? T.fxListedOnly : T.fxListedUnsure) : t.unsure ? UNSURE : '']);
    sec.append(tableOf(`fx-tcap-${k}`, T.fxTargetsCap, [T.fxColTarget, T.fxColType, T.fxColPlaces, T.fxColMark], trows.slice(0, SHOW)));
    if (trows.length > SHOW) sec.append(el('p', { class: 'hint fx-more-targets' }, fmt(T.fxTargetsMore, { n: num(trows.length - SHOW) })));
    const words = (x) => notesOf(x.flags, tg[x.t]);
    const row = (x) => [KIND[x.kind] || x.kind, x.sheet, x.place, targetText(tg[x.t]), [x.text, words(x) && `(${words(x)})`].filter(Boolean).join(' ')];
    const head = [T.fxColKind, T.fxColSheet, T.fxColPlace, T.fxColTarget, T.fxColText];
    if (main.length) {
      const cap = capOf(main.length);
      sec.append(tableOf(`fx-pcap-${k}`, cap, head, main.slice(0, SHOW).map(row)));
      if (main.length > SHOW) sec.append(el('p', { class: 'hint fx-more' }, fmt(T.fxMore, { n: num(main.length - SHOW) })));
    }
    if (r.counts.over) sec.append(el('p', { class: 'hint fx-over' }, overLine(r)));
    if (links.length) {
      const det = el('details', { class: 'fx-links' }, el('summary', {}, fmt(T.fxLinksSum, { n: num(links.length) })));
      det.append(tableOf(`fx-hcap-${k}`, capOf(links.length), head, links.slice(0, SHOW).map(row)));
      sec.append(det);
    }
  }
  const notes = noteTexts(r);
  if (notes.length) sec.append(el('ul', { class: 'fx-notes' }, ...notes.map((x) => el('li', {}, x))));
  // how to find them in Excel, for the kinds found
  const kinds = new Set(d.rows.map((x) => x.kind));
  const routes = Object.keys(ROUTES).filter((x) => kinds.has(x)).map((x) => T[ROUTES[x]]);
  if (r.counts.rows || seen.length) sec.append(el('div', { class: 'fx-excel' }, el('p', { class: 'fx-fixed' }, FIXED), el('ul', {}, el('li', {}, T.fxRouteLinks), ...routes.map((x) => el('li', {}, x)))));
  return sec;
}

// The example workbook: a row in the options until a file is chosen (its height is kept from the first paint, style.css
// --o). Its button makes the workbook in this tab and hands it to the picker as a choice.
const exampleBtn = el('button', { type: 'button', id: 'fx-example', class: 'btn small' }, T.fxExampleBtn);
const exampleRow = el('p', { class: 'hint fx-example' }, T.fxExampleLead + ' ', exampleBtn);
exampleBtn.addEventListener('click', async () => {
  exampleBtn.disabled = true;
  try {
    const f = new File([exampleWorkbook(await loadFflate())], EXAMPLE_NAME, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const dt = new DataTransfer(), input = document.getElementById('file');
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus({ preventScroll: true }); // (the button leaves the page with its row)
  } catch (e) { console.warn(e); setStatus(T.cxNoEngine, 'err'); } finally { exampleBtn.disabled = false; }
});
opts.append(exampleRow);

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(exampleRow); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'fx-progress', stopId: 'fx-stop', stopLabel: T.fxStop, stopClass: 'btn small', boxClass: 'fx-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.fxProgress, { i: '1', n: num(c.files.length), file: c.files[0].name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'fx-error' }, c.error)); return; }
  const out = el('select', { id: 'fx-out' }, el('option', { value: 'xlsx' }, T.fxOutXlsx), el('option', { value: 'csv' }, T.fxOutCsv));
  const read = c.docs.filter((d) => d.read);
  const looked = el('details', { class: 'fx-looked', id: 'fx-looked', ...(read.length && read.every((d) => !d.read.counts.rows && !d.read.targets.some((t) => t.listed)) ? { open: '' } : {}) },
    el('summary', {}, T.fxLookedSum),
    el('p', {}, T.fxLookedHead), el('ul', {}, ...LOOKED.map((x) => el('li', {}, x))),
    el('p', {}, T.fxNotLookedHead), el('ul', { id: 'fx-not-looked' }, ...NOT_LOOKED.map((x) => el('li', {}, x))));
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'fx-stopped' }, T.fxStoppedAll));
  kids.push(el('p', { class: 'hint', id: 'fx-ready' }, fmt(T.fxReady, { read: num(read.length), n: num(c.docs.length) })));
  c.docs.slice(0, FILES).forEach((d, k) => kids.push(fileSection(d, k)));
  kids.push(looked);
  opts.replaceChildren(
    el('label', { class: 'cx-wrap' }, T.fxOutLabel, ' ', out),
    el('label', { class: 'cx-check' }, el('input', { id: 'fx-bom', type: 'checkbox', checked: true }), el('span', {}, T.fxBom)),
    el('div', { class: 'fx-view', id: 'fx-list', 'aria-live': 'polite' }, ...kids));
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
    } catch (e) { c.error = fmt(T.fxDamaged, { file: files.map((f) => f.name).join(', ') }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb', multiple: true, reorder: false, skipped: T.fxSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const ctrl = (saving = new AbortController()), end = begun();
  const line = progressLine({ id: 'fx-save-progress', stopId: 'fx-save-stop', stopLabel: T.fxStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  document.getElementById('fx-list')?.append(line.box);
  const files = c.docs;
  const total = files.reduce((a, d) => a + (d.rows ? d.rows.length : 0), 0);
  line.say(fmt(T.fxSaving, { done: '0', total: num(total) }), true);
  let blob, name, formulas = 0;
  try {
    const pace = pacer(ctrl.signal, (p) => line.say(fmt(T.fxSaving, { done: num(p.done || 0), total: num(p.total || total) })));
    const stem = files.length === 1 ? fileStem(files[0].name, { ext: /\.(xlsx|xlsm|xltx|xltm|xls|xlsb)$/i, fallback: 'workbook' }) + '-external-links' : 'external-links';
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
    if (e instanceof StopError) throw new UserError(T.fxSaveStopped);
    throw e;
  } finally {
    saving = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(s.out === 'xlsx' ? T.fxDoneXlsx : T.fxDoneCsv, { out: name, n: num(total) })));
  if (formulas) note(fmt(T.cxFormula, { n: num(formulas) }));
  if (c.stopped || files.some((d) => d.stopped)) note(T.fxSavedPartial);
  note(FIXED);
}));
