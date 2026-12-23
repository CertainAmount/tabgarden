// XLS to XLSX: old Excel workbooks (.xls, BIFF8) to .xlsx in this tab. Each file is read and written in a worker
// (src/xls-xlsx-worker.js: the sheet-read engine's whole-workbook reader, src/sheet-read/xls-book.js, a copy of
// bets/webtools/engines/sheet-read/src, and the writer src/xls-xlsx-write.js), so a big workbook does not freeze the
// page; the page shows how far it is (file, sheet, cells) and Stop ends the worker. What is not carried over (charts,
// pictures, macros, comments, conditional formats, ...) is counted by the reader and said here, file by file, and
// written into the copy (a last sheet "Conversion notes" unless the box is cleared, and the file's description). Every
// value from a file reaches the page as text (textContent through el()), never as HTML.
// A file with an .xls name that is a web page (an HTML table), and an Excel 2003 XML spreadsheet (.xml, or with an .xls
// name), is read by src/fake-xls-read.js in the same worker (values only; what was changed or left out is counted the same
// way and said by fakeSentences below); tab-separated text and other kinds are named and not converted.
import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, afterLoad, baseName, progress, setStatus, UserError } from '../common.js';

preloadZip(); // fflate: the ZIP of several copies; fetched when idle after load, so it works offline later

// ---------- the worker ----------
// started when the browser is idle after load (its imports are fetched then, so it works offline later); a job that
// is stopped ends the worker, and the next job starts a new one
let worker = null, seq = 0;
const waiting = new Map(); // id -> { done, onProgress }
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../xls-xlsx-worker.js'), { type: 'module' });
  w.onmessage = (e) => { const d = e.data || {}; const p = waiting.get(d.id); if (!p) return; if (d.progress) { if (p.onProgress) p.onProgress(d.progress); return; } waiting.delete(d.id); p.done(d); };
  w.onerror = (e) => { e.preventDefault(); stopWork('engine'); };
  worker = w;
  return w;
}
afterLoad(() => { try { getWorker(); } catch { /* started again on Start */ } });
function work(job, onProgress) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => { waiting.set(id, { done, onProgress }); w.postMessage({ id, job }); });
}
// Stop (and a new choice of files while a job runs): the worker is ended, whatever it was doing stops at once, and
// every job waiting on it ends with 'stopped' (or 'engine' when the worker failed to start or crashed)
function stopWork(code = 'stopped') {
  if (worker) { try { worker.terminate(); } catch { /* gone */ } worker = null; }
  for (const [id, p] of waiting) { waiting.delete(id); p.done({ id, error: code }); }
}
let busyBox = null;
function busy(text) {
  if (!busyBox) {
    busyBox = el('div', { class: 'xx-busy', id: 'xx-busy' }, el('p', { class: 'hint', id: 'xx-progress' }), el('button', { type: 'button', class: 'btn', id: 'xx-stop', onclick: () => stopWork() }, T.xxStop));
    opts.append(busyBox);
  }
  document.getElementById('xx-progress').textContent = text;
}
const unbusy = () => { if (busyBox) { busyBox.remove(); busyBox = null; } };

const MAX_BYTES = 512 * 1048576;
const num = (n) => Number(n).toLocaleString('en-US');
const opts = document.getElementById('options');
const sheetBox = el('input', { type: 'checkbox', id: 'xx-notes', checked: '' });
// drawn once a file is chosen, so the page does not move while it loads (layout shift)
// a new choice while a job runs stops it (the old files are not converted on)
const picker = filePicker({ accept: 'application/vnd.ms-excel,application/xml,text/xml', multiple: true, reorder: false, skipped: T.xxSkipped, onChange: (files) => { if (waiting.size) stopWork(); if (files.length && !sheetBox.isConnected) opts.prepend(el('label', { class: 'cx-wrap' }, sheetBox, ' ', T.xxNotesSheet)); } });

// up to 5 names, then "and N more"
const short = (s) => (s.length > 60 ? s.slice(0, 60).replace(/[\ud800-\udbff]$/, '') + '…' : s);
// a file whose name says .xls and whose contents are something else "has an .xls name but is …"; any other name "is …"
const isXls = (name) => /\.xls$/i.test(name);
const named = (name) => (isXls(name) ? T.xxNamed : T.xxIs);
const kindOf = (name, fake) => (fake === 'html' ? T.xxKindHtml : T.xxKindXml) + (isXls(name) ? T.xxWithXls : '');
const names = (list) => { const a = [...new Set(list)]; return a.slice(0, 5).map((s) => `“${short(s)}”`).join(', ') + (a.length > 5 ? fmt(T.xxAndMore, { n: num(a.length - 5) }) : ''); };
const plural = (n, one, many) => fmt(n === 1 ? one : many, { n: num(n) });

// the reader's too-big details that are not limit:<name>:<value> but hold their value (src/sheet-read/cfb.js, xls.js)
const TOO_BIG = [[/^too many directory entries \(more than (\d+)\)$/, 'xxTooBigDirectory'], [/^too many sheets \(more than (\d+)\)$/, 'xxLimit_sheets'], [/^too many shared strings \(more than (\d+)\)$/, 'xxLimit_strings']];
// What a file holds that is not text-sniffed as BIFF: said in words (the engine's refusals and a few looks of our own)
async function refusal(f, r) {
  if (r.fake) return fakeRefusal(f, r);
  if (r.error === 'empty') return fmt(T.errEmpty, { file: f.name });
  if (r.error === 'encrypted') return fmt(T.xxEncrypted, { file: f.name });
  if (r.error === 'not-xls') return fmt(T.xxAlready, { file: f.name, kind: r.detail === 'xls' ? '.xls' : `.${r.detail}` });
  if (r.error === 'unsupported') {
    const k = T['xxKind_' + r.detail];
    if (r.detail === 'html') return fmt(T.xxHtml, { file: f.name, named: named(f.name) });
    if (r.detail === 'xml-spreadsheet-2003') return fmt(T.xxXml, { file: f.name, named: named(f.name) });
    return fmt(T.xxUnsupported, { file: f.name, kind: k || r.detail });
  }
  if (r.error === 'not-a-spreadsheet') {
    const v = { file: f.name, named: named(f.name) };
    if (r.detail === 'tabs') return fmt(T.xxTabs, v);
    if (r.detail === 'text') return fmt(T.xxText, v);
    if (r.detail === 'mhtml') return fmt(T.xxMhtml, v);
    if (r.detail === 'xml') return otherXml(f, r.root);
    // text with tabs or commas saved under an .xls name
    const head = new Uint8Array(await f.slice(0, 4096).arrayBuffer());
    const printable = head.length && head.every((b) => b >= 9 && b !== 11 && b !== 12 && (b < 14 || b > 31));
    if (printable && head.includes(9)) return fmt(T.xxTabs, v);
    if (printable) return fmt(T.xxText, v);
    return fmt(T.xxNotBook, v);
  }
  if (r.error === 'no-worksheets') return fmt(T.xxNoSheets, { file: f.name });
  // (a limit of the reader names itself and its value in the detail, limit:<name>:<value>; the compound file's
  // directory, the sheets and the shared text say their words and value, "… (more than N)"; anything else, no number,
  // since none is known here: a file that is not an .xls, refused by the reader of its own kind)
  if (r.error === 'too-big') {
    const d = r.detail || '', m = /^limit:(\w+):(\d+)$/.exec(d), w = !m && TOO_BIG.find(([re]) => re.test(d));
    if (m && T['xxLimit_' + m[1]]) return fmt(T['xxLimit_' + m[1]], { file: f.name, n: num(+m[2]) });
    if (w) return fmt(T[w[1]], { file: f.name, n: num(+w[0].exec(d)[1]) });
    return fmt(T.xxTooBig, { file: f.name });
  }
  if (r.error === 'memory') return fmt(T.xxMemory, { file: f.name });
  if (r.error === 'damaged') return fmt(T.xxDamaged, { file: f.name });
  return fmt(T.errUnknownFile, { file: f.name });
}

// XML that is no spreadsheet: which kind, by its first element, and the page that makes a table of it
const otherXml = (f, root) => fmt(root ? T.xxOtherXml : T.xxNoXml, { file: f.name, named: named(f.name), root: short(root || ''), rename: isXls(f.name) ? T.xxRenameXml : '' }); // (that page takes a file by its name or type)
const isOtherXml = (r) => (r.error === 'xml-other' ? !!r.detail : r.error === 'not-a-spreadsheet' && r.detail === 'xml');

// A web page or an XML spreadsheet that was not converted: why, with the limit when there is one
function fakeRefusal(f, r) {
  const file = f.name, kind = kindOf(file, r.fake);
  const m = /^limit:(\w+):(\d+)$/.exec(r.detail || '');
  if (r.error === 'too-big' && m) return fmt(T['xxFakeLimit_' + m[1]] || T.xxFakeLimit_memory, { file, kind, n: num(+m[2]) });
  if (r.error === 'excel-rows') return fmt(T.xxFakeRows, { file, kind });
  if (r.error === 'excel-cols') return fmt(T.xxFakeCols, { file, kind });
  if (['tables', 'deep', 'xml-deep', 'tag'].includes(r.error)) return fmt(T['xxFake_' + r.error.replace('-', '')], { file, kind, n: num(+r.detail || 0) });
  if (r.error === 'entities') return fmt(T.xxFakeEntities, { file });
  if (r.error === 'xml-broken') return fmt(T.xxFakeBroken, { file });
  if (r.error === 'xml-other') return otherXml(f, r.detail);
  if (r.error === 'encoding') return fmt(T.xxFakeEncoding, { file, kind, enc: short(r.detail || '?') });
  if (r.error === 'no-tables') return fmt(T.xxFakeNoTables, { file, named: named(file) });
  if (r.error === 'no-worksheets') return fmt(T.xxFakeNoSheets, { file });
  if (r.error === 'memory') return fmt(T.xxMemory, { file });
  return fmt(T.xxFakeFailed, { file, kind });
}

// The sentences of a web page or an XML spreadsheet that was converted (d: the worker's digest): { left, info }, as
// sentences() below. Every count of src/fake-xls-read.js newCounts has a sentence here when it is not 0.
const ENC = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 (little-endian)', 'utf-16be': 'UTF-16 (big-endian)', 'euc-kr': 'Korean (EUC-KR, CP949)', shift_jis: 'Japanese (Shift_JIS)', gbk: 'Chinese (GBK)', big5: 'Chinese (Big5)', 'windows-1252': 'Western (Windows-1252)', 'windows-1250': 'Central European (Windows-1250)', 'windows-1251': 'Cyrillic (Windows-1251)' };
function fakeSentences(file, d) {
  const c = d.counts, left = [], info = [], f1 = { file };
  const cnt = (n, one, many) => fmt(n === 1 ? one : many, { ...f1, n: num(n) });
  if (d.encoding && d.encoding.how === 'guessed') { // (other: another encoding the same bytes fit; else the example of the sentence is one it was not read as)
    const { enc, other } = d.encoding, name = (e) => ENC[e] || e;
    left.push(fmt(other ? T.xxFakeGuessedClose : T.xxFakeGuessed, { ...f1, enc: name(enc), other: name(other || ''), label: other || (enc === 'windows-1252' ? 'windows-1250' : 'windows-1252') }));
  }
  if (c.badChars) left.push(cnt(c.badChars, T.xxFakeBadCharOne, T.xxFakeBadChars));
  const as = Object.entries(c.asText).filter(([, n]) => n);
  if (as.length) {
    const n = as.reduce((a, [, x]) => a + x, 0);
    left.push(fmt(n === 1 ? T.xxFakeAsTextOne : T.xxFakeAsText, { ...f1, n: num(n), list: as.map(([k, x]) => fmt(T['xxAs_' + k], { n: num(x) })).join('; ') }));
  }
  if (c.mismatch) left.push(cnt(c.mismatch, T.xxFakeMismatchOne, T.xxFakeMismatch));
  if (c.formulas) left.push(cnt(c.formulas, T.xxFakeFormulaOne, T.xxFakeFormulas));
  if (c.errors) left.push(cnt(c.errors, T.xxFakeErrorOne, T.xxFakeErrors));
  if (c.around) left.push(fmt(c.around === 1 ? T.xxFakeAroundOne : T.xxFakeAround, { ...f1, n: num(c.around), list: c.aroundText.map((t) => `“${t}”`).join(', ') + (c.around > c.aroundText.length ? fmt(T.xxAndMore, { n: num(c.around - c.aroundText.length) }) : '') }));
  if (c.captions.length) left.push(fmt(c.captions.length === 1 ? T.xxFakeCaptionOne : T.xxFakeCaptions, { ...f1, n: num(c.captions.length), list: c.captions.slice(0, 5).map((x) => `${x.sheet} “${x.text}”`).join(', ') + (c.captions.length > 5 ? fmt(T.xxAndMore, { n: num(c.captions.length - 5) }) : '') }));
  if (c.fields) left.push(cnt(c.fields, T.xxFakeFieldOne, T.xxFakeFields));
  if (c.nested) left.push(cnt(c.nested, T.xxFakeNestedOne, T.xxFakeNested));
  if (c.cellLinks) left.push(cnt(c.cellLinks, T.xxFakeLinkOne, T.xxFakeLinks));
  if (c.comments) left.push(fmt(T.xxObjects, { ...f1, list: plural(c.comments, T.xxObjOne_comment, T.xxObj_comment) }));
  if (c.names) left.push(cnt(c.names, T.xxFakeNameOne, T.xxFakeNames));
  const rules = [['cf', T.xxRuleOne_cf, T.xxRule_cf], ['dv', T.xxRuleOne_dv, T.xxRule_dv], ['filter', T.xxFakeRuleOne_filter, T.xxFakeRule_filter], ['pivot', T.xxRuleOne_pivot, T.xxRule_pivot]].filter(([k]) => c.rules[k]).map(([k, one, many]) => plural(c.rules[k], one, many));
  if (rules.length) left.push(fmt(T.xxRules, { ...f1, list: rules.join(', ') }));
  const parts = Object.entries(c.parts), partsN = parts.reduce((a, [, x]) => a + x, 0);
  if (partsN) left.push(fmt(partsN === 1 ? T.xxFakePartOne : T.xxFakeParts, { ...f1, n: num(partsN), list: parts.slice(0, 5).map(([k, x]) => `${k} (${num(x)})`).join(', ') + (parts.length > 5 ? fmt(T.xxAndMore, { n: num(parts.length - 5) }) : '') }));
  if (c.customProps) left.push(cnt(c.customProps, T.xxFakeCustomOne, T.xxFakeCustom));
  if (c.hiddenSheets.length) left.push(fmt(T.xxFakeHiddenSheets, { ...f1, list: names(c.hiddenSheets) }));
  if (c.rich) left.push(fmt(c.rich === 1 ? T.xxRichOne : T.xxRich, { ...f1, n: num(c.rich) }));
  if (c.hiddenRows) left.push(cnt(c.hiddenRows, T.xxFakeHiddenRowOne, T.xxFakeHiddenRows));
  if (c.hiddenCols) left.push(cnt(c.hiddenCols, T.xxFakeHiddenColOne, T.xxFakeHiddenCols));
  if (c.hiddenCells) left.push(cnt(c.hiddenCells, T.xxFakeHiddenCellOne, T.xxFakeHiddenCells));
  if (c.hiddenTables) left.push(cnt(c.hiddenTables, T.xxFakeHiddenTableOne, T.xxFakeHiddenTables));
  if (c.spanFixed) left.push(cnt(c.spanFixed, T.xxFakeSpanOne, T.xxFakeSpans));
  if (c.overlap) left.push(cnt(c.overlap, T.xxFakeOverlapOne, T.xxFakeOverlap));
  if (c.shortened) left.push(cnt(c.shortened, T.xxFakeShortOne, T.xxFakeShort));
  if (c.covered) left.push(cnt(c.covered, T.xxFakeCoveredOne, T.xxFakeCovered));
  if (c.indexBack) left.push(cnt(c.indexBack, T.xxFakeIndexOne, T.xxFakeIndex));
  if (c.outside) left.push(cnt(c.outside, T.xxFakeOutsideOne, T.xxFakeOutside));
  if (c.emptyTables) left.push(cnt(c.emptyTables, T.xxFakeEmptyOne, T.xxFakeEmpty));
  if (c.textCut) left.push(fmt(T.xxTextCut, { ...f1, n: num(c.textCut) }));
  if (c.unclosed) left.push(fmt(T.xxFakeUnclosed, f1));
  if (c.renamed.length) left.push(fmt(T.xxRenamed, { ...f1, list: c.renamed.slice(0, 5).map((r) => `“${short(r.from)}” → “${r.to}”`).join(', ') + (c.renamed.length > 5 ? fmt(T.xxAndMore, { n: num(c.renamed.length - 5) }) : '') }));
  left.push(fmt(d.fake === 'html' ? T.xxFakeValuesOnly : T.xxFakeValuesOnlyXml, f1));
  // also note
  if (c.dates) info.push(cnt(c.dates, T.xxFakeDateOne, T.xxFakeDates));
  const run = [['scripts', T.xxRunOne_script, T.xxRun_script], ['pictures', T.xxRunOne_picture, T.xxRun_picture], ['frames', T.xxRunOne_frame, T.xxRun_frame], ['styleSheets', T.xxRunOne_style, T.xxRun_style]].filter(([k]) => c[k]).map(([k, one, many]) => plural(c[k], one, many));
  if (run.length) info.push(fmt(T.xxFakeNotRun, { ...f1, list: run.join(', ') }));
  return { left, info };
}

// The sentences of one file: { left: [...], info: [...] }. `left` is what the copy does not have or has changed.
function sentences(file, book) {
  const c = book.counts, left = [], info = [];
  const file1 = { file };
  if (c.formulaValues.size) {
    const n = [...c.formulaValues.values()].reduce((a, x) => a + x, 0);
    const why = [...c.formulaValues].sort((a, b) => b[1] - a[1]).map(([k, x]) => `${T['xxWhy_' + k] || T.xxWhy_damaged} (${num(x)})`).join('; ');
    const where = book.sheets.filter((s) => s.values.size).map((s) => s.name);
    left.push(fmt(n === 1 ? T.xxValuesOne : T.xxValues, { ...file1, n: num(n), why, sheets: names(where) }));
  }
  // the sheets that are not worksheets, by kind and by name
  const sheetsLeft = [...c.sheetsLeft].map(([k, x]) => `${plural(x, T['xxSheetOne_' + k] || T.xxSheetOne_other, T['xxSheets_' + k] || T.xxSheets_other)} (${names(c.sheetsLeftNames.filter((l) => l.kind === k).map((l) => l.name))})`);
  if (sheetsLeft.length) left.push(fmt(T.xxSheetsLeft, { ...file1, list: sheetsLeft.join(', ') }));
  const objs = ['chart', 'picture', 'object', 'shape', 'control'].filter((k) => c.objects.get(k)).map((k) => plural(c.objects.get(k), T['xxObjOne_' + k], T['xxObj_' + k]));
  if (c.comments) objs.push(plural(c.comments, T.xxObjOne_comment, T.xxObj_comment));
  if (objs.length) left.push(fmt(T.xxObjects, { ...file1, list: objs.join(', ') }));
  if (c.macros) left.push(fmt(T.xxMacros, file1));
  if (c.externalLinks) left.push(fmt(c.externalLinks === 1 ? T.xxExternalOne : T.xxExternal, { ...file1, n: num(c.externalLinks) }));
  if (c.ddeLinks) left.push(fmt(c.ddeLinks === 1 ? T.xxDdeOne : T.xxDde, { ...file1, n: num(c.ddeLinks) }));
  const rules = [];
  if (c.condFormats) rules.push(plural(c.condFormats, T.xxRuleOne_cf, T.xxRule_cf));
  if (c.validations) rules.push(plural(c.validations, T.xxRuleOne_dv, T.xxRule_dv));
  if (c.filters) rules.push(plural(c.filters, T.xxRuleOne_filter, T.xxRule_filter));
  if (c.pivots) rules.push(plural(c.pivots, T.xxRuleOne_pivot, T.xxRule_pivot));
  if (c.dataConnections) rules.push(plural(c.dataConnections, T.xxRuleOne_conn, T.xxRule_conn));
  for (const [k, x] of c.parts) rules.push(plural(x, T['xxPartOne_' + k], T['xxPart_' + k] || T['xxPartOne_' + k]));
  if (rules.length) left.push(fmt(T.xxRules, { ...file1, list: rules.join(', ') }));
  if (c.unknown.size) { const n = [...c.unknown.values()].reduce((a, x) => a + x, 0), kinds = [...c.unknown.keys()].sort((a, b) => a - b).map((t) => '0x' + t.toString(16).toUpperCase().padStart(4, '0')); left.push(fmt(n === 1 ? T.xxUnknownOne : T.xxUnknown, { ...file1, n: num(n), list: kinds.slice(0, 10).join(', ') + (kinds.length > 10 ? fmt(T.xxAndMore, { n: num(kinds.length - 10) }) : '') })); }
  if (c.damaged) left.push(fmt(c.damaged === 1 ? T.xxDamagedOne : T.xxDamagedRecords, { ...file1, n: num(c.damaged) }));
  if (c.rich) left.push(fmt(c.rich === 1 ? T.xxRichOne : T.xxRich, { ...file1, n: num(c.rich) }));
  if (c.phonetic) left.push(fmt(c.phonetic === 1 ? T.xxPhoneticOne : T.xxPhonetic, { ...file1, n: num(c.phonetic) }));
  if (c.formatsUnknown) left.push(fmt(c.formatsUnknown === 1 ? T.xxFormatsOne : T.xxFormats, { ...file1, n: num(c.formatsUnknown) }));
  if (c.notNumbers) left.push(fmt(c.notNumbers === 1 ? T.xxNotNumberOne : T.xxNotNumbers, { ...file1, n: num(c.notNumbers) }));
  if (c.propsUnread) left.push(fmt(c.propsUnread === 1 ? T.xxPropsOne : T.xxProps, { ...file1, n: num(c.propsUnread) }));
  const namesLeft = [...c.namesLeft.values()].reduce((a, x) => a + x, 0);
  if (namesLeft) left.push(fmt(namesLeft === 1 ? T.xxNamesOne : T.xxNames, { ...file1, n: num(namesLeft), why: [...c.namesLeft].map(([k, x]) => `${T['xxWhy_' + k] || T.xxWhy_damaged} (${num(x)})`).join('; ') }));
  if (c.linksLeft) left.push(fmt(c.linksLeft === 1 ? T.xxLinksOne : T.xxLinks, { ...file1, n: num(c.linksLeft) }));
  if (c.linksUnsafe) left.push(fmt(c.linksUnsafe === 1 ? T.xxUnsafeOne : T.xxUnsafe, { ...file1, n: num(c.linksUnsafe) }));
  if (c.namedStyles) left.push(fmt(c.namedStyles === 1 ? T.xxStylesOne : T.xxStyles, { ...file1, n: num(c.namedStyles) }));
  if (c.renamed.length) left.push(fmt(T.xxRenamed, { ...file1, list: c.renamed.slice(0, 5).map((r) => `“${short(r.from)}” → “${r.to}”`).join(', ') + (c.renamed.length > 5 ? fmt(T.xxAndMore, { n: num(c.renamed.length - 5) }) : '') }));
  if (c.splits) left.push(fmt(T.xxSplits, { ...file1, n: num(c.splits) }));
  if (c.shownFirst) left.push(fmt(T.xxShownFirst, { ...file1, name: book.sheets[0].name }));
  if (c.textCut) left.push(fmt(T.xxTextCut, { ...file1, n: num(c.textCut) }));
  if (c.textDamaged || c.stringsCut || c.badStrings) left.push(fmt(T.xxTextDamaged, { ...file1, n: num((c.textDamaged || 0) + (c.stringsCut || 0) + (c.badStrings || 0)) }));
  if (objs.length || rules.length || c.macros || c.sheetsLeft.size) left.push(T.xxSaveAs);
  // also note
  if (c.xfExt) info.push(fmt(T.xxColours, file1));
  if (c.localDates) info.push(fmt(c.localDates === 1 ? T.xxLocalDatesOne : T.xxLocalDates, { ...file1, n: num(c.localDates) }));
  if (c.linksFile) info.push(fmt(c.linksFile === 1 ? T.xxFileLinksOne : T.xxFileLinks, { ...file1, n: num(c.linksFile) }));
  if (book.date1904) info.push(fmt(T.xxDate1904, file1));
  const prot = book.sheets.filter((s) => s.protect && s.protect.sheet).length;
  if (prot || book.protect.structure) info.push(fmt(T.xxProtect, file1));
  const hidden = book.sheets.filter((s) => s.state !== 'visible').map((s) => s.name);
  if (hidden.length) info.push(fmt(T.xxHiddenSheets, { ...file1, list: names(hidden) }));
  return { left, info };
}

// a one-line account of a file: sheets, cells and formulas (d: the worker's digest of the workbook)
function summary(file, out, d) {
  const c = d.counts;
  if (d.fake) return fmt(d.fake === 'html' && isXls(file) ? T.xxDoneFakeHtml : T.xxDoneFakeXml, { file, out, kind: kindOf(file, d.fake), sheets: plural(d.sheets.length, T.xxSheetOne, T.xxSheets), cells: plural(d.cells, T.xxCellOne, T.xxCells) });
  const f = !c.formulas ? T.xxNoFormulas : c.kept === c.formulas ? plural(c.formulas, T.xxFormulasAllOne, T.xxFormulasAll) : fmt(T.xxFormulasSome, { kept: num(c.kept), n: num(c.formulas) });
  return fmt(T.xxDone, { file, out, sheets: plural(d.sheets.length, T.xxSheetOne, T.xxSheets), cells: plural(d.cells, T.xxCellOne, T.xxCells), formulas: f });
}

// The notes of a run in their order: when files were not converted, how many were and which were not (three names, the
// rest as a number), then why; then what was left out or changed in the copies, the rest, and the reminder. The status
// line shows the first three (src/common.js run), so a file with no copy is not found only in the list under the results.
function notesOf({ total, missing, refused, lefts, infos }) {
  const list = missing.slice(0, 3).map(short).join(', ') + (missing.length > 3 ? fmt(T.xxAndMore, { n: num(missing.length - 3) }) : '');
  const head = missing.length ? [fmt(T.xxNotAll, { done: num(total - missing.length), n: num(total), list })] : [];
  return [...new Set([...head, ...refused, ...lefts, ...infos, T.xxKeep])];
}

// The preview: the first 20 rows and 12 columns of each sheet as the worker read them back from the copy with the
// engine's .xlsx reader (so it shows what the file holds), as the cells' formats show them; a select picks the sheet.
const colLetter = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
function preview(made) {
  const box = el('section', { class: 'xx-preview', 'aria-label': T.xxPreviewSheet });
  const choices = made.flatMap((m) => m.preview.map((p) => ({ m, p })));
  if (!choices.length) return box;
  // one option per sheet, its name only (at most 31 characters, so it is not cut on a phone); several copies are
  // groups named after the copy
  const opt = (c) => el('option', { value: String(choices.indexOf(c)), title: c.p.sheet }, c.p.sheet);
  const pick = el('select', { id: 'xx-sheet' }, ...(made.length > 1 ? made.map((m) => el('optgroup', { label: m.name }, ...choices.filter((c) => c.m === m).map(opt))) : choices.map(opt)));
  const area = el('div', { class: 'xx-area' });
  if (choices.length > 1) box.append(el('label', { class: 'cx-wrap' }, T.xxPreviewSheet, ' ', pick));
  box.append(area);
  const draw = () => {
    const { m, p } = choices[+pick.value], rows = p.rows;
    const width = Math.max(1, ...rows.map((r) => r.cells.length));
    const said = fmt(T.xxPreview, { out: m.name, sheet: p.sheet, from: rows.length ? num(rows[0].row) : '0', to: rows.length ? num(rows[rows.length - 1].row) : '0', col: colLetter(width - 1) });
    const head = el('tr', {}, el('td', {}, ''), ...Array.from({ length: width }, (_, j) => el('th', { scope: 'col' }, colLetter(j))));
    let cut = false;
    const body = rows.map((r) => el('tr', {}, el('th', { scope: 'row' }, String(r.row)), ...Array.from({ length: width }, (_, j) => { const x = r.cells[j]; if (x && x.cut) cut = true; return el('td', x && x.f ? { class: 'xx-f' } : {}, x ? `${x.f ? 'ƒ ' : ''}${x.w}${x.cut ? '…' : ''}` : ''); })));
    const scroller = el('div', { class: 'xx-scroll', tabindex: '0', role: 'region', 'aria-label': said }, el('table', { class: 'xx-table' }, el('thead', {}, head), el('tbody', {}, ...body)));
    const wide = el('p', { class: 'hint xx-wide', hidden: '' }, T.xxPreviewWide);
    area.replaceChildren(el('p', { class: 'hint' }, said + (rows.some((r) => r.cells.some((x) => x && x.f)) ? ' ' + T.xxFormulaMark : '') + (cut ? ' ' + T.xxPreviewCut : '')), wide, scroller);
    const check = () => { wide.hidden = scroller.scrollWidth <= scroller.clientWidth + 1; };
    new ResizeObserver(check).observe(scroller);
    requestAnimationFrame(check);
  };
  pick.addEventListener('change', draw);
  draw();
  // a closed select shows its option on one line: a name wider than the box (31 wide letters on a phone) is shortened in
  // the middle to fit, measured as drawn; the whole name is the option's title and is in the line above the table
  const fit = () => {
    const room = pick.clientWidth - 40;
    if (room <= 0) return;
    const ctx = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(pick);
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    for (const o of pick.options) {
      const full = o.title;
      let t = full;
      for (let keep = full.length - 1; ctx.measureText(t).width > room && keep > 2; keep--) t = `${full.slice(0, Math.ceil(keep / 2))}…${full.slice(full.length - Math.floor(keep / 2))}`;
      if (o.text !== t) o.text = t;
    }
  };
  new ResizeObserver(fit).observe(pick);
  return box;
}

const NAME = (stem, used) => { let n = `${stem}.xlsx`; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${stem}-${i}.xlsx`; used.add(n.toLowerCase()); return n; };

// the progress line: file i of n, then the sheet and the cells read or written
function said(f, i, n, p) {
  const head = fmt(T.xxWorking, { file: f.name, i: num(i), n: num(n) });
  if (!p) return head;
  if (p.phase === 'read' && p.total !== undefined) return `${head} ${fmt(T.xxReadingBytes, { done: num(p.done), total: num(p.total), cells: num(p.cells) })}`;
  if (p.phase === 'read') return `${head} ${fmt(T.xxReadingAt, { sheet: num(p.sheet), sheets: num(p.sheets), cells: num(p.cells) })}`;
  return `${head} ${fmt(T.xxWritingAt, { sheet: num(p.sheet), sheets: num(p.sheets), done: num(p.done), total: num(p.total) })}`;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const made = [], missing = [], refused = [], used = new Set(), lefts = [], infos = []; // missing: the names of the files without a copy, refused: why
  const refuse = (f, why) => { missing.push(f.name); refused.push(why); };
  let toTable; // the link to XML to Excel, when a file is XML of another kind and nothing was converted
  try {
    for (const [i, f] of files.entries()) {
      const show = (p) => { const t = said(f, i + 1, files.length, p); busy(t); setStatus(t); if (p && p.phase === 'write') progress(p.done + 1, p.total + 1); else if (p && p.total) progress(p.done, p.total); };
      show(null);
      if (f.size > MAX_BYTES) { refuse(f, fmt(T.xxBig, { file: f.name, mib: num(MAX_BYTES / 1048576) })); continue; }
      const r = await work({ type: 'read', file: f }, show);
      if (r.error === 'stopped') throw new UserError(made.length ? fmt(T.xxStoppedAfter, { n: num(made.length) }) : T.xxStopped);
      if (r.error === 'engine') throw new UserError(T.xxNoEngine);
      if (r.error) { if (r.error === 'failed') console.warn(r.detail); if (isOtherXml(r)) toTable = { href: `/${document.documentElement.lang || 'en'}/xml-to-excel/`, text: T.xxXmlLink }; refuse(f, await refusal(f, r)); continue; }
      const d = r.digest;
      const out = NAME(baseName(f.name), used);
      const s = d.fake ? fakeSentences(f.name, d) : sentences(f.name, d);
      const inFile = s.left.length ? [fmt(d.fake ? T.xxFileHeadFake : T.xxFileHead, { file: f.name, out, kind: d.fake ? kindOf(f.name, d.fake) : '' }), ...s.left, T.xxKeep] : [];
      const w = await work({ type: 'write', notes: inFile, notesSheet: sheetBox.checked && s.left.length > 0 }, show);
      if (w.error === 'stopped') throw new UserError(made.length ? fmt(T.xxStoppedAfter, { n: num(made.length) }) : T.xxStopped);
      if (w.error === 'engine') throw new UserError(T.xxNoEngine);
      if (w.error) { console.warn(w.detail); refuse(f, fmt(w.error === 'memory' ? T.xxMemory : T.xxWriteFailed, { file: f.name })); continue; }
      const a = addDownload(w.blob, out);
      a.parentElement.append(el('p', { class: 'sl-result' }, summary(f.name, out, d) + (s.left.length && sheetBox.checked ? ' ' + T.xxSheetAdded : '')));
      made.push({ name: out, blob: w.blob, preview: w.preview || [] });
      lefts.push(...s.left); infos.push(...s.info);
    }
  } finally { unbusy(); }
  if (!made.length) throw new UserError(refused.join(' ') || T.xxNothing, undefined, toTable);
  document.getElementById('output').append(preview(made));
  for (const x of notesOf({ total: files.length, missing, refused, lefts, infos })) note(x);
  if (made.length > 1) await zipAndDownload(made, `${baseName(files[0].name)}-xlsx.zip`, note);
}));
