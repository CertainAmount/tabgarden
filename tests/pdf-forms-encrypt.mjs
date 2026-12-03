// PDF Form Data to Excel tests: small filled forms encrypted here, with an empty open password and copying forbidden or
// allowed (ISO 32000-1 7.6.3: RC4 128-bit, revision 3; AES-128, revision 4; AES-256, revision 6 as qpdf and PDF.js
// make it), written with a cross-reference table and the encryption dictionary first or last among the objects. The
// keys, O, U, UE, OE and Perms are worked out with Node's crypto (MD5, SHA-2, AES) and an RC4 written here, nothing of
// the site's code, so a reader that shares a mistake with the site's password checks is not what passes them.
import crypto from 'node:crypto';

const PAD = Buffer.from([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);
const md5 = (...b) => crypto.createHash('md5').update(Buffer.concat(b)).digest();
function rc4(key, data) {
  const s = [...Array(256).keys()];
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[k] = data[k] ^ s[(s[i] + s[j]) & 255]; }
  return out;
}
const le32 = (p) => { const b = Buffer.alloc(4); b.writeInt32LE(p); return b; };
const xor = (key, i) => Buffer.from(key.map((x) => x ^ i));

// revisions 3 and 4 (Algorithms 2, 3, 5): the file key and the O and U entries for an empty user password
function standard(owner, P, id0, n) {
  const pad = (pw) => Buffer.concat([pw, PAD]).subarray(0, 32);
  let h = md5(pad(Buffer.from(owner)));
  for (let i = 0; i < 50; i++) h = md5(h);
  const ok = h.subarray(0, n);
  let O = rc4(ok, pad(Buffer.alloc(0)));
  for (let i = 1; i <= 19; i++) O = rc4(xor(ok, i), O);
  let k = md5(pad(Buffer.alloc(0)), O, le32(P), id0);
  for (let i = 0; i < 50; i++) k = md5(k.subarray(0, n));
  const key = k.subarray(0, n);
  let U = rc4(key, md5(PAD, id0));
  for (let i = 1; i <= 19; i++) U = rc4(xor(key, i), U);
  return { key, O, U: Buffer.concat([U, Buffer.alloc(16)]) };
}
// revision 6 (ISO 32000-2 Algorithm 2.B, as qpdf and PDF.js implement it): the hash of a password
function hash6(pw, salt, udata) {
  let K = crypto.createHash('sha256').update(Buffer.concat([pw, salt, udata])).digest();
  for (let round = 0; ; round++) {
    const K1 = Buffer.concat(Array(64).fill(Buffer.concat([pw, K, udata])));
    const c = crypto.createCipheriv('aes-128-cbc', K.subarray(0, 16), K.subarray(16, 32)); c.setAutoPadding(false);
    const E = Buffer.concat([c.update(K1), c.final()]);
    let m = 0; for (let i = 0; i < 16; i++) m += E[i];
    K = crypto.createHash(['sha256', 'sha384', 'sha512'][m % 3]).update(E).digest();
    if (round >= 63 && E[E.length - 1] <= round - 31) break;
  }
  return K.subarray(0, 32);
}
const aesNoIv = (key, data) => { const c = crypto.createCipheriv('aes-256-cbc', key, Buffer.alloc(16)); c.setAutoPadding(false); return Buffer.concat([c.update(data), c.final()]); };
function aes256(P, owner) {
  const r = (k, n) => crypto.createHash('sha256').update(`aes256 ${k} ${P}`).digest().subarray(0, n); // (fixed: the same file every run)
  const key = r('key', 32), uv = r('uv', 8), uk = r('uk', 8), ov = r('ov', 8), okk = r('ok', 8);
  const empty = Buffer.alloc(0), opw = Buffer.from(owner);
  const U = Buffer.concat([hash6(empty, uv, empty), uv, uk]);
  const UE = aesNoIv(hash6(empty, uk, empty), key);
  const O = Buffer.concat([hash6(opw, ov, U), ov, okk]);
  const OE = aesNoIv(hash6(opw, okk, U), key);
  const permsIn = Buffer.concat([le32(P), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from('Tadb'), r('perms', 4)]);
  const c = crypto.createCipheriv('aes-256-ecb', key, null); c.setAutoPadding(false);
  return { key, O, U, OE, UE, Perms: Buffer.concat([c.update(permsIn), c.final()]) };
}

const hex = (b) => '<' + Buffer.from(b).toString('hex') + '>';
// cipher: 'RC4-128' | 'AES-128' | 'AES-256' | 'none' (the same form not encrypted, its objects in the same order)
// options as an attacker or a damaged copy would have them: prefix (text after the header line, such as a comment),
// noEncryptKey (the trailer leaves out /Encrypt), gutted (the encryption dictionary replaced by another object, and
// the trailer leaves out /Encrypt)
export function encryptedForm({ cipher, copying, encryptFirst, prefix = '', noEncryptKey = false, gutted = false }) {
  const P = copying ? -4 : -4 & ~(1 << 4);
  const id0 = crypto.createHash('md5').update(`${cipher}${copying}${encryptFirst}`).digest();
  let enc, objKey, encDict;
  if (cipher === 'none') enc = (num, data) => data;
  else if (cipher === 'AES-256') {
    const a = aes256(P, 'owner');
    enc = (num, data) => { const iv = md5(Buffer.from(`iv ${num}`), data); const c = crypto.createCipheriv('aes-256-cbc', a.key, iv); return Buffer.concat([iv, c.update(data), c.final()]); };
    encDict = `<< /Filter /Standard /V 5 /R 6 /Length 256 /P ${P} /O ${hex(a.O)} /U ${hex(a.U)} /OE ${hex(a.OE)} /UE ${hex(a.UE)} /Perms ${hex(a.Perms)} /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>`;
  } else {
    const aes = cipher === 'AES-128', s = standard('owner', P, id0, 16);
    objKey = (num) => md5(s.key, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]), aes ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, 16);
    enc = aes
      ? (num, data) => { const iv = md5(Buffer.from(`iv ${num}`), data); const c = crypto.createCipheriv('aes-128-cbc', objKey(num), iv); return Buffer.concat([iv, c.update(data), c.final()]); }
      : (num, data) => rc4(objKey(num), data);
    encDict = aes
      ? `<< /Filter /Standard /V 4 /R 4 /Length 128 /P ${P} /O ${hex(s.O)} /U ${hex(s.U)} /CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF >>`
      : `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${P} /O ${hex(s.O)} /U ${hex(s.U)} >>`;
  }
  // the form: catalog, pages, page, a text field, a check box (its value a name, not encrypted), a drop-down
  const body = [
    (S) => '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 6 0 R] >> >>',
    (S) => '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    (S) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R 6 0 R] >>',
    (S) => `<< /FT /Tx /Subtype /Widget /Rect [0 0 10 10] /T ${S('secret_name')} /V ${S('Secret value 42')} >>`,
    (S) => `<< /FT /Btn /Subtype /Widget /Rect [0 0 10 10] /T ${S('agree')} /V /Yes /AS /Yes >>`,
    (S) => `<< /FT /Ch /Ff 131072 /Subtype /Widget /Rect [0 0 10 10] /T ${S('country')} /Opt [${S('KR')} ${S('US')}] /V ${S('KR')} >>`,
  ];
  const plain = cipher === 'none';
  const n = body.length + 1, encNum = encryptFirst ? 1 : n;
  const nums = encryptFirst ? body.map((_, i) => i + 2) : body.map((_, i) => i + 1);
  // with the encryption dictionary first, every reference moves up by one
  const shift = (t) => (encryptFirst ? t.replace(/(\d+) 0 R/g, (m, k) => `${Number(k) + 1} 0 R`) : t);
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offs = {};
  const write = (num, text) => { offs[num] = out.length; out += `${num} 0 obj\n${text}\nendobj\n`; };
  out += prefix;
  const encText = plain || gutted ? '<< /Note (an object in the place of the encryption dictionary) >>' : encDict;
  if (encryptFirst) write(encNum, encText);
  body.forEach((f, i) => write(nums[i], shift(f((t) => hex(enc(nums[i], Buffer.from(t, 'latin1')))))));
  if (!encryptFirst) write(encNum, encText);
  const x = out.length;
  out += `xref\n0 ${n + 1}\n0000000000 65535 f \n`;
  for (let k = 1; k <= n; k++) out += String(offs[k]).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<< /Size ${n + 1} /Root ${encryptFirst ? 2 : 1} 0 R ${plain || noEncryptKey || gutted ? '' : `/Encrypt ${encNum} 0 R `}/ID [${hex(id0)} ${hex(id0)}] >>\nstartxref\n${x}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
