// Compound File Binary format reader ([MS-CFB]): the container of Outlook .msg items, older Office
// files and HWP 5. Read-only, no dependencies, works on a Uint8Array held in memory.
//
// API (kept small so it can be shared by other readers later):
//   openCfb(bytes, limits?) -> { cfb } | { error: { code, why } }
//   cfb.root                  the root storage entry
//   cfb.entries               every entry reached from the root ({ name, type, size, path, children? })
//   cfb.get(path)             entry by path, names joined with '/', case-insensitive (null if missing)
//   cfb.child(storage, name)  a direct child by name, case-insensitive (null if missing)
//   cfb.read(entry)           the bytes of a stream entry (Uint8Array; throws CfbError when damaged).
//                             Streams stored in consecutive sectors come back as views of the input
//                             bytes (no copy); do not change them in place.
//   entry.path                built when asked for (names joined with '/'); entry.parent, entry.depth
//   cfb.version               3 (512-byte sectors) or 4 (4096-byte sectors)
//   cfb.damage                problems worked around while reading (for example a looping directory tree)
//   cfb.deep                  { n, max }: entries nested deeper than limits.depth storages, not read (or null)

export class CfbError extends Error {
  constructor(code, why, detail = {}) { super(why || code); this.code = code; this.why = why || code; Object.assign(this, { detail }); }
}

export const CFB_LIMITS = {
  entries: 200000, // directory entries
  stream: 1024 * 1024 * 1024, // bytes of one stream
  depth: 64, // storages inside storages (an Outlook item with 8 nested messages needs about 20)
  // bytes copied out of the file over all reads: a small multiple of the file size plus room
  // (streams whose sectors lie in order are returned as views of the input and do not count)
  copyFactor: 4,
  copyExtra: 64 * 1024 * 1024,
};

const MAXREGSECT = 0xfffffffa; // sector numbers at or above this are special (DIFSECT, FATSECT, ENDOFCHAIN, FREESECT)
const ENDOFCHAIN = 0xfffffffe;
const NOSTREAM = 0xffffffff;
const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export function isCfb(b) {
  return b.length >= 8 && SIGNATURE.every((x, i) => b[i] === x);
}

export function openCfb(bytes, limits = {}) {
  try {
    return { cfb: readCfb(bytes, { ...CFB_LIMITS, ...limits }) };
  } catch (e) {
    if (e instanceof CfbError) return { error: { code: e.code, why: e.why, ...e.detail } };
    if (e instanceof RangeError) return { error: { code: 'limit', why: String(e.message).slice(0, 200) } };
    return { error: { code: 'damaged', why: String(e && e.message || e).slice(0, 200) } };
  }
}

function readCfb(b, limits) {
  if (b.length < 512) throw new CfbError('cut', 'shorter than the 512-byte header');
  if (!isCfb(b)) throw new CfbError('not-cfb', 'no compound file signature');
  const major = u16(b, 26);
  const shift = u16(b, 30);
  const mshift = u16(b, 32);
  if (u16(b, 28) !== 0xfffe) throw new CfbError('damaged', 'byte order mark');
  if (!((major === 3 && shift === 9) || (major === 4 && shift === 12))) throw new CfbError('damaged', `version ${major} with sector shift ${shift}`);
  if (mshift !== 6) throw new CfbError('damaged', 'mini sector shift');
  const ssz = 1 << shift;
  const per = ssz / 4;
  const nfat = u32(b, 44);
  const dir1 = u32(b, 48);
  const mcut = u32(b, 56);
  const mfat1 = u32(b, 60);
  const nmfat = u32(b, 64);
  const difat1 = u32(b, 68);
  const ndifat = u32(b, 72);
  if (mcut !== 4096) throw new CfbError('damaged', 'mini stream cutoff is not 4096');
  // sectors after the header (the header takes one whole sector in version 4)
  const nsec = Math.ceil((b.length - ssz) / ssz);
  if (nfat > nsec || ndifat > nsec || nmfat > nsec) throw new CfbError('damaged', 'more sectors listed than the file holds');
  const sector = (i) => {
    if (i >= nsec) throw new CfbError('cut', `sector ${i} is past the end of the file`);
    const o = (i + 1) * ssz;
    return b.subarray(o, Math.min(o + ssz, b.length));
  };
  const word = (s, k) => (4 * k + 3 < s.length ? u32(s, 4 * k) : NOSTREAM);

  // DIFAT: 109 entries in the header, then a chain of DIFAT sectors
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(u32(b, 76 + 4 * i));
  const seenDifat = new Set();
  for (let d = difat1, k = 0; d < MAXREGSECT && k < ndifat; k++) {
    if (seenDifat.has(d)) throw new CfbError('damaged', 'DIFAT chain loops');
    seenDifat.add(d);
    const s = sector(d);
    for (let i = 0; i < per - 1; i++) difat.push(word(s, i));
    d = word(s, per - 1);
  }
  const fatSectors = difat.filter((x) => x < MAXREGSECT).slice(0, nfat);
  if (fatSectors.length < nfat) throw new CfbError('damaged', 'FAT sectors missing from the DIFAT');
  const fat = new Uint32Array(Math.min(nfat * per, nsec + per));
  for (let k = 0; k < fatSectors.length; k++) {
    const s = sector(fatSectors[k]);
    for (let i = 0; i < per && k * per + i < fat.length; i++) fat[k * per + i] = word(s, i);
  }

  // a chain is followed until ENDOFCHAIN; a sector seen twice means a loop
  // loop marks shared by all chains of one table: a sector marked with the current pass number was
  // already seen in this chain (no allocation per stream)
  const marks = new Map();
  let pass = 0;
  const chain = (start, table, what) => {
    const out = [];
    let seen = marks.get(table);
    if (!seen || seen.length !== table.length) { seen = new Uint32Array(table.length); marks.set(table, seen); }
    if (++pass === 0xffffffff) { seen.fill(0); pass = 1; }
    for (let i = start; i !== ENDOFCHAIN;) {
      if (i >= MAXREGSECT) {
        if (i === NOSTREAM && out.length === 0) return out; // empty
        throw new CfbError('damaged', `${what}: chain ends with a free sector`);
      }
      if (i >= table.length) throw new CfbError('damaged', `${what}: sector ${i} is outside the allocation table`);
      if (seen[i] === pass) throw new CfbError('damaged', `${what}: sector chain loops`);
      seen[i] = pass;
      out.push(i);
      i = table[i];
    }
    return out;
  };
  // each sector belongs to one stream: a sector reached from two streams is damage (it would let a
  // small file hand out the same bytes many times)
  const owner = new Int32Array(fat.length).fill(-1);
  const claim = (ids, own, key, what) => {
    for (const i of ids) {
      if (own[i] === -1) own[i] = key;
      else if (own[i] !== key) throw new CfbError('damaged', `${what}: a sector is shared with another stream`);
    }
  };
  let copied = 0;
  const budget = limits.copyFactor * b.length + limits.copyExtra;
  const spend = (n, what) => {
    copied += n;
    if (copied > budget) throw new CfbError('limit', `${what}: more than ${budget} bytes copied out of a ${b.length}-byte file`, { limit: 'copied', max: budget });
  };
  const consecutive = (ids) => { for (let k = 1; k < ids.length; k++) if (ids[k] !== ids[0] + k) return false; return true; };
  const readChain = (start, size, what, key) => {
    if (size !== Infinity && size > limits.stream) throw new CfbError('limit', `${what}: stream of ${size} bytes is over the limit`, { limit: 'stream', max: limits.stream });
    const ids = chain(start, fat, what);
    const want = size === Infinity ? ids.length * ssz : size;
    if (ids.length * ssz < want) throw new CfbError('cut', `${what}: chain is shorter than the stream size`);
    claim(ids, owner, key, what);
    if (ids.length && consecutive(ids)) {
      const off = (ids[0] + 1) * ssz;
      if (off + want <= b.length) return b.subarray(off, off + want);
    }
    spend(want, what);
    const out = new Uint8Array(want);
    let o = 0;
    for (const i of ids) {
      if (o >= want) break;
      const s = sector(i);
      const n = Math.min(s.length, want - o);
      out.set(s.subarray(0, n), o);
      if (s.length < ssz && o + n < want) throw new CfbError('cut', `${what}: the file ends inside the stream`);
      o += n;
    }
    return out;
  };

  // directory
  const dirBytes = readChain(dir1, Infinity, 'directory', -2);
  const nent = Math.floor(dirBytes.length / 128);
  if (nent > limits.entries) throw new CfbError('limit', `${nent} directory entries`, { limit: 'entries', max: limits.entries });
  const ents = new Array(nent);
  for (let k = 0; k < nent; k++) {
    const o = k * 128;
    const nl = u16(dirBytes, o + 64);
    const chars = Math.max(0, Math.min(32, (nl >> 1) - 1));
    let name = '';
    for (let c = 0; c < chars; c++) name += String.fromCharCode(u16(dirBytes, o + 2 * c));
    const hi = u32(dirBytes, o + 124);
    const lo = u32(dirBytes, o + 120);
    // version 3 files may hold garbage in the high half of the size
    const size = major === 3 ? lo : hi * 4294967296 + lo;
    ents[k] = { name, typeCode: dirBytes[o + 66], left: u32(dirBytes, o + 68), right: u32(dirBytes, o + 72), child: u32(dirBytes, o + 76), start: u32(dirBytes, o + 116), size };
  }
  if (!nent || ents[0].typeCode !== 5) throw new CfbError('damaged', 'no root entry');

  // mini stream and mini FAT
  const rootE = ents[0];
  let mini = null;
  let miniOwner = null;
  let minifat = null;
  const loadMini = () => {
    if (mini) return;
    mini = rootE.start < MAXREGSECT ? readChain(rootE.start, rootE.size, 'mini stream', 0) : new Uint8Array(0);
    miniOwner = new Int32Array(nmfat * per).fill(-1);
    minifat = new Uint32Array(nmfat * per);
    if (mfat1 < MAXREGSECT) {
      let k = 0;
      for (const i of chain(mfat1, fat, 'mini FAT')) {
        const s = sector(i);
        for (let j = 0; j < per && k < minifat.length; j++) minifat[k++] = word(s, j);
      }
    }
  };
  const readMini = (start, size, what, key) => {
    loadMini();
    const ids = chain(start, minifat, what);
    if (ids.length * 64 < size) throw new CfbError('cut', `${what}: mini chain is shorter than the stream size`);
    claim(ids, miniOwner, key, what);
    if (ids.length && consecutive(ids) && ids[0] * 64 + size <= mini.length) return mini.subarray(ids[0] * 64, ids[0] * 64 + size);
    spend(size, what);
    const out = new Uint8Array(size);
    let o = 0;
    for (const i of ids) {
      if (o >= size) break;
      const p = i * 64;
      if (p + Math.min(64, size - o) > mini.length) throw new CfbError('cut', `${what}: mini sector outside the mini stream`);
      const n = Math.min(64, size - o);
      out.set(mini.subarray(p, p + n), o);
      o += n;
    }
    return out;
  };

  // the tree: each storage's children are a binary tree of siblings under its child pointer.
  // Paths are not stored (deep nesting would make them grow with the square of the depth); an entry
  // knows its parent and builds its path when asked.
  const TYPES = { 1: 'storage', 2: 'stream', 5: 'root' };
  const pathOf = function () {
    const names = [];
    for (let e = this; e && e.parent; e = e.parent) names.push(e.name);
    return names.reverse().join('/');
  };
  const make = (k, parent) => {
    const e = ents[k];
    const entry = { name: e.name, type: TYPES[e.typeCode] || 'unknown', size: e.typeCode === 2 ? e.size : 0, parent, depth: parent ? parent.depth + 1 : 0, _k: k };
    Object.defineProperty(entry, 'path', { get: pathOf, enumerable: false });
    return entry;
  };
  const root = make(0, null);
  root.children = [];
  const entries = [root];
  const visited = new Uint8Array(nent);
  const damage = [];
  visited[0] = 1;
  let tooDeep = 0;
  const todo = [[root, rootE.child]];
  while (todo.length) {
    const [parent, first] = todo.pop();
    const stack = [first];
    while (stack.length) {
      const k = stack.pop();
      if (k === NOSTREAM || k >= nent) continue;
      if (visited[k]) { if (damage.length < 100) damage.push('directory entry reached twice (the tree loops)'); continue; } // read each entry once
      visited[k] = 1;
      const e = ents[k];
      stack.push(e.left, e.right);
      if (e.typeCode !== 1 && e.typeCode !== 2) continue; // unused or unknown entries are skipped
      if (parent.depth + 1 > limits.depth) { tooDeep++; continue; }
      const entry = make(k, parent);
      parent.children.push(entry);
      entries.push(entry);
      if (e.typeCode === 1) { entry.children = []; todo.push([entry, e.child]); }
    }
  }
  // entries past the depth limit: counted apart from damage (a deep file is not a damaged one)
  const deep = tooDeep ? { n: tooDeep, max: limits.depth } : null;
  for (const e of entries) if (e.children) e.children.sort((a, c) => (a.name < c.name ? -1 : a.name > c.name ? 1 : 0));

  const byName = new WeakMap();
  const child = (storage, name) => {
    if (!storage || !storage.children) return null;
    let m = byName.get(storage);
    if (!m) {
      m = new Map();
      for (const c of storage.children) { const l = c.name.toLowerCase(); if (!m.has(l)) m.set(l, c); }
      byName.set(storage, m);
    }
    return m.get(String(name).toLowerCase()) || null;
  };
  const get = (path) => {
    let e = root;
    for (const part of String(path).split('/')) { if (!part) continue; e = child(e, part); if (!e) return null; }
    return e === root && String(path) !== '' ? null : e;
  };
  const read = (entry) => {
    if (!entry || entry.type !== 'stream') throw new CfbError('damaged', 'not a stream');
    const e = ents[entry._k];
    if (e.size === 0) return new Uint8Array(0);
    return e.size < 4096 ? readMini(e.start, e.size, entry.name, entry._k) : readChain(e.start, e.size, entry.name, entry._k);
  };
  return {
    version: major,
    damage, // problems that were worked around (the file was still read)
    deep, // { n, max }: entries nested deeper than the limit, not read; or null
    root,
    entries,
    get,
    child,
    read,
    copied: () => copied,
  };
}
