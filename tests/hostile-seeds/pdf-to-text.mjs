// Hostile seed of pdf-to-text (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat } from './common.mjs';
// PDF of one page whose content shows the body as one text string of Helvetica, so the body reaches PDF.js's text reader
// and then this page's lines, paragraphs and text file (the same file as the seed of Search Text in Multiple PDFs: both
// tools open files with src/pdf-search-read.js); the page is wide enough for the string (PDF.js leaves out of the text
// what is drawn outside the page's box)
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
