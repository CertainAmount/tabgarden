// Browser checks of Split PDF's split by file size (called from e2e.cjs, section split-pdf-size). The splitting itself is
// checked in Node by tests/split-pdf-size.mjs; here the page: a common limit and a typed one, the parts saved and their
// bytes (each at most the limit, read with Poppler in order), the same objects as the Pages way for the same pages (dates
// aside), a page over the limit on its own said with its number and bytes and a link to Compress PDF, every page over,
// refusals (encrypted, damaged, the page limit, a limit that is no number) followed by a file that works, and the four
// rules for heavy files on a 2,000-page file: the frame gap while it works, the counted line going up, Stop (the worker
// ended, nothing saved) and another file chosen while it works; 360 px without sideways scroll, axe light and dark.
// Console errors and requests to other hosts go to e2e.cjs's lists.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const WAIT = require('./wait.cjs');

async function splitSizeChecks({ browser, base, results, external, errors, axeJs, fix }) {
  const URL_ = `${base}/en/split-pdf/`, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-size-e2e-'));
  const said = [];
  const lib = path.join(__dirname, '../node_modules/pdf-lib/dist/pdf-lib.esm.js');
  const L = await import(pathToFileURL(lib).href);
  const { makeSample, SAMPLES, sameExceptDates } = await import(pathToFileURL(path.join(__dirname, 'split-pdf-size.mjs')).href);
  const files = {};
  for (const [name, s] of [...Object.entries(SAMPLES).filter(([k]) => k !== 'text-300'), ['text-2000', { pages: Array(2000).fill(0) }]]) {
    files[name] = path.join(tmp, `${name}.pdf`); fs.writeFileSync(files[name], await makeSample(L, s));
  }
  files.bad = path.join(tmp, 'bad.pdf'); fs.writeFileSync(files.bad, '%PDF-1.7\n' + 'garbage '.repeat(500));
  // one page over the page limit, made as the other samples are (not through the hostile seed: a section that reads a
  // seed file is run for every change the seeds' shared helpers see, tests/scope.mjs)
  files.many = path.join(tmp, 'many.pdf'); fs.writeFileSync(files.many, await makeSample(L, { pages: Array(10001).fill(0) }));

  const open = async (viewport = { width: 1280, height: 800 }, init = null) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`split-pdf-size: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`split-pdf-size: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    if (init) await pg.addInitScript(init);
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  const choose = (pg, f) => pg.setInputFiles('#file', f);
  const way = (pg, w) => pg.check(`#sp-way-${w}`); // "How to split": pages, every, marks, size
  const status = (pg) => pg.$eval('#status', (e) => [e.className, e.textContent]);
  const finish = async (pg) => { await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return status(pg); };
  // the result links (not the ZIP) with their bytes, and the ZIP's
  const links = async (pg) => {
    const ls = await pg.$$eval('#output a.dl', (as) => as.map((a) => ({ name: a.getAttribute('download'), href: a.href, text: a.textContent, info: a.parentElement.querySelector('.sz-info') ? a.parentElement.querySelector('.sz-info').textContent : null })));
    for (const l of ls) l.buf = Buffer.from(await pg.evaluate(async (h) => { const b = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, l.href), 'base64');
    return ls;
  };
  // the size written on a part's preview card (the last line of its meta)
  const cardSize = async (pg, name) => { const s = `li[data-name="${name}"] .rp-meta`; await pg.waitForSelector(s); return pg.$eval(s, (m) => m.lastChild.textContent); };
  // a size in the limit's unit, as the page must write it: 1,000s, two decimals, down within the limit and up over it,
  // so the number shown is <= the limit's for a part within it and > it for one over (2026-12-10 review: 202,029 bytes
  // as 197.3 KB in 1,024s on its card)
  const inUnit = (n, unit, up) => { const d = unit === 'MB' ? 1e4 : 10, v = (up ? Math.ceil(n / d) : Math.floor(n / d)) / 100; return [v, `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`]; };
  const pagesOf = (buf) => {
    const f = path.join(tmp, 'p.pdf'); fs.writeFileSync(f, buf);
    const n = +/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [f], { encoding: 'utf8' }))[1];
    return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }).split('\f').slice(0, n).map((t) => { const m = /Sample page (\d+) of/.exec(t); return m ? +m[1] : null; });
  };

  { // a common limit fills the field; the file within it is not split; Pages and the marks are off while the split is by size
    const [ctx, pg] = await open();
    await choose(pg, files['text-40']);
    await pg.waitForSelector('.sp-page');
    await way(pg, 'size');
    await pg.click('.sz-presets button[data-mb="10"]');
    assert.deepEqual([await pg.inputValue('#sz-limit'), await pg.inputValue('#sz-unit')], ['10', 'MB'], 'the 10 MB button fills the field');
    assert.deepEqual(await pg.evaluate(() => [document.getElementById('ranges').disabled, document.getElementById('each').disabled, document.getElementById('per-range').disabled, getComputedStyle(document.querySelector('.sp-pages')).display]), [true, true, true, 'none'], 'Pages, its box and button, the pages: off');
    await pg.click('#run');
    const [cls, st] = await finish(pg);
    const size = fs.statSync(files['text-40']).size;
    assert.ok(/\bok\b/.test(cls) && st.includes(`text-40.pdf is ${size.toLocaleString('en-US')} bytes`) && st.includes('already within 10 MB (10,000,000 bytes): nothing to split'), st);
    assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'no file made');
    // only the size's own fields are shown: no "Leave Pages empty" beside a size (2026-12-10 review: the hint of Pages still
    // said it), and no fields of the other ways
    const seen = () => pg.evaluate(() => ['ranges', 'pages-hint', 'sp-every', 'sp-every-hint', 'sp-marks', 'sz-limit', 'sz-help'].filter((id) => document.getElementById(id).checkVisibility()));
    assert.deepEqual(await seen(), ['sz-limit', 'sz-help'], 'by size: only its own fields');
    // a number past what a byte count holds: within it, said as typed (2026-12-10 review: "a number above 0")
    await pg.fill('#sz-limit', '99999999999999999999999'); await pg.click('#run');
    const [cls3, st3] = await finish(pg);
    assert.ok(/\bok\b/.test(cls3) && st3.includes(`text-40.pdf is ${size.toLocaleString('en-US')} bytes`) && st3.includes('already within 99999999999999999999999 MB: nothing to split'), st3);
    assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'no file made for a huge limit');
    await way(pg, 'pages');
    assert.deepEqual(await pg.evaluate(() => [document.getElementById('ranges').disabled, document.getElementById('each').disabled, document.getElementById('per-range').disabled, getComputedStyle(document.querySelector('.sp-pages')).display !== 'none', document.getElementById('sz-limit').disabled]), [false, false, false, true, true], 'Pages and the pages back on, the size off');
    assert.deepEqual(await seen(), ['ranges', 'pages-hint'], 'by pages: only its own fields');
    assert.ok((await pg.textContent('#pages-hint')).startsWith('Leave Pages empty'), 'the Pages hint back');
    await ctx.close();
    said.push('10 MB button fills the field, by size only its own fields are shown and Pages is off, a file within the limit is not split (also for 99999999999999999999999 MB)');
  }
  { // a typed limit in KB: the parts in order, each at most the limit as saved, read with Poppler; the ZIP; the same objects
    // as the Pages way for the same pages (dates aside)
    const [ctx, pg] = await open();
    await choose(pg, files['text-40']);
    await way(pg, 'size'); await pg.fill('#sz-limit', '500'); await pg.selectOption('#sz-unit', 'KB');
    await pg.click('#run');
    const [cls, st] = await finish(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const ls = await links(pg), parts = ls.filter((l) => l.name.endsWith('.pdf')), zip = ls.find((l) => l.name.endsWith('.zip'));
    assert.ok(zip && zip.name === 'text-40-parts.zip' && parts.length >= 5, ls.map((l) => l.name).join(', '));
    // the ZIP's size in KB of 1,000 bytes as the limit and the parts (2026-12-10: the shared link wrote it in 1,024s)
    assert.equal(zip.text, `Download all (ZIP): text-40-parts.zip (${inUnit(zip.buf.length, 'KB', false)[1]})`, 'the ZIP link: its size in the unit of the limit');
    const seen = [];
    for (const [k, p] of parts.entries()) {
      assert.equal(p.name, `text-40-part${k + 1}.pdf`);
      assert.ok(p.buf.length <= 500000, `${p.name}: ${p.buf.length} bytes over 500,000`);
      assert.ok(p.text.endsWith(`(${p.buf.length.toLocaleString('en-US')} bytes)`), `the link says the bytes of the file: ${p.text}`);
      const pages = pagesOf(p.buf); seen.push(pages);
      assert.ok(p.info.startsWith(pages.length === 1 ? `page ${pages[0]},` : `pages ${pages[0]}–${pages[pages.length - 1]},`) && p.info.endsWith('within 500 KB'), p.info);
      // its size in the list and on its card: in KB as the limit, at most 500
      const [v, text] = inUnit(p.buf.length, 'KB', false);
      assert.ok(v <= 500 && p.info.includes(`, ${text}, within`), `${p.name}: ${p.info} (want ${text})`);
      assert.equal(await cardSize(pg, p.name), text, `${p.name}: the card's size`);
    }
    assert.deepEqual(seen.flat(), Array.from({ length: 40 }, (_, i) => i + 1), 'every page once, in order');
    assert.ok(/(\d+) files from 40 pages\./.test(await pg.textContent('#sz-summary')), await pg.textContent('#sz-summary'));
    // the Pages way with the same parts
    const ranges = seen.map((s) => `${s[0]}-${s[s.length - 1]}`).join('; ');
    await way(pg, 'pages');
    await pg.fill('#ranges', ranges);
    await pg.click('#run');
    const [cls2, st2] = await finish(pg);
    assert.ok(/\bok\b/.test(cls2), st2);
    const ls2 = (await links(pg)).filter((l) => l.name.endsWith('.pdf'));
    assert.deepEqual(ls2.map((l) => l.name), parts.map((l) => l.name), 'the same file names');
    for (const [k, p] of parts.entries()) assert.ok(await sameExceptDates(L, ls2[k].buf, p.buf), `${p.name}: the same objects as Pages ${ranges.split('; ')[k]} (dates aside)`);
    await ctx.close();
    said.push(`500 KB: ${parts.length} parts, each <= 500,000 bytes, pages 1-40 in order (Poppler), the same objects as Pages "${ranges}" (dates aside)`);
  }
  { // a page over the limit on its own: by itself, said with its number and bytes, a link to Compress PDF
    const [ctx, pg] = await open();
    await choose(pg, files['big-page']);
    await way(pg, 'size'); await pg.fill('#sz-limit', '1');
    await pg.click('#run');
    const [cls, st] = await finish(pg);
    const ls = (await links(pg)).filter((l) => l.name.endsWith('.pdf'));
    assert.deepEqual(ls.map((l) => pagesOf(l.buf)), [[1, 2, 3], [4], [5, 6, 7, 8, 9, 10]], 'page 4 by itself');
    assert.ok(/\bok\b/.test(cls) && new RegExp(`Page 4 alone is ${ls[1].buf.length.toLocaleString('en-US')} bytes \\(\\d+\\.\\d\\d\\u00a0MB\\), over the 1 MB limit, so it is in a file of its own \\(big-page-part2\\.pdf\\)`).test(st), st);
    assert.ok(ls[1].info.endsWith('over 1 MB: this page alone is larger'), ls[1].info);
    // sizes in MB as the limit: over it shown above 1, within it at most 1, in the list and on the cards
    for (const [k, l] of ls.entries()) {
      const [v, text] = inUnit(l.buf.length, 'MB', k === 1);
      assert.ok((k === 1 ? v > 1 : v <= 1) && l.info.includes(`, ${text}, ${k === 1 ? 'over' : 'within'} 1 MB`), `${l.name}: ${l.info} (want ${text})`);
      assert.equal(await cardSize(pg, l.name), text, `${l.name}: the card's size`);
    }
    assert.ok(st.includes(`(${inUnit(ls[1].buf.length, 'MB', true)[1]}), over the 1 MB limit`), st);
    assert.equal(await pg.$eval('#output .err-link a', (a) => a.getAttribute('href')), '/en/compress-pdf/');
    await ctx.close();
    said.push('a page over 1 MB on its own: by itself, said with its bytes, link to Compress PDF');
  }
  { // refusals, each followed by a file that works: every page over, encrypted, damaged, more pages than the limit, a
    // limit that is no number
    const [ctx, pg] = await open();
    await way(pg, 'size');
    const refuse = async (file, limit, re, what) => {
      await choose(pg, file); await pg.fill('#sz-limit', limit); await pg.click('#run');
      const [cls, st] = await finish(pg);
      assert.ok(/\berr\b/.test(cls) && re.test(st), `${what}: ${st}`);
      assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, `${what}: no file`);
      said.push(what);
    };
    await refuse(files['all-over'], '200 KB', /Did not split all-over\.pdf: each of its 5 pages is over 200 KB \(200,000 bytes\) on its own, so no file can be made within it\. The smallest, page 3, is [\d,]+ bytes; try a limit of \d+\.\d\d KB or more/, 'every page over 200 KB: refused with the smallest page');
    await refuse(files['one-page'], '100 KB', /Did not split one-page\.pdf: its one page is [\d,]+ bytes, over 100 KB/, 'a one-page file over the limit: refused');
    await refuse(path.join(fix, 'enc.pdf'), '1 KB', /enc\.pdf is encrypted/, 'encrypted: refused');
    await refuse(files.bad, '1 KB', /bad\.pdf could not be read as a PDF/, 'damaged: refused');
    await refuse(files.many, '1', /it has 10,001 pages, more than 10,000, the most this split takes/, '10,001 pages: refused with the limit');
    await refuse(files['text-40'], 'abc', /Did not split text-40\.pdf: enter the size per file as a number above 0/, 'a limit that is no number: refused');
    await choose(pg, files['text-40']); await pg.fill('#sz-limit', '1'); await pg.click('#run');
    const [cls] = await finish(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$$eval('#output a.dl', (a) => a.length)) >= 3, 'the next file after the refusals');
    await ctx.close();
  }
  { // the four rules on 2,000 pages of text at 3 KB (about 200 parts, 400 saves): (1) the page keeps drawing (frame gap), (2) the counted line goes
    // up to the end, (3) Stop ends the worker and saves nothing, then the next run works, choosing another file while it
    // works stops it too
    const init = () => {
      const W = window.Worker; window.__ended = 0;
      const end = W.prototype.terminate; W.prototype.terminate = function () { window.__ended++; return end.call(this); };
      window.__gap = 0; let last = 0; const tick = (t) => { if (last && window.__watch) window.__gap = Math.max(window.__gap, t - last); last = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      // every text the counted line shows, kept in the page as it changes (read once at the end, not polled)
      window.__lines = [];
      new MutationObserver(() => { const e = document.getElementById('sz-progress'), t = e && e.textContent; if (t && window.__lines[window.__lines.length - 1] !== t) window.__lines.push(t); })
        .observe(document, { subtree: true, childList: true, characterData: true });
    };
    const [ctx, pg] = await open({ width: 1280, height: 800 }, init);
    await choose(pg, files['text-2000']); await way(pg, 'size'); await pg.fill('#sz-limit', '3 KB');
    await pg.evaluate(() => { window.__watch = true; });
    await pg.click('#run');
    await finish(pg);
    const lines = await pg.evaluate(() => window.__lines);
    const [cls, st] = await status(pg);
    const gap = await pg.evaluate(() => window.__gap);
    assert.ok(/\bok\b/.test(cls), st);
    const counts = lines.map((t) => /: ([\d,]+) of ([\d,]+) pages placed/.exec(t)).filter(Boolean).map((m) => [+m[1].replace(/,/g, ''), +m[2].replace(/,/g, '')]);
    assert.ok(counts.length >= 3 && new Set(counts.map((c) => c[0])).size >= 3, `counted line: ${lines.slice(0, 4).join(' | ')}`);
    assert.ok(counts.every((c, k) => c[1] === 2000 && (k === 0 || c[0] >= counts[k - 1][0])), 'the count goes up, out of 2,000');
    assert.ok(gap < 1000, `longest frame gap while it worked: ${gap} ms`);
    const parts = (await links(pg)).filter((l) => l.name.endsWith('.pdf'));
    assert.ok(parts.every((p) => p.buf.length <= 3000) && parts.length > 100, `${parts.length} parts within 3,000 bytes`);
    said.push(`2,000 pages at 3 KB: ${parts.length} parts, ${counts.length} counted lines going up, longest frame gap ${Math.round(gap)} ms`);
    // Stop: pressed from inside the page once the line says file 3 or later (installed before Start)
    const ended = await pg.evaluate(() => window.__ended);
    const stop = await WAIT.pressWhen(pg, '#sz-stop', WAIT.phaseText, ['#sz-progress', '^File [3-9]'], { ms: 60000 });
    await pg.click('#run');
    await stop.done();
    const [cls2, st2] = await finish(pg);
    assert.ok(/\bok\b/.test(cls2) && /^Stopped\. text-2000\.pdf was not split/.test(st2), st2);
    assert.equal(await pg.evaluate(() => window.__ended), ended + 1, 'the worker was ended');
    assert.equal(await pg.$$eval('#output a.dl', (a) => a.length), 0, 'nothing saved after Stop');
    assert.equal(await pg.evaluate(() => document.documentElement.dataset.heavyActive), '0', 'no job left running');
    // another file chosen while it works
    const other = await WAIT.actWhen(pg, { files: '#file', list: [WAIT.fileOf(files['big-page'], 'application/pdf')] }, WAIT.phaseText, ['#sz-progress', '^File [2-9]'], { ms: 60000 });
    await pg.click('#run');
    await other.done();
    const [, st3] = await finish(pg);
    assert.ok(/^Stopped\./.test(st3), st3);
    await pg.fill('#sz-limit', '1'); await pg.click('#run');
    const [cls4] = await finish(pg);
    assert.ok(/\bok\b/.test(cls4) && (await pg.$$eval('#output a.dl', (a) => a.length)) === 4, 'the next file after Stop');
    await ctx.close();
    said.push('Stop ends the worker, nothing saved; choosing another file while it works stops it; the next file works');
  }
  { // 360 px: no sideways scroll before and after a run with a page over the limit; axe light and dark there
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const w of [360, 1280]) {
      const [ctx, pg] = await open({ width: w, height: 800 });
      const wide = () => pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(await wide() <= 0, `${w} px before a file: sideways scroll`);
      await choose(pg, files['big-page']); await way(pg, 'size'); await pg.click('.sz-presets button[data-mb="25"]'); await pg.fill('#sz-limit', '1');
      assert.ok(await wide() <= 0, `${w} px with a size typed: sideways scroll`);
      await pg.click('#run'); await finish(pg);
      assert.ok(await wide() <= 0, `${w} px with the results: sideways scroll`);
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${w} px split by size with results: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    said.push('360 and 1280 px: no sideways scroll before, with a size, with results; axe 0 light/dark');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('split-pdf by size: ' + said.join('; '));
}
// tests/split-pdf-size.mjs in Node (the parts, Poppler, the mutants)
function splitSizeNodeChecks({ results }) {
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'split-pdf-size.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, PDF_LIB: path.join(__dirname, '../node_modules/pdf-lib/dist/pdf-lib.esm.js') } });
  assert.equal(r.status, 0, 'tests/split-pdf-size.mjs:\n' + r.stdout.slice(-3000) + r.stderr.slice(-2000));
  results.push('split-pdf by size (node): ' + r.stdout.trim().split('\n').pop());
}
module.exports = { splitSizeChecks, splitSizeNodeChecks };
