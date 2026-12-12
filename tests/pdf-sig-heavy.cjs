// PDF Signature Check: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// tests/pdf-sig-samples.cjs: a signed PDF of 90 MiB whose byte range covers it all, read and hashed by the tool's worker
// when chosen (the hashing counted in MB, with Stop); a small signed PDF for after; and a PDF with 101 signature
// dictionaries, over the 100 the page reads (said in the summary line, with the limit). (A file of its own, apart from
// tests/pdf-sig-e2e.cjs: the e2e table names it outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./pdf-sig-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  return {
    id: 'pdf-signature-check', kind: 'worker', big: [H('big-90mib.pdf')], done: '#psc-summary, #status.err',
    counted: /^Hashing the signed bytes: ([\d.]+) of ([\d.]+) MB$/,
    progress: '#psc-progress', stop: '#psc-stop', stoppedAt: '#status', stopped: /Stopped\. Choose the file again to check it\./,
    next: [path.join(dir, 's03-ecdsa-p256.pdf')], ready: '#psc-summary',
    over: [H('signatures-101.pdf')], limit: '100', overAt: '#psc-summary',
    slow: 4, gapSlow: 4,
    engineAt: '#status', engineSaid: /The worker of this page could not be started/, workerScript: '**/pdf-sig-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
