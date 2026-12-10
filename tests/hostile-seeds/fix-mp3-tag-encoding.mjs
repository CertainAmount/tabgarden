// Hostile seed of fix-mp3-tag-encoding (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, be32 } from './common.mjs';
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS } from '../../src/id3/index.js';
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

// ---------- over the limits of the ID3 reader (src/id3/index.js LIMITS; tests/hostile.mjs over) ----------
const KiB = 1024;
const syncsafe = (n) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const AUDIO = (() => { const a = new Uint8Array(4170); for (let i = 0; i < 10; i++) a.set([0xff, 0xfb, 0x90, 0], i * 417); return a; })();
// an ID3v2.3 tag of the frames given (bytes)
const tag = (...frames) => { const f = cat(...frames); return cat('ID3', [3, 0, 0], syncsafe(f.length), f); };
const tit2 = (bytes) => cat('TIT2', be32(bytes.length + 1), [0, 0, 0], bytes);
// text in EUC-KR (two bytes a letter, 0xB0A1): a field the reader compares across encodings
const korean = (n) => { const b = new Uint8Array(n * 2); for (let i = 0; i < b.length; i += 2) { b[i] = 0xb0; b[i + 1] = 0xa1; } return b; };
// the page's sentence for a refusal (src/tools/fix-mp3-tag-encoding.js refusal()), or for a file read with a note, the
// page's note of that note alone (openNotes()), run as the page has them
const page = () => pageCode('fix-mp3-tag-encoding', ['FORMAT', 'REFUSE', 'refusal', 'openNotes'], { LIMITS });
const refused = async (o) => (o.refused && o.error ? (await page()).refusal({ name: 'a.mp3' }, o.error) : null);
const noted = (code) => async (o) => (!o.refused && o.value && o.value.notes && o.value.notes.some((n) => n.code === code)
  ? (await page()).openNotes({ doc: { frames: [], notes: o.value.notes.filter((n) => n.code === code) }, m: { rows: [] } }).join(' ') || null : null);
const budget = noted('diagnosis-budget');
const items = (n) => cat(tag(...Array.from({ length: n }, () => tit2(korean(4)))), AUDIO);
const fields4k = (n) => cat(tag(...Array.from({ length: n }, () => tit2(korean(2 * KiB)))), AUDIO);
const three = () => cat(tag(tit2(korean(4)), tit2(korean(4)), tit2(korean(4))), AUDIO);
const clock = Date.now;
export const over = {
  limits: ['src/id3/index.js#LIMITS'],
  cases: {
    'LIMITS.tags': { what: 'ID3v2 tags in a row', code: 'too-many-tags', make: () => cat(...Array.from({ length: LIMITS.tags + 1 }, () => tag(tit2(cat('a')))), AUDIO), says: refused },
    // a tag header that says it is one byte over the limit, in a stand-in of a file that long
    'LIMITS.tagBytes': { what: 'an ID3 tag larger than', code: 'tag-too-large', make: () => bigFile(10 + LIMITS.tagBytes + 1 + AUDIO.length, cat('ID3', [3, 0, 0], syncsafe(LIMITS.tagBytes + 1)), 'a.mp3'), says: refused },
    'LIMITS.frames': { what: 'a tag with more than', code: 'too-many-frames', make: () => cat(tag(...Array.from({ length: LIMITS.frames + 1 }, () => tit2(cat('a')))), AUDIO), says: refused },
    // audio frames only after more junk than is searched: the note says where it looked
    // (under: junk and the audio frames within the bytes searched)
    'LIMITS.scan': { cut: true, what: 'No MPEG audio frames', make: () => cat(tag(tit2(korean(4))), new Uint8Array(LIMITS.scan + 1).fill(0x41), AUDIO),
      under: () => cat(tag(tit2(korean(4))), new Uint8Array(LIMITS.scan - AUDIO.length).fill(0x41), AUDIO), says: noted('no-mpeg-frames') },
    // more Korean fields than are compared in one file (one sentence of the three budgets: each names its part of it)
    'LIMITS.diagnoseItems': { cut: true, what: 'past the first', make: () => items(LIMITS.diagnoseItems + 1), under: () => items(LIMITS.diagnoseItems - 1), says: budget },
    // fields of 4 KiB each (a field's first 4 KiB are compared), more of them than the bytes compared in one file
    'LIMITS.diagnoseBytes': { cut: true, what: 'of comparing in one file', make: () => fields4k(LIMITS.diagnoseBytes / (4 * KiB) + 1), under: () => fields4k(LIMITS.diagnoseBytes / (4 * KiB) - 1), says: budget },
    // a time by the clock (Date.now): the case's own process gets a clock that moves one step past the limit each time it
    // is read, so the second field compared is already past it; few fields, far under the other two budgets (under: the
    // clock as it is)
    'LIMITS.diagnoseMs': { cut: true, make: () => { let t = 0; Date.now = () => (t += LIMITS.diagnoseMs + 1); return three(); }, under: () => { Date.now = clock; return three(); },
      says: budget, shows: '2 seconds', why: 'the page writes this limit in seconds' },
  },
};
