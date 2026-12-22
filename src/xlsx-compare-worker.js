// Compare Two Excel Files: reads the two workbooks and compares them off the page's main thread, so large files do not
// hold the page. A module worker started by src/tools/compare-excel-files.js through src/heavy.js workerJobs; its imports
// are fetched when the page is idle, so it still works once the connection drops. The two workbooks read and the last
// result stay here (the page holds only what it shows): a new way of matching rows compares them again without reading
// them again, and Save writes the files from the whole list.
//
// Jobs (each answered with { id, ... } after progress messages { id, progress }):
//   { what: 'compare', old: File, new: File, rows, key }
//       progress { what: 'read', file: 1 | 2, name, sheet, sheets, done, total } (bytes of the sheet parts read, or
//       cells for an .xls), then { what: 'compare', sheet, sheets, name }
//       answer { result } (the result without its list: counts, sheets, notes), or { error: { code, file, … } }
//   { what: 'view', kinds: [...], sheet: name | null, max }   answer { rows: [first max matching], matching }
//   { what: 'save', format: 'xlsx' | 'csv', bom, names: { old, new } }
//       progress { what: 'save', done, total }; answer { blob, formulas, cut, rows } or { error }
import { readBook, compareBooks, headsOf } from './xlsx-compare.js';
import { csvBlob, xlsxBlob } from './xlsx-compare-sheet.js';
import * as fflate from '../vendor/fflate.mjs';

let books = { key: null, old: null, new: null }, last = null;
const idOf = (f) => (f ? `${f.name}\u0000${f.size}\u0000${f.lastModified}` : '');

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const answer = (x) => self.postMessage({ id, ...x });
  try {
    if (job.what === 'compare') {
      const key = idOf(job.old) + '\u0001' + idOf(job.new);
      if (books.key !== key) {
        books = { key: null, old: null, new: null }; last = null;
        for (const [k, side] of [[1, 'old'], [2, 'new']]) {
          const f = job[side];
          const b = await readBook(f, { onProgress: (p) => tell({ ...p, file: k, name: f.name }) });
          if (b.error) { answer({ error: { ...b.error, file: k } }); return; }
          books[side] = b;
        }
        books.key = key;
      }
      const r = compareBooks(books.old, books.new, { rows: job.rows, key: job.key, onProgress: (p) => tell(p) });
      last = r;
      const { list, ...rest } = r;
      answer({ result: { ...rest, listed: list.length, heads: headsOf(books.new), cells: { old: books.old.cells, new: books.new.cells } } });
    } else if (job.what === 'view') {
      if (!last) { answer({ rows: [], matching: 0 }); return; }
      const kinds = new Set(job.kinds || []);
      const rows = [];
      let matching = 0;
      for (const x of last.list) {
        if (!kinds.has(x.k) || (job.sheet && x.sheet !== job.sheet)) continue;
        if (rows.length < job.max) rows.push(x);
        matching++;
      }
      answer({ rows, matching });
    } else if (job.what === 'save') {
      if (!last) { answer({ error: { code: 'nothing' } }); return; }
      const pace = async (p) => tell(p);
      if (job.format === 'csv') { const x = await csvBlob(last.list, { bom: job.bom !== false, pace }); answer({ blob: x.blob, formulas: x.formulas, rows: x.rows, cut: 0 }); }
      else { const info = {}; const blob = await xlsxBlob(last, job.names, { fflate, pace, info }); answer({ blob, cut: info.cut, rows: last.list.length, formulas: 0 }); }
    }
  } catch (err) {
    answer({ error: { code: err instanceof RangeError ? 'memory' : err && err.name === 'NotReadableError' ? 'unreadable' : 'damaged', detail: String(err && err.message || err) } });
  }
};
