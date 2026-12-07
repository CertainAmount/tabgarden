// Browser checks for ZPL Viewer, on the made-up ZPL files of research/zpl-viewer/make-samples.mjs (made into a temporary
// folder). The pictures the page saves are read here (PNG chunks, the dots through zlib) and compared with the page's
// engine run in Node on the same file: on labels without text (shapes, pictures) every dot must be the same, so the
// browser draws what the Node tests check. Called from e2e.cjs (sections zpl-viewer and zpl-viewer-node), or alone on
// a built site: node tests/zpl-viewer-e2e.cjs [dist]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), path = require('path'), assert = require('assert'), zlib = require('zlib');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ID = 'zpl-viewer';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./zpl-viewer-samples.cjs');
const SITE = path.join(__dirname, '..');

function zplViewerNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'zpl-viewer.mjs')], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 600000 });
  assert.equal(r.status, 0, 'tests/zpl-viewer.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// a PNG's chunks and its dots (1 = black), read here with zlib
function readPng(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature');
  const chunks = {};
  for (let p = 8; p < buf.length;) { const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8); (chunks[type] ||= []).push(buf.subarray(p + 8, p + 8 + len)); p += 12 + len; }
  const w = chunks.IHDR[0].readUInt32BE(0), h = chunks.IHDR[0].readUInt32BE(4);
  assert.deepEqual([chunks.IHDR[0][8], chunks.IHDR[0][9]], [1, 0], 'PNG: 1 bit grey');
  const raw = zlib.inflateSync(Buffer.concat(chunks.IDAT)), rb = (w + 7) >> 3, bits = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { assert.equal(raw[y * (rb + 1)], 0, 'PNG rows without a filter'); for (let x = 0; x < w; x++) bits[y * w + x] = ((raw[y * (rb + 1) + 1 + (x >> 3)] >> (7 - (x & 7))) & 1) ? 0 : 1; }
  return { w, h, bits, chunks };
}

async function zplViewerChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const E = await import(pathToFileURL(path.join(SITE, 'src/zpl-engine.js')).href);
  const fflate = await import(pathToFileURL(path.join(SITE, 'node_modules/fflate/esm/index.mjs')).href);
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const reqsOf = new WeakMap();
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    const reqs = []; reqsOf.set(pg, reqs);
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { reqs.push(r.url()); const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const drawn = (pg, name) => until(pg, (n) => !!document.querySelector(`#zv-notes[data-name="${n}"]`) && /\bok\b/.test(document.getElementById('status').className), `the labels of ${name} drawn`, 120000, name);
  const choose = async (pg, f) => { await pg.setInputFiles('#file', D(f)); await drawn(pg, f.replace(/\.[^.]+$/, '')); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent).catch(() => '');
  // the engine in Node on the same file (label k), the size the page drew
  const node = (f, k, opts) => { const s = E.session(E.parseZpl(fs.readFileSync(D(f), 'utf8')), { inflate: (b, cap) => E.inflateCapped(fflate, b, cap) }); let l; for (let i = 0; i <= k; i++) l = s.render(i, opts); return l; };
  try {
  { // Load example: one label, its PNG and the PDF, the sentence that it is a drawing, 0 requests after the page loaded
    const [ctx, pg] = await open();
    const n0 = reqsOf.get(pg).length;
    await pg.click('#zv-example');
    await drawn(pg, 'label');
    assert.equal(await text(pg, '#zv-of'), 'Label 1 of 1');
    assert.ok((await text(pg, '#zv-approx')).startsWith('This is a drawing of the code made in your browser, not a print.'), 'the drawing sentence above the picture');
    assert.equal(await text(pg, '#zv-dims'), '812 × 1,218 dots: 4.00 × 6.00 in, 101.5 × 152.3 mm at 8 dots/mm');
    assert.equal(await pg.$eval('#zv-from', (e) => !e.hidden), true, '"Size taken from ^PW and ^LL" shown');
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['label-1.png', 'labels.pdf'], 'the PNG of the label shown and the PDF');
    const png = readPng(await blobOf(pg, l[0][1]));
    assert.deepEqual([png.w, png.h], [812, 1218], 'PNG size');
    assert.equal(png.chunks.pHYs[0].readUInt32BE(0), 8000, 'PNG: 8,000 dots a metre');
    assert.ok(/^Comment\0A drawing of ZPL code made in a web browser\. It is an approximation/.test(png.chunks.tEXt[0].toString('latin1')), 'PNG: the sentence kept in it');
    const pdf = (await blobOf(pg, l[1][1])).toString('latin1');
    assert.ok(/\/MediaBox \[0 0 288 432\]/.test(pdf) && (pdf.match(/\/Type \/Page /g) || []).length === 1, 'PDF: one page of 4 x 6 in');
    assert.ok(/\/Subject \(A drawing of ZPL code/.test(pdf), 'PDF: the sentence as its subject');
    assert.deepEqual(reqsOf.get(pg).slice(n0).filter((u) => !/^blob:/.test(u)), [], 'requests after the page loaded');
    await ctx.close();
    out.push('Load example: 1 label 812 x 1,218, its PNG (8,000 dots a metre, the sentence in tEXt) and a PDF page of 288 x 432 pt, 0 requests');
  }
  { // labels without text: every dot of the browser's PNG as the engine in Node draws it
    const [ctx, pg] = await open();
    let dots = 0;
    for (const f of ['s02-shapes.zpl', 's04-pictures.zpl', 's02b-turned.zpl']) {
      await choose(pg, f);
      const png = readPng(await blobOf(pg, await pg.$eval('#zv-png', (a) => a.href)));
      const want = node(f, 0, { dpmm: 8, width: 812, height: 1218 });
      assert.deepEqual([png.w, png.h], [want.width, want.height], `${f}: size`);
      let differ = 0; for (let i = 0; i < want.bits.length; i++) if (png.bits[i] !== want.bits[i]) differ++;
      assert.equal(differ, 0, `${f}: dots that differ from the engine in Node`);
      dots += want.bits.reduce((a, b) => a + b, 0);
    }
    await ctx.close();
    out.push(`shapes, pictures, ^POI: the browser's PNGs dot for dot as the engine in Node (${dots} dark dots)`);
  }
  { // 51 labels: Previous / Next, a PDF of 51 pages, a ZIP of 51 PNGs (read by Python's zipfile)
    const [ctx, pg] = await open();
    await choose(pg, 'labels-51.zpl');
    assert.equal(await text(pg, '#zv-of'), 'Label 1 of 51');
    assert.equal(await pg.$eval('#zv-prev', (b) => b.disabled), true, 'Previous off on the first label');
    await pg.click('#zv-next'); await pg.click('#zv-next');
    assert.equal(await text(pg, '#zv-of'), 'Label 3 of 51');
    assert.equal(await pg.$eval('#zv-png', (a) => a.getAttribute('download')), 'labels-51-3.png');
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['labels-51-3.png', 'labels.pdf', 'labels-png.zip']);
    const pdf = (await blobOf(pg, l[1][1])).toString('latin1');
    assert.equal((pdf.match(/\/Type \/Page /g) || []).length, 51, 'PDF: 51 pages');
    const zip = await blobOf(pg, l[2][1]);
    const z = JSON.parse(spawnSync('python3', ['-I', '-c', 'import sys,zipfile,io,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"names":z.namelist()}))'], { input: zip, encoding: 'utf8', timeout: 60000 }).stdout);
    assert.deepEqual(z, { bad: null, names: Array.from({ length: 51 }, (_, k) => `labels-51-${k + 1}.png`) }, 'ZIP: 51 PNGs, every CRC right');
    assert.ok((await text(pg, '#status')).includes('Labels drawn: 51.'), 'status: 51 labels');
    await ctx.close();
    out.push('51 labels: Next, a PDF of 51 pages, a ZIP of 51 PNGs (Python zipfile)');
  }
  { // what is not drawn: named with command and line, the same sentence above the picture and after the downloads
    const [ctx, pg] = await open();
    await choose(pg, 's06-not-drawn.zpl');
    const lines = fs.readFileSync(D('s06-not-drawn.zpl'), 'utf8').split('\n'), lineOf = (s) => lines.findIndex((t) => t.includes(s)) + 1;
    const notes = await pg.$$eval('#zv-notes li', (l) => l.map((e) => [e.dataset.code, e.textContent]));
    assert.deepEqual([...new Set(notes.map((x) => x[0]))].sort(), EXP['s06-not-drawn.zpl'].notes, 'a sentence for each note code');
    const has = (code, s) => notes.some((x) => x[0] === code && x[1].includes(s));
    assert.ok(has('unsupported', `^ZZ, a command this page does not read (lines ${lineOf('^ZZ1,2')})`), 'unsupported ^ZZ with its line');
    assert.ok(has('barcode', `PDF417 barcodes (^B7, lines ${lineOf('^B7N')})`) && has('barcode', 'EAN-13'), 'barcodes not drawn by name');
    assert.ok(has('quantity', '^PQ asks for 3 copies'), 'copies');
    const top = await text(pg, '#zv-left-out'), near = await text(pg, '.zv-near-dl');
    assert.ok(top && top === near && /^\d+ of the notes below/.test(top), `the same sentence above and near the downloads: ${top} | ${near}`);
    await ctx.close();
    out.push(`s06: ${notes.length} notes with commands and lines; the left-out sentence above the picture and after the downloads`);
  }
  { // refused files, then the next one; Korean under ^CI28 said
    const [ctx, pg] = await open();
    for (const [f, said] of [['not-zpl.txt', 'not-zpl.txt holds no ZPL label'], ['other-language.txt', 'other-language.txt holds no ZPL label'], ['binary.prn', 'binary.prn looks like a binary file']]) {
      await pg.setInputFiles('#file', D(f));
      await until(pg, () => /\berr\b/.test(document.getElementById('status').className), `${f} refused`);
      assert.ok((await text(pg, '#status')).includes(said), `${f}: ${await text(pg, '#status')}`);
    }
    await choose(pg, 's03-text.zpl');
    const notes = await pg.$$eval('#zv-notes li', (l) => l.map((e) => e.textContent));
    const line = fs.readFileSync(D('s03-text.zpl'), 'utf8').split('\n').findIndex((t) => t.includes('한글')) + 1;
    assert.ok(notes.includes(`Field not drawn (lines ${line}): it holds a character the stand-in typeface has no shape for, so the whole field is left out.`), 'Korean under ^CI28: ' + notes.join(' | '));
    await ctx.close();
    out.push('not ZPL, another printer language, binary: refused with their sentence, the next file drawn; Korean under ^CI28 said by line');
  }
  { // typed code drawn by itself; the size typed (mm), the density and the view turned
    const [ctx, pg] = await open();
    await pg.fill('#zv-text', '^XA^FO10,10^GB100,60,4^FS^XZ');
    await drawn(pg, 'label');
    assert.equal(await text(pg, '#zv-dims'), '812 × 1,218 dots: 4.00 × 6.00 in, 101.5 × 152.3 mm at 8 dots/mm', 'no ^PW / ^LL: 4 x 6 in');
    await pg.selectOption('#zv-unit', 'mm');
    await pg.fill('#zv-w', '100'); await pg.fill('#zv-h', '50');
    await until(pg, () => (document.getElementById('zv-dims') || {}).textContent === '800 × 400 dots: 3.94 × 1.97 in, 100.0 × 50.0 mm at 8 dots/mm', '100 x 50 mm at 8 dots/mm');
    await pg.selectOption('#zv-dpmm', '12');
    await until(pg, () => ((document.getElementById('zv-dims') || {}).textContent || '').startsWith('1,200 × 600 dots'), '100 x 50 mm at 12 dots/mm');
    await pg.selectOption('#zv-turn', '90');
    await until(pg, () => ((document.getElementById('zv-dims') || {}).textContent || '').startsWith('600 × 1,200 dots'), 'turned 90');
    await ctx.close();
    out.push('typed code drawn by itself; 100 x 50 mm: 800 x 400 dots at 8 dots/mm, 1,200 x 600 at 12, 600 x 1,200 turned');
  }
  { // 1280, 360 and 320 px: no sideways page scroll with the results; axe at 360 px
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const [w, h] of [[1280, 800], [360, 740], [320, 640]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, 's06-not-drawn.zpl');
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w} px: sideways scroll`);
      if (w === 360) {
        await pg.evaluate(axeSrc);
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${ID} at 360 px with the results: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    out.push('1280, 360 and 320 px: no sideways scroll with the results; axe 0 at 360 px');
  }
  { // page text: what it does and its limits, the measures as research/zpl-viewer has them; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'a comparison with labels printed on a real printer', 'Load example', 'Print density', 'Turn the view', 'Previous label', 'Next label', 'Stop', 'labels.pdf', 'labels-png.zip', '^CI28', '2,000 labels', '16,000,000 dots', '32 MiB', '1,000,000,000 dots of fields'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const LL = fs.readFileSync(path.join(SITE, 'research/zpl-viewer/limits.csv'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')), head = LL[0].split(',');
    const L = Object.fromEntries(LL.slice(1).map((l) => { const c = Object.fromEntries(l.split(',').map((v, k) => [head[k], v])); return [c.case, { cpu: Number(c.cpu_ms), rss: Number(c.max_rss_mib), dots: Number(c.largest_label_dots) }]; }));
    const sec = (k) => (Math.round(L[k].cpu / 10) / 100).toFixed(2);
    for (const must of [`2,000 small labels took ${sec('labels-2000-small')} seconds of processor time and at most ${L['labels-2000-small'].rss} MiB`, `${sec('labels-300-4x6-8dpmm')} seconds and ${L['labels-300-4x6-8dpmm'].rss} MiB`,
      `${L['label-4x6-24dpmm'].dots.toLocaleString('en-US')} dots and took ${sec('label-4x6-24dpmm')} seconds`, `${sec('label-16000000-dots')} seconds with ${L['label-16000000-dots'].rss} MiB`, `took ${sec('code-32mib')} seconds to read and draw, with ${L['code-32mib'].rss} MiB`,
      `took ${sec('pictures-32x2000000-bytes')} seconds and ${L['pictures-32x2000000-bytes'].rss} MiB`, `holding 99,000 boxes as large as itself took ${sec('fields-99000-boxes-16000000-dots')} seconds and ${L['fields-99000-boxes-16000000-dots'].rss} MiB`])
      assert.ok(own.includes(must), `${ID} page: the measure "${must}" (research/zpl-viewer/limits.csv) is not on the page`);
    const R = fs.readFileSync(path.join(SITE, 'research/zpl-viewer/decode.csv'), 'utf8').trim().split('\n').slice(1).map((r) => r.split(','));
    const per = (k) => { const x = R.filter((r) => r[1] === k); return `${x.filter((r) => r.at(-1) === 'yes').length} of ${x.length}`; };
    for (const must of [`Of ${R.length} made-up barcodes it read ${R.filter((r) => r.at(-1) === 'yes').length}`, `Code 128 ${per('CODE_128')}`, `Code 39 ${per('CODE_39')}`, `QR Code ${per('QR_CODE')}`, `Data Matrix ${per('DATA_MATRIX')}`])
      assert.ok(own.includes(must), `${ID} page: "${must}" (research/zpl-viewer/decode.csv)`);
    const Q = fs.readFileSync(path.join(SITE, 'research/zpl-viewer/qr-compare.csv'), 'utf8').trim().split('\n').slice(1);
    assert.ok(own.includes(`across ${Q.length} QR Codes`), `${ID} page: the QR comparison count (research/zpl-viewer/qr-compare.csv)`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|every|all|best|guarantee[ds]?|safe|safely|perfect|exact|exactly|identical|zero requests?|no requests?|nothing is sent|never leaves?|other tools?|competitors?|official)\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: required facts (Not tested, limits, the decoder and encoder comparisons as their CSV files), no strong or unbacked words');
  }
  } finally { fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { zplViewerChecks, zplViewerNodeChecks, samples };

if (require.main === module) { // alone: node tests/zpl-viewer-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await zplViewerChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('ZPL VIEWER E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('ZPL VIEWER E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
