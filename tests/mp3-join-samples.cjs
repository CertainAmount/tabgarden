// Join MP3 Without Re-encoding: its test files (tests/mp3-join-make.mjs) in a temporary folder; with heavy, also the
// inputs of the heavy-file measure (two files of about 12 MB, a small file, a file over the bytes searched for the
// first frame). Kept apart from tests/mp3-join-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when
// e2e.cjs starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mp3-join-e2e-'));
  runMaker(heavy ? 'mp3-join heavy' : 'mp3-join', process.execPath, [path.join(__dirname, 'mp3-join-make.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
