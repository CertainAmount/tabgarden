// Browser checks for PDF to Text, on the made-up PDFs of research/pdf-to-text/make-samples.mjs (made into a temporary
// folder; the text written on each page in expected.json). Each .txt the page saves is compared byte for byte with the
// text file the same reader gives in Node (tests/pdf-text-node.mjs, whose text tests/pdf-text.mjs compares with the text
// written), the ZIP read with fflate. Called from e2e.cjs (sections pdf-to-text and pdf-to-text-node), or alone on a
// built site: node tests/pdf-text-e2e.cjs [dist]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ID = 'pdf-to-text';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./pdf-text-samples.cjs');

function pdfTextNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pdf-text.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/pdf-text.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function pdfTextChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8')), H = samples(true);
  const node = await import(pathToFileURL(path.join(__dirname, 'pdf-text-node.mjs')).href);
  const { parseRange } = await import(pathToFileURL(path.join(__dirname, '..', 'src/pdf-text.js')).href);
  const { unzipSync } = require('fflate');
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
  const opened = (pg) => until(pg, () => !!document.querySelector('#p2t-ready, #p2t-none, #p2t-scan .cx-err'), 'the files opened');
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files); await opened(pg); };
  const read = async (pg, { pages = '', sep = true, paragraphs = false } = {}) => {
    await pg.fill('#p2t-pages', pages);
    if (sep !== await pg.isChecked('#p2t-sep')) await pg.click('#p2t-sep');
    await pg.selectOption('#p2t-join', paragraphs ? 'paragraphs' : 'lines');
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
    return pg.$eval('#status', (e) => [e.className, e.textContent]);
  };
  const links = (pg) => pg.$$eval('#output a.dl', (x) => x.map((a) => [a.getAttribute('download'), a.href]));
  const txt = async (pg, name) => { const l = await links(pg), h = l.find((x) => x[0] === name); assert.ok(h, `link ${name} in ${l.map((x) => x[0]).join(', ')}`); return blobOf(pg, h[1]); };
  const state = (pg, name) => pg.$eval(`section.p2t-file[aria-label="${name}"] .p2t-state`, (e) => [e.querySelector('strong').textContent, e.textContent]);
  // what the page says (the files' own text, in the boxes, left out: a file may hold " ," or "{x}" as its text)
  const said = async (pg) => (await pg.$eval('#status', (e) => e.textContent)) + ' ' + (await pg.$eval('#output', (e) => { const c = e.cloneNode(true); c.querySelectorAll('pre').forEach((x) => x.remove()); return c.textContent; })) + ' ' + (await pg.$eval('#options', (e) => e.textContent));
  const filled = (t, what) => assert.ok(!/\{\w+\}|undefined|NaN| ,| \.(\s|$)|“”/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const nodeText = async (f, o) => Buffer.from((await node.fileText(D(f), o)).text, 'utf8');

  try { // (the sample folder goes also when a check fails)
  { // every made-up file at once: each file's status, each .txt as the Node reader gives it, the ZIP of them all, no
    // text from the file that does not allow copying, the file names in no address and no request
    const [ctx, pg] = await open();
    const names = Object.keys(EXP).filter((f) => !f.startsWith('heavy/'));
    await choose(pg, names.map(D));
    const before = await pg.$eval('#p2t-scan', (e) => e.textContent);
    filled(before, 'after opening');
    for (const must of ['t09-locked.pdf needs a password to open', 't10-no-copy.pdf opens without a password, but its settings do not allow copying its text', 't13-not-a-pdf.pdf is not a PDF file'])
      assert.ok(before.includes(must), 'after opening: ' + must + ' in ' + before);
    assert.ok(await pg.$('#p2t-scan a[href="/en/unlock-pdf/"]'), 'the Unlock PDF link under a locked file');
    const before0 = reqsOf.get(pg).length;
    const [cls, st] = await read(pg);
    assert.ok(/\bok\b/.test(cls), st);
    filled(await said(pg), 'after reading');
    const STATUS = { read: 'Read', partly: 'Partly read', 'no-text': 'No text (scanned)', locked: 'Locked', 'no-copy': 'Copying not allowed', damaged: 'Could not read' };
    const made = [];
    for (const f of names) {
      const e = EXP[f], [s, line] = await state(pg, f);
      if (STATUS[e.status]) assert.equal(s, STATUS[e.status], `${f}: status (${line})`);
      if (e.status === 'damaged-or-partly') assert.ok(['Could not read', 'Partly read'].includes(s), `${f}: ${s}`);
      const name = f.replace(/\.pdf$/, '.txt'), has = (await links(pg)).some((x) => x[0] === name);
      if (['read', 'partly'].includes(e.status) || (e.status === 'damaged-or-partly' && s === 'Partly read')) {
        const got = await txt(pg, name), want = await nodeText(f);
        assert.ok(got.equals(want), `${f}: the .txt is not the Node reader's text:\n${got.toString('utf8').slice(0, 600)}\n---\n${want.toString('utf8').slice(0, 600)}`);
        made.push([name, got]);
      } else assert.ok(!has, `${f} (${s}): no .txt`);
    }
    // the written text in the .txt (the Node check holds every page; here a few lines of the page itself)
    const t01 = (await txt(pg, 't01-plain.txt')).toString('utf8');
    assert.ok(t01.startsWith('----- Page 1 -----\nPacking list, page one.\n') && t01.includes('\n\n----- Page 2 -----\n'), 't01: page lines: ' + t01.slice(0, 300));
    const t02 = (await txt(pg, 't02-mixed-scan.txt')).toString('utf8');
    for (const p of [4, 7, 8]) assert.ok(t02.includes(`----- Page ${p} -----\n[no text on this page]`), `t02: scanned page ${p} said in the .txt`);
    const t03 = (await txt(pg, 't03-korean.txt')).toString('utf8');
    for (const l of EXP['t03-korean.pdf'].text[0]) assert.ok(t03.includes(l), 't03: Korean line ' + l);
    const t14 = (await txt(pg, 't14-missing-page.txt')).toString('utf8');
    assert.ok(t14.endsWith("\n\n[the file's page list names 3 pages; 1 of them could not be opened and is not in this text]\n"), 't14: the missing page said at the end: ' + t14);
    const [, l14] = await state(pg, 't14-missing-page.pdf');
    assert.ok(l14.includes('names 3 pages, but only 2 could be opened'), 't14 on the page: ' + l14);
    const [, l15] = await state(pg, 't15-long-page.pdf');
    assert.ok(l15.includes('Pages with more than 1,500,000 letters of text, not read (counted from the file before reading): 2.'), 't15: ' + l15);
    const [, l16] = await state(pg, 't16-controls.pdf');
    assert.ok(l16.includes(`${EXP['t16-controls.pdf'].controls} control characters in its text became spaces`), 't16: ' + l16);
    // copying not allowed: no text box, no .txt, nothing of its text on the page
    assert.equal(await pg.$$eval('section.p2t-file[aria-label="t10-no-copy.pdf"] pre', (l) => l.length), 0, 't10: no text box');
    const sec10 = await pg.$eval('section.p2t-file[aria-label="t10-no-copy.pdf"]', (e) => e.textContent);
    assert.ok(!sec10.includes('Packing list'), 't10 section holds none of its text: ' + sec10);
    // the ZIP: the same .txt files, the same bytes
    const zip = unzipSync(new Uint8Array(await txt(pg, 'pdf-text.zip')));
    assert.deepEqual(Object.keys(zip).sort(), made.map((x) => x[0]).sort(), 'the ZIP holds each .txt');
    for (const [n, b] of made) assert.ok(Buffer.from(zip[n]).equals(b), `ZIP ${n}: the bytes of its link`);
    // the box: the text of the file (up to the preview), the result preview the shared checks look for
    const pre = await pg.$eval('section.p2t-file[aria-label="t01-plain.pdf"] [data-result-preview="text"] pre', (e) => e.textContent);
    assert.ok(t01.startsWith(pre.replace(/\n$/, '')), 't01: the box shows the start of its .txt');
    const sum = await pg.$eval('#status', (e) => e.textContent);
    for (const k of ['Read', 'Partly read', 'No text (scanned)', 'Locked', 'Copying not allowed', 'Could not read']) assert.ok(new RegExp(`${k.replace(/[()]/g, '\\$&')} \\d`).test(sum), `summary counts ${k}: ${sum}`);
    // nothing of the files in the address or in a request made from Get text on
    const reqs = reqsOf.get(pg).slice(before0).join('\n');
    let checked = 0;
    for (const x of [...names.map((f) => f.replace(/\.pdf$/, '')), 'Packing list', 'international']) {
      assert.ok(!pg.url().includes(encodeURIComponent(x)) && !pg.url().includes(x), `address holds ${x}`);
      checked++; assert.ok(!reqs.includes(x) && !reqs.includes(encodeURIComponent(x)), `a request holds ${x}: ${reqs}`);
    }
    assert.ok(checked >= 10, `file names and words checked in the requests: ${checked}`);
    assert.equal(new URL(pg.url()).hash + new URL(pg.url()).search, '', 'no hash or query after reading');
    await ctx.close();
    out.push(`${names.length} made-up files at once: each status as written; ${made.length} .txt files byte for byte the Node reader's text, the same in the ZIP; copying not allowed: no text; no file name or text in the address or a request`);
  }
  { // the choices: a page range, no page lines, paragraphs, each as the Node reader with the same choices; a range refused
    const [ctx, pg] = await open();
    await choose(pg, [D('t02-mixed-scan.pdf'), D('t01-plain.pdf')]);
    const range = '2-3, 7, 11-';
    let [cls, st] = await read(pg, { pages: range });
    assert.ok(/\bok\b/.test(cls), st);
    const rg = parseRange(range).ranges;
    assert.ok((await txt(pg, 't02-mixed-scan.txt')).equals(await nodeText('t02-mixed-scan.pdf', { ranges: rg })), 'a page range: as the Node reader');
    assert.ok((await state(pg, 't02-mixed-scan.pdf'))[1].includes('Pages asked for: 2-3, 7, 11-12 (of 12).'), 'the range said');
    assert.ok((await state(pg, 't01-plain.pdf'))[1].includes('Pages asked for: 2-3 (of 3).'), 'the same range on a shorter file');
    [cls, st] = await read(pg, { sep: false, paragraphs: true });
    assert.ok(/\bok\b/.test(cls), st);
    const p01 = await txt(pg, 't01-plain.txt');
    assert.ok(p01.equals(await nodeText('t01-plain.pdf', { sep: false, join: true })), 'paragraphs, no page lines: as the Node reader');
    const want = EXP['t01-plain.pdf'].paragraphs;
    for (const para of want.flat()) assert.ok(p01.toString('utf8').includes(para), 'a paragraph as written: ' + para);
    assert.ok(!p01.toString('utf8').includes('----- Page'), 'no page lines');
    [cls, st] = await read(pg, { pages: '3-x' });
    assert.ok(/\berr\b/.test(cls) && st.includes('The page range “3-x” is not valid.'), 'a range that is not valid: ' + st);
    [cls, st] = await read(pg, { pages: '20-30' });
    assert.ok(/\bok\b/.test(cls), st);
    assert.equal((await state(pg, 't01-plain.pdf'))[0], 'No pages in range', 'a range past the last page');
    await ctx.close();
    out.push('page range, page lines off and paragraphs as the Node reader with the same choices; a range not valid refused with its part; a range past the end: No pages in range');
  }
  { // Copy text: the whole text on the clipboard, as in the .txt
    const [ctx, pg] = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
    await choose(pg, [D('t03-korean.pdf')]);
    await read(pg);
    await pg.click('section.p2t-file[aria-label="t03-korean.pdf"] .p2t-copy');
    await pg.waitForFunction(() => /Copied|did not allow/.test(document.querySelector('.p2t-copied').textContent));
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    assert.equal(clip, (await txt(pg, 't03-korean.txt')).toString('utf8'), 'the clipboard holds the .txt');
    await ctx.close();
    out.push('Copy text: the clipboard holds the .txt');
  }
  { // the reading of a file of 3,000 pages with the tab slowed 4 times (emulation, not load): the page keeps drawing (the
    // longest gap between two frames), the counted line goes up to its total (the shared measure, tests/heavy-e2e.cjs,
    // covers the opening step: the reading starts with Get text)
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf')]);
    await pg.evaluate(() => { window.__lines = []; let last = ''; new MutationObserver(() => { const t = (document.getElementById('p2t-progress') || {}).textContent || ''; if (t && t !== last) { last = t; window.__lines.push(t); } }).observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__gap = 0; let prev = null; const tick = (t) => { if (prev !== null) window.__gap = Math.max(window.__gap, t - prev); prev = t; if (!window.__gapEnd) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
    const cdp = await ctx.newCDPSession(pg); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 600000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const { gap, lines } = await pg.evaluate(() => { window.__gapEnd = true; return { gap: Math.round(window.__gap), lines: window.__lines }; });
    const steps = lines.map((t) => /^Reading: page ([\d,]+) of ([\d,]+) · file/.exec(t)).filter(Boolean).map((m) => [Number(m[1].replace(/,/g, '')), Number(m[2].replace(/,/g, ''))]);
    assert.ok(gap < 1000, `the page drew no frame for ${gap} ms while reading, tab slowed 4 times`);
    assert.ok(new Set(steps.map((x) => x[0])).size >= 3 && steps.every((x, k) => x[1] === 3000 && (k === 0 || x[0] >= steps[k - 1][0])), 'the counted line goes up to one total: ' + steps.slice(0, 5).map((x) => x.join('/')).join(' '));
    assert.deepEqual(steps.at(-1), [3000, 3000], 'the last count shown is the total');
    const t = (await txt(pg, 'h-long-3000.txt')).toString('utf8');
    assert.ok(t.includes('----- Page 3000 -----\nPage 3000 of a long file.\n'), 'the last page in the .txt');
    await ctx.close();
    out.push(`reading of 3,000 pages, tab slowed 4 times: longest frame gap ${gap} ms, ${new Set(steps.map((x) => x[0])).size} counts going up to 3,000`);
  }
  { // Stop during the reading: the pages read stay, with a line saying where it stopped; the file after it Not read
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf'), D('t01-plain.pdf')]);
    const stop = await WAIT.pressWhen(pg, '#p2t-stop', (re) => new RegExp(re).test((document.getElementById('p2t-progress') || {}).textContent || '') && Number(new RegExp(re).exec(document.getElementById('p2t-progress').textContent)[1].replace(/,/g, '')) > 100, '^Reading: page ([\\d,]+) of', { what: 'Stop after 100 pages' });
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const [a, la] = await state(pg, 'h-long-3000.pdf'), [b] = await state(pg, 't01-plain.pdf');
    assert.equal(a, 'Partly read', 'the file under Stop: ' + la);
    assert.equal(b, 'Not read', 'the file after it');
    const t = (await txt(pg, 'h-long-3000.txt')).toString('utf8');
    const m = /\n\n\[stopped at page ([\d,]+) of 3000: the pages after it were not read\]\n$/.exec(t);
    assert.ok(m, 'the .txt ends with the line saying where it stopped: ' + t.slice(-200));
    const p = Number(m[1].replace(/,/g, ''));
    assert.ok(p > 100 && p < 3000 && t.includes(`----- Page ${p} -----\nPage ${p} of a long file.\n`) && !t.includes(`----- Page ${p + 1} -----`), `pages 1 to ${p} kept, none after`);
    assert.ok(la.includes(`Stopped at page ${p.toLocaleString('en-US')} of 3,000`), 'Stop said for the file: ' + la);
    assert.ok((await said(pg)).includes('Stopped after'), 'Stop said');
    await ctx.close();
    out.push(`Stop during the reading: pages 1 to ${p} of 3,000 kept with the line saying where it stopped, the next file Not read`);
  }
  { // While Start's reading runs, Stop is where a pointer can press it (WAIT.onScreen: shown, the element at its middle)
    // and pressed then ends the reading (review 2026-12-11: the results area hidden during a run hid the counted line and Stop with it, and a plain WAIT.pressWhen clicked it in the page all the same)
    const [ctx, pg] = await open();
    await choose(pg, [path.join(H, 'heavy/h-long-3000.pdf')]);
    const stop = await WAIT.pressWhen(pg, '#p2t-stop', WAIT.onScreen, ['#p2t-stop', '#p2t-progress', '^Reading: page (?:[2-9]|\\d{2,}) of'], { what: 'Stop where a pointer can press it, during the run' });
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const [a, la] = await state(pg, 'h-long-3000.pdf');
    assert.equal(a, 'Partly read', 'the file under Stop pressed where a pointer can: ' + la);
    await ctx.close();
    out.push('Start then Stop where a pointer can press it (shown, the element at its middle): the file Partly read');
  }
  { // 1280, 360 and 320 px: no sideways page scroll with the results (long names, long lines of text); axe
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      await choose(pg, [D('t01-plain.pdf'), D('t04-columns.pdf'), D('t03-korean.pdf'), D('t09-locked.pdf'), D('t07-scan.pdf'), D('t06-table.pdf')]);
      assert.equal(await m(), 0, `${w} px after opening`);
      await read(pg);
      assert.equal(await m(), 0, `${w} px with the results`);
      const boxes = await pg.$$eval('#p2t-view pre', (l) => l.map((t) => ({ over: t.scrollWidth - t.clientWidth, tab: t.getAttribute('tabindex'), name: t.getAttribute('aria-label') || '' })));
      assert.ok(boxes.length >= 4 && boxes.every((b) => b.over <= 1 && b.tab === '0' && b.name.startsWith('Text of ')), `${w} px: the text boxes wrap their lines and are named: ${JSON.stringify(boxes)}`);
      if (w === 360) {
        await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${ID} at 360 px with the results: ${v.join(' | ')}`);
        const small = await pg.evaluate(() => [...document.querySelectorAll('#options label, #options input, #options select, #output a.dl, #output button, #p2t-scan a')].filter((e) => e.getClientRects().length).map((e) => [e.id || e.className || e.tagName, e.getBoundingClientRect()]).filter(([, r]) => r.height < 23.5).map(([n, r]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`));
        assert.deepEqual(small, [], `${w} px: targets under 24 px`);
      }
      await ctx.close();
    }
    out.push('1280, 360 and 320 px: no sideways scroll after opening and with the results, the text boxes wrap; axe 0 at 360 px');
  }
  { // page text: what it does and its limits; the measured numbers as the research files have them; no strong words
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'OCR', 'pdftotext', 'Stop', 'Get text', 'Copy text', 'Download .txt', 'Keep the lines of the page', 'Join lines into paragraphs', 'Put a line with the page number above each page', '[no text on this page]', '----- Page 1 -----', '10,000', '200,000', '5,000', '64 MiB', '1,500,000'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const LL = fs.readFileSync(path.join(__dirname, '..', 'research/pdf-to-text/limits.csv'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')), head = LL[0].split(',');
    const L = Object.fromEntries(LL.slice(1).map((l) => { const c = Object.fromEntries(l.split(',').map((v, k) => [head[k], v])); return [c.case, { cpu: Number(c.cpu_ms), rss: Number(c.max_rss_mib) }]; }));
    const sec = (k) => (Math.round(L[k].cpu / 10) / 100).toFixed(2);
    for (const k of ['many-300', 'long-3000', 'pages-10000', 'text-64mib']) for (const must of [`${sec(k)} seconds`, `${L[k].rss.toLocaleString('en-US')} MiB`])
      assert.ok(own.includes(must), `${ID} page: the measure "${must}" of ${k} (research/pdf-to-text/limits.csv) is not on the page`);
    const P = fs.readFileSync(path.join(__dirname, '..', 'research/pdf-to-text/results-pdftotext.csv'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('file,')).map((l) => l.split(','));
    const ours = P.filter((r) => r[3] === '1').length, raw = P.filter((r) => r[4] === '1').length, def = P.filter((r) => r[5] === '1').length;
    const files = new Set(P.map((r) => r[0])).size; // the files of the comparison, counted from the CSV
    for (const must of [`${P.length} pages from ${files} of those files`, `this page on ${ours}`, `-raw on ${raw}`, `own reading order on ${def}`])
      assert.ok(own.includes(must), `${ID} page: "${must}" (research/pdf-to-text/results-pdftotext.csv)`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every|all|best|guarantee[ds]?|safe|safely|perfect|zero requests?|no requests?|nothing is sent|never leaves?|other tools?|competitors?)\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: required facts (Not tested, the button names, the limits, the comparison with pdftotext), no strong or unbacked words');
  }
  } finally { fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(H, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { pdfTextChecks, pdfTextNodeChecks, samples };

if (require.main === module) { // alone: node tests/pdf-text-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await pdfTextChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF TO TEXT E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF TO TEXT E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
