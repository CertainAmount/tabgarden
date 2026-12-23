// Repair WAV engine (src/wav-repair.js) in Node, on files made by research/repair-wav/make_cases.py (seed 1 unless
// WAV_SEED is set; WAV_BIG=1 adds the two files over 4 GiB). Every repaired copy is read by programs other than the
// tool: ffprobe (opens without an error, sample count), ffmpeg (the audio packets copied out have the SHA-256 the
// generator wrote down) and, for RIFF results on macOS, afinfo. Files that are already right must come back as
// "unchanged" with no copy; files to refuse must throw the expected code. Exit code 0 = all passed.
// After those: the lines of the table at the top of the engine by hand and faults put together, where a second reader
// written here must find the very sound the case was made of; the page's sentences; and both broken on purpose.
// WAV_MUTANTS=1 prints what found each change.
// Run: node tests/wav-repair.mjs   (needs python3, ffprobe, ffmpeg; afinfo on macOS)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert/strict'; import crypto from 'crypto';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import { definitionOf } from './source-cut.mjs';
import { linear } from './timing.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = await import(path.join(HERE, '../src/wav-repair.js')), { planRepair, quietEnd, exampleWav, WavError } = ENGINE;
const SEED = process.env.WAV_SEED || '1', BIG = process.env.WAV_BIG === '1';
const TMP = fs.mkdtempSync(path.join(process.env.WAV_TMP || os.tmpdir(), 'wav-test-'));
const SRC = path.join(TMP, 'in'), OUT = path.join(TMP, 'out'); fs.mkdirSync(OUT);
execFileSync('python3', [path.join(HERE, '../research/repair-wav/make_cases.py'), SEED, SRC, ...(BIG ? ['--big'] : [])], { stdio: 'ignore' });
const { cases } = JSON.parse(fs.readFileSync(path.join(SRC, 'cases.json'), 'utf8'));
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const csv = process.env.WAV_CSV ? [['file', 'fault', 'format', 'result', 'problems', 'out_files', 'out_bytes', 'expected_frames', 'ffprobe_frames', 'audio_sha256_same', 'afinfo_opens', 'kept_chunks', 'ms']] : null;

const ffFrames = (f) => { const o = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration_ts,sample_rate,channels', '-of', 'json', f], { encoding: 'utf8' })); return Number(o.streams[0].duration_ts); };
const ffErr = (f) => { const r = spawnSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', f], { encoding: 'utf8', maxBuffer: 1 << 24 }); return r.status ? 'exit ' + r.status + ' ' + r.stderr : r.stderr; };
const audioSha = (files) => new Promise((res, rej) => { // the audio packets of one or more files, in order, hashed as one stream
  const h = crypto.createHash('sha256'); let i = 0;
  const next = () => { if (i === files.length) return res(h.digest('hex'));
    const p = spawn('ffmpeg', ['-v', 'error', '-i', files[i++], '-map', '0:a', '-c', 'copy', '-f', 'data', '-']); p.stdout.on('data', (d) => h.update(d)); p.on('close', (c) => (c ? rej(new Error('ffmpeg ' + c)) : next())); };
  next(); });
const afinfo = (f) => { if (process.platform !== 'darwin') return 'n/a'; try { const o = execFileSync('afinfo', [f], { encoding: 'utf8' }); return /estimated duration/.test(o) ? 'yes' : 'no'; } catch { return 'no'; } };
// Node's fs.openAsBlob gives the size modulo 2^32 for files over 4 GiB (Node 24.22: 629,145,698 for a 4,924,112,994-byte
// file), so the big files are read through this instead, and their copies are written from the engine's parts
const fileLike = (f) => { const size = fs.statSync(f).size, fd = fs.openSync(f, 'r');
  const at = (a, b) => ({ size: b - a, slice: (x, y) => at(a + x, a + Math.min(y, b - a)), arrayBuffer: async () => { const buf = Buffer.alloc(b - a); fs.readSync(fd, buf, 0, b - a, a); return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length); } });
  return at(0, size); };
const saveParts = async (src, parts, dst) => { const w = fs.createWriteStream(dst);
  for (const p of parts) { if (p.bytes) { if (!w.write(p.bytes)) await new Promise((r) => w.once('drain', r)); continue; }
    if (p.to > p.from) for await (const c of fs.createReadStream(src, { start: p.from, end: p.to - 1, highWaterMark: 8 << 20 })) if (!w.write(c)) await new Promise((r) => w.once('drain', r)); }
  await new Promise((r) => w.end(r)); };
const saveBlob = async (blob, dst) => { const w = fs.createWriteStream(dst); for await (const c of blob.stream()) if (!w.write(c)) await new Promise((r) => w.once('drain', r)); await new Promise((r) => w.end(r)); };

const EXPECT_CODES = { // the problems each fault must report (others may be added, such as the RIFF size)
  'riff and data size 0': ['data0', 'riff'], 'riff and data size 0 (ffmpeg output, ends on the pad byte 0)': ['data0', 'riff', 'padGuess'], 'riff and data size 0xFFFFFFFF': ['dataFF', 'riff'], 'data size past the end, cut mid-frame': ['dataPast', 'partial', 'riff'],
  'data size past the end': ['dataPast', 'riff'], 'data size 0, LIST after the audio': ['data0', 'riff'], 'fmt chunk length wrong': ['chunk'], 'riff size wrong': ['riff'],
  'length of a chunk before the audio wrong': ['chunk'], 'RF64 ds64 sizes 0': ['data0', 'riff', 'frames'],
  'over 4 GiB, data size wrapped, LIST after the audio': ['dataWrap', 'big'], 'over 4 GiB, sizes 0': ['data0', 'big'],
};
for (const [name, c] of Object.entries(cases).sort()) {
  const file = path.join(SRC, name), blob = c.big ? fileLike(file) : await fs.openAsBlob(file);
  let t0 = Date.now();
  if (c.expect.startsWith('refused:')) {
    let err = null; try { await planRepair(blob); } catch (e) { err = e; }
    ok(err instanceof WavError, `${name}: refused with a WavError (${err})`);
    eq(err.code, c.expect.split(':')[1], `${name}: refusal code`);
    csv?.push([name, c.fault, '', 'refused:' + err.code, '', 0, 0, '', '', '', '', '', Date.now() - t0]);
    continue;
  }
  for (const big of c.big ? ['rf64', 'split'] : ['rf64']) {
    t0 = Date.now(); const p = await planRepair(blob, { big });
    const ms = Date.now() - t0; // reading the header and planning (not saving)
    eq(p.frames, c.frames, `${name}: frames`);
    eq(p.audioBytes, c.frames * c.block, `${name}: audio bytes`);
    if (c.expect === 'unchanged') {
      eq([p.unchanged, p.problems, p.outputs[0].blob], [true, [], null], `${name}: nothing to fix, no copy`);
      eq(ffFrames(file), c.frames, `${name}: control, ffprobe frames of the original`);
      csv?.push([name, c.fault, c.format, 'unchanged', '', 0, 0, c.frames, ffFrames(file), '', '', '', ms]);
      continue;
    }
    eq(p.unchanged, false, `${name}: needs a repair`);
    const codes = p.problems.map((x) => x.code);
    for (const k of EXPECT_CODES[c.fault]) ok(codes.includes(k), `${name}: problem ${k} in ${JSON.stringify(codes)}`);
    if (c.cut_bytes) eq(p.problems.find((x) => x.code === 'partial').bytes, c.cut_bytes, `${name}: incomplete frame bytes`);
    else ok(!codes.includes('partial'), `${name}: no incomplete frame`);
    for (const k of c.kept || []) ok(p.kept.includes(k), `${name}: chunk ${k} kept (${p.kept})`);
    const outs = [];
    for (const [i, o] of p.outputs.entries()) {
      const dst = path.join(OUT, `${name.replace('.wav', '')}-${big}-${i + 1}.wav`);
      if (c.big) await saveParts(file, o.parts, dst); else await saveBlob(o.blob, dst); outs.push(dst);
      eq(fs.statSync(dst).size, o.size, `${name}: size of copy ${i + 1}`);
      eq(ffErr(dst), '', `${name}: ffprobe errors on copy ${i + 1}`);
      eq(ffFrames(dst), o.frames, `${name}: ffprobe frames of copy ${i + 1}`);
      const magic = Buffer.alloc(4), fd = fs.openSync(dst, 'r'); fs.readSync(fd, magic, 0, 4, 0); fs.closeSync(fd);
      eq(magic.toString(), o.size - 8 > 0xffffffff || name.startsWith('rf64') ? 'RF64' : 'RIFF', `${name}: container of copy ${i + 1}`);
    }
    eq(p.outputs.reduce((a, o) => a + o.frames, 0), c.frames, `${name}: frames over all copies`);
    eq(await audioSha(outs), c.audio_sha256, `${name}: audio bytes the same (SHA-256 of the packets ffmpeg copies out)`);
    const af = outs.map(afinfo).join('/');
    if (p.mode === 'riff' || p.mode === 'split') ok(af.split('/').every((x) => x === 'yes' || x === 'n/a'), `${name}: afinfo opens the RIFF copy (${af})`);
    if (c.kept?.length) { const head = c.big ? '' : fs.readFileSync(outs.at(-1)).toString('latin1'); for (const k of c.big ? [] : c.kept) ok(head.includes(k), `${name}: ${k} in the copy`); }
    // the repaired copy, given again, needs nothing more
    if (!c.big) { const again = await planRepair(await fs.openAsBlob(outs[0])); eq([again.unchanged, again.problems], [true, []], `${name}: the copy needs no repair`); }
    csv?.push([name, c.fault, c.format, 'repaired:' + p.mode, codes.join(' '), outs.length, p.outputs.reduce((a, o) => a + o.size, 0), c.frames, p.outputs.reduce((a, o) => a + ffFrames(outs[p.outputs.indexOf(o)]), 0), 'yes', af, p.kept.join(' '), ms]);
    if (c.big) for (const f of outs) fs.rmSync(f);
  }
}
// a few hand-made edge cases
{
  const bytes = (...p) => new Blob(p.map((x) => (typeof x === 'string' ? new TextEncoder().encode(x) : x)));
  const le = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
  const fmt16 = new Uint8Array([1, 0, 1, 0, 0x44, 0xac, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0]);
  // only a fmt chunk, and data whose header is cut
  let e = null; try { await planRepair(bytes('RIFF', le(100), 'WAVE', 'fmt ', le(16), fmt16, 'da')); } catch (x) { e = x; }
  eq(e && e.code, 'nodata', 'no data chunk');
  // a chunk id that is not text before the audio
  e = null; try { await planRepair(bytes('RIFF', le(100), 'WAVE', 'fmt ', le(16), fmt16, new Uint8Array([0, 1, 2, 3, 9, 0, 0, 0]), new Uint8Array(64))); } catch (x) { e = x; }
  eq(e && e.code, 'structure', 'garbage where the next chunk should be');
  // a fmt chunk with 0 channels
  e = null; try { await planRepair(bytes('RIFF', le(100), 'WAVE', 'fmt ', le(16), new Uint8Array(16), 'data', le(4), new Uint8Array(4))); } catch (x) { e = x; }
  eq(e && e.code, 'nofmt', 'fmt of zeros');
  // a correct file with an odd-sized chunk before the audio whose pad byte is not 0: nothing to fix (the pad is kept)
  const odd = bytes('RIFF', le(4 + 24 + 12 + 8 + 8), 'WAVE', 'fmt ', le(16), fmt16, 'note', le(3), new Uint8Array([65, 66, 67, 0x55]), 'data', le(8), new Uint8Array(8));
  eq((await planRepair(odd)).unchanged, true, 'odd chunk with a pad byte of 0x55 is left as it is');
  // two data chunks, both with the right size: nothing to fix (the second is kept as a chunk, not read as audio)
  const two = bytes('RIFF', le(4 + 24 + 16 + 16), 'WAVE', 'fmt ', le(16), fmt16, 'data', le(8), new Uint8Array(8), 'data', le(8), new Uint8Array(8));
  { const p = await planRepair(two); eq([p.unchanged, p.audioBytes, p.kept], [true, 8, ['data']], 'two correct data chunks'); }
  // 2 bytes that are not a chunk after correct audio (fewer than one frame of 4 bytes): left as they are, nothing to fix
  const fmt4 = fmt16.slice(); fmt4[2] = 2; fmt4[12] = 4; // stereo 16-bit: 4-byte frames
  for (const riff of [4 + 24 + 16 + 2, 4 + 24 + 16]) { const p = await planRepair(bytes('RIFF', le(riff), 'WAVE', 'fmt ', le(16), fmt4, 'data', le(8), new Uint8Array(8), new Uint8Array([7, 9])));
    eq([p.unchanged, p.audioBytes], [true, 8], 'junk shorter than a frame after the audio, RIFF size ' + riff); }
  // a data size that is not a whole number of frames, with the rest of the last frame after it: repaired to whole frames
  for (const said of [3998, 3997, 3999]) { const p = await planRepair(bytes('RIFF', le(4 + 24 + 8 + said), 'WAVE', 'fmt ', le(16), fmt4, 'data', le(said), new Uint8Array(4000)));
    eq([p.unchanged, p.audioBytes], [false, 4000], 'data size ' + said + ' of 4000 bytes of 4-byte frames'); }
  // 8-bit mono, sizes 0, last byte 0 after an odd number of samples: the byte is the pad, and the line says so
  { const p = await planRepair(bytes('RIFF', le(0), 'WAVE', 'fmt ', le(16), new Uint8Array([1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]), 'data', le(0), new Uint8Array([5, 6, 7, 0])));
    eq([p.frames, p.problems.map((x) => x.code).includes('padGuess'), p.outputs[0].size], [3, true, 48], 'pad byte guessed and said'); }
  // a huge chunk count does not hang: 20,000 and 60,000 tiny JUNK chunks before the audio are refused, in time that
  // grows at most in step with the count (tests/timing.mjs: ratio under 5 for 3 times the chunks; 25,000 ms ceiling)
  const manyOf = (k) => { const many = new Uint8Array(8 * k); for (let i = 0; i < k; i++) many.set([0x4a, 0x55, 0x4e, 0x4b], 8 * i); return bytes('RIFF', le(0), 'WAVE', 'fmt ', le(16), fmt16, many, 'data', le(0), new Uint8Array(400)); }; // k chunks 'JUNK' of size 0
  const refusedHow = async (b) => { try { await planRepair(b); return 'read'; } catch (x) { return x.code; } };
  for (const k of [20000, 60000]) eq(await refusedHow(manyOf(k)), 'structure', `${k} chunks refused`);
  const lin = await linear(ok, { name: 'many chunks refused', make: (k) => { const b = manyOf(k); return () => refusedHow(b); }, sizes: [20000, 60000], ratio: 5, cap: 25000 });
  console.log(`many chunks refused: 20,000 ${lin.a.toFixed(1)} ms, 60,000 ${lin.b.toFixed(1)} ms`);
  // random bytes after a RIFF/WAVE start never throw anything but a WavError
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) & 255;
  for (let k = 0; k < 300; k++) {
    const body = new Uint8Array(40 + (k * 7) % 400); for (let i = 0; i < body.length; i++) body[i] = rnd();
    if (k % 3 === 0) body.set(new TextEncoder().encode('fmt '), 0), body.set(le(16), 4), body.set(fmt16, 8);
    if (k % 5 === 0) body.set(new TextEncoder().encode('data'), 24);
    try { const p = await planRepair(bytes('RIFF', le(rnd() * 999), 'WAVE', body)); ok(p.frames >= 0, 'fuzz ' + k); } catch (x) { ok(x instanceof WavError, `fuzz ${k}: ${x}`); }
  }
}
// ---------- the end of the audio, line by line (the table at the top of src/wav-repair.js) ----------
// Made here from sound the case knows: a copy is right when the sound a second reader (readBack, written from the format
// and sharing nothing with the engine) finds in it is that sound, byte for byte, and what the file holds besides is there.
const B = (...p) => Buffer.concat(p.map((x) => (typeof x === 'string' ? Buffer.from(x, 'latin1') : Buffer.from(x))));
const w32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }, w16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; }, w64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const chunk = (id, body, { size = body.length, pad = true } = {}) => B(id, w32(size), body, body.length & 1 && pad ? [0] : []);
const fmtOf = ({ tag = 1, ch = 2, rate = 48000, bits = 16, block = (ch * bits) / 8, bps = rate * block } = {}) => B(w16(tag), w16(ch), w32(rate), w32(bps), w16(block), w16(bits));
const noise = (n, seed) => { const b = Buffer.alloc(n); let s = (seed * 2654435761 + 1) >>> 0; for (let i = 0; i < n; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; b[i] = (s >>> 16) & 255; } if (n && !b[n - 1]) b[n - 1] = 0xc8; return b; };
const wavOf = (chunks, { riff, magic = 'RIFF', after = [] } = {}) => { const body = B(...chunks); return B(magic, w32(riff ?? body.length + 4), 'WAVE', body, after); };
const info = (text) => B('INFO', chunk('ICMT', B(text, [0])));
const v1 = B('TAG', Buffer.from('A field take'.padEnd(94, '\0')), Buffer.alloc(31)), v2 = B('ID3', [3, 0, 0, 0, 0, 0, 40], Buffer.from('TIT2\0\0\0\x0d\0\0\0A field take'.padEnd(40, '\0'), 'latin1'));

const v1Of = (title, artist = 'band') => B('TAG', title.padEnd(30, '\0'), artist.padEnd(30, '\0'), Buffer.alloc(30), '2026', Buffer.alloc(31));
const APE = (() => { const item = B(w32(4), w32(0), 'Title\0', 'take'), part = (flags) => B('APETAGEX', w32(2000), w32(item.length + 32), w32(1), w32(flags), Buffer.alloc(8)); return B(part(0xa0000000), item, part(0x80000000)); })();

// A strict second reader: the RIFF size (or the 64-bit one) gives the end, every chunk before it fits
function readBack(b) {
  const id = (o) => b.toString('latin1', o, o + 4), magic = id(0), wide = magic !== 'RIFF';
  assert.ok(['RIFF', 'RF64', 'BW64'].includes(magic) && id(8) === 'WAVE', 'readBack: start');
  let end = b.readUInt32LE(4) + 8, data64 = 0, ds = null;
  const out = { ids: [], sound: null, ds: null };
  if (wide) { assert.equal(id(12), 'ds64'); end = Number(b.readBigUInt64LE(20)) + 8; data64 = Number(b.readBigUInt64LE(28)); ds = Number(b.readBigUInt64LE(36)); }
  assert.ok(end <= b.length, `readBack: the RIFF size ends at ${end} of ${b.length}`);
  for (let p = 12; p < end;) {
    assert.ok(p + 8 <= end, 'readBack: a chunk header cut'); let n = b.readUInt32LE(p + 4); if (wide && id(p) === 'data' && n === 0xffffffff) n = data64;
    assert.ok(p + 8 + n <= end, `readBack: ${id(p)} of ${n} bytes goes past the end`);
    if (id(p) === 'data' && !out.sound) out.sound = b.subarray(p + 8, p + 8 + n); else out.ids.push([id(p), b.subarray(p + 8, p + 8 + n).toString('latin1')]);
    p += 8 + n + (n & 1);
  }
  return { ...out, ds, after: b.subarray(end) };
}

const A = noise(4000, 1), F = chunk('fmt ', fmtOf()), F8 = chunk('fmt ', fmtOf({ ch: 1, rate: 8000, bits: 8 })), D = (a = A, size = a.length) => chunk('data', a, { size });
const take = 'a long comment about this take', LIST = chunk('LIST', info(take)), vendor = chunk('ZZzz', noise(200, 3)), U = noise(1000, 5), odd = noise(999, 6);
const BAD = 0x7ffffff0; // a length no test file reaches
const rf = (magic, count, riff, size, a = A) => { const body = B('ds64', w32(28), w64(riff), w64(size), w64(count), w32(0), F, 'data', w32(0xffffffff), a); return B(magic, w32(0xffffffff), 'WAVE', body); };
// name (as in the record of 2026-12-23): the line of the table, the file, its sound, the chunks its copy holds, what is
// said (problems; then notes), same: no copy is made
const FAR = chunk('LIST', B('INFO', chunk('ICMT', Buffer.alloc(1572852, 65)))), LONG = noise(1200000, 5); // a chunk of 1.5 MiB; sound that reaches further back than is looked through
const HAND = {
  tail_truncated: { by: 'cutChunk', file: wavOf([F, D(), LIST]).subarray(0, -10), sound: A, ids: ['fmt ', 'LIST'], says: ['tailCut', 'riff'] },
  tail_truncated_data0: { by: 'foundCut', file: wavOf([F, D(A, 0), LIST], { riff: 0 }).subarray(0, -10), sound: A, ids: ['fmt ', 'LIST'], says: ['data0', 'tailCut', 'riff'] },
  tail_truncated_odd: { by: 'cutChunk', file: wavOf([F, D(), LIST]).subarray(0, -9), sound: A, ids: ['fmt ', 'LIST'], says: ['tailCut', 'riff'] },
  tail_cut_in_header: { by: 'cutChunk', file: wavOf([F, D(), LIST]).subarray(0, 44 + 4000 + 6), sound: A, ids: ['fmt '], says: ['riff'], notes: ['rest:other'] },
  tail_cut_in_name: { by: 'cutChunk', file: wavOf([F8, D(U), LIST]).subarray(0, 44 + 1000 + 2), sound: U, ids: ['fmt '], says: ['riff'], out: 2 },
  vendor_truncated: { by: 'cutChunk', file: wavOf([F, D(), vendor]).subarray(0, -10), sound: A, ids: ['fmt ', 'ZZzz'], says: ['tailCut', 'riff'] },
  vendor_then_list_truncated_data0: { by: 'foundCut', file: wavOf([F, D(A, 0), vendor, LIST], { riff: 0 }).subarray(0, -10), sound: A, ids: ['fmt ', 'ZZzz', 'LIST'], says: ['data0', 'tailCut', 'riff'], notes: ['ownName'] },
  list_then_extra: { by: 'cutChunk', file: wavOf([F, D(), LIST], { after: v1 }), sound: A, ids: ['fmt ', 'LIST'], notes: ['rest:id3'], same: true },
  list_then_noise_data0: { by: 'foundCut', file: wavOf([F, D(A, 0), LIST], { riff: 0, after: noise(77, 9) }), sound: A, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['rest:other'] },
  id3v1_after_riff: { by: 'tag', file: wavOf([F, D()], { after: v1 }), sound: A, ids: ['fmt '], notes: ['rest:id3'], same: true },
  id3v1_inside_riff: { by: 'tag', file: wavOf([F, D(), v1]), sound: A, notes: ['rest:id3'], same: true }, // (its RIFF size counts the tag: right as well, and kept)
  id3v2_after_riff: { by: 'tag', file: wavOf([F, D()], { after: v2 }), sound: A, ids: ['fmt '], notes: ['rest:id3'], same: true },
  id3v1_data0: { by: 'foundTag', file: wavOf([F, D(A, 0)], { riff: 0, after: v1 }), sound: A, ids: ['fmt '], says: ['data0', 'riff'], notes: ['foundTag', 'rest:id3'] },
  zeropad_after_riff: { by: 'zeros', file: wavOf([F, D()], { after: Buffer.alloc(8192) }), sound: A, ids: ['fmt '], notes: ['rest:zeros'], same: true },
  // a chunk after the audio that starts before the last 1 MiB counts as audio; what follows it is found, and how far was
  // looked is said, for a long recording with a small chunk after it too (there it is no fault: a note, the last one)
  far_LIST_LIST: { by: 'foundChunks', file: wavOf([F, D(A, 0), FAR, LIST], { riff: 0 }), sound: B(A, FAR), ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['tailSearched'] },
  far_LIST_tag: { by: 'foundTag', file: wavOf([F, D(A, 0), FAR], { riff: 0, after: v1 }), sound: B(A, FAR), ids: ['fmt '], says: ['data0', 'riff'], notes: ['foundTag', 'rest:id3', 'tailSearched'] },
  far_LIST_dataPast: { by: 'foundChunks', file: wavOf([F, D(A, 0xfffffff0), FAR, LIST], { riff: 0 }), sound: B(A, FAR), ids: ['fmt ', 'LIST'], says: ['dataPast', 'riff'], notes: ['tailSearched'] },
  far_LIST_alone: { by: 'toEnd', file: wavOf([F, D(A, 0), FAR], { riff: 0 }), sound: B(A, FAR), ids: ['fmt '], says: ['data0', 'tailUnsearched', 'riff'], notes: [] },
  long_sound_LIST: { by: 'foundChunks', file: wavOf([F, D(LONG, 0), LIST], { riff: 0 }), sound: LONG, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['tailSearched'] },
  long_sound_LIST_cut: { by: 'foundCut', file: wavOf([F, D(LONG, 0), LIST], { riff: 0 }).subarray(0, -10), sound: LONG, ids: ['fmt ', 'LIST'], says: ['data0', 'tailCut', 'riff'], notes: ['tailSearched'] },
  long_sound_right: { by: 'chunks', file: wavOf([F, D(LONG), FAR, LIST]), sound: LONG, ids: ['fmt ', 'LIST', 'LIST'], same: true },
  // a header a recorder updates: its two sizes agree and are too small, the audio goes on
  dataShort: { by: 'toEnd', file: wavOf([F, D(A, 1000)], { riff: 1036 }), sound: A, ids: ['fmt '], says: ['dataShort', 'riff'], notes: ['toEnd', 'stale'] },
  dataShort_LIST: { by: 'foundChunks', file: wavOf([F, D(A, 1000), LIST], { riff: 1036 }), sound: A, ids: ['fmt ', 'LIST'], says: ['dataShort', 'riff'] },
  // bytes nothing tells from audio: counted, and said
  noise_after_riff: { by: 'toEnd', file: wavOf([F, D()], { after: noise(400, 4) }), sound: B(A, noise(400, 4)), ids: ['fmt '], says: ['dataShort', 'riff'], notes: ['toEnd', 'stale'] },
  zerotail_data0: { by: 'toEnd', file: wavOf([F, D(B(A, Buffer.alloc(8000)), 0)], { riff: 0 }), sound: B(A, Buffer.alloc(8000)), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  // the pad byte of 8-bit mono before a chunk: 0 is taken as the pad and said, any other value is a sample
  u8even_data0_LIST: { by: 'foundChunks', file: wavOf([F8, D(U, 0), LIST], { riff: 0 }), sound: U, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'] },
  u8odd_data0_LIST: { by: 'foundChunks', file: wavOf([F8, D(odd, 0), LIST], { riff: 0 }), sound: odd, ids: ['fmt ', 'LIST'], says: ['data0', 'padGuess', 'riff'] },
  s24mono_odd_data0_LIST: { by: 'foundChunks', file: wavOf([chunk('fmt ', fmtOf({ ch: 1, bits: 24 })), D(noise(999, 8), 0), LIST], { riff: 0 }), sound: noise(999, 8), ids: ['fmt ', 'LIST'], says: ['data0', 'riff'] },
  s24mono_odd_pad_not_0: { by: 'foundChunks', file: wavOf([chunk('fmt ', fmtOf({ ch: 1, bits: 24 })), 'data', w32(0), noise(999, 8), [0x55], LIST], { riff: 0 }), sound: noise(999, 8), ids: ['fmt ', 'LIST'], says: ['data0', 'riff'] },
  frame9_partial_pad_LIST: { by: 'foundChunks', file: wavOf([chunk('fmt ', fmtOf({ ch: 3, bits: 24 })), 'data', w32(0), noise(9 * 21 + 2, 8), [0], LIST], { riff: 0 }), sound: noise(9 * 21 + 2, 8).subarray(0, 9 * 21), ids: ['fmt ', 'LIST'], says: ['data0', 'partial', 'riff'], out: 2 },
  midframe_cut: { by: 'toEnd', file: wavOf([F, D()]).subarray(0, 44 + 2002), sound: A.subarray(0, 2000), ids: ['fmt '], says: ['dataPast', 'partial', 'riff'], notes: ['toEnd'], out: 2 },
  odd_audio_no_pad: { by: 'chunks', file: wavOf([F8, chunk('data', odd, { pad: false }), LIST]), sound: odd, ids: ['fmt ', 'LIST'], says: ['noPad', 'riff'] },
  // a wrong length before the audio, with words in the chunk that look like the next one
  list_len_bad_text: { by: 'fileEnd', file: wavOf([F, chunk('LIST', info('backup data from card'), { size: BAD }), D()]), sound: A, ids: ['fmt ', 'LIST'], says: ['chunk'] },
  list_len_bad_text_data0: { by: 'toEnd', file: wavOf([F, chunk('LIST', info('backup data from card'), { size: BAD }), D(A, 0)], { riff: 0 }), sound: A, ids: ['fmt ', 'LIST'], says: ['chunk', 'data0', 'riff'], notes: ['toEnd'] },
  list_len_bad_adtl: { by: 'fileEnd', file: wavOf([F, chunk('LIST', B('adtl', chunk('labl', B(w32(1), 'one\0'))), { size: BAD }), D()]), sound: A, ids: ['fmt ', 'LIST'], says: ['chunk'] },
  list_len_bad_text_dataPast: { by: 'toEnd', file: wavOf([F, chunk('LIST', info('card data'), { size: BAD }), D(A, 13000)]), sound: A, ids: ['fmt ', 'LIST'], says: ['chunk', 'dataPast'], notes: ['toEnd'] },
  xml_len_bad_text_dataPast: { by: 'toEnd', file: wavOf([F, chunk('iXML', B('<BWFXML><NOTE>card data and fact sheet</NOTE></BWFXML>'), { size: BAD }), D(A, 13000)]), sound: A, ids: ['fmt ', 'iXML'], says: ['chunk', 'dataPast'], notes: ['toEnd'] },
  xml_len_bad_text: { by: 'fileEnd', file: wavOf([F, chunk('iXML', B('<BWFXML><NOTE>card data and fact sheet</NOTE></BWFXML>'), { size: BAD }), D()]), sound: A, ids: ['fmt ', 'iXML'], says: ['chunk'] },
  xml_and_list_len_bad: { by: 'fileEnd', file: wavOf([F, chunk('iXML', B('<BWFXML><NOTE>card data LIST</NOTE></BWFXML>'), { size: BAD }), chunk('LIST', info('more data here'), { size: BAD }), D()]), sound: A, ids: ['fmt ', 'iXML', 'LIST'], says: ['chunk', 'chunk'] },
  bext_len_bad_text: { by: 'fileEnd', file: wavOf([chunk('bext', B('session data'.padEnd(602, '\0'), 'A=PCM\r\n '), { size: BAD }), F, D()]), sound: A, ids: ['bext', 'fmt '], says: ['chunk'] },
  words_look_like_start: { by: 'toEnd', file: wavOf([F, chunk('ZZzz', B('card data\0\0\0\0 '), { size: BAD }), D(A, 0)], { riff: 0 }), sound: A, ids: ['fmt ', 'ZZzz'], says: ['chunk', 'data0', 'riff'], notes: ['startGuess', 'toEnd'] },
  oddchunk_nopad: { by: 'fileEnd', file: wavOf([F, chunk('LIST', B('INFOabc'), { pad: false }), D()]), sound: A, ids: ['fmt ', 'LIST'], says: ['noPad', 'riff'] },
  vendor_data0: { by: 'foundChunks', file: wavOf([F, D(A, 0), vendor], { riff: 0 }), sound: A, ids: ['fmt ', 'ZZzz'], says: ['data0', 'riff'], notes: ['ownName'] },
  vendor_data0_tag: { by: 'foundChunks', file: wavOf([F, D(A, 0), vendor], { riff: 0, after: v1 }), sound: A, ids: ['fmt ', 'ZZzz'], says: ['data0', 'riff'], notes: ['ownName', 'rest:id3'] },
  vendor_ok: { by: 'chunks', file: wavOf([F, D(), vendor]), sound: A, ids: ['fmt ', 'ZZzz'], same: true },
  short_rest: { by: 'shortRest', file: wavOf([F, D()], { after: [7, 9] }), sound: A, ids: ['fmt '], notes: ['rest:short'], same: true },
  BW64_ok: { by: 'fileEnd', file: rf('BW64', 1000, 4072, 4000), sound: A, ids: ['ds64', 'fmt '], ds: 1000, same: true },
  BW64_count0: { by: 'fileEnd', file: rf('BW64', 0, 4072, 4000), sound: A, ids: ['ds64', 'fmt '], ds: 0, same: true },
  BW64_zero: { by: 'toEnd', file: rf('BW64', 0, 0, 0), sound: A, ids: ['ds64', 'fmt '], ds: 0, says: ['data0', 'riff'], notes: ['toEnd'] },
  BW64_dummy_written_0: { by: 'toEnd', file: rf('BW64', 77, 0, 0), sound: A, ids: ['ds64', 'fmt '], ds: 0, says: ['data0', 'riff'], notes: ['toEnd'] },
  RF64_count0: { by: 'fileEnd', file: rf('RF64', 0, 4072, 4000), sound: A, ids: ['ds64', 'fmt '], ds: 1000, says: ['frames'] },
  RF64_zero: { by: 'toEnd', file: rf('RF64', 0, 0, 0), sound: A, ids: ['ds64', 'fmt '], ds: 1000, says: ['data0', 'riff', 'frames'], notes: ['toEnd'] },
  wide_container: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ bits: 20, block: 8 })), D()]), sound: A, ids: ['fmt '], same: true },
  bits0: { refused: 'fmtbad', file: wavOf([chunk('fmt ', fmtOf({ bits: 0, block: 4 })), D()]) },
  badalign: { refused: 'fmtbad', file: wavOf([chunk('fmt ', fmtOf({ block: 2, bps: 999 })), D()]) },
  badalign_backed: { refused: 'fmtbad', file: wavOf([chunk('fmt ', fmtOf({ block: 2 })), D()]) },
  align_odd: { refused: 'fmtbad', file: wavOf([chunk('fmt ', fmtOf({ block: 5 })), D()]) },
  // opened by ffprobe and afinfo, so not refused: a frame size and bytes per second that do not agree (said), 20-bit
  // stereo in 5 bytes, A-law and mu-law whose bits are those of the sound before coding
  align_wide_not_backed: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ block: 8, bps: 192000 })), D()]), sound: A, ids: ['fmt '], notes: ['byteRate'], same: true },
  b24in4_bps_wrong: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ bits: 24, block: 8, bps: 288000 })), D()]), sound: A, ids: ['fmt '], notes: ['byteRate'], same: true },
  b20_packed: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ bits: 20, block: 5 })), D()]), sound: A, ids: ['fmt '], same: true },
  alaw_bits16: { by: 'toEnd', file: wavOf([chunk('fmt ', fmtOf({ tag: 6, ch: 1, bits: 16, block: 1, rate: 8000 })), D(A, 0)], { riff: 0 }), sound: A, ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  mulaw_zero: { by: 'toEnd', file: wavOf([chunk('fmt ', fmtOf({ tag: 7, ch: 1, bits: 8, rate: 8000 })), D(A, 0)], { riff: 0 }), sound: A, ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  mulaw_bits14: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ tag: 7, ch: 1, bits: 14, block: 1, rate: 8000 })), D()]), sound: A, ids: ['fmt '], same: true },
  mulaw_bits0: { by: 'fileEnd', file: wavOf([chunk('fmt ', fmtOf({ tag: 7, ch: 1, bits: 0, block: 1, rate: 8000 })), D()]), sound: A, ids: ['fmt '], same: true },
  // too little of a cut chunk to read: left out of the copy (ffprobe refuses a LIST of 2 bytes)
  list_cut_2: { by: 'cutChunk', file: wavOf([F, D(), LIST]).subarray(0, 44 + 4000 + 10), sound: A, ids: ['fmt '], says: ['tailDrop', 'riff'], drop: 10 },
  bext_cut_300_data0: { by: 'foundCut', file: wavOf([F, D(A, 0), chunk('bext', B('session'.padEnd(602, '\0')))], { riff: 0 }).subarray(0, 44 + 4000 + 308), sound: A, ids: ['fmt '], says: ['data0', 'tailDrop', 'riff'], drop: 308 },
  list_then_bext_cut: { by: 'cutChunk', file: wavOf([F, D(), LIST, chunk('bext', Buffer.alloc(602, 65))]).subarray(0, -100), sound: A, ids: ['fmt ', 'LIST'], says: ['tailDrop', 'riff'], drop: 510 },
  // a name alone is no evidence: sound that holds the letters of a chunk name keeps its bytes
  name_in_last_bytes: { by: 'toEnd', file: wavOf([F, D(B(A, 'ab', 'smpl', 'c'.padEnd(2, 'd')), 0)], { riff: 0 }), sound: B(A, 'absmplcd'), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  name_in_sound: { by: 'toEnd', file: wavOf([F, D(B(A, 'fact', noise(4, 2), 'cue ', noise(60, 2), 'bext', noise(60, 5)), 0)], { riff: 0 }), sound: B(A, 'fact', noise(4, 2), 'cue ', noise(60, 2), 'bext', noise(60, 5)), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  name_off_frame: { by: 'toEnd', file: wavOf([F, D(B(A, 'x', 'LIST', w32(9000), 'INFO', noise(47, 2)), 0)], { riff: 0 }), sound: B(A, 'x', 'LIST', w32(9000), 'INFO', noise(47, 2)), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  tag_letters_in_zeros: { by: 'toEnd', file: wavOf([F, D(B(A, 'TAG', Buffer.alloc(125)), 0)], { riff: 0 }), sound: B(A, 'TAG', Buffer.alloc(125)), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  // pad bytes missing after chunks that follow the audio
  own_nopad_then_LIST: { by: 'chunks', file: wavOf([F, D(), chunk('ZZzz', B('xyz'), { pad: false }), LIST]), sound: A, ids: ['fmt ', 'ZZzz', 'LIST'], says: ['noPad', 'riff'] },
  xml_nopad_then_LIST_data0: { by: 'foundChunks', file: wavOf([F, D(A, 0), chunk('iXML', B('<a/'), { pad: false }), LIST], { riff: 0 }), sound: A, ids: ['fmt ', 'iXML', 'LIST'], says: ['data0', 'noPad', 'riff'] },
  xml_nopad_last: { by: 'chunks', file: wavOf([F, D(), chunk('iXML', B('<a/'), { pad: false })], { riff: 0 }), sound: A, ids: ['fmt ', 'iXML'], says: ['riff'] },
  xml_nopad_last_ok: { by: 'chunks', file: wavOf([F, D(), chunk('iXML', B('<a/'), { pad: false })]), sound: A, same: true }, // (nothing else is wrong: no copy for a missing last byte)
  odd_audio_last_riff_wrong: { by: 'fileEnd', file: wavOf([F8, chunk('data', odd, { pad: false })], { riff: 9 }), sound: odd, ids: ['fmt '], says: ['riff'] },
  // more lines of the table, at their edges
  zeros_then_sound: { by: 'toEnd', file: wavOf([F, D(B(A, Buffer.alloc(8192), A), 4000)], { riff: 4036 }), sound: B(A, Buffer.alloc(8192), A), ids: ['fmt '], says: ['dataShort', 'riff'], notes: ['toEnd', 'stale'] },
  u8odd_zeros_after: { by: 'zeros', file: wavOf([F8, D(odd)], { after: Buffer.alloc(5000) }), sound: odd, ids: ['fmt '], notes: ['rest:zeros'], same: true },
  whole_frame_after: { by: 'toEnd', file: wavOf([F, D()], { after: [7, 9, 1, 2] }), sound: B(A, [7, 9, 1, 2]), ids: ['fmt '], says: ['dataShort', 'riff'], notes: ['toEnd', 'stale'] },
  chunk_smaller_than_a_frame: { by: 'chunks', file: wavOf([chunk('fmt ', fmtOf({ ch: 6 })), D(noise(1200, 2)), chunk('JUNK', B())]), sound: noise(1200, 2), ids: ['fmt ', 'JUNK'], same: true },
  second_data_no_evidence: { by: 'toEnd', file: wavOf([F, D(), D()], { riff: 0, after: noise(76, 9) }), sound: B(A, D(), noise(76, 9)), ids: ['fmt '], says: ['dataShort', 'riff'], notes: ['toEnd'] },
  tag_after_part_of_a_frame: { by: 'tag', file: wavOf([F, D(noise(4002, 2))], { after: v1 }), sound: noise(4002, 2), ids: ['fmt '], notes: ['rest:id3'], same: true },
  RF64_table: { by: 'toEnd', file: B('RF64', w32(0xffffffff), 'WAVE', 'ds64', w32(40), w64(0), w64(0), w64(0), w32(1), 'big1', w64(7), F, 'data', w32(0xffffffff), A), sound: A, ids: ['ds64', 'fmt '], ds: 1000, dsLen: 40, says: ['data0', 'riff', 'frames'], notes: ['toEnd'] },
  // lengths before the audio that are off by a little, or land in words
  bext_len_3_short: { by: 'fileEnd', file: wavOf([chunk('bext', B('take'.padEnd(602, '\0'), 'A=PCM JUNKJUNKab'), { size: 615 }), F, D()]), sound: A, ids: ['bext', 'fmt '], says: ['chunk'] },
  xml_len_3_short: { by: 'fileEnd', file: wavOf([F, chunk('iXML', B('<a>', 'x'.repeat(30), '</a>o'), { size: 35 }), D()]), sound: A, ids: ['fmt ', 'iXML'], says: ['chunk'] },
  own_len_into_words: { by: 'toEnd', file: wavOf([F, chunk('ZZzz', B('the bextthe card'), { size: 4 }), D(A, 13000)]), sound: A, ids: ['fmt ', 'ZZzz'], says: ['chunk', 'dataPast'], notes: ['toEnd'] },
  data_size_of_letters: { by: 'toEnd', file: wavOf([F, 'data', 'yoyo', A]), sound: A, ids: ['fmt '], says: ['dataPast'], notes: ['toEnd'] }, // (four letters where the size is: the length of the fmt chunk before it is right)
  words_then_data_past: { by: 'toEnd', file: wavOf([F, chunk('ZZzz', B('take one data/\0'), { size: BAD }), D(A, 13000)]), sound: A, ids: ['fmt ', 'ZZzz'], says: ['chunk', 'dataPast'], notes: ['startGuess', 'toEnd'] },
  // words that cannot be told from a header (a size of 0 after "data" in a comment): the start is wrong, and the line says
  // that there is another place
  words_with_size_0: { by: 'foundChunks', wrongStart: true, file: wavOf([F, chunk('bext', B('take'.padEnd(602, '\0'), 'A=PCM JUNKdata', w32(0), '/LISTtake card '), { size: BAD }), D(A, 13000), LIST]), sound: A },
  list_len_into_entry: { by: 'fileEnd', file: wavOf([F, chunk('LIST', B('INFO', chunk('ICMT', B('one ', 'ABCD', w32(0x7f000001), '\0\0'))), { size: 16 }), D()]), sound: A, ids: ['fmt ', 'LIST'], says: ['chunk'] },
  // an ID3v1 tag after chunks: "TAG" and the first letter of the title are no name of a chunk, whatever the title is
  // (2026-12-23: with a title of 2 to 4 letters the next ones read as a size, and the copy wrote a length over them;
  // titles of any bytes: wrongTags below)
  ...Object.fromEntries(['Mix', 'song', 'Ex', 'Mi\r'].flatMap((t) => [
    [`tag_${t.trim()}_ok`, { by: 'cutChunk', file: wavOf([F, D(), LIST], { after: v1Of(t) }), sound: A, ids: ['fmt ', 'LIST'], notes: ['rest:id3'], same: true }],
    [`tag_${t.trim()}_data0`, { by: t === 'Mi\r' ? 'foundCut' : 'foundChunks', file: wavOf([F, D(A, 0), LIST], { riff: 0, after: v1Of(t) }), sound: A, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['rest:id3'] }]])),
  tag_after_vendor_riff_wrong: { by: 'cutChunk', file: wavOf([F, D(), vendor], { riff: 0, after: v1Of('Ex') }), sound: A, ids: ['fmt ', 'ZZzz'], says: ['riff'], notes: ['rest:id3'] },
  tag_long_title: { by: 'cutChunk', file: wavOf([F, D(), LIST], { riff: 0, after: B('TAG+', 'A'.padEnd(223, '\0'), v1Of('A')) }), sound: A, ids: ['fmt ', 'LIST'], says: ['riff'], notes: ['rest:id3'] },
  tag_long_title_data0: { by: 'foundChunks', file: wavOf([F, D(A, 0), LIST], { riff: 0, after: B('TAG+', 'A'.padEnd(223, '\0'), v1Of('A')) }), sound: A, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['rest:id3'] },
  tag_v2_after_LIST: { by: 'cutChunk', file: wavOf([F, D(), LIST], { riff: 0, after: v2 }), sound: A, ids: ['fmt ', 'LIST'], says: ['riff'], notes: ['rest:id3'] },
  tag_after_odd_audio: { by: 'tag', file: wavOf([F8, D(odd)], { after: v1Of('Mix') }), sound: odd, ids: ['fmt '], notes: ['rest:id3'], same: true },
  tag_after_odd_audio_nopad: { by: 'tag', file: wavOf([F8, chunk('data', odd, { pad: false })], { riff: 9, after: v1Of('Miw') }), sound: odd, ids: ['fmt '], says: ['riff'], notes: ['rest:id3'] }, // ("AGMi" one byte on, with a size that ends with the file)
  tag_after_pad: { by: 'cutChunk', file: wavOf([F, D(), chunk('iXML', B('<a/'))], { riff: 0, after: v1Of('Mix') }), sound: A, ids: ['fmt ', 'iXML'], says: ['riff'], notes: ['rest:id3'] },
  tag_after_nopad: { by: 'foundChunks', file: wavOf([F, D(A, 0), chunk('iXML', B('<a/'), { pad: false })], { riff: 0, after: v1Of('Mix') }), sound: A, ids: ['fmt ', 'iXML'], says: ['data0', 'riff'], notes: ['rest:id3'] },
  tag_after_nopad_whose_title_fits: { by: 'cutChunk', file: wavOf([F, D(), chunk('iXML', B('<a/'), { pad: false })], { riff: 0, after: v1Of('Ex') }), sound: A, ids: ['fmt ', 'iXML'], says: ['riff'], notes: ['rest:id3'] },
  nopad_before_a_cut_chunk: { by: 'foundCut', file: wavOf([F, D(A, 0), chunk('ZZzz', B('wxyz.'), { pad: false }), chunk('DISP', B('one take')), LIST], { riff: 0 }).subarray(0, -10), sound: A, ids: ['fmt ', 'ZZzz', 'DISP', 'LIST'], says: ['data0', 'tailCut', 'noPad', 'riff'], notes: ['ownName'] },
  tag_after_vendor_nopad: { by: 'foundChunks', file: wavOf([F, D(A, 0), chunk('ZZzz', B('wxyz.'), { pad: false })], { riff: 0, after: v1Of('Mix') }), sound: A, ids: ['fmt ', 'ZZzz'], says: ['data0', 'riff'], notes: ['ownName', 'rest:id3'] },
  tag_v2_after_nopad: { by: 'cutChunk', file: wavOf([F, D(), chunk('iXML', B('<a/'), { pad: false })], { riff: 0, after: v2 }), sound: A, ids: ['fmt ', 'iXML'], says: ['riff'], notes: ['rest:id3'] },
  // an APE tag after chunks (alone, and before an ID3v1 tag): no chunk, and its bytes stay
  ape_after_LIST: { by: 'cutChunk', file: wavOf([F, D(), LIST], { riff: 0, after: APE }), sound: A, ids: ['fmt ', 'LIST'], says: ['riff'], notes: ['rest:other'] },
  ape_and_tag_data0: { by: 'foundCut', file: wavOf([F, D(A, 0), LIST], { riff: 0, after: B(APE, v1Of('Mix')) }), sound: A, ids: ['fmt ', 'LIST'], says: ['data0', 'riff'], notes: ['rest:other'] },
  list_cut_8: { by: 'cutChunk', file: wavOf([F, D(), LIST]).subarray(0, 44 + 4000 + 16), sound: A, ids: ['fmt '], says: ['tailDrop', 'riff'], drop: 16 },
  // the name and size of a chunk as the last 8 bytes, none of its content: not told from sound
  name_and_size_last: { by: 'toEnd', file: wavOf([F, D(B(A, 'cue ', w32(28)), 0)], { riff: 0 }), sound: B(A, 'cue ', w32(28)), ids: ['fmt '], says: ['data0', 'riff'], notes: ['toEnd'] },
  // sound that reads as a chunk with a name not known: taken for one, and said
  own_names_data0: { by: 'foundChunks', file: wavOf([F, D(A, 0), chunk('abcd', B('wxyz')), LIST, chunk('ZZzz', noise(20, 2))], { riff: 0 }), sound: A, ids: ['fmt ', 'abcd', 'LIST', 'ZZzz'], says: ['data0', 'riff'], notes: ['ownName'] },
  many_wrong_lengths: { refused: 'structure', file: wavOf([F, ...Array.from({ length: 65 }, () => chunk('LIST', B('INFO'), { size: BAD })), D()]) },
  many_chunks_after: { refused: 'structure', file: wavOf([F, D(), ...Array.from({ length: 10001 }, () => chunk('JUNK', B()))]) },
  empty_recording: { refused: 'noaudio', file: wavOf([F, D(B()), LIST]) },
};
// What is wrong with the engine's answer for this file, or null. An error that is no WavError is not an answer: it is thrown on
async function wrongWith(engine, c) {
  let p;
  try { p = await engine.planRepair(new Blob([c.file])); } catch (e) { if (!(e instanceof engine.WavError)) throw e; return c.refused === e.code ? null : `refused: ${e.code} ${JSON.stringify(e.info)}`; }
  if (c.refused) return `not refused (${p.audioBytes} bytes)`;
  if (c.wrongStart) return p.notes.some((x) => x.code === 'startGuess') ? null : `the start taken (${p.dataAt}) is a guess and is not said`;
  const copy = p.unchanged ? c.file : Buffer.from(await p.outputs[0].blob.arrayBuffer());
  let got; try { got = readBack(copy); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; if (!(p.unchanged && c.sound.length === p.audioBytes)) return e.message; got = { sound: c.file.subarray(p.dataAt, p.dataAt + p.audioBytes), ids: null }; } // (a file taken as right whose RIFF size counts the tag after it)
  if (!got.sound.equals(c.sound)) return `sound of ${got.sound.length} bytes, not the ${c.sound.length} of the original`;
  if (p.audioBytes !== c.sound.length) return `said ${p.audioBytes} audio bytes`;
  if (c.ids && got.ids && got.ids.map((x) => x[0]).join() !== c.ids.join()) return `chunks ${got.ids.map((x) => x[0])}`;
  if (c.ds !== undefined && got.ds !== c.ds) return `ds64 count ${got.ds}`;
  if (c.by && p.by !== c.by) return `line ${p.by}`;
  if (p.unchanged !== !!c.same && c.same !== undefined) return `unchanged ${p.unchanged}`;
  if (c.says && p.problems.map((x) => x.code).join() !== c.says.join()) return `problems ${p.problems.map((x) => x.code)}`;
  const notes = p.notes.map((x) => x.code + (x.kind ? ':' + x.kind : ''));
  if (c.notes ? notes.join() !== c.notes.join() : c.by && notes.length) return `notes ${notes}`;
  for (const k of c.need || []) if (!notes.includes(k)) return `not said: ${k} (${notes})`;
  // an ID3v1 tag at the end of the file is there in the copy, byte for byte
  if (c.file.toString('latin1', c.file.length - 128, c.file.length - 125) === 'TAG' && !copy.subarray(-128).equals(c.file.subarray(-128))) return `the ID3v1 tag changed: ${JSON.stringify(copy.toString('latin1', copy.length - 128, copy.length - 116))}`;
  if (p.unchanged) return null;
  // nothing of the file after the start of the audio is lost without being said: what no part holds is counted
  let held = 0; for (const x of p.outputs[0].parts) if (x.to > x.from) held += x.to - x.from;
  const lost = c.file.length - p.dataAt - held, cut = p.problems.some((x) => x.code === 'tailCut') ? 8 : 0; // (the header written new for a chunk cut short)
  if (lost !== p.leftOut.audio + p.leftOut.name + p.leftOut.chunk + cut) return `${lost} bytes are not in the copy, ${JSON.stringify(p.leftOut)} said`;
  if (c.out !== undefined && p.leftOut.audio + p.leftOut.name !== c.out) return `${JSON.stringify(p.leftOut)} left out, not ${c.out}`;
  if ((c.drop || 0) !== p.leftOut.chunk && c.by) return `${p.leftOut.chunk} bytes of a cut chunk left out, not ${c.drop || 0}`;
  if (c.dsLen && got.ids[0][1].length !== c.dsLen) return `a ds64 chunk of ${got.ids[0][1].length} bytes`;
  if ((copy.length - got.after.length) % 2) return 'the last chunk has no pad byte';
  const again = await engine.planRepair(new Blob([copy]));
  if (!again.unchanged || again.audioBytes !== p.audioBytes) return `the copy is repaired again: ${again.problems.map((x) => x.code)} ${again.audioBytes}`;
  return null;
}

// a copy written and opened once by ffprobe (its answer, what it complains of, its sample count) and once by afinfo
const opens = (copy, f = path.join(OUT, 'opened.wav')) => { fs.writeFileSync(f, copy); const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=duration_ts', '-of', 'csv=p=0', f], { encoding: 'utf8' }); return [r.status, r.stderr, Number(r.stdout.trim()), afinfo(f)]; };
const OPEN = (frames) => [0, '', frames, process.platform === 'darwin' ? 'yes' : 'n/a'];

// ---------- faults two and three at a time ----------
// Every pair of: format, length, chunk before (with a wrong length or not), chunks after, header fault, end fault. The
// sound is known here; where a file holds nothing that tells its end (exact: false), the copy must hold the sound first,
// and the note that says how the end was taken.
function* combined({ part = 1 } = {}) {
  const formats = [['u8m', { ch: 1, bits: 8, rate: 8000 }], ['alaw', { tag: 6, ch: 1, bits: 8, rate: 8000 }], ['s16m', { ch: 1 }], ['s16s', {}], ['s24m', { ch: 1, bits: 24 }], ['s24s', { bits: 24 }], ['f64s', { tag: 3, bits: 64 }]];
  const pres = { none: null, text: ['LIST', info('raw data, fact and LIST from card')], adtl: ['LIST', B('adtl', chunk('labl', B(w32(1), 'data')), chunk('note', B(w32(1), 'one\0')))], xml: ['iXML', B('<BWFXML><NOTE>the data card</NOTE></BWFXML>')], bext: ['bext', B('field data'.padEnd(602, '\0'))], own: ['ZZzz', noise(31, 12)] };
  const tails = { none: [], list: [LIST], 'list+own': [LIST, vendor], 'own+list': [vendor, LIST], own: [vendor], odd: [chunk('LIST', info('odd one')), chunk('id3 ', v2)] };
  let k = 0;
  for (const [fk, f] of formats) for (const more of [0, 1]) for (const [pk, pre] of Object.entries(pres)) for (const len of pre ? ['right', 'wrong', 'zero'] : ['right'])
    for (const [tk, tail] of Object.entries(tails)) for (const head of ['right', 'riff', 'zero', 'ff', 'past', 'stale']) for (const end of ['clean', 'cut', 'stub', 'name', 'v1', 'v2', 'zeros', 'noise']) {
      if (k++ % part) continue;
      const block = ((f.ch || 2) * (f.bits || 16)) / 8, n = 60 + more, a = noise(n * block, k & 1023);
      const right = B(F, D(a), ...tail).length;
      const before = pre ? [chunk(pre[0], pre[1], { size: len === 'right' ? pre[1].length : len === 'wrong' ? BAD : 0 })] : [];
      const said = { zero: 0, ff: 0xffffffff, past: a.length + 9000, stale: 24 * block }[head] ?? a.length;
      const body = [chunk('fmt ', fmtOf(f)), ...before, D(a, said), ...tail], whole = B(...body).length + 4, start = B(...body.slice(0, -1 - tail.length)).length + 12 + 8;
      const riff = { zero: 0, ff: 0xffffffff, riff: whole + 1000, past: whole + 9000, stale: start - 8 + 24 * block }[head] ?? whole;
      const last = tail.length ? tail[tail.length - 1].length : 0, own = tk === 'own', pad = a.length & 1;
      let file = wavOf(body, { riff }), sound = a, exact = true; const said0 = head === 'right' || head === 'riff';
      if (['cut', 'stub', 'name'].includes(end)) {
        if (!tail.length) { file = file.subarray(0, -(20 + pad)); sound = a.subarray(0, a.length - 20); if (end !== 'cut') continue; sound = sound.subarray(0, sound.length - (sound.length % block)); if (fk === 's24m' && (a.length - 20 - 1) % block === 0 && !(a[a.length - 21])) continue; }
        else {
          const keep = { cut: last - 10, stub: 6, name: 2 }[end]; file = file.subarray(0, file.length - last + keep);
          const alone = tail.length === 1;
          if (end === 'cut') exact = own ? head === 'right' : true; // (a name not known, cut short: the RIFF size tells)
          else if (end === 'stub') exact = !own && (!alone || said0 || pad + keep < block); // (6 of the 8 bytes of one chunk's header: behind a header of no use they are not told from sound, and stay unless they are less than a frame)
          else exact = !alone || (said0 && !own) || (!said0 && pad + keep < block);
          if (own && end !== 'cut') exact = pad + keep < block || (said0 && keep < block);
          if (tk === 'own+list' && !said0 && end === 'name') exact = false; // (one chunk with a name not known, then two bytes)
        }
      } else if (end !== 'clean') {
        file = B(file, { v1, v2, zeros: Buffer.alloc(300), noise: noise(300, 77) }[end]);
        if (end === 'zeros') exact = tail.length ? !own || head === 'right' : head === 'right';
        if (end === 'noise') exact = tail.length ? !own || head === 'right' : false;
      }
      const ids = ['fmt ', ...(pre ? [pre[0]] : []), ...tail.slice(0, end === 'stub' || end === 'name' ? -1 : undefined).map((x) => x.toString('latin1', 0, 4))];
      yield { ids, name: `${fk}+${more} pre:${pk}/${len} after:${tk} header:${head} end:${end}`, exact, sound, file, right };
    }
}
async function wrongCombined(engine, c) {
  if (c.exact) return wrongWith(engine, { file: c.file, sound: c.sound, ids: c.ids });
  const p = await engine.planRepair(new Blob([c.file])), from = c.file.subarray(p.dataAt, p.dataAt + p.audioBytes);
  if (!from.subarray(0, c.sound.length).equals(c.sound)) return `the sound is not the start of the ${from.length} audio bytes`;
  return p.by === 'toEnd' && p.notes.some((x) => x.code === 'toEnd') ? null : `${p.by}: the end taken is not said (${p.notes.map((x) => x.code)})`;
}

{
  let hand = 0;
  for (const [name, c] of Object.entries(HAND)) { const w = await wrongWith(ENGINE, c); ok(!w, `${name}: ${w}`); hand++; }
  // the copies of the hand cases, read by ffprobe and (their sound) by ffmpeg
  const heard = []; // the sound of all of them by one run of ffmpeg (one run each took 5 s)
  for (const [name, c] of Object.entries(HAND)) { if (c.refused || c.same || c.wrongStart) continue;
    const p = await planRepair(new Blob([c.file])), f = path.join(OUT, `hand-${name}.wav`);
    eq(opens(Buffer.from(await p.outputs[0].blob.arrayBuffer()), f), OPEN(p.frames), `${name}: ffprobe and afinfo on the copy`); heard.push({ name, f, sound: c.sound }); }
  const sums = execFileSync('ffmpeg', ['-v', 'error', ...heard.flatMap((x) => ['-i', x.f]), ...heard.flatMap((x, k) => ['-map', `${k}:a:0`]), '-c', 'copy', '-f', 'streamhash', '-hash', 'sha256', '-'], { encoding: 'utf8' }).trim().split('\n');
  eq(sums.length, heard.length, 'one hash for each file'); for (const [k, x] of heard.entries()) eq(sums[k], `${k},a,SHA256=` + crypto.createHash('sha256').update(x.sound).digest('hex'), `${x.name}: the sound ffmpeg copies out`);
  ok(heard.length > 60, 'the copies of the hand cases heard');
  let all = 0, exact = 0, none = 0; // none: right files, no copy made
  for (const c of combined()) { const w = await wrongCombined(ENGINE, c); if (w) assert.fail(`${c.name}: ${w}`); all++; exact += c.exact; if ((await planRepair(new Blob([c.file]))).unchanged) { ok(c.exact, `${c.name}: no copy, with the end not told`); none++; } }
  eq([all, exact, none], [61822, 52094, 2436], 'combined faults: the numbers research/repair-wav/SOURCES.md gives');
  { const md = fs.readFileSync(path.join(HERE, '../research/repair-wav/SOURCES.md'), 'utf8'); for (const x of [all, exact, none, all - exact]) ok(md.includes(x.toLocaleString('en-US')), `SOURCES.md gives ${x}`); }
  { // a program killed while it wrote (research/repair-wav/stopped.py): the header has the sizes of the first piece of sound (the page: 0.050 s before, 1.700 s in the copy)
    const f = path.join(OUT, 'killed.wav'), sound = Buffer.alloc(163200); for (let i = 0; i < 81600; i++) sound.writeInt16LE((i * 7) % 20011 - 10005, i * 2);
    execFileSync('python3', [path.join(HERE, '../research/repair-wav/stopped.py'), f]);
    const file = fs.readFileSync(path.join(OUT, 'killed.wav')), p = await planRepair(new Blob([file])), copy = Buffer.from(await p.outputs[0].blob.arrayBuffer());
    eq([file.length, ffFrames(f), p.saidSeconds, p.seconds, p.frames], [163244, 2400, 0.05, 1.7, 81600], 'killed while writing: 0.050 s in ffprobe, 1.700 s of sound found');
    if (process.platform === 'darwin') ok(/estimated duration: 0\.050000 sec/.test(execFileSync('afinfo', [f], { encoding: 'utf8' })), 'killed while writing: 0.050 s in afinfo');
    ok(copy.subarray(44).equals(sound), 'killed while writing: every sample written is in the copy'); eq(opens(copy, path.join(OUT, 'killed-repaired.wav')), OPEN(81600), 'killed while writing: ffprobe and afinfo on the copy');
  }
  console.log(`faults together: ${hand} by hand; ${all} combined (${exact} with the sound exact, ${none} of them right files with no copy, ${all - exact} where the end cannot be told and is said)`);
}

// ID3v1 tags whose title and artist are made of any bytes, from none to 30, after sound and chunks of even and odd sizes
// with their pad bytes there or not: the copy holds the sound, the chunks and the same tag, and a right file gets no copy
const wrongTags = async (E) => {
  let s = 5; const r = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 12) % n; }, text = (n, any) => Buffer.from(Array.from({ length: n }, () => (any ? 1 + r(255) : [65 + r(26), 97 + r(26), 32 + r(95)][r(3)]))).toString('latin1');
  for (let k = 0; k < 1600; k++) {
    const pad = r(3) > 0, one = r(2), sound = one ? (r(2) ? U : odd) : A, chunks = [[LIST], [chunk('iXML', B('<a/'), { pad })], [vendor, chunk('ZZzz', B('wxyz.'), { pad })], [LIST, chunk('iXML', B('<a/>.'), { pad })], []][r(5)], wrong = r(3);
    const tag = B(r(6) ? '' : B('TAG+', text(r(4)).padEnd(223, '\0')), v1Of(text(r(3) ? r(5) : r(31), wrong !== 1 && !r(4)), text(1 + r(20)))), ids = ['fmt ', ...chunks.map((x) => x.toString('latin1', 0, 4))];
    const file = wavOf([one ? F8 : F, D(sound, wrong === 1 ? 0 : sound.length), ...chunks], { riff: wrong ? 0 : undefined, after: tag });
    const w = await wrongWith(E, { file, sound, ids, ...(wrong ? {} : { same: true }) }); if (w) return `tag ${k} (${['right', 'sizes 0', 'RIFF size 0'][wrong]}, ${ids}, pad ${pad}, title ${JSON.stringify(tag.toString('latin1', tag.length - 125, tag.length - 95))}): ${w}`;
  }
  return null;
};
eq(await wrongTags(ENGINE), null, 'ID3v1 tags of any title');

let wrongSplit = null; // the check of a split whose last part is full, for an engine
// ---------- files over 4 GiB without writing them ----------
// Only the bytes asked for are made: a header, sound that is a pattern of its place (no byte 0), what follows it
{
  const GiB4 = 0x100000000, N4 = GiB4 + 600 * 1048576, byteAt = (i) => 1 + ((i * 7 + Math.floor(i / 65536)) % 255);
  const virtual = (head, sound, tail) => { const size = head.length + sound + tail.length; let most = 0, total = 0;
    const slice = (a, b) => ({ arrayBuffer: async () => { b = Math.min(b, size); most = Math.max(most, b - a); total += b - a; const out = new Uint8Array(b - a); for (let i = a; i < b; i++) out[i - a] = i < head.length ? head[i] : i < head.length + sound ? byteAt(i - head.length) : tail[i - head.length - sound]; return out.buffer; } });
    return { size, slice, get most() { return most; }, get total() { return total; } }; };
  const head = (size, riff) => B('RIFF', w32(riff), 'WAVE', F, 'data', w32(size));
  const full = 2 * (Math.floor((0xffffffff - 12 - 24 - 8 - 2) / 4) * 4); // sound that fills two parts to the last frame when nothing follows it
  const rows = [['wrapped, two full parts, ID3 tag', full % GiB4, v1, 'tag', ['dataWrap', 'big'], full], ['wrapped', N4 % GiB4, B(), 'fileEnd', ['dataWrap', 'big']], ['wrapped, LIST', N4 % GiB4, LIST, 'chunks', ['dataWrap', 'big']], ['wrapped, LIST cut short', N4 % GiB4, LIST.subarray(0, -10), 'cutChunk', ['dataWrap', 'tailCut', 'big']], ['wrapped, ID3 tag', N4 % GiB4, v1, 'tag', ['dataWrap', 'big']],
    ['sizes 0', 0, B(), 'toEnd', ['data0', 'tailUnsearched', 'big']], ['sizes 0, LIST cut short', 0, LIST.subarray(0, -10), 'foundCut', ['data0', 'tailCut', 'big']]];
  for (const [name, said, tail, by, says, N = N4] of rows) for (const big of ['rf64', 'split']) {
    const f = virtual(head(said, said ? (N + 36) % GiB4 : 0), N, tail), p = await planRepair(f, { big });
    eq([p.by, p.audioBytes, p.dataAt, p.problems.map((x) => x.code), p.notes.some((x) => x.code === 'tailSearched')], [by, N, 44, says, by.startsWith('found')], `over 4 GiB, ${name}, ${big}`);
    const sound = p.outputs.flatMap((o) => o.parts.filter((x) => x.to && x.from < 44 + N)); let at = 44; for (const x of sound) { eq(x.from, at, `over 4 GiB, ${name}, ${big}: the parts of the sound follow each other`); at = x.to; }
    eq(at, 44 + N, `over 4 GiB, ${name}, ${big}: the parts hold the sound to its end`);
    if (big === 'split') for (const o of p.outputs) ok(o.size <= 0xffffffff, 'a part under 4 GiB'); else eq([p.mode, p.outputs.length], ['rf64', 1], 'one RF64 file');
    ok(f.most <= 1048576 && f.total < 4 * 1048576, `over 4 GiB, ${name}, ${big}: largest read ${f.most} bytes, ${f.total} in all`);
  }
  wrongSplit = async (E) => { const p = await E.planRepair(virtual(head(full % GiB4, (full + 36) % GiB4), full, v1), { big: 'split' }), o = p.outputs.find((x) => x.size > 0xffffffff); return o ? `a part of ${o.size} bytes` : null; };
  // the first letters of the space EBU 3306 reserves: a 28-byte JUNK chunk makes room for ds64, and is said
  { const f = virtual(B('RIFF', w32(0), 'WAVE', chunk('JUNK', Buffer.alloc(28)), F, 'data', w32(0)), N4, B()), p = await planRepair(f); eq([p.leftOut.reserved, p.kept], [28, []], 'the JUNK chunk ds64 replaces is said and not listed as kept'); }
}

// ---------- the end of the audio: zeros, silence of 8-bit audio ----------
{
  const plan = (c) => planRepair(new Blob([c])), counting = (buf) => { const b = new Blob([buf]); let total = 0; return { slice: (x, y) => { total += y - x; return b.slice(x, y); }, get total() { return total; } }; };
  const big = wavOf([F, D(B(noise(400000, 2), Buffer.alloc(3000000)))]), p = await plan(big);
  { const c = counting(wavOf([F, D(noise(3000000, 2))])), q = await quietEnd(c, await plan(wavOf([F, D(noise(3000000, 2))]))); eq([q.value, q.bytes, q.done, c.total], [null, 0, true, 4096], 'sound to the end: one read of 4 KiB'); }
  eq(await quietEnd(new Blob([big]), p), { value: 0, bytes: 3000000, done: true }, 'zeros at the end counted');
  { const q = await quietEnd(new Blob([big]), p, { limit: 1000000 }); ok(!q.done && q.bytes >= 1000000 && q.bytes < 3000000, 'a limit ends it early'); eq(await quietEnd(new Blob([big]), p, { q }), { value: 0, bytes: 3000000, done: true }, 'and it goes on from there'); }
  { const q = { value: undefined, bytes: 0, done: false }; let calls = 0; const e = await quietEnd(new Blob([big]), p, { q, pace: async () => { if (++calls === 3) throw new Error('stop'); } }).catch((x) => x); ok(e.message === 'stop' && !q.done && q.bytes > 0, 'stopped: what was seen is kept'); }
  { const q = { value: undefined, bytes: 0, done: false }, blob = new Blob([big]); await Promise.all([quietEnd(blob, p, { q }), quietEnd(blob, p, { q }), quietEnd(blob, p, { q, limit: 5000 })]); eq(q, { value: 0, bytes: 3000000, done: true }, 'asked for three times at once: counted once'); }
  { const q = { value: undefined, bytes: 0, done: false }, blob = new Blob([big]); let k = 0; const [a, b] = await Promise.allSettled([quietEnd(blob, p, { q, pace: async () => { if (++k === 2) throw new Error('stop'); } }), quietEnd(blob, p, { q })]); eq([a.status, b.status, q.bytes, q.done], ['rejected', 'fulfilled', 3000000, true], 'the first one stopped: the second goes on from there'); }
  for (const [what, f, value, bytes] of [['16-bit, all 0', wavOf([F, D(Buffer.alloc(4000))]), 0, 4000], ['8-bit, all 128', wavOf([F8, D(Buffer.alloc(1000, 128))]), 128, 1000], ['8-bit, all 0', wavOf([F8, D(Buffer.alloc(1000))]), 0, 1000], ['16-bit, bytes of 128', wavOf([F, D(Buffer.alloc(4000, 128))]), null, 0]])
    eq(await quietEnd(new Blob([f]), await plan(f)), { value, bytes, done: true }, what);
  // what a zero byte is in 8-bit audio, by ffmpeg: not the middle value
  for (const [tag, bits, level] of [[1, 8, -32768], [6, 8, -5504], [7, 8, -32124]]) { const f = path.join(OUT, `zero-${tag}.wav`); fs.writeFileSync(f, wavOf([chunk('fmt ', fmtOf({ tag, bits, ch: 1, rate: 8000 })), D(Buffer.alloc(100))])); eq(execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 's16le', '-']).readInt16LE(50), level, `a zero byte in format ${tag}`); }
}
{ // the example of the page: both sizes 0, one byte of a sample over
  const b = exampleWav(), p = await planRepair(new Blob([b]));
  eq([p.frames, p.seconds, p.saidSeconds, p.leftOut.audio, p.problems.map((x) => x.code)], [20000, 2.5, 0, 1, ['data0', 'partial', 'riff']], 'the example file');
  const f = path.join(OUT, 'example.wav'); fs.writeFileSync(f, Buffer.from(await p.outputs[0].blob.arrayBuffer())); eq([ffErr(f), ffFrames(f)], ['', 20000], 'the example repaired, by ffprobe');
}

// ---------- the sentences of the page (its own functions, as they are written there) ----------
const PAGE_SOURCE = fs.readFileSync(path.join(HERE, '../src/tools/repair-wav.js'), 'utf8');
const PAGE_NAMES = ['num', 'dur', 'cap', 'CH', 'what', 'PROBLEM', 'NOTE', 'lenLine', 'quietLine', 'points', 'noneLine', 'WHY', 'sentence', 'rawLink', 'rawHow'];
const UI_STRINGS = await (async () => { const { TOOLS, UI } = await import('../tools.mjs'); return { ...UI.en, ...TOOLS.find((t) => t.id === 'repair-wav').strings.en }; })();
const fmtText = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)); // src/common.js fmt (that module needs a page)
const pageOf = (source, engine = ENGINE) => new Function('T', 'fmt', 'WavError', 'document', `${PAGE_NAMES.map((x) => { const d = definitionOf(source, x); if (!d) throw new Error(`the page has no ${x}`); return d; }).join('\n')}\nreturn { ${PAGE_NAMES.join(', ')} };`)(UI_STRINGS, fmtText, engine.WavError, { documentElement: { lang: 'en' } });
// What is wrong with the page's sentences for the hand cases, or null
async function wrongPage(P) {
  const said = {};
  for (const [name, c] of Object.entries(HAND)) {
    let t;
    try { const p = await planRepair(new Blob([c.file])), q = await quietEnd(new Blob([c.file]), p); t = `${p.unchanged ? P.noneLine({ name: 'a.wav' }, p) : `${P.lenLine(p)} |`} ${P.points(p, false, q).join(' ')}`.trim(); }
    catch (e) { if (!(e instanceof WavError)) throw e; const l = P.rawLink(e); t = [P.sentence(e, { name: 'a.wav' }), P.rawHow(e), l ? `[${l.href}]` : ''].filter(Boolean).join(' '); }
    if (/\{\w+\}|undefined|NaN|\[object|null/.test(t)) return `${name}: ${t}`;
    said[name] = t;
  }
  const want = {
    tail_truncated: ['Length 0.021 s, as its old header said | ', 'The LIST chunk after the audio is cut short: it says 44 bytes, but the file ends 34 bytes into it, so its length is corrected.', 'the same 4,000 audio bytes: 0.021 s of PCM audio, 48,000 Hz, 16-bit, stereo.', 'Other chunks kept: LIST.', 'No byte counted as audio is left out.'],
    midframe_cut: ['Length 0.021 s → 0.010 s', 'The audio ends with 2 bytes of an incomplete sample frame.', 'Left out: the 2 bytes of the incomplete sample frame.', 'No chunk was found after the audio'],
    tail_cut_in_name: ['The last 2 bytes of the file, the first letters of the name of a chunk cut off there, are left out too.'],
    id3v1_after_riff: ['a.wav: nothing to fix. The sizes in its header agree with each other (0.021 s of PCM audio', 'The last 128 bytes of the file are an ID3 tag: they are not counted as audio and stay where they are.'],
    zeropad_after_riff: ['nothing to fix. The sizes in its header agree with each other', 'The last 8,192 bytes of the file are zeros that belong to no chunk (space that was set aside, or silence recorded after'],
    vendor_ok: ['nothing to fix. The sizes in its header match the file'],
    list_cut_2: ['The LIST chunk after the audio is cut short, and the 10 bytes left of it (name and length included) are too few to read, so they are left out', 'No byte counted as audio is left out.'],
    noise_after_riff: ['no chunk that this page can follow starts where it says the audio ends'],
    align_wide_not_backed: ['nothing to fix', 'says 192,000 bytes per second, and its sample rate and its 8-byte sample frames give 384,000: that value is left as it is, and the length here counts 8-byte frames.'],
    alaw_bits16: ['8-bit, mono'],
    list_then_noise_data0: ['Length 0.000 s → 0.021 s', 'The last 77 bytes of the file belong to no chunk'],
    short_rest: ['The last 2 bytes of the file are fewer than one sample frame'],
    dataShort: ['Length 0.005 s → 0.021 s', 'the 3,000 bytes after that point are taken as audio too'],
    zerotail_data0: ['The last 0.042 s of the audio are zeros'],
    u8odd_data0_LIST: ["it is kept as that chunk's pad byte and not counted as a sample"],
    list_len_bad_text: ['No usable length → 0.021 s', 'The LIST chunk says it is 2,147,483,632 bytes long, but the next chunk starts 34 bytes into it'],
    words_with_size_0: ['2 places after it look like the start of the audio; one of them is taken, so check the start of the copy.'],
    words_look_like_start: ['2 places after it look like the start of the audio'],
    oddchunk_nopad: ['The LIST chunk has an odd length and its pad byte is missing.'],
    vendor_data0: ['After the audio, 208 bytes read as a chunk with a name this page does not know (ZZzz), by their first 4 letters and the length after them: they are kept as a chunk and not counted as audio.', 'Other chunks kept: ZZzz.'],
    own_names_data0: ['After the audio, 40 bytes read as chunks with names this page does not know (abcd, ZZzz)'],
    list_cut_8: ['the 16 bytes left of it (name and length included) are too few to read'],
    id3v1_data0: ['The audio is taken to end where an ID3 tag starts.'],
    far_LIST_LIST: ['What follows the audio was looked for in the last 1 MiB of the file. A chunk after the audio that starts further back, if there is one, is counted as audio.'],
    far_LIST_alone: ['No chunk was found after the audio in the last 1 MiB of the file, so the audio is taken to run to the end (1,576,872 bytes); a chunk of more than 1 MiB after the audio, if there is one, is counted as audio.'],
    bits0: ['a format chunk whose values do not fit together (bits per sample 0, channels 2, bytes per sample frame 4)', 'rename a copy to end in .raw.', 'The audio starts at byte 44: enter 44 under “Skip bytes at the start” there.', '[/en/raw-pcm-to-wav/]'],
    many_wrong_lengths: ['more than 64 chunks with a wrong length before the audio'],
    many_chunks_after: ['more than 10,000 chunks after the audio'],
  };
  for (const [name, parts] of Object.entries(want)) for (const x of parts) if (!said[name].includes(x)) return `${name}: no "${x}" in: ${said[name]}`;
  // zeros and silence: from a second or a tenth of the audio on; a zero byte is not silence in 8-bit audio
  const quiet = async (f, q0) => { const p = await planRepair(new Blob([f])); return P.quietLine(p, q0 || (await quietEnd(new Blob([f]), p))); };
  const s16 = (sound, zeros) => wavOf([F, D(B(noise(sound, 3), Buffer.alloc(zeros)))]), law = (tag, v) => wavOf([chunk('fmt ', fmtOf({ tag, bits: 8, ch: 1, rate: 8000 })), D(B(noise(1000, 3), Buffer.alloc(9000, v)))]);
  const lines = [[await quiet(wavOf([F, D(Buffer.alloc(4000))])), 'The audio is 0.021 s of zeros from start to end: silence, with no sound in it.'], [await quiet(s16(4000, 192000)), 'The last 1.000 s of the audio are zeros: silence, or space that was set aside and not filled.'], [await quiet(s16(40000, 400)), ''], [await quiet(A && s16(4000, 0)), ''],
    [await quiet(s16(4000, 192000), { value: 0, bytes: 96000 * 2, done: false }), 'At least the last 1.000 s of the audio are zeros: silence, or space that was set aside and not filled.'],
    [await quiet(law(1, 0)), 'The last 1.125 s of the audio are zero bytes. In 8-bit PCM audio a zero byte is not silence: they play as one constant level.'], [await quiet(law(6, 0)), 'The last 1.125 s of the audio are zero bytes. In 8-bit A-law audio a zero byte is not silence: they play as one constant level.'],
    [await quiet(wavOf([chunk('fmt ', fmtOf({ tag: 1, bits: 8, ch: 1, rate: 8000 })), D(B(noise(240000, 3), Buffer.alloc(16000, 128)))])), 'The last 2.000 s of the audio are silence (128, the middle value of 8-bit audio).'],
    [await quiet(law(1, 128)), 'The last 1.125 s of the audio are silence (128, the middle value of 8-bit audio).'], [await quiet(law(7, 128)), '']];
  for (const [got, w] of lines) if (got !== w) return `quiet: "${got}" for "${w}"`;
  const err = (code, i) => new WavError(code, i), f = { name: 'a.wav' };
  if (!P.rawHow(err('nofmt', { dataAt: 28 })).endsWith('rename a copy to end in .raw. The audio starts at byte 28: enter 28 under “Skip bytes at the start” there.')) return 'nofmt: where its audio starts';
  if (!P.rawHow(err('nofmt')).endsWith('to end in .raw.') || P.rawHow(err('codec', { tag: 2 }))) return 'nofmt with no data chunk, codec';
  for (const [c, l] of [['notwav', true], ['nofmt', true], ['fmtbad', true], ['empty', false], ['codec', false], ['nodata', false], ['bigendian', false]]) if (!!P.rawLink(err(c)) !== l) return `link for ${c}`;
  return null;
}
{
  const src = fs.readFileSync(path.join(HERE, '../src/wav-repair.js'), 'utf8');
  eq(await wrongPage(pageOf(PAGE_SOURCE)), null, 'the sentences of the page');
  // the steps the page names are those Raw PCM to WAV shows
  { const { TOOLS } = await import('../tools.mjs'); ok(UI_STRINGS.wavRawSkip.includes(`“${TOOLS.find((t) => t.id === 'raw-pcm-to-wav').strings.en.pcmSkipLabel}”`), 'the box of Raw PCM to WAV by its label'); }
  { // and done as they say they give the sound back: that page takes no .wav by its name, and takes the renamed copy; with
    // the bytes skipped and the format of the recording it writes the audio this page could not
    const { TOOLS, FILE_TYPES } = await import('../tools.mjs'), { fileTypesJson } = await import('../scripts/file-types.mjs'), { planWav } = await import('../src/raw-pcm.js');
    const common = fs.readFileSync(path.join(HERE, '../src/common.js'), 'utf8'), json = fileTypesJson({ FILE_TYPES, TOOLS, toolsSource: fs.readFileSync(path.join(HERE, '../tools.mjs'), 'utf8'), commonSource: common });
    const mimeOf = new Function(`${['EXT_TYPE', 'FORMAT_LABEL', 'mimeOf'].map((x) => definitionOf(common, x)).join('\n').replace(/^export /gm, '')}\nObject.assign(EXT_TYPE, ${json}); return mimeOf;`)();
    const accept = TOOLS.find((t) => t.id === 'raw-pcm-to-wav').accept.split(','), takes = (name, type) => accept.includes(mimeOf({ name, type }));
    eq([['take.wav', 'audio/wav'], ['take.wav', ''], ['take.WAV', 'audio/x-wav'], ['take.bwf', ''], ['take.raw', '']].map((x) => takes(...x)), [false, false, false, false, true], 'Raw PCM to WAV: which names it takes');
    for (const [what, file] of [['no format chunk', wavOf([chunk('JUNK', Buffer.alloc(28)), D()])], ['a format chunk of zeros', wavOf([chunk('fmt ', Buffer.alloc(16)), D()])], ['0 bits', HAND.bits0.file]]) {
      const e = await planRepair(new Blob([file])).catch((x) => x), how = pageOf(PAGE_SOURCE).rawHow(e), skip = Number(/enter ([\d,]+) under/.exec(how)[1].replace(/,/g, '')), w = planWav(file.length, { type: 's16le', channels: 2, rate: 48000, skip });
      ok(/rename a copy to end in \.raw/.test(how), `${what}: the copy to rename`); ok(readBack(B(w.head, file.subarray(skip, skip + w.audio))).sound.equals(A), `${what}: the sound Raw PCM to WAV writes`);
    }
  }
  // every line of the table is a line of the code, and the other way round, and has a hand case of its name
  const table = [...src.slice(0, src.indexOf('export class WavError')).matchAll(/^\/\/ {4}([a-z][A-Za-z]+) {2,}\S/gm)].map((m) => m[1]).filter((x) => x !== 'line').sort(), code = [...new Set([...src.matchAll(/\bby(?: =|:) (?:f \? f\.by : )?'(\w+)'/g)].map((m) => m[1]))].sort();
  eq(table, code, 'the table of lines at the top of src/wav-repair.js and the code');
  eq([...new Set(Object.values(HAND).map((c) => c.by).filter(Boolean))].sort(), table, 'a hand case for each line of the table');
  // ---------- the checks above on an engine and a page broken on purpose ----------
  // Each change must be found by an answer that is wrong. An error the engine throws that is no WavError is a run that
  // failed, not a find: it ends this test.
  const swap = (text, name, a, b) => { ok(text.split(a).length === 2, `mutant ${name}: its text is once in the source`); return text.replace(a, () => b); };
  const engineOf = async (text, k) => { const f = path.join(TMP, `mutant-${k}.mjs`); fs.writeFileSync(f, text); return import(pathToFileURL(f).href); };
  const wrongEngine = async (E) => { for (const [name, c] of Object.entries(HAND)) { const w = await wrongWith(E, c); if (w) return `${name}: ${w}`; } for (const c of combined({ part: 53 })) { const w = await wrongCombined(E, c); if (w) return `${c.name}: ${w}`; } return wrongSplit(E); };
  eq(await wrongEngine(await engineOf(src, 'none')), null, 'the engine as it is passes what the mutants are given');
  const MUTANTS = [
    ['how far was looked not said with a chunk found', 'if (f && further) searched', 'if (false) searched'], ['how far was looked said for a short file', 'if (f && further) searched', 'if (f) searched'],
    ['chunk cut short not seen', 't.known || t.cut || (t.ids', '(t.ids'], ['tag not seen', "(await tagAt(r, from))) { by = 'tag'", "false) { by = 'tag'"], ['RIFF size alone believed', "agrees && (await onlyZeros(r, from))) { by = 'zeros'", "agrees) { by = 'zeros'"], ['zeros counted as audio', "agrees && (await onlyZeros(r, from))) { by = 'zeros'", "false) { by = 'zeros'"],
    ['no search for a chunk cut short', 'if (known && L - i - 8 >= bodySeen', 'if (false && L - i - 8 >= bodySeen'], ['names not known left out of the search', '(known ? n > 0 || whole(i) : other(i))) return', 'known) return'], ['names not known before a cut chunk', '(KNOWN.has(id) || other(k)) ? k', 'KNOWN.has(id) ? k'],
    ['pad byte taken whatever it is', 'if (zero || (f && block > 1))', 'if (zero || f)'], ['pad byte not said', 'guessed = zero && (block === 1 || !f)', 'guessed = zero && !f'], ['pad byte read as part of a frame', 'if (f && len & 1 && left && !(raw & 1))', 'if (false)'], ['missing pad byte not said', "if (len & 1 && w && !endPad) problems", 'if (false) problems'],
    ['LIST not followed by its entries', "if (id === 'LIST' && LIST_TYPES.includes(id4(b, 0))) {", 'if (false) {'], ['words taken for a size', 'if (s < 2 && textSize(b, t + 4)) s = 0;', ''], ['labl taken for a chunk', "&& !(id === 'LIST' && IN_LIST.has(s))", ''], ['right length before a broken one not trusted', 'if (!ok && !(await endsThere(r, pos, id, size))) {', 'if (!ok) {'], ['two starts not said', 'if (places > 1) notes', 'if (false) notes'],
    ['BW64 dummy kept', 'if (dummy) o.parts[1].bytes.fill(0, 24, 32);', ''], ['BW64 dummy read', "if (magic === 'RF64' && ds64.frames", 'if (ds64.frames'], ['0 bits', 'return bits > 0 && ', 'return '], ['frame too small', 'per >= Math.ceil(bits / 8) && ', ''], ['whole bytes per channel not asked', '(Number.isInteger(per) && per >=', '(per >='], ['packed frames refused', ' || f.blockAlign * 8 === bits * f.channels)', ')'], ['bits of A-law asked', '(f.codec === 6 || f.codec === 7 ? 8 : f.bits)', 'f.bits'], ['bytes per second not said', 'if (fmt.byteRate !== fmt.rate * block)', 'if (false)'],
    ['RIFF size not asked for an unknown chunk', 't.cut && nameLike(t.cut.id) && [', 'false && ['], ['end of the RIFF not asked', '(t.end === riffEnd || (await tagAt(r, t.end)))', '(await tagAt(r, t.end))'], ['first letters of a name', '(head.length < 4 && riffEnd', '(false && riffEnd'], ['letters left out not counted', 'name: stubBytes, chunk:', 'name: 0, chunk:'], ['stale header not said', 'if (!f && agrees) notes', 'if (false) notes'], ['end of the file not said', "else if (!f) notes.push({ code: 'toEnd' });", ''],
    ['length of the cut chunk kept', 'put32(h, 4, w.cut.is);', 'put32(h, 4, w.cut.said);'], ['bytes after the chunks inside the RIFF size', '(last ? chunkLen + cutPad + endAdd : 0) - 8, size', '(last ? chunkLen + cutPad + endAdd + restLen : 0) - 8, size'], ['zeros: the first piece read', '    p += b.length;\n    await r.pace', '    p = r.size;\n    await r.pace'], ['pad of the cut chunk lost', 'const cutPad = w && w.cut ? w.cut.is & 1 : 0;', 'const cutPad = 0;'], ['a data chunk as evidence', "w.known ||= KNOWN.has(id) && id !== 'data';", 'w.known ||= KNOWN.has(id);'],
    ['bytes after the last chunk not counted in a part', '- cutPad - restLen - 2) / block', '- cutPad - 2) / block'], ['ds64 table lost', 'rf64In ? Math.max(28, ds64.body.length) : 28;', '28;'], ['length of a LIST believed', 'return size > 4 && evenly(t) === evenly(size);', 'return size > 4;'], ['small chunk taken for loose bytes', ' && !(await headerAt(r, end + (c & 1), false))) {', ') {'], ['a whole frame taken for loose bytes', 'left > 0 && left < block', 'left > 0 && left <= block'], ['pad byte in the RIFF size', ' || riffEnd === dataAt + evenly(declared));', ');'],
    ['useless part of a chunk kept', 'if (w && w.cut && w.cut.is < (CUT_MIN[w.cut.id] || 1))', 'if (false)'], ['chunk left out not said', "if (dropped) problems.push", 'if (false) problems.push'], ['missing pad bytes not seen', '(to === r.size || (await noPadAt(r, to)))', 'false'], ['last pad byte not written', 'if (!unchanged && lastPad) await make(true);', ''],
    ['a tag at the end not set aside for the search', 'if (n) tag = L -= n;', ''],
    ['a missing pad byte before a tag no end', ' || tag >= 0);', ');'], ['a tag read as a chunk', 'if (r.size - w.end <= 355 && [w.end', 'if (false && [w.end'], ['a tag one byte on read as a chunk', '[w.end, w.end - 1].includes', '[w.end].includes'], ['a control byte in a tag', "for (let k = 3; k < 93; k++) { if (b[o + k] && b[o + k] < 0x20) return 0; letters", 'for (let k = 3; k < 93; k++) { letters'], ['tag with a long title', "(o >= 227 && id4(b, o - 227) === 'TAG+' ? 355 : 128)", '128'], ['missing pad byte before a tag', 'if (t === p || t === p + 1) return t === p; }', '}'], ['missing pad byte before an ID3v2 tag', ': !!(await tagAt(r, p)) && !(await tagAt(r, p + 1));', ': false;'],
    ['less of a LIST kept', 'LIST: 12,', 'LIST: 4,'], ['no content asked of a found chunk', 'if (known && L - i - 8 >= bodySeen(id, n) && looksLike', 'if (known && looksLike'], ['name not known not said', 'if (own.length) notes', 'if (false) notes'], ['chunks before a cut one not joined', 'first[to] = Math.min(first[to], start); on[to]', 'on[to]'], ['a missing pad byte between them', 'if (n & 1 && KNOWN.has(id4(b, to - 1))) on[to - 1]', 'if (false) on[to - 1]'], ['a right length said to lack a pad byte', 'if (size === g && size & 1) problems', 'if (size === g) problems'], ['a later place not said', 'if (best === 2) places = ', 'if (false) places = '],
    ['letters at the end as evidence', 'if (f.at !== from + i && whole(f.at - from)) return f; } // cut within', 'return f; } // cut within'], ['frames not asked for a found chunk', 'const f = cutAt(i); if (whole(f.at - from)) return f; }\n', 'const f = cutAt(i); return f; }\n'], ['an empty tag as evidence', 'return letters ? n : 0;', 'return n;'], ['name found by itself', '&& looksLike(id, n, b, i + 8)) {', ') {'],
    ['words after a name as a header', '&& !(next + 8 + after.size > r.size && textSize(await r.peek(next, 8), 4))', ''], ['letters of a name nearby', 'if (KNOWN.has(id4(near, k))) return false;', ';'], ['first of two sizes past the end', '(s === 1 && n < over)', 'false'],
    ['last byte of the sound lost', 'len = raw - (raw % block);', 'len = raw - (raw % block) - block;'],
  ];
  for (const [k, [name, a, b]] of MUTANTS.entries()) { const w = await wrongEngine(await engineOf(swap(src, name, a, b), k)); ok(w, `mutant "${name}" is not found`); if (process.env.WAV_MUTANTS) console.log(`mutant ${name} -> ${w}`); }
  const PAGE_MUTANTS = [
    ['what is wrong not said', "out.push(...p.problems.map((x) => cap(PROBLEM[x.code](x)) + '.'));", ''],
    ['one name not known', 'x.n === 1 ? T.wavNOwnName : T.wavNOwnNames', 'T.wavNOwnNames'],
    ['length before', "p.saidSeconds == null || p.problems.some((x) => x.code === 'chunk') ? null", 'p.saidSeconds == null ? null'], ['same length', 'was === now ? T.wavLenSame', 'false ? T.wavLenSame'], ['notes dropped', '...p.notes.map((x) => NOTE[x.code](x)), ', ''], ['zeros not said', ', quietLine(p, q)]', ']'], ['8-bit zeros as silence', 'if (p.format.bits === 8) return', 'if (false) return'], ['at least', 'q.done ? T.wavQuietEnd : T.wavQuietLeast, v)', 'T.wavQuietEnd, v)'],
    ['left out not said', "out.push(p.leftOut.audio ? fmt(p.leftOut.audio === 1 ? T.wavLeftOne : T.wavLeft, { n: num(p.leftOut.audio) }) : T.wavLeftNone);", ''], ['kept not said', 'if (p.kept.length) out', 'if (false) out'], ['another reason', 'tail: T.wavWhyTail, wrong: T.wavWhyWrong', 'tail: T.wavWhyWrong, wrong: T.wavWhyTail'], ['kind of the bytes after', 'zeros: T.wavNRestZeros', 'zeros: T.wavNRestId3'], ['link lost', "['notwav', 'nofmt', 'fmtbad']", "['notwav', 'fmtbad']"], ['copy to rename', 'T.wavRawName, ', ''], ['zeros after the audio match the file', "p.notes.some((x) => x.code === 'rest') ? T.wavNoneRest : T.wavNone", 'T.wavNone'], ['ten seconds', '!all && s < 1 &&', '!all && s < 10 &&'], ['no tenth', ' && q.bytes < p.audioBytes / 10', ''],
    ['place of the audio', 'e.info.dataAt ? fmt(T.wavRawSkip', 'false ? fmt(T.wavRawSkip'],
  ];
  for (const [name, a, b] of PAGE_MUTANTS) { const w = await wrongPage(pageOf(swap(PAGE_SOURCE, name, a, b))); ok(w, `page mutant "${name}" is not found`); if (process.env.WAV_MUTANTS) console.log(`page mutant ${name} -> ${w}`); }
  console.log(`mutants: ${MUTANTS.length} of the engine and ${PAGE_MUTANTS.length} of the page's sentences found, the unchanged ones pass`);
}
// chunk headers by the thousand after the audio (the search for them grew with the square of their number until
// 2026-12-23): refused over the limit, found under it
{
  const after = (k) => { const b = new Blob([wavOf([F8, D(noise(100, 4), 0), Buffer.from('JUNK\0\0\0\0'.repeat(k), 'latin1')], { riff: 0 })]); return async () => { try { return (await planRepair(b)).audioBytes; } catch (e) { return e.code; } }; };
  eq([await after(1000)(), await after(9000)(), await after(30000)()], [100, 100, 'structure'], 'chunks after the audio counted');
  const lin = await linear(ok, { name: 'chunk headers after the audio', make: after, sizes: [40000, 120000], ratio: 5, cap: 25000 });
  // known chunks that fit and never start on a whole sample frame (each was gone back from to the start until 2026-12-23)
  const off = (k) => { const b = new Blob([wavOf([F, D(B(noise(4000, 4), [0], ...Array(Math.floor(k / 16)).fill(B('fact', w32(4), Buffer.alloc(8))), [0, 0, 0]), 0)], { riff: 0 })]); return async () => { const p = await planRepair(b); return p.audioBytes; }; };
  eq(await off(16384)(), 4000 + 16384 + 4, 'chunks off the sample frames are sound');
  const lin2 = await linear(ok, { name: 'known chunks off the sample frames', make: off, sizes: [131072, 524288], ratio: 7, cap: 25000 });
  console.log(`known chunks off the sample frames: 128 KiB ${lin2.a.toFixed(1)} ms, 512 KiB ${lin2.b.toFixed(1)} ms`);
  console.log(`chunk headers after the audio: 40,000 ${lin.a.toFixed(1)} ms, 120,000 ${lin.b.toFixed(1)} ms`);
}

// ---------- every known chunk after the audio, cut at every byte ----------
// What is kept of a cut chunk must not keep the copy from opening: ffprobe refuses a file for a LIST of 0 to 3 bytes, for
// instance. Here every chunk name the engine knows (and one it does not) follows the audio and the file is cut after each
// of the first 64 bytes, of bytes 590 to 615 (where the fixed part of a bext ends) and of the last 9, and after every 11th
// between (2026-12-23: every byte took the whole test from 40 s to 69 s; 11 passes through each remainder of a frame), as
// RIFF and, for the names with a rule of their own, as RF64; with the sizes right and with sizes of 0. The copies are read
// by the strict reader above, and by ffprobe and afinfo at each place where the answer changes. WAV_CUTS=1: every byte of
// the first 700, each copy opened by both (over half an hour).
{
  const text = 'A field take. '.repeat(60), id3 = B('ID3', [3, 0, 0, 0, 0, 5, 40], ...Array.from({ length: 8 }, () => B('TIT2', [0, 0, 0, 70, 0, 0, 0], 'x'.repeat(69)))), xml = B('<?xml version="1.0"?><BWFXML><NOTE>', text, '</NOTE></BWFXML>');
  const bodies = { LIST: B('INFO', chunk('ICMT', B(text.slice(0, 300), [0])), chunk('ISFT', B(text.slice(0, 420), [0]))), 'LIST adtl': B('adtl', chunk('labl', B(w32(1), 'one\0')), chunk('note', B(w32(1), text, [0]))),
    bext: B('desc'.padEnd(256, '\0'), 'orig'.padEnd(64, '\0'), '2026-01-0110:00:00', Buffer.alloc(8), [1, 0], Buffer.alloc(254), 'A=PCM\r\n'.repeat(20)), 'cue ': B(w32(29), ...Array.from({ length: 29 }, (_, i) => B(w32(i), w32(i), 'data', w32(0), w32(0), w32(i)))),
    smpl: B(Buffer.alloc(28), w32(28), w32(0), Buffer.alloc(24 * 28)), 'id3 ': id3, 'ID3 ': id3, fact: w32(1000), inst: Buffer.from([60, 0, 0, 0, 127, 0, 127]), acid: Buffer.alloc(24), PEAK: B(w32(1), w32(0), Buffer.alloc(16)), chna: B(w16(2), w16(2), ...[1, 2].map((i) => B(w16(i), `ATU_0000000${i}AT_00031001_01AP_00031001`, [0]))),
    ...Object.fromEntries(['JUNK', 'junk', 'PAD ', 'FLLR'].map((x) => [x, Buffer.alloc(900)])), umid: Buffer.alloc(64, 7) };
  const known = [...definitionOf(fs.readFileSync(path.join(HERE, '../src/wav-repair.js'), 'utf8'), 'KNOWN').matchAll(/'([^']{4})'/g)].map((m) => m[1]).filter((x) => x !== 'fmt ' && x !== 'data');
  ok(known.length >= 40, 'the names the engine knows'); // (a second fmt or data chunk is no chunk after the audio to it)
  const S1 = noise(4000, 21), F1 = chunk('fmt ', fmtOf({ ch: 1, rate: 16000 })), every = process.env.WAV_CUTS === '1';
  const tells = ['LIST', 'id3 ', 'ID3 ', 'iXML', 'ixml', 'axml', '_PMX', 'bext', 'cue ', 'smpl', 'fact', 'inst', 'acid', 'PEAK', 'JUNK', 'junk', 'PAD ', 'FLLR']; // (names whose body can be told from sound: the others, cut short behind a header of no use, stay in the audio)
  const seen = new Set(); // copies already opened (the same bytes come from sizes of 0 and from right ones)
  let made = 0, opened = 0;
  for (const name of [...known, 'LIST adtl', 'ZZzz']) {
    const id = name.slice(0, 4), body = bodies[name] || xml, own = ['LIST', 'bext', 'chna', 'ZZzz'].includes(id);
    for (const wide of own ? [false, true] : [false]) for (const zero of [false, true]) {
      const ds = wide ? 36 : 0, start = 12 + ds + F1.length, whole = B(wide ? B('RF64', w32(0xffffffff), 'WAVE', 'ds64', w32(28), w64(zero ? 0 : 4 + 36 + F1.length + 8 + 4000 + 8 + body.length + (body.length & 1)), w64(zero ? 0 : 4000), w64(2000), w32(0)) : B('RIFF', w32(zero ? 0 : 4 + F1.length + 8 + 4000 + 8 + body.length + (body.length & 1)), 'WAVE'), F1, 'data', w32(wide ? 0xffffffff : zero ? 0 : 4000), S1, id, w32(body.length), body);
      const from = start + 8 + 4000 + 8, cuts = []; for (let n = 0; n < body.length; n++) if (n > body.length - 10 || (n <= 700 && (every || n <= 64 || (n >= 590 && n <= 615) || n % 11 === 0))) cuts.push(n);
      let last = null; const rows = [];
      for (const n of cuts) {
        const file = whole.subarray(0, from + n), p = await planRepair(new Blob([file])), copy = p.unchanged ? file : Buffer.from(await p.outputs[0].blob.arrayBuffer()), at = `${name}${wide ? ' RF64' : ''}${zero ? ' sizes 0' : ''} cut after ${n} bytes`;
        const got = p.unchanged ? null : readBack(copy), kept = p.kept.join(); made++;
        // the sound, and no more than what is said: the bytes of a chunk nothing tells from sound may follow it
        ok(p.audioBytes === 4000 || (zero && p.by === 'toEnd' && p.notes.some((x) => x.code === 'toEnd') && p.audioBytes <= 4000 + 8 + n && (n < 36 || !tells.includes(id))), `${at}: ${p.audioBytes} audio bytes (${p.by})`);
        if (got) { ok(got.sound.subarray(0, 4000).equals(S1), `${at}: the sound`); ok((copy.length - got.after.length) % 2 === 0, `${at}: an odd RIFF size`); }
        if (p.problems.some((x) => x.code === 'tailDrop')) eq([p.leftOut.chunk, copy.length], [8 + n, from - 8], `${at}: the chunk left out, and said`);
        const state = `${kept}/${p.problems.map((x) => x.code).filter((x) => x.startsWith('tail'))}/${p.by}`; rows.push({ n, state, copy, at, frames: p.frames });
      }
      const look = new Set(); for (const [k, r] of rows.entries()) if (every || !k || r.state !== rows[k - 1].state) look.add(k); // where the answer changes: the least of each
      look.add(rows.length - 1);
      for (const k of look) { const r = rows[k], h = crypto.createHash('sha256').update(r.copy).digest('hex'); if (seen.has(h)) continue; seen.add(h); eq(opens(r.copy), OPEN(r.frames), `${r.at}: ffprobe and afinfo on the copy`); opened++; }
    }
  }
  console.log(`chunks after the audio cut short: ${made} files, ${opened} copies opened by ffprobe and afinfo`);
}
if (csv) fs.writeFileSync(process.env.WAV_CSV, csv.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n');
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`wav-repair: ${n} checks passed (seed ${SEED}${BIG ? ', with the files over 4 GiB' : ''})`);
