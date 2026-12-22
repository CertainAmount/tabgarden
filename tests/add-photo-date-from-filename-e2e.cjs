// Photo Date from Filename: the engine's Node test (tests/name-dates.mjs) and the browser checks of the page, on the test
// files of research/add-photo-date-from-filename/make_samples.py (made into a temporary folder). Each copy saved from the
// page is judged by research/add-photo-date-from-filename/check.py (exiftool and Pillow, not the site's code); the ZIP is
// read with Python's zipfile (every CRC, and each entry's date).
// No clock is read here: waits are Playwright's own (waitForSelector with a timeout) or a counted number of short pauses.
// Called from e2e.cjs (sections photo-date-node and photo-date), or alone on a built site:
//   node tests/add-photo-date-from-filename-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/add-photo-date-from-filename');
const ID = 'add-photo-date-from-filename';
const { samples } = require('./add-photo-date-from-filename-samples.cjs');
const zipRead = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c',
  'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
  'print(json.dumps({"bad":z.testzip(),"names":z.namelist(),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()},"dates":{i.filename:list(i.date_time) for i in z.infolist()}}))'],
  { input: buf, maxBuffer: 1 << 26, timeout: 60000, killSignal: 'SIGKILL' }).toString());
const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
const csvRows = (t) => t.trim().split('\n').slice(1).map((line) => { const out = []; let cur = '', q = false; for (const ch of line.replace(/\r$/, '')) { if (q) { if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; });

function photoDateNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'name-dates.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/name-dates.mjs:\n' + r.stdout + r.stderr);
  results.push('photo-date-node: ' + r.stdout.trim().split('\n').pop());
}

async function photoDateChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  const DEV = samples();
  const S = csvRows(fs.readFileSync(path.join(DEV, 'samples.csv'), 'utf8')).map(([file, group, form, nameDate, action, note]) => ({ file, group, form, nameDate, action, note }));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pfn-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const fresh = (pg) => pg.goto(URL_, { waitUntil: 'networkidle' });
  const table = (pg) => pg.waitForSelector('#pfn-counts, #pfn-view .cx-err', { timeout: 120000 });
  const choose = async (pg, files) => { await fresh(pg); await pg.setInputFiles('#file', files); await table(pg); };
  const rowsOf = (pg) => pg.$$eval('#pfn-rows tbody tr', (l) => l.map((tr) => [...tr.children].map((c) => c.textContent)));
  const countsText = (pg) => pg.$eval('#pfn-counts', (e) => e.textContent);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 180000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const NFC = (s) => s.normalize('NFC');
  // the counts the page should say, worked out from samples.csv (make_samples.py's own expectations)
  const want = (o = {}) => {
    const c = { add: 0, has: 0, none: 0, format: 0, broken: 0 };
    for (const s of S) {
      if (s.group === 'refused') c.none++;
      else if (s.group === 'maybe') c[o.maybe ? 'add' : 'none']++;
      else if (s.action === 'add') c.add++;
      else if (['has', 'same', 'xmp'].includes(s.action)) c[o.overwrite && s.action === 'has' ? 'add' : 'has']++;
      else if (s.action === 'mpf') c.format++; // (a Multi-Picture file this version does not write)
      else c[s.action]++;
    }
    return `Files: ${S.length}. Get the date from their name: ${c.add}. Already have a date taken: ${c.has}. No usable date in the name: ${c.none}. Format not written in this version (PNG, WebP, HEIC, GIF, MP4, MOV): ${c.format}. Could not be read: ${c.broken}.`;
  };
  const all = S.map((s) => path.join(DEV, s.file));

  { // every test file at once: the counts, a row per file, the rows that matter; Start: a link per copy and a ZIP, judged
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, all);
    assert.equal(await countsText(pg), want(), 'the counts line');
    const rows = await rowsOf(pg), byName = Object.fromEntries(rows.map((r) => [NFC(r[0]), r]));
    assert.equal(rows.length, S.length, 'a row per file');
    const row = (f) => { const r = byName[NFC(f)]; assert.ok(r, 'no row for ' + f); return r; };
    assert.deepEqual(row('IMG-20230514-WA0007.jpg').slice(1), ['2023-05-14 12:00:07 (no time in the name: 12:00 plus file number 7 as seconds)', 'WhatsApp (Android)', '—', 'Gets 2023-05-14 12:00:07 as its date taken, in DateTime, DateTimeOriginal, DateTimeDigitized'], 'WhatsApp row');
    assert.equal(row('IMG-20230601-WA0025.jpg')[4], 'Gets 2023-06-01 12:00:25 as its date taken, in DateTimeOriginal, DateTimeDigitized', 'ModifyDate kept');
    assert.ok(row('IMG-20230514-WA0007 edited 2024-01-02.jpg')[1].endsWith('The name also holds 2024-01-02, which is not used.'), 'two dates said');
    assert.equal(row('IMG-20230230-WA0001.jpg')[1], '“IMG-20230230-WA0001” is not a date on the calendar', 'not on the calendar');
    assert.equal(row('IMG_20230514_256199.jpg')[1], '“IMG_20230514_256199” holds a time that is not on the clock, so its date is not used either', 'not on the clock');
    assert.equal(row('IMG-20230514-WA0004.gif')[3], 'Not looked for in this format', 'a GIF\'s own date is not read');
    assert.equal(row('IMG_19850514_120000.jpg')[1], '“IMG_19850514_120000” is before 1990, so it is not used', 'before 1990');
    assert.equal(row('IMG_20990101_120000.jpg')[1], '“IMG_20990101_120000” is after today, so it is not used', 'after today');
    assert.ok(row('1684098192.jpg')[1].startsWith('“1684098192” may be 2023-05-1'), 'a maybe form, off: ' + row('1684098192.jpg')[1]);
    assert.equal(row('holiday.jpg')[1], 'No date found', 'no date');
    assert.deepEqual(row('IMG-20230601-WA0023.jpg').slice(3), ['2020-01-02 03:04:05 (DateTimeOriginal)', 'Left as it is: it already has a date taken, 2020-01-02 03:04:05'], 'has a date');
    assert.equal(row('IMG-20230601-WA0026.jpg')[4], 'Left as it is: its XMP data has a date taken, 2019-02-03 04:05:06', 'XMP date');
    assert.equal(row('IMG-20230601-WA0031.jpg')[4], 'Left as it is: it already has this date taken', 'same date');
    assert.deepEqual(row('IMG-20230601-WA0033.jpg').slice(3), ['2020-01-02 (XMP photoshop:DateCreated)', 'Left as it is: its XMP data has a date taken, 2020-01-02'], 'XMP date with a day only: shown, and the sentence ends');
    assert.ok(/holds more than one picture .* so this version does not write it\.$/.test(row('IMG-20230601-WA0038.jpg')[4]), 'Multi-Picture block before Exif: said');
    assert.equal(row('IMG-20230601-WA0025.jpg')[3], '2021-07-08 09:10:11 (ModifyDate)', 'ModifyDate only, shown');
    for (const [f, k] of [['Screenshot_20230514-210312.png', 'PNG'], ['IMG-20230514-WA0003.webp', 'WebP'], ['IMG-20230514-WA0004.gif', 'GIF']]) assert.equal(row(f)[4], `${k}: not written in this version`, f);
    for (const [f, re] of [['IMG-20230514-WA0010.jpg', /ends before its picture does/], ['IMG-20230514-WA0011.jpg', /is empty \(0 bytes\)/], ['IMG-20230514-WA0012.jpg', /is not a JPG, PNG, WebP, HEIC, GIF, MP4 or MOV file by its content/], ['IMG-20230514-WA0013.jpg', /is a PNG file named \.jpg\. Rename it to end in \.png/]])
      assert.ok(re.test(row(f)[4]), f + ': ' + row(f)[4]);
    assert.equal(await pg.$$eval('[data-result-preview="table"]', (l) => l.length), 1, 'the table is marked as the result preview');
    reqs.length = 0;
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.ok(st.includes('Your original files are not changed. Open the copies in your photo app and check the dates before you delete the originals.'), 'keep the originals: ' + st);
    const l = await links(pg);
    const made = S.filter((s) => s.group !== 'refused' && s.group !== 'maybe' && s.action === 'add');
    assert.equal(l[0][0], 'photos-with-dates.zip', 'the ZIP first');
    assert.deepEqual(l.slice(1).map((a) => NFC(a[0])).sort(), made.map((s) => NFC(s.file)).sort(), 'a link per copy, each under its original name');
    const z = zipRead(await blobOf(pg, l[0][1]));
    assert.equal(z.bad, null, 'ZIP CRCs');
    const runs = [];
    for (const [name, href] of l.slice(1)) {
      const b = await blobOf(pg, href), s = S.find((x) => NFC(x.file) === NFC(name));
      assert.equal(z.sha[name], sha(b), name + ': the same in the ZIP');
      const [y, mo, d, h, mi, sec] = s.nameDate.split(/[: ]/).map(Number);
      assert.deepEqual(z.dates[name], [y, mo, d, h, mi, sec - (sec % 2)], name + ': the ZIP entry is dated with the date from the name');
      const p = path.join(tmp, 'c-' + runs.length + '.jpg'); fs.writeFileSync(p, b);
      runs.push({ name: NFC(name), orig: path.join(DEV, s.file), out: p, date: s.nameDate, overwrite: false });
    }
    fs.writeFileSync(path.join(tmp, 'runs.json'), JSON.stringify(runs));
    const ck = spawnSync('python3', ['-I', path.join(RES, 'check.py'), path.join(tmp, 'runs.json'), path.join(tmp, 'results.csv')], { encoding: 'utf8', timeout: 300000 });
    assert.equal(ck.status, 0, 'check.py on the saved copies:\n' + ck.stdout + ck.stderr + (fs.existsSync(path.join(tmp, 'results.csv')) ? fs.readFileSync(path.join(tmp, 'results.csv'), 'utf8') : ''));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'requests while working');
    await ctx.close();
    out.push(`all ${S.length} test files: counts and rows as samples.csv says; ${runs.length} copies under their own names, ZIP CRCs and entry dates, judged by check.py (${ck.stdout.trim()})`);
  }
  { // the three boxes: maybe forms read, a date taken replaced, WhatsApp's number off
    const [ctx, pg] = await open();
    await choose(pg, all);
    for (const [box, o] of [['#pfn-maybe', { maybe: true }], ['#pfn-overwrite', { maybe: true, overwrite: true }]]) {
      await pg.check(box);
      // (polled: waitForFunction needs eval, which the page's CSP does not allow)
      let ok = false; for (let i = 0; i < 600 && !ok; i++) { ok = (await pg.$eval('#pfn-counts', (e) => e.textContent).catch(() => '')) === want(o); if (!ok) await pg.waitForTimeout(50); }
      assert.ok(ok, box + ': counts ' + await countsText(pg).catch(() => ''));
    }
    const rows = Object.fromEntries((await rowsOf(pg)).map((r) => [NFC(r[0]), r]));
    assert.equal(rows['1684098192.jpg'][2], 'Maybe: Unix time in seconds', 'a maybe form read');
    assert.equal(rows['IMG-20230601-WA0023.jpg'][4], 'Its date taken 2020-01-02 03:04:05 is replaced by 2023-06-01 12:00:23, in DateTime, DateTimeOriginal, DateTimeDigitized', 'overwrite said');
    assert.ok(/this tool does not change XMP, so the photo would keep two dates/.test(rows['IMG-20230601-WA0026.jpg'][4]), 'XMP kept with overwrite');
    await pg.uncheck('#pfn-number');
    let ok = false; for (let i = 0; i < 600 && !ok; i++) { const r = await rowsOf(pg).catch(() => []); const w = r.find((x) => x[0] === 'IMG-20230514-WA0007.jpg'); ok = !!w && w[1] === '2023-05-14 12:00:00 (no time in the name: 12:00)'; if (!ok) await pg.waitForTimeout(50); }
    assert.ok(ok, 'number off: 12:00:00');
    await ctx.close();
    out.push('boxes: maybe forms read (+3), a date taken replaced, an XMP date kept, the number off gives 12:00:00');
  }
  { // one file: one copy under its name, no ZIP, the sentence about the date on disk
    const [ctx, pg] = await open();
    await choose(pg, [path.join(DEV, 'KakaoTalk_20230514_210312123.jpg')]);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && /Date put into 1 copy, named after its original/.test(st) && /The saved file’s date on your disk is the day you saved it/.test(st), st);
    assert.deepEqual((await links(pg)).map((a) => a[0]), ['KakaoTalk_20230514_210312123.jpg'], 'one link, the original name');
    // nothing to write: said, nothing saved
    await choose(pg, [path.join(DEV, 'holiday.jpg'), path.join(DEV, 'IMG-20230601-WA0023.jpg')]);
    const [c2, s2] = await start(pg);
    assert.ok(/\berr\b/.test(c2) && /No file got a date\. Files: 2\./.test(s2), s2);
    assert.equal((await links(pg)).length, 0, 'nothing saved');
    await ctx.close();
    out.push('one file: one copy under its name; nothing to write: said, no file');
  }
  { // the example pictures: there before a file is chosen, three rows, two copies with the date of their name, nothing sent;
    // the button is gone while files are chosen and back when the list is empty
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => { if (/^https?:/.test(r.url())) reqs.push([r.method(), r.url()]); });
    await pg.waitForSelector('#pfn-sample', { state: 'visible', timeout: 30000 });
    await pg.click('#pfn-sample'); await table(pg);
    assert.deepEqual((await rowsOf(pg)).map((r) => [r[0], r[1], r[3], r[4]]), [
      ['IMG-20230514-WA0007.jpg', '2023-05-14 12:00:07 (no time in the name: 12:00 plus file number 7 as seconds)', '—', 'Gets 2023-05-14 12:00:07 as its date taken, in DateTime, DateTimeOriginal, DateTimeDigitized'],
      ['KakaoTalk_20230514_210312123.jpg', '2023-05-14 21:03:12', '—', 'Gets 2023-05-14 21:03:12 as its date taken, in DateTime, DateTimeOriginal, DateTimeDigitized'],
      ['holiday.jpg', 'No date found', '—', 'Left as it is']], 'the rows of the example pictures');
    assert.equal(await pg.isVisible('#pfn-sample'), false, 'the example button is gone while files are chosen');
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((a) => a[0]), ['photos-with-dates.zip', 'IMG-20230514-WA0007.jpg', 'KakaoTalk_20230514_210312123.jpg'], 'the ZIP and two copies');
    for (const [i, d] of [[1, '2023:05:14 12:00:07'], [2, '2023:05:14 21:03:12']]) { const p = path.join(tmp, `sample-${i}.jpg`); fs.writeFileSync(p, await blobOf(pg, l[i][1])); assert.equal(JSON.parse(execFileSync('exiftool', ['-j', '-n', '-EXIF:DateTimeOriginal', p], { encoding: 'utf8' }))[0].DateTimeOriginal, d, 'exiftool reads the date in ' + l[i][0]); }
    assert.deepEqual(reqs.filter(([m, u]) => m !== 'GET' || !u.startsWith(base)), [], 'nothing sent for the example pictures');
    for (let i = 0; i < 3; i++) await pg.click('.filelist [data-action=remove]');
    await pg.waitForSelector('#pfn-sample', { state: 'visible', timeout: 30000 });
    await ctx.close();
    out.push('the example pictures: three rows, a ZIP and two copies dated from their names (exiftool), nothing sent, the button back when the list is empty');
  }
  { // a date taken that is not written as an Exif date: left alone and shown, replaced only when the box is ticked
    const [ctx, pg] = await open();
    const odd = Buffer.from(fs.readFileSync(path.join(DEV, 'IMG-20230601-WA0023.jpg')).toString('latin1').replaceAll('2020:01:02 03:04:05', '2020-01-02 03:04:05'), 'latin1');
    await pg.setInputFiles('#file', [{ name: 'IMG-20230601-WA0023.jpg', mimeType: 'image/jpeg', buffer: odd }]); await table(pg);
    assert.deepEqual((await rowsOf(pg))[0].slice(3), ['2020-01-02 03:04:05 (DateTimeOriginal)', 'Left as it is: its date taken field holds “2020-01-02 03:04:05”, which is not written as an Exif date'], 'an odd date taken: left alone');
    const [c1, s1] = await start(pg); assert.ok(/\berr\b/.test(c1) && /No file got a date\./.test(s1), s1);
    await pg.check('#pfn-overwrite');
    await WAIT.until(pg, () => /Its date taken 2020-01-02 03:04:05 is replaced by 2023-06-01 12:00:23/.test((document.querySelector('#pfn-rows tbody td:last-child') || {}).textContent || ''), 'replaced when asked', 30000);
    await ctx.close();
    out.push('a date taken written another way: left alone and shown, replaced when asked');
  }
  { // many photos: the count moves while the page keeps drawing, Stop ends the work and the next choice is read
    const [ctx, pg] = await open();
    const src = fs.readFileSync(path.join(DEV, 'IMG-20230514-WA0007.jpg'));
    const N = 600, many = Array.from({ length: N }, (_, i) => ({ name: `IMG-20230514-WA${String(i + 1).padStart(4, '0')}.jpg`, mimeType: 'image/jpeg', buffer: src }));
    await fresh(pg);
    // frames drawn and the progress texts seen, counted on the page (no clock)
    await pg.evaluate(() => { window.__f = 0; window.__seen = new Set(); const tick = () => { window.__f++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); new MutationObserver(() => { const p = document.getElementById('pfn-progress'); if (p && p.textContent) window.__seen.add(p.textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
    await pg.setInputFiles('#file', many);
    await pg.waitForSelector('#pfn-counts', { timeout: 180000 });
    const [frames, seen] = await pg.evaluate(() => [window.__f, [...window.__seen]]);
    assert.ok(seen.length >= 2 && seen.every((t) => /^Reading file [\d,]+ of 600: /.test(t)), 'the counted line: ' + seen.slice(0, 5).join(' | '));
    assert.ok(frames >= 2, 'frames drawn while reading: ' + frames);
    assert.equal(await countsText(pg), `Files: ${N}. Get the date from their name: ${N}. Already have a date taken: 0. No usable date in the name: 0. Format not written in this version (PNG, WebP, HEIC, GIF, MP4, MOV): 0. Could not be read: 0.`, 'counts of 600');
    assert.equal(await pg.$$eval('#pfn-rows tbody tr', (l) => l.length), 500, 'the table stops at 500 rows');
    assert.equal(await pg.$eval('#pfn-cap', (e) => e.textContent), 'What happens to the first 500 of 600 files', 'and its caption says so');
    assert.ok((await pg.$eval('#pfn-view', (e) => e.textContent)).includes('100 more files are not shown in the table.'), 'the rest counted');
    // Stop while reading: the line goes, the sentence says nothing was saved, the next choice is read
    await fresh(pg);
    // Stop pressed inside the page the moment it is there (tests/wait.cjs): a wait from here could press after the end
    const stopRead = await WAIT.pressWhen(pg, '#pfn-stop', WAIT.present, '#pfn-stop', { ms: 60000 });
    await pg.setInputFiles('#file', many);
    await stopRead.done();
    await pg.waitForSelector('#pfn-view .cx-err', { timeout: 60000 });
    assert.equal(await pg.$eval('#pfn-view .cx-err', (e) => e.textContent), 'Stopped. Nothing was saved. Choose the files again, or press Add dates to start over.', 'stopped in words');
    assert.equal(await pg.$$eval('#pfn-stop', (l) => l.length), 0, 'the Stop button went with the line');
    await pg.setInputFiles('#file', [path.join(DEV, 'IMG-20230514-WA0001.jpg')]);
    await pg.waitForSelector('#pfn-counts', { timeout: 60000 });
    // (the picker adds to the files chosen before: the 600 and the new one are read again, to the end)
    assert.ok((await countsText(pg)).startsWith(`Files: ${N + 1}. Get the date from their name: ${N + 1}.`), 'the files are read after Stop: ' + await countsText(pg));
    // Stop while writing: Start, then Stop: an error line, no link
    await fresh(pg);
    await pg.setInputFiles('#file', many);
    await pg.waitForSelector('#pfn-counts', { timeout: 180000 });
    const stopWrite = await WAIT.pressWhen(pg, '#pfn-stop', WAIT.present, '#pfn-stop', { ms: 60000 });
    await pg.click('#run');
    await stopWrite.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const st = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    assert.ok(/\berr\b/.test(st[0]) && st[1].includes('Stopped. Nothing was saved.'), 'stopped while writing: ' + st[1]);
    assert.equal((await links(pg)).length, 0, 'no copy after Stop');
    await ctx.close();
    out.push(`600 photos: ${seen.length} counted lines, ${frames} frames drawn while reading, 500 rows and the rest counted; Stop while reading and while writing said in words, the next file read`);
  }
  { // a file name with markup stays text
    const [ctx, pg] = await open();
    await fresh(pg);
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>IMG_20230514_210312.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(DEV, 'IMG_20230514_210312.jpg')) }]);
    await table(pg);
    assert.ok((await rowsOf(pg))[0][0].startsWith('<img src=x'), 'the name as text');
    assert.equal(await pg.$$eval('#pfn-view img, #output img', (l) => l.length), 0, 'no element from the name');
    const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls), 'saved');
    assert.deepEqual((await links(pg)).map((a) => a[0]), ['_img src=x onerror=alert(2)_IMG_20230514_210312.jpg'], 'the saved name made safe');
    await ctx.close();
    out.push('a name with markup: text on the page, made safe as a file name');
  }
  { // narrow screens: no sideways scroll, the sideways line shown when the table is wider; axe with the table and the result
    for (const w of [360, 320]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: 740 } });
      await choose(pg, all.slice(0, 12));
      const hs = () => pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await hs(), 0, `${w} px after choosing: sideways scroll`);
      const boxes = await pg.$$eval('#options input[type=checkbox]', (l) => l.map((i) => { const r = i.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
      assert.ok(boxes.length === 3 && boxes.every(([x, y]) => x >= 24 && y >= 24), `${w} px: the check boxes are 24 px or more: ${JSON.stringify(boxes)}`);
      assert.equal(await pg.$eval('.pfn-wide', (e) => e.hidden), false, `${w} px: the line that says the table scrolls`);
      const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls), 'run');
      assert.equal(await hs(), 0, `${w} px after the run: sideways scroll`);
      if (w === 360) {
        await pg.evaluate(fs.readFileSync(axeJs, 'utf8')); // (a script tag is refused by the page's CSP)
        const v = await pg.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((x) => `${x.id}: ${x.nodes.length}`));
        assert.deepEqual(v, [], `axe ${ID} at 360 px with the table and the result: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll, the sideways line shown; axe 0 with the table and the result');
  }
  { // the page: required facts, the name table equal to the research table, the test numbers equal to results.csv, no banned words
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['DateTimeOriginal', 'DateTimeDigitized', 'OffsetTimeOriginal', 'CIPA DC-008-2016', 'Not tested', 'not always the day it was taken', 'Your original files are not changed', 'depends on the program that unpacks', '12:00 plus the number as seconds'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    assert.ok(!/(restore|recover)[a-z]* (the )?(original )?date/i.test(own) && !/original date taken/i.test(own), 'the page does not say it brings back the original date');
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|any (phone|app|OS))\b/i;
    const hit = own.replace(/not always/g, '').match(banned);
    assert.ok(!hit, `${ID} page: claim not backed by the tests: ` + (hit || [])[0]);
    const forms = csvRows(fs.readFileSync(path.join(RES, 'name-forms.csv'), 'utf8'));
    for (const [form, app, name, , date, note] of forms) {
      if (/^(two dates|same day)/.test(note)) continue;
      const cell = `<code>${name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code>`;
      assert.ok(html.includes(cell), `name table: ${name}`);
      assert.ok(own.includes(`${app} ${name} ${date.replace(/:/, '-').replace(/:/, '-')}`.replace(/\s+/g, ' ')), `name table row: ${app} ${name} ${date} (${form})`);
    }
    const res = csvRows(fs.readFileSync(path.join(RES, 'results.csv'), 'utf8')), good = res.filter((r) => r.slice(5, 12).every((x) => x === 'yes')).length, pub = res.filter((r) => r[0].startsWith('public ')).length;
    assert.ok(own.includes(`The engine wrote ${res.length} copies, ${pub} of them from the public files`) && own.includes(`${good} of ${res.length} passed every check`), 'test numbers = results.csv');
    const S2 = S.length, g = (k) => S.filter((s) => s.group === k).length;
    assert.ok(own.includes(`made ${S2} test files: ${g('form') + g('maybe')} JPGs named in the forms above, ${g('refused')} with names the tool must not use, ${g('inside')} JPGs with different insides`) && own.includes(`${g('format')} in other formats`) && own.includes(`${g('broken')} broken ones`), 'sample numbers = samples.csv');
    exiftoolSection(html, own, fs.readFileSync(path.join(RES, 'exiftool-compare.csv'), 'utf8'));
    out.push('page: facts present, name table = name-forms.csv, numbers = results.csv and samples.csv, ExifTool section = exiftool-compare.csv, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
// The page's "Doing the same with ExifTool" section against research/add-photo-date-from-filename/exiftool-compare.csv
// (written by exiftool-compare.mjs, 2026-12-11): the version, the counts of names with the same and a different date, the
// backups, and for each name with a different date a table row with that name and both times ("No date" where ExifTool
// wrote none). html: the served page; own: its text with the tags taken out.
function exiftoolSection(html, own, csvText) {
  const [head] = csvText.trim().split('\n'); const cols = head.split(',');
  const rows = csvRows(csvText).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  const n = rows.length, diff = rows.filter((r) => r.exiftool_datetimeoriginal !== r.page_datetimeoriginal), same = n - diff.length;
  const kept = rows.filter((r) => r.exiftool_original_kept === 'yes').length, versions = [...new Set(rows.map((r) => r.exiftool_version))];
  assert.equal(versions.length, 1, 'exiftool-compare.csv: one ExifTool version');
  for (const must of [`with ExifTool ${versions[0]} on a folder of copies of our ${n} named test JPGs`, `For ${same} of the ${n} names ExifTool wrote the same date and time as this page`,
    `The other ${diff.length}:`, `The ${diff.length} test names where ExifTool ${versions[0]} and this page wrote different dates`,
    `ExifTool left those last ${n - kept} files unchanged and made no _original copy of them; the other ${kept} got one`])
    assert.ok(own.includes(must), `ExifTool section = exiftool-compare.csv: missing "${must}"`);
  const sec = (html.match(/<h2[^>]*>Doing the same with ExifTool<\/h2>([\s\S]*?)<h2/) || [, ''])[1];
  const trs = sec.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  const named = trs.slice(1).flatMap((t) => (t.match(/<code>([^<]*)<\/code>/g) || []).map((c) => c.slice(6, -7).replace(/&amp;/g, '&'))).sort();
  assert.deepEqual(named, diff.map((r) => r.file_name).sort(), 'ExifTool table: its names are the names with a different date');
  for (const r of diff) {
    const tr = trs.find((t) => t.includes(`<code>${r.file_name.replace(/&/g, '&amp;')}</code>`));
    assert.ok(tr, `ExifTool table: no row for ${r.file_name}`);
    const et = r.exiftool_datetimeoriginal ? r.exiftool_datetimeoriginal.slice(11) : 'No date', pg = r.page_datetimeoriginal.slice(11);
    assert.ok(tr.includes(et) && tr.includes(pg), `ExifTool table row of ${r.file_name}: wants ${et} and ${pg}`);
  }
}
module.exports = { photoDateChecks, photoDateNodeChecks, samples, exiftoolSection };

if (require.main === module) { // alone: node tests/add-photo-date-from-filename-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      if (!process.env.SKIP_NODE) photoDateNodeChecks({ results });
      await photoDateChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PHOTO-DATE E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PHOTO-DATE E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
