// Just enough BER/DER (ITU-T X.690) to take the signed content out of a CMS SignedData
// (RFC 5652 section 5) for S/MIME "opaque signed" mail. Signatures are not checked.

const OID_SIGNED = '1.2.840.113549.1.7.2';
const OID_ENVELOPED = '1.2.840.113549.1.7.3';
const OID_AUTH_ENVELOPED = '1.2.840.113549.1.9.16.1.23';

/** Read one element at `o`. Returns { tag, cls, constructed, start, end, next } or null. */
function element(b, o, limit) {
  if (o + 2 > limit) return null;
  const id = b[o];
  let tag = id & 31;
  let p = o + 1;
  if (tag === 31) { tag = 0; for (let k = 0; k < 4 && p < limit; k++) { const x = b[p++]; tag = (tag << 7) | (x & 127); if (!(x & 128)) break; } }
  if (p >= limit) return null;
  let len = b[p++];
  let indefinite = false;
  if (len === 0x80) indefinite = true;
  else if (len & 0x80) {
    const n = len & 0x7f;
    if (n > 4 || p + n > limit) return null;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[p++];
  }
  const constructed = !!(id & 0x20);
  if (indefinite) {
    if (!constructed) return null;
    // children until the end-of-contents marker 00 00
    let q = p;
    let guard = 0;
    while (q + 2 <= limit && !(b[q] === 0 && b[q + 1] === 0)) {
      const c = element(b, q, limit);
      if (!c || ++guard > 100000) return null;
      q = c.next;
    }
    if (q + 2 > limit) return null;
    return { tag, cls: id >> 6, constructed, start: p, end: q, next: q + 2 };
  }
  if (p + len > limit) return null;
  return { tag, cls: id >> 6, constructed, start: p, end: p + len, next: p + len };
}

function children(b, el) {
  const out = [];
  for (let o = el.start; o < el.end;) {
    const c = element(b, o, el.end);
    if (!c) break;
    out.push(c);
    o = c.next;
    if (out.length > 10000) break;
  }
  return out;
}

function oid(b, el) {
  const v = b.subarray(el.start, el.end);
  if (!v.length) return '';
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let x = 0;
  for (let i = 1; i < v.length; i++) { x = x * 128 + (v[i] & 127); if (!(v[i] & 128)) { parts.push(x); x = 0; } }
  return parts.join('.');
}

/** The bytes of an OCTET STRING, joining the pieces of a constructed one. */
function octets(b, el, depth = 0) {
  if (!el.constructed) return [b.subarray(el.start, el.end)];
  if (depth > 20) return [];
  const out = [];
  for (const c of children(b, el)) out.push(...octets(b, c, depth + 1));
  return out;
}

/**
 * The kind of a CMS ContentInfo and, for SignedData with encapsulated content, that content.
 * Returns { kind: 'signed' | 'enveloped' | 'other', content: Uint8Array | null } or null when it is not CMS.
 */
export function cmsContent(bytes) {
  try {
    const top = element(bytes, 0, bytes.length);
    if (!top || top.tag !== 16) return null;
    const ci = children(bytes, top);
    if (ci.length < 1 || ci[0].tag !== 6) return null;
    const type = oid(bytes, ci[0]);
    if (type === OID_ENVELOPED || type === OID_AUTH_ENVELOPED) return { kind: 'enveloped', content: null };
    if (type !== OID_SIGNED) return { kind: 'other', content: null };
    const explicit = ci[1];
    if (!explicit) return { kind: 'signed', content: null };
    const sd = children(bytes, explicit)[0];
    if (!sd || sd.tag !== 16) return { kind: 'signed', content: null };
    const f = children(bytes, sd); // version, digestAlgorithms, encapContentInfo, ...
    const eci = f[2];
    if (!eci || eci.tag !== 16) return { kind: 'signed', content: null };
    const e = children(bytes, eci);
    if (!e[1]) return { kind: 'signed', content: null }; // detached signature
    const os = children(bytes, e[1])[0];
    if (!os) return { kind: 'signed', content: null };
    const pieces = octets(bytes, os);
    let n = 0;
    for (const p of pieces) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of pieces) { out.set(p, o); o += p.length; }
    return { kind: 'signed', content: out };
  } catch {
    return null;
  }
}
