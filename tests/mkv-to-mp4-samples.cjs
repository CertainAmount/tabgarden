// MKV to MP4: its test files (tests/mkv-to-mp4-make.mjs) in a temporary folder; with heavy, also the inputs of the
// heavy-file measure (a file of 600,000 frames, a file one frame over the limit, a small file). Kept apart from
// tests/mkv-to-mp4-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when e2e.cjs starts (TOOL_TESTS
// samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mkv-mp4-e2e-'));
  runMaker(heavy ? 'mkv-to-mp4 heavy' : 'mkv-to-mp4', process.execPath, [path.join(__dirname, 'mkv-to-mp4-make.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
