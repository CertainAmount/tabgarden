// Heavy work on a tool's page, done one way for every tool: the page keeps drawing, says how far the work is in counted
// values, can stop it, and says in words when an input is over a limit (then takes the next file). Taken from what the
// tools of 2026-12-03 each wrote for themselves (Merge & Split ICS, PDF Comments to Excel, XLS to XLSX, Webarchive
// Viewer), so the next tool does not write it again. No DOM is touched when this module loads: the Node tests import the
// readers that use pacer() and tally().
//
//   workerJobs(url, { quiet })           a module worker that runs jobs: progress, Stop, a timer that counts from the
//                                        last sign of life, late answers dropped
//   pacer(signal, onProgress)            for work on the page's own thread: gives the thread back every 16 ms slice
//   progressLine({ id, stopId, … })      the counted line (at most every 100 ms, the last value kept, at once each eighth
//                                        of a count given as { done, total }) and its Stop button
//   tally(limits)                        totals of input bytes, unpacked bytes, items and output, checked before a result
//                                        is made; over a limit: an error that holds the limit
//   clip(text, n)                        a preview cell's text cut to n characters, with … and a mark that it was cut
//   zipCounted(zip, files, { signal, onProgress })  a ZIP of results written with counted bytes and Stop (zip: the
//                                        page's src/common.js zipBlob)
//   begun()                              counts the jobs running and the jobs ended by Stop; pacer() counts the times it
//                                        gave the thread back (both read by tests/heavy-e2e.cjs)

// ---------- jobs running, jobs stopped ----------
// <html data-heavy-active="1" data-heavy-stopped="0">: how many jobs run now and how many ended by Stop or by another
// choice of files, so a test can see that a stopped job really ended (not only that its line went away)
// and data-heavy-yields: how many times pacer() gave the thread back (a test sees that a loop really went through it)
let active = 0, stopped = 0, yields = 0;
const mark = () => { if (typeof document !== 'undefined' && document.documentElement) { const d = document.documentElement.dataset; d.heavyActive = String(active); d.heavyStopped = String(stopped); d.heavyYields = String(yields); } };
// begun() -> end(wasStopped): call end once when the job is over (a second call does nothing)
export function begun() {
  active++; mark();
  let over = false;
  return (wasStopped = false) => { if (over) return; over = true; active--; if (wasStopped) stopped++; mark(); };
}

// ---------- a worker that runs jobs ----------
// Page to worker: { id, job } (transfer: the buffers given away). Worker to page: { id, progress } while a job runs (a
// worker that does not know the job's id may send { progress } alone: it goes to every job waiting), then { id, ...answer }.
// work() resolves with the answer, or with { id, error: { code } } when the job did not end by itself:
//   'stopped'  stop() was called (Stop, or other files chosen)
//   'time'     nothing came from the worker for `quiet` ms while jobs waited (any message from it starts the count again,
//              so a long job that keeps reporting is not cut, nor a job queued behind it; Webarchive Viewer's rule)
//   'engine'   the worker could not start (its script did not load: offline before it was fetched; or new Worker threw)
//   'crashed'  the worker failed after it had answered (out of memory, a bug)
// A worker that is ended is never asked again: the next job starts a new one. Its answers that were already on the way
// are dropped (each worker has its own generation; only the current one is heard).
export function workerJobs(url, { quiet = 30000, options = { type: 'module' } } = {}) {
  let worker = null, gen = 0, seq = 0, timer = 0;
  const waiting = new Map(); // id -> { done, onProgress, end }
  const finish = (id, p, answer) => { waiting.delete(id); p.end(answer.error && answer.error.code === 'stopped'); p.done(answer); kick(); };
  // one count of silence for the worker: started again by every message from it and by each new job, stopped when no job
  // waits; when it runs out the worker is ended and every job waiting on it ends with 'time'
  function kick() {
    clearTimeout(timer); timer = 0;
    if (!waiting.size) return;
    const w = worker;
    timer = setTimeout(() => { if (worker !== w) return; for (const [k, q] of [...waiting]) finish(k, q, { id: k, error: { code: 'time' } }); if (w) drop(w); }, quiet);
  }
  function drop(w) { if (worker === w) worker = null; try { w.terminate(); } catch { /* gone */ } }
  function get() {
    if (worker) return worker;
    const w = new Worker(url, options), mine = ++gen;
    let heard = false;
    w.onmessage = (e) => {
      if (worker !== w || mine !== gen) return; // a worker ended before: what it still sends is not this job's
      heard = true;
      kick();
      const d = e.data || {};
      if (d.progress) {
        const list = d.id !== undefined && waiting.has(d.id) ? [waiting.get(d.id)] : d.id === undefined ? [...waiting.values()] : [];
        for (const p of list) if (p.onProgress) p.onProgress(d.progress);
        return;
      }
      const p = waiting.get(d.id);
      if (p) finish(d.id, p, d);
    };
    w.onerror = (e) => {
      if (e && e.preventDefault) e.preventDefault();
      if (worker !== w) return;
      const code = heard ? 'crashed' : 'engine';
      for (const [id, p] of [...waiting]) finish(id, p, { id, error: { code } });
      drop(w);
    };
    return (worker = w);
  }
  function work(job, { onProgress = null, transfer = [] } = {}) {
    const id = ++seq;
    let w;
    try { w = get(); } catch { return Promise.resolve({ id, error: { code: 'engine' } }); } // (new Worker threw: said, and the next file is taken)
    return new Promise((done) => {
      const p = { done, onProgress, end: begun() };
      waiting.set(id, p);
      kick();
      w.postMessage({ id, job }, transfer);
    });
  }
  // Stop: when a job waits, the worker is ended (whatever it is doing stops at once), every waiting job ends with `code`
  // and a new worker is made for the next job; an idle worker keeps what it holds (the file read, for the next step)
  function stop(code = 'stopped') {
    if (!waiting.size) return false;
    const w = worker;
    for (const [id, p] of [...waiting]) finish(id, p, { id, error: { code } });
    if (w) drop(w);
    try { get(); } catch { /* started again by the next job */ } // a new worker ready for the next file (its script was fetched before)
    return true;
  }
  return { work, stop, warm: () => { try { get(); } catch { /* said by the first job */ } }, get busy() { return waiting.size > 0; } };
}
// newest() -> ask(): each ask() gives a check that is true until ask() is called again, for "a newer ask wins" (an
// answer for files or choices that are no longer the current ones is not drawn)
export function newest() {
  let n = 0;
  return () => { const mine = ++n; return () => mine === n; };
}

// ---------- the page's own thread ----------
// A long loop calls pace(step) every few thousand steps: when it has run for a slice (16 ms) it waits for a timer, so
// the page draws and takes clicks (Stop) in between; then it reports progress (onProgress(step)) and stops with
// StopError when the caller's signal says so. Without a signal and a callback (the Node tests' direct calls) it does
// nothing. pace.tell(step): progress at once. now: the clock (a test gives its own). (A caller that also awaits
// promises adds its own pace.wait: src/pdf-comments-read.js.)
export class StopError extends Error { constructor() { super('stopped'); this.name = 'StopError'; } }
export const noPace = async () => {};
export function pacer(signal, onProgress, slice = 16, now = Date.now) {
  let last = now();
  const pace = async (step) => {
    if (signal && signal.aborted) throw new StopError();
    if (now() - last < slice) return;
    if (onProgress && step) onProgress(step);
    yields++; mark();
    await new Promise((r) => setTimeout(r, 0));
    last = now();
    if (signal && signal.aborted) throw new StopError();
  };
  pace.tell = (step) => { if (onProgress) onProgress(step); }; // at once (each new page)
  return pace;
}

// ---------- the counted line and Stop ----------
// A <div> with the line and, when onStop is given, a Stop button. say(text) shows the text at most every `every` ms; a
// text that comes sooner is kept and shown when that time is up (the last count is never lost); say(text, true) shows
// it at once (a step's first or last count). Screen readers hear it from a hidden polite live region that takes the
// text at most every `announce` ms (and at once with say(text, true)), not ten times a second. end() takes the line
// away and forgets a text still waiting.
// say(text, now, { done, total, step }): the count the text says, as numbers. The text is then also shown at once each
// time the count passes another eighth of its total, and at its total. A step shorter than the line's pace showed only
// its start and its end before (2026-12-15: MP3 Volume's reading back, about 0.25 s, showed 2 counts between 0 and the
// total in 2 of 3 runs; tests/heavy-e2e.cjs (7) wants 3). The eighths start again when the step, the total or a smaller
// done comes (the next file, the next step). Without the third value say() works as it did.
// The text is the tool's own sentence with counted values ("file 2 of 5 · page 140 of 300"): the words are in tools.mjs.
export function progressLine({ id, stopId, stopLabel = 'Stop', onStop = null, lineClass = 'hint', stopClass = 'btn', boxClass = '', every = 100, announce = 2000 } = {}) {
  const box = document.createElement('div');
  box.className = boxClass ? `live-line ${boxClass}` : 'live-line'; // shown while the results are hidden during a run (style.css .output.in-run)
  const p = document.createElement('p');
  p.className = lineClass;
  if (id) p.id = id;
  const heard = document.createElement('p');
  heard.className = 'vh';
  heard.setAttribute('aria-live', 'polite');
  box.append(p, heard);
  let button = null;
  if (onStop) {
    button = document.createElement('button');
    button.type = 'button'; button.className = stopClass; button.textContent = stopLabel;
    if (stopId) button.id = stopId;
    button.addEventListener('click', () => onStop());
    box.append(button);
  }
  let shownAt = 0, later = null, waitingText = null, heardAt = -Infinity;
  let eighth = 0, lastDone = -Infinity, lastTotal = NaN, lastStep;
  // true when this count passes another eighth of its total (or reaches it). A total that is missing, 0 or less is not a
  // count to divide: the line keeps its usual pace (a step's end is shown by say(text, true)); until 2026-12-15 such a
  // total was taken as its own end, so null (Number(null) is 0) showed a count at once that had not ended
  const passes = (count) => {
    const done = Number(count.done), total = count.total == null ? NaN : Number(count.total);
    if (!Number.isFinite(done) || !Number.isFinite(total) || !(total > 0)) return false;
    if (total !== lastTotal || count.step !== lastStep || done < lastDone) eighth = 0;
    lastTotal = total; lastStep = count.step; lastDone = done;
    const e = Math.min(8, Math.floor((done * 8) / total)); // (the total itself is the eighth eighth)
    const hit = e > eighth;
    eighth = Math.max(eighth, e);
    return hit;
  };
  const show = (t, force) => {
    const t0 = Date.now();
    shownAt = t0; waitingText = null; p.textContent = t;
    if (force || t0 - heardAt >= announce) { heardAt = t0; heard.textContent = t; }
  };
  function say(text, now = false, count = null) {
    const eighthPassed = !!count && passes(count); // shown at once, but heard at the usual pace (not 8 times a step)
    waitingText = text;
    const since = Date.now() - shownAt;
    if (now || eighthPassed || since >= every) { clearTimeout(later); later = null; show(text, now); return; }
    if (!later) later = setTimeout(() => { later = null; if (waitingText !== null) show(waitingText); }, every - since);
  }
  function end() { clearTimeout(later); later = null; waitingText = null; box.remove(); }
  return { box, line: p, button, say, end };
}

// ---------- totals and limits ----------
// tally({ input: { limit, code }, unpacked: { limit, code }, items: { limit, code }, out: { limit, code } }, { error })
//   add(what, n, info): adds n to that total, or throws before it passes the limit (nothing is added then): the error
//     is error(code, { ...info, what, limit, got }) (default: LimitError), got = the total it would have been
//   fits(what, n), used(what), left(what)
// The totals are added before the result is made (a split's parts, a ZIP's files unpacked), so a small input that asks
// for a large output is refused before the memory is taken (Merge & Split ICS review 2026-12-03: 178 KB in, 69.9 MB out;
// Webarchive Viewer review 2026-12-03: 103,700 bytes in, a ZIP of 102,525,920 out).
export class LimitError extends Error { constructor(code, info = {}) { super(`${code}: ${info.got} over the limit of ${info.limit}`); this.name = 'LimitError'; this.code = code; this.info = info; } }
export function tally(limits, { error = (code, info) => new LimitError(code, info) } = {}) {
  const used = {};
  for (const k of Object.keys(limits)) used[k] = 0;
  const of = (what) => { const L = limits[what]; if (!L || !(L.limit >= 0)) throw new Error(`tally: no limit for ${what}`); return L; };
  return {
    add(what, n, info = {}) {
      const L = of(what);
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`tally: ${what} ${String(n)} is not a count`);
      const got = used[what] + n;
      if (got > L.limit) throw error(L.code || what, { ...info, what, limit: L.limit, got });
      used[what] = got;
      return got;
    },
    fits: (what, n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && used[what] + n <= of(what).limit,
    used: (what) => (of(what), used[what]),
    left: (what) => of(what).limit - used[what],
  };
}

// ---------- preview text ----------
// clip(text, n): { text, cut } with at most n characters (a pair of UTF-16 halves is not split) and … when cut
// (XLS to XLSX review 2026-12-03: 240 cells of 32,767 characters drawn whole held the page for 10 seconds)
export function clip(text, n = 200) {
  const s = String(text == null ? '' : text);
  n = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 200;
  if (s.length <= n) return { text: s, cut: false };
  if (n === 0) return { text: '…', cut: true };
  let k = n;
  const c = s.charCodeAt(k - 1);
  if (c >= 0xd800 && c <= 0xdbff) k--;
  return { text: s.slice(0, k) + '…', cut: true };
}

// ---------- a ZIP written with its count and Stop ----------
// zipCounted(zip, files, { signal, onProgress }) -> the ZIP (or what zip gives: null when it would be too large)
// zip: src/common.js zipBlob (passed in: this module touches no page code), which reads each file in pieces through
// blob.slice() and keeps a second slice of the same piece as the ZIP's part. Each file's blob is wrapped so those calls
// count the bytes written (onProgress(done, total), bytes of the files, each piece counted once over its two slices) and
// so a Stop (signal aborted) ends the writing at the next piece with StopError. The job counts as running while it
// writes and as stopped when Stop ended it (begun()). Taken from the wrappers Webarchive Viewer and PDF Comments to Excel
// each wrote around zipBlob (Photo Date from Filename review 2026-12-03: 4.5 s of ZIP with no line and no Stop).
export async function zipCounted(zip, files, { signal = null, onProgress = null } = {}) {
  const total = files.reduce((n, f) => n + f.blob.size, 0);
  // the count is handed on each time it has grown by a step: 1 % of the total, at most 1 MiB (so at most about a
  // hundred calls, and one every MiB of a small ZIP), and always at the end. Before, every piece of every file called
  // onProgress: 1,000 photos of 105 KB took the tab slowed 4 times 13.3 s of main-thread work for the ZIP step instead
  // of 4.1 s (2026-12-03, Photo Date from Filename; the page's sentence for each call). Stop is still checked at every
  // piece.
  const step = Math.max(1, Math.min(total / 100, 1048576));
  let done = 0, told = 0, stopped = false;
  const end = begun();
  const check = () => { if (signal && signal.aborted) { stopped = true; throw new StopError(); } };
  const wrap = (blob) => ({ size: blob.size, type: blob.type, slice: (a, b) => {
    check();
    done += (Math.min(b, blob.size) - a) / 2;
    if (onProgress && done - told >= step) { told = done; onProgress(Math.min(Math.round(done), total), total); }
    return blob.slice(a, b);
  } });
  try {
    if (onProgress) onProgress(0, total);
    const z = await zip(files.map((f) => ({ ...f, blob: wrap(f.blob) })));
    check(); // (Stop pressed while the last piece was written)
    if (onProgress) onProgress(total, total);
    return z;
  } catch (e) {
    if (signal && signal.aborted) { stopped = true; throw e instanceof StopError ? e : new StopError(); }
    throw e;
  } finally { end(stopped); }
}
