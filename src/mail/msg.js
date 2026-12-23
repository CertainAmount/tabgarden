// Outlook items (.msg): [MS-OXMSG] storages and property streams on top of the compound file reader,
// read into the same shape as openEml() returns.

import { openCfb, isCfb } from './cfb.js';
import { decodeWith, codePageLabel, decodeText } from './charset.js';
import { decompressRtf, readRtf } from './rtf.js';
import { parseFields, Headers, parseAddressList, parseDate, parseIdList, decodeUnstructured } from './header.js';
import { htmlToText } from './html.js';
import { toBytes, openEntity, hasPgpBlock, hasPgpSigned } from './mime.js';
import { cmsContent } from './der.js';
import { referencedCids } from './safe-html.js';
import { safeFilename, safeMimeType, isRisky, cleanContentId } from './names.js';

export const MSG_LIMITS = {
  size: 1024 * 1024 * 1024,
  attachments: 5000,
  recipients: 50000,
  messageDepth: 8, // embedded messages inside embedded messages
};

const T = { I16: 0x0002, I32: 0x0003, BOOL: 0x000b, I64: 0x0014, TIME: 0x0040, STR8: 0x001e, STR: 0x001f, BIN: 0x0102, OBJ: 0x000d };
const P = {
  IMPORTANCE: 0x0017, MESSAGE_CLASS: 0x001a, SENSITIVITY: 0x0036, SUBJECT: 0x0037, CLIENT_SUBMIT_TIME: 0x0039, SENT_REP_NAME: 0x0042, SENT_REP_ADDRTYPE: 0x0064, SENT_REP_EMAIL: 0x0065,
  TRANSPORT_HEADERS: 0x007d, RECIPIENT_TYPE: 0x0c15, SENDER_NAME: 0x0c1a, SENDER_ADDRTYPE: 0x0c1e, SENDER_EMAIL: 0x0c1f,
  DELIVERY_TIME: 0x0e06, BODY: 0x1000, RTF_COMPRESSED: 0x1009, HTML: 0x1013, INTERNET_MESSAGE_ID: 0x1035, IN_REPLY_TO: 0x1042,
  DISPLAY_NAME: 0x3001, ADDRTYPE: 0x3002, EMAIL: 0x3003, CREATION_TIME: 0x3007, ATTACH_DATA: 0x3701, ATTACH_EXTENSION: 0x3703, ATTACH_FILENAME: 0x3704,
  ATTACH_METHOD: 0x3705, ATTACH_LONG_FILENAME: 0x3707, ATTACH_RENDERING_POSITION: 0x370b, ATTACH_MIME_TAG: 0x370e, ATTACH_CONTENT_ID: 0x3712,
  ATTACH_CONTENT_LOCATION: 0x3713, SMTP_ADDRESS: 0x39fe, INTERNET_CPID: 0x3fde, MESSAGE_CODEPAGE: 0x3ffd, SENDER_SMTP: 0x5d01, SENT_REP_SMTP: 0x5d02,
  ATTACHMENT_HIDDEN: 0x7ffe, MESSAGE_LOCALE_ID: 0x3ff1,
};

class MsgError extends Error { constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; } }

// trailing NUL characters, removed without an end-anchored regex
function trimNul(str) { let e = str.length; while (e > 0 && str.charCodeAt(e - 1) === 0) e--; return e === str.length ? str : str.slice(0, e); }
const hex4 = (x) => x.toString(16).toUpperCase().padStart(4, '0');

/** Properties of one storage: fixed values from the property stream, variable ones from their streams. */
function propsOf(cfb, storage, headerSize) {
  const fixed = new Map(); // tag -> 8 value bytes
  const ps = cfb.child(storage, '__properties_version1.0');
  if (ps) {
    const d = cfb.read(ps);
    for (let o = headerSize; o + 16 <= d.length; o += 16) {
      const tag = (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
      fixed.set(tag, d.subarray(o + 8, o + 16));
    }
  }
  const streams = new Map(); // tag -> entry
  for (const c of storage.children || []) {
    const m = /^__substg1\.0_([0-9A-Fa-f]{4})([0-9A-Fa-f]{4})$/.exec(c.name);
    if (m) streams.set(((parseInt(m[1], 16) << 16) | parseInt(m[2], 16)) >>> 0, c);
  }
  return { fixed, streams, storage };
}

function makeReader(cfb, props, codepage) {
  const stream = (id, type) => {
    const e = props.streams.get(((id << 16) | type) >>> 0);
    return e ? cfb.read(e) : null;
  };
  const str = (id) => {
    let b = stream(id, T.STR);
    if (b) {
      let s = decodeWith('utf-16le', b);
      return trimNul(s);
    }
    b = stream(id, T.STR8);
    if (b) {
      let end = b.length;
      while (end > 0 && b[end - 1] === 0) end--;
      return trimNul(decodeWith(codepage, b.subarray(0, end)));
    }
    return null;
  };
  const fixedVal = (id, type) => props.fixed.get(((id << 16) | type) >>> 0) || null;
  const i32 = (id) => { const v = fixedVal(id, T.I32); return v ? (v[0] | (v[1] << 8) | (v[2] << 16) | (v[3] << 24)) : null; };
  const bool = (id) => { const v = fixedVal(id, T.BOOL); return v ? (v[0] | v[1]) !== 0 : null; };
  const time = (id) => {
    const v = fixedVal(id, T.TIME);
    if (!v) return null;
    const lo = (v[0] | (v[1] << 8) | (v[2] << 16) | (v[3] << 24)) >>> 0;
    const hi = (v[4] | (v[5] << 8) | (v[6] << 16) | (v[7] << 24)) >>> 0;
    if (!hi && !lo) return null;
    const ms = hi * 429496.7296 + lo / 10000 - 11644473600000; // FILETIME: 100 ns since 1601-01-01
    if (!Number.isFinite(ms) || ms < -62135596800000 || ms > 253402300799000) return null;
    return new Date(Math.round(ms)).toISOString();
  };
  const bin = (id) => stream(id, T.BIN);
  const has = (id, type) => props.streams.has(((id << 16) | type) >>> 0) || props.fixed.has(((id << 16) | type) >>> 0);
  return { str, i32, bool, time, bin, has, stream };
}

const looksEmail = (s) => typeof s === 'string' && /^[^\s@<>]+@[^\s@<>]+$/.test(s.trim());

// ANSI code page of a Windows language id (primary language in the low 10 bits), for 8-bit strings
// in items that do not say their code page
const LANG_CP = { 0x01: 1256, 0x02: 1251, 0x05: 1250, 0x08: 1253, 0x0d: 1255, 0x0e: 1250, 0x11: 932, 0x12: 949, 0x15: 1250, 0x18: 1250, 0x19: 1251,
  0x1a: 1250, 0x1b: 1250, 0x1c: 1250, 0x1e: 874, 0x1f: 1254, 0x20: 1256, 0x22: 1251, 0x23: 1251, 0x24: 1250, 0x25: 1257, 0x26: 1257, 0x27: 1257,
  0x29: 1256, 0x2a: 1258, 0x2f: 1251, 0x3f: 1251, 0x40: 1251, 0x44: 1251, 0x50: 1251 };
function lcidCodepage(lcid) {
  if (lcid == null || lcid <= 0) return null;
  const lang = lcid & 0x3ff;
  if (lang === 0x04) return [2, 4].includes(lcid >> 10) ? 936 : 950; // Chinese: simplified for PRC and Singapore
  return LANG_CP[lang] ?? 1252;
}

/**
 * The code page of 8-bit strings: the message code page, else the one of the message's language,
 * else the Internet code page, else the parent message's, else windows-1252.
 */
function messageCodepage(reader, parentLabel) {
  for (const cp of [reader.i32(P.MESSAGE_CODEPAGE), lcidCodepage(reader.i32(P.MESSAGE_LOCALE_ID)), reader.i32(P.INTERNET_CPID)]) {
    const l = cp != null && codePageLabel(cp);
    if (l) return l;
  }
  return parentLabel || 'windows-1252';
}

/** Read one message storage (the top level or an embedded one). */
function readMessage(ctx, cfb, storage, depth, parentLabel) {
  const top = depth === 0;
  const props = propsOf(cfb, storage, top ? 32 : 24);
  if (!props.fixed.size && !props.streams.size) throw new MsgError('not-msg', { why: 'no message properties' });
  const pre = makeReader(cfb, props, parentLabel || 'windows-1252');
  const label = messageCodepage(pre, parentLabel);
  const r = makeReader(cfb, props, label);
  const notices = [];
  const notice = (n) => { if (notices.length < 200) notices.push(n); };

  // the Internet header, when the item came in over SMTP
  const th = r.str(P.TRANSPORT_HEADERS);
  let headers = null;
  if (th) {
    const f = parseFields(new TextEncoder().encode(th));
    headers = new Headers(f.fields);
  }

  // sender: "sent representing" is the From shown; the sender is who actually sent it
  const person = (nameId, smtpId, emailId, typeId) => {
    const name = r.str(nameId);
    const smtp = r.str(smtpId);
    const email = r.str(emailId);
    const type = (r.str(typeId) || '').toUpperCase();
    let address = smtp || (type !== 'EX' && looksEmail(email) ? email : null);
    return { name, address, legacy: !address && email ? email : null };
  };
  const rep = person(P.SENT_REP_NAME, P.SENT_REP_SMTP, P.SENT_REP_EMAIL, P.SENT_REP_ADDRTYPE);
  const snd = person(P.SENDER_NAME, P.SENDER_SMTP, P.SENDER_EMAIL, P.SENDER_ADDRTYPE);
  const headerFrom = headers && headers.get('from') ? parseAddressList(headers.get('from')).find((a) => a.address) : null;
  const pick = (p) => {
    if (!p.name && !p.address && !p.legacy) return null;
    let address = p.address;
    if (!address && headerFrom) address = headerFrom.address;
    const out = { name: p.name || (headerFrom && headerFrom.name) || '', address: address || '' };
    // an Exchange directory name ("/O=.../CN=...") is not a mail address: kept apart
    if (!address && p.legacy) { out.exchangeDn = p.legacy; notice({ code: 'exchange-address', value: p.legacy.slice(0, 200) }); }
    return out;
  };
  const fromP = pick(rep.name || rep.address || rep.legacy ? rep : snd);
  const senderP = pick(snd);

  // recipients
  const to = [], cc = [], bcc = [];
  for (const c of storage.children || []) {
    if (!/^__recip_version1\.0_#[0-9A-Fa-f]{8}$/.test(c.name) || c.type !== 'storage') continue;
    if (to.length + cc.length + bcc.length >= ctx.limits.recipients) { notice({ code: 'limit', limit: 'recipients', max: ctx.limits.recipients }); break; }
    const rr = makeReader(cfb, propsOf(cfb, c, 8), label);
    const type = rr.i32(P.RECIPIENT_TYPE) ?? 1;
    const name = rr.str(P.DISPLAY_NAME) || '';
    const smtp = rr.str(P.SMTP_ADDRESS);
    const email = rr.str(P.EMAIL);
    const at = (rr.str(P.ADDRTYPE) || '').toUpperCase();
    const isDn = (v) => !!v && (at === 'EX' || /^\/o=/i.test(v));
    const address = smtp || (email && !isDn(email) ? email : '');
    const entry = { name, address, _order: c.name };
    if (!address && email && isDn(email)) entry.exchangeDn = email;
    ((type & 0xf) === 2 ? cc : (type & 0xf) === 3 ? bcc : to).push(entry);
  }
  for (const list of [to, cc, bcc]) { list.sort((a, b) => (a._order < b._order ? -1 : 1)); for (const x of list) delete x._order; }

  // date: the time it was sent, else received, else the Internet header
  let date = null;
  const sent = r.time(P.CLIENT_SUBMIT_TIME) || r.time(P.DELIVERY_TIME);
  if (sent) date = { iso: sent, offset: null, text: null };
  else if (headers && headers.get('date')) {
    const d = parseDate(headers.get('date'));
    if (d) date = { text: headers.get('date'), ...d };
  } else {
    const c = r.time(P.CREATION_TIME);
    if (c) { date = { iso: c, offset: null, text: null, created: true }; notice({ code: 'date-created' }); } // never sent or received
  }

  // bodies
  let text = r.str(P.BODY);
  if (text != null) text = text.replace(/\r\n?/g, '\n');
  let html = null;
  // HTML kept as bytes (or as an 8-bit string, whose bytes follow the Internet code page as well)
  let htmlBin = r.bin(P.HTML);
  if (!htmlBin) {
    const s8 = r.stream(P.HTML, T.STR8);
    if (s8) { let e = s8.length; while (e > 0 && s8[e - 1] === 0) e--; htmlBin = s8.subarray(0, e); }
  }
  if (htmlBin) {
    const cp = r.i32(P.INTERNET_CPID);
    let declared = cp != null ? codePageLabel(cp) : null;
    if (!declared) {
      const m = /<meta[^>]+charset=["']?([A-Za-z0-9_\-:.]+)/i.exec(String.fromCharCode(...htmlBin.subarray(0, Math.min(htmlBin.length, 2048))));
      if (m) declared = m[1];
    }
    const d = decodeText(htmlBin, declared);
    if (d.guessed) notice({ code: 'charset-guessed', part: 'html', charset: d.charset });
    html = d.text;
  } else {
    const hs = r.stream(P.HTML, T.STR);
    if (hs) html = trimNul(decodeWith('utf-16le', hs));
  }
  let rtfKind = null;
  if (html == null || text == null) {
    const rtfc = r.bin(P.RTF_COMPRESSED);
    if (rtfc) {
      const dec = decompressRtf(rtfc);
      if (dec.error) notice({ code: 'rtf-damaged', why: dec.error });
      else {
        if (!dec.crcOk) notice({ code: 'rtf-crc-mismatch' });
        const rt = readRtf(dec.bytes);
        rtfKind = rt.kind;
        if (rt.kind === 'html' && html == null) html = rt.content;
        else if (rt.kind === 'text' && text == null) text = rt.content.replace(/\r\n?/g, '\n');
        else if (rt.kind === 'rtf' && html == null) { if (text == null) text = rt.content.replace(/\r\n?/g, '\n'); notice({ code: 'rtf-as-text' }); } // its formatting is not read
      }
    }
  }
  let textFromHtml = false;
  if (text == null && html != null) { text = htmlToText(html); textFromHtml = true; }

  // attachments
  const attachments = [];
  for (const c of storage.children || []) {
    if (!/^__attach_version1\.0_#[0-9A-Fa-f]{8}$/.test(c.name) || c.type !== 'storage') continue;
    if (attachments.length >= ctx.limits.attachments) throw new MsgError('limit', { limit: 'attachments', max: ctx.limits.attachments });
    const ar = makeReader(cfb, propsOf(cfb, c, 8), label);
    const method = ar.i32(P.ATTACH_METHOD) ?? 1;
    const names = safeFilename(ar.str(P.ATTACH_LONG_FILENAME) || ar.str(P.ATTACH_FILENAME) || ar.str(P.DISPLAY_NAME));
    const a = {
      id: c.name.slice(-8),
      filename: names.filename,
      rawName: names.rawName,
      mimeType: safeMimeType(ar.str(P.ATTACH_MIME_TAG)),
      size: 0,
      bytes: new Uint8Array(0),
      cid: cleanContentId(ar.str(P.ATTACH_CONTENT_ID)),
      location: ar.str(P.ATTACH_CONTENT_LOCATION) || null,
      hidden: ar.bool(P.ATTACHMENT_HIDDEN) === true,
      method,
    };
    const sub = cfb.child(c, '__substg1.0_3701000D');
    if (method === 5 || (sub && sub.type === 'storage' && method !== 6)) {
      if (!sub || sub.type !== 'storage') a.notOpened = 'missing';
      else if (depth + 1 > ctx.limits.messageDepth) { a.notOpened = 'too-deep'; notice({ code: 'nested-too-deep', max: ctx.limits.messageDepth }); }
      else {
        a.message = { format: 'msg', ...readMessage(ctx, cfb, sub, depth + 1, label) };
        a.mimeType = a.mimeType || 'application/vnd.ms-outlook';
        if (!a.filename) a.filename = cleanName((a.message.subject || 'message').slice(0, 100) + '.msg');
      }
    } else if (method === 6) {
      a.notOpened = 'ole-object';
      notice({ code: 'ole-attachment', id: a.id });
    } else {
      // a damaged or oversized stream costs this file only, not the whole item
      let data = null;
      try { data = ar.bin(P.ATTACH_DATA); } catch (e) {
        if (!(e && e.code && e.why)) throw e;
        a.notOpened = 'damaged';
        notice({ code: 'attachment-damaged', id: a.id, why: e.why });
      }
      if (data) { a.bytes = data; a.size = data.length; }
      else if (method === 2 || method === 3 || method === 4) { a.notOpened = 'by-reference'; }
      else if (!a.notOpened && !ar.has(P.ATTACH_DATA, T.BIN)) a.notOpened = 'missing';
    }
    if (a.filename && /^winmail\.dat$/i.test(a.filename)) { a.tnef = true; notice({ code: 'tnef-not-opened', id: a.id }); }
    if (a.size && isP7m(a)) { const cms = cmsContent(a.bytes); a.sealed = cms ? cms.kind : a.mimeType === 'multipart/signed' ? 'signed' : 'unreadable'; }
    a.risky = isRisky(a.filename, a.rawName, a.mimeType);
    attachments.push(a);
  }
  attachments.sort((x, y) => (x.id < y.id ? -1 : 1));
  // (the references of the HTML are found once: a search per attachment took attachments times the length of the HTML)
  const referred = new Set(html != null && attachments.some((a) => a.cid) ? referencedCids(html).map((c) => c.toLowerCase()) : []);
  for (const a of attachments) a.inline = a.hidden || (!!a.cid && referred.has(a.cid.toLowerCase()));

  const messageClass = r.str(P.MESSAGE_CLASS);
  let encrypted = null;
  if (/\.SMIME(\.|$)/i.test(messageClass || '')) {
    // [MS-OXOSMIME] 2.1.3.1.2.2, 2.1.3.2.2.2: the item's one attachment holds the message itself, a multipart/signed entity as written, or CMS
    // data: signed content (an entity too) or an encrypted one
    let k = attachments.findIndex((a) => a.size && isP7m(a));
    if (k < 0 && attachments.length === 1 && attachments[0].size) k = 0;
    const box = k < 0 ? null : attachments[k];
    const cms = box && cmsContent(box.bytes);
    if (cms && cms.kind === 'enveloped') { encrypted = 'smime'; notice({ code: 'encrypted', kind: 'smime' }); }
    else {
      const entity = box && (cms ? cms.content : box.bytes);
      const inner = entity && openEntity(entity);
      if (inner) {
        html = inner.html;
        if (inner.text != null) { text = inner.text; textFromHtml = inner.textFromHtml; }
        if (cms) notice({ code: 'signature-not-verified', part: box.id, protocol: 'application/pkcs7-mime' });
        inner.notices.forEach(notice);
        attachments.splice(k, 1, ...inner.attachments);
      } else notice({ code: text == null && html == null ? 'smime-unreadable' : 'smime-part' });
    }
  }
  // items that are not emails: the class says so ([MS-OXCMSG] 2.2.1.3); fields only they have are not read here
  if (messageClass && !/^IPM\.Note(\.|$)/i.test(messageClass)) notice({ code: 'other-item', class: messageClass.slice(0, 100) });
  const importance = r.i32(P.IMPORTANCE), sensitivity = r.i32(P.SENSITIVITY);
  if (importance === 0 || importance === 2) notice({ code: 'importance', value: importance === 2 ? 'high' : 'low' });
  if (sensitivity > 0 && sensitivity < 4) notice({ code: 'sensitivity', value: ['personal', 'private', 'confidential'][sensitivity - 1] });
  if (hasPgpBlock(text)) notice({ code: 'pgp-in-text' });
  if (hasPgpSigned(text)) notice({ code: 'pgp-signed-text' });

  const subject = r.str(P.SUBJECT) ?? (headers ? decodeUnstructured(headers.get('subject')) : null);
  const messageId = (r.str(P.INTERNET_MESSAGE_ID) && parseIdList(r.str(P.INTERNET_MESSAGE_ID))[0]) || (headers && parseIdList(headers.get('message-id'))[0]) || null;
  return {
    messageClass,
    ...(encrypted ? { encrypted } : {}),
    subject,
    from: fromP ? [fromP] : [],
    sender: senderP && fromP && (senderP.address !== fromP.address) ? [senderP] : [],
    replyTo: headers && headers.get('reply-to') ? parseAddressList(headers.get('reply-to')) : [],
    to, cc, bcc,
    date,
    messageId,
    inReplyTo: parseIdList(r.str(P.IN_REPLY_TO)),
    references: headers ? parseIdList(headers.get('references')) : [],
    headers: headers ? headers.fields.map((f) => ({ name: f.name, value: f.value })) : [],
    text,
    html,
    textFromHtml,
    bodySource: { text: textFromHtml ? 'html' : r.has(P.BODY, T.STR) || r.has(P.BODY, T.STR8) ? 'body' : rtfKind ? 'rtf' : null, html: htmlBin || r.has(P.HTML, T.STR) ? 'html' : rtfKind === 'html' ? 'rtf' : null },
    attachments,
    codepage: label,
    notices,
  };
}

const isP7m = (a) => /^application\/(x-)?pkcs7-mime$|^multipart\/signed$/.test(a.mimeType || '') || /\.p7m$/i.test(a.filename || '');

function cleanName(name) {
  return safeFilename(name).filename;
}

/**
 * Read an Outlook .msg item. Returns the message for display (same fields as openEml, plus
 * messageClass, bcc, codepage) or { error: { code, ... } }.
 */
export function openMsg(input, options = {}) {
  try {
    const b = toBytes(input);
    const limits = { ...MSG_LIMITS, ...(options.limits || {}) };
    if (b.length > limits.size) return { error: { code: 'limit', limit: 'size', max: limits.size, size: b.length } };
    if (!isCfb(b)) return { error: { code: 'not-msg', why: 'not a compound file (an Outlook item starts with D0 CF 11 E0)' } };
    const o = openCfb(b, options.cfbLimits);
    if (o.error) return { error: o.error };
    const cfb = o.cfb;
    if (!cfb.get('__properties_version1.0')) return { error: { code: 'not-msg', why: 'a compound file, but not an Outlook item (no property stream)' } };
    const ctx = { limits };
    const m = readMessage(ctx, cfb, cfb.root, 0, null);
    for (const d of cfb.damage.slice(0, 20)) m.notices.push({ code: 'container-damaged', why: d });
    if (cfb.deep) m.notices.push({ code: 'storages-too-deep', n: cfb.deep.n, max: cfb.deep.max });
    return { format: 'msg', ...m };
  } catch (e) {
    if (e instanceof MsgError) return { error: { code: e.code, ...e.detail } };
    if (e && e.code && e.why) return { error: { code: e.code, why: e.why, ...e.detail } }; // from the compound file reader
    if (e instanceof RangeError) return { error: { code: 'limit', limit: 'memory-or-stack', why: String(e.message).slice(0, 200) } };
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}
