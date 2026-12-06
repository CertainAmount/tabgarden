// The result preview (src/result-preview.js, 2026-12-01): what the page shows next to the download links is the result
// itself. For each tool that has it, the numbers on the preview are read back from the saved files: picture sizes,
// page counts, which pages went into which part; Watermark PDF's page before saving is compared pixel by pixel with the
// same page of the saved file. Also: "Show more", Split PDF's ✂ marks by mouse and keys and the Pages field kept in step,
// a 300-page file drawn only near the screen, the sound player, no sideways scroll at 360 and 1280 px, no layout shift
// after a run, 0 requests to other hosts, 0 console errors (collected by e2e.cjs).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const path = require('path'), fs = require('fs'), os = require('os');
const assert = require('assert/strict');
const { execFileSync } = require('child_process');

const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
const jpgSize = (b) => { let o = 2; while (o < b.length) { const m = b.readUInt16BE(o), l = b.readUInt16BE(o + 2); if (m >= 0xffc0 && m <= 0xffc3) return [b.readUInt16BE(o + 7), b.readUInt16BE(o + 5)]; o += 2 + l; } return null; };
const webpSize = (b) => { const t = b.toString('latin1', 12, 16); if (t === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]; if (t === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; } return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)]; };
const imgSize = (b) => (b[0] === 0x89 ? pngSize(b) : b[0] === 0xff ? jpgSize(b) : webpSize(b));

exports.resultPreviewChecks = async ({ browser, base, results, external, errors, FIX, HEIC_DIR, ROOT, axeJs }) => {
  const axeSrc = fs.readFileSync(axeJs, 'utf8');
  const { PDFDocument, StandardFonts } = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rp-e2e-'));
  const makePdf = async (n, name) => {
    const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= n; i++) d.addPage([300, 400]).drawText(`Page ${i}`, { x: 40, y: 300, size: 40, font: f });
    const p = path.join(tmp, name); fs.writeFileSync(p, await d.save()); return p;
  };
  const fifteen = await makePdf(15, 'fifteen.pdf'), twelve = await makePdf(12, 'twelve.pdf'), big = await makePdf(300, 'three-hundred.pdf');
  const pdfPages = async (buf) => (await PDFDocument.load(buf)).getPageCount();
  const texts = (buf) => { const f = path.join(tmp, 'part.pdf'); fs.writeFileSync(f, buf); return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).split('\f').map((t) => t.trim()).filter(Boolean); };
  const out = [];

  async function open(id, { w = 1280, h = 800, mob = false } = {}) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob, acceptDownloads: true });
    const pg = await ctx.newPage();
    pg.on('request', (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.hostname !== '127.0.0.1') external.push(r.url()); });
    pg.on('pageerror', (e) => errors.push(`result-preview ${id}: ${e}`));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push(`result-preview ${id}: ${m.text()}`); });
    await pg.addInitScript(() => { window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' });
    return { ctx, pg };
  }
  const poll = (pg, fn, arg, ms = 15000) => WAIT.poll(pg, fn, arg, ms, 100); // tests/wait.cjs
  async function runIt(pg) {
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
    assert.ok(/\bok\b/.test(st), st);
    const links = await pg.$$eval('#output a.dl', (as) => as.map((a) => ({ href: a.href, name: a.getAttribute('download') })));
    const files = [];
    for (const l of links) {
      const b64 = await pg.evaluate(async (h) => { const u = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }, l.href);
      files.push({ name: l.name, buf: Buffer.from(b64, 'base64') });
    }
    return files;
  }
  // every cell of the preview drawn (a canvas) or the wait is over; returns the cells' data and the box's
  const cellsOf = (pg) => poll(pg, () => {
    const box = document.querySelector('#output [data-result-preview]');
    if (!box) return null;
    const cells = [...box.querySelectorAll('.rp-cell, .rp-pair')];
    if (!cells.length || cells.some((c) => !c.querySelector('canvas') || (c.dataset.w === undefined && c.dataset.pages === undefined && !c.classList.contains('rp-page')))) return null;
    return { kind: box.dataset.resultPreview, count: +box.dataset.count, pages: box.dataset.pages, cells: cells.map((c) => ({ name: c.dataset.name, w: +c.dataset.w, h: +c.dataset.h, bytes: +c.dataset.bytes, pages: c.dataset.pages === undefined ? null : +c.dataset.pages, text: c.textContent })) };
  });
  // the page still: the shift count, the page height, the pictures and the file list's height the same for 10 frames
  // (tests/wait.cjs settled), and at least minMs
  const calm = (pg, minMs) => WAIT.settled(pg, () => [window.__ls, document.scrollingElement.scrollHeight, document.querySelectorAll('canvas, img').length, (document.getElementById('filelist') || document.body).getBoundingClientRect().height], null, { frames: 10, minMs, ms: 15000 });
  const layout = (pg) => pg.evaluate(() => ({ hscroll: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, ls: window.__ls }));

  // ---------- photos with an EXIF orientation (1 to 8): drawn upright, whole, on the input side and the result side ----------
  // Each sample shows a 600 x 400 picture with a coloured block in each corner (red top left, green top right, blue
  // bottom left, yellow bottom right) once its orientation is applied; the pixels are stored turned the other way and the
  // EXIF tag says how to turn them back. Review 2026-12-01: pictures of orientation 5 to 8 came out squeezed with the
  // lower part transparent (input pictures) when a turned bitmap was resized again with createImageBitmap.
  const ORIENT = path.join(tmp, 'orient'); fs.mkdirSync(ORIENT);
  {
    const ctx = await browser.newContext(); const pg = await ctx.newPage();
    for (let o = 1; o <= 8; o++) {
      const b64 = await pg.evaluate(async (o) => {
        const W = 600, H = 400, base = document.createElement('canvas'); base.width = W; base.height = H;
        const x = base.getContext('2d'); x.fillStyle = '#808080'; x.fillRect(0, 0, W, H);
        [['#ff0000', 0, 0], ['#00c800', 450, 0], ['#0000ff', 0, 300], ['#ffdc00', 450, 300]].forEach(([c, a, b]) => { x.fillStyle = c; x.fillRect(a, b, 150, 100); });
        // displayed (x, y) -> stored position: the inverse of what the orientation tag tells a viewer to do
        const T = { 1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, W, 0], 3: [-1, 0, 0, -1, W, H], 4: [1, 0, 0, -1, 0, H], 5: [0, 1, 1, 0, 0, 0], 6: [0, -1, 1, 0, 0, W], 7: [0, -1, -1, 0, H, W], 8: [0, 1, -1, 0, H, 0] }[o];
        const st = document.createElement('canvas'); [st.width, st.height] = o >= 5 ? [H, W] : [W, H];
        const y = st.getContext('2d'); y.setTransform(...T); y.drawImage(base, 0, 0);
        const blob = await new Promise((r) => st.toBlob(r, 'image/jpeg', 0.95));
        const u = new Uint8Array(await blob.arrayBuffer()); let str = ''; for (let i = 0; i < u.length; i += 0x8000) str += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(str);
      }, o);
      const src = Buffer.from(b64, 'base64');
      const tiff = Buffer.concat([Buffer.from('MM\x00\x2a', 'latin1'), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0])]);
      const app1 = Buffer.concat([Buffer.from('Exif\x00\x00', 'latin1'), tiff]), len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2);
      fs.writeFileSync(path.join(ORIENT, `o${o}.jpg`), Buffer.concat([src.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, app1, src.subarray(2)]));
    }
    await ctx.close();
  }
  const ORIENT_FILES = [1, 2, 3, 4, 5, 6, 7, 8].map((o) => path.join(ORIENT, `o${o}.jpg`));
  // a canvas's share of transparent pixels and the colour near each corner (inset 12 %): R G B Y, or - for none of them
  const LOOK = (sel) => [...document.querySelectorAll(sel)].map((c) => {
    const x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height).data; let t = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) t++;
    const at = (fx, fy) => { const p = x.getImageData(Math.floor(fx * (c.width - 1)), Math.floor(fy * (c.height - 1)), 1, 1).data; const [r, g, b] = p;
      return r > 180 && g > 180 && b < 120 ? 'Y' : r > 180 && g < 100 && b < 100 ? 'R' : g > 150 && r < 100 && b < 100 ? 'G' : b > 180 && r < 100 && g < 100 ? 'B' : '-'; };
    return { transparent: +(t / (d.length / 4)).toFixed(3), corners: [at(0.06, 0.06), at(0.94, 0.06), at(0.06, 0.94), at(0.94, 0.94)].join(''), ratio: +(c.width / c.height).toFixed(2) };
  });
  const UPRIGHT = { transparent: 0, corners: 'RGBY', ratio: 1.5 };
  const ratioOk = (l) => l.map((v) => ({ ...v, ratio: Math.abs(v.ratio - 1.5) < 0.04 ? 1.5 : v.ratio }));
  { // the samples themselves: the browser shows each upright (what the tools must match)
    const ctx = await browser.newContext(); const pg = await ctx.newPage();
    await pg.setContent('<input type=file id=f multiple>'); await pg.setInputFiles('#f', ORIENT_FILES);
    const shown = await pg.evaluate(async () => { const out = []; for (const f of document.getElementById('f').files) { const u = URL.createObjectURL(f), i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); c.className = 'probe'; document.body.append(c); out.push([i.naturalWidth, i.naturalHeight]); URL.revokeObjectURL(u); } return out; });
    assert.deepEqual(shown, Array(8).fill([600, 400]), 'orientation samples: shown 600 x 400');
    assert.deepEqual(ratioOk(await pg.evaluate(LOOK, 'canvas.probe')), Array(8).fill(UPRIGHT), 'orientation samples: shown upright');
    await ctx.close();
  }
  for (const dpr of [1, 2]) { // Compress Image: Before (the input) and After (the saved result), both upright and whole
    const ctx = await browser.newContext({ deviceScaleFactor: dpr, acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`result-preview orientation compress-image: ${e}`));
    await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', ORIENT_FILES);
    await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
    await poll(pg, () => document.querySelectorAll('#output .rp-pair .rp-half canvas').length === 16);
    const halves = await pg.evaluate(LOOK, '#output .rp-pair .rp-half canvas');
    const sizes = await pg.$$eval('#output .rp-pair', (l) => l.map((p) => [...p.querySelectorAll('.rp-meta')].map((m) => m.firstChild.textContent).join(' / ')));
    assert.deepEqual(ratioOk(halves), Array(16).fill(UPRIGHT), `compress-image orientation 1-8 at DPR ${dpr}, Before and After: ` + JSON.stringify(halves));
    assert.deepEqual(sizes, Array(8).fill('600 × 400 px / 600 × 400 px'), 'compress-image: sizes with the orientation applied');
    // the saved results, opened as browsers show them: the same corners as their After pictures
    const saved = await pg.evaluate(async () => { const out = []; for (const a of [...document.querySelectorAll('#output a.dl')].filter((x) => !x.dataset.all)) { const b = await (await fetch(a.href)).blob(); const u = URL.createObjectURL(b), i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); c.className = 'saved'; document.body.append(c); URL.revokeObjectURL(u); } return out; });
    void saved;
    assert.deepEqual(ratioOk(await pg.evaluate(LOOK, 'canvas.saved')), Array(8).fill(UPRIGHT), 'compress-image: saved results upright');
    await ctx.close();
  }
  for (const dpr of [1, 2]) { // Images to PDF: the list pictures (the inputs) and the PDF's pages (the result)
    const ctx = await browser.newContext({ deviceScaleFactor: dpr, acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`result-preview orientation images-to-pdf: ${e}`));
    await pg.goto(`${base}/en/images-to-pdf/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', ORIENT_FILES);
    await poll(pg, () => document.querySelectorAll('#filelist .fthumb canvas').length === 8);
    const list = await pg.evaluate(LOOK, '#filelist .fthumb canvas');
    assert.deepEqual(ratioOk(list), Array(8).fill(UPRIGHT), `images-to-pdf list pictures, orientation 1-8 at DPR ${dpr}: ` + JSON.stringify(list));
    assert.deepEqual(await pg.$$eval('#filelist .fmeta', (l) => l.map((e) => e.textContent)), Array(8).fill('600 × 400 px'), 'images-to-pdf list sizes with the orientation applied');
    await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 });
    await poll(pg, () => document.querySelectorAll('#output .rp-page canvas').length === 8);
    const pages = await pg.evaluate(LOOK, '#output .rp-page canvas');
    assert.deepEqual(ratioOk(pages), Array(8).fill(UPRIGHT), `images-to-pdf result pages, orientation 1-8 at DPR ${dpr}: ` + JSON.stringify(pages));
    await ctx.close();
  }
  out.push('EXIF orientation 1-8 (made here, corner colours): Compress Image Before and After, the saved files, Images to PDF list pictures and result pages all upright, 0 transparent, 600 x 400, at DPR 1 and 2');

  { // PDF to Images: one cell per page, each the size of its saved PNG; 15 pages: 12 shown, "Show 3 more"
    const { ctx, pg } = await open('pdf-to-images');
    await pg.setInputFiles('#file', path.join(FIX, 'three.pdf'));
    const files = await runIt(pg), pngs = files.filter((f) => f.name.endsWith('.png'));
    const p = await cellsOf(pg);
    assert.ok(p && p.kind === 'image' && p.cells.length === 3, 'pdf-to-images preview: ' + JSON.stringify(p));
    p.cells.forEach((c, k) => { assert.equal(c.name, pngs[k].name); assert.deepEqual([c.w, c.h], pngSize(pngs[k].buf), `${c.name}: preview size = saved file`); assert.equal(c.bytes, pngs[k].buf.length); });
    const box = await pg.$eval('#output', (o) => [...o.children].map((e) => e.className || e.tagName).slice(0, 3).join(' | '));
    assert.ok(/^dl-row \| rp/.test(box), 'preview right under the ZIP link: ' + box);
    await pg.setInputFiles('#file', fifteen);
    await runIt(pg);
    const head = () => pg.evaluate(() => ({ cells: document.querySelectorAll('#output .rp-cell').length, more: document.querySelector('#output .rp-more').hidden ? null : document.querySelector('#output .rp-more').textContent, head: document.querySelector('#output .rp-head').textContent }));
    const h1 = await head();
    assert.deepEqual(h1, { cells: 12, more: 'Show 3 more', head: 'Preview of the result: the first 12 of 15.' });
    await pg.click('#output .rp-more');
    assert.deepEqual(await head(), { cells: 15, more: null, head: 'Preview of the result' });
    await ctx.close();
    out.push('pdf-to-images: 3 cells = 3 PNGs (names, pixel sizes, bytes), under the ZIP link; 15 pages: 12 then Show 3 more');
  }
  { // HEIC to JPG (AVIF and WebP here: this Chromium has no HEVC decoder): the converted JPGs, their pixel sizes
    const { ctx, pg } = await open('heic-to-jpg');
    await pg.setInputFiles('#file', ['a-1000x750.avif', 'w-1000x750.webp'].map((f) => path.join(HEIC_DIR, f)));
    const files = (await runIt(pg)).filter((f) => f.name.endsWith('.jpg'));
    const p = await cellsOf(pg);
    assert.equal(p.cells.length, 2);
    p.cells.forEach((c, k) => { assert.equal(c.name, files[k].name); assert.deepEqual([c.w, c.h], jpgSize(files[k].buf), c.name); });
    await ctx.close();
    out.push('heic-to-jpg: 2 cells = 2 JPGs (pixel sizes)');
  }
  { // Compress Image: original and result side by side; the after half is the saved file
    const { ctx, pg } = await open('compress-image');
    await pg.setInputFiles('#file', ['a.jpg', 'b.png'].map((f) => path.join(FIX, f)));
    await pg.fill('#quality', '50');
    const files = (await runIt(pg)).filter((f) => !f.name.endsWith('.zip'));
    const p = await cellsOf(pg);
    assert.equal(p.cells.length, 2);
    p.cells.forEach((c, k) => {
      assert.equal(c.name, files[k].name); assert.deepEqual([c.w, c.h], imgSize(files[k].buf), c.name); assert.equal(c.bytes, files[k].buf.length);
      assert.ok(/^.+Before.+After/.test(c.text), 'both halves named: ' + c.text);
    });
    const halves = await pg.$$eval('#output .rp-pair:first-child .rp-half canvas', (l) => l.map((c) => [c.width, c.height]));
    assert.equal(halves.length, 2, 'two pictures in the pair');
    await ctx.close();
    out.push('compress-image: 2 pairs, after half = saved file (pixel size, bytes)');
  }
  { // Images to PDF: a picture and the pixel size of each image in the list; the PDF's pages after Start
    const { ctx, pg } = await open('images-to-pdf');
    const ins = ['a.jpg', 'b.png', 'c.webp'];
    await pg.setInputFiles('#file', ins.map((f) => path.join(FIX, f)));
    const metas = await poll(pg, (n) => { const m = [...document.querySelectorAll('#filelist .fmeta')].map((e) => e.textContent); return document.querySelectorAll('#filelist .fthumb canvas').length === n && m.every(Boolean) ? m : null; }, ins.length);
    assert.deepEqual(metas, ins.map((f) => { const [w, h] = imgSize(fs.readFileSync(path.join(FIX, f))); return `${w.toLocaleString('en-US')} × ${h.toLocaleString('en-US')} px`; }), 'list sizes');
    await pg.click('#filelist li:first-child [data-action=down]');
    assert.deepEqual(await pg.$$eval('#filelist li', (l) => l.map((r) => [r.querySelector('.fname').textContent.split(' · ')[0], !!r.querySelector('.fthumb canvas')])), [['b.png', true], ['a.jpg', true], ['c.webp', true]], 'pictures move with their rows');
    const files = await runIt(pg);
    const p = await poll(pg, () => { const b = document.querySelector('#output [data-result-preview=pages]'); return b && b.dataset.pages && b.querySelectorAll('canvas').length === 3 ? { pages: +b.dataset.pages, cells: b.querySelectorAll('.rp-cell').length } : null; });
    assert.deepEqual(p, { pages: await pdfPages(files[0].buf), cells: 3 }, 'PDF preview pages = saved PDF');
    await ctx.close();
    out.push('images-to-pdf: list pictures and pixel sizes (kept on Down), result pages = saved PDF (3)');
  }
  { // Watermark PDF: page before saving = that page of the saved file, pixel by pixel; it follows the Pages field and
    // the colour
    const { ctx, pg } = await open('watermark-pdf');
    await pg.setInputFiles('#file', path.join(FIX, 'three.pdf'));
    const drawn = (page) => poll(pg, (p) => { const b = document.querySelector('.wm-preview'); return b.dataset.page === p && b.querySelector('canvas') ? document.getElementById('wm-preview-cap').textContent : null; }, String(page));
    assert.equal(await drawn(1), 'Page 1 of 3, as Save PDF will write it. It is drawn again when you change a setting.');
    // Pages that Save PDF would refuse: no old picture left, the sentence Save PDF gives
    for (const [bad, want] of [['9-3', /^The page range "9-3" is not valid/], ['99', /^The page range "99" is outside this PDF, which has pages 1 to 3\./]]) {
      await pg.fill('#ranges', bad);
      const r = await poll(pg, (src) => { const b = document.querySelector('.wm-preview'); const t = document.getElementById('wm-preview-cap').textContent; return !b.querySelector('canvas') && new RegExp(src).test(t) ? t : null; }, want.source);
      assert.ok(r && want.test(r), `watermark preview with Pages "${bad}": ${r}`);
      await pg.fill('#ranges', ''); await pg.click('#run');
      await pg.waitForSelector('#status.ok');
      await pg.fill('#ranges', bad); await pg.click('#run'); await pg.waitForSelector('#status.err');
      assert.equal(await pg.$eval('#status', (e) => e.textContent.replace(/^The task did not finish\. /, '')), r, 'the same sentence as Save PDF');
    }
    await pg.fill('#ranges', '2-3');
    assert.ok(await drawn(2), 'preview follows Pages');
    const before = await pg.$eval('.wm-preview canvas', (c) => c.toDataURL());
    await pg.selectOption('#wm-color', 'red');
    assert.ok(await poll(pg, (b) => { const c = document.querySelector('.wm-preview canvas'); return c && c.toDataURL() !== b; }, before), 'preview drawn again for the colour');
    await pg.waitForTimeout(500);
    const files = await runIt(pg);
    const diff = await pg.evaluate(async (b64) => {
      const m = await import('/assets/pdf-preview.js');
      const shown = document.querySelector('.wm-preview canvas');
      const { pdfjs, worker } = await m.loadPdfjs();
      const u = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const task = m.openByRanges(pdfjs, worker, new Blob([u]), false);
      const page = await (await task.promise).getPage(2);
      const c = await m.drawPage(page, +document.querySelector('.wm-preview').dataset.size);
      await task.destroy();
      if (c.width !== shown.width || c.height !== shown.height) return { size: [c.width, c.height, shown.width, shown.height] };
      const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, b = shown.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let s = 0, red = 0; for (let i = 0; i < a.length; i += 4) { s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); if (b[i] - b[i + 1] > 30) red++; }
      return { mean: s / (a.length / 4 * 3), red };
    }, files[0].buf.toString('base64'));
    assert.ok(diff.mean !== undefined && diff.mean < 1 && diff.red > 50, 'preview = page 2 of the saved file: ' + JSON.stringify(diff));
    await ctx.close();
    out.push(`watermark-pdf: page before saving = page 2 of the saved file (mean difference ${diff.mean.toFixed(3)} of 255, ${diff.red} red pixels), follows Pages and colour`);
  }
  { // Split PDF: ✂ by mouse and keys rewrites Pages; Pages moves the marks; the parts made = what the pages said
    const { ctx, pg } = await open('split-pdf');
    await pg.setInputFiles('#file', path.join(FIX, 'three.pdf'));
    await pg.waitForSelector('.sp-page:nth-child(3) .sp-box canvas', { timeout: 15000 });
    const state = () => pg.evaluate(() => ({ field: document.getElementById('ranges').value, cuts: [...document.querySelectorAll('.sp-cut')].map((b) => b.getAttribute('aria-pressed')), files: [...document.querySelectorAll('.sp-file')].map((e) => e.textContent), plan: document.querySelector('.sp-plan').textContent }));
    assert.deepEqual(await state(), { field: '', cuts: ['false', 'false'], files: ['File 1', 'File 2', 'File 3'], plan: 'Start gives 3 files, one per page.' });
    await pg.click('.sp-page:nth-child(1) .sp-cut');
    assert.deepEqual(await state(), { field: '1; 2-3', cuts: ['true', 'false'], files: ['File 1', 'File 2', 'File 2'], plan: 'Start gives 2 files: pages 1; 2-3.' });
    assert.equal(await pg.getAttribute('.sp-page:nth-child(1) .sp-cut', 'aria-label'), 'Split after page 1');
    // keys: one ✂ in the Tab order, arrows move, Space presses
    assert.deepEqual(await pg.$$eval('.sp-cut', (l) => l.map((b) => b.tabIndex)), [0, -1]);
    await pg.focus('.sp-page:nth-child(1) .sp-cut'); await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('Space');
    assert.deepEqual((await state()).field, '1; 2; 3'); assert.deepEqual(await pg.$$eval('.sp-cut', (l) => l.map((b) => b.tabIndex)), [-1, 0]);
    await pg.keyboard.press('Space');
    assert.equal((await state()).field, '1; 2-3');
    // typing moves the marks; a list that is not in order shows no cut and names the left-out page
    await pg.fill('#ranges', '1-2; 3');
    assert.deepEqual(await state(), { field: '1-2; 3', cuts: ['false', 'true'], files: ['File 1', 'File 1', 'File 2'], plan: 'Start gives 2 files: pages 1-2; 3.' });
    const files = await runIt(pg);
    assert.deepEqual(files.map((f) => f.name), ['three-parts.zip', 'three-part1.pdf', 'three-part2.pdf']);
    assert.deepEqual(texts(files[1].buf), ['Three page 1', 'Three page 2']); assert.deepEqual(texts(files[2].buf), ['Three page 3']);
    const p = await cellsOf(pg);
    assert.deepEqual(p.cells.map((c) => [c.name, c.pages]), [['three-part1.pdf', 2], ['three-part2.pdf', 1]], 'parts preview = saved parts');
    await pg.fill('#ranges', '3, 1');
    assert.deepEqual(await state(), { field: '3, 1', cuts: ['false', 'false'], files: ['File 1', 'Left out', 'File 1'], plan: 'Start gives 1 file: pages 3, 1.' });
    // pages out of order: the marks are off and say so before any press; a press changes nothing
    const note = () => pg.$eval('.sp-note', (e) => e.textContent);
    assert.ok(/marks are off while Pages lists a page twice or out of order/.test(await note()), 'note before pressing: ' + await note());
    assert.equal(await pg.getAttribute('.sp-page:nth-child(1) .sp-cut', 'aria-disabled'), 'true');
    await pg.click('.sp-page:nth-child(1) .sp-cut', { force: true });
    assert.equal((await state()).field, '3, 1', 'a press with the marks off changes nothing');
    await pg.fill('#ranges', '1; 9');
    assert.ok(/outside this PDF/.test((await state()).plan), 'a range past the end is said before Start');
    await pg.check('#each'); await pg.fill('#ranges', '1-3');
    assert.deepEqual((await state()).files, ['File 1', 'File 2', 'File 3']);
    await pg.click('.sp-page:nth-child(1) .sp-cut');
    assert.deepEqual([(await state()).field, await pg.isChecked('#each')], ['1-2; 3', false], 'a ✂ joins two one-page files and unticks the box');
    await ctx.close();
  }
  { // Split PDF: a press keeps the pages left out of Pages; only the split at that place changes ("2-3; 7-" on 12 pages)
    const { ctx, pg } = await open('split-pdf');
    await pg.setInputFiles('#file', twelve);
    await pg.waitForSelector('.sp-page:nth-child(12)', { timeout: 15000 });
    const st = () => pg.evaluate(() => ({ field: document.getElementById('ranges').value, pressed: [...document.querySelectorAll('.sp-cut')].map((b, k) => (b.getAttribute('aria-pressed') === 'true' ? k + 1 : 0)).filter(Boolean), out: [...document.querySelectorAll('.sp-page.out')].map((e) => +e.dataset.page), note: document.querySelector('.sp-note').textContent }));
    await pg.fill('#ranges', '2-3; 7-');
    assert.deepEqual(await st(), { field: '2-3; 7-', pressed: [3], out: [1, 4, 5, 6], note: '' });
    await pg.click('.sp-page:nth-child(9) .sp-cut'); // split after 9
    assert.deepEqual(await st(), { field: '2-3; 7-9; 10-12', pressed: [3, 9], out: [1, 4, 5, 6], note: '' });
    await pg.click('.sp-page:nth-child(5) .sp-cut'); // in the left-out stretch between 3 and 7: joins those two files
    assert.deepEqual(await st(), { field: '2-3, 7-9; 10-12', pressed: [9], out: [1, 4, 5, 6], note: '' });
    await pg.click('.sp-page:nth-child(1) .sp-cut'); // page 1 is left out: nothing before the mark to split from
    assert.deepEqual(await st(), { field: '2-3, 7-9; 10-12', pressed: [9], out: [1, 4, 5, 6], note: 'Pages leaves out every page on one side of the mark after page 1, so there is nothing to split there.' });
    const files = await runIt(pg);
    assert.deepEqual(files.map((f) => f.name), ['twelve-parts.zip', 'twelve-part1.pdf', 'twelve-part2.pdf']);
    assert.deepEqual([await pdfPages(files[1].buf), await pdfPages(files[2].buf)], [5, 3], 'parts: pages 2-3 and 7-9, then 10-12');
    await ctx.close();
    out.push('split-pdf: a ✂ keeps left-out pages (2-3; 7- -> 2-3; 7-9; 10-12 -> 2-3, 7-9; 10-12), says when nothing can split, marks off with a note for pages out of order');
  }
  { // a one-page PDF: the plan line in the singular
    const { ctx, pg } = await open('split-pdf');
    await pg.setInputFiles('#file', await makePdf(1, 'one.pdf'));
    assert.equal(await poll(pg, () => document.querySelector('.sp-plan').textContent.startsWith('Start') && document.querySelector('.sp-plan').textContent), 'Start gives 1 file: page 1.');
    await ctx.close();
    out.push('split-pdf: ✂ by mouse and keys (one Tab stop) rewrites Pages, typing moves the marks and the File labels, parts made = the marks (pdftotext), parts preview page counts');
  }
  { // Split PDF, 300 pages: every page listed, pictures only near the screen
    const { ctx, pg } = await open('split-pdf');
    const t0 = Date.now();
    await pg.setInputFiles('#file', big);
    await pg.waitForSelector('.sp-page:nth-child(300)', { timeout: 30000 });
    await pg.waitForSelector('.sp-page:nth-child(1) .sp-box canvas', { timeout: 30000 });
    const ms = Date.now() - t0;
    await pg.waitForTimeout(1500);
    const first = await pg.$$eval('.sp-box canvas', (l) => l.length);
    assert.ok(first > 0 && first < 100, 'pictures drawn at first: ' + first);
    await pg.click('.sp-page:nth-child(150) .sp-cut');
    assert.equal(await pg.inputValue('#ranges'), '1-150; 151-300');
    await ctx.close();
    out.push(`split-pdf 300 pages: listed with the first picture after ${ms} ms, ${first} pictures drawn, ✂ after 150 -> 1-150; 151-300`);
  }
  { // the sound player (for tools that give sound back): decodes and plays the Blob it was given
    const { ctx, pg } = await open('pdf-to-images');
    const r = await pg.evaluate(async () => {
      const m = await import('/assets/result-preview.js');
      const n = 8000, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      const box = m.audio(new Blob([b], { type: 'audio/wav' }), 'tone.wav'), btn = box.querySelector('button.rp-play');
      btn.click();
      for (let t = Date.now(); Date.now() - t < 5000 && !box.dataset.seconds; await new Promise((ok) => setTimeout(ok, 50)));
      const got = { kind: box.dataset.resultPreview, label: btn.getAttribute('aria-pressed') + ' ' + btn.textContent, seconds: +box.dataset.seconds, meta: box.querySelector('.rp-meta').textContent };
      document.getElementById('output').replaceChildren();
      return got;
    });
    assert.deepEqual(r, { kind: 'audio', label: 'true Stop', seconds: 1, meta: '1.0 s long' });
    await ctx.close();
    out.push('sound: Play decodes and plays a 1.0 s WAV (Web Audio; the CSP allows no blob: media), Stop shown while playing');
  }
  { // PDF to Images adds a link per page while it works: the preview box must be up before them, or it pushes the visible
    // links down at the end (0.089 at 1280 px with 12 pages). Each picture is held 150 ms so the run counts (> 500 ms).
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`result-preview pdf-to-images long run: ${e}`));
    await pg.addInitScript(() => {
      const tb = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { setTimeout(() => tb.apply(this, a), 150); };
      window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    await pg.goto(`${base}/en/pdf-to-images/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', twelve); await pg.waitForTimeout(1500);
    const before = await pg.evaluate(() => window.__ls), t0 = Date.now();
    await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 60000 }); const ms = Date.now() - t0; await pg.waitForTimeout(1000);
    const ls = (await pg.evaluate(() => window.__ls)) - before;
    assert.ok(ms > 1000 && ls <= 0.01, `pdf-to-images 12 pages, ${ms} ms run: layout shift ${ls.toFixed(4)} (want <= 0.01)`);
    await ctx.close();
    out.push(`pdf-to-images 12 pages, ${ms} ms run at 1280 px: layout shift ${ls.toFixed(4)}`);
  }
  // 360 and 1280 px: no sideways scroll with the preview, no layout shift after the run
  const RUNS = { 'pdf-to-images': [path.join(FIX, 'three.pdf')], 'heic-to-jpg': ['a-1000x750.avif', 'w-1000x750.webp'].map((f) => path.join(HEIC_DIR, f)), 'compress-image': [path.join(FIX, 'a.jpg'), path.join(FIX, 'b.png')], 'images-to-pdf': ['a.jpg', 'b.png'].map((f) => path.join(FIX, f)), 'watermark-pdf': [path.join(FIX, 'three.pdf')], 'split-pdf': [path.join(FIX, 'three.pdf')] };
  const shifts = [];
  for (const [w, h, mob] of [[360, 740, true], [1280, 800, false]]) for (const [id, f] of Object.entries(RUNS)) {
    const { ctx, pg } = await open(id, { w, h, mob });
    await pg.setInputFiles('#file', f);
    await calm(pg, 1500); // (the list and its pictures drawn before the count starts; at least the 1.5 s waited before)
    const a = await layout(pg);
    await runIt(pg);
    await poll(pg, () => !!document.querySelector('[data-result-preview] canvas'));
    await calm(pg, 500); // (every shift the run causes is in the count: the page is still for 10 frames, at least 0.5 s)
    const b = await layout(pg);
    assert.equal(b.hscroll, 0, `${id} ${w} px: sideways scroll with the preview`);
    assert.ok(b.ls - a.ls <= 0.01, `${id} ${w} px: layout shift ${(b.ls - a.ls).toFixed(4)} after the run`);
    shifts.push(b.ls - a.ls);
    if (w === 1280) for (const scheme of ['light', 'dark']) { // axe with the preview (and Split PDF's pages, Watermark PDF's page) on screen
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${id} with the result preview: ${v.join(' | ')}`);
    }
    await ctx.close();
  }
  out.push(`360 and 1280 px: no sideways scroll, layout shift after the run at most ${Math.max(...shifts).toFixed(4)}; axe 0 light and dark with the preview`);
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('result-preview: ' + out.join('; '));
};
