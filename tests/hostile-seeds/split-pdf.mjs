// Hostile seed of split-pdf (tests/hostile.mjs, TOOL_TESTS hostile.seed): what its worker does with a file (src/pdf-split.js:
// opened, its bookmarks read, its first pages each made a file) and the split by file size (src/pdf-size-split.js
// splitBySize), which saves parts of it to measure them.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { te, cat } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/pdf-size-split.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
// The function the page's worker gives a chosen file to, with pdf-lib passed in as the worker passes it (here the
// package's ESM build; in the worker the same library from this site). HOSTILE_ROOT: the module from that copy of src/.
let L = null, S = null, W = null;
export async function read(bytes, limit) {
  L ||= await import(pathToFileURL(process.env.PDF_LIB || path.join(SITE, 'node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
  S ||= await import(pathToFileURL(path.join(process.env.HOSTILE_ROOT || SITE, 'src/pdf-size-split.js')).href);
  W ||= await import(pathToFileURL(path.join(process.env.HOSTILE_ROOT || SITE, 'src/pdf-split.js')).href);
  if (bytes.length <= S.LIMITS.bytes) {
    const doc = await W.openPdf(L, bytes);
    if (doc.pages <= S.LIMITS.pages) { W.bookmarksOf(L, doc); await W.splitFiles(L, doc, Array.from({ length: Math.min(doc.pages, 20) }, (_, i) => [i]), { onFile: () => {} }); }
  }
  return S.splitBySize(L, bytes, limit);
}

// A PDF of objects (strings or bytes), with its cross-reference table right
function file(objs) {
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(cat(`${i + 1} 0 obj\n`, o, '\nendobj\n')); });
  const xref = at;
  push(te.encode(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}
// two pages: the first one's content stream is the body (so a file over the limit has a page over it on its own, put
// in a part by itself), the second a small page that fits (so the split gives a result)
export function pdf(body) {
  return file(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    cat(`<< /Length ${body.length} >>\nstream\n`, body, '\nendstream')]);
}
// n empty pages
export function manyPages(n) {
  const kids = Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(' ');
  return file(['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`, ...Array.from({ length: n }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>')]);
}

// ---------- over the limits of src/pdf-size-split.js (tests/hostile.mjs over) ----------
// the page's sentence (src/tools/split-pdf.js sizeRefusal(), run as the page has it), given the error as
// src/pdf-split-worker.js passes it on ({ code, ...info }) and a typed limit of 1 MB
const refused = async (o) => {
  if (!o.refused || !o.error) return null;
  const P = await pageCode('split-pdf', ['nf', 'inUnit', 'SZ_SAYS', 'sizeRefusal']);
  return P.sizeRefusal({ code: o.error.code, ...(o.error.info || {}) }, 'a.pdf', '1 MB (1,000,000 bytes)', (n, up) => P.inUnit(n, 'MB', up));
};
export const over = {
  limits: ['src/pdf-size-split.js#LIMITS'],
  cases: {
    'LIMITS.bytes': 'skip: a file over 500,000,000 bytes, more than the 100 MB a test may make on this machine',
    // what: the words that make it the page limit (the file-size sentence holds the value 10,000 too when given it)
    'LIMITS.pages': { code: 'too-many-pages', what: 'pages, more than', make: () => manyPages(LIMITS.pages + 1), says: refused },
  },
};
