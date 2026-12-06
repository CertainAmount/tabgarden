// HEIC to JPG in Google Chrome: the decoding path the end-to-end tests cannot reach (their Chromium 128 has no HEVC
// decoder). Uses the installed Google Chrome (Playwright channel 'chrome'); when there is none, says so and ends with
// exit code 0 without testing anything ("SKIPPED"). Needs a built dist/ (node build.mjs).
// Test files: bets/webtools/improve/data/2026-11-30-heic/dev (research/heic-to-jpg/make_dev.sh).
// Checks, through the page: every HEIC test file converted by WebCodecs with the expected size; the corner colours of
// the turned, mirrored and cropped copies against Pillow's reading of the original corner layout; Exif orientation 1,
// GPS taken out by default and kept with Keep all; the Display P3 profile copied; the cut file refused; offline after
// load, 0 requests; 50 photos in one run with a ZIP read back by Python's zipfile.
// Run: node tests/heic-chrome.cjs        exit code 0 = passed (or skipped), 1 = failed
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), path = require('path'), assert = require('assert'), os = require('os');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const { pwCore } = require('./paths.cjs');
const { chromium } = require(pwCore);
const { serve } = require('./serve.cjs');
const DEV = path.join(ROOT, '../improve/data/2026-11-30-heic/dev');

(async () => {
  let browser;
  try { browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--headless=new'] }); } catch (e) {
    console.log('SKIPPED: Google Chrome is not installed here (' + e.message.split('\n')[0] + ')'); return;
  }
  const server = await serve(path.join(ROOT, 'dist'), 0, { keepAlive: false });
  const base = `http://127.0.0.1:${server.address().port}`;
  const errors = [], results = [];
  const open = async () => { const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e))); pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await pg.goto(`${base}/en/heic-to-jpg/`, { waitUntil: 'networkidle' });
    // the ZIP writer is fetched once the page is idle (at most 4 s after load); a run's requests are counted after it
    for (let t = Date.now(); Date.now() - t < 8000 && !(await pg.evaluate(() => performance.getEntriesByType('resource').some((e) => /fflate/.test(e.name)))); await pg.waitForTimeout(100));
    return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const rowsOf = (pg) => pg.$$eval('#output .dl-row', (l) => l.map((r) => ({ name: r.querySelector('a.dl').getAttribute('download'), href: r.querySelector('a.dl').href, line: (r.querySelector('.sl-result') || {}).textContent || '' })));
  const corners = (pg, href) => pg.evaluate(async (h) => { const bm = await createImageBitmap(await (await fetch(h)).blob()); const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
    const at = (x, y) => { const d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]].map((v) => (v > 160 ? 1 : v < 90 ? 0 : '?')).join(''); };
    return [at(10, 10), at(bm.width - 11, 10), at(10, bm.height - 11), at(bm.width - 11, bm.height - 11)]; }, href);
  const metaOf = (buf) => { // JPG: size, Exif orientation, GPS pointer, ICC bytes and whether the profile names Display P3
    let tiff = null, w = 0, h = 0; const icc = [];
    for (let o = 2; o + 4 < buf.length;) { const m = buf[o + 1], l = buf.readUInt16BE(o + 2); if (m === 0xe1 && buf.toString('latin1', o + 4, o + 10) === 'Exif\0\0') tiff = buf.subarray(o + 10, o + 2 + l); if (m === 0xe2 && buf.toString('latin1', o + 4, o + 16) === 'ICC_PROFILE\0') icc.push(buf.subarray(o + 18, o + 2 + l)); if (m >= 0xc0 && m <= 0xc2) { h = buf.readUInt16BE(o + 5); w = buf.readUInt16BE(o + 7); break; } o += 2 + l; }
    const r = { w, h, orientation: 0, gps: false, icc: Buffer.concat(icc) };
    if (tiff) { const le = tiff[0] === 0x49, r16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o)), r32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o)), ifd = r32(4);
      for (let i = 0; i < r16(ifd); i++) { const e = ifd + 2 + 12 * i; if (r16(e) === 0x0112) r.orientation = r16(e + 8); if (r16(e) === 0x8825) r.gps = true; } }
    return r;
  };
  const R = '100', G = '010', B = '001', W = '111';
  // corner layout [top left, top right, bottom left, bottom right] after each copy's transforms, from the original
  // [R, G, B, W] (anti-clockwise turns; mirror 0 = top and bottom exchanged, 1 = left and right); clap crops keep the layout
  const CORNERS = { 'h-corners-gps.heic': [R, G, B, W], 'h-corners-o6-gps.heic': [B, R, W, G], 't-rot1.heic': [G, W, R, B], 't-rot2.heic': [W, B, G, R], 't-rot3.heic': [B, R, W, G],
    't-mir0.heic': [B, W, R, G], 't-mir1.heic': [G, R, W, B], 't-rot1_mir0.heic': [R, B, G, W], 't-mir0_rot1.heic': [W, G, B, R], 't-rot3_mir1.heic': [R, B, G, W] };
  const SIZES = { 'h-1000x750.heic': [1000, 750], 'h-1024x768.heic': [1024, 768], 'h-2001x1333.heic': [2001, 1333], 'h-4032x3024.heic': [4032, 3024], 'h-64x48.heic': [64, 48], 'h-8064x6048.heic': [8064, 6048],
    'h-alpha.heic': [300, 200], 'h-p3.heic': [512, 512], 'h-corners-gps.heic': [640, 480], 'h-corners-o6-gps.heic': [480, 640], 't-clap_400x300p10p-20.heic': [400, 300], 't-clap_400x300p10p-20_rot1.heic': [300, 400],
    't-rot1.heic': [480, 640], 't-rot2.heic': [640, 480], 't-rot3.heic': [480, 640], 't-mir0.heic': [640, 480], 't-mir1.heic': [640, 480], 't-rot1_mir0.heic': [480, 640], 't-mir0_rot1.heic': [480, 640], 't-rot3_mir1.heic': [480, 640] };
  try {
    const version = browser.version();
    const heics = fs.readdirSync(DEV).filter((f) => /^[ht]-.*\.heic$/.test(f)).sort();
    assert.deepEqual(heics, Object.keys(SIZES).sort(), 'test files');
    { // every HEIC in one run, default settings
      const [ctx, pg] = await open();
      const support = await pg.evaluate(() => VideoDecoder.isConfigSupported({ codec: 'hvc1.3.E.L90.B0' }).then((s) => s.supported, () => false));
      if (!support) throw new Error(`Google Chrome ${version} reports no HEVC decoder here (VideoDecoder.isConfigSupported false): the decoding path cannot be tested on this machine`);
      const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
      await pg.setInputFiles('#file', heics.map((f) => path.join(DEV, f)));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      const st = await pg.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\bok\b/.test(st), 'batch: ' + st);
      const rows = await rowsOf(pg);
      assert.ok(rows.some((r) => r.name === 'heic-to-jpg.zip'), 'ZIP');
      for (const f of heics) {
        const r = rows.find((x) => x.name === f.replace(/\.heic$/, '.jpg')); assert.ok(r, 'result for ' + f);
        const m = metaOf(await blobOf(pg, r.href));
        assert.deepEqual([m.w, m.h], SIZES[f], f + ' size');
        assert.ok(r.line.includes('decoded by the HEVC video decoder of this device (through WebCodecs)'), f + ': ' + r.line);
        if (CORNERS[f]) assert.deepEqual(await corners(pg, r.href), CORNERS[f], f + ' corners');
        if (/corners|^t-/.test(f)) assert.deepEqual([m.orientation || 1, m.gps], [1, false], f + ' Exif: orientation 1 or none, no GPS');
        if (f === 'h-p3.heic') { // the profile of the colr box (found by its type 'colr' + 'prof'), byte for byte
          const src = fs.readFileSync(path.join(DEV, f)), i = src.indexOf('colrprof'), prof = src.subarray(i + 8, i - 4 + src.readUInt32BE(i - 4));
          assert.ok(i > 4 && prof.length > 100 && m.icc.equals(prof), `P3 profile copied (${m.icc.length} of ${prof.length} bytes)`); }
        if (f === 'h-alpha.heic') assert.ok(r.line.includes('has a transparency layer, which this tool does not read here'), 'alpha said');
      }
      for (const f of ['t-clap_400x300p10p-20.heic', 't-clap_400x300p10p-20_rot1.heic']) { // the crop is off centre: the square corners are cut away, the gradient shows
        const r = rows.find((x) => x.name === f.replace(/\.heic$/, '.jpg')); const c = await corners(pg, r.href);
        assert.ok(!c.includes(R) || !c.includes(W), f + ' crop removed the corner squares: ' + c);
      }
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], 'requests while converting');
      // the ZIP read back by another reader than the page's
      const zb = await blobOf(pg, rows.find((r) => r.name === 'heic-to-jpg.zip').href);
      const z = JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"n":len(z.namelist())}))'], { input: zb, timeout: 60000 }));
      assert.deepEqual(z, { bad: null, n: heics.length }, 'ZIP read back');
      await ctx.close();
      results.push(`${heics.length} HEIC through WebCodecs in Chrome ${version}: sizes, corner colours of ${Object.keys(CORNERS).length} turned/mirrored copies, orientation 1, GPS out, P3 profile, ZIP (python zipfile), 0 requests`);
    }
    { // published phone and camera files (bets/webtools/fixtures/public-samples/heic, their SOURCES.md says what each holds)
      const PUB = path.join(ROOT, '../fixtures/public-samples/heic');
      const want = { 'arrow.heic': [3024, 4032], 'hdr-sample.heic': [1512, 850], '200MP.heic': [12240, 16320], 'spatial_photo.heic': [2560, 2560], 'L_exif_xmp_iptc.heic': [64, 64], 'sample-500kb.heic': [656, 369] };
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [...Object.keys(want), 'cat.hif'].map((f) => path.join(PUB, f)));
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
      const st = [await pg.$eval('#status', (e) => e.className + ' ' + e.textContent), ...await pg.$$eval('#output .notes li', (l) => l.map((e) => e.textContent))].join(' ');
      assert.ok(/\bok\b/.test(st), 'camera files: ' + st.slice(0, 300));
      assert.ok(st.includes('cat.hif: the video decoder of this device gives this picture back in a form whose colours this page cannot check'), 'cat.hif (10-bit 4:2:2) refused for its colours');
      const rows = await rowsOf(pg);
      for (const [f, wh] of Object.entries(want)) {
        const r = rows.find((x) => x.name === f.replace(/\.\w+$/, '.jpg')); assert.ok(r, 'result for ' + f);
        const m = metaOf(await blobOf(pg, r.href));
        assert.deepEqual([m.w, m.h], wh, f + ' size'); assert.equal(m.gps, false, f + ': no GPS by default');
        if (f === 'arrow.heic') { // its profile is on the tiles only (the grid item has none): copied byte for byte
          const src = fs.readFileSync(path.join(PUB, f)), i = src.indexOf('colrprof'), prof = src.subarray(i + 8, i - 4 + src.readUInt32BE(i - 4));
          assert.ok(i > 4 && m.icc.equals(prof), `arrow.heic: tile profile copied (${m.icc.length} of ${prof.length})`); }
        if (/^(hdr-sample|200MP|spatial_photo)/.test(f)) assert.ok(r.line.includes('only the main picture was converted'), f + ': other pictures said: ' + r.line);
        if (f === 'sample-500kb.heic') assert.ok(r.line.includes('decoded by this browser'), 'AVIF named .heic');
      }
      await ctx.close();
      results.push('published camera files: iPhone 8 Plus (tile profile copied), iPhone 13 Pro HDR, Galaxy 200 MP 12240 x 16320, Vision Pro stereo, 64 x 64 mono, AVIF named .heic converted; Sony 10-bit 4:2:2 refused for its colours');
    }
    { // keep everything: GPS stays; the cut file is refused
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', [path.join(DEV, 'h-corners-o6-gps.heic')]); await pg.selectOption('#hj-meta', 'all');
      await pg.click('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      const [r] = await rowsOf(pg), m = metaOf(await blobOf(pg, r.href));
      assert.deepEqual([m.w, m.h, m.orientation, m.gps], [480, 640, 1, true], 'Keep all: GPS kept, orientation 1');
      await ctx.close();
      const [ctx2, pg2] = await open(); // a new page: the list keeps the files already chosen
      await pg2.setInputFiles('#file', [path.join(DEV, 'x-cut.heic')]);
      await pg2.click('#run'); await pg2.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
      const cut = await pg2.$eval('#status', (e) => e.className + ' ' + e.textContent);
      assert.ok(/\berr\b/.test(cut) && cut.includes('x-cut.heic looks cut off'), 'cut file refused: ' + cut);
      assert.equal(await pg2.$$eval('#output a.dl', (l) => l.length), 0, 'cut file: no download');
      await ctx2.close();
      results.push('Keep all keeps GPS; the cut file is refused in words');
    }
    { // offline after load
      const [ctx, pg] = await open(); const tried = [];
      await ctx.setOffline(true); await ctx.route('**/*', (r) => { if (/^https?:/.test(r.request().url())) tried.push(r.request().url()); r.abort('internetdisconnected'); });
      await pg.setInputFiles('#file', [path.join(DEV, 'h-4032x3024.heic'), path.join(DEV, 'h-corners-gps.heic')]);
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
      assert.ok(/\bok\b/.test(await pg.$eval('#status', (e) => e.className)), 'offline run');
      assert.equal((await rowsOf(pg)).length, 3, 'offline: two JPG and the ZIP');
      assert.deepEqual(tried, [], 'offline: requests tried');
      await ctx.close();
      results.push('offline after load: 2 HEIC converted with the ZIP, 0 requests tried');
    }
    { // 50 photos of 4032 x 3024 in one run
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-heic-')); const src = fs.readFileSync(path.join(DEV, 'h-4032x3024.heic'));
      const many = Array.from({ length: 50 }, (_, i) => { const p = path.join(tmp, `IMG_${String(i + 1).padStart(4, '0')}.HEIC`); fs.writeFileSync(p, src); return p; });
      const [ctx, pg] = await open();
      await pg.setInputFiles('#file', many); const t0 = Date.now();
      await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
      const ms = Date.now() - t0, rows = await rowsOf(pg);
      assert.equal(rows.filter((r) => /^IMG_\d{4}\.jpg$/.test(r.name)).length, 50, '50 results');
      await ctx.close(); fs.rmSync(tmp, { recursive: true, force: true });
      results.push(`50 photos of 4032 x 3024 in one run: 50 JPG and a ZIP in ${(ms / 1000).toFixed(1)} s`);
    }
    assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
    console.log(results.join('\n'));
    console.log('HEIC CHROME OK');
  } catch (e) {
    console.log(results.join('\n'));
    console.error('HEIC CHROME FAIL:', e.message);
    process.exitCode = 1;
  } finally { await browser.close(); server.close(); }
})();
