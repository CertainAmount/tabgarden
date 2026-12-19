// Convert Excel 1904 Date System to 1900: reads which date system a workbook (.xlsx, .xlsm, .xltx, .xltm) counts its
// dates in, counts its date cells and the places a change of system leaves alone, and writes a copy. No DOM here: the
// worker (src/xlsx-date-system-worker.js) and the Node tests (tests/xlsx-date-system.mjs) both use it. The file chosen
// is never changed; the copy is new.
//
//   dateSystem(input, { mode, onProgress }) -> { error: { code, detail } } or the result below
//     mode 'scan'  reads only (what the page shows before anything is written)
//     mode 'shift' 1904 -> 1900 with the dates kept as they look: the workbook's date1904 set to 0, 1,462 added to each
//                  number cell whose number format has a date part, to the stored result of such a formula cell, and to
//                  the limits of date data validation rules written as plain numbers; each chart's own date1904 set to 0
//     mode 'flag'  the setting alone, either way: the workbook's date1904 turned over and each chart's with it; no
//                  value moves, so every date reads 4 years and 1 day later (1904 -> 1900) or earlier (1900 -> 1904)
//   Both writing modes set fullCalcOnLoad="1" on calcPr, so that Excel calculates every formula again when it opens the
//   copy (ECMA-376 calcPr: "whether the application shall perform a full recalculation when the workbook is opened").
//
// Facts this rests on: ECMA-376 Part 1, 18.17.4 (Date Representation): in the 1900 system 1900-01-01 is serial 1, in
// the 1904 system 1904-01-01 is serial 0, and "A serial value outside of the range for its date base system is
// ill-formed"; workbookPr date1904 (ignored when dateCompatibility is 0 or false, ISO/IEC 29500 transitional); a chart
// keeps its own date1904 (21.2.2.38); Microsoft: "The difference between the two date systems is 1,462 days."
//
// How a cell is called a date: by the number format of its style (cellXfs[s] -> numFmtId -> the file's numFmt or the
// built-in code), from the first section of the code: a code with a year, month or day moves; a code with only a time
// of day ('h:mm') or elapsed time ('[h]:mm') does not (adding days to a time would change sums of times). The number is
// added to as text: the whole part gets 1,462 and the fraction (the time of day) is kept character for character, so no
// rounding can move a time. A number written with an exponent is read as a double and written back (counted).
//
// What is keyed: a style by its index into cellXfs (the same in every sheet), a format code by its numFmtId (the file's
// own code first, as Excel reads it, so a file that gives id 14 another code is read by that code), a column by its
// index within one sheet. No text from the file is a key.
//
// The package: the ZIP is read through its central directory (PKWARE APPNOTE.TXT 4.3.12, 4.3.7); parts that are not
// changed are copied as their compressed bytes with the same CRC-32 and sizes; changed parts are deflated again. A
// worksheet is read as a stream, never as one string; only one cell, one rules block or the extension list is held at
// once, each within its limit. (The package reading and writing follow src/xlsx-break.js, written here again so that
// this page does not load that engine.)

import { ReadError, byteSource, entryChunks, entryBytes, crc32 } from './sheet-read/zip.js';
import { parseAttrs, decodeEntities, parseXml, XML_LIMITS } from './sheet-read/xml.js';
import { BUILTIN, compileFormat, formatValue, MAX_SERIAL } from './sheet-read/numfmt.js';
import { LIMITS as BREAK } from './xlsx-break-limits.js';

// The limits: the same values as Break Links in Excel (src/xlsx-break-limits.js, where each is explained): the file,
// ZIP entries, a part held whole, one sheet read as a stream, one cell's XML, one rules block or extension list, depth
// of elements in a held block, characters of one tag.
export const LIMITS = { bytes: BREAK.bytes, entries: BREAK.entries, part: BREAK.part, sheet: BREAK.sheet, cell: BREAK.cell, block: BREAK.block, depth: BREAK.depth, tag: BREAK.tag };
export const SHIFT = 1462;           // days between the two systems
export const EXAMPLES = 8;           // date cells shown before and after (at most PER_SHEET from one sheet)
export const PER_SHEET = 3;
export const PLACES = 20;            // formula cells with a date-sized number, named one by one
const MAX1904 = MAX_SERIAL[1], MAX1900 = MAX_SERIAL[0]; // 9999-12-31 in each system
const COLS = 16384;

export class DateError extends Error { constructor(code, detail = '') { super(detail ? `${code}: ${detail}` : code); this.code = code; this.detail = detail; } }

// ---------- the markup of a part, read as raw text (as src/xlsx-break.js) ----------
function nextMark(s, from, L) {
  const lt = s.indexOf('<', from);
  if (lt < 0) return { k: 'none' };
  const c = s.charCodeAt(lt + 1);
  if (c !== c) return null;
  if (c === 63) { const e = s.indexOf('?>', lt + 2); if (e < 0) { if (s.length - lt > L.tag) throw new DateError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 2 }; }
  if (c === 33) {
    if (s.length - lt < 9 && !s.startsWith('<!--', lt)) return null;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) { if (s.length - lt > L.tag) throw new DateError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) { if (s.length - lt > L.tag) throw new DateError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    throw new DateError('damaged', 'a document type or other <! construct');
  }
  let q = 0, j = lt + 1;
  const n = s.length, stop = Math.min(n, lt + L.tag + 1);
  for (; j < stop; j++) {
    const ch = s.charCodeAt(j);
    if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break; else if (ch === 60) throw new DateError('damaged', '< inside a tag');
  }
  if (j >= stop) { if (stop < n || n - lt > L.tag) throw new DateError('too-big', `tag:${L.tag}`); return null; }
  if (c === 47) return { k: 'close', s: lt, e: j + 1, q: s.slice(lt + 2, j).trim() };
  const empty = s.charCodeAt(j - 1) === 47;
  let k = lt + 1;
  while (k < j) { const ch = s.charCodeAt(k); if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break; k++; }
  const name = s.slice(lt + 1, k);
  if (!name) throw new DateError('damaged', 'tag without a name');
  return { k: empty ? 'empty' : 'open', s: lt, e: j + 1, q: name };
}
const local = (q) => { const i = q.indexOf(':'); return i < 0 ? q : q.slice(i + 1); };
const prefix = (q) => { const i = q.indexOf(':'); return i < 0 ? '' : q.slice(0, i + 1); };

// a held block as a tree of raw spans: { q, name, s, oe (after the opening tag), cs (the closing tag), e, kids, empty }
export function tree(raw, L = LIMITS) {
  const root = { kids: [] }, stack = [root];
  let pos = 0;
  for (;;) {
    const m = nextMark(raw, pos, L);
    if (m === null) throw new DateError('damaged', 'cut off');
    if (m.k === 'none') break;
    pos = m.e;
    if (m.k === 'skip') continue;
    const top = stack[stack.length - 1];
    if (m.k === 'close') {
      if (stack.length < 2 || top.q !== m.q) throw new DateError('damaged', `</${m.q}> does not close <${top.q || ''}>`);
      top.cs = m.s; top.e = m.e; stack.pop(); continue;
    }
    const node = { q: m.q, name: local(m.q), s: m.s, oe: m.e, cs: m.e, e: m.e, kids: [], empty: m.k === 'empty' };
    top.kids.push(node);
    if (m.k === 'open') { if (stack.length > L.depth) throw new DateError('too-big', `depth:${L.depth}`); stack.push(node); }
  }
  if (stack.length > 1) throw new DateError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  return root;
}
const kid = (node, name) => node.kids.find((k) => k.name === name) || null;
const tagBody = (raw, node) => raw.slice(node.s + 1 + node.q.length, node.oe - (node.empty ? 2 : 1));
const attrsOf = (raw, node) => wrapXml(() => parseAttrs(tagBody(raw, node), XML_LIMITS));
const wrapXml = (f) => { try { return f(); } catch (err) { if (err instanceof ReadError) throw new DateError(err.code === 'too-big' ? 'too-big' : 'damaged', err.code === 'too-big' ? `attrs:${XML_LIMITS.attrs}` : err.why); throw err; } };
// the text of an element without child elements (null when it has some): entities read, CDATA taken as written
function textOf(raw, node) {
  if (node.empty) return '';
  if (node.kids.length) return null;
  const t = raw.slice(node.oe, node.cs);
  if (t.indexOf('<') < 0) return wrapXml(() => decodeEntities(t));
  let out = '', p = 0;
  for (;;) {
    const a = t.indexOf('<![CDATA[', p);
    if (a < 0) return out + wrapXml(() => decodeEntities(t.slice(p)));
    out += wrapXml(() => decodeEntities(t.slice(p, a)));
    const b = t.indexOf(']]>', a + 9);
    if (b < 0) return null;
    out += t.slice(a + 9, b); p = b + 3;
  }
}
// an attribute's value in an opening tag set (added before the end of the tag when it is not there)
const ATTR = /([^\s=/>]+)\s*=\s*(?:"[^"]*"|'[^']*')/y;
export function setAttr(tag, name, value) {
  let p = tag.search(/\s/);
  if (p >= 0) for (;;) {
    while (p < tag.length && /\s/.test(tag[p])) p++;
    ATTR.lastIndex = p;
    const m = ATTR.exec(tag);
    if (!m) break;
    if (m[1] === name) { const v = m[0].slice(m[0].indexOf('=') + 1).trim(); const at = m.index + m[0].length - v.length; return tag.slice(0, at) + `"${value}"` + tag.slice(m.index + m[0].length); }
    p = ATTR.lastIndex;
  }
  const end = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
  let k = end;
  while (k > 0 && /\s/.test(tag[k - 1])) k--;
  return `${tag.slice(0, k)} ${name}="${value}"${tag.slice(end)}`;
}
// XML Schema boolean, and the on/off of the first edition of ECMA-376
const TRUE = (v) => v === '1' || v === 'true' || v === 'on';
const FALSE = (v) => v === '0' || v === 'false' || v === 'off';

// ---------- numbers ----------
// a stored number with 1,462 added: { text, float } or null when it is not a number this page moves. The whole part is
// added to as digits and the fraction kept as written (39267.604166666664 -> 40729.604166666664); a number with an
// exponent or a sign is read as a double and written in its shortest form (float: true).
const PLAIN = /^(\d*)(\.\d*)?$/;
const DOUBLE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function shifted(text, days = SHIFT) {
  const t = text.trim();
  const m = PLAIN.exec(t);
  if (m && (m[1] || (m[2] && m[2].length > 1))) {
    const whole = m[1] ? Number(m[1]) : 0;
    return { text: String(whole + days) + (m[2] || ''), float: false };
  }
  if (!DOUBLE.test(t)) return null;
  const x = Number(t) + days;
  return { text: String(x).replace(/e\+?/, 'E'), float: true };
}
const valueOf = (text) => { const t = text.trim(); return DOUBLE.test(t) ? Number(t) : NaN; };

// the numbers in a formula that could be a date: a number written in the formula (outside text in quotes, quoted sheet
// names, brackets, cell and row references and names) whose whole part is from 1,462 to 2,958,465, but not the year
// of DATE(year, …). One pass: a long formula costs its length.
const NAME_CH = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 92 || c === 63 || c === 36 || c >= 128;
const DIGIT = (c) => c >= 48 && c <= 57;
export function dateNumbers(f) {
  const len = f.length;
  let n = 0, i = 0;
  // the last two tokens: their kind ('word', '(', ':', '!', 'other') and, for a word, its text (upper case, 8 characters)
  let last = 'other', lastWord = '', before = 'other', beforeWord = '';
  const tok = (kind, word = '') => { before = last; beforeWord = lastWord; last = kind; lastWord = word; };
  while (i < len) {
    const c = f.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue; }
    if (c === 34 || c === 39) { const q = c; i++; while (i < len) { if (f.charCodeAt(i) === q) { if (f.charCodeAt(i + 1) === q) { i += 2; continue; } break; } i++; } i++; tok('other'); continue; }
    if (c === 91) { let d = 1; i++; while (i < len && d) { const x = f.charCodeAt(i); if (x === 91) d++; else if (x === 93) d--; i++; } tok('other'); continue; }
    const number = DIGIT(c) || (c === 46 && DIGIT(f.charCodeAt(i + 1)));
    if (!number && NAME_CH(c)) {
      let j = i + 1;
      while (j < len && NAME_CH(f.charCodeAt(j))) j++;
      tok('word', f.slice(i, Math.min(j, i + 8)).toUpperCase()); i = j; continue;
    }
    if (number) {
      let j = i;
      while (j < len && DIGIT(f.charCodeAt(j))) j++;
      if (f.charCodeAt(j) === 46) { j++; while (j < len && DIGIT(f.charCodeAt(j))) j++; }
      if ((f.charCodeAt(j) | 32) === 101) { let k = j + 1; if (f.charCodeAt(k) === 43 || f.charCodeAt(k) === 45) k++; if (DIGIT(f.charCodeAt(k))) { j = k; while (j < len && DIGIT(f.charCodeAt(j))) j++; } }
      let k = j;
      while (k < len && f.charCodeAt(k) === 32) k++;
      const rows = last === ':' || last === '!' || f.charCodeAt(k) === 58; // 1:5, Sheet1!1:1
      const year = last === '(' && before === 'word' && beforeWord === 'DATE';
      if (!rows && !year) { const v = Math.floor(Number(f.slice(i, j))); if (v >= SHIFT && v <= MAX1900) n++; }
      tok('other'); i = j; continue;
    }
    tok(c === 40 ? '(' : c === 58 ? ':' : c === 33 ? '!' : 'other'); i++;
  }
  return n;
}

// ---------- number formats ----------
// what the first section of a format code holds: 'date' (a year, month or day), 'time' (a time of day only), 'elapsed'
// ([h], [m], [s]) or 'number'
const kinds = new Map();
// the first section of a format code, without text in quotes, escaped characters and [brackets]
function firstSection(code) {
  let out = '', q = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '"') q = !q;
    else if (q) continue;
    else if (c === ';') break;
    else if (c === '\\' || c === '_' || c === '*') i++;
    else if (c === '[') { const j = code.indexOf(']', i); i = j < 0 ? code.length : j; }
    else out += c;
  }
  return out;
}
export function formatKind(code) {
  if (code == null) return 'unknown';
  let k = kinds.get(code);
  if (k) return k;
  let toks = [];
  try { const f = compileFormat(code); toks = f.nums.length ? f.nums[0].toks : []; } catch { toks = []; }
  if (toks.some((t) => t.k === 'abs')) k = 'elapsed';
  else if (toks.some((t) => t.k === 'date' && (t.u === 'y' || t.u === 'm' || t.u === 'd'))) k = 'date';
  else if (toks.some((t) => (t.k === 'date' && (t.u === 'h' || t.u === 'M' || t.u === 's')) || t.k === 'ampm')) k = 'time';
  else k = /general/i.test(firstSection(code)) ? 'general' : 'number'; // [Blue]General, General;yyyy: General in the first section
  if (kinds.size > 4000) kinds.clear();
  kinds.set(code, k);
  return k;
}
const KIND_NO = { number: 0, date: 1, time: 2, elapsed: 3, general: 4, unknown: 5, locale: 6 };
// The built-in ids 27 to 36 and 50 to 58 have no code in the shared table: ECMA-376 Part 1 §18.8.30 (numFmt) gives
// their codes per language (Chinese traditional and simplified, Japanese, Korean), and a file that uses one often has
// no numFmt for it. Read from that table: in all four languages a date — 27 to 31, 36, 50, 51, 54, 57, 58 (moved; shown
// here as yyyy-mm-dd, as the page says); a time of day — 32, 33; a time in one or both Chinese columns and a date in the
// Japanese and Korean ones — 34, 35, 52, 53, 55, 56 (not moved, counted: which one depends on Excel's language).
export const LOCALE_DATE = new Set([27, 28, 29, 30, 31, 36, 50, 51, 54, 57, 58]);
export const LOCALE_TIME = { 32: 'h:mm', 33: 'h:mm:ss' };
export const LOCALE_SPLIT = new Set([34, 35, 52, 53, 55, 56]);
const LOCALE_SHOWN = 'yyyy-mm-dd';
// a first section with a condition ([<1], [>=100]): the kind is read from that section only
const CONDITION = /^(?:\s*\[[^\]]*\])*?\s*\[(?:<|>|=|<=|>=|<>)[^\]]*\]/;

// ---------- the ZIP package (as src/xlsx-break.js) ----------
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
async function readDirectory(src, L) {
  const size = src.size;
  if (size < 22) throw new DateError('damaged', 'too short for a ZIP');
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + u16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new DateError('damaged', 'no end of central directory');
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) throw new DateError('zip64');
  const count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (u16(tail, e + 4) !== 0 || u16(tail, e + 6) !== 0) throw new DateError('damaged', 'split ZIP');
  if (count > L.entries) throw new DateError('too-big', `entries:${L.entries}`);
  if (cdOff + cdSize > size - tailLen + e) throw new DateError('damaged', 'central directory outside the file');
  const cd = await src.read(cdOff, cdSize);
  const list = [], byName = new Map(), dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new DateError('damaged', 'central directory entry');
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new DateError('damaged', 'central directory entry cut');
    const x = {
      made: u16(cd, p + 4), need: u16(cd, p + 6), flags: u16(cd, p + 8), method: u16(cd, p + 10), time: u16(cd, p + 12), date: u16(cd, p + 14),
      crc: u32(cd, p + 16), csize: u32(cd, p + 20), usize: u32(cd, p + 24), inAttr: u16(cd, p + 36), exAttr: u32(cd, p + 38), lho: u32(cd, p + 42),
      raw: cd.slice(p + 46, p + 46 + nlen),
    };
    if (x.csize === 0xffffffff || x.usize === 0xffffffff || x.lho === 0xffffffff) throw new DateError('zip64');
    if (x.flags & 1) throw new DateError('encrypted');
    x.name = dec.decode(x.raw).replace(/\\/g, '/').replace(/^\/+/, '');
    p += 46 + nlen + xlen + clen;
    const key = x.name.toLowerCase();
    if (byName.has(key)) throw new DateError('damaged', 'the same part twice');
    byName.set(key, x);
    list.push(x);
  }
  return { list, byName };
}
async function dataStart(src, x) {
  if (x.lho + 30 > src.size) throw new DateError('damaged', 'local header outside the file');
  const h = await src.read(x.lho, 30);
  if (u32(h, 0) !== 0x04034b50) throw new DateError('damaged', 'local header');
  const start = x.lho + 30 + u16(h, 26) + u16(h, 28);
  if (start + x.csize > src.size) throw new DateError('damaged', 'entry runs past the end of the file');
  return start;
}
const asEntry = (x) => ({ name: x.name, flags: x.flags, method: x.method, crc: x.crc, csize: x.csize, usize: x.usize, lho: x.lho });
const wrapRead = (err, what, max) => (err instanceof ReadError ? new DateError(err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', err.code === 'too-big' ? `${what}:${max}` : err.why) : err);
async function partBytes(src, x, L) {
  if (x.usize > L.part) throw new DateError('too-big', `part:${L.part}`);
  try { return await entryBytes(src, asEntry(x), L.part); } catch (err) { throw wrapRead(err, 'part', L.part); }
}
async function partText(src, x, L) {
  const b = await partBytes(src, x, L);
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) throw new DateError('utf16', x.name);
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);
}
// a deflater fed text: { push(text), end() -> { data, crc, usize } }; text is encoded about 1 MiB at a time
function deflater() {
  const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter();
  const done = new Response(cs.readable).arrayBuffer();
  const enc = new TextEncoder();
  let crc = 0, usize = 0, batch = [], size = 0;
  const flush = async () => { if (!batch.length) return; const b = enc.encode(batch.length === 1 ? batch[0] : batch.join('')); batch = []; size = 0; crc = crc32(crc, b); usize += b.length; await w.write(b); };
  return {
    async push(t) { if (!t) return; batch.push(t); size += t.length; if (size >= 1048576) await flush(); },
    async end() { await flush(); await w.close(); return { data: new Uint8Array(await done), crc, usize }; },
    async drop() { try { await w.abort(); } catch { /* gone */ } },
  };
}
const deflateText = async (t) => { const d = deflater(); await d.push(t); return d.end(); };
// the new package: replaced parts (Map lower name -> { data, crc, usize }) deflated, every other part copied: its
// compressed bytes, CRC-32, sizes, time and attributes (a Blob slice when the file is a Blob)
async function writePackage(src, input, dir, replaced) {
  const parts = [], central = [];
  let off = 0, small = [], smallLen = 0;
  const flushSmall = () => { if (!small.length) return; const u = new Uint8Array(smallLen); let o = 0; for (const s of small) { u.set(s, o); o += s.length; } parts.push(u); small = []; smallLen = 0; };
  const keep = (b) => { if (b instanceof Uint8Array && b.length < 65536) { small.push(b); smallLen += b.length; if (smallLen >= 4194304) flushSmall(); } else { flushSmall(); parts.push(b); } off += b instanceof Uint8Array ? b.length : b.size; };
  const isBlob = !(input instanceof Uint8Array) && !(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input);
  for (const x of dir.list) {
    const lho = off;
    let crc = x.crc, csize = x.csize, usize = x.usize, method = x.method, data;
    const now = replaced.get(x.name.toLowerCase());
    if (now) { data = now.data; crc = now.crc; csize = data.length; usize = now.usize; method = 8; }
    else {
      const at = await dataStart(src, x);
      if (isBlob && csize >= 65536) data = input.slice(at, at + csize);
      else { data = csize ? await src.read(at, csize) : new Uint8Array(0); if (data.length !== csize) throw new DateError('damaged', 'entry cut'); data = data.slice(); }
    }
    const flags = x.flags & ~8 & 0xffff;
    const need = Math.max(20, x.need & 0xff) | (x.need & 0xff00);
    const h = new Uint8Array(30 + x.raw.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, need, true); v.setUint16(6, flags, true); v.setUint16(8, method, true);
    v.setUint16(10, x.time, true); v.setUint16(12, x.date, true); v.setUint32(14, crc, true); v.setUint32(18, csize, true); v.setUint32(22, usize, true);
    v.setUint16(26, x.raw.length, true); v.setUint16(28, 0, true); h.set(x.raw, 30);
    keep(h); keep(data);
    if (off > 0xfffffffe) throw new DateError('too-big', `bytes:${LIMITS.bytes}`);
    const c = new Uint8Array(46 + x.raw.length), w = new DataView(c.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint16(4, x.made, true); w.setUint16(6, need, true); w.setUint16(8, flags, true); w.setUint16(10, method, true);
    w.setUint16(12, x.time, true); w.setUint16(14, x.date, true); w.setUint32(16, crc, true); w.setUint32(20, csize, true); w.setUint32(24, usize, true);
    w.setUint16(28, x.raw.length, true); w.setUint16(36, x.inAttr, true); w.setUint32(38, x.exAttr, true); w.setUint32(42, lho, true); c.set(x.raw, 46);
    central.push(c);
  }
  const cdOff = off;
  for (const c of central) keep(c);
  const end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, central.length, true); v.setUint16(10, central.length, true);
  v.setUint32(12, off - cdOff, true); v.setUint32(16, cdOff, true);
  keep(end);
  flushSmall();
  return new Blob(parts, { type: 'application/octet-stream' });
}

// ---------- package paths ----------
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const typeOf = (t) => String(t || '').replace(/^.*\//, '');
async function rels(src, dir, part, L) {
  const x = dir.byName.get(relsOf(part).toLowerCase());
  if (!x) return [];
  const raw = await partText(src, x, L), top = tree(raw, L).kids[0], list = [];
  if (top) for (const n of top.kids) if (n.name === 'Relationship') {
    const a = attrsOf(raw, n), external = a.TargetMode === 'External';
    list.push({ id: a.Id, type: typeOf(a.Type), path: external ? null : partPath(part, a.Target) });
  }
  return list;
}

// ---------- what is counted ----------
// Every count is said on the page (src/tools/convert-excel-1904-date-system-to-1900.js) when it is not 0.
//   dates: number cells under a date format, in range (moved in mode shift); dateSheets: sheets that have one;
//   formulaResults: of them, formula cells (their stored result moved); viaDouble: of them, numbers with an exponent or
//   a sign, read as a double;
//   timeOnly, elapsed: number cells under a time-of-day or elapsed-time format (not moved);
//   outOfRange: date cells whose number is negative or past 9999-12-31 of the workbook's system (not moved);
//   badNumbers: date cells whose stored value is not a number; textDates: text cells under a date format;
//   isoDates: cells stored as ISO 8601 text (t="d"), read the same in both systems; unknownFormat: number cells whose
//   style names a format id with no code in the file (not moved); badStyle: cells whose style is not in the file;
//   generalNear: General number cells from 1 to 2,958,465 in a column that also has date cells (not moved);
//   formulaNumbers: formula cells with a date-sized number written in them (places: the first PLACES);
//   names: defined names with one; validationMoved: date validation limits written as numbers (moved);
//   validationFormulas: date validation limits written as formulas (left); formatRules: conditional formatting rules
//   with a date-sized number; filters: filter conditions with one (sheets and tables);
//   validationOddNumbers: date validation limits written as a number with an exponent, a sign or a point at its end
//   (left); localeDates: of the dates, cells under a built-in language date format with no code in the file (moved);
//   localeSplit: number cells under a built-in format that is a time in some languages and a date in others
//   (left); conditionFormats: of the dates, cells whose format's first section has a condition ([<1]): its kind is
//   read from that section only;
//   charts, chartsFlagged (their date1904 written), chartsNoFlag (no date1904 element), chartsDateAxis;
//   pivotCaches, sparklineDates (sparkline groups on a date axis), slicers (slicer and timeline caches),
//   externalLinks, connections, queryTables; overMax1904: date cells past 9999-12-31 of the 1904 system, which the
//   setting alone would push out of range (1900 workbooks)
export const newCounts = () => ({
  dates: 0, dateSheets: 0, formulaResults: 0, viaDouble: 0,
  timeOnly: 0, elapsed: 0, outOfRange: 0, badNumbers: 0, textDates: 0, isoDates: 0, unknownFormat: 0, badStyle: 0, generalNear: 0,
  formulaNumbers: 0, names: 0, validationMoved: 0, validationFormulas: 0, validationOddNumbers: 0, formatRules: 0, filters: 0,
  localeDates: 0, localeSplit: 0, conditionFormats: 0,
  charts: 0, chartsFlagged: 0, chartsNoFlag: 0, chartsDateAxis: 0, pivotCaches: 0, sparklineDates: 0, slicers: 0,
  externalLinks: 0, connections: 0, queryTables: 0, overMax1904: 0,
});

const CT = {
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  pivot: 'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml',
  table: 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml',
  link: 'application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml',
  conn: 'application/vnd.openxmlformats-officedocument.spreadsheetml.connections+xml',
  query: 'application/vnd.openxmlformats-officedocument.spreadsheetml.queryTable+xml',
};
const MAIN = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'xltx',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'xlsm',
  'application/vnd.ms-excel.template.macroEnabled.main+xml': 'xltm',
};
export const MODES = ['scan', 'shift', 'flag'];

export async function dateSystem(input, { mode = 'scan', onProgress = null, limits = LIMITS } = {}) {
  const L = { ...LIMITS, ...limits };
  try {
    if (!MODES.includes(mode)) throw new DateError('bad-input', 'mode');
    return await run(input, mode, onProgress, L);
  } catch (err) {
    if (err instanceof DateError) return { error: { code: err.code, detail: err.detail } };
    if (err instanceof ReadError) return { error: { code: err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', detail: err.why } };
    if (err instanceof RangeError) return { error: { code: 'memory', detail: String(err.message) } };
    if (err && err.name === 'NotReadableError') return { error: { code: 'unreadable', detail: String(err.message) } };
    return { error: { code: 'damaged', detail: String(err && err.message || err) } };
  }
}

// a file that is not a ZIP: a compound file (a password to open, or an .xls), XML Spreadsheet 2003, a web page
async function notZip(src, head) {
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    try {
      const { openCfb } = await import('./sheet-read/cfb.js');
      const names = new Set((await openCfb(src, {})).streams.keys());
      if ((names.has('encryptioninfo') && names.has('encryptedpackage')) || [...names].some((n) => n.startsWith('\u0006dataspaces/'))) return new DateError('encrypted');
      if (names.has('workbook') || names.has('book')) return new DateError('xls');
      return new DateError('not-zip');
    } catch (e) {
      if (e instanceof ReadError && e.code === 'too-big') return new DateError('xls');
      return new DateError('damaged', String(e && e.message || e));
    }
  }
  const t = new TextDecoder().decode(head).replace(/^﻿/, '').trimStart().toLowerCase();
  if (/^<\?xml/.test(t) && /urn:schemas-microsoft-com:office:spreadsheet/.test(t)) return new DateError('xml2003');
  if (/^<(!doctype html|html|table|meta)/.test(t)) return new DateError('html');
  return new DateError('not-zip');
}

async function run(input, mode, onProgress, L) {
  let src;
  try { src = byteSource(input); } catch { throw new DateError('unreadable'); }
  if (!src.size) throw new DateError('empty');
  if (src.size > L.bytes) throw new DateError('too-big', `bytes:${L.bytes}`);
  const head = await src.read(0, Math.min(src.size, 512));
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) throw await notZip(src, head);
  const dir = await readDirectory(src, L);
  const has = (n) => dir.byName.has(n.toLowerCase());
  const get = (n) => dir.byName.get(n.toLowerCase());
  if (has('xl/workbook.bin')) throw new DateError('xlsb');
  if (has('mimetype') && has('content.xml')) throw new DateError('ods');
  const say = (p) => { if (onProgress) onProgress(p); };
  const counts = newCounts();

  // content types: the main part's kind and the parts counted or changed by their type
  const ctX = get('[Content_Types].xml');
  if (!ctX) throw new DateError(has('word/document.xml') || has('ppt/presentation.xml') ? 'docx' : 'no-workbook');
  const ctRaw = await partText(src, ctX, L), ctTop = tree(ctRaw, L).kids[0];
  const overrides = new Map();
  if (ctTop) for (const n of ctTop.kids) if (n.name === 'Override') { const a = attrsOf(ctRaw, n); if (a.PartName) overrides.set(String(a.PartName).replace(/^\//, '').toLowerCase(), String(a.ContentType || '')); }
  const ofType = (t) => [...overrides].filter(([p, c]) => c === t && dir.byName.has(p)).map(([p]) => dir.byName.get(p));

  // the workbook part
  const rootRels = await rels(src, dir, '', L);
  const mainRel = rootRels.find((r) => r.type === 'officeDocument' && r.path);
  const wbPath = mainRel && has(mainRel.path) ? get(mainRel.path).name : has('xl/workbook.xml') ? get('xl/workbook.xml').name : null;
  if (!wbPath) throw new DateError(has('word/document.xml') || has('ppt/presentation.xml') ? 'docx' : 'no-workbook');
  const mainType = overrides.get(wbPath.toLowerCase()) || '';
  if (/sheet\.binary/i.test(mainType)) throw new DateError('xlsb');
  const format = MAIN[mainType] || 'xlsx';
  const wbRaw = await partText(src, get(wbPath), L);
  const wbTree = tree(wbRaw, L), wb = wbTree.kids.find((k) => k.name === 'workbook');
  if (!wb) throw new DateError('damaged', 'no workbook element');
  const pr = kid(wb, 'workbookPr'), prA = pr ? attrsOf(wbRaw, pr) : {};
  const flag1904 = TRUE(prA.date1904);
  const ignored = FALSE(prA.dateCompatibility); // date1904 "is ignored" when dateCompatibility is 0 or false
  const system = flag1904 && !ignored ? 1904 : 1900;
  const calc = kid(wb, 'calcPr'), calcA = calc ? attrsOf(wbRaw, calc) : {};
  const manual = calcA.calcMode === 'manual';
  const wbRels = await rels(src, dir, wbPath, L);
  const relById = new Map(wbRels.map((r) => [r.id, r]));
  const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
  const sheets = [];
  const sheetsNode = kid(wb, 'sheets');
  if (sheetsNode) for (const n of sheetsNode.kids) if (n.name === 'sheet') {
    const a = attrsOf(wbRaw, n), r = relById.get(idOf(a));
    if (r && r.type === 'worksheet' && r.path && has(r.path)) sheets.push({ name: a.name || '', x: get(r.path) });
  }
  const namesNode = kid(wb, 'definedNames');
  if (namesNode) for (const n of namesNode.kids) if (n.name === 'definedName') { const t = textOf(wbRaw, n); if (t && dateNumbers(t)) counts.names++; }
  const macros = dir.list.some((x) => /vbaproject\.bin$/i.test(x.name));

  // the styles: each cell format's kind of number format (by its index), and its code
  const styleRel = wbRels.find((r) => r.type === 'styles' && r.path && has(r.path));
  const fmts = new Map(), xfFmt = [];
  if (styleRel) {
    const b = await partBytes(src, get(styleRel.path), L);
    // (a numFmt counts only inside styleSheet > numFmts: one inside a differential format (dxfs > dxf, used by
    // conditional formatting) does not define the cells' formats, though it may carry the same id)
    let inXfs = 0, inFmts = 0, depth = 0;
    try {
      parseXml(b, {
        open(n, a) {
          depth++;
          if (n === 'numFmts' && depth === 2) inFmts++;
          else if (n === 'numFmt' && inFmts && depth === 3 && a.numFmtId !== undefined) fmts.set(Number(a.numFmtId), a.formatCode == null ? '' : String(a.formatCode));
          else if (n === 'cellXfs') inXfs++;
          else if (n === 'xf' && inXfs) xfFmt.push(a.numFmtId !== undefined ? Number(a.numFmtId) : 0);
        },
        close(n) { if (n === 'cellXfs') inXfs--; else if (n === 'numFmts' && depth === 2) inFmts--; depth--; },
        text() {},
      });
    } catch (err) { throw wrapRead(err, 'part', L.part); }
  }
  const codeOfFmt = (id) => (fmts.has(id) ? fmts.get(id) : BUILTIN[id] !== undefined ? BUILTIN[id] : LOCALE_DATE.has(id) ? LOCALE_SHOWN : LOCALE_TIME[id] !== undefined ? LOCALE_TIME[id] : null);
  const styleCode = xfFmt.map(codeOfFmt);
  const styleKind = Uint8Array.from(xfFmt, (id, k) => (!fmts.has(id) && BUILTIN[id] === undefined && LOCALE_SPLIT.has(id) ? KIND_NO.locale : KIND_NO[formatKind(styleCode[k])]));
  // per style: 1 a date by the language table above (counted), 2 a first section with a condition (counted)
  const styleNote = Uint8Array.from(xfFmt, (id, k) => (!fmts.has(id) && BUILTIN[id] === undefined && LOCALE_DATE.has(id) ? 1 : CONDITION.test(styleCode[k] || '') ? 2 : 0));

  // the worksheets: read (and written in mode shift)
  const total = sheets.reduce((a, s) => a + s.x.usize, 0);
  let done = 0, base = 0;
  const replaced = new Map();
  const examples = [], places = [];
  const sheetRows = [];
  for (const [k, s] of sheets.entries()) {
    say({ what: mode === 'shift' ? 'write' : 'scan', sheet: k + 1, sheets: sheets.length, done, total });
    const write = mode === 'shift' && system === 1904;
    const d = write ? deflater() : null;
    const st = { changed: 0, dates: 0 };
    const h = sheetHandler(s.name, { system, write, counts, examples, places, styleKind, styleCode, styleNote, st });
    try {
      await readSheet(src, s.x, L, counter((n) => { done += n; say({ what: mode === 'shift' ? 'write' : 'scan', sheet: k + 1, sheets: sheets.length, done, total }); }), h, d);
    } catch (err) { if (d) await d.drop(); throw err; }
    h.end();
    base += s.x.usize; done = base;
    say({ what: mode === 'shift' ? 'write' : 'scan', sheet: k + 1, sheets: sheets.length, done, total });
    if (d) { const z = await d.end(); if (st.changed) replaced.set(s.x.name.toLowerCase(), z); }
    if (st.dates) counts.dateSheets++;
    sheetRows.push({ name: s.name, dates: st.dates });
  }

  // the other parts: charts (changed when writing), the rest counted
  const charts = ofType(CT.chart);
  const to1904 = mode === 'flag' ? system === 1900 : false;
  for (const [k, x] of charts.entries()) {
    say({ what: 'charts', part: k + 1, parts: charts.length });
    const raw = await partText(src, x, L), top = tree(raw, L).kids[0];
    if (!top) continue;
    counts.charts++;
    if (/<(?:[A-Za-z_][\w.-]*:)?dateAx[\s/>]/.test(raw)) counts.chartsDateAxis++;
    const f = kid(top, 'date1904');
    if (!f) counts.chartsNoFlag++;
    if (mode === 'scan') continue;
    const want = mode === 'shift' ? false : to1904;
    let t = null;
    if (f) {
      const a = attrsOf(raw, f), on = a.val === undefined ? true : TRUE(a.val); // CT_Boolean: val defaults to true
      if (on !== want) t = raw.slice(0, f.s) + setAttr(raw.slice(f.s, f.oe), 'val', want ? '1' : '0') + raw.slice(f.oe);
    } else if (want) {
      // date1904 is the first element of chartSpace (ECMA-376 21.2.2.29 CT_ChartSpace)
      t = raw.slice(0, top.oe) + `<${prefix(top.q)}date1904 val="1"/>` + raw.slice(top.oe);
    }
    if (t !== null) { counts.chartsFlagged++; replaced.set(x.name.toLowerCase(), await deflateText(t)); }
  }
  counts.pivotCaches = ofType(CT.pivot).length;
  counts.externalLinks = ofType(CT.link).length;
  counts.queryTables = ofType(CT.query).length;
  counts.slicers = [...overrides].filter(([p, c]) => /slicerCache|timelineCache/i.test(c) && dir.byName.has(p)).length;
  for (const x of ofType(CT.conn)) { const t = await partText(src, x, L); counts.connections += (t.match(/<(?:[A-Za-z_][\w.-]*:)?connection[\s/>]/g) || []).length; }
  for (const x of ofType(CT.table)) {
    const t = await partText(src, x, L), top = tree(t, L).kids[0];
    if (top) counts.filters += filterCount(t, top);
  }

  // the workbook part: date1904 and fullCalcOnLoad
  if (mode !== 'scan') {
    if (ignored) throw new DateError('ignored');
    if (mode === 'shift' && system !== 1904) throw new DateError('not-1904');
    const P = prefix(wb.q);
    const edits = []; // [start, end, text], applied from the end
    const target = mode === 'shift' ? false : system === 1900;
    if (pr) edits.push([pr.s, pr.oe, setAttr(wbRaw.slice(pr.s, pr.oe), 'date1904', target ? '1' : '0')]);
    else {
      // workbookPr comes after fileVersion and fileSharing (ECMA-376 18.2.27 CT_Workbook)
      const after = wb.kids.filter((n) => n.name === 'fileVersion' || n.name === 'fileSharing').pop();
      const at = after ? after.e : wb.oe;
      edits.push([at, at, `<${P}workbookPr date1904="${target ? '1' : '0'}"/>`]);
    }
    if (calc) edits.push([calc.s, calc.oe, setAttr(wbRaw.slice(calc.s, calc.oe), 'fullCalcOnLoad', '1')]);
    else {
      // calcPr comes after definedNames and before oleSize and the elements after it (CT_Workbook)
      const LATER = new Set(['oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst']);
      const next = wb.kids.find((n) => LATER.has(n.name));
      const at = next ? next.s : wb.cs;
      edits.push([at, at, `<${P}calcPr fullCalcOnLoad="1"/>`]);
    }
    edits.sort((a, b) => b[0] - a[0]);
    let t = wbRaw;
    for (const [a, b, s] of edits) t = t.slice(0, a) + s + t.slice(b);
    replaced.set(wbPath.toLowerCase(), await deflateText(t));
  }

  const result = { format, system, ignored, manual, macros, counts, sheets: sheetRows, examples, places, mode };
  if (mode === 'scan') return result;
  say({ what: 'package' });
  const blob = await writePackage(src, input, dir, replaced);
  const changed = [...replaced.keys()].map((k) => dir.byName.get(k).name);
  return { ...result, blob, changed, copied: dir.list.length - changed.length, to: mode === 'shift' ? 1900 : system === 1900 ? 1904 : 1900 };
}

// the bytes read told about every MiB (and at the end, by the caller)
function counter(tell) { let got = 0; return (n) => { got += n; if (got >= 1048576) { tell(got); got = 0; } }; }

// filter conditions with a date-sized number under node (customFilter val)
function filterCount(raw, node) {
  let n = 0;
  const walk = (x) => { for (const k of x.kids) { if (k.name === 'customFilter') { const v = attrsOf(raw, k).val; if (v !== undefined && dateNumbers(String(v))) n++; } else walk(k); } };
  walk(node);
  return n;
}

// ---------- one worksheet ----------
// The sheet's XML through a raw-text stream: the elements the handler wants (cells, the rules blocks, the extension
// list, the filter) are held whole and given to handler.block(raw, name), which returns the text to write (null: as it
// was); handler.row() hears each row open; all other text is written as it was. With `d` (a deflater) the text goes
// into it.
async function readSheet(src, x, L, step, h, d = null) {
  if (x.usize > L.sheet) throw new DateError('too-big', `sheet:${L.sheet}`);
  let dec = null, buf = '', mark = 0;
  const stack = [];
  let cap = null;
  const out = [];
  let outLen = 0;
  const emit = async (t) => { if (!d || !t) return; out.push(t); outLen += t.length; if (outLen >= 1048576) { await d.push(out.join('')); out.length = 0; outLen = 0; } };
  const hold = (t) => { if (!t) return; cap.parts.push(t); cap.len += t.length; if (cap.len > cap.max) throw new DateError('too-big', `${cap.cell ? 'cell' : 'block'}:${cap.max}`); };
  const feed = async (str, last) => {
    const s = buf ? buf + str : str;
    let pos = 0;
    mark = 0;
    for (;;) {
      const m = nextMark(s, pos, L);
      if (m === null) break;
      if (m.k === 'none') { pos = s.length; break; }
      pos = m.e;
      if (m.k === 'skip') continue;
      const name = local(m.q);
      if (m.k === 'close') {
        const top = stack.pop();
        if (top === undefined || top.q !== m.q) throw new DateError('damaged', `</${m.q}> does not close <${top ? top.q : ''}>`);
        if (cap && stack.length + 1 === cap.depth) {
          hold(s.slice(mark, m.e)); mark = m.e;
          const raw = cap.parts.length === 1 ? cap.parts[0] : cap.parts.join('');
          cap = null;
          const r = h.block(raw, name);
          await emit(r == null ? raw : r);
        }
        continue;
      }
      if (!cap) {
        if (name === 'row' && stack.length && stack[stack.length - 1].name === 'sheetData') h.row();
        if (h.want(name, stack)) {
          await emit(s.slice(mark, m.s)); mark = m.s;
          if (m.k === 'empty') { const raw = s.slice(m.s, m.e); mark = m.e; const r = h.block(raw, name); await emit(r == null ? raw : r); continue; }
          const isCell = name === 'c';
          cap = { depth: stack.length + 1, parts: [], len: 0, cell: isCell, max: isCell ? L.cell : L.block };
        }
      }
      if (m.k === 'open') { if (stack.length >= L.depth) throw new DateError('too-big', `depth:${L.depth}`); stack.push({ q: m.q, name }); }
    }
    const keep = pos < s.length && !last ? s.indexOf('<', pos) : -1;
    const cut = keep >= 0 ? keep : s.length;
    if (cap) hold(s.slice(mark, cut)); else await emit(s.slice(mark, cut));
    buf = keep >= 0 ? s.slice(keep) : '';
    if (buf.length > L.block) throw new DateError('too-big', `block:${L.block}`);
  };
  try {
    for await (const chunk of entryChunks(src, asEntry(x), L.sheet)) {
      if (!dec) {
        if ((chunk[0] === 0xff && chunk[1] === 0xfe) || (chunk[0] === 0xfe && chunk[1] === 0xff)) throw new DateError('utf16', x.name);
        dec = new TextDecoder('utf-8', { ignoreBOM: true });
      }
      await feed(dec.decode(chunk, { stream: true }), false);
      step(chunk.length);
    }
  } catch (err) { throw wrapRead(err, 'sheet', L.sheet); }
  if (!dec) throw new DateError('damaged', `${x.name} is empty`);
  await feed(dec.decode(), true);
  if (buf.trim()) throw new DateError('damaged', 'cut off');
  if (stack.length) throw new DateError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  if (d && out.length) await d.push(out.join(''));
}

// a cell's stored value, without building its tree (a General number with no formula: only counted)
const VALUE = /<(?:[A-Za-z_][\w.-]*:)?v>([^<]*)</;
// a cell reference's column (0-based), or -1
function colOf(ref) {
  let c = 0, i = 0;
  for (; i < ref.length && i < 4; i++) { const x = ref.charCodeAt(i) | 32; if (x < 97 || x > 122) break; c = c * 26 + (x - 96); }
  return i && c <= COLS ? c - 1 : -1;
}

// The handler of one worksheet's stream (the same decisions in each mode; write: the copy is written).
function sheetHandler(sheet, { system, write, counts, examples, places, styleKind, styleCode, styleNote, st }) {
  let col = -1;
  const dateCols = new Uint8Array(COLS), general = new Uint32Array(COLS);
  let shown = 0;
  const L = LIMITS;
  return {
    row() { col = -1; },
    want(name, stack) {
      const parent = stack.length ? stack[stack.length - 1].name : '';
      if (name === 'c') return parent === 'row';
      return stack.length === 1 && (name === 'dataValidations' || name === 'conditionalFormatting' || name === 'extLst' || name === 'autoFilter');
    },
    block(raw, name) {
      if (name === 'c') return cell(raw);
      if (name === 'dataValidations') return validations(raw);
      if (name === 'conditionalFormatting') { rules(raw); return null; }
      if (name === 'autoFilter') { const t = tree(raw, L).kids[0]; if (t) counts.filters += filterCount(raw, t); return null; }
      if (name === 'extLst') return extList(raw);
      return null;
    },
    // the General numbers in columns that have date cells
    end() { for (let c = 0; c < COLS; c++) if (dateCols[c] && general[c]) counts.generalNear += general[c]; },
  };

  function cell(raw) {
    const m = nextMark(raw, 0, L);
    if (!m || (m.k !== 'open' && m.k !== 'empty')) return null;
    const a = wrapXml(() => parseAttrs(raw.slice(m.s + 1 + m.q.length, m.e - (m.k === 'empty' ? 2 : 1)), XML_LIMITS));
    const c = a.r !== undefined ? colOf(String(a.r)) : col + 1;
    col = c;
    if (m.k === 'empty') return null;
    const s = a.s !== undefined ? Number(a.s) : 0, t = a.t || 'n';
    const known = Number.isInteger(s) && s >= 0 && s < styleKind.length;
    const kind = known ? styleKind[s] : -1;
    const hasF = raw.indexOf('<f', m.e) >= 0 || raw.indexOf(':f', m.e) >= 0;
    if (!hasF && t !== 'd' && (kind === 0 || (t !== 'n' && kind !== 1))) return null; // a number under a number format, text under no date format
    if (!hasF && kind === 4 && t === 'n') { const g = VALUE.exec(raw); const x = g ? valueOf(g[1]) : NaN; if (x >= 1 && x <= MAX1900 && c >= 0) general[c]++; return null; } // a General number, no formula
    const node = tree(raw, L).kids[0];
    if (!node) return null;
    const f = kid(node, 'f');
    if (f) {
      const ft = textOf(raw, f);
      if (ft && dateNumbers(ft)) { counts.formulaNumbers++; if (places.length < PLACES) places.push({ sheet, cell: String(a.r || '') }); }
    }
    if (t === 'd') { if (kidText(raw, node, 'v') !== null) counts.isoDates++; return null; }
    if (t === 's' || t === 'str' || t === 'inlineStr') { if (kind === 1 && (kidText(raw, node, 'v') !== null || kid(node, 'is'))) counts.textDates++; return null; }
    if (t !== 'n') return null;
    const v = kid(node, 'v');
    if (!v || v.empty || v.kids.length) return null;
    const vt = textOf(raw, v);
    if (vt === null || vt.trim() === '') return null;
    if (!known) { counts.badStyle++; return null; }
    if (kind === 4) { const x = valueOf(vt); if (x >= 1 && x <= MAX1900 && c >= 0) general[c]++; return null; }
    if (kind === 5) { counts.unknownFormat++; return null; }
    if (kind === 6) { counts.localeSplit++; return null; }
    if (kind === 2) { counts.timeOnly++; return null; }
    if (kind === 3) { counts.elapsed++; return null; }
    if (kind !== 1) return null;
    const x = valueOf(vt);
    if (x !== x) { counts.badNumbers++; return null; }
    const max = system === 1904 ? MAX1904 : MAX1900;
    if (x < 0 || Math.floor(x) > max) { counts.outOfRange++; return null; }
    counts.dates++; st.dates++;
    if (styleNote[s] === 1) counts.localeDates++; else if (styleNote[s] === 2) counts.conditionFormats++;
    if (c >= 0) dateCols[c] = 1;
    if (f) counts.formulaResults++;
    if (system === 1900 && Math.floor(x) > MAX1904) counts.overMax1904++;
    const moved = system === 1904 ? shifted(vt) : null;
    if (moved && moved.float) counts.viaDouble++;
    if (examples.length < EXAMPLES && shown < PER_SHEET) {
      shown++;
      const code = styleCode[s];
      const show = (value, d1904) => formatValue(value, code, { date1904: d1904 }).text;
      examples.push({ sheet, cell: String(a.r || ''), value: vt.trim().slice(0, 40), now: show(x, system === 1904), flip: show(x, system !== 1904), copy: moved ? show(Number(moved.text), false) : null });
    }
    if (!write || !moved) return null;
    st.changed++;
    return raw.slice(0, v.oe) + moved.text + raw.slice(v.cs);
  }

  // data validation rules of type date whose limits are plain numbers: moved; written as formulas: counted
  function moveLimits(raw, nodes, edits) {
    for (const n of nodes) {
      const t = textOf(raw, n);
      if (t === null || t.trim() === '') continue;
      const x = /^\s*\d+(\.\d+)?\s*$/.test(t) ? Number(t) : NaN;
      if (x === x && system === 1904 && x <= MAX1904) { counts.validationMoved++; if (write) edits.push([n.oe, n.cs, shifted(t).text]); }
      else if (x !== x && valueOf(t) === valueOf(t)) counts.validationOddNumbers++; // a number with an exponent, a sign or a point at its end: left
      else if (x !== x) counts.validationFormulas++;
    }
  }
  // the edits put in one pass, in the order of the text (a slice per edit and one join: a block of N edits costs its
  // length, not N times its length)
  function apply(raw, edits) {
    if (!edits.length) return null;
    edits.sort((a, b) => a[0] - b[0]);
    const out = [];
    let at = 0;
    for (const [a, b, s] of edits) { out.push(raw.slice(at, a), s); at = b; }
    out.push(raw.slice(at));
    st.changed++;
    return out.join('');
  }
  function validations(raw) {
    const top = tree(raw, L).kids[0];
    if (!top) return null;
    const edits = [];
    for (const n of top.kids) {
      if (n.name !== 'dataValidation' || attrsOf(raw, n).type !== 'date') continue;
      moveLimits(raw, n.kids.filter((k) => k.name === 'formula1' || k.name === 'formula2'), edits);
    }
    return apply(raw, edits);
  }
  function rules(raw) {
    const top = tree(raw, L).kids[0];
    if (!top) return;
    for (const r of top.kids) if (r.name === 'cfRule' && ruleHasDate(raw, r)) counts.formatRules++;
  }
  function ruleHasDate(raw, r) {
    let hit = false;
    const walk = (x) => { for (const k of x.kids) { if (hit) return; if (k.name === 'formula' || k.name === 'f') { const t = textOf(raw, k); if (t && dateNumbers(t)) hit = true; } else if (k.name === 'cfvo') { const v = attrsOf(raw, k).val; if (v !== undefined && dateNumbers(String(v))) hit = true; } else walk(k); } };
    walk(r);
    return hit;
  }
  // the extension list: the Excel 2010 data validations (moved as above), conditional formats and sparklines (counted)
  function extList(raw) {
    const top = tree(raw, L).kids[0];
    if (!top) return null;
    const edits = [];
    for (const e of top.kids) {
      if (e.name !== 'ext') continue;
      for (const box of e.kids) {
        if (box.name === 'dataValidations') {
          for (const n of box.kids) {
            if (n.name !== 'dataValidation' || attrsOf(raw, n).type !== 'date') continue;
            const fs = [];
            for (const k of n.kids) if (k.name === 'formula1' || k.name === 'formula2') { const f = kid(k, 'f'); if (f) fs.push(f); }
            moveLimits(raw, fs, edits);
          }
        } else if (box.name === 'conditionalFormattings') {
          for (const cf of box.kids) if (cf.name === 'conditionalFormatting') for (const r of cf.kids) if (r.name === 'cfRule' && ruleHasDate(raw, r)) counts.formatRules++;
        } else if (box.name === 'sparklineGroups') {
          for (const g of box.kids) if (g.name === 'sparklineGroup' && TRUE(attrsOf(raw, g).dateAxis)) counts.sparklineDates++;
        }
      }
    }
    return apply(raw, edits);
  }
  function kidText(raw, node, name) { const k = kid(node, name); return k ? textOf(raw, k) : null; }
}
