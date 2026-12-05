// SMS Backup XML to Excel: the reader of the backup files an Android app (SMS Backup & Restore) writes: <smses> with
// <sms> and <mms> (its <parts> and <addrs>), or <calls> with <call>. Written from the app maker's page that lists the
// attributes ("Fields in XML backup files", research/sms-backup-xml-to-excel/SOURCES.md), not from another reader.
// No DOM here: the worker (src/sms-worker.js) and the Node tests (tests/sms-backup.mjs) use it.
//
// The file is read in pieces of bytes as they come (push(bytes) … end()), never as lines: one attachment is one
// attribute (data="…", base64) that may be hundreds of MB long, so it is skipped where it stands and only its length is
// counted. A value the copy keeps is kept up to KEEP_BYTES bytes; past that it is skipped too, and the cell said cut.
// Entities: the five of XML and character references; a reference to one half of a UTF-16 pair followed by one to the
// other half (&#55357;&#56832;) is joined into one character, a half left alone becomes U+FFFD and is counted.
// A DOCTYPE is skipped (no entity of it is expanded); any other named entity is kept as written and counted.
//
// Each record goes to onRecord as it is complete:
//   { k: 'sms', date, dateSent, dir, address, name, body }
//   { k: 'mms', date, dateSent, dir, address, name, parts: [{ seq, ct, cl, fname, text, data }], addrs: [{ address, type }] }
//   { k: 'call', date, number, duration, type, presentation, name }
// (date, dateSent: the attribute as written; data: the length in bytes of the base64 written, or -1 when none)

export const LIMITS = {
  records: 5000000,          // records of one file (each keeps about 17 bytes of index on the page)
  keepBytes: 327680,         // bytes kept of one value (a cell holds 32,767 characters; 8 bytes per &#55357; reference)
  cell: 32767,               // characters of a cell (Excel); a longer value is cut there and counted
  name: 256,                 // bytes of an element or attribute name
  depth: 256,                // elements inside one another
  parts: 10000,              // parts and addresses of one MMS
};
export class SmsError extends Error { constructor(code, info = {}) { super(code); this.name = 'SmsError'; this.code = code; this.info = info; } }

const KEEP = {
  sms: new Set(['address', 'date', 'date_sent', 'type', 'body', 'contact_name']),
  mms: new Set(['address', 'date', 'date_sent', 'msg_box', 'contact_name']),
  part: new Set(['seq', 'ct', 'cl', 'name', 'text']),
  addr: new Set(['address', 'type']),
  call: new Set(['number', 'duration', 'date', 'type', 'presentation', 'contact_name']),
};
const ROOTS = new Set(['smses', 'calls']);
const keepOf = (t) => (Object.hasOwn(KEEP, t) ? KEEP[t] : null);

// the counts of one file (every one is said on the page: src/sms-sheet.js FILE_NOTES)
export const newCounts = () => ({ sms: 0, mms: 0, calls: 0, attachments: 0, attachmentBytes: 0, otherElements: 0, cut: 0, halves: 0, badRefs: 0, unknownEntities: 0, longNames: 0, badBytes: 0, oddDates: 0, unknownContact: 0, partsLeft: 0, truncated: 0, broken: 0 });

const utf8 = new TextDecoder('utf-8'), strict = new TextDecoder('utf-8', { fatal: true });
const ENT = /&(#x[0-9A-Fa-f]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9._-]{0,31})?(;?)/g;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// the text of an attribute value: XML 1.0 3.3.3 (a tab, CR, LF or CR LF as written becomes a space; one written as a
// reference stays), then the references. counts: halves, badRefs, unknownEntities
export function valueText(s, counts) {
  if (/[\t\n\r]/.test(s)) s = s.replace(/\r\n|[\t\n\r]/g, ' ');
  if (s.indexOf('&') < 0) return s;
  let out = '', last = 0, pending = -1; // pending: a high half waiting for its low half (the very next reference)
  const flush = () => { if (pending >= 0) { out += '�'; counts.halves++; pending = -1; } };
  ENT.lastIndex = 0;
  for (let m; (m = ENT.exec(s));) {
    const at = m.index, body = m[1], closed = m[2] === ';';
    if (at > last) { flush(); out += s.slice(last, at); }
    last = at + m[0].length;
    if (!body || !closed) { flush(); out += m[0]; counts.unknownEntities++; continue; } // a lone & or an unclosed reference: as written
    if (body[0] !== '#') {
      flush();
      if (Object.hasOwn(NAMED, body)) out += NAMED[body]; else { out += m[0]; counts.unknownEntities++; }
      continue;
    }
    const n = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (n >= 0xd800 && n <= 0xdbff) { flush(); pending = n; continue; }
    if (n >= 0xdc00 && n <= 0xdfff) {
      if (pending >= 0) { out += String.fromCharCode(pending, n); pending = -1; } else { out += '�'; counts.halves++; }
      continue;
    }
    flush();
    if (!(n > 0 && n <= 0x10ffff) || n === 0xfffe || n === 0xffff) { out += '�'; counts.badRefs++; continue; }
    out += String.fromCodePoint(n);
  }
  flush();
  return out + s.slice(last);
}
// a value cut to the characters of a cell (a pair of halves is not split)
export function fitCell(s) {
  if (s.length <= LIMITS.cell) return s;
  let n = LIMITS.cell;
  const c = s.charCodeAt(n - 1);
  if (c >= 0xd800 && c <= 0xdbff) n--;
  return s.slice(0, n);
}

// ---------- the bytes ----------
const S = { TEXT: 0, LT: 1, NAME: 2, SPACE: 3, ANAME: 4, EQ: 5, VALUE: 6, SLASH: 7, END: 8, COMMENT: 9, PI: 10, DECL: 11, CDATA: 12, BANG: 13 };
const BAD = Symbol('not well-formed');
const isSpace = (b) => b === 32 || b === 9 || b === 10 || b === 13;
const nameText = (bytes, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[i]); return s; };

// new SmsReader({ onRecord, onRoot }) -> push(Uint8Array) … end(): the counts and the root ('smses' | 'calls')
// Throws SmsError: 'not-xml', 'not-backup' (another root: info.root), 'too-deep', 'too-many-records', 'utf16', 'empty'.
// Not XML after the root has begun (a tag broken part way, a closing tag of another element): the records before it are
// kept, counts.broken = 1, and the rest of the file is not read.
export class SmsReader {
  constructor({ onRecord = () => {}, onRoot = () => {} } = {}) {
    this.onRecord = onRecord; this.onRoot = onRoot;
    this.counts = newCounts();
    this.state = S.TEXT;
    this.name = new Uint8Array(LIMITS.name); this.nameLen = 0; this.nameOver = false;
    this.aname = new Uint8Array(LIMITS.name); this.anameLen = 0; this.anameOver = false;
    this.tag = ''; this.attrs = null; this.attrKey = ''; this.keep = false; this.quote = 0;
    this.val = []; this.valLen = 0; this.valCut = false; this.skipLen = 0;
    this.tail = 0; // COMMENT/PI/CDATA/DECL: the last bytes seen, to find the end mark across pieces
    this.declDepth = 0; this.piText = ''; this.bangText = '';
    this.stack = []; this.root = null; this.rootClosed = false; this.seenBytes = 0; this.textBefore = false; this.first = true;
    this.mms = null; // the MMS being read
    this.records = 0;
  }
  push(bytes) {
    if (this.dead) return;
    if (this.first) { // the first 3 bytes together (a byte order mark may come over two pieces)
      const h = this.head ? new Uint8Array([...this.head, ...bytes.subarray(0, 3)]) : bytes.subarray(0, 3);
      if (h.length < 3) { this.head = h; this.seenBytes += bytes.length; return; }
      const rest = bytes.subarray(this.head ? 3 - this.head.length : 3);
      this.head = null; this.first = false;
      if ((h[0] === 0xff && h[1] === 0xfe) || (h[0] === 0xfe && h[1] === 0xff)) throw new SmsError('utf16');
      this.run(h[0] === 0xef && h[1] === 0xbb && h[2] === 0xbf ? h.subarray(3) : h);
      this.run(rest);
      this.seenBytes += bytes.length;
      return;
    }
    this.seenBytes += bytes.length;
    this.run(bytes);
  }
  run(bytes) {
    if (this.dead || !bytes.length) return;
    try { this.scan(bytes); } catch (e) {
      if (e !== BAD) throw e;
      if (!this.root) throw new SmsError('not-xml');
      this.counts.broken = 1; this.dead = true; this.mms = null; // not XML from here: the records before are kept (said)
    }
  }
  scan(bytes) {
    let i = 0;
    const n = bytes.length;
    while (i < n) {
      switch (this.state) {
        case S.TEXT: {
          const at = bytes.indexOf(60, i);
          const to = at < 0 ? n : at;
          if (!this.root || this.rootClosed) for (let k = i; k < to; k++) if (!isSpace(bytes[k])) { if (!this.root) throw new SmsError('not-xml'); break; }
          if (at < 0) { i = n; break; }
          i = at + 1; this.state = S.LT; break;
        }
        case S.LT: {
          const b = bytes[i];
          if (b === 47) { this.state = S.END; this.nameLen = 0; this.nameOver = false; i++; }
          else if (b === 33) { this.state = S.BANG; this.bangText = ''; i++; }
          else if (b === 63) { this.state = S.PI; this.tail = 0; this.piText = ''; i++; }
          else if (isSpace(b) || b === 62 || b === 60 || b === 61) throw BAD;
          else { this.state = S.NAME; this.nameLen = 0; this.nameOver = false; }
          break;
        }
        case S.BANG: { // <!-- , <![CDATA[ or a declaration (<!DOCTYPE …>): told by the first bytes
          while (i < n && this.state === S.BANG) {
            const t = (this.bangText += String.fromCharCode(bytes[i++]));
            if (t === '--') { this.state = S.COMMENT; this.tail = 0; }
            else if (t === '[CDATA[') { this.state = S.CDATA; this.tail = 0; }
            else if (!'--'.startsWith(t) && !'[CDATA['.startsWith(t)) { // a declaration: its first bytes again, for [ ] and >
              this.state = S.DECL; this.declDepth = 0;
              for (const ch of t) { if (ch === '[') this.declDepth++; else if (ch === ']' && this.declDepth) this.declDepth--; else if (ch === '>' && !this.declDepth) this.state = S.TEXT; }
            }
          }
          break;
        }
        case S.COMMENT: case S.CDATA: { // until --> or ]]>
          const end = this.state === S.COMMENT ? 45 : 93;
          for (; i < n; i++) {
            const b = bytes[i];
            if (b === 62 && this.tail >= 2) { i++; this.state = S.TEXT; break; }
            this.tail = b === end ? this.tail + 1 : 0;
          }
          break;
        }
        case S.PI: { // until ?> (the XML declaration's first bytes are kept to read its encoding)
          for (; i < n; i++) {
            const b = bytes[i];
            if (b === 62 && this.tail === 1) { i++; this.state = S.TEXT; this.pi(); break; }
            this.tail = b === 63 ? 1 : 0;
            if (this.piText.length < 200) this.piText += String.fromCharCode(b);
          }
          break;
        }
        case S.DECL: { // a DOCTYPE: until > outside its [ … ] (nothing of it is used)
          for (; i < n; i++) {
            const b = bytes[i];
            if (b === 91) this.declDepth++;
            else if (b === 93 && this.declDepth) this.declDepth--;
            else if (b === 62 && !this.declDepth) { i++; this.state = S.TEXT; break; }
          }
          break;
        }
        case S.NAME: case S.END: {
          for (; i < n; i++) {
            const b = bytes[i];
            if (isSpace(b) || b === 62 || b === 47) break;
            if (this.nameLen < LIMITS.name) this.name[this.nameLen++] = b; else this.nameOver = true;
          }
          if (i >= n) break;
          if (this.state === S.END) {
            if (bytes[i] === 62) { i++; this.closeTag(); this.state = S.TEXT; }
            else if (isSpace(bytes[i])) i++;
            else throw BAD;
            break;
          }
          this.openTag();
          this.state = S.SPACE;
          break;
        }
        case S.SPACE: {
          for (; i < n && isSpace(bytes[i]); i++);
          if (i >= n) break;
          const b = bytes[i];
          if (b === 62) { i++; this.startDone(false); this.state = S.TEXT; }
          else if (b === 47) { i++; this.state = S.SLASH; }
          else if (b === 61 || b === 34 || b === 39 || b === 60) throw BAD;
          else { this.state = S.ANAME; this.anameLen = 0; this.anameOver = false; }
          break;
        }
        case S.SLASH: {
          if (bytes[i] !== 62) throw BAD;
          i++; this.startDone(true); this.state = S.TEXT; break;
        }
        case S.ANAME: {
          for (; i < n; i++) {
            const b = bytes[i];
            if (isSpace(b) || b === 61) break;
            if (b === 62 || b === 47 || b === 60 || b === 34 || b === 39) throw BAD;
            if (this.anameLen < LIMITS.name) this.aname[this.anameLen++] = b; else this.anameOver = true;
          }
          if (i >= n) break;
          this.attrKey = this.anameOver ? '' : nameText(this.aname, this.anameLen);
          if (this.anameOver) this.counts.longNames++;
          this.quote = 0; this.state = S.EQ; break;
        }
        case S.EQ: { // spaces, =, spaces, then the opening quote
          for (; i < n; i++) {
            const b = bytes[i];
            if (isSpace(b)) continue;
            if (b === 61 && !this.quote) { this.quote = -1; continue; }
            if ((b === 34 || b === 39) && this.quote === -1) { this.quote = b; i++; this.valueStart(); break; }
            throw BAD;
          }
          break;
        }
        case S.VALUE: {
          const at = bytes.indexOf(this.quote, i), to = at < 0 ? n : at;
          if (to > i) {
            if (this.keep && this.valLen + (to - i) <= LIMITS.keepBytes) { this.val.push(bytes.slice(i, to)); this.valLen += to - i; }
            else if (this.keep) { const room = LIMITS.keepBytes - this.valLen; if (room > 0) { this.val.push(bytes.slice(i, i + room)); this.valLen += room; } this.valCut = true; this.skipLen += to - i - Math.max(0, room); }
            else this.skipLen += to - i;
          }
          if (at < 0) { i = n; break; }
          i = at + 1; this.valueEnd(); this.state = S.SPACE; break;
        }
      }
    }
  }
  pi() { // the XML declaration: a declared encoding other than UTF-8 is read as UTF-8 all the same (said)
    const m = /^xml\s[^]*?encoding\s*=\s*["']([^"']*)["']/.exec(this.piText);
    if (m && !/^utf-?8$/i.test(m[1].trim())) this.encoding = m[1].slice(0, 40);
  }
  openTag() {
    this.tag = this.nameOver ? '' : nameText(this.name, this.nameLen);
    const d = this.stack.length;
    if (d >= LIMITS.depth) throw new SmsError('too-deep', { limit: LIMITS.depth });
    if (!this.root) {
      if (this.rootClosed) return;
      if (!ROOTS.has(this.tag)) throw new SmsError('not-backup', { root: this.tag.slice(0, 40) });
    }
    const keep = d === 1 ? keepOf(this.tag) : d === 3 && this.mms && (this.tag === 'part' || this.tag === 'addr') && this.stack[2] === (this.tag === 'part' ? 'parts' : 'addrs') ? keepOf(this.tag) : null;
    this.keepSet = keep && ((this.tag === 'sms' || this.tag === 'mms') ? this.root === 'smses' : this.tag === 'call' ? this.root === 'calls' : true) ? keep : null;
    this.attrs = this.keepSet ? Object.create(null) : null;
    this.data = -1;
  }
  valueStart() {
    this.keep = !!(this.attrs && this.keepSet.has(this.attrKey));
    this.val = []; this.valLen = 0; this.valCut = false; this.skipLen = 0;
    this.state = S.VALUE;
  }
  valueEnd() {
    if (this.attrs && this.attrKey === 'data' && this.tag === 'part') this.data = this.skipLen;
    if (!this.keep) return;
    let bytes;
    if (this.val.length === 1) bytes = this.val[0];
    else { bytes = new Uint8Array(this.valLen); let o = 0; for (const p of this.val) { bytes.set(p, o); o += p.length; } }
    this.val = [];
    let raw;
    try { raw = strict.decode(bytes); } catch { raw = utf8.decode(bytes); if (!this.valCut) this.counts.badBytes++; }
    let s = valueText(raw, this.counts);
    const long = s.length > LIMITS.cell;
    if (long) s = fitCell(s);
    if (this.valCut || long) this.counts.cut++;
    if (!(this.attrKey in this.attrs)) this.attrs[this.attrKey] = s; // (an attribute written twice: the first one, as a parser that does not refuse would)
  }
  startDone(selfClosing) {
    const d = this.stack.length, tag = this.tag;
    if (!this.root) {
      if (this.rootClosed) return;
      this.root = tag; this.onRoot(tag);
      if (selfClosing) this.rootClosed = true; else this.stack.push(tag);
      return;
    }
    if (this.rootClosed) return;
    if (d === 1) {
      if (this.attrs && tag === 'sms') this.record({ k: 'sms', date: this.attrs.date, dateSent: this.attrs.date_sent, dir: this.attrs.type, address: this.attrs.address, name: this.attrs.contact_name, body: this.attrs.body });
      else if (this.attrs && tag === 'call') this.record({ k: 'call', date: this.attrs.date, number: this.attrs.number, duration: this.attrs.duration, type: this.attrs.type, presentation: this.attrs.presentation, name: this.attrs.contact_name });
      else if (this.attrs && tag === 'mms') {
        const m = { k: 'mms', date: this.attrs.date, dateSent: this.attrs.date_sent, dir: this.attrs.msg_box, address: this.attrs.address, name: this.attrs.contact_name, parts: [], addrs: [] };
        if (selfClosing) this.record(m); else this.mms = m;
      } else this.counts.otherElements++;
    } else if (this.mms && d === 3 && this.attrs) {
      const list = tag === 'part' ? this.mms.parts : this.mms.addrs;
      if (list.length >= LIMITS.parts) this.counts.partsLeft++;
      else if (tag === 'part') list.push({ seq: this.attrs.seq, ct: this.attrs.ct, cl: this.attrs.cl, fname: this.attrs.name, text: this.attrs.text, data: this.data });
      else list.push({ address: this.attrs.address, type: this.attrs.type });
    } else if (!(this.mms && d === 2 && (tag === 'parts' || tag === 'addrs'))) this.counts.otherElements++;
    if (!selfClosing) this.stack.push(tag);
  }
  closeTag() {
    const tag = this.nameOver ? '' : nameText(this.name, this.nameLen);
    if (!this.root || this.rootClosed) return;
    const top = this.stack.pop();
    if (top !== tag) throw BAD;
    if (this.stack.length === 1 && tag === 'mms' && this.mms) { const m = this.mms; this.mms = null; this.record(m); }
    if (!this.stack.length) this.rootClosed = true;
  }
  record(r) {
    if (++this.records > LIMITS.records) throw new SmsError('too-many-records', { limit: LIMITS.records });
    const c = this.counts;
    if (r.k === 'sms') c.sms++; else if (r.k === 'mms') c.mms++; else c.calls++;
    if (Number.isNaN(msOf(r.date))) c.oddDates++;
    if (r.name === '(Unknown)') c.unknownContact++;
    if (r.k === 'mms') { const b = mmsBody(r); r.body = b.text; r.files = b.files; c.attachments += b.files.length; c.attachmentBytes += b.bytes; }
    this.onRecord(r);
  }
  // the end of the file: a file cut part way keeps the records read before the cut (said, with how many)
  end() {
    if (this.first && this.head) { const h = this.head; this.head = null; this.first = false; if ((h[0] === 0xff && h[1] === 0xfe) || (h[0] === 0xfe && h[1] === 0xff)) throw new SmsError('utf16'); this.run(h); }
    if (!this.root) throw new SmsError(this.seenBytes ? 'not-xml' : 'empty');
    if (!this.rootClosed && !this.dead) { this.counts.truncated = 1; this.mms = null; }
    return { counts: this.counts, root: this.root, encoding: this.encoding || null };
  }
}

// ---------- what a record says ----------
export const ME = 'insert-address-token';
export const DIRECTION = { 1: 'Received', 2: 'Sent', 3: 'Draft', 4: 'Outbox', 5: 'Failed', 6: 'Queued' };
export const CALL_TYPE = { 1: 'Incoming', 2: 'Outgoing', 3: 'Missed' };
export const PRESENTATION = { 1: 'Allowed', 2: 'Restricted', 3: 'Unknown', 4: 'Payphone' };
// a number or address made comparable: spaces, - ( ) . taken out, lower case (a + and the digits stay: +1555… and
// 555… are two different conversations, as written)
export const norm = (a) => String(a || '').replace(/[\s\-().]/g, '').toLowerCase();
export const nameOf = (n) => (n && n !== '(Unknown)' ? n : '');
// the date attribute as milliseconds, or NaN (a whole number of at most 15 digits: past that a double loses digits)
export const msOf = (v) => (typeof v === 'string' && /^-?\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : NaN);

// the people of a message other than me: SMS its address; MMS its <addr> elements when it has any, else its address
// split at ~. from: the From address (type 137) of an MMS, or null
export function people(r) {
  if (r.k === 'call') return { list: r.number ? [r.number] : [], from: null };
  if (r.k === 'sms') return { list: r.address ? [r.address] : [], from: null };
  let list, from = null;
  if (r.addrs.length) {
    list = [];
    for (const a of r.addrs) { if (a.type === '137') from = a.address || null; if (a.address && a.address !== ME) list.push(a.address); }
  } else list = String(r.address || '').split('~').map((x) => x.trim()).filter((x) => x && x !== ME);
  const seen = new Set(), out = [];
  for (const a of list) { const k = norm(a); if (k && !seen.has(k)) { seen.add(k); out.push(a); } }
  return { list: out, from };
}
// a conversation: the set of the others' addresses, made comparable and sorted
export const keyOf = (list) => list.map(norm).filter(Boolean).sort().join('\n');

// the text and the attachments of an MMS: text from its text/plain parts; the layout part (seq -1 or application/smil)
// is neither; every other part is an attachment
export function mmsBody(r) {
  const text = [], files = [];
  let bytes = 0;
  for (const p of r.parts) {
    const ct = String(p.ct || '').toLowerCase();
    if (p.seq === '-1' || ct === 'application/smil') continue;
    if (ct === 'text/plain') { if (p.text) text.push(p.text); continue; }
    files.push({ name: p.cl || p.fname || '', type: p.ct || '' });
    if (p.data > 0) bytes += p.data;
  }
  return { text: fitCell(text.join('\n')), files, bytes };
}

// the whole of a file given at once (the Node tests and tests/hostile.mjs): its records and counts, or { error }
export function readBytes(bytes, { piece = 1 << 20, keep = true } = {}) {
  const records = [];
  const rd = new SmsReader({ onRecord: (r) => { if (keep) records.push(r); } });
  try {
    for (let i = 0; i < bytes.length; i += piece) rd.push(bytes.subarray(i, Math.min(bytes.length, i + piece)));
    const end = rd.end();
    return { ...end, records };
  } catch (e) {
    if (e instanceof SmsError) return { error: { code: e.code, ...e.info }, counts: rd.counts, records };
    throw e;
  }
}
