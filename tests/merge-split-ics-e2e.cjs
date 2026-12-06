// Merge & Split ICS: the engine's Node test (tests/ics-merge.mjs) and the browser checks of the page, on the test files
// of research/merge-split-ics/make_samples.py (made into a temporary folder). Each saved file is judged by
// research/merge-split-ics/check.py, a separate reader in Python, not by the site's code; the ZIP of the parts is read
// with Python's zipfile (every CRC checked).
// Called from e2e.cjs (section merge-split-ics), or alone on a built site: node tests/merge-split-ics-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/merge-split-ics');
const REFUSE = { empty: /r01-empty\.ics is empty \(0 bytes\)\./, notIcs: /r02-csv\.ics does not contain BEGIN:VCALENDAR/, vcal: /r03-vcal\.ics uses the older vCalendar 1\.0 format/, zipEmpty: /r04-no-ics\.zip is a ZIP file with no \.ics file in it\./ };

const { samples } = require('./merge-split-ics-samples.cjs');
const zipRead = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c',
  'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
  'print(json.dumps({"bad":z.testzip(),"names":z.namelist(),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()},"notes":z.read("notes.txt").decode() if "notes.txt" in z.namelist() else None}))'],
  { input: buf, maxBuffer: 1 << 26, timeout: 60000, killSignal: 'SIGKILL' }).toString());
const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');

async function mergeIcsChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  { // the engine in Node (unit cases, the judge given broken copies, made-up files and public samples, round trip, notes, time)
    const r = spawnSync(process.execPath, [path.join(__dirname, 'ics-merge.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 1500000 });
    assert.equal(r.status, 0, 'tests/ics-merge.mjs:\n' + r.stdout + r.stderr);
    out.push(r.stdout.trim().split('\n').pop());
  }
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-msi-out-'));
  const URL_ = `${base}/en/merge-split-ics/`;
  const judge = (src, outs, args = []) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--sources', ...src.map((f) => path.join(DEV, f)), '--outputs', ...outs, ...args], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`merge-split-ics: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`merge-split-ics: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('merge-split-ics: ', 30000); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#options > .cx-err') || !!document.querySelector('#mx-list #mx-summary') || !!document.querySelector('#mx-list .cx-err'), 'the preview');
  const fresh = async (pg) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); };
  const choose = async (pg, files) => { await fresh(pg); await pg.setInputFiles('#file', files.map((f) => path.join(DEV, f))); await ready(pg); };
  // a change asks the worker again: wait until the summary is the one for the new choices
  const settle = (pg, before) => until(pg, (b) => { const s = document.getElementById('mx-summary'); const e = document.querySelector('#mx-list .cx-err'); return (s && s.textContent !== b) || !!e; }, 'the new preview', 30000, before);
  const listText = (pg) => pg.$eval('#mx-list', (e) => e.textContent);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const saveAll = async (pg) => { const files = []; for (const [name, href] of await links(pg)) { const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); files.push(p); } return files; };

  { // every test file alone with the defaults (merge, exact copies): the saved file judged; refusals in words; 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let saved = 0, refused = 0, items = 0;
    for (const [f, x] of Object.entries(EXP)) {
      await fresh(pg); reqs.length = 0;
      await pg.setInputFiles('#file', path.join(DEV, f)); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options', (e) => e.textContent)), f + ': refused when chosen: ' + await pg.$eval('#options', (e) => e.textContent));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st), `${f}: ${st}`);
        assert.equal((await links(pg)).length, 0, f + ': nothing saved'); refused++; continue;
      }
      const [cls, st] = await start(pg);
      if (!x.items || f === 'm06-cancel.ics' || f === 'm12-other-scale.ics') { assert.ok(/\berr\b/.test(cls) && /There is no event or other item to save/.test(st), `${f}: nothing to save: ${st}`); continue; }
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const l = await links(pg);
      const stem = f.replace(/\.(ics|zip)$/, '');
      assert.deepEqual(l.map((a) => a[0]), [`${stem}-merged.ics`], f + ': one file');
      const c = judge([f], await saveAll(pg));
      assert.ok(c.same, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      items += c.items_saved; saved++;
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
    }
    await ctx.close();
    out.push(`${saved} files merged alone with the defaults, ${items} items the same as check.py; ${refused} refused in words; 3 with nothing to save said so; 0 requests`);
  }
  { // all files together: the tables, the notes (what is left out or changed first), every choice, judged
    const [ctx, pg] = await open();
    const all = Object.keys(EXP).filter((f) => !EXP[f].refuse);
    await choose(pg, all);
    const t = await listText(pg);
    for (const must of ['Copies left out: ', 'is a scheduling message (METHOD:CANCEL)', 'is an invitation (METHOD:REQUEST)', 'The time zone "America/New_York" is defined differently in m03-home.ics and m04-new-york.ics', 'which no file defines and this browser does not know', 'was read as UTF-16', 'items without an END line, left out: 1 (line 6)', 'lines with bytes that are not UTF-8: 1 (line 13)', 'a time zone definition without a TZID', 'holds no event or other item'])
      assert.ok(t.includes(must), 'notes: missing ' + must + ' in ' + t);
    const order = await pg.$$eval('#mx-notes li', (l) => l.map((x) => x.classList.contains('mx-out')));
    assert.ok(order.indexOf(false) > 0 && order.lastIndexOf(true) < order.indexOf(false), 'what is left out or changed comes first: ' + order.join());
    assert.equal(await pg.$$eval('#mx-files tbody tr', (l) => l.length), all.length + 1, 'a row per file (the ZIP holds two)');
    assert.ok((await pg.$eval('#mx-files tfoot', (e) => e.textContent)).startsWith('All files'), 'a total row');
    const cases = [
      [{}, [], 1], [{ dup: 'newest' }, ['--dup', 'newest'], 1],
      [{ do: 'split', by: 'year' }, ['--split', 'year'], 10], [{ do: 'split', by: 'count', count: '40' }, ['--split', 'count:40'], 0], [{ do: 'split', by: 'size', mb: '0.01' }, ['--split', `size:${Math.floor(0.01 * 1048576)}`], 0],
    ];
    const done = [];
    for (const [o, args, parts] of cases) {
      await choose(pg, all);
      let before = await pg.$eval('#mx-summary', (e) => e.textContent);
      if (o.do) { await pg.selectOption('#mx-do', o.do); await settle(pg, before); before = await pg.$eval('#mx-summary', (e) => e.textContent); }
      if (o.dup) { await pg.selectOption('#mx-dup', o.dup); await until(pg, () => /highest SEQUENCE/.test(document.getElementById('mx-dup-hint').textContent), 'the newest rule'); await settle(pg, before); before = await pg.$eval('#mx-summary', (e) => e.textContent); }
      if (o.by) { await pg.selectOption('#mx-by', o.by); if (o.by !== 'year') await settle(pg, before); before = await pg.$eval('#mx-summary', (e) => e.textContent); }
      if (o.count) { await pg.fill('#mx-count', o.count); await settle(pg, before); }
      if (o.mb) { await pg.fill('#mx-mb', o.mb); await settle(pg, before); }
      const shownParts = await pg.$$eval('#mx-parts tbody tr', (l) => l.length);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), JSON.stringify(o) + ' ' + st);
      const l = await links(pg);
      const said = await pg.$eval('#output .sl-result', (e) => e.textContent);
      let files;
      if (!o.do) { assert.deepEqual(l.map((a) => a[0]), ['merged-calendar.ics'], 'merged name'); assert.ok(said.startsWith('merged-calendar.ics: '), 'the result line names the file: ' + said); files = await saveAll(pg); }
      else {
        assert.equal(l[0][0], 'merged-calendar-parts.zip', 'the ZIP first'); assert.equal(l.length - 1, shownParts, `a link per part, as the table said: ${JSON.stringify(o)} table ${shownParts}, links ${l.length - 1}`);
        assert.ok(said.includes(`${l[1][0]} to ${l[l.length - 1][0]}`), 'the result line names the first and last part: ' + said);
        if (parts) assert.equal(shownParts, parts, 'parts by year');
        const zipBuf = await blobOf(pg, l[0][1]);
        const z = zipRead(zipBuf); assert.equal(z.bad, null, 'ZIP CRCs');
        files = [];
        for (const [name, href] of l.slice(1)) { const b = await blobOf(pg, href); assert.equal(z.sha[name], sha(b), name + ': the same in the ZIP'); const p = path.join(tmp, name); fs.writeFileSync(p, b); files.push(p); }
        assert.deepEqual(z.names.filter((n) => n !== 'notes.txt'), l.slice(1).map((a) => a[0]), 'ZIP names = links');
        assert.ok(z.notes && z.notes.startsWith('Notes from Merge & Split ICS Files') && z.notes.includes('Copies left out'), 'notes.txt in the ZIP');
      }
      const c = judge(all, files, args);
      assert.ok(c.same, `${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.ok(/Keep the original files until/.test(await pg.$eval('#output', (e) => e.textContent)), 'the line about keeping the originals');
      done.push(`${o.do || 'merge'}${o.by ? ' by ' + o.by : ''}${o.dup ? ' newest' : ''}: ${files.length} files, ${c.items_saved} items`);
    }
    // wrong numbers: said under the choices and by Start
    await choose(pg, ['m10-years.ics']);
    await pg.selectOption('#mx-do', 'split'); await pg.selectOption('#mx-by', 'count'); await pg.fill('#mx-count', '0');
    await until(pg, () => /Enter the number of items/.test(document.getElementById('mx-list').textContent), 'the count sentence');
    let [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && /Enter the number of items/.test(st), 'Start refuses a count of 0: ' + st);
    await pg.selectOption('#mx-by', 'size'); await pg.fill('#mx-mb', '1,5');
    await until(pg, () => /Enter the largest part in MB/.test(document.getElementById('mx-list').textContent), 'the size sentence');
    // too many parts
    await pg.selectOption('#mx-by', 'count'); await pg.fill('#mx-count', '1');
    await until(pg, () => !!document.querySelector('#mx-parts'), 'the parts');
    assert.equal(await pg.$eval('#mx-parts caption', (e) => e.textContent), 'The first 50 of 220 new files', 'the table says how many it leaves out (222 items, one series of 3)');
    await ctx.close();
    out.push('all files at once: notes with what is left out or changed first, a row per file and a total; ' + done.join('; ') + ', each judged; parts = links = ZIP entries (CRC), notes.txt in the ZIP; wrong numbers said');
  }
  { // markup in a file name and in values stays text; other types are skipped in words
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.ics', mimeType: 'text/calendar', buffer: fs.readFileSync(path.join(DEV, 'm01-work.ics')) }]);
    await ready(pg);
    assert.ok((await listText(pg)).includes('<img src=x onerror=alert(2)>.ics'), 'the name as text');
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the name');
    const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
    assert.equal((await links(pg))[0][0], '_img src=x onerror=alert(2)_-merged.ics', 'the saved name without < > ');
    await fresh(pg);
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a calendar file or ZIP by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // axe with the tables, the notes and a result on screen, light and dark
    await choose(pg, ['m01-work.ics', 'm03-home.ics', 'm04-new-york.ics']); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} merge-split-ics with the tables and a result: ${v.join(' | ')}`);
    }
    // a refused file, then a good one added on the same page: the good one is merged, the refused one said
    await fresh(pg);
    await pg.setInputFiles('#file', path.join(DEV, 'r02-csv.ics')); await ready(pg);
    assert.ok(/r02-csv\.ics does not contain BEGIN:VCALENDAR/.test(await pg.$eval('#options', (e) => e.textContent)), 'refused alone');
    await pg.setInputFiles('#file', path.join(DEV, 'm04-new-york.ics')); await until(pg, () => !!document.getElementById('mx-summary'), 'the next file');
    assert.ok((await listText(pg)).includes('Left out: r02-csv.ics does not contain BEGIN:VCALENDAR'), 'the refused file in the notes');
    const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2) && /Left out: r02-csv\.ics/.test(s2), 'the next file merged: ' + s2);
    assert.deepEqual((await links(pg)).map((a) => a[0]), ['m04-new-york-merged.ics'], 'the next file saved');
    // every file refused: a line each
    await fresh(pg);
    await pg.setInputFiles('#file', ['r01-empty.ics', 'r02-csv.ics'].map((f) => path.join(DEV, f))); await ready(pg);
    assert.equal(await pg.$$eval('#options > .cx-err', (l) => l.length), 2, 'a line for each refused file');
    await ctx.close(); out.push('markup in the name and values as text, a safe saved name; other types skipped; a refused file then a good one; every file refused, a line each; axe 0 light/dark');
  }
  { // a large file (operator's four rules for heavy files): the page answers while the worker reads, a counted progress
    // line moves, Stop ends the work and the next file is read; the size limit is said in words (Node: tests/ics-merge.mjs)
    const BIG = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-msi-big-'));
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), BIG, '--big', '100000'], { stdio: 'ignore' });
    const big = path.join(BIG, 'big.ics');
    const [ctx, pg] = await open();
    // the lines are counted inside the page as they change, and Stop is pressed there once three different ones were shown
    // (tests/wait.cjs: a poll from here, then a press, could miss lines or come after the end of the reading); from here
    // the page is asked every 20 ms until then, each answer timed
    await pg.evaluate((re) => { window.__mxSeen = []; new MutationObserver(() => { const t = (document.getElementById('mx-progress') || {}).textContent || ''; if (new RegExp(re).test(t) && !window.__mxSeen.includes(t)) window.__mxSeen.push(t); }).observe(document, { subtree: true, childList: true, characterData: true }); }, '^Reading file 1 of 1, big\\.ics: [\\d.,]+ of [\\d.,]+ MB\\.$');
    const stop = await WAIT.pressWhen(pg, '#mx-stop', () => window.__mxSeen.length >= 3, null, { ms: 60000, what: 'Stop after three different counted lines' });
    await pg.setInputFiles('#file', big);
    let answers = 0, slowest = 0;
    const { elapsed } = await import('./timing.mjs');
    for (let i = 0; i < 3000; i++) { // (up to about a minute of 20 ms waits)
      const { value: pressed, ms } = await elapsed(() => stop.taken());
      slowest = Math.max(slowest, ms); answers++;
      if (pressed) break;
      await pg.waitForTimeout(20);
    }
    const seen = new Set(await pg.evaluate(() => window.__mxSeen));
    assert.ok(seen.size >= 3, 'a counted progress line that moves while reading: ' + [...seen].join(' | '));
    assert.ok(slowest < 1000, `the page answered within 1 s while the worker read (slowest ${slowest} ms of ${answers})`);
    await stop.done();
    await until(pg, () => /^Stopped\. Nothing was saved\./.test((document.querySelector('#options > .cx-err') || {}).textContent || ''), 'the stop sentence');
    assert.equal(await pg.$$eval('#mx-busy', (l) => l.length), 0, 'no progress line after Stop');
    await pg.click('#filelist button[data-action="remove"]');
    await pg.setInputFiles('#file', path.join(DEV, 'm04-new-york.ics')); await until(pg, () => !!document.getElementById('mx-summary'), 'the next file after Stop');
    const [c3, s3] = await start(pg); assert.ok(/\bok\b/.test(c3), 'the next file after Stop is merged: ' + s3);
    await ctx.close(); fs.rmSync(BIG, { recursive: true, force: true });
    out.push(`large file (100,000 events): ${seen.size} progress lines seen while reading, the page answered within ${Math.round(slowest)} ms each time, Stop ended the work and the next file merged`);
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'm10-years.ics')]);
    await ready(pg);
    await pg.focus('#mx-do'); await pg.selectOption('#mx-do', 'split'); // (a closed select does not change with the arrow keys in Chromium on macOS; the focus order is what is checked here)
    await until(pg, () => !document.querySelector('label.mx-split').hidden, 'the split choices');
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['mx-dup', 'mx-by'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, merge or split, copies, split by, Start, download');
  }
  { // 360 and 320 px: no sideways page scroll with the tables and after the run; the tables say they scroll sideways
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await choose(pg, ['m01-work.ics', 'm04-new-york.ics']);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the tables`);
      assert.ok(await pg.$$eval('#mx-list .mx-wide', (l) => l.some((e) => !e.hidden)), `${w} px: a wide table says it scrolls sideways`);
      // every option of every choice fits in its box without being cut (measured in the select's own font, with room for the arrow)
      await pg.selectOption('#mx-do', 'split'); await until(pg, () => !document.querySelector('label.mx-split').hidden, 'the split choices');
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const st = getComputedStyle(s); c.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; const room = s.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) - 20; for (const o of s.options) if (c.measureText(o.textContent).width > room) out.push(`${s.id}: ${o.textContent}`); if (s.getBoundingClientRect().right > document.documentElement.clientWidth) out.push(s.id + ' off the screen'); } return out; });
      assert.deepEqual(cut, [], `${w} px: choices cut`);
      await pg.selectOption('#mx-do', 'merge');
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with the tables and the result; the sideways line shown');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    assert.ok(html.includes('href="https://support.google.com/calendar/answer/37118"'), 'links Google\'s import help page');
    for (const must of ['import each .ics file individually', 'RFC 5545', 'VTIMEZONE', 'RECURRENCE-ID', 'SEQUENCE', 'DTSTAMP', 'METHOD', 'Not tested', 'subscription', 'icalendar'])
      assert.ok(own.includes(must), `merge-split-ics page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|any (phone|OS|system|computer|calendar)|every (phone|version|calendar app))\b/i;
    assert.ok(!banned.test(own), 'merge-split-ics page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('merge-split-ics: ' + out.join('; '));
}
module.exports = { mergeIcsChecks, samples };

if (require.main === module) { // alone: node tests/merge-split-ics-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await mergeIcsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MERGE-SPLIT-ICS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MERGE-SPLIT-ICS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
