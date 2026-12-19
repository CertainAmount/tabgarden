// Unmerge Cells and Fill: the made-up workbooks of research/unmerge-cells-and-fill/make_samples.py in a new temporary
// folder (heavy: also its heavy/ folder: a workbook whose sheet of 400,000 rows and 100,000 merged ranges unpacks to
// about 81 MiB (the file itself about 13 MB), and a ZIP of 20,001 entries, over the 20,000 the page reads). The e2e loops over every tool take the tool's test files from here
// (TOOL_TESTS samples); tests/unmerge-e2e.cjs and tests/unmerge-heavy.cjs use it too. A file of its own, so the table
// names no file that runs the Node test.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/unmerge-cells-and-fill');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-um-e2e-'));
  // the folder goes when the process ends, also when the e2e harness made it for its loops over every tool
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  runMaker('unmerge', 'python3', ['-I', path.join(RES, 'make_samples.py'), dir], { clean: [dir] });
  if (heavy) {
    const H = path.join(dir, 'heavy');
    runMaker('unmerge big', 'python3', ['-I', path.join(RES, 'make_samples.py'), H, '--big', '400000', '100000'], { clean: [H] });
    // the basic workbook's parts and tiny parts after them, to 20,001 entries
    runMaker('unmerge entries', 'python3', ['-I', '-c', `import zipfile,sys
src=zipfile.ZipFile(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED)
for i in src.infolist(): z.writestr(i, src.read(i.filename))
for k in range(20001-len(src.infolist())): z.writestr('customXml/x%d.xml'%k,'<a/>')
z.close()`, path.join(dir, 'basic.xlsx'), path.join(H, 'h-entries-20001.xlsx')], { clean: [path.join(H, 'h-entries-20001.xlsx')] });
  }
  return dir;
}
module.exports = { samples };
