// Split Long PDF Page, Cut by height, off the page's thread: a module worker run through src/heavy.js workerJobs from
// src/tools/split-long-pdf-page.js. Stop ends the worker (whatever it is in stops at once); the next job starts a new
// one, which reads the file again.
//
// Jobs (file: the chosen file, key: a number that changes with it):
//   { what: 'facts', file, key, index }        what a cut has to look out for on a page -> { facts: { texts, annots } }
//   { what: 'split', file, key, plan }         plan: src/long-page.js plan() -> { split: { done, labels, tags, pages, bytes } }
// Progress while a split runs, one every 100 ms and at each eighth of a page: { index, done, total } (the parts of a page's
// instructions, then its new pages), and { writing: pages } once when the new file is written.
// Refusals: { error: { code } } with 'unreadable' (the browser did not hand over the file), 'steps' and its limit
// (src/long-page.js LongPageError), 'failed' and what was thrown.
import * as PL from '../vendor/pdf-lib.esm.min.js';
import { pageFacts, apply, LongPageError } from './long-page.js';

let held = null; // { key, doc }: the file as read, for the next question about it; a split changes it, so it is let go then
class Unreadable extends Error {}
async function docOf({ file, key }) {
  if (!held || held.key !== key) {
    held = null;
    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { throw new Unreadable(); }
    held = { key, doc: await PL.PDFDocument.load(bytes, { updateMetadata: false }) };
  }
  return held.doc;
}

async function answer(id, job) {
  let last = 0;
  const tell = (progress, now = false) => { const t = Date.now(); if (now || t - last >= 100) { last = t; self.postMessage({ id, progress }); } };
  const eighth = (n, total) => Math.floor((n * 8) / total);
  try {
    const doc = await docOf(job);
    if (job.what === 'facts') { self.postMessage({ id, facts: pageFacts(PL, doc, job.index) }); return; }
    held = null;
    const done = apply(PL, doc, job.plan, (index, n, total) => tell({ index, done: n, total }, n === 1 || eighth(n, total) > eighth(n - 1, total)));
    tell({ writing: doc.getPageCount() }, true);
    const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: 200 });
    self.postMessage({ id, split: { done: [...done], labels: done.labels, tags: doc.catalog.has(PL.PDFName.of('StructTreeRoot')), pages: doc.getPageCount(), bytes } }, [bytes.buffer]);
  } catch (e) {
    held = null;
    if (e instanceof Unreadable) self.postMessage({ id, error: { code: 'unreadable' } });
    else if (e instanceof LongPageError) self.postMessage({ id, error: { code: e.code, ...e.info } });
    else self.postMessage({ id, error: { code: 'failed', detail: String((e && e.message) || e).slice(0, 300) } });
  }
}
// one job at a time, in the order asked
let last = Promise.resolve();
self.onmessage = (e) => { const { id, job } = e.data || {}; last = last.then(() => answer(id, job)); };
