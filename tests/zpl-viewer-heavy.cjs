// ZPL Viewer: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/zpl-viewer/make-samples.mjs --heavy: 300 labels of 4 x 6 in at 8 dots/mm, drawn in the tool's worker when the
// file is chosen (counted in labels of 300) with Stop; a small file for after; 2,001 labels, over the 2,000 a run draws
// (refused with that number). (A file of its own, apart from tests/zpl-viewer-e2e.cjs: the e2e table names it outside
// the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./zpl-viewer-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'zpl-viewer', kind: 'worker', big: [H('big-300.zpl')], done: '#zv-notes[data-name="big-300"]',
    counted: /^Drawing label ([\d,]+) of ([\d,]+)/,
    progress: '#zv-progress', stop: '#zv-stop', stoppedAt: '#zv-said', stopped: /^Stopped after/,
    next: [path.join(dir, 's01-example.zpl')], ready: '#zv-notes[data-name="s01-example"]',
    over: [H('over-2001-labels.zpl')], limit: '2,000', overAt: '#status',
    slow: 1, gapSlow: 4,
    engineAt: '#status', engineSaid: /The drawing part of this page could not be started/, workerScript: '**/zpl-worker*', quiet: 60000, timeSaid: /sent no sign of progress for 60 seconds/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
