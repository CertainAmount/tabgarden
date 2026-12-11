// MP3 Volume Without Re-encoding: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by tests/mp3-gain-make.mjs --heavy: a file of about 24 MB (a LAME file joined to itself), checked by the tool's
// worker when chosen (frames walked and decoded, counted in KB) and saved by the same worker (frames written, then the
// copy read back, each counted), with Stop; a small file for after; and a file whose first frame comes one byte after
// the 1 MiB searched for it.
// (A file of its own, apart from tests/mp3-gain-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path');
const { samples } = require('./mp3-gain-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'mp3-volume-without-re-encoding', kind: 'worker', big: [H('big.mp3')], done: '#mg-ready, #mg-stopped',
    counted: /^Checking file 1 of 1, big\.mp3: ([\d,]+) of ([\d,]+) KB$/,
    progress: '#mg-progress', stop: '#mg-stop', stoppedAt: '#mg-stopped', stopped: /^Checking stopped after/,
    next: [H('next.mp3')], ready: '#mg-ready',
    over: [H('over.mp3')], limit: '1 MiB', overAt: '#mg-files .cx-err',
    slow: 1, gapSlow: 4,
    stages: [['check', /^Checking file 1 of 1, big\.mp3: ([\d,]+) of ([\d,]+) KB$/], ['save', /^Saving file 1 of 1, big\.mp3: frame ([\d,]+) of ([\d,]+)$/], ['read back', /^Reading the saved copy back, file 1 of 1, big\.mp3: frame ([\d,]+) of ([\d,]+)$/]],
    // (a change before Save: +3 dB; else Save says the change is 0 dB)
    runSetup: [['fill', '#mg-db', '3']],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped before the file was saved\./],
    engineAt: '#mg-view', engineSaid: /reader of this page could not be started/, workerScript: '**/mp3-gain-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
