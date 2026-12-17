// Unlock PDF and Protect PDF: what a PDF's encryption says, and the password check this site does itself.
// No DOM and no library import: the PDF library (@cantoo/pdf-lib, which can decrypt and encrypt) is passed in as PL.
//
// The rule both pages keep: nothing is unlocked without its password.
//   - A file is decrypted only with a password the user typed (or the empty one, when the file opens without one).
//   - Restrictions come off only when this module has checked that the typed password is the owner (permissions)
//     password: ISO 32000-1 (7.6.3.1) gives full access, including changing the permissions, to that password only.
//     For revisions 2 to 4 (RC4, AES-128) the check is Algorithm 7 of ISO 32000-1 (7.6.3.4).
//   - AES-256 (revision 6): the file key is derived here (password check, then the key from /UE or /OE) and the
//     permission copy in /Perms is decrypted and compared with /P and /EncryptMetadata; a file whose entries do not
//     match is not opened, whatever is typed. Restrictions come off only when the typed (non-empty) password passes
//     the owner check against /O and the key it gives from /OE passes that /Perms check too. Sources: qpdf
//     libqpdf/QPDF_encryption.cc (hash_V5, recover_encryption_key_with_password, compute_Perms_value_V5_clear) and
//     the PDF.js encryption code in @cantoo/pdf-lib (src/core/crypto.ts, PDF20), both Apache-2.0; ISO 32000-2 itself
//     was not read. Revision 5 is refused.
//   - Certificate (public-key) security, other handlers (DRM plug-ins) and versions the spec does not define are
//     refused before any password is tried.

// Algorithm 2 step (a): the 32-byte padding string (ISO 32000-1 7.6.3.3)
const PAD = Uint8Array.of(0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a);

const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };

// MD5 (RFC 1321)
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
export function md5(data) {
  const n = data.length, total = ((n + 8) >> 6) + 1 << 6; // padded length, a multiple of 64 bytes
  const m = new Uint8Array(total); m.set(data); m[n] = 0x80;
  const bits = n * 8; for (let i = 0; i < 8; i++) m[total - 8 + i] = i < 4 ? (bits >>> (8 * i)) & 0xff : Math.floor(bits / 2 ** (8 * i)) & 0xff;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const w = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let j = 0; j < 16; j++) w[j] = m[off + 4 * j] | (m[off + 4 * j + 1] << 8) | (m[off + 4 * j + 2] << 16) | (m[off + 4 * j + 3] << 24);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; } else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; } else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = MD5_S[(i >> 4) * 4 + (i & 3)], x = (a + f + MD5_K[i] + w[g]) | 0;
      a = d; d = c; c = b; b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((v, i) => { for (let k = 0; k < 4; k++) out[4 * i + k] = (v >>> (8 * k)) & 0xff; });
  return out;
}

// RC4 (encryption and decryption are the same operation)
export function rc4(key, data) {
  const s = new Uint8Array(256); for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; const t = s[i]; s[i] = s[j]; s[j] = t; }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) { i = (i + 1) & 255; j = (j + s[i]) & 255; const t = s[i]; s[i] = s[j]; s[j] = t; out[k] = data[k] ^ s[(s[i] + s[j]) & 255]; }
  return out;
}
const xorKey = (key, v) => key.map((b) => b ^ v);

// ---------- what the encryption dictionary says ----------
// doc: the file loaded by PL with { ignoreEncryption: true } (nothing decrypted; the encryption dictionary itself is
// not encrypted). Returns null when the trailer names no encryption dictionary.
export function readEncryption(PL, doc) {
  const ctx = doc.context, ref = ctx.trailerInfo.Encrypt;
  if (!ref) return null;
  const dict = ctx.lookup(ref);
  if (!(dict instanceof PL.PDFDict)) return { ref, broken: 'the encryption entry is not a dictionary' };
  const get = (d, k) => d.lookup(PL.PDFName.of(k));
  const name = (d, k) => { const v = get(d, k); return v instanceof PL.PDFName ? v.asString().replace(/^\//, '') : null; };
  const num = (d, k) => { const v = get(d, k); return v instanceof PL.PDFNumber ? v.asNumber() : null; };
  const bytes = (d, k) => { const v = get(d, k); return v instanceof PL.PDFString || v instanceof PL.PDFHexString ? v.asBytes() : null; };
  const info = { ref, filter: name(dict, 'Filter'), subFilter: name(dict, 'SubFilter'), v: num(dict, 'V') ?? 0, r: num(dict, 'R'), length: num(dict, 'Length'), p: num(dict, 'P'),
    o: bytes(dict, 'O'), u: bytes(dict, 'U'), oe: bytes(dict, 'OE'), ue: bytes(dict, 'UE'), perms: bytes(dict, 'Perms'), encryptMetadata: !(get(dict, 'EncryptMetadata') instanceof PL.PDFBool && get(dict, 'EncryptMetadata').asBoolean() === false) };
  // crypt filters (V 4 and 5): the method of each filter the document uses by default
  const cf = get(dict, 'CF');
  info.methods = [];
  for (const k of ['StmF', 'StrF']) {
    const f = name(dict, k) || 'Identity';
    if (f === 'Identity') { info.methods.push('None'); continue; }
    const fd = cf instanceof PL.PDFDict ? get(cf, f) : null;
    info.methods.push(fd instanceof PL.PDFDict ? name(fd, 'CFM') || 'None' : `missing filter ${f}`);
    if (fd instanceof PL.PDFDict && info.length == null && info.v === 4) { const l = num(fd, 'Length'); if (l) info.length = l < 40 ? l * 8 : l; }
  }
  const ids = ctx.lookup(ctx.trailerInfo.ID);
  const id0 = ids instanceof PL.PDFArray && ids.size() ? ids.lookup(0) : null;
  info.id0 = id0 instanceof PL.PDFString || id0 instanceof PL.PDFHexString ? id0.asBytes() : null;
  return info;
}

// What this tool does with a file's encryption:
//   'standard'    revisions 2 to 4: open password and permissions (owner) password both checked here
//   'standard-aes256'  revision 6: the password (open or permissions) and the /Perms entry are checked here
//   'certificate' public-key security (encrypted for certificates, not with a password)
//   'handler'     another security handler (such as a DRM plug-in)
//   'unsupported' a standard handler version or method this tool does not read; why: the reason
export function classify(info) {
  if (info.broken) return { kind: 'unsupported', why: info.broken };
  if (info.filter !== 'Standard') {
    if (info.filter === 'Adobe.PubSec' || /^adbe\.pkcs7\.s[345]$/.test(info.subFilter || '')) return { kind: 'certificate' };
    return { kind: 'handler', name: info.filter || '(none)' };
  }
  const bad = (why) => ({ kind: 'unsupported', why });
  if (info.p == null || !info.o || !info.u) return bad('the encryption dictionary lacks O, U or P');
  if ([1, 2, 4].includes(info.v)) {
    if (![2, 3, 4].includes(info.r)) return bad(`revision ${info.r} with algorithm ${info.v}`);
    if (info.o.length < 32 || info.u.length < 32) return bad('O or U is shorter than 32 bytes');
    if (!info.id0) return bad('the file has no ID, which this encryption needs');
    const bits = info.r === 2 ? 40 : info.length ?? (info.v === 4 ? 128 : 40);
    if (!(bits >= 40 && bits <= 128 && bits % 8 === 0)) return bad(`key length ${bits}`);
    if (info.v === 4 && !info.methods.every((m) => ['None', 'V2', 'AESV2'].includes(m))) return bad(`crypt filter method ${info.methods.join(', ')}`);
    return { kind: 'standard', bits };
  }
  if (info.v === 5) {
    if (info.r === 5) return bad('AES-256 revision 5, an early form whose permission entries this tool does not check');
    if (info.r !== 6) return bad(`revision ${info.r} with algorithm 5`);
    if (!info.methods.every((m) => ['None', 'AESV3'].includes(m))) return bad(`crypt filter method ${info.methods.join(', ')}`);
    if (info.o.length < 48 || info.u.length < 48 || !info.oe || info.oe.length < 32 || !info.ue || info.ue.length < 32 || !info.perms || info.perms.length < 16) return bad('AES-256 entries O, U, OE, UE or Perms missing or too short');
    return { kind: 'standard-aes256' };
  }
  return bad(`algorithm ${info.v}`);
}

// The cipher, for messages: RC4 or AES with its key length
export function cipherName(info, c) {
  if (c.kind === 'standard-aes256') return 'AES-256';
  if (info.v === 4 && info.methods.includes('AESV2')) return 'AES-128';
  return `RC4 ${c.bits}-bit`;
}

// ---------- permissions (P, ISO 32000-1 Table 22) ----------
// Read as for a revision 2 handler when R is 2 (bit 3 is full printing, bit 5 covers accessibility, bit 6 forms,
// bit 4 page assembly), else bit by bit. The result is what Protect writes back (cantoo permission names), so a
// copy that keeps the restrictions allows no more than the file did.
export function permissions(info) {
  const P = info.p >>> 0, bit = (n) => (P & (1 << (n - 1))) !== 0;
  if (info.r === 2) return { printing: bit(3) ? 'highResolution' : false, modifying: bit(4), copying: bit(5), annotating: bit(6), fillingForms: bit(6), contentAccessibility: bit(5), documentAssembly: bit(4) };
  return { printing: bit(3) ? (bit(12) ? 'highResolution' : 'lowResolution') : false, modifying: bit(4), copying: bit(5), annotating: bit(6), fillingForms: bit(9), contentAccessibility: bit(10), documentAssembly: bit(11) };
}
// keys of the operations a permission set forbids, in a fixed order (the page turns them into words)
export function restrictions(perms) {
  const out = [];
  if (!perms.printing) out.push('print'); else if (perms.printing === 'lowResolution') out.push('printHigh');
  for (const [k, w] of [['modifying', 'modify'], ['copying', 'copy'], ['annotating', 'annotate'], ['fillingForms', 'forms'], ['contentAccessibility', 'accessibility'], ['documentAssembly', 'assemble']]) if (!perms[k]) out.push(w);
  return out;
}

// ---------- passwords of revisions 2 to 4 (ISO 32000-1 7.6.3.3 and 7.6.3.4) ----------
// The byte strings a typed password can stand for. ISO 32000-1 does not say how letters outside one byte are
// encoded for these revisions; programs differ, so both forms in use are tried: UTF-8, and the low byte of each
// character (what the PDF library itself uses, as PDF.js does). A typed password that fits in one byte per
// character is that byte string only.
export function passwordForms(pw) {
  const chars = [...pw].map((c) => c.codePointAt(0));
  if (chars.every((c) => c < 256)) return [Uint8Array.from(chars)];
  const low = Uint8Array.from([...pw].flatMap((c) => [...c].map((u) => u.charCodeAt(0) & 0xff)));
  return [new TextEncoder().encode(pw), low];
}
// what to hand the library so it uses exactly these bytes (it takes the low byte of each character)
export const asLibraryPassword = (b) => String.fromCharCode(...b);

const pad32 = (pw) => { const out = new Uint8Array(32), n = Math.min(32, pw.length); out.set(pw.subarray(0, n)); out.set(PAD.subarray(0, 32 - n), n); return out; };
const keyBytes = (info, c) => (info.r === 2 ? 5 : c.bits / 8);

// Algorithm 2: the file encryption key from a (user) password
function fileKey(info, c, pw) {
  const p = info.p >>> 0;
  const parts = [pad32(pw), info.o.subarray(0, 32), Uint8Array.of(p & 0xff, (p >>> 8) & 0xff, (p >>> 16) & 0xff, (p >>> 24) & 0xff), info.id0];
  if (info.r >= 4 && !info.encryptMetadata) parts.push(Uint8Array.of(0xff, 0xff, 0xff, 0xff));
  let h = md5(concat(parts));
  const n = keyBytes(info, c);
  if (info.r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.subarray(0, n);
}
// Algorithm 6: is pw the user password? (compares U, the first 16 bytes from revision 3 on)
export function isUserPassword(info, c, pw) {
  if (c.kind !== 'standard') throw new Error('isUserPassword: revisions 2 to 4 only');
  const key = fileKey(info, c, pw);
  let u;
  if (info.r === 2) u = rc4(key, PAD);
  else { u = rc4(key, md5(concat([PAD, info.id0]))); for (let i = 1; i <= 19; i++) u = rc4(xorKey(key, i), u); }
  const n = info.r === 2 ? 32 : 16;
  let diff = 0; for (let i = 0; i < n; i++) diff |= u[i] ^ info.u[i];
  return diff === 0;
}
// Algorithm 7: is pw the owner (permissions) password? Steps (a) to (d) of Algorithm 3 give an RC4 key, which
// decrypts O to the user password it was made from; that must pass Algorithm 6.
export function isOwnerPassword(info, c, pw) {
  if (c.kind !== 'standard') throw new Error('isOwnerPassword: revisions 2 to 4 only');
  let h = md5(pad32(pw));
  if (info.r >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  const key = h.subarray(0, keyBytes(info, c));
  let x = info.o.subarray(0, 32);
  if (info.r === 2) x = rc4(key, x); else for (let i = 19; i >= 0; i--) x = rc4(xorKey(key, i), x);
  return isUserPassword(info, c, x);
}

// What a typed password is for a revision 2 to 4 file: { role: 'owner' | 'user' | null, bytes }. The owner check comes
// first: the owner password also opens the file. An empty password is not taken as the owner password: a file
// whose owner password is empty is treated like one whose owner password nobody typed (its restrictions stay).
export function whichPassword(info, c, pw) {
  const forms = passwordForms(pw);
  if (pw !== '') for (const b of forms) if (isOwnerPassword(info, c, b)) return { role: 'owner', bytes: b, alsoOpens: isUserPassword(info, c, b) };
  for (const b of forms) if (isUserPassword(info, c, b)) return { role: 'user', bytes: b };
  return { role: null };
}
export const opensWithoutPassword = (info, c) => isUserPassword(info, c, new Uint8Array(0));

// A permissions password for Protect PDF that nobody is told: 32 random letters and digits, so a copy that keeps the
// file's restrictions cannot be opened with full access by any password the user knows.
export function randomPassword() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', out = [];
  const r = new Uint8Array(64);
  while (out.length < 32) { crypto.getRandomValues(r); for (const v of r) if (v < 248 && out.length < 32) out.push(abc[v % 62]); }
  return out.join('');
}

// After decrypting: the old encryption dictionary (its O and U values are derived from the old
// passwords) and the file's old cross-reference and object streams are taken out, so the copy has no trace of the
// encryption. The library keeps those streams as objects of their own (an old cross-reference stream, which it cannot
// read after decrypting, as raw bytes that still name the encryption dictionary); the objects in the old object streams
// are already separate objects, and saving writes new streams. ref: the reference from readEncryption.
export function dropEncryptionLeftovers(PL, doc, ref) {
  const ctx = doc.context;
  delete ctx.trailerInfo.Encrypt;
  if (ref) ctx.delete(ref);
  let n = 0;
  for (const [r, obj] of ctx.enumerateIndirectObjects()) {
    const d = obj instanceof PL.PDFRawStream || obj instanceof PL.PDFStream ? obj.dict : null;
    const t = d && d.lookup(PL.PDFName.of('Type'));
    const raw = obj instanceof PL.PDFInvalidObject ? new TextDecoder('latin1').decode(obj.data.subarray(0, 4096)) : '';
    if ((t instanceof PL.PDFName && ['/XRef', '/ObjStm'].includes(t.asString())) || /\/Type\s*\/XRef\b/.test(raw)) { ctx.delete(r); n++; }
  }
  return n;
}

// ---------- AES-256 (revision 6): file key and the /Perms check ----------
// WebCrypto gives SHA-256/384/512 and AES-CBC with padding; the raw AES steps below are built from those calls.
const subtle = () => globalThis.crypto.subtle;
const sha = async (bits, data) => new Uint8Array(await subtle().digest('SHA-' + bits, data));
const ZERO16 = new Uint8Array(16), PAD16 = new Uint8Array(16).fill(16);
const aesKey = (raw, use) => subtle().importKey('raw', raw, 'AES-CBC', false, [use]);
// AES-CBC encryption of whole blocks, without the padding block WebCrypto appends
async function cbcEncrypt(key, iv, data) { return new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, await aesKey(key, 'encrypt'), data)).subarray(0, data.length); }
// AES decryption of one block: the block is followed by one whose decryption is a full padding block, so WebCrypto
// accepts the pair and returns the first block decrypted (CBC with a zero IV)
async function blockDecrypt(key, block) {
  const second = await cbcEncrypt(key, ZERO16, PAD16.map((v, i) => v ^ block[i]));
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: ZERO16 }, await aesKey(key, 'decrypt'), concat([block, second])));
}
async function cbcDecrypt(key, data) { // zero IV, whole blocks, no padding
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 16) { const p = await blockDecrypt(key, data.subarray(i, i + 16)); for (let k = 0; k < 16; k++) out[i + k] = p[k] ^ (i ? data[i - 16 + k] : 0); }
  return out;
}
// the revision 6 hash of a password with a salt and extra data (qpdf hash_V5)
async function hash6(pw, salt, udata) {
  let K = await sha(256, concat([pw, salt, udata]));
  for (let round = 1; ; round++) {
    const unit = concat([pw, K, udata]), K1 = new Uint8Array(unit.length * 64);
    for (let i = 0; i < 64; i++) K1.set(unit, i * unit.length);
    const E = await cbcEncrypt(K.subarray(0, 16), K.subarray(16, 32), K1);
    let m = 0; for (let i = 0; i < 16; i++) m += E[i];
    K = await sha([256, 384, 512][m % 3], E);
    if (round >= 64 && E[E.length - 1] <= round - 32) break;
  }
  return K.subarray(0, 32);
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// the typed password as revision 6 takes it: UTF-8, at most 127 bytes
const pw6 = (password) => new TextEncoder().encode(password).subarray(0, 127);
// The owner (permissions) password check against /O, then the file key from /OE; null when it is not the owner password
async function ownerKey6(info, pw) {
  const U48 = info.u.subarray(0, 48);
  if (!same(await hash6(pw, info.o.subarray(32, 40), U48), info.o.subarray(0, 32))) return null;
  return cbcDecrypt(await hash6(pw, info.o.subarray(40, 48), U48), info.oe.subarray(0, 32));
}
// The user (open) password check against /U, then the file key from /UE; null when it is not the open password
async function userKey6(info, pw) {
  if (!same(await hash6(pw, info.u.subarray(32, 40), new Uint8Array(0)), info.u.subarray(0, 32))) return null;
  return cbcDecrypt(await hash6(pw, info.u.subarray(40, 48), new Uint8Array(0)), info.ue.subarray(0, 32));
}
// The file key from a typed password ('' for none): { role: 'owner' | 'user', key } or null when it is neither
export async function aes256Key(info, password) {
  const pw = pw6(password), ko = await ownerKey6(info, pw);
  if (ko) return { role: 'owner', key: ko };
  const ku = await userKey6(info, pw);
  return ku ? { role: 'user', key: ku } : null;
}
// The owner check alone, for Unlock: the empty password is never taken as the owner password (as in whichPassword)
export const aes256OwnerKey = (info, password) => (password === '' ? Promise.resolve(null) : ownerKey6(info, pw6(password)));
export const aes256UserKey = (info, password) => userKey6(info, pw6(password));
// /Perms decrypted with the file key must repeat /P (bytes 0 to 3, low byte first), say whether metadata is encrypted
// (byte 8, T or F) and carry the letters adb (bytes 9 to 11)
export async function permsMatch(info, key) {
  const d = await blockDecrypt(key, info.perms.subarray(0, 16)), p = info.p >>> 0;
  return d[0] === (p & 255) && d[1] === ((p >>> 8) & 255) && d[2] === ((p >>> 16) & 255) && d[3] === (p >>> 24)
    && d[8] === (info.encryptMetadata ? 0x54 : 0x46) && d[9] === 0x61 && d[10] === 0x64 && d[11] === 0x62;
}

// ---------- one file ----------
// Results are plain objects; the page turns them into sentences. Nothing here logs, and no result or error carries
// the password.
const SAVE = { addDefaultPage: false, updateFieldAppearances: false }; // object streams stay on: with them off, the library garbled the document information strings of encrypted files in our test
const isNeedsPassword = (e) => /NEEDS PASSWORD/.test(String(e && e.message));
const isWrongPassword = (e) => /Password incorrect/.test(String(e && e.message));

// What a file's protection is, for the line shown when it is chosen. AES-256 files are opened once with the empty
// password to see whether they need one (AES-256: the key from the empty password, and its /Perms check).
export async function inspect(PL, bytes) {
  const doc0 = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  doc0.getPageIndices();
  const info = readEncryption(PL, doc0);
  if (!info) return { encrypted: false, pages: doc0.getPageCount() };
  const c = classify(info);
  if (c.kind !== 'standard' && c.kind !== 'standard-aes256') return { encrypted: true, refuse: c.kind, name: c.name, why: c.why };
  let opens;
  if (c.kind === 'standard') opens = opensWithoutPassword(info, c);
  else {
    const k = await aes256Key(info, '');
    opens = !!k;
    if (k && !(await permsMatch(info, k.key))) return { encrypted: true, refuse: 'tampered' };
  }
  return { encrypted: true, kind: c.kind, cipher: cipherName(info, c), opens, restricted: restrictions(permissions(info)) };
}

// Unlock one file with a typed password (possibly ''). Returns one of
//   { refuse: 'notEncrypted' | 'certificate' | 'handler' | 'unsupported' | 'needPassword' | 'wrong' | 'ownerNeeded' | 'notOwner' | 'tampered', ... }
//      tampered: an AES-256 file whose /Perms does not match /P or /EncryptMetadata under the key the password gave,
//      or whose keys from /UE and /OE differ: no copy
//   { mode: 'full' | 'noRestrictions' | 'kept', bytes, restricted, cipher, aes256 }
//      full: the permissions (owner) password was typed: no password, no restrictions
//      noRestrictions: the file restricted nothing, so its copy has no encryption
//      kept: the open password is gone, the restrictions stay (encrypted again with AES-256, empty open password)
export async function unlock(PL, bytes, password) {
  const doc0 = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  doc0.getPageIndices();
  const info = readEncryption(PL, doc0);
  if (!info) return { refuse: 'notEncrypted' };
  const c = classify(info);
  if (c.kind === 'certificate') return { refuse: 'certificate' };
  if (c.kind === 'handler') return { refuse: 'handler', name: c.name };
  if (c.kind === 'unsupported') return { refuse: 'unsupported', why: c.why };
  const perms = permissions(info), restricted = restrictions(perms), cipher = cipherName(info, c), aes256 = c.kind === 'standard-aes256';
  let libPassword, full = false, alsoOpens = false;
  if (c.kind === 'standard') {
    const opens = opensWithoutPassword(info, c);
    const w = whichPassword(info, c, password);
    if (w.role === 'owner') { full = true; alsoOpens = w.alsoOpens; libPassword = asLibraryPassword(w.bytes); }
    else if (password === '' && !opens) return { refuse: 'needPassword', cipher };
    else if (opens && restricted.length && (w.role === 'user' || password === '')) return { refuse: password === '' ? 'ownerNeeded' : 'notOwner', restricted, cipher };
    else if (w.role === 'user') libPassword = asLibraryPassword(w.bytes);
    else if (opens && restricted.length) return { refuse: 'notOwner', restricted, cipher };
    else if (opens) libPassword = ''; // opens without a password and restricts nothing: any typed text is ignored
    else return { refuse: 'wrong', cipher };
  } else {
    // revision 6. A file that opens without a password has its /Perms checked first, whatever is typed. Then the typed
    // password is checked as the owner password (never the empty one), and the key it gives must pass /Perms (and be
    // the key the empty open password gives) before anything is lifted; otherwise as the open password, and the
    // restrictions stay.
    const k0 = await aes256Key(info, '');
    const opens = !!k0;
    if (k0 && !(await permsMatch(info, k0.key))) return { refuse: 'tampered', cipher };
    const ko = await aes256OwnerKey(info, password);
    if (ko) {
      const ku = opens ? null : await aes256UserKey(info, password); // the same text may be the open password too
      if (!(await permsMatch(info, ko)) || (k0 && !same(k0.key, ko)) || (ku && !same(ku, ko))) return { refuse: 'tampered', cipher };
      full = true; alsoOpens = !!ku; libPassword = opens ? '' : password;
    } else if (opens) {
      if (restricted.length) return { refuse: password === '' ? 'ownerNeeded' : 'notOwner', restricted, cipher };
      libPassword = ''; // opens without a password and restricts nothing: any typed text is ignored
    } else {
      if (password === '') return { refuse: 'needPassword', cipher };
      const ku = await aes256UserKey(info, password);
      if (!ku) return { refuse: 'wrong', cipher };
      if (!(await permsMatch(info, ku))) return { refuse: 'tampered', cipher };
      libPassword = password;
    }
  }
  let doc;
  try { doc = await PL.PDFDocument.load(bytes, { password: libPassword, updateMetadata: false }); } catch (e) {
    if (isWrongPassword(e) || isNeedsPassword(e)) return { refuse: password === '' ? 'needPassword' : 'wrong', cipher };
    throw e;
  }
  doc.getPageIndices();
  // The library's decrypting parse cannot read an encrypted file's cross-reference stream and then loses the trailer's
  // document information (Title, Author…) and ID; both come from the first parse (same object numbers, and neither the
  // trailer nor the ID strings are encrypted)
  const t0 = doc0.context.trailerInfo, t = doc.context.trailerInfo;
  if (!t.Info && t0.Info && doc.context.lookup(t0.Info) instanceof PL.PDFDict) t.Info = t0.Info;
  if (!t.ID && t0.ID) t.ID = doc0.context.lookup(t0.ID);
  dropEncryptionLeftovers(PL, doc, info.ref);
  const mode = full ? 'full' : restricted.length ? 'kept' : 'noRestrictions';
  if (mode === 'kept') doc.encrypt({ userPassword: '', ownerPassword: randomPassword(), permissions: perms });
  const out = await doc.save(SAVE);
  // read the copy back: no encryption at all, or (kept) an empty open password and the same restrictions
  const back = await PL.PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false });
  const bi = readEncryption(PL, back);
  if (mode !== 'kept' ? bi : !bi || restrictions(permissions(bi)).join() !== restricted.join()) throw new Error('unlock: the saved copy does not read back as intended');
  if (mode === 'kept') await PL.PDFDocument.load(out, { password: '', updateMetadata: false });
  else await PL.PDFDocument.load(out, { updateMetadata: false });
  return { mode, bytes: out, restricted, cipher, aes256, alsoOpens, pages: doc.getPageCount() };
}

// Protect one file: AES-256 (revision 6), an open password, and permissions. ownerPassword: the permissions password,
// or '' for none (then a random one nobody is told, and nothing may be restricted). Returns { refuse: 'encrypted' }
// or { bytes, signed, restricted }.
export async function protect(PL, bytes, { userPassword, ownerPassword = '', permissions: perms }) {
  if (!userPassword) throw new Error('protect: no open password');
  let doc;
  try { doc = await PL.PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) {
    if (e instanceof PL.EncryptedPDFError || /is encrypted/.test(String(e && e.message))) return { refuse: 'encrypted' };
    throw e;
  }
  doc.getPageIndices();
  const restricted = restrictions(perms);
  if (restricted.length && !ownerPassword) throw new Error('protect: restrictions need a permissions password');
  const signed = isSigned(PL, doc);
  doc.encrypt({ algorithm: 'AES-256', userPassword, ownerPassword: ownerPassword || randomPassword(), permissions: perms });
  const out = await doc.save(SAVE);
  // read the copy back: it needs the open password, opens with it, and says the same restrictions
  const back = await PL.PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false });
  const bi = readEncryption(PL, back);
  if (!bi || bi.v !== 5 || bi.r !== 6 || restrictions(permissions(bi)).join() !== restricted.join()) throw new Error('protect: the saved copy does not read back as intended');
  let needs = false;
  try { await PL.PDFDocument.load(out, { password: '', updateMetadata: false }); } catch (e) { needs = isNeedsPassword(e) || isWrongPassword(e); }
  if (!needs) throw new Error('protect: the saved copy opens without the password');
  await PL.PDFDocument.load(out, { password: userPassword, updateMetadata: false });
  return { bytes: out, signed, restricted, pages: doc.getPageCount() };
}

// A digital signature covers the file's bytes; any new save means it no longer verifies (AcroForm SigFlags bit 1)
export function isSigned(PL, doc) {
  try {
    const form = doc.catalog.lookupMaybe(PL.PDFName.of('AcroForm'), PL.PDFDict);
    const f = form && form.lookupMaybe(PL.PDFName.of('SigFlags'), PL.PDFNumber);
    return !!(f && (f.asNumber() & 1));
  } catch { return false; }
}
// the UTF-8 length the AES-256 handler keeps (ISO 32000-2 truncates longer passwords to 127 bytes; this site refuses them instead)
export const utf8Length = (s) => new TextEncoder().encode(s).length;
