// XLSX to CSV: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/xlsx-to-csv/make_samples.py --heavy: a sheet of 600,000 rows and 7 columns (4,200,000 cells) read by the
// tool's worker (counted in rows of the sheet's stated 600,000) and then written again as a CSV by its second worker
// (counted the same way), both with Stop; a small workbook for after; and a workbook whose shared texts hold 33,586,175
// characters, over the 33,554,432 the reader takes (refused when it is opened). The limit of 8,000,000 cells in one
// sheet is checked in Node with a lowered limit (tests/xlsx-csv.mjs): a sheet over it took longer than this check waits.
// (A file of its own, apart from tests/xlsx-csv-e2e.cjs: the e2e table names it
// outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-csv-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'xlsx-to-csv', kind: 'worker', big: [H('h-big.xlsx')], done: '#xc-list .cx-table, #options .cx-err',
    counted: /^File [\d,]+ of [\d,]+: .*, row ([\d,]+) of ([\d,]+)/,
    progress: '#xc-progress', stop: '#xc-stop', stoppedAt: '#options .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'w01-dates.xlsx')], ready: '#xc-list .cx-table',
    over: [H('h-text-33586175.xlsx')], limit: '33,554,432', overAt: '#options .cx-err',
    slow: 1, gapSlow: 4,
    stages: [['read', /^File [\d,]+ of [\d,]+: .*, row ([\d,]+) of ([\d,]+)/], ['save', /^Saving file [\d,]+ of [\d,]+: .*, row ([\d,]+) of ([\d,]+)/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; nothing was saved\./],
    engineAt: '#options .cx-err', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-csv-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
