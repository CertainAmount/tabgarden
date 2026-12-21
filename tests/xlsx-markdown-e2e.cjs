// Browser checks for Excel to Markdown Table, on the made-up workbooks and clipboard texts of
// research/excel-to-markdown/make_samples.py (made into a temporary folder). The .md files the page saves (and what Copy
// puts on the clipboard) are read back here and judged by research/excel-to-markdown/check.py (Python, its own GFM table
// reader, nothing shared with the page) against the workbooks. Called from e2e.cjs (sections excel-to-markdown and
// excel-to-markdown-node), or alone on a built site: node tests/xlsx-markdown-e2e.cjs [dist folder].
// XM_SHOTS=<folder>: screenshots at 1440 and 360 px (the empty page, a file read, a choice changed, after Copy, a refusal,
// a large file being read).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ID = 'excel-to-markdown';
const RES = path.join(ROOT, 'research/excel-to-markdown');
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./xlsx-markdown-samples.cjs');

function markdownNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'xlsx-markdown.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/xlsx-markdown.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the sentence each refused sample must get (the start of it)
const REFUSED = {
  'r01-empty.xlsx': 'r01-empty.xlsx is empty (0 bytes).', 'r02-text.xlsx': 'r02-text.xlsx is text with commas (CSV), not a workbook.',
  'r03-page.xlsx': 'r03-page.xlsx is a web page, not a workbook.', 'r04-cut.xlsx': 'r04-cut.xlsx could not be read as a workbook: it is damaged or cut short.',
  'r05-protected.xlsx': 'r05-protected.xlsx is protected with a password.', 'r06-old.xls': 'r06-old.xls is an Excel 97-2003 workbook (.xls).',
  'r07-calc.xlsx': 'r07-calc.xlsx is an OpenDocument spreadsheet.', 'r08-binary.xlsb': 'r08-binary.xlsb is an Excel binary workbook (.xlsb).',
};
// the choices set on the page for some samples (select id -> value), each saved and judged like the defaults
const VARIANTS = [
  ['e03-merges.xlsx', { 'xm-merged': 'repeat' }], ['e04-hidden.xlsx', { 'xm-hidden': 'leave' }], ['e05-links.xlsx', { 'xm-links': 'off' }],
  ['e06-styles.xlsx', { 'xm-styles': 'off' }], ['e02-values.xlsx', { 'xm-values': 'stored' }], ['e01-characters.xlsx', { 'xm-form': 'compact' }],
  ['e01-characters.xlsx', { 'xm-header': 'letters' }], ['e07-sheets.xlsx', { 'xm-sheet': 'all' }],
];
const num = (n) => Number(n).toLocaleString('en-US');

async function markdownChecks({ browser, base, results, external, errors }) {
  const DEV = samples(!!process.env.XM_SHOTS), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const PASTE = JSON.parse(fs.readFileSync(path.join(DEV, 'paste.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xm-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobText = (pg, href) => pg.evaluate(async (h) => (await fetch(h)).text(), href);
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const written = (pg) => until(pg, () => !!document.querySelector('#xm-made, #xm-error') && !document.querySelector('#xm-writing, #xm-progress'), 'the Markdown written');
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await written(pg); };
  const pick = async (pg, sel, v) => { await pg.selectOption('#' + sel, v); await written(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|null|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  // the count the page said for marks it could not place (check.py compares it with the cells it finds so)
  const dropped = async (pg) => { const t = await pg.$$eval('#xm-lost li', (l) => l.map((x) => x.textContent)); const m = t.map((x) => /([\d,]+) bold, italic or strikethrough parts? could not be marked/.exec(x)).find(Boolean); return m ? Number(m[1].replace(/,/g, '')) : 0; };
  const toOptions = (set) => { const o = {}; for (const [k, v] of Object.entries(set)) { const key = k.slice(3); o[key] = key === 'sheet' && v !== 'all' ? Number(v) : v; } return o; };
  const shots = process.env.XM_SHOTS || null;
  const runs = [];
  const paste = async (pg, p) => { // a paste as a browser gives it: the paste event with text/plain and text/html, then the text in the box
    await pg.evaluate((x) => { const ta = document.getElementById('xm-paste'); ta.focus(); const dt = new DataTransfer(); dt.setData('text/plain', x.text); if (x.html) dt.setData('text/html', x.html);
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); ta.value = x.text; ta.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true })); }, p);
    await written(pg);
  };

  try {
    // each workbook (and each choice in VARIANTS) saved as .md on the page; the files judged by check.py
    const books = Object.keys(EXP).filter((f) => !f.startsWith('heavy/') && !EXP[f].refuse);
    for (const [f, set] of [...books.map((f) => [f, {}]), ...VARIANTS]) {
      const [ctx, pg] = await open(); const reqs = [];
      await choose(pg, D(f));
      pg.on('request', (r) => reqs.push(r.url()));
      for (const [k, v] of Object.entries(set)) await pick(pg, k, v);
      const ready = await text(pg, '#options');
      filled(ready, `${f} ${JSON.stringify(set)}: the file read`);
      assert.ok(ready.includes('GitHub Flavored Markdown (GFM)'), `${f}: GFM said`);
      { // (2026-12-21) the line above Copy counts the list under the Markdown: the same number as its items, a link to it
        const lost = await pg.evaluate(() => { const c = document.getElementById('xm-lost-count'), m = c && /changes ([\d,]+) things?, /.exec(c.textContent);
          return { said: m ? Number(m[1].replace(/,/g, '')) : null, items: document.querySelectorAll('#xm-lost li').length, none: !!document.getElementById('xm-lost-none'), href: c && c.querySelector('a') ? c.querySelector('a').getAttribute('href') : null }; });
        if (lost.items) assert.deepStrictEqual([lost.said, lost.href, lost.none], [lost.items, '#xm-lost', false], `${f} ${JSON.stringify(set)}: the count above Copy against the list under the Markdown`);
        else assert.deepStrictEqual([lost.said, lost.href], [null, null], `${f} ${JSON.stringify(set)}: no count line without a list`);
      }
      const sheetSel = await pg.$eval('#xm-sheet', (s) => s.value).catch(() => '0');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f} ${JSON.stringify(set)}: ` + st);
      const l = await links(pg);
      assert.equal(l.length, 1, `${f}: one .md`);
      assert.ok(/^[^/\\]+\.md$/.test(l[0][0]) && l[0][0].startsWith(f.replace(/\.[^.]+$/, '')), `${f}: the name: ` + l[0][0]);
      const md = await blobText(pg, l[0][1]);
      const name = `${runs.length}-${f}.md`;
      fs.writeFileSync(path.join(tmp, name), md);
      runs.push({ name: `${f} ${JSON.stringify(set)}`, sample: f, options: { ...toOptions(set), sheet: sheetSel === 'all' ? 'all' : Number(sheetSel) }, md: path.join(tmp, name), counts: { styleDropped: await dropped(pg) } });
      filled(await text(pg, '#output'), `${f}: after Start`);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], `${f}: requests while working: ` + reqs.join(' '));
      await ctx.close();
    }
    // pasted cells: text alone and with HTML, through the box
    for (const [k, p] of Object.entries(PASTE)) {
      const [ctx, pg] = await open();
      await paste(pg, p);
      assert.ok((await text(pg, '#xm-summary')).length > 0, `paste ${k}: read`);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `paste ${k}: ` + st);
      const l = await links(pg);
      assert.deepEqual(l.map((x) => x[0]), ['table.md'], `paste ${k}: the name`);
      const name = `${runs.length}-${k}.md`;
      fs.writeFileSync(path.join(tmp, name), await blobText(pg, l[0][1]));
      runs.push({ name: `paste ${k}`, sample: 'paste:' + k, options: {}, md: path.join(tmp, name), counts: {} });
      await ctx.close();
    }
    fs.writeFileSync(path.join(tmp, 'runs.json'), JSON.stringify(runs));
    const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, path.join(tmp, 'runs.json')], { encoding: 'utf8', timeout: 600000 });
    assert.equal(j.status, 0, 'check.py on the page\'s .md files:\n' + j.stdout.slice(0, 4000) + j.stderr);
    const rep = JSON.parse(j.stdout);
    assert.equal(rep.runs, runs.length, 'check.py judged each file');
    out.push(`${runs.length} .md files saved on the page (${books.length} workbooks, ${VARIANTS.length} choices changed, ${Object.keys(PASTE).length} pastes), judged by check.py: ${num(rep.cells)} cells, ${rep.problems} problems`);

    { // the preview at once, a choice written again at once, Copy: what the clipboard holds is the saved file
      const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await choose(pg, D('e05-links.xlsx'));
      const before = await text(pg, '#xm-md');
      assert.ok(/\[[^\]]+\]\(https:\/\//.test(before), 'e05: a Markdown link in the preview: ' + before.slice(0, 400));
      await pick(pg, 'xm-links', 'off');
      const after = await text(pg, '#xm-md');
      assert.notEqual(after, before, 'e05: links off writes the Markdown again');
      assert.ok(!/\]\(https:\/\//.test(after), 'e05: no link with links off');
      await pick(pg, 'xm-links', 'on');
      await pg.click('#xm-copy');
      await until(pg, () => (document.getElementById('xm-copied') || {}).textContent, 'the Copy notice');
      const notice = await text(pg, '#xm-copied');
      assert.ok(/^Copied [\d,]+ characters\.$/.test(notice), 'Copy notice: ' + notice);
      const clip = await pg.evaluate(() => navigator.clipboard.readText());
      await start(pg);
      const l = await links(pg);
      assert.equal(clip, await blobText(pg, l[0][1]), 'Copy and Save .md give the same Markdown');
      // the drawn table: the same cells, a link drawn (not followed), nothing set as HTML
      await pg.click('.xm-tab[data-view="table"]');
      const drawnLinks = await pg.$$eval('.xm-table .xm-link', (l) => l.map((x) => [x.title, x.closest('a') ? 'a' : '']));
      assert.ok(drawnLinks.length > 0 && drawnLinks.every(([t, a]) => t.trim() !== '' && a === ''), 'drawn links: ' + JSON.stringify(drawnLinks));
      assert.strictEqual(drawnLinks.length, (clip.match(/\]\((?:<[^>]*>|[^)\s]*(?:\([^)\s]*\)[^)\s]*)*)\)/g) || []).length, 'drawn links: as many as the Markdown links (e05, every row drawn)');
      await ctx.close();
      out.push('the Markdown shown at once, written again when a choice changes, Copy holds the same text as Save .md, the drawn table has links as titles and no <a>');
    }

    { // the refused files, each in words; the .xls one links to XLS to XLSX; a file after them is read
      const [ctx, pg] = await open();
      for (const [f, must] of Object.entries(REFUSED)) {
        await choose(pg, D(f));
        const e = await text(pg, '#xm-error');
        assert.ok(e.startsWith(must), `${f}: ` + e);
        filled(e, f);
        if (f.endsWith('.xls')) assert.equal(await pg.$eval('#options .err-link a', (a) => a.getAttribute('href')), '/en/xls-to-xlsx/', 'r06: the link to XLS to XLSX');
      }
      await choose(pg, D('e01-characters.xlsx'));
      assert.ok((await text(pg, '#xm-made')).startsWith('Markdown table:'), 'a file read after a refused one');
      await ctx.close();
      out.push(`${Object.keys(REFUSED).length} refused files, each its own sentence; a file after them read`);
    }

    { // keyboard: from the first choice, Tab goes through the choices in their order and on to Copy Markdown
      const [ctx, pg] = await open();
      await choose(pg, D('e06-styles.xlsx'));
      await pg.focus('#xm-sheet');
      const order = [];
      for (let k = 0; k < 14; k++) { order.push(await pg.evaluate(() => document.activeElement.id)); await pg.keyboard.press('Tab'); }
      const want = ['xm-sheet', 'xm-range', 'xm-header', 'xm-align', 'xm-merged', 'xm-trim', 'xm-hidden', 'xm-values', 'xm-form', 'xm-links', 'xm-styles'];
      assert.deepStrictEqual(order.slice(0, want.length), want, 'Tab order of the choices: ' + order.join(' '));
      assert.ok(order.slice(want.length).includes('xm-copy'), 'Copy Markdown reached by Tab after the choices: ' + order.join(' '));
      const names = await pg.$$eval('#xm-choices label', (l) => l.map((x) => x.querySelector('span').textContent));
      assert.ok(names.length >= 8 && names.every((x) => x.trim()), 'the choices named: ' + names.join(' | '));
      await ctx.close();
    }

    // 1440, 768 and 360 px: nothing wider than the screen outside the scrolling boxes, no sideways page scroll; screenshots
    for (const [w, h] of [[1440, 900], [768, 1024], [360, 740]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500, permissions: ['clipboard-read', 'clipboard-write'] } : { viewport: { width: w, height: h }, permissions: ['clipboard-read', 'clipboard-write'] });
      const shot = async (n) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-${n}.png`) }); } };
      await shot('1-empty');
      await choose(pg, D('e05-links.xlsx'));
      const wide = () => pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => !e.closest('.xm-table, #xm-md') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      const scroll = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after reading`);
      { // (2026-12-21) in the result: the line written, the count of what is left out, Copy, the Markdown, then the list
        const at = await pg.evaluate(() => Object.fromEntries(['xm-made', 'xm-lost-count', 'xm-copy', 'xm-md', 'xm-lost'].map((id) => [id, Math.round(document.getElementById(id).getBoundingClientRect().top)])));
        assert.deepStrictEqual(Object.keys(at).sort((a, b) => at[a] - at[b]), ['xm-made', 'xm-lost-count', 'xm-copy', 'xm-md', 'xm-lost'], `${w} px: the order in the result: ` + JSON.stringify(at));
      }
      const small = await pg.$$eval('#xm-choices select, #xm-copy', (l) => l.map((x) => Math.round(x.getBoundingClientRect().height)).filter((x) => x < 32));
      assert.deepEqual(small, [], `${w} px: choices under 32 px high`);
      await shot('2-read');
      await pick(pg, 'xm-merged', 'repeat');
      await pg.click('.xm-tab[data-view="table"]');
      await shot('3-option');
      await pg.click('.xm-tab[data-view="md"]');
      await pg.click('#xm-copy');
      await until(pg, () => (document.getElementById('xm-copied') || {}).textContent, 'the Copy notice');
      await shot('4-copied');
      { // the result box ends above Start (2026-12-21: a hint in its column took the column's height, 1,273 px at 360 px, and Save .md sat over the notes)
        const gap = await pg.evaluate(() => document.getElementById('run').getBoundingClientRect().top - document.getElementById('options').getBoundingClientRect().bottom);
        assert.ok(gap >= 0, `${w} px: Start over the options (${gap} px)`);
        const tall = await pg.$$eval('#xm-view > p', (l) => l.map((x) => [x.id, Math.round(x.getBoundingClientRect().height)]).filter(([, h]) => h > 200));
        assert.deepStrictEqual(tall, [], `${w} px: a line of the result taller than 200 px`);
      }
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll`);
      await choose(pg, D('r06-old.xls'));
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll with a refusal`);
      await shot('5-refused');
      if (shots) { // a large workbook being read: the counted line and Stop
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.setInputFiles('#file', D('heavy/h-big.xlsx'));
        await until(pg, () => /MB unpacked$/.test((document.querySelector('#xm-progress') || {}).textContent || '') && !/ 0\.0 of/.test(document.querySelector('#xm-progress').textContent), 'the counted line');
        await shot('6-progress');
        // (Stop itself is tried by the shared heavy-file test, tests/heavy-e2e.cjs with tests/xlsx-markdown-heavy.cjs)
      }
      await ctx.close();
    }
    out.push('1440, 768 and 360 px: nothing wider than the screen outside the scrolling boxes, no sideways page scroll, choices and Copy 32 px high or more');
    results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { markdownChecks, markdownNodeChecks };

if (require.main === module) { // alone: node tests/xlsx-markdown-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await markdownChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'requests outside the site');
      assert.deepEqual(errors, [], 'page errors');
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
