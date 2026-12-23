// Remove PDF Metadata, off the page's thread: a module worker run through src/heavy.js workerJobs from
// src/tools/remove-pdf-metadata.js. Stop ends the worker (whatever it is in stops at once); the next job starts a new one.
// The jobs and their answers: src/pdf-meta.js metaJob. While it works it sends { id, progress: { what, done, total } },
// then { id, read }, { id, copy } or { id, error: { code, … } }.
import * as PL from '../vendor/pdf-lib.esm.min.js';
import { metaJob } from './pdf-meta.js';

const random = (n) => crypto.getRandomValues(new Uint8Array(n));
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  self.postMessage({ id, ...(await metaJob(PL, job, { random, tell: (progress) => self.postMessage({ id, progress }) })) });
};
