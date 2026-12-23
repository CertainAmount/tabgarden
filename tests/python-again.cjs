// One more try for a python3 call of the tests that gives no answer within its time limit.
//
// Why: three runs before a deploy stopped at a synchronous python3 call that never came back: 2026-12-13 and 2026-12-24
// in merge-split-ics (a ZIP read that takes well under a second, stopped at its 60 s limit), 2026-12-19 in a test-file
// maker (12 and a half hours; the stack showed Node's spawnSync waiting although the child had ended). Since 2026-12-19
// tests/run-maker.cjs runs a maker once more; the calls that read a result (check.py, zipfile) had no such second try.
//
// What it changes: only a call that ran into its time limit (ETIMEDOUT) is run again, once, with the same arguments and
// the same limit. What the call answers goes back as it is: no check of a test is skipped or made looser. An exit code
// other than 0, a wrong answer or an end by a signal is returned at once, and a call that gives no answer twice fails as
// before (a result that sends the reader into an endless loop does so both times). A call without a limit gets
// DEFAULT_MS. Every second try is said: one line on the error output (a parent may read this process's standard output
// as JSON) and in the file E2E_MAKER_RETRIES when set, which tests/e2e-jobs.cjs brings into the e2e log. The line has
// the number of bytes the first call had already answered: more than 0 means python3 had done its work and the end of
// the process was missed.
//
// The data goes in as a file (2026-12-24, same day): in the logs every stall whose call can be told apart was one that is
// handed its data through a pipe (the option `input`: 24 of the 385 python3 calls in tests/ and research/), and none of
// its answer had come. python3 reads to the end of its input; an end that never arrives leaves it waiting. Not shown by
// a run of its own (0 stalls in 510 calls on a quiet machine), so the second try stays. A call with `input` now gets a
// file as its standard input: python3 reads the same bytes and the end of a file cannot go missing.
//
// Loading this file puts it in place for this process (require and import of node:child_process alike). tests/e2e.cjs
// loads it first and hands it to the Node processes it starts (NODE_OPTIONS, see `handOn`).
'use strict';
require('./tmp-root.cjs'); // the files of `input` are made in this run's own temporary folder
const cp = require('child_process'), fs = require('fs'), path = require('path'), os = require('os');
const DEFAULT_MS = 600000;
const MARK = Symbol.for('tabgarden.python-again');

const isPython = (cmd) => typeof cmd === 'string' && /^python3?(\.\d+)?$/.test(path.basename(cmd));

function say(line) {
  try { fs.writeSync(2, line + '\n'); } catch { /* no error output: the file below has it */ }
  const f = process.env.E2E_MAKER_RETRIES;
  if (f) try { fs.appendFileSync(f, line + '\n'); } catch { /* the line is on the error output anyway */ }
}

// the data of `input` as an open file (its name is gone at once: nothing to clean up, whatever happens to this process)
function asFile(data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-python-in-')), file = path.join(dir, 'in');
  try { fs.writeFileSync(file, data); return fs.openSync(file, 'r'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function withFile(real, cmd, args, o) {
  if (o.input === undefined || o.input === null) return real(cmd, args, o);
  const { input, ...rest } = o, fd = asFile(input), s = o.stdio;
  try { return real(cmd, args, { ...rest, stdio: [fd, ...(Array.isArray(s) ? [s[1] ?? 'pipe', s[2] ?? 'pipe', ...s.slice(3)] : [s || 'pipe', s || 'pipe'])] }); }
  finally { fs.closeSync(fd); }
}

// real: the function of node:child_process (spawnSync or execFileSync)
function again(real, name, tell = say) {
  const f = function (cmd, args, opts) {
    if (!isPython(cmd)) return real.apply(this, arguments);
    if (!Array.isArray(args)) { opts = args; args = []; }
    const o = opts && opts.timeout ? opts : { ...opts, timeout: DEFAULT_MS, killSignal: 'SIGKILL' };
    const once = () => {
      try { const r = withFile(real, cmd, args, o); return { r, late: r && r.error && r.error.code === 'ETIMEDOUT' ? r : null }; }
      catch (e) { return { e, late: e && e.code === 'ETIMEDOUT' ? e : null }; }
    };
    let x = once();
    if (x.late) {
      const file = args.find((a) => /\.py$/.test(String(a)));
      const what = file ? path.basename(path.dirname(String(file))) + '/' + path.basename(String(file)) : 'python3 ' + String(args.find((a) => !/^-/.test(String(a))) || '').split('\n')[0].slice(0, 60);
      const n = x.late.stdout ? Buffer.byteLength(x.late.stdout) : 0;
      tell(`python again: ${name} of ${what} gave no answer within ${o.timeout / 1000} s (${n} bytes of it had come); stopped it and ran it once more`);
      x = once();
      tell(`python again: ${what}: the second run ${x.late ? 'gave no answer either' : 'came back'}`);
    }
    if (x.e) throw x.e;
    return x.r;
  };
  f[MARK] = true; f.real = real;
  return f;
}

function install(target = cp) {
  for (const name of ['spawnSync', 'execFileSync']) if (!target[name][MARK]) target[name] = again(target[name], name);
  if (target === cp) require('module').syncBuiltinESMExports();
  return target;
}

// the Node processes started from here load this file first
function handOn(env = process.env) {
  const flag = `--require ${JSON.stringify(__filename)}`;
  if (!String(env.NODE_OPTIONS || '').includes(flag)) env.NODE_OPTIONS = [env.NODE_OPTIONS, flag].filter(Boolean).join(' ');
}

install();
module.exports = { again, install, handOn, isPython, DEFAULT_MS };
