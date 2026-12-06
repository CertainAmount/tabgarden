// PDF to Text: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/pdf-to-text/make-samples.mjs --heavy: 300 one-page PDFs, opened one by one in the tool's worker when chosen
// (counted in files of 300) with Stop; a small file for after; a file of 10,001 pages, over the 10,000 pages this page
// reads in one file (refused when it is opened). The reading itself starts with Get text: its counted line, frame gaps,
// Stop that keeps the pages read and the end line are measured in tests/pdf-text-e2e.cjs on a file of 3,000 pages (the
// shared stages measure wants no result after Stop, and this page keeps the text read before Stop). (A file of its own,
// apart from tests/pdf-text-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./pdf-text-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const many = fs.readdirSync(H('many')).filter((f) => f.endsWith('.pdf')).sort().map((f) => path.join(H('many'), f));
  return {
    id: 'pdf-to-text', kind: 'worker', big: many, done: '#p2t-ready, #p2t-none, #p2t-scan .cx-err',
    counted: /^Opening file ([\d,]+) of ([\d,]+)/,
    progress: '#p2t-progress', stop: '#p2t-stop', stoppedAt: '#p2t-scan .cx-err', stopped: /^Opening stopped\./,
    next: [path.join(dir, 't01-plain.pdf')], ready: '#p2t-ready',
    over: [H('h-over-10001-pages.pdf')], limit: '10,000', overAt: '#p2t-scan',
    slow: 1, gapSlow: 4,
    engineAt: '#p2t-scan', engineSaid: /The reader of this page could not be started/, workerScript: '**/pdf-text-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
