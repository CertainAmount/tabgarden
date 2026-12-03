// Hostile seed of xls-to-xlsx (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le16, le32 } from './common.mjs';
const rec = (type, data) => cat(le16(type), le16(data.length), data);
export function xls(body) {
  const chunks = [];
  for (let k = 0; k < body.length; k += 8000) chunks.push(body.subarray(k, k + 8000));
  if (!chunks.length) chunks.push(new Uint8Array(0));
  const bof = (dt) => rec(0x0809, cat(le16(0x0600), le16(dt), le16(0x0dbb), le16(0x07cc), le32(0x000100c1), le32(6)));
  const eof = rec(0x000a, new Uint8Array(0));
  const sst = [rec(0x00fc, cat(le32(chunks.length), le32(chunks.length), le16(chunks[0].length), [0], chunks[0]))];
  for (const c of chunks.slice(1)) sst.push(rec(0x003c, cat(le16(c.length), [0], c)));
  const xf = rec(0x00e0, cat(le16(0), le16(0), le16(0xfff5), new Uint8Array(14)));
  const pad = rec(0x0fff, new Uint8Array(4096)); // a record of no meaning: the stream stays out of the mini stream
  const sheet = cat(bof(0x10), ...chunks.map((c, i) => rec(0x00fd, cat(le16(i), le16(0), le16(0), le32(i)))), eof);
  const globalsWith = (pos) => cat(bof(5), xf, rec(0x0085, cat(le32(pos), [0, 0], [1, 0], 'S')), pad, ...sst, eof);
  const stream = cat(globalsWith(globalsWith(0).length), sheet);
  // the compound file: FAT sectors, one directory sector, the stream
  const ns = Math.ceil(stream.length / 512);
  let nfat = 1;
  while (Math.ceil((ns + 1 + nfat) / 128) > nfat) nfat++;
  if (nfat > 109) throw new Error('xls seed: body too large for a compound file without DIFAT sectors');
  const fat = new Uint32Array(nfat * 128).fill(0xffffffff);
  for (let i = 0; i < nfat; i++) fat[i] = 0xfffffffd;
  fat[nfat] = 0xfffffffe;
  for (let i = 0; i < ns; i++) fat[nfat + 1 + i] = i === ns - 1 ? 0xfffffffe : nfat + 2 + i;
  const head = new Uint8Array(512), hv = new DataView(head.buffer);
  head.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(24, 0x3e, true); hv.setUint16(26, 3, true); hv.setUint16(28, 0xfffe, true); hv.setUint16(30, 9, true); hv.setUint16(32, 6, true);
  hv.setUint32(44, nfat, true); hv.setUint32(48, nfat, true); hv.setUint32(56, 4096, true); hv.setUint32(60, 0xfffffffe, true); hv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + 4 * i, i < nfat ? i : 0xffffffff, true);
  const dir = new Uint8Array(512), dv = new DataView(dir.buffer);
  const entry = (i, name, type, child, start, size) => {
    const o = i * 128;
    for (let j = 0; j < name.length; j++) dv.setUint16(o + 2 * j, name.charCodeAt(j), true);
    dv.setUint16(o + 64, 2 * (name.length + 1), true); dir[o + 66] = type; dir[o + 67] = 1;
    dv.setUint32(o + 68, 0xffffffff, true); dv.setUint32(o + 72, 0xffffffff, true); dv.setUint32(o + 76, child, true);
    dv.setUint32(o + 116, start, true); dv.setUint32(o + 120, size, true);
  };
  entry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
  entry(1, 'Workbook', 2, 0xffffffff, nfat + 1, stream.length);
  for (const i of [2, 3]) { dv.setUint32(i * 128 + 68, 0xffffffff, true); dv.setUint32(i * 128 + 72, 0xffffffff, true); dv.setUint32(i * 128 + 76, 0xffffffff, true); }
  const data = new Uint8Array(ns * 512); data.set(stream);
  return cat(head, new Uint8Array(fat.buffer), dir, data);
}
