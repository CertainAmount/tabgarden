// JSON to Excel: reads the chosen JSON file and writes its sheets off the page's main thread, so a large file does not
// hold the page. A module worker, started when the page is idle (src/tools/json-to-excel.js, through src/heavy.js
// workerJobs), so it still works once the connection drops. The jobs themselves are src/json-table.js TableJobs (the
// Node tests run the same): open, plan, save. The .xlsx is read back with the reader of XLSX to CSV (src/sheet-read).
import { TableJobs } from './json-table.js';
import * as sheetRead from './sheet-read/index.js';
import * as fflate from '../vendor/fflate.mjs';

const jobs = new TableJobs({ fflate, sheetRead });
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const res = await jobs.run(job || {}, (progress) => self.postMessage({ id, progress }));
  self.postMessage({ id, ...res });
};
