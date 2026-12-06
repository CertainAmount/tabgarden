// Browser checks for AT Protocol CAR to CSV, on the made-up repositories of research/atproto-car-to-csv/make_samples.py
// (written into a temporary folder). Each saved copy is judged by research/atproto-car-to-csv/check.py (a second reader
// in Python, written apart from the page's code), not by the site's code. The browser runs in the America/New_York time
// zone, so "this device" is a zone with clock changes.
// Called from e2e.cjs (carChecks), or alone on a built site: node tests/car-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/atproto-car-to-csv');
const TZ = 'America/New_York';
const ID = 'atproto-car-to-csv';
const REFUSE = { empty: /is empty \(0 bytes\)/, 'not-car': /is not a CAR file: it does not start with a CAR header/, 'car-v2': /is a CAR version 2 file/, json: /is a JSON file, not a CAR file/, zip: /is a ZIP file/, 'car-version': /says it is CAR version 3/, 'no-commit': /does not hold the commit its header names/, 'not-repo': /is a CAR file, but not an account repository/, 'commit-damaged': /does not match its hash, so the file was not read/ };

function samples(big) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-car-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(big ? ['--big', String(big)] : [])], { stdio: 'ignore' });
  return dir;
}

async function carChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(100000), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-car-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const py = (args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...args], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const check = (src, copy, format, { tz = TZ, kind } = {}) => py(['--car', src, '--copy', copy, '--format', format, '--tz', tz, ...(kind ? ['--kind', kind] : [])]);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: TZ, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 120000); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#ac-list .cx-table'), 'the preview');
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#ac-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)), caption: t.querySelector('caption').textContent, links: document.querySelectorAll('#options a').length }; });
  const settle = async (pg) => { await pg.waitForTimeout(30); await until(pg, () => !!document.querySelector('#ac-list .cx-table'), 'the preview again'); };

  { // every test file with the defaults (.xlsx, this device's zone): refused in words, or saved and judged; 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, rows = 0, dates = 0;
    for (const f of Object.keys(EXP).filter((f) => !EXP[f].big).sort()) {
      const x = EXP[f], src = path.join(DEV, f);
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', src); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen: ' + await listText(pg));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      if (x.records === 0) { // nothing to show or save, in words
        assert.ok((await listText(pg)).includes('No records'), f + ': ' + await listText(pg));
        const [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && st.includes('so there is nothing to save'), f + ': ' + st); continue;
      }
      assert.equal(await pg.$eval('#ac-zone', (s) => s.options[s.selectedIndex].textContent), `${TZ} (this device)`, f + ': this device first');
      const pv = await preview(pg);
      const want = py(['--car', src, '--summary', '--tz', TZ]);
      const first = Object.keys(want.tables)[0];
      assert.deepEqual(pv.head, want.tables[first][0], f + ': preview headings = the first kind\'s');
      assert.deepEqual(pv.rows, want.tables[first].slice(1, 51).map((r) => r.map((v) => (v.length > 120 ? v.slice(0, 120) + '…' : v))), f + ': preview rows = the second reader\'s');
      assert.equal(pv.links, 0, f + ': no link drawn from the file');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.car$/, '.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = check(src, await saved(pg, name), 'xlsx');
      assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0 && c.cell_kinds.date === c.dates, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      rows += c.rows; dates += c.dates;
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      copies++;
    }
    await ctx.close();
    out.push(`${copies} files as .xlsx with the defaults: ${rows} rows, the same as check.py, ${dates} times as Excel dates, 0 hyperlinks, 0 formulas, preview = the second reader's first 50 rows; ${refused} refused in words; 0 requests`);
  }
  { // other choices: CSV files in a ZIP, one CSV per kind under Show, the archive; UTC
    const [ctx, pg] = await open(); let n = 0;
    for (const f of ['s01-kinds.car', 's02-shuffled.car']) {
      const src = path.join(DEV, f);
      for (const zone of ['local', 'UTC']) {
        const tz = zone === 'UTC' ? 'UTC' : TZ;
        await choose(pg, src);
        if (zone === 'UTC') { await pg.selectOption('#ac-zone', 'UTC'); await settle(pg); }
        await pg.selectOption('#ac-out', 'zip');
        let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
        let c = check(src, await saved(pg, `${f}-${zone}.zip`), 'zip', { tz }); assert.ok(c.same, `${f} zip ${zone}: ${JSON.stringify(c).slice(0, 1200)}`); n++;
        await pg.selectOption('#ac-out', 'html');
        [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
        c = check(src, await saved(pg, `${f}-${zone}.html`), 'html', { tz }); assert.ok(c.same && c.links >= 4, `${f} html ${zone}: ${JSON.stringify(c).slice(0, 1500)}`); n++;
        await pg.selectOption('#ac-out', 'csv');
        for (const kind of await pg.$$eval('#ac-kind option', (l) => l.map((o) => o.value))) {
          await pg.selectOption('#ac-kind', kind); await settle(pg);
          const pv = await preview(pg);
          [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
          assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [f.replace(/\.car$/, `-${kind}.csv`)], 'csv name');
          c = check(src, await saved(pg, `${f}-${zone}-${kind}.csv`), 'csv', { tz, kind }); assert.ok(c.same, `${f} csv ${kind} ${zone}: ${JSON.stringify(c).slice(0, 1200)}`);
          assert.equal(pv.head.length, py(['--car', src, '--summary', '--tz', tz]).tables[kind][0].length, 'preview follows Show');
          n++;
        }
      }
    }
    await ctx.close(); out.push(`${n} copies with other choices (ZIP of CSVs, the archive, one CSV per kind under Show; this device and UTC): same as check.py`);
  }
  { // what is said in words; the archive opened in the browser; a bad file, then a good one
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 's01-kinds.car'));
    let t = await listText(pg);
    assert.equal(await pg.$eval('#ac-summary', (e) => e.textContent), 's01-kinds.car: account did:plc:sampleaaaaaaaaaaaaaaaaaa, revision 3mabcdefghij2. 46 records: Posts 22 (3 of them replies), Reposts 2, Likes 3, Follows 3, Blocks 1, Lists 2, List items 3, List blocks 1, Starter packs 1, Feeds 1, Profile 1, Other 6.', 'summary');
    for (const must of ['Not checked: the signature on the file’s commit.', 'Checked: each of the 61 blocks used matches its SHA-256 hash.', 'Pictures and videos are not in the file: a record only names each one, with its type and size (9 here). As the protocol’s guide to exports puts it, “the blobs themselves aren’t stored directly in the repository”.', 'Records whose time could not be read, or falls outside 1900 to 9998: 1.', 'Records without a time: 1.', 'Links, mentions or tags in posts that point outside their text: 4.', 'Records whose $type differs from their collection: 1, put in Other.', 'Records that could not be read: 1.'])
      assert.ok(t.includes(must), 's01 notes: missing ' + must + ' in ' + t);
    await choose(pg, path.join(DEV, 's02-shuffled.car'));
    t = await listText(pg);
    assert.ok(t.includes('Blocks in the file that the record tree does not reach: 3, of which 2 look like records') && t.includes('Blocks that appear more than once in the file: 5.'), 's02: ' + t);
    for (const [f, must] of [['s04-damaged.car', 'Records whose bytes do not match their hash, so not read: 1.'], ['s05-missing.car', 'Records the tree lists whose block is not in the file: 2.'], ['s06-truncated.car', 'The file ends in the middle of a block'], ['s07-missing-node.car', 'Parts of the record tree that are not in the file: 1.'], ['h10-loop.car', 'reached a second time, not read again: 1.'], ['h11-deep.car', 'nested more than 140 levels deep, not read: 1.'], ['h12-bad-length.car', 'Part of the file could not be read as blocks'], ['h16-order.car', 'Record keys out of order in the tree: 1.'], ['h18-key-twice.car', 'Record keys that appear twice in the tree: 1.'], ['h19-bad-value.car', 'whose link is not a link, left out: 1.'], ['h20-two-roots.car', 'The file names 2 roots'], ['h21-empty-key.car', 'with an empty key, left out: 1.'],
      ['s08-many-kinds.car', 'com.example.kind19.thing, and 5 more kinds.'], ['s08-many-kinds.car', 'Texts in records that are not valid UTF-8: 1.'], ['s08-many-kinds.car', '2 of them are not a number or are infinite']]) {
      await choose(pg, path.join(DEV, f)); assert.ok((await listText(pg)).includes(must), `${f}: ${await listText(pg)}`);
    }
    // a refused file, then a good one: the second opens
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', path.join(DEV, 'h02-text.car')); await ready(pg);
    assert.ok(/is not a CAR file/.test(await listText(pg)));
    await pg.setInputFiles('#file', path.join(DEV, 's01-kinds.car')); await until(pg, () => !!document.querySelector('#ac-list .cx-table'), 'the next file');
    // markup in posts and in the file name stays text, and nothing runs (a dialog would be an error)
    await pg.selectOption('#ac-kind', 'posts'); await settle(pg);
    const cells = await pg.$$eval('#ac-list td', (l) => l.map((e) => e.textContent));
    assert.ok(cells.includes('<script>alert(1)</script> "quoted" & \'apos\' <b>bold</b>') && cells.includes('=SUM(1,2)\r\nsecond line\twith a tab and a bell \u0007 end'), 'markup and control characters shown as text');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.car', mimeType: 'application/vnd.ipld.car', buffer: fs.readFileSync(path.join(DEV, 's01-kinds.car')) }]);
    await until(pg, () => ((document.getElementById('ac-summary') || {}).textContent || '').startsWith('<img'), 'hostile name summary');
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the name or values');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a \.car file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // the archive in a browser tab: drawn with no request, no script, no error; its internal links lead somewhere
    await choose(pg, path.join(DEV, 's01-kinds.car')); await pg.selectOption('#ac-out', 'html');
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const html = await saved(pg, 'archive.html');
    const actx = await browser.newContext({ javaScriptEnabled: true }); const ap = await actx.newPage(); const areqs = [], aerr = [];
    ap.on('request', (r) => areqs.push(r.url())); ap.on('pageerror', (e) => aerr.push(String(e))); ap.on('console', (m) => { if (m.type() === 'error') aerr.push(m.text()); });
    await ap.goto('file://' + html);
    const a = await ap.evaluate(() => ({ articles: document.querySelectorAll('article').length, links: [...document.querySelectorAll('a')].map((x) => x.getAttribute('href')), scripts: document.scripts.length, h1: document.querySelector('h1').textContent }));
    assert.deepEqual(areqs.filter((u) => !u.startsWith('file://')), [], 'archive: no request');
    assert.deepEqual(aerr, [], 'archive: no error');
    assert.equal(a.articles, 22); assert.equal(a.scripts, 0); assert.equal(a.h1, '테스트 계정 🌱');
    assert.ok(a.links.every((h) => h.startsWith('https://') || h.startsWith('#')), 'archive links: ' + a.links.join(' '));
    await actx.close();
    // axe with the preview table and a result on screen, light and dark
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push(`notes in words (signature not checked, hashes, pictures not in the file, times, facets, damaged, missing, cut file, loop, deep, broken section, order, left-over blocks, duplicates); a bad file then a good one; markup and control characters and the file name as text, no dialog; other types skipped; the archive in a tab: ${a.articles} posts, 0 scripts, 0 requests, links https or # only; axe 0 light/dark`);
  }
  { // offline: page loaded, network cut, then a file read and saved as .xlsx and as the archive
    const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: TZ, serviceWorkers: 'block' }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID} offline: ${e}`));
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.waitForTimeout(500);
    let tried = 0; await ctx.route('**/*', (r) => { if (/^https?:/.test(r.request().url())) { tried++; return r.abort(); } return r.continue(); });
    await pg.setInputFiles('#file', path.join(DEV, 's01-kinds.car')); await ready(pg);
    for (const fmt of ['xlsx', 'html']) {
      await pg.selectOption('#ac-out', fmt);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), 'offline ' + fmt + ': ' + st);
      const c = check(path.join(DEV, 's01-kinds.car'), await saved(pg, 'offline.' + fmt), fmt); assert.ok(c.same, 'offline ' + fmt + ': ' + JSON.stringify(c).slice(0, 800));
    }
    assert.equal(tried, 0, 'offline: requests tried');
    await ctx.close(); out.push('offline: .xlsx and archive made after the network was cut, both = check.py, 0 requests tried');
  }
  { // 100,000 records: the preview shows 50 rows, the copy holds all
    const [ctx, pg] = await open();
    const src = path.join(DEV, 'big-100000.car');
    const t0 = Date.now(); await choose(pg, src); const tp = Date.now() - t0;
    const pv = await preview(pg);
    assert.equal(pv.rows.length, 50, 'big: 50 rows in the preview'); assert.ok(pv.caption.includes('Rows 1 to 50 of 20,000 in Posts'), pv.caption);
    const t1 = Date.now(); const [cls, st] = await start(pg); const ts = Date.now() - t1;
    assert.ok(/\bok\b/.test(cls), st);
    const c = check(src, await saved(pg, 'big.xlsx'), 'xlsx');
    assert.ok(c.same && c.rows === 100000, 'big: ' + JSON.stringify(c).slice(0, 500));
    await ctx.close(); out.push(`100,000 records (${(fs.statSync(src).size / 1048576).toFixed(1)} MiB): preview in ${tp} ms (50 rows shown), .xlsx in ${ts} ms, all rows the same as check.py`);
  }
  { // 360, 320 and 1280 px: no sideways page scroll with a wide preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, path.join(DEV, 's01-kinds.car'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      if (w < 1000) assert.equal(await pg.$eval('#ac-wide', (e) => !e.hidden), true, `${w} px: the sideways scroll is said`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways scroll with the preview and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">It reads the .car file (CAR version 1) that an account export gives you, not an account on the network. Look over the preview before you save.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'CAR version 1', 'not in the file', 'signature', 'SHA-256', 'made-up', 'No other real file was tested', 'check.py'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|verified)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { carChecks, samples };

if (require.main === module) { // alone: node tests/car-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await carChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('CAR E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('CAR E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
