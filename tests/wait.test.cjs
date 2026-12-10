// tests/wait.cjs: its waits on a local page with the site's kind of CSP (no unsafe-eval), and the static check that keeps
// the browser tests on it.
//   (1) until gives the value and says what it waited for; untilFor's rounds count waits, not the clock
//   (2) pressWhen presses Stop in a phase that lasts two frames, which a poll every 50 ms from here misses most of the
//       time (counted below, not asserted: a poll may be lucky); actWhen chooses a file inside such a phase
//   (3) settled gives the size a ResizeObserver sets a few frames after the change, where a read right after the
//       change gives the old one
//   (4) static, over every browser test (a file that opens Chromium or is given a page): no new poll helper (a function
//       with a loop of waits) outside tests/wait.cjs; no more poll loops, fixed-wait-then-assert lines, or presses of
//       a Stop / Cancel / Abort button by a selector than tests/wait-exemptions.json lists for the file (the list only
//       goes down: a count above what is there now fails too, so a fixed one is taken off); no poll loop followed by a
//       press or a choice of files (phase from here, then act: pressWhen / actWhen); no size read right after
//       setViewportSize. Each check is first run on made-up files that must fail it.
//   What it cannot see: a read right after a press whose handler finishes later (form (c)) when no wait is written at
//   all (whether a handler is synchronous is in the page's code), and a measure right after a page or file is opened.
//   node tests/wait.test.cjs
'use strict';
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), assert = require('assert');

const done = [];
// ---------- the static check ----------
const DIR = __dirname;
const EXEMPT = path.join(DIR, 'wait-exemptions.json');
const browserFile = (t) => /chromium\.launch\(|newPage\(|\bpg\.(goto|click|evaluate)\(/.test(t);
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[\s;,{}()])\/\/.*$/gm, '$1');
const LOOP = /\bwhile\s*\(|\bfor\s*\(\s*let\b/; // (a for…of over a list is not a poll)
const PAUSE = /waitForTimeout\(|setTimeout\(\s*r\b|setTimeout\(\s*ok\b|new Promise\(\(r\) => setTimeout/;
// a line in a poll loop: a pause on a line with a loop, or within 3 lines under a loop line that opens a block
const pollLines = (L) => L.map((l, i) => PAUSE.test(l) && (LOOP.test(l) || L.slice(Math.max(0, i - 3), i).some((p) => LOOP.test(p) && /\{\s*$/.test(p)))).map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
// a named poll helper: const x = async (…) => { …loop…pause… } or async function x(…) { …loop…pause… } on one line
const HELPER = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*async\s*\([^)]*\)\s*=>\s*\{(.*)$|async\s+function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{(.*)$/;
const helpers = (L) => L.map((l) => { const m = HELPER.exec(l); if (!m) return null; const body = m[2] ?? m[4]; return LOOP.test(body) && PAUSE.test(body) ? m[1] || m[3] : null; }).filter(Boolean);
// a fixed wait, then an assert on the same line after it or on the next line
const fixedThenAssert = (L) => L.map((l, i) => { const m = /waitForTimeout\(\s*\d+\s*\)/.exec(l); if (!m || LOOP.test(l)) return -1; return /assert/.test(l.slice(m.index) + '\n' + (L[i + 1] || '')) ? i : -1; }).filter((i) => i >= 0);
// a press of a Stop / Cancel / Abort button by its selector (not through pressWhen)
const STOPSEL = /\.(click|tap|dispatchEvent)\(\s*(['"`])([^'"`]*\b(?:stop|cancel|abort)\b[^'"`]*|[^'"`]*-(?:stop|cancel|abort)\b[^'"`]*)\2/i;
const stopPresses = (L) => L.map((l, i) => (STOPSEL.test(l) || /\.(click|tap)\(\s*d\.stop\b/.test(l) ? i : -1)).filter((i) => i >= 0);
// a poll loop, then right away a press or a choice of files
const ACT = /\.(click|tap|setInputFiles|press)\(/;
// (on the loop's line after it, or on the next line; an assert between means the poll waited for a state that stays)
const pollThenAct = (L) => pollLines(L).filter((i) => { const after = L[i].slice(L[i].search(PAUSE)).replace(/^[^;]*;/, ''); const next = L[i + 1] || ''; return ACT.test(after) || (!/assert/.test(after) && ACT.test(next.split(/assert/)[0])); });
// a size read right after setViewportSize (same line or next), not through settled
const SIZE = /getBoundingClientRect|scrollWidth|clientWidth|offsetWidth|boundingBox\(|innerWidth/;
// (through a wait: tests/wait.cjs or a file's own name for it, until / poll)
const viewportThenSize = (L) => L.map((l, i) => { const k = l.indexOf('setViewportSize('); if (k < 0) return -1; const after = l.slice(k) + '\n' + (L[i + 1] || ''); return SIZE.test(after) && !/WAIT\.|settled\(|until\(|poll\(/.test(after) ? i : -1; }).filter((i) => i >= 0);

function scan(dir) {
  const out = {};
  for (const n of fs.readdirSync(dir).sort()) {
    if (!/\.(cjs|mjs)$/.test(n) || n === 'wait.cjs' || n === 'wait.test.cjs') continue;
    const raw = fs.readFileSync(path.join(dir, n), 'utf8');
    if (!browserFile(raw)) continue;
    const L = code(raw).split('\n');
    out[n] = { helpers: helpers(L), polls: pollLines(L).length, fixedAssert: fixedThenAssert(L).length, stops: stopPresses(L).map((i) => STOPSEL.exec(L[i])?.[3] || 'd.stop'),
      pollThenAct: pollThenAct(L).map((i) => i + 1), viewportThenSize: viewportThenSize(L).map((i) => i + 1),
      lateChooser: L.map((l, i) => (/waitForEvent\(\s*['"]filechooser['"]/.test(l) ? i + 1 : -1)).filter((i) => i > 0) };
  }
  return out;
}
function problems(dir, ex) {
  const out = [], s = scan(dir);
  for (const [n, r] of Object.entries(s)) {
    const e = ex.files[n] || {};
    const allowed = e.helpers || [];
    for (const h of r.helpers) if (!allowed.includes(h)) out.push(`${n}: a poll helper of its own (${h}): use tests/wait.cjs (until, untilFor, poll, untilNode, settled)`);
    for (const h of allowed) if (!r.helpers.includes(h)) out.push(`${n}: the listed helper ${h} is gone: take it off tests/wait-exemptions.json`);
    for (const [k, what] of [['polls', 'poll loops written out'], ['fixedAssert', 'fixed waits followed by an assert']]) {
      const want = e[k] || 0;
      if (r[k] > want) out.push(`${n}: ${r[k]} ${what}, ${want} listed: use tests/wait.cjs (a condition, or settled for a measure)`);
      if (r[k] < want) out.push(`${n}: ${r[k]} ${what}, ${want} listed: lower the count in tests/wait-exemptions.json (the list only goes down)`);
    }
    const stops = Object.keys(e.stops || {});
    for (const x of r.stops) if (!stops.includes(x)) out.push(`${n}: Stop/Cancel pressed by its selector (${x}) after a wait from here: press it with WAIT.pressWhen, installed before the step that starts the phase`);
    for (const x of stops) if (!r.stops.includes(x)) out.push(`${n}: the listed press of ${x} is gone: take it off tests/wait-exemptions.json`);
    for (const l of r.pollThenAct) out.push(`${n}:${l}: a poll from here, then a press or a choice: use WAIT.pressWhen / WAIT.actWhen`);
    for (const l of r.viewportThenSize) out.push(`${n}:${l}: a size read right after setViewportSize: read it with WAIT.settled`);
    for (const l of r.lateChooser) out.push(`${n}:${l}: waitForEvent('filechooser') right before the press can lose the picker (tests/e2e.cjs pickers()): add one 'filechooser' listener before goto and queue the pickers`);
  }
  for (const n of Object.keys(ex.files)) if (!s[n]) out.push(`tests/wait-exemptions.json names ${n}, not a browser test here`);
  return out;
}

(async () => {
  // (4) made-up files first: each must fail
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-test-'));
  const made = {
    'h.cjs': "const until = async (pg, fn) => { for (let k = 0; k < 9; k++) { if (await pg.evaluate(fn)) return; await pg.waitForTimeout(50); } };\nawait pg.goto('x');\n",
    'p.cjs': "await pg.goto('x');\nfor (let k = 0; k < 9 && !(await pg.$eval('#s', (e) => e.textContent)).includes('reading'); k++) await pg.waitForTimeout(50);\nawait pg.click('#go');\n",
    's.cjs': "await pg.goto('x');\nawait pg.waitForSelector('#xx-stop'); await pg.click('#xx-stop');\n",
    'f.cjs': "await pg.goto('x');\nawait pg.waitForTimeout(300); assert.equal(1, 1);\n",
    'v.cjs': "await pg.goto('x');\nawait pg.setViewportSize({ width: 320, height: 640 });\nconst w = await pg.evaluate(() => document.scrollingElement.scrollWidth);\n",
    'c.cjs': "await pg.goto('x');\nconst chooser = pg.waitForEvent('filechooser', { timeout: 10000 });\nawait pg.keyboard.press('Enter');\n",
    'ok.cjs': "await pg.goto('x');\nconst s = await WAIT.pressWhen(pg, '#xx-stop', WAIT.phaseText, ['#status', 'reading']);\nawait pg.click('#run');\n",
  };
  for (const [n, t] of Object.entries(made)) fs.writeFileSync(path.join(box, n), t);
  const p = problems(box, { files: {} });
  for (const n of ['h.cjs', 'p.cjs', 's.cjs', 'f.cjs', 'v.cjs', 'c.cjs']) assert.ok(p.some((x) => x.startsWith(n)), `the static check misses ${n}: ${p.join(' | ')}`);
  assert.ok(!p.some((x) => x.startsWith('ok.cjs')), 'a press through pressWhen passes: ' + p.join(' | '));
  assert.ok(problems(box, { files: { 'f.cjs': { fixedAssert: 2 } } }).some((x) => x.startsWith('f.cjs') && /lower the count/.test(x)), 'a count above the file\'s fails (the list only goes down)');
  // this folder
  const ex = JSON.parse(fs.readFileSync(EXEMPT, 'utf8'));
  const here = problems(DIR, ex);
  assert.deepEqual(here, [], 'browser tests and tests/wait-exemptions.json:\n' + here.join('\n'));
  const s = scan(DIR), sum = (k) => Object.values(s).reduce((a, r) => a + (Array.isArray(r[k]) ? r[k].length : r[k]), 0);
  done.push(`static: ${Object.keys(s).length} browser test files; listed and left: ${sum('helpers')} poll helpers, ${sum('polls')} poll loops, ${sum('fixedAssert')} fixed waits before an assert, ${sum('stops')} Stop/Cancel presses by selector; no poll-then-act, no size right after a resize; 5 of 5 made-up wrong files found`);
  // --static: the check of the files alone, without the browser part below (bets/webtools/checks.sh, before the e2e)
  if (process.argv.includes('--static')) { fs.rmSync(box, { recursive: true, force: true }); console.log(done.join('\n')); console.log(`wait: ${done.length} checks passed (static only)`); return; }

  // (1)-(3) on a local page with a CSP like the site's
  const PAGE = `<!doctype html><meta charset=utf-8><title>t</title><p id=status></p><div id=box style="width:200px"><select id=sel style="width:100%"><option>a</option></select></div>
<button id=run>Start</button><input type=file id=file><p id=got></p><script src=/p.js></script>`;
  const JS = `let stopped = 0;
try { eval('1'); document.body.dataset.evalSaid = 'ran'; } catch (e) { document.body.dataset.evalSaid = e.name; }
document.getElementById('run').addEventListener('click', () => {
  const s = document.getElementById('status'); stopped = 0;
  s.textContent = 'opening';
  // a phase of two frames, with its Stop button only then
  requestAnimationFrame(() => { s.textContent = 'reading'; const b = document.createElement('button'); b.id = 'stop'; b.textContent = 'Stop'; b.onclick = () => { stopped = 1; }; s.after(b);
    requestAnimationFrame(() => requestAnimationFrame(() => { b.remove(); s.textContent = stopped ? 'stopped while reading' : 'writing'; setTimeout(() => { if (!stopped) s.textContent = 'done'; }, 30); })); });
});
document.getElementById('file').addEventListener('change', (e) => { document.getElementById('got').textContent = [...e.target.files].map((f) => f.name + ':' + f.size).join(',') + ' during ' + document.getElementById('status').textContent; });
// a ResizeObserver sets the width a few frames after the box is resized
new ResizeObserver(() => { let n = 3; const go = () => { if (--n) return requestAnimationFrame(go); document.getElementById('sel').style.width = (document.getElementById('box').clientWidth - 20) + 'px'; }; requestAnimationFrame(go); }).observe(document.getElementById('box'));
window.later = () => setTimeout(() => { document.body.dataset.later = '1'; }, 300);`;
  const srv = http.createServer((q, r) => {
    const h = { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" };
    if (q.url === '/p.js') { r.writeHead(200, { ...h, 'content-type': 'text/javascript' }); r.end(JS); } else { r.writeHead(200, { ...h, 'content-type': 'text/html' }); r.end(PAGE); }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  const URL_ = `http://127.0.0.1:${srv.address().port}/`;
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { elapsed } = await import('./timing.mjs');
  const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
  try {
    const pg = await browser.newPage();
    await pg.goto(URL_);
    assert.equal(await pg.evaluate(() => document.body.dataset.evalSaid), 'EvalError', 'the page\'s own script may not eval (a CSP without unsafe-eval, as the site\'s)');
    // (1)
    await pg.evaluate(() => window.later());
    assert.equal(await WAIT.until(pg, () => document.body.dataset.later, 'later', 5000), '1');
    await assert.rejects(WAIT.untilFor('tool-x: ', 200)(pg, () => false, 'nothing'), /^Error: tool-x: waited for nothing$/);
    await pg.evaluate(() => { window.__looks = 0; });
    await assert.rejects(WAIT.untilFor('', 150, { rounds: true })(pg, () => { window.__looks++; return false; }, 'x'));
    assert.equal(await pg.evaluate(() => window.__looks), 4, 'rounds: 150 ms = 3 looks with a 50 ms wait after each, then one last look');
    assert.equal(await WAIT.poll(pg, () => 0, null, 100), 0, 'poll gives the last value');
    let n = 0; assert.equal(await WAIT.untilNode(async () => ++n >= 3 && n, 'three', 2000), 3);
    await assert.rejects(WAIT.untilNode(async () => { throw new Error('boom'); }, 'x', 100), /boom/);
    assert.equal(await WAIT.untilNode(async () => { if (++n < 6) throw new Error('not yet'); return 'ok'; }, 'x', 2000, { quiet: true }), 'ok');
    done.push('until, untilFor (prefix, rounds), poll, untilNode (quiet): values and sentences');
    // (2) a poll from here every 50 ms, then a press: counted, not asserted
    let polled = 0;
    for (let k = 0; k < 5; k++) {
      await pg.goto(URL_); await pg.click('#run');
      for (let j = 0; j < 40 && !/reading/.test(await pg.$eval('#status', (e) => e.textContent)); j++) await pg.waitForTimeout(50);
      if (await pg.$('#stop')) { await pg.click('#stop', { timeout: 200 }).catch(() => {}); }
      await pg.waitForTimeout(100);
      if (/stopped while reading/.test(await pg.$eval('#status', (e) => e.textContent))) polled++;
    }
    for (let k = 0; k < 5; k++) {
      await pg.goto(URL_);
      const stop = await WAIT.pressWhen(pg, '#stop', WAIT.phaseText, ['#status', '^reading$'], { ms: 10000 });
      await pg.click('#run');
      assert.equal(await stop.done(), 'reading', 'pressWhen: the value when it pressed');
      await WAIT.until(pg, () => /stopped|done/.test(document.getElementById('status').textContent), 'the end', 5000);
      assert.equal(await pg.$eval('#status', (e) => e.textContent), 'stopped while reading', `pressWhen ${k + 1}/5: Stop pressed inside the two-frame phase`);
    }
    {
      await pg.goto(URL_);
      const st = await WAIT.pressWhen(pg, '#nothing', WAIT.present, '#nothing', { ms: 300 });
      await assert.rejects(st.done(), /never held/);
    }
    for (let k = 0; k < 3; k++) {
      await pg.goto(URL_);
      const f = path.join(box, 'next.txt'); fs.writeFileSync(f, 'hello');
      const ch = await WAIT.actWhen(pg, { files: '#file', list: [WAIT.fileOf(f, 'text/plain')] }, WAIT.phaseText, ['#status', '^reading$'], { ms: 10000 });
      assert.equal(await ch.taken(), false);
      await pg.click('#run'); await ch.done();
      assert.equal(await pg.$eval('#got', (e) => e.textContent), 'next.txt:5 during reading', 'actWhen: the file chosen inside the phase');
      assert.equal(await ch.taken(), true);
    }
    done.push(`pressWhen 5/5 and actWhen 3/3 inside a two-frame phase (a poll every 50 ms from here, then a press: ${polled}/5)`);
    // (3)
    await pg.goto(URL_);
    await WAIT.settled(pg, () => document.getElementById('sel').style.width);
    await pg.evaluate(() => { document.getElementById('box').style.width = '300px'; });
    const right = await pg.evaluate(() => document.getElementById('sel').style.width);
    const after = await WAIT.settled(pg, () => document.getElementById('sel').style.width, null, { frames: 5 });
    assert.equal(after, '280px', 'settled: the width set a few frames after the resize');
    const { ms: tookMs } = await elapsed(() => WAIT.settled(pg, () => 1, null, { minMs: 200 })); assert.ok(tookMs >= 200, `settled minMs: ${tookMs} ms`); // (a lower bound: holds on a busy machine)
    done.push(`settled: the width a ResizeObserver set 3 frames after a resize (${after}; read right after: ${right || '(none yet)'})`);
  } finally { await browser.close(); srv.close(); fs.rmSync(box, { recursive: true, force: true }); }
  console.log(done.join('\n'));
  console.log(`wait: ${done.length} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
