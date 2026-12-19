// Browser checks for Convert Excel 1904 Date System to 1900, on the made-up workbooks of
// research/convert-excel-1904-date-system-to-1900/make_samples.py (made into a temporary folder). The copies the page
// gives are read back here and judged by research/convert-excel-1904-date-system-to-1900/check.py (Python, nothing
// shared with the page) against the original and the answers written down with the samples. Called from e2e.cjs
// (sections convert-excel-1904-date-system-to-1900 and convert-excel-1904-date-system-to-1900-node), or alone on a
// built site: node tests/xlsx-date-system-e2e.cjs [dist folder]. DS_SHOTS=<folder>: screenshots at 1440, 768 and 360 px
// (the empty page, the file read, the copy made, a refusal, a large file being read).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ID = 'convert-excel-1904-date-system-to-1900';
const RES = path.join(ROOT, 'research', ID);
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./xlsx-date-system-samples.cjs');

function dateSystemNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-date-system.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-date-system.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

const num = (n) => Number(n).toLocaleString('en-US');
// the sentence each refused sample must get (the start of it)
const REFUSED = {
  'r01-empty.xlsx': 'r01-empty.xlsx is empty (0 bytes).', 'r02-text.xlsx': 'r02-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook',
  'r03-binary.xlsb': 'r03-binary.xlsb is an Excel binary workbook (.xlsb)', 'r04-sheet.ods': 'r04-sheet.ods is an OpenDocument spreadsheet (.ods)',
  'r05-word.xlsx': 'r05-word.xlsx is a Word or PowerPoint file', 'r06-encrypted-entry.xlsx': 'r06-encrypted-entry.xlsx is protected with a password to open',
  'r07-utf16.xlsx': 'r07-utf16.xlsx has a part written in UTF-16', 'r08-cut.xlsx': 'r08-cut.xlsx is damaged or cut off',
  'r09-page.xlsx': 'r09-page.xlsx is a web page (HTML)', 'r10-xml2003.xlsx': 'r10-xml2003.xlsx is an XML Spreadsheet 2003 file',
  'r11-doctype.xlsx': 'r11-doctype.xlsx is damaged or cut off', 'r12-compound.xls': 'r12-compound.xls is damaged or cut off',
};

async function dateSystemChecks({ browser, base, results, external, errors }) {
  const DEV = samples(!!process.env.DS_SHOTS), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-d19-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await until(pg, () => !!document.querySelector('#ds-ready, #ds-error'), 'the file read'); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|null|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const shots = process.env.DS_SHOTS || null;

  try {
    // each workbook made into copies on the page, in the modes it offers; the copies judged by check.py
    const books = Object.keys(EXP).filter((f) => !f.startsWith('heavy/') && !EXP[f].refuse && !EXP[f].ignored);
    let copies = 0;
    for (const f of books) {
      const e = EXP[f];
      for (const mode of e.system === 1904 ? ['shift', 'flag'] : ['flag']) {
        const [ctx, pg] = await open(); const reqs = [];
        await choose(pg, D(f));
        pg.on('request', (r) => reqs.push(r.url()));
        const ready = await text(pg, '#options');
        filled(ready, `${f}: the file read`);
        assert.ok(ready.includes(`counts its dates from ${e.system}`), `${f}: the system said: ` + ready.slice(0, 600));
        if (e.counts.dates) assert.ok(ready.includes(`Date cells: ${num(e.counts.dates)} on `), `${f}: the date cells counted: ` + ready.slice(0, 600));
        const ex = await pg.$$eval('.ds-examples tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent)));
        if (e.counts.dates) assert.ok(ex.length >= 1 && ex.length <= 8, `${f}: examples shown: ${ex.length}`);
        if (e.system === 1904) assert.ok(ex.every((r) => r[3] === r[5]), `${f}: each example shows the same in the copy: ` + JSON.stringify(ex));
        const radios = await pg.$$eval('input[name="ds-mode"]', (l) => l.map((x) => [x.id, x.checked]));
        assert.deepEqual(radios, e.system === 1904 ? [['ds-shift', true], ['ds-flag', false]] : [['ds-flag', true]], `${f}: the choices`);
        if (mode === 'flag' && e.system === 1904) await pg.check('#ds-flag');
        const [cls, st] = await start(pg);
        assert.ok(/\bok\b/.test(cls), `${f} ${mode}: ` + st);
        const l = await links(pg);
        const stem = f.replace(/\.[^.]+$/, ''), ext = path.extname(f);
        const name = mode === 'shift' ? `${stem}-1900-dates${ext}` : `${stem}-${e.system === 1900 ? 1904 : 1900}-date-setting${ext}`;
        assert.deepEqual(l.map((x) => x[0]), [name], `${f} ${mode}: the copy's name`);
        fs.writeFileSync(path.join(tmp, `${f}.${mode}${ext}`), await blobOf(pg, l[0][1]));
        const done = (await text(pg, '#status')) + ' ' + (await text(pg, '#output')); // (the note on the original is in the status line)
        filled(done, `${f} ${mode}: after Convert`);
        if (mode === 'shift') assert.ok(done.includes(`date cells moved by 1,462 days: ${num(e.counts.dates)}`), `${f}: the moved cells said: ` + done.slice(0, 800));
        else assert.ok(done.includes(e.system === 1900 ? '4 years and 1 day later' : '4 years and 1 day earlier'), `${f} flag: the direction said: ` + done.slice(0, 800));
        if (e.counts.charts) assert.ok(done.includes(`Charts: ${num(e.counts.charts)}.`) && done.includes(`${num(e.chartsFlagged)} of ${num(e.counts.charts)}`), `${f}: the charts said: ` + done.slice(0, 1500));
        assert.ok(done.includes('Your original file is not changed.'), `${f}: the original said unchanged`);
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], `${f} ${mode}: requests while working: ` + reqs.join(' '));
        await ctx.close();
        copies++;
      }
    }
    const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, tmp, '--expected', path.join(DEV, 'expected.json')], { encoding: 'utf8', timeout: 600000 });
    assert.equal(j.status, 0, 'check.py on the page\'s copies:\n' + j.stdout + j.stderr);
    assert.ok(new RegExp(`check\\.py: ${copies} copies`).test(j.stdout), 'check.py judged each copy: ' + j.stdout);
    out.push(`${copies} copies made on the page from ${books.length} workbooks in the modes each offers, saved and judged by check.py: ${j.stdout.trim().split('\n').pop()}`);

    { // a workbook whose 1904 setting is ignored: said, no choice, Convert says why; then the refused files, each in words
      const [ctx, pg] = await open();
      await choose(pg, D('d08-ignored.xlsx'));
      const t = await text(pg, '#ds-ready');
      assert.ok(t.includes('its dateCompatibility setting is off') && t.includes('No copy is written.'), 'd08: ' + t);
      assert.equal(await pg.$$eval('input[name="ds-mode"]', (l) => l.length), 0, 'd08: no choice offered');
      const [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && st.includes('dateCompatibility setting off'), 'd08 Convert: ' + st);
      assert.deepEqual(await links(pg), [], 'd08: no copy');
      for (const [f, must] of Object.entries(REFUSED)) {
        await choose(pg, D(f));
        const e = await text(pg, '#ds-error');
        assert.ok(e.startsWith(must), `${f}: ` + e);
        filled(e, f);
      }
      // a second file after an error: read as usual
      await choose(pg, D('d11-examples.xlsx'));
      assert.ok((await text(pg, '#ds-ready')).includes('Date cells: 3 on 1 sheet.'), 'a file read after a refused one');
      await ctx.close();
      out.push(`the ignored setting said with no choice; ${Object.keys(REFUSED).length} refused files, each its own sentence; a file after them read`);
    }

    { // keyboard: the choices and Convert reached by Tab, the choice changed by the arrow keys
      const [ctx, pg] = await open();
      await choose(pg, D('d11-examples.xlsx'));
      await pg.focus('#ds-shift');
      await pg.keyboard.press('ArrowDown');
      assert.equal(await pg.$eval('#ds-flag', (x) => x.checked), true, 'the arrow key moves to the second choice');
      const names = await pg.$$eval('input[name="ds-mode"]', (l) => l.map((x) => x.closest('label').textContent));
      assert.ok(names[0].startsWith('Keep the dates as they look') && names[1].startsWith('Change the setting alone'), 'the choices named: ' + names.join(' | '));
      await ctx.close();
    }

    // 1440, 768 and 360 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll; screenshots
    for (const [w, h] of [[1440, 900], [768, 1024], [360, 740]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500 } : { viewport: { width: w, height: h } });
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-1-empty.png`) }); }
      await choose(pg, D('d05-charts.xlsx'));
      const wide = () => pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => !e.closest('.cx-table') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      const scroll = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after reading`);
      const small = await pg.$$eval('#options label:has(input[type=radio])', (l) => l.map((x) => Math.round(x.getBoundingClientRect().height)).filter((x) => x < 40));
      assert.deepEqual(small, [], `${w} px: choices under 40 px high`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-2-read.png`) });
      { // the dates read three ways (Shown now, with the setting alone changed, in the converted copy): each cell inside the screen, with no sideways scroll in the table
        // (the first row's three dates: inside the screen and inside the table's own box as it opens, not below its scroll; each cell one line high or more)
        const cells = await pg.$eval('.ds-examples', (box) => { const o = box.getBoundingClientRect(), r = box.querySelector('tbody tr');
          return r ? [...r.cells].slice(3, 6).map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), Math.round(b.bottom - o.bottom), Math.round(b.height)]; }) : []; });
        assert.ok(cells.length >= 2, `${w} px: the dates read three ways shown (${cells.length} cells)`);
        const out_ = cells.filter(([l, r, below, hgt]) => l < 0 || r > w + 1 || below > 1 || hgt < 10);
        assert.deepEqual(out_, [], `${w} px: date cells read three ways outside the screen or the table's box (left, right, past the box's bottom, height)`);
      }
      await start(pg);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after Convert`);
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-3-done.png`) });
      await choose(pg, D('r03-binary.xlsb'));
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll with a refusal`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-4-error.png`) });
      if (shots) { // a large workbook being read: the counted line and Stop
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', D('heavy/h-big.xlsx'));
        await until(pg, () => /MB$/.test((document.querySelector('#ds-progress') || {}).textContent || '') && !/ 0\.0 of/.test(document.querySelector('#ds-progress').textContent), 'the counted line');
        await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-5-progress.png`) });
        // (Stop itself is tried by the shared heavy-file test, tests/heavy-e2e.cjs with tests/xlsx-date-system-heavy.cjs)
      }
      await ctx.close();
    }
    out.push('1440, 768 and 360 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll, choices 40 px high or more, the dates read three ways inside the screen');
    results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { dateSystemChecks, dateSystemNodeChecks };

if (require.main === module) { // alone: node tests/xlsx-date-system-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await dateSystemChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
