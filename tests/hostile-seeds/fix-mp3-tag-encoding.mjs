// Hostile seed of fix-mp3-tag-encoding (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, be32 } from './common.mjs';
// MP3: an ID3v2.3 tag whose title frame (ISO-8859-1) is the body, then ten MPEG audio frames
export function mp3(body) {
  const frame = cat('TIT2', be32(body.length + 1), [0, 0, 0], body);
  const size = frame.length + 16, ss = [(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127];
  const audio = new Uint8Array(4170); for (let i = 0; i < 10; i++) audio.set([0xff, 0xfb, 0x90, 0], i * 417);
  return cat('ID3', [3, 0, 0], ss, frame, new Uint8Array(16), audio);
}
// (2026-12-09) MP3: an ID3v2.3 tag whose link frame (WOAR) is the body, then x and a NUL (the reader takes the NULs at
// the end of a link off: the nul body is a run of NULs that does not end it, src/id3/tags.js noEndNul)
export function url(body) {
  const data = cat(body, 'x', [0]), frame = cat('WOAR', be32(data.length), [0, 0], data);
  const size = frame.length + 16, ss = [(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127];
  const audio = new Uint8Array(4170); for (let i = 0; i < 10; i++) audio.set([0xff, 0xfb, 0x90, 0], i * 417);
  return cat('ID3', [3, 0, 0], ss, frame, new Uint8Array(16), audio);
}
