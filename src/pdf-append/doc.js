// Reads only what an appended update needs: the cross-reference chain
// (ISO 32000-1 7.5.4, 7.5.5, 7.5.8), objects in object streams (7.5.7), the page
// tree with inherited attributes (7.7.3), and signature markers (12.7.2, 12.8).
import { Parser, PdfError, get, isInt, isName, isNum } from './parse.js';
import { inflate, unfilter } from './flate.js';
import { asciiHex, ascii85, lzw, runLength } from './filters.js';

export const DEFAULT_LIMITS = Object.freeze({
  maxFileBytes: 512 * 1024 * 1024,
  maxObjects: 4000000,
  maxPages: 50000,
  maxXrefSections: 512,
  maxDecodedStream: 128 * 1024 * 1024,
  maxTreeDepth: 64,
  maxFields: 20000,
  maxItems: 2000,
  maxImagePixels: 40000000,
  maxPathPoints: 500000,
  maxTextChars: 1000,
  maxContentBytes: 64 * 1024 * 1024,
  maxContentTokens: 20000000,
  maxContentMs: 2000,
  maxExtraQ: 64,
  maxContentNesting: 4096,
  maxContentStreams: 10000,
  maxAppendMs: 15000,
  maxContentScanMs: 5000,
  maxOutputFactor: 3,
  maxOutputExtraBytes: 4 * 1024 * 1024,
});

const NULL = Object.freeze({ t: 'null' });
const enc = new TextEncoder();

function indexOfBytes(hay, needle, from, to) {
  const n0 = needle[0];
  const last = Math.min(to, hay.length) - needle.length;
  outer: for (let i = from; i <= last; i++) {
    if (hay[i] !== n0) continue;
    for (let k = 1; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

function lastIndexOfBytes(hay, needle, from) {
  for (let i = hay.length - needle.length; i >= from; i--) {
    let ok = true;
    for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}

export class Doc {
  constructor(bytes, limits) {
    this.bytes = bytes;
    this.limits = limits;
    this.xref = new Map(); // num -> {type, off, gen} | {type:2, stm, idx}
    this.cache = new Map();
    this.stmCache = new Map();
    this.decoding = new Set();
    this.sections = [];
    this.contentCache = new Map();
  }

  async load() {
    const b = this.bytes;
    if (!(b instanceof Uint8Array)) throw new PdfError('bad-input', 'input must be a Uint8Array');
    if (b.length > this.limits.maxFileBytes) throw new PdfError('too-large', `file is larger than ${this.limits.maxFileBytes} bytes`);
    const head = indexOfBytes(b, enc.encode('%PDF-'), 0, 1024);
    if (head < 0) throw new PdfError('not-pdf', 'no %PDF- header in the first 1024 bytes');
    if (head > 0) throw new PdfError('header-not-at-start', 'bytes before the %PDF- header; offsets are ambiguous');
    const vm = /^%PDF-(\d)\.(\d)/.exec(String.fromCharCode(...b.subarray(0, 10)));
    this.headerVersion = vm ? Number(vm[1]) * 10 + Number(vm[2]) : 0;

    const sx = lastIndexOfBytes(b, enc.encode('startxref'), Math.max(0, b.length - 4096));
    if (sx < 0) throw new PdfError('no-startxref', 'no startxref near the end of the file');
    const p = new Parser(b, sx + 9);
    const start = p.readUint();
    if (start < 0) throw new PdfError('no-startxref', 'startxref has no offset');
    this.startxref = start;

    await this.readChain(start);
    await this.readTrailerFacts();
  }

  async readChain(start) {
    const seen = new Set();
    let off = start;
    while (off !== null) {
      if (seen.has(off)) throw new PdfError('xref-loop', 'cross-reference sections form a loop');
      seen.add(off);
      if (this.sections.length >= this.limits.maxXrefSections) throw new PdfError('xref-chain-too-long', 'too many cross-reference sections');
      if (off <= 0 || off >= this.bytes.length) throw new PdfError('xref-broken', `cross-reference offset ${off} is outside the file`);
      const sec = await this.readSection(off);
      this.sections.push(sec);
      this.apply(sec.entries);
      if (sec.kind === 'table') {
        const xs = get(sec.trailer, 'XRefStm');
        if (isInt(xs)) {
          if (seen.has(xs.v)) throw new PdfError('xref-loop', 'XRefStm points to a section already read');
          seen.add(xs.v);
          if (xs.v <= 0 || xs.v >= this.bytes.length) throw new PdfError('xref-broken', 'XRefStm offset is outside the file');
          const ss = await this.readStreamSection(xs.v);
          this.apply(ss.entries);
          sec.hybrid = true;
        }
      }
      const prev = get(sec.trailer, 'Prev');
      if (prev === undefined) off = null;
      else if (isInt(prev)) off = prev.v;
      else throw new PdfError('xref-broken', 'Prev is not an integer');
    }
  }

  apply(entries) {
    for (const [num, e] of entries) {
      if (!this.xref.has(num)) this.xref.set(num, e);
    }
    if (this.xref.size > this.limits.maxObjects) throw new PdfError('too-many-objects', 'too many objects');
  }

  async readSection(off) {
    const b = this.bytes;
    const p = new Parser(b, off);
    p.skipWs();
    if (b[p.pos] === 120 && p.peekWord() === 'xref') return this.readTableSection(p);
    return this.readStreamSection(off);
  }

  readTableSection(p) {
    const b = this.bytes;
    p.readRegular(); // xref
    const entries = new Map();
    let total = 0;
    for (;;) {
      const w = p.peekWord();
      if (w === 'trailer') {
        p.skipWs();
        p.readRegular();
        let trailer;
        try { trailer = p.parseValue(); } catch (e) { throw new PdfError('xref-broken', 'trailer dictionary cannot be read'); }
        if (trailer.t !== 'dict') throw new PdfError('xref-broken', 'trailer is not a dictionary');
        return { kind: 'table', offset: p.pos, entries, trailer };
      }
      const start = p.readUint();
      const count = p.readUint();
      if (start < 0 || count < 0) throw new PdfError('xref-broken', `cross-reference subsection header expected at byte ${p.pos}`);
      total += count;
      if (total > this.limits.maxObjects || start + count > this.limits.maxObjects) throw new PdfError('too-many-objects', 'cross-reference table is too large');
      for (let i = 0; i < count; i++) {
        const a = p.readUint();
        const g = p.readUint();
        p.skipWs();
        const k = b[p.pos];
        if (a < 0 || g < 0 || (k !== 110 && k !== 102) || (p.pos + 1 < b.length && !( b[p.pos + 1] === 32 || b[p.pos + 1] === 10 || b[p.pos + 1] === 13))) {
          throw new PdfError('xref-broken', `bad cross-reference entry at byte ${p.pos}`);
        }
        p.pos++;
        const num = start + i;
        if (entries.has(num)) continue;
        if (k === 110) entries.set(num, { type: 1, off: a, gen: g });
        else entries.set(num, { type: 0, gen: g });
      }
    }
  }

  async readStreamSection(off) {
    let obj;
    try {
      obj = this.parseIndirectAt(off);
    } catch (e) {
      throw new PdfError('xref-broken', `no cross-reference section at byte ${off}`);
    }
    const st = obj.value;
    if (st.t !== 'stream' || !isName(get(st.dict, 'Type'), 'XRef')) throw new PdfError('xref-broken', `object at byte ${off} is not a cross-reference stream`);
    const d = st.dict;
    const W = get(d, 'W');
    const size = get(d, 'Size');
    if (!W || W.t !== 'arr' || W.v.length < 3 || !W.v.every((x) => isInt(x) && x.v >= 0 && x.v <= 8)) throw new PdfError('xref-broken', 'bad W in cross-reference stream');
    if (!isInt(size) || size.v > this.limits.maxObjects) throw new PdfError(isInt(size) ? 'too-many-objects' : 'xref-broken', 'bad Size in cross-reference stream');
    const w = W.v.map((x) => x.v);
    const rowLen = w[0] + w[1] + w[2];
    if (rowLen === 0) throw new PdfError('xref-broken', 'empty W');
    let index = [0, size.v];
    const I = get(d, 'Index');
    if (I !== undefined) {
      if (I.t !== 'arr' || I.v.length % 2 !== 0 || !I.v.every((x) => isInt(x))) throw new PdfError('xref-broken', 'bad Index in cross-reference stream');
      index = I.v.map((x) => x.v);
    }
    let rows = 0;
    for (let i = 1; i < index.length; i += 2) rows += index[i];
    if (rows > this.limits.maxObjects) throw new PdfError('too-many-objects', 'cross-reference stream is too large');
    const data = await this.streamData(st, true);
    if (data.length < rows * rowLen) throw new PdfError('xref-broken', 'cross-reference stream is shorter than its Index says');
    const entries = new Map();
    let pos = 0;
    const field = (n, def) => {
      if (n === 0) return def;
      let v = 0;
      for (let k = 0; k < n; k++) v = v * 256 + data[pos++];
      return v;
    };
    for (let i = 0; i < index.length; i += 2) {
      const start = index[i];
      for (let k = 0; k < index[i + 1]; k++) {
        const type = field(w[0], 1);
        const f2 = field(w[1], 0);
        const f3 = field(w[2], 0);
        const num = start + k;
        if (entries.has(num)) continue;
        if (type === 1) entries.set(num, { type: 1, off: f2, gen: f3 });
        else if (type === 2) entries.set(num, { type: 2, stm: f2, idx: f3 });
        else entries.set(num, { type: 0, gen: f3 });
      }
    }
    return { kind: 'stream', offset: off, objNum: obj.n, entries, trailer: d };
  }

  // Parses "n g obj value [stream]" at off. Stream data is located but not read.
  parseIndirectAt(off, num, gen) {
    const b = this.bytes;
    const p = new Parser(b, off);
    const n = p.readUint();
    const g = p.readUint();
    let ok = n >= 0 && g >= 0;
    if (ok) { try { p.expectWord('obj'); } catch { ok = false; } }
    if (!ok || (num !== undefined && (n !== num || g !== gen))) {
      throw new PdfError('xref-offset-mismatch', `object ${num ?? '?'} is not at byte ${off}; the file needs repair`);
    }
    const value = p.parseValue();
    p.skipWs();
    if (value.t === 'dict' && p.peekWord() === 'stream') {
      p.readRegular();
      if (b[p.pos] === 13 && b[p.pos + 1] === 10) p.pos += 2;
      else if (b[p.pos] === 10 || b[p.pos] === 13) p.pos += 1;
      return { n, g, value: { t: 'stream', dict: value, buf: b, start: p.pos, s: value.s, e: value.e, num: n } };
    }
    return { n, g, value };
  }

  // Raw (still encoded) bytes of a stream, checked against the endstream keyword.
  async streamRaw(st, direct) {
    let L = get(st.dict, 'Length');
    if (L && L.t === 'ref') {
      if (direct) throw new PdfError('xref-broken', 'Length of a cross-reference stream must be direct');
      L = await this.resolve(L);
    }
    if (!isInt(L) || L.v < 0 || st.start + L.v > st.buf.length) throw new PdfError('stream-length', `stream of object ${st.num} has a bad Length`);
    const p = new Parser(st.buf, st.start + L.v);
    p.skipWs();
    if (p.readRegular() !== 'endstream') throw new PdfError('stream-length', `stream of object ${st.num} does not end where its Length says`);
    return st.buf.subarray(st.start, st.start + L.v);
  }

  // Decoded stream data. info (optional) gets incomplete = true when a
  // compressed stream ended in an error. maxOut overrides the size limit.
  async streamData(st, direct = false, info = null, maxOut = this.limits.maxDecodedStream) {
    const rawBytes = await this.streamRaw(st, direct);
    let filters = get(st.dict, 'Filter');
    let parms = get(st.dict, 'DecodeParms');
    if (filters && filters.t === 'ref' && !direct) filters = await this.resolve(filters);
    if (parms && parms.t === 'ref' && !direct) parms = await this.resolve(parms);
    const fl = filters === undefined || filters.t === 'null' ? [] : filters.t === 'arr' ? filters.v : [filters];
    const pl = parms === undefined || parms.t === 'null' ? [] : parms.t === 'arr' ? parms.v : [parms];
    let data = rawBytes;
    for (let i = 0; i < fl.length; i++) {
      let f = fl[i];
      if (f && f.t === 'ref' && !direct) f = await this.resolve(f);
      if (!isName(f)) throw new PdfError('unsupported-filter', 'filter is not a name');
      const parm0 = pl[i] && pl[i].t === 'dict' ? pl[i] : undefined;
      if (f.v === 'FlateDecode' || f.v === 'Fl') {
        const r = await inflate(data, maxOut);
        data = r.data;
        if (!r.complete && info) info.incomplete = true;
      } else if (direct) {
        throw new PdfError('unsupported-filter', `filter ${f.v} is not supported for structure streams`);
      } else if (f.v === 'ASCIIHexDecode' || f.v === 'AHx') data = asciiHex(data, maxOut);
      else if (f.v === 'ASCII85Decode' || f.v === 'A85') data = ascii85(data, maxOut);
      else if (f.v === 'RunLengthDecode' || f.v === 'RL') data = runLength(data, maxOut);
      else if (f.v === 'LZWDecode' || f.v === 'LZW') {
        const ec = get(parm0, 'EarlyChange');
        data = lzw(data, isInt(ec) ? (ec.v ? 1 : 0) : 1, maxOut);
      } else throw new PdfError('unsupported-filter', `filter ${f.v} is not supported`);
      if (f.v !== 'FlateDecode' && f.v !== 'Fl' && f.v !== 'LZWDecode' && f.v !== 'LZW') continue;
      const parm = pl[i] && pl[i].t === 'dict' ? pl[i] : undefined;
      const pred = get(parm, 'Predictor');
      if (pred && isInt(pred) && pred.v >= 10) {
        const colors = isInt(get(parm, 'Colors')) ? get(parm, 'Colors').v : 1;
        const bpc = isInt(get(parm, 'BitsPerComponent')) ? get(parm, 'BitsPerComponent').v : 8;
        const cols = isInt(get(parm, 'Columns')) ? get(parm, 'Columns').v : 1;
        if (colors < 1 || colors > 32 || ![1, 2, 4, 8, 16].includes(bpc) || cols < 1 || cols > 1 << 20) throw new PdfError('unsupported-filter', 'bad predictor parameters');
        const rowBytes = Math.ceil((colors * bpc * cols) / 8);
        const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
        const rows = Math.floor(data.length / (rowBytes + 1));
        const out = new Uint8Array(rows * rowBytes);
        unfilter(data, 0, rows, rowBytes, bpp, out, 0);
        data = out;
      } else if (pred && !(isInt(pred) && pred.v === 1)) {
        throw new PdfError('unsupported-filter', 'unsupported predictor');
      }
    }
    return data;
  }

  // Like resolve, but a reference to a free or missing object is an error:
  // used for objects the update refers to or relies on.
  async resolveStrict(v, what) {
    const r = await this.resolve(v);
    if (v && v.t === 'ref' && r.t === 'null') throw new PdfError('dangling-reference', `${what} (object ${v.n}) is missing`);
    return r;
  }

  async resolve(v) {
    if (v === undefined || v === null) return NULL;
    if (v.t !== 'ref') return v;
    return this.getObj(v.n, v.g);
  }

  async getObj(n, g) {
    if (this.cache.has(n)) {
      const c = this.cache.get(n);
      return c.g === g ? c.value : NULL;
    }
    const e = this.xref.get(n);
    let value = NULL;
    let gen = g;
    if (e && e.type === 1) {
      gen = e.gen;
      if (e.gen === g) {
        if (e.off <= 0 || e.off >= this.bytes.length) throw new PdfError('xref-offset-mismatch', `object ${n} has an offset outside the file`);
        value = this.parseIndirectAt(e.off, n, e.gen).value;
      }
    } else if (e && e.type === 2) {
      gen = 0;
      if (g === 0) value = await this.objFromStream(e.stm, e.idx, n);
    }
    this.cache.set(n, { g: gen, value });
    return gen === g ? value : NULL;
  }

  async objFromStream(stmNum, idx, num) {
    let os = this.stmCache.get(stmNum);
    if (!os) {
      if (this.decoding.has(stmNum)) throw new PdfError('object-broken', 'object stream refers to itself');
      this.decoding.add(stmNum);
      const e = this.xref.get(stmNum);
      if (!e || e.type !== 1) throw new PdfError('object-broken', `object stream ${stmNum} is missing`);
      const st = this.parseIndirectAt(e.off, stmNum, e.gen).value;
      if (st.t !== 'stream' || !isName(get(st.dict, 'Type'), 'ObjStm')) throw new PdfError('object-broken', `object ${stmNum} is not an object stream`);
      const N = await this.resolve(get(st.dict, 'N'));
      const First = await this.resolve(get(st.dict, 'First'));
      if (!isInt(N) || !isInt(First) || N.v > this.limits.maxObjects) throw new PdfError('object-broken', `object stream ${stmNum} has bad N or First`);
      const data = await this.streamData(st);
      if (First.v > data.length) throw new PdfError('object-broken', `object stream ${stmNum} is too short`);
      const p = new Parser(data, 0, First.v);
      const nums = new Array(N.v);
      const offs = new Array(N.v);
      for (let i = 0; i < N.v; i++) {
        nums[i] = p.readUint();
        offs[i] = p.readUint();
        if (nums[i] < 0 || offs[i] < 0) throw new PdfError('object-broken', `object stream ${stmNum} has a bad header`);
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
    const p = new Parser(os.data, start);
    return p.parseValue();
  }

  async readTrailerFacts() {
    // The newest trailer, with Root/Info/ID/Encrypt taken from older ones if missing.
    this.trailer = this.sections[0].trailer;
    const pick = (k) => {
      for (const s of this.sections) {
        const v = get(s.trailer, k);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    this.rootRef = pick('Root');
    this.infoRef = pick('Info');
    this.idVal = pick('ID');
    this.encrypt = pick('Encrypt');
    let size = 0;
    for (const s of this.sections) {
      const v = get(s.trailer, 'Size');
      if (isInt(v)) size = Math.max(size, v.v);
    }
    for (const k of this.xref.keys()) if (k + 1 > size) size = k + 1;
    if (size > this.limits.maxObjects) throw new PdfError('too-many-objects', 'too many objects');
    this.size = size;
    this.latestKind = this.sections[0].kind;
  }

  async loadStructure() {
    if (!this.rootRef || this.rootRef.t !== 'ref') throw new PdfError('no-root', 'trailer has no Root reference');
    const root = await this.resolve(this.rootRef);
    if (root.t !== 'dict') throw new PdfError('no-root', 'Root is not a dictionary');
    this.root = root;
    if (this.infoRef) await this.resolveStrict(this.infoRef, 'Info');
    const cv = get(root, 'Version');
    const m = cv && cv.t === 'name' ? /^(\d)\.(\d)/.exec(cv.v) : null;
    this.catalogVersion = m ? Number(m[1]) * 10 + Number(m[2]) : 0;
    await this.walkPages();
    await this.readSignatures();
    this.linearized = this.detectLinearized();
  }

  detectLinearized() {
    try {
      const p = new Parser(this.bytes, 0, Math.min(this.bytes.length, 4096));
      p.skipWs();
      const s = p.pos;
      const o = this.parseIndirectAt(s);
      return o.value.t === 'dict' && get(o.value, 'Linearized') !== undefined;
    } catch {
      return false;
    }
  }

  async numArray(v, n) {
    const a = await this.resolve(v);
    if (a.t !== 'arr' || a.v.length !== n) return null;
    const out = [];
    for (const x of a.v) {
      const r = await this.resolve(x);
      if (!isNum(r) || !Number.isFinite(r.v)) return null;
      out.push(r.v);
    }
    return out;
  }

  async walkPages() {
    const pagesRef = get(this.root, 'Pages');
    const pages = [];
    const visited = new Set();
    const L = this.limits;
    const visit = async (ref, inh, depth) => {
      if (depth > L.maxTreeDepth) throw new PdfError('page-tree-broken', 'page tree is too deep');
      if (!ref || ref.t !== 'ref') throw new PdfError('page-tree-broken', 'page tree node is not an indirect reference');
      if (visited.has(ref.n)) throw new PdfError('page-tree-broken', 'page tree has a loop or a shared node');
      visited.add(ref.n);
      const node = await this.resolve(ref);
      if (node.t !== 'dict') throw new PdfError('page-tree-broken', `page tree node ${ref.n} is missing or not a dictionary`);
      const here = { ...inh };
      for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
        const v = get(node, k);
        if (v !== undefined) here[k] = v;
      }
      const type = get(node, 'Type');
      const kidsV = get(node, 'Kids');
      if (isName(type, 'Pages') || (!isName(type, 'Page') && kidsV !== undefined)) {
        const kids = await this.resolve(kidsV);
        if (kids.t !== 'arr') throw new PdfError('page-tree-broken', `page tree node ${ref.n} has no Kids array`);
        for (const k of kids.v) await visit(k, here, depth + 1);
      } else {
        if (pages.length >= L.maxPages) throw new PdfError('too-many-pages', `more than ${L.maxPages} pages`);
        pages.push(await this.pageRecord(pages.length, ref, node, here));
      }
    };
    await visit(pagesRef, {}, 0);
    // Viewers number pages from the tree; a Count that disagrees with the
    // leaves means page numbers are not certain (7.7.3.2).
    const top = await this.resolve(pagesRef);
    const count = await this.resolve(get(top, 'Count'));
    if (!isInt(count) || count.v !== pages.length) throw new PdfError('page-count-mismatch', `page tree Count is ${isInt(count) ? count.v : 'missing'} but ${pages.length} pages were found`);
    if (pages.length === 0) throw new PdfError('no-pages', 'document has no pages');
    this.pages = pages;
  }

  async pageRecord(index, ref, dict, inh) {
    const rec = { index, ref, dict, resources: inh.Resources, problem: null };
    const norm = (b) => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
    const mb = inh.MediaBox ? await this.numArray(inh.MediaBox, 4) : null;
    if (!mb) rec.problem = 'no-mediabox';
    const media = mb ? norm(mb) : [0, 0, 0, 0];
    let box = media;
    const cb = inh.CropBox ? await this.numArray(inh.CropBox, 4) : null;
    if (cb) {
      const c = norm(cb);
      const x = [Math.max(c[0], media[0]), Math.max(c[1], media[1]), Math.min(c[2], media[2]), Math.min(c[3], media[3])];
      if (x[2] > x[0] && x[3] > x[1]) box = x;
    }
    if (!rec.problem && (box[2] - box[0] <= 0 || box[3] - box[1] <= 0)) rec.problem = 'empty-page-box';
    let rotate = 0;
    const r = await this.resolve(inh.Rotate);
    if (isInt(r)) {
      rotate = ((r.v % 360) + 360) % 360;
      if (rotate % 90 !== 0) { rec.problem = rec.problem || 'rotate-not-multiple-of-90'; rotate = 0; }
    }
    const uu = await this.resolve(get(dict, 'UserUnit'));
    rec.userUnit = isNum(uu) && uu.v > 0 ? uu.v : 1;
    rec.box = box;
    rec.rotate = rotate;
    const w = box[2] - box[0];
    const h = box[3] - box[1];
    rec.width = rotate % 180 === 0 ? w : h;
    rec.height = rotate % 180 === 0 ? h : w;
    return rec;
  }

  async readSignatures() {
    const info = { sigFlags: 0, signed: 0, unsignedFields: 0, docMDP: null, usageRights: false, xfa: false, lastSignatureCoversFile: null, fieldsCut: false };
    const af = await this.resolveStrict(get(this.root, 'AcroForm'), 'AcroForm');
    let maxEnd = -1;
    if (af.t === 'dict') {
      const sf = await this.resolve(get(af, 'SigFlags'));
      if (isInt(sf)) info.sigFlags = sf.v;
      info.xfa = get(af, 'XFA') !== undefined;
      const fields = await this.resolve(get(af, 'Fields'));
      const seen = new Set();
      let count = 0;
      const visit = async (ref, inheritedFT, depth) => {
        // (past the limits the fields are not looked at, and fieldsCut says so: a signature there is not counted)
        if (depth > this.limits.maxTreeDepth || count++ > this.limits.maxFields) { info.fieldsCut = true; return; }
        if (ref && ref.t === 'ref') {
          if (seen.has(ref.n)) return;
          seen.add(ref.n);
        }
        const f = await this.resolve(ref);
        if (f.t !== 'dict') return;
        const ftv = get(f, 'FT');
        const ft = isName(ftv) ? ftv.v : inheritedFT;
        const kids = await this.resolve(get(f, 'Kids'));
        if (ft === 'Sig') {
          const v = await this.resolve(get(f, 'V'));
          if (v.t === 'dict') {
            const br = await this.resolve(get(v, 'ByteRange'));
            if (br.t === 'arr') {
              info.signed++;
              if (br.v.length >= 4 && br.v.length % 2 === 0) {
                const a = br.v[br.v.length - 2];
                const l = br.v[br.v.length - 1];
                if (isInt(a) && isInt(l)) maxEnd = Math.max(maxEnd, a.v + l.v);
              }
            } else if (get(f, 'V') !== undefined) info.signed++;
          } else if (kids.t !== 'arr') info.unsignedFields++;
        }
        if (kids.t === 'arr') for (const k of kids.v) await visit(k, ft, depth + 1);
      };
      if (fields.t === 'arr') for (const f of fields.v) await visit(f, undefined, 0);
    }
    const perms = await this.resolveStrict(get(this.root, 'Perms'), 'Perms');
    if (perms.t === 'dict') {
      info.usageRights = get(perms, 'UR3') !== undefined || get(perms, 'UR') !== undefined;
      const mdp = await this.resolve(get(perms, 'DocMDP'));
      if (mdp.t === 'dict') {
        info.docMDP = 2;
        const refs = await this.resolve(get(mdp, 'Reference'));
        if (refs.t === 'arr') {
          for (const r0 of refs.v) {
            const r = await this.resolve(r0);
            if (r.t !== 'dict' || !isName(get(r, 'TransformMethod'), 'DocMDP')) continue;
            const tp = await this.resolve(get(r, 'TransformParams'));
            const P = await this.resolve(get(tp, 'P'));
            if (isInt(P) && P.v >= 1 && P.v <= 3) info.docMDP = P.v;
          }
        }
      }
    }
    if (maxEnd >= 0) info.lastSignatureCoversFile = maxEnd === this.bytes.length;
    this.signatures = info;
  }
}
