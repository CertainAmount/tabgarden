// Hostile seed of tiff-to-pdf (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32 } from './common.mjs';
// TIFF: one 8 x 8 grey page whose ImageDescription (ASCII) is the body
export function tiff(body) {
  const desc = cat(body, [0]), n = 10, ifd = 8, after = ifd + 2 + n * 12 + 4, pix = after + desc.length;
  const e = (tag, type, count, value) => cat(le16(tag), le16(type), le32(count), le32(value));
  return cat('II', le16(42), le32(ifd), le16(n), e(256, 4, 1, 8), e(257, 4, 1, 8), e(258, 3, 1, 8), e(259, 3, 1, 1), e(262, 3, 1, 1), e(270, 2, desc.length, after), e(273, 4, 1, pix), e(277, 3, 1, 1), e(278, 4, 1, 8), e(279, 4, 1, 64), le32(0), desc, new Uint8Array(64));
}
