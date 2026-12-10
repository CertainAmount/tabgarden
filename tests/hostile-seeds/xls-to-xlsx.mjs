// Hostile seed of xls-to-xlsx (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32 } from './common.mjs';
import { pageCode } from './limits.mjs';
import { BOOK_LIMITS } from '../../src/sheet-read/xls-book.js';
import { CFB_LIMITS } from '../../src/sheet-read/cfb.js';
import { LIMITS as XLSX_LIMITS } from '../../src/sheet-read/xlsx.js';
const rec = (type, data) => cat(le16(type), le16(data.length), data);
// many byte arrays as one (a list too long to spread into cat)
const join = (list) => { let n = 0; for (const x of list) n += x.length; const o = new Uint8Array(n); let k = 0; for (const x of list) { o.set(x, k); k += x.length; } return o; };
const bof = (dt) => rec(0x0809, cat(le16(0x0600), le16(dt), le16(0x0dbb), le16(0x07cc), le32(0x000100c1), le32(6)));
const eof = rec(0x000a, new Uint8Array(0));
export function xls(body) {
  const chunks = [];
  for (let k = 0; k < body.length; k += 8000) chunks.push(body.subarray(k, k + 8000));
  if (!chunks.length) chunks.push(new Uint8Array(0));
  const sst = [rec(0x00fc, cat(le32(chunks.length), le32(chunks.length), le16(chunks[0].length), [0], chunks[0]))];
  for (const c of chunks.slice(1)) sst.push(rec(0x003c, cat(le16(c.length), [0], c)));
  return book(sst, chunks.map((c, i) => rec(0x00fd, cat(le16(i), le16(0), le16(0), le32(i)))));
}
// a workbook of one sheet: the globals' records besides the first (sst), and the sheet's records between its BOF and EOF
const book = (sst, sheetRecs) => books(sst, [sheetRecs]);
// a workbook of several sheets (S1, S2 …), each given by its records
function books(sst, sheets) {
  const xf = rec(0x00e0, cat(le16(0), le16(0), le16(0xfff5), new Uint8Array(14)));
  const pad = rec(0x0fff, new Uint8Array(4096)); // a record of no meaning: the stream stays out of the mini stream
  const bodies = sheets.map((recs) => join([bof(0x10), ...recs, eof]));
  const name = (i) => 'S' + (i + 1);
  const globalsWith = (pos) => join([bof(5), xf, ...bodies.map((_, i) => rec(0x0085, cat(le32(pos[i] || 0), [0, 0], [name(i).length, 0], name(i)))), pad, ...sst, eof]);
  const g = globalsWith([]).length, pos = [];
  for (let i = 0, at = g; i < bodies.length; i++) { pos.push(at); at += bodies[i].length; }
  return cfbOf(join([globalsWith(pos), ...bodies]));
}
// the compound file of one stream named Workbook: FAT sectors, DIFAT sectors when there are more than 109 FAT sectors,
// one directory sector, the stream
function cfbOf(stream) {
  const ns = Math.ceil(stream.length / 512);
  let nfat = 1, ndif = 0;
  for (;;) { ndif = Math.max(0, Math.ceil((nfat - 109) / 127)); if (nfat * 128 >= nfat + ndif + 1 + ns) break; nfat++; }
  const dirAt = nfat + ndif, at = dirAt + 1;
  const fat = new Uint32Array(nfat * 128).fill(0xffffffff);
  for (let i = 0; i < nfat; i++) fat[i] = 0xfffffffd;
  for (let i = 0; i < ndif; i++) fat[nfat + i] = 0xfffffffc;
  fat[dirAt] = 0xfffffffe;
  for (let i = 0; i < ns; i++) fat[at + i] = i === ns - 1 ? 0xfffffffe : at + 1 + i;
  const dif = new Uint32Array(ndif * 128).fill(0xffffffff);
  for (let k = 0; k < ndif; k++) {
    for (let j = 0; j < 127; j++) { const s = 109 + k * 127 + j; if (s < nfat) dif[k * 128 + j] = s; }
    dif[k * 128 + 127] = k + 1 < ndif ? nfat + k + 1 : 0xfffffffe;
  }
  const head = new Uint8Array(512), hv = new DataView(head.buffer);
  head.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(24, 0x3e, true); hv.setUint16(26, 3, true); hv.setUint16(28, 0xfffe, true); hv.setUint16(30, 9, true); hv.setUint16(32, 6, true);
  hv.setUint32(44, nfat, true); hv.setUint32(48, dirAt, true); hv.setUint32(56, 4096, true); hv.setUint32(60, 0xfffffffe, true);
  hv.setUint32(68, ndif ? nfat : 0xfffffffe, true); hv.setUint32(72, ndif, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + 4 * i, i < nfat ? i : 0xffffffff, true);
  const dir = new Uint8Array(512), dv = new DataView(dir.buffer);
  const entry = (i, name, type, child, start, size) => {
    const o = i * 128;
    for (let j = 0; j < name.length; j++) dv.setUint16(o + 2 * j, name.charCodeAt(j), true);
    dv.setUint16(o + 64, 2 * (name.length + 1), true); dir[o + 66] = type; dir[o + 67] = 1;
    dv.setUint32(o + 68, 0xffffffff, true); dv.setUint32(o + 72, 0xffffffff, true); dv.setUint32(o + 76, child, true);
    dv.setUint32(o + 116, start, true); dv.setUint32(o + 120, size, true);
  };
  entry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
  entry(1, 'Workbook', 2, 0xffffffff, at, stream.length);
  for (const i of [2, 3]) { dv.setUint32(i * 128 + 68, 0xffffffff, true); dv.setUint32(i * 128 + 72, 0xffffffff, true); dv.setUint32(i * 128 + 76, 0xffffffff, true); }
  const data = new Uint8Array(ns * 512); data.set(stream);
  return join([head, new Uint8Array(fat.buffer), new Uint8Array(dif.buffer), dir, data]);
}

// ---------- over the limits (tests/hostile.mjs over) ----------
const B = BOOK_LIMITS;
// MULRK: cells of one row, from column c, each an RK number (6 bytes); NUMBER-free and small
const mulrk = (r, c, n) => { const d = new Uint8Array(4 + 6 * n + 2), v = new DataView(d.buffer); v.setUint16(0, r, true); v.setUint16(2, c, true); for (let j = 0; j < n; j++) v.setUint32(4 + 6 * j + 2, 0x3ff00000 | 0, true); v.setUint16(4 + 6 * n, c + n - 1, true); return rec(0x00bd, d); };
// n cells: rows of 256 cells (as many records as that takes), rows counted from 0 (row numbers past 65,535 wrap, so
// at most 65,536 rows of 256)
const cells = (n) => { const out = []; for (let k = 0, r = 0; k < n; r++) { const m = Math.min(256, n - k); out.push(mulrk(r, 0, m)); k += m; } return out; };
// n rows of one cell each: RK records (an .xls sheet has 65,536 rows; the reader counts a row once for each sheet
// row it sees, so rows past 65,535 are not countable in one sheet)
const rkCell = (r, c) => { const d = new Uint8Array(10), v = new DataView(d.buffer); v.setUint16(0, r, true); v.setUint16(2, c, true); v.setUint32(6, 0x3ff00000, true); return rec(0x027e, d); };
// n merged ranges, 1,026 a record (A1:B1 each)
const merges = (n) => { const out = []; for (let k = 0; k < n;) { const m = Math.min(1026, n - k), d = new Uint8Array(2 + 8 * m), v = new DataView(d.buffer); v.setUint16(0, m, true); for (let j = 0; j < m; j++) v.setUint16(2 + 8 * j + 6, 1, true); out.push(rec(0x00e5, d)); k += m; } return out; };
// n records of no meaning in the sheet
const blanks = (n) => { const r = rec(0x0fff, new Uint8Array(0)); return Array.from({ length: n }, () => r); };
// rows of one cell each, in sheets of 65,536 rows
const rowSheets = (n) => { const out = []; for (let k = 0; k < n;) { const m = Math.min(65536, n - k), recs = new Array(m); for (let r = 0; r < m; r++) recs[r] = rkCell(r, 0); out.push(recs); k += m; } return out; };
// the page's sentences (src/tools/xls-to-xlsx.js, run as the page has them): a file it did not convert (refusal) and
// what a converted file's copy leaves out (sentences)
const page = () => pageCode('xls-to-xlsx', ['TOO_BIG', 'refusal', 'short', 'names', 'plural', 'sentences']);
const said = async (o) => (o.value && o.value.error ? (await page()).refusal({ name: 'a.xls', size: 1, slice: () => new Blob([]) }, o.value) : null);
const left = (words) => async (o) => (o.value && !o.value.error ? (await page()).sentences('a.xls', o.value).left.find((t) => t.includes(words)) || null : null);
const writing = 'skip: held while the copy is written (src/sheet-read/xls-book.js book.formula, called by src/xls-xlsx-write.js), not by readBook, the reader a chosen file is given to';
// a shared text table of the strings given (one byte a character), split into an SST record and CONTINUE records as
// Excel writes them: a string's header whole in one record, its characters going on in the next after a flag byte
function sstOf(strs) {
  const MAX = 8224, recs = [];
  let cur = [cat(le32(strs.length), le32(strs.length))], room = MAX - 8, type = 0x00fc;
  const flush = (lead) => { recs.push(rec(type, join(cur))); type = 0x003c; cur = lead ? [lead] : []; room = MAX - (lead ? lead.length : 0); };
  for (const s of strs) {
    if (room < 4) flush(null);
    cur.push(cat(le16(s.length), [0])); room -= 3;
    for (let k = 0; k < s.length;) { if (!room) flush(new Uint8Array([0])); const m = Math.min(room, s.length - k); cur.push(new TextEncoder().encode(s.slice(k, k + m))); room -= m; k += m; }
  }
  flush(null);
  return recs;
}
// a compound file whose directory holds n entries (the root and n - 1 empty streams, each the right sibling of the one
// before), in as many directory sectors as that takes; FAT sectors (and DIFAT sectors past 109 of them) before it
function dirCfb(n) {
  const nd = Math.ceil(n / 4);
  let nfat = 1, ndif = 0;
  for (;;) { ndif = Math.max(0, Math.ceil((nfat - 109) / 127)); if (nfat * 128 >= nfat + ndif + nd) break; nfat++; }
  const dirAt = nfat + ndif, fat = new Uint32Array(nfat * 128).fill(0xffffffff);
  for (let i = 0; i < nfat; i++) fat[i] = 0xfffffffd;
  for (let i = 0; i < ndif; i++) fat[nfat + i] = 0xfffffffc;
  for (let i = 0; i < nd; i++) fat[dirAt + i] = i === nd - 1 ? 0xfffffffe : dirAt + i + 1;
  const dif = new Uint32Array(ndif * 128).fill(0xffffffff);
  for (let k = 0; k < ndif; k++) {
    for (let j = 0; j < 127; j++) { const s = 109 + k * 127 + j; if (s < nfat) dif[k * 128 + j] = s; }
    dif[k * 128 + 127] = k + 1 < ndif ? nfat + k + 1 : 0xfffffffe;
  }
  const head = new Uint8Array(512), hv = new DataView(head.buffer);
  head.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(24, 0x3e, true); hv.setUint16(26, 3, true); hv.setUint16(28, 0xfffe, true); hv.setUint16(30, 9, true); hv.setUint16(32, 6, true);
  hv.setUint32(44, nfat, true); hv.setUint32(48, dirAt, true); hv.setUint32(56, 4096, true); hv.setUint32(60, 0xfffffffe, true);
  hv.setUint32(68, ndif ? nfat : 0xfffffffe, true); hv.setUint32(72, ndif, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + 4 * i, i < nfat ? i : 0xffffffff, true);
  const dir = new Uint8Array(nd * 512), dv = new DataView(dir.buffer);
  for (let i = 0; i < n; i++) {
    const o = i * 128, name = i ? 'e' : 'Root Entry';
    for (let j = 0; j < name.length; j++) dv.setUint16(o + 2 * j, name.charCodeAt(j), true);
    dv.setUint16(o + 64, (name.length + 1) * 2, true); dir[o + 66] = i ? 2 : 5;
    dv.setUint32(o + 68, 0xffffffff, true); dv.setUint32(o + 72, i && i + 1 < n ? i + 1 : 0xffffffff, true); dv.setUint32(o + 76, i ? 0xffffffff : 1, true);
    dv.setUint32(o + 116, 0xfffffffe, true);
  }
  return join([head, new Uint8Array(fat.buffer), new Uint8Array(dif.buffer), dir]);
}
const X = XLSX_LIMITS, xlsxOnly = 'skip: a limit of the .xlsx reader (src/sheet-read/xlsx.js); readBook, the reader of an .xls here, holds only sheets, strings and text of these',
  readSheet = 'skip: held by src/sheet-read/xls.js readSheet (the .xls reader of other tools); readBook reads each sheet itself, under BOOK_LIMITS';
export const over = {
  limits: ['src/sheet-read/xls-book.js#BOOK_LIMITS', 'src/sheet-read/cfb.js#CFB_LIMITS', 'src/sheet-read/xlsx.js#LIMITS'],
  cases: {
    // (2026-12-10: the directory's refusal had no input and said no value)
    'CFB_LIMITS.entries': { what: 'entries in its compound file directory', make: () => dirCfb(CFB_LIMITS.entries + 2), says: said },
    'LIMITS.sheets': { what: 'chart sheets and macro sheets together', make: () => books([], Array.from({ length: X.sheets + 1 }, () => [])), says: said },
    // a table of shared text that says it holds one string more than the limit (refused before any is read)
    'LIMITS.strings': { what: 'pieces of shared text', make: () => book([rec(0x00fc, cat(le32(X.strings + 1), le32(X.strings + 1)))], []), says: said },
    // two shared texts one character longer than a cell holds: cut there, counted and said (under: two of the limit's length)
    'LIMITS.text': { cut: true, what: 'texts longer than the', count: 2, make: () => book(sstOf(['a'.repeat(X.text + 1), 'b'.repeat(X.text + 1)]), []), under: () => book(sstOf(['a'.repeat(X.text), 'b'.repeat(X.text)]), []), says: left('texts longer than the') },
    'LIMITS.part': xlsxOnly, 'LIMITS.stringChars': xlsxOnly, 'LIMITS.sheet': xlsxOnly, 'LIMITS.ms': xlsxOnly,
    'LIMITS.cells': readSheet, 'LIMITS.rows': readSheet, 'LIMITS.cols': readSheet, 'LIMITS.merges': readSheet,
    'BOOK_LIMITS.cells': { what: 'cells with a value or a format', make: () => book([], cells(B.cells + 1)), says: said },
    'BOOK_LIMITS.rows': { what: 'rows in all its sheets', make: () => books([], rowSheets(B.rows + 1)), says: said },
    'BOOK_LIMITS.parts': { what: 'merged ranges, hyperlinks', make: () => book([], merges(B.parts + 1)), says: said },
    'BOOK_LIMITS.textChars': { what: 'characters of text outside', make: () => book([], labels(B.textChars + 1)), says: said },
    'BOOK_LIMITS.records': { what: 'records in its sheets', make: () => book([], blanks(B.records + 1)), says: said },
    // each other limit under its value, their memory together over it
    'BOOK_LIMITS.memory': { what: 'bytes of memory', make: heavy, says: said },
    'BOOK_LIMITS.formulaChars': writing,
    'BOOK_LIMITS.formulaTotal': writing,
  },
};
// LABEL records of 8,000 one-byte characters each (the last shorter), one a cell down column A, n characters in all
function labels(n) {
  const out = [], per = 8000;
  for (let k = 0, r = 0; k < n; r++) { const m = Math.min(per, n - k), d = new Uint8Array(9 + m), v = new DataView(d.buffer); v.setUint16(0, r % 65536, true); v.setUint16(2, Math.floor(r / 65536), true); v.setUint16(6, m, true); d.fill(97, 9); out.push(rec(0x0204, d)); k += m; }
  return out;
}
// each limit under its value, their memory together over it: rows of 3 cells (WEIGHTS cells 160, rows 100) in sheets
// of 65,536 rows, to one row under the rows' limit, then merged ranges one under theirs (parts 250)
function heavy() {
  const nrows = B.rows - 1, sheets = [];
  for (let k = 0; k < nrows;) { const m = Math.min(65536, nrows - k), recs = new Array(m); for (let r = 0; r < m; r++) recs[r] = mulrk(r, 0, 3); sheets.push(recs); k += m; }
  sheets.push(merges(B.parts - 1));
  return books([], sheets);
}
