// tests/e2e-jobs.cjs with made-up jobs (no browser): the parent's exit code and last lines, a failed section, sections
// skipped by the scope, the end of every process of a job (its process group) when the parent gets SIGTERM or is
// killed outright, and E2E_JOBS values refused before anything starts.   node tests/e2e-jobs.test.cjs
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { spawn, spawnSync, execFileSync } = require('child_process');
const JOBS = path.join(__dirname, 'e2e-jobs.cjs'), ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-e2e-jobs-test-'));
const MARK = String(900000 + (process.pid % 90000)); // the made-up jobs' long sleeps carry this number: found and counted by it
const NAMES = ['a', 'b', 'c', 'd', 'e', 'f'];
// a made-up e2e.cjs: the SECTIONS table the parent reads, and a job that answers like e2e.cjs (FAKE: ok | fail | sleep | cut)
fs.writeFileSync(path.join(dir, 'fake.cjs'), `
const SECTIONS = [ // SECTIONS-BEGIN
${NAMES.map((n) => `  { name: '${n}', tools: ['@pages'], run: x },`).join('\n')}
]; // SECTIONS-END
function x() {}
const job = require(${JSON.stringify(JOBS)}).child();
const { spawnSync } = require('child_process');
(async () => {
  job.hello(${JSON.stringify(NAMES)});
  for (let u = await job.next(); u; u = await job.next()) for (const name of u) {
    const mode = process.env.FAKE;
    if (mode === 'fail' && name === 'c') { await job.end({ ok: false, section: 'c', message: 'section c: made-up failure' }); process.exit(1); }
    if (mode === 'sleep') spawnSync('sleep', [${JSON.stringify(MARK)}]);       // a synchronous call that outlives a SIGTERM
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
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(E2E_|FAKE$)/.test(k)));
const lines = (o) => o.trim().split('\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
(async () => {
  try {
    { const r = run({ FAKE: 'ok' }); const l = lines(r.stdout);
      assert.equal(r.status, 0, r.stdout + r.stderr); assert.ok(l.includes('E2E OK')); assert.ok(/^E2E SCOPE full · ran 6: a b c d e f · skipped 0: - · jobs 3 · total /.test(l.at(-1)), l.at(-1)); n++; }
    { const r = run({ FAKE: 'fail' });
      assert.equal(r.status, 1); assert.ok(/^E2E FAIL: section c: made-up failure$/m.test(r.stderr), r.stderr); assert.ok(/^failed section: c \(job \d/m.test(r.stderr)); assert.ok(!/^E2E OK$/m.test(r.stdout)); n++; }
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
    // E2E_JOBS refused before anything starts (e2e.cjs itself: no server, no browser, no job)
    for (const v of ['', '0', '-1', 'x', '2.5', '99']) {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'e2e.cjs')], { encoding: 'utf8', env: { ...ENV, E2E_JOBS: v }, timeout: 30000 });
      assert.equal(r.status, 1, `E2E_JOBS=${JSON.stringify(v)}: ${r.stdout}${r.stderr}`); assert.ok(/^E2E FAIL: E2E_JOBS=.*use a whole number from 1 to \d+, or leave it unset for 4/m.test(r.stderr), r.stderr); assert.ok(!/^setup/m.test(r.stdout)); n++;
    }
    console.log(`e2e-jobs: ${n} cases ok (made-up jobs: pass, a failed section, a section skipped by the scope, SIGTERM and SIGKILL to the parent with jobs inside synchronous calls, 6 E2E_JOBS values refused)`);
  } finally {
    try { execFileSync('pkill', ['-x', '-f', `sleep ${MARK}`]); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
