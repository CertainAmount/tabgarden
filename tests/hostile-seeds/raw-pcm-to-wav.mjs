// Hostile seed of raw-pcm-to-wav (tests/hostile.mjs, TOOL_TESTS hostile.seed): a raw file has no structure to put a body
// inside, so the seed is 2,000 samples of a 16-bit tone with the body after them; src/raw-pcm.js lookAt reads pieces of
// it in every reading, as the page's worker does when a file is chosen.
import { pageCode, bigFile } from './limits.mjs';
import { LIMITS, RawError, planWav } from '../../src/raw-pcm.js';

export function sound(body) {
  const tone = new Uint8Array(4000), d = new DataView(tone.buffer);
  for (let i = 0; i < 2000; i++) d.setInt16(i * 2, Math.round(8000 * Math.sin(i / 7)), true);
  const out = new Uint8Array(tone.length + body.length);
  out.set(tone); out.set(body, tone.length);
  return out;
}

// ---------- over the limits of src/raw-pcm.js (tests/hostile.mjs over) ----------
// planWav holds them when the boxes change and when Save WAV is pressed: the case reads the file as the page does
// (lookAt), then puts the reading over the limit through planWav (after); the sentence is the page's own (why())
const refused = async (o) => (o.refused && o.error ? (await pageCode('raw-pcm-to-wav', ['QUIET', 'why'], { LIMITS, RawError })).why(o.error, 'a.raw') : null);
const reading = { type: 's16le', channels: 1, rate: 8000, skip: 0 };
const small = () => sound(new Uint8Array(0));
export const over = {
  limits: ['src/raw-pcm.js#LIMITS'],
  cases: {
    'LIMITS.channels': { what: 'Channels must be', code: 'channels', make: small, after: (v, blob) => planWav(blob.size, { ...reading, channels: LIMITS.channels + 1 }), says: refused },
    'LIMITS.rateMin': { what: 'sample rate must be at least', code: 'rate', make: small, after: (v, blob) => planWav(blob.size, { ...reading, rate: LIMITS.rateMin - 1 }), says: refused },
    'LIMITS.rateMax': { what: 'sample rate can be at most', code: 'rate', make: small, after: (v, blob) => planWav(blob.size, { ...reading, rate: LIMITS.rateMax + 1 }), says: refused },
    // a stand-in of a file 100 bytes over what a WAV can hold (its pieces are read for the estimates; the size is checked
    // by planWav before anything else is read)
    'LIMITS.wav': { what: 'all but its first 8 bytes', code: 'too-big', make: () => bigFile(LIMITS.wav + 100, small(), 'a.raw'), after: (v, blob) => planWav(blob.size, reading), says: refused },
  },
};
