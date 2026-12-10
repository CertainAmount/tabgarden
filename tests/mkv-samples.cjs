// MKV Default Track: its made-up test files (tests/mkv-make.mjs, written by tests/mkv-build.mjs), made into a temporary
// folder; with heavy, also the inputs of the heavy-file measure (2,000 small files, a file of 1,001 tracks, one small
// file). Kept apart from tests/mkv-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when e2e.cjs
// starts (TOOL_TESTS samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mkv-e2e-'));
  execFileSync(process.execPath, [path.join(__dirname, 'mkv-make.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { stdio: 'ignore' });
  return dir;
}
module.exports = { samples };
