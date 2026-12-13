// Export Excel Comments: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// tests/export-excel-comments-samples.cjs: a workbook of 60,000 notes and 60,000 threaded comments with a reply each,
// read by the tool's worker when chosen (the commented cells' values counted by row of the sheet) with Stop; a small
// workbook for after; and one of 200,001 notes, one over the 200,000 the page lists from one file (refused when read).
// (A file of its own, apart from tests/export-excel-comments-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./export-excel-comments-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'export-excel-comments', kind: 'worker', big: [H('big-60000.xlsx')], done: '#ec-summary, #ec-error',
    counted: /: row ([\d,]+) of ([\d,]+)$/,
    progress: '#ec-progress', stop: '#ec-stop', stoppedAt: '#ec-error', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'mixed.xlsx')], ready: '#ec-summary',
    over: [H('items-200001.xlsx')], limit: '200,000', overAt: '#ec-error',
    slow: 4, gapSlow: 4,
    engineAt: '#ec-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/excel-comments-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
