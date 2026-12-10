// Hostile seed of email-file-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, te } from './common.mjs';
import { pageCode, workerJob } from './limits.mjs';
import { SIZE } from '../../src/mail-view.js';
import { cfb } from './cfb.mjs';
import { EML_LIMITS, MSG_LIMITS, CFB_LIMITS } from '../../src/mail/index.js';
// (2026-12-09) a message whose text is text/enriched (RFC 1896) with the body as that text: its commands are taken out
// when the message is read (src/mail/mime.js enrichedToText; the unclosed body's < with no > after it went from each to
// the end before)
export function eml(body) {
  return cat('From: a@example.org\r\nTo: b@example.org\r\nSubject: s\r\nDate: Mon, 1 Jan 2024 00:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/enriched\r\n\r\n', body, '\r\n');
}

// ---------- over the limits of src/mail (tests/hostile.mjs over): .eml, .msg and the compound file under it ----------
const E = EML_LIMITS, M = MSG_LIMITS, C = CFB_LIMITS;
const HEAD = 'From: a@example.org\r\nSubject: s\r\nMIME-Version: 1.0\r\n';
const multi = (parts, b = 'b') => `Content-Type: multipart/mixed; boundary=${b}\r\n\r\n${parts.map((p) => `--${b}\r\n${p}\r\n`).join('')}--${b}--\r\n`;
const nestParts = (n) => { let s = 'Content-Type: text/plain\r\n\r\nx'; for (let i = n; i > 0; i--) s = multi([s], 'b' + i); return s; };
const nestMessages = (n) => { let s = 'Subject: in\r\n\r\nx'; for (let i = 0; i < n; i++) s = `Subject: m${i}\r\nContent-Type: message/rfc822\r\n\r\n${s}`; return s; };
// an Outlook item: the property stream of a message (32 bytes of header), its subject, and the storages given
const PROPS = { name: '__properties_version1.0', data: new Uint8Array(32) }, SUBJECT = { name: '__substg1.0_0037001F', data: new Uint8Array([115, 0]) };
const msg = (kids, props = PROPS) => cfb([props, SUBJECT, ...kids]);
const hex8 = (i) => i.toString(16).toUpperCase().padStart(8, '0');
const storages = (prefix, n) => Array.from({ length: n }, (_, i) => ({ name: prefix + hex8(i), kids: [] }));
// attached messages inside attached messages, n deep
const nestedMsg = (n) => { let kids = []; for (let i = 0; i < n; i++) kids = [{ name: '__attach_version1.0_#00000000', kids: [{ name: '__substg1.0_3701000D', kids: [{ name: '__properties_version1.0', data: new Uint8Array(24) }, SUBJECT, ...kids] }] }]; return kids; };
// the page's sentence for a refusal and its notes on what was not read: src/tools/email-file-viewer.js sentence() and
// notes() (with its NOTICE table), run as the page has them
const page = () => pageCode('email-file-viewer', ['QUIET', 'UNITS', 'unitOf', 'limitSize', 'sizeBeside', 'sentence', 'NOTICE', 'notes', 'beforeReading'], { SIZE });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).sentence(e, 'a.eml') : null; };
// (an attached message's notes are shown when it is opened: they are looked for in it as well); the note of that
// notice alone
const find = (m, code) => (m && !m.error && ((m.notices || []).find((x) => x.code === code) || (m.attachments || []).map((a) => find(a.message, code)).find(Boolean))) || null;
const noted = (code) => async (o) => { const n = find(o.value, code); return n ? (await page()).notes({ notices: [n] })[0] ?? null : null; };
const notRefused = { code: 'limit' };
// storages inside storages, n levels (the old case: n = C.depth + 1)
const deepStorages = (n, name) => { let k = []; for (let i = 0; i < n; i++) k = [{ name, kids: k }]; return k; };
// a chosen file as the page opens it (Open email): the page's own check of its size (beforeReading), then the worker's
// check of an email's size before it reads it (src/mail-worker.js open), said by the page (sentence)
const opened = async (file) => { const P = await page(), b = P.beforeReading(file); if (b) return b; const r = await workerJob('src/mail-worker.js', { type: 'open', file, labels: {} }); return r.error ? P.sentence(r.error, 'a.eml') : null; };
const ONE = { what: 'this tool reads for one email', name: 'a.eml', head: te.encode('From: a@b.example\r\nSubject: a\r\n\r\n'), check: opened };
export const over = {
  limits: ['src/mail/mime.js#EML_LIMITS', 'src/mail/msg.js#MSG_LIMITS', 'src/mail/cfb.js#CFB_LIMITS', 'src/mail-view.js#SIZE'],
  sizeFirst: {
    'EML_LIMITS.size': ONE, 'SIZE.message': ONE,
    // a mailbox over its limit: refused by the page from its size alone (2026-12-10 review, second: its sentence had no
    // case, so the email's sentence given for a mailbox passed). Only the page's check runs: a mailbox at the limit
    // goes on to be indexed in pieces, 8 GiB of them
    'SIZE.mbox': { what: 'this tool reads for a mailbox', name: 'a.mbox', head: te.encode('From a@b.example Mon Jan  1 00:00:00 2024\nFrom: a@b.example\n\nx\n'), check: async (file) => (await page()).beforeReading(file) },
  },
  cases: {
    'EML_LIMITS.size': 'skip: more than 100 MB of input would be needed (512 MiB); the page refuses a file over its size before reading it',
    'SIZE.message': 'skip: the same limit as EML_LIMITS.size (512 MiB), held by the worker for an email before reading it',
    'SIZE.mbox': 'skip: more than 100 MB of input would be needed (8 GiB); the page refuses a mailbox over its size before reading it',
    'EML_LIMITS.parts': { ...notRefused, what: 'more parts than', make: () => te.encode(HEAD + multi(Array.from({ length: E.parts }, () => '\r\nx'))), says: refused },
    'EML_LIMITS.depth': { ...notRefused, what: 'levels of parts inside parts', make: () => te.encode(HEAD + nestParts(E.depth + 1)), says: refused },
    // (under: as deep as the limit, each cut case below likewise)
    'EML_LIMITS.messageDepth': { cut: true, what: 'attached inside attached emails', make: () => te.encode(HEAD + nestMessages(E.messageDepth + 1)), under: () => te.encode(HEAD + nestMessages(E.messageDepth)), says: noted('nested-too-deep') },
    'EML_LIMITS.attachments': { ...notRefused, what: 'more attachments than', make: () => te.encode(HEAD + multi(Array.from({ length: E.attachments + 1 }, (_, i) => `Content-Disposition: attachment; filename=f${i}.bin\r\n\r\nx`))), says: refused },
    // (one sentence of both header limits: each names its part of it; HEAD holds 3 fields)
    'EML_LIMITS.headerFields': { cut: true, what: 'those past the first', make: () => te.encode(HEAD + 'X-A: 1\r\n'.repeat(E.headerFields) + '\r\nx'), under: () => te.encode(HEAD + 'X-A: 1\r\n'.repeat(E.headerFields - 3) + '\r\nx'), says: noted('headers-truncated') },
    'EML_LIMITS.headerLine': { cut: true, what: 'the part of one field', make: () => te.encode(HEAD + 'X-A: ' + 'a'.repeat(E.headerLine + 1) + '\r\n\r\nx'), under: () => te.encode(HEAD + 'X-A: ' + 'a'.repeat(E.headerLine - 5) + '\r\n\r\nx'), says: noted('headers-truncated') },
    'MSG_LIMITS.size': 'skip: more than 100 MB of input would be needed (1 GiB)',
    'MSG_LIMITS.attachments': { ...notRefused, what: 'more attachments than', make: () => msg(storages('__attach_version1.0_#', M.attachments + 1)), says: refused },
    'MSG_LIMITS.recipients': { cut: true, what: 'Recipients past the first', make: () => msg(storages('__recip_version1.0_#', M.recipients + 1)), under: () => msg(storages('__recip_version1.0_#', M.recipients)), says: noted('limit') },
    'MSG_LIMITS.messageDepth': { cut: true, what: 'attached inside attached emails', make: () => msg(nestedMsg(M.messageDepth + 1)), under: () => msg(nestedMsg(M.messageDepth)), says: noted('nested-too-deep') },
    'CFB_LIMITS.entries': { ...notRefused, what: 'entries in its file structure', make: () => msg(storages('x', C.entries)), says: refused },
    // the property stream says it is one byte longer than a stream may be (its sectors hold 4,096 bytes)
    // (2026-12-10: the limit was written 1.00 GB, a GB of 1,073,741,824 bytes; now 1 GiB, held by its value like the rest)
    'CFB_LIMITS.stream': { ...notRefused, what: 'data in one place', make: () => msg([], { name: '__properties_version1.0', data: new Uint8Array(4096), size: C.stream + 1 }), says: refused },
    // storages inside storages, one level more than are read
    // (two such chains, counted; under: one as deep as the limit)
    'CFB_LIMITS.depth': { cut: true, what: 'levels deep inside the file', count: 2, make: () => msg([...deepStorages(C.depth + 1, 'd'), ...deepStorages(C.depth + 1, 'e')]), under: () => msg(deepStorages(C.depth, 'd')), says: noted('storages-too-deep') },
    'CFB_LIMITS.copyFactor': 'skip: the bytes copied out of a file, over all its reads, are held to 4 times the file plus 64 MiB; each stream is copied once per read and sectors are not shared, so a file reaches it only by being read many times over, not by its size',
    'CFB_LIMITS.copyExtra': 'skip: the same budget as copyFactor (its fixed part)',
  },
};
