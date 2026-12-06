// Merge & Split ICS: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/merge-split-ics/make_samples.py: 100,000 events to read, a small file for after, and 6,000 events split one
// item a part, past the 5,000 parts this tool makes at once. (A file of its own, apart from tests/merge-split-ics-e2e.cjs:
// the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/merge-split-ics');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-msi-heavy-')), over = path.join(dir, 'over');
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--big', '100000'], { stdio: 'ignore' });
  fs.mkdirSync(over);
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), over, '--big', '6000'], { stdio: 'ignore' });
  return {
    id: 'merge-split-ics', kind: 'worker', big: [path.join(dir, 'big.ics')], done: '#mx-summary, #options > .cx-err',
    counted: /^Reading file 1 of 1, big\.ics: ([\d.,]+) of ([\d.,]+) MB\.$/,
    progress: '#mx-progress', stop: '#mx-stop', stoppedAt: '#options > .cx-err', stopped: /^Stopped\. Nothing was saved\./,
    next: [path.join(dir, 'm04-new-york.ics')], ready: '#mx-summary',
    over: [path.join(over, 'big.ics')], limit: '5,000', overAt: '#mx-list .cx-err',
    overSetup: async (pg) => {
      for (let k = 0; k < 2400 && !(await pg.$('#mx-summary')); k++) await pg.waitForTimeout(50);
      await pg.selectOption('#mx-do', 'split'); await pg.selectOption('#mx-by', 'count'); await pg.fill('#mx-count', '1');
    },
    slow: 1, gapSlow: 4,
    engineAt: '#options > .cx-err', engineSaid: /could not start/, workerScript: '**/ics-merge-worker*', quiet: 300000, timeSaid: /showed no progress for 5 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
