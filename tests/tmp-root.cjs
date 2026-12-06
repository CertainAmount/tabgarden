// One temporary root folder per test run. Every test file that makes temporary folders loads this first (tests/paths.cjs
// loads it too, so does every script that opens Chromium). Why: the tests make their folders with mkdtemp in many files,
// and a folder taken away only at the end of the passing path stays behind when a run fails, is stopped or is killed.
//
// The first process of a run (the owner) makes <system temp>/tgrun-<pid>-XXXXXX with a marker file in it, and points
// TMPDIR, TMP and TEMP at it: os.tmpdir() in this process and in everything it starts (Node tests, python3's tempfile,
// Chromium's profile folders) then lands inside the root. A process started with the root already in its environment
// (TG_TEST_TMP_ROOT, its marker there) uses it as is and leaves it to the owner. The owner takes the root away:
//   - when it ends by itself, passed or failed or process.exit() (the 'exit' event)
//   - on SIGINT, SIGTERM or SIGHUP: when nothing else listens for that signal, it takes the root away and ends by the same
//     signal (the exit status a shell sees is the one without this file); when the process has its own handler for it
//     (tests/e2e-jobs.cjs), that handler ends the process and the 'exit' event above does it. Playwright adds handlers
//     for SIGINT (closes the browsers, then exits 130), SIGTERM and SIGHUP (close the browsers, the process goes on)
//     once a browser is launched: the root then goes when the process ends
//   - killed outright (SIGKILL): not possible from inside. The next owner that starts takes away the roots whose marker
//     names a process that is gone, once the root has not changed for SWEEP_AGE_MS. Only folders named tgrun-<n>-<6>
//     right in the system temp folder whose marker file reads as this file wrote it; nothing else in that folder.
// TG_TEST_KEEP_TMP=1 keeps the root of this run (its path said on stderr at the end); the next owner's sweep takes it
// away after KEEP_AGE_MS. machine-slots.cjs reads the system temp folder from TG_TEST_SYSTEM_TMP (its slots are shared
// between runs, so they must not be inside one run's root).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');

const PREFIX = 'tgrun-';
const MARK = '.tgrun-owner.json';
const NAME = /^tgrun-([0-9]+)-[A-Za-z0-9]{6}$/;
const SWEEP_AGE_MS = 5 * 60 * 1000;
const KEEP_AGE_MS = 24 * 3600 * 1000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function readMark(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8'));
    return m && m.made === 'tests/tmp-root.cjs' && Number.isInteger(m.pid) && m.pid > 0 ? m : null;
  } catch { return null; }
}
// the roots of gone owners in sys (see the head comment); returns the names taken away
function sweep(sys, now, self = null) { // now: a file time (the new root's marker), so no clock is read here
  const gone = [];
  let names; try { names = fs.readdirSync(sys); } catch { return gone; }
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m) continue;
    const dir = path.join(sys, n);
    if (dir === self) continue;
    let st; try { st = fs.lstatSync(dir); } catch { continue; }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    const mark = readMark(dir);
    if (!mark || mark.pid !== +m[1] || alive(mark.pid)) continue;
    let markAt; try { markAt = fs.statSync(path.join(dir, MARK)).mtimeMs; } catch { continue; }
    const quiet = now - Math.max(st.mtimeMs, markAt);
    if (quiet < (mark.keep ? KEEP_AGE_MS : SWEEP_AGE_MS)) continue;
    try { fs.rmSync(dir, { recursive: true, force: true }); gone.push(n); } catch { /* the next sweep */ }
  }
  return gone;
}

function setUp() {
  const inherited = process.env.TG_TEST_TMP_ROOT;
  if (inherited && path.isAbsolute(inherited) && readMark(inherited) && process.env.TG_TEST_SYSTEM_TMP) {
    for (const k of ['TMPDIR', 'TMP', 'TEMP']) process.env[k] = inherited;
    return { root: inherited, system: process.env.TG_TEST_SYSTEM_TMP, owner: false, swept: [] };
  }
  const system = os.tmpdir();
  const root = fs.mkdtempSync(path.join(system, `${PREFIX}${process.pid}-`));
  const keep = process.env.TG_TEST_KEEP_TMP === '1';
  fs.writeFileSync(path.join(root, MARK), JSON.stringify({ made: 'tests/tmp-root.cjs', pid: process.pid, keep, main: process.argv[1] || '' }));
  const swept = sweep(system, fs.statSync(path.join(root, MARK)).mtimeMs, root);
  for (const k of ['TMPDIR', 'TMP', 'TEMP']) process.env[k] = root;
  process.env.TG_TEST_TMP_ROOT = root;
  process.env.TG_TEST_SYSTEM_TMP = system;
  let removed = false;
  const remove = () => {
    if (removed) return; removed = true;
    if (keep) { try { process.stderr.write(`tests/tmp-root.cjs: kept ${root} (TG_TEST_KEEP_TMP=1)\n`); } catch {} return; }
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the next owner's sweep */ }
  };
  process.on('exit', remove);
  for (const sig of SIGNALS) {
    const h = () => {
      if (process.listenerCount(sig) > 1) return; // the process's own handler ends it; 'exit' then takes the root away
      remove();
      process.removeListener(sig, h);
      process.kill(process.pid, sig); // the default action: the process ends by this signal, as without this file
    };
    process.on(sig, h);
  }
  return { root, system, owner: true, swept };
}

const run = setUp();
module.exports = { root: run.root, system: run.system, owner: run.owner, swept: run.swept, sweep, readMark, PREFIX, MARK, NAME, SWEEP_AGE_MS, KEEP_AGE_MS };
