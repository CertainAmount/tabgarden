// JSON to Excel: the engine's Node test (tests/json-to-excel.mjs) and the browser checks of the page, on the test files of
// research/json-to-excel/make_samples.py (made into a temporary folder). Each saved file is judged by
// research/json-to-excel/check.py, a separate implementation in Python on its json module, not by the site's code.
// Called from e2e.cjs (sections json-to-excel and json-to-excel-node), or alone on a built site:
// node tests/json-to-excel-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/json-to-excel');
const ID = 'json-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
// the broken files of make_samples.py: refused when chosen, with the line and column Python's json module gives
// (tests/json-to-excel.mjs E checks every one of them; here a few, as the page says them)
const REFUSE = {
  'n01-trailing-comma.json': /^n01-trailing-comma\.json is not valid JSON: line 1, column \d+: /,
  'n05-comment.json': /^n05-comment\.json is not valid JSON: line 1, column 1: a value should start here/,
};
const CSV_OF = ['d01-rows.json', 'd02-orders.json']; // saved as CSV too (one CSV; a ZIP of CSV files)

const { samples } = require('./json-to-excel-samples.cjs');

function jsonNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'json-to-excel.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 1500000, env: { ...process.env, PUBLIC_JSON: process.env.PUBLIC_JSON || '0' } });
  assert.equal(r.status, 0, 'tests/json-to-excel.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').length + ' groups, ' + r.stdout.trim().split('\n').pop().slice(0, 120));
}

async function jsonChecks({ browser, base, results, external, errors, axeJs }) {
  const out = [];
  const DEV = samples();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-json-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const D = (f) => path.join(DEV, f);
  const judge = (src, saved, o = {}) => {
    const args = [path.join(RES, 'check.py'), src, saved, '--mode', o.mode || 'sheets', ...(o.name ? ['--name', o.name] : [])];
    const p = spawnSync('python3', ['-I', ...args], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
    return JSON.parse(p.stdout || '{"ok":false,"problems":["check.py: ' + String(p.stderr).slice(-300).replace(/["\n\\]/g, ' ') + '"]}');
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#je-error') || !!document.querySelector('#je-values') || !!document.querySelector('#je-plan-err'), 'the table');
  const fresh = async (pg) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); };
  const choose = async (pg, files) => { await fresh(pg); await pg.setInputFiles('#file', files); await ready(pg); };
  const viewText = (pg) => pg.$eval('#je-view', (e) => e.textContent);
  const settle = (pg, before) => until(pg, (b) => { const t = document.getElementById('je-view'); return !!document.getElementById('je-values') && !!t && t.textContent !== b; }, 'the new table', 60000, before);
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  // (NaN: a number not filled in; the sentence of jeWhyValue names the word NaN after "single quotes, ")
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|(?<!single quotes, )NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const save = async (pg, href, name) => { const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const table = (pg) => pg.$$eval('#je-table tr', (l) => l.map((r) => [...r.cells].map((c) => c.textContent)));
  const setOut = (pg, csv) => pg.check(csv ? '#je-out-csv' : '#je-out-xlsx');
  const setMode = async (pg, mode) => { const before = await viewText(pg); await pg.check(`#je-mode-${mode}`); await settle(pg, before); };

  try {
    { // the first screen: the paste box and the file chooser, before anything is chosen
      const [ctx, pg] = await open({ viewport: { width: 1280, height: 800 } });
      const r = await pg.evaluate(() => { const p = document.getElementById('je-paste').getBoundingClientRect(), f = document.getElementById('file').closest('label, .drop, div').getBoundingClientRect(); return [p.top, p.bottom, f.top, innerHeight]; });
      assert.ok(r[1] < r[3] && r[2] < r[3], 'the paste box and the file chooser on the first screen: ' + r.join(','));
      await ctx.close(); out.push('the paste box and the file chooser on the first screen (1280 x 800)');
    }
    { // 2026-12-17: a file with lists of objects, 1440 x 900: the count of values and the table on the first screen, the
      // choices (the way, the lists, Save as) under the table; a change of the way redraws the table above them
      const [ctx, pg] = await open({ viewport: { width: 1440, height: 900 } });
      await pg.setInputFiles('#file', D('d02-orders.json')); await ready(pg);
      const at = () => pg.evaluate(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top; return { values: y('#je-values'), head: y('#je-table thead'), mode: y('#je-mode-box'), lists: y('#je-lists'), out: y('#je-out-box'), inner: innerHeight, scrolled: scrollY }; });
      let p = await at();
      assert.ok(p.scrolled === 0 && p.values < p.head && p.head + 30 < p.inner, 'the count of values and the table header on the first screen: ' + JSON.stringify(p));
      assert.ok(p.head < p.mode && p.mode < p.lists && p.lists < p.out, 'the choices under the table: ' + JSON.stringify(p));
      await pg.$eval('#je-mode-box', (e) => e.scrollIntoView({ block: 'end' }));
      await setMode(pg, 'one');
      p = await at();
      assert.equal((await table(pg)).length, 4, 'the way changed: one sheet, 3 rows and the header');
      assert.ok(p.head >= 0 && p.head < p.mode && p.mode < p.inner, 'after the change, the table header and the way in view together: ' + JSON.stringify(p));
      await ctx.close(); out.push('1440 x 900: the count of values and the table on the first screen, the choices under it, a change of the way seen in the table above it');
    }
    { // each made-up file alone: the saved .xlsx (and CSV for some) judged by check.py; refusals in words; 0 requests
      const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      let saved = 0, refused = 0, cells = 0;
      const files = fs.readdirSync(DEV).filter((f) => /^[dn]\d\d.*\.(json|jsonl)$/.test(f)).sort();
      for (const f of files) {
        await fresh(pg); reqs.length = 0;
        await pg.setInputFiles('#file', D(f)); await ready(pg);
        const err = await pg.$('#je-error');
        if (f.startsWith('n') || err) {
          const said = err ? await pg.$eval('#je-error', (e) => e.textContent) : '';
          assert.ok(f.startsWith('n') || f === 'd08-empty-array.json', `${f}: refused: ${said}`);
          if (REFUSE[f]) assert.ok(REFUSE[f].test(said), `${f}: ${said}`);
          filled(said, f);
          const [cls] = await start(pg);
          assert.ok(/\berr\b/.test(cls), f + ': Start refuses too');
          assert.equal((await links(pg)).length, 0, f + ': nothing saved'); refused++; continue;
        }
        filled(await optsText(pg), f + ' options');
        assert.ok(/^Values in the file: [\d,]+\. In the workbook: [\d,]+ in cells, (1 null|[\d,]+ nulls) left empty(, [\d,]+ inside (1 list|[\d,]+ lists) kept in a cell as JSON text)?\.$/.test(await pg.$eval('#je-values', (e) => e.textContent)), f + ': the values\' account');
        for (const csv of CSV_OF.includes(f) ? [false, true] : [false]) {
          await setOut(pg, csv);
          const [cls, st] = await start(pg);
          assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
          const l = await links(pg), stem = f.replace(/\.(json|jsonl)$/, '');
          const name = l[l.length - 1][0];
          assert.ok([`${stem}.xlsx`, `${stem}.csv`, `${stem}.zip`].includes(name), f + ': the saved name ' + name);
          if (!csv) assert.ok(/^The \.xlsx was read back before saving: .*, the same as written\.$/.test(await pg.$eval('#je-back', (e) => e.textContent)), f + ': read back the same');
          const j = judge(D(f), await save(pg, l[l.length - 1][1], name));
          assert.deepEqual(j.problems, [], `${f}: check.py`);
          cells += +(/: ([\d,]+) cells? with a value/.exec(await pg.$eval('#je-done', (e) => e.textContent)) || [, '0'])[1].replace(/,/g, '');
          saved++;
        }
        assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      }
      await ctx.close();
      out.push(`${saved} files saved, each judged by check.py (${cells.toLocaleString('en-US')} cells, 0 wrong); ${refused} refused in words; 0 requests`);
    }
    { // pasted JSON: read a moment after typing stops, as data.json; the example of the page text; the three ways
      const [ctx, pg] = await open();
      await pg.fill('#je-paste', fs.readFileSync(D('d02-orders.json'), 'utf8'));
      await ready(pg);
      assert.equal(await pg.$eval('#je-summary', (e) => e.textContent), 'data.json: an array of 15 values, read as UTF-8.', 'the summary');
      assert.equal(await pg.$eval('#je-values', (e) => e.textContent), 'Values in the file: 15. In the workbook: 13 in cells, 0 nulls left empty, 2 inside 1 list kept in a cell as JSON text.', 'the account of the page text');
      assert.deepEqual(await table(pg), [['id', 'customer.name', 'customer.city', 'items (rows)', 'tags'], ['A-17', 'Ana', 'Lyon', '2', '["gift","rush"]'], ['A-18', 'Bo', '', '1', '']], 'the first sheet');
      assert.deepEqual(await pg.$$eval('.je-tab', (l) => l.map((b) => b.textContent)), ['data (2)', 'items (3)', 'items.options (1)'], 'a tab for each sheet');
      // the rows are seen, not only in the page: the scrolling box is as tall as its table (2026-12-17: in the column of
      // #je-view it shrank to the caption), and the table comes before the notes kept for reference and the key choices
      const seen = await pg.$eval('#je-table', (t) => { const box = t.parentElement, after = (s) => { const e = document.querySelector(s); return !e || !!(t.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING); }; return [box.clientHeight, t.offsetHeight, after('#je-notes-more, li.je-info'), after('select.je-key')]; });
      assert.ok(seen[0] >= Math.min(seen[1], 400) - 1, `the table box shows its rows: ${seen[0]} px of ${seen[1]} px`);
      assert.ok(seen[2] && seen[3], 'the table comes before the notes for reference and the key choices');
      await pg.click('.je-tab[data-sheet]:nth-of-type(2)');
      assert.deepEqual((await table(pg))[0], ['Parent row', 'Parent id', 'Item', 'sku', 'qty', 'options (rows)'], 'the items sheet with Parent row and Parent id');
      let [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
      assert.deepEqual((await links(pg)).map((a) => a[0]), ['data.xlsx'], 'saved as data.xlsx');
      let l = await links(pg);
      assert.deepEqual(judge(D('d02-orders.json'), await save(pg, l[0][1], 'data.xlsx'), { name: 'data.json' }).problems, [], 'check.py: pasted, a sheet for each list');
      for (const mode of ['one', 'cell']) {
        await setMode(pg, mode);
        [cls] = await start(pg); assert.ok(/\bok\b/.test(cls), mode);
        l = await links(pg);
        assert.deepEqual(judge(D('d02-orders.json'), await save(pg, l[l.length - 1][1], `data-${mode}.xlsx`), { mode, name: 'data.json' }).problems, [], `check.py: pasted, ${mode}`);
      }
      await setMode(pg, 'one');
      assert.equal((await table(pg)).length, 4, 'one sheet: 3 rows and the header');
      await ctx.close(); out.push('pasted JSON read as data.json after typing stops; the account, sheets and tabs of the page text; the three ways saved and judged by check.py');
    }
    { // 2026-12-17: text changed in the box and Start pressed at once (within the 600 ms): the new text is saved, not the
      // one before; a new file or text takes away the links of the result before; Stop while saving, then Start: saved
      const [ctx, pg] = await open();
      await pg.fill('#je-paste', fs.readFileSync(D('d01-rows.json'), 'utf8')); await ready(pg);
      await pg.fill('#je-paste', fs.readFileSync(D('d02-orders.json'), 'utf8'));
      let [cls] = await start(pg); assert.ok(/\bok\b/.test(cls), 'Start at once after the change');
      let l = await links(pg);
      assert.deepEqual(judge(D('d02-orders.json'), await save(pg, l[0][1], 'at-once.xlsx'), { name: 'data.json' }).problems, [], 'the text in the box when Start was pressed was saved');
      await pg.setInputFiles('#file', D('d01-rows.json')); await ready(pg);
      assert.equal((await links(pg)).length, 0, 'the link of the result before went with the new file');
      // a file whose saving takes long enough to press Stop in it (made here: 150,000 records)
      const slow = path.join(tmp, 'slow.json');
      fs.writeFileSync(slow, '[' + Array.from({ length: 150000 }, (_, i) => `{"id":${i},"name":"n${i}","v":${i % 97}.5}`).join(',') + ']');
      await choose(pg, [slow]);
      const stop = await WAIT.pressWhen(pg, '#je-stop', WAIT.phaseText, ['#je-progress', 'Writing the file|Reading the \\.xlsx back'], { what: 'Stop while the file is saved', ms: 60000 });
      await pg.click('#run');
      assert.ok(!((await stop.done()) instanceof Error), 'Stop pressed while saving');
      await pg.waitForSelector('#status.err', { timeout: 60000 });
      assert.ok(/Saving stopped; no file was saved\./.test(await pg.$eval('#status', (e) => e.textContent)), 'stopped while saving');
      [cls] = await start(pg);
      assert.ok(/\bok\b/.test(cls), 'Start after Stop saves: ' + await pg.$eval('#status', (e) => e.textContent));
      assert.deepEqual((await links(pg)).map((x) => x[0]), ['slow.xlsx'], 'saved after Stop');
      await ctx.close(); out.push('text changed and Start at once: the new text saved (check.py); a new file takes away the links before; Stop while saving, then Start: saved');
    }
    { // an .xlsx that does not read back as written: not offered. The page's writer is made to write one cell's value
      // differently (a stand-in of src/json-table.js served to the worker; no file of ours makes the two differ)
      const ctx = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx);
      await ctx.route(/\/json-table[^/]*\.js$/, async (r) => { const res = await r.fetch(); const body = (await res.text()).replace("const val = c.t === 'b' ? (c.v ? '1' : '0') : String(c.v);", "const val = c.t === 'b' ? (c.v ? '1' : '0') : String(c.v) + 'x';"); r.fulfill({ response: res, body }); });
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', D('d01-rows.json')); await ready(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\berr\b/.test(cls) && /read back before saving, does not match what was written, so it is not offered\. Choose CSV under Save as\./.test(st), 'Start says why: ' + st);
      assert.deepEqual(await links(pg), [], 'no download for an .xlsx that does not read back as written');
      await setOut(pg, true);
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2), 'the CSV is still offered: ' + s2);
      await ctx.close();
      out.push('an .xlsx that does not read back as written: said, not offered; CSV offered');
    }
    { // over a limit: said with the limit, then the next file; past Excel's columns: said before Start, CSV saved
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: 'deep.json', mimeType: 'application/json', buffer: Buffer.from('['.repeat(1001) + ']'.repeat(1001)) }]); await ready(pg);
      assert.ok((await optsText(pg)).includes('nested more than 1,000 deep'), 'the depth limit said');
      await pg.setInputFiles('#file', D('d01-rows.json')); await until(pg, () => !!document.getElementById('je-values'), 'the next file');
      const [c0] = await start(pg); assert.ok(/\bok\b/.test(c0), 'the next file saved');
      const wide = '[{"a":[' + Array.from({ length: 3 }, (_, r) => '{' + Array.from({ length: 6000 }, (_, i) => `"c${r}_${i}":1`).join(',') + '}').join(',') + ']}]';
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'wide.json', mimeType: 'application/json', buffer: Buffer.from(wide) }]); await ready(pg);
      // one sheet: 18,000 columns, past the 16,384 of an Excel sheet: refused when laid out, for .xlsx and CSV alike
      await pg.check('#je-mode-one'); await until(pg, () => !!document.getElementById('je-plan-err'), 'the column limit');
      assert.ok((await viewText(pg)).includes('columns, the most an Excel sheet has'), 'the column limit said before Start');
      for (const csv of [false, true]) {
        await setOut(pg, csv);
        const [c1, s1] = await start(pg);
        assert.ok(/\berr\b/.test(c1) && /16,384/.test(s1) && !/Choose CSV/.test(s1), 'Start: ' + s1);
        assert.deepEqual(await links(pg), [], 'nothing saved');
      }
      await setMode(pg, 'cell');
      const [c2, s2] = await start(pg); assert.ok(/\bok\b/.test(c2), s2);
      await ctx.close(); out.push('over the depth limit: said with 1,000, the next file saved; 18,000 columns in one sheet: said before Start, refused as .xlsx and as CSV, saved with lists in a cell');
    }
    { // markup in a file name and in values stays text; other types are skipped in words; axe light and dark
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.json', mimeType: 'application/json', buffer: Buffer.from('[{"<img src=x onerror=alert(1)>":"<b>bold</b>"},{"<img src=x onerror=alert(1)>":"2"}]') }]);
      await ready(pg);
      assert.ok((await optsText(pg)).includes('<img src=x onerror=alert(2)>.json') && (await viewText(pg)).includes('<img src=x onerror=alert(1)>') && (await viewText(pg)).includes('<b>bold</b>'), 'the name, keys and values as text');
      assert.equal(await pg.$$eval('#options img, #output img, #options b', (l) => l.length), 0, 'no element from the name or a value');
      const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
      assert.ok(!/[<>]/.test((await links(pg))[0][0]), 'the saved name without < >');
      await fresh(pg);
      await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
      assert.ok(/Skipped, not a JSON file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
      await choose(pg, [D('d02-orders.json')]);
      // a file chosen with the box empty: the box is two lines, the table nearer the top (2026-12-17)
      assert.ok(await pg.$eval('#je-paste', (e) => e.getBoundingClientRect().height) <= 60, 'the empty paste box shrinks once a file is chosen');
      await start(pg);
      const axeSrc = fs.readFileSync(axeJs, 'utf8');
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${ID} with the notes, the table and a result: ${v.join(' | ')}`);
      }
      await ctx.close(); out.push('markup in the name, keys and values as text, a safe saved name; other types skipped; axe 0 light/dark');
    }
    { // keyboard only: the paste box, the picker, the choices, Start, then the download
      const [ctx, pg] = await open();
      const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
      const next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
      let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 40, 'keyboard: picker not reached');
      await pg.keyboard.press('Enter');
      await (await next()).setFiles([D('d02-orders.json')]);
      await ready(pg);
      const seen = []; tabs = 0;
      while (tabs++ < 80 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.tagName)); }
      assert.ok(tabs < 80 && seen.some((x) => /je-mode/.test(x)) && seen.some((x) => /je-out/.test(x)) && seen.some((x) => /je-key/.test(x)), 'keyboard: ' + seen.join(','));
      await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
      tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
      assert.ok(tabs < 10, 'keyboard: download not reached');
      await ctx.close(); out.push('keyboard only: choose, the way, the column copied, Save as, Start, download');
    }
    { // 360 and 320 px: no sideways page scroll with the table and after the run; the table says it scrolls sideways
      for (const [w, h] of [[360, 740], [320, 640]]) {
        const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        await choose(pg, [D('d02-orders.json')]);
        const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(await m(), 0, `${w} px with the table`);
        assert.ok(await pg.$eval('#je-wide', (e) => !e.hidden), `${w} px: the wide table says it scrolls sideways`);
        const small = await pg.$$eval('#options select, #options button, #run', (l) => l.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 48).map((e) => e.id || e.className || e.tagName));
        assert.deepEqual(small, [], `${w} px: targets under 48 px`);
        const cut = await pg.$$eval('#options select, #options textarea', (l) => { const out = []; for (const s of l) if (s.getBoundingClientRect().right > document.documentElement.clientWidth) out.push((s.id || s.className) + ' off the screen'); return out; });
        assert.deepEqual(cut, [], `${w} px: choices off the screen`);
        await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
        assert.equal(await m(), 0, `${w} px after the run`);
        await ctx.close();
      }
      out.push('360 and 320 px: no sideways scroll with the table and the result; the sideways line shown; controls 48 px or more');
    }
    { // page text: what it does and its limits; no claims the tests do not back
      const html = await (await fetch(URL_)).text();
      const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
      assert.ok(own.length > 3000, 'page text found');
      for (const must of ['Values in the file: 15. In the workbook: 13 in cells, 0 nulls left empty, 2 inside 1 list kept in a cell as JSON text.', 'Parent row', 'items.options', '9007199254740993', '1,048,576', '16,384', '32,767', 'From JSON', '90 MiB'])
        assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
      const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|nothing|best|guarantee[ds]?|safe|all|every|any|lossless|perfect)\b/i;
      const claims = JSON.parse(fs.readFileSync(path.join(__dirname, 'strong-claims.json'), 'utf8'));
      const backed = (claims[ID] || []).map((c) => c.s);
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
module.exports = { jsonChecks, jsonNodeChecks, samples };

if (require.main === module) { // alone: node tests/json-to-excel-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await jsonChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('JSON-TO-EXCEL E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('JSON-TO-EXCEL E2E FAIL:', e.message, '\n' + String(e.stack).split('\n').filter((l) => /json-to-excel-e2e/.test(l)).slice(0, 3).join('\n'));
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
