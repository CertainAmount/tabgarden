// PDF Form Data to Excel: the made-up forms of research/pdf-form-data-to-excel/make_samples.py in a new temporary folder
// (heavy: also its heavy/ folder). The e2e loops over every tool take the tool's test files from here (TOOL_TESTS
// samples); tests/pdf-forms-e2e.cjs uses it too. A file of its own, so the table names no file that runs the Node test.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/pdf-form-data-to-excel');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pf-e2e-'));
  runMaker(heavy ? 'pdf-forms heavy' : 'pdf-forms', 'python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(heavy ? ['--heavy'] : [])], { clean: [dir] });
  return dir;
}
module.exports = { samples };
