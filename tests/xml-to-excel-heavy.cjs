// XML to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/xml-to-excel/make_samples.py --heavy: 200,000 rows to read, write and read back (each step counted), a small
// file for after, and a file nested 1,001 deep, one over the depth this page reads. (A file of its own, apart from
// tests/xml-to-excel-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xml-to-excel-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'xml-to-excel', kind: 'worker', big: [H('h-big.xml')], done: '#xe-row-said, #options > .cx-err, #xe-plan-err',
    counted: /^Reading h-big\.xml: ([\d.,]+) of ([\d.,]+) MB\.$/,
    progress: '#xe-progress', stop: '#xe-stop', stoppedAt: '#options > .cx-err, #xe-stopped', stopped: /^Stopped\. Choose the file again, or press Start to read it again\./,
    next: [H('h-next.xml')], ready: '#xe-row-said',
    over: [H('h-deep.xml')], limit: '1,000', overAt: '#options > .cx-err',
    slow: 1, gapSlow: 4,
    // the steps of a whole run: reading when chosen, then after Start the writing and the read-back of the .xlsx (the layout
    // runs once when chosen and again before writing: its line counts from 0 twice, so it is not one of the steps here);
    // Stop during the read-back: no file
    stages: [['read', /^Reading h-big\.xml: ([\d.,]+) of ([\d.,]+) MB\.$/], ['write', /^Writing the file: ([\d.,]+) of ([\d.,]+) MB read again\.$/], ['check', /^Reading the \.xlsx back: ([\d,]+) of ([\d,]+) rows\.$/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; no file was saved\./],
    engineAt: '#options > .cx-err', engineSaid: /reads XML could not start/, workerScript: '**/xml-table-worker*', quiet: 300000, timeSaid: /showed no progress for 5 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
