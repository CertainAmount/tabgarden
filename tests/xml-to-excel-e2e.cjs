// XML to Excel: the engine's Node test (tests/xml-to-excel.mjs) and the browser checks of the page, on the test files of
// research/xml-to-excel/make_samples.py (made into a temporary folder) and the public files of
// fixtures/public-samples/xml (next to this site). Each saved file is judged by research/xml-to-excel/check.py, a
// separate reader in Python on expat, not by the site's code.
// Called from e2e.cjs (sections xml-to-excel and xml-to-excel-node), or alone on a built site:
// node tests/xml-to-excel-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/xml-to-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xml');
const ID = 'xml-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const REFUSE = {
  'b01-mismatch.xml': /b01-mismatch\.xml, line 2: /,
  'b02-unclosed.xml': /b02-unclosed\.xml/,
  'b03-nul.xml': /b03-nul\.xml, line 1: a control character that XML 1\.0 does not allow \(such as NUL\)/,
  'b04-bad-utf8.xml': /b04-bad-utf8\.xml/,
  'b05-entity-bomb.xml': /b05-entity-bomb\.xml/,
  'b06-deep.xml': /b06-deep\.xml, line 1: elements nested more than 1,000 deep/,
  'b07-empty.xml': /b07-empty\.xml/,
  'b10-two-roots.xml': /b10-two-roots\.xml/,
};
const CSV_OF = { 'x02-namespaces.xml': ';', 'x06-latin1.xml': 'tab', 'x19-quoting.xml': ',' }; // saved as CSV with that separator

const { samples } = require('./xml-to-excel-samples.cjs');

function xmlNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xml-to-excel.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 1500000 });
  assert.equal(r.status, 0, 'tests/xml-to-excel.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').pop());
}

async function xmlChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  const DEV = samples();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xml-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const D = (f) => path.join(DEV, f);
  const judge = (xml, saved, o = {}) => {
    const args = [path.join(RES, 'check.py'), xml, saved, ...(o.row ? ['--row', o.row] : []), ...(o.repeat ? ['--repeat', o.repeat] : []), ...(o.ancestors ? ['--ancestors'] : []), ...(o.sep ? ['--sep', o.sep] : []), ...(o.bom === false ? ['--bom', 'no'] : [])];
    const p = spawnSync('python3', ['-I', ...args], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
    return JSON.parse(p.stdout || '{"checked":{},"wrong":["check.py: ' + String(p.stderr).slice(-300).replace(/["\n\\]/g, ' ') + '"]}');
  };
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 60000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#options > .cx-err') || !!document.querySelector('#xe-row-said') || !!document.querySelector('#xe-plan-err'), 'the table');
  const fresh = async (pg) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); };
  const choose = async (pg, files) => { await fresh(pg); await pg.setInputFiles('#file', files); await ready(pg); };
  const settle = (pg, before) => until(pg, (b) => { const t = document.getElementById('xe-list'); return !!document.getElementById('xe-row-said') && !!t && t.textContent !== b; }, 'the new table', 60000, before);
  const listText = (pg) => pg.$eval('#xe-list', (e) => e.textContent);
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const save = async (pg, href, name) => { const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const table = (pg) => pg.$$eval('#xe-table tr', (l) => l.map((r) => [...r.cells].map((c) => c.textContent)));
  const setOut = async (pg, csv, sep) => {
    await pg.selectOption('#xe-out', csv ? 'csv' : 'xlsx');
    if (csv) { await until(pg, () => !document.querySelector('label.xe-csv').hidden, 'the CSV choices'); await pg.selectOption('#xe-sep', sep); }
  };

  try {
    { // each made-up file and public file alone: the saved .xlsx (and a CSV for some) judged by check.py; refusals in words; 0 requests
      const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      let saved = 0, refused = 0, checks = 0;
      const files = [...fs.readdirSync(DEV).filter((f) => f.endsWith('.xml')).sort().map((f) => D(f)), ...fs.readdirSync(PUB).filter((f) => f.endsWith('.xml')).sort().map((f) => path.join(PUB, f))];
      for (const file of files) {
        const f = path.basename(file);
        await fresh(pg); reqs.length = 0;
        await pg.setInputFiles('#file', file); await ready(pg);
        if (REFUSE[f]) {
          assert.ok(REFUSE[f].test(await optsText(pg)), f + ': refused when chosen: ' + await optsText(pg));
          const [cls, st] = await start(pg);
          assert.ok(/\berr\b/.test(cls) && REFUSE[f].test(st), `${f}: ${st}`);
          assert.equal((await links(pg)).length, 0, f + ': nothing saved'); refused++; continue;
        }
        filled(await optsText(pg), f + ' list');
        assert.ok(/^Values in the table: [\d,]+ of the [\d,]+ in the file\./.test(await pg.$eval('#xe-values', (e) => e.textContent)), f + ': the count of values');
        const csv = CSV_OF[f];
        if (csv) await setOut(pg, true, csv);
        const [cls, st] = await start(pg);
        assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
        const l = await links(pg);
        const stem = f.replace(/\.xml$/, '');
        assert.deepEqual(l.map((a) => a[0]), [`${stem}.${csv ? 'csv' : 'xlsx'}`], f + ': one file');
        if (!csv) assert.ok(/^The \.xlsx was read back before saving: .*, the same as written\.$/.test(await pg.$eval('#xe-back', (e) => e.textContent)), f + ': read back the same');
        const j = judge(file, await save(pg, l[0][1], l[0][0]), csv ? { sep: csv } : {});
        assert.deepEqual(j.wrong, [], `${f}: check.py`);
        checks += Object.values(j.checked).reduce((a, b) => a + b, 0); saved++;
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      }
      await ctx.close();
      out.push(`${saved} files saved alone (5 public), each judged by check.py (${checks} checks, 0 wrong); ${refused} refused in words; 0 requests`);
    }
    { // pasted XML: read a moment after typing stops, as pasted.xml; the table and the counts; the button reads it at once
      const [ctx, pg] = await open();
      await pg.click('#xe-paste-box summary');
      await pg.fill('#xe-paste', '<orders>\n  <order id="A-17"><item>Tea</item><item>Cups</item><total currency="EUR">12.50</total></order>\n  <order id="A-18"><item>Rice</item><total currency="EUR">4</total></order>\n</orders>');
      await ready(pg);
      assert.equal(await pg.$eval('#xe-row-said', (e) => e.textContent), 'Each <order> element (/orders/order) is one row: 2 rows, 5 columns.', 'the row said');
      assert.equal(await pg.$eval('#xe-values', (e) => e.textContent), 'Values in the table: 9 of the 9 in the file.', 'the values');
      assert.deepEqual(await table(pg), [['@id', 'item[1]', 'item[2]', 'total.@currency', 'total'], ['A-17', 'Tea', 'Cups', 'EUR', '12.50'], ['A-18', 'Rice', '', 'EUR', '4']], 'the preview: the example of the page text');
      const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
      assert.deepEqual((await links(pg)).map((a) => a[0]), ['pasted.xlsx'], 'saved as pasted.xlsx');
      const before = await listText(pg);
      await pg.fill('#xe-paste', '<r><a>1</a><a>2</a><a>3</a></r>');
      await pg.click('#xe-paste-go'); await settle(pg, before);
      assert.equal(await pg.$eval('#xe-row-said', (e) => e.textContent), 'Each <a> element (/r/a) is one row: 3 rows, 1 column.', 'the button reads the new text');
      await ctx.close(); out.push('pasted XML read as pasted.xml after typing stops and with the button; the example table of the page text shown as written');
    }
    { // the choices: another row element, repeats in one cell, ancestors as columns; each saved CSV judged with them
      const [ctx, pg] = await open();
      await choose(pg, [D('x12-groups.xml')]);
      const opts = await pg.$$eval('#xe-row option', (l) => l.map((o) => o.textContent));
      assert.ok(opts[0].startsWith('/library/shelf (') && opts.some((o) => o.startsWith('/library/shelf/book (')), 'the repeating paths offered: ' + opts.join(' | '));
      let before = await listText(pg);
      const bookId = await pg.$$eval('#xe-row option', (l) => l.find((o) => o.textContent.startsWith('/library/shelf/book (')).value);
      await pg.selectOption('#xe-row', bookId); await settle(pg, before);
      assert.ok((await pg.$eval('#xe-row-said', (e) => e.textContent)).startsWith('Each <book> element (/library/shelf/book) is one row'), 'another row element');
      assert.ok((await pg.$eval('#xe-values', (e) => e.textContent)).endsWith('The first note below says where the others are.'), 'values outside said');
      assert.ok(/^Values outside the rows, not in the table: \d+ \(/.test(await pg.$eval('#xe-notes li.xe-out', (e) => e.textContent)), 'the first note: what is not in the table');
      before = await listText(pg);
      await pg.check('#xe-anc'); await settle(pg, before);
      assert.ok((await table(pg))[0].includes('/library/@city'), 'ancestors as columns');
      await setOut(pg, true, ',');
      let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
      let l = await links(pg);
      assert.deepEqual(judge(D('x12-groups.xml'), await save(pg, l[0][1], 'groups-books.csv'), { row: '/library/shelf/book', ancestors: true }).wrong, [], 'check.py: books with ancestors');
      await choose(pg, [D('x11-orders.xml')]);
      before = await listText(pg);
      await pg.selectOption('#xe-repeat', 'join'); await settle(pg, before);
      assert.ok((await table(pg)).some((r) => r.some((c) => c.includes('\n'))), 'repeats in one cell, one per line');
      [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
      l = await links(pg);
      assert.deepEqual(judge(D('x11-orders.xml'), await save(pg, l[0][1], 'orders-join.xlsx'), { repeat: 'join' }).wrong, [], 'check.py: repeats joined, .xlsx');
      await ctx.close(); out.push('another row element, ancestors as columns, repeats in one cell: the preview changes, the saved files judged by check.py');
    }
    { // an .xlsx that does not read back as written: not offered. The page's reader of the new .xlsx is made to count one
      // cell more (a stand-in of src/xml-table-read.js served to the worker; no file of ours makes the two differ)
      const ctx = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx);
      await ctx.route(/\/xml-table-read[^/]*\.js$/, async (r) => { const res = await r.fetch(); const body = (await res.text()).replace('if (r.row > 1) cells++;', 'if (r.row > 1) cells += 2;'); r.fulfill({ response: res, body }); });
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', D('x01-catalog.xml')); await ready(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && /read back before saving, does not match what was written .* It is not offered for saving; choose CSV under Save as\./.test(st), 'Start says why: ' + st);
      assert.deepEqual(await links(pg), [], 'no download for an .xlsx that does not read back as written');
      await setOut(pg, true, ',');
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2), 'the CSV is still offered: ' + s2);
      await ctx.close();
      out.push('an .xlsx that does not read back as written: said, not offered; CSV offered');
    }
    { // over a limit: said with the limit, then the next file; past Excel's columns: the .xlsx refused, the CSV saved
      const [ctx, pg] = await open();
      await choose(pg, [D('b06-deep.xml')]);
      assert.ok((await optsText(pg)).includes('more than 1,000 deep'), 'the depth limit said');
      await pg.setInputFiles('#file', D('x01-catalog.xml')); await until(pg, () => !!document.getElementById('xe-row-said'), 'the next file');
      const [c0] = await start(pg); assert.ok(/\bok\b/.test(c0), 'the next file saved');
      const wide = '<r><row>' + Array.from({ length: 16385 }, (_, i) => `<c${i}>1</c${i}>`).join('') + '</row><row><c0>2</c0></row></r>';
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'wide.xml', mimeType: 'application/xml', buffer: Buffer.from(wide) }]); await ready(pg);
      assert.ok((await listText(pg)).includes('more columns than the 16,384 an Excel sheet holds'), 'the column limit said before Start');
      const [c1, s1] = await start(pg);
      assert.ok(/\berr\b/.test(c1) && /16,384/.test(s1) && /Choose CSV under Save as/.test(s1), 'Start: ' + s1);
      assert.deepEqual(await links(pg), [], 'no .xlsx');
      await setOut(pg, true, ',');
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2), s2);
      const l = await links(pg);
      const csv = fs.readFileSync(await save(pg, l[0][1], 'wide.csv'), 'utf8');
      assert.equal(csv.split('\r\n')[0].split(',').length, 16385, 'the CSV has the 16,385 columns');
      await ctx.close(); out.push('over the depth limit: said with 1,000, the next file saved; 16,385 columns: .xlsx refused with the limit, CSV saved');
    }
    { // nested 900 deep, 16 MB: while the rows are laid out the count moves on inside a piece of 4 MiB, and Stop works
      // there (pressed from the page when the third count of the layout is shown); then the next file is read
      const [ctx, pg] = await open();
      const block = Array.from({ length: 900 }, (_, i) => `<e${i % 7} k="${i}">`).join('') + 'v' + Array.from({ length: 900 }, (_, i) => `</e${(899 - i) % 7}>`).join('');
      const deep = Buffer.from('<r>' + block.repeat(Math.floor(16000000 / block.length)) + '</r>');
      await pg.evaluate(() => {
        window.__seen = [];
        new MutationObserver(() => {
          const p = document.getElementById('xe-progress'), t = p && p.textContent;
          if (!t || window.__seen[window.__seen.length - 1] === t) return;
          window.__seen.push(t);
          const m = /^Laying out the rows: ([\d.]+) of ([\d.]+) MB read\.$/.exec(t);
          if (m && +m[1] < +m[2] && window.__seen.filter((x) => x.startsWith('Laying out')).length === 3) document.getElementById('xe-stop').click();
        }).observe(document.getElementById('options'), { subtree: true, childList: true, characterData: true });
      });
      await pg.setInputFiles('#file', [{ name: 'deep.xml', mimeType: 'application/xml', buffer: deep }]);
      await until(pg, () => !!document.getElementById('xe-stopped') || !!document.getElementById('xe-row-said'), 'stopped while laying out', 120000);
      const seen = await pg.evaluate(() => window.__seen), lay = seen.filter((x) => x.startsWith('Laying out')).map((x) => +/: ([\d.]+) of/.exec(x)[1]);
      assert.ok(await pg.$('#xe-stopped'), 'Stop during the layout: said; counts seen: ' + seen.join(' | '));
      // (the ends of the pieces are 4.2, 8.4 and 12.6 MB: one count a piece showed only those)
      assert.ok(lay.length === 3 && lay[0] < lay[1] && lay[1] < lay[2] && lay.some((x) => ![4.2, 8.4, 12.6].includes(x)), 'the layout count moved on inside a piece: ' + lay.join(', '));
      await pg.setInputFiles('#file', D('x01-catalog.xml')); await until(pg, () => !!document.getElementById('xe-row-said'), 'the next file');
      await ctx.close(); out.push('nested 900 deep (16 MB): the layout count moved on inside a piece of 4 MiB, Stop during the layout said, the next file read');
    }
    { // no value in the table: said before Start, Start says it again, no file in either format; then the next file saves
      const [ctx, pg] = await open();
      for (const [name, xml, said] of [['empty.xml', '<r><i/><i/></r>', /empty\.xml has no values to put in a table: its elements hold no text and no attributes\. No file was made\./],
        ['outside.xml', '<r a="1"><i/><i/></r>', /The rows of \/r\/i hold 0 of the 1 values of outside\.xml, so no file was made\. Choose another element for the rows\./]]) {
        for (const csv of [false, true]) {
          await fresh(pg);
          await pg.setInputFiles('#file', [{ name, mimeType: 'application/xml', buffer: Buffer.from(xml) }]); await ready(pg);
          const before = await pg.$eval('#xe-no-values', (e) => e.textContent).catch(() => '');
          assert.ok(said.test(before), `${name}: said before Start: ${before}`);
          assert.equal(await pg.$$eval('#xe-values', (l) => l.length), 0, `${name}: no "Values in the table" line`);
          await setOut(pg, csv, ',');
          const [c, st] = await start(pg);
          assert.ok(/\berr\b/.test(c) && said.test(st.trim()), `${name} ${csv ? 'CSV' : '.xlsx'}: Start says why: ${st}`);
          assert.deepEqual(await links(pg), [], `${name} ${csv ? 'CSV' : '.xlsx'}: no file`);
        }
      }
      await pg.setInputFiles('#file', D('x01-catalog.xml')); await until(pg, () => !!document.getElementById('xe-row-said'), 'the next file');
      const [c3] = await start(pg); assert.ok(/\bok\b/.test(c3), 'the next file saved');
      await ctx.close(); out.push('no value in the table (empty elements; rows that hold 0 of the values): said before Start and on Start, no .xlsx and no CSV, the next file saved');
    }
    { // markup in a file name and in values stays text; other types are skipped in words; SMS backup pointed to its page;
      // axe light and dark
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.xml', mimeType: 'application/xml', buffer: Buffer.from('<r><a x="&lt;img src=x onerror=alert(1)&gt;">&lt;b&gt;bold&lt;/b&gt;</a><a>2</a></r>') }]);
      await ready(pg);
      assert.ok((await optsText(pg)).includes('<img src=x onerror=alert(2)>.xml') && (await listText(pg)).includes('<img src=x onerror=alert(1)>') && (await listText(pg)).includes('<b>bold</b>'), 'the name and the values as text');
      assert.equal(await pg.$$eval('#options img, #output img, #options b', (l) => l.length), 0, 'no element from the name or a value');
      const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
      assert.equal((await links(pg))[0][0], '_img src=x onerror=alert(2)_.xlsx', 'the saved name without < >');
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
      assert.ok(/Skipped, not an XML file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'sms-20240101.xml', mimeType: 'application/xml', buffer: Buffer.from('<smses count="2"><sms address="1" body="a"/><sms address="2" body="b"/></smses>') }]); await ready(pg);
      assert.ok(/^This looks like an SMS Backup & Restore file \(root element smses\)\. SMS Backup XML to Excel makes one row per text or call/.test(await pg.$eval('#xe-sms', (e) => e.textContent)) && (await pg.$eval('#xe-sms a', (a) => a.getAttribute('href'))) === '../sms-backup-xml-to-excel/', 'an SMS backup pointed to its page');
      await choose(pg, [D('x01-catalog.xml')]); await start(pg);
      const axeSrc = fs.readFileSync(axeJs, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${ID} with the notes, the table and a result: ${v.join(' | ')}`);
      }
      await pg.click('#xe-paste-box summary');
      await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${ID} with the paste box open: ${v.join(' | ')}`);
      await ctx.close(); out.push('markup in the name and values as text, a safe saved name; other types skipped; an SMS backup pointed to its page; axe 0 light/dark and with the paste box open');
    }
    { // keyboard only: the paste box, the picker, the choices, Start, then the download
      const [ctx, pg] = await open();
      const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
      const next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      await pg.keyboard.press('Enter');
      await (await next()).setFiles([D('x12-groups.xml')]);
      await ready(pg);
      const seen = []; tabs = 0;
      while (tabs++ < 60 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.tagName)); }
      assert.ok(tabs < 60 && ['xe-row', 'xe-repeat', 'xe-anc', 'xe-out'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      // the paste box opens from the keyboard
      await fresh(pg);
      tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#xe-paste-box summary')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: paste box not reached');
      await pg.keyboard.press('Enter');
      assert.ok(await pg.$eval('#xe-paste-box', (d) => d.open), 'keyboard: the paste box opens');
      await ctx.close(); out.push('keyboard only: choose, row, repeats, ancestors, Save as, Start, download; the paste box opens');
    }
    { // 360 and 320 px: no sideways page scroll with the table and after the run; the table says it scrolls sideways
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        await choose(pg, [D('x01-catalog.xml')]);
        const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(await m(), 0, `${w} px with the table`);
        assert.ok(await pg.$eval('#xe-wide', (e) => !e.hidden), `${w} px: the wide table says it scrolls sideways`);
        const small = await pg.$$eval('#options select, #options input, #options summary, #options button, #run', (l) => l.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 48 && !(e.type === 'checkbox' && e.closest('label') && e.closest('label').getBoundingClientRect().height >= 48)).map((e) => e.id || e.tagName));
        assert.deepEqual(small, [], `${w} px: targets under 48 px`);
        const cut = await pg.$$eval('#options select', (l) => { const out = []; for (const s of l) if (s.getBoundingClientRect().right > document.documentElement.clientWidth) out.push(s.id + ' off the screen'); return out; });
        assert.deepEqual(cut, [], `${w} px: choices off the screen`);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
        assert.equal(await m(), 0, `${w} px after the run`);
        await ctx.close();
      }
      out.push('360 and 320 px: no sideways scroll with the table and the result; the sideways line shown; controls 48 px or more');
    }
    { // page text: what it does and its limits; no claims the tests do not back
      const html = await (await fetch(URL_)).text();
      const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
      assert.ok(own.length > 3000, 'page text found');
      for (const must of ['Values in the table: 9 of the 9 in the file.', 'Among the paths whose element appears two or more times under one parent, it picks the one holding the most values', 'nearer the root', 'the root element is the one row', 'the Excel row limit of 1,048,576', 'will return the "world" portion but ignore "Hello"', 'We did not open', '3,043 checks', '26 of 26', '1,200', 'Entity Declared', '1,000,000 rows', '256 MiB'])
        assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|nothing|best|guarantee[ds]?|safe|all|every|any|lossless|perfect)\b/i;
      // a sentence listed with its basis in tests/strong-claims.json (a quotation of a primary source) is the one place such a word may stand
      const backed = JSON.parse(fs.readFileSync(path.join(__dirname, 'strong-claims.json'), 'utf8'))[ID].map((c) => c.s);
      for (const s of backed) assert.ok(own.includes(s), `${ID} page: the backed sentence is on the page as listed: ${s.slice(0, 60)}`);
      const rest = backed.reduce((t, s) => t.split(s).join(' '), own);
      assert.ok(!banned.test(rest), `${ID} page: claim not backed by the tests: ` + (rest.match(banned) || [])[0]);
      out.push('page: required facts present, no banned words');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { xmlChecks, xmlNodeChecks, samples };

if (require.main === module) { // alone: node tests/xml-to-excel-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await xmlChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('XML-TO-EXCEL E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('XML-TO-EXCEL E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
