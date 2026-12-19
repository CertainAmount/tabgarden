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
//    that, a cut that only crosses a picture or a drawing; failing that, exactly at the paper's height (reported).
// 2. Pieces: piece 1 is the original page object (links to it, its tags and its place in the page tree stay);
//    pieces 2..n are new pages with the same resources. Each piece draws the page's content scaled to the paper's
//    width (or not enlarged, centred), moved so its slice sits at the top, and clipped to the slice
//    (q k 0 0 k tx ty cm x y w h re W n ... Q), as page-size.js does for one page.
// 3. Text once: a page that only shows another part of the same content still has all of its text in the stream,
//    and readers that do not clip text to the page (PDF.js text extraction, measured 2026-11-30) would find every
//    word on every piece. So every text-showing operator belongs to the one piece its baseline falls in, and the
//    other pieces get the stream without it (Tj, TJ removed; ' and " keep their line move). The stream is split into
//    segments at the points where the owner changes, and segments are shared: a piece lists, in order, the segments
//    with their text (its own) or without (the others'). Form XObjects that hold text get copies without text, or
//    one copy per piece when their text falls on several pieces. Marked content with /ActualText goes with its text.
//    Removing a show does not move the text after it on the same line: Td, TD and T* start from the line matrix,
//    which a show does not change, and the shows of one line share a baseline, so they go to the same piece.
// 4. Annotations go to the piece their rectangle's centre falls in, moved with it; links and bookmarks that point
//    into the page (explicit destinations, named ones, outline items, the open action) go to the piece their
//    position falls in.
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
    if (c === 47) { let j = i + 1; while (j < n && isReg(b[j])) j++; arg({ name: decodeName(latin(b, i + 1, j)) }, i, j); i = j; continue; }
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

// ---------- matrices: [a b c d e f] ----------
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const ID = [1, 0, 0, 1, 0, 0];
const ptY = (m, x, y) => m[1] * x + m[3] * y + m[5];

// ---------- reading the page: where every text show is ----------
// Returns { ops, shows, forms } for a stream: ops from tokenize(); for each op index that shows text, its place
// (shows: Map op index -> { lo, hi, mid, upright } in page user space y); for each Do of a form that holds text,
// forms: Map op index -> { ref, name, matrix, inner } with inner = the same reading of the form's own stream.
// ActualText marked content: its BDC and EMC get the place of the first text shown inside (shows, mark: true).
const SHOWS = new Set(['Tj', 'TJ', "'", '"']);
export function readStream(L, ctx, bytes, resources, ctm0, depth = 0, seen = new Set()) {
  const { PDFDict, PDFName, PDFNumber, PDFArray, PDFRef } = L;
  const ops = tokenize(bytes);
  const shows = new Map(), forms = new Map();
  const st = { ctm: ctm0, fs: 0, rise: 0, tl: 0 };
  const stack = [];
  let tm = ID, tlm = ID;
  const marks = []; // open marked content: { at: op index of BDC/BMC, actual, first: place or null, inner: [op indexes] }
  const nums = (o, k) => o.args.length >= k && o.args.slice(-k).every((a) => typeof a.v === 'number') ? o.args.slice(-k).map((a) => a.v) : null;
  const xobj = (name) => {
    const xo = resources instanceof PDFDict ? resources.lookup(PDFName.of('XObject')) : null;
    if (!(xo instanceof PDFDict)) return null;
    const raw = xo.get(PDFName.of(name));
    const s = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
    return s && s.dict && s.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Form') ? { ref: raw, s } : null;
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
        marks.push({ at: i, actual: !!(d && /\/ActualText\b/.test(d.v.dict)), first: null, inner: [] });
        break;
      }
      case 'EMC': {
        const m = marks.pop();
        if (m && m.actual && m.first) { shows.set(m.at, { ...m.first, mark: true }); shows.set(i, { ...m.first, mark: true }); for (const j of m.inner) shows.set(j, { ...m.first }); }
        break;
      }
      case 'Do': {
        const nm = o.args.length && o.args[o.args.length - 1].v && o.args[o.args.length - 1].v.name;
        const f = nm && depth < 12 ? xobj(nm) : null;
        if (!f || (f.ref instanceof PDFRef && seen.has(f.ref.toString()))) break;
        const mx = f.s.dict.lookup(PDFName.of('Matrix'));
        let fm = ID;
        if (mx instanceof PDFArray && mx.size() === 6) { const v = mx.asArray().map((x, k) => mx.lookup(k)); if (v.every((x) => x instanceof PDFNumber)) fm = v.map((x) => x.asNumber()); }
        let inner;
        try {
          const own = f.s.dict.lookup(PDFName.of('Resources'));
          const next = new Set(seen); if (f.ref instanceof PDFRef) next.add(f.ref.toString());
          inner = readStream(L, ctx, streamBytes(L, f.s), own instanceof PDFDict ? own : resources, mul(fm, st.ctm), depth + 1, next);
        } catch { break; }
        if (!inner.shows.size && !inner.forms.size) break;
        forms.set(i, { ref: f.ref, name: nm, inner, own: f.s });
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
  return { ops, shows, forms };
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
// text lines.
// In order: (1) a pixel gap, the one nearest to the full piece height: a row of one even colour wherever it is, or
// rows alike from one to the next outside the estimated text boxes (the boxes are estimates
// (-0.25 to 0.9 em, so lines set at line-height 1.15 or closer overlap) and the pixels show the real gap (code review
// 2026-11-30: 16 px text at line-height normal, <pre>, 6 px text and banded lines were all cut at the piece height
// although each had a blank strip between lines; ranking blank strips outside the boxes first then made pieces of a
// third of a page), (2) a row outside every text line, (3) the row with the least
// change between its neighbours. A cut goes up to the middle of its strip, at most 6 pt above its lower end (not at
// the lower end itself, next to the next line).
// Within each kind the place nearest to the full piece height wins.
export const TOL = 6, MIN_FILL = 0.3;
export function planCuts({ height, piece, diffs, rows, rpu, texts = [], uu = 1, ranges = null }) {
  if (!(piece > 0) || !(height > 0)) throw new Error('bad sizes');
  // a boundary b (between rows b-1 and b) is blank when rows b-2 .. b+1 are all alike: one row of margin each side
  const blank = (b) => b >= 2 && b + 1 < rows && diffs[b - 2] <= TOL && diffs[b - 1] <= TOL && diffs[b] <= TOL;
  const change = (b) => diffs[b - 1] ?? 255; // between row b-1 and row b
  const sorted = texts.filter((t) => t.upright !== false && t.hi > 0 && t.lo < height).map((t) => [t.lo, t.hi]).sort((a, b) => a[0] - b[0]);
  // text lines merged into intervals; a cut must not fall inside one (0.5 unit of margin)
  const iv = [];
  for (const [lo, hi] of sorted) { const a = lo - 0.5 / uu, z = hi + 0.5 / uu; if (iv.length && a <= iv[iv.length - 1][1]) iv[iv.length - 1][1] = Math.max(iv[iv.length - 1][1], z); else iv.push([a, z]); }
  const inText = (y) => { let lo = 0, hi = iv.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (iv[m][1] <= y) lo = m + 1; else if (iv[m][0] >= y) hi = m - 1; else return true; } return false; };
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
    const pick = (test) => {
      // not rounded: a one-row gap is cut through the middle of that row, half a row from each line
      for (let b = bHi; b >= bLo; b--) if (ok(b) && test(b)) { const m = b - Math.min((b - runTop(b, test)) / 2, up); return m / rpu; }
      return null;
    };
    // a pixel gap: next to a row of one even colour (a blank row, also the thin one between lines of 6 px text), or
    // four rows alike outside every text line (a plain band beside a sidebar). Rows alike inside a text line are not a
    // gap: the inside of a tall letter's straight stems is alike from row to row (re-check 2026-11-30: an 80 pt
    // heading of H and I was cut through its middle). The one nearest to the full piece height wins.
    const flat = (r) => !!ranges && r >= 0 && r < rows && ranges[r] <= TOL;
    const gap = (b) => flat(b - 1) || flat(b) || (blank(b) && !inText(b / rpu));
    let at = pick(gap), kind = 'blank';
    if (at === null) { at = pick((b) => !inText(b / rpu)); kind = 'picture'; }
    if (at === null) { // the least change, nearest to the full height on a tie
      kind = 'forced';
      let best = -1, cost = Infinity;
      for (let b = bHi; b >= bLo; b--) if (ok(b) && change(b) < cost) { cost = change(b); best = b; }
      at = best >= 0 ? best / rpu : target;
    }
    cuts.push({ at, kind });
    top = at;
  }
  return cuts;
}

// ---------- the plan for a document ----------
// opts: { paper: 'a4' | 'letter' | 'custom', customHeight (points, custom only), noEnlarge (bool) }.
// For each page: { index, long, reason, W, H, k, height, piece, ... } where long pages get split.
// W x H: the piece's page size in points; k: points per user unit of the page (scale times UserUnit).
export function pageSetup(L, page, opts) {
  const g = geometry(L, page);
  const [x0, y0, x1, y1] = g.box;
  const vw = (x1 - x0) * g.uu, vh = (y1 - y0) * g.uu;
  let W, H, s;
  if (opts.paper === 'custom') { W = vw; H = opts.customHeight; s = 1; } else {
    const p = PAPERS[opts.paper];
    if (!p) throw new Error('unknown paper ' + opts.paper);
    [W, H] = p; s = W / vw;
    if (opts.noEnlarge && s > 1) s = 1;
  }
  const k = s * g.uu;
  const piece = H / k; // in user units
  const height = y1 - y0;
  const base = { g, W, H, k, s, piece, height, vw, vh };
  if (g.rot) return { ...base, long: false, reason: 'rotated' };
  // with a paper size, a page up to 1.2 times as tall as the paper is an ordinary page (an A4 page when US Letter is
  // chosen is 1.06 times as tall) and stays whole; with a custom height every taller page is cut
  const LONG = opts.paper === 'custom' ? 1.0005 : 1.2;
  if (!(height > piece * LONG)) return { ...base, long: false, reason: 'short' };
  return { ...base, long: true };
}

// ---------- writing the pieces ----------
const enc = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
const cat = (parts) => { const t = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { t.set(p, at); at += p.length; } return t; };

// Bytes of ops [from, to) with ops that belong to other pieces taken out. owner(i) -> piece index, -1 for every
// piece; keep: the piece being written (-1: none, the text-free copy). replaceForm(i) -> name of the copy of the
// form for this piece, or null. Each removed op keeps a space so tokens stay apart.
function rebuild(bytes, ops, from, to, ownerOf, keep, formName, straddle = () => false) {
  const parts = [];
  let at = ops[from].s;
  // With no text kept at all (keep < 0: the copy that only draws), a text object that starts and ends inside the
  // range draws nothing any more, so BT, ET and the operators that only place text go too; the text state operators
  // stay (they may appear outside a text object, 9.3, and later text can depend on them), TD as the TL it also sets.
  const slim = new Uint8Array(to - from);
  if (keep < 0) {
    for (let i = from; i < to; i++) {
      if (ops[i].op !== 'BT') continue;
      let j = i + 1;
      while (j < to && ops[j].op !== 'ET' && ops[j].op !== 'BT') j++;
      let kept = false; // text kept by every piece (a line a cut goes through) needs its placement
      for (let k = i; k <= j && k < to; k++) if (ownerOf(k) === -1 || straddle(k)) kept = true;
      if (j < to && ops[j].op === 'ET' && !kept) { for (let k = i; k <= j; k++) slim[k - from] = 1; i = j; }
    }
  }
  const PLACE = new Set(['BT', 'ET', 'Tm', 'Td', 'T*']);
  // the white space before the first op of the range belongs to it
  for (let i = from; i < to; i++) {
    const o = ops[i];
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

// Splits page number `index` of doc (pdf-lib) into pieces. setup: pageSetup() of it; cuts: planCuts() result.
// Returns { pieces: number, refs: [piece page refs] }. The new pages follow it in the document.
export function splitPage(L, doc, index, setup, cuts) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFPage } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const page = doc.getPage(index), node = page.node;
  const { g, W, H, k } = setup;
  const [x0, y0, x1, y1] = g.box;
  const bounds = [0, ...cuts.map((c) => c.at), y1 - y0]; // distances from the top
  const n = bounds.length - 1;
  const pieceOfY = (y) => { const d = y1 - y; for (let j = 0; j < n - 1; j++) if (d < bounds[j + 1]) return j; return n - 1; };
  // resources, read through the page tree, shared by every piece
  let res = node.get(N('Resources'));
  for (let d = node, i = 0; !res && d instanceof PDFDict && i < 100; d = d.lookup(N('Parent')), i++) res = d.get(N('Resources'));
  if (res instanceof PDFDict) res = ctx.register(res);
  const resDict = res instanceof PDFRef ? ctx.lookup(res) : null;

  const bytes = pageBytes(L, ctx, node);
  const read = readStream(L, ctx, bytes, resDict, ID);
  const { ops } = read;
  const bal = qBalance(bytes);

  // owners: text shows by their place; forms by the set of pieces their text falls in
  // A line of text that a cut goes through (its estimated box crosses the cut) is drawn on every piece, clipped to
  // each slice, so each piece shows its own part of it as a cut on paper would. Its text belongs to the piece that
  // holds its baseline; on the other pieces it is wrapped in marked content with an empty /ActualText (14.9.4), so
  // a reader that takes ActualText reads it there as nothing. (Fact check 2026-11-30: given to one piece by its
  // middle, the baseline sat outside that piece and Poppler and PDF.js dropped the text, 16,280 -> 16,218
  // characters; kept as text on every piece, Poppler read a line twice.)
  // only cuts that did not find a blank strip: at a blank strip the pixels show no letter crossing, though the
  // estimated boxes of close lines may overlap it (code review 2026-11-30)
  const cutYs = cuts.filter((c) => c.kind !== 'blank').map((c) => y1 - c.at);
  const crosses = (p) => cutYs.some((y) => p.lo < y && y < p.hi);
  const ownerOfPlace = (p) => pieceOfY(crosses(p) ? p.base : p.mid);
  const straddleTop = (i) => read.shows.has(i) && crosses(read.shows.get(i));
  const owner = new Array(ops.length);
  for (const [i, p] of read.shows) owner[i] = ownerOfPlace(p);
  const piecesOf = (r, set = new Set()) => { for (const p of r.shows.values()) set.add(ownerOfPlace(p)); for (const f of r.forms.values()) piecesOf(f.inner, set); return set; };
  const formPieces = new Map();
  for (const [i, f] of read.forms) formPieces.set(i, [...piecesOf(f.inner)]);

  // copies of a form: keep = piece whose text stays (-1: none). Cached by form and piece.
  let fresh = 0;
  const nameIn = (dict) => { let nm; do nm = `TGlp${++fresh}`; while (dict && dict.has(N(nm))); return nm; };
  const variants = new Map(), topNames = new Map();
  const formCopy = (f, keep) => {
    // one reading per place the form is drawn (its text places depend on where), so the cache goes by reading
    if (!variants.has(f.inner)) variants.set(f.inner, new Map());
    const cache = variants.get(f.inner);
    if (cache.has(keep)) return cache.get(keep);
    const src = f.own, r = f.inner;
    const fb = streamBytes(L, src);
    const own = (i) => (r.shows.has(i) ? ownerOfPlace(r.shows.get(i)) : undefined);
    const straddle = (i) => r.shows.has(i) && crosses(r.shows.get(i));
    let subRes = src.dict.lookup(N('Resources'));
    const needCopies = [...r.forms.keys()];
    let xo = null;
    if (needCopies.length) {
      // the copy's resources: a new dictionary with a new XObject dictionary holding the inner copies' names
      const base = subRes instanceof PDFDict ? subRes : resDict;
      subRes = base ? base.clone(ctx) : ctx.obj({});
      const oldXo = subRes.lookup(N('XObject'));
      xo = oldXo instanceof PDFDict ? oldXo.clone(ctx) : ctx.obj({});
      subRes.set(N('XObject'), xo);
    }
    const inner = new Map();
    for (const i of needCopies) { const nm = nameIn(xo); xo.set(N(nm), formCopy(r.forms.get(i), keep)); inner.set(i, nm); }
    const out = r.ops.length ? rebuild(fb, r.ops, 0, r.ops.length, own, keep, (i) => inner.get(i) || null, straddle) : new Uint8Array(0);
    const dict = src.dict.clone(ctx);
    for (const kk of ['Length', 'Filter', 'DecodeParms', 'DL']) dict.delete(N(kk));
    if (needCopies.length) dict.set(N('Resources'), subRes);
    else if (!src.dict.has(N('Resources')) && resDict) dict.set(N('Resources'), res); // it took the page's resources
    const ref = ctx.register(ctx.flateStream(out, {}));
    const made = ctx.lookup(ref);
    for (const [kk, v] of dict.entries()) made.dict.set(kk, v);
    cache.set(keep, ref);
    return ref;
  };
  // names for top-level form copies, in the page's resources (shared by the pieces)
  let pageXo = null;
  const topCopy = (i, keep) => {
    if (!pageXo) {
      const x = resDict.lookup(N('XObject'));
      pageXo = x instanceof PDFDict ? x : ctx.obj({});
      if (!(x instanceof PDFDict)) resDict.set(N('XObject'), pageXo);
    }
    const key = `${i}|${keep}`;
    if (!topNames.has(key)) { const nm = nameIn(pageXo); pageXo.set(N(nm), formCopy(read.forms.get(i), keep)); topNames.set(key, nm); }
    return topNames.get(key);
  };

  // segments: runs of ops whose text belongs to one piece (or to none); forms with text on several pieces alone
  const segs = [];
  let cur = null;
  const close = () => { if (cur) { cur.to = cur.last + 1; segs.push(cur); cur = null; } };
  for (let i = 0; i < ops.length; i++) {
    let own = owner[i];
    if (read.forms.has(i)) {
      const ps = formPieces.get(i);
      if (ps.length > 1) { close(); segs.push({ from: i, to: i + 1, multi: true }); continue; }
      own = ps[0];
    }
    if (own === undefined) { if (!cur) cur = { from: i, last: i, owner: -1 }; else cur.last = i; continue; }
    if (cur && cur.owner !== -1 && cur.owner !== own) close();
    if (!cur) cur = { from: i, last: i, owner: own }; else { cur.last = i; if (cur.owner === -1) cur.owner = own; }
  }
  close();
  const ownerOf = (i) => (read.forms.has(i) ? undefined : owner[i]);
  const stream = (u8) => ctx.register(ctx.flateStream(u8, {}));
  const contents = Array.from({ length: n }, () => []);
  const MERGE = segs.length > 300; // many owner changes: one stream per piece instead of hundreds of shared parts
  const perPiece = Array.from({ length: n }, () => []);
  for (const sg of segs) {
    if (sg.multi) {
      for (let j = 0; j < n; j++) {
        const nm = topCopy(sg.from, j);
        const u = rebuild(bytes, ops, sg.from, sg.to, () => undefined, j, () => nm);
        if (MERGE) perPiece[j].push(u); else contents[j].push(stream(u));
      }
      continue;
    }
    let formsHere = false;
    for (let i = sg.from; i < sg.to && !formsHere; i++) formsHere = read.forms.has(i);
    const variant = (keep) => rebuild(bytes, ops, sg.from, sg.to, ownerOf, keep, formsHere ? (i) => (read.forms.has(i) && formPieces.get(i)[0] !== keep ? topCopy(i, -1) : null) : null, straddleTop);
    if (sg.owner === -1) {
      const u = bytes.subarray(ops[sg.from].s, ops[sg.to - 1].e);
      if (MERGE) perPiece.forEach((p) => p.push(u)); else { const r = stream(u); contents.forEach((c) => c.push(r)); }
      continue;
    }
    const full = variant(sg.owner), bare = variant(-2); // -2: no piece keeps its text
    if (MERGE) perPiece.forEach((p, j) => p.push(j === sg.owner ? full : bare));
    else { const fr = stream(full), br = stream(bare); contents.forEach((c, j) => c.push(j === sg.owner ? fr : br)); }
  }
  if (MERGE) perPiece.forEach((p, j) => { const sep = enc('\n'); contents[j] = [stream(cat(p.flatMap((u) => [u, sep])))]; });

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
  const vwUser = x1 - x0;
  for (let j = 0; j < n; j++) {
    const top = y1 - bounds[j], bot = y1 - bounds[j + 1];
    const tx = (W - k * vwUser) / 2 - k * x0, ty = H - k * top;
    mats.push({ k, tx, ty, top, bot });
    const pre = stream(enc(`q ${num(k)} 0 0 ${num(k)} ${num(tx)} ${num(ty)} cm ${num(x0)} ${num(bot)} ${num(x1 - x0)} ${num(top - bot)} re W n\n` + 'q\n'.repeat(bal.excess)));
    const pn = pagesOut[j].node;
    pn.set(N('Contents'), ctx.obj([pre, ...contents[j], post]));
    pn.set(N('MediaBox'), ctx.obj([0, 0, W, H]));
    for (const b of ['CropBox', 'TrimBox', 'BleedBox', 'ArtBox', 'UserUnit']) pn.delete(N(b));
    if (res) pn.set(N('Resources'), res);
    if (j > 0) {
      for (const key of ['Group', 'Tabs']) { const v = node.get(N(key)); if (v !== undefined) pn.set(N(key), v); }
      // a page tree node above the new page could hand down a turn; this page has none
      for (let d = pn.lookup(N('Parent')), i = 0; d instanceof PDFDict && i < 100; d = d.lookup(N('Parent')), i++) { const r = d.lookup(N('Rotate')); if (r instanceof PDFNumber && r.asNumber() % 360) { pn.set(N('Rotate'), PDFNumber.of(0)); break; } }
    }
  }
  // Patterns used on the page itself are placed in the page's default space (8.7.2: the pattern matrix maps pattern
  // space to the default coordinate space of the page), not in the space our q ... cm sets up, so a gradient fill
  // stayed where it was on the long page and each piece showed a far part of it (2026-11-30, c01: the pictures'
  // gradients came out as flat colour, ink 0.80). Each piece gets its own resources with copies of those patterns
  // whose matrix includes the piece's matrix. Patterns used inside form XObjects follow the form and need nothing.
  const pats = resDict && resDict.lookup(N('Pattern'));
  if (pats instanceof PDFDict && pats.entries().length) {
    for (let j = 0; j < n; j++) {
      const p = mats[j], T = [p.k, 0, 0, p.k, p.tx, p.ty];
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
        pd.set(name, ctx.register(o instanceof PDFDict ? nd : L.PDFRawStream.of(nd, o.contents)));
      }
      const own = resDict.clone(ctx);
      own.set(N('Pattern'), pd);
      pagesOut[j].node.set(N('Resources'), ctx.register(own));
    }
  }
  const moved = moveAnnotations(L, doc, node, pagesOut, mats, pieceOfY);
  moveDestinations(L, doc, page.ref, refs, mats, pieceOfY, x0);
  return { pieces: n, refs, annotations: moved };
}

// Annotations of the long page, each to the piece its rectangle's centre falls in (a pop-up with its note),
// with Rect, QuadPoints, Vertices, L, CL, InkList and RD moved and scaled by that piece's matrix.
function moveAnnotations(L, doc, node, pages, mats, pieceOfY) {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const an = node.lookup(N('Annots'));
  if (!(an instanceof PDFArray)) return 0;
  const lists = pages.map(() => []);
  const where = new Map();
  const rect = (a) => { const r = a.lookup(N('Rect')); if (!(r instanceof PDFArray) || r.size() !== 4) return null; const v = [0, 1, 2, 3].map((i) => r.lookup(i)); return v.every((x) => x instanceof PDFNumber) ? v.map((x) => x.asNumber()) : null; };
  const items = [];
  for (let i = 0; i < an.size(); i++) items.push([an.get(i), an.lookup(i)]);
  for (const [, a] of items) {
    if (!(a instanceof PDFDict) || a.lookup(N('Subtype')) === N('Popup')) continue;
    const r = rect(a);
    where.set(a, r ? pieceOfY((r[1] + r[3]) / 2) : 0);
  }
  for (const [, a] of items) if (a instanceof PDFDict && a.lookup(N('Subtype')) === N('Popup')) { const p = a.lookup(N('Parent')); where.set(a, where.has(p) ? where.get(p) : (rect(a) ? pieceOfY((rect(a)[1] + rect(a)[3]) / 2) : 0)); }
  let count = 0;
  for (const [ref, a] of items) {
    const j = where.has(a) ? where.get(a) : 0;
    lists[j].push(ref);
    if (!(a instanceof PDFDict)) continue;
    const p = mats[j];
    const pts = (arr) => { if (!(arr instanceof PDFArray)) return; for (let i = 0; i + 1 < arr.size(); i += 2) { const x = arr.lookup(i), y = arr.lookup(i + 1); if (x instanceof PDFNumber && y instanceof PDFNumber) { arr.set(i, PDFNumber.of(p.k * x.asNumber() + p.tx)); arr.set(i + 1, PDFNumber.of(p.k * y.asNumber() + p.ty)); } } };
    const r = rect(a);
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
  return count;
}

// Destinations into the long page: [page /XYZ left top zoom], /FitH top, /FitBH top, /FitR l b r t go to the piece
// their top falls in; /Fit, /FitB and /FitV to the first piece. Found in annotations (/Dest, GoTo actions and their
// /Next chain), named destinations (/Dests, /Names /Dests), outline items and the open action.
function moveDestinations(L, doc, pageRef, refs, mats, pieceOfY, x0) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } = L;
  const N = (n) => PDFName.of(n);
  const done = new Set(), want = pageRef.toString();
  const dest = (d) => {
    if (!(d instanceof PDFArray) || done.has(d) || d.size() < 2) return;
    done.add(d);
    const pg = d.get(0);
    if (!(pg instanceof PDFRef) || pg.toString() !== want) return;
    const kind = d.lookup(1);
    const num = (i) => { const v = d.lookup(i); return v instanceof PDFNumber ? v.asNumber() : null; };
    let topY = null;
    if (kind === N('XYZ')) topY = num(3); else if (kind === N('FitH') || kind === N('FitBH')) topY = num(2); else if (kind === N('FitR')) topY = num(5);
    const j = topY === null ? 0 : pieceOfY(topY);
    const p = mats[j];
    const at = (i, f) => { const v = d.lookup(i); if (v instanceof PDFNumber) d.set(i, PDFNumber.of(f(v.asNumber()))); };
    const X = (x) => p.k * x + p.tx, Y = (y) => p.k * Math.min(y, p.top) + p.ty;
    d.set(0, refs[j]);
    if (kind === N('XYZ')) { at(2, X); at(3, Y); } else if (kind === N('FitH') || kind === N('FitBH')) at(2, Y);
    else if (kind === N('FitV') || kind === N('FitBV')) at(2, X);
    else if (kind === N('FitR')) { at(2, X); at(3, (y) => p.k * y + p.ty); at(4, X); at(5, Y); }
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
  const g = geometry(L, page);
  const y1 = g.box[3];
  return textBoxes(readStream(L, ctx, pageBytes(L, ctx, node), rd instanceof PDFDict ? rd : null, ID)).map((t) => ({ lo: y1 - t.hi, hi: y1 - t.lo, upright: t.upright }));
}

// ---------- a whole document ----------
// Plans every page: plan(L, doc, opts, raster) with raster(index, setup) -> { diffs, rows, rpu } (rows from the top
// of the visible box, rpu rows per user unit). Returns one entry per page: its setup and, for long pages, its cuts.
// Pages are planned before anything changes, so the page numbers are the original ones.
export async function plan(L, doc, opts, raster) {
  const out = [];
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const setup = pageSetup(L, pages[i], opts);
    if (!setup.long) { out.push({ index: i, setup }); continue; }
    const r = await raster(i, setup);
    const cuts = planCuts({ height: setup.height, piece: setup.piece, diffs: r.diffs, rows: r.rows, rpu: r.rpu, texts: pageTexts(L, doc, i), uu: setup.g.uu, ranges: r.ranges || null });
    out.push({ index: i, setup, cuts });
  }
  return out;
}
// Splits the long pages of a plan (last first, so the earlier page numbers stay valid). Returns, in page order,
// { index, pieces, forced, picture } for each split page.
export function apply(L, doc, planned) {
  const done = [];
  for (let k = planned.length - 1; k >= 0; k--) {
    const p = planned[k];
    if (!p.cuts) continue;
    const r = splitPage(L, doc, p.index, p.setup, p.cuts);
    done.unshift({ index: p.index, pieces: r.pieces, forced: p.cuts.filter((c) => c.kind === 'forced').length, picture: p.cuts.filter((c) => c.kind === 'picture').length, annotations: r.annotations });
  }
  // the long pages' old content streams are no longer drawn by any page (each piece draws the shared parts): they,
  // and anything else nothing points at, are not written again
  if (done.length) dropUnreachable(L, doc);
  return done;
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
// Returns { pages, pieces, annotations } (annotations: how many were given to a piece other than the first).
export async function applyGrid(L, doc, planned, pace = async () => {}) {
  const { PDFDict, PDFName, PDFNumber, PDFArray, PDFRef, PDFPage } = L;
  const N = (s) => PDFName.of(s), ctx = doc.context;
  const moved = new Map(); // original page ref -> [{ ref, box }] in reading order, for the destinations
  let pieces = 0, annotations = 0, step = 0;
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
      }
      list.forEach((it, j) => { if (lists[j].length) it.node.set(N('Annots'), ctx.obj(lists[j])); else it.node.delete(N('Annots')); });
    }
    moved.set(page.ref.toString(), list);
    pieces += list.length;
  }
  if (moved.size) moveGridDestinations(L, doc, moved);
  return { pages: planned.length, pieces, annotations };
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
