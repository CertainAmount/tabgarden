// Browser checks for XML + XSLT Viewer, on the test set of research/xml-xslt-viewer/make_samples.py (made into a
// temporary folder): every document with its stylesheet through the page (the text in the frame is compared with the
// engine's own result in Node, tests/xslt-node.cjs), the attack files (nothing runs, nothing is fetched, the frame and
// the page do not move, the tab answers while a stylesheet runs on), the words for what is missing or refused, the
// tree, the saved copy, 360 and 1280 px, axe; the main run once more with window.XSLTProcessor deleted before the
// page's scripts run (the browsers this tool is for no longer have it).
// Called from e2e.cjs (xsltChecks), or alone on a built site: node tests/xslt-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/xml-xslt-viewer');
const { engine } = require('./xslt-node.cjs');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xslt-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}
const S = (body, version = '1.0', out = 'html') => `<?xml version="1.0"?>\n<xsl:stylesheet version="${version}" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:output method="${out}"/>${body}</xsl:stylesheet>\n`;
const file = (name, text, mimeType = 'application/xml') => ({ name, mimeType, buffer: Buffer.from(text) });

async function xsltChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), CASES = JSON.parse(fs.readFileSync(path.join(DEV, 'cases.json'), 'utf8'));
  const R = await import(path.join(ROOT, 'src/xslt-read.js'));
  const URL_ = `${base}/en/xml-xslt-viewer/`;
  const out = [];
  const open = async (opts = {}, { noXslt = false, label = 'xml-xslt-viewer' } = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts });
    // every message the page receives, and dialogs: a script from a result that ran would show here
    await ctx.addInitScript((no) => { if (no) { delete window.XSLTProcessor; } if (window === top) { window.__msgs = []; addEventListener('message', (e) => window.__msgs.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data))); } }, noXslt);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${label}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
    pg.on('dialog', (d) => { errors.push(`${label}: a dialog opened: ${d.message()}`); d.dismiss().catch(() => {}); });
    const reqs = [];
    ctx.on('request', (r) => { reqs.push(r.url()); const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data|about):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    return [ctx, pg, reqs];
  };
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('xml-xslt-viewer: ', 30000); // tests/wait.cjs
  const choose = async (pg, files) => { await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', files); await until(pg, () => !!document.querySelector('#xv-list p, #options .cx-err'), 'the notes'); };
  const show = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const frameOf = async (pg) => { await until(pg, () => document.querySelector('.xv-frame:not([hidden])')?.dataset.shown === '1', 'the frame'); return pg.frames().find((f) => f !== pg.mainFrame() && f.parentFrame() === pg.mainFrame() && f.url() === 'about:srcdoc' && f.name() === '') || pg.frames().find((f) => f.url() === 'about:srcdoc'); };
  const shownFrame = async (pg) => { const h = await pg.$('.xv-frame:not([hidden])'); return h.contentFrame(); };
  const frameText = async (pg) => { await frameOf(pg); return (await shownFrame(pg)).evaluate(() => document.body ? document.body.innerText : document.documentElement.textContent); };
  const notes = (pg) => pg.$eval('#xv-list', (e) => e.textContent);
  const blobOf = (pg, sel) => pg.$eval(sel, async (a) => { const b = await (await fetch(a.href)).text(); return b; });
  const textOf = (html) => { const r = html.replace(/<style\b[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<title\b[\s\S]*?<\/title>/gi, ' ').replace(/<[^>]*>/g, ' '); return R.unescapeXml(r).replace(/\s+/g, ' ').trim(); };
  const casePaths = (c) => c.files.map((f) => path.join(DEV, c.case, f));

  // the engine's own results, to compare the page's frame with
  const eng = engine(); const expected = {};
  for (const c of CASES.filter((x) => x.kind === 'compare')) {
    const found = c.files.map((name) => { const d = R.decodeXml(fs.readFileSync(path.join(DEV, c.case, name)), name); const info = R.prolog(d.text); return { name, text: d.text, info, kind: R.kindOf(info) }; });
    const p = R.plan(found, c.xml, 'auto');
    let sheet = p.texts[p.sheet], sheetName = p.sheet;
    if (p.sheet.startsWith('#')) { sheet = (await eng.run({ xml: p.texts[c.xml], sheet: R.EMBEDDED_SHEET, sheetName: 'e.xsl', params: { id: p.sheet.slice(1) } })).result.content; sheetName = c.xml; }
    const m = (await eng.run({ xml: p.texts[c.xml], sheet, sheetName, files: p.texts })).result;
    expected[c.case] = { kind: R.resultKind(m.mime, m.content), content: m.content };
  }

  async function everyDocument(noXslt) {
    const [ctx, pg, reqs] = await open({}, { noXslt, label: noXslt ? 'xml-xslt-viewer without XSLTProcessor' : 'xml-xslt-viewer' });
    if (noXslt) assert.equal(await pg.evaluate(() => typeof window.XSLTProcessor), 'undefined', 'XSLTProcessor deleted');
    let n = 0, frames = 0, texts = 0;
    for (const c of CASES.filter((x) => x.kind === 'compare')) {
      await choose(pg, casePaths(c)); reqs.length = 0;
      const [cls, st] = await show(pg);
      assert.ok(/\bok\b/.test(cls), `${c.case}: ${st}`);
      const x = expected[c.case];
      if (x.kind === 'html' || x.kind === 'xhtml') {
        const got = (await frameText(pg)).replace(/\s+/g, ''), want = textOf(x.content).replace(/\s+/g, ''); // characters in order; white space left out (tags end words differently in the two readings)
        assert.equal(got, want, `${c.case}: the frame text is the engine result: ${JSON.stringify(got.slice(0, 200))} vs ${JSON.stringify(want.slice(0, 200))}`);
        frames++;
      } else {
        assert.equal((await pg.$eval('#output pre.xv-text', (e) => e.textContent)), x.content, `${c.case}: text result as the engine gave it`); texts++;
      }
      assert.deepEqual(reqs.filter((u) => !/\/(assets|vendor)\//.test(new URL(u).pathname) && /^https?:/.test(u)), [], c.case + ': requests while working');
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], c.case + ': requests to other hosts');
      n++;
    }
    assert.deepEqual((await pg.evaluate(() => window.__msgs)).filter((m) => !/^\{"(ready|shown)"/.test(m)), [], 'messages other than the frame\'s own');
    await ctx.close();
    return `${n} documents with their stylesheets${noXslt ? ' with window.XSLTProcessor deleted' : ''}: ${frames} shown in the frame with the text of the engine's result, ${texts} as text; 0 requests to other hosts`;
  }
  out.push(await everyDocument(false));
  out.push(await everyDocument(true));

  const att = (k) => casePaths(CASES.find((c) => c.case === k));
  { // a result full of scripts, handlers, outside addresses, refresh, frames and forms
    const [ctx, pg, reqs] = await open();
    await choose(pg, att('a01-scripts-in-result')); reqs.length = 0;
    const navs = []; pg.on('framenavigated', (f) => navs.push(f.url()));
    const [cls, st] = await show(pg);
    assert.ok(/\bok\b/.test(cls) && /not loaded: \d+/.test(st) && /not run and left out of the saved HTML: \d+/.test(st), 'a01 notes: ' + st);
    // (the status line gives the first notes and says how many more stand in the list below it: the forms are there since 2026-12-23)
    assert.ok(/\(\+\d+ more, listed below\)/.test(st) && /forms in the result, left out: \d+/.test(await pg.evaluate(() => document.querySelector('main').innerText)), 'a01: the forms are in the list of notes');
    const fr = await (await frameOf(pg), shownFrame(pg));
    const inside = await fr.evaluate(() => ({ scripts: document.querySelectorAll('script').length, handlers: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, frames: document.querySelectorAll('iframe, object, embed, form, svg, base, meta[http-equiv], link').length, js: document.querySelectorAll('[href^="javascript:" i]').length, h1: document.querySelector('h1')?.textContent }));
    assert.deepEqual(inside, { scripts: 0, handlers: 0, frames: 0, js: 0, h1: 'Attack page' }, 'a01 frame: no script element (the frame script was replaced with the result) ' + JSON.stringify(inside));
    await pg.waitForTimeout(1500); // a refresh or a late script would have acted by now
    await fr.click('#mail-away');
    await until(pg, () => /That link goes to https:\/\/example\.com\/away\./.test(document.getElementById('xv-link')?.textContent || ''), 'the link sentence');
    await pg.waitForTimeout(500);
    assert.equal(fr.url(), 'about:srcdoc', 'the frame did not move'); assert.equal(pg.url(), URL_, 'the page did not move');
    assert.deepEqual(navs.filter((u) => u !== 'about:srcdoc' && u !== URL_), [], 'no navigation: ' + navs.join(' '));
    assert.equal(await pg.$eval('#xv-link a', (a) => [a.target, a.rel, a.href].join(' ')), '_blank noopener noreferrer nofollow https://example.com/away', 'the link is offered as a link of the page, not followed');
    assert.deepEqual((await pg.evaluate(() => window.__msgs)).filter((m) => /ran-/.test(m)), [], 'no script of the result ran');
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'a01: no request to another host');
    // the saved copy: no scripts, handlers or outside addresses; the copy "as made" is offered apart, with a warning
    const safe = await blobOf(pg, '#output a.dl');
    assert.ok(!/<script|\son\w+\s*=|javascript:|https:\/\/example\.com\/(p\.png|x\.js|s\.css|i\.css|b\.png|bg\.png|f\.woff|frame|o|post)|<iframe|<form|<object|<svg|http-equiv/i.test(safe), 'safe copy: ' + safe.slice(0, 400));
    assert.ok(safe.includes('<h1>Attack page</h1>'), 'safe copy has the page');
    assert.ok(/outside this site and its protections: any scripts, forms and refresh instructions in it work as written/.test(await pg.$eval('#xv-raw-warn', (e) => e.textContent)) && await pg.$eval('#xv-raw', (b) => b.getAttribute('aria-describedby')) === 'xv-raw-warn', 'warning tied to the copy-as-made button');
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#xv-raw')]);
    assert.equal(dl.suggestedFilename(), 'd-as-made.html', 'copy as made: name');
    assert.ok(fs.readFileSync(await dl.path(), 'utf8').includes('<script>parent.postMessage("ran-inline","*")</script>'), 'copy as made is unchanged');
    await pg.click('#xv-print'); await pg.waitForTimeout(500); // print() in the frame; nothing may break
    assert.equal(fr.url(), 'about:srcdoc', 'print kept the frame');
    await ctx.close();
    out.push('a result with scripts, handlers, javascript: links, refresh, base, frames, forms, SVG and outside pictures, CSS and fonts: 0 scripts of it ran, 0 requests, frame and page did not move, a link click names the address; the saved copy has none of them; the copy as made is a separate button with a warning');
  }
  { // 2026-12-23: every kind of thing left out of a result is counted in a note; a link with no full address is plain text
    const [ctx, pg] = await open();
    const body = '<html><head><meta http-equiv="refresh" content="60;url=x.html"/><style>div &gt; p{color:rgb(1, 2, 3)} *::after{content:"x"}</style></head><body><div><p id="p">AA <a id="w" href="https://example.com/x?a=1&amp;b=2">web</a> <a id="r" href="page2.xml">two</a> <a id="t" href="tel:1">call</a></p></div><svg><text>S</text></svg><math><mi>x</mi></math><form><b>IN THE FORM</b></form><div hidden="hidden">GONE</div><p>END</p></body></html>';
    await choose(pg, [file('d.xml', '<?xml version="1.0"?><a/>'), file('s.xsl', S(`<xsl:template match="/">${body}</xsl:template>`))]);
    const [cls, st] = await show(pg);
    const all = await pg.evaluate(() => document.querySelector('main').innerText);
    assert.ok(/\bok\b/.test(cls), 'left out: ' + st);
    for (const re of [/drawings \(SVG\): 1/, /formulas \(MathML\): 1/, /go to another page, not followed: 1/, /Links shown as plain text[^\n]*: 2/, /Style rules not used: 1/, /forms in the result, left out: \d/]) assert.ok(re.test(all), `left out: ${re} not said: ${st}`);
    const fr = await (await frameOf(pg), shownFrame(pg));
    assert.deepEqual(await fr.evaluate(() => [getComputedStyle(document.getElementById('mail-p')).color, document.getElementById('mail-w').getAttribute('href'), document.getElementById('mail-r').hasAttribute('href'), document.getElementById('mail-t').hasAttribute('href'), /IN THE FORM/.test(document.body.innerText), /GONE/.test(document.body.innerText), /END/.test(document.body.innerText)]),
      ['rgb(1, 2, 3)', 'https://example.com/x?a=1&b=2', false, false, true, false, true], 'left out: the rest of the result as made');
    await ctx.close();
    out.push('a drawing, a formula, a refresh, two links without a full address, a style rule and a form in a result: each counted in a note; the rule, the web link, the words in the form and the hidden part as the result has them');
  }
  { // XXE, remote DTD, entity bomb, deep nesting, endless recursion, endless work, remote and local files
    const [ctx, pg, reqs] = await open();
    await choose(pg, att('a02-xxe-file')); let [cls, st] = await show(pg);
    assert.ok(/\bok\b/.test(cls) && (await frameText(pg)).trim() === '[]', 'a02 XXE: entity empty');
    await choose(pg, att('a03-xxe-remote-dtd'));
    assert.ok((await notes(pg)).includes('refers to a DTD or entities in other files. Those are not read'), 'a03: DTD note');
    [cls, st] = await show(pg); assert.ok(/\bok\b/.test(cls) && (await frameText(pg)).trim() === '[ok]', 'a03: shown without the DTD');
    await choose(pg, att('a04-xxe-in-stylesheet')); [cls, st] = await show(pg);
    assert.ok(!/root:|nobody|daemon/.test(st + (await pg.$eval('#output', (e) => e.textContent))), 'a04: nothing read');
    await choose(pg, att('a05-entity-bomb')); [cls, st] = await show(pg);
    assert.ok(/\berr\b/.test(cls) && /is not well-formed XML/.test(st) && /amplification/.test(st), 'a05 bomb: ' + st);
    await choose(pg, att('a06-endless-recursion')); [cls, st] = await show(pg);
    assert.ok(/\berr\b/.test(cls) && /templates call each other too deep/.test(st), 'a06: ' + st);
    await choose(pg, att('a08-deep-nesting')); [cls, st] = await show(pg);
    assert.ok(/\berr\b/.test(cls) ? /not well-formed|too deep/.test(st) : /\bok\b/.test(cls), 'a08: ' + st);
    // endless work: stopped at the time limit; the page answers all the while (the work is in a worker)
    await choose(pg, att('a07-exponential'));
    await pg.click('#run');
    const lag = [];
    for (let t = Date.now(); Date.now() - t < 6000; await pg.waitForTimeout(200)) { const t0 = Date.now(); await pg.evaluate(() => 1); lag.push(Date.now() - t0); }
    assert.ok(Math.max(...lag) < 1000, 'the tab answered during the run: ' + Math.max(...lag) + ' ms');
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 60000 });
    st = await pg.$eval('#status', (e) => e.textContent);
    assert.ok(/stopped after 20 seconds/.test(st), 'a07: ' + st);
    // the next run works (a new worker)
    await choose(pg, att('a02-xxe-file')); [cls] = await show(pg); assert.ok(/\bok\b/.test(cls), 'a run after the stop works');
    await choose(pg, att('a09-remote-import'));
    assert.ok(/loads from web addresses, which this page does not download: https:\/\/example\.com\/lib\.xsl \(s\.xsl\); https:\/\/example\.com\/data\.xml \(s\.xsl\)/.test(await notes(pg)), 'a09 notes: ' + await notes(pg));
    [cls, st] = await show(pg); assert.ok(/\berr\b/.test(cls) && /cannot be run without these files: lib\.xsl \(xsl:import in s\.xsl\)/.test(st), 'a09: ' + st);
    await choose(pg, att('a10-document-file')); [cls, st] = await show(pg);
    assert.ok(/\bok\b/.test(cls) && (await frameText(pg)).trim() === '[][]' && /asked for files that were not chosen, and got nothing for them: etc\/hosts/.test(st), 'a10: ' + st);
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], 'attacks: no request to another host');
    await ctx.close();
    out.push(`XXE (file entity, outside DTD, in the stylesheet), entity bomb, deep nesting, endless recursion: shown empty or refused in words; endless work stopped at 20 s with the tab answering (longest wait ${Math.max(...lag)} ms); remote import refused with the file named; local document() paths get nothing`);
  }
  { // missing and named files, version 2.0, the tree, CSS only, only stylesheets, hostile names
    const [ctx, pg] = await open();
    const c17 = CASES.find((c) => c.case === 'c17-import');
    await choose(pg, [path.join(DEV, c17.case, 'd.xml'), path.join(DEV, c17.case, 's.xsl')]);
    assert.ok(/Files the stylesheet needs that are not among the chosen ones: base\.xsl \(xsl:import in s\.xsl\)\./.test(await notes(pg)), 'missing import named before the run');
    let [cls, st] = await show(pg); assert.ok(/\berr\b/.test(cls) && /cannot be run without these files: base\.xsl \(xsl:import in s\.xsl\)/.test(st), 'missing import: ' + st);
    // a remote stylesheet address: matched by its name when the file is chosen; a tree with the reason when not
    const doc = '<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="https://example.com/styles/Feed.XSL?v=3"?>\n<r><t>hello</t></r>\n';
    await choose(pg, [file('feed.xml', doc), file('feed.xsl', S('<xsl:template match="/"><h1><xsl:value-of select="r/t"/></h1></xsl:template>'))]);
    assert.ok((await notes(pg)).includes('feed.xml names the stylesheet "https://example.com/styles/Feed.XSL?v=3"; feed.xsl is used.'), 'remote name matched: ' + await notes(pg));
    [cls] = await show(pg); assert.equal((await frameText(pg)).trim(), 'hello', 'shown with the matched file');
    await choose(pg, [file('feed.xml', doc)]);
    assert.ok((await notes(pg)).includes('This page does not download anything: save that file from its address'), 'remote stylesheet: say to save it');
    [cls, st] = await show(pg); assert.ok(/\bok\b/.test(cls) && /names the stylesheet at https:\/\/example\.com/.test(st) && await pg.$('.xv-tree'), 'tree with the reason: ' + st);
    // XSLT 2.0: said before and after; a 2.0 function stops it with the sentence
    await choose(pg, [file('d.xml', '<?xml-stylesheet type="text/xsl" href="two.xsl"?><r>x</r>'), file('two.xsl', S('<xsl:template match="/"><p><xsl:value-of select="upper-case(r)"/></p></xsl:template>', '2.0'))]);
    assert.ok((await notes(pg)).includes('two.xsl says it is XSLT 2.0. This tool runs XSLT 1.0 only'), '2.0 noted');
    [cls, st] = await show(pg); assert.ok(/\berr\b/.test(cls) && /XSLT 2\.0 and later are not supported here/.test(st), '2.0 refused: ' + st);
    await choose(pg, [file('d.xml', '<?xml-stylesheet type="text/xsl" href="three.xsl"?><r>x</r>'), file('three.xsl', S('<xsl:template match="/"><p><xsl:value-of select="r"/></p></xsl:template>', '3.0'))]);
    [cls, st] = await show(pg); assert.ok(/\bok\b/.test(cls) && /says it is XSLT 3\.0/.test(st) && (await frameText(pg)).trim() === 'x', '3.0 without later features: run as 1.0, said: ' + st);
    // only stylesheets; CSS only; not well-formed; the tree of a document without a stylesheet
    await choose(pg, [file('s.xsl', S(''))]);
    assert.ok(/Only stylesheets were chosen \(s\.xsl\)\. Add the XML file they are for\./.test(await pg.$eval('#options .cx-err', (e) => e.textContent)), 'only stylesheets');
    await choose(pg, [file('c.xml', '<?xml-stylesheet type="text/css" href="look.css"?><r/>')]);
    assert.ok((await notes(pg)).includes('names only CSS style sheets (look.css), which this tool does not apply'), 'css only');
    await choose(pg, [file('bad.xml', '<?xml-stylesheet type="text/xsl" href="s.xsl"?><r><a></r>'), file('s.xsl', S('<xsl:template match="/"><p/></xsl:template>'))]);
    [cls, st] = await show(pg); assert.ok(/\berr\b/.test(cls) && /bad\.xml is not well-formed XML/.test(st) && /line 1/.test(st), 'not well-formed: ' + st);
    await choose(pg, att('a11-no-sheet'));
    assert.ok((await notes(pg)).includes('names no stylesheet, so it is shown as a tree'), 'tree said');
    [cls, st] = await show(pg); assert.ok(/\bok\b/.test(cls), st);
    const tree = await pg.$eval('.xv-tree', (e) => ({ text: e.textContent, imgs: e.querySelectorAll('img, script').length, open: e.querySelectorAll('details[open]').length }));
    assert.ok(tree.text.includes('<catalog>') && tree.text.includes('lang="en"') && tree.text.includes('<!-- a comment -->') && tree.text.includes('<?note keep?>') && tree.text.includes('<script>alert(1)</script>') && tree.imgs === 0, 'tree: ' + tree.text.slice(0, 300));
    // a deeply nested document (2,040 levels, under libxml2's 2,048): if the tree cannot be drawn, the sentence says why
    await choose(pg, [file('deep.xml', '<a>'.repeat(2040) + 'x' + '</a>'.repeat(2040))]);
    [cls, st] = await show(pg);
    assert.ok(/\bok\b/.test(cls) || (/nested too deep/.test(st) && !/templates call/.test(st)), 'deep tree: ' + st);
    // big document: the tree is drawn level by level
    const big = '<r>' + Array.from({ length: 3000 }, (_, i) => `<g n="${i}">` + Array.from({ length: 20 }, (_, k) => `<v k="${k}">${i * k}</v>`).join('') + '</g>').join('') + '</r>';
    await choose(pg, [file('big.xml', big)]);
    const t0 = Date.now(); [cls] = await show(pg); const ms = Date.now() - t0;
    const lis = await pg.$$eval('.xv-tree li', (l) => l.length);
    assert.ok(/\bok\b/.test(cls) && lis < 1100 && (await pg.$eval('.xv-tree', (e) => e.textContent)).includes('The first 1,000 of 3,000 items are shown here.'), `big tree drawn lazily: ${lis} rows`);
    await pg.click('.xv-tree details details summary');
    // the branch is filled on the details element's toggle event, which fires after the click returns: wait for the rows, then assert the same thing
    await until(pg, (n) => document.querySelectorAll('.xv-tree li').length > n, 'a branch to open on demand', 30000, lis);
    assert.ok(await pg.$$eval('.xv-tree li', (l) => l.length) > lis, 'a branch opens on demand');
    // a hostile file name stays text
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.setInputFiles('#file', [file('<img src=x onerror=alert(2)>.xml', '<r/>')]);
    await until(pg, () => /<img src=x/.test(document.getElementById('xv-list')?.textContent || ''), 'hostile name');
    assert.equal(await pg.$$eval('#options img, #filelist img', (l) => l.length), 0, 'no element from the name');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not an XML or XSL file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped');
    await ctx.close();
    out.push(`missing import named before and at Start; a stylesheet at a web address matched by its file name or shown as a tree with the reason; 2.0 noted, refused when 2.0 features are used, 3.0 without them run; only stylesheets, CSS only, not well-formed said; tree with comments, PIs and markup as text; 60,000-element tree drawn level by level (${lis} rows, ${ms} ms)`);
  }
  { // links to #anchors in a result scroll inside the frame (they used to load the page into the frame: an error page,
    // and every later result went to a dead frame); a frame moved away is replaced; the middle button opens no tab
    const [ctx, pg] = await open();
    const doc = file('a.xml', '<?xml-stylesheet type="text/xsl" href="a.xsl"?><r/>');
    const sheet = file('a.xsl', S('<xsl:template match="/"><html><body><p><a id="t1" href="#sec">to section</a> <a id="t2" href="#">top</a> <a id="t3" href="#nonexistent">none</a> <a id="t4" href="https://example.com/x">web</a></p><p style="margin-top:3000px">gap</p><h2 id="sec">Section</h2></body></html></xsl:template>'));
    await choose(pg, [doc, sheet]); await show(pg);
    let fr = await (await frameOf(pg), shownFrame(pg));
    const tabs = ctx.pages().length;
    await fr.click('#mail-t1'); await pg.waitForTimeout(400);
    assert.equal(fr.url(), 'about:srcdoc', 'xslt #sec: the frame stays'); assert.ok(await fr.evaluate(() => scrollY > 1000), 'xslt #sec: scrolled');
    await fr.click('#mail-t3'); await fr.click('#mail-t2'); await fr.click('#mail-t4', { button: 'middle' }); await pg.waitForTimeout(500);
    assert.equal(fr.url(), 'about:srcdoc', 'xslt # links: the frame stays'); assert.equal(ctx.pages().length, tabs, 'xslt middle click: no new tab');
    await fr.evaluate(() => { location.href = 'about:blank'; }); await pg.waitForTimeout(800);
    const sitemap = casePaths(CASES.find((c) => c.case === 'c31-sitemap'));
    await choose(pg, sitemap); const [cls] = await show(pg);
    fr = await (await frameOf(pg), shownFrame(pg));
    assert.ok(/\bok\b/.test(cls) && fr.url() === 'about:srcdoc' && (await fr.evaluate(() => document.body.innerText)).length > 0, 'xslt: the next result shows after the frame was moved');
    await ctx.close();
    out.push('links to #ids scroll inside the frame (# to the top, #missing nothing), the frame stays about:srcdoc; middle click opens no tab; a moved frame is replaced and the next result shows');
  }
  { // 1280 and 360 px: no sideways scroll, screenshots for the record, axe with a result on screen (light and dark)
    const sitemap = casePaths(CASES.find((c) => c.case === 'c31-sitemap'));
    const shots = process.env.XSLT_SHOTS;
    for (const [w, h, mobile] of [[1280, 900, false], [360, 740, true]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile });
      await choose(pg, sitemap);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the notes`);
      await show(pg); await frameOf(pg);
      assert.equal(await m(), 0, `${w} px with the result`);
      const fh = await pg.$eval('.xv-frame:not([hidden])', (f) => f.getBoundingClientRect().height);
      const ch = await (await shownFrame(pg)).evaluate(() => document.documentElement.scrollHeight);
      assert.ok(fh >= 120 && fh <= Math.min(h * 0.75, 900) + 1 && (ch + 2 >= Math.min(h * 0.75, 900) || Math.abs(fh - Math.max(120, ch + 2)) <= 2), `${w} px: frame ${fh} px for ${ch} px of result`);
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.$eval('.xv-frame:not([hidden])', (e) => e.scrollIntoView({ block: 'end' })); await pg.screenshot({ path: path.join(shots, `xml-xslt-viewer-${w}.png`) }); }
      if (!mobile) {
        const axeSrc = fs.readFileSync(axeJs, 'utf8');
        for (const scheme of ['light', 'dark']) {
          await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
          const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
          assert.deepEqual(v, [], `axe ${scheme} xml-xslt-viewer with a result: ${v.join(' | ')}`);
        }
        await choose(pg, att('a11-no-sheet')); await show(pg); await pg.evaluate(fs.readFileSync(axeJs, 'utf8'));
        const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe xml-xslt-viewer with a tree: ${v.join(' | ')}`);
      }
      await ctx.close();
    }
    out.push('1280 and 360 px: no sideways scroll with the notes and the result; axe 0 with a result (light, dark) and with a tree');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Runs XSLT 1.0 stylesheets, as browsers did. Pictures, style sheets and scripts on other sites are not loaded, so a page can look plainer than it used to.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    assert.ok(html.includes('href="https://developer.chrome.com/docs/web-platform/deprecating-xslt"'), 'links Chrome\'s notice');
    for (const must of ['Chrome 158', 'November 17, 2026', 'XSLT 1.0', 'xml-stylesheet', 'libxslt', 'xsltproc'])
      assert.ok(own.includes(must), `xml-xslt-viewer page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|any (browser|OS|system|computer)|every (browser|version))\b/i;
    assert.ok(!banned.test(own), 'xml-xslt-viewer page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    // the research folder: published next to the site and linked from the page
    for (const f of ['SOURCES.md', 'make_samples.py', 'measure.cjs', 'results.csv', 'weight.cjs', 'weight.csv']) {
      assert.ok(html.includes(`href="/research/xml-xslt-viewer/${f}"`), 'page links research file ' + f);
      const r = await fetch(`${base}/research/xml-xslt-viewer/${f}`); assert.equal(r.status, 200, 'research file served: ' + f);
    }
    assert.ok(/Chrome is removing its built-in XSLT/.test(await (await fetch(`${base}/`)).text()), 'home: Chrome\'s removal as a plan, not as done');
    out.push('page: limit line, Chrome notice linked, required facts present, no banned words; 6 research files published and linked');
  }
  fs.rmSync(DEV, { recursive: true, force: true });
  results.push('xml-xslt-viewer: ' + out.join('; '));
}
module.exports = { xsltChecks, samples };

if (require.main === module) { // alone: node tests/xslt-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await xsltChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('XSLT E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('XSLT E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
