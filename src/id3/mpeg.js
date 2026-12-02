// MPEG audio (MPEG-1, MPEG-2, MPEG-2.5; Layer I, II, III) frame headers, only as far as needed to find where the
// audio starts and to tell MP3 from other audio files. Header fields and tables: see SOURCES.md.
const BR = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SR = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 2.5: [11025, 12000, 8000] };

// The frame header at b[i..i+3], or null. Free-format frames (bitrate index 0) are not accepted: their length is not
// in the header.
export function frameHeader(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const v = (b[i + 1] >> 3) & 3, l = (b[i + 1] >> 1) & 3;
  const bri = b[i + 2] >> 4, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
  if (v === 1 || l === 0 || bri === 0 || bri === 15 || sri === 3) return null;
  const version = v === 3 ? 1 : v === 2 ? 2 : 2.5;
  const layer = 4 - l;
  const bitrate = BR[version === 1 ? `1-${layer}` : layer === 1 ? '2-1' : '2-2'][bri] * 1000;
  const sampleRate = SR[version][sri];
  // bytes per frame = samples per frame / 8 * bitrate / sample rate, plus the padding slot (4 bytes in Layer I)
  let length;
  if (layer === 1) length = (Math.floor(12 * bitrate / sampleRate) + pad) * 4;
  else if (layer === 3 && version !== 1) length = Math.floor(72 * bitrate / sampleRate) + pad;
  else length = Math.floor(144 * bitrate / sampleRate) + pad;
  return { version, layer, bitrate, sampleRate, padding: !!pad, channels: (b[i + 3] >> 6) === 3 ? 1 : 2, crc: !(b[i + 1] & 1), length };
}

// First offset in b (from `from`) where a frame header is followed by another frame header of the same version, layer
// and sample rate at the computed length, or by the end of the audio (atEnd = b.length is the end of the audio).
export function findFrames(b, from, atEnd) {
  for (let i = from; i + 4 <= b.length; i++) {
    if (b[i] !== 0xff) continue;
    const h = frameHeader(b, i);
    if (!h) continue;
    const j = i + h.length;
    if (atEnd && j === b.length) return { at: i, header: h };
    const g = frameHeader(b, j);
    if (g && g.version === h.version && g.layer === h.layer && g.sampleRate === h.sampleRate) return { at: i, header: h };
  }
  return null;
}

const ascii = (b, i, n) => { let s = ''; for (let k = i; k < i + n && k < b.length; k++) s += String.fromCharCode(b[k]); return s; };
// Other audio and container formats, recognised by their first bytes (after any ID3v2 tags).
export function otherFormat(b, i) {
  const four = ascii(b, i, 4);
  if (four === 'fLaC') return 'flac';
  if (four === 'OggS') return 'ogg';
  if (four === 'RIFF' && ascii(b, i + 8, 4) === 'WAVE') return 'wav';
  if (four === 'RIFF') return 'riff';
  if (four === 'FORM' && /^AIF[FC]$/.test(ascii(b, i + 8, 4))) return 'aiff';
  if (ascii(b, i + 4, 4) === 'ftyp') return 'mp4';
  if (four === 'MAC ') return 'ape';
  if (four === 'wvpk') return 'wavpack';
  if (ascii(b, i, 5) === '#!AMR') return 'amr';
  if (four === '.snd') return 'au';
  if (b[i] === 0xff && (b[i + 1] & 0xf6) === 0xf0) return 'aac-adts';
  return null;
}
