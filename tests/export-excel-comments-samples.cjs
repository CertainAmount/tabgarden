// Export Excel Comments: the made-up workbooks of research/export-excel-comments/make_samples.py in a new temporary
// folder (heavy: also its heavy/ folder: a workbook of 60,000 notes and 60,000 threaded comments with a reply each on a
// sheet of 120,000 rows, about 3 MB, and one of 200,001 notes, one over the 200,000 the page lists from one file). The
// e2e loops over every tool take the tool's test files from here (TOOL_TESTS samples); tests/export-excel-comments-e2e.cjs
// and tests/export-excel-comments-heavy.cjs use it too. A file of its own, so the table names no file that runs the
// Node test.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/export-excel-comments');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ec-e2e-'));
  // the folder goes when the process ends, also when the e2e harness made it for its loops over every tool
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  if (heavy) {
    const H = path.join(dir, 'heavy');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), H, '--big', '60000'], { stdio: 'ignore' });
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), H, '--items', '200001'], { stdio: 'ignore' });
  }
  return dir;
}
module.exports = { samples };
