// Rename Photos by Date Taken: its made-up test files (research/rename-photos-by-date-taken/make_samples.py), made into a
// temporary folder. Kept apart from tests/rename-photos-e2e.cjs, which e2e.cjs runs in its own section: this helper is
// read when e2e.cjs starts (TOOL_TESTS samples), the other only by that section.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rnp-e2e-'));
  execFileSync('python3', ['-I', path.join(__dirname, '..', 'research/rename-photos-by-date-taken/make_samples.py'), dir], { stdio: ['ignore', 'ignore', 'pipe'] });
  return dir;
}
module.exports = { samples };
