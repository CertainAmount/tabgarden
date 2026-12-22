// Browser checks for Compare Two Excel Files, on the made-up pairs of research/compare-excel-files/make_samples.py (made
// into a temporary folder). Each pair is compared on the page with the way of matching rows it asks for, saved as CSV,
// and the CSV is held against the answers make_samples.py wrote down (every sheet, row, column and cell line) and judged
// by research/compare-excel-files/check.py (Python, nothing shared with the page). Then: the .xlsx saved, Swap, the
// filters, the refusals, more than two files, Tab order, and 1440, 768 and 360 px. Called from e2e.cjs (sections
// compare-excel-files and compare-excel-files-node), or alone on a built site: node tests/xlsx-compare-e2e.cjs [dist].
// XC_SHOTS=<folder>: screenshots at 1440 and 360 px (before choosing files, the result, a filter, a refusal, a large pair
// being read).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ID = 'compare-excel-files';
const RES = path.join(ROOT, 'research/compare-excel-files');
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./xlsx-compare-samples.cjs');

function compareNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-compare.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-compare.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the start of the sentence each refused sample must get
const REFUSED = {
  'r01-empty.xlsx': 'r01-empty.xlsx is empty (0 bytes).', 'r02-text.xlsx': 'r02-text.xlsx is not an .xlsx, .xlsm, .xltx, .xltm or .xls workbook.',
  'r03-binary.xlsb': 'r03-binary.xlsb is an Excel binary workbook (.xlsb).', 'r04-sheet.ods': 'r04-sheet.ods is an OpenDocument spreadsheet (.ods).',
  'r05-word.xlsx': 'r05-word.xlsx is a Word or PowerPoint file, not a workbook.', 'r06-cut.xlsx': 'r06-cut.xlsx could not be read as a workbook: it is damaged or cut short.',
  'r07-encrypted.xlsx': 'r07-encrypted.xlsx is protected with a password to open.', 'r08-page.xlsx': 'r08-page.xlsx is a web page (HTML), not a workbook.',
};
const KIND = { 'Sheet added': 'sheetAdded', 'Sheet removed': 'sheetRemoved', 'Sheet renamed': 'sheetRenamed', 'Column added': 'colAdded', 'Column removed': 'colRemoved', 'Row added': 'rowAdded', 'Row removed': 'rowRemoved', 'Value changed': 'value', 'Formula changed, same value': 'formula', 'Value and formula changed': 'both', 'Cell added': 'added', 'Cell removed': 'removed', 'Not compared': 'unsure' };
// a CSV of the page as rows of fields (RFC 4180 quotes)
function csvRows(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// a line of the CSV as make_samples.py writes an answer: [sheet, kind, old place, new place]
const tupleOf = (r) => {
  const k = KIND[r[1]];
  const place = (s) => s.replace(/^row /, '').replace(/^column /, '').replace(/,/g, '');
  if (k === 'sheetRenamed') return [r[0], k, r[4], r[5]];
  return [r[0], k, place(r[2]), place(r[3])];
};

async function compareChecks({ browser, base, results, external, errors }) {
  const shots = process.env.XC_SHOTS || null;
  const DEV = samples(!!shots), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xc-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const compared = (pg) => until(pg, () => !!document.querySelector('#xc-result, #xc-error, #xc-need') && !document.querySelector('#xc-progress'), 'the comparison');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await compared(pg); };
  const pick = async (pg, sel, v) => { await pg.selectOption(sel, v); await compared(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const blobText = (pg, href) => pg.evaluate(async (h) => (await fetch(h)).text(), href);
  const blobBytes = async (pg, href) => Buffer.from(await pg.evaluate(async (h) => [...new Uint8Array(await (await fetch(h)).arrayBuffer())], href));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|null|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const csvDir = path.join(tmp, 'csv'); fs.mkdirSync(csvDir);

  try {
    // each pair compared and saved as CSV on the page; held against its answers, then judged by check.py
    let lines = 0;
    for (const [name, x] of Object.entries(EXP)) {
      const [ctx, pg] = await open(); const reqs = [];
      await choose(pg, [D(`${name}-old.xlsx`), D(`${name}-new.xlsx`)]);
      pg.on('request', (r) => reqs.push(r.url()));
      if (x.rows !== 'auto') await pick(pg, '#xc-rows', x.rows);
      if (x.rows === 'key') await pick(pg, '#xc-key', String(x.key));
      const shown = await text(pg, '#options');
      filled(shown, `${name}: the result`);
      assert.equal(await text(pg, '#xc-roles'), `Older: ${name}-old.xlsx · Newer: ${name}-new.xlsx`, `${name}: which file is which`);
      await pg.selectOption('#xc-out', 'csv');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${name}: ` + st);
      const l = await links(pg);
      assert.deepEqual(l.map((y) => y[0]), [`compare-${name}-old-vs-${name}-new.csv`], `${name}: the CSV's name`);
      const csv = (await blobText(pg, l[0][1])).replace(/^\ufeff/, '');
      fs.writeFileSync(path.join(csvDir, `${name}.csv`), csv);
      const rows = csvRows(csv).slice(1);
      const got = rows.map((r) => JSON.stringify(tupleOf(r))).sort(), want = x.entries.map((e) => JSON.stringify(e)).sort();
      assert.deepStrictEqual(got, want, `${name}: the CSV saved on the page against the answers`);
      lines += rows.length;
      // the table on the screen: as many rows as differences, at most 300 (p12: 400, the rest said)
      const drawn = await pg.$$eval('#xc-list tbody tr', (t) => t.map((r) => r.querySelector('.xc-kind').textContent));
      assert.equal(drawn.length, Math.min(rows.length, 300), `${name}: the rows of the table on the page (at most 300)`);
      if (rows.length > 300) assert.equal(await text(pg, '#xc-more'), `${rows.length - 300} more are not shown here; Save differences writes the whole list.`, `${name}: the rows not shown, said`);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], `${name}: requests while working: ` + reqs.join(' '));
      await ctx.close();
    }
    const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, csvDir], { encoding: 'utf8', timeout: 600000 });
    assert.equal(j.status, 0, 'check.py on the CSV files saved on the page:\n' + j.stdout + j.stderr);
    out.push(`${Object.keys(EXP).length} pairs compared and saved as CSV on the page: ${lines} lines, each against its answer, check.py agrees on every cell`);

    { // the .xlsx saved: read back with the engine; Swap turns the files round and back
      const [ctx, pg] = await open();
      await choose(pg, [D('p03-rows-new.xlsx'), D('p03-rows-old.xlsx')]);
      const turned = await pg.$$eval('#xc-list tbody tr .xc-kind', (l) => l.map((x) => x.textContent));
      assert.ok(turned.filter((k) => k === 'Row removed').length === 2, 'the files the wrong way round: the inserted rows read as removed: ' + turned.join(', '));
      await pg.click('#xc-swap');
      await compared(pg);
      assert.equal(await text(pg, '#xc-roles'), 'Older: p03-rows-old.xlsx · Newer: p03-rows-new.xlsx', 'Swap: the roles');
      const kinds = await pg.$$eval('#xc-list tbody tr .xc-kind', (l) => l.map((x) => x.textContent));
      assert.equal(kinds.filter((k) => k === 'Row added').length, 2, 'after Swap: two rows added');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), 'p03 .xlsx: ' + st);
      const l = await links(pg);
      assert.equal(l[0][0], 'compare-p03-rows-old-vs-p03-rows-new.xlsx', 'the .xlsx name');
      const bytes = await blobBytes(pg, l[0][1]);
      const E = await import(path.join(ROOT, 'src/xlsx-compare.js'));
      const back = await E.readBook(new Uint8Array(bytes));
      assert.deepEqual(back.sheets.map((s) => s.name), ['Summary', 'List', 'Not compared'], 'the sheets of the saved .xlsx');
      assert.equal(back.sheets[1].rows.size - 1, kinds.length, 'the .xlsx holds each difference');
      filled(await text(pg, '#output'), 'after Save differences');
      await ctx.close();
      out.push('the files the wrong way round read as rows removed, Swap turns them, the .xlsx read back with each difference');
    }

    { // the filters: a kind left out and one sheet chosen narrow the table; the counts beside them
      const [ctx, pg] = await open();
      await choose(pg, [D('p05-sheets-old.xlsx'), D('p05-sheets-new.xlsx')]);
      const all = await pg.$$eval('#xc-list tbody tr', (t) => t.length);
      const label = await text(pg, 'label:has(#xc-g-sheets)');
      assert.equal(label, 'Sheets added, removed or renamed (4)', 'the count beside a filter');
      await pg.uncheck('#xc-g-sheets');
      await until(pg, (n) => document.querySelectorAll('#xc-list tbody tr').length === n, 'the table narrowed', 120000, all - 4);
      await pg.selectOption('#xc-sheet', 'Hidden');
      await until(pg, () => [...document.querySelectorAll('#xc-list tbody tr td:first-child')].every((x) => x.textContent === 'Hidden') && document.querySelectorAll('#xc-list tbody tr').length === 1, 'one sheet chosen');
      await pg.check('#xc-g-sheets'); await pg.selectOption('#xc-sheet', '');
      await until(pg, (n) => document.querySelectorAll('#xc-list tbody tr').length === n, 'the table whole again', 120000, all);
      const notCompared = await text(pg, '#xc-not');
      assert.ok(/What was not compared/.test(notCompared), 'what was not compared: ' + notCompared.slice(0, 300));
      await ctx.close();
      out.push('filters by kind (with counts) and by sheet narrow the table and give it back');
    }

    { // refusals in words; one file asks for the second; three files are too many; a pair after them is compared
      const [ctx, pg] = await open();
      for (const [f, must] of Object.entries(REFUSED)) {
        await choose(pg, [D(f), D('p10-same-new.xlsx')]);
        const e = await text(pg, '#xc-error');
        assert.ok(e.startsWith(must), `${f}: ` + e);
        filled(e, f);
      }
      await choose(pg, [D('p10-same-old.xlsx')]);
      assert.ok((await text(pg, '#xc-need')).startsWith('p10-same-old.xlsx is the older version.'), 'one file: asks for the second');
      await pg.setInputFiles('#file', [D('p01-values-old.xlsx'), D('p01-values-new.xlsx')]);
      await until(pg, () => !!document.querySelector('#xc-error'), 'three files');
      assert.ok((await text(pg, '#xc-error')).startsWith('Choose two workbooks: 3 are in the list.'), 'three files: said');
      await choose(pg, [D('p10-same-old.xlsx'), D('p10-same-new.xlsx')]);
      assert.equal(await text(pg, '#xc-ready'), 'Compared 1 pair of sheets. No difference in values or formulas.', 'a pair after the refusals');
      await ctx.close();
      out.push(`${Object.keys(REFUSED).length} refused files, each its own sentence; one file asks for the second, three are too many; a pair after them compared`);
    }

    { // keyboard: from Swap, Tab goes through the settings in their order
      const [ctx, pg] = await open();
      await choose(pg, [D('p07-keys-old.xlsx'), D('p07-keys-new.xlsx')]);
      await pick(pg, '#xc-rows', 'key');
      await pg.focus('#xc-swap');
      const order = [];
      for (let k = 0; k < 6; k++) { order.push(await pg.evaluate(() => document.activeElement.id)); await pg.keyboard.press('Tab'); }
      assert.deepStrictEqual(order.slice(0, 4), ['xc-swap', 'xc-rows', 'xc-key', 'xc-out'], 'Tab order: ' + order.join(' '));
      await ctx.close();
    }

    // 1440, 768 and 360 px: nothing wider than the screen outside the scrolling table, no sideways page scroll; screenshots
    for (const [w, h] of [[1440, 900], [768, 1024], [360, 740]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500 } : { viewport: { width: w, height: h } });
      const shot = async (n) => { if (shots && w !== 768) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-${n}.png`) }); } };
      await shot('1-empty');
      await choose(pg, [D('p03-rows-old.xlsx'), D('p03-rows-new.xlsx')]);
      const wide = () => pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => !e.closest('.xc-table, .xc-not-table') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      const scroll = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after comparing`);
      const small = await pg.$$eval('#options select, #xc-swap', (l) => l.map((x) => Math.round(x.getBoundingClientRect().height)).filter((x) => x < 32));
      assert.deepEqual(small, [], `${w} px: settings under 32 px high`);
      // a select shows its whole choice (checklist 13), and «Scroll sideways» only when the table is wider than its box
      const cut = await pg.$$eval('#options select', (l) => l.filter((x) => { const t = x.options[x.selectedIndex].text, m = document.createElement('span'); m.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:' + getComputedStyle(x).font; m.textContent = t; document.body.append(m); const need = m.getBoundingClientRect().width; m.remove(); return need > x.clientWidth - 24; }).map((x) => x.id));
      assert.deepEqual(cut, [], `${w} px: a select too narrow for its choice`);
      const hint = await pg.evaluate(() => { const t = document.querySelector('.xc-table'); return [document.getElementById('xc-scroll').hidden, t.scrollWidth > t.clientWidth + 1]; });
      assert.equal(hint[0], !hint[1], `${w} px: «Scroll sideways» shown when and only when the table is wider than its box (${hint})`);
      if (w === 360) assert.equal(hint[0], true, '360 px: the rows are stacked, nothing to scroll sideways');
      { // the order on the screen: which file is which, the settings, the total, the sheets, the filters, the table, what was not compared
        const at = await pg.evaluate(() => Object.fromEntries(['xc-roles', 'xc-rows', 'xc-ready', 'xc-sheets', 'xc-list', 'xc-not'].map((id) => [id, Math.round(document.getElementById(id).getBoundingClientRect().top)])));
        assert.deepStrictEqual(Object.keys(at).sort((a, b) => at[a] - at[b]), ['xc-roles', 'xc-rows', 'xc-ready', 'xc-sheets', 'xc-list', 'xc-not'], `${w} px: the order of the result: ` + JSON.stringify(at));
        const gap = await pg.evaluate(() => document.getElementById('run').getBoundingClientRect().top - document.getElementById('options').getBoundingClientRect().bottom);
        assert.ok(gap >= 0, `${w} px: Save differences over the result (${gap} px)`);
      }
      await shot('2-result');
      await pg.uncheck('#xc-g-values');
      await shot('3-filtered');
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll`);
      await choose(pg, [D('r07-encrypted.xlsx'), D('p03-rows-new.xlsx')]);
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll with a refusal`);
      { // the files' last changes, when the second chosen was changed before the first: two different times, never one day twice
        const hint = await pg.$eval('#xc-order-hint', (e) => e.textContent).catch(() => null);
        if (hint) { const m = /was last changed on (.+), before .+ \((.+)\)\. If /.exec(hint); assert.ok(m && m[1] !== m[2], `${w} px: the two times told apart: ${hint}`); }
      }
      await shot('4-refused');
      if (shots) { // a large pair being read: the counted line and Stop
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', [D('heavy/h-big-old.xlsx'), D('heavy/h-big-new.xlsx')]);
        await until(pg, () => / MB$/.test((document.querySelector('#xc-progress') || {}).textContent || '') && !/ 0\.0 of/.test(document.querySelector('#xc-progress').textContent), 'the counted line');
        await shot('5-progress');
        // the page is closed below, the work with it (Stop itself is tried by the shared heavy-file test, tests/heavy-e2e.cjs
        // with tests/xlsx-compare-heavy.cjs)
      }
      await ctx.close();
    }
    out.push('1440, 768 and 360 px: nothing wider than the screen outside the scrolling tables, no sideways page scroll, settings 32 px high or more, the result in its order above Save differences');
    results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { compareChecks, compareNodeChecks };

if (require.main === module) { // alone: node tests/xlsx-compare-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await compareChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'requests outside the site');
      assert.deepEqual(errors, [], 'page errors');
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
