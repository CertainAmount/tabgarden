// Extract Hyperlinks from Excel: reads the chosen workbooks off the page's main thread (src/xlsx-hyperlinks.js), so a
// large workbook does not hold the page. A module worker started when the page is idle
// (src/tools/extract-hyperlinks-from-excel.js, through src/heavy.js workerJobs); its imports are fetched then, so it
// still works once the connection drops.
//
// One job reads the files of a choice in order: { files: [File], from, count, rowsLeft, charsLeft } (from: the number of
// the first one in the whole choice; rowsLeft, charsLeft: how many links, and characters of them, the page still keeps).
// While it works it sends { id, progress }:
//   { what: 'file', index, count, name }              a file is started (index counts from 1 in the whole choice)
//   { what: 'part', index, part, parts, done, total }  the part of that file being read, and its bytes read of all
//   { what: 'rows', index, rows }                     links found so far, in batches of at most 1,000
//   { what: 'read', index, read }                     the file's result without its rows (sent before), or
//                                                     { error: { code, … } } (refused, in words on the page)
// and at the end { id, done: count }. The links reach the page as they are found, so Stop (which ends the worker) keeps
// what was found before it, and a file that ends the worker (out of memory) costs only itself.
import { readHyperlinks } from './xlsx-hyperlinks.js';

const chars = (rows) => rows.reduce((a, r) => a + r.text.length + r.address.length + r.location.length + r.tooltip.length + r.formula.length + r.name.length, 0);
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  let left = job && job.rowsLeft !== undefined ? job.rowsLeft : Infinity;
  let leftChars = job && job.charsLeft !== undefined ? job.charsLeft : Infinity;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    let read;
    try {
      read = await readHyperlinks(f, {
        rowsLeft: left, charsLeft: leftChars,
        onProgress: (p) => tell({ ...p, index, count, name: f.name }),
        onRows: (rows) => { left -= rows.length; leftChars -= chars(rows); tell({ what: 'rows', index, rows }); },
      });
    } catch (err) {
      read = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } };
    }
    tell({ what: 'read', index, read });
  }
  self.postMessage({ id, done: files.length });
};
