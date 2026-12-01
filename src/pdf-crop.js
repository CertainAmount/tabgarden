// Crop PDF: the page boxes and the white-margin finder, with no browser APIs, so tests and research scripts run it
// in Node. Cropping writes a smaller CropBox on each chosen page (and keeps TrimBox and ArtBox inside it); the MediaBox
// and the page's content stay as they are, so what lies outside the new box is hidden by PDF readers, not removed.
//
// Written from the PDF specification, PDF 32000-1:2008:
// - 7.7.3.3 page objects (Table 30): MediaBox, CropBox (inheritable, default: the MediaBox), TrimBox and ArtBox
//   (default: the CropBox; not inheritable), Rotate (a multiple of 90, clockwise when shown), UserUnit.
// - 14.11.2 page boundaries: what is shown is the crop box cut to the media box; the trim and art boxes should lie
//   inside the crop box.
// Margins here are always { t, r, b, l } in points (1/72 inch) as the page is shown (after /Rotate), measured from
// the edges of the page's visible box, so one set of margins means the same distance from the edge on pages of
// different sizes.
import { geometry, visible } from './page-size.js';

export const MM = 72 / 25.4;
export const UNITS = { mm: MM, in: 72, pt: 1 };
export const MIN_SIDE = 3; // pt: the smallest width or height a cropped page may keep (about 1 mm)
export const WHITE = 240; // a pixel whose red, green and blue are all at least this (of 255) counts as white
export const PAD = 3; // pt: the space left around what the white-margin finder found
export const ZERO = Object.freeze({ t: 0, r: 0, b: 0, l: 0 });
export const SIDES = ['t', 'r', 'b', 'l'];

export const isZero = (m) => SIDES.every((k) => !(m[k] > 0));

// The visible box of a page: width and height as shown, in points, its rotation and the box in its own units
export function pageInfo(L, page) {
  const g = geometry(L, page);
  const [w, h] = visible(g);
  return { w, h, rot: g.rot, box: g.box, uu: g.uu };
}

// Margins as shown -> insets of the box in the page's own units, in the order top, right, bottom, left of the page
// before turning. A page turned by r = 90k degrees clockwise shows its own side u at side (u + k) mod 4
// (90: its top shows on the right, its left on the top).
export function ownInsets(m, rot, uu = 1) {
  const k = ((rot / 90) % 4 + 4) % 4, shown = SIDES.map((s) => m[s] || 0);
  return [0, 1, 2, 3].map((u) => shown[(u + k) % 4] / uu);
}

// The page's new crop box [x0 y0 x1 y1] for margins m, or an error reason: 'small' when less than MIN_SIDE is left
export function cropBoxFor(info, m) {
  if (SIDES.some((k) => !(m[k] >= 0) || !Number.isFinite(m[k]))) return { error: 'bad' };
  if (info.w - m.l - m.r < MIN_SIDE - 1e-9 || info.h - m.t - m.b < MIN_SIDE - 1e-9) return { error: 'small' };
  const [T, R, B, Lf] = ownInsets(m, info.rot, info.uu);
  const [x0, y0, x1, y1] = info.box;
  return { box: [x0 + Lf, y0 + B, x1 - R, y1 - T].map(round) };
}
const round = (v) => Math.round(v * 10000) / 10000;

function rectOf(L, v) {
  const { PDFArray, PDFNumber } = L;
  if (!(v instanceof PDFArray) || v.size() !== 4) return null;
  const r = [];
  for (let i = 0; i < 4; i++) { const n = v.lookup(i); if (!(n instanceof PDFNumber)) return null; r.push(n.asNumber()); }
  if (!r.every(Number.isFinite)) return null;
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

// Crops the pages of plan ([{ index, m }]) in doc. A page whose margins leave too little is not changed, and comes
// back in `refused` ({ index, w, h }); nothing else is touched. Returns { changed: [index], refused }.
export function cropPages(L, doc, plan) {
  const { PDFName } = L;
  const pages = doc.getPages(), changed = [], refused = [];
  for (const { index, m } of plan) {
    if (isZero(m)) continue;
    const page = pages[index], info = pageInfo(L, page);
    const c = cropBoxFor(info, m);
    if (c.error) { refused.push({ index, w: info.w, h: info.h }); continue; }
    const arr = (r) => doc.context.obj(r);
    page.node.set(PDFName.of('CropBox'), arr(c.box));
    // trim and art boxes: kept inside the new crop box (their part inside it, or the crop box when none is left)
    for (const key of ['TrimBox', 'ArtBox']) {
      const old = rectOf(L, page.node.lookup(PDFName.of(key)));
      if (!old) { page.node.delete(PDFName.of(key)); continue; }
      const cut = [Math.max(old[0], c.box[0]), Math.max(old[1], c.box[1]), Math.min(old[2], c.box[2]), Math.min(old[3], c.box[3])];
      page.node.set(PDFName.of(key), arr(cut[2] > cut[0] && cut[3] > cut[1] ? cut : c.box));
    }
    changed.push(index);
  }
  return { changed, refused };
}

// ---------- the white-margin finder ----------
// The box around every pixel that is not white (any of red, green, blue below WHITE) in an RGBA picture of w x h,
// as { x0, y0, x1, y1 } in pixels (x1, y1 exclusive), or null when the picture is all white.
export function inkBox(px, w, h, white = WHITE) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    let row = y * w * 4, first = -1, last = -1;
    for (let x = 0; x < w; x++, row += 4) if (px[row] < white || px[row + 1] < white || px[row + 2] < white) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    if (y < y0) y0 = y; y1 = y;
    if (first < x0) x0 = first; if (last > x1) x1 = last;
  }
  return y1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
// That box as margins in points on a page shown w x h points and drawn at pw x ph pixels, with pad points left
// around it; null (no ink) gives null.
export function marginsOf(ink, pw, ph, w, h, pad = PAD) {
  if (!ink) return null;
  const sx = w / pw, sy = h / ph, cl = (v) => Math.max(0, round(v));
  return { l: cl(ink.x0 * sx - pad), t: cl(ink.y0 * sy - pad), r: cl((pw - ink.x1) * sx - pad), b: cl((ph - ink.y1) * sy - pad) };
}
// One set of margins that keeps what every page in the list keeps (each side: the smallest of the pages')
export const union = (list) => (list.length ? Object.fromEntries(SIDES.map((k) => [k, Math.min(...list.map((m) => m[k]))])) : { ...ZERO });
