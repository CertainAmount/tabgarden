// Compound files (the container of .xls), from Microsoft's [MS-CFB]: the header (2.2), FAT and DIFAT (2.3, 2.5),
// mini FAT and mini stream (2.4), and the directory (2.6). Streams are found by walking each storage's tree of
// children. Every chain is checked for loops and for sectors outside the file.
//
// Another engine in this collection reads the same container; the two are meant to become one shared part.

import { ReadError } from './zip.js';

export const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
// the most directory entries walked; a file of more is refused with the value in its detail (too-big)
export const CFB_LIMITS = { entries: 100000 };
const END = 0xfffffffa; // sector numbers at or above this end a chain (MAXREGSECT is 0xFFFFFFFA)
const NOSTREAM = 0xffffffff;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

export async function openCfb(src, limits) {
  const maxFile = 1024 * 1024 * 1024;
  if (src.size > maxFile) throw new ReadError('too-big', 'compound file over 1 GiB');
  const b = src.bytes || await src.read(0, src.size);
  if (b.length < 512) throw new ReadError('damaged', 'compound file header cut');
  const major = u16(b, 26), shift = u16(b, 30), mshift = u16(b, 32);
  if (u16(b, 28) !== 0xfffe) throw new ReadError('damaged', 'compound file byte order');
  if (!((major === 3 && shift === 9) || (major === 4 && shift === 12)) || mshift !== 6) throw new ReadError('damaged', 'compound file sector size');
  const ssz = 1 << shift, msz = 64;
  const nsec = Math.floor((b.length - ssz) / ssz) + ((b.length - ssz) % ssz ? 1 : 0);
  const nfat = u32(b, 44), dir1 = u32(b, 48), cutoff = u32(b, 56), mfat1 = u32(b, 60), nmfat = u32(b, 64), difat1 = u32(b, 68), ndifat = u32(b, 72);
  if (nfat > nsec + 1 || nmfat > nsec + 1 || ndifat > nsec + 1) throw new ReadError('damaged', 'compound file lists more sectors than it holds');
  const sec = (i) => {
    if (i >= nsec) throw new ReadError('damaged', 'sector outside the compound file');
    const o = ssz + i * ssz;
    return b.subarray(o, Math.min(o + ssz, b.length));
  };
  // DIFAT: 109 entries in the header, then a chain of DIFAT sectors
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(u32(b, 76 + 4 * i));
  const seen = new Set();
  for (let d = difat1, k = 0; k < ndifat && d < END; k++) {
    if (seen.has(d)) throw new ReadError('damaged', 'DIFAT loop');
    seen.add(d);
    const s = sec(d);
    for (let i = 0; i < ssz / 4 - 1; i++) difat.push(u32(s, 4 * i));
    d = u32(s, ssz - 4);
  }
  if (nfat > difat.length) throw new ReadError('damaged', 'FAT sectors missing');
  const per = ssz / 4;
  const fat = new Uint32Array(nfat * per);
  for (let k = 0; k < nfat; k++) {
    const id = difat[k];
    if (id >= END) throw new ReadError('damaged', 'FAT sector missing');
    const s = sec(id);
    for (let j = 0; j < per; j++) fat[k * per + j] = 4 * j + 3 < s.length ? u32(s, 4 * j) : 0xffffffff;
  }
  const chain = (start, table, max) => {
    const out = [];
    for (let i = start; i < END; i = table[i]) {
      if (i >= table.length || out.length > max) throw new ReadError('damaged', 'sector chain loops or runs outside the table');
      out.push(i);
    }
    return out;
  };
  const read = (start, size) => {
    const ids = chain(start, fat, nsec);
    if (ids.length * ssz < size) throw new ReadError('damaged', 'stream shorter than its size');
    const out = new Uint8Array(size);
    let o = 0;
    for (const i of ids) { if (o >= size) break; const s = sec(i); const n = Math.min(s.length, size - o); out.set(s.subarray(0, n), o); o += n; }
    if (o < size) throw new ReadError('damaged', 'stream cut');
    return out;
  };
  // directory
  const dirBytes = (() => {
    const ids = chain(dir1, fat, nsec);
    const out = new Uint8Array(ids.length * ssz);
    ids.forEach((i, k) => out.set(sec(i), k * ssz));
    return out;
  })();
  const nent = Math.floor(dirBytes.length / 128);
  if (nent < 1) throw new ReadError('damaged', 'no directory');
  const ent = (i) => {
    const o = i * 128;
    const nlen = Math.min(u16(dirBytes, o + 64), 64);
    let name = '';
    for (let j = 0; j + 1 < nlen - 1; j += 2) name += String.fromCharCode(u16(dirBytes, o + j));
    let size = u32(dirBytes, o + 120);
    const hi = u32(dirBytes, o + 124);
    if (major === 4 && hi) size += hi * 0x100000000;
    return { name, type: dirBytes[o + 66], left: u32(dirBytes, o + 68), right: u32(dirBytes, o + 72), child: u32(dirBytes, o + 76), start: u32(dirBytes, o + 116), size };
  };
  const root = ent(0);
  if (root.type !== 5) throw new ReadError('damaged', 'no root entry');
  const mini = root.start < END && root.size > 0 ? read(root.start, Math.min(root.size, nsec * ssz)) : new Uint8Array(0);
  const minifat = new Uint32Array(Math.min(nmfat, nsec) * per);
  if (mfat1 < END && nmfat) {
    let k = 0;
    for (const i of chain(mfat1, fat, nsec)) { const s = sec(i); for (let j = 0; j < per && k < minifat.length; j++) minifat[k++] = u32(s, 4 * j); }
  }
  const readMini = (start, size) => {
    const ids = chain(start, minifat, minifat.length);
    if (ids.length * msz < size) throw new ReadError('damaged', 'mini stream shorter than its size');
    const out = new Uint8Array(size);
    let o = 0;
    for (const i of ids) {
      if (o >= size) break;
      const a = i * msz;
      if (a + Math.min(msz, size - o) > mini.length) throw new ReadError('damaged', 'mini sector outside the mini stream');
      const n = Math.min(msz, size - o);
      out.set(mini.subarray(a, a + n), o); o += n;
    }
    return out;
  };
  // walk the trees; paths are lower-cased and joined with /
  const streams = new Map();
  const visited = new Set([0]);
  const walk = (start, prefix) => {
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      if (i === NOSTREAM || i >= END) continue;
      if (i >= nent || visited.has(i)) throw new ReadError('damaged', 'directory tree loops or points outside');
      visited.add(i);
      if (visited.size > CFB_LIMITS.entries) throw new ReadError('too-big', `too many directory entries (more than ${CFB_LIMITS.entries})`);
      const e = ent(i);
      stack.push(e.left, e.right);
      const path = prefix + e.name.toLowerCase();
      if (e.type === 2) streams.set(path, e);
      else if (e.type === 1) { streams.set(path + '/', e); walk(e.child, path + '/'); }
    }
  };
  walk(root.child, '');
  const open = (path) => {
    const e = streams.get(path.toLowerCase());
    if (!e) return null;
    if (e.size > maxFile) throw new ReadError('damaged', 'stream larger than the file');
    if (e.size === 0) return new Uint8Array(0);
    return e.size < cutoff ? readMini(e.start, e.size) : read(e.start, e.size);
  };
  return { streams, open, version: major };
}
