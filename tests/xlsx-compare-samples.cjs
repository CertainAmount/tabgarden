// Compare Two Excel Files: the made-up pairs of workbooks and the files the page refuses, from
// research/compare-excel-files/make_samples.py, in a new temporary folder (heavy: also its heavy/ folder). The e2e loops
// over every tool take the tool's test files from here (TOOL_TESTS samples); tests/xlsx-compare-e2e.cjs and
// tests/xlsx-compare-heavy.cjs use it too. A file of its own, so the table names no file that runs the Node test.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/compare-excel-files');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xc-e2e-'));
  // the folder goes when the process ends, also when the e2e harness made it for its loops over every tool
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  runMaker(heavy ? 'xlsx-compare heavy' : 'xlsx-compare', 'python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
