#!/usr/bin/env node
// The engine of MKV Default Track (src/mkv-tracks.js) in Node, checked by readers that are not the engine:
//   - made-up files written by tests/mkv-build.mjs (CRC-32 elements, 8-byte size fields, a Void after the track header,
//     the track header after the clusters, a live recording's Cluster of unknown size, LanguageBCP47, Void inside entries,
//     no room at all, a WebM) and files to refuse;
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
import { mkv, trackEntry, master, E, voidOf, str, uint, elem, idOf, cat } from './mkv-build.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(SITE, 'src/mkv-tracks.js');
const CHECK = path.join(SITE, 'research/mkv-default-track/check.py');
const MAKE = path.join(SITE, 'research/mkv-default-track/make_samples.sh');
const argv = process.argv.slice(2), csvAt = argv.includes('--csv') ? argv[argv.indexOf('--csv') + 1] : null;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mkv-test-'));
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
};
// changes that must be refused, with the code
export const REFUSE_CHANGES = {
  H_pair: { code: 'pair', make: (ts) => { const t = ts.find((x) => x.bcp47 !== null); return t ? new Map([[t.number, { language: 'fre' }]]) : null; } },
  I_language: { code: 'language', make: (ts) => new Map([[ts[0].number, { language: 'English' }]]) },
  J_bcp47: { code: 'bcp47', make: (ts) => new Map([[ts[0].number, { language: 'eng', bcp47: 'en_US' }]]) },
  K_control: { code: 'name', make: (ts) => new Map([[ts[0].number, { name: 'a\u0007b' }]]) },
  L_title: { code: 'title', make: () => ({ edits: new Map(), title: 'line one\nline two' }) },
};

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
const apply = (src, plan) => { const out = Uint8Array.from(src); for (const x of plan.patches) out.set(x.bytes, x.pos); return out; };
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
function py(files) {
  if (!files.length) return {};
  const r = spawnSync('python3', ['-I', CHECK, ...files], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error('check.py: ' + r.stderr);
  const o = {};
  r.stdout.trim().split('\n').forEach((l, i) => { o[files[i]] = JSON.parse(l); });
  return o;
}
// what check.py must read in the copy: what it read in the original, with the change
function pyExpected(orig, edits) {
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
      const row = { sample: name, scenario: s, outcome: r.outcome, mode: r.plan ? [r.plan.mode, r.plan.titleMode].filter(Boolean).join('+') : '', patches: r.plan ? r.plan.patches.length : '', written: r.plan ? r.plan.written : '', changed: r.changed ?? '', have: r.model ? r.model.room.have : '', spare: r.model ? r.model.room.spare : '', read: r.model ? r.model.bytesRead : '', probe: '', packets: '', py: '' };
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
        const row2 = { sample: name, scenario: 'D_all+A_flags', outcome: r2.outcome, mode: r2.plan ? r2.plan.mode : '', patches: r2.plan ? r2.plan.patches.length : '', written: r2.plan ? r2.plan.written : '', changed: r2.changed ?? '', have: r2.model ? r2.model.room.have : '', spare: r2.model ? r2.model.room.spare : '', read: r2.model ? r2.model.bytesRead : '', probe: '', packets: '', py: '' };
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
    rows.push({ sample: b.name, scenario: 'read', outcome: r.outcome === `refused:${b.code}` && sha(b.bytes) === before ? r.outcome : `wrong:${r.outcome}, not refused:${b.code}`, mode: '', patches: '', written: '', changed: '', have: '', spare: '', read: '', probe: '', packets: '', py: '' });
  }
  void origPy;
  fs.rmSync(dir, { recursive: true, force: true });
  return rows;
}

// ---------- the engine broken on purpose ----------
// [name, text in src/mkv-tracks.js, its replacement]: each must change an outcome of the made-up files or come out wrong
export const MUTATIONS = [
  ['TrackEntry CRC-32 of other bytes', 'if (hadCrc) data = cat([crcEl(data), data]);\n  return must(', 'if (hadCrc) data = cat([crcEl(data.subarray(1)), data]);\n  return must('],
  ['writes one byte later', 'patches.push({ pos: start + i, bytes: next.slice(i, j),', 'patches.push({ pos: start + i + 1, bytes: next.slice(i, j),'],
  ['FlagDefault taken as 0 when not written', "flagDefault: 1, flagForced: 0, language: 'eng'", "flagDefault: 0, flagForced: 0, language: 'eng'"],
  ['language written in capitals', "want.set(ID.Language, enc.encode(edit.language));", "want.set(ID.Language, enc.encode(edit.language.toUpperCase()));"],
  ['no LanguageBCP47 pair rule', "if (t.bcp47 !== null && ('language' in e) !== ('bcp47' in e)) throw new MkvError('pair'", "if (false) throw new MkvError('pair'"],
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
  ['old bytes left after a shorter element', 'const out = new Uint8Array(Math.min(have, Math.max(used, old)));', 'const out = new Uint8Array(used);'],
];
const signature = (rows) => rows.map((r) => `${r.sample} ${r.scenario} ${r.outcome.startsWith('wrong') ? 'wrong' : r.outcome}`).join('\n');

// ---------- run ----------
async function main() {
  const M = await import(pathToFileURL(ENGINE).href);
  const made = madeUp(), bad = badFiles();
  const rows = [...await runAll(M, made, { bad }), ...await edgeRows(M)];
  let ffRows = [];
  if (FF) {
    const dir = fs.mkdtempSync(path.join(TMP, 'ff-'));
    execFileSync('bash', [MAKE, dir], { stdio: 'ignore' });
    const files = {};
    for (const f of fs.readdirSync(path.join(dir, 'in')).sort()) files[f.replace(/\.[^.]+$/, '')] = new Uint8Array(fs.readFileSync(path.join(dir, 'in', f)));
    const mp4 = files['x01-mp4']; delete files['x01-mp4'];
    ffRows = await runAll(M, files, { ff: true, bad: mp4 ? [{ name: 'x01-mp4', bytes: mp4, code: 'not-mkv' }] : [] });
  } else console.log('note: ffmpeg or ffprobe not found: the ffprobe and packet hash checks of the ffmpeg files were skipped (the made-up files and check.py ran)');
  const all = [...rows, ...ffRows];
  const wrong = all.filter((r) => r.outcome.startsWith('wrong'));
  for (const r of wrong) console.log(`WRONG ${r.sample} ${r.scenario}: ${r.outcome.slice(6, 400)}`);
  const n = (f) => all.filter(f).length;
  const tally = `${all.length} cases: ${n((r) => r.outcome === 'ok')} changed and read back as expected, ${n((r) => r.outcome.startsWith('refused'))} refused (${[...new Set(all.filter((r) => r.outcome.startsWith('refused')).map((r) => r.outcome.slice(8)))].join(', ')}), ${wrong.length} silently wrong`;
  if (csvAt) {
    const cols = ['sample', 'scenario', 'outcome', 'mode', 'patches', 'written', 'changed', 'have', 'spare', 'read', 'probe', 'packets', 'py'];
    const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    fs.writeFileSync(csvAt, `# engine=src/mkv-tracks.js node=${process.version} ffmpeg=${FF ? execFileSync('ffmpeg', ['-version']).toString().split('\n')[0] : 'none'} date=${new Date().toISOString().slice(0, 10)}\n` + [cols.join(','), ...all.map((r) => cols.map((c) => q(r[c])).join(','))].join('\n') + '\n');
  }
  let mut = '';
  if (!argv.includes('--no-mutations')) {
    const src = fs.readFileSync(ENGINE, 'utf8'), base = signature(rows), missed = [];
    for (const [k, [name, from, to]] of MUTATIONS.entries()) {
      if (!src.includes(from)) { missed.push(`${name}: its text is no longer in src/mkv-tracks.js`); continue; }
      const f = path.join(TMP, `mut-${k}.mjs`);
      fs.writeFileSync(f, src.replace(from, to));
      let r;
      try { const M2 = await import(pathToFileURL(f).href); r = [...await runAll(M2, made, { bad }), ...await edgeRows(M2)]; } catch (e) { continue; } // (a copy that throws is caught)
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
