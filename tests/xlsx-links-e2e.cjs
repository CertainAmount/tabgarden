// Browser checks for Find External Links in Excel, on the made-up workbooks of
// research/find-external-links-in-excel/make_samples.py (made into a temporary folder) and the workbooks saved by real
// programs in bets/webtools/fixtures/public-samples/xlsx-external-links. The CSV the page saves is read back here and
// judged by research/find-external-links-in-excel/check.py (a second reader in Python, nothing shared with the page),
// place by place against the answers written down with the samples. Called from e2e.cjs (sections
// find-external-links-in-excel and find-external-links-in-excel-node), or alone on a built site:
// node tests/xlsx-links-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/find-external-links-in-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links');
const ID = 'find-external-links-in-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./xlsx-links-samples.cjs');

function xlsxLinksNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-links.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-links.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the words of the saved list back to the reader's codes (src/xlsx-links-sheet.js TYPE and KIND)
const TYPE = { Workbook: 'book', DDE: 'dde', OLE: 'ole', 'Data connection': 'conn', File: 'file', Unknown: 'unknown' };
const KIND = { 'Cell formula': 'cell', 'Defined name': 'name', 'Data validation': 'validation', 'Conditional format': 'format', Sparkline: 'sparkline', Chart: 'chart', 'Shape or text box': 'shape',
  'Form control': 'control', 'Linked object': 'object', 'Table column': 'table', PivotTable: 'pivot', 'Data connection': 'connection', 'Query table': 'query', Hyperlink: 'hyperlink', 'Other formula': 'other',
  'Linked picture': 'picture', 'Data consolidation': 'consolidate', 'Elsewhere in the file': 'part' };
// one CSV (RFC 4180 quoting, CRLF) to rows
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// the page's CSV as check.py's list: { file: { rows: [[target, type, kind, sheet, place]], targets: [[target, type, uses, listed]] } }
function gotOf(text) {
  const [head, ...rows] = parseCsv(text.replace(/^\ufeff/, ''));
  const col = (n) => head.indexOf(n), out = {};
  for (const r of rows) {
    const file = col('File') >= 0 ? r[col('File')] : '';
    const g = (out[file] ||= { rows: [], targets: new Map() });
    if (!r[col('Link type')]) { if (/^Not read: /.test(r[col('Notes')])) g.refuse = 'not read'; continue; } // a file not read, or the stop line
    const type = TYPE[r[col('Link type')]];
    let target = r[col('Target')];
    if (type === 'unknown') target = target.replace(/^Unknown \((.*)\)$/, '$1');
    const k = JSON.stringify([target, type]);
    const t = g.targets.get(k) || { uses: 0, listed: r[col('In the file’s list')] === 'Yes' };
    g.targets.set(k, t);
    if (r[col('Place type')] === 'Listed only') continue;
    t.uses++;
    g.rows.push([target, type, KIND[r[col('Place type')]], r[col('Sheet')], r[col('Place')]]);
  }
  for (const [k, g] of Object.entries(out)) out[k] = g.refuse ? { refuse: g.refuse } : { rows: g.rows, targets: [...g.targets].map(([t, v]) => [...JSON.parse(t), v.uses, v.listed]) };
  return out;
}

async function xlsxLinksChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xl-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    // file pickers: one listener added before the page loads, pickers queued (the race written at pickers() in tests/e2e.cjs:
    // a waitForEvent right before the key press can lose it)
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pk.next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, pk]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#fx-ready, #fx-error'), 'the list');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const all = Object.keys(EXP).sort(), books = all.filter((f) => !EXP[f].refuse);

  try {
  { // every made-up file at once: each refusal said, the tables, the notes; the CSV judged place by place; no request while reading
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    filled(t, 'the list');
    for (const must of ['r01-empty.xlsx is empty (0 bytes).', 'r02-protected.xlsx is protected with a password to open', 'r03-old.xls is an Excel 97–2003 workbook (.xls)', 'r04-cut.xlsx is damaged or cut off', 'r05-binary.xlsb is an Excel binary workbook (.xlsb)',
      'r06-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook', 'r07-no-workbook.xlsx is a ZIP file without a workbook in it', `Read ${books.length} of ${all.length} files. Nothing in them was changed.`,
      'No link to another file was found in s07-none.xlsx', 'Unknown ([9])', 'Listed, no use found', 'Hyperlinks to files (3)', 'Formulas with INDIRECT that take a reference from a text put together, or from one that names another workbook: 3.', 'Data connections of Power Query queries: 1.', 'subfolder', 'The first 200 of 5,000 places', '4,800 more places are not shown here; the saved list has all of them.',
      'References that name a linked file by a number ([n]) that is not in the file’s list: 1.', 'Hyperlinks to web pages, mail or other addresses (not files): 2.', 'The workbook holds VBA macros', 'Hidden defined names that point at other files: 1.',
      'This table is what is written in the file; the file is not changed.', 'Elsewhere in the file', 'Parts of the file that could not be searched, because they are damaged or over a limit of this page: 1 (xl/later/broken.xml).',
      'HYPERLINK formulas whose address is put together from cells or texts: 2.', 'Data connections that name no file or address (a database server, or data inside the workbook): 1.', 'inside the workbook): 5.', 'a server with its instance: 1. The connection does not say which', 'this workbook has a place written like this', 'Defined names in Excel for Windows: Formulas > Name Manager, the Refers To column.', 'Data validation: Microsoft’s steps for adding and removing a rule open it with Data > Data Validation',
      'Conditional formats in Excel for Windows: Home > Conditional Formatting > Manage Rules.', 'Charts in Excel for Windows: select the chart title or a data series', 'Shapes and text boxes in Excel for Windows: Ctrl+G, Special, Objects', 'In Excel for Windows, Data > Queries and Connections > Workbook Links',
      'In Excel for the web the same pane has Find next link and Break links, and there breaking can be undone.', 'For Excel for Mac, Microsoft’s article shows where the linked workbooks are listed and gives no steps for finding the cells that use them.',
      'Hyperlinks to files among them, listed apart under the table of places: 3.',
      'Excel|C:\\Old\\prices.xls', 'Excel 4.0 macro sheet', 'VBA macro code', 'Power Query queries and the Data Model'])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 5000));
    // the first table of s01: the files as written, the uses, the marks
    const tg = await pg.$$eval('.fx-file[data-file="8"] .fx-table:first-of-type tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
    assert.deepEqual(tg.map((r) => r.slice(0, 3)), [['file:///C:\\Reports\\Budget.xlsx', 'Workbook', '8'], ['../Shared/Prices 2026.xlsx', 'Workbook', '4'], ['https://example.com/sites/team/Plan.xlsx', 'Workbook', '2'], ['C:\\Reports\\Budget.xlsx', 'Workbook', '1'], ['Unknown ([9])', 'Unknown', '1']], 's01: the files table: ' + JSON.stringify(tg));
    // a connection that does not say whether its source is a file or a server: said beside it in the files table of s13
    const unsure = await pg.$$eval('.fx-file[data-file="20"] .fx-table:first-of-type tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)).filter((r) => r[3]).map((r) => [r[0], r[3]]));
    assert.deepEqual(unsure, [['box\\sales', 'a file or folder, or a server with its instance: the connection does not say which']], 's13: the source not told apart, marked in the files table: ' + JSON.stringify(unsure));
    assert.equal(await pg.$eval('#fx-looked', (e) => e.open), false, 'the looked-at list folded when links were found');
    assert.equal(await pg.$eval('.fx-file[data-file="13"] details.fx-links', (e) => e.open), false, 'hyperlinks to files folded');
    await pg.selectOption('#fx-out', 'csv');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['external-links.csv'], 'one CSV for several files');
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    const got = gotOf(text);
    fs.writeFileSync(path.join(tmp, 'got.json'), JSON.stringify(got));
    for (const f of all.filter((x) => EXP[x].refuse)) assert.ok(new RegExp(`(^|\\r\\n)${f.replace(/\./g, '\\.')},,,,,,,,"?Not read: `).test(text), `the CSV names ${f} as not read`);
    const j = judge(DEV, ['--expected', path.join(DEV, 'expected.json'), '--got', path.join(tmp, 'got.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV:\n' + j.stdout + j.stderr);
    const places = books.reduce((a, f) => a + EXP[f].rows.length, 0);
    assert.ok((await said(pg)).includes(`external-links.csv: ${places.toLocaleString('en-US')} places, one row each`), 'the line after saving');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up files at once (${all.length - books.length} refused, each in words): the tables, notes and Excel routes on the page; the CSV of ${places} places the same as check.py and the answers, place by place`);
  }
  { // the example workbook: offered before a file is chosen, made in the tab, read like a chosen one, reachable by keyboard
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    const box = await pg.$eval('#fx-example', (e) => { const b = e.getBoundingClientRect(); return [e.tagName, b.width, b.height, e.closest('#options') !== null]; });
    assert.ok(box[0] === 'BUTTON' && box[1] > 100 && box[2] >= 24 && box[3], 'example: a button in the options: ' + JSON.stringify(box));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'fx-example'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'example: reached by keyboard');
    await pg.keyboard.press('Enter'); await ready(pg);
    assert.equal(await pg.$('#fx-example'), null, 'example: the offer goes once a file is chosen');
    const t = await optsText(pg);
    filled(t, 'the example');
    for (const must of ['example-budget.xlsx', 'Found 5 places pointing at 3 files or addresses.', 'file:///C:\\Reports\\Annual%20report.xlsx', '../Shared/Rates.xlsx', 'All 4 places', 'Growth', 'D2:D3', 'Hyperlinks to files (1)', 'The 1 place found'])
      assert.ok(t.includes(must), 'the example: missing ' + must + ' in ' + t.slice(0, 3000));
    // the example table in the page's text: cell by cell the places the tool shows for the same workbook, hyperlinks last
    const bodyOf = (sel) => pg.$$eval(sel, (l) => l.map((r) => [...r.querySelectorAll('th, td')].map((e) => e.textContent.trim())));
    const told = await bodyOf('article.article table tbody tr'), tool = [...await bodyOf('.fx-file .fx-table:not(:first-of-type):not(.fx-links .fx-table) tbody tr'), ...await bodyOf('.fx-file .fx-links .fx-table tbody tr')];
    assert.equal(told.length, 5, 'the example table on the page: 5 places');
    assert.deepEqual(told, tool, 'the example table on the page is what the tool shows: ' + JSON.stringify([told, tool]));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual((await links(pg)).map((x) => x[0]), ['example-budget-external-links.xlsx'], 'example: its list is saved like any other');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'example: made in the tab');
    await ctx.close();
    out.push('the example workbook: made in the tab, 5 places in 3 files listed, the same as the table in the page’s text, its list saved; the offer gone once a file is chosen');
  }
  { // more files than the screen shows: 5,000 formulas, each to a file of its own
    const f = path.join(tmp, 'm-files.xlsx');
    execFileSync('python3', ['-I', '-c', `import zipfile,sys,re
i=zipfile.ZipFile(sys.argv[1]); o=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED); n=iter(range(100000))
for x in i.namelist():
  b=i.read(x)
  if x=='xl/worksheets/sheet1.xml': b=re.sub(rb'\\[1\\]Data!', lambda m: b"'C:\\\\d\\\\[F%d.xlsx]Data'!" % next(n), b)
  o.writestr(x,b)
o.close()`, D('s10-many.xlsx'), f], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    await choose(pg, [f]);
    const rows = await pg.$$eval('.fx-file .fx-table:first-of-type tbody', (l) => l.map((b) => b.rows.length));
    assert.equal(rows[0], 200, 'the first 200 files on the screen: ' + rows.join(', '));
    const more = await pg.$eval('.fx-more-targets', (e) => e.textContent);
    assert.equal(more, '4,801 more files and addresses are not shown here; the saved list has all of them.');
    assert.ok((await optsText(pg)).includes('Found 5,000 places pointing at 5,001 files or addresses.'), 'more files: the line of the counts');
    await pg.selectOption('#fx-out', 'csv');
    await start(pg);
    const text = (await blobOf(pg, (await links(pg))[0][1])).toString('utf8');
    assert.equal(new Set(text.match(/F\d+\.xlsx/g)).size, 5000, 'more files: every one in the saved list');
    await ctx.close();
    out.push('5,001 linked files: the first 200 on the screen, the rest counted there and all in the saved list');
  }
  { // the .xlsx of one file: three sheets, every cell text; the files saved by real programs, judged the same way
    const [ctx, pg] = await open();
    await choose(pg, [D('s04-drawing.xlsx')]);
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['s04-drawing-external-links.xlsx'], 'named after the workbook');
    const xb = await blobOf(pg, l[0][1]), xp = path.join(tmp, 'x.xlsx'); fs.writeFileSync(xp, xb);
    const info = JSON.parse(execFileSync('python3', ['-I', '-c', `import zipfile,re,json,sys
z=zipfile.ZipFile(sys.argv[1]); s=[n for n in z.namelist() if n.startswith('xl/worksheets/')]
c=[m for n in s for m in re.findall(r'<c [^>]*>', z.read(n).decode())]
print(json.dumps({'sheets':len(s),'cells':len(c),'text':sum(1 for x in c if 't="inlineStr"' in x),'formulas':sum(z.read(n).decode().count('<f') for n in s),'rows':z.read('xl/worksheets/sheet1.xml').decode().count('<row ')}))`, xp], { encoding: 'utf8' }));
    assert.deepEqual([info.sheets, info.formulas, info.text], [3, 0, info.cells], '.xlsx: three sheets, no formula, every cell text: ' + JSON.stringify(info));
    assert.equal(info.rows, 1 + EXP['s04-drawing.xlsx'].rows.length, '.xlsx: a row per place under the header');
    const real = fs.readdirSync(PUB).filter((f) => /\.xls[xm]$/.test(f)).sort();
    await choose(pg, real.map((f) => path.join(PUB, f)));
    await pg.selectOption('#fx-out', 'csv');
    [cls, st] = await start(pg);
    l = await links(pg);
    fs.writeFileSync(path.join(tmp, 'pub.json'), JSON.stringify(gotOf((await blobOf(pg, l[0][1])).toString('utf8'))));
    const j = judge(PUB, ['--got', path.join(tmp, 'pub.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV of the public samples:\n' + j.stdout + j.stderr);
    await ctx.close();
    out.push(`.xlsx: Places, Files and Notes, every cell text, no formula; ${real.length} workbooks saved by Excel and other programs: the page’s CSV the same as check.py`);
  }
  { // Stop: the places found before it stay, marked; a file of 100,000 linked rows read by the worker
    const big = path.join(tmp, 'm100k.xlsx');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', big, '100000'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#fx-stop', (re) => { const t = (document.querySelector('#fx-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) > 0 && Number(m[1]) < Number(m[2]); }, 'part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', big);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const st = await pg.$eval('.fx-file .fx-stopped', (e) => e.textContent);
    assert.ok(/^Stopped — partial: [\d,]+ places were found before Stop/.test(st), 'the file is marked: ' + st);
    assert.ok((await pg.$eval('#fx-stopped', (e) => e.textContent)).startsWith('Reading stopped.'), 'the stop sentence');
    await pg.selectOption('#fx-out', 'csv');
    await start(pg);
    const l = await links(pg);
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    assert.ok(/Stopped — partial: the places above were found before Stop\.\r\n$/.test(text), 'the CSV ends with the stop line');
    assert.ok((await said(pg)).includes('Reading was stopped, so the list holds only the places found before Stop.'), 'said after saving');
    await ctx.close();
    out.push(`Stop while reading 100,000 linked rows (tab slowed 4 times): ${st.match(/[\d,]+/)[0]} places kept and marked stopped — partial, on the page and in the CSV`);
  }
  { // Stop before the links are reached: the page does not say «no link» or «no use found» of a file it did not read to the
    // end. Two files of 300,000 rows whose links to [2] are only in the last tenth (make_samples.py --one … --late): one
    // with nothing before (Stop before the first batch of places), one with [1] in the first 1,000 rows (a batch with
    // the list of linked files has come, [2] not used yet). Stop is pressed before half of the sheet is read.
    for (const [mode, early] of [['--late', 0], ['--late-after-some', 1000]]) {
      const f = path.join(tmp, `m-late${early ? '-some' : ''}.xlsx`), name = path.basename(f);
      execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', f, '300000', mode], { stdio: 'ignore' });
      const [ctx, pg] = await open();
      const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const stop = await WAIT.pressWhen(pg, '#fx-stop', (re) => { const t = (document.querySelector('#fx-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) >= 3 && Number(m[1]) < Number(m[2]) * 0.45; }, 'part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
      await pg.setInputFiles('#file', f);
      await stop.done();
      await ready(pg);
      await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const t = await optsText(pg);
      assert.ok(/Stopped — partial: [\d,]+ places were found before Stop/.test(t), `${mode}: marked stopped: ` + t.slice(0, 2000));
      assert.ok(!t.includes(`No link to another file was found in ${name}, in the places`), `${mode}: «no link» said of a file not read to the end: ` + t.slice(0, 2000));
      assert.ok(!t.includes('Listed, no use found'), `${mode}: «no use found» said of a file not read to the end: ` + t.slice(0, 2000));
      if (!early) assert.ok(t.includes(`No link to another file was found in what was read of ${name}; it was not read to the end, so whether it has links is not known.`), `${mode}: not known, in words: ` + t.slice(0, 2000));
      else {
        const tg = await pg.$$eval('.fx-file .fx-table:first-of-type tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
        assert.deepEqual(tg.map((r) => [r[0], r[2], r[3]]), [['Big Source.xlsx', '1,000', ''], ['Late Source.xlsx', '0', 'Listed; use not known (not read to the end)']], `${mode}: the files table: ` + JSON.stringify(tg));
        await pg.selectOption('#fx-out', 'csv');
        await start(pg);
        const text = (await blobOf(pg, (await links(pg))[0][1])).toString('utf8');
        assert.ok(text.includes('so whether it is used is not known') && !text.includes('but no use was found in the places this page looks at'), `${mode}: the CSV: ` + text.slice(-800));
      }
      await ctx.close();
    }
    out.push('Stop before the first places and Stop after the list of linked files but before their uses (300,000 rows, tab slowed 4 times): neither «no link» nor «no use found» is said; «not known» on the page and in the CSV');
  }
  { // a refused file then a good one in the same tab; other types; axe light and dark
    const [ctx, pg] = await open();
    await choose(pg, [D('r02-protected.xlsx')]);
    assert.ok((await optsText(pg)).includes('r02-protected.xlsx is protected with a password to open'), 'protected alone: said');
    await pg.setInputFiles('#file', D('s03-rules.xlsx')); await ready(pg);
    assert.ok((await optsText(pg)).includes('Data validation: Microsoft’s steps'), 'after a refused file the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm, \.xltx, \.xltm, \.xls or \.xlsb file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, [D('s06-odd.xlsx'), D('s07-none.xlsx')]);
    await pg.click('.fx-file details.fx-links summary');
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the tables, the open hyperlinks and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a protected file then a good one in the same tab; other types skipped in words; axe 0 light/dark with the tables and a result');
  }
  { // keyboard only: picker, Save as, the BOM box, Save list, then the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('s02-names.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName)); }
    assert.ok(tabs < 40 && ['fx-out', 'fx-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, Save as, the BOM box, the tables, Save list, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the tables and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      // before a file is chosen the options are as high as the room kept for them (--o in style.css): nothing under them moves
      const room = await WAIT.settled(pg, () => { const o = document.querySelector('#options'); return [o.getBoundingClientRect().height, parseFloat(getComputedStyle(o).getPropertyValue('--o'))]; });
      assert.ok(room[1] > 0 && Math.abs(room[0] - room[1]) <= 0.5, `${w} px: the example row is ${room[0]} px high, ${room[1]} px kept for it`);
      await choose(pg, [D('s01-cells.xlsx'), D('s05-data.xlsx')]);
      assert.deepEqual(await pg.$$eval('#options summary', (l) => l.map((x) => x.getBoundingClientRect().height).filter((h) => h < 48)), [], `${w} px: a line that folds under 48 px high`);
      // on a phone each row is a block of labelled lines: no table of places or files scrolls sideways; on a wide screen a table
      const cards = await pg.$$eval('#options .xl-cards', (l) => l.filter((b) => b.checkVisibility()).map((b) => { const td = b.querySelector('td'); return [b.scrollWidth - b.clientWidth > 1, getComputedStyle(td).display, getComputedStyle(td, '::before').content]; }));
      assert.ok(cards.length > 0 && cards.every((x) => (w < 1000 ? !x[0] && x[1] === 'block' && x[2].includes(': ') : x[1] === 'table-cell')), `${w} px: the tables as labelled lines on a phone only: ` + JSON.stringify(cards));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the tables`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the tables and the result; the example row as high as the room kept for it; lines that fold 48 px high');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Read only: the workbook is not changed, and no link is broken or updated. It lists what is written in the file; macros, Power Query and references built from text are not looked at.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'What it does not look at', 'There is no automatic way to find all workbook links in a workbook.', 'cannot be undone', 'not checked with real files', '20,000', '2,048 MiB', '200,000', 'Stop', 'INDIRECT'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every|each|all|any|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|finds all|every link)\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits.filter((x) => !/^(each|every|all|any)$/i.test(x)), [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (Not tested, what it does not look at, Microsoft’s words, limits), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { xlsxLinksChecks, xlsxLinksNodeChecks, samples };

if (require.main === module) { // alone: node tests/xlsx-links-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await xlsxLinksChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('FIND EXTERNAL LINKS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('FIND EXTERNAL LINKS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
