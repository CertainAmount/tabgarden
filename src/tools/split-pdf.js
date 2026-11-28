import { T, el, fmt, filePicker, run, addDownload, zipAndDownload, preloadZip, baseName, withFile, readPdf, progress, UserError } from '../common.js';
import { copyPagesClean, dropUnreachable } from '../pdf-pages.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument } = PL;
preloadZip(); // the ZIP writer, fetched when idle after load and used only for "Download all"

const opts = document.getElementById('options');
const ranges = el('input', { id: 'ranges', type: 'text', placeholder: '1-3, 5' });
const each = el('input', { id: 'each', type: 'checkbox' });
ranges.setAttribute('aria-describedby', 'pages-hint');
opts.append(el('label', {}, T.pages + ' ', ranges), el('label', {}, each, ' ' + T.eachPage), el('p', { id: 'pages-hint', class: 'hint' }, T.pagesHint));

const picker = filePicker({ accept: 'application/pdf', multiple: false, reorder: false, onChange: () => {} });

// "1-3, 5, 8-" -> zero-based indices within [0, n)
export function parseRanges(text, n) {
  const out = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else throw new UserError(fmt(T.errRange, { part }));
    if (a < 1 || a > b) throw new UserError(fmt(T.errRange, { part }));
    if (b > n) throw new UserError(fmt(T.errRangeOut, { part, n }));
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

document.getElementById('run').addEventListener('click', () => run(async (note) => {
  const [file] = picker.files;
  if (!file) throw new UserError(T.needFile);
  const src = await readPdf(PDFDocument, file);
  const n = src.getPageCount();
  // Empty Pages field: every page as its own PDF (plus a ZIP). A copy of the whole file is never the result.
  // Pages listed: one PDF with those pages, or one PDF per listed page when the box is ticked.
  const all = !ranges.value.trim();
  const idx = all ? [...Array(n).keys()] : parseRanges(ranges.value, n);
  if (!idx.length) throw new UserError(fmt(T.errNoPages, { text: ranges.value.trim() })); // e.g. only commas: no empty PDF
  const stem = baseName(file.name);
  if (all || each.checked) {
    const out = [];
    for (const [k, i] of idx.entries()) {
      progress(k + 1, idx.length);
      // copying a page reads the objects it uses, which can fail on a damaged file: only that step is put down to
      // the file ('pdfRead'); creating and saving the new PDF are ours, so their failures are not called a bad file
      const d = await PDFDocument.create();
      // copyPagesClean: no other page of the file comes along through links, notes or form fields (pdf-pages.js)
      const [p] = await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, [i]));
      d.addPage(p);
      dropUnreachable(PL, d);
      const blob = new Blob([await d.save()], { type: 'application/pdf' });
      const name = `${stem}-p${String(i + 1).padStart(3, '0')}.pdf`;
      out.push({ name, blob });
      addDownload(blob, name);
    }
    if (out.length > 1) await zipAndDownload(out, `${stem}-pages.zip`, note);
  } else {
    const d = await PDFDocument.create();
    (await withFile(file, 'pdfRead', () => copyPagesClean(PL, src, d, idx))).forEach((p) => d.addPage(p));
    dropUnreachable(PL, d);
    const blob = new Blob([await d.save()], { type: 'application/pdf' });
    addDownload(blob, `${stem}-extract.pdf`);
  }
}));
