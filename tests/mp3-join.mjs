#!/usr/bin/env node
// The engine of Join MP3 Without Re-encoding (src/mp3-join.js, with the frame walk of src/mp3-frames.js) in Node,
// checked by readers that are not the engine:
//   research/join-mp3-without-re-encoding/check.py (Python, written from the format descriptions): the audio frames of
//     the joined file, one after another, are byte for byte the audio frames of the files joined (each read by check.py
//     on its own); the Xing/Info frame's counts, seek table and LAME extension (with its CRC); the ID3v2 tag's frames,
//     chapters and table of contents;
//   ffmpeg and ffprobe 8.1.1 (when installed): the joined file decodes with no message, to the number of samples the
//     frames and the LAME extension say; ffprobe reads its length and its chapters at the times and with the titles
//     worked out here from each file's frame count (not from the engine).
//   A made-up frames (tests/mp3-gain-build.mjs, and a LAME extension written here from its description): tags at both
//     ends, ID3v2 tags and bytes that are not frames between frames, Layer II frames, a last frame cut off; which files
//     are joined and why the others are not; the Xing/Info frame for CBR and VBR, MPEG-1, 2 and 2.5, a bit rate too
//     small to hold the header; frames that take bytes from before their file (the bit reservoir); refusals and limits.
//   B the files of tests/mp3-join-cases/ (research/join-mp3-without-re-encoding/make_cases.sh) and tests/mp3-gain-cases/:
//     joins of LAME and ffmpeg files with their tags, a file cut in two and joined again (the joined frames are the
//     original's, and decode to the same samples), a piece cut from a longer file joined after another file.
// Then the engine is broken on purpose (MUTATIONS): each broken copy must fail a check of A or B.
// Usage: node tests/mp3-join.mjs [--no-mutations]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { frames, cat, id3v2, ape, id3v1, lyrics3, wav, m4a, freeFormat } from './mp3-gain-build.mjs';
import { linear } from './timing.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(SITE, 'src/mp3-join.js');
const CHECK = path.join(SITE, 'research/join-mp3-without-re-encoding/check.py');
const CASES = path.join(SITE, 'tests/mp3-join-cases'), GAIN = path.join(SITE, 'tests/mp3-gain-cases');
const argv = process.argv.slice(2);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mp3-join-test-'));
const has = (cmd, a = ['-version']) => { try { return spawnSync(cmd, a, { stdio: 'ignore' }).status === 0; } catch { return false; } };
const FF = has('ffmpeg') && has('ffprobe');
const PY = has('python3', ['--version']);

let pass = 0, fail = 0;
const fails = [];
const ok = (cond, msg) => { if (cond) pass++; else { fail++; if (fails.length < 60) fails.push(msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const read = (p) => new Uint8Array(fs.readFileSync(p));
let seq = 0;
const tmp = (name) => path.join(TMP, `${seq++}-${name}`);

// ---------- helpers ----------
// a Layer II frame (MPEG-1, 128 kbit/s: bit rate index 8 in the Layer II table, 44.1 kHz, 417 bytes)
const layer2 = () => { const b = new Uint8Array(417); b.set([0xff, 0xfd, 0x80, 0x40]); return b; };
// a Layer I frame (MPEG-1, 128 kbit/s: bit rate index 4 in the Layer I table, 44.1 kHz, stereo, no CRC): (12 × 128000 /
// 44100, rounded down) × 4 = 136 bytes; after the header every bit allocation is 0, so no subband has samples (silence).
// ffmpeg is the outside reader that says it is Layer I (A10, review 2026-12-12: the refusal of a real Layer I file)
const layer1 = () => { const b = new Uint8Array(136); b.set([0xff, 0xff, 0x40, 0x00]); return b; };
// an Info frame with a LAME extension holding delay and padding (MPEG-1 stereo 128 kbit/s, no CRC): the marker after
// the 32 bytes of side information, flags 0xF, frame and byte counts, 100 bytes of table, quality, then "LAME3.100"
// and, 21 bytes after the name, delay and padding in 12 bits each
function lameInfo(delay, padding) {
  const b = new Uint8Array(417);
  b.set([0xff, 0xfb, 0x90, 0x40]);
  b.set(latin('Info'), 36); b[43] = 0x0f;
  b.set(latin('LAME3.100'), 156);
  const v = (delay << 12) | padding;
  b[177] = v >> 16; b[178] = (v >> 8) & 255; b[179] = v & 255;
  return b;
}
// main_data_begin of the first frames of made-up frames (MPEG-1: 9 bits, MPEG-2: 8 bits, right after the header)
function withReach(bytes, values, { version = 1, len }) {
  const b = bytes.slice();
  values.forEach((m, k) => {
    const so = k * len + 4;
    if (version === 1) { b[so] = m >> 1; b[so + 1] = (b[so + 1] & 0x7f) | ((m & 1) << 7); } else b[so] = m;
  });
  return b;
}
// an ID3v2.3 tag written here: [id, data] frames
function tag23(list) {
  const fr = list.map(([id, data]) => { const h = new Uint8Array(10); h.set(latin(id)); new DataView(h.buffer).setUint32(4, data.length); return cat(h, data); });
  const body = cat(...fr), n = body.length;
  return cat(Uint8Array.of(0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127), body);
}
const t23 = (s) => cat(Uint8Array.of(0), latin(s));
const txxx = (d, v) => cat(Uint8Array.of(0), latin(d), Uint8Array.of(0), latin(v));

// the engine's join of byte arrays (or files), as the worker does it
async function join(E, inputs, { title = 'Joined', chapters = true, names } = {}) {
  const blobs = inputs.map((b) => new Blob([b]));
  const list = [];
  for (const [k, b] of blobs.entries()) {
    try { list.push({ name: names ? names[k] : `f${k}.mp3`, scan: await E.scanFile(b, { piece: 4096 }) }); } catch (e) { list.push({ name: `f${k}.mp3`, error: { code: e.code, info: e.info } }); }
  }
  const plan = E.planJoin(list);
  if (plan.joined.length < 1) return { plan };
  const first = await E.readTags(blobs[plan.joined[0].index]);
  const titles = [];
  for (const r of plan.joined) { const t = await E.readTags(blobs[r.index]); titles.push(t.title || r.name.replace(/\.mp3$/i, '')); }
  const j = E.joinBlob(plan, blobs, first.doc, { title, chapters: chapters ? titles : null });
  const out = new Uint8Array(await j.blob.arrayBuffer());
  const back = await E.scanFile(j.blob);
  return { plan, out, tag: j.tag, titles, first, check: E.checkBack(plan, back), back };
}
// check.py on the joined file and the inputs that were joined
function py(out, inputs) {
  if (!PY) return null;
  const o = tmp('joined.mp3'); fs.writeFileSync(o, out);
  const ins = inputs.map((b) => { const p = tmp('in.mp3'); fs.writeFileSync(p, b); return p; });
  const r = spawnSync('python3', ['-I', CHECK, o, ...ins], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { ok(false, `check.py failed: ${r.stderr.slice(0, 300)}`); return null; }
  return JSON.parse(r.stdout);
}
// the samples per frame and rate of a kind
const spfOf = (kind) => (kind.split('/')[0] === '1' ? 1152 : 576);
const rateOf = (kind) => Number(kind.split('/')[1]);
// what check.py and ffmpeg must find in a join: same audio, counts, table, LAME CRC; chapters at the times worked out
// here from each joined file's frame count (check.py's count of that input)
function checkJoin(what, r, inputs, { lame = undefined, marker, ffmpeg = true } = {}) {
  const { plan, out } = r;
  ok(r.check.frames && r.check.info && r.check.junk && r.check.kind, `${what}: read back ${JSON.stringify(r.check)}`);
  const joinedInputs = plan.joined.map((x) => inputs[x.index]);
  const c = py(out, joinedInputs);
  if (c) {
    ok(c.audio_same, `${what}: check.py: the audio frames are not those of the files (${c.audio_frames} vs ${c.input_frames})`);
    eq(c.trailing, 0, `${what}: bytes after the last frame`);
    eq(c.xing.frames, c.audio_frames, `${what}: Xing frame count`);
    eq(c.xing.bytes, c.bytes_counted, `${what}: Xing byte count`);
    ok(c.toc_same, `${what}: the seek table is not the one worked out by check.py`);
    if (marker) eq(c.marker, marker, `${what}: marker`);
    if (lame === null) ok(!c.xing.lame, `${what}: a LAME extension was written`);
    else if (lame) { eq([c.xing.lame && c.xing.lame.delay, c.xing.lame && c.xing.lame.padding], lame, `${what}: LAME delay and padding`); ok(c.xing.lame && c.xing.lame.crc_ok, `${what}: LAME tag CRC`); eq(c.xing.lame && c.xing.lame.music_length, c.bytes_counted, `${what}: LAME music length`); }
    // chapters: each file's start = the frames before it (check.py's count of each input) × samples per frame
    const counts = joinedInputs.map((b) => { const one = py(out, [b]); return one ? one.input_frames : 0; });
    if (r.tag && r.titles && c.tag && c.tag.chapters.length) {
      const spf = spfOf(plan.kind), rate = rateOf(plan.kind);
      let at = 0;
      const want = counts.map((n, k) => { const s = Math.round((at * spf * 1000) / rate); at += n; return { id: `chp${k}`, start: s, end: Math.round((at * spf * 1000) / rate), offsets: [4294967295, 4294967295], title: r.titles[k] }; });
      eq(c.tag.chapters, want, `${what}: chapters (check.py)`);
      eq([c.tag.toc && c.tag.toc.flags, c.tag.toc && c.tag.toc.children], [3, want.map((x) => x.id)], `${what}: table of contents`);
    }
    r.py = c;
  }
  if (FF && ffmpeg) {
    const o = tmp('ff.mp3'); fs.writeFileSync(o, out);
    const d = spawnSync('ffmpeg', ['-v', 'error', '-i', o, '-f', 's16le', '-ac', '1', '-'], { maxBuffer: 1 << 28 });
    eq(d.stderr.toString().trim(), '', `${what}: ffmpeg decoding messages`);
    const samples = d.stdout.length / 2;
    const trim = plan.lame ? plan.lame.delay + plan.lame.padding : 0;
    eq(samples, plan.samples - trim, `${what}: samples decoded by ffmpeg`);
    const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-show_chapters', '-of', 'json', o], { encoding: 'utf8' });
    const j = JSON.parse(p.stdout);
    ok(Math.abs(Number(j.format.duration) - (plan.samples - trim) / rateOf(plan.kind)) < 0.002, `${what}: ffprobe length ${j.format.duration}`);
    if (c && c.tag && c.tag.chapters.length) eq(j.chapters.map((x) => [Math.round(Number(x.start_time) * 1000), Math.round(Number(x.end_time) * 1000), x.tags.title]), c.tag.chapters.map((x) => [x.start, x.end, x.title]), `${what}: ffprobe chapters`);
    r.ff = { samples, chapters: j.chapters.length };
  }
}

// ---------- A: made-up frames ----------
async function partA(E, { quick = false } = {}) {
  const st = (n, o = {}) => frames({ n, gains: [150], ...o });
  // A1 three stereo CBR files: Info, one length
  {
    const ins = [st(10), st(12), st(7)];
    const r = await join(E, ins);
    eq(r.plan.joined.length, 3, 'A1 joined');
    checkJoin('A1', r, ins, { marker: 'Info', lame: null });
    eq(r.py && r.py.xing.length, 417, 'A1 Info frame length (the files\' own bit rate)');
  }
  // A2 tags at both ends, a Xing frame, junk, an ID3v2 tag and Layer II frames between frames, a last frame cut off
  {
    const f1 = cat(id3v2(200), frames({ n: 12, info: true }), id3v1());
    const f2 = cat(st(8), Uint8Array.from({ length: 37 }, (_, i) => i), st(5), ape());
    const f3 = cat(st(6), id3v2(50), st(4), lyrics3());
    const f4 = cat(st(5), layer2(), layer2(), layer2(), st(4));
    const f5 = st(6).subarray(0, 6 * 417 - 100);
    const ins = [f1, f2, f3, f4, f5];
    const r = await join(E, ins);
    eq(r.plan.joined.length, 5, 'A2 joined');
    checkJoin('A2', r, ins, { marker: 'Info' });
    const left = r.plan.joined.map((x) => x.scan.left);
    eq([left[0].ends, left[0].tagsFront, left[1].ends, left[2].tagsBetween, left[3].layer12, left[4].cut], [['id3v1'], 1, ['ape'], 1, 3, 1], 'A2 what was left out');
    eq(r.plan.joined.map((x) => x.scan.frames), [12, 13, 10, 9, 5], 'A2 audio frames per file');
  }
  // A3 which kind is joined: the most files' kind; a tie: the one first in the list
  {
    const S = st(5), M = frames({ n: 5, mono: true });
    let r = await join(E, [S, S, M]);
    eq(r.plan.rows.map((x) => x.code), [null, null, 'kind'], 'A3 two stereo, one mono');
    eq(r.plan.rows[2].info, { kind: '1/44100/1', want: '1/44100/2', others: 2 }, 'A3 why');
    r = await join(E, [S, M, M]);
    eq(r.plan.rows.map((x) => x.code), ['kind', null, null], 'A3 one stereo, two mono');
    r = await join(E, [M, S]);
    eq(r.plan.rows.map((x) => x.code), [null, 'kind'], 'A3 a tie: the first file\'s kind');
    r = await join(E, [frames({ n: 5, version: 2 }), S, frames({ n: 5, sri: 1 })]);
    eq(r.plan.rows.map((x) => x.code), [null, 'kind', 'kind'], 'A3 MPEG-2, MPEG-1, 48 kHz: three kinds, the first wins');
  }
  // A4 a file whose frames change kind part way
  {
    const r = await join(E, [cat(st(5), frames({ n: 5, mono: true })), st(4), st(4)]);
    eq([r.plan.rows[0].code, r.plan.rows[0].info.at], ['mixed', 5], 'A4 frames change kind at frame 5');
  }
  // A5 MPEG-2 and 2.5, mono and stereo
  for (const [v, mono] of [[2, false], [2, true], [2.5, false], [2.5, true], [1, true]]) {
    const ins = [frames({ n: 9, version: v, mono }), frames({ n: 6, version: v, mono, crc: true })];
    const r = await join(E, ins);
    checkJoin(`A5 MPEG-${v} ${mono ? 'mono' : 'stereo'}`, r, ins, { marker: 'Info' });
  }
  // A6 VBR: Xing, the smallest bit rate that holds it (MPEG-1 44.1 kHz stereo: 48 kbit/s, 156 bytes)
  {
    const ins = [frames({ n: 8, bri: 9 }), frames({ n: 8, bri: 11 })];
    const r = await join(E, ins);
    checkJoin('A6', r, ins, { marker: 'Xing' });
    eq(r.py && r.py.xing.length, 156, 'A6 Xing frame length');
  }
  // A7 CBR too small to hold the header (MPEG-2.5 8 kHz mono 8 kbit/s, 72 bytes): the next that holds it (16 kbit/s)
  {
    const ins = [frames({ n: 20, version: 2.5, mono: true, bri: 1, sri: 2 }), frames({ n: 20, version: 2.5, mono: true, bri: 1, sri: 2 })];
    const r = await join(E, ins);
    checkJoin('A7', r, ins, { marker: 'Info' });
    eq(r.py && r.py.xing.length, 144, 'A7 Info frame length');
  }
  // A8 frames that take bytes from before their file (main_data_begin): only for files after the first
  {
    const base = st(12);
    const a = withReach(base, [300, 200], { len: 417 }); // frame 0 reaches back (300 > 0), frame 1 does not (200 <= 381)
    const b = withReach(base, [300, 400], { len: 417 }); // frames 0 and 1 reach back (400 > 381)
    let r = await join(E, [a, a, b]);
    eq(r.plan.seams.map((s) => s.broken), [2, 3], 'A8 MPEG-1: frames after each join that can sound wrong');
    eq(Math.round(r.plan.seams[0].brokenMs * 10), Math.round(((2 * 1152) / 44.1) * 10) / 1, 'A8 their length in ms');
    const m2 = frames({ n: 12, version: 2 }), len2 = 208; // MPEG-2 22.05 kHz 64 kbit/s: 72 × 64000 / 22050 = 208
    r = await join(E, [m2, withReach(m2, [100], { version: 2, len: len2 })]);
    eq(r.plan.seams.map((s) => s.broken), [3], 'A8 MPEG-2: one frame more');
    r = await join(E, [st(5), st(5)]);
    eq(r.plan.seams.map((s) => s.broken), [0], 'A8 whole files: none');
  }
  // A9 LAME extensions: delay of the first file, padding of the last; none when either has none
  {
    const ins = [cat(lameInfo(100, 200), st(6)), cat(lameInfo(300, 400), st(6)), cat(lameInfo(500, 600), st(4))];
    let r = await join(E, ins);
    checkJoin('A9', r, ins, { lame: [100, 600], ffmpeg: false });
    eq(r.plan.seams.map((s) => s.gap), [200 + 300, 400 + 500], 'A9 the silence at each join (padding + delay)');
    r = await join(E, [ins[0], st(6)]);
    checkJoin('A9 last without', r, [ins[0], st(6)], { lame: null, ffmpeg: false });
    eq(r.plan.seams.map((s) => s.gap), [null], 'A9 the silence not known');
  }
  // A9b the first audio frame has its padding bit set (one byte longer): the Xing/Info frame made from its header
  // must not take the bit (its length is worked out without it)
  {
    const s = st(6), padded = cat(s.subarray(0, 417), Uint8Array.of(0), s.subarray(417));
    padded[2] |= 0x02;
    const ins = [padded, st(5)];
    const r = await join(E, ins);
    eq(r.plan.joined[0].scan.frames, 6, 'A9b the padded frame read');
    checkJoin('A9b', r, ins, { marker: 'Info', ffmpeg: false });
    eq(r.py && r.py.xing.length, 417, 'A9b Info frame length without padding');
  }
  // A10 refusals
  {
    const codeOf = async (b) => { try { await E.scanFile(b); return 'read'; } catch (e) { return [e.code, e.info && e.info.format].filter(Boolean).join(':'); } };
    eq(await codeOf(new Blob([])), 'empty', 'A10 empty');
    const big = { size: E.LIMITS.file + 1, slice() { throw new Error('read'); } };
    eq(await codeOf(big), 'too-big', 'A10 over the size, not read');
    eq(await codeOf(new Blob([wav()])), 'other:wav', 'A10 WAV');
    eq(await codeOf(new Blob([m4a()])), 'other:mp4', 'A10 M4A');
    eq(await codeOf(new Blob([freeFormat()])), 'free', 'A10 free format');
    eq(await codeOf(new Blob([cat(layer2(), layer2(), layer2(), layer2())])), 'layer12', 'A10 Layer II only');
    const l1 = cat(...Array.from({ length: 40 }, layer1));
    eq(await codeOf(new Blob([l1])), 'layer12', 'A10 Layer I only');
    if (FF) { // the same bytes as ffmpeg reads them: an MP1 stream of 40 frames of 384 samples that decodes with no message
      const f = tmp('layer1.mp1'); fs.writeFileSync(f, l1);
      const pr = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'csv=p=0', f], { encoding: 'utf8' });
      eq(pr.stdout.trim(), 'mp1,44100,2', 'A10 ffprobe reads the Layer I test file as MP1');
      const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 's16le', '-'], { maxBuffer: 1 << 24 });
      eq([dec.status, dec.stderr.length, dec.stdout.length], [0, 0, 40 * 384 * 2 * 2], 'A10 ffmpeg decodes the Layer I test file: 40 frames of 384 stereo samples, no message');
    }
    eq(await codeOf(new Blob([id3v2(300)])), 'no-frames', 'A10 a tag only');
    if (!quick) eq(await codeOf(new Blob([cat(new Uint8Array(E.SYNC + 1), st(4))])), 'not-mp3', 'A10 no frame in the bytes searched');
    eq(await codeOf(new Blob([cat(new Uint8Array(E.SYNC - 4096), st(4))])), 'read', 'A10 frames within the bytes searched');
  }
  // A11 limits of a join, counted down the list
  {
    const fake = (bytes) => ({ name: 'x.mp3', scan: { kind: '1/44100/2', kinds: ['1/44100/2'], bytes, frames: 1, samples: 1152, bitrate: 128000, sizes: new Uint16Array([417]), runs: [0, 417], lame: null, reach: 0, reachLast: -1, version: '1', rate: 44100, channels: 2 } });
    const MiB = 1048576;
    let p = E.planJoin([fake(1500 * MiB), fake(1500 * MiB), fake(1500 * MiB), fake(900 * MiB)]);
    eq(p.rows.map((x) => x.code), [null, null, 'total', null], 'A11 the total, then a file that still fits');
    p = E.planJoin(Array.from({ length: E.LIMITS.files + 2 }, () => fake(417)));
    eq([p.joined.length, p.rows.filter((x) => x.code === 'files').length], [E.LIMITS.files, 2], 'A11 files');
  }
  // A12 the tag: copied from the first file without what no longer holds; a new one otherwise
  {
    const pic = cat(Uint8Array.of(0), latin('image/png'), Uint8Array.of(0, 3, 0), new Uint8Array(20));
    const t = tag23([['TIT2', t23('Track 1')], ['TALB', t23('Album')], ['TRCK', t23('1/5')], ['TLEN', t23('1234')], ['TXXX', txxx('replaygain_track_gain', '-3 dB')], ['TXXX', txxx('note', 'kept')], ['APIC', pic], ['COMM', cat(Uint8Array.of(0), latin('eng'), Uint8Array.of(0), latin('c'))]]);
    const ins = [cat(t, st(5)), st(5)];
    const r = await join(E, ins, { title: 'New title' });
    eq([r.tag.from, r.tag.version, r.tag.kept, r.tag.dropped], ['copied', 3, 4, 4], 'A12 copied, kept, dropped');
    eq(r.first.album, 'Album', 'A12 the album as the default title');
    const c = py(r.out, ins);
    if (c) eq([c.tag.ids, c.tag.title], [['TALB', 'TXXX', 'APIC', 'COMM', 'TIT2', 'CTOC', 'CHAP', 'CHAP'], 'New title'], 'A12 the frames of the joined file');
    // ID3v2.2: a new tag
    const v22 = cat(Uint8Array.of(0x49, 0x44, 0x33, 2, 0, 0, 0, 0, 0, 12), latin('TT2'), Uint8Array.of(0, 0, 6, 0), latin('Old 1'));
    const r2 = await join(E, [cat(v22, st(5)), st(5)]);
    eq([r2.tag.from, r2.tag.why], ['new', 'v22'], 'A12 ID3v2.2: a new tag');
    // more files than chapters a table of contents holds: no chapters, said
    const many = Array.from({ length: E.LIMITS.chapters + 1 }, (_, k) => ({ index: k, scan: { samples: 1152 } }));
    const tg = E.tagFor(null, { kind: '1/44100/2', joined: many }, { title: 'x', chapters: many.map(() => 'c') });
    eq([tg.from, tg.chaptersLeftOut], ['new', true], 'A12 over the chapters a table holds');
    // long titles are cut
    eq([...E.clipTitle('a'.repeat(E.LIMITS.title + 50))].length, E.LIMITS.title, 'A12 a long title is cut');
    eq(E.clipTitle('a\u0000b\nc'), 'a b c', 'A12 control characters in a title');
  }
}

// ---------- B: LAME and ffmpeg files ----------
async function partB(E) {
  const J = (n) => read(path.join(CASES, n)), G = (n) => read(path.join(GAIN, n));
  // B1 ffmpeg (ID3v2.4), LAME (ID3v2.3), LAME VBR (ID3v1 only); mono and 48 kHz files not joined
  {
    const ins = [J('j01-lavc-v24.mp3'), J('j02-lame-v23.mp3'), J('j03-lame-vbr-v1.mp3'), J('j04-mono.mp3'), J('j05-48k.mp3')];
    const r = await join(E, ins, { title: 'Test book', names: ['j01-lavc-v24.mp3', 'j02-lame-v23.mp3', 'j03-lame-vbr-v1.mp3', 'j04-mono.mp3', 'j05-48k.mp3'] });
    eq(r.plan.rows.map((x) => x.code), [null, null, null, 'kind', 'kind'], 'B1 joined and not');
    eq(r.titles, ['Part one', 'Part two', 'Part three'], 'B1 chapter titles from the tags (ID3v2.4, ID3v2.3, ID3v1)');
    const s = r.plan.joined.map((x) => x.scan.lame);
    checkJoin('B1', r, ins, { marker: 'Xing', lame: [s[0].delay, s[2].padding] });
    eq([r.tag.from, r.tag.version, r.first.album], ['copied', 4, 'Test book'], 'B1 the tag of the first file');
    if (r.py) ok(!r.py.tag.ids.includes('TRCK') && r.py.tag.ids.includes('TALB'), 'B1 the track number left out, the album kept');
  }
  // B2 CBR 128 with CRC, VBR, CBR 192 (LAME 3.100)
  {
    const ins = [G('c02-crc.mp3'), G('c04-vbr.mp3'), G('c13-loud.mp3')];
    const r = await join(E, ins);
    const s = r.plan.joined.map((x) => x.scan.lame);
    checkJoin('B2', r, ins, { marker: 'Xing', lame: [s[0].delay, s[2].padding] });
    eq(r.plan.seams.map((x) => x.broken), [0, 0], 'B2 whole files: no frame said to sound wrong');
  }
  // B3 a file cut in two and joined again: the frames are the original's, and decode to the same samples
  {
    const whole = G('c13-loud.mp3');
    const o = tmp('whole.mp3'); fs.writeFileSync(o, whole);
    const sc = await E.scanFile(new Blob([whole]));
    const audio = whole.slice(sc.runs[0], sc.runs[1]);
    let cut = 0; for (let k = 0; k < 60; k++) cut += sc.sizes[k];
    const ins = [audio.slice(0, cut), audio.slice(cut)];
    const r = await join(E, ins);
    checkJoin('B3', r, ins, { lame: null });
    const c = py(r.out, [whole]);
    if (c) ok(c.audio_same, 'B3 the joined frames are the original file\'s frames');
    ok(r.plan.seams[0].broken > 0, 'B3 the second piece takes bytes from before it (said)');
    if (FF) {
      const bare = tmp('bare.mp3'); fs.writeFileSync(bare, audio);
      const j = tmp('rejoined.mp3'); fs.writeFileSync(j, r.out);
      const dec = (p) => spawnSync('ffmpeg', ['-v', 'error', '-i', p, '-f', 's16le', '-'], { maxBuffer: 1 << 28 }).stdout;
      ok(Buffer.compare(dec(bare), dec(j)) === 0, 'B3 the joined file decodes to the same samples as the uncut frames');
    }
  }
  // B4 a piece cut from a longer file joined after another file: the frames said to sound wrong (the rule measured in
  // research/join-mp3-without-re-encoding/seams.py)
  {
    const long = G('c02-crc.mp3');
    const sc = await E.scanFile(new Blob([long]));
    let at = sc.runs[0]; for (let k = 0; k < 60; k++) at += sc.sizes[k];
    const piece = long.slice(at, sc.runs[1]);
    const ins = [G('c13-loud.mp3'), piece];
    const r = await join(E, ins);
    const p = r.plan.joined[1].scan;
    eq(r.plan.seams[0].broken, p.reach ? p.reachLast + 2 : 0, 'B4 the frames said to sound wrong');
    ok(p.reach > 0, 'B4 the piece takes bytes from before it');
    checkJoin('B4', r, ins, { lame: null });
  }
}

// ---------- E: time in step with the input ----------
async function partE(E) {
  await linear(ok, { name: 'frames', make: (n) => { const b = new Blob([frames({ n: Math.ceil(n / 417) })]); return () => E.scanFile(b); } });
  await linear(ok, { name: 'bytes that are not frames between frames', make: (n) => { const b = new Blob([cat(frames({ n: 4 }), Uint8Array.from({ length: n }, (_, i) => (i % 2 ? 0xfb : 0xff)), frames({ n: 4 }))]); return () => E.scanFile(b).catch(() => null); } });
  await linear(ok, { name: 'a long title', make: (n) => { const s = 'é\u0001 '.repeat(n / 3); return () => E.clipTitle(s); } });
}

// ---------- mutations ----------
// each: [what, search, replace] on src/mp3-join.js; the copy must fail a check of A or B
const MUTATIONS = [
  ['Info for VBR', "if (plan.cbr) f.set([...'Info']", "if (true) f.set([...'Info']"],
  ['the seek table in 255ths', 'Math.floor((pos / total) * 256)', 'Math.floor((pos / total) * 255)'],
  ['one frame fewer counted', 'put32(t + 8, plan.frames)', 'put32(t + 8, plan.frames - 1)'],
  ['bytes without the Xing frame', 'const total = len + plan.bytes;', 'const total = plan.bytes;'],
  ['padding of the first file', 'padding: last.lame.padding', 'padding: first.lame.padding'],
  ['delay of the last file', 'delay: first.lame.delay, padding', 'delay: last.lame.delay, padding'],
  ['LAME CRC one byte short', 'for (let i = 0; i < e + 34; i++)', 'for (let i = 0; i < e + 33; i++)'],
  ['the Xing frame keeps a CRC', 'f[1] = h[1] | 1;', 'f[1] = h[1];'],
  ['a run starts a byte late', 'else runs.push(at, at + h.length);', 'else runs.push(at + 1, at + h.length);'],
  ['the track number kept', "'CHAP', 'CTOC', 'TRCK',", "'CHAP', 'CTOC',"],
  ['a tie goes to the last kind', 'count.get(r.scan.kind) > most', 'count.get(r.scan.kind) >= most'],
  ['a file changing kind joined', 'if (r.scan.kinds.length > 1) {', 'if (false) {'],
  ['main_data_begin of 0 counted', 'if (mdb > s.avail)', 'if (mdb >= s.avail)'],
  ['MPEG-2 overlap as MPEG-1', "scan.reachLast + (scan.version === '1' ? 2 : 3)", 'scan.reachLast + 2'],
  ['chapter times floored', 'start: Math.round((a * 1000) / rate)', 'start: Math.floor((a * 1000) / rate)'],
  ['table of contents not ordered', 'Uint8Array.of(0, 0x03, kids.length)', 'Uint8Array.of(0, 0x02, kids.length)'],
  ['the Xing marker after a CRC place', 'const t = 4 + side;', 'const t = 6 + side;'],
  ['the Info frame copied as audio', "      s.info++;\n      return;\n", "      s.info++;\n"],
  ['the total limit doubled', 'bytes + r.scan.bytes + 4096 > LIMITS.total', 'bytes + r.scan.bytes + 4096 > 2 * LIMITS.total'],
  ['chapter offsets 0', 'dv.setUint32(8, 0xffffffff); dv.setUint32(12, 0xffffffff);', 'dv.setUint32(8, 0); dv.setUint32(12, 0);'],
  ['the padding bit of the first frame kept', '(h[2] & 0x0d)', '(h[2] & 0x0f)'],
  ['chapters over the table kept', 'const over = !!(chapters && chapters.length > LIMITS.chapters);', 'const over = false;'],
];
async function mutations() {
  const src = fs.readFileSync(ENGINE, 'utf8'), out = [];
  for (const [what, a, b] of MUTATIONS) {
    if (!src.includes(a)) { ok(false, `mutation "${what}": its text is not in the engine`); continue; }
    const f = path.join(path.dirname(ENGINE), `.mp3-join-mutant-${process.pid}.js`);
    fs.writeFileSync(f, src.replace(a, b));
    const before = fail, kept = fails.length;
    let caught = false;
    try {
      const M = await import(pathToFileURL(f).href + `?m=${encodeURIComponent(what)}`);
      const f0 = fail;
      await partA(M, { quick: true }); await partB(M);
      caught = fail > f0;
    } catch { caught = true; } finally { fs.rmSync(f, { force: true }); }
    fail = before; fails.length = kept;
    out.push(`${caught ? 'caught' : 'MISSED'}: ${what}`);
    ok(caught, `mutation not caught: ${what}`);
  }
  return out;
}

const ENG = await import(pathToFileURL(ENGINE).href);
await partA(ENG);
await partB(ENG);
await partE(ENG);
const muts = argv.includes('--no-mutations') ? [] : await mutations();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`mp3-join: made-up and encoder files joined; check.py ${PY ? 'run' : 'NOT RUN'}, ffmpeg ${FF ? 'run' : 'NOT RUN'}`);
for (const m of muts) console.log('  ' + m);
console.log(`${pass} passed, ${fail} failed`);
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fail ? 1 : 0);
