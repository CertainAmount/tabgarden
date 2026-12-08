// VCS to ICS: the engine's Node test (tests/vcs-to-ics.mjs) and the browser checks of the page, on the test files of
// research/vcs-to-ics/make_samples.py (made into a temporary folder) and the public files of
// fixtures/public-samples/vcs (next to this site). Each saved file is judged by research/vcs-to-ics/check.py, a
// separate reader in Python, not by the site's code; the ZIP of several files is read with Python's zipfile.
// Called from e2e.cjs (sections vcs-to-ics and vcs-to-ics-node), or alone on a built site:
// node tests/vcs-to-ics-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/vcs-to-ics');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/vcs');
const ID = 'vcs-to-ics';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const REFUSE = {
  'v08-ical2.vcs': /v08-ical2\.vcs is already an iCalendar 2\.0 file \(VERSION:2\.0\), so this page does not convert it\. Try importing it as it is\./,
  'v09-contacts.vcs': /v09-contacts\.vcs holds contacts \(BEGIN:VCARD\), not a calendar\. VCF to Excel on this site reads contact files\./,
  'v10-empty.vcs': /v10-empty\.vcs is empty \(0 bytes\)\./,
};
const CHARSET = { 'v05-unmarked-euckr.vcs': 'euc-kr' };

const { samples } = require('./vcs-to-ics-samples.cjs');
const zipRead = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c',
  'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
  'print(json.dumps({"bad":z.testzip(),"names":z.namelist(),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()}}))'],
  { input: buf, maxBuffer: 1 << 26, timeout: 60000, killSignal: 'SIGKILL' }).toString());
const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');

function vcsNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'vcs-to-ics.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 1500000 });
  assert.equal(r.status, 0, 'tests/vcs-to-ics.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').pop());
}

async function vcsChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  const DEV = samples();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-vcs-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const D = (f) => path.join(DEV, f);
  const judge = (vcs, ics, charset = 'windows-1252') => { const p = spawnSync('python3', ['-I', path.join(RES, 'check.py'), vcs, ics, '--charset', charset], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' }); return JSON.parse(p.stdout || '{"checked":{},"wrong":["check.py: ' + String(p.stderr).slice(-300).replace(/["\n]/g, ' ') + '"]}'); };
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 60000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#options > .cx-err') || !!document.querySelector('#vx-list #vx-summary') || !!document.querySelector('#vx-list .cx-err'), 'the list');
  const fresh = async (pg) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); };
  const choose = async (pg, files) => { await fresh(pg); await pg.setInputFiles('#file', files); await ready(pg); };
  const settle = (pg, before) => until(pg, (b) => { const s = document.getElementById('vx-summary'); const t = document.getElementById('vx-list'); return !!s && t.textContent !== b; }, 'the new list', 60000, before);
  const listText = (pg) => pg.$eval('#vx-list', (e) => e.textContent);
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const save = async (pg, href, name) => { const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); return p; };

  try {
    { // every made-up file and public file alone: the saved file judged by check.py; refusals in words; 0 requests
      const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      let saved = 0, refused = 0, checks = 0;
      const files = [...fs.readdirSync(DEV).filter((f) => f.endsWith('.vcs')).sort().map((f) => D(f)), ...['pdi-vcal1.vcs', 'pdi-CharsetUTF8.vcs'].map((f) => path.join(PUB, f))];
      for (const file of files) {
        const f = path.basename(file);
        await fresh(pg); reqs.length = 0;
        await pg.setInputFiles('#file', file); await ready(pg);
        if (REFUSE[f]) {
          assert.ok(REFUSE[f].test(await optsText(pg)), f + ': refused when chosen: ' + await optsText(pg));
          const [cls, st] = await start(pg);
          assert.ok(/\berr\b/.test(cls) && REFUSE[f].test(st), `${f}: ${st}`);
          assert.equal((await links(pg)).length, 0, f + ': nothing saved'); refused++; continue;
        }
        filled(await optsText(pg), f + ' list');
        if (CHARSET[f]) {
          await until(pg, () => !document.querySelector('label.vx-charset').hidden, 'the character set choice');
          const before = await listText(pg);
          await pg.selectOption('#vx-charset', CHARSET[f]); await settle(pg, before);
        }
        assert.ok(/read back before saving: .*, the same as written\./.test(await listText(pg)), f + ': read back the same: ' + await listText(pg));
        const [cls, st] = await start(pg);
        assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
        const l = await links(pg);
        assert.deepEqual(l.map((a) => a[0]), [f.replace(/\.vcs$/, '.ics')], f + ': one file');
        const j = judge(file, await save(pg, l[0][1], l[0][0]), CHARSET[f]);
        assert.deepEqual(j.wrong, [], `${f}: check.py`);
        checks += Object.values(j.checked).reduce((a, b) => a + b, 0); saved++;
        assert.ok(/Keep the \.vcs file until/.test(await pg.$eval('#output', (e) => e.textContent)), f + ': the line about keeping the .vcs');
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      }
      await ctx.close();
      out.push(`${saved} files converted alone (2 public), each judged by check.py (${checks} checks, 0 wrong); ${refused} refused in words; 0 requests`);
    }
    { // the notes and the table: left out first, places with their line and value; the rules and alarms as written
      const [ctx, pg] = await open();
      await choose(pg, [D('v01-basic.vcs'), D('v02-rules.vcs'), D('v14-broken.vcs')]);
      const t = await listText(pg);
      filled(t, 'the notes');
      for (const must of ['Alarms that run a program (PALARM)', 'Exception rules (EXRULE)', 'Repeat rules by minutes', 'Events without a start date (DTSTART), not saved: 1.', 'Ends or due dates before the start, left out: 1.',
        'Repeat rules with a # count and several dates in each week, month or year', 'W2 TU TH #4', 'Line 4, “주간 회의 – 3층 회의실”', 'Items whose start is not on a day their repeat rule gives: 1.', 'v14-broken.vcs: lines that are not fields (no colon), left out: 3'])
        assert.ok(t.includes(must), 'notes: missing ' + must + ' in ' + t.slice(0, 6000));
      const order = await pg.$$eval('#vx-notes > li', (l) => l.map((x) => x.className));
      assert.ok(order.indexOf('vx-changed') > order.lastIndexOf('vx-out') && order.indexOf('vx-info') > order.lastIndexOf('vx-changed'), 'left out, then changed, then for reference: ' + order.join());
      assert.equal(await pg.$$eval('#vx-list table', (l) => l.length), 3, 'a table per file');
      const row = await pg.$$eval('#vx-t1 tbody tr', (l) => l.map((r) => [...r.cells].map((c) => c.textContent)));
      assert.deepEqual(row[2], ['16', 'Event', 'Rule W2 TU TH #4', '1994-07-05 09:00', '—', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=19940821T235959', '0'], 'the row of W2 TU TH #4');
      // one file for the three, with a check that the combined file holds them all
      const before = await listText(pg);
      await pg.check('#vx-combine'); await settle(pg, before);
      assert.ok((await pg.$eval('#vx-summary', (e) => e.textContent)).includes('→ calendar-from-vcs.ics:'), 'one new file named');
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
      const l = await links(pg);
      assert.deepEqual(l.map((a) => a[0]), ['calendar-from-vcs.ics'], 'one file for three');
      const one = fs.readFileSync(await save(pg, l[0][1], 'combined.ics'), 'utf8');
      assert.equal((one.match(/^BEGIN:VEVENT\r$/gm) || []).length, 2 + 26 + 4, 'the events of the three files in one');
      // several files without combining: a file each and a ZIP of them
      const combined = await listText(pg); // (read before the change: the new list can come before a read after it)
      await pg.uncheck('#vx-combine'); await settle(pg, combined);
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2), s2);
      const l2 = await links(pg);
      const names = l2.map((a) => a[0]);
      assert.ok(['v01-basic.ics', 'v02-rules.ics', 'v14-broken.ics', 'calendars-from-vcs.zip'].every((x) => names.includes(x)), 'a file each and the ZIP: ' + names.join());
      const z = zipRead(await blobOf(pg, l2.find((a) => a[0].endsWith('.zip'))[1]));
      assert.equal(z.bad, null, 'ZIP CRCs');
      for (const [name, href] of l2.filter((a) => a[0].endsWith('.ics'))) assert.equal(z.sha[name], sha(await blobOf(pg, href)), name + ': the same in the ZIP');
      await ctx.close();
      out.push('three files: notes left out first with their places, the table rows as written; one file for three (32 events), or a file each with a ZIP (CRC, same bytes)');
    }
    { // the character set choice: shown for 8-bit text without CHARSET, the list and the file change with it
      const [ctx, pg] = await open();
      await choose(pg, [D('v05-unmarked-euckr.vcs')]);
      assert.ok(!(await pg.$eval('label.vx-charset', (e) => e.hidden)), 'the choice shown');
      assert.ok((await listText(pg)).includes('read as windows-1252: 2'), 'the default said: ' + await listText(pg));
      const before = await listText(pg);
      await pg.selectOption('#vx-charset', 'euc-kr'); await settle(pg, before);
      assert.ok((await pg.$eval('#vx-t0', (e) => e.textContent)).includes('팀 점심'), 'the title in Korean after the choice');
      await choose(pg, [D('v01-basic.vcs')]);
      assert.ok(await pg.$eval('label.vx-charset', (e) => e.hidden), 'no choice for a file that does not need it');
      await ctx.close(); out.push('the character set choice shown only when needed; the title right after choosing EUC-KR');
    }
    { // markup in a file name and in values stays text; other types are skipped in words; axe light and dark
      const [ctx, pg] = await open();
      const body = fs.readFileSync(D('v01-basic.vcs'), 'latin1').replace('SUMMARY:Lunch', 'SUMMARY:<img src=x onerror=alert(1)>Lunch');
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.vcs', mimeType: 'text/x-vcalendar', buffer: Buffer.from(body, 'latin1') }]);
      await ready(pg);
      assert.ok((await listText(pg)).includes('<img src=x onerror=alert(2)>.vcs') && (await listText(pg)).includes('<img src=x onerror=alert(1)>Lunch'), 'the name and the title as text');
      assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the name or a value');
      const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
      assert.equal((await links(pg))[0][0], '_img src=x onerror=alert(2)_.ics', 'the saved name without < >');
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
      assert.ok(/Skipped, not a calendar file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
      await choose(pg, [D('v01-basic.vcs'), D('v13-todos.vcs')]); await start(pg);
      const axeSrc = fs.readFileSync(axeJs, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${ID} with the notes, tables and a result: ${v.join(' | ')}`);
      }
      // a refused file, then a good one added on the same page: the good one converted, the refused one said
      await fresh(pg);
      await pg.setInputFiles('#file', D('v09-contacts.vcs')); await ready(pg);
      await pg.setInputFiles('#file', D('v15-lf.vcs')); await until(pg, () => !!document.getElementById('vx-summary'), 'the next file');
      assert.ok((await listText(pg)).includes('Left out: v09-contacts.vcs holds contacts'), 'the refused file in the list');
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2) && /Left out: v09-contacts\.vcs/.test(s2), 'the next file converted: ' + s2);
      assert.deepEqual((await links(pg)).map((a) => a[0]), ['v15-lf.ics'], 'the next file saved');
      await ctx.close(); out.push('markup in the name and values as text, a safe saved name; other types skipped; a refused file then a good one; axe 0 light/dark');
    }
    { // one file over the line limit beside a good one: the good one converted and saved, the other said with the limit
      const [ctx, pg] = await open();
      const big = ['BEGIN:VCALENDAR', 'VERSION:1.0', 'BEGIN:VEVENT', 'DTSTART:20240101T090000', 'SUMMARY:Many alarms'];
      for (let i = 0; i < 143000; i++) big.push('DALARM:20240101T080000;PT5M;2;Wake'); // 7 lines each: 1,001,005 lines with the event's
      big.push('END:VEVENT', 'END:VCALENDAR', '');
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'many-alarms.vcs', mimeType: 'text/x-vcalendar', buffer: Buffer.from(big.join('\r\n')) }, { name: 'v15-lf.vcs', mimeType: 'text/x-vcalendar', buffer: fs.readFileSync(D('v15-lf.vcs')) }]); // (Playwright takes paths or buffers, not both)
      await ready(pg);
      const t = await listText(pg);
      assert.ok(t.includes('Left out: many-alarms.vcs was left out: with it, the new files would hold more than 1,000,000 lines'), 'the file over the line limit said: ' + t.slice(0, 1500));
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls) && /many-alarms\.vcs was left out/.test(st), 'the other file converted: ' + st);
      const l = await links(pg);
      assert.deepEqual(l.map((a) => a[0]), ['v15-lf.ics'], 'the good file saved');
      assert.deepEqual(judge(D('v15-lf.vcs'), await save(pg, l[0][1], 'v15-after-fail.ics')).wrong, [], 'the good file judged by check.py');
      await ctx.close();
      // a new file that does not read back as written: not offered. The page's reader of the new file is made to find
      // one wrong rule (a stand-in of src/vcs-read.js served to the worker; no file of ours makes the two differ)
      const ctx2 = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx2);
      await ctx2.route(/\/vcs-read[^/]*\.js$/, async (r) => { const res = await r.fetch(); const body = (await res.text()).replace('rules: 0, badRules: 0,', 'rules: 0, badRules: 1,'); r.fulfill({ response: res, body }); });
      const pg2 = await ctx2.newPage();
      pg2.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      await pg2.goto(URL_, { waitUntil: 'networkidle' });
      await pg2.setInputFiles('#file', D('v01-basic.vcs')); await ready(pg2);
      assert.ok(/v01-basic\.ics, read back before saving, does not match what was written .* with 1 lines it finds wrong\. It is not offered for saving\./.test(await listText(pg2)), 'the difference said before Start: ' + (await listText(pg2)).slice(0, 1500));
      const [c2, s2] = await start(pg2);
      assert.ok(/\berr\b/.test(c2) && /It is not offered for saving/.test(s2), 'Start says why: ' + s2);
      assert.deepEqual(await links(pg2), [], 'no download for a file that does not read back as written');
      await ctx2.close();
      out.push('a file over 1,000,000 lines beside a good one: the good one saved and judged, the other said with the limit; a new file that does not read back as written: said, not offered');
    }
    { // keyboard only: picker, the choices, Start, then the download
      const [ctx, pg] = await open();
      // file pickers queued, or the next one awaited (tests/wait.test.cjs: no poll loop)
      const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
      const next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      await pg.keyboard.press('Enter');
      await (await next()).setFiles([D('v01-basic.vcs'), D('v05-unmarked-euckr.vcs')]);
      await ready(pg);
      const seen = []; tabs = 0;
      while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
      assert.ok(tabs < 60 && ['vx-combine', 'vx-charset'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close(); out.push('keyboard only: choose, combine, character set, Start, download');
    }
    { // 360 and 320 px: no sideways page scroll with the tables and after the run; the tables say they scroll sideways
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        await choose(pg, [D('v02-rules.vcs'), D('v05-unmarked-euckr.vcs')]);
        const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(await m(), 0, `${w} px with the tables`);
        assert.ok(await pg.$$eval('#vx-list .vx-wide', (l) => l.some((e) => !e.hidden)), `${w} px: a wide table says it scrolls sideways`);
        const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const st = getComputedStyle(s); c.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; const room = s.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) - 20; for (const o of s.options) if (c.measureText(o.textContent).width > room) out.push(`${s.id}: ${o.textContent}`); if (s.getBoundingClientRect().right > document.documentElement.clientWidth) out.push(s.id + ' off the screen'); } return out; });
        assert.deepEqual(cut, [], `${w} px: choices cut`);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
        assert.equal(await m(), 0, `${w} px after the run`);
        await ctx.close();
      }
      out.push('360 and 320 px: no sideways scroll with the tables and the result; the sideways line shown; choices not cut');
    }
    { // page text: what it does and its limits; no claims the tests do not back
      const html = await (await fetch(URL_)).text();
      const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
      assert.ok(own.length > 3000, 'page text found');
      for (const must of ['vCalendar 1.0', 'RFC 5545', 'VERSION:2.0', 'W2 TU TH #4', 'PALARM', 'EXRULE', 'floating', 'Not tested', '531 checks', '26 of 26', 'python-dateutil', 'is undefined', 'MD1 31 #3'])
        assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|nothing|best|guarantee[ds]?|safe|all|every|any)\b/i;
      assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
      out.push('page: required facts present, no banned words');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { vcsChecks, vcsNodeChecks, samples };

if (require.main === module) { // alone: node tests/vcs-to-ics-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await vcsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('VCS-TO-ICS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('VCS-TO-ICS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
