// Page size for Organize PDF Pages: puts chosen pages on one paper size (A4, US Letter, US Legal, A3, A5, or the
// size of the first or the largest page) without drawing them again. The page's own content stream stays as it is;
// two small streams around it scale and centre it (q <matrix> cm <crop rectangle> re W n ... Q), the page boxes are
// set to the new size, and annotation rectangles and link destinations on the page are moved by the same matrix
// (annotations wholly outside the visible box are taken off, dropOffBox()). The clip hides content drawn outside the
// old visible box, but text there stays in the stream: pdftotext and PDF.js text extraction still read it when it
// now falls inside the new, larger page (measured 2026-11-30, Poppler 26.11.0, PDF.js 4.10.38).
// A content stream with more Q than q (review 2026-11-29: Q Q Q at the start undid the matrix and the clip, in Poppler
// and PDF.js alike, also when the page was put in a form XObject) gets as many extra q after the clip as it has
// unmatched Q, so its Q restore to the scaled, clipped state; q it leaves open are closed after it (qBalance()).
// Text stays text and images keep their bytes. No browser APIs here, so tests and research scripts run it in Node.
//
// Written from the PDF specification, PDF 32000-1:2008 (the copy Adobe publishes at
// https://opensource.adobe.com/dc-acrobat-sdk-docs/pdfstandards/PDF32000_2008.pdf):
// - 7.7.3.3 page objects (Table 30): MediaBox, CropBox (default: the MediaBox), Rotate (a multiple of 90, clockwise),
//   UserUnit (size of a default user space unit in 1/72 inch, default 1.0); 7.7.3.4 inheritance of page attributes.
// - 14.11.2 page boundaries: the visible region is the crop box intersected with the media box; TrimBox, BleedBox
//   and ArtBox should lie inside the media box.
// - 7.9.5 rectangles: [llx lly urx ury], "not necessarily the lower-left and upper-right corners", so they are put
//   in order before use.
// - 8.3.2.3 user space and 8.3.4 transformation matrices: [a b c d e f] maps x' = a x + c y + e, y' = b x + d y + f;
//   here b = c = 0 and a = d = k (same scale both ways, no turn).
// - 8.4.4 graphics state operators: q, Q, cm. 8.5.4 clipping path operators: W n after a path (here one re).
// - 7.8.2 content streams: a page's /Contents array is read as one stream, split only between tokens.
// - 7.3.3 numeric objects: no exponent form, so numbers are written out in full (no rounding: the measured
//   placement depends on it, see bets/webtools/improve/2026-11-29-pagesize-prereg.md §10).
// - 12.5.2 annotation dictionaries (Rect, in default user space), 12.5.5 appearance streams (an appearance is fitted
//   to Rect, so moving and scaling Rect moves and scales it), 12.5.6 annotation types (QuadPoints, InkList,
//   Vertices, L, CL, RD), 12.3.2.2 explicit destinations ([page /XYZ left top zoom], /FitH top, /FitV left,
//   /FitR left bottom right top, /FitBH top, /FitBV left).

// Paper sizes in points (1/72 inch), short side first. A sizes are the mm values (ISO 216) times 72 / 25.4.
const MM = 72 / 25.4;
// in pt, the values most PDF makers write (pdf-lib PageSizes; ISO 216 mm rounded to 0.01 pt): an A4 page made elsewhere
// is then already the target and keeps scale 1 instead of being redrawn at 0.99999
export const PAPERS = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55], a5: [419.53, 595.28] };
export const SPECS = [...Object.keys(PAPERS), 'first', 'largest'];

// /Rotate as PDF.js reads it (the same rule as organize-pdf.js): not a multiple of 90 counts as 0, others go to 0..270
export const normRotate = (r) => { r = Number(r) || 0; return r % 90 ? 0 : ((r % 360) + 360) % 360; };

// a number for a content stream: the shortest text that reads back as the same double, without an exponent
export function num(x) {
  if (!Number.isFinite(x)) throw new Error('not a finite number: ' + x);
  let s = String(x);
  if (/e/i.test(s)) s = x.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

const order = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const empty = (r) => !(r[2] > r[0] && r[3] > r[1]);

function rectOf(L, v) {
  const { PDFArray, PDFNumber } = L;
  if (!(v instanceof PDFArray) || v.size() !== 4) return null;
  const r = [];
  for (let i = 0; i < 4; i++) { const n = v.lookup(i); if (!(n instanceof PDFNumber)) return null; r.push(n.asNumber()); }
  return r.every(Number.isFinite) ? order(r) : null;
}
// a page attribute, also when it is inherited from the page tree (7.7.3.4)
function inherited(L, node, key) {
  const { PDFDict, PDFName } = L;
  for (let d = node, i = 0; d instanceof PDFDict && i < 100; d = d.lookup(PDFName.of('Parent')), i++) { const v = d.lookup(PDFName.of(key)); if (v !== undefined) return v; }
  return undefined;
}

// The page as a viewer shows it: box = crop box ∩ media box in the page's own units (the media box alone when the
// crop box is missing, broken or does not meet it, as PDF.js does), uu = UserUnit, rot = its own /Rotate, normalized.
export function geometry(L, page) {
  const { PDFNumber } = L;
  const node = page.node;
  const media = rectOf(L, inherited(L, node, 'MediaBox')) || [0, 0, 612, 792]; // a page without one: US Letter, as PDF.js does
  const crop = rectOf(L, inherited(L, node, 'CropBox'));
  let box = crop ? meet(crop, media) : media;
  if (empty(box)) box = media;
  const u = node.lookup(L.PDFName.of('UserUnit'));
  const uu = u instanceof PDFNumber && u.asNumber() > 0 ? u.asNumber() : 1;
  const r = inherited(L, node, 'Rotate');
  return { box, media, uu, rot: normRotate(r instanceof PDFNumber ? r.asNumber() : 0) };
}
// visible width and height in points, with the page turned by its rotation (rot: total turn in degrees)
export const visible = (g, rot = g.rot) => { const w = (g.box[2] - g.box[0]) * g.uu, h = (g.box[3] - g.box[1]) * g.uu; return rot % 180 ? [h, w] : [w, h]; };

// The paper for a spec: [short, long] in points. first / largest go by the pages that will be saved (sizes: visible
// [w, h] of each, in the saved order); largest = the greatest visible area, the first such page on a tie.
export function paperFor(spec, sizes) {
  if (PAPERS[spec]) return PAPERS[spec];
  if (!sizes.length) throw new Error('no pages');
  if (spec !== 'first' && spec !== 'largest') throw new Error('unknown page size ' + spec);
  let pick = sizes[0];
  if (spec === 'largest') { for (const s of sizes) if (s[0] * s[1] > pick[0] * pick[1]) pick = s; }
  return [Math.min(pick[0], pick[1]), Math.max(pick[0], pick[1])];
}

// Where a page goes. g: geometry(); rot: its total turn (own /Rotate + the user's); paper: [short, long];
// mode 'fit' (scale up or down so the page fills the paper inside the margin, proportions kept) or 'shrink' (as fit,
// but never more than 1); orient 'auto' (landscape paper for a page shown wider than tall), 'portrait', 'landscape';
// margin in points on every side. Returns the visible paper W × H, the unrotated media box uw × uh and the matrix
// [k 0 0 k tx ty] from the page's own units to the new page (UserUnit folded into k; the new page has none).
export function placement(g, rot, paper, { mode = 'fit', orient = 'auto', margin = 0 } = {}) {
  const [vw, vh] = visible(g, rot);
  const land = orient === 'landscape' || (orient === 'auto' && vw > vh);
  const [W, H] = land ? [paper[1], paper[0]] : [paper[0], paper[1]];
  let s = Math.min((W - 2 * margin) / vw, (H - 2 * margin) / vh);
  if (mode === 'shrink') s = Math.min(1, s);
  if (!(s > 0) || !Number.isFinite(s)) throw new Error('page cannot be placed');
  const [uw, uh] = rot % 180 ? [H, W] : [W, H];
  const k = s * g.uu, cw = g.box[2] - g.box[0], ch = g.box[3] - g.box[1];
  // centred: the crop box, scaled, sits in the middle of the new media box (centring is the same in any turn)
  const tx = (uw - k * cw) / 2 - k * g.box[0], ty = (uh - k * ch) / 2 - k * g.box[1];
  return { W, H, uw, uh, s, k, tx, ty };
}

// Applies a placement to a page of doc (pdf-lib PDFPage, already in doc): contents wrapped, boxes set, UserUnit
// removed, annotations outside the visible box taken off (added to the set offBox, which is returned), the others
// moved. Destinations pointing at it are moved by moveDestinations() afterwards.
export function applyPlacement(L, doc, page, g, p, offBox = new Set()) {
  const { PDFArray, PDFName, PDFRef, PDFStream } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context, node = page.node;
  const [x0, y0, x1, y1] = g.box;
  const contents = node.get(N('Contents'));
  const looked = contents instanceof PDFRef ? ctx.lookup(contents) : contents;
  const parts = looked instanceof PDFArray ? looked.asArray() : looked instanceof PDFStream ? [contents] : [];
  if (parts.length) {
    // a balanced stream gets exactly q ... Q; see qBalance() for the others (an unreadable one: as if balanced)
    const { excess, open } = contentBalance(L, ctx, parts);
    // a line break before Q: the last stream may end without one (7.8.2: streams join only between tokens)
    const pre = ctx.register(ctx.stream(`q ${num(p.k)} 0 0 ${num(p.k)} ${num(p.tx)} ${num(p.ty)} cm ${num(x0)} ${num(y0)} ${num(x1 - x0)} ${num(y1 - y0)} re W n\n` + 'q\n'.repeat(excess)));
    // after the streams the depth is 1 (our q) + excess (the q added for stray Q) + their own end depth, which
    // qBalance gives as open - excess: so 1 + open Q close it
    const post = ctx.register(ctx.stream('\n' + 'Q\n'.repeat(1 + open)));
    node.set(N('Contents'), ctx.obj([pre, ...parts, post]));
  }
  const T = (x, y) => [p.k * x + p.tx, p.k * y + p.ty];
  const shown = [...T(x0, y0), ...T(x1, y1)]; // where the visible part of the old page lands
  node.set(N('MediaBox'), ctx.obj([0, 0, p.uw, p.uh]));
  node.delete(N('CropBox')); // the crop box is now the whole media box (its default)
  for (const b of ['TrimBox', 'BleedBox', 'ArtBox']) { // moved with the content, kept inside what is shown
    const r = rectOf(L, node.lookup(N(b)));
    if (!r) { node.delete(N(b)); continue; }
    const m = meet(order([...T(r[0], r[1]), ...T(r[2], r[3])]), shown);
    if (empty(m)) node.delete(N(b)); else node.set(N(b), ctx.obj(m));
  }
  node.delete(N('UserUnit'));
  dropOffBox(L, page, g.box, offBox);
  moveAnnotations(L, doc, page, p);
  return offBox;
}

// Annotations whose Rect does not meet the visible box were not shown (a viewer shows the crop box only); moved with
// the page they would land in the margin or beside a narrower page and show, appearance text and all (2026-11-30:
// a note right of the crop box showed and pdftotext read it on A4 with a margin). They are taken off /Annots, and so
// is a pop-up whose parent note was. A pop-up whose parent stays is kept wherever it is (closed unless opened). An
// annotation that only partly meets the box is kept whole: its outer part shows after the change (not clipped).
// A Rect with no area (a /Text note given as a point [x y x y], a line) is kept when it lies inside the box or on its
// edge: meet() alone would call it empty and take a note inside off (review 2026-11-30). A widget with no area (an
// unseen signature box, often [0 0 0 0]) draws nothing wherever it is and is always kept. The annotations taken off, pop-ups not counted (they belong to their note), are added to the set
// offBox; a set, so one annotation listed on two pages is counted once.
const touches = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
function dropOffBox(L, page, box, offBox) {
  const { PDFDict, PDFName } = L;
  const N = (n) => PDFName.of(n), an = page.node.Annots();
  if (!an) return;
  const gone = new Set();
  for (let i = 0; i < an.size(); i++) {
    const a = an.lookup(i);
    if (!(a instanceof PDFDict) || a.lookup(N('Subtype')) === N('Popup')) continue;
    const r = rectOf(L, a.lookup(N('Rect')));
    const flat = r && empty(r); // no area: a point or a line
    if (flat && a.lookup(N('Subtype')) === N('Widget')) continue; // draws nothing anywhere (an unseen signature box)
    if (r && (flat ? !touches(r, box) : empty(meet(r, box)))) { gone.add(a); offBox.add(a); }
  }
  for (let i = 0; i < an.size(); i++) {
    const a = an.lookup(i);
    if (a instanceof PDFDict && a.lookup(N('Subtype')) === N('Popup') && gone.has(a.lookup(N('Parent')))) gone.add(a);
  }
  for (let i = an.size() - 1; i >= 0; i--) if (gone.has(an.lookup(i))) an.remove(i);
}

// q (save) and Q (restore) in content stream bytes, as operators only: not inside literal or hex strings, names,
// comments, dictionaries or inline image data (BI ... ID <data> EI, 8.9.7; the data ends at the first EI with white
// space before it and white space or the end after it, as PDF.js and Poppler look for it). excess: the most Q met
// with no q of the stream open (they would restore a state from before the stream); open: q still open at the end,
// counted after those Q. 7.2.2 character set: white space 0 9 10 12 13 32, delimiters ( ) < > [ ] { } / %.
export function qBalance(b) {
  const n = b.length, ws = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
  const delim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
  const regular = (c) => c !== undefined && !ws(c) && !delim(c);
  let depth = 0, low = 0, i = 0;
  while (i < n) {
    const c = b[i];
    if (ws(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // comment
    if (c === 40) { // literal string: balanced parentheses, \ escapes the next byte
      let lvl = 1; i++;
      while (i < n && lvl) { const x = b[i++]; if (x === 92) i++; else if (x === 40) lvl++; else if (x === 41) lvl--; }
      continue;
    }
    if (c === 60 && b[i + 1] !== 60) { while (i < n && b[i] !== 62) i++; i++; continue; } // hex string
    if (c === 47) { i++; while (i < n && regular(b[i])) i++; continue; } // name
    if (delim(c)) { i += c === 60 || c === 62 ? (b[i + 1] === c ? 2 : 1) : 1; continue; } // << >> [ ] { } and strays
    let j = i; while (j < n && regular(b[j])) j++;
    const len = j - i;
    if (len === 1 && c === 113) depth++; // q
    else if (len === 1 && c === 81) { depth--; if (depth < low) low = depth; } // Q
    else if (len === 2 && c === 73 && b[i + 1] === 68) { // ID: one white-space byte, then data up to EI
      j += 1;
      while (j < n && !(b[j] === 69 && b[j + 1] === 73 && ws(b[j - 1]) && (j + 2 >= n || ws(b[j + 2]) || delim(b[j + 2])))) j++;
      j += 2;
    }
    i = j;
  }
  return { excess: -low, open: depth - low };
}
// the balance of a page's /Contents parts read as one stream (7.8.2); { 0, 0 } when a part cannot be decoded
function contentBalance(L, ctx, parts) {
  const { PDFRawStream, decodePDFRawStream } = L;
  try {
    const bytes = parts.map((r) => {
      const s = ctx.lookup(r);
      if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
      if (s && typeof s.getUnencodedContents === 'function') return s.getUnencodedContents();
      throw new Error('not a stream');
    });
    const all = new Uint8Array(bytes.reduce((t, x) => t + x.length + 1, 0));
    let at = 0; for (const x of bytes) { all.set(x, at); at += x.length; all[at++] = 10; }
    return qBalance(all);
  } catch { return { excess: 0, open: 0 }; }
}

const seenAnnots = new WeakSet();
function moveAnnotations(L, doc, page, p) {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = L;
  const N = (n) => PDFName.of(n), ctx = doc.context;
  const an = page.node.Annots();
  if (!an) return;
  const pts = (arr) => { // an array of numbers as x, y pairs, moved in place
    if (!(arr instanceof PDFArray)) return;
    for (let i = 0; i + 1 < arr.size(); i += 2) {
      const x = arr.lookup(i), y = arr.lookup(i + 1);
      if (!(x instanceof PDFNumber) || !(y instanceof PDFNumber)) continue;
      arr.set(i, PDFNumber.of(p.k * x.asNumber() + p.tx)); arr.set(i + 1, PDFNumber.of(p.k * y.asNumber() + p.ty));
    }
  };
  const move = (a) => {
    if (!(a instanceof PDFDict) || seenAnnots.has(a)) return;
    seenAnnots.add(a);
    const r = rectOf(L, a.lookup(N('Rect')));
    if (r) a.set(N('Rect'), ctx.obj([p.k * r[0] + p.tx, p.k * r[1] + p.ty, p.k * r[2] + p.tx, p.k * r[3] + p.ty]));
    for (const key of ['QuadPoints', 'Vertices', 'L', 'CL']) pts(a.lookup(N(key)));
    const ink = a.lookup(N('InkList'));
    if (ink instanceof PDFArray) for (let i = 0; i < ink.size(); i++) pts(ink.lookup(i));
    const rd = a.lookup(N('RD')); // distances inside Rect: scaled only
    if (rd instanceof PDFArray) for (let i = 0; i < rd.size(); i++) { const v = rd.lookup(i); if (v instanceof PDFNumber) rd.set(i, PDFNumber.of(v.asNumber() * p.k)); }
    move(a.lookup(N('Popup'))); // a note's pop-up sits on the same page
  };
  for (let i = 0; i < an.size(); i++) move(an.lookup(i));
}

// Explicit destinations ([page /XYZ left top zoom] and the other forms) that point at a moved page get the same
// matrix, so a table-of-contents link still lands on the same spot. moved: Map(page ref string -> placement).
// Looks at every annotation of every page in doc (a link on an unchanged page can point at a moved one).
export function moveDestinations(L, doc, moved) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } = L;
  const N = (n) => PDFName.of(n);
  const done = new WeakSet();
  const dest = (d) => {
    if (!(d instanceof PDFArray) || done.has(d) || d.size() < 2) return;
    done.add(d);
    const pg = d.get(0), p = pg instanceof PDFRef && moved.get(pg.toString());
    if (!p) return;
    const at = (i, f) => { const v = d.lookup(i); if (v instanceof PDFNumber) d.set(i, PDFNumber.of(f(v.asNumber()))); };
    const X = (x) => p.k * x + p.tx, Y = (y) => p.k * y + p.ty;
    const kind = d.lookup(1);
    if (kind === N('XYZ')) { at(2, X); at(3, Y); }
    else if (kind === N('FitH') || kind === N('FitBH')) at(2, Y);
    else if (kind === N('FitV') || kind === N('FitBV')) at(2, X);
    else if (kind === N('FitR')) { at(2, X); at(3, Y); at(4, X); at(5, Y); }
  };
  const action = (act, depth = 0) => {
    if (!(act instanceof PDFDict) || depth > 20) return;
    if (act.lookup(N('S')) === N('GoTo')) dest(act.lookup(N('D')));
    const next = act.lookup(N('Next'));
    if (next instanceof PDFDict) action(next, depth + 1);
    else if (next instanceof PDFArray) for (let i = 0; i < next.size(); i++) action(next.lookup(i), depth + 1);
  };
  for (const page of doc.getPages()) {
    const an = page.node.Annots();
    if (an) for (let i = 0; i < an.size(); i++) { const a = an.lookup(i); if (a instanceof PDFDict) { dest(a.lookup(N('Dest'))); action(a.lookup(N('A'))); } }
  }
}

// The visible size of each page that will be saved, from the source file. keep: [{ orig, rot }] in the saved order,
// rot = the user's extra turn (90° steps). Used to pick the paper (first / largest) before anything is copied.
export function savedSizes(L, src, keep) {
  const pages = src.getPages();
  return keep.map((p) => { const g = geometry(L, pages[p.orig]); return visible(g, (g.rot + (p.rot || 0)) % 360); });
}
// Resizes the copied pages (already added to out, their /Rotate already including the user's turn). keep: as above;
// selected: Set of source page numbers (0-based) to change, or null for every page. Returns, per saved page, the
// visible size it must have ([W, H], or null for a page left as it was) and the number of pages changed.
// shared: annotations that more than one saved page listed in /Annots (review 2026-11-29, 5) and that were taken off
// the later pages because those pages got a different matrix (one annotation has one Rect, so it can only sit right
// on one of them); it stays on the first saved page that lists it, moved with that page.
export function resizeSaved(L, out, copied, keep, paper, opts, selected) {
  const moved = new Map(), expect = [], plan = [];
  const offBox = new Set();
  copied.forEach((pg, i) => {
    if (selected && !selected.has(keep[i].orig)) { plan.push(null); return; }
    const g = geometry(L, pg);
    plan.push({ g, p: placement(g, g.rot, paper, opts) });
  });
  const shared = unshareAnnotations(L, copied, plan.map((x) => x && x.p));
  copied.forEach((pg, i) => {
    if (!plan[i]) { expect.push(null); return; }
    const { g, p } = plan[i];
    applyPlacement(L, out, pg, g, p, offBox);
    moved.set(pg.ref.toString(), p);
    expect.push([p.W, p.H]);
  });
  if (moved.size) moveDestinations(L, out, moved);
  return { expect, changed: moved.size, shared, offBox: offBox.size };
}
// An annotation listed by several saved pages: kept where the matrices agree (both pages left as they are, or the
// same k, tx, ty), otherwise removed from the /Annots of every page after the first that lists it. Returns how many
// annotations were taken off a page this way.
function unshareAnnotations(L, copied, placements) {
  const { PDFDict } = L;
  const first = new Map(), gone = new Set(); // annotation dict -> placement of the first page listing it
  const same = (a, b) => a === b || (!!a && !!b && a.k === b.k && a.tx === b.tx && a.ty === b.ty);
  copied.forEach((pg, i) => {
    const an = pg.node.Annots();
    if (!an) return;
    const here = new Set();
    for (let j = an.size() - 1; j >= 0; j--) here.add(an.lookup(j));
    for (let j = an.size() - 1; j >= 0; j--) {
      const a = an.lookup(j);
      if (!(a instanceof PDFDict)) continue;
      if (!first.has(a)) continue;
      if (!same(first.get(a), placements[i])) { an.remove(j); gone.add(a); }
    }
    for (const a of here) if (a instanceof PDFDict && !first.has(a)) first.set(a, placements[i]);
  });
  return gone.size;
}
// The saved file read again from its bytes: the visible size of every page (crop ∩ media, UserUnit, /Rotate)
export async function readBack(L, bytes) {
  const d = await L.PDFDocument.load(bytes, { updateMetadata: false });
  return d.getPages().map((pg) => visible(geometry(L, pg)));
}

// "1-3, 5" -> set of 0-based page numbers in [0, n). Spaces anywhere are ignored, overlapping ranges join, "01" is
// page 1, "5-" runs to the last page and "-3" from the first (as in Split PDF). An empty list, an empty part
// ("1,,2"), 0, a backwards range (3-1), letters and a page past the end are errors (PageListError.reason:
// 'empty', 'bad' or 'out', with the part).
export class PageListError extends Error { constructor(reason, part) { super(`page list ${reason}: ${part}`); this.reason = reason; this.part = part; } }
export function parsePageList(text, n) {
  const all = String(text).trim();
  if (!all) throw new PageListError('empty', '');
  const out = new Set();
  for (const raw of all.split(',')) {
    const part = raw.replace(/\s+/g, '');
    if (!part) throw new PageListError('bad', all);
    let a, b;
    const m = part.match(/^(\d*)-(\d*)$/);
    if (/^\d+$/.test(part)) a = b = +part;
    else if (m && (m[1] || m[2])) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else throw new PageListError('bad', raw.trim());
    if (a < 1 || a > b) throw new PageListError('bad', raw.trim());
    if (b > n) throw new PageListError('out', raw.trim());
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return out;
}

// The margin field: a plain number, empty = 0. Returns points, or null when it is not one this tool can use
// (negative, not a number, more than a quarter of the paper's short side).
export const UNITS = { mm: MM, in: 72 };
export function marginPoints(text, unit, paper) {
  const t = String(text).trim();
  if (t && !/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const m = (t ? Number(t) : 0) * UNITS[unit];
  return m <= paper[0] / 4 + 1e-9 ? m : null;
}

// What the document has that page copying does not carry over: outline items (bookmarks, 12.3.3) and terminal
// form fields (12.7.3: a field whose /Kids are widgets only, or that has none), and among those, signature fields
// (12.7.4.5, /FT /Sig, inheritable). kept: Set of the page numbers (0-based) that are saved, or none for all pages;
// with it, only what belongs to a saved page is counted (review 2026-11-29, 3). A bookmark belongs to the page its
// destination names (/Dest, or the /D of a GoTo action; a named destination through /Dests or the /Names tree); a
// field to the pages whose /Annots list one of its widgets, as in pdf-pages.js. One that names no page (a web link,
// a hidden field) is counted with any pages.
function pageIndex(doc) { return new Map(doc.getPages().map((p, i) => [p.ref.toString(), i])); }
function namedDest(L, doc, name) {
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFString } = L;
  const N = (n) => PDFName.of(n), cat = doc.catalog;
  const old = cat.lookup(N('Dests'));
  let v = null;
  if (name instanceof PDFName) v = old instanceof PDFDict ? old.lookup(name) : null;
  else {
    const key = name.decodeText(), seen = new Set();
    const names = cat.lookup(N('Names'));
    const find = (node) => {
      if (!(node instanceof PDFDict) || seen.has(node) || seen.size > 10000) return null;
      seen.add(node);
      const ns = node.lookup(N('Names'));
      if (ns instanceof PDFArray) for (let i = 0; i + 1 < ns.size(); i += 2) { const k = ns.lookup(i); if ((k instanceof PDFString || k instanceof PDFHexString) && k.decodeText() === key) return ns.lookup(i + 1); }
      const kids = node.lookup(N('Kids'));
      if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) { const r = find(kids.lookup(i)); if (r) return r; }
      return null;
    };
    v = find(names instanceof PDFDict ? names.lookup(N('Dests')) : null);
    if (!v && old instanceof PDFDict) v = old.lookup(N(key));
  }
  if (v instanceof PDFDict) v = v.lookup(N('D'));
  return v instanceof PDFArray ? v : null;
}
export function countOutline(L, doc, kept) {
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString } = L;
  const N = (n) => PDFName.of(n), seen = new Set(), idx = kept && pageIndex(doc);
  const pageOf = (item) => { // page number the item goes to, or -1 for none
    let d = item.lookup(N('Dest'));
    const act = item.lookup(N('A'));
    if (d === undefined && act instanceof PDFDict && act.lookup(N('S')) === N('GoTo')) d = act.lookup(N('D'));
    if (d instanceof PDFName || d instanceof PDFString || d instanceof PDFHexString) d = namedDest(L, doc, d);
    const pg = d instanceof PDFArray && d.size() ? d.get(0) : null;
    return pg instanceof PDFRef && idx.has(pg.toString()) ? idx.get(pg.toString()) : -1;
  };
  let n = 0;
  const walk = (item) => {
    for (let it = item; it instanceof PDFDict && !seen.has(it) && seen.size < 100000; it = it.lookup(N('Next'))) {
      seen.add(it);
      if (!kept) n++; else { const p = pageOf(it); if (p < 0 || kept.has(p)) n++; }
      walk(it.lookup(N('First')));
    }
  };
  const o = doc.catalog.lookup(N('Outlines'));
  if (o instanceof PDFDict) walk(o.lookup(N('First')));
  return n;
}
function terminalFields(L, doc, kept) {
  const { PDFArray, PDFDict, PDFName } = L;
  const N = (n) => PDFName.of(n), seen = new Set(), out = [];
  const onPages = new Map(); // widget dict -> page numbers whose /Annots list it
  if (kept) doc.getPages().forEach((pg, i) => { const an = pg.node.Annots(); if (an) for (let j = 0; j < an.size(); j++) { const a = an.lookup(j); if (a instanceof PDFDict) { if (!onPages.has(a)) onPages.set(a, new Set()); onPages.get(a).add(i); } } });
  const walk = (f, ft) => {
    if (!(f instanceof PDFDict) || seen.has(f) || seen.size > 100000) return;
    seen.add(f);
    const type = f.lookup(N('FT')) instanceof PDFName ? f.lookup(N('FT')) : ft;
    const kids = f.lookup(N('Kids'));
    const all = kids instanceof PDFArray ? kids.asArray().map((_, i) => kids.lookup(i)).filter((k) => k instanceof PDFDict) : [];
    const sub = all.filter((k) => k.has(N('T')));
    if (sub.length) { sub.forEach((k) => walk(k, type)); return; }
    if (kept) { // its widgets: the kids, or the field itself when it is its own widget
      const pages = (all.length ? all : [f]).flatMap((w) => [...(onPages.get(w) || [])]);
      if (pages.length && !pages.some((p) => kept.has(p))) return;
    }
    out.push({ field: f, type });
  };
  const af = doc.catalog.lookup(N('AcroForm'));
  const fields = af instanceof PDFDict ? af.lookup(N('Fields')) : null;
  if (fields instanceof PDFArray) for (let i = 0; i < fields.size(); i++) walk(fields.lookup(i), undefined);
  return out;
}
export const countFields = (L, doc, kept) => terminalFields(L, doc, kept).length;
export const countSignatures = (L, doc, kept) => terminalFields(L, doc, kept).filter((f) => f.type === L.PDFName.of('Sig')).length;
