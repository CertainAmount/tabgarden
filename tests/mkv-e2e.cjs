// Browser checks for MKV Default Track, on the made-up files of tests/mkv-make.mjs (made into a temporary folder) and,
// with ffmpeg installed, the files of research/mkv-default-track/make_samples.sh. What each saved file must be is worked
// out here in Node with the same functions (src/mkv-tracks.js readMkv, planEdit, the writes put into a copy): the page's
// copy must be those bytes; research/mkv-default-track/check.py (a second reader in Python) reads its tracks; with
// ffmpeg, ffprobe reads its dispositions and the packet hashes (framemd5) are the original's. The path that writes into
// the original file (File System Access: a file picker and a permission prompt) is not run here; the same write function
// (saveInPlace) is run on a file of the page's own private storage (OPFS), which needs neither: what differs is said
// in the result line. Called from e2e.cjs (sections mkv-default-track and mkv-default-track-node), or alone on a built
// site: node tests/mkv-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const WAIT = require('./wait.cjs'); // the shared waits of the browser tests
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'research/mkv-default-track');
const ID = 'mkv-default-track';
const AB = require('./ad-block.cjs'); // (every context and the browser started alone: no ad or statistics request leaves it)
const { samples } = require('./mkv-samples.cjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const has = (cmd) => { try { return spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };

function mkvNodeChecks({ results }) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'mkv-tracks.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(r.status, 0, 'tests/mkv-tracks.mjs:\n' + r.stdout + r.stderr);
  results.push(`${ID} (Node): ` + r.stdout.trim().split('\n').join('; '));
  const g = spawnSync(process.execPath, [path.join(__dirname, 'mkv-page.mjs')], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 900000 });
  assert.equal(g.status, 0, 'tests/mkv-page.mjs:\n' + g.stdout + g.stderr);
  results.push(`${ID} (page functions, Node): ` + g.stdout.trim().split('\n').join('; '));
}

// the copy the page must give: the engine's writes put into the original's bytes; edits: { number: { … } }; title: as
// planEdit takes it (undefined: unchanged)
async function expectedCopy(M, bytes, edits, title = undefined) {
  const model = await M.readMkv(new Blob([bytes]));
  const plan = M.planEdit(model, new Map(Object.entries(edits).map(([k, v]) => [Number(k), v])), { title });
  const out = Buffer.from(bytes); for (const x of plan.patches) out.set(x.bytes, x.pos);
  return { out, plan, model };
}

async function mkvChecks({ browser, base, results, external, errors, axeJs }) {
  const M = await import(pathToFileURL(path.join(ROOT, 'src/mkv-tracks.js')).href);
  const DEV = samples(false), EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-mkv-out-'));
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
  const ready = (pg) => until(pg, () => !!document.querySelector('#mkt-ready, #mkt-stopped'), 'the track headers read');
  const choose = async (pg, files) => { await pg.setInputFiles('#file', files); await ready(pg); };
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 300000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const links = (pg) => pg.$$eval('#output a.dl', (l) => l.map((a) => [a.getAttribute('download'), a.href]));
  const text = (pg, sel) => pg.$eval(sel, (e) => e.textContent);
  const filled = (t, what) => assert.ok(!/\{\w+\}| ,| \.(\s|$)|“”|: \.|undefined|NaN|\[object/.test(t), `${what}: an empty fill: ` + t.slice(0, 2500));
  const py = (file) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), file], { encoding: 'utf8' }).trim());

  try {
  { // one file: the table as read; Default moved to the French track (the English one loses it), a name typed; the
    // plan line; Save: one copy, the bytes Node works out, check.py reads the new values and every CRC-32
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    await choose(pg, D('m04-void-after.mkv'));
    const e = EXP['m04-void-after.mkv'];
    const t = await text(pg, '#options'); filled(t, 'the table');
    assert.ok(t.includes('Track header read: 1 of 1 file.') && t.includes('No change yet.') && t.includes(`Room for longer names or codes: ${e.spare} bytes`), 'read: ' + t.slice(0, 1500));
    // the size of a small file in its own unit (it was "Read 600 bytes of this 0.0 MiB file"): bytes under 1 KiB, KiB
    // under 0.1 MiB, worked out here from the file, one binary unit in the sentence
    const fsize = bytesOf('m04-void-after.mkv').length, sz = (n) => n < 1024 ? `${n.toLocaleString('en-US')} bytes` : n < 104857.6 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`;
    const readNote = await text(pg, '.mkt-notes li');
    assert.ok((readNote === `Read this file to its end: ${sz(fsize)}.` || new RegExp(`^Read [\\d,]+ bytes of this file of ${sz(fsize).replace('.', '\\.')}; the rest is not read\\.$`).test(readNote)) && !/0\.0 MiB/.test(t), `the size said of a ${fsize}-byte file: ` + readNote);
    for (const x of e.tracks) {
      assert.equal(await pg.$eval(`#mkt-0-${x.number}-language`, (i) => i.value), x.language, `track ${x.number} language`);
      assert.equal(await pg.$eval(`#mkt-0-${x.number}-name`, (i) => i.value), x.name || '', `track ${x.number} name`);
      assert.equal(await pg.$eval(`#mkt-0-${x.number}-default`, (i) => i.checked), !!x.flagDefault, `track ${x.number} default`);
      assert.equal(await pg.$eval(`#mkt-0-${x.number}-forced`, (i) => i.checked), !!x.flagForced, `track ${x.number} forced`);
    }
    await pg.click('#mkt-0-3-default');
    assert.equal(await pg.$eval('#mkt-0-2-default', (i) => i.checked), false, 'Default taken off the other audio track');
    await pg.fill('#mkt-0-2-name', 'Main');
    await pg.fill('#mkt-0-3-name', 'Comment FR');
    const want = await expectedCopy(M, bytesOf('m04-void-after.mkv'), { 2: { default: false }, 3: { default: true, name: 'Comment FR' } });
    const line = await text(pg, '#mkt-line-0');
    assert.ok(line.startsWith(`3 changes fit: Save writes ${want.plan.written.toLocaleString('en-US')} bytes of the file’s headers and copies the rest as it is.`), 'the plan line: ' + line);
    assert.equal(await pg.$$eval('.nx-line', (l) => l.length), 0, 'no Next line before Save');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls), 'saved: ' + st);
    const l = await links(pg); assert.equal(l.length, 1, 'one link'); assert.equal(l[0][0], 'm04-void-after.mkv', 'the name of the copy');
    // C1 (2026-12-16): "Next:" under the results, from tools.mjs `next` (the MP4 copy first), last in the results, shown;
    // each page it names answers 200 with that tool's name as its heading; none before Save (looked for just before it).
    { const { TOOLS, UI } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
      const ids = TOOLS.find((x) => x.id === ID).next;
      assert.ok(Array.isArray(ids) && ids[0] === 'mkv-to-mp4' && ids.length <= 2, 'tools.mjs mkv-default-track next: MKV to MP4 first, at most one more: ' + ids);
      const wantNext = ids.map((id) => ({ href: `/en/${id}/`, text: TOOLS.find((x) => x.id === id).name.en }));
      const nx = await pg.$$eval('#output .nx-line', (ls) => ls.map((x) => ({ label: x.firstElementChild.textContent, links: [...x.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })), last: x === x.parentElement.lastElementChild, shown: x.checkVisibility() })));
      assert.deepEqual(nx, [{ label: UI.en.nextLabel, links: wantNext, last: true, shown: true }], 'the Next line after Save: ' + JSON.stringify(nx));
      for (const w of wantNext) { const r = await fetch(base + w.href); assert.equal(r.status, 200, w.href); assert.equal(((await r.text()).match(/<h1>([^<]*)<\/h1>/) || [])[1], w.text, `${w.href}: its heading`); }
      out.push(`Next line after Save: ${wantNext.map((w) => w.href).join(', ')} (200, its heading)`); }
    const got = await blobOf(pg, l[0][1]);
    assert.equal(sha(got), sha(want.out), 'the copy is the bytes worked out in Node');
    const p = path.join(tmp, 'm04.mkv'); fs.writeFileSync(p, got);
    const c = py(p);
    assert.equal(c.crc_bad, 0); assert.equal(c.tracks_elements, 1);
    assert.deepEqual(c.tracks.map((x) => [x.number, x.default, x.name]), [[1, 1, null], [2, 0, 'Main'], [3, 1, 'Comment FR'], [4, 1, 'Full'], [5, 0, 'Signs']], 'check.py: ' + JSON.stringify(c.tracks));
    assert.ok((await text(pg, '#output')).includes(`m04-void-after.mkv: 3 changes, ${want.plan.written.toLocaleString('en-US')} bytes of its headers written; the other ${sz(fsize - want.plan.written)} copied as they are.`), 'the result line: ' + (await text(pg, '#output')).slice(0, 400));
    assert.deepEqual(reqs.filter((u) => !u.startsWith(base) && !/^(blob|data):/.test(u)), [], 'no request leaves the page');
    await ctx.close();
    out.push(`one file: table as read, Default moved and names typed, plan ${want.plan.written} bytes, the copy = Node's bytes, check.py ${c.crc_checked} CRC-32 ok`);
  }
  { // several files with the rule (French audio the default): the files that have it changed, the others said; files
    // not read said in words; a ZIP first and a link per copy, each copy the bytes Node works out
    const [ctx, pg] = await open();
    const names = ['m01-plain.mkv', 'm04-void-after.mkv', 'm09-bcp47.mkv', 'm12-no-room.mkv', 'm13-webm.webm', 'r02-text.mkv', 'r05-cut.mkv'];
    await choose(pg, names.map(D));
    assert.ok((await text(pg, '#mkt-ready')).startsWith('Track headers read: 5 of 7 files.'), 'read count');
    const files = await text(pg, '#mkt-files');
    assert.ok(files.includes('r02-text.mkv: not read, it does not start like a Matroska file') && files.includes('r05-cut.mkv: not read, it ends before the end its own sizes give'), 'refusals: ' + files);
    await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
    const said = await text(pg, '#mkt-rule-said');
    assert.equal(said, 'Set in 3 files: the fre audio track is the default. 2 files have no audio track in that language and keep theirs: m09-bcp47.mkv, m12-no-room.mkv.', 'the rule said: ' + said);
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls), 'saved: ' + st);
    assert.ok(st.includes('Saved 3 of 5 files') && st.includes('r02-text.mkv: not read'), 'status: ' + st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['mkv-tracks-changed.zip', 'm01-plain.mkv', 'm04-void-after.mkv', 'm13-webm.webm'], 'ZIP first, then a link per copy');
    for (const [name, href] of l.slice(1)) {
      const w = await expectedCopy(M, bytesOf(name), { 2: { default: false }, 3: { default: true } });
      assert.equal(sha(await blobOf(pg, href)), sha(w.out), `${name}: the copy is the bytes worked out in Node`);
    }
    const zip = await blobOf(pg, l[0][1]);
    assert.equal(zip.readUInt32LE(0), 0x04034b50, 'a ZIP');
    await ctx.close();
    out.push('rule on 7 files: 3 changed, 2 without French audio said, 2 not read said; ZIP first, each copy = Node\'s bytes');
  }
  { // a change that does not fit: the sizes said, and Save refuses with nothing saved
    const [ctx, pg] = await open();
    await choose(pg, D('m12-no-room.mkv'));
    const long = 'A much longer name than the file has room for';
    await pg.fill('#mkt-0-1-name', long);
    let need = 0, have = 0;
    try { await expectedCopy(M, bytesOf('m12-no-room.mkv'), { 1: { name: long } }); } catch (e) { ({ need, have } = e.info); }
    assert.ok(need > have, 'Node refuses it too');
    assert.equal(await text(pg, '#mkt-line-0'), `This does not fit: the new track header needs ${need} bytes and the file has ${have} bytes for it: ${need - have} too few. Shorten a name, or change fewer values. This page does not move the header to the end of the file.`, 'the sizes said');
    const [cls, st] = await start(pg);
    assert.ok(/err/.test(cls) && st.includes('Nothing was saved: the changes of these files do not fit: m12-no-room.mkv.'), 'Save refused: ' + st);
    assert.equal((await links(pg)).length, 0, 'no link');
    await ctx.close();
    out.push(`a change over the room: ${need} of ${have} bytes said, nothing saved`);
  }
  { // the file title: as read; a title too long for the room refused with the sizes Node works out; a shorter one saved,
    // the copy the bytes Node works out, check.py and the engine read the new title
    const [ctx, pg] = await open();
    await choose(pg, D('m17-title.mkv'));
    assert.equal(await pg.$eval('#mkt-0-title', (i) => i.value), 'Some.Show.S01E01.1080p.WEB', 'the title as read');
    const long = 'Season 1, Episode 1: The beginning, a title much longer than the room';
    let got = 0, max = 0;
    try { await expectedCopy(M, bytesOf('m17-title.mkv'), {}, long); } catch (e) { ({ got, max } = e.info); }
    assert.ok(got > max && max > 0, 'Node refuses it too');
    await pg.fill('#mkt-0-title', long);
    assert.equal(await text(pg, '#mkt-line-0'), `The new title does not fit: it is ${got} bytes and ${max} bytes fit in the segment information and the empty space after it. Shorten it. This page does not move that part of the file.`, 'the title room said');
    assert.ok((await text(pg, '#mkt-file-0')).includes(`Room for the file title: ${max} bytes`), 'the room note');
    await pg.fill('#mkt-0-title', 'Episode 1');
    const want = await expectedCopy(M, bytesOf('m17-title.mkv'), {}, 'Episode 1');
    assert.ok((await text(pg, '#mkt-line-0')).startsWith(`1 change fits: Save writes ${want.plan.written.toLocaleString('en-US')} bytes`), 'the plan line');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls), 'saved: ' + st);
    const l = await links(pg); assert.equal(l.length, 1, 'one link');
    const b = await blobOf(pg, l[0][1]);
    assert.equal(sha(b), sha(want.out), 'the copy is the bytes worked out in Node');
    const p = path.join(tmp, 'm17.mkv'); fs.writeFileSync(p, b);
    const c = py(p); assert.equal(c.title, 'Episode 1', 'check.py reads the new title'); assert.equal(c.crc_bad, 0);
    await ctx.close();
    out.push(`title: ${got} bytes over ${max} said, a shorter one saved (copy = Node's bytes, check.py reads it)`);
  }
  { // Clear the file title on four files: three cleared (one with CRC-32, one with a Void after), one with its segment
    // information twice kept and said; the copies: Node's bytes, no title, the old text gone
    const [ctx, pg] = await open();
    const names = ['m17-title.mkv', 'm18-title-crc.mkv', 'm19-title-void-after.mkv', 'm22-two-info.mkv'];
    await choose(pg, names.map(D));
    await pg.click('#mkt-rule-notitle');
    assert.equal(await text(pg, '#mkt-rule-said'), 'File title cleared in 3 files. 1 file keeps its title (segment information or title written twice): m22-two-info.mkv.', 'the rule said');
    assert.equal(await pg.$eval('#mkt-0-title', (i) => i.value), '', 'the open title emptied');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls) && st.includes('Saved 3 of 3 files'), 'saved: ' + st);
    const l = await links(pg);
    assert.deepEqual(l.map((x) => x[0]), ['mkv-tracks-changed.zip', ...names.slice(0, 3)], 'ZIP first, then a link per copy');
    for (const [name, href] of l.slice(1)) {
      const orig = bytesOf(name), model = await M.readMkv(new Blob([orig]));
      const w = await expectedCopy(M, orig, {}, null), b = await blobOf(pg, href);
      assert.equal(sha(b), sha(w.out), `${name}: the copy is the bytes worked out in Node`);
      assert.equal(w.plan.titleMode, 'title-voided', `${name}: the Title made a Void`);
      assert.ok(!b.includes(Buffer.from(model.title.value)), `${name}: the old title is gone from the copy`);
      const p = path.join(tmp, 'c-' + name); fs.writeFileSync(p, b);
      const c = py(p); assert.equal(c.title, null, `${name}: check.py reads no title`); assert.equal(c.crc_bad, 0, `${name}: CRC-32`);
    }
    await ctx.close();
    out.push('Clear the file title on 4 files: 3 cleared (Title made a Void, old text gone, copies = Node\'s bytes, check.py: no title), 1 with two Info said');
  }
  { // heavy saving: 200 files changed by the rule, saved: each copy read back with a counted line, then the ZIP counted
    // up to its total; then the same with Stop pressed while the ZIP is made: its sentence, no link (the shared
    // heavy-file measure presses no button before Save: tests/mkv-heavy.cjs)
    const HD = samples(true), many = path.join(HD, 'heavy', 'many');
    const files = fs.readdirSync(many).filter((f) => f.endsWith('.mkv')).sort().slice(0, 200).map((f) => path.join(many, f));
    const watch = (pg) => pg.evaluate(() => { window.__mk = []; let last = ''; new MutationObserver(() => { const t = (document.querySelector('#mkt-progress') || {}).textContent || ''; if (t && t !== last) { last = t; window.__mk.push(t); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
    const nums = (x) => Number(x.replace(/,/g, ''));
    const steps = (lines, re) => lines.map((t) => re.exec(t)).filter(Boolean).map((m) => [nums(m[1]), nums(m[2])]);
    const SAVING = /^Saving: file ([\d,]+) of ([\d,]+): /, ZIPPING = /^Making the ZIP: ([\d.,]+) of ([\d.,]+) (?:bytes|KiB|MiB)$/; // (both sizes in the unit of the total)
    { const [ctx, pg] = await open();
      await choose(pg, files);
      await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
      await watch(pg);
      const [cls, st] = await start(pg);
      assert.ok(/ok/.test(cls) && st.includes('Saved 200 of 200 files'), 'saved: ' + st.slice(0, 300));
      const lines = await pg.evaluate(() => window.__mk), sv = steps(lines, SAVING), zp = steps(lines, ZIPPING);
      assert.ok(new Set(sv.map((x) => x[0])).size >= 3 && sv.every((x, k) => x[1] === 200 && (k === 0 || x[0] >= sv[k - 1][0])) && sv.at(-1)[0] === 200, 'saving counted up to 200: ' + sv.slice(-3).join(' '));
      assert.ok(zp.length && zp.every((x, k) => k === 0 || x[0] >= zp[k - 1][0]) && zp.at(-1)[0] === zp.at(-1)[1], 'the ZIP counted up to its total: ' + zp.slice(-3).join(' '));
      const l = await links(pg);
      assert.equal(l.length, 201, 'a ZIP and 200 links'); assert.equal(l[0][0], 'mkv-tracks-changed.zip');
      await ctx.close();
      out.push(`heavy save: 200 files saved with ${new Set(sv.map((x) => x[0])).size} counts of "file i of 200", the ZIP counted to ${zp.at(-1)[1]} ${/ (\S+)$/.exec(lines.filter((t) => ZIPPING.test(t)).at(-1))[1]}, 201 links`);
    }
    { const [ctx, pg] = await open();
      await choose(pg, files);
      await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
      const stop = await WAIT.pressWhen(pg, '#mkt-stop', WAIT.phaseText, ['#mkt-progress', ZIPPING.source], { what: 'Stop while the ZIP is made' });
      const [cls, st] = await start(pg);
      await stop.done();
      assert.ok(/err/.test(cls) && st.includes('Stopped while making the ZIP. Nothing was saved.'), 'Stop in the ZIP: ' + st.slice(0, 300));
      assert.equal((await links(pg)).length, 0, 'no link after Stop in the ZIP');
      await ctx.close();
      out.push('Stop while the ZIP was made: its sentence, no link');
    }
    { // a file of 85 MiB: its copy saved, the same bytes as worked out in Node (SHA-256 in the page)
      const { mkv } = await import(pathToFileURL(path.join(__dirname, 'mkv-build.mjs')).href);
      const head = mkv({ segmentUnknown: true, clusterUnknown: true, clusters: 1, tracksVoid: 40 }), big = Buffer.alloc(head.length + 85 * 1048576);
      big.set(head); const bp = path.join(tmp, 'big-85.mkv'); fs.writeFileSync(bp, big);
      const want = await expectedCopy(M, big, { 2: { default: false }, 3: { default: true } });
      const [ctx, pg] = await open();
      await choose(pg, bp);
      await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
      const [cls, st] = await start(pg);
      assert.ok(/ok/.test(cls), 'the 85 MiB file saved: ' + st);
      const l = await links(pg); assert.equal(l.length, 1);
      const got = await pg.evaluate(async (h) => { const b = await (await fetch(h)).arrayBuffer(); const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b)); return [b.byteLength, [...d].map((x) => x.toString(16).padStart(2, '0')).join('')]; }, l[0][1]);
      assert.deepEqual(got, [want.out.length, sha(want.out)], 'the 85 MiB copy is the bytes worked out in Node');
      await ctx.close();
      out.push(`a file of ${(big.length / 1048576).toFixed(1)} MiB saved: its copy = Node's bytes (SHA-256)`);
    }
    fs.rmSync(HD, { recursive: true, force: true });
  }
  { // one file and the rule: the sentence in the singular; after Save, choosing other files takes the old links away
    const [ctx, pg] = await open();
    await choose(pg, D('m04-void-after.mkv'));
    await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
    assert.equal(await text(pg, '#mkt-rule-said'), 'Set in 1 file: the fre audio track is the default.', 'the rule said, one file');
    await pg.click('#mkt-rule-none');
    assert.equal(await text(pg, '#mkt-rule-said'), 'Default taken off every audio track in 1 file.', 'no default, one file');
    await pg.fill('#mkt-rule-lang', 'fre'); await pg.click('#mkt-rule-apply');
    const [cls, st] = await start(pg);
    assert.ok(/ok/.test(cls) && st.includes('Saved the file; it was read back with its new tracks.'), 'one file saved: ' + st);
    assert.equal((await links(pg)).length, 1, 'its link');
    await choose(pg, D('m01-plain.mkv'));
    assert.equal((await links(pg)).length, 0, 'other files chosen: the old link is gone');
    assert.equal(await pg.$eval('#output', (e) => e.children.length), 0, 'other files chosen: no old result');
    await ctx.close();
    out.push('one file: rule sentences in the singular, "Saved the file"; choosing other files clears the old result');
  }
  { // every file to refuse: its sentence, no table
    const [ctx, pg] = await open();
    const bad = Object.keys(EXP).filter((f) => EXP[f].refuse).sort();
    await choose(pg, bad.map(D));
    const t = await text(pg, '#mkt-files'); filled(t, 'the refusals');
    const SAYS = { empty: 'the file is empty', 'not-mkv': 'does not start like a Matroska file', doctype: 'it is an EBML file of the kind', cut: 'it ends before the end its own sizes give', 'after-segment': 'bytes follow the end of its Segment', 'two-tracks': 'it has two track headers', 'seek-mismatch': 'points at a track header other than', structure: 'its structure is broken', 'no-tracks': 'no track header', 'segment-crc': 'its whole Segment carries a CRC-32 check' };
    const OWN = { 'r09-unknown-top.mkv': 'it holds an element that RFC 9559 does not list there', 'r13-same-number.mkv': 'two tracks have the same one', 'r14-tracks-unknown-size.mkv': 'one of its headers does not say how long it is', 'r15-info-unknown-size.mkv': 'one of its headers does not say how long it is', 'r16-long-sizes.mkv': 'sizes over 8 bytes' }; // (structure faults with a sentence of their own)
    for (const f of bad) assert.ok(t.includes(`${f}: not read, `) && t.split(/(?=r\d\d-)/).some((x) => x.startsWith(`${f}: not read, `) && x.includes(OWN[f] || SAYS[EXP[f].refuse])), `${f} (${EXP[f].refuse}): ` + t);
    assert.equal(await pg.$$eval('#mkt-files table', (x) => x.length), 0, 'no table');
    await ctx.close();
    out.push(`${bad.length} files refused, each in its sentence`);
  }
  { // the write into a file through its handle (saveInPlace), on a file of the page's private storage (OPFS): no picker,
    // no permission prompt (the difference from a file of the device); the bytes after it are those Node works out
    const [ctx, pg] = await open();
    const want = await expectedCopy(M, bytesOf('m04-void-after.mkv'), { 2: { default: false, name: 'English 5.1' }, 3: { default: true } });
    const r = await pg.evaluate(async ({ b64 }) => {
      const src = performance.getEntriesByType('resource').map((e) => e.name).find((u) => /\/assets\/mkv-tracks[.\w]*\.js$/.test(u));
      const M = await import(src);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const root = await navigator.storage.getDirectory(), h = await root.getFileHandle('t.mkv', { create: true });
      const w0 = await h.createWritable(); await w0.write(bytes); await w0.close();
      const model = await M.readMkv(await h.getFile());
      const edits = new Map([[2, { default: false, name: 'English 5.1' }], [3, { default: true }]]);
      const plan = M.planEdit(model, edits), steps = [];
      await M.saveInPlace(h, model, plan, M.expectedTracks(model, edits), { onStep: (s) => steps.push(s) });
      const after = new Uint8Array(await (await h.getFile()).arrayBuffer());
      // a Stop before the write: the file stays as it was
      const model2 = await M.readMkv(await h.getFile()), ctl = new AbortController(); ctl.abort();
      let stopped = '';
      try { await M.saveInPlace(h, model2, M.planEdit(model2, new Map([[2, { default: true }]])), [], { signal: ctl.signal }); } catch (e) { stopped = e.name || String(e); }
      const kept = new Uint8Array(await (await h.getFile()).arrayBuffer());
      // then a file title written the same way
      const model3 = await M.readMkv(await h.getFile());
      await M.saveInPlace(h, model3, M.planEdit(model3, new Map(), { title: 'Ep 1' }), M.expectedTracks(model3, new Map()), { title: 'Ep 1' });
      const titled = new Uint8Array(await (await h.getFile()).arrayBuffer());
      await root.removeEntry('t.mkv');
      const enc64 = (a) => { let s = ''; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return btoa(s); };
      return { after: enc64(after), titled: enc64(titled), steps, stopped, same: kept.length === after.length && kept.every((x, i) => x === after[i]) };
    }, { b64: bytesOf('m04-void-after.mkv').toString('base64') });
    assert.equal(sha(Buffer.from(r.after, 'base64')), sha(want.out), 'the file after saveInPlace is the bytes worked out in Node');
    assert.deepEqual(r.steps, ['check', 'copy', 'write', 'close', 'read'], 'the steps');
    assert.ok(r.stopped && r.same, 'a Stop leaves the file as it was: ' + r.stopped);
    const wt = await expectedCopy(M, want.out, {}, 'Ep 1');
    assert.equal(sha(Buffer.from(r.titled, 'base64')), sha(wt.out), 'the file after a title written in place is the bytes worked out in Node');
    await ctx.close();
    out.push('saveInPlace on an OPFS file (no picker, no permission prompt: those of a device file not run): bytes = Node\'s (tracks, then a title), Stop leaves it');
  }
  { // the example button: the file src/mkv-tracks.js makes, with no request; the line above the table names the defaults and
    // follows the ticks; the copy is Node's bytes. The two buttons are there
    // at every width, and the row fills the height kept for it, with the browser's file access or without: nothing moves at
    // load (layout-shift 0). Once a file is chosen the example's line goes away
    for (const [w, picker] of [[1280, true], [1280, false], [700, true], [600, true], [600, false], [360, true], [360, false], [320, true], [320, false], [290, true]]) {
      const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: w, height: 800 }, hasTouch: w < 640 }); await AB.blockAds(ctx);
      await ctx.addInitScript((on) => { if (on) window.showOpenFilePicker = async () => []; else delete window.showOpenFilePicker; window.__ls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls += e.value; }).observe({ type: 'layout-shift', buffered: true }); }, picker);
      const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      const at = `${w} px, ${picker ? 'with' : 'without'} the file access picker`, has2 = await pg.evaluate(() => [!!document.getElementById('mkt-open'), !!document.getElementById('mkt-sample')]);
      assert.deepEqual(has2, [picker, true], `${at}: the two buttons`);
      const box = await pg.evaluate(() => { const o = document.getElementById('options'), r = document.querySelector('.mkt-open-row'); return { row: r.getBoundingClientRect().height, kept: parseFloat(getComputedStyle(o).getPropertyValue('--o')), shift: window.__ls, side: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, tall: [...r.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().height)) }; });
      assert.ok(Math.abs(box.row - box.kept) <= 0.5 && box.shift === 0 && box.side === 0 && box.tall.every((h) => h >= (w < 640 ? 48 : 40)), `${at}: the row in the height kept, no layout shift, no sideways scroll: ` + JSON.stringify(box));
      await ctx.close();
    }
    const [ctx, pg] = await open(); const reqs = []; pg.on('request', (r) => reqs.push(r.url()));
    const bytes = M.exampleMkv();
    await pg.click('#mkt-sample'); await ready(pg);
    assert.equal(await text(pg, '#mkt-now-0'), 'Default in the file: audio track 2 (eng); subtitle track 4 (eng).', 'the defaults as read');
    assert.equal(await pg.isVisible('#mkt-sample'), false, 'the example\'s line gone while a file is chosen');
    assert.equal(await pg.isVisible('#mkt-next-0'), false, 'nothing said of a saved file before a change');
    await pg.click('#mkt-0-3-default');
    const asSet = async (what) => { assert.equal(await text(pg, '#mkt-now-0'), 'Default in the file: audio track 2 (eng); subtitle track 4 (eng).', `${what}: the file's own defaults stay said`); assert.ok(await pg.isVisible('#mkt-next-0')); assert.equal(await text(pg, '#mkt-next-0'), 'In the file once saved: audio track 3 (jpn); subtitle track 4 (eng).', what); };
    await asSet('the defaults after the tick');
    await pg.click('#mkt-0-2-default'); await pg.click('#mkt-0-3-default');
    await asSet('ticked again');
    const [cls, st] = await start(pg); assert.ok(/ok/.test(cls), 'the example saved: ' + st);
    const l = await links(pg); assert.deepEqual(l.map((x) => x[0]), ['example.mkv'], 'one link');
    const want = await expectedCopy(M, bytes, { 2: { default: false }, 3: { default: true } });
    assert.equal(sha(await blobOf(pg, l[0][1])), sha(want.out), 'the example copy is the bytes worked out in Node');
    assert.deepEqual(reqs.filter((u) => !/^(blob|data):/.test(u) && !u.startsWith(base)), [], 'the example needs no request');
    await ctx.close();
    for (const w of [1280, 360, 320]) { // the box ticked does not move under the finger: what the tick says comes under the table
      const [c2, p2] = await open(w < 768 ? { viewport: { width: w, height: 740 }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: 900 } });
      await p2.click('#mkt-sample'); await ready(p2);
      const top = () => p2.evaluate(() => document.getElementById('mkt-0-3-default').getBoundingClientRect().top + scrollY), was = await top();
      await p2.click('#mkt-0-3-default'); assert.ok(await p2.isVisible('#mkt-next-0'), `${w} px: the change said`);
      const moved = await top() - was, side = await p2.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(Math.abs(moved) < 0.5 && side === 0, `${w} px: the ticked box moved ${moved} px, sideways ${side} px`);
      await c2.close();
    }
    out.push('the ticked box stays where it is at 1280, 360 and 320 px');
    out.push('the example file: made in the tab, its defaults named above the table, its copy = Node\'s bytes; its button and the in-place button in the height kept');
  }
  { // the whole path of "Into the original files" through the page, with a picker that gives a handle of the page's private
    // storage (a device's file would open the browser's own picker and prompt: not run): the file itself changes, the
    // steps are said, no link is offered; without the tick of the consent box nothing is written
    const ctx = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx);
    const src = bytesOf('m04-void-after.mkv');
    await ctx.addInitScript((b64) => { window.showOpenFilePicker = async () => { const root = await navigator.storage.getDirectory(), h = await root.getFileHandle('in-place.mkv', { create: true }); const w = await h.createWritable(); await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); await w.close(); h.requestPermission = async () => 'granted'; const get = h.getFile.bind(h); h.getFile = async () => { const f = await get(); return new File([await f.arrayBuffer()], f.name, { lastModified: f.lastModified }); }; /* (each File a snapshot: one given before a write does not show it, as with a file of the device) */ window.__h = h; return [h]; }; }, src.toString('base64'));
    const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
    await pg.goto(URL_, { waitUntil: 'networkidle' });
    await pg.click('#mkt-open'); await ready(pg);
    await pg.click('#mkt-0-3-default'); await pg.click('#mkt-where-original');
    const now = () => pg.evaluate(async () => { const u = new Uint8Array(await (await window.__h.getFile()).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }).then((b) => Buffer.from(b, 'base64'));
    let [cls, st] = await start(pg);
    assert.ok(/err/.test(cls) && st.includes('tick “Yes, change my original files” first'), 'consent asked: ' + st); assert.equal(sha(await now()), sha(src), 'nothing written without it');
    await pg.click('#mkt-confirm');
    await pg.evaluate(() => { window.__mk = []; new MutationObserver(() => { const t = (document.querySelector('#mkt-progress') || {}).textContent; if (t && t !== window.__mk.at(-1)) window.__mk.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
    await pg.click('#run'); await until(pg, () => /written into the file/.test(document.getElementById('output').textContent), 'the file written in place');
    [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    const want = await expectedCopy(M, src, { 2: { default: false }, 3: { default: true } });
    assert.ok(/ok/.test(cls), 'in place: ' + st); assert.equal(sha(await now()), sha(want.out), 'the original file holds the bytes worked out in Node');
    assert.equal((await links(pg)).length, 0, 'no link for a file changed in place');
    const lines = await pg.evaluate(() => window.__mk);
    for (const w of ['your browser is copying the file (', 'your browser is putting the changed copy in place (']) assert.ok(lines.some((t) => t.includes(w)), `the step said: ${w} in ${lines.join(' | ')}`);
    // the table is the file as it is now: no change left, the new default said as the file's; changed again and saved
    // again without opening it anew; then changed by another program: refused, and left as that program left it
    const drawn = () => pg.evaluate(() => ({ state: document.querySelector('#mkt-file-0 .mkt-state').textContent, now: document.querySelector('#mkt-now-0').textContent, next: document.querySelector('#mkt-next-0').hidden, open: document.querySelector('#mkt-file-0').open, on: document.querySelector('#mkt-0-3-default').checked }));
    const d1 = await drawn(); assert.ok(d1.state === 'no change' && d1.now.startsWith('Default in the file: audio track 3') && d1.next && d1.open && d1.on, 'the table after the save: ' + JSON.stringify(d1));
    await pg.fill('#mkt-0-3-name', 'again'); [cls, st] = await start(pg);
    const twice = await expectedCopy(M, want.out, { 3: { name: 'again' } });
    assert.ok(/ok/.test(cls), 'changed and saved a second time: ' + st); assert.equal(sha(await now()), sha(twice.out), 'the second change in the file, as worked out in Node');
    assert.equal(await pg.$eval('#mkt-0-3-name', (e) => e.value), 'again', 'the new name in the table');
    // more files chosen after the saves: the saved file is read as it is now, and can be changed again
    await pg.setInputFiles('#file', D('m01-plain.mkv')); await pg.waitForSelector('#mkt-files > li:nth-child(2)'); await ready(pg);
    const more = await pg.evaluate(() => [document.querySelector('#mkt-ready').textContent, document.querySelectorAll('#mkt-files .cx-err').length, document.querySelector('#mkt-0-3-name').value]);
    assert.ok(more[0].includes('2 of 2 files') && more[1] === 0 && more[2] === 'again', 'more files after a save: ' + JSON.stringify(more));
    await pg.click('#mkt-where-original'); await pg.click('#mkt-confirm');
    await pg.fill('#mkt-0-3-name', 'third');
    await pg.evaluate(async () => { const u = new Uint8Array(await (await window.__h.getFile()).arrayBuffer()); u[u.length - 1] ^= 255; const w = await window.__h.createWritable(); await w.write(u); await w.close(); });
    const theirs = sha(await now()); [cls, st] = await start(pg);
    assert.ok(/err/.test(cls) && st.includes('not changed, it is not the same file as when it was read'), 'another program after our save: ' + st); assert.equal(sha(await now()), theirs, 'the other program\'s file is left');
    await pg.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('in-place.mkv'); });
    await ctx.close();
    out.push('Into the original files, through the page with a stand-in picker (an OPFS handle): consent asked first, the file = Node\'s bytes, each step said; the table as the file is now, a second change saved, another program\'s change in between refused, more files chosen after a save');
  }
  { // the original file kept: another program's change since it was read, Stop while the browser copies (it waits, the file
    // stays) and Stop once the copy is put in place (too late: said, the file changed). The handle is the page's private
    // storage with the browser's steps held by a gate of the test
    const src = bytesOf('m04-void-after.mkv'), want = await expectedCopy(M, src, { 2: { default: false }, 3: { default: true } });
    for (const how of ['changed', 'copy', 'close']) {
      const ctx = await browser.newContext({ acceptDownloads: true }); await AB.blockAds(ctx);
      await ctx.addInitScript(({ b64, how }) => {
        window.__gate = new Promise((ok) => { window.__open = ok; });
        window.showOpenFilePicker = async () => {
          const h = await (await navigator.storage.getDirectory()).getFileHandle('kept.mkv', { create: true }), make = h.createWritable.bind(h);
          window.__put = async (u) => { const w = await make(); await w.write(u); await w.close(); };
          window.__src = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); await window.__put(window.__src);
          h.requestPermission = async () => 'granted';
          h.createWritable = async (o) => { const w = await make(o); if (how === 'copy') await window.__gate; if (how !== 'close') return w; return { write: (x) => w.write(x), abort: () => w.abort(), close: async () => { await window.__gate; await w.close(); } }; };
          window.__h = h; return [h];
        };
      }, { b64: src.toString('base64'), how });
      const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(`${ID}: ${e}`));
      await pg.goto(URL_, { waitUntil: 'networkidle' });
      await pg.click('#mkt-open'); await ready(pg);
      await pg.click('#mkt-0-3-default'); await pg.click('#mkt-where-original'); await pg.click('#mkt-confirm');
      const now = () => pg.evaluate(async () => { const u = new Uint8Array(await (await window.__h.getFile()).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }).then((b) => Buffer.from(b, 'base64'));
      if (how === 'changed') {
        await pg.evaluate(async () => { const u = Uint8Array.from(window.__src); u[u.length - 1] ^= 255; await window.__put(u); });
        const before = sha(await now()), [cls, st] = await start(pg);
        assert.ok(/err/.test(cls) && st.includes('not changed, it is not the same file as when it was read'), 'another program\'s change said: ' + st);
        assert.equal(sha(await now()), before, 'the other program\'s file is left as it was');
      } else {
        const stop = await WAIT.pressWhen(pg, '#mkt-stop', WAIT.phaseText, ['#mkt-progress', how === 'copy' ? 'your browser is copying the file \\(' : 'your browser is putting the changed copy in place \\('], { what: `Stop in the ${how} step` });
        await pg.click('#run'); await stop.done();
        await until(pg, (w) => ((document.querySelector('#mkt-progress') || {}).textContent || '').includes(w), `Stop said in the ${how} step`, 120000, how === 'copy' ? 'waiting for your browser to finish its copy, which is then thrown away' : 'already being put in place, so this file will be changed');
        await pg.evaluate(() => window.__open());
        await pg.waitForSelector('#status.ok, #status.err');
        const all = await pg.evaluate(() => ['#status', '#output'].map((q) => (document.querySelector(q) || {}).textContent || '').join('\n')); // what is drawn (main also holds the page's list of sentences, every one of them)
        if (how === 'copy') { assert.ok(all.includes('kept.mkv: stopped, left as it was'), 'the stopped file said: ' + all.slice(-1500)); assert.equal(sha(await now()), sha(src), 'stopped in the copy: the original as it was'); }
        else { assert.ok(all.includes('Stop came too late for kept.mkv') && !all.includes('stopped, left as it was'), 'too late said: ' + all.slice(-1500)); assert.equal(sha(await now()), sha(want.out), 'stopped too late: the file holds the change'); }
      }
      await pg.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('kept.mkv'); });
      await ctx.close();
    }
    out.push('the original file kept: another program\'s change said and left, Stop in the copy leaves it, Stop too late said');
  }
  { // Stop while several copies are read back: nothing saved, and it is said of the copies (one read held by a gate)
    const [ctx, pg] = await open();
    await choose(pg, [D('m04-void-after.mkv'), D('m01-plain.mkv')]);
    await pg.click('#mkt-rule-none'); // (Default taken off the audio tracks of both: two changed copies)
    await pg.evaluate(() => { const real = Blob.prototype.arrayBuffer, gate = new Promise((ok) => { window.__open = ok; }); Blob.prototype.arrayBuffer = async function () { await gate; return real.call(this); }; });
    const stop = await WAIT.pressWhen(pg, '#mkt-stop', WAIT.phaseText, ['#mkt-progress', 'reading the saved track header back'], { what: 'Stop while two copies are read back' });
    await pg.click('#run'); await stop.done(); await pg.evaluate(() => window.__open());
    await pg.waitForSelector('#status.ok, #status.err');
    const [cls, st] = await pg.$eval('#status', (e) => [e.className, e.textContent]);
    assert.ok(/err/.test(cls) && st.includes('Stopped before the copies were ready. Nothing was saved.'), 'Stop with two copies: ' + st);
    assert.equal((await links(pg)).length, 0, 'no link after Stop');
    await ctx.close();
    out.push('Stop while two copies are read back: said, nothing saved');
  }
  if (has('ffmpeg') && has('ffprobe')) { // a file made by ffmpeg: the second audio track made the default; ffprobe reads it so, packets as before
    const dir = fs.mkdtempSync(path.join(tmp, 'ff-'));
    execFileSync('bash', [path.join(RES, 'make_samples.sh'), dir], { stdio: 'ignore' });
    const f = path.join(dir, 'in', 's01-default.mkv'), bytes = fs.readFileSync(f);
    const model = await M.readMkv(new Blob([bytes]));
    const audio = model.tracks.filter((t) => t.kind === 'audio');
    assert.ok(audio.length >= 2, 's01 has two audio tracks');
    const [ctx, pg] = await open();
    await choose(pg, f);
    await pg.click(`#mkt-0-${audio[1].number}-default`);
    const [cls, st] = await start(pg); assert.ok(/ok/.test(cls), 'saved: ' + st);
    const p = path.join(tmp, 's01.mkv'); fs.writeFileSync(p, await blobOf(pg, (await links(pg))[0][1]));
    const probe = (x) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', x]).toString()).streams.filter((s) => s.codec_type === 'audio').map((s) => s.disposition.default);
    assert.deepEqual(probe(p), audio.map((t, i) => (i === 1 ? 1 : 0)), 'ffprobe: the second audio track is the default');
    const pk = (x) => sha(execFileSync('ffmpeg', ['-v', 'error', '-i', x, '-map', '0', '-c', 'copy', '-f', 'framemd5', '-']).toString().split('\n').filter((l) => l && !l.startsWith('#')).join('\n'));
    assert.equal(pk(p), pk(f), 'packet hashes as before');
    await ctx.close();
    out.push('ffmpeg file: ffprobe 8.1.1 reads the new default, framemd5 packets the same');
  } else out.push('ffmpeg or ffprobe not found: the ffmpeg file was skipped');
  { // axe light and dark with a table, the rule and a result
    const [ctx, pg] = await open();
    await choose(pg, [D('m09-bcp47.mkv'), D('r02-text.mkv')]);
    await pg.click('#mkt-0-3-default');
    await start(pg);
    const axeSrc = fs.readFileSync(axeJs, 'utf8');
    for (const scheme of ['light', 'dark']) {
      await pg.emulateMedia({ colorScheme: scheme }); await pg.evaluate(axeSrc);
      const v = await pg.evaluate(() => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
      assert.deepEqual(v, [], `axe ${scheme} ${ID}: ${v.join(' | ')}`);
    }
    await ctx.close();
    out.push('axe 0 light/dark with a table, a BCP 47 track, a refusal and a result');
  }
  { // 360, 320 and 1280 px: no sideways page scroll with the table open (the table scrolls in its own box), and after the run
    // (2026-12-15, operator: "버튼 크기가 좀 너무 크고 좀 올드": with a mouse on a wide screen, the query of style.css read
    // back from the page, the Default and Forced cells are 40 px; 48 with touch, also at 1280 px)
    const MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px) and (not (any-pointer: coarse))';
    for (const [w, h, touch] of [[360, 740, true], [320, 640, true], [1280, 800, false], [1280, 800, true]]) {
      const [ctx, pg] = await open(w < 1000 ? { viewport: { width: w, height: h }, isMobile: true, hasTouch: true } : { viewport: { width: w, height: h }, hasTouch: touch });
      await choose(pg, D('m09-bcp47.mkv'));
      const q = await pg.evaluate((MQ) => ({ fine: matchMedia(MQ).matches, sheetMq: [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && /pointer: fine/.test(r.conditionText)).map((r) => r.conditionText))] }), MQ);
      const at0 = `${w} px${touch && w >= 1000 ? ' touch' : ''}`, lim = q.fine ? 40 : 48;
      assert.deepEqual(q.sheetMq, [MQ], `${at0}: style.css has its mouse-and-wide-screen rules under the query tried here`);
      assert.equal(q.fine, w >= 1000 && !touch, `${at0}: the mouse-and-wide-screen query ${w >= 1000 && !touch ? 'matches' : 'does not match'} (so both limits are tried)`);
      const m = () => pg.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(await m(), 0, `${w} px with the table`);
      // the boxes pressed most are on screen without scrolling the table sideways (they were the last two of seven
      // columns, off screen at 360 px): the first track's Default and Forced, with their 48 px cells, inside the
      // viewport and the table's own box, its sideways scroll at 0; the line "wider than the screen" only when it is
      const box = await pg.evaluate(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const t = document.querySelector('.mkt-table'), tb = t.getBoundingClientRect(), vw = document.documentElement.clientWidth;
        return { scrollLeft: t.scrollLeft, over: t.scrollWidth > t.clientWidth, wide: !document.getElementById('mkt-wide-0').hidden, boxes: ['default', 'forced'].map((f) => { const c = document.getElementById(`mkt-0-1-${f}`), b = c.getBoundingClientRect(), l = c.closest('label').getBoundingClientRect();
          return { f, inView: b.left >= 0 && b.right <= vw && b.left >= tb.left && b.right <= tb.right, w: Math.round(l.width), h: Math.round(l.height) }; }) }; });
      assert.ok(box.scrollLeft === 0 && box.boxes.every((x) => x.inView && x.w >= lim && x.h >= lim), `${at0}: the first track's Default and Forced on screen, ${lim} px: ` + JSON.stringify(box));
      if (touch && w >= 1000) { await ctx.close(); continue; } // (the 1280 touch context: the cells' size only)
      assert.equal(box.wide, box.over, `${w} px: the line "wider than the screen" shown only when the table is: ` + JSON.stringify(box));
      // on a phone every field of every track (Language, its BCP 47 tag, Name) is inside the screen and the table's box
      // with no sideways scroll of the table: a row is a card there (style.css, data-label); the 5 Name fields were past
      // the right edge at 360 px (2026-12-12, improve/data/2026-12-12-cls-after-file controls_off_right)
      if (w < 640) {
        const f = await pg.evaluate(() => { const t = document.querySelector('.mkt-table'), tb = t.getBoundingClientRect(), vw = document.documentElement.clientWidth;
          const all = [...t.querySelectorAll('input')];
          return { over: t.scrollWidth - t.clientWidth, n: all.length, kinds: [...new Set(all.map((i) => i.id.split('-').pop()))].sort(), out: all.filter((i) => { const b = i.getBoundingClientRect(); return !(b.width > 0 && b.left >= 0 && b.right <= vw && b.left >= tb.left - 0.5 && b.right <= tb.right + 0.5); }).map((i) => i.id),
            small: [...t.querySelectorAll('input[type=text]')].filter((i) => i.getBoundingClientRect().width < (i.maxLength > 6 ? 120 : 64)).map((i) => i.id), labels: [...t.querySelectorAll('td[data-label]')].map((c) => getComputedStyle(c, '::before').content).filter((c) => c === 'none' || c === '""').length }; });
        assert.ok(f.over <= 0 && f.out.length === 0 && f.small.length === 0 && f.labels === 0 && f.kinds.join() === 'bcp47,default,forced,language,name', `${w} px: every field of the table on screen, no sideways scroll in the table, the name and BCP 47 fields 120 px or wider (a language code of up to 6 letters 64 px), each with its column's name: ` + JSON.stringify(f));
        // and the cards pass axe as the table did at 1280 px (above): the table's own rules, contrast, names, targets
        await pg.evaluate(fs.readFileSync(axeJs, 'utf8'));
        const v = await pg.evaluate(() => axe.run({ include: [['.mkt-table']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } }).then((r) => r.violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0].target}`)));
        assert.deepEqual(v, [], `axe ${w} px, the table as cards: ${v.join(' | ')}`);
        // the cards keep the table's meaning: the roles are written on the table, its row groups, rows, headers and cells
        // (a browser may drop the meaning of rows drawn as a CSS grid), and Chromium's accessibility tree has the table,
        // a row per track and the header row, each track's number as its row header and the shown columns' headers
        // (Codec, hidden on a phone, is out with its cells)
        const dom = await pg.evaluate(() => { const t = document.querySelector('.mkt-table table'), want = { TABLE: 'table', THEAD: 'rowgroup', TBODY: 'rowgroup', TR: 'row' }, bad = [];
          for (const e of [t, ...t.querySelectorAll('thead, tbody, tr, th, td')]) { const r = want[e.tagName] || (e.tagName === 'TD' ? 'cell' : e.scope === 'row' ? 'rowheader' : 'columnheader'); if (e.getAttribute('role') !== r) bad.push(`${e.tagName.toLowerCase()} ${e.textContent.trim().slice(0, 12)}: ${e.getAttribute('role')}`); }
          return { bad, tracks: t.tBodies[0].rows.length, cols: [...t.tHead.rows[0].cells].filter((c) => getComputedStyle(c).display !== 'none').length }; });
        assert.deepEqual(dom.bad, [], `${w} px: the table's parts without their role`);
        const cdp = await pg.context().newCDPSession(pg);
        // (counted under the tool's table: the text below has tables of its own since 2026-12-23. On the whole page, the
        // tool's table and those of the text, and no other)
        const { nodes: page } = await cdp.send('Accessibility.getFullAXTree'), { root } = await cdp.send('DOM.getDocument'), { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.mkt-table table' }), { node } = await cdp.send('DOM.describeNode', { nodeId }); await cdp.detach();
        const inPage = new Map(page.map((n) => [n.nodeId, n])), under = (n) => (!n ? [] : [n, ...(n.childIds || []).flatMap((c) => under(inPage.get(c)))]), nodes = under(page.find((n) => n.backendDOMNodeId === node.backendNodeId));
        assert.equal(page.filter((n) => !n.ignored && n.role && n.role.value === 'table').length, 1 + await pg.$$eval('.article table', (l) => l.length), `${w} px: the tables of the page in the accessibility tree`);
        const ax = {}; for (const n of nodes) { const r = n.role && n.role.value; if (['table', 'row', 'rowheader', 'columnheader', 'cell', 'gridcell'].includes(r) && !n.ignored) ax[r] = (ax[r] || 0) + 1; }
        assert.deepEqual(ax, { table: 1, row: dom.tracks + 1, rowheader: dom.tracks, columnheader: dom.cols, cell: dom.tracks * (dom.cols - 1) }, `${w} px: the table as cards in the accessibility tree (${dom.tracks} tracks, ${dom.cols} shown columns): ${JSON.stringify(ax)}`);
        // the column's name shown before a field (td::before) is not read again in the cell's name: the hidden header cell
        // already gives it ("Name Name of track 1" before, 2026-12-12)
        const labels = await pg.$$eval('.mkt-table td[data-label]', (l) => [...new Set(l.map((x) => x.dataset.label))]);
        const byId = new Map(nodes.map((n) => [n.nodeId, n])), texts = (n) => (!n ? [] : [...(n.role && n.role.value === 'StaticText' && n.name ? [n.name.value.trim()] : []), ...(n.childIds || []).flatMap((c) => texts(byId.get(c)))]);
        const twice = nodes.filter((n) => !n.ignored && n.role && n.role.value === 'cell').flatMap((n) => texts(n).filter((t) => labels.includes(t)).map((t) => `${t} in "${n.name && n.name.value}"`));
        assert.ok(labels.length >= 2, `${w} px: the cards' labelled cells (${labels})`);
        assert.deepEqual(twice, [], `${w} px: the column's name shown before a field is a text of its cell, read twice with the header`);
      }
      await pg.click('#mkt-0-3-default');
      if (w < 1000) await pg.tap('#run'); else await pg.click('#run');
      await pg.waitForSelector('#status.ok', { timeout: 60000 });
      assert.equal(await m(), 0, `${w} px after the run`);
      await ctx.close();
    }
    out.push('360, 320 and 1280 px: no sideways page scroll with the table and after the run; on a phone the cards keep the table\'s roles (written out, and in the accessibility tree), a column\'s name not read twice in its cells');
  }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(DEV, { recursive: true, force: true }); }
  results.push(`${ID}: ` + out.join('; '));
}
module.exports = { mkvChecks, mkvNodeChecks };

if (require.main === module) { // alone: node tests/mkv-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox', ...AB.launchArgs()] });
    const results = [], external = [], errors = [];
    try {
      await mkvChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('MKV DEFAULT TRACK E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('MKV DEFAULT TRACK E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
