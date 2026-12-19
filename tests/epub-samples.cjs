// Merge EPUB: its made-up test books (research/merge-epub/make_samples.py), made into a temporary folder; with heavy,
// also the inputs of the heavy-file measure (400 small books, a ZIP of 20,001 entries, one more small book). Kept apart
// from tests/epub-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when e2e.cjs starts (TOOL_TESTS
// samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-e2e-'));
  runMaker(heavy ? 'epub heavy' : 'epub', 'python3', ['-I', path.join(__dirname, '..', 'research/merge-epub/make_samples.py'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
