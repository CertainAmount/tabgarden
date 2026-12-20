// Remove Hyperlinks from Excel: the writing of the copy off the page's main thread, so a large workbook does not hold
// the page. A module worker started by src/tools/remove-hyperlinks-from-excel.js through src/heavy.js workerJobs (the
// list shown before is read by src/xlsx-hyperlinks-worker.js, the worker of Extract Hyperlinks from Excel).
//
// A job { file, preview: true } gives the counts shown before the copy (src/xlsx-hyperstrip.js previewLinks) as its
// result. One job on one file: { file, cells, formulas, shapes, look } (src/xlsx-hyperstrip.js removeHyperlinks). Sends
// { id, progress }:
//   { what: 'check' | 'write', sheet, sheets, done, total }   the sheet being read (twice: to decide, then to write) and
//                                                            the bytes read of all sheets, both readings counted
//   { what: 'shapes', part, parts }                          the drawings and charts looked through
//   { what: 'package' } and { what: 'verify', … }            the copy put together, then read again
//   { what: 'done', result }                                 the result (with the copy as a Blob), or { error }
// and at the end { id, done: 1 }.
import { removeHyperlinks, previewLinks } from './xlsx-hyperstrip.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  let result;
  try {
    result = job.preview ? await previewLinks(job.file) : await removeHyperlinks(job.file, { cells: job.cells, formulas: job.formulas, shapes: job.shapes, look: job.look, onProgress: (p) => tell(p) });
  } catch (err) {
    result = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : err instanceof RangeError ? 'memory' : 'damaged', detail: String(err && err.message || err) } };
  }
  tell({ what: 'done', result });
  self.postMessage({ id, done: 1 });
};
