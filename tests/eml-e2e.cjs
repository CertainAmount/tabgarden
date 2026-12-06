// Browser checks for Email File Viewer, on the test emails of research/email-file-viewer/make_samples.py (made into a
// temporary folder): emails of every charset and structure through the page (subject, sender, attachment names and
// the text in the frame against Python's reading, research/email-file-viewer/judge.py), the attack emails (nothing runs,
// nothing is fetched, the frame and the page stay where they are, a link click names the address), messages from
// elsewhere ignored, attachments saved as they are, the mbox list (166 emails, and 100,000), bad files (the page stays
// alive and the next file opens, also after the reader failed to load), data saving, 1280/360/320 px, axe.
// Called from e2e.cjs (emlChecks), or alone on a built site: node tests/eml-e2e.cjs [dist folder]
// EML_SHOTS=<folder> keeps screenshots of the main states.
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/email-file-viewer');
const ENGINE_SAMPLES = path.join(ROOT, '../engines/mail/samples');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-eml-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function emlChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples();
  const judge = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'judge.py'), DEV], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  const cases = JSON.parse(fs.readFileSync(path.join(DEV, 'cases.json'), 'utf8'));
  const URL_ = `${base}/en/email-file-viewer/`;
  const out = [];
  const push = out.push.bind(out); out.push = (...x) => { for (const l of x) console.log('  email-file-viewer: ' + l); return push(...x); };
  const shots = process.env.EML_SHOTS;
  const axeSrc = fs.readFileSync(axeJs, 'utf8');
  const open = async (opts = {}, { label = 'email-file-viewer', init = null } = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts });
    await ctx.addInitScript(() => { if (window === top) { window.__msgs = []; addEventListener('message', (e) => window.__msgs.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data))); } });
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
  const until = WAIT.untilFor('email-file-viewer: ', 30000); // tests/wait.cjs
  const openFile = async (pg, f) => { await pg.setInputFiles('#file', f); await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const shown = (pg) => until(pg, () => document.querySelector('.ev-frame:not([hidden])')?.dataset.shown === '1', 'the frame');
  const frame = async (pg) => { await shown(pg); return (await pg.$('.ev-frame')).contentFrame(); };
  const frameText = async (pg) => (await frame(pg)).evaluate(() => document.body.innerText);
  const g = (f) => path.join(DEV, 'grid', f);
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  { // every charset and structure through the page, against Python's reading
    const [ctx, pg, reqs] = await open();
    const pick = cases.filter((c, i) => i % 6 === 0 || c.charset === 'ks_c_5601-1987' && c.structure === 'related');
    let n = 0;
    for (const c of pick) {
      reqs.length = 0;
      const [cls, st] = await openFile(pg, g(c.file));
      assert.ok(/\bok\b/.test(cls), `${c.file}: ${st}`);
      const p = judge.grid[c.file];
      const page = await pg.evaluate(() => ({ subject: document.getElementById('ev-subject').textContent, head: [...document.querySelectorAll('.ev-head dd')].map((d) => d.textContent), names: [...document.querySelectorAll('.ev-att-name')].map((e) => e.textContent) }));
      assert.equal(page.subject, p.subject, `${c.file}: subject`);
      assert.equal(page.head[0], p.from.map(([nm, a]) => (nm ? `${nm} <${a}>` : a)).join(', '), `${c.file}: From`);
      assert.deepEqual(page.names.sort(), p.attachments.map((a) => (a[0].startsWith('(email) ') ? null : a[0])).filter(Boolean).concat(p.attachments.some((a) => a[0].startsWith('(email) ')) ? ['forwarded.eml'] : []).sort(), `${c.file}: attachment names`);
      // the frame shows the text Python reads (the HTML version where there is one: compare letters only)
      const ft = norm(await frameText(pg));
      if (c.structure === 'text' || c.structure === 'mixed' || c.structure === 'forward') assert.ok(ft.endsWith(norm(p.text)), `${c.file}: text in the frame ${JSON.stringify(ft.slice(-200))} vs ${JSON.stringify(p.text)}`);
      else assert.ok(ft.includes(norm(p.text.split('\n')[0])), `${c.file}: the HTML body shows the first line of the text`);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/(assets|vendor)\//.test(new URL(u).pathname)), [], `${c.file}: requests while working`);
      n++;
    }
    // text only, and back
    await openFile(pg, g(cases.find((c) => c.structure === 'alternative' && c.charset === 'iso-2022-jp').file));
    await pg.check('input[name=ev-view][value=text]'); await pg.waitForTimeout(300);
    assert.ok(/お世話になっております/.test(await frameText(pg)) && await (await frame(pg)).evaluate(() => !!document.querySelector('pre.mail-text-part')), 'text only view');
    await pg.check('input[name=ev-view][value=html]'); await pg.waitForTimeout(300);
    assert.ok(await (await frame(pg)).evaluate(() => !document.querySelector('pre.mail-text-part') && !!document.querySelector('b')), 'formatted view back');
    // the cid picture is drawn (red, 20 x 20)
    await openFile(pg, g(cases.find((c) => c.structure === 'related' && c.charset === 'utf-8').file));
    const pic = await (await frame(pg)).evaluate(() => { const i = document.querySelector('img[data-cid-ref]'); const r = i.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    assert.deepEqual(pic, [20, 20], 'the cid picture has its size');
    const shot = await (await pg.$('.ev-frame')).screenshot();
    const red = await pg.evaluate(async (b64) => { const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()); const c = new OffscreenCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0); const d = x.getImageData(0, 0, img.width, img.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 40 && d[i + 2] < 40) n++; return n; }, shot.toString('base64'));
    assert.ok(red >= 300, `the cid picture is drawn: ${red} red pixels`);
    await ctx.close();
    out.push(`${n} emails (11 charsets, 4 transfer encodings, 5 structures) through the page: subject, sender, attachment names and the text in the frame as Python reads them; text-only view; the cid picture drawn (${red} red pixels); 0 requests while working`);
  }

  { // attack emails: nothing runs, nothing is fetched, nothing moves
    const [ctx, pg, reqs] = await open();
    const navs = []; pg.on('framenavigated', (f) => navs.push(f.url()));
    const list = fs.readdirSync(path.join(DEV, 'attack')).sort();
    for (const a of list) {
      reqs.length = 0;
      const [cls, st] = await openFile(pg, path.join(DEV, 'attack', a));
      assert.ok(/\bok\b/.test(cls), `${a}: ${st}`);
      const fr = await frame(pg);
      await pg.waitForTimeout(400); // a refresh or a late script would have acted by now
      const inside = await fr.evaluate(() => ({ scripts: document.querySelectorAll('script').length, handlers: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((x) => /^on/i.test(x.name))).length, bad: document.querySelectorAll('iframe, object, embed, form, svg, math, base, meta[http-equiv], link, video, audio, input, frame, applet').length, js: document.querySelectorAll('[href^="javascript:" i], [href^="data:" i], [href^="vbscript:" i]').length, fixed: [...document.querySelectorAll('body *')].filter((e) => ['fixed', 'sticky'].includes(getComputedStyle(e).position)).length, origin: origin }));
      assert.deepEqual(inside, { scripts: 0, handlers: 0, bad: 0, js: 0, fixed: 0, origin: 'null' }, `${a}: in the frame ${JSON.stringify(inside)}`);
      // the subject, sender and attachment name are text on the page
      assert.ok((await pg.$eval('#ev-subject', (e) => e.textContent)).includes('<script>'), `${a}: subject shown as text`);
      assert.equal(await pg.$$eval('#output script, #output img, #output iframe', (l) => l.length), 0, `${a}: no element from the text on the page`);
      const att = await pg.$eval('.ev-att-list a.dl', (x) => ({ name: x.getAttribute('download'), href: x.href, warn: x.closest('li').querySelector('.ev-warn')?.textContent || '' }));
      assert.ok(!/[\/\\<>"‮]/.test(att.name) && /^Check before opening/.test(att.warn), `${a}: attachment name ${JSON.stringify(att)}`);
      assert.equal(await pg.evaluate(async (h) => (await fetch(h)).headers.get('content-type'), att.href), 'application/octet-stream', `${a}: attachment saved as octet-stream`);
      await fr.click('#mail-away');
      await until(pg, () => /That link goes to https:\/\/example\.com\/away\./.test(document.getElementById('ev-link')?.textContent || ''), `${a}: the link sentence`);
      if (a.startsWith('a15')) { await fr.click('#mail-topl'); await fr.click('#mail-blankl'); await pg.waitForTimeout(300); }
      if (a.startsWith('a03')) { await fr.click('#mail-jsl').catch(() => {}); await fr.click('#mail-datal').catch(() => {}); await pg.waitForTimeout(300); }
      if (a.startsWith('a02')) { await fr.click('#mail-clk').catch(() => {}); await pg.waitForTimeout(200); }
      assert.equal(fr.url(), 'about:srcdoc', `${a}: the frame did not move`); assert.equal(pg.url(), URL_, `${a}: the page did not move`);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !u.startsWith(base)), [], `${a}: no request to another host`);
      const saved = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#ev-msg a.dl')].find((x) => /\.html$/.test(x.getAttribute('download'))).href)).text());
      const savedTags = (saved.match(/<[^>]*>/g) || []).join('\n'); // text is escaped: only the tags can run or load anything
      assert.ok(!/<script|\son\w+\s*=|javascript:|<iframe|<form|<object|<svg|http-equiv="refresh"|\ssrc="https?:|url\(\s*["']?https?:|@import/i.test(savedTags) && saved.includes("default-src 'none'"), `${a}: the saved HTML holds nothing that runs or loads`);
    }
    assert.deepEqual((await pg.evaluate(() => window.__msgs)).filter((m) => /ran-/.test(m)), [], 'no script of an email ran');
    assert.deepEqual(navs.filter((u) => u !== 'about:srcdoc' && u !== URL_), [], 'no navigation: ' + navs.join(' '));
    // messages from elsewhere are ignored: the page itself, and a frame that is not the message frame
    await pg.evaluate(() => { window.postMessage({ link: 'https://example.com/forged' }, '*'); window.postMessage({ shown: true, height: 5000 }, '*'); });
    await pg.waitForTimeout(300);
    assert.ok(!/forged/.test(await pg.$eval('#ev-link', (e) => e.textContent)), 'a message from the page itself is not taken for the frame');
    const h0 = await pg.$eval('.ev-frame', (f) => f.style.height);
    assert.notEqual(h0, '5000px', 'a forged height is ignored');
    // the frame takes only its parent's messages: the frame posting to itself does not replace the message
    const before = await frameText(pg);
    await (await frame(pg)).evaluate(() => window.postMessage({ html: '<p>forged</p>', css: [] }, '*'));
    await pg.waitForTimeout(300);
    assert.equal(await frameText(pg), before, 'the frame ignores messages that are not from the page');
    await ctx.close();
    out.push(`${list.length} attack emails (script, handlers, javascript:/data:/vbscript: links, iframe/object/embed, meta refresh, base, form, link, CSS url()/image-set/@import/@font-face, SVG, MathML, mXSS, tracking pixels, target=_top/_blank, fixed position) with the same attack text in subject, sender and attachment name: 0 scripts ran, 0 dialogs, 0 requests to other hosts, 0 navigations, frame origin null, no fixed elements; names saved cleaned as octet-stream with a warning; the saved HTML loads nothing; forged messages ignored`);
  }

  { // links inside the message: #anchors scroll in the frame, the middle button opens nothing, a frame sent elsewhere is replaced
    const [ctx, pg] = await open();
    const mail = (name, body) => { const p = path.join(DEV, name); fs.writeFileSync(p, 'From: a\x40example.org\r\nSubject: ' + name + '\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' + body); return p; };
    const anchors = mail('anchors.eml', '<p><a id="t1" href="#sec">to section</a> <a id="t2" href="#">top</a> <a id="t3" href="#nonexistent">none</a> <a id="t4" href="https://example.com/x">web</a></p><p style="margin-top:3000px"></p><h2 id="sec">Section</h2><p>body text here</p>');
    const next = g(cases[0].file);
    await openFile(pg, anchors);
    let fr = await frame(pg);
    const tabs = ctx.pages().length;
    await fr.click('#mail-t1'); await pg.waitForTimeout(400);
    assert.equal(fr.url(), 'about:srcdoc', '#sec: the frame stays'); assert.ok(await fr.evaluate(() => scrollY > 1000), '#sec: scrolled to the section');
    await fr.click('#mail-t3'); await fr.click('#mail-t2'); await pg.waitForTimeout(400);
    assert.equal(fr.url(), 'about:srcdoc', '# and #nonexistent: the frame stays'); assert.ok(await fr.evaluate(() => scrollY < 10), '#: back to the top');
    await fr.click('#mail-t4', { button: 'middle' }); await fr.click('#mail-t4', { modifiers: ['Meta'] }); await pg.waitForTimeout(600);
    assert.equal(ctx.pages().length, tabs, 'middle or Cmd click on a link: no new tab');
    assert.equal(fr.url(), 'about:srcdoc', 'after the middle click the frame stays');
    await pg.check('input[name=ev-view][value=text]'); await shown(pg);
    assert.ok((await frameText(pg)).includes('body text here'), 'text only after the anchors');
    // whatever moves the frame, the page makes a new one for the next message
    await (await frame(pg)).evaluate(() => { location.href = 'about:blank'; });
    await pg.waitForTimeout(800);
    const [c2] = await openFile(pg, next);
    assert.ok(/\bok\b/.test(c2), 'next file after the frame was moved');
    fr = await frame(pg);
    assert.equal(fr.url(), 'about:srcdoc', 'a new frame'); assert.ok((await frameText(pg)).length > 0, 'the next message shown in the new frame');
    await ctx.close();
    out.push('links in the message: #id scrolls inside the frame, # goes to the top, #missing does nothing, the frame stays about:srcdoc; middle and Cmd click open no tab; a frame moved away is replaced and the next message shows');
  }
  { // deep nesting: shown flat, quickly, and the next file opens
    const [ctx, pg] = await open();
    const deep = (name, body) => { const p = path.join(DEV, name); fs.writeFileSync(p, 'From: a\x40example.org\r\nSubject: ' + name + '\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' + body); return p; };
    const files = [['tables1500.eml', '<table><tr><td>'.repeat(1500) + 'innermost'], ['divs200000.eml', '<div>'.repeat(200000) + 'innermost'], ['tables30000.eml', '<table><tr><td>'.repeat(30000) + 'innermost']];
    const said = [];
    for (const [name, body] of files) {
      const t0 = Date.now();
      const [cls, st] = await openFile(pg, deep(name, body));
      await shown(pg);
      const ms = Date.now() - t0;
      const fr = await frame(pg);
      // the depth in the frame's DOM: 200 kept by safeHtml, plus html, body, the wrapper, and a tbody the browser adds to each kept table
      const d = await fr.evaluate(() => { let max = 0; const walk = (n, k) => { if (k > max) max = k; for (const c of n.children) walk(c, k + 1); }; walk(document.documentElement, 1); return [max, document.body.innerText.includes('innermost')]; });
      assert.ok(/\bok\b/.test(cls) && ms < 5000 && d[0] <= 300 && d[1], `${name}: ${ms} ms, frame depth ${d[0]}, text kept ${d[1]}: ${st}`);
      assert.ok(/nested inside each other more than 200 levels deep/.test(await pg.$eval('.ev-notes', (e) => e.textContent)), `${name}: said`);
      const [c2] = await openFile(pg, g(cases[2].file));
      assert.ok(/\bok\b/.test(c2), `${name}: next file opens`);
      said.push(`${name} ${ms} ms (depth ${d[0]})`);
    }
    await ctx.close();
    out.push(`deep nesting shown flat with a note, then the next file opened: ${said.join(', ')}`);
  }
  { // .msg, nested emails, attachments saved as they are, ZIP, print, .eml from an mbox
    const [ctx, pg] = await open();
    let [cls, st] = await openFile(pg, path.join(ENGINE_SAMPLES, 'msg/unicode-html.msg'));
    assert.ok(/\bok\b/.test(cls), 'msg: ' + st);
    assert.equal(await pg.$eval('#ev-subject', (e) => e.textContent), '주간 보고서 — 12월', 'msg subject');
    assert.ok(/an Outlook item \(MSG\)/.test(await pg.$eval('.sl-result', (e) => e.textContent)), 'msg named');
    const want = fs.readFileSync(path.join(ENGINE_SAMPLES, 'msg/unicode-html.expected.json'), 'utf8');
    const pdf = JSON.parse(want).attachments.find((a) => a.filename.endsWith('.pdf'));
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('.ev-att-list a.dl')]);
    const got = fs.readFileSync(await dl.path());
    assert.equal(require('crypto').createHash('sha256').update(got).digest('hex'), pdf.sha256, 'attachment saved byte for byte');
    assert.equal(dl.suggestedFilename(), pdf.filename, 'attachment name');
    assert.ok(/Pictures and styles from the web, not loaded: 1/.test(await pg.$eval('.ev-notes', (e) => e.textContent)), 'tracking picture counted');
    // nested: an attached email opened and back
    [cls, st] = await openFile(pg, path.join(ENGINE_SAMPLES, 'made/forwarded-rfc822.eml'));
    await pg.click('[data-nested]'); await until(pg, () => document.getElementById('ev-subject')?.textContent === '원본 메일', 'the attached email');
    assert.ok(await pg.$('#ev-back'), 'back button');
    await pg.click('#ev-back'); await until(pg, () => !document.getElementById('ev-back'), 'back to the outer email');
    // ZIP of several attachments
    [cls, st] = await openFile(pg, path.join(ENGINE_SAMPLES, 'made/lf-unclosed-uuencode.eml'));
    const [z] = await Promise.all([pg.waitForEvent('download'), pg.click('#ev-zip')]);
    const zb = fs.readFileSync(await z.path());
    assert.ok(zb.slice(0, 4).toString('hex') === '504b0304' && zb.includes(Buffer.from('hello.txt')) && zb.includes(Buffer.from('odd.bin')), 'ZIP of the attachments');
    // print: the message goes to the frame; nothing breaks
    await pg.click('#ev-print'); await pg.waitForTimeout(400);
    // text saved with the header lines
    const txt = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#ev-msg a.dl')].find((x) => /\.txt$/.test(x.getAttribute('download'))).href)).text());
    assert.ok(/^From: Sample Sender <sender@example\.org>\nTo: Sample Reader <reader@example\.net>\nDate: .*\nSubject: LF only\n\nBody with LF line ends\.\n/.test(txt), 'saved text: ' + txt.slice(0, 200));
    // TNEF and encrypted: said, kept as files
    await openFile(pg, path.join(ENGINE_SAMPLES, 'made/tnef-calendar.eml'));
    assert.ok(/winmail\.dat \(Outlook's TNEF wrapper\) is listed as a file but not opened/.test(await pg.$eval('.ev-notes', (e) => e.textContent)), 'TNEF said');
    await openFile(pg, path.join(ENGINE_SAMPLES, 'made/smime-encrypted.eml'));
    assert.ok(/This email is encrypted \(S\/MIME\)/.test(await pg.$eval('.ev-notes', (e) => e.textContent)) && /encrypted part/.test(await pg.$eval('.ev-att-list', (e) => e.textContent)), 'encrypted said, part listed');
    await openFile(pg, path.join(ENGINE_SAMPLES, 'made/flowed-delsp.eml'));
    assert.ok((await frameText(pg)).includes('This paragraph was wrapped by the sender at two places so it reads as one line.'), 'format=flowed joined');
    await ctx.close();
    out.push('.msg: subject, the PDF attachment saved byte for byte under its name, the tracking picture counted; an attached email opened and back; ZIP of attachments; print; text saved with its header lines; winmail.dat and S/MIME said and listed as files; format=flowed joined');
  }

  { // mbox: the list, pages, one email, .eml saved; 100,000 emails
    const [ctx, pg] = await open();
    let [cls, st] = await openFile(pg, path.join(DEV, 'box.mbox'));
    assert.ok(/\bok\b/.test(cls) && /166 emails in the list below/.test(st), 'mbox: ' + st);
    assert.equal(await pg.$$eval('.ev-row', (l) => l.length), 100, 'first page of 100');
    await pg.click('[data-page="1"]'); await until(pg, () => document.querySelectorAll('.ev-row').length === 66, 'page 2');
    await pg.click('.ev-row[data-row="165"]'); await until(pg, () => document.getElementById('ev-subject')?.textContent === 'quoting', 'the picked email');
    assert.ok((await frameText(pg)).includes('From the start of a line.'), '">From" unquoted');
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#ev-raw')]);
    assert.ok(fs.readFileSync(await dl.path(), 'utf8').includes('\nFrom the start of a line.'), '.eml saved from the mbox');
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.$eval('#ev-box', (e) => e.scrollIntoView()); await pg.screenshot({ path: path.join(shots, 'email-file-viewer-mbox-1280.png') }); }
    // 100,000 emails: the list stays usable
    const big = path.join(DEV, 'big.mbox');
    const fd = fs.openSync(big, 'w');
    for (let k = 0; k < 100000; k += 1000) { let s = ''; for (let j = k; j < k + 1000; j++) s += `From sender${j}@example.org Tue Dec  1 09:00:00 2026\nFrom: Sender ${j} <sender${j}@example.org>\nSubject: Message ${j + 1}\nDate: Tue, 01 Dec 2026 09:00:00 +0000\n\nBody ${j + 1}.\n\n`; fs.writeSync(fd, s); }
    fs.closeSync(fd);
    const t0 = Date.now();
    await pg.setInputFiles('#file', big); await pg.click('#run');
    let worst = 0;
    while (!(await pg.$('#status.ok, #status.err'))) { const a = Date.now(); await pg.evaluate(() => 1); worst = Math.max(worst, Date.now() - a); await pg.waitForTimeout(20); }
    const ms = Date.now() - t0;
    assert.ok(/100,000 emails/.test(await pg.$eval('#status', (e) => e.textContent)), '100,000 listed');
    await pg.fill('#ev-page', '1000'); await pg.click('#ev-goto button'); await until(pg, () => /Emails 99,901 to 100,000 of 100,000/.test(document.getElementById('ev-range')?.textContent || ''), 'last page');
    await pg.click('.ev-row[data-row="99999"]'); await until(pg, () => document.getElementById('ev-subject')?.textContent === 'Message 100000', 'the last email');
    assert.ok(worst < 500, `the page answered within ${worst} ms while 100,000 emails were read`);
    await ctx.close();
    out.push(`mbox: 166 emails in pages of 100, one picked and shown, ">From" unquoted, saved as .eml; 100,000 emails listed in ${ms} ms (page answered within ${worst} ms), last page and last email opened`);
  }

  { // bad files: a sentence each, the page stays alive, the next file opens; the reader failing to load
    const [ctx, pg] = await open();
    const good = g(cases[0].file);
    const te = (s) => Buffer.from(s);
    const deep = 'From: a@example.org\r\n' + Array.from({ length: 10000 }, (_, k) => `Content-Type: multipart/mixed; boundary=b${k}\r\n\r\n--b${k}\r\n`).join('') + 'x\r\n';
    const line = path.join(DEV, 'line.eml'); { const b = Buffer.alloc(50 * 1024 * 1024 + 64, 97); te('From: a@example.org\r\nSubject: long\r\n\r\n').copy(b); fs.writeFileSync(line, b); } // one 50 MB line
    const sparse = (name, size) => { const p = path.join(DEV, name); const f = fs.openSync(p, 'w'); fs.writeSync(f, 'From a@example.org Tue Dec  1 09:00:00 2026\nFrom: a@example.org\nSubject: big\n\nx\n'); fs.ftruncateSync(f, size); fs.closeSync(f); return p; };
    const bad = [
      [{ name: 'empty.eml', mimeType: 'message/rfc822', buffer: Buffer.alloc(0) }, /empty\.eml is empty \(0 bytes\)/],
      [{ name: 'deep.eml', mimeType: 'message/rfc822', buffer: te(deep) }, /deep\.eml has more levels of parts inside parts than this tool reads/],
      [{ name: 'fake.msg', mimeType: 'application/vnd.ms-outlook', buffer: Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600, 7)]) }, /fake\.msg could not be read as an email; it may be damaged/],
      [{ name: 'mail.msg', mimeType: 'application/vnd.ms-outlook', buffer: Buffer.concat([Buffer.from('2142444e', 'hex'), Buffer.alloc(600)]) }, /an Outlook data file \(\.pst or \.ost\)/],
      [{ name: 'notes.eml', mimeType: 'message/rfc822', buffer: te('just some words\nno header lines') }, /notes\.eml does not look like an email/],
      [{ name: 'nob.eml', mimeType: 'message/rfc822', buffer: te('From: a@example.org\r\nSubject: s\r\nContent-Type: multipart/mixed\r\n\r\nbody\r\n') }, /^Done/],
      [line, /^Done/],
      [sparse('huge.mbox', 9 * 1024 ** 3), /huge\.mbox is larger than the 8\.00 GB this tool reads for a mailbox/],
      [sparse('two-gb.mbox', 2 * 1024 ** 3 + 5), /two-gb\.mbox: an email in it is 2\.00 GB, larger than the 512\.00 MB this tool reads for one email/],
    ];
    const said = [];
    for (const [f, re] of bad) {
      const t0 = Date.now();
      const [, st] = await openFile(pg, f);
      assert.ok(re.test(st.replace(/^The task did not finish\. /, '')), `${f.name || path.basename(f)}: ${st.slice(0, 300)}`);
      said.push(`${f.name || path.basename(f)} ${Date.now() - t0} ms`);
      const [c2, s2] = await openFile(pg, good);
      assert.ok(/\bok\b/.test(c2), `after ${f.name || path.basename(f)} the next file opens: ${s2}`);
    }
    await ctx.close();
    // the reader does not load (cut connection, or a broken file): a sentence, and a fresh reader for the next file
    const [ctx2, pg2] = await open({}, { label: 'email-file-viewer reader blocked', init: () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); } });
    await ctx2.route(/mail-worker/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'throw new Error("broken reader")' }));
    const errs = errors.length;
    let [, st] = await openFile(pg2, good);
    assert.ok(/The email reader of this page could not be downloaded|The email reader stopped unexpectedly/.test(st), 'reader broken: ' + st);
    errors.splice(errs); // the thrown error of the stand-in reader is the point of this check
    await ctx2.unroute(/mail-worker/);
    const [c3, s3] = await openFile(pg2, good);
    assert.ok(/\bok\b/.test(c3), 'a fresh reader after a broken one: ' + s3);
    await ctx2.close();
    out.push(`bad files: ${said.join(', ')}; each with its sentence and the next file opened; a reader that fails to load gives a sentence and the next press loads a fresh one`);
  }

  { // data saving: nothing ahead of time
    const [ctx, pg, reqs] = await open({}, { label: 'email-file-viewer save-data', init: () => { Object.defineProperty(navigator, 'connection', { value: { saveData: true } }); } });
    await pg.waitForTimeout(1500);
    assert.deepEqual(reqs.filter((u) => /mail-worker|\/mail\/(index|mime|msg|mbox|safe-html)|xslt-frame|fflate/.test(u)), [], 'save-data: nothing fetched before a file is chosen');
    const [cls] = await openFile(pg, g(cases[1].file));
    assert.ok(/\bok\b/.test(cls), 'save-data: opens when chosen');
    await ctx.close();
    out.push('data saving on: the reader and the frame are fetched when a file is chosen, not before');
  }

  { // screens: 1280, 360 and 320 px, light and dark; axe in each state; sideways scroll; the frame as tall as the message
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
      await pg.setInputFiles('#file', g(cases.find((c) => c.structure === 'related' && c.charset === 'euc-kr').file)); await ax('chosen');
      await pg.click('#run'); await pg.waitForSelector('#status.ok'); await shown(pg); await ax('email shown');
      const fh = await pg.$eval('.ev-frame', (f) => f.getBoundingClientRect().height), ch = await (await frame(pg)).evaluate(() => document.documentElement.scrollHeight);
      assert.ok(Math.abs(fh - Math.max(120, ch + 2)) <= 2, `${w} px: frame ${fh} px for ${ch} px of message`);
      if (shots) { await pg.emulateMedia({ colorScheme: 'light' }); await pg.$eval('#ev-msg', (e) => e.scrollIntoView()); await pg.screenshot({ path: path.join(shots, `email-file-viewer-html-${w}.png`), fullPage: false }); }
      await openFile(pg, path.join(DEV, 'box.mbox')); await ax('mbox list');
      if (shots && w === 360) { await pg.emulateMedia({ colorScheme: 'light' }); await pg.$eval('#ev-box', (e) => e.scrollIntoView()); await pg.screenshot({ path: path.join(shots, 'email-file-viewer-mbox-360.png') }); }
      await openFile(pg, { name: 'notes.eml', mimeType: 'message/rfc822', buffer: Buffer.from('no headers here') }); await ax('error');
    };
    if (shots) fs.mkdirSync(shots, { recursive: true });
    for (const [w, h, mobile] of [[1280, 900, false], [360, 740, true], [320, 640, true]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile });
      await states(pg, w);
      await ctx.close();
    }
    out.push('1280, 360 and 320 px, light and dark: axe 0 (wcag2a to wcag22aa and best practice) with nothing chosen, a file chosen, an email shown, an mbox list and an error; no sideways scroll; the frame as tall as the message');
  }

  { // the page text and its research folder
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Pictures from the web in a message are not loaded, and winmail.dat, encrypted mail and Outlook .pst files are not opened.</p>'), 'one-line limit above the tool');
    const own = (html.match(/<article class="article">([\s\S]*?)<\/article>/) || [, ''])[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['0 network requests', '.pst', 'winmail.dat', 'Python', 'mbox', 'Chromium 128']) assert.ok(own.includes(must), `email-file-viewer page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|best|guarantee[ds]?|any (browser|OS|system|computer)|every (browser|version))\b/i;
    assert.ok(!banned.test(own), 'email-file-viewer page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    for (const f of ['SOURCES.md', 'make_samples.py', 'judge.py', 'measure.mjs', 'weight.cjs', 'grid.csv', 'mbox.csv', 'msg.csv', 'summary.md', 'weight.csv']) {
      const r = await fetch(`${base}/research/email-file-viewer/${f}`);
      assert.equal(r.status, 200, `research/email-file-viewer/${f} is published`);
    }
    out.push('page text: the limit line, the measured words, no unbacked claims; research folder published');
  }
  fs.rmSync(DEV, { recursive: true, force: true });
  results.push(...out.map((x) => 'email-file-viewer: ' + x));
}

module.exports = { emlChecks, samples };

if (require.main === module) { // alone: node tests/eml-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await emlChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('EML E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('EML E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
