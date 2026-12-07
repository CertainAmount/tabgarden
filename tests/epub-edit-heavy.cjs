// Edit EPUB Metadata: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/edit-epub-metadata/make_samples.py --heavy: a book of 6,000 chapters and a 12 MiB sound file, read by the
// tool's worker when chosen (counted file by file) and saved by the same worker (files written, then read back, each
// counted), with Stop; a small book for after; and a ZIP of 20,001 entries, over the 20,000 the reader takes.
// (A file of its own, apart from tests/epub-edit-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./epub-edit-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'edit-epub-metadata', kind: 'worker', big: [H('h-big.epub')], done: '#em-ready',
    counted: /^Reading the book: file ([\d,]+) of ([\d,]+)/,
    progress: '#em-progress', stop: '#em-stop', stoppedAt: '#em-stopped', stopped: /^Reading stopped\./,
    next: [H('h-next.epub')], ready: '#em-ready',
    over: [H('h-entries-20001.epub')], limit: '20,000', overAt: '#em-view',
    slow: 1, gapSlow: 4,
    stages: [['read', /^Reading the book: file ([\d,]+) of ([\d,]+)/], ['save', /^Saving: file ([\d,]+) of ([\d,]+)/], ['check', /^Reading the saved file back: file ([\d,]+) of ([\d,]+)/]],
    // (a change before Save: the title; else Save says nothing changed)
    runSetup: [['fill', '#em-title', 'Long Book, Edited']],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped; nothing was saved\./],
    engineAt: '#em-view', engineSaid: /reader of this page could not be started/, workerScript: '**/epub-edit-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
