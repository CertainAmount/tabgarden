// MKV to MP4: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// tests/mkv-to-mp4-make.mjs --heavy: a file of 600,000 frames (about 52 MB), walked by the tool's worker when chosen
// (counted in MiB of the file, with Stop); a file of 3,000,001 frames in laced blocks, one over the frames this page
// keeps; and a small file for after.
// (A file of its own, apart from tests/mkv-to-mp4-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path');
const { samples } = require('./mkv-to-mp4-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'mkv-to-mp4', kind: 'worker', big: [H('big.mkv')], done: '#m4-ready, #m4-stopped, #m4-error',
    counted: /^Reading the file: ([\d.,]+) of ([\d.,]+) MiB$/,
    progress: '#m4-progress', stop: '#m4-stop', stoppedAt: '#m4-stopped', stopped: /^Reading stopped\./,
    next: [H('next.mkv')], ready: '#m4-ready',
    over: [H('over-frames.mkv')], limit: '3,000,000', overAt: '#m4-error',
    slow: 4, gapSlow: 4,
    engineAt: '#m4-view', engineSaid: /reader of this page could not be started/, workerScript: '**/mkv-to-mp4-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
