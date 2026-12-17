// Browser checks for Trello JSON to Excel, on the made-up boards of research/trello-json-to-excel/make_samples.py (made
// into a temporary folder). Each saved copy is judged by research/trello-json-to-excel/check.py (zipfile, ElementTree,
// csv; nothing shared with the page). Called from e2e.cjs (sections trello-json-to-excel and trello-json-to-excel-node),
// or alone on a built site: node tests/trello-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/trello-json-to-excel');
const ID = 'trello-json-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./trello-samples.cjs');

function trelloNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'trello.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/trello.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function trelloChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tr-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), H = (f) => path.join(DEV, 'heavy', f);
  const check = (srcs, copy, keep = true) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--archived', keep ? 'keep' : 'leave', DEV, ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval'; rounds of 50 ms, not a clock)
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs (was 2400 rounds of 50 ms)
  const listText = (pg) => pg.$eval('#tr-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#tr-list .cx-table'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#tr-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody td')].map((e) => e.textContent) }; });
  const names = Object.keys(EXP).sort(), boards = names.filter((f) => !EXP[f].refuse);

  { // every made-up file at once, defaults (.xlsx, archived kept): preview = the copy's first rows; 0 requests while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', names.map(D)); await ready(pg);
    const pv = await preview(pg);
    const t = await listText(pg);
    for (const f of names.filter((x) => EXP[x].refuse)) assert.ok(t.includes(`Not read: ${f}`), f + ': said as not read: ' + t.slice(0, 600));
    assert.ok(t.includes('r03-other-kanban.json is JSON, but not a Trello board export'), 'another app\'s board: said');
    assert.ok(t.includes(`${names.length} files: ${boards.length} boards read`), 'counts line: ' + t.slice(0, 900));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['trello-boards.xlsx'], 'one copy, its name');
    const c = check(names, await saved(pg, 'all.xlsx'));
    assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0, JSON.stringify(c).slice(0, 2000));
    assert.deepEqual(c.sheets, ['Cards', 'Checklist items', 'Comments', 'Summary'], 'sheets');
    assert.deepEqual(pv.head, c.header.slice(0, pv.head.length), 'preview headings = the copy\'s');
    assert.equal(pv.rows, c.rows_expected, 'a preview row for every card');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    for (const must of ['Dates are in UTC', 'keeps the 1,000 most recent actions of a board']) assert.ok(said.includes(must), 'after saving: ' + must + ' in ' + said.slice(0, 800));
    await ctx.close();
    out.push(`${names.length} made-up files at once (${names.length - boards.length} not read, each said): one .xlsx of ${c.rows_copy} cards, ${c.items} checklist items and ${c.comments} comments, the same as check.py, 0 links, 0 formulas; preview headings = copy; no request but the page's own files`);
  }
  { // other choices: CSV with and without BOM, archived left out; one file's name
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['b02-ops-board.json'], { out: 'csv' }, 'b02-ops-board-cards.csv'],
      [['b01-product-launch.json', 'b02-ops-board.json'], { out: 'csv', bom: false, archived: false }, 'trello-boards-cards.csv'],
      [['b01-product-launch.json', 'b03-odd-board.json'], { archived: false }, 'trello-boards.xlsx'],
    ];
    for (const [fs_, o, name] of cases) {
      await choose(pg, fs_.map(D));
      if (o.out) await pg.selectOption('#tr-out', o.out);
      if (o.bom === false) await pg.uncheck('#tr-bom');
      if (o.archived === false) await pg.uncheck('#tr-archived');
      await pg.waitForTimeout(100);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_, await saved(pg, `k${k++}${path.extname(name)}`), o.archived !== false);
      assert.ok(c.same, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.equal(pv.rows, Math.min(50, c.rows_expected), `${fs_} ${JSON.stringify(o)}: preview follows the choices`);
      if (name.endsWith('.csv')) assert.equal(c.bom, o.bom !== false, 'BOM as chosen');
      if (o.archived === false) assert.equal((st + ' ' + await pg.$eval('#output', (e) => e.textContent)).split('Archived cards and cards of archived lists left out, as chosen').length - 1, 1, 'archived left out: said once: ' + st); // in the status line or the list under the results, once (src/common.js run)
    }
    await ctx.close(); out.push(`${k} copies with other choices (CSV with and without BOM, archived cards left out): the same as check.py, preview follows the choices`);
  }
  { // what is said; values as text; hostile name; other types; a refused file, then a good one; axe
    const [ctx, pg] = await open();
    await choose(pg, D('b03-odd-board.json'));
    const first = await pg.$eval('#tr-first', (e) => e.textContent);
    for (const must of ['Cards whose list is not in the file, put last with the list id in the List column: 1.', 'Label ids not in the file, kept as ids in the Labels column: 1.', 'Member ids not in the file, kept as ids: 1.', 'Checklist ids not in the file, left out of the checklist count: 1.', 'Custom field values whose field is not in the file, each in a column named by the field id: 1.', 'Drop-down values whose option is not in the file, kept as ids: 1.', 'Dates not written as dates, left out of the UTC columns and kept as written in the ISO columns: 2.', 'Values that are not text where text belongs (a card name, a description), left empty: 2.', 'Ids given twice', 'Comments on cards that are not in the file, left out: 1.'])
      assert.ok(first.includes(must), 'b03 first notes: missing ' + must + ' in ' + first);
    const all = await listText(pg);
    for (const must of ['Comments without text, kept with an empty Comment cell: 1.', 'Custom fields named like a column of the table, headed with (custom field) after the name: 1.'])
      assert.ok(all.includes(must), 'b03 notes: missing ' + must + ' in ' + all);
    await choose(pg, [D('b04-old-export.json'), D('b01-product-launch.json'), D('b05-empty-board.json')]);
    const t2 = await listText(pg);
    for (const must of ['b04-old-export.json has no section of labels, members, checklists, custom fields, actions (comments)', 'Comments the cards count that the file does not hold (older than the actions in the export): 4.', 'No cards in b05-empty-board.json', 'Cards: cells longer than the 32,767 characters an Excel cell holds, cut there in the copy: 1 (row 9).'])
      assert.ok(t2.includes(must), 'notes: missing ' + must + ' in ' + t2.slice(0, 2000));
    const pv = await preview(pg);
    assert.ok(pv.cells.includes('<script>alert(1)</script> & "q"') && pv.cells.includes('=SUM(A1:A3)') && pv.cells.includes('00123') && pv.cells.includes('한글 카드 이름 🚀'), 'markup, formulas, zeros and other scripts as text');
    assert.equal(await pg.$$eval('#options script, #options b, #options img', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#tr-out', 'csv'); await pg.waitForTimeout(50);
    const [, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/[0-9]+ cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said.slice(0, 600));
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.json', mimeType: 'application/json', buffer: fs.readFileSync(D('b02-ops-board.json')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a \.json file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, D('r04-cut.json'));
    assert.ok(/r04-cut\.json could not be read as JSON/.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'a cut file alone: said');
    await pg.setInputFiles('#file', D('b02-ops-board.json')); await ready(pg); // (the picker adds it to the cut one)
    assert.ok(await pg.$('#tr-list .cx-table') && (await listText(pg)).includes('Not read: r04-cut.json could not be read as JSON'), 'after a refused file the next one opens in the same tab');
    await choose(pg, [D('r02-array.json'), D('b02-ops-board.json'), H('h-cards-250001.json'), D('r01-empty.json')]);
    const t3 = await listText(pg);
    assert.ok(t3.includes('h-cards-250001.json has more than 250,000 cards') && t3.includes('r01-empty.json is empty (0 bytes).') && t3.includes('r02-array.json is JSON, but not a Trello board export'), 'refused files with a good one: ' + t3.slice(0, 900));
    assert.equal((await preview(pg)).rows, 3, 'the good board read');
    await choose(pg, D('b01-product-launch.json')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('notes: ids not in the file (list, labels, members, checklists, fields, options), odd dates and values, ids twice, comments on other cards first; missing sections, comments the cards count but the file lacks, an empty board, a long cell; markup, formulas, zeros and Korean text as text; formula count after CSV; hostile name; other types skipped; a cut file then a good one in the same tab; an array, an empty file and a board over 250,000 cards with a good one; axe 0 light/dark');
  }
  { // 20,000 cards: saving stopped part way
    const [ctx, pg] = await open();
    await choose(pg, H('h-cards-20000.json'));
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, '20,000 cards: 50 rows shown'); assert.ok(pv.caption.includes('Cards 1 to 50 of 20,000'), pv.caption);
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    // Stop pressed inside the page once the saving counts a row (tests/wait.cjs: a wait from here, then a press, could
    // come after the end of the saving)
    const stopSave = await WAIT.pressWhen(pg, '#tr-save-stop', WAIT.phaseText, ['#tr-save-progress', 'row [1-9][\\d,]* of [\\d,]+'], { what: 'Stop while saving' });
    await pg.click('#run');
    const saveLine = await stopSave.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const st2 = await pg.$eval('#status', (e) => e.textContent);
    assert.ok(/Saving stopped; nothing was saved\./.test(st2) && !(await pg.$('#output a.dl')), 'Stop while saving: ' + st2);
    assert.ok(/^Saving: row [\d,]+ of [\d,]+$/.test(saveLine), 'saving line: ' + saveLine);
    await ctx.close();
    out.push('20,000 cards: 50 rows previewed; saving (the tab slowed 20 times) counted the rows and Stop ended it without a file');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let k = 0; !queue.length && k < 200; k++) await pg.waitForTimeout(50);
    await queue.shift().setFiles([D('b01-product-launch.json'), D('b02-ops-board.json')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['tr-out', 'tr-archived', 'tr-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the three choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('b01-product-launch.json'), D('b02-ops-board.json')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      assert.ok(await pg.$eval('#tr-scroll', (e) => !e.hidden && /scroll it sideways to see all 27 columns shown/.test(e.textContent)), `${w} px: the sideways-scroll line is shown`);
      assert.equal(await pg.$eval('#tr-scroll', (e) => !e.hidden), await pg.$eval('#tr-list .cx-table', (e) => e.scrollWidth > e.clientWidth + 1), `${w} px: the line is shown exactly when the table is wider than its box`);
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join('; ')}`);
      for (const box of ['#tr-bom', '#tr-archived']) { const r = await pg.$eval(box, (e) => { const b = e.getBoundingClientRect(); return [b.width, b.height]; }); assert.ok(r[0] >= 24 && r[1] >= 24, `${w} px: ${box} is ${r.join(' x ')} px (at least 24)`); }
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider; selects shown whole');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads the JSON file a Trello board exports (board menu, Print, Export, and Share), not the CSV export or the board itself. Comments come from the actions in the file.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'not affiliated with Trello', 'Not tested', 'not with a file exported by Trello', '1,000 most recent actions', 'UTC', '250,000', 'Stop', 'Checklist items', 'Comments', 'custom field'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (not tested on a real export, the 1,000 actions, UTC, limits), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { trelloChecks, trelloNodeChecks, samples };

if (require.main === module) { // alone: node tests/trello-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await trelloChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('TRELLO E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('TRELLO E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
