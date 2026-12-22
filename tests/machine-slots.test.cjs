// tests/machine-slots.cjs with made-up work (no browser), in a temporary slots folder: never more holders than slots
// (counted by the holders themselves), weights, a holder killed outright (SIGKILL) frees its slot, a reused PID (same
// PID, other start time) frees it too, exit 75 at the wait limit, waits for load and free memory (made-up values),
// status, two checkouts at once, a run inside a held slot, a slots folder that cannot be used (e2e.cjs fails, does not
// pass), MACHINE_SLOTS=off, the hook in tests/paths.cjs for scripts that open Chromium, a live holder seen from another
// time zone and language, a total smaller than this run's in force, a made-up MACHINE_SLOT_HELD naming a live process
// that is not a parent, wait lines on MACHINE_SLOTS_SAY_FD, and research/_harness.cjs taking a slot for its browser.
//   node tests/machine-slots.test.cjs
'use strict';
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const CLI = path.join(__dirname, 'machine-slots.cjs'), PATHS = path.join(__dirname, 'paths.cjs');
const HARNESS = path.join(__dirname, '..', 'research', '_harness.cjs');
const { startOf } = require(CLI); // ps's start time in the one form the slots keep
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-machine-slots-test-'));
const SLOTS = path.join(tmp, 'slots');
// a clean environment: nothing of a slot this test may itself run inside, made-up load and memory unless a case says
const BASE = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MACHINE_SLOT|E2E_)/.test(k)));
const envOf = (extra = {}) => ({ ...BASE, MACHINE_SLOTS_DIR: SLOTS, MACHINE_SLOTS_POLL_MS: '20', MACHINE_SLOTS_TEST_LOAD: '0', MACHINE_SLOTS_TEST_FREE_MB: '999999', ...extra });
const started = [];
// a command under `run`, in its own process group (so the group can be killed whole)
const runIt = (args, extra, opts = {}) => {
  const p = spawn(process.execPath, [CLI, 'run', ...args], { env: envOf(extra), cwd: opts.cwd || tmp, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  started.push(p); let out = '', err = '';
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
  p.done = new Promise((res) => p.on('exit', (code, signal) => res({ code, signal, out, err })));
  return p;
};
const sync = (args, extra, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { env: envOf(extra), cwd: opts.cwd || tmp, encoding: 'utf8', timeout: 60000 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 10000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) return false; await wait(20); } return true; };
const slotFiles = () => (fs.existsSync(SLOTS) ? fs.readdirSync(SLOTS).filter((n) => /^slot-\d+$/.test(n)) : []);
const clearSlots = () => { for (const n of fs.existsSync(SLOTS) ? fs.readdirSync(SLOTS) : []) fs.rmSync(path.join(SLOTS, n), { force: true }); };
// a holder that counts how many holders are inside at once: it adds its mark (with its weight), sums the marks, waits, leaves
const LIVE = path.join(tmp, 'live'), COUNTS = path.join(tmp, 'counts.txt');
fs.mkdirSync(LIVE);
fs.writeFileSync(path.join(tmp, 'holder.cjs'), `const fs = require('fs'), path = require('path');
const [live, counts, w, ms] = process.argv.slice(2), me = path.join(live, process.pid + '-' + w);
fs.writeFileSync(me, '');
const sum = fs.readdirSync(live).reduce((a, n) => a + +n.split('-')[1], 0);
fs.appendFileSync(counts, sum + '\\n');
setTimeout(() => { fs.unlinkSync(me); }, +ms);
`);
const holder = (w = 1, ms = 300) => ['--', process.execPath, path.join(tmp, 'holder.cjs'), LIVE, COUNTS, String(w), String(ms)];
const maxCount = () => Math.max(...fs.readFileSync(COUNTS, 'utf8').trim().split('\n').map(Number));
let n = 0; const said = [];

(async () => {
  try {
    { // 10 at once, 3 slots: never more than 3 inside, and all 10 ran
      fs.rmSync(COUNTS, { force: true });
      const ps = Array.from({ length: 10 }, () => runIt(['--weight', '1', ...holder(1, 300)], { MACHINE_SLOTS_TOTAL: '3' }));
      const rs = await Promise.all(ps.map((p) => p.done));
      assert.deepEqual(rs.map((r) => r.code), Array(10).fill(0), rs.map((r) => r.err).join(''));
      const c = fs.readFileSync(COUNTS, 'utf8').trim().split('\n');
      assert.equal(c.length, 10); assert.ok(maxCount() <= 3, `at most 3 at once, counted ${maxCount()}`); assert.ok(maxCount() >= 2, `slots were shared, counted ${maxCount()}`);
      assert.deepEqual(slotFiles(), [], 'all slots given back');
      said.push(`10 at once on 3 slots: at most ${maxCount()} inside`); n++;
    }
    { // weights: 6 of weight 2 on 5 slots -> at most 2 inside (weight 4)
      fs.rmSync(COUNTS, { force: true });
      const rs = await Promise.all(Array.from({ length: 6 }, () => runIt(['--weight', '2', ...holder(2, 200)], { MACHINE_SLOTS_TOTAL: '5' }).done));
      assert.deepEqual(rs.map((r) => r.code), Array(6).fill(0), rs.map((r) => r.err).join(''));
      assert.ok(maxCount() <= 4, `weight inside at most 4 of 5, counted ${maxCount()}`);
      assert.equal(sync(['run', '--weight', '6', '--', 'true'], { MACHINE_SLOTS_TOTAL: '5' }).status, 1, 'a weight over all slots is refused');
      said.push(`weight 2 on 5 slots: at most ${maxCount()} inside`); n++;
    }
    { // a holder killed outright (SIGKILL, with what it ran): the next taker gets its slot
      const p = runIt(['--', 'sleep', '30'], { MACHINE_SLOTS_TOTAL: '1' });
      assert.ok(await until(() => slotFiles().length === 1), 'the holder took its slot');
      process.kill(-p.pid, 'SIGKILL'); await p.done;
      assert.equal(slotFiles().length, 1, 'the slot file is still there after SIGKILL');
      const t0 = Date.now(), r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '10' });
      assert.equal(r.status, 0, r.stderr); assert.ok(Date.now() - t0 < 5000, 'took the dead holder\'s slot at once');
      assert.deepEqual(slotFiles(), []); n++;
    }
    { // a reused PID: a live PID (this test) with another start time is cleared; with its own start time it is kept
      fs.mkdirSync(SLOTS, { recursive: true });
      const write = (start) => fs.writeFileSync(path.join(SLOTS, 'slot-0'), JSON.stringify({ id: 'x', pid: process.pid, start, tree: '/elsewhere/vl-other', kind: 'e2e-job', weight: 1, at: new Date().toISOString() }));
      write('Thu Jan  1 00:00:00 1970');
      let r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '5' });
      assert.equal(r.status, 0, 'same PID, other start time: cleared ' + r.stderr);
      // the same file with this process's real start time: a live holder, kept; the wait ends with 75 and says who holds it
      write(startOf(process.pid));
      r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '0.6', MACHINE_SLOTS_SAY_S: '0.2' });
      assert.equal(r.status, 75, 'wait limit: exit 75 ' + r.stderr);
      assert.ok(/^machine slots: waiting \d+s for 1 slot \(1 of 1 slots held\); held: vl-other e2e-job \d+s \(pid \d+\)$/m.test(r.stderr), r.stderr);
      assert.ok(/^machine slots: no slot after 1s of waiting .*nothing was run/m.test(r.stderr), r.stderr);
      // status names the holder; clear-dead keeps a live one
      const s = sync(['status'], { MACHINE_SLOTS_TOTAL: '1' });
      assert.equal(s.status, 0); assert.ok(/^machine slots: 1 of 1 held \(folder .*\); load 0\.0 \(waits over \d+\), free [\d.]+ GB \(waits under 2 GB\)\n {2}slot-0 {2}e2e-job {2}pid \d+ {2}\d+s {2}\/elsewhere\/vl-other$/.test(s.stdout.trim()), s.stdout);
      assert.ok(/cleared 0 /.test(sync(['clear-dead']).stdout)); assert.equal(slotFiles().length, 1);
      clearSlots(); n++;
    }
    { // load and free memory: a free slot is not taken while either is past its limit (made-up values)
      for (const [extra, re] of [[{ MACHINE_SLOTS_TEST_LOAD: '999' }, /\(load 999\.0 > \d+ \(2 x \d+ cores\)\)/], [{ MACHINE_SLOTS_TEST_FREE_MB: '1000' }, /\(free memory 1\.0 GB < 2 GB\)/]]) {
        const r = sync(['run', '--', 'true'], { ...extra, MACHINE_SLOTS_WAIT_S: '0.5', MACHINE_SLOTS_SAY_S: '0.1' });
        assert.equal(r.status, 75, r.stderr); assert.ok(re.test(r.stderr), r.stderr); assert.deepEqual(slotFiles(), []);
      }
      // the load drops while it waits: it goes on
      const p = runIt(['--', 'true'], { MACHINE_SLOTS_TEST_LOAD: '999', MACHINE_SLOTS_WAIT_S: '30' });
      await wait(300); assert.equal(p.exitCode, null, 'still waiting');
      n++; p.kill('SIGKILL'); await p.done;
    }
    { // status while a command runs; two checkouts take from the same slots, one at a time on 1 slot
      fs.rmSync(COUNTS, { force: true });
      const trees = ['vl-a', 'vl-b'].map((t) => { const d = path.join(tmp, t); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; });
      const ps = []; for (let i = 0; i < 3; i++) for (const d of trees) ps.push(runIt(holder(1, 250), { MACHINE_SLOTS_TOTAL: '1' }, { cwd: d }));
      assert.ok(await until(() => slotFiles().length === 1));
      const st = sync(['status'], { MACHINE_SLOTS_TOTAL: '1' }).stdout;
      assert.ok(/^ {2}slot-0 {2}run {2}pid \d+ {2}\d+s {2}\S+\/vl-[ab]$/m.test(st), st);
      const rs = await Promise.all(ps.map((p) => p.done));
      assert.deepEqual(rs.map((r) => r.code), Array(6).fill(0)); assert.equal(maxCount(), 1, 'one at a time across the two checkouts');
      n++;
    }
    { // a run inside a held slot does not take another (it would wait for its own parent): 1 slot, nested, done
      const r = sync(['run', '--', process.execPath, CLI, 'run', '--', process.execPath, CLI, 'status'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '3' });
      assert.equal(r.status, 0, r.stderr); assert.ok(/1 of 1 held/.test(r.stdout), r.stdout);
      // a made-up MACHINE_SLOT_HELD (not a parent's) does not count
      const fake = JSON.stringify({ pid: 1, start: 'x', dir: SLOTS });
      fs.mkdirSync(SLOTS, { recursive: true });
      fs.writeFileSync(path.join(SLOTS, 'slot-0'), JSON.stringify({ id: 'y', pid: process.pid, start: startOf(process.pid), tree: tmp, kind: 'x', weight: 1, at: new Date().toISOString() }));
      assert.equal(sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '0.3', MACHINE_SLOT_HELD: fake }).status, 75);
      clearSlots(); n++;
    }
    { // a slots folder that cannot be used: the command does not run; e2e.cjs (one process and jobs) fails with a sentence
      const bad = path.join(tmp, 'a-file'); fs.writeFileSync(bad, '');
      const r = sync(['run', '--', 'touch', path.join(tmp, 'ran')], { MACHINE_SLOTS_DIR: bad });
      assert.equal(r.status, 1); assert.ok(/^machine slots: cannot make the slots folder /m.test(r.stderr), r.stderr); assert.ok(!fs.existsSync(path.join(tmp, 'ran')));
      for (const jobs of ['1', '2']) {
        const e = spawnSync(process.execPath, [path.join(__dirname, 'e2e.cjs')], { env: envOf({ MACHINE_SLOTS_DIR: bad, E2E_JOBS: jobs, E2E_SCOPE: 'pages' }), encoding: 'utf8', timeout: 60000 });
        assert.equal(e.status, 1, `E2E_JOBS=${jobs}: ${e.stdout}${e.stderr}`); assert.ok(/^E2E FAIL: machine slots: cannot make the slots folder /m.test(e.stderr), e.stderr); assert.ok(!/^E2E OK$/m.test(e.stdout));
      }
      // a bad setting fails too
      assert.equal(sync(['run', '--', 'true'], { MACHINE_SLOTS: 'maybe' }).status, 1);
      assert.equal(sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: 'six' }).status, 1);
      // MACHINE_SLOTS=off: runs without slots (the folder is not even looked at), and says so
      const off = sync(['run', '--', 'touch', path.join(tmp, 'ran')], { MACHINE_SLOTS_DIR: bad, MACHINE_SLOTS: 'off' });
      assert.equal(off.status, 0, off.stderr); assert.ok(fs.existsSync(path.join(tmp, 'ran')));
      const said1 = spawnSync(process.execPath, ['-e', `process.stdout.write(require(${JSON.stringify(CLI)}).said())`], { env: envOf({ MACHINE_SLOTS: 'off' }), encoding: 'utf8' }).stdout;
      assert.equal(said1, ' · slots: off');
      n++;
    }
    { // tests/paths.cjs: a script that opens Chromium (its source calls chromium.launch) holds a slot from the start;
      // other scripts do not take one
      const probe = `require(${JSON.stringify(PATHS)}); process.stdout.write(String(require(${JSON.stringify(CLI)}).readSlots({ dir: process.env.MACHINE_SLOTS_DIR }).length));`;
      fs.writeFileSync(path.join(tmp, 'opens.cjs'), probe + '\n// then: chromium.launch(…)\n');
      fs.writeFileSync(path.join(tmp, 'plain.cjs'), probe + '\n');
      for (const [f, want] of [['opens.cjs', '1'], ['plain.cjs', '0']]) {
        const r = spawnSync(process.execPath, [path.join(tmp, f)], { env: envOf({ MACHINE_SLOTS_TOTAL: '2' }), encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, want, f);
      }
      assert.deepEqual(slotFiles(), [], 'given back at exit');
      n++;
    }
    { // a live holder started in one time zone and language, seen by takers in others (ps writes the start time in the
      // caller's TZ and LC_ALL): they wait (75), they do not clear it as a reused PID. The same holder's real PID and
      // start time as a made-up MACHINE_SLOT_HELD: it is not a parent of the taker, so the taker still waits
      const h = runIt(['--', 'sleep', '30'], { MACHINE_SLOTS_TOTAL: '1', TZ: 'Asia/Seoul', LC_ALL: 'en_US.UTF-8' });
      assert.ok(await until(() => slotFiles().length === 1), 'the holder took its slot');
      for (const env of [{ TZ: 'UTC' }, { TZ: 'America/New_York', LC_ALL: 'ko_KR.UTF-8' }]) {
        const r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '0.5', ...env });
        assert.equal(r.status, 75, `${JSON.stringify(env)}: a live holder in another time zone or language must be waited for: ${r.stderr}`);
        assert.equal(slotFiles().length, 1, 'the holder\'s slot is still there');
      }
      const rec = JSON.parse(fs.readFileSync(path.join(SLOTS, slotFiles()[0]), 'utf8'));
      assert.ok(rec.pid !== process.pid && rec.start === startOf(rec.pid), 'a live holder that is not this test');
      const r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '0.5', MACHINE_SLOT_HELD: JSON.stringify({ pid: rec.pid, start: rec.start, dir: SLOTS }) });
      assert.equal(r.status, 75, 'a live holder named in MACHINE_SLOT_HELD that is not a parent covers nothing: ' + r.stderr);
      process.kill(-h.pid, 'SIGKILL'); await h.done; clearSlots();
      said.push('a holder in another TZ/LC_ALL is waited for'); n++;
    }
    { // totals: a holder that took 2 slots with MACHINE_SLOTS_TOTAL=2; a run with 6 follows the 2 in force and waits
      const h = runIt(['--weight', '2', '--', 'sleep', '30'], { MACHINE_SLOTS_TOTAL: '2' });
      assert.ok(await until(() => slotFiles().length === 2), 'the holder took 2 slots');
      const r = sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '6', MACHINE_SLOTS_WAIT_S: '0.5', MACHINE_SLOTS_SAY_S: '0.1' });
      assert.equal(r.status, 75, 'a larger total does not get past the holders of a smaller one: ' + r.stderr);
      assert.ok(/\(2 of 2 slots held \(a holder's MACHINE_SLOTS_TOTAL=2 is in force; this run's is 6\)\)/.test(r.stderr), r.stderr);
      process.kill(-h.pid, 'SIGKILL'); await h.done;
      assert.equal(sync(['run', '--', 'true'], { MACHINE_SLOTS_TOTAL: '6', MACHINE_SLOTS_WAIT_S: '30' }).status, 0, 'the holder gone: 6 again');
      // a total, a folder or made-up load not the default: named in the e2e's last line (deploy.sh copies it)
      const saidOf = (extra) => spawnSync(process.execPath, ['-e', `process.stdout.write(require(${JSON.stringify(CLI)}).said())`], { env: { ...BASE, ...extra }, encoding: 'utf8' }).stdout;
      assert.ok(/^ · slots: on, 64 total \(MACHINE_SLOTS_TOTAL; default \d+\), folder .*, test values \(MACHINE_SLOTS_TEST_LOAD\/_FREE_MB\)$/.test(saidOf({ MACHINE_SLOTS_TOTAL: '64', MACHINE_SLOTS_DIR: SLOTS, MACHINE_SLOTS_TEST_LOAD: '0' })), 'said() names what is not the default');
      assert.ok(/^ · slots: on, \d+ total$/.test(saidOf({})), 'said() with defaults: ' + saidOf({}));
      clearSlots(); n++;
    }
    { // wait lines: every one to stderr, every second one also to MACHINE_SLOTS_SAY_FD (a deploy's screen)
      fs.mkdirSync(SLOTS, { recursive: true });
      fs.writeFileSync(path.join(SLOTS, 'slot-0'), JSON.stringify({ id: 'z', pid: process.pid, start: startOf(process.pid), tree: tmp, kind: 'x', weight: 1, at: new Date().toISOString() }));
      const r = spawnSync(process.execPath, [CLI, 'run', '--', 'true'], { env: envOf({ MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_WAIT_S: '6', MACHINE_SLOTS_SAY_S: '0.1', MACHINE_SLOTS_SAY_FD: '3' }), cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'], timeout: 60000 });
      const waits = (t) => t.split('\n').filter((l) => /^machine slots: waiting /.test(l));
      const log = waits(r.stderr), screen = waits(r.output[3]);
      assert.equal(r.status, 75, r.stderr); assert.ok(log.length >= 4, `stderr wait lines: ${log.length}`);
      assert.ok(screen.length >= 2 && screen.length <= Math.ceil(log.length / 2), `fd 3 wait lines ${screen.length}, stderr ${log.length}`);
      assert.ok(screen.every((l) => log.includes(l)), 'the same lines');
      assert.equal(sync(['run', '--', 'true'], { MACHINE_SLOTS_SAY_FD: '1' }).status, 1, 'MACHINE_SLOTS_SAY_FD 0-2 refused');
      clearSlots(); n++;
    }
    { // research/_harness.cjs: open() takes a slot before the browser and close() gives it back; a script that holds one
      // already (tests/paths.cjs) does not take a second; a copy of the harness without tests/ next to it takes none.
      // A stand-in for playwright-core (PW_CORE): no browser (a context with addInitScript() and route(), for the ad block of tests/ad-block.cjs)
      const fakePw = path.join(tmp, 'fake-pw.cjs');
      fs.writeFileSync(fakePw, `const page = { goto: async () => {} }; exports.chromium = { launch: async () => ({ newContext: async () => ({ addInitScript: async () => {}, route: async () => {}, newPage: async () => page }), newPage: async () => page, version: () => 'fake', close: async () => {} }) };\n`);
      const count = `require(${JSON.stringify(CLI)}).readSlots({ dir: process.env.MACHINE_SLOTS_DIR }).length`;
      const script = (harness, pre = '') => `${pre}const h = require(${JSON.stringify(harness)});
(async () => { const a = ${count}; const o = await h.open(); const b = ${count}; await o.close(); process.stdout.write([a, b, ${count}].join(' ')); })();\n`;
      const copy = path.join(tmp, 'alone', 'research'); fs.mkdirSync(copy, { recursive: true }); fs.copyFileSync(HARNESS, path.join(copy, '_harness.cjs'));
      for (const [name, src, want] of [
        ['measure.cjs', script(HARNESS), '0 1 0'],
        ['opens.cjs', script(HARNESS, `require(${JSON.stringify(PATHS)}); // chromium.launch(\n`), '1 1 1'],
        ['copy.cjs', script(path.join(copy, '_harness.cjs')), '0 0 0'],
      ]) {
        fs.writeFileSync(path.join(tmp, name), src);
        const r = spawnSync(process.execPath, [path.join(tmp, name)], { env: envOf({ MACHINE_SLOTS_TOTAL: '2', PW_CORE: fakePw }), encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, name + ': ' + r.stderr); assert.equal(r.stdout, want, name + ' slots before open, while open, after close');
      }
      assert.deepEqual(slotFiles(), [], 'given back');
      n++;
    }
    console.log(`machine-slots: ${n} cases ok (${said.join('; ')}; SIGKILL and a reused PID free a slot; exit 75 at the wait limit; load and memory waits; status; two checkouts; nested run; unusable folder fails e2e.cjs; off; paths.cjs hook; a smaller total in force; a live non-parent in MACHINE_SLOT_HELD; wait lines on MACHINE_SLOTS_SAY_FD; research/_harness.cjs)`);
  } finally {
    for (const p of started) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
