// PDF to Text: the reading off the page's main thread, so a file of thousands of pages, or hundreds of files, do not
// hold the page. A module worker (src/tools/pdf-to-text.js, through src/heavy.js workerJobs) that runs PDF.js in itself:
// the page gives the addresses of this site's PDF.js and its worker code, both are imported here, and PDF.js's worker
// code runs on this thread (PDF.js's "fake worker", globalThis.pdfjsWorker), as in Search Text in Multiple PDFs
// (src/pdf-search-worker.js). So Stop ends all of it at once (the page ends this worker), also in the middle of a page.
//
// Jobs (each answered with { id, … } at the end; progress as { id, progress } in between):
//   { kind: 'scan', lib, files: [File], from, count }
//       for each file { what: 'file', index, count, name }, then { what: 'scanned', index, scan }: { pages, copy } or
//       { error: { code, … } } (src/pdf-search-read.js scanFile)
//   { kind: 'text', lib, files: [{ file, index, name }], ranges, sep, join, done, total, count, outLeft }
//       for each file { what: 'file', index, count, name }, for each page { what: 'page', index, page, k, of, pages,
//       done, total, bytes: Uint8Array (the page's part of the text file, UTF-8, transferred), chars, noText, replaced,
//       failed, over, loop, cut }, at the end of a file { what: 'read', index, result } (src/pdf-text.js textFile)
//       outLeft: bytes of text the page may still take; a page that would pass it is not sent: { what: 'out', index,
//       page, limit } and the job ends with { out: true } (the files after it are not read)
import { textFile } from './pdf-text.js';
import { scanFile, decryptForCount } from './pdf-search-read.js';
import { tally } from './heavy.js';

let lib = null;
async function load(urls) {
  lib ||= Promise.all([import(urls.pdf), import(urls.worker)]).then(([pdfjs, w]) => { globalThis.pdfjsWorker = w; return pdfjs; }).catch((e) => { lib = null; throw e; });
  return lib;
}
// started at once from the addresses in this worker's own address (?pdf=…&worker=…, given by the page), so PDF.js is
// fetched when the page warms the worker up, not when the first file is chosen
{
  const q = new URL(self.location.href).searchParams;
  if (q.get('pdf') && q.get('worker')) load({ pdf: q.get('pdf'), worker: q.get('worker') }).catch(() => { /* said by the first job */ });
}
// character maps from this site (Korean, Chinese and Japanese fonts that need them); a failed fetch is told to the page
let cmapsMissing = false;
class CMaps {
  constructor({ baseUrl, isCompressed = true }) { this.baseUrl = baseUrl; this.isCompressed = isCompressed; }
  async fetch({ name }) {
    try {
      const r = await fetch(this.baseUrl + name + (this.isCompressed ? '.bcmap' : ''));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return { cMapData: new Uint8Array(await r.arrayBuffer()), isCompressed: this.isCompressed };
    } catch (e) { cmapsMissing = true; throw e; }
  }
}
class NoFontData { async fetch() { throw new Error('standard font files are not needed to read text'); } }
// an encrypted file that opens without a password: decrypted in memory only to count its text (the library of Unlock
// PDF, fetched from this site the first time one comes; not fetched: the file is counted as one that cannot be)
let PLoad = null;
const decryptWith = (urls) => async (bytes) => {
  let PL;
  try { PLoad ||= import(urls.cantoo); PL = await PLoad; } catch { PLoad = null; return { unloaded: true }; }
  return decryptForCount(PL, bytes);
};
const optionsOf = (urls) => ({ cMapUrl: urls.cmaps, cMapPacked: true, useWorkerFetch: false, CMapReaderFactory: CMaps, StandardFontDataFactory: NoFontData, useSystemFonts: false });
const enc = new TextEncoder();

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress, transfer = []) => self.postMessage({ id, progress }, transfer);
  let pdfjs;
  try { pdfjs = await load(job.lib); } catch { self.postMessage({ id, error: { code: 'engine' } }); return; }
  const options = optionsOf(job.lib);
  if (job.kind === 'scan') {
    const files = job.files || [];
    for (let k = 0; k < files.length; k++) {
      const f = files[k], index = job.from + k + 1;
      tell({ what: 'file', index, count: job.count, name: f.name });
      const scan = await scanFile(pdfjs, f, options);
      tell({ what: 'scanned', index, scan });
    }
    self.postMessage({ id, done: files.length });
    return;
  }
  // text: the bytes of all files counted before each page is sent (src/heavy.js tally: over the limit, that page is not
  // sent and the reading ends)
  const out = tally({ out: { limit: Math.max(0, job.outLeft), code: 'out' } });
  let done = job.done;
  for (const { file, index, name } of job.files) {
    cmapsMissing = false;
    tell({ what: 'file', index, count: job.count, name });
    let result;
    try {
      result = await textFile(pdfjs, file, { ranges: job.ranges, sep: job.sep, join: job.join, options, decrypt: decryptWith(job.lib), onPage: async (p) => {
        const bytes = enc.encode(p.text);
        out.add('out', bytes.length, { page: p.page });
        done++;
        tell({ what: 'page', index, page: p.page, k: p.k, of: p.of, pages: p.pages, done, total: job.total, bytes, chars: p.chars, noText: p.noText, replaced: p.replaced, failed: p.failed, over: p.over, loop: p.loop, cut: p.cut }, [bytes.buffer]);
      } });
    } catch (err) {
      if (err && err.name === 'LimitError') { tell({ what: 'out', index, page: err.info.page, limit: job.outLeft }); self.postMessage({ id, out: true }); return; }
      throw err;
    }
    if (cmapsMissing && !result.error) result.cmaps = true;
    tell({ what: 'read', index, result });
  }
  self.postMessage({ id, done: job.files.length });
};
