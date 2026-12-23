import { T, el, fmt, filePicker, run, setStatus, UserError, afterLoad, humanSize, baseName, zipBlob, preloadZip } from '../common.js';
import { LIMITS, SIZE, cleanLine, dateLines, linkOf, canSave, zipFiles, notesBlock, tailText, withNotes, typeKey, shortName } from '../mail-view.js';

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
const LABELS = { from: T.evFrom, sender: T.evSender, to: T.evTo, cc: T.evCc, bcc: T.evBcc, replyTo: T.evReplyTo, date: T.evDate, subject: T.evSubject, more: T.evMoreAddresses };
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
// What stands after the message: the notes that can wait, the attachments, all header fields. Not in #output: the frame
// comes between, and it cannot go into #output, because an iframe that is moved or taken out of the page (run() empties
// #output) loads its document again, which frameFor takes for a frame that was sent somewhere, and makes a new one.
const below = el('div', { class: 'output ev-below' });
views.after(below);
function clearMessage() { document.getElementById('ev-msg')?.remove(); below.replaceChildren(); }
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
  if (doc) { showFrame(doc); frame.from = st.from; }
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
    if (st.from) { bringIn(st.f, document.getElementById(st.from)); st.from = ''; }
  } else if (typeof d.link === 'string') {
    const box = document.getElementById('ev-link');
    if (!box) return;
    const { url, web } = linkOf(d.link);
    box.replaceChildren(fmt(T.evLink, { href: url }), ' ', web ? el('a', { href: url, rel: 'noopener noreferrer nofollow', target: '_blank' }, T.evLinkOpen) : T.evLinkNot);
  }
});

/** A newly opened message is brought into the window, as much as fits under the line that says it is open (from). */
function bringIn(f, from) {
  const r = f.getBoundingClientRect(), need = r.top + Math.min(r.height, 240) + 12 - innerHeight;
  if (need > 0) scrollBy(0, Math.min(need, Math.max(0, from ? from.getBoundingClientRect().top - 8 : 0)));
}

let warmed = false;
function warm() { if (warmed) return; warmed = true; getWorker(); frameFor(); }
// the reader (about 170 KB of script) and the frame are made when the browser is idle after the page has loaded, so a
// file can still be read if the connection drops later; when the browser asks to save data, when a file is chosen
if (!saveData) { afterLoad(warm); preloadZip(); }

const picker = filePicker({
  // .pst, .ost and .olm are taken so that the page says what they are (evPst, evZip) instead of asking for another name
  accept: 'message/rfc822,application/vnd.ms-outlook,application/mbox,.eml,.emlx,.msg,.mbox,.mbx,.pst,.ost,.olm', multiple: false, reorder: false, skipped: T.evSkippedType,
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
  'charset-guessed': 'evNoteGuessed', 'header-charset-guessed': 'evNoteGuessed', 'signature-not-verified': 'evNoteSigned', 'signed-part': 'evNoteSignedPart', encrypted: 'evNoteEncrypted', 'encrypted-part': 'evNoteEncrypted', 'smime-part': 'evNoteSmime',
  'tnef-not-opened': 'evNoteTnef', calendar: 'evNoteCalendar', 'boundary-not-found': 'evNoteBroken', 'multipart-without-boundary': 'evNoteBroken', 'missing-close-boundary': 'evNoteBroken', 'bad-content-type': 'evNoteBroken',
  'unknown-transfer-encoding': 'evNoteBroken', 'headers-truncated': 'evNoteHeadersCut', limit: 'evNoteRecipients', 'storages-too-deep': 'evNoteStoragesDeep', 'nested-too-deep': 'evNoteDeep', 'exchange-address': 'evNoteExchange', 'rtf-as-text': 'evNoteRtf', 'rtf-damaged': 'evNoteRtfDamaged', 'rtf-crc-mismatch': 'evNoteRtfDamaged',
  'ole-attachment': 'evNoteOle', 'attachment-damaged': 'evNoteDamaged', 'container-damaged': 'evNoteDamaged', 'html-not-shown': 'evNoteHtmlNot', 'nesting-flattened': 'evNoteFlattened',
  emlx: 'evNoteEmlx', 'encoded-word-guessed': 'evNoteGuessed', 'encoded-word-kept': 'evNoteWordKept', 'other-version': 'evNoteOtherVersion', 'other-item': 'evNoteOtherItem', 'smime-unreadable': 'evNoteSmimeNot', 'pgp-in-text': 'evNotePgpText', 'pgp-signed-text': 'evNotePgpSigned',
  'date-created': 'evNoteCreated', importance: 'evNoteImportance', sensitivity: 'evNoteSensitivity', 'pictures-over-limit': 'evNotePicturesMany', 'output-truncated': 'evNoteTruncated',
};
// "drawings (SVG): 2, video: 1" from the counts by kind; T.evOther names each kind
const leftList = (left) => T.evOther.split('|').map((x) => x.split('=')).filter(([k]) => left && left[k]).map(([k, name]) => `${name}: ${num(left[k])}`).join(', ');
/** The notes of a message as sentences. keys: filled with the string key of each, in the same order. */
function notes(m, keys = []) {
  const out = [], seen = new Set();
  const say = (k, v = {}, more = '') => { out.push(fmt(T[k], v) + more); keys.push(k); };
  for (const n of m.notices) {
    const k = NOTICE[n.code];
    if (!k || seen.has(k) || !T[k]) continue;
    if (n.code === 'signed-part' && m.notices.some((x) => x.code === 'signature-not-verified')) continue; // the whole email is
    seen.add(k);
    // the notice's own numbers and words; the guessed character set; the limit on pictures as the size of the picture
    // files (the engine counts their base64 text, 4 characters for 3 bytes)
    const own = Object.fromEntries(Object.entries(n).map(([a, v]) => [a, typeof v === 'number' ? num(v) : v]));
    say(k, { ...own, charset: k === 'evNoteWordKept' ? n.charset : m.guessed || n.charset || '?', kind: /pgp/i.test([n.kind, n.protocol]) ? 'PGP' : n.kind === 'other' ? 'multipart/encrypted' : 'S/MIME', size: limitSize((n.max || 0) * 3 / 4) });
  }
  // what the message's HTML had that is not shown: each count of safeHtml is said here or is part of one that is
  // (tests/counts-said.test.mjs lists every one of them)
  const b = m.html && m.html.blocked;
  if (b) {
    const web = b.external - b.paths - b.undrawn; // external counts every address nothing is loaded from
    if (web) say(b.trackers ? 'evNoteOutsideTrackers' : 'evNoteOutside', { n: num(web), t: num(b.trackers) });
    if (b.paths) say('evNotePaths', { n: num(b.paths) });
    if (b.undrawn) say('evNoteUndrawn', { n: num(b.undrawn) });
    if (b.cidMissing) say('evNoteCidMissing', { n: num(b.cidMissing) });
    if (b.cidNotDrawn) say('evNoteCidNotDrawn', { n: num(b.cidNotDrawn) });
    if (b.other) say('evNoteOther', { list: leftList(m.html.leftOut) });
    if (b.scripts + b.handlers) say('evNoteScripts', { n: num(b.scripts + b.handlers) });
    if (b.frames + b.forms) say('evNoteFrames', { n: num(b.frames + b.forms) }, b.forms ? ' ' + T.evFormWords : '');
    if (b.refresh) say('evNoteRefresh', { n: num(b.refresh) });
    if (b.links) say('evNoteLinks', { n: num(b.links) });
    if (b.styleRules + b.positions) say('evNoteStyles', { n: num(b.styleRules + b.positions) });
  }
  if (m.textFromHtml && !m.html) say('evNoteTextFromHtml');
  return out;
}

// the notes to read before the message, in this order: it is not an email, not to be opened or not all here, signed,
// pictures that are missing from it, style rules left out. The others stand after the message.
const BEFORE = ['evNoteOtherItem', 'evNoteEncrypted', 'evNoteSmimeNot', 'evNoteHtmlNot', 'evNoteTruncated', 'evNoteDamaged', 'evNoteRtfDamaged', 'evNoteBroken', 'evNoteSigned', 'evNoteSignedPart', 'evNotePgpSigned', 'evNotePgpText',
  'evNoteOutsideTrackers', 'evNoteOutside', 'evNotePaths', 'evNoteCidMissing', 'evNoteCidNotDrawn', 'evNoteUndrawn', 'evNotePicturesMany', 'evNoteStyles'];
const noteList = (lines) => el('ul', { class: 'ev-notes' }, ...lines.map((x) => el('li', {}, x)));

// ---------- one message ----------
// why there is no file to download, on the attachment's own line ('' when there is one)
const noFile = (a) => (a.item ? T.evNotItem : canSave(a) ? '' : a.notOpened === 'ole-object' ? T.evNotOle : a.notOpened === 'by-reference' ? T.evNotRef : T.evNotStored);
const attLine = (a) => `${a.name} (${a.item ? a.type : `${a.type}, ${humanSize(a.size)}`})`;
// what the saved and printed copies say beside the message: the attachments by name (their files are not in the copy),
// and the same notes as on the page
function tailOf(m, ns, inText) {
  const atts = m.attachments.filter((a) => !a.inBody), pics = m.attachments.filter((a) => a.inBody);
  const all = inText && m.html && m.textFromHtml ? [T.evTailTextMade, ...ns] : ns; // what this text has not, or has more, than the message as shown
  return [
    ...(atts.length ? [{ title: fmt(T.evTailAtts, { n: num(atts.length) }), lines: atts.map(attLine) }] : []),
    ...(inText && pics.length ? [{ title: fmt(T.evTailPics, { n: num(pics.length) }), lines: pics.map(attLine) }] : []),
    ...(all.length ? [{ title: T.evTailNotes, lines: all }] : []),
  ];
}
const kindName = (m, file) => (m.format === 'msg' ? T.evKindMsg : /\.emlx$/i.test(file) ? T.evKindEmlx : T.evKindEml);
function headRow(label, value) { return value ? [el('div', {}, el('dt', {}, label), ' ', el('dd', {}, ...[value].flat()))] : []; } // (a pair in a <div>: on a narrow screen it is one paragraph)
/** A field of people. Of a long list the first ones, and a button that shows the others in their place, or takes them back. */
function addressRow(label, a) {
  if (!a || !a.text) return [];
  const all = a.count > a.shown ? `${a.text} ${fmt(T.evMoreAddresses, { n: num(a.count - a.shown) })}` : a.text;
  if (!a.first) return headRow(label, all);
  const who = el('span'), b = el('button', { type: 'button', class: 'ev-more' });
  const draw = (open) => { who.textContent = open ? all : a.first.text; b.setAttribute('aria-expanded', String(open)); const words = open ? T.evFewer : fmt(T.evMoreAddresses, { n: num(a.first.more) }); b.textContent = words; b.setAttribute('aria-label', `${words} (${label})`); };
  b.addEventListener('click', () => draw(b.getAttribute('aria-expanded') !== 'true'));
  draw(false);
  return headRow(label, [who, ' ', b]);
}
function link(blob, name, label, cls = 'dl btn') {
  const u = URL.createObjectURL(blob); urls.push(u);
  return el('a', { href: u, download: name, class: cls }, label);
}
function saveBlob(blob, name) { // a save started from a button (a file the page had to fetch from the worker first)
  const u = URL.createObjectURL(blob); urls.push(u);
  const a = el('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove();
}
const KIND = new Map(T.evTypes.split('|').map((x) => x.split('='))); // key of typeKey -> what the page calls it
/** The line above the message that says which files come with it and leads to them. */
function attachmentLine(atts) {
  const n = atts.length, names = atts.slice(0, 3).map((a) => shortName(a.name)).join(', ') + (n > 3 ? ' ' + fmt(T.evMoreAddresses, { n: num(n - 3) }) : '');
  const a = el('a', { href: '#ev-atts-h' }, fmt(n === 1 ? T.evJumpOne : T.evJump, { n: num(n), names }));
  a.addEventListener('click', (e) => { e.preventDefault(); const h = document.getElementById('ev-atts-h'); h.scrollIntoView({ block: 'start' }); h.focus({ preventScroll: true }); }); // (the address of the page stays as it is)
  return el('p', { class: 'ev-jump' }, a);
}
function drawMessage(m, where) {
  clearMessage();
  const stem = baseName(m.subject || where.file);
  const box = el('section', { class: 'ev-msg', id: 'ev-msg', 'aria-labelledby': 'ev-subject' });
  if (m.where.length) box.append(el('p', {}, el('button', { type: 'button', class: 'btn', id: 'ev-back' }, T.evBack)));
  box.append(el('h2', { id: 'ev-subject', class: 'ev-subject', tabindex: '-1' }, m.subject || T.evNoSubject));
  const d = dateLines(m.date);
  const dateKids = [];
  if (d && d.local) { dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateLocal, { date: d.local }))); if (d.original) dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateSender, { date: d.original }))); }
  else if (d) dateKids.push(el('span', { class: 'ev-date' }, fmt(T.evDateUnread, { date: d.written })));
  const head = el('dl', { class: 'ev-head' },
    ...addressRow(T.evFrom, m.from),
    ...(m.sender.text && m.sender.text !== m.from.text ? addressRow(T.evSender, m.sender) : []),
    ...addressRow(T.evTo, m.to), ...addressRow(T.evCc, m.cc), ...addressRow(T.evBcc, m.bcc), ...addressRow(T.evReplyTo, m.replyTo),
    ...(dateKids.length ? headRow(T.evDate, dateKids) : []));
  box.append(head);
  // the buttons: print (in the frame), the saved copies
  const keys = [], ns = notes(m, keys), shownTail = tailOf(m, ns, false), textTail = tailOf(m, ns, true);
  const acts = el('div', { class: 'ev-actions' },
    el('button', { type: 'button', class: 'btn', id: 'ev-print' }, T.evPrint),
    link(new Blob([withNotes(m.savedHtml, notesBlock(shownTail, true))], { type: 'text/html;charset=utf-8' }), `${stem}.html`, T.evSaveHtml),
    link(new Blob([m.savedText, tailText(textTail)], { type: 'text/plain;charset=utf-8' }), `${stem}.txt`, T.evSaveText));
  if (where.mboxIndex != null && !m.where.length) acts.append(el('button', { type: 'button', class: 'btn', id: 'ev-raw' }, T.evSaveEml));
  box.append(acts);
  // each note once: those to know before reading here (past three, the rest folded), the others under the message
  const first = ns.map((text, i) => [BEFORE.indexOf(keys[i]), text]).filter(([at]) => at !== -1).sort((a, b) => a[0] - b[0]).map(([, text]) => text), later = ns.filter((_, i) => !BEFORE.includes(keys[i]));
  if (first.length) box.append(noteList(first.slice(0, 3)));
  if (first.length > 3) box.append(el('details', { class: 'ev-fold' }, el('summary', {}, fmt(first.length === 4 ? T.evNoteOne : T.evNoteMore, { n: num(first.length - 3) })), noteList(first.slice(3))));
  if (later.length) below.append(noteList(later));
  // the attachments: name, type, size, a download (always application/octet-stream, never opened here)
  const atts = m.attachments.filter((a) => !a.inBody);
  const pics = m.attachments.filter((a) => a.inBody);
  if (atts.length) box.append(attachmentLine(atts));
  if (atts.length || pics.length) {
    const sec = el('section', { class: 'ev-atts', 'aria-labelledby': 'ev-atts-h' }, el('h3', { id: 'ev-atts-h', tabindex: '-1' }, fmt(atts.length === 1 ? T.evAttOne : T.evAtts, { n: num(atts.length) })));
    const row = (a) => {
      const kind = KIND.get(typeKey(a.type, a.name)); // the type as the email writes it stays in the title, and in the saved copies
      const meta = [kind || a.type, ...(a.item ? [] : [humanSize(a.size).replace(' ', '\u00a0')]), ...(a.inBody ? [T.evInBody] : [])];
      const what = el('div', { class: 'ev-att-what' }, el('span', { class: 'ev-att-name' }, a.name), ' ', el('span', { class: 'ev-att-meta', ...(kind ? { title: a.type } : {}) }, meta.join(' · ')));
      const li = el('li', { ...(a.message && !noFile(a) ? { class: 'ev-att-two' } : {}) }, what);
      if (a.rawName) what.append(el('span', { class: 'ev-att-meta ev-att-line' }, fmt(T.evRawName, { name: a.rawName })));
      const btns = el('span', { class: 'ev-att-btns' });
      if (a.message) btns.append(el('button', { type: 'button', class: 'btn', 'data-nested': String(a.n), 'aria-label': `${T.evShowNested}: ${a.name}` }, T.evShowNested));
      if (noFile(a)) what.append(el('span', { class: 'ev-att-meta ev-att-line' }, noFile(a)));
      else { const dl = link(a.blob, a.name, T.evDownload); dl.setAttribute('aria-label', `${T.evDownload}: ${a.name}`); btns.append(dl); }
      if (btns.firstChild) li.append(btns);
      if (a.tnef) li.append(el('p', { class: 'ev-warn' }, T.evTnefFile));
      else if (a.smime || a.pgp) li.append(el('p', { class: 'ev-warn' }, a.signature ? T.evSigFile : a.opened ? T.evSignedOpened : a.pgp || a.sealed === 'enveloped' || (m.encrypted === 'smime' && a.sealed === 'unreadable') ? T.evSealedFile : T.evSmimeFile));
      else if (a.risky) li.append(el('p', { class: 'ev-warn' }, T.evRisky));
      return li;
    };
    if (atts.length) sec.append(el('ul', { class: 'ev-att-list' }, ...atts.map(row)));
    const files = zipFiles(m).length;
    if (files > 1) sec.append(el('p', {}, el('button', { type: 'button', class: 'btn', id: 'ev-zip' }, files === atts.length ? fmt(T.evZip2, { n: num(files) }) : fmt(T.evZipSome, { n: num(files), total: num(atts.length) }))));
    if (pics.length) sec.append(el('details', { class: 'ev-pics' }, el('summary', {}, fmt(T.evPics, { n: num(pics.length) })), el('ul', { class: 'ev-att-list' }, ...pics.map(row))));
    below.append(sec);
  }
  // all header fields, as written in the file
  if (m.headers.length) {
    const all = el('dl', { class: 'ev-all' });
    for (const h of m.headers) all.append(el('dt', {}, h.name), el('dd', {}, h.value));
    const more = m.headerCount > m.headers.length ? [el('p', { class: 'hint' }, fmt(T.evMoreHeaders, { n: num(m.headers.length), total: num(m.headerCount) }))] : [];
    if (m.headers.some((h) => h.value.length > LIMITS.header)) more.push(el('p', { class: 'hint' }, fmt(T.evHeaderCut, { max: num(LIMITS.header) })));
    below.append(el('details', { class: 'ev-allh' }, el('summary', {}, fmt(T.evAllHeaders, { n: num(m.headerCount) })), all, ...more));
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
  // in the frame this block is for printing only (HEAD_CSS), as the header lines above it are; each view has its own
  if (m.html) m.html.html = withNotes(m.html.html, notesBlock(shownTail, false));
  m.textDoc.html = withNotes(m.textDoc.html, notesBlock(textTail, false));
  state.message = m; state.where = where;
  showFrame(m.html || m.textDoc);
  frame.from = state.mbox ? 'ev-msg' : 'status'; // (a list of emails stands between the status line and the message)
}
function current() { return state && state.message; }

output.addEventListener('change', (e) => {
  const m = current(); if (!m || e.target.name !== 'ev-view') return;
  showFrame(e.target.value === 'text' ? m.textDoc : m.html);
});
const onClick = async (e) => {
  const b = e.target.closest('button'); if (!b || !state) return;
  const m = current();
  if (b.id === 'ev-print') { if (frame && frame.shown) frame.f.contentWindow.postMessage({ print: true }, '*'); return; }
  if (b.id === 'ev-zip' && m) {
    const files = zipFiles(m);
    b.disabled = true;
    try {
      const z = await zipBlob(files);
      if (!z) setStatus(T.zipTooBig, 'err'); else { saveBlob(z, `${baseName(m.subject || state.file.name)}-attachments.zip`); setStatus(fmt(T.evZipSaved, { n: num(files.length) }), 'ok'); }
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
};
output.addEventListener('click', onClick);
below.addEventListener('click', onClick);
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
  const h = document.getElementById('ev-subject'); // the button that was pressed is gone, and stood under the message
  h.scrollIntoView({ block: 'nearest' }); h.focus({ preventScroll: true });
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
  if (r.error) { clearMessage(); hideFrame(); output.append(el('section', { class: 'ev-msg', id: 'ev-msg' }, el('p', { class: 'cx-err' }, fmt(T.evMboxOneFailed, { n: num(i + 1), why: sentence(r.error, fmt(T.evNth, { n: num(i + 1) })) })))); setStatus(fmt(T.evMboxOneFailed, { n: num(i + 1), why: '' }).trim(), 'err'); return; }
  drawMessage(r.message, { file: state.file.name, mboxIndex: i });
  setStatus(fmt(T.evPicked, { n: num(i + 1), subject: r.message.subject || T.evNoSubject }), 'ok');
  document.getElementById('ev-msg').scrollIntoView({ block: 'start' });
}

// ---------- Open email ----------
// a chosen file refused from its size alone, before the worker is given it (null: it goes on); the worker holds each
// kind's own limit as it opens the file (src/mail-worker.js open). tests/hostile-seeds/email-file-viewer.mjs runs both
function beforeReading(f) {
  if (!f.size) return sentence({ code: 'empty' }, f.name);
  if (/\.(pst|ost|olm)$/i.test(f.name)) return null; // the reader says what such a file is, whatever its size
  if (f.size > SIZE.mbox) return sentence({ code: 'big', max: SIZE.mbox, mbox: true }, f.name);
  return null;
}
document.getElementById('run').addEventListener('click', () => run(async () => {
  hideFrame(); clearMessage();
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
