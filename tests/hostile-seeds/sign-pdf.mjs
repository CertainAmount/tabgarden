// Hostile seed of sign-pdf (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { deflateSync } from 'node:zlib';
import { te, cat } from './common.mjs';
import { pageCode, ReadPastLimit } from './limits.mjs';
import { pdfOf, pagesPdf } from './pdf-to-text.mjs';
import { DEFAULT_LIMITS } from '../../src/pdf-append/doc.js';
import * as E from '../../src/pdf-append/index.js';
// PDF: one page whose content stream is the body, with a right cross-reference table
export function pdf(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${body.length} >>\nstream\n`, body, '\nendstream\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 5\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

// ---------- over the limits (tests/hostile.mjs over) ----------
const L = DEFAULT_LIMITS;
const latin = (u) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return s; };
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const CAT = '<< /Type /Catalog /Pages 2 0 R >>', ONE = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
// one page whose content stream is the bytes given (deflated when asked)
// two pages (a count of 2 in the line under the file), both drawn by the same contents (a stream, or a list of refs)
const contentPdf = (content, deflate = false) => pdfOf([CAT, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', ...[0, 1].map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>'), [deflate ? '<< /Filter /FlateDecode >>' : '<< >>', deflate ? deflateSync(content, { level: 9 }) : content]]);
const streamsPdf = (n) => pdfOf([CAT, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', ...[0, 1].map(() => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents [${'5 0 R '.repeat(n)}] >>`), ['<< >>', te.encode('0 0 m\n')]]);
const fieldsPdf = (n) => pdfOf(['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [' + Array.from({ length: n }, (_, i) => `${i + 4} 0 R`).join(' ') + '] >> >>', ONE, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>', ...Array.from({ length: n }, () => '<< /FT /Tx /T (f) >>')]);
// the page's own sentences (src/tools/sign-pdf.js): a refusal at open, a page items cannot go on, the warnings above the pages
const page = () => pageCode('sign-pdf', ['mib', 'OPEN_LIMITS', 'openLimit', 'SAVE_LIMITS', 'saveLimit', 'engineError', 'tooLarge', 'openChosen', 'CONTENT_LIMITS', 'contentWhy', 'readyLine', 'sigLines'], { UserError: class extends Error {}, unlockLink: () => null });
// (a refusal at open goes through the page's engineError, as open() gives it)
const refused = async (o) => (o.refused ? (await page()).engineError({ name: 'a.pdf' }, o.error, L).message : null);
// the first page that takes no items, said on it, and the line under the file that counts them
const blocked = async (o) => {
  const pages = (o.value && o.value.pages) || [], pg = pages.find((x) => x.contentState === 'unknown'), P = await page();
  return [pg ? P.contentWhy(pg.contentReason, L) : null, P.readyLine('a.pdf', pages)].filter(Boolean).join(' ');
};
const saving = 'skip: held when items are saved (src/pdf-append/write.js append), not by open, the reader a chosen file is given to';
export const over = {
  limits: ['src/pdf-append/doc.js#DEFAULT_LIMITS'],
  // the page's check of a file's size before it reads it: the page's own opening of a chosen file (src/tools/sign-pdf.js
  // openChosen, which open() calls), on a stand-in of the file, so a read put before the size check fails
  sizeFirst: { 'DEFAULT_LIMITS.maxFileBytes': { what: 'the most this tool opens in one go', name: 'a.pdf', check: async (file) => (await page()).openChosen(file, E).then(() => null, (e) => { if (e instanceof ReadPastLimit) throw e; return e.message; }) } },
  cases: {
    'DEFAULT_LIMITS.maxFileBytes': 'skip: over 512 MiB, past the 100 MB a test may make; the page refuses such a file from its size before reading it (src/tools/sign-pdf.js open), with the sentence of this limit',
    // a cross-reference table whose subsection names more objects than the limit (refused before its entries are read)
    'DEFAULT_LIMITS.maxObjects': { what: 'numbered objects', code: 'too-many-objects', make: () => bytesOf(latin(pagesPdf(1)).replace('xref\n0 4\n', `xref\n0 ${L.maxObjects + 1}\n`)), says: refused },
    'DEFAULT_LIMITS.maxPages': { what: 'more pages than this tool', code: 'too-many-pages', make: () => pagesPdf(L.maxPages + 1), says: refused },
    // a file saved over itself once more than the sections followed: each section names object 1 again and the one before
    'DEFAULT_LIMITS.maxXrefSections': { what: 'cross-reference sections', code: 'xref-chain-too-long', make: () => {
      let s = latin(pagesPdf(1));
      for (let k = 0; k < L.maxXrefSections; k++) {
        const prev = +/startxref\n(\d+)\n%%EOF\n$/.exec(s)[1], at = s.length, one = s.indexOf('1 0 obj');
        s += `xref\n1 1\n${String(one).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R /Prev ${prev} >>\nstartxref\n${at}\n%%EOF\n`;
      }
      return bytesOf(s);
    }, says: refused },
    // the cross-reference stream itself packed to more than the limit unpacked
    'DEFAULT_LIMITS.maxDecodedStream': { what: 'a packed part that unpacks', code: 'stream-too-large', make: () => {
      const head = latin(pagesPdf(1)), at = head.lastIndexOf('xref\n'), packed = deflateSync(new Uint8Array(L.maxDecodedStream + 1), { level: 9 });
      return cat(head.slice(0, at), `4 0 obj\n<< /Type /XRef /Size 5 /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`, packed, `\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`);
    }, says: refused },
    // page lists inside page lists, one level deeper than the limit, a page at the bottom
    'DEFAULT_LIMITS.maxTreeDepth': { what: 'page list nested', code: 'page-tree-broken', make: () => { const d = L.maxTreeDepth + 2; return pdfOf(['<< /Type /Catalog /Pages 2 0 R >>', ...Array.from({ length: d }, (_, i) => `<< /Type /Pages /Kids [${i + 3} 0 R] /Count 1${i ? ` /Parent ${i + 1} 0 R` : ''} >>`), `<< /Type /Page /Parent ${d + 1} 0 R /MediaBox [0 0 10 10] >>`]); }, says: refused },
    // a form of more fields than are looked through for signatures: opened, and said above the pages
    'DEFAULT_LIMITS.maxFields': { cut: true, what: 'more form fields than', make: () => fieldsPdf(L.maxFields + 2), under: () => fieldsPdf(L.maxFields),
      says: async (o) => (o.value && o.value.signatures ? (await page()).sigLines('a.pdf', o.value.signatures, L).lines.join(' ') : null) },
    'DEFAULT_LIMITS.maxItems': saving, 'DEFAULT_LIMITS.maxImagePixels': saving, 'DEFAULT_LIMITS.maxPathPoints': saving, 'DEFAULT_LIMITS.maxTextChars': saving,
    'DEFAULT_LIMITS.maxAppendMs': saving, 'DEFAULT_LIMITS.maxOutputFactor': saving, 'DEFAULT_LIMITS.maxOutputExtraBytes': saving,
    // a page's instructions packed to more than the limit unpacked: opened, the page said as not taking items
    'DEFAULT_LIMITS.maxContentBytes': { cut: true, what: 'instruction bytes of one page', count: 2, make: () => contentPdf(new Uint8Array(L.maxContentBytes + 1).fill(32), true), under: () => contentPdf(new Uint8Array(L.maxContentBytes).fill(32), true), says: blocked },
    'DEFAULT_LIMITS.maxContentTokens': 'skip: 20,000,001 instructions took 1,637 ms of processor time to reach on the machine of 2026-12-10, near the 2,000 ms of clock time a page may take (maxContentMs), so which of the two a busy machine reaches first varies; each has its sentence with its value (src/tools/sign-pdf.js CONTENT_LIMITS)',
    'DEFAULT_LIMITS.maxContentMs': 'skip: a time limit (2,000 ms to read one page): reached by taking that long, not by an input of a size',
    'DEFAULT_LIMITS.maxContentScanMs': 'skip: a time limit (pages not read in it at open are read when an item is put on them), not a refusal',
    'DEFAULT_LIMITS.maxExtraQ': { cut: true, what: 'restores of a state', count: 2, make: () => contentPdf(te.encode('Q\n'.repeat(L.maxExtraQ + 1))), under: () => contentPdf(te.encode('Q\n'.repeat(L.maxExtraQ))), says: blocked },
    'DEFAULT_LIMITS.maxContentNesting': { cut: true, what: 'saved states inside saved states', count: 2, make: () => contentPdf(te.encode('q\n'.repeat(L.maxContentNesting + 1) + 'Q\n'.repeat(L.maxContentNesting + 1))),
      under: () => contentPdf(te.encode('q\n'.repeat(L.maxContentNesting) + 'Q\n'.repeat(L.maxContentNesting))), says: blocked },
    // one page whose contents name the same small stream more times than the limit
    'DEFAULT_LIMITS.maxContentStreams': { cut: true, what: 'content streams of one page', count: 2, make: () => streamsPdf(L.maxContentStreams + 1), under: () => streamsPdf(L.maxContentStreams), says: blocked },
  },
};
