import { T, el, fmt, pickOne, picked, filePicker, run, addDownload, baseName, preloadZip, importAgain, afterLoad, UserError, zipBlob } from '../common.js';
import { openTable, headerRow, guess, build, width, cellText, SheetError, FIELDS, MAX_BYTES, MAX_ROWS, MAX_COLS } from '../contacts-sheet.js';
import { csvSays } from '../csv-read.js';
import { card, vcfBlob, fileNames, displayName } from '../vcard-write.js';
import { sheetLimit, overLimit } from '../sheet-limits.js';

// One contact table (.xlsx, .xls, .csv). Choosing it reads the sheet, guesses which column holds what, and shows the
// guess as a list of columns with a choice each, then the first contacts as cards. The cards are read back from the
// vCard text this page will save (with VCF to Excel's reader, src/vcard.js), so they show what the file holds. Start
// writes one .vcf, or a ZIP with one .vcf per contact. Every value from the file reaches the page as text
// (textContent through el()), never as HTML.
preloadZip(); // fflate, for the ZIP of one file per contact: fetched when idle after load, so it works offline later
// the workbook reader (src/sheet-read/, a copy of the sheet-read engine), the result preview and the vCard reader:
// fetched when a file is chosen, and also when the browser is idle after load, so they are here when the network is not
// (each path written out, so tests/e2e.cjs can check tools.mjs uses against what this script imports)
const once = (load) => { let p = null, tries = 0; return () => (p ||= load(tries++).catch((e) => { p = null; throw e; })); };
const loadSheetRead = once((n) => importAgain('../sheet-read/index.js', import.meta, n));
// the reader's limits, fetched with it (its own modules), for the sentences of a limit it reached
const loadLimits = once((n) => Promise.all([importAgain('../sheet-read/xlsx.js', import.meta, n), importAgain('../sheet-read/zip.js', import.meta, n), importAgain('../sheet-read/xml.js', import.meta, n)]).then(([x, z, m]) => ({ sheet: x.LIMITS, zip: z.ZIP_LIMITS, xml: m.XML_LIMITS })));
let LIM = {}; // (set when a workbook is chosen)
const loadPreview = once((n) => importAgain('../result-preview.js', import.meta, n));
const loadReader = once((n) => importAgain('../vcard.js', import.meta, n));
// the reader's .xls part, which it fetches itself when an .xls file is opened, is fetched with the rest
const loadXls = [once((n) => importAgain('../sheet-read/cfb.js', import.meta, n)), once((n) => importAgain('../sheet-read/xls.js', import.meta, n))];
afterLoad(() => { for (const f of [loadSheetRead, loadPreview, loadReader, ...loadXls]) f().catch(() => {}); });

const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const cut = (s, n = 60) => (s.length > n ? s.slice(0, n) + '…' : s);
// up to 5 row numbers, then "and N more"
// (each row once, in file order)
const rowList = (list) => { const a = [...new Set(list)]; return a.slice(0, 5).map(num).join(', ') + (a.length > 5 ? fmt(T.evAndMore, { n: num(a.length - 5) }) : ''); };
let current = null; // { file, reading, error, table: openTable() result, sheet: index, data: load() result, head, map, engine }

// the shared reader's reason for a limit (src/sheet-limits.js sheetLimit), in the page's words with the limit's number
const limitWords = (detail) => { const r = sheetLimit(detail, LIM); return fmt(T['evSheetLimit' + r.key], { limit: r.unit === 'mib' ? `${num(r.limit / 1048576)} MiB` : num(r.limit ?? 0), minutes: num(r.minutes ?? 0) }); };
function refusal(e, f) {
  if (e instanceof SheetError) {
    if (e.code === 'book' && overLimit(e.info.error, e.info.detail)) return fmt(T.evTooBig, { file: f.name, why: limitWords(e.info.detail) });
    if (e.code === 'book') {
      const k = { empty: 'errEmpty', encrypted: 'evEncrypted', 'not-a-spreadsheet': 'evNotTable', damaged: 'evDamaged', 'too-big': 'evTooBig' }[e.info.error];
      if (e.info.error === 'unsupported') return fmt(T.evUnsupported, { file: f.name, kind: T['evKind_' + e.info.detail] || e.info.detail });
      return fmt(T[k] || T.evDamaged, { file: f.name });
    }
    return fmt({ empty: T.errEmpty, big: T.evBig, notTable: T.evNotTable, notBook: T.evNotBook, rows: T.evRows, noSheets: T.evNoSheets, engine: T.evEngine }[e.code] || T.errUnknownFile, { file: f.name, mib: num(MAX_BYTES / 1048576), rows: num(MAX_ROWS) });
  }
  return null;
}
const settings = () => {
  const v = (id, d) => document.getElementById(id)?.value ?? d;
  const on = (id) => !!document.getElementById(id)?.checked;
  return { version: picked('ev-ver', '3.0'), out: v('ev-out', 'one'), fixKr: on('ev-kr'), exp: v('ev-exp', 'drop'), slash: v('ev-slash', 'skip'), repeats: on('ev-repeats') ? 'drop' : 'keep', fillMerged: on('ev-merged') };
};
const result = (c, s = settings()) => build(c.data, c.map, { head: c.head, ...s, date1904: c.table.date1904, serialDate: c.engine?.serialDate });

// ---------- drawing ----------
// Drawn once per file (and again when the sheet or the row of names changes); a change of a choice draws only the
// sentences and the cards, so focus and the screen reader's place stay on the control that was changed.
function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) { opts.replaceChildren(el('p', { class: 'hint' }, fmt(T.evReading, { file: c.file.name }))); return; }
  if (c.error) { opts.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const kids = [];
  if (c.table.sheets.length > 1) {
    kids.push(el('label', { class: 'cx-wrap' }, T.evSheet, ' ', el('select', { id: 'ev-sheet' }, ...c.table.sheets.map((s, i) => el('option', { value: String(i), ...(i === c.sheet ? { selected: '' } : {}) }, s.state === 'visible' ? s.name : fmt(T.evHiddenSheet, { name: s.name }))))));
  }
  const rows = c.data.rows;
  const head = el('select', { id: 'ev-head' }, el('option', { value: '-1' }, T.evNoHead), ...rows.slice(0, 5).map((r, i) => el('option', { value: String(i) }, fmt(T.evHeadRow, { n: num(r.row), text: cut(r.cells.map(cellText).filter(Boolean).join(', '), 50) }))));
  head.value = String(c.head);
  kids.push(el('label', { class: 'cx-wrap' }, T.evHeadLabel, ' ', head));
  kids.push(el('div', { id: 'ev-map-box', class: 'ev-map-box' }));
  kids.push(el('div', { id: 'ev-fix', class: 'ev-fix' }));
  const ver = pickOne('ev-ver', T.evVerLabel, [['3.0', T.evV3], ['4.0', T.evV4]]); // (round buttons: a select cut its choices on a phone)
  const out = el('select', { id: 'ev-out' }, el('option', { value: 'one' }, T.evOutOne), el('option', { value: 'zip' }, T.evOutZip));
  kids.push(ver, el('label', { class: 'cx-wrap' }, T.evOutLabel, ' ', out));
  kids.push(el('div', { class: 'cx-list', id: 'ev-list', 'aria-live': 'polite' }));
  opts.replaceChildren(...kids);
  drawMap();
  list();
}

// One row per column: its name (or letter), a value from it, and where it goes.
function drawMap() {
  const c = current, rows = c.data.rows, n = c.map.length;
  const body = rows.slice(c.head + 1, c.head + 200);
  const sample = (i) => { for (const r of body) { const v = cellText(r.cells[i]); if (v) return cut(v, 40); } return ''; };
  const names = c.head >= 0 ? rows[c.head].cells : [];
  const trs = c.map.map((m, i) => {
    const name = cellText(names[i]);
    const sel = el('select', { id: `ev-col-${i}`, 'data-col': String(i), 'aria-labelledby': `ev-colname-${i}` }, ...FIELDS.map((f) => el('option', { value: f }, T['evF_' + f])));
    sel.value = m.field;
    return el('tr', {}, el('th', { scope: 'row', id: `ev-colname-${i}` }, name ? fmt(T.evColNamed, { col: colName(i), name: cut(name, 40) }) : fmt(T.evCol, { col: colName(i) })), el('td', {}, sample(i)), el('td', {}, sel));
  });
  const box = document.getElementById('ev-map-box');
  box.replaceChildren(el('div', { class: 'cx-table ev-map', role: 'region', 'aria-labelledby': 'ev-map-cap', tabindex: '0' }, el('table', {},
    el('caption', { id: 'ev-map-cap' }, fmt(n === 1 ? T.evMapCapOne : T.evMapCap, { n: num(n) })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.evColHead), el('th', { scope: 'col' }, T.evExample), el('th', { scope: 'col' }, T.evGoes))),
    el('tbody', {}, ...trs))));
  const many = colsNote(rows);
  if (many) box.append(el('p', { class: 'hint' }, many));
}
// a table wider than the columns offered for matching: said under the table (null when it is not)
const colsNote = (rows) => (width(rows) >= MAX_COLS && rows.some((r) => r.cells.length > MAX_COLS) ? fmt(T.evManyCols, { n: num(MAX_COLS) }) : null);

// The choices that only some tables need (a 0 lost from phone numbers, numbers in the 1.01E+10 form, dates written
// 5/1/1990, rows repeated, merged cells), drawn when the set of them changes, so the one just changed keeps focus.
function drawFix(b) {
  const box = document.getElementById('ev-fix');
  // a choice once shown stays for this sheet (dates read as chosen are no longer "written like 5/1/1990" to the count)
  const seen = current.fixSeen ||= new Set();
  for (const [k, on] of [['kr', b.notes.kr.length], ['exp', b.notes.exp.length], ['slash', b.notes.slashDates.length], ['repeats', b.skipped.repeats.length], ['merged', b.notes.mergedRows]]) if (on) seen.add(k);
  const want = ['kr', 'exp', 'slash', 'repeats', 'merged'].filter((k) => seen.has(k)).join(' ');
  if (box.dataset.want === want) return;
  const s = settings();
  box.dataset.want = want;
  const kids = [];
  if (want.includes('kr')) kids.push(el('label', { class: 'cx-check' }, el('input', { id: 'ev-kr', type: 'checkbox', ...(s.fixKr ? { checked: '' } : {}) }), el('span', {}, fmt(T.evKr, { n: num(b.notes.kr.length) }))));
  if (want.includes('exp')) { const x = el('select', { id: 'ev-exp' }, el('option', { value: 'drop' }, T.evExpDrop), el('option', { value: 'keep' }, T.evExpKeep)); x.value = s.exp; kids.push(el('label', { class: 'cx-wrap' }, fmt(T.evExpLabel, { n: num(b.notes.exp.length) }), ' ', x)); }
  if (want.includes('slash')) { const x = el('select', { id: 'ev-slash' }, el('option', { value: 'skip' }, T.evSlashSkip), el('option', { value: 'mdy' }, T.evSlashMdy), el('option', { value: 'dmy' }, T.evSlashDmy)); x.value = s.slash; kids.push(el('label', { class: 'cx-wrap' }, fmt(T.evSlashLabel, { n: num(b.notes.slashDates.length) }), ' ', x)); }
  if (want.includes('repeats')) kids.push(el('label', { class: 'cx-check' }, el('input', { id: 'ev-repeats', type: 'checkbox', ...(s.repeats === 'drop' ? { checked: '' } : {}) }), el('span', {}, fmt(T.evRepeats, { n: num(b.skipped.repeats.length) }))));
  if (want.includes('merged')) kids.push(el('label', { class: 'cx-check' }, el('input', { id: 'ev-merged', type: 'checkbox', ...(s.fillMerged ? { checked: '' } : {}) }), el('span', {}, T.evMerged)));
  box.replaceChildren(...kids);
}

// what reading the file and the sheet left out or stopped at (c.table, c.data): the cells cut, counted; a sheet read
// only in part, with the limit it reached in the page's words and its value
const OUTSIDE = [['rows', 'evOutsideRowOne', 'evOutsideRows'], ['rowsBadNumber', 'evBadRowNumberOne', 'evBadRowNumbers'], ['cellsPastRow', 'evOutsideRowCellOne', 'evOutsideRowCells'], ['cellsPastCol', 'evOutsideColOne', 'evOutsideCols']];
const ENC_KEY = { 'utf-8': 'cxEncUtf8', 'euc-kr': 'cxEncKo', shift_jis: 'cxEncJa', gb18030: 'cxEncZh', big5: 'cxEncTw', 'windows-1252': 'cxEncWestern', 'windows-1250': 'csEnc1250', 'windows-1251': 'csEnc1251' };
const encName = (e) => T[ENC_KEY[e]] || e;
function readNotes(c) {
  const left = [], info = [];
  let textCut = 0;
  for (const x of [...(c.data.notes || []), ...(c.table.notes || [])]) {
    if (x.code === 'text-cut') textCut += Number(x.detail) || 1;
    // (2026-12-10: said as cells or rows; what the reader counted, each with its limit: whole rows past the last row
    // (.xlsx), cells past the last row (.xls), cells past the last column)
    if (x.code === 'cells-outside' && LIM.sheet) for (const [k, one, many] of OUTSIDE) if (x[k]) left.push(fmt(x[k] === 1 ? T[one] : T[many], { n: num(x[k]), rows: num(LIM.sheet.rows), cols: num(LIM.sheet.cols) }));
    if (x.code === 'csv-cut') left.push(fmt(T.evCsvCut, { row: num(x.row) }));
    if (x.code === 'csv-quote') left.push(fmt(T.evCsvQuote, { row: num(x.row) }));
    if (x.code === 'macros') info.push(T.evMacros);
  }
  // a CSV: its quotes, a first line sep=;, and an encoding that is only a guess (an unclosed quote is said above)
  if (c.table.quotes) for (const x of csvSays(T, fmt, { notes: { ...c.table.quotes, unclosed: 0 }, sep: c.table.sep })) (x.warn ? left : info).push(x.text);
  if (c.table.how === 'guess' || c.table.how === 'unreadable' || c.table.other) info.push(fmt(T.evGuess, { enc: encName(c.table.encoding), other: c.table.other ? fmt(T.evGuessOther, { enc: encName(c.table.other) }) : '' }));
  if (textCut) left.unshift(fmt(textCut === 1 ? T.evTextCutOne : T.evTextCut, { n: num(textCut) }));
  const e = c.data.error;
  if (e) left.push(fmt(T.evStopped, { why: overLimit(e.error, e.detail) ? limitWords(e.detail).replace(/\.$/, '') : e.detail || e.error }));
  return { left, info };
}
// The sentences about the table and the contacts (the same ones after Start)
// The sentences about the table and the contacts (the same ones after Start), in two groups: what the copy leaves out
// or holds differently from the cell (first), and what is only worth knowing.
function notesFor(c, b, s) {
  const left = [], info = [], nb = b.notes;
  const cells = (a) => num(a.length);
  if (b.skipped.noName.length) left.push(fmt(T.evNoName, { n: num(b.skipped.noName.length), rows: rowList(b.skipped.noName) }));
  if (b.skipped.empty) left.push(fmt(T.evEmpty, { n: num(b.skipped.empty) }));
  if (b.skipped.repeats.length && s.repeats === 'drop') left.push(fmt(T.evRepeatsOut, { n: num(b.skipped.repeats.length), rows: rowList(b.skipped.repeats) }));
  if (nb.exp.length) (s.exp === 'keep' ? info : left).push(fmt(s.exp === 'keep' ? T.evExpKept : T.evExpLeft, { n: num(nb.exp.length), rows: rowList(nb.exp) }));
  if (nb.slashDates.length && s.slash === 'skip') left.push(fmt(T.evSlashLeft, { n: num(nb.slashDates.length), rows: rowList(nb.slashDates) }));
  if (nb.badDates.length) left.push(fmt(T.evBadDates, { n: num(nb.badDates.length), rows: rowList(nb.badDates) }));
  if (nb.noYear && s.version === '3.0') left.push(fmt(T.evNoYear, { n: num(nb.noYear) }));
  if (nb.split.length) left.push(fmt(T.evSplit, { n: cells(nb.split), rows: rowList(nb.split) }));
  if (nb.kept.length) left.push(fmt(T.evKept, { n: cells(nb.kept), rows: rowList(nb.kept) }));
  if (nb.pause.length) left.push(fmt(T.evPause, { n: cells(nb.pause), rows: rowList(nb.pause) }));
  if (nb.tidied.length) left.push(fmt(T.evTidied, { n: cells(nb.tidied), rows: rowList(nb.tidied) }));
  if (nb.notMail.length) left.push(fmt(T.evNotMail, { n: cells(nb.notMail), rows: rowList(nb.notMail) }));
  if (nb.numbers.length) left.push(fmt(T.evNumbers, { n: num(nb.numbers.length), rows: rowList(nb.numbers) }));
  if (nb.kr.length) (s.fixKr ? left : info).push(fmt(s.fixKr ? T.evKrDone : T.evKrSaid, { n: num(nb.kr.length), rows: rowList(nb.kr) }));
  if (nb.mergedRows && !s.fillMerged) left.push(fmt(T.evMergedSaid, { n: num(nb.mergedRows) }));
  const r = readNotes(c);
  left.push(...r.left); info.push(...r.info);
  if (nb.above) info.push(fmt(nb.above === 1 ? T.evAboveOne : T.evAbove, { n: num(nb.above) }));
  const second = c.map.map((m, i) => (m.second && m.field === 'ignore' ? i : -1)).filter((i) => i >= 0);
  const names = c.head >= 0 ? c.data.rows[c.head].cells : [];
  if (second.length) info.push(fmt(T.evSecondName, { cols: second.map((i) => (cellText(names[i]) ? fmt(T.evColNamed, { col: colName(i), name: cut(cellText(names[i]), 40) }) : colName(i))).join(', ') }));
  if (b.skipped.repeats.length && s.repeats !== 'drop') info.push(fmt(T.evRepeatsIn, { n: num(b.skipped.repeats.length), rows: rowList(b.skipped.repeats) }));
  if (b.dups.length) info.push(fmt(T.evDups, { n: num(b.dups.length), rows: b.dups.slice(0, 3).map((g) => g.map(num).join(' and ')).join('; ') + (b.dups.length > 3 ? fmt(T.evAndMore, { n: num(b.dups.length - 3) }) : '') }));
  if (nb.slashDates.length && s.slash !== 'skip') info.push(fmt(T.evSlashRead, { n: num(nb.slashDates.length), rows: rowList(nb.slashDates) }));
  if (nb.formulas) info.push(fmt(T.evFormulas, { n: num(nb.formulas) }));
  if (nb.errors) info.push(fmt(T.evErrors, { n: num(nb.errors) }));
  if (nb.hidden) info.push(fmt(T.evHidden, { n: num(nb.hidden) }));
  return { left, info };
}

let drawn = 0; // a newer list() makes an older one stop before it puts its cards up
async function list() {
  const c = current, s = settings(), b = result(c, s), turn = ++drawn;
  const listBox = document.getElementById('ev-list');
  listBox.dataset.busy = '1'; // until the cards of this turn are up (the tests wait for it)
  drawFix(b);
  const kids = [el('p', { class: 'hint', id: 'ev-summary' }, fmt(b.contacts.length === 1 ? T.evSummaryOne : T.evSummary, { file: c.file.name, n: num(b.contacts.length), rows: num(c.data.rows.length - Math.max(0, c.head + 1)) }))];
  const said = notesFor(c, b, s);
  for (const [k, list] of [['evLeftHead', said.left], ['evInfoHead', said.info]]) {
    if (!list.length) continue;
    kids.push(el('h2', { class: 'ev-h' }, T[k]), el('ul', { class: 'ev-notes' }, ...list.map((x) => el('li', {}, x))));
  }
  if (!b.contacts.length) { kids.push(el('p', { class: 'cx-err' }, fmt(T.evNothing, { file: c.file.name }))); listBox.replaceChildren(...kids); delete listBox.dataset.busy; return; }
  // the cards: the first contacts written as vCard text and read back
  const first = b.contacts.slice(0, 120).map((x) => x.c);
  const text = first.map((x) => card(x, { version: s.version })).join('');
  let box;
  try {
    const [rp, rd] = await Promise.all([loadPreview(), loadReader()]);
    const scanned = await rd.scan(new Blob([text]));
    const read = rd.readContacts(scanned, 'utf-8');
    if (turn !== drawn || current !== c) return;
    box = rp.cards(read.contacts.map((x, i) => cardItem(x, first[i])), { head: (k) => fmt(b.contacts.length > k ? T.evCardsSome : T.evCardsAll, { k: num(k), n: num(b.contacts.length) }) });
  } catch (e) { console.warn(e); box = el('p', { class: 'hint' }, T.evNoCards); }
  if (turn !== drawn || current !== c) return;
  kids.push(box, el('details', { class: 'ev-text' }, el('summary', {}, T.evShowText), el('pre', { tabindex: '0' }, card(first[0], { version: s.version }))));
  listBox.replaceChildren(...kids);
  delete listBox.dataset.busy;
}
// a card of the preview: the name, then each value with what it is, as VCF to Excel's reader read it from the text
const TYPE = (types) => { const t = types.filter((x) => !['internet', 'voice', 'pref'].includes(x)); return t.length ? t.map((x) => T['evT_' + x] || x).join(', ') : ''; };
function cardItem(r, src) {
  const lines = [];
  for (const t of r.tel) lines.push([TYPE(t.types) || T.evT_phone, t.value]);
  for (const e of r.email) lines.push([TYPE(e.types) ? `${T.evT_email} (${TYPE(e.types)})` : T.evT_email, e.value]);
  const org = r.org[0] ? r.org[0].filter(Boolean).join(', ') : '';
  if (org) lines.push([T.evT_org, org]);
  if (r.title.length) lines.push([T.evT_title, r.title.join('; ')]);
  for (const a of r.adr) lines.push([TYPE(a.types) ? `${T.evT_adr} (${TYPE(a.types)})` : T.evT_adr, a.parts.filter(Boolean).join(', ')]);
  if (r.bday) lines.push([T.evT_bday, r.bday]);
  for (const u of r.url) lines.push([T.evT_url, u.value]);
  if (r.note.length) lines.push([T.evT_note, cut(r.note.join(' '), 120)]);
  return { title: r.fn || displayName(src), lines: lines.map(([k, v]) => [k, cut(v, 200)]) };
}

opts.addEventListener('change', (e) => {
  const c = current;
  if (!c || c.reading || c.error) return;
  const id = e.target.id;
  if (id === 'ev-sheet') { loadSheet(c, +e.target.value); return; }
  if (id === 'ev-head') { c.head = +e.target.value; c.map = guess(c.data.rows, c.head); drawMap(); list(); return; }
  if (e.target.dataset.col != null) { c.map[+e.target.dataset.col].field = e.target.value; list(); return; }
  if (/^ev-/.test(id)) list();
});

async function loadSheet(c, i) {
  c.sheet = i; c.fixSeen = null;
  try { c.data = await c.table.load(i); } catch (e) { c.error = refusal(e, c.file) || fmt(T.evDamaged, { file: c.file.name }); if (!(e instanceof SheetError)) console.warn(e); }
  if (!c.error) { c.head = headerRow(c.data.rows); c.map = guess(c.data.rows, c.head); }
  if (current === c) draw();
}

// the chosen file opened as a table, the page's only way in: its first bytes say whether the workbook reader is needed,
// then openTable holds the size limit before anything more is read (tests/hostile-seeds/excel-to-vcf.mjs runs it on a
// stand-in of a file over the limit)
async function openChosen(f, c) {
  // a workbook needs the reader of src/sheet-read/; a CSV is read by csv-excel.js, already here
  const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
  const book = (head[0] === 0x50 && head[1] === 0x4b) || (head[0] === 0xd0 && head[1] === 0xcf);
  if (book) { try { [c.engine, LIM] = await Promise.all([loadSheetRead(), loadLimits()]); } catch (e) { throw new SheetError('engine'); } }
  return openTable(f, { sheetRead: c.engine, name: f.name });
}
async function choose(files) {
  const f = files[0];
  if (!f) { current = null; draw(); return; }
  const c = { file: f, reading: true };
  current = c; draw();
  c.ready = (async () => {
    try {
      c.table = await openChosen(f, c);
      const first = c.table.sheets.findIndex((s) => s.state === 'visible');
      c.reading = false;
      await loadSheet(c, first < 0 ? 0 : first);
      return;
    } catch (e) { c.error = refusal(e, f) || fmt(T.evDamaged, { file: f.name }); if (!(e instanceof SheetError)) console.warn(e); }
    c.reading = false;
    if (current === c) draw();
  })();
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel,text/csv,text/tab-separated-values,text/plain,.xlsx,.xlsm,.xls,.csv,.tsv,.txt';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.evSkippedFile, onChange: (files) => choose(files) });

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  if (!current || current.file !== f) await choose([f]);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  const s = settings(), b = result(c, s);
  if (!b.contacts.length) throw new UserError(fmt(T.evNothing, { file: f.name }));
  const contacts = b.contacts.map((x) => x.c), stats = { controls: 0, bdayNoYear: 0 };
  let blob, name;
  if (s.out === 'zip') {
    const names = fileNames(contacts);
    const enc = new TextEncoder();
    const z = await zipBlob(contacts.map((x, i) => ({ name: names[i], blob: new Blob([enc.encode(card(x, { version: s.version, stats }))]) }))).catch((e) => { console.warn(e); return undefined; });
    if (z === undefined) throw new UserError(T.evZipEngine);
    if (!z) throw new UserError(T.zipTooBig);
    blob = z; name = `${baseName(f.name)}-vcf.zip`;
  } else {
    blob = vcfBlob(contacts, { version: s.version, stats }); name = `${baseName(f.name)}.vcf`;
  }
  const a = addDownload(blob, name);
  a.parentElement.append(el('p', { class: 'sl-result' }, fmt(contacts.length === 1 ? T.evDoneOne : T.evDone, { out: name, n: num(contacts.length), v: s.version }) + ' ' + (s.out === 'zip' ? T.evDoneZip : T.evDoneOneFile)));
  const said = notesFor(c, b, s);
  for (const x of [...said.left, ...said.info]) note(x); // what the copy leaves out first
  if (stats.controls) note(fmt(T.evControls, { n: num(stats.controls) }));
}));
