import { T, filePicker, run, addDownload, baseName, withFile, readPdf, progress, UserError } from '../common.js';
import { copyPagesClean, dropUnreachable } from '../pdf-pages.js';
import * as PL from '../../vendor/pdf-lib.esm.min.js';
const { PDFDocument } = PL;

const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: true, onChange: () => {} });

document.getElementById('run').addEventListener('click', () => run(async () => {
  const files = picker.files;
  if (files.length < 2) throw new UserError(files.length ? T.needTwo : T.needFiles);
  const out = await PDFDocument.create();
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    // each file on its own, so a failure names the file
    const src = await readPdf(PDFDocument, f, { ignoreEncryption: false });
    const pages = await withFile(f, 'pdfRead', () => copyPagesClean(PL, src, out, src.getPageIndices())); // only the copy is put down to the file; links between pages point at the copies (pdf-pages.js)
    pages.forEach((p) => out.addPage(p));
  }
  // named after the first file, so several merges in one download folder can be told apart
  // save() belongs to no single file: run() turns a memory failure into its own sentence
  dropUnreachable(PL, out);
  const bytes = await out.save();
  addDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName(files[0].name)}-merged.pdf`);
}));
