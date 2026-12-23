import { T, el, fmt, pickOne, picked, filePicker, run, addDownload, baseName, preloadZip, importAgain, UserError, explain } from '../common.js';
import { CsvError } from '../csv-excel.js';
import { ENCODINGS, MORE_ENCODINGS } from '../text-encoding.js';
import { open, readContacts, tableFor, xlsxBlob, csvBlob, formulaCells, VcfError } from '../vcard.js';

// One .vcf file. Choosing it reads the whole file into cards (photos are measured, not kept), guesses the encoding of
// text that has no CHARSET, and shows the first 20 contacts as they will be saved; Start writes the chosen copy.
// Every value from the file reaches the page as text (textContent through el()), never as HTML.
preloadZip(); // fflate, which writes the .xlsx: fetched when idle after load, so the page still works offline later
let zipTries = 0, zipLoad = null;
const loadFflate = () => (zipLoad ||= importAgain('../../vendor/fflate.mjs', import.meta, zipTries++).catch((e) => { zipLoad = null; throw e; }));

const ENC_KEY = { 'utf-8': 'cxEncUtf8', 'euc-kr': 'cxEncKo', shift_jis: 'cxEncJa', 'utf-16le': 'cxEncU16le', 'utf-16be': 'cxEncU16be', gb18030: 'cxEncZh', big5: 'cxEncTw', 'euc-jp': 'cxEncEucJp', 'windows-1252': 'cxEncWestern', 'windows-1250': 'csEnc1250', 'windows-1251': 'csEnc1251' };
const HOW_KEY = { bom: 'cxHowBom', ascii: 'vcHowAscii', 'utf-8': 'cxHowUtf8', guess: 'csHowGuess', western: 'vcHowWestern', unreadable: 'csHowNone', zeros: 'cxHowZeros' };
const OUT = [['xlsx', 'vcOutXlsx'], ['csv', 'vcOutCsv'], ['outlook', 'vcOutOutlook']];
const ROWS = 20, COLS = 30, CELL = 120; // the preview: first 20 contacts, up to 30 columns, 120 characters of a cell
const num = (n) => Number(n).toLocaleString('en-US');
const encName = (e) => T[ENC_KEY[e]] || e;
const opts = document.getElementById('options');
let current = null; // { file, reading, error, found: open() result }

function sentence(e, f) {
  if (e instanceof VcfError) return fmt({ empty: T.errEmpty, notVcf: T.vcNotVcf, noCards: T.vcNoCards, big: T.vcBig, many: T.vcMany }[e.code] || T.errUnknownFile, { file: f.name, limit: num(e.info.limit || 0) });
  if (e instanceof CsvError && e.code === 'cell') return fmt(T.vcCell, { file: f.name, row: num(e.info.row - 1), col: e.info.col });
  return null;
}
const settings = () => ({ encoding: document.getElementById('vc-enc')?.value || 'auto', to: picked('vc-out', 'xlsx'), other: !!document.getElementById('vc-other')?.checked });
const encodingOf = (c, s) => (s.encoding === 'auto' ? c.found.guess.encoding : s.encoding);
const listNames = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} (${num(v)})`).join(', ') + (m.size > 6 ? fmt(T.vcAndMore, { n: num(m.size - 6) }) : '');
// up to 5 card or line numbers, then "and N more"
const lines = (a, total = a.length) => a.slice(0, 5).map(num).join(', ') + (total > Math.min(5, a.length) ? fmt(T.vcAndMore, { n: num(total - Math.min(5, a.length)) }) : '');

// What the file held that is not in the table, as sentences (the same ones after Start)
function notesFor(c, read, t, s) {
  const st = c.found.scanned.stats, out = [];
  if (t.skipped.length) out.push(fmt(t.skipped.length === 1 ? T.vcSkippedOne : T.vcSkipped, { n: num(t.skipped.length), cards: lines(t.skipped.map((x) => x.card)) }));
  if (read.notes.photos) out.push(fmt(read.notes.photos === 1 ? T.vcPhotosOne : T.vcPhotos, { n: num(read.notes.photos) }));
  if (read.notes.other.size) out.push(fmt(s.other && s.to !== 'outlook' ? T.vcOtherIn : s.to === 'outlook' ? T.vcOtherOutlook : T.vcOtherOut, { n: num([...read.notes.other.values()].reduce((a, b) => a + b, 0)), k: num(read.notes.otherContacts), list: listNames(read.notes.other) }));
  if (t.left.tel || t.left.email || t.left.adr || t.left.url) out.push(fmt(T.vcLeft, { list: [t.left.tel && fmt(T.vcLeftTel, { n: num(t.left.tel) }), t.left.email && fmt(T.vcLeftEmail, { n: num(t.left.email) }), t.left.adr && fmt(T.vcLeftAdr, { n: num(t.left.adr) }), t.left.url && fmt(T.vcLeftUrl, { n: num(t.left.url) })].filter(Boolean).join('; ') }));
  if (st.nested) out.push(fmt(T.vcNested, { n: num(st.nested) }));
  if (st.noColon) out.push(fmt(T.vcNoColon, { n: num(st.noColon), lines: lines(st.noColonAt, st.noColon) }));
  if (st.outside) out.push(fmt(T.vcOutside, { n: num(st.outside), lines: lines(st.outsideAt, st.outside) }));
  if (st.unclosed) out.push(T.vcUnclosed);
  if (read.notes.unknownCharsets.size) out.push(fmt(T.vcCharset, { list: [...read.notes.unknownCharsets.keys()].slice(0, 5).join(', '), enc: encName(encodingOf(c, s)) }));
  if (read.notes.unreadable) out.push(fmt(T.vcBad, { n: num(read.notes.unreadable), k: num(read.notes.unreadableValues), enc: encName(encodingOf(c, s)) }));
  return out;
}

// The choices are drawn once per file; a change to them draws only the notes and the preview again, so focus and the
// screen reader's place stay on the control that was changed.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.vcReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const g = c.found.guess;
  const enc = el('select', { id: 'vc-enc' }, el('option', { value: 'auto' }, fmt(T.cxAuto, { what: encName(g.shown || g.encoding), how: T[HOW_KEY[g.how]] || g.how })), ...[...ENCODINGS.filter((x) => !/^utf-16/.test(x)), ...MORE_ENCODINGS].map((x) => el('option', { value: x }, encName(x))));
  const out = pickOne('vc-out', T.vcOutLabel, OUT.map(([v, k]) => [v, T[k]])); // (round buttons: a select cut its choices on a phone)
  const other = el('input', { id: 'vc-other', type: 'checkbox' });
  opts.replaceChildren(el('label', { class: 'cx-wrap' }, T.vcEncLabel, ' ', enc), out,
    el('label', { class: 'cx-check', id: 'vc-other-label' }, other, el('span', {}, T.vcOther)), el('div', { class: 'cx-list', id: 'vc-list', 'aria-live': 'polite' }));
  list();
}
function list() {
  const c = current, s = settings();
  document.getElementById('vc-other').disabled = s.to === 'outlook';
  const read = readContacts(c.found.scanned, encodingOf(c, s));
  const t = tableFor(read, { layout: s.to === 'outlook' ? 'outlook' : 'standard', other: s.other });
  const st = c.found.scanned;
  const kids = [el('p', { class: 'hint' }, fmt(T.vcSummary, { file: c.file.name, cards: fmt(st.cards.length === 1 ? T.vcCard : T.vcCards, { n: num(st.cards.length) }), contacts: fmt(t.kept.length === 1 ? T.vcContact : T.vcContacts, { n: num(t.kept.length) }), versions: Object.entries(read.notes.versions).map(([v, k]) => `${v === 'none' ? T.vcNoVersion : 'vCard ' + v}: ${num(k)}`).join(', ') }))];
  if (s.encoding !== 'auto' || ['guess', 'unreadable', 'western'].includes(c.found.guess.how) || c.found.guess.doubt) kids.push(el('p', { class: 'hint' }, T.vcGuessNote));
  const second = c.found.guess.other || c.found.guess.doubt;
  if (s.encoding === 'auto' && second) kids.push(el('p', { class: 'hint warn' }, fmt(T.csOther, { enc: encName(second) })));
  for (const x of notesFor(c, read, t, s)) kids.push(el('p', { class: 'hint' }, x));
  // the table: column names as the first row, then the first contacts
  const width = Math.min(COLS, t.header.length);
  const cell = (v) => (v.length > CELL ? v.slice(0, CELL) + '…' : v);
  const body = t.rows.slice(0, ROWS).map((r, i) => el('tr', {}, el('th', { scope: 'row' }, String(i + 1)), ...r.slice(0, width).map((v) => el('td', {}, cell(v)))));
  kids.push(el('div', { class: 'cx-table', role: 'region', 'aria-labelledby': 'vc-cap', tabindex: '0' }, el('table', {},
    el('caption', { id: 'vc-cap' }, fmt(t.rows.length > ROWS ? T.vcCaptionMore : T.vcCaption, { n: num(Math.min(ROWS, t.rows.length)), total: num(t.rows.length) })),
    el('thead', {}, el('tr', {}, el('td', {}), ...t.header.slice(0, width).map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, ...body))));
  if (t.header.length > COLS) kids.push(el('p', { class: 'hint' }, fmt(T.vcMoreCols, { n: num(t.header.length - COLS) })));
  document.getElementById('vc-list').replaceChildren(...kids); // textContent only: names and values are never read as HTML
}
opts.addEventListener('change', (e) => { if (current && !current.reading && !current.error && /^vc-/.test(e.target.id)) list(); });

async function choose(files) {
  const f = files[0];
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    try { c.found = await open(f); } catch (e) {
      c.error = sentence(e, f) || explain(e, f, 'vcf').message;
      if (!(e instanceof VcfError)) console.warn(e);
    }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'text/vcard,text/x-vcard,text/directory,application/vcard,.vcf,.vcard', multiple: false, reorder: false, skipped: T.vcSkippedFile, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), encoding = encodingOf(c, s);
  const read = readContacts(c.found.scanned, encoding);
  const t = tableFor(read, { layout: s.to === 'outlook' ? 'outlook' : 'standard', other: s.other });
  if (!t.rows.length) throw new UserError(fmt(T.vcNothing, { file: f.name }));
  let blob, name;
  if (s.to === 'xlsx') {
    let fflate;
    try { fflate = await loadFflate(); } catch (e) { throw new UserError(T.cxNoEngine, String(e && e.message)); }
    try { blob = await xlsxBlob(t.header, t.rows, { fflate, name: f.name }); } catch (e) { const x = sentence(e, f); if (x) throw new UserError(x); throw explain(e, f, 'vcf'); }
    name = `${baseName(f.name)}.xlsx`;
  } else {
    blob = csvBlob(t.header, t.rows);
    name = `${baseName(f.name)}${s.to === 'outlook' ? '-outlook' : ''}.csv`;
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(t.rows.length === 1 ? T.vcDoneOne : T.vcDone, { file: f.name, out: name, n: num(t.rows.length), cols: num(t.header.length) }) + ' ' + (s.to === 'xlsx' ? T.vcDoneXlsx : s.to === 'outlook' ? T.vcDoneOutlook : T.vcDoneCsv)));
  for (const x of notesFor(c, read, t, s)) note(x);
  if (s.to !== 'xlsx') { const k = formulaCells(t.rows); if (k) note(fmt(T.cxFormula, { n: num(k) })); }
}));
