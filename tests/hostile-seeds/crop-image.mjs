// Hostile seed of crop-image (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32, jpeg } from './common.mjs';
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
