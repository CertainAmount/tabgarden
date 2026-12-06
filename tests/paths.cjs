// Where the test tools live on this machine. Environment variables win; the defaults are the folders
// ops/new-machine.sh fills (same on Linux as before: ~/.cache/venture-tools, ~/.cache/ms-playwright/chromium-1134).
// macOS keeps Playwright browsers under ~/Library/Caches, and playwright-core 1.46.1 installs its own pinned
// Chromium build, so that revision is tried when 1134 is absent.
// every run's temporary folders in one root, taken away at the end (tests/tmp-root.cjs)
require('./tmp-root.cjs');
const os = require('os'), path = require('path'), fs = require('fs');
const TOOLS = path.join(os.homedir(), '.cache/venture-tools/node_modules');
const pwCore = process.env.PW_CORE || path.join(TOOLS, 'playwright-core');
const axeJs = process.env.AXE_JS || path.join(TOOLS, 'axe-core/axe.min.js');
function chromeBin() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const mac = process.platform === 'darwin';
  const base = path.join(os.homedir(), mac ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  const rel = mac ? 'chrome-mac/Chromium.app/Contents/MacOS/Chromium' : 'chrome-linux/chrome';
  const revs = ['1134'];
  try { revs.push(JSON.parse(fs.readFileSync(path.join(pwCore, 'browsers.json'), 'utf8')).browsers.find((b) => b.name === 'chromium').revision); } catch {}
  for (const r of revs) { const p = path.join(base, 'chromium-' + r, rel); if (fs.existsSync(p)) return p; }
  return path.join(base, 'chromium-1134', rel);
}
module.exports = { pwCore, axeJs, chromeBin: chromeBin() };
// a script run on its own that opens Chromium holds a machine slot from here on (tests/machine-slots.cjs); e2e.cjs takes its own
require('./machine-slots.cjs').forScript(process.argv[1], path.join(__dirname, 'e2e.cjs'));
