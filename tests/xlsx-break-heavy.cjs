// Break Links in Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/break-links-in-excel/make_samples.py --heavy: a sheet of 200,000 linked formulas, whose links the tool's
// worker reads when it is chosen (counted in MB of the parts read) with Stop; a small workbook for after; and a workbook
// whose sheet says it unpacks to 4,000,000,000 bytes, over the 2,048 MiB this page reads in one sheet (refused when read).
// (A file of its own, apart from tests/xlsx-break-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-break-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'break-links-in-excel', kind: 'worker', big: [H('h-200k.xlsx')], done: '#bl-ready, #bl-error',
    counted: /^Reading the links of .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#bl-progress', stop: '#bl-stop', stoppedAt: '#bl-error', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'b01-cells.xlsx')], ready: '#bl-ready',
    over: [path.join(dir, 'hostile', 'x-bomb.xlsx')], limit: '2,048', overAt: '#bl-error',
    slow: 1, gapSlow: 4,
    engineAt: '#bl-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/xlsx-break-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
