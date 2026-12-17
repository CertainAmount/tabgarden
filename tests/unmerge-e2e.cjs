// Browser checks for Unmerge Cells and Fill, on the made-up workbooks of research/unmerge-cells-and-fill/make_samples.py
// (made into a temporary folder). The workbook the page saves is read back here and judged by
// research/unmerge-cells-and-fill/check.py (Python's zipfile and xml.etree, nothing shared with the page): no range left,
// each covered cell filled from its top-left cell or kept, every other cell and part as it was, and the counts the page
// said. Called from e2e.cjs (sections unmerge-cells-and-fill and unmerge-cells-and-fill-node), or alone on a built site:
// node tests/unmerge-e2e.cjs [dist folder]   (UM_SHOTS=<folder>: screenshots at 360 and 1440 px there)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/unmerge-cells-and-fill');
const XLS = path.join(ROOT, '..', 'improve/data/2026-12-02-xls-xlsx/dev/x01-values.xls');
const ID = 'unmerge-cells-and-fill';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./unmerge-samples.cjs');

function unmergeNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'unmerge-cells.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/unmerge-cells.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function unmergeChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-um-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    // file pickers: one listener added before the page loads, pickers queued (the race written at pickers() in tests/e2e.cjs)
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pk.next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, pk]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#um-chosen, #um-error'), 'the sheets');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  // the engine's counts in Node for the same inputs (research/unmerge-cells-and-fill/run.mjs), for check.py's count check
  execFileSync(process.execPath, [path.join(RES, 'run.mjs'), DEV, path.join(tmp, 'node')], { stdio: 'ignore' });
  const COUNTS = JSON.parse(fs.readFileSync(path.join(tmp, 'node', 'counts.json'), 'utf8'));
  const judge = (files) => { // files: { '<name>.<mode>.xlsx': bytes }
    const d = fs.mkdtempSync(path.join(tmp, 'j-'));
    const c = {};
    for (const [name, bytes] of Object.entries(files)) { fs.writeFileSync(path.join(d, name), bytes); c[name] = COUNTS[name]; }
    fs.writeFileSync(path.join(d, 'counts.json'), JSON.stringify(c));
    return spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, d], { encoding: 'utf8', timeout: 600000 });
  };

  try {
  { // two files at once, down only: the sheets' lines, the notes before Start; the ZIP and both workbooks; check.py on them;
    // the tables before and after; no request while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', [D('basic.xlsx'), D('protected.xlsx')]); await ready(pg);
    const t = await optsText(pg);
    filled(t, 'the sheets');
    for (const must of ['Sheets of basic.xlsx', 'Sales: 8 merged ranges (6 down, 1 across, 1 block) covering 21 cells besides their top-left cells; largest A3:A6 (4 cells); first A1:C1, A3:A6, D3:D6',
      'Plain: no merged cells', 'protected.xlsx, sheet “Locked” is protected; the ranges are unmerged anyway and the protection stays as it was.', 'protected.xlsx, sheet “Locked”: merged ranges that overlap a PivotTable: 1 merged range;', 'protected.xlsx, sheet “Locked”: merged ranges that overlap a table: 1 merged range;'])
      assert.ok(t.includes(must), 'the sheets: missing ' + must + ' in ' + t.slice(0, 4000));
    await pg.check('#um-mode-down');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['workbooks-unmerged.zip', 'basic-unmerged.xlsx', 'protected-unmerged.xlsx'], 'a ZIP and the two workbooks');
    const got = { 'basic.down.xlsx': await blobOf(pg, l[1][1]), 'protected.down.xlsx': await blobOf(pg, l[2][1]) };
    const j = judge(got);
    assert.equal(j.status, 0, 'check.py on the page’s workbooks:\n' + j.stdout + j.stderr);
    const s = await said(pg);
    filled(s, 'after Start');
    const n = COUNTS['basic.down.xlsx'].sheets.reduce((a, x) => a + (x.counts ? x.counts.filled : 0), 0);
    assert.ok(s.includes(`basic-unmerged.xlsx: 10 merged ranges unmerged on 2 sheets, ${n} cells filled.`), 'the line of basic: ' + s.slice(0, 3000));
    assert.ok(s.includes('the protection is in the new file as it was'), 'protection said after');
    const after = await pg.$$eval('#um-after tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((e) => e.textContent)));
    const before = await pg.$$eval('#um-before tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((e) => e.textContent)));
    assert.deepEqual(before.slice(2, 5).map((r) => r[0]), ['North', '', ''], 'before: the value in the top-left cell only: ' + JSON.stringify(before));
    assert.deepEqual(after.slice(2, 5).map((r) => r[0]), ['North', 'North', 'North'], 'after: filled down, read back from the new file: ' + JSON.stringify(after));
    assert.deepEqual(after[0].slice(0, 3), [before[0][0], '', ''], 'after, down only: the title merged across is not filled across');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`two files, down only: the sheets’ lines and notes; a ZIP and 2 workbooks; check.py: ${j.stdout.trim().split('\n').pop()}; the tables before and after`);
  }
  { // every cell, CSV: the formulas sheet (a kept value, a formula without its result), one CSV per sheet
    const [ctx, pg] = await open();
    await choose(pg, [D('formulas.xlsx')]);
    await pg.check('#um-out-csv');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.ok(l.length >= 1 && l.every((x) => /\.csv$|\.zip$/.test(x[0])), 'CSV files: ' + JSON.stringify(l.map((x) => x[0])));
    const csv = (await blobOf(pg, l.find((x) => /\.csv$/.test(x[0]))[1])).toString('utf8');
    assert.ok(csv.startsWith('﻿'), 'the CSV has a byte order mark');
    const s = await said(pg);
    assert.ok(s.includes('Sheet “Formulas”: cells inside a range that already held a value or a formula, kept and not written over: 1 cell.'), 'a kept cell said: ' + s.slice(0, 3000));
    assert.ok(s.includes('Sheet “Formulas”: merged ranges whose top-left cell holds a formula saved without its result: 1 merged range; the cells they covered were left empty (1 cell).'), 'a formula without its result said: ' + s.slice(0, 3000));
    await ctx.close();
    out.push('every cell, CSV: one CSV per sheet with a byte order mark; the kept cell and the formula without its result said');
  }
  { // refusals: an .xls, a ZIP over 20,000 parts; then a good file in the same tab
    const big = path.join(tmp, 'entries.xlsx');
    execFileSync('python3', ['-I', '-c', `import zipfile,sys
src=zipfile.ZipFile(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED)
for i in src.infolist(): z.writestr(i, src.read(i.filename))
for k in range(20001-len(src.infolist())): z.writestr('customXml/x%d.xml'%k,'<a/>')
z.close()`, D('basic.xlsx'), big], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    await choose(pg, [big]);
    const e = await pg.$eval('#um-error', (x) => x.textContent);
    assert.equal(e, 'entries.xlsx holds more than 20,000 parts, more than this page reads in one file.', 'over the parts limit: ' + e);
    await choose(pg, [XLS]);
    assert.ok((await pg.$eval('#um-error', (x) => x.textContent)).startsWith('x01-values.xls is an Excel 97–2003 workbook (.xls); this page changes .xlsx and .xlsm files.'), '.xls said');
    await pg.setInputFiles('#file', D('basic.xlsx')); await ready(pg);
    assert.ok((await optsText(pg)).includes('Sales: 8 merged ranges'), 'after refused files the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm or \.xls file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (x) => x.textContent)), 'other types skipped in words');
    await ctx.close();
    out.push('refused in words: 20,001 parts (the limit said), an .xls; the next file read in the same tab; other types skipped');
  }
  { // keyboard only: picker, a sheet box, the mode radios (arrow keys), Save as, Start, the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('basic.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'um-mode-all'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName)); }
    assert.ok(tabs < 40 && seen.some((x) => /^um-s-/.test(x)), 'keyboard: sheet boxes and the first mode: ' + seen.join(','));
    await pg.keyboard.press('ArrowDown');
    assert.equal(await pg.evaluate(() => document.querySelector('input[name="um-mode"]:checked').value), 'down', 'keyboard: arrow picks the next mode');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'um-out-xlsx'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: Save as not reached');
    await pg.keyboard.press('ArrowDown');
    assert.equal(await pg.evaluate(() => document.querySelector('input[name="um-out"]:checked').value), 'csv', 'keyboard: arrow picks CSV under Save as');
    await pg.keyboard.press('ArrowUp');
    assert.equal(await pg.evaluate(() => document.querySelector('input[name="um-out"]:checked').value), 'xlsx', 'keyboard: arrow picks the workbook again');
    tabs = 0; while (tabs++ < 20 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 20, 'keyboard: Start not reached');
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, a sheet box, the modes by arrow keys, Save as, Start, download');
  }
  { // 360, 320 and 1440 px: no sideways page scroll with the sheets and after the run; targets of 48 px; screenshots
    const shots = process.env.UM_SHOTS || null;
    // (2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드": with a mouse on a wide screen, the query of style.css read
    // back from the page, choices and round buttons are 40 px, so 39.5 there; 48 / 47.5 with touch, also at 1440 px)
    const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
    for (const [w, h, touch] of [[360, 740, true], [320, 640, true], [1440, 900, false], [1440, 900, true]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h }, hasTouch: touch });
      await choose(pg, [D('basic.xlsx'), D('prefixed.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      const at0 = `${w} px${touch && w >= 1000 ? ' touch' : ''}`;
      assert.equal(await m(), 0, `${at0} with the sheets`);
      const q = await pg.evaluate((MQ) => ({ fine: matchMedia(MQ).matches, sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))] }), MQ);
      assert.deepEqual(q.sheetMq, [MQ], `${at0}: style.css has its mouse-and-wide-screen rules under the query tried here`);
      assert.equal(q.fine, w >= 1000 && !touch, `${at0}: the mouse-and-wide-screen query ${w >= 1000 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
      const lim = q.fine ? 39.5 : 47.5;
      const small = await pg.$$eval('.options[data-tool="unmerge-cells-and-fill"] label:has(input[type=radio]), .options[data-tool="unmerge-cells-and-fill"] label:has(input[type=checkbox])', (l, lim) => l.map((x) => [x.textContent.slice(0, 30), Math.round(x.getBoundingClientRect().height)]).filter((x) => x[1] < lim + 0.5), lim);
      assert.deepEqual(small, [], `${at0}: choices under ${lim + 0.5} px high`);
      // the round buttons themselves too (the shared touch-target check counts a radio's own box, not its label's)
      const smallRadios = await pg.$$eval('.options[data-tool="unmerge-cells-and-fill"] input[type=radio]', (l, lim) => l.filter((x) => x.checkVisibility()).map((x) => { const r = x.getBoundingClientRect(); return [x.id || x.value, Math.round(r.width), Math.round(r.height)]; }).filter((x) => x[1] < lim || x[2] < lim), lim);
      assert.deepEqual(smallRadios, [], `${at0}: round buttons under ${lim + 0.5} px`);
      if (touch && w >= 1000) { await ctx.close(); continue; } // (the 1440 touch context: sizes only, before any whole-page screenshot, which drops Playwright's touch emulation)
      // each box of choices: its rows one under the other, none cut short, the legend above the first row (review
      // 2026-12-12: at 360 px the rows of basic.xlsx's four sheets, two with merged ranges, one without and a chart sheet,
      // ran into each other and the legend sat on the first row)
      // looked at twice: as drawn, then after a whole-page screenshot (the second layout gave the box a fixed height, the
      // shared .options .hint flex-basis: 100% then became that height and the boxed rows were squeezed: the review's picture)
      const layOf = () => pg.evaluate(() => [...document.querySelectorAll('.options[data-tool="unmerge-cells-and-fill"] fieldset')].map((f) => {
        const lg = f.querySelector(':scope > legend'), rows = [...f.children].filter((x) => x !== lg && x.checkVisibility()), r = rows.map((x) => x.getBoundingClientRect()), bad = [];
        if (lg && r.length && lg.getBoundingClientRect().bottom > r[0].top + 0.5) bad.push('the legend over row 1');
        for (let k = 1; k < r.length; k++) if (r[k - 1].bottom > r[k].top + 0.5) bad.push(`row ${k} over row ${k + 1} (${Math.round(r[k - 1].bottom)} > ${Math.round(r[k].top)})`);
        rows.forEach((x, k) => { if (x.scrollHeight > x.clientHeight + 1) bad.push(`row ${k + 1} cut (${x.scrollHeight} > ${x.clientHeight})`); });
        return [lg ? lg.textContent : '', rows.length, bad];
      }));
      // no choice's words cut: every select in the box as wide as its longest choice needs (measured on a copy without the
      // width limits: a closed select cuts its text with no scroll width to show it) and every label as wide as its words
      // (Save as was a select whose longer choice needs 340 px, cut to 294 at 360 px; 2026-12-12)
      const cut = await pg.evaluate(() => { const o = document.querySelector('.options[data-tool="unmerge-cells-and-fill"]'), bad = [];
        for (const s of o.querySelectorAll('select')) { if (!s.checkVisibility()) continue; const c = s.cloneNode(true); c.removeAttribute('id'); c.style.cssText = 'position:absolute;left:0;top:0;max-width:none;min-width:0;width:auto;visibility:hidden'; o.append(c); const need = c.getBoundingClientRect().width; c.remove(); if (need > s.getBoundingClientRect().width + 0.5) bad.push(`select ${s.id} ${Math.round(s.getBoundingClientRect().width)} px for ${Math.round(need)}`); }
        for (const l of o.querySelectorAll('label, legend')) { if (!l.checkVisibility()) continue; if (l.scrollWidth > l.clientWidth + 1 || l.getBoundingClientRect().right > o.getBoundingClientRect().right + 0.5) bad.push(`${l.tagName.toLowerCase()} "${l.textContent.trim().slice(0, 30)}" ${l.scrollWidth} > ${l.clientWidth}`); }
        return [bad, o.querySelectorAll('input[name="um-out"]').length]; });
      assert.deepEqual(cut[0], [], `${w} px: a choice's words cut`);
      assert.equal(cut[1], 2, `${w} px: Save as has its two choices`);
      for (const tall of [false, true]) {
        if (tall) await pg.screenshot({ fullPage: true });
        const lay = await layOf(), at = `${w} px${tall ? ', after a whole-page screenshot' : ''}`;
        assert.ok(lay.some(([t, n]) => /basic\.xlsx/.test(t) && n === 4), `${at}: the box of basic.xlsx's 4 sheets: ` + JSON.stringify(lay.map((x) => x.slice(0, 2))));
        assert.deepEqual(lay.filter((x) => x[2].length), [], `${at}: rows of a box of choices over each other or cut`);
      }
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-options.png`) }); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      // (the page shows or hides the line in the frame after the tables are drawn: two frames waited, so this reads its answer)
      await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const [wide, hintShown] = await pg.evaluate(() => [[...document.querySelectorAll('#um-before, #um-after')].some((t) => t.scrollWidth > t.clientWidth + 1), !document.getElementById('um-scroll').hidden]);
      assert.equal(hintShown, wide, `${w} px: the sideways-scroll line shown exactly when a table is wider than its box`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-result.png`) }); // the tool box only: a whole page is too long to read
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: no sideways page scroll with the sheets and the result; choices and their round buttons 48 px or more (40 px or more with a mouse at 1440 px, 48 at 1440 px with touch); no choice\'s words cut (selects and labels); the rows of each box of choices apart, none cut, the legend above them');
  }
  { // Only these columns: the lines counted again as it is typed (the files not read again), refusals in words with the
    // files kept, two files with the same columns, check.py on what the page saves, the ranges left merged named; a sheet
    // of 30,000 ranges typed into fast; 360 and 1440 px; axe with the sentence under the box and with a result
    const CD = path.join(tmp, 'cols-dev');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), CD, '--cols'], { stdio: 'ignore' });
    fs.copyFileSync(D('basic.xlsx'), path.join(CD, 'basic.xlsx'));
    execFileSync(process.execPath, [path.join(RES, 'run.mjs'), CD, path.join(tmp, 'cols-node'), 'all', 'A:A'], { stdio: 'ignore' });
    const CC = JSON.parse(fs.readFileSync(path.join(tmp, 'cols-node', 'counts.json'), 'utf8'));
    const C = (f) => path.join(CD, f);
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', [C('columns.xlsx'), C('basic.xlsx')]); await ready(pg);
    // a progress line is drawn whenever a file is read: typing columns must draw none
    await pg.evaluate(() => { window.__umProgress = 0; new MutationObserver(() => { if (document.getElementById('um-progress')) window.__umProgress++; }).observe(document.getElementById('options'), { childList: true, subtree: true }); });
    const line = (pg, d, s) => pg.$eval(`#um-l-${d}-${s}`, (e) => e.textContent);
    const typeCols = async (t) => { await pg.fill('#um-cols', t); await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); };
    const chosenText = () => pg.$eval('#um-chosen', (e) => [e.className, e.textContent]);
    assert.ok((await line(pg, 0, 0)).startsWith('Report: 8 merged ranges') && !(await line(pg, 0, 0)).includes('in columns'), 'Report, before columns: ' + await line(pg, 0, 0));
    const label = await pg.$eval('label[for="um-cols"]', (e) => e.textContent);
    assert.equal(label, 'Only these columns (optional, such as A:C or B, D)', 'the label of the box: ' + label);
    assert.ok((await pg.$eval('#um-cols-hint', (e) => e.textContent)).includes('The same columns apply to every ticked sheet of every file.'), 'the same columns for every sheet and file, said');
    await typeCols('A:A');
    // with columns, each sheet's line is the short one (review 2026-12-17: four lines a sheet at 360 px)
    assert.equal(await line(pg, 0, 0), 'Report: 1 of 8 merged ranges to unmerge (A3:A5); 7 to stay merged', 'Report, A:A: ' + await line(pg, 0, 0));
    assert.equal(await line(pg, 0, 1), 'Second: 1 of 2 merged ranges to unmerge (A3:A5); 1 to stay merged', 'Second, the same refs on another sheet, A:A: ' + await line(pg, 0, 1));
    assert.equal(await line(pg, 0, 2), 'Prefixed: 0 of 3 merged ranges to unmerge; 3 to stay merged', 'Prefixed, none inside, A:A: ' + await line(pg, 0, 2));
    assert.equal(await line(pg, 1, 0), 'Sales: 3 of 8 merged ranges to unmerge (A3:A6, A7:A9, A10:A13); 5 to stay merged', 'basic.xlsx, the second file: the same columns: ' + await line(pg, 1, 0));
    // (Report, Second, Prefixed, Odd, Far of columns.xlsx and Sales, Second of basic.xlsx, all ticked; A:A: 1+1+0+1+0+3+2 = 8 inside)
    const [ccls, ctext] = await chosenText();
    assert.ok(/hint/.test(ccls) && ctext === '7 sheets chosen: 8 merged ranges wholly inside column A to unmerge; 18 to stay merged.', 'the line before Start, A:A: ' + ctext);
    await typeCols('c:a');
    assert.equal(await line(pg, 0, 0), 'Report: 3 of 8 merged ranges to unmerge (A3:A5, B3:C3, A10:B10); 5 to stay merged', 'c:a is A:C (A3:A5, B3:C3, A10:B10): ' + await line(pg, 0, 0));
    assert.ok((await chosenText())[1].includes(' wholly inside columns A:C to unmerge;'), 'more than one column: columns A:C');
    // refused in words, the files kept
    for (const [t, want] of [['A1', '“A1” is not a column or a span of columns. Write column letters, such as A:C or B, D.'], ['B, XFE', '“XFE” goes past column XFD, the last column of an Excel sheet.'], ['1:3', '“1:3” is not a column or a span of columns. Write column letters, such as A:C or B, D.']]) {
      await typeCols(t);
      const [shown, text, inv, desc] = await pg.$eval('#um-cols-error', (e) => [!e.hidden, e.textContent, document.getElementById('um-cols').getAttribute('aria-invalid'), document.getElementById('um-cols').getAttribute('aria-describedby')]);
      assert.deepEqual([shown, text, inv, desc], [true, want, 'true', 'um-cols-hint um-cols-error'], `${t}: the sentence under the box`);
      assert.deepEqual(await chosenText(), ['cx-err', 'Fix the columns above, or clear them to unmerge every range on the ticked sheets.'], `${t}: the line before Start`);
      const [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && st.includes(want), `${t}: Start says why: ` + st);
      assert.deepEqual(await links(pg), [], `${t}: no file made`);
      assert.ok((await line(pg, 0, 0)).startsWith('Report: 8 merged ranges'), `${t}: the files are still there`);
    }
    await typeCols('AA');
    assert.equal(await pg.$eval('#um-cols-error', (e) => e.hidden), true, 'AA reads: no sentence under the box');
    const none = 'No merged range on the ticked sheets lies wholly inside column AA, so there is nothing to unmerge. Change the columns, or clear them to unmerge every range.';
    assert.deepEqual(await chosenText(), ['cx-err', none], 'AA: nothing inside, said before Start');
    { const [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && st.includes(none), 'AA: Start says nothing was unmerged: ' + st); assert.deepEqual(await links(pg), [], 'AA: no file "fixed"'); }
    assert.equal(await pg.evaluate(() => window.__umProgress), 0, 'typing columns read no file again (no progress line drawn): A:A, c:a, three refused, AA');
    // E: a range inside on columns.xlsx (E3:E5), none on basic.xlsx's ticked sheets: that file left out, no new file for it
    await typeCols('E');
    { const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
      assert.deepEqual((await links(pg)).map((x) => x[0]), ['columns-unmerged.xlsx'], 'E: one new file, for columns.xlsx only');
      const t = await said(pg);
      assert.ok(t.includes('basic.xlsx: no merged range of its ticked sheets lies wholly inside column E, so it was left out and no new file was made for it.') && t.includes('columns-unmerged.xlsx: 1 merged range unmerged on 1 sheet,'), 'E: the file left out said: ' + t.slice(0, 3000)); }
    // clearing the box is every range again (Start drew a progress line while saving: counted from here)
    await pg.evaluate(() => { window.__umProgress = 0; });
    await typeCols('');
    assert.deepEqual(await chosenText(), ['hint', '7 sheets chosen, 26 merged ranges to unmerge.'], 'empty: every range');
    // A:A on both files: what the page saves, judged by check.py with the same columns; the ranges left merged named
    await typeCols('A:A');
    assert.equal(await pg.evaluate(() => window.__umProgress), 0, 'typing columns read no file again (no progress line drawn): empty, A:A');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['workbooks-unmerged.zip', 'columns-unmerged.xlsx', 'basic-unmerged.xlsx'], 'a ZIP and the two workbooks');
    const d = fs.mkdtempSync(path.join(tmp, 'jc-'));
    fs.writeFileSync(path.join(d, 'columns.all.c0.xlsx'), await blobOf(pg, l[1][1])); fs.writeFileSync(path.join(d, 'basic.all.c0.xlsx'), await blobOf(pg, l[2][1]));
    fs.writeFileSync(path.join(d, 'counts.json'), JSON.stringify({ 'columns.all.c0.xlsx': CC['columns.all.c0.xlsx'], 'basic.all.c0.xlsx': CC['basic.all.c0.xlsx'] }));
    const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), CD, d], { encoding: 'utf8', timeout: 600000 });
    assert.equal(j.status, 0, 'check.py on the page’s workbooks with columns A:A:\n' + j.stdout + j.stderr);
    // the page's file holds the parts of the Node engine's, unpacked (the browser's deflate writes other compressed bytes)
    for (const f of ['columns.all.c0.xlsx', 'basic.all.c0.xlsx']) {
      const same = spawnSync('python3', ['-I', '-c', 'import zipfile,sys\na,b=zipfile.ZipFile(sys.argv[1]),zipfile.ZipFile(sys.argv[2])\nsys.exit(0 if a.namelist()==b.namelist() and all(a.read(n)==b.read(n) for n in a.namelist()) else 1)', path.join(d, f), path.join(tmp, 'cols-node', f)], { encoding: 'utf8' });
      assert.equal(same.status, 0, `${f}: the page's parts are the Node engine's: ${same.stderr}`);
    }
    const s = await said(pg);
    filled(s, 'after Start with columns');
    for (const must of ['columns-unmerged.xlsx: 3 merged ranges unmerged on 3 sheets,', 'basic-unmerged.xlsx: 5 merged ranges unmerged on 2 sheets,',
      'columns.xlsx, sheet “Report”: 7 merged ranges left merged, not wholly inside column A: A1:F1, B3:C3, D3:D5, E3:E5, F3:F5 and 2 more.',
      'columns.xlsx, sheet “Second”: 1 merged range left merged, not wholly inside column A: A1:F1.',
      'columns.xlsx, sheet “Far”: 1 merged range left merged, not wholly inside column A: H1:I1.',
      'columns.xlsx, sheet “Odd”: entries in the list of merged ranges that were not a cell range: 1 entry; they were left in the list as they were.'])
      assert.ok(s.includes(must), 'after Start with columns: missing ' + must + ' in ' + s.slice(0, 4000));
    // the entries that are not a range said once after Start, not again in the words of before Start (review 2026-12-17)
    assert.equal(s.split('columns.xlsx, sheet “Odd”: entries in the list of merged ranges').length - 1, 1, 'after Start: the entries that are not a range said once: ' + s.slice(0, 4000));
    const after = await pg.$$eval('#um-after tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((e) => e.textContent)));
    // (the tables start a row above the first range unmerged, A3:A5; the title stays merged, as check.py read above)
    assert.deepEqual(after.slice(0, 4).map((r) => r[0]), ['Region', 'North', 'North', 'North'], 'after: A3:A5 filled down: ' + JSON.stringify(after));
    assert.deepEqual(after[1].slice(1, 3), ['Elm & Co', ''], 'after: B3:C3 reaches past A:A, C3 not filled: ' + JSON.stringify(after));
    // other columns typed after a result: the result made with A:A goes
    await typeCols('B');
    assert.deepEqual([await links(pg), (await pg.$eval('#output', (e) => e.textContent)).trim()], [[], ''], 'results of other columns taken away when the columns change');
    await ctx.close();
    out.push(`only these columns: lines counted again as typed (no file read again), A:A and c:a, refusals of A1, XFE and 1:3 with the files kept, AA nothing inside and no file, two files with the same columns: check.py ${j.stdout.trim().split('\n').pop()}, the same parts as Node, the ranges left merged named, the title not filled`);
  }
  { // a sheet of 30,000 ranges: typing fast into the columns box, no task of the page longer than 200 ms
    const BD = path.join(tmp, 'cols-big');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), BD, '--big', '60000', '30000'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', path.join(BD, 'big-60000-30000.xlsx')); await ready(pg);
    await pg.evaluate(() => { window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: 'longtask' }); });
    await pg.click('#um-cols');
    await pg.keyboard.type('A:C, E, b:f, A', { delay: 0 });
    await until(pg, () => /: 30,000 of 30,000 merged ranges to unmerge \([^;]* and 29,997 more\)$/.test(document.getElementById('um-l-0-0').textContent), 'the line for A:F over 30,000 ranges', 30000);
    for (let k = 0; k < 14; k++) await pg.keyboard.press('Backspace');
    await pg.keyboard.type('B', { delay: 0 });
    await until(pg, () => /: 0 of 30,000 merged ranges to unmerge; 30,000 to stay merged$/.test(document.getElementById('um-l-0-0').textContent), 'the line for B over 30,000 ranges', 30000);
    const long = await pg.evaluate(() => window.__long);
    assert.ok(long.every((x) => x < 200), 'typing columns over 30,000 ranges: tasks of the page in ms: ' + long.join(', '));
    // while saving, the choices are locked and a change draws nothing again: the progress line and Stop stay (review
    // 2026-12-17: a round button or a sheet's box changed then took them away). A:F: all 30,000 ranges unmerged.
    await pg.fill('#um-cols', 'A:F');
    await until(pg, () => /: 30,000 of 30,000 merged ranges to unmerge/.test(document.getElementById('um-l-0-0').textContent), 'the line for A:F', 30000);
    await pg.click('#run');
    await until(pg, () => !!document.getElementById('um-progress'), 'the progress line of saving', 60000);
    const during = await pg.evaluate(() => {
      if (!document.getElementById('um-progress')) return 'saved before the check';
      const open = [...document.querySelectorAll('#options input')].filter((x) => !x.disabled).map((x) => x.id);
      for (const [q, set] of [['#um-mode-down', (x) => { x.checked = true; }], ['#um-out-csv', (x) => { x.checked = true; }], ['.um-sheets input[type=checkbox]', (x) => { x.checked = !x.checked; }]]) {
        const x = document.querySelector(q); set(x); x.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return { open, progress: !!document.getElementById('um-progress'), stop: !!document.getElementById('um-stop') };
    });
    assert.deepEqual(during, { open: [], progress: true, stop: true }, 'while saving: every choice locked, and changes draw nothing again (the progress line and Stop stay): ' + JSON.stringify(during));
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
    assert.equal(await pg.evaluate(() => [...document.querySelectorAll('#options input')].filter((x) => x.disabled).length), 0, 'after saving: the choices given back');
    await ctx.close();
    out.push(`only these columns, 30,000 ranges: typed fast, the line follows; ${long.length ? `longest task ${Math.max(...long)} ms (none 200 or over)` : 'no task of 50 ms or more'}; while saving the choices locked and the progress line and Stop kept through changes`);
  }
  { // 360 and 1440 px with columns typed and ranges left merged: no sideways scroll, the box tall enough; axe light and dark
    // with the sentence under the box and with a result; screenshots (UM_SHOTS)
    const shots = process.env.UM_SHOTS || null;
    const CD = path.join(tmp, 'cols-dev');
    for (const [w, h] of [[360, 740], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [path.join(CD, 'columns.xlsx')]);
      // each sheet's box keeps its 22 px beside its long line (before columns are typed) (review 2026-12-17: 13 px wide at 360 px; the shared
      // .options label.cx-check rule)
      const ticks = await pg.$$eval('.um-sheets input[type=checkbox]', (l) => l.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
      assert.ok(ticks.length === 5 && ticks.every(([a, b]) => a >= 21.5 && Math.abs(a - b) < 0.5), `${w} px: the sheets' boxes ${JSON.stringify(ticks)}`);
      await pg.fill('#um-cols', 'A:A');
      await until(pg, () => /wholly inside column A to unmerge/.test(document.getElementById('um-chosen').textContent), 'the line before Start with A:A', 30000);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with columns typed`);
      // the box and its label both targets of 48 px (40 with a mouse): the shared target check counts .options label too
      // (2026-12-17: the label set to min-height 0 passed here and stopped the wide run's options-offline section)
      const [boxH, labelH] = await pg.evaluate(() => ['#um-cols', 'label[for="um-cols"]'].map((q) => document.querySelector(q).getBoundingClientRect().height));
      assert.ok(boxH >= (w < 1000 ? 47.5 : 39.5) && labelH >= (w < 1000 ? 47.5 : 39.5), `${w} px: the columns box ${boxH} px and its label ${labelH} px high`);
      // the label of the columns as far below the box of sheets as one box of choices is below the other (from a box's
      // bottom to the next box's border, which runs through the middle of its legend); review 2026-12-17: 7 px against 15
      const [colsGap, boxGap] = await pg.evaluate(() => {
        const r = (e) => e.getBoundingClientRect(), text = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
        const sheets = [...document.querySelectorAll('fieldset.um-sheets')].pop(), modes = document.querySelectorAll('fieldset.um-modes');
        const leg = r(modes[1].querySelector('legend'));
        return [text(document.querySelector('label[for="um-cols"]')).top - r(sheets).bottom, (leg.top + leg.height / 2) - r(modes[0]).bottom];
      });
      assert.ok(colsGap >= boxGap - 2, `${w} px: the columns' label ${colsGap} px below the sheets, boxes of choices ${boxGap} px apart`);
      if (w === 360) {
        await pg.fill('#um-cols', 'A1');
        await until(pg, () => !document.getElementById('um-cols-error').hidden, 'the sentence under the box', 30000);
        const axeSrc = fs.readFileSync(axeJs, 'utf8');
        for (const scheme of ['light', 'dark']) {
          await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} ${ID} with columns that cannot be read: ${v.join(' | ')}`);
        }
        await pg.emulateMedia({ colorScheme: 'light' });
        await pg.fill('#um-cols', 'A:A');
        await until(pg, () => document.getElementById('um-cols-error').hidden, 'the sentence under the box gone', 30000);
      }
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-cols-${w}-options.png`) }); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run with columns`);
      assert.ok((await said(pg)).includes('left merged, not wholly inside column A:'), `${w} px: the ranges left merged said`);
      if (w === 1440) {
        const axeSrc = fs.readFileSync(axeJs, 'utf8');
        for (const scheme of ['light', 'dark']) {
          await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} ${ID} with columns and a result: ${v.join(' | ')}`);
        }
        await pg.emulateMedia({ colorScheme: 'light' });
      }
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-cols-${w}-result.png`) });
      await ctx.close();
    }
    out.push('only these columns at 360 and 1440 px: no sideways scroll before and after the run, the box 48 px (40 with a mouse), the ranges left merged said; axe 0 light/dark with the sentence under the box (360) and with a result (1440)');
  }
  { // axe light and dark with the sheets, the notes and a result
    const [ctx, pg] = await open();
    await choose(pg, [D('basic.xlsx'), D('damaged.xlsx')]);
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the sheets and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with the sheets, the notes and a result');
  }
  { // page text: what it does and its limits
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'Go To Special', 'Ctrl+Enter', '128 MiB', '150,000', '4,000,000', '95 MiB', '20,000', 'Stop'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|best|guarantee[ds]?|safe|safely|perfect|zero requests?|no requests?|verified)\b/i;
    assert.deepEqual(own.match(new RegExp(banned.source, 'gi')) || [], [], `${ID} page: claim not backed by the tests`);
    out.push('page: required facts (Not tested, the Excel route, the limits), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { unmergeChecks, unmergeNodeChecks, samples };

if (require.main === module) { // alone: node tests/unmerge-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await unmergeChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('UNMERGE CELLS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('UNMERGE CELLS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
