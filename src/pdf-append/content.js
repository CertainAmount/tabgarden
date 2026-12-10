// Reads a page's content streams only as far as the update needs (ISO 32000-1
// 8.2 and Table 51): the graphics state stack (q, Q, cm; 8.4.2, 8.4.4), the
// clipping path and ExtGState set outside any q (W, W*, gs; 8.5.4, 8.4.5), and
// the sections a following stream would still be inside: text objects (BT/ET,
// 9.4), marked content (BMC/BDC/EMC, 14.6) and compatibility sections (BX/EX,
// 7.8.2). Strings, dictionaries, arrays, names, comments and inline image
// data (BI ... ID ... EI, 8.9.7) are skipped, not interpreted.
//
// Principle: where the way this reader splits the content could differ from
// the way renderers split it, the page is reported as 'unknown' and the update
// refuses it, instead of guessing.
//
// Two counts of the q/Q stack are kept in one pass:
//  - strict: every Q pops; the depth may go below zero (more Q than q);
//  - lenient: a Q with nothing to pop is ignored, as renderers do.
// The writer uses them as follows:
//  - never below zero: wrap the original in q ... and close every q left open,
//    which restores the page's initial state exactly;
//  - below zero: no wrapper (the original would pop it and render
//    differently); close the q left open, undo the transformation set outside
//    any q with its inverse, and reset the other parameters through a new
//    ExtGState and operators. A clipping path set outside any q, or an
//    ExtGState there that sets a parameter this reset cannot restore, makes
//    the page 'unknown'.
// In both cases sections left open (BT, BMC/BDC, BX) are closed first.
import { PdfError, get, isInt, isName } from './parse.js';

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const NUM = /^[+-]?(\d+(?:\.\d*)?|\.\d+)$/;
const REG = (c) => c !== undefined && !WS[c] && !DELIM[c];

const ID = [1, 0, 0, 1, 0, 0];
const ids = new WeakMap();
let nextId = 1;
const idOf = (o) => { if (!ids.has(o)) ids.set(o, nextId++); return ids.get(o); };
// m x t: the matrix that results from "m cm" when t is current.
export function mul(m, t) {
  return [
    m[0] * t[0] + m[1] * t[2], m[0] * t[1] + m[1] * t[3],
    m[2] * t[0] + m[3] * t[2], m[2] * t[1] + m[3] * t[3],
    m[4] * t[0] + m[5] * t[2] + t[4], m[4] * t[1] + m[5] * t[3] + t[5],
  ];
}
export function inverse(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

class Unknown extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

// ExtGState entries (Table 58) and what the reset does with them when they
// were set outside any q in a page with more Q than q.
export const EXTGSTATE_RESET = Object.freeze({
  LW: 'reset', LC: 'reset', LJ: 'reset', ML: 'reset', D: 'reset', RI: 'reset',
  OP: 'reset', op: 'reset', OPM: 'reset', TR: 'reset', TR2: 'reset',
  BM: 'reset', SMask: 'reset', CA: 'reset', ca: 'reset', AIS: 'reset', TK: 'reset',
  Font: 'no effect', SM: 'not reset', FL: 'not reset', SA: 'not reset', Type: 'no effect',
  BG: 'refuse', BG2: 'refuse', UCR: 'refuse', UCR2: 'refuse', HT: 'refuse',
});
export const RESET_EXTGSTATE = '<< /Type /ExtGState /LW 1 /LC 0 /LJ 0 /ML 10 /D [[] 0] /RI /RelativeColorimetric /OP false /op false /OPM 0 /TR /Identity /TR2 /Default /BM /Normal /SMask /None /CA 1 /ca 1 /AIS false /TK true >>';

// ---- small value reader for inline image dictionaries ----
function readValue(b, st, depth) {
  const n = b.length;
  skip(b, st);
  if (st.i >= n) throw new Unknown('inline image dictionary is cut off');
  if (depth > 16) throw new Unknown('inline image dictionary too deep');
  const c = b[st.i];
  if (c === 47) {
    st.i++;
    const s = st.i;
    while (st.i < n && REG(b[st.i])) st.i++;
    return { name: String.fromCharCode.apply(null, b.subarray(s, Math.min(st.i, s + 64))) };
  }
  if (c === 91) {
    st.i++;
    const a = [];
    for (;;) {
      skip(b, st);
      if (st.i >= n) throw new Unknown('inline image dictionary is cut off');
      if (b[st.i] === 93) { st.i++; return a; }
      a.push(readValue(b, st, depth + 1));
    }
  }
  if (c === 60 && b[st.i + 1] === 60) {
    st.i += 2;
    const m = new Map();
    for (;;) {
      skip(b, st);
      if (st.i >= n) throw new Unknown('inline image dictionary is cut off');
      if (b[st.i] === 62 && b[st.i + 1] === 62) { st.i += 2; return m; }
      const k = readValue(b, st, depth + 1);
      m.set(k && k.name, readValue(b, st, depth + 1));
    }
  }
  if (c === 60) { st.i++; while (st.i < n && b[st.i] !== 62) st.i++; st.i++; return { str: true }; }
  if (c === 40) { skipString(b, st); return { str: true }; }
  const s = st.i;
  while (st.i < n && REG(b[st.i])) st.i++;
  if (st.i === s) throw new Unknown('unexpected byte in inline image dictionary');
  const t = String.fromCharCode.apply(null, b.subarray(s, Math.min(st.i, s + 32)));
  if (NUM.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  return { word: t };
}
function skip(b, st) {
  const n = b.length;
  while (st.i < n) {
    if (WS[b[st.i]]) st.i++;
    else if (b[st.i] === 37) { while (st.i < n && b[st.i] !== 10 && b[st.i] !== 13) st.i++; }
    else break;
  }
}
function skipString(b, st) {
  const n = b.length;
  let depth = 1;
  st.i++;
  while (st.i < n) {
    const c = b[st.i++];
    if (c === 92) st.i++;
    else if (c === 40) depth++;
    else if (c === 41 && --depth === 0) return;
  }
  throw new Unknown('unterminated string');
}

const CS_COMPONENTS = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4 };

// Byte length of an unfiltered inline image, or null when it cannot be
// computed from the dictionary (8.9.7, Table 93).
function inlineLength(dict, colorSpaces) {
  const g = (a, b) => (dict.has(a) ? dict.get(a) : dict.get(b));
  const f = g('F', 'Filter');
  if (f !== undefined && !(Array.isArray(f) && f.length === 0)) return null;
  const W = g('W', 'Width');
  const H = g('H', 'Height');
  if (!Number.isInteger(W) || !Number.isInteger(H) || W <= 0 || H <= 0) return null;
  const im = g('IM', 'ImageMask') === true;
  let comps;
  let bpc;
  if (im) { comps = 1; bpc = 1; }
  else {
    bpc = g('BPC', 'BitsPerComponent');
    const cs = g('CS', 'ColorSpace');
    if (cs && cs.name !== undefined) comps = CS_COMPONENTS[cs.name] ?? colorSpaces.get(cs.name);
    else if (Array.isArray(cs) && cs[0] && (cs[0].name === 'I' || cs[0].name === 'Indexed')) comps = 1;
  }
  if (!comps || ![1, 2, 4, 8, 16].includes(bpc)) return null;
  return H * Math.ceil((W * comps * bpc) / 8);
}

// Content operators (Table A.1). Some renderers read across the end of one
// content stream into the next as if they were one; where the last token of a
// stream and the first of the next could be read as one token, renderers may
// differ, so the page is refused.
const OPS = new Set(['b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP', 'EI', 'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q', 'Q', 're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ', 'TL', 'Tm', 'Tr', 'Ts', 'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"', 'true', 'false', 'null']);
function checkJoin(b, s, e) {
  const left = String.fromCharCode.apply(null, b.subarray(s, Math.min(e, s + 32)));
  let k = e + 1;
  while (k < b.length && REG(b[k]) && k - e < 32) k++;
  const right = String.fromCharCode.apply(null, b.subarray(e + 1, k));
  if (/^[+\-.0-9]+$/.test(left) && /^[+\-.0-9]/.test(right)) throw new Unknown('a number runs into the next content stream');
  for (let x = 1; x <= right.length; x++) if (OPS.has(left + right.slice(0, x))) throw new Unknown('a token runs into the next content stream');
  if (!OPS.has(left) && !NUM.test(left)) {
    for (const op of OPS) if (op.startsWith(left) && op.length > left.length) throw new Unknown('a token runs into the next content stream');
  }
}

// Is "EI" at j a keyword: white space before, white space/delimiter/end after.
const isEI = (b, j) => b[j] === 69 && b[j + 1] === 73 && WS[b[j - 1]] && (j + 2 >= b.length || WS[b[j + 2]] || DELIM[b[j + 2]]);

// Scans decoded content bytes; seps are the offsets of the line feeds the
// reader put between separate content streams.
export function scan(b, { maxTokens, deadline, maxNesting, seps = [], colorSpaces = new Map() }) {
  const n = b.length;
  let i = 0;
  let tokens = 0;
  let strict = 0;
  let minStrict = 0;
  let lq = 0; // lenient q depth
  const cmAt = [0]; // cmAt[d] = 1 when a cm was made at lenient depth d
  const open = []; // open sections in order: 'q', 'T' (BT), 'M' (BMC/BDC), 'X' (BX)
  let baseCTM = ID;
  let baseClip = false;
  const baseGs = new Set();
  const names = new Set(); // names starting with "Ap" (checked against new resource names)
  let nums = [];
  let sp = 0;
  const nextSep = () => (sp < seps.length ? seps[sp] : -1);
  const passSeps = () => { while (sp < seps.length && seps[sp] < i) sp++; };
  const popLast = (k) => {
    for (let x = open.length - 1; x >= 0; x--) if (open[x] === k) { open.splice(x, 1); return true; }
    return false;
  };
  const push = (k) => {
    if (open.length >= maxNesting) throw new Unknown('sections nested too deeply');
    open.push(k);
  };
  while (i < n) {
    passSeps();
    const c = b[i];
    if (WS[c]) { i++; continue; }
    if (c === 37) {
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
      if (i === nextSep()) throw new Unknown('a comment runs to the end of a content stream');
      continue;
    }
    if (++tokens > maxTokens) throw new Unknown('too many tokens');
    if ((tokens & 0xffff) === 0 && Date.now() > deadline) throw new Unknown('took too long');
    if (c === 40) { const st = { i }; skipString(b, st); i = st.i; nums = []; continue; }
    if (c === 60) {
      if (b[i + 1] === 60) { i += 2; nums = []; continue; }
      i++;
      while (i < n && b[i] !== 62) i++;
      if (i >= n) throw new Unknown('unterminated hex string');
      i++;
      nums = [];
      continue;
    }
    if (c === 62) { i += b[i + 1] === 62 ? 2 : 1; nums = []; continue; }
    if (c === 91 || c === 93 || c === 123 || c === 125 || c === 41) { i++; nums = []; continue; }
    const s = i;
    if (c === 47) {
      i++;
      while (i < n && REG(b[i])) i++;
      if (b[s + 1] === 65 && b[s + 2] === 112) names.add(String.fromCharCode.apply(null, b.subarray(s + 1, Math.min(i, s + 65))));
      if (i === nextSep() && REG(b[i + 1])) throw new Unknown('a name runs into the next content stream');
      nums = [];
      continue;
    }
    while (i < n && REG(b[i])) i++;
    if (i === nextSep() && REG(b[i + 1])) checkJoin(b, s, i);
    const t = String.fromCharCode.apply(null, b.subarray(s, Math.min(i, s + 32)));
    if (NUM.test(t)) { nums.push(Number(t)); if (nums.length > 6) nums.shift(); continue; }
    switch (t) {
      case 'q':
        strict++;
        lq++;
        push('q');
        cmAt[lq] = 0;
        break;
      case 'Q':
        strict--;
        if (strict < minStrict) minStrict = strict;
        if (lq > 0) { lq--; popLast('q'); }
        break;
      case 'cm':
        if (nums.length !== 6 || !nums.every(Number.isFinite)) throw new Unknown('cm without six numbers');
        if (lq > 0) cmAt[lq] = 1;
        else baseCTM = mul(nums, baseCTM);
        break;
      case 'W': case 'W*':
        if (lq === 0) baseClip = true;
        break;
      case 'gs':
        if (lq === 0) {
          // the operand is the name just before; find it
          let k = s - 1;
          while (k >= 0 && WS[b[k]]) k--;
          const e = k + 1;
          while (k >= 0 && REG(b[k])) k--;
          if (b[k] === 47) baseGs.add(String.fromCharCode.apply(null, b.subarray(k + 1, Math.min(e, k + 65))));
          else throw new Unknown('gs without a name');
        }
        break;
      case 'BT': push('T'); break;
      case 'ET': popLast('T'); break;
      case 'BMC': case 'BDC': push('M'); break;
      case 'EMC': popLast('M'); break;
      case 'BX': push('X'); break;
      case 'EX': popLast('X'); break;
      case 'BI': {
        const st = { i };
        const dict = new Map();
        for (;;) {
          skip(b, st);
          if (st.i >= n) throw new Unknown('inline image without ID');
          if (b[st.i] === 73 && b[st.i + 1] === 68 && (st.i + 2 >= n || !REG(b[st.i + 2]))) { st.i += 2; break; }
          const k = readValue(b, st, 0);
          if (!k || k.name === undefined) throw new Unknown('inline image dictionary key is not a name');
          dict.set(k.name, readValue(b, st, 0));
        }
        const start = st.i + 1; // one white-space byte after ID
        // first EI keyword after the data start, and how many there are before
        // the next BI (or the end)
        let first = -1;
        let count = 0;
        let j = start;
        for (; j + 1 < n; j++) {
          if (isEI(b, j)) { if (first < 0) first = j; count++; }
          else if (b[j] === 66 && b[j + 1] === 73 && WS[b[j - 1]] && (j + 2 >= n || !REG(b[j + 2])) && first >= 0) break;
        }
        if (first < 0) throw new Unknown('inline image without EI');
        const len = inlineLength(dict, colorSpaces);
        let end;
        if (len !== null) {
          // renderers that count bytes and renderers that look for EI must agree
          let k = start + len;
          while (k < n && WS[b[k]]) k++;
          if (k > n || !isEI(b, k) || k !== first) throw new Unknown('inline image data: its size and its first EI disagree');
          end = k;
        } else {
          if (count !== 1) throw new Unknown('inline image data of unknown size contains more than one EI');
          end = first;
        }
        for (const p of seps) if (p >= s && p < end) throw new Unknown('an inline image is split between content streams');
        i = end + 2;
        break;
      }
      default:
        // An operator not in Table A.1 outside BX/EX is an error that
        // renderers handle differently (one stops drawing the page).
        if (!OPS.has(t) && !open.includes('X')) throw new Unknown(`unknown operator ${JSON.stringify(t.slice(0, 16))}`);
        break;
    }
    nums = [];
  }
  let cmInOpenQ = false;
  for (let d = 1; d <= lq; d++) if (cmAt[d]) cmInOpenQ = true;
  // closers for sections left open, innermost first
  const close = [];
  for (let x = open.length - 1; x >= 0; x--) close.push({ q: 'Q', T: 'ET', M: 'EMC', X: 'EX' }[open[x]]);
  return {
    minStrict,
    finalStrict: strict,
    open: lq,
    close,
    sectionsOpen: open.filter((k) => k !== 'q').length,
    cmAtBase: baseCTM !== ID,
    cmInOpenQ,
    baseCTM,
    baseClip,
    baseGs: [...baseGs],
    names: [...names],
  };
}

// The page's content stream references, in order.
export async function contentRefs(d, page) {
  const cv = get(page.dict, 'Contents');
  if (cv === undefined) return [];
  if (cv.t === 'arr') return cv.v;
  if (cv.t === 'ref') {
    const r = await d.resolve(cv);
    if (r.t === 'arr') return r.v;
    return [cv];
  }
  return [];
}

// Component counts of the page's named color spaces (for inline images).
async function colorSpaceMap(d, page) {
  const m = new Map();
  const res = await d.resolve(page.resources);
  const csd = res.t === 'dict' ? await d.resolve(get(res, 'ColorSpace')) : null;
  if (!csd || csd.t !== 'dict') return m;
  for (const [k, v0] of csd.v) {
    if (m.size > 1000) break;
    const v = await d.resolve(v0);
    let c;
    if (v.t === 'name') c = CS_COMPONENTS[v.v];
    else if (v.t === 'arr' && v.v[0] && isName(v.v[0])) {
      const fam = v.v[0].v;
      if (fam === 'Indexed' || fam === 'I' || fam === 'CalGray' || fam === 'Separation') c = 1;
      else if (fam === 'CalRGB' || fam === 'Lab') c = 3;
      else if (fam === 'DeviceN') { const names = await d.resolve(v.v[1]); if (names.t === 'arr') c = names.v.length; }
      else if (fam === 'ICCBased') { const st = await d.resolve(v.v[1]); const N = st.t === 'stream' ? await d.resolve(get(st.dict, 'N')) : null; if (isInt(N)) c = N.v; }
    }
    if (c) m.set(k, c);
  }
  return m;
}

// Returns { state: 'ok' | 'fixed' | 'unknown', reason?, ...scan facts }.
// Cached per page; streams are read only when asked.
export async function contentState(d, page) {
  if (page.content) return page.content;
  const L = d.limits;
  let res;
  try {
    const refs = await contentRefs(d, page);
    const key = refs.map((r) => (r.t === 'ref' ? `${r.n} ${r.g}` : '?')).join(',') + ' | ' + (page.resources ? (page.resources.t === 'ref' ? `r${page.resources.n}` : `o${idOf(page.resources)}`) : '-');
    if (d.contentCache.has(key)) res = d.contentCache.get(key);
    else {
      if (refs.length > L.maxContentStreams) throw new Unknown('too many content streams');
      const parts = [];
      let total = 0;
      for (const r of refs) {
        const st = await d.resolve(r);
        if (st.t !== 'stream') continue; // a missing stream draws nothing
        const info = {};
        let data;
        try {
          data = await d.streamData(st, false, info, L.maxContentBytes - total);
        } catch (e) {
          if (e instanceof PdfError) throw new Unknown(e.code === 'stream-too-large' ? 'content too large' : `content stream ${r.n}: ${e.code}`);
          throw e;
        }
        if (info.incomplete) throw new Unknown(`content stream ${r.n} is damaged`);
        parts.push(data);
        total += data.length + 1; // with the line end that joins it to the next stream
        // (the line end after the last stream is not the page's: one stream of exactly the limit is read)
        if (total - 1 > L.maxContentBytes) throw new Unknown('content too large');
      }
      const all = new Uint8Array(total);
      const seps = [];
      let p = 0;
      for (const x of parts) { all.set(x, p); p += x.length; seps.push(p); all[p++] = 10; }
      seps.pop();
      const colorSpaces = await colorSpaceMap(d, page);
      const f = scan(all, { maxTokens: L.maxContentTokens, deadline: Date.now() + L.maxContentMs, maxNesting: L.maxContentNesting, seps, colorSpaces });
      if (f.minStrict < -L.maxExtraQ) throw new Unknown('too many Q without q');
      if (f.minStrict < 0) {
        if (f.baseClip) throw new Unknown('clipping path set outside q in a stream with more Q than q');
        if (!inverse(f.baseCTM)) throw new Unknown('transformation outside q cannot be undone');
        if (f.baseGs.length) {
          const rd = await d.resolve(page.resources);
          const egs = rd.t === 'dict' ? await d.resolve(get(rd, 'ExtGState')) : null;
          for (const nm of f.baseGs) {
            const g = egs && egs.t === 'dict' ? await d.resolve(egs.v.get(nm)) : null;
            if (!g || g.t !== 'dict') continue; // renderers ignore a missing ExtGState
            for (const [k, v] of g.v) {
              if (EXTGSTATE_RESET[k] === 'refuse' && !(v.t === 'name' && v.v === 'Default')) throw new Unknown(`ExtGState /${nm} sets ${k} outside q in a stream with more Q than q`);
            }
          }
        }
      }
      res = { state: f.minStrict === 0 && f.finalStrict === 0 && f.sectionsOpen === 0 ? 'ok' : 'fixed', ...f };
      d.contentCache.set(key, res);
    }
  } catch (e) {
    if (e instanceof PdfError) res = { state: 'unknown', reason: `content: ${e.code}` };
    else if (e instanceof Unknown) res = { state: 'unknown', reason: e.reason };
    else throw e;
  }
  page.content = res;
  return res;
}
