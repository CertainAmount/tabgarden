// Rename Photos by Date Taken: the Node test of the reader and the names (tests/rename-photos.mjs) and the browser checks
// of the page, on the made-up files of research/rename-photos-by-date-taken/make_samples.py (made into a temporary
// folder). The ZIP saved from the page is read with Python's zipfile (every CRC, how each entry is stored, its bytes
// against the original file's), and its list of names (rename-list.csv) against the table.
// No clock is read here: waits are Playwright's own (waitForSelector with a timeout) or a counted number of short pauses.
// Called from e2e.cjs (sections rename-photos-node and rename-photos), or alone on a built site:
//   node tests/rename-photos-e2e.cjs [dist folder]
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ID = 'rename-photos-by-date-taken';
const { samples } = require('./rename-photos-samples.cjs');
const zipRead = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c',
  'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
  'print(json.dumps({"bad":z.testzip(),"names":z.namelist(),"stored":all(i.compress_type==0 for i in z.infolist()),"sha":{n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()},"list":z.read([n for n in z.namelist() if n.endswith("rename-list.csv")][0]).decode("utf-8-sig")}))'],
  { input: buf, maxBuffer: 1 << 27, timeout: 60000, killSignal: 'SIGKILL' }).toString());
const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
const csvRows = (t) => t.replace(/^\ufeff/, '').trim().split(/\r?\n/).slice(1).map((line) => { const out = []; let cur = '', q = false; for (const ch of line) { if (q) { if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; });

function renameNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'rename-photos.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/rename-photos.mjs:\n' + r.stdout + r.stderr);
  results.push('rename-photos-node: ' + r.stdout.trim().split('\n').pop());
}

async function renameChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  const DEV = samples();
  const S = csvRows(fs.readFileSync(path.join(DEV, 'samples.csv'), 'utf8')).map(([p, kind, source, wall, sub, offset, group]) => ({ p, kind, source, wall, sub, offset, group })).filter((s) => s.kind !== 'not made');
  const URL_ = `${base}/en/${ID}/`;
  const open = async (opts = {}) => {
    // Korea's time zone (+09:00, no daylight saving): what "this device" means in these checks
    const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: 'Asia/Seoul', ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const table = (pg) => pg.waitForSelector('#rnp-counts, #rnp-view .cx-err', { timeout: 120000 });
  const rowsOf = (pg) => pg.$$eval('#rnp-rows tbody tr', (l) => l.map((tr) => [...tr.children].map((c) => c.textContent)));
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 180000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const poll = (fn, what) => WAIT.untilNode(fn, what, 30000, { quiet: true, rounds: true }).catch((e) => { throw new Error(`${ID}: ${e.message}`); }); // tests/wait.cjs
  const NFC = (s) => s.normalize('NFC');

  { // the whole folder through the folder button: a row per file, the rows that matter; Start: one ZIP, judged
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#rnp-folder', DEV);
    await table(pg);
    const rows = await rowsOf(pg), by = Object.fromEntries(rows.map((r) => [NFC(r[0]), r]));
    const files = S.length + 1; // (and samples.csv, which the page skips: not a photo)
    const counts = await pg.$eval('#rnp-counts', (e) => e.textContent);
    assert.equal(rows.length, S.length, `a row per photo, video or side file (${rows.length}; ${counts})`);
    const row = (p) => { const r = by[NFC(path.basename(DEV) + '/' + p)]; assert.ok(r, 'no row for ' + p + ' in ' + Object.keys(by).slice(0, 5)); return r; };
    assert.deepEqual(row('fields/j01-original.jpg').slice(1, 5), ['2026-10-12_14-03-22.jpg', '2026-10-12 14:03:22', 'Exif DateTimeOriginal', 'Not recorded'], 'j01');
    assert.deepEqual(row('fields/j08-big-endian-offset.jpg').slice(2, 5), ['2026-10-12 14:09:00 (.250)', 'Exif DateTimeOriginal', 'UTC+09:00, recorded in the file'], 'offset shown, time as written');
    assert.deepEqual(row('video/v01-v0.mp4').slice(2, 5), ['2026-10-12 14:20:00', 'Video: movie header (UTC)', 'UTC changed to UTC+09:00'], 'UTC to this device (+09:00)');
    assert.deepEqual(row('video/v04-apple.mov').slice(2, 5), ['2026-10-12 14:22:00', 'Video: Apple creation date', 'UTC+09:00, recorded in the file'], 'Apple date');
    assert.ok(row('video/v03-zero.mp4')[5].startsWith('Its movie header time is 0, which means no date. Name kept.'), 'mvhd 0: ' + row('video/v03-zero.mp4')[5]);
    assert.equal(row('pairs/IMG_2001.MOV')[3], 'The date of IMG_2001.HEIC (Exif DateTimeOriginal)', 'Live Photo video');
    assert.equal(row('pairs/IMG_2001.MOV')[1].replace(/\.MOV$/, ''), row('pairs/IMG_2001.HEIC')[1].replace(/\.HEIC$/, ''), 'one name for the pair');
    assert.equal(row('pairs/IMG_2005.NEF.xmp')[1], row('pairs/IMG_2005.NEF')[1] + '.xmp', 'side file of the full name');
    assert.ok(/put in order by fraction of a second/.test(row('burst-a/IMG_0001.JPG')[5]) && /-3\.JPG$/.test(row('burst-a/IMG_0001.JPG')[1]), 'burst by fraction: ' + row('burst-a/IMG_0001.JPG'));
    assert.ok(/no fraction of a second recorded: put in order by old name/.test(row('burst-c/DSC_0007.jpg')[5]), 'burst by name');
    assert.ok(/ends inside a block/.test(row('damaged/d01-cut.jpg')[5]) && row('damaged/d01-cut.jpg')[1] === 'd01-cut.jpg', 'cut: said, name kept');
    assert.ok(/This kind of file holds no date this version reads\. Name kept\./.test(row('none/n02-made-up.cr3')[5]), 'CR3');
    assert.ok(/not a real date: DateTimeOriginal “2026:02:30 10:00:00”/.test(row('fields/j07-not-a-date.jpg')[5]), 'a date that is not one, named');
    assert.ok(/Name already taken in this folder: -2 added\./.test(row('names/later.jpg')[5]), 'a kept name holds it');
    assert.ok(/^Files: \d+\. Named by Exif DateTimeOriginal: \d+/.test(counts) && /Files numbered because their new names came out the same: \d+\./.test(counts) && /Rows with a known time zone, shown in the table: \d+\./.test(counts), counts);
    assert.equal(await pg.$$eval('[data-result-preview="table"]', (l) => l.length), 1, 'the table is the result preview');
    // a choice changes the names at once
    await pg.selectOption('#rnp-format', 'compact');
    await poll(async () => (await rowsOf(pg)).some((r) => r[1] === '20261012_140322.jpg'), 'the compact form in the table');
    await pg.fill('#rnp-prefix', 'Trip ');
    await poll(async () => (await rowsOf(pg)).some((r) => r[1] === 'Trip 20261012_140322.jpg'), 'the text before the date');
    await pg.fill('#rnp-prefix', ''); await pg.selectOption('#rnp-format', 'dash');
    await poll(async () => (await rowsOf(pg)).some((r) => r[1] === '2026-10-12_14-03-22.jpg'), 'back to the first form');
    reqs.length = 0;
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    for (const s of ['Your original files keep their names: these are copies.', 'Only the names changed: the dates inside the files are as they were', 'anyone you share these copies with can read that from the names']) assert.ok(st.includes(s) || (await pg.$eval('#output', (e) => e.textContent)).includes(s), 'said after saving: ' + s);
    const l = await links(pg);
    assert.deepEqual(l.map((a) => a[0]), ['photos-renamed.zip'], 'one ZIP');
    const z = zipRead(await blobOf(pg, l[0][1]));
    assert.equal(z.bad, null, 'ZIP CRCs');
    assert.ok(z.stored, 'every entry stored as it is (no compression)');
    const list = csvRows(z.list);
    assert.ok(!/start with = \+ - or @/.test(st + await pg.$eval('#output', (e) => e.textContent)), 'no cell of ours looks like a formula (only the files\' own names are counted): ' + st);
    assert.ok(list.every((r) => !/^[=+\-@]/.test(r[5] || '')), 'the time zone cells start with a letter');
    assert.equal(list.length, S.length, 'a line per file in the list');
    assert.ok(z.list.startsWith('Folder,Old name,New name,Date used,Date from,Time zone,Named with,Same second,Note,In ZIP\r\n'), 'the list\'s head');
    assert.ok(list.every((r) => r[9] === 'photos-renamed.zip'), 'every line says its ZIP');
    assert.ok(list.some((r) => /^No date found \(name kept\): its movie header time is 0/.test(r[4])), 'the reason a name was kept, in the list too');
    assert.equal(z.names.length, S.length + 1, 'every file and the list');
    let same = 0;
    for (const [dir, oldName, newName] of list) {
      const rel = dir.split('/').slice(1).join('/'), src = path.join(DEV, ...rel.split('/').filter(Boolean), oldName);
      const want = sha(fs.readFileSync(src)), entry = (dir ? dir + '/' : '') + newName;
      assert.equal(z.sha[entry], want, `${entry}: the bytes of ${oldName}`); same++;
    }
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'requests while working');
    // the table and the list say the same names
    const tableNames = (await rowsOf(pg)).map((r) => r[0].replace(/[^/]*$/, '') + r[1]).sort(), listNames = list.map(([d, , n]) => (d ? d + '/' : '') + n).sort();
    assert.deepEqual(tableNames, listNames, 'table = list');
    out.push(`a folder of ${S.length} files (${files - S.length} other skipped): rows as samples.csv says, a choice redraws the names, one ZIP of ${z.names.length} entries stored as they are, ${same} with the bytes of their original, CRCs checked by Python zipfile, list = table, 0 requests while working`);
    // a wide screen: the table fits its box (the Notes wrap), so it needs no sideways scroll and the line about it is hidden
    await pg.setViewportSize({ width: 1280, height: 800 });
    await poll(() => pg.evaluate(() => { const t = document.querySelector('.rnp-table'); return t.scrollWidth <= t.clientWidth + 1 && document.querySelector('.rnp-wide').hidden; }), 'the table within its box at 1280 px');
    // narrow screens: no sideways page scroll, the table scrolls in its box and says so, axe on the result
    for (const w of [360, 320]) {
      await pg.setViewportSize({ width: w, height: 740 });
      await poll(() => pg.evaluate(() => !document.querySelector('.rnp-wide').hidden), `the "scroll the table" line at ${w} px`);
      const h = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(h, 0, `sideways page scroll at ${w} px`);
    }
    await pg.setViewportSize({ width: 360, height: 740 });
    await pg.evaluate(fs.readFileSync(axeJs, 'utf8')); // (evaluate, not a script tag: the page's CSP has no inline scripts)
    const ax = await pg.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map((v) => v.id + ' ' + v.nodes.length));
    assert.deepEqual(ax, [], 'axe at 360 px with the table and the result');
    await ctx.close();
  }
  { // the trip folder: the photos' one offset is offered for the videos; using it puts every file in the order taken
    const [ctx, pg] = await open();
    await pg.setInputFiles('#rnp-folder', path.join(DEV, 'trip-offset'));
    await table(pg);
    await pg.waitForSelector('#rnp-use-zone', { timeout: 10000 });
    assert.equal(await pg.$eval('#rnp-suggest', (e) => e.textContent), 'The photos here record one time zone, UTC+02:00 (OffsetTimeOriginal). Use UTC+02:00 for the videos', 'the offer');
    const before = (await rowsOf(pg)).map((r) => r[0]);
    await pg.click('#rnp-use-zone');
    await poll(async () => (await rowsOf(pg)).some((r) => r[4] === 'UTC changed to UTC+02:00'), 'videos in +02:00');
    const after = (await rowsOf(pg)).map((r) => r[0].split('/').pop());
    assert.deepEqual(after, ['P000.jpg', 'V001.mp4', 'P002.jpg', 'V003.mp4', 'P004.jpg', 'V005.mp4', 'P006.jpg', 'V007.mp4'], 'in the order taken with +02:00 (rows in new-name order)');
    assert.notDeepEqual(before.map((r) => r.split('/').pop()), after, 'with this device\'s +09:00 the order was not that');
    await ctx.close();
    out.push('trip folder: +02:00 offered from the photos, then every file in the order taken');
  }
  { // a dropped folder: the page's drop handler walks the entries (the browser's own entries cannot be made by a test:
    // these are objects with the same calls) and keeps each file's folder
    const [ctx, pg] = await open();
    await pg.evaluate(async () => {
      const jpg = (n) => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], n, { type: 'image/jpeg', lastModified: 1791000000000 });
      const file = (n) => ({ isFile: true, isDirectory: false, name: n, file: (ok) => ok(jpg(n)) });
      const dir = (n, kids) => ({ isFile: false, isDirectory: true, name: n, createReader: () => { let given = false; return { readEntries: (ok) => { ok(given ? [] : kids); given = true; } }; } });
      const root = dir('Holiday', [file('a.jpg'), dir('Day 2', [file('b.jpg')])]);
      const e = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [], items: [{ kind: 'file', webkitGetAsEntry: () => root }] } });
      document.getElementById('drop').dispatchEvent(e);
    });
    await table(pg);
    const rows = (await rowsOf(pg)).map((r) => r[0]).sort();
    assert.deepEqual(rows, ['Holiday/Day 2/b.jpg', 'Holiday/a.jpg'], 'a dropped folder keeps its folders');
    await pg.check('#rnp-mtime');
    await poll(async () => (await rowsOf(pg)).some((r) => r[0] === 'Holiday/Day 2/b.jpg' && r[1] === '2026-10-03_13-00-00.jpg'), 'modified time in +09:00');
    const [cls] = await start(pg);
    assert.ok(/\bok\b/.test(cls));
    const z = zipRead(await blobOf(pg, (await links(pg))[0][1]));
    assert.deepEqual(z.names.slice().sort(), ['Holiday/2026-10-03_13-00-00.jpg', 'Holiday/Day 2/2026-10-03_13-00-00.jpg', 'rename-list.csv'], 'both files renamed by modified time, in their folders, and the list');
    await ctx.close();
    out.push('a dropped folder: its subfolders kept in the table and the ZIP; modified time when asked, in this device\'s zone');
  }
  { // the page: required facts, the numbers equal to results.csv, big.csv and samples.csv, no claim the tests do not back
    const RES = path.join(__dirname, '..', 'research/rename-photos-by-date-taken');
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Rename copies', 'your original files keep their names', 'Only the names change', 'DateTimeOriginal', 'SubSecTimeOriginal', 'OffsetTimeOriginal', 'com.apple.quicktime.creationdate', 'CIPA DC-008', 'Not tested', 'Anyone you send the ZIP to can read from the names', 'Choose a folder', 'Use … for the videos'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    for (const href of ['/en/add-photo-date-from-filename/', '/en/guides/which-date-is-the-date-taken/']) assert.ok(html.includes(`href="${href}"`), `${ID} page: no link to ${href}`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean)\b/i;
    const hit = own.match(banned);
    assert.ok(!hit, `${ID} page: claim not backed by the tests: ` + (hit || [])[0]);
    // the numbers, from the raw files
    const R = Object.fromEntries(csvRows(fs.readFileSync(path.join(RES, 'results.csv'), 'utf8')).map((r) => [r[0] + '|' + r[1], [+r[2], +r[3]]]));
    const m = (k, w) => { const e = Object.entries(R).find(([key]) => key.startsWith(k + '|') && (!w || key.includes(w))); assert.ok(e, 'results.csv: ' + k); return e[1]; };
    const [read, files] = m('read'), [ex, exOf] = m('exiftool'), [pub, pubOf] = m('public-files'), [sub, subOf] = m('public-subsec');
    const [bIn, bAll] = m('burst', 'files of'), [old, oldOf] = m('burst-by-old-name', 'the same files'), [oldSets, sets] = m('burst-by-old-name', 'sets in');
    const [pairs, pairsOf] = m('pairs'), [off] = m('pairs-off'), [store, per] = m('store');
    const trip = (set, w) => m('trip-' + set, w);
    for (const [want, what] of [[`made ${files} test files`, 'results.csv read'], [`read ${read} of ${files} as our script wrote them`, 'read'], [`${ex} of ${exOf} date, fraction and offset fields`, 'exiftool'],
      [`${pub} of ${pubOf} fields`, 'public files'], [`${sub} of the ${subOf} public phone and camera files`, 'subsec'], [`All ${bIn} got numbers in the order they were taken`, 'burst'], [`${old} of the ${oldOf} files were in their place and ${oldSets} of the ${sets} sets`, 'burst by old name'],
      [`All ${pairs} got one name before the extension`, 'pairs'], [`left ${store} of every ${per.toLocaleString('en-US')} bytes`, 'store'],
      [`all three sets were in order, ${trip('offset', 'trip')[0]} of ${trip('offset', 'trip')[1]}`, 'trip zone'], [`had ${trip('offset', '+09:00')[0]} of ${trip('offset', '+09:00')[1]} in order, and with UTC kept ${trip('offset', 'UTC')[0]} of ${trip('offset', 'UTC')[1]}`, 'trip other zones']])
      assert.ok(own.includes(want), `${ID} page: "${want}" (${what})`);
    assert.equal(off, 0, 'pairs-off: the page says none of the 7');
    assert.ok(bIn === bAll && pairs === pairsOf, 'every burst and pair as the page says');
    assert.ok(trip('plain', '+02:00')[0] === trip('offset', '+02:00')[0] && trip('apple', '+09:00')[0] === trip('apple', '+09:00')[1] && trip('apple', 'UTC')[0] === trip('apple', 'UTC')[1], 'trip sets as the page says');
    const big = csvRows(fs.readFileSync(path.join(RES, 'big.csv'), 'utf8')).filter((r) => r.length > 5);
    for (const [, n, bytes, zips, , , crc, stored, done, , , peak] of big) {
      const b = +bytes, size = b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(2)} GB` : `${(b / 2 ** 20).toFixed(1)} MB`;
      assert.ok(own.includes(`${(+n).toLocaleString('en-US')} `) && own.includes(` ${size} ${zips} ${(+peak).toLocaleString('en-US')} MB `), `big.csv row ${n} files ${size} ${zips} ZIP ${peak} MB not on the page`);
      assert.ok(crc === 'yes' && stored === 'yes' && done === 'yes', 'big.csv: every batch right');
    }
    { // what the memory was against the size of the batch, in both directions, as big.csv says
      const MiB = 2 ** 20, sz = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(2)} GB` : `${(b / MiB).toFixed(1)} MB`);
      const below = big.filter((r) => +r[11] * MiB < +r[2]), above = big.filter((r) => +r[11] * MiB >= +r[2]);
      assert.ok(below.length && above.length, 'big.csv has batches on both sides');
      const want1 = `with large files the browser's memory stayed far below the size of the batch (${below.map((r) => `${sz(+r[2])} of files: at most ${(+r[11]).toLocaleString('en-US')} MB`).join('; ')})`;
      const want2 = `With many small files it is the other way round: ${above.map((r) => `${(+r[1]).toLocaleString('en-US')} photos, ${sz(+r[2])} in all, took up to ${(+r[11]).toLocaleString('en-US')} MB, about ${Math.round((+r[11] * MiB) / +r[2])} times the batch`).join('; ')}.`;
      assert.ok(own.includes(want1) && own.includes(want2), `${ID} page: the memory sentences as big.csv says: "${want1}" / "${want2}"`);
      const [ap, apOf] = m('apart');
      assert.ok(ap === apOf && own.includes('both stayed apart, each named by its own date') && own.includes('more than 60 seconds'), 'files of one name years apart, as results.csv says');
    }
    out.push('page: facts present, numbers = results.csv, big.csv and samples.csv, no banned words');
  }
  results.push(`${ID}: ${out.join('; ')}`);
  fs.rmSync(DEV, { recursive: true, force: true });
}

module.exports = { renameNodeChecks, renameChecks };

if (require.main === module) { // alone, on a built site: node tests/rename-photos-e2e.cjs [dist folder]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await renameChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('RENAME E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('RENAME E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
