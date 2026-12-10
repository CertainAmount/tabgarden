// Hostile seed of remove-location (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
// the JPEG every photo tool starts from: its XMP and comment segments hold the body
import { deflateSync } from 'node:zlib';
import { cat, be32, le16, le32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, LocError, KIND_LABEL } from '../../src/location-meta.js';
export { jpeg } from './common.mjs';

// ---------- over each limit of src/location-meta.js LIMITS (tests/hostile.mjs over) ----------
const L = LIMITS, MiB = 1048576;
const times = (u, n) => { const o = new Uint8Array(u.length * n); for (let i = 0; i < n; i++) o.set(u, i * u.length); return o; };
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const SCAN = cat(seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0, 0xff, 0xd9]);
const jpegOf = (...middle) => cat([0xff, 0xd8], ...middle, SCAN);
const chunk = (type, data) => cat(be32(data.length), type, data, be32(0));
const pngOf = (...chunks) => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ...chunks, chunk('IEND', new Uint8Array(0)));
// an Exif block (TIFF, little-endian) of the directories given: [offset, number of entries, next offset]
const tiffOf = (size, dirs) => { const t = new Uint8Array(size); t.set(cat('II', [42, 0], le32(dirs[0][0]))); for (const [o, n, next] of dirs) { t.set(le16(n), o); t.set(le32(next), o + 2 + n * 12); } return t; };
const box = (t, ...p) => { const b = cat(...p); return cat(be32(8 + b.length), t, b); };
const full = (t, v, ...p) => box(t, [v, 0, 0, 0], ...p);
const be16 = (n) => [(n >> 8) & 255, n & 255];
const HEIC = box('ftyp', 'heic', be32(0), 'mif1heic'), MP4 = box('ftyp', 'isom', be32(512), 'isommp41');
// a HEIC meta box whose Exif item (id 1) is in the pieces given ([offset, length])
const heicOf = (pieces) => cat(HEIC, full('meta', 0, full('hdlr', 0, be32(0), 'pict', new Uint8Array(13)),
  full('iinf', 0, be16(1), full('infe', 2, be16(1), be16(0), 'Exif', [0])),
  full('iloc', 0, [0x44, 0x00], be16(1), be16(1), be16(0), be16(pieces.length), ...pieces.map(([o, l]) => cat(be32(o), be32(l))))));
// the page's sentence (src/tools/remove-location.js sentence(): a structure it does not handle, and the reader's why)
const refused = async (o) => (o.refused && o.error ? (await pageCode('remove-location', ['sentence'], { LocError, KIND_LABEL })).sentence(o.error, { name: 'a.file' }) : null);
const inMB = (n, what) => ({ shows: `more than ${n / MiB} MB of ${what}`, why: 'the reader writes sizes in MB of 1,048,576 bytes, as the page does' });
const as = (name) => [name];
export const over = {
  limits: ['src/location-meta.js#LIMITS'],
  cases: {
    'LIMITS.segments': { what: 'JPEG segments', code: 'unsupported', make: () => jpegOf(times(seg(0xfe, new Uint8Array(0)), L.segments + 1)), says: refused },
    'LIMITS.fill': { what: 'fill bytes between', code: 'unsupported', make: () => jpegOf(new Uint8Array(L.fill + 2).fill(0xff).subarray(0, L.fill + 1), [0xff], seg(0xfe, new Uint8Array(0)).subarray(1)), says: refused },
    // comment blocks of 65,533 bytes, more of them than the metadata bytes read
    'LIMITS.appBytes': { code: 'unsupported', make: () => jpegOf(times(seg(0xfe, new Uint8Array(65533)), Math.ceil(L.appBytes / 65535) + 1)), says: refused, ...inMB(L.appBytes, 'JPEG metadata') },
    'LIMITS.xmp': { code: 'unsupported', rest: as('a.png'), make: () => pngOf(chunk('iTXt', cat('XML:com.adobe.xmp\0', [0, 0, 0, 0], new Uint8Array(L.xmp + 1).fill(32)))), says: refused, ...inMB(L.xmp, 'XMP') },
    // a packed comment that unpacks to one byte more than the limit
    'LIMITS.unpacked': { code: 'unsupported', rest: as('a.png'), make: () => pngOf(chunk('zTXt', cat('Comment\0', [0], deflateSync(new Uint8Array(L.unpacked + 1).fill(32))))), says: refused, ...inMB(L.unpacked, 'packed metadata') },
    // Exif directories of one entry each, chained by their next links
    'LIMITS.ifds': { what: 'Exif directories', code: 'unsupported', rest: as('a.png'), make: () => { const k = L.ifds + 1, dirs = Array.from({ length: k }, (_, i) => [8 + i * 18, 1, i + 1 < k ? 8 + (i + 1) * 18 : 0]); return pngOf(chunk('eXIf', tiffOf(8 + k * 18, dirs))); }, says: refused },
    // two directories whose entries add up to one more than the limit
    'LIMITS.entries': { what: 'Exif entries', code: 'unsupported', rest: as('a.png'), make: () => { const a = Math.ceil((L.entries + 1) / 2), at2 = 8 + 2 + a * 12 + 4; return pngOf(chunk('eXIf', tiffOf(at2 + 2 + a * 12 + 4, [[8, a, at2], [at2, a, 0]]))); }, says: refused },
    'LIMITS.extents': { what: 'pieces in one metadata item', code: 'unsupported', rest: as('a.heic'), make: () => heicOf(Array.from({ length: L.extents + 1 }, () => [0, 1])), says: refused },
    'LIMITS.itemBytes': { code: 'unsupported', rest: as('a.heic'), make: () => heicOf([[0, L.itemBytes + 1]]), says: refused, ...inMB(L.itemBytes, 'Exif and XMP items') },
    'LIMITS.boxes': { what: 'boxes at the top of the file', code: 'unsupported', rest: as('a.mp4'), make: () => cat(MP4, times(box('free'), L.boxes + 1)), says: refused },
    // boxes inside the movie box, one more than are walked
    'LIMITS.walk': { what: `${L.walk.toLocaleString('en-US')} boxes)`, code: 'unsupported', rest: as('a.mp4'), make: () => { const inner = times(box('free'), L.walk + 1); return cat(MP4, be32(8 + inner.length), 'moov', inner); }, says: refused },
    'LIMITS.depth': { what: 'boxes nested', code: 'unsupported', rest: as('a.mp4'), make: () => { let b = box('free'); for (let i = 0; i <= L.depth; i++) b = box('trak', b); return cat(MP4, box('moov', b)); }, says: refused },
    'LIMITS.chunks': { what: 'PNG chunks', code: 'unsupported', rest: as('a.png'), make: () => pngOf(times(chunk('abCd', new Uint8Array(0)), L.chunks + 1)), says: refused },
    // a movie's user data box one byte over the limit, in a stand-in of a file that long
    'LIMITS.box': { code: 'unsupported', rest: as('a.mp4'), make: () => { const n = L.box + 1; return bigFile(MP4.length + 8 + n, cat(MP4, be32(8 + n), 'moov', be32(n), 'udta'), 'a.mp4'); }, says: refused,
      shows: `over ${L.box / MiB} MB`, why: 'the reader writes sizes in MB of 1,048,576 bytes, as the page does' },
  },
};
