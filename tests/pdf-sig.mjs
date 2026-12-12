// PDF Signature Check in Node: the engine of the page (src/pdf-sig.js, its DER reader and its hashes) on the 23 signed
// PDFs of research/pdf-signature-check/samples, each against the answers it was made to give (samples/expected.json);
// its hashes against node:crypto (OpenSSL's, none of the page's code) at every length around the block edges and with
// the input cut at every place; its RSA check of a digest against WebCrypto; then inputs made to break it: byte ranges
// that overlap, go negative, run past the end, start late, have three numbers or a fraction, or leave out more or less
// than the signature value; a signature value that is not hexadecimal or is over its limit; DER whose lengths lie,
// nested past the limit, with indefinite lengths that never end, or with too many parts; no certificate; more
// signatures than are read. Over all of them: a card says "unchanged" or "changed after" only when its byte range is as
// the standard asks, and "unchanged" only when it reaches the end of the file. Then the report (no bytes of the PDF in
// it), the progress it sends, and time in step with the size of the file.
import './tmp-root.cjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/pdf-signature-check');
const SAMPLES = path.join(RES, 'samples');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const E = await imp('src/pdf-sig.js');
const D = await imp('src/pdf-sig-der.js');
const H = await imp('src/pdf-sig-hash.js');
const R = await imp('src/pdf-sig-report.js');
const B = await import(pathToFileURL(path.join(RES, 'make_big.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];
const subtle = globalThis.crypto.subtle;
const check = (buf, opts) => E.checkPdf(new Blob([buf]), opts);
const allCards = []; // every card of every run, for the rules that hold over all of them
const run = async (buf, opts) => { const r = await check(buf, opts); if (r.cards) for (const c of r.cards) allCards.push({ c, size: r.size }); return r; };

// ---------- the hashes against node:crypto ----------
const NODE = { 'SHA-1': 'sha1', 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512' };
const hx = (u8) => Buffer.from(u8).toString('hex');
{
  const data = crypto.randomBytes(1 << 20);
  const lens = [0, 1, 55, 56, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 255, 256, 1000, 1 << 20];
  for (const name of H.HASHES) {
    for (const len of lens) {
      const want = crypto.createHash(NODE[name]).update(data.subarray(0, len)).digest('hex');
      eq(hx(H.hashOf(name, data.subarray(0, len))), want, `${name} of ${len} bytes`);
    }
    // the same 300 bytes given in two pieces cut at every place, and in pieces of 1, 7, 64 and 129 bytes
    const part = data.subarray(0, 300), want = crypto.createHash(NODE[name]).update(part).digest('hex');
    for (let cut = 0; cut <= 300; cut++) eq(hx(H.newHash(name).update(part.subarray(0, cut)).update(part.subarray(cut)).digest()), want, `${name} cut at ${cut}`);
    for (const step of [1, 7, 64, 129]) { const h = H.newHash(name); for (let i = 0; i < 300; i += step) h.update(part.subarray(i, i + step)); eq(hx(h.digest()), want, `${name} in pieces of ${step}`); }
  }
  lines.push(`hashes: SHA-1, -256, -384, -512 the same as node:crypto at ${lens.length} lengths, 301 cuts and 4 piece sizes each`);
}

// ---------- RSA PKCS #1 v1.5 against a digest, against WebCrypto ----------
{
  for (const [bits, hash] of [[1024, 'SHA-1'], [2048, 'SHA-256'], [3072, 'SHA-384'], [2048, 'SHA-512']]) {
    const kp = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash }, true, ['sign', 'verify']);
    const spki = new Uint8Array(await subtle.exportKey('spki', kp.publicKey));
    const data = crypto.randomBytes(5000);
    const sig = new Uint8Array(await subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, kp.privateKey, data));
    const dg = new Uint8Array(crypto.createHash(NODE[hash]).update(data).digest());
    eq(E.rsaDigestMatches(spki, sig, hash, dg), await subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, kp.publicKey, sig, data), `RSA ${bits} ${hash}: digest check as WebCrypto`);
    const bad = sig.slice(); bad[bad.length - 1] ^= 1;
    eq(E.rsaDigestMatches(spki, bad, hash, dg), false, `RSA ${bits} ${hash}: a changed value does not match`);
    const dg2 = dg.slice(); dg2[0] ^= 1;
    eq(E.rsaDigestMatches(spki, sig, hash, dg2), false, `RSA ${bits} ${hash}: another digest does not match`);
    eq(E.rsaDigestMatches(spki, sig.subarray(1), hash, dg), false, `RSA ${bits} ${hash}: a value one byte short does not match`);
  }
  lines.push('RSA PKCS #1 v1.5 against a digest: as WebCrypto for 1024 to 3072 bits and four hashes; changed value, digest and length do not match');
}

// ---------- the samples against the answers they were made to give ----------
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));
const sample = (f) => fs.readFileSync(path.join(SAMPLES, f));
for (const [f, want] of Object.entries(expected)) {
  const r = await run(sample(f));
  eq(r.cards.length, want.length, `${f}: signatures`);
  eq(r.looked, 0, `${f}: no place left unread`);
  want.forEach((w, i) => {
    const c = r.cards[i], at = `${f} #${i + 1}`;
    if (w.doc === 'malformed') { eq(c.doc.state, 'cannot', `${at}: document`); eq(c.doc.why, 'range', `${at}: why`); } else eq(c.doc.state, w.doc, `${at}: document`);
    if (w.sig === 'match-or-cannot') ok(c.sig.state === 'match' || (c.sig.state === 'cannot' && c.sig.why === 'browser-alg'), `${at}: signature ${c.sig.state}`);
    else eq(c.sig.state, w.sig, `${at}: signature`);
    if (w.kind) eq(c.kind, w.kind, `${at}: kind`);
    if (w.alg) eq(c.sig.alg, w.alg, `${at}: algorithm`);
    if (w.digest) eq(c.sig.hash || c.digest, w.digest, `${at}: digest`);
    if ('selfSigned' in w) eq(c.selfSigned === 'yes', w.selfSigned, `${at}: self-signed`);
    if (w.weak) ok(c.weak.length > 0, `${at}: weak`);
    if (w.added) eq(c.range.after, w.added, `${at}: bytes after`);
    if (w.revisions) eq(c.range.revisions.count, w.revisions, `${at}: saves after`);
    if (w.chain) eq({ included: c.chain.included, linked: c.chain.linked, end: c.chain.end }, w.chain, `${at}: chain`);
    if (w.docmdp) eq(c.docmdp.p, w.docmdp, `${at}: DocMDP`);
    if (w.tsa) { eq(c.times.tsa.covers, w.tsa.covers, `${at}: token covers`); eq(c.times.tsa.sig.state, w.tsa.sig, `${at}: token signature`); }
    if (w.revocation) eq({ crls: c.revocation.crls, ocsp: c.revocation.ocsp }, w.revocation, `${at}: revocation data`);
  });
}
lines.push(`samples: ${Object.keys(expected).length} signed PDFs, each card as made to answer`);
// the reasons of the samples that are made to fail
{
  const s17 = (await check(sample('s17-gap-hides-bytes.pdf'))).cards[0];
  eq([s17.range.problem, s17.range.info.extra], ['gap', 95], 's17: the gap holds 95 bytes more than the value');
  eq((await check(sample('s21-no-certificate.pdf'))).cards[0].sig.why, 'no-cert', 's21: no certificate');
  eq((await check(sample('s22-secp256k1.pdf'))).cards[0].sig.why, 'curve', 's22: the curve');
  eq((await check(sample('s07-no-signed-attrs.pdf'))).cards[0].mode, 'noattrs', 's07: no signed attributes');
}

// ---------- byte ranges made to break it (from s01, the numbers written again in the same place) ----------
const s01 = sample('s01-rsa-sha256.pdf');
const T = s01.toString('latin1');
const BR = T.indexOf('/ByteRange ['), BRE = T.indexOf(']', BR) + 1;
const [, gs, ge, l2] = T.slice(BR, BRE).match(/\[(\S+) (\S+) (\S+) (\S+)/).slice(1).map(Number);
const withRange = (text) => { const b = Buffer.from(s01); const w = `/ByteRange [${text}`; assert.ok(w.length < BRE - BR); b.write((w.padEnd(BRE - BR - 1, ' ') + ']'), BR, 'latin1'); return b; };
const SIZE = s01.length;
const hostileRanges = [
  ['overlap', `0 ${gs} ${gs - 10} ${l2 + ge - gs + 10}`, 'overlap'],
  ['negative', `0 -5 ${ge} ${l2}`, 'negative'],
  ['past the end', `0 ${gs} ${ge} ${l2 + 100}`, 'past-end'],
  ['huge', `0 ${gs} ${ge} 99999999999999`, 'past-end'],
  ['not from the start', `10 ${gs - 10} ${ge} ${l2}`, 'not-from-start'],
  ['three numbers', `0 ${gs} ${ge}`, 'count'],
  ['eight numbers', `0 ${gs} ${ge} ${l2} 0 1 2 3`.slice(0, 40), 'count'],
  ['a fraction', `0 ${gs}.5 ${ge} ${l2}`, 'not-whole'],
  ['beyond safe integers', `0 ${gs} ${ge} 9007199254740993`, 'not-whole'],
  ['gap smaller than the value', `0 ${gs + 2} ${ge} ${l2}`, 'gap'],
  ['gap larger than the value', `0 ${gs - 2} ${ge} ${l2}`, 'gap'],
  ['shifted gap', `0 ${gs + 4} ${ge + 4} ${l2 - 4}`, 'gap-elsewhere'],
  ['range ends early', `0 ${gs} ${ge} ${l2 - 50}`, null], // well formed; covers less than the file
];
const hostileRows = [['input', 'what the page says (document)', 'reason', 'signature value']];
for (const [what, text, problem] of hostileRanges) {
  const r = await run(withRange(text));
  eq(r.cards.length, 1, `${what}: one card`);
  const c = r.cards[0];
  if (problem) { eq(c.range.ok, false, `${what}: range not as asked`); eq(c.range.problem, problem, `${what}: the rule named`); eq(c.doc.state, 'cannot', `${what}: document cannot compare`); }
  else { ok(c.range.ok, `${what}: range as asked`); ok(c.doc.state !== 'same', `${what}: not "unchanged" (${c.doc.state})`); }
  hostileRows.push([`byte range: ${what}`, c.doc.state, c.range.problem || c.doc.why || '', c.sig.state]);
}
lines.push(`byte ranges: ${hostileRanges.length} broken ones, each with its rule named and no document answer`);

// ---------- the signature value made to break it ----------
const CS = T.indexOf('<', T.indexOf('/Contents <', BR)) + 1, CE = T.indexOf('>', CS); // the hexadecimal digits
const withValue = (hex) => { const b = Buffer.from(s01); assert.ok(hex.length <= CE - CS); b.write(hex.padEnd(CE - CS, '0'), CS, 'latin1'); return b; };
const valueHex = T.slice(CS, CE);
const derHex = (u8) => Buffer.from(u8).toString('hex').toUpperCase();
const deep = (k) => { let x = Buffer.from([0x05, 0x00]); for (let i = 0; i < k; i++) x = Buffer.concat([Buffer.from([0x30, 0x80]), x, Buffer.from([0, 0])]); return x; };
const many = (k) => Buffer.concat([Buffer.from([0x30, 0x80]), Buffer.alloc(k * 2, Buffer.from([0x05, 0x00])), Buffer.from([0, 0])]);
const hostileValues = [
  ['lying length (says 4 GiB)', '3084FFFFFFFF' + valueHex.slice(12), 'short'],
  ['lying inner length', valueHex.slice(0, 30) + 'FF' + valueHex.slice(32), null],
  ['nested 70 levels', derHex(deep(70)), 'deep'],
  ['nested 64 levels', derHex(deep(63)), null],
  ['indefinite lengths, ended by the zero padding', '30803080' + '0500'.repeat(10), null],
  ['100,001 parts', null, 'elements'],
  ['not a signature at all', '0500', null],
  ['empty (all zeros)', '', null],
];
for (const [what, hex, why] of hostileValues) {
  let buf;
  if (hex === null) {
    // too many parts for the 24 KB value of s01: written into a copy with a longer /Contents, its range written again
    const big = derHex(many(100001));
    const t = T.slice(0, CS) + big + T.slice(CE);
    const b = Buffer.from(t, 'latin1');
    const nge = CS + big.length + 1;
    const w = `/ByteRange [0 ${gs} ${nge} ${b.length - nge}`;
    b.write(w.padEnd(BRE - BR - 1, ' ') + ']', BR, 'latin1');
    buf = b;
  } else buf = withValue(hex);
  const r = await run(buf);
  eq(r.cards.length, 1, `${what}: one card`);
  const c = r.cards[0];
  ok(c.doc.state !== 'same' && c.doc.state !== 'added', `${what}: no document answer (${c.doc.state})`);
  ok(c.sig.state !== 'match', `${what}: no match (${c.sig.state})`);
  if (why) eq(c.read && c.read.why, why, `${what}: the reason`);
  hostileRows.push([`signature value: ${what}`, c.doc.state, (c.read && c.read.why) || c.doc.why || '', c.sig.state]);
}
{
  // a value over 1 MiB: s01 with its /Contents made 2.2 MiB of hexadecimal, the range written to match
  const pad = '0'.repeat(2.2 * 1048576);
  const t = T.slice(0, CS) + valueHex + pad + T.slice(CE);
  const b = Buffer.from(t, 'latin1');
  const nge = CS + valueHex.length + pad.length + 1;
  b.write(`/ByteRange [0 ${gs} ${nge} ${b.length - nge}`.padEnd(BRE - BR - 1, ' ') + ']', BR, 'latin1');
  const r = await run(b);
  const said = r.cards.length ? (r.cards[0].read && r.cards[0].read.why) : Object.keys(r.whyLooked)[0];
  eq(said, 'too-large', 'a value over 1 MiB: said too large');
  if (r.cards.length) ok(r.cards[0].doc.state === 'cannot', 'a value over 1 MiB: no document answer');
  hostileRows.push(['signature value: over 1 MiB (2.2 MiB of hexadecimal)', r.cards.length ? r.cards[0].doc.state : 'not read', said, r.cards.length ? r.cards[0].sig.state : '']);
  // a value not written in hexadecimal
  const nh = withValue(valueHex.slice(0, 20) + 'ZZ' + valueHex.slice(22));
  const r2 = await run(nh);
  ok(!r2.cards.some((c) => c.doc.state === 'same' || c.sig.state === 'match'), 'a value with letters that are not hexadecimal: no answer');
  hostileRows.push(['signature value: two letters not hexadecimal', r2.cards.length ? r2.cards[0].doc.state : `not read (${Object.keys(r2.whyLooked).join(', ')})`, r2.cards.length ? (r2.cards[0].read && r2.cards[0].read.why) || r2.cards[0].range.problem : '', r2.cards.length ? r2.cards[0].sig.state : '']);
}

// ---------- the DER reader alone ----------
{
  const code = (u8) => { try { D.readDer(u8); return 'read'; } catch (e) { return e instanceof D.DerError ? e.code : `other: ${e && e.message}`; } };
  eq(code(new Uint8Array([0x30, 0x84, 0xff, 0xff, 0xff, 0xff, 0x05, 0x00])), 'short', 'DER: a 4 GiB length in 8 bytes');
  const refused = (u8, m) => { const c = code(u8); ok(c !== 'read' && !c.startsWith('other'), `${m}: ${c}`); };
  refused(new Uint8Array([0x30, 0x89, 1, 1, 1, 1, 1, 1, 1, 1, 1]), 'DER: a length of 9 bytes');
  eq(code(new Uint8Array(deep(65))), 'deep', 'DER: nested 65 levels');
  eq(code(new Uint8Array(deep(63))), 'read', 'DER: nested 63 levels is read');
  eq(code(new Uint8Array(many(100001))), 'elements', 'DER: 100,001 parts');
  eq(code(new Uint8Array([0x30, 0x80, 0x05, 0x00])), 'short', 'DER: an indefinite length with no end');
  refused(new Uint8Array([0x04, 0x80, 0x00, 0x00]), 'DER: an indefinite length on a primitive value');
  eq(code(new Uint8Array([])), 'short', 'DER: nothing');
  refused(new Uint8Array([0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0x00]), 'DER: a tag number too long');
  // every cut of a real signature value: an error of the reader, never another one
  const v = Buffer.from(valueHex.replace(/(00)+$/, ''), 'hex');
  let others = 0;
  for (let cut = 0; cut < v.length; cut += 7) if (code(v.subarray(0, cut)).startsWith('other')) others++;
  eq(others, 0, 'DER: every cut of s01’s value ends in a reader error');
  // every single byte changed in the first 400 bytes, through signedData: a reader error or a result, never a crash
  let crash = 0;
  for (let i = 0; i < 400; i++) {
    const w = Uint8Array.from(v); w[i] ^= 0xa5;
    try { const r = D.readDer(w); D.signedData(w, r.node); } catch (e) { if (!(e instanceof D.DerError)) crash++; }
  }
  eq(crash, 0, 'DER: 400 one-byte changes give a reader error or a result');
  lines.push('DER reader: lying lengths, 65 levels, 100,001 parts, unended indefinite lengths, bad tags, every cut and 400 one-byte changes end in its own errors');
}

// ---------- more signatures than are read ----------
{
  const r = await run(B.many(R.LIMITS.signatures));
  eq(r.cards.length, R.LIMITS.signatures, 'over the limit: the first 100 read');
  eq(r.over, 1, 'over the limit: one more counted');
  hostileRows.push([`${R.LIMITS.signatures + 1} signature dictionaries`, `${r.cards.length} cards`, `${r.over} more counted, not read`, '']);
  const r2 = await run(B.many(R.LIMITS.signatures - 1));
  eq([r2.cards.length, r2.over], [R.LIMITS.signatures, 0], 'at the limit: all read');
  // places over the limit: 10,001 /ByteRange names that are not a signature, put before s01's own
  const junk = Buffer.from('/ByteRange [ '.repeat(R.LIMITS.places + 1), 'latin1');
  const r3 = await run(B.withBody(junk));
  eq([r3.looked, r3.over], [R.LIMITS.places, 2], 'places over the limit: 10,000 looked at, the one more and the signature counted as not read');
  hostileRows.push([`${R.LIMITS.places + 1} places that look like a signature before the real one`, `${r3.cards.length} cards`, `${r3.looked} looked at, ${r3.over} more not read`, '']);
}

// ---------- rules no sample breaks by itself (found by research/pdf-signature-check/mutate.mjs) ----------
{
  // a chain whose next certificate by name holds another key: s12 with its intermediate's public key swapped for the
  // P-256 key of sample signer B (the same length), inside the signature value, which the signed bytes leave out
  const pemDer = (f) => new Uint8Array(Buffer.from(fs.readFileSync(path.join(SAMPLES, f), 'utf8').replace(/-----[^-]+-----|\s/g, ''), 'base64'));
  const spkiHex = (der) => Buffer.from(D.certificate(der, D.readDer(der).node).spki).toString('hex').toUpperCase();
  const a = spkiHex(pemDer('inter.cert.pem')), b = spkiHex(pemDer('p256.cert.pem'));
  const s12 = sample('s12-chain.pdf').toString('latin1');
  ok(a.length === b.length && a !== b && s12.split(a).length === 2, 's12: the intermediate’s key once in the value');
  const c = (await run(Buffer.from(s12.replace(a, b), 'latin1'))).cards[0];
  eq([c.chain.linked, c.chain.end], [1, 'issuer-key'], 'a next certificate with another key: 1 linked, that said');
  eq([c.doc.state, c.sig.state], ['same', 'match'], 'a next certificate with another key: the two answers as before');
  // a time stamp over another value: s15 with the last digit of its token's imprint changed
  const t = sample('s15-timestamp.pdf').toString('latin1');
  const cs = t.indexOf('<', t.indexOf('/Contents <')) + 1, ce = t.indexOf('>', cs);
  const v = new Uint8Array(Buffer.from(t.slice(cs, ce), 'hex'));
  const sd = D.signedData(v, D.readDer(v).node);
  const imprint = crypto.createHash('sha256').update(sd.signers[0].signature).digest('hex').toUpperCase();
  ok(t.split(imprint).length === 2, 's15: the token’s imprint once in the value');
  const c2 = (await run(Buffer.from(t.replace(imprint, imprint.slice(0, -1) + (imprint.endsWith('0') ? '1' : '0')), 'latin1'))).cards[0];
  eq(c2.times.tsa.covers, false, 'a token over another value: does not cover this signature');
  ok(c2.times.tsa.sig.state !== 'match', 'a token over another value: the authority’s signature on it does not match');
  eq([c2.doc.state, c2.sig.state], ['same', 'match'], 'a token over another value: the two answers as before');
  // indefinite lengths end after their two zero bytes
  const r = D.readDer(new Uint8Array([0x30, 0x80, 0x02, 0x01, 0x05, 0x00, 0x00]));
  eq([r.end, r.node.e, r.node.kids.length], [7, 7, 1], 'BER: an indefinite length and its end');
  const r2 = D.readDer(new Uint8Array([0x30, 0x80, 0x30, 0x80, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00]));
  eq([r2.end, r2.node.kids.length, r2.node.kids[0].kids.length], [10, 1, 1], 'BER: two indefinite lengths nested');
  hostileRows.push(['s12 with the intermediate’s key swapped', c.doc.state, `chain ${c.chain.linked} linked, ${c.chain.end}`, c.sig.state]);
  hostileRows.push(['s15 with the token’s imprint changed', c2.doc.state, `token covers: ${c2.times.tsa.covers}, its signature ${c2.times.tsa.sig.state}`, c2.sig.state]);
  lines.push('rules no sample breaks: a chain link with another key, a token over another value, BER ends');
}

// ---------- found by the review of 2026-12-13 (each with the input that showed it) ----------
const cpuMs = async (f) => { const t0 = process.cpuUsage(); const v = await f(); const c = process.cpuUsage(t0); return [v, (c.user + c.system) / 1000]; };
{
  // the saved report says all the reading left out, by itself: every value checkPdf returns is in it under the same
  // name (or the name in MAP), so a new count added to checkPdf and not to the report fails here (the e2e notes check
  // counted the page's whole script as saying it, and missed that the report did not, 2026-12-13)
  const MAP = { size: ['file', 'bytes'], sha256: ['file', 'sha256'], eofs: ['reading', 'endOfFileMarkers'], eofsCut: ['reading', 'endOfFileMarkersCut'] };
  const inReport = (r, name) => {
    const rep = R.report(r, { file: 'x.pdf', version: 'test', date: '2026-12-13' });
    for (const k of Object.keys(r)) {
      if (k === 'cards') { eq(rep.signatures.length, r.cards.length, `${name}: report: every card`); continue; }
      const [a, b] = MAP[k] || ['reading', k];
      ok(rep[a] && b in rep[a], `${name}: report: checkPdf's ${k} is in the report (${a}.${b})`);
      eq(rep[a][b], r[k], `${name}: report: ${k} as read`);
    }
    return rep;
  };
  // a value that is not hexadecimal: the dictionary is not read (h13 of the review)
  const h13 = await run(withValue('ZZ'));
  const rep13 = inReport(h13, 'a value not in hexadecimal');
  eq([h13.cards.length, h13.looked, rep13.complete], [0, 1, false], 'a value not in hexadecimal: no card, one place looked at, the report not complete');
  ok(/1 places look like a signature/.test(rep13.notTheWholeFile.join(' ')), 'a value not in hexadecimal: the report says the place that was not read');
  // more places than are read (h14/h15 of the review)
  const many = await run(B.withBody(Buffer.from('/ByteRange [ '.repeat(R.LIMITS.places + 1), 'latin1')));
  const repMany = inReport(many, 'places over the limit');
  eq([repMany.complete, repMany.reading.looked, repMany.reading.over], [false, R.LIMITS.places, 2], 'places over the limit: the report counts both');
  const over = await run(B.many(R.LIMITS.signatures));
  const repOver = inReport(over, 'signatures over the limit');
  ok(!repOver.complete && /1 more places that may be signatures were not read/.test(repOver.notTheWholeFile.join(' ')), 'signatures over the limit: the report says one more was not read');
  const whole = inReport(await check(s01), 's01');
  eq([whole.complete, whole.notTheWholeFile], [true, []], 's01: the report is complete');
  // the reasons of an answer are in the report, not only their code
  const rr = R.report(await check(withRange(`0 ${gs + 4} ${ge + 4} ${l2 - 4}`)), { file: 'x.pdf', version: 'test', date: '2026-12-13' });
  ok(rr.signatures[0].byteRangeDetail && rr.signatures[0].document.detail && rr.signatures[0].document.detail.problem === 'gap-elsewhere', 'a shifted gap: the report holds where the gap is');
  lines.push('report: every value checkPdf returns is in it under its name; a reading that left something out says so (not complete, with sentences)');
}
{
  // a range whose gap is as long as the value but somewhere else (e1 of the review: a signed PDF inside another)
  const c = (await run(withRange(`0 ${gs + 4} ${ge + 4} ${l2 - 4}`))).cards[0];
  const i = c.doc.info;
  eq([c.doc.state, i.problem, i.to - i.from, i.ce - i.cs, i.from === i.cs], ['cannot', 'gap-elsewhere', i.gap, i.gap, false], 'a gap as long as the value, elsewhere: its place and the value’s place given');
}
{
  // objects after the range that each open a string to the end (q3 of the review: 72.9 s of processor time before)
  const body = Buffer.from('1 0 obj\n('.repeat(100000), 'latin1');
  const [r, ms] = await cpuMs(() => run(Buffer.concat([s01, body])));
  const c = r.cards[0], rv = c.range.revisions;
  ok(ms < 2000, `0.9 MB of open strings after the range: ${Math.round(ms)} ms of processor time (under 2,000)`);
  ok(rv.unsorted > 0 && c.range.added === 'other', `open strings after the range: ${rv.unsorted} not sorted, said as other changes`);
  ok(!R.report(r, { file: 'x.pdf', version: 'test', date: '2026-12-13' }).complete, 'open strings after the range: the report is not complete');
  const r2 = await run(Buffer.concat([s01, Buffer.from('1 0 obj\n<< /Type /Annot >>\nendobj\n'.repeat(20000), 'latin1')]));
  eq([r2.cards[0].range.revisions.unsorted, r2.cards[0].range.revisions.tail.objects], [0, 20000], 'objects after the range that close: all sorted');
  hostileRows.push(['0.9 MB of objects after the range, each opening a string', c.doc.state, `${rv.unsorted} objects not sorted, ${Math.round(ms)} ms`, c.sig.state]);
  lines.push(`objects after the range: 0.9 MB of open strings in ${Math.round(ms)} ms of processor time, the rest counted as not sorted`);
}
{
  // /Reference entries: found in one pass for all (x1 of the review: 12.9 s before), at most LIMITS.refs followed
  const objs = '60 0 obj\n<< /Type /SigRef /TransformMethod /DocMDP /TransformParams 61 0 R >>\nendobj\n61 0 obj\n<< /Type /TransformParams /P 1 /V /1.2 >>\nendobj\n';
  const c = (await run(B.withDict('/Reference [60 0 R]', objs))).cards[0];
  eq(c.docmdp, { p: 1, given: true, read: true, indirect: true }, 'a /Reference by number, its parameters by number: P 1 read');
  const same = '5 0 R '.repeat(8000);
  const [r, ms] = await cpuMs(() => run(B.withDict(`/Reference [${same}]`, Buffer.alloc(1000000))));
  ok(ms < 2000, `8,000 references to one object in a 1 MB file: ${Math.round(ms)} ms (under 2,000)`);
  eq(r.refsCut, 0, 'the same reference 8,000 times: looked up once');
  const distinct = Array.from({ length: R.LIMITS.refs + 500 }, (_, k) => `${2000 + k} 0 R`).join(' ');
  const [r2, ms2] = await cpuMs(() => run(B.withDict(`/Reference [${distinct}]`)));
  eq(r2.refsCut, 500, `${R.LIMITS.refs + 500} different references: ${R.LIMITS.refs} followed, 500 counted`);
  ok(ms2 < 2000, `${R.LIMITS.refs + 500} different references: ${Math.round(ms2)} ms`);
  ok(/500 references of \/Reference entries were not followed/.test(R.report(r2, { file: 'x.pdf', version: 'test', date: '2026-12-13' }).notTheWholeFile.join(' ')), 'references not followed: in the report');
  hostileRows.push([`${R.LIMITS.refs + 500} different references in /Reference`, r2.cards[0].doc.state, `${r2.refsCut} not followed, ${Math.round(ms2)} ms`, r2.cards[0].sig.state]);
  lines.push(`references: found in one pass, ${R.LIMITS.refs} at most, the rest counted`);
}
{
  // invisible and direction characters in what the dictionary says, as visible marks with a note, on the page and in the
  // report; the class is the one of src/safe-out.js (file names)
  const so = fs.readFileSync(path.join(ROOT, 'src/safe-out.js'), 'utf8');
  eq(E.INVISIBLE.source, /const NAME_INVISIBLE = \/(.+)\/g;/.exec(so)[1], 'the invisible characters: the same class as src/safe-out.js NAME_INVISIBLE');
  const name = Buffer.from('﻿A‮B​C⁦D', 'utf16le').swap16().toString('hex').toUpperCase();
  const c = (await run(B.withDict(`/Location <${name}>`))).cards[0];
  eq(c.dict.location, 'A[U+202E]B[U+200B]C[U+2066]D', 'a dictionary location with direction and invisible characters: marked');
  ok(c.notes.some((x) => x.code === 'invisible' && x.n === 3), 'a dictionary name with direction and invisible characters: 3 counted in a note');
  const text = JSON.stringify(R.report({ size: 1, sha256: '', cards: [c], looked: 0, whyLooked: {}, over: 0, eofs: 1, eofsCut: false, certifications: 0, refsCut: 0 }, { file: 'x.pdf', version: 'test', date: '2026-12-13' }));
  ok(!E.INVISIBLE.test(text) && text.includes('A[U+202E]B'), 'the report: the marks, not the characters');
  E.INVISIBLE.lastIndex = 0;
  // in what the certificate says (research/pdf-signature-check/extra/s24-invisible-name.pdf, made by make_samples.mjs)
  const r24 = await run(fs.readFileSync(path.join(RES, 'extra/s24-invisible-name.pdf')));
  const c24 = r24.cards[0];
  eq([c24.signer.name, c24.signer.org, c24.doc.state, c24.sig.state], ['Test [U+202E]Signer[U+200B] H', 'Example [U+200B]Test Org', 'same', 'match'], 's24: the certificate name and organization with marks, the two answers as made');
  ok(c24.notes.some((x) => x.code === 'invisible' && x.n >= 3), 's24: the marks counted in a note');
  const t24 = JSON.stringify(R.report(r24, { file: 's24.pdf', version: 'test', date: '2026-12-13' }));
  E.INVISIBLE.lastIndex = 0;
  ok(t24.includes('"name":"Test [U+202E]Signer[U+200B] H"') && !/[\u202e\u200b]/.test(t24), 's24: the report holds the marks, not the characters');
  lines.push('invisible and direction characters in what the file says: shown as [U+…] marks, counted (a signature dictionary, and a certificate name: s24)');
}
{
  // what was saved after a signature, said as "later signature" only when sure (i2 of the review), else other changes
  const after = (objs) => Buffer.concat([s01, Buffer.from(`\n${objs}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 30 /Root 1 0 R /Prev 0 >>\nstartxref\n0\n%%EOF\n`, 'latin1')]);
  const sig = '20 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <00> >>\nendobj\n';
  const field = '21 0 obj\n<< /FT /Sig /T (Signature2) /V 20 0 R >>\nendobj\n';
  const cases = [
    ['a later signature and its field', sig + field, 'signatures'],
    ['a later signature and a page', sig + '22 0 obj\n<< /Type /Page >>\nendobj\n', 'other'],
    ['a later signature and an object of no known kind', sig + '23 0 obj\n[1 2 3]\nendobj\n', 'other'],
    ['a text field', '24 0 obj\n<< /FT /Tx /V (x) >>\nendobj\n', 'other'],
    ['bytes with no object', '% nothing\n', 'other'],
  ];
  for (const [what, objs, want] of cases) eq((await run(after(objs))).cards.find((c) => c.range.ok).range.added, want, `saved after the signature: ${what}`);
  lines.push(`saved after a signature: "later signature" for ${cases.filter((x) => x[2] === 'signatures').length} case, other changes for ${cases.filter((x) => x[2] === 'other').length}`);
}
{
  // an ECDSA value not written as DER: cannot check, not "does not match" (s03 with its value's first byte 0x30 -> 0x31)
  const t3 = sample('s03-ecdsa-p256.pdf').toString('latin1');
  const cs = t3.indexOf('<', t3.indexOf('/Contents <')) + 1, ce = t3.indexOf('>', cs);
  const v = new Uint8Array(Buffer.from(t3.slice(cs, ce), 'hex'));
  const sv = Buffer.from(D.signedData(v, D.readDer(v).node).signers[0].signature).toString('hex').toUpperCase();
  ok(sv.startsWith('30') && t3.split(sv).length === 2, 's03: its ECDSA value once in the file');
  const c = (await run(Buffer.from(t3.replace(sv, '31' + sv.slice(2)), 'latin1'))).cards[0];
  eq([c.sig.state, c.sig.why, c.doc.state], ['cannot', 'ecdsa-shape', 'same'], 'an ECDSA value not in DER: cannot check, with why');
}
{
  // RSA PKCS #1 v1.5, EMs made here with a raw RSA key, through checkValue with the data (WebCrypto first) and with only
  // the digest (a signature over many bytes): the DigestInfo with NULL matches; the right digest without NULL is
  // "cannot check" (OpenSSL 3.6.2 and WebCrypto do not take it, and the page does not say more than they do); a value
  // with bytes after the digest, one FF of padding, or another digest does not match. Each beside OpenSSL's answer
  // (node:crypto verify) and WebCrypto's.
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }));
  const cert = { key: { kind: 'rsa', bits: 2048 }, spki };
  const alg = { oid: '1.2.840.113549.1.1.11', params: null, buf: new Uint8Array(0) };
  const data = crypto.randomBytes(1000), digest = crypto.createHash('sha256').update(data).digest();
  const NUL = '3031300d060960864801650304020105000420', NO = '302f300b06096086480165030402010420';
  const em = (t, ffs = null) => { const pad = ffs === null ? 256 - t.length - 3 : ffs; return Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(pad, 0xff), Buffer.alloc(256 - t.length - 3 - pad, 0), Buffer.from([0]), t]); };
  const raw = (m) => crypto.privateEncrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING }, m);
  const wk = await subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const other = crypto.createHash('sha256').update('another text').digest();
  const cases = [
    ['DigestInfo with NULL', em(Buffer.concat([Buffer.from(NUL, 'hex'), digest])), 'match', ''],
    ['DigestInfo without NULL', em(Buffer.concat([Buffer.from(NO, 'hex'), digest])), 'cannot', 'digestinfo-no-null'],
    ['bytes after the digest', em(Buffer.concat([Buffer.from(NUL, 'hex'), digest, Buffer.from('junk')])), 'nomatch', ''],
    ['one FF of padding', em(Buffer.concat([Buffer.from(NUL, 'hex'), digest]), 1), 'nomatch', ''],
    ['another digest', em(Buffer.concat([Buffer.from(NUL, 'hex'), other])), 'nomatch', ''],
  ];
  const rows = [];
  for (const [what, m, want, why] of cases) {
    const s = new Uint8Array(raw(m));
    const withData = await E.checkValue(subtle, cert, alg, 'SHA-256', s, { data: new Uint8Array(data) });
    const withDigest = await E.checkValue(subtle, cert, alg, 'SHA-256', s, { digest: new Uint8Array(digest) });
    eq([withData.state, withData.why || ''], [want, why], `RSA ${what}, with the data: ${want}`);
    eq([withDigest.state, withDigest.why || ''], [want, why], `RSA ${what}, with the digest only: ${want}`);
    const openssl = crypto.verify('sha256', data, publicKey, s), web = await subtle.verify('RSASSA-PKCS1-v1_5', wk, s, data);
    eq(openssl === (want === 'match') && web === (want === 'match'), true, `RSA ${what}: OpenSSL and WebCrypto take it only when the page says match`);
    rows.push(`${what}: here ${want}, OpenSSL ${openssl}, WebCrypto ${web}`);
  }
  lines.push(`RSA PKCS #1 v1.5: ${rows.join('; ')}`);
}

// ---------- the rules over every card of every run above ----------
{
  let added = 0, same = 0;
  for (const { c, size } of allCards) {
    if (c.doc.state === 'same' || c.doc.state === 'added') ok(c.range.ok, `a document answer only with a range as asked (${c.range.problem})`);
    if (c.doc.state === 'same') { ok(c.range.end === size, 'unchanged only when the range reaches the end'); same++; }
    if (c.doc.state === 'added') { ok(c.range.end < size, 'changed after only with bytes after'); added++; }
    if (c.sig.state === 'match' && c.range.end !== size) ok(c.doc.state !== 'same', 'a matching value over a range short of the end is never "unchanged"');
    // "later signature added" only when every object saved after it was read and is a signature, its field or
    // cross-reference data
    if (c.range.added === 'signatures') {
      const rv = c.range.revisions, all = [...rv.list, ...(rv.tail ? [rv.tail] : [])];
      ok(rv.listed && !rv.more && !rv.unsorted && all.length && all.every((x) => x.objects && Object.keys(x.kinds).every((k) => ['signature', 'sigfield', 'xref'].includes(k))), 'a later signature only: nothing else saved after it');
    }
  }
  lines.push(`over ${allCards.length} cards: ${same} unchanged and ${added} changed after, each with a range as the standard asks; none unchanged short of the end`);
}

// ---------- the report ----------
{
  const r = await check(sample('s15-timestamp.pdf'));
  const rep = R.report(r, { file: 's15.pdf', version: 'test', date: '2026-12-12' });
  const text = JSON.stringify(rep);
  let bytesFound = 0;
  const walk = (o) => { if (o && typeof o === 'object') { if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer) bytesFound++; else for (const v of Object.values(o)) walk(v); } };
  walk(rep);
  eq(bytesFound, 0, 'report: no byte arrays');
  ok(text.length < 20000, `report: small (${text.length} characters)`);
  ok(!text.includes(T.slice(CS, CS + 64)) && !text.includes(valueHex.slice(0, 64)), 'report: no part of the signature value');
  eq(rep.notChecked.length, 3, 'report: what is not checked');
  eq(rep.file.sha256, crypto.createHash('sha256').update(sample('s15-timestamp.pdf')).digest('hex'), 'report: the SHA-256 of the file');
  eq(rep.signatures.length, 1, 'report: one signature');
  ok(!/valid|verified|trusted|authentic/i.test(text.replace(/"notChecked":\[[^\]]*\]/, '')), 'report: none of the words of a trust verdict');
  lines.push(`report: ${text.length} characters for one signature with a time stamp, no bytes of the file`);
}

// ---------- refusals ----------
{
  eq((await check(Buffer.alloc(0))).error, 'empty', 'empty file');
  eq((await check(Buffer.from('hello, not a pdf'))).error, 'not-pdf', 'not a PDF');
  const r = await check(Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nendobj\n%%EOF\n'));
  eq([r.cards.length, r.looked], [0, 0], 'a PDF with no signature');
  const r2 = await check(Buffer.from('%PDF-1.7\nstream /ByteRange [0 1 2 3] endstream\n%%EOF\n'));
  eq([r2.cards.length, r2.looked], [0, 1], 'a /ByteRange outside any object: looked at, not read');
}

// ---------- progress ----------
{
  const ev = [];
  const b = B.big(12);
  await check(b, { onProgress: (p) => ev.push(p) });
  const scan = ev.filter((e) => e.what === 'scan'), hash = ev.filter((e) => e.what === 'hash');
  ok(scan.length >= 2 && hash.length >= 2, `progress: reading and hashing both counted (${scan.length}, ${hash.length})`);
  for (const list of [scan, hash]) { for (let i = 1; i < list.length; i++) ok(list[i].done >= list[i - 1].done, 'progress never goes back'); eq(list[list.length - 1].done, list[list.length - 1].total, 'progress reaches its total'); }
  eq(scan[0].total, b.length, 'progress: reading counts the bytes of the file');
}

// ---------- time in step with the size of the file ----------
// (PDF_SIG_QUICK=1: left out, for research/pdf-signature-check/mutate.mjs, whose broken copies are judged by the answers)
if (!process.env.PDF_SIG_QUICK) {
  await linear(ok, { name: 'pdf-sig: one signature over the whole file', make: (mib) => { const b = new Blob([B.big(mib)]); return () => E.checkPdf(b); }, sizes: [4, 12], ratio: 5 });
  lines.push('time: in step with the size (4 and 12 MiB)');
}

if (process.env.PDF_SIG_TABLE) fs.writeFileSync(process.env.PDF_SIG_TABLE, hostileRows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n');
for (const l of lines) console.log(l);
console.log(`pdf-sig: ${n} checks passed`);
