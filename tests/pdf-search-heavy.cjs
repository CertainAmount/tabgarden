// Search Text in Multiple PDFs: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by research/search-multiple-pdfs/make-samples.mjs --heavy: 300 one-page PDFs, opened one by one in the tool's
// worker when chosen (counted in files of 300) with Stop; a small file for after; a file of 10,001 pages, over the
// 10,000 pages this page searches in one file (refused when it is opened). The search itself waits for words typed after
// the files are chosen, which this shared measure does not type: its counted line, frame gaps and Stop are measured in
// tests/pdf-search-e2e.cjs on a file of 3,000 pages. (A file of its own, apart from tests/pdf-search-e2e.cjs: the e2e
// table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./pdf-search-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const many = fs.readdirSync(H('many')).filter((f) => f.endsWith('.pdf')).sort().map((f) => path.join(H('many'), f));
  return {
    id: 'search-multiple-pdfs', kind: 'worker', big: many, done: '#smp-ready, #smp-none, #smp-scan .cx-err',
    counted: /^Opening file ([\d,]+) of ([\d,]+)/,
    progress: '#smp-progress', stop: '#smp-stop', stoppedAt: '#smp-scan .cx-err', stopped: /^Opening stopped\./,
    next: [path.join(dir, 's01-plain.pdf')], ready: '#smp-ready',
    over: [H('h-over-10001-pages.pdf')], limit: '10,000', overAt: '#smp-scan',
    slow: 1, gapSlow: 4,
    engineAt: '#smp-scan', engineSaid: /The reader of this page could not be started/, workerScript: '**/pdf-search-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
