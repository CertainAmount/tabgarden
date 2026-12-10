// Hostile seed of fix-zip-file-names (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { MAX_CD, MAX_ENTRIES, ZipError } from '../../src/zip-names.js';
// ZIP: one entry per 200 bytes of the body, the bytes as its name
export function zipNames(body) {
  const entries = [];
  for (let i = 0; i < Math.max(1, body.length); i += 200) entries.push({ name: body.subarray(i, i + 200), data: 'x' });
  return zip(entries);
}

// ---------- over the limits of src/zip-names.js (tests/hostile.mjs over), sizes from the source ----------
// a ZIP's end: (ZIP64 end record and locator, when n is given) and the end record, for a central directory of cdSize
// bytes at the start of a file; the stand-in of a file over 100 MB holds only this end (zeros before it)
const le = (n, w) => { const o = new Uint8Array(w); let v = BigInt(n); for (let i = 0; i < w; i++) { o[i] = Number(v & 255n); v >>= 8n; } return o; };
const endOf = (cdSize, n) => n === undefined
  ? cat([0x50, 0x4b, 5, 6], le(0, 2), le(0, 2), le(1, 2), le(1, 2), le(cdSize, 4), le(0, 4), le(0, 2))
  : cat([0x50, 0x4b, 6, 6], le(44, 8), le(45, 2), le(45, 2), le(0, 4), le(0, 4), le(n, 8), le(n, 8), le(cdSize, 8), le(0, 8),
    [0x50, 0x4b, 6, 7], le(0, 4), le(cdSize, 8), le(1, 4),
    [0x50, 0x4b, 5, 6], le(0, 2), le(0, 2), le(0xffff, 2), le(0xffff, 2), le(0xffffffff, 4), le(0xffffffff, 4), le(0, 2));
// the page's sentence (src/tools/fix-zip-file-names.js sentence(), run as the page has it: the code's string and the reader's why)
const refused = async (o) => (o.refused && o.error ? (await pageCode('fix-zip-file-names', ['sentence'], { ZipError })).sentence(o.error, { name: 'a.zip' }) : null);
export const over = {
  limits: ['src/zip-names.js#MAX_CD', 'src/zip-names.js#MAX_ENTRIES'],
  cases: {
    // (one sentence of both limits: each names its part of it)
    MAX_CD: { what: 'a central directory over', code: 'unsupported', make: () => { const t = endOf(MAX_CD + 1); return bigFile(MAX_CD + 1 + t.length, new Uint8Array(0), 'a.zip', t); }, says: refused },
    // as many entries as 46 bytes each allow, one more than the limit: a ZIP64 count (the end record holds 65,535 at most)
    MAX_ENTRIES: { what: 'entries or a central', code: 'unsupported', make: () => { const n = MAX_ENTRIES + 1, t = endOf(n * 46, n); return bigFile(n * 46 + t.length, new Uint8Array(0), 'a.zip', t); }, says: refused },
  },
};
