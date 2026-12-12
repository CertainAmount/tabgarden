// Browser checks for ICS to CSV & Excel, on the test files of research/ics-to-csv/make_samples.py (made into a
// temporary folder). Each saved copy is judged by research/ics-to-csv/check.py (a separate iCalendar reader in Python
// with dateutil for repeats and zoneinfo for zone names), not by the site's code. The browser runs in the
// America/New_York time zone, so "this device" is a zone with clock changes.
// Called from e2e.cjs (icsChecks), or alone on a built site: node tests/ics-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/ics-to-csv');
const TZ = 'America/New_York';
const REFUSE = { empty: /is empty \(0 bytes\)/, notIcs: /does not contain BEGIN:VCALENDAR/, vcal: /older vCalendar 1\.0 format/, zipEmpty: /is a ZIP file with no \.ics file in it/ };

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ics-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}

async function icsChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ics-out-'));
  const URL_ = `${base}/en/ics-to-csv/`;
  const out = [];
  const check = (src, copy, args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, ...args], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: TZ, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`ics-to-csv: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`ics-to-csv: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('ics-to-csv: ', 30000); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#ic-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#ic-list .cx-table') || !!document.querySelector('#ic-list .cx-err'), 'the preview');
  // a fresh page each time: the file list of this page adds to what was chosen before (several calendars at once)
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const period = (pg) => pg.evaluate(() => [document.getElementById('ic-from').value, document.getElementById('ic-to').value]);
  // after a change the preview is drawn again in the same task; one frame is enough
  const changed = (pg) => pg.waitForTimeout(30);

  { // every test file with the defaults (.xlsx, one row per occurrence, this device's zone); 0 requests from choosing to saving
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, rows = 0, rep = [0, 0], dates = 0;
    for (const [f, x] of Object.entries(EXP)) {
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', path.join(DEV, f)); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen');
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      assert.equal(await pg.$eval('#ic-tz', (s) => s.options[s.selectedIndex].textContent), `${TZ} (this device)`, f + ': this device first');
      assert.ok((await listText(pg)).includes(`${x.events === 1 ? '1 event' : x.events + ' events'} (`), f + ': events in the summary ' + await listText(pg));
      const [from, to] = await period(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.(ics|zip)$/, '.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = check(path.join(DEV, f), await saved(pg, name), ['--tz', TZ, '--from', from, '--to', to]);
      assert.ok(c.same && c.cell_kinds.other === 0, `${f}: ${JSON.stringify(c)}`);
      if (c.cell_kinds.date) assert.deepEqual(c.date_columns_width, [11], f + ': date columns wide enough');
      rows += c.rows_copy; rep = [rep[0] + c.repeat_rows_expected, rep[1] + c.repeat_rows_matched]; dates += c.cell_kinds.date;
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      copies++;
    }
    assert.equal(rep[0], rep[1], 'rows of repeating events');
    await ctx.close();
    out.push(`${copies} files as .xlsx with the defaults: ${rows} rows, the same as check.py (repeats ${rep[1]}/${rep[0]}), ${dates} date cells as Excel dates; ${refused} refused in words; 0 requests`);
  }
  { // other choices: CSV, Google's layout, one row per event, as written, another zone, dates as text, a shorter period
    const [ctx, pg] = await open(); let n = 0;
    const cases = [
      ['g02-repeating.ics', { out: 'csv', tz: 'Europe/Berlin' }, '.csv', []],
      ['g02-repeating.ics', { out: 'google' }, '-google.csv', ['--layout', 'google']],
      ['g02-repeating.ics', { rows: 'events', tz: 'asis' }, '.xlsx', ['--mode', 'events']],
      ['g03-clock-changes.ics', { tz: 'UTC', text: true }, '.xlsx', []],
      ['g04-zone-names.ics', { tz: 'Asia/Tokyo', out: 'csv' }, '.csv', []],
      ['g02-repeating.ics', { from: '2026-03-01', to: '2026-04-30', out: 'csv' }, '.csv', []],
      ['g01-kinds.ics', { other: true }, '.xlsx', ['--other']],
    ];
    for (const [f, o, suffix, extra] of cases) {
      await pg.goto(URL_, { waitUntil: 'networkidle' }); await choose(pg, path.join(DEV, f));
      if (o.rows) await pg.check(`input[name="ic-rows"][value="${o.rows}"]`); // (round buttons since 2026-12-13)
      if (o.tz) await pg.selectOption('#ic-tz', o.tz);
      if (o.out) await pg.check(`input[name="ic-out"][value="${o.out}"]`);
      if (o.from) { await pg.fill('#ic-from', o.from); await pg.fill('#ic-to', o.to); }
      if (o.text) await pg.check('#ic-text');
      if (o.other) await pg.check('#ic-other');
      await changed(pg);
      const [from, to] = await period(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
      const c = check(path.join(DEV, f), await saved(pg, f.replace(/\.ics$/, suffix)), ['--tz', o.tz || TZ, '--from', from, '--to', to, ...extra]);
      assert.ok(c.same, `${f} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      if (o.text) assert.ok(c.cell_kinds.date === 0 && c.cell_kinds.time === 0, 'dates as text');
      if (suffix.endsWith('.csv')) assert.equal(c.bom, true, 'BOM');
      if (o.rows === 'events') assert.ok(await pg.$eval('#ic-from', (e) => e.disabled), 'period off for one row per event');
      if (o.out === 'google') assert.deepEqual(c.header, ['Subject', 'Start Date', 'Start Time', 'End Date', 'End Time', 'All Day Event', 'Description', 'Location', 'Private'], 'Google headers');
      n++;
    }
    await ctx.close(); out.push(`${n} copies with other choices (CSV, Google layout, one row per event, as written, UTC and Tokyo and Berlin, dates as text, a shorter period, Other): same as check.py`);
  }
  { // what is left out or changed, said in words; a ZIP of three calendars; two files at once
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 'g06-messy.ics'));
    let t = await listText(pg);
    for (const must of ['Not events, so not rows: VTODO 1, VJOURNAL 1, VFREEBUSY 1, VALARM 2.', 'use a rule this page does not expand (FREQ=HOURLY, BYWEEKNO, BYHOUR, RANGE=THISANDFUTURE)', '1 repeating events have a rule that could not be read', 'Lines that are not fields (they have no colon), left out: 1 (line 42).', 'Lines outside any calendar, left out: 1 (line 1).', 'END lines with nothing to end, left out: 1 (line 103).', 'Parts without an END line', 'Dates that could not be read, left out: 1 (line 49).', 'Durations that could not be read, left out: 1 (line 56).', 'Characters that are not valid UTF-8, shown as', 'Events without a readable start, listed with empty dates: 1.', 'tick Add an Other column to keep them'])
      assert.ok(t.includes(must), 'g06 notes: missing ' + must + ' in ' + t);
    await choose(pg, path.join(DEV, 'g04-zone-names.ics'));
    assert.ok((await listText(pg)).includes('2 events use the time zone "Mars Standard Time", which the file does not define and this browser does not know.'), 'unknown zone said');
    await choose(pg, path.join(DEV, 'g05-old-rules.ics'));
    assert.ok(/Rows whose time differs between the file's own time zone rules and this browser's rules for the same name: 3\./.test(await listText(pg)), 'old rules counted');
    await choose(pg, path.join(DEV, 'g03-clock-changes.ics'));
    t = await listText(pg);
    assert.ok(/clocks went forward: 2\./.test(t) && /clocks went back: 2\./.test(t), 'gap and twice said: ' + t);
    // the period: endless rules said; a period the wrong way round refused in words
    await choose(pg, path.join(DEV, 'g02-repeating.ics'));
    assert.ok(/repeating events have no end; occurrences after \d{4}-\d{2}-\d{2} are not listed\./.test(await listText(pg)) && /Cancelled occurrences, listed with Status CANCELLED: 1\./.test(await listText(pg)), 'endless and cancelled said');
    await pg.fill('#ic-from', '2026-05-01'); await pg.fill('#ic-to', '2026-04-01'); await changed(pg);
    assert.ok(/Enter both dates of the period/.test(await listText(pg)), 'period the wrong way round');
    let [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && /Enter both dates of the period/.test(st), 'Start refuses a wrong period: ' + st);
    // a ZIP: every row has its calendar's name
    await choose(pg, path.join(DEV, 'g07-three-calendars.zip'));
    await pg.check('#ic-out-csv'); await changed(pg);
    const [f7, t7] = await period(pg);
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const cz = check(path.join(DEV, 'g07-three-calendars.zip'), await saved(pg, 'z.csv'), ['--tz', TZ, '--from', f7, '--to', t7]);
    assert.ok(cz.same && cz.rows_copy === 7, 'zip: ' + JSON.stringify(cz));
    const cal = fs.readFileSync(path.join(tmp, 'z.csv'), 'utf8').split('\r\n').slice(1, -1).map((l) => l.split(',').at(-2));
    assert.deepEqual([...new Set(cal)].sort(), ['Family_c3d4', 'Holidays', 'Work'], 'Calendar column from X-WR-CALNAME or the file name in the ZIP');
    // two files: one table, named calendars.csv
    await choose(pg, [path.join(DEV, 'g01-kinds.ics'), path.join(DEV, 'g08-formulas.ics')]);
    assert.ok((await listText(pg)).startsWith('2 files: 2 calendars, 14 events'), 'two files in one table: ' + (await listText(pg)).slice(0, 80));
    await pg.check('#ic-out-csv'); await changed(pg);
    [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')))).join() === 'calendars.csv', 'calendars.csv ' + st);
    assert.ok(st.includes('cells start with =, +, - or @'), 'formula note: ' + st);
    // markup in values and in the file name stays text
    assert.ok((await pg.$$eval('.cx-table tbody td', (l) => l.map((e) => e.textContent))).includes('<img src=x onerror=alert(1)>'), 'markup shown as text');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.ics', mimeType: 'text/calendar', buffer: fs.readFileSync(path.join(DEV, 'g08-formulas.ics')) }]);
    await until(pg, () => ((document.getElementById('ic-list') || {}).textContent || '').startsWith('<img'), 'hostile name preview');
    assert.equal(await pg.$$eval('#options img, #output img', (l) => l.length), 0, 'no element from the name or values');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a calendar file or ZIP by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // axe with the preview table and a result on screen, light and dark
    await choose(pg, path.join(DEV, 'g02-repeating.ics')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ics-to-csv with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes for a messy file (not events, rules not expanded, lines, dates, bytes); unknown zone, old rules, clock changes, endless and cancelled said; wrong period refused; ZIP of 3 calendars named per row; two files in one table; markup as text; other types skipped; axe 0 light/dark');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'g01-kinds.ics')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['ic-rows-occurrences', 'ic-from', 'ic-to', 'ic-tz', 'ic-out-xlsx', 'ic-text', 'ic-other'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, rows, period, time zone, kind of copy, boxes, Start, download');
  }
  { // 360 and 320 px: no sideways page scroll with a wide preview and after the run
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await choose(pg, path.join(DEV, 'g01-kinds.ics'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with the preview and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Repeating events are listed only between the two dates you set, and a time zone this page cannot read stays as written. Look over the preview before you save.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const href of ['https://support.google.com/calendar/answer/37111', 'https://support.google.com/calendar/answer/37118']) assert.ok(html.includes(`href="${href}"`), 'links Google\'s help page ' + href);
    for (const must of ['Free, no sign-up', 'RFC 5545', 'VTIMEZONE', 'DTEND', 'RRULE', 'EXDATE', 'RECURRENCE-ID', 'The exported file is an .ics file', 'A .zip file downloads to your computer.', '32,767', 'nothing was requested over the network', 'python-dateutil'])
      assert.ok(own.includes(must), `ics-to-csv page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|any (phone|OS|system|computer|calendar)|every (phone|version|calendar app))\b/i;
    assert.ok(!banned.test(own), 'ics-to-csv page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('ics-to-csv: ' + out.join('; '));
}
module.exports = { icsChecks, samples };

if (require.main === module) { // alone: node tests/ics-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await icsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('ICS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('ICS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
