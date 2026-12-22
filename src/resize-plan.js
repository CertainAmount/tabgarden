// Resize Image: the size a picture comes out at, and the halving steps that draw it. No DOM: the page
// (src/tools/resize-image.js) and its worker (src/resize-worker.js) load it, and so do the Node tests
// (tests/resize-plan.mjs). The page shows each file's line before Start from sizePlan and the run uses the same
// sizePlan, so a line and the saved file cannot say two sizes (tests/resize-image-e2e.cjs (1)).
import { DRAW, overWebp } from './image-plan.js';

// The largest canvas Chromium draws: 32,767 px on a side and 268,435,456 px in area, the values of src/common.js
// CANVAS_SIDE and CANVAS_AREA (that module reads the page, so it is not loaded here; tests/resize-plan.mjs reads both
// files and compares the numbers).
export const CANVAS_SIDE = 32767, CANVAS_AREA = 268435456;
export const canvasFits = (w, h) => w >= 1 && h >= 1 && w <= CANVAS_SIDE && h <= CANVAS_SIDE && w * h <= CANVAS_AREA;
// the most pixels one chosen picture may have: the decoded picture is held whole while it is drawn (4 bytes a pixel),
// the same limit as Convert Image (src/image-plan.js DRAW.megapixels, measured there; for this page:
// research/resize-image/limits.csv)
export const SOURCE_MP = DRAW.megapixels;
export const overSource = (w, h) => w * h > SOURCE_MP * 1e6;

// noUp: an image already smaller than the target (in either direction) keeps its own size
export function targetSize(iw, ih, { mode, w, h, pct, keep, noUp }) {
  const t = sizeFor(iw, ih, { mode, w, h, pct, keep });
  return noUp && (t[0] > iw || t[1] > ih) ? [iw, ih] : t;
}
function sizeFor(iw, ih, { mode, w, h, pct, keep }) {
  if (mode === 'pct') return [Math.max(1, Math.round(iw * pct / 100)), Math.max(1, Math.round(ih * pct / 100))];
  // (multiplied before dividing: ih * (w / iw) can land just under a half, 6 x 27 at width 13 gave 58.4999… -> 58, not 59)
  if (keep || !h) return [Math.round(w), Math.max(1, Math.round(ih * w / iw))];
  return [Math.round(w), Math.round(h)];
}

// What Start makes of a picture of iw x ih with the settings `want` ({ mode, w, h, pct, keep }):
//   { bad: 'width' | 'pct' }   no usable width or percent (Start stops with errWidth / errPercent)
//   { tw, th, kept, over, fits, webp }  the size made; kept: Do not enlarge kept the picture's own size; over: the
//                              picture has more pixels than SOURCE_MP (it is not read); fits: the browser can draw the
//                              result; webp: null, or why a WebP cannot be that size (src/image-plan.js overWebp: the
//                              browser writes a WebP wider than 16,383 px at 16,383 without a word, so it is refused)
export function sizePlan(iw, ih, want, enlargeOff, type) {
  if (want.mode === 'px' && !(want.w >= 1)) return { bad: 'width' };
  if (want.mode === 'pct' && !(want.pct >= 1)) return { bad: 'pct' };
  const [tw, th] = targetSize(iw, ih, { ...want, noUp: enlargeOff });
  const [fw, fh] = targetSize(iw, ih, want);
  const fits = canvasFits(tw, th);
  return { tw, th, kept: fw !== tw || fh !== th, over: overSource(iw, ih), fits, webp: fits && type === 'image/webp' ? overWebp(tw, th) : null };
}

// Of a file that ends early (and only of one: a whole picture may well be transparent all over): does the result, drawn on
// the canvas of context g with nothing under it, hold no pixel that is not fully transparent? Read a strip at a time, up
// to the first such pixel. The page and the worker both ask it, each on the canvas it writes the file from.
export function noPixel(g, w, h) {
  const n = Math.max(256, Math.floor(8e6 / w));
  for (let y = 0; y < h; y += n) {
    const d = g.getImageData(0, y, w, Math.min(n, h - y)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
  }
  return true;
}
// white put under what is drawn already (a JPG has no transparency)
export function whiteUnder(g, w, h) { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }

// The canvases a large reduction goes through: halves of the picture while half is still at least the target, then the
// target ([[w, h], …, [tw, th]]). In the browser engine measured, one big step skipped fine detail instead of averaging
// it (research/resize-images-without-losing-quality); the same steps as src/common.js resizeCanvas, which Compress
// Image draws with on the page (tests/resize-plan.mjs compares the two loops on a table of sizes).
export function halvings(sw, sh, tw, th) {
  const out = [];
  while (sw / 2 >= tw && sh / 2 >= th) {
    const w = Math.max(tw, Math.round(sw / 2)), h = Math.max(th, Math.round(sh / 2));
    out.push([w, h]); sw = w; sh = h;
  }
  out.push([tw, th]);
  return out;
}
