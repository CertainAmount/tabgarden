import { T, el, fmt, filePicker, run, addDownload, baseName, afterLoad, UserError } from '../common.js';

// AT Protocol CAR to CSV. The person picks the .car file an account export gives; a worker (src/car-worker.js, with
// src/car-read.js and src/car-sheet.js) reads it, and the page shows what it found, the notes, and the first rows of
// the kind picked under Show. Start asks the worker for the copy: an .xlsx, a ZIP of CSV files, one CSV, or a
// readable HTML archive. Every value from the file reaches this page through el() as text, never as HTML, and no
// address becomes a link here.
const num = (n) => Number(n).toLocaleString('en-US');
const ROWS = 50, COLS = 30, CELL = 120;
const QUIET = 300000; // a job that has not answered after this long is stopped (ms)
const opts = document.getElementById('options');
const here = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null; // { file, reading, error, summary, sentences }

// ---------- the worker ----------
let worker = null, seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../car-worker.js'), { type: 'module' });
  w.onmessage = (e) => { const d = e.data || {}; const p = waiting.get(d.id); if (p) { waiting.delete(d.id); clearTimeout(p.timer); p.done(d); } };
  w.onerror = (e) => { e.preventDefault(); for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ id, error: { code: 'engine' } }); } drop(w); };
  return (worker = w);
}
function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
function work(job) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) { drop(w); done({ id, error: { code: 'time' } }); } }, QUIET);
    waiting.set(id, { done, timer });
    w.postMessage({ id, job });
  });
}
// the worker and its imports (the ZIP library among them) are fetched when the page is idle, so the page still
// works after the connection drops; when the browser asks to save data, when a file is chosen
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; getWorker(); } };
if (!saveData) afterLoad(warm);

function refusal(name, e) {
  const k = { empty: 'acEmpty', 'too-large': 'acBig', 'header-large': 'acHeaderBig', 'not-car': 'acNotCar', 'car-v2': 'acCarV2', 'car-version': 'acCarVersion', json: 'acJson', zip: 'acZip', 'no-root': 'acNoRoot', 'no-commit': 'acNoCommit', 'commit-damaged': 'acCommitDamaged', 'commit-unreadable': 'acNotRepo', 'not-repo': 'acNotRepo', 'too-many-records': 'acTooMany', memory: 'acMemory', time: 'acTime', rows: 'acRows' }[e.code] || 'acInternal';
  return fmt(T[k], { file: name, mib: num(1024), version: e.version || '', sheet: e.sheet || '', rows: num(e.rows || 0), limit: num(1048576) });
}
const settings = () => ({
  out: document.getElementById('ac-out')?.value || 'xlsx',
  zone: document.getElementById('ac-zone')?.value || 'local',
  kind: document.getElementById('ac-kind')?.value || '',
});
const zoneName = () => here || 'UTC';
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// what the worker found, in sentences (the same on the page, in the About sheet and at the top of the archive)
function sentences(s, zone) {
  const out = [], c = s.counts, nt = s.notes;
  out.push(s.info.signed ? T.acNotVerified : T.acNoSig);
  if (s.info.roots > 1) out.push(fmt(T.acRoots, { n: num(s.info.roots) }));
  if (nt.checked) out.push(fmt(T.acHashed, { n: num(nt.checked) }));
  if (nt.unchecked) out.push(fmt(T.acUnchecked, { n: num(nt.unchecked) }));
  if (s.info.version !== 3 && s.info.version !== 2) out.push(fmt(T.acVersion, { v: s.info.version === null ? '?' : String(s.info.version) }));
  if (c.blobs) out.push(fmt(T.acBlobs, { n: num(c.blobs) }));
  if (s.car.truncated) out.push(T.acTruncated);
  if (s.car.badSection) out.push(T.acBadSection);
  if (nt.missingNodes) out.push(fmt(T.acMissingNodes, { n: num(nt.missingNodes) }));
  if (nt.damaged) out.push(fmt(T.acDamagedNodes, { n: num(nt.damaged) }));
  if (nt.badNodes) out.push(fmt(T.acBadNodes, { n: num(nt.badNodes) }));
  if (nt.largeNodes) out.push(fmt(T.acLargeNodes, { n: num(nt.largeNodes) }));
  if (nt.badEntries) out.push(fmt(T.acBadEntries, { n: num(nt.badEntries) }));
  if (nt.badKeys) out.push(fmt(T.acBadKeys, { n: num(nt.badKeys) }));
  if (nt.cut) out.push(fmt(T.acCut, { n: num(nt.cut) }));
  if (nt.deep) out.push(fmt(T.acDeep, { n: num(nt.deep) }));
  if (nt.order) out.push(fmt(T.acOrder, { n: num(nt.order) }));
  if (nt.dupKeys) out.push(fmt(T.acDupKeys, { n: num(nt.dupKeys) }));
  if (c.missing) out.push(fmt(T.acMissing, { n: num(c.missing) }));
  if (c.damaged) out.push(fmt(T.acDamaged, { n: num(c.damaged) }));
  if (c.unreadable - c.large - c.deep) out.push(fmt(T.acUnreadable, { n: num(c.unreadable - c.large - c.deep) }));
  if (c.large) out.push(fmt(T.acLarge, { n: num(c.large) }));
  if (c.deep) out.push(fmt(T.acDeepRecords, { n: num(c.deep) }));
  if (c.typeDiffers) out.push(fmt(T.acTypeDiffers, { n: num(c.typeDiffers) }));
  if (s.left.blocks) out.push(fmt(T.acLeft, { n: num(s.left.blocks), r: num(s.left.recordLike) }));
  if (s.car.duplicates) out.push(fmt(T.acDuplicates, { n: num(s.car.duplicates) }));
  if (c.badTimes) out.push(fmt(T.acBadTimes, { n: num(c.badTimes), zone: zone === 'UTC' ? 'UTC' : zoneName() }));
  if (c.noTime) out.push(fmt(T.acNoTime, { n: num(c.noTime) }));
  if (c.badFacets) out.push(fmt(T.acBadFacets, { n: num(c.badFacets) }));
  if (s.stats.badUtf8) out.push(fmt(T.acBadUtf8, { n: num(s.stats.badUtf8) }));
  if (s.stats.floats) out.push(fmt(s.stats.nonFinite ? T.acFloatsNaN : T.acFloats, { n: num(s.stats.floats), bad: num(s.stats.nonFinite) }));
  const other = s.kinds.find((k) => k.id === 'other');
  if (other.count && s.collections.length) out.push(fmt(s.collectionCount > s.collections.length ? T.acOtherMore : T.acOther, { list: s.collections.join(', '), more: num(s.collectionCount - s.collections.length) }));
  return out;
}
function summaryLine(c) {
  const s = c.summary, kinds = s.kinds.filter((k) => k.count);
  const list = kinds.map((k) => `${k.name} ${num(k.count)}${k.id === 'posts' && s.counts.replies ? ' ' + fmt(T.acReplies, { n: num(s.counts.replies) }) : ''}`).join(', ');
  return fmt(s.records ? T.acSummary : T.acSummaryNone, { file: c.file.name, did: s.info.did || '?', rev: s.info.rev || '?', records: plural(s.records, T.acRecordOne, T.acRecords), kinds: list });
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.acReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const kinds = c.summary.kinds.filter((k) => k.count);
  const out = el('select', { id: 'ac-out', 'aria-describedby': 'ac-out-hint' }, el('option', { value: 'xlsx' }, T.acOutXlsx), el('option', { value: 'zip' }, T.acOutZip), el('option', { value: 'csv' }, T.acOutCsv), el('option', { value: 'html' }, T.acOutHtml));
  const zone = el('select', { id: 'ac-zone' }, el('option', { value: 'local' }, here ? fmt(T.acZoneHere, { tz: here }) : T.acZoneDevice), el('option', { value: 'UTC' }, T.acZoneUtc));
  const kids = [el('p', { class: 'hint', id: 'ac-summary' }, summaryLine(c)), el('label', { class: 'cx-wrap' }, T.acOutLabel, ' ', out), el('label', { class: 'cx-wrap' }, T.acZoneLabel, ' ', zone)];
  if (kinds.length) kids.push(el('label', { class: 'cx-wrap' }, T.acShow, ' ', el('select', { id: 'ac-kind' }, ...kinds.map((k) => el('option', { value: k.id }, fmt(T.acKindOpt, { name: k.name, n: num(k.count) }))))));
  kids.push(el('p', { class: 'hint', id: 'ac-out-hint' }, T.acOutXlsxHint));
  kids.push(el('div', { class: 'cx-list', id: 'ac-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  list();
}
async function list() {
  const c = current, s = settings(), box = document.getElementById('ac-list');
  const kids = sentences(c.summary, s.zone).map((x) => el('p', { class: 'hint' }, x));
  if (!s.kind) { kids.push(el('p', { class: 'cx-err' }, fmt(T.acNothing, { file: c.file.name }))); box.replaceChildren(...kids); return; }
  const ask = ++c.asked;
  const r = await work({ type: 'rows', kind: s.kind, count: ROWS, zone: s.zone, zoneName: zoneName() });
  if (current !== c || ask !== c.asked) return;
  if (r.error) { kids.push(el('p', { class: 'cx-err' }, refusal(c.file.name, r.error))); box.replaceChildren(...kids); return; }
  const name = c.summary.kinds.find((k) => k.id === s.kind).name;
  const width = Math.min(COLS, r.header.length), cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'ac-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'ac-cap' }, fmt(r.total > ROWS ? T.acCaptionMore : T.acCaption, { n: num(Math.min(ROWS, r.total)), total: num(r.total), kind: name })),
    el('thead', {}, el('tr', {}, el('td', {}), ...r.header.slice(0, width).map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...r.rows.map((row, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...row.slice(0, width).map((v) => el('td', {}, cell(v)))))))));
  if (r.header.length > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.acMoreCols, { n: num(r.header.length - COLS) })));
  const wide = el('p', { class: 'hint', id: 'ac-wide', hidden: '' }, T.acWide);
  kids.push(wide);
  box.replaceChildren(...kids);
  // a table wider than its box scrolls sideways inside it: say so (on a phone that is every kind)
  const t = box.querySelector('.cx-table');
  if (t && t.scrollWidth > t.clientWidth + 1) wide.hidden = false;
}
const OUT_HINT = { xlsx: 'acOutXlsxHint', zip: 'acOutZipHint', csv: 'acOutCsvHint', html: 'acOutHtmlHint' };
opts.addEventListener('change', (e) => {
  if (e.target.id === 'ac-out') { const h = document.getElementById('ac-out-hint'); if (h) h.textContent = T[OUT_HINT[e.target.value]]; }
  if (current && current.summary && /^ac-(zone|kind)$/.test(e.target.id)) list();
});

function choose(files) {
  if (!files.length) { current = null; draw(); return null; }
  warm();
  const c = { file: files[0], reading: true, asked: 0 };
  current = c; draw();
  c.ready = (async () => {
    const r = await work({ type: 'open', file: c.file });
    if (r.error) c.error = refusal(c.file.name, r.error);
    else c.summary = r.summary;
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/vnd.ipld.car,.car', multiple: false, reorder: false, skipped: T.acSkippedType, onChange: (files) => { setTimeout(() => choose(files)); } });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFile);
  if (!current || current.file !== files[0]) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), stem = baseName(c.file.name);
  if (!c.summary.records || (s.out === 'csv' && !s.kind)) throw new UserError(fmt(T.acNothing, { file: c.file.name }));
  const notes = sentences(c.summary, s.zone), info = c.summary.info;
  const about = [['File', c.file.name], ['Account', info.did], ['Revision', info.rev], ['Commit', info.commit], ['Times', s.zone === 'UTC' ? 'UTC' : zoneName()], ...c.summary.kinds.filter((k) => k.count).map((k) => [k.name, num(k.count)]), ...notes.map((x) => ['Note', x])];
  const r = await work({ type: 'save', format: s.out, kind: s.kind, zone: s.zone, zoneName: zoneName(), stem, fileName: c.file.name, about, notes });
  if (r.error) throw new UserError(refusal(c.file.name, r.error));
  const a = addDownload(r.blob, r.name);
  const posts = c.summary.kinds.find((k) => k.id === 'posts').count;
  const kindName = s.kind ? c.summary.kinds.find((k) => k.id === s.kind).name : '';
  const line = { xlsx: T.acDoneXlsx, zip: T.acDoneZip, csv: T.acDoneCsv, html: T.acDoneHtml }[s.out];
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(line, { out: r.name, rows: num(r.rows), sheets: num(r.sheets), kind: kindName, posts: num(posts) })));
  if (r.formulas) note(fmt(T.acFormula, { n: num(r.formulas) }));
  if (r.long) note(fmt(T.acLong, { n: num(r.long) }));
  if (c.summary.counts.blobs) note(fmt(T.acBlobs, { n: num(c.summary.counts.blobs) }));
}));
