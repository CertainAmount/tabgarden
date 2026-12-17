// List Data Validation Rules in Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big,
// tests/heavy-e2e.cjs), made by research/list-data-validation-rules-in-excel/make_samples.py --heavy: 2,000 drop-down
// rules over one column of 200,000 values (the sheet of rules read once, the sheet of values read again for the items;
// counted in MB) with Stop; a small workbook for after; and a ZIP of 20,001 entries, over the 20,000 the reader takes
// (refused when it is opened). (A file of its own, apart from tests/xlsx-validation-e2e.cjs: the e2e table names it
// outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-validation-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'list-data-validation-rules-in-excel', kind: 'worker', big: [H('h-big.xlsx')], done: '#dv-ready, #dv-error',
    counted: /^Reading file [\d,]+ of [\d,]+: .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#dv-progress', stop: '#dv-stop', stoppedAt: '#dv-stopped', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'v01-types.xlsx')], ready: '#dv-list .dv-file .dv-summary',
    over: [H('h-entries-20001.xlsx')], limit: '20,000', overAt: '#dv-list',
    slow: 1, gapSlow: 4,
    engineAt: '#dv-list', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-validation-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
