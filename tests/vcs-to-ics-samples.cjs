// VCS to ICS: its made-up test files (research/vcs-to-ics/make_samples.py), made into a temporary folder; with heavy,
// also the inputs of the heavy-file measure (100,000 events, a small file, 100,001 events). Kept apart from
// tests/vcs-to-ics-e2e.cjs, which e2e.cjs runs in its own section: this helper is read when e2e.cjs starts (TOOL_TESTS
// samples), the other only by that section.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
function samples(heavy = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-vcs-e2e-'));
  execFileSync('python3', ['-I', path.join(__dirname, '..', 'research/vcs-to-ics/make_samples.py'), dir, ...(heavy ? ['--heavy'] : [])], { stdio: 'ignore' });
  return dir;
}
module.exports = { samples };
