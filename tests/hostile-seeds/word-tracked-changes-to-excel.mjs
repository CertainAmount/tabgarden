// Hostile seed of word-tracked-changes-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat, utf8Of } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/word-changes-read.js';
// Word: a document whose one tracked insertion holds the body as its text, and whose deletion holds it as deleted text
// (the reader keeps the text of each change, and the text around it for the context columns)
export function docx(body) {
  const t = utf8Of(body);
  return word(cat('<w:p><w:r><w:t>a </w:t></w:r><w:ins w:id="1" w:author="a" w:date="2026-12-04T00:00:00Z"><w:r><w:t>', t, '</w:t></w:r></w:ins><w:del w:id="2" w:author="b"><w:r><w:delText>', t, '</w:delText></w:r></w:del><w:r><w:t> z</w:t></w:r></w:p>'));
}
// a Word file of the body's paragraphs given (text or bytes), and a footnotes part when its notes are given
function word(paragraphs, notes) {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/document.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>`, paragraphs, '</w:body></w:document>') },
    ...(notes ? [
      { name: 'word/_rels/document.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>' },
      { name: 'word/footnotes.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${W}>`, notes, '</w:footnotes>') },
    ] : []),
  ]);
}

// ---------- over each limit of src/word-changes-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
// the page's sentence for a refusal (src/tools/word-tracked-changes-to-excel.js why(), run as the page has it)
const refused = async (o) => (o.refused && o.error ? (await pageCode('word-tracked-changes-to-excel', ['ROWS', 'WHY', 'why'])).why('a.docx', o.error) : null);
const shown = 'a display length: longer text is shown cut there in its cell, and no change is left out';
export const over = {
  limits: ['src/word-changes-read.js#LIMITS'],
  cases: {
    'LIMITS.file': `skip: over ${LIMITS.file / 1048576} MiB, and test inputs stay under 100 MB`,
    'LIMITS.marks': { what: 'tracked changes', code: 'too-many', make: () => word('<w:p>' + '<w:ins w:id="1" w:author="a"><w:r><w:t>x</w:t></w:r></w:ins>'.repeat(LIMITS.marks + 1) + '</w:p>'), says: refused },
    // half the characters in the body and half in the footnotes: one part alone may not unpack to more than 64 MiB
    'LIMITS.chars': { what: 'characters of changed text', code: 'too-many', make: () => { const half = '<w:p><w:ins w:id="1" w:author="a"><w:r><w:t>' + 'x'.repeat(LIMITS.chars / 2 + 1) + '</w:t></w:r></w:ins></w:p>';
      return word(half, `<w:footnote w:id="1">${half}</w:footnote>`); },
    says: (o) => (o.refused && o.error && o.error.code === 'too-many' && o.error.limit === LIMITS.chars ? refused(o) : null) },
    'LIMITS.context': `skip: ${shown}`,
    'LIMITS.structText': `skip: ${shown}`,
    'LIMITS.heading': `skip: ${shown}`,
  },
};
