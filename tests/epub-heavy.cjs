// Merge EPUB: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/merge-epub/make_samples.py --heavy: 400 small books (6 chapters each) read by the tool's worker when chosen
// (counted book by book) and then merged by the same worker (counted file by file), both with Stop; a small book for
// after; and a ZIP of 20,001 entries, over the 20,000 the reader takes (marked in the list when it is read).
// (A file of its own, apart from tests/epub-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./epub-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const many = fs.readdirSync(H('many')).filter((f) => f.endsWith('.epub')).sort().map((f) => path.join(H('many'), f));
  return {
    id: 'merge-epub', kind: 'worker', big: many, done: '#me-ready',
    counted: /^Reading book ([\d,]+) of ([\d,]+)/,
    progress: '#me-progress', stop: '#me-stop', stoppedAt: '#me-stopped', stopped: /^Reading stopped\./,
    next: [H('h-next.epub')], ready: '#me-ready',
    over: [H('h-entries-20001.epub')], limit: '20,000', overAt: '#me-list',
    slow: 1, gapSlow: 4,
    stages: [['read', /^Reading book ([\d,]+) of ([\d,]+)/], ['merge', /^Merging: file ([\d,]+) of ([\d,]+)/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped; nothing was saved\./],
    engineAt: '#me-list', engineSaid: /reader of this page could not be started/, workerScript: '**/epub-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
