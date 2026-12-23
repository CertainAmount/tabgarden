// Split PDF by file size: one PDF cut into parts in page order, each part a saved file of at most `limit` bytes, a page
// never cut. No DOM here: the page runs it in a worker (src/pdf-size-split-worker.js) and the Node tests run the same
// code (tests/split-pdf-size.mjs). L is the pdf-lib module (passed in).
//
// Why the parts are saved to be measured: pages share objects (a font, a background picture, a colour profile), and a
// part holds one copy of what its pages share. So the size of a part is neither the sum of its pages' sizes (a shared
// picture counted once per page) nor the file's size divided by its pages. The size used here is the length of the
// bytes pdf-lib saves for that part, and those bytes are the file given to the person: a part is never measured one
// way and saved another.
//
// The rule (greedy): from the first page not yet placed, the part takes as many pages in order as still fit, and the
// next part starts after them. To save fewer times than one try per page, the last page of a part is searched for: the
// first try is the number of pages the previous part held (or the file's average bytes per page for the first part),
// then the search narrows down between the most pages that fit and the fewest that did not, by turns from the measured
// bytes per page (interpolation) and by halving, so a search ends within about twice log2(pages) saves. It assumes
// that a part with more pages does not save to fewer bytes; a part that would break that only makes a part shorter
// than it could be, never one over the limit, as each part is kept only when its saved bytes are within it.
// A page whose part of one page is already over the limit goes in a part of its own, marked over (the person is told
// its number and size). When every page is over on its own, no part is made: the limit is refused with the smallest
// page's size.
//
// Pages are copied as Split PDF's other ways copy them (src/pdf-pages.js copyPagesClean, then dropUnreachable): what a
// part keeps and leaves out (bookmarks, the form, a link to a page of another part) is the same.
import { copyPagesClean, dropUnreachable, isTooDeep } from './pdf-pages.js';

// Limits held before anything is made. bytes: the chosen file (1 MB = 1,000,000 bytes, as the page writes sizes);
// pages: the pages of the file (each part is searched for with saves of up to all of them).
export const LIMITS = { bytes: 500000000, pages: 10000 };

// A refusal in words on the page: code 'empty', 'too-large' (info.limit), 'too-many-pages' (info.limit, info.pages),
// 'encrypted', 'damaged' (info.detail: the library's message), 'no-pages', 'limit' (the limit is not a whole number of
// bytes above 0), 'all-over' (info.smallest: the bytes of the smallest page alone, info.page: its number, info.pages),
// 'memory' (out of memory while saving), 'deep' (its objects point on in a chain too long to follow: pdf-pages.js isTooDeep).
export class SizeSplitError extends Error {
  constructor(code, info = {}) { super(`${code}${info.detail ? ': ' + info.detail : ''}`); this.name = 'SizeSplitError'; this.code = code; this.info = info; }
}

// The limit as typed: a number with an optional unit (KB or MB, any case, after the number); a comma is read as the
// decimal point ("4,5" = 4.5) unless it separates groups of three digits ("1,500" = 1500). unit: the select's unit, used
// when none is typed. MB = 1,000,000 bytes and KB = 1,000 bytes, as Compress PDF reads its size limit
// (src/compress-core.js parseLimit, the same rules; tests/split-pdf-size.mjs compares the two): a form that counts a
// megabyte as 1,048,576 bytes takes a file within the smaller reading too. Returns { bytes, value, unit }, { bytes: 0 }
// for empty text, or null when the text is not such a number at least 1 byte.
export function parseSize(text, unit) {
  let t = String(text || '').trim().replace(/\s+/g, '');
  if (t === '') return { bytes: 0 };
  const m = t.match(/^(.*?)(kb|mb)$/i);
  if (m) { t = m[1]; unit = m[2].toUpperCase(); }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^\d*,\d+$/.test(t)) t = t.replace(',', '.');
  if (!/^(\d+(?:\.\d*)?|\.\d+)$/.test(t)) return null;
  const value = Number(t), bytes = Math.floor(Math.round(value * (unit === 'MB' ? 1e6 : 1e3) * 1000) / 1000); // 4.1 x 1e6 is 4099999.9999999995 in floating point
  if (!Number.isFinite(value) || !(bytes >= 1)) return null;
  return { bytes, value, unit: unit === 'MB' ? 'MB' : 'KB' };
}

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const isMemory = (e) => /allocation failed|Invalid array length|out of memory|Invalid typed array length|Array buffer allocation/i.test(String((e && e.message) || e));

// Opens the file with pdf-lib as Split PDF's other ways do (src/common.js readPdf: default options, the page list read at
// once). Refusals as SizeSplitError.
export async function openPdf(L, bytes) {
  if (!bytes || !bytes.length) throw new SizeSplitError('empty');
  if (bytes.length > LIMITS.bytes) throw new SizeSplitError('too-large', { limit: LIMITS.bytes, size: bytes.length });
  let src;
  try { src = await L.PDFDocument.load(bytes); src.getPageIndices(); }
  catch (e) {
    const raw = String((e && e.message) || e);
    if ((e && e.name) === 'EncryptedPDFError' || /is encrypted/i.test(raw)) throw new SizeSplitError('encrypted');
    throw new SizeSplitError(isMemory(e) ? 'memory' : 'damaged', { detail: raw.slice(0, 300) });
  }
  const n = src.getPageCount();
  if (!n) throw new SizeSplitError('no-pages');
  if (n > LIMITS.pages) throw new SizeSplitError('too-many-pages', { limit: LIMITS.pages, pages: n });
  return src;
}

// splitBySize(L, bytes, limit, { onProgress, onPart }) -> { within, size, pages, parts, saves, cleared }
//   within: true when the file is already at most limit bytes (no part is made; size: its bytes)
//   parts: [{ from, to (1-based pages), size, over, bytes? }] in order; onPart(part) gets each part with its bytes as soon
//     as it is settled (the bytes are then not kept here: the worker hands them to the page); without onPart they stay
//     in the parts
//   onProgress({ part, placed, pages, from, to, saves }): before each save (placed: pages already in finished parts;
//     from-to: the pages being tried for part number `part`)
//   saves: how many times a part was saved to be measured; cleared: form fields whose chosen option was on a page another
//     part holds (src/pdf-pages.js copied.cleared)
export async function splitBySize(L, bytes, limit, { onProgress = null, onPart = null } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new SizeSplitError('limit');
  const src = await openPdf(L, bytes);
  const n = src.getPageCount();
  if (bytes.length <= limit) return { within: true, size: bytes.length, pages: n, parts: [], saves: 0, cleared: [] };
  const cleared = new Set();
  let saves = 0, placed = 0;
  const parts = [];
  // one part saved: the pages from..to (0-based), copied and cleaned as the other ways of splitting do
  const save = async (from, to, part) => {
    if (onProgress) onProgress({ part, placed, pages: n, from: from + 1, to: to + 1, saves });
    saves++;
    let d, out;
    try {
      d = await L.PDFDocument.create();
      const ps = await copyPagesClean(L, src, d, range(from, to));
      for (const p of ps) d.addPage(p);
      dropUnreachable(L, d);
      out = await d.save();
      return { bytes: out, size: out.length, cleared: ps.cleared || [] };
    } catch (e) {
      if (isMemory(e)) throw new SizeSplitError('memory', { detail: String((e && e.message) || e).slice(0, 300) });
      throw new SizeSplitError(isTooDeep(e) ? 'deep' : 'damaged', { detail: String((e && e.message) || e).slice(0, 300) }); // copying reads the page's objects, which can fail on a damaged file
    }
  };
  let guess = Math.max(1, Math.floor(limit / Math.max(1, bytes.length / n))); // pages per part: the file's average for the first part
  let smallest = null; // { size, page } of the smallest page over the limit on its own
  // Parts over the limit are held back until a part within it is made: when every page is over on its own, no part is
  // given. From the first part within the limit on, each part goes to onPart at once (then this code keeps none).
  let pending = [], anyFits = false;
  const settle = (p) => {
    parts.push(p);
    if (!p.over && !anyFits) { anyFits = true; if (onPart) for (const x of pending) { onPart(x); delete x.bytes; } pending = []; }
    if (!anyFits) { pending.push(p); return; }
    if (onPart) { onPart(p); delete p.bytes; }
  };
  while (placed < n) {
    const s = placed, part = parts.length + 1;
    // lo: the last page (0-based) of the longest part from s measured within the limit (s - 1: none yet), best: its
    // save; hi: the last page of the shortest part measured over it (n: none yet), hiSize: its bytes
    let lo = s - 1, best = null, hi = n, hiSize = Infinity, tries = 0, alone = null;
    let e = Math.min(n - 1, s + guess - 1);
    for (;;) {
      const r = await save(s, e, part);
      tries++;
      if (r.size <= limit) { lo = e; best = r; } else { hi = e; hiSize = r.size; if (e === s) { alone = r; break; } }
      if (lo === n - 1 || hi === lo + 1) break; // settled: lo fits and lo + 1 does not, or lo is the last page
      let next;
      if (hi === n) { // nothing over the limit yet: grow by the bytes per page measured, at least 1 page and at most double
        const cnt = lo - s + 1;
        next = lo + Math.max(1, Math.min(cnt, Math.floor((limit - best.size) / (best.size / cnt))));
      } else if (tries % 2 === 1) { // between the measured sizes, by the bytes per page they give
        const per = lo >= s ? (hiSize - best.size) / (hi - lo) : hiSize / (hi - s + 1), base = lo >= s ? best.size : 0;
        next = lo + Math.floor((limit - base) / Math.max(per, 1e-9));
      } else next = Math.floor((lo + hi) / 2); // halving: the search ends whatever the sizes do
      e = Math.min(hi - 1, n - 1, Math.max(lo + 1, next));
    }
    if (alone) { // page s alone is over the limit: a part of its own, marked
      if (!smallest || alone.size < smallest.size) smallest = { size: alone.size, page: s + 1 };
      for (const f of alone.cleared) cleared.add(f);
      placed = s + 1;
      settle({ from: s + 1, to: s + 1, size: alone.size, over: true, bytes: alone.bytes });
      continue;
    }
    for (const f of best.cleared) cleared.add(f);
    placed = lo + 1;
    guess = lo - s + 1;
    settle({ from: s + 1, to: lo + 1, size: best.size, over: false, bytes: best.bytes });
  }
  if (!anyFits) {
    for (const x of parts) delete x.bytes;
    throw new SizeSplitError('all-over', { smallest: smallest.size, page: smallest.page, pages: n, limit });
  }
  return { within: false, size: bytes.length, pages: n, parts, saves, cleared: [...cleared] };
}
