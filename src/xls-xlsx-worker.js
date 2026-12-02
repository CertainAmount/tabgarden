// XLS to XLSX: reads one .xls workbook and writes its .xlsx off the page's main thread, so a big workbook does not
// freeze the page (src/tools/xls-to-xlsx.js starts it; the page stops a job by ending the worker). Its imports, the ZIP
// library included, are fetched when the worker starts, so it still works once the connection drops.
//
// Jobs ({ id, job }):
//   read { file }                -> { digest } | { error, detail }   the workbook is kept here for the write job
//   write { notes, notesSheet }  -> { blob, carried, preview }      the preview: the first rows of each sheet read back
//                                                                   from the copy with this engine's .xlsx reader
// While a job runs it sends { id, progress }: { phase: 'read', sheet, sheets, cells } (cells read so far) or
// { phase: 'write', sheet, sheets, done, total } (cells written of all).
import { readBook } from './sheet-read/xls-book.js';
import { open, rows } from './sheet-read/index.js';
import { xlsxOf, prepare } from './xls-xlsx-write.js';
import * as fflate from '../vendor/fflate.mjs';

let book = null;
// a cell's text is cut to 200 characters for the preview (not in the copy): 240 cells of 32,767 characters drawn
// whole held the page for 10 seconds (2026-12-03 judge)
const PREVIEW_ROWS = 20, PREVIEW_COLS = 12, PREVIEW_SHEETS = 50, PREVIEW_CHARS = 200;

// what the page's sentences read of the workbook (the cells themselves stay here)
function digestOf(b) {
  let cells = 0;
  for (const s of b.sheets) for (const r of s.rows.values()) for (const x of r.cells) if (x && x.t !== 'z') cells++;
  return {
    counts: b.counts, date1904: b.date1904, protect: b.protect, cells,
    sheets: b.sheets.map((s) => ({ name: s.name, state: s.state, values: { size: s.values.size }, protect: s.protect ? { sheet: !!s.protect.sheet } : null })),
  };
}

async function previewOf(blob) {
  const doc = await open(blob);
  if (doc.error) return [];
  const out = [];
  for (const [i, sh] of doc.sheets.entries()) {
    if (out.length >= PREVIEW_SHEETS) break;
    if (sh.kind !== 'worksheet' || /^Conversion notes/.test(sh.name)) continue;
    const list = [];
    for await (const r of rows(doc, i)) {
      list.push({ row: r.row, cells: r.cells.slice(0, PREVIEW_COLS).map((x) => { if (!x) return null; const w = x.w ?? String(x.v); return w.length > PREVIEW_CHARS ? { w: w.slice(0, PREVIEW_CHARS), cut: 1, f: x.f ? 1 : 0 } : { w, f: x.f ? 1 : 0 }; }) });
      if (list.length >= PREVIEW_ROWS) break;
    }
    out.push({ sheet: sh.name, dims: sh.dims, rows: list });
  }
  return out;
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  let res;
  try {
    if (job.type === 'read') {
      book = null;
      const b = await readBook(job.file, { onProgress: tell });
      if (b.error) res = { error: b.error, detail: b.detail };
      else { prepare(b); book = b; res = { digest: digestOf(b) }; }
    } else if (job.type === 'write') {
      if (!book) res = { error: 'no-book' };
      else {
        const r = await xlsxOf(book, { fflate, notes: job.notes, notesSheet: job.notesSheet, onProgress: tell });
        book = null;
        let preview = [];
        try { preview = await previewOf(r.blob); } catch { preview = []; }
        res = { blob: r.blob, carried: r.carried, preview };
      }
    } else res = { error: 'job' };
  } catch (x) {
    book = null;
    res = { error: x instanceof RangeError ? 'memory' : 'failed', detail: String(x && x.message).slice(0, 300) };
  }
  self.postMessage({ id, ...res });
};
