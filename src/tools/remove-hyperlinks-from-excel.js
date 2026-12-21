import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError, clearOutput } from '../common.js';
import { workerJobs, progressLine, begun, clip } from '../heavy.js';
import { fileStem, csvFormula } from '../safe-out.js';
import { LIMITS as READ } from '../xlsx-hyperlinks.js';

// Remove Hyperlinks from Excel. The person picks one .xlsx, .xlsm, .xltx or .xltm workbook. The reader of Extract
// Hyperlinks from Excel (src/xlsx-hyperlinks-worker.js) lists its links at once, and the page shows them per sheet and by
// kind: cell links by address type, HYPERLINK formulas, links on shapes and pictures. The person chooses which kinds go
// and whether link cells keep their look; Remove hyperlinks sends the file to a second worker
// (src/xlsx-hyperstrip-worker.js, with src/xlsx-hyperstrip.js), which writes the copy and reads it again. The page says
// what the copy changed, what it left and why, how many links the copy still has, and offers the list of every link
// marked removed or left (CSV). The file chosen is never changed. Counted progress and Stop are the shared ones
// (src/heavy.js); every value from the file reaches the page as text (textContent through el()), never as HTML and never
// as a link that can be followed.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000;
const MiB = 1048576;
const QUIET = 120000;
const CELL = 60, NOTES_SHOWN = 4;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, rows, read, pre, error, stopped, line }
let removing = null;

const lister = workerJobs(import.meta.resolve('../xlsx-hyperlinks-worker.js'), { quiet: QUIET });
const jobs = workerJobs(import.meta.resolve('../xlsx-hyperstrip-worker.js'), { quiet: QUIET });
let warmed = false;
// both workers started early (after load, or on the first file with Save-Data): the copy's worker too, so Remove
// hyperlinks works after the connection drops (2026-12-21: the offline e2e found it started only on the button)
const warm = () => { if (!warmed) { warmed = true; lister.warm(); jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read or not changed, in words ----------
// codes of the reader (src/xlsx-hyperlinks.js), of the writer (src/xlsx-hyperstrip.js) and of the worker runner
const WHY = { empty: 'hsEmpty', encrypted: 'hsEncrypted', 'zip-encrypted': 'hsEncrypted', xls: 'hsXls', xlsb: 'hsXlsb', ods: 'hsOds', xml2003: 'hsXml2003', html: 'hsHtml', docx: 'hsDocx',
  'no-workbook': 'hsNoWorkbook', 'not-zip': 'hsNotZip', damaged: 'hsDamaged', unreadable: 'hsUnreadable', time: 'hsTime', crashed: 'hsCrashed', engine: 'hsEngine',
  memory: 'hsMemory', zip64: 'hsZip64', utf16: 'hsUtf16', 'copy-unreadable': 'hsCopyUnreadable',
  entries: 'hsEntries', 'sheet-big': 'hsSheetBig', 'part-big': 'hsPartBig', 'rels-big': 'hsPartBig', sheets: 'hsSheets', merges: 'hsMerges', strings: 'hsStrings', unpacked: 'hsUnpacked' };
// a limit of the writer (src/xlsx-hyperstrip.js LIMITS), said with its value: detail 'bytes:N', 'entries:N', 'part:N',
// 'sheet:N', 'cell:N', 'block:N', 'depth:N', 'tag:N', 'attrs:N'
function limitWords(file, detail) {
  const [what, value] = String(detail || '').split(':'), n = Number(value);
  if (what === 'bytes') return fmt(T.hsTooBig, { file, mb: num(n / MB) });
  if (what === 'entries') return fmt(T.hsEntries, { file, limit: num(n) });
  if (what === 'sheet') return fmt(T.hsSheetBig, { file, mib: num(n / MiB) });
  if (what === 'cell') return fmt(T.hsCellBig, { file, mib: num(n / MiB) });
  if (what === 'block') return fmt(T.hsBlockBig, { file, mib: num(n / MiB) });
  if (what === 'depth') return fmt(T.hsDepth, { file, limit: num(n) });
  if (what === 'tag') return fmt(T.hsTag, { file, kib: num(n / 1024) });
  if (what === 'attrs') return fmt(T.hsAttrs, { file, limit: num(n) });
  if (what === 'part') return fmt(T.hsPartBig, { file, mib: num(n / MiB) });
  return fmt(T.hsDamaged, { file });
}
function why(file, e) {
  // the writer's limits carry their value in detail; the reader's in limit
  if (e.code === 'too-big') return e.detail ? limitWords(file, e.detail) : fmt(T.hsTooBig, { file, mb: num((e.limit || 0) / MB) });
  return fmt(T[WHY[e.code] || 'hsDamaged'], { file, minutes: num(QUIET / 60000), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0) });
}

// ---------- the list before ----------
// a link's column in the table: cell links by the type of their address, formulas and shapes by where they come from
const KINDS = ['web', 'inside', 'mail', 'file', 'other', 'formula', 'shape'];
const kindOf = (r) => (r.from === 'formula' ? 'formula' : r.from === 'shape' ? 'shape' : r.type === 'web' || r.type === 'inside' || r.type === 'mail' || r.type === 'file' ? r.type : 'other');
// per sheet (in the order the sheets come) and in all: { sheet, web, …, shape }
function bySheet(rows) {
  const m = new Map(), all = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const r of rows) {
    if (!m.has(r.sheet)) m.set(r.sheet, Object.fromEntries(KINDS.map((k) => [k, 0])));
    const k = kindOf(r);
    m.get(r.sheet)[k]++; all[k]++;
  }
  return { sheets: [...m].map(([sheet, n]) => ({ sheet, ...n })), all };
}
const cellLinks = (n) => n.web + n.inside + n.mail + n.file + n.other;
// the numbers on the three kinds, the same counts as the copy's table after Remove hyperlinks: cell links and HYPERLINK
// formulas from the list (the formulas found: those turned into values and those left), shapes from the copy's worker
// (previewLinks: chart text and links shown on pointing too, which the list does not hold)
function labels(c) {
  const b = bySheet(c.rows);
  return { cells: cellLinks(b.all), formulas: b.all.formula, shapes: c.pre ? c.pre.shapeLinks + c.pre.hoverLinks : b.all.shape, listed: b.all.shape };
}

const cellText = (v) => clip(String(v == null ? '' : v), CELL).text;
function tableOf(id, caption, head, rows, cls = '') {
  return el('div', { class: 'cx-table hs-table ' + cls, role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v, k) => el('td', { 'data-h': head[k] }, cellText(v))))))));
}
// sentences, the first NOTES_SHOWN shown and the rest folded under a line that counts them
function notesBox(id, list) {
  const p = (x) => el('p', { class: 'hint' }, x), more = list.slice(NOTES_SHOWN);
  return el('div', { id }, ...list.slice(0, NOTES_SHOWN).map(p),
    ...(more.length ? [el('details', { class: 'hs-more' }, el('summary', {}, fmt(more.length === 1 ? T.hsMoreOne : T.hsMore, { n: num(more.length) })), ...more.map(p))] : []));
}

// (links this page leaves wherever they are, counted before the copy: SmartArt and table column formulas; with none of
// the three kinds, the sentence says the file still has them, as the line after Remove hyperlinks does — 2026-12-21)
const keptBefore = (c) => (c.pre ? c.pre.diagramLinks + c.pre.tableFormulas : 0);
function summary(c) {
  const n = labels(c), all = n.cells + n.formulas + n.shapes;
  if (!all) return fmt(keptBefore(c) ? T.hsNoneKept : T.hsNone, { file: c.file.name, left: num(keptBefore(c)) });
  return fmt(T.hsFound, { file: c.file.name, n: num(all), cells: num(n.cells), formulas: num(n.formulas), shapes: num(n.shapes) });
}
// what the list before does not show (each said when it is so)
function listNotes(c) {
  const k = c.read.counts, out = [];
  if (k.over) out.push(fmt(T.hsListOver, { n: num(k.over), rows: num(c.rows.length) }));
  if (k.computed) out.push(fmt(T.hsListComputed, { n: num(k.computed) }));
  if (k.missingTarget) out.push(fmt(T.hsListMissing, { n: num(k.missingTarget) }));
  if (k.unreadSheets || k.chartSheets) out.push(fmt(T.hsListUnread, { n: num(k.unreadSheets + k.chartSheets) }));
  if (k.legacy) out.push(fmt(T.hsListLegacy, { n: num(k.legacy) }));
  const n = labels(c);
  if (n.shapes > n.listed) out.push(fmt(T.hsListShapesMore, { n: num(n.shapes - n.listed) }));
  if (c.pre && c.pre.diagramLinks) out.push(fmt(T.hsListDiagrams, { n: num(c.pre.diagramLinks) }));
  if (c.pre && c.pre.tableFormulas) out.push(fmt(T.hsListTables, { n: num(c.pre.tableFormulas) }));
  return out;
}
function sheetTable(c) {
  const b = bySheet(c.rows);
  if (!b.sheets.length) return null;
  const head = [T.hsColSheet, T.hsColWeb, T.hsColInside, T.hsColMail, T.hsColFile, T.hsColOther, T.hsColFormula, T.hsColShape];
  const rows = b.sheets.map((s) => [s.sheet, ...KINDS.map((k) => num(s[k]))]);
  if (b.sheets.length > 1) rows.push([T.hsColAll, ...KINDS.map((k) => num(b.all[k]))]);
  return tableOf('hs-cap', T.hsCap, head, rows, 'hs-sheets');
}

// ---------- reading the file chosen ----------
async function readList(c) {
  const r = await lister.work({ files: [c.file], from: 0, count: 1, rowsLeft: READ.rows, charsLeft: READ.chars }, { onProgress: (p) => {
    if (current !== c) return;
    if (p.what === 'rows') { for (const x of p.rows) c.rows.push(x); return; }
    if (p.what === 'read') { if (!p.read || p.read.error) c.error = why(c.file.name, (p.read && p.read.error) || { code: 'damaged' }); else c.read = p.read; return; }
    if (p.what === 'part' && p.parts && c.line) c.line.say(fmt(T.hsReadingPart, { file: c.file.name, part: num(Math.max(1, p.part)), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) }), p.done === p.total, p.total ? { done: p.done, total: p.total, step: p.part } : null);
  } });
  if (r.error) { if (r.error.code === 'stopped') c.stopped = true; else c.error = why(c.file.name, r.error); return; }
  if (!c.read && !c.error) c.error = fmt(T.hsDamaged, { file: c.file.name });
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'hs-progress', stopId: 'hs-stop', stopLabel: T.hsStop, stopClass: 'btn small', onStop: () => { if (current === c) lister.stop(); } });
    c.line.say(fmt(T.hsReading, { file: c.file.name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.stopped) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'hs-error' }, T.hsStopped)); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'hs-error' }, c.error)); return; }
  const n = labels(c), kids = [el('p', { class: 'hint hs-summary', id: 'hs-ready' }, summary(c))];
  const t = sheetTable(c);
  if (t) kids.push(t);
  const notes = listNotes(c);
  if (notes.length) kids.push(notesBox('hs-list-notes', notes));
  const check = (id, label, n) => el('label', { class: 'cx-check' }, el('input', { id, type: 'checkbox', checked: '' }), el('span', {}, fmt(label, { n: num(n) })));
  const radio = (id, value, label, on) => el('label', { class: 'cx-check' }, el('input', { id, type: 'radio', name: 'hs-look', value, ...(on ? { checked: '' } : {}) }), el('span', {}, label));
  opts.replaceChildren(
    el('div', { class: 'hs-view', id: 'hs-view', 'aria-live': 'polite' }, ...kids),
    el('fieldset', { class: 'hs-choices', id: 'hs-kinds' }, el('legend', {}, T.hsKinds),
      check('hs-cells', T.hsCells, n.cells), check('hs-formulas', T.hsFormulas, n.formulas), check('hs-shapes', T.hsShapes, n.shapes)),
    el('fieldset', { class: 'hs-choices', id: 'hs-looks' }, el('legend', {}, T.hsLook),
      radio('hs-look-keep', 'keep', T.hsLookKeep, true), radio('hs-look-plain', 'plain', T.hsLookPlain, false),
      el('p', { class: 'hint', id: 'hs-look-why' }, T.hsLookWhy)),
    el('p', { class: 'hint hs-warn', id: 'hs-warn' }, T.hsWarn));
}

async function choose(files) {
  if (removing) { removing.abort(); jobs.stop(); }
  if (current && current.reading) lister.stop();
  // (a new file, or none: the copy and notes of the one before go — run() clears #output when Remove hyperlinks starts)
  clearOutput();
  if (!files.length) { current = null; draw(); return; }
  const c = { file: files[0], reading: true, rows: [] };
  current = c; draw();
  warm();
  c.ready = (async () => {
    // the shapes' counts from the copy's worker, while the list is read (a file it cannot open: the list's numbers stay)
    let got = null;
    const pre = jobs.work({ file: c.file, preview: true }, { onProgress: (p) => { if (p.what === 'done') got = p.result; } })
      .then((r) => { if (!r.error && got && !got.error) c.pre = got; }, () => {});
    try { await readList(c); } catch (e) { c.error = fmt(T.hsDamaged, { file: c.file.name }); console.warn(e); }
    await pre;
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.hsSkipped, onChange: (files) => choose(files) });

// ---------- the copy ----------
const extOf = (name) => { const m = /\.(xlsx|xlsm|xltx|xltm)$/i.exec(name); return m ? `.${m[1].toLowerCase()}` : '.xlsx'; };
const outName = (name, left) => `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-${left ? 'some-hyperlinks-left' : 'no-hyperlinks'}${extOf(name)}`;
// every link the copy keeps: those the reader finds in it and those where it does not look (src/xlsx-hyperstrip.js leftElse)
const leftAll = (k) => k.leftOver + k.leftElse;
const listName = (name) => `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-hyperlinks-removed.csv`;
// the line that answers «what did it do»
function doneLine(x, out) {
  const k = x.counts, n = k.cellLinks + k.formulas + k.shapeLinks + k.hoverLinks;
  if (!x.changed.length) return fmt(leftAll(k) ? T.hsDoneNothingLeft : T.hsDoneNothing, { out, left: num(leftAll(k)) });
  return fmt(leftAll(k) ? T.hsDoneSome : T.hsDoneAll, { out, n: num(n), left: num(leftAll(k)) });
}
function doneRows(x) {
  const k = x.counts, rows = [];
  const add = (key, n) => { if (n) rows.push([T[key], num(n)]); };
  add('hsDidCells', k.cellLinks);
  add('hsDidFormulas', k.formulas);
  add('hsDidShapes', k.shapeLinks);
  add('hsDidHover', k.hoverLinks);
  add('hsDidRels', k.relsRemoved + k.orphanRels);
  add('hsDidLook', k.lookChanged);
  if (k.calcChain) rows.push([T.hsDidCalc, T.hsDidCalcValue]);
  rows.push([T.hsDidParts, fmt(T.hsParts, { changed: num(x.changed.length), copied: num(x.copied) })]);
  rows.push([T.hsDidLeft, num(k.leftOver)]);
  add('hsDidLeftElse', k.leftElse);
  return rows;
}
// what the copy left, and why (each said when it is so)
function leftLines(x) {
  const k = x.counts, out = [];
  const say = (key, n, more = {}) => { if (n) out.push(fmt(T[key], { n: num(n), ...more })); };
  const at = (why) => { const cells = x.left.filter((l) => l.why === why).slice(0, 5).map((l) => `${l.sheet}!${l.cell}`); return cells.join(', '); };
  say('hsLeftInside', k.leftInside, { at: at('inside') });
  say('hsLeftNoValue', k.leftNoValue, { at: at('noValue') });
  say('hsLeftShared', k.leftShared, { at: at('shared') });
  say('hsLeftArray', k.leftArray, { at: at('array') });
  say('hsLeftMetadata', k.leftMetadata, { at: at('metadata') });
  say('hsLeftOdd', k.leftOdd, { at: at('odd') });
  say('hsLeftCellsOff', k.cellsOff);
  say('hsLeftFormulasOff', k.formulasOff);
  say('hsLeftShapesOff', k.shapesOff);
  say('hsLeftUnlisted', k.shapesUnlisted);
  say('hsMissing', k.missingTarget);
  say('hsOrphans', k.orphanRels);
  say('hsLookOwn', k.lookOwnFont);
  say('hsLookNone', k.lookNoStyle);
  say('hsLookCap', k.lookCap);
  say('hsNames', k.names);
  say('hsVml', k.vml);
  say('hsDiagrams', k.diagramLinks);
  say('hsTableFormulas', k.tableFormulas);
  say('hsTableFormulasInCells', k.tableFormulasInCells);
  if (k.calcChain) out.push(T.hsCalc);
  if (x.macros) out.push(T.hsMacros);
  return out;
}

// the list of every link read before, each marked removed or left with its reason: matched with the links the reader
// finds in the copy by sheet, cell, kind, address and place (each key as many times as it comes)
const REASON = { inside: 'hsWhyInside', noValue: 'hsWhyNoValue', shared: 'hsWhyShared', array: 'hsWhyArray', metadata: 'hsWhyMetadata', odd: 'hsWhyOdd' };
const keyOf = (r) => JSON.stringify([r.sheet, r.cell, r.from, r.address, r.location]);
function marks(rows, copyRows, left, chosen) {
  const inCopy = new Map();
  for (const r of copyRows) { const k = keyOf(r); inCopy.set(k, (inCopy.get(k) || 0) + 1); }
  const why = new Map(left.map((l) => [`${l.sheet}\u0000${l.cell}`, l.why]));
  return rows.map((r) => {
    const k = keyOf(r), n = inCopy.get(k) || 0;
    if (!n) return T.hsMarkRemoved;
    inCopy.set(k, n - 1);
    const off = r.from === 'link' ? !chosen.cells : r.from === 'formula' ? !chosen.formulas : !chosen.shapes;
    if (off) return T.hsMarkOff;
    const w = r.from === 'formula' ? why.get(`${r.sheet}\u0000${r.cell}`) : null;
    return w ? fmt(T.hsMarkLeft, { why: T[REASON[w]] }) : T.hsMarkLeftOther;
  });
}
const FROM_WORD = () => ({ link: T.hsFromLink, formula: T.hsFromFormula, shape: T.hsFromShape });
const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function listCsv(rows, results) {
  const from = FROM_WORD();
  const head = [T.hsColSheet, T.hsColCell, T.hsColKind, T.hsColType, T.hsColText, T.hsColAddress, T.hsColPlace, T.hsColResult];
  let formulas = 0;
  const lines = [head.map(csvCell).join(',')];
  rows.forEach((r, i) => {
    const cells = [r.sheet, r.cell, from[r.from] || r.from, r.type, r.text, r.address, r.location, results[i]];
    for (const v of cells) if (csvFormula(v)) formulas++;
    lines.push(cells.map(csvCell).join(','));
  });
  return { blob: new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }), formulas };
}

function stepWords(file, p) {
  if (p.what === 'check' || p.what === 'write') return fmt(p.what === 'check' ? T.hsChecking : T.hsWriting, { file, sheet: num(p.sheet), sheets: num(p.sheets), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  if (p.what === 'shapes') return fmt(T.hsShapesStep, { file, part: num(p.part), parts: num(p.parts) });
  if (p.what === 'package') return fmt(T.hsPackage, { file });
  if (p.what === 'verify') return fmt(T.hsVerify, { file });
  return null;
}
const chosen = () => ({
  cells: !!document.getElementById('hs-cells')?.checked,
  formulas: !!document.getElementById('hs-formulas')?.checked,
  shapes: !!document.getElementById('hs-shapes')?.checked,
  look: document.querySelector('input[name="hs-look"]:checked')?.value || 'keep',
});

// After a run, common.js run() brings the results into view with block 'nearest'; on a phone that leaves the status line
// above the screen (360 px: 13 px above, 2026-12-20). The status line goes to the top, the copy's button below it.
const statusInView = () => { const st = document.getElementById('status'); if (st && st.getBoundingClientRect().top < 0) st.scrollIntoView({ block: 'start' }); };
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.file !== files[0]) await choose(files);
  const c = current;
  await c.ready;
  if (c.stopped) throw new UserError(T.hsStopped);
  if (c.error) throw new UserError(c.error);
  const o = chosen();
  if (!o.cells && !o.formulas && !o.shapes) throw new UserError(T.hsNothingChosen);
  const name = c.file.name;
  const ctrl = (removing = new AbortController()), end = begun();
  // (the same ids as the line of reading, which is gone by now: one counted line and one Stop on the page at a time)
  const line = progressLine({ id: 'hs-progress', stopId: 'hs-stop', stopLabel: T.hsStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('hs-view')?.append(line.box);
  line.say(fmt(T.hsRemoving, { file: name }), true);
  let x = null;
  try {
    const r = await jobs.work({ file: c.file, ...o }, { onProgress: (p) => {
      if (p.what === 'done') { x = p.result; return; }
      const t = stepWords(name, p);
      if (t) line.say(t, p.done === 0 || p.done === p.total || p.done === undefined, p.total ? { done: p.done, total: p.total, step: p.sheet } : null);
    } });
    if (r.error) throw new UserError(r.error.code === 'stopped' ? T.hsRemoveStopped : why(name, r.error));
    if (!x || x.error) throw new UserError(why(name, (x && x.error) || { code: 'damaged' }));
  } finally {
    removing = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  if (current !== c) return; // another file was chosen meanwhile
  const output = document.getElementById('output');
  const out = outName(name, leftAll(x.counts));
  output.append(el('p', { class: 'hs-done-line', id: 'hs-done-line' }, doneLine(x, out)));
  if (x.changed.length) {
    const a = addDownload(x.blob, out);
    a.id = 'hs-download';
    a.classList.add('primary'); // the copy is the result: the main button, as the other tools' first download (common.js addDownload)
  }
  output.append(tableOf('hs-dcap', T.hsDoneCap, [T.hsColWhat, T.hsColCount], doneRows(x), 'hs-done'));
  const said = leftLines(x);
  if (said.length) output.append(el('p', { class: 'hint hs-left-head' }, T.hsLeftHead), notesBox('hs-notes', said));
  if (c.rows.length) {
    const list = listCsv(c.rows, marks(c.rows, x.copy.rows, x.left, o));
    const a = addDownload(list.blob, listName(name), T.hsSaveList);
    a.id = 'hs-list';
    if (list.formulas) note(fmt(T.cxFormula, { n: num(list.formulas) }));
  }
  note(T.hsOriginal);
}).then(statusInView));
