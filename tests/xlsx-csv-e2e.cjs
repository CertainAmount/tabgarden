// Browser checks for XLSX to CSV, on the made-up workbooks of research/xlsx-to-csv/make_samples.py (made into a temporary
// folder). Each saved CSV, and each CSV in a saved ZIP, is judged by research/xlsx-to-csv/check.py (Python's csv and
// zipfile; nothing shared with the page). Called from e2e.cjs (sections xlsx-to-csv and xlsx-to-csv-node), or alone on
// a built site: node tests/xlsx-csv-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/xlsx-to-csv');
const ID = 'xlsx-to-csv';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./xlsx-csv-samples.cjs');

function xlsxCsvNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-csv.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-csv.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function xlsxCsvChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xc-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const judge = (args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), DEV, ...args], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, timezoneId: 'Asia/Seoul', ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval'; rounds of 50 ms, not a clock)
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs (was 2400 rounds of 50 ms)
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#xc-list #xc-chosen'), 'the sheets');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const save = async (pg, href, f) => { const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent));
  const books = Object.keys(EXP).filter((f) => !EXP[f].refuse).sort(), all = Object.keys(EXP).sort();
  const visible = (f) => EXP[f].sheets.filter((s) => s.state === 'visible');
  // no sentence with an empty fill: no {name} left, no word missing before a full stop or comma, no empty quotes
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));

  try { // (the sample and output folders go also when a check fails)
  { // every made-up file at once, the default choices; the ZIP of every visible sheet, judged; 0 requests while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    filled(t, 'before saving');
    for (const must of ['Not read: r01-empty.xlsx is empty (0 bytes).', 'r05-protected.xlsx is protected with a password', 'r06-calc.xlsx is an OpenDocument spreadsheet (.ods)', 'r03-web-page.xls is a web page (HTML) saved under a spreadsheet name', 'r02-text.xls is plain text', 'r04-cut.xlsx is damaged or cut off',
      'w04-formulas.xlsx › “Formulas”: 2 cells with a formula but no result saved in the file', 'w06-hidden.xlsx › “Visible”: 8 rows hidden or filtered out in the file; they are in the CSV.', 'w06-hidden.xlsx › “Visible”: 2 columns hidden in the file; they are in the CSV.',
      'w06-hidden.xlsx: “Hidden” (hidden), “Very hidden” (very hidden), not ticked at first', 'w05-merges.xlsx › “Merged”: 14 merged ranges', 'w02-dates-1904.xlsx counts dates from 1904', 'w08-sheets.xlsx › “Chart1” is a chart sheet',
      'w01-dates.xlsx › “Dates”: 6 cells under a date or time format written as their saved number', 'w07-text.xlsx › “Text”: 5 cells of text starting with =, +, - or @', 'w09-odd.xlsx › “Odd”: the values end at D6; the empty rows and columns after it (the file states the range A1:Z500)',
      'w09-odd.xlsx › “Odd”: 1 row listed out of order'])
      assert.ok(t.includes(must), 'notes: missing ' + must + ' in ' + t.slice(0, 4000));
    assert.ok(t.indexOf('Not read: r01-empty.xlsx') < t.indexOf('sheets chosen') && t.indexOf('with a formula but no result') < t.indexOf('sheets chosen') && t.indexOf('14 merged ranges') > t.indexOf('sheets chosen'), 'what the CSVs leave out or change first, then the rest');
    const ticked = await pg.$$eval('fieldset.xc-sheets input[type=checkbox]', (l) => l.filter((b) => b.checked).length);
    const want = books.reduce((n, f) => n + visible(f).length, 0);
    assert.equal(ticked, want, 'visible worksheets ticked, hidden ones not');
    // the preview: the first lines of the first ticked sheet, as check.py expects the CSV
    const pv = await pg.$$eval('#xc-table tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
    assert.deepEqual(pv, EXP['w01-dates.xlsx'].sheets[0].keep.slice(0, 20), 'the preview = the CSV’s first lines');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const l = await links(pg);
    assert.equal(l[0][0], 'workbooks-csv.zip', 'the ZIP first: ' + l.map((x) => x[0]).join(', '));
    assert.equal(l.length, want + 1, 'a link per CSV and the ZIP');
    const z = judge(['--zip', await save(pg, l[0][1], 'all.zip'), '--visible-only', ...books]);
    assert.ok(z.same, JSON.stringify(z).slice(0, 3000));
    const s = await said(pg);
    filled(s, 'after saving');
    for (const must of ['w05-merges.xlsx › “Merged”: 4 values inside merged ranges but not in their top-left cell, left out.', 'Sheet names that could not be used as they are in a file name: “a<b” → w08-sheets-a_b.csv, “a>b” → w08-sheets-a_b (2).csv, “ends with dot.” → w08-sheets-ends with dot.csv, “x/y\\z” → w08-sheets-x_y_z.csv',
      'Each CSV has fields separated by commas, UTF-8 with a byte order mark, lines ending in CR LF, values as saved in the file.', 'w10-size-Rows.csv: “Rows”, 20,000 lines of 4 fields.'])
      assert.ok(s.includes(must), 'after saving: ' + must + ' in ' + s.slice(0, 3000));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up files at once (${all.length - books.length} not read, each said): the preview = the CSV's first lines; a ZIP of ${want} CSVs, every field as check.py expects (zipfile CRCs too); notes before and after saving with every fill`);
  }
  { // other choices: semicolon, no BOM, hidden left out; a hidden sheet ticked; the cell formats; another time zone
    const [ctx, pg] = await open({ timezoneId: 'America/New_York' });
    await choose(pg, [D('w06-hidden.xlsx')]);
    await pg.selectOption('#xc-delim', 'semicolon'); await pg.selectOption('#xc-bom', 'plain'); await pg.selectOption('#xc-hidden', 'leave');
    const t = await optsText(pg);
    assert.ok(t.includes('“Visible”: 8 rows hidden or filtered out in the file, left out of the CSV.') && t.includes('Visible: 14 rows × 3 columns'), 'hidden left out: said, and the size follows: ' + t.slice(0, 1500));
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['w06-hidden-Visible.csv'], 'one CSV');
    let j = judge(['w06-hidden.xlsx', 'Visible', await save(pg, l[0][1], 'a.csv'), '--delim', 'semicolon', '--bom', 'no', '--hidden', 'leave']);
    assert.ok(j.same, JSON.stringify(j));
    assert.ok((await said(pg)).includes('fields separated by semicolons, UTF-8 without a byte order mark'), 'the line says the choices');
    // the hidden sheets ticked too: a ZIP of three
    await pg.check('#xc-s-0-1'); await pg.check('#xc-s-0-2'); await pg.selectOption('#xc-hidden', 'keep');
    [cls, st] = await start(pg);
    l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['w06-hidden-csv.zip', 'w06-hidden-Visible.csv', 'w06-hidden-Hidden.csv', 'w06-hidden-Very hidden.csv'], 'the ZIP and three CSVs');
    j = judge(['--zip', await save(pg, l[0][1], 'h.zip'), '--delim', 'semicolon', '--bom', 'no', 'w06-hidden.xlsx']);
    assert.ok(j.same, JSON.stringify(j).slice(0, 2000));
    // dates in New York time: the same fields (no date is moved to the device's clock)
    await choose(pg, [D('w01-dates.xlsx'), D('w02-dates-1904.xlsx')]);
    [cls, st] = await start(pg);
    l = await links(pg);
    j = judge(['--zip', await save(pg, l[0][1], 'd.zip'), 'w01-dates.xlsx', 'w02-dates-1904.xlsx']);
    assert.ok(j.same, 'dates in America/New_York: ' + JSON.stringify(j).slice(0, 2000));
    // as the cell formats show them
    await choose(pg, [D('w03-numbers.xlsx')]);
    await pg.selectOption('#xc-mode', 'shown');
    const pv = await pg.$$eval('#xc-table tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((e) => e.textContent)));
    [cls, st] = await start(pg);
    l = await links(pg);
    const text = fs.readFileSync(await save(pg, l[0][1], 'n.csv'), 'utf8');
    assert.ok(text.includes('12.3%') && text.includes('"($1,234.50)"'), 'percent and currency as their formats show them: ' + text.slice(0, 400));
    assert.deepEqual(pv[1], text.replace(/^﻿/, '').split('\r\n')[1].split(','), 'the preview follows the mode');
    assert.ok((await said(pg)).includes('it was not compared with Excel itself'), 'the shown mode says what it was not compared with');
    await ctx.close();
    out.push('semicolon, no BOM, hidden left out (14 lines of 3 fields, said before saving) and the hidden sheets ticked: judged; the date workbooks in America/New_York: the same fields; the cell formats: percent and currency, the preview following');
  }
  { // Merged cells (2026-12-15): each range's top-left value filled into its cells; the preview, the sizes and the notes
    // follow the choice; the CSVs judged by check.py --fill (fields worked out from the rule by make_samples.py)
    const [ctx, pg] = await open();
    await choose(pg, [D('w11-fill.xlsx')]);
    const opts = await pg.$$eval('#xc-fill option', (l) => l.map((o) => [o.value, o.textContent]));
    assert.deepEqual(opts, [['top', 'Value in the top-left cell only'], ['all', 'Fill every cell of each range'], ['down', 'Fill down the first column'], ['right', 'Fill across the first row']], 'the Merged cells choices');
    assert.equal(await pg.$eval('#xc-fill', (e) => e.value), 'top', 'the default leaves merged ranges as before');
    await pg.selectOption('#xc-fill', 'all');
    let t = await optsText(pg);
    filled(t, 'filling, before saving');
    const want = EXP['w11-fill.xlsx'].sheets[0], wa = want.fill.all;
    for (const must of [`North: ${wa.keep.length} rows × ${wa.keep[0].length} columns`, `“North”: ${want.counts.merges} merged ranges; the value of each range’s top-left cell is written into every cell of the range.`, 'The preview fills the merged ranges the way the CSV will.', 'merged ranges filled in every cell'])
      assert.ok(t.includes(must), 'filling: missing ' + must + ' in ' + t.slice(0, 3000));
    const pv = await pg.$$eval('#xc-table tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
    assert.deepEqual(pv, wa.keep.slice(0, 20), 'the preview with ranges filled = the CSV’s first lines');
    // the preview's sheet picker shows short sheet names whole (2026-12-16 review: "North" was drawn as "No…h"); read
    // after two frames, once the picker's ResizeObserver has shortened what does not fit (right after a redraw the
    // names are still whole)
    await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const names = await pg.$$eval('#xc-pv option', (l) => l.map((o) => [o.textContent, o.title]));
    assert.ok(names.length === 2 && names.every(([a, b]) => a === b), 'the preview’s sheet picker: names shown whole: ' + JSON.stringify(names));
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    let l = await links(pg);
    let j = judge(['--zip', await save(pg, l[0][1], 'fill-all.zip'), '--fill', 'all', 'w11-fill.xlsx']);
    assert.ok(j.same, 'filled CSVs: ' + JSON.stringify(j).slice(0, 2500));
    const s1 = await said(pg);
    filled(s1, 'filling, after saving');
    const c = wa.counts.keep;
    for (const must of [`“North”: ${c.filled} cells inside merged ranges filled with the value of their range’s top-left cell.`, `“North”: ${c.kept} cells inside merged ranges, not their top-left cell, held a value of their own; it was kept, not written over.`, `“North”: ${want.counts.formulaText} cell${want.counts.formulaText === 1 ? '' : 's'} of text starting with =, +, - or @, and ${c.filledFormulaText} cell${c.filledFormulaText === 1 ? '' : 's'} filled with such text from their range’s top-left cell; they are written as they are, not changed.`, `“South”: ${c.filled} cells inside merged ranges filled`, 'values as saved in the file, merged ranges filled in every cell.'])
      assert.ok(s1.includes(must), 'after saving: missing ' + must + ' in ' + s1.slice(0, 3000));
    assert.ok(!/inside merged ranges but not in their top-left cell, left out/.test(s1), 'nothing said as left out when filling');
    // the sheet's own formula-like text and its filled copies in one line, its warning once (2026-12-16: two lines, the same
    // warning twice)
    // (more than three notes here: the first three in the status line, the rest, one item each, in the list under the
    // results; src/common.js run. Each once: until 2026-12-16 the list held all of them, the first three twice)
    const items = await pg.$$eval('#output ul.notes li', (l) => l.map((e) => e.textContent));
    const area = await pg.evaluate(() => document.getElementById('status').textContent + '\n' + document.getElementById('output').textContent);
    const warned = `“North”: ${want.counts.formulaText} cell${want.counts.formulaText === 1 ? '' : 's'} of text starting with =, +, - or @, and ${c.filledFormulaText} cell${c.filledFormulaText === 1 ? '' : 's'} filled with such text from their range’s top-left cell; they are written as they are, not changed. A spreadsheet that opens the CSV may read them as formulas`;
    assert.ok(items.length > 0 && st.includes(`(+${items.length} more, listed below)`) && area.split(warned).length === 2 && !s1.includes('“North”: filled cells whose text'), `after saving: the formula warning for “North” in one line, said once: ` + area.slice(0, 3000));
    // down, hidden rows and columns left out
    await pg.selectOption('#xc-fill', 'down'); await pg.selectOption('#xc-hidden', 'leave');
    t = await optsText(pg);
    assert.ok(t.includes(`North: ${want.fill.down.leave.length} rows × ${want.fill.down.leave[0].length} columns`) && t.includes('written into the cells below it in the range’s first column'), 'down, hidden left out: the size and the words: ' + t.slice(0, 2000));
    [cls, st] = await start(pg);
    l = await links(pg);
    j = judge(['--zip', await save(pg, l[0][1], 'fill-down.zip'), '--fill', 'down', '--hidden', 'leave', 'w11-fill.xlsx']);
    assert.ok(j.same, 'filled down, hidden left out: ' + JSON.stringify(j).slice(0, 2500));
    // back to the default: as before (merged values left out and said)
    await pg.selectOption('#xc-fill', 'top'); await pg.selectOption('#xc-hidden', 'keep');
    [cls, st] = await start(pg);
    l = await links(pg);
    j = judge(['--zip', await save(pg, l[0][1], 'fill-top.zip'), 'w11-fill.xlsx']);
    assert.ok(j.same && /inside merged ranges but not in their top-left cell, left out/.test(await said(pg)), 'the default after filling: ' + JSON.stringify(j).slice(0, 1500));
    // a way of filling with nothing to fill in a sheet (a range one row high filled down, one column wide filled across),
    // a value of its own inside it: kept in the CSV and in the preview, also when that range is the sheet's only one
    // (2026-12-16 review: it was left out)
    await choose(pg, [D('w12-fill-one-way.xlsx')]);
    const w12 = EXP['w12-fill-one-way.xlsx'].sheets;
    for (const way of ['down', 'right']) {
      await pg.selectOption('#xc-fill', way);
      await optsText(pg);
      for (const v of await pg.$$eval('#xc-pv option', (l) => l.map((o) => o.value))) {
        await pg.selectOption('#xc-pv', v);
        const name = await pg.$eval('#xc-pv', (e) => e.options[e.selectedIndex].title);
        const rows = await pg.$$eval('#xc-table tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)));
        assert.deepEqual(rows, w12.find((x) => x.name === name).fill[way].keep.slice(0, 20), `${way}, “${name}”: the preview = the CSV’s first lines`);
      }
      [cls, st] = await start(pg);
      l = await links(pg);
      j = judge(['--zip', await save(pg, l[0][1], `fill-one-way-${way}.zip`), '--fill', way, 'w12-fill-one-way.xlsx']);
      assert.ok(j.same, `${way} with nothing to fill in a sheet: ` + JSON.stringify(j).slice(0, 2500));
      assert.ok(!/inside merged ranges but not in their top-left cell, left out/.test(await said(pg)), `${way}: nothing said as left out`);
    }
    out.push(`Merged cells: four choices (the default as before); filled in every cell and down (hidden left out): the preview, sizes and notes follow, both sheets' ZIPs as check.py works them out, ${c.filled} filled and ${c.kept} kept said; down and across with nothing to fill in a sheet: values of their own kept, the preview the same; the sheet picker's names whole`);

    // a large fill: 3,999,999 cells from one value over 1,000,000 rows the file does not have. The tab answers while it
    // is written, the count goes up, Stop ends it with nothing saved, the next file is saved
    await choose(pg, [D('fill/f-limit.xlsx')]);
    await pg.selectOption('#xc-fill', 'all');
    assert.ok((await optsText(pg)).includes('Tall: 1,000,000 rows × 4 columns'), 'the large fill: its size before saving');
    await pg.click('#run');
    const seen = new Set(); let answered = 0;
    for (let k = 0; k < 2400 && seen.size < 3; k++) {
      const x = await pg.evaluate(() => { const e = document.getElementById('xc-progress'); return e ? e.textContent : ''; }); answered++; // (an evaluate that comes back: the tab is not held)
      const m = /, row ([\d,]+) of 1,000,000$/.exec(x); if (m && m[1] !== '0' && m[1] !== '1,000,000') seen.add(m[1]);
      if (await pg.$('#status.ok, #status.err')) break;
      await pg.waitForTimeout(25);
    }
    assert.ok(seen.size >= 2, `the large fill: counted rows between 0 and 1,000,000 seen: ${[...seen].join(' | ')} (${answered} answers from the tab)`);
    const stop = await pg.$('#xc-stop');
    assert.ok(stop, 'the large fill: Stop is there while it runs');
    await stop.click();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    assert.ok((await pg.$eval('#status', (e) => e.textContent)).includes('Saving stopped; nothing was saved.') && !(await pg.$('#output a.dl')), 'the large fill stopped: said, no file');
    assert.equal(await pg.evaluate(() => document.documentElement.dataset.heavyActive), '0', 'the large fill stopped: no job left running');
    await choose(pg, [D('w05-merges.xlsx')]);
    await pg.selectOption('#xc-fill', 'all');
    [cls, st] = await start(pg);
    l = await links(pg);
    j = judge(['w05-merges.xlsx', 'Merged', await save(pg, l[0][1], 'w05-all.csv'), '--fill', 'all']);
    assert.ok(/\bok\b/.test(cls) && j.same, 'after Stop, the next file: ' + st + JSON.stringify(j).slice(0, 1500));
    // over the limit of cells filled in one sheet: said before saving with both numbers; Start says it, nothing saved
    await choose(pg, [D('fill/f-over.xlsx')]);
    await pg.selectOption('#xc-fill', 'all');
    const overSaid = '“Tall”: filling its merged ranges would write 4,000,003 cells, more than the 4,000,000 this page fills in one sheet, so it cannot be saved this way.';
    assert.ok((await optsText(pg)).includes(overSaid), 'over the fill limit: said before saving: ' + (await optsText(pg)).slice(0, 1500));
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes(overSaid) && !(await pg.$('#output a.dl')), 'over the fill limit: Start says it and saves nothing: ' + st);
    await pg.selectOption('#xc-fill', 'top');
    [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'over the fill limit, then Value in the top-left cell only: saved: ' + st);
    await ctx.close();
    out.push(`a fill of 3,999,999 cells: the tab answered ${answered} times while it ran, ${seen.size} counted rows seen, Stop ended it with nothing saved and no job left, the next file was saved; 4,000,003 cells: said with the limit before saving and at Start`);
  }
  { // a refused file then a good one in the same tab; other types; axe light and dark
    const [ctx, pg] = await open();
    await choose(pg, [D('r05-protected.xlsx')]);
    assert.ok((await pg.$eval('#options .cx-err', (e) => e.textContent)).includes('r05-protected.xlsx is protected with a password'), 'protected alone: said');
    await pg.setInputFiles('#file', D('w05-merges.xlsx')); await ready(pg); // (the picker adds it to the refused one)
    assert.ok(await pg.$('#xc-table') && (await optsText(pg)).includes('Not read: r05-protected.xlsx'), 'after a refused file the next one opens in the same tab');
    assert.ok((await pg.$eval('#xc-pv-merges', (e) => e.textContent)).includes('a value inside a merged range but not in its top-left cell is left out'), 'the preview says merged values are left out of the CSV');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.xlsx, \.xlsm or \.xls file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, [D('w07-text.xlsx'), D('w04-formulas.xlsx')]); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the sheets, the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a protected file then a good one in the same tab; other types skipped in words; axe 0 light/dark with the sheets, preview and result');
  }
  { // keyboard only: picker, the choices, a sheet box, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('w05-merges.xlsx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['xc-mode', 'xc-delim', 'xc-bom', 'xc-hidden', 'xc-s-0-0'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the four choices and the sheet box, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('w07-text.xlsx'), D('w08-sheets.xlsx')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      const wide = await pg.$eval('#xc-table', (e) => e.scrollWidth > e.clientWidth + 1);
      assert.equal(await pg.$eval('#xc-scroll', (e) => !e.hidden), wide, `${w} px: the sideways-scroll line is shown exactly when the table is wider than its box`);
      // (the preview select is shortened to fit by a ResizeObserver, one frame or so after it is drawn or resized: up to
      // 2 s of rounds for that, then the same check)
      const fits = () => { const c = document.createElement('canvas').getContext('2d'); for (const s of document.querySelectorAll('#options select')) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) if (c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20 > s.clientWidth) return false; } return true; };
      await WAIT.poll(pg, fits, null, 2000); // (tests/wait.cjs)
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join('; ')}`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider; selects shown whole');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">A CSV holds values only: formulas, formats, charts and pictures are not in it, and neither are the notes this page shows about each sheet.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'not compared with Excel', 'only the current worksheet', 'Saves only the active sheet', '8,000,000', '640 MiB', 'Stop', '1904', 'counts them and does not change them', 'our decision'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every|each|all|any|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|other converters?)\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits.filter((x) => !/^(each|every|all|any)$/i.test(x)), [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (Not tested, Excel’s own CSV save in Microsoft’s words, limits, our decisions), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { xlsxCsvChecks, xlsxCsvNodeChecks, samples };

if (require.main === module) { // alone: node tests/xlsx-csv-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await xlsxCsvChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('XLSX TO CSV E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('XLSX TO CSV E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
