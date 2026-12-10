// Hostile seed of atproto-car-to-csv (tests/hostile.mjs): inputs over the limits of its reader, src/car-read.js.
import { createHash } from 'node:crypto';
import { cat, te } from './common.mjs';
import { pageCode, workerJob } from './limits.mjs';
import { LIMITS } from '../../src/car-read.js';
import { sortRecords } from '../../src/car-sheet.js';

// ---------- DAG-CBOR, as much as a repository needs ----------
const head = (major, n) => (n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : n < 65536 ? [(major << 5) | 25, n >> 8, n & 255] : [(major << 5) | 26, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
class Cid { constructor(bytes) { this.bytes = bytes; } }
const cbor = (v) => {
  if (v === null) return Uint8Array.of(0xf6);
  if (v instanceof Cid) return cat([0xd8, 42], head(2, v.bytes.length + 1), [0], v.bytes);
  if (v instanceof Uint8Array) return cat(head(2, v.length), v);
  if (typeof v === 'number') return Uint8Array.from(head(0, v));
  if (typeof v === 'string') { const b = te.encode(v); return cat(head(3, b.length), b); }
  if (Array.isArray(v)) return cat(head(4, v.length), ...v.map(cbor));
  // map keys in DAG-CBOR order: shorter first, then by bytes
  const keys = Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return cat(head(5, keys.length), ...keys.flatMap((k) => [cbor(k), cbor(v[k])]));
};
const cidOf = (data) => new Cid(cat([0x01, 0x71, 0x12, 0x20], createHash('sha256').update(data).digest()));
const varint = (n) => { const o = []; while (n >= 128) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const section = (cid, data) => cat(varint(cid.bytes.length + data.length), cid.bytes, data);
// A CAR v1 of one repository: a commit whose tree is the node given (blocks: the other blocks, as [cid, data])
function car(node, blocks = []) {
  const nodeData = cbor(node), nodeCid = cidOf(nodeData);
  const commit = cbor({ did: 'did:plc:a', version: 3, data: nodeCid, rev: '1', prev: null, sig: new Uint8Array(4) }), commitCid = cidOf(commit);
  const hdr = cbor({ roots: [commitCid], version: 1 });
  return cat(varint(hdr.length), hdr, section(commitCid, commit), section(nodeCid, nodeData), ...blocks.map(([c, d]) => section(c, d)));
}
const KEY = 'app.bsky.feed.post/3k2a4b5c6d7e2';
// a tree of one record whose block is the data given
const oneRecord = (data) => { const c = cidOf(data); return car({ e: [{ p: 0, k: te.encode(KEY), v: c, t: null }], l: null }, [[c, data]]); };
// the page's sentences (src/tools/atproto-car-to-csv.js sentences() and refusal(), run as the page has them): those a
// summary with only these counts gives that an empty one does not; of the tree from the reader, of the records from
// sorting them (with how many were not read in all: the page says those of no other reason)
const page = () => pageCode('atproto-car-to-csv', ['refusal', 'sentences']);
const EMPTY = { info: { signed: true, roots: 1, version: 3 }, counts: {}, notes: {}, car: {}, left: {}, stats: {}, kinds: [{ id: 'other', count: 0 }], collections: [] };
const added = async (part) => { const P = await page(), before = new Set(P.sentences(EMPTY, 'UTC')); return P.sentences({ ...EMPTY, ...part }, 'UTC').filter((x) => !before.has(x)).join(' ') || null; };
const tree = (field) => (o) => (o.value && o.value.notes && o.value.notes[field] ? added({ notes: { [field]: o.value.notes[field] } }) : null);
const recs = (field) => (o) => { const c = o.value && o.value.counts; return c && c[field] ? added({ counts: { unreadable: c.unreadable, large: c.large || 0, deep: c.deep || 0 } }) : null; };
const sorted = (repo) => sortRecords(repo);
// records of the data given, one entry each (keys in order); a record of arrays inside arrays, n levels
const records = (datas) => { const cs = datas.map(cidOf); return car({ e: cs.map((c, i) => ({ p: 0, k: te.encode(KEY + i), v: c, t: null })), l: null }, datas.map((d, i) => [cs[i], d])); };
const deepRec = (n) => cat(new Uint8Array(n).fill(0x81), [0]);
// k tree nodes and k records of a block each, pad bytes in each: a node by the left link, one by the first entry's subtree
const blocks = (pad, k) => {
  const nodes = Array.from({ length: k }, (_, i) => cbor({ e: [], l: null, pad: new Uint8Array(pad + i) })), nc = nodes.map(cidOf);
  const recsOf = Array.from({ length: k }, (_, i) => cbor({ $type: 'app.bsky.feed.post', pad: new Uint8Array(pad + i) })), rc = recsOf.map(cidOf);
  return car({ e: rc.map((c, i) => ({ p: 0, k: te.encode(KEY + i), v: c, t: i === 0 && k > 1 ? nc[1] : null })), l: nc[0] }, [...nodes.map((d, i) => [nc[i], d]), ...recsOf.map((d, i) => [rc[i], d])]);
};
// nodes whose left link is the next node, n + 2 of them, the one returned the first ([its cid, the blocks]); the bottom
// one marked by x, so two chains are not one (a node seen twice is cut, not walked)
const chain = (n, x = 0) => { let top = { e: [], l: null, x }; const bl = []; for (let i = 0; i <= n; i++) { const d = cbor(top), c = cidOf(d); bl.push([c, d]); top = { e: [], l: c }; } const d = cbor(top), c = cidOf(d); bl.push([c, d]); return [c, bl]; };
// a tree whose left link is chain a and whose one entry (a record) has chain b as its subtree
const twoTrees = (a, b) => { const rec = cbor({ $type: 'app.bsky.feed.post', text: 'a' }), rc = cidOf(rec); return car({ e: [{ p: 0, k: te.encode(KEY), v: rc, t: b ? b[0] : null }], l: a[0] }, [...a[1], ...(b ? b[1] : []), [rc, rec]]); };
export const over = {
  limits: ['src/car-read.js#LIMITS'],
  // the worker's check of the file's size before it reads it (src/car-worker.js open), said by the page (refusal)
  sizeFirst: { 'LIMITS.bytes': { what: 'this page reads.', name: 'a.car', check: async (file) => { const r = await workerJob('src/car-worker.js', { type: 'open', file }); return r.error ? (await page()).refusal('a.car', r.error) : null; } } },
  cases: {
    'LIMITS.bytes': 'skip: more than 100 MB of input would be needed (1 GiB); the page refuses a file over it from its size before reading it',
    'LIMITS.records': 'skip: more than 100 MB of input would be needed (3,000,001 tree entries of at least 50 bytes each)',
    // a header one byte over the limit, in a file that holds it
    'LIMITS.header': { code: 'header-large', make: () => { const n = LIMITS.header + 1; return cat(varint(n), new Uint8Array(n)); },
      says: async (o) => (o.refused && o.error ? (await page()).refusal('a.car', o.error) : null),
      shows: 'larger than the 1 MiB this page reads', why: 'the page writes the header limit in MiB' },
    // a tree node and a record, each one byte over the limit of a block: both left out, each counted and said (the
    // sentence of each, so a page that drops either one fails)
    // (two of each, counted: the left link and an entry's subtree; under: one of each at the limit)
    'LIMITS.block': { cut: true, count: 2, what: ['Parts of the record tree larger than', 'Records larger than'],
      make: () => blocks(LIMITS.block, 2), under: () => blocks(LIMITS.block - 64, 1),
      after: (repo) => ({ notes: repo.notes, counts: sortRecords(repo).counts }),
      says: async (o) => [await tree('largeNodes')(o), await recs('large')(o)].filter(Boolean).join(' ') || null,
      shows: 'larger than the 8 MiB this page reads', why: 'the page writes the block limit in MiB' },
    // nodes whose left link is the next node, one more deep than are walked: two such chains (the left link and an
    // entry's subtree); under: one as deep as are walked
    'LIMITS.treeDepth': { cut: true, what: 'record tree nested more than', count: 2, make: () => twoTrees(chain(LIMITS.treeDepth), chain(LIMITS.treeDepth, 1)), under: () => twoTrees(chain(LIMITS.treeDepth - 2), null), says: tree('deep') },
    // records of arrays inside arrays, one level more than are decoded: two of them (under: one as deep as decoded)
    'LIMITS.cborDepth': { cut: true, what: 'Records nested more than', count: 2, make: () => records([deepRec(LIMITS.cborDepth + 2), deepRec(LIMITS.cborDepth + 2)]), under: () => records([deepRec(LIMITS.cborDepth - 2)]), after: sorted, says: recs('deep') },
  },
};
