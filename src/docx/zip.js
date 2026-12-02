// ZIP reading for the package of a .docx file: the end of central directory record, the central directory, the local
// headers, stored (method 0) and deflated (method 8) entries. Written from the PKWARE APPNOTE 6.3.10: 4.3.7 local file
// header, 4.3.12 central directory header, 4.3.14-4.3.16 ZIP64 end records, 4.4.4 general purpose flags (bit 0:
// encrypted, bit 3: sizes in a data descriptor, bit 11: UTF-8 name), 4.5.3 ZIP64 extra field.
// Inflating uses the platform's DecompressionStream('deflate-raw') (browsers, Node 18+): no dependency.
// Every size and count read from the file has a ceiling (LIMITS); an entry never unpacks past its stated size.

export class DocxError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

export const ZIP_LIMITS = {
  entries: 20000, // entries in the package (Word files hold tens to a few hundred)
  part: 64 << 20, // one entry, unpacked
  total: 384 << 20, // all entries read, unpacked, together
};
// (No ratio test: deflate cannot expand more than about 1032 to 1, so a small file that unpacks to gigabytes is stopped
// by the per-entry and total ceilings, checked against the stated size before and the real output while inflating.)

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => { const hi = u32(b, o + 4); if (hi >= 0x200000) throw new DocxError('damaged', { why: 'a ZIP64 value above 2^53' }); return u32(b, o) + hi * 0x100000000; };
const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_END = 0x06054b50, SIG_END64 = 0x06064b50, SIG_LOC64 = 0x07064b50;

let CRC;
export function crc32(b) {
  if (!CRC) { CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
function nameOf(raw, utf8) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return utf8 ? null : latin1(raw); }
}

// inflate with a ceiling: stops reading as soon as more than `max` bytes come out
async function inflate(data, max) {
  if (typeof DecompressionStream !== 'function') throw new DocxError('unsupported', { why: 'no DecompressionStream in this environment' });
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = []; let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) { reader.cancel().catch(() => {}); throw new DocxError('too-big', { why: 'an entry unpacks past its stated size or the limit' }); }
      parts.push(value);
    }
  } catch (e) {
    if (e instanceof DocxError) throw e;
    throw new DocxError('damaged', { why: 'deflate data: ' + String(e && e.message || e).slice(0, 120) });
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Opens a ZIP held in memory. Returns { entries, get(name), read(entry, limit) }; names are matched without regard
// to case (part names in a package are compared case-insensitively, ECMA-376 Part 2, 6.2.2.3).
export function openZip(bytes) {
  const size = bytes.length;
  if (size < 22) throw new DocxError('cut', { why: 'shorter than a ZIP end record' });
  const tailFrom = Math.max(0, size - (22 + 65535));
  let at = -1;
  for (let i = size - 22; i >= tailFrom; i--) if (u32(bytes, i) === SIG_END && i + 22 + u16(bytes, i + 20) <= size) { at = i; break; }
  if (at < 0) throw new DocxError(u32(bytes, 0) === SIG_LOCAL ? 'cut' : 'damaged', { why: 'no end of central directory record' });
  let n = u16(bytes, at + 10), cdSize = u32(bytes, at + 12), cdOff = u32(bytes, at + 16);
  if (u16(bytes, at + 4) !== 0 || u16(bytes, at + 6) !== 0) throw new DocxError('damaged', { why: 'a ZIP split over several files' });
  if (at >= 20 && u32(bytes, at - 20) === SIG_LOC64) {
    const z = u64(bytes, at - 12);
    if (z + 56 > at - 20 || u32(bytes, z) !== SIG_END64) throw new DocxError('damaged', { why: 'ZIP64 end record' });
    n = u64(bytes, z + 32); cdSize = u64(bytes, z + 40); cdOff = u64(bytes, z + 48);
  }
  if (n > ZIP_LIMITS.entries) throw new DocxError('too-many', { what: 'ZIP entries', limit: ZIP_LIMITS.entries });
  if (cdOff + cdSize > size) throw new DocxError('cut', { why: 'the central directory runs past the end of the file' });
  const entries = [], byName = new Map();
  let o = cdOff;
  for (let i = 0; i < n; i++) {
    if (o + 46 > cdOff + cdSize || u32(bytes, o) !== SIG_CENTRAL) throw new DocxError('damaged', { why: 'a central directory entry is missing' });
    const flags = u16(bytes, o + 8), method = u16(bytes, o + 10), nl = u16(bytes, o + 28), xl = u16(bytes, o + 30), cl = u16(bytes, o + 32);
    let csize = u32(bytes, o + 20), usize = u32(bytes, o + 24), local = u32(bytes, o + 42);
    const crc = u32(bytes, o + 16);
    if (o + 46 + nl + xl + cl > cdOff + cdSize) throw new DocxError('damaged', { why: 'a central directory entry runs past its end' });
    const raw = bytes.subarray(o + 46, o + 46 + nl);
    // ZIP64 extra field: the 64-bit values, each present only when its 32-bit field is all ones (APPNOTE 4.5.3)
    if (usize === 0xffffffff || csize === 0xffffffff || local === 0xffffffff) {
      let x = o + 46 + nl, found = false;
      while (x + 4 <= o + 46 + nl + xl) {
        const id = u16(bytes, x), len = u16(bytes, x + 2);
        if (id === 1) {
          let p = x + 4; const end = p + len;
          const take = () => { if (p + 8 > end) throw new DocxError('damaged', { why: 'ZIP64 extra field too short' }); const v = u64(bytes, p); p += 8; return v; };
          if (usize === 0xffffffff) usize = take();
          if (csize === 0xffffffff) csize = take();
          if (local === 0xffffffff) local = take();
          found = true; break;
        }
        x += 4 + len;
      }
      if (!found) throw new DocxError('damaged', { why: 'ZIP64 sizes without a ZIP64 extra field' });
    }
    const name = nameOf(raw, flags & 0x800);
    const e = { name: name ?? '?', flags, method, csize, usize, local, crc, dataStart: -1 };
    entries.push(e);
    if (name != null) { const k = name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase(); if (!byName.has(k)) byName.set(k, e); }
    o += 46 + nl + xl + cl;
  }
  let total = 0;
  const locate = (e) => {
    if (e.dataStart >= 0) return;
    if (e.local + 30 > size || u32(bytes, e.local) !== SIG_LOCAL) throw new DocxError('damaged', { why: 'a local header is not where the central directory says' });
    e.dataStart = e.local + 30 + u16(bytes, e.local + 26) + u16(bytes, e.local + 28);
    if (e.dataStart + e.csize > size) throw new DocxError('cut', { why: 'an entry runs past the end of the file' });
  };
  return {
    entries,
    get: (name) => byName.get(String(name).replace(/^\/+/, '').toLowerCase()) || null,
    async read(e, limit = ZIP_LIMITS.part) {
      if (e.flags & 1) throw new DocxError('encrypted', { why: 'a ZIP entry is encrypted' });
      if (e.usize > limit || e.usize > ZIP_LIMITS.part) throw new DocxError('too-big', { what: e.name, limit: Math.min(limit, ZIP_LIMITS.part) });
      if (total + e.usize > ZIP_LIMITS.total) throw new DocxError('too-big', { what: 'all parts together', limit: ZIP_LIMITS.total });
      locate(e);
      const data = bytes.subarray(e.dataStart, e.dataStart + e.csize);
      let out;
      if (e.method === 0) { if (e.csize !== e.usize) throw new DocxError('damaged', { why: 'stored entry sizes differ' }); out = data; }
      else if (e.method === 8) out = await inflate(data, e.usize);
      else throw new DocxError('unsupported', { why: 'ZIP method ' + e.method });
      if (out.length !== e.usize) throw new DocxError('damaged', { why: 'an entry unpacks to another size than stated' });
      if (crc32(out) !== e.crc) throw new DocxError('damaged', { why: 'CRC of ' + e.name });
      total += out.length;
      return out;
    },
  };
}
