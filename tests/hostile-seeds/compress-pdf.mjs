// Hostile seed of compress-pdf (tests/hostile.mjs, TOOL_TESTS hostile.seed): its own reading is of a JPEG taken out of
// the PDF (src/compress-core.js storedJpeg: the frame header read by src/crop-engine.js jpegFacts and the Exif segments
// found by exifParts, before the browser decodes it); a valid small JPEG (8 x 8, as the declaration's rest says) with
// the hostile body in its XMP and comment segments.
import { cat } from './common.mjs';
import { pageCode } from './limits.mjs';
import { PICTURE_MAX_PIXELS } from '../../src/compress-core.js';
export { jpeg } from './common.mjs';

// ---------- over the limit of src/compress-core.js (tests/hostile.mjs over) ----------
// a JPEG (and the PDF's Width and Height) of a square one pixel wider and higher than the square of the limit's pixels:
// left as it was from the frame header, before anything is decoded (the page says so with its count; under: a square of
// the limit's pixels or fewer comes back as the Blob to decode)
const side = Math.floor(Math.sqrt(PICTURE_MAX_PIXELS)) + 1;
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const sized = (s) => cat([0xff, 0xd8], seg(0xc0, [8, s >> 8, s & 255, s >> 8, s & 255, 1, 1, 0x11, 0]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0, 0xff, 0xd9]);
// the page's own sentence (src/tools/compress-pdf.js leftNotes, with its number format nf)
const page = () => pageCode('compress-pdf', ['nf', 'leftNotes']);
export const over = {
  limits: ['src/compress-core.js#PICTURE_MAX_PIXELS'],
  cases: {
    PICTURE_MAX_PIXELS: { make: () => sized(side), rest: [side, side], code: 'pixels',
      says: async (o) => (o.refused ? (await page()).leftNotes({ [o.error.code]: 1 }, 'a.pdf', 1, PICTURE_MAX_PIXELS).join(' ') : null), what: 'pixels, more than this tool works on in one picture' },
  },
};
