// Browser checks for Unlock PDF and Protect PDF, on the samples of research/unlock-pdf/make-samples.mjs (made into a
// temporary folder). Every saved copy is read again by poppler's pdfinfo and pdftotext (not this site's library):
// encrypted or not, its permission flags, its text. The boundary the pages keep is checked from the page:
//   - a file that opens without a password but is locked: empty and wrong passwords give no copy, the permissions
//     password gives a copy with no restrictions (RC4, AES-128 and AES-256); a near miss of it gives no copy
//   - a file opened with its open password keeps its locks
//   - the passwords are not in the console, the address, storage, the page's HTML or any message
// Called from e2e.cjs (pdfpwChecks), or alone on a built site: node tests/pdf-password-e2e.cjs [dist folder]
require('./tmp-root.cjs'); // this run's temporary folders: one root, taken away at the end
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

function samples() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfpw-e2e-'));
  execFileSync(process.execPath, [path.join(ROOT, 'research/unlock-pdf/make-samples.mjs'), dir], { stdio: 'ignore' });
  return dir;
}
// poppler's view of a saved file: status, Encrypted line, text
function poppler(file, upw) {
  const r = spawnSync('pdfinfo', [...(upw != null ? ['-upw', upw] : []), file], { encoding: 'utf8' });
  const m = /Encrypted:\s+(no|yes)(?: \(([^)]*)\))?/.exec(r.stdout || '');
  const t = spawnSync('pdftotext', [...(upw != null ? ['-upw', upw] : []), file, '-'], { encoding: 'utf8' }).stdout || '';
  return { status: r.status, encrypted: m ? m[1] === 'yes' : null, flags: (m && m[2]) || '', text: t };
}

async function pdfpwChecks({ browser, base, results, external, errors, axeJs }) {
  const DEV = samples(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfpw-out-'));
  const out = [], secrets = ['open-me', 'owner-pw', '열어 주세요', '권한-암호🔑', 'Prot3ct-me!', 'Perm-Only-9'];
  const logs = [];
  const open = async (id, opts = {}) => {
    const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(`${id}: ${e}`));
    pg.on('console', (m) => { logs.push(m.text()); if (m.type() === 'error') errors.push(`${id}: ${m.text()}`); });
    pg.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', ''].includes(u.hostname) && !/^(blob|data):/.test(r.url())) external.push(r.url()); logs.push(r.url()); });
    await pg.goto(`${base}/en/${id}/`, { waitUntil: 'networkidle' }); return [ctx, pg];
  };
  const blobOf = (pg, href) => pg.evaluate(async (h) => { const buf = new Uint8Array(await (await fetch(h)).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(s); }, href).then((b) => Buffer.from(b, 'base64'));
  const start = async (pg) => { await pg.click('#run'); await pg.waitForSelector('#status.ok, #status.err', { timeout: 120000 }); return pg.$eval('#status', (e) => [e.className, e.textContent]); };
  const saved = async (pg, name) => { const href = await pg.$eval('#output a.dl', (a) => a.href); const p = path.join(tmp, name); fs.writeFileSync(p, await blobOf(pg, href)); return p; };
  // a page where nothing of a password may be left: address, storage, HTML (the input's value property is not HTML)
  const noTrace = async (pg, what) => {
    const t = await pg.evaluate(() => [location.href, JSON.stringify(Object.entries(localStorage)), JSON.stringify(Object.entries(sessionStorage)), document.documentElement.outerHTML, document.cookie].join('\n'));
    for (const s of secrets) assert.ok(!t.includes(s), `${what}: a password is in the address, storage or HTML`);
  };
  const unlockRun = async (file, pw, { ctxOpts } = {}) => {
    const [ctx, pg] = await open('unlock-pdf', ctxOpts);
    await pg.setInputFiles('#file', path.join(DEV, file));
    await pg.waitForSelector('#pw-files li');
    const state = await pg.$eval('#pw-files', (e) => e.textContent);
    if (pw) await pg.fill('#pw', pw);
    const [cls, st] = await start(pg);
    for (const s of secrets) assert.ok(!st.includes(s), `unlock ${file}: the status names a password`);
    await noTrace(pg, `unlock ${file}`);
    const p = /\bok\b/.test(cls) ? await saved(pg, `${file}.unlocked.pdf`) : null;
    const link = await pg.$$eval('#output .err-link a', (a) => a.map((x) => x.getAttribute('href')));
    await ctx.close();
    return { ok: /\bok\b/.test(cls), st, state, p, link };
  };

  // 1. outcomes from the page, each copy read by poppler
  const U = [
    ['r4-o.pdf', '', /locked against printing, changes, copying text and pictures.*Removing those locks needs the permissions \(owner\) password/, null],
    ['r4-o.pdf', 'wrong-pw', /That is not the permissions \(owner\) password of r4-o\.pdf/, null],
    ['r4-o.pdf', 'owner-p', /That is not the permissions \(owner\) password/, null],
    ['r4-o.pdf', 'owner-pw', /the permissions password matched, so the copy has no password and no restrictions/, { encrypted: false }],
    ['r2-o.pdf', 'owner-pw', /the permissions password matched/, { encrypted: false }],
    ['r3-o-low.pdf', 'owner-pw', /the permissions password matched/, { encrypted: false }],
    ['r6-o.pdf', '', /r6-o\.pdf opens without a password but is locked against printing, changes, copying text and pictures.*Removing those locks needs the permissions \(owner\) password/, null],
    ['r6-o.pdf', 'owner-pw', /r6-o\.pdf: the permissions password matched, so the copy has no password and no restrictions/, { encrypted: false }],
    ['r6-o.pdf', 'Owner-pw', /That is not the permissions \(owner\) password of r6-o\.pdf/, null],
    ['r6-o.pdf', 'owner-p', /That is not the permissions \(owner\) password of r6-o\.pdf/, null],
    ['r6-ko-o.pdf', '권한-암호🔑', /r6-ko-o\.pdf: the permissions password matched/, { encrypted: false }],
    ['r6-u.pdf', 'open-me', /r6-u\.pdf: this password opens the file and is also its permissions password/, { encrypted: false }],
    ['r4-u.pdf', 'open-me', /this password opens the file and is also its permissions password/, { encrypted: false }],
    ['r4-uo.pdf', '', /needs a password to open\. Type it in Password/, null],
    ['r4-uo.pdf', 'wrong-pw', /That password does not open r4-uo\.pdf\. This tool does not guess or recover passwords\./, null],
    ['r4-uo.pdf', 'open-me', /stays locked against changes, copying text and pictures/, { encrypted: true, flags: /print:yes copy:no change:no/ }],
    ['r4-uo.pdf', 'owner-pw', /the permissions password matched/, { encrypted: false }],
    ['r3-uo.pdf', 'open-me', /stays locked against changes, copying/, { encrypted: true, flags: /print:yes copy:no change:no/ }],
    ['r6-uo.pdf', 'open-me', /r6-uo\.pdf: the copy opens without a password but stays locked against changes, copying text and pictures.*it is not the permissions password/, { encrypted: true, flags: /print:yes copy:no change:no.*AES-256/ }],
    ['r6-uo.pdf', 'owner-pw', /r6-uo\.pdf: the permissions password matched, so the copy has no password and no restrictions/, { encrypted: false }],
    ['r6-uo.pdf', 'OWNER-PW', /That password does not open r6-uo\.pdf/, null],
    ['r6-ua.pdf', 'open-me', /the copy has no password; the file had no restrictions to keep/, { encrypted: false }],
    ['r6-ko.pdf', '열어 주세요', /stays locked against printing/, { encrypted: true, flags: /print:no/ }],
    ['r4-latin.pdf', 'Eigentümer-ß', /the permissions password matched/, { encrypted: false }],
    ['cert.pdf', 'x', /is encrypted for specific certificates, not with a password/, null],
    ['drm.pdf', 'x', /is protected by a security plug-in \(FOPN_foweb\)/, null],
    ['plain.pdf', '', /has no password and no restrictions, so there is nothing to remove/, null],
  ];
  for (const [file, pw, re, copy] of U) {
    const r = await unlockRun(file, pw);
    assert.ok(re.test(r.st), `unlock ${file} with ${JSON.stringify(pw)}: ${r.st}`);
    assert.equal(!!r.p, !!copy, `unlock ${file} with ${JSON.stringify(pw)}: a copy ${copy ? 'expected' : 'not expected'}: ${r.st}`);
    if (copy) {
      const q = poppler(r.p);
      assert.equal(q.status, 0, `${file}: poppler opens the copy without a password`);
      assert.equal(q.encrypted, copy.encrypted, `${file}: poppler Encrypted ${copy.encrypted} (${q.flags})`);
      if (copy.flags) assert.ok(copy.flags.test(q.flags), `${file}: flags ${q.flags}`);
      assert.ok(/Sample page 1 of 3: quarterly figures/.test(q.text) && /Line two on page 3/.test(q.text), `${file}: text kept`);
    }
    out.push(`${file}/${pw === '' ? 'empty' : pw === 'owner-pw' ? 'owner' : pw === 'open-me' ? 'open' : 'other'}: ${copy ? (copy.encrypted ? 'copy keeps locks' : 'copy unlocked') : 'no copy'}`);
  }
  // the line shown once a file is chosen
  { const r = await unlockRun('r4-o.pdf', ''); assert.ok(/opens without a password but is locked against .*\(AES-128\)\. Type its permissions \(owner\) password/.test(r.state), r.state); }
  { // AES-256: the same lines as the other ciphers, and no line that says its locks stay
    const a = await unlockRun('r6-o.pdf', ''); assert.ok(/r6-o\.pdf: opens without a password but is locked against .*\(AES-256\)\. Type its permissions \(owner\) password to remove those locks/.test(a.state), a.state);
    const b = await unlockRun('r6-uo.pdf', ''); assert.ok(/r6-uo\.pdf: needs a password to open \(AES-256\) and is locked against .*the permissions password removes the locks too/.test(b.state), b.state);
    for (const t of [a.state, b.state, a.st, b.st]) assert.ok(!/does not remove the locks|keeps the restrictions whichever|the locks stay/.test(t), t);
  }
  // several files, one password: a ZIP plus each file, and the refused one named in a note
  {
    const [ctx, pg] = await open('unlock-pdf');
    await pg.setInputFiles('#file', ['r4-uo.pdf', 'r6-uo.pdf', 'r2-o.pdf'].map((f) => path.join(DEV, f)));
    await pg.fill('#pw', 'open-me');
    const [cls, st] = await start(pg);
    const links = await pg.$$eval('#output a.dl', (a) => a.map((x) => x.getAttribute('download')));
    assert.ok(/ok/.test(cls) && /That is not the permissions \(owner\) password of r2-o\.pdf/.test(st + await pg.$eval('#output', (e) => e.textContent)), st);
    assert.deepEqual(links.sort(), ['r4-uo-unlocked.pdf', 'r6-uo-unlocked.pdf', 'unlocked-pdfs.zip'], links.join());
    await ctx.close(); out.push('3 files, one password: 2 copies + ZIP, 1 refused with its reason');
  }
  // offline: the page loaded, then the network cut; unlocking still works and asks for nothing
  {
    const [ctx, pg] = await open('unlock-pdf');
    await pg.setInputFiles('#file', path.join(DEV, 'r6-uo.pdf'));
    await pg.waitForSelector('#pw-files li');
    await pg.fill('#pw', 'open-me');
    const before = logs.length; await ctx.setOffline(true);
    const [cls] = await start(pg);
    assert.ok(/ok/.test(cls), 'offline unlock');
    assert.equal(logs.slice(before).filter((l) => /^https?:/.test(l)).length, 0, 'requests while unlocking');
    await ctx.close(); out.push('unlock offline: done, 0 requests');
  }

  // 2. Protect PDF
  const protectRun = async (file, { p1, p2 = p1, owner = '', print = true, copy = true, edit = true }) => {
    const [ctx, pg] = await open('protect-pdf');
    await pg.setInputFiles('#file', path.join(DEV, file));
    await pg.fill('#pw1', p1); await pg.fill('#pw2', p2); if (owner) await pg.fill('#pw3', owner);
    for (const [id, v] of [['#pt-print', print], ['#pt-copy', copy], ['#pt-edit', edit]]) if (!v) await pg.uncheck(id);
    const [cls, st] = await start(pg);
    for (const s of secrets) assert.ok(!st.includes(s), `protect ${file}: the status names a password`);
    await noTrace(pg, `protect ${file}`);
    const p = /\bok\b/.test(cls) ? await saved(pg, `${file}.protected.pdf`) : null;
    await ctx.close(); return { ok: /\bok\b/.test(cls), st, p };
  };
  {
    const r = await protectRun('plain.pdf', { p1: 'Prot3ct-me!' });
    assert.ok(r.ok && /Keep the password where you will find it again/.test(r.st), r.st);
    assert.notEqual(poppler(r.p).status, 0, 'protected copy: poppler needs the password');
    const q = poppler(r.p, 'Prot3ct-me!'); assert.equal(q.status, 0); assert.ok(/AES-256/.test(q.flags) && /print:yes copy:yes change:yes/.test(q.flags), q.flags); assert.ok(/Line two on page 2/.test(q.text));
    const u = await unlockRun(path.relative(DEV, r.p), 'Prot3ct-me!');
    assert.ok(u.ok && /no restrictions to keep/.test(u.st), 'unlock of a protected copy: ' + u.st);
    out.push('protect: AES-256, poppler needs the password and opens with it; Unlock takes it back off');
  }
  {
    const r = await protectRun('plain.pdf', { p1: 'Prot3ct-me!', owner: 'Perm-Only-9', print: false, copy: false });
    const q = poppler(r.p, 'Prot3ct-me!'); assert.ok(/print:no copy:no change:yes/.test(q.flags), q.flags);
    out.push('protect with restrictions: print:no copy:no as chosen');
  }
  {
    const r = await protectRun('plain.pdf', { p1: '열어 주세요' });
    assert.equal(poppler(r.p, '열어 주세요').status, 0, 'Korean password: poppler opens with it');
    out.push('protect with a Korean password: poppler opens it');
  }
  for (const [o, re] of [[{ p1: 'Prot3ct-me!', p2: 'Prot3ct-me' }, /The two passwords to open are not the same/], [{ p1: '' }, /Type a password to open/],
    [{ p1: 'Prot3ct-me!', print: false }, /Restrictions need a permissions password/], [{ p1: 'Prot3ct-me!', owner: 'Prot3ct-me!', copy: false }, /must differ from the password to open/]]) {
    const r = await protectRun('plain.pdf', o); assert.ok(!r.ok && re.test(r.st), r.st);
  }
  { const r = await protectRun('r6-uo.pdf', { p1: 'Prot3ct-me!' }); assert.ok(!r.ok && /already has a password or restrictions/.test(r.st), r.st); }
  {
    const [ctx, pg] = await open('protect-pdf');
    await pg.fill('#pw1', 'abc');
    assert.ok(/only 3 characters/.test(await pg.$eval('#pw1-hint', (e) => e.textContent)), 'short password note');
    for (const id of ['#pw1', '#pw2', '#pw3']) assert.equal(await pg.$eval(id, (e) => [e.type, e.autocomplete].join()), 'password,new-password', id);
    assert.equal(await pg.$eval('#pw1', (e) => e.hasAttribute('value')), false, 'no value attribute');
    await ctx.close();
  }
  {
    const [ctx, pg] = await open('protect-pdf');
    await pg.setInputFiles('#file', path.join(DEV, 'plain.pdf'));
    await pg.fill('#pw1', 'Prot3ct-me!'); await pg.fill('#pw2', 'Prot3ct-me!');
    const before = logs.length; await ctx.setOffline(true);
    const [cls] = await start(pg);
    assert.ok(/ok/.test(cls), 'offline protect');
    assert.equal(logs.slice(before).filter((l) => /^https?:/.test(l)).length, 0, 'requests while protecting');
    await ctx.close(); out.push('protect offline: done, 0 requests');
  }
  // nothing typed into a password field reached the console
  for (const s of secrets) assert.ok(!logs.some((l) => l.includes(s)), 'a password in the console or a request');

  // 3. another PDF tool links Unlock PDF under its encrypted-file message
  {
    const [ctx, pg] = await open('merge-pdf');
    await pg.setInputFiles('#file', ['plain.pdf', 'r4-uo.pdf'].map((f) => path.join(DEV, f)));
    const [cls, st] = await start(pg);
    const link = await pg.$$eval('#output .err-link a', (a) => a.map((x) => x.getAttribute('href')));
    assert.ok(/err/.test(cls) && /Unlock PDF on this site/.test(st), st);
    assert.deepEqual(link, ['/en/unlock-pdf/'], 'merge-pdf: link to Unlock PDF');
    await ctx.close(); out.push('merge-pdf: encrypted message links /en/unlock-pdf/');
  }
  results.push('unlock-pdf, protect-pdf: ' + out.join('; '));
  fs.rmSync(DEV, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true });
  void axeJs;
}
module.exports = { pdfpwChecks, samples };

if (require.main === module) { // alone: node tests/pdf-password-e2e.cjs [dist]
  const { chromium } = require(require('./paths.cjs').pwCore);
  const { serve } = require('./serve.cjs');
  (async () => {
    const dist = process.argv[2] || path.join(__dirname, '..', 'dist');
    const server = await serve(dist, 0, { keepAlive: false });
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: require('./paths.cjs').chromeBin, args: ['--no-sandbox'] });
    const results = [], external = [], errors = [];
    try {
      await pdfpwChecks({ browser, base, results, external, errors, axeJs: require('./paths.cjs').axeJs });
      assert.deepEqual(external, [], 'external requests: ' + external.join(', '));
      assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
      console.log(results.join('\n'));
      console.log('PDF PASSWORD E2E OK');
    } catch (e) {
      console.log(results.join('\n'));
      console.error('PDF PASSWORD E2E FAIL:', e.message);
      process.exitCode = 1;
    } finally { await browser.close(); server.close(); }
  })();
}
