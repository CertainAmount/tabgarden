// Browser checks for List Conditional Formatting Rules in Excel, on the made-up workbooks of
// research/list-conditional-formatting-rules-in-excel/make_samples.py (made into a temporary folder) and the workbook
// saved by Excel in fixtures/public-samples/xlsx-conditional-formatting. The CSV the page saves and the text Copy table
// puts on the clipboard are read back here and judged by research/list-conditional-formatting-rules-in-excel/check.py (a
// second reader in Python, nothing shared with the page, with its own test of which rules are one rule), rule by rule
// against the answers written down with the samples. Called from e2e.cjs (sections
// list-conditional-formatting-rules-in-excel and list-conditional-formatting-rules-in-excel-node), or alone on a built
// site: node tests/xlsx-cfrules-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/list-conditional-formatting-rules-in-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-conditional-formatting');
const ID = 'list-conditional-formatting-rules-in-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./xlsx-cfrules-samples.cjs');

function cfrulesNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-cfrules.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-cfrules.mjs:\n' + r.stdout + r.stderr);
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
// the page's list as check.py's: { file: [[sheet, rule no., source, priority, range, type, condition, format, stop,
// pivot, group, group kind]] } (source, type and group kind back to the file's words); rows without a rule number (a
// file not read, the stop line) left out. one: the file's name when the list has no File column (one file)
async function gotOf(text, sep, one) {
  const S = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-cfrules-sheet.js')).href);
  const type = new Map(Object.entries({ ...S.TYPE_NAME }).map(([k, v]) => [v, k])), kind = new Map(Object.entries({ ...S.KIND }).map(([k, v]) => [v, k]));
  const [head, ...rows] = parseRows(text.replace(/^﻿/, ''), sep);
  const at = (r, c) => r[head.indexOf(c)];
  const out = {};
  for (const r of rows) {
    const file = head.indexOf('File') >= 0 ? at(r, 'File') : one;
    out[file] ||= [];
    if (!at(r, 'Rule no.')) continue;
    out[file].push([at(r, 'Sheet'), at(r, 'Rule no.'), at(r, 'Source') === 'Main' ? 'main' : at(r, 'Source'), at(r, 'Priority'), at(r, 'Applies to'), type.get(at(r, 'Type')) || at(r, 'Type'), at(r, 'Condition'), at(r, 'Format'),
      at(r, 'Stop if true'), at(r, 'PivotTable'), at(r, 'Group'), at(r, 'Group kind') ? kind.get(at(r, 'Group kind')) || '?' + at(r, 'Group kind') : '']);
  }
  return out;
}
// the sentences under a file for the counts written down with the samples (the words of src/xlsx-cfrules-sheet.js NOTES)
const WORDS = {
  x14: 'Rules kept in a sheet’s extension list (x14) with a priority of their own: {n}.', x14Ext: 'Data bars with more settings in a sheet’s extension list (x14): {n}. Each is one rule.',
  x14Ignored: 'Rules in a sheet’s extension list (x14) with no priority and no rule of the main list to go with them: {n}.', hiddenRules: 'Rules on hidden or very hidden sheets: {n}.', pivot: 'PivotTable rules: {n}.',
  stop: 'Rules with Stop If True: {n}.', noPriority: 'Rules with no priority stored: {n}. They are listed after the others.', priorityRepeat: 'Rules whose priority another rule on the same sheet has too: {n}.',
  unknownType: 'Rules of a type this page does not know, or with no type stored: {n}.', unknownOp: 'Rules with an operator this page does not know: {n}.', noFormat: 'Rules that store no format: {n}.',
  formatMissing: 'Rules whose format number is not in the workbook’s styles: {n}.', themeColors: 'Rules with a color given as a theme or palette number: {n}.', textFormula: 'Text rules whose stored formula does not hold their text: {n}.',
  notCompared: 'Rules not compared with the others for being one rule (PivotTable rules, INDIRECT or OFFSET, table references, a name with no $, a format not found, and the like): {n}.', chartSheets: 'Chart sheets: {n}. They hold no rules and are not read.',
};
const num = (n) => Number(n).toLocaleString('en-US');

async function cfrulesChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cfr-out-'));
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#cfr-ready, #cfr-error'), 'the list');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const all = Object.keys(EXP).sort(), books = all.filter((f) => !EXP[f].refuse);
  const ruleCount = books.reduce((a, f) => a + EXP[f].rules.length, 0);
  const sectionOf = async (pg, name) => (await pg.$$eval('.cfr-file', (l) => l.map((s) => [s.querySelector('.cfr-name').textContent, s.dataset.file]))).find((x) => x[0] === name)[1];
  const tableOf = (pg, k) => pg.$$eval(`.cfr-file[data-file="${k}"] .cfr-table tbody tr`, (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
  const heads = (pg, k) => pg.$$eval(`.cfr-file[data-file="${k}"] .cfr-table thead th`, (l) => l.map((e) => e.textContent));
  const fileText = (pg, k) => pg.$eval(`.cfr-file[data-file="${k}"]`, (e) => e.textContent);

  try {
  { // every made-up file at once: each refusal said, the counts of each file in words, the tables, the swatches, the
    // groups; Copy table and the CSV judged rule by rule; no request while reading
    const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] }); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    filled(await pg.$eval('#options', (e) => { const c = e.cloneNode(true); c.querySelectorAll('.cfr-table').forEach((x) => x.remove()); return c.textContent; }), 'the list');
    for (const must of ['r01-empty.xlsx is empty (0 bytes).', 'r02-protected.xlsx is protected with a password to open', 'r03-old.xls is an Excel 97–2003 workbook (.xls), which this page does not read.', 'r04-cut.xlsx is damaged or cut off', 'r05-binary.xlsb is an Excel binary workbook (.xlsb)',
      'r06-text.xlsx is not an .xlsx, .xlsm, .xltx or .xltm workbook', 'r07-no-workbook.xlsx is a ZIP file without a workbook in it', 'r08-sheet.ods is an OpenDocument spreadsheet (.ods)', 'r09-many-gt.xlsx has a tag with more than 16 “>” characters inside its quoted values',
      `Files read: ${books.length} of ${all.length}. They were not changed.`, 'No conditional formatting rule was found on the sheets this page reads.',
      'Rules shown: the first 200 of 3,001', 'Rules not shown here: 2,801. Copy table and the saved list have them.', 'No two rules here were found to be one rule in pieces or copies.',
      'Cell value greater than 100', 'Cell value between 1 and 5', 'Fill #FFC7CE', 'Hidden one (hidden)', 'Very hidden (very hidden)'])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 6000));
    for (const never of ['undefined', ' 1 rules', ' 1 groups', ' in 1 groups', 'No conditional formatting rule was found in what was read'])
      assert.ok(!t.includes(never), 'the list says: ' + never);
    // each file: its rules found, its groups and its notes, from the counts written down with the samples
    for (const f of books) {
      const k = await sectionOf(pg, f), ft = await fileText(pg, k), c = EXP[f].counts;
      if (c.rules) assert.ok(ft.includes(`Conditional formatting rules found: ${num(c.rules)}.`), `${f}: the count of rules: ` + ft.slice(0, 1500));
      if (c.grouped) assert.ok(ft.includes(`Rules that are one rule in pieces or copies: ${num(c.grouped)}, in ${num(c.groups)} ${c.groups === 1 ? 'group' : 'groups'}.`), `${f}: the groups line: ` + ft.slice(0, 1500));
      for (const [key, words] of Object.entries(WORDS)) {
        const has = ft.includes(words.replace('{n}', num(c[key] || 0)));
        assert.equal(has, !!c[key], `${f}: ${key} ${c[key] || 0}: ` + ft.slice(0, 3000));
      }
    }
    assert.equal(await pg.$$eval('.cfr-scroll', (l) => l.length), 1, 'the sentence on the other columns is said once, not with each file');
    // the table of c02: the columns on the screen and the first rows as written down; each #RRGGBB has a swatch of that
    // color, and a theme color none
    const k02 = await sectionOf(pg, 'c02-formats.xlsx');
    assert.deepEqual(await heads(pg, k02), ['Sheet', 'Applies to', 'Rule', 'Format', 'Priority', 'Same rule', 'Notes'], 'c02: the columns on the screen (no Stop column: no rule of c02 has it)');
    const tb = await tableOf(pg, k02);
    assert.deepEqual(tb.map((r) => [r[0], r[1], r[2], r[3], r[4]]), EXP['c02-formats.xlsx'].rules.map((r) => [r[0], r[4], r[6], r[7], r[3]]), 'c02: the table: ' + JSON.stringify(tb).slice(0, 3000));
    const chips = await pg.$$eval(`.cfr-file[data-file="${k02}"] td[data-h="Format"]`, (l) => l.map((td) => [...td.querySelectorAll('.cfr-chip')].map((c) => [getComputedStyle(c).backgroundColor, (c.nextSibling && c.nextSibling.textContent || '').slice(0, 7), c.getAttribute('aria-hidden'), c.getBoundingClientRect().width > 0])));
    const rgb = (h) => `rgb(${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)})`;
    let chipN = 0;
    for (const [i, cs] of chips.entries()) {
      const hexes = tb[i][3].match(/#[0-9A-F]{6}\b/g) || [];
      assert.equal(cs.length, hexes.length, `c02 row ${i + 1}: a swatch per #RRGGBB: ${tb[i][3]}`);
      for (const [j, [bg, next, hid, shown]] of cs.entries()) { assert.deepEqual([bg, next, hid, shown], [rgb(hexes[j]), hexes[j], 'true', true], `c02 row ${i + 1}: the swatch of ${hexes[j]}`); chipN++; }
    }
    assert.ok(chipN >= 5 && tb.some((r) => /theme color/.test(r[3]) && !/#[0-9A-F]{6}/.test(r[3])), 'c02: swatches drawn, and a theme color named without one');
    // c06: the Stop column; the grouped rows marked; the groups list; only the grouped ones when ticked
    const k06 = await sectionOf(pg, 'c06-names.xlsx');
    assert.deepEqual(await heads(pg, k06), ['Sheet', 'Applies to', 'Rule', 'Format', 'Priority', 'Stop', 'Same rule', 'Notes'], 'c06: a Stop column in a file with a Stop If True rule');
    const t06 = await tableOf(pg, k06);
    const same = t06.map((r) => r[6]).filter(Boolean);
    assert.equal(same.length, EXP['c06-names.xlsx'].counts.grouped, 'c06: a Same rule cell per grouped rule');
    assert.ok(same.every((x) => /^G\d+ · (piece |copy )?\d+ of \d+$/.test(x)), 'c06: Same rule as G1 · piece 2 of 3: ' + same.join(' | '));
    assert.equal(await pg.$$eval(`.cfr-file[data-file="${k06}"] tr.cfr-grouped`, (l) => l.length), same.length, 'c06: the grouped rows are marked');
    assert.ok(t06.some((r) => /reads like rule \d+ but is not one rule with it/.test(r[7])), 'c06: a look-alike says which rule it reads like and why');
    await pg.click(`#cfr-groups-${Number(k06) - 1} summary`);
    const gl = await pg.$$eval(`#cfr-groups-${Number(k06) - 1} li`, (l) => l.map((e) => e.textContent));
    assert.equal(gl.length, EXP['c06-names.xlsx'].counts.groups, 'c06: a line per group: ' + gl.join(' | '));
    assert.ok(gl.every((x) => /^G\d+: (pieces|copies|pieces and copies), \d+ rules on .+ — .+\. Rule: .+/.test(x)), 'c06: each group with its kind, rules, sheet, ranges and rule: ' + gl.join(' | '));
    // c05: one group of 3,000 pieces; its first 20 ranges listed, the rest counted
    const k05 = Number(await sectionOf(pg, 'c05-many.xlsx')) - 1;
    await pg.click(`#cfr-groups-${k05} summary`);
    const g05 = await pg.$$eval(`#cfr-groups-${k05} li`, (l) => l.map((e) => e.textContent));
    assert.equal(g05.length, 1, 'c05: one group');
    assert.ok(/^G1: pieces, 3,000 rules on .+ … and 2,980 more ranges\. Rule: Formula: =/.test(g05[0]) && g05[0].split(', ').length >= 20, 'c05: 20 ranges listed and the rest counted: ' + g05[0].slice(0, 400));
    await pg.check('#cfr-only-grouped');
    assert.equal((await tableOf(pg, k06)).length, EXP['c06-names.xlsx'].counts.grouped, 'only the grouped rules');
    assert.equal(await pg.$$eval(`.cfr-file[data-file="${await sectionOf(pg, 'c02-formats.xlsx')}"] .cfr-table`, (l) => l.length), 0, 'a file with no group shows no table then');
    assert.ok((await fileText(pg, await sectionOf(pg, 'c05-many.xlsx'))).includes('Grouped rules shown: the first 200 of 3,000'), 'the caption says so');
    await pg.uncheck('#cfr-only-grouped');
    assert.equal((await tableOf(pg, k06)).length, EXP['c06-names.xlsx'].rules.length, 'unticked: all the rules again');
    assert.equal(await pg.$eval('#cfr-looked', (e) => e.open), false, 'the read / not read list folded when rules were found');
    // Copy table: the clipboard holds every rule, judged by check.py
    await pg.click('#cfr-copy');
    await until(pg, () => /^Copied the table/.test((document.querySelector('#cfr-copied') || {}).textContent || ''), 'the copy sentence');
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    fs.writeFileSync(path.join(tmp, 'clip.json'), JSON.stringify(await gotOf(clip, '\t')));
    let j = judge(DEV, ['--got', path.join(tmp, 'clip.json')]);
    assert.equal(j.status, 0, 'check.py on the copied table:\n' + j.stdout + j.stderr);
    const crows = parseRows(clip, '\t').slice(1), ch = parseRows(clip, '\t')[0];
    assert.equal(ch.length, 23, 'the copied table: File and the 22 columns');
    assert.equal(crows.filter((r) => r[ch.indexOf('Rule no.')]).length, ruleCount, 'the copied table: a row per rule');
    assert.ok(crows.some((r) => r[0] === 'c08-none.xlsx' && r[ch.indexOf('Notes')] === 'No conditional formatting rule was found on the sheets this page reads.'), 'the copied table names the file without a rule');
    assert.ok((await pg.$eval('#cfr-copied', (e) => e.textContent)).includes(`Rows under the header: ${crows.length.toLocaleString('en-US')}.`), 'the copy sentence counts the rows');
    assert.equal(await pg.$eval('#cfr-bom-box', (e) => e.getBoundingClientRect().height), 0, 'the BOM box is not shown while .xlsx is chosen');
    await pg.selectOption('#cfr-out', 'csv');
    assert.ok(await pg.$eval('#cfr-bom-box', (e) => e.getBoundingClientRect().height > 0), 'the BOM box shows once CSV is chosen');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['conditional-formatting.csv'], 'one CSV for several files');
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    fs.writeFileSync(path.join(tmp, 'got.json'), JSON.stringify(await gotOf(text, ',')));
    for (const f of all.filter((x) => EXP[x].refuse)) assert.ok(new RegExp(`(^|\\r\\n)${f.replace(/\./g, '\\.')},{22}"?Not read: `).test(text), `the CSV names ${f} as not read`);
    j = judge(DEV, ['--got', path.join(tmp, 'got.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV:\n' + j.stdout + j.stderr);
    assert.ok((await said(pg)).includes(`conditional-formatting.csv: one row per rule (rules: ${ruleCount.toLocaleString('en-US')})`), 'the line after saving');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up files at once (${all.length - books.length} refused, each in words): each file's counts and notes as written down, the c02 table and a swatch of each #RRGGBB, the c06 groups marked, listed and shown alone; Copy table and the CSV of ${ruleCount} rules the same as check.py and the answers, rule by rule`);
  }
  { // the .xlsx of one file: three sheets, every cell text, no formula, no rule; the file saved by Excel, judged the same way
    const [ctx, pg] = await open();
    await choose(pg, [D('c01-all.xlsx')]);
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['c01-all-conditional-formatting.xlsx'], 'named after the workbook');
    const xb = await blobOf(pg, l[0][1]), xp = path.join(tmp, 'x.xlsx'); fs.writeFileSync(xp, xb);
    const info = JSON.parse(execFileSync('python3', ['-I', '-c', `import zipfile,re,json,sys
z=zipfile.ZipFile(sys.argv[1]); s=sorted(n for n in z.namelist() if n.startswith('xl/worksheets/') and n.endswith('.xml'))
w=z.read('xl/workbook.xml').decode()
c=[m for n in s for m in re.findall(r'<c [^>]*>', z.read(n).decode())]
print(json.dumps({'names':re.findall(r'<sheet name="([^"]+)"',w),'cells':len(c),'text':sum(1 for x in c if 't="inlineStr"' in x),'formulas':sum(z.read(n).decode().count('<f') for n in s),'rules':sum(z.read(n).decode().count('<conditionalFormatting') for n in s),'rows':[z.read(n).decode().count('<row ') for n in s]}))`, xp], { encoding: 'utf8' }));
    assert.deepEqual([info.names, info.formulas, info.rules, info.text], [['Rules', 'Groups', 'Notes'], 0, 0, info.cells], '.xlsx: three sheets, no formula, no rule, every cell text: ' + JSON.stringify(info));
    assert.equal(info.rows[0], 1 + EXP['c01-all.xlsx'].rules.length, '.xlsx: a row per rule under the header');
    assert.equal(info.rows[1], 1 + EXP['c01-all.xlsx'].counts.groups, '.xlsx: a row per group on the Groups sheet');
    const real = fs.readdirSync(PUB).filter((f) => /\.xls[xm]$/.test(f)).sort();
    await choose(pg, real.map((f) => path.join(PUB, f)));
    await pg.selectOption('#cfr-out', 'csv');
    [cls, st] = await start(pg);
    l = await links(pg);
    fs.writeFileSync(path.join(tmp, 'pub.json'), JSON.stringify(await gotOf((await blobOf(pg, l[0][1])).toString('utf8'), ',', real[0])));
    const j = judge(PUB, ['--got', path.join(tmp, 'pub.json')]);
    assert.equal(j.status, 0, 'check.py on the page’s CSV of the public sample:\n' + j.stdout + j.stderr);
    await ctx.close();
    out.push(`.xlsx: Rules, Groups and Notes, every cell text, no formula, no rule; ${real.length} workbook saved by Excel: the page’s CSV the same as check.py`);
  }
  { // Stop: the rules found before it stay, marked. Two files: c05-many.xlsx (3,001 rules, read whole) and 2,000 rules
    // after a sheet of 300,000 values, Stop pressed while the second file is read (its values: no rule reached yet), so
    // «no rule» is not said of it
    const big = path.join(tmp, 'm300k.xlsx');
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', big, '300000', '2000'], { stdio: 'ignore' });
    const [ctx, pg] = await open();
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#cfr-stop', (re) => { const t = (document.querySelector('#cfr-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1]) > Number(m[2]) * 0.3 && Number(m[1]) < Number(m[2]) * 0.8; }, '^Reading file 2 of 2: .* · part [\\d,]+ of [\\d,]+, ([\\d.]+) of ([\\d.]+) MB');
    await pg.setInputFiles('#file', [D('c05-many.xlsx'), big]);
    await stop.done();
    await ready(pg);
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const t = await optsText(pg);
    assert.ok((await fileText(pg, '1')).includes('Conditional formatting rules found: 3,001.'), 'the file read before Stop keeps its rules: ' + t.slice(0, 2000));
    const stx = await pg.$eval('.cfr-file[data-file="2"] .cfr-stopped', (e) => e.textContent);
    assert.ok(/^Stopped — partial\. Rules of the sheets read before Stop: 0\. Each of those sheets was read to its end/.test(stx), 'the file is marked: ' + stx);
    const st2 = await fileText(pg, '2');
    assert.ok(!st2.includes('No conditional formatting rule was found on the sheets') && !st2.includes('No two rules here'), '«no rule» or «no group» said of the stopped file: ' + st2.slice(0, 1500));
    assert.ok(st2.includes('No conditional formatting rule was found in what was read; the file was not read to the end, so whether it has rules is not known.'), 'not known, in words: ' + st2.slice(0, 1500));
    assert.ok((await pg.$eval('#cfr-stopped', (e) => e.textContent)).startsWith('Reading stopped.'), 'the stop sentence');
    await pg.selectOption('#cfr-out', 'csv');
    await start(pg);
    const l = await links(pg);
    const text = (await blobOf(pg, l[0][1])).toString('utf8');
    assert.equal(text.split('\r\n').filter((x) => x.startsWith('c05-many.xlsx,')).length, 3001, 'the CSV holds the 3,001 rules read before Stop');
    assert.ok(/Stopped — partial: the rules above were found before Stop\.\r\n$/.test(text), 'the CSV ends with the stop line');
    assert.ok((await said(pg)).includes('Reading was stopped, so the list holds the rules of the sheets read before Stop.'), 'said after saving');
    await ctx.close();
    out.push('Stop while reading the second of two files (2,000 rules after 300,000 values, tab slowed 4 times): the first file’s 3,001 rules kept, on the page and in the CSV; the second marked stopped — partial and «not known», not «no rule»');
  }
  { // a refused file then a good one in the same tab; other types; axe light and dark
    const [ctx, pg] = await open();
    await choose(pg, [D('r02-protected.xlsx')]);
    assert.ok((await optsText(pg)).includes('r02-protected.xlsx is protected with a password to open'), 'protected alone: said');
    assert.equal(await pg.$eval('#cfr-copy', (e) => e.disabled), true, 'Copy table is off when there is no rule');
    await pg.setInputFiles('#file', D('c07-macro.xlsm')); await ready(pg);
    assert.ok((await optsText(pg)).includes('c07-macro.xlsmConditional formatting rules found: 2.'), 'after a refused file the next one is read in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm, \.xltx, \.xltm, \.xls, \.xlsb or \.ods file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, [D('c06-names.xlsx'), D('c08-none.xlsx')]);
    await pg.click('#cfr-groups-0 summary');
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the tables, the groups open and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a protected file then a good one in the same tab; other types skipped in words; axe 0 light/dark with the tables, the groups open and a result');
  }
  { // keyboard only: picker, Save as, the BOM box, the grouped-only box, Copy table, Save list, then the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('c06-names.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) {
      await pg.keyboard.press('Tab'); const id = await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName); seen.push(id);
      if (id === 'cfr-only-grouped') { await pg.keyboard.press('Space'); assert.equal(await pg.$eval('#cfr-only-grouped', (e) => e.checked), true, 'keyboard: the grouped-only box ticks'); }
      // (Save as is a select: CSV chosen on it, the BOM box comes next)
      if (id === 'cfr-out' && !seen.includes('csv')) { assert.ok(!seen.includes('cfr-bom'), 'keyboard: the BOM box is skipped while .xlsx is chosen'); await pg.selectOption('#cfr-out', 'csv'); seen.push('csv'); }
      if (id === 'SUMMARY') { await pg.keyboard.press('Enter'); seen.push('opened'); }
    }
    assert.ok(tabs < 40 && ['cfr-out', 'cfr-bom', 'cfr-only-grouped', 'cfr-copy', 'SUMMARY'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    assert.ok(seen.indexOf('cfr-bom') === seen.indexOf('csv') + 1, 'keyboard: the BOM box right after Save as once CSV is chosen: ' + seen.join(','));
    assert.ok(await pg.$eval('#cfr-groups-0', (e) => e.open), 'keyboard: the groups list opens with Enter');
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, Save as, the BOM box, the grouped-only box, Copy table, the table, the groups list, Save list, download');
  }
  { // 360, 320, 1280 and 1440 px: no sideways page scroll with the tables and after the run. On a phone each rule is a
    // block of labelled lines: the sheet, the range and the rule are in view without scrolling sideways. On a wide
    // screen the table fits its box, no word is broken inside, and a short rule stays on one line. Save list in view
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('c01-all.xlsx'), D('c02-formats.xlsx'), D('c06-names.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the tables`);
      const boxes = await pg.$$eval('.cfr-table', (l) => l.map((e) => {
        const b = e.getBoundingClientRect(), row = e.querySelector('tbody tr');
        const cell = (h) => { const c = row && row.querySelector(`td[data-h="${h}"]`); if (!c) return null; const r = c.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, h: r.height }; };
        const cut = [...e.querySelectorAll('td')].filter((c) => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > b.right + 1).map((c) => c.dataset.h);
        // a word broken inside (Sheet / 1): a letter on another line than the letter before it in one word (after a
        // hyphen, a comma, a colon, a $ or a bracket the browser may break a long formula: not counted)
        const rg = document.createRange();
        for (const td of e.querySelectorAll('td')) { for (const tn of td.childNodes) { if (tn.nodeType !== 3) continue; let top = null; for (let i = 0; i < tn.data.length; i++) { if (/\s/.test(tn.data[i])) { top = null; continue; } rg.setStart(tn, i); rg.setEnd(tn, i + 1); const y = Math.round(rg.getBoundingClientRect().top); if (top !== null && y !== top && !/[-,:;$(=&<>]/.test(tn.data[i - 1]) && tn.data.length < 40) { cut.push(td.dataset.h + ' split: ' + tn.data.slice(0, 40)); break; } top = y; } } }
        const wrapped = [...e.querySelectorAll('td[data-h="Rule"], td[data-h="Same rule"]')].filter((c) => { if (c.textContent.length > 34) return false; const g = document.createRange(); g.selectNodeContents(c); const lh = parseFloat(getComputedStyle(c).lineHeight); return g.getBoundingClientRect().height > lh * 1.5; }).map((c) => c.textContent);
        return { sw: e.scrollWidth, cw: e.clientWidth, l: b.left, r: b.right, sheet: cell('Sheet'), range: cell('Applies to'), rule: cell('Rule'), cut, wrapped };
      }));
      for (const [i, b] of boxes.entries()) {
        assert.ok(b.sw <= b.cw + 1, `${w} px table ${i + 1}: no sideways scroll in its box (${b.sw} > ${b.cw})`);
        if (w >= 1000) assert.deepEqual(b.wrapped, [], `${w} px table ${i + 1}: short rules or groups on more than one line`);
        if (w >= 1000) assert.deepEqual(b.cut, [], `${w} px table ${i + 1}: cells cut or words broken inside: ${JSON.stringify(b.cut).slice(0, 300)}`);
        for (const k of ['sheet', 'range', 'rule']) {
          const c = b[k];
          assert.ok(c && c.w > 0 && c.l >= b.l - 1 && c.r <= b.r + 1, `${w} px table ${i + 1}: ${k} in view: ${JSON.stringify(c)} in ${b.l}–${b.r}`);
        }
      }
      assert.ok(await pg.$eval('#run', (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }), `${w} px: Save list is shown`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320, 1280 and 1440 px: no sideways page scroll with the tables and the result; on a phone each rule a block of labelled lines; on a wide screen the table fits its box, no word broken, short rules on one line');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">The workbook is read and left unchanged; no rule is merged or deleted. No formula is calculated: the list says what each rule is, not which cells it colors now.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'Copy table', 'Save list', 'Show just the rules in pieces or copies', 'Manage Rules', 'Clear Rules', 'Stop If True', '20,000', '2,048 MiB', '100,000', 'Stop', 'INDIRECT', 'top-left most cell', 'List Data Validation Rules in Excel', 'Find External Links in Excel', 'does not change the file'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    // (names taken out first: the rule type Unique values, and the title of Microsoft's article on cleaning up a workbook)
    const words = own.replace(/unique or duplicate values/gi, '').replace(/Clean up an Excel workbook so that it uses less memory/g, '').replace(/Microsoft's article on cleaning up a workbook/g, '');
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|finds all|every rule in any|all rules in any|removes duplicates|dedupes?)\b/i;
    const hits = words.match(new RegExp(banned.source, 'gi')) || [];
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (Not tested, limits, Manage Rules and Clear Rules, the neighbours), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { cfrulesChecks, cfrulesNodeChecks, samples };

if (require.main === module) { // alone: node tests/xlsx-cfrules-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await cfrulesChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('LIST CONDITIONAL FORMATTING E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('LIST CONDITIONAL FORMATTING E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
