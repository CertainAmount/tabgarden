// Reading ID3v2 tags (2.2, 2.3, 2.4), ID3v1/1.1, and locating APEv2, Lyrics3 and appended ID3v2 tags at the end.
import { splitStrings, trimTerminators, decodeDeclared, ENCODING_NAMES } from './text.js';
import { GENRES } from './genres.js';
import { findFrames } from './mpeg.js';

const ascii = (b, i, n) => { let s = ''; for (let k = i; k < i + n && k < b.length; k++) s += String.fromCharCode(b[k]); return s; };
// the NUL characters at the end taken off (what s.replace(/\0+$/, '') gives; the pattern looked from each NUL of a run
// that does not end the text to the end of the run: time in the square of it)
export const noEndNul = (s) => { let e = s.length; while (e > 0 && s.charCodeAt(e - 1) === 0) e--; return s.slice(0, e); };
export const syncsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
const isSyncsafe = (b, i) => !((b[i] | b[i + 1] | b[i + 2] | b[i + 3]) & 0x80);
export const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u24 = (b, i) => (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
const le32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

// ID3v2 unsynchronisation: $FF 00 -> $FF when reading
export function deunsync(b) {
  let n = 0;
  for (let i = 0; i < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0x00) n++;
  if (!n) return b;
  const out = new Uint8Array(b.length - n);
  let o = 0;
  for (let i = 0; i < b.length; i++) { out[o++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0x00) i++; }
  return out;
}
// and when writing: a $00 after every $FF that is followed by %111xxxxx or $00, and after a final $FF
export function unsync(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) {
    out.push(b[i]);
    if (b[i] === 0xff && (i + 1 === b.length || b[i + 1] >= 0xe0 || b[i + 1] === 0x00)) out.push(0);
  }
  return Uint8Array.from(out);
}

// the ID3v2 header at b[i], or null
export function v2Header(b, i) {
  if (ascii(b, i, 3) !== 'ID3' || i + 10 > b.length) return null;
  const version = b[i + 3], revision = b[i + 4], flags = b[i + 5];
  if (version === 0xff || revision === 0xff || !isSyncsafe(b, i + 6)) return null;
  return { version, revision, flags, size: syncsafe(b, i + 6) };
}

const ID_RE = { 2: /^[A-Z][A-Z0-9]{2}$/, 3: /^[A-Z][A-Z0-9]{3}$/, 4: /^[A-Z][A-Z0-9]{3}$/ };

// Walks the frames of a tag body (after the extended header) with one rule for the size field. Returns the frames'
// positions and whether the walk ended cleanly (at the end, or at padding that is all zero).
function walk(body, from, version, mode, limit) {
  const hs = version === 2 ? 6 : 10;
  const frames = [];
  let i = from;
  for (;;) {
    if (i >= body.length) return { frames, end: i, clean: true };
    if (body[i] === 0) {
      for (let k = i; k < body.length; k++) if (body[k] !== 0) return { frames, end: i, clean: false, junk: k };
      return { frames, end: i, clean: true, padding: body.length - i };
    }
    if (i + hs > body.length) return { frames, end: i, clean: false, junk: i };
    const id = ascii(body, i, version === 2 ? 3 : 4);
    if (!ID_RE[version].test(id)) return { frames, end: i, clean: false, junk: i };
    let size;
    if (version === 2) size = u24(body, i + 3);
    else if (mode === 'syncsafe') { if (!isSyncsafe(body, i + 4)) return { frames, end: i, clean: false, junk: i }; size = syncsafe(body, i + 4); } else size = u32(body, i + 4);
    if (i + hs + size > body.length) return { frames, end: i, clean: false, junk: i, overrun: true };
    if (frames.length >= limit) return { frames, end: i, clean: false, tooMany: true };
    frames.push({ id, at: i, headerSize: hs, size, flags: version === 2 ? [0, 0] : [body[i + 8], body[i + 9]] });
    i += hs + size;
  }
}

const KIND = (id, v) => {
  if (v === 2) {
    if (id === 'TXX') return 'usertext';
    if (id[0] === 'T') return 'text';
    if (id === 'COM' || id === 'ULT') return 'lang';
    if (id === 'WXX') return 'userurl';
    if (id[0] === 'W') return 'url';
    if (id === 'PIC') return 'picture';
    if (id === 'IPL') return 'list';
    return 'binary';
  }
  if (id === 'TXXX') return 'usertext';
  if (id[0] === 'T') return 'text';
  if (id === 'COMM' || id === 'USLT') return 'lang';
  if (id === 'USER') return 'user';
  if (id === 'WXXX') return 'userurl';
  if (id[0] === 'W') return 'url';
  if (id === 'APIC') return 'picture';
  if (id === 'IPLS') return 'list';
  return 'binary';
};

// The text model of a frame: { enc, prefix, strings: [Uint8Array], suffix, ignored } so that the frame can be
// written again with other strings. null for frames without text the engine reads.
export function textModel(id, kind, data, version) {
  if (kind === 'binary' || kind === 'url' || !data.length) return null;
  const enc = data[0];
  if (enc > 3) return { bad: 'encoding-byte', enc };
  let p = 1, prefix = new Uint8Array(0), suffix = null;
  if (kind === 'lang' || kind === 'user') { if (data.length < 4) return { bad: 'short' }; prefix = data.subarray(1, 4); p = 4; }
  if (kind === 'picture') {
    if (version === 2) { if (data.length < 5) return { bad: 'short' }; prefix = data.subarray(1, 5); p = 5; } else {
      let z = 1; while (z < data.length && data[z] !== 0) z++;
      if (z + 1 >= data.length) return { bad: 'short' };
      prefix = data.subarray(1, z + 2); p = z + 2; // MIME type, its $00, picture type
    }
  }
  const to = data.length;
  let parts, ignored = false;
  if (kind === 'text') {
    if (version < 4) {
      // ID3v2.2/2.3 text frames hold one string: only the first is split off; anything but $00 after it is ignored
      parts = splitStrings(data, p, to, enc, 2);
      if (parts.length > 1) for (let i = parts[1].start; i < to; i++) if (data[i] !== 0) { ignored = true; break; }
      parts = [parts[0]];
    } else parts = splitStrings(data, p, to, enc);
    while (parts.length > 1 && parts[parts.length - 1].end === parts[parts.length - 1].start) parts.pop();
  } else if (kind === 'usertext' || kind === 'lang') {
    parts = splitStrings(data, p, to, enc, 2);
    if (parts.length === 1) parts.push({ start: to, end: to });
  } else if (kind === 'user') {
    parts = [{ start: p, end: to }];
  } else if (kind === 'userurl' || kind === 'picture') {
    const s = splitStrings(data, p, to, enc, 2);
    if (s.length < 2) return { bad: 'short' };
    parts = [s[0]];
    suffix = data.subarray(s[1].start, to);
  } else if (kind === 'list') {
    parts = splitStrings(data, p, to, enc);
    while (parts.length > 1 && parts[parts.length - 1].end === parts[parts.length - 1].start) parts.pop();
  }
  const strings = parts.map((r) => data.subarray(r.start, kind === 'picture' || kind === 'userurl' ? r.end : trimTerminators(data, r.start, r.end, enc)));
  // the last of MAX_STRINGS strings can be nothing but terminators: empty once trimmed, so dropped like the others
  if (kind === 'text' || kind === 'list') while (strings.length > 1 && !strings[strings.length - 1].length) strings.pop();
  return { enc, prefix, strings, suffix, ignored };
}

// Reads the frames of one tag. b: the whole tag as stored (header, body, footer). Returns the tag description.
export function readTag(b, at, position, index, limits) {
  const h = v2Header(b, 0);
  const tag = { index, at, position, version: h.version, revision: h.revision, flags: h.flags, size: h.size, total: 10 + h.size, unsync: !!(h.flags & 0x80), ext: null, footer: false, experimental: false, frames: [], padding: 0, notes: [], readable: true, raw: b };
  const v = h.version;
  if (v < 2 || v > 4) { tag.readable = false; tag.notes.push('unknown-version'); return tag; }
  if (v === 4 && (h.flags & 0x10)) {
    // a footer flag without "3DI" where the footer should be: the 10 bytes there are not part of the tag
    if (ascii(b, 10 + h.size, 3) === '3DI') { tag.footer = true; tag.total += 10; } else tag.notes.push('footer-missing');
  }
  tag.experimental = v === 2 ? false : !!(h.flags & 0x20);
  const unknownFlags = h.flags & (v === 2 ? 0x3f : v === 3 ? 0x1f : 0x0f);
  if (unknownFlags) tag.notes.push('unknown-header-flags');
  if (v === 2 && (h.flags & 0x40)) { tag.readable = false; tag.notes.push('compressed-tag'); return tag; }
  let body = b.subarray(10, 10 + h.size);
  if (tag.unsync && v < 4) body = deunsync(body);
  tag.body = body;
  let from = 0;
  if (v === 3 && (h.flags & 0x40)) {
    const n = u32(body, 0);
    if (n !== 6 && n !== 10) tag.notes.push('extended-header-odd-size');
    if (4 + n > body.length) { tag.readable = false; tag.notes.push('extended-header-broken'); return tag; }
    tag.ext = { size: 4 + n, crc: !!(body[4] & 0x80), paddingSize: n >= 6 ? u32(body, 6) : 0 };
    from = 4 + n;
  } else if (v === 4 && (h.flags & 0x40)) {
    const n = isSyncsafe(body, 0) ? syncsafe(body, 0) : 0;
    if (n < 6 || n > body.length) { tag.readable = false; tag.notes.push('extended-header-broken'); return tag; }
    tag.ext = { size: n, update: !!(body[5] & 0x40), crc: !!(body[5] & 0x20), restrictions: !!(body[5] & 0x10) };
    from = n;
  }
  tag.framesStart = from;
  // frame sizes: v2.4 says synchsafe, v2.3 plain; some writers use the other one. The rule that walks the tag to its
  // end (or to all-zero padding) is taken, the specified one first.
  let w, mode = 'plain';
  if (v === 2) w = walk(body, from, 2, 'plain', limits.frames);
  else {
    const first = v === 4 ? 'syncsafe' : 'plain', second = v === 4 ? 'plain' : 'syncsafe';
    mode = first;
    w = walk(body, from, v, first, limits.frames);
    if (!w.clean && !w.tooMany) {
      const w2 = walk(body, from, v, second, limits.frames);
      if (w2.clean || w2.end > w.end) { w = w2; mode = second; tag.notes.push(v === 4 ? 'frame-sizes-not-synchsafe' : 'frame-sizes-synchsafe'); }
    }
  }
  tag.sizeMode = mode;
  if (w.tooMany) return { error: 'too-many-frames' };
  if (!w.clean) tag.notes.push(w.overrun ? 'frame-overruns-tag' : 'junk-after-frames');
  tag.framesEnd = w.end;
  tag.padding = w.padding || 0;
  // Bytes that are not zero after the last frame are not padding. A tag whose size field is too large swallows the
  // start of the audio this way. They are kept exactly as they are when the tag is written again (tag.keep, file
  // offsets); in a v2.2/2.3 tag with whole-tag unsynchronisation their place in the file cannot be told.
  if (!w.clean) {
    if (tag.unsync && v < 4) tag.keepUnknown = true;
    else tag.keep = { from: at + 10 + w.end, to: at + 10 + h.size };
    if (findFrames(body.subarray(w.end), 0, true)) tag.notes.push('tag-size-covers-audio');
  }
  const seen = {};
  for (const f of w.frames) {
    const fr = { key: '', tag: index, id: f.id, size: f.size, flags: f.flags, readable: true, raw: body.subarray(f.at, f.at + f.headerSize + f.size) };
    seen[f.id] = (seen[f.id] || 0) + 1;
    fr.key = `t${index}.${f.id}` + (seen[f.id] > 1 ? `.${seen[f.id] - 1}` : '');
    let data = body.subarray(f.at + f.headerSize, f.at + f.headerSize + f.size);
    let group = null, method = null;
    if (v === 3) {
      let o = 0;
      if (f.flags[1] & 0x80) { o += 4; fr.readable = false; fr.unreadable = 'compressed'; }
      if (f.flags[1] & 0x40) { method = data[o]; o += 1; fr.readable = false; fr.unreadable = 'encrypted'; }
      if (f.flags[1] & 0x20) { group = data[o]; o += 1; }
      data = data.subarray(Math.min(o, data.length));
    } else if (v === 4) {
      if ((f.flags[1] & 0x02) || tag.unsync) data = deunsync(data);
      let o = 0;
      if (f.flags[1] & 0x40) { group = data[o]; o += 1; }
      if (f.flags[1] & 0x04) { method = data[o]; o += 1; fr.readable = false; fr.unreadable = 'encrypted'; }
      if (f.flags[1] & 0x01) o += 4;
      if (f.flags[1] & 0x08) { fr.readable = false; fr.unreadable = fr.unreadable || 'compressed'; }
      data = data.subarray(Math.min(o, data.length));
    }
    fr.group = group; fr.method = method;
    fr.kind = KIND(f.id, v);
    fr.data = data;
    if (fr.readable) {
      const m = textModel(f.id, fr.kind, data, v);
      if (m && m.bad) { fr.textError = m.bad; } else if (m) fr.model = m;
      if (fr.kind === 'url') fr.url = noEndNul(ascii(data, 0, data.length));
      if (fr.kind === 'picture' && m && !m.bad) {
        fr.picture = v === 2 ? { format: ascii(m.prefix, 0, 3), type: m.prefix[3], bytes: m.suffix.length } : { mime: ascii(m.prefix, 0, m.prefix.length - 2), type: m.prefix[m.prefix.length - 1], bytes: m.suffix.length };
      }
      if (fr.kind === 'lang' || fr.kind === 'user') fr.language = m && !m.bad ? ascii(m.prefix, 0, 3) : undefined;
    }
    tag.frames.push(fr);
  }
  return tag;
}

// ID3v1 / v1.1 from the last 128 bytes
export function readV1(b) {
  const field = (i, n) => { let e = i; while (e < i + n && b[e] !== 0) e++; while (e > i && b[e - 1] === 0x20) e--; return b.subarray(i, e); };
  const v11 = b[125] === 0 && b[126] !== 0;
  const g = b[127];
  return {
    version: v11 ? '1.1' : '1.0',
    fields: { title: field(3, 30), artist: field(33, 30), album: field(63, 30), year: field(93, 4), comment: field(97, v11 ? 28 : 30) },
    track: v11 ? b[126] : null,
    genre: g, genreName: g < GENRES.length ? GENRES[g] : null,
  };
}

// Tags at the end of the file, from the last byte backwards: ID3v1 (and the 227-byte "TAG+" block before it),
// then any of APEv2, Lyrics3 v2.00, Lyrics3 v1.00 and an appended ID3v2.4 tag (found by its footer), repeated.
// read(o, n) reads bytes of the file. Returns [{ kind, at, size }] in file order and the end of the audio.
export async function findTail(read, size, floor) {
  const out = [];
  let end = size;
  if (end - 128 >= floor) {
    const t = await read(end - 128, 128);
    if (ascii(t, 0, 3) === 'TAG') {
      out.push({ kind: 'id3v1', at: end - 128, size: 128, bytes: t });
      end -= 128;
      if (end - 227 >= floor) {
        const e = await read(end - 227, 4);
        if (ascii(e, 0, 4) === 'TAG+') { out.push({ kind: 'id3v1-enhanced', at: end - 227, size: 227 }); end -= 227; }
      }
    }
  }
  for (let round = 0; round < 8; round++) {
    let found = null;
    if (end - 32 >= floor) {
      const f = await read(end - 32, 32);
      if (ascii(f, 0, 8) === 'APETAGEX') {
        const tagSize = le32(f, 12), flags = le32(f, 20);
        const header = (flags & 0x80000000) ? 32 : 0;
        const start = end - tagSize - header;
        if (tagSize >= 32 && start >= floor) found = { kind: 'apev2', at: start, size: end - start, version: le32(f, 8), items: le32(f, 16) };
      }
    }
    if (!found && end - 15 >= floor) {
      const f = await read(end - 15, 15);
      const sig = ascii(f, 6, 9), num = ascii(f, 0, 6);
      if (sig === 'LYRICS200' && /^\d{6}$/.test(num)) {
        const start = end - 15 - Number(num);
        if (start >= floor && ascii(await read(start, 11), 0, 11) === 'LYRICSBEGIN') found = { kind: 'lyrics3v2', at: start, size: end - start };
      } else if (sig === 'LYRICSEND') {
        const from = Math.max(floor, end - 9 - 5100 - 11);
        const w = await read(from, end - from);
        const k = ascii(w, 0, w.length).lastIndexOf('LYRICSBEGIN');
        if (k >= 0) found = { kind: 'lyrics3v1', at: from + k, size: end - from - k };
      }
    }
    if (!found && end - 10 >= floor) {
      const f = await read(end - 10, 10);
      if (ascii(f, 0, 3) === '3DI' && f[3] === 4 && isSyncsafe(f, 6)) {
        const start = end - 20 - syncsafe(f, 6);
        if (start >= floor) {
          const hd = await read(start, 10);
          if (v2Header(hd, 0)) found = { kind: 'id3v2', at: start, size: end - start };
        }
      }
    }
    if (!found) break;
    out.push(found);
    end = found.at;
  }
  out.sort((a, b) => a.at - b.at);
  return { tail: out, audioEnd: end };
}

export { ENCODING_NAMES, decodeDeclared };
