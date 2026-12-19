#!/usr/bin/env node
// The MKV head engine (research/mkv-head/engine/mkv-head.js) in Node, checked by readers that are not the engine. No page uses it yet.
//   files: made by tests/mkv-head-build.mjs from the RFCs (Cluster Position / PrevSize / CRC-32, Cues before and after the
//     Clusters with CueRelativePosition and CueCodecState, a second SeekHead, Chapters after the Clusters, Attachments and
//     Tags after them, a Segment and Clusters of unknown size, nested / hidden / several languages / two editions, an
//     ordered edition, a linked chapter) and, with ffmpeg installed, by research/mkv-head/make_samples.sh (14 files)
//   changes (OPS below, the same change written twice: once with the engine's edit functions, once on the JSON of
//     research/mkv-head/check.py, so the expected chapters do not come from the engine): rename shorter / same length /
//     longer / every chapter, language, add one / 50 / nested, remove one / a chapter with nested ones / all, shift, a
//     track name, chapters into a file with none; each written 'auto' (slot, repack, copy: the first that works) and
//     'copy'
//   every written file: (1) read again by the engine: the chapters and track names asked for; (2) checkPositions: every
//     position value points at its element; (3) check.py: no CRC-32, SeekPosition, Cue or Cluster Position/PrevSize
//     fault, no element left out of the SeekHead that was in it before; (4) check.py's chapters = the expected JSON;
//     (5) check.py's SHA-256 of every SimpleBlock/BlockGroup and their count = the original's; (6) track names;
//     (7) in place: same length, every changed byte inside the planned writes; copy: the planned size; (8) a renamed
//     chapter's old name is one fewer time in the file; with ffmpeg: (9) ffprobe's chapters, (10) every packet's stream,
//     pts, dts, duration, size, flags and SHA-256 = the original's, (11) the first packet after seeking to 4 times = the
//     original's, (12) ffmpeg decodes it with no more error lines than the original
//   refusals (ordered edition, linked chapter, negative times, nested start), broken and hostile files (cut, a byte
//     changed, deep nesting, chapter counts, limits, Stop), random edit sequences, time on 10,000 vs 30,000 chapters (CPU
//     time), and a made-up file of 6 GiB served by a reader that holds only its element headers (positions over 2^32)
//   then the engine broken on purpose (MUTATIONS): each broken copy must fail a check
// Usage: node tests/mkv-head.mjs [--csv <dir>] [--no-mutations] [--core] [--engine <file>] [--fuzz <n>] [--samples <dir>]
//   (--samples: the ffmpeg files already made, so each broken copy of the engine does not make them again)
import './tmp-root.cjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as B from './mkv-head-build.mjs';
import { linear } from './timing.mjs';
import { cat, u8, idOf, sizeOf, elem, uint, str, master, voidOf } from './mkv-build.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const ENGINE = arg('--engine') || path.join(SITE, 'research/mkv-head/engine/mkv-head.js');
const CORE = argv.includes('--core'), CSV = arg('--csv'), FUZZ = +(arg('--fuzz') || (CORE ? 40 : 300));
const CHECK = path.join(SITE, 'research/mkv-head/check.py'), MAKE = path.join(SITE, 'research/mkv-head/make_samples.sh');
const H = await import(pathToFileURL(ENGINE).href);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mkv-head-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const has = (cmd) => { try { return spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
const PY = (() => { for (const p of ['/usr/local/bin/python3', '/usr/bin/python3', 'python3']) if (spawnSync(p, ['-c', 'import zlib'], { stdio: 'ignore' }).status === 0) return p; return null; })();
const FF = !CORE && has('ffmpeg') && has('ffprobe');
if (!PY) { console.error('python3 is needed (research/mkv-head/check.py)'); process.exit(2); }

let failures = 0, checks = 0;
const rows = [], fails = [];
const ok = (cond, name, detail = '') => { checks++; if (!cond) { failures++; fails.push(`${name}${detail ? ': ' + detail : ''}`); } return cond; };
const pyCheck = (files) => {
  const out = [];
  for (let i = 0; i < files.length; i += 40) {
    const r = spawnSync(PY, ['-I', CHECK, ...files.slice(i, i + 40)], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error('check.py: ' + r.stderr);
    out.push(...r.stdout.trim().split('\n').map((l) => JSON.parse(l)));
  }
  return out;
};
const blobOf = (p) => fs.openAsBlob(p);
const bytesOfBlob = async (b) => new Uint8Array(await b.arrayBuffer());
const occurrences = (hay, needle) => { let n = 0; outer: for (let i = 0; i + needle.length <= hay.length; i++) { for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer; n++; } return n; };
const enc = new TextEncoder();

// ---------- the files ----------
const EDS = [{ uid: 501, default: 1, chapters: [
  { uid: 1001, start: 0, end: 2e9, names: [{ name: 'Opening scene', langs: ['eng'] }, { name: '시작하는 장면', langs: ['kor'], bcp47: ['ko'] }], chapters: [
    { uid: 1002, start: 5e8, end: 1e9, names: [{ name: 'inner part' }], hidden: 1 }, { uid: 1004, start: 1e9, end: 1.5e9, names: [{ name: 'second inner' }], chapters: [{ uid: 1005, start: 1.2e9, names: [{ name: 'deepest' }] }] }] },
  { uid: 1003, start: 2e9, names: [{ name: 'No end here 🎬' }] },
  { uid: 1006, start: 3e9, end: 4e9, hidden: 1, names: [{ name: 'Hidden one', langs: ['eng'] }] }] },
{ uid: 502, chapters: [{ uid: 2001, start: 0, end: 3e9, names: [{ name: 'Second edition' }] }] }];
const manyEds = (n, nameOf = (i) => `Chapter ${i + 1}`) => [{ uid: 9, chapters: Array.from({ length: n }, (_, i) => ({ uid: 100000 + i, start: i * 1e8, end: (i + 1) * 1e8, names: [{ name: nameOf(i), langs: ['eng'] }] })) }];
const BUILT = {
  b01: { chapters: EDS, cues: 'back', position: true, prevSize: true, clusterCrc: true, crc: true, relative: true, codecState: true, seekVoid: 40, subtitles: true, trackName: 'PCM' },
  b02: { chapters: EDS, cues: 'front', position: true, prevSize: true, seek2: true, attachAt: 'tail', tagsAt: 'tail', chaptersAt: 'after', relative: true },
  b03: { chapters: EDS, unknown: true, position: true, subtitles: true },
  b04: { chapters: EDS, noSeek: true, chaptersAt: 'after', cues: 'back' },
  b05: { chapters: EDS, cues: 'front', position: true, clusterCrc: true, codecState: true, relative: true, crc: true, positionLen: 3, attachAt: 'head', tagsAt: 'head' },
  b06: { chapters: EDS, chaptersCrc: true, chaptersVoid: 400, cues: 'back', crc: true },
  b07: { chapters: null, seekVoid: 300, cues: 'back' },
  b08: { chapters: null, cues: 'front', position: true },
  b09: { chapters: EDS, docType: 'webm', cues: 'back' },
  b10: { chapters: [{ uid: 601, ordered: 1, chapters: [{ uid: 3001, start: 0, end: 2e9, names: [{ name: 'Ordered one' }] }, { uid: 3002, start: 2e9, end: 4e9, names: [{ name: 'Ordered two' }] }] }, { uid: 602, default: 1, chapters: [{ uid: 3003, start: 0, end: 1e9, linked: true, names: [{ name: 'Linked' }] }, { uid: 3004, start: 1e9, names: [{ name: 'Plain' }] }] }], cues: 'back', seekVoid: 30 },
  b11: { chapters: manyEds(2000), cues: 'back', clusters: 3 },
  b12: { chapters: [{ uid: 7, chapters: [{ uid: 4001, start: 0, stringUid: 'abc-1', names: [{ name: 'BCP only', bcp47: ['pt-BR'] }, { name: 'País', langs: ['por'], country: 'br' }] }, { uid: 4002, start: 1e9, names: [{ langs: ['eng'] }] }] }], cues: 'back', tagsAt: 'tail' },
  b13: { chapters: EDS, cues: 'back', unknownSeg: true, position: true, prevSize: true, seek2: true, clusterCrc: true },
};
const files = [];
for (const [name, o] of Object.entries(BUILT)) {
  const p = path.join(TMP, name + '.mkv');
  fs.writeFileSync(p, B.buildFile(o).bytes);
  files.push({ name, path: p, built: true });
}
let ffVersion = '';
const SAMPLES = arg('--samples');
if (SAMPLES || has('ffmpeg')) {
  const dir = SAMPLES || path.join(TMP, 'ff');
  if (!SAMPLES) {
    const r = spawnSync('bash', [MAKE, dir], { encoding: 'utf8' });
    ok(r.status === 0 && !/FAIL/.test(r.stdout), 'make_samples.sh', r.stdout.split('\n').filter((l) => /FAIL/.test(l)).join(', '));
  }
  ffVersion = fs.readFileSync(path.join(dir, 'ffmpeg.txt'), 'utf8').trim();
  for (const f of fs.readdirSync(dir).filter((x) => /\.(mkv|mka|webm)$/.test(x)).sort()) {
    if (CORE && !/h01|h05|h06|h07|h12/.test(f)) continue;
    files.push({ name: f.replace(/\..*$/, ''), path: path.join(dir, f), built: false });
  }
}

// ---------- the changes, each as engine edits and as the same change on check.py's JSON ----------
const LONG = '감독판 해설 — Director commentary with a much longer chapter title 🎬🎞️ (2026)';
const clone = (x) => JSON.parse(JSON.stringify(x));
const nodeAt = (json, p) => { let list = json[p[0]].chapters, a = null; for (let i = 1; i < p.length; i++) { a = list[p[i]]; list = a.chapters; } return a; };
const listAt = (json, p) => (p.length === 1 ? json[p[0]].chapters : nodeAt(json, p).chapters);
function applyJson(json, op) {
  if (op.op === 'clear') return null;
  json = json ? clone(json) : [];
  if (op.op === 'rename') { const a = nodeAt(json, op.path); if (op.display === a.names.length) a.names.push({ name: op.name, languages: [], bcp47: [], other: [] }); else a.names[op.display].name = op.name; }
  if (op.op === 'lang') { const d = nodeAt(json, op.path).names[op.display]; d.languages = [op.language]; if (op.bcp47 !== undefined) d.bcp47 = op.bcp47 === null ? [] : [op.bcp47]; }
  if (op.op === 'times') { const a = nodeAt(json, op.path); a.start = op.start; if (op.end !== undefined) a.end = op.end; }
  if (op.op === 'remove') { const p = op.path; listAt(json, p.slice(0, -1)).splice(p[p.length - 1], 1); }
  if (op.op === 'add') {
    if (op.edition === json.length) json.push({ uid: '*', default: 0, ordered: 0, chapters: [] });
    const list = op.parent ? nodeAt(json, op.parent).chapters : json[op.edition].chapters;
    const c = { uid: '*', start: op.c.start, end: op.c.end ?? null, hidden: 0, names: op.c.name === undefined && op.c.language === undefined ? [] : [{ name: op.c.name ?? null, languages: op.c.language ? [op.c.language] : [], bcp47: [], other: [] }], chapters: [], other: [] };
    list.splice(op.at === undefined ? list.length : op.at, 0, c);
  }
  if (op.op === 'shift') { const mv = (l) => { for (const a of l) { a.start += op.delta; if (a.end !== null) a.end += op.delta; mv(a.chapters); } }; json.forEach((e, i) => { if (op.edition === null || op.edition === i) mv(e.chapters); }); }
  json = json.filter((e) => e.chapters.length);
  return json.length ? json : null;
}
function applyTree(tree, op) {
  if (op.op === 'clear') return null;
  tree = tree || H.newTree();
  if (op.op === 'rename') return H.setName(tree, op.path, op.name, op.display);
  if (op.op === 'lang') return H.setLanguage(tree, op.path, op.display, op.language, op.bcp47);
  if (op.op === 'times') return H.setTimes(tree, op.path, op.start, op.end);
  if (op.op === 'remove') return H.removeChapter(tree, op.path);
  if (op.op === 'add') return H.addChapter(tree, op.edition, op.c, { parent: op.parent, at: op.at });
  if (op.op === 'shift') return H.shiftChapters(tree, op.delta, { edition: op.edition });
  throw new Error(op.op);
}
// the same JSON (wildcard uid '*' matches any)
function sameJson(want, got) {
  if (want === '*' && typeof got === 'string') return true;
  if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((x, i) => sameJson(x, got[i]));
  if (want && typeof want === 'object') return got && typeof got === 'object' && Object.keys(want).length === Object.keys(got).length && Object.keys(want).every((k) => sameJson(want[k], got[k]));
  return want === got;
}
const top = (json) => (json ? json[0].chapters : []);
const SCENARIOS = {
  R_short: (j) => j && [{ op: 'rename', path: [0, 0], display: 0, name: 'x' }],
  R_same: (j) => j && top(j)[0].names[0]?.name && [{ op: 'rename', path: [0, 0], display: 0, name: 'y'.repeat(enc.encode(top(j)[0].names[0].name).length) }],
  R_long: (j) => j && [{ op: 'rename', path: [0, 0], display: 0, name: LONG }],
  R_tail: (j) => j && (() => { const e = j.length - 1, l = j[e].chapters, i = l.length - 1; return l[i].names.length && !l[i].other.includes('0x6e67') && [{ op: 'rename', path: [e, i], display: 0, name: 'z' }]; })(),
  R_every: (j) => j && top(j).slice(0, 300).map((a, i) => ({ op: 'rename', path: [0, i], display: 0, name: `${i + 1}. 긴 이름 🎬 chapter number ${i + 1}` })),
  G_lang: (j) => j && top(j)[0].names[0] && [{ op: 'lang', path: [0, 0], display: 0, language: 'kor', ...(top(j)[0].names[0].bcp47.length ? { bcp47: 'ko' } : {}) }],
  A_end: (j) => (!j || !j[0].ordered) && [{ op: 'add', edition: 0, parent: null, c: { start: (j ? Math.max(...top(j).map((a) => a.start)) : 0) + 1e8, end: (j ? Math.max(...top(j).map((a) => a.start)) : 0) + 9e8, name: 'Added at the end', language: 'eng' } }],
  A_50: (j) => (!j || !j[0].ordered) && Array.from({ length: 50 }, (_, i) => ({ op: 'add', edition: 0, parent: null, c: { start: (j ? Math.max(...top(j).map((a) => a.start)) : 0) + (i + 1) * 1e6, name: `More ${i + 1}` } })),
  A_nested: (j) => j && !j[0].ordered && [{ op: 'add', edition: 0, parent: [0, 0], c: { start: top(j)[0].start + 1e8, name: '안쪽 챕터', language: 'kor' } }],
  D_last: (j) => j && !j[0].ordered && [{ op: 'remove', path: [0, top(j).length - 1] }],
  D_kids: (j) => j && !j[0].ordered && top(j)[0].chapters.length && [{ op: 'remove', path: [0, 0] }],
  D_all: (j) => j && [{ op: 'clear' }],
  S_plus: (j) => j && !j[0].ordered && [{ op: 'shift', delta: 1.5e9, edition: 0 }],
  T_name: () => 'tracks',
};
// expected refusals: [file, ops (on the engine's tree), MkvError code, info.what]
const REFUSE = [
  ['b10', [{ op: 'times', path: [0, 0], start: 1 }], 'chapter', 'ordered'],
  ['b10', [{ op: 'remove', path: [0, 1] }], 'chapter', 'ordered'],
  ['b10', [{ op: 'rename', path: [1, 0], display: 0, name: 'x' }], 'chapter', 'linked'],
  ['b01', [{ op: 'shift', delta: -1e9, edition: 0 }], 'chapter', 'start'],
  ['b01', [{ op: 'add', edition: 0, parent: [0, 0], c: { start: 0 + 0, name: 'before parent' } }, { op: 'times', path: [0, 0], start: 5e7 }], 'chapter', 'nested-start'],
  ['b01', [{ op: 'times', path: [0, 1], start: 2e9, end: 1e9 }], 'chapter', 'end'],
  ['b01', [{ op: 'rename', path: [0, 0], display: 0, name: 'bad\nline' }], 'chapter', 'name'],
  ['b01', [{ op: 'lang', path: [0, 0], display: 0, language: 'Korean' }], 'chapter', 'language'],
];

// ---------- one written file ----------
async function writeOut(f, m, change, mode, label) {
  const blob = await blobOf(f.path);
  const p = await H.plan(m, change, { mode });
  const out = H.planBlob(blob, p);
  const bytes = await bytesOfBlob(out);
  const op = path.join(TMP, 'out', `${f.name}.${label}.${mode}.mkv`);
  fs.mkdirSync(path.dirname(op), { recursive: true });
  fs.writeFileSync(op, bytes);
  return { p, bytes, op };
}
const ffprobe = (args) => spawnSync('ffprobe', ['-v', 'error', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
const packets = (file) => ffprobe(['-show_packets', '-show_data_hash', 'sha256', '-show_entries', 'packet=stream_index,pts,dts,duration,size,flags,data_hash', '-of', 'csv', file]).stdout;
const seeks = (file, times) => ffprobe(['-read_intervals', times.map((t) => `${t}%+#1`).join(','), '-show_packets', '-show_data_hash', 'sha256', '-show_entries', 'packet=stream_index,pts,size,data_hash', '-of', 'csv', file]).stdout;
const decodeErrors = (file) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' }).stderr.split('\n').filter(Boolean).length;
const ffChapters = (file) => JSON.parse(ffprobe(['-show_chapters', '-of', 'json', file]).stdout || '{}').chapters || [];
const duration = (file) => +ffprobe(['-show_entries', 'format=duration', '-of', 'csv=p=0', file]).stdout.trim() || 1;

const results = [];
const origInfo = new Map();
for (const f of files) {
  const orig = fs.readFileSync(f.path), origSha = sha(orig);
  const [py0] = pyCheck([f.path]);
  ok(!py0.error && !py0.crc_bad.length && !py0.seek_bad.length && !py0.cue_bad.length && !py0.cluster_bad.length, `${f.name}: check.py on the original`, JSON.stringify([py0.error, py0.crc_bad, py0.seek_bad, py0.cue_bad, py0.cluster_bad]));
  const m = await H.readHead(await blobOf(f.path));
  // the engine's reading of the original = check.py's (chapters and track names)
  // (the IDs of the children the engine keeps as bytes: read here from their first bytes)
  const idsOf = (list) => list.map((b) => { const n = b[0] >= 0x80 ? 1 : b[0] >= 0x40 ? 2 : b[0] >= 0x20 ? 3 : 4; return '0x' + [...b.subarray(0, n)].reduce((a, x) => a * 256 + x, 0).toString(16); });
  const engineJson = m.chapters ? m.chapters.editions.filter((e) => e.atoms.length).map(function e2j(e) { const a = (x) => ({ uid: String(x.uid), start: x.start, end: x.end, hidden: x.hidden, names: x.displays.map((d) => ({ name: d.name, languages: d.languages, bcp47: d.bcp47, other: idsOf(d._kids) })), chapters: x.atoms.map(a), other: idsOf(x._kids) }); return { uid: e.uid === null ? null : String(e.uid), default: e.isDefault, ordered: e.ordered, chapters: e.atoms.map(a) }; }) : null;
  ok(sameJson(py0.chapters && py0.chapters.length ? py0.chapters : null, engineJson), `${f.name}: the engine reads the chapters check.py reads`);
  ok(sameJson(py0.tracks.map((t) => t.name), m.tracks.map((t) => t.name)), `${f.name}: track names as check.py reads them`);
  if (f.built && BUILT[f.name].chapters) ok(sameJson(B.expectOf(BUILT[f.name].chapters), py0.chapters), `${f.name}: check.py reads the chapters the file was built with`);
  const ff0 = FF ? { packets: packets(f.path), dur: duration(f.path), errors: decodeErrors(f.path) } : null;
  if (ff0) ff0.none = ffChapters(f.path).length === 0 && !!(py0.chapters && py0.chapters.length);
  if (ff0) ff0.times = [0.35, 1.25, 2.6, Math.max(0.1, ff0.dur * 0.8)].map((x) => +x.toFixed(2)), ff0.seeks = seeks(f.path, ff0.times);
  origInfo.set(f.name, { py0, m });
  const jobs = [];
  for (const [sc, make] of Object.entries(SCENARIOS)) {
    if (CORE && !['R_short', 'R_long', 'R_tail', 'A_end', 'D_last', 'D_kids', 'D_all', 'S_plus', 'T_name', 'R_every'].includes(sc)) continue;
    const ops = make(py0.chapters && py0.chapters.length ? py0.chapters : null);
    if (!ops || (Array.isArray(ops) && !ops.length)) continue;
    let change, wantJson, wantNames = py0.tracks.map((t) => t.name);
    if (ops === 'tracks') {
      if (!m.tracks.length) continue;
      change = { trackNames: new Map([[m.tracks[0].number, 'Commentary 감독 해설 — a long track name for the first track 🎧']]) };
      wantNames = [...wantNames]; wantNames[0] = 'Commentary 감독 해설 — a long track name for the first track 🎧';
      wantJson = py0.chapters && py0.chapters.length ? py0.chapters : null;
    } else {
      let tree = m.chapters, json = py0.chapters && py0.chapters.length ? py0.chapters : null;
      for (const o of ops) { tree = applyTree(tree, o); json = applyJson(json, o); }
      change = { chapters: tree }; wantJson = json;
    }
    for (const mode of ['auto', 'copy']) {
      const label = sc;
      let w;
      try { w = await writeOut(f, m, change, mode, label); } catch (e) {
        ok(false, `${f.name} ${sc} ${mode}: written`, `${e.code || e.message} ${JSON.stringify(e.info || {})}`);
        results.push({ file: f.name, scenario: sc, mode, kind: 'error', code: e.code || e.message });
        continue;
      }
      jobs.push({ sc, mode, w, wantJson, wantNames, ops, change });
    }
    // in place only, when auto had to copy: refused with the sizes
    const last = jobs[jobs.length - 2];
    if (last && last.sc === sc && last.w.p.kind === 'copy') {
      try { await H.plan(m, change, { mode: 'in-place' }); ok(false, `${f.name} ${sc}: in-place refused when auto copies`); } catch (e) { ok(e.code === 'room' && e.info.need > 0 && e.info.have >= 0, `${f.name} ${sc}: in-place refused with the sizes`, e.code); }
    }
  }
  // the checks
  const pys = pyCheck(jobs.map((j) => j.w.op));
  for (let k = 0; k < jobs.length; k++) {
    const { sc, mode, w, wantJson, wantNames, ops, change } = jobs[k], py = pys[k], tag = `${f.name} ${sc} ${mode} (${w.p.kind})`;
    const before = failures;
    const m2 = await H.readHead(await blobOf(w.op));
    if (change.chapters !== undefined) ok(H.sameChapters(change.chapters, m2.chapters).length === 0, `${tag}: (1) read again by the engine`, JSON.stringify(H.sameChapters(change.chapters, m2.chapters).slice(0, 2)));
    ok(sameJson(wantNames, m2.tracks.map((t) => t.name)), `${tag}: (1) track names read again`);
    const bad = await H.checkPositions(await blobOf(w.op), { deep: true });
    ok(bad.length === 0, `${tag}: (2) checkPositions`, JSON.stringify(bad.slice(0, 2)));
    ok(!py.error && !py.crc_bad.length && !py.seek_bad.length && !py.cue_bad.length && !py.cluster_bad.length, `${tag}: (3) check.py structure`, JSON.stringify([py.error, py.crc_bad, py.seek_bad, py.cue_bad, py.cluster_bad]).slice(0, 300));
    ok(py.cues_checked === py0.cues_checked && py.clusters === py0.clusters, `${tag}: (3) the same Cues and Clusters`, `${py.cues_checked}/${py0.cues_checked} ${py.clusters}/${py0.clusters}`);
    ok(py.unlisted.every((x) => py0.unlisted.includes(x)), `${tag}: (3) no element left out of the SeekHead`, `${py.unlisted} vs ${py0.unlisted}`);
    ok(sameJson(wantJson, py.chapters && py.chapters.length ? py.chapters : null), `${tag}: (4) check.py chapters = expected`, JSON.stringify(py.chapters).slice(0, 200));
    ok(py.blocks === py0.blocks && py.blocks_sha256 === py0.blocks_sha256, `${tag}: (5) every block the same`);
    ok(sameJson(wantNames, py.tracks.map((t) => t.name)), `${tag}: (6) track names (check.py)`);
    if (w.p.kind === 'copy') ok(w.bytes.length === w.p.size, `${tag}: (7) planned size`);
    else {
      let inside = w.bytes.length === orig.length;
      const covered = new Uint8Array(orig.length);
      for (const x of w.p.patches) covered.fill(1, x.pos, x.pos + x.bytes.length);
      for (let i = 0; inside && i < orig.length; i++) if (orig[i] !== w.bytes[i] && !covered[i]) inside = false;
      ok(inside, `${tag}: (7) same length, changes only inside the planned writes`);
    }
    // a renamed or removed chapter's (first) name: once fewer in the file, nothing of it left in a Void
    if (ops !== 'tracks' && ops.length === 1 && (ops[0].op === 'rename' || ops[0].op === 'remove')) {
      const oldName = nodeAt(py0.chapters, ops[0].path).names[0]?.name, nb = enc.encode(oldName || '');
      if (nb.length >= 6 && !(ops[0].name || '').includes(oldName)) ok(occurrences(w.bytes, nb) === occurrences(orig, nb) - 1, `${tag}: (8) the old name is gone`, `${occurrences(w.bytes, nb)} vs ${occurrences(orig, nb)}`);
    }
    if (ff0) {
      const fc = ffChapters(w.op), want = wantJson ? wantJson : [];
      // ffprobe gives the top-level chapters of the first edition (EditionFlagDefault aside), hidden ones too, with the
      // last name of each, the start, and the end (the next start or the duration when there is none). A file where it
      // finds none to begin with (no SeekHead, Chapters after the Clusters) must give none after
      const tl = ff0.none ? [] : want[0] ? want[0].chapters : [];
      const tagged = f.built && BUILT[f.name].tagsAt ? { 1001: 'tagged chapter' } : {}; // (the TITLE tag tests/mkv-head-build.mjs gives chapter 1001)
      const titleOf = (c) => { const t = c.tags || {}; return t.title ?? t.TITLE ?? null; };
      const fcOk = fc.length === tl.length && tl.every((a, i) => (a.uid === '*' || String(fc[i].id) === a.uid || BigInt.asIntN(64, BigInt(a.uid)).toString() === String(fc[i].id)) && fc[i].start === a.start && (a.end === null || fc[i].end === a.end) && titleOf(fc[i]) === (tagged[a.uid] ?? (a.names.length ? a.names[a.names.length - 1].name : null)));
      ok(fcOk, `${tag}: (9) ffprobe chapters`, JSON.stringify(fc.slice(0, 2)).slice(0, 200) + ' want ' + JSON.stringify(tl.slice(0, 2)).slice(0, 200));
      ok(packets(w.op) === ff0.packets, `${tag}: (10) every packet the same`);
      ok(seeks(w.op, ff0.times) === ff0.seeks, `${tag}: (11) the first packet after seeking`);
      ok(decodeErrors(w.op) <= ff0.errors, `${tag}: (12) no new decoding errors`);
    }
    results.push({ file: f.name, scenario: sc, mode, kind: w.p.kind, written: w.p.written, size_change: w.bytes.length - orig.length, bytes_read: m.bytesRead, checks_failed: failures - before });
  }
  ok(sha(fs.readFileSync(f.path)) === origSha, `${f.name}: the original is not changed`);
}

// ---------- refusals ----------
for (const [name, ops, code, what] of REFUSE) {
  const f = files.find((x) => x.name === name), m = await H.readHead(await blobOf(f.path)), before = sha(fs.readFileSync(f.path));
  let got = null;
  try { let t = m.chapters; for (const o of ops) t = applyTree(t, o); await H.plan(m, { chapters: t }); } catch (e) { got = e; }
  ok(got && got.code === code && got.info.what === what, `refused ${name} ${ops.map((o) => o.op).join('+')}: ${code}/${what}`, got ? `${got.code}/${got.info && got.info.what}` : 'not refused');
  ok(sha(fs.readFileSync(f.path)) === before, `refused ${name}: the original is not changed`);
}
// renaming in an ordered edition and an unlinked chapter next to a linked one are allowed
{
  const f = files.find((x) => x.name === 'b10'), m = await H.readHead(await blobOf(f.path));
  for (const ops of [[{ op: 'rename', path: [0, 0], display: 0, name: 'Renamed ordered' }], [{ op: 'rename', path: [1, 1], display: 0, name: 'Renamed plain' }]]) {
    let t = m.chapters; for (const o of ops) t = applyTree(t, o);
    const p = await H.plan(m, { chapters: t }), m2 = await H.readHead(H.planBlob(await blobOf(f.path), p));
    ok(H.sameChapters(t, m2.chapters).length === 0, `b10 ${ops[0].path}: allowed and written`);
  }
}

// a whole Tracks element given (as src/mkv-tracks.js builds one): written in place of the old one, by the same ways
{
  const pa = path.join(TMP, 'tracks-a.mkv'), pb = path.join(TMP, 'tracks-b.mkv');
  const longName = 'A much longer track name than the file has room for 🎧 트랙';
  fs.writeFileSync(pa, B.buildFile({ chapters: EDS, cues: 'back', trackName: 'PCM', crc: true }).bytes);
  fs.writeFileSync(pb, B.buildFile({ chapters: EDS, cues: 'back', trackName: longName, crc: true }).bytes);
  const ma = await H.readHead(await blobOf(pa)), mb = await H.readHead(await blobOf(pb));
  for (const mode of ['auto', 'copy']) {
    const p = await H.plan(ma, { tracksElement: mb._.tracksBytes }, { mode }), out = H.planBlob(await blobOf(pa), p);
    const po = path.join(TMP, `tracks-out-${mode}.mkv`); fs.writeFileSync(po, await bytesOfBlob(out));
    const m2 = await H.readHead(await blobOf(po)), [py] = pyCheck([po]), [py0] = pyCheck([pa]);
    ok(m2.tracks[0].name === longName && py.tracks[0].name === longName && !py.crc_bad.length && !py.seek_bad.length && !py.cue_bad.length && py.blocks_sha256 === py0.blocks_sha256 && (await H.checkPositions(await blobOf(po))).length === 0, `tracksElement ${mode} (${p.kind}): the new Tracks written, all else in place`);
  }
  let e = null; try { await H.plan(ma, { tracksElement: Uint8Array.from([0x16, 0x54, 0xAE, 0x6B, 0x85, 1, 2]) }); } catch (x) { e = x; }
  ok(e && e.code === 'structure', 'tracksElement that is not one whole Tracks element refused', e && e.code);
}

// ---------- what is not changed keeps its bytes ----------
// names that are not UTF-8, start with a byte order mark, hold a NUL or end in NUL padding; a time in 8 bytes, a Void and
// an unknown child (ChapProcess) inside a chapter; an edition with no chapter. Every edit must leave the bytes of every
// name, chapter and edition it does not change as they are.
const ODD = (() => {
  const raw = (id, bytes) => elem(id, Uint8Array.from(bytes));
  const disp = (nameBytes, lang) => master(B.X.ChapterDisplay, [raw(B.X.ChapString, nameBytes), str(B.X.ChapLanguage, lang)]);
  const a1 = master(B.X.ChapterAtom, [uint(B.X.ChapterUID, 1001), uint(B.X.ChapterTimeStart, 0, 8), uint(B.X.ChapterTimeEnd, 1e9), voidOf(5),
    master(0x6944, [uint(0x6955, 0)]), disp([0x63, 0x61, 0x66, 0xE9], 'fra'), disp([...enc.encode('Name')], 'eng')]);
  const nested = master(B.X.ChapterAtom, [uint(B.X.ChapterUID, 1003), uint(B.X.ChapterTimeStart, 1.2e9), uint(B.X.ChapterTimeEnd, 1.5e9), disp([0x61, 0, 0x62], 'eng')]);
  const a2 = master(B.X.ChapterAtom, [uint(B.X.ChapterUID, 1002), uint(B.X.ChapterTimeStart, 1e9), uint(B.X.ChapterTimeEnd, 2e9), disp([0xEF, 0xBB, 0xBF, ...enc.encode('BOM')], 'eng'), nested]);
  const a3 = master(B.X.ChapterAtom, [uint(B.X.ChapterUID, 1004), uint(B.X.ChapterTimeStart, 2e9), uint(B.X.ChapterTimeEnd, 3e9), uint(B.X.ChapterFlagHidden, 0), disp([...enc.encode('trail'), 0, 0], 'eng')]);
  const e1 = master(B.X.EditionEntry, [uint(B.X.EditionUID, 7), uint(B.X.EditionFlagDefault, 1), a1, a2, a3]);
  const e2 = master(B.X.EditionEntry, [uint(B.X.EditionUID, 8)]);
  const e3 = master(B.X.EditionEntry, [uint(B.X.EditionUID, 9), master(B.X.ChapterAtom, [uint(B.X.ChapterUID, 2001), uint(B.X.ChapterTimeStart, 0), disp([...enc.encode('Third')], 'eng')])]);
  return { bytes: master(B.X.Chapters, [e1, e2, e3]), e2 };
})();
{
  const p0 = path.join(TMP, 'odd.mkv');
  fs.writeFileSync(p0, B.buildFile({ chaptersRaw: ODD.bytes, cues: 'back', position: true, clusterCrc: true, crc: true, seekVoid: 40 }).bytes);
  const orig = fs.readFileSync(p0), m = await H.readHead(await blobOf(p0));
  const d = (p, i) => H.chapterAt(m.chapters, p).displays[i];
  ok(d([0, 0], 0).lossy && !d([0, 1], 0).lossy && !d([0, 1, 0], 0).lossy && d([0, 2], 0).lossy && m.chapters.lossy === 2, 'names read with a loss are marked (not UTF-8; NUL padding), the others not (a byte order mark, a NUL inside)', JSON.stringify([d([0, 0], 0), d([0, 1], 0), d([0, 1, 0], 0), d([0, 2], 0)].map((x) => x.lossy)));
  ok(d([0, 1], 0).name === '﻿BOM', 'a byte order mark stays in the name read', JSON.stringify(d([0, 1], 0).name));
  // every display, chapter and edition as read: [label, bytes]
  const pieces = []; const walkRaw = (l, p) => l.forEach((a, i) => { const q = [...p, i]; pieces.push([`chapter ${q}`, a._raw, q]); a.displays.forEach((x, k) => pieces.push([`name ${q}/${k}`, x._raw, q, k])); walkRaw(a.atoms, q); });
  m.chapters.editions.forEach((e, i) => { pieces.push([`edition ${i}`, e._raw, [i]]); walkRaw(e.atoms, [i]); });
  // (the ChapString element: the first child of the display as built, its size in one byte)
  const nameEl = (q, k) => { const r = d(q, k)._raw; return r.subarray(2, 4 + r[3] - 0x80); };
  const CASES = [
    ['rename a BOM name', (t) => H.setName(t, [0, 1], 'Renamed'), (q, k) => !(String(q) === '0,1' && k !== undefined) && !['0,1', '0'].includes(String(q))],
    ['rename in another edition', (t) => H.setName(t, [2, 0], 'X'), (q, k) => !['2,0', '2'].includes(String(q))],
    ['language of a name not UTF-8', (t) => H.setLanguage(t, [0, 0], 0, 'eng'), (q, k) => !['0,0', '0'].includes(String(q))],
    ['every time moved', (t) => H.shiftChapters(t, 1e6), (q, k) => k !== undefined || String(q) === '1'],
    ['a chapter taken out', (t) => H.removeChapter(t, [0, 2]), (q) => !['0,2', '0'].includes(String(q))],
    ['a chapter added', (t) => H.addChapter(t, 0, { start: 35e8, name: 'New', language: 'eng' }), (q) => String(q) !== '0'],
    ['a chapter made hidden', (t) => { const n = H.setName(t, [0, 2], 'Hidden now'); H.chapterAt(n, [0, 2]).hidden = 1; return n; }, (q) => !['0,2', '0'].includes(String(q))],
    ['a hidden chapter added', (t) => H.addChapter(t, 0, { start: 36e8, name: 'Hidden new', language: 'eng', hidden: true }), (q) => String(q) !== '0'],
    ['the times of a chapter with a Void and an unknown child', (t) => H.setTimes(t, [0, 0], 1e6, 9e8), (q, k) => !['0,0', '0'].includes(String(q)) || k !== undefined],
  ];
  for (const [label, edit, kept] of CASES) for (const mode of ['auto', 'copy']) {
    const tag = `odd: ${label} ${mode}`;
    const tree = edit(m.chapters);
    let p; try { p = await H.plan(m, { chapters: tree }, { mode }); } catch (e) { ok(false, `${tag}: written`, `${e.code} ${JSON.stringify(e.info)}`); continue; }
    const out = await bytesOfBlob(H.planBlob(await blobOf(p0), p));
    const lost = pieces.filter(([, b, q, k]) => kept(q, k) && !occurrences(out, b) && !(label === 'a chapter taken out' && String(q).startsWith('0,2'))).map((x) => x[0]);
    ok(lost.length === 0, `${tag} (${p.kind}): every element not changed keeps its bytes`, lost.join(' | '));
    if (label.startsWith('language')) ok(occurrences(out, nameEl([0, 0], 0)) === occurrences(orig, nameEl([0, 0], 0)), `${tag}: the name of the display whose language changed keeps its bytes`);
    ok(occurrences(out, ODD.e2) === 1, `${tag}: the edition with no chapter is kept`);
    const po = path.join(TMP, `odd-${mode}.mkv`); fs.writeFileSync(po, out);
    const [py] = pyCheck([po]);
    ok(!py.crc_bad.length && !py.seek_bad.length && !py.cue_bad.length && (await H.checkPositions(await blobOf(po))).length === 0, `${tag}: CRC-32 and positions`, JSON.stringify([py.crc_bad, py.seek_bad, py.cue_bad]));
    ok(H.sameChapters(tree, (await H.readHead(await blobOf(po))).chapters).length === 0, `${tag}: read again as asked`);
  }
  ok(sha(fs.readFileSync(p0)) === sha(orig), 'odd: the original is not changed');
}

// ---------- writing in place through a file handle ----------
// A handle like the browser's: createWritable({ keepExistingData: true }) writes into a copy that takes the file's place
// on close() and is thrown away on abort() (WHATWG File System Standard, createWritable()).
function handleOf(bytes, { failAt = 0, stopAt = 0, ctrl = null, spoil = false } = {}) {
  const h = { bytes: Uint8Array.from(bytes), time: 1000, log: [] };
  h.getFile = async () => new File([h.bytes], 'x.mkv', { lastModified: h.time });
  h.createWritable = async (o) => {
    h.log.push('open');
    const copy = o && o.keepExistingData ? Uint8Array.from(h.bytes) : new Uint8Array(0);
    let n = 0;
    return {
      write: async (x) => { n++; if (n === failAt) throw new Error('disk full'); copy.set(x.data, x.position); if (n === stopAt) ctrl.abort(); },
      abort: async () => { h.log.push('abort'); },
      close: async () => { h.log.push('close'); h.bytes = copy; if (spoil) { h.bytes[h.spoilAt] ^= 1; spoil = false; } h.time++; },
    };
  };
  return h;
}
{
  const f = files.find((x) => x.name === 'b01'), bytes = fs.readFileSync(f.path);
  const fresh = async (o) => { const h = handleOf(bytes, o); const m = await H.readHead(await h.getFile()); return { h, m, p: await H.plan(m, { chapters: H.setName(m.chapters, [0, 0], 'x'), trackNames: new Map([[1, 'y']]) }, { mode: 'in-place' }) }; };
  const { p: p0 } = await fresh();
  ok(p0.patches.length >= 2, 'in place: a plan of two writes or more', String(p0.patches.length));
  const want = await bytesOfBlob(H.planBlob(new Blob([bytes]), p0));
  const run = async (label, o, check) => {
    const ctrl = new AbortController(), { h, m, p } = await fresh({ ...o, ctrl });
    if (o.spoil) h.spoilAt = p.patches[0].pos;
    if (o.touch) h.time++;
    let err = null; try { await H.writePatches(o.plain ? { write: async () => {} } : h, p, { signal: ctrl.signal, model: m }); } catch (e) { err = e; }
    check(err, h);
  };
  const same = (h) => sha(h.bytes) === sha(bytes);
  await run('stop after the first write', { stopAt: 1 }, (e, h) => ok(e instanceof H.MkvStop && same(h) && h.log.includes('abort') && !h.log.includes('close'), 'in place: Stop after the first write: aborted, never closed, the file as it was', `${e && e.name} ${h.log}`));
  await run('the second write fails', { failAt: 2 }, (e, h) => ok(e && e.code === 'write' && same(h) && h.log.includes('abort') && !h.log.includes('close'), 'in place: a failed write: aborted, never closed, the file as it was', `${e && e.code} ${h.log}`));
  await run('a stream, not a handle', { plain: true }, (e, h) => ok(e && e.code === 'internal' && e.info.what === 'handle' && same(h), 'in place: a stream given instead of a handle is refused'));
  await run('the file changed since it was read', { touch: true }, (e, h) => ok(e && e.code === 'changed' && same(h) && !h.log.length, 'in place: a file changed since it was read is refused before any write'));
  await run('every write', {}, (e, h) => ok(!e && sha(h.bytes) === sha(want) && h.log.join() === 'open,close', 'in place: written, the same bytes as the plan', `${e && e.code} ${h.log}`));
  await run('a byte different after close', { spoil: true }, (e, h) => ok(e && e.code === 'check' && e.info.undone && same(h), 'in place: a written range read back different: the old bytes put back', `${e && e.code} ${h.log}`));
}

// ---------- the same two questions on src/mkv-tracks.js (MKV Default Track, on the site) ----------
// names and a title that are not UTF-8, start with a byte order mark or end in NUL padding: the edits of other values
// (and of other tracks) must leave their bytes; a Stop or a failed write in saveInPlace must leave the file
{
  const T = await import(pathToFileURL(fs.existsSync(path.join(path.dirname(ENGINE), 'mkv-tracks.js')) ? path.join(path.dirname(ENGINE), 'mkv-tracks.js') : path.join(SITE, 'src/mkv-tracks.js')).href); // beside a mutated copy, else the site's own
  const MB = await import('./mkv-build.mjs');
  const odd = { 3: Uint8Array.of(0x63, 0x61, 0x66, 0xE9), 4: Uint8Array.of(0xEF, 0xBB, 0xBF, 0x42, 0x4F, 0x4D), 5: Uint8Array.of(0x53, 0x69, 0x67, 0x6E, 0, 0) };
  const title = Uint8Array.of(0xEF, 0xBB, 0xBF, 0x54, 0x69, 0x74, 0x6C, 0x65, 0xE9);
  const tracks = [
    { number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', language: 'und' },
    { number: 2, type: 2, codec: 'A_AAC', language: 'eng', name: 'Main' },
    { number: 3, type: 2, codec: 'A_AAC', language: 'fre', name: odd[3], flagDefault: 0 },
    { number: 4, type: 0x11, codec: 'S_TEXT/UTF8', language: 'eng', name: odd[4] },
    { number: 5, type: 0x11, codec: 'S_TEXT/UTF8', language: 'spa', name: odd[5], flagDefault: 0, flagForced: 1 },
  ];
  const bytes = MB.mkv({ tracks, title, tracksVoid: 24, seekVoid: 30 });
  const kept = [3, 4, 5].map((n) => [`track ${n} name`, elem(0x536E, odd[n])]).concat([['title', elem(0x7BA9, title)]]);
  const blob = new Blob([bytes]), model = await T.readMkv(blob);
  const EDITS = [
    ['default flag of track 1', new Map([[1, { default: true }]]), undefined],
    ['language of track 3 (its name not UTF-8)', new Map([[3, { language: 'ger' }]]), undefined],
    ['default flag of track 5 (its name NUL-padded)', new Map([[5, { default: true }]]), undefined],
    ['a longer name for track 2', new Map([[2, { name: 'Main audio, longer' }]]), undefined],
    ['every flag and language', new Map([[1, { default: false }], [2, { language: 'kor' }], [3, { forced: true }], [4, { default: false }], [5, { forced: false }]]), undefined],
  ];
  for (const [label, edits, t] of EDITS) {
    let plan; try { plan = T.planEdit(model, edits, { title: t }); } catch (e) { ok(false, `mkv-tracks ${label}: planned`, e.code); continue; }
    const out = await bytesOfBlob(T.patchedBlob(blob, plan));
    const lost = kept.filter(([, b]) => occurrences(out, b) !== occurrences(bytes, b)).map((x) => x[0]);
    ok(lost.length === 0, `mkv-tracks ${label} (${plan.mode || plan.level || ''}): names and title not changed keep their bytes`, lost.join(', '));
  }
  // saveInPlace (the page's only way of writing in place): a Stop after the first write, a failed second write
  const plan = T.planEdit(model, new Map([[1, { default: true }], [2, { name: 'xy' }], [5, { default: true }]]));
  ok(plan.patches.length >= 2, 'mkv-tracks: a plan of two writes or more', String(plan.patches.length));
  for (const [label, o] of [['Stop after the first write', { stopAt: 1 }], ['a failed second write', { failAt: 2 }]]) {
    const ctrl = new AbortController(), h = handleOf(bytes, { ...o, ctrl }), m = await T.readMkv(await h.getFile());
    let err = null; try { await T.saveInPlace(h, m, plan, T.expectedTracks(m, new Map()), { signal: ctrl.signal }); } catch (e) { err = e; }
    ok(err && sha(h.bytes) === sha(bytes) && h.log.includes('abort') && !h.log.includes('close'), `mkv-tracks saveInPlace, ${label}: aborted, never closed, the file as it was`, `${err && (err.code || err.name)} ${h.log}`);
  }
}

// ---------- held bytes, Tags, repack ----------
{
  // a copy that moves Clusters with a CRC-32 and a Position holds only their new CRC-32 and Position bytes
  const f = files.find((x) => x.name === 'b01'), m = await H.readHead(await blobOf(f.path));
  const p = await H.plan(m, { chapters: H.setName(m.chapters, [0, 0], LONG) }, { mode: 'copy' });
  const clusters = m.tops.filter((t) => t.id === H.ID.Cluster), smallest = Math.min(...clusters.map((t) => t.de - t.s));
  const biggest = Math.max(...p.parts.filter((x) => x.bytes).map((x) => x.bytes.length));
  ok(p.clusterReads > 0 && biggest < smallest, 'copy: a Cluster whose CRC-32 changes is not held (its CRC-32 is read in pieces)', `largest held part ${biggest} B, smallest Cluster ${smallest} B, CRC-32 again for ${p.clusterReads}`);
  // Tags after the Clusters (b02): a chapter they name taken out is counted
  const g = files.find((x) => x.name === 'b02'), m2 = await H.readHead(await blobOf(g.path));
  ok(m2.tagChapterUids && m2.tagChapterUids.map(String).join() === '1001', 'Tags after the Clusters are read for TagChapterUID', String(m2.tagChapterUids));
  const p2 = await H.plan(m2, { chapters: H.removeChapter(m2.chapters, [0, 0]) });
  ok(p2.orphanTags === 1, 'a chapter named by Tags after the Clusters taken out: counted', String(p2.orphanTags));
  // every chapter taken out of a file whose Chapters are after the Clusters (b04): not by repack, which lays out the head only
  const k = files.find((x) => x.name === 'b04'), m4 = await H.readHead(await blobOf(k.path));
  let e4 = null; try { await H.plan(m4, { chapters: null }, { mode: 'repack' }); } catch (e) { e4 = e; }
  ok(e4 && e4.code === 'room', 'repack: Chapters after the Clusters taken out: refused (another way does it)', e4 ? e4.code : 'written');
  const p4 = await H.plan(m4, { chapters: null }), m5 = await H.readHead(H.planBlob(await blobOf(k.path), p4));
  ok(m5.chapters === null, `every chapter taken out of b04 (${p4.kind}): none left`);
}

// ---------- broken and hostile files ----------
const isErr = (e) => e instanceof H.MkvError || e instanceof H.MkvStop;
async function survive(bytes, label, plan = true) {
  const p = path.join(TMP, 'hostile.mkv');
  fs.writeFileSync(p, bytes);
  const blob = await blobOf(p);
  try {
    const m = await H.readHead(blob);
    if (!plan || !m.chapters) return 'read';
    const badIn = await H.checkPositions(blob).catch(() => null); // (a file's own wrong positions are not ours to find)
    const t = H.setName(m.chapters, [0, 0], LONG);
    const pl = await H.plan(m, { chapters: t });
    const out = H.planBlob(blob, pl);
    const m2 = await H.readHead(out);
    // a file that was read and written must read back as asked, with every position in place
    const d = H.sameChapters(t, m2.chapters), bad = await H.checkPositions(out);
    if (!ok(d.length === 0 && bad.length <= (badIn ? badIn.length : 0), `${label}: written and read back`, JSON.stringify([d.slice(0, 1), bad.slice(0, 1)]))) return 'wrong';
    return 'written';
  } catch (e) { if (!ok(isErr(e), `${label}: a reason, not ${e && e.name}`, String(e && e.stack).slice(0, 300))) return 'crash'; return 'refused:' + e.code; }
}
const tally = {};
const count = (k) => { tally[k] = (tally[k] || 0) + 1; };
let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
const hostileFiles = files.filter((f) => ['b01', 'b02', 'b03', 'b05', 'b13', 'h01-2ch', 'h05-cuesfront'].includes(f.name));
for (const f of hostileFiles) {
  const b = fs.readFileSync(f.path);
  for (let k = 0; k < (CORE ? 4 : 12); k++) { const at = k < 4 ? [1, 8, 40, 200][k] : Math.floor(rnd() * b.length); count('cut ' + (await survive(b.subarray(0, at), `${f.name} cut at ${at}`)).split(':')[0]); }
  for (let k = 0; k < (CORE ? 15 : 60); k++) {
    const c = Uint8Array.from(b), n = 1 + Math.floor(rnd() * 3), head = Math.min(b.length, 4096);
    for (let j = 0; j < n; j++) c[Math.floor(rnd() * head)] = Math.floor(rnd() * 256);
    count('byte ' + (await survive(c, `${f.name} bytes changed #${k}`)).split(':')[0]);
  }
}
// limits: deep nesting, chapter count, one name, top-level elements; each at the limit and over it
{
  // (built from the inside out without recursion, so a depth of thousands can be made)
  const nest = (d) => { let a = B.atomOf({ uid: 50000 + d, start: 0, names: [{ name: 'deep' }] }); for (let i = d - 1; i >= 1; i--) a = master(0xB6, [uint(0x73C4, 50000 + i), uint(0x91, 0), master(0x80, [str(0x85, 'level ' + i)]), a]); return master(0x1043A770, [master(0x45B9, [a])]); };
  const at = async (eds, label) => survive(B.buildFile({ ...(eds instanceof Uint8Array ? { chaptersRaw: eds } : { chapters: eds }), clusters: 1, blocks: 1 }).bytes, label, false);
  ok(await at(nest(H.LIMITS.depth), 'depth at limit') === 'read', `nesting ${H.LIMITS.depth} levels read`);
  ok(await at(nest(H.LIMITS.depth + 1), 'depth over') === 'refused:limit', `nesting ${H.LIMITS.depth + 1} levels refused`);
  ok(await at(nest(5000), 'depth 5000') === 'refused:limit', 'nesting 5000 levels refused, no stack overflow');
  const saved = { ...H.LIMITS };
  H.LIMITS.atoms = 300;
  ok(await at(manyEds(300), 'atoms at limit') === 'read', 'chapter count at the limit read');
  ok(await at(manyEds(301), 'atoms over') === 'refused:limit', 'chapter count over the limit refused');
  H.LIMITS.name = 20;
  ok(await at(manyEds(2, () => 'n'.repeat(20)), 'name at limit') === 'read', 'name at the limit read');
  ok(await at(manyEds(2, () => 'n'.repeat(21)), 'name over') === 'refused:limit', 'name over the limit refused');
  Object.assign(H.LIMITS, saved);
  for (const n of [8, 7]) { // (the file has 8 top-level elements: SeekHead, Info, Tracks, Chapters, 3 Clusters, Cues)
    H.LIMITS.tops = n;
    const p = path.join(TMP, 'tops.mkv'); fs.writeFileSync(p, B.buildFile({ chapters: EDS, clusters: 3, blocks: 1, cues: 'back' }).bytes);
    let e = null; try { const m = await H.readHead(await blobOf(p)); await H.plan(m, { chapters: H.setName(m.chapters, [0, 0], LONG) }, { mode: 'copy' }); } catch (x) { e = x; }
    if (n === 8) ok(e === null, 'top-level elements at the limit written', e && e.code);
    else ok(e && e.code === 'limit' && e.info.what === 'top-elements', 'top-level elements over the limit refused', e && e.code);
  }
  Object.assign(H.LIMITS, saved);
  ok(await at(manyEds(H.LIMITS.atoms + 1, () => 'c'), 'atoms 65537') === 'refused:limit', `${H.LIMITS.atoms + 1} chapters refused`);
}
// files to refuse, each with its code
{
  const good = B.buildFile({ chapters: EDS, cues: 'back' }).bytes;
  const segAt = 5 + (good[4] & 0x7F), segDs = segAt + 4 + 8, ebmlHead = good.subarray(0, segAt), body = good.subarray(segDs);
  const withSegment = (b) => cat(ebmlHead, idOf(0x18538067), sizeOf(b.length, 8), b);
  const shLen = (() => { const b0 = body[4]; let l = 1; while (!(b0 & (0x80 >> (l - 1)))) l++; return l; })();
  const cases = [
    ['empty', new Uint8Array(0), 'empty'], ['not EBML', enc.encode('RIFF....WAVEfmt '), 'not-mkv'],
    ['doctype', B.buildFile({ docType: 'other' }).bytes, 'doctype'], ['segment CRC-32', withSegment(cat(u8(0xBF, 0x84, 0, 0, 0, 0), body)), 'segment-crc'],
    ['two Chapters', withSegment(cat(body, B.chaptersOf(EDS))), 'two'], ['after the Segment', cat(good, new Uint8Array(10)), 'after-segment'],
    ['SeekHead of unknown size', withSegment(cat(idOf(0x114D9B74), sizeOf(-1, 8), body.subarray(4 + shLen))), 'unknown-size'],
  ];
  // a Segment whose size is right for the bytes there, cut in the middle of its first Cluster: the Cluster says more
  const firstCluster = body.findIndex((_, i) => body[i] === 0x1F && body[i + 1] === 0x43 && body[i + 2] === 0xB6 && body[i + 3] === 0x75);
  ok(firstCluster > 0, 'the first Cluster found in the made file');
  cases.push(['cut inside the first Cluster', withSegment(body.subarray(0, firstCluster + 40)), 'cut']);
  // a SeekHead naming the Chapters one byte away from them
  const shifted = Uint8Array.from(good), pat = [0x53, 0xAB, 0x84, 0x10, 0x43, 0xA7, 0x70, 0x53, 0xAC, 0x88];
  const sp = shifted.findIndex((_, i) => pat.every((x, j) => shifted[i + j] === x));
  ok(sp > 0, 'the Seek entry of the Chapters found in the made file');
  shifted[sp + pat.length + 7] ^= 1;
  cases.push(['a SeekHead pointing beside the Chapters', shifted, 'seek-mismatch']);
  for (const [label, bytes, code] of cases) {
    let got = null;
    try { const p = path.join(TMP, 'refuse.mkv'); fs.writeFileSync(p, bytes); const m = await H.readHead(await blobOf(p)); if (m.chapters) await H.plan(m, { chapters: H.setName(m.chapters, [0, 0], LONG) }, { mode: 'copy' }); } catch (e) { got = e; }
    ok(got && got.code === code, `refused: ${label}`, got ? got.code : 'read');
  }
  // Stop
  const ac = new AbortController(); ac.abort();
  let stopped = null; try { await H.readHead(new Blob([good]), { signal: ac.signal }); } catch (e) { stopped = e; }
  ok(stopped instanceof H.MkvStop, 'Stop before reading ends with MkvStop');
}

// ---------- random edit sequences ----------
{
  const pool = files.filter((f) => origInfo.get(f.name).py0.chapters && origInfo.get(f.name).py0.chapters.length && f.name !== 'b10' && f.name !== 'b11');
  const outs = [];
  const randomName = () => { const parts = ['a', '긴', '🎬', 'Chapter', ' ', 'é', '第', 'xyz']; let s = ''; const n = Math.floor(rnd() * 12); for (let i = 0; i < n; i++) s += parts[Math.floor(rnd() * parts.length)]; return s || 'n'; };
  for (let k = 0; k < FUZZ; k++) {
    const f = pool[Math.floor(rnd() * pool.length)], { py0, m } = origInfo.get(f.name);
    let json = py0.chapters, tree = m.chapters;
    const ops = [];
    for (let s = 0, n = 1 + Math.floor(rnd() * 4); s < n && json; s++) {
      const e = 0, list = json[e].chapters, r = rnd();
      let op;
      if (!list.length) break;
      const i = Math.floor(rnd() * list.length), a = list[i];
      if (r < 0.35 && a.names.length) op = { op: 'rename', path: [e, i], display: Math.floor(rnd() * a.names.length), name: randomName() };
      else if (r < 0.55) op = { op: 'add', edition: e, parent: null, at: Math.floor(rnd() * (list.length + 1)), c: { start: Math.floor(rnd() * 5e9), name: randomName() } };
      else if (r < 0.7 && list.length > 1) op = { op: 'remove', path: [e, i] };
      else if (r < 0.85 && !json[e].ordered) op = { op: 'shift', delta: Math.floor(rnd() * 3e9), edition: e };
      else if (a.names.length) op = { op: 'lang', path: [e, i], display: 0, language: ['kor', 'jpn', 'eng', 'fre'][Math.floor(rnd() * 4)], ...(a.names[0].bcp47.length ? { bcp47: 'ko' } : {}) };
      if (!op) continue;
      ops.push(op); tree = applyTree(tree, op); json = applyJson(json, op);
    }
    if (!ops.length) continue;
    try {
      const w = await writeOut(f, m, { chapters: tree }, 'auto', 'fuzz' + k);
      const m2 = await H.readHead(await blobOf(w.op));
      ok(H.sameChapters(tree, m2.chapters).length === 0, `fuzz ${k} ${f.name}: read again`);
      ok((await H.checkPositions(await blobOf(w.op))).length === 0, `fuzz ${k} ${f.name}: positions`);
      outs.push({ k, f, w, json, kind: w.p.kind });
      count('fuzz ' + w.p.kind);
    } catch (e) { ok(false, `fuzz ${k} ${f.name}: ${ops.map((o) => o.op).join('+')}`, e.code || e.stack); }
  }
  const pys = pyCheck(outs.map((x) => x.w.op));
  outs.forEach((x, i) => {
    const py = pys[i], py0 = origInfo.get(x.f.name).py0;
    ok(!py.error && !py.crc_bad.length && !py.seek_bad.length && !py.cue_bad.length && !py.cluster_bad.length && sameJson(x.json, py.chapters && py.chapters.length ? py.chapters : null) && py.blocks_sha256 === py0.blocks_sha256, `fuzz ${x.k} ${x.f.name} (${x.kind}): check.py`, JSON.stringify([py.error, py.crc_bad, py.seek_bad, py.cue_bad]).slice(0, 200));
  });
}

// ---------- time: 10,000 vs 30,000 chapters (CPU time, the least of 3) ----------
let timeRatio = null;
if (!CORE) {
  // read, every chapter shifted, planned as a copy (tests/timing.mjs: processor time, the least of 3, ratio under 5)
  const t = await linear((c, msg) => ok(c, msg), { name: 'chapters read, shifted and planned as a copy', sizes: [10000, 30000], make: (n) => {
    const p = path.join(TMP, `many${n}.mkv`); fs.writeFileSync(p, B.buildFile({ chapters: manyEds(n), clusters: 2, blocks: 2, cues: 'back' }).bytes);
    return async () => { const m = await H.readHead(await blobOf(p)); await H.plan(m, { chapters: H.shiftChapters(m.chapters, 1e9) }, { mode: 'copy' }); };
  } });
  timeRatio = t.ratio;
  results.push({ file: 'many', scenario: 'cpu-ms', mode: '10000/30000', kind: 'time', written: Math.round(t.a), size_change: Math.round(t.b), bytes_read: '', checks_failed: 0 });
}

// ---------- a 6 GiB file that is not on disk: positions over 2^32 ----------
// The reader holds only the bytes of element headers and small elements; the media data in between (two SimpleBlocks of
// 3 GiB and 2.5 GiB) is never stored: reading a byte of it is counted.
{
  const GiB = 2 ** 30;
  const big = (posLen = 8, target = null) => {
    const parts = []; // [{ at, bytes }] laid end to end, and holes of declared data
    const blockHead = (len) => cat(u8(0xA3), sizeOf(len, 8), u8(0x81, 0, 0, 0x80)); // SimpleBlock: ID, 8-byte size, block header
    const u64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v)); return elem(id, b); };
    const uN = (id, v, n) => { const b = new Uint8Array(n); let x = BigInt(v); for (let i = n - 1; i >= 0; i--) { b[i] = Number(x & 255n); x >>= 8n; } return elem(id, b); };
    const ebml = master(0x1A45DFA3, [uint(0x4286, 1), uint(0x42F7, 1), uint(0x42F2, 4), uint(0x42F3, 8), str(0x4282, 'matroska'), uint(0x4287, 4), uint(0x4285, 2)]);
    const info = master(0x1549A966, [uint(0x2AD7B1, 1000000)]);
    const tracks = master(0x1654AE6B, [master(0xAE, [uint(0xD7, 1), uint(0x73C5, 1), uint(0x83, 2), str(0x86, 'A_PCM/INT/LIT')])]);
    const chapters = B.chaptersOf(manyEds(3));
    const holes = [3 * GiB, 2.5 * GiB, 1000];
    if (target) holes[1] = 500 * 2 ** 20;
    const layout = (P) => {
      const seek = master(0x114D9B74, [[0x1549A966, P.info], [0x1654AE6B, P.tracks], [0x1043A770, P.chapters], [0x1C53BB6B, P.cues]].map(([id, p]) => master(0x4DBB, [elem(0x53AB, idOf(id)), u64(0x53AC, p || 0)])));
      const clusterHeads = holes.map((h, i) => { const kids = cat(uint(0xE7, i * 1000), uN(0xA7, P.cl ? P.cl[i] : 0, posLen), blockHead(h + 4)); return { head: cat(idOf(0x1F43B675), sizeOf(kids.length + h, 8), kids), hole: h }; });
      const cues = master(0x1C53BB6B, holes.map((_, i) => master(0xBB, [uint(0xB3, i * 1000), master(0xB7, [uint(0xF7, 1), u64(0xF1, P.cl ? P.cl[i] : 0)])])));
      const items = [['seek', seek], ['void', voidOf(20)], ['info', info], ['tracks', tracks], ['chapters', chapters], ...clusterHeads.map((c, i) => ['cl' + i, c]), ['cues', cues]];
      const Q = { cl: [] }; let p = 0;
      for (const [n, x] of items) { if (n.startsWith('cl')) { Q.cl.push(p); p += x.head.length + x.hole; } else { Q[n] = p; p += x.length; } }
      return { items, Q, size: p };
    };
    let l1 = layout({});
    if (target) { holes[1] += target - l1.Q.cl[2]; l1 = layout({}); } // (the third Cluster at `target`)
    const l2 = layout(l1.Q);
    const segHead = cat(idOf(0x18538067), sizeOf(l2.size, 8));
    let at = ebml.length + segHead.length; const stored = [{ at: 0, bytes: cat(ebml, segHead) }], forbidden = [];
    for (const [n, x] of l2.items) { if (n.startsWith('cl')) { stored.push({ at, bytes: x.head }); forbidden.push([at + x.head.length, at + x.head.length + x.hole]); at += x.head.length + x.hole; } else { stored.push({ at, bytes: x }); at += x.length; } }
    return { size: at, stored, forbidden, segDs: ebml.length + segHead.length, Q: l2.Q };
  };
  const readerOf = (v) => {
    const stat = { forbidden: 0, bytes: 0 };
    return { stat, size: v.size, async read(pos, len) {
      const out = new Uint8Array(len); stat.bytes += len;
      for (const s of v.stored) { const a = Math.max(pos, s.at), b = Math.min(pos + len, s.at + s.bytes.length); if (a < b) out.set(s.bytes.subarray(a - s.at, b - s.at), a - pos); }
      for (const [a0, b0] of v.forbidden) { const a = Math.max(pos, a0), b = Math.min(pos + len, b0); if (a < b) stat.forbidden += b - a; }
      return out;
    } };
  };
  const v = big(), r = readerOf(v);
  ok(v.size > 5 * GiB && v.Q.cl[2] > 2 ** 32, 'the made-up file is over 5 GiB with a Cluster past 2^32', String(v.size));
  const rss0 = process.memoryUsage().rss;
  const m = await H.readHead(r);
  const t = H.setName(m.chapters, [0, 0], LONG);
  const p = await H.plan(m, { chapters: t }, { mode: 'copy' });
  const rss1 = process.memoryUsage().rss;
  // (each element header is read with the 512 bytes after it; past a Cluster's first children those are media bytes)
  ok(r.stat.forbidden <= 512 * 3 * 2, 'media bytes read: only the window after a header', String(r.stat.forbidden));
  ok(r.stat.bytes < 64 * 1024, 'under 64 KiB read for a 6 GiB file', String(r.stat.bytes));
  ok(rss1 - rss0 < 64 * 2 ** 20, 'memory grew by under 64 MiB', String(rss1 - rss0));
  // the new file through a reader of the plan's parts (bytes, or slices of the made-up file)
  const composed = { size: p.size, async read(pos, len) {
    const out = new Uint8Array(len); let at = 0;
    for (const x of p.parts) { const n = x.bytes ? x.bytes.length : x.to - x.from; const a = Math.max(pos, at), b = Math.min(pos + len, at + n); if (a < b) { if (x.bytes) out.set(x.bytes.subarray(a - at, b - at), a - pos); else out.set(await r.read(x.from + (a - at), b - a), a - pos); } at += n; }
    return out;
  } };
  const before = r.stat.forbidden;
  const m2 = await H.readHead(composed);
  ok(H.sameChapters(t, m2.chapters).length === 0, '6 GiB: chapters read again');
  ok((await H.checkPositions(composed)).length === 0, '6 GiB: every SeekPosition, CueClusterPosition and Position points at its element');
  ok(r.stat.forbidden - before <= 512 * 3 * 3, '6 GiB: media bytes read when checking: only the window after a header', String(r.stat.forbidden - before));
  // the values themselves, read with BigInt from the new file: each Cluster's Position = old + delta, over 2^32
  const delta = p.size - v.size;
  // walked here with BigInt sizes (not the engine's walk): each Cluster's start, and the Position in it
  const vals = [], starts = [];
  for (let q = BigInt(m2.seg.ds); q < BigInt(p.size);) {
    const b = await composed.read(Number(q), 16), idl = b[0] >= 0x80 ? 1 : b[0] >= 0x40 ? 2 : b[0] >= 0x20 ? 3 : 4;
    let sl = 1; while (!(b[idl] & (0x80 >> (sl - 1)))) sl++;
    let size = BigInt(b[idl] & (0xFF >> sl)); for (let i = 1; i < sl; i++) size = size * 256n + BigInt(b[idl + i]);
    const id = [...b.subarray(0, idl)].reduce((a, x) => a * 256 + x, 0);
    if (id === 0x1F43B675) {
      const k = await composed.read(Number(q) + idl + sl, 16); // Timestamp, then Position
      let at = 0; at += 1; const tl = k[at] & 0x7F; at += 1 + tl; // (E7, a 1-byte size, its value)
      const n = k[at + 1] & 0x7F; let x = 0n; for (let i = 0; i < n; i++) x = x * 256n + BigInt(k[at + 2 + i]);
      vals.push(x); starts.push(q - BigInt(m2.seg.ds));
    }
    q += BigInt(idl + sl) + size;
  }
  ok(delta > 0 && vals.length === 3 && vals.every((x, i) => x === BigInt(v.Q.cl[i]) + BigInt(delta) && x === starts[i]), '6 GiB: Position values = old + delta and = where each Cluster is (BigInt)', vals.join(',') + ' / ' + starts.join(','));
  ok(vals[2] > 2n ** 32n, '6 GiB: a Position past 2^32');
  results.push({ file: 'made-up 6 GiB', scenario: 'R_long', mode: 'copy', kind: p.kind, written: p.written, size_change: delta, bytes_read: r.stat.bytes, checks_failed: 0 });
  // a Position of 4 bytes with its Cluster 50 bytes under 2^32: the longer head would need 5 bytes there; refused,
  // not written wrong
  const v4 = big(4, 2 ** 32 - 50), r4 = readerOf(v4);
  ok(v4.Q.cl[2] === 2 ** 32 - 50, 'the made-up file with a Cluster 50 bytes under 2^32', String(v4.Q.cl[2]));
  const m4 = await H.readHead(r4);
  let e4 = null; try { await H.plan(m4, { chapters: H.setName(m4.chapters, [0, 0], LONG) }, { mode: 'copy' }); } catch (e) { e4 = e; }
  ok(e4 && e4.code === 'position-width' && e4.info.have === 4 && e4.info.need === 5, 'a Position that would not fit its 4 bytes is refused', e4 ? e4.code : 'written');
  let s4 = null; try { s4 = await H.plan(m4, { chapters: H.setName(m4.chapters, [0, 0], 'x') }, { mode: 'auto' }); } catch (e) { s4 = e; }
  ok(s4 && s4.kind === 'slot', 'the same file: a shorter name is written in place', s4 && (s4.kind || s4.code));
}

// ---------- mutations ----------
const MUTATIONS = [
  ['CRC-32 big-endian', 'return Uint8Array.from([0xBF, 0x84, v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);', 'return Uint8Array.from([0xBF, 0x84, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);'],
  ['SeekPosition not moved', 'p.push(el(ID.SeekPosition, uintBytes(nw, c.de - c.ds), m.maxSize));', 'p.push(el(ID.SeekPosition, uintBytes(old, c.de - c.ds), m.maxSize));'],
  ['Cue positions not moved', "const nw = map(old, k.id === ID.CueClusterPosition || k.id === ID.CueRefCluster ? 'cluster' : 'inside');", "const nw = old; void map;"],
  ['CueCodecState kept', 'if (old === 0 && k.id !== ID.CueClusterPosition)', 'if (k.id !== ID.CueClusterPosition)'],
  ['Cluster Position not moved', 'x.cluster.position.value !== starts[i]) {', 'x.cluster.position.value !== starts[i] && false) {'],
  ['Cluster CRC-32 not written again', '{ bytes: le32((v ^ CRC_START) >>> 0) }', '{ from: c.ds, to: c.de }'],
  ['Cluster CRC-32 without the new Position', 'await more(c.de, pos.ds); v = crcMore(v, val); await more(pos.de, x.t.de);', 'await more(c.de, x.t.de);'],
  ['Segment size one more', 'const segSize = lens.reduce((a, x) => a + x, 0);', 'const segSize = lens.reduce((a, x) => a + x, 0) + 1;'],
  ['old name left in the Void', 'next.fill(0, p + hl, Math.max(p + hl, Math.min(oldContentEnd, next.length)));', ''],
  ['hidden read the other way', "else if (c.id === ID.ChapterFlagHidden) a.hidden = num(v, 'flag');", "else if (c.id === ID.ChapterFlagHidden) a.hidden = 1 - num(v, 'flag');"],
  ['hidden not written', 'if (a.hidden) parts.push(el(ID.ChapterFlagHidden, uintBytes(1), maxSize));', ''],
  ['hidden not changed', 'if (k.id === ID.ChapterFlagHidden) return field(k.id, a.hidden, o.hidden, k, b);', 'if (k.id === ID.ChapterFlagHidden) return field(k.id, o.hidden, o.hidden, k, b);'],
  ['end not written', 'if (a.end !== null) parts.push(el(ID.ChapterTimeEnd, uintBytes(a.end), maxSize));', ''],
  ['end not changed', 'if (k.id === ID.ChapterTimeEnd) return field(k.id, a.end, o.end, k, b);', 'if (k.id === ID.ChapterTimeEnd) return field(k.id, o.end, o.end, k, b);'],
  ['edition written without its flags', 'const swap = (k, b) => (k.id === ID.ChapterAtom ? (put ? [] : ((put = true), atoms())) : [b]);', 'const swap = (k, b) => (k.id === ID.ChapterAtom ? (put ? [] : ((put = true), atoms())) : []);'],
  ['BCP 47 not written', 'const bcpEls = () => d.bcp47.map((l) => el(ID.ChapLanguageBCP47, enc.encode(l), maxSize));', 'const bcpEls = () => [];'],
  ['unknown children dropped', 'return a.atoms.map((c) => writeAtom(c, maxSize)); }\n    return [b];', 'return a.atoms.map((c) => writeAtom(c, maxSize)); }\n    return [];'],
  ['untouched name written from its text', 'return nameSame ? [b] : nameEl(); }', 'return nameEl(); }'],
  ['byte order mark dropped', "dec = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });", "dec = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false });"],
  ['edition with no chapter dropped', 'tree.editions.filter((e) => e.atoms.length || (e._o && !e._o.atoms));', 'tree.editions.filter((e) => e.atoms.length);'],
  ['unchanged name checked', 'if (d.name !== null && (!o || d.name !== o.name) && !validName(d.name))', 'if (d.name !== null && !validName(d.name))'],
  ['end of an unknown-size Cluster missed', 'if (TOP.has(c.id) || c.id === ID.EBML || c.id === ID.Segment) return p;', 'if (c.id === ID.Cues) return p;'],
  ['repack: SeekHead not moved', 'if (j >= 0) return starts[j];', 'if (j >= 0) return old;'],
  ['slot: Seek kept for removed Chapters', "await take(i, [(len) => writeSeekHead(m, sh, (p) => (m.seg.ds + p === t.s ? null : p), [], len)]);", "await take(i, [(len) => writeSeekHead(m, sh, (p) => p, [], len)]);"],
  ['copy: no Seek for new Chapters', "x === firstSh && newChap && m.chaptersAt < 0 ? [{ id: ID.Chapters, pos: starts[items.findIndex((y) => y.isNewChap)] }] : []", '[]'],
  ['shift skips nested chapters', 'atoms: a.atoms.map(move), _dirty: true });', 'atoms: a.atoms, _dirty: true });'],
  ['remove takes the next one', 'return cloneAlong(tree, path, (a, list, i) => { list.splice(i, 1); });', 'return cloneAlong(tree, path, (a, list, i) => { list.splice(Math.min(i + 1, list.length - 1), 1); });'],
  ['add at the start', "ne.atoms.splice(at === undefined ? ne.atoms.length : at, 0, atom);", 'ne.atoms.splice(0, 0, atom);'],
  ['nested start not checked', "if (parent && a.start < parent.start) throw new MkvError('chapter', { what: 'nested-start', path: p });", ''],
  ['depth not limited', "if (depth > LIMITS.depth) throw new MkvError('limit', { what: 'chapter-depth', limit: LIMITS.depth });", ''],
  ['Position width not checked', "if (v.length > pos.de - pos.ds) throw new MkvError('position-width', { at: x.t.s, need: v.length, have: pos.de - pos.ds });", ''],
  ['track name changed on the way', 'const want = names.get(n), p = [];', "const want = names.get(n) + ' ', p = [];"],
  ['element over its parent', "if (de > end) throw new MkvError('structure', { what: 'overrun' });", ''],
  ['cut file read', "if (e.de > segEnd) throw new MkvError('cut', { said: e.de, is: segEnd });", ''],
  ['ordered edition times', "if (ordered && (!o || o.start !== a.start || o.end !== a.end)) throw new MkvError('chapter', { what: 'ordered', path: p });", ''],
  ['Stop leaves half the writes', 'try { await w.abort(); } catch { /* the stream already failed */ }', 'await w.close();'],
  ['a stream taken for a handle', "if (!handle || typeof handle.createWritable !== 'function' || typeof handle.getFile !== 'function') throw new MkvError('internal', { what: 'handle' });", ''],
  ['Tags after the Clusters not counted', 'const tagsAt = [...new Set([...m.tops.filter((x) => x.id === ID.Tags).map((x) => x.s), ...named(ID.Tags)])];', 'const tagsAt = m.tops.filter((x) => x.id === ID.Tags && x.s < headEnd(m)).map((x) => x.s);'],
  ['repack: Chapters after the Clusters taken out', 'if (chapChanged && m.chaptersAt >= 0 && m.tops[m.chaptersAt].s >= H)', 'if (newChap && m.chaptersAt >= 0 && m.tops[m.chaptersAt].s >= H)'],
];

let mutationRows = [];
if (!CORE && !argv.includes('--no-mutations')) {
  const src = fs.readFileSync(path.join(SITE, 'research/mkv-head/engine/mkv-head.js'), 'utf8');
  for (const [name, from, to] of MUTATIONS) {
    const at = src.indexOf(from);
    if (!ok(at >= 0 && src.indexOf(from, at + 1) < 0, `mutation "${name}": its text is in the engine once`)) { mutationRows.push({ name, caught: 'text not found' }); continue; }
    const dir = fs.mkdtempSync(path.join(TMP, 'mut-'));
    fs.writeFileSync(path.join(dir, 'mkv-head.js'), src.replace(from, to).replace("'../../../src/mkv-tracks.js'", "'./mkv-tracks.js'"));
    fs.copyFileSync(path.join(SITE, 'src/mkv-tracks.js'), path.join(dir, 'mkv-tracks.js'));
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--core', '--engine', path.join(dir, 'mkv-head.js'), ...(fs.existsSync(path.join(TMP, 'ff')) ? ['--samples', path.join(TMP, 'ff')] : [])], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26 });
    const first = (r.stdout.match(/^FAIL (.*)$/m) || [])[1] || (r.status === null ? 'timeout' : r.status !== 0 ? 'exit ' + r.status : '');
    ok(r.status !== 0, `mutation "${name}" is caught`);
    mutationRows.push({ name, caught: r.status !== 0 ? 'yes' : 'NO', first_failure: first.slice(0, 160) });
  }
}

// ---------- report ----------
const csvOf = (rs) => { const k = Object.keys(rs[0] || {}); return [k.join(','), ...rs.map((r) => k.map((x) => JSON.stringify(r[x] ?? '')).join(','))].join('\n') + '\n'; };
if (CSV) {
  fs.mkdirSync(CSV, { recursive: true });
  fs.writeFileSync(path.join(CSV, 'results.csv'), csvOf(results));
  if (mutationRows.length) fs.writeFileSync(path.join(CSV, 'mutations.csv'), csvOf(mutationRows));
  fs.writeFileSync(path.join(CSV, 'hostile.csv'), csvOf(Object.entries(tally).map(([k, n]) => ({ outcome: k, files: n }))));
}
const kinds = {}; for (const r of results) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
for (const f of fails.slice(0, 40)) console.log('FAIL ' + f);
console.log(`mkv-head: ${checks} checks, ${failures} failed; ${files.length} files (${files.filter((f) => f.built).length} built, ${files.filter((f) => !f.built).length} from ffmpeg${ffVersion ? ' ' + ffVersion.split(' ')[2] : ''}${FF ? '' : ', ffprobe checks skipped'}); written: ${JSON.stringify(kinds)}; hostile: ${JSON.stringify(tally)}${timeRatio ? `; CPU 30k/10k ${timeRatio.toFixed(2)}` : ''}${mutationRows.length ? `; mutations caught ${mutationRows.filter((x) => x.caught === 'yes').length}/${mutationRows.length}` : ''}`);
process.exit(failures ? 1 : 0);
