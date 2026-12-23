import { T, el, fmt, pickOne, picked, filePicker, run, addDownload, zipAndDownload, baseName, progress, preloadZip, importAgain, UserError, explain } from '../common.js';
import { preview, csvSays, CsvError, DELIMITERS, NO_SPLIT, LIMITS } from '../csv-read.js';
import { detect, ENCODINGS, MORE_ENCODINGS } from '../text-encoding.js';
import { split, plan, maxPart, MAX_PARTS } from '../csv-split.js';

// One CSV, TSV or TXT file. Choosing it reads its first 1 MiB to guess the encoding and the separator (Fix CSV for
// Excel's engine), then reads it to the end once to count its rows and show where the parts fall. Start reads it again
// and writes the parts; with more than one, a ZIP of all of them too.
preloadZip(); // fflate: the ZIP of the parts and the .xlsx writer, fetched when idle after load, so it works offline later
let zipTries = 0;
const loadFflate = () => importAgain('../../vendor/fflate.mjs', import.meta, zipTries++);

const ENC_KEY = { 'utf-8': 'cxEncUtf8', 'euc-kr': 'cxEncKo', shift_jis: 'cxEncJa', 'utf-16le': 'cxEncU16le', 'utf-16be': 'cxEncU16be', gb18030: 'cxEncZh', big5: 'cxEncTw', 'euc-jp': 'cxEncEucJp', 'windows-1252': 'cxEncWestern', 'windows-1250': 'csEnc1250', 'windows-1251': 'csEnc1251' };
const HOW_KEY = { bom: 'cxHowBom', zeros: 'cxHowZeros', ascii: 'cxHowAscii', 'utf-8': 'cxHowUtf8', guess: 'csHowGuess', unreadable: 'csHowNone' };
const SEP_KEY = { ',': 'cxComma', '\t': 'cxTab', ';': 'cxSemicolon', '|': 'csBar', [NO_SPLIT]: 'csNoSplit' };
const SHOWN = 12; // parts listed in the table; the rest are counted below it
const num = (n) => Number(n).toLocaleString('en-US');
const encName = (e) => T[ENC_KEY[e]] || e;
const lang = document.documentElement.lang || 'en';
const opts = document.getElementById('options');
let current = null; // { file, reading, error, found: detect() result, counted: { key, records } | null }

function sentence(e, f) {
  if (!(e instanceof CsvError)) return null;
  const v = { file: f.name, ...e.info, limit: e.info.limit != null ? num(e.info.limit) : '', n: e.info.n != null ? num(e.info.n) : '', row: e.info.row != null ? num(e.info.row) : '' };
  if (e.code === 'cell' && e.info.quote) return fmt(T.cxCellQuote, { ...v, quote: num(e.info.quote) });
  if (e.code === 'unclosed') return fmt(T.cxUnclosed, v) + ' ' + T.scNothing;
  return fmt({ empty: T.errEmpty, zip: T.cxZip, xls: T.cxXls, binary: T.cxBinary, cols: T.cxCols, cell: T.cxCell, engine: T.cxNoEngine, markup: T.csMarkup, size: T.scBadSize, parts: T.scTooMany, head: T.scHead }[e.code] || T.errUnknownFile, v);
}
const header = () => document.getElementById('sc-header')?.checked !== false;
// the number typed in the box, or null when it is not a whole number in range
function perPart() {
  const s = (document.getElementById('sc-per')?.value ?? '').trim().replace(/,/g, '');
  const v = /^\d{1,9}$/.test(s) ? Number(s) : NaN;
  return v >= 1 && v <= maxPart(header()) ? v : null;
}
const settings = () => ({ encoding: document.getElementById('cx-enc')?.value || 'auto', delimiter: document.getElementById('cx-sep')?.value || 'auto', to: picked('sc-out', 'csv') });
async function resolved(c) {
  const s = settings();
  const encoding = s.encoding === 'auto' ? c.found.encoding : s.encoding;
  const delimiter = s.delimiter === 'auto' ? (await preview(c.file, { encoding, name: c.file.name })).delimiter : s.delimiter;
  return { ...s, encoding, delimiter };
}
const extOf = (name) => (/\.(csv|tsv|txt)$/i.exec(name) || [, 'csv'])[1].toLowerCase();
const partName = (f, i, n, to) => { const w = Math.max(2, String(n).length), p = (k) => String(k).padStart(w, '0'); return `${baseName(f.name)}-part-${p(i)}-of-${p(n)}.${to === 'xlsx' ? 'xlsx' : extOf(f.name)}`; };

// The choices are drawn once per file; a change to them draws only the list below them again.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.cxReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const d = c.found;
  const enc = el('select', { id: 'cx-enc' }, el('option', { value: 'auto' }, fmt(T.cxAuto, { what: encName(d.encoding), how: T[HOW_KEY[d.how]] })), ...[...ENCODINGS, ...MORE_ENCODINGS].map((x) => el('option', { value: x }, encName(x))));
  const sep = el('select', { id: 'cx-sep' }, el('option', { value: 'auto' }, T.cxAutoSep), ...DELIMITERS.map((x) => el('option', { value: x }, T[SEP_KEY[x]])));
  const out = pickOne('sc-out', T.scOutLabel, [['csv', T.scOutCsv], ['xlsx', T.cxOutXlsx]]); // (round buttons: a select cut its choices on a phone)
  const head = el('input', { id: 'sc-header', type: 'checkbox' }); head.checked = true;
  // the number follows the header box (1,048,575 or 1,048,576) until it is typed in
  const per = el('input', { id: 'sc-per', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', size: '9', 'aria-describedby': 'sc-per-hint', value: String(maxPart(true)) });
  per.dataset.auto = '1';
  per.addEventListener('input', () => { delete per.dataset.auto; });
  head.addEventListener('change', () => { if (per.dataset.auto) per.value = String(maxPart(head.checked)); });
  opts.replaceChildren(el('label', { class: 'cx-wrap' }, T.cxEncLabel, ' ', enc), el('label', { class: 'cx-wrap' }, T.cxSepLabel, ' ', sep),
    el('label', { class: 'cx-check', id: 'sc-header-label' }, head, el('span', {}, T.scHeader)),
    el('label', { class: 'cx-wrap' }, T.scPerPart, ' ', per), el('p', { class: 'hint', id: 'sc-per-hint' }, T.scPerHintHead),
    out, el('div', { class: 'cx-list', id: 'cx-list', 'aria-live': 'polite' }));
  count();
}

// Counting: the whole file is read once with the chosen encoding and separator (rows end where the reader says, so
// a line break inside quotes is not a new row). A newer choice or file stops an older count.
let counting = 0;
async function count() {
  const c = current, n = ++counting;
  const list = document.getElementById('cx-list');
  const say = (...kids) => { if (n === counting && current === c) list.replaceChildren(...kids); };
  const r = await resolved(c).catch(() => null);
  if (!r) { say(el('p', { class: 'cx-err' }, fmt(T.errUnknownFile, { file: c.file.name }))); return; }
  const key = r.encoding + ' ' + r.delimiter;
  if (c.counted?.key === key) { table(); return; }
  c.counted = null;
  say(el('p', { class: 'hint' }, fmt(T.scCounting, { file: c.file.name, pct: 0 })));
  const sepAuto = document.querySelector('#cx-sep option[value=auto]');
  if (sepAuto) sepAuto.textContent = fmt(T.cxAutoSepIs, { sep: T[SEP_KEY[r.delimiter]] });
  let last = 0;
  try {
    const res = await split(c.file, { encoding: r.encoding, delimiter: r.delimiter, to: 'count', onProgress: async (i, total) => {
      if (n !== counting || current !== c) throw new Error('stale');
      const now = performance.now();
      if (now - last > 250) { last = now; say(el('p', { class: 'hint' }, fmt(T.scCounting, { file: c.file.name, pct: Math.floor((i / total) * 100) }))); await new Promise((go) => setTimeout(go)); }
    } });
    if (n !== counting || current !== c) return;
    c.counted = { key, records: res.records, notes: res.notes, sep: res.sep, unreadable: res.unreadable, replacement: res.replacement, encoding: r.encoding };
    table();
  } catch (e) {
    if (n !== counting || current !== c) return;
    const t = sentence(e, c.file); if (!t) console.warn(e);
    say(el('p', { class: 'cx-err' }, t || explain(e, c.file, 'csv').message));
  }
}

// The parts as the current choices make them: from the count, so changing the header box or the number of rows
// redraws at once.
function table() {
  const c = current, k = c?.counted, list = document.getElementById('cx-list');
  if (!k || !list) return;
  const h = header();
  document.getElementById('sc-per-hint').textContent = h ? T.scPerHintHead : T.scPerHintNone;
  const kids = [el('p', {}, fmt(h ? T.scCount : T.scCountNone, { file: c.file.name, rows: num(k.records), data: num(Math.max(0, k.records - 1)) }))];
  if (k.unreadable) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxBad, { n: num(k.unreadable), enc: encName(k.encoding) })));
  if (k.replacement) kids.push(el('p', { class: 'cx-err' }, fmt(T.cxAlready, { file: c.file.name, n: num(k.replacement) })));
  const other = c.found.other || c.found.doubt; // (doubt: valid UTF-8 that may be the other one)
  if (settings().encoding === 'auto' && other) kids.push(el('p', { class: 'hint warn' }, fmt(T.csOther, { enc: encName(other) })));
  for (const x of csvSays(T, fmt, k)) kids.push(el('p', { class: x.warn ? 'hint warn' : 'hint' }, x.text));
  const fixLink = () => el('a', { href: `/${lang}/fix-csv-for-excel/` }, T.scFixName);
  if (k.records <= LIMITS.rows) kids.push(el('p', { class: 'hint' }, fmt(T.scFits, { file: c.file.name, limit: num(LIMITS.rows) }), ' ', fixLink(), T.scFitsAfter));
  const per = perPart();
  if (per == null) { kids.push(el('p', { class: 'cx-err' }, fmt(T.scBadSize, { limit: num(maxPart(h)) }))); list.replaceChildren(...kids); return; }
  const p = plan(k.records, { header: h, perPart: per });
  if (p.count > MAX_PARTS) kids.push(el('p', { class: 'cx-err' }, fmt(T.scTooMany, { limit: num(MAX_PARTS) })));
  else if (p.count <= 1) kids.push(el('p', {}, fmt(T.scOnePart, { data: num(p.data), per: num(per) })));
  else {
    const to = settings().to;
    const row = (i) => { const x = p.part(i); return el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), el('td', {}, partName(c.file, i + 1, p.count, to)), el('td', {}, `${num(x.from)}–${num(x.to)}`), el('td', {}, num(x.rows + (h ? 1 : 0)))); };
    const cut = p.count > SHOWN + 1; // the first SHOWN parts and the last, or all of them when that is all
    const rows = Array.from({ length: cut ? SHOWN : p.count }, (_, i) => row(i));
    if (cut) rows.push(row(p.count - 1));
    kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'sc-cap', tabindex: '0' }, el('table', {},
      el('caption', { id: 'sc-cap' }, fmt(T.scCaption, { n: num(p.count), per: num(per) })),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.scColPart), el('th', { scope: 'col' }, T.scColName), el('th', { scope: 'col' }, fmt(T.scColFrom, { file: c.file.name })), el('th', { scope: 'col' }, h ? T.scColRowsHead : T.scColRows))),
      el('tbody', {}, ...rows))));
    if (cut) kids.push(el('p', { class: 'hint' }, fmt(T.scMore, { n: num(p.count - SHOWN - 1) })));
  }
  list.replaceChildren(...kids); // textContent only: names are never read as HTML
}
opts.addEventListener('change', (e) => {
  if (!current || current.reading || current.error) return;
  if (e.target.id === 'cx-enc' || e.target.id === 'cx-sep') count(); else table();
});
opts.addEventListener('input', (e) => { if (e.target.id === 'sc-per' && current?.counted) table(); });

async function choose(files) {
  const f = files[0];
  counting++;
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true, counted: null };
  current = c; draw();
  c.ready = (async () => {
    try { c.found = await detect(f); await preview(f, { encoding: c.found.encoding, name: f.name, rows: 1 }); } catch (e) {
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
  const h = header(), per = perPart();
  if (per == null) throw new UserError(fmt(T.scBadSize, { limit: num(maxPart(h)) }));
  const r = await resolved(c);
  // known from the count already: nothing to split
  if (c.counted?.key === r.encoding + ' ' + r.delimiter && plan(c.counted.records, { header: h, perPart: per }).count <= 1) return { say: fmt(T.scNoSplit, { file: f.name, data: num(plan(c.counted.records, { header: h }).data), per: num(per) }), kind: 'ok' };
  counting++; // a count still running stops: Start reads the file itself
  let fflate = null;
  try { fflate = await loadFflate(); } catch (e) { if (r.to === 'xlsx') throw new UserError(T.cxNoEngine, String(e && e.message)); }
  let res;
  try { res = await split(f, { encoding: r.encoding, delimiter: r.delimiter, header: h, perPart: per, to: r.to, fflate, name: f.name, onProgress: (i, n) => progress(i, n) }); } catch (e) {
    const t = sentence(e, f); if (t) throw new UserError(t);
    throw explain(e, f, 'csv');
  }
  // the count the run made shows the parts' table again (a count stopped by Start left it unfinished)
  if (current === c) { c.counted = { key: r.encoding + ' ' + r.delimiter, records: res.records, notes: res.notes, sep: res.sep, unreadable: res.unreadable, replacement: res.replacement, encoding: r.encoding }; table(); }
  if (res.parts.length <= 1) return { say: fmt(T.scNoSplit, { file: f.name, data: num(res.data), per: num(per) }), kind: 'ok' };
  const files = res.parts.map((p, i) => ({ blob: p.blob, name: partName(f, i + 1, res.parts.length, r.to) }));
  for (const x of files) addDownload(x.blob, x.name);
  const zip = await zipAndDownload(files, `${baseName(f.name)}-parts.zip`, note);
  const line = fmt(T.scDone, { file: f.name, n: num(files.length), first: files[0].name, last: files[files.length - 1].name, data: num(res.data), per: num(per), enc: encName(r.encoding) })
    + (h ? ' ' + T.scDoneHead : '') + ' ' + (r.to === 'xlsx' ? T.scDoneXlsx : T.scDoneCsv);
  (zip || document.querySelector('#output a.dl')).parentElement.append(el('p', { class: 'sl-result' }, line));
  if (res.unreadable) note(fmt(T.cxLossy, { n: num(res.unreadable), enc: encName(r.encoding) }));
  if (res.replacement) note(fmt(T.cxAlready, { file: f.name, n: num(res.replacement) }));
  for (const x of csvSays(T, fmt, res, { sepAs: r.to === 'xlsx' ? T.csSepXlsx : T.csSepParts })) note(x.text);
}));
