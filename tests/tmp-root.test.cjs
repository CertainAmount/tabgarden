// tests/tmp-root.cjs: one temporary root per run, gone at the end on every way a run ends, and the static check that
// keeps every test file inside it.
//   (1) a run that passes, throws, calls process.exit(), is stopped by SIGTERM / SIGINT / SIGHUP, or has its own signal
//       handler that exits (as tests/e2e-jobs.cjs): its root and what it and its children made there are gone at the end;
//       a signal still ends the process by that signal
//   (2) a child started with the root in its environment uses the root and does not take it away
//   (3) SIGKILL leaves the root; the next owner takes it away only when its marker names a gone process and it has been
//       quiet long enough; a young root, a live owner's root, a folder without the marker and other tg-* folders stay
//   (4) tests/machine-slots.cjs keeps its folder in the system temp folder, not in a run's root
//   (5) static: every file under tests/ that makes temporary folders (mkdtemp, os.tmpdir(), TMPDIR, '/tmp') loads
//       tests/tmp-root.cjs first (a .cjs before its first such line; a .mjs with an import of it); the check itself
//       fails on made-up files that break the rule
//   node tests/tmp-root.test.cjs
'use strict';
const TR = require('./tmp-root.cjs');
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const MOD = path.join(__dirname, 'tmp-root.cjs');

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-root-test-')); // the made-up "system temp folder" of the children
const env = (extra = {}) => {
  const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^TG_TEST_|^(TMPDIR|TMP|TEMP)$/.test(k)));
  return { ...e, TMPDIR: box, ...extra };
};
const roots = () => fs.readdirSync(box).filter((n) => TR.NAME.test(n));
const others = () => fs.readdirSync(box).filter((n) => !TR.NAME.test(n)).sort();
// a child script: loads tmp-root, makes a folder and a grandchild's folder in os.tmpdir(), then does `then`
const script = (then, { handler = '' } = {}) => `
require(${JSON.stringify(MOD)});
const fs = require('fs'), os = require('os'), path = require('path');
${handler}
fs.mkdtempSync(path.join(os.tmpdir(), 'tg-made-'));
require('child_process').execFileSync(process.execPath, ['-e', "require(" + ${JSON.stringify(JSON.stringify(MOD))} + "); const fs = require('fs'), os = require('os'), path = require('path'); fs.mkdtempSync(path.join(os.tmpdir(), 'tg-grandchild-')); if (os.tmpdir() !== process.env.TG_TEST_TMP_ROOT) process.exit(9)"]);
if (os.tmpdir() !== process.env.TG_TEST_TMP_ROOT || !os.tmpdir().startsWith(${JSON.stringify(box)})) process.exit(8);
if (fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('tg-')).length !== 2) process.exit(7);
${then}`;
const runSync = (src, extra) => spawnSync(process.execPath, ['-e', src], { env: env(extra), encoding: 'utf8', timeout: 60000 });
const done = [];

// (1) ends by itself
{
  const before = others();
  let r = runSync(script('console.log("ok")'));
  assert.equal(r.status, 0, r.stderr); assert.deepEqual(roots(), [], 'passed: root gone'); assert.deepEqual(others(), before);
  r = runSync(script('throw new Error("made-up failure")'));
  assert.equal(r.status, 1); assert.match(r.stderr, /made-up failure/); assert.deepEqual(roots(), [], 'failed: root gone');
  r = runSync(script('process.exit(3)'));
  assert.equal(r.status, 3); assert.deepEqual(roots(), [], 'process.exit(3): root gone');
  r = runSync(script('process.exitCode = 4'));
  assert.equal(r.status, 4); assert.deepEqual(roots(), [], 'exitCode 4: root gone');
  done.push('pass, throw, exit(3), exitCode 4: root gone');
}

// (1) signals, (2) children; a stopped child must have made its folders first (it says "ready" on stdout)
async function stopped(sig, opts = {}) {
  const c = spawn(process.execPath, ['-e', script('console.log("ready " + os.tmpdir()); setInterval(() => {}, 1000);', opts)], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d));
  const end = new Promise((res) => c.on('exit', (code, signal) => res({ code, signal })));
  for (let k = 0; !/ready /.test(out); k++, await new Promise((r) => setTimeout(r, 20))) if (k > 1500) { c.kill('SIGKILL'); throw new Error(`no ready line: ${err}`); } // (30 s of 20 ms waits)
  const root = out.match(/ready (\S+)/)[1];
  assert.ok(fs.existsSync(root) && fs.readdirSync(root).filter((n) => n.startsWith('tg-')).length === 2, `${sig}: the folders are there before the signal`);
  c.kill(sig);
  const r = await end;
  return { ...r, root, err };
}

(async () => {
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const r = await stopped(sig);
    assert.equal(r.signal, sig, `${sig}: the process still ends by the signal (code ${r.code}): ${r.err}`);
    assert.ok(!fs.existsSync(r.root), `${sig}: root gone`); assert.deepEqual(roots(), []);
  }
  done.push('SIGTERM, SIGINT, SIGHUP: root gone, ended by the signal');
  { // its own handler, as tests/e2e-jobs.cjs main(): the handler exits; tmp-root leaves the exit to it
    const r = await stopped('SIGTERM', { handler: "process.on('SIGTERM', () => setTimeout(() => process.exit(143), 50));" });
    assert.equal(r.code, 143, 'own handler: its exit code'); assert.ok(!fs.existsSync(r.root), 'own handler: root gone');
    done.push('own SIGTERM handler exits 143: root gone');
  }
  done.push('a child and a grandchild use the owner root (os.tmpdir() = TG_TEST_TMP_ROOT), make no root of their own');

  // (3) SIGKILL, then the sweep of the next owner
  {
    const r = await stopped('SIGKILL');
    assert.equal(r.signal, 'SIGKILL'); assert.ok(fs.existsSync(r.root), 'SIGKILL: the root is left (nothing runs)');
    // times in s for utimes: "now" is the time this test's own root marker was written (a file time, not a clock read)
    const now = fs.statSync(path.join(TR.root, TR.MARK)).mtimeMs;
    const old = (now - TR.SWEEP_AGE_MS - 60000) / 1000;
    // the next owner right away: the root is young, it stays
    let n = runSync(`require(${JSON.stringify(MOD)})`);
    assert.equal(n.status, 0, n.stderr); assert.ok(fs.existsSync(r.root), 'a young root of a gone owner stays');
    // made-up neighbours: a root of a live owner (this test), a tgrun- folder without a marker, one with another's marker,
    // a tg-* folder, a file named like a root; all old
    const live = path.join(box, `tgrun-${process.pid}-abcdef`); fs.mkdirSync(live);
    fs.writeFileSync(path.join(live, TR.MARK), JSON.stringify({ made: 'tests/tmp-root.cjs', pid: process.pid, keep: false }));
    const nomark = path.join(box, 'tgrun-999999-ghijkl'); fs.mkdirSync(nomark);
    const wrong = path.join(box, 'tgrun-999998-mnopqr'); fs.mkdirSync(wrong); fs.writeFileSync(path.join(wrong, TR.MARK), JSON.stringify({ made: 'something else', pid: 999998 }));
    const other = path.join(box, 'tg-left-by-someone'); fs.mkdirSync(other);
    const file = path.join(box, 'tgrun-999997-stuvwx'); fs.writeFileSync(file, '');
    const kept = path.join(box, 'tgrun-999996-keepit'); fs.mkdirSync(kept); fs.writeFileSync(path.join(kept, TR.MARK), JSON.stringify({ made: 'tests/tmp-root.cjs', pid: 999996, keep: true }));
    for (const p of [r.root, path.join(r.root, TR.MARK), live, path.join(live, TR.MARK), nomark, wrong, path.join(wrong, TR.MARK), other, file, kept, path.join(kept, TR.MARK)]) fs.utimesSync(p, old, old);
    n = runSync(`require(${JSON.stringify(MOD)})`);
    assert.equal(n.status, 0, n.stderr);
    assert.ok(!fs.existsSync(r.root), 'the old root of a gone owner is taken away by the next owner');
    for (const p of [live, nomark, wrong, other, file, kept]) assert.ok(fs.existsSync(p), `the sweep left ${path.basename(p)}`);
    // the kept root goes after KEEP_AGE_MS
    const older = (now - TR.KEEP_AGE_MS - 60000) / 1000;
    fs.utimesSync(kept, older, older); fs.utimesSync(path.join(kept, TR.MARK), older, older);
    n = runSync(`require(${JSON.stringify(MOD)})`);
    assert.ok(!fs.existsSync(kept), 'a kept root goes after a day');
    for (const p of [live, nomark, wrong, other, file]) fs.rmSync(p, { recursive: true, force: true });
    done.push('SIGKILL: root left, taken by the next owner when old and its owner gone; live / unmarked / foreign / tg-* / young left');
  }
  { // TG_TEST_KEEP_TMP=1 keeps it and says where
    const r = runSync(script('0'), { TG_TEST_KEEP_TMP: '1' });
    assert.equal(r.status, 0, r.stderr); const m = /kept (\S+) \(TG_TEST_KEEP_TMP=1\)/.exec(r.stderr);
    assert.ok(m && fs.existsSync(m[1]), 'kept and said'); fs.rmSync(m[1], { recursive: true, force: true });
  }
  { // a made-up TG_TEST_TMP_ROOT without the marker: the process makes its own root
    const fake = path.join(box, 'not-a-root'); fs.mkdirSync(fake);
    const r = runSync(`const t = require(${JSON.stringify(MOD)}); console.log(t.owner, require('os').tmpdir())`, { TG_TEST_TMP_ROOT: fake, TG_TEST_SYSTEM_TMP: box });
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^true .*tgrun-/); fs.rmSync(fake, { recursive: true });
    assert.deepEqual(roots(), []);
  }

  // (4) machine slots: the fallback folder is in the system temp folder (a home without ~/.cache/venture-tools)
  {
    const home = path.join(box, 'home'); fs.mkdirSync(home);
    const r = runSync(`require(${JSON.stringify(MOD)}); console.log(require(${JSON.stringify(path.join(__dirname, 'machine-slots.cjs'))}).DEFAULT_DIR)`, { HOME: home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(path.dirname(r.stdout.trim()), box, 'machine slots: ' + r.stdout);
    fs.rmSync(home, { recursive: true });
    done.push('machine-slots fallback folder in the system temp folder, not in the root');
  }
  assert.deepEqual(roots(), []); assert.deepEqual(others(), []);

  // (5) static
  const problems = staticProblems(__dirname);
  assert.deepEqual(problems, [], 'test files that make temporary folders outside tests/tmp-root.cjs: load it first (see its head comment)');
  const made = {
    'a.cjs': "const fs = require('fs'), os = require('os');\nfs.mkdtempSync(os.tmpdir() + '/x-');\n",
    'b.cjs': "const os = require('os');\nconst d = os.tmpdir();\nrequire('./tmp-root.cjs');\n",
    'c.mjs': "import os from 'node:os';\nconst d = os.tmpdir();\n",
    'd.cjs': "const p = '/tmp/x';\n",
    'e.mjs': "const d = process.env.TMPDIR;\n",
    'ok.cjs': "require('./tmp-root.cjs');\nconst os = require('os');\nconst d = require('fs').mkdtempSync(os.tmpdir() + '/x-');\n",
    'ok.mjs': "import './tmp-root.cjs';\nimport os from 'node:os';\nconst d = os.tmpdir();\n",
    'ok2.cjs': "// mentions os.tmpdir() only in a comment\nconst x = 1;\n",
  };
  const fake = path.join(box, 'static'); fs.mkdirSync(fake);
  for (const [n, t] of Object.entries(made)) fs.writeFileSync(path.join(fake, n), t);
  assert.deepEqual(staticProblems(fake).map((p) => p.split(':')[0]).sort(), ['a.cjs', 'b.cjs', 'c.mjs', 'd.cjs', 'e.mjs'], 'the static check finds the made-up files');
  fs.rmSync(fake, { recursive: true });
  const files = testFiles(__dirname).filter((f) => usesTemp(fs.readFileSync(f, 'utf8')));
  done.push(`static: ${files.length} test files make temporary folders, each loads tests/tmp-root.cjs first; the check finds 5 of 5 made-up wrong files`);

  fs.rmSync(box, { recursive: true, force: true });
  console.log(done.join('\n'));
  console.log(`tmp-root: ${done.length} checks passed`);
})().catch((e) => { console.error(e); try { fs.rmSync(box, { recursive: true, force: true }); } catch {} process.exit(1); });

// ---------- the static check ----------
function testFiles(dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (d.name !== 'node_modules') out.push(...testFiles(p)); }
    else if (/\.(cjs|mjs|js)$/.test(d.name)) out.push(p);
  }
  return out;
}
// code without // comments (a line comment, or one after code) and without block comments
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[\s;,{}()])\/\/.*$/gm, '$1');
const TEMP = /mkdtemp|\btmpdir\s*\(|\bTMPDIR\b|['"`]\/tmp\b|\/private\/tmp\b|\/var\/folders\//;
const usesTemp = (t) => TEMP.test(code(t));
// files that must not load it: the module itself and machine-slots.cjs (its folder is shared between runs)
const ALLOWED = new Set(['tmp-root.cjs', 'tmp-root.test.cjs', 'machine-slots.cjs']);
function staticProblems(dir) {
  const out = [];
  for (const f of testFiles(dir)) {
    const rel = path.relative(dir, f);
    if (ALLOWED.has(rel)) continue;
    const t = code(fs.readFileSync(f, 'utf8'));
    const m = TEMP.exec(t);
    if (!m) continue;
    const line = t.slice(0, m.index).split('\n').length;
    if (/\.mjs$/.test(f)) {
      if (!/^\s*import\s+(?:[\w{}\s,*]+\s+from\s+)?['"]\.\/(?:\.\.\/)*(?:tests\/)?tmp-root\.cjs['"]/m.test(t)) out.push(`${rel}: line ${line} makes temporary folders; no import of ./tmp-root.cjs`);
    } else {
      const at = t.search(/require\(\s*['"](?:\.\.?\/)+(?:tests\/)?tmp-root\.cjs['"]\s*\)/);
      if (at < 0 || at > m.index) out.push(`${rel}: line ${line} makes temporary folders before or without require('./tmp-root.cjs')`);
    }
  }
  // tests/paths.cjs loads it (every script that opens Chromium)
  if (fs.existsSync(path.join(dir, 'paths.cjs')) && !/^require\('\.\/tmp-root\.cjs'\);/m.test(fs.readFileSync(path.join(dir, 'paths.cjs'), 'utf8'))) out.push('paths.cjs: no require(\'./tmp-root.cjs\') line');
  return out;
}
