// Rename Photos by Date Taken: reads the dates of each chosen file (src/rename-dates.js) off the page's main thread, so
// thousands of photos do not freeze the page. A module worker started when the page is idle
// (src/tools/rename-photos-by-date-taken.js); its import is fetched then, so it still works once the connection drops.
//
// Job ({ id, job }): { files: [File] } -> { rows: [{ size, lastModified, kind, exif, video, error }] } (in the same order)
//   error: { code, why, limit } when a file's dates could not be read (a RenameError's code; 'read' when the browser
//   could not read the file, 'memory', 'internal'); the file is still listed and keeps its name
// While it works it sends { id, progress: { done, total, file } } after each file; the page stops it by ending the worker.
import { readDates, RenameError } from './rename-dates.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const files = (job && job.files) || [];
  const rows = [];
  for (const [i, f] of files.entries()) {
    self.postMessage({ id, progress: { done: i, total: files.length, file: f.name } });
    const row = { size: f.size, lastModified: f.lastModified, kind: null, exif: null, video: null, error: null };
    try {
      Object.assign(row, await readDates(f));
    } catch (x) {
      if (x instanceof RenameError) row.error = { code: x.code, why: (x.info && x.info.why) || '', limit: (x.info && x.info.limit) || 0 };
      else if (x instanceof RangeError) row.error = { code: 'memory' };
      else if (x && (x.name === 'NotReadableError' || x.name === 'NotFoundError')) row.error = { code: 'read' };
      else row.error = { code: 'internal', why: String(x && x.message).slice(0, 200) };
    }
    rows.push(row);
  }
  self.postMessage({ id, progress: { done: files.length, total: files.length, file: '' } });
  self.postMessage({ id, rows });
};
