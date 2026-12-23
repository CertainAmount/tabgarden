// Browser checks for Merge EPUB, on the made-up books of research/merge-epub/make_samples.py (made into a temporary
// folder) and the IDPF/W3C EPUB 3 samples in fixtures/public-samples/epub (next to this site). Each merged file the page
// saves is read back here by research/merge-epub/check.py (a second reader in Python, nothing shared with the page),
// which counts the six checks itself and compares every copied file's bytes with the book it came from. Called from
// e2e.cjs (sections merge-epub and merge-epub-node), or alone on a built site: node tests/epub-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/merge-epub');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/epub');
const ID = 'merge-epub';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./epub-samples.cjs');

function epubNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'epub.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/epub.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function epubChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    // file pickers: one listener added before the page loads, pickers queued (the race written at pickers() in tests/e2e.cjs:
    // a waitForEvent right before the key press can lose it)
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pk.next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, pk]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#me-ready'), 'the list');
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  // the files the result names under these words, over its lines book by book
  const namesOf = (lines, what) => lines.flatMap((l) => l.replace(/^Book \d+, [^:]*: /, '').replace(/\.$/, '').split('; ')).filter((x) => x.endsWith(` (${what})`)).flatMap((x) => x.slice(0, -what.length - 3).split(', '));
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const outText = (pg) => pg.$eval('#output', (e) => e.textContent);
  const judge = (file, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), file, ...args], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const save = async (pg, name) => { const l = await links(pg); assert.equal(l.length, 1, 'one download: ' + JSON.stringify(l)); const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, l[0][1])); return [p, l[0][0]]; };
  const all = Object.keys(EXP).sort(), goods = all.filter((f) => !EXP[f].refuse), refused = all.filter((f) => EXP[f].refuse);
  const sumToc = goods.reduce((a, f) => a + EXP[f].toc, 0);

  try {
  { // every made-up book at once: each refusal said before Merge, the notes, the contents tree; merged; check.py on it
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', all.map(D)); await ready(pg);
    const t = await optsText(pg);
    filled(t, 'the list');
    for (const must of [`Merging ${goods.length} of ${all.length} books, in the order of the list`, 'r01-empty.epub: Not merged: the file is empty (0 bytes).', 'r02-drm.epub: Protected (DRM): not merged.', 'r03-rights.epub: Protected (DRM): not merged.', 'r09-lcp.epub: Protected (DRM): not merged.',
      'r04-text.epub: Not merged: not an EPUB', 'r05-odt.epub: Not merged: not an EPUB', 'r06-cut.epub: Not merged: could not be read; the file is damaged or cut off.', 'r07-no-opf.epub: Not merged: could not be read; META-INF/container.xml names no package document',
      'r08-zip-password.epub: Not merged: files inside it are protected with a ZIP password.', 'r10-obscured-page.epub: Not merged: encryption.xml marks a file that is not a font with the font method', 'Obscured fonts left out: 1.', 'Fixed-layout books: 1.', 'EPUB 2 books: 3. Their pages are put in as they are', 'Books with no contents of their own: 1.',
      'Files of these books that will not be in the merged book: 17. The result names them book by book, up to 5 of a kind in a book and up to 50 books, and counts the others.',
      'Books with details or lists that will not be in the merged book, such as a description, a series or a list of page numbers: 3. The result names them book by book, for up to 50 books, and counts them for all when there are more.',
      'Carried over, not tested in reading apps: read-aloud audio (media overlays)', `Contents of the merged book: ${sumToc + goods.length} entries`])
      assert.ok(t.includes(must), 'the list: missing ' + must + ' in ' + t.slice(0, 5000));
    const meta = await pg.$$eval('#filelist li .fmeta', (l) => l.map((e) => e.textContent));
    assert.ok(meta.some((m) => /^Nested Contents Book · by .+ · 3 chapters$/.test(m)) || meta.some((m) => / · 3 chapters/.test(m)), 'a row: title, authors, chapters: ' + meta.join(' | '));
    assert.ok(meta.some((m) => / · EPUB 2/.test(m)) && meta.some((m) => / · fixed layout/.test(m)) && meta.some((m) => / · 1 obscured font left out/.test(m)), 'rows mark EPUB 2, fixed layout, obscured fonts: ' + meta.join(' | '));
    assert.equal(await pg.$$eval('#filelist img.me-thumb', (l) => l.length), goods.filter((f) => EXP[f].cover).length, 'a cover picture in each row of a book with one');
    assert.equal(await pg.$eval('#me-title', (e) => e.value), EXP[goods[0]].title, 'the title starts as the first book\'s');
    await pg.fill('#me-title', 'All Test Books');
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const [p, name] = await save(pg, 'all.epub');
    assert.equal(name, 'All Test Books.epub', 'named after the title');
    const o = await outText(pg);
    filled(o, 'the result');
    assert.ok(o.includes(`All Test Books.epub: ${goods.length} books,`) && o.includes(`${sumToc + goods.length} contents entries`), 'the result line: ' + o.slice(0, 1500));
    assert.ok(/Read back from the merged file: all six checks hold \([\d,]+ items checked\)/.test(o), 'the six checks said: ' + o.slice(0, 2000));
    for (const must of ['mimetype is the first file, stored: 1 checked, 0 not holding.', 'Contents links to an #id their page does not have: 1.', 'not a check against the whole EPUB specification'])
      assert.ok(o.includes(must), 'the result: missing ' + must + ' in ' + o.slice(0, 4000));
    // what was left out: named book by book, a line for each book that has some (and not counted a second time), then the counts of the rest
    for (const must of ['Books that ask Apple Books to show their own fonts: 1. The merged book does not ask it: the setting is for a whole book, and not every book has it.', 'Files whose path in the ZIP starts with / or holds a backslash, saved without the / in front and with / for each backslash: 2.'])
      assert.ok(o.includes(must), 'the result: missing ' + must + ' in ' + o.slice(0, 5000));
    const at = (f) => `Book ${goods.indexOf(f) + 1}, ${f}: `, outLines = await pg.$$eval('#me-out li', (l) => l.map((e) => e.textContent));
    assert.deepEqual(outLines, [
      at('s02-epub2.epub') + 'people with a role other than author (details of the book).',
      at('s04-obfuscated.epub') + 'META-INF/encryption.xml (the list of obscured fonts); EPUB/fonts/display.otf (obscured font).',
      at('s06-odd.epub') + 'META-INF/signatures.xml (signature); EPUB/alt.opf, EPUB/notes/scratch.txt (not in the book’s manifest).',
      at('s12-meta-inf.epub') + 'META-INF/com.apple.ibooks.display-options.xml (display settings of a reading app); META-INF/calibre_bookmarks.txt (bookmarks a reading program saved); META-INF/metadata.xml (a note about the container); META-INF/rights.txt (a META-INF file of a kind this page does not know).',
      at('s13-bent-paths.epub') + '/loose.txt, EPUB/notes.txt (not in the book’s manifest); ../out.txt, META-INF/../../up.txt (a path this page does not use); EPUB/notes.txt (a second file under a name already used); EPUB/text/three.xhtml, EPUB/text/four.xhtml (listed in the manifest by an address this page does not follow).',
      at('s14-full-record.epub') + 'EPUB/record.xml (not in the book’s manifest); other identifiers (such as an ISBN), further titles, people with a role other than author, contributors, publisher, date, description, subjects, rights, source, series, accessibility details, linked records, sort names and other spellings (details of the book); bindings, collections (parts of its package document); list of page numbers, landmarks, list of illustrations (lists beside the table of contents).',
      at('s15-old-record.epub') + 'further languages, other identifiers (such as an ISBN), date, type, series, generator (details of the book); tours (parts of its package document); list of page numbers, a further list of the EPUB 2 contents file (lists beside the table of contents).',
    ], 'what was left out, named book by book');
    assert.deepEqual([['obscured font'], ['not in the book’s manifest'], ['display settings of a reading app', 'bookmarks a reading program saved', 'a note about the container', 'a META-INF file of a kind this page does not know'], ['a path this page does not use', 'listed in the manifest by an address this page does not follow']].map((l) => l.flatMap((w) => namesOf(outLines, w)).length), [1, 5, 4, 4], 'named: the obscured font, unlisted files, META-INF files, files with a path or an address not used');
    const notes = await pg.$eval('#me-left', (e) => e.textContent);
    assert.ok(!/Obscured fonts left out|META-INF folders|manifests do not list|a path this page does not use/.test(notes), 'what the lines name is not counted again under them: ' + notes);
    // the order under the download, and the checks: one folded line of 48 px or more that opens to the six
    assert.deepEqual(await pg.$eval('#me-done', (e) => [...e.parentElement.children].map((x) => x.id || x.className).filter((x) => /^me-|me-table/.test(x))), ['me-done', 'me-out-head', 'me-out', 'me-left-head', 'me-left', 'cx-table me-table', 'me-scroll', 'me-check'], 'the order of the result');
    const six = () => pg.$$eval('#me-checks li', (l) => l.filter((x) => x.checkVisibility()).length), box = await (await pg.$('#me-check > summary')).boundingBox();
    assert.ok(box.height >= 48, 'the line of the checks is 48 px high: ' + box.height);
    const shut = await six(); await pg.click('#me-check > summary');
    assert.deepEqual([shut, await six()], [0, 6], 'the six checks: folded, then open');
    const { readZip, textOf } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href), pkg = textOf(readZip(new Uint8Array(fs.readFileSync(p))).find((x) => x.name === 'content.opf'));
    assert.deepEqual([...pkg.matchAll(/property="file-as">([^<]*)/g)].map((m) => m[1]), ['Fourteen, Writer', 'Fifteen, Writer'], 'the sort names of the two authors that have one, with the authors as the page filled them in');
    assert.ok(!/bindings|collections/.test((await optsText(pg)) + o.split('What the books held')[0]), 'bindings and collections are not said to be carried over');
    assert.ok(await pg.$('.me-table[data-result-preview="table"] tbody tr'), 'the contents read back, as a table');
    const j = judge(p, ['--sources', ...goods.map(D), '--expect', JSON.stringify({ books: goods.length, toc: sumToc + goods.length, top: goods.length, title: 'All Test Books', language: EXP[goods[0]].language, cover_folder: 'b01', files_per_folder: goods.map((f) => EXP[f].files) })]);
    assert.equal(j.status, 0, 'check.py on the page\'s merged file:\n' + j.stdout + j.stderr);
    const jj = JSON.parse(j.stdout);
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${all.length} made-up books at once (${refused.length} refused, each in words before Merge): notes and the contents tree (${sumToc + goods.length} entries); the merged file judged by check.py: six checks hold, ${jj.facts.bytes_same} copied files with their bytes, title, cover, contents and files per book as expected; no request while working`);
  }
  { // keyboard: the picker, Down on the first book, no cover, one list; check.py on the order
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('s01-nested.epub'), D('s02-epub2.epub')]);
    await ready(pg);
    await pg.focus('#filelist button[data-action="down"][aria-label="Down: s01-nested.epub"]');
    await pg.keyboard.press('Enter');
    await until(pg, () => /s01-nested\.epub moved to position 2 of 2\./.test(document.querySelector('#status').textContent), 'the move said');
    await ready(pg);
    const rows = await pg.$$eval('#filelist li .fname bdi', (l) => l.map((e) => e.textContent));
    assert.deepEqual(rows, ['s02-epub2.epub', 's01-nested.epub'], 'the order after Down');
    await pg.focus('#me-cover'); await pg.selectOption('#me-cover', '0');
    await pg.focus('#me-toc-flat'); await pg.keyboard.press('Space');
    assert.equal(await pg.$eval('#me-toc-flat', (e) => e.checked), true, 'one list chosen from the keyboard');
    assert.ok((await optsText(pg)).includes(`Contents of the merged book: ${EXP['s02-epub2.epub'].toc + EXP['s01-nested.epub'].toc} entries`), 'the tree without book lines');
    await pg.focus('#run'); await pg.keyboard.press('Enter');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const [p] = await save(pg, 'keys.epub');
    const j = judge(p, ['--sources', D('s02-epub2.epub'), D('s01-nested.epub'), '--expect', JSON.stringify({ books: 2, toc: EXP['s02-epub2.epub'].toc + EXP['s01-nested.epub'].toc, cover_folder: null, covers: 0, files_per_folder: [EXP['s02-epub2.epub'].files, EXP['s01-nested.epub'].files] })]);
    assert.equal(j.status, 0, 'check.py: the order, no cover, one list:\n' + j.stdout + j.stderr);
    assert.ok((await outText(pg)).includes('The merged book has no cover picture'), 'no cover said');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close();
    out.push('keyboard only: choose, Down (said in the status line), No cover, one list, Merge, download; check.py: books in the new order, no cover, contents without book lines');
  }
  { // the same book twice; the cover of book 2; a book alone; another type; the real books
    const [ctx, pg] = await open();
    await choose(pg, [D('s01-nested.epub')]);
    assert.ok((await optsText(pg)).includes('Merging needs at least two EPUB files that can be merged.'), 'one book: said');
    const { replaceEntry } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href), huge = path.join(tmp, 'huge.epub');
    fs.writeFileSync(huge, replaceEntry(new Uint8Array(fs.readFileSync(D('s01-nested.epub'))), 'EPUB/text/ch2.xhtml', require('zlib').deflateRawSync(Buffer.from('x')), 1073741825));
    await choose(pg, [huge, D('s01-nested.epub'), D('s02-epub2.epub')]);
    const told = await optsText(pg);
    assert.ok(told.includes('huge.epub: Not merged: one of its files unpacks to more than 1 GiB, the most this page copies as one file.') && told.includes('Merging 2 of 3 books'), 'a file over 1 GiB: refused in the list, the others merged: ' + told.slice(0, 1500));
    await choose(pg, [D('s01-nested.epub'), D('s01-nested.epub'), D('s02-epub2.epub')]);
    assert.ok((await pg.$$eval('#filelist li .fmeta', (l) => l.map((e) => e.textContent))).some((m) => m.includes('same file as #1')), 'the same book twice is marked');
    const coverOf2 = await pg.$$eval('#me-cover option', (l) => l.map((o) => [o.value, o.textContent]));
    assert.ok(coverOf2.some(([v]) => v === '3'), 'the cover of book 3 can be chosen: ' + JSON.stringify(coverOf2));
    await pg.selectOption('#me-cover', '3');
    await start(pg);
    const [p] = await save(pg, 'twice.epub');
    const j = judge(p, ['--sources', D('s01-nested.epub'), D('s01-nested.epub'), D('s02-epub2.epub'), '--expect', JSON.stringify({ books: 3, cover_folder: 'b03', covers: 1, top: 3 })]);
    assert.equal(j.status, 0, 'check.py: a book twice in two folders, the cover of book 3:\n' + j.stdout + j.stderr);
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.epub file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    const real = fs.readdirSync(PUB).filter((f) => f.endsWith('.epub')).sort();
    await choose(pg, real.map((f) => path.join(PUB, f)));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const [pp] = await save(pg, 'public.epub');
    const jp = judge(pp, ['--sources', ...real.map((f) => path.join(PUB, f)), '--expect', JSON.stringify({ books: real.length, top: real.length })]);
    assert.equal(jp.status, 0, 'check.py on the merged real books:\n' + jp.stdout + jp.stderr);
    assert.equal(namesOf(await pg.$$eval('#me-out li', (l) => l.map((e) => e.textContent)), 'obscured font').length, 3, 'the real book\'s obscured fonts named');
    await ctx.close();
    out.push(`one book alone: said; the same book twice (marked, two folders) with the cover of book 3: check.py the same; other types skipped in words; the ${real.length} real books merged: check.py, ${JSON.parse(jp.stdout).facts.bytes_same} files with their bytes, 3 obscured fonts said`);
  }
  { // Stop while merging (tab slowed 4 times): nothing saved, said; the list stays and a second Merge gives the file
    const many = fs.readdirSync(path.join(DEV, 'heavy/many')).filter((f) => f.endsWith('.epub')).sort().slice(0, 150).map((f) => path.join(DEV, 'heavy/many', f));
    const [ctx, pg] = await open();
    await choose(pg, many);
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#me-stop', (re) => { const t = (document.querySelector('#me-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1].replace(/,/g, '')) > 0 && Number(m[1].replace(/,/g, '')) < Number(m[2].replace(/,/g, '')); }, '^Merging: file ([\\d,]+) of ([\\d,]+)');
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    assert.ok(/Stopped; nothing was saved\./.test(await pg.$eval('#status', (e) => e.textContent)), 'Stop said: ' + await pg.$eval('#status', (e) => e.textContent));
    assert.deepEqual(await links(pg), [], 'no file after Stop');
    const [cls] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'Merge after Stop');
    assert.equal((await links(pg)).length, 1, 'the file after a second Merge');
    await ctx.close();
    out.push('Stop while merging 150 books (tab slowed 4 times): "Stopped; nothing was saved.", no file; Merge again gives it');
  }
  { // axe light and dark with the list, the tree and a result
    const [ctx, pg] = await open();
    await choose(pg, [D('s01-nested.epub'), D('s04-obfuscated.epub'), D('r02-drm.epub')]);
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the list, the contents tree and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with the list, a refused book, the contents tree and a result');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the list and the tree, and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('s01-nested.epub'), D('s06-odd.epub'), D('s09-rtl.epub')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the list and the tree`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      const [wide, said] = await pg.evaluate(() => { const b = document.querySelector('#output .me-table'), h = document.getElementById('me-scroll'); return [b.scrollWidth > b.clientWidth + 1, !!h && !h.hidden]; });
      assert.equal(said, wide, `${w} px: the read-back table ${wide ? 'is wider than its box and the sideways hint is not shown' : 'fits and the sideways hint is shown'}`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the list, the tree and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Books with DRM are not merged, and obscured fonts are left out. Each book’s pages are copied unchanged; the merged file was not opened in a reading app by these tests.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['December 7, 2026', 'EPUBCheck 5.3.0', 'We did not open a merged book in Apple Books, Kindle, Kobo or any other reading app', 'not a check against the whole EPUB specification', 'does not remove DRM', '1,000 MB', '20,000', '16 MiB', '60,000', 'Stop', 'nothing is saved', 'b01/'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|valid EPUB|works (in|on|with) (Kindle|Apple Books|Kobo))\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (date, EPUBCheck, not opened in reading apps, limits, Stop), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { epubChecks, epubNodeChecks, samples };

if (require.main === module) { // alone: node tests/epub-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await epubChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MERGE EPUB E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MERGE EPUB E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
