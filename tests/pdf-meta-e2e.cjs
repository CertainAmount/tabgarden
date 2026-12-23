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
//   - (2026-12-23) removed words that also stand elsewhere, earlier information in the bytes, a shared XMP packet: said; a
//     box without its tick stays so when a file is added; the example goes through and its row goes and comes back;
//     Start pressed at once waits for the tables; a browser that starts no worker makes the same copy on the page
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
const WAIT = require('./wait.cjs'), until = WAIT.untilFor('remove-pdf-metadata: ', 30000);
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
    assert.ok(/Not removed: what is written on the pages, data inside pictures \(such as Exif, XMP, IPTC or comments\), attached files, form fields and form data, signatures, .*bookmark titles, text of accessibility tags, named destinations, JavaScript, output intent descriptions, the text of comments and links, link addresses, and damaged objects\./.test(t), 'remove-pdf-metadata: list of what is not removed');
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
  const NOTE = { pageText: /what is written on the pages/, fontName: /font names/, jpegMeta: /pictures? with data of (its|their) own inside (it|them) \(such as Exif, XMP, IPTC or a comment/, pictureUnread: /JPEG or JPEG 2000 pictures? that this page could not look into/, attachments: /attached file/, formFields: /form field/, signatures: /What the signatures? holds? stays in the copy: a name, certificate, date, reason, location or contact details/,
    damaged: /damaged objects? that this page cannot look into/, xfa: /has XFA form data/, catalogData: /Web Capture or legal data/,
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
    const empty = await p2.$eval('#pm-preview', (e) => Math.round(e.getBoundingClientRect().bottom - e.lastElementChild.getBoundingClientRect().bottom)); // (the room kept while the file was read)
    assert.ok(empty < 40, `encrypted alone: ${empty} px of empty room between the notes and the answer`);
    await c2.close(); out.push('3 files with an encrypted one: 2 copies + ZIP, the encrypted one refused; alone: refused with the Unlock PDF link');
  }
  // 4b. what is said about a copy: removed words that stand elsewhere too, a packet another part still uses; and before the
  //     run: earlier information left in the bytes
  {
    const [ctx, pg] = await open();
    await choose(pg, ['s29-same-words.pdf']); await start(pg);
    const t = await pg.$eval('#output', (e) => e.textContent);
    assert.ok(/Removed words also stand in parts that stay in the copy: [^.]*the text of the pages \(Author\)/.test(t) && /bookmark titles \(Author\)/.test(t) && /attached files \(Company\)/.test(t), `s29: ${t.slice(0, 600)}`);
    await ctx.close();
    // a name of two letters: not looked for, and said
    const [c1, p1] = await open(), brief = path.join(DEV, 'short-name.pdf');
    fs.writeFileSync(brief, '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] >>\nendobj\n4 0 obj\n<< /Author (Al) >>\nendobj\ntrailer\n<< /Root 1 0 R /Info 4 0 R >>\nstartxref\n0\n%%EOF\n');
    await choose(p1, [brief]); await start(p1);
    const said = await p1.$eval('#output', (e) => e.textContent);
    assert.ok(/Not looked for in the rest of the copy, as it is too short to tell from other text: Author\./.test(said), `short name: ${said.slice(0, 600)}`);
    await c1.close();
    const [c2, p2] = await open();
    await choose(p2, ['s19-taken-out-earlier.pdf', 's26-shared-xmp.pdf']);
    const before = await p2.$eval('#pm-preview', (e) => e.textContent);
    assert.ok(/s19-taken-out-earlier\.pdf also holds earlier document information or XMP/.test(before) && !/QZX19OLD/.test(before), 's19: earlier values said, not shown as current');
    // a box without its tick stays so when a file is added to the list
    await p2.uncheck('#pm-preview input[aria-label="Remove Other parts from s26-shared-xmp.pdf"]');
    await p2.setInputFiles('#file', path.join(DEV, 's24-attachment-no-type.pdf'));
    await until(p2, () => /In s24-attachment-no-type\.pdf now/.test(document.querySelector('#pm-preview').textContent) && !!document.querySelector('#pm-kept'), 'the third file\'s table');
    assert.equal(await p2.isChecked('#pm-preview input[aria-label="Remove Other parts from s26-shared-xmp.pdf"]'), false, 'the tick came back when a file was added');
    await start(p2);
    const after = await p2.$eval('#output', (e) => e.textContent);
    assert.ok(/s26-shared-xmp\.pdf: the document no longer uses its XMP packet, but another part that you kept uses the same one/.test(after) && /1 XMP packet on a page, picture, font or other object/.test(after), 's26: the shared packet');
    await c2.close(); out.push('removed words elsewhere, earlier information and a shared XMP packet said; an unticked box stays unticked when a file is added');
  }
  // 4b2. 21 files: 20 tables, the other one said, every one saved
  {
    const [ctx, pg] = await open(), many = Array.from({ length: 21 }, (_, k) => { const p = path.join(tmp, `many-${k + 1}.pdf`); fs.copyFileSync(path.join(DEV, 's01-info.pdf'), p); return p; });
    await choose(pg, many);
    assert.equal(await pg.$$eval('#pm-preview .pm-table', (l) => l.length), 20, '21 files: tables');
    assert.ok(/The table shows the first 20 files\. The other one is saved with every row removed\./.test(await pg.$eval('#pm-preview', (e) => e.textContent)), '21 files: the other one said');
    const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
    const last = (await links(pg)).find((x) => x[0] === 'many-21-metadata-removed.pdf'), p = path.join(tmp, last[0]); fs.writeFileSync(p, await blobOf(pg, last[1]));
    assert.deepEqual([(await links(pg)).length, exp('s01-info.pdf').remove.filter((m) => judge(p, [m]).hits[m])], [22, []], '21 files: 21 copies and the ZIP, the last one cleaned too');
    await ctx.close(); out.push('21 files: 20 tables, 21 copies');
  }
  // 4b3. Stop while a file is read, then Start: no table, and the copy without its information all the same
  {
    const [ctx, pg] = await open(), p = path.join(tmp, 'stop.pdf'); fs.writeFileSync(p, require('./remove-pdf-metadata-heavy.cjs').manyObjects(150000));
    const stop = await WAIT.pressWhen(pg, '#pm-stop', WAIT.present, '#pm-stop', { what: 'Stop while the file is read' });
    await pg.setInputFiles('#file', p); await stop.done();
    await pg.waitForSelector('#pm-stopped', { timeout: 30000 });
    assert.equal(await pg.$$eval('#pm-preview .pm-table', (l) => l.length), 0, 'stopped: no table');
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const [[, href]] = await links(pg); fs.writeFileSync(p, await blobOf(pg, href));
    assert.equal(judge(p, ['QZXMANYAUTHOR']).hits.QZXMANYAUTHOR, 0, 'a file without a table: saved with its information');
    await ctx.close(); out.push('Stop while reading, then Start: the copy is cleaned all the same');
  }
  // 4c. the example: its row goes while a file is chosen and comes back; the copy holds no name of it
  {
    const [ctx, pg] = await open();
    await pg.click('#pm-sample'); await pg.waitForSelector('#pm-kept', { timeout: 30000 });
    assert.ok(!(await pg.isVisible('#pm-sample')) && /Dana Example/.test(await pg.$eval('#pm-preview', (e) => e.textContent)), 'the example\'s table');
    const [cls] = await start(pg); assert.ok(/\bok\b/.test(cls));
    const [[name, href]] = await links(pg), p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href));
    assert.deepEqual(Object.values(judge(p, ['Dana Example', 'Sam Example', 'Example Gardens', 'Example Writer', 'Example PDF Maker']).hits), [0, 0, 0, 0, 0], 'the example\'s copy');
    await pg.click('#filelist button[data-action="remove"]');
    await until(pg, () => !document.querySelector('#pm-kept') && document.querySelector('#pm-sample').offsetParent !== null, 'the example row back');
    await ctx.close(); out.push('example PDF: its table, a copy without its names, the row back when it is taken out');
  }
  // 4d. a browser that starts no worker, and Start pressed at once: the tables first, then the same copy as the worker's
  {
    const ctx = await browser.newContext({ acceptDownloads: true }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`remove-pdf-metadata without a worker: ${e}`));
    await pg.addInitScript(() => { window.Worker = function () { throw new Error('this test refuses to make workers'); }; });
    await pg.goto(`${base}/en/remove-pdf-metadata/`, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', path.join(DEV, 's12-content.pdf'));
    const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    assert.ok(/did not start a background worker, so the work runs on the page itself/.test(await pg.$eval('#pm-preview', (e) => e.textContent)), 'said that it runs on the page');
    const [[name, href]] = await links(pg), p = path.join(tmp, 'page-' + name); fs.writeFileSync(p, await blobOf(pg, href));
    const x = exp('s12-content.pdf'), j = judge(p, [...x.remove, ...x.kept]);
    assert.deepEqual([x.remove.filter((m) => j.hits[m]), x.kept.filter((m) => !j.hits[m]), fs.statSync(p).size], [[], [], fs.statSync(path.join(tmp, name)).size], 'the copy made on the page and the worker\'s');
    await ctx.close(); out.push('no worker: said, and the same copy made on the page, Start pressed at once');
  }
  // 5. widths: no sideways scroll with the tables and after the run
  for (const w of [320, 360, 1280]) {
    const [ctx, pg] = await open({ viewport: { width: w, height: 800 }, ...(w < 700 ? { isMobile: true, hasTouch: true } : {}) });
    await choose(pg, ['s08-parts.pdf', 's09-not-removed.pdf', 'html.pdf', 's02-xmp.pdf']);
    // the name of a row folds between its words (Creation|Date, dc:|creator), never inside one
    const cut = await pg.$$eval('#pm-preview .pm-table th[scope=row]', (l) => l.flatMap((th) => [...th.childNodes]).filter((n) => n.nodeType === 3 && !/\s/.test(n.data)).filter((n) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size > 1; }).map((n) => n.data));
    assert.deepEqual(cut, [], `${w} px: row names folded inside a word`);
    // every table: its three columns inside its frame, five rows or more drawn, and each box with room for a finger
    const seen = await pg.$$eval('#pm-preview .pm-table', (l) => l.map((t) => { const f = t.getBoundingClientRect(), px = (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height].map(Math.round); };
      return { heads: [...t.querySelectorAll('thead th')].map((h) => { const r = h.getBoundingClientRect(), g = document.createRange(); g.selectNodeContents(h); return r.width > 0 && r.right <= f.right + 0.5 && h.scrollWidth <= h.clientWidth && g.getClientRects().length === 1; }), over: t.scrollWidth - t.clientWidth, rows: [...t.querySelectorAll('tbody th[scope=row]')].filter((h) => h.getBoundingClientRect().height > 0).length,
        names: [...t.querySelectorAll('tbody th[scope=row]')].map((h) => h.textContent), picks: [...t.querySelectorAll('td.c input')].map((b) => [px(b), px(b.closest('label, td'))]) }; }));
    for (const [k, t] of seen.entries()) assert.deepEqual([t.heads, t.over], [[true, true, true], 0], `${w} px, table ${k + 1}: columns in view, sideways`);
    assert.ok(seen.at(-1).rows >= 5 && ['CreationDate', 'dc:creator', 'xmp:CreateDate'].every((n) => seen.at(-1).names.includes(n)), `${w} px: rows of s02: ${seen.at(-1).names}`);
    const picks = seen.flatMap((t) => t.picks); assert.ok(picks.length >= 15 && picks.every(([b, c]) => b[0] >= 22 && b[1] >= 22 && c[0] >= 48 && c[1] >= (w < 700 ? 48 : 36)), `${w} px: a box and its cell: ${JSON.stringify(picks.slice(0, 3))}`);
    // a press at the edge of the cell ticks its box
    const one = 'input[aria-label="Remove Title from s02-xmp.pdf"]', cell = pg.locator('#pm-preview td.c', { has: pg.locator(one) });
    await cell.click({ position: { x: 3, y: 3 } }); assert.equal(await pg.isChecked(one), false, `${w} px: the edge of the cell`); await cell.click({ position: { x: 3, y: 3 } }); assert.equal(await pg.isChecked(one), true);
    const h1 = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    await start(pg);
    const h2 = await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    assert.deepEqual([h1, h2], [0, 0], `remove-pdf-metadata ${w} px sideways scroll (chosen, after run)`);
    await ctx.close();
  }
  out.push('320, 360 and 1280 px: 0 sideways scroll with the tables and after the run, the three columns in view, 22 px boxes in cells of 48 px to touch');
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
