// Convert Excel 1904 Date System to 1900: the reading and the writing of a workbook off the page's main thread, so a
// large workbook does not hold the page. A module worker started by src/tools/convert-excel-1904-date-system-to-1900.js
// through src/heavy.js workerJobs.
//
// One job on one file: { file, mode } with mode 'scan' (read only), 'shift' or 'flag' (src/xlsx-date-system.js
// dateSystem). Sends { id, progress }:
//   { what: 'scan' | 'write', sheet, sheets, done, total }   the sheet being read and the bytes read of all sheets
//   { what: 'charts', part, parts } and { what: 'package' }   the charts read, the copy put together
//   { what: 'done', result }                                 the result (with the copy as a Blob), or { error }
// and at the end { id, done: 1 }.
import { dateSystem } from './xlsx-date-system.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  let result;
  try {
    result = await dateSystem(job.file, { mode: job.mode, onProgress: (p) => tell(p) });
  } catch (err) {
    result = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : err instanceof RangeError ? 'memory' : 'damaged', detail: String(err && err.message || err) } };
  }
  tell({ what: 'done', result });
  self.postMessage({ id, done: 1 });
};
