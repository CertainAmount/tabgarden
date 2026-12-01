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
const T = { BIN_DATA: 18, CHAR_SHAPE: 21, PARA_HEADER: 66, PARA_TEXT: 67, PARA_CHAR_SHAPE: 68, CTRL_HEADER: 71, LIST_HEADER: 72, TABLE: 77, SHAPE_COMPONENT: 76, OLE: 84, PICTURE: 85, EQEDIT: 88 };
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

// One builder for both formats: paragraphs gather parts (text with a size, inline pictures, equations, note marks);
// a table, or the paragraphs of a text box, ends the text before it and comes as its own block.
function builder(stats) {
  const sizes = new Map(); // size in 1/100 pt -> characters, to find the body size
  return {
    sizes,
    para() {
      const parts = [], blocks = [], len = new Map();
      let text = '';
      const flush = () => {
        if (text) { parts.push(text); text = ''; }
        if (!parts.length) return;
        let best = null, bestN = -1; for (const [s, n] of len) if (n > bestN) { best = s; bestN = n; }
        const plain = parts.filter((x) => typeof x === 'string').join('');
        if (plain.trim() || parts.some((x) => typeof x !== 'string')) blocks.push({ t: 'p', parts: parts.splice(0), size: best });
        else parts.length = 0;
        len.clear();
      };
      return {
        text(s, size) {
          if (!s) return;
          text += s;
          const v = s.replace(/\s/g, ''), n = v.length - (v.match(/[\ud800-\udbff][\udc00-\udfff]/g) || []).length; // characters, not UTF-16 units
          if (n && size) { len.set(size, (len.get(size) || 0) + n); sizes.set(size, (sizes.get(size) || 0) + n); }
          stats.chars += n;
        },
        part(x) { if (text) { parts.push(text); text = ''; } parts.push(x); },
        block(b) { flush(); blocks.push(b); },
        end() { flush(); return blocks; },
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
  // DocInfo: character sizes and the list of binary items (pictures)
  const charSize = [], bins = [], count = { n: 0 };
  const di = await get('DocInfo');
  if (di) for (const r of records(di, count)) {
    if (r.tag === T.CHAR_SHAPE && r.data.length >= 46) charSize.push(i32(r.data, 42));
    else if (r.tag === T.BIN_DATA && r.data.length >= 2) {
      const a = u16(r.data, 0), type = a & 15;
      let o = 2;
      if (type === 0) { o += 2 + 2 * u16(r.data, o); o += 2 + 2 * u16(r.data, o); bins.push({ type: 'link' }); continue; }
      const id = u16(r.data, o); o += 2;
      const ext = type === 1 ? utf16(r.data, o + 2, u16(r.data, o)).toLowerCase() : 'ole';
      bins.push({ type: type === 1 ? 'embed' : 'storage', id, ext, packed: (a & 0x30) === 0x10 ? true : (a & 0x30) === 0x20 ? false : compressed });
    }
  }
  const stats = newStats();
  const b = builder(stats), notes = [];
  const pics = pictureStore(stats);
  const pictureOf = async (binId) => {
    const bin = bins[binId - 1];
    stats.pictures++;
    if (!bin || bin.type !== 'embed') return { t: 'pic', ext: bin ? bin.ext : '', bytes: null };
    const name = `BinData/BIN${bin.id.toString(16).toUpperCase().padStart(4, '0')}.${bin.ext}`;
    const key = [...streams.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
    const data = key && SHOWN.has(bin.ext) ? await pics.get(key, streams.get(key).size, async () => { try { return await get(key, bin.packed); } catch { return streams.get(key).get(); } }) : null;
    return { t: 'pic', ext: bin.ext, bytes: data };
  };
  // the paragraphs of a list -> blocks
  const paras = async (list, depth) => { const out = []; for (const p of list) out.push(...await paragraph(p, depth)); return out; };
  async function paragraph(p, depth = 0) {
    await pace();
    if (depth > LIMITS.depth) throw new HwpError('too-deep', { limit: LIMITS.depth });
    if (++stats.paragraphs > LIMITS.paragraphs) throw new HwpError('too-many', { what: 'paragraphs', limit: LIMITS.paragraphs });
    const pb = b.para();
    const textRec = p.kids.find((k) => k.tag === T.PARA_TEXT);
    const shapeRec = p.kids.find((k) => k.tag === T.PARA_CHAR_SHAPE);
    const ctrls = p.kids.filter((k) => k.tag === T.CTRL_HEADER);
    const runs = []; // [start, size in 1/100 pt]
    if (shapeRec) for (let o = 0; o + 8 <= shapeRec.data.length; o += 8) runs.push([u32(shapeRec.data, o), charSize[u32(shapeRec.data, o + 4)] || null]);
    let ci = 0, run = 0;
    const sizeAt = (pos) => { while (run + 1 < runs.length && runs[run + 1][0] <= pos) run++; return runs.length ? runs[run][1] : null; };
    const after = []; // text boxes in this paragraph: their paragraphs come after it
    if (textRec) {
      const d = textRec.data, n = d.length >> 1;
      let buf = '', bufAt = 0;
      const out = () => { if (buf) { pb.text(buf, sizeAt(bufAt)); buf = ''; } };
      for (let i = 0; i < n;) {
        const c = u16(d, 2 * i);
        if (c >= 32) { if (!buf) bufAt = i; buf += String.fromCharCode(c); i++; continue; }
        if (c === 10) { buf += '\n'; i++; continue; }
        if (c === 13) { i++; continue; }
        if (c === 24) { buf += '-'; i++; continue; }
        if (c === 30 || c === 31) { buf += ' '; i++; continue; }
        if (INLINE.has(c)) { if (c === 9) buf += '\t'; i += 8; continue; }
        if (EXTENDED.has(c)) {
          out();
          const ctrl = ctrls[ci++];
          if (ctrl) await control(ctrl, pb, after, depth, sizeAt(i));
          i += 8; bufAt = i; continue;
        }
        i++; // 0 and the reserved character controls
      }
      out();
    }
    // controls without a place in the text (a paragraph with no PARA_TEXT, as written by some programs)
    for (; ci < ctrls.length; ci++) await control(ctrls[ci], pb, after, depth, null);
    const blocks = pb.end();
    return after.length ? blocks.concat(after) : blocks;
  }
  async function table(ctrl, depth) {
    const at = ctrl.kids.findIndex((k) => k.tag === T.TABLE), tr = ctrl.kids[at];
    const t = { t: 'table', rows: tr && tr.data.length >= 8 ? u16(tr.data, 4) : 0, cols: tr && tr.data.length >= 8 ? u16(tr.data, 6) : 0, cells: [], caption: [] };
    stats.tables++;
    for (const l of lists(ctrl.kids.slice(0, Math.max(0, at)))) t.caption.push(...await paras(l.paras, depth + 1)); // a caption's list comes before the TABLE record
    for (const l of lists(ctrl.kids.slice(at + 1))) {
      if (++stats.cells > LIMITS.cells) throw new HwpError('too-many', { what: 'cells', limit: LIMITS.cells });
      const d = l.head.data, has = d.length >= 16;
      t.cells.push({ c: has ? u16(d, 8) : null, r: has ? u16(d, 10) : null, cs: has ? Math.max(1, u16(d, 12)) : 1, rs: has ? Math.max(1, u16(d, 14)) : 1, blocks: await paras(l.paras, depth + 1) });
    }
    return t;
  }
  async function control(ctrl, pb, after, depth, size) {
    const id = ctrlId(ctrl);
    if (id === 'tbl ') { const t = await table(ctrl, depth); pb.block(t); after.push(...t.caption); delete t.caption; return; }
    // dutmal (덧말, table 151): main text with a small text over or under it -> "main(sub)"; overlapping characters
    // (글자 겹침, table 150): the characters drawn on top of each other -> those characters in a row
    if (id === 'tdut' && ctrl.data.length >= 6) {
      const d = ctrl.data, ml = u16(d, 4), main = utf16(d, 6, ml), sl = 6 + 2 * ml + 2 <= d.length ? u16(d, 6 + 2 * ml) : 0, sub = utf16(d, 8 + 2 * ml, sl);
      stats.dutmal++; pb.text(sub ? `${main}(${sub})` : main, size); return;
    }
    if (id === 'tcps' && ctrl.data.length >= 6) { stats.overlap++; pb.text(utf16(ctrl.data, 6, u16(ctrl.data, 4)), size); return; }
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
      const visit = async (node) => {
        for (const k of node.kids) {
          if (k.tag === T.PICTURE && k.data.length >= 73) pb.part(await pictureOf(u16(k.data, 71)));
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
  const blocks = [];
  for (const name of sectionNames) {
    const recs = records(await get(name), count);
    for (const p of tree(recs)) if (p.tag === T.PARA_HEADER) blocks.push(...await paragraph(p));
  }
  return finish({ kind: 'hwp5', version, compressed, blocks, notes, stats, sizes: b.sizes });
}
const SHOWN = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp']); // picture formats browsers draw
const newStats = () => ({ chars: 0, paragraphs: 0, tables: 0, cells: 0, pictures: 0, picturesShown: 0, picturesOver: 0, equations: 0, objects: 0, notes: 0, headersFooters: 0, hidden: 0, dutmal: 0, overlap: 0, tracked: 0, overlaps: 0, reduced: 0, unknown: {} });
// Pictures are read once per stored item (200 references to one 40 MB picture are one 40 MB picture) and up to
// LIMITS.pictures in all; the rest are counted (picturesOver) and get a box.
function pictureStore(stats) {
  const got = new Map(); let total = 0;
  return {
    async get(key, size, read) {
      if (got.has(key)) { const v = got.get(key); if (v) stats.picturesShown++; else if (v === false) stats.picturesOver++; return v || null; }
      if (total + size > LIMITS.pictures) { got.set(key, false); stats.picturesOver++; return null; }
      let v = null; try { v = await read(); } catch { v = null; }
      if (v && total + v.length > LIMITS.pictures) { got.set(key, false); stats.picturesOver++; return null; }
      got.set(key, v); if (v) { total += v.length; stats.picturesShown++; }
      return v;
    },
  };
}

// ---------- HWPX (OWPML: ZIP + XML) ----------
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const codePoint = (n) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd'); // &#x110000; is no character
const unescape = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,10}|[a-z]+);/gi, (m, e) => (e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m)));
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
    if (e - lt > LIMITS.tag) throw new HwpError('damaged', { why: 'an XML tag over 1 MB' });
    const body = s.slice(lt + 1, e);
    i = e + 1;
    if (body[0] === '/') { depth = Math.max(0, depth - 1); on('end', local(body.slice(1).trim())); continue; }
    const self = body.endsWith('/');
    const m = /^[^\s/>]+/.exec(body); if (!m) continue;
    const name = local(m[0]);
    if (!self && ++depth > LIMITS.xmlDepth) throw new HwpError('too-deep', { limit: LIMITS.depth });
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

export async function readHwpx(bytes) {
  const z = await zipOf(bytes);
  if (!isHwpx(z)) throw new HwpError('not-hwpx');
  const pace = pacer();
  const text = async (name) => { const e = z.byName.get(name); return e ? new TextDecoder('utf-8').decode(await z.read(e)) : null; };
  await encrypted(z);
  const version = ((await text('version.xml')) || '').match(/\bmajor="(\d+)"[^>]*\bminor="(\d+)"/)?.slice(1).join('.') || '';
  const charSize = new Map();
  const header = await text('Contents/header.xml');
  if (header) await xmlWalk(header, (kind, name, a) => { if (kind === 'start' && name === 'charPr' && a.id != null) charSize.set(a.id, +a.height || null); }, pace);
  const binHref = new Map();
  const hpf = await text('Contents/content.hpf');
  if (hpf) await xmlWalk(hpf, (kind, name, a) => { if (kind === 'start' && name === 'item' && a.id && a.href) binHref.set(a.id, a.href); }, pace);
  const stats = newStats();
  const b = builder(stats), notes = [];
  // elements inside hp:t that this reader knows; any other is counted in stats.unknown (for our tests, not shown)
  const IN_T = new Set(['tab', 'lineBreak', 'nbSpace', 'fwSpace', 'hyphen', 'hypen', 'titleMark', 'markpenBegin', 'markpenEnd', 'insertBegin', 'insertEnd', 'deleteBegin', 'deleteEnd', 'dutmal', 'mainText', 'subText', 'equation', 'script', 'pic', 'img', 'ctrl', 'tbl']);
  const sections = [...z.byName.keys()].map((n) => /^Contents\/section(\d+)\.xml$/.exec(n)).filter(Boolean).sort((x, y) => x[1] - y[1]).map((m) => m[0]);
  const blocks = [];
  const picRefs = []; // pictures are read after the XML (reading is async; the walk is not)
  for (const sec of sections) {
    const xml = await text(sec);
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
        else if (inT && para()) para().pb.text(a, size);
        return;
      }
      if (kind === 'start') {
        if (inT && !IN_T.has(name)) stats.unknown[name] = (stats.unknown[name] || 0) + 1;
        switch (name) {
          case 'p':
            if (++stats.paragraphs > LIMITS.paragraphs) throw new HwpError('too-many', { what: 'paragraphs', limit: LIMITS.paragraphs });
            cont().paras.push({ pb: b.para(), after: [] }); break;
          case 'run': size = charSize.get(a.charPrIDRef) ?? null; break;
          case 't': inT++; break;
          case 'tab': if (inT && para()) para().pb.text('\t', size); break;
          case 'lineBreak': if (inT && para()) para().pb.text('\n', size); break;
          case 'nbSpace': case 'fwSpace': if (inT && para()) para().pb.text(' ', size); break;
          case 'hyphen': case 'hypen': if (inT && para()) para().pb.text('-', size); break; // "hypen" is how Hangul writes it
          case 'tbl':
            stats.tables++;
            if (tbls.length >= LIMITS.depth || conts.length > 2 * LIMITS.depth) throw new HwpError('too-deep', { limit: LIMITS.depth });
            tbls.push({ t: 'table', rows: +a.rowCnt || 0, cols: +a.colCnt || 0, cells: [], depth: conts.length }); break;
          case 'tc': { if (++stats.cells > LIMITS.cells) throw new HwpError('too-many', { what: 'cells', limit: LIMITS.cells }); const cell = { r: null, c: null, rs: 1, cs: 1, blocks: [] }; tbls[tbls.length - 1]?.cells.push(cell); conts.push({ blocks: cell.blocks, paras: [], cell }); break; }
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
          case 'pic': stats.pictures++; break;
          case 'img': if (para() && a.binaryItemIDRef) { const part = { t: 'pic', ref: a.binaryItemIDRef, ext: '', bytes: null }; picRefs.push(part); para().pb.part(part); } break;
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
        case 'dutmal': if (dut) { stats.dutmal++; if (para()) para().pb.text(dut.sub ? `${dut.main}(${dut.sub})` : dut.main, size); dut = null; } break;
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
  return finish({ kind: 'hwpx', version, compressed: true, blocks, notes, stats, sizes: b.sizes });
}

// ---------- the model, shared ----------
// body size = the size with the most characters; a paragraph clearly larger is marked as a heading level (1 or 2)
function finish(doc) {
  let body = null, most = -1;
  for (const [s, n] of doc.sizes) if (n > most) { body = s; most = n; }
  const mark = (blocks) => { for (const x of blocks) { if (x.t === 'p') x.level = body && x.size ? (x.size >= body * 1.6 ? 1 : x.size >= body * 1.25 ? 2 : 0) : 0; else if (x.t === 'table') for (const c of x.cells) mark(c.blocks); } };
  mark(doc.blocks); for (const n of doc.notes) mark(n);
  doc.bodySize = body; delete doc.sizes;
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
const blocksText = (blocks) => blocks.map((x) => (x.t === 'p' ? paraText(x) : tableText(x))).join('\n');
const tableText = (t) => grid(t).map((row) => row.map((c) => c.replace(/\s*\n\s*/g, ' ')).join('\t')).join('\n');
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
