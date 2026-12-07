// Find External Links in Excel: reads the chosen workbooks off the page's main thread (src/xlsx-links.js), so a large
// workbook does not hold the page. A module worker started when the page is idle (src/tools/find-external-links-in-excel.js,
// through src/heavy.js workerJobs); its imports are fetched then, so it still works once the connection drops.
//
// One job reads the files of a choice in order: { files: [File], from, count, rowsLeft } (from: the number of the first
// one in the whole choice; rowsLeft: how many places the page still keeps in its list). While it works it sends
// { id, progress }:
//   { what: 'file', index, count, name }              a file is started (index counts from 1 in the whole choice)
//   { what: 'part', index, part, parts, done, total }  the part of that file being read, and its bytes read of all
//   { what: 'rows', index, rows, targets }            places found so far (in batches), with the files new or changed
//                                                     since the batch before (each with its id: the page keeps them by id)
//   { what: 'read', index, read }                     the file's result without its rows (sent before), or
//                                                     { error: { code, … } } (refused, in words on the page)
// and at the end { id, done: count }. The places reach the page as they are found, so Stop (which ends the worker) keeps
// what was found before it, and a file that ends the worker (out of memory) costs only itself.
import { findLinks } from './xlsx-links.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  let left = job && job.rowsLeft !== undefined ? job.rowsLeft : Infinity;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    let read;
    try {
      read = await findLinks(f, {
        rowsLeft: left,
        onProgress: (p) => tell({ ...p, index, count, name: f.name }),
        onRows: (rows, targets) => { left -= rows.length; tell({ what: 'rows', index, rows, targets }); },
      });
    } catch (err) {
      read = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } };
    }
    tell({ what: 'read', index, read });
  }
  self.postMessage({ id, done: files.length });
};
