// Convert Excel 1904 Date System to 1900: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big,
// tests/heavy-e2e.cjs), made by research/convert-excel-1904-date-system-to-1900/make_samples.py --heavy: a 1904 sheet of
// 300,000 date cells, which the tool's worker reads when it is chosen (counted in MB of the sheets read) with Stop; a
// small workbook for after; and a workbook whose sheet says it unpacks to 4,000,000,000 bytes, over the 2,048 MiB this
// page reads in one sheet (refused when read). Convert writes the copy of the big sheet with its own counted line and
// Stop (stages, zipStop). (A file of its own, apart from tests/xlsx-date-system-e2e.cjs: the e2e
// table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-date-system-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'convert-excel-1904-date-system-to-1900', kind: 'worker', big: [H('h-big.xlsx')], done: '#ds-ready, #ds-error',
    counted: /^Reading .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#ds-progress', stop: '#ds-stop', stoppedAt: '#ds-error', stopped: /^Reading stopped\./,
    next: [H('h-small.xlsx')], ready: '#ds-ready',
    over: [H('h-bomb.xlsx')], limit: '2,048', overAt: '#ds-error',
    slow: 1, gapSlow: 4,
    // Convert: the sheet written as a stream, counted the same way; Stop while it is written
    stages: [['read', /^Reading .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/], ['write', /^Writing the copy of .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped; no copy was made\./],
    engineAt: '#ds-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/xlsx-date-system-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
