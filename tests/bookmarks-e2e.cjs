// Browser checks for Bookmarks to CSV & Excel, on the test files of research/bookmarks-to-csv/make_samples.py (made
// into a temporary folder) and the samples of the bookmarks engine (bets/webtools/engines/bookmarks/samples: two
// Firefox 155 exports and a file in the shape of a Chrome export). Each saved copy is judged by
// research/bookmarks-to-csv/check.py (a separate reader on Python's html.parser), not by the site's code. The browser
// runs in the America/New_York time zone, so "this device" is a zone with clock changes.
// Called from e2e.cjs (bookmarksChecks), or alone on a built site: node tests/bookmarks-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/bookmarks-to-csv');
const ENGINE_SAMPLES = path.join(ROOT, '../engines/bookmarks/samples');
const TZ = 'America/New_York';
const REFUSE = { empty: /is empty \(0 bytes\)/, 'json-chromium': /is the bookmark file a Chromium-based browser keeps in its profile folder/, json: /is a JSON file, not a bookmarks \.html export/, 'lz4-broken': /looks like a compressed Firefox file \(\.jsonlz4\), but its data could not be unpacked/, sqlite: /is a database file/, plist: /is a binary property list/, 'not-bookmarks': /is not a bookmarks export/ };

function samples(big) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bm-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(big ? ['--big', String(big)] : [])], { stdio: 'ignore' });
  return dir;
}

async function bookmarksChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(50000), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bm-out-'));
  const URL_ = `${base}/en/bookmarks-to-csv/`;
  const out = [];
  const check = (srcs, copy, { tz = TZ, levels = true, icon = false, encs = [] } = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--tz', tz, '--levels', levels ? '1' : '0', ...(icon ? ['--icon'] : []), ...encs.flatMap((e) => ['--enc', e]), ...srcs], { encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: TZ, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`bookmarks-to-csv: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`bookmarks-to-csv: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push('bookmarks-to-csv: a dialog opened: ' + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('bookmarks-to-csv: ', 60000); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#bm-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#bm-list .cx-table') || !!document.querySelector('#bm-list .cx-err'), 'the preview');
  // a fresh page each time: the file list of this page adds to what was chosen before (several files at once)
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#bm-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, links: document.querySelectorAll('#options a, #output .sl-result a').length }; });
  const changed = (pg) => pg.waitForTimeout(30);
  const engineSamples = fs.readdirSync(ENGINE_SAMPLES).filter((f) => f.endsWith('.html')).sort().map((f) => path.join(ENGINE_SAMPLES, f));

  { // every test file with the defaults (.xlsx, this device's zone, folder levels); preview = the first rows of the copy; 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, rows = 0, dates = 0;
    const list = [...Object.entries(EXP).filter(([f]) => !f.startsWith('big-')).map(([f, x]) => [path.join(DEV, f), x]), ...engineSamples.map((f) => [f, { encoding: 'utf-8' }])];
    for (const [src, x] of list) {
      const f = path.basename(src);
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', src); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen: ' + await pg.$eval('#options', (e) => e.textContent));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      assert.equal(await pg.$eval('#bm-zone', (s) => s.options[s.selectedIndex].textContent), `${TZ} (this device)`, f + ': this device first');
      const pv = await preview(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.html?$/, '.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = check([src], await saved(pg, name), { encs: [x.encoding] });
      assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0 && c.cell_kinds.date === c.dates, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      if (c.dates) assert.deepEqual(c.date_columns_width, [17], f + ': date columns wide enough');
      // the preview shows the copy's columns and its first rows
      assert.deepEqual(pv.head, c.header, f + ': preview headings = the copy\'s');
      assert.equal(pv.rows, Math.min(50, c.rows_copy), f + ': preview rows');
      assert.equal(pv.links, 0, f + ': no link drawn from the file');
      rows += c.rows_copy; dates += c.cell_kinds.date;
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      copies++;
    }
    await ctx.close();
    out.push(`${copies} files as .xlsx with the defaults: ${rows} rows, the same as check.py, ${dates} date cells as Excel dates, 0 hyperlinks, 0 formulas, preview headings = copy; ${refused} refused in words; 0 requests`);
  }
  { // other choices: CSV, UTC, without folder levels, with the Icon column; the preview follows the choices
    const [ctx, pg] = await open(); let n = 0;
    const cases = [
      ['c01-dates-folders.html', { out: 'csv', zone: 'UTC' }, '.csv'],
      ['c01-dates-folders.html', { levels: false, icon: true }, '.xlsx'],
      ['c05-firefox-shape.html', { out: 'csv', icon: true }, '.csv'],
      ['c03-hostile.html', { zone: 'UTC', levels: false }, '.xlsx'],
    ];
    for (const [f, o, suffix] of cases) {
      await choose(pg, path.join(DEV, f));
      if (o.out) await pg.selectOption('#bm-out', o.out);
      if (o.zone) await pg.selectOption('#bm-zone', o.zone);
      if (o.levels === false) await pg.uncheck('#bm-levels');
      if (o.icon) await pg.check('#bm-icon');
      await changed(pg);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
      const c = check([path.join(DEV, f)], await saved(pg, f.replace(/\.html$/, suffix)), { tz: o.zone || TZ, levels: o.levels !== false, icon: !!o.icon });
      assert.ok(c.same, `${f} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header, `${f} ${JSON.stringify(o)}: preview follows the choices`);
      if (suffix === '.csv') assert.equal(c.bom, true, 'BOM');
      n++;
    }
    await ctx.close(); out.push(`${n} copies with other choices (CSV, UTC, without folder levels, with Icon): same as check.py, preview headings follow the choices`);
  }
  { // what is said in words; several files; a bookmarklet stays text; formula note; markup as text
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 'c01-dates-folders.html'));
    let t = await listText(pg);
    assert.equal(await pg.$eval('#bm-summary', (e) => e.textContent), 'c01-dates-folders.html: 12 bookmarks in 4 folders.', 'summary');
    for (const must of ['Bookmarks with Added empty (no date in the file, 0, or a date that could not be used): 4.', 'Dates written in milliseconds or microseconds rather than seconds, converted: 1.', 'Dates in the file that could not be read or fall outside 1970 to 2099, left empty: 2.', 'Empty folders, not rows: 1.', 'Bookmarks outside every folder of the file, with Folder path empty: 1.', 'Rows under a folder whose name holds a “/”: 2.'])
      assert.ok(t.includes(must), 'c01 notes: missing ' + must + ' in ' + t);
    await pg.uncheck('#bm-levels'); await changed(pg);
    assert.ok((await listText(pg)).includes('tick One column per folder level'), 'without levels the note says how to get them');
    await choose(pg, path.join(DEV, 'c02-kinds.html'));
    assert.ok((await listText(pg)).includes('Addresses that are not web pages: bookmarklet 2, data 1, file 1, place query 1, mail 1, browser page 2, ftp 1, relative 1, no address 1.'), 'kinds said: ' + await listText(pg));
    await choose(pg, path.join(DEV, 'c07-euc-kr.html'));
    t = await listText(pg);
    assert.ok(t.includes('it was read as euc-kr') && (await pg.$$eval('#bm-list td', (l) => l.map((e) => e.textContent))).includes('한국어 제목 하나'), 'EUC-KR guessed and said: ' + t.slice(0, 400));
    await choose(pg, path.join(DEV, 'c08-no-header.html'));
    assert.ok((await listText(pg)).includes('The NETSCAPE-Bookmark-file-1 line is missing at the top'), 'no header said');
    await choose(pg, path.join(DEV, 'c05-firefox-shape.html'));
    assert.ok((await listText(pg)).includes('In a Firefox export these belong to the menu that the file’s heading names: “Bookmarks Menu”.'), 'Firefox top level said');
    // a long data: address: cut in the .xlsx with a note, whole in the CSV
    await choose(pg, path.join(DEV, 'c06-long-address.html'));
    assert.ok((await listText(pg)).includes('cut short in the .xlsx: 1 (row 2)'), 'long cell said');
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls) && st.includes('cut short in the .xlsx: 1 (row 2)'), st);
    let c = check([path.join(DEV, 'c06-long-address.html')], await saved(pg, 'long.xlsx'));
    assert.ok(c.same && c.cut === 1, 'long: ' + JSON.stringify(c).slice(0, 500));
    // two files: one table with Source file, duplicates across files, bookmarks.csv, formula note after a CSV
    const two = [path.join(DEV, 'c03-hostile.html'), path.join(DEV, 'c04-duplicates.html')];
    await choose(pg, two);
    assert.ok((await listText(pg)).startsWith('2 files: 17 bookmarks in 3 folders. Addresses that appear more than once: 1 (3 rows, marked in Duplicate).'), 'two files: ' + (await listText(pg)).slice(0, 160));
    await pg.selectOption('#bm-out', 'csv'); await changed(pg);
    [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')))).join() === 'bookmarks.csv', 'bookmarks.csv ' + st);
    assert.ok(st.includes('26 cells start with =, +, - or @'), 'formula note: ' + st);
    c = check(two, await saved(pg, 'two.csv'));
    assert.ok(c.same && c.header.at(-1) === 'Source file', 'two files: ' + JSON.stringify(c).slice(0, 800));
    // engine samples: a Chrome-shaped file and a Firefox export together
    const mixed = [path.join(ENGINE_SAMPLES, 'chrome-export-shape.html'), path.join(ENGINE_SAMPLES, 'firefox-155-export-tags.html')];
    await choose(pg, mixed); [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    c = check(mixed, await saved(pg, 'mixed.xlsx'));
    assert.ok(c.same && c.hyperlinks === 0, 'Chrome shape + Firefox: ' + JSON.stringify(c).slice(0, 800));
    // a bookmarklet: text in the preview and in the .xlsx, never a link
    await choose(pg, path.join(DEV, 'c02-kinds.html'));
    assert.ok((await pg.$$eval('#bm-list td', (l) => l.map((e) => e.textContent))).includes('javascript:alert(document.domain)') && await pg.$$eval('#options a', (l) => l.length) === 0, 'bookmarklet shown as text');
    [cls, st] = await start(pg);
    const k = await saved(pg, 'kinds.xlsx');
    const sheet = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(sum(z.read(n).count(b"hyperlink") for n in z.namelist()))', k], { encoding: 'utf8' }).trim();
    assert.equal(sheet, '0', 'no hyperlink in any part of the .xlsx');
    // markup in titles and in the file name stays text, and nothing runs (a dialog would be an error)
    await choose(pg, path.join(DEV, 'c03-hostile.html'));
    const cells = await pg.$$eval('#bm-list td', (l) => l.map((e) => e.textContent));
    assert.ok(cells.includes('<img src=x onerror=alert(1)>') && cells.includes('"double" and \'single\' quotes, & "'), 'markup and quotes shown as text');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.html', mimeType: 'text/html', buffer: fs.readFileSync(path.join(DEV, 'c03-hostile.html')) }]);
    await until(pg, () => ((document.getElementById('bm-list') || {}).textContent || '').startsWith('<img'), 'hostile name preview');
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the name or values');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a bookmarks file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // axe with the preview table and a result on screen, light and dark
    await choose(pg, path.join(DEV, 'c01-dates-folders.html')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} bookmarks-to-csv with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes in words (dates, folders, slashes, kinds, encoding, no header, Firefox top level, long cell); two files with Source file and duplicates across files; Chrome shape + Firefox export; 26 formula cells said after CSV; bookmarklet never a link (0 "hyperlink" in the .xlsx); markup and file name as text, no dialog; other types skipped; axe 0 light/dark');
  }
  { // Firefox's own files (research/bookmarks-to-csv/firefox, packed by liblz4): a session file is a table of tabs said
    // as such, on screen and in the copy's name and headings; a backup is read as bookmarks; a session file next to
    // other files and a damaged header are said in words; 320 px without sideways scroll
    const FX = path.join(RES, 'firefox'), FXP = JSON.parse(fs.readFileSync(path.join(FX, 'expected.json'), 'utf8'));
    const [ctx, pg] = await open();
    await choose(pg, path.join(FX, 'recovery-hc.jsonlz4'));
    const sum = await pg.$eval('#bm-summary', (e) => e.textContent);
    assert.ok(/recovery-hc\.jsonlz4 is a Firefox session file: the tabs that were open in each window, not bookmarks\. 5 tabs in 2 windows\./.test(sum), 'session summary: ' + sum);
    const lt = await listText(pg);
    for (const must of ['Closed windows the file still remembers, not listed: 1.', 'Closed tabs the file still remembers, not listed: 2.', 'Tabs with no page in the file, with Title and URL empty: 1.']) assert.ok(lt.includes(must), 'session note: ' + must + ' in ' + lt);
    assert.equal(await pg.$('#bm-levels'), null, 'no folder choices for a session file');
    const pv = await preview(pg);
    assert.deepEqual(pv.head.slice(0, 4), ['Window', 'Tab', 'Title', 'URL'], 'session headings: ' + pv.head.join(','));
    assert.equal(pv.rows, FXP.files['recovery-hc.jsonlz4'].rows.length, 'a row per tab');
    // (the status line shows three notes; the rest and the result sentence are under it, in #output)
    const said = async () => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
    let [cls] = await start(pg), st = await said();
    assert.ok(/\bok\b/.test(cls) && /recovery-hc-open-tabs\.xlsx: 5 open tabs, 7 columns\. Last accessed is an Excel date-and-time cell/.test(st), 'session saved: ' + st);
    assert.equal(await pg.$eval('#output a.dl', (a) => a.download), 'recovery-hc-open-tabs.xlsx', 'the copy is named for open tabs');
    await choose(pg, path.join(FX, 'bookmarks-2025-12-01_14_default.jsonlz4'));
    assert.ok((await listText(pg)).includes('Read as a Firefox bookmark backup. Its four top folders are named here as Firefox shows them in English'), 'backup note');
    assert.ok((await pg.$eval('#bm-summary', (e) => e.textContent)).includes('12 bookmarks'), 'backup summary');
    await pg.selectOption('#bm-out', 'csv'); await changed(pg);
    [cls] = await start(pg); st = await said();
    assert.ok(/\bok\b/.test(cls) && /1 cells start with =, \+, - or @/.test(st), 'backup as CSV, " =1+1" counted: ' + st);
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', [path.join(FX, 'bookmarks-2025-12-01_14_backup.json'), path.join(FX, 'recovery-default.jsonlz4')]); await ready(pg);
    assert.ok((await listText(pg)).includes('recovery-default.jsonlz4 is a Firefox session file (the tabs that were open), which this page reads only when it is the one file chosen.'), 'session next to a backup: said');
    const lying = path.join(tmp, 'case-size-larger.jsonlz4'); fs.writeFileSync(lying, Buffer.from(FXP.cases['size-larger'].hex, 'hex'));
    await choose(pg, lying);
    assert.ok(/case-size-larger\.jsonlz4 looks like a compressed Firefox file \(\.jsonlz4\), but its data does not unpack to the size its header gives/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'a header that lies: said');
    { // 2026-12-17: a Firefox backup that is not JSON all through: said with the line and column where it stops (Python's
      // json module places each copy here too), by JSON to Excel's reader, which the page fetches only for such a file
      const reader = []; pg.on('request', (r) => { if (/\/json-read[.\w]*\.js/.test(r.url())) reader.push(r.url()); });
      await choose(pg, path.join(FX, 'bookmarks-2025-12-01_14_backup.json'));
      assert.deepEqual(reader, [], 'a backup that reads: JSON to Excel\'s reader not fetched');
      const plain = fs.readFileSync(path.join(FX, 'bookmarks-2025-12-01_14_backup.json'), 'utf8');
      const le = (k) => [k & 255, (k >>> 8) & 255, (k >>> 16) & 255, k >>> 24];
      const pack = (t) => { const u = Buffer.from(t), lit = [0xf0]; for (let k = u.length - 15; k >= 0; k -= 255) lit.push(k >= 255 ? 255 : k); return Buffer.concat([Buffer.from('mozLz40\0'), Buffer.from(le(u.length)), Buffer.from(lit), u]); };
      const pyAt = (t) => { const f = path.join(tmp, 'py-broken.json'); fs.writeFileSync(f, t); return JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys\ntry:\n  json.loads(open(sys.argv[1],encoding="utf-8").read()); print("null")\nexcept json.JSONDecodeError as e:\n  print(json.dumps([e.lineno,e.colno]))', f], { encoding: 'utf8' })); };
      const n = (x) => x.toLocaleString('en-US');
      const cases = [
        ['cut.json', plain.slice(0, -2), false, (l, c) => `cut.json is not complete JSON: it ends at line ${l}, column ${c} inside a list or object that is not closed, as a copy cut short does, so its bookmarks or tabs could not be read.`],
        ['comma.json', plain.replace(/\}\n(\s*)\]/, '},\n$1]'), false, (l, c) => `comma.json is not valid JSON: it stops being JSON at line ${l}, column ${c}, so its bookmarks or tabs could not be read.`],
        ['quote.jsonlz4', plain.slice(0, plain.indexOf('"title": "toolbar') + 13), true, (l, c) => `quote.jsonlz4 is not valid JSON after unpacking: the text in quotes that starts at line ${l}, column ${c} is not closed, so its bookmarks or tabs could not be read.`],
      ];
      for (const [name, text, packed, want] of cases) {
        const [l, c] = pyAt(text);
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [{ name, mimeType: packed ? 'application/x-jsonlz4' : 'application/json', buffer: packed ? pack(text) : Buffer.from(text) }]); await ready(pg);
        assert.equal(await pg.$eval('#options .cx-err', (e) => e.textContent), want(n(l), n(c)), name + ': said with the place Python gives');
      }
      assert.ok(reader.length >= 1, 'the reader fetched for a broken file');
    }
    await ctx.close();
    const [c2, p2] = await open({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
    await choose(p2, path.join(FX, 'recovery-default.jsonlz4'));
    assert.equal(await p2.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, '320 px with the tabs preview: no sideways scroll');
    await c2.close();
    out.push('Firefox files: a session file said as open tabs (summary, closed windows and tabs, Window/Tab headings, recovery-hc-open-tabs.xlsx); a .jsonlz4 backup read as bookmarks with its note, " =1+1" counted after CSV; a session file next to a backup said; a header that lies said; broken backups said with the line and column Python gives (the reader fetched only then); 320 px without sideways scroll');
  }
  { // 50,000 bookmarks with icons (58 MiB): the preview shows 50 rows, the copy holds all
    const [ctx, pg] = await open();
    const src = path.join(DEV, 'big-50000.html');
    const t0 = Date.now(); await choose(pg, src); const tp = Date.now() - t0;
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, 'big: 50 rows in the preview'); assert.ok(pv.caption.includes('Rows 1 to 50 of 50,000'), pv.caption);
    const t1 = Date.now(); const [cls, st] = await start(pg); const ts = Date.now() - t1;
    assert.ok(/\bok\b/.test(cls), st);
    const c = check([src], await saved(pg, 'big.xlsx'));
    assert.ok(c.same && c.rows_copy === 50000 && c.cell_kinds.date === 50000, 'big: ' + JSON.stringify(c).slice(0, 500));
    await ctx.close(); out.push(`50,000 bookmarks with icons (${(fs.statSync(src).size / 1048576).toFixed(1)} MiB): preview in ${tp} ms (50 rows shown), .xlsx in ${ts} ms, all rows the same as check.py`);
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'c01-dates-folders.html')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['bm-out', 'bm-zone', 'bm-levels', 'bm-icon'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the four choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with a wide preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, path.join(DEV, 'c06-long-address.html'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways scroll with the preview and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">It reads the bookmarks .html file a browser exports and Firefox’s own backup and session files (.jsonlz4), not PDF bookmarks and not the browser itself. Look over the preview before you save.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    assert.ok(html.includes('href="https://support.google.com/chrome/answer/96816"'), 'links Chrome\'s help page');
    for (const must of ['Free, no sign-up', 'NETSCAPE-Bookmark-file-1', 'ADD_DATE', 'PDF', 'Firefox 155', 'Safari', 'Edge', 'javascript:', '32,767', 'html.parser', 'Firefox bookmark backup (.jsonlz4)', 'mozLz40', '128 MiB', 'liblz4 1.11.1', 'written by Firefox itself'])
      assert.ok(own.includes(must), `bookmarks-to-csv page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|every browser|all browsers|any browser)\b/i;
    assert.ok(!banned.test(own), 'bookmarks-to-csv page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, Chrome help link, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('bookmarks-to-csv: ' + out.join('; '));
}
module.exports = { bookmarksChecks, samples };

if (require.main === module) { // alone: node tests/bookmarks-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await bookmarksChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('BOOKMARKS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('BOOKMARKS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
