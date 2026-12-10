// Inputs over the limits of xml-xslt-viewer (tests/hostile.mjs over), sizes from the source.
import { pageSays } from './limits.mjs';
import { MAX_BYTES } from '../../src/xslt-read.js';
const across = 'skip: a limit of the files chosen together, held by the page before any file is read, not by decodeXml';
// the page's sentence (src/tools/xml-xslt-viewer.js sentence(): the code's string, the size limit in MiB)
const refused = (o) => (o.refused && o.error ? pageSays('xml-xslt-viewer', o.error.code, { file: 'a.xml', label: '', at: 0, mib: MAX_BYTES / 1048576 }) : null);
export const over = {
  limits: ['src/xslt-read.js#MAX_BYTES', 'src/xslt-read.js#MAX_TOTAL', 'src/xslt-read.js#MAX_FILES', 'src/xslt-read.js#TIME_LIMIT'],
  cases: {
    MAX_BYTES: { what: 'is larger than the', code: 'big', make: () => { const b = new Uint8Array(MAX_BYTES + 1).fill(32); b.set(new TextEncoder().encode('<a/>')); return b; }, says: refused },
    MAX_TOTAL: across,
    MAX_FILES: across,
    TIME_LIMIT: 'skip: a limit by the clock with no way to put in another clock: the page stops the worker after it (src/tools/xml-xslt-viewer.js work()) and says so; the read function neither holds nor reads it',
  },
};
