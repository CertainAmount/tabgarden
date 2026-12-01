// Page numbers for PDF pages, written as real text (Helvetica, a standard font, no picture), with pdf-lib only.
// Used by src/tools/add-page-numbers.js in the browser and by tests/page-numbers.mjs in Node, so nothing here touches
// the page. The geometry follows src/pdf-stamp.js (Watermark PDF): the visible box is the CropBox cut to the MediaBox,
// and a page turned by /Rotate is measured as a reader shows it, so the number stands upright in the chosen corner.
//
// Each numbered page gets one small content stream after its own content (the page's streams are wrapped in the
// document's shared "q" stream and the new one starts with "Q", as in Watermark PDF, so a transform or colour the page
// leaves set cannot move or recolour the number), and the font under a free name in its font resources. The number is
// marked as a pagination artifact (header or footer), the tag accessible PDFs use for page furniture.
import { visibleBox, normRotate, unsupported, normalizeText } from './pdf-stamp.js';

export const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
export const FORMATS = { n: '{n}', page: 'Page {n}', slash: '{n} / {total}', of: 'Page {n} of {total}' };
export const UNITS = { mm: 72 / 25.4, in: 72, pt: 1 }; // points per unit
export const LIMITS = { start: [0, 999999], size: [4, 72], margin: [0, 1000] }; // start number; font size and distance in pt

// The words for one page: {n} is its number, {total} the number of the last page (both as plain digits)
export const label = (pattern, n, total) => normalizeText(String(pattern).replace(/\{(n|total)\}/g, (m, k) => String(k === 'n' ? n : total)));

// Which pages get which number. count: pages in the file; start: the first number; skip: the first `skip` pages get
// none; countSkipped: those pages are counted all the same (page skip+1 then shows start+skip); pages: zero-based
// indices that may show a number (null: all), the others are counted but show none. total = the number of the last
// page, whether or not it shows one. Returns { items: [{ i, n }], total }.
export function plan(count, { start = 1, skip = 0, countSkipped = false, pages = null } = {}) {
  skip = Math.max(0, Math.min(count, Math.floor(skip) || 0));
  const first = countSkipped ? 0 : skip; // the page that is number `start`
  const total = start + (count - 1 - first);
  const allow = pages ? new Set(pages) : null;
  const items = [];
  for (let i = skip; i < count; i++) if (!allow || allow.has(i)) items.push({ i, n: start + (i - first) });
  return { items, total };
}

// Where the text starts on a page: the text matrix [a b c d e f] (pure geometry, exported for the tests).
// box: visible box [x0 y0 x1 y1]; rot: normalized /Rotate; w: text width, asc: height above the baseline (both at the
// font size); pos: one of POSITIONS; margin: distance in pt from the shown page's edges to the text (bottom: to the
// baseline; top: to the top of the capital letters and digits; sides: to the start or end of the text);
// swap: put left as right and right as left (even pages, for double-sided printing).
// On a page too small for that distance the text moves towards the edge so it stays inside (fit: false); desc, the
// depth of letters such as g and p below the baseline, is kept on the page too (a bottom distance under it moves up).
export function textMatrix(box, rot, { w, asc, desc = 0 }, { pos = 'bottom-center', margin = 28.35 } = {}, swap = false) {
  let [v, h] = pos.split('-');
  if (swap && h !== 'center') h = h === 'left' ? 'right' : 'left';
  const [x0, y0, x1, y1] = box, W = x1 - x0, H = y1 - y0;
  const side = rot === 90 || rot === 270;
  const Dw = side ? H : W, Dh = side ? W : H; // the page as the reader shows it
  let X = h === 'left' ? margin : h === 'right' ? Dw - margin - w : (Dw - w) / 2;
  let Y = v === 'bottom' ? margin : Dh - margin - asc;
  const cX = Math.max(0, Math.min(X, Dw - w)), cY = Math.max(Math.min(desc, Dh - asc), Math.min(Y, Dh - asc));
  const fit = Math.abs(cX - X) < 1e-6 && Math.abs(cY - Y) < 1e-6;
  X = cX; Y = cY;
  // the shown page's lower left corner in the page's own space, and its x direction (the viewer turns the page
  // clockwise by rot, so the shown x axis is the page's own axis turned counter-clockwise by rot)
  const [ox, oy, ux, uy] = { 0: [x0, y0, 1, 0], 90: [x1, y0, 0, 1], 180: [x1, y1, -1, 0], 270: [x0, y1, 0, -1] }[rot];
  const vx = -uy, vy = ux;
  return { m: [ux, uy, vx, vy, ox + X * ux + Y * vx, oy + X * uy + Y * vy], fit, h, v };
}

// The shown page's width and height in pt (a page turned a quarter shows its height as its width)
export const shownSize = ([x0, y0, x1, y1], rot) => (rot === 90 || rot === 270 ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0]);

// Characters of Helvetica (Windows-1252) that reach below the baseline more than a rounding: only words with one of them
// keep room under the baseline at the bottom edge (digits alone sit on it)
export const TAILS = /[gjpqyQJ,;()[\]{}\/|@$_§µçÇ¸¶ƒ‚„]/;
export const hasTail = (text) => TAILS.test(text);

const num = (v) => { const s = (Math.abs(v) < 1e-9 ? 0 : v).toFixed(4); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };

// items: [{ i (zero-based page), text, swap }]; style: { size (pt), color [r, g, b] 0..1, pos, margin (pt) }.
// onPage(k, n) after each page. Returns { pages: pages numbered, moved: pages where the text was moved in to fit,
// smaller: pages where it was also made smaller (words wider or taller than the shown page) }.
export async function addPageNumbers(L, doc, font, items, style, onPage) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFStream } = L;
  const ctx = doc.context;
  for (const it of items) { const bad = unsupported(font, it.text); if (bad.length) throw new Error('characters the font cannot write: ' + bad.join('')); }
  const size = Math.min(LIMITS.size[1], Math.max(LIMITS.size[0], Number(style.size) || 10));
  const margin = Math.max(0, Number(style.margin) || 0);
  const [r, g, b] = (style.color || [0, 0, 0]).map((v) => Math.min(1, Math.max(0, v)));
  const asc = font.heightAtSize(size, { descender: false }); // Helvetica: 0.718 of the size, the height of its capitals
  const desc = font.heightAtSize(size) - asc; // Helvetica: 0.207 of the size, below the baseline
  const all = doc.getPages();

  const RES = PDFName.of('Resources'), FONT = PDFName.of('Font'), CONTENTS = PDFName.of('Contents');
  const resOf = (node) => { // as in src/pdf-stamp.js: a page with inherited resources gets its own copy
    const own = node.get(RES);
    if (own) { const d = ctx.lookupMaybe(own, PDFDict); if (d) return { dict: d }; }
    const inh = own ? null : ctx.lookupMaybe(node.getInheritableAttribute(RES), PDFDict);
    return { dict: inh ? inh.clone(ctx) : ctx.obj({}), set: true };
  };
  const plans = items.filter((it) => it.i >= 0 && it.i < all.length).map((it) => ({ ...it, page: all[it.i], res: resOf(all[it.i].node) }));
  const taken = new Set();
  for (const p of plans) { const f = ctx.lookupMaybe(p.res.dict.get(FONT), PDFDict); if (f) for (const k of f.keys()) taken.add(k.asString()); }
  let name = '/TgPn'; for (let n = 1; taken.has(name); n++) name = `/TgPn${n}`;
  const NAME = PDFName.of(name.slice(1));

  const pushRef = ctx.getPushGraphicsStateContentStream(); // the shared "q" stream
  let moved = 0, smaller = 0;
  const placed = []; // per numbered page: { i, m (text matrix), w, asc, desc, size } in the page's own space
  for (const [k, p] of plans.entries()) {
    const node = p.page.node;
    const box = visibleBox(L, p.page), rot = normRotate(p.page.getRotation().angle);
    // words wider (or taller) than the shown page are made smaller on that page, just enough to fit
    const [Dw, Dh] = shownSize(box, rot), w0 = font.widthOfTextAtSize(p.text, size);
    const fsz = w0 > Dw || asc + desc > Dh ? Math.floor(size * Math.min(Dw / w0, Dh / (asc + desc)) * 100) / 100 : size;
    const k = fsz / size;
    const tail = hasTail(p.text) ? desc * k : 0;
    const t = textMatrix(box, rot, { w: w0 * k, asc: asc * k, desc: tail }, { pos: style.pos, margin }, p.swap);
    placed.push({ i: p.i, m: t.m, w: w0 * k, asc: asc * k, desc: desc * k, size: fsz });
    if (!t.fit) moved++;
    if (fsz !== size) smaller++;
    const kind = t.v === 'top' ? 'Header' : 'Footer';
    const ops = `\nQ\n/Artifact <</Type /Pagination /Subtype /${kind}>> BDC\nq ${num(r)} ${num(g)} ${num(b)} rg\nBT 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr ${name} ${num(fsz)} Tf ${t.m.map(num).join(' ')} Tm ${font.encodeText(p.text).toString()} Tj ET\nQ\nEMC\n`;
    const ref = ctx.register(ctx.flateStream(ops));
    if (p.res.set) node.set(RES, p.res.dict);
    const fRaw = p.res.dict.get(FONT);
    let fd = ctx.lookupMaybe(fRaw, PDFDict);
    if (!fd) { fd = ctx.obj({}); p.res.dict.set(FONT, fd); } else if (!(fRaw instanceof PDFRef) && p.res.set) { fd = fd.clone(ctx); p.res.dict.set(FONT, fd); }
    fd.set(NAME, font.ref);
    const raw = node.get(CONTENTS);
    let own = [];
    if (raw) { const v = ctx.lookup(raw); if (v instanceof PDFArray) own = v.asArray(); else if (v instanceof PDFStream) own = [raw instanceof PDFRef ? raw : ctx.register(v)]; }
    node.set(CONTENTS, ctx.obj([pushRef, ...own, ref]));
    if (onPage) await onPage(k + 1, plans.length);
  }
  return { pages: plans.length, moved, smaller, placed };
}

// The pages to number, each with its words and whether it is an even page of the file (left and right swap there
// when asked). opts: plan() options and { pattern, swapEven }.
export function numberItems(count, opts) {
  const { items, total } = plan(count, opts);
  return { total, items: items.map(({ i, n }) => ({ i, n, text: label(opts.pattern, n, total), swap: !!opts.swapEven && (i + 1) % 2 === 0 })) };
}
