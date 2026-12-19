// PDF Signature Check: the 23 signed PDFs of research/pdf-signature-check/samples (made with OpenSSL by
// make_samples.mjs, kept in the repository; the keys are not) copied into a new temporary folder (heavy: also its heavy/
// folder, made by research/pdf-signature-check/make_big.mjs without a key: s01 padded to 90 MiB with its byte range
// written to cover it, read and hashed whole; and s01 with 100 more signature dictionaries, over the 100 the page reads).
// Its extra/ folder holds research/pdf-signature-check/extra (PDFs outside the sample set: s24, a certificate name with
// U+202E and U+200B). The e2e loops over every tool take the tool's test files from here (TOOL_TESTS samples); tests/pdf-sig-e2e.cjs and
// tests/pdf-sig-heavy.cjs use it too.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { runMaker } = require('./run-maker.cjs'); // a time limit and one more try (tests/run-maker.cjs)
const RES = path.join(__dirname, '..', 'research/pdf-signature-check');

function samples(heavy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-psc-e2e-'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  for (const f of fs.readdirSync(path.join(RES, 'samples'))) if (f.endsWith('.pdf')) fs.copyFileSync(path.join(RES, 'samples', f), path.join(dir, f));
  fs.mkdirSync(path.join(dir, 'extra'));
  for (const f of fs.readdirSync(path.join(RES, 'extra'))) if (f.endsWith('.pdf')) fs.copyFileSync(path.join(RES, 'extra', f), path.join(dir, 'extra', f));
  if (heavy) {
    const H = path.join(dir, 'heavy');
    fs.mkdirSync(H);
    runMaker('pdf-sig big', process.execPath, [path.join(RES, 'make_big.mjs'), path.join(H, 'big-90mib.pdf'), 'big', '90'], { clean: [path.join(H, 'big-90mib.pdf')] });
    runMaker('pdf-sig many', process.execPath, [path.join(RES, 'make_big.mjs'), path.join(H, 'signatures-101.pdf'), 'many', '100'], { clean: [path.join(H, 'signatures-101.pdf')] });
  }
  return dir;
}
module.exports = { samples };
