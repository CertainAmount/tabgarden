// Hostile seed of pdf-comments-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat } from './common.mjs';
// PDF with a highlight: one page whose content stream is the body and a highlight over the whole page, so a reader of
// marked text goes through the body's text (PDF Comments to Excel)
export function pdfMarked(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Annots [5 0 R] >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${body.length} >>\nstream\n`, body, '\nendstream\nendobj\n'));
  offs.push(at); push(te.encode('5 0 obj\n<< /Type /Annot /Subtype /Highlight /Rect [0 0 200 200] /QuadPoints [0 200 200 200 0 0 200 0] /Contents (a) >>\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 6\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}
