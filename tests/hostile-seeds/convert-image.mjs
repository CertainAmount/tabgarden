// Hostile seed of convert-image (tests/hostile.mjs, TOOL_TESTS hostile.seed): small valid pictures with the hostile
// body where src/image-info.js imageInfo has to walk past it: a PNG with the body in a text chunk before its image
// data, a WebP with the body in a chunk of its own before the image, and a JPEG with the body in comment segments
// before the frame header (tests/hostile-seeds/common.mjs jpeg).
import { cat, be32, le32, crc32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/image-info.js';
import { planOf, DRAW } from '../../src/image-plan.js';
import { deflateSync } from 'node:zlib';
export { jpeg } from './common.mjs';
const chunk = (type, data) => { const t = cat(type, data); return cat(be32(data.length), t, be32(crc32(t))); };
const IDAT = chunk('IDAT', [0x78, 0x9c, 3, 0, 0, 0, 0, 1]);
const pngOf = (w, h, ...more) => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk('IHDR', cat(be32(w), be32(h), [8, 2, 0, 0, 0])), ...more, IDAT, chunk('IEND', []));
export const png = (body) => pngOf(8, 8, chunk('tEXt', cat('Comment\0', body)));
// a lossless WebP of 1 x 1 behind a VP8X header, with the body as a chunk the reader does not know
export function webp(body) {
  const c = (id, d) => cat(id, le32(d.length), d, d.length & 1 ? [0] : []);
  const inner = cat('WEBP', c('VP8X', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), c('XTRA', body), c('VP8L', [0x2f, 0, 0, 0, 0, 0x88, 0x88, 8]));
  return cat('RIFF', le32(inner.length), inner);
}

// ---------- over the limits (tests/hostile.mjs over) ----------
// the page's sentence for a refusal (src/tools/convert-image.js why, with limitWords)
const page = () => pageCode('convert-image', ['MiB', 'QUIET', 'kindLabel', 'WHY', 'limitWords', 'why'], { LIMITS, LABEL: { png: 'PNG', 'image/jpeg': 'JPG', 'image/webp': 'WebP' } });
// (the reader's InfoError reaches the page as the worker sends it: its code with its info beside it,
// src/image-convert-worker.js errorOf)
const flat = (e) => (e instanceof Error ? { code: e.code, ...e.info } : e);
const refused = async (o) => (o.refused && o.error ? (await page()).why('a.png', flat(o.error), o.error.type || 'image/jpeg') : null);
// the drawing limits are held by the plan the page makes of what the reader read (src/image-plan.js planOf), for the
// output format that has the limit
const drawn = (type) => (info) => { const p = planOf(info, { type }); return p.refuse ? { error: { ...p.refuse, kind: info.kind, type } } : p; };
// a PNG profile that unpacks to one byte more than the limit: zeros, so the file stays small
const iccOver = () => pngOf(8, 8, chunk('iCCP', cat('big\0', [0], new Uint8Array(deflateSync(new Uint8Array(LIMITS.iccBytes + 1))))));
export const over = {
  limits: ['src/image-info.js#LIMITS', 'src/image-plan.js#DRAW'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a PNG's first bytes
    'LIMITS.bytes': { what: 'the most this page reads in one picture', code: 'big', make: () => bigFile(LIMITS.bytes + 1, pngOf(8, 8), 'a.png'), says: refused },
    'LIMITS.iccBytes': { what: 'colour profile that unpacks to more than', code: 'iccBig', make: iccOver, says: refused },
    'DRAW.megapixels': { what: 'this page draws pictures of up to', code: 'pixels', make: () => pngOf(10000, Math.floor(DRAW.megapixels * 100) + 1), after: drawn('image/jpeg'), says: refused },
    'DRAW.side': { what: 'the browser draws at most', code: 'side', make: () => pngOf(DRAW.side + 1, 1), after: drawn('image/jpeg'), says: refused },
    'DRAW.webpSide': { what: 'a WebP holds at most', code: 'webpSide', make: () => pngOf(DRAW.webpSide + 1, 10), after: drawn('image/webp'), says: refused },
  },
};
