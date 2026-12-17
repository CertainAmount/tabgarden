// BibTeX to CSV or Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/bibtex-to-csv/make_samples.mjs --heavy: a .bib of 120,000 entries (about 36 MB) read in the tool's worker
// when chosen (counted in MB, with Stop), then written as an .xlsx by the same worker (counted in entries, with Stop); a
// small .bib for after; and a .bib of 400,001 entries, over the 400,000 read at once.
const fs = require('fs'), path = require('path');
const { samples } = require('./bibtex-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'bibtex-to-csv', kind: 'worker', big: [H('h-big.bib')], done: '#bb-table, #bb-error',
    counted: /: ([\d,.]+) of ([\d,.]+) MB, [\d,]+ entries so far/,
    progress: '#bb-progress', stop: '#bb-stop', stoppedAt: '#bb-error', stopped: /^Reading stopped\./,
    next: [H('after.bib')], ready: '#bb-table',
    over: [H('h-entries-400001.bib')], limit: '400,000', overAt: '#bb-error',
    slow: 1, gapSlow: 4,
    stages: [['read', /: ([\d,.]+) of ([\d,.]+) MB, [\d,]+ entries so far/], ['save', /^Saving: ([\d,]+) of ([\d,]+) entries written/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; nothing was saved\./],
    engineAt: '#bb-error', engineSaid: /The reader of this page could not be started/, workerScript: '**/bib-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
