// Hostile seed of shift-photo-dates (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
// the JPEG every photo tool starts from: its XMP and comment segments hold the body
import { cat, be32, le16, le32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, DateError, KIND_LABEL } from '../../src/photo-dates.js';
export { jpeg } from './common.mjs';

// ---------- over each limit of src/photo-dates.js LIMITS (tests/hostile.mjs over) ----------
const L = LIMITS;
const times = (u, n) => { const o = new Uint8Array(u.length * n); for (let i = 0; i < n; i++) o.set(u, i * u.length); return o; };
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const EOI = [0xff, 0xd9];
const scan = cat(seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0], EOI);
const box = (t, ...p) => { const b = cat(...p); return cat(be32(8 + b.length), t, b); };
const full = (t, v, ...p) => box(t, [v, 0, 0, 0], ...p);
const FTYP = box('ftyp', 'heic', be32(0), 'mif1heic');
const be16 = (n) => [(n >> 8) & 255, n & 255];
// a HEIC meta box whose Exif item (id 1) is in the pieces given ([offset in the file, length])
const heicMeta = (pieces) => full('meta', 0, full('hdlr', 0, be32(0), 'pict', new Uint8Array(13)),
  full('iinf', 0, be16(1), full('infe', 2, be16(1), be16(0), 'Exif', [0])),
  full('iloc', 0, [0x44, 0x00], be16(1), be16(1), be16(0), be16(pieces.length), ...pieces.map(([o, l]) => cat(be32(o), be32(l)))));
// the page's sentence (src/tools/shift-photo-dates.js sentence(): metadata it cannot read safely, and the reader's why)
const refused = async (o) => (o.refused && o.error ? (await pageCode('shift-photo-dates', ['sentence'], { DateError, KIND_LABEL, amountText: () => '1 hour' })).sentence(o.error, { name: 'a.file' }, 3600) : null);
const shift = (name) => [name, { seconds: 3600 }];
export const over = {
  limits: ['src/photo-dates.js#LIMITS'],
  cases: {
    // an Exif block whose first directory has one entry more than the limit (and fits in the block)
    'LIMITS.entries': { what: 'Exif directory of', code: 'damaged', make: () => cat([0xff, 0xd8], seg(0xe1, cat('Exif\0\0', 'II', [42, 0], le32(8), le16(L.entries + 1), new Uint8Array((L.entries + 1) * 12 + 4))), scan), says: refused },
    'LIMITS.segments': { what: 'JPEG segments', code: 'damaged', make: () => cat([0xff, 0xd8], times(seg(0xfe, new Uint8Array(0)), L.segments + 1), scan), says: refused },
    'LIMITS.chunks': { what: 'PNG chunks', code: 'damaged', rest: shift('a.png'), make: () => cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], times(cat(be32(0), 'tEXt', be32(0)), L.chunks + 1)), says: refused },
    'LIMITS.boxes': { what: `${L.boxes.toLocaleString('en-US')} boxes`, code: 'damaged', rest: shift('a.heic'), make: () => cat(FTYP, times(box('free'), L.boxes + 1)), says: refused },
    // a meta box one byte over the limit, in a stand-in of a file that long
    'LIMITS.meta': { what: 'a meta box over', code: 'damaged', rest: shift('a.heic'), make: () => bigFile(FTYP.length + L.meta + 1, cat(FTYP, be32(L.meta + 1), 'meta'), 'a.heic'), says: refused },
    // an Exif item one byte over the limit, in a stand-in of a file that long
    'LIMITS.item': { what: 'a metadata item over', code: 'damaged', rest: shift('a.heic'), make: () => { const head = cat(FTYP, heicMeta([[0, 0]])), m = cat(FTYP, heicMeta([[head.length, L.item + 1]])); return bigFile(m.length + L.item + 1, m, 'a.heic'); }, says: refused },
    'LIMITS.pieces': { what: 'pieces in one metadata item', code: 'damaged', rest: shift('a.heic'), make: () => cat(FTYP, heicMeta(Array.from({ length: L.pieces + 1 }, () => [0, 1]))), says: refused },
  },
};
