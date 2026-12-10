// Hostile seed of crop-image (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32, jpeg } from './common.mjs';
import { pageCode } from './limits.mjs';
import { JPEG_MAX_PIXELS } from '../../src/crop-engine.js';
// the plain JPEG (its XMP and comment segments hold the body), and one whose EXIF orientation tag is broken
export { jpeg } from './common.mjs';
// JPEG as above with an EXIF block first whose Orientation (0x0112) says 3 SHORTs at an offset outside the block (Crop
// Image: such a file threw a RangeError on choosing, 2026-12-03); its reader must read on to the body
export function jpegBadOrientation(body) {
  const tiffIfd = cat('II', le16(42), le32(8), le16(1), le16(0x0112), le16(3), le32(3), le32(0xffffff00), le32(0));
  const exif = cat('Exif\0\0', tiffIfd);
  const rest = jpeg(body);
  return cat([0xff, 0xd8, 0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255], exif, rest.subarray(2));
}

// ---------- over the limit of src/crop-engine.js (tests/hostile.mjs over) ----------
// a JPEG whose frame header says it is one pixel wider and higher than the square of the limit's pixels: the page
// refuses it from the facts read here, before anything is decoded (src/tools/crop-image.js)
// (a result the page says it will not decode: a cut of everything, said; under: a square of the limit's pixels or fewer)
const side = Math.floor(Math.sqrt(JPEG_MAX_PIXELS)) + 1;
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const sized = (s) => cat([0xff, 0xd8], seg(0xc0, [8, s >> 8, s & 255, s >> 8, s & 255, 1, 1, 0x11, 0]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0, 0xff, 0xd9]);
// the page's own sentence (src/tools/crop-image.js tooBigJpeg)
const page = () => pageCode('crop-image', ['tooBigJpeg'], { JPEG_MAX_PIXELS });
export const over = {
  limits: ['src/crop-engine.js#JPEG_MAX_PIXELS'],
  cases: {
    JPEG_MAX_PIXELS: { cut: true, make: () => sized(side), under: () => sized(side - 1),
      says: async (o) => (o.value ? (await page()).tooBigJpeg('a.jpg', o.value) : null),
      shows: `more than the ${JPEG_MAX_PIXELS / 1e6} million this tool handles`, why: 'the page writes the number of pixels in millions' },
  },
};
