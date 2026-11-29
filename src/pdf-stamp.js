// Text watermark for PDF pages, written as real text (a standard font, no picture), with pdf-lib only.
// Used by src/tools/watermark-pdf.js in the browser and by tests/watermark.mjs in Node, so nothing here touches the page.
//
// How it is put in the file, so that a small file grows by a few hundred bytes and a long one by little more:
// - one Form XObject holds the text once (font size 100, with its own font, fill colour and opacity in its
//   resources), marked as a watermark artifact so screen readers and tagged-PDF tools can skip it;
// - one small content stream per distinct page geometry (size, position of the visible box, rotation) places that
//   form with a matrix (once in the middle, or a grid of copies); pages with the same geometry share that stream;
// - each chosen page gets two content references (a shared "q" before its own content, the shared placement stream
//   after it, which starts with "Q" so the page's own graphics state cannot shift or recolour the watermark) and one
//   entry in its XObject resources. Nothing else on the page changes: its text, images, notes, form fields and
//   links stay as they were, and so do bookmarks and the document information.
// The font is Helvetica with WinAnsiEncoding, one of the 14 standard fonts every PDF reader has, so no font data
// is embedded; it can only write characters of the Windows-1252 set (Western European letters). unsupported() names
// the others, so the caller can refuse them in words instead of writing broken text.

export const SIZES = { small: 0.45, medium: 0.65, large: 0.85 }; // share of the visible page the watermark spans
export const TILE_SCALE = 0.4; // a repeated watermark is this fraction of the size a single one would have
const FORM_SIZE = 100; // the form draws the text at 100 pt; the placement matrix scales it

// /Rotate as PDF.js reads it (same rule as organize-pdf.js normRotate): not a multiple of 90 counts as 0, others 0..270
export const normRotate = (r) => { r = Number(r) || 0; return r % 90 ? 0 : ((r % 360) + 360) % 360; };

// Any run of white space (tab, line break, no-break, em or ideographic space, U+2028 …) becomes one ordinary space,
// and the ends are trimmed: a watermark is one line, and the font has no glyph for most of those characters
// (pdf-lib would otherwise fail with "WinAnsi cannot encode", which reads as a broken file).
export const normalizeText = (t) => String(t).replace(/\s+/g, ' ').trim();
// The characters of `text` the font cannot write (each once, in order), [] when all can be written. Every character
// is checked, white space too: pass the text through normalizeText first.
export function unsupported(font, text) {
  const set = new Set(font.getCharacterSet());
  const bad = [];
  for (const ch of text) if (!set.has(ch.codePointAt(0)) && !bad.includes(ch)) bad.push(ch);
  return bad;
}
// How to name a character in a sentence: itself, or U+XXXX when it would not show (zero-width, control, format)
export const charName = (ch) => (/[\p{C}\p{Z}]/u.test(ch) ? 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') : ch);

const num = (v) => { const s = (Math.abs(v) < 1e-9 ? 0 : v).toFixed(4); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };

// The visible box of a page in its own coordinates: CropBox (inherited, default MediaBox) cut to the MediaBox,
// as [x0, y0, x1, y1] with x0 < x1 and y0 < y1.
export function visibleBox(L, page) {
  const rect = (arr) => { if (!arr) return null; const v = arr.asArray().map((x) => { const n = page.doc.context.lookup(x); return n instanceof L.PDFNumber ? n.asNumber() : NaN; }); if (v.length !== 4 || v.some((x) => !Number.isFinite(x))) return null; return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])]; };
  const media = rect(page.node.MediaBox()) || [0, 0, 612, 792];
  const crop = rect(page.node.CropBox());
  if (!crop) return media;
  const b = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
  return b[2] > b[0] && b[3] > b[1] ? b : media;
}

// Where the copies of the text go on a page: a list of [a b c d e f] matrices for the form (pure geometry, exported
// for the tests). box: visible box; rot: normalized /Rotate; m: text metrics at size 1 { w, top, bot }.
export function placements(box, rot, m, { size = 'medium', angle = 'diagonal', layout = 'center' } = {}) {
  const [x0, y0, x1, y1] = box, W = x1 - x0, H = y1 - y0, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const side = rot === 90 || rot === 270;
  const Dw = side ? H : W, Dh = side ? W : H; // the page as the reader shows it
  // the angle on screen, counter-clockwise: along the shown page's diagonal (bottom left to top right) or level
  const theta = angle === 'horizontal' ? 0 : Math.atan2(Dh, Dw);
  // the viewer turns the page clockwise by rot, so a direction drawn at theta + rot shows at theta
  const phi = theta + (rot * Math.PI) / 180;
  const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta));
  const hU = m.top + m.bot;
  const k = SIZES[size] || SIZES.medium;
  let pt = Math.min((k * Dw) / (m.w * c + hU * s), (k * Dh) / (m.w * s + hU * c));
  if (layout === 'tile') pt *= TILE_SCALE;
  const f = pt / FORM_SIZE, cos = Math.cos(phi), sin = Math.sin(phi);
  const a = f * cos, b = f * sin, cc = -f * sin, d = f * cos;
  // the middle of the text box in the form's space (text starts at 0, baseline at 0)
  const mx = (m.w * FORM_SIZE) / 2, my = ((m.top - m.bot) * FORM_SIZE) / 2;
  const at = (px, py) => [a, b, cc, d, px - (a * mx + cc * my), py - (b * mx + d * my)];
  if (layout !== 'tile') return { pt, phi, list: [at(cx, cy)] };
  // a grid in the text's own directions (u along the text, v across it), every other row shifted by half a step,
  // kept where a copy can touch the visible box
  const len = pt * m.w, hgt = pt * hU;
  const du = len + Math.max(len * 0.6, pt * 2), dv = hgt * 3.2;
  const reach = Math.hypot(W, H) / 2 + len;
  const list = [];
  for (let j = -Math.ceil(reach / dv); j <= Math.ceil(reach / dv); j++) {
    const shift = (Math.abs(j) % 2) * du / 2;
    for (let i = -Math.ceil(reach / du) - 1; i <= Math.ceil(reach / du) + 1; i++) {
      const u = i * du + shift, v = j * dv;
      const px = cx + u * cos - v * sin, py = cy + u * sin + v * cos;
      // distance from the copy's centre to the box, against half the copy's longest extent
      const dx = Math.max(x0 - px, 0, px - x1), dy = Math.max(y0 - py, 0, py - y1);
      if (Math.hypot(dx, dy) <= Math.hypot(len, hgt) / 2) list.push(at(px, py));
    }
  }
  return { pt, phi, list };
}

// opts: { text, size, angle, layout, opacity (0.05..1), color [r, g, b] 0..1, pages (0-based indices), onPage(i, n) }
// Returns { pages: number of pages stamped, groups: placement streams written, copies: copies of the text placed }.
export async function addWatermark(L, doc, font, opts) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFStream } = L;
  const ctx = doc.context;
  const text = normalizeText(opts.text);
  const bad = unsupported(font, text);
  if (bad.length) throw new Error('characters the font cannot write: ' + bad.join(''));
  const op = Math.min(1, Math.max(0.05, Number(opts.opacity) || 0.3));
  const [r, g, b] = (opts.color || [0.5, 0.5, 0.5]).map((v) => Math.min(1, Math.max(0, v)));
  const m = { w: font.widthOfTextAtSize(text, 1) };
  m.top = font.heightAtSize(1, { descender: false });
  m.bot = Math.max(0, font.heightAtSize(1) - m.top);
  const all = doc.getPages();
  const chosen = [...new Set(opts.pages || all.map((_, i) => i))].filter((i) => i >= 0 && i < all.length).sort((x, y) => x - y);

  // the form with the text, its font, colour and opacity, marked as a watermark artifact
  const pad = 2;
  // ActualText (PDF 32000-1, 14.9.4) gives the drawn words as one string: text extractors otherwise read slanted
  // letters one by one or in pieces ("DR AF T" from pdftotext for a diagonal DRAFT)
  const actual = L.PDFHexString.fromText(text).toString();
  const formOps = `/Artifact <</Type /Pagination /Subtype /Watermark>> BDC\n/Span <</ActualText ${actual}>> BDC\nq /TgG gs ${num(r)} ${num(g)} ${num(b)} rg\nBT 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr /TgF ${FORM_SIZE} Tf 0 0 Td ${font.encodeText(text).toString()} Tj ET\nQ\nEMC\nEMC\n`;
  const form = ctx.flateStream(formOps, {
    Type: 'XObject', Subtype: 'Form', FormType: 1,
    BBox: [-pad, -m.bot * FORM_SIZE - pad, m.w * FORM_SIZE + pad, m.top * FORM_SIZE + pad].map((v) => Number(num(v))),
    Resources: { Font: { TgF: font.ref }, ExtGState: { TgG: { Type: 'ExtGState', ca: op, CA: op } } },
  });
  const formRef = ctx.register(form);

  // each chosen page's resource dictionary, read first so one XObject name fits all of them
  const RES = PDFName.of('Resources'), XO = PDFName.of('XObject'), CONTENTS = PDFName.of('Contents');
  const resOf = (node) => {
    const own = node.get(RES);
    if (own) { const d = ctx.lookupMaybe(own, PDFDict); if (d) return { dict: d }; }
    // inherited from the page tree (or missing): the page gets its own copy, so other pages are not touched
    const inh = own ? null : ctx.lookupMaybe(node.getInheritableAttribute(RES), PDFDict);
    return { dict: inh ? inh.clone(ctx) : ctx.obj({}), set: true };
  };
  const plans = chosen.map((i) => ({ i, page: all[i], res: resOf(all[i].node) }));
  const taken = new Set();
  for (const p of plans) { const x = ctx.lookupMaybe(p.res.dict.get(XO), PDFDict); if (x) for (const k of x.keys()) taken.add(k.asString()); }
  let name = '/TgWm'; for (let n = 1; taken.has(name); n++) name = `/TgWm${n}`;
  const NAME = PDFName.of(name.slice(1));

  const pushRef = ctx.getPushGraphicsStateContentStream(); // one shared "q" stream (pdf-lib keeps one per document)
  const groups = new Map();
  let copies = 0;
  for (const [k, p] of plans.entries()) {
    const node = p.page.node;
    const box = visibleBox(L, p.page), rot = normRotate(p.page.getRotation().angle);
    const key = `${rot}|${box.join(',')}`;
    let ref = groups.get(key);
    if (!ref) {
      const { list } = placements(box, rot, m, opts);
      const ops = '\nQ\n' + list.map((t) => `q ${t.map(num).join(' ')} cm ${name} Do Q\n`).join('');
      ref = ctx.register(ctx.flateStream(ops));
      groups.set(key, ref); groups.set(ref, list.length);
    }
    copies += groups.get(ref);
    // resources: add the form under its name (a dictionary shared by several pages gets it once)
    if (p.res.set) node.set(RES, p.res.dict);
    const xoRaw = p.res.dict.get(XO);
    let xo = ctx.lookupMaybe(xoRaw, PDFDict);
    if (!xo) { xo = ctx.obj({}); p.res.dict.set(XO, xo); } else if (!(xoRaw instanceof PDFRef) && p.res.set) { xo = xo.clone(ctx); p.res.dict.set(XO, xo); }
    xo.set(NAME, formRef);
    // contents: [q] + the page's own streams + [Q, placement]
    const raw = node.get(CONTENTS);
    let own = [];
    if (raw) { const v = ctx.lookup(raw); if (v instanceof PDFArray) own = v.asArray(); else if (v instanceof PDFStream) own = [raw instanceof PDFRef ? raw : ctx.register(v)]; }
    node.set(CONTENTS, ctx.obj([pushRef, ...own, ref]));
    if (opts.onPage) await opts.onPage(k + 1, plans.length);
  }
  return { pages: plans.length, groups: groups.size / 2, copies };
}
