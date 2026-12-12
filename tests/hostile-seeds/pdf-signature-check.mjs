// Hostile seed of pdf-signature-check (tests/hostile.mjs, TOOL_TESTS hostile.seed): the signed sample s01 of
// research/pdf-signature-check/samples with the hostile body put in a stream object before its signature dictionary, and
// its byte range written again to cover the longer file, so src/pdf-sig.js checkPdf reads the body while it looks for
// signatures, then hashes it with the rest of the signed bytes (the signature value is the sample's: the document answer
// is "does not match", the signature value still matches its certificate).
import fs from 'node:fs';
import { withBody, withDict, many } from '../../research/pdf-signature-check/make_big.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/pdf-sig-report.js';
export const signedPdf = (body) => new Uint8Array(withBody(body));

// ---------- over the limits of src/pdf-sig-report.js (tests/hostile.mjs over) ----------
const s01 = new Uint8Array(fs.readFileSync(new URL('../../research/pdf-signature-check/samples/s01-rsa-sha256.pdf', import.meta.url)));
// the page's own sentences (src/tools/pdf-signature-check.js): a refusal of the file, and the summary line over the cards
const page = () => pageCode('pdf-signature-check', ['count', 'mib', 'QUIET', 'WHY', 'fileWhy', 'summary'], { LIMITS, el: (tag, attrs, ...kids) => kids.join('') });
const refused = async (o) => (o.value && o.value.error ? (await page()).fileWhy('a.pdf', o.value.error) : null);
const summed = async (o) => (o.value && o.value.cards ? (await page()).summary(o.value, 'a.pdf') : null);
const notMade = 'skip: more than 100 MB of input would be needed';
const refs = (n) => Array.from({ length: n }, (_, k) => `${2000 + k} 0 R`).join(' ');
export const over = {
  limits: ['src/pdf-sig-report.js#LIMITS'],
  cases: {
    // the size is looked at before any byte is read: a stand-in that holds only its size and a PDF's first bytes
    'LIMITS.file': { what: 'the most this page reads in one file', code: 'too-big', make: () => bigFile(LIMITS.file + 1, s01.subarray(0, 64), 'a.pdf'), says: refused },
    // copies of s01's signature dictionary, each in an object of its own: one more than the limit besides s01's own
    'LIMITS.signatures': { cut: true, what: 'signatures or', count: 2, make: () => many(LIMITS.signatures + 1), under: () => many(LIMITS.signatures - 1), says: summed },
    'LIMITS.places': 'skip: said in the same sentence as LIMITS.signatures (one line names both); 10,001 places are run by tests/pdf-sig.mjs',
    'LIMITS.hashed': `${notMade} (8 GiB of signed bytes)`,
    'LIMITS.contents': 'skip: a value over 1 MiB is a place not read, counted in the summary line; run by tests/pdf-sig.mjs (a value of 1.1 MiB, 2.2 MiB of hexadecimal)',
    'LIMITS.after': 'skip: past it the card counts the bytes and saves after a signature and does not list what they hold; 64 MiB of saves after one',
    'LIMITS.objects': 'skip: past it the card says how many more objects were not listed; 100,000 objects saved after a signature',
    'LIMITS.eofs': 'skip: end-of-file markers past it are counted, not kept: nothing is cut',
    // s01 with a /Reference of that many different references put in its signature dictionary
    'LIMITS.refs': { cut: true, what: 'references in /Reference entries were not followed', count: 2, make: () => withDict(`/Reference [${refs(LIMITS.refs + 2)}]`), under: () => withDict(`/Reference [${refs(LIMITS.refs)}]`), says: summed },
    'LIMITS.sorted': 'skip: past it the objects after a signature are counted as not sorted by kind, said on the card and in the report; run by tests/pdf-sig.mjs (0.9 MB of objects that each open a string)',
    'LIMITS.whole': 'skip: a signature with no signed attributes over 64 MiB of signed bytes; its card says it cannot be checked, with the limit',
  },
};
