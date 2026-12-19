// tests/e2e-jobs.cjs with made-up jobs (no browser): the parent's exit code and last lines, a failed section, sections
// skipped by the scope, the end of every process of a job (its process group) when the parent gets SIGTERM or is
// killed outright, a job that ends early gives its machine slot back while another job still runs, a slots folder
// that breaks while a job waits for a slot (a failure with a sentence that stops the other jobs), and E2E_JOBS values
// refused before anything starts; the no-progress watch (a job silent in a section past E2E_STALL_SECS, a job that never
// reaches its first section while the others run every unit, E2E_IDLE_SECS) and second tries of test-file makers in the
// log.   node tests/e2e-jobs.test.cjs
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { spawn, spawnSync, execFileSync } = require('child_process');
const JOBS = path.join(__dirname, 'e2e-jobs.cjs'), ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-e2e-jobs-test-'));
const MARK = String(900000 + (process.pid % 90000)); // the made-up jobs' long sleeps carry this number: found and counted by it
const NAMES = ['a', 'b', 'c', 'd', 'e', 'f'];
// a made-up e2e.cjs: the SECTIONS table the parent reads, and a job that answers like e2e.cjs (FAKE: ok | fail | sleep |
// cut | long-a: section a takes 6 s, the others none | stall-2: job 2 never ends its first section, the others take
// 0.5 s a section | stall-1: the job stuck in section c (E2E_JOBS=1) | stuck-start-2: job 2 never says hello, the others take 0.5 s a section | slow: 1 s a section |
// retry-line: a line of a maker's second try, as tests/run-maker.cjs writes it)
fs.writeFileSync(path.join(dir, 'fake.cjs'), `
const SECTIONS = [ // SECTIONS-BEGIN
${NAMES.map((n) => `  { name: '${n}', tools: ['@pages'], run: x },`).join('\n')}
]; // SECTIONS-END
function x() {}
const job = require(${JSON.stringify(JOBS)}).child();
const { spawnSync } = require('child_process');
(async () => {
  const two = process.env.E2E_JOB === '2';
  if (process.env.FAKE === 'stuck-start-2' && two) spawnSync('sleep', [${JSON.stringify(MARK)}]); // stuck before its first section
  job.hello(process.env.FAKE_PICKED ? process.env.FAKE_PICKED.split(',') : ${JSON.stringify(NAMES)}); // (a part run picks fewer)
  for (let u = await job.next(); u; u = await job.next()) for (const name of u) {
    const mode = process.env.FAKE;
    if (mode === 'fail' && name === 'c') { await job.end({ ok: false, section: 'c', message: 'section c: made-up failure' }); process.exit(1); }
    if (mode === 'sleep') spawnSync('sleep', [${JSON.stringify(MARK)}]);       // a synchronous call that outlives a SIGTERM
    if (mode === 'long-a' && name === 'a') spawnSync('sleep', ['6']);
    if (mode === 'stall-2' && two) spawnSync('sleep', [${JSON.stringify(MARK)}]);   // stuck inside a section
    if (mode === 'stall-1' && name === 'c') spawnSync('sleep', [${JSON.stringify(MARK)}]); // the only job, stuck in c
    if (mode === 'stall-2' || mode === 'stuck-start-2') spawnSync('sleep', ['0.5']);
    if (mode === 'slow') spawnSync('sleep', ['1']);
    if (mode === 'retry-line' && name === 'a') require('fs').appendFileSync(process.env.E2E_MAKER_RETRIES, 'samples: made-up maker gave no answer; ran it once more\\n');
    job.section(name, 0.1, [name + ': ok'], mode === 'cut' && name === 'b');
  }
  await job.end({ ok: true, copyPagesRuns: { 'merge-pdf': 1, 'split-pdf': 1, 'organize-pdf': 1 }, copyPagesWatched: 3, pageDebts: null });
})();
`);
fs.writeFileSync(path.join(dir, 'parent.cjs'), `
require(${JSON.stringify(JOBS)}).main({ file: ${JSON.stringify(path.join(dir, 'fake.cjs'))}, fixtures: async () => {},
  chromium: { launch: async () => ({ close: async () => {} }) }, chromeBin: '', ROOT: ${JSON.stringify(ROOT)} });
`);
const run = (env) => spawnSync(process.execPath, [path.join(dir, 'parent.cjs')], { encoding: 'utf8', env: { ...ENV, E2E_SCOPE: 'full', E2E_JOBS: '3', ...env }, timeout: 60000 });
const sleepers = () => { const o = spawnSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout; return o.split('\n').filter((l) => new RegExp(`\\bsleep ${MARK}$`).test(l.trim())).length; };
// a clean environment for the runs below (this test also runs inside an e2e job, which has E2E_CHILD and the like)
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(E2E_|FAKE$|MACHINE_SLOT)/.test(k)));
// machine slots in a folder of this test, with made-up load and memory (tests/machine-slots.cjs; its own test covers them)
Object.assign(ENV, { MACHINE_SLOTS_DIR: path.join(dir, 'slots'), MACHINE_SLOTS_POLL_MS: '20', MACHINE_SLOTS_TEST_LOAD: '0', MACHINE_SLOTS_TEST_FREE_MB: '999999' });
const lines = (o) => o.trim().split('\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
(async () => {
  try {
    { const r = run({ FAKE: 'ok' }); const l = lines(r.stdout);
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(l.includes('E2E OK')); assert.ok(/^E2E SCOPE full · ran 6: a b c d e f · skipped 0: - · jobs 3 · total /.test(l.at(-1)), l.at(-1)); n++; }
    { // one machine slot for E2E_JOBS=3: one job gets it and runs every section, the others never start
      const r = run({ FAKE: 'ok', MACHINE_SLOTS_TOTAL: '1' }); const l = lines(r.stdout);
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(/ · total [\d.]+ min · slots: on, 1 total \(MACHINE_SLOTS_TOTAL; default \d+\), folder .*, test values \(MACHINE_SLOTS_TEST_LOAD\/_FREE_MB\)$/.test(l.at(-1)), l.at(-1));
      const jobsSeen = new Set(l.filter((x) => /^section /.test(x)).map((x) => /\(job (\d+)/.exec(x)[1]));
      assert.deepEqual([...jobsSeen], ['1'], l.join('\n')); assert.equal(fs.readdirSync(path.join(dir, 'slots')).filter((f) => f.startsWith('slot-')).length, 0, 'slots given back'); n++; }
    { const r = run({ FAKE: 'fail' });
      assert.equal(r.status, 1); assert.ok(/^E2E FAIL: section c: made-up failure$/m.test(r.stderr), r.stderr); assert.ok(/^failed section: c \(job \d/m.test(r.stderr)); assert.ok(!/^E2E OK$/m.test(r.stdout)); n++; }
    { // a part run (E2E_SCOPE=only:…, 2026-12-13): only those sections, its own last line (never "E2E OK"), exit 0
      const r = run({ FAKE: 'ok', E2E_SCOPE: 'only:d,b', FAKE_PICKED: 'b,d' }); const l = lines(r.stdout);
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(l.includes('E2E PART OK (only: d,b) — not a gate') && !l.includes('E2E OK'), r.stdout);
      assert.ok(/^E2E SCOPE only:d,b · ran 2: b d · skipped 4: a c e f · jobs 3 · total /.test(l.at(-1)), l.at(-1)); n++;
      // an unknown name: refused before the test files and any job, with the known sections
      const u = run({ FAKE: 'ok', E2E_SCOPE: 'only:b,zz' });
      assert.equal(u.status, 1); assert.ok(/^E2E FAIL: E2E_SCOPE=only:b,zz: not sections: zz; nothing run$/m.test(u.stderr) && /^sections: a b c d e f$/m.test(u.stderr), u.stderr);
      assert.ok(!/setup \(test files\)|^section /m.test(u.stdout), u.stdout); n++;
      // every picked section cut by ;tools: is not a pass
      const c = run({ FAKE: 'cut', E2E_SCOPE: 'only:b', FAKE_PICKED: 'b' });
      assert.equal(c.status, 1, c.stdout); assert.ok(/nothing ran/.test(c.stderr) && !/^E2E (PART )?OK/m.test(c.stdout), c.stderr); n++; }
    { // the no-progress watch: job 2 silent inside a section past E2E_STALL_SECS=2 -> the run fails naming job 2, the unit
      // and its processes (the made-up sleep), and no process of the jobs is left; without the watch the run would wait
      // for the sleep (about 10 days) and this spawnSync would end at its 60 s
      const r = run({ FAKE: 'stall-2', E2E_STALL_SECS: '2' });
      assert.equal(r.status, 1, `status ${r.status} signal ${r.signal}: ${r.stdout}${r.stderr}`);
      assert.ok(/^E2E FAIL: job 2: nothing from it for \d+ s \(limit E2E_STALL_SECS=2\), in [a-f]; its processes are listed above under "processes of job 2"$/m.test(r.stderr), `no watch sentence (status ${r.status}, signal ${r.signal}, error ${r.error && r.error.code}): ${r.stdout.slice(-1500)}${r.stderr}`);
      assert.ok(/^processes of job 2 \(no progress\):$/m.test(r.stdout) && new RegExp(`^  pid \\d+ \\(parent \\d+\\): sleep ${MARK}$`, 'm').test(r.stdout), r.stdout);
      assert.ok(/^failed section: [a-f] \(job 2, /m.test(r.stderr) && !/^E2E OK$/m.test(r.stdout), r.stderr);
      assert.equal(sleepers(), 0, 'the stuck job\'s sleep was ended'); n++; }
    { // job 2 never reaches its first section (deploy 120): the other jobs run all 6, then E2E_IDLE_SECS=1 later the run fails
      const r = run({ FAKE: 'stuck-start-2', E2E_IDLE_SECS: '1' }); const l = lines(r.stdout);
      assert.equal(r.status, 1, `status ${r.status} signal ${r.signal}: ${r.stdout}${r.stderr}`);
      assert.ok(/^E2E FAIL: job 2: no section reported while the other jobs ran every unit \(they ended \d+ s ago, limit E2E_IDLE_SECS=1\); its processes are listed above under "processes of job 2"$/m.test(r.stderr), `no watch sentence (status ${r.status}, signal ${r.signal}, error ${r.error && r.error.code}): ${r.stdout.slice(-1500)}${r.stderr}`);
      assert.ok(new RegExp(`^  pid \\d+ \\(parent \\d+\\): sleep ${MARK}$`, 'm').test(r.stdout), r.stdout);
      assert.ok(/ · ran 6: a b c d e f · /.test(l.at(-1)) && !/^section .*\(job 2,/m.test(r.stdout), r.stdout);
      assert.equal(sleepers(), 0, 'the stuck job\'s sleep was ended'); n++; }
    { // E2E_JOBS=1 (2026-12-19): the one job is watched as well — stuck in section c past E2E_STALL_SECS=2, the run fails
      // naming job 1, section c and its sleep, after a and b were reported; and tests/e2e.cjs hands E2E_JOBS=1 to the same
      // parent (no "n > 1" door back to one unwatched process)
      const r = run({ FAKE: 'stall-1', E2E_STALL_SECS: '2', E2E_JOBS: '1' });
      assert.equal(r.status, 1, `status ${r.status} signal ${r.signal}: ${r.stdout}${r.stderr}`);
      assert.ok(/^E2E FAIL: job 1: nothing from it for \d+ s \(limit E2E_STALL_SECS=2\), in c; its processes are listed above under "processes of job 1"$/m.test(r.stderr), r.stdout.slice(-1500) + r.stderr);
      assert.ok(new RegExp(`^  pid \\d+ \\(parent \\d+\\): sleep ${MARK}$`, 'm').test(r.stdout) && /^section a: .*\(job 1, /m.test(r.stdout) && /^section b: .*\(job 1, /m.test(r.stdout), r.stdout);
      assert.equal(sleepers(), 0, 'the stuck job\'s sleep was ended');
      const e2e = fs.readFileSync(path.join(__dirname, 'e2e.cjs'), 'utf8').split('\n');
      const at = e2e.findIndex((l) => /return void JOBS\.main\(/.test(l));
      assert.ok(at > 0 && /^  return void JOBS\.main\(/.test(e2e[at]) && /^if \(JOBS\) \{$/.test(e2e[at - 2]) && /^  try \{ JOBS\.jobsAsked\(\); \}/.test(e2e[at - 1]), 'tests/e2e.cjs: every E2E_JOBS value goes to JOBS.main (lines ' + e2e.slice(at - 2, at + 1).join(' / ') + ')');
      n++; }
    { // jobs that report a section every second pass under E2E_STALL_SECS=4 (the watch counts from the last message)
      const r = run({ FAKE: 'slow', E2E_STALL_SECS: '4', E2E_JOBS: '2' });
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(lines(r.stdout).includes('E2E OK')); n++; }
    for (const [k, v] of [['E2E_STALL_SECS', '0'], ['E2E_STALL_SECS', 'x'], ['E2E_IDLE_SECS', '']]) { // refused before any job
      const r = run({ FAKE: 'ok', [k]: v });
      assert.equal(r.status, 1, r.stdout + r.stderr); assert.ok(new RegExp(`^E2E FAIL: ${k}=.*use a number of seconds over 0`, 'm').test(r.stderr), r.stderr); assert.ok(!/^section /m.test(r.stdout)); n++; }
    { // a second try of a test-file maker inside a job (tests/run-maker.cjs writes E2E_MAKER_RETRIES) is in the parent's log
      const r = run({ FAKE: 'retry-line' });
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(/^samples: made-up maker gave no answer; ran it once more \(in a job\)$/m.test(r.stdout), r.stdout); n++; }
    { const r = run({ FAKE: 'cut' }); const l = lines(r.stdout);
      assert.equal(r.status, 0, r.stderr); assert.ok(/ · ran 5: a c d e f · skipped 1: b · /.test(l.at(-1)), l.at(-1)); assert.ok(/^section b: skipped by the scope/m.test(r.stdout)); n++; }
    for (const [how, sig] of [['SIGTERM to the parent', 'SIGTERM'], ['the parent killed (SIGKILL)', 'SIGKILL']]) {
      const p = spawn(process.execPath, [path.join(dir, 'parent.cjs')], { env: { ...ENV, E2E_SCOPE: 'full', E2E_JOBS: '3', FAKE: 'sleep' }, stdio: 'ignore' });
      for (let t = 0; t < 100 && sleepers() < 3; t++) await wait(100);
      assert.equal(sleepers(), 3, how + ': three jobs inside their synchronous call');
      p.kill(sig);
      let left = 3; for (let t = 0; t < 120 && (left = sleepers()) > 0; t++) await wait(100);
      assert.equal(left, 0, `${how}: processes of the jobs left after 12 s`); n++;
    }
    const SLOTS = path.join(dir, 'slots'), slotCount = () => (fs.existsSync(SLOTS) && fs.statSync(SLOTS).isDirectory() ? fs.readdirSync(SLOTS).filter((f) => /^slot-\d+$/.test(f)).length : -1);
    const until = async (f, ms) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) return false; await wait(20); } return true; };
    const start = (env) => { const p = spawn(process.execPath, [path.join(dir, 'parent.cjs')], { env: { ...ENV, E2E_SCOPE: 'full', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
      p.done = new Promise((res) => p.on('exit', (code) => res({ code, out, err }))); return p; };
    { // a job that is done gives its slot back at once: 2 jobs on 2 slots, one 6 s in section a, the other done with
      // b-f; while a still runs, another run on this machine gets the freed slot
      const p = start({ FAKE: 'long-a', E2E_JOBS: '2', MACHINE_SLOTS_TOTAL: '2' });
      assert.ok(await until(() => slotCount() === 2, 10000), 'both jobs hold a slot');
      assert.ok(await until(() => slotCount() === 1, 3000), 'the job that was done gave its slot back while section a still ran');
      const o = spawnSync(process.execPath, [path.join(__dirname, 'machine-slots.cjs'), 'run', '--', 'true'], { env: { ...ENV, MACHINE_SLOTS_TOTAL: '2', MACHINE_SLOTS_WAIT_S: '1' }, encoding: 'utf8' });
      assert.equal(o.status, 0, 'another run got the freed slot: ' + o.stderr);
      const r = await p.done; assert.equal(r.code, 0, r.out + r.err); assert.equal(slotCount(), 0); n++;
    }
    { // the slots folder breaks while job 2 waits for a slot (1 slot, job 1 6 s in section a): a failure with the
      // folder's sentence, named as job 2's, and job 1 is stopped (the run ends well before section a would). The
      // folder is a link to a real folder, swapped in one rename for a link to a file: a waiting taker never sees the
      // name missing (it would make a new folder there). It meets the swap at one of four steps, each with its sentence:
      //   making the folder (EEXIST) | the folder made, then found not to be one (not a folder) | writing the lock, its
      //   half-made slot or the slot (ENOTDIR) | reading the folder (ENOTDIR)
      const LINK = path.join(dir, 'slots-link'), REAL = path.join(dir, 'slots-real'), FILE = path.join(dir, 'not-a-folder');
      fs.mkdirSync(REAL); fs.writeFileSync(FILE, 'not a folder'); fs.symlinkSync(REAL, LINK);
      const inReal = () => fs.readdirSync(REAL).filter((f) => /^slot-\d+$/.test(f)).length;
      const p = start({ FAKE: 'long-a', E2E_JOBS: '2', MACHINE_SLOTS_TOTAL: '1', MACHINE_SLOTS_DIR: LINK });
      assert.ok(await until(() => inReal() === 1, 10000), 'job 1 holds the slot');
      await wait(500);
      fs.symlinkSync(FILE, LINK + '-new'); fs.renameSync(LINK + '-new', LINK);
      const t0 = Date.now(), r = await p.done, secs = (Date.now() - t0) / 1000;
      for (const f of [LINK, REAL, FILE]) fs.rmSync(f, { recursive: true, force: true });
      const at = LINK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // the promise is the sentence that names the folder; which call met the broken folder first, and the code the OS gave it (EEXIST, ENOTDIR, EINVAL on macOS mid-swap), is a matter of timing
      const said = new RegExp(`^E2E FAIL: machine slots: cannot (make|use|write in|read) the slots folder ${at}: \\S`, 'm');
      assert.equal(r.code, 1, r.out + r.err); assert.ok(said.test(r.err), r.err);
      assert.ok(/^failed section: \(before or after the sections\) \(job 2, log -\)$/m.test(r.err), r.err); assert.ok(!/^E2E OK$/m.test(r.out));
      assert.ok(secs < 4.5, `job 1 stopped: the run ended ${secs.toFixed(1)} s after the folder broke`); n++;
    }
    // E2E_JOBS refused before anything starts (e2e.cjs itself: no server, no browser, no job)
    for (const v of ['', '0', '-1', 'x', '2.5', '99']) {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'e2e.cjs')], { encoding: 'utf8', env: { ...ENV, E2E_JOBS: v }, timeout: 30000 });
      assert.equal(r.status, 1, `E2E_JOBS=${JSON.stringify(v)}: ${r.stdout}${r.stderr}`); assert.ok(/^E2E FAIL: E2E_JOBS=.*use a whole number from 1 to \d+, or leave it unset for 4/m.test(r.stderr), r.stderr); assert.ok(!/^setup/m.test(r.stdout)); n++;
    }
    console.log(`e2e-jobs: ${n} cases ok (made-up jobs: pass, one machine slot for 3 jobs, a failed section, a section skipped by the scope, SIGTERM and SIGKILL to the parent with jobs inside synchronous calls, a slot given back by a job that is done, a slots folder that breaks mid-run, 6 E2E_JOBS values refused, a job silent in a section, the one job of E2E_JOBS=1 silent in a section, a job stuck before its first section, jobs that keep reporting, 3 watch values refused, a maker's second try in the log)`);
  } finally {
    try { execFileSync('pkill', ['-x', '-f', `sleep ${MARK}`]); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
