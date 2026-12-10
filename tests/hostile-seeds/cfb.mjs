// A compound file ([MS-CFB] version 4: 4,096-byte sectors) for the hostile seeds of the tools that read one (HWP 5,
// Outlook .msg, .xls). cfb(nodes): nodes = [{ name, data } | { name, kids: [nodes] }], the root's children in order.
// A stream of fewer than 4,096 bytes is in the mini stream, as the format says; size: n declares another size than
// the data's (the sectors hold the data). Siblings are chained by their right links (a valid, unbalanced tree).
const S = 4096, END = 0xfffffffe, NONE = 0xffffffff, FATSECT = 0xfffffffd;
export function cfb(nodes) {
  const ents = [{ name: 'Root Entry', type: 5, kids: nodes }];
  const flat = (kids) => { const at = kids.map((k) => { ents.push({ ...k, type: k.kids ? 1 : 2 }); return ents.length - 1; }); kids.forEach((k, i) => { ents[at[i]].right = i + 1 < at.length ? at[i + 1] : NONE; if (k.kids) ents[at[i]].child = flat(k.kids); }); return at.length ? at[0] : NONE; };
  ents[0].child = flat(nodes); ents[0].right = NONE;
  const fat = [], chainOf = (k) => { const at = fat.length; for (let i = 0; i < k; i++) fat.push(i + 1 < k ? at + i + 1 : END); return at; };
  // the mini stream: streams under 4,096 bytes, each in 64-byte pieces
  const minifat = [], miniParts = [];
  let mini = 0;
  for (const e of ents) if (e.type === 2 && e.data.length < S) {
    const k = Math.ceil(e.data.length / 64);
    if (!k) { e.start = END; continue; }
    e.start = minifat.length; for (let i = 0; i < k; i++) minifat.push(i + 1 < k ? e.start + i + 1 : END);
    miniParts.push([mini, e.data]); mini += k * 64;
  }
  const big = ents.filter((e) => e.type === 2 && e.data.length >= S);
  for (const e of big) e.start = chainOf(Math.ceil(e.data.length / S));
  const miniAt = mini ? chainOf(Math.ceil(mini / S)) : END;
  const mfatN = Math.ceil(minifat.length * 4 / S), mfatAt = mfatN ? chainOf(mfatN) : END;
  const dirN = Math.ceil(ents.length * 128 / S), dirAt = chainOf(dirN);
  let nfat = 1; while (nfat * 1024 < fat.length + nfat) nfat++;
  if (nfat > 109) throw new Error('cfb: more than 109 FAT sectors (no DIFAT chain here)');
  const fatAt = fat.length; for (let i = 0; i < nfat; i++) fat.push(FATSECT);
  const out = new Uint8Array(S + fat.length * S), d = new DataView(out.buffer), sec = (i) => S + i * S;
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  d.setUint16(24, 0x3e, true); d.setUint16(26, 4, true); d.setUint16(28, 0xfffe, true); d.setUint16(30, 12, true); d.setUint16(32, 6, true);
  d.setUint32(44, nfat, true); d.setUint32(48, dirAt, true); d.setUint32(56, S, true); d.setUint32(60, mfatAt, true); d.setUint32(64, mfatN, true); d.setUint32(68, END, true);
  for (let i = 0; i < 109; i++) d.setUint32(76 + 4 * i, i < nfat ? fatAt + i : NONE, true);
  for (const e of big) out.set(e.data, sec(e.start));
  for (const [o, data] of miniParts) out.set(data, sec(miniAt) + o);
  minifat.forEach((v, i) => d.setUint32(sec(mfatAt) + 4 * i, v, true));
  ents.forEach((e, k) => {
    const o = sec(dirAt) + k * 128, size = e.type === 2 ? e.size ?? e.data.length : e.type === 5 ? mini : 0;
    [...e.name].forEach((ch, i) => d.setUint16(o + 2 * i, ch.charCodeAt(0), true)); d.setUint16(o + 64, (e.name.length + 1) * 2, true);
    out[o + 66] = e.type; out[o + 67] = 1; d.setUint32(o + 68, NONE, true); d.setUint32(o + 72, e.right, true); d.setUint32(o + 76, e.child ?? NONE, true);
    d.setUint32(o + 116, e.type === 5 ? miniAt : e.type === 2 ? e.start : 0, true); d.setUint32(o + 120, size % 0x100000000, true); d.setUint32(o + 124, Math.floor(size / 0x100000000), true);
  });
  fat.forEach((v, i) => d.setUint32(sec(fatAt) + 4 * i, v, true));
  return out;
}
