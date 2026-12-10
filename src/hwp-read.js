// HWP Viewer: reads the text, tables, pictures and equation scripts of HWP 5.x (.hwp) and HWPX (.hwpx) documents
// into a plain model that the page draws (src/tools/hwp-viewer.js) and the Node tests read (tests/hwp-read.mjs).
// 본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
// (This product was developed with reference to Hancom's public document on the HWP document file (.hwp) format;
// the sentence above is the one Hancom's terms for that document ask for, word for word.)
// Written from Hancom's published "HWP document file format 5.0" (revision 1.3): FileHeader (table 3), the record
// header (tag 10 bits, level 10 bits, size 12 bits; 0xFFF = a 32-bit size follows), control characters (table 6),
// PARA_HEADER/PARA_TEXT/PARA_CHAR_SHAPE (tables 58-61), CTRL_HEADER, LIST_HEADER, TABLE and cell properties
// (tables 64-80), CHAR_SHAPE base size (table 33), BIN_DATA (tables 17-18), picture info (table 32), EQEDIT
// (table 105). The compound file layer follows Microsoft's [MS-CFB]. HWPX is read as a ZIP (src/zip-names.js) of
// OWPML XML parts; the element names were read from public sample files (no standard text was used).
// Nothing here touches the DOM or the network; document text only ever becomes strings in the model.
import { readZip, bytesSource, decodeAs, ZipError } from './zip-names.js';

export class HwpError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}
// A file says how large its parts are, how many rows a table has, how far a span reaches; none of that is taken on
// trust (review 2026-11-30: a 2 KB file declaring a 99,999 x 99,999 table closed the tab). Every count read from a
// file has a ceiling here, and a file over one ends in a sentence (HwpError) instead of a frozen or closed tab.
export const LIMITS = {
  file: 512 << 20, // the file itself
  part: 64 << 20, // one stream or XML part, unpacked (the largest part in our public samples was 4.5 MB)
  pictures: 256 << 20, // the pictures shown, together; the rest get a box
  records: 2000000, // HWP 5 records, all streams together
  paragraphs: 500000, // paragraphs, those in tables and boxes included
  cells: 1000000, // table cells
  depth: 40, // tables, text boxes and notes inside one another
  xmlDepth: 400, // XML elements open at once
  tag: 1 << 20, // characters in one XML tag
  grid: 2000000, // rows x columns of one table as laid out (Excel's sheet is 1,048,576 x 16,384; HWP 5 counts rows and columns in 16 bits)
  gridAll: 20000000, // rows x columns of all tables together
};

// ---------- small helpers ----------
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
const utf16 = (b, o, n) => { let s = ''; for (let i = 0; i < n && o + 2 * i + 1 < b.length; i++) s += String.fromCharCode(u16(b, o + 2 * i)); return s; };
const now = () => (globalThis.performance ? performance.now() : Date.now());
// Long documents: the parsers give the browser a turn every ~12 ms so the page keeps responding.
function pacer() {
  let last = now();
  return async () => {
    if (now() - last < 12) return;
    await new Promise((r) => setTimeout(r, 0));
    last = now();
  };
}

// raw deflate (HWP 5 streams; HWPX entries): the browser's DecompressionStream first; if it refuses the data (some
// writers leave bytes after the end of the stream, which it reports as an error) the vendored fflate is tried.
let fflate = null;
export const setInflater = (f) => { fflate = f; }; // the page passes a loader for /vendor/fflate.mjs
async function inflateRaw(u8, limit = LIMITS.part) {
  let first;
  if (typeof DecompressionStream === 'function') {
    try {
      const r = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const parts = []; let n = 0;
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        n += value.length; if (n > limit) { r.cancel().catch(() => {}); throw new HwpError('too-big'); }
        parts.push(value);
      }
      const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    } catch (e) { if (e instanceof HwpError) throw e; first = e; }
  }
  const lib = fflate && await (typeof fflate === 'function' ? fflate() : fflate).catch(() => null);
  if (!lib) throw new HwpError('damaged', { why: String(first && first.message || 'no inflater') });
  // fflate's streaming inflater, fed 64 KB at a time, so a stream that unpacks to more than the limit stops there
  try {
    const parts = []; let n = 0;
    const inf = new lib.Inflate((chunk) => { n += chunk.length; if (n > limit) throw new HwpError('too-big'); parts.push(chunk); });
    for (let o = 0; o < u8.length; o += 65536) inf.push(u8.subarray(o, Math.min(u8.length, o + 65536)), o + 65536 >= u8.length);
    const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  } catch (e) { if (e instanceof HwpError) throw e; throw new HwpError('damaged', { why: String(e.message) }); }
}

// ---------- what the first bytes say ----------
const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
export function detect(head) {
  if (!head.length) return 'empty';
  if (CFB_SIG.every((v, i) => head[i] === v)) return 'cfb';
  if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5) && (head[3] === 4 || head[3] === 6)) return 'zip';
  const a = String.fromCharCode(...head.subarray(0, 32));
  if (a.startsWith('HWP Document File V')) return 'hwp3'; // HWP 2.x/3.x: "HWP Document File V3.00" + 0x1A 1 2 3 4 5
  if (/^(﻿|\xef\xbb\xbf)?\s*<\?xml/.test(a) || /^\s*<HWPML/i.test(a)) return 'xml';
  return 'other';
}

// ---------- compound file ([MS-CFB]) ----------
const FREE = 0xfffffffa; // sector numbers at or above this end a chain
function readCfb(b) {
  if (b.length < 512) throw new HwpError('cut');
  const shift = u16(b, 30), mshift = u16(b, 32);
  if (shift !== 9 && shift !== 12 || mshift !== 6) throw new HwpError('damaged', { why: 'sector size' });
  const ssz = 1 << shift, msz = 1 << mshift;
  const nfat = u32(b, 44), dir1 = u32(b, 48), mcut = u32(b, 56) || 4096, mfat1 = u32(b, 60), nmfat = u32(b, 64), difat1 = u32(b, 68), ndifat = u32(b, 72);
  const nsec = Math.floor((b.length - ssz) / ssz) + (b.length % ssz ? 1 : 0);
  const sec = (i) => { if (i >= nsec) throw new HwpError('cut'); const o = (i + 1) * ssz; return b.subarray(o, Math.min(o + ssz, b.length)); };
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(u32(b, 76 + 4 * i));
  if (nfat > nsec || nmfat > nsec || ndifat > nsec) throw new HwpError('damaged', { why: 'more sectors listed than the file holds' });
  const seenDifat = new Set(); // a DIFAT chain that points back at itself would otherwise be followed ndifat times
  for (let d = difat1, k = 0; k < ndifat && d < FREE; k++) { if (seenDifat.has(d)) throw new HwpError('damaged', { why: 'DIFAT loop' }); seenDifat.add(d); const s = sec(d); for (let i = 0; i < ssz / 4 - 1; i++) difat.push(u32(s, 4 * i)); d = u32(s, ssz - 4); }
  if (nfat > difat.length) throw new HwpError('damaged', { why: 'FAT' });
  const fat = new Uint32Array(nfat * (ssz / 4));
  for (let k = 0; k < nfat; k++) { const s = sec(difat[k]); for (let i = 0; i < ssz / 4 && 4 * i + 3 < s.length; i++) fat[k * (ssz / 4) + i] = u32(s, 4 * i); }
  const chain = (start, table, max) => { const out = []; for (let i = start; i < FREE; i = table[i]) { if (i >= table.length || out.length > max) throw new HwpError('damaged', { why: 'sector chain' }); out.push(i); } return out; };
  const read = (start, size) => { const ids = chain(start, fat, nsec); const out = new Uint8Array(Math.min(size, ids.length * ssz)); let o = 0; for (const i of ids) { if (o >= out.length) break; const s = sec(i).subarray(0, out.length - o); out.set(s, o); o += s.length; } return out; };
  const dirs = read(dir1, 1 << 30);
  const ents = [];
  for (let o = 0; o + 128 <= dirs.length; o += 128) {
    const nl = u16(dirs, o + 64);
    ents.push({ name: utf16(dirs, o, Math.max(0, Math.min(32, nl / 2 - 1))), type: dirs[o + 66], l: u32(dirs, o + 68), r: u32(dirs, o + 72), c: u32(dirs, o + 76), start: u32(dirs, o + 116), size: u32(dirs, o + 120) });
  }
  if (!ents.length || ents[0].type !== 5) throw new HwpError('damaged', { why: 'no root entry' });
  const root = ents[0];
  const mini = root.start < FREE ? read(root.start, root.size) : new Uint8Array(0);
  const minifat = new Uint32Array(nmfat * (ssz / 4));
  if (mfat1 < FREE) { let k = 0; for (const i of chain(mfat1, fat, nsec)) { const s = sec(i); for (let j = 0; j < ssz / 4 && k < minifat.length; j++) minifat[k++] = u32(s, 4 * j); } }
  const readMini = (start, size) => { const ids = chain(start, minifat, minifat.length); const out = new Uint8Array(Math.min(size, ids.length * msz)); let o = 0; for (const i of ids) { if (o >= out.length) break; const s = mini.subarray(i * msz, Math.min(i * msz + msz, mini.length, i * msz + out.length - o)); out.set(s, o); o += s.length; } return out; };
  const streams = new Map(), seen = new Set();
  // the directory tree, walked with a list instead of recursion (30,000 entries in one chain would overflow the stack)
  const todo = [[root.c, '']];
  while (todo.length) {
    const [idx, prefix] = todo.pop();
    if (idx >= ents.length || seen.has(idx)) continue; // 0xFFFFFFFF (no entry) is past the end too
    seen.add(idx);
    const e = ents[idx];
    todo.push([e.l, prefix], [e.r, prefix]);
    const p = prefix + e.name;
    if (e.type === 2) streams.set(p, { size: e.size, get: () => (e.size < mcut ? readMini(e.start, e.size) : read(e.start, e.size)) });
    else if (e.type === 1) todo.push([e.c, p + '/']);
  }
  return streams;
}

// ---------- HWP 5 records ----------
const T = { ID_MAPPINGS: 17, BIN_DATA: 18, FACE_NAME: 19, BORDER_FILL: 20, CHAR_SHAPE: 21, PARA_SHAPE: 25, PARA_HEADER: 66, PARA_TEXT: 67, PARA_CHAR_SHAPE: 68, CTRL_HEADER: 71, LIST_HEADER: 72, PAGE_DEF: 73, TABLE: 77, SHAPE_COMPONENT: 76, OLE: 84, PICTURE: 85, EQEDIT: 88 };
function records(d, count) {
  const out = [];
  let zeros = 0;
  for (let o = 0; o + 4 <= d.length;) {
    const h = u32(d, o); o += 4;
    if (++count.n > LIMITS.records) throw new HwpError('too-many', { what: 'records', limit: LIMITS.records });
    // tag 0, level 0, size 0 is no record of the format; a long run of them is a stream of zeros, not a document
    if (h === 0) { if (++zeros > 10000) throw new HwpError('damaged', { why: 'a run of empty records' }); } else zeros = 0;
    let size = h >>> 20;
    if (size === 0xfff) { if (o + 4 > d.length) break; size = u32(d, o); o += 4; }
    if (o + size > d.length) throw new HwpError('damaged', { why: 'a record runs past the end of its stream' });
    out.push({ tag: h & 0x3ff, level: (h >>> 10) & 0x3ff, data: d.subarray(o, o + size), kids: [] });
    o += size;
  }
  return out;
}
// records -> tree: a record of level n belongs to the closest earlier record of level n-1
function tree(recs) {
  const top = [], stack = [];
  for (const r of recs) {
    while (stack.length && stack[stack.length - 1].level >= r.level) stack.pop();
    (stack.length && stack[stack.length - 1].level === r.level - 1 ? stack[stack.length - 1].kids : top).push(r);
    stack.push(r);
  }
  return top;
}
const ctrlId = (rec) => { const v = u32(rec.data, 0); return String.fromCharCode((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); };
// The paragraph lists among a record's children: each LIST_HEADER starts one, the PARA_HEADERs after it belong to it
function lists(kids) {
  const out = []; let cur = null;
  for (const k of kids) {
    if (k.tag === T.LIST_HEADER) { cur = { head: k, paras: [] }; out.push(cur); } else if (k.tag === T.PARA_HEADER && cur) cur.paras.push(k);
  }
  return out;
}
const EXTENDED = new Set([1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23]);
const INLINE = new Set([4, 5, 6, 7, 8, 9, 19, 20]);

// ---------- how the document looks: character shapes, paragraph shapes, borders and fills, paper ----------
// Both formats are read into the same plain values (doc.styles), which the page turns into CSS by number only:
//   char:   { size (1/100 pt), bold, italic, under (0 none, 1 under, 2 over), strike, sup, sub, color [r,g,b]|null,
//             fonts [names], serif, spacing (% of the size) }
//   para:   { align ('justify'|'left'|'right'|'center'|'distribute'), left, right, indent, top, bottom (HWPUNIT,
//             1/7200 inch), line: { type ('percent'|'fixed'|'space'|'least'), v }, pageBefore }
//   border: { sides: [left, right, top, bottom] each { type ('none'|'solid'|'dashed'|'dotted'|'double'), mm, color },
//             fill [r,g,b]|null, unpainted (a picture or gradation fill the page does not draw) }; a table's own
//             border and fill is table.bf, a cell's cell.bf
//   paper (doc.sections[i].page): { w, h, left, right, top, bottom, header, footer, gutter } in HWPUNIT, w and h as
//             the page is turned (a landscape page is wider than tall)
// Paragraph margins, indents and spacing are stored at twice their size in HWP 5 files and in the hp:default branch of
// HWPX (the hp:case branch for the 2016 "HwpUnitChar" namespace holds them at their size); both public twin samples
// (one document saved as .hwp and as .hwpx) and Hancom's 10 pt outline steps (1000 in hp:case, 2000 elsewhere) agree.
const KEEP = 1e6; // style ids above this are not kept (a damaged file could name any number)
const okId = (v) => Number.isInteger(v) && v >= 0 && v < KEEP;
const BORDER_MM = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0]; // table 26
// table 25 lists line kinds from 0 (solid); the files store them one higher, 0 being "no line" (a SOLID 0.12 mm border
// of an HWPX twin is stored as kind 1, width 1 in its .hwp file)
const BORDER5 = ['none', 'solid', 'dashed', 'dotted', 'dashed', 'dashed', 'dashed', 'dotted', 'double', 'double', 'double', 'double', 'solid', 'double', 'solid', 'solid', 'solid', 'solid'];
const BORDERX = { NONE: 'none', SOLID: 'solid', DASH: 'dashed', LONG_DASH: 'dashed', DASH_DOT: 'dashed', DASH_DOT_DOT: 'dashed', DOT: 'dotted', CIRCLE: 'dotted', DOUBLE_SLIM: 'double', SLIM_THICK: 'double', THICK_SLIM: 'double', SLIM_THICK_SLIM: 'double', DOUBLE_WAVE: 'double' };
const ALIGN5 = ['justify', 'left', 'right', 'center', 'distribute', 'distribute'];
const ALIGNX = { JUSTIFY: 'justify', LEFT: 'left', RIGHT: 'right', CENTER: 'center', DISTRIBUTE: 'distribute', DISTRIBUTE_SPACE: 'distribute' };
const LINE5 = ['percent', 'fixed', 'space', 'least'];
const LINEX = { PERCENT: 'percent', FIXED: 'fixed', BETWEEN_LINES: 'space', AT_LEAST: 'least' };
const colorRef = (v) => (v >>> 24 ? null : [v & 255, (v >>> 8) & 255, (v >>> 16) & 255]); // COLORREF 0x00BBGGRR; a high byte = none
const hexColor = (s) => { const m = /^#([0-9a-f]{6})$/i.exec(s || ''); if (!m) return null; const v = parseInt(m[1], 16); return [v >>> 16, (v >>> 8) & 255, v & 255]; };
const SERIF = /바탕|명조|궁서|신명|batang|gungsuh|myeongjo|myungjo|mincho|serif|times|song/i;
// What the page will do with a value is decided there; here a number that is no number becomes null
const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };
// default paper when a file says none: A4 with the margins Hangul writes in new documents (as in the public samples:
// 30 mm left and right, 20 mm top, 15 mm bottom, header and footer)
export const PAPER = { w: 59528, h: 84188, left: 8504, right: 8504, top: 5668, bottom: 4252, header: 4252, footer: 4252, gutter: 0 };
function paper(w, h, landscape, m) {
  w = num(w); h = num(h);
  if (!(w > 0 && h > 0)) return null;
  if (landscape && w < h) [w, h] = [h, w]; // stored as the sheet stands upright; turned, it is wider than tall
  const out = { w, h };
  for (const k of ['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter']) out[k] = Math.max(0, num(m[k]) || 0);
  return out;
}

// One builder for both formats: paragraphs gather parts (text with a size, inline pictures, equations, note marks);
// a table, or the paragraphs of a text box, ends the text before it and comes as its own block.
// A paragraph block also says its paragraph shape (ps), the character shape of each string part (ss, one entry per
// part, null for the others) and whether a new page starts before it (brk). A paragraph with no text at all is kept as
// an empty block (empty: 1, cs: its character shape): it takes a line on the page, and none in the text and CSV.
function builder(stats) {
  const sizes = new Map(); // size in 1/100 pt -> characters, to find the body size
  return {
    sizes,
    para() {
      const parts = [], ss = [], blocks = [], len = new Map();
      let text = '', cur = null, ps = null, brk = 0, cs0 = null;
      const push = () => { if (text) { parts.push(text); ss.push(cur); text = ''; } };
      const add = (b) => { if (brk) { b.brk = 1; brk = 0; } blocks.push(b); };
      const flush = () => {
        push();
        if (!parts.length) return;
        let best = null, bestN = -1; for (const [s, n] of len) if (n > bestN) { best = s; bestN = n; }
        const plain = parts.filter((x) => typeof x === 'string').join('');
        if (plain.trim() || parts.some((x) => typeof x !== 'string')) add({ t: 'p', parts: parts.splice(0), ss: ss.splice(0), size: best, ps });
        else { parts.length = 0; ss.length = 0; }
        len.clear();
      };
      return {
        set(o) { if ('ps' in o) ps = o.ps; if (o.brk) brk = 1; if ('cs' in o && cs0 === null) cs0 = o.cs; },
        text(s, size, cs = null) {
          if (!s) return;
          if (cs0 === null) cs0 = cs;
          if (cs !== cur) { push(); cur = cs; }
          text += s;
          const v = s.replace(/\s/g, ''), n = v.length - (v.match(/[\ud800-\udbff][\udc00-\udfff]/g) || []).length; // characters, not UTF-16 units
          if (n && size) { len.set(size, (len.get(size) || 0) + n); sizes.set(size, (sizes.get(size) || 0) + n); }
          stats.chars += n;
        },
        part(x) { push(); parts.push(x); ss.push(null); },
        block(b) { flush(); if (ps !== null && b.ps === undefined) b.ps = ps; add(b); },
        end() { flush(); if (!blocks.length) add({ t: 'p', parts: [], ss: [], size: null, ps, cs: cs0, empty: 1 }); return blocks; },
      };
    },
  };
}

// The file header of an HWP 5 file: refuses what this tool does not open (the page calls it as soon as a file is chosen)
export function checkHwp5(bytes) {
  const streams = readCfb(bytes);
  const fh = streams.get('FileHeader');
  if (!fh) throw new HwpError('cfb-other'); // a compound file of another program (an old .doc, .xls, .msg, .msi)
  const h = fh.get();
  if (h.length < 40 || String.fromCharCode(...h.subarray(0, 17)) !== 'HWP Document File') throw new HwpError('cfb-other');
  const ver = u32(h, 32), props = u32(h, 36);
  if (props & 2 || props & 0x100) throw new HwpError('password');
  if (props & 4) throw new HwpError('distribution');
  if (props & 0x10 || props & 0x400) throw new HwpError('drm');
  return { streams, version: [24, 16, 8, 0].map((k) => (ver >>> k) & 255).join('.'), props };
}
export async function readHwp5(bytes) {
  const { streams, version, props } = checkHwp5(bytes);
  const compressed = !!(props & 1);
  const pace = pacer();
  const get = async (name, packed = compressed) => { const s = streams.get(name); if (!s) return null; if (s.size > LIMITS.part) throw new HwpError('too-big'); const raw = s.get(); return packed ? inflateRaw(raw) : raw; };
  const sectionNames = [...streams.keys()].map((n) => /^BodyText\/Section(\d+)$/.exec(n)).filter(Boolean).sort((a, b) => a[1] - b[1]).map((m) => m[0]);
  if (!sectionNames.length) throw new HwpError([...streams.keys()].some((n) => n.startsWith('ViewText/')) ? 'distribution' : 'damaged', { why: 'no BodyText' });
  // DocInfo: fonts, borders and fills, character and paragraph shapes, and the list of binary items (pictures)
  const charSize = [], bins = [], count = { n: 0 }, faces = [], styles = { char: new Map(), para: new Map(), border: new Map() };
  let groups = null; // the number of fonts for each language (ID_MAPPINGS 1-7): the FACE_NAME records come in that order
  const verNum = version.split('.').reduce((a, x) => a * 256 + +x, 0);
  const di = await get('DocInfo');
  if (di) for (const r of records(di, count)) {
    const d = r.data;
    if (r.tag === T.CHAR_SHAPE) { charSize.push(d.length >= 46 ? i32(d, 42) : null); if (d.length >= 56) styles.char.set(charSize.length - 1, charShape5(d)); }
    else if (r.tag === T.ID_MAPPINGS && d.length >= 32) groups = [1, 2, 3, 4, 5, 6, 7].map((k) => i32(d, 4 * k));
    else if (r.tag === T.FACE_NAME && d.length >= 3) faces.push(utf16(d, 3, Math.min(u16(d, 1), 128)));
    else if (r.tag === T.BORDER_FILL && d.length >= 32) styles.border.set(styles.border.size + 1, borderFill5(d)); // ids count from 1
    else if (r.tag === T.PARA_SHAPE && d.length >= 28) styles.para.set(styles.para.size, paraShape5(d, verNum));
    else if (r.tag === T.BIN_DATA && r.data.length >= 2) {
      const a = u16(r.data, 0), type = a & 15;
      let o = 2;
      if (type === 0) { o += 2 + 2 * u16(r.data, o); o += 2 + 2 * u16(r.data, o); bins.push({ type: 'link' }); continue; }
      const id = u16(r.data, o); o += 2;
      const ext = type === 1 ? utf16(r.data, o + 2, u16(r.data, o)).toLowerCase() : 'ole';
      bins.push({ type: type === 1 ? 'embed' : 'storage', id, ext, packed: (a & 0x30) === 0x10 ? true : (a & 0x30) === 0x20 ? false : compressed });
    }
  }
  // the font names of a character shape: its Hangul face (language 0) and its Latin face (language 1)
  if (groups) {
    const start = [0]; for (const n of groups) start.push(start[start.length - 1] + Math.max(0, n));
    for (const c of styles.char.values()) {
      const hangul = c.faceIds[0] < groups[0] ? faces[c.faceIds[0]] : undefined, latin = c.faceIds[1] < groups[1] ? faces[start[1] + c.faceIds[1]] : undefined;
      c.fonts = [...new Set([latin, hangul].filter(Boolean))]; c.serif = SERIF.test(hangul || ''); delete c.faceIds;
    }
  } else for (const c of styles.char.values()) { c.fonts = []; c.serif = false; delete c.faceIds; }
  const stats = newStats();
  const b = builder(stats), notes = [];
  const sections = [];
  const pics = pictureStore(stats);
  const pictureOf = async (binId, size) => {
    const bin = bins[binId - 1];
    stats.pictures++;
    const dim = size ? { w: size[0], h: size[1] } : {};
    if (!bin || bin.type !== 'embed') return { t: 'pic', ext: bin ? bin.ext : '', bytes: null, ...dim };
    const name = `BinData/BIN${bin.id.toString(16).toUpperCase().padStart(4, '0')}.${bin.ext}`;
    const key = [...streams.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
    const data = key && SHOWN.has(bin.ext) ? await pics.get(key, streams.get(key).size, async () => { try { return await get(key, bin.packed); } catch { return streams.get(key).get(); } }) : null;
    return { t: 'pic', ext: bin.ext, bytes: data, ...dim };
  };
  // the paragraphs of a list -> blocks
  const paras = async (list, depth) => { const out = []; for (const p of list) out.push(...await paragraph(p, depth)); return out; };
  async function paragraph(p, depth = 0) {
    await pace();
    if (depth > LIMITS.depth) throw new HwpError('too-deep', { limit: LIMITS.depth });
    if (++stats.paragraphs > LIMITS.paragraphs) throw new HwpError('too-many', { what: 'paragraphs', limit: LIMITS.paragraphs });
    const pb = b.para();
    // paragraph header (table 58): paragraph shape at 8, break kind at 11 (0x04 a page break)
    if (p.data.length >= 12) {
      const ps = u16(p.data, 8), shape = styles.para.get(ps);
      pb.set({ ps: styles.para.has(ps) ? ps : null, brk: depth === 0 && (p.data[11] & 0x04 || shape && shape.pageBefore) }); // a section break starts a new section stream
    }
    const textRec = p.kids.find((k) => k.tag === T.PARA_TEXT);
    const shapeRec = p.kids.find((k) => k.tag === T.PARA_CHAR_SHAPE);
    const ctrls = p.kids.filter((k) => k.tag === T.CTRL_HEADER);
    const runs = []; // [start, character shape id]
    if (shapeRec) for (let o = 0; o + 8 <= shapeRec.data.length; o += 8) runs.push([u32(shapeRec.data, o), u32(shapeRec.data, o + 4)]);
    if (runs.length) pb.set({ cs: styles.char.has(runs[0][1]) ? runs[0][1] : null });
    let ci = 0, run = 0;
    const shapeAt = (pos) => { while (run + 1 < runs.length && runs[run + 1][0] <= pos) run++; return runs.length && styles.char.has(runs[run][1]) ? runs[run][1] : null; };
    const sizeOf = (cs) => (cs === null ? null : charSize[cs] || null);
    const after = []; // text boxes in this paragraph: their paragraphs come after it
    if (textRec) {
      const d = textRec.data, n = d.length >> 1;
      let buf = '', bufCs = null;
      const out = () => { if (buf) { pb.text(buf, sizeOf(bufCs), bufCs); buf = ''; } };
      const put = (s, i) => { const cs = shapeAt(i); if (buf && cs !== bufCs) out(); if (!buf) bufCs = cs; buf += s; };
      for (let i = 0; i < n;) {
        const c = u16(d, 2 * i);
        if (c >= 32) { put(String.fromCharCode(c), i); i++; continue; }
        if (c === 10) { put('\n', i); i++; continue; }
        if (c === 13) { i++; continue; }
        if (c === 24) { put('-', i); i++; continue; }
        if (c === 30 || c === 31) { put(' ', i); i++; continue; }
        if (INLINE.has(c)) { if (c === 9) put('\t', i); i += 8; continue; }
        if (EXTENDED.has(c)) {
          out();
          const ctrl = ctrls[ci++];
          const cs = shapeAt(i);
          if (ctrl) await control(ctrl, pb, after, depth, sizeOf(cs), cs);
          i += 8; continue;
        }
        i++; // 0 and the reserved character controls
      }
      out();
    }
    // controls without a place in the text (a paragraph with no PARA_TEXT, as written by some programs)
    for (; ci < ctrls.length; ci++) await control(ctrls[ci], pb, after, depth, null, null);
    const blocks = pb.end();
    return after.length ? blocks.concat(after) : blocks;
  }
  async function table(ctrl, depth) {
    const at = ctrl.kids.findIndex((k) => k.tag === T.TABLE), tr = ctrl.kids[at];
    const t = { t: 'table', rows: tr && tr.data.length >= 8 ? u16(tr.data, 4) : 0, cols: tr && tr.data.length >= 8 ? u16(tr.data, 6) : 0, cells: [], caption: [] };
    // the object's common properties (table 69): attributes at 4 (bit 0: laid out like a character; bits 10-12: across
    // the line, 0 left, 1 centre, 2 right), width at 16; the table's inner cell margins (table 77) at 10 of TABLE
    if (ctrl.data.length >= 24) { const a = u32(ctrl.data, 4); t.w = u32(ctrl.data, 16); t.inline = a & 1; t.halign = ['left', 'center', 'right'][(a >>> 10) & 7] || 'left'; t.rel = ['paper', 'page', null, null][(a >>> 8) & 3]; t.dx = i32(ctrl.data, 12); } // across the line: bits 8-9 measured from (0 paper, 1 page, 2 column, 3 paragraph), offset at 12
    // the table's own border and fill (table 75: after the row sizes, 2 bytes each from offset 18)
    if (tr && tr.data.length >= 20 + 2 * t.rows) t.bf = u16(tr.data, 18 + 2 * t.rows);
    stats.tables++;
    for (const l of lists(ctrl.kids.slice(0, Math.max(0, at)))) t.caption.push(...await paras(l.paras, depth + 1)); // a caption's list comes before the TABLE record
    for (const l of lists(ctrl.kids.slice(at + 1))) {
      if (++stats.cells > LIMITS.cells) throw new HwpError('too-many', { what: 'cells', limit: LIMITS.cells });
      const d = l.head.data, has = d.length >= 16;
      const cell = { c: has ? u16(d, 8) : null, r: has ? u16(d, 10) : null, cs: has ? Math.max(1, u16(d, 12)) : 1, rs: has ? Math.max(1, u16(d, 14)) : 1, blocks: await paras(l.paras, depth + 1) };
      // cell properties (table 80) after the list header: width and height at 16 and 20, margins at 24-31, border and
      // fill at 32; vertical alignment in the list header's attributes (bits 5-6: top, centre, bottom), stored at 4
      if (d.length >= 34) { cell.w = u32(d, 16); cell.h = u32(d, 20); cell.pad = [u16(d, 24), u16(d, 26), u16(d, 28), u16(d, 30)]; cell.bf = u16(d, 32); cell.va = ['top', 'middle', 'bottom'][(u32(d, 4) >>> 5) & 3] || 'top'; }
      t.cells.push(cell);
    }
    return t;
  }
  async function control(ctrl, pb, after, depth, size, cs) {
    const id = ctrlId(ctrl);
    if (id === 'tbl ') { const t = await table(ctrl, depth); pb.block(t); after.push(...t.caption); delete t.caption; return; }
    // a section definition: its paper (table 131) for the pages of this section
    if (id === 'secd' && depth === 0) {
      const pd = ctrl.kids.find((k) => k.tag === T.PAGE_DEF);
      if (pd && pd.data.length >= 40) {
        const d = pd.data, v = (k) => u32(d, 4 * k);
        const page = paper(v(0), v(1), u32(d, 36) & 1, { left: v(2), right: v(3), top: v(4), bottom: v(5), header: v(6), footer: v(7), gutter: v(8) });
        const cur = sections[sections.length - 1];
        if (cur && !cur.page) cur.page = page; else if (page) sections.push({ from: blocks.length, page });
      }
      return;
    }
    // dutmal (덧말, table 151): main text with a small text over or under it -> "main(sub)"; overlapping characters
    // (글자 겹침, table 150): the characters drawn on top of each other -> those characters in a row
    if (id === 'tdut' && ctrl.data.length >= 6) {
      const d = ctrl.data, ml = u16(d, 4), main = utf16(d, 6, ml), sl = 6 + 2 * ml + 2 <= d.length ? u16(d, 6 + 2 * ml) : 0, sub = utf16(d, 8 + 2 * ml, sl);
      stats.dutmal++; pb.text(sub ? `${main}(${sub})` : main, size, cs); return;
    }
    if (id === 'tcps' && ctrl.data.length >= 6) { stats.overlap++; pb.text(utf16(ctrl.data, 6, u16(ctrl.data, 4)), size, cs); return; }
    if (id === 'tcmt') { stats.hidden++; return; }
    if (id === 'eqed') {
      const e = ctrl.kids.find((k) => k.tag === T.EQEDIT);
      if (e && e.data.length >= 6) { stats.equations++; pb.part({ t: 'eq', script: utf16(e.data, 6, u16(e.data, 4)).trim() }); }
      return;
    }
    if (id === 'head' || id === 'foot') { stats.headersFooters++; return; }
    if (id === 'fn  ' || id === 'en  ') {
      const blocks = []; for (const l of lists(ctrl.kids)) blocks.push(...await paras(l.paras, depth + 1));
      notes.push(blocks); stats.notes++;
      pb.part({ t: 'note', n: notes.length });
      return;
    }
    if (id === 'gso ') { // drawing objects: pictures, text boxes, OLE objects, groups of them; in their order
      // one picture alone takes the object's size (common properties, table 69: width at 16, height at 20); the
      // pictures of a group are scaled by the group's matrices, which are not read, so they get no size
      let n = 0; const count = (node) => { for (const k of node.kids) { if (k.tag === T.PICTURE) n++; else count(k); } }; count(ctrl);
      const size = n === 1 && ctrl.data.length >= 24 ? [u32(ctrl.data, 16), u32(ctrl.data, 20)] : null;
      const visit = async (node) => {
        for (const k of node.kids) {
          if (k.tag === T.PICTURE && k.data.length >= 73) pb.part(await pictureOf(u16(k.data, 71), size));
          else if (k.tag === T.OLE) { stats.objects++; pb.part({ t: 'obj' }); }
          else if (k.tag === T.LIST_HEADER) continue;
          else if (k.tag === T.PARA_HEADER) continue;
          else await visit(k);
        }
        for (const l of lists(node.kids)) after.push(...await paras(l.paras, depth + 1));
      };
      await visit(ctrl);
    }
    // section and column definitions, fields, page numbers, bookmarks and the like carry no text of their own
  }
  for (const bf of styles.border.values()) if (bf.pic) { // picture fills of cells and tables: stored items, as pictures are
    const bin = bins[bf.pic.bin - 1]; delete bf.pic.bin;
    bf.pic.ext = bin ? bin.ext : ''; bf.pic.bytes = null;
    if (!bin || bin.type !== 'embed' || !SHOWN.has(bin.ext)) continue;
    const name = `BinData/BIN${bin.id.toString(16).toUpperCase().padStart(4, '0')}.${bin.ext}`;
    const key = [...streams.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
    if (key) bf.pic.bytes = await pics.get(key, streams.get(key).size, async () => { try { return await get(key, bin.packed); } catch { return streams.get(key).get(); } }, false);
  }
  const blocks = [];
  for (const name of sectionNames) {
    const recs = records(await get(name), count);
    sections.push({ from: blocks.length, page: null });
    for (const p of tree(recs)) if (p.tag === T.PARA_HEADER) blocks.push(...await paragraph(p));
  }
  return finish({ kind: 'hwp5', version, compressed, blocks, notes, stats, sizes: b.sizes, styles, sections });
}
// CHAR_SHAPE (tables 33 and 35): face ids per language at 0, spacing at 21, relative size at 28, base size at 42,
// attributes at 46 (bit 0 italic, 1 bold, 2-3 underline: 1 under, 3 over; 15 superscript, 16 subscript, 18-20
// strikeout), text colour at 52
function charShape5(d) {
  const a = u32(d, 46), u = (a >>> 2) & 3, rel = d[28] || 100;
  return { faceIds: [u16(d, 0), u16(d, 2)], size: Math.round(i32(d, 42) * rel / 100), bold: !!(a & 2), italic: !!(a & 1), under: u === 1 ? 1 : u === 3 ? 2 : 0, strike: !!((a >>> 18) & 7), sup: !!(a & 0x8000), sub: !!(a & 0x10000), color: colorRef(u32(d, 52)), spacing: (d[21] << 24 >> 24) };
}
// PARA_SHAPE (tables 43, 44, 46): attributes 1 at 0 (bits 2-4 alignment, bit 19 a new page before), margins and
// spacing at 4-20 (stored at twice their size), line spacing kind in attributes 3 (at 46) and its value at 50 from
// version 5.0.2.5, before that in attributes 1 bits 0-1 and at 24
function paraShape5(d, ver) {
  const a = u32(d, 0), v = (o) => i32(d, o) / 2, fresh = ver >= 0x05000205 && d.length >= 54;
  const type = (fresh ? LINE5[u32(d, 46) & 31] : LINE5[a & 3]) || 'percent', raw = fresh ? u32(d, 50) : i32(d, 24);
  // a percentage as written; a length (fixed, space between lines, at least) at twice its size like the margins [CHECK: no sample file uses one]
  return { align: ALIGN5[(a >>> 2) & 7] || 'justify', left: v(4), right: v(8), indent: v(12), top: v(16), bottom: v(20), pageBefore: !!(a & 0x80000), line: { type, v: type === 'percent' ? raw : raw / 2 } };
}
// BORDER_FILL (tables 23-28): attributes (2 bytes), then for left, right, top and bottom a line kind, a width and a
// colour (6 bytes each), the diagonal (6 bytes), then the fill: kind at 32, a single colour's background at 36
function borderFill5(d) {
  const sides = [0, 1, 2, 3].map((k) => { const o = 2 + 6 * k; return { type: BORDER5[d[o]] || 'solid', mm: BORDER_MM[d[o + 1]] ?? 0.1, color: colorRef(u32(d, o + 2)) }; });
  const kind = d.length >= 36 ? u32(d, 32) : 0, fill = d.length >= 40 && kind & 1 ? colorRef(u32(d, 36)) : null;
  const out = { sides, fill, unpainted: !!(kind & 6) }; // a picture (2) or gradation (4) fill, until the page draws it
  // table 28 in order: a single colour (12 bytes), a gradation (5 x 2 bytes, a count n, n positions when n > 2, n
  // colours), then a picture: how it fills (table 31, 1 byte) and the picture information (table 32: brightness,
  // contrast, effect, then the binary item id, 2 bytes)
  if (kind & 2) {
    let o = 36 + (kind & 1 ? 12 : 0);
    if (kind & 4) { o += 10; const n = o + 2 <= d.length ? d[o] | (d[o + 1] << 8) : 0; o += 2 + (n > 2 ? 4 * n : 0) + 4 * n; }
    if (o + 6 <= d.length) out.pic = { mode: FILL5[d[o]] || 'stretch', bin: u16(d, o + 4) };
  }
  return out;
}
const SHOWN = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp']); // picture formats browsers draw
const newStats = () => ({ chars: 0, paragraphs: 0, tables: 0, cells: 0, pictures: 0, picturesShown: 0, picturesOver: 0, equations: 0, objects: 0, notes: 0, headersFooters: 0, hidden: 0, dutmal: 0, overlap: 0, tracked: 0, overlaps: 0, reduced: 0, unknown: {} });
// Pictures are read once per stored item (200 references to one 40 MB picture are one 40 MB picture) and up to
// LIMITS.pictures in all; the rest are counted (picturesOver) and get a box.
// count: false for a picture used as a fill (a cell's or table's background), which is not one of the document's
// pictures in stats; it shares the same total.
function pictureStore(stats) {
  const got = new Map(); let total = 0;
  return {
    async get(key, size, read, count = true) {
      const c = count ? stats : { picturesShown: 0, picturesOver: 0 };
      if (got.has(key)) { const v = got.get(key); if (v) c.picturesShown++; else if (v === false) c.picturesOver++; return v || null; }
      if (total + size > LIMITS.pictures) { got.set(key, false); c.picturesOver++; return null; }
      let v = null; try { v = await read(); } catch { v = null; }
      if (v && total + v.length > LIMITS.pictures) { got.set(key, false); c.picturesOver++; return null; }
      got.set(key, v); if (v) { total += v.length; c.picturesShown++; }
      return v;
    },
  };
}
// how a picture fill covers its box: stretched to it, repeated (tiled), or once at a place; table 31 (HWP 5) and the
// mode names of HWPX hc:imgBrush
const FILL5 = ['tile', 'tile', 'tile', 'tile', 'tile', 'stretch', 'center', 'top', 'bottom', 'left', 'left top', 'left bottom', 'right', 'right top', 'right bottom'];
const FILLX = { TILE: 'tile', TILE_HORZ_TOP: 'tile', TILE_HORZ_BOTTOM: 'tile', TILE_VERT_LEFT: 'tile', TILE_VERT_RIGHT: 'tile', TOTAL: 'stretch', CENTER: 'center', CENTER_TOP: 'top', CENTER_BOTTOM: 'bottom', LEFT_CENTER: 'left', LEFT_TOP: 'left top', LEFT_BOTTOM: 'left bottom', RIGHT_CENTER: 'right', RIGHT_TOP: 'right top', RIGHT_BOTTOM: 'right bottom' };

// ---------- HWPX (OWPML: ZIP + XML) ----------
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const codePoint = (n) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd'); // &#x110000; is no character
const REF = /&(#x[0-9a-f]{1,8}|#\d{1,10}|[a-z]+);/gi;
// s.replace(re, fn) for a global re, with the pieces joined every 8,192: replace with a function kept every piece until
// the end (about 180 bytes for each reference: hundreds of MiB for a text of millions of them, 2026-12-09)
function replaceJoined(s, re, fn) {
  const out = [], part = [];
  let last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(s))) {
    part.push(s.slice(last, m.index), fn(m[0], m[1]));
    last = re.lastIndex;
    if (part.length >= 8192) { out.push(part.join('')); part.length = 0; }
  }
  part.push(s.slice(last));
  out.push(part.join(''));
  return out.length === 1 ? out[0] : out.join('');
}
export const unescape = (s) => (s.indexOf('&') < 0 ? s : replaceJoined(s, REF, (m, e) => (e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m)));
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;
// name="value" pairs of a tag, read left to right without going back (a regular expression here took 8 s on a
// 100 KB attribute name and grew with its square, review 2026-11-30)
function attrsOf(body, i) {
  const a = {}, n = body.length;
  while (i < n) {
    while (i < n && isSpace(body.charCodeAt(i))) i++;
    let j = i;
    while (j < n && body[j] !== '=' && body[j] !== '/' && !isSpace(body.charCodeAt(j))) j++;
    if (j === i) { i++; continue; }
    const name = body.slice(i, j);
    i = j; while (i < n && isSpace(body.charCodeAt(i))) i++;
    if (body[i] !== '=') continue;
    i++; while (i < n && isSpace(body.charCodeAt(i))) i++;
    const q = body[i];
    if (q !== '"' && q !== "'") continue;
    const e = body.indexOf(q, i + 1);
    if (e < 0) break;
    a[local(name)] = unescape(body.slice(i + 1, e));
    i = e + 1;
  }
  return a;
}
// A small XML reader for the parts of an HWPX file: start and end tags with attributes, text, CDATA; comments,
// declarations and processing instructions are skipped. Calls on(kind, localName, attrs|text).
async function xmlWalk(s, on, pace) {
  const n = s.length;
  let i = 0, k = 0, depth = 0;
  while (i < n) {
    if ((++k & 1023) === 0) await pace();
    const lt = s.indexOf('<', i);
    if (lt < 0) { on('text', null, unescape(s.slice(i))); break; }
    if (lt > i) on('text', null, unescape(s.slice(i, lt)));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); on('text', null, s.slice(lt + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue; }
    if (s[lt + 1] === '?' || s[lt + 1] === '!') { const e = s.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    // the end of the tag, skipping > inside quoted attribute values
    let e = lt + 1, q = null;
    for (; e < n; e++) { const ch = s[e]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
    if (e - lt > LIMITS.tag) throw new HwpError('damaged', { why: `an XML tag over ${LIMITS.tag / 1048576} MiB` });
    const body = s.slice(lt + 1, e);
    i = e + 1;
    if (body[0] === '/') { depth = Math.max(0, depth - 1); on('end', local(body.slice(1).trim())); continue; }
    const self = body.endsWith('/');
    const m = /^[^\s/>]+/.exec(body); if (!m) continue;
    const name = local(m[0]);
    if (!self && ++depth > LIMITS.xmlDepth) throw new HwpError('too-deep', { limit: LIMITS.xmlDepth, xml: true }); // (said with its own limit, not that of tables in tables)
    on('start', name, attrsOf(body, m[0].length));
    if (self) on('end', name);
  }
}
const local = (q) => q.slice(q.indexOf(':') + 1);

// A ZIP opened for reading entries by name (names are UTF-8 with bit 11, else read as CP949)
async function zipOf(bytes) {
  let z;
  try { z = await readZip(bytesSource(bytes)); } catch (e) { if (e instanceof ZipError) throw new HwpError(e.code === 'cut' ? 'cut' : 'damaged', { why: e.code }); throw e; }
  const byName = new Map();
  for (const e of z.entries) {
    const name = e.flags & 0x800 ? decodeAs(e.raw, 'utf-8') : decodeAs(e.raw, 'utf-8') ?? decodeAs(e.raw, 'euc-kr') ?? decodeAs(e.raw, 'cp437');
    e.name = name || '?';
    byName.set(e.name, e);
  }
  const read = async (e, limit = LIMITS.part) => {
    if (e.flags & 1) throw new HwpError('password');
    if (e.usize > limit) throw new HwpError('too-big');
    const data = bytes.subarray(e.dataStart, e.dataStart + e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return inflateRaw(data, limit);
    throw new HwpError('damaged', { why: 'ZIP method ' + e.method });
  };
  return { entries: z.entries, byName, read };
}
const isHwpx = (z) => z.byName.has('Contents/section0.xml') || z.byName.has('Contents/header.xml');
// an HWPX file saved with a password lists encryption data for its parts in META-INF/manifest.xml
async function encrypted(z) { const m = z.byName.get('META-INF/manifest.xml'); if (m && /encryption-data/i.test(new TextDecoder().decode(await z.read(m, 16 << 20)))) throw new HwpError('password'); }
// The documents inside a ZIP that is not itself an HWPX file (a download of several forms)
export async function listZip(bytes) {
  const z = await zipOf(bytes);
  if (isHwpx(z)) { await encrypted(z); return { hwpx: true, docs: [] }; }
  return { hwpx: false, docs: z.entries.filter((e) => /\.(hwpx?)$/i.test(e.name) && !/(^|\/)__MACOSX\//.test(e.name) && !/(^|\/)\._/.test(e.name)).map((e) => ({ name: e.name, size: e.usize, entry: e })), read: z.read };
}

// Contents/header.xml: fonts per language (hh:fontface, hh:font), borders and fills (hh:borderFill), character shapes
// (hh:charPr) and paragraph shapes (hh:paraPr). Element and attribute names as in public HWPX files.
async function headerX(xml, charSize, pace) {
  const styles = { char: new Map(), para: new Map(), border: new Map() }, fonts = {};
  let lang = null, cur = null, kind = null, mode = 'bare';
  const SIDES = { leftBorder: 0, rightBorder: 1, topBorder: 2, bottomBorder: 3 };
  await xmlWalk(xml, (k, name, a) => {
    if (k === 'text') return;
    if (k === 'end') {
      if (name === 'fontface') lang = null;
      else if (name === kind) {
        const id = +cur.id;
        if (okId(id)) {
          if (kind === 'charPr') { const f = (l) => (fonts[l] || {})[cur.fontRef[l]]; cur.fonts = [...new Set([f('LATIN'), f('HANGUL')].filter(Boolean))]; cur.serif = SERIF.test(f('HANGUL') || ''); delete cur.fontRef; delete cur.id; styles.char.set(id, cur); }
          else if (kind === 'paraPr') { const m = cur.m.case || cur.m.default || cur.m.bare || {}, half = !cur.m.case; delete cur.m; delete cur.id; for (const s of ['left', 'right', 'indent', 'top', 'bottom']) cur[s] = (num(m[s]) || 0) / (half ? 2 : 1); const l = m.line || {}; const type = LINEX[l.type] || 'percent'; cur.line = { type, v: type === 'percent' ? num(l.value) || 100 : (num(l.value) || 0) / (half ? 2 : 1) }; styles.para.set(id, cur); }
          else { delete cur.id; styles.border.set(id, cur); }
        }
        cur = kind = null;
      } else if (name === 'case' || name === 'default') mode = 'bare';
      return;
    }
    if (name === 'fontface') { lang = a.lang || null; return; }
    if (name === 'font' && lang && !cur) { (fonts[lang] ||= {})[a.id] = String(a.face || '').slice(0, 128); return; }
    if (name === 'charPr' && !cur) {
      cur = { id: a.id, size: num(a.height), bold: false, italic: false, under: 0, strike: false, sup: false, sub: false, color: hexColor(a.textColor), fontRef: {}, spacing: 0 }; kind = name;
      if (a.id != null) charSize.set(a.id, +a.height || null);
      return;
    }
    if (name === 'paraPr' && !cur) { cur = { id: a.id, align: 'justify', pageBefore: false, m: {} }; kind = name; mode = 'bare'; return; }
    if (name === 'borderFill' && !cur) { cur = { id: a.id, sides: [0, 1, 2, 3].map(() => ({ type: 'none', mm: 0.1, color: null })), fill: null, unpainted: false }; kind = name; return; }
    if (!cur) return;
    if (kind === 'charPr') {
      if (name === 'fontRef') { cur.fontRef = { HANGUL: a.hangul, LATIN: a.latin }; }
      else if (name === 'relSz' && num(a.hangul) && cur.size) cur.size = Math.round(cur.size * num(a.hangul) / 100);
      else if (name === 'spacing') cur.spacing = num(a.hangul) || 0;
      else if (name === 'bold') cur.bold = true;
      else if (name === 'italic') cur.italic = true;
      else if (name === 'underline') cur.under = a.type === 'BOTTOM' ? 1 : a.type === 'TOP' ? 2 : 0;
      else if (name === 'strikeout') cur.strike = !!a.shape && a.shape !== 'NONE';
      else if (name === 'supscript') cur.sup = true;
      else if (name === 'subscript') cur.sub = true;
    } else if (kind === 'paraPr') {
      if (name === 'align') cur.align = ALIGNX[a.horizontal] || 'justify';
      else if (name === 'breakSetting') cur.pageBefore = a.pageBreakBefore === '1';
      else if (name === 'case') mode = /HwpUnitChar/.test(a['required-namespace'] || '') ? 'case' : 'other';
      else if (name === 'default') mode = 'default';
      else if (mode !== 'other') {
        const m = (cur.m[mode] ||= {});
        const key = { intent: 'indent', left: 'left', right: 'right', prev: 'top', next: 'bottom' }[name];
        if (key) m[key] = a.value; else if (name === 'lineSpacing') m.line = a;
      }
    } else if (kind === 'borderFill') {
      if (name in SIDES) cur.sides[SIDES[name]] = { type: BORDERX[a.type] || (a.type ? 'solid' : 'none'), mm: num(a.width) ?? 0.1, color: hexColor(a.color) };
      else if (name === 'winBrush') cur.fill = hexColor(a.faceColor);
      else if (name === 'imgBrush' || name === 'gradation') { cur.unpainted = true; if (name === 'imgBrush') cur.pic = { mode: FILLX[a.mode] || 'stretch', ref: null }; } // a picture or gradation fill, until the page draws it
      else if (name === 'img' && cur.pic && !cur.pic.ref) cur.pic.ref = a.binaryItemIDRef || null;
    }
  }, pace);
  return styles;
}

// what /\bmajor="(\d+)"[^>]*\bminor="(\d+)"/ finds in version.xml ([major, minor], or null), by index: the pattern looked
// from each major="1" to the next > (time in the square of a tag of many). From the first major="digits" (not after a
// letter, digit or _), the last minor="digits" before the next >; when there is none, none for any major="…" before that >.
// The minor="s are found going forward with one position that only moves on (each looked at once): a search back from
// each > went to the start of the text when there was none (time in the square of major="1"> many times, 2026-12-09)
export function versionOf(s) {
  const word = (k) => k >= 0 && /\w/.test(s[k]);
  const digitsTo = (k) => { let j = k; while (j < s.length && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++; return j > k && s[j] === '"' ? j : -1; };
  let mk = -2;                                            // the first minor=" at or after the last place asked (-1: none left)
  const minorFrom = (x) => { if (mk === -1 || mk >= x) return mk; mk = s.indexOf('minor="', x); return mk; };
  let pos = 0;
  for (;;) {
    const p = s.indexOf('major="', pos);
    if (p < 0) return null;
    const e = word(p - 1) ? -1 : digitsTo(p + 7);
    if (e < 0) { pos = p + 1; continue; }
    let g = s.indexOf('>', e + 1);
    if (g < 0) g = s.length;
    let found = null;
    for (let k = minorFrom(e + 1); k >= 0 && k + 7 <= g; k = minorFrom(k + 1)) {
      const f = word(k - 1) ? -1 : digitsTo(k + 7);
      if (f >= 0) found = [k, f];
    }
    if (found) return [s.slice(p + 7, e), s.slice(found[0] + 7, found[1])];
    if (g >= s.length) return null;
    pos = g + 1;
  }
}
export async function readHwpx(bytes) {
  const z = await zipOf(bytes);
  if (!isHwpx(z)) throw new HwpError('not-hwpx');
  const pace = pacer();
  const text = async (name) => { const e = z.byName.get(name); return e ? new TextDecoder('utf-8').decode(await z.read(e)) : null; };
  await encrypted(z);
  const version = versionOf((await text('version.xml')) || '')?.join('.') || '';
  const charSize = new Map();
  const header = await text('Contents/header.xml');
  const styles = header ? await headerX(header, charSize, pace) : { char: new Map(), para: new Map(), border: new Map() };
  const binHref = new Map();
  const hpf = await text('Contents/content.hpf');
  if (hpf) await xmlWalk(hpf, (kind, name, a) => { if (kind === 'start' && name === 'item' && a.id && a.href) binHref.set(a.id, a.href); }, pace);
  const stats = newStats();
  const b = builder(stats), notes = [];
  // elements inside hp:t that this reader knows; any other is counted in stats.unknown (for our tests, not shown)
  const IN_T = new Set(['tab', 'lineBreak', 'nbSpace', 'fwSpace', 'hyphen', 'hypen', 'titleMark', 'markpenBegin', 'markpenEnd', 'insertBegin', 'insertEnd', 'deleteBegin', 'deleteEnd', 'dutmal', 'mainText', 'subText', 'equation', 'script', 'pic', 'img', 'ctrl', 'tbl']);
  const sections = [...z.byName.keys()].map((n) => /^Contents\/section(\d+)\.xml$/.exec(n)).filter(Boolean).sort((x, y) => x[1] - y[1]).map((m) => m[0]);
  const blocks = [], secs = [];
  const picRefs = []; // pictures are read after the XML (reading is async; the walk is not)
  const VA = { TOP: 'top', CENTER: 'middle', BOTTOM: 'bottom' }, HA = { LEFT: 'left', CENTER: 'center', RIGHT: 'right' };
  const styleId = (v, map) => { const n = +v; return okId(n) && map.has(n) ? n : null; };
  for (const sec of sections) {
    const xml = await text(sec);
    const section = { from: blocks.length, page: null }; secs.push(section);
    let pagePr = null, pic = null, cs = null;
    // stack of open containers: the document, table cells, text boxes, notes; each has a stack of open paragraphs
    const root = { blocks, paras: [], after: [] };
    const conts = [root];
    let tbls = []; // open tables
    let size = null, inT = 0, inScript = 0, skip = 0, script = '', dut = null;
    const cont = () => conts[conts.length - 1];
    const para = () => cont().paras[cont().paras.length - 1];
    await xmlWalk(xml, (kind, name, a) => {
      if (skip) { if (kind === 'start' && name === skip.name) skip.depth++; else if (kind === 'end' && name === skip.name && !--skip.depth) skip = 0; return; }
      if (kind === 'text') {
        if (dut) { if (dut.in) dut[dut.in] += a; }
        else if (inScript) script += a;
        else if (inT && para()) para().pb.text(a, size, cs);
        return;
      }
      if (kind === 'start') {
        if (inT && !IN_T.has(name)) stats.unknown[name] = (stats.unknown[name] || 0) + 1;
        switch (name) {
          case 'p':
            if (++stats.paragraphs > LIMITS.paragraphs) throw new HwpError('too-many', { what: 'paragraphs', limit: LIMITS.paragraphs });
            { const pb = b.para(), ps = styleId(a.paraPrIDRef, styles.para), top = cont() === root;
              pb.set({ ps, brk: top && (a.pageBreak === '1' || (ps !== null && styles.para.get(ps).pageBefore)) });
              cont().paras.push({ pb, after: [] }); }
            break;
          case 'run': size = charSize.get(a.charPrIDRef) ?? null; cs = styleId(a.charPrIDRef, styles.char); if (para()) para().pb.set({ cs }); break;
          case 't': inT++; break;
          case 'tab': if (inT && para()) para().pb.text('\t', size, cs); break;
          case 'lineBreak': if (inT && para()) para().pb.text('\n', size, cs); break;
          case 'nbSpace': case 'fwSpace': if (inT && para()) para().pb.text(' ', size, cs); break;
          case 'hyphen': case 'hypen': if (inT && para()) para().pb.text('-', size, cs); break; // "hypen" is how Hangul writes it
          // the paper of the section (in hp:secPr of its first paragraph): landscape="NARROWLY" is a page turned on its
          // side, as the preview pictures Hangul stores in the files show
          case 'pagePr': if (cont() === root) pagePr = { landscape: a.landscape === 'NARROWLY', w: a.width, h: a.height, m: {} }; break;
          case 'margin': if (pagePr) pagePr.m = a; break;
          case 'tbl':
            stats.tables++;
            if (tbls.length >= LIMITS.depth || conts.length > 2 * LIMITS.depth) throw new HwpError('too-deep', { limit: LIMITS.depth });
            tbls.push({ t: 'table', rows: +a.rowCnt || 0, cols: +a.colCnt || 0, cells: [], depth: conts.length, bf: num(a.borderFillIDRef), repeat: a.repeatHeader === '1' }); break; // repeatHeader: its title rows (cells with header="1") again on each page
          case 'sz': case 'pos': { // a table's own size and place (before its first cell); a picture's size
            if (pic) { if (name === 'sz') pic.sz = a; break; }
            const t = tbls[tbls.length - 1];
            if (t && conts.length === t.depth) { if (name === 'sz') t.w = num(a.width); else { t.inline = a.treatAsChar === '1' ? 1 : 0; t.halign = HA[a.horzAlign] || 'left'; t.rel = { PAPER: 'paper', PAGE: 'page' }[a.horzRelTo] || null; t.dx = num(a.horzOffset) || 0; } }
            break;
          }
          case 'orgSz': case 'curSz': if (pic) pic[name] = a; break;
          case 'tc': { if (++stats.cells > LIMITS.cells) throw new HwpError('too-many', { what: 'cells', limit: LIMITS.cells }); const cell = { r: null, c: null, rs: 1, cs: 1, blocks: [], bf: num(a.borderFillIDRef), head: a.header === '1' }; tbls[tbls.length - 1]?.cells.push(cell); conts.push({ blocks: cell.blocks, paras: [], cell }); break; }
          case 'subList': { const c = cont().cell; if (c && !c.va) c.va = VA[a.vertAlign] || 'top'; break; }
          case 'cellSz': { const c = cont().cell; if (c) { c.w = num(a.width); c.h = num(a.height); } break; }
          case 'cellMargin': { const c = cont().cell; if (c) c.pad = [num(a.left), num(a.right), num(a.top), num(a.bottom)]; break; }
          case 'cellAddr': { const c = cont().cell; if (c) { c.r = +a.rowAddr; c.c = +a.colAddr; } break; }
          case 'cellSpan': { const c = cont().cell; if (c) { c.rs = Math.max(1, +a.rowSpan || 1); c.cs = Math.max(1, +a.colSpan || 1); } break; }
          case 'drawText': case 'caption': case 'footNote': case 'endNote':
            if (conts.length > 2 * LIMITS.depth) throw new HwpError('too-deep', { limit: LIMITS.depth });
            conts.push({ blocks: [], paras: [], box: name === 'drawText' || name === 'caption', note: name === 'footNote' || name === 'endNote' }); break;
          case 'header': case 'footer': stats.headersFooters++; skip = { name, depth: 1 }; break;
          case 'hiddenComment': stats.hidden++; skip = { name, depth: 1 }; break;
          case 'masterPage': skip = { name, depth: 1 }; break;
          case 'case': skip = { name, depth: 1 }; break; // compatibility branches of hp:switch: keep hp:default only
          case 'dutmal': dut = { main: '', sub: '', in: null }; break; // 덧말: "main(sub)"
          case 'mainText': if (dut) dut.in = 'main'; break;
          case 'subText': if (dut) dut.in = 'sub'; break;
          case 'insertBegin': case 'deleteBegin': stats.tracked++; break;
          case 'pic': stats.pictures++; pic = { part: null }; break;
          case 'img': if (para() && a.binaryItemIDRef) { const part = { t: 'pic', ref: a.binaryItemIDRef, ext: '', bytes: null }; picRefs.push(part); para().pb.part(part); if (pic && !pic.part) pic.part = part; } break;
          case 'ole': case 'chart': stats.objects++; if (para()) para().pb.part({ t: 'obj' }); break;
          case 'equation': break;
          case 'script': inScript++; script = ''; break;
        }
        return;
      }
      // end tags
      switch (name) {
        case 't': inT = Math.max(0, inT - 1); break;
        case 'mainText': case 'subText': if (dut) dut.in = null; break;
        case 'dutmal': if (dut) { stats.dutmal++; if (para()) para().pb.text(dut.sub ? `${dut.main}(${dut.sub})` : dut.main, size, cs); dut = null; } break;
        case 'pagePr': if (pagePr) { const pg = paper(pagePr.w, pagePr.h, pagePr.landscape, pagePr.m); if (!section.page) section.page = pg; else if (pg) secs.push({ from: blocks.length, page: pg }); pagePr = null; } break;
        case 'pic': if (pic) { // the size shown: hp:sz, else the current size, else the size the picture was put in with
          const s = [pic.sz, pic.curSz, pic.orgSz].find((x) => x && num(x.width) > 0 && num(x.height) > 0);
          if (s && pic.part) { pic.part.w = num(s.width); pic.part.h = num(s.height); }
          pic = null;
        } break;
        case 'script': inScript = Math.max(0, inScript - 1); if (para()) { stats.equations++; para().pb.part({ t: 'eq', script: script.trim() }); } script = ''; break;
        case 'p': {
          const c = cont(), p = c.paras.pop();
          if (!p) break;
          const out = p.pb.end().concat(p.after);
          // a paragraph inside another one (a cell or box inside a paragraph): its blocks go to its own container
          c.blocks.push(...out);
          break;
        }
        case 'tc': if (cont().cell) conts.pop(); break;
        case 'tbl': {
          const t = tbls.pop(); if (!t) break;
          // cells a damaged file left open end with their table (else the table could end up inside its own cell)
          while (conts.length > t.depth) { const c = conts.pop(); while (c.paras.length) c.blocks.push(...c.paras.pop().pb.end()); }
          delete t.depth;
          if (para()) para().pb.block(t); else cont().blocks.push(t);
          break;
        }
        case 'drawText': case 'caption': { const c = cont(); if (!c.box) break; conts.pop(); if (para()) para().after.push(...c.blocks); else cont().blocks.push(...c.blocks); break; }
        case 'footNote': case 'endNote': { const c = cont(); if (!c.note) break; conts.pop(); notes.push(c.blocks); stats.notes++; if (para()) para().pb.part({ t: 'note', n: notes.length }); break; }
      }
    }, pace);
    // paragraphs left open by a cut-off file
    while (conts.length) { const c = conts.pop(); while (c.paras.length) c.blocks.push(...c.paras.pop().pb.end()); if (c !== root) blocks.push(...c.blocks); }
  }
  const pics = pictureStore(stats);
  for (const part of picRefs) {
    const href = binHref.get(part.ref) || [...z.byName.keys()].find((n) => n.startsWith('BinData/') && n.slice(8).replace(/\.[^.]+$/, '') === part.ref);
    part.ext = href ? (href.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase() : '';
    const e = href && z.byName.get(href);
    if (e && SHOWN.has(part.ext)) part.bytes = await pics.get(href, e.usize, () => z.read(e, LIMITS.part));
    delete part.ref;
  }
  for (const bf of styles.border.values()) if (bf.pic) { // picture fills of cells and tables
    const href = bf.pic.ref && (binHref.get(bf.pic.ref) || [...z.byName.keys()].find((n) => n.startsWith('BinData/') && n.slice(8).replace(/\.[^.]+$/, '') === bf.pic.ref));
    bf.pic.ext = href ? (href.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase() : '';
    const e = href && z.byName.get(href);
    bf.pic.bytes = e && SHOWN.has(bf.pic.ext) ? await pics.get(href, e.usize, () => z.read(e, LIMITS.part), false) : null;
    delete bf.pic.ref;
  }
  return finish({ kind: 'hwpx', version, compressed: true, blocks, notes, stats, sizes: b.sizes, styles, sections: secs });
}

// ---------- the model, shared ----------
// body size = the size with the most characters; a paragraph clearly larger is marked as a heading level (1 or 2)
function finish(doc) {
  let body = null, most = -1;
  for (const [s, n] of doc.sizes) if (n > most) { body = s; most = n; }
  const mark = (blocks) => { for (const x of blocks) { if (x.t === 'p') x.level = body && x.size ? (x.size >= body * 1.6 ? 1 : x.size >= body * 1.25 ? 2 : 0) : 0; else if (x.t === 'table') for (const c of x.cells) mark(c.blocks); } };
  mark(doc.blocks); for (const n of doc.notes) mark(n);
  doc.bodySize = body; delete doc.sizes;
  doc.styles ||= { char: new Map(), para: new Map(), border: new Map() };
  // sections: where each starts in doc.blocks and its paper (null: the file said none, the page uses PAPER)
  const secs = [];
  for (const s of doc.sections || []) {
    if (s.from >= doc.blocks.length && secs.length) continue; // a section with no blocks of its own
    const last = secs[secs.length - 1];
    if (last && last.from === s.from) secs[secs.length - 1] = { from: s.from, page: s.page || last.page }; else secs.push(s);
  }
  if (!secs.length || secs[0].from > 0) secs.unshift({ from: 0, page: null });
  doc.sections = secs;
  doc.tables = []; const collect = (blocks) => { for (const x of blocks) if (x.t === 'table') { doc.tables.push(x); for (const c of x.cells) collect(c.blocks); } };
  collect(doc.blocks); for (const n of doc.notes) collect(n);
  const budget = { left: LIMITS.gridAll };
  doc.tables.forEach((t, i) => { t.n = i + 1; const l = place(t, budget); doc.stats.overlaps += l.overlaps; if (l.mode !== 'spans') doc.stats.reduced++; });
  return doc;
}

// Opens a file's bytes: an HWP 5 file, an HWPX file, or (one level deep) an HWP/HWPX file chosen inside a ZIP.
export async function openBytes(bytes) {
  if (!bytes.length) throw new HwpError('empty');
  if (bytes.length > LIMITS.file) throw new HwpError('too-big');
  const kind = detect(bytes.subarray(0, 32));
  if (kind === 'cfb') return readHwp5(bytes);
  if (kind === 'zip') return readHwpx(bytes);
  throw new HwpError(kind === 'hwp3' ? 'hwp3' : kind === 'xml' ? 'hwpml' : 'not-hwp');
}

// ---------- text, tables, CSV ----------
export const partText = (x) => (typeof x === 'string' ? x : x.t === 'eq' ? x.script : x.t === 'note' ? `[${x.n}]` : '');
export const paraText = (p) => p.parts.map(partText).join('');
const blocksText = (blocks) => blocks.filter((x) => !x.empty).map((x) => (x.t === 'p' ? paraText(x) : tableText(x))).join('\n'); // an empty paragraph is a line on the page, not in the text
const tableText = (t) => grid(t).map((row) => row.map(cellLine).join('\t')).join('\n');
// a cell on one line: each run of white space that holds a line end becomes one space (what c.replace(/\s*\n\s*/g, ' ')
// gives; that pattern looked from each place of a run of spaces without a line end to its end: time in the square of it)
export function cellLine(c) {
  if (c.indexOf('\n') < 0) return c;
  const parts = [], re = /\s+/g;
  let m, last = 0;
  while ((m = re.exec(c))) if (m[0].indexOf('\n') >= 0) { parts.push(c.slice(last, m.index), ' '); last = re.lastIndex; }
  parts.push(c.slice(last));
  return parts.join('');
}
// Where each cell goes (computed once per table, in finish, within LIMITS.gridAll for the whole document):
// - the grid is as large as the cells' own addresses and spans reach, spans cut at the row and column counts the
//   table declares; a declared size alone makes no grid (a 2 KB file declared 99,999 x 99,999 for one cell);
// - a span that runs into a position already taken stops before it; a cell whose own position is taken (two cells
//   at one address, or inside another's span) keeps its text, added to the cell that holds that position (overlaps);
// - a cell without a usable address goes to the next free position;
// - if the spans would make the grid larger than LIMITS.grid, spans are dropped ('nospans'); if even the addresses
//   do, the cells are listed one per row in their order ('flat').
// Returns { rows, cols, at: [{ cell, r, c, rs, cs, more: [cells] }], mode, overlaps }.
const MAXD = 65536;
const okInt = (v) => Number.isInteger(v) && v >= 0 && v < MAXD;
export function place(t, budget) {
  if (t.layout) return t.layout;
  const left = budget ? Math.min(LIMITS.grid, budget.left) : LIMITS.grid;
  const addr = (c) => okInt(c.r) && okInt(c.c);
  let R = 1, C = 1, Rs = 1, Cs = 1, loose = 0;
  for (const c of t.cells) if (addr(c)) { R = Math.max(R, c.r + 1); C = Math.max(C, c.c + 1); } else loose++;
  const capR = Math.max(R, okInt(t.rows) ? t.rows : 0), capC = Math.max(C, okInt(t.cols) ? t.cols : 0);
  for (const c of t.cells) if (addr(c)) { Rs = Math.max(Rs, Math.min(capR, c.r + (okInt(c.rs) ? Math.max(1, c.rs) : 1))); Cs = Math.max(Cs, Math.min(capC, c.c + (okInt(c.cs) ? Math.max(1, c.cs) : 1))); }
  // room for the cells without an address: at worst a row for every `cols` of them after the addressed ones
  const extra = (n) => Math.ceil(loose / n);
  let mode, rows, cols, base;
  if ((Rs + extra(Cs)) * Cs <= left) { mode = 'spans'; rows = Rs + extra(Cs); cols = Cs; base = Rs; } else if ((R + extra(C)) * C <= left) { mode = 'nospans'; rows = R + extra(C); cols = C; base = R; } else { mode = 'flat'; rows = Math.max(1, t.cells.length); cols = 1; base = 1; }
  const owner = new Int32Array(rows * cols).fill(-1);
  const at = [];
  let free = 0, overlaps = 0;
  for (const cell of t.cells) {
    let r, c;
    if (mode !== 'flat' && addr(cell) && cell.r < rows && cell.c < cols) { r = cell.r; c = cell.c; } else {
      while (free < rows * cols && owner[free] >= 0) free++;
      r = Math.floor(free / cols); c = free % cols; // free < rows * cols: rows were reserved for these cells above
    }
    const o = owner[r * cols + c];
    if (o >= 0) { at[o].more.push(cell); overlaps++; continue; }
    let cs = mode === 'spans' && okInt(cell.cs) ? Math.max(1, Math.min(cell.cs, cols - c)) : 1;
    for (let x = c + 1; x < c + cs; x++) if (owner[r * cols + x] >= 0) { cs = x - c; break; }
    let rs = mode === 'spans' && okInt(cell.rs) ? Math.max(1, Math.min(cell.rs, rows - r)) : 1;
    for (let y = r + 1; y < r + rs; y++) { let taken = false; for (let x = c; x < c + cs; x++) if (owner[y * cols + x] >= 0) { taken = true; break; } if (taken) { rs = y - r; break; } }
    for (let y = r; y < r + rs; y++) owner.fill(at.length, y * cols + c, y * cols + c + cs);
    at.push({ cell, r, c, rs, cs, more: [] });
  }
  let used = base; for (const a of at) used = Math.max(used, a.r + a.rs); // the reserved rows nobody needed are not part of the table
  rows = Math.min(rows, used);
  if (budget) budget.left -= rows * cols;
  return (t.layout = { rows, cols, at, mode, overlaps });
}
// The table as rows x columns of strings: a cell spanning several is written in its first (top left) position and
// the positions it covers are empty, as a spreadsheet shows merged cells.
export function grid(t) {
  const { rows, cols, at } = place(t);
  const g = Array.from({ length: rows }, () => new Array(cols).fill(''));
  for (const { cell, r, c, more } of at) g[r][c] = [cell, ...more].map((x) => blocksText(x.blocks)).join('\n');
  return g;
}
// CSV for spreadsheets: UTF-8 with a byte order mark (so Excel reads Korean text as UTF-8), CRLF line ends, fields
// quoted when needed (RFC 4180). A cell starting with = + - @, a tab or a carriage return could be read as a formula by a spreadsheet,
// so it gets a leading apostrophe; the count of such cells is returned. A plain number (-1,234 or +0.5) and a lone "-" or "+"
// are left as they are, by the same rule as csv-excel.js formulaLike: tables in documents are full of them.
export function toCsv(g) {
  let guarded = 0;
  const cell = (v) => { let s = String(v); if (/^[\t\r]/.test(s) || (/^[=+\-@]/.test(s) && !/^(?:[-+]|[-+]?(?:\d+(?:,\d+)*(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)$/.test(s))) { s = "'" + s; guarded++; } return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const body = g.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
  return { text: '﻿' + body, guarded };
}
export function toText(doc) {
  let s = blocksText(doc.blocks).replace(/\n{3,}/g, '\n\n');
  if (doc.notes.length) s += '\n\n' + doc.notes.map((n, i) => `[${i + 1}] ${blocksText(n)}`).join('\n');
  return s.replace(/^\n+/, '') + '\n';
}
