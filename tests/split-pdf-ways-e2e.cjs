// Browser checks of Split PDF's ways to split (called from e2e.cjs, section split-pdf-ways). What each way makes of a file
// is checked in Node by tests/split-pdf-ways.mjs and tests/split-pdf-kinds.mjs; here the page:
// - "How to split": the arrow keys go through the four ways, and only the chosen one's fields are shown and answer;
// - every few pages and by bookmarks: the plan line and "File k" under the pages before Start, the names and the pages of
//   the files made (Poppler), a number that is none, a PDF without bookmarks said before and after Start;
// - what the new files do not hold: listed under the results from a file that has everything, and no list for a plain one;
// - the four rules for heavy files on 2,000 pages, each its own file: the frame gap while it works, the counted line going
//   up to the end, Stop (the worker ended, nothing saved) and then the next run, another file chosen while it works; a file
//   over the size limit said with the limit before it is read;
// - 360 and 320 px: the counted line and Stop on the screen in every frame of a run, below the pages of a long PDF;
// - 360 px without sideways scroll in every way, axe light and dark.
// Console errors and requests to other hosts go to e2e.cjs's lists.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const WAIT = require('./wait.cjs');
const WAYS = ['pages', 'every', 'marks', 'size'];

async function splitWaysChecks({ browser, base, results, external, errors, axeJs, FIX }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ways-e2e-')), said = [];
  const { everything } = await import(pathToFileURL(path.join(__dirname, 'split-pdf-ways.mjs')).href);
  const L = await import(pathToFileURL(path.join(__dirname, '../node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
  const book = path.join(tmp, 'book.pdf'), long = path.join(tmp, 'long.pdf'), three = path.join(FIX, 'three.pdf');
  fs.writeFileSync(book, await everything());
  { const d = await L.PDFDocument.create(), f = await d.embedFont(L.StandardFonts.Helvetica); for (let i = 0; i < 2000; i++) d.addPage([200, 200]).drawText(`PAGE ${i + 1}`, { x: 9, y: 9, size: 9, font: f }); fs.writeFileSync(long, await d.save()); }
  const open = async (viewport = { width: 1280, height: 900 }, init = null, more = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport, ...more }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`split-pdf-ways: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`split-pdf-ways: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    if (init) await pg.addInitScript(init);
    await pg.goto(`${base}/en/split-pdf/`, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  const choose = async (pg, f, n) => { await pg.setInputFiles('#file', f); await pg.waitForSelector(`.sp-page:nth-child(${n})`, { timeout: 60000 }); };
  const plan = (pg) => pg.evaluate(() => ({ line: document.querySelector('.sp-plan').textContent, files: [...document.querySelectorAll('.sp-file')].map((e) => e.textContent) }));
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const made = async (pg) => {
    const ls = await pg.$$eval('#output a.dl', (as) => as.map((a) => ({ name: a.getAttribute('download'), href: a.href })));
    for (const l of ls) l.buf = Buffer.from(await pg.evaluate(async (h) => { const b = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, l.href), 'base64');
    return ls;
  };
  const words = (buf) => { const f = path.join(tmp, 'w.pdf'); fs.writeFileSync(f, buf); return [...execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).matchAll(/PAGE (\d+)|Three page (\d+)/g)].map((m) => +(m[1] || m[2])); };
  const pdfs = (ls) => ls.filter((l) => l.name.endsWith('.pdf'));

  { // the ways: arrow keys, only the chosen one's fields
    const [ctx, pg] = await open();
    const FIELDS = { pages: ['ranges', 'each', 'per-range', 'pages-hint'], every: ['sp-every', 'sp-every-hint'], marks: ['sp-marks'], size: ['sz-limit', 'sz-unit', 'sz-help'] };
    const state = () => pg.evaluate((F) => { const of = (f) => Object.values(F).flat().filter((id) => f(document.getElementById(id))); return { on: document.querySelector('input[name="sp-way"]:checked').value, seen: of((e) => e.checkVisibility()), off: of((e) => e.disabled) }; }, FIELDS);
    const want = (w) => ({ on: w, seen: FIELDS[w], off: Object.entries(FIELDS).filter(([k]) => k !== w).flatMap(([, l]) => l).filter((id) => !/hint|help|marks/.test(id)) });
    assert.deepEqual(await state(), want('pages'), 'at first: Pages or ranges');
    await pg.focus('#sp-way-pages');
    for (const w of ['every', 'marks', 'size', 'pages']) { await pg.keyboard.press('ArrowDown'); assert.deepEqual(await state(), want(w), `arrow down: ${w}`); }
    await ctx.close();
    said.push('four ways by the arrow keys, only the chosen one\'s fields shown and answering');
  }
  { // every few pages
    const [ctx, pg] = await open();
    await choose(pg, three, 3); await pg.check('#sp-way-every');
    assert.deepEqual(await plan(pg), { line: 'Start gives 2 files: pages 1-2; 3.', files: ['File 1', 'File 1', 'File 2'] }, 'two pages in each file');
    assert.equal(await pg.$$eval('.sp-cut', (l) => l.filter((b) => b.checkVisibility()).length), 0, 'no ✂ beside a way that does not read Pages');
    assert.ok(/\bok\b/.test((await start(pg))[0]));
    let ls = await made(pg);
    assert.deepEqual([ls.map((l) => l.name), pdfs(ls).map((l) => words(l.buf))], [['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf'], [[1, 2], [3]]]);
    assert.equal(await pg.$('#sp-left'), null, 'a plain file: nothing to list');
    for (const [typed, re] of [['0', /Pages in each file is "0"\. Enter a count from 1 up, such as 2\./], ['3', /This PDF has 3 pages, so files of 3 pages would not split it\./]]) {
      await pg.fill('#sp-every', typed); assert.ok(re.test((await plan(pg)).line), `${typed} said before Start`);
      const [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && re.test(st), st);
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'no file');
    }
    await pg.fill('#sp-every', '1'); assert.ok(/\bok\b/.test((await start(pg))[0]));
    ls = await made(pg); assert.deepEqual(ls.map((l) => l.name), ['three-pages.zip', 'three-p001.pdf', 'three-p002.pdf', 'three-p003.pdf'], 'one page in each');
    // no bookmarks: said in the line of that way, and at Start
    await pg.check('#sp-way-marks');
    assert.ok(/^This PDF has no bookmarks/.test(await pg.textContent('#sp-marks')), await pg.textContent('#sp-marks'));
    const [cls, st] = await start(pg); assert.ok(/\berr\b/.test(cls) && /This PDF has no bookmarks/.test(st), st);
    await ctx.close();
    said.push('every 2 pages: 1-2 and 3; 0 and 3 refused in words; a PDF without bookmarks said');
  }
  { // by bookmarks, from a file that has everything a new file does not hold
    const [ctx, pg] = await open();
    await pg.check('#sp-way-marks'); await choose(pg, book, 8);
    assert.equal(await pg.textContent('#sp-marks'), 'This PDF has 5 bookmarks at the level used. The level above it holds a single bookmark ("The Book"), so the one below is used. Each file starts at the page of its bookmark, ends before the next one and is named after it.');
    const p = await plan(pg);
    assert.deepEqual(p.files, ['File 1', 'File 2', 'File 2', 'File 3', 'File 3', 'File 3', 'File 4', 'File 4']); assert.ok(/^Start gives 4 files: pages 1 \(before the first bookmark\); 2-3 /.test(p.line), p.line);
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const ls = await made(pg);
    assert.deepEqual([ls.map((l) => l.name), pdfs(ls).map((l) => words(l.buf))], [['book-parts.zip', 'book-01-before-first-bookmark.pdf', 'book-02-1장_ 시작-끝_.pdf', 'book-03-Two.pdf', 'book-04-Three.pdf'], [[1], [2, 3], [4, 5, 6], [7, 8]]]);
    // five notes: the first three in the status line, the other two in the list that its "(+2 more, listed below)" points to
    // (src/common.js run), and none of them in both
    const more = await pg.$$eval('#output > ul.notes li', (l) => l.map((e) => e.textContent));
    assert.ok(/\(\+2 more, listed below\)/.test(st) && more.length === 2, `${more.length} notes in the list: ${st}`);
    for (const re of [/The page before the first bookmark is in book-01-before-first-bookmark\.pdf\./, /start lower down on their page.*: Two \(4\)\./, /already starts, so they have no file of their own: Same page\./]) assert.ok(re.test(st) && !more.some((t) => re.test(t)), `${re} in the status line only: ${st}`);
    assert.ok(/lead to no page, so they have no file: On the web\.$/.test(more[0]) && !/On the web/.test(st), `bookmarks that open no page: ${more.join(' | ')}`);
    const left = await pg.$$eval('#sp-left li', (l) => l.map((e) => e.textContent));
    for (const re of [/^The 7 bookmarks are not/, /^2 links lead to a page/, /^1 button leads/, /^2 files attached/, /^1 named place in the PDF/, /^The page, zoom or full screen/, /holds a form in the XFA format/, /^2 form fields keep/, /^1 form field can no longer be filled in, and it may show blank or an old value/, /holds a digital signature/, /^The tags/, /^3 actions/, /^1 article thread/, /^The XMP/, /^The colour profile/, /this page does not know.*: /, /layers are hidden.*: Answers\./]) assert.ok(left.some((t) => re.test(t)), `${re} among: ${left.join(' | ')}`);
    assert.equal(more[1], `${left.length} notes about the new files are listed under the links.`);
    assert.equal(await pg.textContent('#sp-left > p'), 'About the new files from book.pdf:');
    await ctx.close();
    said.push(`by bookmarks: 4 files named from the titles, the pages before the first one kept; ${left.length} things left out listed`);
  }
  { // the four rules, 2,000 pages each its own file
    const init = () => {
      const W = window.Worker; window.__ended = 0; const end = W.prototype.terminate; W.prototype.terminate = function () { window.__ended++; return end.call(this); };
      window.__gap = 0; let last = 0; const tick = (t) => { if (last && window.__watch) window.__gap = Math.max(window.__gap, t - last); last = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      window.__lines = []; new MutationObserver(() => { const e = document.getElementById('sz-progress'), t = e && e.textContent; if (t && window.__lines[window.__lines.length - 1] !== t) window.__lines.push(t); }).observe(document, { subtree: true, childList: true, characterData: true });
    };
    const [ctx, pg] = await open(undefined, init);
    await choose(pg, long, 2000);
    // Stop first (nothing made yet), then a whole run
    const ended = await pg.evaluate(() => window.__ended);
    const stop = await WAIT.pressWhen(pg, '#sz-stop', WAIT.phaseText, ['#sz-progress', '^Making file [\\d,]+ of 2,000'], { ms: 60000 });
    await pg.click('#run'); await stop.done(); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    assert.ok(/^Stopped\. long\.pdf was not split/.test(await pg.textContent('#status')), await pg.textContent('#status'));
    assert.deepEqual(await pg.evaluate(() => [window.__ended, document.querySelectorAll('#output a.dl').length, document.documentElement.dataset.heavyActive]), [ended + 1, 0, '0'], 'the worker ended, nothing saved, no job left');
    await pg.evaluate(() => { window.__lines = []; window.__gap = 0; window.__watch = true; });
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const { lines, gap, n } = await pg.evaluate(() => ({ lines: window.__lines, gap: window.__gap, n: document.querySelectorAll('#output a.dl').length }));
    const at = lines.map((t) => /^Making file ([\d,]+) of 2,000 /.exec(t)).filter(Boolean).map((m) => +m[1].replace(/,/g, ''));
    assert.ok(new Set(at).size >= 3 && at.every((v, k) => !k || v >= at[k - 1]) && lines.some((t) => /^Writing the ZIP: /.test(t)), `the counted lines: ${lines.slice(0, 5).join(' | ')} … ${lines.slice(-3).join(' | ')}`);
    assert.ok(n >= 2000 && gap < 1000, `${n} links, longest frame gap ${gap} ms`);
    // another file chosen while it works
    const other = await WAIT.actWhen(pg, { files: '#file', list: [WAIT.fileOf(three, 'application/pdf')] }, WAIT.phaseText, ['#sz-progress', '^Making file [\\d,]+ of 2,000'], { ms: 60000 });
    await pg.click('#run'); await other.done(); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    assert.ok(/^Stopped\./.test(await pg.textContent('#status')));
    await pg.waitForSelector('.sp-page:nth-child(3)'); assert.ok(/\bok\b/.test((await start(pg))[0]) && (await made(pg)).length === 4, 'the file chosen meanwhile');
    await ctx.close();
    said.push(`2,000 pages, 2,000 files: ${new Set(at).size} counts going up, longest frame gap ${Math.round(gap)} ms; Stop and another file end the worker`);
  }
  { // on a phone the counted line and Stop are on the screen all through a run, whatever the way, and nothing has to be
    // scrolled to: the pages of a long PDF stand between Start and the status line, where the page goes when a run starts
    // (Stop was above the screen there until 2026-12-24); by size the pages are folded away and the status line may be in
    // view, low on the screen, after a run of another way: the line was below it then. A long name takes four lines at 320 px
    const named = path.join(tmp, 'Minutes of the residents association meetings and annexes 2019-2026 final version signed copy.pdf'); fs.copyFileSync(long, named);
    const bySize = ['size', (pg) => pg.fill('#sz-limit', '0.02'), 'pages placed'];
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ width: w, height: h }, () => {
        window.__seen = []; const look = () => { const p = document.getElementById('sz-progress'), b = document.getElementById('sz-stop');
          if (window.__run && p && b && p.textContent && b.checkVisibility()) { const a = p.getBoundingClientRect(), c = b.getBoundingClientRect(); window.__seen.push([Math.round(Math.min(a.top, c.top)), Math.round(Math.max(a.bottom, c.bottom)), Math.round(Math.min(a.left, c.left)), Math.round(Math.max(a.right, c.right)), Math.round(c.height)]); }
          requestAnimationFrame(look); }; requestAnimationFrame(look);
      }, { isMobile: true, hasTouch: true });
      await choose(pg, named, 2000);
      for (const [way, set, phase] of [bySize, ['pages', () => {}, '^Making file [\\d,]+ of 2,000'], ['every', (pg) => pg.fill('#sp-every', '2'), '^Making file [\\d,]+ of 1,000'], bySize]) {
        await pg.check(`#sp-way-${way}`); await set(pg); await pg.evaluate(() => { window.__seen = []; window.__run = true; });
        const stop = await WAIT.pressWhen(pg, '#sz-stop', WAIT.phaseText, ['#sz-progress', phase], { ms: 60000 });
        await pg.tap('#run'); await stop.done(); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
        const seen = await pg.evaluate(() => { window.__run = false; return window.__seen; });
        assert.ok(/^Stopped\./.test(await pg.textContent('#status')), await pg.textContent('#status'));
        const off = seen.filter(([t, b, l, r, tall]) => t < 0 || b > h || l < 0 || r > w || tall < 48);
        assert.ok(seen.length && !off.length, `${w} px, ${way}: the counted line and Stop in ${seen.length} frames, off the screen in ${off.length}: ${JSON.stringify(off.slice(0, 3))} (top, bottom, left, right, Stop's height)`);
      }
      await ctx.close();
    }
    said.push('360 and 320 px: the counted line and Stop on the screen in each frame of a run, three ways');
  }
  { // over the size limit: said with the limit before it is read, then the next file. (2,001 times one Blob of 1 MB: a File
    // of that size that holds 1 MB)
    const [ctx, pg] = await open();
    await pg.evaluate(() => { const one = new Blob([new Uint8Array(1e6)]), d = new DataTransfer(); d.items.add(new File(Array(2001).fill(one), 'huge.pdf', { type: 'application/pdf' })); const i = document.getElementById('file'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); });
    const [cls, st] = await start(pg);
    assert.ok(/\berr\b/.test(cls) && /Did not split huge\.pdf: it is over 2,000,000,000 bytes, the largest file this page opens\./.test(st), st);
    await choose(pg, three, 3); assert.ok(/\bok\b/.test((await start(pg))[0]), 'the next file');
    await ctx.close();
    said.push('a file over 2,000,000,000 bytes refused with the limit, the next one works');
  }
  { // 360 px in every way, axe
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const w of [360, 1280]) {
      const [ctx, pg] = await open({ width: w, height: 800 }); await choose(pg, book, 8);
      for (const k of WAYS) {
        await pg.check(`#sp-way-${k}`); if (k === 'size') await pg.fill('#sz-limit', '4 KB');
        assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0, `${w} px, ${k}: sideways scroll`);
        await start(pg);
        assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0, `${w} px, ${k} with results: sideways scroll`);
        for (const scheme of ['light', 'dark']) {
          await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} ${w} px, ${k}: ${v.join(' | ')}`);
        }
      }
      await ctx.close();
    }
    said.push('360 and 1280 px: no sideways scroll in any way, axe 0 light/dark');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('split-pdf ways: ' + said.join('; '));
}
// tests/pdf-used.mjs, tests/split-pdf-ways.mjs and tests/split-pdf-kinds.mjs in Node (what the pages use, the layers; the
// ways, what is left out; values of another kind than the format asks for, and parts that name themselves)
function splitWaysNodeChecks({ results }) {
  for (const f of ['pdf-used.mjs', 'split-pdf-ways.mjs', 'split-pdf-kinds.mjs']) {
    const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, PDF_LIB: path.join(__dirname, '../node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
    assert.equal(r.status, 0, `tests/${f}:\n` + r.stdout.slice(-3000) + r.stderr.slice(-2000));
    results.push(r.stdout.trim().split('\n').pop());
  }
}
module.exports = { splitWaysChecks, splitWaysNodeChecks };
