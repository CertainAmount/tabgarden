// Browser checks for VCF to Excel, on the test files of research/vcf-to-excel/make_samples.py (made into a temporary
// folder). The browser's own TextDecoder reads the files here (tests/vcard.mjs checks the engine in Node). Each saved
// copy is judged by research/vcf-to-excel/check.py (a separate vCard reader in Python), not by the site's code.
// Called from e2e.cjs (vcfChecks), or alone on a built site: node tests/vcf-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/vcf-to-excel');
const ENC_TEXT = { 'utf-8': 'UTF-8', 'euc-kr': 'Korean (CP949, EUC-KR)', shift_jis: 'Japanese (Shift_JIS, CP932)', 'utf-16le': 'UTF-16 LE' };
const REFUSE = { empty: /is empty \(0 bytes\)/, noCards: /has no BEGIN:VCARD line/, notVcf: /is not a vCard file/ };

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-vcf-e2e-'));
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
  return dir;
}

async function vcfChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-vcf-out-'));
  const URL_ = `${base}/en/vcf-to-excel/`;
  const out = [];
  const check = (src, copy, codec, extra = []) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, '--codec', codec, ...extra], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' }));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`vcf-to-excel: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`vcf-to-excel: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  // (polls, not waitForFunction: the page's CSP has no 'unsafe-eval')
  const until = WAIT.untilFor('vcf-to-excel: ', 30000); // tests/wait.cjs
  const choose = async (pg, file) => {
    await pg.setInputFiles('#file', file);
    await until(pg, () => !!document.querySelector('#options .cx-err') || !!document.querySelector('#vc-list .cx-table'), 'the preview of ' + path.basename(typeof file === 'string' ? file : file.name));
  };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, f) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, f); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  const listText = (pg) => pg.$eval('#vc-list', (e) => e.textContent);

  { // every test file with the default settings (Automatic, .xlsx); 0 requests from choosing to saving
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    let copies = 0, refused = 0, phones = [0, 0], names = [0, 0];
    for (const [f, x] of Object.entries(EXP)) {
      await pg.goto(URL_, { waitUntil: 'networkidle' }); reqs.length = 0;
      await choose(pg, path.join(DEV, f));
      if (x.refuse) {
        assert.ok(REFUSE[x.refuse].test(await pg.$eval('#options .cx-err', (e) => e.textContent)), f + ': refused when chosen');
        const [cls, st] = await start(pg);
        assert.ok(/\berr\b/.test(cls) && REFUSE[x.refuse].test(st) && st.includes(f), `${f}: ${st}`);
        assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, f + ': no copy'); refused++; continue;
      }
      const auto = await pg.$eval('#vc-enc', (s) => s.options[0].textContent);
      assert.ok(auto.startsWith(`Automatic: ${ENC_TEXT[x.auto]} (`), `${f}: automatic encoding ${auto}`);
      assert.ok((await listText(pg)).includes(`; ${x.contacts.toLocaleString('en-US')} contacts to save.`), f + ': contacts in the summary');
      const [cls, st] = await start(pg);
      assert.ok(/\bok\b/.test(cls), `${f}: ${st}`);
      const name = f.replace(/\.vcf$/, '.xlsx');
      assert.deepEqual(await pg.$$eval('#output a.dl', (l) => l.map((a) => a.getAttribute('download'))), [name], f + ': one copy');
      const line = await pg.$eval('#output .sl-result', (e) => e.textContent);
      assert.ok(line.startsWith(`${f} → ${name}: ${x.contacts} contacts, `) && line.endsWith('so phone numbers keep a leading 0 or +.'), f + ': ' + line);
      const c = check(path.join(DEV, f), await saved(pg, name), x.codec);
      assert.ok(c.same && c.text_style && c.rows === x.contacts, `${f}: ${JSON.stringify(c)}`);
      phones = [phones[0] + c.phones_0_or_plus[0], phones[1] + c.phones_0_or_plus[1]]; names = [names[0] + c.cjk_names[0], names[1] + c.cjk_names[1]];
      if (x.photos) assert.ok(st.includes(x.photos === 1 ? '1 contact has a photo. Photos are not exported.' : `${x.photos} contacts have a photo. Photos are not exported.`), f + ': photos ' + st);
      assert.deepEqual(reqs.filter((u) => /^https?:/.test(u)), [], f + ': requests while working: ' + reqs.join(' '));
      copies++;
    }
    assert.equal(phones[0], phones[1], 'phone numbers with 0 or + kept'); assert.equal(names[0], names[1], 'CJK names kept');
    await ctx.close();
    out.push(`${copies} files as .xlsx with the default settings: the same values as check.py reads, every cell text; phone numbers with 0 or + ${phones[1]}/${phones[0]}; CJK names ${names[1]}/${names[0]}; ${refused} refused in words; 0 requests`);
  }
  { // the two CSV forms of the QP, CP949 and Shift_JIS files, and the formula note
    const [ctx, pg] = await open(); let n = 0;
    for (const f of ['s02-v21-android-qp.vcf', 's03-v21-cp949.vcf', 's04-v21-shift-jis.vcf', 's08-formula-and-markup.vcf']) {
      for (const [to, suffix, extra] of [['csv', '.csv', []], ['outlook', '-outlook.csv', ['--layout', 'outlook']]]) {
        await pg.goto(URL_, { waitUntil: 'networkidle' }); await choose(pg, path.join(DEV, f));
        await pg.check(`input[name="vc-out"][value="${to}"]`); // (round buttons since 2026-12-13)
        assert.equal(await pg.$eval('#vc-other', (e) => e.disabled), to === 'outlook', 'Other box off for Outlook');
        const [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), f + ' ' + st);
        const name = f.replace(/\.vcf$/, suffix);
        const c = check(path.join(DEV, f), await saved(pg, name), EXP[f].codec, extra);
        assert.ok(c.same && c.bom === true, `${f} ${to}: ${JSON.stringify(c)}`);
        if (to === 'csv' && f.startsWith('s08')) assert.ok(st.includes('4 cells start with =, +, - or @.'), f + ': formula note ' + st);
        n++;
      }
    }
    await ctx.close(); out.push(`${n} CSV copies (standard and Outlook) of quoted-printable, CP949, Shift_JIS and formula-like files: same values as check.py, BOM; formula note`);
  }
  { // what is left out, said in words; the Other column; a chosen encoding; hostile names and values as text; focus
    const [ctx, pg] = await open();
    await choose(pg, path.join(DEV, 's07-messy.vcf'));
    const t = await listText(pg);
    for (const must of ['7 cards (', '5 contacts to save.', 'Cards skipped because they hold nothing for the columns: 2 (card 4, 5).', 'Cards inside another card (the vCard 2.1 property that holds another person\'s card), left out: 1.', 'Lines inside a card that are not fields (they have no colon), left out: 1 (line 8).', 'Lines outside any card, left out: 1 (line 1).', 'The last card has no END:VCARD line', 'Tick Add an Other column to keep them.'])
      assert.ok(t.includes(must), 's07 notes: missing ' + must + ' in ' + t);
    await pg.focus('#vc-other'); await pg.check('#vc-other');
    await until(pg, () => /6 contacts to save\./.test(((document.getElementById('vc-list') || {}).textContent || '')), 'Other on: 6 contacts');
    assert.equal(await pg.evaluate(() => document.activeElement.id), 'vc-other', 'focus stays on the box');
    assert.ok((await listText(pg)).includes('Card skipped because it holds nothing for the columns: card 4.'), 'one card left with nothing');
    assert.ok((await pg.$$eval('.cx-table thead th', (l) => l.map((e) => e.textContent))).includes('Full name'), 'column names in the preview');
    let [cls, st] = await start(pg); assert.ok(/\bok\b/.test(cls), st);
    const co = check(path.join(DEV, 's07-messy.vcf'), await saved(pg, 'o.xlsx'), 'utf-8', ['--other']);
    assert.ok(co.same && co.rows === 6, 'Other column: ' + JSON.stringify(co));
    // CP949 read as UTF-8 by hand: said, and Automatic back gives the names again
    await choose(pg, path.join(DEV, 's03-v21-cp949.vcf'));
    await pg.selectOption('#vc-enc', 'utf-8');
    await until(pg, () => /could not be read in their encoding, shown as/.test(((document.getElementById('vc-list') || {}).textContent || '')), 'the unreadable note');
    await pg.selectOption('#vc-enc', 'auto');
    await until(pg, () => !/could not be read/.test(((document.getElementById('vc-list') || {}).textContent || '')), 'Automatic again');
    assert.ok((await pg.$$eval('.cx-table tbody td', (l) => l.map((e) => e.textContent))).includes('똠방'), 'CP949 extension syllable in the preview');
    // markup in a value and in the file name stays text
    await choose(pg, path.join(DEV, 's08-formula-and-markup.vcf'));
    assert.ok((await pg.$$eval('.cx-table tbody td', (l) => l.map((e) => e.textContent))).includes('<img src=x onerror=alert(1)>'), 'markup in a value shown as text');
    await pg.setInputFiles('#file', [{ name: '<img src=x onerror=alert(2)>.vcf', mimeType: 'text/vcard', buffer: fs.readFileSync(path.join(DEV, 's08-formula-and-markup.vcf')) }]);
    await until(pg, () => !!document.querySelector('#vc-list .cx-table') && ((document.getElementById('vc-list') || {}).textContent || '').startsWith('<img'), 'hostile name preview');
    [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls) && (await pg.$eval('#output .sl-result', (e) => e.textContent)).startsWith('<img src=x onerror=alert(2)>.vcf → '), 'hostile name: ' + st);
    assert.equal(await pg.$$eval('#options img, #output img', (l) => l.length), 0, 'no element from the name or values');
    // a .vcf the browser reports as text/x-vcard, one with no type, and other types
    await pg.setInputFiles('#file', [{ name: 'x.vcf', mimeType: 'text/x-vcard', buffer: Buffer.from('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nEND:VCARD\r\n') }]);
    await until(pg, () => !!document.querySelector('#vc-list .cx-table'), 'x-vcard typed file');
    await pg.setInputFiles('#file', [{ name: 'plain.vcf', mimeType: '', buffer: Buffer.from('BEGIN:VCARD\r\nFN:B\r\nEND:VCARD\r\n') }]);
    await until(pg, () => /no VERSION line: 1/.test(((document.getElementById('vc-list') || {}).textContent || '')), 'untyped .vcf and no VERSION');
    await pg.setInputFiles('#file', [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xx') }]);
    assert.ok(/Skipped, not a VCF file by its name or type: photo\.jpg/.test(await pg.$eval('#status', (e) => e.textContent)), 'other types skipped in words');
    // one field over the 2,000,000 the page holds (8 MB of short lines): refused in words with the limit, and the next
    // file is read (src/vcard.js MAX_FIELDS)
    await choose(pg, { name: 'many.vcf', mimeType: 'text/vcard', buffer: Buffer.from('BEGIN:VCARD\r\n' + 'A:\r\n'.repeat(2000001) + 'END:VCARD\r\n') });
    assert.match(await pg.$eval('#options .cx-err', (e) => e.textContent), /^many\.vcf has more than 2,000,000 fields \(lines such as TEL or EMAIL\), more than this tab holds at once, so it was not read\./, 'too many fields: the sentence');
    await pg.setInputFiles('#file', path.join(DEV, 's01-v30-utf8.vcf'));
    await until(pg, () => !document.querySelector('#options .cx-err') && !!document.querySelector('#vc-list .cx-table'), 'too many fields: the next file is read');
    // axe with the preview table and a result on screen, light and dark
    await choose(pg, path.join(DEV, 's01-v30-utf8.vcf')); await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} vcf-to-excel with the preview and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('left-out notes for a messy file (skipped cards, nested card, line without colon, text outside cards, no END); Other column; encoding by hand said and undone; markup in values and names as text; x-vcard and untyped .vcf taken, other types skipped; a file over 2,000,000 fields refused in words, the next one read; axe 0 light/dark');
  }
  { // keyboard only: picker, the choices, Start, then the download
    const [ctx, pg] = await open();
    const queue = []; pg.on('filechooser', (c) => queue.push(c));
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.keyboard.press('Enter'); for (let t = Date.now(); !queue.length && Date.now() - t < 10000; await pg.waitForTimeout(50));
    await queue.shift().setFiles([path.join(DEV, 's04-v21-shift-jis.vcf')]);
    await until(pg, () => !!document.querySelector('#vc-list .cx-table'), 'keyboard preview');
    const seen = []; tabs = 0;
    while (tabs++ < 25 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id)); }
    assert.ok(tabs < 25 && ['vc-enc', 'vc-out-xlsx', 'vc-other'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    await pg.keyboard.press('Enter'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
    tabs = 0; while (tabs++ < 10 && !(await pg.evaluate(() => document.activeElement && document.activeElement.matches('#output a.dl')))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 10, 'keyboard: download not reached');
    await ctx.close(); out.push('keyboard only: choose, encoding, kind of copy, Other box, Start, download');
  }
  { // 360 and 320 px: no sideways page scroll with a wide preview and after the run
    for (const [w, h] of [[360, 740], [320, 640]]) {
      const [ctx, pg] = await open({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await choose(pg, path.join(DEV, 's01-v30-utf8.vcf'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the preview`);
      await pg.tap('#run'); await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360 and 320 px: no sideways scroll with the preview and the result');
  }
  { // page text: what it does and its limits; no claims the tests do not back
    const html = await (await fetch(URL_)).text();
    assert.ok(html.includes('<p class="tool-limit">Photos are not exported, and this page does not turn a sheet back into a .vcf file. Check the names in the preview first.</p>'), 'one-line limit above the tool');
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<p class="tool-limit">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/, /<p class="measured">([\s\S]*?)<\/p>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Free, no sign-up', 'vCard', '2.1', 'RFC 6350', 'QUOTED-PRINTABLE', 'CHARSET', 'Photos are not exported', 'does not turn a sheet back', 'Outlook', '32,767', 'MiB', '0 network requests'])
      assert.ok(own.includes(must), `vcf-to-excel page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best|guarantee[ds]?|safe|any (phone|OS|system|computer)|every (phone|version)|all (phones|versions))\b/i;
    assert.ok(!banned.test(own), 'vcf-to-excel page: claim not backed by the tests: ' + (own.match(banned) || [])[0]);
    out.push('page: limit line, required facts present, no banned words');
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true });
  results.push('vcf-to-excel: ' + out.join('; '));
}
module.exports = { vcfChecks, samples };

if (require.main === module) { // alone: node tests/vcf-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await vcfChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('VCF E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('VCF E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
