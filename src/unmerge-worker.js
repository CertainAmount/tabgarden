// Unmerge Cells and Fill: the reading and the rewriting off the page's main thread (src/tools/unmerge-cells-and-fill.js
// runs it through src/heavy.js workerJobs; Stop ends the worker). Its imports are fetched when the page is idle, so it
// still works once the connection drops.
//
// { kind: 'scan', file }  -> { scan } (src/unmerge-cells.js scanBook: the sheets and their merged ranges) or { error }
//   progress { what: 'scan', sheet, sheets }
// { kind: 'unmerge', file, mode, sheets, cols, out: 'xlsx' | 'csv' } (cols: parseCols's spans, or null for every range) -> { blob, sheets, before, after } for .xlsx, or
//   { csv: [{ blob, index, rows, cols }], sheets, before, after } for CSV, or { error: { code, detail } }
//   progress { what: 'sheet', sheet, sheets, row } while a sheet is rewritten, { what: 'write' } while the file is put
//   together, { what: 'csv', sheet, sheets, row, last } while a CSV is written
// before / after: the first rows around the first merged range of the first sheet that changed, read back from the
// original and from the new file with the sheet-read engine (so the preview is the file that is saved).
import { scanBook, unmergeBook, previewRows } from './unmerge-cells.js';
import { scanBook as csvScan, writeSheet } from './xlsx-csv.js';

const PREVIEW = { rowsN: 8, cols: 6, chars: 120 };
// the CSVs of one file together: at most this many bytes (XLSX to CSV's limit for one Start, measured there:
// research/xlsx-to-csv/measure.csv)
const CSV_LIMIT = 640 * 1048576;

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  try {
    if (job.kind === 'scan') {
      const scan = await scanBook(job.file, { onProgress: (p) => tell({ what: 'scan', ...p }) });
      self.postMessage(scan.error ? { id, error: { code: scan.error, detail: scan.detail || '' } } : { id, scan });
      return;
    }
    if (job.kind === 'unmerge') {
      const r = await unmergeBook(job.file, { mode: job.mode, sheets: job.sheets, cols: job.cols || null }, { onProgress: tell });
      if (r.error) { self.postMessage({ id, error: { code: r.error, detail: r.detail || '' } }); return; }
      const blob = new Blob(r.parts, { type: r.format === 'xlsm' ? 'application/vnd.ms-excel.sheet.macroEnabled.12' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      let before = null, after = null;
      const shown = r.sheets.find((s) => !s.skip && s.counts && s.counts.first);
      if (shown) {
        const at = { ...PREVIEW, r0: Math.max(0, shown.counts.first.r - 1), c0: Math.max(0, shown.counts.first.c - 1) };
        // the tables before and after: the rows up to them read again, counted (what: 'preview')
        before = { sheet: shown.name, r0: at.r0, c0: at.c0, rows: await previewRows(job.file, shown.index, at, { onProgress: (p) => tell({ what: 'preview', which: 'before', ...p }) }) };
        after = { sheet: shown.name, r0: at.r0, c0: at.c0, rows: await previewRows(blob, shown.index, at, { onProgress: (p) => tell({ what: 'preview', which: 'after', ...p }) }) };
      }
      if (job.out !== 'csv') { self.postMessage({ id, blob, sheets: r.sheets, before, after }); return; }
      // CSV: the new file read by XLSX to CSV's writer (comma, UTF-8 with a byte order mark, values as stored)
      const scan = await csvScan(blob);
      if (scan.error) { self.postMessage({ id, error: { code: 'csv', detail: scan.error } }); return; }
      const csv = [];
      let left = CSV_LIMIT;
      for (const [k, i] of job.sheets.entries()) {
        const sc = scan.sheets[i];
        if (!sc || sc.kind !== 'worksheet' || sc.error) continue;
        tell({ what: 'csv', sheet: k + 1, sheets: job.sheets.length, row: 0, last: sc.lastRow || 0 });
        const w = await writeSheet(blob, i, { scan: { name: sc.name, counts: sc.counts, merges: sc.merges, lastRow: sc.lastRow }, limit: left },
          { onProgress: (p) => tell({ what: 'csv', sheet: k + 1, sheets: job.sheets.length, ...p }) });
        left -= w.bytes;
        csv.push({ blob: w.blob, index: i, rows: w.rows, cols: w.cols });
      }
      self.postMessage({ id, csv, sheets: r.sheets, before, after });
      return;
    }
    self.postMessage({ id, error: { code: 'job' } });
  } catch (err) {
    self.postMessage({ id, error: { code: err instanceof RangeError ? 'memory' : err && err.code === 'out-of-order' ? 'csv-order' : err && err.code === 'too-big' ? 'csv-big' : 'failed', detail: String(err && err.message || err).slice(0, 300) } });
  }
};
