// PDF Comments to Excel: reads the comments (markup annotations, ISO 32000-1 12.5.6) of one PDF into rows, and, for
// highlights, underlines, strikethroughs and squiggles, the text under them. No DOM here: the page
// (src/tools/pdf-comments-to-excel.js) passes the PDF.js module of this site and its worker, the Node tests
// (tests/pdf-comments.mjs) pass the same PDF.js build from node_modules.
//
// Where each value comes from (the annotation dictionary, as PDF.js 4.10 hands it over in page.getAnnotations):
//   comment text   /Contents (plain text, 12.5.2 Table 164); when it is empty, the text of /RC (rich text, 12.7.3.4)
//   author         /T (12.5.6.2 Table 170)       modified /M (Table 164)       created /CreationDate (Table 170)
//   reply to       /IRT with /RT /R (a reply) or /RT /Group (grouped with the other annotation; Table 170)
//   status         Text annotations that answer another one (/IRT) with /State and /StateModel (12.5.6.3, Table 172)
//   color          /C (Table 164), as PDF.js turns it into RGB; fill color /IC (Table 177), read here
//   quadrilaterals /QuadPoints as written (read here: PDF.js drops them when one point is outside /Rect)
//   stamp name     /Name of a Stamp (Table 181), read here
// "Read here": the annotation's own dictionary, read by its object number with the reader of Sign PDF
// (src/pdf-append, unchanged); a file that reader cannot open keeps those columns from PDF.js only (said in Notes).
//   marked text    the page's own text under /QuadPoints (12.5.6.10 Table 179): every glyph the content stream draws is
//                  placed in page space, the way PDF.js's canvas places it (text matrix, font size, character and word
//                  spacing, horizontal scaling, rise, form matrices), and a glyph belongs to the mark when the middle of
//                  its box is inside one of the mark's quadrilaterals.
// Popups (the windows that show a note) are not comments of their own; links, form fields and the other kinds that are
// not markup (Table 169/170) are counted, not listed.

import { Doc, DEFAULT_LIMITS } from './pdf-append/doc.js';
import { get, Parser, PdfError } from './pdf-append/parse.js';
import { pacer, StopError, noPace } from './heavy.js';

export const MARKUP = ['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'FileAttachment', 'Sound', 'Redact'];
export const TEXT_MARKUP = ['Highlight', 'Underline', 'Squiggly', 'StrikeOut'];
// comments: annotations listed; text: characters of comment text, authors and formatted text of all annotations (and
// the bytes the annotations take in the file, before PDF.js reads them; see textBytes), letters: glyphs placed over all
// pages with marks; glyphsPerPage: glyphs placed on one page; checks: glyphs looked at for all marks of a file.
// text: 8 MiB (measured: research/pdf-comments-to-excel/memory.csv, Node 24, the whole run with the .xlsx: 8 MiB of
// /Contents 656 MB at most, 16 MiB 1,244 MB, 30 MiB 1,459 MB; a file with a false cross-reference of 8 MiB, 552 MB).
// unsafeBytes: the largest file read when its own structure cannot be walked before PDF.js (see readComments).
export const LIMITS = { comments: 200000, text: 8 << 20, unsafeBytes: 8 << 20, letters: 100000000, glyphsPerPage: 2000000, checks: 200000000, layoutLetters: 200000 };
const IDENT = [1, 0, 0, 1, 0, 0];

// ---------- dates (7.9.4: D:YYYYMMDDHHmmSSOHH'mm) ----------
const pad = (n, k = 2) => String(n).padStart(k, '0');
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
// -> { raw, text, zone: 'offset' | 'none' | 'bad', utc: { serial, text } | null }. text: the date as the file has it,
// 2026-12-01 09:30:00+09:00 ("Z" stays "Z"); parts the file leaves out stay out (D:2026 -> 2026). No zone: never turned
// into this device's time.
export function pdfDate(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw);
  const m = /^\s*(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Z+-])(?:(\d{2})'?(?:(\d{2})'?)?)?)?\s*$/.exec(s);
  if (!m) return { raw: s, text: s, zone: 'bad', utc: null };
  const [, Y, Mo, D, h, mi, se, z, zh, zm] = m;
  const y = +Y, mo = Mo ? +Mo : 1, d = D ? +D : 1, H = h ? +h : 0, I = mi ? +mi : 0, S = se ? +se : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > DAYS[mo - 1] || (mo === 2 && d === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) || H > 23 || I > 59 || S > 59 || (zh && +zh > 23) || (zm && +zm > 59)) return { raw: s, text: s, zone: 'bad', utc: null };
  let text = Y + (Mo ? '-' + Mo : '') + (D ? '-' + D : '') + (h ? ' ' + h + (mi ? ':' + mi : ':00') + (se ? ':' + se : mi ? ':00' : '') : '');
  if (z === 'Z') text += 'Z';
  else if (z && zh) text += `${z}${zh}:${zm || '00'}`;
  const hasZone = z === 'Z' || (z && zh);
  if (!hasZone) return { raw: s, text, zone: z ? 'bad' : 'none', utc: null };
  const off = z === 'Z' ? 0 : (z === '-' ? -1 : 1) * (+zh * 60 + (zm ? +zm : 0));
  const ms = Date.UTC(y, mo - 1, d, H, I, S) - off * 60000;
  const t = new Date(ms);
  const utcText = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
  return { raw: s, text, zone: 'offset', utc: { serial: ms / 86400000 + 25569, text: utcText } };
}

// ---------- giving the thread back, stopping, saying how far ----------
// pace(step) in the long loops: the shared slice pacer (src/heavy.js): every 16 ms the thread is given back, progress
// is reported and Stop is checked (StopError). Without a signal and a callback (the Node tests' direct calls) it does
// nothing.
export { pacer, StopError, noPace };

// ---------- text of the page ----------
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const okNum = (v) => typeof v === 'number' && Number.isFinite(v);
const okMatrix = (m) => m && m.length >= 6 && [0, 1, 2, 3, 4, 5].every((i) => okNum(m[i]));

// The glyphs of a page in flat typed arrays (one object per glyph took 1.37 GB of memory for 1,900,000 glyphs):
// u (Unicode text), cx, cy (middle of the box), ox, oy (origin on the baseline), ax, ay (advance), vx, vy (up, one font
// size), sp (a space glyph), all in page space.
const FIELDS = ['cx', 'cy', 'ox', 'oy', 'ax', 'ay', 'vx', 'vy'];
export class Glyphs {
  constructor(cap = 1024) { this.n = 0; this.u = []; this.sp = new Uint8Array(cap); for (const f of FIELDS) this[f] = new Float32Array(cap); }
  push(u, cx, cy, ox, oy, ax, ay, vx, vy, sp) {
    if (this.n === this.sp.length) { const cap = this.n * 2; for (const f of FIELDS) { const a = new Float32Array(cap); a.set(this[f]); this[f] = a; } const s = new Uint8Array(cap); s.set(this.sp); this.sp = s; }
    const i = this.n++;
    this.u.push(u); this.cx[i] = cx; this.cy[i] = cy; this.ox[i] = ox; this.oy[i] = oy; this.ax[i] = ax; this.ay[i] = ay; this.vx[i] = vx; this.vy[i] = vy; this.sp[i] = sp ? 1 : 0;
  }
}

// Every glyph a page's content draws, in content order. ops: page.getOperatorList() with annotations left out;
// font(id): the font object PDF.js made for that name. At `limit` glyphs the page stops (cut: true); the glyphs before
// it are kept, also when one text operator alone holds more.
export async function pageGlyphs(ops, font, OPS, limit = LIMITS.glyphsPerPage, pace = noPace) {
  const out = new Glyphs();
  let st = { ctm: IDENT, font: null, size: 0, dir: 1, cs: 0, ws: 0, th: 1, lead: 0, rise: 0, tm: IDENT, x: 0, y: 0, lx: 0, ly: 0 };
  const stack = [];
  const setFont = (name, size) => { st.font = font(name) || null; st.size = Math.abs(+size || 0); st.dir = +size < 0 ? -1 : 1; };
  const move = (x, y) => { st.lx += +x || 0; st.ly += +y || 0; st.x = st.lx; st.y = st.ly; };
  let cut = false;
  const fns = ops.fnArray, args = ops.argsArray;
  for (let i = 0; i < fns.length && !cut; i++) {
    if ((i & 1023) === 0) await pace({ what: 'letters', done: out.n });
    const fn = fns[i], a = args[i] || [];
    switch (fn) {
      case OPS.save: if (stack.length < 4096) stack.push({ ...st }); break;
      case OPS.restore: if (stack.length) st = stack.pop(); break;
      case OPS.transform: if (okMatrix(a)) st.ctm = mul(a, st.ctm); break;
      case OPS.paintFormXObjectBegin: stack.push({ ...st }); if (okMatrix(a[0])) st.ctm = mul(a[0], st.ctm); break;
      case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
      case OPS.beginText: st.tm = IDENT; st.x = st.y = st.lx = st.ly = 0; break;
      case OPS.setCharSpacing: st.cs = +a[0] || 0; break;
      case OPS.setWordSpacing: st.ws = +a[0] || 0; break;
      case OPS.setHScale: st.th = (+a[0] || 0) / 100; break;
      case OPS.setLeading: st.lead = -(+a[0] || 0); break;
      case OPS.setTextRise: st.rise = +a[0] || 0; break;
      case OPS.setFont: setFont(a[0], a[1]); break;
      case OPS.setGState: for (const kv of a[0] || []) if (kv && kv[0] === 'Font' && kv[1]) setFont(kv[1][0], kv[1][1]); break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: st.lead = +a[1] || 0; move(a[0], a[1]); break;
      case OPS.setTextMatrix: if (okMatrix(a)) st.tm = [a[0], a[1], a[2], a[3], a[4], a[5]]; st.x = st.y = st.lx = st.ly = 0; break;
      case OPS.nextLine: move(0, st.lead); break;
      case OPS.showText: case OPS.showSpacedText: {
        const f = st.font, glyphs = a[0];
        if (!f || !st.size || !Array.isArray(glyphs)) break;
        const fm = okMatrix(f.fontMatrix) ? f.fontMatrix : [0.001, 0, 0, 0.001, 0, 0];
        const size = st.size, th = st.th * st.dir, vertical = !!f.vertical, type3 = !!f.isType3Font;
        const was = size * fm[0], spacingDir = vertical ? 1 : -1;
        const asc = okNum(f.ascent) && f.ascent > 0 && f.ascent < 2 ? f.ascent : 0.8;
        const desc = okNum(f.descent) && f.descent <= 0 && f.descent > -1 ? f.descent : -0.2;
        const mid = ((asc + desc) / 2) * size;
        const m = mul(st.tm, st.ctm);
        const vx = m[2] * size, vy = m[3] * size; // up: (0, size) in text space
        let x = 0;
        for (let k = 0; k < glyphs.length; k++) {
          const g = glyphs[k];
          if (typeof g === 'number') { x += (spacingDir * g * size) / 1000; continue; }
          if (!g || typeof g !== 'object') continue;
          if (out.n >= limit) { cut = true; break; }
          if ((out.n & 4095) === 0) await pace({ what: 'letters', done: out.n });
          const spacing = (g.isSpace ? st.ws : 0) + st.cs;
          let adv;
          if (type3) adv = ((+g.width || 0) * fm[0] + fm[4]) * size + spacing;
          else if (vertical) { const vm = g.vmetric || f.defaultVMetrics; const w = vm ? -vm[0] : +g.width || 0; adv = w * was - spacing * st.dir; }
          else adv = (+g.width || 0) * was + spacing * st.dir;
          let ox, oy, cx, cy, ax, ay;
          if (vertical) { ox = st.x; oy = st.y - x; cx = st.x; cy = st.y - x - adv / 2; ax = -adv * m[2]; ay = -adv * m[3]; }
          else { ox = st.x + x * th; oy = st.y + st.rise; cx = ox + (adv * th) / 2; cy = oy + mid; ax = adv * th * m[0]; ay = adv * th * m[1]; }
          out.push(typeof g.unicode === 'string' ? g.unicode : '', cx * m[0] + cy * m[2] + m[4], cx * m[1] + cy * m[3] + m[5], ox * m[0] + oy * m[2] + m[4], ox * m[1] + oy * m[3] + m[5], ax, ay, vx, vy, g.isSpace);
          x += adv;
        }
        if (vertical) st.y -= x; else st.x += x * th;
        break;
      }
      default: break;
    }
  }
  return { glyphs: out, cut };
}

// ---------- the text under a mark ----------
const LIGATURES = /[\ufb00-\ufb06]/g;
const BAD = /^[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]*$/;
// A page's glyphs in bands by the middle's y (a counting sort: no comparison sort over the whole page), for finding
// those in a box. stamp marks the glyphs a mark has taken (one number per mark, so nothing is cleared between marks).
export async function glyphIndex(g, pace = noPace) {
  const n = g.n;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const y = g.cy[i]; if (y < lo) lo = y; if (y > hi) hi = y; if ((i & 65535) === 65535) await pace({ what: 'letters', done: i }); }
  const nb = Math.max(1, Math.min(n, 1 << 16)), scale = hi > lo ? (nb - 1) / (hi - lo) : 0;
  const band = (y) => Math.min(nb - 1, Math.max(0, Math.floor((y - lo) * scale)));
  const start = new Uint32Array(nb + 1);
  for (let i = 0; i < n; i++) start[band(g.cy[i]) + 1]++;
  for (let b = 0; b < nb; b++) start[b + 1] += start[b];
  const fill = start.slice(0, nb), order = new Uint32Array(n);
  for (let i = 0; i < n; i++) { order[fill[band(g.cy[i])]++] = i; if ((i & 65535) === 65535) await pace({ what: 'letters', done: i }); }
  return { g, n, lo, hi, band, start, order, stamp: new Uint32Array(n), mark: 0 };
}

// a point inside a convex quadrilateral given by 4 points in any order (sorted round their middle first)
export function polyOf(pts) {
  const mx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4, my = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4;
  return pts.slice().sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx));
}
function inPoly(p, x, y) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 4];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (Math.abs(c) < 1e-9) continue;
    const s = c > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}
// quads: [{ box: [x1, y1, x2, y2] (upright), poly: 4 points or null }] in the mark's order. Returns { text, quads, empty
// (quads with no glyph), flags }. budget: { checks } left for this file (a page of many marks over much text stops at
// LIMITS.checks, said as text-limit).
export async function markedText(index, quads, budget, pace = noPace) {
  const { g, n, start, order, stamp } = index;
  const mark = ++index.mark;
  const picked = [];
  // glyphs looked at, counted across quads: a quad can cover every glyph of the page, so the thread is offered by
  // glyphs looked at, not by quads (1,024 quads over a page of 49,500 glyphs held a tab slowed 4 times for 1,172 ms)
  let looked = 0, empty = 0;
  for (let q = 0; q < quads.length; q++) {
    if ((q & 1023) === 0) await pace({ what: 'marks', done: q, total: quads.length });
    const { box: [x1, y1, x2, y2], poly } = quads[q];
    if (!n || y2 < index.lo || y1 > index.hi) { empty++; continue; }
    const from = start[index.band(y1)], to = start[index.band(y2) + 1];
    budget.checks -= to - from;
    if (budget.checks < 0) return { text: '', quads: quads.length, empty: quads.length, flags: ['text-limit'] };
    const mine = [];
    for (let k = from; k < to; k++) {
      if ((++looked & 65535) === 0) await pace({ what: 'marks', done: q, total: quads.length });
      const i = order[k], cx = g.cx[i], cy = g.cy[i];
      if (cy >= y1 && cy <= y2 && cx >= x1 && cx <= x2 && stamp[i] !== mark && (!poly || inPoly(poly, cx, cy))) { stamp[i] = mark; mine.push(i); }
    }
    if (!mine.length) { empty++; continue; }
    picked.push(Uint32Array.from(mine).sort()); // a typed array sorts numbers natively
  }
  const flags = [];
  // 1. the glyphs kept: letters with a Unicode value, the same letter drawn again on itself (bold made by drawing twice)
  // once
  const kept = [], keptU = [], drawn = new Map(); // letter -> places (in tenths of the font size) taken
  let hyphen = false, unmapped = false, slanted = false, steps = 0;
  for (const run of picked) for (const i of run) {
    if ((++steps & 16383) === 0) await pace({ what: 'text', done: steps });
    let u = g.u[i];
    if (BAD.test(u)) { if (!g.sp[i]) { unmapped = true; continue; } u = ' '; }
    u = u.replace(LIGATURES, (c) => c.normalize('NFKC'));
    const ax = g.ax[i], ay = g.ay[i], al = Math.hypot(ax, ay);
    if (al > 0 && Math.min(Math.abs(ax), Math.abs(ay)) > 0.05 * al) slanted = true;
    const cell = Math.max(0.01, 0.1 * (Math.hypot(g.vx[i], g.vy[i]) || 1)); // a tenth of the font size
    const kx = Math.round(g.ox[i] / cell), ky = Math.round(g.oy[i] / cell);
    let at = drawn.get(u);
    if (!at) drawn.set(u, (at = new Set()));
    let again = false;
    for (let ix = -1; ix <= 1 && !again; ix++) for (let iy = -1; iy <= 1; iy++) if (at.has((kx + ix) * 1048576 + ky + iy)) { again = true; break; }
    if (again && !g.sp[i]) continue;
    at.add(kx * 1048576 + ky);
    kept.push(i); keptU.push(u);
  }
  // 2. how each glyph follows the one before: on the same line (and how far after its end), or on another line
  const K = kept.length, same = new Uint8Array(K), along = new Float64Array(K), hs = new Float64Array(K);
  const gaps = [];
  for (let k = 1; k < K; k++) {
    if ((k & 16383) === 0) await pace({ what: 'text', done: k });
    const i = kept[k], p = kept[k - 1];
    const h = Math.hypot(g.vx[i], g.vy[i]) || 1, ph = Math.hypot(g.vx[p], g.vy[p]) || 1;
    const ux = g.vx[p] / ph, uy = g.vy[p] / ph, pl = Math.hypot(g.ax[p], g.ay[p]), dx = pl ? g.ax[p] / pl : uy, dy = pl ? g.ay[p] / pl : -ux;
    const across = (g.ox[i] - g.ox[p]) * ux + (g.oy[i] - g.oy[p]) * uy;
    same[k] = Math.abs(across) < 0.5 * Math.min(h, ph) ? 1 : 0;
    along[k] = (g.ox[i] - (g.ox[p] + g.ax[p])) * dx + (g.oy[i] - (g.oy[p] + g.ay[p])) * dy;
    hs[k] = h;
    if (same[k] && !g.sp[i] && !g.sp[p] && gaps.length < 100000) gaps.push(along[k] / h);
  }
  // the usual gap between letters of these lines (spaced-out text has a wide one): a word gap is wider than that by a
  // tenth of the font size (the gaps of the first 100,000 pairs)
  const sorted = Float64Array.from(gaps).sort();
  const usual = sorted.length ? Math.max(0, sorted[sorted.length >> 1]) : 0;
  // 3. the text
  const parts = [];
  // the hyphens taken out above, by the piece they were taken from (for keep: the same text with them left in, the
  // way the notes of src/pdf-comments-sheet.js give it; the table keeps `text`)
  const cutAt = new Map();
  for (let k = 0; k < K; k++) {
    if ((k & 16383) === 16383) await pace({ what: 'text', done: k });
    const i = kept[k], u = keptU[k];
    if (k) {
      const last = parts[parts.length - 1] || '';
      if (same[k]) {
        if (!g.sp[i] && !g.sp[kept[k - 1]] && !/\s$/.test(last) && (along[k] > (usual + 0.1) * hs[k] || along[k] < -1.5 * hs[k])) parts.push(' ');
      } else {
        // another line: a soft hyphen at the line end goes; a hyphen between letters is taken out when the next line goes
        // on in lower case (said in Notes); otherwise the lines are joined with a space
        // (only the last two pieces are looked at: joining all of them at each line would be quadratic)
        const lastPiece = last, tail = (parts[parts.length - 2] || '') + lastPiece;
        if (/\u00ad$/.test(tail)) parts[parts.length - 1] = lastPiece.slice(0, -1);
        else if (/\p{L}[-\u2010]$/u.test(tail) && /^\p{Ll}/u.test(u)) { parts[parts.length - 1] = lastPiece.slice(0, -1); hyphen = true; if (lastPiece) cutAt.set(parts.length - 1, lastPiece.slice(-1)); }
        else if (!/\s$/.test(tail) && !g.sp[i]) parts.push(' ');
      }
    }
    parts.push(u);
  }
  const tidy = (s) => s.replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
  const text = tidy(parts.join(''));
  // keep: only when a hyphen was taken out (else it is text); the hyphen that ended a piece goes back after it
  let keep = text;
  if (cutAt.size) { for (const [at, h] of cutAt) parts[at] += h; keep = tidy(parts.join('')); }
  if (hyphen) flags.push('hyphen-joined');
  if (unmapped) flags.push('unmapped');
  if (slanted && quads.some((q) => !q.poly)) flags.push('slanted');
  // first: the first glyph kept (where the text starts, for the reading order of the notes), -1 when none
  return { text, keep, first: K ? kept[0] : -1, quads: quads.length, empty, flags };
}

// The layout of a page for the reading order of the notes, in the page as shown (viewport; t: its transform). h: the
// usual (median) letter height of the page; a letter's box: from 0.8 of its height above its baseline to 0.2 below.
// 1. lines: the page's letters (not spaces) from the top; a letter is on the line above it when its box overlaps the
//    line by half the height of the smaller (a superscript, a subscript, words in other sizes and fonts, a line that
//    rises a little: one line); the line grows with its letters up to 1.5 times its first letter's height (a drop cap
//    or a line that rises across the page does not join the lines under it together). Lines are numbered from the top.
// 2. gaps: runs of vertical strips (512 across the page) at least LAYOUT.gapMin h wide in which fewer than half as many
//    lines have a letter's box as in the usual strip with letters, with letters of at least LAYOUT.sideMin of the page
//    on each side; the split is the middle of the first run of strips under the fewest lines in it with letters enough
//    on each side (a ragged column's line ends, or a short last column, stay on their side). A line with a letter's
//    box over the split, or with the two letters either side of it drawn one after the other no more than 1.5h and no
//    more than 1.2 times the line's widest other space apart, runs across it (a title, an abstract): it is read where
//    it stands; a side with one line (not across) is words on a line, not a column.
// 3. the order the PDF draws the letters in decides: going through the letters as drawn (lines across left out), the
//    times they pass from one side of the split to the other, against the lines on the side with fewer:
//    - few (at most LAYOUT.crossFew, or LAYOUT.crossShare of those lines): the PDF draws one column after the other:
//      the split parts columns, however narrow the gap and however short the last column (two splits less than 8h
//      apart: the wider gap is kept);
//    - about once a line or more (LAYOUT.crossLine of those lines): the drawing order says nothing (a page drawn line
//      by line across the columns, or a table drawn row by row): columns when each side reads as running text (the
//      strict test: the gap at least 2% of the width; each side at least 3 lines, its usual line of 3 words or more
//      and without a space wider than 1.5h; a side that fails takes away the split next to it and the rest is looked at
//      again);
//    - in between (blocks of lines drawn in turn, as in a table of paragraphs side by side): the PDF draws the page in
//      rows, and it is read from the top down.
// 4. bands: from the top, one band for each run of lines that run across a split and for each run that do not.
// Gives { splits, unsure (a split with two lines or more a side was found but not taken), line(i) (the line of letter
// i of g, -1 for none), place(x, y, i) -> { band, col, line } (by letter i when it has a line, else the line nearest
// to y) }. A page with more than limit letters is not laid out (cut: true; line null); fewer than 40 letters: lines,
// no columns. The values were chosen by the counts of research/pdf-comments-to-excel/layout_grid.mjs.
export const LAYOUT = { gapMin: 0.3, sideMin: 0.02, crossFew: 2, crossShare: 0.25, crossLine: 0.8 };
export async function pageLayout(g, t, width, limit = LIMITS.layoutLetters, pace = noPace, P = LAYOUT) {
  const flat = { splits: [], unsure: false, line: () => -1, place: () => ({ band: 0, col: 0, line: null }) };
  if (!(width > 0) || !okMatrix(t)) return flat;
  const ids = [];
  for (let i = 0; i < g.n; i++) {
    if ((i & 65535) === 65535) await pace({ what: 'letters', done: i });
    if (g.sp[i] || BAD.test(g.u[i]) || !g.u[i].trim()) continue;
    const x = t[0] * g.cx[i] + t[2] * g.cy[i] + t[4];
    if (!(x >= 0 && x < width)) continue;
    if (ids.length >= limit) return { ...flat, cut: true };
    ids.push(i);
  }
  const n = ids.length;
  if (!n) return flat;
  const X = new Float64Array(n), L = new Float64Array(n), R = new Float64Array(n), C = new Float64Array(n), H = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const i = ids[k], ox = g.ox[i], oy = g.oy[i], ex = ox + g.ax[i], ey = oy + g.ay[i];
    X[k] = t[0] * g.cx[i] + t[2] * g.cy[i] + t[4];
    const a = t[0] * ox + t[2] * oy + t[4], b = t[0] * ex + t[2] * ey + t[4];
    L[k] = Math.min(a, b); R[k] = Math.max(a, b);
    H[k] = Math.max(0.1, Math.hypot(t[0] * g.vx[i] + t[2] * g.vy[i], t[1] * g.vx[i] + t[3] * g.vy[i]) || 1); // (a letter under 0.1 pt tall: 0.1)
    C[k] = t[1] * ox + t[3] * oy + t[5] - 0.3 * H[k]; // the middle of the box (y grows down the page as shown)
  }
  const h = Float64Array.from(H).sort()[n >> 1];
  // 1. lines: the letters by the middle of their box (one sort of numbers: the middle in 1/64 of a unit, then the
  // letter's number), each joining the line before when it overlaps it enough
  let lo = Infinity; for (let k = 0; k < n; k++) if (C[k] < lo) lo = C[k];
  const keys = new Float64Array(n);
  for (let k = 0; k < n; k++) keys[k] = Math.round((C[k] - lo) * 64) * 4194304 + k;
  keys.sort();
  await pace({ what: 'letters', done: n });
  const lines = [], mid = [], lineOf = new Int32Array(n);
  let top = 0, bot = 0, first = 0;
  for (let j = 0; j < n; j++) {
    const k = keys[j] % 4194304, a = C[k] - 0.5 * H[k], b = C[k] + 0.5 * H[k];
    if (!lines.length || Math.min(b, bot) - Math.max(a, top) < 0.5 * Math.min(H[k], first)) { lines.push([]); top = a; bot = b; first = H[k]; }
    else if (H[k] <= 1.5 * first && Math.max(b, bot) - Math.min(a, top) <= 1.5 * first) { if (a < top) top = a; if (b > bot) bot = b; }
    lineOf[k] = lines.length - 1; lines[lines.length - 1].push(k);
    mid[lines.length - 1] = (top + bot) / 2;
  }
  for (const l of lines) l.sort((a, b) => L[a] - L[b]);
  await pace({ what: 'letters', done: n });
  const NL = lines.length, byGlyph = new Map();
  for (let k = 0; k < n; k++) byGlyph.set(ids[k], lineOf[k]);
  const nearest = (y) => {
    let a = 0, b = NL - 1;
    while (a < b) { const m = (a + b) >> 1; if (mid[m] < y) a = m + 1; else b = m; }
    return a > 0 && Math.abs(mid[a - 1] - y) <= Math.abs(mid[a] - y) ? a - 1 : a;
  };
  const lineOfAt = (y, i) => { const l = i != null && byGlyph.has(i) ? byGlyph.get(i) : -1; return l >= 0 ? l : nearest(y); };
  const rows = { splits: [], unsure: false, line: (i) => (byGlyph.has(i) ? byGlyph.get(i) : -1), place: (x, y, i) => ({ band: 0, col: 0, line: lineOfAt(y, i) }) };
  if (n < 40) return rows;
  // 2. gaps: in how many lines each strip is under a letter's box
  const B = 512, bin = (x) => Math.max(0, Math.min(B - 1, Math.floor((x / width) * B)));
  const cover = new Int32Array(B), mass = new Float64Array(B), seen = new Int32Array(B).fill(-1);
  for (let l = 0; l < NL; l++) for (const k of lines[l]) { mass[bin(X[k])]++; for (let b = bin(L[k]), e = bin(R[k]); b <= e; b++) if (seen[b] !== l) { seen[b] = l; cover[b]++; } }
  const full = Array.from(cover).filter((v) => v > 0).sort((a, b) => a - b);
  if (!full.length) return rows;
  const low = full[full.length >> 1] / 2, wide = Math.max(1, Math.ceil(((P.gapMin * h) / width) * B));
  // the split in the strips b..e (before: the letters left of b): the middle of the first run of strips under the
  // fewest lines (cov) with letters enough on each side (a ragged column's line ends, or a short last column, stay on
  // their side)
  const splitIn = (b, e, before, cov) => {
    let m = Infinity; for (let q = b; q < e; q++) if (cov[q] < m) m = cov[q];
    let best = null, got = before;
    for (let a = b; a < e;) {
      if (cov[a] !== m) { got += mass[a++]; continue; }
      let z = a, at = 0; while (z < e && cov[z] === m) at += mass[z++];
      if (got >= n * P.sideMin && n - got - at >= n * P.sideMin && !best) best = [a, z];
      got += at; a = z;
    }
    return best ? ((best[0] + best[1]) / 2 / B) * width : null;
  };
  const cand = [];
  let before = 0;
  for (let b = 0; b < B;) {
    if (cover[b] > low) { before += mass[b]; b++; continue; }
    let e = b, inside = 0;
    while (e < B && cover[e] <= low) inside += mass[e++];
    if (e - b >= wide) { const x = splitIn(b, e, before, cover); if (x != null) cand.push({ b, e, before, x }); }
    before += inside; b = e;
  }
  if (!cand.length) return rows;
  // the lines that run across a split: a letter's box over it, or the two letters either side of it drawn one after
  // the other with no more than 1.5h between them and no wider than the line's widest other space (a title, an
  // abstract); the parts of two columns on one baseline are drawn apart, or further apart than their words
  const wide1 = new Float64Array(NL), wide1At = new Int32Array(NL).fill(-1), wide2 = new Float64Array(NL);
  for (let l = 0; l < NL; l++) {
    const ks = lines[l];
    for (let j = 1; j < ks.length; j++) {
      const d = L[ks[j]] - R[ks[j - 1]];
      if (d > wide1[l]) { wide2[l] = wide1[l]; wide1[l] = d; wide1At[l] = j; } else if (d > wide2[l]) wide2[l] = d;
    }
  }
  const spanOf = (xs) => {
    const span = new Uint8Array(NL);
    for (let l = 0; l < NL; l++) {
      const ks = lines[l];
      for (const x of xs) {
        let j = 0; while (j < ks.length && X[ks[j]] < x) j++;
        if (ks.some((k) => L[k] < x && R[k] > x)) { span[l] = 1; break; }
        if (j > 0 && j < ks.length) { const p = ks[j - 1], q = ks[j], d = L[q] - R[p], other = wide1At[l] === j ? wide2[l] : wide1[l]; if (Math.abs(ids[q] - ids[p]) <= 3 && d <= 1.5 * h && d <= 1.2 * other) { span[l] = 1; break; } }
      }
    }
    return span;
  };
  // 3. the drawing order across each split
  const take = [], strict = [];
  let maybe = false;
  for (const gap of cand) {
    await pace({ what: 'letters', done: n });
    const span = spanOf([gap.x]);
    const onL = new Uint8Array(NL), onR = new Uint8Array(NL);
    let side = -1, cross = 0;
    for (let k = 0; k < n; k++) {
      const l = lineOf[k];
      if (span[l]) continue;
      const s2 = X[k] < gap.x ? 0 : 1;
      if (s2) onR[l] = 1; else onL[l] = 1;
      if (side >= 0 && s2 !== side) cross++;
      side = s2;
    }
    let nl = 0, nr = 0; for (let l = 0; l < NL; l++) { nl += onL[l]; nr += onR[l]; }
    const fewer = Math.min(nl, nr);
    if (fewer < 2) continue; // one line beside the rest: words on a line, not a column
    maybe = true;
    if (cross <= Math.max(P.crossFew, P.crossShare * fewer)) take.push(gap);
    else if (cross >= P.crossLine * fewer) strict.push(gap);
  }
  const laid = (gaps) => {
    const splits = gaps.map((g2) => g2.x), span = spanOf(splits);
    const segOf = (x) => { let c = 0; while (c < splits.length && splits[c] < x) c++; return c; };
    const band = new Int32Array(NL);
    for (let l = 1; l < NL; l++) band[l] = band[l - 1] + (span[l] !== span[l - 1] ? 1 : 0);
    return { splits, unsure: false, line: rows.line, place: (x, y, i) => { const l = lineOfAt(y, i); return { band: band[l], col: span[l] ? 0 : segOf(x), line: l }; } };
  };
  // two splits less than 8h apart leave no room for a column between them: the wider gap is kept
  for (let c = 1; c < take.length;) {
    if (take[c].x - take[c - 1].x >= 8 * h) { c++; continue; }
    take.splice(take[c].e - take[c].b > take[c - 1].e - take[c - 1].b ? c - 1 : c, 1);
  }
  if (take.length) return laid(take);
  // the strict test, for the gaps the drawing order says nothing about
  const gaps = strict.filter((g2) => g2.e - g2.b >= Math.ceil(B * 0.02));
  for (;;) {
    if (!gaps.length) return { ...rows, unsure: maybe };
    const splits = gaps.map((g2) => g2.x), span = spanOf(splits), S = splits.length + 1;
    const segOf = (x) => { let c = 0; while (c < splits.length && splits[c] < x) c++; return c; };
    // each side's lines (not across): its widest space and its words (parts more than 0.2h apart)
    const spaces = Array.from({ length: S }, () => []), words = Array.from({ length: S }, () => []);
    for (let l = 0; l < NL; l++) {
      if (span[l]) continue;
      const z = new Float64Array(S).fill(NaN), sp = new Float64Array(S), w = new Int32Array(S);
      for (const k of lines[l]) {
        const c = segOf(X[k]);
        if (Number.isNaN(z[c])) { z[c] = R[k]; w[c] = 1; continue; }
        if (L[k] - z[c] > sp[c]) sp[c] = L[k] - z[c];
        if (L[k] - z[c] > 0.2 * h) w[c]++;
        if (R[k] > z[c]) z[c] = R[k];
      }
      for (let c = 0; c < S; c++) if (!Number.isNaN(z[c])) { spaces[c].push(sp[c]); words[c].push(w[c]); }
    }
    const md = (v) => v.sort((p, q) => p - q)[v.length >> 1];
    let bad = -1;
    for (let c = 0; c < S && bad < 0; c++) if (words[c].length < 3 || md(spaces[c]) > 1.5 * h || md(words[c]) < 3) bad = c;
    if (bad < 0) return laid(gaps);
    gaps.splice(Math.min(bad, gaps.length - 1), 1);
  }
}

// ---------- rich text (12.7.3.4) as PDF.js gives it (an XHTML tree) ----------
const BLOCK = new Set(['p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
export function richTextOf(rt) {
  if (!rt || typeof rt !== 'object') return '';
  if (typeof rt.str === 'string') return rt.str.replace(/\r\n?/g, '\n').trim(); // PDF.js 4.10 gives the plain text with the tree
  const out = [];
  const stack = [[rt.html || rt, false]];
  let n = 0;
  while (stack.length && n++ < 100000) {
    const [node, close] = stack.pop();
    if (close) { out.push('\n'); continue; }
    if (!node || typeof node !== 'object') continue;
    if (node.name === '#text' && typeof node.value === 'string') { out.push(node.value); continue; }
    if (typeof node.value === 'string') out.push(node.value);
    if (node.name === 'br') { out.push('\n'); continue; }
    if (BLOCK.has(node.name)) stack.push([null, true]);
    const kids = Array.isArray(node.children) ? node.children : [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], false]);
  }
  return out.join('').replace(/\r\n?/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

const hex = (c) => (c && c.length >= 3 ? '#' + [0, 1, 2].map((i) => pad(Math.max(0, Math.min(255, Math.round(c[i]))).toString(16))).join('').toUpperCase() : '');
const strOf = (o) => (o && typeof o.str === 'string' ? o.str : '');
const clean = (s) => s.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');

// ---------- what PDF.js does not hand over: the annotation's own dictionary ----------
// The engine's parser reads a whole object at once: a mark of 190,000 areas is an array of 1.52 million numbers, and
// reading its object held a tab slowed 4 times for 1,383 ms (review 2026-12-03, a page of few letters). So the
// annotations are read here by the same rules (src/pdf-append/parse.js: each value but arrays and dictionaries is the
// engine's own parseValue) with the thread given back every 4,096 entries, and put in the engine's cache of objects,
// where its getObj finds them. Anything this reading does not take (a stream, an object not where the cross-reference
// says, a broken one) is left to the engine's getObj, which reads or refuses it as before.
const MAX_DEPTH = 64; // as src/pdf-append/parse.js
class PacedParser extends Parser {
  async valueAsync(depth, pace) {
    if (depth > MAX_DEPTH) throw new PdfError('too-deep', 'objects nested too deeply');
    this.skipWs();
    const b = this.buf, s = this.pos;
    if (s >= this.end) throw new PdfError('syntax', 'unexpected end of data');
    if (b[s] === 91) {
      this.pos++;
      const items = [];
      for (;;) {
        this.skipWs();
        if (this.pos >= this.end) throw new PdfError('syntax', 'unterminated array');
        if (b[this.pos] === 93) { this.pos++; break; }
        items.push(await this.valueAsync(depth + 1, pace));
        if ((items.length & 4095) === 0) await pace();
      }
      return { t: 'arr', v: items, buf: b, s, e: this.pos };
    }
    if (b[s] === 60 && b[s + 1] === 60) {
      this.pos += 2;
      const map = new Map(), keys = [];
      for (;;) {
        this.skipWs();
        if (this.pos >= this.end) throw new PdfError('syntax', 'unterminated dictionary');
        if (b[this.pos] === 62 && b[this.pos + 1] === 62) { this.pos += 2; break; }
        if (b[this.pos] !== 47) throw new PdfError('syntax', `dictionary key is not a name at byte ${this.pos}`);
        const k = this.parseName();
        const v = await this.valueAsync(depth + 1, pace);
        if (!map.has(k.v)) keys.push(k);
        map.set(k.v, v);
      }
      return { t: 'dict', v: map, keys, buf: b, s, e: this.pos };
    }
    return this.parseValue(depth);
  }
}
// d.getObj(n, g) with the reading above first (d: the engine's Doc; bytes: the file)
async function pacedObj(d, bytes, n, g, pace) {
  if (d.cache.has(n)) return d.getObj(n, g);
  const e = d.xref.get(n);
  try {
    if (e && e.type === 1 && e.gen === g && e.off > 0 && e.off < bytes.length) {
      const p = new PacedParser(bytes, e.off);
      if (p.readUint() === n && p.readUint() === e.gen) {
        p.expectWord('obj');
        const value = await p.valueAsync(0, pace);
        p.skipWs();
        if (!(value.t === 'dict' && p.peekWord() === 'stream')) { d.cache.set(n, { g: e.gen, value }); return value; }
      }
    } else if (e && e.type === 2 && g === 0) {
      await d.objFromStream(e.stm, 0, -1); // the object stream decoded and kept by the engine (no object read: -1 is no number)
      const os = d.stmCache.get(e.stm);
      let i = os ? e.idx : -1;
      if (os && (i >= os.nums.length || os.nums[i] !== n)) i = os.nums.indexOf(n);
      if (i >= 0 && os.first + os.offs[i] < os.data.length) {
        const value = await new PacedParser(os.data, os.first + os.offs[i]).valueAsync(0, pace);
        d.cache.set(n, { g: 0, value });
        return value;
      }
    }
  } catch (err) { if (err instanceof StopError) throw err; }
  return d.getObj(n, g);
}
const DEVICE = (c) => (c.length === 1 ? [c[0], c[0], c[0]] : c.length === 3 ? c : c.length === 4 ? [0, 1, 2].map((i) => (1 - c[i]) * (1 - c[3])) : null);
async function rawReader(bytes, pace) {
  const d = new Doc(bytes, { ...DEFAULT_LIMITS, maxFileBytes: 1 << 30 });
  await d.load();
  const nums = async (o, key) => {
    let a = get(o, key);
    if (a && a.t === 'ref') a = await d.resolve(a);
    if (!a || a.t !== 'arr') return null;
    const out = new Float64Array(a.v.length);
    for (let i = 0; i < a.v.length; i++) {
      if ((i & 65535) === 65535) await pace();
      let n = a.v[i];
      if (n && n.t === 'ref') n = await d.resolve(n);
      if (!n || n.t !== 'num' || !Number.isFinite(n.v)) return null;
      out[i] = n.v;
    }
    return out;
  };
  const read = async (id) => {
    const m = /^(\d+)R(\d*)$/.exec(id || '');
    if (!m) return null;
    const o = await pacedObj(d, bytes, +m[1], m[2] ? +m[2] : 0, pace);
    if (!o || o.t !== 'dict') return null;
    const ic = await nums(o, 'IC'), qp = await nums(o, 'QuadPoints'), name = await d.resolve(get(o, 'Name'));
    const rgb = ic && ic.length ? DEVICE([...ic].map((v) => Math.max(0, Math.min(1, v)))) : null;
    return { fill: rgb ? hex(rgb.map((v) => v * 255)) : '', quads: qp && qp.length && qp.length % 8 === 0 ? qp : null, name: name && name.t === 'name' ? name.v : '' };
  };
  // Before PDF.js reads the comments (it holds 45 to 65 times the length of a long comment text in memory: a 30 MB
  // /Contents took 1.4 GB), how many bytes the annotations of the pages take in the file, from where each object starts
  // and the next one starts (or its place inside an object stream), and the same for the objects their /Contents, /RC
  // and /T point to, once for each annotation that points there (each is read again into memory). An annotation's
  // other keys are counted as FREE bytes free. Throws when the file's own structure does not hold (an object is not
  // where its cross-reference entry says): the caller then reads only small files. Stops counting over `limit`.
  const FREE = 256;
  const textBytes = async (limit) => {
    const offs = [];
    for (const e of d.xref.values()) if (e.type === 1) offs.push(e.off);
    offs.push(d.startxref, bytes.length);
    const sorted = Float64Array.from(offs).sort();
    const after = (off) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= off) lo = m + 1; else hi = m; } return lo < sorted.length ? sorted[lo] : bytes.length; };
    const streams = new Map();
    const span = async (ref) => {
      const e = d.xref.get(ref.n);
      if (!e) return 0;
      if (e.type === 1) {
        // the object must start where the entry says ("n g obj"), else the offsets cannot be trusted
        const p = new Parser(bytes, e.off);
        if (p.readUint() !== ref.n || p.readUint() < 0) throw new Error('object ' + ref.n + ' is not where the cross-reference says');
        p.expectWord('obj');
        return after(e.off) - e.off;
      }
      if (e.type !== 2) return 0;
      let s = streams.get(e.stm);
      if (!s) {
        const se = d.xref.get(e.stm);
        if (!se || se.type !== 1) return 0;
        const st = d.parseIndirectAt(se.off, e.stm, se.gen).value;
        const data = await d.streamData(st);
        const first = await d.resolve(get(st.dict, 'First')), N = await d.resolve(get(st.dict, 'N'));
        const p = new Parser(data, 0, first.v), offsets = [];
        for (let i = 0; i < N.v; i++) { p.readUint(); offsets.push(p.readUint()); }
        s = { offsets, size: data.length - first.v };
        streams.set(e.stm, s);
      }
      const k = e.idx;
      return k < s.offsets.length ? (k + 1 < s.offsets.length ? s.offsets[k + 1] : s.size) - s.offsets[k] : 0;
    };
    let total = 0, nodes = 0;
    const seen = new Set();
    const todo = [get(await d.resolve(d.rootRef), 'Pages')];
    while (todo.length) {
      const ref = todo.pop();
      if (!ref || ref.t !== 'ref' || seen.has(ref.n) || ++nodes > 200000) continue;
      seen.add(ref.n);
      if ((nodes & 1023) === 0) await pace();
      await span(ref); // (checks the object is where its entry says)
      const node = await d.resolve(ref);
      if (!node || node.t !== 'dict') continue;
      const kids = await d.resolve(get(node, 'Kids'));
      if (kids && kids.t === 'arr') { for (const k of kids.v) todo.push(k); continue; }
      const annots = await d.resolve(get(node, 'Annots'));
      if (!annots || annots.t !== 'arr') continue;
      const done = new Set();
      for (const a of annots.v) {
        if (!a || a.t !== 'ref' || done.has(a.n)) continue;
        done.add(a.n);
        if ((done.size & 255) === 0) await pace();
        total += Math.max(0, (await span(a)) - FREE);
        if (total > limit) return total;
        // the values it points to (read only now: the annotation's own size is under the limit)
        const o = await pacedObj(d, bytes, a.n, a.g, pace);
        if (!o || o.t !== 'dict') continue;
        for (const k of ['Contents', 'RC', 'T']) { const v = get(o, k); if (v && v.t === 'ref') total += await span(v); }
        if (total > limit) return total;
      }
    }
    return total;
  };
  return { read, textBytes };
}

// ---------- one file ----------
// pdfjs: the PDF.js module; bytes: the file (Uint8Array; PDF.js gets a copy); options: getDocument options (worker,
// fonts); signal (AbortSignal): Stop; onProgress({ page, pages, what, done, total }). Returns { pages, labels, comments,
// counts, raw } or { error: { code, limit? } } (code: empty | not-pdf | password | damaged | too-many | text-too-long |
// letters-too-many | stopped). Never throws for a file. The caller refuses encrypted files before (hasEncrypt).
export async function readComments(pdfjs, bytes, options = {}, limits = LIMITS, { signal, onProgress } = {}) {
  if (!bytes || !bytes.length) return { error: { code: 'empty' } };
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  if (!head.includes('%PDF-')) return { error: { code: 'not-pdf' } };
  const where = { page: 0, pages: 0 };
  const pace = pacer(signal, onProgress ? (step) => onProgress({ ...where, ...step }) : null);
  // PDF.js's own promises may never settle once its task is destroyed: every wait on it also ends on Stop
  let quit = null;
  const ended = signal ? new Promise((_, no) => { quit = () => no(new StopError()); if (signal.aborted) quit(); }) : null;
  if (ended) ended.catch(() => {});
  pace.wait = (x) => (ended ? Promise.race([x, ended]) : x);
  let raw = null, task = null;
  const stop = () => { if (quit) quit(); if (task) task.destroy().catch(() => {}); };
  if (signal) signal.addEventListener('abort', stop);
  try {
    try { raw = await rawReader(bytes, pace); } catch (e) { if (e instanceof StopError) throw e; raw = null; }
    // the comments' size counted from the file before PDF.js reads it; when the file's own structure does not hold (a
    // cross-reference that is missing, false or out of order: PDF.js rebuilds it and reads everything), only files up
    // to limits.unsafeBytes are read (memory.csv: such a file of 8 MiB, all of it one comment, was read in 0.67 GB)
    let counted = null;
    if (raw) { try { counted = await raw.textBytes(limits.text); } catch (e) { if (e instanceof StopError) throw e; counted = null; } }
    if (counted != null && counted > limits.text) return { error: { code: 'text-too-long', limit: limits.text } };
    if (counted == null && bytes.length > limits.unsafeBytes) return { error: { code: 'damaged-large', limit: limits.unsafeBytes } };
    if (signal && signal.aborted) throw new StopError();
    task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: true, fontExtraProperties: false, stopAtErrors: false, ...options });
    let doc;
    try { doc = await pace.wait(task.promise); } catch (e) {
      if (signal && signal.aborted) throw new StopError();
      if (((e && e.name) || '') === 'PasswordException') return { error: { code: 'password' } };
      return { error: { code: 'damaged', why: String((e && e.message) || e).slice(0, 200) } };
    }
    return await readDoc(pdfjs, doc, limits, raw && raw.read, pace, where);
  } catch (e) {
    if (e instanceof StopError || (signal && signal.aborted)) return { error: { code: 'stopped' } };
    // a file PDF.js opens but cannot walk (a page tree that loops back on itself, …): this file only
    return { error: { code: 'damaged', why: String((e && e.message) || e).slice(0, 200) } };
  } finally {
    if (signal) signal.removeEventListener('abort', stop);
    if (task) { const d = task.destroy().catch(() => {}); if (!(signal && signal.aborted)) await d; }
  }
}

async function quadsOf(q, poly, pace) {
  const out = [];
  for (let i = 0; i + 7 < q.length; i += 8) {
    if ((i & 32767) === 0) await pace({ what: 'marks', done: i >> 3, total: q.length >> 3 });
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]], ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
    out.push({ box: [Math.min(xs[0], xs[1], xs[2], xs[3]), Math.min(ys[0], ys[1], ys[2], ys[3]), Math.max(xs[0], xs[1], xs[2], xs[3]), Math.max(ys[0], ys[1], ys[2], ys[3])], poly: poly ? polyOf([0, 1, 2, 3].map((k) => [xs[k], ys[k]])) : null });
  }
  return out;
}

async function readDoc(pdfjs, doc, limits, raw, pace, where) {
  const n = doc.numPages;
  where.pages = n;
  let labels = null;
  try { labels = await pace.wait(doc.getPageLabels()); } catch (e) { if (e instanceof StopError) throw e; labels = null; }
  const counts = { popups: 0, links: 0, fields: 0, other: 0, otherKinds: new Map(), textPages: 0, noTextPages: 0, cutPages: 0, rawMissed: 0, text: 0, letters: 0 };
  const rows = [], byId = new Map();
  const budget = { checks: limits.checks };
  let total = 0, columnPages = 0, layoutCut = 0, unsurePages = 0;
  for (let p = 1; p <= n; p++) {
    where.page = p;
    if (pace.tell) pace.tell({ what: 'page' });
    await pace({ what: 'page' });
    const page = await pace.wait(doc.getPage(p));
    let annots = [];
    try { annots = await pace.wait(page.getAnnotations({ intent: 'any' })); } catch (e) { if (e instanceof StopError) throw e; annots = []; }
    const vp = page.getViewport({ scale: 1 }); // the page as shown: its /Rotate and crop box
    const mine = [];
    for (const a of annots) {
      const k = a.subtype;
      if (k === 'Popup') { counts.popups++; continue; }
      if (k === 'Link') { counts.links++; continue; }
      if (k === 'Widget') { counts.fields++; continue; }
      if (!MARKUP.includes(k)) { counts.other++; counts.otherKinds.set(k || '(none)', (counts.otherKinds.get(k || '(none)') || 0) + 1); continue; }
      if (++total > limits.comments) { page.cleanup(); return { error: { code: 'too-many' } }; }
      // the text the rows will hold, all files' comments together: over the limit, no rows are made
      counts.text += strOf(a.contentsObj).length + strOf(a.titleObj).length + (a.richText && typeof a.richText.str === 'string' ? a.richText.str.length : 0);
      if (counts.text > limits.text) { page.cleanup(); return { error: { code: 'text-too-long', limit: limits.text } }; }
      mine.push(a);
    }
    // the page's text, only on pages with a highlight, underline, strikethrough or squiggle
    let index = null, noText = false, cut = false, layout = null, unsureNow = false, onText = 0;
    const T = vp.transform, view = (x, y) => [T[0] * x + T[2] * y + T[4], T[1] * x + T[3] * y + T[5]];
    if (mine.some((a) => TEXT_MARKUP.includes(a.subtype))) {
      try {
        const ops = await pace.wait(page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE }));
        const names = new Set();
        for (let i = 0; i < ops.fnArray.length; i++) {
          if (ops.fnArray[i] === pdfjs.OPS.setFont) names.add(ops.argsArray[i][0]);
          else if (ops.fnArray[i] === pdfjs.OPS.setGState) for (const kv of ops.argsArray[i][0] || []) if (kv && kv[0] === 'Font' && kv[1]) names.add(kv[1][0]);
        }
        const fonts = new Map();
        await pace.wait(Promise.all([...names].map((id) => new Promise((done) => { try { page.commonObjs.get(id, (f) => { fonts.set(id, f); done(); }); } catch { done(); } }))));
        const r = await pageGlyphs(ops, (id) => fonts.get(id), pdfjs.OPS, limits.glyphsPerPage, pace);
        cut = r.cut;
        if (cut) counts.cutPages++;
        counts.letters += r.glyphs.n;
        if (counts.letters > limits.letters) { page.cleanup(); return { error: { code: 'letters-too-many', limit: limits.letters } }; }
        index = await glyphIndex(r.glyphs, pace);
        noText = true;
        for (let i = 0; i < r.glyphs.n && noText; i++) { const u = r.glyphs.u[i]; if (!BAD.test(u) && u.trim()) noText = false; }
      } catch (e) { if (e instanceof StopError) throw e; index = null; noText = true; }
      counts.textPages++; if (noText) counts.noTextPages++;
      // the page's layout, for the reading order of the notes only (a failure leaves the page read from the top down and
      // the text under the marks as it is)
      if (index) {
        try { layout = await pageLayout(index.g, T, vp.width, limits.layoutLetters || LIMITS.layoutLetters, pace); } catch (e) { if (e instanceof StopError) throw e; console.warn(e); layout = null; }
        if (layout && layout.splits.length) columnPages++;
        if (layout && layout.cut) layoutCut++;
        unsureNow = !!(layout && layout.unsure);
      }
    }
    for (const a of mine) {
      await pace({ what: 'page' });
      const flags = [];
      let own = null;
      if (raw) { try { own = await raw(a.id); } catch (e) { if (e instanceof StopError) throw e; own = null; } }
      if (!own) counts.rawMissed++;
      const author = clean(strOf(a.titleObj));
      let text = clean(strOf(a.contentsObj));
      if (!text && a.richText) { text = richTextOf(a.richText); if (text) flags.push('rich-only'); }
      let pos = '';
      if (a.rect) {
        const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]), [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
        pos = `${Math.round(Math.min(x1, x2))}, ${Math.round(Math.min(y1, y2))}`;
      }
      const row = { id: a.id || null, page: p, label: labels && labels[p - 1] != null ? String(labels[p - 1]) : '', kind: a.subtype, author, text,
        mod: pdfDate(a.modificationDate), created: pdfDate(a.creationDate), color: hex(a.color), fill: own ? own.fill : '', stamp: own && a.subtype === 'Stamp' ? own.name : '',
        pos, irt: a.inReplyTo || null, rt: a.replyType || null, state: a.state || null, model: a.stateModel || null, marked: null, flags, file: null };
      if (a.subtype === 'FileAttachment' && a.file && typeof a.file.filename === 'string') row.file = a.file.filename;
      if (a.annotationFlags & (2 | 32)) flags.push('hidden'); // Hidden, NoView (Table 165)
      if (TEXT_MARKUP.includes(a.subtype)) {
        let quads = [];
        if (own && own.quads) quads = await quadsOf(own.quads, true, pace);
        else if (a.quadPoints && a.quadPoints.length >= 8) quads = await quadsOf(a.quadPoints, false, pace);
        else if (a.rect) { quads = [{ box: [a.rect[0], a.rect[1], a.rect[2], a.rect[3]], poly: null }]; flags.push('no-quads'); }
        if (!index || (noText && !cut)) { row.marked = ''; flags.push('no-text-page'); }
        else {
          const m = await markedText(index, quads, budget, pace);
          row.marked = m.text;
          if (m.keep !== m.text) row.keep = m.keep;
          // where its text starts: the first letter's left end and baseline, its height; first: that letter (two marks
          // that start on the same letter start at the same place)
          if (m.first >= 0) { const g = index.g, f = m.first, o = view(g.ox[f], g.oy[f]); row.at = [o[0], o[1]]; row.first = f; }
          flags.push(...m.flags);
          if (!m.flags.includes('text-limit')) {
            if (m.empty === m.quads) flags.push('no-text-under');
            else if (m.empty) flags.push('partly');
          }
          if (cut) flags.push('page-cut');
        }
      }
      // where the row starts on the page as shown, for the reading order of the notes: the first letter under a mark
      // (left end and baseline: at; first: that letter) or the annotation's rectangle (at: top left corner, y: its
      // middle); band, col and line: its place in the page's layout (pageLayout: the line of its first letter, else
      // the line nearest to y; a page not laid out: line is y)
      let y = null;
      if (!row.at && a.rect) { const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]), [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]); row.at = [Math.min(x1, x2), Math.min(y1, y2)]; y = (y1 + y2) / 2; }
      if (!row.at) row.at = [0, 0];
      if (y == null) y = row.at[1];
      const pl = layout ? layout.place(row.at[0], y, row.first) : { band: 0, col: 0, line: null };
      row.band = pl.band; row.col = pl.col; row.line = pl.line == null ? y : pl.line;
      if (row.first != null) onText++;
      rows.push(row);
      if (row.id) { if (byId.has(row.id)) flags.push('duplicate-id'); else byId.set(row.id, row); }
    }
    if (unsureNow && onText >= 2) unsurePages++;
    page.cleanup();
  }
  // columnPages: pages with marks on text found to have more than one column; layoutCut: such pages of more letters than
  // LIMITS.layoutLetters, read from the top down; unsurePages: pages with two or more marks on text and a gap that may
  // part columns but was not taken, read from the top down (the notes say each; not counts of rows)
  return { columnPages, layoutCut, unsurePages, pages: n, labels: labels && labels.some((l, i) => l != null && String(l) !== String(i + 1)) ? labels.map(String) : null, raw: !!raw, ...arrange(rows, byId), counts: { ...counts, otherKinds: [...counts.otherKinds] } };
}

// Replies, groups and states: a state change (12.5.6.3) is not a row of its own but the Status of what it answers;
// rows get their No. (document order), the No. they answer and their depth.
const STATE_ORDER = (r) => (r.mod && r.mod.utc ? r.mod.utc.serial : null);
export function arrange(rows, byId) {
  const states = new Map(), listed = [];
  for (const r of rows) {
    const target = r.irt ? byId.get(r.irt) : null;
    if (r.kind === 'Text' && r.state && r.irt && target && target !== r) { if (!states.has(target)) states.set(target, []); states.get(target).push(r); continue; }
    listed.push(r);
  }
  listed.forEach((r, i) => { r.no = i + 1; });
  const noOf = new Map(listed.map((r) => [r, r.no]));
  for (const r of listed) {
    r.parent = null; r.group = null; r.depth = 0;
    if (!r.irt) continue;
    const t = byId.get(r.irt);
    if (t === r) { r.flags.push('reply-loop'); continue; } // answers itself: the shortest loop
    if (!t || !noOf.has(t)) { r.flags.push('parent-missing'); continue; }
    if (r.rt === 'Group') { r.group = noOf.get(t); r.flags.push('group'); r.text = ''; continue; } // PDF.js gives a grouped one the text of the other
    r.parent = noOf.get(t);
  }
  // loops broken at the first of each (listed as a comment of its own), then each depth once (a chain of 200,000
  // replies stays linear: every row is walked once)
  const byNo = new Map(listed.map((r) => [r.no, r]));
  const run = new Map();
  for (const r of listed) {
    let c = r;
    const path = [];
    while (c && !run.has(c.no)) { run.set(c.no, r.no); path.push(c.no); c = c.parent != null ? byNo.get(c.parent) : null; }
    if (c && run.get(c.no) === r.no) { // back on this walk: a loop from c round to c
      const loop = path.slice(path.indexOf(c.no));
      let lo = Infinity; for (const k of loop) if (k < lo) lo = k;
      const first = byNo.get(lo); first.parent = null; first.flags.push('reply-loop');
    }
  }
  const depth = new Map();
  for (const r of listed) {
    const up = [];
    let c = r;
    while (c && !depth.has(c.no)) { up.push(c); c = c.parent != null ? byNo.get(c.parent) : null; }
    const base = c ? depth.get(c.no) + 1 : 0; // up[last] answers c (or nothing: a comment, depth 0)
    for (let k = up.length - 1; k >= 0; k--) depth.set(up[k].no, base + (up.length - 1 - k));
    r.depth = depth.get(r.no);
  }
  for (const r of listed) {
    r.status = '';
    const s = states.get(r);
    if (!s) continue;
    // the last state each author set in each model (by /M when both have a zone, else the order in the file)
    const last = new Map();
    s.forEach((x, i) => { const k = (x.model || 'Marked') + '\u0000' + x.author; const prev = last.get(k); const a = STATE_ORDER(x), b = prev ? STATE_ORDER(prev.x) : null; if (!prev || (a != null && b != null ? a >= b : i >= prev.i)) last.set(k, { x, i }); });
    const said = [];
    for (const { x } of last.values()) said.push(`${x.state}${x.author ? ` (${x.author})` : ''}`);
    r.status = said.join('; ');
    r.stateCount = s.length;
  }
  const stateRows = [...states.values()].reduce((a, s) => a + s.length, 0);
  return { comments: listed, stateRows };
}
