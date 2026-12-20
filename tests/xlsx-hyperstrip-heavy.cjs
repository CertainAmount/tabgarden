// Remove Hyperlinks from Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by research/remove-hyperlinks-from-excel/make_samples.py --heavy: a sheet of 150,000 cell links and 150,000
// HYPERLINK formulas, whose links the reader of Extract Hyperlinks from Excel lists when it is chosen (counted in MB of
// the parts read) with Stop; a small workbook for after; and a workbook whose sheet says it unpacks to 4,000,000,000
// bytes, over what the page reads in one sheet (refused when read). Remove hyperlinks writes the copy of the big sheet
// with its own counted line and Stop (stages, zipStop). (A file of its own, apart from tests/xlsx-hyperstrip-e2e.cjs:
// the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-hyperstrip-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'remove-hyperlinks-from-excel', kind: 'worker', big: [H('h-big.xlsx')], done: '#hs-ready, #hs-error',
    counted: /^Reading the links of .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#hs-progress', stop: '#hs-stop', stoppedAt: '#hs-error', stopped: /^Reading stopped\./,
    next: [H('h-small.xlsx')], ready: '#hs-ready',
    over: [H('h-bomb.xlsx')], limit: '2,048', overAt: '#hs-error',
    slow: 1, gapSlow: 4,
    // Remove hyperlinks: the sheet read to decide, then written, as a stream, counted the same way; Stop while it works
    stages: [['read', /^Reading the links of .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/], ['check', /^Looking through .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB read/], ['write', /^Writing the copy of .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB read/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped; no copy was made\./],
    engineAt: '#hs-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/xlsx-hyperlinks-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
