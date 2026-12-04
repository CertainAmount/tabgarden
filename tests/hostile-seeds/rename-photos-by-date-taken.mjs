// Hostile seed of rename-photos-by-date-taken (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its
// format with the hostile body put where its reader has to go through it.
import { cat, be32, le16, le32 } from './common.mjs';
// the JPEG every photo tool starts from: its XMP and comment segments hold the body (walked segment by segment)
export { jpeg } from './common.mjs';
// a TIFF file (a camera raw file is one) whose first directory is the body itself: as many 12-byte entries as fit, up to
// the 4,096 the reader takes, and the body after them (values pointing into it)
export function tiff(body) {
  const n = Math.min(4096, Math.floor(body.length / 12));
  return cat([0x49, 0x49, 42, 0], le32(8), le16(n), body);
}
// an MP4 whose moov holds a movie header and a udta/meta box with keys and ilst made of the body (the reader walks the
// boxes in it and looks for Apple's creation date key)
export function mp4(body) {
  const box = (t, ...p) => { const b = cat(...p); return cat(be32(8 + b.length), t, b); };
  const mvhd = box('mvhd', [0, 0, 0, 0], be32(3874627200), be32(3874627200), be32(600), be32(60), new Uint8Array(80));
  const keys = box('keys', [0, 0, 0, 0], be32(Math.min(9000, Math.floor(body.length / 9))), body); // (under the 10,000 keys the reader takes: it walks them)
  const meta = box('meta', [0, 0, 0, 0], box('hdlr', [0, 0, 0, 0], be32(0), 'mdta', new Uint8Array(13)), keys, box('ilst', body.subarray(0, 100000)));
  return cat(box('ftyp', 'isom', be32(512), 'isommp41'), box('moov', mvhd, box('udta', meta)), box('mdat', new Uint8Array(16)));
}
