// Hostile seed of mkv-to-mp4 (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small Matroska file of video, audio
// and an SRT subtitle (research/mkv-to-mp4/make_samples.mjs, written apart from the engine) with the hostile body as
// the audio track's name (read with the track header), or as the text of a subtitle line (read when the MP4 is planned,
// its style marks looked for and taken off: src/mkv-remux.js tx3gText).
import { build, avcC, asc, nal, rnd } from '../../research/mkv-to-mp4/make_samples.mjs';
import { mkv, voidOf, cat, sizeOf, u8 } from '../mkv-build.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, MkvError, explain } from '../../src/mkv-remux.js';

const r = rnd(4242);
const V = { number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', priv: avcC(160, 128), width: 160, height: 128 };
const A = { number: 2, type: 2, codec: 'A_AAC', priv: asc(2, 48000, 2), rate: 48000, channels: 2, language: 'eng' };
const S = { number: 3, type: 0x11, codec: 'S_TEXT/UTF8', language: 'eng' };
const frames = () => Array.from({ length: 10 }, (_, i) => ({ track: 1, ts: i * 40, key: i === 0, frames: [nal(r(50), i === 0)] }));
export function named(body) {
  return build({ tracks: [V, { ...A, name: new TextDecoder().decode(body) }], events: [...frames(), { track: 2, ts: 0, key: true, frames: [r(20)] }] });
}
export function subtitle(body) {
  return build({ tracks: [V, S], events: [...frames(), { track: 3, ts: 40, key: true, group: true, dur: 500, frames: [body] }] });
}

// ---------- over the limits of src/mkv-remux.js (tests/hostile.mjs over) ----------
// the page's sentence for a file not converted (src/tools/mkv-to-mp4.js why(), run as the page has it)
const page = () => pageCode('mkv-to-mp4', ['QUIET', 'why'], { MkvError, explain });
const refused = async (o) => (o.refused && o.error ? (await page()).why(o.error.code, o.error.info, 'a.mkv') : null);
const ev = (n, size, track = 1) => Array.from({ length: n }, (_, i) => ({ track, ts: i * 40, key: i % 10 === 0, frames: [nal(r(size), i % 10 === 0)] }));
export const over = {
  limits: ['src/mkv-remux.js#LIMITS'],
  cases: {
    // an EBML header with a Void that puts it one byte over the bytes read for it
    'LIMITS.head': { what: 'EBML header', code: 'head', make: () => mkv({ headVoid: LIMITS.head }), says: refused },
    // Voids (two bytes each) before the track header, one more than the elements walked before the first cluster
    'LIMITS.topElements': { what: 'elements come before the first cluster', code: 'top', make: () => mkv({ before: Array.from({ length: LIMITS.topElements + 1 }, () => voidOf(2)) }), says: refused },
    // a track entry holding a Void that puts the track header one byte over the bytes read for one header element
    'LIMITS.meta': { what: 'header element', code: 'meta', make: () => mkv({ tracks: [{ number: 1, type: 2, codec: 'A_AAC', language: 'eng', voidIn: LIMITS.meta + 1 }] }), says: refused },
    'LIMITS.tracks': { what: 'file has more than', code: 'tracks', make: () => mkv({ tracks: Array.from({ length: LIMITS.tracks + 1 }, (_, i) => ({ number: i + 1, type: 2, codec: 'A_AAC', language: 'eng' })) }), says: refused },
    // a video track whose codec setup is one byte over
    'LIMITS.codecPrivate': { what: 'codec setup', code: 'codec-private', make: () => build({ tracks: [{ ...V, priv: cat(avcC(160, 128), new Uint8Array(LIMITS.codecPrivate + 1 - avcC(160, 128).length)) }], events: ev(5, 40) }), says: refused },
    // one AAC track of laced blocks of 256 one-byte frames, one frame over the frames kept
    'LIMITS.samples': { what: 'frames in all', code: 'samples', make: () => {
      const per = 256, blocks = Math.ceil((LIMITS.samples + 1) / per), e = [];
      for (let i = 0; i < blocks; i++) { const ts = i * 5461, rel = ts - Math.floor(ts / 30000) * 30000; e.push({ track: 1, ts, raw: cat(sizeOf(1), u8((rel >> 8) & 255, rel & 255, 0x80 | (2 << 1)), u8(per - 1), new Uint8Array(per)) }); }
      return build({ tracks: [{ ...A, number: 1, dd: 21333333 }], events: e, clusterEvery: 30000 });
    }, says: refused },
    // one block of two frames in Xiph lacing, its size one byte over the bytes read for a laced block
    'LIMITS.lacedBlock': { what: 'block of several frames', code: 'laced-block', make: () => {
      const half = Math.floor(LIMITS.lacedBlock / 2), a = new Uint8Array(half), b = new Uint8Array(LIMITS.lacedBlock + 1 - half);
      return build({ tracks: [{ ...A, number: 1 }], events: [{ track: 1, ts: 0, key: true, lacing: 1, frames: [a, b] }] });
    }, says: refused },
    // subtitle lines of 60,000 bytes each, their MP4 text samples together one line over the bytes held
    'LIMITS.subtitleBytes': { what: 'text subtitles', code: 'subtitle-bytes', make: () => {
      const n = Math.ceil((LIMITS.subtitleBytes + 1) / 60002) + 1, line = new Uint8Array(60000).fill(0x61);
      return build({ tracks: [V, S], events: [...ev(5, 40), ...Array.from({ length: n }, (_, i) => ({ track: 3, ts: 200 + i * 10, key: true, group: true, dur: 5, frames: [line] }))] });
    }, says: refused },
    // a stand-in file of 4 GiB and more (bigFile: only its first bytes are real) whose one block declares a frame one
    // byte over the 32-bit sample size of MP4; the reader steps over the frame's body by its size
    'LIMITS.frame': { what: 'frame is over', code: 'frame', make: () => {
      const head = build({ tracks: [V], events: [], liveUnknown: true });
      const n = LIMITS.frame + 1, blk = cat(u8(0x1F, 0x43, 0xB6, 0x75), sizeOf(-1, 8), u8(0xE7, 0x81, 0), u8(0xA3), sizeOf(4 + n, 8), sizeOf(1), u8(0, 0, 0x80));
      return bigFile(head.length + blk.length + n, cat(head, blk), 'a.mkv');
    }, says: refused },
    'LIMITS.compact': 'skip: the size of the compact MP4, held by planMp4 when that layout is made (the page reads with the quick layout and shows the compact size with this limit before it is chosen); tried at its value and one under in tests/mkv-mp4.mjs section 4 (a file over 1 GiB would be needed here)',
  },
};
