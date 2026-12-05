// SMS Backup XML to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/sms-backup-xml-to-excel/make_samples.py --heavy: a backup of 400,000 SMS (about 68 MB) read in pieces in
// the tool's worker and then written again as an .xlsx by its second worker (both steps counted in bytes, both with
// Stop), a small backup for after, and a backup of 200,001 different numbers, over the 200,000 conversations read at once.
// (A file of its own, apart from tests/sms-backup-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./sms-backup-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'sms-backup-xml-to-excel', kind: 'worker', big: [H('h-many.xml')], done: '#sb-list .cx-table, #options .cx-err',
    counted: /, ([\d,]+) of ([\d,]+) bytes, /,
    progress: '#sb-progress', stop: '#sb-stop', stoppedAt: '#options .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 's01-sms.xml')], ready: '#sb-list .cx-table',
    over: [H('h-conversations-200001.xml')], limit: '200,000', overAt: '#options .cx-err',
    slow: 1, gapSlow: 4,
    stages: [['read', /, ([\d,]+) of ([\d,]+) bytes, /], ['save', /^Saving: ([\d,]+) of ([\d,]+) bytes/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Saving stopped; nothing was saved\./],
    engineAt: '#options .cx-err', engineSaid: /The reader of this page could not be started/, workerScript: '**/sms-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
