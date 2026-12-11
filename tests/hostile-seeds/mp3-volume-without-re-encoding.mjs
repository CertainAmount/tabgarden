// Hostile seed of mp3-volume-without-re-encoding (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small MP3 (made-up
// MPEG-1 Layer III frames with CRC, tests/mp3-gain-build.mjs) with the hostile body between its frames, which the frame
// walker of src/mp3-gain.js goes through byte by byte looking for the next frame.
import { frames, cat } from '../mp3-gain-build.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, Mp3Error } from '../../src/mp3-gain.js';

const head = frames({ version: 1, crc: true, gains: [140, 150], n: 5, info: true });
const tail = frames({ version: 1, crc: true, gains: [141, 151], n: 5 });
export function mp3(body) { return cat(head, body, tail); }
// (a second place: an ID3v2 tag of the body's length before the frames, which the reader steps over by its size)
export function tagged(body) {
  const n = body.length, h = Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
  return cat(h, body, head, tail);
}

// ---------- over the limits of src/mp3-gain.js (tests/hostile.mjs over) ----------
// the page's sentence for a file not changed (src/tools/mp3-volume-without-re-encoding.js why(), run as the page has it)
const page = () => pageCode('mp3-volume-without-re-encoding', ['MiB', 'QUIET', 'why'], { LIMITS, Mp3Error });
const refused = async (o) => (o.refused && o.error ? (await page()).why(o.error, 'a.mp3') : null);
export const over = {
  limits: ['src/mp3-gain.js#LIMITS'],
  cases: {
    // a file one byte over the size taken (a stand-in: its size, and frames at its start; it is not read)
    'LIMITS.file': { what: 'larger than', code: 'too-big', make: () => bigFile(LIMITS.file + 1, head, 'a.mp3'), says: refused },
    // zeros one byte over the bytes searched for the first frame, then frames
    'LIMITS.sync': { what: 'no MP3 frames were found', code: 'not-mp3', make: () => cat(new Uint8Array(LIMITS.sync + 1), head), says: refused },
    'LIMITS.out': 'skip: the copies saved at once, held by the page when Save is pressed (their sizes summed before any is written), not by the reader; more than 100 MB of input would be needed (4,096 MiB)',
  },
};
