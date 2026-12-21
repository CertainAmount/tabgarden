import { T, el, fmt, filePicker, run, addDownload, clearOutput, afterLoad, setStatus, UserError } from '../common.js';
import { workerJobs, progressLine, newest } from '../heavy.js';
import { LIMITS, PREVIEW, DEFAULTS, CHOICES, mdName } from '../xlsx-markdown.js';
import { LIMITS as SHEET_LIMITS } from '../sheet-read/xlsx.js';
import { ZIP_LIMITS } from '../sheet-read/zip.js';
import { XML_LIMITS } from '../sheet-read/xml.js';
import { sheetLimit, overLimit } from '../sheet-limits.js';

// Excel to Markdown. The person chooses a workbook (.xlsx, .xlsm, .xltx, .xltm) or pastes cells copied from a spreadsheet
// into the box; a worker (src/xlsx-markdown-worker.js with src/xlsx-markdown.js) reads it and writes the Markdown table
// at once. The page says what the table leaves out or changes, each with its count, shows the Markdown and the table it
// draws (the first rows), and writes it again when a choice changes. Copy puts the whole Markdown on the clipboard; the
// Start button saves it as a .md file. Every value from a file reaches the page as text (el(), textContent), never as
// HTML; a link in the drawn table is not followed (its address is its title). The worker, its progress line and Stop are
// the shared ones (src/heavy.js).
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 120000;            // a job that has sent nothing for this long is stopped (ms)
const EDIT_MS = 500;             // pasted or typed text is read this long after the last change
const LINES = 200;               // lines of Markdown shown in the box (Copy and Save take them all)
const COPY = 5000000;            // characters Copy puts on the clipboard at once (set, not measured: a longer text is saved)
const MB = 1e6;
const opts = document.getElementById('options');
const input = document.getElementById('file');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let current = null;              // { file, source, token, reading, error, book, result, view }
let tokens = 0;

const jobs = workerJobs(import.meta.resolve('../xlsx-markdown-worker.js'), { quiet: QUIET });
const asks = newest();
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// ---------- the paste box (open at load, with the file chooser) ----------
// What a spreadsheet puts on the clipboard: tab-separated text and, from Excel and most others, an HTML table too. The
// HTML of the last paste is kept with the text while the text in the box is that paste; typing in the box keeps the text
// only. The box's text goes to the chooser as a file (pasted-cells.txt), so Start and the rest of the page treat a paste
// as they treat a file.
const pasteText = el('textarea', { id: 'xm-paste', rows: '5', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-describedby': 'xm-paste-hint', class: 'xm-paste' });
const pasteBox = el('div', { class: 'xm-box', id: 'xm-paste-box' }, el('label', { for: 'xm-paste', class: 'xm-label' }, T.xmPasteLabel), pasteText, el('p', { class: 'hint', id: 'xm-paste-hint' }, T.xmPasteHint));
const pasted = new WeakMap();    // the File made from the box -> { text, html }
let pendingHtml = '', timer = 0;
pasteText.addEventListener('paste', (e) => {
  const d = e.clipboardData;
  const h = d ? d.getData('text/html') : '';
  pendingHtml = h && /<table[\s>]/i.test(h) ? h : '';
});
pasteText.addEventListener('input', (e) => {
  if (e.inputType !== 'insertFromPaste') pendingHtml = '';
  clearTimeout(timer); timer = setTimeout(usePasted, EDIT_MS);
});
function usePasted() {
  clearTimeout(timer); timer = 0;
  const text = pasteText.value;
  if (!text.trim() && !pendingHtml) return;
  const f = new File([text], 'pasted-cells.txt', { type: 'text/plain' });
  pasted.set(f, { text, html: pendingHtml });
  const dt = new DataTransfer(); dt.items.add(f);
  input.files = dt.files; input.dispatchEvent(new Event('change'));
}
opts.replaceChildren(pasteBox);

// ---------- what is said ----------
const KIND = { xls: 'xmWhyXls', xlsb: 'xmWhyXlsb', ods: 'xmWhyOds', numbers: 'xmWhyNumbers', xml2003: 'xmWhyXml2003', html: 'xmWhyHtml', encrypted: 'xmWhyEncrypted', empty: 'xmWhyEmpty', damaged: 'xmWhyDamaged', 'not-a-book': 'xmWhyNotBook', unreadable: 'xmWhyUnreadable', memory: 'xmWhyMemory', time: 'xmWhyTime', crashed: 'xmWhyCrashed', engine: 'xmWhyEngine', 'paste-empty': 'xmWhyPasteEmpty', unsupported: 'xmWhyNotBook' };
const mib = (n) => `${num(n / 1048576)} MiB`;
// the engine's reason for a limit (src/sheet-limits.js sheetLimit), in this page's words with the limit's number
function limitWords(detail) {
  const r = sheetLimit(detail, { sheet: SHEET_LIMITS, zip: ZIP_LIMITS, xml: XML_LIMITS });
  return fmt(T['xmLimit' + r.key], { limit: r.unit === 'mib' ? mib(r.limit) : num(r.limit ?? 0), minutes: num(r.minutes ?? 0) });
}
// why a file (or a paste, or one sheet) was not turned into a table
function refusal(name, e) {
  const v = { file: name, limit: num(e.limit || 0), mib: mib(e.limit || 0), mb: num((e.limit || 0) / MB), minutes: num(QUIET / 60000) };
  if (e.code === 'text') return fmt(e.detail === 'tab' ? T.xmWhyTextTab : T.xmWhyCsv, v);
  if (e.code === 'too-big-file') return fmt(T.xmWhyFileBig, v);
  if (e.code === 'cells') return fmt(T.xmWhyCells, v);
  if (e.code === 'chars') return fmt(T.xmWhyChars, v);
  if (e.code === 'paste-big') return fmt(T.xmWhyPasteBig, { ...v, limit: num(e.limit) });
  if (e.code === 'merged') return fmt(T.xmWhyMerged, v);
  if (e.code === 'grid') return fmt(T.xmWhyGrid, { ...v, rows: num(e.rows), cols: num(e.cols) });
  if (e.code === 'out') return fmt(T.xmWhyOut, { ...v, limit: num(e.limit) });
  if (e.code === 'bad-range') return fmt(T.xmWhyRange, { range: e.range });
  if (overLimit(e.code, e.detail)) return fmt(T.xmWhyLimit, { file: name, why: limitWords(e.detail) });
  return fmt(T[KIND[e.code] || 'xmWhyNotBook'], v);
}
// the page that takes the file a refusal names, where there is one on this site
const linkFor = (code) => (code === 'xls' ? { href: '/en/xls-to-xlsx/', text: T.xmXlsLink } : null);
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });
const where = (book, t) => (book.sheets.length > 1 || book.kind === 'xlsx' ? fmt(T.xmWhere, { sheet: t.name }) : T.xmWherePaste);

// What the table leaves out or changes (first) and what is good to know (rest), each with its count: the counts of
// src/xlsx-markdown.js (newReadCounts while reading, newCounts while writing), every one said
function notesOf(book, result, o) {
  const first = [], rest = [];
  // (a count of 1 has its own sentence, key + 'One': "1 cell has", not "1 cells have")
  const say = (to, key, n, w, extra = {}) => { if (n) to.push(fmt(n === 1 && T[key + 'One'] ? T[key + 'One'] : T[key], { where: w, n: num(n), ...extra })); };
  for (const t of result.tables) {
    const k = t.counts, w = where(book, t), sheet = book.sheets[t.sheet], rk = sheet.counts || {};
    if (t.empty) { rest.push(fmt(T.xmEmptySheet, { where: w })); continue; }
    // left out or changed
    say(first, 'xmMergedLeft', k.mergedLeft, w);
    say(first, o.hidden === 'leave' ? 'xmHiddenRowsOut' : 'xmHiddenRowsIn', o.hidden === 'leave' ? k.hiddenRowsOut : k.hiddenRows, w);
    say(first, o.hidden === 'leave' ? 'xmHiddenColsOut' : 'xmHiddenColsIn', o.hidden === 'leave' ? k.hiddenColsOut : k.hiddenCols, w);
    say(first, 'xmNoValue', rk.noValue, w);
    say(first, 'xmSpaces', k.spaces, w);
    say(first, 'xmLinksInside', k.linksInside, w);
    say(first, 'xmLinksOther', k.linksOther, w);
    say(first, 'xmLinksComputed', k.linksComputed, w);
    say(first, 'xmLinksEmpty', k.linksEmpty, w);
    say(first, 'xmLinksOff', k.linksOff, w);
    say(first, 'xmNoTarget', rk.noTarget, w);
    say(first, 'xmRangeCut', rk.rangeCut, w, { limit: num(LIMITS.links) });
    if (rk.relsBig) first.push(fmt(T.xmRelsBig, { where: w, mib: mib(SHEET_LIMITS.part) }));
    say(first, 'xmStyleDropped', k.styleDropped, w);
    say(first, 'xmStyleOff', k.styleOff, w);
    say(first, 'xmFills', k.fills, w);
    say(first, 'xmBorders', k.borders, w);
    say(first, 'xmFonts', k.fonts, w);
    say(first, 'xmPictures', rk.pictures, w);
    say(first, 'xmCharts', rk.charts, w);
    say(first, 'xmComments', rk.comments, w);
    say(first, 'xmTextCut', rk.textCut, w, { limit: num(SHEET_LIMITS.text) });
    say(first, 'xmOutside', rk.outside, w, { rows: num(SHEET_LIMITS.rows), cols: num(SHEET_LIMITS.cols) });
    say(first, 'xmBadRefs', rk.badRefs, w);
    if (o.values === 'shown') say(first, 'xmApprox', k.approx, w);
    else { say(first, 'xmNotDate', k.notDate, w); say(first, 'xmSubSecond', k.subSecond, w); }
    // for reference
    say(rest, o.merged === 'repeat' ? 'xmMergesRepeat' : 'xmMergesFirst', k.merges, w);
    say(rest, 'xmFilled', k.filled, w);
    say(rest, 'xmEmptyRows', k.emptyRows, w);
    say(rest, 'xmEmptyCols', k.emptyCols, w);
    say(rest, 'xmLinks', k.links, w);
    say(rest, 'xmLinksNoText', k.linksNoText, w);
    say(rest, 'xmSeveral', k.several, w);
    say(rest, 'xmStyled', k.styled, w);
    say(rest, 'xmHeaderBold', k.headerBold, w);
    say(rest, 'xmFormulas', k.formulasIn, w);
    say(rest, 'xmErrors', k.errors, w);
    say(rest, 'xmBadNumbers', rk.badNumbers, w);
    say(rest, 'xmWidths', rk.widths, w);
    say(rest, 'xmNumbersRight', k.numbersRight, w);
  }
  for (const s of result.skipped) first.push(fmt(T.xmSkippedSheet, { sheet: s.name, why: refusal(s.name, s.why) }));
  if (o.sheet === 'all') {
    const hidden = book.sheets.filter((s) => s.kind === 'worksheet' && s.state !== 'visible');
    if (hidden.length) rest.push(fmt(T.xmHiddenSheets, { list: hidden.map((s) => `“${s.name}”`).join(', ') }));
  }
  const other = book.sheets.filter((s) => s.kind !== 'worksheet');
  if (other.length) rest.push(fmt(T.xmOtherSheets, { list: other.map((s) => `“${s.name}” (${T['xmKind_' + s.kind] || T.xmKind_other})`).join(', ') }));
  for (const x of book.notes) {
    if (x.code === 'macros') rest.push(T.xmMacros);
    else if (x.code === 'external-links') rest.push(fmt(x.detail === 1 ? T.xmExternalOne : T.xmExternal, { n: num(x.detail) }));
    else if (x.code === 'data-connections') rest.push(fmt(x.detail === 1 ? T.xmConnectionsOne : T.xmConnections, { n: num(x.detail) }));
  }
  if (book.date1904) rest.push(T.xm1904);
  if (book.kind === 'paste') {
    rest.push(book.from === 'html' ? T.xmFromHtml : T.xmFromText);
    if (book.noTabs) rest.push(T.xmNoTabs);
    if (book.unclosed) first.push(T.xmUnclosed);
  }
  return { first, rest };
}

// ---------- progress ----------
let line = null;
function busy(text, now = false, count = null) {
  if (!line || !line.box.isConnected) {
    if (line) line.end();
    line = progressLine({ id: 'xm-progress', stopId: 'xm-stop', stopLabel: T.xmStop, onStop: () => jobs.stop(), boxClass: 'xm-busy' });
    pasteBox.after(line.box);
    line.say(text, true);
    return;
  }
  line.say(text, now, count);
}
const idle = () => { if (line) { line.end(); line = null; } };
const mb = (n) => (n / MB).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const said = (p, name) => (p.phase === 'read' ? fmt(T.xmReadingSheet, { file: name, sheet: num(p.sheet), sheets: num(p.sheets), done: mb(p.done), total: mb(p.total) }) : fmt(p.sheets > 1 ? T.xmWritingSheet : T.xmWriting, { file: name, sheet: num(p.sheet), sheets: num(p.sheets), done: num(p.done), total: num(p.total) }));

// ---------- the choices ----------
const value = (id, d) => { const x = document.getElementById(id); return x ? x.value : d; };
function settings() {
  const o = {};
  for (const key of Object.keys(CHOICES)) o[key] = value('xm-' + key, DEFAULTS[key]);
  const sh = value('xm-sheet', '');
  o.sheet = sh === 'all' ? 'all' : sh === '' ? firstSheet(current.book) : Number(sh);
  o.range = o.sheet === 'all' ? '' : value('xm-range', '').trim();
  return o;
}
const firstSheet = (book) => { const i = book.sheets.findIndex((s) => s.kind === 'worksheet' && s.state === 'visible' && !s.empty && !s.error); return i >= 0 ? i : Math.max(0, book.sheets.findIndex((s) => s.kind === 'worksheet')); };
const select = (id, label, choices, on) => el('label', { class: 'cx-wrap xm-choice' }, el('span', {}, label), ' ', el('select', { id }, ...choices.map(([v, t]) => el('option', { value: v, ...(v === on ? { selected: '' } : {}) }, t))));
function sheetLabel(s) {
  if (s.kind !== 'worksheet') return fmt(T.xmSheetNot, { name: s.name, kind: T['xmKind_' + s.kind] || T.xmKind_other });
  const state = s.state === 'visible' ? '' : ` (${T.xmHidden})`;
  if (s.error) return fmt(T.xmSheetNotRead, { name: s.name }) + state;
  if (s.empty) return fmt(T.xmSheetEmpty, { name: s.name }) + state;
  return fmt(T.xmSheetSize, { name: s.name, used: s.used }) + state;
}

// ---------- drawing ----------
function draw() {
  const c = current;
  pasteBox.classList.toggle('xm-small', !!c && !pasteText.value.trim());
  if (!c || !c.book) resultBox.remove();
  if (!c) { opts.replaceChildren(pasteBox); return; }
  if (c.reading && !c.book) { opts.replaceChildren(pasteBox); return; }
  if (c.error && !c.book) { opts.replaceChildren(pasteBox, el('p', { class: 'cx-err', id: 'xm-error' }, c.error), ...(c.link ? [el('p', { class: 'err-link' }, el('a', { href: c.link.href }, c.link.text))] : [])); return; }
  const book = c.book, kids = [pasteBox];
  const o = c.o || { ...DEFAULTS, sheet: firstSheet(book) };
  const sheets = book.sheets.map((s, i) => [String(i), sheetLabel(s)]).filter(([i]) => book.sheets[Number(i)].kind === 'worksheet');
  const pick = el('select', { id: 'xm-sheet' }, ...sheets.map(([v, t]) => el('option', { value: v, ...(String(o.sheet) === v ? { selected: '' } : {}) }, t)), ...(book.kind === 'xlsx' && sheets.length > 1 ? [el('option', { value: 'all', ...(o.sheet === 'all' ? { selected: '' } : {}) }, fmt(T.xmAllSheets, { n: num(sheets.length) }))] : []));
  kids.push(el('p', { class: 'hint xm-wide', id: 'xm-summary' }, summaryLine(c)));
  const choices = el('div', { class: 'xm-choices', id: 'xm-choices' });
  if (book.kind === 'xlsx') choices.append(el('label', { class: 'cx-wrap xm-choice' }, el('span', {}, T.xmSheetLabel), ' ', pick));
  if (book.kind === 'xlsx' && o.sheet !== 'all') choices.append(el('label', { class: 'cx-wrap xm-choice' }, el('span', {}, T.xmRangeLabel), ' ', el('input', { type: 'text', id: 'xm-range', value: o.range || '', placeholder: T.xmRangeAuto, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters', inputmode: 'text', 'aria-describedby': 'xm-range-hint', size: '10' })));
  choices.append(
    select('xm-header', T.xmHeaderLabel, CHOICES.header.map((k) => [k, T['xmHeader_' + k]]), o.header),
    select('xm-align', T.xmAlignLabel, CHOICES.align.map((k) => [k, T['xmAlign_' + k]]), o.align),
    select('xm-merged', T.xmMergedLabel, CHOICES.merged.map((k) => [k, T['xmMerged_' + k]]), o.merged),
    select('xm-trim', T.xmTrimLabel, CHOICES.trim.map((k) => [k, T['xmTrim_' + k]]), o.trim),
  );
  if (book.kind === 'xlsx') choices.append(
    select('xm-hidden', T.xmHiddenLabel, CHOICES.hidden.map((k) => [k, T['xmHidden_' + k]]), o.hidden),
    select('xm-values', T.xmValuesLabel, CHOICES.values.map((k) => [k, T['xmValues_' + k]]), o.values),
  );
  choices.append(
    select('xm-form', T.xmFormLabel, CHOICES.form.map((k) => [k, T['xmForm_' + k]]), o.form),
    select('xm-links', T.xmLinksLabel, CHOICES.links.map((k) => [k, T['xmLinks_' + k]]), o.links),
    select('xm-styles', T.xmStylesLabel, CHOICES.styles.map((k) => [k, T['xmStyles_' + k]]), o.styles),
  );
  kids.push(choices);
  if (book.kind === 'xlsx' && o.sheet !== 'all') kids.push(el('p', { class: 'hint xm-wide', id: 'xm-range-hint' }, T.xmRangeHint));
  kids.push(el('p', { class: 'hint xm-wide', id: 'xm-gfm' }, T.xmGfm)); // the rules every table here follows, with the choices
  opts.replaceChildren(...kids);
  placeView();
  viewDraw();
}
// The result (the Markdown, Copy, the drawn table) is in the results under Save .md, where the shared page puts a tool's
// result (#output; tools.mjs RESULTS preview 'text' is counted there, tests/e2e.cjs earlyPickChecks). It is shown as soon
// as the file is read, before Save .md; the shared run() empties #output when Save .md is pressed, so the same box is put
// back after the download line in the same task (one box, never a second copy of the text).
const resultBox = el('div', { class: 'xm-view', id: 'xm-view', 'aria-live': 'polite' });
function placeView() {
  const out = document.getElementById('output');
  if (resultBox.parentNode !== out) out.append(resultBox);
}
function summaryLine(c) {
  const b = c.book;
  if (b.kind === 'paste') return fmt(b.from === 'html' ? T.xmSummaryHtml : T.xmSummaryText, {});
  const ws = b.sheets.filter((s) => s.kind === 'worksheet');
  return fmt(T.xmSummary, { file: c.file.name, sheets: plural(ws.length, T.xmSheetOne, T.xmSheets) });
}
// The line above Copy that counts what is left out or changed (k: the items of the list under the Markdown), as the
// text before and after the words that link to that list
const lostLine = (k) => plural(k, T.xmLostCountOne, T.xmLostCount).split('{list}');
// the result: the line of what was written, the count of what is left out or changed, Copy, the Markdown or the drawn
// table, then the list of what is left out or changed and the rest (2026-12-21: with the list above Copy, a long list
// pushed the Markdown and Copy below the first screen at 360 px; the count stays above, the list goes under)
function viewDraw() {
  const c = current, box = resultBox;
  if (!c || !c.book) return;
  const r = c.result;
  if (!r) { box.replaceChildren(el('p', { class: 'hint', id: 'xm-writing' }, T.xmWritingShort)); return; }
  if (r.error) { box.replaceChildren(el('p', { class: 'cx-err', id: 'xm-error' }, r.error.code === 'sheet-error' ? fmt(T.xmSkippedSheet, { sheet: r.error.name, why: refusal(r.error.name, r.error.why) }) : refusal(c.file.name, r.error))); return; }
  const o = c.o, kids = [];
  const n = notesOf(c.book, r, o);
  const lines = r.text ? r.text.split('\n').length - 1 : 0;
  const sizes = r.tables.filter((t) => !t.empty);
  kids.push(el('p', { class: 'xm-said', id: 'xm-made' }, r.text ? fmt(sizes.length > 1 ? T.xmMadeMany : T.xmMade, { tables: num(sizes.length), rows: plural(sizes.reduce((a, t) => a + t.rows, 0), T.xmRowOne, T.xmRows), cols: plural(sizes.length ? sizes[0].cols : 0, T.xmColOne, T.xmCols), lines: plural(lines, T.xmLineOne, T.xmLines), chars: num(r.chars), range: sizes.length === 1 ? fmt(T.xmFromTo, { from: sizes[0].from, to: sizes[0].to }) : '' }) : T.xmNothing));
  if (n.first.length) { const [a, b] = lostLine(n.first.length); kids.push(el('p', { class: 'xm-lost-count', id: 'xm-lost-count' }, a, el('a', { href: '#xm-lost' }, T.xmLostList), b)); }
  else if (r.text) kids.push(el('p', { class: 'hint', id: 'xm-lost-none' }, T.xmLostNone));
  if (r.text) {
    kids.push(el('div', { class: 'xm-copy-row' }, el('button', { type: 'button', class: 'btn', id: 'xm-copy' }, T.xmCopy), el('span', { class: 'hint', id: 'xm-copied', 'aria-live': 'polite' })));
    const view = c.view || 'md';
    kids.push(el('div', { class: 'xm-tabs', role: 'group', 'aria-label': T.xmTabs }, el('button', { type: 'button', class: 'btn small xm-tab', 'data-view': 'md', 'aria-pressed': String(view === 'md') }, T.xmTabMd), el('button', { type: 'button', class: 'btn small xm-tab', 'data-view': 'table', 'aria-pressed': String(view === 'table') }, T.xmTabTable)));
    if (view === 'md') {
      const shown = lines > LINES ? r.text.split('\n').slice(0, LINES).join('\n') : r.text.replace(/\n$/, '');
      kids.push(el('div', { class: 'xm-md-box', 'data-result-preview': 'text' }, el('pre', { class: 'xm-md', id: 'xm-md', tabindex: '0', 'aria-label': T.xmTabMd }, shown)));
      if (lines > LINES) kids.push(el('p', { class: 'hint', id: 'xm-md-more' }, fmt(T.xmMdMore, { n: num(LINES), all: num(lines) })));
    } else for (const t of sizes) kids.push(drawn(c.book, t, sizes.length > 1));
    kids.push(el('p', { class: 'hint', id: 'xm-scroll', hidden: '' }, T.xmScroll));
  }
  if (n.first.length) kids.push(el('div', { class: 'xm-lost', id: 'xm-lost' }, el('p', { class: 'xm-lost-head' }, T.xmLostHead), el('ul', { class: 'xm-notes' }, ...n.first.map((t) => el('li', {}, t)))));
  if (n.rest.length) kids.push(el('ul', { class: 'xm-notes xm-rest', id: 'xm-rest' }, ...n.rest.map((t) => el('li', {}, t))));
  box.replaceChildren(...kids);
  scrollHint();
}
// one table as a renderer draws it: the header and the first rows, bold, italic, struck-through and links drawn here
// from the same pieces the Markdown was written from
function drawn(book, t, named) {
  const p = t.preview;
  const cellKids = (c) => {
    const out = [];
    for (const g of c.segs) {
      const parts = g.t.split('\n');
      const pieces = [];
      parts.forEach((x, i) => { if (i) pieces.push(el('br')); if (x) pieces.push(x); });
      let node = el('span', {}, ...pieces);
      if (g.s) node = el('s', {}, node);
      if (g.i) node = el('em', {}, node);
      if (g.b) node = el('strong', {}, node);
      out.push(node);
    }
    return c.link ? [el('span', { class: 'xm-link', title: c.link }, ...out)] : out;
  };
  const al = (j) => (t.aligns[j] === 'right' ? 'xm-r' : t.aligns[j] === 'center' ? 'xm-c' : '');
  const capKey = t.rows > p.rows.length || t.cols > p.cols ? T.xmCaptionSome : T.xmCaptionAll;
  const cap = fmt(capKey, { sheet: t.name, rows: num(p.rows.length), all: plural(t.rows, T.xmRowOne, T.xmRows), cols: num(p.cols), allCols: plural(t.cols, T.xmColOne, T.xmCols) });
  const id = `xm-table-${t.sheet}`;
  // the caption above the scrolling box, not in it (inside, a narrow screen showed only its start; seen at 360 px)
  return el('div', { class: 'xm-drawn' }, el('p', { class: 'xm-cap', id: id + '-cap' }, cap),
    el('div', { class: 'cx-table xm-table', role: 'region', 'aria-labelledby': id + '-cap', tabindex: '0', 'data-result-preview': 'table', id },
      el('table', { 'aria-labelledby': id + '-cap' },
        el('thead', {}, el('tr', {}, ...p.header.map((c, j) => el('th', { scope: 'col', class: al(j) }, ...cellKids(c))))),
        el('tbody', {}, ...p.rows.map((r) => el('tr', {}, ...r.map((c, j) => el('td', { class: al(j) }, ...cellKids(c)))))))));
}
function scrollHint() {
  const hint = document.getElementById('xm-scroll');
  if (!hint) return;
  const wide = [...resultBox.querySelectorAll('.xm-table, #xm-md')].some((x) => x.scrollWidth > x.clientWidth + 1);
  hint.hidden = !wide;
}
addEventListener('resize', scrollHint);

// ---------- writing again when a choice changes ----------
async function write() {
  const c = current;
  if (!c || !c.book) return;
  c.o = settings();
  c.result = null;
  viewDraw();
  await renderJob(c);
}
async function renderJob(c) {
  const ask = asks();
  const r = await jobs.work({ type: 'render', token: c.token, source: c.source, options: c.o || { ...DEFAULTS } }, { onProgress: (p) => { if (current === c && ask()) busy(said(p, pasted.has(c.file) ? T.xmPastedName : c.file.name), p.total > 0 && p.done >= p.total, { done: p.done, total: p.total, step: `${p.phase} ${p.sheet}` }); } });
  if (current !== c || !ask()) return false;
  idle();
  c.reading = false;
  if (r.error) {
    if (r.error.code === 'stopped') { c.stopped = true; c.error = T.xmStopped; c.book = null; c.result = null; }
    else { c.error = refusal(c.file.name, r.error); c.link = linkFor(r.error.code); c.book = null; c.result = null; }
    draw();
    return false;
  }
  const first = !c.book;
  c.book = r.book; c.result = r.result;
  if (first) { c.o = { ...DEFAULTS, sheet: firstSheet(c.book) }; if (r.result && !r.result.error && c.o.sheet !== 0) return renderJob(c); draw(); }
  else viewDraw();
  return true;
}
opts.addEventListener('change', (e) => {
  const c = current;
  if (!c || !c.book || !/^xm-/.test(e.target.id) || e.target.id === 'xm-paste') return;
  if (e.target.id === 'xm-sheet') { c.o = settings(); draw(); }
  write();
});
opts.addEventListener('keydown', (e) => { if (e.target.id === 'xm-range' && e.key === 'Enter') { e.preventDefault(); write(); } });
resultBox.addEventListener('click', async (e) => {
  const tab = e.target.closest('.xm-tab');
  if (tab && current && current.result) { current.view = tab.dataset.view; viewDraw(); document.querySelector(`.xm-tab[data-view="${tab.dataset.view}"]`)?.focus(); return; }
  if (e.target.id === 'xm-copy') {
    const c = current, at = document.getElementById('xm-copied');
    if (!c || !c.result || !c.result.text) return;
    if (c.result.text.length > COPY) { at.textContent = fmt(T.xmCopyLong, { n: num(COPY) }); return; }
    try { await navigator.clipboard.writeText(c.result.text); at.textContent = fmt(T.xmCopied, { n: num(c.result.chars) }); }
    catch { at.textContent = T.xmCopyFail; }
  }
});

// ---------- choosing a file, or pasting ----------
const CSV = /\.csv$/i, TEXT = /\.(txt|tsv|tab)$/i;
async function choose(files) {
  jobs.stop();
  idle();
  clearOutput();
  const f = files[0];
  if (!f) { current = null; draw(); return null; }
  warm();
  const fromBox = pasted.get(f);
  if (!fromBox) { pasteText.value = ''; pendingHtml = ''; }
  const c = { file: f, reading: true, token: ++tokens };
  current = c;
  if (fromBox) c.source = { text: fromBox.text, html: fromBox.html };
  else if (CSV.test(f.name)) { c.reading = false; c.error = fmt(T.xmWhyCsv, { file: f.name }); draw(); return null; }
  else if (TEXT.test(f.name) || f.type === 'text/plain' || f.type === 'text/tab-separated-values') {
    if (f.size > LIMITS.paste) { c.reading = false; c.error = fmt(T.xmWhyPasteBig, { limit: num(LIMITS.paste) }); draw(); return null; }
    c.source = { text: await f.text(), html: '' };
  } else c.source = { file: f };
  draw();
  busy(fmt(T.xmReading, { file: fromBox ? T.xmPastedName : f.name }), true);
  c.ready = renderJob(c);
  return c.ready;
}
const ACCEPT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.template,application/vnd.ms-excel.template.macroEnabled.12,application/vnd.ms-excel,application/vnd.ms-excel.sheet.binary.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,text/plain,text/tab-separated-values,text/csv,.xlsx,.xlsm,.xltx,.xltm,.xls,.xlsb,.ods,.txt,.tsv,.csv';
const picker = filePicker({ accept: ACCEPT, multiple: false, reorder: false, skipped: T.xmSkipped, onChange: (files) => { setTimeout(() => { if (!current || current.file !== files[0]) choose(files); }); } });

// Start: save the Markdown as a .md file (text pasted a moment ago and not read yet is read first)
document.getElementById('run').addEventListener('click', () => { if (timer) usePasted(); }, true);
// (run() empties the results first: the Markdown box is put back under what this run added, also when it ends in a reason)
document.getElementById('run').addEventListener('click', () => run(async (note) => { try { await save(note); } finally { if (current && current.book) placeView(); } }));
async function save(note) {
  const files = picker.files;
  if (!files.length) throw new UserError(T.xmNeedInput);
  if (!current || current.stopped || current.file !== files[0]) await choose(files);
  const c = current;
  if (c.ready) await c.ready;
  if (c.error && !c.book) throw new UserError(c.error, undefined, c.link || undefined);
  if (!c.result) await renderJob(c);
  const r = c.result;
  if (!r || r.error) throw new UserError(r ? (r.error.code === 'sheet-error' ? fmt(T.xmSkippedSheet, { sheet: r.error.name, why: refusal(r.error.name, r.error.why) }) : refusal(c.file.name, r.error)) : T.xmStopped);
  if (!r.text) throw new UserError(T.xmNothing);
  const o = c.o, book = c.book;
  const name = book.kind === 'paste' ? mdName(null) : mdName(c.file.name, o.sheet === 'all' ? null : book.sheets[o.sheet].name);
  addDownload(new Blob([r.text], { type: 'text/markdown;charset=utf-8' }), name);
  document.getElementById('output').append(el('p', { class: 'sl-result', id: 'xm-done' }, fmt(T.xmDone, { out: name, lines: plural(r.text.split('\n').length - 1, T.xmLineOne, T.xmLines) })));
  const n = notesOf(book, r, o);
  for (const x of n.first) note(x);
  setStatus('');
}
