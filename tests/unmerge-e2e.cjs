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
      const [wide, hintShown] = await pg.evaluate(() => [[...document.querySelectorAll('#um-before, #um-after')].some((t) => t.scrollWidth > t.clientWidth + 1), !document.getElementById('um-scroll').hidden]);
      assert.equal(hintShown, wide, `${w} px: the sideways-scroll line shown exactly when a table is wider than its box`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-result.png`) }); // the tool box only: a whole page is too long to read
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: no sideways page scroll with the sheets and the result; choices and their round buttons 48 px or more (40 px or more with a mouse at 1440 px, 48 at 1440 px with touch); no choice\'s words cut (selects and labels); the rows of each box of choices apart, none cut, the legend above them');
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
