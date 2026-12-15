// Browser checks for Crop PDF (called from e2e.cjs, section crop-pdf). The engine is checked in Node by tests/crop-pdf.mjs;
// here the page: the margin fields move the box and the box (mouse and keys) fills the fields; Save PDF writes the crop
// box the screen showed (read back with Poppler pdfinfo -box), on all pages, this page or the pages listed, on turned
// pages as they are shown; Find white margins; the text cut off is still in the file; refusals and notes; 360 and
// 1280 px without sideways scroll, axe light and dark. Console errors and requests to other hosts go to e2e.cjs's lists.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');

const MM = 72 / 25.4;
async function cropPdfChecks({ browser, base, results, external, errors, axeJs, fix }) {
  const URL_ = `${base}/en/crop-pdf/`, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-crop-e2e-'));
  const said = [];
  const open = async (file, viewport = { width: 1280, height: 800 }, more = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport, ...more }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`crop-pdf: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`crop-pdf: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    if (file) { await pg.setInputFiles('#file', path.isAbsolute(file) ? file : path.join(fix, file)); await pg.waitForSelector('.crop-stage:not([hidden])', { timeout: 20000 }); }
    return [ctx, pg];
  };
  const fields = (pg) => pg.evaluate(() => ['top', 'right', 'bottom', 'left'].map((k) => Number(document.getElementById('cp-' + k).value)));
  const setFields = async (pg, [t, r, b, l]) => { for (const [k, v] of [['top', t], ['right', r], ['bottom', b], ['left', l]]) await pg.fill('#cp-' + k, String(v)); };
  const save = async (pg) => {
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    const href = await pg.$eval('#output a.dl', (a) => a.href).catch(() => null);
    let buf = null;
    if (href) buf = Buffer.from(await pg.evaluate(async (h) => { const b = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, href), 'base64');
    return { ok: /\bok\b/.test(cls), st, buf, link: await pg.$eval('#output .err-link a', (a) => a.getAttribute('href')).catch(() => null) };
  };
  // Poppler: page -> { MediaBox, CropBox, rot }
  const boxes = (buf) => {
    const f = path.join(tmp, 'b.pdf'); fs.writeFileSync(f, buf); const out = {};
    for (const line of execFileSync('pdfinfo', ['-box', '-f', '1', '-l', '999', f], { encoding: 'utf8' }).split('\n')) {
      const m = /^Page\s+(\d+)\s+(MediaBox|CropBox):\s+([-\d.\s]+)$/.exec(line); if (m) (out[m[1]] ||= {})[m[2]] = m[3].trim().split(/\s+/).map(Number);
    }
    return out;
  };
  const near = (a, b, tol) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

  { // numbers -> box; Save PDF -> crop box on every page; the text cut off is still read from the file
    const [ctx, pg] = await open('three.pdf'); // 3 pages of 400 x 500 pt, "Three page N" at x 40, y 400
    await setFields(pg, [10, 20, 30, 40]);
    const g = await pg.evaluate(() => { const c = document.querySelector('.crop-canvas').getBoundingClientRect(), b = document.getElementById('cp-box').getBoundingClientRect(); return { k: c.width / 400, l: b.left - c.left, t: b.top - c.top, w: b.width, h: b.height }; });
    assert.ok(near([g.l, g.t, g.w, g.h], [40 * MM * g.k, 10 * MM * g.k, (400 - 60 * MM) * g.k, (500 - 40 * MM) * g.k], 1.5), 'crop-pdf: the box follows the fields ' + JSON.stringify(g));
    const r = await save(pg);
    assert.ok(r.ok && /3 of 3 pages cropped\. The parts outside the box are hidden, not deleted: they are still in the file\./.test(r.st), r.st);
    const bx = boxes(r.buf), want = [40 * MM, 30 * MM, 400 - 20 * MM, 500 - 10 * MM];
    for (const p of ['1', '2', '3']) { assert.ok(near(bx[p].CropBox, want, 0.02), `crop-pdf page ${p}: CropBox ${bx[p].CropBox} want ${want}`); assert.deepEqual(bx[p].MediaBox, [0, 0, 400, 500], 'MediaBox kept'); }
    const f = path.join(tmp, 'c.pdf'); fs.writeFileSync(f, r.buf);
    const plain = execFileSync('pdftotext', ['-f', '1', '-l', '1', f, '-'], { encoding: 'utf8' }), words = execFileSync('pdftotext', ['-cropbox', '-bbox', '-f', '1', '-l', '1', f, '-'], { encoding: 'utf8' });
    assert.ok(/Three page 1/.test(plain) && !/>Three</.test(words), 'crop-pdf: the cut-off text is still read by pdftotext, and lies outside the crop box');
    said.push('fields -> box, CropBox = fields on 3 pages (pdfinfo -box), cut-off text still read by pdftotext');
    await ctx.close();
  }
  { // box -> numbers: dragging a new box, then keys; This page only on page 2
    const [ctx, pg] = await open('three.pdf');
    const c = await pg.$eval('.crop-canvas', (e) => e.getBoundingClientRect().toJSON());
    await pg.mouse.move(c.x + c.width * 0.25, c.y + c.height * 0.2); await pg.mouse.down();
    await pg.mouse.move(c.x + c.width * 0.75, c.y + c.height * 0.6, { steps: 5 }); await pg.mouse.up();
    const v = await fields(pg), pxmm = 400 / MM / c.width; // mm per CSS pixel
    assert.ok(near(v, [500 / MM * 0.2, 400 / MM * 0.25, 500 / MM * 0.4, 400 / MM * 0.25], 2 * pxmm + 0.1), 'crop-pdf: dragged box -> fields ' + v);
    await setFields(pg, [10, 10, 10, 10]);
    await pg.focus('#cp-box');
    await pg.keyboard.press('ArrowRight'); assert.deepEqual(await fields(pg), [10, 9, 10, 11], 'ArrowRight moves the box 1 mm');
    await pg.keyboard.press('Shift+ArrowLeft'); assert.deepEqual(await fields(pg), [10, 10, 10, 11], 'Shift+ArrowLeft narrows it 1 mm');
    await pg.keyboard.press('Control+ArrowDown'); assert.deepEqual(await fields(pg), [10.1, 10, 9.9, 11], 'Ctrl+ArrowDown moves it 0.1 mm');
    await pg.selectOption('#cp-unit', 'pt'); const pt = await fields(pg);
    assert.ok(near(pt, [10.1 * MM, 10 * MM, 9.9 * MM, 11 * MM], 0.06), 'unit points ' + pt);
    await pg.selectOption('#cp-unit', 'mm');
    await pg.click('#cp-next');
    for (let t = Date.now(); Date.now() - t < 5000 && !/^Page 2 of 3\./.test(await pg.$eval('#cp-info', (e) => e.textContent)); await pg.waitForTimeout(50));
    await pg.selectOption('#cp-scope', 'this');
    const r = await save(pg);
    assert.ok(r.ok && /1 of 3 pages cropped/.test(r.st), r.st);
    const bx = boxes(r.buf);
    assert.ok(near(bx['2'].CropBox, [11 * MM, 9.9 * MM, 400 - 10 * MM, 500 - 10.1 * MM], 0.02), 'This page only: page 2 ' + bx['2'].CropBox);
    assert.ok(near(bx['1'].CropBox, [0, 0, 400, 500], 0) && near(bx['3'].CropBox, [0, 0, 400, 500], 0), 'pages 1 and 3 unchanged');
    said.push('drag -> fields, arrows / Shift / Ctrl steps, points, This page only');
    await ctx.close();
  }
  { // Pages listed; a list outside the file is refused in words
    const [ctx, pg] = await open('three.pdf');
    await pg.fill('#cp-top', '10'); await pg.selectOption('#cp-scope', 'list');
    await pg.fill('#ranges', '5');
    let r = await save(pg); assert.ok(!r.ok && /The page range "5" is outside this PDF, which has pages 1 to 3\./.test(r.st), r.st);
    await pg.fill('#ranges', '2-');
    r = await save(pg); assert.ok(r.ok && /2 of 3 pages cropped/.test(r.st), r.st);
    const bx = boxes(r.buf);
    assert.ok(near(bx['1'].CropBox, [0, 0, 400, 500], 0) && near(bx['2'].CropBox, [0, 0, 400, 500 - 10 * MM], 0.02) && near(bx['3'].CropBox, [0, 0, 400, 500 - 10 * MM], 0.02), 'Pages listed 2-: ' + JSON.stringify(bx));
    said.push('Pages listed (2-), a page outside refused');
    await ctx.close();
  }
  { // turned pages: rot.pdf (/Rotate 90, -90, 45, 450 and 180 from the page tree; widths 300 + 10 i, height 400): 20 mm
    // off the top as shown goes to the page's own left (90), right (270), top (0) or bottom (180)
    const [ctx, pg] = await open('rot.pdf');
    await pg.fill('#cp-top', '20');
    const r = await save(pg); assert.ok(r.ok, r.st);
    const bx = boxes(r.buf), m = 20 * MM;
    const want = [[m, 0, 300, 400], [0, 0, 310 - m, 400], [0, 0, 320, 400 - m], [m, 0, 330, 400], [0, m, 340, 400]];
    want.forEach((w, i) => assert.ok(near(bx[String(i + 1)].CropBox, w, 0.02), `turned page ${i + 1}: CropBox ${bx[String(i + 1)].CropBox} want ${w}`));
    // margins that leave too little of a smaller page: refused, naming the page
    await pg.selectOption('#cp-unit', 'pt'); await setFields(pg, [0, 0, 0, 390]);
    const e = await save(pg);
    assert.ok(!e.ok && /^The task did not finish\. Page 3 of rot\.pdf is 112\.9 × 141\.1 mm, and these margins leave less than 1 mm of it, so nothing was saved\./.test(e.st), e.st);
    said.push('turned pages 90/270/0/90/180: top margin on the side shown on top; too-small page refused');
    await ctx.close();
  }
  { // Find white margins, a box for each page: a page with one black rectangle, upright and turned
    const L = await import(path.join(__dirname, '../node_modules/pdf-lib/dist/pdf-lib.esm.js'));
    const d = await L.PDFDocument.create();
    d.addPage([400, 500]).drawRectangle({ x: 100, y: 150, width: 200, height: 250, color: L.rgb(0, 0, 0) });
    const p2 = d.addPage([400, 500]); p2.drawRectangle({ x: 50, y: 60, width: 120, height: 300, color: L.rgb(0.2, 0.2, 0.2) }); p2.node.set(L.PDFName.of('Rotate'), L.PDFNumber.of(90));
    const f = path.join(tmp, 'ink.pdf'); fs.writeFileSync(f, await d.save());
    const [ctx, pg] = await open(f);
    await pg.selectOption('#cp-unit', 'pt'); await pg.click('#cp-find');
    for (let t = Date.now(); Date.now() - t < 20000 && !/a box for each page/.test(await pg.$eval('#cp-info', (e) => e.textContent)); await pg.waitForTimeout(100));
    const v = await fields(pg); // page 1: ink 100..300 x 150..400 -> margins t 100, r 100, b 150, l 100, less 3 pt
    assert.ok(near(v, [97, 97, 147, 97], 1), 'Find white margins page 1: ' + v);
    const r = await save(pg); assert.ok(r.ok && /2 of 2 pages cropped/.test(r.st), r.st);
    const bx = boxes(r.buf);
    assert.ok(near(bx['1'].CropBox, [97, 147, 303, 403], 1), 'found box page 1: ' + bx['1'].CropBox);
    assert.ok(near(bx['2'].CropBox, [47, 57, 173, 363], 1), 'found box page 2 (turned): ' + bx['2'].CropBox);
    said.push('Find white margins on an upright and a turned page: within 1 pt of the ink plus 3 pt');
    await ctx.close();
  }
  { // refusals and notes
    const [ctx, pg] = await open(null);
    await pg.setInputFiles('#file', path.join(fix, 'three.pdf'));
    let r = await save(pg); assert.ok(!r.ok && /Nothing to crop: every margin is 0\./.test(r.st), r.st);
    await pg.setInputFiles('#file', path.join(fix, 'enc.pdf'));
    for (let t = Date.now(); Date.now() - t < 10000 && !/enc\.pdf is encrypted/.test(await pg.$eval('#cp-info', (e) => e.textContent)); await pg.waitForTimeout(100));
    assert.ok(/enc\.pdf is encrypted/.test(await pg.$eval('#cp-info', (e) => e.textContent)), 'encrypted: said on choosing');
    await pg.fill('#cp-top', '5');
    r = await save(pg); assert.ok(!r.ok && /enc\.pdf is encrypted/.test(r.st) && r.link === '/en/unlock-pdf/', 'encrypted on Save: ' + r.st + ' ' + r.link);
    await pg.setInputFiles('#file', path.join(fix, 'corrupt.pdf'));
    r = await save(pg); assert.ok(!r.ok && /corrupt\.pdf could not be read as a PDF/.test(r.st), r.st);
    await pg.setInputFiles('#file', path.join(fix, 'nopages.pdf'));
    r = await save(pg); assert.ok(!r.ok && /nopages\.pdf has no pages, so there is nothing to crop\./.test(r.st), r.st);
    await pg.setInputFiles('#file', path.join(fix, 'signed.pdf'));
    await pg.fill('#cp-top', '5');
    r = await save(pg); assert.ok(r.ok && /signed\.pdf has a digital signature/.test(r.st), r.st);
    said.push('all margins 0, encrypted (on choosing and on Save, with the Unlock PDF link), not a PDF, no pages: said; signature note');
    await ctx.close();
  }
  { // 360 and 1280 px: no sideways scroll, every field and select at least 48 px (40 px with a mouse on a wide screen,
    // 2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드": the query of style.css, read back from the page, so the
    // query tried here is the one the page uses; 1280 px with a touch screen too, which keeps 48 px); axe light and dark
    // with a page drawn
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
    for (const [w, h, touch] of [[360, 740, false], [1280, 800, false], [1280, 800, true]]) {
      const [ctx, pg] = await open('three.pdf', { width: w, height: h }, { hasTouch: touch });
      await setFields(pg, [10, 10, 10, 10]);
      const m = await pg.evaluate((MQ) => { const fine = matchMedia(MQ).matches, lim = fine ? 39.5 : 47.5; return { hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, fine,
        sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))],
        small: [...document.querySelectorAll('.options label, .options select, .options input')].filter((e) => e.getClientRects().length && e.checkVisibility()).map((e) => [e.id || e.textContent.trim().slice(0, 20), e.getBoundingClientRect()]).filter(([, r]) => r.height < lim || r.width < 47.5).map(([n, r]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)} (want ${lim} tall)`) }; }, MQ);
      const at = `crop-pdf ${w} px${touch ? ' touch' : ''}`;
      assert.deepEqual(m.sheetMq, [MQ], `${at}: style.css has its mouse-and-wide-screen rules under the query tried here`);
      assert.equal(m.fine, w >= 768 && !touch, `${at}: the mouse-and-wide-screen query ${w >= 768 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
      assert.deepEqual({ hscroll: m.hscroll, small: m.small }, { hscroll: 0, small: [] }, `${at}: ${JSON.stringify(m)}`);
      if (touch) { await ctx.close(); continue; } // (the touch context: sizes only)
      for (const scheme of ['light', 'dark']) {
        await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${scheme} ${w} px crop-pdf with a page and a box: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    said.push('360 and 1280 px: no sideways scroll, controls >= 48 px (>= 40 px with a mouse at 1280 px, 48 px at 1280 px with touch), axe 0 light/dark');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('crop-pdf: ' + said.join('; '));
}
module.exports = { cropPdfChecks };
