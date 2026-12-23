// Split PDF off the page's thread: a module worker run through src/heavy.js workerJobs from src/tools/split-pdf.js. Stop ends
// the worker (whatever it is in stops at once); the next job starts a new one, which reads the file again.
//
// Jobs, one after another in the order they come: { what, key, file, … }. key: a number the page gives each chosen file; the
// file opened last is kept with it, so Start does not read again what was read when the file was chosen.
//   'open'                -> { pages, marks }   the number of pages; the bookmarks (src/pdf-split.js bookmarksOf)
//   'split', files        -> { left }           one new PDF for each list of pages (from 0) in files
//   'size', limit         -> { within, size, pages, saves, left, parts }   parts of at most limit bytes (src/pdf-size-split.js)
//   'drop'                -> {}                 the file kept is let go (no file is chosen any more)
// While it works it sends { id, progress }:
//   { what: 'read', done, total }                          bytes read so far (without an id: every waiting job hears it)
//   { what: 'make', k, n, pages }                          new file k (from 0) of n is being made, with so many pages
//   { what: 'file', k, bytes }                             it is made; its bytes are handed over (transferred)
//   { what: 'try', part, placed, pages, from, to, saves }  by size: a part of pages from-to is being saved to be measured
//   { what: 'part', part: { from, to, size, over, bytes } }  by size: a part is settled; its bytes are handed over
// and at the end { id, done } or { id, error: { code, … } } (SplitError codes; 'unreadable' when the browser did not hand
// over the file's bytes, 'failed' for anything else).
import * as PL from '../vendor/pdf-lib.esm.min.js';
import { openPdf, bookmarksOf, splitFiles, SplitError, MAX_BYTES } from './pdf-split.js';
import { splitBySize } from './pdf-size-split.js';

let kept = null; // { key, doc }
async function docOf({ key, file }) {
  if (kept && kept.key === key) return kept.doc;
  kept = null;
  const onRead = (done, total) => self.postMessage({ progress: { what: 'read', done, total } });
  onRead(0, file.size);
  if (file.size > MAX_BYTES) throw new SplitError('too-large', { limit: MAX_BYTES, size: file.size });
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { throw new SplitError(/allocation|memory/i.test(String(e && e.message)) ? 'memory' : 'unreadable'); }
  const doc = await openPdf(PL, bytes, { onRead });
  kept = { key, doc };
  return doc;
}
async function work(job, tell) {
  if (job.what === 'drop') { kept = null; return {}; }
  const doc = await docOf(job);
  if (job.what === 'open') return { pages: doc.pages, marks: bookmarksOf(PL, doc) };
  if (job.what === 'split') return { left: await splitFiles(PL, doc, job.files, { onStart: (k, n, pages) => tell({ what: 'make', k, n, pages }), onFile: (k, bytes) => tell({ what: 'file', k, bytes }, [bytes.buffer]) }) };
  return splitBySize(PL, doc, job.limit, { onProgress: (p) => tell({ what: 'try', ...p }), onPart: (x) => tell({ what: 'part', part: x }, [x.bytes.buffer]) });
}
let last = Promise.resolve();
self.onmessage = (e) => {
  const { id, job } = e.data || {};
  last = last.then(async () => {
    try { self.postMessage({ id, done: await work(job, (progress, transfer = []) => self.postMessage({ id, progress }, transfer)) }); }
    catch (err) { self.postMessage({ id, error: err instanceof SplitError ? { code: err.code, ...err.info } : { code: 'failed', detail: String((err && err.message) || err).slice(0, 300) } }); }
  });
};
