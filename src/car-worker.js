// AT Protocol CAR to CSV: reads the chosen file off the page's main thread and writes the copies here too, so a
// repository of a million records never has to be copied to the page. A module worker, started when the page is idle
// (src/tools/atproto-car-to-csv.js); its imports, the ZIP library included, are fetched then, so it still works once
// the connection drops.
//
// Jobs ({ id, job }):
//   open { file }                                   -> { summary }  (or { error: { code } })
//   rows { kind, count, zone, zoneName }            -> { header, rows: [[text]], total }
//   save { format, kind, zone, zoneName, stem, fileName, about, notes } -> { blob, name, rows, sheets, formulas, long }
//        format: 'xlsx' (About + one sheet per kind), 'zip' (one CSV per kind), 'csv' (one kind), 'html' (archive)
import { openRepo, CarError, LIMITS } from './car-read.js';
import { sortRecords, table, KINDS, cellText, csvBlob, xlsxBlob, csvZipBlob, archiveHtml, longCells, csvName } from './car-sheet.js';
import * as fflate from '../vendor/fflate.mjs';
import { LIMITS as EXCEL } from './csv-excel.js';

let repo = null, sorted = null;
const err = (code, extra = {}) => ({ error: { code, ...extra } });

async function open({ file }) {
  repo = null; sorted = null;
  if (file.size > LIMITS.bytes) return err('too-large');
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return err('read'); }
  try { repo = openRepo(bytes); } catch (e) { if (e instanceof CarError) return err(e.code, { version: e.version }); if (e instanceof RangeError) return err('memory'); throw e; }
  sorted = sortRecords(repo);
  const left = repo.leftOver();
  return {
    summary: {
      info: repo.info, records: repo.records.length,
      kinds: KINDS.map((k) => ({ id: k.id, name: k.name, count: sorted.groups[k.id].length })),
      counts: sorted.counts, notes: { ...repo.notes, damaged: repo.notes.damaged.length }, stats: repo.stats, car: repo.car, left,
      ...(() => { const all = [...new Set(sorted.groups.other.map((i) => repo.records[i].collection))]; return { collections: all.slice(0, 20), collectionCount: all.length }; })(), // the page names 20 and says how many more
    },
  };
}
function rows({ kind, count, zone, zoneName }) {
  const t = table(repo, sorted, kind, { zone, zoneName });
  const out = [];
  for (let i = 0; i < Math.min(count, t.length); i++) out.push(t.at(i).map((c) => cellText(c, t.zone)));
  return { header: t.header, rows: out, total: t.length };
}
async function save({ format, kind, zone, zoneName, stem, fileName, about, notes }) {
  const tables = KINDS.filter((k) => sorted.groups[k.id].length).map((k) => table(repo, sorted, k.id, { zone, zoneName }));
  if (format === 'csv') {
    const t = table(repo, sorted, kind, { zone, zoneName });
    const x = csvBlob(t);
    return { blob: x.blob, name: `${stem}-${csvName(t)}`, rows: t.length, sheets: 1, formulas: x.formulas, long: 0 };
  }
  if (format === 'zip') {
    const x = await csvZipBlob(tables, { fflate });
    return { blob: x.blob, name: `${stem}-csv.zip`, rows: tables.reduce((n, t) => n + t.length, 0), sheets: tables.length, formulas: x.formulas, long: 0 };
  }
  if (format === 'html') {
    const blob = archiveHtml(repo, sorted, { zone, zoneName, fileName, notes });
    return { blob, name: `${stem}.html`, rows: tables.reduce((n, t) => n + t.length, 0), sheets: tables.length, formulas: 0, long: 0 };
  }
  const big = tables.find((t) => t.length + 1 > EXCEL.rows);
  if (big) return err('rows', { sheet: big.name, rows: big.length });
  const blob = await xlsxBlob(tables, about, { fflate });
  return { blob, name: `${stem}.xlsx`, rows: tables.reduce((n, t) => n + t.length, 0), sheets: tables.length, formulas: 0, long: tables.reduce((n, t) => n + longCells(t), 0) };
}

self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  let res;
  try {
    if (job.type === 'open') res = await open(job);
    else if (!repo) res = err('no-file');
    else if (job.type === 'rows') res = rows(job);
    else if (job.type === 'save') res = await save(job);
    else res = err('job');
  } catch (x) {
    res = err(x instanceof RangeError ? 'memory' : 'internal', { detail: String(x && x.message).slice(0, 300) });
  }
  self.postMessage({ id, ...res });
};
