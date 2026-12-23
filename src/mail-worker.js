// Email File Viewer: reads the chosen file off the page's main thread, with the mail engine (src/mail/, a copy of
// bets/webtools/engines/mail/src, file names and contents unchanged: tests/mail-view.mjs compares them).
// A module worker. The page stops it when a job takes longer than its time limit or the worker fails, and starts a
// new one for the next file (src/tools/email-file-viewer.js).
//
// Everything the page shows comes from here as short text (cut and cleaned in src/mail-view.js), and the HTML body only
// as safeHtml's output prepared for the sandboxed frame. Nothing is fetched: the engine has no network code, and the
// HTML is rebuilt from an allow-list in which no outside address survives (pictures, styles, frames, forms, links
// that load anything).
//
// Jobs ({ id, job }):
//   open   { file, labels }  -> { kind: 'mbox', count, size } or { kind: 'message', message }
//   list   { start, count }  -> { rows: [{ i, subject, from, date, size }] }   (mbox)
//   show   { index, labels } -> { message }                                    (one message of the mbox)
//   nested { path, labels }  -> { message }   (a message attached to the one shown: path of attachment numbers)
//   raw    { index }         -> { blob }      (the bytes of one mbox message, quoting undone, for saving as .eml)
import { openEml, openMsg, ofAttached, detectFormat, indexMbox, readMboxBytes, blobSource, safeHtml, pictureDataUrl } from './mail/index.js';
import { LIMITS, SIZE, cleanLine, people, addNotice, savedAddresses, attachmentName, forFrame, headBlock, HEAD_CSS, textDocument, savedHtml, savedText, safeName } from './mail-view.js';

let mbox = null; // { source, index } of the chosen mbox
let top = null; // the engine's result for the message shown (nested messages are found from it)

const err = (code, extra = {}) => ({ error: { code, ...extra } });

// the date as written in the header; an Outlook item keeps only the moment (in UTC), so it is written as that
function dateText(d) {
  if (!d) return '';
  if (d.text) return cleanLine(d.text, 200);
  const t = d.iso ? new Date(d.iso) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toUTCString() : '';
}

// what the page needs of one engine result
function present(r, labels, where) {
  const m = {
    format: r.format, // 'eml' | 'msg'
    subject: cleanLine(r.subject || '', LIMITS.line),
    from: people(r.from), sender: people(r.sender), replyTo: people(r.replyTo),
    to: people(r.to), cc: people(r.cc), bcc: people(r.bcc),
    date: r.date ? { iso: r.date.iso || null, offset: r.date.offset ?? null, text: dateText(r.date) } : null,
    messageClass: r.messageClass ? cleanLine(r.messageClass, 100) : null,
    encrypted: r.encrypted || null,
    headers: (r.headers || []).slice(0, LIMITS.headers).map((h) => ({ name: cleanLine(h.name, 200), value: cleanLine(h.value, LIMITS.header) })),
    headerCount: (r.headers || []).length,
    notices: [],
    where, // path of attachment numbers from the top message (nested messages)
  };
  // for the saved and printed copies: every address, not only those the page has room for
  const whole = (list) => savedAddresses(list, labels);
  m.fromText = whole(r.from); m.toText = whole(r.to); m.ccText = whole(r.cc); m.bccText = whole(r.bcc); m.replyToText = whole(r.replyTo);
  m.senderText = m.sender.text !== m.from.text ? whole(r.sender) : '';
  m.dateText = m.date ? m.date.text : '';
  const notice = (n) => addNotice(m.notices, n);
  // (those about an attached email are said when it is shown)
  for (const n of r.notices || []) if (where.length || !ofAttached(n)) notice(n);
  const guess = m.notices.find((n) => n.code === 'charset-guessed') || m.notices.find((n) => n.code === 'encoded-word-guessed' || n.code === 'header-charset-guessed');
  if (guess) m.guessed = cleanLine(guess.charset || '', 40);
  // attachments: bytes as Blobs (saved as application/octet-stream by the page, never opened)
  const atts = r.attachments || [];
  // pictures by Content-ID and by Content-Location; false: in the email, of a kind that is not drawn
  const cidMap = new Map(), locationMap = new Map();
  const byCid = new Map(), byLocation = new Map(); // the attachment each of them is (two parts may have the same Content-ID)
  atts.forEach((a, k) => {
    if (!(a.cid || a.location) || !a.bytes || !a.bytes.length) return;
    const u = pictureDataUrl(a.bytes, a.mimeType) || false;
    if (a.cid && !cidMap.get(a.cid)) { cidMap.set(a.cid, u); byCid.set(a.cid, k); }
    if (a.location && !locationMap.get(a.location)) { locationMap.set(a.location, u); byLocation.set(a.location, k); }
  });
  // the body: HTML through safeHtml, or the text
  m.text = r.text || '';
  m.textFromHtml = !!r.textFromHtml;
  let view = null;
  if (r.html != null) {
    view = safeHtml(r.html, { cidMap, locationMap, linkTarget: null });
    if (view.error) { notice({ code: 'html-not-shown' }); view = null; } else view.notices.forEach(notice);
  }
  // the pictures that are in the message as shown (not all it refers to): the rest stay among the attachments
  const drawn = new Set(view ? [...view.drawn.map((c) => byCid.get(c)), ...view.drawnLocations.map((l) => byLocation.get(l))] : []);
  m.attachments = atts.map((a, k) => ({
    n: k,
    name: a.filename || !a.message ? attachmentName(a.filename || '', a.mimeType, k) : safeName((a.message.subject || '').slice(0, 100), 'message') + (r.format === 'msg' ? '.msg' : '.eml'),
    rawName: a.rawName && a.rawName !== a.filename ? cleanLine(a.rawName, LIMITS.name) : null,
    type: cleanLine(a.mimeType || 'application/octet-stream', 120),
    size: a.size || 0,
    blob: new Blob([a.bytes || new Uint8Array(0)], { type: 'application/octet-stream' }),
    risky: !!a.risky,
    inBody: drawn.has(k),
    hidden: !!a.hidden,
    tnef: !!a.tnef,
    message: !!a.message,
    notOpened: a.notOpened || null,
    item: !!a.message && a.message.format === 'msg' && !a.size, // an Outlook item stored inside this one: there is no file to save
    signature: !!a.signature || /^application\/((x-)?pkcs7|pgp)-signature$/.test(a.mimeType || ''),
    sealed: a.sealed || null,
    opened: !!a.opened,
    smime: /^application\/(x-)?pkcs7-(mime|signature)$/.test(a.mimeType || '') || !!a.sealed,
    pgp: a.mimeType === 'application/pgp-encrypted' || a.mimeType === 'application/pgp-signature' || (a.mimeType === 'application/octet-stream' && !!r.encrypted),
  }));
  if (view) {
    m.html = { ...forFrame(view.pictureStyle + view.html), blocked: view.blocked, leftOut: view.leftOut, truncated: !!view.truncated, pictures: view.pictures.length, links: view.links.length };
    m.html.css.unshift(HEAD_CSS); // first: its layer then stands above every rule of the mail
    m.html.html = headBlock(m, labels, false) + m.html.html + view.closing;
  }
  m.textDoc = textDocument(m.text, headBlock(m, labels, false));
  m.savedHtml = savedHtml(m, labels, view);
  m.savedText = savedText(m, labels);
  return m;
}

async function open(file, labels) {
  mbox = null; top = null;
  if (!file || !file.size) return err('empty');
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const kind = detectFormat(head);
  if (kind === 'mbox') {
    if (file.size > SIZE.mbox) return err('big', { max: SIZE.mbox, mbox: true });
    const source = blobSource(file);
    let last = 0;
    const index = await indexMbox(source, (p) => { const t = Date.now(); if (t - last > 250) { last = t; self.postMessage({ progress: p.bytes / p.total, messages: p.messages }); } });
    if (index.error) return { error: index.error };
    mbox = { source, index };
    if (index.count === 1) { const one = await show(0, labels); if (one.error) return one; return { kind: 'message', message: one.message, single: true }; }
    return { kind: 'mbox', count: index.count, size: index.size };
  }
  // a file of another kind is said to be one, whatever its size (an Outlook data file is often larger than an email may be)
  if (kind === 'pst' || kind === 'zip') return err('not-read', { format: kind });
  if (file.size > SIZE.message) return err('big', { max: SIZE.message });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = kind === 'cfb' ? openMsg(bytes) : openEml(bytes, { encryptedAsFile: true });
  if (r.error) return { error: r.error };
  top = r;
  return { kind: 'message', message: present(r, labels, []) };
}

function list(start, count) {
  if (!mbox) return err('no-mbox');
  const msgs = mbox.index.messages, rows = [];
  for (let i = Math.max(0, start); i < Math.min(msgs.length, start + count); i++) {
    const e = msgs[i], f = e.from;
    rows.push({ i, subject: cleanLine(e.subject || '', 200), from: f ? cleanLine(f.name || f.address || '', 120) : '', address: f ? cleanLine(f.address || '', 120) : '', date: e.date, size: e.size });
  }
  return { rows };
}

async function show(index, labels) {
  if (!mbox) return err('no-mbox');
  const e = mbox.index.messages[index];
  if (!e) return err('no-message');
  const b = await readMboxBytes(mbox.source, e);
  if (b.error) return { error: b.error };
  const r = openEml(b.bytes, { encryptedAsFile: true });
  if (r.error) return { error: r.error };
  top = r;
  return { message: present(r, labels, []) };
}

function nested(path, labels) {
  let r = top;
  for (const k of path) {
    const a = r && r.attachments && r.attachments[k];
    if (!a || !a.message) return err('no-message');
    r = a.message;
  }
  return { message: present(r, labels, path.slice()) };
}

async function raw(index) {
  if (!mbox) return err('no-mbox');
  const e = mbox.index.messages[index];
  if (!e) return err('no-message');
  const b = await readMboxBytes(mbox.source, e);
  if (b.error) return { error: b.error };
  return { blob: new Blob([b.bytes], { type: 'application/octet-stream' }) };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  try {
    let out;
    if (job.type === 'open') out = await open(job.file, job.labels);
    else if (job.type === 'list') out = list(job.start, job.count);
    else if (job.type === 'show') out = await show(job.index, job.labels);
    else if (job.type === 'nested') out = nested(job.path, job.labels);
    else if (job.type === 'raw') out = await raw(job.index);
    else out = err('bad-job');
    self.postMessage({ id, ...out });
  } catch (x) {
    const memory = x instanceof RangeError || /memory|allocation|Array buffer/i.test(String(x && x.message));
    self.postMessage({ id, error: { code: memory ? 'memory' : 'failed', why: String(x && x.message || x).slice(0, 300) } });
  }
};
