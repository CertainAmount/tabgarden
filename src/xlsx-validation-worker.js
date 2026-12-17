// List Data Validation Rules in Excel: reads the chosen workbooks off the page's main thread (src/xlsx-validation.js),
// so a large workbook does not hold the page. A module worker started when the page is idle
// (src/tools/list-data-validation-rules-in-excel.js, through src/heavy.js workerJobs); its imports are fetched then, so
// it still works once the connection drops.
//
// One job reads the files of a choice in order: { files: [File], from, count, rowsLeft, charsLeft } (from: the number of
// the first one in the whole choice; rowsLeft, charsLeft: how many rules, and characters of them, the page still keeps).
// While it works it sends { id, progress }:
//   { what: 'file', index, count, name }              a file is started (index counts from 1 in the whole choice)
//   { what: 'part', index, part, parts, done, total }  the part of that file being read, and its bytes read of all
//   { what: 'rows', index, rows }                     rules found so far, in batches of at most 1,000
//   { what: 'read', index, read }                     the file's result without its rows (sent before), with the
//                                                     items of its lists, or { error: { code, … } } (refused)
// and at the end { id, done: count }. The rules reach the page as they are found, so Stop (which ends the worker) keeps
// what was found before it; the items of the lists come with 'read', after the whole file was read.
import { readValidations, ruleChars } from './xlsx-validation.js';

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
      read = await readValidations(f, {
        rowsLeft: left, charsLeft: leftChars,
        onProgress: (p) => tell({ ...p, index, count, name: f.name }),
        onRows: (rows) => { left -= rows.length; leftChars -= rows.reduce((a, r) => a + ruleChars(r), 0); tell({ what: 'rows', index, rows }); },
      });
    } catch (err) {
      read = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } };
    }
    if (read && !read.error) { leftChars -= read.itemChars; read = { ...read, rows: undefined }; }
    tell({ what: 'read', index, read });
  }
  self.postMessage({ id, done: files.length });
};
