// Join MP3 Without Re-encoding: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by tests/mp3-join-make.mjs --heavy: two files of about 12 MB (a LAME file joined to itself), checked by the
// tool's worker when chosen (frames walked, counted in KB over both files) and joined by the same worker (the joined
// file read back, counted in KB), with Stop; a small file for after; and a file whose first frame comes one byte after
// the 1 MiB searched for it.
// (A file of its own, apart from tests/mp3-join-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path');
const { samples } = require('./mp3-join-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const reading = /^Checking the files: ([\d,]+) of ([\d,]+) KB \(file [12] of 2, big-[ab]\.mp3\)$/;
  return {
    id: 'join-mp3-without-re-encoding', kind: 'worker', big: [H('big-a.mp3'), H('big-b.mp3')], done: '#mj-ready, #mj-stopped',
    counted: reading,
    progress: '#mj-progress', stop: '#mj-stop', stoppedAt: '#mj-stopped', stopped: /^Checking stopped\./,
    next: [H('next.mp3')], ready: '#mj-ready',
    over: [H('over.mp3')], limit: '1 MiB', overAt: '#mj-notes .cx-err',
    slow: 1, gapSlow: 4,
    stages: [['check', reading], ['read back', /^Reading the joined file back: ([\d,]+) of ([\d,]+) KB$/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped before the joined file was ready\./],
    engineAt: '#mj-view', engineSaid: /reader of this page could not be started/, workerScript: '**/mp3-join-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
