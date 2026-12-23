// Browser checks for Webarchive Viewer, on the test files of research/webarchive-viewer/make_cases.py (made into a
// temporary folder: archives written by Python's plistlib and email package, byte-level hostile property lists, and the
// files WebKit, Chromium and textutil made, research/webarchive-viewer/samples/):
//   pages through the tool: text, pictures drawn, the frame's origin, frames of frames, quirks mode, a font of the archive,
//   EUC-KR with a CP949 letter; the files saved one by one and as a ZIP with the bytes the judge (judge.py) lists; the
//   saved HTML holds nothing that runs or loads, and lays out as the frame does; the text is what the frame shows; the pictures
//   on their own as a ZIP; hidden parts stay hidden; frames that were not saved are not offered; the attack page and the
//   pages of tests/hostile-seeds/webarchive-viewer.mjs (doors): nothing runs, nothing is fetched, nothing moves; links;
//   bad files each with a sentence and the next file opens; data saving; 1280/360/320 px light and dark with axe.
// Called from e2e.cjs (webarchiveChecks), or alone on a built site: node tests/webarchive-e2e.cjs [dist folder]
// WA_SHOTS=<folder> keeps screenshots of the page shown at 1280 and 360 px.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/webarchive-viewer');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-webarchive-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_cases.py'), dir], { stdio: 'ignore' });
  return dir;
}
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function webarchiveChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples();
  const judge = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'judge.py'), DEV], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  const cases = JSON.parse(fs.readFileSync(path.join(DEV, 'cases.json'), 'utf8'));
  const URL_ = `${base}/en/webarchive-viewer/`;
  const out = [];
  const push = out.push.bind(out); out.push = (...x) => { for (const l of x) console.log('  webarchive-viewer: ' + l); return push(...x); };
  const shots = process.env.WA_SHOTS;
  const axeSrc = fs.readFileSync(axeJs, 'utf8');
  const f = (n) => path.join(DEV, n);
  const open = async (opts = {}, { label = 'webarchive-viewer', init = null } = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts });
    await ctx.addInitScript(() => { if (window === top) { window.__msgs = []; addEventListener('message', (e) => window.__msgs.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data).slice(0, 200))); } });
    if (init) await ctx.addInitScript(init);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${label}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
    pg.on('dialog', (d) => { errors.push(`${label}: a dialog opened: ${d.message()}`); d.dismiss().catch(() => {}); });
    const reqs = [];
    ctx.on('request', (r) => { reqs.push(r.url()); const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data|about):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    return [ctx, pg, reqs];
  };
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('webarchive-viewer: ', 30000); // tests/wait.cjs
  const openFile = async (pg, file) => { await pg.setInputFiles('#file', file); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const shown = (pg) => until(pg, () => !!document.querySelector('.wa-frame:not([hidden])[data-shown="1"]'), 'the frame');
  const frame = async (pg) => { await shown(pg); return (await pg.$('.wa-frame:not([hidden])')).contentFrame(); };
  const frameText = async (pg) => (await frame(pg)).evaluate(() => document.body.innerText);
  // pictures drawn in the frame: <img> with a picture (src or CSS content) and a box, and CSS backgrounds
  const drawn = async (pg) => (await frame(pg)).evaluate(() => { let n = 0; for (const e of document.querySelectorAll('body *')) { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); if (!r.width || !r.height) continue; if (e.tagName === 'IMG' && ((e.complete && e.naturalWidth) || /^url\(/.test(cs.content))) n++; if (/url\(/.test(cs.backgroundImage)) n++; } return n; });
  let readers = null;
  const reader = async () => readers || (readers = await (async () => { const { openArchive } = await import(path.join(ROOT, 'src/webarchive/read.js')); const { makePage } = await import(path.join(ROOT, 'src/webarchive/page.js')); return { page: (b) => makePage(openArchive(new Uint8Array(b)), 0) }; })());
  // Save text gets its address when the frame has sent the text of the page
  const textReady = (pg) => until(pg, () => !!document.querySelector('#wa-text[href]'), 'the text of the page');
  const savedFile = async (pg, end) => { await textReady(pg); return pg.evaluate(async (x) => { const a = [...document.querySelectorAll('#wa-page a.dl')].find((e) => e.getAttribute('download').endsWith(x)); return [a.getAttribute('download'), await (await fetch(a.href)).text()]; }, end); };
  const notes = (pg) => pg.$$eval('#wa-notes li', (l) => l.map((x) => x.dataset.note));

  { // pages through the tool
    const [ctx, pg, reqs] = await open();
    const want = {
      'p01-basic.webarchive': { text: ['Title', 'Text'], pictures: 2 }, 'p02-basic-xml.webarchive': { text: ['Title'], pictures: 2 },
      'p04-euc-kr.webarchive': { text: ['한글 시험 문장입니다. 똠방각하'] }, 'p05-meta-charset.webarchive': { text: ['表示の確認'] },
      's01-article.webarchive': { text: ['Field notes from the coast', 'Tide tables'], pictures: 5 }, 's01-article.mht': { text: ['Field notes from the coast'], pictures: 5 },
      's02-import-font.webarchive': { text: ['Shelf list'], pictures: 6, font: true }, 's04-table.webarchive': { text: ['My Home Page', 'Best viewed'], quirks: true },
      's05-script-made.webarchive': { text: ['Row 5: built by a script'] }, 's06-pictures.webarchive': { text: ['Pictures of several kinds'], notes: ['waNoteMissing', 'waNoteVector', 'waNoteSvg'] },
      's07-shift-jis.mht': { text: ['今週のお知らせ'] }, 's08-euc-kr.webarchive': { text: ['이번 주 공지'] }, 's09-canvas.webarchive': { text: ['Monthly chart'], notes: ['waNoteScriptMade'] },
      'p16-hidden.webarchive': { text: Array.from({ length: 24 }, (_, i) => `SHOWN-${i + 1}`), not: /HIDDEN/ }, 'p17-data-uri.webarchive': { text: ['DATA'], pictures: 4, font: true, notes: ['waNoteKinds', 'waNoteVector'] },
      'p22-elements.webarchive': { text: ['W-chosen', 'W-input', 'W-legend2', 'W-textarea <b>', '(a+b)/2=x^2', 'W-dialog', 'W-fallback', 'W-my-card.x'], not: /NOT-/, notes: ['waNoteForms', 'waNoteEmbeds', 'waNoteFormulas'] },
      'p23-sprite.webarchive': { text: [], pictures: 5, notes: ['waNoteSvg', 'waNoteSvgMissing'] }, 'p24-old-body.webarchive': { text: ['SHOWN-2 1 < 2'], quirks: true, body: { backgroundColor: 'rgb(255, 255, 204)', color: 'rgb(0, 0, 128)', margin: '5px' } },
      'p25-ends.webarchive': { text: Array.from({ length: 16 }, (_, i) => `SHOWN-${i + 1}`), not: /NOT-/, notes: ['waNoteSvg', 'waNoteEmbeds', 'waNoteFramesMissing', 'waNoteMissing'] }, 'p26-frameset.webarchive': { text: ['Frame 1: https://example.test/dir/n/f.html', 'Frame not saved in this file: https://example.test/dir/n/gone.html'], not: /NOT-/, notes: ['waNoteFrames', 'waNoteFramesMissing'] },
      'm03-relative.mht': { text: ['SHOWN'], pictures: 2 }, 'm04-relative-page.mht': { text: ['SHOWN'], pictures: 2 },
      'm02-start-param.mht': { text: ['MHT page'], pictures: 2 }, 't01-textutil.webarchive': { text: ['Hello'], pictures: 1 },
    };
    for (const [file, w] of Object.entries(want)) {
      reqs.length = 0;
      const [cls, st] = await openFile(pg, f(file));
      assert.ok(/\bok\b/.test(cls), `${file}: ${st}`);
      const t = await frameText(pg);
      for (const x of w.text) assert.ok(t.includes(x), `${file}: "${x}" in the frame: ${JSON.stringify(t.slice(0, 300))}`);
      if (w.not) assert.ok(!w.not.test(t), `${file}: what the page hides stays hidden: ${JSON.stringify(t.slice(0, 300))}`);
      if (w.body) assert.deepEqual(await (await frame(pg)).evaluate((k) => { const cs = getComputedStyle(document.body); return Object.fromEntries(k.map((x) => [x, cs[x]])); }, Object.keys(w.body)), w.body, `${file}: the colours and margin of <body>`);
      if (w.pictures != null) assert.equal(await drawn(pg), w.pictures, `${file}: pictures drawn`);
      const fr = await frame(pg);
      const inside = await fr.evaluate(() => ({ origin, scripts: document.querySelectorAll('script').length, left: document.querySelectorAll('[data-tg-style]').length, quirks: document.adoptedStyleSheets.some((x) => /font-size: initial/.test([...x.cssRules].map((r) => r.cssText).join(''))), fonts: [...document.fonts].filter((x) => x.status === 'loaded').length }));
      assert.equal(inside.origin, 'null', `${file}: frame origin`); assert.equal(inside.scripts, 0, `${file}: no script in the frame`); assert.equal(inside.left, 0, `${file}: every style attribute is put on`);
      // quirks mode as the reader in Node decides it from the page's DOCTYPE (src/webarchive/page.js quirks)
      const q = (await reader()).page(fs.readFileSync(f(file))).quirks;
      if (w.quirks) assert.ok(q, `${file}: a page without a DOCTYPE`);
      assert.equal(inside.quirks, q, `${file}: the quirks-mode rules only for a page without a DOCTYPE`);
      if (w.font) assert.equal(inside.fonts, 1, `${file}: the archive's font is used`);
      for (const k of w.notes || []) assert.ok((await notes(pg)).includes(k), `${file}: note ${k} (${(await notes(pg)).join(', ')})`);
      const listed = await pg.$$eval('#wa-file-list .wa-file-name', (l) => l.length);
      assert.equal(listed, judge[file].files.length, `${file}: every file listed`);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/(assets|vendor)\//.test(new URL(u).pathname)), [], `${file}: requests while working`);
    }
    // HTML in a drawing (p25): its words and its picture are drawn (the picture of the archive there is red), and the hidden frame has no box to see
    await openFile(pg, f('p25-ends.webarchive'));
    const red = await (await frame(pg)).evaluate(async () => {
      let n = 0;
      for (const e of document.querySelectorAll('.wa-e-svg')) {
        const u = /url\("(data:image\/svg\+xml;base64,[^"]+)"\)/.exec(getComputedStyle(e).content); if (!u || !atob(u[1].split(',')[1]).includes('<img src="data:image/png')) continue;
        const i = new Image(); i.src = u[1]; await i.decode();
        const c = document.createElement('canvas'); c.width = c.height = 60; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
        const d = g.getImageData(0, 0, 60, 60).data; for (let k = 0; k < d.length; k += 4) if (d[k] === 220 && d[k + 1] === 30 && d[k + 2] === 30) n++; // (the words there are red too, another red)
      }
      return n;
    });
    assert.ok(red > 4, `p25: the picture in the HTML of a drawing is drawn (${red} red pixels)`);
    assert.deepEqual(await (await frame(pg)).evaluate(() => [...document.querySelectorAll('.wa-box')].map((e) => e.getClientRects().length > 0)), [false], 'p25: a frame the page hid has no box to see');
    // style attributes of <html> and <body>: what the frame computes is what the browser computes for the page itself
    const { webarchive } = await import(path.join(__dirname, 'hostile-seeds/webarchive-viewer.mjs'));
    const rootsHtml = '<!DOCTYPE html><html style="font-size:20px;background-color:#eef"><head><title>Roots</title><style>body{color:#111;margin:3px}</style></head><body style="background:#123456;color:#fedcba;padding:7px" class="z"><p style="color:#0a0">SHOWN</p><p>two</p></body></html>';
    const roots = path.join(DEV, 'roots.webarchive'); fs.writeFileSync(roots, webarchive(new TextEncoder().encode(rootsHtml)));
    await openFile(pg, roots);
    const values = () => [document.documentElement, document.body, ...document.querySelectorAll('p')].map((e) => { const cs = getComputedStyle(e); return [e.localName, cs.color, cs.backgroundColor, cs.fontSize, cs.padding, cs.margin].join(' '); });
    const plain = await ctx.newPage(); await plain.setContent(rootsHtml);
    const wantRoots = await plain.evaluate(values); await plain.close();
    assert.ok(wantRoots[1].includes('rgb(254, 220, 186) rgb(18, 52, 86) 20px 7px 3px'), 'roots: the page itself: ' + wantRoots[1]);
    assert.deepEqual(await (await frame(pg)).evaluate(values), wantRoots, 'the styles of <html> and <body> in the frame as in the page itself');
    // frames: the page shows boxes; Show opens a frame of a frame with its picture
    await openFile(pg, f('p03-frames.webarchive'));
    assert.ok((await frameText(pg)).includes('Frame 1: https://example.test/dir/f/inner.html'), 'p03: the box of frame 1');
    assert.deepEqual(await pg.$$eval('#wa-frame-pick option', (l) => l.map((o) => o.textContent)), ['The saved page', 'Frame 1: inner', 'Frame 2: deep'], 'p03: Show lists the frames');
    await pg.selectOption('#wa-frame-pick', '2');
    await until(pg, () => /Frame 2 is shown/.test(document.getElementById('status').textContent), 'frame 2');
    assert.ok((await frameText(pg)).includes('deep frame') && (await drawn(pg)) === 1, 'p03: frame 2 with its picture');
    // Save text on a frame: that frame's text
    assert.deepEqual((await savedFile(pg, '.txt'))[1].trim(), 'deep frame', 'p03: the text of the frame chosen under Show');
    // frames that were not saved: said, with no Show to choose from; the title in windows-1252 with its references
    await openFile(pg, f('p18-frames-missing.webarchive')); await shown(pg);
    assert.equal(await pg.$('#wa-frame-pick'), null, 'p18: no Show for one page');
    const t18 = await frameText(pg), n18 = await notes(pg);
    assert.ok(t18.includes('Frame not saved in this file: https://ads.example/x') && t18.includes('Frame not saved in this file: (it has no address)') && !/Show/.test(t18), 'p18: ' + t18);
    assert.ok(n18.includes('waNoteFramesMissing') && !n18.includes('waNoteFrames'), 'p18: notes ' + n18);
    assert.ok(!/under Show/.test(await pg.$eval('#wa-notes', (e) => e.textContent)), 'p18: no sentence about Show');
    assert.equal((await savedFile(pg, '.txt'))[1].trim(), 'SHOWN', 'p18: the words in the boxes are not in the text');
    await openFile(pg, f('p19-frames-both.webarchive'));
    const h19 = (await savedFile(pg, '.html'))[1];
    assert.ok(/Frame 1: https:\/\/example\.test\/dir\/n\/f\.html\. It is not in this copy\./.test(h19) && !/under Show/.test(h19), 'p19: the saved HTML does not speak of Show');
    // an SVG file among the pictures: a word beside the ZIP of the pictures
    await openFile(pg, f('s06-pictures.webarchive'));
    assert.match(await pg.$eval('#wa-pics-risk', (e) => e.textContent), /^1 of the pictures is an SVG file: /, 's06: the SVG file is said beside the ZIP');
    await openFile(pg, f('p20-title-1252.webarchive'));
    assert.equal(await pg.$eval('#wa-title', (e) => e.textContent), 'Caf\u00e9 \u2014 it\u2019s \u201cok\u201d 2.0', 'p20: the title');
    assert.equal((await savedFile(pg, '.html'))[0], 'Caf\u00e9 \u2014 it\u2019s \u201cok\u201d 2.0.html', 'p20: the name of the saved file');
    await ctx.close();
    out.push(`${Object.keys(want).length + 1} archives (WebKit, Chromium, textutil, plistlib, Python email) through the page: their text, pictures drawn, the quirks-mode style rules for a page without a DOCTYPE, the archive's font loaded, a CP949 letter (똠) as EUC-KR, every file listed, frames of frames under Show, frames that were not saved said and not offered, hidden parts of 28 kinds not shown, titles in their character set; frame origin null, no script in it, 0 requests while working`);
  }

  { // saving: one file, the ZIP, the HTML and the text
    const [ctx, pg] = await open();
    await openFile(pg, f('s01-article.webarchive'));
    await pg.click('#wa-files > summary');
    const j = judge['s01-article.webarchive'].files;
    const one = j.findIndex((x) => x.url.endsWith('photo.jpg'));
    const [d1] = await Promise.all([pg.waitForEvent('download'), pg.click(`button[data-file="${one}"]`)]);
    assert.equal(d1.suggestedFilename(), 'photo.jpg');
    assert.equal(sha(fs.readFileSync(await d1.path())), j[one].sha256, 'one file saved as stored');
    const [dz] = await Promise.all([pg.waitForEvent('download'), pg.click('#wa-zip')]);
    const zp = path.join(DEV, 'saved.zip'); await dz.saveAs(zp);
    // the ZIP read by Python's zipfile (CRC checked by testzip), every entry against the judge
    const z = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,hashlib,json,sys\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps([[i.filename,hashlib.sha256(z.read(i)).hexdigest()] for i in z.infolist()]))', zp], { encoding: 'utf8' }));
    assert.deepEqual(z.map((x) => x[1]), j.map((x) => x.sha256), 'ZIP: every file as stored, in order');
    assert.deepEqual(z.map((x) => x[0]), ['index.html', 'site.css', 'bullet.png', 'hero.png', 'photo.jpg'], 'ZIP: names from the addresses');
    // the pictures on their own
    assert.equal(await pg.$eval('#wa-pics', (e) => e.textContent), 'Download the 3 pictures (ZIP)');
    assert.equal(await pg.$('#wa-pics-risk'), null, 'no word about SVG files where there is none');
    const [dp] = await Promise.all([pg.waitForEvent('download'), pg.click('#wa-pics')]);
    assert.equal(dp.suggestedFilename(), 's01-article-pictures.zip');
    const zq = path.join(DEV, 'pictures.zip'); await dp.saveAs(zq);
    const q = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,hashlib,json,sys\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps([[i.filename,hashlib.sha256(z.read(i)).hexdigest()] for i in z.infolist()]))', zq], { encoding: 'utf8' }));
    assert.deepEqual(q, ['bullet.png', 'hero.png', 'photo.jpg'].map((x) => [x, j.find((y) => y.url.endsWith(x)).sha256]), 'ZIP of the pictures: those three, as stored');
    await textReady(pg);
    const saved = await pg.evaluate(async () => { const a = [...document.querySelectorAll('#wa-page a.dl')]; return Promise.all(a.map(async (x) => [x.getAttribute('download'), await (await fetch(x.href)).text()])); });
    const html = saved.find((x) => x[0].endsWith('.html'))[1], text = saved.find((x) => x[0].endsWith('.txt'))[1];
    assert.ok(saved[0][0] === 'Field notes.html' && saved[1][0] === 'Field notes.txt', 'saved names from the title: ' + saved.map((x) => x[0]));
    const tags = (html.match(/<[^>]*>/g) || []).join('\n');
    assert.ok(!/<script|\son\w+\s*=|javascript:|<iframe|<form|<object|\ssrc="https?:|url\(\s*["']?https?:|@import/i.test(tags) && html.includes("default-src 'none'") && /data:image\/png;base64/.test(html), 'the saved HTML: pictures inside, nothing that runs or loads');
    assert.ok(text.includes('Tide tables change every day'), 'the saved text');
    assert.equal(text.trim(), (await frameText(pg)).trim(), 'the saved text is what the frame shows');
    // the notes go into the saved HTML too (it is shared without the page)
    await openFile(pg, f('s06-pictures.webarchive'));
    const saved6 = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#wa-page a.dl')].find((x) => /\.html$/.test(x.getAttribute('download'))).href)).text());
    assert.ok(saved6.includes('What this copy does not show as the page did') && saved6.includes('Not saved in this file'), 'the saved HTML carries the notes');
    // the saved HTML opened by itself lays out as the frame does: every element's box, colour, font size and display
    const laid = () => { document.querySelector('body > details[style^="font:14px"]')?.remove(); return [...document.querySelectorAll('html, body, body *')].filter((e) => e.localName !== 'style').map((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return [e.localName, Math.round(r.width), Math.round(r.height), cs.display, cs.color, cs.backgroundColor, cs.fontSize, cs.fontFamily, cs.fontWeight].join(' '); }); };
    const copies = ['s01-article.webarchive', 's04-table.webarchive', 'p16-hidden.webarchive', 'p17-data-uri.webarchive', 'p22-elements.webarchive', 'p24-old-body.webarchive', 'p25-ends.webarchive'];
    for (const name of copies) {
      await openFile(pg, f(name)); const fr = await frame(pg);
      const [w, h] = await fr.evaluate(() => [innerWidth, innerHeight]);
      const file = path.join(DEV, 'copy.html'); fs.writeFileSync(file, (await savedFile(pg, '.html'))[1]);
      const p2 = await ctx.newPage(); await p2.setViewportSize({ width: w, height: h }); await p2.goto('file://' + file);
      const a = await fr.evaluate(laid), b = await p2.evaluate(laid), k = a.findIndex((x, i) => x !== b[i]);
      assert.ok(a.length === b.length && k === -1, `${name}: the saved HTML as in the frame (${a.length} and ${b.length} elements); first difference ${k}: ${a[k]} / ${b[k]}`);
      await p2.close();
    }
    await ctx.close();
    out.push(`the saved HTML of ${copies.length} pages (hidden parts, form fields, no DOCTYPE, a font and pictures written in the page), opened by itself, has every element in the size, colour, font and display it has in the frame`);
    out.push(`saving: one picture and the ZIP of ${z.length} files with the SHA-256 Python lists (ZIP read by Python's zipfile, CRC checked), names from the addresses; the pictures alone as a ZIP; the saved HTML holds its pictures, the notes and nothing that runs or loads; the text is what the frame shows`);
  }

  { // the attack page: nothing runs, nothing is fetched, nothing moves; links
    const [ctx, pg, reqs] = await open();
    const navs = []; pg.on('framenavigated', (x) => navs.push(x.url()));
    const [cls, st] = await openFile(pg, f('p07-attack.webarchive'));
    assert.ok(/\bok\b/.test(cls), st);
    const fr = await frame(pg);
    await pg.waitForTimeout(500);
    const inside = await fr.evaluate(() => ({ scripts: document.querySelectorAll('script').length, handlers: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((x) => /^on/i.test(x.name))).length, bad: document.querySelectorAll('iframe, object, embed, form, svg, base, meta[http-equiv], link, video, input, button').length, js: document.querySelectorAll('[href^="javascript:" i]').length, fixed: [...document.querySelectorAll('body *')].filter((e) => ['fixed', 'sticky'].includes(getComputedStyle(e).position)).length, origin }));
    assert.deepEqual(inside, { scripts: 0, handlers: 0, bad: 0, js: 0, fixed: 0, origin: 'null' }, 'attack: in the frame ' + JSON.stringify(inside));
    for (const k of ['waNoteScripts', 'waNoteOutside', 'waNoteForms', 'waNoteRefresh', 'waNoteFramesMissing']) assert.ok((await notes(pg)).includes(k), `attack: note ${k}`);
    const link = await fr.$('a[href="https://outside.test/page"]');
    await link.click();
    await until(pg, () => /That link goes to https:\/\/outside\.test\/page\./.test(document.getElementById('wa-link')?.textContent || ''), 'the link sentence');
    await link.click({ button: 'middle' }); await link.click({ modifiers: ['Meta'] });
    await fr.click('a[href="#mail-top"]').catch(() => fr.click('a[href^="#"]'));
    await pg.waitForTimeout(400);
    assert.equal(fr.url(), 'about:srcdoc', 'attack: the frame did not move'); assert.equal(pg.url(), URL_, 'attack: the page did not move');
    assert.equal(ctx.pages().length, 1, 'attack: no new tab');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'attack: no request to another host');
    assert.deepEqual((await pg.evaluate(() => window.__msgs)).filter((m) => /svg-script/.test(m)), [], 'attack: the SVG script did not run');
    assert.deepEqual(navs.filter((u) => u !== 'about:srcdoc' && u !== URL_), [], 'no navigation: ' + navs.join(' '));
    // messages from elsewhere are ignored
    await pg.evaluate(() => { window.postMessage({ link: 'https://example.com/forged' }, '*'); window.postMessage({ shown: true, height: 5000 }, '*'); });
    await pg.waitForTimeout(300);
    assert.ok(!/forged/.test(await pg.$eval('#wa-link', (e) => e.textContent)), 'a message from the page itself is not taken for the frame');
    assert.notEqual(await pg.$eval('.wa-frame:not([hidden])', (x) => x.style.height), '5000px', 'a forged height is ignored');
    await ctx.close();
    out.push('attack page (script, handlers, javascript: link, form, frame, refresh, base, outside CSS and @import, covering element, SVG with a script, inline SVG with handlers): 0 scripts ran, 0 dialogs, 0 requests to other hosts, 0 navigations or new tabs (left, middle and Cmd click), frame origin null, its notes; forged messages ignored');
  }

  { // pages that try each way their own text goes into the frame (tests/hostile-seeds/webarchive-viewer.mjs)
    const { doors, webarchive } = await import(path.join(__dirname, 'hostile-seeds/webarchive-viewer.mjs'));
    const [ctx, pg, reqs] = await open({}, { label: 'webarchive-viewer doors' });
    const navs = []; pg.on('framenavigated', (x) => navs.push(x.url()));
    for (const [name, html] of Object.entries(doors)) {
      const file = path.join(DEV, 'door.webarchive'); fs.writeFileSync(file, webarchive(new TextEncoder().encode(html)));
      const [cls, st] = await openFile(pg, file); assert.ok(/\bok\b/.test(cls), `door ${name}: ${st}`);
      const fr = await frame(pg); await textReady(pg);
      const inside = await fr.evaluate(() => ({ scripts: document.querySelectorAll('script').length, handlers: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((x) => /^on/i.test(x.name))).length, bad: document.querySelectorAll('iframe, object, embed, form, svg, math, base, meta, link, video, audio, input, button, template').length, js: document.querySelectorAll('[href^="javascript:" i]').length, fixed: [...document.querySelectorAll('*')].filter((e) => ['fixed', 'sticky'].includes(getComputedStyle(e).position)).length, origin }));
      assert.deepEqual(inside, { scripts: 0, handlers: 0, bad: 0, js: 0, fixed: 0, origin: 'null' }, `door ${name}: in the frame ${JSON.stringify(inside)}`);
      // the saved copy too, opened by itself with scripts allowed
      const copy = path.join(DEV, 'door.html'); fs.writeFileSync(copy, (await savedFile(pg, '.html'))[1]);
      const p2 = await ctx.newPage(); await p2.goto('file://' + copy);
      await p2.waitForLoadState('load');
      assert.deepEqual(await p2.evaluate(() => window.__msgs.filter((m) => m === 'door')), [], `door ${name}: nothing ran in the saved copy`);
      assert.deepEqual(await p2.evaluate(() => [document.scripts.length, document.querySelectorAll('iframe, object, embed, form, svg, base, link, video, audio, input').length, document.querySelectorAll('meta').length]), [0, 0, 2], `door ${name}: the saved copy`);
      await p2.close();
    }
    assert.deepEqual((await pg.evaluate(() => window.__msgs)).filter((m) => m === 'door'), [], 'doors: nothing ran');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'doors: no request to another host');
    assert.deepEqual(navs.filter((u) => u !== 'about:srcdoc' && u !== URL_), [], 'doors: no navigation: ' + navs.join(' '));
    await ctx.close();
    out.push(`${Object.keys(doors).length} pages that try each way their own text goes into the frame, and their saved copies: 0 scripts ran, 0 requests to other hosts, 0 navigations, nothing laid over the page`);
  }

  { // bad files: each with its sentence, and the next file opens in the same tab
    const [ctx, pg] = await open();
    const bad = cases.filter((c) => c.error);
    const said = [];
    for (const c of bad) {
      const [cls, st] = await openFile(pg, f(c.file));
      assert.ok(/\berr\b/.test(cls) && st.includes(c.file) || c.error === 'empty' && st.includes(c.file), `${c.file}: ${st}`);
      const [c2, s2] = await openFile(pg, f('p01-basic.webarchive'));
      assert.ok(/\bok\b/.test(c2), `after ${c.file}: ${s2}`);
      said.push(c.file.replace(/\..*$/, ''));
    }
    await ctx.close();
    // the reader does not load: a sentence, and a fresh reader for the next press
    const [ctx2, pg2] = await open({}, { label: 'webarchive-viewer reader blocked', init: () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); } });
    await ctx2.route(/webarchive-worker/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'throw new Error("broken reader")' }));
    const errs = errors.length;
    const [, st] = await openFile(pg2, f('p01-basic.webarchive'));
    assert.ok(/The reader of this page could not be downloaded|The reader stopped unexpectedly/.test(st), 'reader broken: ' + st);
    errors.splice(errs);
    await ctx2.unroute(/webarchive-worker/);
    const [c3, s3] = await openFile(pg2, f('p01-basic.webarchive'));
    assert.ok(/\bok\b/.test(c3), 'a fresh reader after a broken one: ' + s3);
    await ctx2.close();
    out.push(`bad files: ${said.join(', ')}; each with its sentence and the next file opened in the same tab; a reader that fails to load gives a sentence and the next press loads a fresh one`);
  }

  { // review 2026-12-03: the saved HTML with hostile font names, the same bytes saved once, and the heavy-file rules:
    // (1) the tab answers while the worker reads (2) progress as counted values (3) Stop during reading and during the ZIP
    // (4) a file over a limit gets a sentence with the limit and the next file opens
    const [ctx, pg] = await open();
    await openFile(pg, f('p15-font-names.webarchive'));
    const saved15 = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#wa-page a.dl')].find((x) => /\.html$/.test(x.getAttribute('download'))).href)).text());
    const css15 = (saved15.match(/<style>[\s\S]*?<\/style>/g) || []).join('');
    assert.ok(!/position\s*:\s*fixed/i.test(saved15) && !/\.ov\s*\{/.test(css15) && (css15.match(/@font-face/g) || []).length === 50, `p15: the saved HTML has 50 font rules and no rule from a name (${(css15.match(/@font-face/g) || []).length})`);
    assert.ok((await notes(pg)).includes('waNoteFontsBadName'), 'p15: the refused names are said');
    // the 100 KB picture named 1,000 times: the ZIP holds it once
    await openFile(pg, f('p14-shared-data.webarchive'));
    await pg.click('#wa-files > summary');
    const [dz] = await Promise.all([pg.waitForEvent('download'), pg.click('#wa-zip')]);
    const zp = path.join(DEV, 'shared.zip'); await dz.saveAs(zp);
    const zsize = fs.statSync(zp).size, fsize = fs.statSync(f('p14-shared-data.webarchive')).size;
    assert.ok(zsize < fsize, `p14: ZIP ${zsize} B for a ${fsize} B file`);
    await until(pg, () => /very same bytes/.test(document.getElementById('status').textContent), 'the ZIP sentence names the same bytes');
    // (2) progress: the status line says how far, in counted values, before the result
    await pg.evaluate(() => { window.__st = []; new MutationObserver(() => window.__st.push(document.getElementById('status').textContent)).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true }); });
    // (1) the page's own timer keeps running while the worker reads 20,001 entries (h08), and (4) the limit sentence
    await pg.evaluate(() => { window.__ticks = 0; window.__tick = setInterval(() => { window.__ticks++; }, 50); });
    const [c8, s8] = await openFile(pg, f('h08-too-many.webarchive'));
    const gaps = await pg.evaluate(() => { clearInterval(window.__tick); return { n: window.__ticks }; });
    assert.ok(/\berr\b/.test(c8) && s8.includes('more files than') && s8.includes('(20,000)'), 'h08: the limit with what is over it and its value: ' + s8);
    const seen = await pg.evaluate(() => window.__st);
    assert.ok(seen.some((x) => /Reading h08-too-many\.webarchive: [\d.,]+ (B|KB|MB) of [\d.,]+ (B|KB|MB)/.test(x)), 'progress in bytes: ' + seen.slice(0, 5).join(' | '));
    assert.ok(gaps.n > 0, `the page's timer ran while reading (${gaps.n} ticks)`);
    const [c9, s9] = await openFile(pg, f('h09-mht-parts.mht'));
    assert.ok(/\berr\b/.test(c9) && /more than [\d,]+ parts/.test(s9), 'h09: the part limit with its value: ' + s9);
    const [c10] = await openFile(pg, f('p01-basic.webarchive'));
    assert.ok(/\bok\b/.test(c10), 'the next file opens after the limits');
    await ctx.close();
    // (3) Stop while the reader is still on its way (held), then the next file; and Stop while the ZIP is written
    const [ctx2, pg2] = await open({}, { label: 'webarchive-viewer stop', init: () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); } });
    let release; const held = new Promise((r) => { release = r; });
    await ctx2.route(/webarchive-worker/, async (r) => { await held; r.continue(); });
    await pg2.setInputFiles('#file', f('p01-basic.webarchive')); await pg2.click('#run');
    await pg2.waitForSelector('#wa-stop'); await pg2.click('#wa-stop');
    await pg2.waitForSelector('#status.err', { timeout: 30000 });
    assert.ok(/Stopped: p01-basic\.webarchive was not finished/.test(await pg2.$eval('#status', (e) => e.textContent)), 'Stop while reading');
    release(); await ctx2.unroute(/webarchive-worker/);
    const [cs] = await openFile(pg2, f('s01-article.webarchive'));
    assert.ok(/\bok\b/.test(cs), 'the next file opens after Stop');
    let releaseZip; const heldZip = new Promise((r) => { releaseZip = r; });
    await ctx2.route(/fflate/, async (r) => { await heldZip; r.continue(); });
    await pg2.click('#wa-zip');
    await pg2.waitForSelector('#wa-stop'); await pg2.click('#wa-stop');
    releaseZip();
    await until(pg2, () => /Stopped/.test(document.getElementById('status').textContent), 'Stop while the ZIP is written');
    await ctx2.unroute(/fflate/);
    const [dz2] = await Promise.all([pg2.waitForEvent('download'), pg2.click('#wa-zip')]);
    assert.ok(/\.zip$/.test(dz2.suggestedFilename()), 'a ZIP after a stopped one');
    await ctx2.close();
    out.push(`review 2026-12-03: hostile font names (form feed, NUL, U+2028, backtick, */) left out of the saved HTML's 50 font rules; one 100 KB picture named 1,000 times gives a ${zsize} B ZIP from a ${fsize} B file; heavy files: the page's timer ran while 20,001 entries were read (${gaps.n} ticks), progress in bytes, the limits with their values (20,000 files; MIME parts), Stop while reading and while the ZIP is written, then the next file`);
  }

  { // a long page goes into the frame in pieces (src/webarchive-frame.js pour): counted on the status line, the same page as
    // in one go, and Stop ends it. 60,000 elements in blocks, a table, elements 300 deep with words after each, one long text
    const { webarchive } = await import(path.join(__dirname, 'hostile-seeds/webarchive-viewer.mjs'));
    const deep = Array.from({ length: 300 }, (_, i) => `<div id="d${i}">in ${i} `).join('') + Array.from({ length: 300 }, (_, i) => `</div>after ${299 - i} <b>b${299 - i}</b>`).join('');
    const body = Array.from({ length: 14000 }, (_, i) => `<div class="k"><p id="p${i}">${'word '.repeat(12)}<b>${i}</b> end ${i}</p></div>`).join('')
      + `${deep}<table><tbody>${Array.from({ length: 4000 }, (_, i) => `<tr><td>${i}</td><td>cell</td><td style="color:#0a0">${i * 7}</td></tr>`).join('')}</tbody></table><p>${'long text '.repeat(200000)}</p><p id="last">THE END</p>`;
    const file = path.join(DEV, 'long.webarchive');
    fs.writeFileSync(file, webarchive(new TextEncoder().encode(`<!DOCTYPE html><html><head><title>Long</title><style>.k{margin:4px}</style></head><body>${body}</body></html>`)));
    const [ctx, pg] = await open();
    const watch = () => pg.evaluate(() => { window.__st = []; new MutationObserver(() => window.__st.push(document.getElementById('status').textContent)).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true }); });
    await watch();
    const [cls, st] = await openFile(pg, file); assert.ok(/\bok\b/.test(cls), 'long page: ' + st);
    const counts = [...new Set(await pg.evaluate(() => window.__st))].map((x) => /^Drawing the page: ([\d,]+) of its ([\d,]+) elements so far/.exec(x)).filter(Boolean).map((m) => [m[1], m[2]].map((x) => Number(x.replace(/,/g, ''))));
    assert.ok(counts.length >= 3 && counts.every(([n, all], i) => n <= all && all === counts[0][1] && (!i || n > counts[i - 1][0])), 'long page: the status line counts on while it is drawn: ' + JSON.stringify(counts.slice(0, 8)));
    const page = (await reader()).page(fs.readFileSync(file));
    const same = await (await frame(pg)).evaluate((html) => { const whole = new DOMParser().parseFromString(html, 'text/html'), mine = document.body.cloneNode(true), green = [...document.querySelectorAll('td')].filter((e) => e.style.color === 'rgb(0, 170, 0)').length; for (const e of mine.querySelectorAll('[style]')) e.removeAttribute('style'); const a = mine.innerHTML, b = whole.body.innerHTML; let k = 0; if (a !== b) while (a[k] === b[k]) k++; return { same: a === b, green, elements: document.body.getElementsByTagName('*').length, at: a === b ? '' : [a.slice(k - 40, k + 80), b.slice(k - 40, k + 80)] }; }, page.html.replace(/<style[^]*?<\/style>/g, '').replace(/ style="[^"]*"/g, '')); // (inline styles are compared by the cells they colour)
    assert.ok(same.same && same.green === 4000 && same.elements === counts[0][1], 'long page: the pieces make the page as in one go: ' + JSON.stringify(same));
    assert.ok((await savedFile(pg, '.txt'))[1].trim().endsWith('THE END'), 'long page: the text to its end');
    // Stop while it is drawn: a sentence, nothing left of the page, and the next file opens
    await pg.evaluate(() => { new MutationObserver(() => { if (/^Drawing/.test(document.getElementById('status').textContent)) document.getElementById('wa-stop')?.click(); }).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true }); });
    const [c2, s2] = await openFile(pg, file);
    assert.ok(/\berr\b/.test(c2) && /Stopped: long\.webarchive was not finished/.test(s2), 'long page: Stop while it is drawn: ' + s2);
    assert.deepEqual(await pg.evaluate(() => [document.querySelectorAll('.wa-frame:not([hidden])').length, !!document.getElementById('wa-page'), !!document.getElementById('wa-files'), !!document.getElementById('wa-stop')]), [0, false, false, false], 'long page: nothing is left after Stop');
    const [c3, s3] = await openFile(pg, f('p01-basic.webarchive')); assert.ok(/\bok\b/.test(c3), 'the next file after Stop while drawing: ' + s3);
    assert.ok((await frameText(pg)).includes('Title') && (await drawn(pg)) === 2, 'the next page is drawn in the new frame');
    await ctx.close();
    out.push(`a page of ${counts[0][1].toLocaleString('en-US')} elements: put into the frame in pieces with the count on the status line, the same page as put in at once; Stop while it is drawn, then the next file`);
  }

  { // data saving: nothing ahead of time
    const [ctx, pg, reqs] = await open({}, { label: 'webarchive-viewer save-data', init: () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); } });
    await pg.waitForTimeout(1500);
    assert.deepEqual(reqs.filter((u) => /webarchive-worker|webarchive\/(plist|read|page)|webarchive-frame|fflate/.test(u)), [], 'save-data: nothing fetched before a file is chosen');
    const [cls] = await openFile(pg, f('p01-basic.webarchive'));
    assert.ok(/\bok\b/.test(cls), 'save-data: opens when chosen');
    await ctx.close();
    out.push('data saving on: the reader and the frame are fetched when a file is chosen, not before');
  }

  { // screens: 1280, 360 and 320 px, light and dark: axe in each state, no sideways scroll
    const states = async (pg, w) => {
      const ax = async (what) => {
        for (const scheme of ['light', 'dark']) {
          await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
          const v = await pg.evaluate((tags) => axe.run(document, { runOnly: { type: 'tag', values: tags } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)), AXE_TAGS);
          assert.deepEqual(v, [], `axe ${scheme} ${w} px ${what}: ${v.join(' | ')}`);
        }
        assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w} px ${what}: sideways scroll`);
      };
      await ax('empty');
      await pg.setInputFiles('#file', f('s06-pictures.webarchive')); await ax('chosen');
      await pg.click('#run'); await pg.waitForSelector('#status.ok'); await shown(pg);
      await pg.click('#wa-files > summary'); await ax('page shown, files open');
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.emulateMedia({ colorScheme: 'light' }); await pg.$eval('#wa-page', (e) => e.scrollIntoView()); await pg.screenshot({ path: path.join(shots, `webarchive-viewer-${w}.png`) }); }
      await openFile(pg, f('p03-frames.webarchive')); await ax('frames');
      await openFile(pg, f('p06-names.webarchive')); await pg.click('#wa-files > summary'); await ax('long names');
      await openFile(pg, f('p12-text.webarchive')); await ax('error');
    };
    for (const [w, h, mobile] of [[1280, 900, false], [360, 740, true], [320, 640, true]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile });
      await states(pg, w);
      await ctx.close();
    }
    out.push('1280, 360 and 320 px, light and dark: axe 0 (wcag2a to wcag22aa and best practice) with nothing chosen, a file chosen, a page shown with its files, frames, long names and an error; no sideways scroll');
  }

  { // the page text and its research folder
    const html = await (await fetch(URL_)).text();
    const own = (html.match(/<article class="article">([\s\S]*?)<\/article>/) || [, ''])[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['0 network requests', 'Chromium 128', 'plistlib', 'Print or save as PDF', 'We have not opened a page saved by Safari itself']) assert.ok(own.includes(must), `webarchive-viewer page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|best|guarantee[ds]?|any (browser|OS|system|computer|device)|every (browser|version)|converter)\b/i;
    assert.ok(!banned.test(own), 'webarchive-viewer page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    for (const x of ['make_pages.py', 'make_cases.py', 'judge.py', 'check_page.py', 'measure.cjs', 'render.csv', 'render-site.csv', 'SOURCES.md']) assert.equal((await fetch(`${base}/research/webarchive-viewer/${x}`)).status, 200, `research/webarchive-viewer/${x} is published`);
    out.push('page text: the measured words, no unbacked claims; research folder published');
  }
  fs.rmSync(DEV, { recursive: true, force: true });
  results.push(...out.map((x) => 'webarchive-viewer: ' + x));
}

// the Node checks (tests/webarchive.mjs: the readers against Python's plistlib and email package, names, sentences, time)
function webarchiveNodeChecks({ results }) {
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'webarchive.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/webarchive.mjs:\n' + r.stdout + r.stderr);
  results.push(...r.stdout.trim().split('\n').map((l) => 'webarchive-viewer (Node): ' + l));
}

module.exports = { webarchiveChecks, webarchiveNodeChecks, samples };

if (require.main === module) {
  (async () => {
    const { chromium } = require(require('./paths.cjs').pwCore);
    const { serve } = require('./serve.cjs');
    const dist = process.argv[2] || path.join(ROOT, 'dist');
    const srv = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${srv.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin });
    const results = [], external = [], errors = [];
    try {
      await webarchiveChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'requests to other hosts');
      assert.deepEqual(errors, [], 'errors');
      console.log(results.join('\n'));
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await browser.close(); srv.close(); }
  })();
}
