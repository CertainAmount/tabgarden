// The parts of a ZIP file (xlsx, docx, epub, zip) before and after a tool wrote a copy of it, for the Node tests of the
// tools that change someone's file: what the copy leaves out is what the tool said it leaves out, and nothing else.
//   partsOf(bytes)                          [{ name, crc, csize, usize, method, at }] in the order of the file's own list
//   textOf(bytes, name)                     one part unpacked, as text
//   difference(before, after, { newName })  { gone, added, changed }: names, one entry for each time a name is there;
//                                           newName(name) gives the name in the copy (null: not expected there)
//   partsKept(before, after, said, what)    throws with the names when gone or added is not what `said` gives, or, when
//                                           said.changed is given, when a part not named there has other bytes
//                                           (the bytes of the part itself, not what the list says of them); returns { before: n, after: n, gone: n }
// said: { removed: [names], added: [names], changed: [names], newName }
// Read here from the central directory with a few lines of its own (PKWARE APPNOTE 4.3.12, 4.3.16), not with the site's
// readers: the reader and the writer of a tool may share a mistake. ZIP64 and encrypted files are refused.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

export function partsOf(bytes) {
  const b = Buffer.from(bytes.buffer ? bytes.buffer : bytes, bytes.byteOffset || 0, bytes.byteLength);
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  assert.ok(e >= 0, 'zip-parts: no end record');
  const total = b.readUInt16LE(e + 10), out = [];
  let p = b.readUInt32LE(e + 16);
  assert.ok(total !== 0xffff && p !== 0xffffffff, 'zip-parts: a ZIP64 file is not read here');
  for (let k = 0; k < total; k++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50, `zip-parts: entry ${k + 1} of ${total} is not where the list says`);
    const n = b.readUInt16LE(p + 28), utf8 = b.readUInt16LE(p + 8) & 0x800;
    out.push({ name: b.toString(utf8 ? 'utf8' : 'latin1', p + 46, p + 46 + n), method: b.readUInt16LE(p + 10), crc: b.readUInt32LE(p + 16), csize: b.readUInt32LE(p + 20), usize: b.readUInt32LE(p + 24), at: b.readUInt32LE(p + 42) });
    p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}
const stored = (bytes, x) => {
  const b = Buffer.from(bytes.buffer ? bytes.buffer : bytes, bytes.byteOffset || 0, bytes.byteLength), at = x.at + 30 + b.readUInt16LE(x.at + 26) + b.readUInt16LE(x.at + 28);
  return b.subarray(at, at + x.csize);
};
const unpacked = (bytes, x) => (x.method === 8 ? zlib.inflateRawSync(stored(bytes, x)) : stored(bytes, x));
export function textOf(bytes, name) {
  const x = partsOf(bytes).find((y) => y.name === name);
  assert.ok(x, `zip-parts: no part ${name}`);
  return unpacked(bytes, x).toString('utf8');
}
// the same part: packed alike, or the same once unpacked, and the list's CRC-32 and size alike
const sameBytes = (a, x, b, y) => {
  if (x.crc !== y.crc || x.usize !== y.usize) return false;
  if (x.method === y.method && stored(a, x).equals(stored(b, y))) return true;
  try { return unpacked(a, x).equals(unpacked(b, y)); } catch { return false; }
};

const count = (names) => { const m = new Map(); for (const x of names) m.set(x, (m.get(x) || 0) + 1); return m; };
// what is in a and not in b, each name as often as it is over
const over = (a, b) => { const left = count(b), out = []; for (const x of a) { const c = left.get(x) || 0; if (c) left.set(x, c - 1); else out.push(x); } return out.sort(); };

export function difference(before, after, { newName = (x) => x } = {}) {
  const A = partsOf(before), B = partsOf(after), inCopy = B.map((x) => x.name);
  // an old name stands for its name in the copy; the list of what is gone gives the old names
  const left = count(inCopy), gone = [], changed = [];
  for (const x of A) {
    const to = newName(x.name), c = to === null ? 0 : left.get(to) || 0;
    if (!c) { gone.push(x.name); continue; }
    left.set(to, c - 1);
    if (!B.some((y) => y.name === to && sameBytes(before, x, after, y))) changed.push(x.name);
  }
  return { gone: gone.sort(), added: over(inCopy, A.map((x) => newName(x.name)).filter((x) => x !== null)), changed: changed.sort(), before: A.length, after: B.length };
}

export function partsKept(before, after, said = {}, what = 'the copy') {
  const d = difference(before, after, said), list = (a) => a.slice(0, 8).join(', ') + (a.length > 8 ? ` and ${a.length - 8} more` : '');
  const problems = [];
  const held = (found, told, none, more) => {
    const silent = over(found, told || []), wrong = over(told || [], found);
    if (silent.length) problems.push(`${none}: ${list(silent)}`);
    if (wrong.length) problems.push(`${more}: ${list(wrong)}`);
  };
  held(d.gone, said.removed, 'left out without a word', 'said to be left out, but in the copy');
  held(d.added, said.added, 'in the copy, not in the file, and not said', 'said to be added, but not in the copy');
  if (said.changed) { const silent = over(d.changed, said.changed); if (silent.length) problems.push(`other bytes without a word: ${list(silent)}`); }
  assert.deepEqual(problems, [], `${what}: ${problems.join('; ')} (${d.before} parts in, ${d.after} out)`);
  return { before: d.before, after: d.after, gone: d.gone.length };
}
