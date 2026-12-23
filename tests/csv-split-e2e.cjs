// Browser checks for Split CSV for Excel, on the test files of research/split-csv-for-excel/make_samples.py (made into
// a temporary folder). Each set of saved parts is judged by research/split-csv-for-excel/check.py (Python csv, zipfile,
// ElementTree), not by the site's code. The engine is checked in Node, with 1,200,000 rows, by tests/csv-split.mjs.
// Called from e2e.cjs (splitCsvChecks), or alone on a built site: node tests/csv-split-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/split-csv-for-excel');
const SEP = { ',': 'comma', '\t': 'tab', ';': 'semicolon' };
const ID = 'split-csv-for-excel';

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-split-csv-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}

async function splitCsvChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-split-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const check = (src, x, files) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), path.join(DEV, src), x.codec, SEP[x.sep], x.header ? 'header' : 'none', ...files], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 30000); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const counted = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || /has \d[\d,]* rows/.test(document.getElementById('cx-list')?.textContent || ''), 'the count');
  const choose = async (pg, file) => { await pg.setInputFiles('#file', file); await counted(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saveParts = async (pg) => { const links = await pg.$$eval('#output a.dl:not([data-all])', (l) => l.map((a) => [a.href, a.getAttribute('download')])); const d = fs.mkdtempSync(path.join(tmp, 'p-'));
    const files = []; for (const [h, n] of links) { const p = path.join(d, n); fs.writeFileSync(p, await blobOf(pg, h)); files.push(p); } return files; };

  { // every file that can be split, in parts of 2 rows of data, as CSV and as .xlsx; 0 requests from choosing to saving
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let judged = 0;
    for (const [f, x] of Object.entries(EXP)) {
      if (x.refuse) continue;
      for (const to of ['csv', 'xlsx']) {
        await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
        await choose(pg, path.join(DEV, f));
        assert.ok((await listText(pg)).includes(`${f} has ${x.rows.toLocaleString('en-US')} rows`), `${f}: row count shown: ${await listText(pg)}`);
        if (!x.header) await pg.uncheck('#sc-header');
        await pg.fill('#sc-per', '2'); await pg.check(`input[name="sc-out"][value="${to}"]`); // (round buttons since 2026-12-13)
        const data = x.header ? x.rows - 1 : x.rows, n = Math.ceil(data / 2);
        await until(pg, () => !!document.querySelector('#cx-list .cx-table'), f + ': the table of parts');
        assert.equal(await pg.$eval('#sc-cap', (e) => e.textContent), `${n} parts, at most 2 rows of data in each`, f + ': caption');
        const [cls, st] = await start(pg);
        if (to === 'xlsx' && x.xlsx_refuse) {
          const want = x.xlsx_refuse === 'cols' ? `Row ${x.xlsx_row} of ${f} has 16,385 columns` : `A cell in row ${x.xlsx_row} of ${f} (column B) is longer than the 32,767 characters`;
          assert.ok(/\berr\b/.test(cls) && st.includes(want) && st.includes('Save it as CSV instead'), `${f}: .xlsx refused in words at the row of the file: ${st}`);
          assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no parts'); continue;
        }
        assert.ok(/\bok\b/.test(cls), `${f} ${to}: ${st}`);
        const ext = to === 'xlsx' ? 'xlsx' : f.split('.').pop(), stem = f.replace(/\.[a-z]+$/, ''), w = (k) => String(k).padStart(2, '0');
        assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [`${stem}-parts.zip`, ...Array.from({ length: n }, (_, i) => `${stem}-part-${w(i + 1)}-of-${w(n)}.${ext}`)], f + ': ZIP and part names');
        const c = check(f, x, await saveParts(pg));
        assert.ok(c.rows_same && c.fits && c.multiline_kept === c.multiline_rows && c.with_header === (x.header ? n : 0) && (to === 'xlsx' ? c.text_cells : c.text_same && c.bom === n), `${f} ${to}: ${JSON.stringify(c)}`);
        assert.ok(st.includes(`${n} files`), f + ': the ZIP saved at once: ' + st);
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
        judged++;
      }
    }
    await ctx.close();
    out.push(`${judged} sets of parts (CSV and .xlsx, 2 rows of data a part) judged by check.py: rows and cells, text, header on every part, BOM, line breaks in cells kept; .xlsx over Excel's column and cell limits refused at the row of the file; 0 requests`);
  }
  { // a first line sep= and a cell outside the standard (2026-12-23): said with the count and after Start, the line on top of every part
    const [ctx, pg] = await open();
    await choose(pg, { name: 'sep.csv', mimeType: 'text/csv', buffer: Buffer.from('sep=;\na;b\n1;"5" wide\n2;x\n') });
    const said = await listText(pg);
    assert.ok(said.includes('sep.csv has 3 rows') && said.includes('The first line, sep=;, only names the separator') && said.includes('Cells that go on after their closing quotation mark: 1, the first in row 2.'), 'sep= and a quote said with the count: ' + said);
    await pg.fill('#sc-per', '1'); const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls) && st.includes('is the first line of every part.'), 'sep=: ' + st);
    assert.deepEqual((await saveParts(pg)).map((f) => fs.readFileSync(f, 'utf8')), ['\ufeffsep=;\na;b\n1;"5" wide\n', '\ufeffsep=;\na;b\n2;x\n'], 'the line, then the header, on every part');
    await ctx.close(); out.push('a first line sep= on top of every part; a cell outside the standard counted');
  }
  { // the choices and the sentences
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 's07-small.csv'));
    const t = await listText(pg);
    assert.ok(t.includes('That fits in one Excel sheet (1,048,576 rows), so the file does not need to be split.') && t.includes('there is nothing to split'), 'small file: ' + t);
    assert.equal(await pg.$eval('#cx-list a', (a) => a.getAttribute('href')), '/en/fix-csv-for-excel/', 'small file: link to Fix CSV for Excel');
    let [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && st === 's07-small.csv has 3 rows of data, which fit in one part of 1,048,575 rows, so nothing was split.', 'nothing to split: ' + st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no file when nothing is split');
    // the number of rows follows the header box until it is typed in; a wrong number is said in words
    assert.equal(await pg.$eval('#sc-per', (e) => e.value), '1048575');
    await pg.uncheck('#sc-header'); assert.equal(await pg.$eval('#sc-per', (e) => e.value), '1048576', 'without a header: 1,048,576');
    assert.ok((await pg.$eval('#sc-per-hint', (e) => e.textContent)).startsWith('At most 1,048,576'), 'hint follows the box');
    await pg.check('#sc-header'); await pg.fill('#sc-per', '0');
    await until(pg, () => /whole number from 1 to 1,048,575/.test(document.getElementById('cx-list').textContent), 'the size sentence');
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('Enter the number of rows of data in each part as a whole number from 1 to 1,048,575'), 'size refused: ' + st);
    await pg.fill('#sc-per', '1,000'); await pg.check('#sc-header'); assert.equal(await pg.$eval('#sc-per', (e) => e.value), '1,000', 'a typed number stays');
    // unclosed quote: said when counting and on Start, nothing split
    await choose(pg, path.join(DEV, 's06-unclosed.csv'));
    assert.ok((await pg.$eval('#cx-list .cx-err', (e) => e.textContent)).startsWith('A quotation mark that opens a cell in row 3 is not closed'), 'unclosed in the count');
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('row 3 is not closed') && st.includes('Nothing was split.'), 'unclosed: ' + st);
    // not text
    await pg.setInputFiles('#file', path.join(DEV, 'r01-zip.csv')); await until(pg, () => !!document.querySelector('#options .cx-err'), 'refusal');
    assert.ok(/not CSV text/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'ZIP refused');
    // the table: parts, names and the rows of the file each holds
    await choose(pg, path.join(DEV, 's01-multiline.csv')); await pg.fill('#sc-per', '2');
    await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'table');
    const rows = await pg.$$eval('#cx-list tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.textContent)));
    assert.deepEqual([rows.length, rows[0], rows.at(-1)], [13, ['1', 's01-multiline-part-01-of-13.csv', '2–3', '3'], ['13', 's01-multiline-part-13-of-13.csv', '26–26', '2']], 'table rows: ' + JSON.stringify(rows.slice(0, 2)));
    assert.ok((await listText(pg)).includes('The table leaves out 0 parts') === false, 'no "leaves out" line for 13 parts shown whole');
    await pg.fill('#sc-per', '1'); await until(pg, () => /leaves out 12 parts/.test(document.getElementById('cx-list').textContent), 'the leave-out line for 25 parts');
    // a hostile file name is text
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(1)>.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n3,4\n5,6\n') }]); await counted(pg);
    await pg.fill('#sc-per', '1'); [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(1)>.csv → 3 parts'), 'hostile name: ' + st);
    assert.equal(await pg.$$eval('#options img, #output img', (l) => l.length), 0, 'no element from the name');
    // axe with the table and a result on screen, light and dark
    await choose(pg, path.join(DEV, 's02-cp949.csv')); await pg.fill('#sc-per', '5'); await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'table'); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the table and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('nothing to split said (with a link to Fix CSV for Excel), no file; rows per part follow the header box, a wrong number refused in words; unclosed quote said when counting and on Start; ZIP refused; table of parts; hostile name as text; axe 0 light/dark');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 's01-multiline.csv')]);
    await counted(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 25 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) {
      await pg.keyboard.press('Tab'); const id = await pg.evaluate(() => document.activeElement.id); seen.push(id);
      if (id === 'sc-per') { await pg.keyboard.press('ControlOrMeta+A'); await pg.keyboard.type('10'); }
    }
    assert.ok(tabs < 25 && ['cx-enc', 'cx-sep', 'sc-header', 'sc-per', 'sc-out-csv'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    assert.ok((await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('s01-multiline.csv → 3 parts'), 'keyboard run: 10 rows a part');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, encoding, separator, header box, rows per part, kind of part, Start, download');
  }
  { // 360 and 320 px: no sideways page scroll with the table and after the run
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await choose(pg, path.join(DEV, 's01-multiline.csv')); await pg.fill('#sc-per', '3'); await until(pg, () => !!document.querySelector('#cx-list .cx-table'), 'table');
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the table`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with the table and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['1,048,576', '1,048,575', 'This data set is too large for the Excel grid', 'split -l', 'header', 'BOM', 'free', 'sign-up', 'What it does not do', 'Excel for Windows', '1,000 parts', 'Fix CSV for Excel'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|without (any )?limit|100 ?%|always|never|best|guarantee[ds]?|safe|any (OS|system|computer)|every (version|Excel)|all versions)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    assert.ok(html.includes('href="/en/split-csv-for-excel/"') && (await (await fetch(`${base}/en/fix-csv-for-excel/`)).text()).includes('<a href="/en/split-csv-for-excel/">Split CSV for Excel</a>'), 'Fix CSV for Excel links here from its article');
    out.push('page: required facts present, no banned words, linked from Fix CSV for Excel');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { splitCsvChecks, samples };

if (require.main === module) { // alone: node tests/csv-split-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await splitCsvChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('SPLIT CSV E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('SPLIT CSV E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
