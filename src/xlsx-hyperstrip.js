// Remove Hyperlinks from Excel: writes a copy of a workbook (.xlsx, .xlsm, .xltx, .xltm) with its hyperlinks taken out
// and the rest kept. No DOM here: the worker (src/xlsx-hyperstrip-worker.js) and the Node tests (tests/xlsx-hyperstrip.mjs)
// both use it. The file chosen is never changed; the copy is new.
//
//   removeHyperlinks(input, { cells, formulas, shapes, look, onProgress, limits }) -> { error: { code, detail } } or
//   { blob, format, counts, left, changed, copied, macros, copy }
//     cells     each sheet's <hyperlinks> block taken out (ECMA-376 Part 1 18.3.1.47), and the sheet's hyperlink
//               relationships that nothing else in the sheet names
//     formulas  a cell whose formula is one HYPERLINK(...) call and nothing else becomes the value saved with it (text
//               written as text typed in the cell); every other HYPERLINK formula is left, with its reason
//     shapes    a:hlinkClick, a:hlinkHover and a:hlinkMouseOver taken out of drawings and charts (20.1.2.2.23), and their
//               relationships when nothing else names them
//     look      'keep' (the default: as Range.ClearHyperlinks, "Only hyperlinks will be removed; all other cell
//               content, such as text and formatting, will be unaffected") or 'plain': a cell taken out of a link whose
//               style is Excel's Hyperlink or Followed Hyperlink cell style (cellStyle builtinId 8 or 9) with that
//               style's own font gets a new cell format: the same, with the Normal style and the Normal style's font
//   Once a formula is taken out, the calculation chain (xl/calcChain.xml) is left out of the copy, as Break Links in
//   Excel does (src/xlsx-break.js): ISO/IEC 29500 allows at most one and says an application can build it when it
//   loads the workbook.
//
// What is keyed: in one sheet, a cell by its row and column (cells without r= get the column after the one before),
// a shared formula by its si, a relationship by its Id within its own part (the same rId in two sheets is two keys);
// a cell format by its index into cellXfs (the same in every sheet). No text from the file is a key.
//
// What is left, and said: HYPERLINK inside a longer formula, saved without its value, in an array formula, in a cell
// with dynamic array or data type metadata (cm, vm), in a shared formula with a cell that cannot be turned into its
// value, in a cell typed as shared or inline text; HYPERLINK in defined names (counted); older VML drawings with an
// address (counted, not changed); VBA code (not read).
//
// The package and a worksheet are read and written as Convert Excel 1904 Date System to 1900 does (src/xlsx-date-system.js,
// after src/xlsx-break.js), written here again so that this page does not load that engine: the ZIP through its central
// directory, unchanged parts copied as their compressed bytes, a worksheet read as a stream twice (first to decide:
// its shared formulas, its hyperlinks and the relationship ids it names; then to write), never held as one string.

import { ReadError, byteSource, entryChunks, entryBytes, crc32 } from './sheet-read/zip.js';
import { parseAttrs, decodeEntities, XML_LIMITS } from './sheet-read/xml.js';
import { LIMITS as BREAK } from './xlsx-break-limits.js';
import { hyperlinkCalls, readHyperlinks } from './xlsx-hyperlinks.js';

// The limits: the same values as Break Links in Excel (src/xlsx-break-limits.js, where each is explained): the file,
// ZIP entries, a part held whole (a sheet's relationships, a drawing, the styles), one sheet read as a stream, one
// cell's XML, a sheet's <hyperlinks> block, depth of elements in a held block, characters of one tag. RANGES: links over
// a range of cells whose cells are given the plain look, per sheet (the cells of links past it keep their look, counted;
// set, not measured: a cell is looked up only in the ranges that reach its row).
export const LIMITS = { bytes: BREAK.bytes, entries: BREAK.entries, part: BREAK.part, sheet: BREAK.sheet, cell: BREAK.cell, block: BREAK.block, depth: BREAK.depth, tag: BREAK.tag };
export const RANGES = 10000;
export const LEFT_LISTED = 1000; // formula cells left, named one by one (all are counted)
const COLS = 16384;

export class StripError extends Error { constructor(code, detail = '') { super(detail ? `${code}: ${detail}` : code); this.code = code; this.detail = detail; } }

// ---------- the markup of a part, read as raw text (as src/xlsx-break.js) ----------
function nextMark(s, from, L) {
  const lt = s.indexOf('<', from);
  if (lt < 0) return { k: 'none' };
  const c = s.charCodeAt(lt + 1);
  if (c !== c) return null;
  if (c === 63) { const e = s.indexOf('?>', lt + 2); if (e < 0) { if (s.length - lt > L.tag) throw new StripError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 2 }; }
  if (c === 33) {
    if (s.length - lt < 9 && !s.startsWith('<!--', lt)) return null;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) { if (s.length - lt > L.tag) throw new StripError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) { if (s.length - lt > L.tag) throw new StripError('too-big', `tag:${L.tag}`); return null; } return { k: 'skip', s: lt, e: e + 3 }; }
    throw new StripError('damaged', 'a document type or other <! construct');
  }
  let q = 0, j = lt + 1;
  const n = s.length, stop = Math.min(n, lt + L.tag + 1);
  for (; j < stop; j++) {
    const ch = s.charCodeAt(j);
    if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break; else if (ch === 60) throw new StripError('damaged', '< inside a tag');
  }
  if (j >= stop) { if (stop < n || n - lt > L.tag) throw new StripError('too-big', `tag:${L.tag}`); return null; }
  if (c === 47) return { k: 'close', s: lt, e: j + 1, q: s.slice(lt + 2, j).trim() };
  const empty = s.charCodeAt(j - 1) === 47;
  let k = lt + 1;
  while (k < j) { const ch = s.charCodeAt(k); if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break; k++; }
  const name = s.slice(lt + 1, k);
  if (!name) throw new StripError('damaged', 'tag without a name');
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
    if (m === null) throw new StripError('damaged', 'cut off');
    if (m.k === 'none') break;
    pos = m.e;
    if (m.k === 'skip') continue;
    const top = stack[stack.length - 1];
    if (m.k === 'close') {
      if (stack.length < 2 || top.q !== m.q) throw new StripError('damaged', `</${m.q}> does not close <${top.q || ''}>`);
      top.cs = m.s; top.e = m.e; stack.pop(); continue;
    }
    const node = { q: m.q, name: local(m.q), s: m.s, oe: m.e, cs: m.e, e: m.e, kids: [], empty: m.k === 'empty' };
    top.kids.push(node);
    if (m.k === 'open') { if (stack.length > L.depth) throw new StripError('too-big', `depth:${L.depth}`); stack.push(node); }
  }
  if (stack.length > 1) throw new StripError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  return root;
}
const kid = (node, name) => node.kids.find((k) => k.name === name) || null;
const tagBody = (raw, node) => raw.slice(node.s + 1 + node.q.length, node.oe - (node.empty ? 2 : 1));
const attrsOf = (raw, node) => wrapXml(() => parseAttrs(tagBody(raw, node), XML_LIMITS));
const wrapXml = (f) => { try { return f(); } catch (err) { if (err instanceof ReadError) throw new StripError(err.code === 'too-big' ? 'too-big' : 'damaged', err.code === 'too-big' ? `attrs:${XML_LIMITS.attrs}` : err.why); throw err; } };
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

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
async function readDirectory(src, L) {
  const size = src.size;
  if (size < 22) throw new StripError('damaged', 'too short for a ZIP');
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + u16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new StripError('damaged', 'no end of central directory');
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) throw new StripError('zip64');
  const count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (u16(tail, e + 4) !== 0 || u16(tail, e + 6) !== 0) throw new StripError('damaged', 'split ZIP');
  if (count > L.entries) throw new StripError('too-big', `entries:${L.entries}`);
  if (cdOff + cdSize > size - tailLen + e) throw new StripError('damaged', 'central directory outside the file');
  const cd = await src.read(cdOff, cdSize);
  const list = [], byName = new Map(), dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new StripError('damaged', 'central directory entry');
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new StripError('damaged', 'central directory entry cut');
    const x = {
      made: u16(cd, p + 4), need: u16(cd, p + 6), flags: u16(cd, p + 8), method: u16(cd, p + 10), time: u16(cd, p + 12), date: u16(cd, p + 14),
      crc: u32(cd, p + 16), csize: u32(cd, p + 20), usize: u32(cd, p + 24), inAttr: u16(cd, p + 36), exAttr: u32(cd, p + 38), lho: u32(cd, p + 42),
      raw: cd.slice(p + 46, p + 46 + nlen),
    };
    if (x.csize === 0xffffffff || x.usize === 0xffffffff || x.lho === 0xffffffff) throw new StripError('zip64');
    if (x.flags & 1) throw new StripError('encrypted');
    x.name = dec.decode(x.raw).replace(/\\/g, '/').replace(/^\/+/, '');
    p += 46 + nlen + xlen + clen;
    const key = x.name.toLowerCase();
    if (byName.has(key)) throw new StripError('damaged', 'the same part twice');
    byName.set(key, x);
    list.push(x);
  }
  return { list, byName };
}
async function dataStart(src, x) {
  if (x.lho + 30 > src.size) throw new StripError('damaged', 'local header outside the file');
  const h = await src.read(x.lho, 30);
  if (u32(h, 0) !== 0x04034b50) throw new StripError('damaged', 'local header');
  const start = x.lho + 30 + u16(h, 26) + u16(h, 28);
  if (start + x.csize > src.size) throw new StripError('damaged', 'entry runs past the end of the file');
  return start;
}
const asEntry = (x) => ({ name: x.name, flags: x.flags, method: x.method, crc: x.crc, csize: x.csize, usize: x.usize, lho: x.lho });
const wrapRead = (err, what, max) => (err instanceof ReadError ? new StripError(err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', err.code === 'too-big' ? `${what}:${max}` : err.why) : err);
async function partBytes(src, x, L) {
  if (x.usize > L.part) throw new StripError('too-big', `part:${L.part}`);
  try { return await entryBytes(src, asEntry(x), L.part); } catch (err) { throw wrapRead(err, 'part', L.part); }
}
async function partText(src, x, L) {
  const b = await partBytes(src, x, L);
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) throw new StripError('utf16', x.name);
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);
}
// a deflater fed text: { push(text), end() -> { data, crc, usize } }; text is encoded about 1 MiB at a time
function deflater() {
  const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter();
  const done = new Response(cs.readable).arrayBuffer();
  done.catch(() => {}); // (dropped: the abort rejects it, and no one waits for it then; end() still awaits it)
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
async function writePackage(src, input, dir, replaced, dropped = new Set()) {
  const parts = [], central = [];
  let off = 0, small = [], smallLen = 0;
  const flushSmall = () => { if (!small.length) return; const u = new Uint8Array(smallLen); let o = 0; for (const s of small) { u.set(s, o); o += s.length; } parts.push(u); small = []; smallLen = 0; };
  const keep = (b) => { if (b instanceof Uint8Array && b.length < 65536) { small.push(b); smallLen += b.length; if (smallLen >= 4194304) flushSmall(); } else { flushSmall(); parts.push(b); } off += b instanceof Uint8Array ? b.length : b.size; };
  const isBlob = !(input instanceof Uint8Array) && !(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input);
  for (const x of dir.list) {
    if (dropped.has(x.name.toLowerCase())) continue;
    const lho = off;
    let crc = x.crc, csize = x.csize, usize = x.usize, method = x.method, data;
    const now = replaced.get(x.name.toLowerCase());
    if (now) { data = now.data; crc = now.crc; csize = data.length; usize = now.usize; method = 8; }
    else {
      const at = await dataStart(src, x);
      if (isBlob && csize >= 65536) data = input.slice(at, at + csize);
      else { data = csize ? await src.read(at, csize) : new Uint8Array(0); if (data.length !== csize) throw new StripError('damaged', 'entry cut'); data = data.slice(); }
    }
    const flags = x.flags & ~8 & 0xffff;
    const need = Math.max(20, x.need & 0xff) | (x.need & 0xff00);
    const h = new Uint8Array(30 + x.raw.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, need, true); v.setUint16(6, flags, true); v.setUint16(8, method, true);
    v.setUint16(10, x.time, true); v.setUint16(12, x.date, true); v.setUint32(14, crc, true); v.setUint32(18, csize, true); v.setUint32(22, usize, true);
    v.setUint16(26, x.raw.length, true); v.setUint16(28, 0, true); h.set(x.raw, 30);
    keep(h); keep(data);
    if (off > 0xfffffffe) throw new StripError('too-big', `bytes:${LIMITS.bytes}`);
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

// a file that is not a ZIP: a compound file (a password to open, or an .xls), XML Spreadsheet 2003, a web page
async function notZip(src, head) {
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    try {
      const { openCfb } = await import('./sheet-read/cfb.js');
      const names = new Set((await openCfb(src, {})).streams.keys());
      if ((names.has('encryptioninfo') && names.has('encryptedpackage')) || [...names].some((n) => n.startsWith('\u0006dataspaces/'))) return new StripError('encrypted');
      if (names.has('workbook') || names.has('book')) return new StripError('xls');
      return new StripError('not-zip');
    } catch (e) {
      if (e instanceof ReadError && e.code === 'too-big') return new StripError('xls');
      return new StripError('damaged', String(e && e.message || e));
    }
  }
  const t = new TextDecoder().decode(head).replace(/^﻿/, '').trimStart().toLowerCase();
  if (/^<\?xml/.test(t) && /urn:schemas-microsoft-com:office:spreadsheet/.test(t)) return new StripError('xml2003');
  if (/^<(!doctype html|html|table|meta)/.test(t)) return new StripError('html');
  return new StripError('not-zip');
}

// ---------- one worksheet ----------
// The sheet's XML through a raw-text stream: the elements the handler wants (cells, the hyperlinks block) are held
// whole and given to handler.block(raw, name), which returns the text to write (null: as it was); handler.row(tag)
// hears each row open; handler.tag(tag) hears every other tag outside sheetData and outside a held block; all other
// text is written as it was. With `d` (a deflater) the text goes into it.
async function readSheet(src, x, L, step, h, d = null) {
  if (x.usize > L.sheet) throw new StripError('too-big', `sheet:${L.sheet}`);
  let dec = null, buf = '', mark = 0;
  const stack = [];
  let cap = null, inData = false;
  const out = [];
  let outLen = 0;
  const emit = async (t) => { if (!d || !t) return; out.push(t); outLen += t.length; if (outLen >= 1048576) { await d.push(out.join('')); out.length = 0; outLen = 0; } };
  const hold = (t) => { if (!t) return; cap.parts.push(t); cap.len += t.length; if (cap.len > cap.max) throw new StripError('too-big', `${cap.cell ? 'cell' : 'block'}:${cap.max}`); };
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
        if (top === undefined || top.q !== m.q) throw new StripError('damaged', `</${m.q}> does not close <${top ? top.q : ''}>`);
        if (name === 'sheetData' && stack.length === 1) inData = false;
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
        if (name === 'row' && stack.length && stack[stack.length - 1].name === 'sheetData') h.row(s.slice(m.s, m.e));
        else if (!inData && name !== 'sheetData' && !h.want(name, stack)) h.tag(s.slice(m.s, m.e));
        if (h.want(name, stack)) {
          await emit(s.slice(mark, m.s)); mark = m.s;
          if (m.k === 'empty') { const raw = s.slice(m.s, m.e); mark = m.e; const r = h.block(raw, name); await emit(r == null ? raw : r); continue; }
          const isCell = name === 'c';
          cap = { depth: stack.length + 1, parts: [], len: 0, cell: isCell, max: isCell ? L.cell : L.block };
        }
      }
      if (m.k === 'open') { if (stack.length >= L.depth) throw new StripError('too-big', `depth:${L.depth}`); stack.push({ q: m.q, name }); if (name === 'sheetData' && stack.length === 2) inData = true; }
    }
    const keep = pos < s.length && !last ? s.indexOf('<', pos) : -1;
    const cut = keep >= 0 ? keep : s.length;
    if (cap) hold(s.slice(mark, cut)); else await emit(s.slice(mark, cut));
    buf = keep >= 0 ? s.slice(keep) : '';
    if (buf.length > L.block) throw new StripError('too-big', `block:${L.block}`);
  };
  try {
    for await (const chunk of entryChunks(src, asEntry(x), L.sheet)) {
      if (!dec) {
        if ((chunk[0] === 0xff && chunk[1] === 0xfe) || (chunk[0] === 0xfe && chunk[1] === 0xff)) throw new StripError('utf16', x.name);
        dec = new TextDecoder('utf-8', { ignoreBOM: true });
      }
      await feed(dec.decode(chunk, { stream: true }), false);
      step(chunk.length);
    }
  } catch (err) { throw wrapRead(err, 'sheet', L.sheet); }
  if (!dec) throw new StripError('damaged', `${x.name} is empty`);
  await feed(dec.decode(), true);
  if (buf.trim()) throw new StripError('damaged', 'cut off');
  if (stack.length) throw new StripError('damaged', `<${stack[stack.length - 1].q}> not closed`);
  if (d && out.length) await d.push(out.join(''));
}

// ---------- formulas ----------
// The formula is one HYPERLINK(...) call and nothing else, spaces around it allowed: from the call's ( the matching )
// is the formula's last character (text in double quotes, quoted sheet names and [brackets] skipped).
export function wholeCall(f) {
  let a = 0, b = f.length;
  const sp = (c) => c === 32 || c === 9 || c === 10 || c === 13;
  while (a < b && sp(f.charCodeAt(a))) a++;
  while (b > a && sp(f.charCodeAt(b - 1))) b--;
  if (b - a < 11 || f.slice(a, a + 10).toUpperCase() !== 'HYPERLINK(') return false;
  let depth = 0;
  for (let i = a + 9; i < b; i++) {
    const c = f.charCodeAt(i);
    if (c === 34 || c === 39) { // "text", 'name'
      i++;
      while (i < b) { if (f.charCodeAt(i) === c) { if (f.charCodeAt(i + 1) === c) { i += 2; continue; } break; } i++; }
      continue;
    }
    if (c === 91) { let d = 0; for (; i < b; i++) { const k = f.charCodeAt(i); if (k === 39) { i++; continue; } if (k === 91) d++; else if (k === 93 && --d === 0) break; } continue; }
    if (c === 40 || c === 123) depth++;
    else if (c === 41 || c === 125) { depth--; if (depth === 0) return i === b - 1; }
  }
  return false;
}
const hasCall = (f) => !!f && /hyperlink\s*\(/i.test(f) && hyperlinkCalls(f).length > 0;

// what a formula cell gets: 'freeze', 'off' (formulas not chosen), or the reason it is left
//   cell: { t, cm, vm, hasV, ft (the f element's t), shared (si or null), text }
//   group (shared formulas): { text, ok }
export function fateOf(cell, group, on) {
  if (cell.shared !== null) {
    if (!group || !hasCall(group.text)) return null;
    if (!on) return 'off';
    if (!wholeCall(group.text)) return 'inside';
    return group.ok ? 'freeze' : 'shared';
  }
  if (!hasCall(cell.text)) return null;
  if (!on) return 'off';
  if (cell.cm || cell.vm) return 'metadata';
  if (cell.ft === 'array') return 'array';
  if (cell.t === 's' || cell.t === 'inlineStr') return 'odd';
  if (!wholeCall(cell.text)) return 'inside';
  if (!cell.hasV) return 'noValue';
  return 'freeze';
}
// a cell may be turned into its value as part of a shared formula
const groupOk = (cell) => cell.hasV && !cell.cm && !cell.vm && cell.t !== 's' && cell.t !== 'inlineStr';
const LEFT_KEY = { inside: 'leftInside', noValue: 'leftNoValue', shared: 'leftShared', array: 'leftArray', metadata: 'leftMetadata', odd: 'leftOdd' };

const F_TAG = /<(?:[A-Za-z_][\w.-]*:)?f[\s>/]/;
// a formula cell read: its attributes, its formula and whether it has a value (t="str": a <v> element, even empty;
// else a <v> with text)
function formulaCell(raw, L) {
  const t = tree(raw, L), c = t.kids[0];
  if (!c) return null;
  const a = attrsOf(raw, c), f = kid(c, 'f'), v = kid(c, 'v');
  if (!f) return null;
  const fa = attrsOf(raw, f);
  const vText = v ? textOf(raw, v) : null;
  return {
    root: c, a, f, v,
    t: a.t || '', cm: a.cm !== undefined, vm: a.vm !== undefined,
    hasV: !!v && (a.t === 'str' ? vText !== null : !!vText),
    ft: fa.t || '', shared: fa.t === 'shared' && fa.si !== undefined ? String(fa.si) : null,
    text: textOf(raw, f) || '',
  };
}
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// a cell reference: { row (1-based), col (0-based) } or null
function refOf(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  return c <= COLS ? { row: Number(m[2]), col: c - 1 } : null;
}
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };

// ---------- the styles ----------
// Which cell formats are Excel's link look: cellStyles with builtinId 8 (Hyperlink) or 9 (Followed Hyperlink) name a
// cell style format (cellStyleXfs) by xfId; a cell format (cellXfs) with that xfId and the same fontId (0 when not
// written) has the look of the style; one with another font was given a font of its own.
function readStyles(raw, L) {
  const top = tree(raw, L).kids.find((k) => k.name === 'styleSheet');
  if (!top) return null;
  const xfsNode = kid(top, 'cellXfs'), sNode = kid(top, 'cellStyleXfs'), csNode = kid(top, 'cellStyles');
  const xfs = xfsNode ? xfsNode.kids.filter((k) => k.name === 'xf') : [];
  const sxf = sNode ? sNode.kids.filter((k) => k.name === 'xf').map((k) => attrsOf(raw, k)) : [];
  const link = new Set();
  let normal = '0';
  if (csNode) for (const k of csNode.kids) if (k.name === 'cellStyle') {
    const a = attrsOf(raw, k);
    if (a.builtinId === '8' || a.builtinId === '9') link.add(String(a.xfId ?? '0'));
    if (a.builtinId === '0') normal = String(a.xfId ?? '0');
  }
  const styleFont = (id) => { const k = Number(id); return k >= 0 && k < sxf.length ? String(sxf[k].fontId ?? '0') : null; };
  const kinds = xfs.map((n) => {
    const a = attrsOf(raw, n), xid = String(a.xfId ?? '0');
    if (!link.has(xid)) return 'none';
    return String(a.fontId ?? '0') === styleFont(xid) ? 'change' : 'own';
  });
  const added = [], map = new Map();
  return {
    kind: (s) => kinds[s] || 'none',
    // the index of the plain cell format for style s (made once)
    plain(s) {
      if (map.has(s)) return map.get(s);
      const n = xfs[s];
      let tag = raw.slice(n.s, n.oe);
      tag = setAttr(setAttr(tag, 'xfId', normal), 'fontId', styleFont(normal) ?? '0');
      added.push(tag + raw.slice(n.oe, n.e));
      const k = xfs.length + added.length - 1;
      map.set(s, k);
      return k;
    },
    added,
    write() {
      if (!added.length) return null;
      const open = setAttr(raw.slice(xfsNode.s, xfsNode.oe), 'count', String(xfs.length + added.length));
      return raw.slice(0, xfsNode.s) + open + raw.slice(xfsNode.oe, xfsNode.cs) + added.join('') + raw.slice(xfsNode.cs);
    },
  };
}

// ---------- counts ----------
// Every count is said on the page (src/tools/remove-hyperlinks-from-excel.js).
//   cellLinks: hyperlinks taken out of sheets; missingTarget: of them, links whose relationship was not in the file;
//   relsRemoved: hyperlink relationships taken out with their link (sheets, drawings, charts); orphanRels: hyperlink
//   relationships no link named, taken out; formulas: HYPERLINK formula cells turned into their value; leftInside,
//   leftNoValue, leftShared, leftArray, leftMetadata, leftOdd: HYPERLINK formula cells left, by reason; shapeLinks:
//   click links taken off shapes, pictures, their text and chart text (one per link: the copy in mc:Fallback is taken
//   out, not counted); hoverLinks: links shown on pointing (hlinkHover, hlinkMouseOver), taken out; cellsOff, formulasOff,
//   shapesOff: links of a kind not chosen, left; lookChanged: cells given the Normal look; lookOwnFont: cells of the
//   Hyperlink style with a font of their own (left); lookNoStyle: cells whose link look is not the Hyperlink style
//   (left); lookCap: links over a range past RANGES, whose cells keep their look; names: defined names with
//   HYPERLINK (left); vml: older VML drawing parts with an address (left); calcChain: the calculation chain left out;
//   diagramLinks: links in SmartArt (diagram data parts, left); tableFormulas: calculated column formulas of tables
//   with HYPERLINK (left); tableFormulasInCells: of tableFormulas, those whose column still has HYPERLINK formulas in
//   its cells in the copy (the same link as those cells, so counted in leftOver and not again); shapesUnlisted: of shapesOff, the links the reader of Extract Hyperlinks from Excel does not
//   list (chart text, links shown on pointing, a link without a relationship id);
//   leftOver: links the reader of Extract Hyperlinks from Excel finds in the copy; leftElse: links left in places that
//   reader does not look (vml + diagramLinks + tableFormulas - tableFormulasInCells + shapesUnlisted), so leftOver +
//   leftElse is every link left, each once.
export const newCounts = () => ({
  cellLinks: 0, missingTarget: 0, relsRemoved: 0, orphanRels: 0,
  formulas: 0, leftInside: 0, leftNoValue: 0, leftShared: 0, leftArray: 0, leftMetadata: 0, leftOdd: 0,
  shapeLinks: 0, hoverLinks: 0, cellsOff: 0, formulasOff: 0, shapesOff: 0,
  lookChanged: 0, lookOwnFont: 0, lookNoStyle: 0, lookCap: 0, names: 0, vml: 0, calcChain: false,
  diagramLinks: 0, tableFormulas: 0, tableFormulasInCells: 0, shapesUnlisted: 0, leftOver: 0, leftElse: 0,
});

const MAIN = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'xltx',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'xlsm',
  'application/vnd.ms-excel.template.macroEnabled.main+xml': 'xltm',
};
const DRAWING_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.drawing+xml',
  'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  'application/vnd.openxmlformats-officedocument.drawingml.chartshapes+xml',
]);
const CHART_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  'application/vnd.openxmlformats-officedocument.drawingml.chartshapes+xml',
]);
const DIAGRAM_DATA = 'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml';
const TABLE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml';
const LINK_ELS = new Set(['hlinkClick', 'hlinkHover', 'hlinkMouseOver']);
// the values of attributes with a prefix (r:id, r:embed, r:link …): a relationship id named there stays
const PREFIXED = /\s([A-Za-z_][\w.-]*):[A-Za-z_][\w.-]*\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const namedIds = (tag, into) => { PREFIXED.lastIndex = 0; for (let m; (m = PREFIXED.exec(tag));) if (m[1] !== 'xmlns') into.add(m[2] ?? m[3]); };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
// the text without the spans of the nodes given (nested ones inside a span taken with it): one pass, in pieces
function without(raw, nodes) {
  const out = [];
  let at = 0;
  for (const n of [...nodes].sort((a, b) => a.s - b.s)) { if (n.s < at) continue; out.push(raw.slice(at, n.s)); at = n.e; }
  out.push(raw.slice(at));
  return out.join('');
}

// a part's relationships with their spans: { x, raw, list: [{ id, type, external, path, node }] }
async function relsRaw(src, dir, part, L) {
  const x = dir.byName.get(relsOf(part).toLowerCase());
  if (!x) return { x: null, raw: '', list: [] };
  const raw = await partText(src, x, L), top = tree(raw, L).kids[0], list = [];
  if (top) for (const n of top.kids) if (n.name === 'Relationship') {
    const a = attrsOf(raw, n), external = a.TargetMode === 'External';
    list.push({ id: a.Id, type: typeOf(a.Type), external, path: external ? null : partPath(part, a.Target), node: n });
  }
  return { x, raw, list };
}

// ---------- the parts besides the sheets: drawings and charts (taken out), SmartArt and table formulas (counted) ----------
// the same for the copy (run) and for the counts shown before it (previewLinks), so the two cannot differ
const partType = (overrides, x) => (overrides.get(x.name.toLowerCase()) || {}).type || '';
const drawingParts = (dir, overrides) => dir.list.filter((x) => DRAWING_TYPES.has(partType(overrides, x)) || /^xl\/drawings\/[^/]+\.xml$/i.test(x.name));
const chartPart = (overrides, x) => CHART_TYPES.has(partType(overrides, x));
// the links of one drawing or chart: every link element (cut), the ids they name, and the count once per link; quiet:
// of those counted, the ones the reader of Extract Hyperlinks from Excel does not list in a drawing (links shown on
// pointing, a click link without a relationship id). mc:AlternateContent holds the same shape for several programs, so
// a link in it is counted in one branch only, the one the reader of Extract Hyperlinks from Excel reads: the first
// mc:Choice or mc:Fallback in it (in a well-formed file the first mc:Choice; mc:Fallback when there is no mc:Choice);
// the links of the other branches are cut, not counted (2026-12-21: a link in an mc:Fallback with no mc:Choice was cut
// and not counted)
function drawingLinks(raw, L) {
  const root = tree(raw, L), cut = [], ids = new Set();
  let clicks = 0, hovers = 0, quiet = 0;
  const walk = (n, quietBranch) => {
    let taken = false; // (n is an mc:AlternateContent: one of its branches taken)
    for (const c of n.kids) {
      if (LINK_ELS.has(c.name)) {
        cut.push(c);
        const id = idOf(attrsOf(raw, c));
        if (id) ids.add(id);
        if (!quietBranch) { if (c.name === 'hlinkClick') { clicks++; if (!id) quiet++; } else { hovers++; quiet++; } }
        continue;
      }
      const branch = n.name === 'AlternateContent' && (c.name === 'Choice' || c.name === 'Fallback');
      walk(c, quietBranch || (branch && taken));
      if (branch) taken = true;
    }
  };
  walk(root, false);
  return { cut, ids, clicks, hovers, quiet };
}
// links in SmartArt: its data parts (the drawing a program saves beside them repeats the same text, not counted)
async function diagramLinkCount(src, dir, overrides, L) {
  let n = 0;
  for (const x of dir.list) {
    if (partType(overrides, x) !== DIAGRAM_DATA && !/^xl\/diagrams\/data[^/]*\.xml$/i.test(x.name)) continue;
    const raw = await partText(src, x, L);
    if (raw.indexOf('hlink') >= 0) { const d = drawingLinks(raw, L); n += d.clicks + d.hovers; }
  }
  return n;
}
// the calculated column formulas of tables with HYPERLINK in them (the cells below are the sheet's and are changed;
// the column's formula stays in the table): { n, cols: [{ part (lower case), ref (the table's), head, foot (its header
// and totals rows), col (0-based in it) }] }
async function tableFormulas(src, dir, overrides, L) {
  const cols = [];
  for (const x of dir.list) {
    if (partType(overrides, x) !== TABLE && !/^xl\/tables\/[^/]+\.xml$/i.test(x.name)) continue;
    const raw = await partText(src, x, L);
    if (!/calculatedColumnFormula/.test(raw)) continue;
    const top = tree(raw, L).kids.find((k) => k.name === 'table');
    const ta = top ? attrsOf(raw, top) : {}, ref = String(ta.ref || '');
    const head = ta.headerRowCount === undefined ? 1 : Number(ta.headerRowCount) || 0, foot = Number(ta.totalsRowCount) || 0;
    let col = -1;
    const walk = (node) => { for (const c of node.kids) {
      if (c.name === 'tableColumn') col++;
      if (c.name === 'calculatedColumnFormula') { if (hasCall(textOf(raw, c))) cols.push({ part: x.name.toLowerCase(), ref, head, foot, col }); } else walk(c);
    } };
    if (top) walk(top);
  }
  return { n: cols.length, cols };
}
// of those, the ones whose column in the table still has a HYPERLINK formula in a cell of the copy (rows: the list the
// reader of Extract Hyperlinks from Excel makes of the copy; at: table part -> sheet name; the data rows: the table's
// rows without its header and totals rows). Those cells are links left
// already (leftOver), and the column's formula is the same link, so it is not counted again.
function tableFormulasInCells(cols, at, rows) {
  const kept = new Map(); // sheet name + '!' + column letters -> the rows of its cells with a HYPERLINK formula, sorted
  for (const r of rows) {
    if (r.from !== 'formula') continue;
    const m = /^([A-Z]+)(\d+)$/.exec(r.cell || '');
    if (!m) continue;
    const k = r.sheet + '!' + m[1];
    if (!kept.has(k)) kept.set(k, []);
    kept.get(k).push(Number(m[2]));
  }
  for (const l of kept.values()) l.sort((x, y) => x - y);
  // one look per column (a binary search: a file of many tables and many cells takes their sum, not their product)
  const any = (l, lo, hi) => { let a = 0, b = l.length; while (a < b) { const m = (a + b) >> 1; if (l[m] < lo) a = m + 1; else b = m; } return a < l.length && l[a] <= hi; };
  let n = 0;
  for (const t of cols) {
    const sheet = at.get(t.part), [a, b] = t.ref.split(':'), p = refOf(a), q = refOf(b || a);
    if (sheet === undefined || !p || !q || t.col < 0) continue;
    const l = kept.get(sheet + '!' + colName(p.col + t.col));
    if (l && any(l, p.row + t.head, q.row - t.foot)) n++;
  }
  return n;
}
async function openPackage(input, L) {
  let src;
  try { src = byteSource(input); } catch { throw new StripError('unreadable'); }
  if (!src.size) throw new StripError('empty');
  if (src.size > L.bytes) throw new StripError('too-big', `bytes:${L.bytes}`);
  const head = await src.read(0, Math.min(src.size, 512));
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) throw await notZip(src, head);
  const dir = await readDirectory(src, L);
  const ctX = dir.byName.get('[content_types].xml');
  const overrides = new Map();
  let ctRaw = '';
  if (ctX) {
    ctRaw = await partText(src, ctX, L);
    const ctTop = tree(ctRaw, L).kids[0];
    if (ctTop) for (const n of ctTop.kids) if (n.name === 'Override') { const a = attrsOf(ctRaw, n); if (a.PartName) overrides.set(String(a.PartName).replace(/^\//, '').toLowerCase(), { type: String(a.ContentType || ''), node: n }); }
  }
  return { src, dir, ctX, ctRaw, overrides };
}

// The counts shown before Remove hyperlinks for what the sheets' list does not hold: the links on shapes, pictures and
// chart text the copy takes out (shapeLinks, hoverLinks: the same counting as the copy's), and the links the copy leaves
// where nothing takes them out (diagramLinks, tableFormulas). Only the package's directory and those parts are read.
export async function previewLinks(input, { limits = LIMITS } = {}) {
  const L = { ...LIMITS, ...limits };
  try {
    const { src, dir, overrides } = await openPackage(input, L);
    const out = { shapeLinks: 0, hoverLinks: 0, diagramLinks: 0, tableFormulas: 0 };
    for (const x of drawingParts(dir, overrides)) {
      const raw = await partText(src, x, L);
      if (raw.indexOf('hlink') < 0) continue;
      const d = drawingLinks(raw, L);
      out.shapeLinks += d.clicks; out.hoverLinks += d.hovers;
    }
    out.diagramLinks = await diagramLinkCount(src, dir, overrides, L);
    out.tableFormulas = (await tableFormulas(src, dir, overrides, L)).n;
    return out;
  } catch (err) {
    return { error: { code: err instanceof StripError ? err.code : 'damaged', detail: String(err && err.message || err) } };
  }
}

export async function removeHyperlinks(input, { cells = true, formulas = true, shapes = true, look = 'keep', onProgress = null, limits = LIMITS } = {}) {
  const L = { ...LIMITS, ...limits };
  try {
    if (look !== 'keep' && look !== 'plain') throw new StripError('bad-input', 'look');
    if (!cells && !formulas && !shapes) throw new StripError('bad-input', 'nothing chosen');
    return await run(input, { cells, formulas, shapes, plain: look === 'plain' }, onProgress, L);
  } catch (err) {
    if (err instanceof StripError) return { error: { code: err.code, detail: err.detail } };
    if (err instanceof ReadError) return { error: { code: err.code === 'too-big' ? 'too-big' : err.code === 'encrypted' ? 'encrypted' : 'damaged', detail: err.why } };
    if (err instanceof RangeError) return { error: { code: 'memory', detail: String(err.message) } };
    if (err && err.name === 'NotReadableError') return { error: { code: 'unreadable', detail: String(err.message) } };
    return { error: { code: 'damaged', detail: String(err && err.message || err) } };
  }
}

async function run(input, opt, onProgress, L) {
  const { src, dir, ctX, ctRaw, overrides } = await openPackage(input, L);
  const has = (n) => dir.byName.has(n.toLowerCase());
  const get = (n) => dir.byName.get(n.toLowerCase());
  if (has('xl/workbook.bin')) throw new StripError('xlsb');
  if (has('mimetype') && has('content.xml')) throw new StripError('ods');
  const say = (p) => { if (onProgress) onProgress(p); };
  const counts = newCounts();

  if (!ctX) throw new StripError(has('word/document.xml') || has('ppt/presentation.xml') ? 'docx' : 'no-workbook');

  // the workbook part, its sheets and names
  const rootRels = await relsRaw(src, dir, '', L);
  const mainRel = rootRels.list.find((r) => r.type === 'officeDocument' && r.path);
  const wbPath = mainRel && has(mainRel.path) ? get(mainRel.path).name : has('xl/workbook.xml') ? get('xl/workbook.xml').name : null;
  if (!wbPath) throw new StripError(has('word/document.xml') || has('ppt/presentation.xml') ? 'docx' : 'no-workbook');
  const mainType = (overrides.get(wbPath.toLowerCase()) || {}).type || '';
  if (/sheet\.binary/i.test(mainType)) throw new StripError('xlsb');
  const format = MAIN[mainType] || 'xlsx';
  const wbRaw = await partText(src, get(wbPath), L);
  const wb = tree(wbRaw, L).kids.find((k) => k.name === 'workbook');
  if (!wb) throw new StripError('damaged', 'no workbook element');
  const wbRels = await relsRaw(src, dir, wbPath, L);
  const relById = new Map(wbRels.list.map((r) => [r.id, r]));
  const sheets = [];
  const sheetsNode = kid(wb, 'sheets');
  if (sheetsNode) for (const n of sheetsNode.kids) if (n.name === 'sheet') {
    const a = attrsOf(wbRaw, n), r = relById.get(idOf(a));
    if (r && r.type === 'worksheet' && r.path && has(r.path)) sheets.push({ name: a.name || '', x: get(r.path) });
  }
  const namesNode = kid(wb, 'definedNames');
  if (namesNode) for (const n of namesNode.kids) if (n.name === 'definedName') { const t = textOf(wbRaw, n); if (hasCall(t)) counts.names++; }
  const macros = dir.list.some((x) => /vbaproject\.bin$/i.test(x.name));

  // the styles (read only for the plain look)
  const styleRel = wbRels.list.find((r) => r.type === 'styles' && r.path && has(r.path));
  const styles = opt.plain && styleRel ? readStyles(await partText(src, get(styleRel.path), L), L) : null;

  const replaced = new Map(), dropped = new Set(), left = [], tableSheet = new Map();
  const total = 2 * sheets.reduce((a, s) => a + s.x.usize, 0);
  let done = 0;
  for (const [k, s] of sheets.entries()) {
    const tell = (what) => say({ what, sheet: k + 1, sheets: sheets.length, done, total });
    const rels = await relsRaw(src, dir, s.x.name, L);
    const relIds = new Set(rels.list.map((r) => r.id));
    for (const r of rels.list) if (r.type === 'table' && r.path) tableSheet.set(r.path.toLowerCase(), s.name);
    // first reading: the shared formulas, the hyperlinks, the ids named outside the hyperlinks
    const groups = new Map(), linkIds = new Set(), otherIds = new Set();
    const singles = new Set(), ranges = [];
    let links = 0;
    const p1 = pass1(s.name, { opt, L, groups, linkIds, otherIds, singles, ranges, counts, relIds, left, onLinks: (n) => { links += n; } });
    let base = done;
    tell('check');
    await readSheet(src, s.x, L, counter((n) => { done += n; tell('check'); }), p1);
    done = base + s.x.usize; tell('check');
    // shared formulas, counted once the whole group is known
    for (const g of groups.values()) {
      const fate = fateOf({ shared: '1' }, g, opt.formulas);
      if (!fate) continue;
      for (const ref of g.cells) {
        if (fate === 'freeze') counts.formulas++;
        else if (fate === 'off') counts.formulasOff++;
        else { counts[LEFT_KEY[fate]]++; if (left.length < LEFT_LISTED) left.push({ sheet: s.name, cell: ref, why: fate }); }
      }
    }
    if (opt.cells) counts.cellLinks += links; else counts.cellsOff += links;
    // second reading, only when something in the sheet changes
    const write = (opt.cells && links) || p1.freezes() || groups.size && [...groups.values()].some((g) => fateOf({ shared: '1' }, g, opt.formulas) === 'freeze');
    base = done;
    if (write) {
      const d = deflater();
      const h = pass2({ opt, L, groups, singles, ranges, styles, counts, cut: opt.cells && links > 0 });
      try { await readSheet(src, s.x, L, counter((n) => { done += n; tell('write'); }), h, d); } catch (err) { await d.drop(); throw err; }
      replaced.set(s.x.name.toLowerCase(), await d.end());
    }
    done = base + s.x.usize;
    tell('write');
    // the sheet's relationships
    if (opt.cells && rels.x) {
      const drop = new Set();
      for (const r of rels.list) if (r.type === 'hyperlink' && !otherIds.has(r.id)) { drop.add(r.node); if (linkIds.has(r.id)) counts.relsRemoved++; else counts.orphanRels++; }
      if (drop.size) replaced.set(rels.x.name.toLowerCase(), await deflateText(without(rels.raw, drop)));
    }
  }

  // drawings and charts
  const drawings = drawingParts(dir, overrides);
  for (const [k, x] of drawings.entries()) {
    say({ what: 'shapes', part: k + 1, parts: drawings.length });
    const raw = await partText(src, x, L);
    if (raw.indexOf('hlink') < 0) continue;
    const { cut, ids, clicks, hovers, quiet } = drawingLinks(raw, L);
    if (!opt.shapes) { counts.shapesOff += clicks + hovers; counts.shapesUnlisted += chartPart(overrides, x) ? clicks + hovers : quiet; continue; }
    if (!cut.length) continue;
    counts.shapeLinks += clicks; counts.hoverLinks += hovers;
    const t = without(raw, cut);
    replaced.set(x.name.toLowerCase(), await deflateText(t));
    const rels = await relsRaw(src, dir, x.name, L);
    if (rels.x) {
      const kept = new Set();
      namedIds(t, kept);
      const drop = new Set();
      for (const r of rels.list) if (r.type === 'hyperlink' && !kept.has(r.id)) { drop.add(r.node); if (ids.has(r.id)) counts.relsRemoved++; else counts.orphanRels++; }
      if (drop.size) replaced.set(rels.x.name.toLowerCase(), await deflateText(without(rels.raw, drop)));
    }
  }
  // older VML drawings with an address: counted
  for (const x of dir.list) if (/\.vml$/i.test(x.name) || /vmldrawing/i.test(x.name)) { const b = await partBytes(src, x, L); if (/href/i.test(new TextDecoder('latin1').decode(b))) counts.vml++; }

  // SmartArt links and the formulas of table columns: left, counted
  counts.diagramLinks = await diagramLinkCount(src, dir, overrides, L);
  const tables = await tableFormulas(src, dir, overrides, L);
  counts.tableFormulas = tables.n;

  // the styles, the calculation chain
  if (styles) { const t = styles.write(); if (t !== null) replaced.set(get(styleRel.path).name.toLowerCase(), await deflateText(t)); }
  if (counts.formulas) {
    const relDrop = new Set();
    for (const r of wbRels.list) if (r.type === 'calcChain') { relDrop.add(r.node); if (r.path && has(r.path)) { dropped.add(r.path.toLowerCase()); counts.calcChain = true; } }
    if (relDrop.size) replaced.set(wbRels.x.name.toLowerCase(), await deflateText(without(wbRels.raw, relDrop)));
    const ctDrop = [...dropped].map((p) => overrides.get(p)).filter(Boolean).map((o) => o.node);
    if (ctDrop.length) replaced.set('[content_types].xml', await deflateText(without(ctRaw, ctDrop)));
  }

  say({ what: 'package' });
  const blob = await writePackage(src, input, dir, replaced, dropped);
  const changed = [...replaced.keys()].map((k) => dir.byName.get(k).name);
  // the copy read again by the reader of Extract Hyperlinks from Excel
  say({ what: 'verify' });
  const copy = await readHyperlinks(blob, { onProgress: (p) => say({ ...p, what: 'verify' }) });
  if (copy.error) throw new StripError('copy-unreadable', copy.error.code);
  counts.leftOver = copy.counts.rows;
  counts.tableFormulasInCells = tableFormulasInCells(tables.cols, tableSheet, copy.rows);
  counts.leftElse = counts.vml + counts.diagramLinks + counts.tableFormulas - counts.tableFormulasInCells + counts.shapesUnlisted;
  return { blob, format, counts, left, changed, removed: [...dropped].map((k) => dir.byName.get(k).name), copied: dir.list.length - changed.length - dropped.size, macros, copy: { counts: copy.counts, rows: copy.rows } };
}

// the bytes read told about every MiB
function counter(tell) { let got = 0; return (n) => { got += n; if (got >= 1048576) { tell(got); got = 0; } }; }

// cell positions: the row from <row r>, else the row after the one before; the column from <c r>, else the one after
function positions() {
  let row = 0, col = -1;
  return {
    row(tag) { const m = /\sr\s*=\s*["'](\d+)["']/.exec(tag); row = m ? Number(m[1]) : row + 1; col = -1; },
    cell(r) { const p = refOf(r); if (p) { row = p.row; col = p.col; } else col++; return { row, col, ref: p ? r.replace(/\$/g, '') : colName(col) + row }; },
  };
}
const R_ATTR = /\sr\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const S_ATTR = /\ss\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const openTag = (raw) => raw.slice(0, raw.indexOf('>') + 1);

// the first reading of one sheet
function pass1(sheet, { opt, L, groups, linkIds, otherIds, singles, ranges, counts, relIds, left, onLinks }) {
  const pos = positions();
  let freezes = 0;
  return {
    freezes: () => freezes,
    row: (tag) => pos.row(tag),
    want: (name, stack) => (name === 'c' && stack.length && stack[stack.length - 1].name === 'row') || (name === 'hyperlinks' && stack.length === 1),
    tag: (t) => namedIds(t, otherIds),
    block(raw, name) {
      if (name === 'c') {
        const r = R_ATTR.exec(openTag(raw));
        const p = pos.cell(r ? (r[1] ?? r[2]) : '');
        if (!F_TAG.test(raw)) return null;
        const c = formulaCell(raw, L);
        if (!c) return null;
        if (c.shared !== null) {
          let g = groups.get(c.shared);
          if (!g) { g = { text: null, ok: true, cells: [] }; groups.set(c.shared, g); }
          if (c.text) g.text = g.text === null ? c.text : g.text;
          if (!groupOk(c)) g.ok = false;
          g.cells.push(p.ref);
          return null;
        }
        const fate = fateOf(c, null, opt.formulas);
        if (!fate) return null;
        if (fate === 'freeze') { counts.formulas++; freezes++; }
        else if (fate === 'off') counts.formulasOff++;
        else { counts[LEFT_KEY[fate]]++; if (left.length < LEFT_LISTED) left.push({ sheet, cell: p.ref, why: fate }); }
        return null;
      }
      // the hyperlinks
      const top = tree(raw, L).kids[0];
      let n = 0;
      if (top) for (const h of top.kids) if (h.name === 'hyperlink') {
        n++;
        const a = attrsOf(raw, h), id = idOf(a);
        if (id !== undefined) { linkIds.add(id); if (opt.cells && !relIds.has(id)) counts.missingTarget++; }
        const [x, y] = String(a.ref || '').split(':');
        const p = refOf(x), q = y ? refOf(y) : p;
        if (!p || !q) continue;
        if (p.row === q.row && p.col === q.col) singles.add(p.row * COLS + p.col);
        else if (ranges.length < (L.ranges ?? RANGES)) ranges.push([Math.min(p.row, q.row), Math.max(p.row, q.row), Math.min(p.col, q.col), Math.max(p.col, q.col)]);
        else if (opt.plain && opt.cells) counts.lookCap++;
      }
      onLinks(n);
      return null;
    },
  };
}

// the second reading: the copy of one sheet
function pass2({ opt, L, groups, singles, ranges, styles, counts, cut }) {
  const pos = positions();
  // the ranges by their first row; as the rows go down, those that reach the row are kept (a row above the last one
  // starts the walk again)
  const byStart = ranges.slice().sort((a, b) => a[0] - b[0]);
  let next = 0, active = [], atRow = -1;
  const inRange = (row, col) => {
    if (!byStart.length) return false;
    if (row !== atRow) {
      if (row < atRow) { next = 0; active = []; }
      atRow = row;
      while (next < byStart.length && byStart[next][0] <= row) active.push(byStart[next++]);
      active = active.filter((r) => r[1] >= row);
    }
    for (const r of active) if (col >= r[2] && col <= r[3]) return true;
    return false;
  };
  const inLink = (row, col) => singles.has(row * COLS + col) || inRange(row, col);
  const groupFate = new Map();
  for (const [si, g] of groups) groupFate.set(si, fateOf({ shared: si }, g, opt.formulas));
  return {
    freezes: () => 0,
    row: (tag) => pos.row(tag),
    want: (name, stack) => (name === 'c' && stack.length && stack[stack.length - 1].name === 'row') || (cut && name === 'hyperlinks' && stack.length === 1),
    tag: () => {},
    block(raw, name) {
      if (name === 'hyperlinks') return '';
      const tag = openTag(raw);
      const r = R_ATTR.exec(tag);
      const p = pos.cell(r ? (r[1] ?? r[2]) : '');
      const linked = opt.cells && inLink(p.row, p.col);
      let c = null, fate = null;
      if (F_TAG.test(raw)) {
        c = formulaCell(raw, L);
        if (c) fate = c.shared !== null ? groupFate.get(c.shared) : fateOf(c, null, opt.formulas);
      }
      const freeze = fate === 'freeze';
      if (!freeze && !(linked && opt.plain)) return null;
      // the look
      let s = null;
      if (opt.plain && (linked || freeze)) {
        const m = S_ATTR.exec(tag), now = m ? Number(m[1] ?? m[2]) : 0;
        const kind = styles ? styles.kind(now) : 'none';
        if (kind === 'change') { s = styles.plain(now); counts.lookChanged++; } else if (kind === 'own') counts.lookOwnFont++; else counts.lookNoStyle++;
      }
      if (!freeze) return s === null ? null : setAttr(tag, 's', String(s)) + raw.slice(tag.length);
      // the value kept, the formula taken out
      const root = c.root;
      let open = raw.slice(root.s, root.oe);
      if (s !== null) open = setAttr(open, 's', String(s));
      const P = prefix(root.q);
      let body = '';
      if (c.t === 'str') {
        open = setAttr(open, 't', 'inlineStr');
        body = `<${P}is><${P}t xml:space="preserve">${xmlText(textOf(raw, c.v) || '')}</${P}t></${P}is>`;
        for (const k of root.kids) if (k !== c.f && k !== c.v) body += raw.slice(k.s, k.e);
      } else for (const k of root.kids) if (k !== c.f) body += raw.slice(k.s, k.e);
      if (root.empty) return open;
      return open + body + raw.slice(root.cs, root.e);
    },
  };
}
