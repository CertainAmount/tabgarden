// PDF Form Data to Excel: reads the chosen PDFs' form fields off the page's main thread (src/pdf-forms-read.js), so
// hundreds of files, or one large one, do not hold the page. A module worker started when the page is idle
// (src/tools/pdf-form-data-to-excel.js, through src/heavy.js workerJobs); its imports are fetched then, so it still
// works once the connection drops.
//
// One job reads the files of a choice in order: { files: [File], from } (from: the number of the first one in the
// whole choice, for the progress). While it works it sends { id, progress }:
//   { what: 'file', index, count, name }            a file is started (index counts from 1 in the whole choice)
//   { what: 'pages' | 'fields' | 'values', … }       how far the reader is in that file (src/pdf-forms-read.js)
//   { what: 'read', index, read }                   the file's form, or { error: { code, … } } (refused, in words on the page)
// and at the end { id, done: count }. Each file's result goes to the page as soon as it is read, so a file that ends
// the worker (out of memory) costs only itself: the page starts a new job from the next file.
import { readForm, LIMITS } from './pdf-forms-read.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    let read;
    if (!f.size) read = { error: { code: 'empty' } };
    else if (f.size > LIMITS.bytes) read = { error: { code: 'too-large', limit: LIMITS.bytes } };
    else {
      let bytes = null;
      try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { read = { error: { code: 'unreadable' } }; }
      if (bytes) read = await readForm(bytes, { onProgress: (p) => tell({ ...p, index, count, name: f.name }) });
    }
    tell({ what: 'read', index, read });
  }
  self.postMessage({ id, done: files.length });
};
