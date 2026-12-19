// List Conditional Formatting Rules in Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big,
// tests/heavy-e2e.cjs), made by research/list-conditional-formatting-rules-in-excel/make_samples.py --heavy: 20,000
// rules after a sheet of 300,000 values (read as a stream, counted in MB) with Stop; a small workbook for after; and a
// ZIP of 20,001 entries, over the 20,000 the reader takes (refused when it is opened). (A file of its own, apart from
// tests/xlsx-cfrules-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-cfrules-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'list-conditional-formatting-rules-in-excel', kind: 'worker', big: [H('h-big.xlsx')], done: '#cfr-ready, #cfr-error',
    counted: /^Reading file [\d,]+ of [\d,]+: .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#cfr-progress', stop: '#cfr-stop', stoppedAt: '#cfr-stopped', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'c01-all.xlsx')], ready: '#cfr-list .cfr-file .cfr-summary',
    over: [H('h-entries-20001.xlsx')], limit: '20,000', overAt: '#cfr-list',
    slow: 1, gapSlow: 4,
    engineAt: '#cfr-list', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-cfrules-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
