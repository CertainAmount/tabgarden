// Raw PCM to WAV engine: a file of audio samples with no header (.raw, .pcm, .bin, .dat) read as a format the person
// picks (sample type, channels, sample rate, bytes to skip), scored, drawn, and wrapped in a WAV header. Pure
// functions; nothing here touches a page, so the Node tests and the measurement scripts import it as it is.
//
// What is written comes from public descriptions of the format: Microsoft's WAVEFORMATEX and WAVEFORMATEXTENSIBLE pages
// (fields, nBlockAlign = channels x container bytes, the speaker mask bits in order, cbSize 22, the SubFormat GUID made
// of the format tag and 0000-0010-8000-00AA00389B71), RFC 2361 (format codes 1, 3, 6 and 7) and the RIFF layout (a chunk
// is a 4-byte id, a 32-bit little-endian size, its body and one pad byte when the size is odd; non-PCM formats carry a
// fact chunk with the number of sample frames). The decoders of mu-law and A-law follow ITU-T G.711.
// Sources and the dates they were read: research/raw-pcm-to-wav/SOURCES.md.

export class RawError extends Error {
  constructor(code, info = {}) { super(code); this.name = 'RawError'; this.code = code; this.info = info; }
}

// ---------- the sample types ----------
// bytes: container size; kind: 'uint' | 'int' | 'float' | 'ulaw' | 'alaw'; be: big-endian
export const TYPES = {
  u8: { bytes: 1, kind: 'uint', be: false },
  s8: { bytes: 1, kind: 'int', be: false },
  s16le: { bytes: 2, kind: 'int', be: false },
  s16be: { bytes: 2, kind: 'int', be: true },
  s24le: { bytes: 3, kind: 'int', be: false },
  s24be: { bytes: 3, kind: 'int', be: true },
  s32le: { bytes: 4, kind: 'int', be: false },
  s32be: { bytes: 4, kind: 'int', be: true },
  f32le: { bytes: 4, kind: 'float', be: false },
  f32be: { bytes: 4, kind: 'float', be: true },
  ulaw: { bytes: 1, kind: 'ulaw', be: false },
  alaw: { bytes: 1, kind: 'alaw', be: false },
};
export const TYPE_IDS = Object.keys(TYPES);

// what a reading and the WAV may be (planWav refuses past them, each with its own code)
export const LIMITS = {
  channels: 32,           // channels a file may be read with (Web Audio API: an AudioBuffer holds at least 32)
  rateMin: 1000,          // sample rates the box takes, in Hz
  rateMax: 768000,
  wav: 0xffffffff,        // a RIFF WAV's size field is 32 bits: the whole WAV less its first 8 bytes at most this
};
// how much is read at a time (not limits on the file)
export const SIZES = {
  listenSeconds: 30,      // the part played at a time
  listenSamples: 6000000, // at most this many samples (of every channel) read for Play at a time: 30 s of 2 channels at 96 kHz, fewer seconds above
  scoreBytes: 1 << 20,    // the bytes read for the estimates, in pieces spread over the file
  overviewColumns: 2000,  // the columns of the whole-file picture
};
export const SPEAKER_BITS = 18; // the speaker positions WAVEFORMATEXTENSIBLE names (SPEAKER_FRONT_LEFT .. TOP_BACK_RIGHT)

// ---------- G.711 ----------
// mu-law: the byte is inverted; sign, a 3-bit segment and a 4-bit step; ((step << 3) + 0x84) << segment, less 0x84
export function ulawValue(b) {
  const u = ~b & 0xff, t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return u & 0x80 ? 0x84 - t : t - 0x84;
}
// A-law: every other bit is inverted (0x55); sign set = positive; segment 0 has no leading one
export function alawValue(b) {
  const a = b ^ 0x55, seg = (a & 0x70) >> 4;
  let t = (a & 0x0f) << 4;
  t = seg === 0 ? t + 8 : (t + 0x108) << (seg - 1);
  return a & 0x80 ? t : -t;
}
const ULAW = new Float32Array(256), ALAW = new Float32Array(256);
for (let i = 0; i < 256; i++) { ULAW[i] = ulawValue(i) / 32768; ALAW[i] = alawValue(i) / 32768; }

// decode(bytes, type, channels, frames, out?) -> Float32Array of frames x channels samples, interleaved, from -1 to 1
// (a float sample keeps its value: NaN, infinities and values past 1 come out as they are; the caller counts them)
export function decode(bytes, type, channels, frames = Math.floor(bytes.length / (TYPES[type].bytes * channels)), out = null) {
  const t = TYPES[type], n = frames * channels, o = out && out.length >= n ? out : new Float32Array(n);
  const b = bytes;
  switch (type) {
    case 'u8': for (let i = 0; i < n; i++) o[i] = (b[i] - 128) / 128; break;
    case 's8': for (let i = 0; i < n; i++) o[i] = ((b[i] << 24) >> 24) / 128; break;
    case 'ulaw': for (let i = 0; i < n; i++) o[i] = ULAW[b[i]]; break;
    case 'alaw': for (let i = 0; i < n; i++) o[i] = ALAW[b[i]]; break;
    case 's16le': for (let i = 0, p = 0; i < n; i++, p += 2) o[i] = (((b[p + 1] << 24) >> 16) | b[p]) / 32768; break;
    case 's16be': for (let i = 0, p = 0; i < n; i++, p += 2) o[i] = (((b[p] << 24) >> 16) | b[p + 1]) / 32768; break;
    case 's24le': for (let i = 0, p = 0; i < n; i++, p += 3) o[i] = (((b[p + 2] << 24) >> 8) | (b[p + 1] << 8) | b[p]) / 8388608; break;
    case 's24be': for (let i = 0, p = 0; i < n; i++, p += 3) o[i] = (((b[p] << 24) >> 8) | (b[p + 1] << 8) | b[p + 2]) / 8388608; break;
    case 's32le': for (let i = 0, p = 0; i < n; i++, p += 4) o[i] = ((b[p + 3] << 24) | (b[p + 2] << 16) | (b[p + 1] << 8) | b[p]) / 2147483648; break;
    case 's32be': for (let i = 0, p = 0; i < n; i++, p += 4) o[i] = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) / 2147483648; break;
    case 'f32le': case 'f32be': {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), le = !t.be;
      for (let i = 0, p = 0; i < n; i++, p += 4) o[i] = dv.getFloat32(p, le);
      break;
    }
    default: throw new RawError('type', { type });
  }
  return o;
}

// ---------- the estimates ----------
// How smooth a reading is: the energy of the differences between neighbouring samples of a channel over the energy of
// the samples about their mean, summed over the channels and the pieces read. Sound that was recorded or made for
// people to hear changes little from one sample to the next, so its right reading scores low; a reading with the wrong
// byte order, sample size or channel count mixes unrelated bytes and scores near 2, as white noise does. A piece with
// no change at all (silence) adds nothing. A float reading with values that are not numbers or far past full scale,
// or a reading of nothing but silence, has no score.
// Steps: the differences into even and odd frames are summed apart. Two channels that hold the same sound, read as one,
// give each sample twice (a a b b c c): the differences inside a pair are 0 and the reading would look twice as smooth
// as it is. The score is the larger half doubled, times (1 + uneven^2), uneven = 1 - smaller half / larger half: about
// the plain score for sound, twice the true reading's score for samples given twice (2026-12-16: two macOS alert sounds
// with the same left and right channel came out as mono, played an octave low and twice as long).
// Pieces: [{ at, bytes }] where at is the piece's place in the audio (bytes from the start of the audio, after the bytes
// skipped), so each reading starts at a whole frame and counts its frames from the start of the audio.
export function smoothness(pieces, type, channels) {
  const t = TYPES[type], fb = t.bytes * channels;
  let even = 0, odd = 0, energy = 0, frames = 0, bad = 0, total = 0;
  const live = new Uint8Array(channels), chDiff = new Float64Array(channels), chEnergy = new Float64Array(channels);
  for (const piece of pieces) {
    const skip = (fb - (piece.at % fb)) % fb, n = Math.floor((piece.bytes.length - skip) / fb);
    if (n < 2) continue;
    const x = decode(piece.bytes.subarray(skip), type, channels, n), parity = ((piece.at + skip) / fb) & 1;
    for (let c = 0; c < channels; c++) {
      let sum = 0, sq = 0, de = 0, dd = 0, prev = 0;
      for (let i = 0, k = c; i < n; i++, k += channels) {
        let v = x[k];
        if (!Number.isFinite(v) || Math.abs(v) > 16) { bad++; v = 0; }
        if (i) { const d = (v - prev) * (v - prev); if ((i + parity) & 1) dd += d; else de += d; }
        sum += v; sq += v * v; prev = v;
      }
      total += n;
      const e = sq - (sum * sum) / n;
      if (e > 1e-18 * n) { even += de; odd += dd; energy += e; live[c] = 1; chDiff[c] += de + dd; chEnergy[c] += e; }
    }
    frames += n;
  }
  if (!total || bad > total * 0.001 || !(energy > 0)) return { score: null, frames, bad, live: 0, worst: null };
  const hi = Math.max(even, odd), uneven = hi > 0 ? 1 - Math.min(even, odd) / hi : 0;
  // worst: the highest score of one channel (a silent channel counts as the worst), for "every channel is sound"
  let worst = 0;
  for (let c = 0; c < channels; c++) worst = Math.max(worst, live[c] ? chDiff[c] / chEnergy[c] : Infinity);
  return { score: ((2 * hi) / energy) * (1 + uneven * uneven), plain: (even + odd) / energy, uneven, frames, bad, live: live.reduce((a, b) => a + b, 0), worst };
}

export const SMOOTH = 0.5; // a score this low is far from noise (about 2): sound, not mixed-up bytes
// The readings tried: every sample type with 1 to `channels` channels, lowest score first.
export function rankReadings(pieces, { types = TYPE_IDS, channels = 8 } = {}) {
  const out = [];
  for (const type of types) for (let ch = 1; ch <= channels; ch++) {
    const s = smoothness(pieces, type, ch);
    if (s.score !== null) out.push({ type, channels: ch, score: s.score, worst: s.worst });
  }
  const frame = (x) => TYPES[x.type].bytes * x.channels;
  // A wide sample can hide two smooth narrow ones: 16-bit stereo read as 32-bit mono gives the left channel with the
  // right one as tiny noise in the low bits, and scores as well as the right reading. When a reading with smaller
  // samples and the same frame size is smooth in every one of its channels (each under SMOOTH; a silent channel is not),
  // the wide reading scores no better than it, so the reading that explains every byte comes first (2026-12-16: 16-bit
  // big-endian stereo music, the only miss of 24 made-up files; 32-bit speech whose low 16 bits are 0, read as 16-bit
  // stereo, has a silent channel and does not count). Narrow readings of 16 bits or more only: the low byte of quiet,
  // slow 16-bit sound changes in small steps too, so 8-bit readings of 16-bit files can look smooth in every channel
  // (2026-12-16: two macOS alert sounds as 16-bit stereo, read as 8-bit with 4 channels).
  for (const a of out) for (const b of out) {
    if (b === a || TYPES[b.type].bytes < 2 || TYPES[b.type].bytes >= TYPES[a.type].bytes || frame(b) !== frame(a)) continue;
    if (b.worst < SMOOTH && a.score < b.score) { a.score = b.score; a.hides = `${b.type}/${b.channels}`; }
  }
  // lowest first; on a tie (scores within 1 %) a reading with sound in every channel, then the smaller frame, then the
  // order of TYPES (8 and 16-bit first)
  const silent = (x) => (x.worst === Infinity ? 1 : 0);
  out.sort((a, b) => (Math.abs(a.score - b.score) <= 0.01 * Math.max(a.score, b.score)
    ? silent(a) - silent(b) || frame(a) - frame(b) || TYPE_IDS.indexOf(a.type) - TYPE_IDS.indexOf(b.type)
    : a.score - b.score));
  return out;
}

// Where to read the pieces for the estimates: `count` pieces of `size` bytes, the first at the start of the audio, the
// others spread evenly to its end (a file shorter than count x size is read whole, in one piece)
export function piecePlaces(audioBytes, { count = 16, size = SIZES.scoreBytes / 16 } = {}) {
  if (audioBytes <= count * size) return [{ at: 0, length: audioBytes }];
  const out = [];
  for (let i = 0; i < count; i++) out.push({ at: Math.floor(((audioBytes - size) * i) / (count - 1)), length: size });
  return out;
}

// lookAt(blob, skip) -> { readings: the first 8 of rankReadings, audio: the bytes after skip } read from the pieces of
// piecePlaces only (Blob.slice): what the page's worker does when a file is chosen. RawError 'empty', 'skip'.
export async function lookAt(blob, skip = 0) {
  const size = blob.size;
  if (!size) throw new RawError('empty', { size, skip, frame: 1 });
  if (!Number.isInteger(skip) || skip < 0 || skip >= size) throw new RawError('skip', { skip, size });
  const audio = size - skip, pieces = [];
  for (const p of piecePlaces(audio)) pieces.push({ at: p.at, bytes: new Uint8Array(await blob.slice(skip + p.at, skip + p.at + p.length).arrayBuffer()) });
  return { audio, readings: rankReadings(pieces).slice(0, 8).map((x) => ({ type: x.type, channels: x.channels, score: x.score })) };
}

// ---------- the sample rate from the file's name ----------
// "16k", "44.1kHz", "8khz", "48000", "22050hz": a rate written in the name, when it is one of the usual ones. The
// bytes say nothing of the rate; a name may. { rate, text } or null.
export const RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000];
export function rateFromName(name) {
  const s = String(name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const re = /(?:^|[^A-Za-z0-9.])(\d{1,6}(?:\.\d{1,3})?)\s?(k(?:hz)?|hz)?(?=$|[^A-Za-z0-9])/gi;
  let m, found = null;
  while ((m = re.exec(s))) {
    const unit = (m[2] || '').toLowerCase(), v = Number(m[1]);
    const rate = unit.startsWith('k') ? Math.round(v * 1000) : unit === 'hz' || !unit ? v : NaN;
    if (unit.startsWith('k') && rate === 11000) { found = { rate: 11025, text: m[0].replace(/^[^0-9]/, '') }; continue; }
    if (unit.startsWith('k') && rate === 22000) { found = { rate: 22050, text: m[0].replace(/^[^0-9]/, '') }; continue; }
    if (unit.startsWith('k') && rate === 44000) { found = { rate: 44100, text: m[0].replace(/^[^0-9]/, '') }; continue; }
    if (unit.startsWith('k') && rate === 88000) { found = { rate: 88200, text: m[0].replace(/^[^0-9]/, '') }; continue; }
    if (RATES.includes(rate)) found = { rate, text: m[0].replace(/^[^0-9]/, '') };
  }
  return found;
}

// A length in seconds as m:ss.mmm (h:mm:ss.mmm from an hour), rounded to the millisecond before the minutes are taken:
// 59.9996 s is 1:00.000, not 0:60.000 (review 2026-12-16)
export function clock(sec) {
  const t = Math.round(sec * 1000), h = Math.floor(t / 3600000), m = Math.floor((t % 3600000) / 60000), x = ((t % 60000) / 1000).toFixed(3).padStart(6, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}

// ---------- the WAV file ----------
const GUID_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
const TAG = { uint: 1, int: 1, float: 3, alaw: 6, ulaw: 7 };
// how the WAV holds each type: its format code, and what is done to the bytes on the way (none: the file's bytes as
// they are; swap: the bytes of each sample reversed, little-endian being the only order a RIFF WAV has; sign: the top
// bit of each byte flipped, an 8-bit WAV sample being unsigned)
export function wavFormat(type, channels) {
  const t = TYPES[type];
  const extensible = channels > 2 || (t.bytes > 2 && t.kind === 'int');
  return { tag: TAG[t.kind], extensible, bits: t.bytes * 8, change: t.be ? 'swap' : type === 's8' ? 'sign' : 'none' };
}
// speaker mask: mono front center, stereo front left and right, more: the first positions in Microsoft's order
export const channelMask = (n) => (n === 1 ? 0x4 : n === 2 ? 0x3 : n <= SPEAKER_BITS ? 2 ** n - 1 : 0);

// planWav(size, { type, channels, rate, skip }) -> what the WAV will hold, before anything is read:
//   { audio: bytes of whole frames after the skipped bytes, frames, dropped: bytes of an incomplete last frame,
//     pad: 0 or 1, head: the header bytes (Uint8Array), total: the WAV's size, format: wavFormat(), seconds }
// RawError: 'empty' (no whole frame after the skipped bytes), 'skip' (skip past the end), 'rate', 'channels', 'type',
// 'too-big' (over the 4 GiB a RIFF WAV can hold: info.limit, info.total)
export function planWav(size, { type, channels, rate, skip = 0 }) {
  const t = TYPES[type];
  if (!t) throw new RawError('type', { type });
  if (!Number.isInteger(channels) || channels < 1 || channels > LIMITS.channels) throw new RawError('channels', { channels, limit: LIMITS.channels });
  if (!Number.isInteger(rate) || rate < LIMITS.rateMin || rate > LIMITS.rateMax) throw new RawError('rate', { rate, min: LIMITS.rateMin, max: LIMITS.rateMax });
  if (!Number.isInteger(skip) || skip < 0) throw new RawError('skip', { skip, size });
  if (skip >= size) throw new RawError('skip', { skip, size });
  const fb = t.bytes * channels, frames = Math.floor((size - skip) / fb), audio = frames * fb;
  if (!frames) throw new RawError('empty', { size, skip, frame: fb });
  const format = wavFormat(type, channels), pad = audio & 1;
  const head = header({ format, channels, rate, frames, audio });
  const total = head.length + audio + pad;
  if (total - 8 > LIMITS.wav) throw new RawError('too-big', { limit: LIMITS.wav, size: total - 8, total });
  return { audio, frames, dropped: size - skip - audio, pad, head, total, format, seconds: frames / rate, frameBytes: fb };
}

function header({ format, channels, rate, frames, audio }) {
  const fmtSize = format.extensible ? 40 : format.tag === 1 ? 16 : 18;
  const fact = format.tag !== 1 || format.extensible ? 12 : 0;
  const len = 12 + 8 + fmtSize + fact + 8;
  const h = new Uint8Array(len), dv = new DataView(h.buffer);
  const id = (o, s) => { for (let i = 0; i < 4; i++) h[o + i] = s.charCodeAt(i); };
  const block = (format.bits / 8) * channels;
  id(0, 'RIFF'); dv.setUint32(4, len - 8 + audio + (audio & 1), true); id(8, 'WAVE');
  id(12, 'fmt '); dv.setUint32(16, fmtSize, true);
  dv.setUint16(20, format.extensible ? 0xfffe : format.tag, true);
  dv.setUint16(22, channels, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * block, true);
  dv.setUint16(32, block, true);
  dv.setUint16(34, format.bits, true);
  let p = 36;
  if (fmtSize >= 18) { dv.setUint16(36, fmtSize - 18, true); p = 38; }
  if (format.extensible) {
    dv.setUint16(38, format.bits, true);            // valid bits: the whole container
    dv.setUint32(40, channelMask(channels), true);
    dv.setUint16(44, format.tag, true);             // SubFormat: the format code, then the fixed tail
    h.set(GUID_TAIL, 46);
    p = 60;
  }
  if (fact) { id(p, 'fact'); dv.setUint32(p + 4, 4, true); dv.setUint32(p + 8, frames, true); p += 12; }
  id(p, 'data'); dv.setUint32(p + 4, audio, true);
  return h;
}

// change(bytes, how, sampleBytes): the bytes of whole samples changed in place for the WAV (swap: each sample's bytes
// reversed; sign: each byte's top bit flipped); 'none' leaves them
export function change(bytes, how, sampleBytes) {
  if (how === 'sign') { for (let i = 0; i < bytes.length; i++) bytes[i] ^= 0x80; return bytes; }
  if (how !== 'swap' || sampleBytes < 2) return bytes;
  const n = bytes.length - (bytes.length % sampleBytes);
  if (sampleBytes === 2) for (let i = 0; i < n; i += 2) { const a = bytes[i]; bytes[i] = bytes[i + 1]; bytes[i + 1] = a; }
  else if (sampleBytes === 3) for (let i = 0; i < n; i += 3) { const a = bytes[i]; bytes[i] = bytes[i + 2]; bytes[i + 2] = a; }
  else for (let i = 0; i < n; i += 4) { const a = bytes[i], b = bytes[i + 1]; bytes[i] = bytes[i + 3]; bytes[i + 1] = bytes[i + 2]; bytes[i + 2] = b; bytes[i + 3] = a; }
  return bytes;
}

// overview(bytes, type, channels, columns) -> { min, max } per column (Float32Array each) of all channels together,
// for the picture of a stretch of audio: the lowest and highest sample of each column
export function peaks(x, channels, columns) {
  const frames = Math.floor(x.length / channels), min = new Float32Array(columns).fill(0), max = new Float32Array(columns).fill(0);
  if (!frames) return { min, max };
  for (let col = 0; col < columns; col++) {
    const a = Math.floor((frames * col) / columns), b = Math.max(a + 1, Math.floor((frames * (col + 1)) / columns));
    let lo = Infinity, hi = -Infinity;
    for (let f = a; f < b && f < frames; f++) for (let c = 0, k = f * channels; c < channels; c++, k++) { const v = x[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
    min[col] = Number.isFinite(lo) ? lo : 0; max[col] = Number.isFinite(hi) ? hi : 0;
  }
  return { min, max };
}
