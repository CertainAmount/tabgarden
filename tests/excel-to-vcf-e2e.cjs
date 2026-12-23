// Browser checks for Excel to VCF, on the made-up tables of research/excel-to-vcf/make_samples.mjs (made into a
// temporary folder). Each saved copy is judged by research/excel-to-vcf/check.py (a separate reader in Python), not by
// the site's code. Called from e2e.cjs (excelVcfChecks, excelVcfNodeChecks), or alone on a built site:
// node tests/excel-to-vcf-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/excel-to-vcf');
const REFUSE = { empty: /is empty \(0 bytes\)/, notTable: /is not an \.xlsx, \.xls or CSV file|has an Excel name but is not an Excel workbook/, encrypted: /is protected with a password/, rows: /has more than 100,000 rows of contacts in this sheet/ };

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ev-e2e-'));
  execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), dir, '--big', '1000000'], { stdio: 'ignore' });
  return dir;
}

function excelVcfNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'excel-to-vcf.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/excel-to-vcf.mjs:\n' + r.stdout + r.stderr);
  results.push('excel-to-vcf node: ' + r.stdout.trim().split('\n').join('; '));
}

async function excelVcfChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ev-out-'));
  const URL_ = `${base}/en/excel-to-vcf/`;
  const out = [];
  const judge = (f, copy, o = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--table', path.join(DEV, f), '--copy', copy, '--expected', path.join(DEV, 'expected.json'), '--version', o.version || '3.0',
    ...(o.fixKr ? ['--fixkr'] : []), '--exp', o.exp || 'drop', '--slash', o.slash || 'skip', '--repeats', o.repeats || 'keep', ...(o.fillMerged ? ['--fill-merged'] : []), ...(o.sheet ? ['--sheet', o.sheet] : []), ...(o.map ? ['--map', JSON.stringify(o.map)] : []), ...(o.head != null ? ['--head', String(o.head)] : [])], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000 }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`excel-to-vcf: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`excel-to-vcf: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push('excel-to-vcf: a dialog opened: ' + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('excel-to-vcf: ', 60000); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#options > .cx-err') || !!document.querySelector('#ev-list .rp-card') || !!document.querySelector('#ev-list .cx-err'), 'the cards');
  const settle = async (pg) => { await until(pg, () => !document.querySelector('#ev-list[data-busy]'), 'the cards drawn again'); await ready(pg); };
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const mapOf = (pg) => pg.$$eval('#ev-map-box select', (l) => l.map((s) => s.value));

  { // every table with the defaults: the guessed columns are the intended ones, the cards are drawn, the copy is the
    // judge's, 0 requests from choosing to the copy; refused files say why in words, before and after Start
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, contacts = 0;
    for (const [f, x] of Object.entries(EXP)) {
      if (f === 'big-cell.csv') continue;
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', path.join(DEV, f)); await ready(pg);
      if (x.refuse) {
        const said = await pg.$eval('#options', (e) => e.textContent);
        assert.ok(REFUSE[x.refuse].test(said) && said.includes(f), `${f}: refused when chosen: ${said}`);
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      assert.deepEqual(await mapOf(pg), x.map, f + ': columns guessed');
      const cards = await pg.$$eval('#ev-list .rp-card', (l) => l.length);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.[^.]+$/, '.vcf');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = judge(f, await saved(pg, name));
      assert.ok(c.same, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.equal(cards, Math.min(12, c.cards), f + ': cards drawn');
      const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
      assert.ok(line.startsWith(`${name}: ${c.cards} contact`), f + ': the result line names the count: ' + line);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      copies++; contacts += c.cards;
    }
    await ctx.close();
    out.push(`${copies} tables with the defaults: ${contacts} contacts, the same as check.py, columns as intended, cards drawn; ${refused} refused in words (0 bytes, text named .xlsx, password, ZIP that is no workbook, binary CSV, 1,000,000 rows); 0 requests`);
  }
  { // a CSV that says little about itself (2026-12-23): a first line sep= is no contact, text after a closing quote is counted, a guessed encoding is named
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', { name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.concat([Buffer.from('sep=;\nName;Phone\n'), Buffer.from([0xb1, 0xe8, 0xb9, 0xce, 0xbc, 0xf6]), Buffer.from(';"010-0000-0000" home\n')]) }); await ready(pg);
    const said = await pg.$eval('#options', (e) => e.textContent);
    assert.ok(said.includes('The first line, sep=;, only names the separator') && said.includes('Cells that go on after their closing quotation mark: 1, the first in row 2.') && said.includes('it was read as Korean (CP949, EUC-KR), guessed from its bytes'), 'what the CSV holds is said: ' + said);
    await ctx.close(); out.push('a CSV with a first line sep=, text after a closing quote and no named encoding: each said');
  }
  { // other choices: vCard 4.0, the 0 put back, 1.01E+10 kept, 5/1/1990 read, repeats left out, merged cells filled,
    // another sheet, one file per contact, a column changed by hand
    const [ctx, pg] = await open(); let n = 0;
    const cases = [
      ['x01-korean.xlsx', { version: '4.0', fixKr: true, repeats: 'drop', slash: 'mdy' }],
      ['c03-cp949.csv', { fixKr: true, exp: 'keep', slash: 'dmy' }],
      ['x02-sheets.xlsx', { fillMerged: true }],
      ['x02-sheets.xlsx', { sheet: 'Old' }],
      ['c02-type-columns.csv', { out: 'zip' }],
      ['c04-no-header.csv', { col3: 'note' }],
    ];
    for (const [f, o] of cases) {
      await choose(pg, path.join(DEV, f));
      if (o.sheet) { await pg.selectOption('#ev-sheet', { label: `${o.sheet} (hidden)` }); await settle(pg); }
      if (o.version) await pg.check(`input[name="ev-ver"][value="${o.version}"]`); // (round buttons since 2026-12-13)
      if (o.fixKr) await pg.check('#ev-kr');
      if (o.exp) await pg.selectOption('#ev-exp', o.exp);
      if (o.slash) await pg.selectOption('#ev-slash', o.slash);
      if (o.repeats) await pg.check('#ev-repeats');
      if (o.fillMerged) await pg.check('#ev-merged');
      if (o.out) await pg.selectOption('#ev-out', o.out);
      if (o.col3) await pg.selectOption('#ev-col-3', o.col3);
      await settle(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
      const name = f.replace(/\.[^.]+$/, o.out === 'zip' ? '-vcf.zip' : '.vcf');
      const map = o.col3 ? EXP[f].map.map((x, i) => (i === 3 ? o.col3 : x)) : null;
      const c = judge(f, await saved(pg, `${n}-${name}`), { ...o, map: o.sheet ? ['fn', 'cell'] : map, head: o.sheet ? 0 : undefined });
      assert.ok(c.same, `${f} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      if (o.out === 'zip') assert.ok(c.files_in_zip === c.cards && c.zip_names_unique, 'zip: one file per contact');
      if (o.fixKr) assert.ok((await pg.$eval('#ev-list', (e) => e.textContent)).includes('A 0 was put in front of'), 'the 0 said');
      n++;
    }
    await ctx.close(); out.push(`${n} copies with other choices (4.0, 0 put back, 1.01E+10 kept, both slash orders, repeats out, merged filled, hidden sheet, ZIP, a column changed by hand): same as check.py`);
  }
  { // what is said in words; the cards are text; a file name and cell values with markup stay text; other types skipped
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 'x01-korean.xlsx'));
    const t = await pg.$eval('#ev-list', (e) => e.textContent);
    for (const must of ['Rows without a name or company, left out: 1 (row 42).', 'Phone numbers stored as numbers in the sheet, written with all their digits:', 'Phone numbers with 10 digits that start with 102 to 109: 14', 'Birthdays written like 5/1/1990, left out until you choose how to read them: 1', 'Birthdays without a year, left out because vCard 3.0 has no form for them', 'Contacts with the same name and a phone number or email in common: 2 groups', 'Cells with an error value such as #N/A, read as empty: 1.'])
      assert.ok(t.includes(must), 'x01 notes: missing ' + must + ' in ' + t);
    assert.ok(/The first 12 of 46 contacts/.test(t), 'cards head: ' + t.slice(0, 300));
    // several values in one cell: the two groups of sentences, what the copy leaves out first; the card shows each number
    await choose(pg, path.join(DEV, 'x04-multi.xlsx'));
    const heads = await pg.$$eval('#ev-list h2.ev-h', (l) => l.map((e) => e.textContent));
    assert.deepEqual(heads, ['Left out or changed in the copy', 'Also note'], 'two groups: ' + heads.join(' | '));
    const firstGroup = await pg.$eval('#ev-list ul.ev-notes', (e) => e.textContent);
    for (const must of ['Cells with more than one phone number or mail address, saved as separate lines: 7 (row 2, 3, 10, 11)', 'saved as one value as written: 2 (row 8, 9)', 'a comma can be a dialling pause', 'full-width characters or invisible characters', 'do not look like a mail address, saved as written: 1 (row 4)', 'Phone numbers written like 1.01E+10, left out'])
      assert.ok(firstGroup.includes(must), 'x04 first group: missing ' + must + ' in ' + firstGroup);
    const ganaTel = await pg.$$eval('#ev-list .rp-card', (l) => [...l[0].querySelectorAll('li')].map((e) => e.textContent).filter((x) => x.startsWith('Mobile')));
    assert.deepEqual(ganaTel, ['Mobile 010-2111-2222', 'Mobile 02-0000-4444'], 'card shows both numbers: ' + ganaTel.join(' | '));
    await choose(pg, path.join(DEV, 'x01-korean.xlsx'));
    await pg.click('#ev-list .rp-more'); assert.equal(await pg.$$eval('#ev-list .rp-card', (l) => l.length), 24, 'Show more adds 12');
    await choose(pg, path.join(DEV, 'c05-hostile.csv'));
    const names = await pg.$$eval('#ev-list .rp-card-name', (l) => l.map((e) => e.textContent));
    assert.ok(names.includes('<img src=x onerror=alert(1)>'), 'markup shown as text: ' + names.join(' | '));
    assert.equal(await pg.$$eval('#options img, #options script, #output img, #options a, #ev-list a', (l) => l.length), 0, 'no element from the values');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.csv', mimeType: 'text/csv', buffer: fs.readFileSync(path.join(DEV, 'c04-no-header.csv')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('img', (l) => l.filter((i) => /x$/.test(i.getAttribute('src') || '')).length), 0, 'no element from the name');
    assert.ok((await pg.$eval('#ev-summary', (e) => e.textContent)).startsWith('<img src=x onerror=alert(2)>.csv: '), 'name in the summary as text');
    await start(pg); assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['_img src=x onerror=alert(2)_.vcf'], 'saved name without < >');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not an \.xlsx, \.xls or CSV file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // one cell of 10 MiB: cut with a note, the page keeps working
    await choose(pg, path.join(DEV, 'big-cell.csv'));
    assert.ok((await pg.$eval('#ev-list', (e) => e.textContent)).includes('longer than 1,048,576 characters and was cut there'), 'big cell said');
    const [cls2] = await start(pg); assert.ok(/\bok\b/.test(cls2), 'big cell saved');
    await ctx.close();
    out.push('notes in words in two groups, what is left out first (several numbers or addresses in a cell, full-width and invisible characters, no name, numbers, lost 0, slash dates, no year, same-name groups, #N/A); Show more; markup in values and in the file name stays text, no dialog; other types skipped; a 10 MiB cell cut with a note');
  }
  { // axe (WCAG 2.2 AA and best practice) on the empty page, with a table chosen, after Start and with a refused file,
    // at 1280, 360 and 320 px, light and dark; nothing to press under 24 x 24 px; no sideways scroll
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    let runs = 0;
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      for (const scheme of ['light', 'dark']) {
        const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true, colorScheme: scheme } : { viewport: { width: w, height: h }, colorScheme: scheme });
        const axe = async (state) => {
          await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} ${w} px ${state}: ${v.join(' | ')}`);
          const small = await pg.evaluate(() => [...document.querySelectorAll('section.tool select, section.tool button, section.tool summary, section.tool a, section.tool input:not([type=checkbox]):not([type=file])')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24); }).map((e) => e.id || e.className || e.tagName));
          assert.deepEqual(small, [], `${w} px ${state}: smaller than 24 px`);
          const boxes = await pg.evaluate(() => [...document.querySelectorAll('section.tool input[type=checkbox]')].map((e) => e.closest('label').getBoundingClientRect().height));
          assert.ok(boxes.every((x) => x >= 24), `${w} px ${state}: a check box's label under 24 px`);
          assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w} px ${state}: sideways scroll`);
          runs++;
        };
        await axe('empty');
        await pg.setInputFiles('#file', path.join(DEV, 'x01-korean.xlsx')); await ready(pg); await axe('chosen');
        await pg.click('#ev-list details summary'); await axe('vCard text open');
        if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
        await pg.waitForSelector('#status.ok'); await axe('result');
        await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', path.join(DEV, 'r03-password.xlsx')); await ready(pg); await axe('refused');
        await pg.click('#run'); await pg.waitForSelector('#status.err'); await axe('error');
        await ctx.close();
      }
    }
    out.push(`axe 0 in ${runs} states (empty, chosen, vCard text open, result, refused, error) x 1280/360/320 px x light/dark; nothing to press under 24 px; no sideways scroll`);
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'c04-no-header.csv')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 60 && ['ev-head', 'ev-col-0', 'ev-col-3', 'ev-ver-30', 'ev-out'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the column choices, Start, download');
  }
  { // offline: the page opened online, the network cut, then a workbook converted (its reader was fetched while idle)
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.waitForTimeout(1500); // idle fetches: the workbook reader, the card preview, the vCard reader, the ZIP writer
    await ctx.setOffline(true); reqs.length = 0;
    for (const [f, o] of [['x01-korean.xlsx', {}], ['c02-type-columns.csv', { out: 'zip' }], ['x03-old.xls', {}]]) {
      await pg.setInputFiles('#file', path.join(DEV, f)); await ready(pg);
      assert.ok(await pg.$$eval('#ev-list .rp-card', (l) => l.length) > 0, f + ' offline: cards');
      if (o.out) await pg.selectOption('#ev-out', o.out);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' offline: ' + st);
      const c = judge(f, await saved(pg, 'off-' + f + (o.out ? '.zip' : '.vcf')), o);
      assert.ok(c.same, f + ' offline: ' + JSON.stringify(c).slice(0, 800));
    }
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'offline: requests tried: ' + reqs.join(' '));
    await ctx.close(); out.push('offline after load: .xlsx, CSV to ZIP and .xls converted, same as check.py, 0 requests tried');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">It reads one sheet of an .xlsx, .xls or CSV contact list and writes vCard 3.0 or 4.0, not the older 2.1. Look over the cards before you save.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['RFC 6350', 'RFC 2426', '2.1', 'not tested', '0 network requests', '010', '1.01E+10', '75'])
      assert.ok(own.includes(must), `excel-to-vcf page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|every phone|all phones|any phone)\b/i;
    assert.ok(!banned.test(own), 'excel-to-vcf page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('excel-to-vcf: ' + out.join('; '));
}
module.exports = { excelVcfChecks, excelVcfNodeChecks, samples };

if (require.main === module) { // alone: node tests/excel-to-vcf-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await excelVcfChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('EXCEL-TO-VCF E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('EXCEL-TO-VCF E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
