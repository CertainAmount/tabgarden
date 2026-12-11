// The four rules for heavy files (operator 2026-12-03), measured one way on every tool whose TOOL_TESTS line says
// heavy: { big: 'tests/<file>.cjs#<function>' }. That function (no arguments) makes the tool's inputs in a temporary
// folder and says where its page shows the work:
//   { id, kind, big, done, counted, progress, stop, stoppedAt, stopped, next, ready, over, overSetup, overAt, limit,
//     gap, slow, gapSlow, engineAt, engineSaid, workerScript, quiet, timeSaid, cleanup }
//   kind      'worker' (the work runs in a worker of src/heavy.js workerJobs) or 'pacer' (on the page's thread, through
//             src/heavy.js pacer): what "the work really ended" is measured by
//   big       files whose work lasts a while (chosen; the work starts when they are chosen); done: a selector there when
//             it has ended
//   counted   a RegExp with the step's count and its total ((\d…) of (\d…)) in the progress line
//   progress  the counted line, stop its Stop button; stoppedAt/stopped: the sentence after Stop
//   next      a small file that must open after Stop and after the limit, ready: a selector there when it is open
//   over      files over one of the tool's limits (with overSetup: the choices that make them so), overAt: where the
//             sentence is; it must hold `limit` (the limit's number as the page writes it)
//   gap       (pacer) files whose work goes through pacer() for a while: the frame gap is measured on them
//   slow, gapSlow  the CPU of this one tab slowed down by this rate while the line is watched / while frame gaps are
//             measured (emulation, not load: no other program is run; a slow phone does the same work over a longer time)
//   engineAt, engineSaid  (worker) where and what the page says when the browser refuses to make the worker
//   workerScript, quiet, timeSaid  (worker) the worker script's URL pattern, the tool's quiet time (ms) and its sentence
//   runSetup  (optional) [['fill', selector, text], …] done after reading and before each press of run (a tool that saves
//             nothing until something is changed: Edit EPUB Metadata)
//   stages    (optional) the steps of a whole run, in order, each [name, RegExp with (\d…) of (\d…)] on the progress line:
//             read when chosen, then those after run (the Start button's selector) until runDone; zipStop: [selector,
//             RegExp] of the sentence when Stop is pressed while the last stage runs (a tool that writes a ZIP)
// What is measured, with no limit on the total time:
//   (1) the longest gap between two frames while the work runs, the tab slowed (the times requestAnimationFrame gives its
//       callback); for 'pacer' the work must have gone through pacer() (<html data-heavy-yields> grew)
//   (2) the progress line: its counts go up with the work (not down, the same total) and the last one is the total
//   (3) Stop really ends the work ('worker': Worker.prototype.terminate called, counted in the page; 'pacer': no more
//       yields after it), the job ends as stopped (data-heavy-stopped), the stop sentence, the next file opens; choosing
//       other files while working ends the work before in the same way
//   (4) an input over a limit is said with the limit's number, and the next file opens
//   (5) ('worker') a browser that refuses to make the worker: the page says so and takes the next file
//   (7) (stages) every step of a whole run has its counted line: in each, at least 3 different counts between 0 and its
//       total (fewer only when the total is that small; a start and an end alone are not a count going on: 2026-12-03, a
//       ZIP step that said only 0 and the total passed "2 different counts"), going up, the steps in their order, the last
//       step's last count its total; and Stop during the last step ends it at the next piece (no count after Stop goes on
//       past one more piece, the count never reaches the total, the job counted as stopped, its sentence, no result link)
//   (6) ('worker') a worker that never answers: still waiting just before the quiet time, the sentence just after (the
//       page's clock moved on by Playwright's page.clock, the worker script replaced by a silent one)
// No clock is read here: waits count rounds of 50 ms, the frame gap is the page's own frame times.
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const path = require('path'), assert = require('assert');

const GAP_MS = 1000; // (1): the same limit as the tools' own checks before (PDF Comments to Excel, Merge & Split ICS)

async function heavyCheck({ browser, base, made, external, errors }) {
  const d = made, id = d.id, URL_ = `${base}/en/${id}/`;
  made.__navs = []; made.__opened = 0;
  const open = async ({ init = null, before = null } = {}) => {
    const ctx = await browser.newContext(); const pg = await ctx.newPage(); const nth = ++made.__opened;
    // where each page of this check went (2026-12-12: "Execution context was destroyed" four times with no place named)
    pg.on('framenavigated', (f) => { if (f === pg.mainFrame()) made.__navs.push(`page ${nth} -> ${f.url().slice(0, 80)}`); }); pg.on('crash', () => made.__navs.push(`page ${nth} crashed`)); pg.on('download', (dl) => made.__navs.push(`page ${nth} download ${dl.suggestedFilename()}`));
    if (process.env.HEAVY_DEBUG) { const cdp = await ctx.newCDPSession(pg); await cdp.send('Runtime.enable'); await cdp.send('Page.enable'); for (const ev of ['Runtime.executionContextDestroyed', 'Runtime.executionContextsCleared', 'Runtime.executionContextCreated', 'Page.frameStartedLoading', 'Page.frameNavigated', 'Page.navigatedWithinDocument', 'Inspector.targetCrashed', 'Page.frameDetached']) cdp.on(ev, (x) => made.__navs.push(`page ${nth} ${ev} ${JSON.stringify(x).slice(0, 160)}`)); for (const ev of ['close', 'load', 'domcontentloaded']) pg.on(ev, () => made.__navs.push(`page ${nth} ${ev}`)); }
    pg.on('pageerror', (e) => errors.push(`${id} heavy: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${id} heavy: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    // workers made and ended, counted in the page (the page's own count of jobs could say "stopped" without ending one)
    await pg.addInitScript(init || (() => {
      const W = window.Worker; if (!W) return;
      window.__made = 0; window.__ended = 0;
      const end = W.prototype.terminate;
      W.prototype.terminate = function () { window.__ended++; return end.call(this); };
      window.Worker = new Proxy(W, { construct(T, args) { window.__made++; return new T(...args); } });
    }));
    if (before) await before(ctx, pg);
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  // (polls, not waitForFunction: the pages' CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${id} heavy: `, 120000, { rounds: true }); // tests/wait.cjs (the calls below give ms, counted as rounds of 50 ms)
  const has = (s) => !!document.querySelector(s);
  const said = (a) => new RegExp(a[1]).test((document.querySelector(a[0]) || {}).textContent || '');
  const textOf = (pg, sel) => pg.evaluate((s) => (document.querySelector(s) || {}).textContent || '', sel);
  const counts = (pg) => pg.evaluate(() => { const x = document.documentElement.dataset; return { active: Number(x.heavyActive || 0), stopped: Number(x.heavyStopped || 0), yields: Number(x.heavyYields || 0), ended: window.__ended || 0 }; });
  const clear = async (pg) => { for (let k = 0; k < 50 && await pg.$('#filelist button[data-action="remove"]'); k++) await pg.click('#filelist button[data-action="remove"]'); };
  const slowDown = async (ctx, pg, rate) => { if (!rate || rate === 1) return null; const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate }); return s; };
  const speedUp = async (s) => { if (s) await s.send('Emulation.setCPUThrottlingRate', { rate: 1 }); };
  const watchLines = (pg) => pg.evaluate((sel) => { window.__lines = []; let last = ''; new MutationObserver(() => { const t = (document.querySelector(sel) || {}).textContent || ''; if (t && t !== last) { last = t; window.__lines.push(t); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); }, d.progress);
  const watchGap = (pg) => pg.evaluate(() => { window.__gap = 0; let last = null; const tick = (t) => { if (last !== null) window.__gap = Math.max(window.__gap, t - last); last = t; if (!window.__gapEnd) requestAnimationFrame(tick); }; window.__gapEnd = false; requestAnimationFrame(tick); });
  const gapOf = async (pg) => Math.round(await pg.evaluate(() => { window.__gapEnd = true; return window.__gap; }));
  // (3): the work really ended — 'worker': a worker ended since `b`; 'pacer': no yield in the next second
  const reallyEnded = async (pg, b, what) => {
    if (d.kind === 'worker') { const c = await counts(pg); assert.ok(c.ended >= b.ended + 1, `${id} (3) ${what}: no worker was ended (terminate calls ${b.ended} -> ${c.ended})`); return; }
    const y0 = (await counts(pg)).yields; await pg.waitForTimeout(1000); const y1 = (await counts(pg)).yields;
    assert.equal(y1, y0, `${id} (3) ${what}: the loop still gave the thread back after it (yields ${y0} -> ${y1})`);
  };
  const out = {};

  { // (1) frame gaps with the tab slowed, (2) the counts go up to the total
    const [ctx, pg] = await open();
    await watchLines(pg); await watchGap(pg);
    const b = await counts(pg), slow = await slowDown(ctx, pg, d.gapSlow);
    await pg.setInputFiles('#file', d.big);
    await until(pg, has, 'the end of the work on the big input', 600000, d.done);
    await speedUp(slow);
    const g = await gapOf(pg), lines = await pg.evaluate(() => window.__lines);
    if (!d.gap) { out.gap = g; assert.ok(g < GAP_MS, `${id} (1): the page drew no frame for ${g} ms while working, tab slowed ${d.gapSlow || 1} times (limit ${GAP_MS})`); }
    const nums = (x) => Number(x.replace(/,/g, ''));
    const steps = lines.map((t) => d.counted.exec(t)).filter(Boolean).map((m) => [nums(m[1]), nums(m[2])]);
    out.steps = steps.length;
    assert.ok(new Set(steps.map((x) => x[0])).size >= 3, `${id} (2): fewer than 3 different counts in ${lines.slice(0, 6).join(' | ')}`);
    assert.ok(steps.every((x, k) => x[1] === steps[0][1] && (k === 0 || x[0] >= steps[k - 1][0]) && x[0] <= x[1]), `${id} (2): the counts do not go up with the work to one total: ${steps.map((x) => x.join('/')).join(' ')}`);
    assert.equal(steps.at(-1)[0], steps.at(-1)[1], `${id} (2): the last count shown is not the total: ${steps.slice(-3).map((x) => x.join('/')).join(' ')}`);
    if (d.kind === 'pacer' && !d.gap) assert.ok((await counts(pg)).yields > b.yields, `${id} (1): the work did not go through pacer()`);
    await ctx.close();
  }
  if (d.gap) { // (1) on an input whose work goes through pacer(), the tab slowed
    const [ctx, pg] = await open();
    await watchGap(pg);
    const b = await counts(pg), slow = await slowDown(ctx, pg, d.gapSlow);
    await pg.setInputFiles('#file', d.gap);
    await until(pg, has, 'the end of the work on the gap input', 600000, d.done);
    await speedUp(slow);
    out.gap = await gapOf(pg); out.yields = (await counts(pg)).yields - b.yields;
    assert.ok(out.yields >= 3, `${id} (1): the work gave the thread back ${out.yields} times through pacer() (at least 3: else the frame gap says nothing about it)`);
    assert.ok(out.gap < GAP_MS, `${id} (1): the page drew no frame for ${out.gap} ms while working, tab slowed ${d.gapSlow || 1} times (limit ${GAP_MS})`);
    await ctx.close();
  }
  { // (2) the line keeps moving under a slow tab, (3) Stop really ends the work, then the next file
    const [ctx, pg] = await open();
    await watchLines(pg);
    const slow = await slowDown(ctx, pg, d.slow);
    const b = await counts(pg);
    // Stop pressed inside the page once three different counted lines were shown (tests/wait.cjs: a wait from here, then
    // a press, could come after the end of the work)
    const stop = await WAIT.pressWhen(pg, d.stop, (re) => new Set(window.__lines.filter((t) => new RegExp(re).test(t))).size >= 3, d.counted.source, { what: 'Stop after three different counted progress lines' });
    await pg.setInputFiles('#file', d.big);
    await stop.done();
    await until(pg, said, 'the stop sentence', 120000, [d.stoppedAt, d.stopped.source]);
    await until(pg, () => document.documentElement.dataset.heavyActive === '0', 'no job left after Stop');
    await reallyEnded(pg, b, 'Stop');
    await speedUp(slow);
    const c = await counts(pg);
    assert.ok(c.stopped >= b.stopped + 1, `${id} (3): the job ended as stopped (stopped ${b.stopped} -> ${c.stopped})`);
    await clear(pg); await pg.setInputFiles('#file', d.next);
    await until(pg, has, 'the next file after Stop', 120000, d.ready);
    await ctx.close();
  }
  { // (3) Stop where a pointer can press it (WAIT.onScreen: shown, enabled, the element at its middle on screen), pressed
    // then, ends the work (review 2026-12-11: the results area hidden during a run hid the counted line and Stop with it, and a plain WAIT.pressWhen clicked it in the page all the same)
    const [ctx, pg] = await open();
    const slow = await slowDown(ctx, pg, d.slow);
    // pressed once three different counted lines were shown, as (3) above (at the first count nothing may be done yet:
    // ZPL Viewer then says "Stopped before any label was drawn", not its stop sentence)
    const stop = await WAIT.pressWhen(pg, d.stop, WAIT.onScreen, [d.stop, d.progress, d.counted.source, 3], { what: 'Stop where a pointer can press it, after three counted lines' });
    await pg.setInputFiles('#file', d.big);
    await stop.done();
    await until(pg, said, 'the stop sentence after Stop pressed where a pointer can', 120000, [d.stoppedAt, d.stopped.source]);
    await speedUp(slow);
    await ctx.close();
  }
  { // (3) other files chosen while working: the work before ends (as stopped, not by running to its end)
    const [ctx, pg] = await open();
    const slow = await slowDown(ctx, pg, d.slow);
    const b = await counts(pg);
    await pg.setInputFiles('#file', d.big);
    await until(pg, (a) => new RegExp(a[1]).test((document.querySelector(a[0]) || {}).textContent || ''), 'work under way', 120000, [d.progress, d.counted.source]);
    await clear(pg); await pg.setInputFiles('#file', d.next);
    await until(pg, has, 'the next file chosen while working', 120000, d.ready);
    await until(pg, () => document.documentElement.dataset.heavyActive === '0', 'no job left');
    await reallyEnded(pg, b, 'other files chosen');
    await speedUp(slow);
    const c = await counts(pg);
    assert.ok(c.stopped >= b.stopped + 1, `${id} (3): choosing other files stopped the work before (stopped ${b.stopped} -> ${c.stopped})`);
    await ctx.close();
  }
  { // (4) over a limit: said with the limit, then the next file opens
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', d.over);
    if (d.overSetup) await d.overSetup(pg);
    await until(pg, (a) => ((document.querySelector(a[0]) || {}).textContent || '').includes(a[1]), `the limit sentence with ${d.limit}`, 120000, [d.overAt, d.limit]);
    out.over = (await textOf(pg, d.overAt)).replace(/\s+/g, ' ').slice(0, 160);
    await clear(pg); await pg.setInputFiles('#file', d.next);
    await until(pg, has, 'the next file after the limit', 120000, d.ready);
    await ctx.close();
  }
  if (d.stages) { // (7) every step of a whole run has its counted line, the tab slowed
    const [ctx, pg] = await open();
    await watchLines(pg);
    const slow = await slowDown(ctx, pg, d.slow);
    await pg.setInputFiles('#file', d.big);
    await until(pg, has, 'the end of reading', 600000, d.done);
    for (const [k, sel, v] of d.runSetup || []) if (k === 'fill') await pg.fill(sel, v);
    await pg.click(d.run);
    await until(pg, has, 'the end of the run', 600000, d.runDone);
    await speedUp(slow);
    const lines = await pg.evaluate(() => window.__lines), nums = (x) => Number(x.replace(/,/g, ''));
    const per = d.stages.map(([name, re]) => {
      const at = lines.map((t, k) => (re.test(t) ? k : -1)).filter((k) => k >= 0);
      const steps = at.map((k) => re.exec(lines[k])).map((m) => [nums(m[1]), nums(m[2])]);
      const total = steps.length ? steps[0][1] : 0, between = new Set(steps.map((x) => x[0]).filter((v) => v > 0 && v < total)), want = Math.min(3, Math.max(0, Math.ceil(total) - 1));
      assert.ok(steps.length && between.size >= want, `${id} (7): step ${name} has ${between.size} different counts between 0 and its total ${total} on its line (at least ${want}: ${steps.map((x) => x.join('/')).join(' ') || 'no line'})`);
      assert.ok(steps.every((x, k) => x[1] === steps[0][1] && (k === 0 || x[0] >= steps[k - 1][0]) && x[0] <= x[1]), `${id} (7): step ${name}: the counts do not go up to one total: ${steps.map((x) => x.join('/')).join(' ')}`);
      return { name, first: at[0], steps };
    });
    for (let k = 1; k < per.length; k++) assert.ok(per[k].first > per[k - 1].first, `${id} (7): step ${per[k].name} came before ${per[k - 1].name}`);
    const last = per.at(-1).steps.at(-1);
    assert.equal(last[0], last[1], `${id} (7): the last step's last count is not its total: ${last.join('/')}`);
    out.stages = per.map((x) => `${x.name} ${new Set(x.steps.map((y) => y[0])).size}`).join(', ');
    await ctx.close();
  }
  if (d.zipStop) { // (7) Stop during the last step: the work ends as stopped, its sentence, no result link
    const [ctx, pg] = await open();
    await watchLines(pg);
    const slow = await slowDown(ctx, pg, d.slow);
    await pg.setInputFiles('#file', d.big);
    await until(pg, has, 'the end of reading', 600000, d.done);
    for (const [k, sel, v] of d.runSetup || []) if (k === 'fill') await pg.fill(sel, v);
    const b = await counts(pg), re = d.stages.at(-1)[1];
    // Stop pressed inside the page once the last step counts more than 0; the number of lines then is kept (tests/wait.cjs)
    const stop = await WAIT.pressWhen(pg, d.stop, (src) => window.__lines.some((t) => new RegExp(src).test(t) && !/^\D*0(\.0+)?\D/.test(t)) && window.__lines.length, re.source, { ms: 600000, what: 'Stop with the last step under way' });
    await pg.click(d.run);
    const atStop = await stop.done();
    await until(pg, said, 'the sentence after Stop in the last step', 120000, [d.zipStop[0], d.zipStop[1].source]);
    await until(pg, () => document.documentElement.dataset.heavyActive === '0', 'no job left after Stop in the last step');
    await speedUp(slow);
    const c = await counts(pg);
    { // the count after Stop: at most one more piece, never the total (a writing that went on to its end, its Stop checked
      // only at the end, passed the checks below: 2026-12-03)
      const all = await pg.evaluate(() => window.__lines), nums = (x) => Number(x.replace(/,/g, ''));
      const vals = (from, to) => all.slice(from, to).map((t) => re.exec(t)).filter(Boolean).map((m) => [nums(m[1]), nums(m[2])]);
      const before = vals(0, atStop), after = vals(atStop), last = before.length ? before.at(-1)[0] : 0;
      const grew = [...new Set(after.map((x) => x[0]).filter((v) => v > last))];
      assert.ok(grew.length <= 1, `${id} (7): the last step's count went on after Stop: ${last} -> ${grew.join(', ')}`);
      assert.ok(![...before, ...after].some((x) => x[0] >= x[1]), `${id} (7): the last step's count reached its total although Stop was pressed`);
      out.zipStopAt = `${last} of ${before.length ? before.at(-1)[1] : '?'}`;
    }
    assert.ok(c.stopped >= b.stopped + 1, `${id} (7): Stop in the last step did not end a job as stopped (stopped ${b.stopped} -> ${c.stopped})`);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, `${id} (7): a result link after Stop in the last step`);
    out.zipStop = true;
    await ctx.close();
  }
  if (d.kind === 'worker') {
    { // (5) a browser that refuses to make the worker: a sentence, and the next file is taken (no page error)
      const [ctx, pg] = await open({ init: () => { window.Worker = function () { throw new Error('this test refuses to make workers'); }; } });
      for (const round of [1, 2]) {
        await clear(pg); await pg.setInputFiles('#file', d.next);
        await until(pg, said, `the sentence when no worker can be made (${round})`, 120000, [d.engineAt, d.engineSaid.source]);
      }
      await ctx.close();
    }
    { // (6) a worker that never answers: waiting at quiet - 1 s, the sentence at quiet + 1 s (the page's clock moved on)
      const silent = 'self.onmessage = () => {};';
      const [ctx, pg] = await open({ before: async (c, p) => { await c.route(d.workerScript, (r) => r.fulfill({ contentType: 'text/javascript', body: silent })); await p.clock.install(); } });
      await pg.setInputFiles('#file', d.next);
      await until(pg, () => document.documentElement.dataset.heavyActive === '1', 'a job sent to the silent worker');
      await pg.clock.runFor(d.quiet - 1000);
      assert.ok(!(await pg.evaluate(said, [d.engineAt, d.timeSaid.source])) && (await counts(pg)).active === 1, `${id} (6): the job ended before the quiet time`);
      await pg.clock.runFor(2000);
      await until(pg, said, 'the quiet-time sentence', 120000, [d.engineAt, d.timeSaid.source]);
      assert.equal((await counts(pg)).active, 0, `${id} (6): a job still waits after the quiet time`);
      await ctx.close();
    }
  }
  return `${id}: longest frame gap ${out.gap} ms while working (tab slowed ${d.gapSlow || 1} times${out.yields !== undefined ? `, ${out.yields} yields through pacer()` : ''}); ${out.steps} counts going up to the total; Stop ${d.kind === 'worker' ? 'ended the worker' : 'stopped the loop'} and the next file opened; other files chosen ended the work before; over the limit: "${out.over}", then the next file opened${d.kind === 'worker' ? `; no worker made: said, next file taken; silent worker: waiting at ${(d.quiet - 1000) / 1000} s, said at ${(d.quiet + 1000) / 1000} s` : ''}${out.stages ? `; counts on every step (different values): ${out.stages}${out.zipStop ? ', Stop in the last step ended it' : ''}` : ''}`;
}

// e2e section heavy-files: every tool of the scope whose TOOL_TESTS line has heavy.big
async function heavyChecks({ browser, base, results, external, errors, TOOL_TESTS, runsTool }) {
  const said = [];
  for (const [id, t] of Object.entries(TOOL_TESTS)) {
    if (!t.heavy || typeof t.heavy !== 'object' || !runsTool(id)) continue;
    const [file, name] = t.heavy.big.split('#');
    const made = require(path.join(__dirname, '..', file))[name]();
    try {
      assert.equal(made.id, id, `${t.heavy.big}: made for ${made.id}, not ${id}`);
      said.push(await heavyCheck({ browser, base, made, external, errors }).catch(async (e) => { if (e && typeof e.message === 'string' && !e.message.startsWith(id)) e.message = `${id} heavy: ${e.message}`; if (/context was destroyed|Target closed|crash/i.test(e.message)) await new Promise((r) => setTimeout(r, 500)); /* (the event of the navigation comes after the error) */ if (/context was destroyed|Target closed|crash/i.test(e.message)) e.message += ` [pages of this check, in order: ${(made.__navs || []).slice(process.env.HEAVY_DEBUG ? -30 : -12).join('; ')}]`; throw e; })); // (which tool: a Playwright error does not say)
    } finally { if (made.cleanup) made.cleanup(); } // (its temporary folder goes also when a check fails)
  }
  const debts = Object.values(TOOL_TESTS).filter((t) => typeof t.heavy === 'string' && t.heavy.startsWith('debt: ')).length;
  results.push(`heavy files (tests/heavy-e2e.cjs): ${said.length ? said.join('; ') : 'no tool of this scope declares heavy.big'}; ${debts} tools still say debt`);
}

// e2e section shared-parts-node: the Node tests of the shared parts (tests/safe-out.mjs: what may be written into a
// result file, on the inputs of the 2026-12-03 reviews; tests/heavy.mjs: totals, preview cuts, slices, newest ask)
function sharedNodeChecks({ results }) {
  const { spawnSync } = require('child_process');
  for (const f of ['safe-out.mjs', 'heavy.mjs']) {
    const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 300000 });
    assert.equal(r.status, 0, `tests/${f}:\n` + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
}

module.exports = { heavyCheck, heavyChecks, sharedNodeChecks, GAP_MS };

if (require.main === module) { // alone, on a built site: node tests/heavy-e2e.cjs [dist folder] <tool id>=tests/<file>.cjs#<function> …
  // (the cases as TOOL_TESTS heavy.big names them; read from the arguments, so this file reads no other helper by name)
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const args = process.argv.slice(2), dist = args[0] && !args[0].includes('=') ? args.shift() : path.join(__dirname, '..', 'dist');
    const cases = Object.fromEntries(args.map((a) => { const [id, big] = a.split('='); return [id, { heavy: { big } }]; }));
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await heavyChecks({ browser, base, results, external, errors, TOOL_TESTS: cases, runsTool: () => true });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('HEAVY E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('HEAVY E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
