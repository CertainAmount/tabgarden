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
import { openEml, openMsg, detectFormat, indexMbox, readMboxBytes, blobSource, safeHtml, pictureDataUrl } from './mail/index.js';
import { LIMITS, SIZE, cleanLine, addressText, forFrame, headBlock, HEAD_CSS, textDocument, savedHtml, savedText, safeName } from './mail-view.js';

let mbox = null; // { source, index } of the chosen mbox
let top = null; // the engine's result for the message shown (nested messages are found from it)

const err = (code, extra = {}) => ({ error: { code, ...extra } });

function dateText(d) {
  if (!d) return '';
  return cleanLine(d.text || '', 200);
}

// what the page needs of one engine result
function present(r, labels, where) {
  const m = {
    format: r.format, // 'eml' | 'msg'
    subject: cleanLine(r.subject || '', LIMITS.line),
    from: addressText(r.from), sender: addressText(r.sender), replyTo: addressText(r.replyTo),
    to: addressText(r.to), cc: addressText(r.cc), bcc: addressText(r.bcc),
    date: r.date ? { iso: r.date.iso || null, offset: r.date.offset ?? null, text: dateText(r.date) } : null,
    messageClass: r.messageClass ? cleanLine(r.messageClass, 100) : null,
    encrypted: r.encrypted || null,
    headers: (r.headers || []).slice(0, LIMITS.headers).map((h) => ({ name: cleanLine(h.name, 200), value: cleanLine(h.value, LIMITS.header) })),
    headerCount: (r.headers || []).length,
    notices: [],
    where, // path of attachment numbers from the top message (nested messages)
  };
  m.fromText = m.from.text; m.toText = m.to.text; m.ccText = m.cc.text; m.dateText = m.date ? m.date.text : '';
  const codes = new Map();
  for (const n of r.notices || []) codes.set(n.code, (codes.get(n.code) || 0) + 1);
  for (const n of r.notices || []) if (n.code === 'charset-guessed' && !m.guessed) m.guessed = cleanLine(n.charset || '', 40);
  m.notices = [...codes].map(([code, count]) => ({ code, count }));
  // attachments: bytes as Blobs (saved as application/octet-stream by the page, never opened)
  const atts = r.attachments || [];
  const cidMap = {};
  for (const a of atts) if (a.cid && a.bytes && a.bytes.length) { const u = pictureDataUrl(a.bytes, a.mimeType); if (u) cidMap[a.cid] = u; }
  // the body: HTML through safeHtml, or the text
  m.text = r.text || '';
  m.textFromHtml = !!r.textFromHtml;
  let view = null;
  if (r.html != null) {
    view = safeHtml(r.html, { cidMap, linkTarget: null });
    if (view.error) { m.notices.push({ code: 'html-not-shown', count: 1 }); view = null; }
  }
  const used = new Set(view ? view.cids : []);
  m.attachments = atts.map((a, k) => ({
    n: k,
    name: safeName(a.filename || '', a.message ? (a.message.subject ? safeName(a.message.subject.slice(0, 100), 'message') + (r.format === 'msg' ? '.msg' : '.eml') : 'message.eml') : `attachment-${k + 1}`),
    rawName: a.rawName && a.rawName !== a.filename ? cleanLine(a.rawName, LIMITS.name) : null,
    type: cleanLine(a.mimeType || 'application/octet-stream', 120),
    size: a.size || 0,
    blob: new Blob([a.bytes || new Uint8Array(0)], { type: 'application/octet-stream' }),
    risky: !!a.risky,
    inBody: !!(a.cid && used.has(a.cid)),
    hidden: !!a.hidden,
    tnef: !!a.tnef,
    message: !!a.message,
    notOpened: a.notOpened || null,
    signature: !!a.signature,
    smime: /^application\/(x-)?pkcs7-(mime|signature)$/.test(a.mimeType || ''),
    pgp: a.mimeType === 'application/pgp-encrypted' || a.mimeType === 'application/pgp-signature' || (a.mimeType === 'application/octet-stream' && !!r.encrypted),
  }));
  if (view && view.blocked.deep) m.notices.push({ code: 'nesting-flattened', count: view.blocked.deep });
  if (view) {
    m.html = { ...forFrame(view.pictureStyle + view.html), blocked: view.blocked, truncated: !!view.truncated, pictures: view.pictures.length, links: view.links.length };
    m.html.css.push(HEAD_CSS);
    m.html.html = headBlock(m, labels, false) + m.html.html;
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
