// Browser checks for Fix CSV for Excel, on the test files of research/fix-csv-for-excel/make_samples.py (made into a
// temporary folder). The browser's own TextDecoder reads the files here (Node's ICU does not decode the CP949
// extension; tests/csv-excel.mjs checks the engine in Node with a table decoder). Each saved copy is judged by
// research/fix-csv-for-excel/check.py (Python codecs, csv, zipfile, ElementTree), not by the site's code.
// Called from e2e.cjs (csvChecks), or alone on a built site: node tests/csv-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/fix-csv-for-excel');
const SEP = { ',': 'comma', '\t': 'tab', ';': 'semicolon' };
const ENC_TEXT = { 'utf-8': 'UTF-8', 'euc-kr': 'Korean (CP949, EUC-KR)', shift_jis: 'Japanese (Shift_JIS, CP932)', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', gb18030: 'Chinese, simplified (GBK, GB18030)', big5: 'Chinese, traditional (Big5)', 'euc-jp': 'Japanese (EUC-JP)', 'windows-1252': 'Western European (Windows-1252)' };
const REFUSE = { empty: /is empty \(0 bytes\)/, zip: /is an Excel workbook \(\.xlsx\) or another ZIP file, not CSV text/, xls: /is an old Excel workbook \(\.xls\), not CSV text/, binary: /does not look like a text file/ };

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-csv-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}

async function csvChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-csv-out-'));
  const URL_ = `${base}/en/fix-csv-for-excel/`;
  const out = [];
  const check = (src, copy, x, numbers) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, x.codec, SEP[x.delimiter], ...(numbers ? ['--numbers'] : [])], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`fix-csv-for-excel: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`fix-csv-for-excel: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('fix-csv-for-excel: ', 30000); // tests/wait.cjs
  const choose = async (pg, file) => {
    await pg.setInputFiles('#file', file);
    await until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#cx-list .cx-table'), 'the preview of ' + path.basename(typeof file === 'string' ? file : file.name));
  };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const autoText = (pg) => pg.$eval('#cx-enc', (s) => s.options[0].textContent);

  { // every test file with the default settings (Automatic, .xlsx with every cell as text); 0 requests from choosing to saving
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, guessed = 0, guessable = 0;
    for (const [f, x] of Object.entries(EXP)) {
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await choose(pg, path.join(DEV, f));
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen');
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      const auto = await autoText(pg);
      if (!x.manual) {
        guessable++;
        if (auto.startsWith(`Automatic: ${ENC_TEXT[x.auto || x.encoding]} (`)) guessed++;
        assert.ok(auto.startsWith(`Automatic: ${ENC_TEXT[x.auto || x.encoding]} (`), `${f}: automatic encoding ${auto}`);
      }
      const unsure = await pg.$$eval('#cx-list .hint.warn', (l) => l.map((e) => e.textContent).join(' '));
      assert.equal(/so Automatic cannot be sure/.test(unsure), !!x.doubt, f + ': unsure note ' + unsure);
      if (x.manual || x.auto) { await pg.selectOption('#cx-enc', x.encoding); await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'redraw'); } // the encoding a person picks from the list
      assert.equal(await pg.$eval('#cx-sep', (s) => s.options[0].textContent), `Automatic: ${{ ',': 'Comma (,)', '\t': 'Tab', ';': 'Semicolon (;)' }[x.delimiter]}`, f + ': separator');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.[a-z]+$/, '.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
      const c = check(path.join(DEV, f), await saved(pg, name), x);
      assert.ok(c.zip_ok && c.cells_same && c.text_style, `${f}: ${JSON.stringify(c)}`);
      assert.ok(line.startsWith(`${f} → ${name}: rows: ${c.source_rows.toLocaleString('en-US')}; columns: up to ${c.source_cols}; read as ${ENC_TEXT[x.encoding]}. Every cell is stored as text, as written.`), f + ': ' + line);
      for (const [k, [n, same]] of Object.entries(c.kinds)) assert.equal(same, n, `${f}: ${k} cells as written`);
      if (x.unclosed_row) assert.ok(st.includes(`A quotation mark that opens a cell in row ${x.unclosed_row} is not closed`), f + ': ' + st);
      if (x.lost === '�') assert.ok(/already holds \d+ replacement characters/.test(st), f + ': ' + st);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' ')); // blob: is the test reading the saved copy
      copies++;
    }
    await ctx.close();
    out.push(`${copies} files as .xlsx with the default settings: every cell the same as Python's csv reads it, every text cell an inline string with number format 49 (@); automatic encoding right on ${guessed} of ${guessable}; ${refused} not CSV text refused in words; 0 requests`);
  }
  { // the two CSV copies of a CP949, a Shift_JIS and a UTF-16 LE file: the same text in UTF-8, with and without a BOM
    const [ctx, pg] = await open(); let n = 0;
    for (const f of ['d05-cp949.csv', 'd07-shift-jis.csv', 'd03-utf16le-bom.txt', 'd10-tab-cp949.tsv', 'd23-formula-like.csv']) {
      for (const [to, suffix] of [['csv-bom', '-utf8-bom'], ['csv', '-utf8']]) {
        await pg.goto(URL_, { waitUntil: 'networkidle' }); await choose(pg, path.join(DEV, f));
        await pg.check(`input[name="cx-out"][value="${to}"]`); // (round buttons since 2026-12-13)
        assert.equal(await pg.$eval('#cx-numbers', (e) => e.disabled), true, 'numbers box off for CSV copies');
        const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
        const name = f.replace(/(\.[a-z]+)$/, suffix + '$1');
        const c = check(path.join(DEV, f), await saved(pg, name), EXP[f]);
        assert.ok(c.same_text && c.rows_same && c.bom === (to === 'csv-bom'), `${f} ${to}: ${JSON.stringify(c)}`);
        if (f === 'd23-formula-like.csv') assert.ok(st.includes('4 cells start with =, +, - or @.'), f + ': ' + st);
        if (/cp949/.test(f)) assert.ok(st.includes('This file has cells that Excel changes when it opens a CSV'), f + ': ' + st);
        if (f === 'd05-cp949.csv') assert.ok(st.includes('1 cells start with =, +, - or @.'), f + ': formula note ' + st);
        n++;
      }
    }
    await ctx.close(); out.push(`${n} CSV copies (CP949, Shift_JIS, UTF-16 LE, tab): the same text in UTF-8, BOM only when chosen`);
  }
  { // the choices: numbers as numbers; another encoding; the preview; focus stays on the changed choice
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 'd20-numbers.csv'));
    await pg.check('#cx-numbers'); const [, st0] = await start(pg);
    const c0 = check(path.join(DEV, 'd20-numbers.csv'), await saved(pg, 'd20-numbers.xlsx'), EXP['d20-numbers.csv'], true);
    assert.ok(c0.cells_same && c0.number_cells === 4, 'numbers as numbers: ' + JSON.stringify(c0));
    assert.ok((await pg.$eval('#output .sl-result', (e) => e.textContent)).includes('Cells that are plain numbers are stored as numbers (4); every other cell as text, as written.'), 'numbers line ' + st0);
    await choose(pg, path.join(DEV, 'd05-cp949.csv'));
    assert.equal(await pg.$eval('#cx-numbers', (e) => e.checked), false, 'a new file starts without numbers');
    const cells = await pg.$$eval('.cx-table tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.textContent)));
    assert.deepEqual(cells[1], ['2', '홍길동', '010-0000-0000', '01234', '1234567812345678', '3-4', '똠방각하, "햏" 확인'], 'preview row 2 (CP949 extension syllables)');
    assert.equal(await pg.$eval('.cx-table caption', (e) => e.textContent), 'All 6 rows, read as Korean (CP949, EUC-KR), separated by Comma (,)', 'caption');
    assert.ok((await pg.$eval('#cx-list', (e) => e.textContent)).includes('In these rows: 7 numbers with a leading zero; 3 numbers of 16 or more digits; 4 values that look like a date or fraction (such as 3-4 or 1/2).'), 'kinds in the preview');
    assert.equal(await pg.$eval('#status', (e) => e.textContent), 'Files selected: 1', 'the preview does not touch the status line');
    await pg.focus('#cx-enc'); await pg.$eval('#cx-enc', (e) => { e.dataset.mark = 'same'; }); await pg.selectOption('#cx-enc', 'utf-8');
    await until(pg, () => /cannot be read as UTF-8/.test(document.getElementById('cx-list').textContent), 'the UTF-8 warning');
    assert.deepEqual(await pg.evaluate(() => [document.activeElement.id, document.activeElement.dataset.mark]), ['cx-enc', 'same'], 'focus stays on the encoding choice');
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && /characters could not be read as UTF-8 and are � in the copy/.test(st), 'wrong encoding chosen: said so: ' + st);
    await pg.selectOption('#cx-enc', 'auto'); await pg.selectOption('#cx-sep', ';');
    await until(pg, () => /separated by Semicolon/.test(document.querySelector('.cx-table caption')?.textContent || ''), 'the semicolon preview');
    await pg.selectOption('#cx-sep', 'auto'); await until(pg, () => /separated by Comma/.test(document.querySelector('.cx-table caption')?.textContent || ''), 'back to comma');
    // a hostile file name is text
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.csv', mimeType: 'text/csv', buffer: fs.readFileSync(path.join(DEV, 'd05-cp949.csv')) }]);
    await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'hostile name preview');
    [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.csv → '), 'hostile name: ' + st);
    assert.equal(await pg.$$eval('#options img, #output img', (l) => l.length), 0, 'no element from the name');
    // a file name with a quote and other awkward characters: the workbook is well-formed XML (read back by Python)
    for (const nm of ['Q3 "final".csv', 'na\ufffeme&<x>.csv']) {
      await pg.setInputFiles('#file', [{ name: nm, mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') }]);
      await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'awkward name preview');
      await start(pg);
      const xf = await saved(pg, 'awkward.xlsx');
      const sheet = execFileSync('python3', ['-I', '-c', 'import zipfile,sys,xml.etree.ElementTree as ET\nz=zipfile.ZipFile(sys.argv[1])\nfor p in z.namelist():\n  ET.fromstring(z.read(p))\nprint(ET.fromstring(z.read("xl/workbook.xml"))[0][0].get("name"))', xf], { encoding: 'utf8' }).trim();
      assert.equal(sheet, nm === 'Q3 "final".csv' ? 'Q3 "final"' : 'name&<x>', 'sheet name of ' + nm);
    }
    // a .csv the browser reports as an Excel type, and one with no type, are taken
    await pg.setInputFiles('#file', [{ name: 'win.csv', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('a,b\n1,2\n') }]);
    await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'Excel-typed csv');
    await pg.setInputFiles('#file', [{ name: 'plain.csv', mimeType: '', buffer: Buffer.from('a,b\n1,2\n') }]);
    assert.equal(await pg.$eval('#filelist li', (e) => e.textContent.startsWith('plain.csv')), true, 'untyped .csv taken');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a CSV, TSV or TXT file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // axe with the preview table and a result on screen, light and dark
    await choose(pg, path.join(DEV, 'd17-xml-edge.csv')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} fix-csv-for-excel with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('numbers as numbers (4 of 11 cells); preview of CP949 rows and the cells Excel changes; UTF-8 chosen for CP949 -> warned and counted; separator choice redraws; focus kept; hostile name as text; Excel-typed and untyped .csv taken, other types skipped; axe 0 light/dark');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 'd07-shift-jis.csv')]);
    await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'keyboard preview');
    const seen = []; tabs = 0;
    while (tabs++ < 25 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 25 && ['cx-enc', 'cx-sep', 'cx-out-xlsx', 'cx-numbers'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, encoding, separator, kind of copy, numbers box, Start, download');
  }
  { // 360 and 320 px: no sideways page scroll with a wide preview and after the run
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await choose(pg, path.join(DEV, 'd01-utf8.csv'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with the preview and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Letters that were saved as ? or � before the file reached you cannot be brought back; look at the preview rows first.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['BOM', 'CP949', 'Shift_JIS', 'leading zero', '11 digits', 'cannot be brought back', 'Windows', 'Excel for Mac', 'What it does not do', '1,048,576', '32,767', 'formulas', 'GB18030', 'decimal comma'])
      assert.ok(own.includes(must), `fix-csv-for-excel page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|without (any )?limit|100 ?%|always|never|best|guarantee[ds]?|safe|recover(s|ed|y)?|restore[sd]?|any (OS|system|computer)|every (version|Excel)|all versions)\b/i;
    assert.ok(!banned.test(own), 'fix-csv-for-excel page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('fix-csv-for-excel: ' + out.join('; '));
}
module.exports = { csvChecks, samples };

if (require.main === module) { // alone: node tests/csv-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await csvChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('CSV E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('CSV E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
