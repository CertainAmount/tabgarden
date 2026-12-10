#!/usr/bin/env node
// The made-up Matroska files of MKV Default Track for the browser tests, written into <dir> (tests/mkv-build.mjs, the
// same files as the Node test tests/mkv-tracks.mjs): the files to change (m01-…, m13 as .webm), the files to refuse
// (r01-…) and expected.json (each file's tracks as the engine reads them, or its refusal code). With --heavy, also
// heavy/many/ (2,000 small files: the reading of a large choice is watched), heavy/over-entries.mkv (1,001 tracks, over
// the 1,000 this page reads) and heavy/next.mkv.
// Usage: node tests/mkv-make.mjs <dir> [--heavy]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkv } from './mkv-build.mjs';
import { madeUp, badFiles } from './mkv-tracks.mjs';

const dir = process.argv[2], heavy = process.argv.includes('--heavy');
if (!dir) { console.error('usage: mkv-make.mjs <dir> [--heavy]'); process.exit(2); }
const M = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src/mkv-tracks.js')).href);
fs.mkdirSync(dir, { recursive: true });
const expected = {};
const put = async (name, bytes) => {
  fs.writeFileSync(path.join(dir, name), bytes);
  try { const m = await M.readMkv(new Blob([bytes])); expected[name] = { tracks: m.tracks.map(({ number, kind, codec, flagDefault, flagForced, language, bcp47, name: n }) => ({ number, kind, codec, flagDefault, flagForced, language, bcp47, name: n })), spare: m.room.spare, size: m.size }; } catch (e) { expected[name] = { refuse: e.code }; }
};
for (const [n, b] of Object.entries(madeUp())) await put(n + (n.includes('webm') ? '.webm' : '.mkv'), b);
for (const b of badFiles()) await put(b.name + '.mkv', b.bytes);
fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify(expected, null, 1));
if (heavy) {
  const h = path.join(dir, 'heavy'), many = path.join(h, 'many');
  fs.mkdirSync(many, { recursive: true });
  const one = mkv({ tracksVoid: 40 });
  for (let i = 1; i <= 2000; i++) fs.writeFileSync(path.join(many, `episode-${String(i).padStart(4, '0')}.mkv`), one);
  fs.writeFileSync(path.join(h, 'over-entries.mkv'), mkv({ tracks: Array.from({ length: 1001 }, (_, i) => ({ number: i + 1, type: 2, codec: 'A_OPUS', language: 'eng' })) }));
  fs.writeFileSync(path.join(h, 'next.mkv'), mkv());
}
