// tests/run-maker.cjs with made-up makers (Node one-liners, 1 s limits): a maker that ends well runs once; one that gives
// no answer the first time is stopped, its half-written files are taken away and it runs once more, saying so (on its
// output and in the E2E_MAKER_RETRIES file); one that gives no answer twice fails with a sentence; one that ends with
// exit 3 fails at once with its error text and is not run again; a maker's own line about a second try is passed on.
// And every tests/*-samples.cjs makes its files through runMaker with a label in LIMITS (no maker call without a limit),
// and research/raw-pcm-to-wav/make_samples.mjs gives its python3 call a time limit.   node tests/run-maker.test.cjs
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { runMaker, LIMITS } = require('./run-maker.cjs');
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
  fs.rmSync(dir, { recursive: true, force: true });
}
