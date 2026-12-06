// Machine slots: heavy test work (a browser e2e job, a release build, a script that opens Chromium) runs only while it
// holds a slot, and the slots are shared by every checkout on this machine, so several checkouts testing at once
// cannot add up past what the machine holds. No free slot: wait (a line every 30 s says who holds the slots).
//
// The numbers. Measured: the largest RSS summed over a full e2e run, commit 12815216 on this 10-core, 16 GB Mac
// (the record 2026-12-02-e2e-fast-review.md, its first table): 1 job 4.1 GB, 4 jobs 3.9-4.9 GB (3 runs), 6 jobs
// 5.6 GB. Nothing else here is measured; these are chosen:
//   - 1.2 GB a job (JOB_GB) for the memory bound: 4.9 GB / 4, the largest 4-job run. From 1 to 6 jobs the same table
//     grows by about 0.3 GB a job, so 1.2 GB overstates a job and errs toward fewer slots.
//   - a release build takes weight 1, the smallest weight (its memory is not measured here)
//   - total slots = the smallest of 6 (the most jobs measured), 60% of the cores (each job keeps a Node process and a
//     Chromium busy) and half the memory in 1.2 GB jobs; 10 cores and 16 GB give 6. MACHINE_SLOTS_TOTAL sets it. Runs
//     with other totals follow the smallest total among the live holders (each slot carries its taker's total), so a
//     larger MACHINE_SLOTS_TOTAL cannot get past the holders of a smaller one.
//   - a free slot is not taken while the 1-minute load average is over 2 x the cores or less than 2 GB is free
//     (macOS: free + inactive + speculative pages of vm_stat; Linux: MemAvailable; else os.freemem())
//   - the wait ends after 45 min (MACHINE_SLOTS_WAIT_S) with exit code 75 (EX_TEMPFAIL: try again later)
//
// One slot = one file slot-<n> in the slots folder, made whole with link(2), which fails when the name exists: two
// takers never get the same slot. The folder: MACHINE_SLOTS_DIR, else ~/.cache/venture-tools/slots when
// ~/.cache/venture-tools is there (the test tools' folder of tests/paths.cjs: shared by every checkout and every shell
// of the user, whatever their TMPDIR), else <os temp folder>/machine-slots-<uid> (nothing new in a home folder that
// does not have it; the system one, TG_TEST_SYSTEM_TMP, inside a test run of tests/tmp-root.cjs). Inside a slot: the holder's PID and start time, its checkout, what it runs and its total. Taking
// and clearing happen under one folder lock, so a slot just given back and taken again is never cleared as the old
// holder's. A slot whose PID is gone, or whose PID now belongs to a process started at another time (a reused PID;
// start times are read from ps in one fixed time zone and language), is cleared by the next taker, so a holder killed
// outright (SIGKILL) frees its slots too. A process that holds a slot passes MACHINE_SLOT_HELD to what it starts: a
// test run inside a job does not take a second slot (it would wait for its own parent).
//
// MACHINE_SLOTS=off runs without slots; the e2e's last line then says "slots: off", and names any other setting that is
// not the default (total, folder, made-up load or memory), which deploy.sh copies into its record line. While nothing
// of a process runs yet, every second wait line also goes to the file descriptor MACHINE_SLOTS_SAY_FD (deploy.sh: its
// own stderr, so a waiting deploy shows a line about once a minute rather than only in its logs). A slots folder that
// cannot be used fails the run with a sentence: nothing passes without a slot unless slots are off.
//
//   node tests/machine-slots.cjs status                       who holds how many slots
//   node tests/machine-slots.cjs run [--weight N] [--kind K] -- <command…>   take N slots, run, give them back
//   node tests/machine-slots.cjs clear-dead                   clear the slots of processes that are gone
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const GB = 1024 ** 3;
const MAX_TOTAL = 6, JOB_GB = 1.2, CPU_SHARE = 0.6, LOAD_PER_CORE = 2, MIN_FREE = 2 * GB;
const EX_TEMPFAIL = 75;
const TOOLS_DIR = path.join(os.homedir(), '.cache', 'venture-tools');
const DEFAULT_DIR = fs.existsSync(TOOLS_DIR) ? path.join(TOOLS_DIR, 'slots')
  : path.join(process.env.TG_TEST_SYSTEM_TMP || os.tmpdir(), `machine-slots-${typeof process.getuid === 'function' ? process.getuid() : os.userInfo().username}`);

// settings from the environment; a value that is not a number fails (a typo must not run without limits)
function settings(env = process.env) {
  const mode = env.MACHINE_SLOTS === undefined || env.MACHINE_SLOTS === '' ? 'on' : env.MACHINE_SLOTS;
  if (mode !== 'on' && mode !== 'off') throw new Error(`machine slots: MACHINE_SLOTS=${JSON.stringify(mode)}: use on or off`);
  const num = (name, def, min, max) => {
    const v = env[name];
    if (v === undefined || v === '') return def;
    if (!/^[0-9]+(\.[0-9]+)?$/.test(v) || +v < min || +v > max) throw new Error(`machine slots: ${name}=${JSON.stringify(v)}: use a number from ${min} to ${max}`);
    return +v;
  };
  const cpus = os.cpus().length, mem = os.totalmem();
  const auto = Math.max(1, Math.min(MAX_TOTAL, Math.floor(cpus * CPU_SHARE), Math.floor((mem / GB) * 0.5 / JOB_GB)));
  const total = num('MACHINE_SLOTS_TOTAL', auto, 1, 64);
  if (!Number.isInteger(total)) throw new Error(`machine slots: MACHINE_SLOTS_TOTAL=${env.MACHINE_SLOTS_TOTAL}: use a whole number`);
  return {
    off: mode === 'off', dir: path.resolve(env.MACHINE_SLOTS_DIR || DEFAULT_DIR), total, auto, cpus,
    maxLoad: LOAD_PER_CORE * cpus, minFree: MIN_FREE,
    waitMs: num('MACHINE_SLOTS_WAIT_S', 2700, 0, 86400) * 1000,
    pollMs: num('MACHINE_SLOTS_POLL_MS', 2000, 10, 60000),
    sayMs: num('MACHINE_SLOTS_SAY_S', 30, 0.01, 3600) * 1000,
    // made-up load and free memory for the tests of this file (said in the e2e's last line when used)
    testLoad: env.MACHINE_SLOTS_TEST_LOAD === undefined ? null : num('MACHINE_SLOTS_TEST_LOAD', 0, 0, 1e6),
    testFreeMb: env.MACHINE_SLOTS_TEST_FREE_MB === undefined ? null : num('MACHINE_SLOTS_TEST_FREE_MB', 0, 0, 1e9),
    sayFd: sayFd(env.MACHINE_SLOTS_SAY_FD),
  };
}

function sayFd(v) {
  if (v === undefined || v === '') return null;
  if (!/^[0-9]+$/.test(v) || +v < 3 || +v > 255) throw new Error(`machine slots: MACHINE_SLOTS_SAY_FD=${JSON.stringify(v)}: use a file descriptor from 3 to 255`);
  return +v;
}

// ---------- processes ----------
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// the start time ps gives, always in one time zone and language: ps writes it in the caller's TZ and LC_ALL, and two
// takers with other ones would see a live holder as a reused PID (review 2026-12-03). null when ps cannot say
const PS_ENV = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
// ps and vm_stat get 5 s (a stuck one must not hold the folder lock): past it a start time is unknown (the live PID
// counts), a parent is not found (no cover from MACHINE_SLOT_HELD) and free memory falls back to os.freemem()
const PS_MS = 5000;
const START_FORM = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$/; // Wed Dec  2 16:49:28 2026
function startOf(pid) {
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: PS_ENV, stdio: ['ignore', 'pipe', 'ignore'], timeout: PS_MS }).trim() || null; } catch { return null; }
}
let ownStart;
const myStart = () => (ownStart === undefined ? (ownStart = startOf(process.pid)) : ownStart);
// gone, or its PID now names a process started at another time
function gone(rec) {
  if (!rec || !Number.isInteger(rec.pid) || rec.pid <= 0) return true;
  if (!alive(rec.pid)) return true;
  // a start time in another form (written by an earlier version of this file) says nothing: the live PID counts
  if (typeof rec.start !== 'string' || !START_FORM.test(rec.start)) return false;
  const s = startOf(rec.pid);
  return !!(s && s !== rec.start);
}
function isAncestor(pid) {
  let p = process.ppid;
  for (let i = 0; i < 64 && p > 1; i++) {
    if (p === pid) return true;
    try { p = +execFileSync('ps', ['-o', 'ppid=', '-p', String(p)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: PS_MS }).trim(); } catch { return false; }
  }
  return false;
}
// the checkout this runs in: the nearest folder up from here with a .git
function checkout(from = process.cwd()) {
  for (let d = path.resolve(from); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return path.resolve(from);
  }
}

// ---------- the machine ----------
function freeBytes() {
  if (process.platform === 'darwin') {
    try {
      const t = execFileSync('vm_stat', { encoding: 'utf8', timeout: PS_MS });
      const page = +(/page size of (\d+) bytes/.exec(t) || [])[1] || 4096;
      const n = (k) => +((new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm').exec(t) || [])[1] || 0);
      return (n('free') + n('inactive') + n('speculative')) * page;
    } catch { return os.freemem(); }
  }
  try { const m = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8')); if (m) return +m[1] * 1024; } catch {}
  return os.freemem();
}
function machine(cfg) {
  const load = cfg.testLoad !== null ? cfg.testLoad : os.loadavg()[0];
  const free = cfg.testFreeMb !== null ? cfg.testFreeMb * 1024 * 1024 : freeBytes();
  const why = load > cfg.maxLoad ? `load ${load.toFixed(1)} > ${cfg.maxLoad} (2 x ${cfg.cpus} cores)`
    : free < cfg.minFree ? `free memory ${(free / GB).toFixed(1)} GB < ${cfg.minFree / GB} GB` : null;
  return { load, free, why };
}

// ---------- the slots folder ----------
function ensureDir(cfg) {
  try { fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 }); } catch (e) { throw new Error(`machine slots: cannot make the slots folder ${cfg.dir}: ${e.message}`); }
  try { fs.accessSync(cfg.dir, fs.constants.W_OK | fs.constants.R_OK); if (!fs.statSync(cfg.dir).isDirectory()) throw new Error('not a folder'); } catch (e) { throw new Error(`machine slots: cannot use the slots folder ${cfg.dir}: ${e.message}`); }
}
function readSlots(cfg) {
  let names;
  try { names = fs.readdirSync(cfg.dir); } catch (e) { throw new Error(`machine slots: cannot read the slots folder ${cfg.dir}: ${e.message}`); }
  const out = [];
  for (const n of names) {
    if (!/^slot-\d+$/.test(n)) continue;
    const file = path.join(cfg.dir, n);
    let rec = null, mtime = 0;
    try { mtime = fs.statSync(file).mtimeMs; rec = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') continue; rec = null; }
    out.push({ file, name: n, rec, mtime });
  }
  return out.sort((a, b) => +a.name.slice(5) - +b.name.slice(5));
}
// the folder lock (a file made with O_EXCL; named .clean-lock since its first version, which locked only the
// clearing): taking and clearing run under it, one process at a time. A slot judged dead was otherwise sometimes a slot
// its holder had just given back and another taker had just made under the same name: the clearer removed a live
// slot and 4 ran on 3 slots (seen 2026-12-03, 1 test run in 4). Busy for up to about 1 s: { done: false }.
const nap = new Int32Array(new SharedArrayBuffer(4));
function withLock(cfg, fn) {
  const lock = path.join(cfg.dir, '.clean-lock');
  const me = JSON.stringify({ pid: process.pid, start: myStart(), token: crypto.randomBytes(8).toString('hex') });
  for (let i = 0; i < 100; i++) {
    try { fs.writeFileSync(lock, me, { flag: 'wx', mode: 0o600 }); }
    catch (e) {
      if (e.code !== 'EEXIST') throw new Error(`machine slots: cannot write in the slots folder ${cfg.dir}: ${e.message}`);
      let text = null, owner = null, age = 0;
      try { text = fs.readFileSync(lock, 'utf8'); age = Date.now() - fs.statSync(lock).mtimeMs; owner = JSON.parse(text); } catch {}
      // left by a process that is gone (or held far longer than any taker needs): removed if it is still that lock
      if (text !== null && ((owner && gone(owner)) || age > 30000 || (!owner && age > 5000))) {
        try { if (fs.readFileSync(lock, 'utf8') === text) fs.unlinkSync(lock); } catch {}
        continue;
      }
      Atomics.wait(nap, 0, 0, 10);
      continue;
    }
    try { return { done: true, value: fn() }; } finally { try { if (fs.readFileSync(lock, 'utf8') === me) fs.unlinkSync(lock); } catch {} }
  }
  return { done: false };
}
// under the lock: clears the slots (and half-made files) of processes that are gone; returns how many slots it cleared
function clearDeadLocked(cfg) {
  let n = 0;
  for (const s of readSlots(cfg)) if (s.rec ? gone(s.rec) : Date.now() - s.mtime > 60000) { try { fs.unlinkSync(s.file); n++; } catch {} } // unreadable: only once it is a minute old
  let names;
  try { names = fs.readdirSync(cfg.dir); } catch (e) { throw new Error(`machine slots: cannot read the slots folder ${cfg.dir}: ${e.message}`); }
  for (const t of names) {
    const m = /^\.tmp-(\d+)-/.exec(t);
    if (m && !alive(+m[1])) { try { fs.unlinkSync(path.join(cfg.dir, t)); } catch {} }
  }
  return n;
}
function clearDead(cfg) { const r = withLock(cfg, () => clearDeadLocked(cfg)); return r.done ? r.value : 0; }

// ---------- taking and giving back ----------
const held = new Set(); // this process's slots
let exitHook = false;
function remember(slot) {
  held.add(slot);
  // what this process starts runs inside its slot
  process.env.MACHINE_SLOT_HELD = JSON.stringify({ pid: process.pid, start: myStart(), dir: slot.dir });
  if (!exitHook) { exitHook = true; process.on('exit', () => { for (const s of [...held]) s.release(); }); }
}
function makeSlot(cfg, rec, files) {
  const slot = {
    id: rec.id, dir: cfg.dir, files, weight: rec.weight, kind: rec.kind,
    release() {
      if (!held.has(slot)) return;
      for (const f of files) { try { if (JSON.parse(fs.readFileSync(f, 'utf8')).id === rec.id) fs.unlinkSync(f); } catch {} }
      held.delete(slot);
      if (!held.size) delete process.env.MACHINE_SLOT_HELD;
    },
  };
  return slot;
}
const noSlot = (why) => ({ id: null, files: [], weight: 0, kind: why, release() {} });
// inside a process that holds a slot (its parent or further up): covered by that slot
function coveredByParent(env = process.env) {
  if (!env.MACHINE_SLOT_HELD) return false;
  let h; try { h = JSON.parse(env.MACHINE_SLOT_HELD); } catch { return false; }
  if (!h || !Number.isInteger(h.pid) || h.pid === process.pid || typeof h.dir !== 'string') return false;
  if (gone(h) || !isAncestor(h.pid)) return false;
  try { return readSlots({ dir: h.dir }).some((s) => s.rec && s.rec.pid === h.pid); } catch { return false; }
}
// the total in force: this run's, or a smaller one a live holder took its slots with
function totalNow(cfg, slots) {
  return Math.min(cfg.total, ...slots.map((s) => s.rec && s.rec.total).filter((t) => Number.isInteger(t) && t >= 1));
}
const heldSaid = (n, cfg, total) => `${n} of ${total} slots held${total < cfg.total ? ` (a holder's MACHINE_SLOTS_TOTAL=${total} is in force; this run's is ${cfg.total})` : ''}`;
// one try: { slot } or { wait: reason, holders }
function tryTake(cfg, { weight = 1, kind = 'job', tree = checkout() } = {}) {
  ensureDir(cfg);
  if (weight > cfg.total) throw new Error(`machine slots: weight ${weight} is more than all ${cfg.total} slots`);
  const r = withLock(cfg, () => {
    clearDeadLocked(cfg);
    const slots = readSlots(cfg), total = totalNow(cfg, slots);
    if (slots.length + weight > total) return { wait: heldSaid(slots.length, cfg, total), holders: slots };
    const m = machine(cfg);
    if (m.why) return { wait: m.why, holders: slots };
    const rec = { id: crypto.randomBytes(8).toString('hex'), pid: process.pid, start: myStart(), tree, kind, weight, total: cfg.total, at: new Date().toISOString() };
    const tmp = path.join(cfg.dir, `.tmp-${process.pid}-${rec.id}`);
    try { fs.writeFileSync(tmp, JSON.stringify(rec) + '\n', { flag: 'wx', mode: 0o600 }); } catch (e) { throw new Error(`machine slots: cannot write in the slots folder ${cfg.dir}: ${e.message}`); }
    const got = [];
    try {
      for (let k = 0; k < total && got.length < weight; k++) {
        const f = path.join(cfg.dir, `slot-${k}`);
        try { fs.linkSync(tmp, f); got.push(f); } catch (e) { if (e.code !== 'EEXIST') throw new Error(`machine slots: cannot write in the slots folder ${cfg.dir}: ${e.message}`); }
      }
    } finally { try { fs.unlinkSync(tmp); } catch {} }
    const slot = makeSlot(cfg, rec, got);
    held.add(slot); // so release() below gives back a part
    if (got.length < weight) { slot.release(); const now = readSlots(cfg); return { wait: heldSaid(now.length, cfg, totalNow(cfg, now)), holders: now }; }
    remember(slot);
    return { slot };
  });
  if (r.done) return r.value;
  let holders = []; try { holders = readSlots(cfg); } catch {}
  return { wait: 'the slots folder is busy', holders };
}

const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`; };
function holdersSaid(holders) {
  const groups = new Map();
  for (const h of holders) {
    const k = h.rec ? h.rec.id : h.name;
    if (!groups.has(k)) groups.set(k, { rec: h.rec, n: 0 });
    groups.get(k).n++;
  }
  return [...groups.values()].map(({ rec, n }) => (rec ? `${path.basename(rec.tree || '?')} ${rec.kind}${n > 1 ? ' x' + n : ''} ${ago(Date.now() - Date.parse(rec.at))} (pid ${rec.pid})` : '(unreadable slot)')).join(', ') || 'none';
}
function waitLine(r, weight, cfg, since) {
  return `machine slots: waiting ${ago(Date.now() - since)} for ${weight} slot${weight > 1 ? 's' : ''} (${r.wait}); held: ${holdersSaid(r.holders)}`;
}
// a wait line: to `say` (stderr: the run's log); while nothing of this process runs yet, every second one also to
// MACHINE_SLOTS_SAY_FD (a deploy's screen)
function sayWait(cfg, say, line, count) {
  say(line);
  if (cfg.sayFd !== null && !held.size && count % 2 === 0) { try { fs.writeSync(cfg.sayFd, line + '\n'); } catch {} }
}
function timeoutError(r, weight, cfg) {
  return Object.assign(new Error(`machine slots: no slot after ${ago(cfg.waitMs)} of waiting (${r.wait}; held: ${holdersSaid(r.holders)}); nothing was run. Try again later; MACHINE_SLOTS_WAIT_S sets the wait, MACHINE_SLOTS=off runs without slots`), { exitCode: EX_TEMPFAIL, code: 'SLOTS_TIMEOUT' });
}

// take({ weight, kind, until, say }): resolves to a slot. Waits while none is free; `until()` true -> resolves to null
// (then there is no time limit: the caller stops waiting itself). Rejects after the wait limit (exitCode 75) or when the
// slots folder cannot be used.
async function take(opts = {}) {
  const cfg = settings();
  if (cfg.off) return noSlot('off');
  if (coveredByParent()) return noSlot('inside a held slot');
  const weight = opts.weight || 1, say = opts.say || ((l) => console.error(l)), t0 = Date.now();
  let lastSay = t0, said = 0;
  for (;;) {
    const r = tryTake(cfg, opts);
    if (r.slot) return r.slot;
    if (opts.until && opts.until()) return null;
    if (!opts.until && Date.now() - t0 >= cfg.waitMs) throw timeoutError(r, weight, cfg);
    if (Date.now() - lastSay >= cfg.sayMs) { lastSay = Date.now(); sayWait(cfg, say, waitLine(r, weight, cfg, t0), ++said); }
    await new Promise((res) => setTimeout(res, cfg.pollMs));
  }
}
// the same, blocking (for a script before it starts anything)
function takeSync(opts = {}) {
  const cfg = settings();
  if (cfg.off) return noSlot('off');
  if (coveredByParent()) return noSlot('inside a held slot');
  const weight = opts.weight || 1, say = opts.say || ((l) => console.error(l)), t0 = Date.now();
  let lastSay = t0, said = 0;
  for (;;) {
    const r = tryTake(cfg, opts);
    if (r.slot) return r.slot;
    if (Date.now() - t0 >= cfg.waitMs) throw timeoutError(r, weight, cfg);
    if (Date.now() - lastSay >= cfg.sayMs) { lastSay = Date.now(); sayWait(cfg, say, waitLine(r, weight, cfg, t0), ++said); }
    Atomics.wait(nap, 0, 0, cfg.pollMs);
  }
}
// a slot or the end of the process: the reason after `prefix`, exit 75 after the wait limit, else 1
function takeSyncOrExit(opts, prefix = '') {
  try { return takeSync(opts); } catch (e) { console.error(prefix + e.message); process.exit(e.exitCode || 1); }
}
async function takeOrExit(opts, prefix = '') {
  try { return await take(opts); } catch (e) { console.error(prefix + e.message); process.exit(e.exitCode || 1); }
}
// for tests/e2e-jobs.cjs: job k's slot (the first job has the one taken before the test files were made); a later job
// waits until a slot is free or there is nothing left to hand out; a slots folder that fails mid-run is a failure
function forJob(k, first, until, onError) {
  if (k === 0) return Promise.resolve(first);
  return take({ kind: 'e2e-job', until }).catch((e) => { onError(e); return null; });
}
// for tests/paths.cjs: a script run on its own that opens Chromium (its source calls chromium.launch) takes one slot
// before it starts; tests/e2e.cjs (`skip`) takes its own
function forScript(main, skip) {
  if (!main || held.size) return;
  const file = path.resolve(main);
  if (file === skip) return;
  let src = ''; try { src = fs.readFileSync(file, 'utf8'); } catch { return; }
  if (!/chromium\.launch\(/.test(src)) return;
  takeSyncOrExit({ kind: 'chromium:' + path.basename(file) }, path.basename(file) + ': ');
}
// for research/_harness.cjs: a measuring script's browser takes one slot unless this process holds one already
// (tests/paths.cjs took it) or runs inside a held slot; given back with slot.release() or at exit
async function forBrowser(kind) {
  if (held.size) return noSlot('held by this process');
  return takeOrExit({ kind }, kind + ': ');
}
// for the e2e's last line: " · slots: on, 6 total" | " · slots: off" | anything not the default named, e.g.
// " · slots: on, 64 total (MACHINE_SLOTS_TOTAL; default 6), folder /x, test values (MACHINE_SLOTS_TEST_LOAD/_FREE_MB)"
function said() {
  let cfg; try { cfg = settings(); } catch (e) { return ` · slots: ${e.message}`; }
  if (cfg.off) return ' · slots: off';
  const extra = [cfg.dir !== DEFAULT_DIR && `folder ${cfg.dir}`, (cfg.testLoad !== null || cfg.testFreeMb !== null) && 'test values (MACHINE_SLOTS_TEST_LOAD/_FREE_MB)'].filter(Boolean);
  return ` · slots: on, ${cfg.total} total${cfg.total !== cfg.auto ? ` (MACHINE_SLOTS_TOTAL; default ${cfg.auto})` : ''}${extra.length ? ', ' + extra.join(', ') : ''}`;
}

// ---------- command line ----------
function status(cfg) {
  ensureDir(cfg);
  const slots = readSlots(cfg), m = machine(cfg);
  const lines = [`machine slots: ${slots.length} of ${cfg.total} held (folder ${cfg.dir}); load ${m.load.toFixed(1)} (waits over ${cfg.maxLoad}), free ${(m.free / GB).toFixed(1)} GB (waits under ${cfg.minFree / GB} GB)`];
  const groups = new Map();
  for (const s of slots) { const k = s.rec ? s.rec.id : s.name; if (!groups.has(k)) groups.set(k, { rec: s.rec, names: [] }); groups.get(k).names.push(s.name); }
  for (const { rec, names } of groups.values()) {
    lines.push(rec ? `  ${names.join(',')}  ${rec.kind}  pid ${rec.pid}  ${ago(Date.now() - Date.parse(rec.at))}  ${rec.tree}${gone(rec) ? '  (gone: cleared at the next take)' : ''}` : `  ${names.join(',')}  (unreadable)`);
  }
  return lines.join('\n');
}
async function cli(argv) {
  const cmd = argv[0];
  if (cmd === 'status') { console.log(status(settings())); return 0; }
  if (cmd === 'clear-dead') { const cfg = settings(); ensureDir(cfg); console.log(`machine slots: cleared ${clearDead(cfg)} slots of processes that are gone`); return 0; }
  if (cmd === 'run') {
    const dd = argv.indexOf('--');
    if (dd < 0 || dd === argv.length - 1) throw new Error('usage: machine-slots.cjs run [--weight N] [--kind K] -- <command…>');
    const opts = { weight: 1, kind: 'run' };
    for (let i = 1; i < dd; i++) {
      if (argv[i] === '--weight' && /^[1-9][0-9]*$/.test(argv[i + 1] || '')) opts.weight = +argv[++i];
      else if (argv[i] === '--kind' && /^[\w:.-]+$/.test(argv[i + 1] || '')) opts.kind = argv[++i];
      else throw new Error(`machine-slots.cjs run: unknown or bad option ${argv[i]} ${argv[i + 1] || ''}`.trim());
    }
    const slot = await take(opts);
    const [bin, ...args] = argv.slice(dd + 1);
    return await new Promise((resolve) => {
      const c = spawn(bin, args, { stdio: 'inherit' });
      const fwd = {};
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, (fwd[sig] = () => { try { c.kill(sig); } catch {} }));
      c.on('error', (e) => { console.error(`machine-slots.cjs run: ${bin}: ${e.message}`); slot.release(); resolve(127); });
      c.on('exit', (code, signal) => { slot.release(); resolve(code !== null ? code : 128 + (os.constants.signals[signal] || 0)); });
    });
  }
  throw new Error('usage: node tests/machine-slots.cjs status | clear-dead | run [--weight N] [--kind K] -- <command…>');
}

module.exports = { settings, take, takeSync, takeOrExit, takeSyncOrExit, forJob, forScript, forBrowser, said, status, clearDead, readSlots, coveredByParent, startOf, EX_TEMPFAIL, DEFAULT_DIR };

if (require.main === module) {
  cli(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = e.exitCode || 1; });
}
