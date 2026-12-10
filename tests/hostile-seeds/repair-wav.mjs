// Hostile seed of repair-wav (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le32, le16 } from './common.mjs';
import { toolString, pageCode } from './limits.mjs';
import { HEAD_MAX, CHUNKS_MAX, TAIL_SEARCH } from '../../src/wav-repair.js';
// WAV: 16-bit mono PCM, a LIST chunk holding the body before the audio
export function wav(body) {
  const pad = body.length & 1 ? [0] : [];
  const fmt = cat('fmt ', le32(16), le16(1), le16(1), le32(8000), le32(16000), le16(2), le16(16));
  const list = cat('LIST', le32(body.length), body, pad), data = cat('data', le32(400), new Uint8Array(400));
  return cat('RIFF', le32(4 + fmt.length + list.length + data.length), 'WAVE', fmt, list, data);
}

// ---------- over the limits of src/wav-repair.js (tests/hostile.mjs over), sizes from the source ----------
// the page's sentence (src/tools/repair-wav.js sentence(): a structure it does not handle, and why)
const refused = async (o) => (o.refused && o.error && o.error.code === 'structure' ? toolString('repair-wav', 'wavStructure', { file: 'a.wav', why: await toolString('repair-wav', { head: 'wavWhyHead', chunk: 'wavWhyChunk', ds64: 'wavWhyDs64', twofmt: 'wavWhyTwoFmt' }[o.error.info.why]) }) : null);
const fmtChunk = cat('fmt ', le32(16), le16(1), le16(1), le32(8000), le32(16000), le16(2), le16(16)), audio = cat('data', le32(400), new Uint8Array(400));
const riff = (...chunks) => { const body = cat(...chunks); return cat('RIFF', le32(4 + body.length), 'WAVE', body); };
export const over = {
  limits: ['src/wav-repair.js#HEAD_MAX', 'src/wav-repair.js#CHUNKS_MAX', 'src/wav-repair.js#TAIL_SEARCH'],
  cases: {
    // (one sentence of both limits: each names its part of it)
    HEAD_MAX: { what: 'before the audio', code: 'structure', make: () => riff(fmtChunk, cat('LIST', le32(HEAD_MAX + 2), new Uint8Array(HEAD_MAX + 2)), audio), says: refused },
    CHUNKS_MAX: { what: 'chunks before the audio', code: 'structure', make: () => riff(fmtChunk, ...Array.from({ length: CHUNKS_MAX + 1 }, () => cat('JUNK', le32(0))), audio), says: refused },
    // a data chunk that says 0 bytes, its audio, then a LIST one byte larger than the bytes searched back from the end:
    // its header is before them, so it is taken as audio, and the page's line says how far was looked (src/tools/
    // repair-wav.js PROBLEM, run as the page has it)
    // (under: the audio and the LIST together within the bytes searched)
    TAIL_SEARCH: { cut: true, what: 'no chunk was found after the audio', make: () => riff(fmtChunk, cat('data', le32(0), new Uint8Array(400)), cat('LIST', le32(TAIL_SEARCH + 2), new Uint8Array(TAIL_SEARCH + 2))),
      under: () => riff(fmtChunk, cat('data', le32(0), new Uint8Array(400)), cat('LIST', le32(TAIL_SEARCH - 1000), new Uint8Array(TAIL_SEARCH - 1000))),
      says: async (o) => { const x = o.value && (o.value.problems || []).find((p) => p.code === 'tailUnsearched'); return x ? (await pageCode('repair-wav', ['PROBLEM'])).PROBLEM[x.code](x) : null; } },
  },
};
