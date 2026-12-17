// Hostile seed of pdf-comments-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat } from './common.mjs';
import { pageCode } from './limits.mjs';
import { pdfOf } from './pdf-to-text.mjs';
import { LIMITS as READ } from '../../src/pdf-comments-read.js';
import { SAY_FLAGS, SAY_COUNTS, longCells, notesPlan, NOTE_SAY } from '../../src/pdf-comments-sheet.js';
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

// ---------- over the limits (tests/hostile.mjs over) ----------
// one page (wide enough for a long line of text) with the content given and the annotations given (each an object)
const W = 100000000;
const marked = (content, annots) => pdfOf([
  '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [${annots.map((_, i) => `${i + 6} 0 R`).join(' ')}] >>`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', ['<< >>', content], ...annots]);
const g = READ.glyphsPerPage.toLocaleString('en-US');
// a highlight of one small area at the start of the line (a second mark on a page, cheaper to look under than a whole one)
const small = '<< /Type /Annot /Subtype /Highlight /Rect [0 95 20 115] /QuadPoints [0 115 20 115 0 95 20 95] /Contents (b) >>';
const line = (n) => cat('BT /F1 10 Tf 0 100 Td (', new Uint8Array(n).fill(97), ') Tj ET');
// a highlight whose areas (k of them) each cover the whole page
const highlight = (k) => `<< /Type /Annot /Subtype /Highlight /Rect [0 0 ${W} 200] /QuadPoints [${` 0 200 ${W} 200 0 0 ${W} 0`.repeat(k)} ] /Contents (a) >>`;
// the page's own sentences (src/tools/pdf-comments-to-excel.js): a refusal, and the notes said about a file read (with
// the pieces notesFor uses for the Notes choices of Save as)
const page = () => pageCode('pdf-comments-to-excel', ['REFUSE', 'refusal', 'isNotes', 'NOTE_SKIP', 'NOTE_KEYS', 'notesFor'], { READ, SAY_FLAGS, SAY_COUNTS, longCells, notesPlan, NOTE_SAY });
const refused = async (o) => (o.refused ? (await page()).refusal('a.pdf', o.error.code) : null);
const notes = async (o) => {
  if (o.refused || !o.value || !o.value.comments) return null;
  const n = (await page()).notesFor({ docs: [{ name: 'a.pdf', read: o.value }], skipped: [], fonts: false }, null, { out: 'csv' });
  return n.first.join(' ');
};
// the same with Save as on Notes: Markdown (the sentences of the notes' reading order)
const notesMd = async (o) => {
  if (o.refused || !o.value || !o.value.comments) return null;
  const n = (await page()).notesFor({ docs: [{ name: 'a.pdf', read: o.value }], skipped: [], fonts: false }, null, { out: 'md' });
  return [...n.first, ...n.rest].join(' ');
};
// two such pages, each with a highlight of a small area at the start of its line (their own annotation objects)
const twoPages = (content) => pdfOf([
  '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  ...[7, 8].map((a) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [${a} 0 R] >>`),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', ['<< >>', content], small, small]);
export const over = {
  limits: ['src/pdf-comments-read.js#LIMITS'],
  cases: {
    'LIMITS.comments': { what: 'comments, more than this page', code: 'too-many', make: () => marked(line(1), Array.from({ length: READ.comments + 1 }, () => '<< /Type /Annot /Subtype /Text /Rect [0 0 1 1] >>')), says: refused },
    // (text and unsafeBytes are both 8 MiB: each sentence named by its own words)
    'LIMITS.text': { code: 'text-too-long', what: 'more comment text than this page reads', make: () => marked(line(1), [cat('<< /Type /Annot /Subtype /Text /Rect [0 0 1 1] /Contents (', new Uint8Array(READ.text + 1).fill(97), ') >>')]), says: refused },
    // a file whose cross-reference cannot be read (none at all), over the size such a file is read to
    'LIMITS.unsafeBytes': { code: 'damaged-large', what: 'such files are read only up to', make: () => cat('%PDF-1.7\n', new Uint8Array(READ.unsafeBytes).fill(97)), says: refused },
    'LIMITS.letters': 'skip: over 50 pages of 2,000,000 letters each, every one laid out by PDF.js: minutes of processor time and gigabytes, past what a test may take on this machine (tests/pdf-comments.mjs refuses a file over a lowered limit)',
    // one page of more letters than are placed, a highlight over it: the page cut there, said
    // (two highlights on it, counted; both sentences of the limit, each with its value: 2026-12-10 review, the marks'
    // sentence with a wrong value passed beside the pages' one; under: a page of as many letters as are placed)
    'LIMITS.glyphsPerPage': { cut: true, what: [`Marks on pages of more than ${g} letters`, `only the first ${g} were searched`, `Pages with more than ${g} letters`], count: 2,
      make: () => marked(line(READ.glyphsPerPage + 1), [highlight(1), small]), under: () => marked(line(READ.glyphsPerPage), [highlight(1), small]), says: notes },
    // a highlight of many areas over a page of 20,000 letters: the letters looked at for its text pass the limit, its
    // text not read, said (two such highlights; under: one of as many areas as the limit takes)
    'LIMITS.checks': { cut: true, what: 'letter-to-mark comparisons', count: 2, make: () => marked(line(20000), [highlight(Math.ceil(READ.checks / 20000) + 1), highlight(Math.ceil(READ.checks / 20000) + 1)]),
      under: () => marked(line(20000), [highlight(Math.floor(READ.checks / 20000) - 1)]), says: notes },
    // two pages of more letters than the notes' reading order lays out, each with a mark: their marks listed from the
    // top down, said with Save as on Notes (under: as many letters as are laid out)
    'LIMITS.layoutLetters': { cut: true, what: 'listed from the top down without looking for columns', count: 2,
      make: () => twoPages(line(READ.layoutLetters + 1)), under: () => twoPages(line(READ.layoutLetters)), says: notesMd },
  },
};
