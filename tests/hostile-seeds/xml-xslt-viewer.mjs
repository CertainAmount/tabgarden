// Inputs over the limits of xml-xslt-viewer (tests/hostile.mjs over), sizes from the source.
import { pageCode, bigFile } from './limits.mjs';
import { MAX_BYTES, MAX_TOTAL, MAX_FILES, XsltError } from '../../src/xslt-read.js';
// the page's check of the files chosen together, from their number and sizes before any is read (src/tools/xml-xslt-viewer.js
// tooMany, which choose() calls first), run on stand-ins of the files (2026-12-10 review, second: its size sentence had no
// case, and MiB written as MB beside the limit's MiB passed)
const together = async (files) => (await pageCode('xml-xslt-viewer', ['tooMany'], { MAX_FILES, MAX_TOTAL })).tooMany(files);
const small = () => new TextEncoder().encode('<a/>');
// the page's sentence (src/tools/xml-xslt-viewer.js sentence(), run as the page has it: the code's string, the size limit in MiB)
const refused = async (o) => (o.refused && o.error ? (await pageCode('xml-xslt-viewer', ['sentence'], { XsltError, MAX_BYTES })).sentence(o.error, 'a.xml') : null);
export const over = {
  limits: ['src/xslt-read.js#MAX_BYTES', 'src/xslt-read.js#MAX_TOTAL', 'src/xslt-read.js#MAX_FILES', 'src/xslt-read.js#TIME_LIMIT'],
  sizeFirst: { MAX_TOTAL: { what: 'The chosen files add up to', name: 'a.xml', check: (file) => together([file]) } },
  cases: {
    MAX_BYTES: { what: 'is larger than the', code: 'big', make: () => { const b = new Uint8Array(MAX_BYTES + 1).fill(32); b.set(new TextEncoder().encode('<a/>')); return b; }, says: refused },
    MAX_TOTAL: 'skip: more than 100 MB of input would be needed (128 MiB together); the page refuses the choice from the sizes before reading it',
    // one more file than are taken: the read of one file stands in for the page's reading, and the step after it is the
    // page's count of the files chosen with it (stand-ins of a byte each); says asks the page again for its sentence
    MAX_FILES: { what: 'files were chosen; this tool takes up to', make: small, after: async () => { const s = await together(Array.from({ length: MAX_FILES + 1 }, (_, i) => bigFile(1, small(), `f${i}.xml`))); return s ? { error: s } : { read: true }; }, says: async (o) => (o.refused ? together(Array.from({ length: MAX_FILES + 1 }, (_, i) => bigFile(1, small(), `f${i}.xml`))) : null) },
    TIME_LIMIT: 'skip: a limit by the clock with no way to put in another clock: the page stops the worker after it (src/tools/xml-xslt-viewer.js work()) and says so; the read function neither holds nor reads it',
  },
};
