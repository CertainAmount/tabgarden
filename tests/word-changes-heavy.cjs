// Word Tracked Changes to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// made by research/word-tracked-changes-to-excel/make_samples.py --heavy --many 200 --changes 500: 200 documents of 500
// insertions and 500 deletions each, chosen at once and read one after another in the tool's worker (200,000 revision
// marks in all; 3.8 s of processor time in Node on 2026-12-22, on a busy machine, research/word-tracked-changes-to-excel/heavy.csv), a
// small document for after, and a document of 200,001 insertions, over the 200,000 revision marks read from one file.
// (A file of its own, apart from tests/word-changes-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/word-tracked-changes-to-excel');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wt-heavy-')), H = (f) => path.join(dir, 'heavy', f);
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--heavy', '--many', '200', '--changes', '500'], { stdio: 'ignore' });
  const docs = fs.readdirSync(path.join(dir, 'many')).filter((f) => /^m-\d+\.docx$/.test(f)).sort().map((f) => path.join(dir, 'many', f));
  return {
    id: 'word-tracked-changes-to-excel', kind: 'worker', big: docs, done: '#wt-list .cx-table, #options .cx-err',
    counted: /^File ([\d,]+) of ([\d,]+): /,
    progress: '#wt-progress', stop: '#wt-stop', stoppedAt: '#options .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 't01-body.docx')], ready: '#wt-list .cx-table',
    over: [H('h-marks-200001.docx')], limit: '200,000', overAt: '#options .cx-err',
    slow: 1, gapSlow: 4,
    engineAt: '#options .cx-err', engineSaid: /The reader of this page could not be started/, workerScript: '**/word-changes-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
