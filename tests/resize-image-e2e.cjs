// Browser checks for Resize Image's size line (2026-12-14): each chosen picture's row says its size and the size Start
// will make of it ("800 × 600 → 300 × 225 px"), before Start, again at once when a setting changes. What is checked:
//   (1) on every sample and under six settings, the size each row said before Start = the size of the file Start saved
//       for it (the saved file decoded by the browser), so the line and the run cannot drift apart. The samples: the
//       e2e fixtures (JPEG, PNG, WebP, BMP, GIF, a JPEG turned by Exif 6, broken Exif, a JPEG cut in half) and, made
//       here from them, a JPEG with 130 KB of other segments before its frame header (read in a second step) and Exif 6,
//       a PNG with eXIf 6 before its data, one with eXIf 6 after its data, a WebP with an Exif chunk of orientation 6
//   (2) a line changes as soon as a setting does (read right after the field is filled, no wait, no Start)
//   (3) an empty file and a file that is not a picture: their lines say why, and the next file still gets its size
//   (4) 300 files chosen at once: every line filled, the page draws frames meanwhile (longest gap under GAP_MS of
//       tests/heavy-e2e.cjs)
//   (5) at 320, 360 and 1440 px with files chosen: no sideways scroll, each size line one line high (so a row does not
//       grow when its size arrives after "Reading the size…"), axe without violations; pictures saved when
//       RESIZE_SHOTS names a folder
//   (6), (7) a WebP result past 16,383 px: said before Start, skipped by Start, the others still resized
//   (8) the worker (2026-12-22): each picture drawn in it (from the file, or from the page's Image for a PNG with eXIf),
//       no canvas written on the page; without a worker the page's own steps; a silent worker ended after 2 minutes;
//       Stop on the second of three, in the worker and while it is read; a JPEG that ends early drawn from what it holds; a picture past 100 megapixels said
//       and skipped; the sample picture drawn with no request and resized
//   (9) files that end early (JPEG, PNG, WebP) with and without a worker, and whole pictures that are transparent all over
// Called from e2e.cjs (section resize-image), after tests/resize-plan.mjs (the size rules and steps in Node).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), zlib = require('zlib');
const { GAP_MS } = require('./heavy-e2e.cjs');
const WAIT = require('./wait.cjs'), { until } = WAIT;

const READING = 'Reading the size…';
// the Exif block of orientation 6 (big-endian TIFF, one IFD entry)
const TIFF6 = Buffer.concat([Buffer.from('MM\x00\x2a', 'latin1'), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0])]);
const pngChunk = (type, data) => { const t = Buffer.from(type, 'latin1'), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0); return Buffer.concat([len, t, data, crc]); };
// a PNG with an eXIf chunk put right after IHDR (before the data) or right before IEND (after it)
function pngExif(png, late) {
  const ihdrEnd = 8 + 8 + 13 + 4, iend = png.length - 12;
  assert.equal(png.toString('latin1', iend + 4, iend + 8), 'IEND', 'PNG sample ends with IEND');
  return late ? Buffer.concat([png.subarray(0, iend), pngChunk('eXIf', TIFF6), png.subarray(iend)]) : Buffer.concat([png.subarray(0, ihdrEnd), pngChunk('eXIf', TIFF6), png.subarray(ihdrEnd)]);
}
// a WebP with an EXIF chunk of orientation 6 and the Exif flag in its VP8X chunk (made when the file has none)
function webpExif(webp, w, h) {
  let body = webp.subarray(12);
  if (body.toString('latin1', 0, 4) !== 'VP8X') {
    const x = Buffer.alloc(18); x.write('VP8X', 0, 'latin1'); x.writeUInt32LE(10, 4); x.writeUIntLE(w - 1, 12, 3); x.writeUIntLE(h - 1, 15, 3);
    body = Buffer.concat([x, body]);
  } else body = Buffer.from(body);
  body[8] |= 0x08;
  const ex = Buffer.alloc(8 + TIFF6.length + (TIFF6.length & 1)); ex.write('EXIF', 0, 'latin1'); ex.writeUInt32LE(TIFF6.length, 4); TIFF6.copy(ex, 8);
  body = Buffer.concat([body, ex]);
  const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
// a JPEG with Exif 6 and three 65,000-byte APP2 segments before the rest (its frame header past the first 64 KB)
function jpegLongHead(jpg) {
  const app1 = Buffer.concat([Buffer.from('Exif\x00\x00', 'latin1'), TIFF6]), l1 = Buffer.alloc(2); l1.writeUInt16BE(app1.length + 2);
  const app2 = Buffer.alloc(65000, 0x41), l2 = Buffer.alloc(2); l2.writeUInt16BE(app2.length + 2);
  const seg2 = Buffer.concat([Buffer.from([0xff, 0xe2]), l2, app2]);
  return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1]), l1, app1, seg2, seg2, seg2, jpg.subarray(2)]);
}

async function resizeChecks({ browser, base, results, external, errors, fix, axeJs }) {
  { // the size rules and halving steps in Node first (tests/resize-plan.mjs)
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'resize-plan.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'tests/resize-plan.mjs:\n' + r.stdout + r.stderr);
    results.push(r.stdout.trim().split('\n').pop());
  }
  const F = (n) => fs.readFileSync(path.join(fix, n));
  const types = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif' };
  const file = (name, buffer) => ({ name, mimeType: types[name.split('.').pop()], buffer });
  const samples = [
    ...['a.jpg', 'b.png', 'c.webp', 'rot6.jpg', 'bad-exif.jpg', 'trunc.jpg', 'pic.bmp', 'tiny.gif', 'anim.gif'].map((n) => file(n, F(n))),
    file('long-head-o6.jpg', jpegLongHead(F('a.jpg'))),
    file('exif6-early.png', pngExif(F('b.png'), false)),
    file('exif6-late.png', pngExif(F('b.png'), true)),
    file('exif6.webp', webpExif(F('c.webp'), 640, 480)),
  ];
  const open = async (viewport) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...(viewport ? { viewport } : {}) }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`resize-image: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`resize-image: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(`${base}/en/resize-image/`, { waitUntil: 'networkidle' });
    return [ctx, pg];
  };
  const lines = (pg) => pg.$$eval('#filelist li', (l) => l.map((li) => { const d = li.querySelector('.rsz-dims'); return d ? d.textContent : null; }));
  // every row's size line, once all n rows have one that is not "Reading the size…"
  const settled = (pg, n) => until(pg, ([n, reading]) => { const l = [...document.querySelectorAll('#filelist li')].map((li) => { const d = li.querySelector('.rsz-dims'); return d ? d.textContent : null; }); return l.length === n && l.every((x) => x && x !== reading) ? l : null; }, `resize-image: ${n} size lines filled`, 30000, [n, READING]);
  // the size a line says Start will make: "W × H → TW × TH px" or "W × H px, kept: not enlarged"
  const said = (line) => { let m = /→ (\d+) × (\d+) px$/.exec(line); if (m) return [+m[1], +m[2]]; m = /^(\d+) × (\d+) px, kept: not enlarged$/.exec(line); if (m) return [+m[1], +m[2]]; return null; };
  const out = [];

  { // (1) and (2): the line before Start = the saved file, under six settings
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', samples);
    const first = await settled(pg, samples.length);
    const settings = [
      ['default (1200 px, do not enlarge)', async () => {}],
      ['width 300', async () => { await pg.fill('#width', '300'); }],
      ['300 × 100, ratio off', async () => { await pg.fill('#height', '100'); await pg.uncheck('#keep'); }],
      ['percent 37', async () => { await pg.selectOption('#mode', 'pct'); await pg.fill('#pct', '37'); }],
      ['percent 250, enlarging', async () => { await pg.fill('#pct', '250'); await pg.uncheck('#noup'); }],
      ['width 1000, enlarging, ratio on', async () => { await pg.selectOption('#mode', 'px'); await pg.fill('#height', ''); await pg.check('#keep'); await pg.fill('#width', '1000'); }],
    ];
    let compared = 0, before = first;
    for (const [label, set] of settings) {
      await set();
      const now = await lines(pg); // (2): read at once, no wait
      if (label !== settings[0][0]) assert.notDeepEqual(now, before, `${label}: the lines did not change with the setting`);
      before = now;
      const want = now.map(said);
      want.forEach((v, i) => assert.ok(v, `${label}: ${samples[i].name}: line "${now[i]}" gives no size`));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), `${label}: ${st}`);
      const got = await pg.$$eval('#output a.dl:not([data-all])', (l) => Promise.all(l.map(async (a) => { const bm = await createImageBitmap(await (await fetch(a.href)).blob()); const r = [bm.width, bm.height]; bm.close(); return [a.getAttribute('download'), r]; })));
      assert.equal(got.length, samples.length, `${label}: one saved file per sample`);
      got.forEach(([name, size], i) => { assert.deepEqual(size, want[i], `${label}: ${samples[i].name}: the line said ${want[i].join(' × ')}, ${name} is ${size.join(' × ')}`); compared++; });
    }
    const s0 = first.map(said);
    const at = (n) => s0[samples.findIndex((s) => s.name === n)];
    // the turned ones are shown turned (600 × 800 kept at 1200 px), the late eXIf and the plain PNG alike
    assert.deepEqual([at('rot6.jpg'), at('long-head-o6.jpg'), at('a.jpg')], [[600, 800], [600, 800], [800, 600]], 'Exif 6 in a JPEG: the line gives the turned size');
    // a PNG's eXIf after its image data: shownSize does not look for it (it stops at IDAT) and says 400 × 900 unturned;
    // the saved file above (the browser's own reading) is 400 × 900 too, so Chromium does not turn by it. If a browser
    // started to, this line and the comparison above fail, and shownSize must send such a PNG to the browser (null)
    assert.deepEqual(at('exif6-late.png'), [400, 900], 'PNG with eXIf after IDAT: read unturned, as the browser draws it');
    out.push(`size line = saved file: ${compared} comparisons (${samples.length} samples × ${settings.length} settings), each line changed with its setting before Start`);
    await ctx.close();
  }
  { // (3) files that cannot be read: their lines say why, the next one goes on
    const [ctx, pg] = await open();
    await pg.setInputFiles('#file', [file('zero.jpg', Buffer.alloc(0)), file('text.jpg', Buffer.from('this is not a picture, only some words in a file named .jpg')), file('a.jpg', F('a.jpg'))]);
    const l = await settled(pg, 3);
    assert.deepEqual(l, ['Empty file (0 bytes)', 'Size not read: not a picture this browser opens', '800 × 600 px, kept: not enlarged'], 'unreadable files: ' + JSON.stringify(l));
    out.push('empty file and text named .jpg said in their lines, the next file read');
    await ctx.close();
  }
  { // (4) 300 files at once: every line, frames drawn meanwhile
    const [ctx, pg] = await open();
    // the files from a folder on disk (by path the browser opens them itself; handed over as bytes, Playwright's own
    // script in the page took 1.2 s of the page's thread to make them, measured 2026-12-14 with a CPU profile)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-resize-many-')), a = path.join(fix, 'a.jpg');
    const many = Array.from({ length: 300 }, (_, i) => { const p = path.join(dir, `p-${String(i).padStart(3, '0')}.jpg`); fs.copyFileSync(a, p); return p; });
    // frames counted from the choice on (from the input's change event, whose time stamp starts the count: the files are in the page then), so the time the
    // test takes to hand 300 files to the browser is not counted; the gap before that is reported beside it
    await pg.evaluate(() => { window.__gap = 0; window.__before = 0; let last = null, on = false; const tick = (t) => { if (last !== null) { if (on) window.__gap = Math.max(window.__gap, t - last); else window.__before = Math.max(window.__before, t - last); } last = t; window.__raf = requestAnimationFrame(tick); }; window.__raf = requestAnimationFrame(tick);
      document.addEventListener('change', (e) => { on = true; last = e.timeStamp; }, { capture: true, once: true }); }); // (frame times as requestAnimationFrame gives them)
    await pg.setInputFiles('#file', many);
    const l = await settled(pg, 300);
    const [gap, before] = (await pg.evaluate(() => { cancelAnimationFrame(window.__raf); return [window.__gap, window.__before]; })).map(Math.round);
    assert.ok(l.every((x) => x === '800 × 600 px, kept: not enlarged'), '300 files: ' + [...new Set(l)].join(' | '));
    assert.ok(gap < GAP_MS, `300 files: no frame for ${gap} ms while the sizes were read (limit ${GAP_MS})`);
    await pg.fill('#width', '100');
    const l2 = await pg.$$eval('#filelist .rsz-dims', (d) => d.map((x) => x.textContent));
    assert.ok(l2.length === 300 && l2.slice(0, 300).every((x) => x === '800 × 600 → 100 × 75 px'), '300 files after a new width: ' + [...new Set(l2)].join(' | '));
    fs.rmSync(dir, { recursive: true, force: true });
    out.push(`300 files: every line filled, longest frame gap ${gap} ms from the choice on (${before} ms while the test handed the files over), all lines changed with the width`);
    await ctx.close();
  }
  { // (5) widths, line heights, axe, pictures
    const shots = process.env.RESIZE_SHOTS;
    if (shots) fs.mkdirSync(shots, { recursive: true });
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const width of [320, 360, 1440]) {
      const [ctx, pg] = await open({ width, height: 900 });
      await pg.setInputFiles('#file', [file('a-photo-with-a-rather-long-file-name-from-a-phone-20231203_101010.jpg', F('a.jpg')), file('rot6.jpg', F('rot6.jpg')), file('b.png', F('b.png'))]);
      await settled(pg, 3);
      for (const [w, pct] of [['40000', null], ['65535', null], [null, '400']]) { // the longest lines a size gives
        if (w) { await pg.uncheck('#noup'); await pg.fill('#width', w); } else { await pg.selectOption('#mode', 'pct'); await pg.fill('#pct', pct); }
        const m = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, hs: [...document.querySelectorAll('.rsz-dims')].map((d) => [d.textContent, d.getBoundingClientRect().height, parseFloat(getComputedStyle(d).lineHeight)]) }));
        assert.ok(m.sw <= m.iw, `${width} px: page ${m.sw} px wide`);
        if (w === '40000') assert.deepEqual(m.hs.map((x) => x[0]), ['800 × 600 → too large to draw', '600 × 800 → too large to draw', '400 × 900 → too large to draw'], `${width} px: a size past the browser's canvas`);
        for (const [t, hgt, lh] of m.hs) assert.ok(hgt <= lh + 0.5, `${width} px: "${t}" takes ${hgt} px (one line is ${lh})`);
      }
      await pg.selectOption('#mode', 'px'); await pg.check('#noup'); await pg.fill('#width', '300');
      const reading = await pg.evaluate((t) => { const d = document.querySelector('.rsz-dims'), was = d.textContent; d.textContent = t; const h = d.getBoundingClientRect().height; d.textContent = was; return [h, parseFloat(getComputedStyle(d).lineHeight)]; }, READING);
      assert.ok(reading[0] <= reading[1] + 0.5, `${width} px: "${READING}" takes ${reading[0]} px`);
      if (shots) await pg.screenshot({ path: path.join(shots, `resize-image-${width}.png`), fullPage: false });
      await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe resize-image at ${width} px with files chosen: ${v.join(' | ')}`);
      await ctx.close();
    }
    out.push('320, 360, 1440 px: no sideways scroll, every size line one line high (also "Reading the size…" and 65535-pixel sizes), axe 0');
  }
  { // (6) a WebP made wider than a WebP holds (2026-12-20: 10,000 × 100 at 200 % said 20000 × 200 in its line and its file
    // name, and the browser wrote it 16,383 × 200 without a word): the line says so before Start, Start refuses it with the
    // limit, and one made just under the limit is saved at the size its line said
    let [ctx, pg] = await open({ width: 320, height: 900 });
    const webp = async (w) => Buffer.from(await pg.evaluate(async (w) => { const c = new OffscreenCanvas(w, 100), g = c.getContext('2d'); g.fillStyle = '#3080c0'; g.fillRect(0, 0, w, 100); g.fillStyle = '#c03030'; g.fillRect(w - 50, 0, 50, 100);
      const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 1 })).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, w), 'base64');
    const LIMIT = 16383; // src/image-plan.js DRAW.webpSide
    await pg.selectOption('#mode', 'pct'); await pg.fill('#pct', '200'); await pg.uncheck('#noup');
    await pg.setInputFiles('#file', [file('wide-10000.webp', await webp(10000))]);
    const [line] = await settled(pg, 1);
    assert.equal(line, '10000 × 100 → too large for WebP', 'a WebP past the limit: its line (short, to stay one line at 320 px; the limit is in the Start sentence)');
    const lh = await pg.$eval('.rsz-dims', (d) => [d.getBoundingClientRect().height, parseFloat(getComputedStyle(d).lineHeight)]);
    assert.ok(lh[0] <= lh[1] + 0.5, `320 px: "${line}" takes ${lh[0]} px (one line is ${lh[1]})`);
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const st = await pg.$eval('#status', (e) => e.className + ' | ' + e.textContent);
    assert.ok(/\berr\b/.test(st) && st.includes(`The result for wide-10000.webp would be 20000 × 200 pixels, but a WebP holds at most ${LIMIT.toLocaleString('en-US')} pixels on a side`), 'Start on a WebP past the limit: ' + st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no file saved for a WebP past the limit');
    const w8000 = await webp(8000); await ctx.close(); [ctx, pg] = await open({ width: 320, height: 900 }); // (a new choice adds to the list: a page of its own)
    await pg.selectOption('#mode', 'pct'); await pg.fill('#pct', '200'); await pg.uncheck('#noup');
    await pg.setInputFiles('#file', [file('wide-8000.webp', w8000)]);
    const [line2] = await settled(pg, 1);
    assert.equal(line2, '8000 × 100 → 16000 × 200 px', 'a WebP under the limit: its line');
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const got = await pg.$$eval('#output a.dl', (l) => Promise.all(l.map(async (a) => { const bm = await createImageBitmap(await (await fetch(a.href)).blob()); const r = [bm.width, bm.height]; bm.close(); return [a.getAttribute('download'), r]; })));
    assert.deepEqual(got, [['wide-8000-16000x200.webp', [16000, 200]]], 'a WebP under the limit: saved at the size its line said');
    out.push(`WebP past ${LIMIT} px: said in its line (one line at 320 px) and refused by Start with the limit, none saved; 16000 px saved at 16000`);
    const smalls = [file('small-a.webp', await webp(400)), file('small-b.webp', await webp(300))], wide = file('wide-10000.webp', await webp(10000));
    await ctx.close();
    // (7) three pictures, one of them past the limit (first, in the middle, last): that one is skipped, not written at
    // 16,383 px, and its line in the results says why where its link would be; the other two are resized and zipped.
    // Two past the limit and nothing else: an error with both sentences, no file and no line in the results
    const why = `The result for wide-10000.webp would be 20000 × 200 pixels, but a WebP holds at most ${LIMIT.toLocaleString('en-US')} pixels on a side`;
    for (const at of [0, 1, 2]) {
      const pick = [...smalls]; pick.splice(at, 0, wide);
      const [c3, p3] = await open({ width: 360, height: 740 });
      await p3.selectOption('#mode', 'pct'); await p3.fill('#pct', '200'); await p3.uncheck('#noup');
      await p3.setInputFiles('#file', pick);
      const said3 = await settled(p3, 3);
      // the sample takes the path: its line before Start names a size past the limit (20000 > 16,383)
      assert.equal(said3[at], '10000 × 100 → too large for WebP', `(7) the wide sample at ${at}: ${said3.join(' | ')}`);
      await p3.click('#run'); await p3.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const st3 = await p3.$eval('#status', (e) => e.className + ' | ' + e.textContent);
      assert.ok(/\bok\b/.test(st3) && st3.includes('Not resized: wide-10000.webp (the reason is in the results below).'), `(7) at ${at}: the run ends with the others done and names the one skipped: ${st3}`);
      const res = await p3.evaluate(async () => {
        const o = document.getElementById('output'), kids = [...o.children];
        const files = await Promise.all([...o.querySelectorAll('a.dl:not([data-all])')].map(async (a) => { const bm = await createImageBitmap(await (await fetch(a.href)).blob()); const r = [a.getAttribute('download'), bm.width, bm.height]; bm.close(); return r; }));
        const skips = [...o.querySelectorAll('.img-skip')].map((p) => ({ text: p.textContent, index: kids.filter((k) => !k.querySelector('a[data-all]')).indexOf(p), h: p.getBoundingClientRect().height, right: p.getBoundingClientRect().right }));
        return { files, skips, zip: !!o.querySelector('a.dl[data-all]'), width: innerWidth };
      });
      assert.deepStrictEqual(res.files, [['small-a-800x200.webp', 800, 200], ['small-b-600x200.webp', 600, 200]], `(7) at ${at}: the two others resized, nothing written at ${LIMIT} px`);
      assert.ok(res.zip, `(7) at ${at}: the two results zipped`);
      assert.equal(res.skips.length, 1, `(7) at ${at}: one line for the picture skipped`);
      assert.ok(res.skips[0].text.startsWith(why), `(7) at ${at}: the line says why: ${res.skips[0].text}`);
      assert.equal(res.skips[0].index, at, `(7) at ${at}: the line stands where the picture's link would be`);
      assert.ok(res.skips[0].h >= 10 && res.skips[0].right <= res.width, `(7) at ${at}: the line inside a 360 px screen (${JSON.stringify(res.skips[0])})`);
      assert.equal(await p3.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `(7) at ${at}: no sideways scroll`);
      const where = () => { const s = document.getElementById('status').getBoundingClientRect(), b = document.getElementById('output').firstElementChild.getBoundingClientRect(); return [Math.round(s.top), Math.round(b.top), Math.round(b.bottom), innerHeight]; };
      const head = await WAIT.poll(p3, () => { const s = document.getElementById('status').getBoundingClientRect(), f = document.getElementById('output').firstElementChild, b = f && f.getBoundingClientRect(); return s.top >= 0 && b && b.top >= 0 && b.bottom <= innerHeight ? 'in view' : null; }, null, 5000);
      assert.ok(head, `(7) at ${at}: the status line and the first result row in a 360 × 740 screen after the run (status top, row top, row bottom, screen): ${await p3.evaluate(where)}`);
      if (at === 2) { // Start with no file chosen and the results of the run still there: the page stays where it is
        while (await p3.$('#filelist li button')) await p3.click('#filelist li button');
        await p3.evaluate(() => { const s = document.getElementById('status'); scrollTo(0, scrollY + s.getBoundingClientRect().top + 40); });
        // (where the first result row is on the screen, not scrollY: the status line above it gets a shorter sentence, and
        // the browser's scroll anchoring may change scrollY to keep what is in view in its place)
        const rowAt = () => Math.round(document.getElementById('output').firstElementChild.getBoundingClientRect().top);
        const y0 = await p3.evaluate(rowAt);
        assert.ok(await p3.evaluate(() => document.getElementById('status').getBoundingClientRect().top < 0), '(7) the status line above the screen before Start');
        await p3.evaluate(() => document.getElementById('run').click()); // (not a Playwright click, which scrolls Start into view)
        const y1 = await WAIT.settled(p3, rowAt);
        assert.equal(y1, y0, `(7) Start with no file: the results not moved on the screen (${y0} -> ${y1})`);
      }
      await c3.close();
    }
    { const [c4, p4] = await open({ width: 360, height: 740 });
      await p4.selectOption('#mode', 'pct'); await p4.fill('#pct', '200'); await p4.uncheck('#noup');
      await p4.setInputFiles('#file', [wide, file('wide-copy.webp', wide.buffer)]);
      await settled(p4, 2);
      await p4.click('#run'); await p4.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      const st4 = await p4.$eval('#status', (e) => e.className + ' | ' + e.textContent);
      assert.ok(/\berr\b/.test(st4) && st4.includes(why) && st4.includes('The result for wide-copy.webp would be 20000 × 200 pixels'), '(7) every picture past the limit: an error naming each: ' + st4);
      assert.strictEqual(await p4.$$eval('#output a.dl, #output .img-skip', (l) => l.length), 0, '(7) every picture past the limit: no file and no line in the results');
      await c4.close(); }
    out.push(`three pictures with one past ${LIMIT} px (first, middle, last): it is skipped with its sentence in its place in the results, the other two resized and zipped; all past it: an error naming each, nothing saved`);
  }
  { // (8) the worker (2026-12-22): where each picture is drawn, what happens without a worker, with a silent one, with Stop;
    // a JPEG that ends early; a picture past 100 megapixels; the sample picture
    // the page's jobs and its own canvas writes, counted in the page (a job names what it draws from)
    const COUNT = () => {
      window.__jobs = []; window.__pageBlobs = 0; window.__ended = 0;
      const W = window.Worker; if (W) { const post = W.prototype.postMessage, end = W.prototype.terminate;
        W.prototype.postMessage = function (m, ...r) { if (m && m.job) window.__jobs.push(m.job.bitmap ? 'bitmap' : m.job.file ? 'file' : '?'); return post.call(this, m, ...r); };
        W.prototype.terminate = function () { window.__ended++; return end.call(this); }; }
      const tb = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { window.__pageBlobs++; return tb.apply(this, a); };
    };
    const openWith = async (init, before) => {
      const ctx = await browser.newContext(); const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(`resize-image: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`resize-image: ${m.text()}`); });
      pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
      await pg.addInitScript(COUNT); if (init) await pg.addInitScript(init);
      if (before) await before(ctx, pg);
      await pg.goto(`${base}/en/resize-image/`, { waitUntil: 'networkidle' });
      return [ctx, pg];
    };
    const read = (pg) => until(pg, () => document.getElementById('filelist').dataset.sizes === 'read', 'resize-image: sizes read', 60000);
    const runEnd = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => e.className + ' | ' + e.textContent); };
    const decoded = (pg) => pg.$$eval('#output a.dl:not([data-all])', (l) => Promise.all(l.map(async (a) => { const bm = await createImageBitmap(await (await fetch(a.href)).blob()); const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
      const px = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3)); const r = { name: a.getAttribute('download'), w: bm.width, h: bm.height, top: px(4, 4), bottom: px(4, bm.height - 3) }; bm.close(); return r; })));
    { // the pictures go to the worker (from the file; a PNG with eXIf before its data from the page's Image, which turns it
      // as its line says); the page writes no canvas of its own; a JPEG that ends early is drawn from what it holds
      // (until 2026-12-22 the page's Image of it drew nothing and the result was white all over)
      const [ctx, pg] = await openWith();
      await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg')), file('exif6-early.png', pngExif(F('b.png'), false)), file('trunc.jpg', F('trunc.jpg'))]);
      await read(pg);
      const st = await runEnd(pg);
      assert.ok(/\bok\b/.test(st), '(8) worker run: ' + st);
      const [jobs, pageBlobs] = await pg.evaluate(() => [window.__jobs, window.__pageBlobs]);
      assert.deepEqual(jobs, ['file', 'bitmap', 'file'], '(8) what each picture was drawn from in the worker');
      assert.equal(pageBlobs, 0, '(8) no canvas written on the page thread');
      const got = await decoded(pg), cut = got.find((x) => x.name.startsWith('trunc-')), whole = got.find((x) => x.name.startsWith('a-'));
      // trunc.jpg is the first half of a.jpg's bytes: its top as a.jpg's (a red square there), its missing part grey (128)
      assert.ok(cut && whole && cut.top.every((v, i) => Math.abs(v - whole.top[i]) <= 12) && cut.bottom.every((v) => Math.abs(v - 128) <= 12), '(8) the JPEG that ends early: its top as in the file, its missing part grey: ' + JSON.stringify([cut, whole]));
      out.push(`worker: drew from file, page Image (PNG eXIf), file; no page canvas; cut JPEG top ${cut.top.join(',')} bottom ${cut.bottom.join(',')}`);
      await ctx.close();
    }
    { // no worker (a browser that refuses to make one): the same steps on the page's thread, the size as the line says
      const [ctx, pg] = await openWith(() => { window.Worker = function () { throw new Error('this test refuses to make workers'); }; });
      await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg')), file('b.png', F('b.png'))]);
      await read(pg); await pg.fill('#width', '200');
      const st = await runEnd(pg);
      assert.ok(/\bok\b/.test(st), '(8) no worker: ' + st);
      assert.deepEqual((await decoded(pg)).map((x) => [x.name, x.w, x.h]), [['a-200x150.jpg', 200, 150], ['b-200x450.png', 200, 450]], '(8) no worker: resized on the page');
      assert.equal(await pg.evaluate(() => window.__pageBlobs), 2, '(8) no worker: two canvases written on the page');
      out.push('no worker: both pictures resized on the page thread at the sizes of their lines');
      await ctx.close();
    }
    { // a worker that never answers: still waiting just before 2 minutes, then the sentence and no job left (page clock)
      const [ctx, pg] = await openWith(null, async (c, p) => { await c.route('**/resize-worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {};' })); await p.clock.install(); });
      await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg'))]);
      await read(pg); await pg.fill('#width', '200');
      await pg.click('#run');
      await until(pg, () => window.__jobs.length === 1, 'resize-image: a job sent to the silent worker');
      await pg.clock.runFor(119000);
      assert.ok(!(await pg.$('#status.err')), '(8) silent worker: ended before 2 minutes');
      await pg.clock.runFor(2000);
      await pg.waitForSelector('#status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.textContent);
      assert.ok(/Resizing a\.jpg sent no sign of progress for 2 minutes, so it was stopped/.test(st), '(8) silent worker: ' + st);
      assert.equal(await pg.evaluate(() => document.documentElement.dataset.heavyActive), '0', '(8) silent worker: no job left');
      out.push('silent worker: waiting at 119 s, its sentence at 121 s');
      await ctx.close();
    }
    { // Stop while the second of three pictures is in the worker: the worker ended, the first kept, the sentence, the job
      // counted as stopped (a worker that answers its first job at once and never the second)
      const answerOnce = "let n = 0; self.onmessage = async (e) => { if (++n === 1) { const c = new OffscreenCanvas(e.data.job.tw, e.data.job.th); c.getContext('2d'); self.postMessage({ id: e.data.id, blob: await c.convertToBlob({ type: e.data.job.type }) }); } };";
      const [ctx, pg] = await openWith(null, (c) => c.route('**/resize-worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: answerOnce })));
      await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg')), file('a2.jpg', F('a.jpg')), file('a3.jpg', F('a.jpg'))]);
      await read(pg); await pg.fill('#width', '200');
      // (pressed once the second job is in the worker: a Stop before it is sent ends no worker, nothing being there to end)
      const stop = await WAIT.pressWhen(pg, '#rsz-stop', ([sel, re]) => window.__jobs.length === 2 && new RegExp(re).test((document.querySelector(sel) || {}).textContent || ''), ['#rsz-progress', '^Resizing a2\\.jpg · file 2 of 3$'], { what: 'Stop with the second picture in the worker' });
      await pg.click('#run'); await stop.done();
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' | ' + e.textContent), d = await pg.evaluate(() => [window.__ended, document.documentElement.dataset.heavyStopped, document.documentElement.dataset.heavyActive]);
      assert.ok(/\bok\b/.test(st) && st.includes('Stopped after 1 of 3 pictures; those resized are below.'), '(8) Stop: ' + st);
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), ['a-200x150.jpg'], '(8) Stop: the first picture kept, nothing else');
      assert.ok(d[0] >= 1 && Number(d[1]) >= 1 && d[2] === '0', '(8) Stop: the worker ended, the job counted as stopped, none left: ' + d);
      out.push('Stop on the second of three: worker ended, the first kept, "Stopped after 1 of 3 pictures"');
      await ctx.close();
    }
    { // Stop while the second picture is still being read (before it is sent): no job is sent for it. The reads of a2.jpg
      // (its parts: File.slice keeps the name here) wait while the test holds them, then Stop, then they go on
      const answerOnce = "self.onmessage = async (e) => { const c = new OffscreenCanvas(e.data.job.tw, e.data.job.th); c.getContext('2d'); self.postMessage({ id: e.data.id, blob: await c.convertToBlob({ type: e.data.job.type }) }); };";
      const HOLD = () => {
        window.__hold = false; window.__held = 0; const waiting = [];
        window.__release = () => { window.__hold = false; for (const f of waiting.splice(0)) f(); };
        const sl = Blob.prototype.slice; Blob.prototype.slice = function (...a) { const b = sl.apply(this, a); if (this.name || this.__name) b.__name = this.name || this.__name; return b; };
        const ab = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = function () { if (window.__hold && (this.name || this.__name) === 'a2.jpg') { window.__held++; return new Promise((ok) => waiting.push(() => ok(ab.call(this)))); } return ab.call(this); };
      };
      const [ctx, pg] = await openWith(HOLD, (c) => c.route('**/resize-worker*', (r) => r.fulfill({ contentType: 'text/javascript', body: answerOnce })));
      await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg')), file('a2.jpg', F('a.jpg')), file('a3.jpg', F('a.jpg'))]);
      await read(pg); await pg.fill('#width', '200');
      await pg.evaluate(() => { window.__hold = true; });
      const stop = await WAIT.pressWhen(pg, '#rsz-stop', () => window.__held > 0 && window.__jobs.length === 1, null, { what: 'Stop with a2.jpg held while it is read' });
      await pg.click('#run'); await stop.done();
      await pg.evaluate(() => window.__release());
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const st = await pg.$eval('#status', (e) => e.className + ' | ' + e.textContent);
      assert.ok(/\bok\b/.test(st) && st.includes('Stopped after 1 of 3 pictures; those resized are below.'), '(8) Stop during a read: ' + st);
      assert.deepEqual(await pg.evaluate(() => window.__jobs), ['file'], '(8) Stop during a read: no job sent for the picture being read');
      out.push('Stop while the second picture was read: no job sent for it');
      await ctx.close();
    }
    { // a picture past 100 megapixels (10,000 x 10,001, white): its line names the limit, Start skips it with a sentence
      // and resizes the other one
      const { png } = require('./resize-image-heavy.cjs');
      const [ctx, pg] = await openWith();
      await pg.setInputFiles('#file', [file('over.png', png(10000, 10001, null)), file('a.jpg', F('a.jpg'))]);
      await read(pg); await pg.fill('#width', '200');
      assert.deepEqual(await pg.$$eval('#filelist .rsz-dims', (d) => d.map((x) => x.textContent)), ['10000 × 10001 → over 100 megapixels', '800 × 600 → 200 × 150 px'], '(8) over 100 megapixels: the lines');
      const st = await runEnd(pg);
      assert.ok(/\bok\b/.test(st) && st.includes('Not resized: over.png'), '(8) over 100 megapixels: ' + st);
      assert.equal(await pg.$eval('#output .img-skip', (p) => p.textContent), 'over.png is 10,000 × 10,001 pixels, more than the 100 megapixels (million pixels) this page reads in one picture, so it was not resized.', '(8) over 100 megapixels: its line in the results');
      assert.deepEqual(await pg.$$eval('#output a.dl:not([data-all])', (l) => l.map((a) => a.getAttribute('download'))), ['a-200x150.jpg'], '(8) over 100 megapixels: the other one resized');
      assert.deepEqual(await pg.evaluate(() => window.__jobs), ['file'], '(8) over 100 megapixels: not sent to the worker');
      out.push('past 100 megapixels: said in its line and in the results, not decoded, the other picture resized');
      await ctx.close();
    }
    { // files that end early: a WebP, of which Chromium draws nothing, is skipped with its sentence and the pictures after it
      // are resized (until 2026-12-22 its empty picture was given as done); the part of a JPEG and a PNG that is there is
      // drawn. In the worker, and on the page when there is none. Then whole pictures that are transparent all over: kept.
      const chunk = (t, d) => { const tb = Buffer.from(t, 'latin1'), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(d.length); crc.writeUInt32BE(require('zlib').crc32(Buffer.concat([tb, d])) >>> 0); return Buffer.concat([len, tb, d, crc]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(48, 4); ihdr[8] = 8; ihdr[9] = 6; // 64 x 48, RGBA, every byte 0
      const clearPng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', require('zlib').deflateSync(Buffer.alloc((64 * 4 + 1) * 48))), chunk('IEND', Buffer.alloc(0))]);
      // of each result: its size, and the share (%) of pixels that are not transparent in its first and last sixth
      const shares = (pg) => pg.$$eval('#output a.dl:not([data-all])', (l) => Promise.all(l.map(async (a) => {
        const bm = await createImageBitmap(await (await fetch(a.href)).blob()), c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'), k = Math.floor(bm.height / 6); g.drawImage(bm, 0, 0);
        const part = (y) => { const d = g.getImageData(0, y, c.width, k).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return Math.round(400 * n / d.length); };
        const px = (y) => Array.from(g.getImageData(4, y, 1, 1).data.slice(0, 3)); return { name: a.getAttribute('download'), top: part(0), bottom: part(c.height - k), topPx: px(4), bottomPx: px(c.height - 3) };
      })));
      const half = (b) => b.subarray(0, b.length >> 1), far = (p, q) => Math.max(...p.map((v, i) => Math.abs(v - q[i])));
      const noWorker = () => { window.Worker = function () { throw new Error('this test refuses to make workers'); }; };
      { // a cut WebP alone: an error with the same sentence, no file; the next file chosen after it is resized
        const [ctx, pg] = await openWith();
        await pg.setInputFiles('#file', [file('cut.webp', half(F('c.webp')))]); await read(pg);
        const st = await runEnd(pg);
        assert.ok(/\berr\b/.test(st) && st.includes('cut.webp could not be read as an image.'), '(9) a cut WebP alone: ' + st);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, '(9) a cut WebP alone: no file');
        await pg.setInputFiles('#file', [file('a.jpg', F('a.jpg'))]); await read(pg); await pg.fill('#width', '200'); await pg.click('#run');
        await until(pg, () => document.querySelector('#status.ok') && document.querySelectorAll('#output a.dl').length === 1, 'resize-image: the file chosen after a refused one resized');
        await ctx.close();
      }
      for (const [where, init] of [['worker', null], ['page', noWorker]]) {
        const [ctx, pg] = await openWith(init);
        const [clearWebp, lossless] = await pg.evaluate(async () => { // a WebP with nothing drawn on it, and a lossless one (quality 1) of coloured bars
          const make = async (paint) => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const g = c.getContext('2d'); if (paint) for (let i = 0; i < 3072; i++) { g.fillStyle = `rgb(${i * 7 % 256},${i * 13 % 256},${i * 29 % 256})`; g.fillRect(i % 64, i >> 6, 1, 1); } const u = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, 'image/webp', 1))).arrayBuffer()); return btoa(String.fromCharCode(...u)); };
          return [await make(false), await make(true)];
        }).then((l) => l.map((x) => Buffer.from(x, 'base64')));
        assert.ok([clearWebp, lossless].every((b) => b.toString('latin1', 8, 12) === 'WEBP' && b.includes('VP8L')), `(9) ${where}: lossless WebP samples`);
        await pg.setInputFiles('#file', [file('cut.webp', half(F('c.webp'))), file('cut-lossless.webp', half(lossless)), file('cut-webp-named.jpg', half(F('c.webp'))), file('cut.jpg', F('trunc.jpg')), file('cut.png', F('trunc.png')), file('a.jpg', F('a.jpg')), file('clear.png', clearPng), file('clear.webp', clearWebp)]);
        await read(pg); await pg.fill('#width', '50'); // (smaller than every sample: no "keeps its size" notes, so the three notes looked at below stay on the status line)
        const st = await runEnd(pg);
        assert.ok(/\bok\b/.test(st) && st.includes('Not resized: cut.webp, cut-lossless.webp, cut-webp-named.jpg (the reason is in the results below).'), `(9) ${where}: the cut WebP files skipped and named: ${st}`);
        assert.deepEqual([...st.matchAll(/(\S+) ends early/g)].map((m) => m[1]), ['cut.jpg', 'cut.png'], `(9) ${where}: the note about a file that ends early is said of the results: ${st}`);
        assert.deepEqual(await pg.$$eval('#output .img-skip', (l) => l.map((p) => p.textContent)), ['cut.webp', 'cut-lossless.webp', 'cut-webp-named.jpg'].map((n) => `${n} could not be read as an image. It may be damaged, or its contents may not match its name.`), `(9) ${where}: why, in the results`);
        const got = await shares(pg), by = (n) => got.find((x) => x.name.startsWith(n + '-'));
        assert.deepEqual(got.map((x) => x.name), ['cut-50x38.jpg', 'cut-50x113.png', 'a-50x38.jpg', 'clear-50x38.png', 'clear-50x38.webp'], `(9) ${where}: the others resized`);
        const [jpg, pngCut] = got, whole = by('a');
        assert.ok(far(jpg.topPx, whole.topPx) <= 12 && far(jpg.bottomPx, [128, 128, 128]) <= 12, `(9) ${where}: cut JPEG: its top as in the whole picture, the missing part grey: ${JSON.stringify([jpg, whole])}`);
        assert.deepEqual([pngCut.top, pngCut.bottom], [100, 0], `(9) ${where}: cut PNG: its top drawn, the missing part transparent`);
        assert.deepEqual(got.slice(3).map((x) => [x.top, x.bottom]), [[0, 0], [0, 0]], `(9) ${where}: whole pictures that are transparent all over come out so`);
        await ctx.close();
      }
      out.push('files that end early: three WebP skipped with a sentence, JPEG and PNG drawn from the part that is there, the others resized (in the worker and without one); whole transparent PNG and WebP kept');
    }
    { // the sample picture: drawn in the tab (no request), added to the list with its line, resized by Start
      const [ctx, pg] = await openWith();
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.click('#rsz-sample');
      await read(pg);
      assert.deepEqual(await pg.$$eval('#filelist li', (l) => l.map((li) => (li.querySelector('.rsz-dims') || {}).textContent)), ['2400 × 1600 → 1200 × 800 px'], '(8) sample: its line');
      assert.ok(await pg.$eval('#filelist', (l) => l.textContent.includes('sample-2400x1600.jpg')), '(8) sample: its name in the list');
      assert.deepEqual(reqs, [], '(8) sample: no request made for it');
      const st = await runEnd(pg);
      const got = await decoded(pg);
      assert.ok(/\bok\b/.test(st) && got.length === 1 && got[0].name === 'sample-2400x1600-1200x800.jpg' && got[0].w === 1200 && got[0].h === 800, '(8) sample resized: ' + st + JSON.stringify(got));
      // a picture, not an empty canvas: the sky at the top and the hills at the bottom differ
      assert.ok(got[0].top[2] > got[0].top[0] + 40 && got[0].bottom[1] > got[0].bottom[2] + 20, '(8) sample: sky above, hills below: ' + JSON.stringify(got[0]));
      out.push('sample picture: drawn in the tab with no request, line 2400 × 1600 → 1200 × 800 px, saved at 1200 × 800');
      await ctx.close();
    }
  }
  results.push('resize-image: ' + out.join('; '));
}

module.exports = { resizeChecks };
