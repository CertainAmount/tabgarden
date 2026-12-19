// Convert Image: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// research/convert-image/make_samples.py --heavy: 1,500 small PNG photos (120 x 100 px, about 38 KB each), which the
// page's worker reads one by one when they are chosen (counted in files) with Stop; one small PNG for after; and a PNG
// of 12,000 x 10,000 px, 120 megapixels, over the 100 this page draws (said under the file before Convert). Convert
// writes the 1,500 pictures as JPG with its own counted line (file k of n), then the ZIP (counted in MB) (stages).
// No zipStop: Stop while converting keeps the pictures already done (a result link stays), which (7) of the shared
// measure would count as a fault. (A file of its own, apart from tests/image-convert-e2e.cjs: the e2e table names it
// outside the tool's section.)
const fs = require('fs'), path = require('path');
const { samples } = require('./image-convert-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const big = fs.readdirSync(path.join(dir, 'heavy')).filter((f) => /^h\d{4}\.png$/.test(f)).sort().map(H);
  return {
    id: 'convert-image', kind: 'worker', big, done: '#ci-ready, #ci-error',
    counted: /^Reading the pictures · file ([\d,]+) of ([\d,]+)/,
    progress: '#ci-progress', stop: '#ci-stop', stoppedAt: '#ci-error', stopped: /^Reading stopped\./,
    next: [H('h-small.png')], ready: '#ci-ready',
    over: [H('h-over.png')], limit: '100 megapixels', overAt: '#ci-plan',
    slow: 2, gapSlow: 4,
    stages: [['read', /^Reading the pictures · file ([\d,]+) of ([\d,]+)/], ['convert', /^Converting .* · file ([\d,]+) of ([\d,]+) · step/], ['zip', /^Putting the ZIP together · ([\d.]+) of ([\d.]+) MB/]],
    run: '#run', runDone: '#status.ok, #status.err',
    engineAt: '#ci-error', engineSaid: /The worker of this page could not be started/, workerScript: '**/image-convert-worker*', quiet: 120000, timeSaid: /sent no sign of progress for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
