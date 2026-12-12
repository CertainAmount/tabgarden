// PDF Signature Check: the reading, hashing and checking off the page's main thread (src/tools/pdf-signature-check.js
// runs it through src/heavy.js workerJobs; Stop ends the worker). Its imports are fetched when the page is idle, so it
// still works once the connection drops.
//
// { kind: 'check', file } -> { result } (src/pdf-sig.js checkPdf) or { error: { code, detail } }
//   progress { what: 'scan' | 'hash' | 'after' | 'object', done, total } (bytes)
import { checkPdf } from './pdf-sig.js';

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job && job.kind === 'check') {
      const result = await checkPdf(job.file, { onProgress: tell });
      self.postMessage(result.error ? { id, error: { code: result.error, detail: result.detail || '' } } : { id, result });
      return;
    }
    self.postMessage({ id, error: { code: 'job' } });
  } catch (err) {
    const name = err && err.name;
    self.postMessage({ id, error: { code: err instanceof RangeError ? 'memory' : name === 'NotReadableError' || name === 'NotFoundError' ? 'unreadable' : 'failed', detail: String(err && err.message || err).slice(0, 300) } });
  }
};
