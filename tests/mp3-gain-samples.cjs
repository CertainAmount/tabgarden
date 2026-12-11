// MP3 Volume Without Re-encoding: its test files (tests/mp3-gain-cases/ and those tests/mp3-gain-make.mjs makes from
// them) in a temporary folder; with heavy, also the inputs of the heavy-file measure (a file of about 24 MB, a small
// file, a file over the bytes searched for the first frame). Kept apart from tests/mp3-gain-e2e.cjs, which e2e.cjs runs
// in its own section: this helper is read when e2e.cjs starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mp3-gain-e2e-'));
  execFileSync(process.execPath, [path.join(__dirname, 'mp3-gain-make.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { stdio: 'ignore' });
  return dir;
}
module.exports = { samples };
