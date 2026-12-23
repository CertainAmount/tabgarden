// Browser checks for Convert Image, on the made-up pictures of research/convert-image/make_samples.py (made into a
// temporary folder). Every picture the page writes is saved here and judged by research/convert-image/check.py
// (Pillow, ExifTool, djpeg, dwebp, sips: nothing shared with the page) against its original. Called from e2e.cjs
// (sections convert-image and convert-image-node), or alone on a built site: node tests/image-convert-e2e.cjs [dist].
// CI_SHOTS=<folder>: screenshots at 1440, 768 and 360 px (the empty page, the files read, the pictures converted, a
// refusal, many files being read). CI_RESULTS_CSV=<file>: check.py's table of every picture (research/convert-image/results.csv).
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ID = 'convert-image';
const RES = path.join(ROOT, 'research', ID);
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./image-convert-samples.cjs');

function convertImageNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'convert-image.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/convert-image.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

const num = (n) => Number(n).toLocaleString('en-US');
// the sentence each refused sample gets under its name before Convert (the start of it)
const REFUSED = {
  's18-empty.png': 's18-empty.png is empty (0 bytes).', 's19-text.png': 's19-text.png is not a JPG, PNG, WebP, GIF, BMP or AVIF picture',
  's20-fake.heic': 's20-fake.heic is a HEIC or HEIF picture, which this page does not open. HEIC to JPG converts those.',
  's21-small.tif': 's21-small.tif is a TIFF picture, which this page does not open. TIFF to PDF reads those.',
  's22-drawing.svg': 's22-drawing.svg is an SVG drawing, which this page does not convert.',
  's15-240mp.png': 's15-240mp.png is 20,000 × 12,000 px, 240 megapixels; this page draws pictures of up to 100 megapixels. Resize Image can make it smaller first.',
  's29-long.png': 's29-long.png is 40,000 × 100 px; the browser draws at most 32,767 px on a side.',
};
// what the line before Convert says of some pictures (to JPG unless named), each a part of its line
const PLANNED = {
  's01-p3.jpg': [['image/png', 'colour profile “Display P3”: colours converted to sRGB'], ['image/png', 'a PNG made from a JPG is larger and no sharper']],
  's03-alpha.png': [['image/jpeg', 'any transparent areas filled with #FFFFFF'], ['image/webp', 'transparent areas kept']],
  's04-orient6.jpg': [['image/png', 'Exif orientation 6: turned upright, written with orientation 1'], ['image/png', 'Exif kept without the GPS location'], ['image/webp', 'Exif not written']],
  's05-cmyk.jpg': [['image/png', 'a CMYK JPG']], 's06-gray16.png': [['image/jpeg', '16 bits per channel: written with 8']],
  's08-anim.gif': [['image/jpeg', 'animated, 3 frames: the first frame is converted']], 's09-anim.webp': [['image/jpeg', 'animated, 3 frames']], 's17-apng.png': [['image/jpeg', 'animated, 2 frames']],
  's13-cut.jpg': [['image/png', 'the file ends early']], 's14-png-named.jpg': [['image/jpeg', 'named .jpg, but a PNG inside']],
  's16-adobergb.jpg': [['image/png', 'colour profile “Adobe RGB (1998)”']], 's25-png-exif.png': [['image/jpeg', 'Exif orientation 8: turned upright']],
  's28-wide.png': [['image/webp', 's28-wide.png is 17,000 × 600 px; a WebP holds at most 16,383 px on a side.']],
};

async function convertImageChecks({ browser, base, results, external, errors }) {
  const DEV = samples(!!process.env.CI_SHOTS), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ci-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the files read'); };
  const format = (pg, t) => pg.check(`#ci-format-${t.replace(/[^\w-]/g, '')}`);
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const planText = async (pg) => { await pg.$$eval('#ci-view details.ci-more', (l) => l.forEach((d) => { d.open = true; })); await pg.waitForTimeout(50); return pg.$$eval('#ci-view li', (l) => l.map((x) => x.textContent)); };
  const lineOf = (lines, f) => lines.find((l) => l.startsWith(f + ' ') || l.startsWith(f + ' (')) || '';
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|null|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const shots = process.env.CI_SHOTS || null;
  const manifest = [];
  const keepResults = async (pg, list, out, bg = 'ffffff', keep = 'noloc') => {
    for (const [name, href] of await links(pg)) {
      if (name.endsWith('.zip')) continue;
      const src = list.get(name); assert.ok(src, `a result not from a chosen picture: ${name}`);
      const dst = path.join(tmp, `${manifest.length}-${name}`);
      fs.writeFileSync(dst, await blobOf(pg, href));
      const e = EXP[src];
      manifest.push({ src: D(src), dst, bg, keep, out, w: e.outW || e.w, h: e.outH || e.h });
    }
  };

  try {
    const convertible = (t) => Object.keys(EXP).filter((f) => !EXP[f].refuse && Array.isArray(EXP[f][t]));
    { // 1. every picture at once, to JPG (the default): the plan, the refusals with their links, the results and the ZIP
      const [ctx, pg] = await open();
      const all = Object.keys(EXP).sort();
      await choose(pg, all.map(D));
      // the first 8 lines open (limits.csv: PLAN_SHOWN), the rest behind a fold that counts them
      const open8 = await pg.$$eval('#ci-plan > li', (l) => l.length), fold = await text(pg, '#ci-view details.ci-more > summary');
      assert.ok(open8 === 8 && fold === `${all.length - 8} more pictures`, `8 lines open and a fold of the rest: ${open8}, "${fold}"`);
      const lines = await planText(pg);
      assert.equal(lines.length, all.length, `one line per picture before Convert: ${lines.length} of ${all.length}; page errors: ${errors.join(' | ').slice(0, 600)}`);
      for (const l of lines) filled(l, 'a line before Convert');
      for (const [f, must] of Object.entries(REFUSED)) assert.ok(lineOf(lines, f).startsWith(must), `${f} before Convert: ${lineOf(lines, f)}`);
      for (const [f, says] of Object.entries(PLANNED)) for (const [t, s] of says) if (t === 'image/jpeg' && !/is \d/.test(s)) assert.ok(lineOf(lines, f).includes(s), `${f} to JPG: "${s}" not in: ${lineOf(lines, f)}`);
      const sameJpg = all.filter((f) => EXP[f].jpg && EXP[f].jpg.refuse === 'same');
      for (const f of sameJpg) assert.ok(lineOf(lines, f).includes('is already a JPG, so it is not converted again. Compress Image makes such a file smaller.'), `${f}: same format said: ${lineOf(lines, f)}`);
      const links_ = await pg.$$eval('#ci-view li a', (l) => [...new Set(l.map((a) => a.getAttribute('href')))].sort());
      assert.deepEqual(links_, ['/en/compress-image/', '/en/heic-to-jpg/', '/en/resize-image/', '/en/tiff-to-pdf/'], 'the links of the refusals');
      const ok = convertible('jpg');
      assert.ok((await text(pg, '#ci-ready')).includes(`Pictures chosen: ${all.length}. To JPG: ${ok.length} can be converted, ${all.length - ok.length} will not`), 'the summary: ' + (await text(pg, '#ci-ready')));
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), 'to JPG: ' + st);
      const l = await links(pg);
      const names = l.map((x) => x[0]);
      assert.equal(names[0], 'converted-images.zip', 'the ZIP first: ' + names.join(', '));
      assert.ok(names.includes('pair.jpg') && names.includes('pair (2).jpg'), 'two pictures of the same name before the extension: ' + names.join(', '));
      assert.equal(names.length, ok.length + 1, `a link per converted picture and the ZIP: ${names.length}`);
      const map = new Map(); { const want = ok.map((f) => f.replace(/\.[^.]+$/, '.jpg')); const seen = {}; ok.forEach((f, k) => { let n = want[k]; if (seen[n]) n = n.replace(/\.jpg$/, ` (${++seen[n]}).jpg`); else seen[n] = 1; map.set(n, f); }); }
      await keepResults(pg, map, 'jpg');
      { // the ZIP read back by Python's zipfile: the same names and bytes as the links
        const z = await blobOf(pg, l[0][1]);
        const r = spawnSync('python3', ['-I', '-c', 'import sys,zipfile,io,json,hashlib\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"names":sorted(z.namelist())}))'], { input: z, encoding: 'utf8' });
        const zz = JSON.parse(r.stdout);
        assert.equal(zz.bad, null, 'ZIP CRC');
        assert.deepEqual(zz.names, names.slice(1).sort(), 'the ZIP holds the converted pictures');
      }
      const done = (await text(pg, '#status')) + ' ' + (await text(pg, '#output'));
      filled(done, 'after Convert to JPG');
      assert.ok(/s03-alpha\.png → s03-alpha\.jpg, 400 × 300 px: [\d.]+ KB → [\d.]+ KB \(\d+% of the original\)\. Any transparent areas filled with #FFFFFF\./.test(done), 's03 result line: ' + done.slice(0, 3000));
      assert.ok(done.includes('s25-png-exif.png → s25-png-exif.jpg, 200 × 300 px') && /GPS fields taken out: \d+\./.test(done), 's25 result line and the GPS taken out');
      { // each result line's sizes: the chosen file's and the saved file's, as src/common.js humanSize writes them
        const hs = /export function humanSize\(n\) \{[\s\S]*?\n\}/.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'common.js'), 'utf8'))[0].replace('export ', '');
        const humanSize = new Function(`${hs}; return humanSize;`)();
        const saved = manifest.filter((m) => m.out === 'jpg');
        for (const m of saved) {
          const name = m.dst.slice(m.dst.indexOf('-', m.dst.lastIndexOf(path.sep)) + 1), src = path.basename(m.src);
          const want = `${src} → ${name}, `, at = done.indexOf(want);
          assert.ok(at >= 0, `a result line for ${src} → ${name}`);
          const sz = /px: ([\d.]+ K?B) → ([\d.]+ K?B) \(([\d,]+)% of the original\)/.exec(done.slice(at, at + 200));
          const a1 = fs.statSync(m.src).size, b1 = fs.statSync(m.dst).size;
          assert.deepEqual(sz && sz.slice(1), [humanSize(a1), humanSize(b1), Math.round((b1 / a1) * 100).toLocaleString('en-US')], `the sizes on ${src}'s line: ${sz && sz[0]}`);
        }
      }
      assert.ok(done.includes('Your original files are not changed.'), 'the originals said unchanged');
      await ctx.close();
      out.push(`${all.length} pictures chosen at once: a line each before Convert, ${Object.keys(REFUSED).length + sameJpg.length} refused with their reasons and links, ${ok.length} converted to JPG, names kept apart, the ZIP read back by zipfile`);
    }
    { // 1d. with the browser's data saver on, the converter is not fetched when the page opens, only when pictures are chosen
      // (the page's sentence on working offline says so; navigator.connection.saveData set before the page's script runs)
      const ctx = await browser.newContext(); await AB.blockAds(ctx);
      await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'connection', { get: () => ({ saveData: true }) }));
      const pg = await ctx.newPage(), got = [];
      pg.on('request', (r) => { if (/image-convert-worker/.test(r.url())) got.push(r.url()); });
      await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.waitForTimeout(1500);
      const before = got.length;
      await pg.setInputFiles('#file', [D('s03-alpha.png')]);
      await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the file read with data saver on');
      assert.ok(before === 0 && got.length > 0, `data saver: converter fetched ${before} times on opening, ${got.length} after choosing`);
      await ctx.close();
      out.push('data saver on: the converter fetched only once pictures are chosen');
    }
    { // 1e. a long list does not hold the page while it is read (2026-12-23: with 1,500 pictures two single tasks of 0.5 s
      // each on a tab slowed 4 times: every File handed to the worker in one message, and the choices looked up in the
      // whole page again for each picture). Counted, not timed: the files in one message to the worker, and the page's
      // own document.querySelector calls while a list is read and its plan drawn, the same for 260 pictures as for 20;
      // every picture still has its line, in its order over the batches
      const png = fs.readFileSync(D('s03-alpha.png')), jpg = fs.readFileSync(D('s01-p3.jpg'));
      const list = (n) => Array.from({ length: n }, (_, k) => (k % 2 ? { name: `n${String(k).padStart(3, '0')}.jpg`, mimeType: 'image/jpeg', buffer: jpg } : { name: `n${String(k).padStart(3, '0')}.png`, mimeType: 'image/png', buffer: png }));
      const ctx = await browser.newContext(); await AB.blockAds(ctx);
      await ctx.addInitScript(() => {
        window.__sent = []; window.__asked = 0;
        const post = Worker.prototype.postMessage, ask = Document.prototype.querySelector;
        Worker.prototype.postMessage = function (m, ...a) { if (m && m.job && m.job.files) window.__sent.push(m.job.files.length); return post.call(this, m, ...a); };
        Document.prototype.querySelector = function (s) { window.__asked++; return ask.call(this, s); };
      });
      const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      const got = {};
      for (const n of [20, 260]) {
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        await pg.evaluate(() => { window.__asked = 0; });
        await pg.setInputFiles('#file', list(n));
        await pg.waitForSelector('#ci-ready, #ci-error', { timeout: 120000 }); // (asks in a world of its own: not counted)
        got[n] = await pg.evaluate(() => ({ asked: window.__asked, sent: window.__sent }));
      }
      assert.equal(got[260].sent.reduce((a, b) => a + b, 0), 260, `every file handed to the worker once: ${got[260].sent}`);
      assert.ok(Math.max(...got[260].sent) <= 100, `1e: at most 100 files in one message to the worker: ${got[260].sent}`);
      assert.ok(got[260].asked <= got[20].asked + 20, `1e: the page looked up ${got[260].asked} times for 260 pictures, ${got[20].asked} for 20: the choices are read once, not for each picture`);
      const lines = await planText(pg);
      assert.deepEqual(lines.map((l) => l.slice(0, 8)), list(260).map((f) => f.name), '1e: a line for each of 260 pictures, in their order');
      assert.ok(lines.every((l, k) => (k % 2 ? /is already a JPG/ : /filled with #FFFFFF/).test(l)), '1e: each line says its own picture');
      await ctx.close();
      out.push(`260 pictures read: ${got[260].sent.join(' + ')} files a message, ${got[260].asked} look-ups in the page (${got[20].asked} for 20), a line each in order`);
    }
    { // 1c. Quality is used: the same picture to JPG at 50 makes a smaller file than at 90
      const sizes = {};
      for (const qv of [50, 90]) {
        const [ctx, pg] = await open();
        await choose(pg, [D('s11-photo.webp')]);
        await pg.$eval('#ci-quality', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, qv);
        await start(pg);
        const l = await links(pg);
        sizes[qv] = (await blobOf(pg, l[0][1])).length;
        await ctx.close();
      }
      assert.ok(sizes[50] < sizes[90], `Quality 50 makes a smaller JPG than 90: ${sizes[50]} and ${sizes[90]} bytes`);
      out.push(`Quality used: s11 to JPG ${sizes[50]} bytes at 50, ${sizes[90]} at 90`);
    }
    { // 1b. JPGs alone: PNG is chosen for them and the page says so; a format picked by hand is kept for the next files
      const [ctx, pg] = await open();
      await choose(pg, ['s01-p3.jpg', 's04-orient6.jpg'].map(D));
      assert.ok((await text(pg, '#ci-switched')).startsWith('The pictures chosen are JPGs, so the format is set to PNG'), 'the switch to PNG said');
      assert.equal(await pg.$eval('input[name="ci-format"]:checked', (e) => e.value), 'image/png', 'PNG chosen for JPGs alone');
      await pg.check('#ci-format-imagewebp');
      await pg.setInputFiles('#file', [D('s12-photo.avif')]);
      await until(pg, () => (document.querySelector('#ci-ready') || {}).textContent?.includes('Pictures chosen: 3'), 'a third file read');
      assert.equal(await pg.$eval('input[name="ci-format"]:checked', (e) => e.value), 'image/webp', 'a format picked by hand kept when more files come');
      await ctx.close();
      out.push('JPGs alone: PNG chosen and said; a format picked by hand kept');
    }
    for (const [t, ext, extra] of [['image/png', 'png', null], ['image/webp', 'webp', null], ['image/png', 'png', 'all'], ['image/jpeg', 'jpg', 'none'], ['image/jpeg', 'jpg', 'bg']]) { // 2. to PNG and WebP; Keep all, Leave out, another colour
      const [ctx, pg] = await open();
      // (to WebP: a picture of every kind but WebP, and one too wide for a WebP)
      const WEBP = ['s01-p3.jpg', 's03-alpha.png', 's04-orient6.jpg', 's05-cmyk.jpg', 's06-gray16.png', 's08-anim.gif', 's10.bmp', 's12-photo.avif', 's17-apng.png', 's25-png-exif.png', 's28-wide.png', 's26-alpha.webp'];
      const pick = extra === 'all' || extra === 'none' ? ['s04-orient6.jpg', 's25-png-exif.png'] : extra === 'bg' ? ['s03-alpha.png', 's26-alpha.webp', 's08-anim.gif'] : ext === 'webp' ? WEBP : convertible(ext);
      const list = ext === 'webp' && !extra ? WEBP.filter((f) => !['s28-wide.png', 's26-alpha.webp'].includes(f)) : pick.filter((f) => Array.isArray(EXP[f][ext]));
      await choose(pg, pick.map(D));
      await format(pg, t);
      if (extra === 'all' || extra === 'none') await pg.check(`#ci-meta-${extra}`);
      if (extra === 'bg') await pg.$eval('#ci-bg', (e) => { e.value = '#ff8800'; e.dispatchEvent(new Event('change', { bubbles: true })); });
      const lines = await planText(pg);
      for (const [f, says] of Object.entries(PLANNED)) if (pick.includes(f)) for (const [tt, s] of says) if (tt === t && !extra) assert.ok(lineOf(lines, f).includes(s), `${f} to ${ext}: "${s}" not in: ${lineOf(lines, f)}`);
      if (extra === 'bg') assert.ok(lineOf(lines, 's03-alpha.png').includes('filled with #FF8800'), 'the chosen colour said: ' + lineOf(lines, 's03-alpha.png'));
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `to ${ext} ${extra || ''}: ` + st);
      const okList = extra === 'all' || extra === 'none' ? pick.filter((f) => !(EXP[f][ext] && EXP[f][ext].refuse)) : list;
      assert.equal((await links(pg)).filter((x) => !x[0].endsWith('.zip')).length, okList.length, `to ${ext} ${extra || ''}: a link per picture converted: ${(await links(pg)).map((x) => x[0]).join(', ')} | ${st}`);
      const map = new Map(okList.map((f) => [f.replace(/\.[^.]+$/, '.' + ext), f]));
      await keepResults(pg, map, ext, extra === 'bg' ? 'ff8800' : 'ffffff', extra === 'all' ? 'all' : extra === 'none' ? 'none' : 'noloc');
      const done = (await text(pg, '#status')) + ' ' + (await text(pg, '#output'));
      filled(done, `after Convert to ${ext}`);
      if (t === 'image/png' && !extra) assert.ok(/s27-flat-q60\.jpg → s27-flat-q60\.png[^.]*\.[^]*Larger than the original: PNG stores each pixel without loss\./.test(done), 's27 larger said: ' + done.slice(0, 3000));
      if (t === 'image/webp') assert.ok(done.includes('s28-wide.png is 17,000 × 600 px; a WebP holds at most 16,383 px on a side.'), 'the WebP side limit in the notes: ' + st);
      await ctx.close();
    }
    out.push('to PNG, to WebP, Keep all, Leave out and an orange background: each line before Convert and after it');

    if (process.env.CI_EXTRA) { // 2b. (only when asked) other pictures, e.g. a review's: CI_EXTRA = a JSON file { "pictures": [[path, w, h], ...] }
      // with the size each must have as Pillow shows it; each is converted to PNG and to JPG and judged by check.py with the rest
      const extra = JSON.parse(fs.readFileSync(process.env.CI_EXTRA, 'utf8')).pictures;
      for (const [t, ext] of [['image/png', 'png'], ['image/jpeg', 'jpg']]) {
        const [ctx, pg] = await open();
        await choose(pg, extra.map((x) => x[0]));
        await format(pg, t); await start(pg);
        const by = new Map(extra.map((x) => [path.basename(x[0]).replace(/\.[^.]+$/, '.' + ext), x]));
        for (const [name, href] of await links(pg)) {
          const x = by.get(name); if (!x) continue;
          const dst = path.join(tmp, `${manifest.length}-${name}`); fs.writeFileSync(dst, await blobOf(pg, href));
          manifest.push({ src: x[0], dst, bg: 'ffffff', keep: 'noloc', out: ext, w: x[1], h: x[2] });
        }
        await ctx.close();
      }
      out.push(`CI_EXTRA: ${extra.length} more pictures converted to PNG and JPG`);
    }
    { // 3. the made pictures judged by check.py
      const mf = path.join(tmp, 'manifest.json'); fs.writeFileSync(mf, JSON.stringify(manifest));
      const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), mf, ...(process.env.CI_RESULTS_CSV ? ['--csv', process.env.CI_RESULTS_CSV] : [])], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 24 });
      assert.equal(j.status, 0, 'check.py on the page\'s pictures:\n' + j.stdout + j.stderr);
      const last = JSON.parse(j.stdout.trim().split('\n').pop());
      assert.deepEqual(last, { results: manifest.length, problems: 0 }, 'check.py judged every picture: ' + j.stdout.slice(-400));
      if (process.env.CI_CHECK_OUT) fs.writeFileSync(process.env.CI_CHECK_OUT, j.stdout);
      out.push(`${manifest.length} pictures written by the page, judged by check.py: 0 problems`);
    }

    { // 4. Stop while converting: the pictures done are kept, the rest not made, no ZIP; then a refused file after it
      const many = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ci-many-'));
      const files = []; for (let k = 0; k < 40; k++) { const f = path.join(many, `copy-${String(k).padStart(2, '0')}.webp`); fs.copyFileSync(D('s11-photo.webp'), f); files.push(f); }
      const [ctx, pg] = await open();
      await choose(pg, files);
      const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const stop = await WAIT.pressWhen(pg, '#ci-stop', () => /file (3|4|5|6|7|8) of 40/.test((document.querySelector('#ci-progress') || {}).textContent || ''), null, { what: 'Stop while the third picture is converted' });
      await pg.click('#run');
      await stop.done();
      await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
      await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const st = await text(pg, '#status'), l = await links(pg);
      const m = /Stopped after (\d+) of 40 pictures; those converted are above\./.exec(st);
      assert.ok(m && Number(m[1]) === l.length && l.length >= 1 && l.length < 40, `Stop while converting: ${st} (${l.length} links)`);
      assert.ok(!l.some((x) => x[0].endsWith('.zip')), 'no ZIP after Stop');
      await pg.setInputFiles('#file', [D('s18-empty.png')]);
      await until(pg, () => !!document.querySelector('#ci-ready'), 'a file after Stop');
      await ctx.close(); fs.rmSync(many, { recursive: true, force: true });
      out.push(`Stop while converting 40 pictures: ${l.length} kept with their links, no ZIP, the next file read`);
    }

    { // 4b. the converted pictures together past the limit of one Convert (src/image-plan.js OUT_LIMIT, 4 GiB with the ZIP's names; given
      // here a small value through the page's own module): the run stops before the picture that would pass it, keeps the
      // ones before with their ZIP, names the limit and that picture, and the next files are read; with the first picture
      // already past it, nothing is converted and the sentence says so
      const many = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ci-out-'));
      const files = []; for (let k = 0; k < 4; k++) { const f = path.join(many, `copy-${k}.webp`); fs.copyFileSync(D('s11-photo.webp'), f); files.push(f); }
      const real = /export const OUT_LIMIT = 0xffffffff - 1;/;
      const withLimit = async (limit) => {
        const [ctx, pg] = await open();
        let swapped = 0;
        await ctx.route(/\/assets\/image-plan(\.[0-9a-f]{10}\.h)?\.js(\?|$)/, async (r) => { const res = await r.fetch(); const body = await res.text(); if (real.test(body)) swapped++; await r.fulfill({ response: res, body: body.replace(real, `export const OUT_LIMIT = ${limit};`), headers: { ...res.headers(), 'cache-control': 'no-store' } }); });
        await pg.goto(URL_ + '?limit', { waitUntil: 'networkidle' });
        assert.ok(swapped >= 1, 'the limit given to the page module');
        return [ctx, pg];
      };
      // one picture's size as JPG (the four are the same file)
      const [c0, p0] = await open(); await choose(p0, [files[0]]); await format(p0, 'image/jpeg'); await start(p0);
      const one = (await blobOf(p0, (await links(p0))[0][1])).length; await c0.close();
      { const [ctx, pg] = await withLimit(Math.floor(2.5 * one)); // two fit, the third would pass it
        await pg.setInputFiles('#file', files); await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the files read');
        await format(pg, 'image/jpeg');
        const [cls, st] = await start(pg), l = await links(pg), mib = (Math.floor(2.5 * one) / 1048576).toLocaleString('en-US');
        assert.ok(/\bok\b/.test(cls) && st.includes(`Stopped after 2 of 4 pictures: with copy-2.webp, the converted pictures together would pass ${mib} MiB, the most this page keeps from one Convert.`), 'past the limit of one Convert: ' + st);
        assert.deepEqual(l.map((x) => x[0]), ['converted-images.zip', 'copy-0.jpg', 'copy-1.jpg'], 'the two kept, with their ZIP');
        await pg.setInputFiles('#file', [D('s03-alpha.png')]); await until(pg, () => !!document.querySelector('#ci-ready'), 'a file after the limit');
        await ctx.close(); }
      { // counted as the ZIP writer counts them (src/image-plan.js zipShare: 100 and two per letter of the name besides the
        // bytes): a limit one under two pictures with their names keeps one, though their bytes alone would fit
        const share = (name) => 100 + 2 * name.length, lim = 2 * one + share('copy-0.jpg') + share('copy-1.jpg') - 1;
        const [ctx, pg] = await withLimit(lim);
        await pg.setInputFiles('#file', files.slice(0, 2)); await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the files read');
        await format(pg, 'image/jpeg');
        const [cls, st] = await start(pg), l = await links(pg);
        assert.ok(/\bok\b/.test(cls) && st.includes(`Stopped after 1 of 2 pictures: with copy-1.webp, the converted pictures together would pass ${(lim / 1048576).toLocaleString('en-US')} MiB`), 'two pictures one byte past the limit with their names: ' + st);
        assert.deepEqual(l.map((x) => x[0]), ['copy-0.jpg'], 'one kept');
        await ctx.close(); }
      { const [ctx, pg] = await withLimit(Math.floor(one / 2)); // the first is past it already
        await pg.setInputFiles('#file', files.slice(0, 2)); await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the files read');
        await format(pg, 'image/jpeg');
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && st.includes(`copy-0.webp converted would be larger than ${(Math.floor(one / 2) / 1048576).toLocaleString('en-US')} MiB, the most this page keeps from one Convert, so it was let go and no picture was converted.`), 'the first past the limit: ' + st);
        assert.equal((await links(pg)).length, 0, 'nothing kept when the first is past the limit');
        await ctx.close(); }
      fs.rmSync(many, { recursive: true, force: true });
      out.push(`the converted pictures past the limit of one Convert (given ${Math.floor(2.5 * one)} bytes): stopped before the third of 4 with the limit and its name, two kept with their ZIP, the next file read; the first past it: nothing converted, said`);
    }

    // 4c. "Keep, without location" says what it does not reach (a camera maker note), shown while that choice is on and
    // the Exif is written (JPG, PNG; not WebP, which gets none). What it says is checked on a JPG made here: GPS in its own
    // IFD and a maker note in the Exif IFD that holds a marker; converted to PNG, the GPS IFD is gone and the maker note's
    // bytes are still there
    {
      const [ctx, pg] = await open({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
      const jpg = Buffer.from(await pg.evaluate(async () => { const c = new OffscreenCanvas(64, 48), g = c.getContext('2d'); g.fillStyle = '#c03030'; g.fillRect(0, 0, 64, 48);
        const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); }), 'base64');
      // big-endian TIFF: IFD0 at 8 {0x8769 Exif IFD -> 38, 0x8825 GPS IFD -> 56}; Exif IFD {0x927C UNDEFINED 24 -> 74};
      // GPS IFD {0x0001 GPSLatitudeRef ASCII 2 "N"}; the maker note's 24 bytes at 74
      const MARK = 'MAKERNOTE-MARK-0123456\x00\x00';
      const t = Buffer.alloc(74 + MARK.length); t.write('MM\x00\x2a', 0, 'latin1'); t.writeUInt32BE(8, 4);
      const entry = (at, tag, type, count, value) => { t.writeUInt16BE(tag, at); t.writeUInt16BE(type, at + 2); t.writeUInt32BE(count, at + 4); if (Buffer.isBuffer(value)) value.copy(t, at + 8); else t.writeUInt32BE(value, at + 8); };
      t.writeUInt16BE(2, 8); entry(10, 0x8769, 4, 1, 38); entry(22, 0x8825, 4, 1, 56); t.writeUInt32BE(0, 34);
      t.writeUInt16BE(1, 38); entry(40, 0x927c, 7, MARK.length, 74); t.writeUInt32BE(0, 52);
      t.writeUInt16BE(1, 56); entry(58, 0x0001, 2, 2, Buffer.from('N\x00\x00\x00', 'latin1')); t.writeUInt32BE(0, 70);
      t.write(MARK, 74, 'latin1');
      const app1 = Buffer.concat([Buffer.from('Exif\x00\x00', 'latin1'), t]), len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2);
      const sample = Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, app1, jpg.subarray(2)]);
      await pg.setInputFiles('#file', [{ name: 'maker-note.jpg', mimeType: 'image/jpeg', buffer: sample }]);
      await until(pg, () => !!document.querySelector('#ci-ready, #ci-error'), 'the files read');
      const hint = () => pg.$eval('#ci-meta-hint', (e) => (e.hidden || !e.offsetHeight ? '' : e.textContent));
      // shown and the Exif choice described by it, or hidden and the choice described by nothing (a hidden element named
      // in aria-describedby is still read out), always as a pair (strict: the loose deepEqual takes 'ci-meta-hint' for null)
      const pair = async (shown, what) => {
        const [h, d] = [await hint(), await pg.$eval('#ci-meta-box', (e) => e.getAttribute('aria-describedby'))];
        assert.deepStrictEqual([h, d], shown ? [SAYS, 'ci-meta-hint'] : ['', null], `4c: ${what}: the sentence and aria-describedby`);
      };
      const SAYS = '“Keep, without location” takes out the GPS fields. A camera maker note is copied as it is: this page does not read it, and a location could be stored there.';
      await format(pg, 'image/png');
      await pair(true, '"Keep, without location" and PNG');
      const b = await pg.$eval('#ci-meta-hint', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.height]; });
      assert.ok(b[0] >= 0 && b[1] <= 360 && b[2] >= 10, `4c: the sentence inside a 360 px screen: ${b}`);
      await format(pg, 'image/webp'); await pair(false, 'WebP (no Exif written)');
      await format(pg, 'image/jpeg'); await pair(true, 'JPG');
      for (const k of ['all', 'none']) { await pg.check(`#ci-meta-${k}`); await pair(false, k); }
      await pg.check('#ci-meta-noloc'); await format(pg, 'image/png'); await pair(true, 'back with "Keep, without location"');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), '4c: converted: ' + st);
      const [[name, href]] = (await links(pg)).filter(([n]) => !n.endsWith('.zip'));
      const png = await blobOf(pg, href);
      assert.equal(name, 'maker-note.png', '4c: the PNG');
      assert.ok(sample.includes(Buffer.from([0x88, 0x25])) && !png.includes(Buffer.from([0x88, 0x25, 0x00, 0x04])), '4c: the GPS IFD pointer is in the sample and gone from the PNG');
      assert.ok(png.includes(Buffer.from(MARK.slice(0, 20), 'latin1')), '4c: the maker note is copied as it is (its marker found in the PNG)');
      // a picture without Exif: no sentence, whatever the choices
      await choose(pg, [{ name: 'no-exif.jpg', mimeType: 'image/jpeg', buffer: jpg }]);
      assert.ok(!jpg.includes(Buffer.from('Exif\x00\x00', 'latin1')), '4c: the plain sample has no Exif');
      await format(pg, 'image/png'); await pair(false, 'a picture without Exif');
      await ctx.close();
      out.push('"Keep, without location" says a maker note is copied unread (shown, and named by aria-describedby, for JPG and PNG with that choice and a picture with Exif; neither for WebP, Keep all, Leave out or a picture without Exif); on a JPG made with GPS and a maker note, the PNG has no GPS IFD and the maker note\'s bytes');
    }

    // 5. 1440, 768 and 360 px: inside the screen, choices 48 px on touch and 40 px with a mouse, things in view and 10 px
    // high or more; screenshots
    // (CI_NO_LAYOUT=1: left out, for research/convert-image/mutate.mjs, whose broken copies change no layout)
    if (!process.env.CI_NO_LAYOUT) for (const [w, h] of [[1440, 900], [768, 1024], [360, 740]]) {
      const touch = w < 500;
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: touch, hasTouch: touch } : { viewport: { width: w, height: h } });
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-1-empty.png`) }); }
      await choose(pg, ['s03-alpha.png', 's04-orient6.jpg', 's01-p3.jpg', 's08-anim.gif', 's02-p3.png', 's05-cmyk.jpg', 's06-gray16.png', 's07-palette.png', 's10.bmp', 's11-photo.webp', 's20-fake.heic'].map(D));
      const wide = () => pg.evaluate(() => [...document.querySelectorAll('#options *, #output *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 5));
      const scroll = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after reading`);
      const least = touch ? 48 : 40;
      const small = await pg.$$eval('#options label:has(input[type=radio]), #options summary, #run, #ci-bg, #ci-quality', (l, m) => l.map((x) => [x.id || x.textContent.trim().slice(0, 30), Math.round(x.getBoundingClientRect().height), Math.round(x.getBoundingClientRect().width)]).filter((x) => x[1] < m || (x[0] === 'ci-bg' && x[2] < m)), least);
      assert.deepEqual(small, [], `${w} px: choices, the fold and Convert under ${least} px high: ${JSON.stringify(small)}`);
      // each line of the plan and the summary: inside the screen's width and 10 px high or more
      const boxes = await pg.$$eval('#ci-ready, #ci-plan li, #ci-view summary, #ci-format-hint', (l, W) => l.map((e) => { const b = e.getBoundingClientRect(); return [e.id || e.tagName, Math.round(b.left), Math.round(b.right), Math.round(b.height)]; }).filter(([, a, b, hh]) => a < 0 || b > W + 1 || hh < 10), w);
      assert.deepEqual(boxes, [], `${w} px: lines of the plan outside the screen or under 10 px high: ${JSON.stringify(boxes)}`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-2-read.png`) });
      await start(pg);
      assert.deepEqual(await wide(), [], `${w} px: wider than the screen after Convert`);
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll`);
      const res = await pg.$$eval('#output a.dl, #output .ci-did', (l, W) => l.map((e) => { const b = e.getBoundingClientRect(); return [e.textContent.slice(0, 30), Math.round(b.left), Math.round(b.right), Math.round(b.height)]; }).filter(([, a, b, hh]) => a < 0 || b > W + 1 || hh < 10), w);
      assert.deepEqual(res, [], `${w} px: result links and lines outside the screen or under 10 px high: ${JSON.stringify(res)}`);
      // the head of the results (the status line with its notes) and the first result row in view after the run, when the two
      // fit in the screen together; otherwise the first result row at least
      const where = () => { const s = document.getElementById('status').getBoundingClientRect(), b = document.getElementById('output').firstElementChild.getBoundingClientRect(); return [Math.round(s.top), Math.round(b.top), Math.round(b.bottom), innerHeight, b.bottom - s.top + 8 <= innerHeight]; };
      const head = await WAIT.poll(pg, () => { const s = document.getElementById('status').getBoundingClientRect(), b = document.getElementById('output').firstElementChild.getBoundingClientRect(); return (b.bottom - s.top + 8 > innerHeight || s.top >= 0) && b.top >= 0 && b.bottom <= innerHeight ? 'in view' : null; }, null, 5000);
      assert.ok(head, `${w} px: the status line (when it fits with it) and the first result row in view after Convert (status top, row top, row bottom, screen, fits): ${await pg.evaluate(where)}`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-3-done.png`) });
      await choose(pg, [D('s15-240mp.png')]);
      assert.equal(await scroll(), 0, `${w} px: sideways page scroll with a refusal`);
      if (shots) await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-4-error.png`) });
      if (shots) { // many pictures being read: the counted line and Stop
        const heavy = fs.readdirSync(D('heavy')).filter((f) => /^h\d{4}\.png$/.test(f)).map((f) => D('heavy/' + f));
        await pg.goto(URL_, { waitUntil: 'networkidle' });
        const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 6 });
        await pg.setInputFiles('#file', heavy);
        await until(pg, () => /file [\d,]+ of 1,500$/.test((document.querySelector('#ci-progress') || {}).textContent || '') && !/file 0 of/.test(document.querySelector('#ci-progress').textContent), 'the counted line');
        await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${w}-5-progress.png`) });
        await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      }
      await ctx.close();
    }
    out.push(`1440, 768 and 360 px: nothing wider than the screen, choices, the colour, Quality and Convert 48 px high on touch and 40 px with a mouse, the plan's lines and the result lines inside the screen and 10 px high or more`);
    results.push(`${ID}: ` + out.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { convertImageChecks, convertImageNodeChecks };

if (require.main === module) { // alone: node tests/image-convert-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await convertImageChecks({ browser, base, results, external, errors });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
    } finally { await browser.close(); server.close(); }
  })().catch((e) => { console.error(e); process.exit(1); });
}
