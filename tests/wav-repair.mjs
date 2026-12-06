// Repair WAV engine (src/wav-repair.js) in Node, on files made by research/repair-wav/make_cases.py (seed 1 unless
// WAV_SEED is set; WAV_BIG=1 adds the two files over 4 GiB). Every repaired copy is read by programs other than the
// tool: ffprobe (opens without an error, sample count), ffmpeg (the audio packets copied out have the SHA-256 the
// generator wrote down) and, for RIFF results on macOS, afinfo. Files that are already right must come back as
// "unchanged" with no copy; files to refuse must throw the expected code. Exit code 0 = all passed.
// Run: node tests/wav-repair.mjs   (needs python3, ffprobe, ffmpeg; afinfo on macOS)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert/strict'; import crypto from 'crypto';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { planRepair, WavError } = await import(path.join(HERE, '../src/wav-repair.js'));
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
if (csv) fs.writeFileSync(process.env.WAV_CSV, csv.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n');
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`wav-repair: ${n} checks passed (seed ${SEED}${BIG ? ', with the files over 4 GiB' : ''})`);
