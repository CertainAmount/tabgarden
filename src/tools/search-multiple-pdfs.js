import { T, el, fmt, filePicker, run, addDownload, afterLoad, preloadZip, zipBlob, UserError } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { libUrl } from '../pdf-preview.js';
import { prepareTerms, LIMITS as MATCH } from '../pdf-search.js';
import { LIMITS as READ } from '../pdf-search-read.js';
import { csvFormula } from '../safe-out.js';

// Search Text in Multiple PDFs. The person picks PDFs (or a folder); a worker (src/pdf-search-worker.js, with this site's
// PDF.js running inside it) opens each file once to count its pages and to see whether it can be read (locked, damaged,
// over a limit). Start sends the readable files and the words to the same worker, which reads each page's text, finds
// every word in one pass (src/pdf-search.js) and sends each page's counts, the first finds with the text around them and
// the rows of matches.csv. Both steps show counted progress and have Stop (src/heavy.js); Stop during the search keeps
// what was found. Every value from a file reaches the page as text (textContent through el()), never as HTML. The words
// and the file names stay in this page: not in its address, not in a request.
const num = (n) => Number(n).toLocaleString('en-US');
const noun = (n, key) => { const [one, many] = T[key].split('|'); return `${num(n)} ${n === 1 ? one : many}`; };
const QUIET = 120000;
// files chosen at once; pages of all files together; rows of matches.csv and its bytes; finds of one file shown with
// their text; file groups and table rows drawn (the rest is in the CSV files). Measured: research/search-multiple-pdfs/
// limits.csv (SOURCES.md).
export const LIMITS = { files: 5000, pages: 200000, rows: 200000, csvBytes: 64 << 20, shownPerFile: 20, groups: 200, tableRows: 200, words: 20000 };
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);
const LIB = { pdf: libUrl('../vendor/pdfjs/pdf.min.mjs'), worker: libUrl('../vendor/pdfjs/pdf.worker.min.mjs'), cmaps: libUrl('../vendor/pdfjs/cmaps/'), cantoo: libUrl('../vendor/cantoo-pdf-lib.esm.min.js') };
// the worker imports PDF.js as soon as it starts (warm, at idle time), from the addresses the page's import map gives
// (a worker has no import map: they go in its address, which holds nothing of the files or the words)
const workerUrl = (import.meta.resolve ? import.meta.resolve('../pdf-search-worker.js') : new URL('../pdf-search-worker.js', import.meta.url).href) + '?pdf=' + encodeURIComponent(LIB.pdf) + '&worker=' + encodeURIComponent(LIB.worker);
const jobs = workerJobs(workerUrl, { quiet: QUIET });
if (!saveData) afterLoad(() => jobs.warm());
preloadZip(); // the ZIP writer of the two CSV files, fetched at idle time (so it is there once offline)
let current = null; // { files, scanning, ctrl, slots: [{ name, file, pages, copy } | { name, refused: { status, why } }], line, stopped, other }
let searching = null; // the AbortController of the search running

// ---------- where each file came from (the folder button) ----------
const paths = new WeakMap();
const nameOf = (f) => paths.get(f) || f.webkitRelativePath || f.name;
const input = document.getElementById('file');
let folderOther = null; // { count, names } of the files of the last folder that are not PDFs
const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const folderInput = el('input', { id: 'smp-folder', class: 'vh', type: 'file', webkitdirectory: '', multiple: '' });
document.getElementById('drop').append(el('label', { class: 'btn picker smp-folder' }, T.smpFolder, folderInput));
folderInput.addEventListener('change', () => {
  const all = [...folderInput.files].sort((a, b) => (a.webkitRelativePath < b.webkitRelativePath ? -1 : a.webkitRelativePath > b.webkitRelativePath ? 1 : 0));
  folderInput.value = '';
  if (!all.length) return;
  const pdfs = all.filter(isPdf), other = all.filter((f) => !isPdf(f));
  folderOther = other.length ? { count: other.length, names: other.slice(0, 5).map((f) => f.webkitRelativePath || f.name) } : null;
  const dt = new DataTransfer();
  for (const f of pdfs) { paths.set(f, f.webkitRelativePath || f.name); dt.items.add(f); }
  if (!pdfs.length) { drawNoPdf(); return; }
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
});
const fileList = document.getElementById('filelist');
fileList.style.maxHeight = '22rem'; fileList.style.overflowY = 'auto';

// ---------- the choices (drawn once files are chosen) ----------
let words = null, matchCase = null, wholeWord = null, scanBox = null;
function drawChoices() {
  if (words) return;
  words = el('textarea', { id: 'smp-words', rows: '4', maxlength: String(LIMITS.words), spellcheck: 'false', autocomplete: 'off', 'aria-describedby': 'smp-words-hint' });
  matchCase = el('input', { id: 'smp-case', type: 'checkbox' });
  wholeWord = el('input', { id: 'smp-whole', type: 'checkbox' });
  scanBox = el('div', { id: 'smp-scan', 'aria-live': 'polite' });
  opts.replaceChildren(
    el('label', { class: 'smp-words-label', for: 'smp-words' }, T.smpWords), words,
    el('p', { class: 'hint', id: 'smp-words-hint' }, fmt(T.smpWordsHint, { n: num(MATCH.terms) })),
    el('div', { class: 'smp-checks' },
      el('label', { class: 'cx-check smp-check' }, matchCase, el('span', {}, ' ' + T.smpCase)),
      el('label', { class: 'cx-check smp-check' }, wholeWord, el('span', {}, ' ' + T.smpWhole))),
    el('p', { class: 'hint' }, T.smpWholeCjk),
    scanBox);
}
function drawNoPdf() {
  drawChoices();
  scanBox.replaceChildren(el('p', { class: 'cx-err' }, fmt(T.smpFolderNone, { n: noun(folderOther.count, 'smpNounFile'), list: folderOther.names.join(', ') })));
}

// ---------- opening the files (pages, locked, damaged, limits) ----------
const WHY = { unchecked: 'smpUnchecked', 'decrypt-unloaded': 'smpDecryptUnloaded', 'encrypted-big': 'smpEncryptedBig', empty: 'smpEmpty', 'not-pdf': 'smpNotPdf', damaged: 'smpDamaged', encryption: 'smpEncryption', unreadable: 'smpUnreadable', locked: 'smpLocked', 'too-big': 'smpTooBig', 'too-many-pages': 'smpTooManyPages', 'too-many-files': 'smpTooManyFiles', 'total-pages': 'smpTotalPages', time: 'smpTime', crashed: 'smpCrashed', engine: 'smpEngine' };
const STATUS_OF = { locked: 'locked', unchecked: 'over', 'encrypted-big': 'over', 'too-big': 'over', 'too-many-pages': 'over', 'too-many-files': 'over', 'total-pages': 'over' };
const refusal = (name, code, e = {}) => ({ status: STATUS_OF[code] || 'unread', why: fmt(T[WHY[code] || 'smpDamaged'], { file: name, mb: num(READ.bytes / 1000000), mib: num(READ.uncheckedBytes / 1048576), emb: num(READ.encryptedBytes / 1000000), pages: num(e.pages || 0), limit: num(code === 'too-many-pages' ? READ.pages : code === 'total-pages' ? LIMITS.pages : LIMITS.files), minutes: num(QUIET / 60000) }) });

async function scanAll(c) {
  const files = c.files, n = files.length, last = Math.min(n, LIMITS.files);
  // a name twice (files of the same name from two folders dropped together): the second gets " (2)", so the rows differ
  const seen = new Map();
  const slots = c.slots = files.map((f) => { const b = nameOf(f), k = (seen.get(b) || 0) + 1; seen.set(b, k); return { name: k > 1 ? `${b} (${k})` : b, file: f }; });
  for (let k = last; k < n; k++) slots[k].refused = refusal(slots[k].name, 'too-many-files');
  let next = 0, pages = 0;
  while (next < last && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ kind: 'scan', lib: LIB, files: files.slice(next, last), from: next, count: last }, { onProgress: (p) => {
      if (current !== c) return;
      if (p.what === 'file') { if (c.line) c.line.say(fmt(T.smpOpening, { i: num(p.index), n: num(p.count), file: slots[p.index - 1].name }), p.index === 1 || p.index === p.count); return; }
      if (p.what !== 'scanned' || p.index - 1 !== next) return;
      const s = slots[next], sc = p.scan;
      if (sc.error) s.refused = refusal(s.name, sc.error.code, sc.error);
      else if (pages + sc.pages > LIMITS.pages) s.refused = refusal(s.name, 'total-pages');
      else { s.pages = sc.pages; s.copy = sc.copy; pages += sc.pages; }
      next++;
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    // the file being opened ended the worker (or it never started): that file only, then the next ones again
    do { slots[next].refused = refusal(slots[next].name, r.error.code); next++; } while (r.error.code === 'engine' && next < last);
  }
  c.pages = pages;
}

function drawScan() {
  const c = current;
  if (!c) { opts.replaceChildren(); words = null; return; }
  drawChoices();
  if (c.scanning) {
    if (c.line) c.line.end();
    c.line = progressLine({ id: 'smp-progress', stopId: 'smp-stop', stopLabel: T.smpStop, stopClass: 'btn small', boxClass: 'smp-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
    c.line.say(fmt(T.smpOpening, { i: '1', n: num(c.files.length), file: nameOf(c.files[0]) }), true);
    scanBox.replaceChildren(c.line.box);
    return;
  }
  if (c.line) { c.line.end(); c.line = null; }
  if (c.error) { scanBox.replaceChildren(el('p', { class: 'cx-err' }, c.error)); return; }
  const ready = c.slots.filter((s) => s.pages !== undefined), refused = c.slots.filter((s) => s.refused);
  const kids = [];
  if (ready.length) kids.push(el('p', { class: 'hint', id: 'smp-ready' }, fmt(T.smpReady, { files: noun(ready.length, 'smpNounFile'), pages: noun(c.pages, 'smpNounPage'), of: num(c.slots.length) })));
  else kids.push(el('p', { class: 'cx-err', id: 'smp-none' }, T.smpNoneReadable));
  for (const s of refused.slice(0, 20)) kids.push(el('p', { class: 'hint smp-refused' }, s.refused.why));
  if (refused.length > 20) kids.push(el('p', { class: 'hint' }, fmt(T.smpRefusedMore, { n: num(refused.length - 20) })));
  if (c.other) kids.push(el('p', { class: 'hint' }, fmt(T.smpFolderOther, { n: noun(c.other.count, 'smpNounFile'), list: c.other.names.join(', ') + (c.other.count > c.other.names.length ? ', …' : '') })));
  if (refused.some((s) => s.refused.status === 'locked')) kids.push(el('p', { class: 'hint' }, el('a', { href: `/${document.documentElement.lang || 'en'}/unlock-pdf/` }, T.unlockLink)));
  scanBox.replaceChildren(...kids);
}

function choose(files) {
  if (searching) { searching.abort(); jobs.stop(); }
  if (current && current.ctrl) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; folderOther = null; drawScan(); return null; }
  const other = folderOther && files.every((f) => paths.has(f)) ? folderOther : null;
  const c = { files: files.slice(), scanning: true, ctrl: new AbortController(), slots: [], other };
  current = c; drawScan();
  // (the jobs of src/heavy.js count as running and as stopped by Stop: read by the tests)
  c.ready = (async () => {
    try {
      await scanAll(c);
      if (c.ctrl.signal.aborted || c.stopped) { c.stopped = true; throw new UserError(T.smpScanStopped); }
    } catch (e) { c.error = e instanceof UserError ? e.message : T.smpScanFailed; if (!(e instanceof UserError)) console.warn(e); }
    c.scanning = false;
    if (current === c) drawScan(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
const picker = filePicker({ accept: 'application/pdf,.pdf', multiple: true, reorder: false, skipped: T.skippedPdf, onChange: (files) => { for (const f of files) if (!paths.has(f)) folderOther = null; choose(files); } });

// ---------- the search ----------
const STATUS = ['found', 'no-match', 'no-text', 'partly', 'locked', 'unread', 'over', 'not-searched'];
const STATUS_KEY = { found: 'smpStFound', 'no-match': 'smpStNoMatch', 'no-text': 'smpStNoText', partly: 'smpStPartly', locked: 'smpStLocked', unread: 'smpStUnread', over: 'smpStOver', 'not-searched': 'smpStNotSearched' };
// a file's status after the search, and the words that go with it (the less read comes first: Partly read before
// Found or No match; No match only for a file read to its end)
function statusOf(s) {
  if (s.refused) return s.refused.status;
  const r = s.res;
  if (!r || !r.started) return 'not-searched';
  // (no page read because each is over the letter limit: Over limit, as a file over a limit of its own)
  if (!r.read && (r.overPages || r.loopPages) && !r.failed && !r.ended) return 'over';
  // (pages the page list names that could not be opened, r.missing: not read to its end either)
  if (r.read < s.pages || r.cutPages || r.ended || r.missing) return r.read ? 'partly' : r.ended === 'stopped' ? 'not-searched' : 'unread';
  if (r.noText === s.pages) return 'no-text';
  return r.total ? 'found' : 'no-match';
}
function fileLine(s) {
  const st = statusOf(s), r = s.res, parts = [T[STATUS_KEY[st]]];
  if (s.refused) return [parts[0], s.refused.why];
  if (!r || !r.started) return [parts[0], T.smpNotSearchedWhy];
  const said = [];
  if (r.total) said.push(fmt(T.smpFoundOn, { finds: noun(r.total, 'smpNounFind'), pages: noun(r.pagesWith, 'smpNounPage') }));
  if (st === 'partly' && (r.ended || r.read - r.cutPages < s.pages)) said.push(r.ended === 'stopped' ? fmt(T.smpStoppedAt, { page: num(r.lastPage), pages: num(s.pages) }) : fmt(T.smpReadOf, { read: num(r.read - r.cutPages), pages: num(s.pages) }));
  if (r.failed) said.push(fmt(T.smpFailedPages, { n: noun(r.failed, 'smpNounPage') }));
  if (r.missing) said.push(fmt(T.smpMissingPages, { declared: num(r.declared), pages: num(s.pages), n: noun(r.missing, 'smpNounPage') }));
  if (r.loopPages) said.push(fmt(T.smpLoopPages, { n: num(r.loopPages) }));
  if (r.overPages) said.push(fmt(T.smpOverPages, { n: num(r.overPages), limit: num(READ.pageChars) }));
  if (r.ended && r.ended !== 'stopped') said.push(fmt(T[WHY[r.ended] || 'smpCrashed'], { file: s.name, minutes: num(QUIET / 60000) }));
  if (r.cutPages) said.push(fmt(T.smpCutPages, { n: noun(r.cutPages, 'smpNounPage'), limit: num(READ.pageChars) }));
  if (st === 'no-text') said.push(T.smpNoTextWhy);
  else if (r.noText) said.push(fmt(T.smpSomeNoText, { k: num(r.noText), n: num(s.pages) }));
  if (r.across.some((x) => x)) said.push(fmt(T.smpAcross, { n: num(r.across.reduce((a, b) => a + b, 0)) }));
  if (!s.copy && r.total) said.push(T.smpNoCopy);
  if (r.cmaps) said.push(T.smpCmaps);
  if (st === 'no-match') said.push(T.smpNoMatchWhy);
  return [parts[0], said.join(' ')];
}

async function search(c, terms, s, line, ctrl) {
  const ready = c.slots.map((x, i) => [x, i]).filter(([x]) => x.pages !== undefined);
  const total = ready.reduce((a, [x]) => a + x.pages, 0);
  const T_ = terms.length;
  for (const [x] of ready) x.res = { started: false, counts: new Array(T_).fill(0), across: new Array(T_).fill(0), read: 0, failed: 0, noText: 0, cutPages: 0, overPages: 0, loopPages: 0, missing: 0, declared: null, total: 0, pagesWith: 0, lastPage: 0, shown: [], pageList: [], ended: null };
  const out = { parts: [], rows: 0, bytes: 0, formulas: 0, kept: 0, counted: 0, capped: 0 };
  let next = 0, done = 0, at = null;
  const say = (now) => { if (at) line.say(fmt(T.smpSearching, { done: num(done), total: num(total), i: num(at.k + 1), n: num(ready.length), file: at.x.name, page: num(at.page), pages: num(at.x.pages) }), now); };
  while (next < ready.length && !ctrl.signal.aborted) {
    const batch = ready.slice(next).map(([x, i], k) => ({ file: x.file, index: i, name: x.name, k: next + k }));
    const r = await jobs.work({ kind: 'search', lib: LIB, files: batch.map(({ file, index, name }) => ({ file, index, name })), words: s.words, opts: { matchCase: s.matchCase, wholeWord: s.wholeWord, context: MATCH.context },
      rowsLeft: LIMITS.rows - out.rows, bytesLeft: LIMITS.csvBytes - out.bytes, shownPerFile: LIMITS.shownPerFile, done, total, count: ready.length }, { onProgress: (p) => {
      const b = batch.find((y) => y.index === p.index);
      if (!b) return;
      const x = c.slots[p.index], res = x.res;
      if (p.what === 'file') { res.started = true; at = { k: b.k, x, page: 0 }; say(true); return; }
      if (p.what === 'page') {
        done = p.done; at = { k: b.k, x, page: p.page };
        res.lastPage = p.page;
        if (p.failed) res.failed++;
        else if (p.loop) res.loopPages++;
        else if (p.over) res.overPages++;
        else {
          res.read++;
          if (p.noText) res.noText++;
          if (p.cut) res.cutPages++;
          let any = 0;
          for (let t = 0; t < T_; t++) { res.counts[t] += p.counts[t]; res.across[t] += p.across[t]; any += p.counts[t]; }
          res.total += any; out.counted += any;
          if (any) { res.pagesWith++; if (!x.copy && res.pageList.length < 100) res.pageList.push(p.page); }
          for (const h of p.shown) res.shown.push(h);
          if (p.csv) { out.parts.push(p.csv); out.rows += p.rows; out.bytes += p.csv.length; out.formulas += p.formulas; }
          out.kept += p.rows;
          if (p.capped) out.capped++;
        }
        say(p.page === p.pages && b.k + 1 === ready.length);
        return;
      }
      if (p.what === 'searched') {
        // (a file that opened before and does not now: moved, changed or deleted since)
        if (p.result.error) { if (['too-many-pages', 'locked', 'unchecked', 'encrypted-big'].includes(p.result.error.code)) x.refused = refusal(x.name, p.result.error.code, p.result.error); else res.ended = p.result.error.code; }
        if (p.result.cmaps) res.cmaps = true;
        if (!p.result.error && p.result.missing) { res.missing = p.result.missing; res.declared = p.result.declared; }
        next = b.k + 1;
      }
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') break;
    // the file being searched ended the worker (or it did not start): said on that file, then the next ones
    const cur = at && at.x.res && !at.x.res.ended && next <= at.k ? at.k : next;
    if (cur < ready.length) ready[cur][0].res.ended = r.error.code;
    if (cur < ready.length) ready[cur][0].res.started = true;
    next = cur + 1;
    if (r.error.code === 'engine') for (let k = next; k < ready.length; k++) { ready[k][0].res.ended = 'engine'; ready[k][0].res.started = true; }
    if (r.error.code === 'engine') break;
  }
  // Stop in the middle of a file: that file is Partly read (or Not searched when no page of it was), the next ones are
  // Not searched
  if (ctrl.signal.aborted && at && at.x.res && !at.x.res.ended && at.x.res.read + at.x.res.failed + at.x.res.overPages + at.x.res.loopPages < at.x.pages) at.x.res.ended = 'stopped';
  return { out, stopped: ctrl.signal.aborted, at, total, done };
}

// files.csv: one row a file, in the order chosen, with the count of each word; the notes of the screen are in its last
// column (a file is shared without the page)
function filesCsv(c, terms) {
  const cell = (v) => { const t = String(v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  let formulas = 0;
  const rows = [['file', 'status', 'pages', 'pages searched', 'pages without text', ...terms.map((t) => t.typed), 'found over a line break', 'note']];
  for (const x of c.slots) {
    const st = statusOf(x), r = x.res, [, note] = fileLine(x);
    rows.push([x.name, T[STATUS_KEY[st]], x.pages ?? '', r ? r.read : 0, r ? r.noText : '', ...terms.map((_, t) => (r && r.started ? r.counts[t] : '')), r ? r.across.reduce((a, b) => a + b, 0) : '', note]);
  }
  const text = rows.map((r) => r.map((v) => { if (typeof v === 'string' && v && csvFormula(v)) formulas++; return cell(v); }).join(',')).join('\r\n') + '\r\n';
  return { blob: new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), text], { type: 'text/csv;charset=utf-8' }), formulas };
}

// ---------- the result on the page ----------
function view(c, terms) {
  const box = el('div', { class: 'smp-view', id: 'smp-view' });
  const slots = c.slots;
  if (terms.length > 1) {
    const rows = slots.filter((x) => x.res && x.res.started).slice(0, LIMITS.tableRows);
    const sum = terms.map((_, t) => slots.reduce((a, x) => a + (x.res ? x.res.counts[t] : 0), 0));
    box.append(el('div', { class: 'cx-table smp-table', role: 'region', 'aria-labelledby': 'smp-grid-cap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
      el('caption', { id: 'smp-grid-cap' }, rows.length < slots.filter((x) => x.res && x.res.started).length ? fmt(T.smpGridSome, { n: num(rows.length) }) : T.smpGrid),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.smpFileHead), ...terms.map((t) => el('th', { scope: 'col' }, clip(t.typed, 40).text)))),
      el('tbody', {}, ...rows.map((x) => el('tr', {}, el('th', { scope: 'row' }, el('bdi', {}, x.name)), ...terms.map((_, t) => el('td', {}, num(x.res.counts[t]))))),
        el('tr', { class: 'smp-sum' }, el('th', { scope: 'row' }, T.smpAllFiles), ...sum.map((v) => el('td', {}, num(v))))))));
  }
  const withFinds = slots.filter((x) => x.res && x.res.total);
  const problems = slots.filter((x) => { const st = statusOf(x); return st !== 'found' && st !== 'no-match'; });
  let groups = 0;
  for (const x of [...withFinds, ...problems]) {
    if (groups++ >= LIMITS.groups) break;
    const [st, said] = fileLine(x);
    const sec = el('section', { class: 'smp-file', 'aria-label': x.name }, el('p', { class: 'smp-name' }, el('bdi', {}, x.name)), el('p', { class: 'smp-state' }, el('strong', {}, st), said ? ' — ' + said : ''));
    const r = x.res;
    if (r && r.shown.length) {
      sec.append(el('div', { class: 'cx-table smp-finds', role: 'region', 'aria-label': fmt(T.smpFindsOf, { file: x.name }), tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.smpPageHead), ...(terms.length > 1 ? [el('th', { scope: 'col' }, T.smpWordHead)] : []), el('th', { scope: 'col' }, T.smpTextHead))),
        el('tbody', {}, ...r.shown.map((h) => el('tr', {}, el('td', {}, num(h.page)), ...(terms.length > 1 ? [el('td', {}, clip(terms[h.term].typed, 40).text)] : []),
          el('td', { class: 'smp-text' }, (h.more[0] ? '…' : '') + h.before, el('mark', {}, h.match), h.after + (h.more[1] ? '…' : ''))))))));
      if (r.total > r.shown.length) sec.append(el('p', { class: 'hint' }, fmt(T.smpMoreInCsv, { n: noun(r.total - r.shown.length, 'smpNounFind') })));
    } else if (r && r.total && !x.copy) sec.append(el('p', { class: 'hint' }, fmt(r.pagesWith > r.pageList.length ? T.smpPagesOnlySome : T.smpPagesOnly, { pages: r.pageList.map(num).join(', '), n: num(r.pagesWith - r.pageList.length) })));
    box.append(sec);
  }
  if (withFinds.length + problems.length > LIMITS.groups) box.append(el('p', { class: 'hint' }, fmt(T.smpGroupsMore, { n: num(withFinds.length + problems.length - LIMITS.groups) })));
  const none = slots.filter((x) => statusOf(x) === 'no-match');
  if (none.length) box.append(el('p', { class: 'hint smp-none' }, fmt(T.smpNoMatchList, { n: noun(none.length, 'smpNounFile'), list: none.slice(0, 20).map((x) => x.name).join(', ') + (none.length > 20 ? fmt(T.smpAndMore, { n: num(none.length - 20) }) : '') })));
  return box;
}

// a table wider than its box scrolls sideways inside it: said under the results while one is
function scrollHint() {
  const hint = document.getElementById('smp-scroll');
  if (hint) hint.hidden = ![...document.querySelectorAll('#smp-view .cx-table')].some((t) => t.scrollWidth > t.clientWidth + 1);
}
addEventListener('resize', scrollHint);
const settings = () => ({ words: words ? words.value : '', matchCase: !!(matchCase && matchCase.checked), wholeWord: !!(wholeWord && wholeWord.checked) });
document.getElementById('run').addEventListener('click', () => run(async () => {
  const files = picker.files;
  if (!files.length) throw new UserError(T.needFiles);
  const s = settings();
  const t = prepareTerms(s.words, { matchCase: s.matchCase });
  if (t.error) throw new UserError(t.error.code === 'terms-many' ? fmt(T.smpTooManyWords, { n: num(t.error.count), limit: num(t.error.limit) }) : fmt(T.smpWordTooLong, { word: clip(t.error.typed, 40).text, n: num(t.error.length), limit: num(t.error.limit) }));
  if (!t.terms.length) throw new UserError(T.smpNoWords);
  if (!current || current.stopped || current.files.length !== files.length || current.files.some((f, i) => f !== files[i])) choose(files);
  const c = current;
  await c.ready;
  if (c.error) throw new UserError(c.error);
  if (!c.slots.some((x) => x.pages !== undefined)) throw new UserError(T.smpNoneReadable);
  const ctrl = (searching = new AbortController());
  const line = progressLine({ id: 'smp-search-progress', stopId: 'smp-search-stop', stopLabel: T.smpStop, stopClass: 'btn small', boxClass: 'smp-busy', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('output').append(line.box);
  let r;
  try { r = await search(c, t.terms, s, line, ctrl); } finally { searching = null; line.end(); }
  const { out } = r;
  // the two CSV files and both in one ZIP (none is saved by itself: the result is on the page)
  const matches = new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), 'file,page,term,text before,match,text after\r\n', ...out.parts], { type: 'text/csv;charset=utf-8' });
  const fc = filesCsv(c, t.terms);
  addDownload(matches, 'matches.csv');
  addDownload(fc.blob, 'files.csv');
  try { const z = await zipBlob([{ name: 'matches.csv', blob: matches }, { name: 'files.csv', blob: fc.blob }]); if (z) addDownload(z, 'pdf-search-results.zip', T.downloadAll); } catch (e) { console.warn(e); }
  const counts = {};
  for (const x of c.slots) { const st = statusOf(x); counts[st] = (counts[st] || 0) + 1; }
  const found = c.slots.filter((x) => x.res && x.res.total).length, searched = c.slots.filter((x) => x.res && x.res.started).length;
  // what is said: first what the result leaves out or may miss, then what is good to know
  const first = [], rest = [];
  if (r.stopped) first.push(fmt(T.smpStopped, { done: num(r.done), total: num(r.total) }));
  // matches.csv short of the finds: its rows, its bytes, or pages with more finds than one page lists (finds of files that
  // do not allow copying have rows without text and count as listed)
  if (out.counted > out.kept) first.push(fmt(out.rows >= LIMITS.rows ? T.smpRowsCut : out.bytes + 4096 >= LIMITS.csvBytes ? T.smpBytesCut : T.smpPageRowsCut, { kept: num(out.kept), all: num(out.counted), limit: num(LIMITS.rows), mib: num(LIMITS.csvBytes / 1048576), page: num(MATCH.pageRows), pages: noun(out.capped, 'smpNounPage') }));
  if ((counts['no-match'] || 0) + found) rest.push(T.smpNoMatchMeans);
  if (counts['no-text']) rest.push(T.smpNoOcr);
  if (t.merged) rest.push(fmt(T.smpMerged, { n: noun(t.merged, 'smpNounLine') }));
  if (t.empty) rest.push(fmt(T.smpEmptyWords, { n: noun(t.empty, 'smpNounLine') }));
  if (out.formulas + fc.formulas) rest.push(fmt(T.smpFormula, { n: num(out.formulas + fc.formulas) }));
  rest.push(T.smpShownAs);
  const list = STATUS.filter((k) => counts[k]).map((k) => `${T[STATUS_KEY[k]]} ${num(counts[k])}`).join(', ');
  const skipped = c.other ? fmt(T.smpSkippedCount, { n: num(c.other.count) }) : '';
  const pagesSearched = c.slots.reduce((a, x) => a + (x.res ? x.res.read : 0), 0); // (= the column pages searched of files.csv; r.done counts the pages gone through, read or not)
  const summary = fmt(T.smpSummary, { finds: noun(out.counted, 'smpNounFind'), found: num(found), files: noun(c.slots.length, 'smpNounFile'), pages: num(pagesSearched), list: list + skipped, searched: num(searched) });
  const notes = el('ul', { class: 'notes smp-notes' }, ...[...first, ...rest].map((x) => el('li', {}, x)));
  document.getElementById('output').append(view(c, t.terms), el('p', { class: 'hint', id: 'smp-scroll', hidden: '' }, T.smpScroll), notes);
  scrollHint();
  return { say: (n) => (n > 1 ? fmt(T.smpRunN, { n: num(n) }) + ' ' : '') + summary, kind: 'ok' };
}, { autoSave: false }));
