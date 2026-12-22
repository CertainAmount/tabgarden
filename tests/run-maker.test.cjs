// tests/run-maker.cjs with made-up makers (Node one-liners, 1 s limits): a maker that ends well runs once; one that gives
// no answer the first time is stopped, its half-written files are taken away and it runs once more, saying so (on its
// output and in the E2E_MAKER_RETRIES file); one that gives no answer twice fails with a sentence; one that ends with
// exit 3 fails at once with its error text and is not run again; a maker's own line about a second try is passed on.
// And every tests/*-samples.cjs makes its files through runMaker with a label in LIMITS (no maker call without a limit),
// and research/raw-pcm-to-wav/make_samples.mjs gives its python3 call a time limit. The maker's process group: what a
// maker started is gone after its time limit (both tries) and after the process that called runMaker is killed outright;
// a maker that kills itself with a signal fails with that signal. Every LIMITS entry keeps the rule of its measured time
// (10 times, up to 30 s, at least 60 s), checked by a recount and by changed copies of the table.   node tests/run-maker.test.cjs
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { runMaker, LIMITS, MEASURED, limitFor } = require('./run-maker.cjs');
const { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-run-maker-test-'));
const node = process.execPath;
let n = 0;
// what runMaker prints, caught for the checks below
const said = [];
const log0 = console.log; console.log = (...a) => said.push(a.join(' '));
try {
  const out = path.join(dir, 'out'), mark = path.join(dir, 'mark'), count = path.join(dir, 'count'), retries = path.join(dir, 'retries.txt');
  fs.mkdirSync(out);
  process.env.E2E_MAKER_RETRIES = retries;
  const counted = `require('fs').appendFileSync(${JSON.stringify(count)}, 'x');`;
  const runs = () => (fs.existsSync(count) ? fs.readFileSync(count, 'utf8').length : 0);
  const reset = () => { for (const f of [mark, count, retries]) fs.rmSync(f, { force: true }); said.length = 0; };

  { // ends well: once, nothing said
    reset();
    runMaker('made-up', node, ['-e', `${counted} require('fs').writeFileSync(${JSON.stringify(path.join(out, 'a.txt'))}, 'a')`], { ms: 1000, clean: [out] });
    assert.equal(runs(), 1); assert.deepEqual(said, []); assert.ok(!fs.existsSync(retries)); n++;
  }
  { // no answer the first time (writes a half file, then waits 30 s), well the second: stopped at 1 s, the half file gone
    // before the second run, run once more, two lines on the output and the same two in E2E_MAKER_RETRIES
    reset(); fs.writeFileSync(path.join(out, 'half.part'), 'from before');
    runMaker('made-up', node, ['-e', `${counted} const fs = require('fs'); if (!fs.existsSync(${JSON.stringify(mark)})) { fs.writeFileSync(${JSON.stringify(mark)}, '1'); fs.writeFileSync(${JSON.stringify(path.join(out, 'half.part'))}, 'half'); setTimeout(() => {}, 30000); } else fs.writeFileSync(${JSON.stringify(path.join(out, 'whole.txt'))}, 'whole');`], { ms: 1000, clean: [out] });
    assert.equal(runs(), 2, 'run twice');
    assert.deepEqual(fs.readdirSync(out).sort(), ['whole.txt'], 'the half-written file was taken away before the second run');
    assert.equal(said.length, 2, said.join(' | '));
    assert.ok(/^samples: made-up \(node\) gave no answer within 1 s \(tests\/run-maker\.cjs LIMITS\); stopped it and ran it once more$/.test(said[0]), said[0]);
    assert.ok(/^samples: made-up \(node\): the second run ended well$/.test(said[1]), said[1]);
    assert.deepEqual(fs.readFileSync(retries, 'utf8').trim().split('\n'), said, 'the same lines in E2E_MAKER_RETRIES'); n++;
  }
  { // no answer twice: fails with a sentence, after two runs
    reset();
    assert.throws(() => runMaker('made-up', node, ['-e', `${counted} setTimeout(() => {}, 30000)`], { ms: 1000 }), /^Error: test-file maker made-up \(node\) gave no answer within 1 s, twice \(tests\/run-maker\.cjs LIMITS\)$/);
    assert.equal(runs(), 2); n++;
  }
  { // exit 3: fails at once with its error text, one run, nothing said, nothing cleared
    reset(); fs.writeFileSync(path.join(out, 'keep.txt'), 'k');
    assert.throws(() => runMaker('made-up', node, ['-e', `${counted} console.error('bad input'); process.exit(3)`], { ms: 1000, clean: [out] }), /^Error: test-file maker made-up \(node\) exit 3: bad input$/);
    assert.equal(runs(), 1, 'not run again'); assert.deepEqual(said, []); assert.ok(fs.existsSync(path.join(out, 'keep.txt'))); n++;
  }
  { // a maker's own line about a second try (stderr) is passed on; its other error text is not
    reset();
    runMaker('made-up', node, ['-e', `console.error('note: something'); console.error('make: audioop gave no answer within 60 s; stopped it and ran it once more')`], { ms: 5000 });
    assert.deepEqual(said, ['samples: made-up (node): make: audioop gave no answer within 60 s; stopped it and ran it once more']); n++;
  }
  // the pids written by a made-up maker's background sleep (a grandchild of runMaker), one per run
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const pidsIn = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  // (no clock read: up to ms / 50 pauses of 50 ms, tests/harness.test.mjs keeps clock reads to tests/time-calls.json)
  const until = (f, ms) => { for (let i = 0; i < ms / 50 && !f(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); return f(); };
  { // no answer twice, and each try left a sleep of its own behind (sh: sleep in the background, then sleep): after the
    // failure no sleep of either try is alive (before 2026-12-19 the limit killed the shell alone)
    reset(); const gpids = path.join(dir, 'gpids');
    assert.throws(() => runMaker('made-up', '/bin/sh', ['-c', `sleep 977 & echo $! >> ${JSON.stringify(gpids)}; echo $$ >> ${JSON.stringify(path.join(dir, 'gsh'))}; exec sleep 978`], { ms: 5000 }), /gave no answer within 5 s, twice/); // (5 s: on a busy machine the shell needs over 1 s to start and write its pid)
    const g = pidsIn(gpids);
    assert.equal(g.length, 2, 'a grandchild per try');
    // (a killed process is a zombie until the system reaps it: kill(pid, 0) still finds it for a moment)
    assert.ok(until(() => !g.some(alive), 2000), 'grandchildren left 2 s after the time limit: ' + g.filter(alive).join(' ')); n++;
  }
  { // a maker that ends well but leaves a sleep behind: gone too, and its stdout still comes back
    reset(); const gpids = path.join(dir, 'gpids2');
    const out1 = runMaker('made-up', '/bin/sh', ['-c', `sleep 979 </dev/null >/dev/null 2>&1 & echo $! >> ${JSON.stringify(gpids)}; echo made`], { ms: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(String(out1).trim(), 'made');
    const g = pidsIn(gpids); assert.equal(g.length, 1); assert.ok(until(() => !g.some(alive), 2000), 'a grandchild left 2 s after a maker that ended well'); n++;
  }
  { // the process that called runMaker killed outright (SIGKILL, as an e2e job killed by its parent): the maker and its
    // sleep end within a few seconds (the leash sees its parent gone)
    reset(); const gpids = path.join(dir, 'gpids3'), mpid = path.join(dir, 'mpid');
    const caller = spawn(node, ['-e', `require(${JSON.stringify(path.join(__dirname, 'run-maker.cjs'))}).runMaker('made-up', '/bin/sh', ['-c', 'echo $$ > ${mpid}; sleep 980 & echo $! >> ${gpids}; exec sleep 981'], { ms: 60000 })`], { stdio: 'ignore' });
    assert.ok(until(() => pidsIn(gpids).length === 1 && pidsIn(mpid).length === 1, 10000), 'the made-up maker started');
    caller.kill('SIGKILL');
    const both = [...pidsIn(gpids), ...pidsIn(mpid)];
    assert.ok(until(() => both.every((p) => !alive(p)), 5000), 'maker or grandchild left 5 s after its caller was killed: ' + both.filter(alive).join(' ')); n++;
  }
  { // a maker that ends by a signal of its own (not the time limit): fails at once, saying the signal; no second run
    reset();
    assert.throws(() => runMaker('made-up', node, ['-e', `${counted} process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000)`], { ms: 10000 }), /^Error: test-file maker made-up \(node\) ended by SIGTERM$/);
    assert.equal(runs(), 1); n++;
  }
  { // LIMITS keep the rule of the head comment: each limit is limitFor(its slowest measured time); limitFor itself on
    // known points; and changed copies of the table (a limit off the rule, a measured time raised past a step) are caught
    const off = (lim, meas) => Object.keys(lim).filter((k) => lim[k] !== limitFor(meas[k]));
    assert.deepEqual(off(LIMITS, MEASURED), [], 'LIMITS entries off the rule (tests/run-maker.cjs head comment)');
    assert.deepEqual(Object.keys(MEASURED).sort(), Object.keys(LIMITS).sort(), 'a measured time for every limit');
    assert.ok(Object.values(MEASURED).every((v) => typeof v === 'number' && v > 0), 'measured times are seconds over 0');
    for (const [s, want] of [[0.05, 60], [5.9, 60], [6.0, 60], [6.01, 90], [6.63, 90], [9, 90], [9.1, 120], [30, 300]]) assert.equal(limitFor(s), want, `limitFor(${s})`);
    assert.deepEqual(off({ ...LIMITS, bibtex: 90 }, MEASURED), ['bibtex'], 'a limit raised off the rule is caught');
    assert.deepEqual(off({ ...LIMITS, 'raw-pcm': 60 }, MEASURED), ['raw-pcm'], 'a limit lowered off the rule is caught');
    assert.deepEqual(off(LIMITS, { ...MEASURED, 'xlsx-csv heavy': 12 }), ['xlsx-csv heavy'], 'a slower measured time with the old limit is caught');
    n++;
  }
  { // every samples file: no direct maker call, only runMaker with a label of LIMITS
    const here = __dirname, files = fs.readdirSync(here).filter((f) => /-samples\.cjs$/.test(f));
    assert.ok(files.length >= 31, `${files.length} samples files`);
    const labels = [];
    for (const f of files) {
      const t = fs.readFileSync(path.join(here, f), 'utf8');
      assert.ok(!/child_process/.test(t), `${f}: a maker call without tests/run-maker.cjs (child_process)`);
      for (const m of t.matchAll(/runMaker\((?:heavy \? '([^']+)' : )?'([^']+)'/g)) labels.push(...[m[1], m[2]].filter(Boolean).map((l) => [f, l]));
    }
    const calls = files.reduce((a, f) => a + (fs.readFileSync(path.join(here, f), 'utf8').match(/runMaker\(/g) || []).length, 0);
    assert.ok(calls >= 36, `${calls} runMaker calls in the samples files`);
    const missing = labels.filter(([, l]) => !(l in LIMITS)).map(([f, l]) => `${f}: ${l}`);
    assert.deepEqual(missing, [], 'labels not in LIMITS (tests/run-maker.cjs)');
    const unused = Object.keys(LIMITS).filter((l) => !labels.some(([, x]) => x === l));
    assert.deepEqual(unused, [], 'LIMITS entries no samples file uses'); n++;
    const pcm = fs.readFileSync(path.join(here, '..', 'research/raw-pcm-to-wav/make_samples.mjs'), 'utf8');
    const calls2 = pcm.split('\n').filter((l) => /execFileSync\('python3'/.test(l));
    assert.ok(calls2.length >= 1 && calls2.every((l) => /timeout: AUDIOOP_S \* 1000, killSignal: 'SIGKILL'/.test(l)), 'research/raw-pcm-to-wav/make_samples.mjs: its python3 calls have a time limit'); n++;
  }
  console.log = log0;
  console.log(`run-maker: ${n} cases ok`);
} catch (e) {
  console.log = log0;
  console.error(e.stack || e.message); process.exitCode = 1;
} finally {
  console.log = log0;
  // a failed check above may leave the made-up makers' sleeps: each pid they wrote, and the maker shells' own, goes
  for (const f of ['gpids', 'gsh', 'gpids2', 'gpids3', 'mpid']) {
    let pids = []; try { pids = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map(Number); } catch { /* none */ }
    for (const p of pids) { try { process.kill(-p, 'SIGKILL'); } catch { /* not a group */ } try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
