// BibTeX to CSV or Excel: the made-up .bib files of research/bibtex-to-csv/make_samples.mjs in a new temporary folder
// (heavy: also its heavy/ folder). The e2e loops over every tool take the tool's test files from here (TOOL_TESTS
// samples); tests/bibtex-e2e.cjs and tests/bibtex-heavy.cjs use it too.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/bibtex-to-csv');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bib-e2e-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  runMaker(heavy ? 'bibtex heavy' : 'bibtex', process.execPath, [path.join(RES, 'make_samples.mjs'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
