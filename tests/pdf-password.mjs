// Unit tests of src/pdf-password.js (Unlock PDF and Protect PDF) in Node, on the samples of
// research/unlock-pdf/make-samples.mjs (made into a temporary folder). Where poppler's pdfinfo is installed, every
// copy is also read by it (a reader that is not this site's library). Exit code 0 = all passed.
// Run from bets/webtools/site: node tests/pdf-password.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PL = await import(path.join(SITE, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js'));
const E = await import(path.join(SITE, 'src/pdf-password.js'));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfpw-'));
execFileSync(process.execPath, [path.join(SITE, 'research/unlock-pdf/make-samples.mjs'), DIR], { stdio: 'ignore' });
const LIST = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));
const read = (f) => new Uint8Array(fs.readFileSync(path.join(DIR, f)));
const POPPLER = spawnSync('pdfinfo', ['-v']).status === 0;
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
// pdfinfo of a file: { encrypted: bool, flags: 'print:yes copy:no ...' } (no password given)
const pdfinfo = (bytes, upw) => {
  const f = path.join(DIR, 'out-' + crypto.randomUUID() + '.pdf'); fs.writeFileSync(f, bytes);
  const r = spawnSync('pdfinfo', [...(upw != null ? ['-upw', upw] : []), f], { encoding: 'utf8' });
  const m = /Encrypted:\s+(no|yes)(?: \(([^)]*)\))?/.exec(r.stdout || '');
  const t = spawnSync('pdftotext', [...(upw != null ? ['-upw', upw] : []), f, '-'], { encoding: 'utf8' }).stdout || '';
  fs.rmSync(f);
  return { status: r.status, encrypted: m ? m[1] === 'yes' : null, flags: m && m[2] || '', text: t, title: (/^Title:\s+(.*)$/m.exec(r.stdout || '') || [])[1] };
};

// 1. MD5 against Node's, RC4 against a published test vector
for (let len = 0; len < 300; len += 7) { const b = crypto.randomBytes(len); eq(Buffer.from(E.md5(b)).toString('hex'), crypto.createHash('md5').update(b).digest('hex'), 'md5 ' + len); }
eq(Buffer.from(E.rc4(Buffer.from('Key'), Buffer.from('Plaintext'))).toString('hex'), 'bbf316e8d940af0ad3', 'rc4 vector');
eq(Buffer.from(E.rc4(Buffer.from('Wiki'), Buffer.from('pedia'))).toString('hex'), '1021bf0420', 'rc4 vector 2');

// 2. the password check of revisions 2 to 4, on every sample
const enc = LIST.filter((x) => x.alg && x.alg !== 'r6');
for (const x of enc) {
  const doc = await PL.PDFDocument.load(read(x.file), { ignoreEncryption: true, updateMetadata: false });
  const info = E.readEncryption(PL, doc), c = E.classify(info);
  eq(c.kind, 'standard', x.file);
  const role = (pw) => E.whichPassword(info, c, pw).role;
  // the library makes the owner password the open password when none is given ('u'), which is then the owner password
  eq(role(x.owner), 'owner', `${x.file}: owner password`);
  if (x.user && x.user !== x.owner) eq(role(x.user), 'user', `${x.file}: open password`);
  eq(E.opensWithoutPassword(info, c), x.user === '', `${x.file}: opens without a password`);
  eq(role(''), x.user === '' ? 'user' : null, `${x.file}: empty password is not the owner password`);
  for (let i = 0; i < 40; i++) { const g = crypto.randomBytes(1 + (i % 20)).toString('base64'); eq(role(g), null, `${x.file}: random guess ${i}`); }
  for (const g of [x.owner + ' ', x.owner.slice(0, -1), x.owner.toUpperCase(), 'owner', 'password']) if (g !== x.owner) eq(role(g), null, `${x.file}: near miss`);
}

// 2b. AES-256: the password check and the /Perms check, on every AES-256 sample
for (const x of LIST.filter((y) => y.alg === 'r6' && y.file !== 'r6-big.pdf')) {
  const doc = await PL.PDFDocument.load(read(x.file), { ignoreEncryption: true, updateMetadata: false });
  const info = E.readEncryption(PL, doc), c = E.classify(info);
  eq(c.kind, 'standard-aes256', x.file);
  const ko = await E.aes256Key(info, x.owner);
  eq(ko && ko.role, 'owner', `${x.file}: owner password`);
  if (x.user !== x.owner) { const ku = await E.aes256Key(info, x.user); eq(ku && ku.role, 'user', `${x.file}: open password`); eq(Buffer.from(ku.key).toString('hex'), Buffer.from(ko.key).toString('hex'), `${x.file}: both passwords give the same file key`); }
  eq(await E.aes256Key(info, 'wrong-pw'), null, `${x.file}: wrong password`);
  eq(await E.permsMatch(info, ko.key), true, `${x.file}: /Perms matches /P`);
  // the same key against permission values that differ from the protected copy
  eq(await E.permsMatch({ ...info, p: info.p ^ 16 }, ko.key), false, `${x.file}: a different P does not match`);
  eq(await E.permsMatch({ ...info, encryptMetadata: !info.encryptMetadata }, ko.key), false, `${x.file}: a different EncryptMetadata does not match`);
  eq(E.classify({ ...info, r: 5 }).kind, 'unsupported', 'revision 5 is refused');
  eq(E.classify({ ...info, perms: null }).kind, 'unsupported', 'no Perms is refused');
}

// 3. unlock on every sample: outcome, the copy's encryption as poppler and this library read it, the text kept
const expectUnlock = (x, pw) => {
  const restricted = E.restrictions(x.perms).length > 0, r6 = x.alg === 'r6';
  if (pw === '' && x.user !== '') return { refuse: 'needPassword' };
  if (!r6 && pw === x.owner && pw !== '') return { mode: 'full' };
  if (r6 && x.user === '' && restricted) return { refuse: 'aes256Restricted' };
  if (x.user === '' && restricted) return { refuse: pw === '' ? 'ownerNeeded' : 'notOwner' };
  if (pw === x.user || pw === x.owner || x.user === '') return { mode: restricted ? 'kept' : 'noRestrictions' };
  return { refuse: 'wrong' };
};
const rows = [];
for (const x of LIST.filter((y) => y.alg && y.file !== 'r6-big.pdf')) {
  for (const pw of [...new Set([x.user, x.owner, '', 'wrong-pw', x.owner.slice(0, -1)])]) {
    const want = expectUnlock(x, pw);
    const r = await E.unlock(PL, read(x.file), pw);
    eq(r.refuse || r.mode, want.refuse || want.mode, `${x.file} with ${pw === x.owner ? 'owner' : pw === x.user ? 'open' : JSON.stringify(pw)} password`);
    if (!r.bytes) { rows.push([x.file, pw === x.owner ? 'owner' : pw === x.user ? 'user' : 'other', r.refuse]); continue; }
    ok(!JSON.stringify({ ...r, bytes: undefined }).includes(pw) || pw === '', 'no password in the result');
    // this library: no encryption left, or the same restrictions with an empty open password
    const back = await PL.PDFDocument.load(r.bytes, { ignoreEncryption: true, updateMetadata: false });
    const bi = E.readEncryption(PL, back);
    if (r.mode === 'kept') { ok(bi && bi.v === 5 && bi.r === 6, 'kept: AES-256'); eq(E.restrictions(E.permissions(bi)), E.restrictions(x.perms), `${x.file}: same restrictions`); }
    else ok(!bi, `${x.file}: no encryption left`);
    ok(r.mode === 'kept' || !Buffer.from(r.bytes).toString('latin1').includes('Encrypt'), `${x.file}: no Encrypt left in the copy`);
    ok(r.mode !== 'kept' || Buffer.from(r.bytes).toString('latin1').split('/Filter /Standard').length === 2, `${x.file}: one encryption dictionary, the new one`);
    eq(back.getPageCount(), 3, 'pages');
    if (POPPLER) {
      const p = pdfinfo(r.bytes);
      eq(p.status, 0, `${x.file}: poppler opens the copy without a password`);
      eq(p.encrypted, r.mode === 'kept', `${x.file}: poppler says encrypted ${r.mode === 'kept'}`);
      if (r.mode === 'kept') { const pr = (k) => new RegExp(`${k}:no`).test(p.flags); eq(pr('print'), x.perms.printing === undefined || x.perms.printing === false, `${x.file}: print flag`); eq(pr('copy'), !x.perms.copying, `${x.file}: copy flag`); }
      eq(p.title, 'Sample for Unlock PDF', `${x.file}: poppler reads the title`);
      ok(/Sample page 1 of 3: quarterly figures/.test(p.text) && /Line two on page 3/.test(p.text), `${x.file}: text kept`);
    }
    rows.push([x.file, pw === x.owner ? 'owner' : pw === x.user ? 'user' : 'other', r.mode]);
  }
}
// refusals before any password
for (const [f, want] of [['cert.pdf', 'certificate'], ['drm.pdf', 'handler'], ['v3.pdf', 'unsupported'], ['plain.pdf', 'notEncrypted']]) {
  for (const pw of ['', 'owner-pw']) eq((await E.unlock(PL, read(f), pw)).refuse, want, `${f}: ${want}`);
}

// 4. the owner check compares against /O: with a different /O value the owner password no longer matches
{
  const x = LIST.find((y) => y.file === 'r4-o.pdf');
  const doc = await PL.PDFDocument.load(read(x.file), { ignoreEncryption: true, updateMetadata: false });
  const info = E.readEncryption(PL, doc), c = E.classify(info);
  const bad = { ...info, o: Uint8Array.from(info.o, (b, i) => (i === 3 ? b ^ 1 : b)) };
  eq(E.whichPassword(bad, c, x.owner).role, null, 'changed O: owner password no longer matches');
}

// 5. protect: AES-256, the open password needed, the permissions as chosen; Unicode passwords; Info strings kept
for (const [user, owner, perms] of [['open-me', '', {}], ['open-me', 'owner-pw', { printing: 'highResolution', copying: false }], ['열어 주세요 🔑', '권한', { printing: false }], ['a', 'b', { printing: 'lowResolution', copying: true }]]) {
  const all = { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true };
  const p = owner ? { ...all, ...perms } : all;
  const r = await E.protect(PL, read('plain.pdf'), { userPassword: user, ownerPassword: owner, permissions: p });
  ok(r.bytes, 'protect result');
  const back = await PL.PDFDocument.load(r.bytes, { ignoreEncryption: true, updateMetadata: false });
  const bi = E.readEncryption(PL, back);
  ok(bi.v === 5 && bi.r === 6, 'AES-256 R6');
  eq(E.restrictions(E.permissions(bi)), E.restrictions(p), 'permissions as chosen');
  const opened = await PL.PDFDocument.load(r.bytes, { password: user, updateMetadata: false });
  eq(opened.getPageCount(), 3, 'opens with the open password');
  if (POPPLER) {
    eq(pdfinfo(r.bytes).status === 0, false, 'poppler: needs the password');
    const q = pdfinfo(r.bytes, user);
    eq(q.status, 0, `poppler opens with the open password ${JSON.stringify(user)}`);
    ok(/AES-256/.test(q.flags), 'poppler: AES-256');
    ok(/Line two on page 2/.test(q.text), 'poppler: text');
    eq(q.title, 'Sample for Unlock PDF', 'poppler: the title (document information) is kept as text');
    eq(/print:no/.test(q.flags), p.printing === false, 'poppler: print flag');
  }
  // and Unlock takes it back: open password removes the password, the restrictions stay when there are any
  const u = await E.unlock(PL, r.bytes, user);
  eq(u.mode, E.restrictions(p).length ? 'kept' : 'noRestrictions', 'unlock of a protected copy');
}
eq((await E.protect(PL, read('r6-uo.pdf'), { userPassword: 'x', permissions: {} })).refuse, 'encrypted', 'protect refuses an encrypted file');
await assert.rejects(E.protect(PL, read('plain.pdf'), { userPassword: 'x', ownerPassword: '', permissions: { printing: false } }), /need a permissions password/);
n++;
// 6. random permissions passwords: 32 characters from 62, all different
{ const s = new Set(Array.from({ length: 200 }, () => E.randomPassword())); eq(s.size, 200, 'random passwords differ'); ok([...s].every((p) => /^[A-Za-z0-9]{32}$/.test(p)), 'random password form'); }

fs.writeFileSync(path.join(DIR, 'unlock-rows.tsv'), rows.map((r) => r.join('\t')).join('\n') + '\n');
fs.rmSync(DIR, { recursive: true, force: true });
console.log(`pdf-password: ${n} checks passed (${rows.length} unlock runs${POPPLER ? ', each copy read by poppler' : ', poppler not installed'})`);
