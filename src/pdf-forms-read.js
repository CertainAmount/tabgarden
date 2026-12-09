// PDF Form Data to Excel: the values of a filled PDF form, read from the file's AcroForm fields (ISO 32000-1 12.7).
// No DOM here: the page's worker (src/pdf-forms-worker.js) and the Node tests (tests/pdf-forms.mjs) use it.
//
// What is read: every terminal field of the form's field tree (AcroForm /Fields, their /Kids), with its fully
// qualified name (12.7.3.2: the partial names /T of the field and its ancestors joined by a period) and the entries
// that are inherited down the tree (/FT, /Ff, /V, /DV; /Opt of buttons, 12.7.4.2.3). Kids without a /T of their own are
// widgets (or other copies) of the same field. The stored value only: no script of the form (format, calculate,
// keystroke) is run, so a date or number is the text the file holds.
//   Tx   text: /V as a text string or a text stream; when there is no /V, the plain text of the rich text /RV
//   Btn  check box: the name of the state /V holds (Yes, Off, an export value of /Opt); radio buttons: the same for the
//        group; pushbuttons hold no value and are left out (counted)
//   Ch   drop-down and list: /V (one text string or an array: several chosen), the text shown for it from /Opt
//   Sig  signed or not (/V holds a signature dictionary); whether a signature is valid is not checked
// Text strings: UTF-16BE with its byte order mark, UTF-8 with its mark (PDF 2.0), else PDFDocEncoding (Annex D).
//
// The file is read with Sign PDF's engine (src/pdf-append/, unchanged): its cross-reference reader and object parser.
// FormDoc below adds what a reader of other people's files needs and that engine (which writes signatures into
// sound files only) refuses: a file whose cross-reference is damaged is read by finding its objects ("n g obj") in
// the bytes; an encrypted file that opens without a password is decrypted (RC4, AES-128, AES-256; the password and
// permission checks are Unlock PDF's, src/pdf-password.js), unless it forbids copying its contents; every object is
// parsed within a byte limit (OBJECT_MAX), also when it is pointed to from elsewhere or found without a
// cross-reference, so a value too long for this page is refused before it is held (PDF Comments to Excel review
// 2026-12-03, N1: values in other objects and damaged cross-references got past a count of the annotations' own size).
//
// readForm(bytes, { limits, onProgress }) never throws: { error: { code, ... } } or the form (see the end).
import { Doc, DEFAULT_LIMITS } from './pdf-append/doc.js';
import { Parser, PdfError, get, isInt, isName } from './pdf-append/parse.js';
import { md5, rc4, classify, permissions, opensWithoutPassword, aes256Key, permsMatch } from './pdf-password.js';
import { tally, LimitError } from './heavy.js';
import { decodeXml } from './epub-xml.js';
import { xfaValues, acroKey, valuesDiffer, XFA_LIMITS } from './pdf-forms-xfa.js';

const MiB = 1048576;
// Per file. text: bytes of value strings read (each time a value is read: one string given as the value of several
// fields counts for each); object: the most bytes one object may take in the file (a value of `text` bytes written in
// hexadecimal takes twice as many); unpacked: bytes unpacked from compressed streams (object streams, text streams)
// parts: the values parsed from the file (each name, number, string, reference, array and dictionary), so a file of
// a few large arrays cannot fill the memory (a review of 2026-12-03: five /Kids arrays of 2,000,000 references in a
// 60 MB file took 1.43 GB); objects: the most objects a cross-reference may list; choices: for each choice and
// button field, its options plus its chosen values, added up (a review of 2026-12-03: 100,000 options and 100,000
// chosen values in one field, or 25,000 empty options shared by 2,000 fields, took tens of seconds)
export const LIMITS = Object.freeze({ bytes: 256 * MiB, fields: 20000, text: 8 * MiB, object: 16 * MiB + 65536, unpacked: 64 * MiB, pages: 50000, widgets: 200000, depth: 64, parts: 1000000, objects: 1000000, choices: 1000000, partName: 1000, fullName: 4000, names: 2 * MiB, xfaDepth: XFA_LIMITS.depth, xfaChars: XFA_LIMITS.chars, xfaNodes: XFA_LIMITS.nodes });
// partName, fullName: the most characters of one field's partial name (/T) and of its full name; names: the full names
// of all the file's fields added up. Full names are keys of the maps that merge fields and columns, and the JavaScript
// engine hashes a string longer than 16,383 characters by its length only: 2,500 names of 60,000 characters (60
// parents of 1,000) took 8.9 s of CPU, almost all of it in map lookups comparing whole names (a review of 2026-12-03).
// xfaChars, xfaNodes, xfaDepth: the most characters and elements of an XFA form's data (its datasets packet,
// src/pdf-forms-xfa.js) and how deep its elements may be inside each other. Its values count against fields, text,
// partName, fullName and names like AcroForm fields, and its streams against unpacked. Over any of these limits the
// XFA data is not read and the file's notes say so; its AcroForm fields, if any, are still read.

const te = new TextEncoder();
const NULL = Object.freeze({ t: 'null' });
const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };

// ---------- text strings (ISO 32000-1 7.9.2.2, Annex D) ----------
// PDFDocEncoding: where it differs from Latin-1 (D.2). The codes D.2 leaves undefined (7F, 9F, AD) are kept as the
// Latin-1 character of the same code, as PDF.js does.
const PDFDOC = new Uint16Array(256).map((_, i) => i);
[[0x18, 0x02d8], [0x19, 0x02c7], [0x1a, 0x02c6], [0x1b, 0x02d9], [0x1c, 0x02dd], [0x1d, 0x02db], [0x1e, 0x02da], [0x1f, 0x02dc],
  [0x80, 0x2022], [0x81, 0x2020], [0x82, 0x2021], [0x83, 0x2026], [0x84, 0x2014], [0x85, 0x2013], [0x86, 0x0192], [0x87, 0x2044],
  [0x88, 0x2039], [0x89, 0x203a], [0x8a, 0x2212], [0x8b, 0x2030], [0x8c, 0x201e], [0x8d, 0x201c], [0x8e, 0x201d], [0x8f, 0x2018],
  [0x90, 0x2019], [0x91, 0x201a], [0x92, 0x2122], [0x93, 0xfb01], [0x94, 0xfb02], [0x95, 0x0141], [0x96, 0x0152], [0x97, 0x0160],
  [0x98, 0x0178], [0x99, 0x017d], [0x9a, 0x0131], [0x9b, 0x0142], [0x9c, 0x0153], [0x9d, 0x0161], [0x9e, 0x017e], [0xa0, 0x20ac]].forEach(([b, u]) => { PDFDOC[b] = u; });
export const PDFDOC_TABLE = PDFDOC;
const fromCodes = (codes) => { let s = ''; for (let i = 0; i < codes.length; i += 8192) s += String.fromCharCode.apply(null, codes.subarray(i, i + 8192)); return s; };
const utf8 = new TextDecoder('utf-8'), utf8Strict = new TextDecoder('utf-8', { fatal: true });
// { text, odd }: odd when the bytes were not whole (a UTF-16 string of an odd length: the last byte is dropped)
export function decodeText(b) {
  if (b.length >= 2 && ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0xff && b[1] === 0xfe))) {
    const be = b[0] === 0xfe, n = (b.length - 2) >> 1, codes = new Uint16Array(n);
    for (let i = 0, j = 2; i < n; i++, j += 2) codes[i] = be ? (b[j] << 8) | b[j + 1] : b[j] | (b[j + 1] << 8);
    // a language mark (ESC, a language code, ESC: 7.9.2.2) is not text
    return { text: fromCodes(codes).replace(/\u001b[^\u001b]{0,16}\u001b/g, ''), odd: (b.length & 1) === 1 };
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: utf8.decode(b.subarray(3)), odd: false };
  const codes = new Uint16Array(b.length);
  for (let i = 0; i < b.length; i++) codes[i] = PDFDOC[b[i]];
  return { text: fromCodes(codes), odd: false };
}
// A name object's text (7.3.5: bytes, UTF-8 recommended): UTF-8 when it is valid UTF-8, else PDFDocEncoding
export function nameText(v) {
  const b = Uint8Array.from(v, (c) => c.charCodeAt(0) & 255);
  try { return utf8Strict.decode(b); } catch { return decodeText(b).text; }
}
// The text of rich text (an XHTML body, 12.7.3.4): the characters outside the tags, with the five XML entities and
// numeric character references turned back, and a line break for each paragraph end (one pass, no backtracking)
export function richText(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) out.push(s.slice(i, end));
    if (lt < 0) break;
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) break;
    if (/^<\/(p|div)\b|^<br\b/i.test(s.slice(lt, Math.min(gt + 1, lt + 6)))) out.push('\n');
    i = gt + 1;
  }
  return trimLines(out.join('').replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') { const c = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : '�'; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k];
  }));
}
// line ends taken off both ends (what s.replace(/^\n+|\n+$/g, '') gives; the second pattern looked from each line end of
// a run that does not end the text to the end of the run: time in the square of it)
export function trimLines(s) {
  let a = 0, b = s.length;
  while (a < b && s[a] === '\n') a++;
  while (b > a && s[b - 1] === '\n') b--;
  return s.slice(a, b);
}

// ---------- the document ----------
class ReadError extends Error { constructor(code, info = {}) { super(code); this.code = code; this.info = info; } }
const isWs = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDigit = (c) => c >= 48 && c <= 57;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
function indexOfBytes(hay, needle, from, to) {
  const last = Math.min(to, hay.length) - needle.length;
  outer: for (let i = from; i <= last; i++) {
    if (hay[i] !== needle[0]) continue;
    for (let k = 1; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}
function lastIndexOfBytes(hay, needle, before) {
  for (let i = Math.min(before, hay.length - needle.length); i >= 0; i--) {
    if (hay[i] !== needle[0]) continue;
    let k = 1; while (k < needle.length && hay[i + k] === needle[k]) k++;
    if (k === needle.length) return i;
  }
  return -1;
}
const ENDSTREAM = te.encode('endstream'), TRAILER = te.encode('trailer'), ENDOBJ = te.encode('endobj'), FILTER = te.encode('/Filter');
// Whether the bytes hold an object shaped like an encryption dictionary (7.6.1, Table 20): /Filter /Standard with two of
// /O, /U and /P, or /Filter with /V and /R and an entry only such a dictionary has. Looked at between the object's start
// ("obj") and its end ("endobj"), at most 4 KiB around each /Filter: one pass over the file.
function encryptShaped(b) {
  for (let at = indexOfBytes(b, FILTER, 0, b.length); at >= 0; at = indexOfBytes(b, FILTER, at + 7, b.length)) {
    const w = String.fromCharCode(...b.subarray(Math.max(0, at - 2048), Math.min(b.length, at + 2048)));
    const here = at - Math.max(0, at - 2048);
    const start = Math.max(w.lastIndexOf(' obj', here), w.lastIndexOf('\nobj', here), w.lastIndexOf('endobj', here) + 6, 0);
    let end = w.indexOf('endobj', here); if (end < 0) end = w.length;
    const d = w.slice(start, end);
    const n = [/\/O\s*[<(]/, /\/U\s*[<(]/, /\/P\s*-?\d/].filter((re) => re.test(d)).length;
    if (/\/Filter\s*\/Standard\b/.test(d) && n >= 2) return true;
    if (/\/V\s*\d/.test(d) && /\/R\s*\d/.test(d) && !/\/(ByteRange|Contents)\b/.test(d) && /\/(O|U)\s*[<(]|\/(Recipients|CF|StmF|StrF)\b/.test(d)) return true;
  }
  return false;
}

// Strings read in two passes, their length first and then their bytes into one array of that length (the shared parser
// pushes each byte to a list, which takes several times the string's size while it grows: 504 MB at the peak to refuse a
// 17 MiB value, 2026-12-03). The same rules as src/pdf-append/parse.js (7.3.4.2, 7.3.4.3).
const MAX_STRING = 1 << 24;
function literal(b, from, end, out) {
  let i = from, depth = 1, o = 0;
  const put = out ? (v) => { out[o++] = v; } : () => { o++; };
  while (i < end) {
    let c = b[i++];
    if (c === 92) {
      if (i >= end) break;
      c = b[i++];
      if (c === 110) put(10); else if (c === 114) put(13); else if (c === 116) put(9); else if (c === 98) put(8); else if (c === 102) put(12);
      else if (c === 13) { if (b[i] === 10) i++; } else if (c === 10) { /* a line continued */ }
      else if (c >= 48 && c <= 55) { let v = c - 48; for (let k = 0; k < 2 && i < end && b[i] >= 48 && b[i] <= 55; k++) v = v * 8 + (b[i++] - 48); put(v & 255); }
      else put(c);
    } else if (c === 40) { depth++; put(c); } else if (c === 41) { if (--depth === 0) return { end: i, n: o }; put(c); } else if (c === 13) { put(10); if (b[i] === 10) i++; } else put(c);
  }
  return null;
}
const HEXV = new Int8Array(256).fill(-1);
for (let c = 0; c < 256; c++) HEXV[c] = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
class StrParser extends Parser {
  // count: called once for each value parsed (the file's budget of parts; over it, an error that holds the limit)
  constructor(buf, pos, end, count = null) { super(buf, pos, end); this.count = count; }
  parseValue(depth = 0) { if (this.count) this.count(); return super.parseValue(depth); }
  parseLiteral() {
    const b = this.buf, s = this.pos;
    const m = literal(b, s + 1, this.end, null);
    if (!m) throw new PdfError('syntax', 'unterminated string');
    if (m.n > MAX_STRING) throw new PdfError('too-large', 'string too long');
    const v = new Uint8Array(m.n);
    literal(b, s + 1, this.end, v);
    this.pos = m.end;
    return { t: 'str', v, buf: b, s, e: this.pos };
  }
  parseHex() {
    const b = this.buf, s = this.pos;
    let i = s + 1, digits = 0;
    for (; i < this.end && b[i] !== 62; i++) { if (HEXV[b[i]] >= 0) digits++; else if (!isWs(b[i])) throw new PdfError('syntax', `bad hex string at byte ${i}`); }
    if (i >= this.end) throw new PdfError('syntax', 'unterminated hex string');
    if (digits > 2 * MAX_STRING) throw new PdfError('too-large', 'string too long');
    const v = new Uint8Array((digits + 1) >> 1);
    let o = 0, hi = -1;
    for (let k = s + 1; k < i; k++) { const h = HEXV[b[k]]; if (h < 0) continue; if (hi < 0) hi = h; else { v[o++] = (hi << 4) | h; hi = -1; } }
    if (hi >= 0) v[o] = hi << 4;
    this.pos = i + 1;
    return { t: 'str', v, hex: true, buf: b, s, e: this.pos };
  }
}

class FormDoc extends Doc {
  constructor(bytes, limits, budget) {
    super(bytes, { ...DEFAULT_LIMITS, maxFileBytes: limits.bytes, maxDecodedStream: limits.unpacked, maxFields: limits.fields, maxTreeDepth: limits.depth, maxObjects: limits.objects });
    this.objMax = limits.object;
    this.budget = budget; // tally: text, unpacked, parts, choices
    this.part = () => budget.add('parts', 1);
    this.optCache = new Map(); // a field's /Opt entry (as written, shared when inherited) -> its options
    this.crypt = null;
    this.decrypted = new Set();
    this.repaired = false;
  }
  // as Doc's, but the object is parsed within objMax bytes of where it starts: a longer one is refused before it is held
  parseIndirectAt(off, num, gen, end = this.bytes.length) {
    const b = this.bytes;
    const p = new StrParser(b, off, Math.min(b.length, end, off + this.objMax), this.part);
    const n = p.readUint();
    const g = p.readUint();
    let ok = n >= 0 && g >= 0;
    if (ok) { try { p.expectWord('obj'); } catch { ok = false; } }
    if (!ok || (num !== undefined && (n !== num || g !== gen))) throw new PdfError('xref-offset-mismatch', `object ${num ?? '?'} is not at byte ${off}`);
    let value;
    try { value = p.parseValue(); } catch (e) { if (p.end < b.length && e && (e.code === 'syntax' || e.code === 'too-large')) throw new ReadError('text-too-long'); throw e; }
    p.skipWs();
    if (value.t === 'dict' && p.peekWord() === 'stream') {
      p.readRegular();
      if (b[p.pos] === 13 && b[p.pos + 1] === 10) p.pos += 2;
      else if (b[p.pos] === 10 || b[p.pos] === 13) p.pos += 1;
      return { n, g, value: { t: 'stream', dict: value, buf: b, start: p.pos, s: value.s, e: value.e, num: n, gen: g } };
    }
    return { n, g, value };
  }
  // as Doc's, with the same byte limit for each object inside an object stream
  async objFromStream(stmNum, idx, num) {
    let os = this.stmCache.get(stmNum);
    if (!os) {
      if (this.decoding.has(stmNum)) throw new PdfError('object-broken', 'object stream refers to itself');
      this.decoding.add(stmNum);
      const e = this.xref.get(stmNum);
      if (!e || e.type !== 1) throw new PdfError('object-broken', `object stream ${stmNum} is missing`);
      const st = this.parseIndirectAt(e.off, stmNum, e.gen).value;
      if (st.t !== 'stream' || !isName(get(st.dict, 'Type'), 'ObjStm')) throw new PdfError('object-broken', `object ${stmNum} is not an object stream`);
      await this.decryptIn(st.dict, stmNum, e.gen);
      const N = await this.resolve(get(st.dict, 'N'));
      const First = await this.resolve(get(st.dict, 'First'));
      if (!isInt(N) || !isInt(First) || N.v > this.limits.maxObjects) throw new PdfError('object-broken', `object stream ${stmNum} has bad N or First`);
      const data = await this.streamData(st);
      if (First.v > data.length) throw new PdfError('object-broken', `object stream ${stmNum} is too short`);
      const p = new Parser(data, 0, First.v);
      const nums = [], offs = [];
      for (let i = 0; i < N.v; i++) {
        const a = p.readUint(), o = p.readUint();
        if (a < 0 || o < 0) throw new PdfError('object-broken', `object stream ${stmNum} has a bad header`);
        nums.push(a); offs.push(o);
      }
      os = { data, nums, offs, first: First.v };
      this.stmCache.set(stmNum, os);
      this.decoding.delete(stmNum);
    }
    let i = idx;
    if (i >= os.nums.length || os.nums[i] !== num) i = os.nums.indexOf(num);
    if (i < 0) return NULL;
    const start = os.first + os.offs[i];
    if (start >= os.data.length) throw new PdfError('object-broken', `object ${num} lies outside its object stream`);
    const end = Math.min(os.data.length, start + this.objMax);
    const p = new StrParser(os.data, start, end, this.part);
    try { return p.parseValue(); } catch (e) { if (end < os.data.length && e && (e.code === 'syntax' || e.code === 'too-large')) throw new ReadError('text-too-long'); throw e; }
  }
  // objects not in an object stream are decrypted once, when first read (strings: 7.6.2)
  async getObj(n, g) {
    const v = await super.getObj(n, g);
    if (this.crypt && !this.decrypted.has(n)) {
      this.decrypted.add(n);
      const e = this.xref.get(n);
      if (e && e.type === 1 && n !== this.crypt.encryptNum) await this.decryptIn(v.t === 'stream' ? v.dict : v, n, e.gen);
    }
    return v;
  }
  async decryptIn(v, num, gen) {
    if (!this.crypt || num === this.crypt.encryptNum) return;
    const walk = async (x, depth) => {
      if (!x || depth > 64) return;
      if (x.t === 'str') { const d = await this.decrypt(x.v, num, gen, this.crypt.strM); if (d) x.v = d; else x.bad = true; return; }
      if (x.t === 'arr') for (const y of x.v) await walk(y, depth + 1);
      else if (x.t === 'dict') for (const y of x.v.values()) await walk(y, depth + 1);
    };
    await walk(v, 0);
  }
  async decrypt(data, num, gen, method) {
    if (method === 'None') return data;
    let key = this.crypt.key;
    if (method !== 'AESV3') key = md5(concat([key, Uint8Array.of(num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255), method === 'AESV2' ? te.encode('sAlT') : new Uint8Array(0)])).subarray(0, Math.min(key.length + 5, 16));
    if (method === 'V2') return rc4(key, data);
    if (data.length < 32 || data.length % 16) return null;
    try {
      const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']);
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: data.subarray(0, 16) }, k, data.subarray(16)));
    } catch { return null; }
  }
  // stream bytes: decrypted (not the cross-reference streams, which are read with direct = true); a /Length that does
  // not end at endstream is taken up to the next endstream instead (a repair, said)
  async streamRaw(st, direct) {
    let raw;
    try { raw = await super.streamRaw(st, direct); } catch (e) {
      if (!(e instanceof PdfError) || e.code !== 'stream-length') throw e;
      const at = indexOfBytes(st.buf, ENDSTREAM, st.start, Math.min(st.buf.length, st.start + this.limits.maxDecodedStream + 16));
      if (at < 0) throw e;
      let end = at;
      if (st.buf[end - 1] === 10) end--;
      if (st.buf[end - 1] === 13) end--;
      raw = st.buf.subarray(st.start, Math.max(st.start, end));
      this.repaired = true;
    }
    if (this.crypt && !direct && !isName(get(st.dict, 'Type'), 'XRef')) {
      const e = this.xref.get(st.num);
      const d = await this.decrypt(raw, st.num, e ? e.gen || 0 : st.gen || 0, this.crypt.stmM);
      if (!d) throw new PdfError('object-broken', 'a stream could not be decrypted');
      return d;
    }
    return raw;
  }
  async streamData(st, direct = false, info = null, maxOut = this.limits.maxDecodedStream) {
    const data = await super.streamData(st, direct, info, Math.min(maxOut, this.budget.left('unpacked')));
    this.budget.add('unpacked', data.length);
    return data;
  }

  // The objects of a file whose cross-reference cannot be used: every "n g obj" in the bytes (the last one of a number
  // wins, as in an updated file), the objects of the object streams found, and the trailer: the last "trailer"
  // dictionary, else the dictionary of the last cross-reference stream, else the last catalog. One pass over the bytes.
  async rebuild() {
    const b = this.bytes;
    this.xref = new Map(); this.cache = new Map(); this.stmCache = new Map(); this.decoding = new Set(); this.decrypted = new Set(); this.optCache = new Map();
    this.repaired = true;
    const fNum = [], fOff = [], fGen = [], fAfter = []; // the objects found, in the order of the bytes
    for (let i = b.indexOf(111); i >= 0 && i + 3 <= b.length; i = b.indexOf(111, i + 1)) { // 'o'
      if (b[i + 1] !== 98 || b[i + 2] !== 106 || (i + 3 < b.length && !isWs(b[i + 3]) && !isDelim(b[i + 3]))) continue;
      let j = i - 1;
      if (j < 0 || !isWs(b[j])) continue;
      while (j >= 0 && isWs(b[j])) j--;
      const ge = j + 1; while (j >= 0 && isDigit(b[j])) j--;
      if (j + 1 === ge || ge - j - 1 > 5) continue;
      const gs = j + 1;
      if (j < 0 || !isWs(b[j])) continue;
      while (j >= 0 && isWs(b[j])) j--;
      const ne = j + 1; while (j >= 0 && isDigit(b[j])) j--;
      if (j + 1 === ne || ne - j - 1 > 10) continue;
      if (j >= 0 && !isWs(b[j]) && !isDelim(b[j])) continue;
      const num = Number(String.fromCharCode(...b.subarray(j + 1, ne))), gen = Number(String.fromCharCode(...b.subarray(gs, ge)));
      if (num > this.limits.maxObjects) continue;
      fNum.push(num); fOff.push(j + 1); fGen.push(gen); fAfter.push(i + 3);
      if (fNum.length > this.limits.maxObjects) throw new PdfError('too-many-objects', 'too many objects');
    }
    for (let k = 0; k < fNum.length; k++) this.xref.set(fNum[k], { type: 1, off: fOff[k], gen: fGen[k] });
    let trailer = null, xrefDict = null, catalog = null, encryptDict = null;
    const whole = []; // every trailer and cross-reference stream dictionary parsed whole
    this.objStms = [];
    // (each object is looked at and parsed only up to where the next one starts: one pass over the bytes in all)
    const nextAt = (k) => (k + 1 < fOff.length ? fOff[k + 1] : b.length);
    for (let k = 0; k < fNum.length; k++) {
      const num = fNum[k], off = fOff[k];
      if (this.xref.get(num).off !== off) continue;
      const head = String.fromCharCode(...b.subarray(fAfter[k], Math.min(nextAt(k), fAfter[k] + 512)));
      // also an encryption dictionary (7.6.1: a Filter with O and U, or a handler's name), found without the trailer
      // that names it
      const maybeEncrypt = /\/(Standard|Adobe\.PubSec)\b/.test(head) || (/\/O\s*[<(]/.test(head) && /\/U\s*[<(]/.test(head));
      if (!/\/(XRef|ObjStm|Catalog)\b/.test(head) && !maybeEncrypt) continue;
      let v;
      try { v = this.parseIndirectAt(off, undefined, undefined, nextAt(k)).value; } catch (e) { if (e instanceof LimitError) throw e; continue; }
      const d = v.t === 'stream' ? v.dict : v;
      if (isName(get(d, 'Type'), 'XRef')) { xrefDict = d; whole.push(d); }
      else if (isName(get(d, 'Type'), 'Catalog')) catalog = { t: 'ref', n: num, g: this.xref.get(num).gen };
      else if (isName(get(d, 'Type'), 'ObjStm') && v.t === 'stream') this.objStms.push(num);
      else if (d.t === 'dict' && get(d, 'Filter') !== undefined && (get(d, 'O') !== undefined || get(d, 'U') !== undefined || get(d, 'Recipients') !== undefined || maybeEncrypt)) encryptDict = { t: 'ref', n: num, g: this.xref.get(num).gen };
    }
    await this.indexObjStms();
    // the last trailer dictionary that names a catalog, looking back from the end at most 64 of them. The word counts
    // only as a keyword between objects: not after a % on its line (a comment), not inside an object that has not
    // ended (a string or a stream, or the unfinished last object of a cut file with a trailer added after it), not
    // joined to other letters (a review of 2026-12-03: a trailer written in a comment, or appended to a cut file,
    // passed for the file's own)
    const keyword = (at) => {
      if (at > 0 && !isWs(b[at - 1]) && b[at - 1] !== 62) return false;
      if (at + 7 < b.length && !isWs(b[at + 7]) && b[at + 7] !== 60) return false;
      for (let i = at - 1; i >= 0 && b[i] !== 10 && b[i] !== 13; i--) if (b[i] === 37) return false;
      let lo = 0, hi = fOff.length - 1, k = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (fOff[mid] < at) { k = mid; lo = mid + 1; } else hi = mid - 1; }
      return k < 0 || indexOfBytes(b, ENDOBJ, fOff[k], at) >= 0;
    };
    for (let at = lastIndexOfBytes(b, TRAILER, b.length), tries = 0; at >= 0 && tries < 64; at = lastIndexOfBytes(b, TRAILER, at - 1), tries++) {
      if (!keyword(at)) continue;
      try { const p = new StrParser(b, at + 7, Math.min(b.length, at + 7 + 65536), this.part); const d = p.parseValue(); if (d.t === 'dict') { whole.push(d); if (!trailer && get(d, 'Root')) trailer = d; } } catch (e) { if (e instanceof LimitError) throw e; /* not a trailer */ }
    }
    const t = trailer || xrefDict;
    this.sections = [{ trailer: t || { t: 'dict', v: new Map() } }];
    this.rootRef = (t && get(t, 'Root')) || catalog;
    this.encrypt = whole.map((d) => get(d, 'Encrypt')).find((x) => x !== undefined);
    if (!this.encrypt && encryptDict) throw new ReadError('unverifiable'); // (an encryption dictionary no trailer names)
    // A file read by searching is read only when it can be shown not to be encrypted: at least one trailer or
    // cross-reference stream dictionary parsed whole, and none of them names an encryption dictionary. Without one,
    // a file cut before its encryption dictionary and its trailer looks like a file with no encryption (a review of
    // 2026-12-03, 2nd round: a file that forbids copying, cut there, gave its check boxes' values).
    if (!this.rootRef) throw new ReadError('damaged'); // (no catalog at all: damaged, whatever else)
    if (!this.encrypt && !whole.length) throw new ReadError('unverifiable');
    this.idVal = (trailer && get(trailer, 'ID')) || (xrefDict && get(xrefDict, 'ID')) || undefined;
    // Whether the file is encrypted must be known before anything is read from it: a damaged file that names an
    // encryption dictionary nowhere this reader can find, but holds the word, is not read (a review of 2026-12-03: a
    // file that forbids copying, with its trailer cut off, was read as not encrypted)
    if (!this.encrypt && indexOfBytes(b, te.encode('/Encrypt'), 0, b.length) >= 0) throw new ReadError('unverifiable');
    if (!this.rootRef) throw new ReadError('damaged');
  }
  // the objects of the object streams found while rebuilding (again once the file key is known: an encrypted file's
  // object streams are encrypted)
  async indexObjStms() {
    for (const num of this.objStms || []) {
      try {
        const e = this.xref.get(num);
        const v = this.parseIndirectAt(e.off, num, e.gen).value;
        const N = get(v.dict, 'N'), F = get(v.dict, 'First');
        if (!isInt(N) || !isInt(F)) continue;
        const data = await this.streamData(v);
        const p = new Parser(data, 0, Math.min(F.v, data.length));
        for (let i = 0; i < N.v; i++) { const a = p.readUint(), o = p.readUint(); if (a < 0 || o < 0) break; if (!this.xref.has(a) || this.xref.get(a).type !== 1) this.xref.set(a, { type: 2, stm: num, idx: i }); }
      } catch (e) { if (e instanceof LimitError) throw e; /* an object stream that cannot be read: its objects are missing */ }
    }
  }
  // Whether the end of the file is the end of its last save: after the startxref the reader used, only %%EOF and
  // white space; and every object the cross-reference lists starts where it says. Otherwise (a cut update, objects
  // appended without a cross-reference, offsets that do not match) the file is read as damaged.
  intact() {
    const b = this.bytes;
    const sx = lastIndexOfBytes(b, te.encode('startxref'), b.length);
    if (sx < 0) return false;
    // (bytes after %%EOF, such as a comment some programs add, are allowed; an object there is an update the
    // cross-reference does not cover)
    if (sx + 4096 < b.length) return false;
    const tail = String.fromCharCode(...b.subarray(sx, b.length));
    const m = /^startxref[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+%%EOF/.exec(tail);
    if (!m || /\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj\b/.test(tail.slice(m[0].length))) return false; // (every white-space character of PDF, NUL too: 7.2.2)
    for (const [num, e] of this.xref) {
      if (e.type !== 1) continue;
      if (e.off <= 0 || e.off >= b.length) return false;
      const p = new Parser(b, e.off, Math.min(b.length, e.off + 64));
      if (p.readUint() !== num || p.readUint() !== e.gen) return false;
      try { p.expectWord('obj'); } catch { return false; }
    }
    return true;
  }

  async open() {
    let loaded = false;
    try { await this.load(); loaded = true; } catch (e) {
      if (e instanceof ReadError || e instanceof LimitError) throw e;
      if (e instanceof PdfError && ['too-large', 'not-pdf', 'bad-input', 'too-many-objects'].includes(e.code)) throw e;
    }
    if (!loaded || !this.rootRef || this.rootRef.t !== 'ref' || !this.intact()) await this.rebuild();
    await this.setUpCrypt();
    if (this.repaired && this.crypt) { this.objStms = this.objStms || []; await this.indexObjStms(); }
  }

  // The encryption: refused unless the file opens without a password and allows copying its contents
  async setUpCrypt() {
    this.crypt = null;
    // no trailer names an encryption dictionary, but the file holds one: on any path, not read (a review of
    // 2026-12-03: a whole file whose trailer left out /Encrypt was read as not encrypted)
    if (!this.encrypt && encryptShaped(this.bytes)) throw new ReadError('unverifiable');
    if (!this.encrypt) return;
    const encryptNum = this.encrypt.t === 'ref' ? this.encrypt.n : -1;
    const d = await this.resolve(this.encrypt);
    if (d.t !== 'dict') throw new ReadError('encryption', { why: 'broken' });
    const val = async (k) => this.resolve(get(d, k));
    const name = async (x, k) => { const v = await this.resolve(get(x, k)); return isName(v) ? v.v : null; };
    const num = async (k) => { const v = await val(k); return v.t === 'num' ? v.v : null; };
    const bytes = async (k) => { const v = await val(k); return v.t === 'str' ? v.v : null; };
    const info = { filter: await name(d, 'Filter'), subFilter: await name(d, 'SubFilter'), v: (await num('V')) ?? 0, r: await num('R'), length: await num('Length'), p: await num('P'),
      o: await bytes('O'), u: await bytes('U'), oe: await bytes('OE'), ue: await bytes('UE'), perms: await bytes('Perms') };
    const em = await val('EncryptMetadata');
    info.encryptMetadata = !(em.t === 'bool' && em.v === false);
    const cf = await val('CF');
    info.methods = [];
    for (const k of ['StmF', 'StrF']) {
      const f = (await name(d, k)) || 'Identity';
      if (f === 'Identity') { info.methods.push('None'); continue; }
      const fd = cf.t === 'dict' ? await this.resolve(get(cf, f)) : NULL;
      info.methods.push(fd.t === 'dict' ? (await name(fd, 'CFM')) || 'None' : `missing filter ${f}`);
      if (fd.t === 'dict' && info.length == null && info.v === 4) { const l = await this.resolve(get(fd, 'Length')); if (l.t === 'num') info.length = l.v < 40 ? l.v * 8 : l.v; }
    }
    const ids = await this.resolve(this.idVal);
    const id0 = ids.t === 'arr' && ids.v.length ? await this.resolve(ids.v[0]) : NULL;
    info.id0 = id0.t === 'str' ? id0.v : null;
    const c = classify(info);
    if (c.kind !== 'standard' && c.kind !== 'standard-aes256') throw new ReadError('encryption', { why: c.kind });
    let key;
    if (c.kind === 'standard') {
      if (!opensWithoutPassword(info, c)) throw new ReadError('password');
      // Algorithm 2 of ISO 32000-1 (7.6.3.3) with the empty password: the file key
      const p = info.p >>> 0, pad = Uint8Array.of(0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a);
      const parts = [pad, info.o.subarray(0, 32), Uint8Array.of(p & 255, (p >>> 8) & 255, (p >>> 16) & 255, (p >>> 24) & 255), info.id0];
      if (info.r >= 4 && !info.encryptMetadata) parts.push(Uint8Array.of(255, 255, 255, 255));
      const n = info.r === 2 ? 5 : c.bits / 8;
      let h = md5(concat(parts));
      if (info.r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
      key = h.subarray(0, n);
    } else {
      const k = await aes256Key(info, '');
      if (!k) throw new ReadError('password');
      if (!(await permsMatch(info, k.key))) throw new ReadError('encryption', { why: 'tampered' });
      key = k.key;
    }
    if (!permissions(info).copying) throw new ReadError('no-copy');
    const method = (m) => (m === 'AESV2' || m === 'AESV3' || m === 'None' ? m : 'V2');
    const [stm, str] = info.v === 4 || info.v === 5 ? info.methods.map(method) : ['V2', 'V2'];
    this.crypt = { key, stmM: stm, strM: str, encryptNum };
    this.cache = new Map(); this.stmCache = new Map(); this.decrypted = new Set(); this.optCache = new Map(); // (nothing read so far is kept undecrypted)
  }
}

// ---------- the form ----------
const FF = { radio: 1 << 15, push: 1 << 16, combo: 1 << 17, multi: 1 << 21, multiline: 1 << 12, password: 1 << 13 };
// what each kind of field is called in the table
export const KIND = { text: 'Text', check: 'Check box', radio: 'Radio buttons', combo: 'Drop-down', list: 'List', sig: 'Signature', other: 'No type', xfa: 'XFA data' };

// What the reader gives (no error):
//   { pages, fields: [{ name, kind, value, shown, page, flags }], counts, xfa, xfaDynamic, xfaData, fromXfa, form, repaired,
//     encrypted }
//   xfaData: what became of the XFA form's data (src/pdf-forms-xfa.js): '' (no XFA), 'read', 'none' (no data or no value
//     in it), 'damaged' (its XML is not well formed, or its stream could not be unpacked), 'too-large' (over xfaChars,
//     xfaNodes or xfaDepth, or its values over fields, text, partName, fullName or names, or its streams over unpacked)
//   fromXfa: the fields are the XFA data's values (kind 'xfa', page ''): the file has no AcroForm field with a value
//     (an XFA-only form); else the fields are the AcroForm ones and each one the data holds another value for is flagged
//   value: the text written in the cell; shown: for a choice, the text the list shows for it when that differs (else '')
//   flags (per field): 'as-differs' (a box's shown state is not its stored value; the stored one is used),
//     'from-appearance' (no stored value; the box's shown state is used), 'rich-only' (only rich text: its text),
//     'from-index' (a choice with no stored value: the chosen positions /I), 'shown-differs' (a choice stores a value
//     the list shows as other text), 'same-name-differs' (fields of the same name hold different values: the first
//     one's), 'formatted' (a format or keystroke script shows the value its own way), 'odd-text' (a text string that
//     could not be read whole), 'unnamed' (no name: called "(no name N)"), 'xfa-differs' (the XFA data holds another
//     value for this AcroForm field)
//   counts: pushButtons, orphanWidgets (form boxes on pages that no field of the form names), loops (fields reached
//     twice in the tree, read once), text (bytes of value text read: for the limit), xfaUnmatched (AcroForm fields not
//     compared with the XFA data: no single value under the same name there, or a check box, radio button, drop-down
//     or list value that cannot be told apart without the form's template), xfaMixed (text in the XFA data beside elements, not a
//     value: not read), xfaRenamed (XFA values whose name came out the same as another's: named with (2), (3)…)
// keepXfa: also { xfaValues: [{ name, value }] }, the XFA data's values whatever the fields are (for the tests)
export async function readForm(bytes, { limits = LIMITS, onProgress = null, keepXfa = false } = {}) {
  if (!(bytes instanceof Uint8Array)) return { error: { code: 'damaged' } };
  if (!bytes.length) return { error: { code: 'empty' } };
  if (bytes.length > limits.bytes) return { error: { code: 'too-large', limit: limits.bytes } };
  const head = indexOfBytes(bytes, te.encode('%PDF-'), 0, 1024);
  if (head < 0) return { error: { code: 'not-pdf' } };
  const budget = tally({ names: { limit: limits.names, code: 'names-too-long' }, text: { limit: limits.text, code: 'text-too-long' }, unpacked: { limit: limits.unpacked, code: 'unpacked-too-large' }, parts: { limit: limits.parts, code: 'too-many-parts' }, choices: { limit: limits.choices, code: 'too-many-choices' } });
  const doc = new FormDoc(head ? bytes.subarray(head) : bytes, limits, budget);
  try {
    await doc.open();
    let r;
    try { r = await readFields(doc, limits, budget, onProgress, keepXfa); } catch (e) {
      // an object the cross-reference names is not where it says: read again from the objects found in the bytes
      if (doc.repaired || !(e instanceof PdfError) || !/^(xref|object-broken|dangling|stream-length)/.test(e.code)) throw e;
      await doc.rebuild();
      await doc.setUpCrypt();
      if (doc.crypt) await doc.indexObjStms();
      r = await readFields(doc, limits, budget, onProgress, keepXfa);
    }
    // a damaged file whose fields could not be found is not said to have none (it may be cut before them), and a file
    // without a page is not a whole PDF
    if (!r.pages || (doc.repaired && !r.fields.length)) return { error: { code: 'damaged' } };
    // A file taken as not encrypted whose field names read as encrypted bytes: its protection information may have been
    // cut off or removed, so whether it forbids copying cannot be checked; not read. Measured on 2026-12-03 (research
    // SOURCES.md): every name of 322 files that are not encrypted or were decrypted (19,680 names, 17,707 text values)
    // is free of these characters; every one of 41 cut or gutted copy-forbidden files that got past the checks above
    // has one. Found by searching: one such name or text value is enough; read whole: one such name, or half the text
    // values or more (in four gutted files, one name of three held them: half the names was not enough).
    if (!doc.crypt && r.fields.length && looksEncrypted(r.fields, doc.repaired)) return { error: { code: 'unverifiable', why: 'names' } };
    r.repaired = doc.repaired;
    r.encrypted = !!doc.crypt;
    r.counts.text = budget.used('text');
    return r;
  } catch (e) {
    if (e instanceof ReadError) return { error: { ...e.info, code: e.code, limit: e.info.limit ?? (e.code === 'text-too-long' ? limits.text : undefined) } };
    if (e instanceof LimitError) return { error: { code: e.code, limit: e.info.limit } };
    if (e instanceof PdfError) {
      if (e.code === 'too-large') return { error: { code: 'text-too-long', limit: limits.text } }; // (a string over the parser's own limit; the file's size was checked above)
      if (e.code === 'too-many-fields') return { error: { code: 'too-many-fields', limit: limits.fields } };
      if (e.code === 'too-many-objects') return { error: { code: 'too-many-parts', limit: limits.objects } };
      if (e.code === 'stream-too-large') return { error: { code: 'unpacked-too-large', limit: limits.unpacked } };
      return { error: { code: 'damaged' } };
    }
    if (e instanceof RangeError) return { error: { code: 'memory' } };
    return { error: { code: 'damaged' } };
  }
}

// characters that the name or text of a real form does not hold and decrypted bytes read as text often do: C0 controls
// (in names also tab, CR and LF), the three codes PDFDocEncoding leaves undefined, U+FFFD
const BAD_NAME = /[\u0000-\u001f\u007f\u009f\u00ad\ufffd]/, BAD_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u009f\u00ad\ufffd]/;
export function looksEncrypted(fields, repaired) {
  const named = fields.filter((f) => !f.flags.includes('unnamed'));
  const badNames = named.filter((f) => BAD_NAME.test(f.name)).length;
  const texts = fields.filter((f) => f.kind === 'text' && f.value !== ''), badTexts = texts.filter((f) => BAD_TEXT.test(f.value)).length;
  if (repaired) return badNames > 0 || badTexts > 0;
  // (read whole: a text value alone may hold a stray control character, such as a line break pasted from a word
  // processor; a name does not: none of the 19,680 measured)
  return badNames > 0 || (texts.length > 0 && badTexts * 2 >= texts.length);
}

async function readFields(doc, limits, budget, onProgress, keepXfa) {
  const root = await doc.resolve(doc.rootRef);
  if (root.t !== 'dict') throw new ReadError('damaged');
  const tell = (x) => { if (onProgress) onProgress(x); };
  // pages: how many, and on which page each annotation is (by object number; the first page that lists it)
  const pageOf = new Map(), seenNodes = new Set();
  let pages = 0, widgetsOnPages = 0;
  const widgetRefs = new Set();
  const visitPages = async (ref, depth) => {
    if (depth > limits.depth) throw new ReadError('too-deep', { limit: limits.depth }); // (said, not left out quietly)
    if (!ref || ref.t !== 'ref' || seenNodes.has(ref.n)) return;
    seenNodes.add(ref.n);
    const node = await doc.resolve(ref);
    if (node.t !== 'dict') return;
    const kids = await doc.resolve(get(node, 'Kids'));
    if (isName(get(node, 'Type'), 'Pages') || (!isName(get(node, 'Type'), 'Page') && kids.t === 'arr')) {
      if (kids.t === 'arr') for (const k of kids.v) await visitPages(k, depth + 1);
      return;
    }
    if (++pages > limits.pages) throw new ReadError('too-many-pages', { limit: limits.pages });
    const annots = await doc.resolve(get(node, 'Annots'));
    if (annots.t !== 'arr') return;
    for (const a of annots.v) {
      if (!a || a.t !== 'ref') continue;
      if (!pageOf.has(a.n)) pageOf.set(a.n, pages);
      const ad = await doc.resolve(a);
      if (ad.t === 'dict' && isName(get(ad, 'Subtype'), 'Widget')) { widgetRefs.add(a.n); if (++widgetsOnPages > limits.widgets) throw new ReadError('too-many-fields', { limit: limits.widgets }); }
    }
  };
  await visitPages(get(root, 'Pages'), 0);
  tell({ what: 'pages', pages });

  const counts = { pushButtons: 0, orphanWidgets: 0, loops: 0, xfaUnmatched: 0, xfaMixed: 0, xfaRenamed: 0 };
  const af = await doc.resolve(get(root, 'AcroForm'));
  const nr = await doc.resolve(get(root, 'NeedsRendering'));
  const xfa = af.t === 'dict' && get(af, 'XFA') !== undefined;
  const out = { pages, fields: [], counts, xfa, xfaDynamic: xfa && nr.t === 'bool' && nr.v === true, xfaData: '', fromXfa: false, form: af.t === 'dict' };
  const list = af.t === 'dict' ? await doc.resolve(get(af, 'Fields')) : NULL;
  const reached = new Set(), seen = new Set();
  const terminals = [];
  let unnamed = 0, walked = 0;
  // one field dictionary: its own entries over what it inherits
  const visit = async (ref, up, depth) => {
    if (depth > limits.depth) throw new ReadError('too-deep', { limit: limits.depth });
    if (ref && ref.t === 'ref') { if (seen.has(ref.n)) { counts.loops++; return; } seen.add(ref.n); reached.add(ref.n); }
    const f = await doc.resolve(ref);
    if (f.t !== 'dict') return;
    if (++walked > limits.fields * 4) throw new ReadError('too-many-fields', { limit: limits.fields });
    if ((walked & 255) === 0) tell({ what: 'fields', done: terminals.length });
    const T = get(f, 'T');
    let name = up.name;
    if (T !== undefined) {
      const t = await doc.resolve(T);
      const part = t.t === 'str' ? decodeText(t.v).text : '';
      if (part.length > limits.partName) throw new ReadError('name-too-long', { limit: limits.partName });
      name = up.name === null ? part : up.name + '.' + part;
      if (name.length > limits.fullName) throw new ReadError('name-too-long', { limit: limits.fullName });
    }
    const ftv = await doc.resolve(get(f, 'FT')), ffv = await doc.resolve(get(f, 'Ff'));
    const here = {
      name,
      ft: isName(ftv) ? ftv.v : up.ft,
      ff: isInt(ffv) ? ffv.v >>> 0 : up.ff,
      V: get(f, 'V') !== undefined ? { v: get(f, 'V') } : up.V,
      RV: get(f, 'RV') !== undefined ? get(f, 'RV') : up.RV,
      opt: get(f, 'Opt') !== undefined ? get(f, 'Opt') : up.opt,
      I: get(f, 'I') !== undefined ? get(f, 'I') : up.I,
    };
    const kids = await doc.resolve(get(f, 'Kids'));
    const fieldKids = [], widgetKids = [];
    if (kids.t === 'arr') for (const k of kids.v) {
      const kd = await doc.resolve(k);
      if (kd.t !== 'dict') continue;
      // a kid already reached (this field itself, a parent, or a kid of another field) is a loop: cut there, and the
      // field is kept with its own value (a review of 2026-12-03: a field whose /Kids pointed at itself was lost)
      if (get(kd, 'T') !== undefined) { if (k && k.t === 'ref' && seen.has(k.n)) counts.loops++; else fieldKids.push(k); } else widgetKids.push(k);
    }
    if (fieldKids.length) { for (const k of fieldKids) await visit(k, here, depth + 1); if (!widgetKids.length) return; }
    // a terminal field: this dictionary and the kids without a name of their own (its widgets, or other copies of it)
    const widgets = [];
    const copies = []; // [V entry] of copies that give their own value
    const take = async (r, d, deep) => {
      if (deep > limits.depth) throw new ReadError('too-deep', { limit: limits.depth });
      if (r && r.t === 'ref') { if (r !== ref && seen.has(r.n)) { counts.loops++; return; } seen.add(r.n); reached.add(r.n); }
      const x = r && r.t === 'ref' ? await doc.resolve(r) : r;
      if (!x || x.t !== 'dict') return;
      if (r !== ref && get(x, 'V') !== undefined) copies.push(get(x, 'V'));
      const kk = await doc.resolve(get(x, 'Kids'));
      if (kk.t === 'arr' && kk.v.length) { for (const k of kk.v) { const kd = await doc.resolve(k); if (kd.t === 'dict' && get(kd, 'T') !== undefined) continue; await take(k, null, deep + 1); } if (!isName(get(x, 'Subtype'), 'Widget')) return; }
      widgets.push({ ref: r && r.t === 'ref' ? r.n : -1, d: x });
    };
    await take(ref && ref.t === 'ref' ? ref : f, f, 0);
    if (name === null || name === '') { name = `(no name ${++unnamed})`; here.unnamed = true; }
    budget.add('names', name.length); // (before the field joins the maps keyed by name)
    terminals.push({ ...here, name, f, widgets, copies });
    if (terminals.length > limits.fields) throw new ReadError('too-many-fields', { limit: limits.fields });
  };
  if (list.t === 'arr') for (const r of list.v) await visit(r, { name: null, ft: null, ff: 0, V: null, RV: undefined, opt: undefined, I: undefined }, 0);
  for (const n of widgetRefs) if (!reached.has(n)) counts.orphanWidgets++;

  // values
  const byName = new Map();
  let done = 0;
  for (const t of terminals) {
    if ((++done & 255) === 0) tell({ what: 'values', done, total: terminals.length });
    const field = await valueOf(doc, t, budget, counts);
    if (!field) continue;
    const pages = t.widgets.map((w) => pageOf.get(w.ref)).filter((p) => p !== undefined);
    field.page = pages.length ? Math.min(...pages) : ''; // (the first page in the file, not the first box in /Kids)
    if (t.unnamed) field.flags.push('unnamed');
    const had = byName.get(t.name);
    if (had) { if (had.value !== field.value && !had.flags.includes('same-name-differs')) had.flags.push('same-name-differs'); if (field.page !== '' && (had.page === '' || field.page < had.page)) had.page = field.page; continue; }
    byName.set(t.name, field);
    out.fields.push(field);
  }
  tell({ what: 'values', done: terminals.length, total: terminals.length });
  if (xfa) await withXfa(doc, get(af, 'XFA'), out, limits, budget, tell, keepXfa);
  return out;
}

// ---------- the XFA form's data (src/pdf-forms-xfa.js) ----------
// The text of the XDP document of /XFA: { bytes: [parts], whole } (whole: one stream, the whole document; else the
// preamble, datasets and postamble streams of the array, put together), or null (no datasets). A name given twice in
// the array (a datasets packet split in two) is not joined: the first stream of the name is read, which alone is not
// well-formed XML, so the data is said to be damaged; PDF.js 4.10.38 (_xfaStreams) does not join them either (the last
// stream of a name replaces the earlier ones), and nothing found says such pieces are one packet.
async function xfaParts(doc, entry) {
  const x = await doc.resolve(entry);
  if (x.t === 'stream') return { parts: [x], whole: true };
  if (x.t !== 'arr') return null;
  const by = new Map();
  for (let i = 0; i + 1 < x.v.length; i += 2) {
    const n = await doc.resolve(x.v[i]);
    const label = n.t === 'str' ? decodeText(n.v).text : isName(n) ? nameText(n.v) : '';
    if (!by.has(label)) by.set(label, x.v[i + 1]);
  }
  if (!by.has('datasets')) return null;
  const parts = [];
  for (const k of ['preamble', 'datasets', 'postamble']) {
    if (!by.has(k)) continue;
    const st = await doc.resolve(by.get(k));
    if (st.t === 'stream') parts.push(st); else if (k === 'datasets') return null;
  }
  return { parts, whole: false };
}
async function withXfa(doc, entry, out, limits, budget, tell, keepXfa) {
  let got;
  tell({ what: 'xfa' });
  try {
    const p = await xfaParts(doc, entry);
    if (!p) got = { state: 'none' };
    else {
      const bytes = [];
      for (const st of p.parts) { const info = {}; bytes.push(await doc.streamData(st, false, info)); if (info.incomplete) throw new PdfError('object-broken', 'an XFA stream ends in an error'); }
      const text = decodeXml(concat(bytes));
      got = xfaValues(text, { whole: p.whole, limits: { chars: limits.xfaChars, nodes: limits.xfaNodes, depth: limits.xfaDepth, values: limits.fields, partName: limits.partName, fullName: limits.fullName, names: limits.names }, onStep: (n) => tell({ what: 'fields', done: n }) });
    }
  } catch (e) {
    // over a limit of the file's unpacked bytes while unpacking the XFA streams: the XFA data alone is left out
    if (e instanceof LimitError && e.code === 'unpacked-too-large') got = { state: 'too-large' };
    else if (e instanceof ReadError || e instanceof LimitError || !(e instanceof PdfError)) throw e;
    else got = { state: e.code === 'stream-too-large' ? 'too-large' : 'damaged' };
  }
  out.xfaData = got.state;
  if (got.state !== 'read') return;
  // Over any limit of the file (fields, name lengths, field text, names in all) the XFA data is left out, said in a
  // sentence (xfaData 'too-large'), and the file's AcroForm fields stay read: checked before anything is counted
  const values = got.values, only = !out.fields.length;
  let text = 0, names = 0;
  for (const v of values) {
    if (v.local.length > limits.partName || v.name.length > limits.fullName) { out.xfaData = 'too-large'; return; }
    text += v.value.length; names += v.name.length;
  }
  if (values.length > limits.fields || !budget.fits('text', text) || (only && !budget.fits('names', names))) { out.xfaData = 'too-large'; return; }
  budget.add('text', text);
  out.counts.xfaMixed = got.mixed;
  out.counts.xfaRenamed = got.renamed;
  if (keepXfa) out.xfaValues = values.map((v) => ({ name: v.name, value: v.value }));
  // An XFA-only form: no AcroForm field (or none that holds a value: push buttons only). Its data's values are the fields.
  if (only) {
    budget.add('names', names);
    for (const v of values) out.fields.push({ name: v.name, kind: 'xfa', value: v.value, shown: '', page: '', flags: v.rich ? ['rich-only'] : [] });
    out.fromXfa = out.fields.length > 0;
    return;
  }
  // Both: the AcroForm values stay; each field is compared with the data's value of the same key (its full name with
  // positions) and only when the key is one value's. A field whose key no value has, or two values have, or whose
  // value cannot be told apart without the form's template (valuesDiffer null: check boxes, radio buttons, drop-downs and
  // lists), is
  // counted (xfaUnmatched), not compared. Signatures are not compared.
  const byKey = new Map();
  for (const v of values) byKey.set(v.key, byKey.has(v.key) ? null : v);
  for (const f of out.fields) {
    if (f.kind === 'sig') continue;
    const v = byKey.get(acroKey(f.name));
    const differs = v ? valuesDiffer(f.kind, f.value, v.value, f.shown, f.values) : null;
    if (differs === null) out.counts.xfaUnmatched++;
    else if (differs) f.flags.push('xfa-differs');
  }
}

// the text of a value entry: a string, a name, or (text fields) a stream
async function textOf(doc, v, budget) {
  const x = await doc.resolve(v);
  if (x.t === 'str') { budget.add('text', x.v.length); const d = decodeText(x.v); return { text: d.text, odd: d.odd || !!x.bad }; }
  if (x.t === 'name') { budget.add('text', x.v.length); return { text: nameText(x.v), odd: false }; }
  if (x.t === 'stream') { const data = await doc.streamData(x); budget.add('text', data.length); const d = decodeText(data); return { text: d.text, odd: d.odd }; }
  return null;
}
const lines = (s) => s.replace(/\r\n?/g, '\n');

async function valueOf(doc, t, budget, counts) {
  const flags = [], f = t.f;
  const aa = (d) => doc.resolve(get(d, 'AA'));
  for (const d of [f, ...t.widgets.map((w) => w.d)]) { const a = await aa(d); if (a.t === 'dict' && (get(a, 'F') !== undefined || get(a, 'K') !== undefined)) { flags.push('formatted'); break; } }
  const field = (kind, value, shown = '') => ({ name: t.name, kind, value, shown, flags });
  // copies of the same field that give another value (12.7.3.2 says they shall not)
  if (t.copies.length && t.V && t.ft !== 'Btn') { // (a button's boxes show their state in /AS: some programs copy /V onto each)
    const first = await textOf(doc, t.V.v, budget);
    for (const c of t.copies) { const o = await textOf(doc, c, budget); if (o && first && o.text !== first.text) { flags.push('same-name-differs'); break; } }
  }
  const ft = t.ft;
  if (ft === 'Tx') {
    let v = t.V ? await textOf(doc, t.V.v, budget) : null;
    if (!v && t.RV !== undefined) { const r = await textOf(doc, t.RV, budget); if (r) { v = { text: richText(r.text), odd: r.odd }; flags.push('rich-only'); } }
    if (v && v.odd) flags.push('odd-text');
    return field('text', v ? lines(v.text) : '');
  }
  if (ft === 'Btn') {
    if (t.ff & FF.push) { counts.pushButtons++; return null; }
    budget.add('choices', 1 + t.widgets.length);
    const radio = !!(t.ff & FF.radio);
    const opt = await doc.resolve(t.opt);
    const states = [];
    for (const w of t.widgets) { const as = await doc.resolve(get(w.d, 'AS')); if (isName(as)) states.push(nameText(as.v)); }
    const vv = t.V ? await doc.resolve(t.V.v) : NULL;
    let v;
    if (isName(vv) || vv.t === 'str') {
      // (a state name written as a text string, "/Yes": some programs write it so; the name is meant)
      v = isName(vv) ? nameText(vv.v) : decodeText(vv.v).text.replace(/^\//, '');
      budget.add('text', vv.v.length);
      if (states.length) {
        const on = v !== 'Off' && v !== '';
        const differs = radio ? (on ? !states.includes(v) || states.some((s) => s !== 'Off' && s !== v) : states.some((s) => s !== 'Off')) : (on ? !states.some((s) => s !== 'Off') : states.some((s) => s !== 'Off'));
        if (differs) flags.push('as-differs');
      }
    } else {
      const on = states.find((s) => s !== 'Off');
      if (on !== undefined) { v = on; flags.push('from-appearance'); } else v = 'Off';
    }
    if (v === '') v = 'Off';
    // an /Opt of export values: the state names are positions (0, 1 …) in /Kids (12.7.4.2.3, Table 227)
    if (opt.t === 'arr' && /^\d{1,6}$/.test(v) && Number(v) < opt.v.length) { const o = await textOf(doc, opt.v[Number(v)], budget); if (o) v = o.text; }
    return field(radio ? 'radio' : 'check', v);
  }
  if (ft === 'Ch') {
    // the options of an /Opt are read once and shared by every field that inherits it, with an index from export
    // value to option; each field adds its options and chosen values to the file's choices (counted, not walked)
    let o = t.opt === undefined ? null : doc.optCache.get(t.opt);
    if (t.opt !== undefined && !o) {
      const opt = await doc.resolve(t.opt);
      const list = [], byExp = new Map();
      if (opt.t === 'arr') {
        budget.add('choices', opt.v.length);
        for (const it of opt.v) {
          const x = await doc.resolve(it);
          let item;
          if (x.t === 'arr' && x.v.length >= 2) { const a = await textOf(doc, x.v[0], budget), b = await textOf(doc, x.v[1], budget); item = { exp: a ? a.text : '', shown: b ? b.text : '' }; } else { const a = await textOf(doc, x, budget); const s = a ? a.text : ''; item = { exp: s, shown: s }; }
          list.push(item);
          if (!byExp.has(item.exp)) byExp.set(item.exp, item);
        }
      }
      o = { list, byExp };
      doc.optCache.set(t.opt, o);
    }
    const options = o ? o.list : [];
    const byExp = o ? o.byExp : new Map();
    let chosen = [];
    const vv = t.V ? await doc.resolve(t.V.v) : NULL;
    budget.add('choices', options.length + (vv.t === 'arr' ? vv.v.length : 1));
    if (vv.t === 'arr') { for (const x of vv.v) { const a = await textOf(doc, x, budget); if (a) chosen.push(a.text); } } else if (t.V) { const a = await textOf(doc, t.V.v, budget); if (a) chosen.push(a.text); }
    if (!t.V) {
      const I = await doc.resolve(t.I);
      if (I.t === 'arr') { budget.add('choices', I.v.length); for (const i of I.v) if (isInt(i) && i.v >= 0 && i.v < options.length) chosen.push(options[i.v].exp); if (chosen.length) flags.push('from-index'); }
    }
    let shown = '';
    const sh = chosen.map((c) => { const x = byExp.get(c); return x && x.shown !== c ? x.shown : null; });
    if (sh.some((x) => x !== null)) { shown = chosen.map((c, i) => (sh[i] === null ? c : sh[i])).join('\n'); flags.push('shown-differs'); }
    const f = field(t.ff & FF.combo ? 'combo' : 'list', chosen.join('\n'), shown);
    // the options' export values (the /Opt's own map, shared, not copied), for telling a text shown from a value
    Object.defineProperty(f, 'values', { value: byExp, enumerable: false });
    return f;
  }
  if (ft === 'Sig') {
    const vv = t.V ? await doc.resolve(t.V.v) : NULL;
    // a signature dictionary has its required entries (Table 252: Filter, Contents); whether it is valid is not
    // checked, and the cell says so (the table is read without the page)
    const signed = vv.t === 'dict' && get(vv, 'Filter') !== undefined && get(vv, 'Contents') !== undefined;
    return field('sig', signed ? 'Signed (not verified)' : 'Not signed');
  }
  // no type (a broken form): a value given as text is still shown
  const v = t.V ? await textOf(doc, t.V.v, budget) : null;
  return field('other', v ? lines(v.text) : '');
}
