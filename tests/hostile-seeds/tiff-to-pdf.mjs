// Hostile seed of tiff-to-pdf (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32 } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS, classify, readPixels, TiffError } from '../../src/tiff-read.js';
// TIFF: one 8 x 8 grey page whose ImageDescription (ASCII) is the body
export function tiff(body) {
  const desc = cat(body, [0]), n = 10, ifd = 8, after = ifd + 2 + n * 12 + 4, pix = after + desc.length;
  const e = (tag, type, count, value) => cat(le16(tag), le16(type), le32(count), le32(value));
  return cat('II', le16(42), le32(ifd), le16(n), e(256, 4, 1, 8), e(257, 4, 1, 8), e(258, 3, 1, 8), e(259, 3, 1, 1), e(262, 3, 1, 1), e(270, 2, desc.length, after), e(273, 4, 1, pix), e(277, 3, 1, 1), e(278, 4, 1, 8), e(279, 4, 1, 64), le32(0), desc, new Uint8Array(64));
}

// ---------- over each limit of src/tiff-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
const L = LIMITS, MiB = 1048576;
const entry = (tag, type, count, value) => cat(le16(tag), le16(type), le32(count), le32(value));
// a little-endian TIFF of one directory of the entries given, more bytes after it
const oneDir = (entries, more = new Uint8Array(0)) => cat('II', le16(42), le32(8), le16(entries.length), ...entries, le32(0), more);
// a page of w x h grey pixels, its picture data in strips (or tiles of the size given) of one byte each
const page = (w, h, tile) => oneDir([entry(256, 4, 1, w), entry(257, 4, 1, h), entry(258, 3, 1, 8), entry(262, 3, 1, 1), ...(tile ? [entry(322, 4, 1, tile), entry(323, 4, 1, tile), entry(324, 4, 1, 8), entry(325, 4, 1, 1)] : [entry(273, 4, 1, 8), entry(279, 4, 1, 1)])]);
// the page's sentences (src/tools/tiff-to-pdf.js, run as the page has them): a file refused (fileSentence()) and a page
// left out (pageSentence(), with why())
const P = () => pageCode('tiff-to-pdf', ['why', 'fileSentence', 'pageSentence'], { TiffError, explain: (e) => ({ message: String(e && e.message) }) });
const fileRefused = async (o) => (o.refused && o.error ? (await P()).fileSentence(o.error, { name: 'a.tif' }) : null);
// a page of the file left out: the page's sentence (src/tools/tiff-to-pdf.js pageSentence), with the reason classify
// (or unpacking) gives
const pageLeft = async (o) => {
  if (o.refused) return null;
  let e = o.value && o.value.pageError;
  if (!e && o.value && o.value.pages) try { classify(o.value.pages[0]); } catch (x) { e = x; }
  if (!e) return null;
  return (await P()).pageSentence('a.tif', 0, e);
};
export const over = {
  limits: ['src/tiff-read.js#LIMITS'],
  cases: {
    // directories of one field each, chained
    'LIMITS.pages': { what: `more than ${L.pages.toLocaleString('en-US')} pages`, code: 'tooManyPages', make: () => { const k = L.pages + 1, dirs = []; for (let i = 0; i < k; i++) dirs.push(cat(le16(1), entry(256, 4, 1, 1), le32(i + 1 < k ? 8 + (i + 1) * 18 : 0))); return cat('II', le16(42), le32(8), ...dirs); }, says: fileRefused },
    'LIMITS.entries': { what: 'fields for its first page', code: 'tooManyEntries', make: () => oneDir(Array.from({ length: L.entries + 1 }, () => entry(0, 4, 1, 0))), says: fileRefused },
    // colour-profile fields of 1 MiB each, all pointing at the same 1 MiB of the file: their values add up past the limit
    'LIMITS.valueBytes': { what: 'of field values', code: 'tooBig', make: () => { const n = L.valueBytes / MiB + 1, at = 8 + 2 + n * 12 + 4; return oneDir(Array.from({ length: n }, () => entry(34675, 7, MiB, at)), new Uint8Array(MiB)); }, says: fileRefused },
    'LIMITS.side': { cut: true, what: 'pixels wide or high', make: () => page(L.side + 1, 1), under: () => page(L.side, 1), says: pageLeft },
    // a page of the most pixels a side, in tiles of 16: far more tiles than the limit (under: as many tiles as the limit)
    'LIMITS.segments': { cut: true, what: 'strips or tiles', make: () => page(L.side, L.side, 16), under: () => page(16 * 1024, 16 * Math.floor(L.segments / 1024), 16), says: pageLeft },
    // a page whose rows unpack to more than the limit, unpacked as for the PDF (readPixels)
    'LIMITS.pageBytes': { cut: true, what: 'this tool unpacks for one page', make: () => page(65536, Math.floor(L.pageBytes / 65536) + 1), after: async (v, src) => { try { await readPixels(src, v.pages[0], v.le); } catch (e) { return { ...v, pageError: e }; } return v; }, says: pageLeft },
    'LIMITS.page': 'skip: a larger page is scaled down to it when the PDF is written (toPdf), and a note says so; nothing is left out',
  },
};
