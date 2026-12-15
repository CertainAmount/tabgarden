// Browser checks for MKV to MP4, on the files of tests/mkv-to-mp4-make.mjs (made into a temporary folder). What each MP4
// must be is worked out there in Node with the same engine (src/mkv-remux.js, both layouts): the page's file must be
// those bytes, and research/mkv-to-mp4/check_mp4.py (Python, shares no code with the page) must read it with every
// sample inside its media data. Called from e2e.cjs (sections mkv-to-mp4 and mkv-to-mp4-node), or alone on a built site:
//   node tests/mkv-to-mp4-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/mkv-to-mp4');
const ID = 'mkv-to-mp4';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./mkv-to-mp4-samples.cjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function mkvMp4NodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'mkv-mp4.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/mkv-mp4.mjs:\n' + r.stdout.slice(-4000) + r.stderr.slice(-4000));
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').slice(-1)[0]);
}

async function mkvMp4Checks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(false);
  const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mkv-mp4-out-'));
  const URL_ = `${base}/en/${ID}/`;
  const out = [];
  const D = (f) => path.join(DEV, f);
  const open = async (opts = {}) => { const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); await AB.blockAds(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`)); pg.on('console', (m) => { if (m.type() === 'error') errors.push(`${ID}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    pg.on('dialog', (d) => { errors.push(`${ID}: a dialog opened: ` + d.message()); d.dismiss(); });
    await pg.goto(URL_, { waitUntil: 'networkidle' }); return [ctx, pg]; };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const until = WAIT.untilFor(`${ID}: `, 120000, { rounds: true }); // tests/wait.cjs
  const read = (pg) => until(pg, () => !!document.querySelector('#m4-ready, #m4-stopped, #m4-error') || /None of the tracks/.test((document.querySelector('#m4-plan') || {}).textContent || '') && !document.querySelector('#m4-progress'), 'the file read');
  const choose = async (pg, f) => { await pg.setInputFiles('#file', D(f)); await read(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const checker = (bytes, name) => {
    const o = path.join(tmp, name); fs.writeFileSync(o, bytes);
    const r = spawnSync('python3', ['-I', path.join(RES, 'check_mp4.py'), o], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const j = JSON.parse(r.stdout || '{}');
    assert.ok(r.status === 0 && !j.error, `${name}: check_mp4.py did not read it: ${(r.stdout || '').slice(0, 300)} ${r.stderr.slice(0, 300)}`);
    return j;
  };
  const kinds = (e) => { const n = {}; for (const r of e.table.filter((x) => x.carry)) n[r.kind] = (n[r.kind] || 0) + 1; return Object.entries(n).map(([k, c]) => `${c} ${k}`).join(', '); };
  // one conversion: the page's MP4 must be the bytes Node made, check_mp4.py reads it, the table of what it holds
  const convert = async (pg, f, layout = 'inplace') => {
    const e = EXP[f];
    if (layout !== 'inplace') await pg.check(`#m4-layout-${layout}`);
    const [cls, st] = await start(pg);
    assert.ok(/\bok\b/.test(cls), `${f} ${layout}: status ${cls}: ${st}`);
    filled(st, `${f} status`);
    assert.ok(st.includes('Your original file was not changed.'), `${f}: the status lacks the original kept: ${st}`);
    const l = await links(pg);
    assert.equal(l.length, 1, `${f}: one link`);
    assert.equal(l[0][0], f.replace(/\.mkv$/, '.mp4'), `${f}: the MP4's name`);
    const bytes = await blobOf(pg, l[0][1]);
    assert.equal(bytes.length, e[layout].size, `${f} ${layout}: size ${bytes.length}, Node made ${e[layout].size}`);
    assert.equal(sha(bytes), e[layout].sha, `${f} ${layout}: not the bytes Node made`);
    const j = checker(bytes, `${f}-${layout}.mp4`);
    assert.equal(j.tracks.length, e[layout].tracks.length, `${f}: check_mp4.py read ${j.tracks.length} tracks`);
    const held = await pg.$$eval('#m4-held tbody tr', (rs) => rs.map((r) => [...r.cells].map((c) => c.textContent)));
    assert.deepEqual(held.map((r) => [Number(r[1]), r[3], Number(r[4].replace(/,/g, ''))]), e[layout].tracks.map((t) => [t.number, t.mp4, t.samples]), `${f}: the table of what the MP4 holds`);
    const done = await text(pg, '#m4-done'); filled(done, `${f} done`);
    assert.ok(done.includes(`${e[layout].tracks.length} of ${e.table.length} tracks`), `${f}: the done line: ${done}`);
    return { bytes, done };
  };

  try {
  { // nine tracks, five that go in (H.264, AAC, AC-3, Opus, SRT) and four that do not (ASS, PGS, Vorbis, DTS), two
    // chapters and an attached file: the table before anything is converted, each "No." with its reason, the counts of
    // what is left out; Convert: the bytes Node made, check_mp4.py, the table of what the MP4 holds, the style marks
    // taken off; no request leaves the page
    const f = 'm01-full.mkv', e = EXP[f];
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, f);
    const view = await text(pg, '#m4-view'); filled(view, 'the file read');
    assert.ok(view.includes(`5 of 9 tracks go into the MP4: ${kinds(e)}.`), 'the plan line: ' + view.slice(0, 600));
    const rows = await pg.$$eval('#m4-tracks tbody tr', (rs) => rs.map((r) => [...r.cells].map((c) => c.textContent)));
    assert.equal(rows.length, 9, 'nine rows');
    for (const [k, t] of e.table.entries()) {
      const last = rows[k][5];
      if (t.carry) assert.ok(last.startsWith(`Yes, as ${t.mp4} (`) && /\(\d[\d,]* frames\)$/.test(last), `track ${t.number}: ${last}`);
      else assert.ok(/^No\. \S/.test(last) && last.length > 20, `track ${t.number} left out without its reason: ${last}`);
    }
    assert.ok(rows[5][5].includes('ASS/SSA styles and positions have no place in MP4 text subtitles'), 'the ASS track\'s reason: ' + rows[5][5]);
    assert.ok(rows[6][5].includes('Picture subtitles'), 'the PGS track\'s reason: ' + rows[6][5]);
    const left = await text(pg, '#m4-left');
    assert.ok(left.includes('Left out: 4 tracks (track 6, S_TEXT/ASS, track 7, S_HDMV/PGS, track 8, A_VORBIS, track 9, A_DTS).'), 'the tracks left out: ' + left);
    assert.ok(left.includes('Left out: 2 chapters') && left.includes('Left out: 1 attached file'), 'chapters and the attached file: ' + left);
    assert.ok((await text(pg, '#m4-ready')).includes(`Read: ${e.samples.toLocaleString('en-US')} frames to copy`), 'the ready line');
    const lay = await text(pg, '#m4-layout-box');
    const mib = (n) => (n / 1048576).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    assert.ok(lay.includes(`Quick: ${mib(e.inplace.size)} MiB`) && lay.includes(`Compact: ${mib(e.compact.size)} MiB`), 'the two sizes: ' + lay);
    const r = await convert(pg, f);
    const notes = await text(pg, '#m4-done-notes');
    assert.ok(notes.includes(`Subtitles: ${e.inplace.marks} style marks`), 'the style marks taken off: ' + notes);
    assert.ok(e.inplace.marks >= 2, 'the test file has style marks');
    // (the result line and the page's first paragraph say the same: frames copied as they are, none encoded again)
    assert.ok(r.done.includes('No frame was encoded again; the frames are copied as they are, straight from your file as the download is saved.'), 'the quick MP4 says so: ' + r.done);
    assert.ok(!/\bor copied\b/.test(r.done), 'the quick MP4 does not say its frames were not copied: ' + r.done);
    assert.equal((await pg.$$('#m4-play-btn')).length, 1, 'a Play button');
    assert.ok(!reqs.some((u) => !/^(blob|data):/.test(u) && !u.startsWith(base)), 'a request left the page: ' + reqs.filter((u) => !u.startsWith(base)).join(' '));
    // the layout at 360 and 1440 px: nothing wider than the page
    for (const w of [360, 1440]) {
      await pg.setViewportSize({ width: w, height: 900 });
      const over = await WAIT.settled(pg, () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, `${w} px: the page is ${over} px wider than the screen`);
      if (w === 360) { // a table wider than its box says so (it scrolls sideways inside it)
        const t = await WAIT.settled(pg, () => { const x = document.querySelector('#m4-tracks'), h = document.querySelector('#m4-wide'); return { wide: x.scrollWidth > x.clientWidth, said: !!h && !h.hidden }; });
        assert.equal(t.said, t.wide, `360 px: the track table ${t.wide ? 'is wider than its box without' : 'fits, yet shows'} the sideways line`);
      }
    }
    out.push(`m01: 9 tracks, 5 in, 4 left out with reasons, ${e.inplace.marks} style marks; quick MP4 the bytes Node made, check_mp4.py read it; no overflow at 360 and 1440 px`);
    await ctx.close();
  }
  { // the other made-up files, quick and compact: the bytes Node made
    const [ctx, pg] = await open();
    for (const f of ['m02-bframes.mkv', 'm03-others.mkv', 'm04-lacing.mkv', 'm05-live.mkv', 'm06-scale.mkv']) {
      await choose(pg, f);
      await convert(pg, f, 'inplace');
      await convert(pg, f, 'compact');
    }
    out.push('m02 to m06: quick and compact MP4s the bytes Node made, read by check_mp4.py');
    await ctx.close();
  }
  { // files refused: each in its sentence, then the next file is read and converted
    const [ctx, pg] = await open();
    const said = {
      'r01-encrypted.mkv': 'r01-encrypted.mkv: not converted. This file is encrypted. This page does not open encrypted or copy-protected files.',
      'r03-cut.mkv': 'r03-cut.mkv: not converted. The file is cut short',
      'r04-not-mkv.mkv': 'r04-not-mkv.mkv: not converted. This is not a Matroska file',
    };
    for (const [f, s] of Object.entries(said)) {
      await choose(pg, f);
      const t = await text(pg, '#m4-error'); filled(t, f);
      assert.ok(t.startsWith(s), `${f}: ${t}`);
      const [cls] = await start(pg);
      assert.ok(/\berr\b/.test(cls), `${f}: Convert did not end in an error`);
      assert.equal((await links(pg)).length, 0, `${f}: a link`);
    }
    await choose(pg, 'r02-nothing.mkv');
    assert.ok((await text(pg, '#m4-view')).includes('None of the tracks of this file can go into an MP4 on this page'), 'nothing to carry');
    await choose(pg, 'm05-live.mkv');
    await convert(pg, 'm05-live.mkv');
    out.push('refused: encrypted, cut, not Matroska, nothing to carry, each said; the next file converted');
    await ctx.close();
  }
  if (EXP['f01-av1-flac.mkv']) { // a real file (ffmpeg: AV1 and FLAC, which this Chromium decodes): Play here plays it
    const f = 'f01-av1-flac.mkv';
    const [ctx, pg] = await open();
    await choose(pg, f);
    await convert(pg, f);
    await pg.click('#m4-play-btn');
    await until(pg, () => { const v = document.querySelector('#m4-video'); return !!v && (v.readyState >= 1 || !!v.error); }, 'the video read');
    const v = await pg.$eval('#m4-video', (x) => ({ w: x.videoWidth, h: x.videoHeight, d: x.duration, err: x.error && x.error.code }));
    assert.ok(!v.err && v.w === 320 && v.h === 240 && v.d > 1.9, `the MP4 played in the page: ${JSON.stringify(v)}`);
    // 2 s made; the last FLAC block's length from its header, not the step before it (2.089 s before 2026-12-15)
    assert.ok(v.d < 2.05, `the MP4 lasts ${v.d} s, want 2 (the last FLAC block)`);
    await until(pg, () => { const x = document.querySelector('#m4-video'); return !!x && x.currentTime > 0.2; }, 'the video playing');
    out.push(`f01 (ffmpeg AV1 + FLAC): Play here ${v.w}x${v.h}, ${v.d.toFixed(2)} s, playing`);
    await ctx.close();
  } else out.push('f01: not made (no ffmpeg with libsvtav1)');
  { // axe light and dark with a file read (tracks left out), its result and the player
    const [ctx, pg] = await open();
    await choose(pg, 'm01-full.mkv');
    await start(pg);
    await pg.click('#m4-play-btn');
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID}: ${v.join(' | ')}`);
    }
    out.push('axe 0 light/dark with the track table, the result and its player');
    await ctx.close();
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}

module.exports = { mkvMp4Checks, mkvMp4NodeChecks };

if (require.main === module) { // alone: node tests/mkv-to-mp4-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await mkvMp4Checks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MKV TO MP4 E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MKV TO MP4 E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
