// PDF Signature Check: the reader of the signature value's structures. ASN.1 BER/DER (ITU-T X.690) into a tree with each
// element's byte range, then the parts a PDF signature holds: CMS SignedData and SignerInfo (RFC 5652), X.509
// certificates (RFC 5280), time-stamp tokens and TSTInfo (RFC 3161), and revocation data inside a signature
// (adbe-revocationInfoArchival). Written from those documents for this site; no library. It only reads: nothing here
// decides whether a value is right (src/pdf-sig.js does, with WebCrypto).
//
// Limits on what a file can make this reader do (each one counted, an error that names it when passed):
//   depth 64 levels of nesting, 100,000 elements in one value, 64 certificates in one signature.

export const DER_LIMITS = Object.freeze({ depth: 64, elements: 100000, certs: 64 });
export class DerError extends Error {
  constructor(code, detail = '') { super(`${code}${detail ? ': ' + detail : ''}`); this.name = 'DerError'; this.code = code; this.detail = detail; }
}

// ---------- the tree ----------
// node: { tag (first identifier byte), cls (0 universal, 1 application, 2 context, 3 private), cons (constructed),
//   num (tag number), s (start), h (content start), e (end, after an end-of-contents of an indefinite length), indef,
//   kids (constructed only) }
export function readDer(b, { limits = DER_LIMITS } = {}) {
  const count = { n: 0 };
  const [node, end] = one(b, 0, b.length, 0, limits, count);
  return { node, end };
}
function one(b, p, end, depth, limits, count) {
  if (depth > limits.depth) throw new DerError('deep', `more than ${limits.depth} levels`);
  if (++count.n > limits.elements) throw new DerError('elements', `more than ${limits.elements} elements`);
  const s = p;
  if (p >= end) throw new DerError('short', 'an element starts past the end');
  const tag = b[p++];
  let num = tag & 0x1f;
  if (num === 0x1f) { // a tag number in more bytes (at most 4)
    num = 0;
    for (let k = 0; ; k++) {
      if (p >= end || k === 4) throw new DerError('tag', 'a tag number that does not end');
      const c = b[p++]; num = num * 128 + (c & 0x7f);
      if (!(c & 0x80)) break;
    }
  }
  if (p >= end) throw new DerError('short', 'a length past the end');
  const cons = (tag & 0x20) !== 0;
  let len = b[p++], indef = false;
  if (len === 0x80) {
    if (!cons) throw new DerError('length', 'an indefinite length on a primitive element');
    indef = true;
  } else if (len > 0x80) {
    const n = len & 0x7f;
    if (n > 4) throw new DerError('length', `a length of ${n} bytes`);
    if (p + n > end) throw new DerError('short', 'a length past the end');
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[p++];
  } else if (len === 0xff) throw new DerError('length', 'a reserved length byte');
  const h = p;
  const node = { tag, cls: tag >> 6, cons, num, s, h, e: 0, indef };
  if (!indef) {
    if (h + len > end) throw new DerError('short', `an element says ${len} bytes and ${end - h} are left`);
    node.e = h + len;
    if (cons) {
      node.kids = [];
      let q = h;
      while (q < node.e) { const [k, qe] = one(b, q, node.e, depth + 1, limits, count); node.kids.push(k); q = qe; }
    }
    return [node, node.e];
  }
  node.kids = [];
  let q = h;
  for (;;) {
    if (q + 2 > end) throw new DerError('short', 'an indefinite length without its end');
    if (b[q] === 0 && b[q + 1] === 0) { q += 2; break; }
    const [k, qe] = one(b, q, end, depth + 1, limits, count);
    node.kids.push(k); q = qe;
  }
  node.e = q;
  return [node, q];
}

// ---------- values ----------
export const body = (b, n) => b.subarray(n.h, n.indef ? n.e - 2 : n.e);
export const raw = (b, n) => b.subarray(n.s, n.e);
const is = (n, tag) => !!n && n.tag === tag;
const need = (n, tag, what) => { if (!is(n, tag)) throw new DerError('shape', `${what} is not where it should be`); return n; };
// an OCTET STRING's bytes; BER may split it into pieces (a constructed OCTET STRING)
export function octets(b, n, depth = 0) {
  if (!n.cons) return body(b, n);
  if (depth > 8) throw new DerError('deep', 'an OCTET STRING split too deeply');
  const parts = n.kids.map((k) => octets(b, k, depth + 1));
  const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0));
  let o = 0; for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}
export function oid(b, n) {
  const v = body(b, n);
  if (!v.length || v.length > 64) return '';
  const arcs = [];
  let x = 0;
  for (let i = 0; i < v.length; i++) {
    x = x * 128 + (v[i] & 0x7f);
    if (x > Number.MAX_SAFE_INTEGER) return '';
    if (!(v[i] & 0x80)) {
      if (!arcs.length) { const a = x < 80 ? Math.floor(x / 40) : 2; arcs.push(a, x - a * 40); } else arcs.push(x);
      x = 0;
    }
  }
  return arcs.join('.');
}
export const hex = (u8, max = Infinity) => { let s = ''; const n = Math.min(u8.length, max); for (let i = 0; i < n; i++) s += u8[i].toString(16).padStart(2, '0'); return s; };
// an INTEGER as hexadecimal (a leading 00 that only keeps it positive dropped)
export function intHex(b, n) { let v = body(b, n); if (v.length > 1 && v[0] === 0) v = v.subarray(1); return hex(v); }
export function intBig(b, n) { const v = body(b, n); let x = 0n; for (const c of v) x = (x << 8n) | BigInt(c); return x; }
export function intSmall(b, n) { const v = body(b, n); if (v.length > 6) return NaN; let x = 0; for (const c of v) x = x * 256 + c; if (v.length && v[0] & 0x80) x -= 2 ** (8 * v.length); return x; }
const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g;
const text16 = (v, wide) => {
  let s = '';
  for (let i = 0; i + wide - 1 < v.length && s.length < 4096; i += wide) {
    const c = wide === 2 ? (v[i] << 8) | v[i + 1] : ((v[i] << 24) | (v[i + 1] << 16) | (v[i + 2] << 8) | v[i + 3]) >>> 0;
    s += c <= 0x10ffff && (c < 0xd800 || c > 0xdfff || wide === 2) ? String.fromCodePoint(c) : '�';
  }
  return s;
};
// a directory string as text: UTF8String, PrintableString, IA5String, T61String (read as Latin-1), BMPString,
// UniversalString, NumericString, VisibleString; control characters shown as U+FFFD
export function str(b, n) {
  const v = body(b, n).subarray(0, 16384);
  let s;
  if (n.tag === 0x1e) s = text16(v, 2);
  else if (n.tag === 0x1c) s = text16(v, 4);
  else if (n.tag === 0x0c) s = new TextDecoder('utf-8').decode(v);
  else { s = ''; for (let i = 0; i < v.length; i += 4096) s += String.fromCharCode.apply(null, v.subarray(i, i + 4096)); }
  return s.replace(BAD, '�');
}
// UTCTime and GeneralizedTime: { text: as written, iso: 'YYYY-MM-DDTHH:MM:SSZ' (or with its offset) or '' }
export function time(b, n) {
  const t = str(b, n);
  let m;
  if (n.tag === 0x17 && (m = /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(Z|[+-]\d{4})$/.exec(t))) {
    const yy = Number(m[1]);
    return { text: t, iso: `${yy < 50 ? 2000 + yy : 1900 + yy}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}${zone(m[7])}` };
  }
  if (n.tag === 0x18 && (m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)?(\d\d)?([.,]\d{1,9})?(Z|[+-]\d{4})?$/.exec(t))) {
    return { text: t, iso: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5] || '00'}:${m[6] || '00'}${m[7] ? '.' + m[7].slice(1) : ''}${m[8] ? zone(m[8]) : ''}` };
  }
  return { text: t, iso: '' };
}
const zone = (z) => (z === 'Z' ? 'Z' : `${z.slice(0, 3)}:${z.slice(3)}`);
export const timeMs = (iso) => { const v = Date.parse(iso); return Number.isFinite(v) ? v : NaN; };

// ---------- names ----------
const NAMES = { '2.5.4.3': 'CN', '2.5.4.4': 'SN', '2.5.4.5': 'serialNumber', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.9': 'street', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.12': 'title', '2.5.4.17': 'postalCode', '2.5.4.42': 'GN', '2.5.4.97': 'organizationIdentifier', '1.2.840.113549.1.9.1': 'emailAddress', '0.9.2342.19200300.100.1.25': 'DC', '0.9.2342.19200300.100.1.1': 'UID' };
// a Name: [{ type, oid, value }] in the order written, and its bytes (compared as bytes: RFC 5280 7.1 allows other ways of
// comparing names, which this reader does not do)
export function name(b, n) {
  need(n, 0x30, 'a name');
  const parts = [];
  for (const rdn of n.kids) {
    if (!is(rdn, 0x31)) continue;
    for (const atv of rdn.kids) {
      if (!is(atv, 0x30) || atv.kids.length < 2 || !is(atv.kids[0], 0x06)) continue;
      const o = oid(b, atv.kids[0]);
      const v = atv.kids[1];
      parts.push({ type: NAMES[o] || o, oid: o, value: v.cons ? '' : str(b, v) });
    }
  }
  return { parts, bytes: raw(b, n) };
}
export const nameText = (nm) => nm.parts.map((p) => `${p.type}=${p.value}`).join(', ');
export const nameGet = (nm, type) => (nm.parts.find((p) => p.type === type) || {}).value || '';
export const sameBytes = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);

// ---------- algorithms ----------
export const OIDS = Object.freeze({
  data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2', tstInfo: '1.2.840.113549.1.9.16.1.4',
  contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingTime: '1.2.840.113549.1.9.5',
  timeStampToken: '1.2.840.113549.1.9.16.2.14', revocationArchival: '1.2.840.113583.1.1.8', revocationValues: '1.2.840.113549.1.9.16.2.24',
  rsa: '1.2.840.113549.1.1.1', pss: '1.2.840.113549.1.1.10', mgf1: '1.2.840.113549.1.1.8', ec: '1.2.840.10045.2.1', ed25519: '1.3.101.112', ed448: '1.3.101.113', dsa: '1.2.840.10040.4.1',
});
export const DIGESTS = Object.freeze({ '1.3.14.3.2.26': 'SHA-1', '2.16.840.1.101.3.4.2.1': 'SHA-256', '2.16.840.1.101.3.4.2.2': 'SHA-384', '2.16.840.1.101.3.4.2.3': 'SHA-512', '2.16.840.1.101.3.4.2.4': 'SHA-224', '1.2.840.113549.2.5': 'MD5', '1.3.36.3.2.1': 'RIPEMD-160', '2.16.840.1.101.3.4.2.8': 'SHA3-256', '2.16.840.1.101.3.4.2.9': 'SHA3-384', '2.16.840.1.101.3.4.2.10': 'SHA3-512' });
// signature algorithm -> { kind: 'rsa' | 'pss' | 'ecdsa' | 'ed25519' | 'other', hash ('' : the SignerInfo's digest) }
export const SIGS = Object.freeze({
  '1.2.840.113549.1.1.1': { kind: 'rsa', hash: '' }, '1.2.840.113549.1.1.5': { kind: 'rsa', hash: 'SHA-1' }, '1.2.840.113549.1.1.11': { kind: 'rsa', hash: 'SHA-256' },
  '1.2.840.113549.1.1.12': { kind: 'rsa', hash: 'SHA-384' }, '1.2.840.113549.1.1.13': { kind: 'rsa', hash: 'SHA-512' }, '1.2.840.113549.1.1.14': { kind: 'rsa', hash: 'SHA-224' },
  '1.2.840.113549.1.1.4': { kind: 'rsa', hash: 'MD5' }, '1.2.840.113549.1.1.10': { kind: 'pss', hash: '' },
  '1.2.840.10045.2.1': { kind: 'ecdsa', hash: '' }, '1.2.840.10045.4.1': { kind: 'ecdsa', hash: 'SHA-1' }, '1.2.840.10045.4.3.1': { kind: 'ecdsa', hash: 'SHA-224' },
  '1.2.840.10045.4.3.2': { kind: 'ecdsa', hash: 'SHA-256' }, '1.2.840.10045.4.3.3': { kind: 'ecdsa', hash: 'SHA-384' }, '1.2.840.10045.4.3.4': { kind: 'ecdsa', hash: 'SHA-512' },
  '1.3.101.112': { kind: 'ed25519', hash: '' },
});
export const CURVES = Object.freeze({ '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521', '1.3.132.0.10': 'secp256k1', '1.3.36.3.3.2.8.1.1.7': 'brainpoolP256r1', '1.3.36.3.3.2.8.1.1.11': 'brainpoolP384r1', '1.3.36.3.3.2.8.1.1.13': 'brainpoolP512r1' });
const SIG_NAMES = { '1.2.840.10040.4.3': 'DSA with SHA-1', '2.16.840.1.101.3.4.3.2': 'DSA with SHA-256', '1.3.101.113': 'Ed448' };
// an AlgorithmIdentifier: { oid, params (node or null) }
export function algId(b, n) {
  need(n, 0x30, 'an algorithm');
  need(n.kids[0], 0x06, 'an algorithm name');
  return { oid: oid(b, n.kids[0]), params: n.kids[1] || null };
}
export const algName = (o) => DIGESTS[o] || SIG_NAMES[o] || CURVES[o] || o;
// RSASSA-PSS-params (RFC 4055 3.1): { hash, mgfHash, salt, trailer } with the defaults SHA-1, MGF1 with SHA-1, 20, 1
export function pssParams(b, params) {
  const out = { hash: 'SHA-1', mgfHash: 'SHA-1', salt: 20, trailer: 1 };
  if (!params || !is(params, 0x30)) return out;
  for (const k of params.kids) {
    const inner = k.kids && k.kids[0];
    if (k.tag === 0xa0 && inner) out.hash = DIGESTS[algId(b, inner).oid] || algId(b, inner).oid;
    else if (k.tag === 0xa1 && inner) { const m = algId(b, inner); out.mgfHash = m.oid === OIDS.mgf1 && m.params ? DIGESTS[algId(b, m.params).oid] || '?' : '?'; }
    else if (k.tag === 0xa2 && inner) out.salt = intSmall(b, inner);
    else if (k.tag === 0xa3 && inner) out.trailer = intSmall(b, inner);
  }
  return out;
}

// ---------- X.509 certificates ----------
const KEY_USAGE = ['digitalSignature', 'nonRepudiation', 'keyEncipherment', 'dataEncipherment', 'keyAgreement', 'keyCertSign', 'cRLSign', 'encipherOnly', 'decipherOnly'];
const EKU = { '1.3.6.1.5.5.7.3.1': 'serverAuth', '1.3.6.1.5.5.7.3.2': 'clientAuth', '1.3.6.1.5.5.7.3.3': 'codeSigning', '1.3.6.1.5.5.7.3.4': 'emailProtection', '1.3.6.1.5.5.7.3.8': 'timeStamping', '1.3.6.1.5.5.7.3.9': 'OCSPSigning', '1.3.6.1.4.1.311.10.3.12': 'documentSigning (Microsoft)', '1.2.840.113583.1.1.5': 'Adobe Authentic Documents', '1.3.6.1.5.5.7.3.36': 'documentSigning', '2.5.29.37.0': 'anyExtendedKeyUsage' };
// cert: { tbs (bytes), sigAlg, sig (bytes), serial (hex), issuer, subject, notBefore, notAfter, spki (bytes), key:
//   { kind: 'rsa' | 'ec' | 'ed25519' | 'other', oid, bits, curve, curveOid }, keyUsage [names], eku [names], ca (true |
//   false | null), ski (hex), aki (hex), bytes }
export function certificate(b, n) {
  need(n, 0x30, 'a certificate');
  const [tbsN, sigAlgN, sigN] = n.kids;
  need(tbsN, 0x30, 'the certificate body'); need(sigN, 0x03, 'the certificate signature');
  let i = 0;
  const t = tbsN.kids;
  if (t[0] && t[0].tag === 0xa0) i++;
  const serialN = need(t[i++], 0x02, 'the serial number');
  i++; // the signature algorithm, again
  const issuer = name(b, t[i++]);
  const validity = need(t[i++], 0x30, 'the validity');
  const subject = name(b, t[i++]);
  const spkiN = need(t[i++], 0x30, 'the public key');
  const cert = {
    tbs: raw(b, tbsN), sigAlg: algId(b, sigAlgN), sig: body(b, sigN).subarray(1), serial: intHex(b, serialN), issuer, subject,
    notBefore: validity.kids[0] ? time(b, validity.kids[0]) : { text: '', iso: '' }, notAfter: validity.kids[1] ? time(b, validity.kids[1]) : { text: '', iso: '' },
    spki: raw(b, spkiN), key: keyOf(b, spkiN), keyUsage: [], eku: [], ca: null, ski: '', aki: '', bytes: raw(b, n),
  };
  const ext = t.slice(i).find((x) => x.tag === 0xa3);
  if (ext && ext.kids[0] && ext.kids[0].kids) {
    for (const e of ext.kids[0].kids) {
      if (!is(e, 0x30) || !is(e.kids[0], 0x06)) continue;
      const o = oid(b, e.kids[0]);
      const val = e.kids[e.kids.length - 1];
      if (!is(val, 0x04)) continue;
      let inner;
      try { inner = readDer(body(b, val), { limits: { ...DER_LIMITS, elements: 10000 } }).node; } catch { continue; }
      const vb = body(b, val);
      if (o === '2.5.29.15' && inner.tag === 0x03) {
        const bits = body(vb, inner);
        for (let k = 0; k < KEY_USAGE.length; k++) if (bits[1 + (k >> 3)] & (0x80 >> (k & 7))) cert.keyUsage.push(KEY_USAGE[k]);
      } else if (o === '2.5.29.37' && inner.kids) cert.eku = inner.kids.filter((x) => x.tag === 0x06).map((x) => EKU[oid(vb, x)] || oid(vb, x));
      else if (o === '2.5.29.19' && inner.kids) cert.ca = !!(inner.kids[0] && inner.kids[0].tag === 0x01 && body(vb, inner.kids[0])[0]);
      else if (o === '2.5.29.14' && inner.tag === 0x04) cert.ski = hex(body(vb, inner));
      else if (o === '2.5.29.35' && inner.kids) { const kid = inner.kids.find((x) => x.tag === 0x80); if (kid) cert.aki = hex(body(vb, kid)); }
    }
  }
  return cert;
}
function keyOf(b, spkiN) {
  const alg = algId(b, spkiN.kids[0]);
  const bits = spkiN.kids[1] && spkiN.kids[1].tag === 0x03 ? body(b, spkiN.kids[1]).subarray(1) : new Uint8Array(0);
  if (alg.oid === OIDS.rsa || alg.oid === OIDS.pss) {
    let size = 0;
    try { const k = readDer(bits).node; const nn = body(bits, k.kids[0]); let z = 0; while (z < nn.length && nn[z] === 0) z++; size = (nn.length - z) * 8; if (z < nn.length) { let top = nn[z]; while (!(top & 0x80)) { size--; top <<= 1; } } } catch { /* size unknown */ }
    return { kind: 'rsa', oid: alg.oid, bits: size, pss: alg.oid === OIDS.pss };
  }
  if (alg.oid === OIDS.ec) {
    const co = alg.params && alg.params.tag === 0x06 ? oid(b, alg.params) : '';
    return { kind: 'ec', oid: alg.oid, curve: CURVES[co] || co || 'curve given in full', curveOid: co, bits: 0 };
  }
  if (alg.oid === OIDS.ed25519) return { kind: 'ed25519', oid: alg.oid, bits: 256 };
  return { kind: 'other', oid: alg.oid, name: alg.oid === OIDS.dsa ? 'DSA' : alg.oid === OIDS.ed448 ? 'Ed448' : alg.oid, bits: 0 };
}

// ---------- CMS ----------
// ContentInfo with SignedData: { digestAlgs, eContentType, eContent (bytes | null), certs [cert], otherCerts (count),
//   badCerts (count), crls (count), signers [signerInfo] }
export function signedData(b, root, { limits = DER_LIMITS } = {}) {
  need(root, 0x30, 'the outer structure');
  if (!is(root.kids[0], 0x06) || oid(b, root.kids[0]) !== OIDS.signedData) throw new DerError('not-signed-data', 'the value is not CMS SignedData');
  const wrap = need(root.kids[1], 0xa0, 'the signed data');
  const sd = need(wrap.kids[0], 0x30, 'the signed data');
  let i = 0;
  const k = sd.kids;
  need(k[i++], 0x02, 'the version');
  const digestAlgs = need(k[i++], 0x31, 'the digest algorithms').kids.map((x) => { try { return algId(b, x).oid; } catch { return ''; } });
  const eci = need(k[i++], 0x30, 'the content');
  const eContentType = is(eci.kids[0], 0x06) ? oid(b, eci.kids[0]) : '';
  const ec = eci.kids[1] && eci.kids[1].tag === 0xa0 ? eci.kids[1].kids[0] : null;
  const out = { digestAlgs, eContentType, eContent: ec && ec.tag === 0x04 || ec && ec.tag === 0x24 ? octets(b, ec) : null, certs: [], otherCerts: 0, badCerts: 0, crls: 0, signers: [] };
  if (k[i] && k[i].tag === 0xa0) {
    const list = k[i++].kids;
    if (list.length > limits.certs) throw new DerError('certs', `more than ${limits.certs} certificates`);
    for (const c of list) {
      if (c.tag !== 0x30) { out.otherCerts++; continue; }
      try { out.certs.push(certificate(b, c)); } catch { out.badCerts++; }
    }
  }
  if (k[i] && k[i].tag === 0xa1) out.crls = k[i++].kids.length;
  const infos = need(k[i], 0x31, 'the signer information');
  for (const si of infos.kids) out.signers.push(signerInfo(b, si));
  if (!out.signers.length) throw new DerError('no-signer', 'no signer information');
  return out;
}
// SignerInfo: { sid: { issuer, serial } | { ski }, digestAlg, signedAttrs: { der (re-encoded as a SET for the
//   signature), list [{ oid, values [node] }] } | null, sigAlg, signature (bytes), unsigned [{ oid, values }] }
export function signerInfo(b, n) {
  need(n, 0x30, 'a signer');
  const k = n.kids;
  let i = 1;
  const sidN = k[i++];
  let sid;
  if (is(sidN, 0x30)) sid = { issuer: name(b, sidN.kids[0]), serial: intHex(b, need(sidN.kids[1], 0x02, 'the serial number')) };
  else if (sidN && sidN.tag === 0x80) sid = { ski: hex(body(b, sidN)) };
  else throw new DerError('shape', 'the signer\'s certificate is named in a way this reader does not know');
  const digestAlg = algId(b, k[i++]).oid;
  let signedAttrs = null;
  if (k[i] && k[i].tag === 0xa0) signedAttrs = attrs(b, k[i++], true);
  const sigAlg = algId(b, k[i++]);
  const sigN = need(k[i++], 0x04, 'the signature value');
  const unsigned = k[i] && k[i].tag === 0xa1 ? attrs(b, k[i], false).list : [];
  return { sid, digestAlg, signedAttrs, sigAlg, signature: octets(b, sigN), signatureRaw: body(b, sigN), unsigned };
}
function attrs(b, n, signed) {
  const list = [];
  for (const a of n.kids) {
    if (!is(a, 0x30) || !is(a.kids[0], 0x06) || !is(a.kids[1], 0x31)) continue;
    list.push({ oid: oid(b, a.kids[0]), values: a.kids[1].kids });
  }
  if (!signed) return { list };
  // RFC 5652 5.4: the signature is over the DER of the attributes with the SET OF tag (0x31), not the [0] tag
  let der;
  if (!n.indef) { der = raw(b, n).slice(); der[0] = 0x31; } else {
    const inner = b.subarray(n.h, n.e - 2);
    der = new Uint8Array([0x31, ...lengthBytes(inner.length), ...inner]);
  }
  return { der, list };
}
export function lengthBytes(n) {
  if (n < 0x80) return [n];
  const out = []; while (n > 0) { out.unshift(n & 0xff); n = Math.floor(n / 256); }
  return [0x80 | out.length, ...out];
}
export const attr = (list, o) => (list || []).find((a) => a.oid === o) || null;
// TSTInfo (RFC 3161 2.4.2): { imprintAlg, imprint (bytes), genTime, serial, policy }
export function tstInfo(bytes) {
  const n = readDer(bytes, { limits: { ...DER_LIMITS, elements: 10000 } }).node;
  need(n, 0x30, 'the time-stamp information');
  const k = n.kids;
  const mi = need(k[2], 0x30, 'the message imprint');
  return { policy: is(k[1], 0x06) ? oid(bytes, k[1]) : '', imprintAlg: algId(bytes, mi.kids[0]).oid, imprint: body(bytes, need(mi.kids[1], 0x04, 'the imprint')), serial: is(k[3], 0x02) ? intHex(bytes, k[3]) : '', genTime: is(k[4], 0x18) ? time(bytes, k[4]) : { text: '', iso: '' } };
}
// adbe-revocationInfoArchival (a signed attribute): { crls, ocsp, other } counted
export function revocationArchival(b, value) {
  const out = { crls: 0, ocsp: 0, other: 0 };
  if (!is(value, 0x30)) return out;
  for (const k of value.kids) {
    const list = k.kids && k.kids[0] && k.kids[0].kids ? k.kids[0].kids.length : 0;
    if (k.tag === 0xa0) out.crls += list; else if (k.tag === 0xa1) out.ocsp += list; else out.other += list || 1;
  }
  return out;
}
// the signature of an ECDSA value (Ecdsa-Sig-Value: SEQUENCE { r, s }) as r and s side by side, n bytes each, which
// WebCrypto takes; null when the value does not have that shape
export function ecdsaRaw(sig, n) {
  let v;
  try { v = readDer(sig, { limits: { ...DER_LIMITS, elements: 8 } }); } catch { return null; }
  if (v.end !== sig.length || !is(v.node, 0x30) || v.node.kids.length !== 2 || !v.node.kids.every((x) => x.tag === 0x02)) return null;
  const out = new Uint8Array(2 * n);
  for (const [j, x] of v.node.kids.entries()) {
    let d = body(sig, x);
    while (d.length > 1 && d[0] === 0) d = d.subarray(1);
    if (d.length > n) return null;
    out.set(d, j * n + n - d.length);
  }
  return out;
}
