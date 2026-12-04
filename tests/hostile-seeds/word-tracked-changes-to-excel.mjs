// Hostile seed of word-tracked-changes-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat, utf8Of } from './common.mjs';
// Word: a document whose one tracked insertion holds the body as its text, and whose deletion holds it as deleted text
// (the reader keeps the text of each change, and the text around it for the context columns)
export function docx(body) {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const t = utf8Of(body);
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/document.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body><w:p><w:r><w:t>a </w:t></w:r><w:ins w:id="1" w:author="a" w:date="2026-12-04T00:00:00Z"><w:r><w:t>`, t, '</w:t></w:r></w:ins><w:del w:id="2" w:author="b"><w:r><w:delText>', t, '</w:delText></w:r></w:del><w:r><w:t> z</w:t></w:r></w:p></w:body></w:document>') },
  ]);
}
