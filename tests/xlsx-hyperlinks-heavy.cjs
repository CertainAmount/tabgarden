// Extract Hyperlinks from Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by research/extract-hyperlinks-from-excel/make_samples.py --heavy: a sheet of 400,000 rows with a hyperlink on
// each (read twice by the tool's worker when chosen: its cells and links, then the text of the linked cells; counted in
// MB) with Stop; a small workbook for after; and a ZIP of 20,001 entries, over the 20,000 the reader takes (refused when
// it is opened). (A file of its own, apart from tests/xlsx-hyperlinks-e2e.cjs: the e2e table names it outside the tool's
// section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./xlsx-hyperlinks-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'extract-hyperlinks-from-excel', kind: 'worker', big: [H('h-big.xlsx')], done: '#eh-ready, #eh-error',
    counted: /^Reading file [\d,]+ of [\d,]+: .* · part [\d,]+ of [\d,]+, ([\d.]+) of ([\d.]+) MB/,
    progress: '#eh-progress', stop: '#eh-stop', stoppedAt: '#eh-stopped', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'h01-web.xlsx')], ready: '#eh-list .eh-file .eh-summary',
    over: [H('h-entries-20001.xlsx')], limit: '20,000', overAt: '#eh-list',
    slow: 1, gapSlow: 4,
    engineAt: '#eh-list', engineSaid: /The reader of this page could not be started/, workerScript: '**/xlsx-hyperlinks-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
