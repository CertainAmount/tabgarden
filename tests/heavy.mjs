// src/heavy.js parts that run without a page: tally (totals refused before they pass the limit, with the limit in the
// error), clip (preview text cut without splitting a UTF-16 pair), pacer (Stop between slices), newest (a newer ask
// wins), workerJobs with a stand-in Worker (Stop, the quiet timer, late answers). The counted line and the real worker
// are measured in the browser (tests/heavy-e2e.cjs). Exit code 0 when
// every check holds.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = await import(path.join(SITE, 'src/heavy.js'));

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

{ // tally: four totals, each refused before it passes, with what, limit and the total it would have been
  const t = H.tally({ input: { limit: 100, code: 'total' }, unpacked: { limit: 1000 }, items: { limit: 3 }, out: { limit: 50, code: 'outBig' } });
  eq(t.add('input', 60), 60, 'input 60 of 100');
  let e = null; try { t.add('input', 41, { file: 'b.ics' }); } catch (x) { e = x; }
  ok(e instanceof H.LimitError && e.code === 'total', 'over the input limit: LimitError with the limit\'s code');
  eq(e.info, { file: 'b.ics', what: 'input', limit: 100, got: 101 }, 'the error holds the limit and the total');
  ok(/101 over the limit of 100/.test(e.message), 'the message says both numbers');
  eq([t.used('input'), t.left('input'), t.fits('input', 40), t.fits('input', 41)], [60, 40, true, false], 'nothing added when refused');
  t.add('items', 3); assert.throws(() => t.add('items', 1), /items: 4 over the limit of 3/); n++;
  assert.throws(() => t.add('nothing', 1), /no limit for nothing/); n++;
  assert.throws(() => t.add('out', -1), /not a count/); n++;
  // only finite numbers 0 and up are counts ('5' twice would join to '055')
  for (const bad of ['5', null, true, NaN, Infinity, undefined, {}]) { assert.throws(() => t.add('unpacked', bad), /not a count/, 'not a count: ' + String(bad)); n++; }
  eq([t.used('unpacked'), t.fits('unpacked', '5'), t.fits('unpacked', NaN)], [0, false, false], 'nothing added by what is not a count');
  class Own extends Error { constructor(code, info) { super(code); this.code = code; this.info = info; } }
  const t2 = H.tally({ out: { limit: 10, code: 'outBig' } }, { error: (code, info) => new Own(code, info) });
  let e2 = null; try { t2.add('out', 11, { parts: 2, bytes: 11 }); } catch (x) { e2 = x; }
  ok(e2 instanceof Own && e2.code === 'outBig' && e2.info.parts === 2 && e2.info.limit === 10, 'a tool\'s own error type, with its fields');
}
{ // clip
  eq(H.clip('abc', 5), { text: 'abc', cut: false }, 'short text as it is');
  eq(H.clip('abcdef', 3), { text: 'abc…', cut: true }, 'cut with …');
  eq(H.clip('ab😀cd', 3), { text: 'ab…', cut: true }, 'a pair of UTF-16 halves is not split');
  eq(H.clip(null, 3), { text: '', cut: false }, 'nothing');
  eq(H.clip('x'.repeat(32767), 200).text.length, 201, '32,767 characters to 200 and …');
  eq([H.clip('abc', -1), H.clip('abc', 0), H.clip('', 0), H.clip('abc', NaN).text], [{ text: '…', cut: true }, { text: '…', cut: true }, { text: '', cut: false }, 'abc'], 'n of 0 or less: only …');
}
{ // pacer: gives the thread back after a slice, stops on the signal, says how far
  const ctrl = new AbortController(), seen = [];
  const pace = H.pacer(ctrl.signal, (s) => seen.push(s.done), 0);
  await pace({ done: 1 }); await pace({ done: 2 });
  eq(seen, [1, 2], 'progress after each slice (slice 0 ms)');
  ctrl.abort();
  await assert.rejects(pace({ done: 3 }), H.StopError); n++;
  const quiet = H.pacer(null, null);
  await quiet({ done: 1 }); ok(true, 'no signal, no callback: nothing happens');
  await H.noPace(); n++;
  // the slice decides how often the thread is given back: a made-up clock moving 5 ms a step, default slice 16 -> a yield at
  // 20, 40, 60, 80, 100 ms (a slice of 0 or 160 gives other steps)
  let t = 0; const at = [];
  const p16 = H.pacer(null, (s) => at.push(s.t), undefined, () => t); // (the default slice: the one every caller gets)
  for (t = 5; t <= 100; t += 5) await p16({ t });
  eq(at, [20, 40, 60, 80, 100], 'slice 16: a yield after each 16 ms or more of work, not before');
  // Stop is seen before the slice is up (the first check) …
  const c1 = new AbortController(); let t1 = 0; const pa = H.pacer(c1.signal, null, 16, () => t1);
  c1.abort(); await assert.rejects(pa({}), H.StopError); n++;
  // … and while the thread was given back (the second check)
  const c2 = new AbortController(); let t2 = 0; const pb = H.pacer(c2.signal, null, 16, () => t2);
  t2 = 50; const r = pb({}); c2.abort();
  await assert.rejects(r, H.StopError); n++;
}
{ // newest: only the last ask is current
  const ask = H.newest();
  const a = ask(); ok(a(), 'the first ask is current');
  const b = ask(); ok(!a() && b(), 'a later ask makes the first one old');
}
{ // workerJobs with a stand-in Worker (no thread, no page): answers, progress, Stop, the quiet timer, late answers
  const made = [];
  globalThis.Worker = class { constructor(url) { this.url = url; this.ended = false; this.jobs = []; made.push(this); } postMessage(m) { this.jobs.push(m); } terminate() { this.ended = true; } };
  const say = (w, data) => w.onmessage({ data });
  const j = H.workerJobs('w.js', { quiet: 40 });
  // an answer, and progress for its job only
  const seen = [], a = j.work({ t: 1 }, { onProgress: (p) => seen.push(p.n) }), w1 = made[0];
  say(w1, { id: 1, progress: { n: 1 } }); say(w1, { id: 99, progress: { n: 2 } }); say(w1, { progress: { n: 3 } }); say(w1, { id: 1, ok: true });
  eq([await a, seen, j.busy], [{ id: 1, ok: true }, [1, 3], false], 'answer; progress of its id, and progress without an id, reach the job');
  // Stop: the waiting jobs end as stopped, the worker is ended, a new one is ready; what the old one still sends is dropped
  const b = j.work({ t: 2 }), c = j.work({ t: 3 });
  ok(j.stop() === true && made.length === 2 && w1.ended && !made[1].ended, 'Stop ends the worker and makes a new one');
  eq([await b, await c], [{ id: 2, error: { code: 'stopped' } }, { id: 3, error: { code: 'stopped' } }], 'every waiting job ends as stopped');
  say(w1, { id: 2, ok: 'late' }); ok(!j.busy, 'a late answer of the ended worker is dropped');
  ok(j.stop() === false && made.length === 2, 'Stop with nothing waiting does nothing (an idle worker keeps what it holds)');
  // the quiet timer: progress starts it again; silence ends every job on that worker as 'time'
  const d = j.work({ t: 4 }), e = j.work({ t: 5 }), w2 = made[1];
  for (let k = 0; k < 4; k++) { await new Promise((r) => setTimeout(r, 25)); say(w2, { id: 4, progress: { k } }); }
  ok(j.busy, 'a job that keeps reporting is not cut at the quiet time');
  eq([await d, await e], [{ id: 4, error: { code: 'time' } }, { id: 5, error: { code: 'time' } }], 'silence: both jobs end as time');
  ok(w2.ended, 'the silent worker is ended');
  // a worker that fails before it answered: engine; after it answered: crashed
  const f = j.work({ t: 6 }), w3 = made.at(-1); w3.onerror({ preventDefault() {} });
  eq(await f, { id: 6, error: { code: 'engine' } }, 'a worker that never answered: engine');
  const g = j.work({ t: 7 }), w4 = made.at(-1); say(w4, { id: 7, progress: { n: 1 } }); w4.onerror({ preventDefault() {} });
  eq(await g, { id: 7, error: { code: 'crashed' } }, 'a worker that failed after answering: crashed');
  delete globalThis.Worker;
}
{ // workerJobs on a made-up clock (setTimeout replaced here): silence, an ended worker's late messages, its error, a
  // worker that cannot be made
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const clock = { t: 0, q: [], id: 0 };
  globalThis.setTimeout = (fn, ms) => { const id = ++clock.id; clock.q.push({ id, at: clock.t + (ms || 0), fn }); return id; };
  globalThis.clearTimeout = (id) => { clock.q = clock.q.filter((x) => x.id !== id); };
  const advance = async (ms) => { const end = clock.t + ms; for (;;) { clock.q.sort((a, b) => a.at - b.at); const x = clock.q[0]; if (!x || x.at > end) break; clock.q.shift(); clock.t = x.at; x.fn(); await null; } clock.t = end; await null; };
  const made = [];
  globalThis.Worker = class { constructor() { this.ended = false; made.push(this); } postMessage() {} terminate() { this.ended = true; } };
  const say = (w, data) => w.onmessage({ data });
  const settled = (pr) => { const box = { v: undefined }; pr.then((v) => { box.v = v; }); return box; };
  try {
    const j = H.workerJobs('w.js', { quiet: 1000 });
    // a worker that never sends anything: its one job ends as time after `quiet` (the count started by work() itself)
    const a = settled(j.work({ t: 1 })), w1 = made[0];
    await advance(999); ok(a.v === undefined && j.busy, 'a silent job waits up to the quiet time');
    await advance(2); eq(a.v, { id: 1, error: { code: 'time' } }, 'then ends as time'); ok(w1.ended, 'and the silent worker is ended');
    // Stop, then the ended worker still sends: nothing of it reaches the new job, and it does not start the count again
    const seen = [], b = settled(j.work({ t: 2 })), w2 = made.at(-1);
    j.stop(); const w3 = made.at(-1);
    ok(w2.ended && w3 !== w2, 'Stop ends the worker and makes a new one');
    const c = settled(j.work({ t: 3 }, { onProgress: (p) => seen.push(p) }));
    say(w2, { progress: { n: 1 } }); say(w2, { id: 3, progress: { n: 2 } });
    eq(seen, [], 'progress of the ended worker (with or without an id) does not reach the new job');
    await advance(990); say(w2, { progress: { n: 3 } }); await advance(20);
    eq([b.v && b.v.error.code, c.v], ['stopped', { id: 3, error: { code: 'time' } }], 'the ended worker\'s messages do not start the quiet count again: the new job ends as time');
    // an error of an ended worker does not end the new worker's jobs
    const d = settled(j.work({ t: 4 })); const w4 = made.at(-1);
    w2.onerror({ preventDefault() {} }); await null;
    ok(d.v === undefined && j.busy && !w4.ended, 'an ended worker\'s error leaves the current job alone');
    say(w4, { id: 4, ok: 1 }); await null; eq(d.v, { id: 4, ok: 1 }, 'which ends with its answer');
    // new Worker throws (a browser that refuses it): the job ends as engine, warm() does not throw, the next job works
    globalThis.Worker = class { constructor() { throw new Error('refused'); } };
    const j2 = H.workerJobs('w.js', { quiet: 1000 });
    let threw = false; try { j2.warm(); } catch { threw = true; }
    ok(!threw, 'warm() does not throw when the worker cannot be made');
    eq(await j2.work({ t: 5 }), { id: 1, error: { code: 'engine' } }, 'work() ends as engine instead of throwing');
    ok(!j2.busy, 'and nothing waits');
    globalThis.Worker = class { constructor() { made.push(this); } postMessage() {} terminate() {} };
    const e = settled(j2.work({ t: 6 })); say(made.at(-1), { id: 2, ok: 2 }); await null;
    eq(e.v, { id: 2, ok: 2 }, 'the next job, once a worker can be made, works');
  } finally { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout; delete globalThis.Worker; }
}
{ // begun: counts without a page (no document): end once, a second end does nothing
  const end = H.begun(); end(true); end(true); ok(true, 'end twice');
}
{ // zipCounted: the bytes written counted up to the total, Stop ends it at the next piece (a stand-in for zipBlob that
  // reads each file in 8-byte pieces through slice(), twice a piece, as src/common.js zipBlob does)
  const zip = async (files) => { const parts = []; for (const f of files) for (let o = 0; o < f.blob.size; o += 8) { const e = Math.min(f.blob.size, o + 8); await f.blob.slice(o, e).arrayBuffer(); parts.push(f.blob.slice(o, e)); } return new Blob(parts); };
  const files = [{ name: 'a', blob: new Blob([new Uint8Array(100)]) }, { name: 'b', blob: new Blob([new Uint8Array(37)]) }, { name: 'c', blob: new Blob([]) }];
  const seen = [];
  const z = await H.zipCounted(zip, files, { onProgress: (d, t) => seen.push([d, t]) });
  eq(z.size, 137, 'the ZIP stand-in got every byte');
  ok(seen.every(([, t]) => t === 137) && seen.every((x, k) => k === 0 || x[0] >= seen[k - 1][0]), 'counts go up to one total');
  eq([seen[0], seen.at(-1)], [[0, 137], [137, 137]], 'from 0 to the total');
  ok(new Set(seen.map((x) => x[0])).size > 10, 'many counts between');
  const ctl = new AbortController(); let k = 0, e = null;
  try { await H.zipCounted(zip, files, { signal: ctl.signal, onProgress: () => { if (++k === 5) ctl.abort(); } }); } catch (x) { e = x; }
  ok(e instanceof H.StopError, 'Stop: StopError'); ok(k < 10, 'Stop: ended at the next piece (' + k + ' counts)');
  const ctl2 = new AbortController(); e = null;
  try { await H.zipCounted(async (f) => { ctl2.abort(); return new Blob([]); }, files, { signal: ctl2.signal }); } catch (x) { e = x; }
  ok(e instanceof H.StopError, 'Stop pressed after the last piece: StopError');
  let thrown = null; try { await H.zipCounted(async () => { throw new Error('disk'); }, files); } catch (x) { thrown = x; } ok(thrown && thrown.message === 'disk', 'another error passes through');
  // the count is handed on by steps of the work (1 % of the total, at most 1 MiB), not at every piece, and always at the
  // end (2026-12-03: a call at every piece of 1,000 photos tripled the ZIP step's work on a slowed tab); Stop is still
  // seen at the next piece, between two counts
  const many = Array.from({ length: 50 }, (_, i) => ({ name: 'f' + i, blob: new Blob([new Uint8Array(800)]) })); // 40,000 bytes, 5,000 pieces
  const calls = [];
  await H.zipCounted(zip, many, { onProgress: (d, t) => calls.push([d, t]) });
  ok(calls.length >= 50 && calls.length <= 103, `5,000 pieces: ${calls.length} counts handed on (one per 1 %, the start and the end)`);
  eq(calls.at(-1), [40000, 40000], 'the last count is the total');
  ok(calls.every((x, j) => j === 0 || x[0] >= calls[j - 1][0]), 'counts go up');
  const ctl3 = new AbortController(); let pieces = 0, after = 0; e = null;
  const zip3 = async (fs3) => { for (const f of fs3) for (let o = 0; o < f.blob.size; o += 8) { pieces++; if (pieces === 30) ctl3.abort(); if (ctl3.signal.aborted) after++; f.blob.slice(o, o + 8); f.blob.slice(o, o + 8); } return new Blob([]); };
  try { await H.zipCounted(zip3, many, { signal: ctl3.signal, onProgress: () => {} }); } catch (x) { e = x; }
  ok(e instanceof H.StopError && after === 1, `Stop between two counts: ended at the next piece (${after} piece after Stop)`);
}
{ // progressLine with a stand-in document and a clock that does not move: a step shorter than the line's pace (every
  // say() comes within 100 ms of the last one shown) still shows its count at each eighth of the total when the count is
  // given as numbers, and at its total; without the numbers it shows only what was said with now (2026-12-15: MP3
  // Volume's reading back showed 2 counts between 0 and the total, tests/heavy-e2e.cjs (7) wants 3)
  const made = () => ({ className: '', id: '', textContent: '', type: '', setAttribute() {}, append() {}, addEventListener() {}, remove() {} });
  const oldDoc = globalThis.document, oldNow = Date.now;
  globalThis.document = { createElement: made };
  Date.now = () => 1000000;
  try {
    const run = (withCount, total = 800, calls = 200, step = 's') => {
      const L = H.progressLine({ id: 'x', every: 100 });
      const shown = [], heard = [];
      L.say(`0 of ${total}`, true, withCount ? { done: 0, total, step } : null); shown.push(L.line.textContent);
      for (let k = 1; k <= calls; k++) {
        const done = Math.round((k * total) / calls);
        L.say(`${done} of ${total}`, done >= total, withCount ? { done, total, step } : null);
        if (shown.at(-1) !== L.line.textContent) shown.push(L.line.textContent);
      }
      L.end();
      return shown;
    };
    const counted = run(true), plain = run(false);
    eq(counted, ['0 of 800', '100 of 800', '200 of 800', '300 of 800', '400 of 800', '500 of 800', '600 of 800', '700 of 800', '800 of 800'], 'a short step with its count: each eighth shown at once');
    eq(plain, ['0 of 800', '800 of 800'], 'a short step without its count: its start and end only (as before)');
    // the eighths start again for the next step or the next file (a smaller done, another total, another step)
    const L = H.progressLine({ every: 100 }), seen = [];
    const go = (done, total, step) => { L.say(`${step} ${done}/${total}`, false, { done, total, step }); seen.push(L.line.textContent); };
    go(0, 80, 'a'); go(10, 80, 'a'); go(80, 80, 'a'); // first eighth, then the total
    go(10, 80, 'b'); // another step, same total: its first eighth at once
    go(5, 80, 'b'); go(12, 80, 'b'); // a smaller done (the next file): its first eighth at once again
    go(1, 8, 'b'); // another total
    go(1, 8, 'c'); // another step with the same count
    eq(seen, ['a 0/80', 'a 10/80', 'a 80/80', 'b 10/80', 'b 10/80', 'b 12/80', 'b 1/8', 'c 1/8'], 'eighths start again for a new step, a smaller done and a new total');
    // what is not a count is not taken as one; a total that is 0, null or missing is not a count either (2026-12-15: it
    // was taken as its end, so a count with total null was shown at once), and the end of such a step is shown by now
    const M = H.progressLine({ every: 100 });
    M.say('first', true); M.say('nan', false, { done: NaN, total: 10 }); eq(M.line.textContent, 'first', 'not a count: at the usual pace');
    for (const total of [0, null, undefined, -5]) { M.say(`t ${total}`, false, { done: 3, total }); eq(M.line.textContent, 'first', `a total of ${total}: the eighth rule skipped, at the usual pace`); }
    M.say('zero end', true, { done: 0, total: 0 }); eq(M.line.textContent, 'zero end', 'a total of 0 said with now: shown at once');
    M.end(); L.end();
  } finally { globalThis.document = oldDoc; Date.now = oldNow; }
}
console.log(`heavy: ${n} checks (tally, clip, pacer with its slice and both Stop checks, newest, workerJobs with a stand-in worker and a made-up clock, zipCounted with a stand-in ZIP writer, progressLine's eighths with a stand-in document)`);
