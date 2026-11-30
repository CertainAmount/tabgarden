import { T, el, fmt, filePicker, run, addDownload, baseName, progress, preloadZip, importAgain, UserError, explain } from '../common.js';
import { detect, preview, convert, CsvError, ENCODINGS, MORE_ENCODINGS, DELIMITERS } from '../csv-excel.js';

// One CSV, TSV or TXT file. Choosing it reads its first 1 MiB to guess the encoding and the separator and to show
// the first rows as they will be read; Start reads the whole file in slices and writes the chosen kind of copy.
preloadZip(); // fflate, which writes the .xlsx: fetched when idle after load, so the page still works offline later
let zipTries = 0;
const loadFflate = () => importAgain('../../vendor/fflate.mjs', import.meta, zipTries++);

const ENC_KEY = { 'utf-8': 'cxEncUtf8', 'euc-kr': 'cxEncKo', shift_jis: 'cxEncJa', 'utf-16le': 'cxEncU16le', 'utf-16be': 'cxEncU16be', gb18030: 'cxEncZh', big5: 'cxEncTw', 'euc-jp': 'cxEncEucJp', 'windows-1252': 'cxEncWestern' };
const HOW_KEY = { bom: 'cxHowBom', zeros: 'cxHowZeros', ascii: 'cxHowAscii', 'utf-8': 'cxHowUtf8', only: 'cxHowOnly', guess: 'cxHowGuess', unreadable: 'cxHowNone' };
const SEP_KEY = { ',': 'cxComma', '\t': 'cxTab', ';': 'cxSemicolon' };
const OUT = [['xlsx', 'cxOutXlsx'], ['csv-bom', 'cxOutBom'], ['csv', 'cxOutUtf8']];
const COLS = 30, CELL = 120; // the preview shows up to 30 columns and the first 120 characters of a cell
const num = (n) => Number(n).toLocaleString('en-US');
const encName = (e) => T[ENC_KEY[e]] || e;
const opts = document.getElementById('options');
let current = null; // { file, reading, error, found: detect() result }

function sentence(e, f) {
  if (!(e instanceof CsvError)) return null;
  const v = { file: f.name, ...e.info, limit: e.info.limit != null ? num(e.info.limit) : '', n: e.info.n != null ? num(e.info.n) : '', row: e.info.row != null ? num(e.info.row) : '' };
  if (e.code === 'cell' && e.info.quote) return fmt(T.cxCellQuote, { ...v, quote: num(e.info.quote) });
  return fmt({ empty: T.errEmpty, zip: T.cxZip, xls: T.cxXls, binary: T.cxBinary, rows: T.cxRows, cols: T.cxCols, cell: T.cxCell, engine: T.cxNoEngine }[e.code] || T.errUnknownFile, v);
}
const settings = () => ({
  encoding: document.getElementById('cx-enc')?.value || 'auto', delimiter: document.getElementById('cx-sep')?.value || 'auto',
  to: document.getElementById('cx-out')?.value || 'xlsx', numbers: !!document.getElementById('cx-numbers')?.checked,
});
const kindList = (k) => [k.zero && fmt(T.cxKindZero, { n: num(k.zero) }), k.long && fmt(T.cxKindLong, { n: num(k.long) }), k.date && fmt(T.cxKindDate, { n: num(k.date) })].filter(Boolean).join('; ');

// The choices are drawn once per file; a change to them draws only the notes and the preview again, so focus and the
// screen reader's place stay on the control that was changed.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.cxReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const d = c.found;
  const enc = el('select', { id: 'cx-enc' }, el('option', { value: 'auto' }, fmt(T.cxAuto, { what: encName(d.encoding), how: T[HOW_KEY[d.how]] })), ...[...ENCODINGS, ...MORE_ENCODINGS].map((x) => el('option', { value: x }, encName(x))));
  const sep = el('select', { id: 'cx-sep' }, el('option', { value: 'auto' }, T.cxAutoSep), ...DELIMITERS.map((x) => el('option', { value: x }, T[SEP_KEY[x]])));
  const out = el('select', { id: 'cx-out' }, ...OUT.map(([v, k]) => el('option', { value: v }, T[k])));
  const numbers = el('input', { id: 'cx-numbers', type: 'checkbox' });
  opts.replaceChildren(el('label', { class: 'cx-wrap' }, T.cxEncLabel, ' ', enc), el('label', { class: 'cx-wrap' }, T.cxSepLabel, ' ', sep), el('label', { class: 'cx-wrap' }, T.cxOutLabel, ' ', out),
    el('label', { class: 'cx-check', id: 'cx-numbers-label' }, numbers, el('span', {}, T.cxNumbers)), el('div', { class: 'cx-list', id: 'cx-list', 'aria-live': 'polite' }));
  list();
}
let shown = 0;
async function list() {
  const c = current, s = settings(), n = ++shown;
  document.getElementById('cx-numbers').disabled = s.to !== 'xlsx';
  const encoding = s.encoding === 'auto' ? c.found.encoding : s.encoding;
  let p;
  try { p = await preview(c.file, { encoding, delimiter: s.delimiter, name: c.file.name }); } catch (e) { p = null; console.warn(e); }
  if (n !== shown || current !== c) return; // a newer choice is being drawn
  const kids = [];
  if (!p) { document.getElementById('cx-list').replaceChildren(el('p', { class: 'cx-err' }, fmt(T.errUnknownFile, { file: c.file.name }))); return; }
  // the automatic separator says what it found, in the choice itself
  const sepAuto = document.querySelector('#cx-sep option[value=auto]');
  sepAuto.textContent = fmt(T.cxAutoSepIs, { sep: T[SEP_KEY[p.delimiter]] });
  if (s.encoding !== 'auto' || ['guess', 'only', 'unreadable', 'zeros'].includes(c.found.how)) kids.push(el('p', { class: 'hint' }, T.cxGuessNote));
  if (s.encoding === 'auto' && c.found.doubt) kids.push(el('p', { class: 'hint warn' }, fmt(T.cxShort, { enc: encName(c.found.doubt) })));
  if (p.unreadable) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxBad, { n: num(p.unreadable), enc: encName(encoding) })));
  if (p.replacement) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxAlready, { file: c.file.name, n: num(p.replacement) })));
  const k = kindList(p.kinds);
  if (k) kids.push(el('p', { class: 'hint' }, fmt(T.cxKinds, { list: k })));
  const width = Math.min(COLS, Math.max(1, ...p.rows.map((r) => r.length)));
  const letter = (i) => { let x = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) x = String.fromCharCode(65 + ((i - 1) % 26)) + x; return x; };
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const body = p.rows.map((r, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...Array.from({ length: width }, (_, j) => el('td', {}, cell(r[j] ?? '')))));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'cx-cap', tabindex: '0' }, el('table', {},
    el('caption', { id: 'cx-cap' }, fmt(p.more ? T.cxCaptionMore : T.cxCaption, { n: p.rows.length, enc: encName(encoding), sep: T[SEP_KEY[p.delimiter]] })),
    el('thead', {}, el('tr', {}, el('td', {}), ...Array.from({ length: width }, (_, j) => el('th', { scope: 'col' }, letter(j))))), el('tbody', {}, ...body))));
  const wide = Math.max(0, ...p.rows.map((r) => r.length));
  if (wide > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.cxMoreCols, { n: num(wide - COLS) })));
  document.getElementById('cx-list').replaceChildren(...kids); // textContent only: cells and names are never read as HTML
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^cx-/.test(e.target.id)) list(); });

async function choose(files) {
  const f = files[0];
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    try { c.found = await detect(f); } catch (e) {
      c.error = sentence(e, f) || explain(e, f, 'csv').message;
      if (!(e instanceof CsvError)) console.warn(e);
    }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/csv,text/plain,text/tab-separated-values,application/vnd.ms-excel,application/csv,text/x-csv,.csv,.tsv,.txt', multiple: false, reorder: false, skipped: T.cxSkipped, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings();
  const encoding = s.encoding === 'auto' ? c.found.encoding : s.encoding;
  const delimiter = s.delimiter === 'auto' ? (await preview(f, { encoding, name: f.name })).delimiter : s.delimiter;
  let fflate = null;
  if (s.to === 'xlsx') { try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); } }
  let r;
  try { r = await convert(f, { encoding, delimiter, to: s.to, numbers: s.numbers, name: f.name, fflate, onProgress: (i, n) => progress(i, n) }); } catch (e) {
    const t = sentence(e, f); if (t) throw new UserError(t);
    throw explain(e, f, 'csv');
  }
  const ext = (/\.(csv|tsv|txt)$/i.exec(f.name) || [, 'csv'])[1].toLowerCase();
  const name = s.to === 'xlsx' ? `${baseName(f.name)}.xlsx` : `${baseName(f.name)}-utf8${s.to === 'csv-bom' ? '-bom' : ''}.${ext}`;
  const a = addDownload(r.blob, name);
  const tail = s.to === 'xlsx' ? (s.numbers ? fmt(T.cxDoneNumbers, { n: num(r.numbers) }) : T.cxDoneText) : s.to === 'csv-bom' ? T.cxDoneBom : T.cxDoneUtf8;
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(T.cxDone, { file: f.name, out: name, rows: num(r.rows), cols: num(r.cols), enc: encName(encoding) }) + ' ' + tail));
  const k = kindList(r.kinds);
  if (k) note(fmt(s.to === 'xlsx' ? T.cxDoneKinds : T.cxCsvKinds, { list: k }));
  if (s.to !== 'xlsx' && r.kinds.formula) note(fmt(T.cxFormula, { n: num(r.kinds.formula) }));
  if (r.unreadable) note(fmt(T.cxLossy, { n: num(r.unreadable), enc: encName(encoding) }));
  if (r.replacement) note(fmt(T.cxAlready, { file: f.name, n: num(r.replacement) }));
  if (r.unclosed) note(fmt(T.cxUnclosed, { row: num(r.unclosed) }));
  if (r.sameBytes) note(fmt(T.cxSame, { file: f.name }));
}));
