// Hostile seed of resize-image (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader (src/exif-orientation.js shownSize, the size line of each chosen picture) has to go
// through it: a JPEG with the body in its XMP and comment segments before the frame header, and a PNG with the body in
// a text chunk before its image data.
import { cat, be32, crc32 } from './common.mjs';
import { pageCode } from './limits.mjs';
import { SHOWN_HEAD, NATURAL_WAIT_MS } from '../../src/exif-orientation.js';
export { jpeg } from './common.mjs';
const chunk = (type, data) => { const t = cat(type, data); return cat(be32(data.length), t, be32(crc32(t))); };
export function png(body) {
  const ihdr = chunk('IHDR', cat(be32(8), be32(8), [8, 2, 0, 0, 0]));
  return cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ihdr, chunk('tEXt', cat('Comment\0', body)), chunk('IDAT', [0x78, 0x9c, 3, 0, 0, 0, 0, 1]), chunk('IEND', []));
}

// ---------- over the limit of src/exif-orientation.js (tests/hostile.mjs over) ----------
// a JPEG whose frame header lies past its first SHOWN_HEAD bytes (comment segments before it): shownSize looks no
// further and the line says so (src/tools/resize-image.js errText); Start still resizes the file
const seg = (m, n) => cat([0xff, m], [(n + 2) >> 8, (n + 2) & 255], new Uint8Array(n).fill(0x41));
const longHead = (n) => { const parts = [[0xff, 0xd8]]; for (let left = n; left > 0; left -= 65000) parts.push(seg(0xfe, Math.min(65000, left))); parts.push([0xff, 0xc0, 0, 17, 8, 0, 8, 0, 8, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 2, 0xff, 0xd9]); return cat(...parts); };
const page = () => pageCode('resize-image', ['errText'], { SHOWN_HEAD, NATURAL_WAIT_MS });
export const over = {
  limits: ['src/exif-orientation.js#SHOWN_HEAD'],
  cases: {
    SHOWN_HEAD: { make: () => longHead(SHOWN_HEAD + 100000), says: async (o) => (o.refused ? (await page()).errText(o.error) : null), what: 'Size not read in the first' },
  },
};
