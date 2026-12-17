// Unmerge cells and fill: takes the merged ranges out of the worksheets of an .xlsx or .xlsm file and puts the value of
// each range's top-left cell into the cells the range covered, with the top-left cell's style (so a date stays a date).
// Only the XML of the changed worksheets is written again; every other part of the package (styles, shared strings,
// other sheets, charts, pictures, names, a VBA project) is copied as its compressed bytes, unchanged.
//
//   const book = await scanBook(bytesOrBlob)          // { sheets: [{ index, name, stats, ... }] } or { error, detail }
//   const out = await unmergeBook(bytesOrBlob, { mode: 'all', sheets: [0, 2] }, { onProgress })
//   // out.parts: Uint8Array pieces of the new file; out.sheets: what was done, counted, per sheet
//
// Modes: 'all' every cell of a range gets the value; 'down' only the cells below the top-left cell in the range's first
// column; 'right' only the cells right of it in the range's first row; 'none' the ranges are taken out and nothing is
// filled. A cell inside a range that already holds something (a value or a formula) is never written over; it is
// counted. A top-left cell with a formula gives the result saved with it (the formula itself is not copied: its
// references would point elsewhere); a formula saved without a result fills nothing and is counted.
//
// The package: ZIP read through its central directory (PKWARE APPNOTE.TXT 6.3.10, 4.3.7 and 4.3.12), sheets found
// through the workbook's relationships (ECMA-376 Part 1, 18.2.19 sheet; Part 2 relationships). Worksheet XML is read as
// text (ECMA-376 Part 1, 18.3.1.73 row, 18.3.1.4 c, 18.3.1.55 mergeCells); the sheet-read engine checks the file first
// (encryption, other formats) and reads the rows for the before/after preview.

import { byteSource, crc32, entryBytes, entryChunks, ReadError } from './sheet-read/zip.js';
import { open, rows } from './sheet-read/index.js';

// set from measurements in research/unmerge-cells-and-fill/measure.csv (Node 24, 2026-12-12): a worksheet of 126.4 MiB
// of XML with 150,000 ranges, 854 MiB at the peak; 3,999,200 covered cells, 436 MiB; a 94 MiB file, 244 MiB
export const LIMITS = {
  file: 95 * 1048576,       // the workbook file
  sheetXml: 128 * 1048576,  // one worksheet's XML, uncompressed
  part: 64 * 1048576,       // a part read whole: workbook, styles, shared strings, relationships, tables, PivotTables
  merges: 150000,           // merged ranges in the chosen sheets of one file
  cells: 4000000,           // cells covered by those ranges (top-left cells not counted)
  entries: 20000,           // ZIP entries (as the sheet-read engine)
};
export const MODES = ['all', 'down', 'right', 'none'];

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const MAX_ROW = 1048576, MAX_COL = 16384;

export class UnmergeError extends Error { constructor(code, detail = '') { super(detail ? `${code}: ${detail}` : code); this.code = code; this.detail = detail; } }

// ---------- cell references ----------
export function colName(c) { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; }
export const cellRef = (r, c) => `${colName(c)}${r + 1}`;
// 'B12' -> { r: 11, c: 1 } (0-based), null when it is not a reference inside the sheet
export function parseRef(t) {
  const m = /^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/.exec(t);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  const r = Number(m[2]);
  if (r < 1 || r > MAX_ROW || c > MAX_COL) return null;
  return { r: r - 1, c: c - 1 };
}
export function parseRange(t) {
  const [a, b = a, extra] = String(t).trim().split(':');
  if (extra !== undefined) return null;
  const p = parseRef(a), q = parseRef(b);
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}
const rangeText = (m) => (m.r1 === m.r2 && m.c1 === m.c2 ? cellRef(m.r1, m.c1) : `${cellRef(m.r1, m.c1)}:${cellRef(m.r2, m.c2)}`);
const overlaps = (a, b) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;

// ---------- the columns chosen ("Only these columns") ----------
// the most characters of the column text read, and the ranges named in words when some stay merged
export const COLS_TEXT = 200, OUTSIDE_NAMED = 5;
// 'A' -> 0, 'xfd' -> 16383; -1 past XFD (the last column: ECMA-376 Part 1 18.17.5.1, cell references range to column XFD)
function colIndex(letters) {
  if (letters.length > 3) return -1;
  let c = 0;
  for (const ch of letters.toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  return c > MAX_COL ? -1 : c - 1;
}
// parseCols('A:C, e') -> [[0, 2], [4, 4]]: 0-based column spans, in order, joined where they touch or overlap.
// '' or only spaces -> null (every range). Columns are letters, one or a span written either way round (C:A is A:C),
// apart by commas, semicolons or spaces; a $ before letters is let through. Otherwise { error, detail }:
// 'cols-long' (over COLS_TEXT characters), 'cols-bad' (a piece that is not a column; detail: that piece),
// 'cols-over' (a column past XFD; detail: that piece).
export function parseCols(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (t.length > COLS_TEXT) return { error: 'cols-long', detail: String(COLS_TEXT) };
  const list = [];
  // (spaces around a colon taken out piece by piece, not by a pattern with a repeat on each side of it)
  for (const p of t.split(':').map((x) => x.trim()).join(':').split(/[\s,;]+/)) {
    if (!p) continue;
    const m = /^\$?([A-Za-z]+)(?::\$?([A-Za-z]+))?$/.exec(p);
    if (!m) return { error: 'cols-bad', detail: p };
    const a = colIndex(m[1]), b = m[2] === undefined ? a : colIndex(m[2]);
    if (a < 0 || b < 0) return { error: 'cols-over', detail: p };
    list.push([a, b]);
  }
  if (!list.length) return { error: 'cols-bad', detail: t };
  return joinCols(list);
}
// spans sorted and joined (A:B and C are A:C: a range over B:C lies inside them)
function joinCols(list) {
  const s = list.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]).sort((x, y) => x[0] - y[0]), out = [];
  for (const x of s) { const last = out[out.length - 1]; if (last && x[0] <= last[1] + 1) last[1] = Math.max(last[1], x[1]); else out.push(x.slice()); }
  return out;
}
// the spans in words: [[0, 2], [4, 4]] -> 'A:C, E'
export const colsText = (cols) => cols.map(([a, b]) => (a === b ? colName(a) : `${colName(a)}:${colName(b)}`)).join(', ');
// a range lies wholly inside the chosen columns: one span holds its first and last column (spans sorted, apart)
function inCols(c1, c2, cols) {
  let lo = 0, hi = cols.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (cols[mid][0] <= c1) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  return at >= 0 && c2 <= cols[at][1];
}
// a sheet's ranges split by the columns, each list in the order of the file
export function splitCols(merges, cols) {
  const inside = [], outside = [];
  for (const m of merges) (inCols(m.c1, m.c2, cols) ? inside : outside).push(m);
  return { inside, outside };
}
// the first ranges in the order of the sheet (rows, then columns), as text
const firstRefs = (list, n) => list.slice().sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1).slice(0, n).map(rangeText);
// What the page says about one scanned sheet for the columns chosen, without reading the file again: from the
// sheet's boxes (scanBook) — { ranges, insideFirst (the first 3), stats, outside, outsideFirst, tables, pivots }.
// The worker's count (editSheet) is the same rule on the same ranges.
export function sheetCols(sheet, cols) {
  const b = sheet.boxes, n = b ? b.length / 4 : 0, inside = [], outside = [];
  for (let k = 0; k < n; k++) { const m = { r1: b[4 * k], c1: b[4 * k + 1], r2: b[4 * k + 2], c2: b[4 * k + 3] }; (inCols(m.c1, m.c2, cols) ? inside : outside).push(m); }
  const a = sheet.areas || { tables: [], pivots: [] };
  return {
    ranges: inside.length, insideFirst: firstRefs(inside, 3), stats: statsOf(inside), outside: outside.length, outsideFirst: firstRefs(outside, OUTSIDE_NAMED),
    tables: a.tables.length ? inside.filter((m) => a.tables.some((x) => overlaps(m, x))).length : 0,
    pivots: a.pivots.length ? inside.filter((m) => a.pivots.some((x) => overlaps(m, x))).length : 0,
  };
}

// ---------- the ZIP package ----------
async function readDirectory(src) {
  const size = src.size;
  if (size < 22) throw new UnmergeError('damaged', 'too short for a ZIP');
  const tailLen = Math.min(size, 22 + 0xffff);
  const tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + u16(tail, i + 20) <= tail.length) { e = i; break; }
  if (e < 0) throw new UnmergeError('damaged', 'no end of central directory');
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) throw new UnmergeError('zip64');
  const count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (u16(tail, e + 4) !== 0 || u16(tail, e + 6) !== 0) throw new UnmergeError('damaged', 'split ZIP');
  if (count > LIMITS.entries) throw new UnmergeError('too-big', `entries:${LIMITS.entries}`);
  if (cdOff + cdSize > size - tailLen + e) throw new UnmergeError('damaged', 'central directory outside the file');
  const cd = await src.read(cdOff, cdSize);
  const list = [], byName = new Map(), dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new UnmergeError('damaged', 'central directory entry');
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new UnmergeError('damaged', 'central directory entry cut');
    const x = {
      made: u16(cd, p + 4), need: u16(cd, p + 6), flags: u16(cd, p + 8), method: u16(cd, p + 10), time: u16(cd, p + 12), date: u16(cd, p + 14),
      crc: u32(cd, p + 16), csize: u32(cd, p + 20), usize: u32(cd, p + 24), inAttr: u16(cd, p + 36), exAttr: u32(cd, p + 38), lho: u32(cd, p + 42),
      raw: cd.slice(p + 46, p + 46 + nlen),
    };
    if (x.csize === 0xffffffff || x.usize === 0xffffffff || x.lho === 0xffffffff) throw new UnmergeError('zip64');
    if (x.flags & 1) throw new UnmergeError('encrypted');
    x.name = dec.decode(x.raw).replace(/\\/g, '/').replace(/^\/+/, '');
    p += 46 + nlen + xlen + clen;
    const key = x.name.toLowerCase();
    if (byName.has(key)) throw new UnmergeError('damaged', 'the same part twice');
    byName.set(key, x);
    list.push(x);
  }
  return { list, byName };
}
async function dataStart(src, x) {
  if (x.lho + 30 > src.size) throw new UnmergeError('damaged', 'local header outside the file');
  const h = await src.read(x.lho, 30);
  if (u32(h, 0) !== 0x04034b50) throw new UnmergeError('damaged', 'local header');
  const start = x.lho + 30 + u16(h, 26) + u16(h, 28);
  if (start + x.csize > src.size) throw new UnmergeError('damaged', 'entry runs past the end of the file');
  return start;
}
const partBytes = (src, x, max, what = 'part') => entryBytes(src, { name: x.name, flags: x.flags, method: x.method, crc: x.crc, csize: x.csize, usize: x.usize, lho: x.lho }, max)
  .catch((err) => { throw err instanceof ReadError ? new UnmergeError(err.code === 'too-big' ? 'too-big' : 'damaged', err.code === 'too-big' ? `${what}:${max}` : err.why) : err; });

// the pieces of a sheet's new XML, encoded about 1 MiB at a time into deflate: { data, crc, usize } (the whole text is
// never held as one string or one array of bytes; each piece is let go once it is encoded)
// a sheet's XML unpacked piece by piece, the bytes so far told to onBytes(done, total) about every MiB and at the end
// (a large sheet takes seconds to unpack: the page counts it instead of standing still)
async function sheetBytes(src, x, onBytes) {
  const entry = { name: x.name, flags: x.flags, method: x.method, crc: x.crc, csize: x.csize, usize: x.usize, lho: x.lho };
  try {
    const out = new Uint8Array(x.usize);
    let o = 0, told = 0;
    if (onBytes) onBytes(0, x.usize);
    for await (const b of entryChunks(src, entry, LIMITS.sheetXml)) {
      if (o + b.length > out.length) throw new UnmergeError('damaged', 'sheet longer than its size');
      out.set(b, o); o += b.length;
      if (onBytes && o - told >= 1048576) { told = o; onBytes(o, x.usize); }
    }
    if (o !== out.length) throw new UnmergeError('damaged', 'sheet shorter than its size');
    if (onBytes && told !== o) onBytes(o, x.usize);
    return out;
  } catch (err) {
    throw err instanceof ReadError ? new UnmergeError(err.code === 'too-big' ? 'too-big' : 'damaged', err.code === 'too-big' ? `sheet:${LIMITS.sheetXml}` : err.why) : err;
  }
}
async function deflateParts(parts) {
  const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter();
  const done = new Response(cs.readable).arrayBuffer();
  const enc = new TextEncoder();
  let crc = 0, usize = 0, batch = [], size = 0;
  const flush = async () => { if (!batch.length) return; const b = enc.encode(batch.join('')); batch = []; size = 0; crc = crc32(crc, b); usize += b.length; await w.write(b); };
  for (let k = 0; k < parts.length; k++) {
    // a piece of 1 MiB or more is encoded alone (joined to others it would be copied once more)
    if (parts[k].length >= 1048576) await flush();
    batch.push(parts[k]); size += parts[k].length; parts[k] = null;
    if (size >= 1048576) await flush();
  }
  await flush();
  await w.close();
  return { data: new Uint8Array(await done), crc, usize };
}

// the new package: changed parts deflated again, the others copied as they are (compressed data, CRC, sizes, time)
async function writePackage(src, dir, changed) {
  const parts = [], central = [];
  let off = 0;
  const put = (b) => { parts.push(b); off += b.length; };
  for (const x of dir.list) {
    const lho = off;
    let crc = x.crc, csize = x.csize, usize = x.usize, method = x.method, data;
    const now = changed.get(x.name.toLowerCase());
    if (now) { data = now.data; crc = now.crc; csize = data.length; usize = now.usize; method = 8; }
    else { const at = await dataStart(src, x); data = csize ? await src.read(at, csize) : new Uint8Array(0); if (data.length !== csize) throw new UnmergeError('damaged', 'entry cut'); }
    const flags = x.flags & ~8 & 0xffff;
    const need = Math.max(20, x.need & 0xff) | (x.need & 0xff00);
    const h = new Uint8Array(30 + x.raw.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, need, true); v.setUint16(6, flags, true); v.setUint16(8, method, true);
    v.setUint16(10, x.time, true); v.setUint16(12, x.date, true); v.setUint32(14, crc, true); v.setUint32(18, csize, true); v.setUint32(22, usize, true);
    v.setUint16(26, x.raw.length, true); v.setUint16(28, 0, true); h.set(x.raw, 30);
    put(h); put(data);
    if (off > 0xfffffffe) throw new UnmergeError('too-big', `file:${LIMITS.file}`);
    const c = new Uint8Array(46 + x.raw.length), w = new DataView(c.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint16(4, x.made, true); w.setUint16(6, need, true); w.setUint16(8, flags, true); w.setUint16(10, method, true);
    w.setUint16(12, x.time, true); w.setUint16(14, x.date, true); w.setUint32(16, crc, true); w.setUint32(20, csize, true); w.setUint32(24, usize, true);
    w.setUint16(28, x.raw.length, true); w.setUint16(36, x.inAttr, true); w.setUint32(38, x.exAttr, true); w.setUint32(42, lho, true); c.set(x.raw, 46);
    central.push(c);
  }
  const cdOff = off;
  for (const c of central) put(c);
  const end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, central.length, true); v.setUint16(10, central.length, true);
  v.setUint32(12, off - cdOff, true); v.setUint32(16, cdOff, true);
  put(end);
  return { parts, size: off };
}

// ---------- the workbook: sheets and their parts ----------
const textOf = (b) => new TextDecoder('utf-8').decode(b);
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(tag); return m ? m[2] : null; };
const unXml = (s) => s.replace(/&(lt|gt|amp|quot|apos|#x[0-9a-fA-F]+|#[0-9]+);/g, (m, k) => (k === 'lt' ? '<' : k === 'gt' ? '>' : k === 'amp' ? '&' : k === 'quot' ? '"' : k === 'apos' ? "'" : String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1)))));
function partPath(base, target) {
  const t = unXml(target);
  const parts = t[0] === '/' ? t.slice(1).split('/') : base.split('/').slice(0, -1).concat(t.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
async function readRels(src, dir, part) {
  const x = dir.byName.get(relsOf(part).toLowerCase());
  if (!x) return [];
  const s = textOf(await partBytes(src, x, LIMITS.part)), out = [];
  for (const m of s.matchAll(/<(?:\w+:)?Relationship\b[^<>]*>/g)) {
    const t = m[0], target = attr(t, 'Target'), type = attr(t, 'Type') || '';
    if (!target || attr(t, 'TargetMode') === 'External') continue;
    out.push({ id: attr(t, 'Id'), type: type.slice(type.lastIndexOf('/') + 1), path: partPath(part, target) });
  }
  return out;
}
async function workbookParts(src, dir) {
  const root = await readRels(src, dir, '');
  const main = root.find((r) => r.type === 'officeDocument');
  const wbPath = main ? main.path : 'xl/workbook.xml';
  const wb = dir.byName.get(wbPath.toLowerCase());
  if (!wb) throw new UnmergeError('damaged', 'no workbook part');
  const s = textOf(await partBytes(src, wb, LIMITS.part));
  const rels = await readRels(src, dir, wbPath);
  const sheets = [];
  for (const m of s.matchAll(/<(?:\w+:)?sheet\b[^<>]*>/g)) {
    const id = /\s(?:\w+:)?id\s*=\s*(["'])(.*?)\1/.exec(m[0]);
    const rel = id && rels.find((r) => r.id === id[2]);
    sheets.push({ path: rel && rel.type === 'worksheet' ? rel.path : null });
  }
  return sheets;
}

// The tables and pivot tables of a sheet: their ranges, to say which merged ranges overlap them
async function sheetAreas(src, dir, path) {
  const out = { tables: [], pivots: [] };
  for (const r of await readRels(src, dir, path)) {
    if (r.type !== 'table' && r.type !== 'pivotTable') continue;
    const x = dir.byName.get(r.path.toLowerCase());
    if (!x) continue;
    const s = textOf(await partBytes(src, x, LIMITS.part));
    const tag = r.type === 'table' ? /<(?:\w+:)?table\b[^<>]*>/.exec(s) : /<(?:\w+:)?location\b[^<>]*>/.exec(s);
    const range = tag && parseRange(attr(tag[0], 'ref') || '');
    if (range) out[r.type === 'table' ? 'tables' : 'pivots'].push(range);
  }
  return out;
}

// ---------- one worksheet's XML ----------
function sheetText(bytes) {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) throw new UnmergeError('utf16');
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}
const prefixOf = (s) => { const m = /<(?:(\w+):)?worksheet\b/.exec(s); if (!m) throw new UnmergeError('damaged', 'not a worksheet'); return m[1] ? m[1] + ':' : ''; };
// the mergeCells element: { from, to, merges, bad }
function mergeBlock(s, P) {
  const open = new RegExp(`<${P}mergeCells\\b[^<>]*?(/?)>`, 'g');
  const m = open.exec(s);
  if (!m) return null;
  let to = open.lastIndex;
  if (!m[1]) { const close = s.indexOf(`</${P}mergeCells>`, to); if (close < 0) throw new UnmergeError('damaged', 'mergeCells not closed'); to = close + P.length + 13; }
  const merges = [];
  let bad = 0;
  const one = new RegExp(`<${P}mergeCell\\b[^<>]*>`, 'g');
  one.lastIndex = m.index;
  for (let x; (x = one.exec(s)) && x.index < to;) {
    const r = parseRange(attr(x[0], 'ref') || '');
    // (at, end: where its tag starts and ends, for a list written again with some ranges left in: keptBlock)
    if (r) { r.at = x.index; r.end = one.lastIndex; merges.push(r); } else bad++;
  }
  return { from: m.index, to, merges, bad };
}
// The mergeCells element with the ranges in `gone` taken out (in the order of the file) and every other byte of it as it
// was: its attributes, the ranges left, entries that are not a range, anything else inside it. A count attribute
// (ECMA-376 Part 1 18.3.1.55, optional) that gave the number of entries of the list is set to the number left; one that
// gave another number is left as it was. A range taken out goes with its closing tag and whatever stands before it
// (ECMA-376 Part 1 18.3.1.54 gives mergeCell no content, but a file may hold a comment or an element there); a closing
// tag that cannot be found before the next entry or the end of the list: null (the sheet is not changed).
function keptBlock(s, block, P, gone) {
  const parts = [], close = `</${P}mergeCell>`, entry = new RegExp(`<${P}mergeCell\\b`, 'g');
  let at = block.from;
  for (const m of gone) {
    parts.push(s.slice(at, m.at));
    at = m.end;
    if (s[m.end - 2] !== '/') {
      const c = s.indexOf(close, m.end);
      entry.lastIndex = m.end;
      const next = entry.exec(s);
      if (c < 0 || c + close.length > block.to || (next && next.index < c)) return null;
      at = c + close.length;
    }
  }
  parts.push(s.slice(at, block.to));
  const text = parts.join(''), open = new RegExp(`^<${P}mergeCells\\b[^<>]*>`).exec(text);
  const had = block.merges.length + block.bad, n = attr(open[0], 'count');
  if (n === null || Number(n) !== had || !/^\s*\d+\s*$/.test(n)) return text;
  const tag = open[0].replace(/(\scount\s*=\s*)(["'])[^"']*\2/, (_, a, q) => `${a}${q}${had - gone.length}${q}`);
  return tag + text.slice(open[0].length);
}
export function statsOf(merges) {
  const st = { ranges: merges.length, vertical: 0, horizontal: 0, block: 0, single: 0, cells: 0, largest: null };
  let big = -1;
  for (const m of merges) {
    const h = m.r2 - m.r1 + 1, w = m.c2 - m.c1 + 1, n = h * w;
    if (n === 1) st.single++; else if (w === 1) st.vertical++; else if (h === 1) st.horizontal++; else st.block++;
    st.cells += n - 1;
    if (n > big) { big = n; st.largest = { ref: rangeText(m), cells: n }; }
  }
  return st;
}

// a cell element in a row: { c, from, to, tag, body, s, t, hasR }
function cellsOf(s, from, to, P, firstCol) {
  const out = [];
  const re = new RegExp(`<${P}c\\b([^<>]*?)(/?)>`, 'g');
  re.lastIndex = from;
  let col = firstCol - 1;
  for (let m; (m = re.exec(s)) && m.index < to;) {
    let end = re.lastIndex, body = '';
    if (!m[2]) { const close = s.indexOf(`</${P}c>`, end); if (close < 0 || close > to) throw new UnmergeError('damaged', 'cell not closed'); body = s.slice(end, close); end = close + P.length + 4; re.lastIndex = end; }
    const rAttr = attr(m[0], 'r');
    const ref = rAttr ? parseRef(rAttr) : null;
    col = ref ? ref.c : col + 1;
    out.push({ c: col, from: m.index, to: end, tag: m[0], body, s: attr(m[0], 's'), t: attr(m[0], 't'), hasR: !!rAttr });
  }
  return out;
}
// an element's text: from its opening tag to the first closing tag after it (by index: a lazy pattern would look from
// every opening tag to the end of a cell that has no closing one)
function inner(body, P, name) {
  const m = new RegExp(`<${P}${name}(?:\\s[^<>]*)?>`).exec(body);
  if (!m) return null;
  const end = body.indexOf(`</${P}${name}>`, m.index + m[0].length);
  return end < 0 ? null : { from: m.index, text: body.slice(m.index + m[0].length, end), to: end + P.length + name.length + 3 };
}
const vOf = (body, P) => { const x = inner(body, P, 'v'); return x ? x.text : null; };
const isOf = (body, P) => { const x = inner(body, P, 'is'); if (x) return [body.slice(x.from, x.to)]; const one = new RegExp(`<${P}is\\b[^<>]*/>`).exec(body); return one ? [one[0]] : null; };
const isEmpty = (cell, P) => !cell.body || (!new RegExp(`<${P}(f|is)\\b`).test(cell.body) && !vOf(cell.body, P));
// an empty element's tag (<row …/>) as an opening tag (<row …>): by index, not /\s*\/>$/ (a run of spaces in a tag
// would be looked at from each of its places)
const opened = (tag) => (tag.endsWith('/>') ? tag.slice(0, -2).trimEnd() + '>' : tag);
// the new cells of a row as pieces of the output: one string when they are small together (millions of small pieces
// cost more memory than the text: 3,999,200 filled cells, 1,172 MiB at the peak as one piece each, 436 MiB as rows), each its own
// piece when they reach 1 MiB (a long value copied into several cells is then not joined into one string)
const pieces = (cells) => { let n = 0; for (const c of cells) n += c.length; return n < 1048576 ? [cells.join('')] : cells; };
// what one sheet's rewrite counts (each count is said on the page, src/tools/unmerge-cells-and-fill.js doneNotes)
// (with columns chosen: outside, the ranges that reach outside them and stay merged, outsideFirst the first of them by
// name; badKept, entries that are not a cell range, left in the list as they were)
export const newCounts = () => ({ ranges: 0, filled: 0, kept: 0, noResult: 0, noResultCells: 0, emptyTop: 0, overlapping: 0, badRefs: 0, protected: false, outside: 0, outsideFirst: [], badKept: 0 });
// what a top-left cell gives the cells of its range: { t, inner } or { none: 'empty' | 'no-result' }
function valueOf(cell, P) {
  if (!cell || isEmpty(cell, P)) return { none: 'empty' };
  const b = cell.body, f = new RegExp(`<${P}f\\b`).test(b), v = vOf(b, P), t = cell.t || 'n';
  if (t === 'inlineStr' && !f) {
    const is = isOf(b, P);
    return is ? { t: 'inlineStr', inner: is[0], s: cell.s } : { none: 'empty' };
  }
  if (v === null || v === '') return { none: f ? 'no-result' : 'empty' };
  if (t === 'str' || t === 'inlineStr') return { t: 'inlineStr', inner: `<${P}is><${P}t xml:space="preserve">${v}</${P}t></${P}is>`, s: cell.s };
  if (t === 's' && f) return { none: 'no-result' }; // not written by spreadsheet programs: a formula's result is never a shared string
  return { t: t === 'n' ? null : t, inner: `<${P}v>${v}</${P}v>`, s: cell.s };
}
const newCell = (r, c, val, P) => `<${P}c r="${cellRef(r, c)}"${val.s != null ? ` s="${val.s}"` : ''}${val.t ? ` t="${val.t}"` : ''}>${val.inner}</${P}c>`;
// the columns of range m that get a value in row r (0-based), in order
function targetCols(m, r, mode) {
  if (r < m.r1 || r > m.r2 || mode === 'none') return null;
  if (mode === 'all') return r === m.r1 ? [m.c1 + 1, m.c2] : [m.c1, m.c2];
  if (mode === 'down') return r > m.r1 ? [m.c1, m.c1] : null;
  if (mode === 'right') return r === m.r1 && m.c2 > m.c1 ? [m.c1 + 1, m.c2] : null;
  return null;
}
function widenSpans(tag, cols) {
  const sp = attr(tag, 'spans');
  if (sp === null || !cols.length) return tag;
  let lo = Infinity, hi = -Infinity;
  for (const part of sp.trim().split(/\s+/)) { const [a, b] = part.split(':').map(Number); if (a > 0) lo = Math.min(lo, a); if (b > 0) hi = Math.max(hi, b); }
  for (const c of cols) { lo = Math.min(lo, c + 1); hi = Math.max(hi, c + 1); }
  return tag.replace(/(\sspans\s*=\s*)(["']).*?\2/, `$1"${lo}:${hi}"`);
}

// Rewrites one worksheet. Returns { text, counts } or { skip: reason, counts }.
// cols (parseCols): only the ranges that lie wholly inside those columns are unmerged and filled; the others stay in
// the mergeCells element (keptBlock), and so do entries that are not a cell range. No range inside: nothing is written.
export function editSheet(s, mode, { onRow = null, onRanges = null, cols = null } = {}) {
  const P = prefixOf(s);
  const block = mergeBlock(s, P);
  const counts = newCounts();
  counts.protected = new RegExp(`<${P}sheetProtection\\b`).test(s);
  if (!block) return { text: null, counts };
  let take = block.merges;
  if (cols) {
    const sp = splitCols(block.merges, cols);
    take = sp.inside;
    counts.outside = sp.outside.length; counts.outsideFirst = firstRefs(sp.outside, OUTSIDE_NAMED); counts.badKept = block.bad;
    if (!take.length) return { text: null, counts };
  }
  // with columns and a range left (or an entry that is not a range), the list written again with the others taken out
  const keep = cols && (counts.outside || block.bad), kept = keep ? keptBlock(s, block, P, take) : null;
  if (keep && kept === null) return { skip: 'damaged', counts };
  if (onRanges) onRanges(take);
  counts.ranges = take.length; counts.badRefs = cols ? 0 : block.bad;
  const sd = new RegExp(`<${P}sheetData\\b[^<>]*?(/?)>`).exec(s);
  if (!sd || sd.index > block.from) return { skip: 'layout', counts };
  const sdOpen = sd.index + sd[0].length;
  const sdClose = sd[1] ? sdOpen : s.indexOf(`</${P}sheetData>`, sdOpen);
  if (sdClose < 0 || sdClose > block.from) return { skip: 'layout', counts };
  // overlapping ranges (a damaged file): each cell is filled once, from the first range that reaches it
  const merges = take.map((m) => ({ ...m, val: null, cells: 0 })).sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1);
  if (merges.length) counts.first = { r: merges[0].r1, c: merges[0].c1 }; // where the preview starts
  const out = [s.slice(0, sdOpen)];
  let k = 0, active = [], prev = -1, lastRowEnd = sdOpen;
  const advance = (r) => {
    for (; k < merges.length && merges[k].r1 <= r; k++) active.push(merges[k]);
    if (active.length && active.some((m) => m.r2 < r)) active = active.filter((m) => m.r2 >= r);
  };
  // the cells row r gets: [{ c, m }] in column order, each column once
  const targets = (r) => {
    const list = [];
    for (const m of active) { const t = targetCols(m, r, mode); if (t) for (let c = t[0]; c <= t[1]; c++) list.push({ c, m }); }
    if (list.length < 2) return list;
    list.sort((a, b) => a.c - b.c);
    const one = [list[0]];
    for (let i = 1; i < list.length; i++) if (list[i].c !== one[one.length - 1].c) one.push(list[i]); else counts.overlapping++;
    return one;
  };
  const tops = (r) => active.filter((m) => m.r1 === r);
  // the box of the cells written (the sheet's dimension is widened to it at the end)
  let box = null;
  const fill = (t, r) => { if (t.m.val && !t.m.val.none) { t.m.cells++; counts.filled++; box = box ? { r1: Math.min(box.r1, r), c1: Math.min(box.c1, t.c), r2: Math.max(box.r2, r), c2: Math.max(box.c2, t.c) } : { r1: r, c1: t.c, r2: r, c2: t.c }; return true; } if (t.m.val && t.m.val.none === 'no-result') counts.noResultCells++; return false; };
  // rows with no element in the file between two rows that are there
  const gap = (from, to) => {
    for (let r = from; r < to;) {
      advance(r);
      if (!active.length) { if (k >= merges.length || merges[k].r1 >= to) return; r = Math.max(r + 1, merges[k].r1); continue; }
      const ts = targets(r);
      const cells = ts.filter((t) => fill(t, r)).map((t) => newCell(r, t.c, t.m.val, P));
      if (cells.length) out.push(`<${P}row r="${r + 1}">`, ...pieces(cells), `</${P}row>`);
      r++;
    }
  };
  const rowRe = new RegExp(`<${P}row\\b([^<>]*?)(/?)>`, 'g');
  rowRe.lastIndex = sdOpen;
  let seen = 0;
  for (let m; (m = rowRe.exec(s)) && m.index < sdClose;) {
    let end = rowRe.lastIndex, inner = end, innerEnd = end;
    if (!m[2]) { const close = s.indexOf(`</${P}row>`, end); if (close < 0 || close > sdClose) return { skip: 'damaged', counts }; innerEnd = close; end = close + P.length + 6; rowRe.lastIndex = end; }
    const rA = attr(m[0], 'r');
    const r = rA !== null ? Number(rA) - 1 : prev + 1;
    if (!Number.isInteger(r) || r < 0 || r >= MAX_ROW) return { skip: 'damaged', counts };
    if (r <= prev) return { skip: 'rows-order', counts };
    out.push(s.slice(lastRowEnd, m.index));
    gap(prev + 1, r);
    advance(r);
    const ts = active.length ? targets(r) : [], tp = active.length ? tops(r) : [];
    if (!ts.length && !tp.length) out.push(s.slice(m.index, end));
    else {
      const cells = cellsOf(s, inner, innerEnd, P, 0);
      for (let i = 1; i < cells.length; i++) if (cells[i].c <= cells[i - 1].c) return { skip: 'cells-order', counts };
      const byCol = new Map(cells.map((x) => [x.c, x]));
      for (const t of tp) { t.val = valueOf(byCol.get(t.c1), P); if (t.val.none === 'empty') counts.emptyTop++; if (t.val.none === 'no-result') counts.noResult++; }
      // the row again: its cells and the new ones in column order. A row or cell without r follows the one before it, so
      // no row or cell can be added between it and that one: it keeps its place without an r of its own.
      const parts = [];
      let i = 0, j = 0;
      const added = [];
      const old = (x) => s.slice(x.from, x.to);
      while (i < cells.length || j < ts.length) {
        if (j >= ts.length || (i < cells.length && cells[i].c < ts[j].c)) { parts.push(old(cells[i])); i++; continue; }
        const t = ts[j];
        if (i < cells.length && cells[i].c === t.c) {
          const x = cells[i];
          if (!isEmpty(x, P)) { counts.kept++; parts.push(old(x)); } else if (fill(t, r)) parts.push(newCell(r, t.c, t.m.val, P)); else parts.push(old(x));
          i++; j++; continue;
        }
        if (fill(t, r)) { parts.push(newCell(r, t.c, t.m.val, P)); added.push(t.c); }
        j++;
      }
      const tag = widenSpans(m[0], added);
      if (m[2] && parts.length) out.push(opened(tag), ...pieces(parts), `</${P}row>`);
      else if (m[2]) out.push(tag);
      else out.push(tag + s.slice(inner, cells.length ? cells[0].from : innerEnd), ...pieces(parts), s.slice(cells.length ? cells[cells.length - 1].to : innerEnd, innerEnd) + s.slice(innerEnd, end));
    }
    prev = r; lastRowEnd = end;
    if (onRow && (++seen % 2000) === 0) onRow(r + 1);
  }
  out.push(s.slice(lastRowEnd, sdClose));
  gap(prev + 1, merges.reduce((a, m) => Math.max(a, m.r2 + 1), 0));
  // a range whose top-left cell's row is not in the file at all: nothing to fill
  for (const m of merges) if (m.val === null) counts.emptyTop++;
  // the empty sheetData written as one tag gets a closing tag when rows were added
  if (sd[1]) {
    const added = out.slice(1).some((x) => x.length > 0);
    if (added) { out[0] = s.slice(0, sd.index) + opened(sd[0]); out.push(`</${P}sheetData>`); }
  }
  if (kept !== null) out.push(s.slice(sdClose, block.from), kept, s.slice(block.to));
  else out.push(s.slice(sdClose, block.from), s.slice(block.to));
  // the dimension (ECMA-376 Part 1, 18.3.1.35, the used range) widened to the cells written; a sheet without one gets none
  if (box) out[0] = widenDimension(out[0], box, P);
  // the pieces in order (not joined: a long text copied into many cells is one string in each piece until it is encoded)
  return { parts: out, counts, get text() { return out.join(''); } };
}

// <dimension ref="A1:B2"/> in the part of the sheet before sheetData: its ref widened to take in `box`. A ref that is not
// a cell or a range of cells is left as it is.
function widenDimension(head, box, P) {
  const m = new RegExp(`<${P}dimension\\b[^<>]*>`).exec(head);
  if (!m) return head;
  const ref = attr(m[0], 'ref'), d = ref === null ? null : parseRange(ref);
  if (!d) return head;
  const u = { r1: Math.min(d.r1, box.r1), c1: Math.min(d.c1, box.c1), r2: Math.max(d.r2, box.r2), c2: Math.max(d.c2, box.c2) };
  if (u.r1 === d.r1 && u.c1 === d.c1 && u.r2 === d.r2 && u.c2 === d.c2) return head;
  const tag = m[0].replace(/(\sref\s*=\s*)(["'])[^"']*\2/, (_, a, q) => `${a}${q}${rangeText(u)}${q}`);
  return head.slice(0, m.index) + tag + head.slice(m.index + m[0].length);
}

// ---------- the whole book ----------
async function openPackage(input) {
  const src = byteSource(input);
  if (src.size > LIMITS.file) throw new UnmergeError('too-big', `file:${LIMITS.file}`);
  // a ZIP's own directory first, so its limits (entries) are said in this page's words, not the reader's
  const zipped = src.size >= 4 && (await src.read(0, 4)).every((b, i) => b === [0x50, 0x4b, 3, 4][i]);
  const early = zipped ? await readDirectory(src) : null;
  const doc = await open(input, { limits: { part: LIMITS.part } }); // (the parts it reads whole: the same limit as here)
  // an Excel 97-2003 workbook is named as one (the page says to save it as .xlsx first), even when the reader finds it
  // damaged: this page would not change it either way; a password to open and other kinds keep their own reason
  const cfb = src.size >= 8 && (await src.read(0, 8)).every((b, i) => b === [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1][i]);
  if (doc.format === 'xls' || (cfb && doc.error === 'damaged')) throw new UnmergeError('xls');
  if (doc.error === 'too-big') {
    // the reader's words to this page's: an entry that says it unpacks to far more than deflate can give is a damaged
    // file, and a part the reader reads whole (workbook, relationships, styles, shared strings) has the limit of the
    // parts this page reads (the same 64 MiB)
    const d = String(doc.detail || '');
    if (/compression ratio/.test(d)) throw new UnmergeError('damaged', d);
    const m = /expands to \d+ bytes \(limit (\d+)\)/.exec(d);
    if (m && Number(m[1]) === LIMITS.part) throw new UnmergeError('too-big', `part:${LIMITS.part}`);
  }
  if (doc.error) throw new UnmergeError(doc.error, doc.detail);
  const dir = early || await readDirectory(src);
  const paths = await workbookParts(src, dir);
  return { src, doc, dir, paths };
}
const errOf = (err) => (err instanceof UnmergeError ? { error: err.code, detail: err.detail } : err instanceof RangeError ? { error: 'memory' } : { error: 'failed', detail: String(err && err.message || err) });

// scanBook(input) -> { format, date1904, notes, sheets: [{ index, name, state, kind, stats, protected, tables, pivots, error? }] }
export async function scanBook(input, { onProgress = null } = {}) {
  try {
    const { src, doc, dir, paths } = await openPackage(input);
    const sheets = [];
    for (const [i, sh] of doc.sheets.entries()) {
      const one = { index: i, name: sh.name, state: sh.state, kind: sh.kind };
      sheets.push(one);
      const path = paths[i] && paths[i].path;
      if (sh.kind !== 'worksheet' || !path) continue;
      if (onProgress) onProgress({ sheet: i + 1, sheets: doc.sheets.length });
      try {
        const x = dir.byName.get(path.toLowerCase());
        if (!x) throw new UnmergeError('damaged', 'sheet part missing');
        const s = sheetText(await sheetBytes(src, x, onProgress && ((done, total) => onProgress({ sheet: i + 1, sheets: doc.sheets.length, done, total }))));
        const P = prefixOf(s), block = mergeBlock(s, P);
        one.stats = statsOf(block ? block.merges : []);
        one.badRefs = block ? block.bad : 0;
        one.protected = new RegExp(`<${P}sheetProtection\\b`).test(s);
        const areas = await sheetAreas(src, dir, path);
        const ms = block ? block.merges : [];
        one.tables = areas.tables.length ? ms.filter((m) => areas.tables.some((a) => overlaps(m, a))).length : 0;
        one.pivots = areas.pivots.length ? ms.filter((m) => areas.pivots.some((a) => overlaps(m, a))).length : 0;
        one.firstRanges = ms.slice().sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1).slice(0, 3).map(rangeText);
        // every range as four numbers (r1, c1, r2, c2; 16 bytes each) and the tables' and PivotTables' ranges: the page
        // counts the ranges inside the columns typed from them (sheetCols) without reading the file again
        const boxes = new Int32Array(ms.length * 4);
        ms.forEach((m, k) => { boxes[4 * k] = m.r1; boxes[4 * k + 1] = m.c1; boxes[4 * k + 2] = m.r2; boxes[4 * k + 3] = m.c2; });
        one.boxes = boxes; one.areas = areas;
      } catch (err) { one.error = errOf(err); }
    }
    return { format: doc.format, date1904: doc.date1904, notes: doc.notes, sheets };
  } catch (err) { return errOf(err); }
}

// unmergeBook(input, { mode, sheets, cols }) -> { parts, size, sheets: [{ index, name, counts, skip? }] } or { error, detail }
// Before anything is written, the merged ranges of the chosen sheets are counted against LIMITS.merges and
// LIMITS.cells (over either: { error: 'too-big', detail: 'merges:N' | 'cells:N' }). cols: the columns (the text the
// person typed, or parseCols's spans); empty or null: every range. Only the ranges unmerged count against the limits.
export async function unmergeBook(input, { mode = 'all', sheets: chosen = [], cols: colsIn = null } = {}, { onProgress = null } = {}) {
  try {
    if (!MODES.includes(mode)) throw new UnmergeError('bad-input', 'mode');
    const cols = Array.isArray(colsIn) ? (colsIn.length && colsIn.every((x) => Array.isArray(x) && x.length === 2 && x.every((c) => Number.isInteger(c) && c >= 0 && c < MAX_COL)) ? joinCols(colsIn) : null) : parseCols(colsIn);
    if (Array.isArray(colsIn) && colsIn.length && !cols) throw new UnmergeError('bad-input', 'cols');
    if (cols && cols.error) throw new UnmergeError('bad-input', `${cols.error}:${cols.detail}`);
    const { src, doc, dir, paths } = await openPackage(input);
    const texts = new Map(), done = [];
    let merges = 0, cells = 0;
    const list = chosen.filter((i) => doc.sheets[i] && doc.sheets[i].kind === 'worksheet' && paths[i] && paths[i].path);
    // the ranges of the chosen sheets are added up before each sheet is changed: over a limit, the job ends with
    // nothing written (the new file is put together only after the last sheet)
    const sizes = (list) => {
      merges += list.length; cells += statsOf(list).cells;
      if (merges > LIMITS.merges) throw new UnmergeError('too-big', `merges:${LIMITS.merges}`);
      if (cells > LIMITS.cells) throw new UnmergeError('too-big', `cells:${LIMITS.cells}`);
    };
    let n = 0;
    for (const i of list) {
      n++;
      const x = dir.byName.get(paths[i].path.toLowerCase());
      if (!x) { done.push({ index: i, name: doc.sheets[i].name, skip: 'damaged', counts: null }); continue; }
      if (onProgress) onProgress({ what: 'sheet', sheet: n, sheets: list.length, row: 0 });
      let r = editSheet(sheetText(await sheetBytes(src, x, onProgress && ((done, total) => onProgress({ what: 'sheet', sheet: n, sheets: list.length, done, total })))), mode, { cols, onRanges: sizes, onRow: (row) => onProgress && onProgress({ what: 'sheet', sheet: n, sheets: list.length, row }) });
      done.push({ index: i, name: doc.sheets[i].name, counts: r.counts, skip: r.skip || null });
      if (r.parts && !r.skip) {
        const parts = r.parts;
        r = null;
        texts.set(x.name.toLowerCase(), await deflateParts(parts));
      }
    }
    if (onProgress) onProgress({ what: 'write' });
    const pkg = await writePackage(src, dir, texts);
    return { ...pkg, format: doc.format, sheets: done, changedParts: [...texts.keys()] };
  } catch (err) { return errOf(err); }
}

// The rows a preview shows: rows r0.. of sheet `index`, columns c0..c0+cols-1, as text ({ row, cells: [text|''] }).
// The rows before r0 are read too (the sheet is read from its start): onProgress({ row, of }) says the row reached, from
// 0 about every 5,000 rows to `of` = the last row shown (a first range far down a large sheet takes seconds to reach).
export async function previewRows(input, index, { r0 = 0, c0 = 0, rowsN = 8, cols = 8, chars = 120 } = {}, { onProgress = null } = {}) {
  const of = Math.min(r0 + rowsN, MAX_ROW);
  if (onProgress) onProgress({ row: 0, of });
  const doc = await open(input);
  if (doc.error) return [];
  const out = [], it = rows(doc, index);
  const byRow = new Map();
  let told = 0;
  for await (const r of it) {
    if (onProgress && r.row - told >= 5000 && r.row < of) { told = r.row; onProgress({ row: r.row, of }); }
    if (r.row - 1 < r0) continue;
    if (r.row - 1 >= r0 + rowsN) break;
    byRow.set(r.row - 1, r.cells.slice(c0, c0 + cols).map((x) => { if (!x) return ''; const w = x.w ?? String(x.v); return w.length > chars ? w.slice(0, chars) + '…' : w; }));
  }
  for (let r = r0; r < r0 + rowsN && r < MAX_ROW; r++) { const c = byRow.get(r) || []; out.push({ row: r + 1, cells: Array.from({ length: cols }, (_, j) => c[j] ?? '') }); }
  if (onProgress) onProgress({ row: of, of });
  return out;
}
