// Browser checks for WhatsApp Chat to Excel, on the made-up exports of research/whatsapp-chat-to-excel/make_samples.mjs
// (made into a temporary folder). Each saved copy is judged by research/whatsapp-chat-to-excel/check.py (a second reader
// in Python; zipfile, ElementTree, csv; nothing shared with the page). Called from e2e.cjs (sections
// whatsapp-chat-to-excel and whatsapp-chat-to-excel-node), or alone on a built site: node tests/wa-chat-e2e.cjs [dist]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/whatsapp-chat-to-excel');
const ID = 'whatsapp-chat-to-excel';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./wa-chat-samples.cjs');

function waChatNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'wa-chat.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/wa-chat.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function waChatChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wachat-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), H = (f) => path.join(DEV, 'heavy', f);
  const check = (src, copy, order) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--order', order, src], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    // the file pickers, queued by one listener set before the page loads (a wait set right before a press can miss it)
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pg.nextPicker = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true });
  const ready = (pg) => until(pg, () => !!document.querySelector('#wh-error') || !!document.querySelector('#wh-table'), 'the preview');
  const choose = async (pg, file) => { await pg.setInputFiles('#file', file); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const names = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download')));
  const table = (pg) => pg.evaluate(() => { const t = document.querySelector('#wh-table table'); return t ? { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), caption: t.querySelector('caption').textContent, cells: [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((e) => e.textContent)) } : null; });
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const stamp = (pg) => pg.$eval('#status', (e) => e.textContent + ' ' + document.querySelector('#output').textContent);

  { // c01: preview, notes, .xlsx the same as check.py; no request but the page's own while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, D('c01-brackets-dmy.txt'));
    const t = await table(pg), o = await optsText(pg);
    assert.deepEqual(t.head, ['Date', 'Time', 'Sender', 'Message', 'Kind', 'Attachment', 'Line'], 'columns');
    assert.equal(t.cells.length, 15, 'all 15 messages shown');
    assert.deepEqual(t.cells[1].slice(0, 4), ['2024-01-03', '09:00:05', 'Ann', 'Hello all 👋'], 'a row: ' + JSON.stringify(t.cells[1]));
    assert.ok(t.cells.some((r) => r[3] === '<b>not markup</b> & "quotes"') && t.cells.some((r) => r[3] === '=SUM(A1:A3)'), 'markup and a formula as text');
    assert.equal(await pg.$$eval('#options b, #options script, #options img', (l) => l.length), 0, 'no element made from a value');
    assert.ok(t.cells.some((r) => r[2] === 'Dr:Bo') && t.cells.some((r) => r[2] === 'Ann - Work') && t.cells.some((r) => r[5] === '00000012-PHOTO-2024-01-15-07-07-00.jpg'), 'names with : and -, an attachment');
    for (const must of ['c01-brackets-dmy.txt: 15 messages from 5 senders; 1 line without a sender; dated 2024-01-03 09:00 to 2024-02-29 00:00.', 'date and time in square brackets, “/” between the date’s numbers, a 4-digit year last, a 24-hour clock with seconds', 'Dates read day first, then month (31/12): some first numbers are over 12', 'Messages longer than the 32,767 characters of an Excel cell, cut there: 1.', 'Lines that start with a date and time in another form, read as part of the message before them (such as a message pasted into another): 1.', 'Messages that name an attached file'])
      assert.ok(o.includes(must), 'c01: missing ' + must + ' in ' + o.slice(0, 2000));
    assert.equal(await pg.$('#wh-order-box'), null, 'no question when the numbers settle the order');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    assert.deepEqual(await names(pg), ['c01-brackets-dmy.xlsx'], 'the copy’s name');
    const c = check(D('c01-brackets-dmy.txt'), await saved(pg, 'c01.xlsx'), 'dmy');
    assert.ok(c.same && c.formulas === 0 && c.hyperlinks === 0 && c.cell_kinds.other === 0 && c.cell_kinds.date === 15 && c.cell_kinds.time === 15, JSON.stringify(c).slice(0, 1500));
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    const s = await stamp(pg);
    for (const must of ['15 messages on the Messages sheet, dates read day first', 'the file holds no time zone', 'share it with care']) assert.ok(s.includes(must), 'after saving: ' + must + ' in ' + s.slice(0, 1200));
    await ctx.close();
    out.push('c01 (brackets, d/m/yyyy, LRM marks, a 40,000-character message, a pasted line of another form, names with : and -): preview of 15 rows, form and order said, notes said; .xlsx the same as check.py in every cell, 15 date and 15 time cells, 0 formulas, 0 links; no request but the page’s own files');
  }
  { // the export .zip, a CSV, UTF-16, ISO dates; each the same as check.py
    const [ctx, pg] = await open(); let k = 0;
    for (const [f, outKind, order, name] of [['c08-export.zip', 'xlsx', 'dmy', 'c08-export.xlsx'], ['c02-dash-mdy-12h.txt', 'csv', 'mdy', 'c02-dash-mdy-12h.csv'], ['c07-utf16.txt', 'xlsx', 'dmy', 'c07-utf16.xlsx'], ['c05-iso.txt', 'csv', 'ymd', 'c05-iso.csv'], ['c06-bom-crlf.txt', 'csv', 'dmy', 'c06-bom-crlf.csv']]) {
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await choose(pg, D(f));
      if (outKind === 'csv') await pg.selectOption('#wh-out', 'csv');
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
      assert.deepEqual(await names(pg), [name], f + ': name');
      const c = check(D(f), await saved(pg, `k${k++}-${name}`), order);
      assert.ok(c.same, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      if (outKind === 'csv') assert.equal(c.bom, true, f + ': BOM');
      if (f === 'c08-export.zip') assert.ok((await optsText(pg)).includes('Read _chat.txt from the .zip; its 2 other files'), 'zip: said');
      if (f === 'c06-bom-crlf.txt') { assert.ok((await text(pg, '#wh-loose')).includes('line 1: A note written before the chat'), 'the line before the first message, shown'); assert.ok((await stamp(pg)).includes('Lines before the first message, not in it (the .xlsx lists them on its Summary sheet): 1.'), 'CSV: said what it leaves out'); }
      if (f === 'c02-dash-mdy-12h.txt') assert.ok(!(await stamp(pg)).includes('cells start with'), 'c02 CSV: no formula-like cell');
    }
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await choose(pg, D('c01-brackets-dmy.txt')); await pg.selectOption('#wh-out', 'csv'); await start(pg);
    assert.ok(/[0-9]+ cells start with =, \+, - or @/.test(await stamp(pg)), 'formula count after CSV: ' + (await stamp(pg)).slice(0, 600));
    await ctx.close();
    out.push(`${k} more copies (the export .zip, CSV of m/d/yy 12-hour with a narrow no-break space, UTF-16, ISO dates, BOM with CR LF and a line before the first message): the same as check.py; formula-like cells of a CSV counted`);
  }
  { // each note once where the result is shown (src/common.js run): up to three in the status line, the rest, and only the
    // rest, in the list under the result; none left out. Until 2026-12-16 the list held every note when there were more
    // than three, so the first three were on the page twice (c06: four notes, most of a 360 px screen).
    const { COPY_SAYS } = await import(require('url').pathToFileURL(path.join(ROOT, 'src/wa-chat-sheet.js')).href);
    const [ctx, pg] = await open();
    const area = () => pg.evaluate(() => document.getElementById('status').textContent + '\n' + document.getElementById('output').textContent);
    const times = (hay, s) => hay.split(s).length - 1;
    const said = [];
    // c06 (xlsx): four notes, its line before the first message and the three every copy says; c03: the three alone
    for (const [f, extra, again] of [['c06-bom-crlf.txt', ['Lines with text before the first message, which belong to no message and are not rows of the table: 1.'], true], ['c03-ask-dmy.txt', [], false]]) {
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await choose(pg, D(f));
      const q = await pg.$('#wh-order-dmy'); if (q && await q.isVisible()) await pg.check('#wh-order-dmy');
      const want = [...extra, ...COPY_SAYS];
      for (const run of again ? [1, 2] : [1]) {
        const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), `${f}: ` + st);
        assert.ok(st.startsWith(run === 1 ? 'Done. Please note: ' : `Done again (run ${run}). Please note: `), `${f} run ${run}: ` + st.slice(0, 300));
        const a = await area(), listed = await pg.$$eval('#output ul.notes li', (l) => l.map((x) => x.textContent));
        const more = st.match(/\(\+(\d+) more, listed below\)/);
        assert.equal(listed.length, more ? +more[1] : 0, `${f} run ${run}: the list holds the notes the status line counts as more: ` + st.slice(0, 600) + ' | ' + listed.join(' | '));
        assert.equal(await pg.$$eval('#output ul.notes', (l) => l.length), want.length > 3 ? 1 : 0, `${f} run ${run}: a list only when there are more than three notes`);
        for (const s of want) assert.equal(times(a, s), 1, `${f} run ${run}: said once in the status line and the result, not left out: ${s} | ` + a.slice(0, 2500));
        for (const s of listed) assert.ok(times(a, s) === 1 && !st.includes(s), `${f} run ${run}: a listed note is not in the status line too: ${s}`);
        assert.equal(listed.length + Math.min(3, want.length), want.length, `${f} run ${run}: three in the status line and the rest listed`);
      }
      said.push(`${f} ${want.length}`);
    }
    // a new file takes the notes of the one before away; its own notes come with its own result
    await choose(pg, D('c06-bom-crlf.txt'));
    assert.equal(await pg.$$eval('#output ul.notes li', (l) => l.length), 0, 'a new file: the notes of the one before gone');
    await ctx.close();
    out.push(`notes said once each where the result is shown (${said.join(', ')} notes): the first three in the status line, the rest only in the list, none left out; the same on a second run`);
  }
  { // asked: no order picked, no dates in the preview, Start says to choose; the estimate said; a choice fills the dates
    const [ctx, pg] = await open();
    await choose(pg, D('c03-ask-dmy.txt'));
    assert.equal(await pg.$$eval('#wh-order-box input:checked', (l) => l.length), 0, 'no order picked for the person');
    const ask = await text(pg, '#wh-ask');
    assert.ok(ask.includes('no number in them is over 12') && ask.includes('Estimate: day first. Messages dated before the message above them: 0 read day first, 1 read month first.'), 'the question and its estimate: ' + ask);
    let t = await table(pg);
    assert.ok(t.cells.every((r) => r[0] === '') && (await text(pg, '#wh-nodates')).includes('Dates appear here once the order of day and month is chosen'), 'no date before the order is chosen');
    assert.ok((await text(pg, '#wh-summary')).includes('the dates are read once you choose the order'), 'no span before the order');
    let [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('Choose which number of the date is the day'), 'Start before the order: ' + st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'nothing saved');
    await pg.check('#wh-order-mdy');
    t = await table(pg);
    assert.equal(t.cells[0][0], '2024-01-02', 'month first: 01.02.2024 is January 2');
    assert.equal(await pg.$('#wh-nodates'), null, 'the line about dates goes once the order is chosen');
    await pg.check('#wh-order-dmy');
    t = await table(pg);
    assert.equal(t.cells[0][0], '2024-02-01', 'day first: 01.02.2024 is February 1');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const c = check(D('c03-ask-dmy.txt'), await saved(pg, 'c03.xlsx'), 'dmy');
    assert.ok(c.same, JSON.stringify(c).slice(0, 1200));
    assert.ok((await stamp(pg)).includes('dates read day first'), 'the order said after saving');
    await choose(pg, D('r04-neither.txt'));
    const ask4 = await text(pg, '#wh-ask');
    assert.ok(ask4.includes('Messages whose date is no calendar date: 1 read day first, 2 read month first.') && ask4.includes('Estimate: day first, which leaves fewer dates'), 'neither order: ' + ask4);
    await pg.check('#wh-order-dmy');
    assert.ok((await text(pg, '#wh-first')).includes('Messages whose date is no calendar date in the chosen order, with an empty Date cell: 1.'), 'the empty date said before saving');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.ok((await stamp(pg)).includes('with an empty Date cell: 1.'), 'and after saving');
    assert.ok(check(D('r04-neither.txt'), await saved(pg, 'r04.xlsx'), 'dmy').same, 'r04 the same as check.py');
    await ctx.close();
    out.push('asked (every number 12 or under; and dates that fit neither order): none picked for the person, no dates and no span until picked, Start refused with the question, the estimate said with its counts; each choice fills the dates; saved the same as check.py');
  }
  { // a new file does not take the state of the one before: its order, its result, a refusal, a stopped reading
    const [ctx, pg] = await open();
    await choose(pg, D('c04-ask-mdy.txt')); await pg.check('#wh-order-mdy');
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 1, 'A: its copy');
    await pg.setInputFiles('#file', D('c03-ask-dmy.txt'));
    assert.equal(await pg.$$eval('#output a.dl, #output .notes', (l) => l.length), 0, 'B chosen: the link and notes of A gone at once');
    await ready(pg);
    assert.equal(await pg.$$eval('#wh-order-box input:checked', (l) => l.length), 0, 'B: no order taken from A');
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('Choose which number of the date is the day'), 'B: Start does not use A’s order: ' + st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'B: no copy (and not A’s)');
    await choose(pg, D('r02-not-chat.txt'));
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('No line of r02-not-chat.txt starts with a date and a time'), 'a refused file after A: ' + st);
    await choose(pg, D('r01-empty.txt'));
    [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && st.includes('r01-empty.txt is empty (0 bytes).'), 'an empty file after A: ' + st);
    await choose(pg, D('c04-ask-mdy.txt'));
    assert.equal(await pg.$$eval('#wh-order-box input:checked', (l) => l.length), 0, 'A again: asked again (its earlier answer belonged to the earlier choice)');
    // Stop while the next file is read: the stop sentence, then Start reads that file again and saves its copy
    const stop = await WAIT.pressWhen(pg, '#wh-stop', WAIT.phaseText, ['#wh-progress', 'Reading '], { what: 'Stop while the big chat is read' });
    await pg.setInputFiles('#file', H('h-big.txt'));
    await stop.done();
    await until(pg, () => !!document.querySelector('#wh-error'), 'the stop sentence');
    assert.ok((await text(pg, '#wh-error')).startsWith('Reading stopped.'), 'stopped: said');
    assert.equal(await pg.$('#wh-table'), null, 'no table of the stopped file');
    [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), 'Start after Stop reads the file again: ' + st);
    assert.deepEqual(await names(pg), ['h-big.xlsx'], 'the copy is of the stopped file');
    // another file chosen while a copy is written: the new file's view, not "Saving stopped"
    await choose(pg, H('h-big.txt'));
    const other = await WAIT.actWhen(pg, { files: '#file', list: [WAIT.fileOf(D('c05-iso.txt'), 'text/plain')] }, WAIT.phaseText, ['#wh-progress', '^Saving'], { ms: 120000, what: 'another file while saving' });
    await pg.click('#run');
    await other.done();
    await until(pg, () => !!document.querySelector('#wh-table') && !document.querySelector('#run').disabled, 'the new file and Start again');
    const after = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    assert.ok(!/\berr\b/.test(after[0]) && !/Saving stopped/.test(after[1]), 'after changing the file while saving: ' + after.join(' | '));
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no copy of the file left');
    assert.ok((await text(pg, '#wh-summary')).startsWith('c05-iso.txt:'), 'the new file is shown');
    await ctx.close();
    out.push(`a new file starts clean: after A (order picked, saved) B asks again and Start refuses; a refused file and an empty file after A say their own sentence and save nothing; A chosen again asks again; Stop while the next file is read says so, and Start then reads that file again and saves its copy; choosing B takes the link and notes of A away at once; a file chosen while a copy is written shows that file, not the stop sentence`);
  }
  { // other files: refused in words, and the next opens in the same tab; a hostile name
    const [ctx, pg] = await open();
    await choose(pg, D('r03-no-text.zip'));
    assert.ok((await text(pg, '#wh-error')).includes('r03-no-text.zip is a .zip without a .txt file in it'), 'zip without text');
    await choose(pg, D('c05-iso.txt'));
    assert.ok(await pg.$('#wh-table'), 'the next file opens after a refused one');
    await choose(pg, D('c10-cp1252.txt'));
    assert.ok((await text(pg, '#wh-first')).includes('Characters shown as “�” because the bytes are not valid UTF-8 (or UTF-16), or because the file holds that character itself: 2.'), 'a file not in UTF-8: said');
    await choose(pg, D('z2-two-txt.zip'));
    assert.ok((await optsText(pg)).includes('Read WhatsApp Chat - Ann/_CHAT.txt from the .zip'), 'of two .txt files, _CHAT.txt read: ' + (await optsText(pg)).slice(0, 600));
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.txt', mimeType: 'text/plain', buffer: fs.readFileSync(D('c05-iso.txt')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a \.txt or \.zip file by its name or type: photo\.jpg/.test(await text(pg, '#status')), 'other types skipped in words');
    await choose(pg, [D('c01-brackets-dmy.txt')]); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [f, scheme] of [['c01-brackets-dmy.txt', 'light'], ['c03-ask-dmy.txt', 'dark']]) {
      if (f !== 'c01-brackets-dmy.txt') await choose(pg, D(f));
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} (${f}): ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('a .zip without a .txt refused in words, the next file opens; a Windows-1252 file said (2 characters); of two .txt files in a .zip, _CHAT.txt read; hostile file name; other types skipped; axe 0 (light with a result, dark with the question)');
  }
  { // keyboard only: the picker, the question (arrows), Save as, Start, the download
    const [ctx, pg] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pg.nextPicker()).setFiles([D('c03-ask-dmy.txt')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) {
      await pg.keyboard.press('Tab'); const id = await pg.evaluate(() => document.activeElement.id); seen.push(id);
      if (id === 'wh-order-dmy') await pg.keyboard.press('Space');
    }
    assert.ok(tabs < 40 && seen.includes('wh-order-dmy') && seen.includes('wh-out'), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the question, Save as, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the question, the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('c03-ask-dmy.txt'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the question and the preview`);
      const wide = await pg.$eval('#wh-table', (e) => e.scrollWidth > e.clientWidth + 1);
      assert.equal(await pg.$eval('#wh-scroll', (e) => !e.hidden), wide, `${w} px: the sideways-scroll line is shown exactly when the table is wider than its box`);
      if (w < 1000) assert.ok(wide, `${w} px: the table is wider than the screen`);
      if (w < 1000) await pg.tap('#wh-order-dmy'); else await pg.click('#wh-order-dmy');
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the question, the preview and the result; the table scrolls in its box and says so when wider');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Reads a chat exported as text from WhatsApp, not a backup (msgstore.db or .crypt files). Pictures and other attached files are named, not copied.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'not affiliated with WhatsApp', 'Not tested', 'no time zone', '2,000,000', '10,000', 'Stop', 'day first', 'month first', 'Estimate', 'share it with care', 'read in this tab and not sent'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|zero requests?|no requests?)\b/i;
    assert.ok(!banned.test(own), `${ID} page: claim not backed by the tests: ` + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts (not tested on an export made by WhatsApp, no time zone, limits, the question and its estimate, privacy sentences), no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { waChatChecks, waChatNodeChecks, samples };

if (require.main === module) { // alone: node tests/wa-chat-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await waChatChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('WA CHAT E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('WA CHAT E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
