// Hostile seed of edit-epub-metadata (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small EPUB 3 book with a
// cover page, and the hostile body as its title and description in the package document (which src/epub-edit.js
// readForEdit parses with the offsets of its elements) and inside the cover page it reads to find the cover picture.
import { zip, cat, utf8Of, le16 } from './common.mjs';
import { pageCode, declare, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/epub-edit.js';
const OPF = 'http://www.idpf.org/2007/opf', DC = 'http://purl.org/dc/elements/1.1/', XH = 'http://www.w3.org/1999/xhtml', OPS = 'http://www.idpf.org/2007/ops';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde]);
export function epub(body, cover = PNG) {
  const text = utf8Of(body);
  return zip([
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'EPUB/package.opf', data: cat(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="${OPF}" version="3.0" unique-identifier="uid"><metadata xmlns:dc="${DC}"><dc:identifier id="uid">urn:uuid:00000000-0000-4000-8000-00000000000b</dc:identifier><dc:title>`, text, '</dc:title><dc:description>', text, `</dc:description><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-08T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="pic" href="cover.png" media-type="image/png" properties="cover-image"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="cover"/><itemref idref="c1"/></spine></package>`) },
    { name: 'EPUB/nav.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}" xmlns:epub="${OPS}"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>` },
    { name: 'EPUB/cover.xhtml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>Cover</title></head><body><div><img src="cover.png" alt="`, text, '"/></div></body></html>') },
    { name: 'EPUB/cover.png', data: cover },
    { name: 'EPUB/c1.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>One</title></head><body><p>One</p></body></html>` },
  ]);
}

// ---------- over the limits of src/epub-edit.js (tests/hostile.mjs over) ----------
// a ZIP whose end record counts the entries given
const counted = (z, n) => { z.set(le16(n), z.length - 22 + 8); z.set(le16(n), z.length - 22 + 10); return z; };
// the page's sentences, run as the page has them (src/tools/edit-epub-metadata.js): a refusal by its code, with its
// limit (why()), and the line of a cover larger than is shown (coverBigLine())
const page = () => pageCode('edit-epub-metadata', ['MB', 'QUIET', 'WHY', 'why', 'size', 'coverBigLine', 'typeName'], { LIMITS });
const refused = async (o) => { const e = o.value && o.value.error; return e ? (await page()).why(e.code, e.limit) : null; };
const EXPORT = 'skip: a limit of the copy being written (counted when Save makes it), not of reading the book';
export const over = {
  limits: ['src/epub-edit.js#LIMITS'],
  // the check of the book's size before it is read: the page gives the chosen file to its worker (src/epub-edit-worker.js
  // read, through src/epub-edit.js readForEdit), whose refusal the page says (why)
  sizeFirst: { 'LIMITS.bytes': { what: 'Not opened: larger than', shows: '1,000 MB', why: 'the page writes this limit in MB (1,000,000 bytes)', name: 'a.epub', check: async (file) => { const r = ((await workerJob('src/epub-edit-worker.js', { type: 'read', file })).read) || {}; return r.error ? (await page()).why(r.error.code, r.error.limit) : null; } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (1,000,000,000 bytes); the page refuses a book over it from its size before reading it',
    'LIMITS.entries': { what: 'files, more than this page', code: 'entries', make: () => counted(epub('a'), LIMITS.entries + 1), says: refused },
    'LIMITS.part': { what: 'its package document', code: 'part-big', make: () => declare(epub('a'), 'EPUB/package.opf', LIMITS.part + 1), says: refused },
    // a cover picture one byte larger than is shown (its bytes are there: every file is read once): the cover line says
    // its size and the limit (under: one of the limit's size)
    'LIMITS.picture': { cut: true, what: 'this page shows', make: () => { const c = new Uint8Array(LIMITS.picture + 1); c.set(PNG); return epub('a', c); }, under: () => { const c = new Uint8Array(LIMITS.picture); c.set(PNG); return epub('a', c); },
      says: async (o) => (o.value && o.value.cover && !o.value.picture ? (await page()).coverBigLine(o.value.cover) : null) },
    'LIMITS.unpacked': 'skip: more than 100 MB of input would be needed (the bytes unpacked are counted as they come, to 4 GiB)',
    // a chapter that declares one byte more unpacked than one file may take
    'LIMITS.entry': { code: 'entry', make: () => declare(epub('a'), 'EPUB/c1.xhtml', LIMITS.entry + 1), says: refused, shows: 'more than 1 GiB', why: 'the page writes this limit in GiB' },
    'LIMITS.outEntries': EXPORT,
    'LIMITS.out': EXPORT,
  },
};
