// Raw PCM to WAV: the made-up headerless files of research/raw-pcm-to-wav/make_samples.mjs in a new temporary folder
// (heavy: also its heavy/ folder). The e2e loops over every tool take the tool's test files from here (TOOL_TESTS
// samples); tests/raw-pcm-e2e.cjs and tests/raw-pcm-heavy.cjs use it too.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/raw-pcm-to-wav');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rawpcm-e2e-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { stdio: 'ignore' });
  return dir;
}
module.exports = { samples };
