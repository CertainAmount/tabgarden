// Rename Photos by Date Taken: its made-up test files (research/rename-photos-by-date-taken/make_samples.py), made into a
// temporary folder. Kept apart from tests/rename-photos-e2e.cjs, which e2e.cjs runs in its own section: this helper is
// read when e2e.cjs starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rnp-e2e-'));
  runMaker('rename-photos', 'python3', ['-I', path.join(__dirname, '..', 'research/rename-photos-by-date-taken/make_samples.py'), dir], { clean: [dir] });
  return dir;
}
module.exports = { samples };
