// Browser checks for Add Page Numbers, on the test files of research/add-page-numbers/samples.mjs (made into a
// temporary folder). Every saved copy is read back by Poppler through research/add-page-numbers/judge.mjs, not by the
// site's code: on each page the number is in the chosen corner at the chosen distance, upright as a reader shows the
// page, inside its visible area, and pdftotext finds the expected words; pages that must stay without one get no ink.
// Also: each format and a pattern of one's own, start number, skipped pages counted or not, Pages, even pages swapped,
// sizes and units, colours; the preview before saving is that page of the saved file, pixel for pixel, follows the
// settings and gives the same sentence as Save PDF when a setting is refused; refusals in words; 360 and 1280 px
// without sideways scroll and with Save PDF on screen after choosing; axe 0 with the preview (light, dark, 360 px).
// Called from e2e.cjs (pageNumbersChecks), with its browser, server address, and lists for requests and errors.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/add-page-numbers');
const URL_PATH = '/en/add-page-numbers/';

async function pageNumbersChecks({ browser, base, results, external, errors, axeJs, FIX }) {
  const L = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
  const J = await import(path.join(RES, 'judge.mjs'));
  const { makeSamples } = await import(path.join(RES, 'samples.mjs'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pn-e2e-'));
  const { files, grid } = await makeSamples(L);
  const F = {}; for (const [k, b] of Object.entries(files)) { F[k] = path.join(tmp, k); fs.writeFileSync(F[k], b); }
  const out = [];
  const MM = 72 / 25.4, OF = 'Page {n} of {total}';

  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`add-page-numbers: ${e}`));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push(`add-page-numbers: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(base + URL_PATH, { waitUntil: 'networkidle' });
    return { ctx, pg };
  };
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const poll = async (pg, fn, arg, ms = 15000) => (await WAIT.poll(pg, fn, arg, ms, 50)) || null; // tests/wait.cjs
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const set = async (pg, o) => {
    if (o.pos) await pg.selectOption('#pn-pos', o.pos);
    if (o.format) await pg.selectOption('#pn-format', o.format);
    if (o.custom !== undefined) { await pg.selectOption('#pn-format', 'custom'); await pg.fill('#pn-custom', o.custom); }
    if (o.start !== undefined) await pg.fill('#pn-start', String(o.start));
    if (o.skip !== undefined) await pg.fill('#pn-skip', String(o.skip));
    if (o.counted) await pg.selectOption('#pn-counted', o.counted);
    if (o.pages !== undefined) await pg.fill('#ranges', o.pages);
    if (o.size) await pg.selectOption('#pn-size', String(o.size));
    if (o.unit) await pg.selectOption('#pn-unit', o.unit);
    if (o.margin !== undefined) await pg.fill('#pn-margin', String(o.margin));
    if (o.color) await pg.selectOption('#pn-color', o.color);
    if (o.swap) await pg.check('#pn-swap');
  };
  // choose, set, Save PDF; returns [class, status, saved file path or null]
  const save = async (pg, file, o = {}, name = 'out.pdf') => {
    await pg.goto(base + URL_PATH, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', file); await set(pg, o);
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    const links = await pg.$$eval('#output a.dl', (l) => l.map((a) => [a.href, a.getAttribute('download')]));
    if (!links.length) return [cls, st, null];
    assert.equal(links.length, 1, 'one file'); assert.equal(links[0][1], path.basename(file).replace(/\.pdf$/, '') + '-numbered.pdf', 'file name');
    const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, links[0][0])); return [cls, st, p];
  };
  // every page of a saved copy against the original; want(i) gives { words, size, pos, margin, swap } or null
  const judgeAll = async (orig, copy, want, what) => {
    const n = (await L.PDFDocument.load(fs.readFileSync(copy))).getPageCount();
    let good = 0;
    for (let i = 0; i < n; i++) {
      const w = want(i);
      const row = await J.judge(L, orig, copy, i + 1, w || { words: null }, tmp);
      assert.ok(row.ok, `${what} page ${i + 1}${orig === F['grid.pdf'] ? ` (${grid[i].size}, /Rotate ${grid[i].rot}, ${grid[i].crop ? 'CropBox' : 'no CropBox'})` : ''}: ${JSON.stringify(row)}`);
      good++;
    }
    J.forget();
    return good;
  };
  // the words each page of three.pdf has besides its own line, white space not compared (pdftotext may drop it around /)
  const added = (copy, n) => Array.from({ length: n }, (_, i) => J.pageText(copy, i + 1).replace(/Plain page \d/, '').replace(/\s/g, ''));

  { // the six places on 32 pages (4 sizes x 4 turns x with and without a CropBox), even pages swapped, odd page boxes
    const { ctx, pg } = await open(); let judged = 0;
    for (const pos of ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right']) {
      const [cls, st, f] = await save(pg, F['grid.pdf'], { pos, format: OF });
      assert.ok(/\bok\b/.test(cls), `grid ${pos}: ${st}`);
      if (pos.startsWith('top')) assert.ok(/On 2 pages the words were wider than the page and were written smaller to fit\./.test(st), `grid ${pos}: note about the tiny turned pages: ${st}`);
      judged += await judgeAll(F['grid.pdf'], f, (i) => ({ words: `Page ${i + 1} of 32`, size: 10, pos, margin: 10 * MM }), 'grid ' + pos);
    }
    const [, , sw] = await save(pg, F['grid.pdf'], { pos: 'bottom-right', format: OF, swap: true });
    judged += await judgeAll(F['grid.pdf'], sw, (i) => ({ words: `Page ${i + 1} of 32`, size: 10, pos: 'bottom-right', margin: 10 * MM, swap: (i + 1) % 2 === 0 }), 'grid even pages swapped');
    const [, , od] = await save(pg, F['odd.pdf'], { pos: 'top-right', format: '{n} / {total}', size: 12, unit: 'in', margin: '0.5' });
    judged += await judgeAll(F['odd.pdf'], od, (i) => ({ words: `${i + 1} / 7`, size: 12, pos: 'top-right', margin: 36 }), 'odd boxes');
    await ctx.close();
    out.push(`${judged} pages judged by Poppler in place and upright (6 places and even-page swap on 32 pages of 4 sizes, 4 turns, with and without CropBox; 7 odd boxes in inches)`);
  }
  { // formats, a pattern of one's own, start, skipped pages counted or not, Pages
    const { ctx, pg } = await open();
    const cases = [
      [{ format: '{n}' }, ['1', '2', '3']],
      [{ format: 'Page {n}' }, ['Page 1', 'Page 2', 'Page 3']],
      [{ format: '{n} / {total}' }, ['1 / 3', '2 / 3', '3 / 3']],
      [{ format: OF }, ['Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3']],
      [{ custom: '- {n} -' }, ['- 1 -', '- 2 -', '- 3 -']],
      [{ custom: 'p. {n} / {total}', start: 10 }, ['p. 10 / 12', 'p. 11 / 12', 'p. 12 / 12']],
      [{ format: OF, skip: 1 }, [null, 'Page 1 of 2', 'Page 2 of 2']],
      [{ format: OF, skip: 1, counted: 'yes' }, [null, 'Page 2 of 3', 'Page 3 of 3']],
      [{ format: OF, pages: '1, 3' }, ['Page 1 of 3', null, 'Page 3 of 3']],
      [{ format: OF, skip: 2, start: 0 }, [null, null, 'Page 0 of 0']],
    ];
    for (const [o, want] of cases) {
      const [cls, st, f] = await save(pg, F['three.pdf'], o);
      assert.ok(/\bok\b/.test(cls), `${JSON.stringify(o)}: ${st}`);
      assert.deepEqual(added(f, 3), want.map((w) => (w || '').replace(/\s/g, '')), JSON.stringify(o));
    }
    out.push(`${cases.length} format and counting settings: pdftotext reads the expected words on each page`);
    // sizes and distance in each unit, judged; the unit field converts the number
    await pg.goto(base + URL_PATH, { waitUntil: 'networkidle' });
    assert.equal(await pg.inputValue('#pn-margin'), '10');
    await pg.selectOption('#pn-unit', 'in'); assert.equal(await pg.inputValue('#pn-margin'), '0.394', 'mm -> in');
    await pg.selectOption('#pn-unit', 'pt'); assert.equal(await pg.inputValue('#pn-margin'), '28.4', 'in -> pt');
    let judged = 0;
    for (const [o, size, margin] of [[{ size: 18, unit: 'pt', margin: '0', pos: 'bottom-left' }, 18, 0], [{ size: 8, unit: 'in', margin: '1', pos: 'top-center' }, 8, 72], [{ size: 24, unit: 'mm', margin: '25.4', pos: 'bottom-right' }, 24, 72]]) {
      const [, , f] = await save(pg, F['three.pdf'], { format: OF, ...o });
      judged += await judgeAll(F['three.pdf'], f, (i) => ({ words: `Page ${i + 1} of 3`, size, pos: o.pos, margin }), JSON.stringify(o));
    }
    // colours: the fill set before the words
    for (const [c, rg] of [['black', '0 0 0 rg'], ['gray', '0.45 0.45 0.45 rg'], ['white', '1 1 1 rg']]) {
      const [, , f] = await save(pg, F['three.pdf'], { color: c });
      const d = await L.PDFDocument.load(fs.readFileSync(f));
      const cs = d.getPages()[0].node.Contents(); const last = d.context.lookup(cs.get(cs.size() - 1));
      const ops = zlib.inflateSync(Buffer.from(last.getContents())).toString('latin1');
      assert.ok(ops.includes(rg) && /\/Artifact <<\/Type \/Pagination \/Subtype \/Footer>> BDC/.test(ops), `${c}: ${ops}`);
    }
    await ctx.close();
    out.push(`text size and distance in pt, inches and mm (${judged} pages judged), unit field converts 10 mm -> 0.394 in -> 28.4 pt; black, gray, white`);
  }
  { // refusals in words, nothing saved
    const { ctx, pg } = await open();
    for (const [o, re] of [
      [{ custom: '쪽 {n}' }, /^The task did not finish\. The pattern has characters this tool cannot write as text yet: 쪽\. Use Western European letters, digits and punctuation, then press Save PDF again\.$/],
      [{ custom: 'Page' }, /^The task did not finish\. The pattern needs \{n\} where the page number goes, for example Page \{n\}\.$/],
      [{ start: '-1' }, /^The task did not finish\. Start at takes a whole number from 0 to 999999\.$/],
      [{ start: '1.5' }, /Start at takes a whole number/],
      [{ skip: '' }, /Skip the first takes a whole number of pages/],
      [{ skip: '3' }, /^The task did not finish\. No page is left to number: the PDF has 3 pages and the first 3 are skipped\.$/],
      [{ skip: '2', pages: '1-2' }, /^The task did not finish\. None of the pages in Pages is left to number after skipping the first 2\.$/],
      [{ pages: '2-9' }, /The page range "2-9" is outside this PDF, which has pages 1 to 3\./],
      [{ unit: 'mm', margin: '400' }, /^The task did not finish\. Distance from the edge takes a number from 0 to 352\.78 \(mm\)\.$/],
      [{ margin: '' }, /Distance from the edge takes a number/],
    ]) {
      const [cls, st, f] = await save(pg, F['three.pdf'], o);
      assert.ok(/\berr\b/.test(cls) && re.test(st) && !f, `${JSON.stringify(o)}: ${st}`);
    }
    // the note under the pattern names the characters while typing
    await pg.goto(base + URL_PATH, { waitUntil: 'networkidle' });
    await pg.selectOption('#pn-format', 'custom'); await pg.fill('#pn-custom', 'Стр. {n}');
    await pg.waitForSelector('#pn-custom-hint.warn', { timeout: 5000 });
    assert.equal(await pg.$eval('#pn-custom-hint', (e) => e.textContent), 'These characters cannot be written as text by this tool yet: С т р');
    const [, st] = await save(pg, path.join(FIX, 'signed.pdf'));
    assert.ok(/signed\.pdf has a digital signature\. Adding page numbers changes the file, so that signature will no longer verify\./.test(st), st);
    await ctx.close();
    out.push('10 refused settings with their sentence and no file; character note while typing; note on a signed PDF');
  }
  { // the preview: the first page that gets a number, as saved (pixels), with its number enlarged beside it; Previous
    // and Next go through every page (a page without a number says so); it follows the settings; a refused setting folds
    // the pictures away and its sentence is shown once (under the preview, then only in the status line after Save PDF)
    const { ctx, pg } = await open();
    await pg.setInputFiles('#file', F['grid.pdf']);
    const drawn = (page) => poll(pg, (p) => { const b = document.querySelector('.pn-preview'); return b.dataset.page === p && b.querySelector('.pn-frame canvas') && b.querySelector('.pn-zoom canvas, .pn-zoom .pn-bare') ? document.getElementById('pn-preview-cap').textContent : null; }, String(page));
    const state = () => pg.evaluate(() => ({ where: document.getElementById('pn-where').textContent, prev: document.getElementById('pn-prev').disabled, next: document.getElementById('pn-next').disabled,
      zoom: !!document.querySelector('.pn-zoom canvas'), bare: (document.querySelector('.pn-zoom .pn-bare') || {}).textContent || null, label: document.querySelector('.pn-zoom').getAttribute('aria-label') }));
    assert.equal(await drawn(1), 'Page 1 of 32, numbered “1” by the same steps as Save PDF. Change a setting and it is drawn again.');
    assert.deepEqual(await state(), { where: 'Page 1 of 32', prev: true, next: false, zoom: true, bare: null, label: 'The number on page 1, “1”, enlarged' });
    { // the enlarged part: the number's digits are many pixels tall (a 10 pt number on the 360 px page picture is about 4)
      const tall = await pg.evaluate(() => { const c = document.querySelector('.pn-zoom canvas'), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data; let y0 = Infinity, y1 = -1; for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 100) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); } } return (y1 - y0 + 1) / (c.width / c.clientWidth); });
      assert.ok(tall >= 14, 'enlarged number height in CSS px: ' + tall);
      out.push(`enlarged number ${tall.toFixed(0)} px tall`);
    }
    await pg.fill('#pn-skip', '3'); assert.ok(await drawn(4), 'preview follows Skip');
    await pg.click('#pn-prev');
    assert.equal(await drawn(3), 'Page 3 of 32 gets no number with these settings (skipped, or not in Pages). Previous page and Next page show the others.');
    { const st = await state(); assert.ok(st.where === 'Page 3 of 32' && !st.zoom && st.bare === 'No number on this page.' && !st.prev && !st.next, JSON.stringify(st)); }
    await pg.fill('#pn-skip', '0'); await pg.fill('#ranges', '6-'); assert.ok(await drawn(6), 'preview follows Pages (page 6: A4 turned 180 with a CropBox)');
    for (const [fill, re] of [[['#ranges', '9-3'], /^The page range "9-3" is not valid/], [['#pn-start', ''], /^Start at takes a whole number/]]) {
      await pg.fill(...fill);
      const r = await poll(pg, (src) => { const b = document.querySelector('.pn-preview'); const t = document.getElementById('pn-preview-cap').textContent; return !b.querySelector('canvas') && new RegExp(src).test(t) ? t : null; }, re.source);
      assert.ok(r, `preview with ${fill.join(' ')}`);
      const folded = await pg.evaluate(() => [document.querySelector('.pn-view').getBoundingClientRect().height, document.querySelector('.pn-bar').getBoundingClientRect().height]);
      assert.deepEqual(folded, [0, 0], 'no empty preview boxes with a refused setting');
      await pg.click('#run'); await pg.waitForSelector('#status.err'); await pg.waitForTimeout(600);
      assert.equal(await pg.$eval('#status', (e) => e.textContent.replace(/^The task did not finish\. /, '')), r, 'the same sentence as Save PDF');
      assert.equal(await pg.$eval('#pn-preview-cap', (e) => e.textContent), '', 'the sentence once: only in the status line after Save PDF');
    }
    await pg.fill('#pn-start', '1'); await pg.fill('#ranges', '6-'); await drawn(6);
    const before = await pg.$eval('.pn-frame canvas', (c) => c.toDataURL());
    await pg.selectOption('#pn-pos', 'top-left'); await pg.selectOption('#pn-format', OF); await pg.selectOption('#pn-size', '18');
    assert.ok(await poll(pg, (b) => { const c = document.querySelector('.pn-frame canvas'); return c && c.toDataURL() !== b && document.querySelector('.pn-preview').dataset.page === '6'; }, before), 'preview drawn again for the place, format and size');
    await pg.click('#pn-next'); await drawn(7); await pg.click('#pn-next'); await drawn(8); // page 8: A4 turned 270 with a CropBox
    assert.equal((await state()).label, 'The number on page 8, “Page 8 of 32”, enlarged');
    await pg.waitForTimeout(500);
    await pg.click('#run'); await pg.waitForSelector('#status.ok');
    const buf = await blobOf(pg, await pg.$eval('#output a.dl', (a) => a.href));
    const diff = await pg.evaluate(async (b64) => {
      const m = await import('/assets/pdf-preview.js');
      const shown = document.querySelector('.pn-frame canvas');
      const { pdfjs, worker } = await m.loadPdfjs();
      const u = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const task = m.openByRanges(pdfjs, worker, new Blob([u]), false);
      const page = await (await task.promise).getPage(8);
      const c = await m.drawPage(page, +document.querySelector('.pn-preview').dataset.size);
      await task.destroy();
      if (c.width !== shown.width || c.height !== shown.height) return { size: [c.width, c.height, shown.width, shown.height] };
      const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, b = shown.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let s = 0, ink = 0; for (let i = 0; i < a.length; i += 4) { s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); if (b[i] < 128) ink++; }
      return { mean: s / (a.length / 4 * 3), ink };
    }, buf.toString('base64'));
    assert.ok(diff.mean !== undefined && diff.mean < 1 && diff.ink > 30, 'preview = page 8 of the saved file: ' + JSON.stringify(diff));
    const f = path.join(tmp, 'pv.pdf'); fs.writeFileSync(f, buf);
    const row = await J.judge(L, F['grid.pdf'], f, 8, { words: 'Page 8 of 32', size: 18, pos: 'top-left', margin: 10 * MM }, tmp); J.forget();
    assert.ok(row.ok, 'the previewed page, judged: ' + JSON.stringify(row));
    // an encrypted PDF and a file that is not a PDF: no empty boxes, the sentence Save PDF gives
    for (const [file, re] of [['enc.pdf', /enc\.pdf is encrypted/], ['corrupt.pdf', /corrupt\.pdf could not be read as a PDF/]]) {
      await pg.goto(base + URL_PATH, { waitUntil: 'networkidle' });
      await pg.setInputFiles('#file', path.join(FIX, file));
      assert.ok(await poll(pg, (src) => new RegExp(src).test(document.getElementById('pn-preview-cap').textContent) && document.querySelector('.pn-view').getBoundingClientRect().height === 0, re.source), 'preview of ' + file);
    }
    await ctx.close();
    out.push(`preview = page 8 of the saved file after Next (mean difference ${diff.mean.toFixed(3)} of 255, ${diff.ink} dark pixels), a page without a number says so, follows Skip, Pages, place, format and size; refused settings and unreadable files fold the preview, the sentence shown once`);
  }
  { // 360 and 1280 px with the preview: no sideways scroll, options >= 48 px at 360, Save PDF on screen after choosing; axe
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [w, h, mob, scheme] of [[360, 740, true, 'light'], [1280, 800, false, 'light'], [1280, 800, false, 'dark'], [320, 640, true, 'dark']]) {
      const { ctx, pg } = await open({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob, colorScheme: scheme });
      await pg.setInputFiles('#file', F['three.pdf']); await pg.waitForTimeout(300);
      const runOn = await pg.evaluate(() => { const r = document.getElementById('run').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
      await pg.selectOption('#pn-format', 'custom'); await pg.fill('#pn-custom', 'Página {n} — {total}');
      assert.ok(await poll(pg, () => !!document.querySelector('.pn-frame canvas')), `${w} px: preview drawn`);
      const m = await pg.evaluate((mob) => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
        small: mob ? [...document.querySelectorAll('.options select, .options input:not([type=checkbox])')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 47.5).map((e) => e.id) : [] }), mob);
      assert.deepEqual({ ...m, runOn }, { hscroll: 0, small: [], runOn: true }, `${w} px: ${JSON.stringify(m)} Save PDF on screen after choosing: ${runOn}`);
      await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${w} px add-page-numbers with the preview: ${v.join(' | ')}`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways scroll, inputs >= 48 px on phones, Save PDF on screen after choosing, axe 0 with the preview (light, dark)');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('add-page-numbers: ' + out.join('; '));
}

module.exports = { pageNumbersChecks };
