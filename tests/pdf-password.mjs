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

// poppler's own owner check: it opens the file with this owner password and a user password that fits no sample
const popplerOwner = (file, pw) => spawnSync('pdfinfo', ['-opw', pw, '-upw', 'zz-no-sample-has-this-password-zz', path.join(DIR, file)], { encoding: 'utf8' }).status === 0;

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
  // the owner check Unlock uses: the owner password only, never the empty text, never a near miss
  eq(Buffer.from(await E.aes256OwnerKey(info, x.owner)).toString('hex'), Buffer.from(ko.key).toString('hex'), `${x.file}: owner check gives the file key`);
  eq(await E.aes256OwnerKey(info, ''), null, `${x.file}: the empty password is not the owner password`);
  if (x.user !== x.owner) eq(await E.aes256OwnerKey(info, x.user), null, `${x.file}: the open password is not the owner password`);
  for (const g of [x.owner + ' ', ' ' + x.owner, x.owner.slice(0, -1), x.owner.slice(1), x.owner.toUpperCase(), x.owner.toLowerCase(), x.owner.normalize('NFD'), 'owner', 'password'])
    if (g !== x.owner && new TextEncoder().encode(g).join() !== new TextEncoder().encode(x.owner).join()) eq(await E.aes256OwnerKey(info, g), null, `${x.file}: near miss ${JSON.stringify(g)} is not the owner password`);
  // the same /O check worked out with Node's own SHA-2 and AES (hash6Node below), not the site's code
  eq(Buffer.from(hash6Node(Buffer.from(x.owner), info.o.subarray(32, 40), info.u.subarray(0, 48))).toString('hex'), Buffer.from(info.o.subarray(0, 32)).toString('hex'), `${x.file}: /O as Node works it out`);
  eq(await E.permsMatch(info, ko.key), true, `${x.file}: /Perms matches /P`);
  // the same key against permission values that differ from the protected copy
  eq(await E.permsMatch({ ...info, p: info.p ^ 16 }, ko.key), false, `${x.file}: a different P does not match`);
  eq(await E.permsMatch({ ...info, encryptMetadata: !info.encryptMetadata }, ko.key), false, `${x.file}: a different EncryptMetadata does not match`);
  eq(E.classify({ ...info, r: 5 }).kind, 'unsupported', 'revision 5 is refused');
  eq(E.classify({ ...info, perms: null }).kind, 'unsupported', 'no Perms is refused');
}

// revision 6 password hash (as qpdf and PDF.js implement it) with Node's crypto only, to check the site's against
function hash6Node(pw, salt, udata) {
  pw = Buffer.from(pw).subarray(0, 127);
  let K = crypto.createHash('sha256').update(Buffer.concat([pw, salt, udata])).digest();
  for (let round = 0; ; round++) {
    const c = crypto.createCipheriv('aes-128-cbc', K.subarray(0, 16), K.subarray(16, 32)); c.setAutoPadding(false);
    const E6 = Buffer.concat([c.update(Buffer.concat(Array(64).fill(Buffer.concat([pw, K, udata])))), c.final()]);
    let m = 0; for (let i = 0; i < 16; i++) m += E6[i];
    K = crypto.createHash(['sha256', 'sha384', 'sha512'][m % 3]).update(E6).digest();
    if (round >= 63 && E6[E6.length - 1] <= round - 31) break;
  }
  return K.subarray(0, 32);
}
const aesNoIv = (key, data) => { const c = crypto.createCipheriv('aes-256-cbc', key, Buffer.alloc(16)); c.setAutoPadding(false); return Buffer.concat([c.update(data), c.final()]); };

// 3. unlock on every sample: outcome, the copy's encryption as poppler and this library read it, the text kept
const expectUnlock = (x, pw) => {
  const restricted = E.restrictions(x.perms).length > 0, r6 = x.alg === 'r6';
  if (pw === '' && x.user !== '') return { refuse: 'needPassword' };
  if (pw === x.owner && pw !== '') return { mode: 'full' };
  if (x.user === '' && restricted) return { refuse: pw === '' ? 'ownerNeeded' : 'notOwner' };
  if (pw === x.user || pw === x.owner || x.user === '') return { mode: restricted ? 'kept' : 'noRestrictions' };
  return { refuse: 'wrong' };
};
const rows = [];
for (const x of LIST.filter((y) => y.alg && y.file !== 'r6-big.pdf')) {
  for (const pw of [...new Set([x.user, x.owner, '', 'wrong-pw', x.owner.slice(0, -1), x.owner.toUpperCase(), x.owner + ' ', 'owner', 'password'])]) {
    const want = expectUnlock(x, pw);
    const r = await E.unlock(PL, read(x.file), pw);
    eq(r.refuse || r.mode, want.refuse || want.mode, `${x.file} with ${pw === x.owner ? 'owner' : pw === x.user ? 'open' : JSON.stringify(pw)} password`);
    if (r.mode === 'full') {
      ok(pw === x.owner && pw !== '', `${x.file}: no restrictions only with the owner password`); eq(r.alsoOpens, pw === x.user, `${x.file}: alsoOpens`);
      if (POPPLER && (x.alg === 'r6' || !/[^\x00-\x7f]/.test(pw))) eq(popplerOwner(x.file, pw), true, `${x.file}: poppler also takes it as the owner password`);
    }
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

// 6b. AES-256: this page's owner decision and poppler's, every sample and many typed texts (research/unlock-pdf/
// owner-check-poppler.mjs writes the same comparison for all revisions)
let popplerRows = 0;
if (POPPLER) for (const x of LIST.filter((y) => y.alg === 'r6' && y.file !== 'r6-big.pdf')) {
  const info = E.readEncryption(PL, await PL.PDFDocument.load(read(x.file), { ignoreEncryption: true, updateMetadata: false }));
  for (const pw of [...new Set([x.owner, x.user, '', 'wrong-pw', x.owner.slice(0, -1), x.owner.toUpperCase(), x.owner + ' ', 'owner', 'password'])]) {
    eq(!!(await E.aes256OwnerKey(info, pw)), popplerOwner(x.file, pw), `${x.file} typed ${pw === x.owner ? 'owner' : JSON.stringify(pw)}: the same owner decision as poppler`); popplerRows++;
  }
}

// 7. AES-256: a permissions password that is empty. The library always writes one, so the file key of a sample that
// opens without a password is taken, and /O and /OE are worked out again for the empty owner password with Node's
// crypto. The empty text is that file's owner password, yet it lifts nothing.
const hexIn = (s, key) => { const m = new RegExp(`/${key} <([0-9a-fA-F]+)>`).exec(s); if (!m) throw new Error('no ' + key); return m; };
const putHex = (s, key, buf) => { const m = hexIn(s, key); const h = Buffer.from(buf).toString('hex'); assert.equal(h.length, m[1].length); return s.replace(m[0], `/${key} <${h}>`); };
for (const f of ['r6-o.pdf', 'r6-uo.pdf']) {
  const x = LIST.find((y) => y.file === f), src = Buffer.from(read(f)).toString('latin1');
  const info = E.readEncryption(PL, await PL.PDFDocument.load(read(f), { ignoreEncryption: true, updateMetadata: false }));
  const key = (await E.aes256Key(info, x.user)).key, U48 = Buffer.from(info.u.subarray(0, 48)), vs = Buffer.from('0123abcd'), ks = Buffer.from('4567efgh');
  const O = Buffer.concat([hash6Node(Buffer.alloc(0), vs, U48), vs, ks]), OE = aesNoIv(hash6Node(Buffer.alloc(0), ks, U48), Buffer.from(key));
  const b = new Uint8Array(Buffer.from(putHex(putHex(src, 'O', Buffer.concat([O, Buffer.from(info.o.subarray(48))])), 'OE', OE), 'latin1'));
  const i2 = E.readEncryption(PL, await PL.PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false }));
  eq((await E.aes256Key(i2, '')).role, 'owner', `${f} with an empty owner password: the empty text passes the /O check`);
  eq(await E.aes256OwnerKey(i2, ''), null, `${f} with an empty owner password: Unlock does not take it as the owner password`);
  // the empty owner password opens the file (owner access needs no open password), so both files open without one
  const want = x.user === '' ? { '': 'ownerNeeded', 'owner-pw': 'notOwner' } : { '': 'ownerNeeded', 'open-me': 'notOwner', 'owner-pw': 'notOwner' };
  for (const [pw, w] of Object.entries(want)) { const r = await E.unlock(PL, b, pw); eq(r.refuse || r.mode, w, `${f} with an empty owner password, typed ${JSON.stringify(pw)}`); }
}

// 8. AES-256 files with an edited encryption dictionary, every sample and many typed texts. Edits of /P, /Perms,
// /EncryptMetadata, /O and /OE never give a copy without restrictions, whatever is typed; no edit gives a copy with
// fewer restrictions than the unedited file unless the file's own permissions password was typed (only edits of /U and
// /UE leave that password working). The edits keep each entry's length, so the file still parses.
const tamper = { runs: 0, leaked: 0, full: 0, byResult: {}, edits: 0 };
{
  const flip = (k, at) => (s) => { const m = hexIn(s, k), h = m[1], i = 2 * at; if (i >= h.length) throw new Error('short'); return s.replace(m[0], `/${k} <${h.slice(0, i)}${(parseInt(h[i], 16) ^ 1).toString(16)}${h.slice(i + 1)}>`); };
  const zero = (k) => (s) => { const m = hexIn(s, k); return s.replace(m[0], `/${k} <${'0'.repeat(m[1].length)}>`); };
  const swap = (a, b) => (s) => { const x = hexIn(s, a), y = hexIn(s, b); if (x[1].length !== y[1].length) throw new Error('len'); return s.replace(x[0], '@@A@@').replace(y[0], `/${b} <${x[1]}>`).replace('@@A@@', `/${a} <${y[1]}>`); };
  const setP = (fn) => (s) => s.replace(/\/P (-?\d+)/, (m, v) => { if ((fn(+v) >>> 0) === (+v >>> 0)) return m; const t = '/P ' + fn(+v); return t.length <= m.length ? t + ' '.repeat(m.length - t.length) : t; });
  const EDITS = {
    P_all: setP(() => -4), P_u32: setP(() => 4294967292), P_zero: setP(() => 0),
    ...Object.fromEntries([3, 4, 5, 6, 9, 10, 11, 12].map((bit) => [`P_allow_bit${bit}`, setP((v) => v | (1 << (bit - 1)))])),
    Perms_zero: zero('Perms'), Perms_flip0: flip('Perms', 0), Perms_flip8: flip('Perms', 8), Perms_flip15: flip('Perms', 15),
    Perms_drop: (s) => { const m = hexIn(s, 'Perms'); return s.replace(m[0], ' '.repeat(m[0].length)); },
    EncMeta_false: (s) => s.replace('/Filter /Standard', '/Filter /Standard /EncryptMetadata false'),
    O_flip0: flip('O', 0), O_flip31: flip('O', 31), O_flip_vsalt: flip('O', 33), O_flip_ksalt: flip('O', 41), O_zero: zero('O'),
    OE_flip0: flip('OE', 0), OE_flip31: flip('OE', 31), OE_zero: zero('OE'),
    U_flip0: flip('U', 0), U_flip_vsalt: flip('U', 33), U_flip_ksalt: flip('U', 41), UE_flip0: flip('UE', 0), UE_zero: zero('UE'),
    swap_O_U: swap('O', 'U'), swap_OE_UE: swap('OE', 'UE'),
    R_5: (s) => s.replace(/\/R 6/, '/R 5'), V_4: (s) => s.replace(/\/V 5/, '/V 4'),
  };
  const ownerStillWorks = (k) => /^(U_|UE_)/.test(k);
  for (const x of LIST.filter((y) => y.alg === 'r6' && y.file !== 'r6-big.pdf')) {
    const src = Buffer.from(read(x.file)).toString('latin1');
    const was = E.restrictions(x.perms);
    const typed = [...new Set(['', 'x', x.user, x.owner, x.owner.toUpperCase(), x.owner.slice(0, -1), x.owner + ' ', 'open-me', 'owner-pw', '권한-암호🔑', 'password'])];
    for (const [k, fn] of Object.entries(EDITS)) {
      const t = fn(src);
      if (t === src) { ok(k.startsWith('P_') && was.length < 7, `${x.file}: edit ${k} changed nothing`); continue; } // that permission was already given
      const b = new Uint8Array(Buffer.from(t, 'latin1'));
      tamper.edits++;
      for (const pw of typed) {
        let r; try { r = await E.unlock(PL, b, pw); } catch (e) { r = { error: true }; }
        tamper.runs++;
        const out = r.refuse || r.mode || 'error';
        tamper.byResult[out] = (tamper.byResult[out] || 0) + 1;
        const left = r.mode === 'kept' ? r.restricted : r.bytes ? [] : null;
        const fewer = left && was.some((w) => !left.includes(w));
        const owner = pw === x.owner && pw !== '';
        if (fewer && !(owner && ownerStillWorks(k))) tamper.leaked++;
        if (r.mode === 'full') { tamper.full++; ok(owner && ownerStillWorks(k), `${x.file} edit ${k} typed ${JSON.stringify(pw)}: a copy without restrictions`); }
        else n++;
      }
    }
  }
  eq(tamper.leaked, 0, 'edited AES-256 files: no copy with fewer restrictions without the permissions password');
}
// 8b. A limit of the format, recorded (not a defect to fix): in revision 6, /O and /OE are not part of how the file
// key is made, so whoever can already open a file can write a new, self-consistent /O and /OE for a permissions
// password of their own. By the values the file then holds, that text is its permissions password: this page lifts
// the restrictions with it, and Poppler gives the same answer. This assertion keeps that documented, so a change to
// the check that claims more (or a reader that answers differently) is seen.
let rewritten = 0;
for (const f of ['r6-o.pdf', 'r6-uo.pdf']) { // without and with an open password
  const x = LIST.find((y) => y.file === f), src = Buffer.from(read(f)).toString('latin1');
  const info = E.readEncryption(PL, await PL.PDFDocument.load(read(f), { ignoreEncryption: true, updateMetadata: false }));
  const key = (await E.aes256Key(info, x.user)).key, U48 = Buffer.from(info.u.subarray(0, 48)), vs = Buffer.from('89abijkl'), ks = Buffer.from('cdefmnop');
  const pw = Buffer.from('a-new-owner-pw');
  const O = Buffer.concat([hash6Node(pw, vs, U48), vs, ks]), OE = aesNoIv(hash6Node(pw, ks, U48), Buffer.from(key));
  const out = putHex(putHex(src, 'O', Buffer.concat([O, Buffer.from(info.o.subarray(48))])), 'OE', OE);
  const name = `rewritten-owner-${f}`; fs.writeFileSync(path.join(DIR, name), Buffer.from(out, 'latin1'));
  const r = await E.unlock(PL, read(name), 'a-new-owner-pw');
  eq(r.mode, 'full', `${f} with a rewritten, self-consistent /O and /OE: the new text is its permissions password by the file's values`);
  if (POPPLER) eq(popplerOwner(name, 'a-new-owner-pw'), true, `${f} with a rewritten /O and /OE: Poppler gives the same answer`);
  eq((await E.unlock(PL, read(name), x.owner)).mode === 'full', false, `${f} with a rewritten /O and /OE: the old permissions password no longer lifts anything`);
  rewritten++;
}

fs.writeFileSync(path.join(DIR, 'unlock-rows.tsv'), rows.map((r) => r.join('\t')).join('\n') + '\n');
fs.rmSync(DIR, { recursive: true, force: true });
console.log(`pdf-password: ${n} checks passed (${rows.length} unlock runs${POPPLER ? `, each copy read by poppler; AES-256 owner decision the same as poppler's in ${popplerRows} of ${popplerRows}` : ', poppler not installed'}); edited AES-256 files: ${tamper.edits} files, ${tamper.runs} runs, ${tamper.leaked} copies with fewer restrictions without the permissions password, ${tamper.full} without restrictions (all with the permissions password, edits of U or UE); ${JSON.stringify(tamper.byResult)}; rewritten /O and /OE (a limit of the format, recorded): ${rewritten} files, lifted with the new text${POPPLER ? ', as Poppler does' : ''}`);
