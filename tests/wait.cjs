// The waits of the browser tests, in one place. Three ways a test reads or presses before the page is ready, each of
// which fails only when the machine is busy:
//   (a) a phase that lasts a moment (a status line, a Stop button) awaited from Node with a poll, then pressed: the
//       phase can begin and end between two polls, or between the poll and the press
//   (b) a size measured right after the page was opened or resized: a ResizeObserver, a web font or a late part of the
//       page changes it a frame or more later
//   (c) a result read right after a press whose handler finishes later (a worker, a fetch, a timer)
// The site's CSP has no unsafe-eval, so page.waitForFunction is not relied on; a condition goes to the page as the source
// of a function and runs there (page.evaluate of an expression).
//
//   until(pg, fn, what, ms = 30000, arg)       (c) fn(arg) in the page every 50 ms until it gives a truthy value, which
//                                               is returned; after ms: an Error "<prefix>waited for <what>"
//   untilFor(prefix, ms, { rounds })            the same until with a prefix in its error (a tool id), its own default
//                                               ms, and with rounds: true the limit counted in 50 ms waits, not the clock
//   poll(pg, fn, arg, ms, every)                fn(arg) in the page until truthy; returns the last value either way
//   untilNode(fn, what, ms, opts)               an async condition read from Node (several page calls, events counted
//                                               here) until truthy; opts.quiet: a throw counts as "not yet";
//                                               opts.rounds as in untilFor; opts.every (50 ms)
//   pressWhen(pg, press, when, arg, opts)       (a) install BEFORE the step that starts the phase. A watcher inside the
//                                               page checks when(arg) after every DOM change (in a task of its own),
//                                               every frame and every 16 ms; on the first truthy value it clicks the
//                                               element of the selector `press` (when it is there and not disabled)
//                                               and keeps that value. Returns { done() -> the value (an Error after
//                                               opts.ms, default 120 s), taken() -> whether it has acted yet }
//   actWhen(pg, act, when, arg, opts)           the same with act { click: sel } or { files: sel, list: [fileOf(path)] }
//                                               (a choice of files made at that moment: files set, input + change sent)
//   phaseText / present / onScreen              `when`s: [selector, RegExp source] -> its text when it matches;
//                                               selector -> the element is there; selector -> a pointer could press it
//                                               (shown, enabled, the element at its middle on screen)
//   settled(pg, fn, arg, opts)                  (b) after the page's fonts are loaded, fn(arg) every frame until it gives
//                                               the same value (JSON) opts.frames frames in a row (default 3) and at
//                                               least opts.minMs have passed (a fixed wait it replaces), which is
//                                               returned; a measure taken then is the laid-out one. After opts.ms
//                                               (default 5000) the last value is returned (the assert then says what it is)
'use strict';

// a flag that turns true after ms (a timer, so no clock is read here: tests/harness.test.mjs)
const deadline = (ms) => { const d = { over: false }; const h = setTimeout(() => { d.over = true; }, ms); d.clear = () => clearTimeout(h); return d; };
const src = (fn) => {
  if (typeof fn !== 'function') throw new TypeError('wait.cjs: a function is needed');
  return fn.toString();
};
const json = (v) => JSON.stringify(v === undefined ? null : v);

function untilFor(prefix = '', defaultMs = 30000, { rounds = false } = {}) {
  // rounds: the limit counts the 50 ms waits only (ms / 50 rounds), not the clock: on a busy machine each look takes
  // longer and the wait lasts longer with it (the files that counted rounds before keep that)
  return async (pg, fn, what, ms = defaultMs, arg) => {
    if (rounds) {
      for (let k = 0; k * 50 < ms; k++, await pg.waitForTimeout(50)) { const v = await pg.evaluate(fn, arg); if (v) return v; }
    } else {
      const end = deadline(ms);
      try { while (!end.over) { const v = await pg.evaluate(fn, arg); if (v) return v; await pg.waitForTimeout(50); } } finally { end.clear(); }
    }
    // one more look after the time is up (the last wait may have been the one that let it happen)
    const v = await pg.evaluate(fn, arg);
    if (v) return v;
    throw new Error(`${prefix}waited for ${what}`);
  };
}
const until = untilFor('');

// in the page: the watcher of actWhen (kept as source; it runs only there). act: { click: selector } or
// { files: selector, list: [{ name, type, b64 }] } (the files set on that input and its change event sent, as a choice)
function actWatcher(when, arg, act, ms, key) {
  const box = (window.__tgAct = window.__tgAct || {});
  const target = act.click || act.files;
  box[key] = new Promise((resolve) => {
    let over = false, obs = null;
    const end = (v) => { if (over) return; over = true; if (obs) obs.disconnect(); resolve(v); };
    const look = () => {
      if (over) return;
      let v; try { v = when(arg); } catch (e) { v = null; }
      if (!v) return;
      const b = document.querySelector(target);
      if (!b || b.disabled) return;
      if (act.click) b.click();
      else {
        const dt = new DataTransfer();
        for (const f of act.list) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type || '' }));
        b.files = dt.files;
        b.dispatchEvent(new Event('input', { bubbles: true })); b.dispatchEvent(new Event('change', { bubbles: true }));
      }
      end({ ok: true, value: v });
    };
    // a change seen is acted on in a task of its own, as a click or a choice would come: never inside the task that drew
    // it (the page may finish setting up the step after its first await)
    obs = new MutationObserver(() => setTimeout(look, 0));
    obs.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    const frame = () => { if (over) return; look(); if (!over) requestAnimationFrame(frame); };
    // a frame can be slow to come in a hidden or throttled tab: a timer looks too
    const tick = () => { if (over) return; look(); if (!over) setTimeout(tick, 16); };
    setTimeout(look, 0); requestAnimationFrame(frame); setTimeout(tick, 16);
    setTimeout(() => end({ ok: false }), ms);
  });
  box[key].then((r) => { box[key + ':done'] = r; });
}
let acts = 0;
async function actWhen(pg, act, when, arg, { ms = 120000, what = act.click || act.files } = {}) {
  const key = `a${++acts}`;
  await pg.evaluate(`(${actWatcher.toString()})(${src(when)}, ${json(arg)}, ${json(act)}, ${json(ms)}, ${json(key)})`);
  return {
    // true once the step was taken (without waiting)
    taken: async () => !!(await pg.evaluate((k) => window.__tgAct[k + ':done'], key)),
    done: async () => {
      // read in short looks, not one evaluate held open on the page's promise: held open across the press it ended four
      // times (2026-12-11/12, Merge EPUB heavy, Stop ending a worker) as "Execution context was destroyed" with no
      // navigation, crash or context event on the page (tests/heavy-e2e.cjs HEAVY_DEBUG). The same result is read: the
      // watcher stores it under key + ':done' when its promise settles, and always settles (its own time limit).
      // A page that really went elsewhere has no such key: that ends here as a failure, in words.
      let r, seen = true;
      for (let k = 0; k < Math.ceil(ms / 50) + 200 && seen; k++) {
        [seen, r] = await pg.evaluate((key) => [!!window.__tgAct && key in window.__tgAct, window.__tgAct ? window.__tgAct[key + ':done'] : undefined], key);
        if (r) break;
        await pg.waitForTimeout(50);
      }
      if (!seen) throw new Error(`waited to act on ${what}: the page lost its watcher (it went to another document)`);
      if (!r || !r.ok) throw new Error(`waited to act on ${what}: the condition never held while it was there (${ms} ms)`);
      return r.value;
    },
  };
}
const pressWhen = (pg, press, when, arg, opts) => actWhen(pg, { click: press }, when, arg, opts);
// a `when`: [selector, RegExp source] -> the selector's text when it matches
const phaseText = ([watch, text]) => { const e = document.querySelector(watch); const t = e ? e.textContent : ''; return t && new RegExp(text).test(t) ? t : null; };
// a `when`: selector -> true when that element is there
const present = (sel) => !!document.querySelector(sel);
// a `when`: selector -> true when a pointer could press that element: shown (visibility and opacity), not disabled, and
// the element at its middle once scrolled on screen is it (what Playwright's click waits for before it presses). With
// pressWhen it is pressed only then (review 2026-12-11: Stop in a box hidden during the run was still clicked in the page)
// ([selector, watched selector, RegExp source, n]: and the watched element's text matches, as phaseText, and has shown
// n different matching texts so far, this one included: n 3 = the line has counted on twice)
const onScreen = (a) => { const [sel, watch, text, n = 1] = Array.isArray(a) ? a : [a];
  if (watch) { const t = (document.querySelector(watch) || {}).textContent || ''; if (!new RegExp(text).test(t)) return false;
    const seen = (window.__onScreenSeen = window.__onScreenSeen || new Set()); seen.add(t); if (seen.size < n) return false; }
  const b = document.querySelector(sel); if (!b || b.disabled || !b.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); if (!r.width || !r.height) return false;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === b || b.contains(hit)); };
// a file for actWhen's files: { name, type, b64 }
const fileOf = (p, type = '') => ({ name: require('path').basename(p), type, b64: require('fs').readFileSync(p).toString('base64') });

// in the page: settled's loop
function settleLoop(fn, arg, frames, ms, minMs) {
  return (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => new Promise((resolve) => {
    let last, same = 0, value, early = minMs > 0, late = false;
    if (early) setTimeout(() => { early = false; }, minMs);
    setTimeout(() => { late = true; }, ms);
    const frame = () => {
      let v; try { v = fn(arg); } catch (e) { v = 'error: ' + e.message; }
      const s = JSON.stringify(v === undefined ? null : v);
      if (s === last) same++; else { same = 1; last = s; value = v; }
      if ((same >= frames && !early) || late) resolve(value === undefined ? null : value); else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }));
}
async function settled(pg, fn, arg, { frames = 3, ms = 5000, minMs = 0 } = {}) {
  return pg.evaluate(`(${settleLoop.toString()})(${src(fn)}, ${json(arg)}, ${json(frames)}, ${json(ms)}, ${json(minMs)})`);
}

// poll(pg, fn, arg, ms, every): fn(arg) in the page until truthy; the last value either way (the caller asserts it)
async function poll(pg, fn, arg, ms = 15000, every = 50) {
  const end = deadline(ms);
  try { while (!end.over) { const v = await pg.evaluate(fn, arg); if (v) return v; await pg.waitForTimeout(every); } } finally { end.clear(); }
  return pg.evaluate(fn, arg);
}
async function untilNode(fn, what, ms = 30000, { every = 50, quiet = false, rounds = false } = {}) {
  const look = async () => { try { return await fn(); } catch (e) { if (quiet) return false; throw e; } };
  const pause = () => new Promise((r) => setTimeout(r, every));
  if (rounds) { for (let k = 0; k * every < ms; k++, await pause()) { const v = await look(); if (v) return v; } }
  else { const end = deadline(ms); try { while (!end.over) { const v = await look(); if (v) return v; await pause(); } } finally { end.clear(); } }
  const v = await look(); if (v) return v;
  throw new Error(`waited for ${what}`);
}

module.exports = { until, untilFor, poll, untilNode, actWhen, pressWhen, phaseText, present, onScreen, fileOf, settled };
