// Browser checks for Word Comments to Excel, on the test documents of research/word-comments-to-excel/make_samples.py
// (made into a temporary folder). Each saved copy is judged by research/word-comments-to-excel/check.py (a separate
// reader on Python's zipfile and ElementTree), not by the site's code.
// Called from e2e.cjs (wordCommentsChecks), or alone on a built site: node tests/word-comments-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/word-comments-to-excel');
const REFUSE = { empty: /is empty \(0 bytes\)/, other: /a \.docx is a ZIP package, and this file is not one/, doc: /older Word format \(\.doc\), which this page does not read/, encrypted: /protected with a password/, dtd: /holds a document type declaration/, xlsx: /is an Excel workbook, not a Word document/, 'too-big': /larger than this page reads/, 'too-deep': /nested more than 256 levels deep/, 'not-word': /a ZIP file without a Word document in it/ };

function samples(big) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wc-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir, ...(big ? ['--big', String(big)] : [])], { stdio: 'ignore' });
  return dir;
}

async function wordCommentsChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(20000), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wc-out-'));
  const URL_ = `${base}/en/word-comments-to-excel/`;
  const out = [];
  const check = (srcs, copy, { view = 'flat', hide = false } = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, ...(hide ? ['--hide'] : []), ...srcs], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`word-comments-to-excel: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`word-comments-to-excel: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push('word-comments-to-excel: a dialog opened: ' + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('word-comments-to-excel: ', 120000); // tests/wait.cjs
  const listText = (pg) => pg.$eval('#wc-list', (e) => e.textContent);
  const ready = (pg) => until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#wc-list .cx-table') || !!document.querySelector('#wc-list .cx-err'), 'the preview');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const preview = (pg) => pg.evaluate(() => { const t = document.querySelector('#wc-list .cx-table table'); return { head: [...t.querySelectorAll('thead th')].map((e) => e.textContent), rows: t.querySelectorAll('tbody tr').length, caption: t.querySelector('caption').textContent, first: [...t.querySelectorAll('tbody tr:first-child td')].map((e) => e.textContent) }; });
  const changed = (pg) => pg.waitForTimeout(30);
  const D = (f) => path.join(DEV, f);

  { // every test file with the defaults (.xlsx, document order); preview = the copy's columns and first rows; refusals in words; 0 requests
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, none = 0, rows = 0;
    for (const [f, x] of Object.entries(EXP).filter(([f]) => !f.startsWith('big-'))) {
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await pg.setInputFiles('#file', D(f)); await ready(pg);
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen: ' + await pg.$eval('#options', (e) => e.textContent));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      if (!x.comments) {
        assert.ok(/This document has (no comments|a comments part, but no comments in it)\./.test(await listText(pg)), f + ': no comments said: ' + await listText(pg));
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && st.includes('No comments in ' + f), `${f}: ${st}`); none++; continue;
      }
      const pv = await preview(pg);
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.docx$/, '-comments.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const c = check([D(f)], await saved(pg, name));
      assert.ok(c.same && c.hyperlinks === 0 && c.formulas === 0 && c.cell_kinds.other === 0, `${f}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header, f + ': preview headings = the copy\'s');
      assert.equal(pv.rows, Math.min(50, c.rows_copy), f + ': preview rows');
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      rows += c.rows_copy; copies++;
    }
    await ctx.close();
    out.push(`${copies} documents as .xlsx with the defaults: ${rows} rows, the same as check.py, 0 hyperlinks, 0 formulas, preview headings = copy; ${none} without comments said in words; ${refused} refused in words; 0 requests`);
  }
  { // other choices: CSV with and without BOM, replies under their comment, resolved left out; several files
    const [ctx, pg] = await open(); let k = 0;
    const cases = [
      [['c01-thread-headings.docx'], { out: 'csv', view: 'thread' }, '.csv'],
      [['c01-thread-headings.docx'], { hide: true }, '.xlsx'],
      [['c04-ranges-stories.docx'], { out: 'csv', bom: false }, '.csv'],
      [['c01-thread-headings.docx', 'c04-ranges-stories.docx', 'c05-odd-values.docx'], { view: 'thread', hide: true }, '.xlsx'],
    ];
    for (const [fs_, o, suffix] of cases) {
      await choose(pg, fs_.map(D));
      if (o.out) await pg.selectOption('#wc-out', o.out);
      if (o.view) await pg.selectOption('#wc-view', o.view);
      if (o.hide) await pg.check('#wc-hide');
      if (o.bom === false) await pg.uncheck('#wc-bom');
      await changed(pg);
      const pv = await preview(pg);
      const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), fs_ + ' ' + st);
      const name = fs_.length > 1 ? 'word-comments' + suffix : fs_[0].replace(/\.docx$/, '-comments' + suffix);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], 'name ' + name);
      const c = check(fs_.map(D), await saved(pg, 'k' + k++ + suffix), { view: o.view || 'flat', hide: !!o.hide });
      assert.ok(c.same, `${fs_} ${JSON.stringify(o)}: ${JSON.stringify(c).slice(0, 1500)}`);
      assert.deepEqual(pv.head, c.header, `${fs_} ${JSON.stringify(o)}: preview follows the choices`);
      if (suffix === '.csv') assert.equal(c.bom, o.bom !== false, 'BOM as chosen');
      if (fs_.length > 1) assert.equal(c.header[0], 'File', 'File column first');
    }
    await ctx.close(); out.push(`${k} copies with other choices (CSV with/without BOM, replies under their comment, resolved left out, three files in one table with File first): same as check.py, preview follows the choices`);
  }
  { // what is said: page notes at the top, odd values, markup as text, hostile file name, other types skipped, axe
    const [ctx, pg] = await open();
    await choose(pg, D('c01-thread-headings.docx'));
    assert.equal(await pg.$('#wc-pages'), null, 'c01: Word\'s count agrees, no page note before the table');
    assert.equal(await pg.$eval('#wc-summary', (e) => e.textContent), 'c01-thread-headings.docx: 5 comments and replies (1 reply), 2 resolved, 3 not resolved, by 3 authors.', 'summary');
    let pv = await preview(pg), t;
    assert.deepEqual(pv.head, ['No.', 'Page (as last saved, estimated)', 'Author', 'Initials', 'Date (as stored)', 'Date (UTC)', 'Comment', 'Commented text', 'Heading path', 'Reply to (No.)', 'Level', 'Resolved', 'Paragraph', 'Where', 'Notes'], 'column order: page, author, date, comment, passage, heading, reply, resolved, paragraph');
    let [cls, st] = await start(pg);
    assert.ok(st.includes('Page is where the comment was when Word last saved the file'), 'what Page means is said after saving: ' + st);
    await choose(pg, D('c02-no-marks.docx'));
    assert.ok((await pg.$eval('#wc-list', (e) => e.firstElementChild.id)) === 'wc-pages' && (await pg.$eval('#wc-pages', (e) => e.textContent)).startsWith('Page is empty: this file holds no page marks'), 'c02: the empty Page said first');
    await choose(pg, D('c03-marks-mismatch.docx'));
    assert.equal(await pg.$eval('#wc-pages', (e) => e.textContent), 'Page is empty: counting the page marks and breaks gives 4 pages, but the file says Word counted 6, so the estimate cannot be trusted and is not used. The saved copy says the same in Notes.', 'c03 page note');
    { const p = await preview(pg); const col = p.head.indexOf('Page (as last saved, estimated)'); const rows = await pg.$$eval('#wc-list tbody tr', (l) => l.map((r) => [...r.querySelectorAll('td')].map((d) => d.textContent)));
      assert.ok(rows.every((r) => r[col] === '' && r[r.length - 1].startsWith('Page left empty: the page marks and breaks give 4 pages, Word stored 6')), 'c03: Page empty and Notes says why on every row'); }
    // a file whose count agrees and one whose count does not, in one table: Page only for the first, Notes names the second
    await choose(pg, [D('c01-thread-headings.docx'), D('c03-marks-mismatch.docx')]);
    assert.ok((await pg.$eval('#wc-pages', (e) => e.textContent)).startsWith('c03-marks-mismatch.docx: Page is empty'), 'two files: the note names the file');
    [cls, st] = await start(pg);
    { const c = check([D('c01-thread-headings.docx'), D('c03-marks-mismatch.docx')], await saved(pg, 'mixed.xlsx'));
      assert.ok(c.same, 'mixed: ' + JSON.stringify(c).slice(0, 1200)); }
    await choose(pg, D('c09-review-fixes.docx'));
    t = await listText(pg);
    for (const must of ['Page is empty: counting the page marks and breaks gives 3 pages, but the file says Word counted 1', 'Comments the file marks as placeholders (intelligentPlaceholder), kept and noted: 1.', 'Comments holding pictures or objects, shown as [picture] or [object]: 1.', 'Comments with symbol characters, which are left out: 1.'])
      assert.ok(t.includes(must), 'c09 notes: missing ' + must + ' in ' + t);
    const c9cells = await pg.$$eval('#wc-list td', (l) => l.map((e) => e.textContent));
    assert.ok(c9cells.includes('Numbered heading > Sub by style id') && !c9cells.some((x) => x.includes('• Numbered')), 'c09: heading path without a list mark, built-in heading style by id');
    await choose(pg, D('c04-ranges-stories.docx'));
    t = await listText(pg);
    for (const must of ['Comments marked at one point, with no passage (Commented text empty): 1.', 'Comments whose passage held deleted text from tracked changes: 2.', 'Comments whose passage holds inserted text from tracked changes, kept in Commented text: 1.', 'Comments in headers, footers, footnotes, endnotes or text boxes, with Page and Paragraph empty: 3.'])
      assert.ok(t.includes(must), 'c04 notes: missing ' + must + ' in ' + t);
    await choose(pg, D('c05-odd-values.docx'));
    t = await listText(pg);
    for (const must of ['Page is empty', 'Comments not anchored anywhere in the document (kept, at the end, with Where empty): 1.', 'Comments that share their id with another comment in the file: 2.', 'Comments with no author name in the file: 1.', 'Replies to a comment that is not in the file (Reply to empty): 1.', 'Replies that pointed at each other in a loop; the first of each loop is listed as a comment of its own: 1.', 'Dates that could not be read, kept as written: 1.', 'Marks in the document for comments that are not in the file (left out): 1.', 'Cells longer than the 32,767 characters an Excel cell holds, cut short in the .xlsx: 1 (row 10).'])
      assert.ok(t.includes(must), 'c05 notes: missing ' + must + ' in ' + t);
    const cells = await pg.$$eval('#wc-list td', (l) => l.map((e) => e.textContent));
    assert.ok(cells.includes('<img src=x onerror=alert(1)>') && cells.includes('<script>alert(1)</script> & "quotes"') && cells.includes('<b>bold</b>'), 'markup shown as text');
    assert.equal(await pg.$$eval('#options img, #options script, #options b', (l) => l.length), 0, 'no element made from a value');
    await pg.selectOption('#wc-out', 'csv'); await changed(pg);
    [cls, st] = await start(pg);
    const said = st + ' ' + await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/\bok\b/.test(cls) && /2 cells start with =, \+, - or @/.test(said), 'formula note after CSV: ' + said);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: fs.readFileSync(D('c01-thread-headings.docx')) }]);
    await ready(pg);
    assert.equal(await pg.$$eval('#options img, #output img, #filelist img', (l) => l.length), 0, 'no element from the file name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a Word document by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await choose(pg, D('c01-thread-headings.docx')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} word-comments-to-excel with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('page notes first (marks missing, count differs from Word\'s), what Page means said after saving; notes for one-point marks, tracked changes, other stories, anchored nowhere, duplicate ids, empty author, missing parent, reply loop, unreadable date, orphan marks, long cell; formula note; markup and file name as text, no dialog; other types skipped; axe 0 light/dark');
  }
  { // 20,000 comments: preview of 50 rows, the copy holds all
    const [ctx, pg] = await open();
    const src = D('big-20000.docx');
    const t0 = Date.now(); await choose(pg, src); const tp = Date.now() - t0;
    const pv = await preview(pg);
    assert.equal(pv.rows, 50, 'big: 50 rows in the preview'); assert.ok(pv.caption.includes('Rows 1 to 50 of 20,000'), pv.caption);
    const t1 = Date.now(); const [cls, st] = await start(pg); const ts = Date.now() - t1;
    assert.ok(/\bok\b/.test(cls), st);
    const c = check([src], await saved(pg, 'big.xlsx'));
    assert.ok(c.same && c.rows_copy === 20000, 'big: ' + JSON.stringify(c).slice(0, 500));
    await ctx.close(); out.push(`20,000 comments (${(fs.statSync(src).size / 1048576).toFixed(1)} MiB): preview in ${tp} ms, .xlsx in ${ts} ms, all rows the same as check.py`);
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([D('c01-thread-headings.docx')]);
    await ready(pg);
    const seen = []; tabs = 0;
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 40 && ['wc-out', 'wc-view', 'wc-hide', 'wc-bom'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, the four choices, Start, download');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the preview and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('c05-odd-values.docx'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      if (w < 1000) assert.ok(await pg.$eval('#wc-scroll', (e) => !e.hidden && /scroll it sideways to see all 13 columns/.test(e.textContent)), `${w} px: the sideways-scroll line is shown`);
      assert.equal(await pg.$eval('#wc-scroll', (e) => !e.hidden), await pg.$eval('#wc-list .cx-table', (e) => e.scrollWidth > e.clientWidth + 1), `${w} px: the line is shown exactly when the table is wider than its box`);
      // a closed select is not cut: each option's text (measured in the select's font) plus its padding and the arrow
      // (20 px) fits inside the select (as tests/pdf-comments-e2e.cjs)
      const cut = await pg.$$eval('#options select', (l) => { const c = document.createElement('canvas').getContext('2d'); const out = []; for (const s of l) { const cs = getComputedStyle(s); c.font = cs.font; for (const o of s.options) { const need = c.measureText(o.text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 20; if (need > s.clientWidth) out.push(`${s.id}: ${o.text} (${Math.round(need)} > ${s.clientWidth})`); } } return out; });
      assert.deepEqual(cut, [], `${w} px: selects shown whole: ${cut.join("; ")}`);
      assert.ok((await pg.$$eval('#options select', (l) => l.length)) >= 2, `${w} px: the Save as and Replies choices were measured`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the preview and the result; the table scrolls in its box and says so when wider (always at 360 and 320); each closed select shows its options whole (canvas measureText)');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">It reads .docx files (and .docm, .dotx, .dotm), not the older .doc. Page numbers are an estimate from what Word saved, and only when the file holds it.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'lastRenderedPageBreak', '61 of 88', '59 of 103', '61 of the 103', '18 of the 103', 'not tested with Microsoft Word', 'Line numbers', 'macro', '32,767', 'ElementTree'])
      assert.ok(own.includes(must), `word-comments-to-excel page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|perfect|clean|exact page|accurate page)\b/i;
    assert.ok(!banned.test(own), 'word-comments-to-excel page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    assert.ok(!/with page numbers/i.test(html.match(/<title>[\s\S]*?<\/title>/)[0] + (html.match(/<h1[^>]*>[\s\S]*?<\/h1>/) || [''])[0] + (html.match(/<meta name="description"[^>]*>/) || [''])[0]), 'title, heading and description do not promise page numbers');
    out.push('page: limit line, required facts (marks, the measured agreement, untested with Word, line numbers), no banned words, no page-number promise in title, heading or description');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('word-comments-to-excel: ' + out.join('; '));
}
module.exports = { wordCommentsChecks, samples };

if (require.main === module) { // alone: node tests/word-comments-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await wordCommentsChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('WORD COMMENTS E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('WORD COMMENTS E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
