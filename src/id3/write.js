// Building ID3v2 tags again with some frames replaced or added.
import { encodeString, terminator } from './text.js';
import { unsync } from './tags.js'; // used for ID3v2.4 frames

export function concat(list) {
  let n = 0;
  for (const b of list) n += b.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const b of list) { out.set(b, o); o += b.length; }
  return out;
}
const ss = (n) => new Uint8Array([(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]);
const be32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// Frame data for a text model with new strings (JS strings), written in encoding `enc` (1 or 3).
// kind decides where terminators go (see tags.js textModel).
export function frameData(kind, model, strings, enc, version) {
  const t = terminator(enc);
  const parts = [new Uint8Array([enc]), model.prefix];
  if (kind === 'text') {
    if (version === 4) strings.forEach((s, i) => { if (i) parts.push(t); parts.push(encodeString(s, enc)); });
    else parts.push(encodeString(strings.join('/'), enc));
  } else if (kind === 'usertext' || kind === 'lang') {
    parts.push(encodeString(strings[0], enc), t, encodeString(strings[1], enc));
  } else if (kind === 'user') {
    parts.push(encodeString(strings[0], enc));
  } else if (kind === 'userurl' || kind === 'picture') {
    parts.push(encodeString(strings[0], enc), t, model.suffix);
  } else if (kind === 'list') {
    for (const s of strings) parts.push(encodeString(s, enc), t);
  }
  return concat(parts);
}

// A frame header and data. flags: [b0, b1]; group: group byte or null. For v2.4 with unsyncData the bytes after the
// header are unsynchronised and the frame's unsynchronisation flag is set.
export function frameBytes(version, id, flags, group, data, unsyncData) {
  if (version === 2) return concat([ascii(id), new Uint8Array([data.length >>> 16, (data.length >>> 8) & 0xff, data.length & 0xff]), data]);
  let body = group !== null && group !== undefined ? concat([new Uint8Array([group]), data]) : data;
  let f1 = flags[1];
  if (version === 4 && unsyncData) { body = unsync(body); f1 |= 0x02; }
  const size = version === 4 ? ss(body.length) : be32(body.length);
  return concat([ascii(id), size, new Uint8Array([flags[0], f1]), body]);
}

// Header flags kept on a changed frame: the status flags and grouping. Compression, encryption, unsynchronisation
// and the data length indicator are not carried over (changed frames are never compressed or encrypted).
export const keptFlags = (version, flags) => version === 3 ? [flags[0] & 0xe0, flags[1] & 0x20] : version === 4 ? [flags[0] & 0x70, flags[1] & 0x40] : [0, 0];

// The frame as it was, with its size field written the way the version says when the tag used the other way.
function unchangedFrame(tag, f) {
  if (tag.version === 2 || !tag.sizeFixed) return f.raw;
  const out = f.raw.slice();
  out.set(tag.version === 4 ? ss(f.size) : be32(f.size), 4);
  return out;
}

// Rebuilds a tag. changed: Map from frame index to new frame bytes; added: [frame bytes] put after the last frame.
// Returns the bytes of the whole tag (header, extended header dropped, frames, padding or footer) and notes.
export function buildTag(tag, changed, added, opts) {
  const v = tag.version;
  const notes = [];
  const frames = [];
  tag.frames.forEach((f, i) => frames.push(changed.has(i) ? changed.get(i) : unchangedFrame(tag, f)));
  for (const a of added) frames.push(a);
  let body = concat(frames);
  if (tag.ext) notes.push('extended-header-dropped');
  if (tag.keep) notes.push('bytes-after-frames-kept');
  if (tag.sizeFixed) notes.push('frame-size-fields-rewritten');
  // ID3v2.2/2.3 unsynchronisation covers the whole tag, and readers differ on whether frame sizes count the bytes
  // before or after it (ffprobe 8.1 read such a rewritten title one character short). The new tag is written
  // without it; the frames' content is the same. In ID3v2.4 each frame carries its own flag and the flag is kept.
  let flags = tag.flags & (v === 2 ? 0x00 : v === 3 ? 0x20 : 0xb0); // keep experimental, footer, v2.4 unsynchronisation
  if (v < 4 && tag.unsync) notes.push('unsynchronisation-removed');
  let size = body.length;
  if (!tag.footer) {
    // the same total size as before when the frames fit, so nothing after the tag moves; otherwise new padding
    // (not when bytes after the frames are kept: they follow the new tag as they were)
    const room = tag.position === 'front' && !tag.keep && tag.size >= size ? tag.size : size + (tag.position === 'front' ? opts.padding : 0);
    size = room;
  }
  if (size > 0x0fffffff) return { error: 'tag-too-large' };
  const out = new Uint8Array(10 + size + (tag.footer ? 10 : 0));
  out.set(ascii('ID3'), 0); out[3] = v; out[4] = tag.revision; out[5] = flags; out.set(ss(size), 6);
  out.set(body, 10);
  if (tag.footer) { out.set(ascii('3DI'), 10 + size); out[13 + size] = v; out[14 + size] = tag.revision; out[15 + size] = flags; out.set(ss(size), 16 + size); }
  return { bytes: out, notes };
}

// A new tag holding only the given frames (used when a file has no ID3v2 tag in front).
export function newTag(version, frames, padding) {
  const body = concat(frames);
  const size = body.length + padding;
  const out = new Uint8Array(10 + size);
  out.set(ascii('ID3'), 0); out[3] = version; out[4] = 0; out[5] = 0; out.set(ss(size), 6);
  out.set(body, 10);
  return out;
}
