// Photo Date from Filename: the inputs of the shared heavy-file measure (TOOL_TESTS heavy.big, tests/heavy-e2e.cjs),
// from research/add-photo-date-from-filename/make_samples.py: 600 photos of about 100 KB named in the WhatsApp form (a
// batch the size of a chat's media folder, 59 MB: the ZIP step lasts a while), one photo for after, and one whose blocks
// before the picture pass the 16 MiB this tool reads there; the three steps of a whole run (read, write, ZIP). (A file of its own, apart from tests/add-photo-date-from-filename-e2e.cjs: the e2e table names it outside the
// tool's section.)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const RES = path.join(__dirname, '..', 'research/add-photo-date-from-filename');

function heavyCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pfn-heavy-')), many = path.join(dir, 'many'), over = path.join(dir, 'over');
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  fs.mkdirSync(many); fs.mkdirSync(over);
  const src = fs.readFileSync(path.join(dir, 'IMG-20230514-WA0007.jpg'));
  const big = [];
  // a comment segment holds at most 65,533 bytes: two of 50,000 make each photo about 100 KB
  const com50 = Buffer.concat([Buffer.from([0xff, 0xfe, (50002 >> 8) & 255, 50002 & 255]), Buffer.alloc(50000, 0x62)]);
  const fat = Buffer.concat([src.subarray(0, 2), com50, com50, src.subarray(2)]);
  for (let i = 1; i <= 600; i++) { const p = path.join(many, `IMG-20230514-WA${String(i).padStart(4, '0')}.jpg`); fs.writeFileSync(p, fat); big.push(p); }
  // 270 comment segments of 65,000 bytes (17.6 MB) before the picture data: past the 16 MiB read there
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, (65002 >> 8) & 255, 65002 & 255]), Buffer.alloc(65000, 0x61)]);
  fs.writeFileSync(path.join(over, 'IMG-20230514-WA0099.jpg'), Buffer.concat([src.subarray(0, 2), ...Array(270).fill(com), src.subarray(2)]));
  return {
    id: 'add-photo-date-from-filename', kind: 'worker', big, done: '#pfn-counts, #pfn-view .cx-err',
    counted: /^Reading file ([\d,]+) of ([\d,]+): /,
    progress: '#pfn-progress', stop: '#pfn-stop', stoppedAt: '#pfn-view .cx-err', stopped: /^Stopped\. Nothing was saved\./,
    next: [path.join(dir, 'IMG_20230514_210312.jpg')], ready: '#pfn-counts',
    over: [path.join(over, 'IMG-20230514-WA0099.jpg')], limit: '16 MiB', overAt: '#pfn-rows',
    stages: [['read', /^Reading file ([\d,]+) of ([\d,]+): /], ['write', /^Writing file ([\d,]+) of ([\d,]+): /], ['zip', /^Making the ZIP: ([\d.,]+) of ([\d.,]+) MiB$/]],
    run: '#run', runDone: '#status.ok, #status.err', zipStop: ['#status', /Stopped while making the ZIP\. Nothing was saved\./],
    slow: 2, gapSlow: 4,
    engineAt: '#pfn-view .cx-err', engineSaid: /could not start/, workerScript: '**/name-dates-worker*', quiet: 120000, timeSaid: /no answer for 2 minutes/,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { heavyCase };
