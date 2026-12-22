// Compare Two Excel Files: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/compare-excel-files/make_samples.py --heavy: a pair of 60,000 and 63,000 rows of 5 cells (3,000 rows put
// in, 3,000 changed), compared as soon as both are chosen (the newer file's reading counted in MB of its sheet), with
// Stop; a small pair for after; and a workbook whose sheet says it unpacks to 3,000,000,000 bytes, over the 2,048 MiB
// read in one part (refused when read). (A file of its own, apart from tests/xlsx-compare-e2e.cjs: the e2e table names
// it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-compare-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'compare-excel-files', kind: 'worker', big: [H('h-big-old.xlsx'), H('h-big-new.xlsx')], done: '#xc-result, #xc-error',
    counted: /^Reading the newer file: .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#xc-progress', stop: '#xc-stop', stoppedAt: '#xc-error', stopped: /^Comparing stopped before the end/,
    next: [H('h-small-old.xlsx'), H('h-small-new.xlsx')], ready: '#xc-result',
    over: [H('h-bomb.xlsx'), H('h-small-new.xlsx')], limit: '2,048', overAt: '#xc-error',
    slow: 1, gapSlow: 4,
    engineAt: '#xc-error', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-compare-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
