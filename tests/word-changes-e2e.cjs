// Browser checks for Word Tracked Changes to Excel, on the made-up documents of
// research/word-tracked-changes-to-excel/make_samples.py (made into a temporary folder). Each saved copy is judged by
// research/word-tracked-changes-to-excel/check.py (zipfile, ElementTree, csv; nothing shared with the page). Called from
// e2e.cjs (sections word-tracked-changes-to-excel and word-tracked-changes-to-excel-node), or alone on a built site:
// node tests/word-changes-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/word-tracked-changes-to-excel');
const ID = 'word-tracked-changes-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./word-changes-samples.cjs');

function wordChangesNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'word-changes.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/word-changes.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function wordChangesChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false, ['--big', '20000', '--pages']), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wt-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const check = (srcs, copy, { rows = 'joined', only = 'all', refused = [] } = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--rows', rows, '--only', only, ...(refused.length ? ['--refused', refused.join('|')] : []), ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval'; rounds of 50 ms, not a clock)
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs (was 2400 rounds of 50 ms)
  const listText = (pg) => pg.$eval('#wt-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#wt-list .cx-table') || !!document.querySelector('#wt-nothing'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#wt-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody td')].map((e) => e.textContent) }; });
  const names = Object.keys(EXP).filter((f) => !/^big-/.test(f)).sort(), refused = names.filter((f) => EXP[f].refuse);

  { // every made-up file at once, defaults (.xlsx, pieces joined): the copy = check.py; preview = the copy's first rows; 0 requests while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', names.map(D)); await ready(pg);
    const pv = await preview(pg);
    const t = await listText(pg);
    for (const f of refused) assert.ok(t.includes(`Not read: ${f}`), f + ': said as not read: ' + t.slice(0, 800));
    assert.ok(t.includes('r03-old.doc is in the older Word format (.doc)') && t.includes('r04-password.docx is protected with a password') && t.includes('r07-bomb.docx is larger than this page reads'), 'refusals in words');
    assert.ok(new RegExp(`^${names.length} files: [\\d,]+ changes \\([\\d,]+ revision marks in the file\\) by \\d+ named authors: `).test(await pg.$eval('#wt-summary', (e) => e.textContent)), 'counts line');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['word-tracked-changes.xlsx'], 'one copy, its name');
    const c = check(names.map(D), await saved(pg, 'all.xlsx'), { refused });
    assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0, JSON.stringify(c).slice(0, 2000));
    assert.deepEqual(c.sheets, ['Changes', 'Summary'], 'sheets');
    assert.deepEqual(pv.head, c.header, 'preview headings = the copy\'s');
    assert.equal(pv.rows, Math.min(50, c.rows_expected), 'preview rows');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    for (const must of ['Date (as stored) is the date text the file holds, unchanged', 'Word may count the changes otherwise']) assert.ok(said.includes(must), 'after saving: ' + must + ' in ' + said.slice(0, 900));
    await ctx.close();
    out.push(`${names.length} made-up files at once (${refused.length} not read, each said): one .xlsx of ${c.rows_copy} rows, every cell the same as check.py (Changes and Summary), 0 links, 0 formulas; no request but the page's own files`);
  }
  { // Page (as last saved, estimated): a file with page marks and Word's count shows each change's page in the preview and
    // the copy (= check.py, which counts pages apart); a file whose count cannot be checked leaves Page empty and says why
    const P = (f) => path.join(DEV, 'pages', f), PEXP = JSON.parse(fs.readFileSync(P('expected.json'), 'utf8'));
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', P('p01-pages.docx')); await ready(pg);
    const pv = await preview(pg);
    assert.equal(pv.head[1], 'Page (as last saved, estimated)', 'Page after No. in the preview');
    const cells = await pg.$$eval('#wt-list .cx-table tbody tr', (l) => l.map((tr) => tr.children[1].textContent));
    assert.deepEqual(cells, PEXP['p01-pages.docx'].marks.map((m) => (m.page == null ? '' : String(m.page))), 'p01: the page of each change in the preview, as the generator put it');
    assert.ok(!/Page is empty/.test(await listText(pg)), 'p01: no line about an empty Page');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const c = check([P('p01-pages.docx')], await saved(pg, 'p01.xlsx'));
    assert.ok(c.same, 'p01 copy = check.py: ' + JSON.stringify(c).slice(0, 1500));
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(said.includes('Page is an estimate: the page a change was on when Word last saved the file'), 'after saving: what Page is: ' + said.slice(0, 900));
    { // p04: Word stored 1 page and the file holds no page marks: Page 1, and the Summary sheet does not say it came from marks
      await choose(pg, [P('p04-one-page.docx')]);
      assert.ok(!/Page is empty/.test(await listText(pg)), 'p04: no line about an empty Page');
      const [cls4, st4] = await start(pg);
      assert.ok(/\bok\b/.test(cls4), st4);
      const f4 = await saved(pg, 'p04.xlsx'), c4 = check([P('p04-one-page.docx')], f4);
      assert.ok(c4.same, 'p04 copy = check.py: ' + JSON.stringify(c4).slice(0, 1500));
      const xml = execFileSync('python3', ['-I', '-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print("".join(z.read(n).decode() for n in z.namelist() if n.startswith("xl/")))', f4], { encoding: 'utf8' });
      assert.ok(xml.includes('Page is 1 throughout the main text: Word stored 1 page when it last saved the file, and the file holds no page marks'), 'p04: the Summary line of a 1-page file without marks');
      assert.ok(!/from the page marks/.test(xml) && !/\b1 pages\b/.test(xml), 'p04: no "from the page marks", no "1 pages" in the copy');
    }
    for (const [f, words] of [['p02-mismatch.docx', 'counting the page marks and breaks gives 8 pages, but the file says Word counted 9'], ['p03-no-count.docx', 'the page marks give 8 pages, but the file does not say how many pages Word counted'], ['p05-breaks-only.docx', 'the file has no page marks from Word\'s last layout of it']]) {
      await choose(pg, [P(f)]);
      const t = await listText(pg);
      assert.ok(t.includes('Page is empty: ' + words), `${f}: why Page is empty: ` + t.slice(0, 800));
      assert.ok((await pg.$$eval('#wt-list .cx-table tbody tr', (l) => l.map((tr) => tr.children[1].textContent))).every((x) => x === ''), f + ': Page empty in the preview');
    }
    await ctx.close();
    out.push('Page: p01 preview and copy give each change the page the generator put it on (copy = check.py), and the sentence after saving; p04 (1 page, no marks) copy = check.py and its Summary line does not name marks; p02, p03, p05 leave Page empty with their reason above the table');
  }
  { // other choices: CSV with and without BOM, one row per mark, only text changes; one file's name
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['t01-body.docx'], { out: 'csv' }, 't01-body-tracked-changes.csv'],
      [['t02-tables.docx', 't03-stories.docx'], { out: 'csv', bom: false, rows: 'marks', only: true }, 'word-tracked-changes.csv'],
      [['t03-stories.docx'], { rows: 'marks' }, 't03-stories-tracked-changes.xlsx'],
      [['t04-odd.docx', 't01-body.docx'], { only: true }, 'word-tracked-changes.xlsx'],
    ];
    for (const [fs_, o, name] of cases) {
      await choose(pg, fs_.map(D));
      if (o.out) await pg.selectOption('#wt-out', o.out);
      if (o.rows) await pg.selectOption('#wt-rows', o.rows);
      if (o.bom === false) await pg.uncheck('#wt-bom');
      if (o.only) await pg.check('#wt-only');
      await pg.waitForTimeout(100);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_.map(D), await saved(pg, `k${k++}${path.extname(name)}`), { rows: o.rows || 'joined', only: o.only ? 'text' : 'all' });
      assert.ok(c.same, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.equal(pv.rows, Math.min(50, c.rows_expected), `${fs_} ${JSON.stringify(o)}: preview follows the choices`);
      if (name.endsWith('.csv')) assert.equal(c.bom, o.bom !== false, 'BOM as chosen');
      if (o.only) assert.equal((st + ' ' + await pg.$eval('#output', (e) => e.textContent)).split('Formatting, table and other changes left out of the copy, as chosen').length - 1, 1, 'only text: said once: ' + st); // in the status line or the list under the results, once (src/common.js run)
    }
    await ctx.close(); out.push(`${k} copies with other choices (CSV with and without BOM, one row per mark, only insertions, deletions and moves): the same as check.py, preview follows the choices`);
  }
  { // what is said; values as text; hostile name; other types; a refused file, then a good one; axe
    const [ctx, pg] = await open();
    await choose(pg, D('t04-odd.docx'));
    const first = await pg.$eval('#wt-first', (e) => e.textContent);
    for (const must of ['Insertions, deletions or moves around no text or object, not listed: 1.', 'Custom XML revision marks, not listed: 1.', 'Text cut short', 'Pictures and other objects are shown as [picture]'])
      assert.ok(first.includes(must), 't04 first notes: missing ' + must + ' in ' + first);
    const all = await listText(pg);
    for (const must of ['No author in the file (revision marks: 1).', 'No date in the file (revision marks: 1).', 'The date in the file is not a date; kept as written (revision marks: 1).', 'Overlaps another tracked change', 'A move without a move name in the file, so it is not paired (revision marks: 1).', 'The other half of this move is not in the file (revision marks: 1).'])
      assert.ok(all.includes(must), 't04 notes: missing ' + must + ' in ' + all);
    const pv = await preview(pg);
    assert.ok(pv.cells.includes('<b>x</b> & "q"') && pv.cells.includes('=SUM(A1:A3)') && pv.cells.includes('last Tuesday') && pv.head.includes('Date (UTC)'), 'markup, formulas and odd dates as text; UTC column');
    assert.equal(await pg.$$eval('#options script, #options b, #options img', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#wt-out', 'csv'); await pg.waitForTimeout(50);
    const [, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/[0-9]+ cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said.slice(0, 600));
    await choose(pg, D('t05-none-tracking-on.docx'));
    const none = await listText(pg);
    assert.ok(none.includes('No tracked changes; Track Changes is turned on in the file; it has 2 comments.') && none.includes('No tracked changes in t05-none-tracking-on.docx, so there is nothing to save.'), 'a file without changes: said, not an error: ' + none);
    const [cls0, st0] = await start(pg);
    assert.ok(/\berr\b/.test(cls0) && st0.includes('No tracked changes in t05-none-tracking-on.docx'), 'Start on a file without changes: ' + st0);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: fs.readFileSync(D('t01-body.docx')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a Word document by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, D('r08-deep.docx'));
    assert.ok(/r08-deep\.docx has XML nested more than 256 levels deep/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'a deep file alone: said');
    await pg.setInputFiles('#file', D('t02-tables.docx')); await ready(pg); // (the picker adds it to the refused one)
    assert.ok(await pg.$('#wt-list .cx-table') && (await listText(pg)).includes('Not read: r08-deep.docx has XML nested'), 'after a refused file the next one opens in the same tab');
    await choose(pg, [D('r06-sheet.docx'), D('t02-tables.docx'), D('r01-empty.docx'), D('r05-dtd.docx')]);
    const t3 = await listText(pg);
    assert.ok(t3.includes('r06-sheet.docx is an Excel workbook') && t3.includes('r01-empty.docx is empty (0 bytes).') && t3.includes('r05-dtd.docx holds a document type declaration'), 'refused files with a good one: ' + t3.slice(0, 900));
    await choose(pg, D('t01-body.docx')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes: what is not listed, cut text, objects first; no author, no date, odd date, overlaps, moves without a name or a half; markup, formulas and odd dates as text; formula count after CSV; a file without changes said (not an error) and Start says so; hostile name; other types skipped; a refused file then a good one in the same tab; refused files with a good one; axe 0 light/dark');
  }
  { // the example document: its button is there before a file is chosen, by mouse and by keyboard; the copy = check.py
    const [ctx, pg] = await open({ viewport: { width: 360, height: 740 } }); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    const box = await pg.$eval('#wt-example', (e) => { const b = e.getBoundingClientRect(); return [e.tagName, b.width, b.height, e.closest('#options') !== null]; });
    assert.ok(box[0] === 'BUTTON' && box[1] >= 48 && box[2] >= 48 && box[3], 'example button: ' + box.join(' '));
    // (the picker is emptied once its files are taken, src/common.js: the document is kept here as it is handed over)
    await pg.evaluate(() => window.addEventListener('change', (e) => { if (e.target.id === 'file' && e.target.files.length) window.__given = e.target.files[0]; }, true));
    await pg.click('#wt-example'); await ready(pg);
    assert.equal(await pg.$('#wt-example'), null, 'example: the offer goes once a file is chosen');
    assert.ok((await pg.$eval('#wt-summary', (e) => e.textContent)).startsWith('example-agreement.docx: 10 changes (10 revision marks in the file) by 2 authors: 4 inserted, 2 deleted, 2 moved, 1 formatting, 1 table'), 'example: counts line: ' + await pg.$eval('#wt-summary', (e) => e.textContent));
    assert.equal((await preview(pg)).rows, 10, 'example: rows shown');
    { // on a 360 px screen No., Page and Type are in sight without scrolling the table sideways
      const right = await WAIT.settled(pg, () => { const b = document.querySelector('#wt-list .cx-table'), e = b.getBoundingClientRect().left + b.clientLeft + b.clientWidth; return [...b.querySelectorAll('thead th')].slice(0, 3).map((h) => [h.textContent, Math.round(e - h.getBoundingClientRect().right)]); });
      assert.deepEqual(right.map((x) => x[0]), ['No.', 'Page (as last saved, estimated)', 'Type'], 'example: first columns');
      assert.ok(right.every((x) => x[1] >= 0), 'example at 360 px: No., Page and Type inside the box: ' + JSON.stringify(right));
      // the headings' words are whole (a column too narrow stands a heading on end, a letter a line) and rows are in sight under them
      const head = await pg.evaluate(() => { const b = document.querySelector('#wt-list .cx-table'), cut = [];
        for (const h of b.querySelectorAll('thead th')) for (const m of h.textContent.matchAll(/\S+/g)) { const r = document.createRange(); r.setStart(h.firstChild, m.index); r.setEnd(h.firstChild, m.index + m[0].length); if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) cut.push(m[0]); }
        return { cut, rows: [...b.querySelectorAll('tbody tr')].filter((r) => r.getBoundingClientRect().bottom <= b.getBoundingClientRect().bottom).length }; });
      assert.deepEqual(head.cut, [], 'example: words of the headings cut over lines: ' + head.cut.join(' '));
      assert.ok(head.rows >= 5, 'example: whole rows in sight under the headings: ' + head.rows);
    }
    const src = path.join(tmp, 'example-agreement.docx');
    fs.writeFileSync(src, Buffer.from(await pg.evaluate(async () => { const b = new Uint8Array(await window.__given.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); }), 'base64'));
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const c = check([src], await saved(pg, 'example.xlsx'));
    assert.ok(c.same && c.rows_copy === 10, 'example: copy = check.py: ' + JSON.stringify(c).slice(0, 1500));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'example: requests: ' + reqs.join(' '));
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    let tabs = 0; while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'wt-example'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 60, 'example: not reached by Tab');
    await pg.keyboard.press('Enter'); await ready(pg);
    assert.equal(await pg.evaluate(() => document.activeElement.id), 'file', 'example by keyboard: the focus goes to the picker');
    await ctx.close();
    out.push('example document: made in the tab by its button (mouse and keyboard), 10 rows, copy = check.py, no request but the page\'s own files');
  }
  { // what is counted and not listed; equations, a cut once joined and a long move on the screen; the numbers on the screen
    // are those of the saved file with "Only insertions, deletions and moves" on and off
    const [ctx, pg] = await open();
    await choose(pg, D('t09-only-counted.docx'));
    const t9 = await listText(pg);
    assert.ok(t9.includes('No tracked changes of the kinds listed here.') && t9.includes('Other revision marks, in places this page does not read (such as the document defaults), not listed: 1.') && (await pg.$eval('#wt-nothing', (e) => e.textContent)).startsWith('Nothing to list in t09-only-counted.docx'), 't09: ' + t9);
    await choose(pg, D('t08-more.docx'));
    const pv = await preview(pg), t8 = await pg.$eval('#wt-first', (e) => e.textContent);
    assert.ok(['E=mc2', 'a+b', '+y'].every((x) => pv.cells.includes(x)), 't08: equations are rows');
    assert.ok(/Text cut short: cells longer than the 32,767 characters[^:]*: 1\./.test(t8), 't08: a cell cut once joined is said: ' + t8);
    const all = check([D('t08-more.docx')], (await start(pg), await saved(pg, 't08.xlsx')));
    await pg.check('#wt-only'); await until(pg, () => /left out of the copy, as chosen/.test((document.querySelector('#wt-first') || {}).textContent || ''), 't08: the rows left out');
    const left = Number((/left out of the copy, as chosen: (\d+) rows?\./.exec(await pg.$eval('#wt-first', (e) => e.textContent)) || [])[1]);
    const part = check([D('t08-more.docx')], (await start(pg), await saved(pg, 't08-only.xlsx')), { only: 'text' });
    assert.ok(all.same && part.same, 't08: copies = check.py');
    assert.equal(left, all.rows_copy - part.rows_copy, 't08: rows said to be left out = rows missing from the file');
    await choose(pg, D('t10-long-move.docx')); await pg.selectOption('#wt-rows', 'marks'); await until(pg, () => [...document.querySelectorAll('#wt-list .cx-table tbody td')].some((e) => e.textContent.includes('(60 rows)')), 't10: a row per mark');
    assert.ok((await preview(pg)).cells.some((x) => /^61, 62, .* 80, … \(60 rows\)$/.test(x)), 't10: the first 20 rows of the other half and how many');
    await ctx.close();
    out.push('t08 to t10: equations listed, a cell cut once joined said, rows said to be left out = rows missing from the file, kinds only counted said, a long move names 20 rows');
  }
  { // 20,000 insertions and 20,000 deletions: saving stopped part way
    const [ctx, pg] = await open();
    await choose(pg, D('big-20000.docx'));
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, 'big: 50 rows shown'); assert.ok(pv.caption.includes('Rows 1 to 50 of 40,000'), pv.caption);
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    // Stop pressed inside the page once the saving counts a row (tests/wait.cjs: a wait from here, then a press, could
    // come after the end of the saving)
    const stopSave = await WAIT.pressWhen(pg, '#wt-save-stop', WAIT.phaseText, ['#wt-save-progress', 'row [1-9][\\d,]* of [\\d,]+'], { what: 'Stop while saving' });
    await pg.click('#run');
    const saveLine = await stopSave.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const st2 = await pg.$eval('#status', (e) => e.textContent);
    assert.ok(/Saving stopped; nothing was saved\./.test(st2) && !(await pg.$('#output a.dl')), 'Stop while saving: ' + st2);
    assert.ok(/^Saving: row [\d,]+ of [\d,]+$/.test(saveLine), 'saving line: ' + saveLine);
    await ctx.close();
    out.push('40,000 marks: 50 rows previewed; saving (the tab slowed 20 times) counted the rows and Stop ended it without a file');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('t01-body.docx'), D('t02-tables.docx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['wt-out', 'wt-rows', 'wt-only', 'wt-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the four choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('t01-body.docx'), D('t04-odd.docx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      assert.ok(await pg.$eval('#wt-scroll', (e) => !e.hidden && /scroll it sideways to see all 19 columns/.test(e.textContent)), `${w} px: the sideways-scroll line is shown`); // 19 = File, No., Page (2026-12-14), ..., Date (UTC), ..., Notes
      assert.equal(await pg.$eval('#wt-scroll', (e) => !e.hidden), await pg.$eval('#wt-list .cx-table', (e) => e.scrollWidth > e.clientWidth + 1), `${w} px: the line is shown exactly when the table is wider than its box`);
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join('; ')}`);
      for (const box of ['#wt-bom', '#wt-only']) { const r = await pg.$eval(box, (e) => { const b = e.getBoundingClientRect(); return [b.width, b.height]; }); assert.ok(r[0] >= 24 && r[1] >= 24, `${w} px: ${box} is ${r.join(' x ')} px (at least 24)`); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider; selects shown whole');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads .docx files (and .docm, .dotx, .dotm), not the older .doc. A formatting change shows the earlier formatting the file keeps beside the formatting now.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'Not tested', 'List of Markup', 'macro', 'Pieces', 'earlier formatting', '200,000', 'Stop', 'Summary', 'w16du:dateUtc', 'not affiliated with Microsoft'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every tracked change|all tracked changes|best|guarantee[ds]?|safe|perfect|clean|audit trail|legal evidence|verified)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (Word\'s own ways, pieces, earlier formatting, the limit, not tested), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { wordChangesChecks, wordChangesNodeChecks, samples };

if (require.main === module) { // alone: node tests/word-changes-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await wordChangesChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('WORD CHANGES E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('WORD CHANGES E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
