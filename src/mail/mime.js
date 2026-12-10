// Internet messages (.eml): RFC 5322 + MIME (RFC 2045-2049), read into what a mail program shows.

import { indexOfBytes, decodeBase64, decodeQuotedPrintable, decodeUu, latin1, enc } from './bytes.js';
import { decodeText } from './charset.js';
import { splitHead, parseFields, Headers, decodeUnstructured, parseAddressList, parseIdList, parseDate, parseParams, noParens } from './header.js';
import { htmlToText, escapeHtml } from './html.js';
import { cmsContent } from './der.js';
import { safeFilename, isRisky, cleanContentId } from './names.js';

export const EML_LIMITS = {
  size: 512 * 1024 * 1024, // bytes of one message
  parts: 10000, // MIME entities in one message, nested messages included
  depth: 50, // multipart nesting
  messageDepth: 8, // message/rfc822 inside message/rfc822 ...
  attachments: 5000,
  headerFields: 10000,
  headerLine: 1024 * 1024, // characters of one unfolded field
};

export class MailError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

const isWsp = (c) => c === 32 || c === 9;

/** Normalise any byte input to a Uint8Array view. */
export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new MailError('bad-input', { why: 'expected bytes (Uint8Array or ArrayBuffer)' });
}

/** Content-Transfer-Encoding decoding. Returns { bytes, notice? }. */
export function decodeBody(b, start, end, cte) {
  const c = noParens(cte || '').trim().toLowerCase();
  if (c === 'base64') return { bytes: decodeBase64(b, start, end) };
  if (c === 'quoted-printable') return { bytes: decodeQuotedPrintable(b, start, end) };
  if (c === 'x-uuencode' || c === 'uuencode' || c === 'x-uue' || c === 'uue') {
    const u = decodeUu(b.subarray(start, end));
    if (u) return { bytes: u };
  }
  const bytes = b.subarray(start, end);
  if (c && !['7bit', '8bit', 'binary', '7-bit', '8-bit', 'none'].includes(c)) return { bytes, notice: 'unknown-transfer-encoding' };
  return { bytes };
}

/**
 * The byte ranges of the body parts of a multipart body.
 * Returns { parts: [[start, end]], closed, found } (RFC 2046 section 5.1.1: the line break before a
 * delimiter belongs to the delimiter; transport padding after it is allowed).
 */
export function splitMultipart(b, start, end, boundary) {
  const delim = enc.encode('--' + boundary);
  const parts = [];
  let partStart = -1;
  let closed = false;
  let found = false;
  let pos = start;
  while (pos < end) {
    const p = indexOfBytes(b, delim, pos);
    if (p === -1 || p + delim.length > end) break;
    pos = p + 1;
    if (p !== start && b[p - 1] !== 10 && b[p - 1] !== 13) continue;
    let k = p + delim.length;
    let close = false;
    if (b[k] === 45 && b[k + 1] === 45 && k + 1 < end) { close = true; k += 2; }
    while (k < end && isWsp(b[k])) k++;
    let lineEnd;
    if (k >= end) lineEnd = end;
    else if (b[k] === 10) lineEnd = k + 1;
    else if (b[k] === 13 && b[k + 1] === 10) lineEnd = k + 2;
    else if (b[k] === 13) lineEnd = k + 1;
    else continue; // longer boundary or other text on the line: not a delimiter
    found = true;
    let before = p;
    if (b[before - 1] === 10 && before - 1 >= start) before--;
    if (b[before - 1] === 13 && before - 1 >= start) before--;
    // an empty body part (two delimiters in a row) has nothing to show and is left out
    if (partStart !== -1 && before > partStart) parts.push([partStart, before]);
    if (close) { closed = true; partStart = -1; break; }
    partStart = lineEnd;
    pos = lineEnd;
  }
  if (partStart !== -1) parts.push([partStart, end]);
  return { parts, closed, found };
}

function cleanFilename(name) {
  return safeFilename(name).filename;
}

const TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

/** Parse one MIME entity and its children into a node tree. */
function parseEntity(ctx, b, start, end, defaultType, depth, msgDepth, id) {
  if (++ctx.count > ctx.limits.parts) throw new MailError('limit', { limit: 'parts', max: ctx.limits.parts });
  if (depth > ctx.limits.depth) throw new MailError('limit', { limit: 'depth', max: ctx.limits.depth });
  const { headerEnd, bodyStart } = splitHead(b, start, end);
  const head = parseFields(b.subarray(start, headerEnd), ctx.limits);
  const h = new Headers(head.fields);
  if (head.guessed) ctx.notice({ code: 'header-charset-guessed', part: id, charset: head.charset });
  if (head.truncated) ctx.notice({ code: 'headers-truncated', part: id, fields: ctx.limits.headerFields, line: ctx.limits.headerLine });
  const ctRaw = h.get('content-type');
  const ct = parseParams(ctRaw);
  let type = ct.value;
  if (!TYPE_RE.test(type)) {
    if (ctRaw != null && ctRaw.trim() !== '') ctx.notice({ code: 'bad-content-type', part: id, value: ctRaw.slice(0, 200) });
    type = defaultType;
    if (type === 'text/plain' && !('charset' in ct.params)) ct.params = { ...ct.params };
  }
  const disp = parseParams(h.get('content-disposition'));
  const node = {
    id, type, params: ct.params, headers: h,
    cte: noParens(h.get('content-transfer-encoding') || '').trim().toLowerCase(),
    disposition: disp.value || null, dispParams: disp.params,
    cid: null, start, bodyStart, end,
  };
  const cidRaw = h.get('content-id');
  if (cidRaw) node.cid = cleanContentId(cidRaw);
  const loc = h.get('content-location');
  if (loc) node.location = loc.replace(/\s+/g, '');
  if (type.startsWith('multipart/')) {
    const boundary = ct.params.boundary;
    const sp = boundary ? splitMultipart(b, bodyStart, end, boundary) : { parts: [], found: false, closed: false };
    if (!sp.found) {
      ctx.notice({ code: boundary ? 'boundary-not-found' : 'multipart-without-boundary', part: id });
      node.type = 'text/plain';
      node.multipartBroken = true;
      return leaf(ctx, b, node);
    }
    if (!sp.closed) ctx.notice({ code: 'missing-close-boundary', part: id });
    const childDefault = type === 'multipart/digest' ? 'message/rfc822' : 'text/plain';
    node.children = sp.parts.map(([s, e], k) => parseEntity(ctx, b, s, e, childDefault, depth + 1, msgDepth, id ? id + '.' + (k + 1) : String(k + 1)));
    return node;
  }
  if (type === 'message/rfc822' || type === 'message/global' || type === 'message/partial-inner') {
    const body = decodeBody(b, bodyStart, end, node.cte);
    node.bytes = body.bytes;
    if (msgDepth + 1 > ctx.limits.messageDepth) {
      ctx.notice({ code: 'nested-too-deep', part: id, max: ctx.limits.messageDepth });
      return node;
    }
    const inner = body.bytes;
    node.message = parseMessageTree(ctx, inner, 0, inner.length, depth + 1, msgDepth + 1, id ? id + '.m' : 'm');
    return node;
  }
  return leaf(ctx, b, node);
}

function leaf(ctx, b, node) {
  const body = decodeBody(b, node.bodyStart, node.end, node.cte);
  if (body.notice) ctx.notice({ code: body.notice, part: node.id, value: node.cte });
  node.bytes = body.bytes;
  return node;
}

/** A message: header + one entity tree. */
function parseMessageTree(ctx, b, start, end, depth, msgDepth, id) {
  const root = parseEntity(ctx, b, start, end, 'text/plain', depth, msgDepth, id === 'm' ? '' : id);
  root.isMessage = true;
  return root;
}

// ---------- from the node tree to what a mail program shows ----------

function filenameOf(node) {
  return cleanFilename(node.dispParams.filename ?? node.params.name ?? null);
}

function textOf(ctx, node) {
  const d = decodeText(node.bytes, node.params.charset);
  if (d.guessed) ctx.notice({ code: 'charset-guessed', part: node.id, charset: d.charset, declared: d.declared ?? null });
  let t = d.text.replace(/\r\n?/g, '\n');
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  return { text: t, charset: d.charset };
}

/**
 * RFC 3676 section 4: text/plain; format=flowed shown as paragraphs. A line ending in a space (after the
 * quote marks and one space of stuffing are taken off, 4.1 and 4.4) joins the next line of the same quote
 * depth (4.5); with DelSp=yes that space is dropped (4.1). The signature separator "-- " is fixed (4.3).
 * Quoted lines come back as ">" marks, one space and the joined content. One pass over the lines.
 */
export function unflow(text, delsp) {
  const lines = text.split('\n');
  const out = [];
  let para = null, depth = 0;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let q = 0;
    while (q < line.length && line.charCodeAt(q) === 62) q++;
    let c = line.slice(q);
    if (c.charCodeAt(0) === 32) c = c.slice(1);
    const sig = c === '-- ';
    if (para !== null && (q !== depth || sig)) { out.push(para); para = null; } // a flowed line before another depth or a signature ends there
    const flowed = !sig && c.endsWith(' ') && i < lines.length - 1;
    if (flowed && delsp) c = c.slice(0, -1);
    const prefix = q ? '>'.repeat(q) + ' ' : '';
    if (para === null) { para = prefix + c; depth = q; } else para += c;
    if (!flowed) { out.push(para); para = null; }
  }
  if (para !== null) out.push(para);
  return out.join('\n');
}

export function enrichedToText(s) {
  // RFC 1896: "<<" is a literal "<", other commands are dropped, single newlines are spaces
  return noCommands(noParams(s)).replace(/<</g, '<').replace(/\n(?!\n)/g, ' ').replace(/\n\n/g, '\n');
}
// (2026-12-09) the same text as s.replace(/<param>[\s\S]*?<\/param>/gi, '') and then .replace(/<(?!<)[^>]*>/g, ''), which
// looked from each <param> or < with no end after it to the end of the text (time in the square of a run of them): each
// <param> to the first </param> after it (none: none for any later one either), and the commands only up to the last >
const PARAM = /<param>/gi, PARAM_END = /<\/param>/gi;
function noParams(s) {
  const parts = [];
  let last = 0, m;
  PARAM.lastIndex = 0;
  while ((m = PARAM.exec(s))) {
    PARAM_END.lastIndex = m.index + 7;
    const e = PARAM_END.exec(s);
    if (!e) break;
    parts.push(s.slice(last, m.index));
    last = PARAM.lastIndex = e.index + 8;
  }
  parts.push(s.slice(last));
  return parts.join('');
}
function noCommands(s) {
  const k = s.lastIndexOf('>');
  return k < 0 ? s : s.slice(0, k + 1).replace(/<(?!<)[^>]*>/g, '') + s.slice(k + 1);
}

const isMultipart = (n) => !!n.children;
const sub = (n) => n.type.split('/')[1] || '';

function rootOfRelated(node) {
  const start = node.params.start ? parseIdList(node.params.start)[0] : null;
  if (start) {
    const r = node.children.find((c) => c.cid === start);
    if (r) return r;
  }
  return node.children[0];
}

/** Whether a node, as a body candidate, gives HTML. */
function rendersHtml(n) {
  if (!n) return false;
  if (n.type === 'text/html') return true;
  if (isMultipart(n)) {
    if (n.type === 'multipart/related') return rendersHtml(rootOfRelated(n));
    return n.children.some((c) => c.disposition !== 'attachment' && rendersHtml(c));
  }
  return false;
}
function rendersText(n) {
  if (!n) return false;
  if (n.type === 'text/plain') return true;
  if (isMultipart(n)) {
    if (n.type === 'multipart/related') return rendersText(rootOfRelated(n));
    return n.children.some((c) => c.disposition !== 'attachment' && rendersText(c));
  }
  return false;
}

function isBodyText(n, first) {
  if (n.disposition === 'attachment') return false;
  if (!['text/plain', 'text/html', 'text/enriched', 'text/richtext'].includes(n.type)) return false;
  if (n.multipartBroken) return true;
  // a named text part that is not the first one is shown as a file, as mail programs do
  if (!first && n.dispParams.filename) return false;
  return true;
}

/**
 * Walk the tree. Body pieces go to `segs` ({ text?, html? } each), the rest to `atts`.
 */
function collect(ctx, node, segs, atts, opts) {
  if (isMultipart(node)) {
    const s = sub(node);
    const kids = node.children;
    if (s === 'alternative') {
      // the last part a reader can show is the preferred one (RFC 2046 section 5.1.4)
      const html = [...kids].reverse().find((k) => k.disposition !== 'attachment' && rendersHtml(k));
      const text = [...kids].reverse().find((k) => k.disposition !== 'attachment' && rendersText(k) && (!html || k !== html || !rendersHtml(k)));
      const seg = {};
      if (html) {
        const inner = [];
        collect(ctx, html, inner, atts, { ...opts, want: 'html' });
        seg.html = join(inner, 'html');
        if (!text) seg.text = join(inner, 'text');
      }
      if (text && text !== html) {
        const inner = [];
        collect(ctx, text, inner, atts, { ...opts, want: 'text' });
        seg.text = join(inner, 'text');
        if (!html) seg.html = null;
      }
      if (!html && !text && kids.length) {
        collect(ctx, kids[kids.length - 1], segs, atts, opts);
      } else segs.push(seg);
      for (const k of kids) {
        if (k === html || k === text) continue;
        if (!isMultipart(k) && k.type.startsWith('text/') && k.type !== 'text/calendar') continue; // another rendering of the same body
        addAttachment(ctx, k, atts, { alternative: true });
      }
      return;
    }
    if (s === 'related') {
      const root = rootOfRelated(node);
      collect(ctx, root, segs, atts, opts);
      for (const k of kids) if (k !== root) addAttachment(ctx, k, atts, { related: true });
      return;
    }
    if (s === 'signed') {
      ctx.notice({ code: 'signature-not-verified', part: node.id, protocol: node.params.protocol || null });
      if (kids[0]) collect(ctx, kids[0], segs, atts, opts);
      for (const k of kids.slice(1)) addAttachment(ctx, k, atts, { signature: true });
      return;
    }
    if (s === 'encrypted') {
      ctx.notice({ code: 'encrypted-part', part: node.id, protocol: node.params.protocol || null });
      for (const k of kids) addAttachment(ctx, k, atts, {});
      return;
    }
    // mixed, digest, parallel, report and unknown subtypes: in order
    let first = true;
    for (const k of kids) {
      if (isMultipart(k) && k.disposition !== 'attachment' && s !== 'digest') collect(ctx, k, segs, atts, opts);
      else if (!isMultipart(k) && isBodyText(k, first) && s !== 'digest') collect(ctx, k, segs, atts, opts);
      else if (s === 'report' && (k.type === 'message/delivery-status' || k.type === 'message/disposition-notification' || k.type === 'message/global-delivery-status')) {
        segs.push({ text: textOf(ctx, k).text });
        addAttachment(ctx, k, atts, {});
      } else addAttachment(ctx, k, atts, {});
      first = false;
    }
    return;
  }
  // a single part
  if (node.type === 'text/html') { segs.push({ html: textOf(ctx, node).text }); return; }
  if (node.type === 'text/plain') {
    const t = textOf(ctx, node).text;
    const f = String(node.params.format || '').toLowerCase() === 'flowed';
    segs.push({ text: f ? unflow(t, String(node.params.delsp || '').toLowerCase() === 'yes') : t });
    return;
  }
  if (node.type === 'text/enriched' || node.type === 'text/richtext') { segs.push({ text: enrichedToText(textOf(ctx, node).text) }); return; }
  addAttachment(ctx, node, atts, {});
}

function join(segs, kind) {
  if (kind === 'text') {
    const t = segs.map((s) => (s.text != null ? s.text : s.html != null ? htmlToText(s.html) : '')).filter((x) => x !== '');
    return t.length ? t.join('\n\n') : null;
  }
  if (!segs.some((s) => s.html != null)) return null;
  return segs.map((s) => (s.html != null ? s.html : s.text != null ? '<pre class="mail-text-part">' + escapeHtml(s.text) + '</pre>' : '')).join('\n');
}

const TNEF = /^(application\/ms-tnef|application\/vnd\.ms-tnef)$/;

function addAttachment(ctx, node, atts, flags) {
  if (isMultipart(node)) {
    // a multipart that is not part of the body (for example inside multipart/digest): its leaves are files
    for (const k of node.children) addAttachment(ctx, k, atts, flags);
    return;
  }
  if (atts.length >= ctx.limits.attachments) throw new MailError('limit', { limit: 'attachments', max: ctx.limits.attachments });
  const names = safeFilename(node.dispParams.filename ?? node.params.name ?? null);
  let filename = names.filename;
  const a = {
    id: node.id,
    filename,
    rawName: names.rawName,
    mimeType: node.type,
    size: node.bytes ? node.bytes.length : 0,
    bytes: node.bytes || new Uint8Array(0),
    cid: node.cid,
    location: node.location || null,
    disposition: node.disposition,
    inline: node.disposition === 'inline' || (!!flags.related && node.disposition !== 'attachment'),
    related: !!flags.related,
  };
  if (flags.signature) a.signature = true;
  if (flags.alternative) a.alternative = true;
  if (node.message) {
    a.message = present(ctx, node.message, node.bytes);
    if (!a.filename) a.filename = cleanFilename((a.message.subject || 'message').slice(0, 100) + '.eml');
  }
  if (node.type === 'message/rfc822' && !node.message) a.notOpened = 'too-deep';
  if (TNEF.test(node.type) || (filename && /^winmail\.dat$/i.test(filename))) {
    a.tnef = true;
    ctx.notice({ code: 'tnef-not-opened', part: node.id });
  }
  if (node.type === 'text/calendar' || node.type === 'application/ics') {
    ctx.notice({ code: 'calendar', part: node.id, method: node.params.method || null });
  }
  if (/^application\/(x-)?pkcs7-mime$/.test(node.type)) ctx.notice({ code: 'smime-part', part: node.id, smimeType: node.params['smime-type'] || null });
  if (!a.filename) a.filename = null;
  a.risky = isRisky(a.filename, a.rawName, a.mimeType);
  atts.push(a);
}

function addresses(h, name) {
  const v = h.get(name);
  return v == null ? [] : parseAddressList(v);
}

/** What the reader shows for one message node. */
function present(ctx, root, rawBytes) {
  const h = root.headers;
  const segs = [];
  const atts = [];
  collect(ctx, root, segs, atts, {});
  const dateRaw = h.get('date');
  const out = {
    subject: decodeUnstructured(h.get('subject'), (n) => ctx.notice({ ...n, field: 'subject' })),
    from: addresses(h, 'from'),
    sender: addresses(h, 'sender'),
    replyTo: addresses(h, 'reply-to'),
    to: addresses(h, 'to'),
    cc: addresses(h, 'cc'),
    bcc: addresses(h, 'bcc'),
    date: dateRaw == null ? null : { text: dateRaw, ...(parseDate(dateRaw) || { iso: null, offset: null }) },
    messageId: parseIdList(h.get('message-id'))[0] || null,
    inReplyTo: parseIdList(h.get('in-reply-to')),
    references: parseIdList(h.get('references')),
    headers: h.fields.map((f) => ({ name: f.name, value: f.value })),
    text: join(segs, 'text'),
    html: join(segs, 'html'),
    attachments: atts,
  };
  out.textFromHtml = out.text != null && !segs.some((s) => s.text != null);
  if (rawBytes) out.size = rawBytes.length;
  return out;
}

function looksBinary(b) {
  const n = Math.min(b.length, 2048);
  let zero = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) zero++;
  return zero > 0 && zero * 50 > n;
}

/** What kind of mail file the bytes are, from their first bytes. */
export function detectFormat(input) {
  const b = toBytes(input);
  const sig = (arr) => arr.every((x, i) => b[i] === x);
  if (sig([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'cfb';
  if (sig([0x21, 0x42, 0x44, 0x4e])) return 'pst';
  if (sig([0x50, 0x4b, 0x03, 0x04])) return 'zip';
  const head = latin1(b, 0, Math.min(b.length, 4096));
  if (/^\d+[ \t]*\r?\n/.test(head) && /^\d+[ \t]*\r?\n[\x21-\x39\x3b-\x7e]+[ \t]*:/.test(head)) return 'emlx';
  if (/^From [^\r\n]*\r?\n/.test(head)) return 'mbox';
  if (/^\s*<\?xml/.test(head) || /^\s*<!DOCTYPE html|^\s*<html/i.test(head)) return 'unknown';
  if (/^(?:[\x21-\x39\x3b-\x7e]+[ \t]*:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)+/.test(head) || /^[\x21-\x39\x3b-\x7e]+[ \t]*:/.test(head)) return looksBinary(b) ? 'unknown' : 'eml';
  return 'unknown';
}

const NOT_READ = {
  pst: 'Outlook data file (PST/OST): not read by this engine',
  zip: 'ZIP archive (an Outlook for Mac OLM export is a ZIP): not read by this engine',
  cfb: 'Outlook item (MSG): open it with openMsg',
};

/**
 * Read an .eml (or .emlx) file. Returns the message for display, or { error: { code, ... } }.
 * Options: { limits } to override EML_LIMITS.
 */
export function openEml(input, options = {}) {
  let ctx;
  try {
    let b = toBytes(input);
    const limits = { ...EML_LIMITS, ...(options.limits || {}) };
    if (b.length > limits.size) return { error: { code: 'limit', limit: 'size', max: limits.size, size: b.length } };
    if (b.length === 0) return { error: { code: 'empty' } };
    const notices = [];
    ctx = { limits, count: 0, notices, notice: (n) => { if (notices.length < 500) notices.push(n); }, encryptedAsFile: !!options.encryptedAsFile };
    const fmt = detectFormat(b);
    if (NOT_READ[fmt]) return { error: { code: 'not-read', format: fmt, why: NOT_READ[fmt] } };
    if (fmt === 'emlx') {
      // Apple Mail: a byte count line, the message, then a property list
      const m = /^(\d+)[ \t]*\r?\n/.exec(latin1(b, 0, 64));
      const n = +m[1];
      const s = m[0].length;
      b = b.subarray(s, Math.min(b.length, s + n));
      ctx.notice({ code: 'emlx' });
    } else if (fmt === 'unknown') {
      return { error: { code: 'not-email', why: 'no header fields at the start of the file' } };
    }
    return finish(ctx, b);
  } catch (e) {
    return { error: errorOf(e) };
  }
}

export function errorOf(e) {
  if (e instanceof MailError) return { code: e.code, ...e.detail };
  if (e instanceof RangeError) return { code: 'limit', limit: 'memory-or-stack', why: String(e.message).slice(0, 200) };
  return { code: 'damaged', why: String(e && e.message || e).slice(0, 200) };
}

function finish(ctx, b) {
  let root = parseMessageTree(ctx, b, 0, b.length, 0, 0, 'm');
  if (!root.headers.fields.length) return { error: { code: 'not-email', why: 'no header fields' } };
  let encrypted = null;
  // S/MIME at the top: encrypted is refused, opaque-signed is unwrapped
  const smime = /^application\/(x-)?pkcs7-mime$/.test(root.type);
  if (smime) {
    const st = (root.params['smime-type'] || '').toLowerCase();
    const cms = cmsContent(root.bytes);
    if (st === 'signed-data' || (cms && cms.kind === 'signed')) {
      const inner = cms && cms.content;
      if (!inner) return { error: { code: 'damaged', why: 'S/MIME signed data could not be read' } };
      ctx.notice({ code: 'signature-not-verified', part: '', protocol: 'application/pkcs7-mime' });
      const innerRoot = parseEntity(ctx, inner, 0, inner.length, 'text/plain', 1, 0, '1');
      // keep the outer header fields for display, the inner entity for content
      innerRoot.headers = new Headers([...root.headers.fields.filter((f) => !/^content-/i.test(f.name)), ...innerRoot.headers.fields.filter((f) => /^content-/i.test(f.name))]);
      root = innerRoot;
    } else if (ctx.encryptedAsFile) {
      encrypted = 'smime';
    } else {
      return { error: { code: 'encrypted', kind: 'smime', why: 'S/MIME encrypted message: it can only be read with the recipient\'s private key' } };
    }
  }
  if (root.type === 'multipart/encrypted') {
    const kind = (root.params.protocol || '').toLowerCase().includes('pgp') ? 'pgp' : 'other';
    if (!ctx.encryptedAsFile) return { error: { code: 'encrypted', kind, why: 'encrypted message' } };
    encrypted = kind;
  }
  // options.encryptedAsFile: an encrypted message is not refused; its header fields are read as usual and the
  // encrypted parts come back as attachments, with encrypted: 'smime' | 'pgp' | 'other' and a notice
  if (encrypted) ctx.notice({ code: 'encrypted', kind: encrypted });
  const out = present(ctx, root, b);
  return { format: 'eml', ...out, ...(encrypted ? { encrypted } : {}), notices: ctx.notices, tree: treeOf(root) };
}

/** A small tree of the MIME structure, for display and checking. */
function treeOf(n) {
  const t = { id: n.id, type: n.type };
  const f = filenameOf(n);
  if (f) t.filename = f;
  if (n.children) t.children = n.children.map(treeOf);
  else if (n.message) t.message = treeOf(n.message);
  if (n.bytes && !n.children) t.size = n.bytes.length;
  return t;
}

/** The internal node tree (for tests and tools that need every part). */
export function parseTree(input, options = {}) {
  const b = toBytes(input);
  const limits = { ...EML_LIMITS, ...(options.limits || {}) };
  const notices = [];
  const ctx = { limits, count: 0, notices, notice: (n) => notices.push(n) };
  return { root: parseMessageTree(ctx, b, 0, b.length, 0, 0, 'm'), notices };
}

export { textOf as _textOf };
