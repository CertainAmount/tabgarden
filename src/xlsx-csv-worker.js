// XLSX to CSV: the reading and writing off the page's main thread, so a large workbook does not hold the page. A module
// worker started when the page is idle (src/tools/xlsx-to-csv.js, through src/heavy.js workerJobs); its imports, the
// .xls part of the reader included, are fetched then, so it still works once the connection drops. The page runs two:
// one reads the chosen files, one writes the CSVs (Stop on one ends that one only).
//
// { kind: 'scan', files: [File], from, count }: each file in order (src/xlsx-csv.js scanBook). While it works it sends
// { id, progress }:
//   { what: 'file', index, count, name }                          a file is started (index counts from 1)
//   { what: 'rows', index, count, name, sheet, sheets, sheetName, row, last }   the row reached in that sheet (last: the
//                                                                  sheet's stated last row, 0 when the file states none)
//   { what: 'read', index, scan }                                  the file read: scanBook's answer, or { error, detail }
// { kind: 'save', file, sheets: [{ index, scan }], mode, delim, bom, hidden, fill, limit }: the CSVs of those sheets of
// one file (src/xlsx-csv.js writeSheet); progress { what: 'save', sheet, sheets, row, last }; the answer { csv: [{ blob,
// rows, cols, bytes, mergedLeft, filled, kept, filledFormulaText }] } or { error: { code, limit } }.
import { scanBook, writeSheet, WriteError } from './xlsx-csv.js';
// the .xls reader is loaded by the engine on first use: fetched now, with the worker
import './sheet-read/cfb.js';
import './sheet-read/xls.js';

const codeOf = (err) => (err instanceof WriteError ? err.code : err instanceof RangeError ? 'memory' : err && (err.name === 'NotReadableError' || err.name === 'NotFoundError') ? 'unreadable' : null);

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  if (job && job.kind === 'save') {
    const out = [];
    try {
      let left = job.limit;
      for (const [k, s] of job.sheets.entries()) {
        tell({ what: 'save', sheet: k + 1, sheets: job.sheets.length, row: 0, last: s.scan.lastRow || 0 });
        const r = await writeSheet(job.file, s.index, { mode: job.mode, delim: job.delim, bom: job.bom, hidden: job.hidden, fill: job.fill || 'top', scan: s.scan, limit: left },
          { onProgress: (p) => tell({ what: 'save', sheet: k + 1, sheets: job.sheets.length, ...p }) });
        left -= r.bytes;
        out.push(r);
      }
      self.postMessage({ id, csv: out });
    } catch (err) {
      const code = codeOf(err);
      if (!code) throw err;
      self.postMessage({ id, error: { code, limit: err.info && err.info.limit, read: err.info && err.info.error } });
    }
    return;
  }
  const files = (job && job.files) || [], from = (job && job.from) || 0, count = (job && job.count) || files.length;
  for (let k = 0; k < files.length; k++) {
    const f = files[k], index = from + k + 1;
    tell({ what: 'file', index, count, name: f.name });
    let scan;
    try {
      // (each sheet's merged ranges go to the page with the rest and come back with a save job)
      scan = await scanBook(f, { onProgress: (p) => tell({ what: 'rows', index, count, name: f.name, sheetName: p.name, sheet: p.sheet, sheets: p.sheets, row: p.row, last: p.last }) });
    } catch (err) {
      const code = codeOf(err);
      if (!code) throw err;
      scan = { error: code };
    }
    tell({ what: 'read', index, scan });
  }
  self.postMessage({ id, done: files.length });
};
