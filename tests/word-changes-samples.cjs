// Word Tracked Changes to Excel: the made-up documents of research/word-tracked-changes-to-excel/make_samples.py in a new
// temporary folder (heavy: also its heavy/ and many/ folders). The e2e loops over every tool take the tool's test files
// from here (TOOL_TESTS samples); tests/word-changes-e2e.cjs uses it too. A file of its own, so the table names no file
// that runs the Node test.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/word-tracked-changes-to-excel');

function samples(heavy, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wt-e2e-'));
  runMaker(heavy ? 'word-changes heavy' : 'word-changes', 'python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(heavy ? ['--heavy', '--many', '5', '--changes', '200'] : []), ...extra], { clean: [dir] });
  return dir;
}
module.exports = { samples };
