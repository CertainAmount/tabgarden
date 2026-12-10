// Hostile seed of word-comments-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat, utf8Of } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/word-comments-read.js';
import { table } from '../../src/word-comments-sheet.js';
// Word: a document with one comment whose text is the body
export function docx(body) {
  return word(`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>a</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
    cat('<w:comment w:id="0" w:author="a"><w:p><w:r><w:t>', utf8Of(body), '</w:t></w:r></w:p></w:comment>'));
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
// a Word file of the body's paragraphs and the comments given (text or bytes)
function word(paragraphs, comments) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/_rels/document.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>' },
    { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${paragraphs}</w:body></w:document>` },
    { name: 'word/comments.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><w:comments ${W}>`, comments, '</w:comments>') },
  ]);
}

// ---------- over each limit of src/word-comments-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
// the page's sentences (src/tools/word-comments-to-excel.js, run as the page has them): a refusal (refusal()) and the
// table it shows (tableOf(), src/word-comments-sheet.js table), whose Notes cell says a passage was cut
const page = () => pageCode('word-comments-to-excel', ['ROWS', 'refusal', 'tableOf'], { table });
const refused = async (o) => (o.refused && o.error ? (await page()).refusal('a.docx', o.error) : null);
const mark = (text) => `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>${text}</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`;
const commented = (n) => word(mark('p'.repeat(n)), '<w:comment w:id="0" w:author="a"><w:p><w:r><w:t>c</w:t></w:r></w:p></w:comment>');
export const over = {
  limits: ['src/word-comments-read.js#LIMITS'],
  cases: {
    'LIMITS.file': `skip: over ${LIMITS.file / 1048576} MiB, and test inputs stay under 100 MB`,
    'LIMITS.comments': { what: 'comments or', code: 'too-many', make: () => word(mark('a'), '<w:comment w:id="0" w:author="a"/>'.repeat(LIMITS.comments + 1)), says: refused },
    // a commented passage longer than a cell: kept up to the limit, and the comment's Notes say so (under: as long as a cell)
    'LIMITS.anchor': { cut: true, what: 'Passage cut at', make: () => commented(LIMITS.anchor + 1), under: () => commented(LIMITS.anchor),
      says: async (o) => (!o.refused && o.value ? (await page()).tableOf({ docs: [{ name: 'a.docx', read: o.value }] }, { view: 'flat', hide: false }).rows.flat().find((v) => typeof v === 'string' && v.includes('Passage cut at')) || null : null) },
    'LIMITS.heading': `skip: a heading longer than ${LIMITS.heading} characters is shown cut there, ending in an ellipsis, in the Heading path cell; nothing is left out of a comment`,
  },
};
