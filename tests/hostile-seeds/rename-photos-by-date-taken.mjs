// Hostile seed of rename-photos-by-date-taken (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its
// format with the hostile body put where its reader has to go through it.
import { cat, be32, le16, le32 } from './common.mjs';
import { toolString, bigFile } from './limits.mjs';
import { READ_LIMITS } from '../../src/rename-dates.js';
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

// ---------- over each limit of src/rename-dates.js READ_LIMITS (tests/hostile.mjs over) ----------
const MiB = 1048576;
// the bytes given, n times one after another (cat() takes its parts as arguments: not hundreds of thousands)
const times = (u, n) => { const o = new Uint8Array(u.length * n); for (let i = 0; i < n; i++) o.set(u, i * u.length); return o; };
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const SOI = [0xff, 0xd8];
const pngChunk = (type, data) => cat(be32(data.length), type, data, be32(0));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const box = (t, ...p) => { const b = cat(...p); return cat(be32(8 + b.length), t, b); };
const ftyp = (brand) => box('ftyp', brand, be32(0), brand);
// the row's sentence (src/tools/rename-photos-by-date-taken.js notesCell(): a limit passed, said with the part and the
// limit, sizes in MB of 1,048,576 bytes as the page says at its top; or the reader's own words for a damaged file)
const LIMIT_WORDS = { head: 'rnpLimitHead', segments: 'rnpLimitSegments', chunks: 'rnpLimitChunks', boxes: 'rnpLimitBoxes', item: 'rnpLimitItem', meta: 'rnpLimitMeta', keys: 'rnpLimitKeys' };
const refused = async (o) => {
  if (!o.refused || !o.error) return null;
  const e = { code: o.error.code, ...o.error.info };
  if (e.code === 'damaged') return toolString('rename-photos-by-date-taken', 'rnpErrDamaged', { why: e.why });
  if (e.code !== 'limit') return null;
  const limit = e.why === 'head' || e.why === 'item' || e.why === 'meta' ? `${Math.round(e.limit / MiB)} MB` : e.limit.toLocaleString('en-US');
  return toolString('rename-photos-by-date-taken', 'rnpErrLimit', { what: await toolString('rename-photos-by-date-taken', LIMIT_WORDS[e.why]), limit });
};
const inMB = (n) => ({ shows: `the ${n / MiB} MB this page reads`, why: 'the page writes sizes in MB of 1,048,576 bytes, as it says at its top' });
const L = READ_LIMITS;
export const over = {
  limits: ['src/rename-dates.js#READ_LIMITS'],
  cases: {
    // comment blocks of 65,533 bytes before the picture, more of them than the limit
    'READ_LIMITS.head': { what: 'the data before its picture', code: 'limit', make: () => cat(SOI, ...Array.from({ length: Math.ceil(L.head / 65535) + 1 }, () => seg(0xfe, new Uint8Array(65533))), [0xff, 0xd9]), says: refused, ...inMB(L.head) },
    'READ_LIMITS.segments': { what: 'its JPEG blocks', code: 'limit', make: () => cat(SOI, times(seg(0xfe, new Uint8Array(0)), L.segments + 1), [0xff, 0xd9]), says: refused },
    'READ_LIMITS.chunks': { what: 'number of its chunks', code: 'limit', make: () => cat(PNG, times(pngChunk('tEXt', new Uint8Array(0)), L.chunks + 1)), says: refused },
    'READ_LIMITS.boxes': { what: 'number of its boxes', code: 'limit', make: () => cat(ftyp('isom'), times(box('free'), L.boxes + 1)), says: refused },
    // a whole TIFF file whose first directory says it has one entry more than the limit
    'READ_LIMITS.entries': { what: 'a directory of', code: 'damaged', make: () => cat([0x49, 0x49, 42, 0], le32(8), le16(L.entries + 1), new Uint8Array((L.entries + 1) * 12 + 4)), says: refused },
    // a PNG's Exif chunk one byte over the limit, in a stand-in of a file that long
    'READ_LIMITS.item': { what: 'its Exif data passes', code: 'limit', make: () => bigFile(8 + 12 + L.item + 1 + 12, cat(PNG, be32(L.item + 1), 'eXIf'), 'a.png'), says: refused, ...inMB(L.item) },
    // a HEIC whose meta box is one byte over the limit, in a stand-in of a file that long
    'READ_LIMITS.meta': { what: 'its metadata box', code: 'limit', make: () => { const f = ftyp('heic'); return bigFile(f.length + L.meta + 1, cat(f, be32(L.meta + 1), 'meta'), 'a.heic'); }, says: refused, ...inMB(L.meta) },
    // a video whose metadata says it has one key more than the limit
    'READ_LIMITS.keys': { what: 'its metadata keys', code: 'limit', make: () => cat(ftyp('isom'), box('moov', box('meta', box('hdlr', [0, 0, 0, 0], be32(0), 'mdta', new Uint8Array(13)), box('keys', [0, 0, 0, 0], be32(L.keys + 1)), box('ilst')))), says: refused },
  },
};
