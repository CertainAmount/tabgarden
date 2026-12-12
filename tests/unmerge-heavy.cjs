// Unmerge Cells and Fill: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// tests/unmerge-samples.cjs: a workbook of 400,000 rows and 100,000 merged ranges, read by the tool's worker when chosen
// (counted in MiB of the sheet unpacked) with Stop; a small workbook for after; and a ZIP of 20,001 entries, over the 20,000 the page
// reads (refused when it is opened). (A file of its own, apart from tests/unmerge-e2e.cjs: the e2e table names it outside
// the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./unmerge-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'unmerge-cells-and-fill', kind: 'worker', big: [H('big-400000-100000.xlsx')], done: '#um-chosen, #um-error',
    counted: /, ([\d.]+) of ([\d.]+) MiB unpacked$/,
    progress: '#um-progress', stop: '#um-stop', stoppedAt: '#um-error', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'basic.xlsx')], ready: '#um-chosen',
    over: [H('h-entries-20001.xlsx')], limit: '20,000', overAt: '#um-error',
    slow: 4, gapSlow: 4,
    engineAt: '#um-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/unmerge-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
