#!/usr/bin/env node
// The engine of MKV Default Track (src/mkv-tracks.js) in Node, checked by readers that are not the engine:
//   - made-up files written by tests/mkv-build.mjs (CRC-32 elements, 8-byte size fields, a Void after the track header,
//     the track header after the clusters, a live recording's Cluster of unknown size, LanguageBCP47, Void inside entries,
//     no room at all, a WebM, empty elements, strings with a NUL inside, the page's example) and files to refuse, what some
//     of them hold written out by hand (HOLDS);
//   - with ffmpeg and ffprobe installed: the files of research/mkv-default-track/make_samples.sh (ffmpeg 8.1.1 there);
//     without them that part is skipped and said.
// For each file and each change (scenarios below): the writes are made into a copy at their positions, and the copy must
//   (1) be the same as the Blob the page saves (patchedBlob), with the same length as the original;
//   (2) differ from the original only inside the planned writes, all inside the track header and the Void after it;
//   (3) read back with the engine with the expected values (expectedTracks / checkTracks);
//   (4) read back with research/mkv-default-track/check.py (Python, zlib.crc32) with the values expected from the
//       original as check.py read it, one Tracks element, and every CRC-32 element matching;
//   (5) with ffmpeg: the default and forced dispositions, the language and the title ffprobe gives every stream are
//       those of the original with the change, and the packet hashes of a stream copy (framemd5) are the same.
// A refusal leaves the original as it was (its SHA-256 is compared). No case may come out wrong: "silently wrong" is 0.
// Then the engine is broken on purpose (MUTATIONS) and each broken copy must change an outcome or come out wrong.
// Usage: node tests/mkv-tracks.mjs [--csv <file>] [--no-mutations]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkv, trackEntry, master, E, voidOf, str, uint, elem, idOf, sizeOf, cat } from './mkv-build.mjs';
import { exampleMkv } from '../src/mkv-tracks.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(SITE, 'src/mkv-tracks.js');
const CHECK = path.join(SITE, 'research/mkv-default-track/check.py');
const MAKE = path.join(SITE, 'research/mkv-default-track/make_samples.sh');
const argv = process.argv.slice(2), csvAt = argv.includes('--csv') ? argv[argv.indexOf('--csv') + 1] : null;
export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mkv-test-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const has = (cmd) => { try { return spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
const FF = has('ffmpeg') && has('ffprobe');

// ---------- the changes ----------
// each (tracks as the engine reads them) -> Map(track number -> change); only what differs is given
const kind = (ts, k) => ts.filter((t) => t.kind === k);
export const SCENARIOS = {
  // the first two audio tracks' default swapped, the first subtitle's default and forced turned over
  A_flags: (ts) => { const m = new Map(), a = kind(ts, 'audio'), s = kind(ts, 'subtitle');
    for (const t of a.slice(0, 2)) m.set(t.number, { default: !t.flagDefault });
    if (s[0]) m.set(s[0].number, { default: !s[0].flagDefault, forced: !s[0].flagForced });
    if (!m.size) m.set(ts[0].number, { default: !ts[0].flagDefault });
    return m; },
  // three-letter codes (same length)
  B_lang: (ts) => { const m = new Map(); ts.filter((t) => t.kind !== 'video' && t.bcp47 === null).slice(0, 2).forEach((t, i) => m.set(t.number, { language: i ? 'jpn' : 'kor' })); return m; },
  // a longer name with Korean letters
  C_name: (ts) => { const t = kind(ts, 'audio')[0] || ts[0]; return new Map([[t.number, { name: 'Director commentary 감독 해설' }]]); },
  // every track: name, language, flags
  D_all: (ts) => new Map(ts.map((t, i) => [t.number, { name: `트랙 ${i + 1}`, language: 'deu', ...(t.bcp47 !== null ? { bcp47: 'de' } : {}), default: i % 2 === 1, forced: t.kind === 'subtitle' }])),
  // every name taken out
  E_noname: (ts) => new Map(ts.filter((t) => t.name !== null).map((t) => [t.number, { name: null }])),
  // Language and LanguageBCP47 together
  F_bcp47: (ts) => { const t = kind(ts, 'audio')[0] || ts[0]; return new Map([[t.number, { language: 'kor', bcp47: 'ko' }]]); },
  // the file title (Segment Info Title): taken out, a short one, a long one (refused where it does not fit), and a short
  // one with the flags of A_flags
  T_clear: (ts, m) => (m.title.value !== null ? { edits: new Map(), title: null } : null),
  T_short: () => ({ edits: new Map(), title: 'a' }),
  T_long: () => ({ edits: new Map(), title: 'Season 1, Episode 1: The beginning (제1화 시작)' }),
  T_both: (ts) => ({ edits: SCENARIOS.A_flags(ts), title: 'Ep 1' }),
  // what the page is opened for: Default on the second audio track alone (as the page's tick gives it)
  G_second: (ts) => { const a = kind(ts, 'audio'); if (a.length < 2) return null; const m = new Map(); a.forEach((t, i) => { if (!!t.flagDefault !== (i === 1)) m.set(t.number, { default: i === 1 }); }); return m; },
};
// changes that must be refused, with the code
export const REFUSE_CHANGES = {
  H_pair: { code: 'pair', make: (ts) => { const t = ts.find((x) => x.bcp47 !== null); return t ? new Map([[t.number, { language: 'fre' }]]) : null; } },
  I_language: { code: 'language', make: (ts) => new Map([[ts[0].number, { language: 'English' }]]) },
  J_bcp47: { code: 'bcp47', make: (ts) => new Map([[ts[0].number, { language: 'eng', bcp47: 'en_US' }]]) },
  K_control: { code: 'name', make: (ts) => new Map([[ts[0].number, { name: 'a\u0007b' }]]) },
  L_title: { code: 'title', make: () => ({ edits: new Map(), title: 'line one\nline two' }) },
};

// ---------- what the made-up files hold ----------
// written out by hand from the bytes put in them, so that a fault the engine and check.py share does not pass:
// [number, default, forced, language, BCP 47 tag, name] of each track, and the title
export const HOLDS = {
  'm25-empty': { tracks: [[1, 1, 0, 'und', null, null], [2, 1, 0, 'eng', null, 'Main'], [3, 0, 0, 'jpn', null, null]], title: null },
  'm26-nul-inside': { tracks: [[1, 1, 0, 'jpn', null, 'New'], [2, 0, 0, 'eng', null, null]], title: 'New' },
  'm28-tag-alone': { tracks: [[1, 0, 0, 'ger', 'de-AT', null], [2, 0, 0, 'eng', 'ja', null], [3, 1, 0, 'eng', null, null]], title: null },
  'm30-order': { tracks: [[7, 0, 0, 'jpn', null, null], [3, 0, 0, 'jpn', null, null], [9, 1, 0, 'jpn', null, null], [1, 1, 0, 'und', null, null]], title: null },
  'm31-example': { tracks: [[1, 1, 0, 'und', null, null], [2, 1, 0, 'eng', null, 'Low tone'], [3, 0, 0, 'jpn', null, 'High tone'], [4, 1, 0, 'eng', null, 'Full'], [5, 0, 1, 'eng', null, 'Signs']], title: 'Example file' },
};
const NUL = Uint8Array.of(0x4E, 0x65, 0x77, 0, 0x6F, 0x6C, 0x64); // "New", a NUL byte, "old"

// ---------- the made-up files ----------
const tight = [
  { number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', language: 'und', enabled: 1, lacing: 1 },
  { number: 2, type: 2, codec: 'A_AAC', language: 'eng', enabled: 1, lacing: 1 },
  { number: 3, type: 2, codec: 'A_AAC', language: 'jpn', enabled: 1, lacing: 1, flagDefault: 0 },
  { number: 4, type: 0x11, codec: 'S_TEXT/UTF8', language: 'eng', enabled: 1, lacing: 1 },
];
export function madeUp() {
  return {
    'm01-plain': mkv(),
    'm02-crc': mkv({ crc: true, entryCrc: true }),
    'm03-size8': mkv({ entryLen: 8 }),
    'm04-void-after': mkv({ tracksVoid: 300 }),
    'm05-tracks-after-clusters': mkv({ tracksAfter: true, tracksVoid: 120 }),
    'm06-live': mkv({ clusterUnknown: true, tracksVoid: 64 }),
    'm07-live-tracks-later': mkv({ clusterUnknown: true, tracksAfter: true, clusters: 3, tracksVoid: 64 }),
    'm08-segment-unknown': mkv({ segmentUnknown: true, tracksVoid: 40 }),
    'm09-bcp47': mkv({ tracksVoid: 100, tracks: [{ number: 1, type: 1, language: 'und', bcp47: 'und' }, { number: 2, type: 2, language: 'jpn', bcp47: 'ja', name: '日本語' }, { number: 3, type: 2, language: 'eng', bcp47: 'en-US', flagDefault: 0 }, { number: 4, type: 0x11, language: 'por', bcp47: 'pt-BR', name: 'Legendas' }] }),
    'm10-void-inside': mkv({ tracks: [{ number: 1, type: 1, language: 'und', voidIn: 40 }, { number: 2, type: 2, language: 'eng', voidIn: 12 }, { number: 3, type: 2, language: 'fre', flagDefault: 0 }, { number: 4, type: 0x11, language: 'eng', voidIn: 30 }] }),
    'm11-defaults-only': mkv({ tracks: tight }),
    'm12-no-room': mkv({ tracks: [{ number: 1, type: 2, codec: 'A_OPUS', language: 'eng', flagDefault: 0 }, { number: 2, type: 2, codec: 'A_OPUS', language: 'eng' }] }),
    'm13-webm': mkv({ docType: 'webm', tracksVoid: 50 }),
    'm14-seek-void': mkv({ seekVoid: 90, crc: true }),
    'm15-no-seek-entry': mkv({ noSeekTracks: true, tracksVoid: 30 }),
    'm16-tags-before': mkv({ before: [master(E.Tags, [elem(0x7373, elem(0x67C8, cat(str(0x45A3, 'A'), str(0x4487, 'b'))))])], tracksVoid: 20 }),
    // a file title (Segment Info Title)
    'm17-title': mkv({ title: 'Some.Show.S01E01.1080p.WEB' }),
    'm18-title-crc': mkv({ title: '옛 제목', crc: true }),
    'm19-title-void-after': mkv({ title: 'x', infoVoid: 80, crc: true }),
    'm20-title-void-inside': mkv({ title: 'A title', infoVoidIn: 50 }),
    'm21-title-nul-padded': mkv({ title: Uint8Array.from([0x41, 0x42, 0, 0, 0, 0]) }),
    // two Info elements (RFC 9559 lets it be written again): the tracks change, the title does not
    'm23-title-tags-after': mkv({ title: 'Title', before: [master(E.Tags, [elem(0x7373, elem(0x67C8, cat(str(0x45A3, 'A'), str(0x4487, 'b'))))])] }),
    // names and a title that are taken out or made shorter: no piece of them may stay in the file
    'm24-secret': mkv({ title: 'A long private title, not to be left', tracks: [{ number: 1, type: 1, language: 'und' }, { number: 2, type: 2, language: 'eng', name: 'SECRET-NAME-HERE' }, { number: 3, type: 0x11, language: 'eng', name: 'SECRET subtitle name' }] }),
    // empty elements hold their default (RFC 8794 6.1): Default on, Forced off, eng
    'm25-empty': mkv({ tracksVoid: 60, tracks: [{ number: 1, type: 1, language: 'und' }, { number: 2, type: 2, name: 'Main', extra: [elem(E.FlagDefault, new Uint8Array(0)), elem(E.FlagForced, new Uint8Array(0)), elem(E.Language, new Uint8Array(0))] }, { number: 3, type: 2, language: 'jpn', flagDefault: 0 }] }),
    // a NUL byte ends a string, what follows is ignored (RFC 8794 13)
    'm26-nul-inside': mkv({ tracksVoid: 60, title: NUL, tracks: [{ number: 1, type: 2, name: NUL, extra: [elem(E.Language, Uint8Array.of(0x6A, 0x70, 0x6E, 0, 0x78))] }, { number: 2, type: 2, language: 'eng', flagDefault: 0 }] }),
    // the title written twice in one Info: the tracks change, the title does not
    'm27-title-twice': mkv({ tracksVoid: 40, infoRaw: master(E.Info, [uint(E.TimestampScale, 1000000), str(0x7BA9, 'One'), str(0x7BA9, 'Two')]) }),
    // LanguageBCP47 with no Language (which then reads eng and is ignored): track 2 is Japanese
    'm28-tag-alone': mkv({ tracksVoid: 60, tracks: [{ number: 1, type: 2, language: 'ger', bcp47: 'de-AT', flagDefault: 0 }, { number: 2, type: 2, bcp47: 'ja', flagDefault: 0 }, { number: 3, type: 2, language: 'eng' }] }),
    // no empty space and no value to leave out but the language eng: the plain change of the default audio track
    'm29-only-eng': mkv({ tracks: [{ number: 1, type: 1, language: 'und' }, { number: 2, type: 2, codec: 'A_OPUS', language: 'eng' }, { number: 3, type: 2, codec: 'A_OPUS', language: 'jpn', flagDefault: 0 }, { number: 4, type: 0x11, language: 'fre', flagDefault: 0 }] }),
    // the parts in another order (the subtitles first, a language before the flags), a track not usable, a value written twice
    'm30-order': mkv({ tracksVoid: 60, tracks: [{ number: 7, type: 0x11, language: 'jpn', flagDefault: 0 }, { number: 3, type: 2, extra: [str(E.Language, 'jpn'), uint(E.FlagForced, 0), uint(E.FlagDefault, 0)], enabled: 0 }, { number: 9, type: 2, language: 'jpn', flagDefault: 0, extra: [uint(E.FlagDefault, 1)] }, { number: 1, type: 1, language: 'und' }] }),
    'm31-example': exampleMkv(),
    'm22-two-info': mkv({ title: 'One', before: [master(E.Info, [uint(E.TimestampScale, 1000000), str(0x7BA9, 'Two')])] }),
  };
}
// files to refuse when read, with the code
export function badFiles() {
  const good = mkv();
  const twoTracks = (() => { const t = master(E.Tracks, [trackEntry({ number: 9, type: 2 })]); return mkv({ before: [t] }); })();
  const seekElsewhere = mkv({ seekTracksAt: 3 });
  const unknownTop = mkv({ before: [elem(0x1F43B676, new Uint8Array(4))] }); // (an ID that is not a child of the Segment)
  const cut = good.subarray(0, good.length - 30);
  const trailing = cat(good, new Uint8Array(14));
  const docType = mkv({ docType: 'other' });
  const noTracks = mkv({ tracksRaw: voidOf(40), noSeekTracks: true });
  return [
    { name: 'r01-empty', bytes: new Uint8Array(0), code: 'empty' },
    { name: 'r02-text', bytes: new TextEncoder().encode('not a video file at all, just some words'), code: 'not-mkv' },
    { name: 'r03-mp4-head', bytes: Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D, ...new Array(40).fill(0)]), code: 'not-mkv' },
    { name: 'r04-doctype', bytes: docType, code: 'doctype' },
    { name: 'r05-cut', bytes: cut, code: 'cut' },
    { name: 'r06-trailing', bytes: trailing, code: 'after-segment' },
    { name: 'r07-two-tracks', bytes: twoTracks, code: 'two-tracks' },
    { name: 'r08-seek-elsewhere', bytes: seekElsewhere, code: 'seek-mismatch' },
    { name: 'r09-unknown-top', bytes: unknownTop, code: 'structure' },
    { name: 'r10-no-tracks', bytes: noTracks, code: 'no-tracks' },
    { name: 'r11-segment-crc', bytes: segmentCrc(), code: 'segment-crc' },
    // a live recording with no track header before its Cluster of unknown size and none named by the SeekHead
    { name: 'r12-live-no-tracks', bytes: mkv({ tracksRaw: voidOf(40), noSeekTracks: true, clusterUnknown: true, clusters: 1 }), code: 'no-tracks' },
    { name: 'r13-same-number', bytes: mkv({ tracks: [{ number: 2, type: 2 }, { number: 2, type: 2 }] }), code: 'structure' },
    { name: 'r14-tracks-unknown-size', bytes: mkv({ tracksRaw: cat(idOf(E.Tracks), sizeOf(-1, 8), trackEntry({ number: 1, type: 2 })) }), code: 'structure' },
    { name: 'r15-info-unknown-size', bytes: mkv({ infoRaw: cat(idOf(E.Info), sizeOf(-1, 8), uint(E.TimestampScale, 1000000)) }), code: 'structure' },
    { name: 'r16-long-sizes', bytes: mkv({ maxSize: 9 }), code: 'structure' },
  ];
}
// a Segment whose first child is a CRC-32 element
function segmentCrc() {
  const b = mkv(), at = b.findIndex((x, i) => x === 0x18 && b[i + 1] === 0x53 && b[i + 2] === 0x80 && b[i + 3] === 0x67);
  const ds = at + 4 + 8, data = b.subarray(ds);
  const crc = Uint8Array.from([0xBF, 0x84, 0, 0, 0, 0]);
  return cat(b.subarray(0, at), idOf(E.Segment), (() => { const o = new Uint8Array(8); let v = data.length + 6; for (let i = 7; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); } o[0] |= 1; return o; })(), crc, data);
}

// ---------- one change on one file ----------
export const apply = (src, plan) => { const out = Uint8Array.from(src); for (const x of plan.patches) out.set(x.bytes, x.pos); return out; };
const countIn = (hay, piece) => { const h = Buffer.from(hay.buffer, hay.byteOffset, hay.length); let n = 0; for (let i = h.indexOf(piece); i >= 0; i = h.indexOf(piece, i + 1)) n++; return n; };
async function editOnce(M, bytes, edits) {
  const before = sha(bytes);
  let model, plan;
  try { model = await M.readMkv(new Blob([bytes])); } catch (e) { if (e instanceof M.MkvError) return { outcome: `refused:${e.code}`, info: e.info }; return { outcome: `wrong:read threw ${e && e.message}` }; }
  const got = typeof edits === 'function' ? edits(model.tracks, model) : edits;
  if (!got) return { outcome: 'none', model };
  const ed = got instanceof Map ? got : got.edits, title = got instanceof Map ? undefined : got.title;
  if (!ed.size && title === undefined) return { outcome: 'none', model };
  try { plan = M.planEdit(model, ed, { title }); } catch (e) {
    if (!(e instanceof M.MkvError)) return { outcome: `wrong:plan threw ${e && e.message}` };
    if (sha(bytes) !== before) return { outcome: 'wrong:the original changed on a refusal' };
    return { outcome: `refused:${e.code}`, info: e.info, model };
  }
  const out = apply(bytes, plan), wrong = [];
  const blob = new Uint8Array(await M.patchedBlob(new Blob([bytes]), plan).arrayBuffer());
  if (blob.length !== out.length || sha(blob) !== sha(out)) wrong.push('the saved Blob is not the planned copy');
  if (out.length !== bytes.length) wrong.push('length changed');
  const rooms = [[model._.start, model._.start + model.room.have], ...(model._.info ? [[model._.info.start, model._.info.start + model.title.room.have]] : [])];
  for (const x of plan.patches) if (!rooms.some(([a, b]) => x.pos >= a && x.pos + x.bytes.length <= b)) wrong.push(`a write outside the rooms at ${x.pos}`);
  let changed = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== out[i]) { changed++; if (!plan.patches.some((x) => i >= x.pos && i < x.pos + x.bytes.length)) { wrong.push(`byte ${i} changed outside the writes`); break; } }
  let back = null;
  try { back = await M.readMkv(new Blob([out])); } catch (e) { wrong.push(`the copy does not read back: ${e.code || e.message}`); }
  // a name or title taken out or changed leaves no piece of its old text (6 bytes or more) in the whole file: each such
  // piece is found no more often than before, less the old text, plus the new one
  const gone = [];
  for (const [n, e] of ed) { const t = model.tracks.find((x) => x.number === n); if ('name' in e && t.name) gone.push([t.name, e.name || '']); }
  if (title !== undefined && model.title.value) gone.push([model.title.value, title || '']);
  for (const [was, now] of gone) { const w = Buffer.from(was), nw = Buffer.from(now);
    for (let i = 0; i + 6 <= w.length; i++) { const piece = w.subarray(i, i + 6);
      if (countIn(out, piece) > countIn(bytes, piece) - countIn(w, piece) + countIn(nw, piece)) { wrong.push(`old text left in the file: ${JSON.stringify(piece.toString())}`); break; } } }
  if (tops(out) !== tops(bytes)) wrong.push('another top-level element changed');
  const lost = othersKept(bytes, out, ed, title !== undefined);
  if (lost) wrong.push(lost);
  if (back) for (const d of M.checkTracks(back, M.expectedTracks(model, ed), title)) wrong.push(`read back: track ${d.number} ${d.field} ${JSON.stringify(d.got)} for ${JSON.stringify(d.want)}`);
  if (sha(bytes) !== before) wrong.push('the original changed');
  return { outcome: wrong.length ? `wrong:${wrong.slice(0, 3).join('; ')}` : 'ok', out, plan, model, edits: ed, title, changed };
}

// the top-level elements of the Segment other than Void (ID and the bytes they hold), up to a Cluster of unknown size:
// a change must leave every one of them but Tracks and Info as it was
function tops(b) {
  const vint = (p, keep) => { const f = b[p]; let n = 1; while (n <= 8 && !(f & (0x80 >> (n - 1)))) n++; let v = keep ? f : f & (0xFF >> n); for (let i = 1; i < n; i++) v = v * 256 + b[p + i]; return [v, n, !keep && v === 2 ** (7 * n) - 1]; };
  const head = (p) => { const [id, a] = vint(p, true), [size, c, unknown] = vint(p + a, false); return { id, ds: p + a + c, de: unknown ? Infinity : p + a + c + size }; };
  const e = head(0), seg = head(e.de), out = [];
  for (let p = seg.ds; p < Math.min(seg.de, b.length);) {
    const x = head(p); if (x.de === Infinity) break;
    if (x.id !== 0xEC) out.push(x.id === 0x1654AE6B || x.id === 0x1549A966 ? x.id.toString(16) : x.id.toString(16) + ':' + sha(b.subarray(x.ds, x.de)));
    p = x.de;
  }
  return out.join(' ');
}

// the bytes of empty space (Void elements) right after the track header, walked here apart from the engine (results.csv
// `void`: the page says how many files have none)
export function voidAfterTracks(b) {
  const vint = (p, keep) => { const f = b[p]; let n = 1; while (n <= 8 && !(f & (0x80 >> (n - 1)))) n++; let v = keep ? f : f & (0xFF >> n); for (let i = 1; i < n; i++) v = v * 256 + b[p + i]; return [v, n, !keep && v === 2 ** (7 * n) - 1]; };
  const head = (p) => { const [id, a] = vint(p, true), [size, c, open] = vint(p + a, false); return { id, ds: p + a + c, de: open ? Infinity : p + a + c + size }; };
  const seg = head(head(0).de), end = Math.min(seg.de, b.length);
  let p = seg.ds, x = head(p);
  while (x.id !== 0x1654AE6B) { // (after a Cluster of unknown size: found by its ID)
    p = x.de === Infinity ? Buffer.from(b.buffer, b.byteOffset, b.length).indexOf(Buffer.from([0x16, 0x54, 0xAE, 0x6B]), p) : x.de;
    if (p < 0 || p >= end) return '';
    x = head(p);
  }
  let n = 0;
  for (p = x.de; p < end && b[p] === 0xEC; p = x.de) { x = head(p); n += x.de - p; }
  return n;
}

// The elements inside the track entries (and Info) that were not asked to change: each one of the original is in the copy
// with the same bytes, in the same order, but for Void, CRC-32 and the elements whose value is their RFC 9559 default
// (they may be left out); and the copy has no other new one. '' when so
const MAY_GO = { 0xB9: 1, 0x9C: 1, 0x55EE: 0, 0x56BB: 0, 0x56AA: 0, 0x88: 1, 0x55AA: 0, 0x2AD7B1: 1000000 }, NAMED = { default: 0x88, forced: 0x55AA, language: 0x22B59C, bcp47: 0x22B59D, name: 0x536E };
function insides(b) {
  const vint = (p, keep) => { const f = b[p]; let n = 1; while (n <= 8 && !(f & (0x80 >> (n - 1)))) n++; let v = keep ? f : f & (0xFF >> n); for (let i = 1; i < n; i++) v = v * 256 + b[p + i]; return [v, n, !keep && v === 2 ** (7 * n) - 1]; };
  const head = (p) => { const [id, a] = vint(p, true), [size, c, open] = vint(p + a, false); return { id, ds: p + a + c, de: open ? Infinity : p + a + c + size }; };
  const kidsOf = (x) => { const o = []; for (let p = x.ds; p < x.de;) { const c = head(p); o.push(c); p = c.de; } return o; };
  const data = (c) => Buffer.from(b.subarray(c.ds, c.de)), num = (c) => data(c).reduce((a, y) => a * 256 + y, 0);
  const seg = head(head(0).de), out = { tracks: new Map(), info: [] };
  const list = (x) => kidsOf(x).filter((c) => c.id !== 0xEC && c.id !== 0xBF).map((c) => ({ id: c.id, hex: data(c).toString('hex'), num: c.de - c.ds <= 8 ? num(c) : -1 }));
  for (let p = seg.ds; p < Math.min(seg.de, b.length);) { const x = head(p);
    if (x.id === 0x1654AE6B) for (const e of kidsOf(x)) if (e.id === 0xAE) { const l = list(e); out.tracks.set(l.find((c) => c.id === 0xD7).num, l); }
    if (x.id === 0x1549A966) out.info.push(list(x));
    if (x.de === Infinity) { // (a live recording: the track header may come after a Cluster of unknown size, found by its ID)
      const at = Buffer.from(b.buffer, b.byteOffset, b.length).indexOf(Buffer.from([0x16, 0x54, 0xAE, 0x6B]), p); if (at < 0 || out.tracks.size) break; p = at; continue; }
    p = x.de; }
  return out;
}
export function othersKept(was, now, ed, titled) {
  const A = insides(was), B = insides(now);
  const cmp = (a, b, asked, what) => {
    const key = (l) => l.filter((c) => !asked.has(c.id)), rest = key(b);
    let k = 0;
    for (const c of key(a)) { if (k < rest.length && rest[k].id === c.id && rest[k].hex === c.hex) { k++; continue; } if ((c.id in MAY_GO && c.num === MAY_GO[c.id]) || (c.id === 0x22B59C && c.hex === '656e67')) continue; return `${what}: element ${c.id.toString(16)} not asked to change is gone or changed`; }
    return k === rest.length ? '' : `${what}: element ${rest[k].id.toString(16)} not asked for`;
  };
  if (A.tracks.size !== B.tracks.size) return `${B.tracks.size} tracks of ${A.tracks.size}`;
  for (const [n, a] of A.tracks) { const r = cmp(a, B.tracks.get(n) || [], new Set(Object.keys(ed.get(n) || {}).map((f) => NAMED[f])), `track ${n}`); if (r) return r; }
  for (const [i, a] of A.info.entries()) { const r = cmp(a, B.info[i] || [], new Set(titled ? [0x7BA9] : []), 'segment information'); if (r) return r; }
  return '';
}

// ---------- each limit at its value (read) and one over it (refused), and the two checks on the writes ----------
// A file is made to an exact size by the length of a Void in it (tests/mkv-build.mjs voidOf), measured as the engine
// measures it (src/mkv-tracks.js LIMITS: the EBML header's data, the elements walked up to and with the first Cluster,
// a SeekHead, Tracks and Info whole, the track entries)
function walk(b) {
  const vint = (p, keep) => { const f = b[p]; let n = 1; while (n <= 8 && !(f & (0x80 >> (n - 1)))) n++; let v = keep ? f : f & (0xFF >> n); for (let i = 1; i < n; i++) v = v * 256 + b[p + i]; return [v, n]; };
  const head = (p) => { const [id, a] = vint(p, true), [size, c] = vint(p + a, false); return { id, start: p, ds: p + a + c, de: p + a + c + size }; };
  const e = head(0), seg = head(e.de), out = { ebml: e.de - e.ds, tops: 0, sizes: {} };
  for (let p = seg.ds; p < Math.min(seg.de, b.length);) { const x = head(p); out.tops++; out.sizes[x.id] = Math.max(out.sizes[x.id] || 0, x.de - x.start); if (x.id === 0x1F43B675) break; p = x.de; }
  return out;
}
const AT = (M) => ({
  head: [M.LIMITS.head, (v) => mkv({ headVoid: v }), (b) => walk(b).ebml, 'head'],
  topElements: [M.LIMITS.topElements, (v) => mkv({ before: Array.from({ length: v }, () => voidOf(2)) }), (b) => walk(b).tops, 'top'],
  seekHead: [M.LIMITS.seekHead, (v) => mkv({ before: [master(E.SeekHead, [voidOf(v)])] }), (b) => walk(b).sizes[0x114D9B74], 'seekhead'],
  tracks: [M.LIMITS.tracks, (v) => mkv({ tracks: [{ number: 1, type: 2, language: 'eng', voidIn: v }] }), (b) => walk(b).sizes[0x1654AE6B], 'tracks'],
  info: [M.LIMITS.info, (v) => mkv({ title: 'A title', infoVoidIn: v }), (b) => walk(b).sizes[0x1549A966], 'info'],
  trackEntries: [M.LIMITS.trackEntries, (v) => mkv({ tracks: Array.from({ length: v }, (_, i) => ({ number: i + 1, type: 2, language: 'eng' })) }), (_, v) => v, 'entries'],
});
// the file whose measure is `want`: the Void length (or count) moved by the difference until it is
function sized(make, measure, want) {
  let v = want > 100 ? want - 200 : Math.max(2, want - 10);
  for (let k = 0; k < 12; k++) { const b = make(v), m = measure(b, v); if (m === want) return b; v += want - m; if (v < 2) v = 2; }
  return null;
}
export async function edgeRows(M) {
  const rows = [];
  for (const [name, [limit, make, measure, code]] of Object.entries(AT(M))) for (const [what, want] of [['at', limit], ['over', limit + 1]]) {
    const b = sized(make, measure, want);
    let outcome;
    if (!b) outcome = `wrong:no file of ${want} made`;
    else { try { await M.readMkv(new Blob([b])); outcome = what === 'at' ? 'ok' : `wrong:${want} read, over the limit ${limit}`; } catch (e) { outcome = e instanceof M.MkvError ? (what === 'over' && e.code === code ? `refused:${code}` : `wrong:refused:${e.code} at ${want}`) : `wrong:threw ${e.message}`; } }
    rows.push({ sample: `limit-${name}-${what}`, scenario: 'read', outcome });
  }
  // the checks on the writes, with writes made up here: one outside the room, two over each other, two touching (fine)
  const C = M._checks, k = (sample, f, code) => { let outcome = 'wrong:not refused'; try { f(); } catch (e) { if (e instanceof M.MkvError && e.info && e.info.what === code) outcome = `refused:${code}`; } rows.push({ sample, scenario: 'check', outcome }); };
  k('check-outside', () => C.diff(Uint8Array.from([1, 2, 3, 4]), Uint8Array.from([0, 0, 0, 0]), 100, 3), 'outside');
  k('check-overlap', () => C.inOrder([{ pos: 10, bytes: new Uint8Array(4) }, { pos: 12, bytes: new Uint8Array(2) }]), 'overlap');
  let fine = 'ok'; try { C.inOrder([{ pos: 10, bytes: new Uint8Array(2) }, { pos: 12, bytes: new Uint8Array(2) }]); C.diff(Uint8Array.from([1, 2, 3]), Uint8Array.from([0, 0, 0]), 100, 3); } catch (e) { fine = `wrong:${e.code}`; }
  rows.push({ sample: 'check-touching', scenario: 'check', outcome: fine });
  return rows;
}

// ---------- the second readers ----------
export function py(files) {
  if (!files.length) return {};
  const r = spawnSync('python3', ['-I', CHECK, ...files], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error('check.py: ' + r.stderr);
  const o = {};
  r.stdout.trim().split('\n').forEach((l, i) => { o[files[i]] = JSON.parse(l); });
  return o;
}
// what check.py must read in the copy: what it read in the original, with the change
export function pyExpected(orig, edits) {
  return orig.tracks.map((t) => {
    const e = edits.get(t.number) || {}, o = { ...t };
    if ('default' in e) o.default = e.default ? 1 : 0;
    if ('forced' in e) o.forced = e.forced ? 1 : 0;
    if ('language' in e) o.language = e.language;
    if ('bcp47' in e) o.bcp47 = e.bcp47 || null;
    if ('name' in e) o.name = e.name || null;
    return o;
  });
}
function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { maxBuffer: 1 << 26 }).toString());
  return [{ fileTitle: j.format?.tags?.title ?? null }, ...j.streams.filter((s) => s.codec_type !== 'attachment').map((s) => ({ default: s.disposition?.default ?? 0, forced: s.disposition?.forced ?? 0, language: s.tags?.language ?? null, title: s.tags?.title ?? null }))];
}
function packets(file) {
  try { return sha(execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0', '-c', 'copy', '-f', 'framemd5', '-'], { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }).toString().split('\n').filter((l) => l && !l.startsWith('#')).join('\n')); } catch (e) { return 'ERR ' + String(e.stderr).split('\n')[0]; }
}

// ---------- every case ----------
// files: { name: bytes }; ff: check with ffprobe too. Gives the rows (sample, scenario, outcome, …)
export async function runAll(M, files, { ff = false, bad = [] } = {}) {
  const rows = [], dir = fs.mkdtempSync(path.join(TMP, 'run-')), pending = [];
  const keep = (name, bytes) => { const f = path.join(dir, name); fs.writeFileSync(f, bytes); return f; };
  const origPaths = {};
  for (const [name, bytes] of Object.entries(files)) origPaths[name] = keep(`${name}.orig.mkv`, bytes);
  const origPy = py(Object.values(origPaths));
  for (const [name, bytes] of Object.entries(files)) {
    const oProbe = ff ? probe(origPaths[name]) : null, oPackets = ff ? packets(origPaths[name]) : null;
    const runs = [...Object.entries(SCENARIOS).map(([s, f]) => [s, f, bytes]), ...Object.entries(REFUSE_CHANGES).map(([s, x]) => [s, x.make, bytes, x.code])];
    for (const [s, f, input, code] of runs) {
      const r = await editOnce(M, input, f);
      if (r.outcome === 'none') continue;
      const row = { sample: name, scenario: s, outcome: r.outcome, mode: r.plan ? [r.plan.mode, r.plan.titleMode].filter(Boolean).join('+') : '', patches: r.plan ? r.plan.patches.length : '', written: r.plan ? r.plan.written : '', changed: r.changed ?? '', have: r.model ? r.model.room.have : '', spare: r.model ? r.model.room.spare : '', void: r.model ? voidAfterTracks(input) : '', read: r.model ? r.model.bytesRead : '', probe: '', packets: '', py: '' };
      if (code && r.outcome !== `refused:${code}` && !r.outcome.startsWith('wrong')) row.outcome = `wrong:${s} came out ${r.outcome}, not refused:${code}`;
      rows.push(row);
      if (r.outcome !== 'ok') continue;
      const out = keep(`${name}.${s}.mkv`, r.out);
      pending.push({ row, out, orig: origPaths[name], edits: r.edits, title: r.title });
      if (ff) {
        const want = oProbe.map((x, i) => { if (i === 0) return r.title === undefined ? x : { fileTitle: r.title }; const t = r.model.tracks[i - 1], e = (t && r.edits.get(t.number)) || {}, y = { ...x }; if ('default' in e) y.default = e.default ? 1 : 0; if ('forced' in e) y.forced = e.forced ? 1 : 0; if ('language' in e) y.language = e.language; if ('name' in e) y.title = e.name || null; return y; });
        const got = probe(out), pk = packets(out);
        row.probe = JSON.stringify(got) === JSON.stringify(want) ? 'yes' : 'NO';
        row.packets = pk === oPackets && !pk.startsWith('ERR') ? 'yes' : 'NO';
        if (row.probe !== 'yes') row.outcome = `wrong:ffprobe ${JSON.stringify(got)} for ${JSON.stringify(want)}`;
        else if (row.packets !== 'yes') row.outcome = 'wrong:packet hashes differ';
      }
      // the same change again on the copy (a file changed here, changed once more)
      if (s === 'D_all') {
        const r2 = await editOnce(M, r.out, SCENARIOS.A_flags);
        const row2 = { sample: name, scenario: 'D_all+A_flags', outcome: r2.outcome, mode: r2.plan ? r2.plan.mode : '', patches: r2.plan ? r2.plan.patches.length : '', written: r2.plan ? r2.plan.written : '', changed: r2.changed ?? '', have: r2.model ? r2.model.room.have : '', spare: r2.model ? r2.model.room.spare : '', void: r2.model ? voidAfterTracks(r.out) : '', read: r2.model ? r2.model.bytesRead : '', probe: '', packets: '', py: '' };
        rows.push(row2);
        if (r2.outcome === 'ok') pending.push({ row: row2, out: keep(`${name}.DA.mkv`, r2.out), orig: out, edits: r2.edits, title: r2.title });
      }
    }
  }
  // check.py on every copy, against what it read in each original with the change
  const all = py([...new Set(pending.flatMap((p) => [p.out, p.orig]))]);
  for (const p of pending) {
    const got = all[p.out], o = all[p.orig];
    const want = pyExpected(o, p.edits), wantTitle = p.title === undefined ? o.title : p.title;
    const bad = got.error ? `error ${got.error}` : got.crc_bad ? `${got.crc_bad} CRC-32 elements do not match` : got.tracks_elements !== 1 ? `${got.tracks_elements} Tracks elements` : JSON.stringify(got.tracks) !== JSON.stringify(want) ? `tracks ${JSON.stringify(got.tracks).slice(0, 200)} for ${JSON.stringify(want).slice(0, 200)}` : got.title !== wantTitle ? `title ${JSON.stringify(got.title)} for ${JSON.stringify(wantTitle)}` : '';
    p.row.py = bad ? 'NO' : `yes (${got.crc_checked} CRC-32)`;
    if (bad && p.row.outcome === 'ok') p.row.outcome = `wrong:check.py ${bad}`;
  }
  for (const b of bad) {
    const before = sha(b.bytes), r = await editOnce(M, b.bytes, SCENARIOS.A_flags);
    rows.push({ sample: b.name, scenario: 'read', outcome: r.outcome === `refused:${b.code}` && sha(b.bytes) === before ? r.outcome : `wrong:${r.outcome}, not refused:${b.code}`, mode: '', patches: '', written: '', changed: '', have: '', spare: '', void: '', read: '', probe: '', packets: '', py: '' });
  }
  void origPy;
  fs.rmSync(dir, { recursive: true, force: true });
  return rows;
}

// ---------- what is read, against what was put in ----------
// HOLDS against the engine and check.py; every other file: the engine and check.py read the same of the original
const shown = (t) => [t.number, t.flagDefault, t.flagForced, t.language, t.bcp47, t.name];
export async function factRows(M, made) {
  const dir = fs.mkdtempSync(path.join(TMP, 'facts-')), rows = [];
  const paths = Object.fromEntries(Object.entries(made).map(([n, b]) => { const f = path.join(dir, `${n}.mkv`); fs.writeFileSync(f, b); return [n, f]; })), second = py(Object.values(paths));
  for (const [name, bytes] of Object.entries(made)) {
    const m = await M.readMkv(new Blob([bytes])), c = second[paths[name]], one = JSON.stringify([m.tracks.map(shown), m.title.value]);
    const two = JSON.stringify([c.tracks.map((t) => [t.number, t.default, t.forced, t.language, t.bcp47, t.name]), c.title]), held = HOLDS[name] && JSON.stringify([HOLDS[name].tracks, HOLDS[name].title]);
    // (two titles or two Info elements: check.py keeps the last title, the engine none or the first; the page changes neither)
    const same = ['two', 'twice'].includes(m.title.state) ? JSON.stringify(JSON.parse(one)[0]) === JSON.stringify(JSON.parse(two)[0]) : one === two;
    rows.push({ sample: name, scenario: 'as-held', outcome: held && one !== held ? `wrong:engine read ${one} of ${held}` : held && two !== held ? `wrong:check.py read ${two} of ${held}` : same ? 'ok' : `wrong:engine ${one}, check.py ${two}` });
  }
  return rows;
}

// ---------- the room the page says, against what it does ----------
// "Room for longer names or codes: N bytes" holds on every track of every file: its name or tag made N bytes longer fits,
// so do a code 3 letters longer (N of 3 or more), another code and either flag turned over (N of 1 or more); and N is not
// smaller than it has to be: N + 1 bytes do not fit on some track. A refusal's figure is the bytes needed less the bytes
// there. Files with no empty space, where only the "eng" of the tracks gives room, among them
export async function spareRows(M, files, { own = true } = {}) {
  const rows = [], fits = (m, n, e) => { try { M.planEdit(m, new Map([[n, e]])); return true; } catch (x) { if (x.code === 'room') { if (x.info.over !== x.info.need - x.info.have || !(x.info.over > 0)) throw new Error(`over ${x.info.over}`); return false; } if (x.code === 'pair') return null; throw x; } }; // (null: refused for its language, not its length)
  const longer = (tag, n) => tag + ['-aaaaa', '-bbbbb', '-ccccc', '-ddddd'].slice(0, Math.min(Math.floor(n / 6), Math.floor((35 - tag.length) / 6))).join(''); // (BCP 47 variants, 6 bytes each, at most 35 in all)
  const tightEng = mkv({ tracks: [{ number: 1, type: 2, language: 'eng' }, { number: 2, type: 2, language: 'jpn', flagDefault: 0 }] });
  const tightTag = mkv({ tracks: [{ number: 1, type: 2, language: 'eng', name: 'A' }, { number: 2, type: 2, language: 'eng', name: 'B' }, { number: 3, type: 2, language: 'por', bcp47: 'pt-BR', name: 'C' }] });
  for (const [name, bytes] of Object.entries(own ? { ...files, 'tight-eng': tightEng, 'tight-tag': tightTag } : files)) {
    const m = await M.readMkv(new Blob([bytes])), n = m.room.spare, no = [];
    let tight = false;
    try {
      for (const t of m.tracks) {
        const old = t.name || '', tries = [];
        if (n) tries.push(['name', { name: old + 'x'.repeat(n) }], ['default', { default: !t.flagDefault }], ['forced', { forced: !t.flagForced }]);
        if (n && t.bcp47 === null) tries.push(['code', { language: t.language === 'zul' ? 'xho' : 'zul' }]);
        if (n > 2 && t.bcp47 === null) tries.push(['long code', { language: t.language.slice(0, 3) + (t.language.endsWith('-zw') ? '-zm' : '-zw') }]);
        if (n > 5 && t.bcp47) tries.push(['tag', { bcp47: longer(t.bcp47, n) }]);
        for (const [what, e] of tries) if (fits(m, t.number, e) === false) no.push(`${what} of track ${t.number}`);
        if (!fits(m, t.number, { name: `${old}x${'x'.repeat(n)}` })) tight = true;
        if (n === 2 && t.bcp47 === null && fits(m, t.number, { language: 'zul-zw' }) === false) tight = true; // (a code grows by 3 letters)
      }
    } catch (e) { no.push(String(e && e.message)); }
    rows.push({ sample: `room-${name}`, scenario: 'room', outcome: no.length ? `wrong:${n} bytes said, but ${no.slice(0, 4).join(', ')}` : n && !tight ? `wrong:${n} bytes said, one more fits on every track` : 'ok', have: m.room.have, spare: n });
  }
  return rows;
}

// ---------- values written twice, in a file with no empty space ----------
// The copy of a change to another track, or to another value of the same one, reads as before to both readers (one of the
// two copies left out as a default would let the other be read)
export async function doubleRows(M) {
  const rows = [], dir = fs.mkdtempSync(path.join(TMP, 'twice-')), jobs = [];
  const none = new Uint8Array(0), pairs = { 'jpn-eng': [str(E.Language, 'jpn'), str(E.Language, 'eng')], 'eng-jpn': [str(E.Language, 'eng'), str(E.Language, 'jpn')], 'default-0-1': [uint(E.FlagDefault, 0), uint(E.FlagDefault, 1)], 'default-1-0': [uint(E.FlagDefault, 1), uint(E.FlagDefault, 0)], 'forced-1-0': [uint(E.FlagForced, 1), uint(E.FlagForced, 0)], 'default-0-empty': [uint(E.FlagDefault, 0), elem(E.FlagDefault, none)] };
  for (const [name, extra] of Object.entries(pairs)) {
    const bytes = mkv({ tracks: [{ number: 1, type: 2, language: 'eng', flagDefault: 0 }, { number: 2, type: 2, extra }, { number: 3, type: 2, language: 'eng', flagDefault: 0 }] });
    for (const [what, edits] of [['name-other', new Map([[1, { name: 'xx' }]])], ['default-other', new Map([[1, { default: true }]])], ['name-same', new Map([[2, { name: 'xx' }]])]]) {
      const m = await M.readMkv(new Blob([bytes])), sample = `twice-${name}`, row = { sample, scenario: what, outcome: 'ok' }; rows.push(row);
      let plan; try { plan = M.planEdit(m, edits); } catch (e) { row.outcome = `refused:${e.code}`; continue; }
      const out = apply(bytes, plan), diffs = M.checkTracks(await M.readMkv(new Blob([out])), M.expectedTracks(m, edits));
      const o = path.join(dir, `o${jobs.length}`), c = path.join(dir, `c${jobs.length}`); fs.writeFileSync(o, bytes); fs.writeFileSync(c, out);
      if (diffs.length) row.outcome = `wrong:${JSON.stringify(diffs)}`;
      jobs.push({ row, o, c, edits });
    }
  }
  const r = py(jobs.flatMap((j) => [j.o, j.c]));
  for (const j of jobs) if (JSON.stringify(r[j.c].tracks) !== JSON.stringify(pyExpected(r[j.o], j.edits))) j.row.outcome = `wrong:check.py ${JSON.stringify(r[j.c].tracks)}`;
  fs.rmSync(dir, { recursive: true, force: true });
  return rows;
}

// ---------- the write into the original file, on a stand-in handle ----------
// The room after a track header is longer than the bytes held when it was read (64 KiB), and the new names reach past
// them: a file read back wrong gets its old bytes back all the same; the steps are told in order; Stop leaves the file; a
// file another program changes (before, during or after the write) is never written over; a file that cannot be read
// again is said to be written and not checked
export async function placeRows(M) {
  const rows = [], put = (sample, ok, got) => rows.push({ sample, scenario: 'in-place', outcome: ok ? 'ok' : `wrong:${got}` });
  const bytes = mkv({ tracksVoid: 200000, tracks: Array.from({ length: 200 }, (_, i) => ({ number: i + 1, type: 2, language: 'eng' })) });
  const edits = new Map(Array.from({ length: 200 }, (_, i) => [i + 1, { name: 'n'.repeat(600) }]));
  // on: { before(h), open(h, n), close(h, n) before the file changes, closed(h, n) after it, get(h) }; misread: what the
  // file must hold is given wrong, as if the plan had been at fault
  const run = async ({ on = {}, stop = '', misread = false } = {}) => {
    const h = { bytes: Uint8Array.from(bytes), time: 1, opens: 0, aborts: 0, done: 0 }, ctrl = new AbortController(), steps = [];
    h.getFile = async () => { const g = on.get && on.get(h); return g || new File([h.bytes], 'x.mkv', { lastModified: h.time }); };
    h.createWritable = async () => { const n = ++h.opens, copy = Uint8Array.from(h.bytes); if (on.open) on.open(h, n); return { write: async (x) => { if (on.write) on.write(h, n); copy.set(x.data, x.position); }, abort: async () => { h.aborts++; }, close: async () => { h.bytes = copy; h.time++; h.done++; if (on.closed) on.closed(h, n); } }; };
    const m = await M.readMkv(await h.getFile()), plan = M.planEdit(m, edits), want = M.expectedTracks(m, edits);
    if (misread) want[0].name = 'other';
    if (on.before) on.before(h);
    let err = null, got = null;
    try { got = await M.saveInPlace(h, m, plan, want, { signal: ctrl.signal, onStep: (s) => { steps.push(s); if (s === stop) ctrl.abort(); } }); } catch (e) { err = e; }
    return { h, plan, err, got, steps, m, said: `${err && (err.code || err.name || err.message)} undone ${err && err.info && err.info.undone} other ${err && err.info && err.info.other} opens ${h.opens} aborts ${h.aborts}` };
  };
  const same = (h) => sha(h.bytes) === sha(bytes), a = await run(), edited = sha(apply(bytes, a.plan)), last = bytes.length - 1;
  const touch = (h) => { h.bytes = Uint8Array.from(h.bytes); h.bytes[last] ^= 255; h.time++; }, touched = (b) => { const c = Uint8Array.from(b); c[last] ^= 255; return sha(c); };
  put('in-place-long', !a.err && a.plan.written > 65536 && sha(a.h.bytes) === edited && a.steps.join() === 'check,copy,write,close,read', `${a.said} ${a.plan.written} ${a.steps}`);
  // a second change of the same file, planned from what the first save gave back: written; refused when another program has
  // changed the file since that save (and when it is planned from the file as it was before the save)
  const second = async (d, model, touchIt) => { const e2 = new Map([[1, { name: 'second' }]]), want = M.expectedTracks(model, e2), was = Uint8Array.from(d.h.bytes), p2 = M.planEdit(model, e2); if (touchIt) touch(d.h);
    try { await M.saveInPlace(d.h, model, p2, want); return [sha(d.h.bytes) === sha(apply(was, p2)) ? 'written' : 'other bytes', d.h.opens]; } catch (x) { return [x.code || x.message, d.h.opens, touchIt ? sha(d.h.bytes) === touched(was) : sha(d.h.bytes) === sha(was)]; } };
  { const model = (d) => (d.got && d.got.model) || d.m, x = await run(), y = await run(), z = await run();
    const got = [await second(x, model(x), false), await second(y, model(y), true), await second(z, z.m, false)];
    put('in-place-again', JSON.stringify(got) === JSON.stringify([['written', 2], ['changed', 1, true], ['changed', 1, true]]), JSON.stringify(got));
    put('in-place-gives-file', x.got && x.got.file.size === bytes.length && x.got.file.lastModified === 2 && x.got.written === x.plan.written, x.said); }
  // the file read again is not as set though the bytes are ours: the old bytes back
  const b = await run({ misread: true });
  put('in-place-undone', b.err && b.err.code === 'check' && b.err.info.undone && !b.err.info.other && same(b.h), `${b.said}, the old bytes back: ${same(b.h)}`);
  const c = await run({ misread: true, on: { write: (h, n) => { if (n === 2) throw new Error('disk full'); } } });
  put('in-place-not-undone', c.err && c.err.code === 'check' && c.err.info.undone === false && !c.err.info.other && c.h.aborts === 1 && sha(c.h.bytes) === edited, c.said);
  for (const s of ['copy', 'write']) { const d = await run({ stop: s }); put(`in-place-stop-${s}`, d.err && d.err.name === 'MkvStop' && same(d.h) && d.h.aborts === 1, d.said); }
  // too late to stop: the change stands, and nothing says it was stopped
  for (const s of ['close', 'read']) { const d = await run({ stop: s }); put(`in-place-stop-${s}`, !d.err && sha(d.h.bytes) === edited, d.said); }
  // another program changed the file since it was read (its time alone; its size): nothing is opened for writing
  for (const [k, before] of [['time', (h) => { h.time++; }], ['size', (h) => { h.bytes = h.bytes.slice(0, last); }]]) { const d = await run({ on: { before } }); put(`in-place-changed-${k}`, d.err && d.err.code === 'changed' && d.h.opens === 0, d.said); }
  // … while the copy is made: the copy is thrown away and the other program's change stays
  const e = await run({ on: { open: (h, n) => { if (n === 1) touch(h); } } });
  put('in-place-changed-during', e.err && e.err.code === 'changed' && e.h.aborts === 1 && e.h.done === 0 && sha(e.h.bytes) === touched(bytes), e.said);
  // … right after the write: another file of another length, or our bytes gone: left as the other program left it
  const other = new Uint8Array(5000).fill(7), spoil = (h) => { h.bytes[Buffer.from(h.bytes.buffer).indexOf('nnnn')] = 0x6D; h.time++; };
  const f = await run({ on: { closed: (h) => { h.bytes = other; h.time++; } } });
  put('in-place-replaced', f.err && f.err.code === 'check' && f.err.info.other && !f.err.info.during && !f.err.info.undone && f.h.opens === 1 && f.h.bytes === other, f.said);
  const g = await run({ on: { closed: spoil } });
  put('in-place-overwritten', g.err && g.err.code === 'check' && g.err.info.other && !g.err.info.during && !g.err.info.undone && g.h.opens === 1, g.said);
  // … while the old bytes are being put back
  const i = await run({ misread: true, on: { open: (h, n) => { if (n === 2) touch(h); } } });
  put('in-place-changed-undo', i.err && i.err.info && i.err.info.during && !i.err.info.other && !i.err.info.undone && i.h.done === 1 && i.h.aborts === 1, i.said);
  // … elsewhere in the file: only our bytes are put back
  const j = await run({ misread: true, on: { closed: (h, n) => { if (n === 1) touch(h); } } });
  put('in-place-undone-beside', j.err && j.err.info && j.err.info.undone && sha(j.h.bytes) === touched(bytes), j.said);
  // written, but the file cannot be opened again: not called wrong, not put back
  const l = await run({ on: { get: (h) => { if (h.done) throw new DOMException('x', 'NotReadableError'); } } });
  put('in-place-unread', l.err && l.err.code === 'unread' && sha(l.h.bytes) === edited && l.h.opens === 1, l.said);
  // … opened again, but its bytes cannot be read: the same
  const o = await run({ on: { get: (h) => h.done && { size: h.bytes.length, lastModified: h.time, slice: () => ({ arrayBuffer: async () => { throw new DOMException('x', 'NotReadableError'); } }) } } });
  put('in-place-unread-bytes', o.err && o.err.code === 'unread' && sha(o.h.bytes) === edited && o.h.opens === 1, o.said);
  return rows;
}

// ---------- the engine broken on purpose ----------
// [name, text in src/mkv-tracks.js, its replacement]: each must change an outcome of the made-up files or come out wrong
export const MUTATIONS = [
  ['TrackEntry CRC-32 of other bytes', 'if (hadCrc) data = cat([crcEl(data), data]);\n  return must(', 'if (hadCrc) data = cat([crcEl(data.subarray(1)), data]);\n  return must('],
  ['writes one byte later', 'patches.push({ pos: start + i, bytes: next.slice(i, j),', 'patches.push({ pos: start + i + 1, bytes: next.slice(i, j),'],
  ['FlagDefault taken as 0 when not written', "flagDefault: 1, flagForced: 0, enabled", "flagDefault: 0, flagForced: 0, enabled"],
  ['language written in capitals', "want.set(ID.Language, enc.encode(edit.language));", "want.set(ID.Language, enc.encode(edit.language.toUpperCase()));"],
  ['no LanguageBCP47 pair rule', "if (t.bcp47 !== null && ('language' in e) !== ('bcp47' in e)) {", 'if (false) {'],
  ['Void one byte too long', 'const d = total - 1 - len; if (d >= 0', 'const d = total - len; if (d >= 0'],
  ['saved Blob without the end of the file', 'if (at < file.size) parts.push(file.slice(at));', ''],
  ['sizes one too large', 'const s = sizeBytes(data.length, sizeLen && sizeLen <= maxLen ? sizeLen : 0);', 'const s = sizeBytes(data.length + 1, sizeLen && sizeLen <= maxLen ? sizeLen : 0);'],
  ['any value taken as its default', 'const isDefault = (id, bytes) => DEFAULTS.has(id) && bytes.length <= 8 && readUint(bytes) === DEFAULTS.get(id);', 'const isDefault = (id, bytes) => DEFAULTS.has(id);'],
  ['the room runs over the next element', "if (!v || v.id !== ID.Void || v.size === UNKNOWN || v.de > segEnd) break;", "if (!v || v.size === UNKNOWN || v.de > segEnd) break;"],
  ['no SeekHead check', "if (named.length > 1 || (tracks && named.length && named[0] !== tracks.start)) throw new MkvError('seek-mismatch');", ''],
  ['BCP 47 tag written as Language', 'want.set(ID.LanguageBCP47, edit.bcp47 ? enc.encode(edit.bcp47) : null);', 'want.set(ID.Language, edit.bcp47 ? enc.encode(edit.bcp47) : null);'],
  ['unknown-size Cluster walked past', 'if (e.size === UNKNOWN) { stoppedAt = p; break; }', ''],
  ['changes given to the next track', 'out.push(entryBytes(model, k, edits.get(readUint(buf.subarray(n.ds, n.de))), level, counts));', 'out.push(entryBytes(model, k, edits.get(readUint(buf.subarray(n.ds, n.de)) + 1), level, counts));'],
  ['old title text left inside its Void', 'next.set(v, t.start); next.fill(0, t.start + v.length, t.de);', 'next.set(v, t.start);'],
  ['Info CRC-32 not computed again for a taken-out title', "  if (kids.length && kids[0].id === ID.CRC32) { const k = kids[0]; next.set(crcEl(next.subarray(k.de, next.length)).subarray(2), k.ds); }\n  return next;", '  return next;'],
  ['new title not written', 'if (title !== null) out.push(must(el(ID.Title, enc.encode(title), 0, maxSize)));\n      continue;', 'out.push(buf.subarray(c.start, c.de));\n      continue;'],
  ['two Info elements not refused', "if (infoAt.size > 1) title.state = 'two';", "if (false) title.state = 'two';"],
  ['title room runs over the next element', "    const end = Math.min(await roomEnd(e), e.start < tracks.start ? tracks.start : segEnd);", "    const end = e.start < tracks.start ? tracks.start : segEnd;"],
  ['EBML header at its limit refused', 'if (h.size > LIMITS.head)', 'if (h.size >= LIMITS.head)'],
  ['elements at their limit refused', 'if (++walked > LIMITS.topElements) throw', 'if (++walked >= LIMITS.topElements) throw'],
  ['SeekHead at its limit refused', 'if (sh.de - sh.start > LIMITS.seekHead)', 'if (sh.de - sh.start >= LIMITS.seekHead)'],
  ['Tracks at its limit refused', 'if (tracks.de - tracks.start > LIMITS.tracks)', 'if (tracks.de - tracks.start >= LIMITS.tracks)'],
  ['tracks at their limit refused', 'if (entries.length > LIMITS.trackEntries)', 'if (entries.length >= LIMITS.trackEntries)'],
  ['Info at its limit refused', 'if (e.de - e.start > LIMITS.info)', 'if (e.de - e.start >= LIMITS.info)'],
  ['no check of writes outside the room', "for (const x of patches) if (x.pos < start || x.pos + x.bytes.length > start + have) throw new MkvError('internal', { what: 'outside' });", ''],
  ['no check of writes over each other', "for (let i = 1; i < out.length; i++) if (out[i].pos < out[i - 1].pos + out[i - 1].bytes.length) throw new MkvError('internal', { what: 'overlap' });", ''],
  ['an empty flag read as 0', 'f.flagDefault = uintOr(v, 1);', 'f.flagDefault = readUint(v);'],
  ['an empty language read as no letters', "f.language = v.length ? text(v) : 'eng';", 'f.language = text(v);'],
  ['a string read past its NUL byte', 'const n = v.indexOf(0);', 'const n = -1;'],
  ['the language eng never left out', '(level >= 4 && isEng(id, v)); // left out', 'false; // left out'],
  ['any language left out', "id === ID.Language && text(bytes) === 'eng'", 'id === ID.Language'],
  ['old bytes past the held ones not kept', "  for (const x of plan.patches) if (!x.old) x.old =", "  for (const x of plan.patches) if (!x.old) x.none ="],
  ['an element of a track not asked for left out', '    else out.push(buf.subarray(c.start, c.de));\n  }\n  for', '    else if (c.id !== 0x73C5) out.push(buf.subarray(c.start, c.de));\n  }\n  for'],
  ['the room of the whole header said as the room of a track', '    while (n && !ok(ID.Name, long(t.name) + n)) n--;', ''],
  ['a longer code not counted in the room', 'if (n > 2 && !ok(ID.Language, 6)) n = 2;', ''],
  ['the room said smaller than it is', 'let n = Math.max(0, Math.min(have', 'let n = Math.max(0, -9 + Math.min(have'],
  ['one of two copies of a value left out', 'holds(c.id, old) && once(c.id)', 'holds(c.id, old)'],
  ['the file not asked again before the write', 'if (now.size !== model.size || now.lastModified !== model._.lastModified)', 'if (now.size !== model.size)'],
  ['a file of another size written into', 'if (now.size !== model.size || now', 'if (now'],
  ['the file not asked again after the copy', "if (still.size !== now.size || still.lastModified !== now.lastModified) throw new MkvError('changed');", ''],
  ['the old bytes put over another program\'s', 'other = !(await holdsPlan(cur, plan));', ''],
  ['another program\'s change during the undo written over', 'during = last.size !== cur.size || last.lastModified !== cur.lastModified;', ''],
  ['a change during the undo said as bytes gone', '{ diffs, undone, other, during }', '{ diffs, undone, other: other || during, during: false }'],
  ['bytes that cannot be read again taken as wrong tracks', "|| e.code === 'unreadable') throw new MkvError('unread'", ") throw new MkvError('unread'"],
  ['the file as it was given for the next change', 'file, model: back }', 'file, model }'],
  ['a file not read again called wrong', "if (!(e instanceof MkvError) || e.code === 'unreadable') throw", 'if (false) throw'],
  ['the copy not thrown away', '} catch (e) { try { await w.abort(); } catch { /* already closed */ } throw e; }', '} catch (e) { throw e; }'],
  ['old bytes left after a shorter element', 'const out = new Uint8Array(Math.min(have, Math.max(used, old)));', 'const out = new Uint8Array(used);'],
];
const signature = (rows) => rows.map((r) => `${r.sample} ${r.scenario} ${r.outcome.startsWith('wrong') ? 'wrong' : r.outcome}`).join('\n');

// ---------- run ----------
async function main() {
  const M = await import(pathToFileURL(ENGINE).href);
  const made = madeUp(), bad = badFiles();
  const rows = [...await runAll(M, made, { bad }), ...await edgeRows(M), ...await factRows(M, made), ...await spareRows(M, made), ...await doubleRows(M), ...await placeRows(M)];
  let ffRows = [];
  if (FF) {
    const dir = fs.mkdtempSync(path.join(TMP, 'ff-'));
    execFileSync('bash', [MAKE, dir], { stdio: 'ignore' });
    const files = {};
    for (const f of fs.readdirSync(path.join(dir, 'in')).sort()) files[f.replace(/\.[^.]+$/, '')] = new Uint8Array(fs.readFileSync(path.join(dir, 'in', f)));
    const mp4 = files['x01-mp4']; delete files['x01-mp4'];
    ffRows = await runAll(M, files, { ff: true, bad: mp4 ? [{ name: 'x01-mp4', bytes: mp4, code: 'not-mkv' }] : [] });
    ffRows.push(...await spareRows(M, files, { own: false }));
  } else console.log('note: ffmpeg or ffprobe not found: the ffprobe and packet hash checks of the ffmpeg files were skipped (the made-up files and check.py ran)');
  const all = [...rows, ...ffRows];
  const wrong = all.filter((r) => r.outcome.startsWith('wrong'));
  for (const r of wrong) console.log(`WRONG ${r.sample} ${r.scenario}: ${r.outcome.slice(6, 400)}`);
  const n = (f) => all.filter(f).length;
  const tally = `${all.length} cases: ${n((r) => r.outcome === 'ok')} changed and read back as expected, ${n((r) => r.outcome.startsWith('refused'))} refused (${[...new Set(all.filter((r) => r.outcome.startsWith('refused')).map((r) => r.outcome.slice(8)))].join(', ')}), ${wrong.length} silently wrong`;
  if (csvAt) {
    const cols = ['sample', 'scenario', 'outcome', 'mode', 'patches', 'written', 'changed', 'have', 'spare', 'void', 'read', 'probe', 'packets', 'py'];
    const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    fs.writeFileSync(csvAt, `# engine=src/mkv-tracks.js node=${process.version} ffmpeg=${FF ? execFileSync('ffmpeg', ['-version']).toString().split('\n')[0] : 'none'} date=${new Date().toISOString().slice(0, 10)}\n` + [cols.join(','), ...all.map((r) => cols.map((c) => q(r[c] ?? '')).join(','))].join('\n') + '\n');
  }
  let mut = '';
  if (!argv.includes('--no-mutations')) {
    const src = fs.readFileSync(ENGINE, 'utf8'), base = signature(rows), missed = [];
    for (const [k, [name, from, to]] of MUTATIONS.entries()) {
      if (!src.includes(from)) { missed.push(`${name}: its text is no longer in src/mkv-tracks.js`); continue; }
      const f = path.join(TMP, `mut-${k}.mjs`);
      fs.writeFileSync(f, src.replace(from, to));
      let r;
      try { const M2 = await import(pathToFileURL(f).href); r = [...await runAll(M2, made, { bad }), ...await edgeRows(M2), ...await factRows(M2, made), ...await spareRows(M2, made), ...await doubleRows(M2), ...await placeRows(M2)]; } catch (e) { continue; } // (a copy that throws is caught)
      if (!r.some((x) => x.outcome.startsWith('wrong')) && signature(r) === base) missed.push(`${name}: no case changed`);
    }
    for (const m of missed) console.log('MUTATION NOT CAUGHT ' + m);
    mut = `; ${MUTATIONS.length - missed.length} of ${MUTATIONS.length} broken copies of the engine caught`;
    if (missed.length) process.exitCode = 1;
  }
  if (wrong.length) process.exitCode = 1;
  console.log(`mkv-tracks: made-up files ${signature(rows).split('\n').length} cases, ffmpeg files ${ffRows.length ? ffRows.length + ' cases (ffprobe 8.1.1 dispositions, languages, titles and packet hashes)' : 'skipped'}; ${tally}${mut}`);
  fs.rmSync(TMP, { recursive: true, force: true });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
