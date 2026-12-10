// Sign PDF checks. signNodeChecks: the engine copy in src/pdf-append/ is the engine folder's source byte for byte, and
// the page script keeps nothing (no storage calls). signChecks (browser): signatures made the three ways, date, text and
// check mark; dragging, resizing, removing and the keys; every page; the place of each item in the saved file against
// the place on the screen, by pixels (Poppler, crop box, pages turned 0/90/180/270, a small crop box, pages of other
// sizes, a page whose drawing leaves its state changed); the saved file starts with the original bytes; signed test
// files still verify with pdfsig; refusals (password, certified with no changes, content it cannot follow); 360 and
// 1280 px without sideways scroll, axe, no storage, no request after the file is chosen besides this site's engines.
// Called from e2e.cjs.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ENGINE = path.join(ROOT, '..', 'engines', 'pdf-append');

function signNodeChecks({ results }) {
  // the copy is the engine, unchanged: same file names, same bytes (fix the engine folder, then copy again)
  const a = fs.readdirSync(path.join(ENGINE, 'src')).filter((f) => f.endsWith('.js')).sort(), b = fs.readdirSync(path.join(ROOT, 'src/pdf-append')).sort();
  assert.deepEqual(b, a, 'src/pdf-append holds exactly the files of engines/pdf-append/src');
  for (const f of a) assert.ok(fs.readFileSync(path.join(ENGINE, 'src', f)).equals(fs.readFileSync(path.join(ROOT, 'src/pdf-append', f))), `src/pdf-append/${f} differs from engines/pdf-append/src/${f}: change the engine folder, then copy it`);
  // nothing the user makes is kept: no storage in the page script or the engine
  for (const f of ['src/tools/sign-pdf.js', ...a.map((x) => 'src/pdf-append/' + x)]) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/localStorage|sessionStorage|indexedDB|caches\.open|document\.cookie|navigator\.sendBeacon|XMLHttpRequest|\bfetch\s*\(|WebSocket/.test(t), `${f}: storage or network call`);
  }
  results.push(`sign-pdf: src/pdf-append = engines/pdf-append/src (${a.length} files, byte for byte); no storage or network call in the page script or the engine`);
}

// ---------- test files ----------
function png(w, h, px) { // 8-bit RGBA, px(x, y) -> [r, g, b, a]
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function samples(dir) {
  const L = await import(path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'));
  const { PDFDocument, StandardFonts, PDFName, PDFNumber } = L;
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  const raw = (pg, text) => pg.node.set(PDFName.of('Contents'), d.context.register(d.context.stream(text)));
  const label = (pg, t) => pg.drawText(t, { x: 20, y: pg.getMediaBox().y + pg.getMediaBox().height - 40, size: 18, font: f });
  // GEOM: [what, mediaBox w, h, crop box or null, rotate]
  const GEOM = [['upright', 400, 500, null, 0], ['turned 90', 400, 500, null, 90], ['turned 180', 400, 500, null, 180], ['turned 270', 400, 500, null, 270],
    ['small crop box', 600, 800, [100, 150, 300, 400], 0], ['small landscape', 300, 200, null, 0], ['crop box and turned 90', 500, 700, [50, 60, 400, 340], 90], ['US Letter', 612, 792, null, 0]];
  for (const [what, w, h, crop, rot] of GEOM) {
    const pg = d.addPage([w, h]);
    if (crop) pg.setCropBox(...crop);
    const bx = crop ? { x: crop[0], y: crop[1] } : { x: 0, y: 0 };
    pg.drawText(what, { x: bx.x + 12, y: bx.y + 12, size: 12, font: f });
    if (rot) pg.node.set(PDFName.of('Rotate'), PDFNumber.of(rot));
  }
  { // a page whose drawing leaves a scaled state open (q ... cm, no Q): the engine starts its own drawing from the page's first state
    const pg = d.addPage([400, 500]); raw(pg, 'q 0.5 0 0 0.5 0 0 cm 0 0 1 rg 20 20 100 100 re f');
  }
  { // a page whose drawing has an unterminated string: the engine cannot follow it, so nothing may be put on it
    const pg = d.addPage([400, 500]); raw(pg, '0 g 20 20 50 50 re f BT /F1 12 Tf 10 10 Td (no end');
  }
  fs.writeFileSync(path.join(dir, 'geom.pdf'), Buffer.from(await d.save({ useObjectStreams: false })));
  { const p = await PDFDocument.create(); const ff = await p.embedFont(StandardFonts.Helvetica); for (let i = 1; i <= 3; i++) p.addPage([400, 500]).drawText(`Plain page ${i}`, { x: 30, y: 440, size: 20, font: ff }); fs.writeFileSync(path.join(dir, 'plain.pdf'), Buffer.from(await p.save())); }
  { // encrypted, opens without a password (empty user password): still refused
    const C = await import(path.join(ROOT, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js'));
    const e = await C.PDFDocument.load(fs.readFileSync(path.join(dir, 'plain.pdf'))); e.encrypt({ userPassword: '', ownerPassword: 'owner-pw', permissions: { modifying: false } });
    fs.writeFileSync(path.join(dir, 'locked.pdf'), Buffer.from(await e.save()));
  }
  fs.writeFileSync(path.join(dir, 'packed-big.pdf'), packedBig());
  // signed test files: a throwaway self-signed key made by openssl in a temporary folder and deleted (engine's own script)
  const r = spawnSync(process.execPath, [path.join(ENGINE, 'tests/make-signed.mjs'), dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'make-signed.mjs: ' + r.stderr);
  fs.writeFileSync(path.join(dir, 'ink.png'), png(300, 100, () => [0, 0, 0, 255])); // an opaque black box: its place shows exactly in a rendering
  fs.writeFileSync(path.join(dir, 'on-white.png'), png(400, 200, (x, y) => (x >= 100 && x < 300 && y >= 50 && y < 150 ? [10, 10, 60, 255] : [255, 255, 255, 255])));
  return GEOM.length;
}

// ---------- helpers ----------
// one page whose resources (its XObject dictionary) sit in an object stream that unpacks to one byte past the engine's
// most for a stream (128 MiB): opening does not need them, saving items on the page does (about 130 KB packed)
function packedBig() {
  const most = 128 * 1048576, parts = [Buffer.from('%PDF-1.7\n')], offs = {}; let at = parts[0].length;
  const push = (n, b) => { offs[n] = at; parts.push(b); at += b.length; };
  push(1, Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));
  push(2, Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'));
  push(3, Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject 6 0 R >> /Contents 4 0 R >>\nendobj\n'));
  push(4, Buffer.from('4 0 obj\n<< /Length 6 >>\nstream\n0 0 m\n\nendstream\nendobj\n'));
  const head = '6 0 ', packed = zlib.deflateSync(Buffer.concat([Buffer.from(head + '<< >>'), Buffer.alloc(most + 1, 32)]), { level: 9 });
  push(5, Buffer.concat([Buffer.from(`5 0 obj\n<< /Type /ObjStm /N 1 /First ${head.length} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`), packed, Buffer.from('\nendstream\nendobj\n')]));
  const row = (t, a, b) => { const r = Buffer.alloc(7); r[0] = t; r.writeUInt32BE(a, 1); r.writeUInt16BE(b, 5); return r; };
  const xrefAt = at, rows = Buffer.concat([row(0, 0, 65535), ...[1, 2, 3, 4, 5].map((n) => row(1, offs[n], 0)), row(2, 5, 0), row(1, xrefAt, 0)]);
  push(7, Buffer.concat([Buffer.from(`7 0 obj\n<< /Type /XRef /Size 8 /W [1 4 2] /Root 1 0 R /Length ${rows.length} >>\nstream\n`), rows, Buffer.from(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`)]));
  return Buffer.concat(parts);
}
const pdfsigValid = (file) => { const r = spawnSync('pdfsig', [file], { encoding: 'utf8' }); return { valid: (r.stdout.match(/Signature Validation: Signature is Valid\./g) || []).length, sigs: (r.stdout.match(/^Signature #\d+:/gm) || []).length, out: r.stdout }; };
// gray rendering of every page as displayed (crop box, rotation), 72 dpi: 1 pixel per point
function render(pdf, tmp, tag) {
  const p = path.join(tmp, tag + '.pdf'); fs.writeFileSync(p, pdf);
  const pre = path.join(tmp, tag);
  execFileSync('pdftoppm', ['-r', '72', '-gray', '-cropbox', p, pre], { stdio: 'ignore' });
  return fs.readdirSync(tmp).filter((f) => f.startsWith(tag + '-') && f.endsWith('.pgm')).sort().map((f) => { const b = fs.readFileSync(path.join(tmp, f)); const m = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(b.toString('latin1', 0, 40)); return { w: +m[1], h: +m[2], px: b.subarray(m[0].length) }; });
}
// the box around the pixels that differ by more than 60 of 255 between two renderings of the same page
function diffBox(a, b) {
  assert.ok(a.w === b.w && a.h === b.h, `page size changed in the rendering: ${a.w}x${a.h} -> ${b.w}x${b.h}`);
  let x0 = a.w, y0 = a.h, x1 = -1, y1 = -1;
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) if (Math.abs(a.px[y * a.w + x] - b.px[y * a.w + x]) > 60) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

async function signChecks({ browser, base, results, external, errors, axeJs }) {
  const URL_ = `${base}/en/sign-pdf/`, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sign-'));
  const nGeom = await samples(tmp);
  const F = (n) => path.join(tmp, n);
  const out = [];
  // offlineOk: the page is cut off on purpose before the engines load; the browser's own "failed to load" lines are expected
  const open = async (viewport = { width: 1280, height: 900 }, extra = {}, offlineOk = false) => {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport, ...extra }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`sign-pdf: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error' && !(offlineOk && /ERR_INTERNET_DISCONNECTED/.test(m.text()))) errors.push(`sign-pdf: ${m.text()}`); });
    const reqs = [];
    pg.on('request', (r) => { const u = new URL(r.url()); reqs.push({ url: r.url(), method: r.method(), post: r.postData() }); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, reqs];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const choose = async (pg, file) => { await pg.setInputFiles('#file', F(file)); await waitFor(pg, () => pg.$eval('#sg-info', (e, n) => e.textContent.includes(n) && !/^Opening/.test(e.textContent), file).catch(() => false), 'opened ' + file); };
  const waitFor = (pg, fn, what, ms = 15000) => WAIT.untilNode(fn, what, ms); // tests/wait.cjs (fn reads the page from here)
  const info = (pg) => pg.$eval('#sg-info', (e) => [...e.childNodes].filter((n) => n.nodeName !== 'DETAILS').map((n) => n.textContent).join('')); // (without the Technical details box)
  const save = async (pg) => {
    await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    const href = await pg.$eval('#output a.dl', (a) => a.href).catch(() => null);
    return { ok: /\bok\b/.test(cls), st, pdf: href ? await blobOf(pg, href) : null, name: await pg.$eval('#output a.dl', (a) => a.getAttribute('download')).catch(() => null) };
  };
  const nItems = (pg) => pg.$$eval('.sg-item', (l) => l.length);
  // making a picture is asynchronous (PNG encoding): wait until the count is reached, then check it is not passed
  const waitItems = async (pg, n, what) => { await waitFor(pg, async () => (await nItems(pg)) >= n, what).catch(() => {}); assert.equal(await nItems(pg), n, what); };
  // put the page in view and touch it, so the next item goes on it
  const onPage = async (pg, i) => { await pg.$eval(`.sg-page[data-page="${i}"]`, (f) => f.scrollIntoView({ block: 'center' })); await pg.waitForTimeout(80); const b = await pg.$eval(`.sg-page[data-page="${i}"] .sg-layer`, (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width * 0.1, r.top + r.height / 2]; }); await pg.mouse.click(b[0], b[1]); };
  const prefixSame = (pdf, src) => pdf.length > src.length && pdf.subarray(0, src.length).equals(src);
  const storageEmpty = (pg) => pg.evaluate(async () => ({ local: localStorage.length, session: sessionStorage.length, idb: (await indexedDB.databases()).length, caches: (await caches.keys()).length, cookie: document.cookie }));

  { // the three ways to make a signature, a date, a text and a check mark; keys; remove; every page; the saved file
    const [ctx, pg, reqs] = await open();
    const before = reqs.length;
    await choose(pg, 'plain.pdf');
    assert.ok(/^plain\.pdf: 3 pages\./.test(await info(pg)), await info(pg));
    // engines fetched now, from this site only: the page script asked for no engine before
    const loaded = reqs.slice(before).map((r) => new URL(r.url).pathname);
    assert.ok(loaded.some((p) => /^\/assets\/pdf-append\/index\.[0-9a-f]{10}\.h\.js$/.test(p)) && loaded.some((p) => /\/vendor\/pdfjs\/pdf\.min\./.test(p)), 'engines fetched when the file was chosen: ' + loaded.join(' '));
    assert.ok(!reqs.slice(0, before).some((r) => /pdf-append|pdfjs/.test(r.url)), 'no engine fetched before a file was chosen');
    await waitFor(pg, () => pg.$$eval('.sg-sheet.drawn', (l) => l.length >= 1), 'first page drawn');
    // drawing with the mouse
    await pg.click('#sg-new-sig'); assert.equal(await pg.getAttribute('#sg-new-sig', 'aria-expanded'), 'true');
    const pad = await pg.$eval('#sg-pad', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    await pg.mouse.move(pad[0] + 30, pad[1] + 100); await pg.mouse.down();
    for (let k = 1; k <= 20; k++) await pg.mouse.move(pad[0] + 30 + k * 12, pad[1] + 100 - Math.sin(k / 3) * 40);
    await pg.mouse.up();
    await pg.click('#sg-make');
    await waitItems(pg, 1, 'drawn signature placed');
    assert.equal(await pg.isHidden('#sg-maker'), true, 'maker closed after Add signature');
    // typing a name
    await pg.click('#sg-new-sig'); await pg.check('input[name=sg-how][value=type]'); await pg.fill('#sg-name', 'Alex Example'); await pg.selectOption('#sg-ink', 'blue'); await pg.click('#sg-make');
    await waitItems(pg, 2, 'typed signature placed');
    // a picture, white made transparent
    await pg.click('#sg-new-sig'); await pg.check('input[name=sg-how][value=pic]'); await pg.setInputFiles('#sg-pic', F('on-white.png'));
    await pg.waitForSelector('#sg-pic-view:not([hidden])'); await pg.click('#sg-make');
    await waitItems(pg, 3, 'three signatures');
    assert.equal(await pg.$$eval('.sg-made-btn', (l) => l.length), 3, 'three signatures in the row to put again');
    // the picture was cut to its ink: 200 x 100 px of 400 x 200, plus 2 px around it
    const picSize = await pg.$$eval('.sg-made-btn img', (l) => l.map((i) => [i.naturalWidth, i.naturalHeight]));
    assert.deepEqual(picSize[2], [204, 104], 'white background cut away: ' + JSON.stringify(picSize));
    // date, text (Korean too: pictures, not PDF text), check
    await pg.selectOption('#sg-date-fmt', 'long'); await pg.click('#sg-add-date'); await waitItems(pg, 4, 'date');
    await pg.fill('#sg-text', '서명 Alex'); await pg.click('#sg-add-text'); await waitItems(pg, 5, 'text');
    await pg.click('#sg-add-check'); await waitItems(pg, 6, 'check');
    const names = await pg.$$eval('.sg-item', (l) => l.map((e) => e.getAttribute('aria-label')));
    assert.ok(/^Signature 1, page \d, /.test(names[0]) && /^Signature 2,/.test(names[1]) && /^Date [A-Z][a-z]+ \d+, 20\d\d, page/.test(names[3]) && /^Text 서명 Alex, page/.test(names[4]) && /^Check mark, page/.test(names[5]), 'item names: ' + names.join(' | '));
    // keys on the check mark (focused after it was added)
    const at = async () => pg.$eval('.sg-item.sel', (e) => e.getAttribute('aria-label'));
    const num = (s) => s.match(/(\d+) by (\d+) points, (\d+) from the left and (\d+) from the top/).slice(1).map(Number);
    const k0 = num(await at());
    await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('ArrowRight'); await pg.keyboard.press('ArrowDown');
    const k1 = num(await at());
    assert.deepEqual([k1[2] - k0[2], k1[3] - k0[3]], [4, 2], `arrow keys move 2 pt: ${k0} -> ${k1}`);
    await pg.keyboard.press('Shift+ArrowRight');
    const k2 = num(await at());
    assert.ok(k2[0] === k1[0] + 4 && k2[1] === k1[1] + 4, `Shift+Right makes it 4 pt larger: ${k1} -> ${k2}`);
    assert.ok(/^Check mark resized to 20 by 20 points\.$/.test(await pg.$eval('#status', (e) => e.textContent)), 'resize said');
    // drag with the mouse, then resize by the corner
    const box0 = await pg.$eval('.sg-item.sel > :is(img, svg)', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    await pg.mouse.move(box0[0] + box0[2] / 2, box0[1] + box0[3] / 2); await pg.mouse.down(); await pg.mouse.move(box0[0] + box0[2] / 2 - 60, box0[1] + box0[3] / 2 + 40, { steps: 5 }); await pg.mouse.up();
    const box1 = await pg.$eval('.sg-item.sel > :is(img, svg)', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    assert.ok(Math.abs(box1[0] - box0[0] + 60) < 1.5 && Math.abs(box1[1] - box0[1] - 40) < 1.5, `dragged: ${box0} -> ${box1}`);
    await pg.$eval('.sg-item.sel', (e) => e.scrollIntoView({ block: 'center' }));
    const box1b = await pg.$eval('.sg-item.sel > :is(img, svg)', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    const grip = await pg.$eval('.sg-item.sel .sg-grip', (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await pg.mouse.move(grip[0], grip[1]); await pg.mouse.down(); await pg.mouse.move(grip[0] + 30, grip[1] + 5, { steps: 4 }); await pg.mouse.up();
    const box2 = await pg.$eval('.sg-item.sel > :is(img, svg)', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    assert.ok(Math.abs(box2[2] - box1b[2] - 30) < 1.5 && Math.abs(box2[3] - box2[2]) < 1 && Math.abs(box2[0] - box1b[0]) < 0.5, `resized by the corner, square kept: ${box1b} -> ${box2}`);
    // Delete removes, focus stays on something useful
    await pg.focus('.sg-item.sel'); await pg.keyboard.press('Delete');
    assert.equal(await nItems(pg), 5, 'Delete removed the check mark');
    assert.ok(/^Check mark removed from page \d\.$/.test(await pg.$eval('#status', (e) => e.textContent)));
    assert.equal(await pg.evaluate(() => document.activeElement === document.body), false, 'focus not lost after removing');
    // the typed signature on every page
    await pg.focus('.sg-item[data-n="2"]');
    const name2 = await at();
    await pg.click('#sg-every');
    assert.equal(await nItems(pg), 7, 'Same place on every page: 2 more');
    assert.ok(/^Signature 2 put on 2 more pages\.$/.test(await pg.$eval('#status', (e) => e.textContent)));
    assert.equal(await pg.$$eval('.sg-page', (l) => l.map((f) => f.querySelectorAll('.sg-item').length).filter((n) => n > 0).length), 3, 'items on all 3 pages');
    void name2;
    // a signature from the row, again
    await pg.click('.sg-made-btn >> nth=0');
    await waitItems(pg, 8, 'placed again from the row');
    const r = await save(pg);
    assert.ok(r.ok, r.st);
    assert.equal(r.name, 'plain-signed.pdf');
    const src = fs.readFileSync(F('plain.pdf'));
    assert.ok(prefixSame(r.pdf, src), 'saved file starts with the original bytes');
    assert.ok(r.st.includes(`The first ${src.length.toLocaleString('en-US')} bytes of the saved file are your original file, unchanged; 8 items on 3 pages were added after them`), r.st);
    fs.writeFileSync(path.join(tmp, 'r.pdf'), r.pdf);
    assert.ok(/Pages:\s+3\b/.test(execFileSync('pdfinfo', [path.join(tmp, 'r.pdf')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })), 'pdfinfo reads 3 pages');
    const imgs = execFileSync('pdfimages', ['-list', path.join(tmp, 'r.pdf')], { encoding: 'utf8' }).split('\n').filter((l) => /^\s+\d+\s+\d+\s+image/.test(l));
    assert.ok(imgs.length >= 7, 'pictures in the file: ' + imgs.length); // 7 pictures shown (Signature 2 three times stored once, drawn 3 times; check is a line)
    // the result drawn again from the saved file (RESULTS preview 'pages')
    await waitFor(pg, () => pg.$$eval('.sg-out canvas', (l) => l.length === 3), 'result pages drawn');
    assert.deepEqual(await pg.$$eval('.sg-out figcaption', (l) => l.map((e) => e.textContent)), ['Page 1 of the saved file', 'Page 2 of the saved file', 'Page 3 of the saved file']);
    // nothing kept, nothing sent: no storage; after choosing the file, only GET requests to this site's engine and font files
    assert.deepEqual(await storageEmpty(pg), { local: 0, session: 0, idb: 0, caches: 0, cookie: '' }, 'storage');
    const after = reqs.slice(before).filter((q) => !/^(blob|data):/.test(q.url));
    assert.ok(after.every((q) => q.method === 'GET' && !q.post && /^\/(assets\/pdf-append\/|vendor\/pdfjs\/)/.test(new URL(q.url).pathname)), 'requests after the file was chosen: ' + after.map((q) => q.method + ' ' + new URL(q.url).pathname).join(', '));
    out.push(`three ways (drawn, typed, picture with white cut away to 204 x 104 px), date, Korean text, check; keys (move 2 pt, Shift resize 4 pt, Delete), drag, corner resize; every page; saved: original bytes first, 8 items on 3 pages, result drawn again; storage empty; after choosing the file ${after.length} requests, all GET to this site's engines`);
    await ctx.close();
  }

  { // place on the screen = place in the file: every kind of page of geom.pdf, rendered by Poppler with its crop box and rotation
    const [ctx, pg] = await open({ width: 1280, height: 900 });
    await choose(pg, 'geom.pdf');
    const n = await pg.$$eval('.sg-page', (l) => l.length);
    assert.equal(n, nGeom + 2);
    // the page Poppler and pdf.js would draw but the engine cannot follow is marked and takes nothing
    assert.deepEqual(await pg.$$eval('.sg-page.blocked', (l) => l.map((f) => +f.dataset.page)), [nGeom + 1], 'only the page with an unterminated string is blocked');
    assert.ok((await pg.$eval('.sg-page.blocked .sg-note', (e) => e.textContent)).startsWith('Items cannot be put on this page: the drawing instructions'), 'blocked page says why');
    assert.ok(/Items cannot be put on 1 page \(marked below\)\./.test(await info(pg)), await info(pg));
    await pg.click('#sg-new-sig'); await pg.check('input[name=sg-how][value=pic]'); await pg.uncheck('#sg-white'); await pg.setInputFiles('#sg-pic', F('ink.png')); await pg.waitForSelector('#sg-pic-view:not([hidden])'); await pg.click('#sg-make');
    await pg.focus('.sg-item'); await pg.keyboard.press('Delete'); await waitItems(pg, 0, 'removed'); // (the first one went on the page in view; placed again below, page by page)
    const placed = [];
    for (let i = 0; i < nGeom + 1; i++) {
      await onPage(pg, i);
      await waitFor(pg, () => pg.$eval(`.sg-page[data-page="${i}"] .sg-sheet`, (e) => e.classList.contains('drawn')), `page ${i + 1} drawn`);
      const before = await pg.$$eval(`.sg-page[data-page="${i}"] .sg-item`, (l) => l.length);
      await pg.click('.sg-made-btn >> nth=0');
      assert.equal(await pg.$$eval(`.sg-page[data-page="${i}"] .sg-item`, (l) => l.length), before + 1, `picture put on page ${i + 1} (the page touched)`);
      // move it off the middle by a drag (left and down by a page-dependent amount)
      const b = await pg.$eval(`.sg-page[data-page="${i}"] .sg-item.sel`, (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      await pg.mouse.move(b[0], b[1]); await pg.mouse.down(); await pg.mouse.move(b[0] - 25 - i * 3, b[1] + 30 + i * 4, { steps: 3 }); await pg.mouse.up();
      placed.push(await pg.$eval(`.sg-page[data-page="${i}"]`, (f) => { const s = f.querySelector('.sg-layer').getBoundingClientRect(), r = f.querySelector('.sg-item img').getBoundingClientRect(); return [(r.left - s.left) / s.width, (r.top - s.top) / s.height, (r.right - s.left) / s.width, (r.bottom - s.top) / s.height]; }));
    }
    const r = await save(pg);
    assert.ok(r.ok, r.st);
    const src = fs.readFileSync(F('geom.pdf'));
    assert.ok(prefixSame(r.pdf, src), 'original bytes first');
    const A = render(src, tmp, 'g0'), B = render(r.pdf, tmp, 'g1');
    const worst = [];
    for (let i = 0; i < nGeom + 2; i++) {
      const box = diffBox(A[i], B[i]);
      if (i === nGeom + 1) { assert.equal(box, null, 'the blocked page is unchanged'); continue; }
      const want = placed[i].map((v, k) => v * (k % 2 ? A[i].h : A[i].w));
      const off = Math.max(...box.map((v, k) => Math.abs(v - want[k])));
      worst.push(off.toFixed(2));
      assert.ok(off <= 1.5, `page ${i + 1} (${A[i].w} x ${A[i].h} pt as shown): on the screen ${want.map((v) => v.toFixed(1))}, in the file ${box} (off by ${off.toFixed(2)} pt)`);
    }
    out.push(`place on the screen = place in the file on ${nGeom + 1} pages (turned 0/90/180/270, small crop box, crop box + turned, other sizes, a page leaving its state changed): largest difference ${Math.max(...worst.map(Number)).toFixed(2)} pt (Poppler, 72 dpi, crop box); the page the engine cannot follow is blocked and unchanged`);
    // the screen at 1280 px: no sideways scroll, axe with items on the pages and the maker open
    await pg.click('#sg-new-sig');
    const m = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(m, 0, '1280 px sideways scroll');
    await pg.evaluate(fs.readFileSync(axeJs, 'utf8'));
    const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((y) => `${y.id}(${y.nodes.length}): ${y.nodes[0].target}`)));
    assert.deepEqual(v, [], 'axe sign-pdf 1280 px: ' + v.join(' | '));
    await pg.screenshot({ path: path.join(tmp, 'shot-1280.png') });
    await ctx.close();
  }

  { // the boxes to press of small items: date, text and check put one under another (each smaller than 24 px on the screen)
    // must still be 24 x 24 px or more (axe target-size, WCAG 2.5.8). The first version passed axe only because its
    // tests never had small items next to each other: a lone small target passes axe by its spacing exception.
    const sizes = [];
    for (const [vp, extra] of [[{ width: 1280, height: 900 }, {}], [{ width: 1280, height: 900 }, { colorScheme: 'dark' }], [{ width: 360, height: 740 }, { isMobile: true, hasTouch: true }], [{ width: 360, height: 740 }, { isMobile: true, hasTouch: true, colorScheme: 'dark' }], [{ width: 320, height: 640 }, { isMobile: true, hasTouch: true }], [{ width: 320, height: 640 }, { isMobile: true, hasTouch: true, colorScheme: 'dark' }]]) {
      const [ctx, pg] = await open(vp, extra);
      await choose(pg, 'plain.pdf');
      await pg.$eval('.sg-page', (f) => f.scrollIntoView({ block: 'center' }));
      await pg.$eval('#sg-add-date', (b) => b.click()); await waitItems(pg, 1, 'date');
      await pg.fill('#sg-text', 'OK'); await pg.$eval('#sg-add-text', (b) => b.click()); await waitItems(pg, 2, 'text');
      await pg.$eval('#sg-add-check', (b) => b.click()); await waitItems(pg, 3, 'check');
      const r = await pg.$$eval('.sg-item', (l) => l.map((e) => { const b = e.getBoundingClientRect(), v = e.firstElementChild.getBoundingClientRect(); return { bw: b.width, bh: b.height, vw: v.width, vh: v.height, inside: v.left >= b.left - 0.5 && v.right <= b.right + 0.5 && v.top >= b.top - 0.5 && v.bottom <= b.bottom + 0.5 }; }));
      assert.ok(r.every((x) => x.bw >= 23.99 && x.bh >= 23.99 && x.inside), `${vp.width} px: boxes to press ${JSON.stringify(r)}`);
      assert.ok(r.some((x) => x.vh < 24), `${vp.width} px: the test needs an item smaller than 24 px on the screen: ${JSON.stringify(r)}`);
      await pg.evaluate(fs.readFileSync(axeJs, 'utf8'));
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((y) => `${y.id}(${y.nodes.length}): ${y.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe sign-pdf ${vp.width} px with a date, a text and a check placed: ${v.join(' | ')}`);
      // saved too: the result shown, the placed items still there
      const sv = await save(pg); assert.ok(sv.ok, sv.st);
      const v2 = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((y) => `${y.id}(${y.nodes.length}): ${y.nodes[0].target}`)));
      assert.deepEqual(v2, [], `axe sign-pdf ${vp.width} px after saving: ${v2.join(' | ')}`);
      if (vp.width === 360 && !extra.colorScheme && process.env.SIGN_SHOTS) await pg.$eval('.sg-page', (f) => f.scrollIntoView({ block: 'center' })).then(() => pg.screenshot({ path: path.join(process.env.SIGN_SHOTS, 'sign-pdf-360-placed.png') }));
      sizes.push(`${vp.width} px${extra.colorScheme ? ' dark' : ''}: smallest visible ${Math.min(...r.map((x) => x.vh)).toFixed(1)} px high, smallest box to press ${Math.min(...r.map((x) => Math.min(x.bw, x.bh))).toFixed(1)} px`);
      await ctx.close();
    }
    out.push('date, text and check one under another: ' + sizes.join('; ') + ', axe 0 placed and after saving (1280, 360, 320, light and dark)');
  }
  { // a new file clears the last file's download link and result picture at once; so does a refused file
    const [ctx, pg] = await open();
    await choose(pg, 'plain.pdf'); await pg.click('#sg-add-check');
    const r = await save(pg); assert.ok(r.ok, r.st);
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 1);
    await choose(pg, 'geom.pdf');
    assert.deepEqual(await pg.$$eval('#output *', (l) => l.length), 0, 'output cleared when another file is chosen');
    await pg.click('#sg-add-check'); assert.ok((await save(pg)).ok);
    await choose(pg, 'locked.pdf');
    assert.deepEqual(await pg.$$eval('#output *', (l) => l.length), 0, 'output cleared when a refused file is chosen');
    await ctx.close();
    out.push('a new or refused file clears the last download link and result picture');
  }
  { // signed files: the signatures still verify; certified files need the box ticked (P 2, 3) or are refused (P 1)
    const cases = [['signed-approval.pdf', false], ['signed-twice.pdf', false], ['signed-certified-p2.pdf', true], ['signed-certified-p3-xref-stream.pdf', true]];
    const rows = [];
    for (const [f, consent] of cases) {
      const [ctx, pg] = await open();
      await choose(pg, f);
      assert.ok((await pg.$eval('#sg-warn', (e) => e.textContent)).includes('This file has a digital signature. This tool does not change the original bytes'), f + ': signature note');
      await pg.click('#sg-add-check');
      if (consent) {
        const r0 = await save(pg);
        assert.ok(!r0.ok && r0.st.includes(`Tick "I understand; add my items anyway" first, or keep ${f} as it is.`), f + ': ' + r0.st);
        await pg.check('#sg-consent');
      }
      const r = await save(pg);
      assert.ok(r.ok && /The digital signature in the file covers the original part only, as before\./.test(r.st), f + ': ' + r.st);
      const src = fs.readFileSync(F(f)); assert.ok(prefixSame(r.pdf, src), f + ': original bytes first');
      const o = path.join(tmp, 'out-' + f); fs.writeFileSync(o, r.pdf);
      const b = pdfsigValid(F(f)), a = pdfsigValid(o);
      assert.ok(b.sigs > 0 && a.valid === b.valid && a.valid === b.sigs, `${f}: pdfsig before ${b.valid}/${b.sigs} valid, after ${a.valid}/${a.sigs}\n${a.out}`);
      rows.push(`${f} ${b.valid}/${b.sigs} -> ${a.valid}/${a.sigs}`);
      await ctx.close();
    }
    out.push('pdfsig "Signature is Valid" before -> after: ' + rows.join(', ') + '; certified P 2 and 3 saved only after the box was ticked');
  }

  { // refusals: certified with no changes allowed, a password-protected file; the page says so and Save says it again
    for (const [f, re, link] of [['signed-certified-p1.pdf', /^signed-certified-p1\.pdf is certified with a digital signature that allows no changes at all, so this tool does not add to it\.$/, false],
      ['locked.pdf', /^locked\.pdf is protected with a password or locked against changes, so this tool does not add to it\. If you know its password, Unlock PDF on this site can save a copy without the protection first\. Unlock PDF, for a file whose password you know$/, true]]) {
      const [ctx, pg] = await open();
      await choose(pg, f);
      assert.ok(re.test(await info(pg)), f + ': ' + await info(pg));
      assert.equal(await pg.isHidden('.sign'), true, f + ': no pages offered');
      if (link) assert.equal(await pg.$eval('#sg-info a', (a) => a.getAttribute('href')), '/en/unlock-pdf/');
      const r = await save(pg);
      assert.ok(!r.ok && !r.pdf, f + ': nothing saved: ' + r.st);
      // the next file in the same tab opens (a refused file once left the page unable to open another one)
      await choose(pg, 'plain.pdf');
      assert.ok(/^plain\.pdf: 3 pages\./.test(await info(pg)) && await pg.isVisible('.sign'), f + ' then plain.pdf: ' + await info(pg));
      await ctx.close();
    }
    { // nothing placed
      const [ctx, pg] = await open(); await choose(pg, 'plain.pdf');
      const r = await save(pg); assert.ok(!r.ok && r.st.includes('Nothing is on the pages yet.'), r.st); await ctx.close();
    }
    { // a limit met only when saving (the page's resources unpack past the engine's most): said as not saved, with the
      // limit, never as not opened (it once gave the opening sentence, "...so it was not opened", to an opened file)
      const [ctx, pg] = await open(); await choose(pg, 'packed-big.pdf');
      assert.ok(/^packed-big\.pdf: 1 page\./.test(await info(pg)), 'packed-big.pdf opens: ' + await info(pg));
      await pg.click('#sg-add-check');
      const r = await save(pg);
      assert.ok(!r.ok && !r.pdf && r.st.includes('packed-big.pdf holds a packed part that unpacks to more than 128 MiB, more than this tool reads in one go, so nothing was saved.') && !r.st.includes('not opened'), 'packed-big.pdf: ' + r.st);
      await ctx.close();
    }
    out.push('refused with their sentences: certified P 1, password-protected (with the Unlock PDF link), nothing placed, a part over the most read met when saving (not saved, 128 MiB); the next file in the same tab opens');
  }

  { // 360 px phone: no sideways scroll with the maker open and items placed, axe, touch drawing; offline after choosing the file
    const [ctx, pg] = await open({ width: 360, height: 740 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await choose(pg, 'plain.pdf');
    await pg.$eval('.sg-page', (f) => f.scrollIntoView({ block: 'center' }));
    await waitFor(pg, () => pg.$$eval('.sg-sheet.drawn', (l) => l.length >= 1), 'page drawn at 360 px');
    await ctx.setOffline(true);
    await pg.tap('#sg-new-sig');
    // a finger stroke on the pad (touch events through CDP: the pad has touch-action: none)
    const pad = await pg.$eval('#sg-pad', (e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    const cdp = await ctx.newCDPSession(pg);
    const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await tp('touchStart', pad[0] + 20, pad[1] + 80); for (let k = 1; k <= 12; k++) await tp('touchMove', pad[0] + 20 + k * 18, pad[1] + 80 - (k % 4) * 12); await tp('touchEnd');
    await pg.tap('#sg-make');
    await waitItems(pg, 1, 'finger-drawn signature placed');
    await pg.tap('#sg-add-check'); await waitItems(pg, 2, 'check at 360 px');
    const m = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(m, 0, '360 px sideways scroll');
    await pg.tap('#sg-new-sig');
    await pg.evaluate(fs.readFileSync(axeJs, 'utf8'));
    const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((x) => x.violations.map((y) => `${y.id}(${y.nodes.length}): ${y.nodes[0].target}`)));
    assert.deepEqual(v, [], 'axe sign-pdf 360 px: ' + v.join(' | '));
    await pg.tap('#sg-cancel');
    const r = await save(pg);
    assert.ok(r.ok && prefixSame(r.pdf, fs.readFileSync(F('plain.pdf'))), 'saved offline at 360 px: ' + r.st);
    assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, '360 px sideways scroll with the result');
    await pg.screenshot({ path: path.join(tmp, 'shot-360.png') });
    await ctx.close();
    out.push('360 px: finger drawing, no sideways scroll, axe 0 with the maker open, saved offline after the file was chosen online');
  }
  { // offline before a file is chosen: the engines are not there yet, the page says so (nothing to save)
    const [ctx, pg] = await open(undefined, {}, true);
    await ctx.setOffline(true);
    await pg.setInputFiles('#file', F('plain.pdf'));
    await waitFor(pg, () => info(pg).then((t) => t !== '' && !/^Opening/.test(t)), 'offline open');
    const t = await info(pg);
    assert.ok(/could not be loaded\. Check your internet connection, then choose the file again\.$/.test(t) || /could not be loaded, so nothing can be put on them\./.test(t), 'offline before choosing: ' + t);
    await ctx.close();
    out.push('offline before choosing a file: says the engine could not be loaded');
  }
  { // the page text: no claims this tool does not make
    const html = await (await fetch(URL_)).text();
    const text = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const banned = /legally binding|legal effect|\bvalid signature|\bcompliant\b|\bcertified signature|secure signature|eIDAS|ESIGN|only (tool|site) that|we are the only|guarantee/i;
    assert.ok(!banned.test(text), 'sign-pdf page: ' + (text.match(banned) || [])[0]);
    assert.ok(html.includes('<p class="tool-limit">It puts pictures of a signature on the pages; it does not make a certificate-based digital signature.</p>'), 'limit line above the tool');
    for (const must of ['Create signature', 'Add date', 'Add text', 'Add check mark', 'Same place on every page', 'Save signed PDF', 'pdfsig']) assert.ok(text.includes(must), 'page names ' + must);
    out.push('page: limit line, button names, no banned claims');
  }
  for (const s of ['shot-1280.png', 'shot-360.png']) if (process.env.SIGN_SHOTS) fs.copyFileSync(path.join(tmp, s), path.join(process.env.SIGN_SHOTS, s));
  fs.rmSync(tmp, { recursive: true, force: true });
  results.push('sign-pdf: ' + out.join('; '));
}

module.exports = { signChecks, signNodeChecks, samples };
