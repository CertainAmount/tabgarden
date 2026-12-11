#!/usr/bin/env node
// Join MP3 Without Re-encoding: the test files of the browser checks, made into a folder from the small MP3 files in
// tests/mp3-join-cases/ (research/join-mp3-without-re-encoding/make_cases.sh) and tests/mp3-gain-cases/, and from
// made-up frames (tests/mp3-gain-build.mjs); no encoder is needed here.
//   node tests/mp3-join-make.mjs <dir> [--heavy]
// <dir>: j01…j05 of tests/mp3-join-cases, c02-crc.mp3, c04-vbr.mp3, c06-mpeg2.mp3 and c13-loud.mp3 of
// tests/mp3-gain-cases, then
//   d-cut.mp3      the audio frames of c02-crc.mp3 from its 61st on (a piece cut from a longer file: its first frames
//                  take bytes from before it)
//   d-tags.mp3     ID3v2 at the start, an APEv2 tag and ID3v1 at the end, around c13-loud.mp3
//   r-empty.mp3, r-wav.mp3, r-mp2.mp3 (MPEG Layer II), r-sync.mp3 (1 MiB and 1 byte of zeros, then frames)
// --heavy: <dir>/heavy/big-a.mp3 and big-b.mp3 (c02-crc.mp3 joined to itself, about 12 MB each), next.mp3, over.mp3
// (= r-sync.mp3)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cat, id3v2, id3v1, ape, wav } from './mp3-gain-build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [dir, ...rest] = process.argv.slice(2);
const heavy = rest.includes('--heavy');
fs.mkdirSync(dir, { recursive: true });
const J = path.join(HERE, 'mp3-join-cases'), G = path.join(HERE, 'mp3-gain-cases');
const read = (d, f) => new Uint8Array(fs.readFileSync(path.join(d, f)));
const put = (f, b) => fs.writeFileSync(path.join(dir, f), b);
for (const f of fs.readdirSync(J).filter((x) => x.endsWith('.mp3'))) fs.copyFileSync(path.join(J, f), path.join(dir, f));
for (const f of ['c02-crc.mp3', 'c04-vbr.mp3', 'c06-mpeg2.mp3', 'c13-loud.mp3']) fs.copyFileSync(path.join(G, f), path.join(dir, f));
const crc = read(G, 'c02-crc.mp3');
// the offsets of the frames of a LAME file (MPEG-1, 44.1 kHz, CRC or not): from the header's bit rate and padding
function frameStarts(b, n) {
  const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], out = [];
  for (let at = 0; out.length < n && at + 4 <= b.length && b[at] === 0xff;) { out.push(at); at += Math.floor(144000 * BR[b[at + 2] >> 4] / 44100) + ((b[at + 2] >> 1) & 1); }
  return out;
}
// c02-crc.mp3 starts with its Info frame (frame 0): the 61st audio frame is frame 61
put('d-cut.mp3', crc.subarray(frameStarts(crc, 62)[61]));
put('d-tags.mp3', cat(id3v2(300), read(G, 'c13-loud.mp3'), ape([['Title', 'Sample']]), id3v1()));
put('r-empty.mp3', new Uint8Array(0));
put('r-wav.mp3', wav());
fs.copyFileSync(path.join(G, 'r-mp2.mp3'), path.join(dir, 'r-mp2.mp3'));
const sync = cat(new Uint8Array(1048576 + 1), crc); // one byte over the 1 MiB searched
put('r-sync.mp3', sync);
if (heavy) {
  const h = path.join(dir, 'heavy');
  fs.mkdirSync(h, { recursive: true });
  const times = Math.ceil(12e6 / crc.length), big = new Uint8Array(crc.length * times);
  for (let k = 0; k < times; k++) big.set(crc, k * crc.length);
  fs.writeFileSync(path.join(h, 'big-a.mp3'), big);
  fs.writeFileSync(path.join(h, 'big-b.mp3'), big);
  fs.copyFileSync(path.join(G, 'c08-mpeg25.mp3'), path.join(h, 'next.mp3'));
  fs.writeFileSync(path.join(h, 'over.mp3'), sync);
}
