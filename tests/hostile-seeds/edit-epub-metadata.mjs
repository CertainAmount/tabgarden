// Hostile seed of edit-epub-metadata (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small EPUB 3 book with a
// cover page, and the hostile body as its title and description in the package document (which src/epub-edit.js
// readForEdit parses with the offsets of its elements) and inside the cover page it reads to find the cover picture.
import { zip, cat, utf8Of } from './common.mjs';
const OPF = 'http://www.idpf.org/2007/opf', DC = 'http://purl.org/dc/elements/1.1/', XH = 'http://www.w3.org/1999/xhtml', OPS = 'http://www.idpf.org/2007/ops';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde]);
export function epub(body) {
  const text = utf8Of(body);
  return zip([
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'EPUB/package.opf', data: cat(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="${OPF}" version="3.0" unique-identifier="uid"><metadata xmlns:dc="${DC}"><dc:identifier id="uid">urn:uuid:00000000-0000-4000-8000-00000000000b</dc:identifier><dc:title>`, text, '</dc:title><dc:description>', text, `</dc:description><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-08T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="pic" href="cover.png" media-type="image/png" properties="cover-image"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="cover"/><itemref idref="c1"/></spine></package>`) },
    { name: 'EPUB/nav.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}" xmlns:epub="${OPS}"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>` },
    { name: 'EPUB/cover.xhtml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>Cover</title></head><body><div><img src="cover.png" alt="`, text, '"/></div></body></html>') },
    { name: 'EPUB/cover.png', data: PNG },
    { name: 'EPUB/c1.xhtml', data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="${XH}"><head><title>One</title></head><body><p>One</p></body></html>` },
  ]);
}
