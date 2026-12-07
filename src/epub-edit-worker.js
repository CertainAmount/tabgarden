// Edit EPUB Metadata: reads the chosen book and saves the edited one off the page's main thread (src/epub-edit.js, with
// the reader of Merge EPUB, src/epub-read.js), so a large book does not hold the page. A module worker started when the
// page is idle (src/tools/edit-epub-metadata.js, through src/heavy.js workerJobs); its imports are fetched then, so it
// still works once the connection drops.
//
// Jobs:
//   { type: 'read', file }  reads the book: its details, its cover picture and every file once (CRC-32 checked). Sends
//       { id, progress } with { what: 'scan', file, files, name } for each file and { …, got, size } while a large one
//       unpacks; then { id, read } (what readForEdit gives, or { error })
//   { type: 'save', file, changes, picture }  writes the edited book (picture: the new cover's File, or null). Sends
//       { id, progress } with { what: 'write', file, files, name } for each file written and { what: 'check', file,
//       files, name[, got, size] } while it is read back; then { id, blob, summary, rows, check, kept } or { id, error }
// Stop ends this worker (src/heavy.js): a save stopped part way gives nothing.
import { readForEdit, editBook, EditError } from './epub-edit.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  if (!job) return;
  if (job.type === 'read') {
    let read;
    try { read = await readForEdit(job.file, { onProgress: tell }); } catch (err) {
      read = { error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } };
    }
    const transfer = read && read.picture ? [read.picture.bytes.buffer] : [];
    self.postMessage({ id, read }, transfer);
    return;
  }
  if (job.type === 'save') {
    try {
      const r = await editBook(job.file, job.changes, { picture: job.picture || null, onProgress: tell });
      self.postMessage({ id, blob: r.blob, summary: r.summary, rows: r.rows, check: r.check, kept: r.kept });
    } catch (err) {
      if (err instanceof EditError) self.postMessage({ id, error: { code: err.code, info: err.info } });
      else self.postMessage({ id, error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : 'failed', info: { detail: String(err && err.message || err) } } });
    }
  }
};
