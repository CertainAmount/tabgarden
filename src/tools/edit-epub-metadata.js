import { T, el, fmt, filePicker, run, addDownload, afterLoad, UserError, setStatus } from '../common.js';
import { workerJobs, progressLine, clip } from '../heavy.js';
import { LIMITS, CHECKS, PICTURE_TYPES, pictureInfo, validDate, validPosition } from '../epub-edit.js';
import { validLanguage, bookName } from '../epub-merge.js';

// Edit EPUB Metadata. The person chooses one EPUB file; a worker (src/epub-edit-worker.js, with src/epub-edit.js) reads
// it: its details (title, authors, language, publisher, date, description, subjects, rights, series, identifier), its
// cover picture and every file once (counted, with Stop), and anything that keeps it from being edited (DRM, not an
// EPUB, over a limit) is said instead. The details are shown in a form; the cover can be given a new JPEG or PNG
// picture (shown before saving). Save runs in the same worker with a counted line and Stop: only the package document
// (and the cover picture, its cover page, the NCX's copy of the identifier when those change) is written anew; every
// other file keeps its compressed bytes. The file is read back and six checks of it are said, with a table of what
// changed. Everything from the book reaches the page as text (textContent through el(), input values) or as a
// picture's Blob address in <img>; no HTML of the book is put in the page.
const num = (n) => Number(n).toLocaleString('en-US');
const MB = 1000000, MiB = 1048576, GiB = 1073741824, KB = 1000;
const QUIET = 120000, CELL = 200;
const opts = document.getElementById('options');
const saveData = !!(navigator.connection && navigator.connection.saveData);

// ---------- the worker ----------
const jobs = workerJobs(import.meta.resolve('../epub-edit-worker.js'), { quiet: QUIET });
let warmed = false;
const warm = () => { if (!warmed) { warmed = true; jobs.warm(); } };
if (!saveData) afterLoad(warm);

// a book that cannot be edited, in words: the reader's or the worker runner's code
const WHY = { empty: 'emEmpty', 'too-big': 'emTooBig', 'not-epub': 'emNotEpub', drm: 'emDrm', 'zip-encrypted': 'emZipEncrypted', damaged: 'emDamaged', 'no-opf': 'emNoOpf', entries: 'emEntries',
  'part-big': 'emPartBig', 'xml-big': 'emXmlBig', 'opf-encoding': 'emOpfEncoding', unreadable: 'emUnreadable', time: 'emTime', crashed: 'emCrashed', engine: 'emEngine', 'obscured-content': 'emObscuredContent',
  unpacked: 'emOverUnpacked', entry: 'emOverEntry', outEntries: 'emOverFiles', out: 'emOverOut' };
const why = (code, limit) => fmt(T[WHY[code] || 'emDamaged'], { mb: num((limit || 0) / MB), mib: num((limit || 0) / MiB), gib: num((limit || 0) / GiB), limit: num(limit || 0), minutes: num(QUIET / 60000) });
const size = (n) => (n >= MB ? fmt(T.emMB, { n: (n / MB).toFixed(1) }) : fmt(T.emKB, { n: num(Math.max(1, Math.round(n / KB))) }));

let current = null; // { file, read, error, ctrl, line, stopped, form, extra }
let saving = null;
let more = 0; // books chosen at once beyond the first (only the first is opened)

// ---------- the form ----------
function textInput(id, value, extra = {}) { return el('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', value: value || '', ...extra }); }
function makeForm(r) {
  const f = r.fields;
  const F = { authors: [] };
  F.title = textInput('em-title', f.title);
  F.language = textInput('em-language', f.language, { maxlength: '35', 'aria-describedby': 'em-language-hint' });
  F.publisher = textInput('em-publisher', f.publisher);
  F.date = textInput('em-date', f.date, { 'aria-describedby': 'em-date-hint', maxlength: '40' });
  F.rights = textInput('em-rights', f.rights);
  F.subjects = el('textarea', { id: 'em-subjects', rows: '3', spellcheck: 'false', 'aria-describedby': 'em-subjects-hint' });
  F.subjects.value = f.subjects.join('\n');
  F.description = el('textarea', { id: 'em-description', rows: '5' });
  F.description.value = f.description;
  F.series = textInput('em-series', f.series.name);
  F.seriesNumber = textInput('em-series-number', f.series.number, { inputmode: 'decimal', maxlength: '20', 'aria-describedby': 'em-series-hint' });
  F.identifier = textInput('em-identifier', f.identifier, { 'aria-describedby': 'em-identifier-hint' });
  if (r.idLock) F.identifier.readOnly = true;
  const seriesOff = !r.canAddSeries && !f.series.kind;
  if (seriesOff) { F.series.disabled = true; F.seriesNumber.disabled = true; }
  // authors: one row each, Up, Down, Remove; Add author puts an empty row at the end
  F.authorBox = el('div', { class: 'em-authors', id: 'em-authors', role: 'group', 'aria-labelledby': 'em-authors-head' });
  const addRow = (key, name) => {
    const input = textInput('', name, { class: 'em-author', 'aria-label': T.emAuthorName });
    input.removeAttribute('id');
    const row = { key, input };
    const btn = (label, action, fn) => el('button', { type: 'button', class: 'btn small', 'data-action': action, onclick: () => fn(row) }, label);
    row.li = el('div', { class: 'em-author-row' }, input, btn(T.emUp, 'up', (x) => move(x, -1)), btn(T.emDown, 'down', (x) => move(x, 1)), btn(T.emRemove, 'remove', (x) => drop(x)));
    F.authors.push(row);
    return row;
  };
  const label = () => F.authors.forEach((x, k) => { const n = x.input.value.trim() || fmt(T.emAuthorN, { n: num(k + 1) }); x.input.setAttribute('aria-label', fmt(T.emAuthorOf, { n: num(k + 1) })); for (const b of x.li.querySelectorAll('button')) b.setAttribute('aria-label', `${b.textContent}: ${n}`); x.li.querySelector('[data-action=up]').disabled = k === 0; x.li.querySelector('[data-action=down]').disabled = k === F.authors.length - 1; });
  const drawAuthors = (focus) => { F.authorBox.replaceChildren(...F.authors.map((x) => x.li)); label(); if (focus) focus.focus(); changed(); };
  const move = (row, d) => { const i = F.authors.indexOf(row), j = i + d; if (j < 0 || j >= F.authors.length) return; F.authors.splice(i, 1); F.authors.splice(j, 0, row); drawAuthors(row.li.querySelector(`[data-action=${d < 0 ? 'up' : 'down'}]`)); setStatus(fmt(T.emAuthorMoved, { name: row.input.value.trim() || '…', pos: num(j + 1), n: num(F.authors.length) })); };
  const drop = (row) => { const i = F.authors.indexOf(row); F.authors.splice(i, 1); drawAuthors(F.authors[Math.min(i, F.authors.length - 1)]?.input || F.add); };
  for (const a of f.authors) addRow(a.key, a.name);
  F.add = el('button', { type: 'button', class: 'btn small', id: 'em-author-add', onclick: () => { const row = addRow(null, ''); drawAuthors(row.input); } }, T.emAddAuthor);
  F.authorBox.addEventListener('input', () => label());
  drawAuthors(null);
  // the cover: the book's picture (or none), a new one chosen and shown before saving
  F.picture = null;
  F.coverFile = el('input', { id: 'em-cover-file', type: 'file', accept: 'image/jpeg,image/png', hidden: '' });
  F.coverNow = el('div', { class: 'em-cover-now', id: 'em-cover-now' });
  F.coverNew = el('div', { class: 'em-cover-new', id: 'em-cover-new' });
  F.coverSay = el('p', { class: 'hint', id: 'em-cover-said', 'aria-live': 'polite' });
  const pick = el('button', { type: 'button', class: 'btn small', id: 'em-cover-pick', onclick: () => F.coverFile.click() }, r.cover ? T.emCoverPick : T.emCoverAdd);
  F.keep = el('button', { type: 'button', class: 'btn small', id: 'em-cover-keep', hidden: '', onclick: () => setPicture(null) }, r.cover ? T.emCoverKeep : T.emCoverNoAdd);
  if (r.picture) {
    F.url = URL.createObjectURL(new Blob([r.picture.bytes], { type: r.picture.type }));
    const info = r.picture.info;
    F.coverNow.append(el('img', { class: 'em-cover-img', id: 'em-cover-img', src: F.url, alt: T.emCoverAlt }), el('p', { class: 'hint' }, fmt(T.emCoverWas, { type: typeName(r.picture.type), w: info ? num(info.width) : '?', h: info ? num(info.height) : '?', size: size(r.picture.bytes.length) })));
  } else if (r.cover) F.coverNow.append(el('p', { class: 'hint' }, coverBigLine(r.cover)));
  else F.coverNow.append(el('p', { class: 'hint', id: 'em-cover-none' }, T.emCoverNone));
  let turn = 0;
  const setPicture = (file) => (F.pending = choosePicture(file, ++turn));
  const choosePicture = async (file, my) => {
    if (F.newUrl) { URL.revokeObjectURL(F.newUrl); F.newUrl = null; }
    F.picture = null; F.coverNew.replaceChildren(); F.keep.hidden = true; F.coverSay.textContent = ''; F.coverSay.classList.remove('cx-err');
    if (!file) { changed(); return; }
    const refuse = (t) => { if (my !== turn) return; F.coverSay.textContent = t; F.coverSay.classList.add('cx-err'); changed(); };
    if (file.size > LIMITS.picture) return refuse(fmt(T.emPictureBig, { file: file.name, mib: num(LIMITS.picture / MiB) }));
    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return refuse(fmt(T.emPictureUnread, { file: file.name })); }
    const info = pictureInfo(bytes);
    if (!info) return refuse(fmt(T.emPictureNot, { file: file.name }));
    if (!PICTURE_TYPES.includes(info.type) && !(r.cover && r.cover.type === info.type)) return refuse(fmt(T.emPictureType, { file: file.name, type: typeName(info.type) }));
    // the browser decodes the whole picture before it is taken (a file whose header is right but whose pixels are cut
    // off or damaged is refused here)
    const url = URL.createObjectURL(new Blob([bytes], { type: info.type }));
    const img = el('img', { class: 'em-cover-img', id: 'em-cover-new-img', src: url, alt: T.emCoverNewAlt });
    let decoded = true;
    try { await img.decode(); } catch { decoded = false; }
    if (my !== turn) { URL.revokeObjectURL(url); return; }
    if (!decoded) { URL.revokeObjectURL(url); return refuse(fmt(T.emPictureBroken, { file: file.name, type: typeName(info.type) })); }
    F.picture = { file, info };
    F.newUrl = url;
    F.coverNew.append(img);
    F.keep.hidden = false;
    const same = r.cover && r.cover.type === info.type;
    const pages = r.cover ? r.cover.pages.length : 0, users = r.counts.coverUsers || 0;
    F.coverSay.textContent = [fmt(T.emCoverChosen, { file: file.name, type: typeName(info.type), w: num(info.width), h: num(info.height), size: size(file.size) }),
      !r.cover ? T.emCoverWillAdd : same ? T.emCoverWillReplace : fmt(T.emCoverWillNew, { type: typeName(r.cover.type) }),
      pages ? fmt(pages === 1 ? T.emCoverPages1 : T.emCoverPages, { n: num(pages) }) : r.cover && !same ? T.emCoverNoPage : '',
      same && users ? fmt(users === 1 ? T.emCoverUsers1 : T.emCoverUsers, { n: num(users) }) : ''].filter(Boolean).join(' ');
    changed();
  };
  F.coverFile.addEventListener('change', () => { const file = F.coverFile.files[0]; F.coverFile.value = ''; if (file) setPicture(file); });
  F.cover = el('fieldset', { class: 'em-box em-cover', id: 'em-cover' }, el('legend', {}, T.emCoverLegend), el('div', { class: 'em-cover-pics' }, F.coverNow, F.coverNew), el('div', { class: 'em-cover-btns' }, pick, F.keep), F.coverSay, F.coverFile);
  const wrap = (text, input, extra = {}) => el('label', { class: 'cx-wrap', ...extra }, text, ' ', input);
  F.box = el('fieldset', { class: 'em-box em-book', id: 'em-book' }, el('legend', {}, T.emBookLegend),
    wrap(T.emTitle, F.title, { class: 'cx-wrap em-wide' }),
    el('div', { class: 'em-wide em-authors-wrap' }, el('p', { class: 'em-head', id: 'em-authors-head' }, T.emAuthors), F.authorBox, F.add, ...(f.authors.some((a) => a.sortName) ? [el('p', { class: 'hint', id: 'em-sort-hint' }, T.emSortHint)] : [])),
    wrap(T.emLanguage, F.language), el('p', { class: 'hint em-wide', id: 'em-language-hint' }, T.emLanguageHint),
    wrap(T.emPublisher, F.publisher),
    wrap(T.emDate, F.date), el('p', { class: 'hint em-wide', id: 'em-date-hint' }, T.emDateHint),
    el('label', { class: 'em-wide em-area', for: 'em-subjects' }, T.emSubjects), F.subjects, el('p', { class: 'hint em-wide', id: 'em-subjects-hint' }, T.emSubjectsHint),
    el('label', { class: 'em-wide em-area', for: 'em-description' }, T.emDescription), F.description,
    wrap(T.emRights, F.rights, { class: 'cx-wrap em-wide' }),
    wrap(T.emSeries, F.series), wrap(T.emSeriesNumber, F.seriesNumber),
    el('p', { class: 'hint em-wide', id: 'em-series-hint' }, seriesOff ? T.emSeriesEpub2 : f.series.kind === 'calibre' ? T.emSeriesCalibre : f.series.kind === 'both' ? T.emSeriesBoth : T.emSeriesHint),
    wrap(T.emIdentifier, F.identifier, { class: 'cx-wrap em-wide' }),
    el('p', { class: r.idLock ? 'hint em-wide em-warn' : 'hint em-wide', id: 'em-identifier-hint' }, r.idLock ? lockText(r.idLock) : T.emIdentifierHint));
  return F;
}
// the IDPF method's key is made from the identifier (EPUB 3.3, 4.4.3); Adobe's method is not in that section
const lockText = (method) => (method === 'idpf' ? T.emIdentifierLocked : T.emIdentifierLockedAdobe);
// the cover line of a cover larger than is shown (its type, its size and the limit)
// (the picture's size in MiB like its limit, rounded up so one just over it never reads as the limit; 2026-12-10: it was
// in MB, 16.8 MB beside 16 MiB)
const coverBigLine = (cover) => fmt(T.emCoverBig, { type: typeName(cover.type), size: fmt(T.emMiB, { n: num(Math.ceil(((cover.size || 0) / MiB) * 10) / 10) }), mib: num(LIMITS.picture / MiB) });
const typeName = (t) => ({ 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/gif': 'GIF', 'image/webp': 'WebP', 'image/svg+xml': 'SVG' }[t] || t);

// what the form holds now, as editBook takes it
function changesOf(F) {
  return {
    title: F.title.value, authors: F.authors.map((x) => ({ key: x.key, name: x.input.value })), language: F.language.value, publisher: F.publisher.value, date: F.date.value,
    description: F.description.value, subjects: F.subjects.value.split(/\r?\n/), rights: F.rights.value, identifier: F.identifier.value, seriesName: F.series.value, seriesNumber: F.seriesNumber.value,
  };
}
// the line under the form: how many details differ from the book's now
const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// the edited book's file name, from its title (a value, not a file name): / and \ become _ like the other characters
// a name cannot hold, before fileStem, which takes what is before a slash for a folder ("A/B Test" was saved as
// "B Test.epub")
const outName = (title) => bookName(one(title), 'edited');
function differences(c, r) {
  const f = r.fields, n = [];
  for (const k of ['title', 'language', 'publisher', 'date', 'rights', 'identifier']) if (one(c[k]) !== f[k]) n.push(k);
  if (c.description.replace(/\r\n?/g, '\n').trim() !== f.description) n.push('description');
  const authors = c.authors.map((a) => one(a.name)).filter(Boolean);
  if (authors.join('\n') !== f.authors.map((a) => a.name).join('\n') || c.authors.some((a, k) => one(a.name) && a.key !== k)) n.push('authors');
  if (c.subjects.map(one).filter(Boolean).join('\n') !== f.subjects.join('\n')) n.push('subjects');
  if (one(c.seriesName) !== f.series.name || one(c.seriesNumber) !== f.series.number) n.push('series');
  if (current && current.form && current.form.picture) n.push('cover');
  return n;
}
function changed() {
  const c = current;
  if (!c || !c.form || !c.readyLine) return;
  const n = differences(changesOf(c.form), c.read);
  c.readyLine.textContent = n.length ? fmt(n.length === 1 ? T.emWillSave1 : T.emWillSave, { n: num(n.length), list: n.map((k) => T.emField[k]).join(', ') }) : T.emNoChanges;
}

// what is kept as it is and what was not tested, before Save (every count of src/epub-edit.js newSummary that reading
// gives is said here or after saving)
function notesBefore(r) {
  const s = r.counts, out = [];
  const add = (n, key, v = {}) => { if (n) out.push(el('li', {}, fmt(T[key], { n: num(n), ...v }))); };
  add(s.otherTitles, 'emKeptTitles');
  add(s.otherCreators, 'emKeptCreators');
  add(s.contributors, 'emKeptContributors');
  add(s.otherValues, 'emKeptValues');
  add(s.refines, 'emKeptRefines');
  add(s.obfuscated, 'emKeptFonts');
  add(s.signatures, 'emKeptSignatures');
  add(s.extra, 'emNoteExtra');
  add(s.dupNames, 'emNoteDupNames');
  add(s.unsafe, 'emNoteUnsafe');
  add(s.renamed, 'emNoteRenamed');
  if (r.epub2) out.push(el('li', {}, T.emNoteEpub2));
  if (s.notTested.length) out.push(el('li', {}, fmt(T.emNoteNotTested, { list: s.notTested.map((x) => T.emFeature[x] || x).join(', ') })));
  return out;
}

function draw() {
  const c = current;
  if (!c) { opts.replaceChildren(); return; }
  if (c.reading) {
    if (!c.line) {
      c.line = progressLine({ id: 'em-progress', stopId: 'em-stop', stopLabel: T.emStop, stopClass: 'btn small', boxClass: 'em-busy', onStop: () => { if (current === c) { c.ctrl.abort(); jobs.stop(); } } });
      c.line.say(fmt(T.emReading, { i: '0', n: '…', file: c.file.name }), true);
    }
    if (opts.firstChild !== c.view) { c.view = el('div', { class: 'em-view', id: 'em-view' }, c.line.box); opts.replaceChildren(c.view); }
    return;
  }
  if (c.line) { c.line.end(); c.line = null; }
  const kids = [];
  if (more) kids.push(el('p', { class: 'hint', id: 'em-only-first' }, fmt(more === 1 ? T.emOnlyFirst1 : T.emOnlyFirst, { n: num(more), file: c.file.name })));
  if (c.stopped) kids.push(el('p', { class: 'cx-err', id: 'em-stopped' }, T.emReadStopped));
  else if (c.error) kids.push(el('p', { class: 'cx-err', id: 'em-error' }, `${c.file.name}: ${why(c.error.code, c.error.limit)}`));
  if (c.stopped || c.error) { c.view = el('div', { class: 'em-view', id: 'em-view' }, ...kids); opts.replaceChildren(c.view); return; }
  const r = c.read;
  c.form ||= makeForm(r);
  kids.push(el('p', { class: 'hint', id: 'em-summary' }, fmt(T.emSummary, { version: r.version || '?', chapters: fmt(r.chapters === 1 ? T.emChapter1 : T.emChapters, { n: num(r.chapters) }), files: num(r.files), size: size(r.size) })));
  c.readyLine = el('p', { class: 'hint', id: 'em-ready', 'aria-live': 'polite' });
  kids.push(c.readyLine);
  const notes = notesBefore(r);
  if (notes.length) kids.push(el('ul', { class: 'em-notes', id: 'em-notes' }, ...notes));
  c.view = el('div', { class: 'em-view', id: 'em-view' }, ...kids);
  opts.replaceChildren(c.view, c.form.cover, c.form.box);
  changed();
}

function forget(c) {
  if (!c) return;
  if (c.form) { if (c.form.url) URL.revokeObjectURL(c.form.url); if (c.form.newUrl) URL.revokeObjectURL(c.form.newUrl); }
  if (c.line) { c.line.end(); c.line = null; }
}
async function choose(file) {
  if (saving) saving.abort();
  if (current && current.reading) { current.ctrl.abort(); jobs.stop(); }
  forget(current);
  if (!file) { current = null; more = 0; draw(); return; }
  const c = { file, read: null, error: null, reading: true, ctrl: new AbortController(), stopped: false, line: null, form: null };
  current = c;
  draw();
  warm();
  c.ready = (async () => {
    try {
      const r = await jobs.work({ type: 'read', file }, { onProgress: (p) => {
        if (current !== c || !c.line || p.what !== 'scan') return;
        if (p.size) c.line.say(fmt(T.emReadingBytes, { i: num(p.file), n: num(p.files), file: p.name, got: (p.got / MB).toFixed(1), size: (p.size / MB).toFixed(1) }));
        else c.line.say(fmt(T.emReading, { i: num(p.file), n: num(p.files), file: p.name }), p.file === p.files);
      } });
      if (r.error) { if (r.error.code === 'stopped') c.stopped = true; else c.error = r.error; }
      else if (!r.read || r.read.error) c.error = (r.read && r.read.error) || { code: 'damaged' };
      else c.read = r.read;
    } catch (e) { console.warn(e); c.error = { code: 'damaged' }; }
    if (c.ctrl.signal.aborted) c.stopped = true;
    c.reading = false;
    if (current === c) draw(); else if (c.line) { c.line.end(); c.line = null; }
  })();
  return c.ready;
}
// two or more books chosen at once: the picker keeps the first; said above the form
const epubs = (list) => [...(list || [])].filter((f) => /\.epub$/i.test(f.name) || f.type === 'application/epub+zip').length;
document.getElementById('file').addEventListener('change', (e) => { more = Math.max(0, epubs(e.target.files) - 1); }, true);
document.addEventListener('drop', (e) => { if (e.dataTransfer) more = Math.max(0, epubs(e.dataTransfer.files) - 1); }, true);
filePicker({ accept: 'application/epub+zip', multiple: false, reorder: false, skipped: T.emSkipped, onChange: (files) => choose(files[0] || null) });

// ---------- saving ----------
function checkLines(check) {
  const total = CHECKS.reduce((a, k) => a + check[k].checked, 0), wrong = CHECKS.reduce((a, k) => a + check[k].wrong, 0);
  const head = wrong ? fmt(T.emCheckWrong, { wrong: num(wrong), total: num(total), list: CHECKS.filter((k) => check[k].wrong).map((k) => T.emCheckName[k]).join('; ') }) : fmt(T.emCheckOk, { total: num(total) });
  return { wrong, head, list: CHECKS.map((k) => fmt(T.emCheckLine, { name: T.emCheckName[k], checked: num(check[k].checked), wrong: num(check[k].wrong) })) };
}
// what the save did besides the values (the counts of src/epub-edit.js newSummary that saving gives)
function savedNotes(s) {
  const L = [];
  const add = (n, key, v = {}) => { if (n) L.push(fmt(T[key], { n: num(n), ...v })); };
  add(s.coverReplaced, 'emDoneReplaced');
  add(s.coverAdded, 'emDoneAdded');
  add(s.coverImageMoved, 'emDoneMoved');
  add(s.coverMetaSet, 'emDoneMeta');
  add(s.coverPages, 'emDonePages', { refs: num(s.coverRefs) });
  add(s.coverUsers, s.coverUsers === 1 ? 'emDoneUsers1' : 'emDoneUsers');
  add(s.coverNoPage, 'emDoneNoPage');
  add(s.svgSized, 'emDoneSvg');
  add(s.svgNotSized, 'emDoneSvgNot');
  add(s.coverPageUnread, 'emDonePageUnread');
  add(s.ncxUid, 'emDoneNcx');
  add(s.ncxUidOther, 'emDoneNcxOther');
  add(s.refinesRemoved, 'emDoneRefines');
  add(s.sortNamesKept, 'emDoneSortNames');
  add(s.seriesNotAdded, 'emDoneSeriesEpub2');
  add(s.mimetypeFixed, 'emDoneMimetype');
  add(s.notXml, 'emDoneNotXml');
  add(s.unsafe, 'emNoteUnsafe');
  add(s.renamed, 'emNoteRenamed');
  add(s.modifiedSet, 'emDoneModified');
  return L;
}
const cell = (v) => {
  if (v === null || v === undefined || v === '') return T.emEmptyCell;
  if (typeof v === 'object') return v.width ? fmt(T.emCoverCell, { type: typeName(v.type), w: num(v.width), h: num(v.height), size: size(v.size), path: v.path }) : fmt(T.emCoverOld, { type: typeName(v.type), path: v.path });
  return clip(String(v), CELL).text;
};
function changeTable(rows) {
  return el('div', { class: 'cx-table em-table', role: 'region', 'aria-labelledby': 'em-rcap', tabindex: '0', 'data-result-preview': 'table' }, el('table', {},
    el('caption', { id: 'em-rcap' }, fmt(rows.length === 1 ? T.emTable1 : T.emTable, { n: num(rows.length) })),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, T.emColDetail), el('th', { scope: 'col' }, T.emColBefore), el('th', { scope: 'col' }, T.emColAfter))),
    el('tbody', {}, ...rows.map((x) => el('tr', {}, el('th', { scope: 'row' }, T.emField[x.field] || x.field), el('td', {}, cell(x.before)), el('td', {}, cell(x.after)))))));
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const c = current;
  if (!c) throw new UserError(T.needFile);
  await c.ready;
  if (c !== current) throw new UserError(T.needFile);
  if (c.stopped) throw new UserError(T.emReadStopped);
  if (c.error) throw new UserError(`${c.file.name}: ${why(c.error.code, c.error.limit)}`);
  const F = c.form, r = c.read, ch = changesOf(F);
  // what must hold before saving (src/epub-edit.js checks each again)
  if (!one(ch.title)) throw new UserError(T.emNeedTitle);
  if (!one(ch.language)) throw new UserError(T.emNeedLanguage);
  if (!one(ch.identifier)) throw new UserError(T.emNeedIdentifier);
  if (one(ch.language) !== r.fields.language && !validLanguage(one(ch.language))) throw new UserError(fmt(T.emBadLanguage, { lang: clip(one(ch.language), 40).text }));
  if (one(ch.date) && one(ch.date) !== r.fields.date && !validDate(ch.date)) throw new UserError(fmt(T.emBadDate, { date: clip(one(ch.date), 40).text }));
  if (one(ch.seriesNumber) && one(ch.seriesNumber) !== r.fields.series.number && !validPosition(ch.seriesNumber)) throw new UserError(fmt(T.emBadNumber, { n: clip(one(ch.seriesNumber), 20).text }));
  if (F.pending) await F.pending;
  if (c !== current) throw new UserError(T.needFile);
  if (F.coverSay.classList.contains('cx-err')) throw new UserError(F.coverSay.textContent);
  if (!differences(ch, r).length) throw new UserError(T.emNothing);
  const ctrl = (saving = new AbortController());
  const line = progressLine({ id: 'em-progress', stopId: 'em-stop', stopLabel: T.emStop, stopClass: 'btn small', boxClass: 'em-busy', onStop: () => { ctrl.abort(); jobs.stop(); } });
  c.view.append(line.box);
  line.say(T.emSavingStart, true);
  let res;
  try {
    res = await jobs.work({ type: 'save', file: c.file, changes: ch, picture: F.picture ? F.picture.file : null }, { onProgress: (p) => {
      if (p.what === 'look') line.say(fmt(T.emLooking, { i: num(p.file), n: num(p.files), file: p.name }), p.file === p.files);
      else if (p.what === 'write') line.say(fmt(T.emSaving, { i: num(p.file), n: num(p.files), file: p.name }), p.file === p.files);
      else if (p.what === 'check' && p.size) line.say(fmt(T.emCheckingBytes, { i: num(p.file), n: num(p.files), file: p.name, got: (p.got / MB).toFixed(1), size: (p.size / MB).toFixed(1) }));
      else if (p.what === 'check') line.say(fmt(T.emChecking, { i: num(p.file), n: num(p.files), file: p.name || '' }), p.file === p.files);
    } });
  } finally { saving = null; line.end(); }
  if (res.error) {
    const e = res.error, info = e.info || {};
    if (e.code === 'stopped') throw new UserError(T.emStopped);
    if (e.code === 'nothing') throw new UserError(T.emNothing);
    if (e.code === 'required') throw new UserError(T[{ title: 'emNeedTitle', language: 'emNeedLanguage', identifier: 'emNeedIdentifier' }[info.field]] || T.emFailed);
    if (e.code === 'language') throw new UserError(fmt(T.emBadLanguage, { lang: clip(String(info.value), 40).text }));
    if (e.code === 'date') throw new UserError(fmt(T.emBadDate, { date: clip(String(info.value), 40).text }));
    if (e.code === 'position') throw new UserError(fmt(T.emBadNumber, { n: clip(String(info.value), 20).text }));
    if (e.code === 'locked') throw new UserError(lockText(info.method));
    if (e.code === 'picture') throw new UserError(fmt(T.emPictureNot, { file: F.picture ? F.picture.file.name : '' }));
    if (e.code === 'picture-type') throw new UserError(fmt(T.emPictureType, { file: F.picture ? F.picture.file.name : '', type: typeName(info.type) }));
    if (e.code === 'picture-big') throw new UserError(fmt(T.emPictureBig, { file: F.picture ? F.picture.file.name : '', mib: num(LIMITS.picture / MiB) }));
    if (e.code === 'limit') throw new UserError(fmt(T.emSaveLimit, { what: why(info.code, info.limit) }));
    if (e.code === 'book') throw new UserError(fmt(T.emSaveBook, { file: c.file.name, what: why(info.error && info.error.code, info.error && info.error.limit) }));
    if (e.code === 'time') throw new UserError(fmt(T.emTimeSave, { minutes: num(QUIET / 60000) }));
    if (e.code === 'crashed') throw new UserError(T.emCrashedSave);
    if (e.code === 'engine') throw new UserError(T.emEngineSave);
    throw new UserError(T.emFailed, info.detail);
  }
  const s = res.summary;
  const name = outName(ch.title);
  const a = addDownload(res.blob, name);
  const out = a.parentElement;
  const changes = res.rows.filter((x) => x.field !== 'modified').length;
  out.append(el('p', { class: 'sl-result', id: 'em-done' }, fmt(changes === 1 ? T.emDone1 : T.emDone, { out: name, n: num(changes), kept: num(res.kept), files: num(r.files) })));
  out.append(changeTable(res.rows));
  const chk = checkLines(res.check);
  out.append(el('p', { class: chk.wrong ? 'cx-err' : 'hint', id: 'em-check' }, chk.head), el('ul', { class: 'em-checks', id: 'em-checks' }, ...chk.list.map((x) => el('li', {}, x))), el('p', { class: 'hint' }, T.emCheckNot));
  const left = savedNotes(s);
  if (left.length) out.append(el('ul', { class: 'em-left', id: 'em-left' }, ...left.map((x) => el('li', {}, x))));
  note(T.emKeep);
  if (chk.wrong) note(fmt(T.emCheckNote, { n: num(chk.wrong) }));
}));
