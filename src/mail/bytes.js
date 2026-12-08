// Small byte helpers shared by the mail readers. No dependencies.

export const enc = new TextEncoder();

/** Latin-1 view of bytes: one char per byte, so offsets stay the same. */
export function latin1(b, start = 0, end = b.length) {
  let s = '';
  for (let i = start; i < end; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(end, i + 8192)));
  return s;
}

/** Bytes of a string whose chars are all below 256 (the reverse of latin1). Other chars are taken modulo 256. */
export function fromLatin1(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Index of `needle` (Uint8Array) in `hay` from `from`, or -1. */
export function indexOfBytes(hay, needle, from = 0) {
  const n = needle.length;
  if (n === 0) return from;
  if (n >= 4) return horspool(hay, needle, from);
  const first = needle[0];
  for (let i = hay.indexOf(first, from); i !== -1 && i + n <= hay.length; i = hay.indexOf(first, i + 1)) {
    let k = 1;
    while (k < n && hay[i + k] === needle[k]) k++;
    if (k === n) return i;
  }
  return -1;
}

// Boyer-Moore-Horspool: skips ahead by the shift of the byte under the needle's last position
const shiftCache = new WeakMap();
function horspool(hay, needle, from) {
  const n = needle.length;
  let shift = shiftCache.get(needle);
  if (!shift) {
    shift = new Int32Array(256).fill(n);
    for (let i = 0; i < n - 1; i++) shift[needle[i]] = n - 1 - i;
    shiftCache.set(needle, shift);
  }
  const last = needle[n - 1];
  for (let i = from; i + n <= hay.length;) {
    const c = hay[i + n - 1];
    if (c === last) {
      let k = n - 2;
      while (k >= 0 && hay[i + k] === needle[k]) k--;
      if (k < 0) return i;
    }
    i += shift[c];
  }
  return -1;
}

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const B64 = new Int16Array(256).fill(-1);
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => { B64[c.charCodeAt(0)] = i; });
B64[45] = 62; B64[95] = 63; // also accept the URL-safe alphabet

/**
 * Lenient base64: characters outside the alphabet are skipped, decoding stops at the first '=',
 * and a dangling group of 2 or 3 characters still yields its bytes.
 */
export function decodeBase64(b, start = 0, end = b.length) {
  const out = new Uint8Array(Math.floor(((end - start) * 3) / 4) + 3);
  let o = 0, acc = 0, n = 0;
  for (let i = start; i < end; i++) {
    const c = b[i];
    if (c === 61) break;
    const v = B64[c];
    if (v < 0) continue;
    acc = (acc << 6) | v;
    if (++n === 4) {
      out[o++] = (acc >> 16) & 255; out[o++] = (acc >> 8) & 255; out[o++] = acc & 255;
      acc = 0; n = 0;
    }
  }
  if (n === 2) out[o++] = (acc >> 4) & 255;
  else if (n === 3) { out[o++] = (acc >> 10) & 255; out[o++] = (acc >> 2) & 255; }
  return out.subarray(0, o);
}

function hexVal(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

/**
 * Quoted-printable body decoding (RFC 2045 section 6.7): soft line breaks are removed,
 * "=XX" becomes a byte, white space at the end of a line is dropped, a broken "=" stays as it is.
 * Line ends are kept as they are in the input.
 */
export function decodeQuotedPrintable(b, start = 0, end = b.length) {
  const out = new Uint8Array(end - start);
  let o = 0;
  let i = start;
  while (i < end) {
    // one line at a time, without its line end
    let le = b.indexOf(10, i);
    if (le === -1 || le >= end) le = end;
    let lineEnd = le;
    if (lineEnd > i && b[lineEnd - 1] === 13) lineEnd--;
    let content = lineEnd;
    while (content > i && (b[content - 1] === 32 || b[content - 1] === 9)) content--;
    let soft = false;
    for (let k = i; k < content; k++) {
      const c = b[k];
      if (c === 61) {
        if (k === content - 1) { soft = true; break; }
        const h = hexVal(b[k + 1]), l = k + 2 < content ? hexVal(b[k + 2]) : -1;
        if (h >= 0 && l >= 0) { out[o++] = (h << 4) | l; k += 2; continue; }
      }
      out[o++] = c;
    }
    if (!soft) for (let k = lineEnd; k < le + (le < end ? 1 : 0); k++) out[o++] = b[k];
    i = le + 1;
  }
  return out.subarray(0, o);
}

/** "Q" encoding of RFC 2047 section 4.2: like quoted-printable, but "_" is a space and there are no line breaks. */
export function decodeQ(s) {
  const out = new Uint8Array(s.length);
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 95) { out[o++] = 32; continue; }
    if (c === 61 && i + 2 < s.length) {
      const h = hexVal(s.charCodeAt(i + 1)), l = hexVal(s.charCodeAt(i + 2));
      if (h >= 0 && l >= 0) { out[o++] = (h << 4) | l; i += 2; continue; }
    }
    out[o++] = c & 0xff;
  }
  return out.subarray(0, o);
}

/** Percent decoding for RFC 2231 extended values; broken escapes stay as they are. */
export function decodePercent(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 37 && i + 2 < s.length) {
      const h = hexVal(s.charCodeAt(i + 1)), l = hexVal(s.charCodeAt(i + 2));
      if (h >= 0 && l >= 0) { out.push((h << 4) | l); i += 2; continue; }
    }
    if (c < 128) out.push(c);
    else for (const x of enc.encode(s[i])) out.push(x);
  }
  return Uint8Array.from(out);
}

/** Classic uuencode body ("begin 644 name" ... "end"). Returns null if there is no begin line. */
export function decodeUu(b) {
  const s = latin1(b);
  // ([ \t]+[^\r\n]* before: the same lines, but the two parts could share a run of spaces in every way, time in its square)
  const m = /^begin[ \t]+[0-7]{3,4}[ \t][^\r\n]*\r?\n/m.exec(s);
  if (!m) return null;
  const out = [];
  let i = m.index + m[0].length;
  while (i < s.length) {
    let e = s.indexOf('\n', i);
    if (e === -1) e = s.length;
    let line = s.slice(i, e).replace(/\r$/, '');
    i = e + 1;
    if (/^end\s*$/.test(line)) break;
    if (!line.length) continue;
    const n = (line.charCodeAt(0) - 32) & 63;
    if (n === 0) continue;
    const v = (k) => (k < line.length ? (line.charCodeAt(k) - 32) & 63 : 0);
    let got = 0;
    for (let k = 1; got < n; k += 4) {
      const a = v(k), bb = v(k + 1), c = v(k + 2), d = v(k + 3);
      const bytes = [(a << 2) | (bb >> 4), ((bb & 15) << 4) | (c >> 2), ((c & 3) << 6) | d];
      for (const x of bytes) if (got < n) { out.push(x & 255); got++; }
    }
  }
  return Uint8Array.from(out);
}

export const u16 = (b, o) => b[o] | (b[o + 1] << 8);
export const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
