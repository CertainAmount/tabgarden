// Merge & Split ICS: reads the chosen calendar files and writes the new ones off the page's main thread
// (src/ics-merge.js), so a file of hundreds of thousands of events does not freeze the page. A module worker, started
// when the page is idle (src/tools/merge-split-ics.js); its imports, the ZIP library included, are fetched then, so it
// still works once the connection drops. The files read stay here between jobs; only counts go to the page.
//
// Jobs ({ id, job }):
//   open { files: [File] }  -> { read: [{ name, error?: { code, file, limit } }] }
//   plan { settings }       -> { view }
//   save { settings }       -> { view, outputs: [{ name, blob, size, items, events }] }
// While a job runs it sends { id, progress: { phase: 'read' | 'compare' | 'write', done, total, file, index, count } }
// (bytes read of a file, items compared, files written), so the page can show how far it is; the page stops the job
// by ending the worker (src/heavy.js workerJobs).
import { readIcs, plan, write, viewOf, MergeError, MAX_BYTES, MAX_TOTAL } from './ics-merge.js';
import { tally } from './heavy.js';
import * as fflate from '../vendor/fflate.mjs';

let files = [];
const err = (code, extra = {}) => ({ error: { code, ...extra } });

async function open({ files: chosen }, tell) {
  files = [];
  const read = [];
  const total = tally({ input: { limit: MAX_TOTAL, code: 'total' } }); // all files together, a ZIP's calendar files unpacked
  for (const [index, f] of chosen.entries()) {
    if (f.size > MAX_BYTES) { read.push({ name: f.name, error: { code: 'big', file: f.name, limit: MAX_BYTES } }); continue; }
    if (!total.fits('input', f.size)) { read.push({ name: f.name, error: { code: 'total', file: f.name, limit: MAX_TOTAL } }); continue; }
    tell({ phase: 'read', done: 0, total: f.size, file: f.name, index: index + 1, count: chosen.length });
    let bytes;
    try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { read.push({ name: f.name, error: { code: 'read', file: f.name } }); continue; }
    try { const one = readIcs(bytes, f.name, { fflate, budget: total.left('input'), onProgress: (done, all) => tell({ phase: 'read', done, total: all, file: f.name, index: index + 1, count: chosen.length }) }); total.add('input', one.took); files.push(one); read.push({ name: f.name }); } catch (e) { // (a ZIP counts its calendar files unpacked: one.took)
      if (e instanceof MergeError) read.push({ name: f.name, error: { code: e.code, file: f.name, limit: e.info.limit || 0, bytes: e.info.bytes || 0, reasons: e.info.reasons || [] } });
      else if (e instanceof RangeError) read.push({ name: f.name, error: { code: 'memory', file: f.name } });
      else throw e;
    }
  }
  return { read };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const compare = (done, total) => tell({ phase: 'compare', done, total });
  let res;
  try {
    if (job.type === 'open') res = await open(job, tell);
    else if (!files.length) res = err('no-file');
    else if (job.type === 'plan') res = { view: viewOf(plan(files, job.settings, { onProgress: compare })) };
    else if (job.type === 'save') {
      const p = plan(files, job.settings, { onProgress: compare });
      const outputs = write(p, { onPart: (done, total) => tell({ phase: 'write', done, total }) }).map((o) => ({ name: o.name, blob: new Blob(o.chunks, { type: 'text/calendar' }), size: o.size, items: o.items, events: o.events }));
      res = { view: viewOf(p), outputs };
    } else res = err('job');
  } catch (x) {
    if (x instanceof MergeError) res = err(x.code, x.info);
    else res = err(x instanceof RangeError ? 'memory' : 'internal', { detail: String(x && x.message).slice(0, 300) });
  }
  self.postMessage({ id, ...res });
};
