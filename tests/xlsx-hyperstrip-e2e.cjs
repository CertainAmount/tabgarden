// Browser checks for Remove Hyperlinks from Excel, on the made-up workbooks of
// research/remove-hyperlinks-from-excel/make_samples.py (made into a temporary folder). The copies the page gives are
// read back here and judged by research/remove-hyperlinks-from-excel/check.py (Python, nothing shared with the page)
// against the original and the answers written down with the samples. Called from e2e.cjs (sections
// remove-hyperlinks-from-excel and remove-hyperlinks-from-excel-node), or alone on a built site:
// node tests/xlsx-hyperstrip-e2e.cjs [dist folder]. HS_SHOTS=<folder>: screenshots at 1440, 768 and 360 px (the empty
// page, the file read, the copy made, a refusal, a large file being read).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ID = 'remove-hyperlinks-from-excel';
const RES = path.join(ROOT, 'research', ID);
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./xlsx-hyperstrip-samples.cjs');

function hyperstripNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-hyperstrip.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-hyperstrip.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

const num = (n) => Number(n).toLocaleString('en-US');
// the sentence each refused sample must get when it is chosen (the start of it); r07-utf16.xlsx is read by the list and
// refused by Remove hyperlinks
const REFUSED = {
  'r01-empty.xlsx': 'r01-empty.xlsx is empty (0 bytes).', 'r02-text.xlsx': 'r02-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook',
  'r03-binary.xlsb': 'r03-binary.xlsb is an Excel binary workbook (.xlsb)', 'r04-sheet.ods': 'r04-sheet.ods is an OpenDocument spreadsheet (.ods)',
  'r05-word.xlsx': 'r05-word.xlsx is a Word or PowerPoint file', 'r06-encrypted-entry.xlsx': 'r06-encrypted-entry.xlsx is protected with a password to open',
  'r08-cut.xlsx': 'r08-cut.xlsx is damaged or cut off',
  'r09-page.xlsx': 'r09-page.xlsx is a web page (HTML)', 'r10-xml2003.xlsx': 'r10-xml2003.xlsx is an XML Spreadsheet 2003 file',
  'r11-doctype.xlsx': 'r11-doctype.xlsx is damaged or cut off', 'r12-compound.xls': 'r12-compound.xls is damaged or cut off',
};
const KINDS = ['web', 'inside', 'mail', 'file', 'other', 'formula', 'shape'];

async function hyperstripChecks({ browser, base, results, external, errors }) {
  const DEV = samples(!!process.env.HS_SHOTS), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hs-out-'));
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
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await until(pg, () => !!document.querySelector('#hs-ready, #hs-error'), 'the file read'); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|null|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const shots = process.env.HS_SHOTS || null;

  try {
    // each workbook made into a copy on the page (the plain look too for those with link styles); the copies judged by check.py
    const books = Object.keys(EXP).filter((f) => !f.startsWith('heavy/') && !EXP[f].refuse);
    let copies = 0;
    for (const f of books) {
      const e = EXP[f];
      for (const look of e.none ? ['all'] : ['all', 'plain']) {
        const [ctx, pg] = await open(); const reqs = [];
        await choose(pg, D(f));
        pg.on('request', (r) => reqs.push(r.url()));
        const ready = await text(pg, '#options');
        filled(ready, `${f}: the file read`);
        // the table per sheet: the columns of the list read before (the sheets with a link)
        const rows = await pg.$$eval('.hs-sheets tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent)));
        const want = Object.entries(e.table).filter(([, t]) => KINDS.some((k) => t[k])).map(([s, t]) => [s, ...KINDS.map((k) => num(t[k]))]);
        if (want.length > 1) want.push(['All sheets', ...KINDS.map((k) => num(Object.values(e.table).reduce((a, t) => a + t[k], 0)))]);
        // (expected.json keeps the sheets by name; the page shows them in the workbook's order, the line for all sheets last)
        const byName = (l) => [...l.filter((r) => r[0] !== 'All sheets').sort((x, y) => (x[0] < y[0] ? -1 : 1)), ...l.filter((r) => r[0] === 'All sheets')];
        assert.deepEqual(byName(rows), byName(want), `${f}: the table per sheet: ${JSON.stringify(rows)} against ${JSON.stringify(want)}`);
        if (e.none) assert.ok(ready.includes('has no hyperlinks in its cells'), `${f}: no link said: ` + ready.slice(0, 400));
        else assert.ok(/has [\d,]+ hyperlinks: cell links [\d,]+, HYPERLINK formulas [\d,]+, links on shapes, pictures and charts [\d,]+\./.test(ready), `${f}: the links counted: ` + ready.slice(0, 400));
        // the number on each kind is what the copy then takes out (formulas: turned into values and left, by reason;
        // shapes: click and pointing links, chart text included), the same in the sentence above the table
        const said = await pg.$$eval('#hs-kinds label', (l) => l.map((x) => Number((/\(([\d,]+)/.exec(x.textContent) || [, 'NaN'])[1].replace(/,/g, ''))));
        const c0 = e.counts, kinds = [c0.cellLinks, c0.formulas + c0.leftInside + c0.leftNoValue + c0.leftShared + c0.leftArray + c0.leftMetadata + c0.leftOdd, c0.shapeLinks + c0.hoverLinks];
        assert.deepStrictEqual(said, kinds, `${f}: the numbers on the three kinds against the copy's counts`);
        if (!e.none) assert.strictEqual(ready.includes(`cell links ${num(kinds[0])}, HYPERLINK formulas ${num(kinds[1])}, links on shapes, pictures and charts ${num(kinds[2])}.`), true, `${f}: the sentence's numbers: ` + ready.slice(0, 400));
        assert.deepEqual(await pg.$$eval('#hs-kinds input', (l) => l.map((x) => [x.id, x.checked])), [['hs-cells', true], ['hs-formulas', true], ['hs-shapes', true]], `${f}: the three kinds ticked`);
        assert.deepEqual(await pg.$$eval('input[name="hs-look"]', (l) => l.map((x) => [x.id, x.checked])), [['hs-look-keep', true], ['hs-look-plain', false]], `${f}: the look kept by default`);
        if (look === 'plain') await pg.check('#hs-look-plain');
        const [cls, st] = await start(pg);
        assert.ok(/\bok\b/.test(cls), `${f} ${look}: ` + st);
        const l = await links(pg);
        const stem = f.replace(/\.[^.]+$/, ''), ext = path.extname(f);
        const done = (await text(pg, '#status')) + ' ' + (await text(pg, '#output')); // (the note on the original is in the status line)
        filled(done, `${f} ${look}: after Remove hyperlinks`);
        assert.ok(done.includes('Your original file is not changed.'), `${f}: the original said unchanged`);
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], `${f} ${look}: requests while working: ` + reqs.join(' '));
        if (e.none) {
          assert.deepEqual(l, [], `${f}: nothing to take out: no copy, no list`);
          assert.ok(done.includes('was not written: nothing of the kinds chosen was found'), `${f}: said: ` + done.slice(0, 400));
          // (2026-12-21) links only where the page leaves them (SmartArt, a table's column formula): the sentence before
          // and the line after both say the file still has them, with the count of the notes
          const kept = e.counts.leftElse;
          assert.deepStrictEqual([ready.includes(`It still has ${num(kept)} in places this page leaves as they are`), done.includes(`The file still has ${num(kept)};`)], [kept > 0, kept > 0], `${f}: what is left said before and after (${kept}): ` + (ready + ' | ' + done).slice(0, 800));
          await ctx.close();
          continue;
        }
        // links left: the formulas left by rule, and those where the copy's reader does not look (VML, SmartArt, table formulas)
        const left = e.counts.leftInside + e.counts.leftNoValue + e.counts.leftShared + e.counts.leftArray + e.counts.leftMetadata + e.counts.leftOdd + e.counts.vml + e.counts.diagramLinks + e.counts.tableFormulas;
        const name = `${stem}-${left ? 'some-hyperlinks-left' : 'no-hyperlinks'}${ext}`;
        assert.deepEqual(l.map((x) => x[0]), [name, `${stem}-hyperlinks-removed.csv`], `${f} ${look}: the copy's name and the list's`);
        fs.writeFileSync(path.join(tmp, `${stem}.${look}${ext}`), await blobOf(pg, l[0][1]));
        const taken = e.counts.cellLinks + e.counts.formulas + e.counts.shapeLinks + e.counts.hoverLinks;
        assert.ok(done.includes(`links taken out: ${num(taken)}.`) && done.includes(left ? `still has ${num(left)}` : 'no hyperlinks left'), `${f}: the line after: ` + done.slice(0, 600));
        const csv = (await blobOf(pg, l[1][1])).toString('utf8');
        assert.ok(csv.startsWith('﻿Sheet,Cell,Kind,Type,Text shown,Address,Place in this workbook,In the copy'), `${f}: the list's head`);
        assert.equal((csv.match(/,Removed\r\n/g) || []).length + (csv.match(/,"?Left/g) || []).length, csv.trim().split('\r\n').length - 1, `${f}: each line of the list marked`);
        await ctx.close();
        copies++;
      }
    }
    const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, tmp, '--expected', path.join(DEV, 'expected.json')], { encoding: 'utf8', timeout: 600000 });
    assert.equal(j.status, 0, 'check.py on the page\'s copies:\n' + j.stdout + j.stderr);
    assert.ok(new RegExp(`check\\.py: ${copies} copies`).test(j.stdout), 'check.py judged each copy: ' + j.stdout);
    out.push(`${copies} copies made on the page from ${books.length} workbooks (the look kept and plain), saved and judged by check.py: ${j.stdout.trim().split('\n').pop()}`);

    { // the refused files, each in words; one read by the list and refused by Remove hyperlinks; no kind chosen; a file after them
      const [ctx, pg] = await open();
      const sentences = new Set();
      for (const [f, must] of Object.entries(REFUSED)) {
        await choose(pg, D(f));
        const e = await text(pg, '#hs-error');
        assert.ok(e.startsWith(must), `${f}: ` + e);
        filled(e, f);
        sentences.add(e.replace(f, '{file}'));
      }
      await choose(pg, D('r07-utf16.xlsx'));
      let [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && st.includes('r07-utf16.xlsx has a part written in UTF-16, which this page does not change.'), 'r07 Remove hyperlinks: ' + st);
      assert.deepEqual(await links(pg), [], 'r07: no copy');
      await choose(pg, D('k02-keys.xlsx'));
      for (const id of ['#hs-cells', '#hs-formulas', '#hs-shapes']) await pg.uncheck(id);
      [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && st.includes('Choose at least one kind of link'), 'no kind chosen: ' + st);
      await pg.check('#hs-formulas');
      [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), 'formulas only: ' + st);
      const done = await text(pg, '#output');
      assert.ok(done.includes('Cell links left, as cell links were not chosen: 8.'), 'formulas only: the cell links left said: ' + done.slice(0, 800));
      // shapes not chosen, and a chart title the only shape link: the copy's name says links are left, and why
      await choose(pg, D('k08-unlisted.xlsx'));
      await pg.uncheck('#hs-shapes');
      [cls, st] = await start(pg);
      assert.strictEqual(/\bok\b/.test(cls), true, 'k08 without shapes: ' + st);
      assert.deepStrictEqual((await links(pg)).map((x) => x[0]), ['k08-unlisted-some-hyperlinks-left.xlsx', 'k08-unlisted-hyperlinks-removed.csv'], 'k08 without shapes: the copy\'s name');
      const k8 = await text(pg, '#output');
      assert.strictEqual(['still has 3', 'Of those, links in chart text or shown on pointing, which the list of links does not hold: 1.', 'Links in SmartArt graphics, left as they are: 1.', 'Calculated column formulas of tables with HYPERLINK in them, left in the table: 1.'].filter((t) => !k8.includes(t)).length, 0, 'k08 without shapes: the links left said: ' + k8.slice(0, 1200));
      await ctx.close();
      out.push(`${Object.keys(REFUSED).length} files refused on reading in ${sentences.size} different sentences (a cut-off file, a DOCTYPE and a bare compound-file header share «damaged or cut off»), one more refused by Remove hyperlinks; no kind chosen said; one kind alone, the others said as left; shapes not chosen with a chart link alone: the copy named some-hyperlinks-left`);
    }

    { // keyboard: the look changed by the arrow keys, the kinds by the space bar
      const [ctx, pg] = await open();
      await choose(pg, D('k04-look.xlsx'));
      await pg.focus('#hs-look-keep');
      await pg.keyboard.press('ArrowDown');
      assert.equal(await pg.$eval('#hs-look-plain', (x) => x.checked), true, 'the arrow key moves to the second look');
      await pg.focus('#hs-shapes');
      await pg.keyboard.press(' ');
      assert.equal(await pg.$eval('#hs-shapes', (x) => x.checked), false, 'the space bar unticks a kind');
      await ctx.close();
    }

    const spots = [];
    // 1440, 768 and 360 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll; screenshots
    for (const [w, h] of [[1440, 900], [768, 1024], [360, 740]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500 } : { viewport: { width: w, height: h } });
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-1-empty.png`) }); }
      await choose(pg, D('k01-kinds.xlsx'));
      const wide = () => pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => !e.closest('.cx-table') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      const scroll = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after reading`);
      const small = await pg.$$eval('#options label:has(input[type=radio])', (l) => l.map((x) => Math.round(x.getBoundingClientRect().height)).filter((x) => x < 40));
      assert.deepEqual(small, [], `${w} px: look choices under 40 px high`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-2-read.png`) });
      await start(pg);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after Remove hyperlinks`);
      // the table of what changed: its last row inside its box, no scrolling up and down in it (2026-12-20: cut at 420 px on a 360 px phone)
      const cut = await pg.$eval('.hs-done', (box) => { const o = box.getBoundingClientRect(), r = box.querySelector('tbody tr:last-child').getBoundingClientRect(); return { below: Math.round(r.bottom - o.bottom), scroll: box.scrollHeight - box.clientHeight }; });
      assert.strictEqual(cut.below <= 0 && cut.scroll <= 1, true, `${w} px: the last row of What the copy changed cut off: ${JSON.stringify(cut)}`);
      // after the run, the status line and the copy's download button are on the screen
      const pos = await pg.evaluate(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; }; return { h: innerHeight, status: r('#status'), dl: r('#hs-download') }; });
      spots.push(`${w}×${h}: status line ${pos.status[0]}–${pos.status[1]} px, download ${pos.dl[0]}–${pos.dl[1]} px`);
      assert.strictEqual(pos.status[0] >= 0 && pos.dl[1] <= pos.h, true, `${w} px: the status line or the download out of view after the run: ${JSON.stringify(pos)}`);
      assert.strictEqual(await pg.$eval('#hs-download', (a) => a.classList.contains('primary')), true, `${w} px: the copy's download is the main button`);
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-3-done.png`) });
      await choose(pg, D('r03-binary.xlsb'));
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll with a refusal`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-4-error.png`) });
      if (shots) { // a large workbook being read: the counted line and Stop
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', D('heavy/h-big.xlsx'));
        await until(pg, () => /MB$/.test((document.querySelector('#hs-progress') || {}).textContent || '') && !/ 0\.0 of/.test(document.querySelector('#hs-progress').textContent), 'the counted line');
        await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-5-progress.png`) });
        // (Stop itself is tried by the shared heavy-file test, tests/heavy-e2e.cjs with tests/xlsx-hyperstrip-heavy.cjs)
      }
      await ctx.close();
    }
    out.push('1440, 768 and 360 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll, the look choices 40 px high or more, the table of what changed whole, after the run on screen: ' + spots.join(', '));
    results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { hyperstripChecks, hyperstripNodeChecks };

if (require.main === module) { // alone: node tests/xlsx-hyperstrip-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await hyperstripChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
