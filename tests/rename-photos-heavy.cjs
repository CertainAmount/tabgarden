// Rename Photos by Date Taken: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// from research/rename-photos-by-date-taken/make_samples.py --many 1500 --pad 40000 --over: 1,500 photos of about 40 KB,
// one a second (60 MB: the ZIP step lasts a while), one photo for after, and one whose blocks before the picture pass the
// 16 MB this tool walks there; the two steps of a whole run (read when chosen, ZIP on Start). (1,500, not 3,000: the
// site's shared file list takes the choice of each file on the page's thread, 0.66 s for 3,000 on a tab slowed 4 times,
// 2026-12-04; the frame-gap limit is 1 s, and this measures the tool's own work.)
// (A file of its own, apart from tests/rename-photos-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/rename-photos-by-date-taken');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rnp-heavy-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--many', '1500', '--pad', '40000', '--over'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const many = path.join(dir, 'many'), big = fs.readdirSync(many).filter((f) => /\.jpg$/.test(f)).sort().map((f) => path.join(many, f));
  return {
    id: 'rename-photos-by-date-taken', kind: 'worker', big, done: '#rnp-counts, #rnp-view .cx-err',
    counted: /^Reading file ([\d,]+) of ([\d,]+): /,
    progress: '#rnp-progress', stop: '#rnp-stop', stoppedAt: '#rnp-view .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'fields', 'j01-original.jpg')], ready: '#rnp-counts',
    over: [path.join(dir, 'over', 'IMG_0001.jpg')], limit: '16 MB', overAt: '#rnp-rows',
    stages: [['read', /^Reading file ([\d,]+) of ([\d,]+): /], ['zip', /^Making the ZIP: ([\d.,]+) of ([\d.,]+) MB$/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped while making the ZIP\. Nothing was saved\./],
    slow: 2, gapSlow: 4,
    engineAt: '#rnp-view .cx-err', engineSaid: /could not start/, workerScript: '**/rename-photos-worker*', quiet: 120000, timeSaid: /no answer for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
