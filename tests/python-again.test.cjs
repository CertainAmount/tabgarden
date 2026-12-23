// tests/python-again.cjs: a python3 call that runs into its time limit is run once more, and nothing else changes.
// With made-up calls (every way a call can end, for spawnSync and execFileSync), then with real python3 calls that wait
// the first time and answer the second, in this process and in a Node process started from it that imports the function
// by name. Copies of the rule broken on purpose must each fail.   node tests/python-again.test.cjs
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const P = require('./python-again.cjs');
const cp = require('child_process');
const plain = { spawnSync: cp.spawnSync.real, execFileSync: cp.execFileSync.real }; // the functions as Node has them (the file may have been loaded before this one: NODE_OPTIONS)
let n = 0;

// ---------- made-up calls ----------
const late = (out = '') => Object.assign(new Error('spawnSync python3 ETIMEDOUT'), { code: 'ETIMEDOUT', stdout: out, stderr: '' });
// a stand-in for spawnSync (gives a result) or execFileSync (gives the output or throws): `ends` in order, the calls kept
function madeUp(name, ends) {
  const calls = [];
  const f = (cmd, args, opts) => {
    const e = ends[calls.length]; calls.push([cmd, args, opts]);
    if (e === undefined) throw new Error('called more often than the case allows');
    if (e === 'late' || e === 'late with output') { const x = late(e === 'late' ? '' : 'ready'); if (name === 'execFileSync') throw x; return { error: x, status: null, signal: 'SIGKILL', stdout: x.stdout, stderr: '' }; }
    if (typeof e === 'number') { if (name === 'execFileSync') throw Object.assign(new Error('exit ' + e), { status: e }); return { status: e, stdout: '', stderr: 'bad' }; }
    if (e === 'signal') { if (name === 'execFileSync') throw Object.assign(new Error('killed'), { signal: 'SIGSEGV', status: null }); return { status: null, signal: 'SIGSEGV', stdout: '' }; }
    return name === 'execFileSync' ? e.ok : { status: 0, stdout: e.ok, stderr: '' };
  };
  return { f, calls };
}
const ARGS = ['-I', '/x/research/some-tool/check.py', 'a', 'b'];
function cases(again) {
  for (const name of ['spawnSync', 'execFileSync']) {
    const run = (ends, cmd = 'python3', args = ARGS, opts = { timeout: 60000, encoding: 'utf8' }) => {
      const m = madeUp(name, ends), said = []; let r, e;
      try { r = again(m.f, name, (l) => said.push(l))(cmd, args, opts); } catch (x) { e = x; }
      return { r, e, said, calls: m.calls, out: r && (name === 'execFileSync' ? r : r.stdout) };
    };
    let x = run([{ ok: 'A' }]); // answers at once
    assert.deepEqual([x.out, x.calls.length, x.said], ['A', 1, []], name + ': an answer at once');
    x = run(['late', { ok: 'B' }]); // no answer, then an answer: that one goes back, both lines said
    assert.deepEqual([x.out, x.calls.length, x.said.length], ['B', 2, 2], name + ': the second answer');
    assert.deepEqual(x.calls[0], x.calls[1], name + ': the same command, arguments and options both times');
    assert.ok(/^python again: \w+ of some-tool\/check\.py gave no answer within 60 s \(0 bytes of it had come\); stopped it and ran it once more$/.test(x.said[0]) && /the second run came back$/.test(x.said[1]), x.said.join(' | '));
    x = run(['late with output', { ok: 'B' }]);
    assert.ok(/\(5 bytes of it had come\)/.test(x.said[0]), x.said[0]);
    x = run(['late', 'late', { ok: 'C' }]); // twice no answer: it fails as before, no third run
    assert.equal(x.calls.length, 2, name + ': two runs at most');
    assert.equal(name === 'execFileSync' ? x.e.code : x.r.error.code, 'ETIMEDOUT', name + ': no answer twice is a failure');
    assert.ok(/gave no answer either$/.test(x.said[1]), x.said.join(' | '));
    x = run(['late', 1]); // the second run says no: that is the answer
    assert.equal(name === 'execFileSync' ? x.e.status : x.r.status, 1, name + ': the second run\'s exit code');
    x = run([1, { ok: 'D' }]); // an exit code is an answer: no second run, nothing said
    assert.deepEqual([x.calls.length, x.said, name === 'execFileSync' ? x.e.status : x.r.status], [1, [], 1], name + ': exit 1 is not run again');
    x = run(['signal', { ok: 'E' }]); // ended by a signal of its own: the same
    assert.deepEqual([x.calls.length, x.said, name === 'execFileSync' ? x.e.signal : x.r.signal], [1, [], 'SIGSEGV'], name + ': a crash is not run again');
    x = run(['late', { ok: 'F' }], '/usr/bin/exiftool'); // another program: left as it is
    assert.deepEqual([x.calls.length, x.said], [1, []], name + ': only python3');
    x = run([{ ok: 'G' }], 'python3', ARGS, { encoding: 'utf8' }); // no limit of its own: gets one, keeps its options
    assert.deepEqual(x.calls[0][2], { encoding: 'utf8', timeout: P.DEFAULT_MS, killSignal: 'SIGKILL' }, name + ': a limit where there was none');
    x = run([{ ok: 'H' }], 'python3', { encoding: 'utf8', timeout: 5 }, undefined); // (command, options)
    assert.deepEqual(x.calls[0].slice(1), [[], { encoding: 'utf8', timeout: 5 }], name + ': options in the place of the arguments');
  }
}
cases(P.again); n += 22;
// data handed in: a file from its start both times, no pipe; the other places of stdio stay; nothing left in the folder
function inputCases(again) {
  for (const name of ['spawnSync', 'execFileSync']) for (const [stdio, want] of [[undefined, ['pipe', 'pipe']], ['pipe', ['pipe', 'pipe']], [['pipe', 'pipe', 'ignore'], ['pipe', 'ignore']], [['pipe'], ['pipe', 'pipe']]]) {
    const seen = [], m = madeUp(name, ['late', { ok: 'B' }]);
    const real = (cmd, args, o) => { seen.push([o.input, typeof o.stdio[0], fs.readFileSync(o.stdio[0], 'utf8'), o.stdio.slice(1), o.timeout]); return m.f(cmd, args, o); };
    again(real, name, () => {})('python3', ARGS, { input: Buffer.from('some data'), timeout: 60000, ...(stdio ? { stdio } : {}) });
    assert.deepEqual(seen, Array(2).fill([undefined, 'number', 'some data', want, 60000]), name + ': input as a file');
  }
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('tg-python-in-')), [], 'no input file left behind');
}
inputCases(P.again); n += 9;

// ---------- the rule broken on purpose: each copy fails a case ----------
const SRC = fs.readFileSync(path.join(__dirname, 'python-again.cjs'), 'utf8');
const BROKEN = [
  ['no second run', 'if (x.late) {', 'if (false) {'],
  ['a second run after an exit code', "late: r && r.error && r.error.code === 'ETIMEDOUT' ? r : null", "late: r && (r.error || r.status) ? r : null"],
  ['a second run after any error thrown', "late: e && e.code === 'ETIMEDOUT' ? e : null", 'late: e'],
  ['every program', 'if (!isPython(cmd)) return', 'if (false) return'],
  ['no limit where there was none', '{ ...opts, timeout: DEFAULT_MS, killSignal: \'SIGKILL\' }', '{ ...opts }'],
  ['the failure swallowed', 'if (x.e) throw x.e;', 'if (x.e && !x.late) throw x.e;'],
  ['the data through a pipe', 'if (o.input === undefined || o.input === null) return', 'if (true) return'],
  ['one file for both runs', 'fs.openSync(file, \'r\')', '(asFile.fd ||= fs.openSync(file, \'r\'))'],
  ['nothing said', 'tell(`python again: ${name}', 'void (`python again: ${name}'],
];
for (const [what, from, to] of BROKEN) {
  assert.equal(SRC.split(from).length, 2, 'to break: ' + what);
  const m = { exports: {} };
  new Function('require', 'module', '__filename', 'process', SRC.replace(from, () => to).replace(/^install\(\);$/m, ''))(require, m, __filename, process);
  assert.throws(() => { cases(m.exports.again); inputCases(m.exports.again); }, undefined, 'a broken copy passed: ' + what); n++;
}

// ---------- real python3 ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-python-again-')), retries = path.join(dir, 'retries.txt');
const slowOnce = (mark) => ['-I', '-c', `import os,sys,time\nm=${JSON.stringify(mark)}\nif not os.path.exists(m):\n  open(m,'w').close(); time.sleep(600)\nprint('answer ' + sys.stdin.read())`];
const OPT = { input: 'x', encoding: 'utf8', timeout: 6000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'] };
process.env.E2E_MAKER_RETRIES = retries;
const lines = () => (fs.existsSync(retries) ? fs.readFileSync(retries, 'utf8').trim().split('\n') : []);
{ // as Node has it: the first call fails; with the file loaded: the second answers
  assert.throws(() => plain.execFileSync('python3', slowOnce(path.join(dir, 'm1')), { ...OPT, timeout: 1500 }), /ETIMEDOUT/); n++;
  assert.equal(cp.execFileSync('python3', slowOnce(path.join(dir, 'm2')), OPT).trim(), 'answer x');
  assert.equal(lines().length, 2, lines().join(' | ')); n++;
}
{ // a Node process started from here, its functions imported by name (tests/*.mjs are run so)
  const env = { ...process.env }; delete env.NODE_OPTIONS; P.handOn(env); P.handOn(env);
  assert.equal(env.NODE_OPTIONS.match(/--require/g).length, 1, 'handed on once'); n++;
  const code = `import { spawnSync } from 'node:child_process'; const r = spawnSync('python3', ${JSON.stringify(slowOnce(path.join(dir, 'm3')))}, ${JSON.stringify(OPT)}); console.log(JSON.stringify([r.status, r.stdout]));`;
  const c = plain.spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 120000, env });
  assert.deepEqual(JSON.parse(c.stdout), [0, 'answer x\n'], c.stderr); // its standard output is its own answer alone
  assert.ok(/python again: /.test(c.stderr), 'said on the error output'); assert.equal(lines().length, 4); n++;
}
{ // real calls with data: text, bytes, 3 MB, nothing at all; python3 reads the very bytes (node:crypto)
  for (const data of ['x', '', '\ud55c\uae00', Buffer.from([0, 255, 10, 13, 26]), new Uint8Array([1, 2, 3]), Buffer.alloc(3e6, 7)]) {
    const a = ['-I', '-c', 'import sys,hashlib; d=sys.stdin.buffer.read(); print(len(d), hashlib.sha256(d).hexdigest())'], o = { input: data, encoding: 'utf8', timeout: 60000 };
    const b = Buffer.from(data); assert.equal(cp.execFileSync('python3', a, o).trim(), `${b.length} ${require('crypto').createHash('sha256').update(b).digest('hex')}`); n++;
  }
}
{ // tests/e2e.cjs loads it before anything that could take the functions by name, and hands it on
  const e2e = fs.readFileSync(path.join(__dirname, 'e2e.cjs'), 'utf8');
  const first = e2e.split('\n').find((l) => /^\s*(const .*=\s*)?require\(/.test(l));
  assert.ok(/^require\('\.\/python-again\.cjs'\)\.handOn\(\);/.test(first), 'the first require of tests/e2e.cjs: ' + first); n++;
}
console.log(`python-again.test: a python3 call without an answer in time is run once more, every other end goes back as it is (spawnSync and execFileSync, ${BROKEN.length} broken copies caught, real calls here and in a process started from here), ${n} checks`);
