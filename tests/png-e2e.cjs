// Browser checks for Compress Image's two PNG formats ("PNG, same pixels", "PNG, fewer colours").
// Called from e2e.cjs (pngChecks), or alone on a built site: node tests/png-e2e.cjs [dist folder]
// What it shows: no PNG module, worker or WebAssembly request on page load or while Auto/JPG/WebP are used; each
// format downloads only its own module when chosen; the slider is switched off and the format is explained;
// results are PNGs with the same pixels (same) or a palette (fewer), metadata dropped; a damaged PNG stops with
// its name while the result above it stays; the format works offline once loaded; no other host is contacted.
// Every wait is for a condition (a request, a status class), never a fixed sleep.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { decode, makePng, samePixels } = require('./png-read.cjs');

const PNG_REQ = /\/assets\/(png-compress|png-worker|png\/png-(same|fewer))(\.[0-9a-f]+\.h)?\.(js|wasm)(\?|$)/;

function fixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'png-e2e-'));
  const w = 240, h = 160;
  const rows = [...Array(h)].map((_, y) => { const b = Buffer.alloc(w * 4); for (let x = 0; x < w; x++) { b[x * 4] = x; b[x * 4 + 1] = y; b[x * 4 + 2] = (x * y) & 255; b[x * 4 + 3] = x < 20 ? 0 : 255; } return b; });
  const grad = makePng(w, h, 8, 6, rows, [['tEXt', Buffer.from('Comment\0a note that must not stay')], ['pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])]]);
  fs.writeFileSync(path.join(dir, 'grad.png'), grad);
  const broken = Buffer.from(grad); broken[60] ^= 0xff; // inside IHDR..IDAT: a CRC no longer matches
  fs.writeFileSync(path.join(dir, 'broken.png'), broken);
  // over 8 megapixels (a smooth picture, so it takes a while): for the progress display
  const rowsBig = [...Array(BIG.h)].map((_, y) => { const r = Buffer.alloc(BIG.w * 3); for (let x = 0; x < BIG.w; x++) { r[x * 3] = (x * 7 + y) & 255; r[x * 3 + 1] = (y * 3) & 255; r[x * 3 + 2] = ((x ^ y) * 5) & 255; } return r; });
  fs.writeFileSync(path.join(dir, 'big.png'), makePng(BIG.w, BIG.h, 8, 2, rowsBig));
  return dir;
}
const BIG = { w: 3400, h: 2500 };

async function pngChecks({ browser, base, results, external, errors }) {
  const dir = fixtures();
  const ctx = await browser.newContext({ acceptDownloads: true });
  const pg = await ctx.newPage();
  const seen = [];
  pg.on('request', (r) => { const u = new URL(r.url()); if (PNG_REQ.test(u.pathname)) seen.push(u.pathname); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
  ctx.on('request', (r) => { const u = new URL(r.url()); if (PNG_REQ.test(u.pathname) && !seen.includes(u.pathname)) seen.push(u.pathname); }); // worker requests
  pg.on('pageerror', (e) => errors.push(`png: ${e}`));
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(`png: ${m.text()}`); });
  const idleZip = pg.waitForRequest(/\/vendor\/fflate(\.[0-9a-f]+\.h)?\.mjs/, { timeout: 20000 }); // the page's idle-time work has run
  await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
  await idleZip;
  assert.deepEqual(seen, [], 'page load: no PNG module, worker or WebAssembly request');
  // the file list keeps earlier picks, so every run below starts on a freshly loaded page
  const open = async (format) => {
    await pg.goto(`${base}/en/compress-image/`, { waitUntil: 'networkidle' });
    if (!format) return;
    const want = format === 'png-same' ? /\/assets\/png\/png-same(\.[0-9a-f]+\.h)?\.wasm/ : format === 'png-fewer' ? /\/assets\/png\/png-fewer(\.[0-9a-f]+\.h)?\.wasm/ : null;
    const req = want && ctx.waitForEvent('requestfinished', { predicate: (r) => want.test(r.url()), timeout: 20000 }); // the module has arrived
    await pg.selectOption('#format', format);
    if (req) { await req; await pg.waitForSelector('#format-note:not(:empty)', { timeout: 20000 }); }
  };
  const runOk = async (files) => {
    await pg.setInputFiles('#file', files.map((f) => path.join(dir, f)));
    await pg.click('#run');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 });
    return pg.$eval('#status', (e) => ({ cls: e.className, text: e.textContent }));
  };
  const blobs = async () => {
    const links = await pg.$$eval('#output a.dl', (as) => as.map((a) => ({ href: a.href, name: a.getAttribute('download') })));
    const out = [];
    for (const l of links) out.push({ name: l.name, buf: Buffer.from(await pg.evaluate(async (h) => { const b = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (const v of b) s += String.fromCharCode(v); return btoa(s); }, l.href), 'base64') });
    return out;
  };
  for (const f of ['same', 'image/jpeg', 'image/webp']) { // Auto, JPG and WebP never load the PNG code
    await open(f);
    const st = await runOk(['grad.png']);
    assert.ok(st.cls.includes('ok'), `${f}: ${st.text}`);
  }
  assert.deepEqual(seen, [], 'Auto, JPG and WebP runs: no PNG module, worker or WebAssembly request');
  results.push('png: page load and Auto/JPG/WebP runs made 0 requests for the PNG module, worker or WebAssembly');

  // PNG, same pixels: chosen -> its module is fetched (and only it)
  await open('png-same');
  assert.equal(await pg.$eval('#quality', (e) => e.disabled), true, 'slider switched off for PNG, same pixels');
  assert.ok(/every pixel stays exactly as it was/.test(await pg.$eval('#format-note', (e) => e.textContent)), 'same-pixels note shown');
  assert.ok(!seen.some((u) => /png-fewer/.test(u)), 'same pixels does not fetch the fewer-colours module');
  const input = fs.readFileSync(path.join(dir, 'grad.png'));
  let st = await runOk(['grad.png']);
  assert.ok(st.cls.includes('ok'), st.text);
  let [b, ...more] = await blobs();
  assert.equal(more.length, 0, 'one result');
  assert.equal(b.name, 'grad-small.png');
  assert.ok(b.buf.length < input.length, 'smaller');
  let d = decode(b.buf);
  assert.ok(samePixels(decode(input), d), 'same pixels, alpha-0 RGB included');
  assert.ok(!d.types.includes('tEXt') && d.types.includes('pHYs'), 'tEXt dropped, pHYs kept: ' + d.types);
  results.push(`png same pixels: ${input.length} -> ${b.buf.length} bytes, pixels the same, tEXt dropped, pHYs kept; only png-same.wasm fetched`);

  // offline after the module is loaded: still works, and nothing is sent
  await open('png-same');
  await ctx.setOffline(true);
  st = await runOk(['grad.png']);
  await ctx.setOffline(false);
  assert.ok(st.cls.includes('ok'), 'offline: ' + st.text);
  results.push('png same pixels: works offline once chosen');

  // a damaged PNG after a good one: stops with its name, the first result stays
  await open('png-same');
  st = await runOk(['grad.png', 'broken.png']);
  assert.ok(st.cls.includes('err') && /broken\.png is not a complete, valid PNG file \(a checksum does not match/.test(st.text), st.text);
  assert.equal((await blobs()).length, 1, 'the result before the damaged file can still be saved');
  results.push('png same pixels: [good, damaged] -> damaged one named, first result kept');

  // PNG, fewer colours
  await open('png-fewer');
  assert.ok(/at most 256 colours, so pixels change/.test(await pg.$eval('#format-note', (e) => e.textContent)), 'fewer-colours note says pixels change');
  st = await runOk(['grad.png']);
  assert.ok(st.cls.includes('ok'), st.text);
  [b] = await blobs();
  d = decode(b.buf);
  assert.equal(d.ct, 3, 'fewer colours gives a palette PNG');
  assert.ok(b.buf.length < input.length && !d.types.includes('tEXt'), 'smaller, tEXt dropped');
  results.push(`png fewer colours: ${input.length} -> ${b.buf.length} bytes, palette PNG, tEXt dropped`);

  // one big file (over 8 megapixels): the bar shows the module's progress in percent and the seconds, the percent
  // keeps rising while it works, the status line (read out) changes only in 10% steps; hidden again when done
  await open('png-same');
  await pg.evaluate(() => {
    const box = document.getElementById('progress'), status = document.getElementById('status');
    window.__pngBar = []; window.__pngStatus = [];
    new MutationObserver(() => { if (!box.hidden) window.__pngBar.push([performance.now(), box.querySelector('span').textContent, box.querySelector('progress').value]); }).observe(box, { attributes: true, childList: true, subtree: true, characterData: true });
    new MutationObserver(() => window.__pngStatus.push(status.textContent)).observe(status, { childList: true, subtree: true, characterData: true });
  });
  const t0 = Date.now();
  st = await runOk(['big.png']);
  const took = Date.now() - t0;
  assert.ok(st.cls.includes('ok'), st.text);
  const bar = await pg.evaluate(() => window.__pngBar), said = await pg.evaluate(() => window.__pngStatus);
  assert.ok(bar.length && bar.every(([, t]) => /^\d+% · \d+ s$/.test(t)), 'big file: the bar showed percent and seconds: ' + JSON.stringify(bar.slice(0, 5)));
  const pct = bar.map(([, t]) => +t.split('%')[0]);
  assert.ok(pct.every((v, i) => i === 0 || v >= pct[i - 1]), 'percent never goes back');
  assert.ok(new Set(pct).size >= 10 && pct.at(-1) >= 80, `percent rose in ${new Set(pct).size} steps to ${pct.at(-1)}%`);
  const changed = bar.filter((_, i) => i === 0 || pct[i] !== pct[i - 1]).map(([t]) => t);
  const gap = Math.max(0, ...changed.slice(1).map((t, i) => t - changed[i])); // longest time the percent stood still
  const steps = said.filter((t) => /^Working… \d+%$/.test(t));
  assert.ok(steps.length >= 3 && steps.length <= 11, 'status line in 10% steps: ' + JSON.stringify(said));
  assert.equal(await pg.$eval('#progress', (e) => e.hidden), true, 'bar hidden again when done');
  results.push(`png: one ${BIG.w} x ${BIG.h} file (${(BIG.w * BIG.h / 1e6).toFixed(1)} MP): bar rose through ${new Set(pct).size} percent values to ${pct.at(-1)}% in ${(took / 1000).toFixed(1)} s (percent unchanged at most ${(gap / 1000).toFixed(1)} s), status line ${steps.length} times (10% steps), bar hidden when done`);
  { // the same big file with fewer colours (2026-11-30 rehearsal: 25% -> 15% -> 25%, the colour stage then encoding)
    await open('png-fewer');
    await pg.evaluate(() => { const box = document.getElementById('progress'); window.__pngBar = []; new MutationObserver(() => { if (!box.hidden) window.__pngBar.push(box.querySelector('span').textContent); }).observe(box, { attributes: true, childList: true, subtree: true, characterData: true }); });
    const sf = await runOk(['big.png']);
    assert.ok(sf.cls.includes('ok'), sf.text);
    const pf = (await pg.evaluate(() => window.__pngBar)).map((t) => +t.split('%')[0]);
    const order = pf.filter((v, i) => i === 0 || v !== pf[i - 1]);
    assert.ok(order.length >= 10, 'fewer colours, big file: percent shown ' + order.join(' '));
    assert.ok(order.every((v, i) => i === 0 || v > order[i - 1]), 'fewer colours, big file: percent went back: ' + order.join(' '));
    results.push(`png fewer colours: ${BIG.w} x ${BIG.h} file, percent ${order[0]}% -> ${order.at(-1)}% in ${order.length} steps, never back`);
  }

  // the worker stops after it was ready (for example ended by the browser): the next file starts a new worker
  const urls = [];
  ctx.on('request', (r) => urls.push(r.url()));
  await pg.evaluate(async () => { const m = await import('/assets/png-compress.js'); const e = await m.prepare(document.getElementById('format').value.slice(4)); e.w.dispatchEvent(new ErrorEvent('error', { cancelable: true, message: 'stopped (test)' })); });
  await pg.setInputFiles('#file', [path.join(dir, 'grad.png')]);
  await pg.click('#run');
  await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
  st = await pg.$eval('#status', (e) => ({ cls: e.className, text: e.textContent }));
  assert.ok(st.cls.includes('ok'), 'after the worker stopped: ' + st.text);
  assert.ok(urls.some((u) => /png-worker(\.[0-9a-f]+\.h)?\.js\?retry=\d/.test(u)), 'a new worker was started: ' + urls.filter((u) => /png/.test(u)).join(' '));
  results.push('png: after the worker stopped, the next run started a new worker and finished');

  // the worker stops while it works on a file: the page is not told why, so the message names no cause (memory is
  // only named when the module or the browser reported it: tg_oom, RangeError)
  await pg.setInputFiles('#file', [path.join(dir, 'big.png')]);
  await pg.click('#run');
  await pg.waitForSelector('#progress:not([hidden])', { timeout: 30000 });
  await pg.evaluate(async () => { const m = await import('/assets/png-compress.js'); const e = await m.prepare(document.getElementById('format').value.slice(4)); e.w.dispatchEvent(new ErrorEvent('error', { cancelable: true, message: 'stopped (test)' })); });
  await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
  st = await pg.$eval('#status', (e) => ({ cls: e.className, text: e.textContent }));
  assert.ok(st.cls.includes('err') && /stopped part way/.test(st.text) && !/memory/i.test(st.text), 'stopped mid-run: ' + st.text);
  results.push('png: worker stopped mid-run: "stopped part way" without naming memory');

  // Target size with a PNG format: the two formats do not aim for a size, so the field (and its unit) is off and
  // the note says why; a value typed earlier is kept, not used, and works again for Auto
  await pg.selectOption('#format', 'same');
  await pg.fill('#target', '5');
  assert.equal(await pg.$eval('#quality', (e) => e.disabled), true, 'Auto with a target: slider off');
  await pg.selectOption('#format', 'png-fewer');
  for (let i = 0; i < 200 && !(await pg.$eval('#format-note', (e) => /Target size is not used/.test(e.textContent))); i++) await pg.waitForTimeout(100); // no waitForFunction: the CSP has no unsafe-eval
  const tk = await pg.evaluate(() => ({ t: document.getElementById('target').disabled, u: document.getElementById('target-unit').disabled, q: document.getElementById('quality').disabled, d: document.getElementById('quality').getAttribute('aria-describedby'), td: document.getElementById('target').getAttribute('aria-describedby'), ud: document.getElementById('target-unit').getAttribute('aria-describedby'), note: document.getElementById('format-note').textContent }));
  assert.ok(tk.t && tk.u && tk.q && tk.d === 'format-note' && tk.td === 'format-note' && tk.ud === 'format-note' && /Target size is not used/.test(tk.note), 'PNG format: target and slider off, the slider points to the note: ' + JSON.stringify(tk));
  await pg.setInputFiles('#file', [path.join(dir, 'grad.png')]);
  await pg.click('#run');
  await pg.waitForSelector('#status.ok, #status.err', { timeout: 30000 });
  st = await pg.$eval('#status', (e) => ({ cls: e.className, text: e.textContent }));
  b = (await blobs()).find((x) => /^grad.*\.png$/.test(x.name)); // the picker may still list earlier files
  assert.ok(st.cls.includes('ok') && b && decode(b.buf).ct === 3 && !/target/i.test(st.text), 'PNG format ignores the 5 KB in the field: ' + st.text);
  await pg.selectOption('#format', 'image/webp');
  const back = await pg.evaluate(() => ({ t: document.getElementById('target').disabled, q: document.getElementById('quality').disabled, v: document.getElementById('target').value, d: document.getElementById('quality').getAttribute('aria-describedby'), td: document.getElementById('target').getAttribute('aria-describedby'), ud: document.getElementById('target-unit').getAttribute('aria-describedby') }));
  assert.ok(!back.t && back.q && back.v === '5' && back.d === 'target-help' && back.td === 'target-help' && back.ud === null, 'back to WebP: target on again with its value, slider off for it: ' + JSON.stringify(back));
  await pg.fill('#target', '');
  results.push(`png: with a PNG format the target field is off (note says why), a typed 5 KB is ignored (palette PNG ${b.buf.length} bytes) and is used again after choosing WebP`);

  await pg.selectOption('#format', 'same');
  assert.equal(await pg.$eval('#quality', (e) => e.disabled), false, 'slider back on for Auto');
  await ctx.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
module.exports = { pngChecks };

if (require.main === module) { // alone: node tests/png-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await pngChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PNG E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PNG E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
