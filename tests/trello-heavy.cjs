// Trello JSON to Excel: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made
// by research/trello-json-to-excel/make_samples.py --heavy --many 200 --cards 1000: 200 board exports of 1,000 cards
// each (a checklist on every card, a comment on every tenth) chosen at once and read one after another in the tool's
// worker (about 10 ms of processor time a board in Node on 2026-12-03), a small board for after, and a board of 250,001
// cards (25 MB), over the 250,000 cards read from one file. (A file of its own, apart from tests/trello-e2e.cjs: the
// e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/trello-json-to-excel');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tr-heavy-')), H = (f) => path.join(dir, 'heavy', f);
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, '--heavy', '--many', '200', '--cards', '1000'], { stdio: 'ignore' });
  const boards = fs.readdirSync(path.join(dir, 'many')).filter((f) => /^m-\d+\.json$/.test(f)).sort().map((f) => path.join(dir, 'many', f));
  return {
    id: 'trello-json-to-excel', kind: 'worker', big: boards, done: '#tr-list .cx-table, #options .cx-err',
    counted: /^File ([\d,]+) of ([\d,]+): /,
    progress: '#tr-progress', stop: '#tr-stop', stoppedAt: '#options .cx-err', stopped: /^Reading stopped\./,
    next: [path.join(dir, 'b02-ops-board.json')], ready: '#tr-list .cx-table',
    over: [H('h-cards-250001.json')], limit: '250,000', overAt: '#options .cx-err',
    slow: 1, gapSlow: 4,
    engineAt: '#options .cx-err', engineSaid: /The reader of this page could not be started/, workerScript: '**/trello-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
