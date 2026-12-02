// Time that grows in step with the input: one helper for the Node tests (tests/*.mjs) and the shared harness
// (tests/hostile.mjs). A fixed limit in ms fails on a loaded or slowed machine and says nothing about the code; the
// ratio of two times taken the same moment on inputs of two sizes does not move with the machine, and still shows a
// cost that grows with the square of the input (3 times the input: about 3 times the time when linear, 9 when square).
//
//   await linear(check, { name, make, sizes = [100000, 300000], ratio = 5, floor = 20, cap = null, runs = 3 })
//     check(condition, message): the test's own assertion (assert.ok, or a pass/fail counter)
//     make(n): builds the input of size n (outside the timing) and returns the function to time (sync or async)
//     Each size: one warm-up call, then the smallest of `runs` calls, the two sizes in turn, timed as processor time
//     of this process (process.cpuUsage(): waiting while other programs run is not counted; the ceiling is wall time).
//     All threads of the process count (Blob reads, decompression on the thread pool), but a wait on a timer, a file,
//     the network or another process does not: work like that is not timed with linear() (none is, 2026-12-02). ratio: time(sizes[1]) / time(sizes[0]) must stay under it; over it, the pair is
//     timed again from the start, up to `attempts` (3) times, and fails only when over every time. Not compared when
//     the smaller size takes under `floor` ms: there the timer and the garbage collector are as large as the work (the
//     larger size can then take 8 times as long on a busy machine with no square cost; 2026-12-02). A full garbage
//     collection runs before each timed call, outside the timing.
//     cap: an absolute ceiling in ms for the larger size, for a run that hangs; generous on purpose (not a speed goal).
//     measure: the pair timer (for tests/harness.test.mjs only: a made-up timer that answers without a clock).
//     Returns { a, b, ratio, compared, tries } (processor ms).
//
//   TIMING_MUTANT=square (environment, to show the checks catch a square cost): each timed call also does a pass over m
//   units for each of m units, m in step with the input — the shape of a quadratic defect (a scan of the whole input
//   for every step through it) — sized to take twice the call's own time (at least 2 x floor) at the smaller size,
//   so the work's own time cannot hide it. The ratio checks are then
//   recorded instead of asserted and the caps are not checked; at exit one line says how many were caught, and the
//   exit code is 1 when any compared check missed it or nothing was compared.
import v8 from 'node:v8';
import vm from 'node:vm';

// the processor time of this process (all its threads, the garbage collector's too) in ms: time spent waiting for a
// processor while other programs run is not in it (2026-12-02: wall-clock ratios of linear work reached 9.7 with every
// core busy; the judge's run: 10 false failures in 27)
export const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

export const MUTANT = process.env.TIMING_MUTANT === 'square';
export const ATTEMPTS = 3;
const seen = { checks: 0, caught: 0, missed: [] };
if (MUTANT) process.on('exit', (code) => {
  console.log(`timing mutant (square): caught ${seen.caught} of ${seen.checks} ratio checks${seen.missed.length ? '; not caught: ' + seen.missed.join(' | ') : ''}`);
  if (!code && (seen.missed.length || !seen.checks)) process.exitCode = 1;
});

// the defect of the mutant: for each of m units, a pass over all m (sink keeps the work from being left out)
let sink = 0;
const square = (m) => { let acc = 0; for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) acc = (acc + ((i ^ j) & 7)) | 0; sink ^= acc; return sink; };
// the m for which square(m) takes about `ms` on this machine now
function squareUnits(ms) {
  let m = 500, t = 0;
  for (;;) { square(m); const t0 = cpu(); square(m); t = cpu() - t0; if (t >= 5 || m > 1e6) break; m *= 2; }
  return Math.max(1, Math.round(m * Math.sqrt(ms / Math.max(t, 0.001))));
}

// the smallest processor time of `runs` calls after one warm-up call (ms)
export async function bestOf(fn, runs = 3) {
  await fn();                                                  // warm-up: compile and first allocations out of the timing
  let best = Infinity;
  for (let i = 0; i < runs; i++) { const t = cpu(); await fn(); best = Math.min(best, cpu() - t); }
  return best;
}

// a timed run: { value, ms } (for a test that reports a time; an assertion on time goes through linear())
export async function elapsed(fn) { const t = performance.now(); const value = await fn(); return { value, ms: performance.now() - t }; }

// a full garbage collection before each timed call, outside the timing: garbage left by the call before (larger after
// the larger input) is otherwise collected inside the next one, and on a busy machine that collection is slow
// (2026-12-02: 1,000,000-byte inputs under 20 ms took 8 times as long at 3,000,000 with every core busy)
const gc = (() => { try { v8.setFlagsFromString('--expose-gc'); return vm.runInNewContext('gc'); } catch { return () => {}; } })();
// both sizes timed in turn (small, large, small, large …), so a change of load on the machine falls on both sides;
// returns the smallest processor time and the smallest wall time of each size
async function pair(fa, fb, runs) {
  await fa(); await fb();                                      // warm-up: compile and first allocations out of the timing
  let a = Infinity, b = Infinity, wa = Infinity, wb = Infinity;
  for (let i = 0; i < runs; i++) {
    gc(); let c = cpu(), t = performance.now(); await fa(); wa = Math.min(wa, performance.now() - t); a = Math.min(a, cpu() - c);
    gc(); c = cpu(); t = performance.now(); await fb(); wb = Math.min(wb, performance.now() - t); b = Math.min(b, cpu() - c);
  }
  return [a, b, wa, wb];
}

export async function linear(check, { name, make, sizes = [100000, 300000], ratio = 5, floor = 20, cap = null, runs = 3, attempts = ATTEMPTS, measure = pair }) {
  if (typeof check !== 'function' || typeof make !== 'function' || !name) throw new Error('linear(check, { name, make, … })');
  const [s0, s1] = sizes;
  if (!(s1 > s0 && s0 > 0)) throw new Error(`linear ${name}: sizes must grow (${sizes})`);
  // the mutant: a scan of m units for each of m units (m in step with the input) added to the timed work, m set so that
  // at the smaller size it takes 2 x the larger of the work's own time and floor (a real square cost at 100,000 units
  // would be far larger still)
  let m0 = 0;
  if (MUTANT) { const once = await bestOf(make(s0), runs); m0 = squareUnits(2 * Math.max(once, floor)); }
  const timed = (n) => {
    const fn = make(n);
    if (!MUTANT) return fn;
    const m = Math.round(m0 * n / s0);
    return async () => { await fn(); square(m); };
  };
  const fa = timed(s0), fb = timed(s1);
  // a ratio over the limit is measured again from the start, up to `attempts` times: a load that comes and goes passes
  // on one of them, a square cost is over the limit every time (2026-12-02: 10 false failures in 27 runs with the
  // machine full, measured once)
  let a, b, r, compared, tries = 0, minB = Infinity;
  for (;;) {
    tries++;
    let wb;
    [a, b, , wb] = await measure(fa, fb, runs);
    minB = Math.min(minB, wb);                                 // the ceiling is on wall time (a run that hangs)
    r = b / Math.max(a, 0.001); compared = a >= floor;
    if (!compared || r < ratio || tries >= attempts) break;
  }
  const said = `${name}: ${s0.toLocaleString('en-US')} ${a.toFixed(1)} ms, ${s1.toLocaleString('en-US')} ${b.toFixed(1)} ms`;
  const over = compared && r >= ratio;
  if (MUTANT) {
    if (compared) { seen.checks++; if (over) seen.caught++; else seen.missed.push(`${said} (ratio ${r.toFixed(2)} < ${ratio})`); }
    else seen.missed.push(`${said} (smaller size under ${floor} ms, not compared)`);
    return { a, b, ratio: r, compared, tries };
  }
  if (compared) check(!over, `${said} (ratio ${r.toFixed(2)}, limit ${ratio}; ${(s1 / s0).toFixed(1)} times the input; over the limit ${tries} of ${tries} times)`);
  if (cap != null) check(minB < cap, `${said} (ceiling ${cap} ms at ${s1.toLocaleString('en-US')})`);
  return { a, b, ratio: r, compared, tries };
}
