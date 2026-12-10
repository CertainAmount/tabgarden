// Reads an AT Protocol repository export: a CAR v1 file (IPLD CARv1) holding a signed commit, the Merkle search tree
// (MST) of the repository and the records, each block encoded in DRISL CBOR (the DAG-CBOR subset of the AT Protocol
// data model). Written from the public specifications only: atproto.com/specs/repository, /specs/data-model,
// /specs/record-key, /specs/tid and ipld.io/specs/transport/car/carv1 (and /carv2 for its first 11 bytes).
// No DOM and no network: the page runs it in a worker (src/car-worker.js) and the Node tests import it directly.
//
// What it checks and what it does not:
// - every block it uses (the commit, tree nodes, records) is hashed with SHA-256 and compared with its CID; a block
//   that does not match is not used and is counted
// - the tree's keys must come in order and a node may not be reached twice (a loop or a shared node is cut there)
// - the commit's signature is NOT checked: that needs the account's public key, which is not in the file
// - pictures and videos (blobs) are not in an export; records only name them (CID, type, size)
//
// Limits keep a hostile or broken file from taking the tab down: the file size, the number of records, how deep the
// tree and a CBOR value may nest, and how large one block may be. Lengths are always compared with the bytes that are
// left before anything is allocated.

export const LIMITS = {
  bytes: 1024 * 1048576, // 1 GiB
  records: 3000000,
  treeDepth: 140, // a key's depth is at most 128 (256 bits counted in pairs); a few more for empty intermediate nodes
  cborDepth: 64,
  block: 8 * 1048576, // one block (record or tree node)
  header: 1048576, // the CAR header block
};

export class CarError extends Error {
  constructor(code, extra = {}) { super(code); this.code = code; Object.assign(this, extra); }
}

// ---------- SHA-256 (FIPS 180-4), on a range of a byte array ----------
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
const W = new Int32Array(64), H = new Int32Array(8), TAIL = new Uint8Array(128);
function compress(b, o) {
  for (let i = 0; i < 16; i++, o += 4) W[i] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15], y = W[i - 2];
    W[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 16] | 0;
  }
  let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  for (let i = 0; i < 64; i++) {
    const t1 = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + W[i] | 0;
    const t2 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c)) | 0;
    h = g; g = f; f = e; e = d + t1 | 0; d = c; c = bb; bb = a; a = t1 + t2 | 0;
  }
  H[0] = H[0] + a | 0; H[1] = H[1] + bb | 0; H[2] = H[2] + c | 0; H[3] = H[3] + d | 0; H[4] = H[4] + e | 0; H[5] = H[5] + f | 0; H[6] = H[6] + g | 0; H[7] = H[7] + h | 0;
}
export function sha256(bytes, start = 0, end = bytes.length) {
  H.set([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const n = end - start, full = start + (n & ~63);
  for (let o = start; o < full; o += 64) compress(bytes, o);
  const rest = end - full;
  TAIL.fill(0); TAIL.set(bytes.subarray(full, end)); TAIL[rest] = 0x80;
  const len = rest < 56 ? 64 : 128, bits = n * 8;
  TAIL[len - 4] = (bits >>> 24) & 255; TAIL[len - 3] = (bits >>> 16) & 255; TAIL[len - 2] = (bits >>> 8) & 255; TAIL[len - 1] = bits & 255;
  const hi = Math.floor(n / 0x20000000); // bits above 32
  TAIL[len - 8] = (hi >>> 24) & 255; TAIL[len - 7] = (hi >>> 16) & 255; TAIL[len - 6] = (hi >>> 8) & 255; TAIL[len - 5] = hi & 255;
  compress(TAIL, 0); if (len === 128) compress(TAIL, 64);
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = (H[i] >>> 16) & 255; out[4 * i + 2] = (H[i] >>> 8) & 255; out[4 * i + 3] = H[i] & 255; }
  return out;
}

// ---------- varint (unsigned LEB128), at most 8 bytes and 2^53 - 1 ----------
// returns [value, next position], or null when the bytes run out or the number is too long
export function varint(b, p, end) {
  let v = 0, mul = 1;
  for (let i = 0; i < 8; i++) {
    if (p >= end) return null;
    const x = b[p++];
    v += (x & 0x7f) * mul;
    if (!(x & 0x80)) return v > Number.MAX_SAFE_INTEGER ? null : [v, p];
    mul *= 128;
  }
  return null;
}

// ---------- CIDs ----------
// A CID from bytes [p, end): { version, codec, hash, digest: [start, end) in b, length } or null.
// CIDv0 is 0x12 0x20 + 32 bytes (sha-256, dag-pb).
export function readCid(b, p, end) {
  const s = p;
  if (end - p >= 34 && b[p] === 0x12 && b[p + 1] === 0x20) return { version: 0, codec: 0x70, hash: 0x12, digest: [p + 2, p + 34], length: 34 };
  const ver = varint(b, p, end); if (!ver || ver[0] !== 1) return null;
  const codec = varint(b, ver[1], end); if (!codec) return null;
  const hash = varint(b, codec[1], end); if (!hash) return null;
  const len = varint(b, hash[1], end); if (!len) return null;
  const d = len[1]; if (len[0] > end - d) return null;
  return { version: 1, codec: codec[0], hash: hash[0], digest: [d, d + len[0]], length: d + len[0] - s };
}
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
// RFC 4648 base32, lower case, no padding, with the multibase prefix "b" (CIDv1 text form)
export function base32(bytes) {
  let out = 'b', bits = 0, v = 0;
  for (let i = 0; i < bytes.length; i++) {
    v = (v << 8) | bytes[i]; bits += 8;
    while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; }
    v &= (1 << bits) - 1;
  }
  if (bits) out += B32[(v << (5 - bits)) & 31];
  return out;
}
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) { // CIDv0 text form (base58btc, no prefix)
  const digits = [0];
  for (const x of bytes) { let c = x; for (let j = 0; j < digits.length; j++) { c += digits[j] << 8; digits[j] = c % 58; c = (c / 58) | 0; } while (c) { digits.push(c % 58); c = (c / 58) | 0; } }
  let s = ''; for (const x of bytes) { if (x) break; s += '1'; }
  for (let i = digits.length - 1; i >= 0; i--) s += B58[digits[i]];
  return s;
}
// a CID's bytes as a Map key (one character per byte)
// (one flat string: adding a character at a time would leave a chain of string pieces per key, several times its size)
const keyOf = (b, s, e) => String.fromCharCode.apply(null, b.subarray(s, e));
const bytesOfKey = (k) => { const u = new Uint8Array(k.length); for (let i = 0; i < k.length; i++) u[i] = k.charCodeAt(i); return u; };
export const cidText = (k) => (k.charCodeAt(0) === 0x12 && k.length === 34 ? base58(bytesOfKey(k)) : base32(bytesOfKey(k)));

// A link inside a decoded value (CBOR tag 42)
export class Link {
  constructor(key) { this.key = key; }
  toString() { return cidText(this.key); }
}

// ---------- DRISL / DAG-CBOR ----------
// Definite lengths only; map keys must be text and unique; tag 42 only (a CID after a 0x00 byte). Floats are read
// (the data model forbids them) and counted. Integers beyond 2^53 come back as BigInt.
const utf8 = new TextDecoder('utf-8', { fatal: true });
const utf8Loose = new TextDecoder('utf-8');
export class CborError extends Error { constructor(why) { super(why); this.why = why; } }
export function decode(b, start = 0, end = b.length, stats = null) {
  let p = start;
  const need = (n) => { if (n > end - p) throw new CborError('short'); };
  const arg = (info) => {
    if (info < 24) return info;
    if (info === 24) { need(1); return b[p++]; }
    if (info === 25) { need(2); const v = (b[p] << 8) | b[p + 1]; p += 2; return v; }
    if (info === 26) { need(4); const v = ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]); p += 4; return v; }
    if (info === 27) {
      need(8); const hi = ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]), lo = ((b[p + 4] << 24) >>> 0) + ((b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]); p += 8;
      return hi < 0x200000 ? hi * 4294967296 + lo : (BigInt(hi) << 32n) + BigInt(lo);
    }
    throw new CborError(info === 31 ? 'indefinite' : 'reserved');
  };
  const text = (n) => {
    need(n);
    let ascii = n <= 64;
    if (ascii) for (let i = p; i < p + n; i++) if (b[i] > 0x7f) { ascii = false; break; }
    let s;
    if (ascii) { s = ''; for (let i = p; i < p + n; i++) s += String.fromCharCode(b[i]); }
    else try { s = utf8.decode(b.subarray(p, p + n)); } catch { s = utf8Loose.decode(b.subarray(p, p + n)); if (stats) stats.badUtf8 = (stats.badUtf8 || 0) + 1; }
    p += n; return s;
  };
  const item = (depth) => {
    if (depth > LIMITS.cborDepth) throw new CborError('deep');
    need(1);
    const head = b[p++], major = head >> 5, info = head & 31;
    switch (major) {
      case 0: return arg(info);
      case 1: { const v = arg(info); return typeof v === 'bigint' ? -1n - v : -1 - v; }
      case 2: { const n = arg(info); if (typeof n !== 'number') throw new CborError('short'); need(n); const v = b.slice(p, p + n); p += n; return v; }
      case 3: { const n = arg(info); if (typeof n !== 'number') throw new CborError('short'); return text(n); }
      case 4: {
        const n = arg(info); if (typeof n !== 'number' || n > end - p) throw new CborError('short'); // every item takes at least one byte
        const a = new Array(n); for (let i = 0; i < n; i++) a[i] = item(depth + 1); return a;
      }
      case 5: {
        const n = arg(info); if (typeof n !== 'number' || n * 2 > end - p) throw new CborError('short');
        const o = Object.create(null);
        for (let i = 0; i < n; i++) {
          need(1); if (b[p] >> 5 !== 3) throw new CborError('key');
          const k = item(depth + 1);
          if (k in o) throw new CborError('dup-key');
          o[k] = item(depth + 1);
        }
        return o;
      }
      case 6: {
        const tag = arg(info);
        if (tag !== 42) throw new CborError('tag');
        need(1); const h = b[p++];
        if (h >> 5 !== 2) throw new CborError('link');
        const n = arg(h & 31); if (typeof n !== 'number') throw new CborError('short'); need(n);
        if (n < 2 || b[p] !== 0) throw new CborError('link');
        const c = readCid(b, p + 1, p + n);
        if (!c || c.length !== n - 1) throw new CborError('link');
        const l = new Link(keyOf(b, p + 1, p + n)); p += n; return l;
      }
      default: {
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info === 25 || info === 26 || info === 27) {
          const n = info === 25 ? 2 : info === 26 ? 4 : 8; need(n);
          const dv = new DataView(b.buffer, b.byteOffset + p, n); p += n;
          const f = n === 2 ? half(dv.getUint16(0)) : n === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
          if (stats) { stats.floats = (stats.floats || 0) + 1; if (!Number.isFinite(f)) stats.nonFinite = (stats.nonFinite || 0) + 1; }
          return f;
        }
        throw new CborError(info === 31 ? 'indefinite' : 'simple');
      }
    }
  };
  const v = item(0);
  if (p !== end) throw new CborError('trailing');
  return v;
}
function half(h) { const e = (h >> 10) & 31, f = h & 1023, s = h >> 15 ? -1 : 1; return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15); }

// ---------- the CAR file ----------
const CARV2 = [0x0a, 0xa1, 0x67, 0x76, 0x65, 0x72, 0x73, 0x69, 0x6f, 0x6e, 0x02];
function sniff(b) {
  const n = b.length, at = (s) => s.every((x, i) => b[i] === x);
  if (n >= 11 && at(CARV2)) return 'car-v2';
  if (n >= 4 && at([0x50, 0x4b, 0x03, 0x04])) return 'zip';
  let i = 0; if (at([0xef, 0xbb, 0xbf])) i = 3;
  while (i < n && i < 64 && (b[i] === 0x20 || b[i] === 0x0a || b[i] === 0x0d || b[i] === 0x09)) i++;
  if (b[i] === 0x7b || b[i] === 0x5b) return 'json';
  return null;
}

// Indexes the blocks: { roots: [cid keys], index: Map(cid key -> block number), start[], end[] (each block's data,
// after its CID), duplicates, truncated, badSection }. Throws CarError for a file that is not a CAR v1.
export function indexCar(b) {
  if (!b.length) throw new CarError('empty');
  if (b.length > LIMITS.bytes) throw new CarError('too-large');
  const other = sniff(b);
  if (other) throw new CarError(other);
  const h = varint(b, 0, b.length);
  if (!h || h[0] === 0 || h[0] > b.length - h[1]) throw new CarError('not-car');
  if (h[0] > LIMITS.header) throw new CarError('header-large', { limit: LIMITS.header }); // (a header that fits in the file: said as a limit, not as no CAR file)
  let header;
  try { header = decode(b, h[1], h[1] + h[0]); } catch { throw new CarError('not-car'); }
  if (!header || typeof header !== 'object' || Array.isArray(header) || header instanceof Uint8Array || !('version' in header)) throw new CarError('not-car');
  if (header.version === 2) throw new CarError('car-v2');
  if (header.version !== 1) throw new CarError('car-version', { version: String(header.version) });
  const roots = Array.isArray(header.roots) ? header.roots.filter((r) => r instanceof Link).map((r) => r.key) : [];
  const index = new Map(), start = [], end = [];
  let p = h[1] + h[0], duplicates = 0, truncated = false, badSection = false;
  while (p < b.length) {
    const s = varint(b, p, b.length);
    if (!s) { // the bytes ran out inside the length (cut file), or the length is not a number this reads
      let open = b.length - p < 8; for (let i = p; open && i < b.length; i++) if (!(b[i] & 0x80)) open = false;
      if (open) truncated = true; else badSection = true;
      break;
    }
    const [len, q] = s;
    if (len === 0) { badSection = true; break; }
    if (len > b.length - q) { truncated = true; break; } // a length past the end: the file was cut (or the length is false)
    const c = readCid(b, q, q + len);
    if (!c || c.length > len) { badSection = true; break; }
    const k = keyOf(b, q, q + c.length);
    if (index.has(k)) duplicates++;
    else { index.set(k, start.length); start.push(q + c.length); end.push(q + len); }
    p = q + len;
  }
  return { roots, index, start, end, duplicates, truncated, badSection, headerVersion: 1, blocks: start.length + duplicates };
}

// ---------- the repository ----------
const KEY_TEXT = new TextDecoder('utf-8');
// the commit, then the tree (keys in order), then each record's place. Records are decoded later (record()).
export function openRepo(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const car = indexCar(b);
  const notes = { damaged: [], missingNodes: 0, badNodes: 0, largeNodes: 0, badEntries: 0, cut: 0, deep: 0, order: 0, dupKeys: 0, badKeys: 0, checked: 0, unchecked: 0 };
  const used = new Uint8Array(car.start.length); // 1 used, 2 damaged
  // a block's bytes after its hash check: null when missing, 'damaged' when the hash does not match
  const block = (k) => {
    const i = car.index.get(k);
    if (i === undefined) return null;
    if (used[i] === 2) return 'damaged';
    if (!used[i]) {
      // the CID's digest, read again from the key
      const kb = bytesOfKey(k), cid = readCid(kb, 0, kb.length);
      if (cid.hash === 0x12 && cid.digest[1] - cid.digest[0] === 32) {
        const d = sha256(b, car.start[i], car.end[i]);
        for (let j = 0; j < 32; j++) if (d[j] !== kb[cid.digest[0] + j]) { used[i] = 2; return 'damaged'; }
        notes.checked++;
      } else notes.unchecked++;
      used[i] = 1;
    }
    return [car.start[i], car.end[i]];
  };
  const value = (range, stats) => decode(b, range[0], range[1], stats);
  const rootKey = car.roots[0];
  if (!rootKey) throw new CarError('no-root');
  const cr = block(rootKey);
  if (cr === null) throw new CarError('no-commit');
  if (cr === 'damaged') throw new CarError('commit-damaged');
  let commit;
  try { commit = value(cr); } catch { throw new CarError('commit-unreadable'); }
  if (!commit || typeof commit !== 'object' || !(commit.data instanceof Link)) throw new CarError('not-repo');
  const info = {
    did: typeof commit.did === 'string' ? commit.did : '',
    version: typeof commit.version === 'number' ? commit.version : null,
    rev: typeof commit.rev === 'string' ? commit.rev : '',
    signed: commit.sig instanceof Uint8Array && commit.sig.length > 0,
    commit: cidText(rootKey), roots: car.roots.length,
  };

  // MST walk, in key order: left subtree, then each entry and its right subtree
  const keys = [], cids = []; // record key (one char per byte) and record CID key, in tree order
  const seen = new Set();
  let last = '', tooMany = false;
  const walk = (k, depth) => {
    if (tooMany) return;
    if (depth > LIMITS.treeDepth) { notes.deep++; return; }
    if (seen.has(k)) { notes.cut++; return; }
    seen.add(k);
    const r = block(k);
    if (r === null) { notes.missingNodes++; return; }
    if (r === 'damaged') { notes.damaged.push({ what: 'node', cid: cidText(k) }); return; }
    if (r[1] - r[0] > LIMITS.block) { notes.largeNodes++; return; } // (counted apart from nodes that could not be read)
    let node;
    try { node = value(r); } catch { notes.badNodes++; return; }
    if (!node || typeof node !== 'object' || !Array.isArray(node.e) || (node.l != null && !(node.l instanceof Link))) { notes.badNodes++; return; }
    if (node.l) walk(node.l.key, depth + 1);
    let prev = '';
    for (const e of node.e) {
      if (tooMany) return;
      // without a usable prefix length and key the keys after it cannot be rebuilt: the rest of the node is left out;
      // an entry whose value or right link is not a link is left out alone (its key still counts for the next ones)
      if (!e || typeof e !== 'object' || typeof e.p !== 'number' || !(e.k instanceof Uint8Array) || e.p > prev.length) { notes.badNodes++; return; }
      const linkOk = e.v instanceof Link, rightOk = e.t == null || e.t instanceof Link;
      if (!linkOk || !rightOk) notes.badEntries++;
      const key = e.k.length > 4096 ? prev.slice(0, e.p) + utf8Loose.decode(e.k) : prev.slice(0, e.p) + String.fromCharCode.apply(null, e.k);
      prev = key;
      if (!key.length) { notes.badKeys++; }
      else if (linkOk) {
        if (keys.length && key === last) notes.dupKeys++;
        else if (keys.length && key < last) notes.order++;
        last = key;
        keys.push(key); cids.push(e.v.key);
        if (keys.length > LIMITS.records) { tooMany = true; return; }
      }
      if (e.t && rightOk) walk(e.t.key, depth + 1);
    }
  };
  walk(commit.data.key, 0);
  if (tooMany) throw new CarError('too-many-records');

  // record places: collection / record key
  const records = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    let path = keys[i];
    if (/[^\x00-\x7f]/.test(path)) path = KEY_TEXT.decode(bytesOfKey(path));
    const slash = path.indexOf('/');
    records[i] = { path, collection: slash > 0 ? path.slice(0, slash) : '', rkey: slash > 0 ? path.slice(slash + 1) : path, cid: cids[i] };
  }
  // reads one record: { value } or { missing } or { damaged } or { unreadable }
  const stats = { floats: 0, nonFinite: 0, badUtf8: 0 }; // counted while sortRecords reads each record once (later reads add to them)
  const record = (r) => {
    const x = block(r.cid);
    if (x === null) return { missing: true };
    if (x === 'damaged') return { damaged: true };
    if (x[1] - x[0] > LIMITS.block) return { unreadable: 'large' };
    try { return { value: value(x, stats) }; } catch (e) { return { unreadable: e.why || 'other' }; }
  };
  // blocks the tree does not reach (after every record has been read once), and how many of them look like records
  const leftOver = () => {
    let n = 0, recordLike = 0;
    for (let i = 0; i < used.length; i++) {
      if (used[i]) continue;
      n++;
      if (car.end[i] - car.start[i] <= LIMITS.block) { try { const v = decode(b, car.start[i], car.end[i]); if (v && typeof v === 'object' && typeof v.$type === 'string') recordLike++; } catch { /* not CBOR */ } }
    }
    return { blocks: n, recordLike };
  };
  return { info, records, record, notes, stats, leftOver, car: { blocks: car.blocks, unique: car.start.length, duplicates: car.duplicates, truncated: car.truncated, badSection: car.badSection } };
}

// ---------- times ----------
// The data model's datetime: RFC 3339 with a time zone (Z or +hh:mm), fractions of a second allowed.
// -> milliseconds since 1970 (UTC), or null
const DT = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,12}))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;
export function parseTime(s) {
  if (typeof s !== 'string' || s.length > 40) return null;
  const m = DT.exec(s); if (!m) return null;
  const [y, mo, d, h, mi, se] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i]));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 60) return null;
  const ms = m[7] ? Math.floor(Number('0.' + m[7]) * 1000) : 0;
  if (y < 1) return null;
  const day = new Date(0); day.setUTCFullYear(y, mo - 1, d); // (Date.UTC would read years below 100 as 19xx)
  if (day.getUTCDate() !== d) return null;
  let t = day.getTime() + ((h * 60 + mi) * 60 + Math.min(se, 59)) * 1000 + ms;
  if (m[9]) { const off = (Number(m[10]) * 60 + Number(m[11])) * 60000; if (Number(m[10]) > 23 || Number(m[11]) > 59) return null; t -= m[9] === '+' ? off : -off; }
  return t;
}
// A TID's time (microseconds since 1970 in bits 62..10), as milliseconds; null if the key is not a TID
const S32 = '234567abcdefghijklmnopqrstuvwxyz';
export function tidTime(k) {
  if (typeof k !== 'string' || !/^[234567abcdefghij][234567a-z]{12}$/.test(k)) return null;
  let v = 0n; for (const ch of k) v = (v << 5n) | BigInt(S32.indexOf(ch));
  return Number(v >> 10n) / 1000;
}
