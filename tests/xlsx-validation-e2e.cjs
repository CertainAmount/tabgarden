// Browser checks for List Data Validation Rules in Excel, on the made-up workbooks of
// research/list-data-validation-rules-in-excel/make_samples.py (made into a temporary folder) and the workbooks saved by
// Excel and other programs in fixtures/public-samples/xlsx-data-validation. The CSV the page saves and the text Copy
// table puts on the clipboard are read back here and judged by research/list-data-validation-rules-in-excel/check.py (a
// second reader in Python, nothing shared with the page), rule by rule against the answers written down with the
// samples. Called from e2e.cjs (sections list-data-validation-rules-in-excel and list-data-validation-rules-in-excel-node),
// or alone on a built site: node tests/xlsx-validation-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/list-data-validation-rules-in-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-data-validation');
const ID = 'list-data-validation-rules-in-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./xlsx-validation-samples.cjs');

function validationNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-validation.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-validation.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// one CSV (RFC 4180 quoting, CRLF) or the copied text (the same with tabs) to rows
function parseRows(text, sep) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"' && f === '') q = true; else if (c === sep) { row.push(f); f = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// the page's list as check.py's: { file: [[sheet, range, type, condition, source, items, item count, problem,
// in-cell drop-down, formula 1, formula 2]] }; rows without a type (a file not read, the stop line) left out
const COLS = ['Sheet', 'Range', 'Type', 'Condition', 'Source', 'Items', 'Item count', 'Problem', 'In-cell dropdown', 'Formula 1', 'Formula 2'];
function gotOf(text, sep) {
  const [head, ...rows] = parseRows(text.replace(/^\ufeff/, ''), sep);
  const out = {};
  for (const r of rows) {
    const file = head.indexOf('File') >= 0 ? r[head.indexOf('File')] : '';
    out[file] ||= [];
    if (!r[head.indexOf('Type')]) continue;
    out[file].push(COLS.map((c) => r[head.indexOf(c)]));
  }
  return out;
}

async function validationChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-dv-out-'));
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#dv-ready, #dv-error'), 'the list');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const all = Object.keys(EXP).sort(), books = all.filter((f) => !EXP[f].refuse);
  const ruleCount = books.reduce((a, f) => a + EXP[f].rules.length, 0);
  const sectionOf = async (pg, name) => (await pg.$$eval('.dv-file', (l) => l.map((s) => [s.querySelector('.dv-name').textContent, s.dataset.file]))).find((x) => x[0] === name)[1];
  const tableOf = (pg, k) => pg.$$eval(`.dv-file[data-file="${k}"] .dv-table tbody tr`, (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));

  try {
  { // every made-up file at once: each refusal said, the tables, the notes, the broken rules alone; Copy table and the
    // CSV judged rule by rule; no request while reading
    const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] }); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    filled(await pg.$eval('#options', (e) => { const c = e.cloneNode(true); c.querySelectorAll('.dv-table').forEach((x) => x.remove()); return c.textContent; }), 'the list');
    for (const must of ['r01-empty.xlsx is empty (0 bytes).', 'r02-protected.xlsx is protected with a password to open', 'r03-old.xls is an Excel 97–2003 workbook (.xls), which this page does not read.', 'r04-cut.xlsx is damaged or cut off', 'r05-binary.xlsb is an Excel binary workbook (.xlsb)',
      'r06-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook', 'r07-no-workbook.xlsx is a ZIP file without a workbook in it', 'r08-sheet.ods is an OpenDocument spreadsheet (.ods)', 'r09-many-gt.xlsx has a tag with more than 16 “>” characters inside its quoted values',
      `Files read: ${books.length} of ${all.length}. They were not changed.`,
      'No data validation rule was found on any sheet this page reads.', 'Data validation rules found: 27. By type: Any value 2, Whole number 6, Decimal 4, List 3, Date 6, Time 2, Text length 2, Custom 2.',
      'Broken rules: 15. The Problem column says what is missing or empty.', 'No rule here is broken: the names, sheets, tables and linked files the rules name are all in the workbook.',
      'Drop-down lists whose items are not all listed: 3. The Notes column says why for each.', 'Drop-down lists whose items are not all listed: 4.', 'Each drop-down list here has its items listed.',
      'Rules shown: the first 200 of 3,001', 'Rules not shown here: 2,801. Copy table and the saved list have them.',
      'Lists through a name whose range has no $ (it moves with the cell that uses it): 1.', 'Lists whose source cells include formulas saved without their value: 2.', 'Rules over more than one cell whose reference has no $: 2.',
      'Rules with a broken formula: 13.', 'Rules whose list takes its items from cells that hold no value: 2.', 'Lists with more than 1,000 items: 1.', 'Lists given by a formula such as INDIRECT or OFFSET: 2.', 'Lists in another workbook: 1.',
      'Lists from cells that are not one row or one column: 1.', 'Rules over a cell that another rule on the same sheet covers too: 6.', 'Rules whose error alert is off: 1.', 'Rules that check nothing and only show a message: 1.', 'Rules that check nothing and show no message: 1.',
      'Rules kept in a sheet’s extension list (x14): 1.', 'Rules on hidden or very hidden sheets: 2.', 'Lists whose sheet keeps its rows out of order in the file: 1.',
      'Copy table and the saved list also have the drop-down setting, the input message, the error alert and both formulas.', 'Whole number between 1 and 10', 'Date equal to 1900-02-29', 'Date greater than or equal to 1904-01-01', 'Time between 09:00:00 and 18:00:00',
      'Colors → Lists!$B$1:$B$3', 'Table1[Fruit] → Lists!A13:A15', 'Lists!#REF!', 'Another workbook: file:///C:/Data/Codes.xlsx', 'Broken: no name “Missing” in this workbook', 'Empty: none of the 5 source cells holds a value', 'Other (very hidden)', '서울; 부산'])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 6000));
    for (const never of ['every list has items', 'data validation rules in v', 'The table has', 'scroll it sideways', ' 1 rules', ' 1 rows'])
      assert.ok(!t.includes(never), 'the list says: ' + never);
    assert.equal(await pg.$$eval('.dv-scroll', (l) => l.length), 1, 'the sentence on the other columns is said once, not with each file');
    assert.ok(!t.includes('v01-types.xlsx. By type') && !(await pg.$$eval('.dv-summary', (l) => l.some((e) => /\.xls/.test(e.textContent)))), 'the line under a file’s name does not repeat the name');
    // the table of v02: every column on the screen as the reader gives it: Sheet, Range, Rule, Items, Source, Item count
    // (no Problem column: no rule of v02 is broken)
    const k02 = await sectionOf(pg, 'v02-sources.xlsx');
    const tb = await tableOf(pg, k02);
    const heads = (k) => pg.$$eval(`.dv-file[data-file="${k}"] .dv-table thead th`, (l) => l.map((e) => e.textContent));
    assert.deepEqual(await heads(k02), ['Sheet', 'Range', 'Rule', 'Items', 'Source', 'Item count', 'Notes'], 'v02: the columns on the screen');
    const hidden = { Other: 'Other (very hidden)' }; // (Lists, the hidden sheet, holds no rule; Other is very hidden)
    assert.deepEqual(tb.map((r) => r.slice(0, 6)), EXP['v02-sources.xlsx'].rules.map((r) => [hidden[r[0]] || r[0], r[1], r[2], r[5], r[4], r[6]]), 'v02: the table: ' + JSON.stringify(tb));
    // broken rows marked; only the broken ones when ticked
    const k03 = await sectionOf(pg, 'v03-broken.xlsx');
    assert.deepEqual(await heads(k03), ['Sheet', 'Range', 'Rule', 'Problem', 'Items', 'Source', 'Item count', 'Notes'], 'v03: Problem before Items in a file with a broken rule');
    assert.deepEqual((await tableOf(pg, k03)).slice(0, 2).map((r) => [r[2], r[5]]), [['List', '#REF!'], ['List', 'Lists!#REF!']], 'v03: a broken list shows its formula as Source, #REF! and all');
    assert.equal(await pg.$$eval(`.dv-file[data-file="${k03}"] tr.dv-bad`, (l) => l.length), 15, 'v03: the 15 broken rows are marked');
    await pg.check('#dv-only-bad');
    const bad = await tableOf(pg, k03);
    assert.equal(bad.length, 15, 'only the broken rules: 15 rows');
    assert.ok(bad.every((r) => r[3] !== ''), 'only the broken rules: each with its problem');
    assert.ok((await optsText(pg)).includes('Broken rules: 15'), 'the caption says so');
    assert.equal(await pg.$$eval(`.dv-file[data-file="${await sectionOf(pg, 'v02-sources.xlsx')}"] .dv-table`, (l) => l.length), 0, 'a file with no broken rule shows no table then');
    await pg.uncheck('#dv-only-bad');
    assert.equal((await tableOf(pg, k03)).length, 17, 'unticked: all 17 rules again');
    assert.equal(await pg.$eval('#dv-looked', (e) => e.open), false, 'the read / not read list folded when rules were found');
    // Copy table: the clipboard holds every rule, judged by check.py
    await pg.click('#dv-copy');
    await until(pg, () => /^Copied the table/.test((document.querySelector('#dv-copied') || {}).textContent || ''), 'the copy sentence');
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    fs.writeFileSync(path.join(tmp, 'clip.json'), JSON.stringify(gotOf(clip, '\t')));
    let j = judge(DEV, ['--got', path.join(tmp, 'clip.json')]);
    assert.equal(j.status, 0, 'check.py on the copied table:\n' + j.stdout + j.stderr);
    const crows = parseRows(clip, '\t').slice(1), ch = parseRows(clip, '\t')[0];
    assert.equal(crows.filter((r) => r[ch.indexOf('Type')]).length, ruleCount, 'the copied table: a row per rule');
    assert.ok(crows.some((r) => r[0] === 'v08-none.xlsx' && r[ch.indexOf('Notes')] === 'No data validation rule was found on the sheets this page reads.'), 'the copied table names the file without a rule');
    assert.ok((await pg.$eval('#dv-copied', (e) => e.textContent)).includes(`Rows under the header: ${crows.length.toLocaleString('en-US')}.`), 'the copy sentence counts the rows');
    assert.equal(await pg.$eval('#dv-bom-box', (e) => e.getBoundingClientRect().height), 0, 'the BOM box is not shown while .xlsx is chosen');
    await pg.selectOption('#dv-out', 'csv');
    assert.ok(await pg.$eval('#dv-bom-box', (e) => e.getBoundingClientRect().height > 0), 'the BOM box shows once CSV is chosen');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['validation-rules.csv'], 'one CSV for several files');
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    fs.writeFileSync(path.join(tmp, 'got.json'), JSON.stringify(gotOf(text, ',')));
    for (const f of all.filter((x) => EXP[x].refuse)) assert.ok(new RegExp(`(^|\\r\\n)${f.replace(/\./g, '\\.')},,,,,,,,,,,,,,,"?Not read: `).test(text), `the CSV names ${f} as not read`);
    j = judge(DEV, ['--got', path.join(tmp, 'got.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV:\n' + j.stdout + j.stderr);
    assert.ok((await said(pg)).includes(`validation-rules.csv: one row per rule (rules: ${ruleCount.toLocaleString('en-US')})`), 'the line after saving');
    assert.ok((await said(pg)).includes('cells start with =, +, - or @'), 'the cells that start like a formula are said'); // (the shared sentence cxFormula, after saving)
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up files at once (${all.length - books.length} refused, each in words): the tables and notes on the page, the 15 broken rules marked and shown alone; Copy table and the CSV of ${ruleCount} rules the same as check.py and the answers, rule by rule`);
  }
  { // the .xlsx of one file: three sheets, every cell text, no formula; the files saved by Excel, judged the same way
    const [ctx, pg] = await open();
    await choose(pg, [D('v02-sources.xlsx')]);
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['v02-sources-validation-rules.xlsx'], 'named after the workbook');
    const xb = await blobOf(pg, l[0][1]), xp = path.join(tmp, 'x.xlsx'); fs.writeFileSync(xp, xb);
    const info = JSON.parse(execFileSync('python3', ['-I', '-c', `import zipfile,re,json,sys
z=zipfile.ZipFile(sys.argv[1]); s=sorted(n for n in z.namelist() if n.startswith('xl/worksheets/') and n.endswith('.xml'))
c=[m for n in s for m in re.findall(r'<c [^>]*>', z.read(n).decode())]
print(json.dumps({'sheets':len(s),'cells':len(c),'text':sum(1 for x in c if 't="inlineStr"' in x),'formulas':sum(z.read(n).decode().count('<f') for n in s),'rules':sum(z.read(n).decode().count('<dataValidation') for n in s),'rows':[z.read(n).decode().count('<row ') for n in s]}))`, xp], { encoding: 'utf8' }));
    assert.deepEqual([info.sheets, info.formulas, info.rules, info.text], [3, 0, 0, info.cells], '.xlsx: three sheets, no formula, no rule, every cell text: ' + JSON.stringify(info));
    assert.equal(info.rows[0], 1 + EXP['v02-sources.xlsx'].rules.length, '.xlsx: a row per rule under the header');
    assert.ok(info.rows[1] > 20, '.xlsx: the items of the lists on the Items sheet: ' + info.rows[1]);
    const real = fs.readdirSync(PUB).filter((f) => /\.xls[xm]$/.test(f)).sort();
    await choose(pg, real.map((f) => path.join(PUB, f)));
    await pg.selectOption('#dv-out', 'csv');
    [cls, st] = await start(pg);
    l = await links(pg);
    fs.writeFileSync(path.join(tmp, 'pub.json'), JSON.stringify(gotOf((await blobOf(pg, l[0][1])).toString('utf8'), ',')));
    const j = judge(PUB, ['--got', path.join(tmp, 'pub.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV of the public samples:\n' + j.stdout + j.stderr);
    await ctx.close();
    out.push(`.xlsx: Rules, Items and Notes, every cell text, no formula; ${real.length} workbooks saved by Excel and Apache POI: the page’s CSV the same as check.py`);
  }
  { // Stop: the rules found before it stay, marked. Two files: v05-many.xlsx (3,001 rules, read whole) and 2,000 rules
    // over a column of 300,000 values, Stop pressed while the second file is read
    const big = path.join(tmp, 'm300k.xlsx');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', big, '300000', '2000'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#dv-stop', (re) => { const t = (document.querySelector('#dv-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) > Number(m[2]) * 0.3 && Number(m[1]) < Number(m[2]) * 0.9; }, '^Reading file 2 of 2: .* · part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', [D('v05-many.xlsx'), big]);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const t = await optsText(pg);
    assert.ok((await pg.$eval('.dv-file[data-file="1"]', (e) => e.textContent)).includes('Data validation rules found: 3,001.'), 'the file read before Stop keeps its rules: ' + t.slice(0, 2000));
    const stx = await pg.$eval('.dv-file[data-file="2"] .dv-stopped', (e) => e.textContent);
    assert.ok(/^Stopped — partial\. Rules found before Stop: [\d,]+\. The rest of this file, and the items of its drop-down lists, were not read\./.test(stx), 'the file is marked: ' + stx);
    const st2 = await pg.$eval('.dv-file[data-file="2"]', (e) => e.textContent);
    assert.ok(!st2.includes('No data validation rule was found on any sheet') && !st2.includes('No rule here is broken') && !st2.includes('Each drop-down list here'), '«no rule», «none broken» or «every list» said of the stopped file: ' + st2.slice(0, 1500));
    assert.ok((await pg.$eval('#dv-stopped', (e) => e.textContent)).startsWith('Reading stopped.'), 'the stop sentence');
    await pg.selectOption('#dv-out', 'csv');
    await start(pg);
    const l = await links(pg);
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    assert.equal(text.split('\r\n').filter((x) => x.startsWith('v05-many.xlsx,')).length, 3001, 'the CSV holds the 3,001 rules read before Stop');
    assert.ok(/Stopped — partial: the rules above were found before Stop\.\r\n$/.test(text), 'the CSV ends with the stop line');
    assert.ok((await said(pg)).includes('Reading was stopped, so the list holds the rules found before Stop.'), 'said after saving');
    await ctx.close();
    out.push('Stop while reading the second of two files (2,000 rules over 300,000 values, tab slowed 4 times): the first file’s 3,001 rules kept, on the page and in the CSV; the second marked stopped — partial, not «no rule»');
  }
  { // Stop before any rule reached the page (the sheet of 300,000 values comes before the sheet of rules): «no rule» is
    // not said of a file not read to the end
    const f = path.join(tmp, 'm-late.xlsx'), name = path.basename(f);
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', f, '300000', '10', '--late'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#dv-stop', (re) => { const t = (document.querySelector('#dv-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) >= 1 && Number(m[1]) < Number(m[2]) * 0.3; }, 'part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', f);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const t = await optsText(pg);
    assert.ok(/Stopped — partial\. Rules found before Stop: 0\./.test(t), 'marked stopped: ' + t.slice(0, 2000));
    assert.ok(!t.includes('No data validation rule was found on any sheet'), '«no rule» said of a file not read to the end: ' + t.slice(0, 2000));
    assert.ok(t.includes('No data validation rule was found in what was read; the file was not read to the end, so whether it has rules is not known.') && t.includes(name), 'not known, in words: ' + t.slice(0, 2000));
    await ctx.close();
    out.push('Stop before the first rules (300,000 values before the rules, tab slowed 4 times): «no rule» is not said; «not known» instead');
  }
  { // a refused file then a good one in the same tab; other types; axe light and dark
    const [ctx, pg] = await open();
    await choose(pg, [D('r02-protected.xlsx')]);
    assert.ok((await optsText(pg)).includes('r02-protected.xlsx is protected with a password to open'), 'protected alone: said');
    assert.equal(await pg.$eval('#dv-copy', (e) => e.disabled), true, 'Copy table is off when there is no rule');
    await pg.setInputFiles('#file', D('v04-1904.xlsx')); await ready(pg);
    assert.ok((await optsText(pg)).includes('v04-1904.xlsxData validation rules found: 2.'), 'after a refused file the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm, \.xltx, \.xltm, \.xls, \.xlsb or \.ods file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, [D('v03-broken.xlsx'), D('v08-none.xlsx')]);
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the tables and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a protected file then a good one in the same tab; other types skipped in words; axe 0 light/dark with the tables and a result');
  }
  { // keyboard only: picker, Save as, the BOM box, the broken-only box, Copy table, Save list, then the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('v03-broken.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) {
      await pg.keyboard.press('Tab'); const id = await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName); seen.push(id);
      if (id === 'dv-only-bad') { await pg.keyboard.press('Space'); assert.equal(await pg.$eval('#dv-only-bad', (e) => e.checked), true, 'keyboard: the broken-only box ticks'); }
      // (Save as is a select: CSV chosen on it, the BOM box comes next)
      if (id === 'dv-out' && !seen.includes('csv')) { assert.ok(!seen.includes('dv-bom'), 'keyboard: the BOM box is skipped while .xlsx is chosen'); await pg.selectOption('#dv-out', 'csv'); seen.push('csv'); }
    }
    assert.ok(tabs < 40 && ['dv-out', 'dv-bom', 'dv-only-bad', 'dv-copy'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    assert.ok(seen.indexOf('dv-bom') === seen.indexOf('csv') + 1, 'keyboard: the BOM box right after Save as once CSV is chosen: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, Save as, the BOM box, the broken-only box, Copy table, the table, Save list, download');
  }
  { // 360, 320, 1280 and 1440 px: no sideways page scroll with the tables and after the run. On a phone each rule is a
    // block of labelled lines: the sheet, the range and the items (or the problem) are in view without scrolling
    // sideways. On a wide screen the Problem column is not cut. Save list in view after choosing
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('v01-types.xlsx'), D('v02-sources.xlsx'), D('v03-broken.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the tables`);
      // each table box: not wider than its box, and the cells that matter inside it
      const boxes = await pg.$$eval('.dv-table', (l) => l.map((e) => {
        const b = e.getBoundingClientRect(), row = e.querySelector('tbody tr');
        const cell = (h) => { const c = row && row.querySelector(`td[data-h="${h}"]`); if (!c) return null; const r = c.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, h: r.height, cut: c.scrollWidth > c.clientWidth + 1 }; };
        const cut = [...e.querySelectorAll('td')].filter((c) => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > b.right + 1).map((c) => c.dataset.h);
        // a word broken inside (Sheet / 1, B10:B1 / 6): a letter on another line than the letter before it in one word
        // (after a hyphen is a place the browser may break any text, as in 2024-03- / 15: not counted)
        const rg = document.createRange();
        for (const td of e.querySelectorAll('td')) { const tn = td.firstChild; if (!tn || tn.nodeType !== 3) continue; let top = null; for (let i = 0; i < tn.data.length; i++) { if (/\s/.test(tn.data[i])) { top = null; continue; } rg.setStart(tn, i); rg.setEnd(tn, i + 1); const y = Math.round(rg.getBoundingClientRect().top); if (top !== null && y !== top && tn.data[i - 1] !== '-') { cut.push(td.dataset.h + ' split: ' + tn.data.slice(0, 40)); break; } top = y; } }
        // a short Rule (34 letters or fewer, as "Decimal between =D2 and =F2") on one line: wrapped as "Text length
        // greater / than 0" it showed 7 rules in the box instead of 11 at 1440 px (2026-12-17)
        const wrapped = [...e.querySelectorAll('td[data-h="Rule"]')].filter((c) => { if (c.textContent.length > 34) return false; const g = document.createRange(); g.selectNodeContents(c); const lh = parseFloat(getComputedStyle(c).lineHeight); return g.getBoundingClientRect().height > lh * 1.5; }).map((c) => c.textContent);
        return { sw: e.scrollWidth, cw: e.clientWidth, l: b.left, r: b.right, sheet: cell('Sheet'), range: cell('Range'), items: cell('Items'), problem: cell('Problem'), cut, wrapped };
      }));
      for (const [i, b] of boxes.entries()) {
        // (2026-12-17: also on a wide screen: the columns fit the box, the long ones wrapped; Notes was cut at 1440 px)
        assert.ok(b.sw <= b.cw + 1, `${w} px table ${i + 1}: no sideways scroll in its box (${b.sw} > ${b.cw})`);
        if (w >= 1000) assert.deepEqual(b.wrapped, [], `${w} px table ${i + 1}: short rules on more than one line`);
        if (w >= 1000) assert.deepEqual(b.cut, [], `${w} px table ${i + 1}: cells cut or words broken inside: ${JSON.stringify(b.cut).slice(0, 300)}`);
        for (const k of ['sheet', 'range', ...(b.problem ? ['problem'] : ['items'])]) {
          const c = b[k];
          if (k === 'items' && c && c.h === 0) continue; // (a rule with no items: its empty line is left out on a phone)
          assert.ok(c && c.w > 0 && c.l >= b.l - 1 && c.r <= b.r + 1, `${w} px table ${i + 1}: ${k} in view: ${JSON.stringify(c)} in ${b.l}–${b.r}`);
          if (k === 'problem') assert.ok(!c.cut, `${w} px table ${i + 1}: the problem is not cut: ${JSON.stringify(c)}`);
        }
      }
      assert.ok(await pg.$eval('#run', (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }), `${w} px: Save list is shown`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320, 1280 and 1440 px: no sideways page scroll with the tables and the result; on a phone the table scrolls in its box, and the page says so');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Read only: the workbook is not changed. No formula is calculated: a list made by INDIRECT or OFFSET shows its formula, and a list kept in another workbook shows that file’s name.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'Copy table', 'Save list', 'Show only broken rules', '20,000', '2,048 MiB', '100,000', '1,000 items', 'Stop', 'INDIRECT', '#REF!', 'Find External Links in Excel', 'XLS to XLSX', 'does not calculate'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|finds all|every rule in any|all rules in any)\b/i;
    const hits = own.match(new RegExp(banned.source, 'gi')) || [];
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (Not tested, limits, what is not calculated, the neighbours), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { validationChecks, validationNodeChecks, samples };

if (require.main === module) { // alone: node tests/xlsx-validation-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await validationChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('LIST DATA VALIDATION E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('LIST DATA VALIDATION E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
