// Split PDF by file size, off the page's thread: a module worker run through src/heavy.js workerJobs from
// src/tools/split-pdf.js. Stop ends the worker (whatever save it is in stops at once); the next job starts a new one.
//
// Job: { file, limit } (limit in bytes). While it works it sends { id, progress }:
//   { what: 'read' }                                       the file is being read and opened
//   { what: 'try', part, placed, pages, from, to, saves }  a part of pages from-to is being saved to be measured
//   { what: 'part', part: { from, to, size, over, bytes } }  a part is settled; its bytes are handed over (transferred)
// and at the end { id, done: { within, size, pages, saves, cleared, parts } } (parts without their bytes), or
// { id, error: { code, … } } (src/pdf-size-split.js SizeSplitError codes; 'unreadable' when the file could not be read).
import * as PL from '../vendor/pdf-lib.esm.min.js';
import { splitBySize, SizeSplitError } from './pdf-size-split.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress, transfer) => self.postMessage({ id, progress }, transfer || []);
  try {
    tell({ what: 'read' });
    let bytes;
    try { bytes = new Uint8Array(await job.file.arrayBuffer()); } catch { self.postMessage({ id, error: { code: 'unreadable' } }); return; }
    const res = await splitBySize(PL, bytes, job.limit, {
      onProgress: (p) => tell({ what: 'try', ...p }),
      onPart: (x) => tell({ what: 'part', part: x }, [x.bytes.buffer]),
    });
    self.postMessage({ id, done: res });
  } catch (err) {
    if (err instanceof SizeSplitError) self.postMessage({ id, error: { code: err.code, ...err.info } });
    else self.postMessage({ id, error: { code: 'failed', detail: String((err && err.message) || err).slice(0, 300) } });
  }
};
