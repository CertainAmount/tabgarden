// Node tests of Raw PCM to WAV's engine (src/raw-pcm.js), on the made-up files of research/raw-pcm-to-wav/
// make_samples.mjs (made again into a temporary folder):
//   A the estimates: the true reading of every made-up file first (24 of 24 when the rules were last changed, 2026-12-16;
//     this number may only go up) and in the first three
//   B the WAV: for every made-up file, read its own way, with skipped bytes and with a frame cut at the end: header +
//     bytes as the page puts them together, judged by research/raw-pcm-to-wav/check.py (a second reader in Python, and
//     Python's wave module), and, when they are installed, opened by ffprobe and afinfo (macOS); ffmpeg's decoding of
//     each WAV matches src/raw-pcm.js decode sample for sample (so the part the page plays is what the WAV holds)
//   C mu-law and A-law: decode of all 256 bytes equals Python's audioop.ulaw2lin / alaw2lin
//   D the refusals of planWav (each its own code, before anything is read) and its 4 GiB limit on a stated size
//   E the rate from a file's name
//   F change(): a swap twice is the bytes again, a part sample at the end is left as it is
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TYPES, LIMITS, planWav, decode, change, rankReadings, piecePlaces, rateFromName, lookAt, RawError, ulawValue, alawValue, clock } from '../src/raw-pcm.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(SITE, 'research/raw-pcm-to-wav');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rawpcm-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0 || spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
const out = [];

execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), tmp], { stdio: 'ignore' });
const truth = JSON.parse(fs.readFileSync(path.join(tmp, 'truth.json'), 'utf8'));
const FIRST_AT_LEAST = 24;

// ---------- A ----------
{
  let first = 0, top3 = 0;
  for (const t of truth) {
    const all = fs.readFileSync(path.join(tmp, t.file));
    const list = rankReadings(piecePlaces(all.length).map((p) => ({ at: p.at, bytes: all.subarray(p.at, p.at + p.length) })));
    const k = list.findIndex((x) => x.type === t.type && x.channels === t.channels);
    if (k === 0) first++;
    assert.ok(k >= 0 && k < 3, `A ${t.file}: the true reading ${t.type}/${t.channels} is ${k < 0 ? 'not listed' : `number ${k + 1}`}: ${list.slice(0, 3).map((x) => `${x.type}/${x.channels}`).join(' ')}`);
    top3++;
    // the page's own path (lookAt on a Blob) gives the same first reading
    const looked = await lookAt(new Blob([all]));
    assert.deepEqual([looked.readings[0].type, looked.readings[0].channels], [list[0].type, list[0].channels], `A ${t.file}: lookAt and rankReadings`);
  }
  assert.ok(first >= FIRST_AT_LEAST, `A: the true reading first for ${first} of ${truth.length} made-up files (at least ${FIRST_AT_LEAST})`);
  out.push(`A estimates: first ${first}/${truth.length}, in the first three ${top3}/${truth.length}`);
  { // the tie-break: 16-bit mono whose values stay in 0..120 has every high byte 0, so 8-bit stereo reads the same low
    // bytes as one channel (the same score) beside a silent one; the reading with sound in every channel goes first
    const N = 20000, b = new Uint8Array(N * 2);
    for (let i = 0; i < N; i++) b[i * 2] = Math.round(60 + 50 * Math.sin(i / 9) + 10 * Math.sin(i / 3.1));
    const r = rankReadings([{ at: 0, bytes: b }]);
    assert.ok(Math.abs(r[0].score - r.find((x) => x.type === 'u8' && x.channels === 2).score) < 1e-9, 'A tie: u8/2 scores the same');
    assert.equal(`${r[0].type}/${r[0].channels}`, 's16le/1', 'A tie: the reading with no silent channel first');
    out.push('A tie-break: no silent channel first');
  }
}

// ---------- B ----------
const wavOf = (raw, r) => {
  const plan = planWav(raw.length, r);
  const body = change(Uint8Array.from(raw.subarray(r.skip, r.skip + plan.audio)), plan.format.change, TYPES[r.type].bytes);
  return { plan, bytes: Buffer.concat([plan.head, body, plan.pad ? Buffer.alloc(1) : Buffer.alloc(0)]) };
};
{
  const cases = [];
  let n = 0;
  for (const t of truth) {
    const raw = fs.readFileSync(path.join(tmp, t.file));
    const fb = TYPES[t.type].bytes * t.channels;
    // as it is; 7 bytes skipped (another start) with the last frame cut (a part frame left out); an odd number of bytes
    const variants = [{ skip: 0, cut: 0 }, { skip: 7, cut: Math.max(1, fb - 1) }];
    for (const v of variants) {
      const rawFile = path.join(tmp, `in-${n}.raw`);
      const body = v.cut ? raw.subarray(0, raw.length - v.cut) : raw;
      fs.writeFileSync(rawFile, body);
      const r = { type: t.type, channels: t.channels, rate: t.rate, skip: v.skip };
      const { plan, bytes } = wavOf(body, r);
      assert.equal(bytes.length, plan.total, `B ${t.file}: planned size`);
      assert.equal(plan.dropped, (body.length - v.skip) % fb, `B ${t.file}: bytes past the last whole frame`);
      const wav = path.join(tmp, `out-${n}.wav`);
      fs.writeFileSync(wav, bytes);
      cases.push({ wav, raw: rawFile, ...r, frames: plan.frames, name: t.file });
      n++;
    }
  }
  // an odd data size (8-bit mono, odd length) to see the pad byte
  {
    const rawFile = path.join(tmp, 'odd.raw'); fs.writeFileSync(rawFile, Buffer.from(Array.from({ length: 1001 }, (_, i) => 128 + Math.round(100 * Math.sin(i / 10)))));
    const r = { type: 'u8', channels: 1, rate: 8000, skip: 0 };
    const { plan, bytes } = wavOf(fs.readFileSync(rawFile), r);
    assert.equal(plan.pad, 1, 'B odd: a pad byte');
    const wav = path.join(tmp, 'odd.wav'); fs.writeFileSync(wav, bytes);
    cases.push({ wav, raw: rawFile, ...r, frames: plan.frames, name: 'odd' });
  }
  // more channels than speaker positions (20) and more than 8 (12), from the 6-channel file read as 12 and 20 channels
  for (const ch of [12, 20]) {
    const src = truth.find((t) => t.channels === 6), raw = fs.readFileSync(path.join(tmp, src.file));
    const rawFile = path.join(tmp, `ch${ch}.raw`); fs.writeFileSync(rawFile, raw);
    const r = { type: src.type, channels: ch, rate: 48000, skip: 0 };
    const { plan, bytes } = wavOf(raw, r);
    const wav = path.join(tmp, `ch${ch}.wav`); fs.writeFileSync(wav, bytes);
    cases.push({ wav, raw: rawFile, ...r, frames: plan.frames, name: `${ch} channels` });
  }
  const list = path.join(tmp, 'cases.json');
  fs.writeFileSync(list, JSON.stringify(cases));
  const c = spawnSync('python3', ['-I', path.join(RES, 'check.py'), list], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const rows = c.stdout.trim().split('\n').map((l) => JSON.parse(l));
  for (const row of rows) assert.ok(row.ok, `B check.py ${row.wav}: ${row.problems.join('; ')}`);
  assert.equal(c.status, 0, 'B check.py: ' + c.stderr);
  assert.equal(rows.length, cases.length, 'B check.py: a line per WAV');
  out.push(`B WAV: ${rows.length} WAVs, check.py and Python's wave module find no problem`);
  if (has('ffprobe') && has('ffmpeg')) {
    let compared = 0;
    for (const k of cases) {
      const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-count_packets', '-of', 'json', k.wav]).toString()).streams[0];
      assert.equal(p.channels, k.channels, `B ffprobe ${k.name}: channels`);
      assert.equal(Number(p.sample_rate), k.rate, `B ffprobe ${k.name}: rate`);
      const want = { u8: 'pcm_u8', s8: 'pcm_u8', s16le: 'pcm_s16le', s16be: 'pcm_s16le', s24le: 'pcm_s24le', s24be: 'pcm_s24le', s32le: 'pcm_s32le', s32be: 'pcm_s32le', f32le: 'pcm_f32le', f32be: 'pcm_f32le', ulaw: 'pcm_mulaw', alaw: 'pcm_alaw' }[k.type];
      assert.equal(p.codec_name, want, `B ffprobe ${k.name}: codec`);
      // ffmpeg's samples (as 32-bit float) against this page's decode of the raw bytes
      if (k.channels <= 8) {
        const got = execFileSync('ffmpeg', ['-v', 'error', '-i', k.wav, '-f', 'f32le', '-c:a', 'pcm_f32le', '-'], { maxBuffer: 1 << 28 });
        const raw = fs.readFileSync(k.raw);
        const plan = planWav(raw.length, k);
        const mine = decode(raw.subarray(k.skip, k.skip + plan.audio), k.type, k.channels, plan.frames);
        const theirs = new Float32Array(got.buffer, got.byteOffset, got.length / 4);
        assert.equal(theirs.length, mine.length, `B ffmpeg ${k.name}: number of samples`);
        let worst = 0;
        for (let i = 0; i < mine.length; i++) { const a = mine[i], b = theirs[i]; if (Number.isNaN(a) && Number.isNaN(b)) continue; worst = a === b ? worst : Math.max(worst, Number.isFinite(a - b) ? Math.abs(a - b) : Infinity); } // (a float file read from another byte: NaN in both, infinities the same)
        // 8-bit: ffmpeg scales u8 by 1/128 too; mu-law and A-law through 16-bit; 32-bit int to float rounds
        assert.ok(worst <= 1e-6, `B ffmpeg ${k.name}: samples differ by up to ${worst}`);
        compared++;
      }
    }
    out.push(`B ffprobe: ${cases.length} WAVs with the expected codec, channels and rate; ffmpeg's samples equal this page's decode in ${compared}`);
  } else out.push('B ffprobe/ffmpeg: not installed here, not run');
  if (process.platform === 'darwin' && has('afinfo')) {
    let opened = 0;
    for (const k of cases) {
      const r = spawnSync('afinfo', [k.wav], { encoding: 'utf8' });
      assert.equal(r.status, 0, `B afinfo ${k.name}: ${r.stderr || r.stdout}`);
      const m = /(\d+) ch,\s+(\d+) Hz/.exec(r.stdout);
      assert.ok(m && Number(m[1]) === k.channels && Number(m[2]) === k.rate, `B afinfo ${k.name}: ${r.stdout.split('\n').find((l) => /Data format/.test(l))}`);
      opened++;
    }
    out.push(`B afinfo: ${opened} WAVs opened with the expected channels and rate`);
  } else out.push('B afinfo: not on this system, not run');
}

// ---------- C ----------
{
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  for (const [kind, fn] of [['ulaw', ulawValue], ['alaw', alawValue]]) {
    const py = execFileSync('python3', ['-I', '-W', 'ignore', '-c', `import sys,audioop\nsys.stdout.buffer.write(audioop.${kind === 'ulaw' ? 'ulaw2lin' : 'alaw2lin'}(sys.stdin.buffer.read(),2))`], { input: all });
    for (let i = 0; i < 256; i++) assert.equal(fn(i), py.readInt16LE(i * 2), `C ${kind} byte ${i}`);
    const d = decode(all, kind, 1, 256);
    for (let i = 0; i < 256; i++) assert.equal(d[i], py.readInt16LE(i * 2) / 32768, `C ${kind} decode ${i}`);
  }
  out.push('C mu-law and A-law: 256 of 256 bytes each equal to audioop');
}

// ---------- D ----------
{
  const code = (f) => { try { f(); return 'none'; } catch (e) { assert.ok(e instanceof RawError, String(e)); return e.code; } };
  const r = { type: 's16le', channels: 2, rate: 44100, skip: 0 };
  assert.equal(code(() => planWav(0, r)), 'skip');
  assert.equal(code(() => planWav(3, r)), 'empty');
  assert.equal(code(() => planWav(100, { ...r, skip: 100 })), 'skip');
  assert.equal(code(() => planWav(100, { ...r, skip: -1 })), 'skip');
  assert.equal(code(() => planWav(100, { ...r, rate: LIMITS.rateMin - 1 })), 'rate');
  assert.equal(code(() => planWav(100, { ...r, rate: LIMITS.rateMax + 1 })), 'rate');
  assert.equal(code(() => planWav(100, { ...r, rate: 44100.5 })), 'rate');
  assert.equal(code(() => planWav(100, { ...r, channels: LIMITS.channels + 1 })), 'channels');
  assert.equal(code(() => planWav(100, { ...r, channels: 0 })), 'channels');
  // each limit itself is taken (limits.csv tried: yes)
  assert.equal(code(() => planWav(128, { ...r, channels: LIMITS.channels })), 'none');
  assert.equal(code(() => planWav(100, { ...r, rate: LIMITS.rateMin })), 'none');
  assert.equal(code(() => planWav(100, { ...r, rate: LIMITS.rateMax })), 'none');
  assert.deepEqual([LIMITS.channels, LIMITS.rateMin, LIMITS.rateMax, LIMITS.wav], [32, 1000, 768000, 4294967295], 'the limits of research/raw-pcm-to-wav/limits.csv');
  assert.equal(code(() => planWav(100, { ...r, type: 'f64le' })), 'type');
  // the 4 GiB of a RIFF WAV: the largest audio that fits, and one frame more (sizes only: nothing is read)
  const head = planWav(4, r).head.length;
  const fits = Math.floor((LIMITS.wav + 8 - head) / 4) * 4;
  assert.equal(planWav(fits, r).total, head + fits);
  assert.ok(planWav(fits, r).total - 8 <= LIMITS.wav);
  assert.equal(code(() => planWav(fits + 4, r)), 'too-big');
  try { planWav(fits + 4, r); } catch (e) { assert.equal(e.info.limit, 4294967295); assert.equal(e.info.total, head + fits + 4); assert.equal(e.info.size, head + fits + 4 - 8); }
  out.push('D refusals: empty, skip, rate, channels, type, too-big (4 GiB) each with its own code');
}

// ---------- E ----------
{
  const T = [['call-16k.raw', 16000], ['voice_8kHz.pcm', 8000], ['take 44.1kHz.raw', 44100], ['mic-48000.raw', 48000], ['x_22050hz.bin', 22050], ['tts-24k-mono.pcm', 24000], ['song44k.raw', null], ['a-11k.raw', 11025], ['b_44k.raw', 44100], ['rec-2024.raw', null], ['take-1.raw', null], ['16000.raw', 16000], ['v9.raw', null], ['x-96000hz-2ch.raw', 96000], ['s16le_48k_2ch.raw', 48000]];
  for (const [name, rate] of T) assert.equal((rateFromName(name) || {}).rate ?? null, rate, `E ${name}`);
  out.push(`E rate from the name: ${T.length} names`);
}

// ---------- F ----------
{
  const b = Uint8Array.from({ length: 25 }, (_, i) => i);
  for (const n of [2, 3, 4]) { const x = change(Uint8Array.from(b), 'swap', n); assert.notDeepEqual(x, b); assert.deepEqual(change(x, 'swap', n), b, `F swap ${n}`); if (25 % n) assert.equal(x[24], 24, `F swap ${n} keeps a part sample at the end`); }
  assert.deepEqual(change(Uint8Array.from([0, 0x7f, 0x80, 0xff]), 'sign', 1), Uint8Array.from([0x80, 0xff, 0, 0x7f]));
  out.push('F change: swap and sign');
}

{ // G clock(): rounded to the millisecond before minutes are taken (the page's times; 59.9996 s was 0:60.000, review 2026-12-16)
  assert.equal(clock(59.9996), '1:00.000'); assert.equal(clock(3599.9996), '1:00:00.000'); assert.equal(clock(6.5314), '0:06.531'); assert.equal(clock(3725.25), '1:02:05.250');
  out.push('G clock: times rounded to the millisecond');
}
console.log(out.join('\n'));
