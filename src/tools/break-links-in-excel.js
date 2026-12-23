import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine, begun, pacer, clip, StopError } from '../heavy.js';
import { fileStem } from '../safe-out.js';
import { LIMITS, READ } from '../xlsx-break-limits.js'; // (not the engine: it runs in the worker)
import { KIND, DOES, targetText, reportCsv, unseen } from '../xlsx-break-words.js';

// Break Links in Excel. The person picks one .xlsx or .xlsm workbook; a worker (src/xlsx-break-worker.js) reads its
// links with Find External Links in Excel's reader (src/xlsx-links.js) and the page lists them by kind of place, each
// with what the copy will get. Break links sends the file to the worker again: src/xlsx-break.js writes a copy in which
// cell formulas that name another workbook are their saved results, unused names (and, when ticked, validation and
// formatting rules) that name one are gone, and the end of the list of linked files that nothing uses is taken out;
// the copy is read again with the same reader and what is left is listed with the reason and the way to clear it in
// Excel. The file chosen is never changed. Counted progress and Stop are the shared ones (src/heavy.js); every value
// from the file reaches the page as text (textContent through el()), never as HTML.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000, MiB = 1048576;
const SHOW = 200, CELL = 120, NOTES_SHOWN = 3, QUIET = 120000;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, read, rows, plan, uncounted, error, ctrl, stopped, line }
let breaking = null;

const jobs = workerJobs(import.meta.resolve('../xlsx-break-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- a file not read or not changed, in words ----------
// the reader's codes (as Find External Links in Excel says them) and the engine's
const WHY = { empty: 'blEmpty', encrypted: 'blEncrypted', 'zip-encrypted': 'blEncrypted', xls: 'blXls', xlsb: 'blXlsb', ods: 'blOds', xml2003: 'blXml2003', html: 'blHtml', docx: 'blDocx',
  'no-workbook': 'blNoWorkbook', 'not-zip': 'blNotZip', damaged: 'blDamaged', entries: 'blEntries', 'sheet-big': 'blSheetBig', 'part-big': 'blPartBig', sheets: 'blSheets', unpacked: 'blUnpacked',
  unreadable: 'blUnreadable', time: 'blTime', crashed: 'blCrashed', engine: 'blEngine', memory: 'blMemory', zip64: 'blZip64', utf16: 'blUtf16', 'copy-unreadable': 'blCopyUnreadable' };
// a limit of the engine (src/xlsx-break.js LIMITS), said with its value: detail 'bytes:N', 'entries:N', 'part:N',
// 'sheet:N', 'cell:N', 'block:N', 'depth:N', 'tag:N'
function limitWords(file, detail) {
  const [what, value] = String(detail || '').split(':'), n = Number(value);
  if (what === 'bytes') return fmt(T.blTooBig, { file, mb: num(n / MB) });
  if (what === 'entries') return fmt(T.blEntries, { file, limit: num(n) });
  if (what === 'sheet') return fmt(T.blSheetBig, { file, mib: num(n / MiB) });
  if (what === 'cell') return fmt(T.blCellBig, { file, mib: num(n / MiB) });
  if (what === 'block') return fmt(T.blBlockBig, { file, mib: num(n / MiB) });
  if (what === 'depth') return fmt(T.blDepth, { file, limit: num(n) });
  if (what === 'tag') return fmt(T.blTag, { file, kib: num(n / 1024) });
  return fmt(T.blPartBig, { file, mib: num((n || READ.part) / MiB) });
}
function why(file, e) {
  if (e.code === 'too-big') return e.limit ? fmt(T.blTooBig, { file, mb: num(e.limit / MB) }) : limitWords(file, e.detail);
  return fmt(T[WHY[e.code] || 'blDamaged'], { file, mb: num((e.limit || 0) / MB), mib: num((e.limit || 0) / MiB), limit: num(e.limit || 0), minutes: num(QUIET / 60000) });
}

// ---------- reading the links of the file chosen ----------
async function readLinks(c) {
  const rows = [], targets = [];
  const r = await jobs.work({ what: 'list', file: c.file }, { onProgress: (p) => {
    if (current !== c) return;
    if (p.what === 'rows') { for (const x of p.rows) rows.push(x); for (const t of p.targets) targets[t.id] = t; return; }
    if (p.what === 'read') { c.result = p.read; return; }
    if (p.what === 'plan') { c.plan = p.plan; c.uncounted = !p.plan; return; }
    if (c.line && p.what === 'check') { c.line.say(stepWords(c.file.name, p), p.done === p.total); return; }
    if (c.line && p.what === 'part' && p.parts) c.line.say(fmt(T.blReadingPart, { file: c.file.name, part: num(p.part), parts: num(p.parts), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) }), p.done === p.total);
  } });
  const read = c.result;
  // (the list was read and the second reading, which counts the cells, was stopped or failed: the list stays)
  if (r.error && read && !read.error) c.uncounted = true;
  else if (r.error) { if (r.error.code === 'stopped') c.stopped = true; else c.error = why(c.file.name, r.error); return; }
  if (!read || read.error) { c.error = why(c.file.name, (read && read.error) || { code: 'damaged' }); return; }
  c.read = read; c.rows = rows;
}

const cellText = (v) => clip(String(v == null ? '' : v), CELL).text;
function tableOf(id, caption, head, rows, cls = '') {
  return el('div', { class: `cx-table bl-table ${cls}`, role: 'region', 'aria-labelledby': id, tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id }, caption),
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v, i) => el('td', { 'data-h': head[i], ...(cellText(v) === '' ? { class: 'xl-blank' } : {}) }, cellText(v))))))));
}
// sentences, the first NOTES_SHOWN shown and the rest folded under a line that counts them
function notesBox(id, list) {
  const p = (x) => el('p', { class: 'hint' }, x), more = list.slice(NOTES_SHOWN);
  return el('div', { id }, ...list.slice(0, NOTES_SHOWN).map(p),
    ...(more.length ? [el('details', { class: 'bl-more' }, el('summary', {}, fmt(more.length === 1 ? T.blMoreOne : T.blMore, { n: num(more.length) })), ...more.map(p))] : []));
}

// the places by kind, with what the copy gets for each (hyperlinks to files apart: they are not workbook links)
function byKind(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.kind, (m.get(r.kind) || 0) + 1);
  return [...m].sort((a, b) => Object.keys(DOES).indexOf(a[0]) - Object.keys(DOES).indexOf(b[0]));
}
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (!c.reading && c.line) { c.line.end(); c.line = null; }
  if (c.reading) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'bl-progress', stopId: 'bl-stop', stopLabel: T.blStop, stopClass: 'btn small', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.blReading, { file: c.file.name }), true);
    opts.replaceChildren(c.line.box);
    return;
  }
  if (c.stopped) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'bl-error' }, T.blStopped)); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err', id: 'bl-error' }, c.error)); return; }
  const r = c.read, rows = c.rows, kids = [];
  const links = rows.filter((x) => x.kind !== 'hyperlink'), hyper = rows.length - links.length;
  const listedOnly = r.targets.filter((t) => t.listed && !t.uses).length;
  const files = r.targets.filter((t) => t.type !== 'file' && (t.uses || t.listed)).length;
  if (!links.length && !r.counts.over && !listedOnly) {
    kids.push(el('p', { class: 'hint bl-summary', id: 'bl-none' }, fmt(T.blNone, { file: c.file.name })));
    if (hyper) kids.push(el('p', { class: 'hint' }, fmt(T.blHyperOnly, { n: num(hyper) })));
    if (unseen(r).length) kids.push(el('p', { class: 'hint' }, fmt(T.blUnseen, { what: unseen(r).join('; ') })));
    opts.replaceChildren(el('div', { class: 'bl-view', id: 'bl-list', 'aria-live': 'polite' }, ...kids));
    return;
  }
  kids.push(el('p', { class: 'hint bl-summary', id: 'bl-ready' }, fmt(T.blFound, { places: num(links.length + (r.counts.over || 0)), files: num(files) })));
  const kinds = byKind(links);
  if (listedOnly) kinds.push(['listed', listedOnly]);
  kids.push(tableOf('bl-kcap', T.blKindsCap, [T.blColKind, T.blColPlaces, T.blColCopy], kinds.map(([k, n]) => [KIND[k] || k, num(n), k === 'listed' ? T.blListedDoes : DOES[k] || DOES.other]), 'bl-kinds'));
  // what the table does not say: the cells that become values, those that use a name with a link among them (the table has
  // the name, not its cells), and the rules that use one
  const plan = c.plan;
  if (c.uncounted) kids.push(el('p', { class: 'hint bl-plan', id: 'bl-plan-none' }, T.blPlanNone));
  if (plan && plan.cells) kids.push(el('p', { class: 'hint bl-plan', id: 'bl-plan' }, fmt(T.blPlan, { n: num(plan.cells) }) + (plan.viaName ? ' ' + fmt(T.blPlanNames, { n: num(plan.viaName) }) : '')));
  if (plan && (plan.rules.validation || plan.rules.format)) kids.push(el('p', { class: 'hint bl-plan', id: 'bl-plan-rules' }, fmt(T.blPlanRules, { v: num(plan.rules.validation), f: num(plan.rules.format) })));
  // the places themselves, folded
  const head = [T.blColKind, T.blColSheet, T.blColPlace, T.blColTarget, T.blColText];
  const byId = new Map(r.targets.map((t) => [t.id, t]));
  const cap = links.length === 1 ? T.blPlaces1 : fmt(links.length > SHOW ? T.blPlacesSome : T.blPlacesAll, { n: num(Math.min(SHOW, links.length)), total: num(links.length) });
  const det = el('details', { class: 'bl-places', id: 'bl-places' }, el('summary', {}, cap),
    tableOf('bl-pcap', cap, head,
      links.slice(0, SHOW).map((x) => [KIND[x.kind] || x.kind, x.sheet, x.place, byId.has(x.t) ? targetText(byId.get(x.t)) : '', x.text]), 'xl-cards'));
  if (links.length) kids.push(det); // (none when the file only lists linked files)
  const said = [];
  if (r.counts.over) said.push(fmt(T.blOver, { n: num(r.counts.over), limit: num(READ.rows) }));
  if (hyper) said.push(fmt(T.blHyper, { n: num(hyper) }));
  if (r.present && r.present.macros) said.push(T.blMacros);
  // the choices: names on, rules off (taking a rule out takes its drop-down or formatting away)
  const box = (id, label, on) => el('label', { class: 'cx-check' }, el('input', { id, type: 'checkbox', ...(on ? { checked: '' } : {}) }), el('span', {}, label));
  opts.replaceChildren(
    el('div', { class: 'bl-view', id: 'bl-list', 'aria-live': 'polite' }, ...kids, ...(said.length ? [notesBox('bl-said', said)] : [])),
    el('fieldset', { class: 'bl-choices' }, el('legend', {}, T.blChoices),
      box('bl-names', T.blNames, true), box('bl-validation', T.blValidation, false), box('bl-formats', T.blFormats, false)),
    el('p', { class: 'hint bl-warn', id: 'bl-warn' }, T.blWarn));
}

async function choose(files) {
  if (breaking) { breaking.abort(); jobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; draw(); return; }
  const c = { file: files[0], reading: true, ctrl: new AbortController() };
  current = c; draw();
  warm();
  c.ready = (async () => {
    try { await readLinks(c); } catch (e) { c.error = fmt(T.blDamaged, { file: c.file.name }); console.warn(e); }
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,.xlsx,.xlsm,.xls,.xlsb';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.blSkipped, onChange: (files) => choose(files) });

// ---------- breaking ----------
const settings = () => ({
  names: !!document.getElementById('bl-names')?.checked,
  validation: !!document.getElementById('bl-validation')?.checked,
  formats: !!document.getElementById('bl-formats')?.checked,
});
function stepWords(file, p) {
  if (p.what === 'check' || p.what === 'write') return fmt(p.what === 'check' ? T.blChecking : T.blWriting, { file, sheet: num(p.sheet), sheets: num(p.sheets), done: (p.done / MB).toFixed(1), total: (p.total / MB).toFixed(1) });
  if (p.what === 'verify') return p.parts ? fmt(T.blVerifying, { file, part: num(p.part || 0), parts: num(p.parts) }) : fmt(T.blVerifyingStart, { file });
  return null;
}
// what the copy's name says: no links left, or some
const extOf = (name) => (/\.xlsm$/i.test(name) ? '.xlsm' : '.xlsx');
const outName = (name, left) => `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-${left ? 'some-links-left' : 'no-links'}${extOf(name)}`;

// what the report does not hold in full (tests/hostile-seeds/break-links-in-excel.mjs runs these two): cells changed past
// the rows it lists, and formulas or values shortened in it
const overLine = (x) => (x.counts.over ? fmt(T.blOverRows, { n: num(x.counts.over), limit: num(LIMITS.rows) }) : null);
const cutLine = (x) => (x.counts.cut ? fmt(T.blCut, { n: num(x.counts.cut), limit: num(LIMITS.text) }) : null);
// the sentences after Break links: what was not done and why, then the rest
function doneNotes(x, s) {
  const k = x.counts, out = [];
  if (!x.whole) out.push(T.blNotWhole);
  if (x.signed && (x.changed.length || x.removed.length)) out.push(T.blSigned);
  if (k.over) out.push(overLine(x));
  if (k.cut) out.push(cutLine(x));
  if (k.noValue) out.push(fmt(T.blNoValue, { n: num(k.noValue) }));
  if (k.sharedLeft) out.push(fmt(T.blSharedLeft, { n: num(k.sharedLeft) }));
  if (k.metadata) out.push(fmt(T.blMetadata, { n: num(k.metadata) }));
  if (k.dataTable) out.push(fmt(T.blDataTable, { n: num(k.dataTable) }));
  if (k.oddType) out.push(fmt(T.blOddType, { n: num(k.oddType) }));
  if (k.namesUsed) out.push(fmt(T.blNamesUsed, { n: num(k.namesUsed) }));
  if (k.namesMacros) out.push(fmt(T.blNamesMacros, { n: num(k.namesMacros) }));
  if (k.namesUnsure) out.push(fmt(T.blNamesUnsure, { n: num(k.namesUnsure) }));
  if (k.namesBuiltin) out.push(fmt(T.blNamesBuiltin, { n: num(k.namesBuiltin) }));
  if (k.namesOff) out.push(fmt(T.blNamesOff, { n: num(k.namesOff) }));
  if (k.validationLeft) out.push(fmt(T.blRulesOff, { n: num(k.validationLeft), what: T.blWhatValidation }));
  if (k.formatsLeft) out.push(fmt(T.blRulesOff, { n: num(k.formatsLeft), what: T.blWhatFormat }));
  const by = x.listedBy || {}, other = (x.leftBy.listed || 0) - (by.before || 0) - (by.named || 0);
  if (by.before) out.push(fmt(T.blListedLeft, { n: num(by.before) }));
  if (by.named) out.push(fmt(T.blListedNamed, { n: num(by.named), parts: [...new Set(x.named.map((m) => m.part))].slice(0, 5).join(', ') }));
  if (other > 0) out.push(fmt(T.blListedKept, { n: num(other) }));
  if (k.indirect && k.namesRemoved) out.push(fmt(T.blIndirect, { n: num(k.indirect) }));
  if (x.hyperlinks) out.push(fmt(T.blHyper, { n: num(x.hyperlinks) }));
  if (k.frozenText) out.push(fmt(T.blFrozenText, { n: num(k.frozenText) }));
  if (k.frozenErrors) out.push(fmt(T.blFrozenErrors, { n: num(k.frozenErrors) }));
  if (k.calcChain) out.push(T.blCalcChain);
  if (x.macros) out.push(T.blMacrosKept);
  return out;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  if (!current || current.stopped || current.file !== files[0]) await choose(files);
  const c = current;
  await c.ready;
  if (c.stopped) throw new UserError(T.blStopped);
  if (c.error) throw new UserError(c.error);
  if (!c.rows.some((x) => x.kind !== 'hyperlink') && !c.read.counts.over && !c.read.targets.some((t) => t.listed)) throw new UserError(fmt(T.blNone, { file: c.file.name }));
  const s = settings(), name = c.file.name;
  const ctrl = (breaking = new AbortController()), end = begun();
  const line = progressLine({ id: 'bl-break-progress', stopId: 'bl-break-stop', stopLabel: T.blStop, stopClass: 'btn small', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('bl-list')?.append(line.box);
  line.say(fmt(T.blChecking, { file: name, sheet: '1', sheets: '1', done: '0.0', total: '0.0' }), true);
  const lists = { frozen: [], leftRows: [] };
  let x = null;
  try {
    const r = await jobs.work({ what: 'break', file: c.file, options: s }, { onProgress: (p) => {
      if (p.what === 'rows') { const l = lists[p.key]; if (l) for (const row of p.rows) l.push(row); return; }
      if (p.what === 'done') { x = p.result; return; }
      const t = stepWords(name, p);
      if (t) line.say(t, p.done === 0 || p.done === p.total);
    } });
    if (r.error) throw new UserError(r.error.code === 'stopped' ? T.blBreakStopped : why(name, r.error));
    if (!x || x.error) throw new UserError(why(name, (x && x.error) || { code: 'damaged' }));
  } finally {
    breaking = null;
    end(ctrl.signal.aborted);
    line.end();
  }
  Object.assign(x, lists);
  const output = document.getElementById('output'), k = x.counts;
  // first the line that answers «did it work»: the links left in the copy, then the link, then what was done
  // (the count holds the unused entries of the list that stay because a used one comes after them: said when there are)
  output.append(el('p', { class: x.leftCount ? 'bl-left-line cx-err' : 'bl-left-line bl-ok', id: 'bl-left-line' }, x.leftCount ? fmt(T.blLeftSome, { n: num(x.leftCount) }) + (x.leftBy.listed ? ' ' + fmt(T.blLeftCounts, { n: num(x.leftBy.listed) }) : '') : T.blLeftNone));
  if (x.unseen.length) output.append(el('p', { class: 'hint', id: 'bl-unseen' }, fmt(T.blUnseen, { what: x.unseen.join('; ') })));
  const out = outName(name, x.leftCount > 0);
  const a = addDownload(x.blob, out);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(T.blDone, { out, broken: num(x.broken), left: num(x.leftCount) })));
  // the report, made when asked (from the lists the page holds)
  const rep = el('button', { type: 'button', class: 'btn', id: 'bl-report' }, T.blReport);
  const repLine = el('p', { class: 'hint', id: 'bl-report-line' });
  rep.addEventListener('click', async () => {
    rep.disabled = true;
    try {
      const made = await reportCsv(x, { pace: pacer(null, null) });
      const repName = `${fileStem(name, { ext: /\.(xlsx|xlsm|xltx|xltm)$/i, fallback: 'workbook' })}-break-links-report.csv`;
      const link = addDownload(made.blob, repName);
      repLine.textContent = fmt(T.blReportDone, { out: repName, n: num(made.rows) });
      link.click();
      rep.remove();
    } catch (e) { if (!(e instanceof StopError)) console.warn(e); rep.disabled = false; }
  });
  output.append(el('div', { class: 'bl-report' }, rep, repLine));
  const done = [];
  if (k.frozen) done.push([T.blDidFrozen, num(k.frozen)]);
  if (k.sharedGroups) done.push([T.blDidShared, num(k.sharedGroups)]);
  if (k.arrays) done.push([T.blDidArrays, num(k.arrays)]);
  if (k.viaName) done.push([T.blDidViaName, num(k.viaName)]);
  if (k.namesRemoved) done.push([T.blDidNames, num(k.namesRemoved)]);
  if (k.validationRemoved) done.push([T.blDidValidation, num(k.validationRemoved)]);
  if (k.formatsRemoved) done.push([T.blDidFormats, num(k.formatsRemoved)]);
  if (k.linksRemoved) done.push([T.blDidList, fmt(T.blOfList, { n: num(k.linksRemoved), all: num(k.linksListed) })]);
  done.push([T.blDidParts, fmt(T.blParts, { changed: num(x.changed.length), removed: num(x.removed.length), copied: num(x.copied) })]);
  output.append(tableOf('bl-dcap', T.blDoneCap, [T.blColWhat, T.blColCount], done, 'bl-done'));
  if (x.leftRows.length) {
    const cap = fmt(x.leftRows.length > SHOW ? T.blLeftCapSome : T.blLeftCap, { n: num(Math.min(SHOW, x.leftRows.length)), total: num(x.leftRows.length) });
    output.append(tableOf('bl-lcap', cap, [T.blColKind, T.blColSheet, T.blColPlace, T.blColTarget, T.blColWhy, T.blColExcel],
      x.leftRows.slice(0, SHOW).map((l) => [KIND[l.kind] || l.kind, l.sheet, l.place, l.target, l.why, l.excel]), 'bl-left xl-cards'));
    if (x.leftRows.length > SHOW) output.append(el('p', { class: 'hint' }, fmt(T.blLeftMore, { n: num(x.leftRows.length - SHOW) })));
  }
  const said = doneNotes(x, s);
  if (said.length) output.append(notesBox('bl-notes', said));
  note(T.blOriginal);
}));
