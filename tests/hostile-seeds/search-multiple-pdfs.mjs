// Hostile seed of search-multiple-pdfs (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with
// the hostile body put where its reader has to go through it.
import { te, cat } from './common.mjs';
import { bigFile, pageCode } from './limits.mjs';
import { pdfOf, pagesPdf, textPages } from './pdf-to-text.mjs';
import { LIMITS as READ } from '../../src/pdf-search-read.js';
// PDF of one page whose content shows the body as one text string of Helvetica, so the body reaches PDF.js's text reader
// and then the search (Search Text in Multiple PDFs); the page is wide enough for the string (PDF.js leaves out of the
// text what is drawn outside the page's box)
export function pdfText(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100000000 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  const content = cat('BT /F1 10 Tf 10 100 Td (', body, ') Tj ET');
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${content.length} >>\nstream\n`, content, '\nendstream\nendobj\n'));
  offs.push(at); push(te.encode('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 6\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

// ---------- over the limits (tests/hostile.mjs over) ----------
// the page's own sentences (src/tools/search-multiple-pdfs.js): a refusal, and the line under a file searched
const page = () => pageCode('search-multiple-pdfs', ['LIMITS', 'QUIET', 'WHY', 'STATUS_OF', 'STATUS_KEY', 'noun', 'refusal', 'statusOf', 'fileLine'], { READ });
const refused = async (o) => (o.refused ? (await page()).refusal('a.pdf', o.error.code, o.error).why : null);
// a file searched: its line as the page shows it, from the reader's answer
const searchedLine = async (o) => {
  if (o.refused || !o.value || !o.value.result) return null;
  const r = o.value.result, totals = o.value.totals || [];
  const res = { started: true, counts: totals, across: totals.map(() => 0), read: r.read, failed: r.failed, noText: r.noText, cutPages: r.cutPages, overPages: r.overPages, loopPages: r.loopPages, missing: r.missing || 0, declared: r.declared, total: totals.reduce((a, b) => a + b, 0), pagesWith: 0, lastPage: r.pages, ended: null };
  return (await page()).fileLine({ name: 'a.pdf', pages: r.pages, copy: r.copy, res })[1];
};
const inMB = 'the page writes this limit in MB of 1,000,000 bytes, a form the harness does not make from the number';
export const over = {
  limits: ['src/pdf-search-read.js#LIMITS'],
  cases: {
    'LIMITS.bytes': { code: 'too-big', make: () => bigFile(READ.bytes + 1, te.encode('%PDF-1.7\n'), 'a.pdf'), says: refused, shows: `larger than ${READ.bytes / 1e6} MB`, why: inMB },
    'LIMITS.pages': { code: 'too-many-pages', what: 'pages, more than', make: () => pagesPdf(READ.pages + 1), says: refused },
    // one page whose text is over the letters a page is searched in: counted from the file, the page not read, said
    // (two such pages, counted; under: one of as many letters as a page is searched in)
    'LIMITS.pageChars': { cut: true, what: 'letters of text, not searched', count: 2, make: () => textPages(new Uint8Array(READ.pageChars + 1).fill(97), 2), under: () => textPages(new Uint8Array(READ.pageChars).fill(97), 1), says: searchedLine },
    // a file this site's reader cannot count the text of (no cross-reference at all), over the size such a file is read to
    'LIMITS.uncheckedBytes': { what: 'its text could not be counted', code: 'unchecked', make: () => cat('%PDF-1.7\n', new Uint8Array(READ.uncheckedBytes).fill(97)), says: refused },
    // an encrypted file (the trailer names its encryption) over the size decrypted in memory to count its text
    'LIMITS.encryptedBytes': { code: 'encrypted-big', make: () => pdfOf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>', '<< /Filter /Standard /V 1 /R 2 /O <00> /U <00> /P -4 >>', ['<< >>', new Uint8Array(READ.encryptedBytes)]], '/Encrypt 4 0 R '),
      says: refused, shows: `up to ${READ.encryptedBytes / 1e6} MB`, why: inMB },
  },
};
