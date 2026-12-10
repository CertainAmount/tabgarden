// Repair WAV engine: rewrites the header of a WAV file whose length fields are wrong (a recording that stopped
// without closing the file, a file over 4 GiB whose 32-bit sizes wrapped, a chunk whose length is off) and copies
// the audio bytes as they are. Pure functions on a Blob; nothing is decoded and the file is never read whole:
// only chunk headers are read (Blob.slice), and the result is a Blob made of the new header bytes and slices of
// the original. Written from the public descriptions of the format: the Microsoft RIFF/WAVE layout (chunk = 4-byte
// id, 32-bit little-endian size, body, one pad byte when the size is odd; 'fmt ' fields) and EBU Tech 3306 (RF64:
// 'RF64' with size -1, a 'ds64' chunk first after 'WAVE' holding the 64-bit RIFF and data sizes and the sample count).
export class WavError extends Error {
  constructor(code, info = {}) { super(code); this.code = code; this.info = info; }
}

const U32 = 0x100000000, MAX32 = 0xffffffff;
export const HEAD_MAX = 16 << 20; // chunks before the audio are read into memory; more than this is refused
export const CHUNKS_MAX = 10000;
export const TAIL_SEARCH = 1 << 20; // how far back from the end a chunk after the audio is looked for
// chunk ids seen in WAV files (RIFF INFO/adtl, Broadcast Wave, iXML, ID3, cue/smpl/inst, padding); used to tell a
// real chunk header from audio bytes when a length is wrong
const KNOWN = new Set(['fmt ', 'data', 'fact', 'LIST', 'bext', 'JUNK', 'junk', 'PAD ', 'FLLR', 'iXML', 'axml', 'id3 ', 'ID3 ', 'cue ', 'smpl', 'inst', 'plst', 'acid', 'cart', 'umid', 'levl', 'PEAK', 'chna', 'ds64', 'regn', 'minf', 'elm1', 'DISP', 'afsp', 'SyLp', '_PMX', 'olym', 'strc', 'labl', 'note', 'ltxt', 'mext', 'qlty', 'link', 'resu', 'dbmd', 'ixml']);
export const CODECS = { 1: 'PCM', 3: 'float', 6: 'A-law', 7: 'mu-law' }; // formats whose sample frames are fixed-size and uncompressed
const GUID_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]; // KSDATAFORMAT_SUBTYPE_* after the 2-byte tag

const id4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const printable = (s) => /^[\x20-\x7e]{4}$/.test(s);
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * U32; // exact up to 2^53, far beyond any file a browser can hold
const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
const put64 = (b, o, v) => { put32(b, o, v % U32); put32(b, o + 4, Math.floor(v / U32)); };
const ascii = (b, o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };

async function reader(blob) {
  const size = blob.size;
  const read = async (off, len) => (off >= size || len <= 0 ? new Uint8Array(0) : new Uint8Array(await blob.slice(off, Math.min(size, off + len)).arrayBuffer()));
  return { size, read };
}

// A chunk header at p: a known id, or a printable id whose body fits in the file
async function headerAt(r, p, strict) {
  if (p + 8 > r.size) return null;
  const b = await r.read(p, 8), id = id4(b, 0), size = u32(b, 4);
  if (KNOWN.has(id) || (!strict && printable(id) && p + 8 + size <= r.size + 1)) return { id, size };
  return null;
}
// Do chunks from p follow each other to the end of the file (the last pad byte may be missing)?
async function chainToEnd(r, p) {
  const ids = [];
  for (let n = 0; n < CHUNKS_MAX; n++) {
    if (p === r.size) return ids.length ? ids : null;
    const h = await headerAt(r, p, false);
    if (!h || h.id === 'fmt ') return null; // a second data chunk is kept as it is, like any other chunk after the audio
    ids.push(h.id);
    const end = p + 8 + h.size;
    if (end > r.size) return null;
    if (end === r.size || (h.size & 1 && end + 1 === r.size)) return ids;
    p = end + (h.size & 1);
  }
  return null;
}

function parseFmt(body) {
  if (body.length < 16) return null;
  const f = { tag: u16(body, 0), channels: u16(body, 2), rate: u32(body, 4), byteRate: u32(body, 8), blockAlign: u16(body, 12), bits: u16(body, 14) };
  f.codec = f.tag;
  if (f.tag === 0xfffe && body.length >= 40 && GUID_TAIL.every((v, i) => body[26 + i] === v)) f.codec = u16(body, 24); // WAVE_FORMAT_EXTENSIBLE: the real format is in the subformat GUID
  return f;
}

// Read the file's structure and work out the repair. Throws WavError for files it will not change.
// big: what to do when the audio does not fit a RIFF WAV (over 4 GiB): 'rf64' (one RF64 file) or 'split'
export async function planRepair(blob, { big = 'rf64' } = {}) {
  const r = await reader(blob);
  if (!r.size) throw new WavError('empty');
  if (r.size < 12) throw new WavError('notwav');
  const top = await r.read(0, 12), magic = id4(top, 0);
  if (magic === 'RIFX' || magic === 'FFIR') throw new WavError('bigendian');
  if (!['RIFF', 'RF64', 'BW64'].includes(magic) || id4(top, 8) !== 'WAVE') throw new WavError('notwav', { start: magic });
  const rf64In = magic !== 'RIFF';
  const problems = [];
  let ds64 = null, pos = 12, fmt = null, dataAt = -1, said = 0, headBytes = 0;
  const pre = []; // chunks before the audio: { id, body }
  for (let n = 0; ; n++) {
    if (n > CHUNKS_MAX || headBytes > HEAD_MAX) throw new WavError('structure', { why: 'head' });
    if (pos + 8 > r.size) throw new WavError(fmt ? 'nodata' : 'nofmt');
    const h = await r.read(pos, 8), id = id4(h, 0);
    let size = u32(h, 4);
    if (id === 'data') { dataAt = pos + 8; said = size; break; }
    if (!printable(id)) throw new WavError(fmt ? 'nodata' : 'nofmt');
    let next = pos + 8 + size + (size & 1);
    const ok = next <= r.size && (await headerAt(r, next, false));
    if (!ok) { // the length is wrong: find the next chunk header after this one (format data: its usual lengths first)
      const body = await r.read(pos + 8, Math.min(TAIL_SEARCH, r.size - pos - 8));
      const tries = id === 'fmt ' ? [16, 18, 40, body.length >= 18 ? 18 + u16(body, 16) : -1] : [];
      let g = -1;
      for (const t of tries) if (t >= 0 && t <= body.length - 8 && (await headerAt(r, pos + 8 + t, true))) { g = t; break; }
      for (let t = id === 'fmt ' ? 16 : 0; g < 0 && t <= body.length - 8; t++) if (KNOWN.has(id4(body, t))) g = t;
      if (g < 0) throw new WavError(next >= r.size - 8 ? 'nodata' : 'structure', { why: 'chunk', id }); // nothing after it, or no chunk header found
      problems.push({ code: 'chunk', id, said: size, is: g });
      size = g; next = pos + 8 + g;
    }
    if (size > HEAD_MAX) throw new WavError('structure', { why: 'head' });
    const raw = await r.read(pos + 8, size + (size & 1)), body = raw.subarray(0, size);
    body.pad = size & 1 && next === pos + 9 + size ? raw[size] : 0; // a pad byte kept as it was
    headBytes += size;
    if (n === 0 && rf64In && id === 'ds64') { if (body.length < 24) throw new WavError('structure', { why: 'ds64' }); ds64 = { riff: u64(body, 0), data: u64(body, 8), frames: u64(body, 16), body }; }
    else if (id === 'fmt ') { if (fmt) throw new WavError('structure', { why: 'twofmt' }); fmt = parseFmt(body); if (!fmt) throw new WavError('nofmt'); pre.push({ id, body }); }
    else pre.push({ id, body });
    pos = next;
  }
  if (!fmt) throw new WavError('nofmt');
  if (!fmt.channels || !fmt.rate || !fmt.blockAlign) throw new WavError('nofmt', { zero: true });
  if (!CODECS[fmt.codec]) throw new WavError('codec', { tag: fmt.codec });
  if (rf64In && !ds64) throw new WavError('structure', { why: 'ds64' });

  // How many audio bytes are there? The declared size if the file agrees with it (it ends there, or real chunks
  // follow to the end); for a 32-bit size, also the declared size plus 4 GiB, 8 GiB... (a size that wrapped).
  const avail = r.size - dataAt;
  if (avail < fmt.blockAlign) throw new WavError('noaudio');
  const declared = rf64In && said === MAX32 ? ds64.data : said;
  const wide = rf64In && said === MAX32;
  let len = -1, tail = null, tailAt = r.size, wrapped = 0, endPad = false;
  for (let k = 0, c = declared; c <= avail && (k === 0 || !wide); k++, c += U32) {
    const end = dataAt + c;
    if (end === r.size || (c & 1 && c % fmt.blockAlign === 0 && end + 1 === r.size)) { len = c; wrapped = k; endPad = end + 1 === r.size; break; } // endPad: the file ends on the pad byte
    // fewer bytes than one sample frame after the audio, and not a chunk: left as they are (players skip them)
    const junk = r.size - end - (c & 1);
    if (k === 0 && c % fmt.blockAlign === 0 && junk > 0 && junk < fmt.blockAlign && !(await headerAt(r, end + (c & 1), false))) { len = c; endPad = !!(c & 1); tail = []; tailAt = end + (c & 1); break; }
    let t = c & 1 ? await chainToEnd(r, end + 1) : null;
    if (t) tailAt = end + 1; else if ((t = await chainToEnd(r, end))) tailAt = end;
    if (t) { len = c; tail = t; wrapped = k; break; }
  }
  if (len < 0) { // the declared size does not fit the file: the audio runs to the end, or to chunks found near the end
    let end = r.size;
    const from = Math.max(dataAt, r.size - TAIL_SEARCH), b = await r.read(from, r.size - from);
    for (let i = 0; i + 8 <= b.length; i++) {
      const id = id4(b, i);
      if (!KNOWN.has(id) || id === 'data' || id === 'fmt ' || id === 'ds64') continue;
      const t = await chainToEnd(r, from + i);
      if (t) { end = from + i; tail = t; tailAt = end; break; }
    }
    let raw = end - dataAt, guessed = false;
    // the pad byte of an odd-sized data chunk (8-bit mono, 24-bit mono) is not one more sample: before a chunk found
    // after the audio it is always the pad; at the end of the file, when it is 0
    if ((raw - 1) & 1 && (raw - 1) % fmt.blockAlign === 0 && (tail || (await r.read(r.size - 1, 1))[0] === 0)) {
      raw--; if (!tail) endPad = guessed = true; // said in the line: the last byte (0) is kept as the pad byte, not counted as a sample
    }
    len = raw - (raw % fmt.blockAlign);
    let extra = raw - len; // part of a sample frame at the end (the recording stopped mid-write)
    if (tail && len & 1 && extra) extra--; // ... or the pad byte an odd-sized data chunk needs before the next chunk
    problems.push({ code: declared === 0 ? 'data0' : said === MAX32 && !rf64In ? 'dataFF' : declared > avail ? 'dataPast' : 'dataShort', where: wide ? 'ds64' : 'data', said: declared, avail, is: len });
    if (extra) problems.push({ code: 'partial', bytes: extra });
    if (guessed) problems.push({ code: 'padGuess' });
    // the audio runs further back than the bytes searched and no chunk was found in them: a chunk after the audio larger
    // than that (its header before them) cannot be told from audio, so the length taken is said with how far was looked
    // (2026-12-10 review: a LIST of 1.5 MiB after the audio was counted as audio without a word)
    if (!tail && r.size - dataAt > TAIL_SEARCH) problems.push({ code: 'tailUnsearched', searched: TAIL_SEARCH, is: len });
  } else if (wrapped) problems.push({ code: 'dataWrap', said: declared, is: len, k: wrapped });
  if (!len) throw new WavError('noaudio');
  const frames = Math.floor(len / fmt.blockAlign);
  const tailLen = tail ? r.size - tailAt : 0;

  // The output: one file, or (over 4 GiB, split) several RIFF files. Every accepted codec has fixed-size frames,
  // so the sample count (fact, ds64) is the frame count.
  const chunkBytes = (id, body) => { const c = new Uint8Array(8 + body.length + (body.length & 1)); ascii(c, 0, id); put32(c, 4, body.length); c.set(body, 8); if (body.length & 1) c[8 + body.length] = body.pad || 0; return c; };
  const withFact = (list, n) => list.map((c) => { if (c.id !== 'fact' || c.body.length < 4) return c; const b = c.body.slice(); put32(b, 0, Math.min(n, MAX32)); return { id: c.id, body: b }; });
  const factIn = pre.find((c) => c.id === 'fact');
  if (factIn && factIn.body.length >= 4 && u32(factIn.body, 0) !== Math.min(frames, MAX32)) problems.push({ code: 'fact', said: u32(factIn.body, 0), is: frames });
  if (pre.some((c) => c.id === 'ds64')) throw new WavError('structure', { why: 'ds64' });
  const dsLen = rf64In ? Math.max(28, ds64.body.length) : 28;

  const build = (rf, chunks, dataFrom, dataLen, last) => {
    const fr = Math.floor(dataLen / fmt.blockAlign);
    let list = withFact(chunks, fr);
    if (rf && !rf64In && list[0] && list[0].id === 'JUNK' && list[0].body.length === 28) list = list.slice(1); // the space EBU 3306 reserves for ds64
    const head = list.map((c) => chunkBytes(c.id, c.body));
    const pad = dataLen & 1 && last && (tailLen || endPad) ? 1 : 0;
    const n = 12 + (rf ? 8 + dsLen : 0) + head.reduce((a, b) => a + b.length, 0) + 8;
    const total = n + dataLen + pad + (last ? tailLen : 0);
    const top = new Uint8Array(12); ascii(top, 0, rf ? (rf64In ? magic : 'RF64') : 'RIFF'); put32(top, 4, rf ? MAX32 : total - 8); ascii(top, 8, 'WAVE');
    const parts = [{ bytes: top }];
    if (rf) {
      const ds = new Uint8Array(8 + dsLen); if (rf64In) ds.set(ds64.body, 8);
      ascii(ds, 0, 'ds64'); put32(ds, 4, dsLen); put64(ds, 8, total - 8); put64(ds, 16, dataLen); put64(ds, 24, fr); if (!rf64In) put32(ds, 32, 0);
      parts.push({ bytes: ds });
    }
    for (const b of head) parts.push({ bytes: b });
    // RF64 keeps a 32-bit data size the file already had right (EBU 3306 lets it hold the size when it fits)
    const dh = new Uint8Array(8); ascii(dh, 0, 'data'); put32(dh, 4, rf ? (rf64In && said !== MAX32 && said === dataLen ? said : MAX32) : dataLen);
    parts.push({ bytes: dh }, { from: dataFrom, to: dataFrom + dataLen });
    if (pad) parts.push(dataFrom + dataLen < tailAt ? { from: dataFrom + dataLen, to: dataFrom + dataLen + 1 } : { bytes: new Uint8Array(1) });
    if (last && tailLen) parts.push({ from: tailAt, to: r.size });
    return { parts, size: total, frames: fr };
  };
  const preLen = pre.reduce((a, c) => a + 8 + c.body.length + (c.body.length & 1), 0);
  const riffTotal = 12 + preLen + 8 + len + (len & 1 && (tailLen || endPad) ? 1 : 0) + tailLen;
  const fits = riffTotal - 8 <= MAX32 && len <= MAX32;
  let mode = rf64In ? 'rf64' : 'riff', outputs;
  if (!fits && !rf64In && big === 'split') {
    // parts at frame boundaries, each at most 4 GiB - 1 byte (so it also fits a FAT32 drive); the first keeps the
    // chunks that came before the audio, the last the chunks after it; the others carry the format (and fact)
    const per = Math.floor((MAX32 - 12 - preLen - 8 - tailLen - 1) / fmt.blockAlign) * fmt.blockAlign;
    outputs = [];
    for (let off = 0; off < len; off += per) outputs.push(build(false, off === 0 ? pre : pre.filter((c) => c.id === 'fmt ' || c.id === 'fact'), dataAt + off, Math.min(per, len - off), off + per >= len));
    mode = 'split';
    problems.push({ code: 'big', to: 'split', parts: outputs.length });
  } else {
    if (!fits && !rf64In) { mode = 'rf64'; problems.push({ code: 'big', to: 'rf64' }); }
    outputs = [build(mode === 'rf64', pre, dataAt, len, true)];
  }
  if (rf64In) { // the 64-bit values the file had
    const o = outputs[0];
    if (ds64.riff !== o.size - 8) problems.push({ code: 'riff', where: 'ds64', said: ds64.riff, is: o.size - 8 });
    if (ds64.frames !== frames) problems.push({ code: 'frames', said: ds64.frames, is: frames });
  }
  if (mode === 'riff') {
    const o = outputs[0], riffSaid = u32(top, 4);
    // a RIFF size that also counts a missing last pad byte is right too, and so is one that leaves out junk bytes kept after the audio
    const junkOnly = tail && !tail.length ? tailLen : 0;
    if (((riffSaid === o.size - 7 && o.size & 1) || (junkOnly && riffSaid === o.size - 8 - junkOnly)) && !problems.length) put32(o.parts[0].bytes, 4, riffSaid);
    else if (riffSaid !== o.size - 8) problems.push({ code: 'riff', where: 'RIFF', said: riffSaid, is: o.size - 8 });
  }
  const unchanged = outputs.length === 1 && await sameAsInput(r, outputs[0].parts);
  if (unchanged) problems.length = 0;
  else if (!problems.length) problems.push({ code: 'layout' }); // a change none of the checks above names (should not happen)
  const format = { codec: CODECS[fmt.codec], channels: fmt.channels, rate: fmt.rate, bits: fmt.bits, blockAlign: fmt.blockAlign, container: magic };
  return {
    unchanged, problems, format, mode, frames, audioBytes: len, seconds: frames / fmt.rate,
    saidSeconds: said === MAX32 && !wide ? null : Math.floor(declared / fmt.blockAlign) / fmt.rate, // what the old header claimed (none for the placeholder 0xFFFFFFFF)
    kept: [...pre.filter((c) => c.id !== 'fmt ').map((c) => c.id), ...(tail || [])], dataAt,
    // parts: the new bytes and the ranges of the original, in order (the Blob is made of exactly these)
    outputs: outputs.map((o) => ({ size: o.size, frames: o.frames, seconds: o.frames / fmt.rate, parts: o.parts,
      get blob() { return unchanged ? null : (this._b ||= new Blob(o.parts.map((p) => p.bytes || blob.slice(p.from, p.to)), { type: 'audio/wav' })); } })),
  };
}

async function sameAsInput(r, parts) {
  let p = 0;
  for (const s of parts) {
    if (s.bytes) { const b = await r.read(p, s.bytes.length); if (b.length !== s.bytes.length || b.some((v, i) => v !== s.bytes[i])) return false; p += s.bytes.length; }
    else { if (s.from !== p) return false; p = s.to; }
  }
  return p === r.size;
}
