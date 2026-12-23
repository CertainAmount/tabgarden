// Browser checks for Edit EPUB Metadata, on the made-up books and pictures of research/edit-epub-metadata/make_samples.py
// (made into a temporary folder) and the IDPF/W3C EPUB 3 samples in fixtures/public-samples/epub (next to this site).
// Each file the page saves is read back here by research/edit-epub-metadata/check.py (a second reader in Python,
// nothing shared with the page), which counts the six checks itself, compares the compressed bytes of every file not
// changed with the book before and the package document token by token. Called from e2e.cjs (sections
// edit-epub-metadata and edit-epub-metadata-node), or alone on a built site: node tests/epub-edit-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/edit-epub-metadata');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/epub');
const ID = 'edit-epub-metadata';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)

const { samples } = require('./epub-edit-samples.cjs');

function editNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'epub-edit.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/epub-edit.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function editChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(true), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-edit-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    // file pickers: one listener added before the page loads, pickers queued (tests/wait.test.cjs)
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pk.next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, pk]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#em-ready, #em-error, #em-stopped'), 'the book read');
  const choose = async (pg, file) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', file); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const optsText = (pg) => pg.$eval('#options', (e) => e.textContent);
  const outText = (pg) => pg.$eval('#output', (e) => e.textContent);
  const judge = (file, before, picture, expect) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), file, '--before', before, ...(picture ? ['--picture', picture] : []), '--expect', JSON.stringify(expect)], { encoding: 'utf8', timeout: 600000 });
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const save = async (pg, name) => { const l = await links(pg); assert.equal(l.length, 1, 'one download: ' + JSON.stringify(l)); const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, l[0][1])); return [p, l[0][0]]; };
  const all = Object.keys(EXP).sort(), refused = all.filter((f) => EXP[f].refuse);

  try {
  { // the full book: the form as read, kept details said; title, an author moved and added, a subject taken out, a PNG
    // cover (a new file, the cover page pointed at it); the table of changes, the six checks; check.py on the file
    const [ctx, pg, pk] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await pg.setInputFiles('#file', D('e01-full.epub')); await ready(pg);
    const e = EXP['e01-full.epub'];
    const t = await optsText(pg);
    filled(t, 'the form');
    for (const must of [`EPUB 3.0 · ${e.chapters} chapters · ${e.files} files`, 'Nothing changed yet.', 'Other titles (such as a subtitle), kept as they are: 1.', 'Other creators that are not authors (such as an illustrator), kept as they are: 1.', 'Contributors, kept as they are: 1.',
      `Details about other details (sort names, roles, title types), kept as they are unless their detail is taken out: ${e.counts.refines}.`, 'Some authors have a sort name', 'Now: JPEG, 600 × 900 pixels'])
      assert.ok(t.includes(must), 'the form: missing ' + must + ' in ' + t.slice(0, 4000));
    assert.deepEqual(await pg.$$eval('#em-authors input', (l) => l.map((x) => x.value)), e.authors, 'the authors in order');
    assert.equal(await pg.$eval('#em-title', (x) => x.value), e.title, 'the title');
    assert.equal(await pg.$eval('#em-subjects', (x) => x.value), e.subjects.join('\n'), 'the subjects, one per line');
    assert.equal(await pg.$eval('#em-series', (x) => x.value), e.series.name, 'the series');
    assert.ok(await pg.$eval('#em-cover-img', (i) => i.complete && i.naturalWidth === 600), 'the cover drawn');
    await pg.fill('#em-title', 'Southern Field Notes');
    await pg.click('#em-authors .em-author-row:nth-child(1) [data-action=down]');
    await until(pg, () => /Writer One moved to place 2 of 2\./.test(document.querySelector('#status').textContent), 'the move said');
    await pg.click('#em-author-add');
    await pg.fill('#em-authors .em-author-row:nth-child(3) input', 'Writer Five');
    await pg.fill('#em-subjects', 'Seasons');
    await pg.click('#em-cover-pick');
    await (await pk.next()).setFiles(D('new-cover.png'));
    await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
    const said = await pg.$eval('#em-cover-said', (x) => x.textContent);
    assert.ok(said.includes('New: new-cover.png, PNG, 500 × 750 pixels') && said.includes('put in as a new file next to the old JPEG picture') && said.includes('1 page shows the cover'), 'the new cover said: ' + said);
    assert.ok(/^4 details differ from the book: Title, Authors, Subjects, Cover picture\./.test(await pg.$eval('#em-ready', (x) => x.textContent)), 'the changes counted before Save: ' + await pg.$eval('#em-ready', (x) => x.textContent));
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), st);
    const [p, name] = await save(pg, 'full.epub');
    assert.equal(name, 'Southern Field Notes.epub', 'named after the title');
    const o = await outText(pg);
    filled(o, 'the result');
    for (const must of ['Southern Field Notes.epub: 4 details changed.', 'Read back from the saved file, all six checks below hold', 'not a check against the whole EPUB specification', 'Cover picture put in as a new file: 1.', 'Cover pages changed: 1 (1 picture links pointed at the new file).',
      'Other pictures that were marked as the cover, no longer marked: 1.', 'Details about a taken-out detail (sort names, roles), taken out with it: 2.', 'Last-modified time set to now'])
      assert.ok(o.includes(must), 'the result: missing ' + must + ' in ' + o.slice(0, 4000));
    const rows = await pg.$$eval('.em-table[data-result-preview="table"] tbody tr', (l) => l.map((r) => [...r.children].map((c) => c.textContent)));
    assert.deepEqual(rows.map((r) => r[0]), ['Title', 'Authors', 'Subjects', 'Cover picture', 'Last modified (set by this page)'], 'the table of changes: ' + JSON.stringify(rows));
    assert.deepEqual(rows[0].slice(1), [e.title, 'Southern Field Notes'], 'the title row');
    const j = judge(p, D('e01-full.epub'), D('new-cover.png'), { allow: ['EPUB/text/cover.xhtml'], title: 'Southern Field Notes', authors: ['Writer Two', 'Writer One', 'Writer Five'], subjects: ['Seasons'], cover_type: 'image/png', cover_items: 1, cover_refs: 1, broken_refs: 0, dangling_refines: 0, added: ['EPUB/images/cover.png'], modified_changed: true });
    assert.equal(j.status, 0, 'check.py on the page\'s file:\n' + j.stdout + j.stderr);
    const jj = JSON.parse(j.stdout);
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`full book: the form as read (authors in order, sort names said, ${e.counts.refines} details about details kept), title, an author moved (said) and added, a subject taken out, a PNG cover (shown first): the table of changes, six checks hold; check.py: ${jj.checks.same.checked} files with their compressed bytes, the package changed only in edited details, the cover page pointed at the new file; no request while working`);
  }
  { // refusals, each in a sentence; two books dropped at once; nothing changed; a bad language; the locked identifier; EPUB 2 series
    const [ctx, pg] = await open();
    const said = [];
    for (const f of refused) {
      await choose(pg, D(f));
      const t = await pg.$eval('#em-view', (x) => x.textContent);
      said.push(t);
      assert.ok(t.startsWith(`${f}: `) && !/\{\w+\}/.test(t), `${f}: said in a sentence: ` + t);
    }
    const byCode = Object.fromEntries(refused.map((f, k) => [EXP[f].refuse, said[k]]));
    assert.ok(/Protected \(DRM\): not opened\. This page does not remove DRM\./.test(byCode.drm) && /not in UTF-8 or UTF-16/.test(byCode['opf-encoding']) && /ZIP password/.test(byCode['zip-encrypted']) && /damaged or cut off/.test(byCode.damaged), 'the reasons: ' + said.join(' | '));
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    const two = [fs.readFileSync(D('e03-bare.epub')).toString('base64'), fs.readFileSync(D('e04-epub2-bare.epub')).toString('base64')];
    await pg.evaluate((b64) => { const dt = new DataTransfer(); b64.forEach((b, k) => dt.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], k ? 'second.epub' : 'first.epub', { type: 'application/epub+zip' }))); document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }, two);
    await ready(pg);
    assert.ok((await pg.$eval('#em-only-first', (x) => x.textContent)).includes('1 more book was chosen with it; only the first, first.epub, is opened.'), 'two books dropped: the first opened, said');
    const [c1, s1] = await start(pg);
    assert.ok(/\berr\b/.test(c1) && /Nothing changed, so no file was made\./.test(s1), 'nothing changed: ' + s1);
    assert.deepEqual(await links(pg), [], 'no file when nothing changed');
    await pg.fill('#em-language', 'english!');
    const [c2, s2] = await start(pg);
    assert.ok(/\berr\b/.test(c2) && /The language “english!” is not a language code/.test(s2), 'a bad language: ' + s2);
    await pg.fill('#em-language', 'en'); await pg.fill('#em-title', '');
    const [, s3] = await start(pg);
    assert.ok(/The title cannot be empty/.test(s3), 'an empty title: ' + s3);
    await choose(pg, D('e05-obfuscated.epub'));
    assert.equal(await pg.$eval('#em-identifier', (x) => x.readOnly), true, 'scrambled fonts: the identifier is locked');
    assert.ok((await optsText(pg)).includes('The identifier cannot be changed in this book: its fonts are obscured'), 'the lock said');
    await choose(pg, D('e04-epub2-bare.epub'));
    assert.equal(await pg.$eval('#em-series', (x) => x.disabled), true, 'EPUB 2 without a series: no series field');
    assert.ok((await optsText(pg)).includes('EPUB 2 has no element for a series'), 'why said');
    // a page's name in the ZIP written with backslashes (the same length, in both of its headers): said before and after saving
    { const from = Buffer.from('EPUB/c.xhtml'), to = Buffer.from('EPUB/c.xhtml'.replace(/\//g, '\\')), b = fs.readFileSync(D('e03-bare.epub')); let at = -1, changed = 0; while ((at = b.indexOf(from, at + 1)) >= 0) { to.copy(b, at); changed++; }
      assert.equal(changed, 2, 'the name stands in the local header and in the list of the ZIP');
      const p = path.join(tmp, 'bent.epub'), line = 'Files whose path in the ZIP starts with / or holds a backslash, saved without the / in front and with / for each backslash: 1.'; fs.writeFileSync(p, b);
      await choose(pg, p);
      assert.ok((await optsText(pg)).includes(line), 'a name with backslashes: said before saving');
      await pg.fill('#em-title', 'Bent Names');
      const [c4, s4] = await start(pg);
      assert.ok(/\bok\b/.test(c4) && (await pg.$eval('#output', (x) => x.textContent)).includes(line), 'and after saving: ' + s4); }
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    assert.ok(/Skipped, not an \.epub file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    await ctx.close();
    out.push(`${refused.length} refused books, each in a sentence; two dropped: the first opened, said; nothing changed: no file, said; a bad language and an empty title refused before saving; scrambled fonts: identifier locked, said; EPUB 2: no series field, said; other types skipped`);
  }
  { // a PNG cut off after its header: refused in words; a JPEG over a JPEG that a chapter also shows: counted before and
    // after; a PNG over a JPEG with no cover page found: said before and after; read-aloud audio said as not tested
    const [ctx, pg] = await open();
    await choose(pg, D('e11-overlay-names.epub'));
    assert.ok((await optsText(pg)).includes('Copied as they are, not tested in reading apps: read-aloud audio (media overlays).'), 'read-aloud audio said');
    await pg.setInputFiles('#em-cover-file', D('header-only.png'));
    await until(pg, () => /starts like a PNG picture, but your browser could not open it/.test(document.querySelector('#em-cover-said').textContent), 'a PNG cut off after its header refused');
    assert.equal(await pg.$('#em-cover-new-img'), null, 'the cut PNG not shown as the new cover');
    const [c0, s0] = await start(pg);
    assert.ok(/\berr\b/.test(c0) && /could not open it/.test(s0) && (await links(pg)).length === 0, 'Save with the cut PNG refused, no file: ' + s0);
    await pg.setInputFiles('#em-cover-file', D('new-cover.jpg')); await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
    const said = await pg.$eval('#em-cover-said', (x) => x.textContent);
    assert.ok(said.includes('2 other pages or style sheets name the same picture file; they will show the new picture too.'), 'the other users said before Save: ' + said);
    const [c1, s1] = await start(pg);
    assert.ok(/\bok\b/.test(c1), s1);
    assert.ok((await outText(pg)).includes('Other pages or style sheets that name the replaced picture file, now showing the new picture: 2.'), 'the other users said after Save');
    await choose(pg, D('e12-adobe-font.epub'));
    assert.equal(await pg.$eval('#em-identifier', (x) => x.readOnly), true, 'Adobe font method: the identifier is locked');
    assert.ok((await optsText(pg)).includes('its fonts are obscured with Adobe’s method, and this page has not confirmed whether that key comes from the identifier'), 'the Adobe lock said');
    await choose(pg, D('e06-prefixed.epub'));
    await pg.setInputFiles('#em-cover-file', D('new-cover.png')); await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
    const said6 = await pg.$eval('#em-cover-said', (x) => x.textContent);
    assert.ok(said6.includes('Pages found that show the cover: 0, so no page is pointed at the new picture.'), 'no cover page said before Save: ' + said6);
    const [c2, s2] = await start(pg);
    assert.ok(/\bok\b/.test(c2), s2);
    assert.ok((await outText(pg)).includes('Cover pages found: 0, so no page was pointed at the new picture'), 'no cover page said after Save');
    await ctx.close();
    out.push('a PNG cut off after its header refused before Save (the browser could not draw it), no file; a JPEG over a JPEG a chapter and a style sheet also show: 2 other users said before and after (the same name in another folder not counted); Adobe font method: identifier locked, said; a PNG with no cover page: said before and after; read-aloud audio said as not tested');
  }
  { // keyboard only: the picker, the title, a picture refused (not a picture), then a JPEG; Save; the download
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles(D('e02-epub2-svg.epub'));
    await ready(pg);
    await pg.focus('#em-title'); await pg.$eval('#em-title', (x) => x.setSelectionRange(x.value.length, x.value.length)); await pg.keyboard.type(' Again'); // (the caret at the end: End does not move it on macOS)
    await pg.focus('#em-cover-pick'); await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles(D('not-a-picture.jpg'));
    await until(pg, () => /not a picture this page can read/.test(document.querySelector('#em-cover-said').textContent), 'a file that is not a picture refused');
    await pg.focus('#em-cover-pick'); await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles(D('new-cover.jpg'));
    await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
    await pg.focus('#run'); await pg.keyboard.press('Enter');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const [p] = await save(pg, 'keys.epub');
    const j = judge(p, D('e02-epub2-svg.epub'), D('new-cover.jpg'), { allow: ['OEBPS/images/cover.jpeg', 'OEBPS/titlepage.xhtml'], title: `${EXP['e02-epub2-svg.epub'].title} Again`, cover_type: 'image/jpeg', svg: [['640', '960', '0 0 640 960']], added: [] });
    assert.equal(j.status, 0, 'check.py: EPUB 2, the JPEG in place, the SVG cover page given the new size:\n' + j.stdout + j.stderr);
    assert.ok((await outText(pg)).includes('Cover pages drawn in SVG given the new picture’s size: 1.'), 'the SVG size said');
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close();
    out.push('keyboard only: choose, the title, a file that is not a picture refused in words, a JPEG cover, Save, download; check.py: EPUB 2, the picture in place, the SVG cover page given the new size');
  }
  { // two public samples: a JPEG cover next to a PNG one; the scrambled-font book's title
    const [ctx, pg] = await open();
    const said = [];
    for (const [f, pic] of [['childrens-literature.epub', 'new-cover.jpg'], ['wasteland-woff-obf.epub', null]]) {
      await choose(pg, path.join(PUB, f));
      await pg.fill('#em-title', 'Edited Title');
      if (pic) { await pg.setInputFiles('#em-cover-file', D(pic)); await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown'); }
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const [p] = await save(pg, `pub-${f}`);
      const j = judge(p, path.join(PUB, f), pic ? D(pic) : null, { allow: [], title: 'Edited Title', broken_refs: 0, ...(pic ? {} : { changed: [] }) });
      // (the cover page of the first is found by the page: check.py is given what it changed, and counts the rest)
      if (pic) { const jj = JSON.parse(j.stdout); const again = judge(p, path.join(PUB, f), D(pic), { allow: jj.facts.changed, title: 'Edited Title', broken_refs: 0, cover_type: 'image/jpeg', cover_items: 1 }); assert.equal(again.status, 0, `${f}: check.py:\n` + again.stdout + again.stderr); assert.ok(jj.facts.changed.every((n) => /\.x?html?$/.test(n)), `${f}: only pages changed besides the package: ` + jj.facts.changed.join(' ')); said.push(`${f}: ${jj.facts.changed.length} cover page changed, a new JPEG file`); }
      else { assert.equal(j.status, 0, `${f}: check.py:\n` + j.stdout + j.stderr); said.push(`${f}: only the package written anew, fonts kept`); }
    }
    await ctx.close();
    out.push('public samples: ' + said.join('; '));
  }
  { // Stop while saving (tab slowed 4 times): nothing saved, said; Save again gives the file
    const [ctx, pg] = await open();
    await choose(pg, D('heavy/h-big.epub'));
    await pg.fill('#em-title', 'Long Book, Edited');
    const s = await ctx.newCDPSession(pg); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const stop = await WAIT.pressWhen(pg, '#em-stop', (re) => { const t = (document.querySelector('#em-progress') || {}).textContent || ''; const m = new RegExp(re).exec(t); return m && Number(m[1].replace(/,/g, '')) > 0 && Number(m[1].replace(/,/g, '')) < Number(m[2].replace(/,/g, '')); }, '^Saving: file ([\\d,]+) of ([\\d,]+)');
    await pg.click('#run');
    await stop.done();
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    await s.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    assert.ok(/Stopped; nothing was saved\./.test(await pg.$eval('#status', (e) => e.textContent)), 'Stop said: ' + await pg.$eval('#status', (e) => e.textContent));
    assert.deepEqual(await links(pg), [], 'no file after Stop');
    const [cls] = await start(pg);
    assert.ok(/\bok\b/.test(cls), 'Save after Stop');
    assert.equal((await links(pg)).length, 1, 'the file after a second Save');
    await ctx.close();
    out.push('Stop while saving 6,005 files (tab slowed 4 times): "Stopped; nothing was saved.", no file; Save again gives it');
  }
  { // axe light and dark with the form, a new cover and a result
    const [ctx, pg] = await open();
    await choose(pg, D('e01-full.epub'));
    await pg.fill('#em-title', 'Checked Title');
    await pg.setInputFiles('#em-cover-file', D('same-size.jpg')); await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with the form, a new cover and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with the form, a new cover and a result');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the form, and after the run
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('e01-full.epub'));
      await pg.setInputFiles('#em-cover-file', D('new-cover.png')); await until(pg, () => !!document.querySelector('#em-cover-new-img'), 'the new cover shown');
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the form`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the form, two covers and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Books with DRM are not opened. Only the package document, and the cover picture, its cover page and the NCX when those change, are written anew; the other files keep their compressed bytes. The saved file was not opened in a reading app by these tests.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['December 8, 2026', 'EPUBCheck 5.3.0', 'We did not open a saved book in Apple Books, Kindle, Kobo or any other reading app', 'not a check against the whole EPUB specification', 'does not remove DRM', '1,000 MB', '20,000', '16 MiB', 'Stop', 'nothing is saved', 'Save EPUB', 'Choose a new cover picture', 'Keep the current cover', 'Add author', 'Merge EPUB'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|best|guarantee[ds]?|safe|safely|perfect|clean|zero requests?|no requests?|verified|valid EPUB|works (in|on|with) (Kindle|Apple Books|Kobo))\b/i;
    const hits = (own.match(new RegExp(banned.source, 'gi')) || []);
    assert.deepEqual(hits, [], `${ID} page: claim not backed by the tests: ` + hits.join(', '));
    out.push('page: limit line, required facts (date, EPUBCheck, not opened in reading apps, limits, Stop, button names), no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { editChecks, editNodeChecks, samples };

if (require.main === module) { // alone: node tests/epub-edit-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await editChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('EDIT EPUB METADATA E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('EDIT EPUB METADATA E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
