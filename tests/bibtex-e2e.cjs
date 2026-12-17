// Browser checks for BibTeX to CSV or Excel, on the made-up .bib files of research/bibtex-to-csv/make_samples.mjs (made
// into a temporary folder). Each saved copy is judged by research/bibtex-to-csv/check.py (a second reader in Python;
// zipfile, ElementTree, csv; nothing shared with the page). Called from e2e.cjs (sections bibtex-to-csv and
// bibtex-to-csv-node), or alone on a built site: node tests/bibtex-e2e.cjs [dist]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/bibtex-to-csv');
const ID = 'bibtex-to-csv';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./bibtex-samples.cjs');

function bibNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'bibtex.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/bibtex.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function bibChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bib-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), H = (f) => path.join(DEV, 'heavy', f);
  const check = (copy, files, per) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, ...(per ? ['--per-author'] : []), ...files], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pg.nextPicker = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true });
  const ready = (pg) => until(pg, () => !!document.querySelector('#bb-error') || !!document.querySelector('#bb-summary'), 'the preview');
  // a new choice on a fresh page (the picker adds the files chosen to those chosen before)
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const names = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')));
  const table = (pg) => pg.evaluate(() => { const t = document.querySelector('#bb-table table'); return t ? { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)) } : null; });
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const stamp = (pg) => pg.$eval('#status', (e) => e.textContent + ' ' + document.querySelector('#output').textContent);

  { // s01: preview, accents, crossref, the summary; .xlsx the same as check.py; no request but the page's own while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', D('s01-references.bib')); await ready(pg); // (the page as open() loaded it)
    const t = await table(pg), o = await optsText(pg);
    assert.deepEqual(t.head.slice(0, 4), ['Citation key', 'Entry type', 'Authors', 'Title'], 'first columns: ' + t.head.join(', '));
    assert.equal(t.head.at(-1), 'Line', 'Line last');
    const row = (k) => { const r = t.cells.find((x) => x[0] === k); return r && Object.fromEntries(t.head.map((h, i) => [h, r[i]])); };
    assert.equal(row('muller2001').Authors, 'Müller; Jørn; François; Lefèvre; Émile; Château', 'accents read as letters: ' + row('muller2001').Authors);
    assert.equal(row('muller2001').Month, 'February', 'month abbreviation');
    assert.equal(row('child1').Booktitle, 'Proceedings of the Made-up Soil Meeting', 'crossref filled in (parent after the child)');
    assert.equal(row('child1')['Inherited from crossref'], 'booktitle, year, publisher', 'what was taken, said');
    assert.equal(row('name1').Publisher, 'Moss Lantern Press, Oslo', '@string with #');
    assert.equal(t.cells.length, 31, 'all entries shown');
    assert.equal(await pg.$$eval('#options b, #options script, #options img', (l) => l.length), 0, 'no element made from a value');
    for (const must of ['s01-references.bib: 31 entries in 18 columns; nothing to check was found.', 'Entries that took fields from the entry their crossref names (see the Inherited from crossref column): 1 (3 fields in all).', 'Abbreviations defined with @string and put into the values: 2.'])
      assert.ok(o.includes(must), 's01: missing ' + must + ' in ' + o.slice(0, 2000));
    assert.equal(await pg.$('#bb-problems'), null, 's01: no list when there is nothing to check');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await names(pg), ['s01-references.xlsx'], 'the copy’s name');
    const c = check(await saved(pg, 's01.xlsx'), [D('s01-references.bib')]);
    assert.ok(c.same && c.formulas === 0 && c.hyperlinks === 0, JSON.stringify(c).slice(0, 1500));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const s = await stamp(pg);
    assert.ok(!(await text(pg, '#bb-done')).includes('Problems'), 'nothing to check: the done line names no Problems sheet: ' + (await text(pg, '#bb-done')));
    for (const must of ['31 rows on the Entries sheet from 31 entries', 'LaTeX commands this page does not turn into text, kept as written with the braces after them: 1.', 'Math between $ signs, kept as written: 1.', 'Accents and special letters written in LaTeX']) assert.ok(s.includes(must), 'after saving: ' + must + ' in ' + s.slice(0, 1500));
    await ctx.close();
    out.push('s01 (accents in four forms, @string with #, a month, a crossref whose parent comes after, math and unknown commands): preview of 31 rows, accents as letters, what crossref filled in said; .xlsx the same as check.py in every cell, 0 formulas, 0 links; no request but the page’s own files');
  }
  { // the list of places to check: each kind with its line; CSV and one row per author; two files read as one
    const [ctx, pg] = await open();
    await choose(pg, D('s02-problems.bib'));
    const list = await pg.$$eval('#bb-problems li', (l) => l.map((x) => x.textContent));
    for (const want of ['Line 5 · DUP: Same citation key as an earlier entry (line 1)', 'Line 9 · twice: Field given twice (the first is used) (title)', 'Line 9 · twice: Abbreviation not defined before use (kept as its name) (nowhere)', 'Line 14 · year1: Year is not a number (in press)'])
      assert.ok(list.includes(want), 'listed: ' + want + ' in ' + list.join(' | '));
    assert.ok((await text(pg, '#bb-problems')).startsWith('Places to check in the file (6, each below and on the Problems sheet of the .xlsx):'), 'the head of the list');
    // the order: what was read, the table, the list, then the notes; a kind on the list is not counted again
    assert.deepEqual(await pg.$$eval('#bb-list > *', (l) => l.map((e) => e.id).filter(Boolean).filter((x) => ['bb-summary', 'bb-table', 'bb-problems', 'bb-first'].includes(x))), ['bb-summary', 'bb-table', 'bb-problems'], 'summary, table, list (no notes of listed kinds)');
    assert.ok(!(await optsText(pg)).includes('Citation keys given more than once'), 'the same key is said on the list, not again in a note');
    let [cls2, st2] = await start(pg); assert.ok(/\bok\b/.test(cls2), st2);
    assert.ok((await text(pg, '#bb-done')).includes('Places to check: 6, listed above and on the Problems sheet.'), 'done: the places in one sentence: ' + (await text(pg, '#bb-done')));
    assert.ok(!(await text(pg, '#output')).includes('Citation keys given more than once'), 'done: the counts of the files not said again');
    await choose(pg, D('s05-unclosed.bib'));
    const l5 = await pg.$$eval('#bb-problems li', (l) => l.map((x) => x.textContent));
    assert.deepEqual(l5.map((x) => x.split(' · ')[0]), ['Line 2', 'Line 4', 'Line 8', 'Line 11'], 'entries not read, by line: ' + l5.join(' | '));
    assert.ok((await text(pg, '#bb-summary')).startsWith('s05-unclosed.bib: 5 entries in'), 'the entries read');
    assert.equal((await table(pg)).cells.length, 5, 'rows = entries read');
    [cls2, st2] = await start(pg); assert.ok(/\bok\b/.test(cls2), st2);
    assert.ok((await text(pg, '#bb-done')).includes('from 5 entries. Places to check: 4, listed above and on the Problems sheet.'), 'done: 4 places from 5 entries: ' + (await text(pg, '#bb-done')));
    // no entry read: the list alone, no copy offered, Start says why
    await choose(pg, D('s15-not-read.bib'));
    assert.ok((await text(pg, '#bb-summary')).startsWith('No entry of s15-not-read.bib could be read (2 entries and 2 other blocks not read)'), 'nothing read: said: ' + (await text(pg, '#bb-summary')));
    assert.deepEqual((await pg.$$eval('#bb-problems li', (l) => l.map((x) => x.textContent))).map((x) => x.split(': ')[0]), ['Line 1 · bad1', 'Line 2 · @string brk', 'Line 3 · @comment', 'Line 4 · bad2'], 'nothing read: each with its line');
    assert.deepEqual([await pg.$('#bb-table'), await pg.$('#bb-out-box')], [null, null], 'nothing read: no table, no copy to pick');
    assert.ok(!(await text(pg, '#bb-list')).includes('No entry was found'), 'nothing read: not also said to hold no entry');
    [cls2, st2] = await start(pg);
    assert.ok(/\berr\b/.test(cls2) && st2.includes('so there is no copy to save'), 'nothing read: Start says why: ' + st2);
    await choose(pg, D('s03-crossref.bib'));
    const l3 = (await pg.$$eval('#bb-problems li', (l) => l.map((x) => x.textContent))).join(' | ');
    assert.ok(l3.includes('crossref goes round in a ring (nothing copied)') && l3.includes('crossref names no entry in the files (nothing copied) (notHere)'), 'rings and a missing parent: ' + l3);
    await pg.check('#bb-out-csv'); await pg.check('#bb-rows-author');
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await names(pg), ['s03-crossref-authors.csv'], 'per author, CSV: name');
    let c = check(await saved(pg, 's03.csv'), [D('s03-crossref.bib')], true);
    assert.ok(c.same && c.bom, 's03 CSV per author: ' + JSON.stringify(c).slice(0, 1200));
    await choose(pg, [D('m1-first.bib'), D('m2-second.bib')]);
    const t = await table(pg);
    assert.ok(t.head.includes('Source file'), 'two files: Source file column');
    assert.ok((await text(pg, '#bb-problems')).includes('m2-second.bib line 2 · same: Same citation key as an earlier entry (m1-first.bib line 3)'), 'two files: the file named in the list');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await names(pg), ['bibtex-entries.xlsx'], 'two files: name');
    c = check(await saved(pg, 'm.xlsx'), [D('m1-first.bib'), D('m2-second.bib')]);
    assert.ok(c.same, 'two files: ' + JSON.stringify(c).slice(0, 1200));
    await choose(pg, D('s09-formula.bib')); await pg.check('#bb-out-csv');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.ok(/5 cells start with =, \+, - or @/.test(await stamp(pg)), 'formula count after CSV: ' + (await stamp(pg)).slice(0, 600));
    assert.ok(check(await saved(pg, 's09.csv'), [D('s09-formula.bib')]).same, 's09 CSV the same as check.py');
    await choose(pg, D('s08-windows-1252.bib'));
    assert.ok((await text(pg, '#bb-first')).includes('s08-windows-1252.bib is not UTF-8, so it was read as Windows-1252.'), 'Windows-1252 said');
    assert.equal((await table(pg)).cells[0][2], 'René Müller', 'Windows-1252 letters');
    // more than the Problems sheet lists: the kinds counted once at the head of the list, the done line says how many the sheet has
    const many = path.join(tmp, 'p10001.bib');
    fs.writeFileSync(many, Array.from({ length: 10001 }, (_, i) => `@misc{y${i}, year = {x${i}}}`).join('\n') + '\n@misc{dup, title = {a}}\n@misc{DUP, title = {b}}\n');
    await choose(pg, many);
    assert.ok((await text(pg, '#bb-problems')).startsWith('Places to check in the file (10,002; the first 20 below). The Problems sheet of the .xlsx lists the first 10,000 found and counts the rest. Of each kind: Same citation key as an earlier entry: 1 · Year is not a number: 10,001.'), 'cut list: the kinds counted: ' + (await text(pg, '#bb-problems')).slice(0, 400));
    [cls2, st2] = await start(pg); assert.ok(/\bok\b/.test(cls2), st2);
    assert.ok((await text(pg, '#bb-done')).includes('Places to check: 10,002; the first 20 are listed above, the first 10,000 on the Problems sheet.'), 'done over 10,000: ' + (await text(pg, '#bb-done')));
    await ctx.close();
    out.push('the list of places to check (same key, field twice, undefined abbreviation, year, entries not read by line, rings, a missing parent, two files with the file named), under the table, its kinds not said again, and in one sentence after saving (6 of 6 entries, 4 of 5); a file with no entry read: its list alone, no copy; 10,002 places: the kinds counted at the head, the done line names the first 10,000; a CSV with one row per author, two files as one .xlsx and a CSV with formula-like titles, each the same as check.py; a Windows-1252 file said');
  }
  { // a new choice starts clean; Stop while reading, then Start reads again; refused files said, the next file opens
    const [ctx, pg] = await open();
    await choose(pg, D('s01-references.bib'));
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    await pg.setInputFiles('#file', D('s12-blocks.bib'));
    assert.equal(await pg.$$eval('#output a.dl, #output .notes', (l) => l.length), 0, 'another file added: the link and notes of the copy before gone at once');
    await ready(pg);
    assert.ok((await text(pg, '#bb-summary')).startsWith('2 files: 33 entries in'), 'the files added are read with the ones before: ' + (await text(pg, '#bb-summary')));
    assert.equal(await pg.$$eval('#bb-out-box input:checked', (l) => l.map((x) => x.value).join()), 'xlsx', 'xlsx picked by default');
    await choose(pg, D('r01-empty.bib'));
    assert.ok((await text(pg, '#bb-error')).includes('r01-empty.bib is empty (0 bytes).'), 'empty file said');
    await choose(pg, D('r02-no-entries.bib'));
    assert.ok((await text(pg, '#bb-error')).includes('No entry (a line starting with @ and a name, such as @article{key,) was found in r02-no-entries.bib'), 'no entry said');
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('No entry'), 'Start after a refused file: ' + st);
    await choose(pg, D('s04-strings.bib'));
    assert.ok(await pg.$('#bb-table'), 'the next file opens after a refused one');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    const stop = await WAIT.pressWhen(pg, '#bb-stop', WAIT.phaseText, ['#bb-progress', 'Reading '], { what: 'Stop while the big file is read' });
    await pg.setInputFiles('#file', H('h-big.bib'));
    await stop.done();
    await until(pg, () => !!document.querySelector('#bb-error'), 'the stop sentence');
    assert.ok((await text(pg, '#bb-error')).startsWith('Reading stopped.'), 'stopped: said');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), 'Start after Stop reads the file again: ' + st);
    assert.deepEqual(await names(pg), ['h-big.xlsx'], 'the copy is of the stopped file');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.bib', mimeType: 'text/x-bibtex', buffer: fs.readFileSync(D('s04-strings.bib')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a \.bib file by its name or type: photo\.jpg/.test(await text(pg, '#status')), 'other types skipped in words');
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [f, scheme] of [['s02-problems.bib', 'light'], ['s05-unclosed.bib', 'dark']]) {
      await choose(pg, D(f));
      if (scheme === 'light') await start(pg);
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} (${f}): ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a file added takes the link and notes of the copy before away and is read with the files before; an empty file and a file with no entry said, Start refused, the next file opens; Stop while the big file is read says so, and Start reads it again and saves it; hostile file name; other types skipped; axe 0 (light with a result, dark with the list)');
  }
  { // keyboard only: the picker, Save as, Rows, Start, the download
    const [ctx, pg] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pg.nextPicker()).setFiles([D('s02-problems.bib')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) {
      await pg.keyboard.press('Tab'); const id = await pg.evaluate(() => document.activeElement.id); seen.push(id);
      if (id === 'bb-rows-entry') await pg.keyboard.press('ArrowDown');
    }
    assert.ok(tabs < 40 && seen.includes('bb-out-xlsx') && seen.includes('bb-rows-entry'), 'keyboard: ' + seen.join(','));
    assert.equal(await pg.$eval('#bb-rows-author', (e) => e.checked), true, 'keyboard: arrows pick one row per author');
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    assert.deepEqual(await names(pg), ['s02-problems-authors.xlsx'], 'keyboard: the copy');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, Save as, Rows (arrows), Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the list, the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('s02-problems.bib'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the list and the preview`);
      const wide = await pg.$eval('#bb-table', (e) => e.scrollWidth > e.clientWidth + 1);
      assert.equal(await pg.$eval('#bb-scroll', (e) => !e.hidden), wide, `${w} px: the sideways-scroll line is shown exactly when the table is wider than its box`);
      if (w < 1000) assert.ok(wide, `${w} px: the table is wider than the screen`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the list, the preview and the result; the table scrolls in its box and says so when wider');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads BibTeX and BibLaTeX .bib files as text. Math and LaTeX commands it does not know stay as written; it does not format citations.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'Not tested', '400,000', '100,663,296', '64 MiB', 'Stop', 'line number', 'read in this tab and not sent'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|zero requests?|no requests?)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (not tested on files from a reference manager, limits, privacy sentences), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { bibChecks, bibNodeChecks, samples };

if (require.main === module) { // alone: node tests/bibtex-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await bibChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('BIBTEX E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('BIBTEX E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
