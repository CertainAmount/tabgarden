// WhatsApp Chat to Excel: the made-up chat exports of research/whatsapp-chat-to-excel/make_samples.mjs in a new
// temporary folder (heavy: also its heavy/ folder). The e2e loops over every tool take the tool's test files from here
// (TOOL_TESTS samples); tests/wa-chat-e2e.cjs, tests/wa-chat-heavy.cjs and tests/wa-chat.mjs use it too.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/whatsapp-chat-to-excel');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wachat-e2e-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { stdio: 'ignore' });
  return dir;
}
module.exports = { samples };
