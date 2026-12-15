// Browser checks for Extract Hyperlinks from Excel, on the made-up workbooks of
// research/extract-hyperlinks-from-excel/make_samples.py (made into a temporary folder) and the workbooks saved by Excel
// in fixtures/public-samples/xlsx-hyperlinks. The CSV the page saves and the text Copy table puts on the
// clipboard are read back here and judged by research/extract-hyperlinks-from-excel/check.py (a second reader in
// Python, nothing shared with the page), link by link against the answers written down with the samples. Called from
// e2e.cjs (sections extract-hyperlinks-from-excel and extract-hyperlinks-from-excel-node), or alone on a built site:
// node tests/xlsx-hyperlinks-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/extract-hyperlinks-from-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-hyperlinks');
const ID = 'extract-hyperlinks-from-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./xlsx-hyperlinks-samples.cjs');

function hyperlinksNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-hyperlinks.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-hyperlinks.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the words of the saved list back to the reader's codes (src/xlsx-hyperlinks-sheet.js TYPE and FROM)
const TYPE = { Web: 'web', Email: 'mail', 'File or folder': 'file', 'In this workbook': 'inside', Other: 'other', 'No address': 'missing', 'Worked out by the formula': 'computed' };
const FROM = { 'Cell link': 'link', 'HYPERLINK formula': 'formula', 'Shape or picture': 'shape' };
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
// the page's list as check.py's: { file: { rows: [[sheet, cell, text, address, location, type, from, tooltip]] } }
function gotOf(text, sep) {
  const [head, ...rows] = parseRows(text.replace(/^﻿/, ''), sep);
  const col = (n) => head.indexOf(n), out = {};
  for (const r of rows) {
    const file = col('File') >= 0 ? r[col('File')] : '';
    const g = (out[file] ||= { rows: [] });
    if (!r[col('Type')]) { if (/^Not read: /.test(r[col('Notes')])) g.refuse = 'not read'; continue; } // a file not read, or the stop line
    g.rows.push([r[col('Sheet')], r[col('Cell')], r[col('Text')], r[col('Address')], r[col('Place in workbook')], TYPE[r[col('Type')]], FROM[r[col('From')]], r[col('Tooltip')]]);
  }
  for (const [k, g] of Object.entries(out)) if (g.refuse) out[k] = { refuse: g.refuse };
  return out;
}

async function hyperlinksChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hl-out-'));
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#eh-ready, #eh-error'), 'the list');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const all = Object.keys(EXP).sort(), books = all.filter((f) => !EXP[f].refuse);
  const linkCount = books.reduce((a, f) => a + EXP[f].rows.length, 0);

  try {
  { // every made-up file at once: each refusal said, the tables, the notes; Copy table and the CSV judged link by link;
    // no address drawn as a link; no request while reading
    const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] }); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    // the sentences are checked for empty fills; the table cells hold the workbook's own text as it is (h04's A12 formula
    // is written with a space before its comma), so they are left out of that check and their text is checked below
    filled(await pg.$eval('#options', (e) => { const c = e.cloneNode(true); c.querySelectorAll('.eh-table').forEach((x) => x.remove()); return c.textContent; }), 'the list');
    assert.ok(t.includes('HYPERLINK( "https://example.com/space" , "Sp")'), 'a formula cell shows the formula as written, its spaces kept');
    for (const must of ['r01-empty.xlsx is empty (0 bytes).', 'r02-protected.xlsx is protected with a password to open', 'r03-old.xls is an Excel 97–2003 workbook (.xls), which this page does not read. XLS to XLSX on this site keeps', 'r04-cut.xlsx is damaged or cut off', 'r05-binary.xlsb is an Excel binary workbook (.xlsb)',
      'r06-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook', 'r07-no-workbook.xlsx is a ZIP file without a workbook in it', `Read ${books.length} of ${all.length} files. They were not changed, and no address was opened.`,
      'No hyperlink was found in h07-none.xlsx: no cell link, HYPERLINK formula or linked shape', '9 links in h01-web.xlsx. By type: Web 7, Email 1, Other 1.', 'The first 200 of 5,000 links', '4,800 more links are not shown here; Copy table and the saved list have them too.',
      'HYPERLINK formulas whose address is worked out by the formula when the workbook calculates: 2.', 'Formulas with more than one HYPERLINK call: 1.', 'Links whose address is not in the file (their relationship is missing): 1.',
      'Sheets in the workbook’s list that could not be read (no part, or a part of a kind this page does not read): 1.', 'Links on a cell inside a merged range: 1.', 'Links over a range of cells: 1.', 'Links on an empty cell, shown with the link’s own display text: 1.',
      'such as javascript: or tel:): 1. They are shown as text; nothing on this page opens them.', 'The table has 10 columns; on a narrow screen, scroll it sideways', 'javascript:alert(1)', 'shape “Button 1”', '안내 문서', 'Open the report a\tb Page 1', 'https://example.com/invoice[U+202E]fdp.exe', 'Invoice[U+200B]',
      'Links whose address, text or tooltip holds characters that turn text around or are not seen (such as U+202E, which shows the letters after it backwards): 1.'])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 5000));
    assert.ok(!t.includes('\u202e'), 'the table shows no direction control as it is');
    // the table of h01: the cells, texts, addresses and types as the reader gives them
    const sec = await pg.$$eval('.eh-file', (l) => l.map((s) => [s.querySelector('.eh-name').textContent, s.dataset.file]));
    const k01 = sec.find((x) => x[0] === 'h01-web.xlsx')[1];
    const tb = await pg.$$eval(`.eh-file[data-file="${k01}"] .eh-table tbody tr`, (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
    assert.deepEqual(tb.map((r) => [r[0], r[1], r[2], r[3], r[5]]).sort(), EXP['h01-web.xlsx'].rows.map((r) => [r[0], r[1], r[2], r[3], { web: 'Web', mail: 'Email', other: 'Other' }[r[5]]]).sort(), 'h01: the table: ' + JSON.stringify(tb));
    assert.equal(await pg.$$eval('#eh-list a', (l) => l.length), 0, 'no address in the list is drawn as a link');
    assert.equal(await pg.$eval('#eh-looked', (e) => e.open), false, 'the read / not read list folded when links were found');
    // Copy table: the clipboard holds every link, judged by check.py
    await pg.click('#eh-copy');
    await until(pg, () => /^Copied the table/.test((document.querySelector('#eh-copied') || {}).textContent || ''), 'the copy sentence');
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    fs.writeFileSync(path.join(tmp, 'clip.json'), JSON.stringify(gotOf(clip, '\t')));
    let j = judge(DEV, ['--expected', path.join(DEV, 'expected.json'), '--got', path.join(tmp, 'clip.json')]);
    assert.equal(j.status, 0, 'check.py on the copied table:\n' + j.stdout + j.stderr);
    // the rows: one per link, one per file not read, and one line for a file read without a link or not read to the end
    const crows = parseRows(clip, '\t').slice(1), ch = parseRows(clip, '\t')[0];
    assert.equal(crows.filter((r) => r[ch.indexOf('Type')]).length, linkCount, 'the copied table: a row per link');
    assert.ok(crows.some((r) => r[0] === 'h07-none.xlsx' && /^No hyperlink was found: /.test(r[ch.indexOf('Notes')])), 'the copied table names the file without a link');
    assert.ok((await pg.$eval('#eh-copied', (e) => e.textContent)).includes(`a header and ${crows.length.toLocaleString('en-US')} rows`), 'the copy sentence counts the rows');
    await pg.selectOption('#eh-out', 'csv');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['hyperlinks.csv'], 'one CSV for several files');
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    fs.writeFileSync(path.join(tmp, 'got.json'), JSON.stringify(gotOf(text, ',')));
    for (const f of all.filter((x) => EXP[x].refuse)) assert.ok(new RegExp(`(^|\\r\\n)${f.replace(/\./g, '\\.')},,,,,,,,,,"?Not read: `).test(text), `the CSV names ${f} as not read`);
    j = judge(DEV, ['--expected', path.join(DEV, 'expected.json'), '--got', path.join(tmp, 'got.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV:\n' + j.stdout + j.stderr);
    assert.ok((await said(pg)).includes(`hyperlinks.csv: ${linkCount.toLocaleString('en-US')} links, one row each`), 'the line after saving');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up files at once (${all.length - books.length} refused, each in words): the tables and notes on the page, no address drawn as a link; Copy table and the CSV of ${linkCount} links the same as check.py and the answers, link by link`);
  }
  { // the .xlsx of one file: two sheets, every cell text, no formula, no link; the files saved by Excel, judged the same way
    const [ctx, pg] = await open();
    await choose(pg, [D('h04-formulas.xlsx')]);
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['h04-formulas-hyperlinks.xlsx'], 'named after the workbook');
    const xb = await blobOf(pg, l[0][1]), xp = path.join(tmp, 'x.xlsx'); fs.writeFileSync(xp, xb);
    const info = JSON.parse(execFileSync('python3', ['-I', '-c', `import zipfile,re,json,sys
z=zipfile.ZipFile(sys.argv[1]); s=[n for n in z.namelist() if n.startswith('xl/worksheets/') and n.endswith('.xml')]
c=[m for n in s for m in re.findall(r'<c [^>]*>', z.read(n).decode())]
print(json.dumps({'sheets':len(s),'cells':len(c),'text':sum(1 for x in c if 't="inlineStr"' in x),'formulas':sum(z.read(n).decode().count('<f') for n in s),'links':sum(z.read(n).decode().count('<hyperlink') for n in s)+sum(1 for n in z.namelist() if '_rels/sheet' in n),'rows':z.read('xl/worksheets/sheet1.xml').decode().count('<row ')}))`, xp], { encoding: 'utf8' }));
    assert.deepEqual([info.sheets, info.formulas, info.links, info.text], [2, 0, 0, info.cells], '.xlsx: two sheets, no formula, no link, every cell text: ' + JSON.stringify(info));
    assert.equal(info.rows, 1 + EXP['h04-formulas.xlsx'].rows.length, '.xlsx: a row per link under the header');
    const real = fs.readdirSync(PUB).filter((f) => /\.xls[xm]$/.test(f)).sort();
    await choose(pg, real.map((f) => path.join(PUB, f)));
    await pg.selectOption('#eh-out', 'csv');
    [cls, st] = await start(pg);
    l = await links(pg);
    fs.writeFileSync(path.join(tmp, 'pub.json'), JSON.stringify(gotOf((await blobOf(pg, l[0][1])).toString('utf8'), ',')));
    const j = judge(PUB, ['--got', path.join(tmp, 'pub.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV of the public samples:\n' + j.stdout + j.stderr);
    await ctx.close();
    out.push(`.xlsx: Links and Notes, every cell text, no formula, no link; ${real.length} workbooks saved by Excel: the page’s CSV the same as check.py`);
  }
  { // Stop: the links found before it stay, marked. Two files: h09-many.xlsx (5,000 links, read whole) and a sheet of
    // 100,000 linked rows (the rows of a sheet reach the page when its second reading ends), Stop pressed while the
    // second file is read
    const big = path.join(tmp, 'm100k.xlsx');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', big, '100000'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#eh-stop', (re) => { const t = (document.querySelector('#eh-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) > Number(m[2]) * 0.3 && Number(m[1]) < Number(m[2]) * 0.9; }, '^Reading file 2 of 2: .* · part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', [D('h09-many.xlsx'), big]);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const t = await optsText(pg);
    assert.ok(t.includes('5,000 links in h09-many.xlsx.'), 'the file read before Stop keeps its links: ' + t.slice(0, 2000));
    const st = await pg.$eval('.eh-file[data-file="2"] .eh-stopped', (e) => e.textContent);
    assert.ok(/^Stopped — partial: [\d,]+ links were found before Stop/.test(st), 'the file is marked: ' + st);
    assert.ok(!t.includes('No hyperlink was found in m100k.xlsx:'), '«no hyperlink» said of the stopped file');
    assert.ok((await pg.$eval('#eh-stopped', (e) => e.textContent)).startsWith('Reading stopped.'), 'the stop sentence');
    await pg.selectOption('#eh-out', 'csv');
    await start(pg);
    const l = await links(pg);
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    assert.equal(text.split('\r\n').filter((x) => x.startsWith('h09-many.xlsx,')).length, 5000, 'the CSV holds the 5,000 links read before Stop');
    assert.ok(/Stopped — partial: the links above were found before Stop\.\r\n$/.test(text), 'the CSV ends with the stop line');
    assert.ok((await said(pg)).includes('Reading was stopped, so the list holds the links found before Stop.'), 'said after saving');
    await ctx.close();
    out.push('Stop while reading the second of two files (100,000 linked rows, tab slowed 4 times): the first file’s 5,000 links kept, on the page and in the CSV; the second marked stopped — partial, not «no hyperlink»');
  }
  { // Stop before any link reached the page (the links only in the last tenth of 300,000 rows): «no hyperlink» is not
    // said of a file not read to the end
    const f = path.join(tmp, 'm-late.xlsx'), name = path.basename(f);
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', f, '300000', '--late'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#eh-stop', (re) => { const t = (document.querySelector('#eh-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) >= 2 && Number(m[1]) < Number(m[2]) * 0.3; }, 'part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', f);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const t = await optsText(pg);
    assert.ok(/Stopped — partial: 0 links were found before Stop/.test(t), 'marked stopped: ' + t.slice(0, 2000));
    assert.ok(!t.includes(`No hyperlink was found in ${name}:`), '«no hyperlink» said of a file not read to the end: ' + t.slice(0, 2000));
    assert.ok(t.includes(`No hyperlink was found in what was read of ${name}; it was not read to the end, so whether it has links is not known.`), 'not known, in words: ' + t.slice(0, 2000));
    await ctx.close();
    out.push('Stop before the first links (300,000 rows, tab slowed 4 times): «no hyperlink» is not said; «not known» instead');
  }
  { // a refused file then a good one in the same tab; other types; axe light and dark
    const [ctx, pg] = await open();
    await choose(pg, [D('r02-protected.xlsx')]);
    assert.ok((await optsText(pg)).includes('r02-protected.xlsx is protected with a password to open'), 'protected alone: said');
    assert.equal(await pg.$eval('#eh-copy', (e) => e.disabled), true, 'Copy table is off when there is no link');
    await pg.setInputFiles('#file', D('h02-inside.xlsx')); await ready(pg);
    assert.ok((await optsText(pg)).includes('5 links in h02-inside.xlsx.'), 'after a refused file the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm, \.xltx, \.xltm, \.xls or \.xlsb file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, [D('h05-merged.xlsx'), D('h07-none.xlsx')]);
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
  { // keyboard only: picker, Save as, the BOM box, Copy table, Save list, then the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('h02-inside.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName)); }
    assert.ok(tabs < 40 && ['eh-out', 'eh-bom', 'eh-copy'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, Save as, the BOM box, Copy table, the table, Save list, download');
  }
  { // 360, 320, 1280 and 1440 px: no sideways page scroll with the table and after the run; the table scrolls in its box
    // on a phone and says so; Save list in view after choosing
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('h01-web.xlsx'), D('h04-formulas.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the tables`);
      if (w < 1000) {
        const box = await pg.$eval('.eh-table', (e) => [e.scrollWidth, e.clientWidth]);
        assert.ok(box[0] > box[1], `${w} px: the table is wider than its box (${box})`);
        assert.ok(await pg.$eval('.eh-file .eh-scroll', (e) => e.getBoundingClientRect().height > 0 && /scroll it sideways/.test(e.textContent)), `${w} px: the sideways sentence is shown`);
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
    assert.ok(html.includes('<p class="tool-limit">Read only: the workbook is not changed and no address is opened or checked. An address a HYPERLINK formula works out from other cells is not calculated; its formula is listed.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'Copy table', 'Save list', '20,000', '2,048 MiB', '200,000', 'Stop', 'HYPERLINK', 'Find External Links in Excel', 'XLS to XLSX'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|finds all|every link|all links)\b/i;
    const hits = own.match(new RegExp(banned.source, 'gi')) || [];
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (Not tested, limits, the two neighbours), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { hyperlinksChecks, hyperlinksNodeChecks, samples };

if (require.main === module) { // alone: node tests/xlsx-hyperlinks-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await hyperlinksChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('EXTRACT HYPERLINKS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('EXTRACT HYPERLINKS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
