// Break Links in Excel: writes a copy of a workbook (.xlsx, .xlsm, .xltx, .xltm) without its links to other workbooks,
// where that can be done without guessing. No DOM here: the worker (src/xlsx-break-worker.js) and the Node tests
// (tests/xlsx-break.mjs) both use it. The file chosen is never changed; the copy is new.
//
//   breakLinks(input, { names, validation, formats, onProgress }) -> { error } or the result below
//   planBreak(input, { onProgress }) -> { error } or how many cell formulas will become values, before it is done
//
// What it changes (and nothing else):
//   - a cell formula that names another workbook ([n]Sheet!A1, '[Book.xlsx]Sheet'!A1, a path, [n]!Name) or a defined
//     name that does, and that has the result Excel saved with it (<v>): the formula is taken out and the saved result
//     kept. A text result (t="str", a formula's string) becomes an inline string; numbers, TRUE/FALSE, errors and dates
//     keep their <v> as it is. A shared formula is changed only with every cell that shares it (each needs its result);
//     an array formula keeps the results of its range (only its first cell holds the formula). A formula without a
//     saved result, a data table, and a cell with cell or value metadata (dynamic arrays, linked data types) are left.
//   - a defined name that names another workbook (or a name that does), when names is on, nothing else in the workbook
//     uses it (cells left, rules, charts, shapes, controls, tables, PivotTable sources, other names; the older VML
//     drawings are searched as text), it is not one of Excel's own names (_xlnm.) and the workbook has no VBA project.
//   - a data validation rule or conditional format rule that names another workbook, only when validation or formats
//     is on (both kinds: the older one in the sheet and the Excel 2010 one in the sheet's extension list).
//   - the calculation chain (xl/calcChain.xml), once any formula is taken out: ISO/IEC 29500 allows at most one and
//     says an application can build it when it loads the workbook.
//   - the entries of the workbook's list of linked files (externalReferences) that nothing uses any more in the copy,
//     from the end of the list only (a formula names an entry by its place in the list, so taking out the last ones
//     leaves every other number as it is), with their parts, relationships and [Content_Types] entries. This is
//     decided twice, by two ways of looking that share no rule about where a link can be: the page's link reader on the
//     copy (src/xlsx-links.js findLinks), then a search of every value of every part of the copy without those entries
//     (searchPackage) for a number that now names nothing. A number found keeps its entry, and those before it, in the
//     list, and the part it is in is told; so does a part that cannot be searched.
// Everything else — charts, PivotTables, connections, query tables, linked objects (OLE), DDE, shapes, form controls,
// table columns, sparklines, hyperlinks — is left as it is and listed by the reader as a link left.
//
// The package: the ZIP is read through its central directory (PKWARE APPNOTE.TXT 4.3.12, 4.3.7); parts that are not
// changed are copied as their compressed bytes with the same CRC-32 and sizes; changed parts are deflated again. A
// worksheet is read twice as a stream (first to decide, then to write), never as one string; only a cell, a rules
// block or the sheet's extension list is held at once, each within its limit.
//
// The result: { blob, changed: [part], removed: [part], copied: n, counts, frozen: [row], left: Map(key -> reason),
//   called: [{ sheet, place, text }] (formulas left that call a name of another workbook; counts.called: all of them),
//   names: [{ name, sheet, local (localSheetId or null), text, action, why }], rules: [{ kind, sheet, place }] (rules removed), macros (a VBA
//   project is in the file), signed (it holds a digital signature), copy (the reader's result for the copy: src/xlsx-links.js findLinks), listWhy (why the entries
//   nothing uses stay: 'before', 'missing', 'notWhole', 'unsearched' or 'check'), named: [{ index, part }] (numbers the search
//   found in a part, so their entries stay), unsearched: [part] }

import { ReadError, byteSource, entryChunks, entryBytes, crc32 } from './sheet-read/zip.js';
import { parseXml, parseAttrs, decodeEntities, XML_LIMITS } from './sheet-read/xml.js';
import { refsIn, pieceEnd, STARTS, findLinks, searchPackage, numbersIn, hyperlinkCalls, LIMITS as READ } from './xlsx-links.js';

// The limits (src/xlsx-break-limits.js, where each is explained): also exported from here for the tests.
import { LIMITS } from './xlsx-break-limits.js';
export { LIMITS };

export class BreakError extends Error { constructor(code, detail = '') { super(detail ? `${code}: ${detail}` : code); this.code = code; this.detail = detail; } }

// ---------- the markup of a part, read as raw text ----------
// The next markup at or after `from`: { k: 'open' | 'empty' | 'close' | 'skip', s, e, q } (s: '<', e: after '>', q: the
// name as written), { k: 'none' } when there is no '<' after from, or null when the text ends before the markup does
// (more text is needed). One pass over the characters of the tag, so a long tag costs its length.
function nextMark(s, from, L) {
  const lt = s.indexOf('<', from);
  if (lt < 0) return { k: 'none' };
  const c = s.charCodeAt(lt + 1);
  if (c !== c) return null;
  if (c === 63) { const e = s.indexOf('?>', lt + 2); if (e < 0) { if (s.length - lt > L.tag) throw new BreakError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 2 }; }
  if (c === 33) {
    if (s.length - lt < 9 && !s.startsWith('<!--', lt)) return null;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) { if (s.length - lt > L.tag) throw new BreakError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) { if (s.length - lt > L.tag) throw new BreakError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    throw new BreakError('damaged', 'a document type or other <! construct');
  }
  let q = 0, j = lt + 1;
  const n = s.length, stop = Math.min(n, lt + L.tag + 1);
  for (; j < stop; j++) {
    const ch = s.charCodeAt(j);
    if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break; else if (ch === 60) throw new BreakError('damaged', '< inside a tag');
  }
  if (j >= stop) { if (stop < n || n - lt > L.tag) throw new BreakError('too-big', `tag:${L.tag}`); return null; }
  if (c === 47) return { k: 'close', s: lt, e: j + 1, q: s.slice(lt + 2, j).trim() };
  const empty = s.charCodeAt(j - 1) === 47;
  let k = lt + 1;
  while (k < j) { const ch = s.charCodeAt(k); if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break; k++; }
  const name = s.slice(lt + 1, k);
  if (!name) throw new BreakError('damaged', 'tag without a name');
  return { k: empty ? 'empty' : 'open', s: lt, e: j + 1, q: name };
}
const local = (q) => { const i = q.indexOf(':'); return i < 0 ? q : q.slice(i + 1); };
const prefix = (q) => { const i = q.indexOf(':'); return i < 0 ? '' : q.slice(0, i + 1); };

// A held block as a tree of raw spans: { q, name, s, oe (after the opening tag), cs (the closing tag), e, kids, empty }
export function tree(raw, L = LIMITS) {
  const root = { kids: [] }, stack = [root];
  let pos = 0;
  for (;;) {
    const m = nextMark(raw, pos, L);
    if (m === null) throw new BreakError('damaged', 'cut off');
    if (m.k === 'none') break;
    pos = m.e;
    if (m.k === 'skip') continue;
    const top = stack[stack.length - 1];
    if (m.k === 'close') {
      if (stack.length < 2 || top.q !== m.q) throw new BreakError('damaged', `</${m.q}> does not close <${top.q || ''}>`);
      top.cs = m.s; top.e = m.e; stack.pop(); continue;
    }
    const node = { q: m.q, name: local(m.q), s: m.s, oe: m.e, cs: m.e, e: m.e, kids: [], empty: m.k === 'empty' };
    top.kids.push(node);
    if (m.k === 'open') { if (stack.length > L.depth) throw new BreakError('too-big', `depth:${L.depth}`); stack.push(node); }
  }
  if (stack.length > 1) throw new BreakError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  return root;
}
const kid = (node, name) => node.kids.find((k) => k.name === name) || null;
const tagBody = (raw, node) => raw.slice(node.s + 1 + node.q.length, node.oe - (node.empty ? 2 : 1));
export const attrsOf = (raw, node) => parseAttrs(tagBody(raw, node), XML_LIMITS);
// the text of an element without child elements (null when it has some): entities read, CDATA taken as written
function textOf(raw, node) {
  if (node.empty) return '';
  if (node.kids.length) return null;
  const t = raw.slice(node.oe, node.cs);
  if (t.indexOf('<') < 0) return decodeEntities(t);
  let out = '', p = 0;
  for (;;) {
    const a = t.indexOf('<![CDATA[', p);
    if (a < 0) return out + decodeEntities(t.slice(p));
    out += decodeEntities(t.slice(p, a));
    const b = t.indexOf(']]>', a + 9);
    if (b < 0) return null;
    out += t.slice(a + 9, b); p = b + 3;
  }
}
// every text of the elements named `names` under node (a formula held in xm:f, x14:formula1, …)
function textsUnder(raw, node, names, out = []) {
  for (const k of node.kids) { if (names.has(k.name)) { const t = textOf(raw, k); if (t) out.push(t); } else textsUnder(raw, k, names, out); }
  return out;
}
// an attribute's value in an opening tag replaced (one pass with a sticky pattern, as the shared reader's parseAttrs)
const ATTR = /([^\s=/>]+)\s*=\s*(?:"[^"]*"|'[^']*')/y;
function setAttr(tag, name, value) {
  let p = tag.search(/\s/);
  if (p < 0) return tag;
  for (;;) {
    while (p < tag.length && /\s/.test(tag[p])) p++;
    ATTR.lastIndex = p;
    const m = ATTR.exec(tag);
    if (!m) return tag;
    if (m[1] === name) { const v = m[0].slice(m[0].indexOf('=') + 1).trim(); const at = m.index + m[0].length - v.length; return tag.slice(0, at) + `"${value}"` + tag.slice(m.index + m[0].length); }
    p = ATTR.lastIndex;
  }
}

// ---------- names in a formula ----------
const NAME_CH = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 92 || c === 63 || c >= 128;
const NAME_START = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 92 || c >= 128;
// Two readings of the words, each safe for its own question (2026-12-23 review: one reading for both turned
// GROWTH(…), Table1[Growth] and Growth!B2 into values when a name Growth pointed at another workbook):
//   wordsIn   is a name used? Wide: any word that could be it, so that a name something may use is not taken out
//   namesIn   does the formula read another workbook through a name? Only words that stand where a name can stand, so
//             that a formula is not turned into a value for a function, a column of a table or a sheet of the same text
// wordsIn: the words of a formula (lowercase), outside text in double quotes and quoted sheet names, each given to
// `each` with whether it is written right after a sheet (Sheet2!Foo). The words in brackets count, and so does every
// word after a quote or bracket that never ends. One pass: a long formula costs its length.
export function wordsIn(f, each) {
  const n = f.length;
  let i = 0, plain = 0; // before `plain` no character starts a piece
  while (i < n) {
    const c = f.charCodeAt(i);
    if (i >= plain && STARTS(c)) {
      const e = pieceEnd(f, i);
      if (e > 0 && c !== 91) { i = e; continue; }
      plain = e < 0 ? n : e; i++; continue;
    }
    if (NAME_START(c) && !(i > 0 && NAME_CH(f.charCodeAt(i - 1)))) {
      let j = i + 1;
      while (j < n && NAME_CH(f.charCodeAt(j))) j++;
      if (each(f.slice(i, j).toLowerCase(), i > 0 && f.charCodeAt(i - 1) === 33) === true) return true;
      i = j; continue;
    }
    i++;
  }
  return false;
}
// the texts in double quotes of a formula ("" a quote inside). After a piece that never ends: none, wordsIn counts its words
export function textsIn(f, each) {
  for (let i = 0; i < f.length; i++) {
    const c = f.charCodeAt(i);
    if (!STARTS(c)) continue;
    const e = pieceEnd(f, i);
    if (e < 0) return;
    if (c === 34) each(f.slice(i + 1, e - 1).replace(/""/g, '"'));
    i = e - 1;
  }
}
// namesIn: each word that stands where a defined name can stand, given to `each` as (word, sheet, called), lowercase.
// sheet: the sheet it is written after (Data!Rate, 'Sales Report'!Rate), '' after [0]! (this workbook), null after none.
// called: a ( follows, spaces between or not: a function, unless the name is a LAMBDA. Passed over: text in double
// quotes; a sheet before its !, and the first sheet of a 3-D reference (Jan:Sales!B2); a table and the brackets of its
// columns (Table1[Growth], Table1[[#This Row],[Growth]], ' before a character of a column's name); columns ($X$5, X:X);
// error values (#REF!, #N/A). One pass, with a look at the next word after a colon.
const ERROR = /#(?:N\/A|DIV\/0!|[A-Za-z_]+[!?])/y;
const COLUMN = /^[A-Za-z]{1,3}$/;
export function namesIn(f, each) {
  const n = f.length;
  let i = 0, sheet = null;
  while (i < n) {
    const c = f.charCodeAt(i), at = sheet;
    sheet = null;
    if (STARTS(c)) {
      const e = pieceEnd(f, i);
      if (e < 0) return false; // (what comes after is not known to be a name)
      if (c !== 34 && f.charCodeAt(e) === 33) sheet = c === 91 ? '' : f.slice(i + 1, e - 1).replace(/^\[0\]/, '').replace(/''/g, "'").toLowerCase();
      i = sheet === null ? e : e + 1; continue;
    }
    if (c === 35) { ERROR.lastIndex = i; if (ERROR.test(f)) { i = ERROR.lastIndex; sheet = '#ref!'; } else i++; continue; } // (#REF!A1: a sheet that is gone)
    if (c !== 36 && !NAME_CH(c)) { i++; continue; }
    const s = c === 36 ? i + 1 : i;
    let j = s;
    while (j < n && NAME_CH(f.charCodeAt(j))) j++;
    const next = f.charCodeAt(j);
    if (next === 58) { // :
      const t = f.charCodeAt(j + 1) === 36 ? j + 2 : j + 1;
      let k = t;
      while (k < n && NAME_CH(f.charCodeAt(k))) k++;
      const end = f.charCodeAt(k);
      if (end === 33) { if (at === null) { i = j + 1; continue; } }
      else if (end !== 40 && end !== 91 && COLUMN.test(f.slice(s, j)) && COLUMN.test(f.slice(t, k))) { i = k; continue; }
    }
    if (next === 33) { sheet = f.slice(s, j).toLowerCase(); i = j + 1; continue; }
    if (c !== 36 && next !== 36 && next !== 91 && NAME_START(c)) {
      let k = j;
      while (k < n && f.charCodeAt(k) <= 32) k++;
      if (each(f.slice(s, j).toLowerCase(), at, f.charCodeAt(k) === 40) === true) return true;
    }
    i = j;
  }
  return false;
}
// a definition that is a name of another workbook and nothing else ([1]!Fn, '[1]S'!Fn; after a sheet not a cell, [1]S!A1): it
// may be a function there
const WORD = /^[\w.\\?\u0080-\uffff]*$/;
function outerName(f) {
  if (!namesOther(f)) return false;
  const t = f.trim(), c = t.charCodeAt(0), e = c === 39 || c === 91 ? pieceEnd(t, 0) : -1;
  const at = e < 0 ? -1 : t.indexOf('!', e), sheet = at < 0 ? '' : t.slice(e, at), name = t.slice(at + 1);
  if (at < 0 || !WORD.test(sheet) || !WORD.test(name) || !NAME_START(name.charCodeAt(0))) return false;
  return (c === 91 && !sheet) || !/^[A-Za-z]{1,3}[0-9]{1,7}$/.test(name);
}
// a formula names another workbook itself, not through a defined name: a reference the reader finds (not [0], which is
// this workbook)
const namesOther = (f) => !!f && (f.indexOf('[') >= 0 || f.indexOf("'") >= 0) && refsIn(f).some((r) => r.index !== 0);

// ---------- the ZIP package ----------
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
async function readDirectory(src, L) {
  const size = src.size;
  if (size < 22) throw new BreakError('damaged', 'too short for a ZIP');
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + u16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new BreakError('damaged', 'no end of central directory');
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) throw new BreakError('zip64');
  const count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (u16(tail, e + 4) !== 0 || u16(tail, e + 6) !== 0) throw new BreakError('damaged', 'split ZIP');
  if (count > L.entries) throw new BreakError('too-big', `entries:${L.entries}`);
  if (cdOff + cdSize > size - tailLen + e) throw new BreakError('damaged', 'central directory outside the file');
  const cd = await src.read(cdOff, cdSize);
  const list = [], byName = new Map(), dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new BreakError('damaged', 'central directory entry');
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new BreakError('damaged', 'central directory entry cut');
    const x = {
      made: u16(cd, p + 4), need: u16(cd, p + 6), flags: u16(cd, p + 8), method: u16(cd, p + 10), time: u16(cd, p + 12), date: u16(cd, p + 14),
      crc: u32(cd, p + 16), csize: u32(cd, p + 20), usize: u32(cd, p + 24), inAttr: u16(cd, p + 36), exAttr: u32(cd, p + 38), lho: u32(cd, p + 42),
      raw: cd.slice(p + 46, p + 46 + nlen),
    };
    if (x.csize === 0xffffffff || x.usize === 0xffffffff || x.lho === 0xffffffff) throw new BreakError('zip64');
    if (x.flags & 1) throw new BreakError('encrypted');
    x.name = dec.decode(x.raw).replace(/\\/g, '/').replace(/^\/+/, '');
    p += 46 + nlen + xlen + clen;
    const key = x.name.toLowerCase();
    if (byName.has(key)) throw new BreakError('damaged', 'the same part twice');
    byName.set(key, x);
    list.push(x);
  }
  return { list, byName };
}
async function dataStart(src, x) {
  if (x.lho + 30 > src.size) throw new BreakError('damaged', 'local header outside the file');
  const h = await src.read(x.lho, 30);
  if (u32(h, 0) !== 0x04034b50) throw new BreakError('damaged', 'local header');
  const start = x.lho + 30 + u16(h, 26) + u16(h, 28);
  if (start + x.csize > src.size) throw new BreakError('damaged', 'entry runs past the end of the file');
  return start;
}
// an entry for a folder (its name ends in / and it holds nothing), as some programs write: no part of the workbook, so
// not searched for names; it is copied like the rest (2026-12-23: read as an XML part it could not be, and each name
// stayed as one whose use is not known). One that holds something is still read as a part.
const isFolder = (x) => x.name.endsWith('/') && x.usize === 0;
const asEntry = (x) => ({ name: x.name, flags: x.flags, method: x.method, crc: x.crc, csize: x.csize, usize: x.usize, lho: x.lho });
const wrapRead = (err, what, max) => (err instanceof ReadError ? new BreakError(err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', err.code === 'too-big' ? `${what}:${max}` : err.why) : err);
async function partText(src, x, L) {
  if (x.usize > L.part) throw new BreakError('too-big', `part:${L.part}`);
  let b;
  try { b = await entryBytes(src, asEntry(x), L.part); } catch (err) { throw wrapRead(err, 'part', L.part); }
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) throw new BreakError('utf16', x.name);
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);
}

// A deflater fed text: { push(text), end() -> { data, crc, usize } }; text is encoded about 1 MiB at a time
function deflater() {
  const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter();
  const done = new Response(cs.readable).arrayBuffer();
  const enc = new TextEncoder();
  let crc = 0, usize = 0, batch = [], size = 0;
  const flush = async () => { if (!batch.length) return; const b = enc.encode(batch.length === 1 ? batch[0] : batch.join('')); batch = []; size = 0; crc = crc32(crc, b); usize += b.length; await w.write(b); };
  return {
    async push(t) { if (!t) return; batch.push(t); size += t.length; if (size >= 1048576) await flush(); },
    async end() { await flush(); await w.close(); return { data: new Uint8Array(await done), crc, usize }; },
  };
}
const deflateText = async (t) => { const d = deflater(); await d.push(t); return d.end(); };

// The new package: replaced parts (Map lower name -> { data, crc, usize }) deflated, removed parts (Set of lower names)
// left out, every other part copied: its compressed bytes, CRC-32, sizes, time and attributes (a Blob slice when the
// file is a Blob, so a large part is not copied in memory)
async function writePackage(src, input, dir, replaced, removed) {
  const parts = [], central = [];
  let off = 0, small = [], smallLen = 0;
  const keep = (b) => { if (b instanceof Uint8Array && b.length < 65536) { small.push(b); smallLen += b.length; if (smallLen >= 4194304) flushSmall(); } else { flushSmall(); parts.push(b); } off += b.size !== undefined && !(b instanceof Uint8Array) ? b.size : b.length; };
  const flushSmall = () => { if (!small.length) return; const u = new Uint8Array(smallLen); let o = 0; for (const s of small) { u.set(s, o); o += s.length; } parts.push(u); small = []; smallLen = 0; };
  const isBlob = !(input instanceof Uint8Array) && !(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input);
  for (const x of dir.list) {
    const key = x.name.toLowerCase();
    if (removed.has(key)) continue;
    const lho = off;
    let crc = x.crc, csize = x.csize, usize = x.usize, method = x.method, data;
    const now = replaced.get(key);
    if (now) { data = now.data; crc = now.crc; csize = data.length; usize = now.usize; method = 8; }
    else {
      const at = await dataStart(src, x);
      if (isBlob && csize >= 65536) data = input.slice(at, at + csize);
      else { data = csize ? await src.read(at, csize) : new Uint8Array(0); if (data.length !== csize) throw new BreakError('damaged', 'entry cut'); data = data.slice(); }
    }
    const flags = x.flags & ~8 & 0xffff;
    const need = Math.max(20, x.need & 0xff) | (x.need & 0xff00);
    const h = new Uint8Array(30 + x.raw.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, need, true); v.setUint16(6, flags, true); v.setUint16(8, method, true);
    v.setUint16(10, x.time, true); v.setUint16(12, x.date, true); v.setUint32(14, crc, true); v.setUint32(18, csize, true); v.setUint32(22, usize, true);
    v.setUint16(26, x.raw.length, true); v.setUint16(28, 0, true); h.set(x.raw, 30);
    keep(h); keep(data);
    if (off > 0xfffffffe) throw new BreakError('too-big', `bytes:${LIMITS.bytes}`);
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
// a relationships part: { raw, root (tree), list: [{ node, id, type, target, external, path }] }
async function relsPart(src, dir, part, L) {
  const x = dir.byName.get(relsOf(part).toLowerCase());
  if (!x) return { raw: null, list: [], x: null };
  const raw = await partText(src, x, L);
  const root = tree(raw, L), top = root.kids[0], list = [];
  if (top) for (const n of top.kids) if (n.name === 'Relationship') {
    const a = attrsOf(raw, n), external = a.TargetMode === 'External';
    list.push({ node: n, id: a.Id, type: typeOf(a.Type), target: a.Target || '', external, path: external ? null : partPath(part, a.Target) });
  }
  return { raw, root, list, x };
}
// a part's raw text with some child nodes of its root element taken out (the text before each kept child kept)
function without(raw, parent, drop) {
  const out = [raw.slice(0, parent.oe)];
  let p = parent.oe;
  for (const k of parent.kids) { if (drop.has(k)) { out.push(raw.slice(p, k.s)); p = k.e; } }
  out.push(raw.slice(p));
  return out.join('');
}

// ---------- the order of the work ----------
export const newCounts = () => ({
  frozen: 0, frozenText: 0, frozenErrors: 0, sharedGroups: 0, arrays: 0, // cells turned into their saved values
  viaName: 0, // of frozen: formulas that name no other workbook themselves and use a defined name that does
  noValue: 0, sharedLeft: 0, metadata: 0, oddType: 0, dataTable: 0, // cell formulas left (linked ones; oddType also a formula whose text could not be read), by why
  called: 0, namesRemoved: 0, namesUsed: 0, namesBuiltin: 0, namesMacros: 0, namesOff: 0, namesUnsure: 0,
  validationRemoved: 0, validationLeft: 0, formatsRemoved: 0, formatsLeft: 0,
  indirect: 0, // formulas with INDIRECT of something that is not one text: a name removed may be what it builds
  calcChain: false, linksRemoved: 0, linksListed: 0, over: 0, cut: 0, // over: cells changed past the report's rows; cut: report rows with a formula or value shortened
});

// What Break links will do to the cell formulas, counted before it is pressed by the first of its two reads (the same
// decisions on the same text): { cells, viaName, rules: { validation, format } } or { error }. cells: the cells that become
// their saved values, a shared formula's cells each counted; viaName: those of them that name no other workbook
// themselves and use a defined name that does, which the list of places does not hold (it has the name); rules: the
// rules that use such a name, as they are not in the list either. The choices change none of these numbers.
export async function planBreak(input, { onProgress = null, limits = LIMITS } = {}) {
  return attempt(() => run(input, { names: false, validation: false, formats: false, onProgress, plan: true }, { ...LIMITS, ...limits }));
}
export async function breakLinks(input, { names = true, validation = false, formats = false, onProgress = null, limits = LIMITS } = {}) {
  return attempt(() => run(input, { names, validation, formats, onProgress }, { ...LIMITS, ...limits }));
}
async function attempt(work) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof BreakError) return { error: { code: err.code, detail: err.detail } };
    if (err instanceof ReadError) return { error: { code: err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', detail: err.why } };
    if (err instanceof RangeError) return { error: { code: 'memory', detail: String(err.message) } };
    return { error: { code: 'damaged', detail: String(err && err.message || err) } };
  }
}

async function run(input, opt, L) {
  let src;
  try { src = byteSource(input); } catch { throw new BreakError('unreadable'); }
  if (!src.size) throw new BreakError('empty');
  if (src.size > L.bytes) throw new BreakError('too-big', `bytes:${L.bytes}`);
  const dir = await readDirectory(src, L);
  const has = (n) => dir.byName.has(n.toLowerCase());
  if (has('xl/workbook.bin')) throw new BreakError('xlsb');
  const counts = newCounts();
  const say = (p) => { if (opt.onProgress) opt.onProgress(p); };

  // the workbook, its relationships, names and list of linked files
  const root = await relsPart(src, dir, '', L);
  const main = root.list.find((r) => r.type === 'officeDocument' && r.path);
  const wbPath = main && has(main.path) ? main.path : has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
  if (!wbPath) throw new BreakError('damaged', 'no workbook part');
  const wbRaw = await partText(src, dir.byName.get(wbPath.toLowerCase()), L);
  const wbTree = tree(wbRaw, L), wb = wbTree.kids.find((k) => k.name === 'workbook');
  if (!wb) throw new BreakError('damaged', 'no workbook element');
  const wbRels = await relsPart(src, dir, wbPath, L);
  const relById = new Map(wbRels.list.map((r) => [r.id, r]));
  const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
  const sheetsNode = kid(wb, 'sheets'), namesNode = kid(wb, 'definedNames'), refsNode = kid(wb, 'externalReferences');
  const sheets = [];
  if (sheetsNode) for (const n of sheetsNode.kids) if (n.name === 'sheet') {
    const a = attrsOf(wbRaw, n), r = relById.get(idOf(a));
    sheets.push({ idx: sheets.length, name: a.name || '', path: r && r.type === 'worksheet' && r.path && has(r.path) ? r.path : null });
  }
  const refs = refsNode ? refsNode.kids.filter((n) => n.name === 'externalReference').map((n) => { const r = relById.get(idOf(attrsOf(wbRaw, n))); return { node: n, rel: r || null, path: r && r.path ? r.path : null }; }) : [];
  counts.linksListed = refs.length;
  const macros = dir.list.some((x) => /vbaproject\.bin$/i.test(x.name));
  // a digital signature (ECMA-376 Part 2: its origin part, named by the package's relationships): made over the parts of
  // the file as they were; its own parts are copied like any other, and the page says it does not match a changed copy
  const signed = root.list.some((r) => r.type === 'origin' && r.path && has(r.path)) || dir.list.some((x) => /^_xmlsignatures\/./i.test(x.name));
  const allNames = [];
  if (namesNode) for (const n of namesNode.kids) if (n.name === 'definedName') {
    const a = attrsOf(wbRaw, n), text = textOf(wbRaw, n) || '';
    allNames.push({ node: n, name: a.name || '', key: (a.name || '').toLowerCase(), local: a.localSheetId !== undefined ? Number(a.localSheetId) : null, text });
  }
  // A name is its text and its scope together: Foo of the workbook and Foo of a sheet (localSheetId) are two names
  // (2026-12-13 review: keyed by text alone, a sheet's Foo that names another workbook took the workbook's Foo with it,
  // and a formula of another sheet that uses the workbook's Foo was turned into its value). A word of a formula is
  // resolved as Excel does: the name of the formula's own sheet first, then the workbook's. When that cannot be told
  // (a formula of no sheet, such as a chart's or a name of the workbook while the same text also names a sheet's name),
  // the word stands for every name of that text: each counts as used, and a formula is taken as naming another workbook
  // through it only when all of them do. A word written after a sheet (Sheet2!Foo) counts every name of that text as
  // used too; whether the formula reads another workbook through it is asked of that sheet's name (readAs).
  const byKey = new Map(); // text -> { all: [names], global: name | null, local: Map(sheet index -> name) }
  for (const nm of allNames) {
    if (!byKey.has(nm.key)) byKey.set(nm.key, { all: [], global: null, local: new Map() });
    const e = byKey.get(nm.key); e.all.push(nm);
    if (nm.local === null) { if (!e.global) e.global = nm; } else if (!e.local.has(nm.local)) e.local.set(nm.local, nm);
  }
  // the names a word stands for, in a formula of sheet `at` (null: of no sheet): [] when it names none
  const resolve = (w, at, after) => {
    const e = byKey.get(w);
    if (!e) return [];
    if (after) return e.all;
    if (at === null) return e.all;
    const own = e.local.get(at);
    if (own) return [own];
    return e.global ? [e.global] : [];
  };
  // the same for a word namesIn gives, to decide: after a sheet, that sheet's name, then the workbook's (none when the
  // workbook has no such sheet); called, a name only when it is a LAMBDA
  const sheetAt = new Map(sheets.map((s) => [s.name.toLowerCase(), s.idx])), lambdas = new Set();
  const standsFor = (w, at, sheet) => {
    const e = byKey.get(w);
    if (!e) return [];
    let r = [];
    if (sheet === null) r = resolve(w, at);
    else {
      const k = sheetAt.get(sheet), own = k === undefined ? null : e.local.get(k);
      if (own) r = [own]; else if (e.global && (k !== undefined || sheet === '')) r = [e.global];
    }
    return r;
  };
  const readAs = (w, at, sheet, called) => { const r = standsFor(w, at, sheet); return called && !r.every((o) => lambdas.has(o)) ? [] : r; };
  // each word of a formula as the names it may stand for: to find the names in use
  const namesOf = (f, at, each) => { if (f && byKey.size) wordsIn(f, (w, after) => { const r = resolve(w, at, after); if (r.length) each(r); }); };
  // the names that name another workbook: directly, or through names they surely use (followed until none is added)
  // Each word waits for its names (one, or all of one text); a name found is told to the words that wait for it, so a
  // chain of names costs its length (2026-12-23: gone through again for every link of the chain, 20,000 names took 21 s)
  const spread = (into, first, follow) => {
    const found = [], waits = new Map(), inWait = new Map();
    const hit = (nm) => { if (!into.has(nm)) { into.add(nm); found.push(nm); } };
    for (const nm of allNames) if (first(nm)) hit(nm);
    if (!found.length) return;
    for (const nm of allNames) if (!into.has(nm) && follow(nm)) namesIn(nm.text, (w, sheet, called) => {
      const r = readAs(w, nm.local, sheet, called);
      if (!r.length) return;
      const key = r.length === 1 ? r[0] : r;
      let x = waits.get(key);
      if (!x) { waits.set(key, x = { left: r.length, users: [] }); for (const o of r) { if (!inWait.has(o)) inWait.set(o, []); inWait.get(o).push(x); } }
      if (x.users[x.users.length - 1] !== nm) x.users.push(nm);
    });
    while (found.length) for (const w of inWait.get(found.pop()) || []) if (--w.left === 0) w.users.forEach(hit);
  };
  // names that can be called: a LAMBDA in the definition, or another word for such a name (no parenthesis in it)
  spread(lambdas, (nm) => namesIn(nm.text, (w, sheet, called) => called && /^(?:_xlfn\.)?lambda$/.test(w)), (nm) => nm.text.indexOf('(') < 0);
  const ext = new Set();
  spread(ext, (nm) => namesOther(nm.text), () => true);
  // names for something in another workbook that may be a function there: a formula that calls one stays (it cannot be told
  // from a function of Excel's own of that name) and is listed with the links left
  const outers = new Set();
  spread(outers, (nm) => outerName(nm.text), (nm) => nm.text.indexOf('(') < 0);
  const callsAt = (at) => (f) => !!f && outers.size > 0 && namesIn(f, (w, sheet, called) => called && standsFor(w, at, sheet).some((o) => outers.has(o)));
  const extNames = allNames.filter((nm) => ext.has(nm));
  // a formula of sheet `at` names another workbook: a reference the reader finds, or a word whose every name does
  const linkedAt = (at) => (f) => namesOther(f) || (!!f && ext.size > 0 && namesIn(f, (w, sheet, called) => { const r = readAs(w, at, sheet, called); return r.length > 0 && r.every((o) => ext.has(o)); }));
  // names that may be taken out: named another workbook, not Excel's own, the choice on, no VBA project
  const cand = new Set();
  for (const nm of extNames) {
    if (/^_xlnm\./i.test(nm.name)) continue;
    if (!opt.names || macros) continue;
    cand.add(nm);
  }
  const used = new Set(); // candidate names some kept formula uses (every name a word may stand for)
  const usesAt = (at) => (f) => {
    if (!cand.size || !f) return;
    const each = (r) => { for (const o of r) if (cand.has(o)) used.add(o); };
    namesOf(f, at, each);
    // INDIRECT("Name") and HYPERLINK("#Name") use a name through a text: the texts of such a formula count too
    if (/(?:indirect|hyperlink)\s*\(/i.test(f)) {
      textsIn(f, (t) => namesOf(t.replace(/^#/, ''), at, each));
      if (hyperlinkCalls(f, 'INDIRECT').some((c) => c.path === undefined)) counts.indirect++;
    }
  };
  const noteUses = usesAt(null);

  // ---------- the worksheets: first read, to decide ----------
  const work = sheets.filter((s) => s.path).map((s) => ({ ...s, x: dir.byName.get(s.path.toLowerCase()), groups: new Map(), todo: false, drop: new Set(), droppedIds: new Set() }));
  const total1 = work.reduce((a, w) => a + w.x.usize, 0);
  let done1 = 0, base1 = 0;
  const plan = { cells: 0, viaName: 0, rules: { validation: 0, format: 0 } };
  const stats = { counts, plan, frozen: [], left: new Map(), called: [], rules: [] };
  for (const [k, w] of work.entries()) {
    say({ what: 'check', sheet: k + 1, sheets: work.length, done: done1, total: total1 });
    await readSheet(src, w, L, counter((n) => { done1 += n; say({ what: 'check', sheet: k + 1, sheets: work.length, done: done1, total: total1 }); }), sheetHandler(w, { linked: linkedAt(w.idx), calls: callsAt(w.idx), opt, noteUses: usesAt(w.idx), decide: true, stats }));
    base1 += w.x.usize; done1 = base1; say({ what: 'check', sheet: k + 1, sheets: work.length, done: done1, total: total1 });
    // a shared formula that names another workbook is changed only when each of its cells has a saved result
    for (const g of w.groups.values()) {
      g.freeze = g.linked && g.allValues && !g.odd && g.master;
      if (g.freeze) { w.todo = true; g.viaName = !namesOther(g.text); plan.cells += g.cells; if (g.viaName) plan.viaName += g.cells; continue; }
      if (g.master) usesAt(w.idx)(g.text);
      if (g.master && !g.linked && callsAt(w.idx)(g.text)) calledOut(stats, w.name, g.place, g.text);
      if (g.linked) { counts.sharedLeft++; if (stats.left.size < 100000) stats.left.set(`cell\u0000${w.name}\u0000${g.place}`, g.odd ? 'metadata' : 'sharedLeft'); }
    }
  }
  if (opt.plan) return plan;
  // the names searched in the other parts that hold formulas (charts, drawings, controls, tables, PivotTable caches,
  // macro sheets; the older VML drawings text by text, since they are often not well-formed XML)
  let namesUnsure = false;
  if (cand.size) {
    const sheetSet = new Set(work.map((w) => w.x.name.toLowerCase()));
    for (const x of dir.list) {
      if (isFolder(x)) continue;
      const n = x.name.toLowerCase();
      // (a document property can take its value from a name: linkTarget)
      if ((!n.startsWith('xl/') && n !== 'docprops/custom.xml') || sheetSet.has(n) || n === wbPath.toLowerCase()) continue;
      // (a hyperlink on a shape or picture to a name of this workbook: a relationship to #Name)
      if (n.endsWith('.rels')) { try { const t = await partText(src, x, L); if (t.indexOf('"#') >= 0 || t.indexOf("'#") >= 0) parseXml(new TextEncoder().encode(t), { open: (k, a) => { if (k === 'Relationship' && a.Target && a.Target[0] === '#') noteUses(a.Target.slice(1)); }, close() {}, text() {} }); } catch { namesUnsure = true; } continue; }
      if (/^xl\/(externallinks|theme|media|printersettings|persons|threadedcomments)\//.test(n) || /(^|\/)(sharedstrings|styles|calcchain)\.xml$/.test(n) || /\.(bin|png|jpe?g|gif|emf|wmf|tiff?|bmp)$/.test(n)) continue;
      try {
        const t = await partText(src, x, L);
        if (/\.vml$/.test(n) || /vmldrawing/.test(n)) vmlTexts(t, noteUses);
        else formulasInPart(t, noteUses);
      } catch { namesUnsure = true; }
    }
  }
  // the names left: a candidate is kept when a kept formula uses it or a kept name does (followed from the kept ones)
  const removeNames = new Set();
  if (cand.size && !namesUnsure) {
    for (const nm of cand) if (!used.has(nm)) removeNames.add(nm);
    const keptQueue = allNames.filter((nm) => !removeNames.has(nm));
    while (keptQueue.length) {
      const nm = keptQueue.pop();
      namesOf(nm.text, nm.local, (r) => { for (const o of r) if (o !== nm && removeNames.has(o)) { removeNames.delete(o); keptQueue.push(o); } });
    }
  }
  const nameRows = [];
  for (const nm of extNames) {
    const sheet = nm.local !== null && sheets[nm.local] ? sheets[nm.local].name : '';
    let action = 'left', why;
    if (removeNames.has(nm)) { action = 'removed'; counts.namesRemoved++; }
    else if (/^_xlnm\./i.test(nm.name)) { why = 'builtin'; counts.namesBuiltin++; }
    else if (!opt.names) { why = 'off'; counts.namesOff++; }
    else if (macros) { why = 'macros'; counts.namesMacros++; }
    else if (namesUnsure) { why = 'unsure'; counts.namesUnsure++; }
    else { why = 'used'; counts.namesUsed++; }
    nameRows.push({ name: nm.name, sheet, local: nm.local, text: nm.text, action, why });
  }

  // ---------- the worksheets that change: read again, written ----------
  const replaced = new Map(), removed = new Set();
  const todo = work.filter((w) => w.todo);
  const total2 = todo.reduce((a, w) => a + w.x.usize, 0);
  let done2 = 0, base2 = 0;
  for (const [k, w] of todo.entries()) {
    say({ what: 'write', sheet: k + 1, sheets: todo.length, done: done2, total: total2 });
    const d = deflater();
    let changed = 0;
    const h = sheetHandler(w, { linked: linkedAt(w.idx), opt, noteUses: () => {}, decide: false, stats, onChange: () => { changed++; } });
    await readSheet(src, w, L, counter((n) => { done2 += n; say({ what: 'write', sheet: k + 1, sheets: todo.length, done: done2, total: total2 }); }), h, d);
    base2 += w.x.usize; done2 = base2; say({ what: 'write', sheet: k + 1, sheets: todo.length, done: done2, total: total2 });
    const z = await d.end();
    if (changed) replaced.set(w.x.name.toLowerCase(), z);
  }
  // the calculation chain, once a formula was taken out
  const tookFormula = counts.frozen > 0;
  const ctX = dir.byName.get('[content_types].xml');
  if (!ctX) throw new BreakError('damaged', 'no [Content_Types].xml');
  const ctRaw = await partText(src, ctX, L);
  const relDrop = new Set(), partDrop = new Set();
  if (tookFormula && wbRels.x) for (const r of wbRels.list) if (r.type === 'calcChain' && r.path) { relDrop.add(r.node); partDrop.add(r.path.toLowerCase()); counts.calcChain = has(r.path); }

  // the copy, first without taking out any linked file: read again to see which entries of the list nothing uses
  const nameDrop = new Set(allNames.filter((nm) => removeNames.has(nm)).map((nm) => nm.node));
  // the link parts another part of the file names too (a relationship of a part that is not the workbook): they stay
  const namedElsewhere = new Set();
  if (refs.length) {
    const paths = new Map(refs.filter((r) => r.path).map((r) => [r.path.toLowerCase(), r.path]));
    for (const x of dir.list) {
      const m = /^(.*?)_rels\/([^/]*)\.rels$/i.exec(x.name);
      if (!m || (m[1] + m[2]).toLowerCase() === wbPath.toLowerCase()) continue;
      let list = null;
      try { list = (await relsPart(src, dir, m[1] + m[2], L)).list; } catch (err) { if (!(err instanceof BreakError)) throw err; for (const p of paths.values()) namedElsewhere.add(p); break; }
      for (const r of list) if (r.path && paths.has(r.path.toLowerCase())) namedElsewhere.add(paths.get(r.path.toLowerCase()));
    }
  }
  const writeAll = async (linkDrop) => {
    const rep = new Map(replaced), rem = new Set(partDrop);
    const rDrop = new Set(relDrop);
    // (an entry's relationship and part go with it, unless an entry that stays has the same one; a part that another part
    // of the file names stays)
    const stay = refs.slice(0, refs.length - linkDrop.length), keptRel = new Set(stay.map((r) => r.rel && r.rel.node)), keptPart = new Set(stay.map((r) => r.path));
    for (const r of linkDrop) { if (r.rel && !keptRel.has(r.rel.node)) rDrop.add(r.rel.node); if (r.path && !keptPart.has(r.path) && !namedElsewhere.has(r.path)) { rem.add(r.path.toLowerCase()); rem.add(relsOf(r.path).toLowerCase()); } }
    if (nameDrop.size || linkDrop.length) {
      // (both edits on the one text: names and the list's end; the list wrapper goes when it is left empty, and so does
      // the names wrapper)
      const drops = [];
      if (namesNode && nameDrop.size) { const all = namesNode.kids.filter((k) => k.name === 'definedName').every((k) => nameDrop.has(k)); drops.push(all ? [namesNode] : [...nameDrop]); }
      if (refsNode && linkDrop.length) { drops.push(linkDrop.length === refs.length ? [refsNode] : linkDrop.map((r) => r.node)); }
      const kept = [];
      let from = 0;
      for (const n of drops.flat().sort((a, b) => a.s - b.s)) { kept.push(wbRaw.slice(from, n.s)); from = n.e; }
      kept.push(wbRaw.slice(from));
      rep.set(wbPath.toLowerCase(), await deflateText(kept.join('')));
    }
    if (rDrop.size && wbRels.x) rep.set(wbRels.x.name.toLowerCase(), await deflateText(without(wbRels.raw, wbRels.root.kids[0], rDrop)));
    if (rem.size) {
      const ctTree = tree(ctRaw, L), types = ctTree.kids[0], drop = new Set();
      for (const n of types.kids) if (n.name === 'Override') { const a = attrsOf(ctRaw, n); if (rem.has(String(a.PartName || '').replace(/^\//, '').toLowerCase())) drop.add(n); }
      if (drop.size) rep.set('[content_types].xml', await deflateText(without(ctRaw, types, drop)));
    }
    for (const n of [...rem]) if (!dir.byName.has(n)) rem.delete(n);
    return { blob: await writePackage(src, input, dir, rep, rem), rep, rem };
  };
  say({ what: 'verify', step: 1 });
  let out = await writeAll([]);
  let copy = await findLinks(out.blob, { rowsLeft: READ.rows, onProgress: (p) => say({ ...p, what: 'verify', step: 1 }) });
  if (copy.error) throw new BreakError('copy-unreadable', copy.error.code);
  // the end of the list nothing uses: taken out (only when the copy was read to the end and every entry of the list has
  // its part)
  let linkDrop = [], listWhy = 'before', unsearched = [];
  const named = new Map(); // number -> the part the search found it in
  if (refs.length && !wholeRead(copy)) { unsearched = copy.unsearched; listWhy = unsearched.length ? 'unsearched' : 'notWhole'; }
  else if (!refs.every((r) => r.path && has(r.path))) listWhy = 'missing';
  else if (refs.length) {
    const firstOf = new Map();
    refs.forEach((r, i) => { if (!firstOf.has(r.path)) firstOf.set(r.path, i + 1); });
    const usedEntry = (r) => { const t = copy.targets.find((x) => x.listed && x.index === firstOf.get(r.path)); return !t || t.uses > 0; };
    let k = refs.length;
    while (k > 0 && !usedEntry(refs[k - 1])) k--;
    linkDrop = refs.slice(k);
  }
  const first = { out, copy };
  while (linkDrop.length) {
    say({ what: 'verify', step: 2 });
    out = await writeAll(linkDrop);
    // every part of this copy, also the ones the reader above does not read: a number past the end of its list?
    const end = refs.length - linkDrop.length;
    let last = 0;
    const s = await searchPackage(out.blob, (part, v) => { for (const n of numbersIn(v)) if (n > end && n <= refs.length) { if (!named.has(n)) named.set(n, part); if (n > last) last = n; } }, { onProgress: (p) => say({ ...p, what: 'verify', step: 2 }) });
    if (s.unsearched.length) { unsearched = s.unsearched; listWhy = 'unsearched'; linkDrop = []; } else if (last) { linkDrop = refs.slice(last); continue; }
    break;
  }
  if (linkDrop.length) {
    say({ what: 'verify', step: 3 });
    copy = await findLinks(out.blob, { rowsLeft: READ.rows, onProgress: (p) => say({ ...p, what: 'verify', step: 3 }) });
    // (never given when it reads worse than the copy with its whole list: a part gone missing, a number naming nothing)
    if (copy.error || copy.counts.missingParts > first.copy.counts.missingParts || copy.counts.broken > first.copy.counts.broken || !wholeRead(copy)) { linkDrop = []; listWhy = 'check'; }
  }
  if (!linkDrop.length) ({ out, copy } = first);
  counts.linksRemoved = linkDrop.length;
  const changed = [...out.rep.keys()].map((k) => dir.byName.get(k).name);
  const removedParts = [...out.rem].map((k) => dir.byName.get(k).name);
  return {
    // (copied: parts, so an entry for a folder is not one)
    blob: out.blob, changed, removed: removedParts, copied: dir.list.filter((x) => !isFolder(x)).length - changed.length - removedParts.length,
    counts, frozen: stats.frozen, left: stats.left, called: stats.called, names: nameRows, rules: stats.rules, macros, copy,
    signed, listWhy, named: [...named].map(([index, part]) => ({ index, part })), unsearched,
  };
}

// the bytes read told about every MiB (and at the end, by the caller's last step)
function counter(tell) { let got = 0; return (n) => { got += n; if (got >= 1048576) { tell(got); got = 0; } }; }
// the reader read the copy to the end (no part missing or not read, no formula read in part)
const wholeRead = (r) => !r.counts.missingParts && !r.counts.unreadSheets && !r.counts.longFormulas && !r.counts.over && !r.counts.unsearched;
// the formulas of a part that is not a worksheet (charts, drawings, controls, tables, PivotTable caches, macro sheets)
const FORMULA_TEXT = new Set(['f', 'nf', 'sqref', 'formula', 'formula1', 'formula2', 'calculatedColumnFormula', 'totalsRowFormula']);
const FORMULA_ATTR = /^(macro|textlink|fmla[A-Za-z]*|name|ref|refersTo|linkedCell|listFillRange|cellRange|formula|sourceName|cell|location|link|linkTarget)$/;
function formulasInPart(text, each) {
  let into = null;
  parseXml(new TextEncoder().encode(text), {
    open: (n, a) => { for (const k in a) if (FORMULA_ATTR.test(k.replace(/^.*:/, '')) || (n === 'cfvo' && k === 'val')) each(a[k]); if (FORMULA_TEXT.has(n)) into = ''; },
    close: (n) => { if (FORMULA_TEXT.has(n) && into !== null) { each(into); into = null; } },
    text: (t) => { if (into !== null && into.length < 1 << 20) into += t; },
  });
}

// The texts between the tags of an older VML drawing (the formulas of its controls are such texts, and so are the words on
// its buttons, which count too) and its attributes that begin with # (a link to a name), each on its own: a ' in one is
// not the start of a quoted sheet that ends in another
function vmlTexts(text, each) {
  const say = (t) => { let s = t; try { s = decodeEntities(t); } catch { /* as it is written */ } each(s); };
  const t = text.replace(/<!\[CDATA\[|\]\]>/g, '');
  for (const m of t.matchAll(/>([^<]+)/g)) if (m[1].trim()) say(m[1].trim());
  for (const m of t.matchAll(/=\s*(?:"#([^"<]*)"|'#([^'<]*)')/g)) say(m[1] || m[2] || '');
}
// a formula left because it calls a name that is a name of another workbook
function calledOut(stats, sheet, place, text) { stats.counts.called++; if (stats.called.length < LIMITS.rows) stats.called.push({ sheet, place, text: cut(text) }); }

// ---------- one worksheet ----------
// The sheet's XML through a raw-text stream: the elements the handler wants (cells, the rules blocks, the extension
// list) are held whole and given to handler.block(raw, name), which returns the text to write (null: as it was); all
// other text is written as it was. When `d` (a deflater) is given, the text goes into it.
async function readSheet(src, w, L, step, h, d = null) {
  const x = w.x;
  if (x.usize > L.sheet) throw new BreakError('too-big', `sheet:${L.sheet}`);
  let dec = null, buf = '', mark = 0;
  const stack = [];
  let cap = null; // { depth, parts, len }
  const out = [];
  let outLen = 0;
  const emit = async (t) => { if (!d || !t) return; out.push(t); outLen += t.length; if (outLen >= 1048576) { await d.push(out.join('')); out.length = 0; outLen = 0; } };
  const hold = (t) => { if (!t) return; cap.parts.push(t); cap.len += t.length; if (cap.len > cap.max) throw new BreakError('too-big', `${cap.cell ? 'cell' : 'block'}:${cap.max}`); };
  const feed = async (str, last) => {
    let s = buf ? buf + str : str;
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
        if (top === undefined || top.q !== m.q) throw new BreakError('damaged', `</${m.q}> does not close <${top ? top.q : ''}>`);
        if (cap && stack.length + 1 === cap.depth) {
          hold(s.slice(mark, m.e)); mark = m.e;
          const raw = cap.parts.length === 1 ? cap.parts[0] : cap.parts.join('');
          cap = null;
          const r = h.block(raw, name);
          await emit(r == null ? raw : r);
        }
        continue;
      }
      if (!cap && h.want(name, stack)) {
        await emit(s.slice(mark, m.s)); mark = m.s;
        if (m.k === 'empty') { const raw = s.slice(m.s, m.e); mark = m.e; const r = h.block(raw, name); await emit(r == null ? raw : r); continue; }
        const isCell = name === 'c' && !!L.cell;
        cap = { depth: stack.length + 1, parts: [], len: 0, cell: isCell, max: isCell ? L.cell : L.block };
      }
      else if (!cap && SEEN[name] && h.see) h.see(name, s.slice(m.s + 1 + m.q.length, m.e - (m.k === 'empty' ? 2 : 1)));
      if (m.k === 'open') { if (stack.length >= L.depth) throw new BreakError('too-big', `depth:${L.depth}`); stack.push({ q: m.q, name }); }
    }
    // the text up to the markup not yet complete: written or held; the rest waits for more text
    const keep = pos < s.length && !last ? s.indexOf('<', pos) : -1;
    const cut = keep >= 0 ? keep : s.length;
    if (cap) hold(s.slice(mark, cut)); else await emit(s.slice(mark, cut));
    buf = keep >= 0 ? s.slice(keep) : '';
    if (buf.length > L.block) throw new BreakError('too-big', `block:${L.block}`);
  };
  try {
    for await (const chunk of entryChunks(src, asEntry(x), L.sheet)) {
      if (!dec) {
        if ((chunk[0] === 0xff && chunk[1] === 0xfe) || (chunk[0] === 0xfe && chunk[1] === 0xff)) throw new BreakError('utf16', x.name);
        dec = new TextDecoder('utf-8', { ignoreBOM: true });
      }
      await feed(dec.decode(chunk, { stream: true }), false);
      step(chunk.length);
    }
  } catch (err) { throw wrapRead(err, 'sheet', L.sheet); }
  if (!dec) throw new BreakError('damaged', `${x.name} is empty`);
  await feed(dec.decode(), true);
  if (buf.trim()) throw new BreakError('damaged', 'cut off');
  if (stack.length) throw new BreakError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  if (d && out.length) await d.push(out.join(''));
}

// Elements of a worksheet outside its cells and rules whose attributes can hold a defined name (a control's cell and
// macro, a linked object, a hyperlink to a name, a source of Data > Consolidate)
const SEEN = { __proto__: null, controlPr: ['macro', 'linkedCell', 'listFillRange'], objectPr: ['macro'], oleObject: ['link'], hyperlink: ['location'], dataRef: ['name'] };

// The handler of one worksheet's stream. decide: the first read (shared formula groups, the names used, whether the
// sheet changes); otherwise the second read writes. Both reads take the same decisions from the same text.
function sheetHandler(w, { linked, calls = () => false, opt, noteUses, decide, stats, onChange = () => {} }) {
  const counts = stats.counts, sheet = w.name;
  const leave = (place, why) => { if (decide) { counts[why]++; if (stats.left.size < 100000) stats.left.set(`cell\u0000${sheet}\u0000${place}`, why); } };
  return {
    see(name, body) { if (decide) { const a = parseAttrs(body, XML_LIMITS); for (const k of SEEN[name]) if (a[k]) noteUses(a[k]); } },
    want(name, stack) {
      const parent = stack.length ? stack[stack.length - 1].name : '';
      if (name === 'c') return parent === 'row';
      return stack.length === 1 && (name === 'dataValidations' || name === 'conditionalFormatting' || name === 'extLst');
    },
    block(raw, name) {
      if (name === 'c') return cell(raw);
      if (name === 'dataValidations') return validations(raw);
      if (name === 'conditionalFormatting') return conditional(raw);
      if (name === 'extLst') return extList(raw);
      return null;
    },
  };

  // ---- a cell ----
  function cell(raw) {
    if (raw.indexOf('<f') < 0 && raw.indexOf(':f') < 0) return null;
    const t = tree(raw), c = t.kids[0];
    if (!c) return null;
    const f = kid(c, 'f');
    if (!f) return null;
    const ca = attrsOf(raw, c), fa = attrsOf(raw, f);
    const text = textOf(raw, f);
    const ref = ca.r || '';
    const kind = fa.t || 'normal';
    const v = kid(c, 'v');
    const type = ca.t || 'n';
    const vText = v ? raw.slice(v.oe, v.cs) : null;
    // (a formula's string may be saved as a CDATA section: read as its text, 2026-12-13 review)
    const hasValue = !!v && (type === 'str' ? !v.kids.length && textOf(raw, v) !== null : !v.empty && vText !== '' && !v.kids.length && vText.indexOf('<') < 0);
    const odd = ca.cm !== undefined || ca.vm !== undefined ? 'metadata' : (type === 's' || type === 'inlineStr') ? 'oddType' : null;
    if (kind === 'shared' && fa.si !== undefined) {
      const si = fa.si;
      let g = w.groups.get(si);
      if (decide) {
        if (!g) { g = { cells: 0, viaName: false, linked: false, allValues: true, odd: false, master: false, text: '', place: '' }; w.groups.set(si, g); }
        if (text) { g.master = true; g.text = text; g.linked = linked(text); g.place = fa.ref || ref; }
        g.cells++;
        if (!hasValue) g.allValues = false;
        if (odd) g.odd = true;
        return null;
      }
      if (!g || !g.freeze) return null;
      return freeze(raw, c, f, v, type, ref, text || null, g);
    }
    if (text === null) { if (decide) { leave(ref, 'oddType'); noteUses(raw.slice(f.oe, f.cs)); } return null; }
    if (!linked(text)) { if (decide) { noteUses(text); if (calls(text)) calledOut(stats, sheet, kind === 'array' && fa.ref ? fa.ref : ref, text); } return null; }
    const place = kind === 'array' && fa.ref ? fa.ref : ref;
    if (kind === 'dataTable') { leave(place, 'dataTable'); if (decide) noteUses(text); return null; }
    if (odd) { leave(place, odd); if (decide) noteUses(text); return null; }
    if (!hasValue) { leave(place, 'noValue'); if (decide) noteUses(text); return null; }
    if (decide) { w.todo = true; stats.plan.cells++; if (!namesOther(text)) stats.plan.viaName++; return null; }
    if (kind === 'array') counts.arrays++;
    return freeze(raw, c, f, v, type, ref, text, null);
  }
  // the cell without its formula: the saved result kept (a formula's string as an inline string)
  function freeze(raw, c, f, v, type, ref, text, group) {
    onChange();
    counts.frozen++;
    if (type === 'e') counts.frozenErrors++;
    if (group ? group.viaName : !namesOther(text)) counts.viaName++;
    if (group && text) counts.sharedGroups++;
    const vRaw = raw.slice(v.oe, v.cs), value = type === 'str' ? textOf(raw, v) || '' : decodeEntities(vRaw);
    if (stats.frozen.length < LIMITS.rows && (long(text) || long(value))) counts.cut++;
    if (stats.frozen.length < LIMITS.rows) stats.frozen.push({ sheet, cell: ref, formula: cut(text !== null ? text : group ? `(shared with ${group.place})` : ''), value: cut(value), type });
    else counts.over++;
    if (type !== 'str') return raw.slice(0, f.s) + raw.slice(f.e);
    counts.frozenText++;
    const P = prefix(c.q);
    const open = setAttr(raw.slice(c.s, c.oe), 't', 'inlineStr');
    const kids = c.kids.filter((k) => k !== f).map((k) => (k === v ? `<${P}is><${P}t xml:space="preserve">${vRaw}</${P}t></${P}is>` : raw.slice(k.s, k.e)));
    return open + kids.join('') + `</${c.q}>`;
  }

  // ---- rules ----
  function linkedRule(fs) { return fs.some((f) => linked(f)); }
  function validations(raw) {
    const t = tree(raw), top = t.kids[0];
    if (!top) return null;
    const drop = new Set();
    for (const n of top.kids) {
      if (n.name !== 'dataValidation') continue;
      const fs = textsUnder(raw, n, new Set(['formula1', 'formula2']));
      if (!linkedRule(fs)) { if (decide) fs.forEach(noteUses); continue; }
      if (decide && !fs.some(namesOther)) stats.plan.rules.validation++;
      if (opt.validation) { drop.add(n); if (decide) { w.todo = true; counts.validationRemoved++; rule('validation', attrsOf(raw, n).sqref); } }
      else { if (decide) { counts.validationLeft++; fs.forEach(noteUses); } }
    }
    if (!drop.size || decide) return null;
    onChange();
    const left = top.kids.filter((n) => n.name === 'dataValidation' && !drop.has(n)).length;
    if (!left) return '';
    return setAttr(raw.slice(top.s, top.oe), 'count', String(left)) + without(raw, top, drop).slice(top.oe);
  }
  function conditional(raw) {
    const t = tree(raw), top = t.kids[0];
    if (!top) return null;
    const drop = new Set();
    for (const n of top.kids) {
      if (n.name !== 'cfRule') continue;
      const fs = n.kids.filter((k) => k.name === 'formula').map((k) => textOf(raw, k) || '');
      // (the limits of a colour scale, data bar or icon set: a number or a formula in val)
      for (const k of n.kids) if (k.name === 'colorScale' || k.name === 'dataBar' || k.name === 'iconSet') for (const v of k.kids) if (v.name === 'cfvo') { const val = attrsOf(raw, v).val; if (val) fs.push(val); }
      if (!linkedRule(fs)) { if (decide) fs.forEach(noteUses); continue; }
      if (decide && !fs.some(namesOther)) stats.plan.rules.format++;
      if (opt.formats) {
        drop.add(n);
        // (the Excel 2010 copy of this rule in the extension list, named by its id, goes with it)
        for (const id of textsUnder(raw, n, new Set(['id']))) w.droppedIds.add(id.trim());
        if (decide) { w.todo = true; counts.formatsRemoved++; rule('format', attrsOf(raw, top).sqref); }
      } else if (decide) { counts.formatsLeft++; fs.forEach(noteUses); }
    }
    if (!drop.size || decide) return null;
    onChange();
    if (top.kids.every((n) => n.name !== 'cfRule' || drop.has(n))) return '';
    return without(raw, top, drop);
  }
  // the extension list: the Excel 2010 data validations and conditional formats (other extensions as they are)
  function extList(raw) {
    const t = tree(raw), top = t.kids[0];
    if (!top) return null;
    const F = new Set(['f']);
    let dirty = false;
    const drops = new Map(); // node -> Set of kids dropped
    const dropKid = (parent, k) => { if (!drops.has(parent)) drops.set(parent, new Set()); drops.get(parent).add(k); dirty = true; };
    const counted = new Map(); // node -> new count
    for (const e of top.kids) {
      if (e.name !== 'ext') continue;
      let kept = 0, any = 0;
      for (const box of e.kids) {
        any++;
        if (box.name === 'dataValidations') {
          let left = 0;
          for (const n of box.kids) {
            if (n.name !== 'dataValidation') continue;
            const fs = textsUnder(raw, n, F);
            const formulas = n.kids.filter((k) => k.name === 'formula1' || k.name === 'formula2').flatMap((k) => textsUnder(raw, k, F));
            if (decide && linkedRule(formulas) && !formulas.some(namesOther)) stats.plan.rules.validation++;
            if (linkedRule(formulas) && opt.validation) { dropKid(box, n); if (decide) { counts.validationRemoved++; rule('validation', sqrefOf(raw, n)); } }
            else { left++; if (decide) { if (linkedRule(formulas)) counts.validationLeft++; fs.forEach(noteUses); } }
          }
          if (!left && drops.has(box)) dropKid(e, box); else { kept++; if (drops.has(box)) counted.set(box, left); }
        } else if (box.name === 'conditionalFormattings') {
          let leftBox = 0;
          for (const cf of box.kids) {
            if (cf.name !== 'conditionalFormatting') { leftBox++; continue; }
            let leftRules = 0;
            for (const r of cf.kids) {
              if (r.name !== 'cfRule') continue;
              const formulas = textsUnder(raw, r, F);
              const id = attrsOf(raw, r).id;
              const linked = linkedRule(formulas);
              if (decide && linked && !formulas.some(namesOther)) stats.plan.rules.format++;
              if ((linked && opt.formats) || (id && w.droppedIds.has(id.trim()))) { dropKid(cf, r); if (decide && linked && opt.formats) { counts.formatsRemoved++; rule('format', sqrefOf(raw, cf)); } }
              else { leftRules++; if (decide) { if (linked) counts.formatsLeft++; formulas.forEach(noteUses); } }
            }
            if (!leftRules && drops.has(cf)) dropKid(box, cf); else leftBox++;
          }
          if (!leftBox && drops.has(box)) dropKid(e, box); else kept++;
        } else { kept++; if (decide) textsUnder(raw, box, F).forEach(noteUses); }
      }
      if (any && !kept) dropKid(top, e);
    }
    if (!dirty) return null;
    if (decide) { w.todo = true; return null; }
    onChange();
    if (top.kids.every((e) => e.name !== 'ext' || (drops.get(top) && drops.get(top).has(e)))) return '';
    const memo = new Map();
    const touched = (n) => { if (memo.has(n)) return memo.get(n); const t = drops.has(n) || counted.has(n) || n.kids.some(touched); memo.set(n, t); return t; };
    const emitNode = (n) => {
      const d = drops.get(n);
      if (!touched(n)) return raw.slice(n.s, n.e);
      const open = counted.has(n) ? setAttr(raw.slice(n.s, n.oe), 'count', String(counted.get(n))) : raw.slice(n.s, n.oe);
      const out = [open];
      let p = n.oe;
      for (const k of n.kids) { out.push(raw.slice(p, k.s)); if (!d || !d.has(k)) out.push(emitNode(k)); p = k.e; }
      out.push(raw.slice(p, n.e));
      return out.join('');
    };
    return emitNode(top);
  }
  function rule(kind, place) { stats.rules.push({ kind, sheet, place: place || '' }); }
}
const sqrefOf = (raw, n) => { const s = n.kids.find((k) => k.name === 'sqref'); return s ? (textOf(raw, s) || '').trim() : ''; };
const long = (s) => s != null && String(s).length > LIMITS.text;
const cut = (s) => { s = String(s == null ? '' : s); if (s.length <= LIMITS.text) return s; let k = LIMITS.text; const c = s.charCodeAt(k - 1); if (c >= 0xd800 && c <= 0xdbff) k--; return s.slice(0, k) + '…'; };
