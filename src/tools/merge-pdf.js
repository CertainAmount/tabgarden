import { T, filePicker, run, addDownload, baseName, withFile, progress, UserError } from '../common.js';
import { PDFDocument } from '../../vendor/pdf-lib.esm.min.js';

const picker = filePicker({ accept: 'application/pdf', multiple: true, reorder: true, onChange: () => {} });

document.getElementById('run').addEventListener('click', () => run(async () => {
  const files = picker.files;
  if (files.length < 2) throw new UserError(files.length ? T.needTwo : T.needFiles);
  const out = await PDFDocument.create();
  for (const [k, f] of files.entries()) {
    progress(k + 1, files.length);
    // each file on its own, so a failure names the file
    await withFile(f, 'pdf', async () => {
      const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: false });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
    });
  }
  // named after the first file, so several merges in one download folder can be told apart
  addDownload(new Blob([await out.save()], { type: 'application/pdf' }), `${baseName(files[0].name)}-merged.pdf`);
}));
