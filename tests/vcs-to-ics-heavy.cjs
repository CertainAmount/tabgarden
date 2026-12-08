// VCS to ICS: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/vcs-to-ics/make_samples.py --heavy: 100,000 events to read (counted in MB as the worker reads them), a small
// file for after, and 100,001 events, one over the items this page converts at once. (A file of its own, apart from
// tests/vcs-to-ics-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./vcs-to-ics-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'vcs-to-ics', kind: 'worker', big: [H('h-big.vcs')], done: '#vx-summary, #options > .cx-err',
    counted: /^Reading file 1 of 1, h-big\.vcs: ([\d.,]+) of ([\d.,]+) MB\.$/,
    progress: '#vx-progress', stop: '#vx-stop', stoppedAt: '#options > .cx-err, #vx-stopped', stopped: /^Stopped\. No file was saved\./,
    next: [H('h-next.vcs')], ready: '#vx-summary',
    over: [H('h-over.vcs')], limit: '100,000', overAt: '#options > .cx-err',
    slow: 1, gapSlow: 4,
    engineAt: '#options > .cx-err', engineSaid: /reads calendars could not start/, workerScript: '**/vcs-worker*', quiet: 300000, timeSaid: /showed no progress for 5 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
