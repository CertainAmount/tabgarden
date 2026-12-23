import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { LIMITS as BOOK } from '../epub-read.js';
import { LIMITS as MERGE, CHECKS, LEFT_NAMES, validLanguage, bookName } from '../epub-merge.js';

// Merge EPUB. The person adds two or more EPUB files; a worker (src/epub-worker.js, with src/epub-read.js) reads each
// one for the list: its cover picture, title, authors, chapters and contents, and anything that keeps it out of the
// merge (DRM, not an EPUB, over a limit), said in the list before Merge is pressed. The order is the list's (Up and
// Down, or the keyboard on those buttons). The merged book's title, authors, language and cover are filled in from the
// books and can be changed; the merged contents are shown as a tree before merging. Merge runs in the same worker
// (src/epub-merge.js) with a counted line and Stop (a stopped merge gives no file), then the file is read back and the
// six checks of it are said, with the merged contents read back from its nav.xhtml in a table. Everything from a book
// reaches the page as text (textContent through el()) or as a picture's Blob address in <img>; no HTML of a book is
// put in the page.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000, MiB = 1048576, GiB = 1073741824;
const SHOW = 300, ROWS = 200, QUIET = 120000, CELL = 160, OUT_BOOKS = 50, OUT_KINDS = 12;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../epub-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a book not merged, in words: the reader's or the worker runner's code
const WHY = { empty: 'meEmpty', 'too-big': 'meTooBig', 'not-epub': 'meNotEpub', drm: 'meDrm', 'zip-encrypted': 'meZipEncrypted', damaged: 'meDamaged', 'no-opf': 'meNoOpf', entries: 'meEntries',
  'part-big': 'mePartBig', 'xml-big': 'meXmlBig', unreadable: 'meUnreadable', time: 'meTime', crashed: 'meCrashed', engine: 'meEngine', stopped: 'meNotReadStop', 'no-chapters': 'meNoChapters', 'obscured-content': 'meObscuredContent',
  books: 'meOverBooks', input: 'meOverInput', unpacked: 'meOverUnpacked', outEntries: 'meOverFiles', entry: 'meOverEntry', out: 'meOverOut', toc: 'meOverToc' };
const why = (code, limit) => fmt(T[WHY[code] || 'meDamaged'], { mb: num((limit || 0) / MB), mib: num((limit || 0) / MiB), gib: num((limit || 0) / GiB), limit: num(limit || 0), minutes: num(QUIET / 60000) });

// File -> { read, error, thumb, meta, url } (read once; a File chosen twice is one entry)
const books = new Map();
let current = null; // { files, reading, ctrl, line, stopped }
let edited = { title: false, authors: false, language: false, cover: false };
let saving = null;
const order = () => (current ? current.files : []); // (the list's order: each change of the list chooses again)

function entry(file) {
  let e = books.get(file);
  if (!e) { e = { file, read: null, error: null, thumb: el('span', { class: 'fthumb', 'aria-hidden': 'true' }), meta: el('span', { class: 'fmeta' }), url: null }; books.set(file, e); }
  return e;
}
function forget(files) {
  const keep = new Set(files);
  for (const [f, e] of books) if (!keep.has(f)) { if (e.url) URL.revokeObjectURL(e.url); books.delete(f); }
}

// which books go into the merge, in order, and why each other one does not: the readers' refusals, then the limits of
// one merge counted down the list (a book past a limit is not merged, and the books after it are still counted)
function plan() {
  const files = order(), rows = [];
  let n = 0, input = 0, unpacked = 0, entries = 5, toc = 0;
  const seen = new Map();
  files.forEach((f, k) => {
    const e = entry(f), r = e.read;
    const row = { file: f, e, index: k + 1, ok: false, code: null, limit: 0, same: 0 };
    rows.push(row);
    if (e.error) { row.code = e.error.code; row.limit = e.error.limit; return; }
    if (!r) { row.code = current && current.stopped ? 'stopped' : null; return; }
    if (!r.chapters) { row.code = 'no-chapters'; return; }
    if (seen.has(r.key)) row.same = seen.get(r.key); else seen.set(r.key, k + 1);
    const over = r.largest > MERGE.entry ? ['entry', MERGE.entry] : n + 1 > MERGE.books ? ['books', MERGE.books] : input + f.size > MERGE.input ? ['input', MERGE.input] : unpacked + r.unpacked > MERGE.unpacked ? ['unpacked', MERGE.unpacked] : entries + r.files > MERGE.outEntries ? ['outEntries', MERGE.outEntries] : toc + r.tocEntries + 1 > MERGE.toc ? ['toc', MERGE.toc] : null;
    if (over) { row.code = over[0]; row.limit = over[1]; return; }
    n++; input += f.size; unpacked += r.unpacked; entries += r.files; toc += r.tocEntries + 1; // (+ 1: the book's own line)
    row.ok = true;
  });
  return rows;
}

// the line under each book's name in the list: a book that was read (same: the place of the same book above it)
function bookLine(r, same) {
  const bits = [r.title ? clip(r.title, 80).text : T.meNoTitle];
  if (r.authors.length) bits.push(fmt(T.meBy, { authors: clip(r.authors.join(', '), 60).text }));
  bits.push(fmt(r.chapters === 1 ? T.meChapter1 : T.meChapters, { n: num(r.chapters) }));
  if (r.epub2) bits.push(T.meEpub2);
  if (r.fixed) bits.push(T.meFixedShort);
  if (r.pictureOver) bits.push(fmt(T.meCoverBig, { mib: num(BOOK.cover / 1048576) })); // (its cover is not shown in the list; it is still merged)
  if (r.counts.obfuscated) bits.push(r.counts.obfuscated === 1 ? T.meObfShort1 : fmt(T.meObfShort, { n: num(r.counts.obfuscated) }));
  if (same) bits.push(fmt(T.meSame, { n: num(same) }));
  return bits.join(' · ');
}
function describe(rows) {
  for (const row of rows) {
    const { e } = row, r = e.read;
    let text, warn = false;
    if (row.code) { text = why(row.code, row.limit); warn = true; }
    else if (!r) text = T.meWaiting;
    else text = bookLine(r, row.same);
    e.meta.textContent = text;
    e.meta.title = text;
    e.meta.classList.toggle('warn', warn);
    e.thumb.classList.toggle('none', !!(r && !r.picture) || !!row.code);
    if (r && r.picture && !e.url) {
      e.url = URL.createObjectURL(new Blob([r.picture.bytes], { type: r.picture.type }));
      e.thumb.append(el('img', { class: 'me-thumb', src: e.url, alt: '' }));
      e.thumb.classList.add('drawn');
    }
  }
}

const decorate = (f) => { const e = entry(f); return { thumb: e.thumb, meta: e.meta }; };

// ---------- reading ----------
async function readNew(c) {
  const todo = c.files.filter((f) => { const e = entry(f); return !e.read && !e.error; });
  let next = 0;
  while (next < todo.length && !c.ctrl.signal.aborted) {
    const r = await jobs.work({ type: 'read', files: todo.slice(next), from: next, count: todo.length }, { onProgress: (p) => {
      if (p.what === 'file') { if (c.line) c.line.say(fmt(T.meReading, { i: num(p.index), n: num(p.count), file: p.name }), true); return; }
      if (p.what === 'read') {
        const e = entry(todo[p.index - 1]);
        if (!p.read || p.read.error) e.error = (p.read && p.read.error) || { code: 'damaged' }; else e.read = p.read;
        next = p.index;
        if (current === c) draw();
      }
    } });
    if (!r.error) continue;
    if (r.error.code === 'stopped') { c.stopped = true; break; }
    entry(todo[next]).error = { code: r.error.code };
    next++;
  }
}

// ---------- the options and the preview ----------
let form = null; // the elements of the merged book's details, kept between draws so what was typed stays
function makeForm() {
  const title = el('input', { id: 'me-title', type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const authors = el('input', { id: 'me-authors', type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const language = el('input', { id: 'me-language', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'me-language-hint', maxlength: '35' });
  const cover = el('select', { id: 'me-cover' });
  const grouped = el('input', { id: 'me-toc-grouped', type: 'radio', name: 'me-toc', value: 'grouped', checked: true });
  const flat = el('input', { id: 'me-toc-flat', type: 'radio', name: 'me-toc', value: 'flat' });
  title.addEventListener('input', () => { edited.title = true; });
  authors.addEventListener('input', () => { edited.authors = true; });
  language.addEventListener('input', () => { edited.language = true; });
  cover.addEventListener('change', () => { edited.cover = true; });
  for (const x of [grouped, flat]) x.addEventListener('change', () => drawPreview());
  const box = el('fieldset', { class: 'me-book' }, el('legend', {}, T.meBookLegend),
    el('label', { class: 'cx-wrap' }, T.meTitle, ' ', title),
    el('label', { class: 'cx-wrap' }, T.meAuthors, ' ', authors),
    el('label', { class: 'cx-wrap' }, T.meLanguage, ' ', language), el('p', { class: 'hint', id: 'me-language-hint' }, T.meLanguageHint),
    el('label', { class: 'cx-wrap' }, T.meCover, ' ', cover));
  const toc = el('fieldset', { class: 'me-toc' }, el('legend', {}, T.meTocLegend),
    el('label', { class: 'cx-check' }, grouped, el('span', {}, T.meTocGrouped)),
    el('label', { class: 'cx-check' }, flat, el('span', {}, T.meTocFlat)));
  return { title, authors, language, cover, grouped, flat, box, toc, preview: el('div', { id: 'me-preview', class: 'me-preview' }) };
}

function fill(rows) {
  const ok = rows.filter((r) => r.ok);
  const first = ok[0] && ok[0].e.read;
  if (!edited.title) form.title.value = first ? first.title || ok[0].file.name.replace(/\.epub$/i, '') : '';
  if (!edited.authors) { const all = []; const seen = new Set(); for (const r of ok) for (const a of r.e.read.authors) { const k = a.toLowerCase(); if (!seen.has(k)) { seen.add(k); all.push(a); } } form.authors.value = all.join('; '); }
  if (!edited.language) form.language.value = first ? first.language : '';
  // the cover: a book's cover picture (kept by the book's File, so a move in the list keeps the choice), or none
  const was = edited.cover ? form.cover.value : null;
  const choices = ok.filter((r) => r.e.read.hasCover);
  form.cover.replaceChildren(...choices.map((r) => el('option', { value: String(r.index) }, fmt(T.meCoverOf, { i: num(r.index), title: clip(r.e.read.title || r.file.name, 60).text }))), el('option', { value: '0' }, T.meCoverNone));
  const keep = was !== null && [...form.cover.options].some((o) => o.value === was);
  form.cover.value = keep ? was : choices.length ? String(choices[0].index) : '0';
}

// the merged contents as a tree, built the way src/epub-merge.js builds it
function tocOf(rows, mode) {
  const ok = rows.filter((r) => r.ok);
  const label = (r) => r.e.read.title || r.file.name.replace(/\.epub$/i, '');
  if (mode === 'flat') return ok.flatMap((r) => (r.e.read.toc.length ? r.e.read.toc : [{ label: label(r), kids: [] }]));
  return ok.map((r) => ({ label: label(r), kids: r.e.read.toc, book: true }));
}
function drawPreview(rows = plan()) {
  if (!form) return;
  const list = tocOf(rows, form.flat.checked ? 'flat' : 'grouped');
  let shown = 0, total = 0;
  const count = (l) => { const todo = [...l]; while (todo.length) { const x = todo.pop(); total++; for (const k of x.kids) todo.push(k); } };
  count(list);
  // without recursion: a stack of lists still to draw, each into its <ol>
  const top = el('ol', { class: 'me-tree' });
  const stack = [[list, top, 0]];
  while (stack.length && shown < SHOW) {
    const f = stack[stack.length - 1];
    if (f[2] >= f[0].length) { stack.pop(); continue; }
    const x = f[0][f[2]++];
    shown++;
    const li = el('li', x.book ? { class: 'me-booknode' } : {}, el('span', {}, clip(x.label || '…', CELL).text));
    f[1].append(li);
    if (x.kids.length) { const ol = el('ol', {}); li.append(ol); stack.push([x.kids, ol, 0]); }
  }
  form.preview.replaceChildren(
    el('h2', { id: 'me-preview-head' }, fmt(total === 1 ? T.mePreview1 : T.mePreview, { n: num(total) })),
    el('div', { class: 'me-treebox', role: 'region', 'aria-labelledby': 'me-preview-head', tabindex: '0' }, top),
    ...(total > shown ? [el('p', { class: 'hint', id: 'me-preview-more' }, fmt(T.mePreviewMore, { n: num(total - shown) }))] : []));
}

// what will happen to the books, before Merge: the books not merged, then notes about the ones merged
function notesBefore(rows) {
  const ok = rows.filter((r) => r.ok), out = [];
  for (const r of rows) if (r.code) out.push(el('li', { class: 'cx-err' }, `${r.file.name}: ${why(r.code, r.limit)}`));
  const sum = (k) => ok.reduce((a, r) => a + (r.e.read.counts[k] || 0), 0);
  const nBooks = (f) => ok.filter(f).length;
  if (sum('obfuscated')) out.push(el('li', {}, fmt(T.meNoteObf, { n: num(sum('obfuscated')) })));
  const leaves = ok.reduce((a, r) => a + r.e.read.leaves, 0);
  if (leaves) out.push(el('li', {}, fmt(T.meNoteLeaves, { n: num(leaves), names: num(LEFT_NAMES), books: num(OUT_BOOKS) })));
  if (nBooks((r) => r.e.read.lost)) out.push(el('li', {}, fmt(T.meNoteLost, { n: num(nBooks((r) => r.e.read.lost)), books: num(OUT_BOOKS) })));
  if (nBooks((r) => r.e.read.fixed)) out.push(el('li', {}, fmt(T.meNoteFixed, { n: num(nBooks((r) => r.e.read.fixed)) })));
  if (nBooks((r) => r.e.read.epub2)) out.push(el('li', {}, fmt(T.meNoteEpub2, { n: num(nBooks((r) => r.e.read.epub2)) })));
  if (nBooks((r) => r.e.read.tocFrom === 'none' || r.e.read.tocFrom === 'empty')) out.push(el('li', {}, fmt(T.meNoteNoToc, { n: num(nBooks((r) => r.e.read.tocFrom === 'none' || r.e.read.tocFrom === 'empty')) })));
  const nt = [...new Set(ok.flatMap((r) => r.e.read.notTested))].filter((x) => x !== 'fixed-layout');
  if (nt.length) out.push(el('li', {}, fmt(T.meNoteNotTested, { list: nt.map((x) => T.meFeature[x] || x).join(', ') })));
  return out;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  const rows = plan();
  describe(rows);
  if (c.reading) {
    if (!c.line) {
      c.line = progressLine({ id: 'me-progress', stopId: 'me-stop', stopLabel: T.meStop, stopClass: 'btn small', boxClass: 'me-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
      c.line.say(fmt(T.meReading, { i: '1', n: num(c.files.filter((f) => !entry(f).read && !entry(f).error).length || 1), file: c.files[0].name }), true);
    }
    if (opts.firstChild !== c.line.box) opts.replaceChildren(c.line.box);
    return;
  }
  if (c.line) { c.line.end(); c.line = null; }
  form ||= makeForm();
  fill(rows);
  drawPreview(rows);
  const ok = rows.filter((r) => r.ok).length;
  const kids = [];
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'me-stopped' }, T.meReadStopped));
  kids.push(el('p', { class: 'hint', id: 'me-ready' }, ok >= 2 ? fmt(T.meWillMerge, { n: num(ok), all: num(rows.length) }) : T.meNeedTwo));
  const notes = notesBefore(rows);
  if (notes.length) kids.push(el('ul', { class: 'me-notes', id: 'me-notes' }, ...notes));
  opts.replaceChildren(el('div', { class: 'me-view', id: 'me-list' }, ...kids), form.box, form.toc, form.preview);
}

async function choose(files) {
  if (saving) saving.abort();
  forget(files);
  if (current && current.reading) { current.ctrl.abort(); jobs.stop(); }
  if (!files.length) { current = null; edited = { title: false, authors: false, language: false, cover: false }; draw(); return; }
  const c = { files: files.slice(), reading: true, ctrl: new AbortController(), stopped: false, line: null };
  current = c;
  draw();
  warm();
  c.ready = (async () => {
    try { await readNew(c); } catch (e) { console.warn(e); }
    if (c.ctrl.signal.aborted) c.stopped = true;
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
filePicker({ accept: 'application/epub+zip', multiple: true, reorder: true, skipped: T.meSkipped, decorate, onChange: (files) => choose(files) });

// ---------- merging ----------
// the six checks of the saved file, in words
function checkLines(check) {
  const total = CHECKS.reduce((a, k) => a + check[k].checked, 0), wrong = CHECKS.reduce((a, k) => a + check[k].wrong, 0);
  const head = wrong ? fmt(T.meCheckWrong, { wrong: num(wrong), total: num(total), list: CHECKS.filter((k) => check[k].wrong).map((k) => T.meCheckName[k]).join('; ') }) : fmt(T.meCheckOk, { total: num(total) });
  return { wrong, head, list: CHECKS.map((k) => fmt(T.meCheckLine, { name: T.meCheckName[k], checked: num(check[k].checked), wrong: num(check[k].wrong) })) };
}
// what was left out or changed, counted by the merge (each count of src/epub-merge.js newSummary said here); files that the
// lines book by book name already are not counted here again, unless there are more books than lines
function leftOut(s) {
  const L = [];
  const add = (n, key, v = {}) => { if (n) L.push(fmt(T[key], { n: num(n), ...v })); };
  const named = (...whys) => (s.left.length > OUT_BOOKS ? 0 : s.left.reduce((a, b) => a + b.kinds.reduce((c, k) => c + (whys.includes(k.why) ? k.n : 0), 0), 0));
  const rest = (n, key, ...whys) => { if (n > named(...whys)) add(n, key); };
  rest(s.obfuscated, 'meLeftObf', 'font');
  add(s.missing, 'meLeftMissing');
  rest(s.extra, 'meLeftExtra', 'extra');
  rest(s.metaInf, 'meLeftMetaInf', 'display', 'marks', 'container', 'meta', 'fontlist');
  rest(s.unsafe, 'meLeftUnsafe', 'unsafe', 'address');
  add(s.renamed, 'meNoteRenamed');
  add(s.spineMissing, 'meLeftSpine');
  add(s.tocDropped, 'meLeftToc');
  add(s.fragments, 'meLeftFragments');
  add(s.tocDeep, 'meLeftDeep', { depth: num(BOOK.depth) });
  add(s.tocCut, 'meLeftCut', { limit: num(BOOK.toc) });
  add(s.rootfiles, 'meLeftRootfiles');
  add(s.signatures, 'meLeftSignatures');
  add(s.guide, 'meLeftGuide');
  add(s.directionDropped, 'meLeftDirection');
  add(s.coverDropped, 'meLeftCovers');
  add(s.languageReplaced, 'meLeftLanguage');
  add(s.durationNotSummed, 'meLeftDuration');
  add(s.mediaClasses, 'meLeftClasses');
  add(s.remote, 'meNoteRemote');
  add(s.caseFixed, 'meNoteCase');
  add(s.dupIds, 'meNoteDupIds');
  add(s.dupNames, 'meNoteDupNames');
  add(s.sameFile, 'meNoteSameFile');
  add(s.spineTwice, 'meLeftSpineTwice');
  add(s.noMimetype, 'meNoteMimetype');
  add(s.epub2, 'meNoteEpub2Done');
  add(s.fixed, s.fixedWhole ? 'meNoteFixedWhole' : 'meNoteFixedDone');
  add(s.ownFonts, s.fontsWhole ? 'meNoteFontsWhole' : 'meNoteFontsNot');
  add(s.noToc, 'meNoteNoTocDone');
  add(s.noCover, 'meNoteNoCoverDone');
  if (!s.covers) L.push(T.meNoCover);
  const nt = s.notTested.filter((x) => x !== 'fixed-layout');
  if (nt.length) L.push(fmt(T.meNoteNotTested, { list: nt.map((x) => T.meFeature[x] || x).join(', ') }));
  return L;
}
// what is left out, book by book: a line for each book that has some, files, details and lists put together by what they are
function leftByBook(list) {
  const LOST = /^(detail|part|list)$/; // (named by what they are; the others are file names)
  const called = (x) => (Object.hasOwn(T.meOutName, x) ? T.meOutName[x] : clip(x, CELL).text);
  const line = (b) => fmt(T.meOutBook, { i: num(b.book), file: clip(b.name, 80).text, list: b.kinds.map((k) => fmt(k.n > k.names.length ? T.meOutKindMore : T.meOutKind, { what: T.meOutWhy[k.why], names: k.names.map((x) => (LOST.test(k.why) ? called(x) : clip(x, CELL).text)).join(', '), more: num(k.n - k.names.length) })).join('; ') });
  const L = list.slice(0, OUT_BOOKS).map(line);
  if (list.length > OUT_BOOKS) {
    // more books than lines: how many there are, and for all of them together how many had each detail or list (their files
    // are counted by leftOut)
    const by = new Map(), more = list.length - OUT_BOOKS;
    let others = false;
    for (const b of list) for (const k of b.kinds) if (LOST.test(k.why)) { for (const x of k.names) by.set(x, (by.get(x) || 0) + 1); others ||= k.n > k.names.length; }
    const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, OUT_KINDS).map(([x, n]) => fmt(T.meOutCount, { what: called(x), n: num(n) }));
    if (others || by.size > OUT_KINDS) top.push(T.meOutOthers);
    L.push(fmt(more === 1 ? T.meOutMore1 : T.meOutMore, { n: num(more) }) + (top.length ? ` ${fmt(T.meOutAll, { all: num(list.length), list: top.join(', ') })}` : ''));
  }
  return L;
}
function contentsTable(rows) {
  const shown = rows.slice(0, ROWS);
  const levelText = (d) => fmt(T.meLevel, { n: num(d) });
  return el('div', { class: 'cx-table me-table', role: 'region', 'aria-labelledby': 'me-rcap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'me-rcap' }, rows.length > ROWS ? fmt(T.meReadBackSome, { n: num(ROWS), total: num(rows.length) }) : fmt(T.meReadBack, { n: num(rows.length) })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.meColLevel), el('th', { scope: 'col' }, T.meColTitle), el('th', { scope: 'col' }, T.meColOpens))),
    el('tbody', {}, ...shown.map((r) => el('tr', {}, el('td', {}, levelText(r.depth)), el('td', {}, clip(r.label, CELL).text), el('td', {}, clip(decodeURIComponentSafe(r.href), CELL).text))))));
}
// what stands under the download, in the order a visitor needs it: one line on the file, what is not in it, what else was
// done, its contents, and the six checks: one folded line when all hold, else before everything but the first line, open
function resultParts(r, name) {
  const s = r.summary, lines = (list) => list.map((x) => el('li', {}, x));
  const out = [el('p', { class: 'sl-result', id: 'me-done' }, fmt(T.meDone, { out: name, books: num(s.books), chapters: num(s.chapters), toc: num(s.toc), files: num(s.files), images: num(s.images), fonts: num(s.fonts), styles: num(s.styles), deflated: num(s.deflated), copied: num(s.copied), stored: num(s.stored) }))];
  const ch = checkLines(r.check), checks = [el('ul', { class: 'me-checks', id: 'me-checks' }, ...lines(ch.list)), el('p', { class: 'hint' }, T.meCheckNot)];
  if (ch.wrong) out.push(el('p', { class: 'cx-err', id: 'me-check' }, ch.head), ...checks);
  if (s.left.length) out.push(el('p', { class: 'hint', id: 'me-out-head' }, T.meOutHead), el('ul', { class: 'me-left', id: 'me-out', 'aria-labelledby': 'me-out-head' }, ...lines(leftByBook(s.left))));
  const left = leftOut(s);
  if (left.length) out.push(el('p', { class: 'hint', id: 'me-left-head' }, T.meLeftHead), el('ul', { class: 'me-left', id: 'me-left', 'aria-labelledby': 'me-left-head' }, ...lines(left)));
  if (r.contents && r.contents.length) {
    out.push(contentsTable(r.contents), el('p', { class: 'hint', id: 'me-scroll', hidden: '' }, T.meScroll));
    if (r.contents.length > ROWS) out.push(el('p', { class: 'hint' }, fmt(T.meReadBackMore, { n: num(r.contents.length - ROWS) })));
  }
  if (!ch.wrong) out.push(el('details', { class: 'me-check', id: 'me-check' }, el('summary', {}, ch.head), ...checks));
  return out;
}
// a table wider than its box scrolls sideways inside it: said under it while it is so
function scrollHint() {
  const box = document.querySelector('#output .me-table'), hint = document.getElementById('me-scroll');
  if (box && hint) hint.hidden = box.scrollWidth <= box.clientWidth + 1;
}
addEventListener('resize', scrollHint);
// the merged book's file name, from the title typed (a value, not a file name): / and \ become _ like the other
// characters a name cannot hold, before fileStem, which takes what is before a slash for a folder ("A/B Test" was
// saved as "B Test.epub", and "Season 1/" as "merged.epub")
const outName = (title) => bookName(title, 'merged');
const decodeURIComponentSafe =(s) =>{ try { return decodeURIComponent(s || ''); } catch { return s || ''; } };

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFiles);
  await c.ready;
  const rows = plan(), ok = rows.filter((r) => r.ok);
  if (ok.length < 2) throw new UserError(T.meNeedTwo);
  const language = form.language.value.trim();
  if (language && !validLanguage(language)) throw new UserError(fmt(T.meBadLanguage, { lang: clip(language, 40).text }));
  const coverAt = Number(form.cover.value) || 0;
  const choices = {
    title: form.title.value, authors: form.authors.value.split(';').map((a) => a.trim()).filter(Boolean), language: language || 'und',
    cover: coverAt ? ok.findIndex((r) => r.index === coverAt) : -1, toc: form.flat.checked ? 'flat' : 'grouped',
    id: `urn:uuid:${crypto.randomUUID()}`, now: new Date(),
  };
  const total = ok.reduce((a, r) => a + r.e.read.files, 0);
  const ctrl = (saving = new AbortController());
  const line = progressLine({ id: 'me-progress', stopId: 'me-stop', stopLabel: T.meStop, stopClass: 'btn small', boxClass: 'me-busy', onStop: () => { ctrl.abort(); jobs.stop(); } });
  document.getElementById('me-list')?.append(line.box);
  line.say(fmt(T.meMerging, { done: '0', total: num(total), b: '1', n: num(ok.length), file: ok[0].file.name }), true);
  let r;
  try {
    r = await jobs.work({ type: 'merge', total, books: ok.map((x) => ({ input: x.file, name: x.file.name })), choices }, { onProgress: (p) => {
      if (p.what === 'file') line.say(fmt(T.meMerging, { done: num(p.done), total: num(p.total), b: num(p.book), n: num(p.books), file: p.name }), p.done === p.total);
      else if (p.what === 'bytes') line.say(fmt(T.meMergingBytes, { done: num(p.done), total: num(p.total), b: num(p.book), n: num(p.books), file: p.name, got: (p.got / MB).toFixed(1), size: (p.size / MB).toFixed(1) }), false);
      else if (p.what === 'write') line.say(T.meWriting, true);
      else if (p.what === 'check') line.say(T.meChecking, true);
    } });
  } finally { saving = null; line.end(); }
  if (r.error) {
    const e = r.error, info = e.info || {};
    if (e.code === 'stopped') throw new UserError(T.meStopped);
    if (e.code === 'limit') throw new UserError(fmt(T.meMergeLimit, { what: why(info.code, info.limit) }));
    if (e.code === 'book') throw new UserError(fmt(T.meMergeBook, { i: num(info.book), file: info.name, what: why(info.error && info.error.code, info.error && info.error.limit) }));
    if (e.code === 'time') throw new UserError(fmt(T.meTimeMerge, { minutes: num(QUIET / 60000) }));
    if (e.code === 'crashed') throw new UserError(T.meCrashedMerge);
    if (e.code === 'engine') throw new UserError(T.meEngineMerge);
    throw new UserError(T.meFailed, info.detail);
  }
  const name = outName(form.title.value || choices.title);
  addDownload(r.blob, name).parentElement.append(...resultParts(r, name));
  scrollHint();
  const wrong = CHECKS.reduce((n, k) => n + r.check[k].wrong, 0);
  note(T.meKeep);
  if (wrong) note(fmt(T.meCheckNote, { n: num(wrong) }));
}));
