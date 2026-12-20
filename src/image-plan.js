// What Convert Image will do to one picture, worked out from what its header says (src/image-info.js imageInfo) and the
// choices on the page, before anything is drawn: the page shows it under each file before Convert, and the worker
// (src/image-convert-worker.js) follows the same plan and gives the same lines with the result. No DOM: the Node tests
// load it.
//
// planOf(info, { type, bg, keep, name }) -> { refuse: null | { code, … }, items: [{ code, … }], W, H }
//   refuse codes: 'same' (already that format), 'pixels' (limit in megapixels), 'side', 'webpSide' (over a limit of DRAW)
//   items, in this order (what is lost or changed first, notes after): 'anim', 'fill', 'keepAlpha', 'iccConv',
//   'iccSrgb', 'iccUnnamed', 'cmyk', 'depth16', 'orient', 'turned', 'gamma', 'exifWebp', 'exifRemoved', 'exifNoLoc',
//   'exifAll', 'exifKept', 'cut', 'named', 'jpgPng', 'unsized'
// orientMatrix(o, w, h) -> { W, H, m: [a, b, c, d, e, f] } the canvas transform that draws stored pixels upright (Exif 2.32
//   Orientation 1 to 8; the same turns Pillow's ImageOps.exif_transpose makes, checked by tests/convert-image-node.mjs)

// megapixels: the most one picture may have, in millions of pixels (measured: research/convert-image/limits.csv); side:
// the largest canvas side Chromium draws (src/common.js CANVAS_SIDE, the same value); webpSide: the largest side of a WebP
// the browser writes (RFC 9649 §3.4: 14 bits for width and height; measured 2026-12-20 in Chromium 128: a canvas
// 16,384 or 20,000 px wide came back as a WebP 16,383 px wide, without an error, research/convert-image/limits.csv)
export const DRAW = { megapixels: 100, side: 32767, webpSide: 16383 };
// the most the converted pictures of one Convert may hold together, all kept in the tab for their links and the ZIP,
// counted as the ZIP writer counts them (src/common.js zipBlob: each picture's bytes, 100 and two per letter of its name,
// under 0xFFFFFFFF together, as it writes no ZIP64), so a Convert that keeps its pictures always gets their ZIP: until
// 2026-12-20 the limit was 4,096 MiB of the pictures' bytes alone, and just under it the pictures were kept but no ZIP
// was made. Past it the page stops converting, keeps what is done and says so (src/tools/convert-image.js); not
// measured at that size.
export const OUT_LIMIT = 0xffffffff - 1;
export const zipShare = (bytes, name) => bytes + 100 + name.length * 2;
export const OUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const LABEL = { jpeg: 'JPG', png: 'PNG', webp: 'WebP', gif: 'GIF', bmp: 'BMP', avif: 'AVIF', 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP' };
const KIND_TYPE = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// the extensions a name of each kind may have
const NAMES = { jpeg: /\.(jpe?g|jfif|jpe)$/i, png: /\.(png|apng)$/i, webp: /\.webp$/i, gif: /\.gif$/i, bmp: /\.(bmp|dib)$/i, avif: /\.avif$/i };

// Exif orientation -> the transform of a canvas of the upright size (x' = a x + c y + e, y' = b x + d y + f)
export function orientMatrix(o, w, h) {
  switch (o) {
    case 2: return { W: w, H: h, m: [-1, 0, 0, 1, w, 0] }; // mirrored left to right
    case 3: return { W: w, H: h, m: [-1, 0, 0, -1, w, h] }; // half turn
    case 4: return { W: w, H: h, m: [1, 0, 0, -1, 0, h] }; // mirrored top to bottom
    case 5: return { W: h, H: w, m: [0, 1, 1, 0, 0, 0] }; // transposed
    case 6: return { W: h, H: w, m: [0, 1, -1, 0, h, 0] }; // a quarter turn clockwise
    case 7: return { W: h, H: w, m: [0, -1, -1, 0, h, w] }; // transverse
    case 8: return { W: h, H: w, m: [0, -1, 1, 0, 0, w] }; // a quarter turn anti-clockwise
    default: return { W: w, H: h, m: [1, 0, 0, 1, 0, 0] };
  }
}
// the orientation the worker applies itself: the Exif of a JPEG, PNG or WebP (AVIF: the browser applies its irot and
// imir; GIF and BMP hold no Exif)
export const ownTurn = (info) => (info.kind === 'jpeg' || info.kind === 'png' || info.kind === 'webp' ? info.orientation || 1 : 1);

// a picture of w x h written as WebP: null, or the refusal (the browser would write it smaller without a word, DRAW
// above). Also asked by Resize Image and Compress Image, which write WebP with the page's canvas too.
export function overWebp(w, h) {
  return w > DRAW.webpSide || h > DRAW.webpSide ? { code: 'webpSide', w, h, limit: DRAW.webpSide } : null;
}
// the size and drawing limits of a picture of w x h going to `type`: null, or the refusal
export function overDraw(w, h, type) {
  if (w > DRAW.side || h > DRAW.side) return { code: 'side', w, h, limit: DRAW.side };
  if (w * h > DRAW.megapixels * 1e6) return { code: 'pixels', w, h, limit: DRAW.megapixels };
  if (type === 'image/webp') return overWebp(w, h);
  return null;
}

export function planOf(info, { type = 'image/jpeg', bg = '#ffffff', keep = 'noloc', name = '' } = {}) {
  const items = [];
  const t = orientMatrix(ownTurn(info), info.w, info.h);
  const out = { refuse: null, items, W: t.W, H: t.H };
  if (KIND_TYPE[info.kind] === type) { out.refuse = { code: 'same', kind: info.kind }; return out; }
  if (info.w && info.h) { const o = overDraw(t.W, t.H, type); if (o) { out.refuse = o; return out; } }
  const jpg = type === 'image/jpeg', webp = type === 'image/webp';
  if (info.animated) items.push({ code: 'anim', frames: info.frames || 0 });
  if (info.alpha && jpg) items.push({ code: 'fill', bg: String(bg).toUpperCase() });
  if (info.alpha && !jpg) items.push({ code: 'keepAlpha' });
  if (info.icc) {
    if (info.icc.name && info.icc.srgb) items.push({ code: 'iccSrgb', name: info.icc.name });
    else if (info.icc.name) items.push({ code: 'iccConv', name: info.icc.name });
    else items.push({ code: 'iccUnnamed' });
  }
  if (info.cmyk) items.push({ code: 'cmyk' });
  if (info.depth > 8) items.push({ code: 'depth16', depth: info.depth });
  if (ownTurn(info) > 1) items.push({ code: 'orient', o: info.orientation });
  if (info.kind === 'avif' && info.turned) items.push({ code: 'turned' });
  if (info.kind === 'png' && !info.icc && !info.srgbChunk && (info.gama || info.chrm || info.cicp)) items.push({ code: 'gamma' });
  if (info.exifBytes) {
    if (webp) items.push({ code: 'exifWebp' });
    else if (keep === 'none') items.push({ code: 'exifRemoved' });
    else if (keep === 'noloc') items.push({ code: 'exifNoLoc' }); // (said whether or not the reader saw a location: the worker looks again)
    else if (info.gps) items.push({ code: 'exifAll' });
    else items.push({ code: 'exifKept' });
  }
  if (info.cut) items.push({ code: 'cut', kind: info.kind });
  if (name && NAMES[info.kind] && !NAMES[info.kind].test(name)) { const m = /\.([^.]{1,10})$/.exec(name); items.push({ code: 'named', ext: m ? m[1].toLowerCase() : '', kind: info.kind }); }
  if (info.kind === 'jpeg' && type === 'image/png') items.push({ code: 'jpgPng' });
  if (!info.w || !info.h) items.push({ code: 'unsized' });
  return out;
}
