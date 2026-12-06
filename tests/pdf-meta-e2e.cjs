// Browser checks for Remove PDF Metadata, on the test files of research/remove-pdf-metadata/make-samples.mjs (made into
// a temporary folder). Every saved copy is judged by research/remove-pdf-metadata/check.py (Python, not this site's
// code): how often each marker of a removed value is left in the bytes and the Flate streams, and what pdfinfo shows.
//   - the table shows the values from the file, as text (a title holding HTML adds no element and runs nothing)
//   - Start with every box ticked: no marker of a removed value left; the table of the saved copy (read back) has no
//     document information or XMP row and shows the new file identifier
//   - unticking Title keeps the title and removes the rest
//   - several files: a link per copy and one ZIP; an encrypted PDF (made here with @cantoo/pdf-lib) is refused with the sentence and the Unlock PDF link
//   - 360 and 1280 px: no sideways scroll with the tables shown and after the run; axe with the tables, light and dark
//   - offline after the page loaded: the run finishes and asks for nothing
// Called from e2e.cjs (pdfMetaChecks), or alone on a built site: node tests/pdf-meta-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfmeta-e2e-'));
  execFileSync(process.execPath, [path.join(ROOT, 'research/remove-pdf-metadata/make-samples.mjs'), dir], { stdio: 'ignore' });
  return dir;
}
const judge = (file, markers) => JSON.parse(execFileSync('python3', ['-I', path.join(ROOT, 'research/remove-pdf-metadata/check.py'), file, ...markers], { encoding: 'utf8', maxBuffer: 1 << 26 }));

async function pdfMetaChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfmeta-out-'));
  const LIST = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8')), exp = (f) => LIST.find((x) => x.file === f);
  // a title that is HTML: it must show as text
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    const L = await import(${JSON.stringify('file://' + path.join(ROOT, 'node_modules/pdf-lib/dist/pdf-lib.esm.js'))});
    const d = await L.PDFDocument.create({ updateMetadata: false }); d.addPage([200, 200]);
    d.setTitle('<img src=x onerror="window.__pm=1"><b>QZXHTML</b>'); d.setAuthor('{file} $& \\u202eQZXRTL');
    (await import('node:fs')).writeFileSync(${JSON.stringify(path.join(DEV, 'html.pdf'))}, await d.save());
    const C = await import(${JSON.stringify('file://' + path.join(ROOT, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js'))});
    const e = await C.PDFDocument.create(); e.addPage([200, 200]); e.encrypt({ userPassword: 'open-me', ownerPassword: 'owner-pw' });
    (await import('node:fs')).writeFileSync(${JSON.stringify(path.join(DEV, 'pw-open.pdf'))}, await e.save());`]);
  const out = [], logs = [];
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`remove-pdf-metadata: ${e}`));
    pg.on('console', (m) => { if (m.type() === 'error') errors.push(`remove-pdf-metadata: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); logs.push(r.url()); });
    await pg.goto(`${base}/en/remove-pdf-metadata/`, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files.map((f) => path.isAbsolute(f) ? f : path.join(DEV, f))); await pg.waitForSelector('#pm-kept', { timeout: 30000 }); };
  // data rows as [part, field, value, remove cell]: the part is the heading row of the row's group (data-part)
  const rows = (pg, sel) => pg.$$eval(`${sel} tbody tr[data-part]`, (l) => l.map((r) => [r.dataset.part, ...[...r.children].map((c) => c.textContent)]));
  const links = async (pg) => pg.$$eval('#output a.dl', (a) => a.map((x) => [x.getAttribute('download'), x.href]));

  // 1. the table before saving, values as text
  {
    const [ctx, pg] = await open();
    await choose(pg, ['s02-xmp.pdf', 'html.pdf']);
    const r = await rows(pg, '#pm-preview .pd-preview:nth-of-type(1)');
    const t = await pg.$eval('#pm-preview', (e) => e.textContent);
    for (const s of ['QZX02TITLE', 'QZX02AUTHOR', '1987-06-05 04:03:02 +09:00', 'QZX02XTITLE & more', 'QZX02XCREATOR1; QZX02XCREATOR2', 'QZX02TOOL', 'uuid:QZX02DOCID', 'A1B2C3D4E5F60718293A4B5C6D7E8F90', 'Company', 'QZX02COMPANY'])
      assert.ok(t.includes(s), `remove-pdf-metadata table: ${s} not shown`);
    assert.ok(t.includes('<img src=x onerror="window.__pm=1"><b>QZXHTML</b>') && t.includes('{file} $& ‮QZXRTL'), 'remove-pdf-metadata: HTML title not shown as text');
    assert.equal(await pg.$$eval('#pm-preview img, #pm-preview b', (l) => l.length), 0, 'remove-pdf-metadata: a value became an element');
    assert.equal(await pg.evaluate(() => window.__pm), undefined, 'remove-pdf-metadata: a value ran as script');
    assert.ok(r.length >= 20 && (await pg.$$eval('#pm-preview input[type=checkbox]', (l) => l.every((b) => b.checked))), 'remove-pdf-metadata: rows and ticked boxes');
    assert.ok(/Not removed: what is written on the pages, Exif data inside JPEG pictures, attached files, form fields, .*bookmark titles, text of accessibility tags, named destinations, JavaScript, output intent descriptions, the text of comments and links, and link addresses/.test(t), 'remove-pdf-metadata: list of what is not removed');
    for (const [scheme, label] of [['light', 'light'], ['dark', 'dark']]) {
      await pg.emulateMedia({ colorScheme: scheme });
      await pg.evaluate(axeJs ? fs.readFileSync(axeJs, 'utf8') : '0');
      const v = await pg.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((x) => `${x.id}: ${x.nodes.length}`));
      assert.deepEqual(v, [], `axe ${label} remove-pdf-metadata with tables: ${v.join(' | ')}`);
    }
    await ctx.close(); out.push('table: 10 values of s02 shown as text, an HTML title adds no element, axe 0 light and dark');
  }
  // 2. every sample with every box ticked: markers of removed values left 0 times (check.py); not-removed ones stay;
  //    the table of the saved copy has no information or XMP rows
  let zero = 0, total = 0, stayed = 0, unnoted = 0;
  const NOTE = { pageText: /what is written on the pages/, fontName: /font names/, jpegMeta: /JPEG picture with Exif or XMP/, attachments: /attached file/, formFields: /form field/, signatures: /digital signature/,
    structure: /accessibility tag/, bookmarks: /bookmark/, dests: /named destination/, scripts: /JavaScript/, commentText: /comments? or links? with text/, links: /has (a|\d+) links?; /, layers: /has layers/, intents: /output intent/ };
  for (const x of LIST) {
    const [ctx, pg] = await open();
    await choose(pg, [x.file]);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), `remove-pdf-metadata ${x.file}: ${st}`);
    const [[name, href]] = await links(pg);
    assert.equal(name, x.file.replace(/\.pdf$/, '-metadata-removed.pdf'));
    const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href));
    const j = judge(p, [...x.remove, ...x.kept]);
    const left = x.remove.filter((m) => j.hits[m]);
    assert.deepEqual(left, [], `remove-pdf-metadata ${x.file}: removed values still in the copy`);
    assert.deepEqual(x.kept.filter((m) => !j.hits[m]), [], `remove-pdf-metadata ${x.file}: values this tool does not remove went missing (the check would not see them)`);
    if (j.pdfinfo) assert.ok(j.pdfinfo.status === 0 && j.pdfinfo.filled.length === 0 && j.pdfinfo.metadata_stream === 'no', `${x.file}: pdfinfo ${JSON.stringify(j.pdfinfo)}`);
    const after = await rows(pg, '#output .pd-preview');
    assert.ok(!after.some((r) => /^(Document information|XMP|Other parts|Comments)$/.test(r[0])), `${x.file}: rows left in the table of the copy: ${JSON.stringify(after)}`);
    if (x.remove.includes('A1B2C3D4E5F60718293A4B5C6D7E8F90')) assert.ok(after.some((r) => r[0] === 'File identifier' && /^[0-9A-F]{32}$/i.test(r[2]) && r[2] !== 'A1B2C3D4E5F60718293A4B5C6D7E8F90'), `${x.file}: new ID in the table`);
    // every value left in the copy is in a place the page named for this file (page text and font names: the general list)
    { const t = await pg.$eval('#output', (e) => e.textContent), g = await pg.$eval('#pm-kept', (e) => e.textContent);
      for (const m of x.kept) { const w = x.where[m]; assert.ok(NOTE[w].test(w === 'pageText' || w === 'fontName' ? g : t), `${x.file}: ${m} stays in ${w}, and the page does not say so`); unnoted += !NOTE[w].test(w === 'pageText' || w === 'fontName' ? g : t); stayed += 1; } }
    zero += left.length === 0; total++;
    await ctx.close();
  }
  out.push(`${stayed} values left by design, each in a place the page named (${unnoted} not named); ${zero}/${total} test files: no marker of a removed value left (check.py, raw and Flate, UTF-8/16 and hex), pdfinfo empty, table of the copy without information or XMP rows`);
  // 3. untick Title: the title stays, the rest goes
  {
    const [ctx, pg] = await open();
    await choose(pg, ['s01-info.pdf']);
    await pg.uncheck('#pm-preview input[aria-label="Remove Title from s01-info.pdf"]');
    const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
    const [[name, href]] = await links(pg); const p = path.join(tmp, 'pick-' + name); fs.writeFileSync(p, await blobOf(pg, href));
    const j = judge(p, exp('s01-info.pdf').remove);
    assert.ok(j.hits.QZX01TITLE > 0 && Object.entries(j.hits).filter(([m, n]) => m !== 'QZX01TITLE' && n).length === 0, 'pick: ' + JSON.stringify(j.hits));
    const after = await rows(pg, '#output .pd-preview');
    assert.ok(after.some((r) => r[0] === 'Document information' && r[1] === 'Title' && r[2] === 'QZX01TITLE') && after.filter((r) => r[0] === 'Document information').length === 1, 'pick: table of the copy ' + JSON.stringify(after));
    await ctx.close(); out.push('Title unticked: kept in the copy and in its table, the other 8 entries gone');
  }
  // 4. several files and an encrypted one: links, one ZIP, the refusal named; then the encrypted file alone
  {
    const [ctx, pg] = await open();
    await choose(pg, ['s02-xmp.pdf', 's06-incremental.pdf', 'pw-open.pdf']);
    assert.ok(/pw-open\.pdf is encrypted/.test(await pg.$eval('#pm-preview', (e) => e.textContent)), 'encrypted file named in the table area');
    const [cls, st] = await start(pg);
    const l = (await links(pg)).map((x) => x[0]).sort();
    assert.deepEqual(l, ['metadata-removed.zip', 's02-xmp-metadata-removed.pdf', 's06-incremental-metadata-removed.pdf'], l.join());
    assert.ok(/\bok\b/.test(cls) && /pw-open\.pdf is encrypted/.test(st + await pg.$eval('#output', (e) => e.textContent)), st);
    await ctx.close();
    const [c2, p2] = await open();
    await choose(p2, ['pw-open.pdf']);
    const [cls2, st2] = await start(p2);
    const href = await p2.$$eval('#output .err-link a', (a) => a.map((x) => x.getAttribute('href')));
    assert.ok(/\berr\b/.test(cls2) && /pw-open\.pdf is encrypted/.test(st2) && href[0] === '/en/unlock-pdf/', `encrypted alone: ${st2} ${href}`);
    await c2.close(); out.push('3 files with an encrypted one: 2 copies + ZIP, the encrypted one refused; alone: refused with the Unlock PDF link');
  }
  // 5. widths: no sideways scroll with the tables and after the run
  for (const w of [360, 1280]) {
    const [ctx, pg] = await open({ viewport: { width: w, height: 800 }, ...(w === 360 ? { isMobile: true, hasTouch: true } : {}) });
    await choose(pg, ['s08-parts.pdf', 's09-not-removed.pdf', 'html.pdf']);
    const h1 = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    await start(pg);
    const h2 = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    assert.deepEqual([h1, h2], [0, 0], `remove-pdf-metadata ${w} px sideways scroll (chosen, after run)`);
    await ctx.close();
  }
  out.push('360 and 1280 px: 0 sideways scroll with the tables and after the run');
  // 6. offline once loaded
  {
    const [ctx, pg] = await open();
    await choose(pg, ['s03-xmp-flate.pdf']);
    const n0 = logs.length; await ctx.setOffline(true);
    const [cls] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'offline run');
    assert.equal(logs.slice(n0).filter((u) => /^https?:/.test(u)).length, 0, 'requests while removing');
    await ctx.close(); out.push('offline: done, 0 requests');
  }
  fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true });
  results.push('remove-pdf-metadata: ' + out.join('; '));
}
module.exports = { pdfMetaChecks, samples };

if (require.main === module) { // alone: node tests/pdf-meta-e2e.cjs [dist]
  (async () => {
    const { chromium } = require(require('./paths.cjs').pwCore);
    const { serve } = require('./serve.cjs');
    const server = await serve(process.argv[2] || path.join(ROOT, 'dist'), 0, { keepAlive: false });
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await pdfMetaChecks({ browser, base: `http://127.0.0.1:${server.address().port}`, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, []); assert.deepEqual(errors, []);
      console.log(results.join('\n')); console.log('OK');
    } catch (e) { console.log(results.join('\n')); console.error('FAIL', e.message); process.exitCode = 1; } finally { await browser.close(); server.close(); }
  })();
}
