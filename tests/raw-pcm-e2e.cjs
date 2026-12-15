// Browser checks for Raw PCM to WAV, on the made-up raw files of research/raw-pcm-to-wav/make_samples.mjs (made into a
// temporary folder, with what each file really is in truth.json). Every WAV the page saves is read back by
// research/raw-pcm-to-wav/check.py (a second reader in Python with Python's wave module, nothing shared with the page),
// and by ffprobe and afinfo when they are installed. Called from e2e.cjs (sections raw-pcm-to-wav and
// raw-pcm-to-wav-node), or alone on a built site: node tests/raw-pcm-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/raw-pcm-to-wav');
const ID = 'raw-pcm-to-wav';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./raw-pcm-samples.cjs');

function rawPcmNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'raw-pcm.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/raw-pcm.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}
const has = (cmd) => spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
const KIND = (t) => (t.length > 4 && /(le|be)$/.test(t) ? t.slice(0, -2) : t);
const ORDER = (t) => (/(le|be)$/.test(t) && t.length > 4 ? t.slice(-2) : null);

async function rawPcmChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false), TRUTH = JSON.parse(fs.readFileSync(path.join(DEV, 'truth.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rawpcm-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error' && !(revoked && /ERR_FILE_NOT_FOUND/.test(m.text()))) errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  // the test's own revoked Blob address (Listen on a WAV the browser cannot open): the load error it causes is not the page's
  let revoked = false;
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const drawn = (pg) => until(pg, () => !!document.querySelector('#pcm-wave.drawn, #pcm-error'), 'the picture of the whole file');
  const choose = async (pg, f) => { await pg.setInputFiles('#file', f); await drawn(pg); };
  const pick = async (pg, t, rate, skip = 0) => {
    await pg.selectOption('#pcm-type', KIND(t.type || t));
    if (ORDER(t.type || t)) await pg.selectOption('#pcm-order', ORDER(t.type || t));
    await pg.selectOption('#pcm-ch', String(t.channels));
    await pg.fill('#pcm-rate', String(rate)); await pg.$eval('#pcm-rate', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
    await pg.fill('#pcm-skip', String(skip)); await pg.$eval('#pcm-skip', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
  };
  let saved = 0;
  const save = async (pg) => {
    const [dl] = await Promise.all([pg.waitForEvent('download', { timeout: 120000 }), pg.click('#run')]);
    await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 });
    const f = path.join(tmp, `${++saved}-${dl.suggestedFilename()}`); await dl.saveAs(f);
    return { file: f, name: dl.suggestedFilename(), result: await pg.$eval('#pcm-result', (e) => e.textContent), status: await pg.$eval('#status', (e) => e.textContent) };
  };
  try {
  { // every made-up file: the first estimate is the true reading; set its rate, save, and read the WAV back elsewhere
    const [ctx, pg] = await open();
    const cases = [];
    let first = 0;
    for (const t of TRUTH) {
      await choose(pg, D(t.file));
      const est = await pg.$eval('#pcm-est-list li', (li) => li.querySelector('.pcm-est-what').textContent);
      const inUse = await pg.evaluate(() => [document.querySelector('#pcm-type').value, document.querySelector('#pcm-order').value, document.querySelector('#pcm-ch').value]);
      if (inUse[0] === KIND(t.type) && (!ORDER(t.type) || inUse[1] === ORDER(t.type)) && inUse[2] === String(t.channels)) first++;
      else errors.push(`${ID}: ${t.file}: the boxes hold ${inUse.join('/')}, the first estimate "${est}", not ${t.type}/${t.channels}`);
      // the rate: from a name such as -16k, else 8,000 Hz for mu-law and A-law, else 44,100 Hz, and the line says which
      const rateSaid = await pg.$eval('#pcm-rate-said', (e) => e.textContent), inName = /-(\d+)k\.raw$/.exec(t.file);
      assert.ok(inName ? rateSaid.startsWith(`${(Number(inName[1]) * 1000).toLocaleString('en-US')} Hz from the file name`) : /law$/.test(t.type) ? /G\.711/.test(rateSaid) : /holds none/.test(rateSaid), `${t.file}: ${rateSaid}`);
      await pick(pg, t, t.rate);
      const s = await save(pg);
      assert.ok(/^Done/.test(s.status), `${t.file}: ${s.status}`);
      assert.equal(s.name, `${t.file.replace(/\.raw$/, '')}-${t.type}-${t.channels}ch-${t.rate}hz.wav`, `${t.file}: the WAV's name`);
      assert.ok(s.result.includes(`Chosen: `) && s.result.includes(`${t.rate.toLocaleString('en-US')} Hz, from byte 0.`), `${t.file}: ${s.result}`);
      assert.ok(t.type.endsWith('be') ? /opposite order/.test(s.result) : t.type === 's8' ? /top bit/.test(s.result) : /as they are/.test(s.result), `${t.file}: what was done to the bytes: ${s.result}`);
      cases.push({ wav: s.file, raw: D(t.file), type: t.type, channels: t.channels, rate: t.rate, skip: 0 });
    }
    // with bytes skipped (and so a part frame at the end): 7 bytes of the 16-bit stereo music
    { const t = TRUTH.find((x) => x.file === 's16le-stereo-music.raw'); await choose(pg, D(t.file)); await pick(pg, t, t.rate, 7); const s = await save(pg);
      assert.ok(/The last 1 bytes|The last byte|The last 3 bytes/.test(s.result) || /left out/.test(s.result), `skip 7: ${s.result}`);
      assert.ok(s.result.includes('from byte 7.'), `skip 7: ${s.result}`);
      cases.push({ wav: s.file, raw: D(t.file), type: t.type, channels: t.channels, rate: t.rate, skip: 7 }); }
    assert.equal(first, TRUTH.length, `the first estimate was the true reading for ${first} of ${TRUTH.length} files`);
    const list = path.join(tmp, 'cases.json'); fs.writeFileSync(list, JSON.stringify(cases));
    const c = spawnSync('python3', ['-I', path.join(RES, 'check.py'), list], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const rows = c.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const row of rows) assert.ok(row.ok, `check.py ${path.basename(row.wav)}: ${row.problems.join('; ')}`);
    assert.equal(c.status, 0, 'check.py: ' + c.stderr); assert.equal(rows.length, cases.length);
    let probed = 0, af = 0;
    if (has('ffprobe')) for (const k of cases) { const p = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', k.wav], { encoding: 'utf8' }).stdout).streams[0]; assert.equal(p.channels, k.channels, `ffprobe ${k.wav}`); assert.equal(Number(p.sample_rate), k.rate, `ffprobe ${k.wav}`); probed++; }
    if (process.platform === 'darwin' && has('afinfo')) for (const k of cases) { const r = spawnSync('afinfo', [k.wav], { encoding: 'utf8' }); assert.equal(r.status, 0, `afinfo ${k.wav}: ${r.stdout}`); af++; }
    await ctx.close();
    out.push(`${TRUTH.length} files: first estimate right ${first}/${TRUTH.length}; ${cases.length} saved WAVs: check.py ${rows.length}/${cases.length} without a problem, ffprobe ${probed}, afinfo ${af}`);
  }
  { // play: a part is played, a change while playing plays it again with the new reading; the rate from the name; Listen
    // under the saved WAV: the browser's own player for 16-bit, and the sentence for mu-law (Chromium does not play it)
    const [ctx, pg] = await open();
    const named = path.join(tmp, 'call-16k.raw'); fs.copyFileSync(D('s16le-mono-speech-16k.raw'), named);
    await choose(pg, named);
    assert.equal(await pg.$eval('#pcm-rate', (e) => e.value), '16000', 'rate from the name');
    assert.ok(/from the file name \(“16k”\)/.test(await pg.$eval('#pcm-rate-said', (e) => e.textContent)), 'rate from the name said');
    assert.equal(await pg.$eval('.pcm-preset[data-rate="16000"]', (e) => e.getAttribute('aria-pressed')), 'true', 'the 16,000 button is pressed');
    const played = () => pg.evaluate(() => Number(document.documentElement.dataset.pcmPlayed || 0));
    await pg.click('#pcm-play'); await until(pg, () => Number(document.documentElement.dataset.pcmPlayed || 0) >= 1, 'a part played');
    assert.equal(await pg.$eval('#pcm-play', (e) => e.getAttribute('aria-pressed')), 'true');
    await pg.click('.pcm-preset[data-rate="8000"]'); await until(pg, () => Number(document.documentElement.dataset.pcmPlayed || 0) >= 2, 'played again at the new rate');
    assert.equal(await pg.$eval('#pcm-rate', (e) => e.value), '8000');
    await pg.selectOption('#pcm-ch', '2'); await until(pg, () => Number(document.documentElement.dataset.pcmPlayed || 0) >= 3, 'played again with 2 channels');
    assert.ok(/stereo at 8,000 Hz/.test(await pg.$eval('#pcm-said', (e) => e.textContent)), 'the reading line follows the boxes');
    await pg.click('#pcm-play'); assert.equal(await pg.$eval('#pcm-play', (e) => e.getAttribute('aria-pressed')), 'false', 'Stop playing');
    const n = await played();
    await pg.click('.pcm-use[data-k="0"]'); // back to the first estimate
    assert.equal(await pg.$eval('#pcm-ch', (e) => e.value), '1', 'Use sets the estimate');
    assert.equal(await played(), n, 'nothing plays when not playing');
    await pg.click('.pcm-preset[data-rate="16000"]');
    await save(pg);
    await pg.click('.output .wav-listen');
    await until(pg, () => { const a = document.querySelector('.pcm-audio'); return !!a && (a.readyState >= 2 || a.hidden); }, 'the player of the 16-bit WAV');
    assert.equal(await pg.$eval('.pcm-audio', (a) => a.hidden), false, 'Chromium plays the 16-bit WAV');
    assert.equal(await pg.$eval('#output .dl-row', (e) => e.dataset.resultPreview), 'audio');
    // mu-law: Chromium played it in this test (2026-12-16), so the page makes no claim about it; the sentence for a WAV
    // the browser cannot play, made sure of by taking the link's Blob address away before Listen
    await choose(pg, D('ulaw-mono-speech-8k.raw')); await save(pg);
    revoked = true;
    await pg.evaluate(() => URL.revokeObjectURL(document.querySelector('#output a.dl').href));
    await pg.click('.output .wav-listen');
    await until(pg, () => { const a = document.querySelector('.pcm-audio'); return !!a && a.hidden; }, 'the player hidden for a WAV the browser could not play');
    assert.ok(/could not play ulaw-mono-speech-8k-ulaw-1ch-8000hz\.wav/.test(await pg.$eval('.pcm-noplay', (e) => e.textContent)), 'the sentence for a WAV the browser does not play');
    revoked = false;
    await ctx.close();
    out.push('Play, changes while playing (rate button, channels), Use, rate from the name; Listen plays the 16-bit WAV; a WAV the browser cannot open gets the sentence');
  }
  { // refusals: empty, skip past the end, rate out of range; then a good file in the same tab; another type skipped in words
    const [ctx, pg] = await open();
    const empty = path.join(tmp, 'empty.raw'); fs.writeFileSync(empty, '');
    await pg.setInputFiles('#file', empty); await until(pg, () => !!document.querySelector('#pcm-error'), 'the empty file');
    assert.ok(/empty\.raw is empty/.test(await pg.$eval('#pcm-error', (e) => e.textContent)));
    await choose(pg, D('s16le-mono-speech-16k.raw'));
    await pg.fill('#pcm-skip', '999999'); await pg.$eval('#pcm-skip', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
    assert.ok(/goes past the end of s16le-mono-speech-16k\.raw \(192,000 bytes\)/.test(await pg.$eval('#pcm-bad', (e) => e.textContent)), 'skip past the end');
    await pg.click('#run'); await pg.waitForSelector('#status.err');
    assert.ok(/goes past the end/.test(await pg.$eval('#status', (e) => e.textContent)), 'Save WAV says the same');
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no WAV of the reading before the refused value');
    await pg.fill('#pcm-skip', '0'); await pg.$eval('#pcm-skip', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
    assert.equal(await pg.$eval('#pcm-bad', (e) => e.hidden), true, 'the sentence goes when the box is right again');
    await pg.fill('#pcm-rate', '999'); await pg.$eval('#pcm-rate', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
    assert.ok(/at least 1,000 Hz/.test(await pg.$eval('#pcm-bad', (e) => e.textContent)), 'rate under the least');
    const wav = path.join(tmp, 'song.wav'); fs.writeFileSync(wav, 'RIFF');
    await pg.setInputFiles('#file', wav);
    assert.ok(/Skipped, not a raw audio file by its name: song\.wav/.test(await pg.$eval('#status', (e) => e.textContent)), 'a WAV is skipped in words');
    const noExt = path.join(tmp, 'take.dat'); fs.copyFileSync(D('u8-mono-speech-8k.raw'), noExt);
    await choose(pg, noExt);
    assert.ok(/8-bit unsigned/.test(await pg.$eval('#pcm-said', (e) => e.textContent)), '.dat taken');
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    await pg.click('#run'); await pg.waitForSelector('#status.ok');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID} with a file and a result: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('empty file, skip past the end, rate under the least, a .wav skipped in words, then .dat in the same tab; axe 0 light/dark');
  }
  { // the next file starts from nothing of the file before (review 2026-12-16): its rate is its own, and a Save WAV pressed
    // after a Stop or an error there saves nothing (the reading of the file before saved the new file)
    const [ctx, pg] = await open();
    await choose(pg, D('s16le-stereo-music.raw'));
    await pg.click('.pcm-preset[data-rate="16000"]');
    assert.equal(await pg.$eval('#pcm-rate', (e) => e.value), '16000');
    await choose(pg, D('s24le-mono-music.raw'));
    assert.equal(await pg.$eval('#pcm-rate', (e) => e.value), '44100', 'the next file starts at 44,100 Hz, not the 16,000 picked before');
    assert.ok(/holds none: 44,100 Hz/.test(await pg.$eval('#pcm-rate-said', (e) => e.textContent)), 'its own rate line');
    // Stop while the next file's pieces are read, then Save WAV: refused with the stop sentence, nothing saved
    const stop = await WAIT.pressWhen(pg, '#pcm-stop', WAIT.phaseText, ['#pcm-progress', 'Reading pieces'], { what: 'Stop while the pieces of the next file are read' });
    await pg.setInputFiles('#file', D('f32le-stereo-music.raw'));
    await stop.done();
    await until(pg, () => !!document.querySelector('#pcm-error'), 'the stop sentence');
    assert.ok(/Reading stopped/.test(await pg.$eval('#pcm-error', (e) => e.textContent)));
    await pg.click('#run'); await pg.waitForSelector('#status.err');
    assert.ok(/Reading stopped/.test(await pg.$eval('#status', (e) => e.textContent)), 'Save WAV after Stop says the reading stopped');
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no WAV after Stop');
    // a file read to its end, then an empty one: Save WAV says it is empty and saves nothing
    await choose(pg, D('s16le-stereo-music.raw'));
    const empty = path.join(tmp, 'none.raw'); fs.writeFileSync(empty, '');
    await pg.setInputFiles('#file', empty); await until(pg, () => !!document.querySelector('#pcm-error'), 'the empty file');
    await pg.click('#run'); await pg.waitForSelector('#status.err');
    assert.ok(/none\.raw is empty/.test(await pg.$eval('#status', (e) => e.textContent)), 'Save WAV after an empty file');
    assert.equal(await pg.$$eval('#output a.dl', (l) => l.length), 0, 'no WAV after an empty file');
    // mu-law at 8,000 Hz (G.711), then another type: the rate line says 8,000 was for G.711
    await choose(pg, D('ulaw-stereo-speech.raw'));
    assert.ok(/G\.711/.test(await pg.$eval('#pcm-rate-said', (e) => e.textContent)));
    await pg.selectOption('#pcm-type', 's16');
    assert.ok(/was set for mu-law and A-law, not for this sample type/.test(await pg.$eval('#pcm-rate-said', (e) => e.textContent)), 'the G.711 line follows the type');
    // a negative skip: its own sentence
    await pg.fill('#pcm-skip', '-1'); await pg.$eval('#pcm-skip', (e) => e.dispatchEvent(new Event('change', { bubbles: true })));
    assert.ok(/must be a whole number, 0 or more/.test(await pg.$eval('#pcm-bad', (e) => e.textContent)), 'negative skip');
    await ctx.close();
    out.push('the next file: its own rate; Save WAV after a Stop and after an empty file saves nothing; the G.711 rate line follows the type; negative skip');
  }
  { // keyboard only: picker, the boxes, Play, Save WAV, the download link
    const [ctx, pg] = await open();
    let tabs = 0; while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'file'))) await pg.keyboard.press('Tab');
    assert.ok(tabs < 40, 'keyboard: picker not reached');
    await pg.setInputFiles('#file', D('s16le-stereo-music.raw')); await drawn(pg);
    assert.equal(await pg.evaluate(() => document.activeElement.id), 'pcm-play', 'focus on Play once the file is read');
    await pg.keyboard.press('Enter'); await until(pg, () => Number(document.documentElement.dataset.pcmPlayed || 0) >= 1, 'Play by keyboard');
    const seen = []; tabs = 0;
    await pg.focus('#pcm-type');
    while (tabs++ < 40 && !(await pg.evaluate(() => document.activeElement && document.activeElement.id === 'run'))) { await pg.keyboard.press('Tab'); seen.push(await pg.evaluate(() => document.activeElement.id || document.activeElement.className)); }
    assert.ok(tabs < 40 && ['pcm-order', 'pcm-ch', 'pcm-rate', 'pcm-skip', 'pcm-from'].every((x) => seen.includes(x)), 'keyboard: ' + seen.join(','));
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.keyboard.press('Enter')]);
    assert.ok(dl.suggestedFilename().endsWith('.wav'));
    await ctx.close(); out.push('keyboard only: picker, boxes, Play, Save WAV');
  }
  { // 360, 320 and 1440 px: no sideways page scroll after choosing and after saving; the picture as wide as its box
    for (const [w, h] of [[360, 740], [320, 640], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, D('s24le-6ch-mixed.raw'));
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with a file`);
      const cw = await pg.$eval('#pcm-canvas', (c) => [c.getBoundingClientRect().width, c.parentElement.getBoundingClientRect().width]);
      assert.ok(Math.abs(cw[0] - cw[1]) < 1 && cw[0] > 200, `${w} px: the picture ${cw}`);
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 30000 });
      assert.equal(await m(), 0, `${w} px after saving`);
      assert.ok(/WAVE_FORMAT_EXTENSIBLE/.test(await pg.$eval('#pcm-result', (e) => e.textContent)), `${w} px: 6 channels, the extensible header said`);
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: no sideways page scroll with a file and after saving');
  }
  { // page text: the facts the page states that the tests here hold
    const html = await (await fetch(URL_)).text();
    const own = [/<p class="lead">([\s\S]*?)<\/p>/, /<article class="article">([\s\S]*?)<\/article>/].map((re) => (html.match(re) || [, ''])[1].replace(/<[^>]+>/g, ' ')).join(' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
    assert.ok(own.length > 3000, 'page text found');
    for (const must of ['Not tested', 'Repair WAV', 'Save WAV', 'Play', 'Stop', '30 of 36', '34', '768,000', '32 channels', 'mu-law'])
      assert.ok(own.includes(must) || (must === '32 channels' && own.includes('1 to 32 channels')), `${ID} page: missing "${must}"`);
    const banned = /\b(only tool|the only|unique|unlimited|no (file )?size limit|100 ?%|always|never|best way|guarantee[ds]?|safely|perfect|zero requests?|verified|detects? automatically|auto-?detect)\b/i;
    const hit = own.match(banned);
    assert.ok(!hit, `${ID} page: "${hit && hit[0]}"`);
    out.push('page: required facts, no banned words');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { rawPcmChecks, rawPcmNodeChecks, samples };

if (require.main === module) { // alone: node tests/raw-pcm-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await rawPcmChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('RAW PCM E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('RAW PCM E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
