// Hostile seed of join-mp3-without-re-encoding (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small MP3 (made-up
// MPEG-1 Layer III frames, tests/mp3-gain-build.mjs) with the hostile body between its frames, which the frame walk of
// src/mp3-frames.js (run by src/mp3-join.js scanFile) goes through byte by byte looking for the next frame.
import { frames, cat } from '../mp3-gain-build.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, SYNC, Mp3Error, kindParts } from '../../src/mp3-join.js';

const head = frames({ version: 1, gains: [140, 150], n: 5, info: true });
const tail = frames({ version: 1, gains: [141, 151], n: 5 });
export function mp3(body) { return cat(head, body, tail); }
// (a second place: an ID3v2 tag of the body's length before the frames, which the reader steps over by its size)
export function tagged(body) {
  const n = body.length, h = Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
  return cat(h, body, head, tail);
}

// ---------- over the limits of src/mp3-join.js (tests/hostile.mjs over) ----------
// the page's sentence for a file not joined (src/tools/join-mp3-without-re-encoding.js why(), run as the page has it)
const page = () => pageCode('join-mp3-without-re-encoding', ['MiB', 'QUIET', 'khz', 'kindText', 'why'], { LIMITS, SYNC, Mp3Error, kindParts });
const refused = async (o) => (o.refused && o.error ? (await page()).why(o.error.code, o.error.info, 'a.mp3') : null);
export const over = {
  limits: ['src/mp3-join.js#LIMITS'],
  cases: {
    // a file one byte over the size taken (a stand-in: its size, and frames at its start; it is not read)
    'LIMITS.file': { what: 'larger than', code: 'too-big', make: () => bigFile(LIMITS.file + 1, head, 'a.mp3'), says: refused },
    'LIMITS.total': 'skip: the bytes of the joined file, counted down the list by planJoin over the files already read, not by the reader of one file; tried on made-up scans in tests/mp3-join.mjs A11 (more than 100 MB of input would be needed)',
    'LIMITS.files': 'skip: the files in one join, counted down the list by planJoin, not by the reader of one file; tried with 1,002 made-up scans in tests/mp3-join.mjs A11',
    'LIMITS.chapters': 'skip: the chapters of the joined file\'s tag (tagFor), not a limit of the reader; tried with 256 in tests/mp3-join.mjs A12',
    'LIMITS.title': 'skip: the characters of a title typed or read from a tag (clipTitle), not a limit of the reader; tried with 550 in tests/mp3-join.mjs A12',
  },
};
