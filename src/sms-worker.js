// SMS Backup XML to Excel: the work off the page's main thread, so a large backup does not hold the page. A
// module worker started when the page is idle (src/tools/sms-backup-xml-to-excel.js, through src/heavy.js workerJobs);
// its imports are fetched then, so it still works once the connection drops. The page runs two of them: one reads the
// chosen files, one writes the copy (Stop on one ends that one only).
//
// A file is read in pieces of PIECE bytes (File.slice), each given to src/sms-read.js as it comes; an .xml.zip (not
// protected by a password) is unpacked piece by piece the same way (its first entry, as the app writes it). Nothing of
// a file is kept but what each record needs.
//
// { kind: 'read', files: [File], from, count }: each file in order. While it works it sends { id, progress }:
//   { what: 'file', index, count, name }                     a file is started (index counts from 1 in the whole choice)
//   { what: 'bytes', index, count, name, done, total, records } how far it is in that file (bytes of the file)
//   { what: 'read', index, read }                            the file read, or { error: { code, limit } }
// read: { root, counts, encoding, n, date (Float64Array), conv (Int32Array), flags (Uint8Array), chars (Int32Array),
//         entries: [conversation], preview: { messages: [record], calls: [record] } }: per record, in file order, its
//         date in ms (NaN when not a date), its conversation (an index into entries), flags (bits 0-1 kind: 0 SMS, 1 MMS,
//         2 call; bits 2-3: 1 received, 2 sent; bit 4: a sent time) and the characters its row may hold.
// { kind: 'save', … }: see saveCopy() in src/sms-sheet.js (both jobs are written there, so the Node tests run them too); it sends { what: 'save', bytes, allBytes, rows, total } (the files read again
// and the rows written) and answers { blob, formulas, rows }.
import { SmsError } from './sms-read.js';
import { readFile, saveCopy } from './sms-sheet.js';
import * as fflate from '../vendor/fflate.mjs';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress, transfer = []) => self.postMessage({ id, progress }, transfer);
  if (job && job.kind === 'save') {
    try { self.postMessage({ id, ...(await saveCopy(job, tell, fflate)) }); } catch (err) {
      const code = err instanceof SmsError ? err.code : err instanceof RangeError ? 'memory' : err && (err.name === 'NotReadableError' || err.name === 'NotFoundError') ? 'unreadable' : null;
      if (!code) throw err;
      self.postMessage({ id, error: { code } });
    }
    return;
  }
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    const read = await readFile(f, (p) => tell({ ...p, index, count, name: f.name }), fflate);
    tell({ what: 'read', index, read }, read.error ? [] : [read.date.buffer, read.sent.buffer, read.conv.buffer, read.flags.buffer, read.chars.buffer]);
  }
  self.postMessage({ id, done: files.length });
};
