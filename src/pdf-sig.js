// PDF Signature Check: the engine. Given a PDF (a Blob, read in slices), it finds each signature dictionary (ISO
// 32000-1 12.8.1: /ByteRange and /Contents in one dictionary), checks the shape of its byte range, hashes the bytes the
// range names (one pass over the file for all signatures, src/pdf-sig-hash.js), reads the signature value (CMS, X.509,
// RFC 3161: src/pdf-sig-der.js) and checks the signature value with the certificate's public key through WebCrypto.
// It says two things apart, never as one word: whether the signed bytes are the bytes the signature was made over (the
// "document" answer), and whether the signature value fits the certificate's key (the "signature" answer). It does not
// say whether anyone should trust the certificate, whether it was revoked, or what a signature means in law.
//
//   checkPdf(blob, { onProgress, subtle }) -> { size, sha256, cards: [card], looked, over, eofs, error?, detail? }
//   onProgress({ what: 'scan' | 'hash' | 'after' | 'object', done, total })
// A card's states: doc.state 'same' | 'added' | 'differ' | 'cannot'; sig.state 'match' | 'nomatch' | 'cannot'; each
// 'cannot' with a code (why) and what it needs to be said (info), turned into words by the page.
import { Parser, get } from './pdf-append/parse.js';
import { readDer, DerError, signedData, tstInfo, attr, OIDS, DIGESTS, SIGS, algName, pssParams, ecdsaRaw, nameText, nameGet, sameBytes, hex, revocationArchival, certificate, time, octets, raw, DER_LIMITS } from './pdf-sig-der.js';
import { newHash, hashOf, HASHES } from './pdf-sig-hash.js';
import { LIMITS, report, leftOut } from './pdf-sig-report.js';

const MiB = 1048576;
export { LIMITS, report, leftOut };
const CHUNK = 8 * MiB;
const WEB_HASH = new Set(HASHES);
const enc = new TextEncoder();
const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
const isDelim = (c) => c === undefined || c <= 32 || c === 0x2f || c === 0x5b || c === 0x5d || c === 0x3c || c === 0x3e || c === 0x28 || c === 0x29 || c === 0x7b || c === 0x7d || c === 0x25;
const isDigit = (c) => c >= 48 && c <= 57;
// every place of pat in buf from `from`; TypedArray indexOf finds the first byte
function findAll(buf, pat, from, to, cb) {
  const first = pat[0], n = pat.length, last = Math.min(to, buf.length) - n;
  for (let i = buf.indexOf(first, from); i !== -1 && i <= last; i = buf.indexOf(first, i + 1)) {
    let ok = true;
    for (let k = 1; k < n; k++) if (buf[i + k] !== pat[k]) { ok = false; break; }
    if (ok) cb(i);
  }
}
const BYTERANGE = enc.encode('/ByteRange'), EOF = enc.encode('%%EOF');

export class SigError extends Error { constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; } }
const read = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());

// ---------- PDF strings ----------
// PDFDocEncoding (ISO 32000-1 Annex D) where it is not Latin-1: 0x18–0x1F and 0x80–0xA0
const PDFDOC = { 0x18: 0x2d8, 0x19: 0x2c7, 0x1a: 0x2c6, 0x1b: 0x2d9, 0x1c: 0x2dd, 0x1d: 0x2db, 0x1e: 0x2da, 0x1f: 0x2dc, 0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x192, 0x87: 0x2044, 0x88: 0x2039, 0x89: 0x203a, 0x8a: 0x2212, 0x8b: 0x2030, 0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018, 0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01, 0x94: 0xfb02, 0x95: 0x141, 0x96: 0x152, 0x97: 0x160, 0x98: 0x178, 0x99: 0x17d, 0x9a: 0x131, 0x9b: 0x142, 0x9c: 0x153, 0x9d: 0x161, 0x9e: 0x17e, 0xa0: 0x20ac };
const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g;
export function pdfText(o) {
  if (!o || o.t !== 'str') return '';
  const v = o.v.subarray(0, 8192);
  let s = '';
  if (v[0] === 0xfe && v[1] === 0xff) { for (let i = 2; i + 1 < v.length; i += 2) s += String.fromCharCode((v[i] << 8) | v[i + 1]); s = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�'); }
  else if (v[0] === 0xef && v[1] === 0xbb && v[2] === 0xbf) s = new TextDecoder('utf-8').decode(v.subarray(3));
  else for (const c of v) s += String.fromCharCode(PDFDOC[c] || c);
  return s.replace(BAD, '�');
}
// a PDF date (7.9.4) as written: 'D:20261212120000+09'00'' -> { text, shown: '2026-12-12 12:00:00 +09:00' }
export function pdfDate(o) {
  const t = pdfText(o);
  const m = /^(?:D:)?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:(Z)|([+-])(\d\d)'?(\d\d)?'?)?$/.exec(t.trim());
  if (!m) return { text: t, shown: '' };
  const zone = m[7] ? ' UTC' : m[8] ? ` ${m[8]}${m[9]}:${m[10] || '00'}` : '';
  return { text: t, shown: `${m[1]}-${m[2] || '01'}-${m[3] || '01'} ${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}${zone}` };
}
const nameOf = (o) => (o && o.t === 'name' ? o.v : '');
// characters that change the direction of text or are not seen (the class of NAME_INVISIBLE in src/safe-out.js, the
// same source; tests/pdf-sig.mjs compares them): in what a certificate or a signature dictionary says, each is shown
// as a visible mark [U+202E] and counted in a note, so a name cannot be made to read backwards or hide letters
export const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;
function marked(o, seen) {
  if (typeof o === 'string') return o.replace(INVISIBLE, (ch) => { seen.n++; return `[U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`; });
  if (Array.isArray(o)) return o.map((x) => marked(x, seen));
  if (o && typeof o === 'object' && !(o instanceof Uint8Array)) { const r = {}; for (const [k, v] of Object.entries(o)) r[k] = marked(v, seen); return r; }
  return o;
}

// ---------- the first pass: signatures, end-of-file markers, the file's SHA-256 ----------
async function scan(blob, onProgress) {
  const size = blob.size, places = [], eofs = [];
  let morePlaces = 0, moreEofs = 0;
  const sha = newHash('SHA-256');
  onProgress({ what: 'scan', done: 0, total: size });
  // each slice is read with 16 bytes of the next, so a name that starts in it is seen whole, with the byte after it
  for (let p = 0; p < size; p += CHUNK) {
    const own = Math.min(size, p + CHUNK) - p;
    const buf = await read(blob, p, Math.min(size, p + CHUNK + 16));
    sha.update(buf.subarray(0, own));
    findAll(buf, BYTERANGE, 0, buf.length, (i) => {
      if (i >= own) return;
      if (i + 10 < buf.length ? !isDelim(buf[i + 10]) : p + i + 10 < size) return;
      if (places.length < LIMITS.places) places.push(p + i); else morePlaces++;
    });
    findAll(buf, EOF, 0, buf.length, (i) => { if (i >= own) return; if (eofs.length < LIMITS.eofs) eofs.push(p + i); else moreEofs++; });
    onProgress({ what: 'scan', done: p + own, total: size });
  }
  return { places, eofs, morePlaces, moreEofs, sha256: hex(sha.digest()) };
}

// ---------- one signature dictionary ----------
const OBJ = /(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/g;
// the dictionary holding the /ByteRange name at h: { dict, base (file offset of the window), objNum } or { skip: why }
async function dictAt(blob, h, size) {
  const head = await read(blob, h, Math.min(size, h + 4096));
  let arr;
  try { arr = new Parser(head, 10).parseValue(); } catch { return { skip: 'not-array' }; }
  if (arr.t !== 'arr') return { skip: 'not-array' };
  const nums = arr.v.map((x) => (x.t === 'num' ? x.v : NaN));
  // the object that holds this name: the nearest "N G obj" before it; only when there is none in the 64 KiB before it,
  // before the signature value the range names (a dictionary that puts a large /Contents first). The range is not
  // trusted for more: a copy of a dictionary elsewhere in the file names the original's value.
  const near = async (low) => {
    const from = Math.max(0, low - 65536);
    const back = await read(blob, from, low);
    const text = latin1(back);
    OBJ.lastIndex = 0;
    let m, at = -1, num = 0;
    while ((m = OBJ.exec(text))) { if (m.index === 0 || !isDigit(back[m.index - 1])) { at = m.index; num = Number(m[1]); } }
    return at < 0 ? null : { from, at, num, text };
  };
  let o = await near(h);
  if (!o && nums.length >= 2 && Number.isSafeInteger(nums[0] + nums[1])) { const g = nums[0] + nums[1]; if (g >= 0 && g < h && h - g <= LIMITS.contents + 65536) o = await near(g); }
  if (!o) return { skip: 'no-object' };
  const { from, at, num, text } = o;
  const start = from + at;
  let end = Math.min(size, h + 65536);
  if (nums.length === 4 && nums.every(Number.isSafeInteger)) { const ge = nums[2]; if (ge > h && ge <= size && ge - h <= LIMITS.contents + 65536) end = Math.min(size, ge + 65536); }
  if (end - start > LIMITS.contents + 3 * 65536) return { skip: 'too-large' };
  const win = await read(blob, start, end);
  const p = new Parser(win, m0len(text, at));
  let top;
  try { top = p.parseValue(); } catch (e) {
    if (e && e.code === 'too-large') return { skip: 'too-large' };
    // a /Contents string still open where the bytes read end: a value longer than this page reads
    if (end < size) { const wt = latin1(win), ci = wt.lastIndexOf('/Contents'); if (ci >= 0) { const lt = wt.slice(ci + 9).search(/\S/); if (lt >= 0 && wt[ci + 9 + lt] === '<' && wt.indexOf('>', ci + 10 + lt) < 0) return { skip: 'too-large' }; } }
    return { skip: 'syntax', near: start };
  }
  const rel = h - start;
  const found = findDict(top, rel, 0);
  // not found at this place: when the object read reaches past it, a dictionary there names /ByteRange twice (the
  // parser keeps one of the keys); otherwise the name is not inside the object read
  if (!found) { const any = p.pos > rel ? findDict(top, -1, 0, true) : null; return { skip: 'not-in-dict', dup: any ? start + any.s : -1 }; }
  return { dict: found, base: start, objNum: num, arr };
}
const m0len = (text, at) => { OBJ.lastIndex = at; const m = OBJ.exec(text); return m ? m[0].length : 0; };
// the dictionary whose /ByteRange key is at rel (any: the first dictionary with /ByteRange and /Contents)
function findDict(o, rel, depth, any = false) {
  if (!o || depth > 8) return null;
  if (o.t === 'dict') {
    if (o.v.has('ByteRange')) {
      const k = o.keys.find((x) => x.v === 'ByteRange');
      if (any ? o.v.has('Contents') : k && k.s === rel) return o;
    }
    for (const v of o.v.values()) { const f = findDict(v, rel, depth + 1, any); if (f) return f; }
  } else if (o.t === 'arr') for (const v of o.v) { const f = findDict(v, rel, depth + 1, any); if (f) return f; }
  return null;
}

// the byte range against the rules of 12.8.1 and Table 252: four whole numbers, from byte 0, in order, not past the
// end, and the bytes left out exactly the /Contents string (with its < and >)
function rangeOf(arr, contents, base, size) {
  const r = { values: arr.v.map((x) => (x.t === 'num' ? x.v : null)), ok: false, problem: '', info: {} };
  const v = r.values;
  if (v.length !== 4) { r.problem = 'count'; r.info = { n: v.length }; return r; }
  if (v.some((x) => x === null || !Number.isSafeInteger(x))) { r.problem = 'not-whole'; return r; }
  if (v.some((x) => x < 0)) { r.problem = 'negative'; return r; }
  const [s1, l1, s2, l2] = v;
  if (s1 !== 0) { r.problem = 'not-from-start'; r.info = { n: s1 }; return r; }
  if (s2 < s1 + l1) { r.problem = 'overlap'; r.info = { n: s1 + l1 - s2 }; return r; }
  if (s2 + l2 > size) { r.problem = 'past-end'; r.info = { n: s2 + l2 - size }; return r; }
  r.start = 0; r.end = s2 + l2; r.gap = [s1 + l1, s2];
  if (!contents) { r.problem = 'no-contents'; return r; }
  if (contents.t !== 'str' || !contents.hex) { r.problem = 'contents-not-hex'; return r; }
  const cs = base + contents.s, ce = base + contents.e;
  if (s1 + l1 !== cs || s2 !== ce) {
    // as long as the string but somewhere else: the range names bytes that are not this dictionary's value
    if (s2 - s1 - l1 === ce - cs) { r.problem = 'gap-elsewhere'; r.info = { gap: s2 - s1 - l1, from: s1 + l1, to: s2, cs, ce }; return r; }
    r.problem = 'gap'; r.info = { gap: s2 - s1 - l1, contents: ce - cs, extra: Math.abs((s2 - s1 - l1) - (ce - cs)) };
    return r;
  }
  r.ok = true;
  return r;
}

// ---------- signature values through WebCrypto ----------
const RSA_ALG = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
// a key written with the RSASSA-PSS name: the same key with the rsaEncryption name, which every WebCrypto takes
function rsaSpki(cert) {
  if (!cert.key.pss) return cert.spki;
  const n = readDer(cert.spki).node, bits = raw(cert.spki, n.kids[1]);
  const inner = new Uint8Array(RSA_ALG.length + bits.length); inner.set(RSA_ALG); inner.set(bits, RSA_ALG.length);
  const len = inner.length < 128 ? [inner.length] : inner.length < 256 ? [0x81, inner.length] : [0x82, inner.length >> 8, inner.length & 255];
  return new Uint8Array([0x30, ...len, ...inner]);
}
const DIGEST_INFO = { 'SHA-1': '3021300906052b0e03021a05000414', 'SHA-256': '3031300d060960864801650304020105000420', 'SHA-384': '3041300d060960864801650304020205000430', 'SHA-512': '3051300d060960864801650304020305000440' };
// the same DigestInfo with the algorithm's parameters left out instead of NULL: OpenSSL 3.6.2 and WebCrypto do not take
// it, so neither does this page; when a value holds the right digest in this form, it is said apart (cannot check)
const DIGEST_INFO_NO_NULL = { 'SHA-1': '301f300706052b0e03021a0414', 'SHA-256': '302f300b06096086480165030402010420', 'SHA-384': '303f300b06096086480165030402020430', 'SHA-512': '304f300b06096086480165030402030440' };
const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
// RSA PKCS #1 v1.5 (RFC 8017 8.2.2) against a digest already made, for a signature over many bytes that are not held
// (WebCrypto hashes the data itself): s^e mod n, then 00 01 FF… 00 DigestInfo compared byte for byte. 'standard' (the
// DigestInfo with NULL, the form OpenSSL and browsers take), 'no-null' (the right digest with the parameters left out),
// or null
export const rsaDigestMatches = (spki, sig, hashName, digest) => rsaDigestForm(spki, sig, hashName, digest) === 'standard';
export function rsaDigestForm(spki, sig, hashName, digest) {
  const k = readDer(spki).node, bits = k.kids[1] ? spki.subarray(k.kids[1].h + 1, k.kids[1].e) : null;
  const pub = readDer(bits).node;
  const big = (n) => { let x = 0n; for (const c of bits.subarray(n.h, n.e)) x = (x << 8n) | BigInt(c); return x; };
  const n = big(pub.kids[0]), e = big(pub.kids[1]);
  let len = 0; for (let x = n; x > 0n; x >>= 8n) len++;
  if (sig.length !== len) return null;
  let s = 0n; for (const c of sig) s = (s << 8n) | BigInt(c);
  if (s >= n) return null;
  let m = 1n, b = s % n, ex = e;
  while (ex > 0n) { if (ex & 1n) m = (m * b) % n; b = (b * b) % n; ex >>= 1n; }
  const em = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) { em[i] = Number(m & 255n); m >>= 8n; }
  const fits = (form) => {
    const t = new Uint8Array([...fromHex(form[hashName]), ...digest]);
    if (len < t.length + 11) return false;
    if (em[0] !== 0 || em[1] !== 1) return false;
    const sep = len - t.length - 1;
    for (let i = 2; i < sep; i++) if (em[i] !== 0xff) return false;
    return em[sep] === 0 && sameBytes(em.subarray(sep + 1), t);
  };
  return fits(DIGEST_INFO) ? 'standard' : fits(DIGEST_INFO_NO_NULL) ? 'no-null' : null;
}
// the three answers of an RSA PKCS #1 v1.5 value read here: match, cannot (the right digest, not in the standard form)
// or nomatch
const rsaAnswer = (form) => (form === 'standard' ? 'match' : form === 'no-null' ? 'cannot' : 'nomatch');
// { state: 'match' | 'nomatch' | 'cannot', why, info, alg, hash }: data is what was signed (or null with digest given
// for RSA PKCS #1 v1.5 only)
export async function checkValue(subtle, cert, sigAlg, digestName, signature, { data = null, digest = null } = {}) {
  const info = SIGS[sigAlg.oid];
  const out = (state, extra = {}) => ({ state, ...extra });
  if (!info) return out('cannot', { why: 'algorithm', info: { alg: algName(sigAlg.oid) } });
  const key = cert.key;
  if (info.kind === 'rsa' || info.kind === 'pss') {
    if (key.kind !== 'rsa') return out('cannot', { why: 'key-kind', info: { alg: info.kind === 'pss' ? 'RSA-PSS' : 'RSA', key: keyName(key) } });
    let hash = info.hash || digestName, salt = 0;
    if (info.kind === 'pss') {
      const pp = pssParams(sigAlg.buf, sigAlg.params);
      hash = pp.hash; salt = pp.salt;
      if (pp.mgfHash !== hash || pp.trailer !== 1 || !(salt >= 0)) return out('cannot', { why: 'pss-params', info: { hash, mgf: pp.mgfHash } });
    }
    const alg = info.kind === 'pss' ? 'RSA-PSS' : 'RSA PKCS #1 v1.5', bits = key.bits;
    if (!WEB_HASH.has(hash)) return out('cannot', { why: 'hash', info: { hash }, alg, bits });
    // RSA PKCS #1 v1.5 with no data held (a signature over many bytes): read here against the digest, three answers
    const form = (d) => { const f = rsaDigestForm(cert.spki, signature, hash, d); const st = rsaAnswer(f); return out(st, st === 'cannot' ? { why: 'digestinfo-no-null', alg, hash, bits } : { alg, hash, bits }); };
    if (!data) {
      if (info.kind !== 'rsa' || !digest) return out('cannot', { why: 'too-much', alg, hash, bits });
      try { return form(digest); } catch { return out('cannot', { why: 'key-read', alg, hash, bits }); }
    }
    const name = info.kind === 'pss' ? 'RSA-PSS' : 'RSASSA-PKCS1-v1_5';
    let k;
    try { k = await subtle.importKey('spki', rsaSpki(cert), { name, hash }, false, ['verify']); } catch { return out('cannot', { why: 'key-import', alg, hash, bits }); }
    let yes;
    try { yes = await subtle.verify(info.kind === 'pss' ? { name, saltLength: salt } : { name }, k, signature, data); } catch { return out('cannot', { why: 'browser', alg, hash, bits }); }
    if (yes) return out('match', { alg, hash, bits });
    // the browser says no: for RSA PKCS #1 v1.5, whether the value holds the right digest in the form without NULL
    if (info.kind === 'rsa') { try { return form(hashOf(hash, data)); } catch { return out('nomatch', { alg, hash, bits }); } }
    return out('nomatch', { alg, hash, bits });
  }
  if (info.kind === 'ecdsa') {
    if (key.kind !== 'ec') return out('cannot', { why: 'key-kind', info: { alg: 'ECDSA', key: keyName(key) } });
    const hash = info.hash || digestName, curve = key.curve, alg = `ECDSA ${curve}`;
    const size = { 'P-256': 32, 'P-384': 48, 'P-521': 66 }[curve];
    if (!size) return out('cannot', { why: 'curve', info: { curve }, alg });
    if (!WEB_HASH.has(hash)) return out('cannot', { why: 'hash', info: { hash }, alg });
    if (!data) return out('cannot', { why: 'too-much', alg, hash });
    const rs = ecdsaRaw(signature, size);
    if (!rs) return out('cannot', { why: 'ecdsa-shape', alg, hash });
    let k;
    try { k = await subtle.importKey('spki', cert.spki, { name: 'ECDSA', namedCurve: curve }, false, ['verify']); } catch { return out('cannot', { why: 'key-import', alg, hash }); }
    try { return out(await subtle.verify({ name: 'ECDSA', hash }, k, rs, data) ? 'match' : 'nomatch', { alg, hash }); } catch { return out('cannot', { why: 'browser', alg, hash }); }
  }
  if (info.kind === 'ed25519') {
    if (key.kind !== 'ed25519') return out('cannot', { why: 'key-kind', info: { alg: 'Ed25519', key: keyName(key) } });
    if (!data) return out('cannot', { why: 'too-much', alg: 'Ed25519' });
    let k;
    try { k = await subtle.importKey('spki', cert.spki, { name: 'Ed25519' }, false, ['verify']); } catch { return out('cannot', { why: 'browser-alg', info: { alg: 'Ed25519' }, alg: 'Ed25519' }); }
    try { return out(await subtle.verify({ name: 'Ed25519' }, k, signature, data) ? 'match' : 'nomatch', { alg: 'Ed25519' }); } catch { return out('cannot', { why: 'browser-alg', info: { alg: 'Ed25519' }, alg: 'Ed25519' }); }
  }
  return out('cannot', { why: 'algorithm', info: { alg: algName(sigAlg.oid) } });
}
export const keyName = (key) => (key.kind === 'rsa' ? `RSA ${key.bits}-bit` : key.kind === 'ec' ? `EC ${key.curve}` : key.kind === 'ed25519' ? 'Ed25519' : key.name || key.oid);

// ---------- certificates ----------
function summary(c) {
  return {
    name: nameGet(c.subject, 'CN'), org: nameGet(c.subject, 'O'), unit: nameGet(c.subject, 'OU'), country: nameGet(c.subject, 'C'), email: nameGet(c.subject, 'emailAddress'),
    subject: nameText(c.subject), issuer: nameText(c.issuer), issuerName: nameGet(c.issuer, 'CN') || nameText(c.issuer), serial: c.serial,
    notBefore: c.notBefore.iso || c.notBefore.text, notAfter: c.notAfter.iso || c.notAfter.text, key: keyName(c.key), keyUsage: c.keyUsage, eku: c.eku, ca: c.ca,
  };
}
const selfIssued = (c) => sameBytes(c.issuer.bytes, c.subject.bytes);
async function signedBy(subtle, c, by) { return checkValue(subtle, by, c.sigAlgFull, '', c.sig, { data: c.tbs }); }
// the certificates inside, from the signer's up by issuer name, each checked with the next one's key
async function chainOf(subtle, signer, certs) {
  const out = { included: certs.length, linked: 1, end: '', endName: '', selfSigned: 'no' };
  let cur = signer;
  const seen = new Set([cur]);
  for (let step = 0; step <= certs.length; step++) {
    if (selfIssued(cur)) {
      const r = await signedBy(subtle, cur, cur);
      out.end = r.state === 'match' ? 'self-signed' : r.state === 'nomatch' ? 'self-bad' : 'self-unchecked';
      out.endName = summary(cur).name || nameText(cur.subject);
      if (cur === signer) out.selfSigned = r.state === 'match' ? 'yes' : 'names-itself';
      return out;
    }
    const cands = certs.filter((x) => !seen.has(x) && sameBytes(x.subject.bytes, cur.issuer.bytes));
    if (!cands.length) { out.end = 'issuer-missing'; out.endName = summary(cur).issuerName; return out; }
    let next = null, last = null;
    for (const x of cands) { const r = await signedBy(subtle, cur, x); last = r; if (r.state === 'match') { next = x; break; } }
    if (!next) { out.end = last.state === 'nomatch' ? 'issuer-key' : 'issuer-unchecked'; out.endName = summary(cands[0]).name || nameText(cands[0].subject); out.why = last.why; out.whyInfo = last.info; return out; }
    seen.add(next); out.linked++; cur = next;
  }
  out.end = 'loop'; return out;
}
const findSigner = (sid, certs) => certs.find((c) => (sid.ski ? c.ski === sid.ski : sameBytes(c.issuer.bytes, sid.issuer.bytes) && c.serial === sid.serial)) || null;
// the CMS of a value, with each certificate's signature algorithm kept with its bytes (for pssParams)
function cms(bytes) {
  let root;
  try { root = readDer(bytes, { limits: DER_LIMITS }); } catch (e) { throw e instanceof DerError ? e : new DerError('read', String(e && e.message || e)); }
  const sd = signedData(bytes, root.node);
  for (const c of sd.certs) c.sigAlgFull = withBuf(c.sigAlg, c.bytes, bytes);
  for (const s of sd.signers) s.sigAlg = withBuf(s.sigAlg, bytes, bytes);
  sd.end = root.end;
  sd.bytes = bytes;
  return sd;
}
const withBuf = (alg, _x, buf) => ({ ...alg, buf });

// ---------- the time-stamp token of a signature (RFC 3161, an unsigned attribute) or of the document ----------
async function token(subtle, bytes) {
  const sd = cms(bytes);
  if (sd.eContentType !== OIDS.tstInfo || !sd.eContent) throw new DerError('not-token', 'not a time-stamp token');
  const ts = tstInfo(sd.eContent);
  const si = sd.signers[0];
  const cert = findSigner(si.sid, sd.certs);
  const out = { time: ts.genTime.iso || ts.genTime.text, imprintAlg: DIGESTS[ts.imprintAlg] || algName(ts.imprintAlg), imprint: ts.imprint, tsa: cert ? summary(cert) : null, sig: null };
  const dName = DIGESTS[si.digestAlg] || algName(si.digestAlg);
  if (!cert) out.sig = { state: 'cannot', why: 'no-cert' };
  else if (!si.signedAttrs) out.sig = await checkValue(subtle, cert, si.sigAlg, dName, si.signature, { data: sd.eContent });
  else {
    const md = attr(si.signedAttrs.list, OIDS.messageDigest);
    if (!WEB_HASH.has(dName)) out.sig = { state: 'cannot', why: 'hash', info: { hash: dName } };
    else if (!md || !sameBytes(octets(bytes, md.values[0]), hashOf(dName, sd.eContent))) out.sig = { state: 'nomatch', why: 'token-content' };
    else out.sig = await checkValue(subtle, cert, si.sigAlg, dName, si.signature, { data: si.signedAttrs.der });
  }
  out.certs = sd.certs.length;
  return out;
}

// ---------- after the signed range: revisions and the objects they write ----------
// Each object is read in a window of at most WINDOW bytes (a value still open there is of an unknown kind), and all of
// them together within a budget of twice the bytes after the range plus LIMITS.sorted: before (2026-12-13), each
// object was read to the end of what it held, so 0.92 MB of objects that each open a string took 72.9 s of processor
// time. Past the budget the rest are listed as not sorted, with their number.
const WINDOW = 65536;
async function objectsAfter(blob, from, eofs, size, onProgress) {
  const out = { from, list: [], cut: false, more: 0, unsorted: 0 };
  if (size - from > LIMITS.after) { out.cut = true; return out; }
  onProgress({ what: 'after', done: 0, total: size - from });
  const buf = await read(blob, from, size);
  const text = latin1(buf);
  let budget = 2 * buf.length + LIMITS.sorted;
  OBJ.lastIndex = 0;
  let m;
  while ((m = OBJ.exec(text))) {
    if (m.index > 0 && isDigit(buf[m.index - 1])) continue;
    if (out.list.length >= LIMITS.objects) { out.more++; continue; }
    let kind = 'other';
    if (budget <= 0) { out.unsorted++; out.list.push({ at: from + m.index, kind: 'unsorted' }); continue; }
    const w = buf.subarray(m.index, Math.min(buf.length, m.index + WINDOW));
    const p = new Parser(w, m[0].length);
    try {
      const o = p.parseValue();
      budget -= p.pos;
      if (o.t === 'dict') {
        const type = nameOf(get(o, 'Type'));
        if (type === 'Sig' || type === 'DocTimeStamp' || (o.v.has('ByteRange') && o.v.has('Contents'))) kind = 'signature';
        else if (o.v.has('FT')) kind = nameOf(get(o, 'FT')) === 'Sig' ? 'sigfield' : 'field';
        else if (type === 'Annot') kind = 'annotation';
        else if (type === 'Page') kind = 'page';
        else if (type === 'Catalog') kind = 'catalog';
        else if (type === 'ObjStm') kind = 'objstm';
        else if (type === 'XRef') kind = 'xref';
      }
    } catch { budget -= w.length; /* an object this reader does not parse in its window: other */ }
    out.list.push({ at: from + m.index, kind });
    if (out.list.length % 1000 === 0) onProgress({ what: 'object', done: m.index, total: size - from });
  }
  out.eofs = eofs.filter((p) => p >= from);
  return out;
}
// the revisions after one range end and the kinds of objects each writes
function revisionsAfter(objs, eofs, end) {
  const marks = eofs.filter((p) => p >= end);
  const revs = marks.map(() => ({ objects: 0, kinds: {} }));
  if (objs && !objs.cut) {
    for (const o of objs.list) {
      if (o.at < end) continue;
      let r = marks.findIndex((p) => o.at < p);
      if (r < 0) { if (!revs.tail) revs.tail = { objects: 0, kinds: {} }; revs.tail.objects++; revs.tail.kinds[o.kind] = (revs.tail.kinds[o.kind] || 0) + 1; continue; }
      revs[r].objects++; revs[r].kinds[o.kind] = (revs[r].kinds[o.kind] || 0) + 1;
    }
  }
  return { count: marks.length, list: revs, tail: revs.tail || null, listed: !!objs && !objs.cut, more: objs ? objs.more : 0, unsorted: [...revs, revs.tail || { kinds: {} }].reduce((a, x) => a + (x.kinds.unsorted || 0), 0) };
}
// what was saved after a signed range, when it can be said for sure: 'signatures' when every object after it was read
// and each is a signature or document time stamp, a signature field or cross-reference data, and there is at least
// one; otherwise 'other' (an object of any other kind, one not read, not listed, or bytes with no object in them)
const ONLY_SIGNATURES = new Set(['signature', 'sigfield', 'xref']);
function addedKind(rev) {
  if (!rev || !rev.listed || rev.more) return 'other';
  const all = [...rev.list, ...(rev.tail ? [rev.tail] : [])];
  if (!all.length || all.some((x) => !x.objects)) return 'other';
  return all.every((x) => Object.keys(x.kinds).every((k) => ONLY_SIGNATURES.has(k))) ? 'signatures' : 'other';
}

// ---------- indirect objects, looked up by number (DocMDP's references and transform parameters) ----------
// All the numbers wanted are found in one pass over the file (the last "N G obj" of each, as a later save replaces an
// object); before (2026-12-13) each reference was a pass of its own: 8,000 references in a 1 MB file took 12.9 s.
async function findObjects(blob, wanted, size) {
  const at = new Map(), got = new Map();
  if (!wanted.size) return got;
  const re = /(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/g;
  for (let p = 0; p < size; p += CHUNK) {
    const off = Math.max(0, p - 32);
    const buf = await read(blob, off, Math.min(size, p + CHUNK));
    const text = latin1(buf);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > 0 && isDigit(buf[m.index - 1])) continue;
      const key = `${Number(m[1])} ${Number(m[2])}`;
      if (wanted.has(key)) at.set(key, { pos: off + m.index, len: m[0].length });
    }
  }
  for (const [key, { pos, len }] of at) {
    const w = await read(blob, pos, Math.min(size, pos + 65536));
    try { got.set(key, new Parser(w, len).parseValue()); } catch { /* not read: as if not found */ }
  }
  return got;
}
// the DocMDP of each card that has one: two passes at most (the references, then their transform parameters), with
// LIMITS.refs references followed in all; the rest are counted (res.refsCut)
async function docMdps(blob, cards, size) {
  const key = (r) => `${r.n} ${r.g}`;
  let left = LIMITS.refs, cut = 0;
  const wantAll = (refs) => { const w = new Set(); for (const r of refs) { if (w.has(key(r))) continue; if (left > 0) { w.add(key(r)); left--; } else cut++; } return w; };
  const refsOf = (c) => { const ref = c.dictRef && get(c.dictRef, 'Reference'); return ref && ref.t === 'arr' ? ref.v : []; };
  const first = await findObjects(blob, wantAll(cards.flatMap((c) => refsOf(c).filter((x) => x.t === 'ref'))), size);
  const pick = new Map();
  for (const c of cards) {
    for (const it0 of refsOf(c)) {
      const it = it0.t === 'ref' ? first.get(key(it0)) : it0;
      if (it && it.t === 'dict' && nameOf(get(it, 'TransformMethod')) === 'DocMDP') { pick.set(c, it); break; }
    }
  }
  const tps = [...pick.values()].map((it) => get(it, 'TransformParams')).filter((x) => x && x.t === 'ref');
  const second = await findObjects(blob, wantAll(tps), size);
  for (const c of cards) {
    const it = pick.get(c);
    if (!it) { c.docmdp = null; continue; }
    let tp = get(it, 'TransformParams');
    const indirect = !!(tp && tp.t === 'ref');
    if (indirect) tp = second.get(key(tp)) || null;
    const p = tp && tp.t === 'dict' ? get(tp, 'P') : null;
    c.docmdp = { p: p && p.t === 'num' && p.int ? p.v : null, given: !!p, read: !!tp, indirect };
  }
  return cut;
}

// ---------- the whole file ----------
export async function checkPdf(blob, { onProgress = () => {}, subtle = globalThis.crypto && globalThis.crypto.subtle } = {}) {
  const size = blob.size;
  if (size === 0) return { error: 'empty', size };
  if (size > LIMITS.file) return { error: 'too-big', detail: 'file', size };
  const head = await read(blob, 0, Math.min(size, 1024));
  if (latin1(head).indexOf('%PDF-') < 0) return { error: 'not-pdf', size };
  const sc = await scan(blob, onProgress);
  const cards = [], byStart = new Map();
  let looked = 0, over = 0;
  const whyLooked = {};
  for (const h of sc.places) {
    if (cards.length >= LIMITS.signatures) { over++; continue; }
    const d = await dictAt(blob, h, size);
    if (d.skip) {
      if (d.skip === 'not-in-dict' && d.dup >= 0 && byStart.has(d.dup)) { byStart.get(d.dup).twice = true; continue; }
      looked++; whyLooked[d.skip] = (whyLooked[d.skip] || 0) + 1; continue;
    }
    const start = d.base + d.dict.s;
    if (byStart.has(start)) { byStart.get(start).twice = true; continue; }
    const contents = get(d.dict, 'Contents');
    const card = {
      at: start, type: nameOf(get(d.dict, 'Type')), filter: nameOf(get(d.dict, 'Filter')), subFilter: nameOf(get(d.dict, 'SubFilter')),
      dict: { name: pdfText(get(d.dict, 'Name')), reason: pdfText(get(d.dict, 'Reason')), location: pdfText(get(d.dict, 'Location')), contact: pdfText(get(d.dict, 'ContactInfo')), m: pdfDate(get(d.dict, 'M')) },
      range: rangeOf(d.arr, contents, d.base, size), contents: contents && contents.t === 'str' ? contents.v : null, dictRef: d.dict, notes: [],
    };
    card.kind = card.subFilter === 'ETSI.RFC3161' || card.type === 'DocTimeStamp' ? 'doc-timestamp' : 'signature';
    byStart.set(start, card);
    cards.push(card);
  }
  // the order they were signed in: by where their signed range ends (a range that could not be read: where it is)
  const endOf = (c) => (c.range.end !== undefined ? c.range.end : c.at);
  cards.sort((a, b) => endOf(a) - endOf(b) || a.at - b.at);
  // what each value holds, and the digest its document answer needs
  for (const c of cards) {
    if (c.twice) { c.range.ok = false; c.range.problem = 'twice'; }
    c.plan = null;
    if (!c.contents) { c.read = { why: 'no-value' }; continue; }
    if (c.contents.length > LIMITS.contents / 2) { c.read = { why: 'too-large' }; continue; }
    try {
      if (c.subFilter === 'adbe.x509.rsa_sha1') {
        const v = readDer(c.contents);
        if (v.node.tag !== 0x04) throw new DerError('shape', 'the value is not an OCTET STRING');
        c.x509 = { value: octets(c.contents, v.node), cert: null };
        const cv = get(c.dictRef, 'Cert');
        const first = cv && cv.t === 'arr' ? cv.v[0] : cv;
        if (first && first.t === 'str') { const cn = readDer(first.v).node; c.x509.cert = certificate(first.v, cn); c.x509.cert.sigAlgFull = { ...c.x509.cert.sigAlg, buf: first.v }; c.x509.certs = (cv.t === 'arr' ? cv.v : [cv]).filter((x) => x.t === 'str').map((x) => { try { const cc = certificate(x.v, readDer(x.v).node); cc.sigAlgFull = { ...cc.sigAlg, buf: x.v }; return cc; } catch { return null; } }).filter(Boolean); }
        c.plan = { digest: 'SHA-1', mode: 'x509' };
      } else {
        c.cms = cms(c.contents);
        let zeros = true; for (let i = c.cms.end; i < c.contents.length; i++) if (c.contents[i] !== 0) { zeros = false; break; }
        if (!zeros) c.notes.push({ code: 'after-value', n: c.contents.length - c.cms.end });
        const si = c.cms.signers[0];
        if (c.cms.signers.length > 1) c.notes.push({ code: 'signers', n: c.cms.signers.length });
        if (c.kind === 'doc-timestamp') {
          if (c.cms.eContentType !== OIDS.tstInfo || !c.cms.eContent) throw new DerError('not-token', 'not a time-stamp token');
          const ts = tstInfo(c.cms.eContent);
          c.plan = { digest: DIGESTS[ts.imprintAlg] || algName(ts.imprintAlg), mode: 'token', imprint: ts.imprint };
        } else if (c.subFilter === 'adbe.pkcs7.sha1') c.plan = { digest: 'SHA-1', mode: 'econtent', digestAlg: DIGESTS[si.digestAlg] || algName(si.digestAlg) };
        else {
          if (c.cms.eContent) c.notes.push({ code: 'econtent', n: c.cms.eContent.length });
          c.plan = { digest: DIGESTS[si.digestAlg] || algName(si.digestAlg), mode: si.signedAttrs ? 'attrs' : 'noattrs' };
        }
      }
    } catch (e) {
      c.read = { why: e instanceof DerError ? e.code : 'read', detail: e instanceof DerError ? e.detail : String(e && e.message || e).slice(0, 200) };
      c.plan = null;
    }
  }
  // one pass over the file: each signature's ranges into its own hash (within the total of LIMITS.hashed)
  let budget = LIMITS.hashed, maxEnd = 0;
  const jobs = [];
  for (const c of cards) {
    if (!c.plan || !c.range.ok) continue;
    if (!WEB_HASH.has(c.plan.digest)) { c.hashWhy = 'digest'; continue; }
    const covered = c.range.values[1] + c.range.values[3];
    if (covered > budget) { c.hashWhy = 'budget'; continue; }
    budget -= covered;
    const keep = (c.plan.mode === 'noattrs' || c.plan.mode === 'x509') && covered <= LIMITS.whole;
    jobs.push({ c, h: newHash(c.plan.digest), parts: keep ? [] : null, r: [[0, c.range.values[1]], [c.range.values[2], c.range.end]] });
    maxEnd = Math.max(maxEnd, c.range.end);
  }
  if (jobs.length) {
    onProgress({ what: 'hash', done: 0, total: maxEnd });
    for (let p = 0; p < maxEnd; p += CHUNK) {
      const q = Math.min(maxEnd, p + CHUNK);
      if (!jobs.some((j) => j.r.some(([a, b]) => a < q && b > p))) continue;
      const buf = await read(blob, p, q);
      for (const j of jobs) for (const [a, b] of j.r) {
        const s = Math.max(a, p), e = Math.min(b, q);
        if (s < e) { const part = buf.subarray(s - p, e - p); j.h.update(part); if (j.parts) j.parts.push(part.slice()); }
      }
      onProgress({ what: 'hash', done: q, total: maxEnd });
    }
    for (const j of jobs) {
      j.c.computed = j.h.digest();
      if (j.parts) { const n = j.parts.reduce((a, x) => a + x.length, 0); const d = new Uint8Array(n); let o = 0; for (const x of j.parts) { d.set(x, o); o += x.length; } j.c.data = d; }
    }
  }
  // what was added after each signed range
  const ends = cards.filter((c) => c.range.end !== undefined && c.range.end < size).map((c) => c.range.end);
  const objs = ends.length ? await objectsAfter(blob, Math.min(...ends), sc.eofs, size, onProgress) : null;
  let refsCut = 0;
  try { refsCut = await docMdps(blob, cards, size); } catch { for (const c of cards) c.docmdp = null; }
  for (const c of cards) {
    await finish(c, { blob, size, subtle, objs, eofs: sc.eofs });
    if (c.sig.hash === 'SHA-1' && !c.weak.some((w) => w.alg === 'SHA-1')) c.weak.push({ code: 'digest', alg: 'SHA-1' });
  }
  return { size, sha256: sc.sha256, cards: cards.map(clean), looked, whyLooked, over: over + sc.morePlaces, eofs: sc.eofs.length + sc.moreEofs, eofsCut: sc.moreEofs > 0, certifications: cards.filter((c) => c.docmdp).length, refsCut };
}

// the two answers and the facts of one card
async function finish(c, { blob, size, subtle, objs, eofs }) {
  const doc = { state: 'cannot', why: '', info: {} }, sig = { state: 'cannot', why: '', info: {} };
  c.doc = doc; c.sig = sig; c.weak = [];
  if (c.range.end !== undefined && c.range.ok) {
    c.range.after = size - c.range.end;
    c.range.revisions = revisionsAfter(objs, eofs, c.range.end);
    if (c.range.after) c.range.added = addedKind(c.range.revisions);
  }
  if (c.read) { doc.why = sig.why = 'unread'; doc.info = sig.info = { code: c.read.why }; return; }
  // the document answer: the digest made here against the one the signature holds
  const docFrom = (same) => {
    if (same === null) return;
    if (!same) { doc.state = 'differ'; return; }
    doc.state = c.range.end < size ? 'added' : 'same';
  };
  if (!c.range.ok) { doc.why = 'range'; doc.info = { problem: c.range.problem, ...c.range.info }; }
  else if (c.hashWhy === 'digest') { doc.why = 'digest'; doc.info = { digest: c.plan.digest }; }
  else if (c.hashWhy === 'budget') { doc.why = 'budget'; }
  doc.digest = c.plan.digest;
  if (c.computed) doc.computed = hex(c.computed);
  const digestName = c.plan.digest;
  if (/^(SHA-1|MD5)$/.test(digestName)) c.weak.push({ code: 'digest', alg: digestName });

  if (c.plan.mode === 'x509') {
    const cert = c.x509.cert;
    c.times = { signer: '', dict: c.dict.m.shown || c.dict.m.text, tsa: null };
    c.signer = cert ? summary(cert) : null;
    if (cert) { c.chain = await chainOf(subtle, cert, c.x509.certs || [cert]); c.selfSigned = c.chain.selfSigned; }
    if (!cert) { sig.why = 'no-cert'; if (c.computed) { doc.why = 'together'; } }
    else if (c.computed) {
      const r = await checkValue(subtle, cert, { oid: '1.2.840.113549.1.1.5', params: null, buf: new Uint8Array(0) }, 'SHA-1', c.x509.value, { data: c.data || null, digest: c.computed });
      Object.assign(sig, r);
      if (r.state === 'match') docFrom(true); else doc.why = 'together';
    } else if (!sig.why) sig.why = 'no-digest';
    weakKey(c, cert);
    return;
  }
  const sd = c.cms, si = sd.signers[0];
  const cert = findSigner(si.sid, sd.certs);
  c.signer = cert ? summary(cert) : null;
  c.certCount = sd.certs.length;
  c.otherCerts = sd.otherCerts + sd.badCerts;
  if (cert) { c.chain = await chainOf(subtle, cert, sd.certs); c.selfSigned = c.chain.selfSigned; }
  weakKey(c, cert);
  // times and data inside
  const st = si.signedAttrs && attr(si.signedAttrs.list, OIDS.signingTime);
  c.times = { signer: st && st.values[0] ? (time(sd.bytes, st.values[0]).iso || time(sd.bytes, st.values[0]).text) : '', dict: c.dict.m.shown || c.dict.m.text, tsa: null };
  const ra = si.signedAttrs && attr(si.signedAttrs.list, OIDS.revocationArchival);
  c.revocation = { crls: 0, ocsp: 0, other: 0, signedData: sd.crls };
  if (ra && ra.values[0]) Object.assign(c.revocation, revocationArchival(sd.bytes, ra.values[0]));
  if (attr(si.unsigned, OIDS.revocationValues)) c.revocation.other++;

  if (c.plan.mode === 'token') {
    // a document time stamp: the imprint is the document's digest; the "signature" is the authority's
    const t = await token(subtle, sd.bytes);
    c.times.tsa = { time: t.time, covers: null, tsa: t.tsa };
    c.signer = t.tsa;
    Object.assign(sig, t.sig);
    if (c.computed) { doc.stored = hex(c.plan.imprint); docFrom(sameBytes(c.plan.imprint, c.computed)); }
    return;
  }
  // the signature time stamp, if any: its imprint against the digest of this signature's value
  const tsa = attr(si.unsigned, OIDS.timeStampToken);
  if (tsa && tsa.values[0]) {
    try {
      const t = await token(subtle, raw(sd.bytes, tsa.values[0]));
      const covers = WEB_HASH.has(t.imprintAlg) ? sameBytes(t.imprint, hashOf(t.imprintAlg, si.signature)) : null;
      c.times.tsa = { time: t.time, covers, coversWhy: covers === null ? t.imprintAlg : '', sig: t.sig, tsa: t.tsa };
    } catch (e) { c.times.tsa = { unread: e instanceof DerError ? e.code : 'read' }; }
  }
  const dName = DIGESTS[si.digestAlg] || algName(si.digestAlg);
  if (!cert) { sig.why = 'no-cert'; sig.info = { n: sd.certs.length }; if (c.plan.mode === 'noattrs' && !doc.why) doc.why = 'together'; }
  if (c.plan.mode === 'attrs' || (c.plan.mode === 'econtent' && si.signedAttrs)) {
    const md = attr(si.signedAttrs.list, OIDS.messageDigest);
    const stored = md && md.values[0] ? octets(sd.bytes, md.values[0]) : null;
    if (c.plan.mode === 'attrs') {
      if (!stored) { if (!doc.why) doc.why = 'no-digest-attr'; }
      else { doc.stored = hex(stored); if (c.computed) docFrom(sameBytes(stored, c.computed)); }
      if (cert) Object.assign(sig, await checkValue(subtle, cert, si.sigAlg, dName, si.signature, { data: si.signedAttrs.der }));
    } else {
      // adbe.pkcs7.sha1: the SHA-1 digest of the range is the content; the signed attributes hold the content's digest
      const ec = sd.eContent;
      if (!ec) { if (!doc.why) doc.why = 'no-content'; }
      else { doc.stored = hex(ec); if (c.computed) docFrom(sameBytes(ec, c.computed)); }
      if (cert) {
        if (!WEB_HASH.has(dName)) Object.assign(sig, { state: 'cannot', why: 'hash', info: { hash: dName } });
        else if (!ec || !stored || !sameBytes(stored, hashOf(dName, ec))) Object.assign(sig, { state: 'nomatch', why: 'econtent-digest' });
        else Object.assign(sig, await checkValue(subtle, cert, si.sigAlg, dName, si.signature, { data: si.signedAttrs.der }));
      }
    }
    return;
  }
  // no signed attributes: the signature is over the bytes themselves (or adbe.pkcs7.sha1's content), so both answers
  // come from one check
  if (!cert) return;
  const data = c.plan.mode === 'econtent' ? sd.eContent : c.data || null;
  if (!c.computed && c.plan.mode !== 'econtent') { if (!sig.why) sig.why = 'no-digest'; return; }
  const r = await checkValue(subtle, cert, si.sigAlg, dName, si.signature, { data, digest: c.plan.mode === 'econtent' ? null : c.computed });
  Object.assign(sig, r);
  if (c.plan.mode === 'econtent') { if (sd.eContent && c.computed) { doc.stored = hex(sd.eContent); docFrom(sameBytes(sd.eContent, c.computed)); } }
  else if (r.state === 'match' && c.range.ok) docFrom(true);
  else if (!doc.why) doc.why = 'together';
}
function weakKey(c, cert) {
  if (cert && cert.key.kind === 'rsa' && cert.key.bits && cert.key.bits <= 1024) c.weak.push({ code: 'key', bits: cert.key.bits });
}
// what the page and the report get (no buffers)
function clean(c) {
  const { dictRef, contents, cms: _cms, x509: _x, data: _d, computed: _c, plan, ...rest } = c;
  rest.digest = plan ? plan.digest : '';
  rest.mode = plan ? plan.mode : '';
  // what the certificates and the signature dictionary say, with invisible and direction characters made visible
  const seen = { n: 0 };
  for (const k of ['signer', 'dict', 'chain']) if (rest[k]) rest[k] = marked(rest[k], seen);
  if (rest.times && rest.times.tsa && rest.times.tsa.tsa) rest.times = { ...rest.times, tsa: { ...rest.times.tsa, tsa: marked(rest.times.tsa.tsa, seen) } };
  if (rest.times && rest.times.dict) rest.times = { ...rest.times, dict: marked(rest.times.dict, seen) };
  if (seen.n) rest.notes = [...rest.notes, { code: 'invisible', n: seen.n }];
  return rest;
}
