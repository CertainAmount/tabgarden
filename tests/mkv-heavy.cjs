// MKV Default Track: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs), made by
// tests/mkv-make.mjs --heavy: 2,000 small files chosen at once (their track headers read one after another through
// pacer(), counted "file i of n"), one file of 1,001 tracks (over the 1,000 this page reads) and a small file for after.
// The Save step of many files (copies read back, then their ZIP with its count and Stop) is checked in
// tests/mkv-e2e.cjs: a change must be made with the rule's button first, which this measure's setup does not press.
// (A file of its own, apart from tests/mkv-e2e.cjs: the e2e table names it outside the tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path');
const { samples } = require('./mkv-samples.cjs');

function heavyCase() {
  const dir = samples(true), H = (f) => path.join(dir, 'heavy', f);
  const many = H('many'), big = fs.readdirSync(many).filter((f) => f.endsWith('.mkv')).sort().map((f) => path.join(many, f));
  return {
    id: 'mkv-default-track', kind: 'pacer', big, done: '#mkt-ready, #mkt-stopped',
    counted: /^Reading track headers: file ([\d,]+) of ([\d,]+): /, gap: big,
    progress: '#mkt-progress', stop: '#mkt-stop', stoppedAt: '#mkt-stopped', stopped: /^Reading stopped after/,
    next: [H('next.mkv')], ready: '#mkt-ready',
    over: [H('over-entries.mkv')], limit: '1,000', overAt: '#mkt-files .cx-err',
    slow: 4, gapSlow: 4,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
