// Hostile seed of merge-epub (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small EPUB 3 book, and the hostile
// body as its title in the package document and as the label of a contents entry in its navigation document, which
// src/epub-read.js readBook parses (src/epub-xml.js) and walks for the list and the contents tree.
import { zip, cat, utf8Of } from './common.mjs';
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
