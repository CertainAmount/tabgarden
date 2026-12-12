// PDF Signature Check: the limits of src/pdf-sig.js and the report the page saves (JSON, the values the page shows and
// nothing else), in a small file of their own so the page can say them without loading the engine.
const MiB = 1048576;
// set, not measured unless said: research/pdf-signature-check/limits.csv
export const LIMITS = Object.freeze({
  file: 2048 * MiB, // one file
  hashed: 8192 * MiB, // bytes hashed for all signatures of a file together
  signatures: 100, // signatures read in one file
  places: 10000, // places that look like a signature (a /ByteRange name) looked at
  contents: 2 * MiB + 2, // the bytes a signature value takes in the file (hexadecimal, with < and >): 1 MiB of value
  after: 64 * MiB, // bytes after a signed range read for the list of objects added
  objects: 100000, // objects listed after the signed ranges
  eofs: 100000, // end-of-file markers counted
  whole: 64 * MiB, // signed bytes held in memory for a signature that has no signed attributes (all but RSA PKCS #1 v1.5)
  sorted: 16 * MiB, // bytes read to sort the objects after a signed range by kind, on top of twice the bytes after it
  refs: 1000, // indirect objects looked up for the /Reference entries of all signature dictionaries together
});

// the parts of a reading that leave something out, as sentences for the report (the page says the same in its own words)
export function leftOut(res) {
  const out = [];
  if (res.over) out.push(`${res.over} more places that may be signatures were not read: reading stops at ${LIMITS.signatures} signatures or ${LIMITS.places} places that look like one.`);
  if (res.looked) out.push(`${res.looked} places look like a signature (the name /ByteRange) but were not read as one: ${Object.entries(res.whyLooked || {}).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
  if (res.eofsCut) out.push(`Only the first ${LIMITS.eofs} end-of-file markers were kept.`);
  if (res.refsCut) out.push(`${res.refsCut} references of /Reference entries were not followed: at most ${LIMITS.refs} are looked up in one file.`);
  for (const [i, c] of res.cards.entries()) {
    const r = c.range && c.range.revisions;
    if (r && r.listed === false && c.range.after) out.push(`Signature ${i + 1}: what was saved after it is not listed.`);
    if (r && r.more) out.push(`Signature ${i + 1}: ${r.more} more objects after it were not listed.`);
    if (r && r.unsorted) out.push(`Signature ${i + 1}: ${r.unsorted} objects after it were not sorted by kind.`);
  }
  return out;
}

// ---------- the report (the page saves it as JSON; the values shown on the page, nothing else) ----------
export function report(res, { file, version, date }) {
  const missing = leftOut(res);
  return {
    tool: 'PDF Signature Check', version, read: date, file: { name: file, bytes: res.size, sha256: res.sha256 },
    notChecked: ['whether to trust the signer or any certificate', 'whether a certificate was revoked', 'what the signature means in law'],
    // what the reading left out: a report with any of it is not the whole file
    complete: missing.length === 0, notTheWholeFile: missing,
    reading: { signatureDictionaries: res.cards.length, looked: res.looked || 0, whyLooked: res.whyLooked || {}, over: res.over || 0, endOfFileMarkers: res.eofs, endOfFileMarkersCut: !!res.eofsCut, certifications: res.certifications || 0, refsCut: res.refsCut || 0 },
    signatures: res.cards.map((c, i) => ({
      number: i + 1, kind: c.kind, subFilter: c.subFilter,
      byteRange: c.range.values, byteRangeProblem: c.range.ok ? null : c.range.problem || null, byteRangeDetail: c.range.ok ? null : c.range.info || null, coversWholeFile: c.range.ok ? c.range.end === res.size : null,
      bytesAfter: c.range.ok ? c.range.after : null, revisionsAfter: c.range.ok && c.range.revisions ? c.range.revisions.count : null,
      savedAfter: c.range.ok && c.range.revisions ? { revisions: c.range.revisions.list, afterLastMarker: c.range.revisions.tail, listed: c.range.revisions.listed, notListed: c.range.revisions.more, notSorted: c.range.revisions.unsorted || 0, only: c.range.added || null } : null,
      document: { state: c.doc.state, reason: c.doc.why || null, detail: Object.keys(c.doc.info || {}).length ? c.doc.info : null, digest: c.doc.digest || null, stored: c.doc.stored || null, computed: c.doc.computed || null },
      signatureValue: { state: c.sig.state, reason: c.sig.why || null, detail: Object.keys(c.sig.info || {}).length ? c.sig.info : null, algorithm: c.sig.alg || null, hash: c.sig.hash || null },
      certificateSays: c.signer || null, selfSigned: c.selfSigned || null,
      chain: c.chain ? { included: c.chain.included, linked: c.chain.linked, end: c.chain.end, endName: c.chain.endName } : null,
      times: c.times || null, revocationDataInside: c.revocation || null, docMdpP: c.docmdp ? c.docmdp.p : null,
      dictionarySays: c.dict, weak: c.weak, notes: c.notes,
    })),
  };
}
