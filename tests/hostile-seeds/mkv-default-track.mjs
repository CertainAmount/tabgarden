// Hostile seed of mkv-default-track (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small Matroska file (tests/
// mkv-build.mjs) with the hostile body as an audio track's name, which the reader of the track header goes through.
import { mkv, master, voidOf, E } from '../mkv-build.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS, MkvError } from '../../src/mkv-tracks.js';
import { clip } from '../../src/heavy.js';

export function mkvFile(body) {
  return mkv({ tracks: [{ number: 1, type: 1, language: 'und' }, { number: 2, type: 2, language: 'eng', name: body }] });
}

// ---------- over the limits of src/mkv-tracks.js (tests/hostile.mjs over) ----------
// the page's sentence for a file not read (src/tools/mkv-default-track.js why(), run as the page has it)
const page = () => pageCode('mkv-default-track', ['MiB', 'STRUCTURE', 'why'], { LIMITS, MkvError, clip });
const refused = async (o) => (o.refused && o.error ? (await page()).why(o.error, 'a.mkv') : null);
export const over = {
  limits: ['src/mkv-tracks.js#LIMITS'],
  cases: {
    // an EBML header with a Void that makes it one byte over the bytes read for it
    'LIMITS.head': { what: 'EBML header', code: 'head', make: () => mkv({ headVoid: LIMITS.head }), says: refused },
    // Voids (two bytes each) before the track header, one more than the elements walked
    'LIMITS.topElements': { what: 'walks over at most', code: 'top', make: () => mkv({ before: Array.from({ length: LIMITS.topElements + 1 }, () => voidOf(2)) }), says: refused },
    // a SeekHead holding a Void one byte over the limit, the first element of the Segment's data
    'LIMITS.seekHead': { what: 'index (SeekHead)', code: 'seekhead', make: () => mkv({ before: [master(E.SeekHead, [voidOf(LIMITS.seekHead + 1)])] }), says: refused },
    // a track entry with a Void that puts the Tracks element over the limit
    'LIMITS.tracks': { what: 'track header is larger', code: 'tracks', make: () => mkv({ tracks: [{ number: 1, type: 2, language: 'eng', voidIn: LIMITS.tracks + 1 }] }), says: refused },
    // an Info element (the file's title) with a Void inside that puts it one byte over the limit
    'LIMITS.info': { what: 'segment information', code: 'info', make: () => mkv({ title: 'A title', infoVoidIn: LIMITS.info }), says: refused },
    'LIMITS.trackEntries': { what: 'tracks, the most', code: 'entries', make: () => mkv({ tracks: Array.from({ length: LIMITS.trackEntries + 1 }, (_, i) => ({ number: i + 1, type: 2, language: 'eng' })) }), says: refused },
  },
};
