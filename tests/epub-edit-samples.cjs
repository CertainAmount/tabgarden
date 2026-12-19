// Edit EPUB Metadata: its made-up test books and pictures (research/edit-epub-metadata/make_samples.py), made into a
// temporary folder; with heavy, also the inputs of the heavy-file measure (a book of 6,000 chapters and a 12 MiB sound
// file, a ZIP of 20,001 entries, one small book). Kept apart from tests/epub-edit-e2e.cjs, which e2e.cjs runs in its
// own section: this helper is read when e2e.cjs starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-edit-e2e-'));
  runMaker(heavy ? 'epub-edit heavy' : 'epub-edit', 'python3', ['-I', path.join(__dirname, '..', 'research/edit-epub-metadata/make_samples.py'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
