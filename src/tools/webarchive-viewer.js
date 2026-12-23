import { T, el, fmt, filePicker, run, setStatus, UserError, afterLoad, humanSize, baseName, zipBlob, preloadZip } from '../common.js';
import { linkOf } from '../mail-view.js';
import { pageNotes } from '../webarchive/notes.js';

// Webarchive Viewer. The person chooses a .webarchive (Safari) or an .mht / .mhtml file and presses Open page. The file
// is read in a worker (src/webarchive-worker.js); the page gets back the saved page as safeHtml's output with the
// pictures, styles and fonts of the archive put in, which only ever goes into a sandboxed frame (src/webarchive-frame.js:
// no allow-same-origin, a policy that lets in that one script and data: pictures), and the list of the files inside,
// which are saved as they are stored. Every value from a file reaches this page through el() as text.
const FRAME = new URL(import.meta.resolve('../webarchive-frame.js'), location.href).href;
const num = (n) => Number(n).toLocaleString('en-US');
const QUIET = 30000; // a job is stopped when the worker says nothing for this long (ms)
const LIST = 300; // files listed at first; the rest behind a button (all of them are in the ZIP)
// the words in the boxes that stand where frames were: a frame of the file, one that is not in it, one with no address, and the first in a saved copy
const LABELS = { frame: T.waFrameBox, missing: T.waFrameBoxMissing, nameless: T.waFrameNoAddress, saved: T.waFrameBoxCopy };
const output = document.getElementById('output');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let urls = []; // blob: URLs of the shown results, revoked when the next file is opened
let state = null; // { file, kind, files, frames, page }

// ---------- the worker ----------
let worker = null, seq = 0, heard = false;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../webarchive-worker.js'), { type: 'module' });
  heard = false;
  w.onmessage = (e) => {
    heard = true; const d = e.data || {};
    // progress keeps the time limit from running out on a job that is still moving, and is shown as it comes
    if (d.progress) { for (const p of waiting.values()) { p.kick(); if (p.onProgress) p.onProgress(d.progress); } return; }
    const p = waiting.get(d.id); if (p) { waiting.delete(d.id); clearTimeout(p.timer); p.done(d); }
  };
  w.onerror = (e) => { e.preventDefault(); const code = heard ? 'crashed' : 'engine'; for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ id, error: { code } }); } drop(w); };
  return (worker = w);
}
function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
function work(job, onProgress) {
  const w = getWorker(), id = ++seq;
  return new Promise((done) => {
    const p = { done, onProgress, timer: 0 };
    p.kick = () => { clearTimeout(p.timer); p.timer = setTimeout(() => { if (waiting.delete(id)) { drop(w); done({ id, error: { code: 'time' } }); } }, QUIET); };
    p.kick();
    waiting.set(id, p);
    w.postMessage({ id, job });
  });
}
// Stop: the worker is ended (whatever it is doing), every job waiting on it ends with 'stopped', and the next file gets a fresh one
let stopZip = false;
function stopAll() {
  stopZip = true;
  if (drawing) { const d = drawing; freshFrame(); d.end({ error: { code: 'stopped' } }); }
  // an idle worker keeps the archive: Stop while the ZIP is written ends only that
  if (worker && waiting.size) { const w = worker; for (const [id, p] of waiting) { waiting.delete(id); clearTimeout(p.timer); p.done({ id, error: { code: 'stopped' } }); } drop(w); }
}
// the Stop button, shown under the status line while a job runs, gone when it ends
async function withStop(fn) {
  document.getElementById('wa-stop')?.remove();
  const b = el('button', { type: 'button', class: 'btn', id: 'wa-stop' }, T.waStop);
  b.addEventListener('click', () => { stopAll(); b.remove(); });
  stopZip = false;
  document.getElementById('status').after(b);
  try { return await fn(); } finally { b.remove(); }
}
const mb = (n) => humanSize(n);
function progressText(file, q) {
  if (q.phase === 'read') return fmt(T.waProgRead, { file, done: mb(q.bytes || 0), total: mb(q.total || 0) });
  if (q.phase === 'parse') return q.files ? fmt(T.waProgFiles, { n: num(q.files) }) : fmt(T.waProgObjects, { n: num(q.objects || 0) });
  if (q.phase === 'page') return fmt(T.waProgPage, { n: num(q.tokens || 0) });
  if (q.phase === 'draw') return fmt(T.waProgDraw, { n: num(q.drawn || 0), total: num(q.total || 0) });
  return T.working;
}

// ---------- the frame (made when the page is idle, used again for every page) ----------
const views = el('div', { class: 'wa-views', 'data-result-preview': 'frame' }); // the mark tests/e2e.cjs counts result previews by
output.after(views);
// the list of files inside goes under the page (the page first: that is what the file was opened for)
const after = el('div', { class: 'wa-after' });
views.after(after);
const frames = { std: null };
let showing = null; // the frame state that shows the current page
function frameFor(mode, retried = false) {
  if (frames[mode]) return frames[mode];
  const f = el('iframe', { class: 'wa-frame', title: T.waFrameTitle, sandbox: 'allow-scripts allow-modals', referrerpolicy: 'no-referrer', hidden: '' });
  const csp = `default-src 'none'; script-src ${FRAME}; style-src 'unsafe-inline'; img-src data:`;
  // (a page saved without a DOCTYPE gets the quirks-mode style rules from the worker: a srcdoc frame is never in quirks mode)
  f.srcdoc = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${csp}"><script src="${FRAME}"></script>`;
  const st = frames[mode] = { mode, f, ready: false, pending: null, shown: false, doc: null };
  // A frame that loads a second time is no longer our document (it was sent somewhere, or became an error page), and
  // one that has not said it is ready after 10 s is not answering: a new frame takes its place and shows the same page.
  let loads = 0;
  f.addEventListener('load', () => { if (++loads > 1) renew(st); });
  st.wait = setTimeout(() => { if (!st.ready && st.doc && !retried) renew(st, true); }, 10000);
  views.append(f);
  return st;
}
function renew(st, retried = false) {
  if (frames[st.mode] !== st) return;
  clearTimeout(st.wait);
  const doc = st.f.hidden ? null : st.doc;
  st.f.remove(); frames[st.mode] = null;
  frameFor(st.mode, retried);
  if (doc) showFrame(doc);
}
function hideFrames() { for (const st of Object.values(frames)) if (st) { st.f.hidden = true; st.f.classList.remove('wa-measure'); st.shown = false; st.pending = null; st.f.dataset.shown = '0'; } showing = null; }
// The page is in the frame when the frame says so (d.shown). A long page is put in piece by piece, and the frame says how
// far it is after each (d.drawn), so the status line counts on and Stop works until then. A frame that says nothing for
// QUIET ms is not waited for.
let drawing = null; // { kick, end, onProgress } while a page is being drawn
function drawn(onProgress) {
  return new Promise((done) => {
    let timer = 0;
    const end = (r) => { clearTimeout(timer); if (drawing === me) drawing = null; done(r); };
    const me = { end, onProgress, kick: () => { clearTimeout(timer); timer = setTimeout(() => end({ quiet: true }), QUIET); } };
    drawing = me; me.kick();
  });
}
// Stop while a page is drawn: its frame goes, whatever it is doing, and a new one is made for the next page
function freshFrame() { const st = frames.std; if (st) { clearTimeout(st.wait); st.f.remove(); frames.std = null; } showing = null; frameFor('std'); }
// the page of state in its frame: null, or what went wrong (then nothing of the archive is left on the page)
async function draw() {
  drawPage();
  const pick = document.getElementById('wa-frame-pick');
  if (pick) pick.disabled = true;
  const r = await withStop(() => drawn((q) => setStatus(progressText('', q))));
  if (pick) pick.disabled = false;
  if (r.quiet && showing && !showing.ready) r.error = { code: 'engine' };
  if (r.error) { hideFrames(); output.replaceChildren(); after.replaceChildren(); state = null; }
  return r.error || null;
}
const message = (doc) => ({ html: doc.html, css: doc.css, root: doc.root, fonts: doc.fonts.map((f) => ({ family: f.family, descriptors: f.descriptors, data: f.data })) });
function showFrame(doc) {
  const st = frameFor('std');
  hideFrames();
  showing = st;
  // drawn out of the flow first (absolute, invisible, 1 px high) so the frame can measure the page; it takes its
  // place at the page's height when it says it has drawn it
  st.f.hidden = false; st.f.classList.add('wa-measure'); st.f.style.height = '';
  st.pending = doc; st.doc = doc;
  if (st.ready) { st.f.contentWindow.postMessage(message(doc), '*'); st.pending = null; }
}
window.addEventListener('message', (e) => {
  const st = Object.values(frames).find((x) => x && e.source === x.f.contentWindow);
  if (!st || !e.data || typeof e.data !== 'object') return;
  const d = e.data;
  if (typeof d.drawn === 'number' && !st.f.hidden && st === showing) { if (drawing) { drawing.kick(); drawing.onProgress({ phase: 'draw', drawn: d.drawn, total: Number(d.total) || 0 }); } }
  else if (d.ready === true) { st.ready = true; if (st.pending) { st.f.contentWindow.postMessage(message(st.pending), '*'); st.pending = null; } }
  else if (d.shown === true && !st.f.hidden && st === showing) {
    // as tall as the page, from 160 px up to 80% of the window (at most 1,200 px); a longer one scrolls inside
    const h = Number(d.height) || 0, max = Math.min(Math.round(innerHeight * 0.8), 1200);
    st.f.style.height = `${Math.max(160, Math.min(Math.ceil(h) + 2, max))}px`;
    st.f.classList.remove('wa-measure'); st.shown = true; st.f.dataset.shown = '1';
    const failed = Number(d.fontsFailed) || 0;
    if (state && state.page && state.page.fontsFailed !== failed) { state.page.fontsFailed = failed; drawNotes(); }
    if (drawing) drawing.end({});
  } else if (typeof d.text === 'string' && !st.f.hidden && st === showing) {
    // the text as the frame draws it (nothing the page hides), for the page or frame chosen under Show
    const a = document.getElementById('wa-text');
    if (a && !a.hasAttribute('href')) { const u = URL.createObjectURL(new Blob([d.text.trim() + '\n'], { type: 'text/plain;charset=utf-8' })); urls.push(u); a.href = u; }
  } else if (typeof d.link === 'string') {
    const box = document.getElementById('wa-link');
    if (!box) return;
    const { url, web } = linkOf(d.link);
    box.replaceChildren(fmt(T.waLink, { href: url }), ' ', web ? el('a', { href: url, rel: 'noopener noreferrer nofollow', target: '_blank' }, T.waLinkOpen) : T.waLinkNot);
  }
});

let warmed = false;
function warm() { if (warmed) return; warmed = true; getWorker(); frameFor('std'); }
// the reader and the frame are made when the browser is idle after the page has loaded, so a file can still be read if
// the connection drops later; when the browser asks to save data, when a file is chosen
if (!saveData) { afterLoad(warm); preloadZip(); }

const picker = filePicker({
  accept: 'application/x-webarchive,multipart/related,.webarchive,.mht,.mhtml', multiple: false, reorder: false, skipped: T.waSkippedType,
  onChange: (files) => { if (files.length) setTimeout(warm); },
});

// ---------- sentences ----------
// what a limit counts (src/webarchive/read.js resources, src/webarchive/plist.js objects, depth, xmlTokens, src/mail/mime.js depth)
const LIMIT_WHAT = { resources: 'waWhatFiles', objects: 'waWhatObjects', depth: 'waWhatDepth', xmlTokens: 'waWhatTokens', attachments: 'waWhatFiles' };
// a size limit as the limit sentences write it: whole GiB or MiB (1 GiB, 512 MiB), else as a file size is written
const limitSize = (n) => (n >= 1073741824 && n % 1073741824 === 0 ? num(n / 1073741824) + ' GiB' : n >= 1048576 && n % 1048576 === 0 ? num(n / 1048576) + ' MiB' : humanSize(n));
function sentence(error, file) {
  const c = error.code;
  if (c === 'empty') return fmt(T.waEmpty, { file });
  if (c === 'big') return fmt(T.waBig, { file, max: limitSize(error.max) });
  if (c === 'plist') return fmt(T.waPlist, { file });
  if (c === 'not-archive') return fmt(T.waNotArchive, { file });
  if (c === 'limit' && error.limit === 'parts') return fmt(T.waLimitParts, { file, max: num(error.max) });
  if (c === 'limit') return error.max ? fmt(T.waLimitOf, { file, what: T[LIMIT_WHAT[error.limit]] || T.waWhatData, max: num(error.max) }) : fmt(T.waLimit, { file });
  if (c === 'loop') return fmt(T.waDamaged, { file });
  if (c === 'time') return fmt(T.waTime, { file, s: num(QUIET / 1000) });
  if (c === 'stopped') return fmt(T.waStopped, { file });
  if (c === 'save-overlap') return fmt(T.waSaveOverlap, { total: humanSize(error.total), size: humanSize(error.size), n: num(error.overlapping) });
  if (c === 'save-big') return fmt(T.waSaveBig, { total: humanSize(error.total), max: humanSize(error.max) });
  if (c === 'memory') return fmt(T.waMemory, { file });
  if (c === 'engine') return T.waEngine;
  if (c === 'crashed' || c === 'failed') return fmt(T.waCrashed, { file });
  return fmt(T.waDamaged, { file });
}
const kindName = (k) => (k === 'mht' ? T.waKindMht : T.waKindWebarchive);
const KIND = { page: 'waKPage', picture: 'waKPicture', style: 'waKStyle', script: 'waKScript', font: 'waKFont', media: 'waKMedia', other: 'waKOther' };

function link(blob, name, label, cls = 'dl btn') {
  const u = URL.createObjectURL(blob); urls.push(u);
  return el('a', { href: u, download: name, class: cls }, label);
}
function saveBlob(blob, name) {
  const u = URL.createObjectURL(blob); urls.push(u);
  const a = el('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove();
}

// the notes of a page of the archive: the archive's notices on its main page only (src/webarchive/notes.js pageNotes)
const notesOf = (p, notices, forCopy) => pageNotes(p, p.frame === 0 ? notices : [], T, fmt, forCopy);
function drawNotes() {
  const box = document.getElementById('wa-notes');
  if (!box || !state || !state.page) return;
  const list = notesOf(state.page, state.notices);
  box.replaceChildren(...list.map((x) => el('li', { 'data-note': x.key }, x.text)));
  box.hidden = !list.length;
}

// the saved HTML is shared without this page: the same lines that are under the buttons go at its top, folded away
const escHtml = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function savedWithNotes(p) {
  const list = notesOf(p, state.notices, true), [head, body] = p.saved;
  if (!list.length) return head + body;
  const box = `<details style="font:14px/1.4 sans-serif;margin:8px;padding:8px;border:1px solid #888;background:#fff;color:#111"><summary>${escHtml(T.waSavedNotes)}</summary><ul>${list.map((x) => `<li>${escHtml(x.text)}</li>`).join('')}</ul></details>\n`;
  return head + box + body;
}

// the pictures among the files inside, each once
const pictures = () => state.files.filter((f) => f.kind === 'picture' && !(f.same >= 0));
function drawPage() {
  document.getElementById('wa-page')?.remove();
  const p = state.page, fr = state.frames[p.frame];
  const stem = baseName(p.title ? p.title + '.html' : state.file.name); // (a title has no extension to take off: "Version 2.0")
  const box = el('section', { class: 'wa-page', id: 'wa-page', 'aria-labelledby': 'wa-title' });
  box.append(el('h2', { id: 'wa-title', class: 'wa-title' }, p.title || T.waNoTitle));
  if (fr.url) box.append(el('p', { class: 'wa-from' }, fmt(p.frame ? T.waFrameFrom : T.waFrom, { url: fr.url })));
  if (state.frames.length > 1) {
    const sel = el('select', { id: 'wa-frame-pick' }, ...state.frames.map((f) => el('option', { value: String(f.n), ...(f.n === p.frame ? { selected: '' } : {}) }, f.n === 0 ? T.waShowPage : fmt(T.waShowFrame, { n: num(f.n), name: f.name || f.url || '?' }))));
    box.append(el('p', { class: 'wa-pick' }, el('label', { for: 'wa-frame-pick' }, T.waShow), ' ', sel));
  }
  box.append(el('div', { class: 'wa-actions' },
    el('button', { type: 'button', class: 'btn', id: 'wa-print' }, T.waPrint),
    link(new Blob([savedWithNotes(p)], { type: 'text/html;charset=utf-8' }), `${stem}.html`, T.waSaveHtml),
    el('a', { class: 'dl btn', id: 'wa-text', download: `${stem}.txt` }, T.waSaveText), // its address comes with the text, from the frame
    pictures().length ? el('button', { type: 'button', class: 'btn', id: 'wa-pics' }, fmt(pictures().length === 1 ? T.waPicsOne : T.waPics, { n: num(pictures().length) })) : '',
    el('button', { type: 'button', class: 'btn', id: 'wa-zip' }, fmt(state.files.length === 1 ? T.waZipOne : T.waZip, { n: num(state.files.length) }))));
  const risky = pictures().filter((f) => f.risky).length;
  if (risky) box.append(el('p', { class: 'wa-warn', id: 'wa-pics-risk' }, fmt(risky === 1 ? T.waPicsRiskOne : T.waPicsRisk, { n: num(risky) })));
  box.append(el('ul', { class: 'wa-notes', id: 'wa-notes', hidden: '' }));
  box.append(el('p', { class: 'hint wa-link', id: 'wa-link', 'aria-live': 'polite' }));
  output.append(box);
  drawNotes();
  showFrame(p);
}

function drawFiles() {
  const files = state.files;
  const row = (f) => el('li', {},
    el('span', { class: 'wa-file-name' }, f.name),
    el('span', { class: 'wa-file-meta' }, [T[KIND[f.kind]] || f.kind, f.type || '?', humanSize(f.size)].join(' · ')),
    f.url ? el('span', { class: 'wa-file-url' }, f.url) : '',
    f.same >= 0 ? el('span', { class: 'wa-file-meta' }, fmt(T.waSameAs, { name: files[f.same].name })) : '',
    f.risky ? el('p', { class: 'wa-warn' }, T.waRiskyFile) : '',
    el('span', { class: 'wa-file-btns' }, el('button', { type: 'button', class: 'btn', 'data-file': String(f.n), 'aria-label': `${T.waDownload}: ${f.name}` }, T.waDownload)));
  const list = el('ul', { class: 'wa-file-list', id: 'wa-file-list' }, ...files.slice(0, LIST).map(row));
  const sec = el('details', { class: 'wa-files', id: 'wa-files' }, el('summary', {}, fmt(T.waFiles, { n: num(files.length) })), list);
  if (files.length > LIST) sec.append(el('p', { class: 'hint', id: 'wa-more' }, fmt(T.waMore, { n: num(LIST), m: num(files.length - LIST) }), ' ', el('button', { type: 'button', class: 'btn', id: 'wa-all' }, T.waShowAll)));
  after.replaceChildren(sec);
  state.rows = row;
}

output.addEventListener('change', async (e) => {
  if (e.target.id !== 'wa-frame-pick' || !state) return;
  const n = Number(e.target.value), mine = state, pick = e.target;
  pick.disabled = true; // one frame at a time (drawPage makes a new list)
  setStatus(fmt(T.waOpeningFrame, { n: num(n) }));
  const r = await withStop(() => work({ type: 'page', frame: n, labels: LABELS }, (q) => setStatus(progressText(state.file.name, q))));
  if (state !== mine) return;
  if (r.error) { pick.disabled = false; setStatus(sentence(r.error, state.file.name), 'err'); return; }
  state.page = r.page;
  const wrong = await draw();
  if (wrong) { setStatus(sentence(wrong, mine.file.name), 'err'); return; }
  if (state !== mine) return;
  document.getElementById('wa-frame-pick')?.focus();
  setStatus(n ? fmt(T.waFrameShown, { n: num(n) }) : T.waPageShown, 'ok');
});
const onClick = async (e) => {
  const b = e.target.closest('button'); if (!b || !state) return;
  if (b.id === 'wa-print') { if (showing && showing.shown) showing.f.contentWindow.postMessage({ print: true }, '*'); return; }
  if (b.id === 'wa-all') { document.getElementById('wa-file-list').append(...state.files.slice(LIST).map(state.rows)); document.getElementById('wa-more').remove(); return; }
  if (b.dataset.file != null) {
    const r = await work({ type: 'blobs', list: [Number(b.dataset.file)] });
    if (r.error) { setStatus(sentence(r.error, state.file.name), 'err'); return; }
    saveBlob(r.blobs[0], r.names[0]); setStatus(fmt(T.waFileSaved, { file: r.names[0] }), 'ok');
    return;
  }
  if (b.id === 'wa-zip' || b.id === 'wa-pics') {
    const pics = b.id === 'wa-pics';
    b.disabled = true;
    try {
      await withStop(async () => {
        const r = await work({ type: 'blobs', list: (pics ? pictures() : state.files).map((f) => f.n) });
        if (r.error) { setStatus(sentence(r.error, state.file.name), 'err'); return; }
        // the ZIP writer reads each file in pieces through slice(): counting those pieces is the progress, and Stop ends it there
        const total = r.total || 1;
        let done = 0, last = 0;
        const counted = (blob) => ({ size: blob.size, slice: (a, b) => {
          if (stopZip) throw new Error('stopped');
          done += (b - a) / 2; // each piece is sliced twice (read, then kept as the ZIP's part)
          const t = Date.now(); if (t - last > 200) { last = t; setStatus(fmt(T.waProgZip, { done: humanSize(Math.min(done, total)), total: humanSize(total) })); }
          return blob.slice(a, b);
        } });
        setStatus(fmt(T.waProgZip, { done: humanSize(0), total: humanSize(total) }));
        let z;
        try { z = await zipBlob(r.blobs.map((blob, k) => ({ name: r.names[k], blob: counted(blob) }))); } catch (x) { if (stopZip) { setStatus(fmt(T.waStopped, { file: state.file.name }), 'err'); return; } throw x; }
        const name = `${baseName(state.file.name)}-${pics ? 'pictures' : 'files'}.zip`;
        if (!z) setStatus(T.zipTooBig, 'err'); else { saveBlob(z, name); setStatus(fmt(pics ? T.waPicsSaved : r.same ? T.waZipSavedSame : T.waZipSaved, { file: name, n: num(r.blobs.length), same: num(r.same) }), 'ok'); }
      });
    } catch (x) { console.warn(x); setStatus(T.zipNotLoaded, 'err'); } finally { b.disabled = false; b.focus({ preventScroll: true }); } // focus back on the button (disabling it dropped focus to the page)
  }
};
output.addEventListener('click', onClick);
after.addEventListener('click', onClick);

// ---------- Open page ----------
document.getElementById('run').addEventListener('click', () => run(async () => {
  hideFrames();
  after.replaceChildren();
  for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  state = null;
  if (!f.size) throw new UserError(sentence({ code: 'empty' }, f.name));
  warm();
  const t0 = performance.now();
  const r = await withStop(() => work({ type: 'open', file: f, labels: LABELS }, (q) => setStatus(progressText(f.name, q))));
  if (r.error) throw new UserError(sentence(r.error, f.name), r.error.why ? String(r.error.why) : undefined);
  const ms = Math.round(performance.now() - t0);
  state = { file: f, kind: r.kind, files: r.files, frames: r.frames, notices: r.notices, page: r.page };
  output.append(el('p', { class: 'sl-result' }, fmt(r.files.length === 1 ? T.waSummaryOne : T.waSummary, { file: f.name, kind: kindName(r.kind), n: num(r.files.length), frames: num(r.frames.length - 1), ms: num(ms) })));
  const wrong = await draw();
  if (wrong) throw new UserError(sentence(wrong, f.name));
  drawFiles();
}, { autoSave: false }));
