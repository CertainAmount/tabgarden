// Export Excel Comments: reads one chosen workbook off the page's main thread (src/excel-comments-read.js), run by
// src/heavy.js workerJobs from src/tools/export-excel-comments.js (Stop ends the worker). Its imports are fetched when the
// page is idle, so it still works once the connection drops.
// { kind: 'read', file } -> { read } or { error: { code, detail } }; read.items comes before it in pieces of CHUNK, as
//   progress { what: 'items', items } (one message of 200,000 items takes the page's thread over a second to unpack;
//   pieces are unpacked one message at a time, and the page draws in between), and read.items is then [] with
//   read.sent = how many were sent
//   progress { what: 'parts', sheet, sheets, items } while the comment parts are read, { what: 'values', sheet, sheets,
//   row, last } while the cells' values are found
import { readComments } from './excel-comments-read.js';

const CHUNK = 5000;

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  try {
    if (!job || job.kind !== 'read') { self.postMessage({ id, error: { code: 'job' } }); return; }
    const read = await readComments(job.file, { onProgress: (progress) => self.postMessage({ id, progress }) });
    if (read.error) { self.postMessage({ id, error: { code: read.error, detail: read.detail || '' } }); return; }
    const { items, ...rest } = read;
    for (let i = 0; i < items.length; i += CHUNK) self.postMessage({ id, progress: { what: 'items', items: items.slice(i, i + CHUNK) } });
    self.postMessage({ id, read: { ...rest, items: [], sent: items.length } });
  } catch (err) {
    self.postMessage({ id, error: { code: err instanceof RangeError ? 'memory' : 'failed', detail: String(err && err.message || err).slice(0, 300) } });
  }
};
