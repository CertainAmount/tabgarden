// Hostile seed of add-photo-date-from-filename (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its
// format with the hostile body put where its reader has to go through it.
// the JPEG every photo tool starts from: its XMP and comment segments hold the body
import { cat, le16, le32 } from './common.mjs';
import { pageCode } from './limits.mjs';
import { MAX_HEAD, MAX_TIFF, MAX_ENTRIES } from '../../src/name-dates.js';
import { rowText } from '../../src/name-dates-text.js';
export { jpeg } from './common.mjs';

// ---------- over the limits of src/name-dates.js (tests/hostile.mjs over; the reader's rest gives a date to add) ----------
const seg = (m, payload) => cat([0xff, m], [(payload.length + 2) >> 8, (payload.length + 2) & 255], payload);
const SOF = seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), SCAN = cat(seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0, 0], [0xff, 0xd9]);
const jpegOf = (...segs) => cat([0xff, 0xd8], ...segs, SOF, SCAN);
// an Exif block (TIFF, little-endian) of one directory of n entries of an unknown tag, padded to the length given
const exif = (n, length) => { const t = cat('II', [42, 0], le32(8), le16(n), new Uint8Array(n * 12), le32(0)); return seg(0xe1, cat('Exif\0\0', t, new Uint8Array(Math.max(0, length - t.length)))); };
// the row's sentence: the page's textOf (src/tools/add-photo-date-from-filename.js, with rowText of
// src/name-dates-text.js), given the row as src/name-dates-worker.js makes it of the reader's error ({ code, why })
const refused = async (o) => {
  if (!o.refused || !o.error) return null;
  const P = await pageCode('add-photo-date-from-filename', ['textOf'], { rowText, number: { checked: true }, overwrite: { checked: false } });
  return P.textOf({ name: 'a.jpg', error: { code: o.error.code, why: (o.error.info && o.error.info.why) || '' } }).does;
};
export const over = {
  limits: ['src/name-dates.js#MAX_HEAD', 'src/name-dates.js#MAX_TIFF', 'src/name-dates.js#MAX_ENTRIES', 'src/name-dates.js#LIMIT_NAME', 'src/name-dates.js#OUT_LIMITS'],
  cases: {
    // comment blocks before the picture, more bytes of them than are read to find it
    MAX_HEAD: { code: 'damaged', make: () => jpegOf(...Array.from({ length: Math.ceil(MAX_HEAD / 65535) + 1 }, () => seg(0xfe, new Uint8Array(65533)))), says: refused,
      shows: `${MAX_HEAD / 1048576} MiB of data before the picture`, why: 'the limit in bytes (16 x 1,048,576) is written as 16 MiB' },
    // an Exif block so full that the dates and their two new directories do not fit in it
    MAX_TIFF: { code: 'exifFull', make: () => jpegOf(exif(1, MAX_TIFF - 40)), says: refused,
      shows: 'an Exif block holds at most 65,535 bytes', why: 'the limit is what one APP1 segment holds (65,535 bytes with its length) less the length and the Exif mark' },
    // a first directory of one entry more than the limit (refused while the dates now there are read: src/photo-dates.js)
    MAX_ENTRIES: { what: 'an Exif directory of', code: 'damaged', make: () => jpegOf(exif(MAX_ENTRIES + 1, 0)), says: refused },
    LIMIT_NAME: 'skip: the characters of a file name looked at for a date, not a limit of reading the file; a longer name is looked at in its first part',
    'OUT_LIMITS.bytes': 'skip: a limit of all the copies of one run together (one ZIP), held by the page before any copy is handed over',
    'OUT_LIMITS.items': 'skip: a limit of all the copies of one run together (one ZIP), held by the page before any copy is handed over',
  },
};
