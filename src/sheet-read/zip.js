// ZIP reading for spreadsheet packages, from PKWARE's APPNOTE.TXT 6.3.10: the end of central directory record
// (4.3.16), the ZIP64 locator and record (4.3.14, 4.3.15), central directory headers (4.3.12), local headers
// (4.3.7) and the ZIP64 extra field (4.5.3). Entries are read through the central directory, so data descriptors
// (4.3.9) need no special handling. Stored (method 0) and deflated (method 8) entries are read; deflate goes
// through the platform's DecompressionStream('deflate-raw'), so there is no inflater in this file.
//
// Nothing is trusted: sizes from the directory are checked against the file, the bytes that come out of an entry
// are counted while they are produced and reading stops at the stated size or the limit, whichever is lower, and
// the CRC-32 of every entry read in full is checked.

export class ReadError extends Error {
  constructor(code, why) { super(why ? `${code}: ${why}` : code); this.code = code; this.why = why || ''; }
}

const CHUNK = 1 << 20;

// A byte source over a Uint8Array, an ArrayBuffer or anything Blob-like (size + slice() + arrayBuffer()).
export function byteSource(input) {
  if (input instanceof ArrayBuffer) input = new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    const u8 = input instanceof Uint8Array ? input : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return { size: u8.length, bytes: u8, read: async (o, n) => u8.subarray(o, Math.min(u8.length, o + n)) };
  }
  if (input && typeof input.size === 'number' && typeof input.slice === 'function') {
    return {
      size: input.size,
      read: async (o, n) => {
        const part = input.slice(o, Math.min(input.size, o + n));
        return new Uint8Array(await part.arrayBuffer());
      },
    };
  }
  throw new ReadError('bad-input', 'expected bytes or a Blob');
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 0x100000000; // exact up to 2^53

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  const t = new Int32Array(256 * 4);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  for (let n = 0; n < 256; n++) {
    t[256 + n] = (t[n] >>> 8) ^ t[t[n] & 0xff];
    t[512 + n] = (t[256 + n] >>> 8) ^ t[t[256 + n] & 0xff];
    t[768 + n] = (t[512 + n] >>> 8) ^ t[t[512 + n] & 0xff];
  }
  return (CRC_TABLE = t);
}
// CRC-32 (APPNOTE 4.4.7), four bytes per step.
export function crc32(crc, b) {
  const t = crcTable();
  let c = ~crc, i = 0;
  const n4 = b.length - (b.length & 3);
  for (; i < n4; i += 4) {
    c ^= b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
    c = t[768 + (c & 0xff)] ^ t[512 + ((c >>> 8) & 0xff)] ^ t[256 + ((c >>> 16) & 0xff)] ^ t[c >>> 24];
  }
  for (; i < b.length; i++) c = t[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export const ZIP_LIMITS = {
  entries: 20000,        // central directory entries
  ratio: 1100,           // deflate cannot expand more than about 1032:1, so a higher stated ratio is not honest
  ratioFloor: 1 << 20,   // the ratio rule applies to entries that expand to more than this
};

// Reads the central directory. Returns { entries: Map(lowercased name -> entry), names: [] }.
export async function openZip(src, limits = ZIP_LIMITS) {
  const size = src.size;
  if (size < 22) throw new ReadError('damaged', 'too short for a ZIP');
  const tailLen = Math.min(size, 22 + 0xffff + 20);
  const tail = await src.read(size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6 && i + 22 + u16(tail, i + 20) <= tail.length) { e = i; break; }
  }
  if (e < 0) throw new ReadError('damaged', 'no end of central directory');
  let count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  const eocdPos = size - tailLen + e;
  if (u16(tail, e + 4) !== 0 || u16(tail, e + 6) !== 0) {
    if (u16(tail, e + 4) !== 0xffff) throw new ReadError('unsupported', 'split or spanned ZIP');
  }
  // ZIP64: the locator sits right before the end record
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) {
    const recOff = u64(tail, e - 12);
    if (recOff + 56 > size) throw new ReadError('damaged', 'ZIP64 record outside the file');
    const r = await src.read(recOff, 56);
    if (r.length < 56 || u32(r, 0) !== 0x06064b50) throw new ReadError('damaged', 'ZIP64 record');
    count = u64(r, 32); cdSize = u64(r, 40); cdOff = u64(r, 48);
  } else if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    // values at their maximum without a ZIP64 record: take them as they are, the checks below decide
  }
  if (count > limits.entries) throw new ReadError('too-big', `more than ${limits.entries} entries in the ZIP`);
  if (cdOff + cdSize > eocdPos) throw new ReadError('damaged', 'central directory outside the file');
  const cd = await src.read(cdOff, cdSize);
  if (cd.length < cdSize) throw new ReadError('damaged', 'central directory cut');
  const entries = new Map();
  const names = [];
  const dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new ReadError('damaged', 'central directory entry');
    const flags = u16(cd, p + 8), method = u16(cd, p + 10), crc = u32(cd, p + 16);
    let csize = u32(cd, p + 20), usize = u32(cd, p + 24);
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    let lho = u32(cd, p + 42);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new ReadError('damaged', 'central directory entry cut');
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    // ZIP64 extended information extra field (APPNOTE 4.5.3): only the fields at their maximum are present
    for (let x = p + 46 + nlen, xe = x + xlen; x + 4 <= xe;) {
      const id = u16(cd, x), len = u16(cd, x + 2);
      if (x + 4 + len > xe) break;
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff && q + 8 <= x + 4 + len) { usize = u64(cd, q); q += 8; }
        if (csize === 0xffffffff && q + 8 <= x + 4 + len) { csize = u64(cd, q); q += 8; }
        if (lho === 0xffffffff && q + 8 <= x + 4 + len) { lho = u64(cd, q); q += 8; }
      }
      x += 4 + len;
    }
    p += 46 + nlen + xlen + clen;
    const norm = name.replace(/\\/g, '/').replace(/^\/+/, '');
    const entry = { name: norm, flags, method, crc, csize, usize, lho };
    names.push(norm);
    const key = norm.toLowerCase();
    if (!entries.has(key)) entries.set(key, entry);
  }
  return { entries, names, size };
}

// Where the data of an entry starts (after its local header), checked against the file.
async function dataStart(src, entry) {
  if (entry.lho + 30 > src.size) throw new ReadError('damaged', `local header of ${entry.name} outside the file`);
  const h = await src.read(entry.lho, 30);
  if (u32(h, 0) !== 0x04034b50) throw new ReadError('damaged', `local header of ${entry.name}`);
  const start = entry.lho + 30 + u16(h, 26) + u16(h, 28);
  if (start + entry.csize > src.size) throw new ReadError('damaged', `data of ${entry.name} runs past the end of the file`);
  return start;
}

function checkEntry(entry, maxBytes, limits) {
  if (entry.flags & 1) throw new ReadError('encrypted', `${entry.name} is encrypted inside the ZIP`);
  if (entry.method !== 0 && entry.method !== 8) throw new ReadError('unsupported', `${entry.name} uses compression method ${entry.method}`);
  if (entry.method === 0 && entry.csize !== entry.usize) throw new ReadError('damaged', `${entry.name}: stored sizes differ`);
  if (entry.usize > maxBytes) throw new ReadError('too-big', `${entry.name} expands to ${entry.usize} bytes (limit ${maxBytes})`);
  if (entry.usize > limits.ratioFloor && entry.usize > entry.csize * limits.ratio) throw new ReadError('too-big', `${entry.name} claims a compression ratio deflate cannot reach`);
}

// The decompressed bytes of an entry, chunk by chunk. Stops with an error if more comes out than the
// directory states, and checks length and CRC-32 at the end.
export async function* entryChunks(src, entry, maxBytes, limits = ZIP_LIMITS) {
  checkEntry(entry, maxBytes, limits);
  const start = await dataStart(src, entry);
  let crc = 0, out = 0, sent = 0;
  if (entry.method === 0) {
    while (sent < entry.csize) {
      const n = Math.min(CHUNK, entry.csize - sent);
      const b = await src.read(start + sent, n);
      if (b.length !== n) throw new ReadError('damaged', `${entry.name} cut`);
      sent += n; out += n; crc = crc32(crc, b);
      yield b;
    }
  } else {
    if (typeof DecompressionStream === 'undefined') throw new ReadError('unsupported', 'this platform has no DecompressionStream');
    const input = new ReadableStream({
      async pull(c) {
        if (sent >= entry.csize) { c.close(); return; }
        const n = Math.min(CHUNK, entry.csize - sent);
        const b = await src.read(start + sent, n);
        if (b.length !== n) { c.error(new ReadError('damaged', `${entry.name} cut`)); return; }
        sent += n;
        c.enqueue(b);
      },
    }, { highWaterMark: 1 });
    const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      for (;;) {
        let r;
        try { r = await reader.read(); } catch (err) {
          // Some writers leave bytes after the end of the deflate data. If everything the directory
          // promised has come out, take it; the CRC below still has to match.
          if (out === entry.usize && out > 0) break;
          throw new ReadError('damaged', `${entry.name}: ${err && err.message ? err.message : 'deflate error'}`);
        }
        if (r.done) break;
        const b = r.value;
        out += b.length;
        if (out > entry.usize) throw new ReadError('damaged', `${entry.name} expands to more than its stated size`);
        crc = crc32(crc, b);
        yield b;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  if (out !== entry.usize) throw new ReadError('damaged', `${entry.name}: ${out} bytes instead of ${entry.usize}`);
  if (crc !== entry.crc) throw new ReadError('damaged', `${entry.name}: CRC-32 does not match`);
}

// A whole entry in memory.
export async function entryBytes(src, entry, maxBytes, limits = ZIP_LIMITS) {
  const out = new Uint8Array(entry.usize <= maxBytes ? entry.usize : 0);
  let o = 0;
  for await (const b of entryChunks(src, entry, maxBytes, limits)) { out.set(b, o); o += b.length; }
  return out;
}

// Only the first bytes of an entry (no CRC check, since the rest is not read).
export async function entryHead(src, entry, n, maxBytes, limits = ZIP_LIMITS) {
  checkEntry(entry, maxBytes, limits);
  const parts = [];
  let got = 0;
  const it = entryChunksNoCheck(src, entry);
  try {
    for await (const b of it) {
      parts.push(b); got += b.length;
      if (got >= n) break;
    }
  } finally { await it.return?.(); }
  const out = new Uint8Array(Math.min(n, got));
  let o = 0;
  for (const b of parts) { const k = Math.min(b.length, out.length - o); out.set(b.subarray(0, k), o); o += k; if (o >= out.length) break; }
  return out;
}

async function* entryChunksNoCheck(src, entry) {
  const start = await dataStart(src, entry);
  if (entry.method === 0) { yield await src.read(start, Math.min(entry.csize, CHUNK)); return; }
  let sent = 0, out = 0;
  const input = new ReadableStream({
    async pull(c) {
      if (sent >= entry.csize) { c.close(); return; }
      const n = Math.min(64 * 1024, entry.csize - sent);
      const b = await src.read(start + sent, n);
      sent += n;
      c.enqueue(b);
    },
  }, { highWaterMark: 1 });
  const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  try {
    for (;;) {
      let r;
      try { r = await reader.read(); } catch (err) { if (out > 0) return; throw new ReadError('damaged', `${entry.name}: deflate error`); }
      if (r.done) return;
      out += r.value.length;
      if (out > entry.usize) throw new ReadError('damaged', `${entry.name} expands to more than its stated size`);
      yield r.value;
    }
  } finally { reader.cancel().catch(() => {}); }
}
