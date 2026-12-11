// Walking the frames of an MP3 file, shared by MP3 Volume Without Re-encoding (src/mp3-gain.js, which changes each
// frame's gain values) and Join MP3 Without Re-encoding (src/mp3-join.js, which copies the frames of several files into
// one). Taken out of src/mp3-gain.js unchanged (2026-12-12), so both read a file the same way: the tags at both ends, an
// ID3v2 tag or bytes that are not frames between frames, Layer I and II frames, a last frame cut off.
//
// Sources: the frame header layout as src/id3/mpeg.js reads it; where a Xing/Info and a VBRI header sit (the LAME tag
// specification, gabriel.mp3-tech.org/mp3infotag.html); the ID3v2 header (id3.org, ID3v2.3.0 and ID3v2.4.0 structure);
// APEv2 and Lyrics3 v2 footers as research/mp3-volume-without-re-encoding/SOURCES.md lists them.
//
//   audioRange(blob)                    where the MP3 frames can be: after the ID3v2 tags at the start, before the
//                                       APEv2, Lyrics3 v2 and ID3v1 tags at the end
//   newFrames({ start, end, onFrame })  the state of one pass; onFrame(st, b, i, h) is called for each Layer III frame
//                                       (b[i..] holds the whole frame, h its header from src/id3/mpeg.js frameHeader)
//   walk(st, bytes, base, last)         goes through the frames in bytes (file offset base); returns how many of the
//                                       bytes are final (the rest is given again, with more, in the next call)
//   passBlob(blob, st, { … })           walk over a Blob a piece at a time
//   infoFrame(b, i, h, side)            a Xing, Info or VBRI header frame (it holds no audio)
import { frameHeader } from './id3/mpeg.js';

const MiB = 1048576;
export const SYNC = MiB; // bytes after the tags at the start searched for the first frames

export class Mp3Error extends Error {
  constructor(code, info = {}) { super(code); this.name = 'Mp3Error'; this.code = code; this.info = info; }
}

export const ascii = (b, i, n) => { let s = ''; for (let k = i; k < i + n && k < b.length; k++) s += String.fromCharCode(b[k]); return s; };
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const bytesOf = async (blob, a, z) => new Uint8Array(await blob.slice(Math.max(0, a), Math.max(0, z)).arrayBuffer());

// ---------- where the frames are ----------
// ID3v2 at the start (one after another; the size is 28 bits in four 7-bit bytes, plus 10 for the header and 10 for a
// v2.4 footer), then at the end, from the last byte back: ID3v1 (128 bytes, "TAG"), an APEv2 tag (32-byte footer
// "APETAGEX", with its 32-byte header when flag bit 31 says so), Lyrics3 v2 ("LYRICS200" after a 6-digit size), and an
// ID3v1 again after those. Bytes outside [start, end) are copied as they are. ends: what was found at the end, last
// first ('id3v1', 'ape', 'lyrics3').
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
  const ends = [];
  const at = async (n) => bytesOf(blob, end - n, end);
  for (let round = 0; round < 4 && end > start; round++) {
    if (end - start >= 128 && ascii(await at(128), 0, 3) === 'TAG') { end -= 128; ends.push('id3v1'); continue; }
    if (end - start >= 32) {
      const f = await at(32);
      if (ascii(f, 0, 8) === 'APETAGEX') {
        const n = u32le(f, 12), flags = u32le(f, 20), all = n + (flags & 0x80000000 ? 32 : 0);
        if (n >= 32 && all <= end - start) { end -= all; ends.push('ape'); continue; }
      }
    }
    if (end - start >= 15) {
      const f = await at(15);
      if (ascii(f, 6, 9) === 'LYRICS200' && /^\d{6}$/.test(ascii(f, 0, 6))) {
        const n = Number(ascii(f, 0, 6)) + 15;
        if (n <= end - start) { end -= n; ends.push('lyrics3'); continue; }
      }
    }
    break;
  }
  return { start: Math.min(start, size), end: Math.max(end, Math.min(start, size)), size, tags, ends };
}

// the bytes of an ID3v2 tag at b[i] (header, body, a v2.4 footer), or 0 when no valid tag header is there
function id3Size(h, i) {
  if (h[i] !== 0x49 || h[i + 1] !== 0x44 || h[i + 2] !== 0x33 || h[i + 3] === 0xff || h[i + 4] === 0xff || (h[i + 6] | h[i + 7] | h[i + 8] | h[i + 9]) & 0x80) return 0;
  return 10 + ((h[i + 6] << 21) | (h[i + 7] << 14) | (h[i + 8] << 7) | h[i + 9]) + (h[i + 3] === 4 && h[i + 5] & 0x10 ? 10 : 0);
}

// side information bytes: [MPEG-1, MPEG-2/2.5] for [mono, stereo]
export const SIDE = { 1: [17, 32], 2: [9, 17] };
export const sideOf = (h) => SIDE[h.version === 1 ? 1 : 2][h.channels === 1 ? 0 : 1];

export const free = (b, i) => b[i] === 0xff && (b[i + 1] & 0xe6) === 0xe2 && ((b[i + 1] >> 3) & 3) !== 1 && (b[i + 2] >> 4) === 0 && ((b[i + 2] >> 2) & 3) !== 3;
// a Xing or Info header (LAME, and other encoders) right after the side information, or a VBRI header 32 bytes after
// the frame header: a frame that holds no audio
export function infoFrame(b, i, h, side) {
  for (const o of [4 + side, 6 + side]) { const t = ascii(b, i + o, 4); if (t === 'Xing' || t === 'Info') return true; }
  return ascii(b, i + 36, 4) === 'VBRI';
}

// ---------- one pass over the frames ----------
export function newFrames({ start = 0, end = Infinity, onFrame = () => {} } = {}) {
  return { start, end, onFrame, next: start, expect: -1, locked: false, skipped: 0, gaps: 0, cut: 0, layer12: 0, free: false, tagsBetween: 0 };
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
        if (n) { const to = Math.min(base + i + n, st.end); st.skipped += to - (base + i); st.tagsBetween++; i = to - base; st.expect = -1; continue; }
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
        st.onFrame(st, b, i, h, base);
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
    if (!st.locked && base + i - st.start >= SYNC) throw new Mp3Error(st.free ? 'free' : st.layer12 ? 'layer12' : 'not-mp3', { searched: SYNC });
    if (base + i === st.expect) st.gaps++;
    st.skipped++; i++;
  }
}

// ---------- a whole file, a piece at a time ----------
// passBlob(blob, st, { from, to, each, told, piece }): walks [from, to) of a Blob (or File) in pieces of `piece` bytes
// (Blob.slice: the file is never read whole); each(bytes, offset) gets every byte of [from, to) once, in order, as walk
// left it (changed when onFrame changes it); told(offset, st) before the first piece and after each.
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
