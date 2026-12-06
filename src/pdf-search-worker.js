// Search Text in Multiple PDFs: the reading and the search off the page's main thread, so hundreds of files, or one of
// thousands of pages, do not hold the page. A module worker (src/tools/search-multiple-pdfs.js, through src/heavy.js
// workerJobs) that runs PDF.js in itself: the page gives the addresses of this site's PDF.js and its worker code, both
// are imported here, and PDF.js's worker code runs on this thread (PDF.js's "fake worker", globalThis.pdfjsWorker).
// So Stop ends all of it at once (the page ends this worker), also in the middle of a page.
//
// Jobs (each answered with { id, … } at the end; progress as { id, progress } in between):
//   { kind: 'scan', lib, files: [File], from, count }
//       for each file { what: 'file', index, count, name }, then { what: 'scanned', index, scan }: { pages, copy } or
//       { error: { code, … } } (src/pdf-search-read.js scanFile)
//   { kind: 'search', lib, files: [{ file, index, name }], words, opts, rowsLeft, shownPerFile, done, total, count }
//       for each file { what: 'file', index, count, name, pages }, for each page { what: 'page', index, page, pages,
//       done, total, counts, across, noText, failed, over (its text over the letter limit: not read), cut, shown: [hit],
//       rows, csv: Uint8Array (the rows of matches.csv
//       for this page, transferred), formulas, capped (more finds than one page lists: src/pdf-search.js LIMITS.pageRows) }, at the end of a file { what: 'searched', index, result }
//       rowsLeft, bytesLeft: rows and bytes matches.csv may still take (the finds past them are counted only);
//       shownPerFile: finds of a file sent with their text for the screen; done/total: pages searched before this job /
//       pages of all files. A file that does not allow copying its text gets rows with its page and word only.
import { prepareTerms, compile, LIMITS } from './pdf-search.js';
import { searchFile, scanFile, decryptForCount } from './pdf-search-read.js';
import { csvFormula } from './safe-out.js';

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
const cell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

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
  // search
  const t = prepareTerms(job.words, job.opts);
  const m = compile(t.terms);
  const typed = t.terms.map((x) => x.typed);
  let rowsLeft = job.rowsLeft, bytesLeft = job.bytesLeft, done = job.done;
  for (const { file, index, name } of job.files) {
    let shownLeft = job.shownPerFile;
    cmapsMissing = false;
    tell({ what: 'file', index, count: job.count, name, done, total: job.total });
    const result = await searchFile(pdfjs, file, m, job.opts, { options, decrypt: decryptWith(job.lib), keep: () => (bytesLeft > 0 ? Math.min(rowsLeft, LIMITS.pageRows) : 0), onPage: async (p) => {
      done++;
      let hits = p.hits || [];
      // no copying: a row for each find with its page and word, no text (as many as rows are left)
      // (no more than LIMITS.pageRows of one page, as for the other files)
      if (p.copy === false && p.counts) {
        hits = [];
        const most = Math.min(rowsLeft, LIMITS.pageRows);
        for (let t = 0; t < p.counts.length && hits.length < most; t++) for (let k = 0; k < p.counts[t] && hits.length < most; k++) hits.push({ term: t, before: '', match: '', after: '' });
      }
      let csv = null, formulas = 0, rows = 0;
      if (hits.length && rowsLeft > 0 && bytesLeft > 0) {
        const parts = [];
        let bytes = 0;
        for (const h of hits) {
          const row = [name, String(p.page), typed[h.term], h.before, h.match, h.after];
          const line = enc.encode(row.map(cell).join(',') + '\r\n');
          if (bytes + line.length > bytesLeft || rows >= rowsLeft) { bytesLeft = 0; break; }
          for (const v of row) if (v && csvFormula(v)) formulas++;
          parts.push(line); bytes += line.length; rows++;
        }
        if (rows) { csv = new Uint8Array(bytes); let at = 0; for (const x of parts) { csv.set(x, at); at += x.length; } }
        rowsLeft -= rows; if (bytesLeft) bytesLeft -= bytes;
      }
      const shown = (p.copy === false ? [] : hits).slice(0, Math.max(0, shownLeft)).map((h) => ({ term: h.term, before: h.before, match: h.match, after: h.after, more: h.more, across: h.across, page: p.page }));
      shownLeft -= shown.length;
      // (a page with more finds than LIMITS.pageRows: the rest of it is counted, not listed)
      const capped = !!p.counts && hits.length >= LIMITS.pageRows && p.counts.reduce((x, y) => x + y, 0) > hits.length;
      tell({ what: 'page', index, page: p.page, pages: p.pages, done, total: job.total, counts: p.counts, across: p.across, noText: !!p.noText, failed: !!p.failed, over: !!p.over, loop: !!p.loop, cut: !!p.cut, shown, rows, csv, formulas, capped }, csv ? [csv.buffer] : []);
    } });
    if (cmapsMissing && !result.error) result.cmaps = true;
    tell({ what: 'searched', index, result });
  }
  self.postMessage({ id, done: job.files.length });
};
