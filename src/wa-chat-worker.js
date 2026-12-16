// WhatsApp Chat to Excel: the work off the page's main thread, so a large chat does not hold the page. A module worker
// started when the page is idle (src/tools/whatsapp-chat-to-excel.js, through src/heavy.js workerJobs); its imports are
// fetched then, so it still works once the connection drops. The page runs two of them: one reads the chosen file, one
// writes the copy (Stop on one ends that one only).
//
// { kind: 'read', file }: src/wa-chat-sheet.js readFile; while it works it sends { id, progress: { what: 'bytes', done,
// total, messages } } and answers { read } (its typed arrays given over, not copied).
// { kind: 'save', … }: src/wa-chat-sheet.js saveCopy; it sends { what: 'save', done, total, rows } and answers
// { blob, rows, formulas, invalid } or { error: { code } }.
import { ChatError } from './wa-chat-read.js';
import { readFile, saveCopy } from './wa-chat-sheet.js';
import * as fflate from '../vendor/fflate.mjs';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  if (job && job.kind === 'save') {
    try { self.postMessage({ id, ...(await saveCopy(job, tell, fflate)) }); } catch (err) {
      const code = err instanceof ChatError ? err.code : err instanceof RangeError ? 'memory' : err && (err.name === 'NotReadableError' || err.name === 'NotFoundError') ? 'unreadable' : null;
      if (!code) throw err;
      self.postMessage({ id, error: { code } });
    }
    return;
  }
  const read = await readFile(job.file, tell, fflate);
  const give = read.error ? [] : ['f1', 'f2', 'f3', 'secs', 'sender', 'flags', 'line', 'chars'].map((k) => read[k].buffer);
  self.postMessage({ id, read }, give);
};
