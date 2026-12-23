import { T, el, fmt, pickOne, picked, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, explain } from '../common.js';
import { preview, convert, csvSays, CsvError, DELIMITERS, NO_SPLIT } from '../csv-read.js';
import { detect, ENCODINGS, MORE_ENCODINGS } from '../text-encoding.js';
import { begun, pacer, progressLine } from '../heavy.js';

// One CSV, TSV or TXT file. Choosing it reads its first 1 MiB to guess the encoding and the separator and to show
// the first rows as they will be read; Start reads the whole file in slices and writes the chosen kind of copy, with a line
// that counts the MiB read and Stop (src/heavy.js); choosing another file stops it too.
preloadZip(); // fflate, which writes the .xlsx: fetched when idle after load, so the page still works offline later
let zipTries = 0;
const loadFflate = () => importAgain('../../vendor/fflate.mjs', import.meta, zipTries++);

const ENC_KEY = { 'utf-8': 'cxEncUtf8', 'euc-kr': 'cxEncKo', shift_jis: 'cxEncJa', 'utf-16le': 'cxEncU16le', 'utf-16be': 'cxEncU16be', gb18030: 'cxEncZh', big5: 'cxEncTw', 'euc-jp': 'cxEncEucJp', 'windows-1252': 'cxEncWestern', 'windows-1250': 'csEnc1250', 'windows-1251': 'csEnc1251' };
const HOW_KEY = { bom: 'cxHowBom', zeros: 'cxHowZeros', ascii: 'cxHowAscii', 'utf-8': 'cxHowUtf8', guess: 'csHowGuess', unreadable: 'csHowNone' };
const SEP_KEY = { ',': 'cxComma', '\t': 'cxTab', ';': 'cxSemicolon', '|': 'csBar', [NO_SPLIT]: 'csNoSplit' };
const OUT = [['xlsx', 'cxOutXlsx'], ['csv-bom', 'cxOutBom'], ['csv', 'cxOutUtf8']];
const COLS = 30, CELL = 120; // the preview shows up to 30 columns and the first 120 characters of a cell
const num = (n) => Number(n).toLocaleString('en-US');
const encName = (e) => T[ENC_KEY[e]] || e;
const opts = document.getElementById('options');
let current = null; // { file, reading, error, found: detect() result }
let job = null; // the AbortController of the copy being written

// a web page or XML: the tool of this site that reads it, and the name it needs there
function markup(e, f) {
  const xml = e.info.kind === 'xml', takes = (xml ? /\.(xml|rss|atom)$/i : /\.(xls|xml)$/i).test(f.name);
  return { before: fmt({ html: T.csHtml, xml2003: T.csXml2003, xml: T.csXml }[e.info.kind], { file: f.name }), id: xml ? 'xml-to-excel' : 'xls-to-xlsx', name: xml ? T.csXmlTool : T.csXlsTool, after: takes ? '.' : fmt(T.csRename, { ext: xml ? '.xml' : '.xls' }) };
}
function sentence(e, f) {
  if (!(e instanceof CsvError)) return null;
  const v = { file: f.name, ...e.info, limit: e.info.limit != null ? num(e.info.limit) : '', n: e.info.n != null ? num(e.info.n) : '', row: e.info.row != null ? num(e.info.row) : '' };
  if (e.code === 'markup') { const m = markup(e, f); return m.before + ' ' + m.name + m.after; }
  if (e.code === 'cell' && e.info.quote) return fmt(T.cxCellQuote, { ...v, quote: num(e.info.quote) });
  return fmt({ empty: T.errEmpty, zip: T.cxZip, xls: T.cxXls, binary: T.cxBinary, rows: T.cxRows, cols: T.cxCols, cell: T.cxCell, engine: T.cxNoEngine }[e.code] || T.errUnknownFile, v);
}
const settings = () => ({
  encoding: document.getElementById('cx-enc')?.value || 'auto', delimiter: document.getElementById('cx-sep')?.value || 'auto',
  to: picked('cx-out', 'xlsx'), numbers: !!document.getElementById('cx-numbers')?.checked,
});
const kindList = (k) => [k.zero && fmt(T.cxKindZero, { n: num(k.zero) }), k.long && fmt(T.cxKindLong, { n: num(k.long) }), k.exp && fmt(T.csKindExp, { n: num(k.exp) }), k.date && fmt(T.cxKindDate, { n: num(k.date) })].filter(Boolean).join('; ');

// The choices are drawn once per file; a change to them draws only the notes and the preview again, so focus and the
// screen reader's place stay on the control that was changed.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.cxReading, { file: c.file.name }))); return; }
  if (c.markup) { const m = c.markup; opts.replaceChildren(el('p', { class: 'cx-err' }, m.before, ' ', el('a', { href: `/en/${m.id}/` }, m.name), m.after)); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const d = c.found;
  const enc = el('select', { id: 'cx-enc' }, el('option', { value: 'auto' }, fmt(T.cxAuto, { what: encName(d.encoding), how: T[HOW_KEY[d.how]] })), ...[...ENCODINGS, ...MORE_ENCODINGS].map((x) => el('option', { value: x }, encName(x))));
  const sep = el('select', { id: 'cx-sep' }, el('option', { value: 'auto' }, T.cxAutoSep), ...DELIMITERS.map((x) => el('option', { value: x }, T[SEP_KEY[x]])));
  const out = pickOne('cx-out', T.cxOutLabel, OUT.map(([v, k]) => [v, T[k]])); // (round buttons: a select cut its choices on a phone)
  const numbers = el('input', { id: 'cx-numbers', type: 'checkbox' });
  opts.replaceChildren(el('label', { class: 'cx-wrap' }, T.cxEncLabel, ' ', enc), el('label', { class: 'cx-wrap' }, T.cxSepLabel, ' ', sep), out,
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
  if (s.encoding !== 'auto' || ['guess', 'unreadable', 'zeros'].includes(c.found.how)) kids.push(el('p', { class: 'hint' }, T.cxGuessNote));
  if (s.encoding === 'auto' && c.found.doubt) kids.push(el('p', { class: 'hint warn' }, fmt(T.cxShort, { enc: encName(c.found.doubt) })));
  if (s.encoding === 'auto' && c.found.other) kids.push(el('p', { class: 'hint warn' }, fmt(T.csOther, { enc: encName(c.found.other) })));
  if (p.unreadable) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxBad, { n: num(p.unreadable), enc: encName(encoding) })));
  if (p.replacement) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxAlready, { file: c.file.name, n: num(p.replacement) })));
  for (const x of csvSays(T, fmt, p, { whole: p.whole })) kids.push(el('p', { class: x.warn ? 'hint warn' : 'hint' }, x.text));
  const k = kindList(p.kinds);
  if (k) kids.push(el('p', { class: 'hint' }, fmt(T.cxKinds, { list: k })));
  const width = Math.min(COLS, Math.max(1, ...p.rows.map((r) => r.length)));
  const letter = (i) => { let x = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) x = String.fromCharCode(65 + ((i - 1) % 26)) + x; return x; };
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const body = p.rows.map((r, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...Array.from({ length: width }, (_, j) => el('td', {}, cell(r[j] ?? '')))));
  const table = el('table', {},
    el('caption', { id: 'cx-cap' }, fmt(p.more ? T.cxCaptionMore : T.cxCaption, { n: p.rows.length, enc: encName(encoding), sep: T[SEP_KEY[p.delimiter]] })),
    el('thead', {}, el('tr', {}, el('td', {}), ...Array.from({ length: width }, (_, j) => el('th', { scope: 'col' }, letter(j))))), el('tbody', {}, ...body));
  table.style.minWidth = 'min(100%, 36em)'; // (the caption is as wide as the table: over two narrow columns it broke into seven lines)
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'cx-cap', tabindex: '0' }, table));
  const wide = Math.max(0, ...p.rows.map((r) => r.length));
  if (wide > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.cxMoreCols, { n: num(wide - COLS) })));
  document.getElementById('cx-list').replaceChildren(...kids); // textContent only: cells and names are never read as HTML
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^cx-/.test(e.target.id)) list(); });

async function choose(files) {
  const f = files[0];
  if (job && f !== job.file) job.abort();
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    // the preview is made once here for what it refuses (a web page or XML)
    try { c.found = await detect(f); await preview(f, { encoding: c.found.encoding, name: f.name, rows: 1 }); } catch (e) {
      if (e instanceof CsvError && e.code === 'markup') c.markup = markup(e, f);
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
  const ctrl = job = new AbortController(), end = begun(), mib = (b) => (b / 1048576).toFixed(1);
  job.file = f;
  const line = progressLine({ id: 'cx-progress', stopId: 'cx-stop', stopLabel: T.csStop, stopClass: 'btn small', onStop: () => ctrl.abort() });
  const say = ({ i, n, again }) => line.say(fmt(again ? T.csWorkAgain : T.csWork, { file: f.name, done: mib((f.size * i) / n), total: mib(f.size) }), i === 0 || i === n, { done: i, total: n, step: again });
  const pace = pacer(ctrl.signal, say);
  if (f.size > 1 << 20) document.getElementById('output').before(line.box); // (a smaller file is done before the line could be read)
  try {
    say({ i: 0, n: 1, again: false });
    r = await convert(f, { encoding, delimiter, to: s.to, numbers: s.numbers, name: f.name, fflate, onProgress: async (i, n, again) => { if (i === n) say({ i, n, again }); await pace({ i, n, again }); } });
  } catch (e) {
    if (ctrl.signal.aborted) throw new UserError(T.csStopped);
    const t = sentence(e, f); if (t) throw new UserError(t);
    throw explain(e, f, 'csv');
  } finally { end(ctrl.signal.aborted); line.end(); if (job === ctrl) job = null; }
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
  if (r.points.n) note(fmt(r.points.comma ? T.csPointsComma : T.csPointsSemi, { n: num(r.points.n), row: num(r.points.row), comma: num(r.points.comma) }));
  for (const x of csvSays(T, fmt, r, { sepAs: s.to === 'xlsx' ? T.csSepXlsx : T.csSepCsv })) note(x.text);
  if (r.sameBytes) note(fmt(T.cxSame, { file: f.name }));
}));
