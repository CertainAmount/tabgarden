// MP3 Volume Without Re-encoding: the engine. An MP3 frame of MPEG audio Layer III carries, for each granule and
// channel, an 8-bit global_gain in its side information; the decoder scales that part of the audio by 2^(global_gain/4),
// so adding k to every global_gain multiplies the decoded audio by 2^(k/4): k = 1 is 1.505 dB. Nothing else is
// rewritten: the audio data, the frame lengths and the file's size stay as they are, so the sound is not encoded again.
//
// Sources (read as public documents and implementations; no GPL, LGPL or AGPL code was read; research/
// mp3-volume-without-re-encoding/SOURCES.md): the side information layout and the dequantisation rule as the minimp3
// decoder (CC0) reads them, L3_read_side_info and L3_decode_scalefactors; the order of the fields and the CRC range as
// an MIT-licensed gain tool documents and computes them, checked here with ffmpeg's CRC check; the rule for values at 0 and 255 as the MP3Gain documentation gives it
// (a 0 stays 0; a value is held at 0 or 255 instead of wrapping round); where a Xing/Info and a VBRI header sit (the
// LAME tag specification). The ISO/IEC 11172-3 and 13818-3 texts were not read (they are sold).
//
//   audioRange(blob)                 where the MP3 frames can be (src/mp3-frames.js, shared with Join MP3 Without
//                                    Re-encoding)
//   newWalk({ start, end, steps })   the state of one pass over a file (steps 0: only read)
//   walk(st, bytes, base, last)      goes through the frames in bytes (file offset base; src/mp3-frames.js) and, through
//                                    frame() below, changes their gains; returns how many of the bytes are final
//   finish(st, head)                 after the last call: the counts, or an Mp3Error when no frame was found
// The worker (src/mp3-gain-worker.js) reads the file in pieces and calls these; tests/mp3-gain.mjs calls them on bytes.
import { otherFormat } from './id3/mpeg.js';
import { audioRange, walk, passBlob, newFrames, infoFrame, SIDE, SYNC, Mp3Error } from './mp3-frames.js';

export { audioRange, walk, passBlob, Mp3Error };

export const STEP_DB = 5 * Math.log10(2); // 20·log10(2^(1/4)) = 1.50515 dB per step
export const MAX_STEPS = 40;              // the most this page adds or takes away at once (60.2 dB)
const MiB = 1048576;
export const LIMITS = {
  file: 2048 * MiB,  // one MP3 file
  out: 4096 * MiB,   // the copies of one Save together
  sync: SYNC,        // bytes after the tags at the start searched for the first frames (src/mp3-frames.js)
};

// ---------- one pass over the frames ----------
// side information: [MPEG-1, MPEG-2/2.5] bytes for [mono, stereo] (SIDE, src/mp3-frames.js); bits before the first
// granule×channel part; the bits of one part. global_gain starts 21 bits into a part (after part2_3_length 12 and
// big_values 9) and is 8 bits.
const BEFORE = { 1: [18, 20], 2: [9, 10] };
const PART = { 1: 59, 2: 63 };

export function newWalk({ start = 0, end = Infinity, steps = 0 } = {}) {
  if (!Number.isInteger(steps) || Math.abs(steps) > MAX_STEPS) throw new RangeError(`steps ${steps}`);
  return {
    ...newFrames({ start, end, onFrame: frame }), steps,
    frames: 0, info: 0, crc: 0, crcBad: 0,
    fields: 0, zeros: 0, changed: 0, held: 0, heldFrames: 0, min: 256, max: -1,
    sumIn: 0, sumOut: 0, samples: 0, rate: 0, channels: 0, mono: 0, stereo: 0, kinds: new Set(), bitrates: new Set(),
  };
}

// CRC-16 of the frame (polynomial 0x8005, start 0xFFFF): header bytes 2 and 3, then the side information
function crc16(b, i, so, n) {
  let c = 0xffff;
  const step = (x) => { c ^= x << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff; };
  step(b[i + 2]); step(b[i + 3]);
  for (let k = so; k < so + n; k++) step(b[k]);
  return c;
}
const kindOf = (h) => `${h.version}/${h.sampleRate}`;
// (a Xing, Info or VBRI header frame, src/mp3-frames.js infoFrame, holds no audio and is left as it is)

function frame(st, b, i, h) {
  const v = h.version === 1 ? 1 : 2, mono = h.channels === 1, side = SIDE[v][mono ? 0 : 1];
  if (st.frames === 0 && st.info === 0 && infoFrame(b, i, h, side)) { st.info++; return; }
  if (st.frames > 0 && infoFrame(b, i, h, side)) { st.info++; return; } // (a joined file: the next file's Info frame)
  st.frames++;
  st.samples += v === 1 ? 1152 : 576;
  if (!st.rate) { st.rate = h.sampleRate; st.channels = h.channels; }
  if (mono) st.mono++; else st.stereo++;
  st.kinds.add(kindOf(h)); st.bitrates.add(h.bitrate);
  const so = i + (h.crc ? 6 : 4), k = st.steps;
  let wrong = 0, changed = false, heldHere = false;
  if (h.crc) { st.crc++; wrong = ((b[i + 4] << 8) | b[i + 5]) ^ crc16(b, i, so, side); if (wrong) st.crcBad++; }
  const parts = (v === 1 ? 2 : 1) * h.channels, before = BEFORE[v][mono ? 0 : 1], per = PART[v];
  for (let p = 0; p < parts; p++) {
    const bit = before + p * per + 21, by = so + (bit >> 3), sh = bit & 7;
    const two = (b[by] << 8) | b[by + 1], g = (two >> (8 - sh)) & 0xff;
    st.fields++; st.sumIn += g;
    if (g === 0) { st.zeros++; continue; }
    if (g < st.min) st.min = g;
    if (g > st.max) st.max = g;
    let n = g + k;
    if (n > 255) { n = 255; st.held++; heldHere = true; } else if (n < 1 && k) { n = 0; st.held++; heldHere = true; }
    st.sumOut += n;
    if (n !== g) {
      const w = (two & ~(0xff << (8 - sh))) | (n << (8 - sh));
      b[by] = w >> 8; b[by + 1] = w & 0xff;
      st.changed++; changed = true;
    }
  }
  if (heldHere) st.heldFrames++;
  // a frame whose CRC was right is right again; one whose CRC was wrong keeps the same difference (so taking the
  // steps away again gives back the same bytes)
  if (h.crc && changed) { const c = crc16(b, i, so, side) ^ wrong; b[i + 4] = c >> 8; b[i + 5] = c & 0xff; }
}

// head: the first bytes of the audio (after ID3v2), to name another format
export function finish(st, head = null) {
  if (st.frames === 0) {
    const other = head ? otherFormat(head, 0) : null;
    if (other) throw new Mp3Error('other', { format: other });
    if (st.layer12) throw new Mp3Error('layer12', { frames: st.layer12 });
    if (st.free) throw new Mp3Error('free');
    throw new Mp3Error('no-frames');
  }
  return {
    frames: st.frames, info: st.info, crc: st.crc, crcBad: st.crcBad, skipped: st.skipped, gaps: st.gaps, cut: st.cut,
    layer12: st.layer12, fields: st.fields, zeros: st.zeros, changed: st.changed, held: st.held, heldFrames: st.heldFrames,
    min: st.max < 0 ? 0 : st.min, max: Math.max(0, st.max), sumIn: st.sumIn, sumOut: st.sumOut, samples: st.samples,
    rate: st.rate, channels: st.channels, mono: st.mono, stereo: st.stereo, kinds: st.kinds.size, vbr: st.bitrates.size > 1,
  };
}

// ---------- a whole file, a piece at a time (passBlob: src/mp3-frames.js) ----------
// scanBlob(blob, { steps, each, told, piece }): where the audio is, one pass over it, the counts. Refusals are
// Mp3Error; a file that is another format by its first bytes after the tags is refused as that ('other').
export async function scanBlob(blob, { steps = 0, each = null, told = null, piece, whole = false } = {}) {
  if (!blob.size) throw new Mp3Error('empty');
  if (blob.size > LIMITS.file) throw new Mp3Error('too-big', { size: blob.size, limit: LIMITS.file });
  const range = await audioRange(blob);
  const st = newWalk({ start: range.start, end: range.end, steps });
  const name = async (e) => {
    if (!(e instanceof Mp3Error) || !['no-frames', 'not-mp3'].includes(e.code)) return e;
    const head = new Uint8Array(await blob.slice(range.start, range.start + 16).arrayBuffer());
    try { finish(newWalk(), head); } catch (x) { if (x.code === 'other') return x; }
    return e;
  };
  try {
    await passBlob(blob, st, { from: whole ? 0 : range.start, to: whole ? blob.size : range.end, each, told, piece });
    return { range, counts: finish(st, null) };
  } catch (e) { throw await name(e); }
}

// ---------- steps ----------
// the steps nearest to a change in dB (a half step goes away from 0), kept within ±MAX_STEPS
export const stepsOf = (db) => { const k = Math.sign(db) * Math.round(Math.abs(db) / STEP_DB); return Math.max(-MAX_STEPS, Math.min(MAX_STEPS, k)) || 0; };
export const dbOf = (k) => k * STEP_DB;
// the room a file's gains leave: steps up before a value reaches 255, steps down before one reaches 0 (none is held
// then, so the change can be taken away again exactly)
export const roomOf = (r) => ({ up: r.max ? 255 - r.max : MAX_STEPS, down: r.max ? r.min - 1 : MAX_STEPS });
// the most steps up with no sample over full scale: the largest k with peak · 2^(k/4) <= 1 (none when the peak is 0)
export function loudestSteps(peak) {
  if (!(peak > 0)) return MAX_STEPS;
  let k = Math.floor(-4 * Math.log2(peak));
  while (peak * 2 ** ((k + 1) / 4) <= 1) k++;
  while (peak * 2 ** (k / 4) > 1) k--;
  return Math.max(-MAX_STEPS, Math.min(MAX_STEPS, k));
}
