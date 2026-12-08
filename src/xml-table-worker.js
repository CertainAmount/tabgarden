// XML to Excel: reads the chosen XML file and writes its table off the page's main thread, so a large file does not
// hold the page. A module worker, started when the page is idle (src/tools/xml-to-excel.js, through src/heavy.js
// workerJobs), so it still works once the connection drops. The jobs themselves are src/xml-table-read.js TableJobs
// (the Node tests run the same): open, plan, save; see there. The .xlsx is written by SMS Backup XML to Excel's
// workbook writer (src/sms-sheet.js Workbook) and read back with the reader of XLSX to CSV (src/sheet-read).
import { TableJobs } from './xml-table-read.js';
import { Workbook } from './sms-sheet.js';
import * as sheetRead from './sheet-read/index.js';
import * as fflate from '../vendor/fflate.mjs';

const jobs = new TableJobs({ fflate, sheetRead, Workbook });
self.onmessage = async (e) => {
  const { id, job } = e.data || {};
  const res = await jobs.run(job || {}, (progress) => self.postMessage({ id, progress }));
  self.postMessage({ id, ...res });
};
