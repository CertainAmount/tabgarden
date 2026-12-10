// Property lists, the two forms a .webarchive is written in: binary ("bplist00") and XML. No dependencies; the same
// code runs in browsers and in Node (tests/webarchive.mjs).
//
// Apple publishes no specification of the binary form. What is read here is the layout written down in the comments of
// CFBinaryPList.c (Core Foundation, published as open source) and seen in files made on this site's test Mac by plutil
// and WebKit; tests/webarchive.mjs checks every value against Python's plistlib reading the same files.
//   header "bplist00"; objects; an offset table; a 32-byte trailer: 6 unused bytes, offset int size, object ref size,
//   object count, top object, offset table start (the last three 8-byte big-endian numbers)
//   an object starts with a marker byte: high 4 bits the kind, low 4 bits a count (15: an int object follows with it)
//     0x00 null, 0x08 false, 0x09 true, 0x1n int of 2^n bytes, 0x2n real of 2^n bytes, 0x33 date (8-byte real, seconds
//     from 2001-01-01 UTC), 0x4n data, 0x5n ASCII string, 0x6n UTF-16BE string (count in 16-bit units), 0x8n UID of
//     n+1 bytes, 0xAn array, 0xCn set, 0xDn dictionary (n key refs, then n value refs)
// Values: dictionaries as Map (keys as written, nothing inherited), arrays and sets as arrays, data as Uint8Array views of
// the input (not copied), integers as numbers or as BigInt beyond 2^53, dates as { date: ISO text }, UIDs as { uid: n }.
//
// A file decides how many objects it has, where they are and which refer to which, so none of that is trusted: every
// offset is checked against the input, the object count against the input length, an object is decoded once (shared
// references get the same value, so a file of a few kilobytes cannot expand into billions of values), a reference
// back to an object still being decoded (a loop) is an error, and nesting stops at LIMITS.depth.

export const LIMITS = { objects: 4_000_000, depth: 64, xmlTokens: 4_000_000 };

export class PlistError extends Error {
  constructor(code, why, detail = {}) { super(why || code); this.code = code; this.detail = detail; } // detail: { limit, max } of a limit
}

const MAGIC = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74, 0x30]; // "bplist0" (the last byte is the minor version, 0 here)

/** 'binary' | 'xml' | null, from the first bytes. */
export function plistKind(b) {
  if (b.length >= 8 && MAGIC.every((x, i) => b[i] === x) && b[7] === 0x30) return 'binary';
  // XML: an optional byte order mark and white space, then <?xml or <!DOCTYPE plist or <plist
  let i = 0;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length && i < 4096 && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
  const head = String.fromCharCode(...b.subarray(i, i + 512)).toLowerCase();
  return (head.startsWith('<?xml') || head.startsWith('<!doctype') || head.startsWith('<plist')) && head.includes('<plist') ? 'xml' : null;
}

/** Read a property list of either form. Throws PlistError. */
export function readPlist(b, limits = {}) {
  const k = plistKind(b);
  if (k === 'binary') return readBinary(b, limits);
  if (k === 'xml') return readXml(b, limits);
  throw new PlistError('not-plist', 'not a property list');
}

// ---------- binary ----------

function uintBE(b, o, n) { // n bytes, n <= 8; beyond 2^53 a BigInt
  if (n <= 6) { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; }
  let v = 0n;
  for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(b[o + i]);
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
}

export function readBinary(b, limits = {}) {
  const L = { ...LIMITS, ...limits };
  if (b.length < 8 + 32) throw new PlistError('damaged', 'too short for a binary property list');
  const t = b.length - 32;
  const offSize = b[t + 6], refSize = b[t + 7];
  const count = uintBE(b, t + 8, 8), top = uintBE(b, t + 16, 8), tableAt = uintBE(b, t + 24, 8);
  if (![1, 2, 4, 8].includes(offSize) || ![1, 2, 4, 8].includes(refSize)) throw new PlistError('damaged', 'trailer sizes');
  if (typeof count !== 'number' || typeof top !== 'number' || typeof tableAt !== 'number') throw new PlistError('damaged', 'trailer numbers');
  if (count < 1 || count > L.objects || top >= count) throw new PlistError(count > L.objects ? 'limit' : 'damaged', 'object count', count > L.objects ? { limit: 'objects', max: L.objects } : {});
  if (tableAt < 8 || tableAt + count * offSize > t) throw new PlistError('damaged', 'offset table outside the file');
  const offset = (i) => {
    const o = uintBE(b, tableAt + i * offSize, offSize);
    if (typeof o !== 'number' || o < 8 || o >= tableAt) throw new PlistError('damaged', 'object offset outside the file');
    return o;
  };
  const done = new Map(); // object number -> decoded value
  const busy = new Set(); // objects being decoded (a reference to one of them is a loop)
  const need = (o, n) => { if (o + n > tableAt || n < 0) throw new PlistError('damaged', 'object runs past the objects'); };
  // the count after a marker: its low 4 bits, or an int object that follows
  const lengthAt = (o, low) => {
    if (low !== 15) return { n: low, at: o + 1 };
    need(o + 1, 1);
    const m = b[o + 1];
    if ((m & 0xf0) !== 0x10 || (m & 15) > 3) throw new PlistError('damaged', 'bad length');
    const w = 1 << (m & 15);
    need(o + 2, w);
    const n = uintBE(b, o + 2, w);
    if (typeof n !== 'number') throw new PlistError('damaged', 'bad length');
    return { n, at: o + 2 + w };
  };
  const refAt = (o) => {
    const r = uintBE(b, o, refSize);
    if (typeof r !== 'number' || r >= count) throw new PlistError('damaged', 'reference outside the object table');
    return r;
  };
  const value = (i, depth) => {
    if (done.has(i)) return done.get(i);
    if (busy.has(i)) throw new PlistError('loop', 'an object contains itself');
    if (depth > L.depth) throw new PlistError('limit', 'nested too deep', { limit: 'depth', max: L.depth });
    const o = offset(i);
    const m = b[o], hi = m >> 4, low = m & 15;
    let v;
    switch (hi) {
      case 0x0:
        if (m === 0x00) v = null; else if (m === 0x08) v = false; else if (m === 0x09) v = true;
        else throw new PlistError('damaged', 'unknown marker ' + m.toString(16));
        break;
      case 0x1: {
        if (low > 4) throw new PlistError('damaged', 'int size');
        const w = 1 << low;
        need(o + 1, w);
        if (w === 16) { // 128-bit: kept when it fits in 64 bits signed (that is what CFBinaryPList writes)
          const hiPart = uintBE(b, o + 1, 8), loPart = uintBE(b, o + 9, 8);
          v = BigInt.asIntN(128, (BigInt(hiPart) << 64n) | BigInt(loPart));
          if (v >= -(2n ** 53n) && v <= 2n ** 53n) v = Number(v);
        } else if (w === 8) { // 8-byte ints are signed
          const u = BigInt.asIntN(64, BigInt(uintBE(b, o + 1, 8)));
          v = u >= -(2n ** 53n) && u <= 2n ** 53n ? Number(u) : u;
        } else v = uintBE(b, o + 1, w);
        break;
      }
      case 0x2: {
        if (low !== 2 && low !== 3) throw new PlistError('damaged', 'real size');
        const w = 1 << low;
        need(o + 1, w);
        const dv = new DataView(b.buffer, b.byteOffset + o + 1, w);
        v = w === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
        break;
      }
      case 0x3: {
        if (m !== 0x33) throw new PlistError('damaged', 'date marker');
        need(o + 1, 8);
        const s = new DataView(b.buffer, b.byteOffset + o + 1, 8).getFloat64(0);
        const ms = Date.UTC(2001, 0, 1) + s * 1000;
        v = { date: Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null, seconds: s };
        break;
      }
      case 0x4: {
        const { n, at } = lengthAt(o, low);
        need(at, n);
        v = b.subarray(at, at + n);
        break;
      }
      case 0x5: {
        const { n, at } = lengthAt(o, low);
        need(at, n);
        // ASCII by the format; bytes over 127 are read as Latin-1 rather than refused
        const parts = [];
        for (let k = 0; k < n; k += 8192) parts.push(String.fromCharCode.apply(null, b.subarray(at + k, at + Math.min(n, k + 8192))));
        v = parts.join('');
        break;
      }
      case 0x6: {
        const { n, at } = lengthAt(o, low);
        need(at, n * 2);
        const parts = [];
        for (let k = 0; k < n; k += 8192) {
          const e = Math.min(n, k + 8192), codes = new Array(e - k);
          for (let j = k; j < e; j++) codes[j - k] = (b[at + 2 * j] << 8) | b[at + 2 * j + 1];
          parts.push(String.fromCharCode.apply(null, codes));
        }
        v = parts.join('');
        break;
      }
      case 0x8: {
        need(o + 1, low + 1);
        v = { uid: uintBE(b, o + 1, Math.min(low + 1, 8)) };
        break;
      }
      case 0xa: case 0xc: case 0xd: {
        const { n, at } = lengthAt(o, low);
        const refs = hi === 0xd ? n * 2 : n;
        need(at, refs * refSize);
        busy.add(i);
        if (hi === 0xd) {
          v = new Map();
          for (let k = 0; k < n; k++) {
            const key = value(refAt(at + k * refSize), depth + 1);
            const val = value(refAt(at + (n + k) * refSize), depth + 1);
            const ks = typeof key === 'string' ? key : String(key);
            if (!v.has(ks)) v.set(ks, val); // a key written twice: the first wins (what plistlib does is the last; the files seen have none)
          }
        } else {
          v = new Array(n);
          for (let k = 0; k < n; k++) v[k] = value(refAt(at + k * refSize), depth + 1);
        }
        busy.delete(i);
        break;
      }
      default:
        throw new PlistError('damaged', 'unknown marker ' + m.toString(16));
    }
    done.set(i, v);
    if (L.onObjects && done.size % 100000 === 0) L.onObjects(done.size);
    return v;
  };
  return value(top, 0);
}

// ---------- XML ----------
// The XML form (Apple's PropertyList-1.0 DTD): plist > one of dict (key, value pairs), array, string, data (base64),
// integer, real, date (ISO 8601), true, false. Read with one pass over the tags; character references decoded.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(s) {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] !== '#') return ENT[e];
    const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? '�' : String.fromCodePoint(c);
  });
}
function base64Bytes(s) {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const n = Math.floor(clean.length * 3 / 4);
  const out = new Uint8Array(n);
  const T = new Int16Array(128).fill(-1);
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 64; i++) T[A.charCodeAt(i)] = i;
  let o = 0, acc = 0, bits = 0;
  for (let i = 0; i < clean.length; i++) {
    acc = (acc << 6) | T[clean.charCodeAt(i)]; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
    acc &= (1 << bits) - 1;
  }
  return out.subarray(0, o);
}

export function readXml(b, limits = {}) {
  const L = { ...LIMITS, ...limits };
  let s = new TextDecoder('utf-8').decode(b);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  // tokens: tags and the text between them, comments, processing instructions and the doctype skipped
  let i = 0, tokens = 0;
  const n = s.length;
  const next = () => { // { tag, close, empty } or { text }
    if (++tokens > L.xmlTokens) throw new PlistError('limit', 'too many XML tokens', { limit: 'xmlTokens', max: L.xmlTokens });
    for (;;) {
      if (i >= n) return null;
      if (s[i] !== '<') { const e = s.indexOf('<', i); const t = s.slice(i, e === -1 ? n : e); i = e === -1 ? n : e; return { text: t }; }
      if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); i = e === -1 ? n : e + 3; continue; }
      if (s.startsWith('<![CDATA[', i)) { const e = s.indexOf(']]>', i + 9); const t = s.slice(i + 9, e === -1 ? n : e); i = e === -1 ? n : e + 3; return { text: t, cdata: true }; }
      if (s[i + 1] === '?' || s[i + 1] === '!') { const e = s.indexOf('>', i); i = e === -1 ? n : e + 1; continue; }
      const e = s.indexOf('>', i);
      if (e === -1) throw new PlistError('damaged', 'unclosed tag');
      let body = s.slice(i + 1, e).trim();
      i = e + 1;
      const close = body[0] === '/', empty = body.endsWith('/');
      if (close) body = body.slice(1); if (empty) body = body.slice(0, -1);
      return { tag: body.split(/[\s]/)[0], close, empty };
    }
  };
  // a value whose start tag has been read: its text up to the end tag
  const textUntil = (name) => {
    const parts = [];
    for (;;) {
      const t = next();
      if (!t) throw new PlistError('damaged', 'unclosed ' + name);
      if (t.text != null) { parts.push(t.cdata ? t.text : xmlText(t.text)); continue; }
      if (t.close && t.tag === name) return parts.join('');
      throw new PlistError('damaged', 'markup inside ' + name);
    }
  };
  const value = (t, depth) => {
    if (depth > L.depth) throw new PlistError('limit', 'nested too deep', { limit: 'depth', max: L.depth });
    const name = t.tag;
    if (t.empty) {
      if (name === 'true') return true; if (name === 'false') return false;
      if (name === 'dict') return new Map(); if (name === 'array') return [];
      if (name === 'string' || name === 'key') return ''; if (name === 'data') return new Uint8Array(0);
      throw new PlistError('damaged', 'empty ' + name);
    }
    if (name === 'true' || name === 'false') { textUntil(name); return name === 'true'; }
    if (name === 'string') return textUntil(name);
    if (name === 'data') return base64Bytes(textUntil(name));
    if (name === 'integer') {
      const x = textUntil(name).trim();
      if (!/^[+-]?(\d+|0x[0-9a-f]+)$/i.test(x)) throw new PlistError('damaged', 'bad integer');
      const big = BigInt(x.replace(/^\+/, '').replace(/^(-?)0x/i, (m0, sg) => sg + '0x'));
      return big >= -(2n ** 53n) && big <= 2n ** 53n ? Number(big) : big;
    }
    if (name === 'real') return Number(textUntil(name).trim());
    if (name === 'date') { const x = textUntil(name).trim(); const ms = Date.parse(x); return { date: Number.isNaN(ms) ? null : new Date(ms).toISOString() }; }
    if (name === 'array' || name === 'dict') {
      const out = name === 'array' ? [] : new Map();
      let key = null;
      for (;;) {
        const c = next();
        if (!c) throw new PlistError('damaged', 'unclosed ' + name);
        if (c.text != null) { if (c.text.trim()) throw new PlistError('damaged', 'text inside ' + name); continue; }
        if (c.close) { if (c.tag !== name) throw new PlistError('damaged', 'mismatched ' + c.tag); if (key !== null) throw new PlistError('damaged', 'key without a value'); return out; }
        if (name === 'dict' && key === null) {
          if (c.tag !== 'key') throw new PlistError('damaged', 'value without a key');
          key = c.empty ? '' : textUntil('key');
          continue;
        }
        const v = value(c, depth + 1);
        if (name === 'array') out.push(v);
        else { if (!out.has(key)) out.set(key, v); key = null; }
      }
    }
    throw new PlistError('damaged', 'unknown element ' + name);
  };
  for (;;) {
    const t = next();
    if (!t) throw new PlistError('damaged', 'no plist element');
    if (t.text != null) continue;
    if (t.tag === 'plist' && !t.close) {
      for (;;) {
        const c = next();
        if (!c) throw new PlistError('damaged', 'empty plist');
        if (c.text != null) continue;
        return value(c, 0);
      }
    }
    throw new PlistError('damaged', 'not a plist element');
  }
}
