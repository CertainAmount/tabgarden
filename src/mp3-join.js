// Join MP3 Without Re-encoding: the engine. MP3 audio is a row of frames, each with its own header; files of the same
// MPEG version, sample rate and number of channels can be joined by putting their audio frames one after another, so
// the sound is not decoded or encoded again: every audio frame of the joined file is the same bytes as in its file.
// Around them this engine writes what a joined file needs: one new Xing or Info frame in front (the frame count, the
// byte count and a table for seeking, so players show the length of the whole file; with the encoder delay of the first
// file and the padding of the last when both say them), and an ID3v2 tag with the first file's tags and, if asked, a
// chapter for each file (ID3v2 CHAP frames and a CTOC table of contents).
//
// Sources (research/join-mp3-without-re-encoding/SOURCES.md; no GPL, LGPL or AGPL code was read): the frame header and
// the bit reservoir (mp3-tech.org frame header page; main_data_begin as the minimp3 decoder, CC0, reads it); the Xing/
// Info header and its LAME extension (gabriel.mp3-tech.org/mp3infotag.html); ID3v2 chapters (id3.org, ID3v2 Chapter
// Frame Addendum 1.0); what joining files of other sample rates or channels does in decoders (discovery/precheck/mp3-join, the
// check made before this page was built).
//
//   scanFile(blob, { piece, told })    one pass over a file's frames: its kind, frame sizes, the stretches of audio
//                                      frames to copy, its Xing/LAME header, what is left out; Mp3Error when it has none
//   planJoin(list)                     which files are joined, in order, and why each other one is not
//   xingFrame(plan)                    the new Xing or Info frame
//   chapterTimes(plan)                 where each joined file starts and ends, in milliseconds
//   tagFor(doc, plan, opts)            the ID3v2 tag of the joined file (doc: the first joined file opened by src/id3)
//   joinParts(plan, head)              the pieces of the joined file in order: the new bytes, then [file, from, to]
//   readTags(blob)                     a file's tags (src/id3 open) and the titles taken from them
//   joinBlob(plan, blobs, doc, opts)   the joined file as a Blob made of the new bytes and slices of the files
//   checkBack(plan, scan)              the joined file read back (scanFile) against the plan
import { audioRange, newFrames, passBlob, infoFrame, sideOf, ascii, Mp3Error, SYNC } from './mp3-frames.js';
import { otherFormat } from './id3/mpeg.js';
import { frameData, frameBytes, buildTag, newTag } from './id3/write.js';
import { open } from './id3/index.js';

export { Mp3Error, SYNC };
const MiB = 1048576;
export const LIMITS = {
  file: 2048 * MiB,     // one MP3 file
  total: 4000 * MiB,    // the joined file (the Xing header counts its bytes in 32 bits: 4,294,967,295)
  files: 1000,          // files in one join
  chapters: 255,        // files that get a chapter (the CTOC frame counts its entries in one byte)
  title: 500,           // characters of a title or a chapter title
};

// the bit rates of Layer III, kbit/s: MPEG-1, and MPEG-2 and 2.5
const BR = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
export const kindOf = (h) => `${h.version}/${h.sampleRate}/${h.channels}`;
export const kindParts = (k) => { const [v, r, c] = k.split('/'); return { version: v, rate: Number(r), channels: Number(c) }; };

// ---------- one file ----------
// The Xing/Info frame of a file: its marker, and the LAME extension's encoder name, delay and padding when it has one
// (the name begins with LAME, or Lavc/Lavf as ffmpeg writes it, and is followed by the same fields).
function readInfo(b, i, h, side) {
  for (const o of [4 + side, 6 + side]) {
    const t = i + o, m = ascii(b, t, 4);
    if (m !== 'Xing' && m !== 'Info') continue;
    const flags = u32be(b, t + 4);
    let p = t + 8;
    if (flags & 1) p += 4;
    if (flags & 2) p += 4;
    if (flags & 4) p += 100;
    if (flags & 8) p += 4;
    const name = ascii(b, p, 9);
    const end = i + h.length;
    if (p + 24 <= end && /^(LAME|Lavc|Lavf)/.test(name)) {
      const v = (b[p + 21] << 16) | (b[p + 22] << 8) | b[p + 23];
      return { marker: m, lame: { name: Array.from(b.subarray(p, p + 9)), delay: v >> 12, padding: v & 0xfff } };
    }
    return { marker: m, lame: null };
  }
  return { marker: 'VBRI', lame: null };
}

export async function scanFile(blob, { piece = 1 << 20, told = null } = {}) {
  if (!blob.size) throw new Mp3Error('empty');
  if (blob.size > LIMITS.file) throw new Mp3Error('too-big', { size: blob.size, limit: LIMITS.file });
  const range = await audioRange(blob);
  let sizes = new Uint16Array(4096), runs = [];
  const s = {
    frames: 0, bytes: 0, samples: 0, kinds: new Map(), firstKind: null, changeAt: -1, bitrates: new Set(), crc: 0, info: 0, infoAt: -1, head: null, lame: null, marker: null,
    // the bit reservoir of the first frames: how many take bytes from before the file
    reach: 0, reachLast: -1, avail: 0,
  };
  const onFrame = (st, b, i, h, base) => {
    const side = sideOf(h);
    if (infoFrame(b, i, h, side)) {
      if (s.frames === 0 && s.info === 0) { const r = readInfo(b, i, h, side); s.marker = r.marker; s.lame = r.lame; s.infoAt = base + i; }
      s.info++;
      return;
    }
    const at = base + i, k = kindOf(h);
    if (s.frames === 0) { s.head = [b[i], b[i + 1], b[i + 2], b[i + 3]]; s.firstKind = k; }
    else if (k !== s.firstKind && s.changeAt < 0) s.changeAt = s.frames;
    s.kinds.set(k, (s.kinds.get(k) || 0) + 1);
    // (main_data_begin is at most 511 bytes: once the file's own frames hold that much, no later frame reaches before it)
    if (s.avail < 512) {
      const so = i + (h.crc ? 6 : 4), mdb = h.version === 1 ? (b[so] << 1) | (b[so + 1] >> 7) : b[so];
      if (mdb > s.avail) { s.reach++; s.reachLast = s.frames; }
      s.avail += h.length - (h.crc ? 6 : 4) - side;
    }
    if (s.frames === sizes.length) { const n = new Uint16Array(sizes.length * 2); n.set(sizes); sizes = n; }
    sizes[s.frames++] = h.length;
    s.bytes += h.length;
    s.samples += h.version === 1 ? 1152 : 576;
    s.bitrates.add(h.bitrate);
    if (h.crc) s.crc++;
    const r = runs.length;
    if (r && runs[r - 1] === at) runs[r - 1] = at + h.length; else runs.push(at, at + h.length);
  };
  const st = newFrames({ start: range.start, end: range.end, onFrame });
  try {
    await passBlob(blob, st, { from: range.start, to: range.end, told, piece });
  } catch (e) {
    if (e instanceof Mp3Error && e.code === 'not-mp3') throw await named(blob, range, e);
    throw e;
  }
  if (!s.frames) {
    if (st.layer12) throw new Mp3Error('layer12', { frames: st.layer12 });
    if (st.free) throw new Mp3Error('free');
    throw await named(blob, range, new Mp3Error('no-frames'));
  }
  const kp = kindParts(s.firstKind);
  return {
    size: blob.size, range, frames: s.frames, bytes: s.bytes, samples: s.samples, rate: kp.rate, version: kp.version, channels: kp.channels,
    kind: s.firstKind, kinds: [...s.kinds.keys()], changeAt: s.changeAt, bitrate: s.bitrates.size === 1 ? [...s.bitrates][0] : 0,
    head: s.head, marker: s.marker, lame: s.lame, info: s.info, crc: s.crc, reach: s.reach, reachLast: s.reachLast,
    sizes: sizes.slice(0, s.frames), runs,
    left: { tagsFront: range.tags, ends: range.ends, skipped: st.skipped, tagsBetween: st.tagsBetween, layer12: st.layer12, cut: st.cut, extraInfo: Math.max(0, s.info - 1) },
  };
}
// a file whose first bytes after its tags are another format is named as that
async function named(blob, range, e) {
  const head = new Uint8Array(await blob.slice(range.start, range.start + 16).arrayBuffer());
  const other = otherFormat(head, 0);
  return other ? new Mp3Error('other', { format: other }) : e;
}

// ---------- the plan ----------
// list: [{ name, scan, error }] in the order of the list. The kind of the join is the kind most files have (a tie: the
// one that comes first in the list); a file of another kind, or whose own frames change kind part way, is not joined.
// The limits are counted down the list: a file past one is not joined and the files after it are still counted.
export function planJoin(list) {
  const rows = list.map((x, k) => ({ index: k, name: x.name, scan: x.scan, code: x.error ? x.error.code : null, info: x.error ? x.error.info || {} : {}, joined: false }));
  const count = new Map();
  for (const r of rows) {
    if (r.code || !r.scan) continue;
    if (r.scan.kinds.length > 1) { r.code = 'mixed'; r.info = { at: r.scan.changeAt, kinds: r.scan.kinds }; continue; }
    count.set(r.scan.kind, (count.get(r.scan.kind) || 0) + 1);
  }
  let kind = null, most = 0;
  for (const r of rows) if (!r.code && r.scan && count.get(r.scan.kind) > most) { most = count.get(r.scan.kind); kind = r.scan.kind; }
  let n = 0, bytes = 0;
  for (const r of rows) {
    if (r.code || !r.scan) continue;
    if (r.scan.kind !== kind) { r.code = 'kind'; r.info = { kind: r.scan.kind, want: kind, others: most }; continue; }
    if (n + 1 > LIMITS.files) { r.code = 'files'; r.info = { limit: LIMITS.files }; continue; }
    if (bytes + r.scan.bytes + 4096 > LIMITS.total) { r.code = 'total'; r.info = { limit: LIMITS.total }; continue; }
    n++; bytes += r.scan.bytes; r.joined = true;
  }
  const joined = rows.filter((r) => r.joined);
  const plan = { rows, joined, kind, frames: 0, bytes: 0, samples: 0, cbr: 0, lame: null, seams: [] };
  if (!joined.length) return plan;
  plan.frames = joined.reduce((a, r) => a + r.scan.frames, 0);
  plan.bytes = bytes;
  plan.samples = joined.reduce((a, r) => a + r.scan.samples, 0);
  const rates = new Set(joined.map((r) => r.scan.bitrate));
  plan.cbr = rates.size === 1 && !rates.has(0) ? [...rates][0] : 0;
  const first = joined[0].scan, last = joined[joined.length - 1].scan;
  if (first.lame && last.lame) plan.lame = { name: first.lame.name, delay: first.lame.delay, padding: last.lame.padding };
  const { rate } = kindParts(kind), spf = kindParts(kind).version === '1' ? 1152 : 576;
  for (let k = 1; k < joined.length; k++) {
    const a = joined[k - 1].scan, b = joined[k].scan;
    const broken = brokenAfter(b);
    const gap = a.lame && b.lame ? a.lame.padding + b.lame.delay : null;
    plan.seams.push({ before: joined[k - 1].index, after: joined[k].index, broken, brokenMs: (broken * spf * 1000) / rate, gap, gapMs: gap === null ? null : (gap * 1000) / rate });
  }
  return plan;
}

// Frames after a join that can sound wrong when the file after it starts with frames that take bytes from before it
// (cut from a longer MP3): from the join to the last such frame, and the decoder's overlap after it: one more frame in
// MPEG-1 (two granules a frame), two more in MPEG-2 and 2.5 (one granule a frame, and the decoder's delay of 529
// samples reaches into the frame after). Measured against ffmpeg on 28 cut pieces: research/join-mp3-without-re-encoding/
// seams.py.
export const brokenAfter = (scan) => (scan.reach ? scan.reachLast + (scan.version === '1' ? 2 : 3) : 0);

// ---------- the Xing or Info frame ----------
// A frame of the same MPEG version, sample rate and channel mode as the first audio frame, without CRC, holding the
// marker ("Info" when every audio frame has the same bit rate, "Xing" otherwise), the flags 0xF (frames, bytes, table,
// quality), the count of audio frames, the bytes from this frame to the end of the audio, 100 bytes of seek table (the
// byte at i % of the frames, as 256ths of the bytes), the quality 0, and the LAME extension when plan.lame: the first
// file's encoder name, the first file's delay and the last file's padding, the other fields 0, the music length (the
// same bytes) and the CRC-16 of the frame up to it.
export function xingFrame(plan) {
  const s0 = plan.joined[0].scan, h = s0.head;
  const v = s0.version === '1' ? 1 : 2, rate = s0.rate, mono = s0.channels === 1;
  const side = (v === 1 ? [17, 32] : [9, 17])[mono ? 0 : 1];
  const need = 4 + side + 120 + (plan.lame ? 36 : 0);
  const lengthOf = (kbps) => Math.floor(((v === 1 ? 144 : 72) * kbps * 1000) / rate);
  let bri = plan.cbr ? BR[v].indexOf(plan.cbr / 1000) : -1;
  if (bri < 1 || lengthOf(BR[v][bri]) < need) { bri = 1; while (bri < 14 && lengthOf(BR[v][bri]) < need) bri++; }
  const len = lengthOf(BR[v][bri]);
  const f = new Uint8Array(len);
  f[0] = 0xff; f[1] = h[1] | 1; f[2] = (bri << 4) | (h[2] & 0x0d); f[3] = h[3];
  const t = 4 + side;
  f.set([...'Xing'].map((c) => c.charCodeAt(0)), t);
  if (plan.cbr) f.set([...'Info'].map((c) => c.charCodeAt(0)), t);
  const put32 = (o, x) => { f[o] = x >>> 24; f[o + 1] = (x >>> 16) & 255; f[o + 2] = (x >>> 8) & 255; f[o + 3] = x & 255; };
  const total = len + plan.bytes;
  put32(t + 4, 0xf); put32(t + 8, plan.frames); put32(t + 12, total);
  // the seek table: walk the frame sizes of the files in order once
  const want = Array.from({ length: 100 }, (_, i) => Math.min(plan.frames - 1, Math.floor((i * plan.frames) / 100)));
  let k = 0, frame = 0, pos = len;
  for (const r of plan.joined) {
    const z = r.scan.sizes;
    for (let j = 0; j < z.length && k < 100; j++, frame++) {
      while (k < 100 && want[k] === frame) { f[t + 16 + k] = Math.min(255, Math.floor((pos / total) * 256)); k++; }
      pos += z[j];
    }
  }
  if (plan.lame) {
    const e = t + 120;
    f.set(plan.lame.name.slice(0, 9), e);
    const dp = ((plan.lame.delay & 0xfff) << 12) | (plan.lame.padding & 0xfff);
    f[e + 21] = dp >> 16; f[e + 22] = (dp >> 8) & 255; f[e + 23] = dp & 255;
    put32(e + 28, total);
    let c = 0;
    for (let i = 0; i < e + 34; i++) { c ^= f[i]; for (let n = 0; n < 8; n++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1; }
    f[e + 34] = c >> 8; f[e + 35] = c & 255;
  }
  return f;
}

// ---------- chapters and the tag ----------
// where each joined file starts and ends in the joined file: the samples of the files before it, in milliseconds
export function chapterTimes(plan) {
  const { rate } = kindParts(plan.kind);
  let at = 0;
  return plan.joined.map((r) => { const a = at; at += r.scan.samples; return { index: r.index, start: Math.round((a * 1000) / rate), end: Math.round((at * 1000) / rate) }; });
}
// frames of the first file's tag that are not copied: the title (written anew), what tells the length, places or
// times in the old audio (MLLT, SYTC, ETCO, SYLT, POSS, SEEK, ASPI, chapters), the track number, and volume
// adjustments measured on that file alone (RVA2, RVAD, EQU2, EQUA, ReplayGain in TXXX)
export const DROPPED = new Set(['TIT2', 'TT2', 'TLEN', 'TLE', 'MLLT', 'MLL', 'SYTC', 'STC', 'ETCO', 'ETC', 'SYLT', 'SLT', 'POSS', 'SEEK', 'ASPI', 'CHAP', 'CTOC', 'TRCK', 'TRK', 'RVA2', 'RVAD', 'RVA', 'EQU2', 'EQUA', 'EQU']);
const dropped = (f) => DROPPED.has(f.id) || ((f.id === 'TXXX' || f.id === 'TXX') && f.model && f.model.strings && /^replaygain_/i.test(new TextDecoder(f.model.enc === 1 || f.model.enc === 2 ? 'utf-16' : 'latin1').decode(f.model.strings[0] || new Uint8Array(0)).replace(/^﻿/, '')));

const textFrame = (version, id, text, unsync = false) => frameBytes(version, id, [0, 0], null, frameData('text', { prefix: new Uint8Array(0) }, [text], version === 4 ? 3 : 1, version), unsync);
const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
// CTOC "toc" (top level, ordered) with children chp0, chp1 …, then a CHAP for each: start and end in ms, offsets
// 0xFFFFFFFF (not used: the times are), and a TIT2 with its title. version 3 or 4 (frame sizes, text encoding).
export function chapterFrames(version, times, titles, tocTitle, unsync = false) {
  const kids = times.map((_, k) => `chp${k}`);
  const fb = (id, data) => frameBytes(version, id, [0, 0], null, data, unsync);
  const cat = (list) => { let n = 0; for (const x of list) n += x.length; const o = new Uint8Array(n); let p = 0; for (const x of list) { o.set(x, p); p += x.length; } return o; };
  const toc = fb('CTOC', cat([latin('toc'), Uint8Array.of(0, 0x03, kids.length), ...kids.map((id) => cat([latin(id), Uint8Array.of(0)])), textFrame(version, 'TIT2', tocTitle, unsync)]));
  const chaps = times.map((t, k) => {
    const n = new Uint8Array(16), dv = new DataView(n.buffer);
    dv.setUint32(0, t.start); dv.setUint32(4, t.end); dv.setUint32(8, 0xffffffff); dv.setUint32(12, 0xffffffff);
    return fb('CHAP', cat([latin(kids[k]), Uint8Array.of(0), n, textFrame(version, 'TIT2', titles[k], unsync)]));
  });
  return [toc, ...chaps];
}

// The tag of the joined file. doc: the first joined file opened by src/id3 open() (or null / an error). opts: { title,
// chapters: [titles] or null }. Returns { bytes, version, kept, dropped, from: 'copied' | 'new', why, chaptersLeftOut }.
export function tagFor(doc, plan, { title: title0, chapters: chapters0 = null } = {}) {
  const title = clipTitle(title0 || ''), chapters = chapters0 ? chapters0.map((t) => clipTitle(t || '')) : null;
  const t0 = doc && !doc.error && doc._ && doc._.tags.find((t) => t.position === 'front');
  // more files than a table of contents holds (its entry count is one byte): no chapters, and the page says so
  const over = !!(chapters && chapters.length > LIMITS.chapters);
  const times = chapters && !over ? chapterTimes(plan) : null;
  if (t0 && t0.readable && (t0.version === 3 || t0.version === 4)) {
    const v = t0.version, keep = t0.frames.filter((f) => !dropped(f)), un = v === 4 && !!(t0.flags & 0x80);
    const add = [textFrame(v, 'TIT2', title, un), ...(times ? chapterFrames(v, times, chapters, title, un) : [])];
    const tag = { ...t0, frames: keep, keep: null, position: 'front' };
    const r = buildTag(tag, new Map(), add, { padding: 0 });
    if (!r.error) return { bytes: r.bytes, version: v, kept: keep.length, dropped: t0.frames.length - keep.length, droppedIds: [...new Set(t0.frames.filter(dropped).map((f) => f.id))], from: 'copied', notes: r.notes, chaptersLeftOut: over };
  }
  // a new ID3v2.3 tag: the title, the artist and album of an ID3v1 tag when the first file has one, the chapters
  const frames = [textFrame(3, 'TIT2', title)];
  if (doc && !doc.error && doc.frames) {
    for (const [key, id] of [['v1.artist', 'TPE1'], ['v1.album', 'TALB']]) {
      const f = doc.frames.find((x) => x.key === key);
      const s = f && f.text ? trimV1(f.text) : '';
      if (s) frames.push(textFrame(3, id, s));
    }
  }
  if (times) frames.push(...chapterFrames(3, times, chapters, title));
  return { bytes: newTag(3, frames, 0), version: 3, kept: 0, dropped: 0, droppedIds: [], from: 'new', why: !t0 ? 'none' : t0.version === 2 ? 'v22' : 'unreadable', notes: [], chaptersLeftOut: over };
}

// The title of a file from its tags: TALB (the album: the joined file is often a whole album or book), TIT2, or none;
// and the title a chapter of it gets: TIT2, or none. Cut to LIMITS.title characters.
export function titlesOf(doc) {
  const text = (id) => {
    if (!doc || doc.error || !doc.frames) return '';
    const f = doc.frames.find((x) => (x.id === id || x.id === { TALB: 'TAL', TIT2: 'TT2' }[id]) && x.readable && x.tag !== 'v1' && typeof x.text === 'string');
    const v1 = doc.frames.find((x) => x.key === (id === 'TALB' ? 'v1.album' : 'v1.title'));
    return clipTitle((f && f.text) || (v1 && v1.text ? trimV1(v1.text) : '') || '');
  };
  return { album: text('TALB'), title: text('TIT2') };
}
// an ID3v1 field without the zeros and spaces that fill it out (walked back from the end: linear in the text)
function trimV1(t) { let e = t.length; while (e > 0 && (t[e - 1] === '\0' || t[e - 1] === ' ')) e--; return t.slice(0, e); }
export function clipTitle(s) {
  const a = [...String(s).replace(/[\0-\x1f\x7f]+/g, ' ').trim()];
  return a.length > LIMITS.title ? a.slice(0, LIMITS.title).join('') : a.join('');
}

// ---------- the joined file ----------
// [head (tag + Xing frame), then for each joined file its stretches of audio frames as [row index, from, to]]
export function joinParts(plan, head) {
  const parts = [head];
  for (const r of plan.joined) for (let k = 0; k < r.scan.runs.length; k += 2) parts.push([r.index, r.scan.runs[k], r.scan.runs[k + 1]]);
  return parts;
}
// the joined file read back: one Info/Xing frame, the frames of every joined file in order with the same sizes, no
// bytes that are not frames, one kind
export function checkBack(plan, back) {
  const want = [];
  for (const r of plan.joined) want.push(r.scan.sizes);
  let same = back.frames === plan.frames && back.sizes.length === plan.frames;
  if (same) {
    let p = 0;
    outer: for (const z of want) for (let j = 0; j < z.length; j++) if (back.sizes[p++] !== z[j]) { same = false; break outer; }
  }
  return { frames: same, info: back.info === 1 && back.marker === (plan.cbr ? 'Info' : 'Xing'), junk: back.left.skipped === 0 && back.left.tagsBetween === 0, kind: back.kinds.length === 1 && back.kind === plan.kind };
}

export async function readTags(blob) {
  const doc = await open(blob);
  return { doc, ...titlesOf(doc) };
}
// opts: { title, chapters: [titles] or null }; blobs: the files by row index
export function joinBlob(plan, blobs, doc, opts) {
  const tag = tagFor(doc, plan, opts), xing = xingFrame(plan);
  const head = new Uint8Array(tag.bytes.length + xing.length);
  head.set(tag.bytes); head.set(xing, tag.bytes.length);
  const parts = joinParts(plan, head).map((p) => (p instanceof Uint8Array ? p : blobs[p[0]].slice(p[1], p[2])));
  return { blob: new Blob(parts, { type: 'audio/mpeg' }), tag, xing: xing.length, pieces: parts.length - 1 };
}
