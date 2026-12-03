// Hostile seed of repair-wav (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { cat, le32, le16 } from './common.mjs';
// WAV: 16-bit mono PCM, a LIST chunk holding the body before the audio
export function wav(body) {
  const pad = body.length & 1 ? [0] : [];
  const fmt = cat('fmt ', le32(16), le16(1), le16(1), le32(8000), le32(16000), le16(2), le16(16));
  const list = cat('LIST', le32(body.length), body, pad), data = cat('data', le32(400), new Uint8Array(400));
  return cat('RIFF', le32(4 + fmt.length + list.length + data.length), 'WAVE', fmt, list, data);
}
