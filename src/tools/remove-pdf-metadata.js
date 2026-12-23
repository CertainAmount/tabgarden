import { T, el, fmt, filePicker, run, addDownload, zipBlob, preloadZip, afterLoad, importAgain, baseName, progress, setStatus, humanSize, unlockLink, UserError } from '../common.js';
import { workerJobs, progressLine, pacer, begun, zipCounted } from '../heavy.js';
import { watchSignatures } from '../pdf-sig-notice.js';
import { metaJob, examplePdf, DAMAGED, LIMITS } from '../pdf-meta.js';
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

// Remove PDF Metadata: once PDFs are chosen, a table per file shows what each says about itself (document information,
// XMP, file ID, metadata on other parts, comment authors), each with a box to keep or remove it (all ticked). Start
// saves a copy without the ticked ones and reads that copy back, so the table under its link is what the saved file
// holds; what stays, and removed words that also stand elsewhere in the copy, are said under it. A worker
// (src/pdf-meta-worker.js) does the reading and the saving, with a counted line and Stop; where a browser starts no
// worker the same job (src/pdf-meta.js metaJob) runs on the page, in slices. Values from the file are only ever put on
// the page as text (el() appends strings).
const num = (n) => Number(n).toLocaleString('en-US');
const MiB = 1048576;
const MAX_SHOWN = 20; // files shown in the table; later ones are saved with everything removed
const QUIET = 120000; // the worker's quiet time: no sign of progress for 2 minutes ends it (src/heavy.js workerJobs)

// ---------- the jobs ----------
const jobs = workerJobs(import.meta.resolve('../pdf-meta-worker.js'), { quiet: QUIET });
afterLoad(() => { if (!(navigator.connection && navigator.connection.saveData)) jobs.warm(); });
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
let onPage = false, PL = null, tries = 0, pageStop = null; // pageStop: the AbortController of a job on the page's thread
async function pageJob(job, onProgress) {
  const ctl = new AbortController(), end = begun();
  pageStop = ctl;
  let r = { error: { code: 'engine' } };
  try {
    try { PL ||= await importAgain('../../vendor/pdf-lib.esm.min.js', import.meta, tries++); } catch { return r; }
    r = await metaJob(PL, job, { random, tell: onProgress, pace: pacer(ctl.signal, onProgress), signal: ctl.signal, slice: 16 });
    return r;
  } finally { pageStop = null; end(!!r.error && r.error.code === 'stopped'); }
}
async function ask(job, onProgress) {
  if (!onPage) {
    const r = await jobs.work(job, { onProgress });
    if (!r.error || r.error.code !== 'engine') return r;
    onPage = true;
  }
  return pageJob(job, onProgress);
}
const stopJob = () => { if (pageStop) pageStop.abort(); else jobs.stop(); };
// why a file could not be done; the link: Unlock PDF for an encrypted one
const ERR = { empty: 'errEmpty', encrypted: 'errEncrypted', bad: 'errBadPdf', nopages: 'errNoPagesInPdf', memory: 'errMemory', unreadable: 'pmUnreadable', big: 'pmTooBig', objects: 'pmTooMany', time: 'pmTime', crashed: 'pmCrashed', engine: 'pmEngine' };
const whyNot = (e, f) => { if (e.detail) console.warn(e.detail); return fmt(T[ERR[e.code] || 'errUnknownFile'], { file: f.name, mib: num(LIMITS.bytes / MiB), n: num(LIMITS.objects), minutes: num(QUIET / 60000) }); };
const STEP = { read: 'pmStepRead', look: 'pmStepLook', open: 'pmStepOpen', remove: 'pmStepRemove', write: 'pmStepWrite', reopen: 'pmStepReopen', check: 'pmStepCheck' };
const stepText = (p, f, k, n) => (n > 1 ? fmt(T.pmStepFile, { k: num(k + 1), n: num(n) }) : '') + fmt(T[STEP[p.what]], { file: f.name, done: num(p.done), total: num(p.total) }) + (p.searched ? fmt(T.pmStepSearched, { n: num(p.searched) }) : '');
const sayStep = (line, p, f, k, n) => line.say(stepText(p, f, k, n), p.done === 0 || p.done >= p.total, { ...p, step: `${k} ${p.what}` });

// ---------- the example ----------
// a small PDF written in this tab (src/pdf-meta.js examplePdf), read like any chosen file; the row goes while files are
// chosen, so a second press cannot add it twice; Start is left to the person
const sampleBtn = el('button', { type: 'button', id: 'pm-sample', class: 'btn small' }, T.pmSampleBtn);
const sampleRow = el('p', { class: 'hint pfn-sample' }, T.pmSampleLead + ' ', sampleBtn);
document.getElementById('options').append(sampleRow);
sampleBtn.addEventListener('click', () => {
  try {
    const dt = new DataTransfer(), input = document.getElementById('file');
    dt.items.add(new File([examplePdf()], 'example.pdf', { type: 'application/pdf' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (e) { console.warn(e); setStatus(T.pmSampleFail, 'err'); }
});

// ---------- the tables ----------
const preview = el('div', { id: 'pm-preview', class: 'pm-preview', hidden: '' });
document.getElementById('run-hint').after(preview); // below the button, as Shift Photo Dates: filling it in does not push the button down
const partsText = (p) => [p.metadata && fmt(p.metadata === 1 ? T.pmPartsXmpOne : T.pmPartsXmp, { n: p.metadata }), p.pieceInfo && fmt(p.pieceInfo === 1 ? T.pmPartsAppOne : T.pmPartsApp, { n: p.pieceInfo }), p.thumbs && fmt(p.thumbs === 1 ? T.pmPartsThumbOne : T.pmPartsThumb, { n: p.thumbs }),
  p.threads && fmt(p.threads === 1 ? T.pmPartsThreadOne : T.pmPartsThread, { n: p.threads })].filter(Boolean).join(', ');
// what is in the file and not removed, said once a file is read (none of these claim that anything personal is there)
const keptNotes = (m, name) => {
  const k = m.keep, out = [];
  if (k.signatures) out.push(fmt(k.signatures === 1 ? T.pmSignedOne : T.pmSigned, { file: name, n: k.signatures }));
  if (k.layers) out.push(fmt(T.pmLayers, { file: name }));
  if (k.xfa) out.push(fmt(T.pmXfa, { file: name }));
  if (k.catalogData) out.push(fmt(T.pmCatalogData, { file: name }));
  // [count, key of the sentence for several, for one]
  for (const [n, many, one] of [[k.damaged, 'pmDamagedObjects', 'pmDamagedObjectsOne'], [k.attachments, 'pmAttach', 'pmAttachOne'], [k.formFields, 'pmForm', 'pmFormOne'], [k.jpegMeta, 'pmJpeg', 'pmJpegOne'], [k.pictureUnread, 'pmPictureUnread', 'pmPictureUnreadOne'], [k.bookmarks, 'pmBookmarks', 'pmBookmarksOne'],
    [k.structure, 'pmStructure', 'pmStructureOne'], [k.dests, 'pmDests', 'pmDestsOne'], [k.scripts, 'pmScripts', 'pmScriptsOne'], [k.intents, 'pmIntents', 'pmIntentsOne'], [k.commentText, 'pmCommentText', 'pmCommentTextOne'], [k.links, 'pmLinks', 'pmLinksOne']])
    if (n) out.push(fmt(n === 1 ? T[one] : T[many], { file: name, n: num(n) }));
  return out;
};
const warn = (s) => el('p', { class: 'pd-note pm-warn' }, s);

// one table: a heading row for each part (document information, XMP, …), then Field, Value and, before saving, Remove
// with a box per row or group. Each data row carries its part in data-part (for the tests).
// a row's name may fold at its joints (after a colon, before a capital: xmp:|Creator|Tool), not inside a word, on a phone
const joints = (s) => String(s).split(/(?=[A-Z][a-z])|(?=ID$)/).flatMap((p) => { const i = p.indexOf(':') + 1; return i > 0 && i < p.length ? [p.slice(0, i), p.slice(i)] : [p]; }).flatMap((p, i) => (i ? [el('wbr'), p] : [p]));
function table(name, m, { boxes, caption }) {
  const groups = [], ch = { info: new Map(), xmp: null, parts: null, authors: null };
  const cols = boxes ? 3 : 2;
  const box = (label) => el('input', { type: 'checkbox', checked: '', 'aria-label': fmt(T.pmRemoveLabel, { field: label, file: name }) });
  let rows = null;
  const part = (title) => { rows = [el('tr', { class: 'g' }, el('th', { scope: 'rowgroup', colspan: String(cols) }, title))]; groups.push(rows); };
  const row = (field, value, cell) => rows.push(el('tr', {}, el('th', { scope: 'row' }, ...joints(field)), el('td', { class: 'v' }, value), ...(boxes ? [cell && typeof cell === 'object' ? el('td', { class: 'c b' }, el('label', { class: 'pm-pick' }, cell)) : el('td', { class: 'c' }, cell || '')] : []))); // (the whole cell ticks its box)
  if (m.info.length) {
    part(T.pmPartInfo);
    for (const r of m.info) { const label = r.damaged ? T.pmPartInfo : r.key, b = boxes && box(label); if (b) ch.info.set(r.damaged ? DAMAGED : r.key, b); row(label, r.damaged ? T.pmInfoDamaged : r.value, b); }
  }
  if (m.xmp) {
    part(T.pmPartXmp);
    const b = boxes && box(T.pmPartXmp); ch.xmp = b;
    const x = m.xmp, filters = x.filters.join(', ');
    row(T.pmXmpPacket, x.why === 'damaged' ? T.pmXmpDamaged : x.why === 'big' ? fmt(T.pmXmpBig, { mib: num(LIMITS.xmp / MiB) }) : x.bytes == null ? fmt(T.pmXmpUnread, { filters }) : fmt(T.pmXmpBytes, { n: num(x.bytes), filters: filters ? ', ' + filters : '' }), b);
    for (const p of x.props) row(p.name, p.value, boxes ? T.pmWithPacket : '');
  }
  if (m.id) { part(T.pmPartId); row('ID', m.id, boxes ? T.pmIdNew : ''); }
  const pt = partsText(m.parts);
  if (pt) { part(T.pmPartOther); const b = boxes && box(T.pmPartOther); ch.parts = b; row(T.pmOtherField, pt, b); }
  if (m.parts.authors) { part(T.pmPartComments); const b = boxes && box(T.pmPartComments); ch.authors = b; row(T.pmCommentsField, fmt(m.parts.authors === 1 ? T.pmCommentsOne : T.pmComments, { n: num(m.parts.authors) }), b); }
  if (!groups.length) { part(T.pmNothingPart); row('—', T.pmNothing, ''); }
  // the part of each data row, for reading the table back (tests): the heading text of its group
  for (const g of groups) for (const r of g.slice(1)) r.dataset.part = g[0].textContent;
  const head = [T.pmColField, T.pmColValue, ...(boxes ? [T.pmColRemove] : [])];
  const t = el('div', { class: 'table-wrap pd-preview pm-table', role: 'region', tabindex: '0', 'aria-label': caption, ...(boxes ? {} : { 'data-result-preview': 'table' }) }, // the table of the saved copy is the result preview (tools.mjs RESULTS)
    el('table', {}, el('caption', {}, caption), el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))), ...groups.map((g) => el('tbody', {}, ...g))));
  return { t, ch };
}

// ---------- reading the chosen files ----------
// Each file is read once: its table and its boxes are kept while it is in the list, so a box a person took the tick out
// of stays so when files are added, moved or taken out.
const states = new WeakMap(); // File -> { block: [elements], ch }
let turn = 0, reading = Promise.resolve(), working = false, starting = false, stopStart = false; // starting: Start waits for the reading; stopStart: Stop pressed meanwhile
const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: false, onChange: (fl) => { sampleRow.hidden = fl.length > 0; queueMicrotask(() => { if (!working) reading = draw(fl); }); } }); // (a list changed while copies are made: drawn when they are done)
watchSignatures(picker); // a line before Start when a chosen file holds digital signatures
async function draw(fl) {
  const my = ++turn;
  stopJob(); // (what was being read for the list before)
  preview.hidden = !fl.length;
  const list = [...new Set(fl)].slice(0, MAX_SHOWN), blocks = () => list.flatMap((f) => (states.has(f) ? states.get(f).block : []));
  const left = list.filter((f) => !states.has(f));
  let stopped = false;
  if (left.length) {
    // the room down to the foot of the screen is the tables' from now on: what stands under them does not jump when they come
    // (given back at Stop and at Start: a file without a table leaves no empty room above the answer)
    preview.style.minHeight = Math.max(0, Math.ceil(innerHeight - preview.getBoundingClientRect().top)) + 'px';
    const line = progressLine({ id: 'pm-progress', stopId: 'pm-stop', stopLabel: T.pmStop, stopClass: 'btn small', onStop: () => { stopped = true; stopStart = starting; preview.style.minHeight = ''; stopJob(); } });
    preview.replaceChildren(line.box, ...blocks());
    for (const [k, f] of left.entries()) {
      sayStep(line, { what: 'read', done: 0, total: f.size }, f, k, left.length);
      const r = await ask({ op: 'read', file: f }, (p) => { if (my === turn) sayStep(line, p, f, k, left.length); });
      if (my !== turn) { line.end(); return; } // another choice of files came in while this one was read
      if (stopped) break;
      if (r.error) { states.set(f, { block: [warn(whyNot(r.error, f))], ch: null }); continue; }
      const { t, ch } = table(f.name, r.read, { boxes: true, caption: fmt(T.pmBefore, { file: f.name }) });
      states.set(f, { block: [t, ...(r.read.old ? [el('p', { class: 'pd-note' }, fmt(T.pmOld, { file: f.name }))] : []), ...keptNotes(r.read, f.name).map(warn)], ch });
    }
    line.end();
  }
  const more = fl.length - MAX_SHOWN;
  preview.replaceChildren(...blocks(), ...(stopped ? [el('p', { class: 'pd-note', id: 'pm-stopped' }, T.pmReadStopped)] : []), ...(onPage && fl.length ? [el('p', { class: 'pd-note' }, T.pmOnPage)] : []),
    ...(more > 0 ? [el('p', { class: 'pd-note' }, fmt(more === 1 ? T.pmMoreOne : T.pmMore, { n: num(more) }))] : []), ...(fl.length ? [el('p', { class: 'pd-note', id: 'pm-kept' }, T.pmNotRemoved)] : []));
}

// ---------- Start ----------
// where removed words still stand in the copy: "the text of the pages (Author, Title)"
const PLACE = { content: 'pmAtContent', info: 'pmAtInfo', xmp: 'pmAtXmp', xfa: 'pmAtXfa', attachments: 'pmAtAttachments', signatures: 'pmAtSignatures', formFields: 'pmAtForm', comments: 'pmAtComments', tags: 'pmAtTags', bookmarks: 'pmAtBookmarks', damaged: 'pmAtDamaged', other: 'pmAtOther' };
const OF = { '/T': 'pmOfAuthor', '/Subj': 'pmOfSubject', '/NM': 'pmOfName', '/M': 'pmOfDate', '/CreationDate': 'pmOfDate' };
const leftText = (left) => fmt(T.pmLeft, { list: left.map((x) => fmt(T.pmLeftAt, { place: T[PLACE[x.place]], names: entryNames(x.names) })).join('; ') });
const entryNames = (names) => [...new Set(names.map((n) => (OF[n] ? T[OF[n]] : n)))].join(', ');
function showCopy(f, { blob, done, after, left: found, partial, over, short }, name) {
  const left = found.filter((x) => !(done.xmpShared && x.place === 'xmp')); // (a shared packet has its own sentence)
  const a = addDownload(blob, name);
  const said = [done.info && fmt(done.info === 1 ? T.pmDoneInfoOne : T.pmDoneInfo, { n: num(done.info) }), done.xmp && T.pmDoneXmp, done.parts && fmt(done.parts === 1 ? T.pmDonePartsOne : T.pmDoneParts, { n: num(done.parts) }), done.authors && fmt(done.authors === 1 ? T.pmDoneAuthorsOne : T.pmDoneAuthors, { n: num(done.authors) })].filter(Boolean);
  const line = fmt(said.length ? T.pmDone : T.pmDoneNothing, { file: f.name, list: said.join(', '), id: done.id ? T.pmDoneId : '', from: humanSize(f.size), to: humanSize(blob.size) });
  const { t } = table(name, after, { boxes: false, caption: fmt(T.pmAfter, { file: name }) });
  a.parentElement.append(el('p', { class: 'pm-result' }, line), t,
    ...[done.xmpShared && fmt(T.pmXmpShared, { file: f.name }), left.length && leftText(left), partial && fmt(T.pmLeftPartial, { mib: num(LIMITS.search / MiB) }), over && fmt(T.pmLeftOver, { n: num(LIMITS.needles), over: num(over) }), short.length && fmt(T.pmLeftShort, { names: entryNames(short) }), ...keptNotes(after, f.name)].filter(Boolean).map(warn));
}
document.getElementById('run').addEventListener('click', () => run(async (note) => {
  // (pressed while the files were still being read: their tables come first, with their own line and Stop)
  starting = true; stopStart = false;
  try { for (let r = null; r !== reading;) { r = reading; await r; } } finally { starting = false; preview.style.minHeight = ''; }
  if (stopStart) throw new UserError(T.pmStoppedNone);
  const files = [...picker.files];
  if (!files.length) throw new UserError(T.needFiles);
  const out = [], failed = [], ctl = new AbortController();
  let link, stopped = false, zipStopped = false;
  working = true;
  const line = progressLine({ id: 'pm-progress', stopId: 'pm-stop', stopLabel: T.pmStop, stopClass: 'btn small', onStop: () => { stopped = true; ctl.abort(); stopJob(); } });
  document.getElementById('output').before(line.box); // (above the results, which are hidden while the run lasts)
  try {
    for (const [k, f] of files.entries()) {
      progress(k + 1, files.length);
      const ch = states.has(f) ? states.get(f).ch : null, on = (b) => !!(b && b.checked);
      const pick = ch ? { info: [...ch.info].filter(([, b]) => b.checked).map(([key]) => key), xmp: on(ch.xmp), parts: on(ch.parts), authors: on(ch.authors) } : { info: true, xmp: true, parts: true, authors: true };
      const r = await ask({ op: 'copy', file: f, pick }, (p) => sayStep(line, p, f, k, files.length));
      if (stopped) break;
      if (r.error) { failed.push(whyNot(r.error, f)); if (r.error.code === 'encrypted') link = unlockLink(); continue; }
      const name = `${baseName(f.name)}-metadata-removed.pdf`;
      out.push({ name, blob: r.copy.blob });
      showCopy(f, r.copy, name);
    }
    if (out.length > 1 && !stopped) {
      const zip = (done, total) => line.say(fmt(T.pmStepZip, { done: num(done), total: num(total) }), done === 0 || done >= total, { done, total, step: 'zip' });
      try {
        const z = await zipCounted(zipBlob, out, { signal: ctl.signal, onProgress: zip });
        if (z) addDownload(z, 'metadata-removed.zip', T.downloadAll, true); else note(T.zipTooBig);
      } catch (e) { if (stopped) zipStopped = true; else { console.warn(e); note(e instanceof TypeError ? T.zipNotLoaded : T.zipFailed); } } // (a TypeError: the ZIP writer was not fetched)
    }
  } finally {
    line.end(); working = false;
    const now = picker.files;
    if (now.length !== files.length || now.some((f, i) => f !== files[i])) reading = draw(now);
  }
  if (!out.length) { if (stopped) throw new UserError(T.pmStoppedNone); throw new UserError(failed.join(' '), undefined, link); } // an encrypted file: the link to Unlock PDF
  if (stopped) note(zipStopped ? T.pmZipStopped : fmt(T.pmStopped, { k: num(out.length), n: num(files.length) }));
  for (const s of failed) note(s);
}));
