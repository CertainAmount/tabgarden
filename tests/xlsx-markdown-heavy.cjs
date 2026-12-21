// Excel to Markdown: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/excel-to-markdown/make_samples.py --heavy: a sheet of 120,000 rows by 8 numbers, which the tool's worker reads
// when it is chosen (counted in MB of the sheet read) with Stop, then writes as one table; a small workbook for after;
// and a workbook whose sheet says it unpacks to 3,000,000,000 bytes, over the 2,048 MiB read in one sheet (refused when
// read). (A file of its own, apart from tests/xlsx-markdown-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-markdown-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'excel-to-markdown', kind: 'worker', big: [H('h-big.xlsx')], done: '#xm-made, #xm-error',
    counted: /^Reading .* · sheet [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#xm-progress', stop: '#xm-stop', stoppedAt: '#xm-error', stopped: /^Reading stopped\./,
    next: [H('h-small.xlsx')], ready: '#xm-made',
    over: [H('h-sheet-3000000000.xlsx')], limit: '2,048', overAt: '#xm-error',
    slow: 1, gapSlow: 4,
    engineAt: '#xm-error', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-markdown-worker*', quiet: 120000, timeSaid: /sent no news for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
