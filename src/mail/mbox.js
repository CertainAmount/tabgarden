// mbox files (RFC 4155 and the common variants): an index built by reading the file in pieces, so
// memory does not grow with the file, and one message at a time handed to the .eml reader.
//
// A source is { size, read(offset, length) -> Promise<Uint8Array> }. Helpers below make one from
// bytes, from a Blob/File (browser), or from a Node FileHandle; the engine itself imports nothing.

import { parseFields, Headers, decodeUnstructured, parseAddressList, parseDate, parseIdList } from './header.js';
import { openEml } from './mime.js';

export function bytesSource(bytes) {
  return { size: bytes.length, read: async (o, n) => bytes.subarray(o, Math.min(bytes.length, o + n)) };
}
export function blobSource(blob) {
  return { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, Math.min(blob.size, o + n)).arrayBuffer()) };
}
/** Node: `const fh = await fs.promises.open(path); fileHandleSource(fh, (await fh.stat()).size)`. */
export function fileHandleSource(fh, size) {
  return {
    size,
    read: async (o, n) => {
      const len = Math.max(0, Math.min(n, size - o));
      const buf = new Uint8Array(len);
      let got = 0;
      while (got < len) {
        const { bytesRead } = await fh.read(buf, got, len - got, o + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return buf.subarray(0, got);
    },
  };
}

export const MBOX_LIMITS = {
  messages: 1_000_000,
  headerBytes: 64 * 1024, // header bytes kept per message for the summary
  messageSize: 512 * 1024 * 1024, // bytes of one message handed to the reader
};

const FROM = [70, 114, 111, 109, 32]; // "From "
// RFC 4155 section 2: "From " sender, white space, a date in the asctime form (day name, month, day, time, year)
const FROM_LINE = /^From \S*\s+(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{1,2}:\d{2}/;

function latin1(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return s;
}

// a fresh copy of a short string, so the index does not keep the whole header text alive
// (engines may represent a substring as a view of its parent string); long values are cut
const own = (s, max) => (s == null ? null : JSON.parse(JSON.stringify(String(s).slice(0, max))));
// lengths kept in the index (characters)
const KEEP = { subject: 200, fromName: 120, fromAddr: 254, messageId: 200, fromLine: 120 };

/**
 * The index as columns: numbers in typed arrays, short strings in plain arrays. One entry costs a
 * fixed 49 bytes of numbers and five string slots, plus the text of its summary.
 */
class Columns {
  constructor(cap = 1024) {
    this.n = 0;
    this.alloc(cap);
  }
  alloc(cap) {
    const grow = (T, old) => { const a = new T(cap); if (old) a.set(old.subarray(0, this.n)); return a; };
    this.start = grow(Float64Array, this.start);
    this.dataStart = grow(Float64Array, this.dataStart);
    this.end = grow(Float64Array, this.end);
    this.bodyStart = grow(Float64Array, this.bodyStart);
    this.contentLength = grow(Float64Array, this.contentLength);
    this.date = grow(Float64Array, this.date);
    this.used = grow(Uint8Array, this.used);
    if (!this.subject) { this.subject = []; this.fromName = []; this.fromAddr = []; this.messageId = []; this.fromLine = []; }
    this.cap = cap;
  }
  add(start, dataStart, fromLine) {
    if (this.n === this.cap) this.alloc(this.cap * 2);
    const i = this.n++;
    this.start[i] = start; this.dataStart[i] = dataStart; this.end[i] = NaN; this.bodyStart[i] = NaN;
    this.contentLength[i] = NaN; this.date[i] = NaN; this.used[i] = 0;
    this.subject[i] = null; this.fromName[i] = null; this.fromAddr[i] = null; this.messageId[i] = null;
    this.fromLine[i] = fromLine;
    return i;
  }
  summary(i, headerBytes, bodyStart) {
    const { fields } = parseFields(headerBytes);
    const h = new Headers(fields);
    const from = parseAddressList(h.get('from')).flatMap((a) => (a.members ? a.members : [a]))[0] || null;
    const d = parseDate(h.get('date'));
    const cl = h.get('content-length');
    this.subject[i] = own(decodeUnstructured(h.get('subject')), KEEP.subject);
    if (from) { this.fromName[i] = own(from.name, KEEP.fromName); this.fromAddr[i] = own(from.address, KEEP.fromAddr); }
    this.date[i] = d ? Date.parse(d.iso) : NaN;
    this.messageId[i] = own(parseIdList(h.get('message-id'))[0] || null, KEEP.messageId);
    this.contentLength[i] = cl != null && /^\s*\d{1,15}\s*$/.test(cl) ? parseInt(cl, 10) : NaN;
    this.bodyStart[i] = bodyStart;
  }
  /** A new set of columns with only the rows in `keep`. */
  pick(keep) {
    const o = new Columns(Math.max(1, keep.length));
    for (const i of keep) {
      const k = o.n++;
      for (const f of ['start', 'dataStart', 'end', 'bodyStart', 'contentLength', 'date', 'used']) o[f][k] = this[f][i];
      for (const f of ['subject', 'fromName', 'fromAddr', 'messageId', 'fromLine']) o[f][k] = this[f][i];
    }
    return o;
  }
}

/** One message of an index: reads its fields from the shared columns. */
class MboxEntry {
  constructor(cols, i) { this._c = cols; this.index = i; }
  get start() { return this._c.start[this.index]; }
  get dataStart() { return this._c.dataStart[this.index]; }
  get end() { return this._c.end[this.index]; }
  get size() { return this.end - this.dataStart; }
  get fromLine() { return this._c.fromLine[this.index]; }
  get subject() { return this._c.subject[this.index]; }
  get from() { const a = this._c.fromAddr[this.index], n = this._c.fromName[this.index]; return a == null && n == null ? null : { name: n ?? '', address: a ?? '' }; }
  get date() { const t = this._c.date[this.index]; return Number.isNaN(t) ? null : new Date(t).toISOString(); }
  get messageId() { return this._c.messageId[this.index]; }
  get contentLength() { const v = this._c.contentLength[this.index]; return Number.isNaN(v) ? null : v; }
  get usedContentLength() { return this._c.used[this.index] === 1; }
  toJSON() {
    return { index: this.index, start: this.start, dataStart: this.dataStart, end: this.end, size: this.size, fromLine: this.fromLine, subject: this.subject,
      from: this.from, date: this.date, messageId: this.messageId, contentLength: this.contentLength, usedContentLength: this.usedContentLength };
  }
}

/**
 * Index an mbox. Returns Promise of { format: 'mbox', size, count, messages: [entry] } or { error }.
 * entry: { index, start, dataStart, end, size, fromLine, subject, from, date, messageId, contentLength,
 *   usedContentLength } (read through getters from compact columns; entry.toJSON() gives a plain object).
 *   start: offset of the "From " line; dataStart: first byte of the message; end: end (exclusive),
 *   without the blank line that separates it from the next message.
 * onProgress({ bytes, total, messages }) is called after each piece.
 * options: { chunkSize = 4 MiB, strict = false (only accept "From " lines with an asctime date),
 *            useContentLength = true, signal (AbortSignal), limits }
 */
export async function indexMbox(source, onProgress, options = {}) {
  try {
    const limits = { ...MBOX_LIMITS, ...(options.limits || {}) };
    const chunkSize = options.chunkSize || 4 * 1024 * 1024;
    const strict = !!options.strict;
    const size = source.size;
    if (!size) return { error: { code: 'empty' } };
    const head = await source.read(0, Math.min(size, 5));
    if (!FROM.every((x, i) => head[i] === x)) {
      return { error: { code: 'not-mbox', why: 'an mbox file starts with a "From " line' } };
    }
    const cols = new Columns(); // every accepted "From " line, with its header summary
    let cur = -1;
    // line state
    let lineStart = 0;
    const prefix = new Uint8Array(1024);
    let prefixLen = 0;
    let prevEmpty = true; // the start of the file counts as after a blank line
    let prevStart = 0;
    let inHeader = false;
    let headerParts = [];
    let headerLen = 0;

    const endHeader = (bodyStart) => {
      inHeader = false;
      const all = new Uint8Array(headerLen);
      let o = 0;
      for (const p of headerParts) { all.set(p, o); o += p.length; }
      headerParts = [];
      headerLen = 0;
      cols.summary(cur, all, bodyStart);
    };
    const lineDone = (end) => {
      const p = prefix.subarray(0, prefixLen);
      const empty = (prefixLen === 1 && p[0] === 10) || (prefixLen === 2 && p[0] === 13 && p[1] === 10);
      const isFrom = prefixLen >= 5 && p[0] === 70 && p[1] === 114 && p[2] === 111 && p[3] === 109 && p[4] === 32;
      if (isFrom) {
        let text = latin1(p);
        if (text.endsWith('\n')) text = text.slice(0, text.endsWith('\r\n') ? -2 : -1);
        const shaped = FROM_LINE.test(text);
        if (lineStart === 0 || (prevEmpty && (!strict || shaped)) || (!strict && shaped && !inHeader)) {
          if (cur >= 0) {
            if (inHeader) endHeader(lineStart);
            cols.end[cur] = prevEmpty && lineStart > 0 ? prevStart : lineStart;
          }
          if (cols.n >= limits.messages) throw Object.assign(new Error('limit'), { mailCode: 'limit', detail: { limit: 'messages', max: limits.messages } });
          cur = cols.add(lineStart, end, own(text, KEEP.fromLine));
          inHeader = true;
          prevEmpty = false;
          prevStart = lineStart;
          return;
        }
      }
      if (inHeader && empty) endHeader(end);
      prevEmpty = empty;
      prevStart = lineStart;
    };

    for (let base = 0; base < size; base += chunkSize) {
      if (options.signal && options.signal.aborted) return { error: { code: 'aborted' } };
      const c = await source.read(base, Math.min(chunkSize, size - base));
      if (!c.length) break;
      let i = 0;
      while (i < c.length) {
        const nl = c.indexOf(10, i);
        const segEnd = nl === -1 ? c.length : nl + 1;
        if (prefixLen < 1024) {
          const take = Math.min(1024 - prefixLen, segEnd - i);
          prefix.set(c.subarray(i, i + take), prefixLen);
          prefixLen += take;
        }
        if (inHeader && headerLen < limits.headerBytes) {
          const take = Math.min(limits.headerBytes - headerLen, segEnd - i);
          // the "From " line itself is not part of the header
          if (!(cur >= 0 && lineStart === cols.start[cur])) { headerParts.push(c.slice(i, i + take)); headerLen += take; }
        }
        if (nl !== -1) {
          lineDone(base + segEnd);
          lineStart = base + segEnd;
          prefixLen = 0;
        }
        i = segEnd;
      }
      if (onProgress) onProgress({ bytes: Math.min(size, base + c.length), total: size, messages: cols.n });
      if (base + c.length < Math.min(size, base + chunkSize)) break; // the source gave less than asked
    }
    if (prefixLen) lineDone(size); // a last line without a line break
    if (cur >= 0) {
      if (inHeader) endHeader(size);
      // a final blank line is the separator, not part of the message
      cols.end[cur] = prevEmpty && prevStart > cols.dataStart[cur] ? prevStart : size;
    }

    // Content-Length (mboxcl and mboxcl2): a "From " line inside a message whose length is known is
    // body text, if the stated length ends at the next real "From " line or at the end of the file
    let out = cols;
    const n = cols.n;
    let anyCl = false;
    for (let k = 0; k < n && !anyCl; k++) if (!Number.isNaN(cols.contentLength[k])) anyCl = true;
    if (options.useContentLength !== false && anyCl) {
      const keep = [];
      for (let k = 0; k < n; k++) {
        keep.push(k);
        const cl = cols.contentLength[k], bs = cols.bodyStart[k];
        if (Number.isNaN(cl) || Number.isNaN(bs)) continue;
        const bodyEnd = bs + cl;
        if (bodyEnd >= size - 2 && bodyEnd <= size) {
          if (k + 1 < n) { cols.end[k] = Math.min(size, bodyEnd); cols.used[k] = 1; k = n; }
          continue;
        }
        let j = k + 1;
        while (j < n && cols.start[j] < bodyEnd) j++;
        if (j > k + 1 && j < n && cols.start[j] - bodyEnd <= 2) {
          cols.end[k] = bodyEnd;
          cols.used[k] = 1;
          k = j - 1;
        }
      }
      if (keep.length !== n) out = cols.pick(keep);
    }
    const messages = new Array(out.n);
    for (let k = 0; k < out.n; k++) messages[k] = new MboxEntry(out, k);
    return { format: 'mbox', size, count: out.n, messages };
  } catch (e) {
    if (e && e.mailCode) return { error: { code: e.mailCode, ...e.detail } };
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

/**
 * The bytes of one message, with mbox quoting of "From " lines undone.
 * variant: 'mboxrd' (default: one '>' is removed from lines matching /^>+From /), 'mboxo' (only
 * ">From " becomes "From "), or 'none'. Messages split by Content-Length are not unquoted.
 */
export async function readMboxBytes(source, entry, options = {}) {
  const limits = { ...MBOX_LIMITS, ...(options.limits || {}) };
  const n = entry.end - entry.dataStart;
  if (n > limits.messageSize) return { error: { code: 'limit', limit: 'messageSize', max: limits.messageSize, size: n } };
  const raw = await source.read(entry.dataStart, n);
  const variant = options.variant || (entry.usedContentLength ? 'none' : 'mboxrd');
  if (variant === 'none') return { bytes: raw };
  // unquote line by line, in place into a new buffer
  const out = new Uint8Array(raw.length);
  let o = 0;
  let i = 0;
  while (i < raw.length) {
    let e = raw.indexOf(10, i);
    e = e === -1 ? raw.length : e + 1;
    let k = i;
    if (raw[i] === 62) { // '>'
      while (k < e && raw[k] === 62) k++;
      const isFrom = raw[k] === 70 && raw[k + 1] === 114 && raw[k + 2] === 111 && raw[k + 3] === 109 && raw[k + 4] === 32;
      if (isFrom && (variant === 'mboxrd' || k - i === 1)) i++; // drop one '>'
    }
    out.set(raw.subarray(i, e), o);
    o += e - i;
    i = e;
  }
  return { bytes: out.subarray(0, o) };
}

/** Read one message of an index with the .eml reader. Returns what openEml returns. */
export async function readMboxMessage(source, entry, options = {}) {
  const r = await readMboxBytes(source, entry, options);
  if (r.error) return r;
  return openEml(r.bytes, options);
}
