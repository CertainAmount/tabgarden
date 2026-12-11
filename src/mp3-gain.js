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
//   audioRange(blob)                 where the MP3 frames can be: after the ID3v2 tags at the start, before the APEv2,
//                                    Lyrics3 v2 and ID3v1 tags at the end
//   newWalk({ start, end, steps })   the state of one pass over a file (steps 0: only read)
//   walk(st, bytes, base, last)      goes through the frames in bytes (file offset base) and changes their gains;
//                                    returns how many of the bytes are final (the rest is given again, with more, in
//                                    the next call)
//   finish(st, head)                 after the last call: the counts, or an Mp3Error when no frame was found
// The worker (src/mp3-gain-worker.js) reads the file in pieces and calls these; tests/mp3-gain.mjs calls them on bytes.
import { frameHeader, otherFormat } from './id3/mpeg.js';

export const STEP_DB = 5 * Math.log10(2); // 20·log10(2^(1/4)) = 1.50515 dB per step
export const MAX_STEPS = 40;              // the most this page adds or takes away at once (60.2 dB)
const MiB = 1048576;
export const LIMITS = {
  file: 2048 * MiB,  // one MP3 file
  out: 4096 * MiB,   // the copies of one Save together
  sync: MiB,         // bytes after the tags at the start searched for the first frames
};

export class Mp3Error extends Error {
  constructor(code, info = {}) { super(code); this.name = 'Mp3Error'; this.code = code; this.info = info; }
}

const ascii = (b, i, n) => { let s = ''; for (let k = i; k < i + n && k < b.length; k++) s += String.fromCharCode(b[k]); return s; };
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const bytesOf = async (blob, a, z) => new Uint8Array(await blob.slice(Math.max(0, a), Math.max(0, z)).arrayBuffer());

// ---------- where the frames are ----------
// ID3v2 at the start (one after another; the size is 28 bits in four 7-bit bytes, plus 10 for the header and 10 for a
// v2.4 footer), then at the end, from the last byte back: ID3v1 (128 bytes, "TAG"), an APEv2 tag (32-byte footer
// "APETAGEX", with its 32-byte header when flag bit 31 says so), Lyrics3 v2 ("LYRICS200" after a 6-digit size), and an
// ID3v1 again after those. Bytes outside [start, end) are copied as they are.
export async function audioRange(blob) {
  const size = blob.size;
  let start = 0, tags = 0;
  for (;;) {
    const h = await bytesOf(blob, start, start + 10);
    if (h.length < 10 || ascii(h, 0, 3) !== 'ID3' || h[3] === 0xff || h[4] === 0xff || (h[6] | h[7] | h[8] | h[9]) & 0x80) break;
    const n = (h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9];
    start += 10 + n + (h[3] === 4 && h[5] & 0x10 ? 10 : 0);
    tags++;
    if (start >= size) break;
  }
  let end = size;
  const at = async (n) => bytesOf(blob, end - n, end);
  for (let round = 0; round < 4 && end > start; round++) {
    if (end - start >= 128 && ascii(await at(128), 0, 3) === 'TAG') { end -= 128; continue; }
    if (end - start >= 32) {
      const f = await at(32);
      if (ascii(f, 0, 8) === 'APETAGEX') {
        const n = u32le(f, 12), flags = u32le(f, 20), all = n + (flags & 0x80000000 ? 32 : 0);
        if (n >= 32 && all <= end - start) { end -= all; continue; }
      }
    }
    if (end - start >= 15) {
      const f = await at(15);
      if (ascii(f, 6, 9) === 'LYRICS200' && /^\d{6}$/.test(ascii(f, 0, 6))) {
        const n = Number(ascii(f, 0, 6)) + 15;
        if (n <= end - start) { end -= n; continue; }
      }
    }
    break;
  }
  return { start: Math.min(start, size), end: Math.max(end, Math.min(start, size)), size, tags };
}

// the bytes of an ID3v2 tag at b[i] (header, body, a v2.4 footer), or 0 when no valid tag header is there
function id3Size(h, i) {
  if (h[i] !== 0x49 || h[i + 1] !== 0x44 || h[i + 2] !== 0x33 || h[i + 3] === 0xff || h[i + 4] === 0xff || (h[i + 6] | h[i + 7] | h[i + 8] | h[i + 9]) & 0x80) return 0;
  return 10 + ((h[i + 6] << 21) | (h[i + 7] << 14) | (h[i + 8] << 7) | h[i + 9]) + (h[i + 3] === 4 && h[i + 5] & 0x10 ? 10 : 0);
}

// ---------- one pass over the frames ----------
// side information: [MPEG-1, MPEG-2/2.5] bytes for [mono, stereo]; bits before the first granule×channel part; the
// bits of one part. global_gain starts 21 bits into a part (after part2_3_length 12 and big_values 9) and is 8 bits.
const SIDE = { 1: [17, 32], 2: [9, 17] };
const BEFORE = { 1: [18, 20], 2: [9, 10] };
const PART = { 1: 59, 2: 63 };

export function newWalk({ start = 0, end = Infinity, steps = 0 } = {}) {
  if (!Number.isInteger(steps) || Math.abs(steps) > MAX_STEPS) throw new RangeError(`steps ${steps}`);
  return {
    start, end, steps, next: start, expect: -1, locked: false,
    frames: 0, info: 0, crc: 0, crcBad: 0, skipped: 0, gaps: 0, cut: 0, layer12: 0, free: false,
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
const free = (b, i) => b[i] === 0xff && (b[i + 1] & 0xe6) === 0xe2 && ((b[i + 1] >> 3) & 3) !== 1 && (b[i + 2] >> 4) === 0 && ((b[i + 2] >> 2) & 3) !== 3;
// a Xing or Info header (LAME, and other encoders) right after the side information, or a VBRI header 32 bytes after
// the frame header: a frame that holds no audio, left as it is
function infoFrame(b, i, h, side) {
  for (const o of [4 + side, 6 + side]) { const t = ascii(b, i + o, 4); if (t === 'Xing' || t === 'Info') return true; }
  return ascii(b, i + 36, 4) === 'VBRI';
}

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

const same = (a, h) => h && h.layer === a.layer && h.version === a.version && h.sampleRate === a.sampleRate;

export function walk(st, b, base, last = false) {
  let i = Math.max(0, st.next - base);
  if (i >= b.length) { st.next = Math.max(st.next, base + b.length); return b.length; }
  const lim = Math.max(i, Math.min(b.length, st.end - base));
  const atEnd = last || base + b.length >= st.end; // every byte up to the end of the audio is in b
  // when bytes up to i + n are not there yet: wait for more (false), or they never come (true)
  const seen = (n) => i + n <= lim || atEnd;
  out: while (i + 4 <= lim) {
    if (b[i] !== 0xff) {
      // an ID3v2 tag between frames (files joined with their tags): passed over whole, header, body and v2.4 footer, so
      // nothing in it (a picture's bytes that look like frames) is taken as audio; it may end in a later piece
      if (b[i] === 0x49) {
        if (!seen(10)) break;
        const n = i + 10 <= lim ? id3Size(b, i) : 0;
        if (n) { const to = Math.min(base + i + n, st.end); st.skipped += to - (base + i); i = to - base; st.expect = -1; continue; }
      }
      junk(); continue;
    }
    const h = frameHeader(b, i);
    if (h) {
      const j = i + h.length;
      if (j > lim) {
        if (!atEnd) break;
        if (base + i === st.expect && h.layer === 3) { st.cut++; st.skipped += lim - i; i = lim; break; } // the last frame, cut off
        junk(); continue;
      }
      // a frame right after the one before is taken; anywhere else (the first frames, after bytes that are not a
      // frame) it needs the next two headers to agree with it, or to end exactly where the audio ends
      let ok = base + i === st.expect;
      if (!ok) {
        ok = true;
        let at = j, prev = h;
        for (let n = 0; n < 2 && ok; n++) {
          if (at === lim && atEnd) break;
          if (at + 4 > lim) { if (!atEnd) break out; ok = false; break; }
          const g = frameHeader(b, at);
          if (!same(prev, g)) ok = false; else { prev = g; at += g.length; }
        }
      }
      if (ok) {
        if (h.layer !== 3) { st.layer12++; st.skipped += h.length; i = j; st.expect = base + j; continue; }
        st.locked = true;
        frame(st, b, i, h);
        i = j; st.expect = base + j;
        continue;
      }
    } else if (!st.locked && base + i === st.start && free(b, i)) st.free = true;
    junk();
  }
  if (atEnd && i < lim) { st.skipped += lim - i; i = lim; }
  st.next = base + i;
  return atEnd ? b.length : Math.min(i, b.length); // (a tag passed over may end past these bytes: st.next is there)
  function junk() {
    if (!st.locked && base + i - st.start >= LIMITS.sync) throw new Mp3Error(st.free ? 'free' : st.layer12 ? 'layer12' : 'not-mp3', { searched: LIMITS.sync });
    if (base + i === st.expect) st.gaps++;
    st.skipped++; i++;
  }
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

// ---------- a whole file, a piece at a time ----------
// passBlob(blob, st, { from, to, each, told, piece }): walks [from, to) of a Blob (or File) in pieces of `piece` bytes
// (Blob.slice: the file is never read whole); each(bytes, offset) gets every byte of [from, to) once, in order, as walk
// left it (changed when st.steps is not 0); told(offset, st) before the first piece and after each. The worker and the Node tests both use it.
export async function passBlob(blob, st, { from = 0, to = blob.size, each = null, told = null, piece = 1 << 20 } = {}) {
  let carry = null, base = from;
  if (told) told(from, st);
  for (let at = from; at < to;) {
    const z = Math.min(to, at + piece);
    let b = new Uint8Array(await blob.slice(at, z).arrayBuffer());
    if (b.length !== z - at) throw new Mp3Error('unreadable');
    if (carry && carry.length) { const c = new Uint8Array(carry.length + b.length); c.set(carry); c.set(b, carry.length); b = c; }
    at = z;
    const done = walk(st, b, base, at >= to);
    if (each && done) each(b.subarray(0, done), base);
    carry = b.subarray(done); base += done;
    if (told) told(at, st);
  }
  if (carry && carry.length && each) each(carry, base);
}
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
