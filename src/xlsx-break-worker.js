// Break Links in Excel: the reading and the writing of a workbook off the page's main thread, so a large workbook does
// not hold the page. A module worker started by src/tools/break-links-in-excel.js through src/heavy.js workerJobs.
//
// Two jobs, each on one file:
//   { what: 'list', file }   the links of the file chosen (src/xlsx-links.js findLinks). Sends { id, progress }:
//       { what: 'part', part, parts, done, total }    the part being read and the bytes read of all
//       { what: 'rows', rows, targets }               places found so far, in batches of 1,000 (with the files so far)
//       { what: 'read', read }                        the result without its rows, or { error }: the list is whole here, so
//                                                     a second reading that is stopped or fails does not take it away
//       { what: 'check', … }                          the sheets read once more, when a cell formula or a name has a link
//       { what: 'plan', plan }                        what Break links will do to the cell formulas (planBreak), if so;
//                                                     null: not counted
//   { what: 'break', file, options }   the copy (src/xlsx-break.js breakLinks, then the words' outcome). Sends:
//       { what: 'check' | 'write' | 'verify', … }      the engine's progress (bytes of the sheets, or the copy read again)
//       { what: 'rows', key: 'frozen' | 'leftRows', rows }   the long lists of the result, 5,000 rows a message
//       { what: 'done', result }                      the rest: the copy (a Blob), counts, names, rules, parts, or { error }
// and at the end { id, done: 1 }. Long lists go in pieces so the page never has to take one huge message at once.
import { findLinks } from './xlsx-links.js';
import { breakLinks, planBreak } from './xlsx-break.js';
import { outcome } from './xlsx-break-words.js';

const PIECE = 5000;
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const tell = (progress) => self.postMessage({ id, progress });
  const fail = (err) => ({ error: { code: err && err.name === 'NotReadableError' ? 'unreadable' : err instanceof RangeError ? 'memory' : 'damaged', detail: String(err && err.message || err) } });
  if (job && job.what === 'list') {
    let read, cells = false;
    try {
      read = await findLinks(job.file, { onProgress: (p) => tell(p), onRows: (rows, targets) => { cells ||= rows.some((r) => r.kind === 'cell' || r.kind === 'name'); tell({ what: 'rows', rows, targets }); } });
    } catch (err) { read = fail(err); }
    tell({ what: 'read', read });
    // (a file this engine does not take is said when Break links is pressed: here only that nothing was counted)
    if (cells && !read.error) {
      let plan = null;
      try { plan = await planBreak(job.file, { onProgress: (p) => tell(p) }); } catch { /* not counted */ }
      tell({ what: 'plan', plan: plan && !plan.error ? plan : null });
    }
  } else if (job && job.what === 'break') {
    let result;
    try {
      const x = await breakLinks(job.file, { ...(job.options || {}), onProgress: (p) => tell(p) });
      if (x.error) result = x;
      else {
        outcome(x);
        for (const key of ['frozen', 'leftRows']) {
          const list = x[key];
          for (let i = 0; i < list.length; i += PIECE) tell({ what: 'rows', key, rows: list.slice(i, i + PIECE) });
        }
        const { frozen, leftRows, left, copy, ...rest } = x;
        result = { ...rest, copy: { counts: copy.counts, present: copy.present, targets: copy.targets.length } };
      }
    } catch (err) { result = fail(err); }
    tell({ what: 'done', result });
  }
  self.postMessage({ id, done: 1 });
};
