// Hostile seed of merge-epub (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small EPUB 3 book, and the hostile
// body as its title in the package document and as the label of a contents entry in its navigation document, which
// src/epub-read.js readBook parses (src/epub-xml.js) and walks for the list and the contents tree.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { pageCode, declare, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/epub-read.js';
import { newSummary } from '../../src/epub-merge.js';
import { clip } from '../../src/heavy.js';
const OPF = 'http://www.idpf.org/2007/opf', DC = 'http://purl.org/dc/elements/1.1/', XH = 'http://www.w3.org/1999/xhtml', OPS = 'http://www.idpf.org/2007/ops';
export function epub(body) {
  const text = utf8Of(body);
  return zip([
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'EPUB/package.opf', data: cat(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="${OPF}" version="3.0" unique-identifier="uid"><metadata xmlns:dc="${DC}"><dc:identifier id="uid">urn:uuid:00000000-0000-4000-8000-00000000000a</dc:identifier><dc:title>`, text, '</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-07T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>') },
    { name: 'EPUB/nav.xhtml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}" xmlns:epub="${OPS}"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">`, text, '</a></li></ol></nav></body></html>') },
    { name: 'EPUB/c1.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>One</title></head><body><p>One</p></body></html>` },
  ]);
}

// ---------- over the limits of src/epub-read.js (tests/hostile.mjs over) ----------
// a book whose navigation document lists the contents given (an <ol> of the list items), with a cover picture
const book = (items) => zip([
  { name: 'mimetype', data: 'application/epub+zip' },
  { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
  { name: 'EPUB/package.opf', data: `<?xml version="1.0" encoding="UTF-8"?><package xmlns="${OPF}" version="3.0" unique-identifier="uid"><metadata xmlns:dc="${DC}"><dc:identifier id="uid">urn:uuid:00000000-0000-4000-8000-00000000000a</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-07T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="cv" href="cover.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="c1"/></spine></package>` },
  { name: 'EPUB/nav.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}" xmlns:epub="${OPS}"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${items}</ol></nav></body></html>` },
  { name: 'EPUB/c1.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>One</title></head><body><p>One</p></body></html>` },
  { name: 'EPUB/cover.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
]);
const LI = '<li><a href="c1.xhtml">One</a></li>';
// contents entries n levels deep, one at each level
const nested = (n) => { let s = LI; for (let i = 1; i < n; i++) s = `<li><a href="c1.xhtml">One</a><ol>${s}</ol></li>`; return s; };
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences (src/tools/merge-epub.js): a refusal by its code and limit (why()) and a book's line in the
// list (bookLine()) and what the merge left out (leftOut()), run as the page has them
const page = () => pageCode('merge-epub', ['MB', 'SHOW', 'WHY', 'why', 'bookLine', 'leftOut'], { BOOK: LIMITS, clip });
const refused = async (o) => (o.value && o.value.error ? (await page()).why(o.value.error.code, o.value.error.limit) : null);
// the merge's summary of the book as src/epub-merge.js mergeBooks adds a book's counts to it, said by the page's leftOut
const merged = async (o) => {
  if (!o.value || o.value.error || !o.value.counts) return null;
  const s = newSummary();
  for (const k of Object.keys(o.value.counts)) if (k in s) s[k] += o.value.counts[k];
  return (await page()).leftOut(s).join('\n') || null;
};
export const over = {
  limits: ['src/epub-read.js#LIMITS'],
  // the check of a book's size before it is read: the page gives the chosen file to its worker (src/epub-worker.js read,
  // through src/epub-read.js readBook), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'Not merged: larger than', shows: '1,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.epub', check: async (file) => {
    const got = [];
    await workerJob('src/epub-worker.js', { type: 'read', files: [file], from: 0, count: 1 }, got);
    const r = (got.find((p) => p.what === 'read') || {}).read || {};
    return r.error ? (await page()).why(r.error.code, r.error.limit) : null;
  } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (1,000,000,000 bytes); the page refuses a book over it from its size before reading it',
    'LIMITS.entries': { what: 'files, more than this page', code: 'entries', make: () => counted(book(LI), LIMITS.entries + 1), says: refused },
    // the package document declares one byte more unpacked than a part read whole may take
    'LIMITS.part': { what: 'a part this page reads whole', code: 'part-big', make: () => declare(book(LI), 'EPUB/package.opf', LIMITS.part + 1), says: refused },
    // the cover picture declares one byte more than the list shows: not shown there, said in its line (under: the limit)
    'LIMITS.cover': { cut: true, what: 'not shown here', make: () => declare(book(LI), 'EPUB/cover.png', LIMITS.cover + 1), under: () => declare(book(LI), 'EPUB/cover.png', LIMITS.cover),
      says: async (o) => (o.value && !o.value.error ? (await page()).bookLine(o.value, 0) : null) },
    // (each: two entries past the limit, counted; under: as many entries, or as deep, as the limit)
    'LIMITS.toc': { cut: true, what: 'Contents entries past', count: 2, make: () => book(LI.repeat(LIMITS.toc + 2)), under: () => book(LI.repeat(LIMITS.toc)), says: merged },
    'LIMITS.depth': { cut: true, what: 'Contents entries deeper than', count: 2, make: () => book(nested(LIMITS.depth + 2)), under: () => book(nested(LIMITS.depth)), says: merged },
  },
};
