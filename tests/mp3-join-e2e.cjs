// Browser checks for Join MP3 Without Re-encoding, on the files of tests/mp3-join-make.mjs (made into a temporary folder).
// What the joined file must be is worked out here in Node with the same engine (src/mp3-join.js: scanFile, planJoin,
// readTags, joinBlob with the title and chapter titles the page shows): the page's file must be those bytes, and
// research/join-mp3-without-re-encoding/check.py (Python, shares no code with the page) must find its audio frames to be
// the joined files' frames byte for byte, with the chapters in the order of the list. Called from e2e.cjs (sections
// join-mp3-without-re-encoding and join-mp3-without-re-encoding-node), or alone on a built site:
//   node tests/mp3-join-e2e.cjs [dist folder]   (SHOTS=<folder>: screenshots at 360 and 1440 px)
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/join-mp3-without-re-encoding');
const ID = 'join-mp3-without-re-encoding';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./mp3-join-samples.cjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hasPy = (() => { try { return spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();

function mp3JoinNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'mp3-join.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/mp3-join.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').filter((l) => !l.startsWith('  caught')).join('; '));
}

async function mp3JoinChecks({ browser, base, results, external, errors, axeJs }) {
  const E = await import(pathToFileURL(path.join(ROOT, 'src/mp3-join.js')).href);
  const DEV = samples(false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mp3-join-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f), bytesOf = (f) => fs.readFileSync(D(f));
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const ready = (pg) => until(pg, () => !!document.querySelector('#mj-ready, #mj-stopped'), 'the files checked');
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const values = (pg, sel) => pg.$$eval(sel, (l) => l.map((x) => x.value));
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  // the joined file the page must give: the engine over the same files in the same order, with the same title and
  // chapter titles
  const expected = async (names, title, chapters) => {
    const blobs = names.map((f) => new Blob([bytesOf(f)]));
    const list = [];
    for (const [k, b] of blobs.entries()) { try { list.push({ name: names[k], scan: await E.scanFile(b) }); } catch (e) { list.push({ name: names[k], error: { code: e.code, info: e.info } }); } }
    const plan = E.planJoin(list);
    const doc = (await E.readTags(blobs[plan.joined[0].index])).doc;
    const j = E.joinBlob(plan, blobs, doc, { title, chapters });
    return { plan, bytes: Buffer.from(await j.blob.arrayBuffer()) };
  };
  const py = (joined, inputs) => {
    const o = path.join(tmp, `joined-${crypto.randomUUID()}.mp3`); fs.writeFileSync(o, joined);
    return JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), o, ...inputs.map(D)], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  };

  try {
  { // three files that join (ffmpeg ID3v2.4, LAME ID3v2.3, LAME VBR with ID3v1 only), a mono file, a 48 kHz file and a
    // WAV named .mp3: each line of the list; the two left out with what they are; the silence at the joins; the title
    // and chapter titles from the tags; Join: the bytes Node works out, check.py: the files' frames, the chapters;
    // Listen makes a player on the link's address; no request leaves the page
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    const names = ['j01-lavc-v24.mp3', 'j02-lame-v23.mp3', 'j03-lame-vbr-v1.mp3', 'j04-mono.mp3', 'j05-48k.mp3', 'r-wav.mp3'];
    await choose(pg, names.map(D));
    const view = await text(pg, '#mj-view'); filled(view, 'the list read');
    assert.ok(view.includes('3 of 6 files will be joined, in the order of the list (MPEG-1, 44.1 kHz, stereo).'), 'ready: ' + view.slice(0, 1500));
    assert.ok(view.includes('j04-mono.mp3: not joined, it is MPEG-1, 44.1 kHz, mono, and the files joined are MPEG-1, 44.1 kHz, stereo (3 files). Joining it would need the sound encoded again'), 'the mono file: ' + view.slice(0, 3000));
    assert.ok(view.includes('j05-48k.mp3: not joined, it is MPEG-1, 48 kHz, stereo,'), 'the 48 kHz file');
    assert.ok(view.includes('r-wav.mp3: not joined, this is a WAV file, not MP3.'), 'the WAV file');
    const p0 = (await expected(names, 'x', null)).plan;
    const gapMs = Math.round(p0.seams[0].gapMs);
    assert.ok(view.includes(`At the 2 joins you will hear a short silence of ${gapMs} ms: the padding the encoder put at the end of one file`), 'the silence said: ' + view.slice(0, 3000));
    const list = await pg.$$eval('#filelist .fmeta', (l) => l.map((x) => x.textContent));
    assert.ok(/^0:02 · MPEG-1, 44\.1 kHz, stereo · 96 kbit\/s$/.test(list[0]) && /variable bit rate$/.test(list[2]), 'the lines of the list: ' + list.join(' | '));
    assert.equal(await pg.$eval('#mj-title', (x) => x.value), 'Test book', 'the title: the first file\'s album');
    assert.deepEqual(await values(pg, '#mj-chaplist input'), ['Part one', 'Part two', 'Part three'], 'the chapter titles from the three tags');
    await pg.fill('#mj-chap-1', 'Second part');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls), 'joined: ' + st);
    const l = await links(pg); assert.deepEqual(l.map((x) => x[0]), ['j01-lavc-v24 (joined).mp3'], 'one link, named from the first file');
    const got = await blobOf(pg, l[0][1]);
    const want = await expected(names, 'Test book', ['Part one', 'Second part', 'Part three']);
    assert.equal(sha(got), sha(want.bytes), 'the joined file is the bytes worked out in Node');
    if (hasPy) {
      const c = py(got, names.slice(0, 3));
      assert.ok(c.audio_same && c.toc_same && c.xing.lame && c.xing.lame.crc_ok, 'check.py: ' + JSON.stringify(c).slice(0, 600));
      assert.deepEqual(c.tag.chapters.map((x) => x.title), ['Part one', 'Second part', 'Part three'], 'check.py: the chapter titles');
      assert.equal(c.tag.title, 'Test book', 'check.py: the title');
    }
    const done = await text(pg, '#mj-done'); filled(done, 'the result');
    assert.ok(done.startsWith('Joined 3 files into j01-lavc-v24 (joined).mp3: 0:0') && done.includes(`${want.plan.frames.toLocaleString('en-US')} frames`), 'the result line: ' + done);
    assert.equal(await text(pg, '#mj-check'), `Read back: ${want.plan.frames.toLocaleString('en-US')} frames, the same sizes in the same order as in the files, one Xing header in front, no other bytes between frames.`, 'the read back');
    const tag = await text(pg, '#mj-tag');
    assert.ok(tag.startsWith('Tag: the ID3v2.4 tag of j01-lavc-v24.mp3,') && tag.includes('TRCK') && tag.endsWith('with the new title and 3 chapters.'), 'the tag line: ' + tag);
    assert.deepEqual(await pg.$$eval('#output .mj-table tbody tr', (r) => r.map((x) => [...x.cells].map((c) => c.textContent))), [['1', '0:00', 'Part one'], ['2', '0:02', 'Second part'], ['3', '0:04', 'Part three']], 'the chapters written');
    await pg.click('#mj-listen');
    await until(pg, () => { const a = document.querySelector('#mj-play'); return !!a && a.src.startsWith('blob:') && a.readyState >= 1; }, 'the player made on Listen');
    assert.equal(await pg.$eval('#mj-play', (a) => a.src), l[0][1], 'the player plays the link\'s own address');
    assert.ok(Math.abs(await pg.$eval('#mj-play', (a) => a.duration) - (want.plan.samples - want.plan.lame.delay - want.plan.lame.padding) / 44100) < 0.1, 'the player\'s length is the joined length');
    assert.deepEqual(reqs.filter((u) => !u.startsWith(base) && !/^(blob|data):/.test(u)), [], 'no request leaves the page');
    await ctx.close();
    out.push(`6 files: 3 joined (= Node's bytes${hasPy ? ', check.py: the files\' frames, the chapters' : ''}), mono, 48 kHz and WAV named each with why; ${gapMs} ms of silence said; title and chapter titles from the tags; Listen plays the link`);
  }
  { // the order: Down on the first file with the keyboard; the chapters follow the list; a piece cut from a longer file:
    // the frames after the join to it said; tags at the end of a file said
    const [ctx, pg] = await open();
    const names = ['c13-loud.mp3', 'd-cut.mp3', 'd-tags.mp3'];
    await choose(pg, names.map(D));
    await pg.focus('#filelist li:first-child button[data-action="down"]');
    await pg.keyboard.press('Enter');
    await until(pg, () => document.querySelector('#filelist li:first-child .fname bdi').textContent === 'd-cut.mp3', 'the first file moved down');
    await ready(pg);
    // the ready line is drawn new with the list; after a move its sentence also goes into a live region that stays on the
    // page (the same element each time), so a screen reader reads it (review 2026-12-12)
    const said1 = await pg.$eval('#mj-ready-said', (e) => { e.dataset.kept = '1'; return { live: e.getAttribute('aria-live'), text: e.textContent, ready: document.getElementById('mj-ready').textContent, inOptions: !!e.closest('#options') }; });
    assert.ok(said1.live === 'polite' && said1.text.trim() === said1.ready && said1.ready.startsWith('3 of 3 files will be joined') && !said1.inOptions, 'the ready sentence said in the region that stays: ' + JSON.stringify(said1));
    const order = ['d-cut.mp3', 'c13-loud.mp3', 'd-tags.mp3'];
    const p = (await expected(order, 'x', null)).plan;
    assert.equal(p.seams[0].broken, 0, 'the cut piece first: no join before it');
    await pg.focus('#filelist li:first-child button[data-action="down"]');
    await pg.keyboard.press('Enter');
    await until(pg, () => document.querySelector('#filelist li:first-child .fname bdi').textContent === 'c13-loud.mp3', 'moved back');
    const said2 = await pg.$eval('#mj-ready-said', (e) => ({ kept: e.dataset.kept, text: e.textContent }));
    assert.ok(said2.kept === '1' && said2.text !== said1.text && said2.text.trim() === said1.text.trim(), 'the same sentence again after the second move, in the same element, changed so it is read again: ' + JSON.stringify(said2));
    const p2 = (await expected(names, 'x', null)).plan, s = p2.seams[0];
    assert.ok(s.broken > 0, 'the cut piece takes bytes from before it');
    const seams = await text(pg, '#mj-seams');
    assert.ok(seams.includes(`File 2, d-cut.mp3, starts with frames that take bytes from the end of the file it was cut from (the MP3 bit reservoir): the first ${s.broken} frames after the join to it (about ${Math.round(s.brokenMs)} ms) can sound wrong`), 'the cut said: ' + seams);
    assert.ok(seams.includes('At 2 joins a file has no LAME header'), 'the silence not known at both joins of the cut piece: ' + seams);
    const notes = await text(pg, '#mj-notes');
    assert.ok(notes.includes('The tags of 1 file after the first are not copied'), 'other tags said: ' + notes);
    const titles = await values(pg, '#mj-chaplist input');
    const [cls] = await start(pg);
    assert.ok(/ok/.test(cls));
    const l = await links(pg);
    const got = await blobOf(pg, l[0][1]), want = await expected(names, await pg.$eval('#mj-title', (x) => x.value), titles);
    assert.equal(sha(got), sha(want.bytes), 'joined in the list\'s order: the bytes worked out in Node');
    if (hasPy) assert.ok(py(got, names).audio_same, 'check.py: the frames of the three files in order');
    assert.ok((await text(pg, '#mj-seams-done')).includes('File 2, d-cut.mp3, starts with frames'), 'the cut said again with the result');
    await ctx.close();
    out.push(`Down with the keyboard moves a file and the join follows the list; the cut piece: ${s.broken} frames (${Math.round(s.brokenMs)} ms) said before and after Join; = Node's bytes`);
  }
  { // one join: its silence said as "At the join" before Join and with the result (review 2026-12-12: "At the 1 joins")
    const [ctx, pg] = await open();
    await choose(pg, [D('j02-lame-v23.mp3'), D('j03-lame-vbr-v1.mp3')]);
    const seams = await text(pg, '#mj-seams');
    assert.ok(/^At the join you will hear a short silence of \d+ ms: the padding the encoder put at the end of the first file and the delay at the start of the second/.test(seams) && !/joins/.test(seams), 'one join said in the singular: ' + seams);
    const [cls] = await start(pg);
    assert.ok(/ok/.test(cls));
    const done = await text(pg, '#mj-seams-done');
    assert.ok(done.startsWith('At the join you will hear') && !/joins/.test(done), 'and with the result: ' + done);
    await ctx.close();
    out.push('one join: "At the join" before and after Join');
    // three files, the LAME header known at one join of the two: not "At the join" (review 2026-12-12)
    const [ctx3, pg3] = await open();
    await choose(pg3, [D('j02-lame-v23.mp3'), D('j03-lame-vbr-v1.mp3'), D('d-cut.mp3')]);
    const seams3 = await text(pg3, '#mj-seams');
    assert.ok(/^At 1 of the 2 joins you will hear a short silence of \d+ ms: /.test(seams3) && seams3.includes('At 1 join a file has no LAME header') && !/At the join/.test(seams3), 'one join known of two: ' + seams3);
    await ctx3.close();
    out.push('one join known of two: "At 1 of the 2 joins"');
  }
  { // files refused when read, and a file alone: each said, Join refused with its sentence
    const [ctx, pg] = await open();
    // r-mp1.mp3: 40 Layer I frames of silence (MPEG-1, 128 kbit/s, 44.1 kHz, 136 bytes each; ffmpeg reads them as MP1 in
    // tests/mp3-join.mjs A10)
    const mp1 = path.join(tmp, 'r-mp1.mp3'); { const f = Buffer.alloc(136); f.set([0xff, 0xff, 0x40, 0x00]); fs.writeFileSync(mp1, Buffer.concat(Array(40).fill(f))); }
    await choose(pg, [D('r-empty.mp3'), D('r-mp2.mp3'), D('r-sync.mp3'), mp1, D('c06-mpeg2.mp3')]);
    const v = await text(pg, '#mj-view');
    for (const s of ['r-empty.mp3: not joined, the file is empty (0 bytes).', 'r-mp2.mp3: not joined, it is MPEG audio Layer I or II (MP1 or MP2), not MP3.', 'r-mp1.mp3: not joined, it is MPEG audio Layer I or II (MP1 or MP2), not MP3.', 'r-sync.mp3: not joined, no MP3 frames were found in its first 1 MiB after its tags']) assert.ok(v.includes(s), s + ': ' + v.slice(0, 2000));
    assert.ok(v.includes('Add two or more MP3 files of the same sample rate, MPEG version and channels to join them.'), 'one file left');
    const [cls, st] = await start(pg);
    assert.ok(/err/.test(cls) && st.includes('Add two or more MP3 files'), 'Join refused: ' + st);
    assert.equal((await links(pg)).length, 0);
    await ctx.close();
    out.push('empty, MP2, MP1 and no frame in 1 MiB each said; Join with one file refused');
  }
  { // axe light and dark with files read, a refusal, a result and its player
    const [ctx, pg] = await open();
    await choose(pg, [D('c02-crc.mp3'), D('d-cut.mp3'), D('j05-48k.mp3')]);
    await start(pg);
    await pg.click('#mj-listen');
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID}: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with files, a refusal, a result and its player');
  }
  { // 360, 320 and 1440 px: no sideways page scroll with the files read and after Join; every control inside the screen
    const shots = process.env.SHOTS || '';
    for (const [w, h] of [[360, 740], [320, 640], [1440, 900]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h } });
      await choose(pg, [D('j01-lavc-v24.mp3'), D('j02-lame-v23.mp3'), D('d-cut.mp3'), D('j04-mono.mp3')]);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the files read`);
      const off = await pg.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('#options input, #options button, #filelist button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > vw); }).map((e) => e.id || e.className); });
      assert.deepEqual(off, [], `${w} px: controls off the screen`);
      if (shots && w !== 320) await pg.screenshot({ path: path.join(shots, `${w}-list.png`), fullPage: true });
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after Join`);
      if (shots && w !== 320) await pg.screenshot({ path: path.join(shots, `${w}-result.png`), fullPage: true });
      await ctx.close();
    }
    out.push('360, 320 and 1440 px: no sideways page scroll, every control on screen, after Join too');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { mp3JoinChecks, mp3JoinNodeChecks };

if (require.main === module) { // alone: node tests/mp3-join-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await mp3JoinChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MP3 JOIN E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MP3 JOIN E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
