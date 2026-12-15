// Browser checks for PDF Signature Check, on the 23 signed PDFs of research/pdf-signature-check/samples (made with
// OpenSSL; copied into a temporary folder). Each card's two first lines are read from the page and compared with the
// answers each sample was made to give (samples/expected.json); the report the page saves is read back; the box of what
// is not checked is on the page before and after a file; no word of a trust verdict on the screen; refusals in words and
// the next file in the same tab; offline; keyboard; 360, 320 and 1440 px (also after a whole-page screenshot); axe.
// Called from e2e.cjs (sections pdf-signature-check and pdf-signature-check-node), or alone on a built site:
// node tests/pdf-sig-e2e.cjs [dist folder]   (PSC_SHOTS=<folder>: screenshots of the tool box at 360, 320 and 1440 px)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/pdf-signature-check');
const ID = 'pdf-signature-check';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./pdf-sig-samples.cjs');

// the words of a trust verdict, none of which the page may say about a file (research/pdf-signature-check precheck §5)
const VERDICT = /\b(valid|invalid|verified|authentic|genuine|forged|fake|trusted|untrusted|legally|qualified|tamper[- ]proof|approved|safe to trust|eidas)\b/i;

function pdfSigNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pdf-sig.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/pdf-sig.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

async function pdfSigChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false);
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const expected = JSON.parse(fs.readFileSync(path.join(RES, 'samples/expected.json'), 'utf8'));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    const pk = { queue: [], waiting: null }; pg.on('filechooser', (c) => { const w = pk.waiting; if (w) { pk.waiting = null; clearTimeout(w.t); w.res(c); } else pk.queue.push(c); });
    pk.next = () => pk.queue.length ? Promise.resolve(pk.queue.shift()) : new Promise((res, rej) => { pk.waiting = { res, t: setTimeout(() => { pk.waiting = null; rej(new Error('no file picker within 10000 ms')); }, 10000) }; });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg, pk]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  // a file chosen starts the check; it has ended when the status line says ok or err
  const runs = (pg) => pg.$eval('#status', (e) => e.textContent);
  const choose = async (pg, file) => {
    const before = await runs(pg);
    await pg.setInputFiles('#file', file);
    await until(pg, (b) => { const s = document.getElementById('status'); return /\b(ok|err)\b/.test(s.className) && s.textContent !== b && !document.getElementById('run').disabled; }, 'the check', 120000, before);
  };
  const cards = (pg) => pg.$$eval('#output .psc-card', (l) => l.map((c) => ({ doc: c.dataset.doc, sig: c.dataset.sig, head: c.querySelector('h2').textContent,
    docText: c.querySelector('[data-chip=doc]').textContent, sigText: c.querySelector('[data-chip=sig]').textContent, text: c.textContent })));
  const screenText = (pg) => pg.$eval('main > .tool', (e) => e.innerText);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const notBox = (pg) => pg.$eval('#psc-not', (e) => [e.checkVisibility(), e.textContent]);

  try {
  { // every sample: the two first lines of each card as made to answer, no verdict word, no empty fill, the box always on
    // the page; no request while working
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    const [shownBefore, boxText] = await notBox(pg);
    assert.ok(shownBefore && /Not checked here/.test(boxText) && /trust/.test(boxText) && /revoked/.test(boxText) && /law/.test(boxText), 'the box of what is not checked, before a file: ' + boxText);
    let n = 0;
    for (const [f, want] of Object.entries(expected)) {
      await choose(pg, D(f));
      const got = await cards(pg);
      assert.equal(got.length, want.length, `${f}: cards`);
      want.forEach((w, i) => {
        const c = got[i], at = `${f} card ${i + 1}`;
        const doc = w.doc === 'malformed' ? 'cannot' : w.doc;
        assert.equal(c.doc, doc, `${at}: document ${c.docText}`);
        if (w.sig === 'match-or-cannot') assert.ok(c.sig === 'match' || c.sig === 'cannot', `${at}: signature ${c.sigText}`); else assert.equal(c.sig, w.sig, `${at}: signature ${c.sigText}`);
        assert.ok(c.docText.startsWith('Document: ') && c.sigText.startsWith('Signature value: '), `${at}: the two lines named`);
        assert.ok(!VERDICT.test(c.text), `${at}: a word of a trust verdict: ${c.text.match(VERDICT)}`);
        filled(c.text, at);
        n++;
      });
      const [shown] = await notBox(pg);
      assert.ok(shown, `${f}: the box of what is not checked is still on the page`);
      const all = await screenText(pg);
      assert.ok(!VERDICT.test(all.replace(boxText.trim(), '')), `${f}: a word of a trust verdict on the screen: ${all.match(VERDICT)}`);
      filled(await pg.$eval('#psc-summary', (e) => e.textContent), `${f}: summary`);
    }
    assert.deepEqual(reqs.filter((u) => /^https?:/.test(u) && !/\/assets\/|\/vendor\//.test(u) && !u.startsWith(URL_)), [], 'requests while working: ' + reqs.join(' '));
    await ctx.close();
    out.push(`${Object.keys(expected).length} samples, ${n} cards: document and signature value as each was made to answer, kept apart; no word of a trust verdict; the box of what is not checked always shown`);
  }
  { // the words of the cards that matter most: added bytes and saves, the gap that hides bytes, self-signed, the chain,
    // the two clocks, DocMDP, revocation data, weak algorithms; the report saved and read back
    const [ctx, pg] = await open();
    const card1 = async (f) => { await choose(pg, D(f)); return (await cards(pg))[0]; };
    let c = await card1('s08-added-after.pdf');
    assert.ok(c.docText.includes('other changes after this signature: 407 bytes added after it in 1 later save, not only later signatures'), 's08: ' + c.docText);
    assert.ok(/Save 1 after this signature: \d+ objects? \(annotations: 1/.test(c.text), 's08: the save listed: ' + c.text.slice(0, 2000));
    c = await card1('s17-gap-hides-bytes.pdf');
    assert.ok(c.docText.includes('cannot compare: the bytes left out between the two parts come to 24,097 bytes, but the signature value takes 24,002 bytes: 95 bytes that are not the signature value are not signed.'), 's17: ' + c.docText);
    assert.equal(c.sig, 'match', 's17: the value itself matches');
    // a certificate name with U+202E and U+200B: marks on the line of what the certificate says, not the characters
    c = await card1('extra/s24-invisible-name.pdf');
    assert.ok(c.text.includes('The certificate says (its own words)name Test [U+202E]Signer[U+200B] H; organization Example [U+200B]Test Org') && !/[\u202e\u200b]/.test(c.text), 's24: the marks on the certificate line: ' + c.text.slice(0, 1500));
    c = await card1('s10-value-changed.pdf');
    assert.ok(c.sig === 'nomatch' && /^Document: unchanged since this signature\..* This does not say who made that digest: the signature value does not match the certificate\.$/.test(c.docText), 's10: the document line says it does not tell who made the digest: ' + c.docText);
    c = await card1('s01-rsa-sha256.pdf');
    assert.ok(c.text.includes('Yes: it is signed with its own key. The name in it is one its maker chose.'), 's01: self-signed said');
    assert.ok(c.text.includes('The certificate says (its own words)name Test Signer A'), 's01: the name labelled as the certificate’s: ' + c.text.slice(0, 1500));
    c = await card1('s12-chain.pdf');
    assert.ok(c.text.includes('3 certificates inside; from the signer’s up, 3 linked, each checked with the key of the next. The last is self-signed:') && c.text.includes('No trust list was used.'), 's12: the chain: ' + c.text.slice(0, 2500));
    c = await card1('s13-chain-gap.pdf');
    assert.ok(/The next issuer, .+, is not inside\./.test(c.text), 's13: the missing issuer said');
    c = await card1('s15-timestamp.pdf');
    assert.ok(/Signer’s clock \(signing time inside the signature\)\d{4}-/.test(c.text) && /Time-stamp authority’s clock\d{4}-.+Covers this signature value: yes\. The authority’s signature on it: matches its certificate’s key\./.test(c.text), 's15: the two clocks: ' + c.text.slice(0, 3000));
    c = await card1('s14-certified-p2.pdf');
    assert.ok(c.text.includes('P 2: the certifier allows filling in forms') && c.text.includes('Whether later changes keep to it is not checked here.'), 's14: DocMDP');
    c = await card1('s19-revocation-data.pdf');
    assert.ok(c.text.includes('1 CRL, 0 OCSP responses; not checked here'), 's19: revocation data: ' + c.text.slice(0, 3000));
    c = await card1('s06-rsa1024-sha1.pdf');
    assert.ok(c.text.includes('Weak algorithman RSA key of 1,024 bits') && c.text.includes('Weak algorithmSHA-1'), 's06: weak algorithms: ' + c.text.slice(-800));
    c = await card1('s22-secp256k1.pdf');
    assert.ok(c.sigText.includes('cannot check: its curve, secp256k1, is not one browsers check'), 's22: ' + c.sigText);
    c = await card1('s21-no-certificate.pdf');
    assert.ok(c.sigText.includes('cannot check: the signer’s certificate is not inside the signature.'), 's21: ' + c.sigText);
    // the report: its link first in the results, its name, the values of the screen and none of the file's bytes
    await choose(pg, D('s11-two-signatures.pdf'));
    const l = await pg.$$eval('#output a.dl', (x) => x.map((a) => [a.getAttribute('download'), a.href]));
    assert.deepEqual(l.map((x) => x[0]), ['s11-two-signatures (signature report).json'], 'one report, named after the file');
    assert.ok(await pg.$eval('#output', (o) => o.querySelector('a.dl').compareDocumentPosition(o.querySelector('.psc-card')) & Node.DOCUMENT_POSITION_FOLLOWING), 'the report link before the cards');
    const rep = JSON.parse((await blobOf(pg, l[0][1])).toString('utf8'));
    assert.equal(rep.signatures.length, 2, 'report: two signatures');
    assert.deepEqual(rep.signatures.map((s) => [s.document, s.signatureValue].map((x) => x && (x.state || x))), (await cards(pg)).map((c) => [c.doc, c.sig]), 'report: the answers of the screen');
    assert.equal(rep.file.bytes, fs.statSync(D('s11-two-signatures.pdf')).size, 'report: the file’s size');
    await ctx.close();
    out.push('the cards’ words: bytes and saves added, a gap hiding 95 bytes, self-signed, the chain and a missing issuer, two clocks, DocMDP P 2, revocation data, weak algorithms, curves and no certificate; the report first, named after the file, with the answers of the screen');
  }
  { // refusals in words, then the next file in the same tab; Stop is tested by tests/heavy-e2e.cjs on 90 MiB
    const [ctx, pg] = await open();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-psc-'));
    const notPdf = path.join(tmp, 'notes.pdf'); fs.writeFileSync(notPdf, 'hello, this is not a PDF');
    await choose(pg, notPdf);
    assert.ok((await runs(pg)).includes('notes.pdf is not a PDF: its first 1,024 bytes hold no %PDF- header.'), 'not a PDF said: ' + await runs(pg));
    const empty = path.join(tmp, 'empty.pdf'); fs.writeFileSync(empty, '');
    await choose(pg, empty);
    assert.ok((await runs(pg)).includes('empty.pdf is empty.'), 'empty said');
    const plain = path.join(tmp, 'plain.pdf'); fs.writeFileSync(plain, '%PDF-1.7\n1 0 obj\n<< >>\nendobj\n%%EOF\n');
    await choose(pg, plain);
    assert.ok((await pg.$eval('#psc-summary', (e) => e.textContent)).startsWith('plain.pdf: no signature found.'), 'no signature said');
    await choose(pg, D('s03-ecdsa-p256.pdf'));
    assert.equal((await cards(pg)).length, 1, 'after refused files the next one is checked in the same tab');
    const photo = path.join(tmp, 'photo.jpg'); fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await pg.goto(URL_, { waitUntil: 'networkidle' }); await pg.setInputFiles('#file', photo);
    await until(pg, () => /Skipped, not a PDF/.test(document.getElementById('status').textContent), 'other types skipped', 10000);
    fs.rmSync(tmp, { recursive: true, force: true });
    await ctx.close();
    out.push('refused in words: not a PDF, empty, no signature; the next file in the same tab; other types skipped');
  }
  { // offline: the worker and its imports fetched while idle, then the network cut
    const [ctx, pg] = await open();
    await pg.waitForTimeout(500);
    const tried = [];
    await ctx.setOffline(true);
    await ctx.route('**/*', (r) => { if (/^https?:/.test(r.request().url())) tried.push(r.request().url()); r.abort('internetdisconnected'); });
    await choose(pg, D('s15-timestamp.pdf'));
    assert.deepEqual((await cards(pg)).map((c) => [c.doc, c.sig]), [['same', 'match']], 'offline: the check');
    assert.deepEqual(tried, [], 'offline: requests tried');
    await ctx.close();
    out.push('offline: a signature with a time stamp checked with the network cut, no request tried');
  }
  { // keyboard only: picker, the card's digests, the report link
    const [ctx, pg, pk] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    const before = await runs(pg);
    await pg.keyboard.press('Enter');
    await (await pk.next()).setFiles([D('s01-rsa-sha256.pdf')]);
    await until(pg, (b) => { const s = document.getElementById('status'); return /\bok\b/.test(s.className) && s.textContent !== b; }, 'the check', 60000, before);
    tabs = 0; while (tabs++ < 30 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 30, 'keyboard: report link not reached');
    tabs = 0; while (tabs++ < 30 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('.psc-dig summary')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 30, 'keyboard: the digests not reached');
    await pg.keyboard.press('Enter');
    assert.ok(await pg.$eval('.psc-dig', (d) => d.open), 'keyboard: the digests opened');
    await ctx.close(); out.push('keyboard only: choose, the report link, the digests opened');
  }
  { // 360, 320 and 1440 px: no sideways page scroll, nothing over anything or cut in the cards, targets of 48 px, as
    // drawn and after a whole-page screenshot; screenshots of the tool box
    const shots = process.env.PSC_SHOTS || null;
    // (1440 with a touch screen too, 2026-12-15: a wide screen a finger can press keeps 48 px; Chromium's touch emulation
    // makes the pointer coarse, so this tries the touch side of the query, not a mouse with a touch screen beside it)
    for (const [w, h, touch] of [[360, 740, true], [320, 640, true], [1440, 900, false], [1440, 900, true]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h }, hasTouch: touch });
      await choose(pg, D('s15-timestamp.pdf'));
      await choose(pg, D('s11-two-signatures.pdf'));
      const lay = () => pg.evaluate(() => {
        const bad = [];
        const vw = document.documentElement.clientWidth;
        if (document.scrollingElement.scrollWidth - vw > 0) bad.push(`page ${document.scrollingElement.scrollWidth} wide`);
        for (const c of document.querySelectorAll('.psc-card, #psc-not, #psc-summary')) {
          const r = c.getBoundingClientRect();
          if (r.right > vw + 0.5 || r.left < -0.5) bad.push(`${c.id || c.className} outside the screen (${Math.round(r.left)}..${Math.round(r.right)})`);
          if (c.scrollWidth > c.clientWidth + 1) bad.push(`${c.id || c.className} cut sideways (${c.scrollWidth} > ${c.clientWidth})`);
        }
        // in each card, the heading, the two lines and the facts one under the other; each dt/dd inside its card
        for (const c of document.querySelectorAll('.psc-card')) {
          const kids = [...c.children].map((x) => x.getBoundingClientRect());
          for (let k = 1; k < kids.length; k++) if (kids[k - 1].bottom > kids[k].top + 0.5) bad.push(`${c.id}: part ${k} over part ${k + 1}`);
          const cr = c.getBoundingClientRect();
          for (const x of c.querySelectorAll('dt, dd, .psc-chip, h2')) { const r = x.getBoundingClientRect(); if (r.right > cr.right + 0.5) bad.push(`${c.id}: ${x.tagName} past the card's edge`); if (x.scrollWidth > x.clientWidth + 1) bad.push(`${c.id}: ${x.tagName} cut (${x.textContent.slice(0, 30)})`); }
          const dts = [...c.querySelectorAll('.psc-facts > *')].map((x) => x.getBoundingClientRect());
          for (let a = 0; a < dts.length; a++) for (let b = a + 1; b < dts.length; b++) { const p = dts[a], q = dts[b]; if (p.width && q.width && p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5) bad.push(`${c.id}: facts ${a + 1} and ${b + 1} overlap`); }
        }
        // 2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드하긴 한데" / "적절히 너가 보면서 가장 합리적인 방향으로
        // 진행해봐": with a mouse on a wide screen (the media query of style.css) Start, Choose file, download links and the
        // counted line's Stop are 40 px tall, so 39.5 there; 47.5 everywhere else (touch, narrow) and for the details summary.
        // A counted line's Stop is measured on a copy of src/heavy.js progressLine's markup (the real one shows only mid-run)
        // (and no touch screen besides, any-pointer coarse: a laptop with one keeps 48 px, 2026-12-15). The rules of
        // style.css with this query are read back, so the query tried here is the one the page uses
        const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
        const fine = matchMedia(MQ).matches;
        const sheetMq = [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))];
        const probe = document.createElement('div'); probe.className = 'live-line'; probe.innerHTML = '<p class="hint">1 of 2</p><button type="button" class="btn small" id="probe-stop-small">Stop</button><button type="button" class="btn" id="probe-stop">Stop</button>';
        document.getElementById('output').append(probe);
        const small = [...document.querySelectorAll('#run, .picker, #output a.dl, .psc-dig summary, #psc-stop, #probe-stop-small, #probe-stop')].filter((e) => e.checkVisibility()).map((e) => [e.id || e.className || e.tagName, e.getBoundingClientRect(), fine && !e.matches('.psc-dig summary') ? 39.5 : 47.5]).filter(([, r, minH]) => r.height < minH || r.width < 47.5).map(([n, r, minH]) => `${n} ${Math.round(r.width)}x${Math.round(r.height)} (want ${minH} tall)`);
        probe.remove();
        return { bad, small, fine, sheetMq, MQ };
      });
      // (the 1440 touch context as drawn only: Playwright's whole-page screenshot drops its touch emulation, after it the
      // pointer reads fine, 2026-12-15; the other contexts are tried both ways, as before)
      for (const tall of touch && w >= 1000 ? [false] : [false, true]) {
        if (tall) await pg.screenshot({ fullPage: true });
        const r = await lay(), at = `${w} px${touch && w >= 1000 ? ' touch' : ''}${tall ? ', after a whole-page screenshot' : ''}`;
        assert.deepEqual(r.bad, [], `${at}: parts over each other, cut or outside the screen: ${r.bad.join(" | ")}`);
        assert.deepEqual(r.sheetMq, [r.MQ], `${at}: style.css has its mouse-and-wide-screen rules under the query tried here`);
        assert.equal(r.fine, w >= 1000 && !touch, `${at}${touch && w >= 1000 ? ' with a touch screen' : ''}: the mouse-and-wide-screen media query ${w >= 1000 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
        assert.deepEqual(r.small, [], `${at}: targets under ${r.fine ? '40' : '48'} px: ${r.small.join(", ")}`);
      }
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await pg.locator('main > .tool').screenshot({ path: path.join(shots, `${ID}-${w}${touch && w >= 1000 ? '-touch' : ''}.png`) }); }
      await ctx.close();
    }
    out.push('360, 320 and 1440 px, as drawn and after a whole-page screenshot: no sideways scroll, no part of a card over another, cut or past its edge, targets 48 px or more on touch screens (1440 px with touch too), 40 px or more with a mouse at 1440 px (Start, Choose file, downloads, Stop); the query is the one style.css uses');
  }
  { // axe light and dark with two cards
    const [ctx, pg] = await open();
    await choose(pg, D('s11-two-signatures.pdf'));
    await pg.click('.psc-dig summary');
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with two cards: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with two cards and the digests open');
  }
  { // page text: what it does, how it was checked, its limits; no word of a trust verdict but in what it says it does not do
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'does not decide whether you should trust the signer', 'all 166 values OpenSSL gave', '25 of 25', 'OpenSSL 3.6.2', '2,048 MiB', '100 signatures', '12.8.1', 'Table 252', 'Stop', 'Sign PDF'])
      assert.ok(own.includes(must), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|best|guarantee[ds]?|safe|safely|perfect|zero requests?|no requests?|valid|invalid|verified|authentic|genuine|forged|fake|legally|qualified|tamper[- ]proof|approved)\b/i;
    assert.deepEqual(own.match(new RegExp(banned.source, 'gi')) || [], [], `${ID} page: claim not backed by the tests or a word of a trust verdict`);
    out.push('page: required facts (what it does not decide, the cross-check, the limits, the standard’s sections, Not tested), no banned words');
  }
  } finally { fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { pdfSigChecks, pdfSigNodeChecks, samples };

if (require.main === module) { // alone: node tests/pdf-sig-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await pdfSigChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF SIGNATURE CHECK E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF SIGNATURE CHECK E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
