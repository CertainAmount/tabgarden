#!/usr/bin/env node
// MP3 Volume Without Re-encoding: the test files of the browser checks, made into a folder from the small MP3 files in
// tests/mp3-gain-cases/ (encoded with LAME 3.100 by research/mp3-volume-without-re-encoding/make_samples.sh --cases) and
// from made-up frames (tests/mp3-gain-build.mjs); no encoder is needed here.
//   node tests/mp3-gain-make.mjs <dir> [--heavy]
// <dir>: the cases as they are, then
//   d-tags.mp3     ID3v2 at the start, an APEv2 tag and ID3v1 at the end, around c02-crc.mp3
//   d-junk.mp3     333 bytes that are not a frame after the 20th frame of c02-crc.mp3
//   d-joined.mp3   c02-crc.mp3 then c06-mpeg2.mp3 (two sample rates)
//   d-held.mp3     made-up frames with gains 0, 1, 2, 250 and 255 (some stop at 255 or 0)
//   r-empty.mp3, r-wav.mp3, r-m4a.mp3, r-tag-only.mp3, r-free.mp3 (free format), r-sync.mp3 (1 MiB and 1 byte of
//   zeros, then frames: one byte over the bytes searched for the first frame)
// --heavy: <dir>/heavy/big.mp3 (c02-crc.mp3 joined to itself to about 24 MB), next.mp3, over.mp3 (= r-sync.mp3)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frames, cat, id3v2, id3v1, ape, wav, m4a, freeFormat } from './mp3-gain-build.mjs';

const CASES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mp3-gain-cases');
const [dir, ...rest] = process.argv.slice(2);
const heavy = rest.includes('--heavy');
fs.mkdirSync(dir, { recursive: true });
const read = (f) => new Uint8Array(fs.readFileSync(path.join(CASES, f)));
const put = (f, b) => fs.writeFileSync(path.join(dir, f), b);
for (const f of fs.readdirSync(CASES).filter((x) => x.endsWith('.mp3'))) fs.copyFileSync(path.join(CASES, f), path.join(dir, f));
const crc = read('c02-crc.mp3');
// the offsets of the first frames of a LAME file (MPEG-1, 44.1 kHz): from the header's bit rate and padding
function frameStarts(b, n) {
  const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], out = [];
  for (let at = 0; out.length < n && at + 4 <= b.length && b[at] === 0xff;) { out.push(at); at += Math.floor(144000 * BR[b[at + 2] >> 4] / 44100) + ((b[at + 2] >> 1) & 1); }
  return out;
}
put('d-tags.mp3', cat(id3v2(300), crc, ape([['Title', 'Sample'], ['Comment', 'x'.repeat(40)]]), id3v1()));
const at = frameStarts(crc, 21)[20];
put('d-junk.mp3', cat(crc.subarray(0, at), Uint8Array.from({ length: 333 }, (_, k) => (k % 2 ? 0xff : 0)), crc.subarray(at)));
put('d-joined.mp3', cat(crc, read('c06-mpeg2.mp3')));
put('d-held.mp3', frames({ version: 1, crc: true, gains: [0, 1, 2, 250, 255, 128], n: 60, info: true }));
put('r-empty.mp3', new Uint8Array(0));
put('r-wav.mp3', wav());
put('r-m4a.mp3', m4a());
put('r-tag-only.mp3', id3v2(64));
put('r-free.mp3', freeFormat());
const sync = cat(new Uint8Array(1048576 + 1), crc); // one byte over the 1 MiB searched
put('r-sync.mp3', sync);
if (heavy) {
  const h = path.join(dir, 'heavy');
  fs.mkdirSync(h, { recursive: true });
  const times = Math.ceil(24e6 / crc.length), big = new Uint8Array(crc.length * times);
  for (let k = 0; k < times; k++) big.set(crc, k * crc.length);
  fs.writeFileSync(path.join(h, 'big.mp3'), big);
  fs.writeFileSync(path.join(h, 'next.mp3'), read('c08-mpeg25.mp3'));
  fs.writeFileSync(path.join(h, 'over.mp3'), sync);
}
