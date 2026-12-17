// JSON to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/json-to-excel/make_samples.py --heavy: 60,000 orders (77.9 MB) to read, lay out, write and read back (each
// step counted), a small file for after, and a file of 100,001 different paths, one over the paths this page reads.
// (A file of its own, apart from tests/json-to-excel-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./json-to-excel-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'json-to-excel', kind: 'worker', big: [H('h-big.json')], done: '#je-values, #je-error, #je-plan-err',
    counted: /^Reading h-big\.json: ([\d.,]+) of ([\d.,]+) MB\.$/,
    progress: '#je-progress', stop: '#je-stop', stoppedAt: '#je-error, #je-stopped', stopped: /^Stopped\. Choose the file again, or press Start to read it again\./,
    next: [H('after.json')], ready: '#je-values',
    over: [H('h-paths-100001.json')], limit: '100,000', overAt: '#je-error',
    slow: 1, gapSlow: 4,
    // the steps of a whole run: reading when chosen and laying out the sheets (once, when chosen), then after Start the
    // writing and the read-back of the .xlsx; Stop during the read-back: no file
    stages: [['read', /^Reading h-big\.json: ([\d.,]+) of ([\d.,]+) MB\.$/], ['plan', /^Laying out the sheets: ([\d.,]+) of ([\d.,]+) MB read\.$/], ['write', /^Writing the file: ([\d.,]+) of ([\d.,]+) MB read again\.$/], ['check', /^Reading the \.xlsx back: ([\d,]+) of ([\d,]+) rows\.$/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; no file was saved\./],
    engineAt: '#je-error', engineSaid: /reads JSON could not start/, workerScript: '**/json-worker*', quiet: 300000, timeSaid: /showed no progress for 5 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
