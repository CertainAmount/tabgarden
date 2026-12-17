// Browser checks for MP3 Volume Without Re-encoding, on the files of tests/mp3-gain-make.mjs (made into a temporary
// folder). What each saved copy must be is worked out here in Node with the same engine (src/mp3-gain.js scanBlob with
// the steps): the page's copy must be those bytes; tests/mp3-gain-build.mjs readGains (a second reader, field by field)
// reads its gains, and research/mp3-volume-without-re-encoding/check.py (Python) finds no changed byte outside the gains
// and CRCs. The part played before saving (the original's samples through a gain of 2^(k/4)) is compared with the part
// played from the saved copy (decoded from the copy, no gain): the Web Audio calls are watched in the page, nothing is
// heard. Called from e2e.cjs (sections mp3-volume-without-re-encoding and mp3-volume-without-re-encoding-node), or
// alone on a built site: node tests/mp3-gain-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/mp3-volume-without-re-encoding');
const ID = 'mp3-volume-without-re-encoding';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./mp3-gain-samples.cjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hasPy = (() => { try { return spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();

function mp3GainNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'mp3-gain.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/mp3-gain.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
}

// the Web Audio calls of the page, watched: each buffer started, its loudest sample and RMS, and the gain it goes through
function watchAudio() {
  window.__plays = [];
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...a) { this.__to = to; return connect.call(this, to, ...a); };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    const b = this.buffer; let peak = 0, sum = 0, n = 0;
    for (let c = 0; c < b.numberOfChannels; c++) for (const x of b.getChannelData(c)) { const l = Math.abs(x); if (l > peak) peak = l; sum += x * x; n++; }
    const to = this.__to;
    window.__plays.push({ peak, rms: Math.sqrt(sum / Math.max(1, n)), gain: to && to.gain ? to.gain.value : 1, length: b.length, rate: b.sampleRate, channels: b.numberOfChannels });
    return start.apply(this, a);
  };
}

async function mp3GainChecks({ browser, base, results, external, errors, axeJs }) {
  const E = await import(pathToFileURL(path.join(ROOT, 'src/mp3-gain.js')).href);
  const { readGains } = await import(pathToFileURL(path.join(__dirname, 'mp3-gain-build.mjs')).href);
  const DEV = samples(false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mp3-gain-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), bytesOf = (f) => fs.readFileSync(D(f));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.addInitScript(watchAudio);
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#mg-ready, #mg-stopped'), 'the files checked');
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  // the copy the page must give: the engine's pass with the steps over the original's bytes
  const expected = async (bytes, k) => { const parts = []; const r = await E.scanBlob(new Blob([bytes]), { steps: k, whole: true, each: (b) => parts.push(Buffer.from(b)) }); return { out: Buffer.concat(parts), counts: r.counts }; };
  const pyDiff = (a, b) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), 'diff', a, b], { encoding: 'utf8' }));
  const plays = (pg) => pg.evaluate(() => window.__plays);

  try {
  { // one file: what was read; +3 dB said as 2 steps; listened to; Save: one copy, the bytes Node works out, every gain 2
    // up (readGains), no byte changed outside the gains and CRCs (check.py); the saved copy played back: its samples are
    // those played before saving times nothing (the gain then was 2^(2/4)); then -3 dB on the copy gives the original
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, D('c02-crc.mp3'));
    const t = await text(pg, '#mg-view'); filled(t, 'the file read');
    const orig = bytesOf('c02-crc.mp3'), g0 = readGains(orig);
    assert.ok(t.includes('Checked 1 of 1 file. Choose a change, listen, then press Save.') && t.includes(`${g0.frames.toLocaleString('en-US')} frames`) && t.includes(`Its ${g0.crcOk.toLocaleString('en-US')} frames carry a CRC check; each is written anew`), 'read: ' + t.slice(0, 1200));
    assert.ok(/Loudest sample: -[\d.]+ dBFS\. By this page’s decoder, it can go up \+[\d.]+ dB \(\d+ steps\) before any sample goes over full scale\./.test(await text(pg, '#mg-loud-0')), 'the loudest line: ' + await text(pg, '#mg-loud-0'));
    await pg.fill('#mg-db', '3');
    assert.equal(await text(pg, '#mg-step'), '+3.0 dB: 2 steps of 1.505 dB (MP3 changes volume only in these steps; the nearest one is used).', 'the step line');
    assert.equal(await pg.$eval('#mg-range', (r) => r.value), '2', 'the slider follows');
    await pg.click('#mg-listen-0');
    await until(pg, () => window.__plays.length === 1, 'the part played before saving');
    await pg.click('#mg-listen-0'); // stop listening
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls) && st.includes('Saved the file; it was read back with its gains as set.'), 'saved: ' + st);
    const l = await links(pg); assert.deepEqual(l.map((x) => x[0]), ['c02-crc (+3.0 dB).mp3'], 'one link, named with the change');
    const got = await blobOf(pg, l[0][1]), want = await expected(orig, 2);
    assert.equal(sha(got), sha(want.out), 'the copy is the bytes worked out in Node');
    const g1 = readGains(got);
    assert.ok(g1.frames === g0.frames && g1.gains.every((g, i) => g === (g0.gains[i] ? g0.gains[i] + 2 : 0)) && g1.crcBad === 0, 'readGains: every gain 2 up, every CRC right');
    const pa = path.join(tmp, 'c02.mp3'), pb = path.join(tmp, 'c02-up.mp3'); fs.writeFileSync(pa, orig); fs.writeFileSync(pb, got);
    if (hasPy) { const d = pyDiff(pa, pb); assert.ok(d.same_length && d.outside === 0 && d.differ > 0, 'check.py: ' + JSON.stringify(d)); }
    const done = await text(pg, '#mg-done');
    assert.equal(done, `c02-crc (+3.0 dB).mp3: +3.0 dB, ${want.counts.changed.toLocaleString('en-US')} gain values changed in ${want.counts.frames.toLocaleString('en-US')} frames. To undo, open this copy here and choose -3.0 dB: you get the original file back.`, 'the result line');
    await pg.click('#mg-result-play-0');
    await until(pg, () => window.__plays.length === 2, 'the saved copy played');
    const [before, after] = await plays(pg);
    assert.ok(Math.abs(before.gain - 2 ** 0.5) < 1e-6 && after.gain === 1, 'gains: ' + JSON.stringify([before.gain, after.gain]));
    assert.equal(after.length, before.length, 'the same part');
    for (const k of ['peak', 'rms']) assert.ok(Math.abs(before[k] * before.gain - after[k]) / after[k] < 1e-5, `${k}: played before saving ${before[k] * before.gain}, from the copy ${after[k]}`);
    assert.ok((await text(pg, '#mg-result-say-0')).startsWith(`${(after.length / after.rate).toFixed(1)} s, loudest sample `), 'the copy\'s line');
    assert.deepEqual(reqs.filter((u) => !u.startsWith(base) && !/^(blob|data):/.test(u)), [], 'no request leaves the page');
    // the copy opened here again, -3.0 dB: the original's bytes
    await pg.click('#filelist button[data-action="remove"]');
    await choose(pg, pb);
    await pg.fill('#mg-db', '-3');
    const [cls2, st2] = await start(pg);
    assert.ok(/ok/.test(cls2), 'the copy saved again: ' + st2);
    const back = await links(pg);
    assert.equal(back.length, 1); assert.equal(sha(await blobOf(pg, back[0][1])), sha(orig), '-3.0 dB on the +3.0 dB copy gives the original bytes');
    await ctx.close();
    out.push(`one file: +3 dB = 2 steps said, the copy = Node's bytes (${want.counts.changed} gains +2, CRCs right${hasPy ? ', check.py: 0 bytes outside' : ''}); played before saving x ${before.gain.toFixed(5)} = played from the copy (peak and RMS within 1e-5); -3 dB on the copy = the original`);
  }
  { // several files and files to refuse: each refusal in its sentence; +4.5 dB; the file whose gains stop at 255 said
    // before and after Save; a ZIP first and a link per copy, each copy the bytes Node works out
    const [ctx, pg] = await open();
    const ok = ['c03-mono.mp3', 'c06-mpeg2.mp3', 'd-held.mp3', 'd-joined.mp3', 'd-junk.mp3', 'd-tags.mp3'];
    const bad = { 'r-empty.mp3': 'not changed, the file is empty (0 bytes).', 'r-free.mp3': 'not changed, it is a free-format MP3', 'r-mp2.mp3': 'not changed, it is MPEG audio Layer I or II (MP1 or MP2)', 'r-tag-only.mp3': 'not changed, it holds no MP3 frames', 'r-wav.mp3': 'not changed, this is a WAV file, not MP3.', 'r-m4a.mp3': 'not changed, this is an MP4 (M4A or AAC) file, not MP3.', 'r-sync.mp3': 'not changed, no MP3 frames were found in its first 1 MiB after its tags' };
    await choose(pg, [...ok, ...Object.keys(bad)].map(D));
    const all = ok.length + Object.keys(bad).length;
    assert.ok((await text(pg, '#mg-ready')).startsWith(`Checked ${ok.length} of ${all} files.`), 'read count: ' + await text(pg, '#mg-ready'));
    const files = await text(pg, '#mg-files'); filled(files, 'the list');
    for (const [f, s] of Object.entries(bad)) assert.ok(files.includes(`${f}: ${s}`), `${f}: ` + files.slice(0, 3000));
    await pg.fill('#mg-db', '4.5');
    const k = 3, held = ok.indexOf('d-held.mp3');
    assert.ok((await text(pg, `#mg-held-${held}`)).startsWith('Some gain values would stop at 255, the most a frame holds'), 'held said before Save');
    assert.ok(files.includes('Its frames change sample rate or channels part way'), 'joined files said');
    assert.ok(files.includes('333 bytes between frames are not MP3 frames; they are copied as they are.'), 'junk said');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls) && st.includes(`Saved ${ok.length} of ${all} files`), 'saved: ' + st);
    // (the first three notes in the status line, the rest, and only the rest, in the list under the results: src/common.js
    // run; until 2026-12-16 the list held all of them, so the first three were said twice)
    const notes = await pg.$$eval('#output ul.notes li', (l) => l.map((x) => x.textContent));
    const area = await pg.evaluate(() => document.getElementById('status').textContent + '\n' + document.getElementById('output').textContent);
    for (const [f, s] of Object.entries(bad)) {
      const head = `${f}: ${s.split(',')[0]}`;
      assert.ok(notes.some((n) => n.startsWith(head)) || st.includes(head), `the notes name ${f}: ` + st.slice(0, 1500) + ' | ' + notes.join(' | ').slice(0, 2000));
      assert.equal(area.split(head).length - 1, 1, `${f}: said once in the status line and the results: ` + area.slice(0, 3000));
    }
    assert.ok(notes.length > 0 && st.includes(`(+${notes.length} more, listed below)`), 'status: ' + st.slice(0, 500));
    for (const n of notes) assert.ok(!st.includes(n), 'a listed note is not in the status line too: ' + n);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['mp3-volume-changed.zip', ...ok.map((f) => f.replace('.mp3', ' (+4.5 dB).mp3'))], 'ZIP first, then a link per copy');
    for (const [i, [, href]] of l.slice(1).entries()) {
      const w = await expected(bytesOf(ok[i]), k);
      assert.equal(sha(await blobOf(pg, href)), sha(w.out), `${ok[i]}: the copy is the bytes worked out in Node`);
    }
    const w = await expected(bytesOf('d-held.mp3'), k);
    assert.ok(w.counts.held > 0 && (await text(pg, '#mg-done')).includes(`d-held (+4.5 dB).mp3: +4.5 dB, ${w.counts.changed.toLocaleString('en-US')} gain values changed in ${w.counts.frames} frames; ${w.counts.held} stopped at 0 or 255, so choosing -4.5 dB on this copy will not give the original back exactly.`), 'held said after Save');
    const zip = await blobOf(pg, l[0][1]);
    assert.equal(zip.readUInt32LE(0), 0x04034b50, 'a ZIP');
    await ctx.close();
    out.push(`${all} files: ${ok.length} changed (each copy = Node's bytes), ${Object.keys(bad).length} refused each in its sentence, gains stopping at 255 said before and after Save; ZIP first`);
  }
  { // As loud as possible without clipping: the largest change none of the files clips with (worked out in Node from the
    // decoded loudest samples), every file's line then says no sample goes over; Lower the change for a file that would
    // clip: the loud file (over full scale already) gets 0 and is not saved again, the other is
    const { peakReader } = await import(pathToFileURL(path.join(ROOT, 'src/mp3-peak.js')).href);
    const W = await WebAssembly.compile(fs.readFileSync(path.join(ROOT, 'src/mp3peak/mp3peak.wasm')));
    const peakOf = async (f) => { const b = bytesOf(f), r = await E.scanBlob(new Blob([b])); const p = peakReader(new WebAssembly.Instance(W, {})); p.reset(0); p.push(new Uint8Array(b.subarray(r.range.start, r.range.end)), true); return p.result().peak; };
    const [ctx, pg] = await open();
    await choose(pg, [D('c02-crc.mp3'), D('c14-quiet.mp3')]);
    await pg.click('#mg-loudest');
    const most = Math.min(E.loudestSteps(await peakOf('c02-crc.mp3')), E.loudestSteps(await peakOf('c14-quiet.mp3')));
    assert.ok(most > 0, 'room to go up');
    assert.equal(await pg.$eval('#mg-db', (i) => i.value), (most * E.STEP_DB).toFixed(1), 'the change set');
    for (const i of [0, 1]) assert.ok((await text(pg, `#mg-clip-${i}`)).endsWith('By this page’s decoder, no sample goes over full scale.'), `file ${i}: ` + await text(pg, `#mg-clip-${i}`));
    await ctx.close();
    const [ctx2, pg2] = await open();
    await choose(pg2, [D('c13-loud.mp3'), D('c02-crc.mp3')]);
    assert.ok((await text(pg2, '#mg-loud-0')).startsWith('Already over full scale: the loudest sample is +'), 'the loud file: ' + await text(pg2, '#mg-loud-0'));
    await pg2.fill('#mg-db', '3');
    await pg2.check('#mg-cap');
    assert.ok((await text(pg2, '#mg-clip-0')).startsWith('This file: 0.0 dB (lowered from +3.0 dB so that it does not clip).'), 'lowered: ' + await text(pg2, '#mg-clip-0'));
    assert.ok((await text(pg2, '#mg-clip-1')).startsWith('This file: +3.0 dB.'), 'kept: ' + await text(pg2, '#mg-clip-1'));
    const [cls, st] = await start(pg2);
    assert.ok(/ok/.test(cls) && st.includes('1 file got no change (0 dB for it) and was not saved again.'), 'saved: ' + st);
    assert.deepEqual((await links(pg2)).map((x) => x[0]), ['c02-crc (+3.0 dB).mp3'], 'only the file that changes');
    await ctx2.close();
    out.push(`As loud as possible: ${(most * E.STEP_DB).toFixed(1)} dB (${most} steps, as Node works out), no file clips; Lower the change: the loud file at 0 dB, not saved`);
  }
  { // Save with no change: refused in its sentence, no link
    const [ctx, pg] = await open();
    await choose(pg, D('c08-mpeg25.mp3'));
    const [cls, st] = await start(pg);
    assert.ok(/err/.test(cls) && st.includes('Nothing to save: the change is 0 dB.'), 'no change: ' + st);
    assert.equal((await links(pg)).length, 0);
    await ctx.close();
    out.push('Save at 0 dB refused in its sentence');
  }
  { // axe light and dark with a file read, a refusal and a result
    const [ctx, pg] = await open();
    await choose(pg, [D('c04-vbr.mp3'), D('r-wav.mp3')]);
    await pg.fill('#mg-db', '-6');
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID}: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with a file, a refusal and a result');
  }
  { // 360, 320 and 1280 px: no sideways page scroll after the files are read and after Save; every control of the change
    // inside the screen's width
    for (const [w, h] of [[360, 740], [320, 640], [1280, 800]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('c02-crc.mp3'), D('d-held.mp3')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the files read`);
      const off = await pg.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('#mg-view input, #mg-view button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > vw); }).map((e) => e.id || e.className); });
      assert.deepEqual(off, [], `${w} px: controls off the screen`);
      await pg.fill('#mg-db', '1.5');
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after Save`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll, every control of the change on screen, after Save too');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { mp3GainChecks, mp3GainNodeChecks };

if (require.main === module) { // alone: node tests/mp3-gain-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await mp3GainChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MP3 VOLUME E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MP3 VOLUME E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
