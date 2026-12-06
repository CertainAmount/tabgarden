// Browser checks for SMS Backup XML to Excel, on the made-up backups of research/sms-backup-xml-to-excel/make_samples.py
// (made into a temporary folder). Each saved copy is judged by research/sms-backup-xml-to-excel/check.py (expat,
// zipfile, csv; nothing shared with the page). Called from e2e.cjs (sections sms-backup-xml-to-excel and
// sms-backup-xml-to-excel-node), or alone on a built site: node tests/sms-backup-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/sms-backup-xml-to-excel');
const ID = 'sms-backup-xml-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./sms-backup-samples.cjs');

function smsBackupNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'sms-backup.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/sms-backup.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function smsBackupChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sb-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), H = (f) => path.join(DEV, 'heavy', f);
  const check = (srcs, copy, o = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--tz', o.tz || 'utc', '--out', o.out || 'xlsx', ...(o.from ? ['--from', o.from] : []), ...(o.to ? ['--to', o.to] : []), ...(o.text ? ['--text', o.text] : []), DEV, ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: 'Asia/Seoul', ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval'; rounds of 50 ms, not a clock)
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs (was 2400 rounds of 50 ms)
  const listText = (pg) => pg.$eval('#sb-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#sb-list #sb-chosen'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg, sel = '#sb-msgs') => pg.evaluate((s) => { const t = document.querySelector(s + ' table'); return t ? { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)) } : null; }, sel);
  const chosen = (pg) => pg.$eval('#sb-chosen', (e) => e.textContent);
  const names = Object.keys(EXP).sort(), good = names.filter((f) => !EXP[f].refuse);
  const callsIn = (fs_) => fs_.filter((f) => !EXP[f].refuse).reduce((n, f) => n + EXP[f].records.filter((r) => r.k === 'call').length, 0), calls = callsIn(names);

  { // every made-up file at once, defaults (.xlsx, this device's time zone: Asia/Seoul here); 0 requests while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', names.map(D)); await ready(pg);
    const pv = await preview(pg), pc = await preview(pg, '#sb-calls');
    const t = await listText(pg);
    // no sentence with an empty fill: a date range with both ends, no {name} left, no word missing before a full stop
    assert.ok(/, dated \d{4}-\d\d-\d\d \d\d:\d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\./.test(t) && !/dated +to|to \.|\{\w+\}| ,| \.(\s|$)/.test(t), 'every fill of the sentences has a value: ' + t.slice(0, 1500));
    for (const f of names.filter((x) => EXP[x].refuse)) assert.ok(t.includes(`Not read: ${f}`), f + ': said as not read: ' + t.slice(0, 900));
    for (const must of ['r04-other-root.xml is XML, but not an SMS Backup & Restore backup (it starts with <rss>', 'z02-protected.xml.zip is protected with a password', 'r06-utf16.xml is saved as UTF-16', 'r02-cut.xml: the file ends part way', 'r05-broken.xml: the file stops being XML part way',
      's02-mms.xml: attachments: 2', 'count as two conversations: they are not merged', `${names.length} files: ${good.length} read`])
      assert.ok(t.includes(must), 'notes: missing ' + must + ' in ' + t.slice(0, 2500));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['sms-backup.xlsx'], 'one copy, its name');
    const c = check(names, await saved(pg, 'all.xlsx'), { tz: 'Asia/Seoul' });
    assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0, JSON.stringify(c).slice(0, 2000));
    assert.deepEqual(c.sheets, ['Messages', 'Calls', 'Conversations', 'Summary'], 'sheets');
    assert.ok(pv && pv.rows === 50 && pc && pc.rows === Math.min(50, calls), `preview: 50 messages and the ${calls} calls (${pv && pv.rows}, ${pc && pc.rows})`);
    assert.ok((await chosen(pg)).includes(`the copy holds ${c.rows_expected - calls} messages and ${calls} calls`), 'the count before saving = the copy: ' + await chosen(pg));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    for (const must of ['Times are shown in the time zone of this device (Asia/Seoul)', 'share it with care', 'they are not merged', 'Attachments (pictures, videos, audio) are not in this copy']) assert.ok(said.includes(must), 'after saving: ' + must + ' in ' + said.slice(0, 1200));
    await ctx.close();
    out.push(`${names.length} made-up files at once (${names.length - good.length} not read, each said; a cut file and a broken one read up to the break): one .xlsx of ${c.rows_copy} rows and ${c.conversations} conversations in Asia/Seoul time, the same as check.py in every cell, 0 links, 0 formulas; no request but the page's own files`);
  }
  { // other choices: UTC, CSVs, a date range, a name filter; the count before saving and the preview follow them
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['s01-sms.xml'], { out: 'messages', tz: 'utc' }, 's01-sms-messages.csv'],
      [['s03-calls.xml', 's02-mms.xml'], { out: 'calls', tz: 'utc' }, 'sms-backup-calls.csv'],
      [['s01-sms.xml', 's02-mms.xml', 's03-calls.xml'], { tz: 'utc', text: 'ada' }, 'sms-backup.xlsx'],
      [['s06-split-1.xml', 's07-split-2.xml', 's05-odd.xml'], { tz: 'Asia/Seoul', from: '2025-12-01', to: '2025-12-01' }, 'sms-backup.xlsx'],
      [['z01-sms.xml.zip'], { tz: 'utc', text: '555 000 0004' }, 'z01-sms.xlsx'],
    ];
    for (const [fs_, o, name] of cases) {
      await choose(pg, fs_.map(D));
      if (o.out) await pg.selectOption('#sb-out', o.out);
      await pg.selectOption('#sb-tz', o.tz === 'utc' ? 'utc' : 'device');
      if (o.from) await pg.fill('#sb-from', o.from);
      if (o.to) await pg.fill('#sb-to', o.to);
      if (o.text) await pg.fill('#sb-text', o.text);
      await pg.waitForTimeout(100);
      const line = await chosen(pg);
      const pv = await preview(pg, o.out === 'calls' ? '#sb-calls' : '#sb-msgs');
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_, await saved(pg, `k${k++}${path.extname(name)}`), o);
      assert.ok(c.same, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      const m = /holds ([\d,]+) messages and ([\d,]+) calls/.exec(line);
      assert.equal(Number(m[1].replace(/,/g, '')) + Number(m[2].replace(/,/g, '')), c.rows_expected, `${fs_} ${JSON.stringify(o)}: the count before saving (${line}) = the copy`);
      if (pv) assert.ok(pv.rows <= c.rows_expected && pv.rows === Math.min(50, c.rows_expected) || o.from || o.text, `${fs_}: preview rows ${pv.rows}`);
      if (name.endsWith('.csv')) assert.equal(c.bom, true, 'BOM');
    }
    { // summer time ends on 2026-11-01 in America/New_York: To = that day counts to its end (25 hours); said under the choices
      const [c2, p2] = await open({ timezoneId: 'America/New_York' });
      await choose(p2, D('s08-dst.xml'));
      await p2.fill('#sb-from', '2026-11-01'); await p2.fill('#sb-to', '2026-11-01'); await p2.waitForTimeout(100);
      assert.ok((await chosen(p2)).includes('the copy holds 2 messages and 0 calls'), 'the long day: ' + await chosen(p2));
      assert.ok((await p2.$eval('#sb-to-said', (e) => e.textContent)).includes('The To date counts to the end of that day'), 'To: whole day, said');
      const [cl2, st2] = await start(p2); assert.ok(/\bok\b/.test(cl2), st2);
      const c = check(['s08-dst.xml'], await saved(p2, `k${k++}.xlsx`), { tz: 'America/New_York', from: '2026-11-01', to: '2026-11-01' });
      assert.ok(c.same && c.rows_expected === 2, 'America/New_York, 2026-11-01: ' + JSON.stringify(c).slice(0, 1200));
      await c2.close();
    }
    await ctx.close(); out.push(`${k} copies with other choices (CSV of messages, CSV of calls, a name filter, a date range in Asia/Seoul, a number filter with spaces on an .xml.zip, the 25-hour day of 2026-11-01 in America/New_York): the same as check.py, the count before saving = the copy, To said to count the whole day`);
  }
  { // what is said; values as text; hostile name; other types; a refused file, then a good one; no rows left; axe
    const [ctx, pg] = await open();
    await choose(pg, D('s05-odd.xml'));
    const first = await pg.$eval('#sb-first', (e) => e.textContent);
    for (const must of ['values longer than the 32,767 characters of an Excel cell, cut there: 1', 'records whose date is not a number of milliseconds, with an empty Date cell: 2', 'elements other than sms, mms and call (or in a file of the other kind), left out: 1', 'halves of an emoji or other character pair written alone', 'character references to no character'])
      assert.ok(first.includes(must), 's05 first notes: missing ' + must + ' in ' + first);
    assert.ok((await listText(pg)).includes('an & that does not start a reference XML knows'), 's05: the & note');
    assert.ok((await chosen(pg)).includes('Date and Sent time cells left empty because their date is before 1900-03-01 or after the year 9999, which an Excel date cell cannot show: 3.'), 's05: dates a cell cannot show (2 Date, 1 Sent time), said before saving: ' + await chosen(pg));
    assert.ok(/, dated \d{4}-\d\d-\d\d \d\d:\d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.$/.test(await pg.$eval('#sb-summary', (e) => e.textContent)), 's05: the dates of the counted line are real ones: ' + await pg.$eval('#sb-summary', (e) => e.textContent));
    { const [, st5] = await start(pg); const said5 = st5 + ' ' + await pg.$eval('#output', (e) => e.textContent); assert.ok(said5.includes('Date and Sent time cells left empty in this copy because their date is before 1900-03-01 or after the year 9999, which an Excel date cell cannot show: 3.'), 's05: said after saving (the same count as before): ' + said5.slice(0, 900)); }
    await choose(pg, H('h-attach.xml'));
    assert.ok((await pg.$eval('#sb-first', (e) => e.textContent)).includes('h-attach.xml: attachments: 12 (48 MiB of attachment data in the file); their names and types are in the copy, the pictures and videos are not.'), 'the attachments of 12 MMS (48 MiB of data): said first');
    await choose(pg, D('s01-sms.xml'));
    const pv = await preview(pg), cells = pv.cells.flat();
    assert.ok(cells.includes('<script>alert(1)</script> & "q"') && cells.includes('=SUM(A1:A3)') && cells.includes('00123') && cells.includes('안녕하세요, 내일 봬요 😀') && cells.includes('네 좋아요 👍🏽'), 'markup, formulas, zeros, Korean and emoji (as written and as references) as text');
    assert.ok(cells.includes('Bo <b>Tester</b>') && !cells.includes('(Unknown)') && cells.includes('Draft') && cells.includes('7'), 'names as text, (Unknown) left empty, the six types named, 7 as written');
    assert.equal(await pg.$$eval('#options script, #options b, #options img', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#sb-out', 'messages'); await pg.waitForTimeout(50);
    const [, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/[0-9]+ cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said.slice(0, 600));
    await pg.fill('#sb-text', 'nobody-here'); await pg.waitForTimeout(50);
    const [cls2, st2] = await start(pg);
    assert.ok(/\berr\b/.test(cls2) && st2.includes('No message or call is left with these choices'), 'nothing left: said ' + st2);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.xml', mimeType: 'application/xml', buffer: fs.readFileSync(D('s04-numbers.xml')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not an \.xml or \.zip file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, D('r03-not-xml.xml'));
    assert.ok(/r03-not-xml\.xml could not be read as XML/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'not XML alone: said');
    await pg.setInputFiles('#file', D('s04-numbers.xml')); await ready(pg); // (the picker adds it to the refused one)
    assert.ok(await pg.$('#sb-msgs') && (await listText(pg)).includes('Not read: r03-not-xml.xml could not be read as XML'), 'after a refused file the next one opens in the same tab');
    const four = await preview(pg);
    assert.deepEqual(four.cells.map((r) => r[2]), ['Flo Example', 'Flo Example', 'Flo Example'], 'the Conversation column (one name for both conversations)');
    await choose(pg, [D('s01-sms.xml'), D('s02-mms.xml')]); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes: 12 attachments of 48 MiB said first; cut cells, odd dates, other elements, halves and references first, the & note after; markup, formulas, zeros, Korean and emoji as text; (Unknown) left empty; formula count after CSV; nothing left: said; hostile name; other types skipped; not XML then a good file in the same tab; axe 0 light/dark');
  }
  { // over one copy: 1,000,001 messages in two files; said with the limit and the way out (a date range)
    const [ctx, pg] = await open();
    await choose(pg, [H('h-rows-1.xml'), H('h-rows-2.xml')]);
    assert.ok((await chosen(pg)).includes('the copy holds 1,000,001 messages and 0 calls'), await chosen(pg));
    const [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('1,000,001 rows in one copy, more than this page writes at once (1,000,000). Choose a date range (From and To)'), 'over the rows of one copy: ' + st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no copy');
    await ctx.close(); out.push('1,000,001 messages: refused before writing, with the limit (1,000,000) and the way out (a date range)');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('s01-sms.xml'), D('s03-calls.xml')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['sb-out', 'sb-tz', 'sb-from', 'sb-to', 'sb-text'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the five choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('s01-sms.xml'), D('s03-calls.xml')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      const wide = await pg.$$eval('#sb-list .cx-table', (l) => l.some((e) => e.scrollWidth > e.clientWidth + 1));
      assert.equal(await pg.$eval('#sb-scroll', (e) => !e.hidden), wide, `${w} px: the sideways-scroll line is shown exactly when a table is wider than its box`);
      if (w < 1000) assert.ok(wide, `${w} px: the tables are wider than the screen`);
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join('; ')}`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the tables scroll in their boxes and say so when wider; selects shown whole');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads the XML backups of the SMS Backup &amp; Restore app for Android (sms and calls files), not iPhone messages or other apps. Attachments are named, not copied.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'not affiliated with SyncTech', 'Not tested', 'not with a backup made by the app', 'UTC', '1,000,000', '200,000', 'Stop', 'not merged', 'share', 'closing the tab', 'read in this tab and not sent'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|zero requests?|no requests?)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (not tested on a backup made by the app, UTC, limits, not merged, privacy sentences), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { smsBackupChecks, smsBackupNodeChecks, samples };

if (require.main === module) { // alone: node tests/sms-backup-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await smsBackupChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('SMS BACKUP E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('SMS BACKUP E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
