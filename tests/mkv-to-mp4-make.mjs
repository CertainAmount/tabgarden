#!/usr/bin/env node
// The test files of MKV to MP4 for the browser tests, written into <dir>: the made-up Matroska files of the Node test
// (research/mkv-to-mp4/make_samples.mjs, written apart from the engine), files to refuse, and expected.json: for each
// file, its track table, the frames counted, and the SHA-256 and size of both MP4s as src/mkv-remux.js makes them in
// Node (the page must give the same bytes), or its refusal code. With ffmpeg installed, also f01-av1-flac.mkv (AV1 and
// FLAC from ffmpeg's test picture and a tone: the Chromium of the tests plays it). With --heavy, also heavy/big.mkv
// (600,000 frames, about 52 MB: read for a while, counted in MiB), heavy/over-frames.mkv (one frame over the 3,000,000
// this page keeps, in laced blocks of 256 one-byte frames: about 3 MB) and heavy/next.mkv.
// Usage: node tests/mkv-to-mp4-make.mjs <dir> [--heavy]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2], heavy = process.argv.includes('--heavy');
if (!dir) { console.error('usage: mkv-to-mp4-make.mjs <dir> [--heavy]'); process.exit(2); }
const G = await import(pathToFileURL(path.join(here, '..', 'research/mkv-to-mp4/make_samples.mjs')).href);
const R = await import(pathToFileURL(path.join(here, '..', 'src/mkv-remux.js')).href);
const { sizeOf, u8, cat } = await import(pathToFileURL(path.join(here, 'mkv-build.mjs')).href);
fs.mkdirSync(dir, { recursive: true });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const expected = {};

async function bytesOf(file, plan) {
  if (plan.layout === 'inplace') return new Uint8Array(await R.mp4Blob(file, plan).arrayBuffer());
  const parts = []; for await (const c of R.compactChunks(file, plan)) parts.push(c);
  return cat(...parts);
}
const put = async (name, bytes) => {
  fs.writeFileSync(path.join(dir, name), bytes);
  const file = new Blob([bytes]);
  try {
    const m = await R.openMkv(file), table = R.carryTable(m), sc = await R.scanMkv(file, m);
    const e = { table: table.map(({ number, kind, codec, carry, why, mp4 }) => ({ number, kind, codec, carry, why, mp4 })), samples: sc.samples, chapters: m.chapters, attachments: m.attachments };
    for (const layout of ['inplace', 'compact']) {
      const plan = await R.planMp4(file, m, sc, { layout }), out = await bytesOf(file, plan);
      e[layout] = { size: out.length, sha: sha(out), tracks: plan.tracks.map((t) => ({ number: t.number, mp4: t.mp4, samples: t.samples, enabled: t.enabled })), marks: plan.notes.subtitleMarks };
    }
    expected[name] = e;
  } catch (err) { expected[name] = { refused: err.code || String(err) }; }
};

const all = G.samples();
const names = { full: 'm01-full.mkv', bframes: 'm02-bframes.mkv', others: 'm03-others.mkv', lacing: 'm04-lacing.mkv', live: 'm05-live.mkv', scale: 'm06-scale.mkv' };
for (const [k, n] of Object.entries(names)) await put(n, all[k].bytes);
const bad = Object.fromEntries(G.badSamples().map((b) => [b.name, b]));
await put('r01-encrypted.mkv', bad.encrypted.bytes);
await put('r02-nothing.mkv', bad.nothing.bytes);
await put('r03-cut.mkv', bad.cut.bytes);
await put('r04-not-mkv.mkv', bad.mp4.bytes);
// a real file: ffmpeg's test picture as AV1 and a tone as FLAC (as research/mkv-to-mp4/make_real.sh p6)
const ff = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
  '-map', '0:v', '-map', '1:a', '-t', '2', '-c:v', 'libsvtav1', '-preset', '12', '-c:a', 'flac', path.join(dir, 'f01-av1-flac.mkv')], { env: { ...process.env, SVT_LOG: '1' }, stdio: 'ignore' });
if (ff.status === 0) await put('f01-av1-flac.mkv', fs.readFileSync(path.join(dir, 'f01-av1-flac.mkv')));
fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify(expected, null, 1));

if (heavy) {
  const h = path.join(dir, 'heavy');
  fs.mkdirSync(h, { recursive: true });
  fs.writeFileSync(path.join(h, 'big.mkv'), G.sized(600000, 80));
  fs.writeFileSync(path.join(h, 'next.mkv'), G.sized(50, 200, 9));
  // one AAC track whose blocks hold 256 frames of one byte each (fixed-size lacing), 3,000,001 frames in all
  const v = { number: 1, type: 2, codec: 'A_AAC', priv: G.asc(2, 48000, 2), rate: 48000, channels: 2, dd: 21333333 };
  const per = 256, blocks = Math.ceil((R.LIMITS.samples + 1) / per), ev = [];
  for (let i = 0; i < blocks; i++) {
    const ts = i * 5461, base = Math.floor(ts / 30000) * 30000, rel = ts - base;
    ev.push({ track: 1, ts, raw: cat(sizeOf(1), u8((rel >> 8) & 255, rel & 255, 0x80 | (2 << 1)), u8(per - 1), new Uint8Array(per)) });
  }
  fs.writeFileSync(path.join(h, 'over-frames.mkv'), G.build({ tracks: [v], events: ev, clusterEvery: 30000 }));
}
