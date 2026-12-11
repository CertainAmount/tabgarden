// Browser checks for Search Text in Multiple PDFs, on the made-up PDFs of research/search-multiple-pdfs/make-samples.mjs
// (made into a temporary folder; the counts written next to their text in expected.json). The saved CSV files are read
// here with a CSV reader of this file (RFC 4180 quoting) and compared with those counts. Called from e2e.cjs (sections
// search-multiple-pdfs and search-multiple-pdfs-node), or alone on a built site: node tests/pdf-search-e2e.cjs [dist]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ID = 'search-multiple-pdfs';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./pdf-search-samples.cjs');

function pdfSearchNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pdf-search.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/pdf-search.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// RFC 4180 fields: quoted fields with "" for a quote and line breaks inside, CRLF between records
function readCsv(buf) {
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV starts with a UTF-8 byte order mark');
  const s = buf.subarray(3).toString('utf8'), rows = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; continue; }
    if (c === '"' && f === '') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r' && s[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; }
    else f += c;
  }
  assert.ok(!q && f === '' && row.length === 0, 'CSV ends with CRLF after its last record');
  return rows;
}

async function pdfSearchChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8')), H = samples(true);
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const reqsOf = new WeakMap();
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    const reqs = []; reqsOf.set(pg, reqs);
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { reqs.push(r.url() + ' ' + (r.postData() || '')); const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const opened = (pg) => until(pg, () => !!document.querySelector('#smp-ready, #smp-none, #smp-scan .cx-err'), 'the files opened');
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files); await opened(pg); };
  const search = async (pg, words, { matchCase = false, whole = false } = {}) => {
    await pg.fill('#smp-words', words);
    if (matchCase !== await pg.isChecked('#smp-case')) await pg.click('#smp-case');
    if (whole !== await pg.isChecked('#smp-whole')) await pg.click('#smp-whole');
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
    return pg.$eval('#status', (e) => [e.className, e.textContent]);
  };
  const csvs = async (pg) => {
    const l = await pg.$$eval('#output a.dl', (x) => x.map((a) => [a.getAttribute('download'), a.href]));
    const get = async (n) => { const h = l.find((x) => x[0] === n); assert.ok(h, `link ${n} in ${l.map((x) => x[0]).join(', ')}`); return readCsv(await blobOf(pg, h[1])); };
    return { names: l.map((x) => x[0]), matches: await get('matches.csv'), files: await get('files.csv') };
  };
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => e.textContent)) + ' ' + (await pg.$eval('#options', (e) => e.textContent));
  const filled = (t, what) => assert.ok(!/\{\w+\}|undefined|NaN| ,| \.(\s|$)|“”/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const fileRow = (c, name) => { const r = c.files.find((x) => x[0] === name); assert.ok(r, `files.csv has ${name}`); return Object.fromEntries(c.files[0].map((h, i) => [h, r[i]])); };

  try { // (the sample folder goes also when a check fails)
  { // every made-up file at once: each file's status and counts in files.csv, each find in matches.csv, the words and
    // the file names in no address and no request
    const [ctx, pg] = await open();
    const names = Object.keys(EXP).filter((f) => !f.startsWith('folder/'));
    await choose(pg, names.map(D));
    const before = await pg.$eval('#smp-scan', (e) => e.textContent);
    filled(before, 'after opening');
    for (const must of ['s10-locked.pdf needs a password to open', 's13-not-a-pdf.pdf is not a PDF file', 's16-certificate.pdf is encrypted in a way this page does not open', 's12-cut.pdf is damaged or cut off'])
      assert.ok(before.includes(must), 'after opening: ' + must + ' in ' + before);
    assert.ok(await pg.$('#smp-scan a[href="/en/unlock-pdf/"]'), 'the Unlock PDF link under a locked file');
    const words = ['invoice', 'receipt', 'purchase order', 'international', '1234-7845', 'file', 'office', '계약서', '검색도구', '견적서', 'aa', 'edge', 'beyond'];
    const before0 = reqsOf.get(pg).length;
    const [cls, st] = await search(pg, words.join('\n'));
    assert.ok(/\bok\b/.test(cls), st);
    filled(await said(pg), 'after the search');
    const c = await csvs(pg);
    assert.deepEqual(c.names, ['matches.csv', 'files.csv', 'pdf-search-results.zip'], 'the two CSV files and both in one ZIP');
    assert.deepEqual(c.matches[0], ['file', 'page', 'term', 'text before', 'match', 'text after'], 'matches.csv header');
    assert.deepEqual(c.files[0], ['file', 'status', 'pages', 'pages searched', 'pages without text', ...words, 'found over a line break', 'note'], 'files.csv header');
    const STATUS = { found: 'Found', 'no-match': 'No match', 'no-text': 'No text layer', locked: 'Locked', damaged: 'Could not read', encryption: 'Could not read', partly: 'Partly read' };
    for (const f of names) {
      const e = EXP[f], row = fileRow(c, f);
      if (STATUS[e.status]) assert.equal(row.status, STATUS[e.status], `${f}: status (${row.note})`);
      if (e.status === 'damaged-or-partly') assert.ok(['Could not read', 'Partly read'].includes(row.status), `${f}: ${row.status}`);
      if (e.pages !== undefined) assert.equal(row.pages, String(e.pages), `${f}: pages`);
      if (e.noText !== undefined && row.status !== 'Locked') assert.equal(row['pages without text'], String(e.noText), `${f}: pages without text`);
      for (const [w, k] of Object.entries(e.terms || {})) if (words.includes(w) && !['locked', 'damaged', 'encryption', 'damaged-or-partly'].includes(e.status)) assert.equal(row[w], String(k), `${f}: ${w} in files.csv`);
      // each find a row of matches.csv: the rows of a file and word = its count (all kept: far under the row limit)
      for (const w of words) if (row[w]) assert.equal(c.matches.filter((r) => r[0] === f && r[2] === w).length, Number(row[w]), `${f}: rows of ${w} in matches.csv`);
    }
    assert.ok(fileRow(c, 's07-partly-scanned.pdf').note.includes('1 of 3 pages have no text layer'), 'a file with a scanned page among text pages says so');
    assert.ok(fileRow(c, 's06-scan.pdf').note.includes('does no OCR'), 'no text layer: said');
    assert.ok(fileRow(c, 's17-missing-page.pdf').note.includes('1 page could not be read'), 'a page that failed: said');
    { // a /Count under the pages in the list: the pages PDF.js did not open are said as a count, never No match (2026-12-07)
      const r = fileRow(c, 's21-count-under.pdf');
      assert.deepEqual([r.status, r.pages, r['pages searched']], ['Partly read', '2', '2'], `s21: ${JSON.stringify(r)}`);
      assert.ok(r.note.includes('Its page list names 3 pages, but only 2 could be opened: 1 page not searched.') && !r.note.includes('pages read in full'), `s21: ${r.note}`);
    }
    for (const f of ['s19-long-page.pdf', 's20-long-page-no-copy.pdf']) { // a page over the letter limit: not read, said, the other read
      const r = fileRow(c, f);
      assert.deepEqual([r.status, r['pages searched']], ['Partly read', '1'], `${f}: ${JSON.stringify(r)}`);
      assert.ok(r.note.includes('1 of 2 pages read in full') && r.note.includes('Pages with more than 1,500,000 letters of text, not searched (counted from the file before reading): 1.'), `${f}: ${r.note}`);
    }
    assert.ok(fileRow(c, 's08-scan-page-number.pdf').status === 'No match', 'a scan with only a page number has letters: No match (said on the page as a limit)');
    // copying not allowed: the counts and the pages, no text in matches.csv nor on the page
    const nc = c.matches.filter((r) => r[0] === 's11-no-copy.pdf');
    assert.deepEqual([nc.filter((r) => r[2] === 'invoice').length, nc.filter((r) => r[2] === 'receipt').length, nc.length], [5, 2, 7], 's11: a row for each find');
    assert.ok(nc.every((r) => r[3] === '' && r[4] === '' && r[5] === '' && /^[12]$/.test(r[1])), 's11: pages only, no text');
    assert.ok(fileRow(c, 's11-no-copy.pdf').note.includes('does not allow copying its text'), 's11: said in files.csv');
    const s11 = await pg.$eval('section.smp-file[aria-label="s11-no-copy.pdf"]', (e) => e.textContent);
    assert.ok(s11.includes('Pages with finds: 1, 2.') && !s11.includes('Invoice summary'), 's11 on the page: pages, no text: ' + s11);
    // the text around a find: the page's text as compared, a line break as a space
    const hy = c.matches.find((r) => r[0] === 's02-hyphen.pdf' && r[2] === 'international');
    assert.deepEqual(hy.slice(3, 5), ['The committee met to discuss ', 'inter- national'], 'a word broken at a line end: its text');
    const sum = await pg.$eval('#status', (e) => e.textContent);
    for (const k of ['Found', 'No match', 'No text layer', 'Partly read', 'Locked', 'Could not read']) assert.ok(new RegExp(`${k} \\d`).test(sum), `summary counts ${k}: ${sum}`);
    // nothing of the files or the words in the address or in a request made from Search on (the words that could be part
    // of a hexadecimal file hash, such as "aa", are left out of the request check)
    const reqs = reqsOf.get(pg).slice(before0).join('\n');
    let checked = 0;
    const eq3 = (x, y, m) => assert.equal(x, y, m);
    for (const x of [...words, ...names.map((f) => f.replace(/\.pdf$/, ''))]) {
      assert.ok(!pg.url().includes(encodeURIComponent(x)) && !pg.url().includes(x), `address holds ${x}`);
      if (!/^[0-9a-f-]+$/i.test(x)) { checked++; assert.ok(!reqs.includes(x) && !reqs.includes(encodeURIComponent(x)), `a request holds ${x}: ${reqs}`); }
    }
    assert.ok(checked >= 10, `words and file names checked in the requests: ${checked}`);
    // the pages the summary says were searched = the sum of files.csv's column (pages gone through but not read are not
    // in either: 2026-12-06 review)
    const said3 = Number((/([\d,]+) pages searched/.exec(sum) || [])[1].replace(/,/g, ''));
    eq3(said3, c.files.slice(1).reduce((a, r) => a + Number(r[3] || 0), 0), 'summary pages searched = files.csv pages searched');
    assert.equal(new URL(pg.url()).hash + new URL(pg.url()).search, '', 'no hash or query after the search');
    await ctx.close();
    out.push(`${names.length} made-up files at once: status, pages and counts of each in files.csv as written, one matches.csv row a find, copying not allowed: pages only, no word or file name in the address or a request`);
  }
  { // options: Match case, Whole words only; words merged and refused
    const [ctx, pg] = await open();
    await choose(pg, [D('s14-rules.pdf'), D('s01-plain.pdf')]);
    await search(pg, 'cat\nC++\n#1', { whole: true });
    let c = await csvs(pg);
    for (const [w, k] of Object.entries(EXP['s14-rules.pdf'].whole)) assert.equal(fileRow(c, 's14-rules.pdf')[w === 'c++' ? 'C++' : w], String(k), `whole words: ${w}`);
    await search(pg, 'Invoice', { matchCase: true });
    c = await csvs(pg);
    assert.equal(fileRow(c, 's01-plain.pdf').Invoice, '1', 'Match case');
    await search(pg, 'invoice\nINVOICE\n\u200b');
    const s = await said(pg);
    assert.ok(s.includes('1 line typed matched a line above') && s.includes('1 line with only spaces or invisible characters left out'), 'merged and empty lines said: ' + s.slice(0, 600));
    const [cls, st] = await search(pg, Array.from({ length: 51 }, (_, i) => 'w' + i).join('\n'));
    assert.ok(/\berr\b/.test(cls) && st.includes('51 words or phrases were typed; this page searches up to 50 at once.'), 'over the word limit: ' + st);
    const [cls2, st2] = await search(pg, '   \n');
    assert.ok(/\berr\b/.test(cls2) && st2.includes('Type at least one word or phrase'), 'no word: ' + st2);
    await ctx.close();
    out.push('Whole words only and Match case as the Node checks; merged and empty lines said; 51 words refused with the limit; no word refused');
  }
  { // a folder: its PDFs by their paths in the folder, the files of other kinds counted, two files of the same name apart
    const [ctx, pg] = await open();
    await pg.setInputFiles('#smp-folder', D('folder'));
    await opened(pg);
    const t = await pg.$eval('#smp-scan', (e) => e.textContent);
    assert.ok(t.includes('2 files ready to search') && t.includes('also held 1 file of other kinds (not PDFs)') && t.includes('notes.txt'), 'folder: ' + t);
    await search(pg, 'invoice');
    const c = await csvs(pg);
    assert.deepEqual(c.files.slice(1).map((r) => [r[0], r[5]]), [['folder/a/report.pdf', '1'], ['folder/b/report.pdf', '2']], 'the paths in the folder, the counts of each');
    await ctx.close();
    out.push('folder button: PDFs by their paths, other files counted and named, the same file name in two folders kept apart');
  }
  { // the search of a file of 3,000 pages with the tab slowed 4 times (emulation, not load): the page keeps drawing (the
    // longest gap between two frames), the counted line goes up to its total (the shared measure, tests/heavy-e2e.cjs,
    // covers the opening step only: the search waits for words it does not type)
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf')]);
    await pg.fill('#smp-words', 'invoice\nreceipt');
    await pg.evaluate(() => { window.__lines = []; let last = ''; new MutationObserver(() => { const t = (document.getElementById('smp-search-progress') || {}).textContent || ''; if (t && t !== last) { last = t; window.__lines.push(t); } }).observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__gap = 0; let prev = null; const tick = (t) => { if (prev !== null) window.__gap = Math.max(window.__gap, t - prev); prev = t; if (!window.__gapEnd) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
    const cdp = await ctx.newCDPSession(pg); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 600000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const { gap, lines } = await pg.evaluate(() => { window.__gapEnd = true; return { gap: Math.round(window.__gap), lines: window.__lines }; });
    const steps = lines.map((t) => /^Searching: page ([\d,]+) of ([\d,]+)/.exec(t)).filter(Boolean).map((m) => [Number(m[1].replace(/,/g, '')), Number(m[2].replace(/,/g, ''))]);
    assert.ok(gap < 1000, `the page drew no frame for ${gap} ms while searching, tab slowed 4 times`);
    assert.ok(new Set(steps.map((x) => x[0])).size >= 3 && steps.every((x, k) => x[1] === 3000 && (k === 0 || x[0] >= steps[k - 1][0])), 'the counted line goes up to one total: ' + steps.slice(0, 5).map((x) => x.join('/')).join(' '));
    assert.deepEqual(steps.at(-1), [3000, 3000], 'the last count shown is the total');
    const c = await csvs(pg);
    assert.deepEqual([fileRow(c, 'h-long-3000.pdf').invoice, fileRow(c, 'h-long-3000.pdf').receipt], ['3000', '3000'], 'one invoice and one receipt a page');
    await ctx.close();
    out.push(`search of 3,000 pages, tab slowed 4 times: longest frame gap ${gap} ms, ${new Set(steps.map((x) => x[0])).size} counts going up to 3,000`);
  }
  { // Stop during the search: the pages searched stay, the file is Partly read, the files after it Not searched
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf'), D('s01-plain.pdf')]);
    await pg.fill('#smp-words', 'invoice');
    const stop = await WAIT.pressWhen(pg, '#smp-search-stop', (re) => new RegExp(re).test((document.getElementById('smp-search-progress') || {}).textContent || '') && Number(new RegExp(re).exec(document.getElementById('smp-search-progress').textContent)[1].replace(/,/g, '')) > 100, '^Searching: page ([\\d,]+) of', { what: 'Stop after 100 pages' });
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const st = await pg.$eval('#status', (e) => e.textContent);
    const c = await csvs(pg);
    const a = fileRow(c, 'h-long-3000.pdf'), b = fileRow(c, 's01-plain.pdf');
    assert.equal(a.status, 'Partly read', 'the file under Stop: ' + JSON.stringify(a));
    assert.ok(Number(a['pages searched']) > 100 && Number(a['pages searched']) < 3000 && Number(a.invoice) === Number(a['pages searched']), 'its finds kept: one a page searched ' + JSON.stringify(a));
    assert.equal(b.status, 'Not searched', 'the file after it');
    assert.equal(c.matches.length - 1, Number(a.invoice), 'matches.csv: the finds before Stop');
    assert.ok((await said(pg)).includes('Stopped after'), 'Stop said: ' + st);
    await ctx.close();
    out.push(`Stop during the search: ${a['pages searched']} of 3,000 pages kept as Partly read, the next file Not searched`);
  }
  { // While the search runs, Stop is where a pointer can press it (WAIT.onScreen: shown, the element at its middle) and
    // pressed then ends the search (review 2026-12-11: the results area hidden during a run hid the counted line and Stop with it, and a plain WAIT.pressWhen clicked it in the page all the same)
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf')]);
    await pg.fill('#smp-words', 'invoice');
    const stop = await WAIT.pressWhen(pg, '#smp-search-stop', WAIT.onScreen, ['#smp-search-stop', '#smp-search-progress', '^Searching: page (?:[2-9]|\\d{2,}) of'], { what: 'Stop where a pointer can press it, during the search' });
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const a = fileRow(await csvs(pg), 'h-long-3000.pdf');
    assert.equal(a.status, 'Partly read', 'the file under Stop pressed where a pointer can: ' + JSON.stringify(a));
    await ctx.close();
    out.push(`Search then Stop where a pointer can press it: ${a['pages searched']} of 3,000 pages kept`);
  }
  { // 1280, 360 and 320 px: no sideways page scroll with the results (long names, the table of files and words); axe
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      await choose(pg, [D('s01-plain.pdf'), D('s02-hyphen.pdf'), D('s04-korean.pdf'), D('s10-locked.pdf'), D('s06-scan.pdf')]);
      assert.equal(await m(), 0, `${w} px after opening`);
      await search(pg, 'invoice\ninternational\n계약서\npurchase order\na word that is not in any of these files at all');
      assert.equal(await m(), 0, `${w} px with the results`);
      const wide = await pg.$$eval('#smp-view .cx-table', (l) => l.some((t) => t.scrollWidth > t.clientWidth + 1));
      assert.equal(await pg.$eval('#smp-scroll', (e) => !e.hidden), wide, `${w} px: the sideways-scroll line is shown exactly when a table is wider than its box`);
      if (w === 320) assert.ok(wide, '320 px: the table of five words is wider than the screen (the line is seen once)');
      // the finds of one file (three columns) fit their box at any width: the text wraps, nothing scrolls sideways; their
      // box is reached by the keyboard and named
      const finds = await pg.$$eval('#smp-view .smp-finds', (l) => l.map((t) => ({ over: t.scrollWidth - t.clientWidth, tab: t.getAttribute('tabindex'), name: t.getAttribute('aria-label') || '' })));
      assert.ok(finds.length >= 3 && finds.every((f) => f.over <= 1 && f.tab === '0' && f.name.startsWith('Finds in ')), `${w} px: the finds tables fit their box: ${JSON.stringify(finds)}`);
      if (w === 1280) { // on a wide screen the table takes the box and the text around a find takes the room left
        const m = await pg.$eval('#smp-view .smp-finds', (t) => ({ box: t.clientWidth, table: t.querySelector('table').getBoundingClientRect().width, text: t.querySelector('td.smp-text').getBoundingClientRect().width }));
        assert.ok(m.table >= m.box - 2 && m.text >= 0.6 * m.box, `1280 px: the finds table uses the width: ${JSON.stringify(m)}`);
      }
      if (w === 360) {
        await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${ID} at 360 px with the results: ${v.join(' | ')}`);
        const small = await pg.evaluate(() => [...document.querySelectorAll('#options label, #options textarea, #output a.dl, #smp-scan a')].filter((e) => e.getClientRects().length).map((e) => [e.id || e.className || e.tagName, e.getBoundingClientRect()]).filter(([, r]) => r.height < 23.5).map(([n, r]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`));
        assert.deepEqual(small, [], `${w} px: targets under 24 px`);
      }
      await ctx.close();
    }
    out.push('1280, 360 and 320 px: no sideways scroll after opening and with the results; axe 0 at 360 px');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'No text layer', 'OCR', 'pdftotext', 'Stop', '10,000', '200,000', '50', 'NFKC', 'matches.csv', 'files.csv'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    // the measured numbers as research/search-multiple-pdfs/limits.csv has them (seconds to two places, MiB whole)
    const LL = fs.readFileSync(path.join(__dirname, '..', 'research/search-multiple-pdfs/limits.csv'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')), head = LL[0].split(',');
    const L = Object.fromEntries(LL.slice(1).map((l) => { const c = Object.fromEntries(l.split(',').map((v, k) => [head[k], v])); return [c.case, { cpu: Number(c.cpu_ms), per: Number(c.cpu_ms_per_page), rss: Number(c.max_rss_mib), finds: Number(c.finds), bytes: Number(c.bytes) }]; }));
    const sec = (k) => (Math.round(L[k].cpu / 10) / 100).toFixed(2);
    for (const must of [`${sec('many-5000-scan')} seconds`, `${L['many-5000-scan'].rss} MiB`, `${sec('file-at-page-limit')} seconds`, `${L['file-at-page-limit'].rss} MiB`, `${sec('long-file')} seconds`, `${sec('letters-a-kept-0')} seconds`, `${L['letters-a-kept-0'].finds.toLocaleString('en-US')} times`,
      `${L['letters-50-nested'].finds.toLocaleString('en-US')} finds in ${sec('letters-50-nested')} seconds with at most ${L['letters-50-nested'].rss} MiB`, `50 words took ${sec('long-file-50-words')} seconds and one word ${sec('long-file')}`,
      `a file of 90 MB took at most ${L['file-90mb'].rss} MiB`, `${L['decrypt-30mb'].bytes.toLocaleString('en-US')} bytes long, took ${sec('decrypt-30mb')} seconds and at most ${L['decrypt-30mb'].rss} MiB`, `took ${sec('decrypt-7mb')} seconds and at most ${L['decrypt-7mb'].rss} MiB`, `so it was refused, after at most ${L['file-90mb-broken-xref'].rss} MiB`, `${L['long-file'].per.toFixed(1)} to ${L['file-at-page-limit'].per.toFixed(1)} ms a page`, `about ${Math.round(200000 * L['long-file'].per / 1000)} to ${Math.round(200000 * L['file-at-page-limit'].per / 1000)} seconds`])
      assert.ok(own.includes(must), `${ID} page: the measure "${must}" (research/search-multiple-pdfs/limits.csv) is not on the page`);
    // the comparison with pdftotext as research/search-multiple-pdfs/results-pdftotext.csv has it
    const P = fs.readFileSync(path.join(__dirname, '..', 'research/search-multiple-pdfs/results-pdftotext.csv'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('file,')).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((x) => x.replace(/,$/, '').replace(/^"|"$/g, '')));
    const ours = P.filter((r) => r[2] === r[3]).length, theirs = P.filter((r) => r[2] === r[4]).length, chars = P.filter((r) => r[5].startsWith('characters')).length, lines = P.filter((r) => r[5].startsWith('line breaks')).length;
    for (const must of [`Across ${P.length} pairs of file and word, this page found the written number in ${ours}`, `matched it in ${theirs}`, `In ${chars} of the ${P.length - theirs} others`, `in ${lines} it joins`])
      assert.ok(own.includes(must), `${ID} page: "${must}" (research/search-multiple-pdfs/results-pdftotext.csv)`);
    assert.equal(chars + lines, P.filter((r) => r[3] !== r[4]).length, 'every difference with pdftotext named by a rule');
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every|all|best|guarantee[ds]?|safe|safely|perfect|zero requests?|no requests?|nothing is sent|never leaves?|other tools?|competitors?)\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: required facts (Not tested, limits, the comparison with pdftotext), no strong or unbacked words');
  }
  } finally { fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(H, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { pdfSearchChecks, pdfSearchNodeChecks, samples };

if (require.main === module) { // alone: node tests/pdf-search-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await pdfSearchChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('SEARCH MULTIPLE PDFS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('SEARCH MULTIPLE PDFS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
