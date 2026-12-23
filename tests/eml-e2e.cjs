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
// width, height, touch, and how far under the top of "Done" the message may begin (px): with 16 attachments, 40 people and
// four notes to read first, and with the same attachments and people and no such note. One window is the ceiling. Measured
// on 2026-12-23: 499 and 374 px at 1440, 777 and 553 at 360; the page before that day had 2,816 and 4,453 for the first mail
const BODY_TOP = [[1440, 900, false, 540, 410], [360, 800, true, 800, 600]];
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
  const allNotes = (pg) => pg.evaluate(() => [...document.querySelectorAll('.ev-notes li')].map((e) => e.textContent).join('\n')); // above the message, folded there, and under it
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
      assert.equal(await pg.$$eval('#output script, #output img, #output iframe, .ev-below script, .ev-below img, .ev-below iframe', (l) => l.length), 0, `${a}: no element from the text on the page`);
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
      assert.ok(/nested inside each other more than 200 levels deep/.test(await allNotes(pg)), `${name}: said`);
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
    assert.ok(/Pictures and styles from the web, not loaded: 1/.test(await allNotes(pg)), 'tracking picture counted');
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
    assert.ok(/winmail\.dat \(Outlook's TNEF wrapper\) is listed as a file but not opened/.test(await allNotes(pg)), 'TNEF said');
    await openFile(pg, path.join(ENGINE_SAMPLES, 'made/smime-encrypted.eml'));
    assert.ok(/This email is encrypted \(S\/MIME\)/.test(await allNotes(pg)) && /encrypted part/.test(await pg.$eval('.ev-att-list', (e) => e.textContent)), 'encrypted said, part listed');
    await openFile(pg, path.join(ENGINE_SAMPLES, 'made/flowed-delsp.eml'));
    assert.ok((await frameText(pg)).includes('This paragraph was wrapped by the sender at two places so it reads as one line.'), 'format=flowed joined');
    await ctx.close();
    out.push('.msg: subject, the PDF attachment saved byte for byte under its name, the tracking picture counted; an attached email opened and back; ZIP of attachments; print; text saved with its header lines; winmail.dat and S/MIME said and listed as files; format=flowed joined');
  }

  { // 2026-12-23: what is not shown is said, the copies hold what the file has, no rule of the mail writes beside an address or hides the sender
    const [ctx, pg] = await open();
    const make = (name, head, body) => { const p = path.join(DEV, name); fs.writeFileSync(p, ['From: Ann <ann\x40example.org>', 'To: bob\x40example.net', 'Date: Thu, 1 Jan 2026 09:00:00 +0900', 'Subject: ' + name, 'MIME-Version: 1.0', ...head].join('\r\n') + '\r\n\r\n' + body); return p; };
    const html = (name, body, head = []) => make(name, [...head, 'Content-Type: text/html; charset=utf-8'], body);
    const msg = (f) => path.join(ENGINE_SAMPLES, 'msg', f);
    const must = async (f) => { const [cls, st] = await openFile(pg, f); assert.ok(/\bok\b/.test(cls), `${path.basename(f)}: ${st}`); return frame(pg); };
    const notesNow = () => allNotes(pg);
    const copy = (ext) => pg.evaluate(async (x) => (await fetch([...document.querySelectorAll('.ev-actions a.dl')].find((a) => a.getAttribute('download').endsWith(x)).href)).text(), ext);

    // the address after a link: the sheets that try to write beside it or change it (the list of the engine's own test)
    const { HOSTILE, TURNING } = await import(path.join(ROOT, '../engines/mail/tests/label-sheets.mjs'));
    const LABEL = { text: ' [https://real.example/]', before: 'none', after: 'none', display: 'inline', visibility: 'visible', wide: true, color: 'rgb(85, 85, 85)', direction: 'ltr', bidi: 'isolate', fill: 'rgb(85, 85, 85)', writing: 'horizontal-tb' };
    const INHERITED = ['p{letter-spacing:-9px;text-transform:uppercase}', 'body,p{-webkit-text-fill-color:transparent!important;writing-mode:vertical-rl!important}']; // what the label would take over from the elements it is in
    for (const [k, css] of [...HOSTILE, ...TURNING, ...INHERITED].entries()) {
      const fr = await must(html(`sheet-${k}.eml`, `<style>${css}</style><div class="x"><p class="a">t <a href="https://real.example/">bank</a></p></div>`));
      const labels = await fr.evaluate(() => [...document.querySelectorAll('mail-link-url')].map((e) => { const c = getComputedStyle(e); return { text: e.textContent, before: getComputedStyle(e, '::before').content, after: getComputedStyle(e, '::after').content, display: c.display, visibility: c.visibility, wide: e.getBoundingClientRect().width > 60 && e.getBoundingClientRect().height < 60, color: c.color, direction: c.direction, bidi: c.unicodeBidi, fill: c.webkitTextFillColor, writing: c.writingMode }; }));
      // (in a line turned to vertical, an element that keeps to horizontal writing is an inline-block by the CSS rules)
      assert.deepEqual(labels, [/vertical-rl/.test(css) ? { ...LABEL, display: 'inline-block' } : LABEL], `label sheet ${k}: ${css} ${JSON.stringify(labels)}`);
    }

    // ordinary rules, the direction, hidden parts and the text after an unclosed drawing are as the sender wrote them
    let fr = await must(html('ordinary.eml', '<style>div > p{color:rgb(1, 2, 3)}@media (min-width: 1px){.m{color:rgb(4, 5, 6)}}.email-container{color:rgb(7, 8, 9)}</style><body dir="rtl"><div><p id="a">AA</p></div><b class="m" id="b">BB</b><i class="email-container" id="c">CC</i><div hidden>GONE</div><form style="display:none">GONE</form><p><a href="https://x.example/?a=1&b=2" id="l">L</a> <a href="page2.html" id="r">relative</a></p><svg><p>AFTER</p></body>'));
    assert.deepEqual(await fr.evaluate(() => [...'abc'].map((k) => getComputedStyle(document.getElementById('mail-' + k)).color).concat(getComputedStyle(document.getElementById('mail-a')).direction, document.getElementById('mail-l').getAttribute('href'), String(document.getElementById('mail-r').hasAttribute('href')), String(/GONE/.test(document.body.innerText)), String(/AFTER/.test(document.body.innerText)))),
      ['rgb(1, 2, 3)', 'rgb(4, 5, 6)', 'rgb(7, 8, 9)', 'rtl', 'https://x.example/?a=1&b=2', 'false', 'false', 'true'], 'ordinary mail: colours by rule, direction, link, relative link as text, hidden parts, text after an unclosed drawing');
    const said = await notesNow();
    assert.ok(/Links shown as plain text[^\n]*: 1\./.test(said) && /drawings \(SVG\): 1/.test(said), 'ordinary mail: what is not shown is said: ' + said);

    // print and saved HTML: the header lines, the attachments and the notes before the message, whatever the mail's rules say and leave open
    const hide = '<style>div:not(#a#b#c){display:none!important}table,tr,td,th,ul,li,p{display:none!important;color:#fff!important}body{visibility:hidden}*{direction:rtl!important;unicode-bidi:bidi-override!important}</style><p><b hidden></p><ul><li><blockquote style="display:none"><li>';
    await must(make('tail.eml', ['Sender: Sec <sec\x40example.org>', 'Reply-To: answers\x40example.org', 'Bcc: hidden\x40example.org', 'Content-Type: multipart/mixed; boundary=b'], ['', `Content-Type: text/html\r\n\r\n${hide}<b>BODY</b><img src="https://x.example/p.png">`, 'Content-Type: text/plain; name=a.txt\r\nContent-Disposition: attachment\r\n\r\nfile', 'Content-Type: text/plain; name=empty.txt\r\nContent-Disposition: attachment\r\n\r\n'].join('\r\n--b\r\n') + '\r\n--b--\r\n'));
    const blocks = () => [...document.querySelectorAll('.mail-print-head')].map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return { display: c.display, seen: c.visibility === 'visible' && r.height > 30 && [...e.querySelectorAll('th, td, li')].every((x) => x.getClientRects().length > 0 && getComputedStyle(x).color === 'rgb(0, 0, 0)' && getComputedStyle(x).direction === 'ltr' && getComputedStyle(x).unicodeBidi === 'isolate'), text: e.innerText.replace(/\s+/g, ' ').trim() }; });
    const wantBlocks = (b, what) => assert.ok(b.length === 2 && b.every((x) => x.display === 'block' && x.seen) && /From Ann <ann@example\.org> Sent by Sec <sec@example\.org> To bob@example\.net Bcc hidden@example\.org Reply to answers@example\.org Date .* Subject tail\.eml/.test(b[0].text) && /Attachments, not in this copy \(2\) a\.txt \(text\/plain, 4 B\) empty\.txt \(text\/plain, 0 B\) Notes of Email File Viewer .*not loaded: 1/.test(b[1].text), `${what}: ${JSON.stringify(b)}`);
    assert.deepEqual((await (await frame(pg)).evaluate(blocks)).map((x) => x.display), ['none', 'none'], 'the blocks are for the print only');
    await pg.emulateMedia({ media: 'print' });
    wantBlocks(await (await frame(pg)).evaluate(blocks), 'print');
    await pg.emulateMedia({ media: null });
    fs.writeFileSync(path.join(DEV, 'saved.html'), await copy('.html'));
    const sp = await ctx.newPage(); await sp.goto('file://' + path.join(DEV, 'saved.html'));
    wantBlocks(await sp.evaluate(blocks), 'saved HTML');
    await sp.close();
    const txt = await copy('.txt');
    assert.ok(/^From: Ann <ann@example\.org>\nSent by: Sec <sec@example\.org>\nTo: bob@example\.net\nBcc: hidden@example\.org\nReply to: answers@example\.org\nDate: /.test(txt) && /\nAttachments, not in this copy \(2\)\n- a\.txt \(text\/plain, 4 B\)\n- empty\.txt \(text\/plain, 0 B\)\n/.test(txt) && /\nNotes of Email File Viewer\n- /.test(txt), 'saved text: ' + txt.slice(0, 900));
    // the ZIP has as many files as its button says, the empty one too
    const zipped = async () => { const label = await pg.$eval('#ev-zip', (e) => e.textContent); const [z] = await Promise.all([pg.waitForEvent('download'), pg.click('#ev-zip')]); return [label, fs.readFileSync(await z.path()).toString('latin1').split('PK\x01\x02').length - 1]; };
    assert.deepEqual(await zipped(), ['Download all 2 attachments (ZIP)', 2], 'ZIP: as many files as the button says');
    // more recipients than the page shows: the number on the page, all of them in the copy
    await must(make('people.eml', ['Cc: ' + Array.from({ length: 700 }, (_, k) => `Person ${k} <p${k}\x40example.org>`).join(',\r\n '), 'Content-Type: text/plain'], 'BODY'));
    const ccNow = () => pg.evaluate(() => [...document.querySelectorAll('.ev-head dd')].map((e) => (e.querySelector('span') || e).textContent).find((x) => x.startsWith('Person 0')));
    assert.equal((await ccNow()).split('@example.org').length - 1, 3, '700 people in Cc: three until the button is pressed');
    await pg.click('.ev-more');
    assert.ok(/ and \d+ more$/.test(await ccNow()) && (await ccNow()).split('@example.org').length > 50 && (await copy('.txt')).match(/^Cc: .*$/m)[0].split('@example.org').length - 1 === 700, '700 people in Cc');
    // a picture that is in the mail but not drawn stays an attachment; an invitation without a name is an .ics file
    await must(make('kinds.eml', ['Content-Type: multipart/related; boundary=b'], ['', 'Content-Type: text/html\r\n\r\n<p>x</p><img src="cid:t\x40x">', 'Content-Type: image/tiff\r\nContent-ID: <t\x40x>\r\n\r\nII*', 'Content-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR'].join('\r\n--b\r\n') + '\r\n--b--\r\n'));
    assert.ok((await pg.$$eval('.ev-att-list > li .ev-att-name', (l) => l.map((e) => e.textContent))).some((n) => n.endsWith('.ics')) && !(await pg.$('.ev-pics')), 'the undrawn picture is an attachment, the invitation an .ics');

    // Outlook items: an item inside an item has no download and says why; the ZIP leaves out what the file does not hold; S/MIME
    await must(msg('ansi-rtf-embedded.msg'));
    assert.deepEqual(await pg.$eval('.ev-att-list > li', (e) => [!!e.querySelector('a[download]'), !!e.querySelector('[data-nested]'), /An Outlook item kept inside this one, not as a file/.test(e.textContent)]), [false, true, true], 'an item inside an item');
    assert.equal(await pg.$('#ev-zip'), null, 'no ZIP of nothing');
    await must(msg('attachment-kinds.msg'));
    assert.deepEqual(await zipped(), ['Download 2 of 3 attachments (ZIP)', 2], 'ZIP of an item with an attachment that is not in the file');
    fr = await must(msg('smime-opaque-signed.msg'));
    assert.ok((await fr.evaluate(() => document.body.innerText)).includes('The signed text, café.') && /This email is signed/.test(await notesNow()), 'a signed .msg shows its message');
    // a signed part next to other text: a file with its own line, and the email is not said to be signed as a whole
    const p7 = /\r?\n\r?\n([^]*)$/.exec(fs.readFileSync(path.join(ENGINE_SAMPLES, 'made/smime-opaque-signed.eml'), 'latin1'))[1].trim();
    await must(make('list.eml', ['Content-Type: multipart/mixed; boundary=b'], ['', 'Content-Type: text/plain\r\n\r\nFOOTER', `Content-Type: application/pkcs7-mime; name=smime.p7m\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=smime.p7m\r\n\r\n${p7}`].join('\r\n--b\r\n') + '\r\n--b--\r\n'));
    assert.ok(/A part of this email is signed/.test(await notesNow()) && !/This email is signed/.test(await notesNow()) && await pg.$eval('.ev-att-list > li', (e) => !!e.querySelector('a[download="smime.p7m"]') && /The signed part of the email/.test(e.textContent)), 'a signed part: ' + await notesNow());
    // the words of a form as text; a message printed as text only says what that text has not
    fr = await must(html('form.eml', '<style>input.h,[type=checkbox],form label{display:none}button{color:rgb(1, 2, 3)}</style><form><input class="h" value="GONE"><input type="checkbox"><label>GONE</label><button id="b">B</button><select><option>Small<option selected>Large</select><input type="submit" value="Order now"></form><a href="https://x.example/">go</a>'));
    assert.ok(/\u25cb Small \u25cf Large\s+Order now/.test(await fr.evaluate(() => document.body.innerText)) && !(await fr.$('select, input')) && !/GONE|\u2610/.test(await fr.evaluate(() => document.body.innerText)) && await fr.$eval('#mail-b', (e) => getComputedStyle(e).color) === 'rgb(1, 2, 3)' && /The words in form fields stay as text/.test(await notesNow()), 'the words of a form');
    await pg.click('input[name="ev-view"][value="text"]');
    await shown(pg);
    await pg.emulateMedia({ media: 'print' });
    assert.ok(/the addresses of its links are left out/.test(await (await frame(pg)).evaluate(() => [...document.querySelectorAll('.mail-print-head')].map((e) => e.innerText).join('\n'))), 'the print of the text view says what it leaves out');
    await pg.emulateMedia({ media: null });
    await must(msg('smime-encrypted.msg'));
    assert.ok(/This email is encrypted \(S\/MIME\)/.test(await notesNow()), 'an encrypted .msg says so');
    await must(msg('appointment.msg'));
    assert.ok(/not an email but another kind of item \(IPM\.Appointment\)/.test(await notesNow()), 'an appointment is said to be one');
    await must(msg('unicode-html.msg'));
    assert.ok(/^Date: .*2025/m.test(await copy('.txt')), 'the date of a .msg in the saved text');
    await ctx.close();
    out.push(`${HOSTILE.length + TURNING.length + INHERITED.length} style sheets that try to write beside a link's address, turn it around or change it: the address stands alone and visible in each; ordinary rules, direction, hidden parts and links as written; print and saved HTML with every header line, the attachments and the notes under rules that hide everything; ZIP counts; 700 recipients in the copy; Outlook items inside items, signed, encrypted and not emails`);
  }

  { // 2026-12-23, where things stand: the message right after the buttons, the attachments under it (they stood above it:
    // BODY_TOP has the numbers)
    const names = ['report.pdf', 'invoice.csv', 'photo-1.jpg', 'minutes.docx', 'data.qqq', 'setup.exe', 'odd.docx', ...Array.from({ length: 9 }, (_, k) => `scan-${k}.png`)];
    const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const types = ['application/pdf', 'text/csv', 'image/jpeg', DOCX, 'application/x-unheard-of', 'application/octet-stream', 'application/pdf', ...Array(9).fill('image/png')];
    const person = (k) => `Person ${k} <p${k}\x40example.org>`;
    const write = (name, head, body) => { const p = path.join(DEV, name); fs.writeFileSync(p, ['From: Ann Example <ann\x40example.org>', 'Date: Thu, 8 Jan 2026 09:03:00 +0900', 'Subject: Files for the meeting', 'MIME-Version: 1.0', ...head].join('\r\n') + '\r\n\r\n' + body); return p; };
    // the mail tries to hide lists, sections and the page's own blocks, and to lay itself over everything
    const HIDE = 'ul,li,section,h3,a[download],.ev-below,.ev-atts,.ev-att-list,.ev-notes,#ev-atts-h{display:none!important;visibility:hidden!important;opacity:0!important}html,body{position:fixed;inset:0;z-index:99999}';
    const many = write('layout.eml', ['To: ' + Array.from({ length: 40 }, (_, k) => person(k)).join(',\r\n '), 'Content-Type: multipart/mixed; boundary=b'],
      ['', `Content-Type: text/html; charset=utf-8\r\n\r\n<style>${HIDE}</style><p>THE MESSAGE</p><img src="https://pics.example.net/a.png" width="300" height="200"><img src="cid:gone\x40x"><img src="b.png"><script>1</script><iframe></iframe><a href="tel:1">call</a>`,
        ...names.map((n, k) => `Content-Type: ${types[k]}; name="${n}"\r\nContent-Disposition: attachment; filename="${n}"\r\n\r\nx${k}`)].join('\r\n--b\r\n') + '\r\n--b--\r\n');
    const plain = write('layout-plain.eml', ['To: ' + Array.from({ length: 40 }, (_, k) => person(k)).join(',\r\n '), 'Content-Type: multipart/mixed; boundary=b'],
      ['', 'Content-Type: text/html\r\n\r\n<p>THE MESSAGE</p>', ...names.map((n, k) => `Content-Type: ${types[k]}; name="${n}"\r\nContent-Disposition: attachment; filename="${n}"\r\n\r\nx${k}`)].join('\r\n--b\r\n') + '\r\n--b--\r\n');
    for (const [w, h, touch, max, maxPlain] of BODY_TOP) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: touch, hasTouch: touch, timezoneId: 'America/New_York' });
      const box = (s) => pg.$eval(s, (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });
      const [cls, st] = await openFile(pg, many); assert.ok(/\bok\b/.test(cls), `layout.eml: ${st}`);
      const fr = await frame(pg); await pg.waitForTimeout(200);
      const f = await box('.ev-frame'), done = await box('#status'), top = Math.round(f.top - done.top);
      assert.ok(top <= max, `${w}x${h}: the message begins ${top} px under "Done", more than ${max}`);
      assert.ok(done.top >= 0 && f.top < h, `${w}x${h}: "Done" (${done.top}) and the start of the message (${f.top}) are both in the window without scrolling`);
      // the order, on the screen and for a screen reader
      const order = ['#ev-subject', '.ev-head', '.ev-actions', '#ev-msg .ev-notes', '.ev-fold', '.ev-jump', '.ev-switch', '.ev-frame', '.ev-below > .ev-notes', '.ev-atts', '.ev-allh'];
      const seen = await pg.evaluate((l) => l.map((s) => { const e = document.querySelector(s); return e && [s, Math.round(e.getBoundingClientRect().top), Math.round(e.getBoundingClientRect().bottom), e]; }).map((x, i, all) => !x ? 'missing: ' + l[i] : i && !(x[1] >= all[i - 1][2] - 1 && all[i - 1][3].compareDocumentPosition(x[3]) & 4) ? `${x[0]} is not under ${all[i - 1][0]}` : '').filter(Boolean), order);
      assert.deepEqual(seen, [], `${w}x${h}: the order`);
      // each note once: three above the message, the others of that kind folded, the rest under it; as many as in the copy
      const lists = await pg.evaluate(() => ['#ev-msg > .ev-notes li', '.ev-fold li', '.ev-below > .ev-notes li'].map((s) => [...document.querySelectorAll(s)].map((e) => e.textContent)));
      const txt = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#ev-msg a.dl')].find((x) => /\.txt$/.test(x.getAttribute('download'))).href)).text());
      const flat = lists.flat();
      assert.deepEqual([lists[0].length, lists[1].length > 0, lists[2].length > 0, new Set(flat).size === flat.length, flat.filter((x) => !txt.includes(x))], [3, true, true, true, []], `${w}: the notes: ${JSON.stringify(lists)}`);
      assert.ok(lists[0].concat(lists[1]).some((x) => /^Pictures and styles from the web, not loaded: 1/.test(x)) && lists[0].concat(lists[1]).some((x) => /^Style rules not used/.test(x)) && lists[2].some((x) => /^Scripts and event attributes/.test(x)), `${w}: which notes stand where: ${JSON.stringify(lists)}`);
      // the line that leads to the attachments
      assert.equal(await pg.$eval('.ev-jump', (e) => e.textContent), '16 attachments: report.pdf, invoice.csv, photo-1.jpg and 13 more', 'the line above the message');
      await pg.click('.ev-jump a'); await pg.waitForTimeout(100);
      const h3 = await box('#ev-atts-h');
      assert.ok(h3.top >= 0 && h3.bottom <= h && await pg.evaluate(() => document.activeElement.id === 'ev-atts-h' && location.hash === ''), `${w}: the line leads to the list: ${JSON.stringify(h3)}`);
      // the list is in the page, not in the frame: the mail's own style sheet does hide what is in the frame, and not this
      assert.deepEqual(await fr.evaluate(() => { const d = document.body.appendChild(document.createElement('section')); d.className = 'ev-atts'; const r = getComputedStyle(d).display; d.remove(); return r; }), 'none', 'in the frame such a block would be hidden');
      const rows = await pg.$$eval('.ev-att-list > li', (l) => l.map((li) => {
        const r = (e) => e.getBoundingClientRect(), n = r(li.querySelector('.ev-att-name')), m = li.querySelector('.ev-att-meta'), b = li.querySelector('a[download]');
        b.scrollIntoView({ block: 'center' });
        const at = r(b), hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
        const nn = r(li.querySelector('.ev-att-name')), mm = r(m);
        return { name: li.querySelector('.ev-att-name').textContent, warn: !!li.querySelector('.ev-warn'), meta: m.textContent.replace(/\u00a0/g, ' '), title: m.title, seen: li.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && n.width > 0 && b.contains(hit), button: Math.round(at.height), same: nn.top < at.bottom && at.top < nn.bottom + mm.height && nn.right <= at.left, meta1: mm.top < nn.bottom - 4, end: Math.round(r(li).right - at.right), row: Math.round(r(li).height) };
      }));
      assert.deepEqual(rows.map((r) => r.name), names, `${w}: the names`);
      assert.deepEqual(rows.filter((r) => !r.seen || !r.same || r.end > 1 || r.meta1 !== !touch || (touch && r.button < 48) || (!touch && r.row > 60 && !r.warn)), [], `${w}: one file, one row, its button at the end of it: ${JSON.stringify(rows.slice(0, 7))}`);
      assert.deepEqual(rows.filter((r) => r.warn).map((r) => r.name), ['setup.exe'], 'the line under a program');
      assert.deepEqual([rows[3].meta, rows[3].title, rows[4].meta, rows[5].meta, rows[6].meta, rows[6].title], ['Word document \u00b7 2 B', DOCX, 'application/x-unheard-of \u00b7 2 B', 'application/octet-stream \u00b7 2 B', 'application/pdf \u00b7 2 B', ''], 'words for a known type, the type itself for others and where the name disagrees');
      assert.ok(txt.includes(`minutes.docx (${DOCX}, 2 B)`), 'the saved copy keeps the type as written');
      // 40 people: three, all of them after a press, three again; all of them in the copies and in the print
      const to = () => pg.$eval('.ev-more', (b) => [b.textContent, b.getAttribute('aria-expanded'), b.previousElementSibling.textContent.split('@example.org').length - 1]);
      const steps = [await to()]; for (let i = 0; i < 2; i++) { await pg.click('.ev-more'); steps.push(await to()); }
      assert.deepEqual(steps, [['and 37 more', 'false', 3], ['Show fewer', 'true', 40], ['and 37 more', 'false', 3]], `${w}: a long list of people`);
      const saved = await pg.evaluate(async () => (await fetch([...document.querySelectorAll('#ev-msg a.dl')].find((x) => /\.html$/.test(x.getAttribute('download'))).href)).text());
      const printed = await fr.evaluate(() => document.querySelector('.mail-print-head').textContent), all40 = (s) => Array.from({ length: 40 }, (_, k) => `p${k}\x40example.org`).filter((x) => !s.includes(x));
      assert.deepEqual([all40(txt), all40(saved), all40(printed)], [[], [], []], 'the copies and the print name all 40');
      // the two choices: under each other on a narrow screen, next to each other on a wide one
      const [a, b] = await pg.$$eval('.ev-switch label', (l) => l.map((e) => { const r = e.getBoundingClientRect(); return { left: Math.round(r.left), top: r.top, bottom: r.bottom }; }));
      assert.ok(touch ? a.left === b.left && b.top >= a.bottom - 1 : a.top === b.top && b.left > a.left, `${w}: the two choices: ${JSON.stringify([a, b])}`);
      if (axeSrc) for (const scheme of ['light', 'dark']) { await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc); const v = await pg.evaluate((tags) => axe.run(document, { runOnly: { type: 'tag', values: tags } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)), AXE_TAGS); assert.deepEqual(v, [], `axe ${scheme} ${w} px, 16 attachments`); }
      assert.equal(await pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), 0, `${w}: sideways scroll`);
      // the same without a note to read first
      await openFile(pg, plain); await shown(pg); await pg.waitForTimeout(200);
      const f2 = await box('.ev-frame'), top2 = Math.round(f2.top - (await box('#status')).top);
      assert.ok(top2 <= maxPlain && !(await pg.$('#ev-msg .ev-notes')) && f2.top + 120 <= h, `${w}x${h}, no notes: the message begins ${top2} px under "Done", more than ${maxPlain}, or is not in the window (${JSON.stringify(f2)})`);
      // a mail with one file, one without any, and a file that does not open after them
      await openFile(pg, write('one.eml', ['To: bob\x40example.net', 'Content-Type: multipart/mixed; boundary=b'], '--b\r\nContent-Type: text/plain\r\n\r\nx\r\n--b\r\nContent-Type: text/csv; name=a.csv\r\nContent-Disposition: attachment\r\n\r\na,b\r\n--b--\r\n'));
      assert.deepEqual([await pg.$eval('.ev-jump', (e) => e.textContent), (await pg.$$('.ev-att-list > li')).length, await pg.$('.ev-more')], ['1 attachment: a.csv', 1, null], 'one attachment');
      await openFile(pg, write('none.eml', ['To: bob\x40example.net', 'Content-Type: text/plain'], 'x'));
      assert.deepEqual([await pg.$('.ev-jump'), await pg.$('.ev-atts'), await pg.$('#ev-msg .ev-notes')], [null, null, null], 'no attachments, no line; nothing of the message before is left');
      const [bad] = await openFile(pg, { name: 'notes.eml', mimeType: 'message/rfc822', buffer: Buffer.from('no headers here') });
      assert.ok(/\berr\b/.test(bad) && await pg.evaluate(() => !document.querySelector('#ev-msg') && !document.querySelector('.ev-below').firstChild && !document.querySelector('.ev-frame:not([hidden])')), 'a file that does not open leaves nothing of the message before');
      out.push(`${w}x${h}: 16 attachments and 40 people: the message begins ${top} px under "Done" (limit ${max}), ${top2} without notes above it (limit ${maxPlain}), then notes, attachments and header fields; the line above it leads to the list; the mail's own rules do not hide the list; axe light and dark`);
      await ctx.close();
    }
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
      // files of other mail stores under their own names: the picker takes them, so that the page can say what they are
      [{ name: 'mail.pst', mimeType: '', buffer: Buffer.concat([Buffer.from('2142444e', 'hex'), Buffer.alloc(600)]) }, /mail\.pst is an Outlook data file \(\.pst or \.ost\)/],
      [{ name: 'mail.ost', mimeType: 'application/octet-stream', buffer: Buffer.concat([Buffer.from('2142444e', 'hex'), Buffer.alloc(600)]) }, /mail\.ost is an Outlook data file/],
      [{ name: 'mail.olm', mimeType: '', buffer: Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(600)]) }, /mail\.olm starts as a ZIP file does, and this tool does not read ZIP files/],
      [{ name: 'nob.eml', mimeType: 'message/rfc822', buffer: te('From: a@example.org\r\nSubject: s\r\nContent-Type: multipart/mixed\r\n\r\nbody\r\n') }, /^Done/],
      [line, /^Done/],
      [sparse('huge.mbox', 9 * 1024 ** 3), /huge\.mbox is larger than the 8 GiB this tool reads for a mailbox/],
      [sparse('two-gb.mbox', 2 * 1024 ** 3 + 5), /two-gb\.mbox: an email in it is 2,048 MiB, larger than the 512 MiB this tool reads for one email/],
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
    for (const f of ['SOURCES.md', 'make_samples.py', 'judge.py', 'dropped.py', 'measure.mjs', 'weight.cjs', 'grid.csv', 'mbox.csv', 'msg.csv', 'summary.md', 'weight.csv']) {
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
