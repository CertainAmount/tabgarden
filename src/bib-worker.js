// BibTeX to CSV or Excel: the reading and the copies off the page's main thread, so a large .bib does not hold the page.
// A module worker started when the page is idle (src/tools/bibtex-to-csv.js, through src/heavy.js workerJobs); its
// imports are fetched then, so it still works once the connection drops.
//
// { kind: 'read', files: [File], token }: reads the files in order as one (src/bib-sheet.js readAll); while it works it
// sends { id, progress: { what: 'read', index, count, name, done, total, entries } } (bytes) and answers { view } (the
// columns, the first rows, the first problems, the counts) or { error: { code, limit, file } }. What it read is kept
// here under the token, for the copies.
// { kind: 'save', files, token, out, perAuthor }: the copy (src/bib-sheet.js saveCopy) of what was read under that
// token, read again first when this worker did not read it (Stop ends the worker, and with it what it kept); it sends
// { what: 'save', done, total } (entries) and answers { blob, rows, formulas, counts } or { error: { code, limit, rows } }
// (rows: those a sheet would need, for 'rows').
import { BibError } from './bib-read.js';
import { readAll, viewOf, saveCopy, sizeRefusal } from './bib-sheet.js';
import { Book, Csv } from './wa-chat-sheet.js';
import * as fflate from '../vendor/fflate.mjs';

let kept = null; // { token, res }

async function bytesOf(files) {
  const out = [];
  for (const f of files) out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  return out;
}
const codeOf = (err) => (err instanceof BibError ? err.code : err instanceof RangeError ? 'memory' : err && (err.name === 'NotReadableError' || err.name === 'NotFoundError') ? 'unreadable' : null);

async function read(job, tell) {
  kept = null;
  // files over the bytes the reader takes are refused before they are read
  const big = sizeRefusal(job.files);
  if (big) return big;
  const out = readAll(await bytesOf(job.files), tell);
  if (out.error) return { error: out.error };
  kept = { token: job.token, res: out.res };
  return { view: viewOf(out.res) };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job.kind === 'read') { self.postMessage({ id, ...(await read(job, tell)) }); return; }
    if (!kept || kept.token !== job.token) {
      const r = await read(job, tell);
      if (r.error) { self.postMessage({ id, error: r.error }); return; }
    }
    self.postMessage({ id, ...saveCopy(kept.res, { out: job.out, perAuthor: job.perAuthor, writers: { Book, Csv }, fflate, tell }) });
  } catch (err) {
    const code = codeOf(err);
    if (!code) throw err;
    if (code === 'memory') kept = null;
    self.postMessage({ id, error: { code, limit: err.info && err.info.limit, rows: err.info && err.info.rows } });
  }
};
