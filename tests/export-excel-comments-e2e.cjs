// Browser checks for Export Excel Comments, on the made-up workbooks of research/export-excel-comments/make_samples.py
// (made into a temporary folder). The file the page saves is read back here and judged by
// research/export-excel-comments/check.py out (Python's zipfile and xml.etree, nothing shared with the page): every row
// and cell against a second reader of the workbook. Called from e2e.cjs (sections export-excel-comments and
// export-excel-comments-node), or alone on a built site:
// node tests/export-excel-comments-e2e.cjs [dist folder]   (EC_SHOTS=<folder>: screenshots of the tool at 360, 320, 1440 px)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/export-excel-comments');
const ID = 'export-excel-comments';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./export-excel-comments-samples.cjs');

function excelCommentsNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'export-excel-comments.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/export-excel-comments.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function excelCommentsChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ec-out-'));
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#ec-summary, #ec-error'), 'the sheets');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const judge = (wb, file, args = []) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), 'out', D(wb), file, ...args], { encoding: 'utf8', timeout: 600000 });
  const saveTo = async (pg, href, name) => { const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); return p; };

  try {
  { // odd.xlsx: the sheets with their counts (hidden ones ticked and marked), the sentences, the first rows; the .xlsx
    // judged cell by cell; every sentence on the screen also on its Summary sheet; no request while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', D('odd.xlsx')); await ready(pg);
    const t = await optsText(pg);
    filled(t, 'the sheets');
    for (const must of ['Sheets with comments in odd.xlsx', 'Odd: 8 notes, 12 threaded comments, 2 replies, 1 resolved', 'Hidden one: 1 note (hidden sheet)', 'Very hidden: 1 threaded comment (very hidden sheet)',
      '1 note holds the stand-in text Excel writes for a threaded comment', '2 hidden or very hidden sheets hold comments', 'notes or comments have no author name in the file; Author is left empty, not guessed',
      '1 chart sheet or other sheet without cells has a part for comments', 'odd.xlsx: 3 sheets with comments, 9 notes, 13 threaded comments and 2 replies; 1 resolved'])
      assert.ok(t.includes(must), 'odd.xlsx: missing ' + must + ' in ' + t.slice(0, 4000));
    eq(await pg.$$eval('.ec-sheets input[type=checkbox]', (l) => l.map((x) => x.checked)), [true, true, true], 'every sheet with comments ticked, hidden ones too');
    const head = await pg.$$eval('#ec-list thead th', (l) => l.map((x) => x.textContent));
    eq(head, ['No.', 'Sheet', 'Sheet state', 'Cell', 'Type', 'Author', 'Date (as stored)', 'Date (UTC)', 'Comment', 'Resolved', 'Reply to (No.)', 'Level', 'Cell value', 'Notes'], 'the table’s columns');
    eq((await pg.$$eval('#ec-list tbody tr', (l) => l.length)), 24, 'all 24 rows in the preview');
    const screen = await pg.$$eval('#ec-list > p.hint:not(#ec-scroll):not(#ec-summary), #ec-first p', (l) => l.map((x) => x.textContent));
    // the summary line first, the table right under it, then the sentences: 3 shown, the rest folded under a line that counts them
    const lay = await pg.evaluate(() => { const L = document.getElementById('ec-list'), kids = [...L.children].map((x) => x.id || x.className.split(' ')[0]);
      const d = L.querySelector('#ec-first details'); return { kids, shown: L.querySelectorAll('#ec-first > p').length, more: d ? [d.open, d.querySelector('summary').textContent, d.querySelectorAll('p').length] : null }; });
    eq(lay.kids.slice(0, 2), ['ec-summary', 'cx-table'], 'the summary line first, the table right under it: ' + lay.kids.join(','));
    ok(lay.kids.indexOf('ec-first') > lay.kids.indexOf('cx-table'), 'the sentences under the table: ' + lay.kids.join(','));
    eq([lay.shown, lay.more && lay.more[0], lay.more && lay.more[1]], [3, false, `${screen.length - 3} more notes about these files`], 'three sentences shown, the others folded and counted');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    eq(l.map((x) => x[0]), ['odd-comments.xlsx'], 'one .xlsx named after the workbook');
    const p = await saveTo(pg, l[0][1], 'odd.xlsx');
    const j = judge('odd.xlsx', p);
    eq(j.status, 0, 'check.py out on the page’s .xlsx:\n' + j.stdout + j.stderr);
    const z = require(path.join(ROOT, 'node_modules/fflate')).unzipSync(fs.readFileSync(p));
    const sum = Buffer.from(z['xl/worksheets/sheet2.xml']).toString('utf8').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const lost = screen.filter((x) => !sum.includes(x));
    eq(lost, [], 'every sentence about the file on the screen is on the Summary sheet');
    ok(screen.length >= 12, 'odd.xlsx: 12 sentences or more on the screen: ' + screen.length);
    const s = await said(pg);
    filled(s, 'after Start');
    ok(s.includes('odd-comments.xlsx: 24 rows, 14 columns.'), 'the line of the result: ' + s.slice(0, 2000));
    ok(s.includes(`The ${screen.length} notes about these files are listed under the table on this page and on the Summary sheet.`) && !/more, listed below/.test(s), 'after Start the sentences are said in one line, not again one by one: ' + s.slice(0, 1500));
    eq(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`odd.xlsx: the sheets and their counts (hidden ones ticked and marked), ${screen.length} sentences, 24 rows shown; the .xlsx judged by check.py (${j.stdout.trim().split('\n').pop()}); every sentence on its Summary sheet`);
  }
  { // mixed.xlsx, replies under their comment, resolved left out, CSV: judged; then a sheet unticked
    const [ctx, pg] = await open();
    await choose(pg, [D('mixed.xlsx')]);
    ok((await optsText(pg)).includes('3 notes were the stand-in text Excel writes beside a threaded comment'), 'placeholders said');
    await pg.check('#ec-view-thread'); await pg.check('#ec-hide'); await pg.check('#ec-out-csv');
    ok(/^A CSV holds the table alone: the counts and the notes about the files below are not in it; the \.xlsx has them on its Summary sheet\.$/.test(await pg.$eval('#ec-csv-alone', (e) => e.textContent)), 'CSV picked: the page says the notes are not in the CSV');
    const shown = await pg.$$eval('#ec-list tbody tr', (l) => l.map((r) => r.children[7].textContent));
    ok(shown.some((x) => x.startsWith('↳ ')), 'replies marked under their comment in the preview: ' + JSON.stringify(shown));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    eq(l.map((x) => x[0]), ['mixed-comments.csv'], 'a CSV named after the workbook');
    const p = await saveTo(pg, l[0][1], 'mixed.csv');
    const j = judge('mixed.xlsx', p, ['--view', 'thread', '--hide']);
    eq(j.status, 0, 'check.py out on the page’s CSV:\n' + j.stdout + j.stderr);
    ok(fs.readFileSync(p).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'the CSV has a byte order mark');
    const s = await said(pg);
    // replies under their comment start with "↳ ", so "=SUM(A1:A9) is wrong" (a reply) is not formula-like here; "+1 from me" (a note) is
    ok(s.includes('1 cells start with =, +, - or @.'), 'the formula-like cell said ("+1 from me"; the reply "=SUM(A1:A9) is wrong" starts with ↳ in this view): ' + s.slice(0, 2000));
    await ctx.close();
    out.push(`mixed.xlsx: replies under their comment, resolved left out, CSV with a byte order mark judged by check.py; the formula-like cell said (1 in this view)`);
  }
  { // two files: the File column; a sheet unticked leaves its rows out
    const [ctx, pg] = await open();
    await choose(pg, [D('notes-only.xlsx'), D('threads-only.xlsx')]);
    eq((await pg.$$eval('#ec-list thead th', (l) => l.map((x) => x.textContent)))[0], 'File', 'two files: File first');
    eq(await pg.$$eval('#ec-list tbody tr', (l) => l.length), 12, 'two files: 5 + 7 rows');
    await pg.uncheck('#ec-s-0-1');
    eq(await pg.$$eval('#ec-list tbody tr', (l) => l.length), 11, 'a sheet unticked: its row left out');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    eq((await links(pg)).map((x) => x[0]), ['excel-comments.xlsx'], 'several files: one .xlsx');
    await ctx.close();
    out.push('two files: a File column, 12 rows; a sheet unticked leaves its row out; one .xlsx');
  }
  { // refusals in words, each the sentence for its reason; then a good file in the same tab; other types skipped
    const [ctx, pg] = await open();
    for (const [f, re] of [['r-old.xls', /^r-old\.xls is an Excel 97–2003 workbook \(\.xls\), which this page does not read\. Open it in Excel, save it as an Excel Workbook \(\.xlsx\)/],
      ['r-protected.xlsx', /protected with a password to open/], ['r-sheet.ods', /OpenDocument spreadsheet \(\.ods\), which this page does not read/], ['r-binary.xlsb', /Excel binary workbook \(\.xlsb\)/], ['none.xlsx', /^No note or threaded comment was found in none\.xlsx \(1 sheet read\)\.$/]]) {
      await choose(pg, [D(f)]);
      const e = await pg.$eval('#ec-error, #ec-none', (x) => x.textContent);
      ok(re.test(e), `${f}: ${e}`);
      ok(!/XLS to XLSX/.test(e), `${f}: not sent to XLS to XLSX`);
    }
    await pg.setInputFiles('#file', D('mixed.xlsx')); await ready(pg);
    ok((await optsText(pg)).includes('Review: 2 notes, 3 threaded comments, 4 replies, 2 resolved'), 'after refused files the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    ok(/Skipped, not an Excel workbook by its name or type: photo\.jpg/.test(await pg.$eval('#status', (x) => x.textContent)), 'other types skipped in words');
    await ctx.close();
    out.push('refused in words: .xls, password, .ods, .xlsb (save as .xlsx in Excel), no comments; the next file read in the same tab; other types skipped');
  }
  { // keyboard only: picker, a sheet box, Save as (arrow keys), Replies, Start, the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('mixed.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'ec-out-xlsx'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName)); }
    ok(tabs < 40 && seen.some((x) => /^ec-s-/.test(x)), 'keyboard: a sheet box and Save as: ' + seen.join(','));
    await pg.keyboard.press('ArrowDown');
    eq(await pg.evaluate(() => document.querySelector('input[name="ec-out"]:checked').value), 'csv', 'keyboard: arrow picks CSV');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.name === 'ec-view'))) await pg.keyboard.press('Tab');
    ok(tabs < 10, 'keyboard: Replies not reached');
    await pg.keyboard.press('ArrowDown');
    eq(await pg.evaluate(() => document.querySelector('input[name="ec-view"]:checked').value), 'thread', 'keyboard: arrow picks under their comment');
    tabs = 0; while (tabs++ < 30 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) await pg.keyboard.press('Tab');
    ok(tabs < 30, 'keyboard: Start not reached');
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, a sheet box, Save as and Replies by arrow keys, Start, download');
  }
  { // 360, 320 and 1440 px: no sideways page scroll; targets of 48 px; rows of the boxes apart, none cut, also after a
    // whole-page screenshot; the sideways-scroll line exactly when the table is wider than its box; screenshots
    const shots = process.env.EC_SHOTS || null;
    const SEL = '.options[data-tool="export-excel-comments"]';
    // (2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드": with a mouse on a wide screen, the query of style.css read
    // back from the page, choices and round buttons are 40 px, so 39.5 there; 48 / 47.5 with touch, also at 1440 px)
    const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
    for (const [w, h, touch] of [[360, 740, true], [320, 640, true], [1440, 900, false], [1440, 900, true]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h }, hasTouch: touch });
      await choose(pg, [D('odd.xlsx'), D('mixed.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      const at0 = `${w} px${touch && w >= 1000 ? ' touch' : ''}`;
      eq(await m(), 0, `${at0} with the sheets`);
      const q = await pg.evaluate((MQ) => ({ fine: matchMedia(MQ).matches, sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))] }), MQ);
      eq(q.sheetMq, [MQ], `${at0}: style.css has its mouse-and-wide-screen rules under the query tried here`);
      eq(q.fine, w >= 1000 && !touch, `${at0}: the mouse-and-wide-screen query ${w >= 1000 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
      const lim = q.fine ? 39.5 : 47.5;
      const small = await pg.$$eval(`${SEL} label:has(input[type=radio]), ${SEL} label:has(input[type=checkbox])`, (l, lim) => l.map((x) => [x.textContent.slice(0, 30), Math.round(x.getBoundingClientRect().height)]).filter((x) => x[1] < lim + 0.5), lim);
      eq(small, [], `${at0}: choices under ${lim + 0.5} px high`);
      const smallRadios = await pg.$$eval(`${SEL} input[type=radio]`, (l, lim) => l.filter((x) => x.checkVisibility()).map((x) => { const r = x.getBoundingClientRect(); return [x.id || x.value, Math.round(r.width), Math.round(r.height)]; }).filter((x) => x[1] < lim || x[2] < lim), lim);
      eq(smallRadios, [], `${at0}: round buttons under ${lim + 0.5} px`);
      if (touch && w >= 1000) { await ctx.close(); continue; } // (the 1440 touch context: sizes only, before any whole-page screenshot, which drops Playwright's touch emulation)
      const layOf = () => pg.evaluate((sel) => [...document.querySelectorAll(`${sel} fieldset`)].map((f) => {
        const lg = f.querySelector(':scope > legend'), rows = [...f.children].filter((x) => x !== lg && x.checkVisibility()), r = rows.map((x) => x.getBoundingClientRect()), bad = [];
        if (lg && r.length && lg.getBoundingClientRect().bottom > r[0].top + 0.5) bad.push('the legend over row 1');
        for (let k = 1; k < r.length; k++) if (r[k - 1].bottom > r[k].top + 0.5) bad.push(`row ${k} over row ${k + 1}`);
        rows.forEach((x, k) => { if (x.scrollHeight > x.clientHeight + 1) bad.push(`row ${k + 1} cut (${x.scrollHeight} > ${x.clientHeight})`); });
        return [lg ? lg.textContent : '', rows.length, bad];
      }), SEL);
      const cut = await pg.evaluate((sel) => { const o = document.querySelector(sel), bad = [];
        for (const l of o.querySelectorAll('label, legend')) { if (!l.checkVisibility()) continue; if (l.scrollWidth > l.clientWidth + 1 || l.getBoundingClientRect().right > o.getBoundingClientRect().right + 0.5) bad.push(`${l.tagName.toLowerCase()} "${l.textContent.trim().slice(0, 30)}" ${l.scrollWidth} > ${l.clientWidth}`); }
        return [bad, o.querySelectorAll('select').length]; }, SEL);
      eq(cut, [[], 0], `${w} px: a choice's words cut, or a select`);
      for (const tall of [false, true]) {
        if (tall) await pg.screenshot({ fullPage: true });
        const lay = await layOf(), at = `${w} px${tall ? ', after a whole-page screenshot' : ''}`;
        ok(lay.some(([t, k]) => /odd\.xlsx/.test(t) && k === 3), `${at}: the box of odd.xlsx's 3 sheets: ` + JSON.stringify(lay.map((x) => x.slice(0, 2))));
        eq(lay.filter((x) => x[2].length), [], `${at}: rows of a box of choices over each other or cut`);
        eq(await m(), 0, `${at}: no sideways page scroll`);
      }
      const [wide, hintShown] = await pg.evaluate(() => { const b = document.querySelector('#ec-list .cx-table'); return [b.scrollWidth > b.clientWidth + 1, !document.getElementById('ec-scroll').hidden]; });
      eq(hintShown, wide, `${w} px: the sideways-scroll line shown exactly when the table is wider than its box`);
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-options.png`) }); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      eq(await m(), 0, `${w} px after the run`);
      await pg.screenshot({ fullPage: true });
      eq(await m(), 0, `${w} px after the run and a whole-page screenshot`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}-result.png`) });
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: no sideways page scroll with the sheets and the result (also after a whole-page screenshot); choices and round buttons 48 px or more (40 px or more with a mouse at 1440 px, 48 at 1440 px with touch); no words cut, no select; rows of each box apart, the legend above; the scroll line when the table is wider');
  }
  { // axe light and dark with the sheets, the sentences and a result
    const [ctx, pg] = await open();
    await choose(pg, [D('odd.xlsx'), D('r-old.xls')]);
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      eq(v, [], `axe ${scheme} ${ID} with the sheets and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with the sheets, the sentences and a result');
  }
  { // page text: what it does, how it differs from the Word and PDF tools, its limits; no claim the tests do not back
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    ok(own.length > 3000, 'page text found');
    for (const must of ['threaded comment', 'Word Comments to Excel', 'PDF Comments to Excel', '256 MiB', '200,000', '64 MiB', 'Stop', '[Threaded comment]', 'Excel Workbook (.xlsx)'])
      ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|best|guarantee[ds]?|safe|safely|perfect|zero requests?|no requests?|verified)\b/i;
    eq(own.match(new RegExp(banned.source, 'gi')) || [], [], `${ID} page: claim not backed by the tests`);
    out.push('page: required facts (the Word and PDF tools, the limits, Stop, the placeholder text, the Excel route), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
const eq = (a, b, m) => assert.deepStrictEqual(a, b, m);
const ok = (c, m) => assert.ok(c, m);
module.exports = { excelCommentsChecks, excelCommentsNodeChecks, samples };

if (require.main === module) { // alone: node tests/export-excel-comments-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await excelCommentsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      eq(external, [], 'external requests: ' + external.join(', '));
      eq(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('EXPORT EXCEL COMMENTS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('EXPORT EXCEL COMMENTS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
