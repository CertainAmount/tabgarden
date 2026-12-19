// Convert Image: the reading and the drawing of pictures off the page's main thread, so a large picture or a long list
// does not hold the page. A module worker started by src/tools/convert-image.js through src/heavy.js workerJobs.
//
// Jobs:
//   { mode: 'inspect', files }   each file's header read (src/image-info.js imageInfo); sends { id, progress: { what:
//                                'info', index, info } } or { …, error: { code, … } } per file, then { id, done: 1 }
//   { mode: 'convert', file, type, quality, bg, keep }
//                                one picture drawn and written (below); sends { id, progress: { what: 'step', step,
//                                steps } } at each of the 4 steps, then { id, blob, W, H, items, extra, removed } or
//                                { id, error: { code, … } }
// The steps: 1 read the file (and its header again), 2 draw it upright on a canvas of its size (for JPG on the chosen
// colour first: JPG has no transparency), 3 write it with the browser's encoder, 4 put its Exif back (JPG and PNG; the
// orientation set to 1 and the location taken out by Remove Location's engine unless all is kept).
// Colours: the browser draws the picture in sRGB (createImageBitmap's default colour space conversion: a picture with a
// colour profile is converted by it); the result carries no profile, so a viewer shows it as sRGB (a WebP: RFC 9649
// §2.7.1.4, sRGB when there is no ICCP chunk; the sRGB profile Chromium's WebP encoder adds is taken out).
// Orientation: browsers differ in whether createImageBitmap turns a picture by its Exif orientation (2026-12-20, the
// Chromium 128 of the tests: a JPEG came out turned even when asked for imageOrientation 'none', so it was turned twice,
// and a PNG did not; src/heic-decode.js browserTurns found the same for PNG and WebP), so each kind is asked once
// (browserTurns: a picture tagged "mirrored") and turned here when the browser did not; AVIF is turned by the browser
// as its irot and imir say.
import { imageInfo, InfoError, TYPE_OF } from './image-info.js';
import { planOf, orientMatrix, ownTurn, overDraw } from './image-plan.js';
import { exifOf, fixExif, jpegWithMeta, pngWithMeta } from './image-meta.js';
import { stripLocation, LocError } from './location-meta.js';

// ---------- does this browser turn a picture by its Exif orientation? ----------
// A 16 x 8 picture, red on the left half and blue on the right (halves of 8 px, so a JPEG's colour samples keep them
// apart), written in the kind asked, tagged orientation 2 ("mirrored left to right"), decoded once: blue at the left
// means the browser applied the tag. Asked once per kind and kept.
const ORIENT2 = Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0);
const le = (n, k) => Array.from({ length: k }, (_, i) => (n >>> (8 * i)) & 255);
const ascii = (t) => Array.from(t, (c) => c.charCodeAt(0));
// a WebP (simple: one VP8 or VP8L chunk) with a VP8X header and an EXIF chunk of the TIFF block t
function webpWithExif(enc, w, h, t) {
  const vp8x = Uint8Array.of(...ascii('VP8X'), ...le(10, 4), 0x08, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3));
  const ex = new Uint8Array(8 + t.length + (t.length & 1)); ex.set(ascii('EXIF')); ex.set(le(t.length, 4), 4); ex.set(t, 8);
  const body = enc.subarray(12), size = 4 + vp8x.length + body.length + ex.length;
  return new Blob([Uint8Array.of(...ascii('RIFF'), ...le(size, 4), ...ascii('WEBP')), vp8x, body, ex], { type: 'image/webp' });
}
const turns = {};
async function browserTurns(kind) {
  if (kind in turns) return turns[kind];
  let r = false;
  try {
    const c = new OffscreenCanvas(16, 8), g = c.getContext('2d');
    g.fillStyle = '#f00'; g.fillRect(0, 0, 8, 8); g.fillStyle = '#00f'; g.fillRect(8, 0, 8, 8);
    const enc = new Uint8Array(await (await c.convertToBlob({ type: TYPE_OF[kind], quality: 1 })).arrayBuffer());
    const probe = kind === 'jpeg' ? jpegWithMeta(enc, ORIENT2, null).bytes : kind === 'png' ? await pngWithMeta(enc, ORIENT2, null)
      : String.fromCharCode(...enc.subarray(12, 16)) !== 'VP8X' ? webpWithExif(enc, 16, 8, ORIENT2) : null;
    if (probe) {
      const bm = await createImageBitmap(probe), c2 = new OffscreenCanvas(16, 8), g2 = c2.getContext('2d', { willReadFrequently: true });
      g2.drawImage(bm, 0, 0); bm.close();
      const px = g2.getImageData(1, 4, 1, 1).data;
      r = px[2] > px[0];
    }
  } catch { r = false; }
  return (turns[kind] = r);
}

// ---------- a WebP without the ICCP chunk ----------
// Chromium's encoder writes an sRGB profile into the WebP it makes; without it a WebP is read as sRGB all the same
// (RFC 9649 §2.7.1.4). The chunk is left out and the ICC flag of VP8X (bit 5 of its first byte) cleared; the RIFF size
// follows. Anything else (no VP8X, no ICCP) is given back as it is.
export function webpWithoutIcc(b) {
  if (b.length < 30 || String.fromCharCode(...b.subarray(12, 16)) !== 'VP8X') return b;
  const keep = [];
  let o = 12, cut = false;
  while (o + 8 <= b.length) {
    const n = (b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24)) >>> 0, end = Math.min(b.length, o + 8 + n + (n & 1)); // (unsigned: the walk only goes forward)
    if (String.fromCharCode(...b.subarray(o, o + 4)) === 'ICCP') cut = true; else keep.push(b.subarray(o, end));
    o = end;
  }
  if (!cut) return b;
  const size = 4 + keep.reduce((k, x) => k + x.length, 0), out = new Uint8Array(8 + size);
  out.set(ascii('RIFF')); out.set(le(size, 4), 4); out.set(ascii('WEBP'), 8);
  let at = 12; for (const x of keep) { out.set(x, at); at += x.length; }
  out[20] &= ~0x20;
  return out;
}

const errorOf = (e) => (e instanceof InfoError ? { code: e.code, ...e.info }
  : { code: e && e.name === 'NotReadableError' ? 'unreadable' : e instanceof RangeError ? 'memory' : 'failed', detail: String((e && e.message) || e).slice(0, 200) });

async function convert(job, tell) {
  const step = (n) => tell({ what: 'step', step: n, steps: 4 });
  step(1);
  const { file, type, quality, bg, keep } = job;
  if (!file.size) throw new InfoError('empty');
  const info = await imageInfo(file); // (the size limit first, then the file read whole)
  const bytes = new Uint8Array(await file.arrayBuffer());
  const plan = planOf(info, { type, bg, keep, name: file.name });
  if (plan.refuse) return { error: plan.refuse };
  const jpg = type === 'image/jpeg', webp = type === 'image/webp';
  // the Exif block to put back (read before drawing, so the file's bytes can go)
  let tiff = null;
  if (!webp && keep !== 'none' && info.exifBytes) tiff = info.kind === 'avif' ? (info.exifAt ? bytes.slice(info.exifAt[0], info.exifAt[1]) : null) : exifOf(info.kind, bytes);
  step(2);
  const o = ownTurn(info);
  let bitmap;
  const decode = (parts) => createImageBitmap(new Blob(parts, { type: TYPE_OF[info.kind] }));
  try { bitmap = await decode([bytes]); } catch (e) {
    // a JPEG that ends early: the browser refuses it as it is, and draws what is there (the rest grey) once it ends with
    // the end-of-image marker (ITU-T T.81 EOI, FF D9) as a whole file does
    if (!(info.kind === 'jpeg' && info.cut)) return { error: { code: 'decode', kind: info.kind, cmyk: info.cmyk } };
    try { bitmap = await decode([bytes, new Uint8Array([0xff, 0xd9])]); } catch { return { error: { code: 'decode', kind: info.kind, cmyk: info.cmyk } }; }
  }
  const turned = o > 1 && (await browserTurns(info.kind)); // (the browser turned it already: its size is the upright one)
  const t = orientMatrix(turned ? 1 : o, bitmap.width, bitmap.height);
  { const over = overDraw(t.W, t.H, type); if (over) { bitmap.close(); return { error: over }; } } // (a header that gave no size, or another one)
  let canvas = new OffscreenCanvas(t.W, t.H);
  try {
    const g = canvas.getContext('2d');
    if (!g) return { error: { code: 'canvas', w: t.W, h: t.H } };
    if (jpg) { g.fillStyle = bg; g.fillRect(0, 0, t.W, t.H); }
    g.setTransform(...t.m);
    g.drawImage(bitmap, 0, 0);
  } finally { bitmap.close(); }
  step(3);
  let enc;
  try { enc = await canvas.convertToBlob({ type, quality }); } catch (e) { return { error: { code: 'canvas', w: t.W, h: t.H } }; } finally { canvas.width = 0; canvas.height = 0; canvas = null; }
  if (enc.type !== type) return { error: { code: webp ? 'nowebp' : 'encode', got: enc.type } };
  step(4);
  const extra = [];
  let blob = enc, removed = 0;
  if (webp) blob = new Blob([webpWithoutIcc(new Uint8Array(await enc.arrayBuffer()))], { type });
  else {
    if (tiff) tiff = fixExif(tiff, t.W, t.H);
    const raw = new Uint8Array(await enc.arrayBuffer());
    let exifKept = !!tiff;
    if (jpg) { const r = jpegWithMeta(raw, tiff, null); blob = r.bytes; exifKept = r.exifKept && !!tiff; if (tiff && !r.exifKept) extra.push('exifBig'); } else blob = await pngWithMeta(raw, tiff, null);
    // (always with Keep, without location, as HEIC to JPG does: the reader's GPS flag is not the gate, so a location the
    // reader did not see is still taken out by src/location-meta.js)
    if (exifKept && keep === 'noloc') {
      try {
        const r = await stripLocation(blob, jpg ? 'x.jpg' : 'x.png');
        if (!r.unchanged) { blob = new Blob([r.blob], { type }); removed = r.removed.length; }
      } catch (e) {
        // the location could not be taken out with certainty: the copy is saved without any Exif instead
        if (!(e instanceof LocError)) throw e;
        blob = jpg ? jpegWithMeta(raw, null, null).bytes : await pngWithMeta(raw, null, null);
        extra.push('exifDropped');
      }
    }
  }
  return { blob, W: t.W, H: t.H, items: plan.items, extra, removed, kind: info.kind };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  if (job.mode === 'inspect') {
    for (let k = 0; k < job.files.length; k++) {
      let r;
      try { r = { info: await imageInfo(job.files[k]) }; } catch (err) { r = { error: errorOf(err) }; }
      tell({ what: 'info', index: k, ...r });
    }
    self.postMessage({ id, done: 1 });
    return;
  }
  let answer;
  try { answer = await convert(job, tell); } catch (err) { answer = { error: errorOf(err) }; }
  self.postMessage({ id, ...answer });
};
