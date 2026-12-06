// PDF Form Data to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/pdf-form-data-to-excel/make_samples.py --heavy --many 500 --fields 1000: 500 filled forms of 1,000 fields
// chosen at once (read one after another in the tool's worker, 2.8 s in Node on 2026-12-03), a small form for after, and
// a form whose one value holds 9 MiB of text, over the 8 MiB read from one file. The tab is not slowed while Stop is
// pressed (slow 1): slowing the tab does not slow the worker, so the reading ended before the click (500 forms of 200
// fields, 2026-12-03); 2,000 small forms made the shared file list draw for 1.5 s, the tab slowed 4 times, before any
// reading. (A file of its own, apart from tests/pdf-forms-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/pdf-form-data-to-excel');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pf-heavy-')), H = (f) => path.join(dir, 'heavy', f);
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--heavy', '--many', '500', '--fields', '1000'], { stdio: 'ignore' });
  const forms = fs.readdirSync(path.join(dir, 'many')).filter((f) => /^m-\d+\.pdf$/.test(f)).sort().map((f) => path.join(dir, 'many', f));
  return {
    id: 'pdf-form-data-to-excel', kind: 'worker', big: forms, done: '#pf-list .cx-table, #options .cx-err',
    counted: /^File ([\d,]+) of ([\d,]+): /,
    progress: '#pf-progress', stop: '#pf-stop', stoppedAt: '#options .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'f01-form.pdf')], ready: '#pf-list .cx-table',
    over: [H('h-text-9mb.pdf')], limit: '8 MiB', overAt: '#options .cx-err',
    slow: 1, gapSlow: 4,
    engineAt: '#options .cx-err', engineSaid: /The reader of this page could not be started/, workerScript: '**/pdf-forms-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
