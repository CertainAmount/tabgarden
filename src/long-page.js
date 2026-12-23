// Split Long PDF Page: cuts a page that is taller than the chosen paper (a web page saved as one long page, a full-page
// screenshot, a receipt) into pages of that paper, without drawing anything again. No browser APIs here, so tests and
// research scripts run it in Node; the page script renders the page (PDF.js) and passes the row differences in.
//
// How a page is cut:
// 1. Where: the page is rendered once at a low resolution and every pair of neighbouring pixel rows is compared
//    (rowDiffs). A cut may only go where several rows in a row are the same (a blank strip between text lines, or
//    any band that does not change from top to bottom, such as a plain background beside a sidebar). Text lines are
//    also found in the content stream (their baselines and font sizes), and a cut never goes through one of them
//    while there is another place (planCuts). The cut is the lowest such place above the paper's height; failing
//    that, a cut that only crosses a picture or a drawing; failing that, the row that changes least from the one above
//    it, the nearest to the paper's height when rows tie (reported). The places of links, notes, marks and form fields
//    are kept out of the way in the same steps; the ones a cut goes through all the same are counted.
// 2. Pieces: piece 1 is the original page object (links to it, its tags and its place in the page tree stay);
//    pieces 2..n are new pages. Each piece draws the page's content scaled to the paper's
//    width (or not enlarged, centred), moved so its slice sits at the top, and clipped to the slice
//    (q k 0 0 k tx ty cm x y w h re W n ... Q), as page-size.js does for one page. A page turned by its /Rotate is cut
//    as it is shown: the slices run down the page as a reader sees it and each piece keeps the turn (shownFrame).
//    Pictures and drawings are not divided: every piece holds them whole and clips what lies outside its slice.
// 3. Text once: a page that only shows another part of the same content still has all of its text in the stream,
//    and readers that do not clip text to the page (PDF.js text extraction, measured 2026-11-30) would find every
//    word on every piece. So every text-showing operator belongs to the one piece its baseline falls in, and the
//    other pieces get the stream without it (Tj, TJ removed; ' and " keep their line move). The stream is split into
//    segments at the points where the owner changes, and segments are shared: a piece lists, in order, the segments
//    with their text (its own) or without (the others'). Form XObjects that hold text get copies without text, or
//    one copy per piece when their text falls on several pieces, and a piece's own list of resources names the forms it
//    draws, not the others: a page taken out of the file must not carry another piece's text in a form nobody draws
//    (2026-12-23). Marked content with /ActualText, written in place or in the /Properties list, goes with its text.
//    Removing a show does not move the text after it on the same line: Td, TD and T* start from the line matrix,
//    which a show does not change, and the shows of one line share a baseline, so they go to the same piece.
// 4. Annotations go to the piece their rectangle's centre falls in, moved with it; links and bookmarks that point
//    into the page (explicit destinations, named ones, outline items, the open action) go to the piece their
//    position falls in. An annotation the page kept outside its crop box stays out of sight (Hidden), counted.
// 5. Page labels (/PageLabels, "i, ii, 1, 2"): the pieces of page 7 are named 7, 7-2, 7-3, the other pages keep theirs.
// The second way of cutting, into a grid of equal pieces by page boxes alone, is the last part of this file.
//
// Written from PDF 32000-1:2008: 7.7.3.3 page objects, 7.8.2 content streams (a /Contents array is one stream, split
// only between tokens), 8.3.4 matrices, 8.4.4 q Q cm, 8.5.4 W n, 8.10 form XObjects (/Matrix, /Resources),
// 9.4 text objects and operators (BT ET Tm Td TD T* TL Tf Ts Tj TJ ' "; 9.4.2: Td moves from the start of the line,
// Tlm), 14.6 marked content (BDC with /ActualText, 14.9.4), 12.3.2 destinations, 12.5.2 annotations.

import { geometry, num, qBalance, PAPERS } from './page-size.js';
import { dropUnreachable } from './pdf-pages.js';

export { PAPERS };
const MM = 72 / 25.4;
export const mmToPt = (mm) => mm * MM;
export const ptToMm = (pt) => pt / MM;
// A length typed on the page (Page height, Overlap): digits with one decimal point or one decimal comma ("5,5" is 5.5).
// A comma followed by exactly three digits ("1,000") could be a thousands separator as well, and two or more commas are
// one, so both are refused with code 'comma' rather than read one way without a word (review 2026-12-17: "1,000" was
// read as 1). Returns { value } (null for an empty box) or { error: 'comma' | 'number' }.
export function readLength(text) {
  const t = String(text).trim();
  if (!t) return { value: null };
  const commas = t.split(',').length - 1;
  if (commas > 1 || (commas === 1 && /,\d{3}$/.test(t))) return { error: 'comma' };
  const d = t.replace(',', '.');
  return /^(\d+(\.\d*)?|\.\d+)$/.test(d) ? { value: Number(d) } : { error: 'number' };
}

// a page this file cannot be made to hold: 'steps' { limit } more drawing instructions than READ_MAX, forms counted each
// time they are drawn (a form that draws ten forms that draw ten ... is a small file and an endless page)
export class LongPageError extends Error { constructor(code, info = {}) { super(code); this.name = 'LongPageError'; this.code = code; this.info = info; } }
export const READ_MAX = 20000000;

// ---------- content stream tokens ----------
// One pass over the bytes: operators with the byte range of their operands, numbers parsed, names kept, strings
// and arrays and dictionaries skipped as single operands. Inline images (BI ... ID data EI) are one operator.
const isWs = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const isReg = (c) => c !== undefined && !isWs(c) && !isDelim(c);
const latin = (b, s, e) => { let t = ''; for (let i = s; i < e; i++) t += String.fromCharCode(b[i]); return t; };

export function tokenize(b) {
  const n = b.length, ops = [];
  let args = [], argStart = -1, i = 0;
  const arg = (v, s, e) => { if (argStart < 0) argStart = s; args.push({ v, s, e }); };
  const skipString = (j) => { let lvl = 1; j++; while (j < n && lvl) { const x = b[j++]; if (x === 92) j++; else if (x === 40) lvl++; else if (x === 41) lvl--; } return j; };
  const skipHex = (j) => { while (j < n && b[j] !== 62) j++; return j + 1; };
  // an array or dictionary as one operand (nested ones too)
  const skipNested = (j) => {
    let depth = 0;
    while (j < n) {
      const c = b[j];
      if (isWs(c)) { j++; continue; }
      if (c === 37) { while (j < n && b[j] !== 10 && b[j] !== 13) j++; continue; }
      if (c === 40) { j = skipString(j); continue; }
      if (c === 60 && b[j + 1] === 60) { depth++; j += 2; continue; }
      if (c === 62 && b[j + 1] === 62) { depth--; j += 2; if (!depth) return j; continue; }
      if (c === 60) { j = skipHex(j); continue; }
      if (c === 91) { depth++; j++; continue; }
      if (c === 93) { depth--; j++; if (!depth) return j; continue; }
      j++;
    }
    return j;
  };
  while (i < n) {
    const c = b[i];
    if (isWs(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    if (c === 40) { const e = skipString(i); arg({ str: true }, i, e); i = e; continue; }
    if (c === 60 && b[i + 1] === 60) { const e = skipNested(i); arg({ dict: latin(b, i, Math.min(e, i + 4096)) }, i, e); i = e; continue; }
    if (c === 60) { const e = skipHex(i); arg({ str: true }, i, e); i = e; continue; }
    if (c === 91) { const e = skipNested(i); arg({ arr: true }, i, e); i = e; continue; }
    if (c === 47) { let j = i + 1; while (j < n && isReg(b[j])) j++; const raw = latin(b, i + 1, j); arg({ name: decodeName(raw), raw }, i, j); i = j; continue; }
    if (isDelim(c)) { i++; continue; } // a stray ) ] > } : skipped
    let j = i; while (j < n && isReg(b[j])) j++;
    const word = latin(b, i, j);
    if (/^[+-]?(\d+(?:\.\d*)?|\.\d+)$/.test(word)) { arg(Number(word), i, j); i = j; continue; }
    if (word === 'true' || word === 'false' || word === 'null') { arg(word, i, j); i = j; continue; }
    let end = j;
    if (word === 'BI') { // inline image: its dictionary, ID, one white-space byte, the data up to EI
      let k = j;
      while (k < n && !(b[k] === 73 && b[k + 1] === 68 && isWs(b[k - 1]) && (isWs(b[k + 2]) || k + 2 >= n))) {
        if (b[k] === 40) k = skipString(k); else k++;
      }
      k += 3;
      while (k < n && !(b[k] === 69 && b[k + 1] === 73 && isWs(b[k - 1]) && (k + 2 >= n || isWs(b[k + 2]) || isDelim(b[k + 2])))) k++;
      end = Math.min(n, k + 2);
    }
    ops.push({ op: word, args, s: argStart < 0 ? i : argStart, e: end });
    args = []; argStart = -1; i = end;
  }
  return ops;
}
function decodeName(s) { return s.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))); }
// The key of d that a name in the instructions means (raw: as it is written after its /), or null. pdf-lib makes the keys
// of a dictionary with PDFName.of from the name as written, so the same spelling gives the same key ("/a#2341", the name
// "a#41": decoded first, PDFName.of read it as "aA", 2026-12-23); one written in two ways is found by its characters
const spelled = new WeakMap();
function keyIn(L, d, raw) {
  const same = L.PDFName.of(raw);
  if (d.has(same)) return same;
  let ix = spelled.get(d);
  if (!ix) { spelled.set(d, ix = new Map()); for (const [key] of d.entries()) { const s = key.decodeText(); for (const x of [s, decodeName(s)]) if (!ix.has(x)) ix.set(x, key); } }
  return ix.get(decodeName(raw)) || null;
}

// ---------- matrices: [a b c d e f] ----------
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const ID = [1, 0, 0, 1, 0, 0];
const ptY = (m, x, y) => m[1] * x + m[3] * y + m[5];

// ---------- reading the page: where every text show is ----------
// Returns { ops, shows, forms, plain, props, list, unread } for a stream: ops from tokenize(); for each op index that shows text, its
// place (shows: Map op index -> { lo, hi, mid, upright } in the y of the space ctm0 leads to: page user space, or the
// page as shown); for each Do of a form that holds text, forms: Map op index -> { ref, key (its name in the list), own,
// inner } with inner = the same reading of the form's own stream (own); plain: the same for a form without text; props:
// Map op index -> key of a /Properties entry with ActualText; list: the resources its names were looked up in (its own,
// else those of the stream that draws it); unread: it draws a form that was not read (too deep, itself, damaged). ActualText marked content: its BDC and EMC get the place of the first text
// shown inside (shows, mark: true). run: one for a page, { cache (stream -> its bytes and ops), steps }.
const SHOWS = new Set(['Tj', 'TJ', "'", '"']);
// the operators that take a name from the resources, with the part of the list it is in, and that name as written
const NAMED = { Do: 'XObject', scn: 'Pattern', SCN: 'Pattern', gs: 'ExtGState', Tf: 'Font', BDC: 'Properties', DP: 'Properties' };
function nameOp(o) {
  const a = o.args[o.args.length - (o.op === 'Tf' ? 2 : 1)];
  return NAMED[o.op] && (NAMED[o.op] !== 'Properties' || o.args.length > 1) && a && a.v && a.v.name !== undefined ? a.v.raw : null;
}
export function readStream(L, ctx, bytes, resources, ctm0, depth = 0, seen = new Set(), run = { cache: new Map(), steps: 0 }, tokens = null) {
  const { PDFDict, PDFName, PDFNumber, PDFArray, PDFRef } = L;
  const ops = tokens || tokenize(bytes);
  run.steps += ops.length;
  if (run.steps > READ_MAX) throw new LongPageError('steps', { limit: READ_MAX });
  const shows = new Map(), forms = new Map(), plain = new Map(), props = new Map();
  const st = { ctm: ctm0, fs: 0, rise: 0, tl: 0 };
  const stack = [];
  let tm = ID, tlm = ID;
  const marks = []; // open marked content: { at: op index of BDC/BMC, actual, first: place or null, inner: [op indexes] }
  const nums = (o, k) => o.args.length >= k && o.args.slice(-k).every((a) => typeof a.v === 'number') ? o.args.slice(-k).map((a) => a.v) : null;
  let unread = false;
  const xobj = (raw) => {
    const xo = resources instanceof PDFDict ? resources.lookup(PDFName.of('XObject')) : null, key = xo instanceof PDFDict ? keyIn(L, xo, raw) : null;
    if (!key) return null;
    const ref = xo.get(key), s = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
    return s && s.dict instanceof PDFDict && s.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Form') ? { ref, s, key } : null;
  };
  ops.forEach((o, i) => {
    let a;
    switch (o.op) {
      case 'q': stack.push({ ...st }); break;
      case 'Q': if (stack.length) Object.assign(st, stack.pop()); break;
      case 'cm': if ((a = nums(o, 6))) st.ctm = mul(a, st.ctm); break;
      case 'BT': tm = tlm = ID; break;
      case 'Tm': if ((a = nums(o, 6))) tm = tlm = a; break;
      case 'TD': if ((a = nums(o, 2))) st.tl = -a[1]; // falls through to Td
      // eslint-disable-next-line no-fallthrough
      case 'Td': if ((a = nums(o, 2))) tm = tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); break;
      case 'T*': tm = tlm = mul([1, 0, 0, 1, 0, -st.tl], tlm); break;
      case 'TL': if ((a = nums(o, 1))) st.tl = a[0]; break;
      case 'Ts': if ((a = nums(o, 1))) st.rise = a[0]; break;
      case 'Tf': if ((a = nums(o, 1))) st.fs = a[0]; break;
      case 'BDC': case 'BMC': {
        const d = o.args.find((x) => x.v && x.v.dict);
        let actual = !!(d && /\/ActualText\b/.test(d.v.dict));
        const pn = !d && o.op === 'BDC' && nameOp(o);
        if (pn) { // the property list by its name in /Properties (14.6.2)
          const pr = resources instanceof PDFDict ? resources.lookup(PDFName.of('Properties')) : null, key = pr instanceof PDFDict ? keyIn(L, pr, pn) : null, e = key && pr.lookup(key);
          if (e instanceof PDFDict && e.has(PDFName.of('ActualText'))) { actual = true; props.set(i, key); }
        }
        marks.push({ at: i, actual, first: null, inner: [] });
        break;
      }
      case 'EMC': {
        const m = marks.pop();
        if (m && m.actual && m.first) { shows.set(m.at, { ...m.first, mark: true }); shows.set(i, { ...m.first, mark: true }); for (const j of m.inner) shows.set(j, { ...m.first }); }
        break;
      }
      case 'Do': {
        const nm = nameOp(o), f = nm ? xobj(nm) : null;
        if (!f) break;
        if (depth >= 12 || (f.ref instanceof PDFRef && seen.has(f.ref.toString()))) { unread = true; break; }
        const mx = f.s.dict.lookup(PDFName.of('Matrix'));
        let fm = ID;
        if (mx instanceof PDFArray && mx.size() === 6) { const v = mx.asArray().map((x, k) => mx.lookup(k)); if (v.every((x) => x instanceof PDFNumber)) fm = v.map((x) => x.asNumber()); }
        let inner;
        try {
          const own = f.s.dict.lookup(PDFName.of('Resources'));
          const next = new Set(seen); if (f.ref instanceof PDFRef) next.add(f.ref.toString());
          let c = run.cache.get(f.s);
          if (!c) { const b = streamBytes(L, f.s); run.cache.set(f.s, c = { bytes: b, ops: tokenize(b) }); }
          inner = readStream(L, ctx, c.bytes, own instanceof PDFDict ? own : resources, mul(fm, st.ctm), depth + 1, next, run, c.ops);
        } catch (e) { if (e instanceof LongPageError) throw e; unread = true; break; }
        (inner.shows.size || inner.forms.size ? forms : plain).set(i, { ref: f.ref, key: f.key, inner, own: f.s });
        break;
      }
      default:
        if (SHOWS.has(o.op)) {
          if (o.op === "'" || o.op === '"') tm = tlm = mul([1, 0, 0, 1, 0, -st.tl], tlm);
          if (o.op === '"' && (a = nums({ args: o.args.slice(0, 2) }, 2))) { /* word and character spacing: x only */ }
          const m = mul(tm, st.ctm);
          const fs = st.fs || 1;
          // glyph space (0, -0.25 em) to (0, 0.9 em) as a stand-in for descent and ascent; mid at 0.33 em
          const y = (t) => ptY(m, 0, st.rise + t * fs);
          const lo = Math.min(y(-0.25), y(0.9)), hi = Math.max(y(-0.25), y(0.9));
          const upright = Math.abs(m[1]) <= 1e-6 * Math.abs(m[3]) + 1e-9 && Math.abs(m[2]) <= 1e-6 * Math.abs(m[0]) + 1e-9;
          const place = { lo, hi, mid: y(0.33), base: y(0), upright };
          const open = marks.findLast ? marks.findLast((x) => x.actual) : [...marks].reverse().find((x) => x.actual);
          if (open) { if (!open.first) open.first = place; open.inner.push(i); } else shows.set(i, place);
        }
    }
  });
  // an ActualText span left open at the end: its shows keep their own places
  for (const m of marks) if (m.actual) for (const j of m.inner) if (!shows.has(j)) shows.set(j, m.first);
  return { ops, shows, forms, plain, props, list: resources instanceof PDFDict ? resources : null, unread };
}

// All text places of a reading, forms included (for planCuts and tests)
export function textBoxes(r, out = []) {
  for (const p of r.shows.values()) if (!p.mark) out.push(p);
  for (const f of r.forms.values()) textBoxes(f.inner, out);
  return out;
}

export function streamBytes(L, s) {
  const { PDFRawStream, decodePDFRawStream } = L;
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (s && typeof s.getUnencodedContents === 'function') return s.getUnencodedContents();
  if (s && typeof s.getContents === 'function') return s.getContents();
  throw new Error('not a stream');
}
// a page's /Contents read as one stream (7.8.2), parts joined with a line break
export function pageBytes(L, ctx, node) {
  const { PDFArray, PDFName, PDFRef, PDFStream } = L;
  const c = node.get(PDFName.of('Contents'));
  const looked = c instanceof PDFRef ? ctx.lookup(c) : c;
  const parts = looked instanceof PDFArray ? looked.asArray().map((r) => (r instanceof PDFRef ? ctx.lookup(r) : r)) : looked instanceof PDFStream ? [looked] : [];
  const bytes = parts.map((s) => streamBytes(L, s));
  const all = new Uint8Array(bytes.reduce((t, x) => t + x.length + 1, 0));
  let at = 0; for (const x of bytes) { all.set(x, at); at += x.length; all[at++] = 10; }
  return all;
}

// ---------- where to cut ----------
// Row differences of an RGBA strip: out[r] = the largest channel difference between row r and row r + 1 (the
// first value compares prev, the last row of the strip before, with row 0). Returns a Uint8Array.
export function rowDiffs(px, w, h, prev) {
  const out = new Uint8Array(prev ? h : h - 1), W = w * 4;
  let k = 0;
  const cmp = (a, ao, b, bo) => { let m = 0; for (let x = 0; x < W; x++) { if ((x & 3) === 3) continue; const d = a[ao + x] - b[bo + x]; const v = d < 0 ? -d : d; if (v > m) { m = v; if (m === 255) break; } } return m; };
  if (prev) out[k++] = cmp(prev, 0, px, 0);
  for (let r = 0; r + 1 < h; r++) out[k++] = cmp(px, r * W, px, (r + 1) * W);
  return out;
}

// How much each row of an RGBA strip varies across its width: out[r] = the largest difference, over the colour
// channels, between the darkest and the lightest pixel of row r. A row of one even colour (0..TOL) is empty.
export function rowRanges(px, w, h) {
  const out = new Uint8Array(h), W = w * 4;
  for (let r = 0; r < h; r++) {
    let m = 0;
    for (let c = 0; c < 3 && m < 255; c++) { let lo = 255, hi = 0; for (let x = r * W + c; x < (r + 1) * W; x += 4) { const v = px[x]; if (v < lo) lo = v; if (v > hi) hi = v; } if (hi - lo > m) m = hi - lo; }
    out[r] = m;
  }
  return out;
}

// Cut places for one page. height: the page's visible height in its user units; piece: the height of one piece in
// the same units; diffs: rowDiffs over the whole page from the top, rows: their count, rpu: rows per unit; texts:
// textBoxes() in distance from the top ({ lo, hi } with lo < hi). Returns [{ at, kind }] in distance from the top,
// kind 'blank' (rows unchanged around the cut), 'picture' (no text line, but a picture or drawing changes there)
// or 'forced' (neither within the piece). uu: points per user unit (UserUnit), for the half-point margin kept around
// text lines. annots: pageAnnots() of the page; a cut that goes through some of them holds their number (annots).
// In order: (1) a pixel gap, the one nearest to the full piece height: a row of one even colour wherever it is, or
// rows alike from one to the next outside the estimated text boxes (the boxes are estimates
// (-0.25 to 0.9 em, so lines set at line-height 1.15 or closer overlap) and the pixels show the real gap (code review
// 2026-11-30: 16 px text at line-height normal, <pre>, 6 px text and banded lines were all cut at the piece height
// although each had a blank strip between lines; ranking blank strips outside the boxes first then made pieces of a
// third of a page), (2) a row outside every text line, (3) the row with the least
// change between its neighbours. A cut goes up to the middle of its strip, at most 6 pt above its lower end (not at
// the lower end itself, next to the next line).
// Within each kind the place nearest to the full piece height wins.
// Links, notes, marks and form fields (annots) are put on one piece each, so the part past a cut is lost where the sheet
// ends. A gap that misses them all comes first, as long as it leaves no more than 30% of the sheet blank (a web page's
// link can cover a whole card or column); then one that goes through a link (nothing drawn is lost, and the part of the
// link that is left still works); then a row through a picture, which both pieces show, before one through something drawn that
// would be on one piece only. With no annotation in the way the steps are the three above.
export const TOL = 6, MIN_FILL = 0.3, LINK_FILL = 0.7;
// a cut within half a point of an annotation's edge does not go through it (link boxes of neighbouring lines meet there)
const EDGE = 0.5;
export function planCuts({ height, piece, diffs, rows, rpu, texts = [], uu = 1, ranges = null, annots = [] }) {
  if (!(piece > 0) || !(height > 0)) throw new Error('bad sizes');
  // a boundary b (between rows b-1 and b) is blank when rows b-2 .. b+1 are all alike: one row of margin each side
  const blank = (b) => b >= 2 && b + 1 < rows && diffs[b - 2] <= TOL && diffs[b - 1] <= TOL && diffs[b] <= TOL;
  const change = (b) => diffs[b - 1] ?? 255; // between row b-1 and row b
  const sorted = texts.filter((t) => t.upright !== false && t.hi > 0 && t.lo < height).map((t) => [t.lo, t.hi]).sort((a, b) => a[0] - b[0]);
  // text lines merged into intervals; a cut must not fall inside one (0.5 unit of margin)
  const iv = [];
  for (const [lo, hi] of sorted) { const a = lo - 0.5 / uu, z = hi + 0.5 / uu; if (iv.length && a <= iv[iv.length - 1][1]) iv[iv.length - 1][1] = Math.max(iv[iv.length - 1][1], z); else iv.push([a, z]); }
  const within = (list) => (y) => { let lo = 0, hi = list.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m][1] <= y) lo = m + 1; else if (list[m][0] >= y) hi = m - 1; else return true; } return false; };
  const inText = within(iv);
  // the annotations' places, joined where they overlap (two that only touch leave the line between them free)
  const joined = (list) => {
    const out = [];
    for (const [a, z] of list.map((x) => [x.lo + EDGE / uu, x.hi - EDGE / uu]).filter(([a, z]) => z > a).sort((a, b) => a[0] - b[0])) { if (out.length && a < out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], z); else out.push([a, z]); }
    return out;
  };
  const inAnnot = within(joined(annots)), inDrawn = within(joined(annots.filter((x) => x.drawn)));
  const cuts = [];
  let top = 0;
  const eps = 1e-6 * height;
  while (height - top > piece + eps) {
    const target = top + piece, low = top + MIN_FILL * piece;
    const bHi = Math.min(Math.floor(target * rpu + 1e-9), rows - 1), bLo = Math.max(Math.ceil(low * rpu), 1);
    const ok = (b) => { const y = b / rpu; return y <= target && y > top; };
    // the highest boundary of the run of boundaries that pass test, going up from b (within the window)
    const runTop = (b, test) => { let t = b; while (t - 1 >= bLo && ok(t - 1) && test(t - 1)) t--; return t; };
    const up = (6 / uu) * rpu; // a cut moves up its strip by half the strip, at most 6 pt (a large blank area stays on the piece)
    const pick = (test, from = bLo) => {
      // not rounded: a one-row gap is cut through the middle of that row, half a row from each line
      for (let b = bHi; b >= from; b--) if (ok(b) && test(b)) { const m = b - Math.min((b - runTop(b, test)) / 2, up); return m / rpu; }
      return null;
    };
    // a pixel gap: next to a row of one even colour (a blank row, also the thin one between lines of 6 px text), or
    // four rows alike outside every text line (a plain band beside a sidebar). Rows alike inside a text line are not a
    // gap: the inside of a tall letter's straight stems is alike from row to row (re-check 2026-11-30: an 80 pt
    // heading of H and I was cut through its middle). The one nearest to the full piece height wins.
    const flat = (r) => !!ranges && r >= 0 && r < rows && ranges[r] <= TOL;
    const gap = (b) => flat(b - 1) || flat(b) || (blank(b) && !inText(b / rpu));
    const free = (b) => !inText(b / rpu);
    let at = null, kind = 'blank';
    if (annots.length) {
      at = pick((b) => gap(b) && !inAnnot(b / rpu), Math.max(bLo, Math.ceil((top + LINK_FILL * piece) * rpu)));
      if (at === null) at = pick((b) => gap(b) && !inDrawn(b / rpu));
      if (at === null) { at = pick((b) => free(b) && !inDrawn(b / rpu)); if (at !== null) kind = 'picture'; }
    }
    if (at === null) at = pick(gap);
    if (at === null) { at = pick(free); kind = 'picture'; }
    if (at === null) { // the least change, nearest to the full height on a tie
      kind = 'forced';
      let best = -1, cost = Infinity;
      for (let b = bHi; b >= bLo; b--) if (ok(b) && change(b) < cost) { cost = change(b); best = b; }
      at = best >= 0 ? best / rpu : target;
    }
    cuts.push({ at, kind });
    top = at;
  }
  for (const x of annots) for (const c of cutsThrough(x, cuts, uu)) c.annots = (c.annots || 0) + 1;
  return cuts;
}
// the cuts (sorted by place) that go through an annotation
function cutsThrough(x, cuts, uu) {
  const a = x.lo + EDGE / uu, z = x.hi - EDGE / uu;
  let lo = 0, hi = cuts.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cuts[m].at <= a) lo = m + 1; else hi = m; }
  let end = lo;
  while (end < cuts.length && cuts[end].at < z) end++;
  return cuts.slice(lo, end);
}

// ---------- a page as it is shown ----------
// The page's own units turned by its /Rotate so that y runs up the page as a reader sees it: to = the matrix there, and
// left, top = its left and top edge in that space; w, h = the visible width and height, in the page's own units. The
// slices of a page are named by their distance down from top, whatever the turn (PDF 32000-1 Table 30: Rotate turns the
// page clockwise when shown; the same corners as gridCells below).
export function shownFrame(g) {
  const [x0, y0, x1, y1] = g.box, w = x1 - x0, h = y1 - y0;
  switch (g.rot) {
    case 90: return { to: [0, -1, 1, 0, 0, 0], left: y0, top: -x0, w: h, h: w };
    case 180: return { to: [-1, 0, 0, -1, 0, 0], left: -x1, top: -y0, w, h };
    case 270: return { to: [0, 1, -1, 0, 0, 0], left: -y1, top: x1, w: h, h: w };
    default: return { to: ID, left: x0, top: y1, w, h };
  }
}
// a point of the page as [distance from the left, distance from the top], as shown
const shownAt = (fr, x, y) => [fr.to[0] * x + fr.to[2] * y - fr.left, fr.top - (fr.to[1] * x + fr.to[3] * y)];

// The annotations of a page that a reader sees, where they are as shown: [{ lo, hi (distance from the top), l, r (from
// the left), drawn }]. Left out: pop-ups, hidden ones, ones outside the visible box, ones without an area (a signature
// field nobody sees). drawn: anything but a link (a link only has a place to press).
export function pageAnnots(L, doc, index) {
  const { PDFArray, PDFDict, PDFName } = L, N = (s) => PDFName.of(s);
  const page = doc.getPage(index), g = geometry(L, page), fr = shownFrame(g);
  const an = page.node.lookup(N('Annots')), out = [];
  if (!(an instanceof PDFArray)) return out;
  for (let i = 0; i < an.size(); i++) {
    const a = an.lookup(i);
    if (!(a instanceof PDFDict) || a.lookup(N('Subtype')) === N('Popup') || unseen(L, a)) continue;
    const r = rectOf(L, a);
    if (!r || offBox(L, a, r, g.box) || !(r[2] > r[0] && r[3] > r[1])) continue;
    const [p, q] = [shownAt(fr, r[0], r[1]), shownAt(fr, r[2], r[3])];
    out.push({ lo: Math.max(0, Math.min(p[1], q[1])), hi: Math.min(fr.h, Math.max(p[1], q[1])), l: Math.max(0, Math.min(p[0], q[0])), r: Math.min(fr.w, Math.max(p[0], q[0])), drawn: a.lookup(N('Subtype')) !== N('Link') });
  }
  return out;
}
// an annotation's /Rect in order, or null
function rectOf(L, a) {
  const { PDFArray, PDFName, PDFNumber } = L;
  const r = a.lookup(PDFName.of('Rect'));
  if (!(r instanceof PDFArray) || r.size() !== 4) return null;
  const v = [0, 1, 2, 3].map((i) => r.lookup(i));
  if (!v.every((x) => x instanceof PDFNumber)) return null;
  const [a0, b0, a1, b1] = v.map((x) => x.asNumber());
  return [Math.min(a0, a1), Math.min(b0, b1), Math.max(a0, a1), Math.max(b0, b1)];
}
// /F (12.5.3): 2 Hidden, 32 NoView, 4 Print
const flagsOf = (L, a) => { const f = a.lookup(L.PDFName.of('F')); return f instanceof L.PDFNumber ? f.asNumber() : 0; };
const unseen = (L, a) => { const f = flagsOf(L, a); return !!(f & 2) || ((f & 32) !== 0 && !(f & 4)); };
// wholly outside the visible box, so not shown (a point or a line on its edge is inside; page-size.js dropOffBox has the
// same rule). A form field without an area draws nothing wherever it is and is not counted.
function offBox(L, a, r, box) {
  const flat = !(r[2] > r[0] && r[3] > r[1]);
  if (flat) return a.lookup(L.PDFName.of('Subtype')) !== L.PDFName.of('Widget') && !(r[0] <= box[2] && box[0] <= r[2] && r[1] <= box[3] && box[1] <= r[3]);
  return !(Math.min(r[2], box[2]) > Math.max(r[0], box[0]) && Math.min(r[3], box[3]) > Math.max(r[1], box[1]));
}

// ---------- the plan for a document ----------
// opts: { paper: 'a4' | 'letter' | 'custom', customHeight (points, custom only), noEnlarge (bool) }.
// For each page: { index, long, reason, W, H, k, height, piece, ... } where long pages get split.
// W x H: the piece's page size in points, as shown; k: points per user unit of the page (scale times UserUnit); vw x vh:
// the page as shown, in points. A page counts as long by its height as shown. reason of one that is kept: 'short', or
// 'rotated' when it is long in its own units but its /Rotate shows it lying on its side, wide and not tall.
export const pageSetup = (L, page, opts) => setupOf(geometry(L, page), opts);
function setupOf(g, opts) {
  const fr = shownFrame(g);
  const vw = fr.w * g.uu, vh = fr.h * g.uu;
  let W, H, s;
  if (opts.paper === 'custom') { W = vw; H = opts.customHeight; s = 1; } else {
    const p = PAPERS[opts.paper];
    if (!p) throw new Error('unknown paper ' + opts.paper);
    [W, H] = p; s = W / vw;
    if (opts.noEnlarge && s > 1) s = 1;
  }
  const k = s * g.uu;
  const piece = H / k; // in user units
  const height = fr.h;
  const base = { g, W, H, k, s, piece, height, vw, vh };
  // with a paper size, a page up to 1.2 times as tall as the paper is an ordinary page (an A4 page when US Letter is
  // chosen is 1.06 times as tall) and stays whole; with a custom height every taller page is cut
  const LONG = opts.paper === 'custom' ? 1.0005 : 1.2;
  if (!(height > piece * LONG)) {
    const lies = g.rot % 180 !== 0 && vw > vh && setupOf({ ...g, rot: 0 }, opts).long;
    return { ...base, long: false, reason: lies ? 'rotated' : 'short' };
  }
  return { ...base, long: true };
}

// ---------- writing the pieces ----------
const enc = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
const cat = (parts) => { const t = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { t.set(p, at); at += p.length; } return t; };

// Bytes of ops [from, to) with ops that belong to other pieces taken out. owner(i) -> piece index, -1 for every
// piece; keep: the piece being written (below 0: none, the text-free copy). formName(i) -> name of the copy of the
// form for this piece, or null. straddle(i): text of another piece that this one shows a part of. Each removed op keeps
// a space so tokens stay apart. short: also leave out text objects and groups (hollowGroups) that hold nothing for this
// piece.
function rebuild(bytes, ops, from, to, ownerOf, keep, formName, straddle = () => false, short = null) {
  const parts = [];
  let at = ops[from].s;
  // With no text kept at all (keep < 0: the copy that only draws), a text object that starts and ends inside the
  // range draws nothing any more, so BT, ET and the operators that only place text go too; the text state operators
  // stay (they may appear outside a text object, 9.3, and later text can depend on them), TD as the TL it also sets.
  const slim = new Uint8Array(to - from);
  const gone = (i) => { const g = short && short.groups.get(i); return g && g.end < to && !g.who.has(keep) ? g : null; }; // a group to leave out
  if (keep < 0 || short) {
    for (let i = from; i < to; i++) {
      const g = gone(i);
      if (g) { i = g.end; continue; }
      if (ops[i].op !== 'BT') continue;
      let j = i + 1;
      while (j < to && ops[j].op !== 'ET' && ops[j].op !== 'BT') j++;
      let kept = false; // text kept here (its own, or a line a cut goes through) needs its placement
      for (let k = i; k <= j && k < to; k++) { const w = ownerOf(k); if (w === -1 || (w !== undefined && w === keep) || straddle(k)) kept = true; }
      if (j < to && ops[j].op === 'ET' && !kept) { for (let k = i; k <= j; k++) slim[k - from] = 1; i = j; }
    }
  }
  const PLACE = new Set(['BT', 'ET', 'Tm', 'Td', 'T*']);
  // the white space before the first op of the range belongs to it
  for (let i = from; i < to; i++) {
    const o = ops[i];
    const group = gone(i);
    if (group) { parts.push(bytes.subarray(at, o.s), enc(' ')); at = ops[group.end].e; i = group.end; continue; }
    const own = ownerOf(i);
    const fname = formName ? formName(i) : null;
    if (fname) { parts.push(bytes.subarray(at, o.s), enc(` /${fname} Do `)); at = o.e; continue; }
    const thin = slim[i - from];
    if (thin && (PLACE.has(o.op) || o.op === 'TD')) {
      parts.push(bytes.subarray(at, o.s));
      const ty = o.op === 'TD' && o.args.length >= 2 && typeof o.args[o.args.length - 1].v === 'number' ? o.args[o.args.length - 1].v : null;
      parts.push(enc(ty === null ? ' ' : ` ${num(-ty)} TL `));
      at = o.e; continue;
    }
    if (own === -1 || own === keep || own === undefined) continue;
    parts.push(bytes.subarray(at, o.s));
    if (SHOWS.has(o.op) && straddle(i)) { parts.push(enc(' /Span <</ActualText ()>> BDC '), bytes.subarray(o.s, o.e), enc(' EMC ')); at = o.e; continue; }
    if (o.op === "'") parts.push(enc(thin ? ' ' : ' T* '));
    else if (o.op === '"') { const [aw, ac] = o.args; parts.push(enc(' '), bytes.subarray(aw.s, aw.e), enc(' Tw '), bytes.subarray(ac.s, ac.e), enc(thin ? ' Tc ' : ' Tc T* ')); }
    else parts.push(enc(' ')); // Tj, TJ, BDC and EMC of an ActualText span
    at = o.e;
  }
  parts.push(bytes.subarray(at, ops[to - 1].e));
  return cat(parts);
}

// The outermost q ... Q groups that draw nothing but text: what they set is taken back by their Q, so a piece that has no
// part in their text can do without the whole group. Map: op index of the q -> { end (its Q), who (the pieces) }.
// who(i) -> the pieces the text shown by op i is on. Paths may be built and used as a clip (W n), not painted.
const HOLLOW = new Set('q Q cm w J j M d ri i gs BT ET Tc Tw Tz TL Tf Tr Ts Td TD Tm T* CS cs SC SCN sc scn G g RG rg K k m l c v y h re W W* n BMC BDC EMC MP DP'.split(' '));
function hollowGroups(ops, whoOf) {
  const open = [], groups = []; // open: { at, marks (open at its q), low (the fewest open since), other (it draws something else) }
  let text = false, marks = 0;
  const top = () => open[open.length - 1];
  ops.forEach((o, i) => {
    if (o.op === 'q') { open.push({ at: i, marks, low: marks, other: text }); return; }
    if (o.op === 'Q') {
      const g = open.pop();
      if (!g) return;
      g.other ||= text;
      if (open.length) { top().low = Math.min(top().low, g.low); top().other ||= g.other; }
      if (g.other || marks !== g.marks || g.low < g.marks) return;
      while (groups.length && groups[groups.length - 1].at > g.at) groups.pop(); // the ones inside it
      groups.push({ at: g.at, end: i });
      return;
    }
    if (o.op === 'BT') text = true; else if (o.op === 'ET') text = false;
    else if (o.op === 'BMC' || o.op === 'BDC') marks++; else if (o.op === 'EMC') { marks--; if (open.length) top().low = Math.min(top().low, marks); }
    if (open.length && !HOLLOW.has(o.op) && !SHOWS.has(o.op)) top().other = true;
  });
  const out = new Map();
  for (const g of groups) { const who = new Set(); for (let i = g.at; i <= g.end; i++) for (const j of whoOf(i)) who.add(j); out.set(g.at, { end: g.end, who }); }
  return out;
}

const PAINTS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh', 'BI']);
// more owner changes than this in one page: its instructions are shared between the pieces in this many parts at most
const PARTS = 300;
// pieces times instructions up to which each piece's own copy of them is tried too (about a second of work)
const WHOLE = 5000000;

// Splits page number `index` of doc (pdf-lib) into pieces. setup: pageSetup() of it; cuts: planCuts() result.
// Returns { pieces: number, refs: [piece page refs], annotations, outside (annotations that were outside the visible box
// and stay out of sight), across (annotations a cut goes through), drawings (the page draws more than text, which every
// piece then holds whole), undivided (text that could not be given to one piece stays, out of sight, on others too:
// trimmed, strange), left ({ thumb, scale, app }: what the page had that its pieces do not get) }. The new pages
// follow it in the document. tick(done, total): called as the parts and then the pieces are written.
export function splitPage(L, doc, index, setup, cuts, tick = () => {}) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFPage, PDFRawStream } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const page = doc.getPage(index), node = page.node;
  const { g, W, H, k } = setup;
  const [x0, y0, x1, y1] = g.box;
  const fr = shownFrame(g);
  const bounds = [0, ...cuts.map((c) => c.at), fr.h]; // distances from the top, as shown
  const n = bounds.length - 1;
  const pieceAtDepth = (d) => { for (let j = 0; j < n - 1; j++) if (d < bounds[j + 1]) return j; return n - 1; };
  const pieceOfY = (y) => pieceAtDepth(fr.top - y);
  const across = pageAnnots(L, doc, index).filter((x) => cutsThrough(x, cuts, g.uu).length > 0).length;
  // resources, read through the page tree, shared by the pieces that need nothing of their own in them
  let res = node.get(N('Resources'));
  for (let d = node, i = 0; !res && d instanceof PDFDict && i < 100; d = d.lookup(N('Parent')), i++) res = d.get(N('Resources'));
  if (res instanceof PDFDict) res = ctx.register(res);
  const resDict = res instanceof PDFRef ? ctx.lookup(res) : null;

  const bytes = pageBytes(L, ctx, node);
  const run = { cache: new Map(), steps: 0 };
  const read = readStream(L, ctx, bytes, resDict, fr.to, 0, new Set(), run);
  const { ops } = read;
  const bal = qBalance(bytes);

  // owners: text shows by their place; forms by the set of pieces their text falls in
  // A line of text that a cut goes through (its estimated box crosses the cut) is drawn on every piece that shows a part
  // of it, clipped to each slice, so each piece shows its own part of it as a cut on paper would. Its text belongs to the
  // piece that holds its baseline; on the other pieces it is wrapped in marked content with an empty /ActualText (14.9.4),
  // so a reader that takes ActualText reads it there as nothing. (Fact check 2026-11-30: given to one piece by its
  // middle, the baseline sat outside that piece and Poppler and PDF.js dropped the text, 16,280 -> 16,218
  // characters; kept as text on every piece, Poppler read a line twice.)
  // only cuts that did not find a blank strip: at a blank strip the pixels show no letter crossing, though the
  // estimated boxes of close lines may overlap it (code review 2026-11-30)
  const cutYs = cuts.filter((c) => c.kind !== 'blank').map((c) => fr.top - c.at);
  const crosses = (p) => cutYs.some((y) => p.lo < y && y < p.hi);
  const ownerOfPlace = (p) => pieceOfY(crosses(p) ? p.base : p.mid);
  // the pieces that show a part of such a line: its box and half its height more on both sides (the box is an estimate);
  // text that is turned or slanted has no box to go by, so every piece keeps it (undivided: so the result says)
  let undivided = false;
  const reach = (p) => { if (!p.upright) { undivided = true; return [0, n - 1]; } const m = (p.hi - p.lo) / 2; return [pieceOfY(p.hi + m), pieceOfY(p.lo - m)]; };
  const partOn = (p, j) => { if (!crosses(p)) return false; const [a, b] = reach(p); return j >= a && j <= b; };
  // the pieces that show text at place p: its own, and those that show a part of a line a cut goes through
  const placed = (p) => { const own = ownerOfPlace(p); if (!crosses(p)) return [own]; const [a, b] = reach(p), out = new Set([own]); for (let j = a; j <= b; j++) out.add(j); return [...out]; };
  const owner = new Array(ops.length);
  for (const [i, p] of read.shows) owner[i] = ownerOfPlace(p);
  // of a form (or the page), by its reading: the pieces its text belongs to, and with the ones that show a part of it
  const whos = new Map();
  const who = (r) => {
    let w = whos.get(r);
    if (w) return w;
    w = { owners: new Set(), touch: new Set() };
    for (const p of r.shows.values()) { w.owners.add(ownerOfPlace(p)); if (crosses(p)) { const [a, b] = reach(p); for (let j = a; j <= b; j++) w.touch.add(j); } }
    for (const f of r.forms.values()) { const v = who(f.inner); v.owners.forEach((j) => w.owners.add(j)); v.touch.forEach((j) => w.touch.add(j)); }
    w.owners.forEach((j) => w.touch.add(j));
    whos.set(r, w);
    return w;
  };

  // ---------- what a piece may name in its resources ----------
  // Some files give the page and everything in it one common list of resources, so whatever a piece names there would
  // bring every form in the list, text and all, into a file made from that piece. So a list is kept as it is only when
  // each form in it is drawn by the stream it belongs to; else the stream gets a copy of it without the others, and
  // without the ActualText of text it does not show. The same for what a list leads to: the lists of the forms it names,
  // of tile patterns, of soft masks and of fonts whose letters are drawn by streams (Type 3).
  // Only what is certainly not used is left out: a stream without a list of its own, or with one that lacks a name it
  // uses, is drawn with the names of the streams around it (readers differ in how far out they look), so every list
  // around it keeps those names (2026-12-23: a form whose list lacked the form it draws came out empty). Text that stays
  // on a piece it does not belong to for that reason is said (undivided).
  const PARTS_OF = ['XObject', 'Pattern', 'ExtGState', 'Font', 'Properties'], OTHERS = ['Pattern', 'ExtGState', 'Font'];
  const dictOf = (v) => { const o = v instanceof PDFRef ? ctx.lookup(v) : v; return o instanceof PDFDict ? o : o && o.dict instanceof PDFDict ? o.dict : null; };
  const isForm = (v) => { const d = dictOf(v); return !!d && d.lookup(N('Subtype')) === N('Form'); };
  const listOf = (own) => { const rd = dictOf(own).lookup(N('Resources')); return rd instanceof PDFDict ? rd : null; };
  const partOf = (list, key) => { const d = list && list.lookup(N(key)); return d instanceof PDFDict ? d : null; };
  // the names (as written) that instructions use, by part of the list; the keys of a list that names mean
  const used = new Map();
  const usedBy = (list) => {
    let u = used.get(list);
    if (!u) { used.set(list, u = Object.fromEntries(PARTS_OF.map((key) => [key, new Set()]))); for (const o of list) { const nm = NAMED[o.op] && nameOp(o); if (nm) u[NAMED[o.op]].add(nm); } }
    return u;
  };
  const keysIn = (list, key, names, out = new Set()) => { const d = partOf(list, key); if (d) for (const nm of names) { const k1 = keyIn(L, d, nm); if (k1) out.add(k1); } return out; };
  // an entry of a list, other than a form, that has instructions: a tile pattern, a soft mask, a font of drawn letters.
  // { of (the entry), own (the pattern, the mask's form or the font), inner (the reading of its instructions; null: they
  // cannot be read), bare (no list of its own: it is left as it is, and so are the names it uses) }, else null
  const holders = new Map();
  const holderOf = (v, list) => {
    const o = v instanceof PDFRef ? ctx.lookup(v) : v, d = dictOf(o);
    if (!d) return null;
    if (!holders.has(o)) holders.set(o, new Map());
    const mask = d.lookup(N('SMask')), g = mask instanceof PDFDict ? mask.lookup(N('G')) : null, letters = d.lookup(N('CharProcs'));
    const own = g && dictOf(g) ? g : letters instanceof PDFDict || (d !== o && d.has(N('PatternType'))) ? o : null;
    const bare = own && !listOf(own), known = holders.get(o), at = bare ? list : null;
    if (known.has(at)) return known.get(at);
    let h = null;
    if (own) {
      h = { of: o, own, inner: null, bare };
      try {
        const parts = (letters instanceof PDFDict ? letters.entries().map(([name]) => letters.lookup(name)) : [own]).flatMap((s) => [streamBytes(L, s), enc('\n')]);
        h.inner = readStream(L, ctx, cat(parts), listOf(own) || list, ID, 0, new Set(), run);
      } catch (e) { if (e instanceof LongPageError) throw e; } // (one that cannot be unpacked stays as it is)
    }
    known.set(at, h);
    return h;
  };
  // the streams of such an entry, and those of the list a font of drawn letters has
  const holderAt = (v) => {
    const o = v instanceof PDFRef ? ctx.lookup(v) : v, d = dictOf(o);
    if (!d) return null;
    const mask = d.lookup(N('SMask')), letters = d.lookup(N('CharProcs')), rd = d.lookup(N('Resources'));
    if (mask instanceof PDFDict) return [mask.get(N('G'))];
    if (letters instanceof PDFDict) return [...letters.entries().map(([, x]) => x), ...(rd instanceof PDFDict ? streamsIn(rd) : [])];
    return d !== o && d.has(N('PatternType')) ? [v] : null;
  };
  // what is in a list, looked at once: the keys of its forms and of its ActualText entries, and its holders by part and key
  const sums = new Map();
  const sumOf = (list) => {
    let s = sums.get(list);
    if (s) return s;
    sums.set(list, s = { forms: new Set(), actual: new Set(), hold: new Map(), unclean: new Map() });
    const each = (key, f) => { const d = partOf(list, key); if (d) for (const [name, v] of d.entries()) f(name, v); };
    each('XObject', (name, v) => { if (isForm(v)) s.forms.add(name); });
    each('Properties', (name, v) => { const d = dictOf(v); if (d && d.has(N('ActualText'))) s.actual.add(name); });
    for (const key of OTHERS) { const m = new Map(); each(key, (name, v) => { const h = holderOf(v, list); if (h) m.set(name, h); }); if (m.size) s.hold.set(key, m); }
    return s;
  };
  const heldBy = (list) => [...sumOf(list).hold.values()].flatMap((m) => [...m.values()]);
  const heldNamed = (r) => OTHERS.flatMap((key) => { const m = sumOf(r.list).hold.get(key); return m ? [...keysIn(r.list, key, usedBy(r.ops)[key])].map((k1) => m.get(k1)).filter(Boolean) : []; });
  // the names that streams drawn by this one may look up in its list, or further out: { all (one of them could not be
  // read, so any name may be), and by part }. bare: the reading is of a holder without a list
  const needs = new Map();
  const needOf = (r, bare = false) => {
    let w = needs.get(r);
    if (w) return w;
    needs.set(r, w = { all: r.unread, ...Object.fromEntries(PARTS_OF.map((key) => [key, new Set()])) });
    const s = sumOf(r.list);
    const take = (h, list) => {
      if (!h.inner) { w.all = true; return; }
      const m = needOf(h.inner, h.bare), u = usedBy(h.inner.ops);
      if (m.all) w.all = true;
      // found in its own list: it looks no further. Without one, a form that draws forms or uses ActualText entries is
      // copied (selfClean), and the copy's list names them; a holder is not
      const gone = { XObject: s.forms, Properties: s.actual };
      for (const key of PARTS_OF) for (const nm of [...u[key], ...m[key]]) { const d = partOf(list || r.list, key), k1 = d && keyIn(L, d, nm); if (!k1 || (!list && (h.bare || !gone[key] || !gone[key].has(k1)))) w[key].add(nm); }
    };
    for (const f of [...r.forms.values(), ...r.plain.values()]) take(f, listOf(f.own));
    for (const h of heldNamed(r)) if (!h.bare) take(h, listOf(h.own));
    if (!bare) for (const h of heldBy(r.list)) if (h.bare) take(h, null);
    return w;
  };
  const formsBy = (r) => new Map([...r.forms.values(), ...r.plain.values()].map((f) => [f.key, f]));
  // whether a form (or a pattern, a mask, a font) can be shared as it is: nothing in its list has to go, nor in the
  // lists that one leads to. Without a list of its own it takes that of the stream around it, so it may not draw forms:
  // the list of a piece may have lost them
  const selfClean = (h) => {
    if (h.bare || !h.inner) return true;
    const r = h.inner, s = sumOf(r.list), u = usedBy(r.ops);
    const among = (key, set, names) => { let c = 0; if (set.size) for (const k1 of keysIn(r.list, key, names)) if (set.has(k1)) c++; return c; };
    if (!listOf(h.own)) return !among('XObject', s.forms, u.XObject) && !among('Properties', s.actual, u.Properties);
    const need = needOf(r);
    return need.all || (among('XObject', s.forms, [...u.XObject, ...need.XObject]) === s.forms.size && among('Properties', s.actual, [...u.Properties, ...need.Properties]) === s.actual.size);
  };
  const clean = new Map();
  const cleanAt = (h) => { if (!clean.has(h.own)) clean.set(h.own, new Map()); return clean.get(h.own); };
  const listAt = (h) => (h.inner ? h.inner.list : null);
  const isClean = (h) => {
    const known = cleanAt(h).get(listAt(h));
    if (known !== undefined) return known;
    const seen = new Map([[h.own, new Set([listAt(h)])]]), todo = [h], all = [];
    while (todo.length) {
      const x = todo.pop(), was = cleanAt(x).get(listAt(x));
      if (was === true) continue;
      if (was === false || !selfClean(x)) { cleanAt(h).set(listAt(h), false); return false; }
      all.push(x);
      if (x.bare || !x.inner) continue;
      for (const y of [...formsBy(x.inner).values(), ...(listOf(x.own) ? heldBy(x.inner.list) : heldNamed(x.inner))]) { if (!seen.has(y.own)) seen.set(y.own, new Set()); const l = seen.get(y.own); if (!l.has(listAt(y))) { l.add(listAt(y)); todo.push(y); } }
    }
    for (const x of all) cleanAt(x).set(listAt(x), true);
    return true;
  };
  const uncleanIn = (list, key) => { const s = sumOf(list); if (!s.unclean.has(key)) s.unclean.set(key, s.hold.has(key) && [...s.hold.get(key).values()].some((h) => !isClean(h))); return s.unclean.get(key); };
  // the list of a reading, for a copy of its stream: without the forms and ActualText nobody uses there, with the clean
  // copies of what is left and the added copies of forms (key -> ref). uses, props: the keys the copy draws or uses as
  // they are, when not all of them. null: nothing to change. A part that changes is made of the names in use
  const trimmed = (r, { uses, props } = {}, added = new Map()) => {
    const base = r.list, s = sumOf(base), u = usedBy(r.ops), need = needOf(r), fs = formsBy(r), parts = new Map();
    const kept = (key, mine) => keysIn(base, key, need[key], new Set(mine));
    const make = (key, keys, f) => { const from = partOf(base, key), d = ctx.obj({}); for (const [k1] of need.all && from ? from.entries() : [...keys].map((x) => [x])) { const v = f(k1, from.get(k1)); if (v) d.set(k1, v); } parts.set(key, d); };
    const xs = kept('XObject', uses || keysIn(base, 'XObject', u.XObject));
    let drop = 0; if (!need.all && s.forms.size) { drop = s.forms.size; for (const k1 of xs) if (s.forms.has(k1)) drop--; }
    if (added.size || drop || [...xs].some((k1) => fs.has(k1) && !isClean(fs.get(k1)))) make('XObject', xs, (k1, v) => (fs.has(k1) && !isClean(fs.get(k1)) ? leanCopy(fs.get(k1)) : v));
    for (const [k1, ref] of added) parts.get('XObject').set(k1, ref);
    if (s.actual.size) {
      const all = keysIn(base, 'Properties', u.Properties), late = kept('Properties', []), mine = props || all;
      for (const k1 of late) if (s.actual.has(k1) && !mine.has(k1)) undivided = true;
      const ps = new Set([...late, ...mine, ...[...all].filter((k1) => !s.actual.has(k1))]);
      if (!need.all && [...s.actual].some((k1) => !ps.has(k1))) make('Properties', ps, (k1, v) => v);
    }
    for (const key of OTHERS) if (uncleanIn(base, key)) { const hs = s.hold.get(key); make(key, kept(key, keysIn(base, key, u[key])), (k1, v) => (hs.has(k1) && !isClean(hs.get(k1)) ? leanCopy(hs.get(k1)) : v)); }
    if (!parts.size) return null;
    const out = base ? base.clone(ctx) : ctx.obj({});
    for (const [key, d] of parts) out.set(N(key), d);
    return out;
  };
  // the list a copy names when nothing in it changes
  const asList = (list) => (list === resDict ? res : list);
  // the same form, pattern, mask or font with such a list: its instructions as they are, once for all the pieces
  const leans = new Map();
  const leanCopy = (h) => {
    const of = h.of || h.own, list = h.inner.list;
    if (!leans.has(of)) leans.set(of, new Map());
    if (leans.get(of).has(list)) return leans.get(of).get(list);
    const ref = ctx.nextRef(); leans.get(of).set(list, ref);
    const withList = (o) => { const d = dictOf(o).clone(ctx), sub = trimmed(h.inner); if (sub) d.set(N('Resources'), sub); else if (!listOf(o) && list) d.set(N('Resources'), asList(list)); return o instanceof PDFDict ? d : PDFRawStream.of(d, o.contents || o.getContents()); };
    if (of === h.own) ctx.assign(ref, withList(of));
    else { const gs = of.clone(ctx), mask = gs.lookup(N('SMask')).clone(ctx); mask.set(N('G'), ctx.register(withList(h.own))); gs.set(N('SMask'), mask); ctx.assign(ref, gs); }
    return ref;
  };

  // copies of a form that holds text, each with the text of one piece (keep; -1: none). Made once for each reading (a
  // form drawn twice has its text in two places) and piece.
  let fresh = 0;
  const nameIn = (dict) => { let nm; do nm = `TGlp${++fresh}`; while (dict && dict.has(N(nm))); return nm; };
  const xoOf = (d) => { const x = d instanceof PDFDict ? d.lookup(N('XObject')) : null; return x instanceof PDFDict ? x : null; };
  // whether piece j draws this form as it is: the only piece its text belongs to, and nothing in its list to take out
  const asIs = (f, j) => { const w = who(f.inner); return w.owners.size === 1 && w.owners.has(j) && isClean(f); };
  const variants = new Map(), divided = new Set(); // the copies: their own text is that of their piece
  // Copies are written without the groups that only hold other pieces' text: a page of 50 m drawn by one form took 20 s
  // and grew from 4.4 to 28.7 MB, 197 copies of nearly all its instructions (2026-12-23)
  const hollow = new Map();
  const onceFor = new Map(); // reading -> its Do ops, and the piece each op's text belongs to (undefined: no text)
  const onceOf = (r) => {
    let o = onceFor.get(r);
    if (!o) { onceFor.set(r, o = { does: [], owner: new Array(r.ops.length) }); r.ops.forEach((x, i) => { if (x.op === 'Do') o.does.push(i); }); for (const [i, p] of r.shows) o.owner[i] = ownerOfPlace(p); }
    return o;
  };
  const shortOf = (r) => { if (!hollow.has(r)) hollow.set(r, { groups: hollowGroups(r.ops, (i) => (r.shows.has(i) ? placed(r.shows.get(i)) : [])) }); return hollow.get(r); };
  const formCopy = (f, keep) => {
    const src = f.own, r = f.inner;
    if (!variants.has(r)) variants.set(r, new Map());
    const cache = variants.get(r);
    if (cache.has(keep)) return cache.get(keep);
    const { does, owner: owners } = onceOf(r), own = (i) => owners[i];
    const straddle = (i) => r.shows.has(i) && partOn(r.shows.get(i), keep);
    const xo = xoOf(r.list);
    const names = new Map(), uses = new Set(), added = new Map(), renamed = new Map(); // names: ref of a copy -> its name; renamed: op -> name
    does.forEach((i) => {
      const nm = nameOp(r.ops[i]), h = r.forms.get(i);
      if (!nm) return;
      if (!h || asIs(h, keep)) { keysIn(r.list, 'XObject', [nm], uses); return; }
      const ref = formCopy(h, who(h.inner).touch.has(keep) ? keep : -1);
      if (!names.has(ref)) { const c = nameIn(xo); names.set(ref, c); added.set(N(c), ref); }
      renamed.set(i, names.get(ref));
    });
    const props = new Set([...r.props].filter(([i]) => { const w = own(i); return w === undefined || w === keep; }).map(([, key]) => key));
    const out = r.ops.length ? rebuild((run.cache.get(src) || { bytes: streamBytes(L, src) }).bytes, r.ops, 0, r.ops.length, own, keep, (i) => renamed.get(i) || null, straddle, shortOf(r)) : new Uint8Array(0);
    const dict = src.dict.clone(ctx);
    for (const kk of ['Length', 'Filter', 'DecodeParms', 'DL']) dict.delete(N(kk));
    const made = ctx.flateStream(out, {});
    for (const [kk, v] of dict.entries()) made.dict.set(kk, v);
    const sub = trimmed(r, { uses, props }, added);
    if (sub) made.dict.set(N('Resources'), sub);
    else if (!listOf(src) && r.list) made.dict.set(N('Resources'), asList(r.list)); // it took the resources around it
    const ref = ctx.register(made);
    divided.add(made);
    cache.set(keep, ref);
    return ref;
  };
  // the name piece j draws for op i when it is not the one written: that of a copy (one name for each copy)
  const pageXo = xoOf(resDict), topNames = new Map(), copies = new Map(); // ref -> name, name -> ref
  const topCopy = (ref) => { if (!topNames.has(ref)) { const nm = nameIn(pageXo); topNames.set(ref, nm); copies.set(nm, ref); } return topNames.get(ref); };
  const formName = (i, j) => { const f = read.forms.get(i); return !f || asIs(f, j) ? null : topCopy(formCopy(f, who(f.inner).touch.has(j) ? j : -1)); };

  // segments: runs of ops whose text belongs to one piece (or to none); forms with text on several pieces alone
  const segs = [];
  let cur = null;
  const close = () => { if (cur) { cur.to = cur.last + 1; segs.push(cur); cur = null; } };
  for (let i = 0; i < ops.length; i++) {
    let own = owner[i];
    if (read.forms.has(i)) {
      const ps = [...who(read.forms.get(i).inner).owners];
      if (ps.length > 1) { close(); segs.push({ from: i, to: i + 1, multi: true }); continue; }
      own = ps[0];
    }
    if (own === undefined) { if (!cur) cur = { from: i, last: i, owner: -1 }; else cur.last = i; continue; }
    if (cur && cur.owner !== -1 && cur.owner !== own) close();
    if (!cur) cur = { from: i, last: i, owner: own }; else { cur.last = i; if (cur.owner === -1) cur.owner = own; }
  }
  close();
  const ownerOf = (i) => (read.forms.has(i) ? undefined : owner[i]);
  // the pieces that show text of op i (their own, or a part of a line a cut goes through)
  const none = [];
  const piecesAt = (i) => { if (read.forms.has(i)) return [...who(read.forms.get(i).inner).touch]; const p = read.shows.get(i); return p ? placed(p) : none; };
  const stream = (u8) => ctx.register(ctx.flateStream(u8, {}));
  const contents = Array.from({ length: n }, () => []);
  // the bytes of ops [from, to) for piece keep (-2: for the pieces that have no text there)
  const bytesFor = (from, to, keep, short) => rebuild(bytes, ops, from, to, ownerOf, keep, (i) => formName(i, keep), (i) => keep >= 0 && read.shows.has(i) && partOn(read.shows.get(i), keep), short);
  const many = segs.length > PARTS, whole = many && n * ops.length <= WHOLE;
  // the copies of forms first, each one a counted step: on a page drawn by one form they are nearly all the work
  const ahead = [];
  for (const [i, f] of read.forms) {
    const on = who(f.inner).touch; let bare = false;
    for (let j = 0; j < n; j++) if (!asIs(f, j) && (on.has(j) || !bare)) { ahead.push([i, j]); bare ||= !on.has(j); }
  }
  const total = ahead.length + (many ? PARTS + (whole ? n : 0) : segs.length) + n;
  let step = 0;
  for (const [i, j] of ahead) { formName(i, j); tick(++step, total); }
  if (many) {
    // Text that changes hands often (columns written line by line, a producer that sorts by font): hundreds of parts for
    // each piece to list. Two other ways, of which the smaller is kept, both without the groups that only hold the
    // others' text. (Until 2026-12-23 every piece got all of the page's instructions once more: 80 pieces of an 88 KB
    // file with its lines in mixed order made 4.0 MB.)
    const groups = hollowGroups(ops, piecesAt), short = { groups };
    const way = () => ({ lists: Array.from({ length: n }, () => []), size: 0 });
    const put = (w, u8) => { const o = ctx.flateStream(u8, {}); w.size += o.getContentsSize() + 100; return o; }; // (100: about what an object takes beside its bytes)
    // one stream for each piece: small when there is little on the page but text
    const own = way(), runs = way();
    if (whole) for (let j = 0; j < n; j++) { own.lists[j].push(put(own, bytesFor(0, ops.length, j, short))); tick(++step, total); }
    // at most PARTS runs: one is written once for all the pieces that have no text in it, and once for each piece that has
    const each = Math.ceil(ops.length / PARTS), mine = Array.from({ length: n }, () => []); // runs written for this piece alone, side by side: one stream
    const flush = (j) => { if (mine[j].length) { runs.lists[j].push(put(runs, cat(mine[j]))); mine[j] = []; } };
    const inside = new Int32Array(ops.length).fill(-1); // op -> the group it lies in
    for (const [at, gr] of groups) for (let i = at + 1; i <= gr.end; i++) inside[i] = at;
    let from = 0;
    while (from < ops.length && !(whole && runs.size > own.size)) {
      let to = Math.min(ops.length, from + each);
      if (to < ops.length && inside[to] >= 0) to = inside[to] > from ? inside[to] : groups.get(inside[to]).end + 1; // not in the middle of a group
      const here = new Set(); for (let i = from; i < to; i++) for (const j of piecesAt(i)) here.add(j);
      let shared = null;
      for (let j = 0; j < n; j++) {
        if (here.has(j)) { mine[j].push(bytesFor(from, to, j, short), enc('\n')); continue; }
        if (shared === null) { const u = bytesFor(from, to, -2, short); shared = u.some((c) => !isWs(c)) ? put(runs, u) : false; }
        if (shared) { flush(j); runs.lists[j].push(shared); runs.size += 6; } // (a reference)
      }
      from = to;
      tick(Math.min(total - n, ++step), total);
    }
    for (let j = 0; j < n; j++) flush(j);
    const refsOf = new Map();
    (whole && own.size <= runs.size ? own : runs).lists.forEach((list, j) => { for (const o of list) { if (!refsOf.has(o)) refsOf.set(o, ctx.register(o)); contents[j].push(refsOf.get(o)); } });
    step = total - n;
  } else {
    for (const sg of segs) {
      if (sg.owner === -1 && !sg.multi) { const r = stream(bytes.subarray(ops[sg.from].s, ops[sg.to - 1].e)); contents.forEach((c) => c.push(r)); tick(++step, total); continue; }
      // one stream for the piece the text belongs to, one for all that show none of it, one for each that shows a part
      const here = new Set(); for (let i = sg.from; i < sg.to; i++) for (const j of piecesAt(i)) here.add(j);
      const mine = new Map();
      if (!sg.multi && sg.owner >= 0) mine.set(sg.owner, stream(bytesFor(sg.from, sg.to, sg.owner)));
      let bare = null;
      for (let j = 0; j < n; j++) {
        if (here.has(j)) { if (!mine.has(j)) mine.set(j, stream(bytesFor(sg.from, sg.to, j))); contents[j].push(mine.get(j)); } else contents[j].push(bare ||= stream(bytesFor(sg.from, sg.to, -2)));
      }
      tick(++step, total);
    }
  }

  // each piece's resources: the page's own list when nothing in it has to go, else a copy with the forms (and the
  // ActualText entries) this piece uses
  const common = new Set();
  ops.forEach((o, i) => { const nm = o.op === 'Do' && !read.forms.has(i) ? nameOp(o) : null; if (nm) keysIn(resDict, 'XObject', [nm], common); });
  const resOf = (j) => {
    if (!resDict) return res;
    const uses = new Set(common), added = new Map();
    for (const [i, f] of read.forms) { const nm = formName(i, j); if (nm) added.set(N(nm), copies.get(nm)); else uses.add(f.key); }
    const props = new Set([...read.props].filter(([i]) => owner[i] === undefined || owner[i] === j).map(([, key]) => key));
    const own = trimmed(read, { uses, props }, added);
    return own ? ctx.register(own) : res;
  };

  // Whether a piece's list leads to text that is not the piece's: in a form that a list keeps because a stream might look
  // it up there, in a tile pattern, a soft mask or a font of drawn letters, or in one that cannot be read. (The copies of
  // forms hold the text of their piece; so do the forms drawn as they are.)
  const theirs = new Map(); // stream -> the pieces it is drawn on as it is
  const list = (r) => { for (const f of r.forms.values()) { const w = who(f.inner); if (w.owners.size === 1) { if (!theirs.has(f.own)) theirs.set(f.own, new Set()); w.owners.forEach((j) => theirs.get(f.own).add(j)); } list(f.inner); } };
  const speaks = new Map(); // stream -> whether its own instructions show text
  const shows = (s) => { if (!speaks.has(s)) { let v = true; try { const c = run.cache.get(s); v = (c ? c.ops : tokenize(streamBytes(L, s))).some((o) => SHOWS.has(o.op)); } catch { /* it cannot be read, so it may */ } speaks.set(s, v); } return speaks.get(s); };
  const leadsTo = new Map(); // list -> the streams it names, forms first
  const streamsIn = (d) => {
    if (leadsTo.has(d)) return leadsTo.get(d);
    const out = [], add = (v) => { const s = v instanceof PDFRef ? ctx.lookup(v) : v; if (s && s.dict instanceof PDFDict) out.push(s); };
    leadsTo.set(d, out);
    const x = partOf(d, 'XObject'); if (x) for (const [, v] of x.entries()) if (isForm(v)) add(v);
    for (const key of OTHERS) { const m = partOf(d, key); if (m) for (const [, v] of m.entries()) { const h = holderAt(v); if (h) h.forEach(add); } }
    return out;
  };
  const strange = (first, j) => {
    const seen = new Set(), todo = first ? [first] : [];
    while (todo.length) {
      const d = todo.pop();
      if (seen.has(d)) continue;
      seen.add(d);
      for (const s of streamsIn(d)) {
        if (seen.has(s)) continue;
        seen.add(s);
        if (!divided.has(s) && !(theirs.has(s) && theirs.get(s).has(j)) && shows(s)) return true;
        const own = s.dict.lookup(N('Resources')); if (own instanceof PDFDict) todo.push(own);
      }
    }
    return false;
  };

  // the pieces' pages: piece 0 is the original page object
  // after the stream the depth is 1 (our q) + excess (the q added for stray Q) + its own end depth, which qBalance
  // gives as open - excess: so 1 + open Q close it
  const post = stream(enc('\n' + 'Q\n'.repeat(1 + bal.open)));
  const mats = [];
  const refs = [page.ref];
  const pagesOut = [page];
  for (let j = 1; j < n; j++) {
    const np = PDFPage.create(doc);
    doc.insertPage(index + j, np);
    pagesOut.push(np); refs.push(np.ref);
  }
  const lists = [];
  for (let j = 0; j < n; j++) {
    // where the slice goes on its sheet, and the slice itself, in the page's own units. The sheet keeps the page's turn,
    // so a sheet W × H as shown is H × W in the units of a page lying on its side, and the content is only scaled and
    // moved: annotations, which are drawn turned with the page, stay as they were.
    const a = bounds[j], b = bounds[j + 1], side = (W - k * fr.w) / 2;
    let tx, ty, clip;
    if (g.rot === 90) { tx = -k * (x0 + a); ty = side - k * y0; clip = [x0 + a, y0, b - a, y1 - y0]; }
    else if (g.rot === 180) { tx = W - side - k * x1; ty = -k * (y0 + a); clip = [x0, y0 + a, x1 - x0, b - a]; }
    else if (g.rot === 270) { tx = H - k * (x1 - a); ty = W - side - k * y1; clip = [x1 - b, y0, b - a, y1 - y0]; }
    else { const top = y1 - a, bot = y1 - b; tx = side - k * x0; ty = H - k * top; clip = [x0, bot, x1 - x0, top - bot]; }
    mats.push({ k, tx, ty, from: a, box: [clip[0], clip[1], clip[0] + clip[2], clip[1] + clip[3]] });
    const pre = stream(enc(`q ${num(k)} 0 0 ${num(k)} ${num(tx)} ${num(ty)} cm ${clip.map(num).join(' ')} re W n\n` + 'q\n'.repeat(bal.excess)));
    const pn = pagesOut[j].node;
    pn.set(N('Contents'), ctx.obj([pre, ...contents[j], post]));
    pn.set(N('MediaBox'), ctx.obj(g.rot % 180 ? [0, 0, H, W] : [0, 0, W, H]));
    for (const bx of ['CropBox', 'TrimBox', 'BleedBox', 'ArtBox', 'UserUnit']) pn.delete(N(bx));
    lists.push(resOf(j));
    if (lists[j]) pn.set(N('Resources'), lists[j]);
    if (j > 0) {
      for (const key of ['Group', 'Tabs']) { const v = node.get(N(key)); if (v !== undefined) pn.set(N(key), v); }
      if (g.rot) pn.set(N('Rotate'), PDFNumber.of(g.rot));
      // a page tree node above the new page could hand down a turn; this page has none
      else for (let d = pn.lookup(N('Parent')), i = 0; d instanceof PDFDict && i < 100; d = d.lookup(N('Parent')), i++) { const r = d.lookup(N('Rotate')); if (r instanceof PDFNumber && r.asNumber() % 360) { pn.set(N('Rotate'), PDFNumber.of(0)); break; } }
    }
    tick(++step, total);
  }
  // Patterns used on the page itself are placed in the page's default space (8.7.2: the pattern matrix maps pattern
  // space to the default coordinate space of the page), not in the space our q ... cm sets up, so a gradient fill
  // stayed where it was on the long page and each piece showed a far part of it (2026-11-30, c01: the pictures'
  // gradients came out as flat colour, ink 0.80). Each piece gets its own resources with copies of those patterns
  // whose matrix includes the piece's matrix. Patterns used inside form XObjects follow the form and need nothing.
  if (resDict && resDict.lookup(N('Pattern')) instanceof PDFDict) {
    for (let j = 0; j < n; j++) {
      const p = mats[j], T = [p.k, 0, 0, p.k, p.tx, p.ty], list = ctx.lookup(lists[j]), pats = list.lookup(N('Pattern'));
      if (!pats.entries().length) continue;
      const pd = ctx.obj({});
      for (const [name, v] of pats.entries()) {
        const o = v instanceof PDFRef ? ctx.lookup(v) : v;
        const dict = o instanceof PDFDict ? o : o && o.dict;
        if (!(dict instanceof PDFDict)) { pd.set(name, v); continue; }
        const mx = dict.lookup(N('Matrix'));
        let M = [1, 0, 0, 1, 0, 0];
        if (mx instanceof PDFArray && mx.size() === 6) { const a = [0, 1, 2, 3, 4, 5].map((i) => mx.lookup(i)); if (a.every((x) => x instanceof PDFNumber)) M = a.map((x) => x.asNumber()); }
        const nd = dict.clone(ctx);
        nd.set(N('Matrix'), ctx.obj(mul(M, T)));
        pd.set(name, ctx.register(o instanceof PDFDict ? nd : L.PDFRawStream.of(nd, o.contents || o.getContents())));
      }
      const own = list.clone(ctx);
      own.set(N('Pattern'), pd);
      pagesOut[j].node.set(N('Resources'), ctx.register(own));
    }
  }
  list(read);
  if (!undivided) undivided = lists.some((l, j) => l && strange(ctx.lookup(l), j));
  const moved = moveAnnotations(L, doc, node, pagesOut, mats, (x, y) => pieceAtDepth(shownAt(fr, x, y)[1]), g.box);
  moveDestinations(L, doc, page.ref, refs, mats, pieceAtDepth, g);
  // what was kept about the whole page and is wrong on a piece of it: its small picture, its measuring areas (their boxes
  // and scale), and what another program stored with it (14.5 page-piece dictionaries, which may hold all of its text)
  const left = { thumb: node.has(N('Thumb')), scale: node.has(N('VP')), app: node.has(N('PieceInfo')) };
  for (const key of ['Thumb', 'VP', 'PieceInfo']) node.delete(N(key));
  const paints = (r, seen = new Set()) => { if (seen.has(r)) return false; seen.add(r); return r.ops.some((o, i) => PAINTS.has(o.op) || (o.op === 'Do' && (r.forms.has(i) || r.plain.has(i) ? paints((r.forms.get(i) || r.plain.get(i)).inner, seen) : true))); };
  return { pieces: n, refs, annotations: moved.count, outside: moved.outside, across, drawings: paints(read), undivided, left };
}
// Annotations of the long page, each to the piece its rectangle's centre falls in (a pop-up with its note),
// with Rect, QuadPoints, Vertices, L, CL, InkList and RD moved and scaled by that piece's matrix; a link is cut to the
// slice. One that the page kept
// outside its visible box was not shown; on a sheet wider than the page it would be (2026-12-23: a note beside a cropped
// page came out in the margin), so it gets the Hidden flag, and its pop-up too. Returns { count, outside }.
function moveAnnotations(L, doc, node, pages, mats, pieceOfPoint, box) {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const an = node.lookup(N('Annots'));
  if (!(an instanceof PDFArray)) return { count: 0, outside: 0 };
  const lists = pages.map(() => []);
  const where = new Map();
  const rect = (a) => { const r = a.lookup(N('Rect')); if (!(r instanceof PDFArray) || r.size() !== 4) return null; const v = [0, 1, 2, 3].map((i) => r.lookup(i)); return v.every((x) => x instanceof PDFNumber) ? v.map((x) => x.asNumber()) : null; };
  const middle = (a) => { const r = rect(a); return r ? pieceOfPoint((r[0] + r[2]) / 2, (r[1] + r[3]) / 2) : 0; };
  const items = [];
  for (let i = 0; i < an.size(); i++) items.push([an.get(i), an.lookup(i)]);
  const hidden = new Set();
  let count = 0, outside = 0;
  for (const [, a] of items) {
    if (!(a instanceof PDFDict) || a.lookup(N('Subtype')) === N('Popup')) continue;
    where.set(a, middle(a));
    const r = rectOf(L, a);
    if (r && !hidden.has(a) && !unseen(L, a) && offBox(L, a, r, box)) { hidden.add(a); outside++; }
  }
  for (const [, a] of items) if (a instanceof PDFDict && a.lookup(N('Subtype')) === N('Popup')) { const p = a.lookup(N('Parent')); where.set(a, where.has(p) ? where.get(p) : middle(a)); if (hidden.has(p)) hidden.add(a); }
  for (const a of hidden) a.set(N('F'), PDFNumber.of(flagsOf(L, a) | 2));
  const seen = new Set();
  for (const [ref, a] of items) {
    const j = where.has(a) ? where.get(a) : 0;
    lists[j].push(ref);
    if (!(a instanceof PDFDict) || seen.has(a)) continue; // (one listed twice is moved once)
    seen.add(a);
    const p = mats[j];
    const pts = (arr) => { if (!(arr instanceof PDFArray)) return; for (let i = 0; i + 1 < arr.size(); i += 2) { const x = arr.lookup(i), y = arr.lookup(i + 1); if (x instanceof PDFNumber && y instanceof PDFNumber) { arr.set(i, PDFNumber.of(p.k * x.asNumber() + p.tx)); arr.set(i + 1, PDFNumber.of(p.k * y.asNumber() + p.ty)); } } };
    let r = rect(a);
    // a link is an area to press (with a frame around it at most), so it ends where the slice does: past the end of a
    // slice, or beside a cropped page, there is nothing to press (2026-12-23). A mark has a picture that a smaller
    // rectangle would squeeze: it keeps its size
    if (r && a.lookup(N('Subtype')) === N('Link') && !a.has(N('AP')) && !hidden.has(a)) {
      const [bx0, by0, bx1, by1] = p.box, X = (x) => Math.min(Math.max(x, bx0), bx1), Y = (y) => Math.min(Math.max(y, by0), by1), c = [X(r[0]), Y(r[1]), X(r[2]), Y(r[3])];
      if (c[0] !== c[2] && c[1] !== c[3] && c.some((v, i) => v !== r[i])) {
        r = c;
        const q = a.lookup(N('QuadPoints'));
        if (q instanceof PDFArray) for (let i = 0; i + 1 < q.size(); i += 2) { const x = q.lookup(i), y = q.lookup(i + 1); if (x instanceof PDFNumber && y instanceof PDFNumber) { q.set(i, PDFNumber.of(X(x.asNumber()))); q.set(i + 1, PDFNumber.of(Y(y.asNumber()))); } }
      }
    }
    if (r) a.set(N('Rect'), ctx.obj([p.k * r[0] + p.tx, p.k * r[1] + p.ty, p.k * r[2] + p.tx, p.k * r[3] + p.ty]));
    for (const key of ['QuadPoints', 'Vertices', 'L', 'CL']) pts(a.lookup(N(key)));
    const ink = a.lookup(N('InkList'));
    if (ink instanceof PDFArray) for (let i = 0; i < ink.size(); i++) pts(ink.lookup(i));
    const rd = a.lookup(N('RD'));
    if (rd instanceof PDFArray) for (let i = 0; i < rd.size(); i++) { const v = rd.lookup(i); if (v instanceof PDFNumber) rd.set(i, PDFNumber.of(v.asNumber() * p.k)); }
    if (j > 0 && a.has(N('P'))) a.set(N('P'), pages[j].ref);
    count++;
  }
  pages.forEach((pg, j) => { if (lists[j].length) pg.node.set(N('Annots'), ctx.obj(lists[j])); else pg.node.delete(N('Annots')); });
  return { count, outside };
}

// Destinations into the long page: [page /XYZ left top zoom], /FitH top, /FitBH top, /FitR l b r t go to the piece
// their top falls in; /Fit, /FitB and /FitV to the first piece (on a page lying on its side the page runs down along x,
// so /FitV and /FitBV name a place and /FitH does not). Found in annotations (/Dest, GoTo actions and their
// /Next chain), named destinations (/Dests, /Names /Dests), outline items and the open action.
function moveDestinations(L, doc, pageRef, refs, mats, pieceAtDepth, g) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } = L;
  const N = (n) => PDFName.of(n);
  const done = new Set(), want = pageRef.toString();
  const [x0, y0, x1, y1] = g.box, side = g.rot % 180 !== 0;
  const depth = (c) => ({ 0: y1 - c, 90: c - x0, 180: c - y0, 270: x1 - c })[g.rot];
  const dest = (d) => {
    if (!(d instanceof PDFArray) || done.has(d) || d.size() < 2) return;
    done.add(d);
    const pg = d.get(0);
    if (!(pg instanceof PDFRef) || pg.toString() !== want) return;
    const kind = d.lookup(1);
    const num = (i) => { const v = d.lookup(i); return v instanceof PDFNumber ? v.asNumber() : null; };
    let to = null; // the place's coordinate along the way down the page: y, or x on a page lying on its side
    if (kind === N('XYZ')) to = num(side ? 2 : 3); else if (kind === N('FitH') || kind === N('FitBH')) to = side ? null : num(2);
    else if (kind === N('FitV') || kind === N('FitBV')) to = side ? num(2) : null; else if (kind === N('FitR')) to = num({ 0: 5, 90: 2, 180: 3, 270: 4 }[g.rot]);
    const j = to === null ? 0 : pieceAtDepth(depth(to));
    const p = mats[j];
    const at = (i, f) => { const v = d.lookup(i); if (v instanceof PDFNumber) d.set(i, PDFNumber.of(f(v.asNumber()))); };
    // (a place above the slice, such as one above the page's top: the slice's own top)
    const start = side ? (g.rot === 90 ? x0 + p.from : x1 - p.from) : g.rot ? y0 + p.from : y1 - p.from, held = (c) => (g.rot === 0 || g.rot === 270 ? Math.min(c, start) : Math.max(c, start));
    const X = (x) => p.k * x + p.tx, Y = (y) => p.k * y + p.ty;
    const X1 = side ? (x) => X(held(x)) : X, Y1 = side ? Y : (y) => Y(held(y));
    d.set(0, refs[j]);
    if (kind === N('XYZ')) { at(2, X1); at(3, Y1); } else if (kind === N('FitH') || kind === N('FitBH')) at(2, Y1);
    else if (kind === N('FitV') || kind === N('FitBV')) at(2, X1);
    else if (kind === N('FitR')) { at(2, g.rot === 90 ? X1 : X); at(3, g.rot === 180 ? Y1 : Y); at(4, g.rot === 270 ? X1 : X); at(5, g.rot === 0 ? Y1 : Y); }
  };
  const action = (act, depth = 0) => {
    if (!(act instanceof PDFDict) || depth > 20) return;
    if (act.lookup(N('S')) === N('GoTo')) dest(act.lookup(N('D')));
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict) action(next, depth + 1);
    else if (next instanceof PDFArray) for (let i = 0; i < next.size(); i++) action(next.lookup(i), depth + 1);
  };
  const destOrDict = (v) => { if (v instanceof PDFDict) dest(v.lookup(N('D'))); else dest(v); };
  for (const page of doc.getPages()) {
    const an = page.node.Annots();
    if (an) for (let i = 0; i < an.size(); i++) { const a = an.lookup(i); if (a instanceof PDFDict) { dest(a.lookup(N('Dest'))); action(a.lookup(N('A'))); } }
  }
  const cat = doc.catalog;
  const old = cat.lookup(N('Dests'));
  if (old instanceof PDFDict) for (const [, v] of old.entries()) destOrDict(old.context.lookup(v));
  const names = cat.lookup(N('Names'));
  const seen = new Set();
  const tree = (node) => {
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size > 100000) return;
    seen.add(node);
    const ns = node.lookup(N('Names'));
    if (ns instanceof PDFArray) for (let i = 1; i < ns.size(); i += 2) destOrDict(ns.lookup(i));
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) tree(kids.lookup(i));
  };
  if (names instanceof PDFDict) tree(names.lookup(N('Dests')));
  const outl = cat.lookup(N('Outlines'));
  const walk = (item) => {
    for (let it = item; it instanceof PDFDict && !seen.has(it) && seen.size < 200000; it = it.lookup(N('Next'))) {
      seen.add(it);
      dest(it.lookup(N('Dest'))); action(it.lookup(N('A')));
      walk(it.lookup(N('First')));
    }
  };
  if (outl instanceof PDFDict) walk(outl.lookup(N('First')));
  const oa = cat.lookup(N('OpenAction'));
  if (oa instanceof PDFArray) dest(oa); else action(oa);
}

// Text places of a page in distance from the top (for planCuts), from the same reading splitPage makes
export function pageTexts(L, doc, index) {
  const { PDFDict, PDFName, PDFRef } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const page = doc.getPage(index), node = page.node;
  let res = node.get(N('Resources'));
  for (let d = node, i = 0; !res && d instanceof PDFDict && i < 100; d = d.lookup(N('Parent')), i++) res = d.get(N('Resources'));
  const rd = res instanceof PDFRef ? ctx.lookup(res) : res;
  const { to, top } = shownFrame(geometry(L, page));
  return textBoxes(readStream(L, ctx, pageBytes(L, ctx, node), rd instanceof PDFDict ? rd : null, to)).map((t) => ({ lo: top - t.hi, hi: top - t.lo, upright: t.upright }));
}
// what a cut has to look out for on a page, besides its pixels: { texts, annots }
export const pageFacts = (L, doc, index) => ({ texts: pageTexts(L, doc, index), annots: pageAnnots(L, doc, index) });

// ---------- a whole document ----------
// Plans every page: plan(L, doc, opts, raster) with raster(index, setup) -> { diffs, rows, rpu } (rows from the top
// of the visible box, rpu rows per user unit). facts(index) -> pageFacts() of the page (the page script asks its worker).
// Returns one entry per page: its setup and, for long pages, its cuts and its annotations' places.
// Pages are planned before anything changes, so the page numbers are the original ones.
export async function plan(L, doc, opts, raster, facts = (i) => pageFacts(L, doc, i)) {
  const out = [];
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const setup = pageSetup(L, pages[i], opts);
    if (!setup.long) { out.push({ index: i, setup }); continue; }
    const r = await raster(i, setup), { texts, annots } = await facts(i);
    const cuts = planCuts({ height: setup.height, piece: setup.piece, diffs: r.diffs, rows: r.rows, rpu: r.rpu, texts, uu: setup.g.uu, ranges: r.ranges || null, annots });
    out.push({ index: i, setup, cuts, annots });
  }
  return out;
}
// Splits the long pages of a plan (last first, so the earlier page numbers stay valid). Returns, in page order,
// { index, pieces, forced, picture, annotations, outside, across, drawings, undivided, left } for each split page (splitPage), and
// on the list itself labels: what relabel() did. tick(index, done, total) as splitPage works on a page.
export function apply(L, doc, planned, tick = () => {}) {
  const done = [];
  for (let k = planned.length - 1; k >= 0; k--) {
    const p = planned[k];
    if (!p.cuts) continue;
    let r;
    try { r = splitPage(L, doc, p.index, p.setup, p.cuts, (a, b) => tick(p.index, a, b)); } catch (e) { if (e instanceof LongPageError) e.info.index = p.index; throw e; }
    done.unshift({ index: p.index, pieces: r.pieces, forced: p.cuts.filter((c) => c.kind === 'forced').length, picture: p.cuts.filter((c) => c.kind === 'picture').length, annotations: r.annotations, outside: r.outside, across: r.across, drawings: r.drawings, undivided: r.undivided, left: r.left });
  }
  done.labels = done.length ? relabel(L, doc, new Map(done.map((d) => [d.index, d.pieces]))) : null;
  // the long pages' old content streams are no longer drawn by any page (each piece draws the shared parts): they,
  // and anything else nothing points at, are not written again
  if (done.length) dropUnreachable(L, doc);
  return done;
}

// ---------- page labels ----------
// /PageLabels (12.4.2): a number tree from page indices to { S style, P prefix, St first number }, each good up to the
// next. Pages that are added push the later ones on, so the ranges are written again: a page that was not cut keeps its
// label; the pieces of a cut page are its label, then the label with -2, -3 and so on ("7", "7-2", "7-3"). A page
// without a label (an empty one) leaves its pieces without one.
// relabel(L, doc, counts): counts = Map(page index before the cut -> pieces). Called after the pages are in. Returns null
// (the file has no labels, or they cannot be read: then they are left alone) or { page, label } of the first cut page.
const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
export function labelNumber(style, v) {
  if (style === 'D' || v > 100000) return style ? String(v) : ''; // (a roman number or a row of letters that long is not a label anyone reads)
  if (style === 'r' || style === 'R') { let t = '', x = v; for (const [w, s] of ROMAN) while (x >= w) { t += s; x -= w; } return style === 'R' ? t.toUpperCase() : t; }
  if (style === 'a' || style === 'A') return v < 1 ? '' : String.fromCharCode((style === 'a' ? 97 : 65) + ((v - 1) % 26)).repeat(Math.ceil(v / 26)); // a..z, then aa..zz
  return '';
}
function labelRanges(L, doc) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } = L, N = (s) => PDFName.of(s);
  const byPage = new Map(), seen = new Set(), todo = [doc.catalog.lookup(N('PageLabels'))];
  while (todo.length) {
    const node = todo.pop();
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size > 100000) continue;
    seen.add(node);
    const nums = node.lookup(N('Nums')), kids = node.lookup(N('Kids'));
    if (nums instanceof PDFArray) for (let i = 0; i + 1 < nums.size(); i += 2) {
      const at = nums.lookup(i), d = nums.lookup(i + 1);
      if (!(at instanceof PDFNumber) || !(d instanceof PDFDict) || !(at.asNumber() >= 0)) continue;
      const s = d.lookup(N('S')), p = d.lookup(N('P')), st = d.lookup(N('St'));
      let prefix = '';
      if (p instanceof PDFString || p instanceof PDFHexString) { try { prefix = p.decodeText(); } catch { prefix = ''; } }
      byPage.set(Math.floor(at.asNumber()), { style: s instanceof PDFName ? s.decodeText() : '', prefix, p, from: st instanceof PDFNumber && st.asNumber() >= 1 ? Math.floor(st.asNumber()) : 1 });
    }
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) todo.push(kids.lookup(i));
  }
  return [...byPage].map(([at, r]) => ({ at, ...r })).sort((a, b) => a.at - b.at);
}
export function relabel(L, doc, counts) {
  const { PDFName, PDFNumber, PDFHexString } = L, N = (s) => PDFName.of(s), ctx = doc.context;
  const ranges = labelRanges(L, doc);
  if (!ranges.length) return null;
  let added = 0; for (const c of counts.values()) added += c - 1;
  const old = doc.getPageCount() - added, nums = [];
  const put = (at, style, p, from) => { const d = ctx.obj({}); if (style) d.set(N('S'), N(style)); if (p) d.set(N('P'), p); if (style && from !== 1) d.set(N('St'), PDFNumber.of(from)); nums.push(PDFNumber.of(at), d); };
  let k = -1, at = 0, again = false, first = null;
  for (let i = 0; i < old; i++) {
    let r = k >= 0 ? ranges[k] : null;
    while (k + 1 < ranges.length && ranges[k + 1].at <= i) { r = ranges[++k]; again = true; }
    if (r && again) { put(at, r.style, r.p, r.from + i - r.at); again = false; }
    const c = counts.get(i) || 1;
    if (r && c > 1) {
      const label = r.prefix + labelNumber(r.style, r.from + i - r.at);
      if (label) { put(at + 1, 'D', PDFHexString.fromText(label + '-'), 2); again = true; if (!first) first = { page: i + 1, label }; }
      else if (r.style) { put(at + 1, '', null, 1); again = true; }
    }
    at += c;
  }
  doc.catalog.set(N('PageLabels'), ctx.register(ctx.obj({ Nums: nums })));
  return first || { page: 0, label: '' };
}

// ---------- cut into a grid ----------
// The page's second way of cutting: each chosen page becomes cols × rows pieces of the same size, one piece per page, in
// reading order (left to right, then top to bottom, as the page is shown). Unlike the cut by height above, a piece is
// the same page with smaller page boxes: its MediaBox and CropBox are one cell of the visible box, and its content
// stream and resources are the original's, shared, not rewritten. So nothing is scaled or moved, text stays text, the
// file grows only by the new page objects, and every piece still holds the whole page's drawing instructions: what lies
// outside its box is hidden, not taken out (said on the page; the text-once work of the cut by height is not done).
// Checked by tests/pdf-grid.mjs.
//
// Written from PDF 32000-1:2008 (the copy Adobe publishes at
// https://opensource.adobe.com/dc-acrobat-sdk-docs/pdfstandards/PDF32000_2008.pdf):
// - 7.7.3.3 page objects (Table 30): MediaBox, CropBox, Rotate (a multiple of 90, clockwise when shown), UserUnit;
//   7.7.3.4 inheritance: Resources, MediaBox, CropBox and Rotate may come from the page tree, so a new page gets them
//   written on itself (it may sit under another node of the tree).
// - 14.11.2 page boundaries: the visible region is the crop box intersected with the media box (geometry() in
//   page-size.js); TrimBox, BleedBox and ArtBox should lie inside the media box, so the pieces have none.
// - 7.9.5 rectangles: [llx lly urx ury] in any corner order (put in order by geometry()).
// - 12.5.2 annotation dictionaries: Rect in default user space, /P the page; 12.5.6.14 pop-ups and their /Parent.
// - 12.3.2.2 explicit destinations: [page /XYZ left top zoom], /FitH top, /FitBH top, /FitV left, /FitBV left,
//   /FitR left bottom right top; 12.3.2.3 named destinations; 12.3.3 outlines; 12.6.4.2 GoTo actions, /Next.

export const GRID_MAX_SIDE = 10; // pieces across and down, each 1..10
export const GRID_MAX_PIECES = 10000; // pages a saved file may get from the grid in all
export const GRID_MIN_PIECE_PT = 3; // the smallest page side PDF readers are asked to handle (PDF 32000-1 Annex C.2: 3 by 3 units)

export class GridError extends Error { constructor(code, info = {}) { super(code); this.name = 'GridError'; this.code = code; this.info = info; } }

// n + 1 edges from a to b (a may be above b): the first is a and the last is b exactly, so neighbouring cells share
// the same number and the cells cover a..b with no gap and no overlap
export function gridEdges(a, b, n) {
  const e = [a];
  for (let k = 1; k < n; k++) e.push(a + ((b - a) * k) / n);
  e.push(b);
  return e;
}

// The cells of a page, in reading order as it is shown. g: geometry() (box in the page's own units, rot 0/90/180/270).
// How the shown page maps to its own units (u to the right, v down, from the shown top left corner):
//   rot 0: u = x - x0, v = y1 - y      rot 90: u = y - y0, v = x - x0
//   rot 180: u = x1 - x, v = y - y0    rot 270: u = y1 - y, v = x1 - x
// over: the overlap, in the page's own units (0: none). Two pieces side by side, or one above the other, then share a
// strip that wide: each edge a piece shares with a neighbour moves half of it into that neighbour, and the edges on the
// outside of the visible box stay where they are, so no piece reaches past the page. gridPlan keeps over under one cell.
// Returns [{ col, row, box: [x0 y0 x1 y1], cell }]: box is the piece with its overlap, cell the same without it.
export function gridCells(g, cols, rows, over = 0) {
  const [x0, y0, x1, y1] = g.box;
  let across, down, uIsX;
  switch (g.rot) {
    case 90: across = gridEdges(y0, y1, cols); down = gridEdges(x0, x1, rows); uIsX = false; break;
    case 180: across = gridEdges(x1, x0, cols); down = gridEdges(y0, y1, rows); uIsX = true; break;
    case 270: across = gridEdges(y1, y0, cols); down = gridEdges(x1, x0, rows); uIsX = false; break;
    default: across = gridEdges(x0, x1, cols); down = gridEdges(y1, y0, rows); uIsX = true;
  }
  const rect = (ua, ub, va, vb) => { const [xa, xb, ya, yb] = uIsX ? [ua, ub, va, vb] : [va, vb, ua, ub]; return [Math.min(xa, xb), Math.min(ya, yb), Math.max(xa, xb), Math.max(ya, yb)]; };
  // edge k of n + 1 edges running from e[0] towards e[n], moved by half the overlap away from cell's own side: back for
  // the cell's first edge, on for its last; the two outer edges never move
  const half = over / 2;
  const grow = (e, k, back) => { const n = e.length - 1; if (!half || k === 0 || k === n) return e[k]; return e[k] + (back ? -1 : 1) * Math.sign(e[n] - e[0]) * half; };
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = rect(across[c], across[c + 1], down[r], down[r + 1]);
      const box = half ? rect(grow(across, c, true), grow(across, c + 1, false), grow(down, r, true), grow(down, r + 1, false)) : cell;
      out.push({ col: c, row: r, box, cell });
    }
  }
  return out;
}

// "1-3, 5, 8-" -> page indices (from 0) within [0, n), each once, in page order. Empty text: every page.
// Throws GridError 'range' { part } for a part that is not a page number or a range, 'rangeOut' { part, n } past the end.
// (The same rules as the Pages field of Split PDF, Watermark PDF and Add Page Numbers.)
export function gridPages(text, n) {
  const t = String(text || '').trim();
  if (!t) return [...Array(n).keys()];
  const on = new Set();
  for (const part of t.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; } else if (/^\d+$/.test(part)) { a = b = +part; } else throw new GridError('range', { part });
    if (a < 1 || a > b) throw new GridError('range', { part });
    if (b > n) throw new GridError('rangeOut', { part, n });
    for (let i = a; i <= b; i++) on.add(i - 1);
  }
  return [...on].sort((x, y) => x - y);
}

// The plan: for each chosen page { index, g, cells, w, h, over } with w × h the size of one cell as shown, in points,
// and over the overlap in the page's own units. opts: { cols, rows, pages: [indices], overlap: points as shown (0) }.
// Throws GridError before anything changes:
//   'one'     cols and rows are both 1 (nothing to cut)
//   'side'    cols or rows outside 1..GRID_MAX_SIDE
//   'none'    no page chosen
//   'pieces'  { got, limit } more than GRID_MAX_PIECES pieces in all
//   'small'   { page, w, h } a piece would be under GRID_MIN_PIECE_PT points on a side
//   'overlapValue' { overlap } the overlap is not a number of 0 or more
//   'overlap' { page, overlap, w, h } the overlap is as wide as a cell or wider, across (cols > 1) or down (rows > 1)
export function gridPlan(L, doc, { cols, rows, pages, overlap = 0 }) {
  if (!(Number.isInteger(cols) && Number.isInteger(rows)) || cols < 1 || rows < 1 || cols > GRID_MAX_SIDE || rows > GRID_MAX_SIDE) throw new GridError('side', { cols, rows });
  if (cols === 1 && rows === 1) throw new GridError('one');
  if (!(typeof overlap === 'number' && Number.isFinite(overlap) && overlap >= 0)) throw new GridError('overlapValue', { overlap });
  if (!pages || !pages.length) throw new GridError('none');
  const got = pages.length * cols * rows;
  if (got > GRID_MAX_PIECES) throw new GridError('pieces', { got, limit: GRID_MAX_PIECES });
  const all = doc.getPages();
  return pages.map((index) => {
    const g = geometry(L, all[index]);
    const bw = (g.box[2] - g.box[0]) * g.uu, bh = (g.box[3] - g.box[1]) * g.uu;
    const [sw, sh] = g.rot % 180 ? [bh, bw] : [bw, bh];
    const w = sw / cols, h = sh / rows;
    if (!(w >= GRID_MIN_PIECE_PT && h >= GRID_MIN_PIECE_PT)) throw new GridError('small', { page: index + 1, w, h });
    if (overlap && ((cols > 1 && overlap >= w) || (rows > 1 && overlap >= h))) throw new GridError('overlap', { page: index + 1, overlap, w, h });
    const over = overlap ? overlap / g.uu : 0;
    return { index, g, cells: gridCells(g, cols, rows, over), w, h, over };
  });
}

// a page attribute, also when it is inherited from the page tree (7.7.3.4)
function inheritedOf(L, node, key) {
  const { PDFDict, PDFName } = L;
  for (let d = node, i = 0; d instanceof PDFDict && i < 100; d = d.lookup(PDFName.of('Parent')), i++) { const v = d.get(PDFName.of(key)); if (v !== undefined) return v; }
  return undefined;
}
const inBox = (b, x, y) => (x === null || (x >= b[0] && x <= b[2])) && (y === null || (y >= b[1] && y <= b[3]));
// the first piece, in reading order, whose cell (without the overlap) holds the point (null: any value); none: the first
const pieceAt = (list, x, y) => { for (let j = 0; j < list.length; j++) if (inBox(list[j].cell, x, y)) return j; return 0; };

// Cuts the pages of a plan in doc (pdf-lib), last page first so the earlier indices stay valid. Piece 1 of each page is
// the original page object (links to it, its tags and its place in the page tree stay); pieces 2.. are new page
// objects right after it. pace(step): called once per page (src/heavy.js pacer: gives the thread back, Stop).
// Returns { pages, pieces, annotations (how many were given to a piece other than the first), across (how many lie across
// a cut: each is on one piece, cut off at its edge), thumbs (small pictures of whole pages taken out), labels (relabel) }.
export async function applyGrid(L, doc, planned, pace = async () => {}) {
  const { PDFDict, PDFName, PDFNumber, PDFArray, PDFRef, PDFPage } = L;
  const N = (s) => PDFName.of(s), ctx = doc.context;
  const moved = new Map(); // original page ref -> [{ ref, box }] in reading order, for the destinations
  let pieces = 0, annotations = 0, step = 0, crossed = 0, thumbs = 0;
  // the pages as they were, read once: doc.getPage() after insertPage() reads the whole page tree again each time
  const all = doc.getPages();
  for (let k = planned.length - 1; k >= 0; k--) {
    await pace(++step);
    const p = planned[k];
    const page = all[p.index], node = page.node;
    const res = inheritedOf(L, node, 'Resources'), rot = ctx.lookup(inheritedOf(L, node, 'Rotate'));
    const resRef = res instanceof PDFDict ? ctx.register(res) : res; // shared by every piece (a direct one is made indirect)
    if (resRef !== undefined) node.set(N('Resources'), resRef);
    const list = [{ ref: page.ref, node, box: p.cells[0].box, cell: p.cells[0].cell }];
    for (let j = 1; j < p.cells.length; j++) {
      const c = node.clone(ctx);
      // what belongs to the first piece only: its place in the tree, annotations (given out below), the thumbnail of
      // the whole page, article beads and its key into the structure tree
      for (const key of ['Parent', 'Annots', 'Thumb', 'B', 'StructParents']) c.delete(N(key));
      if (rot instanceof PDFNumber) c.set(N('Rotate'), rot);
      const ref = ctx.register(c);
      doc.insertPage(p.index + j, PDFPage.of(c, ref, doc));
      list.push({ ref, node: c, box: p.cells[j].box, cell: p.cells[j].cell });
    }
    for (const it of list) {
      it.node.set(N('MediaBox'), ctx.obj(it.box));
      it.node.set(N('CropBox'), ctx.obj(it.box));
      for (const key of ['TrimBox', 'BleedBox', 'ArtBox']) it.node.delete(N(key));
    }
    if (node.has(N('Thumb'))) { node.delete(N('Thumb')); thumbs++; } // (a picture of the whole page, wrong on a piece)
    // annotations: each to the piece whose cell (without the overlap) its rectangle's centre falls in (outside the visible
    // box: the first piece, where it was not shown either); a pop-up goes with its parent. So with an overlap an
    // annotation is still on one piece only, the same one as without: the neighbour that also shows the strip does not
    // get it. Coordinates stay: the pieces keep the page's own units.
    const an = node.lookup(N('Annots'));
    if (an instanceof PDFArray) {
      const items = [];
      for (let i = 0; i < an.size(); i++) items.push([an.get(i), an.lookup(i)]);
      const rect = (a) => { const r = a.lookup(N('Rect')); if (!(r instanceof PDFArray) || r.size() !== 4) return null; const v = [0, 1, 2, 3].map((i) => r.lookup(i)); return v.every((x) => x instanceof PDFNumber) ? v.map((x) => x.asNumber()) : null; };
      const at = (a) => { const r = rect(a); if (!r) return 0; const x = (r[0] + r[2]) / 2, y = (r[1] + r[3]) / 2; for (let j = 0; j < list.length; j++) if (inBox(list[j].cell, x, y)) return j; return 0; };
      const where = new Map();
      const isPopup = (a) => a instanceof PDFDict && a.lookup(N('Subtype')) === N('Popup');
      for (const [, a] of items) if (a instanceof PDFDict && !isPopup(a)) where.set(a, at(a));
      for (const [, a] of items) if (isPopup(a)) { const par = a.lookup(N('Parent')); where.set(a, where.has(par) ? where.get(par) : at(a)); }
      const lists = list.map(() => []);
      for (const [ref, a] of items) {
        const j = where.has(a) ? where.get(a) : 0;
        lists[j].push(ref);
        if (j > 0) { annotations++; if (a.has(N('P'))) a.set(N('P'), list[j].ref); }
        if (!(a instanceof PDFDict) || isPopup(a) || unseen(L, a)) continue;
        const r = rectOf(L, a), b = list[j].box, e = EDGE / p.g.uu, v = p.g.box;
        if (r && r[2] > r[0] && r[3] > r[1] && !offBox(L, a, r, v) && (Math.max(r[0], v[0]) < b[0] - e || Math.max(r[1], v[1]) < b[1] - e || Math.min(r[2], v[2]) > b[2] + e || Math.min(r[3], v[3]) > b[3] + e)) crossed++;
      }
      list.forEach((it, j) => { if (lists[j].length) it.node.set(N('Annots'), ctx.obj(lists[j])); else it.node.delete(N('Annots')); });
    }
    moved.set(page.ref.toString(), list);
    pieces += list.length;
  }
  if (moved.size) moveGridDestinations(L, doc, moved);
  const labels = relabel(L, doc, new Map(planned.map((p) => [p.index, p.cells.length])));
  return { pages: planned.length, pieces, annotations, across: crossed, thumbs, labels };
}

// Destinations into a cut page go to the piece whose cell (without the overlap) holds the place they name; a place left open (null, or /Fit) goes
// to the first piece in reading order that matches the rest. The numbers stay (same units on every piece).
function moveGridDestinations(L, doc, moved) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } = L;
  const N = (s) => PDFName.of(s);
  const done = new Set(), seen = new Set();
  const dest = (d) => {
    if (!(d instanceof PDFArray) || done.has(d) || d.size() < 2) return;
    done.add(d);
    const pg = d.get(0);
    const list = pg instanceof PDFRef ? moved.get(pg.toString()) : null;
    if (!list) return;
    const kind = d.lookup(1);
    const v = (i) => { const x = d.lookup(i); return x instanceof PDFNumber ? x.asNumber() : null; };
    let x = null, y = null;
    if (kind === N('XYZ')) { x = v(2); y = v(3); } else if (kind === N('FitH') || kind === N('FitBH')) y = v(2);
    else if (kind === N('FitV') || kind === N('FitBV')) x = v(2);
    else if (kind === N('FitR')) { x = v(2); y = v(5); }
    d.set(0, list[pieceAt(list, x, y)].ref);
  };
  const action = (act, depth = 0) => {
    if (!(act instanceof PDFDict) || depth > 20) return;
    if (act.lookup(N('S')) === N('GoTo')) dest(act.lookup(N('D')));
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict) action(next, depth + 1);
    else if (next instanceof PDFArray) for (let i = 0; i < next.size(); i++) action(next.lookup(i), depth + 1);
  };
  const destOrDict = (val) => { if (val instanceof PDFDict) dest(val.lookup(N('D'))); else dest(val); };
  for (const page of doc.getPages()) {
    const an = page.node.lookup(N('Annots'));
    if (an instanceof PDFArray) for (let i = 0; i < an.size(); i++) { const a = an.lookup(i); if (a instanceof PDFDict) { dest(a.lookup(N('Dest'))); action(a.lookup(N('A'))); } }
  }
  const cat = doc.catalog;
  const old = cat.lookup(N('Dests'));
  if (old instanceof PDFDict) for (const [, val] of old.entries()) destOrDict(old.context.lookup(val));
  const tree = (node) => {
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size > 100000) return;
    seen.add(node);
    const ns = node.lookup(N('Names'));
    if (ns instanceof PDFArray) for (let i = 1; i < ns.size(); i += 2) destOrDict(ns.lookup(i));
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) tree(kids.lookup(i));
  };
  const names = cat.lookup(N('Names'));
  if (names instanceof PDFDict) tree(names.lookup(N('Dests')));
  const walk = (item) => {
    for (let it = item; it instanceof PDFDict && !seen.has(it) && seen.size < 200000; it = it.lookup(N('Next'))) {
      seen.add(it);
      dest(it.lookup(N('Dest'))); action(it.lookup(N('A')));
      walk(it.lookup(N('First')));
    }
  };
  const outl = cat.lookup(N('Outlines'));
  if (outl instanceof PDFDict) walk(outl.lookup(N('First')));
  const oa = cat.lookup(N('OpenAction'));
  if (oa instanceof PDFArray) dest(oa); else action(oa);
}
