import { T, el, fmt, filePicker, run, setStatus, UserError, afterLoad, humanSize, baseName, zipBlob, preloadZip } from '../common.js';
import { LIMITS, SIZE, cleanLine, dateLines, linkOf, uniqueNames } from '../mail-view.js';

// Email File Viewer. The person chooses an .eml, .emlx, .msg or mbox file and presses Open email. The file is read in a
// worker (src/mail-worker.js, with the mail engine in src/mail/); the page gets back short text for the header fields,
// the attachments as Blobs, and the body as safeHtml's output, which only ever goes into the sandboxed frame of
// XML + XSLT Viewer (src/xslt-frame.js: no allow-same-origin, a policy that lets in that one script and data: pictures,
// styles applied through CSSOM). An mbox is indexed in pieces and listed a page at a time; a message is read when it
// is picked. Every value from a file reaches this page through el() as text.
const FRAME = new URL(import.meta.resolve('../xslt-frame.js'), location.href).href;
const num = (n) => Number(n).toLocaleString('en-US');
const PAGE = 100; // rows of an mbox list at a time
const QUIET = 30000; // a job is stopped when the worker says nothing for this long (ms)
const LABELS = { from: T.evFrom, to: T.evTo, cc: T.evCc, date: T.evDate, subject: T.evSubject };
const opts = document.getElementById('options');
const output = document.getElementById('output');
const saveData = !!(navigator.connection && navigator.connection.saveData);
let urls = []; // blob: URLs of the shown results, revoked when the next file is opened
let state = null; // { file, mbox: { count, page, picked } | null, message, path }

// ---------- the worker ----------
let worker = null, seq = 0, heard = false;
const waiting = new Map(); // id -> { done, timer, onProgress }
function getWorker() {
  if (worker) return worker;
  const w = new Worker(import.meta.resolve('../mail-worker.js'), { type: 'module' });
  heard = false;
  w.onmessage = (e) => {
    heard = true;
    const d = e.data || {};
    if (d.progress != null) { for (const p of waiting.values()) { p.kick(); if (p.onProgress) p.onProgress(d); } return; }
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

// ---------- the frame (made when the page is idle, used again for every message) ----------
const views = el('div', { class: 'ev-views', 'data-result-preview': 'frame' }); // the mark tests/e2e.cjs counts result previews by
output.after(views);
let frame = null;
function frameFor(retried = false) {
  if (frame) return frame;
  const f = el('iframe', { class: 'ev-frame', title: T.evFrameTitle, sandbox: 'allow-scripts allow-modals', referrerpolicy: 'no-referrer', hidden: '' });
  const csp = `default-src 'none'; script-src ${FRAME}; style-src 'unsafe-inline'; img-src data:`;
  f.srcdoc = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${csp}"><script src="${FRAME}"></script>`;
  const st = frame = { f, ready: false, pending: null, shown: false, doc: null };
  // A frame that loads a second time is no longer our document (it was sent somewhere, or became an error page), and
  // one that has not said it is ready after 10 s is not answering: a new frame takes its place and shows the same message.
  let loads = 0;
  f.addEventListener('load', () => { if (++loads > 1) renew(st); });
  st.wait = setTimeout(() => { if (!st.ready && st.doc && !retried) renew(st, true); }, 10000); // once: offline, a new frame would not load either
  views.append(f);
  return frame;
}
function renew(st, retried = false) {
  if (frame !== st) return;
  clearTimeout(st.wait);
  const doc = st.f.hidden ? null : st.doc;
  st.f.remove(); frame = null;
  frameFor(retried);
  if (doc) showFrame(doc);
}
function hideFrame() { if (!frame) return; frame.f.hidden = true; frame.f.classList.remove('ev-measure'); frame.shown = false; frame.pending = null; frame.f.dataset.shown = '0'; }
function showFrame(doc) {
  const st = frameFor();
  hideFrame();
  // drawn out of the flow first (absolute, invisible, 1 px high) so the frame can measure the message; it takes its
  // place at the message's height when it says it has drawn it
  st.f.hidden = false; st.f.classList.add('ev-measure'); st.f.style.height = '';
  st.pending = doc; st.doc = doc;
  if (st.ready) { st.f.contentWindow.postMessage({ html: doc.html, css: doc.css }, '*'); st.pending = null; }
}
window.addEventListener('message', (e) => {
  if (!frame || e.source !== frame.f.contentWindow || !e.data || typeof e.data !== 'object') return;
  const st = frame, d = e.data;
  if (d.ready === true) { st.ready = true; if (st.pending) { st.f.contentWindow.postMessage({ html: st.pending.html, css: st.pending.css }, '*'); st.pending = null; } }
  else if (d.shown === true && !st.f.hidden) {
    // as tall as the message, from 120 px up to 80% of the window (at most 1,200 px); a longer one scrolls inside
    const h = Number(d.height) || 0, max = Math.min(Math.round(innerHeight * 0.8), 1200);
    st.f.style.height = `${Math.max(120, Math.min(Math.ceil(h) + 2, max))}px`;
    st.f.classList.remove('ev-measure'); st.shown = true; st.f.dataset.shown = '1';
  } else if (typeof d.link === 'string') {
    const box = document.getElementById('ev-link');
    if (!box) return;
    const { url, web } = linkOf(d.link);
    box.replaceChildren(fmt(T.evLink, { href: url }), ' ', web ? el('a', { href: url, rel: 'noopener noreferrer nofollow', target: '_blank' }, T.evLinkOpen) : T.evLinkNot);
  }
});

let warmed = false;
function warm() { if (warmed) return; warmed = true; getWorker(); frameFor(); }
// the reader (about 170 KB of script) and the frame are made when the browser is idle after the page has loaded, so a
// file can still be read if the connection drops later; when the browser asks to save data, when a file is chosen
if (!saveData) { afterLoad(warm); preloadZip(); }

const picker = filePicker({
  accept: 'message/rfc822,application/vnd.ms-outlook,application/mbox,.eml,.emlx,.msg,.mbox,.mbx', multiple: false, reorder: false, skipped: T.evSkippedType,
  onChange: (files) => { if (files.length) setTimeout(warm); }, // after this module has run to its end (a file chosen early is handed over while it is still starting)
});

// ---------- sentences ----------
// a size limit as the limit sentences write it: whole GiB or MiB (8 GiB, 512 MiB), else as a file size is written
const UNITS = [[1073741824, 'GiB'], [1048576, 'MiB']];
const unitOf = (n) => UNITS.find(([u]) => n >= u && n % u === 0);
const limitSize = (n) => { const u = unitOf(n); return u ? num(n / u[0]) + ' ' + u[1] : humanSize(n); };
// a size said next to its limit, in the limit's unit (2026-12-10: 600.00 MB beside 512 MiB), rounded up to two
// decimals so a size just over the limit never reads as the limit itself
const sizeBeside = (n, max) => { const u = unitOf(max); return u ? num(Math.ceil((n / u[0]) * 100) / 100) + ' ' + u[1] : humanSize(n); };
function sentence(error, file) {
  const c = error.code;
  if (c === 'empty') return fmt(T.evEmpty, { file });
  if (c === 'big') return fmt(error.mbox ? T.evBigMbox : T.evBig, { file, max: limitSize(error.max) });
  if (c === 'not-read') return fmt(error.format === 'pst' ? T.evPst : error.format === 'zip' ? T.evZip : T.evNotMail, { file });
  if (c === 'not-email' || c === 'not-mbox') return fmt(T.evNotMail, { file });
  if (c === 'not-msg') return fmt(T.evNotMsg, { file });
  if (c === 'encrypted') return fmt(T.evEncryptedAll, { file });
  if (c === 'limit' && error.limit === 'messageSize') return fmt(T.evOneTooBig, { file, size: sizeBeside(error.size || 0, error.max || SIZE.message), max: limitSize(error.max || SIZE.message) });
  if (c === 'limit') { // the limit's value in the sentence: a count, or a size where the limit is of bytes
    const what = error.limit === 'depth' || error.limit === 'messageDepth' ? T.evWhatDepth : error.limit === 'parts' ? T.evWhatParts : error.limit === 'messages' ? T.evWhatMessages : error.limit === 'attachments' ? T.evWhatAttachments : error.limit === 'entries' ? T.evWhatEntries : T.evWhatSize;
    const bytes = !['depth', 'messageDepth', 'parts', 'messages', 'attachments', 'entries'].includes(error.limit);
    return error.max ? fmt(T.evLimit, { file, what, max: bytes ? limitSize(error.max) : num(error.max) }) : fmt(T.evLimitNoMax, { file, what });
  }
  if (c === 'time') return fmt(T.evTime, { file, s: num(QUIET / 1000) });
  if (c === 'memory') return fmt(T.evMemory, { file });
  if (c === 'engine') return T.evEngine;
  if (c === 'crashed') return fmt(T.evCrashed, { file });
  return fmt(T.evDamaged, { file });
}
const NOTICE = { // engine notice codes -> sentence keys (several codes share one sentence)
  'charset-guessed': 'evNoteGuessed', 'header-charset-guessed': 'evNoteGuessed', 'signature-not-verified': 'evNoteSigned', encrypted: 'evNoteEncrypted', 'encrypted-part': 'evNoteEncrypted', 'smime-part': 'evNoteSmime',
  'tnef-not-opened': 'evNoteTnef', calendar: 'evNoteCalendar', 'boundary-not-found': 'evNoteBroken', 'multipart-without-boundary': 'evNoteBroken', 'missing-close-boundary': 'evNoteBroken', 'bad-content-type': 'evNoteBroken',
  'unknown-transfer-encoding': 'evNoteBroken', 'headers-truncated': 'evNoteHeadersCut', limit: 'evNoteRecipients', 'storages-too-deep': 'evNoteStoragesDeep', 'nested-too-deep': 'evNoteDeep', 'exchange-address': 'evNoteExchange', 'rtf-as-text': 'evNoteRtf', 'rtf-damaged': 'evNoteRtfDamaged', 'rtf-crc-mismatch': 'evNoteRtfDamaged',
  'ole-attachment': 'evNoteOle', 'attachment-damaged': 'evNoteDamaged', 'container-damaged': 'evNoteDamaged', 'html-not-shown': 'evNoteHtmlNot', 'nesting-flattened': 'evNoteFlattened',
};
function notes(m) {
  const out = [], seen = new Set();
  for (const n of m.notices) { const k = NOTICE[n.code]; if (k && !seen.has(k) && T[k]) { seen.add(k); out.push(fmt(T[k], { ...Object.fromEntries(Object.entries(n).filter(([, v]) => typeof v === 'number').map(([a, v]) => [a, num(v)])), charset: m.guessed || '?', kind: m.encrypted === 'pgp' ? 'PGP' : 'S/MIME' })); } }
  const b = m.html && m.html.blocked;
  if (b) {
    const outside = b.external + b.cssImports + b.base;
    if (outside) out.push(fmt(b.trackers ? T.evNoteOutsideTrackers : T.evNoteOutside, { n: num(outside), t: num(b.trackers) }));
    if (b.scripts + b.handlers) out.push(fmt(T.evNoteScripts, { n: num(b.scripts + b.handlers) }));
    if (b.frames + b.forms) out.push(fmt(T.evNoteFrames, { n: num(b.frames + b.forms) }));
    if (b.cidMissing) out.push(fmt(T.evNoteCidMissing, { n: num(b.cidMissing) }));
    if (m.html.truncated) out.push(T.evNoteTruncated);
  }
  if (m.textFromHtml && !m.html) out.push(T.evNoteTextFromHtml);
  return out;
}

// ---------- one message ----------
const kindName = (m, file) => (m.format === 'msg' ? T.evKindMsg : /\.emlx$/i.test(file) ? T.evKindEmlx : T.evKindEml);
function headRow(label, value) { return value ? [el('dt', {}, label), el('dd', {}, value)] : []; }
function addressRow(label, a) { return a && a.text ? headRow(label, a.count > a.shown ? `${a.text} ${fmt(T.evMoreAddresses, { n: num(a.count - a.shown) })}` : a.text) : []; }
function link(blob, name, label, cls = 'dl btn') {
  const u = URL.createObjectURL(blob); urls.push(u);
  return el('a', { href: u, download: name, class: cls }, label);
}
function saveBlob(blob, name) { // a save started from a button (a file the page had to fetch from the worker first)
  const u = URL.createObjectURL(blob); urls.push(u);
  const a = el('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove();
}
function drawMessage(m, where) {
  document.getElementById('ev-msg')?.remove();
  const stem = baseName(m.subject || where.file);
  const box = el('section', { class: 'ev-msg', id: 'ev-msg', 'aria-labelledby': 'ev-subject' });
  if (m.where.length) box.append(el('p', {}, el('button', { type: 'button', class: 'btn', id: 'ev-back' }, T.evBack)));
  box.append(el('h2', { id: 'ev-subject', class: 'ev-subject' }, m.subject || T.evNoSubject));
  const d = dateLines(m.date);
  const dateKids = [];
  if (d && d.local) { dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateLocal, { date: d.local }))); if (d.original) dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateSender, { date: d.original }))); }
  else if (d) dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateUnread, { date: d.written })));
  const head = el('dl', { class: 'ev-head' },
    ...addressRow(T.evFrom, m.from),
    ...(m.sender.text && m.sender.text !== m.from.text ? addressRow(T.evSender, m.sender) : []),
    ...addressRow(T.evTo, m.to), ...addressRow(T.evCc, m.cc), ...addressRow(T.evBcc, m.bcc), ...addressRow(T.evReplyTo, m.replyTo),
    ...(dateKids.length ? [el('dt', {}, T.evDate), el('dd', {}, ...dateKids)] : []));
  box.append(head);
  // the buttons: print (in the frame), the saved copies
  const acts = el('div', { class: 'ev-actions' },
    el('button', { type: 'button', class: 'btn', id: 'ev-print' }, T.evPrint),
    link(new Blob([m.savedHtml], { type: 'text/html;charset=utf-8' }), `${stem}.html`, T.evSaveHtml),
    link(new Blob([m.savedText], { type: 'text/plain;charset=utf-8' }), `${stem}.txt`, T.evSaveText));
  if (where.mboxIndex != null && !m.where.length) acts.append(el('button', { type: 'button', class: 'btn', id: 'ev-raw' }, T.evSaveEml));
  box.append(acts);
  const ns = notes(m);
  if (ns.length) box.append(el('ul', { class: 'ev-notes' }, ...ns.map((x) => el('li', {}, x))));
  // the attachments: name, type, size, a download (always application/octet-stream, never opened here)
  const atts = m.attachments.filter((a) => !a.inBody);
  const pics = m.attachments.filter((a) => a.inBody);
  if (atts.length || pics.length) {
    const sec = el('section', { class: 'ev-atts', 'aria-labelledby': 'ev-atts-h' }, el('h3', { id: 'ev-atts-h' }, fmt(atts.length === 1 ? T.evAttOne : T.evAtts, { n: num(atts.length) })));
    const row = (a) => {
      const meta = [a.type, humanSize(a.size)];
      if (a.inBody) meta.push(T.evInBody);
      const li = el('li', {}, el('span', { class: 'ev-att-name' }, a.name), el('span', { class: 'ev-att-meta' }, meta.join(' · ')));
      if (a.rawName) li.append(el('span', { class: 'ev-att-meta' }, fmt(T.evRawName, { name: a.rawName })));
      const btns = el('span', { class: 'ev-att-btns' });
      if (a.message) btns.append(el('button', { type: 'button', class: 'btn', 'data-nested': String(a.n), 'aria-label': `${T.evShowNested}: ${a.name}` }, T.evShowNested));
      if (a.notOpened && !a.size) li.append(el('span', { class: 'ev-att-meta' }, a.notOpened === 'ole-object' ? T.evNotOle : a.notOpened === 'by-reference' ? T.evNotRef : T.evNotStored));
      else { const dl = link(a.blob, a.name, T.evDownload); dl.setAttribute('aria-label', `${T.evDownload}: ${a.name}`); btns.append(dl); }
      li.append(btns);
      if (a.tnef) li.append(el('p', { class: 'ev-warn' }, T.evTnefFile));
      else if (a.smime || a.pgp) li.append(el('p', { class: 'ev-warn' }, a.signature ? T.evSigFile : T.evSealedFile));
      else if (a.risky) li.append(el('p', { class: 'ev-warn' }, T.evRisky));
      return li;
    };
    if (atts.length) sec.append(el('ul', { class: 'ev-att-list' }, ...atts.map(row)));
    if (atts.length > 1) sec.append(el('p', {}, el('button', { type: 'button', class: 'btn', id: 'ev-zip' }, fmt(T.evZip2, { n: num(atts.length) }))));
    if (pics.length) sec.append(el('details', { class: 'ev-pics' }, el('summary', {}, fmt(T.evPics, { n: num(pics.length) })), el('ul', { class: 'ev-att-list' }, ...pics.map(row))));
    box.append(sec);
  }
  // all header fields, as written in the file
  if (m.headers.length) {
    const all = el('dl', { class: 'ev-all' });
    for (const h of m.headers) all.append(el('dt', {}, h.name), el('dd', {}, h.value));
    const more = m.headerCount > m.headers.length ? [el('p', { class: 'hint' }, fmt(T.evMoreHeaders, { n: num(m.headers.length), total: num(m.headerCount) }))] : [];
    box.append(el('details', { class: 'ev-allh' }, el('summary', {}, fmt(T.evAllHeaders, { n: num(m.headerCount) })), all, ...more));
  }
  // formatted or text only
  if (m.html) {
    const name = 'ev-view';
    box.append(el('fieldset', { class: 'ev-switch' }, el('legend', {}, T.evShow),
      el('label', {}, el('input', { type: 'radio', name, value: 'html', checked: '' }), ' ', T.evShowHtml),
      el('label', {}, el('input', { type: 'radio', name, value: 'text' }), ' ', m.textFromHtml ? T.evShowTextMade : T.evShowText)));
  }
  box.append(el('p', { class: 'hint ev-link', id: 'ev-link', 'aria-live': 'polite' }));
  output.append(box);
  state.message = m; state.where = where;
  showFrame(m.html || m.textDoc);
}
function current() { return state && state.message; }

output.addEventListener('change', (e) => {
  const m = current(); if (!m || e.target.name !== 'ev-view') return;
  showFrame(e.target.value === 'text' ? m.textDoc : m.html);
});
output.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !state) return;
  const m = current();
  if (b.id === 'ev-print') { if (frame && frame.shown) frame.f.contentWindow.postMessage({ print: true }, '*'); return; }
  if (b.id === 'ev-zip' && m) {
    const atts = m.attachments.filter((a) => !a.inBody && a.size);
    const names = uniqueNames(atts.map((a) => a.name));
    b.disabled = true;
    try {
      const z = await zipBlob(atts.map((a, k) => ({ name: names[k], blob: a.blob })));
      if (!z) setStatus(T.zipTooBig, 'err'); else { saveBlob(z, `${baseName(m.subject || state.file.name)}-attachments.zip`); setStatus(fmt(T.evZipSaved, { n: num(atts.length) }), 'ok'); }
    } catch (x) { console.warn(x); setStatus(T.zipNotLoaded, 'err'); }
    b.disabled = false;
    return;
  }
  if (b.id === 'ev-raw' && state.where && state.where.mboxIndex != null) {
    const r = await work({ type: 'raw', index: state.where.mboxIndex });
    if (r.error) { setStatus(sentence(r.error, state.file.name), 'err'); return; }
    const name = `${baseName(m.subject || 'message')}.eml`;
    saveBlob(r.blob, name); setStatus(fmt(T.evEmlSaved, { file: name }), 'ok');
    return;
  }
  if (b.dataset.nested != null && m) return openNested([...m.where, Number(b.dataset.nested)]);
  if (b.id === 'ev-back' && m) return openNested(m.where.slice(0, -1));
  if (b.dataset.row != null) return pick(Number(b.dataset.row));
  if (b.dataset.page != null) { state.mbox.page = Number(b.dataset.page); return drawList(); }
});
output.addEventListener('submit', (e) => {
  if (e.target.id !== 'ev-goto' || !state || !state.mbox) return;
  e.preventDefault();
  const v = Math.round(Number(document.getElementById('ev-page').value));
  const last = Math.max(1, Math.ceil(state.mbox.count / PAGE));
  if (Number.isFinite(v)) { state.mbox.page = Math.min(last, Math.max(1, v)) - 1; drawList(); }
});
async function openNested(path) {
  const r = await work({ type: 'nested', path, labels: LABELS });
  if (r.error) { setStatus(sentence(r.error, state.file.name), 'err'); return; }
  drawMessage(r.message, state.where);
  setStatus(path.length ? fmt(T.evNestedShown, { subject: r.message.subject || T.evNoSubject }) : fmt(T.evOuterShown, { subject: r.message.subject || T.evNoSubject }), 'ok');
  document.getElementById('ev-subject').scrollIntoView({ block: 'nearest' });
}

// ---------- an mbox: the list and one message picked from it ----------
const dateShort = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
async function drawList() {
  const s = state.mbox, file = state.file.name;
  const last = Math.max(1, Math.ceil(s.count / PAGE));
  const r = await work({ type: 'list', start: s.page * PAGE, count: PAGE });
  if (r.error) { setStatus(sentence(r.error, file), 'err'); return; }
  const first = s.page * PAGE;
  const list = el('ol', { class: 'ev-list', start: String(first + 1) }, ...r.rows.map((x) => el('li', {}, el('button', { type: 'button', class: 'ev-row', 'data-row': String(x.i), ...(x.i === s.picked ? { 'aria-current': 'true' } : {}) },
    el('span', { class: 'ev-row-subject' }, x.subject || T.evNoSubject),
    el('span', { class: 'ev-row-meta' }, [x.from || x.address || T.evNoSender, x.date ? dateShort.format(Date.parse(x.date)) : T.evNoDate, humanSize(x.size)].join(' · '))))));
  const nav = el('div', { class: 'ev-pager' },
    el('button', { type: 'button', class: 'btn', 'data-page': String(Math.max(0, s.page - 1)), ...(s.page === 0 ? { disabled: '' } : {}) }, T.evPrev),
    el('button', { type: 'button', class: 'btn', 'data-page': String(Math.min(last - 1, s.page + 1)), ...(s.page >= last - 1 ? { disabled: '' } : {}) }, T.evNext),
    ...(last > 2 ? [el('form', { id: 'ev-goto', class: 'ev-goto' }, el('label', { for: 'ev-page' }, T.evPage), el('input', { id: 'ev-page', type: 'number', min: '1', max: String(last), value: String(s.page + 1), inputmode: 'numeric' }), el('button', { type: 'submit', class: 'btn' }, T.evGo))] : []));
  const box = el('section', { class: 'ev-box', id: 'ev-box', 'aria-labelledby': 'ev-box-h' },
    el('h2', { id: 'ev-box-h' }, fmt(T.evListTitle, { file })),
    el('p', { class: 'hint', id: 'ev-range' }, fmt(T.evRange, { a: num(first + 1), b: num(first + r.rows.length), n: num(s.count), page: num(s.page + 1), pages: num(last) })),
    list, ...(last > 1 ? [nav] : []));
  const old = document.getElementById('ev-box');
  if (old) old.replaceWith(box); else output.append(box);
}
async function pick(i) {
  const s = state.mbox; if (!s) return;
  s.picked = i;
  for (const b of output.querySelectorAll('.ev-row')) if (Number(b.dataset.row) === i) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  setStatus(fmt(T.evOpening, { n: num(i + 1) }));
  const r = await work({ type: 'show', index: i, labels: LABELS });
  if (state.mbox !== s || s.picked !== i) return;
  if (r.error) { document.getElementById('ev-msg')?.remove(); hideFrame(); output.append(el('section', { class: 'ev-msg', id: 'ev-msg' }, el('p', { class: 'cx-err' }, fmt(T.evMboxOneFailed, { n: num(i + 1), why: sentence(r.error, fmt(T.evNth, { n: num(i + 1) })) })))); setStatus(fmt(T.evMboxOneFailed, { n: num(i + 1), why: '' }).trim(), 'err'); return; }
  drawMessage(r.message, { file: state.file.name, mboxIndex: i });
  setStatus(fmt(T.evPicked, { n: num(i + 1), subject: r.message.subject || T.evNoSubject }), 'ok');
  document.getElementById('ev-msg').scrollIntoView({ block: 'start' });
}

// ---------- Open email ----------
// a chosen file refused from its size alone, before the worker is given it (null: it goes on); the worker holds each
// kind's own limit as it opens the file (src/mail-worker.js open). tests/hostile-seeds/email-file-viewer.mjs runs both
function beforeReading(f) {
  if (!f.size) return sentence({ code: 'empty' }, f.name);
  if (f.size > SIZE.mbox) return sentence({ code: 'big', max: SIZE.mbox, mbox: true }, f.name);
  return null;
}
document.getElementById('run').addEventListener('click', () => run(async () => {
  hideFrame();
  for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  const f = picker.files[0];
  if (!f) throw new UserError(T.needFile);
  state = { file: f, mbox: null, message: null, where: null };
  const mine = state;
  const before = beforeReading(f);
  if (before) throw new UserError(before);
  warm();
  const t0 = performance.now();
  const r = await work({ type: 'open', file: f, labels: LABELS }, (p) => setStatus(fmt(T.evIndexing, { pct: Math.floor(p.progress * 100), n: num(p.messages) })));
  if (state !== mine) return { say: '' };
  if (r.error) throw new UserError(sentence(r.error, f.name), r.error.why ? String(r.error.why) : undefined);
  const ms = Math.round(performance.now() - t0);
  if (r.kind === 'mbox') {
    state.mbox = { count: r.count, page: 0, picked: -1 };
    output.append(el('p', { class: 'sl-result' }, fmt(T.evMboxSummary, { file: f.name, n: num(r.count), size: humanSize(r.size), ms: num(ms) })));
    await drawList();
    return { say: fmt(T.evMboxDone, { n: num(r.count) }) };
  }
  const m = r.message;
  const atts = m.attachments.filter((a) => !a.inBody).length;
  output.append(el('p', { class: 'sl-result' }, fmt(r.single ? T.evSummaryMbox1 : atts === 1 ? T.evSummaryOne : atts ? T.evSummary : T.evSummaryNone, { file: f.name, kind: kindName(m, f.name), n: num(atts), ms: num(ms) })));
  drawMessage(m, r.single ? { file: f.name, mboxIndex: 0 } : { file: f.name });
}, { autoSave: false }));
