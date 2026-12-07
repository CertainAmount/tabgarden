// Merge EPUB: reads the chosen books and merges them off the page's main thread (src/epub-read.js,
// src/epub-merge.js), so a large book or a long list does not hold the page. A module worker started when the page is
// idle (src/tools/merge-epub.js, through src/heavy.js workerJobs); its imports are fetched then, so it still works once
// the connection drops.
//
// Jobs:
//   { type: 'read', files: [File], from, count }  reads each book for the list. Sends { id, progress } with
//       { what: 'file', index, count, name } when a book is started and { what: 'read', index, read } with what
//       src/epub-read.js readBook gives (or { error }); then { id, done: n }
//   { type: 'merge', books: [{ input: File, name }], choices, total }  merges them in that order. Sends { id, progress }
//       with { what: 'file', done, total, book, books, name } for each file copied (done counted over all books),
//       { what: 'bytes', done, total, book, books, name, got, size } while a large file unpacks (its bytes so far),
//       { what: 'write' } and { what: 'check' }; then { id, blob, summary, check, contents } or { id, error }
// Stop ends this worker (src/heavy.js): a merge stopped part way gives nothing.
import { readBook } from './epub-read.js';
import { mergeBooks, contentsOf, MergeError } from './epub-merge.js';

// rows of the merged contents read back for the table under the result (the page shows the first 200 of them)
const ROWS = 1000;

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  if (!job) return;
  if (job.type === 'read') {
    const files = job.files || [], from = job.from || 0, count = job.count || files.length;
    for (let k = 0; k < files.length; k++) {
      const f = files[k], index = from + k + 1;
      tell({ what: 'file', index, count, name: f.name });
      let read;
      try { read = await readBook(f); } catch (err) {
        read = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } };
      }
      const transfer = read && read.picture ? [read.picture.bytes.buffer] : [];
      self.postMessage({ id, progress: { what: 'read', index, read } }, transfer);
    }
    self.postMessage({ id, done: files.length });
    return;
  }
  if (job.type === 'merge') {
    let done = 0;
    const total = job.total || 0;
    try {
      const r = await mergeBooks(job.books, job.choices, {
        onProgress: (p) => {
          if (p.what === 'file') { done++; tell({ what: 'file', done, total, book: p.book, books: p.books, name: p.name }); }
          else if (p.what === 'bytes') tell({ what: 'bytes', done, total, book: p.book, books: p.books, name: p.name, got: p.got, size: p.size });
          else if (p.what !== 'book') tell(p);
        },
      });
      let contents = [];
      try { contents = await contentsOf(r.blob, { max: ROWS }); } catch { contents = null; }
      self.postMessage({ id, blob: r.blob, summary: r.summary, check: r.check, contents });
    } catch (err) {
      if (err instanceof MergeError) self.postMessage({ id, error: { code: err.code, info: err.info } });
      else self.postMessage({ id, error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'failed', info: { detail: String(err && err.message || err) } } });
    }
  }
};
