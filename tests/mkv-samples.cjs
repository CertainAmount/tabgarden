// MKV Default Track: its made-up test files (tests/mkv-make.mjs, written by tests/mkv-build.mjs), made into a temporary
// folder; with heavy, also the inputs of the heavy-file measure (2,000 small files, a file of 1,001 tracks, one small
// file). Kept apart from tests/mkv-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when e2e.cjs
// starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mkv-e2e-'));
  runMaker(heavy ? 'mkv heavy' : 'mkv', process.execPath, [path.join(__dirname, 'mkv-make.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
