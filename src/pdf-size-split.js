// Split PDF by file size: one PDF cut into parts in page order, each part a saved file of at most `limit` bytes, a page
// never cut. No DOM here: the page runs it in a worker (src/pdf-split-worker.js) and the Node tests run the same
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
// Each part is made as the files of Split PDF's other ways are (src/pdf-split.js makeFile): what a part keeps and leaves out
// (bookmarks, the form, a link to a page of another part) is the same.
import { openPdf as open, makeFile, leftOf, add, nothing, SplitError } from './pdf-split.js';
export { parseSize } from './split-plan.js';

// Limits held before anything is made. bytes: the chosen file (1 MB = 1,000,000 bytes, as the page writes sizes);
// pages: the pages of the file (each part is searched for with saves of up to all of them).
export const LIMITS = { bytes: 500000000, pages: 10000 };

// A refusal in words on the page: the codes of src/pdf-split.js SplitError, and 'too-many-pages' (info.limit, info.pages),
// 'limit' (the limit is not a whole number of bytes above 0), 'all-over' (info.smallest: the bytes of the smallest page
// alone, info.page: its number, info.pages)
export const SizeSplitError = SplitError;

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

// The file opened (src/pdf-split.js openPdf), within the limits of this way
const tooLarge = (size) => { if (size > LIMITS.bytes) throw new SizeSplitError('too-large', { limit: LIMITS.bytes, size }); };
export async function openPdf(L, bytes) { if (bytes) tooLarge(bytes.length); return open(L, bytes); }

// splitBySize(L, file, limit, { onProgress, onPart }) -> { within, size, pages, parts, saves, left }
//   file: the bytes, or what src/pdf-split.js openPdf gave
//   within: true when the file is already at most limit bytes (no part is made; size: its bytes)
//   parts: [{ from, to (1-based pages), size, over, bytes? }] in order; onPart(part) gets each part with its bytes as soon
//     as it is settled (the bytes are then not kept here: the worker hands them to the page); without onPart they stay
//     in the parts
//   onProgress({ part, placed, pages, from, to, saves }): before each save (placed: pages already in finished parts;
//     from-to: the pages being tried for part number `part`)
//   saves: how many times a part was saved to be measured; left: what the parts do not hold (src/pdf-split.js leftOf)
export async function splitBySize(L, file, limit, { onProgress = null, onPart = null } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new SizeSplitError('limit');
  const doc = file && file.src ? file : await openPdf(L, file), n = doc.pages, size = doc.size;
  tooLarge(size);
  if (n > LIMITS.pages) throw new SizeSplitError('too-many-pages', { limit: LIMITS.pages, pages: n });
  if (size <= limit) return { within: true, size, pages: n, parts: [], saves: 0, left: null };
  const said = nothing();
  let saves = 0, placed = 0;
  const parts = [];
  // one part saved: the pages from..to (0-based), copied and cleaned as the other ways of splitting do
  const save = async (from, to, part) => {
    if (onProgress) onProgress({ part, placed, pages: n, from: from + 1, to: to + 1, saves });
    saves++;
    const { bytes: out, said: one } = await makeFile(L, doc, range(from, to));
    return { bytes: out, size: out.length, said: one };
  };
  let guess = Math.max(1, Math.floor(limit / Math.max(1, size / n))); // pages per part: the file's average for the first part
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
      add(said, alone.said);
      placed = s + 1;
      settle({ from: s + 1, to: s + 1, size: alone.size, over: true, bytes: alone.bytes });
      continue;
    }
    add(said, best.said);
    placed = lo + 1;
    guess = lo - s + 1;
    settle({ from: s + 1, to: lo + 1, size: best.size, over: false, bytes: best.bytes });
  }
  if (!anyFits) {
    for (const x of parts) delete x.bytes;
    throw new SizeSplitError('all-over', { smallest: smallest.size, page: smallest.page, pages: n, limit });
  }
  return { within: false, size, pages: n, parts, saves, left: leftOf(L, doc, said) };
}
