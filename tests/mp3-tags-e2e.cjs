// Browser checks for Fix MP3 Tag Encoding, on the test files of research/fix-mp3-tag-encoding/make_samples.py (made
// into a temporary folder). Every saved copy is judged by research/fix-mp3-tag-encoding/check.py (a separate reader in
// Python), not by the site's code: the audio bytes, the fixed fields and their encoding, every other frame, ID3v1.
// Called from e2e.cjs (mp3TagsChecks), or alone on a built site: node tests/mp3-tags-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/fix-mp3-tag-encoding');
const REFUSE = { empty: /is empty \(0 bytes\)/, 'not-mp3': /does not look like an MP3 file/, flac: /this is a FLAC file, not MP3/, wav: /this is a WAV file, not MP3/, mp4: /this is a MP4 \(M4A\) file, not MP3/, ogg: /this is a Ogg file, not MP3/, 'tag-larger-than-file': /says it is longer than the whole file/ };
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

function samples(extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mt-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...extra], { stdio: 'ignore' });
  return dir;
}

async function mp3TagsChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mt-out-'));
  const URL_ = `${base}/en/fix-mp3-tag-encoding/`;
  const out = [];
  const check = (...a) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...a], { encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 26 }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`fix-mp3-tag-encoding: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`fix-mp3-tag-encoding: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push('fix-mp3-tag-encoding: a dialog opened: ' + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('fix-mp3-tag-encoding: ', 60000); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.getElementById('mt-list') || !!document.querySelector('#options .cx-err'), 'the tables');
  const choose = async (pg, names) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', names.map((f) => path.join(DEV, f))); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => ({ name: a.getAttribute('download'), href: a.href, all: !!a.dataset.all })));
  const save = async (pg, l) => { const p = path.join(tmp, 'o-' + Math.random().toString(36).slice(2) + '-' + l.name); fs.writeFileSync(p, await blobOf(pg, l.href)); return p; };
  const unzip = (zip, dir) => { execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', zip, dir]); return dir; };
  const judge = (name, copy, format = 'v23', v1 = 'keep') => check('verify', path.join(DEV, name), copy, path.join(DEV, 'expected.json'), name, format, v1);
  const axe = async (pg, what) => {
    const src = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(src);
      const v = await pg.evaluate((tags) => axe.run(document, { runOnly: { type: 'tag', values: tags } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)), AXE_TAGS);
      assert.deepEqual(v, [], `axe ${scheme} fix-mp3-tag-encoding ${what}: ${v.join(' | ')}`);
    }
    await pg.emulateMedia({ colorScheme: 'light' });
  };
  const eq3 = (a, b, m) => assert.equal(a, b, m);
  const garbled = Object.keys(EXP).filter((f) => EXP[f].encoding).sort();
  const right = Object.keys(EXP).filter((f) => EXP[f].group === 'right').sort();
  const refused = Object.keys(EXP).filter((f) => EXP[f].refuse).sort();

  { // every test file at once with the defaults: the first pick is the right encoding for each; one ZIP; each copy judged
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, [...garbled, ...right, ...refused]); reqs.length = 0;
    // show every file (20 at first)
    while (await pg.$('#mt-more')) await pg.click('#mt-more');
    const picks = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#mt-list .mt-file')].map((b) => [b.dataset.file, (b.querySelector('.mt-pick select') || {}).value || null])));
    const ENC = { 'euc-kr': 1, shift_jis: 1, gbk: 1, big5: 1, 'windows-1251': 1, 'windows-1252': 1, 'utf-8': 1 };
    let firstRight = 0;
    for (const f of garbled) { if (picks[f] === EXP[f].encoding) firstRight++; else assert.fail(`${f}: first pick ${picks[f]}, want ${EXP[f].encoding}`); }
    for (const f of right) assert.ok(picks[f] === 'keep' || picks[f] === null, f + ': right file not picked ' + picks[f]);
    void ENC;
    const text = await pg.$eval('#options', (e) => e.textContent);
    for (const f of refused) assert.ok(REFUSE[EXP[f].refuse].test(text), `${f}: refused in words (${EXP[f].refuse})`);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.ok(l[0].all && l[0].name === 'mp3-tags-fixed.zip', 'the ZIP first');
    assert.equal(l.length - 1, garbled.length, 'one copy per garbled file');
    const dir = unzip(await save(pg, l[0]), path.join(tmp, 'all'));
    let judged = 0;
    for (const f of garbled) { const c = judge(f, path.join(dir, f)); assert.ok(c.ok, `${f}: ${c.problems.join('; ')}`); assert.equal(c.audioSha256, EXP[f].layout.audioSha256, f + ': audio'); judged++; }
    // the single link of a file holds the same bytes as its ZIP entry
    const one = l.find((x) => x.name === garbled[0]);
    assert.ok(fs.readFileSync(await save(pg, one)).equals(fs.readFileSync(path.join(dir, garbled[0]))), 'single link = ZIP entry');
    // the preview reads back the saved copies
    const pv = await pg.$$eval('#output [data-result-preview="table"] tbody tr', (r) => r.length);
    assert.ok(pv >= 100, 'preview rows ' + pv);
    assert.ok(st.includes('had nothing that looked garbled') && /x-flac\.flac: this is a FLAC file/.test(st + await pg.$eval('#output', (e) => e.textContent)), 'notes: ' + st.slice(0, 300));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${garbled.length + right.length + refused.length} files at once: first pick right on ${firstRight}/${garbled.length} garbled files, ${right.length} right files left alone, ${refused.length} refused in words; ZIP of ${judged} copies, each passed check.py (audio SHA-256, fields, UTF-16, other frames, ID3v1); 0 requests`);
  }
  { // other choices: UTF-8 in ID3v2.4, ID3v1 removed, a batch choice, a per-file pick, an unticked field
    const [ctx, pg] = await open(); let n = 0;
    for (const [files, format, v1] of [[['g-ko-v24-1.mp3', 'g-zh-v23-2.mp3', 'g-ru-v1-1.mp3'], 'v24', 'keep'], [['g-ja-v1+v23-1.mp3', 'g-tw-v1-2.mp3'], 'v23', 'remove']]) {
      await choose(pg, files);
      await pg.check(`input[name="mt-format"][value="${format}"]`); await pg.selectOption('#mt-v1', v1); // (Write as: round buttons since 2026-12-13)
      await start(pg);
      const l = await links(pg);
      const dir = unzip(await save(pg, l[0]), path.join(tmp, 'c' + n));
      for (const f of files) { const c = judge(f, path.join(dir, f), format, v1); assert.ok(c.ok, `${f} ${format} ${v1}: ${c.problems.join('; ')}`); n++; }
    }
    // batch: read every file as GBK (a wrong choice for a Korean file, made by the person): written as shown in that column
    await choose(pg, ['g-ko-v23-1.mp3']);
    await pg.selectOption('#mt-all', 'gbk');
    const col = await pg.$$eval('#mt-list tbody tr', (rows) => rows.map((r) => r.querySelector('td.mt-on').textContent));
    assert.equal(await pg.$eval('#mt-list .mt-pick select', (e) => e.value), 'gbk', 'batch GBK picked');
    await start(pg);
    const back = await pg.$$eval('#output [data-result-preview="table"] tbody tr', (rows) => rows.map((r) => r.cells[r.cells.length === 5 ? 2 : 1].textContent));
    assert.deepEqual(back, col, 'the saved text is the picked column');
    // per file: pick Leave as it is -> no copy; untick the title -> the title stays
    await choose(pg, ['g-ko-v23-1.mp3']);
    await pg.selectOption('#mt-list .mt-pick select', 'keep');
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && /No copy made/.test(st) && (await links(pg)).length === 0, 'kept: ' + st);
    await choose(pg, ['g-ko-v23-1.mp3']);
    await pg.uncheck('#mt-list input[data-key="t0.TIT2"]');
    await start(pg);
    const rows = await pg.$$eval('#output [data-result-preview="table"] tbody tr', (r) => r.map((x) => x.cells[x.cells.length === 5 ? 1 : 0].textContent));
    assert.ok(!rows.includes('Title') && rows.includes('Artist'), 'unticked title not rewritten: ' + rows);
    await ctx.close();
    out.push(`${n} copies with UTF-8 in ID3v2.4 or ID3v1 removed, each passed check.py; a batch pick (GBK) saved exactly its column; "Leave as it is" makes no copy; an unticked field stays`);
  }
  { // review 2026-12-02: one line per refused file; "Shown now" without invisible controls; the originals sentence; a reserved name
    const [ctx, pg] = await open();
    await choose(pg, ['x-flac.flac', 'x-wav.wav', 'x-text.mp3']);
    eq3(await pg.$$eval('#options .cx-err', (l) => l.length), 3, 'three refused files, three lines');
    let [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.split('\n').length === 3, 'status: one line per file: ' + JSON.stringify(st));
    await choose(pg, ['g-ja-v23-1.mp3']);
    const now = await pg.$$eval('#mt-list tbody tr', (rows) => rows.map((r) => r.cells[1].textContent));
    assert.ok(now.length && now.every((t) => !/[\u0000-\u001f\u007f-\u009f]/.test(t)), 'Shown now has no invisible controls: ' + JSON.stringify(now));
    [cls, st] = await start(pg);
    assert.ok((await pg.$eval('#output', (e) => e.textContent)).includes('Your original files are not changed.'), 'originals sentence after saving');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: 'CON.mp3', mimeType: 'audio/mpeg', buffer: fs.readFileSync(path.join(DEV, 'g-ko-v23-1.mp3')) }]);
    await ready(pg); await start(pg);
    assert.deepEqual((await links(pg)).map((x) => x.name), ['_CON.mp3'], 'reserved name gets _');
    await ctx.close(); out.push('refused files one line each in the options and the status; Shown now without invisible controls (Shift_JIS); originals sentence after saving; CON.mp3 saved as _CON.mp3');
  }
  { // markup in values and in a file name stays text; nothing runs
    const [ctx, pg] = await open();
    await choose(pg, ['s-markup.mp3']);
    const cells = await pg.$$eval('#mt-list td', (l) => l.map((e) => e.textContent));
    assert.ok(cells.some((c) => c.startsWith('<script>alert(2)</script>')), 'markup shown as text');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(3)>.mp3', mimeType: 'audio/mpeg', buffer: fs.readFileSync(path.join(DEV, 's-markup.mp3')) }]);
    await ready(pg);
    await start(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img, script:not([src]):not([type])', (l) => l.filter((e) => e.tagName === 'IMG' || /alert/.test(e.textContent)).length), 0, 'no element from the name or values');
    assert.ok((await links(pg)).some((x) => x.name === '_img src=x onerror=alert(3)_.mp3'), 'copy name made safe: ' + JSON.stringify(await links(pg)));
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not an MP3 file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await ctx.close(); out.push('markup in values and in a file name shown as text, no dialog; copy name made safe; other types skipped');
  }
  { // offline: page opened, network cut, then choose and save: done, 0 requests
    const [ctx, pg] = await open({ serviceWorkers: 'block' });
    await pg.waitForTimeout(1500); // the ZIP writer loads when idle
    const tried = []; await ctx.route('**/*', (r) => { tried.push(r.request().url()); return r.abort(); }); await ctx.setOffline(true);
    await pg.setInputFiles('#file', ['g-ko-v23-1.mp3', 'g-ja-v23-1.mp3'].map((f) => path.join(DEV, f))); await ready(pg);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'offline: ' + st);
    const l = await links(pg); assert.equal(l.length, 3, 'offline: ZIP and two copies');
    assert.deepEqual(tried.filter((u) => !/^(blob|data):/.test(u)), [], 'offline requests: ' + tried.join(' '));
    await ctx.close(); out.push('offline: two files fixed and zipped, 0 requests');
  }
  { // states x widths x schemes: axe 0, no sideways scroll; layout shift while the tables and the result appear
    const states = [];
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await pg.evaluate(() => { window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
      const over = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      await axe(pg, `${w} px empty`); assert.equal(await over(), 0, `${w} px empty`);
      await pg.setInputFiles('#file', ['g-ko-v23-1.mp3', 'g-we-v1+v23-2.mp3', 'r-de-latin1-v24.mp3'].map((f) => path.join(DEV, f))); await ready(pg);
      await axe(pg, `${w} px chosen`); assert.equal(await over(), 0, `${w} px chosen`);
      // the wide table scrolls inside its own box
      if (w < 1000) assert.ok(await pg.$eval('#mt-list .mt-table', (e) => e.scrollWidth > e.clientWidth), `${w} px: the table scrolls inside its box`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      await axe(pg, `${w} px result`); assert.equal(await over(), 0, `${w} px result`);
      assert.equal(await pg.$eval('#output .mt-scroll', (e) => getComputedStyle(e).display !== 'none'), w < 700, `${w} px: the result table's scroll note shown only when narrow`);
      const ls = await pg.evaluate(() => window.__ls);
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', [path.join(DEV, 'x-flac.flac')]);
      await until(pg, () => !!document.querySelector('#options .cx-err'), 'error state');
      await start(pg);
      await axe(pg, `${w} px error`); assert.equal(await over(), 0, `${w} px error`);
      states.push(`${w} px CLS ${ls.toFixed(4)}`);
      assert.ok(ls <= 0.01, `${w} px: layout shift ${ls}`);
      await ctx.close();
    }
    out.push(`axe 0 (light and dark) and no sideways scroll at 1280, 360 and 320 px when empty, chosen, with the result and in the error state; ${states.join(', ')}`);
  }
  { // keyboard only: picker, the choices, a column by typing, Start, the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'g-ko-v23-1.mp3')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && /^mt-pick-/.test(document.activeElement.id)))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(['mt-all', 'mt-format-v23', 'mt-v1'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    // a closed list on macOS opens on arrow keys; typing a letter picks the first entry that starts with it
    await pg.keyboard.type('C');
    for (let t = Date.now(); Date.now() - t < 3000 && !(await pg.evaluate(() => /^mt-pick-/.test(document.activeElement.id) && document.activeElement.value === 'gbk')); await pg.waitForTimeout(50));
    assert.ok(await pg.evaluate(() => /^mt-pick-/.test(document.activeElement.id) && document.activeElement.value === 'gbk'), 'typing picks a column, focus kept: ' + await pg.evaluate(() => document.activeElement.id + ' ' + document.activeElement.value));
    assert.equal(await pg.$eval('#mt-list th.mt-on', (e) => e.firstChild.textContent), 'Chinese, simplified (GBK)', 'picked column marked');
    tabs = 0; while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) await pg.keyboard.press('Tab');
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the three choices, a column by typing its first letter, Start, download');
  }
  { // page text: limits and the facts the tests back; no claims they do not
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'ISO-8859-1', 'ID3v1', 'ID3v2.3', 'UTF-16', 'CP949', 'Shift_JIS', 'SHA-256', '0 network requests', 'Not tested', 'Read garbled text as', 'Write the fixed text as', 'ID3v1 tag at the end', 'Leave as it is'])
      assert.ok(own.includes(must), `fix-mp3-tag-encoding page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best tool|guarantee[ds]?|safe|perfect|every player|all players|any player)\b/i;
    assert.ok(!banned.test(own), 'fix-mp3-tag-encoding page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: required facts and button names present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('fix-mp3-tag-encoding: ' + out.join('; '));
}
module.exports = { mp3TagsChecks, samples };

if (require.main === module) { // alone: node tests/mp3-tags-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await mp3TagsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MP3 TAGS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MP3 TAGS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
