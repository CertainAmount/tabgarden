#!/usr/bin/env node
// The engine of MP3 Volume Without Re-encoding (src/mp3-gain.js; the loudness check src/mp3-peak.js with
// src/mp3peak/mp3peak.wasm) in Node, checked by readers that are not the engine:
//   A made-up frames (tests/mp3-gain-build.mjs: MPEG-1, 2 and 2.5, mono and stereo, CRC on and off, gains 0, 1, 2, 128,
//     250 and 255): for each step, each gain must come back as the rule gives it (0 stays 0; up to 255 and down to 0,
//     where it stops and is counted), read by tests/mp3-gain-build.mjs readGains (a field-by-field reader); every CRC
//     must still match; nothing else may differ; walking in pieces of 1, 7, 300 and 4,096 bytes must give the same bytes
//     as walking the whole file at once.
//   B the files of tests/mp3-gain-cases/ and those tests/mp3-gain-make.mjs makes from them (tags, junk, joined, held,
//     and files to refuse), the same checks, through passBlob() as the worker uses it; then taking the steps away again
//     must give the original bytes back when no gain stopped at 0 or 255; the loudest sample decoded from the changed
//     copy must be the original's times 2^(k/4).
//   C with lame and ffmpeg installed: the files of research/mp3-volume-without-re-encoding/make_samples.sh (23 to
//     change, 4 to refuse): the decoded peak and RMS of each copy, by ffmpeg, are the original's times 2^(k/4) (when no
//     gain stopped and the last frame is whole); ffmpeg -err_detect crccheck finds no CRC error the original had not;
//     research/mp3-volume-without-re-encoding/check.py (Python) finds no changed byte outside the gain values and CRCs;
//     the loudest sample the page's decoder finds is ffmpeg's within 0.01 %; the samples the page counts as over full
//     scale at k steps are those ffmpeg's decoding of the copy has over 1.0, within 0.1 % (or 2 samples). The ratios and
//     counts by ffmpeg are compared where the copy stays within 2 times full scale and the sample rate does not change
//     part way (see partC).
//   D refusals with their codes; E time that grows in step with junk bytes before the first frame.
// Then the engine is broken on purpose (MUTATIONS): each broken copy must fail a check of A or B.
// Usage: node tests/mp3-gain.mjs [--csv <file>] [--no-mutations]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { frames, readGains, cat, id3v2, ape, id3v1, lyrics3, partsOf } from './mp3-gain-build.mjs';
import { linear } from './timing.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(SITE, 'src/mp3-gain.js');
const RES = path.join(SITE, 'research/mp3-volume-without-re-encoding');
const argv = process.argv.slice(2), csvAt = argv.includes('--csv') ? argv[argv.indexOf('--csv') + 1] : null;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mp3-gain-test-'));
const has = (cmd, a = ['-version']) => { try { return spawnSync(cmd, a, { stdio: 'ignore' }).status === 0; } catch { return false; } };
const FF = has('ffmpeg') && has('lame', ['--version']);
const PY = has('python3', ['--version']);
const { peakReader, overAt } = await import(pathToFileURL(path.join(SITE, 'src/mp3-peak.js')).href);
const WASM = await WebAssembly.compile(fs.readFileSync(path.join(SITE, 'src/mp3peak/mp3peak.wasm')));
const STEPS = [4, -4, 1, 7, -9, 13];

let pass = 0, fail = 0;
const fails = [];
const ok = (cond, msg) => { if (cond) pass++; else { fail++; if (fails.length < 40) fails.push(msg); } };
const rows = [];

// what a gain becomes at k steps (the MP3Gain documentation's rule)
const want = (g, k) => (g === 0 ? 0 : Math.max(0, Math.min(255, g + k)));
const heldBy = (g, k) => g !== 0 && (g + k > 255 || g + k < 1);
const sameBytes = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// the engine's whole pass over bytes, as the worker makes it (a Blob, pieces of `piece` bytes)
async function change(E, bytes, k, piece = 1 << 20) {
  const parts = [];
  const r = await E.scanBlob(new Blob([bytes]), { steps: k, whole: true, piece, each: (b) => parts.push(b.slice()) });
  return { out: cat(...parts), counts: r.counts, range: r.range };
}
async function refused(E, bytes) {
  try { await E.scanBlob(new Blob([bytes])); return null; } catch (e) { return e instanceof E.Mp3Error ? e.code : `threw ${e && e.name}: ${e && e.message}`; }
}
function decodePeak(bytes, start = 0, end = bytes.length) {
  const p = peakReader(new WebAssembly.Instance(WASM, {}));
  p.reset(0); p.push(bytes.subarray(start, end), true);
  return p.result();
}

// the checks of one file and one step; E: the engine module (or a broken copy). Returns the result row.
async function checkOne(E, name, bytes, k, { piece } = {}) {
  const before = readGains(bytes);
  let r;
  try { r = await change(E, bytes, k, piece); } catch (e) { ok(false, `${name} ${k}: threw ${e && e.code || e}`); return null; }
  const after = readGains(r.out);
  ok(r.out.length === bytes.length, `${name} ${k}: size ${r.out.length} != ${bytes.length}`);
  ok(after.frames === before.frames && after.info === before.info, `${name} ${k}: frames ${after.frames}/${after.info} != ${before.frames}/${before.info}`);
  const exp = before.gains.map((g) => want(g, k));
  ok(after.gains.length === exp.length && after.gains.every((g, i) => g === exp[i]), `${name} ${k}: gains not as the rule gives them (first differs at ${after.gains.findIndex((g, i) => g !== exp[i])})`);
  const held = before.gains.filter((g) => heldBy(g, k)).length;
  ok(r.counts.held === held, `${name} ${k}: held ${r.counts.held} != ${held}`);
  ok(r.counts.frames === before.frames, `${name} ${k}: engine frames ${r.counts.frames} != ${before.frames}`);
  ok(after.crcOk === before.crcOk && after.crcBad === before.crcBad, `${name} ${k}: CRC right/wrong ${after.crcOk}/${after.crcBad} != ${before.crcOk}/${before.crcBad}`);
  // bytes that differ: only where a gain value or a CRC is (each changed gain moves at most two bytes, each CRC two)
  let differ = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== r.out[i]) differ++;
  const changedGains = before.gains.filter((g, i) => g !== exp[i]).length;
  ok(differ <= 2 * changedGains + 2 * before.crcOk + 2 * before.crcBad, `${name} ${k}: ${differ} bytes differ for ${changedGains} gains`);
  // taken away again: the original bytes, when nothing stopped
  let undo = '';
  if (!held) {
    const back = await change(E, r.out, -k);
    undo = sameBytes(back.out, bytes) ? 'same' : 'DIFFERENT';
    ok(undo === 'same', `${name} ${k}: ${-k} steps on the copy did not give the original back`);
  }
  return { name, k, frames: r.counts.frames, gains: before.gains.length, changed: r.counts.changed, held, differ, crc: before.crcOk + before.crcBad, undo, out: r.out, counts: r.counts, range: r.range };
}

// ---------- A: made-up frames ----------
const KINDS = [
  { version: 1, mono: false, crc: false }, { version: 1, mono: false, crc: true }, { version: 1, mono: true, crc: true },
  { version: 2, mono: false, crc: false }, { version: 2, mono: true, crc: true }, { version: 2.5, mono: true, crc: false },
];
const GAINS = [0, 1, 2, 128, 250, 255, 200, 3];
async function partA(E) {
  for (const kd of KINDS) {
    const b = frames({ ...kd, gains: GAINS, n: 12, info: true, infoCrc: kd.crc }); // (the Info frame with a CRC when the frames have one: its tag 6 bytes in)
    // (their main data is zero: the page's decoder finds every sample silent, the page's "silent" lines)
    if (E === ENG) { const p = decodePeak(b); ok(p.peak === 0 && p.frames > 0, `made v${kd.version}: decoded peak ${p.peak} over ${p.frames} frames, not silence`); }
    const name = `made v${kd.version}${kd.mono ? ' mono' : ''}${kd.crc ? ' crc' : ''}`;
    for (const k of [1, 4, 5, -1, -3, 6, 40, -40]) { // (5: 250 reaches 255 exactly, which is not held; 6 is)
      const whole = await checkOne(E, name, b, k);
      if (!whole) continue;
      for (const piece of [1, 7, 300, 4096]) { const p = await change(E, b, k, piece); ok(sameBytes(p.out, whole.out), `${name} ${k}: pieces of ${piece} bytes differ from one pass`); }
      if (E === ENG) rows.push(row('A', whole));
    }
  }
  // inside tags, with junk between frames, and cut off: every frame still found, nothing in the tags touched
  const core = frames({ version: 1, crc: true, gains: [150, 151], n: 30, info: true });
  // the junk holds a frame header that no frame follows (taken as a frame, 417 bytes of the next frames would be changed)
  const junk = Uint8Array.from({ length: 100 }, (_, i) => (i % 3 ? 0xff : 0xfb));
  junk.set([0xff, 0xfb, 0x90, 0x64], 40);
  const junky = cat(core.subarray(0, 417 * 5), junk, core.subarray(417 * 5));
  const tagged = cat(id3v2(200), junky, ape(), id3v1());
  const r = await checkOne(E, 'made tags+junk', tagged, 5);
  if (r) {
    ok(sameBytes(r.out.subarray(0, 210), tagged.subarray(0, 210)), 'tags+junk: the ID3v2 tag changed');
    ok(sameBytes(r.out.subarray(tagged.length - 200), tagged.subarray(tagged.length - 200)), 'tags+junk: the end tags changed');
    ok(r.counts.skipped === 100, `tags+junk: ${r.counts.skipped} bytes skipped, not 100`);
    if (E === ENG) rows.push(row('A', r));
  }
  // frames whose CRC is wrong already (every third): they keep the same mismatch, the right ones stay right, and taking
  // the steps away gives the original bytes back
  const bad = frames({ version: 1, crc: true, gains: [140, 141, 142, 143], n: 30 });
  for (let f = 0; f < 30; f += 3) bad[f * 417 + 5] ^= 0x5a;
  const w = await checkOne(E, 'made wrong CRCs', bad, 6);
  if (w) { ok(readGains(w.out).crcBad === 10, 'wrong CRCs: not 10 wrong after the change'); if (E === ENG) rows.push(row('A', w)); }
  // a VBRI frame first (Fraunhofer's encoder): left as it is, not counted as audio
  const vbri = await checkOne(E, 'made VBRI', frames({ version: 1, gains: [150, 151], n: 12, info: 'VBRI' }), 4);
  if (vbri) { ok(vbri.counts.info === 1 && vbri.counts.frames === 12, `VBRI: ${vbri.counts.info} info frames, ${vbri.counts.frames} audio frames`); if (E === ENG) rows.push(row('A', vbri)); }
  // an ID3v2.4 tag with its footer at the start, Lyrics3 v2 and ID3v1 at the end: the audio range is the frames only
  const core2 = frames({ version: 1, crc: true, gains: [150, 151], n: 20, info: true, infoCrc: true });
  const head4 = id3v2(150, { footer: true }), lyr = lyrics3(), v1 = id3v1();
  const t4 = cat(head4, core2, lyr, v1), end4 = t4.length - lyr.length - v1.length;
  const r4 = await checkOne(E, 'made ID3v2.4 footer + Lyrics3', t4, 5);
  if (r4) {
    ok(r4.range.start === head4.length && r4.range.end === end4, `ID3v2.4 + Lyrics3: audio range ${r4.range.start}-${r4.range.end}, not ${head4.length}-${end4}`);
    ok(r4.counts.skipped === 0, `ID3v2.4 + Lyrics3: ${r4.counts.skipped} bytes skipped, not 0`);
    ok(sameBytes(r4.out.subarray(0, head4.length), head4) && sameBytes(r4.out.subarray(end4), cat(lyr, v1)), 'ID3v2.4 + Lyrics3: a tag changed');
    if (E === ENG) rows.push(row('A', r4));
  }
  // an ID3v2 tag between frames (joined files) whose body holds three frames: the tag is passed over whole and its bytes
  // stay as they are, in one pass and in pieces (the tag then ends in a later piece)
  const fake = frames({ version: 1, gains: [100], n: 3 }), mid = id3v2(0, { body: fake });
  const pA = frames({ version: 1, gains: [150, 151], n: 10, info: true }), pB = frames({ version: 1, gains: [160, 161], n: 10 });
  const joined = cat(pA, mid, pB), nA = readGains(pA).gains.length, nB = readGains(pB).gains.length;
  for (const piece of [1 << 20, 7, 300]) {
    let m;
    try { m = await change(E, joined, 4, piece); } catch (e) { ok(false, `ID3v2 between frames: threw ${e && e.code || e}`); continue; }
    ok(m.out.length === joined.length && sameBytes(m.out.subarray(pA.length, pA.length + mid.length), mid), `ID3v2 between frames (pieces of ${piece}): the tag's bytes changed`);
    ok(m.counts.frames === 20 && m.counts.skipped === mid.length, `ID3v2 between frames (pieces of ${piece}): ${m.counts.frames} frames, ${m.counts.skipped} bytes skipped, not 20 and ${mid.length}`);
    const gA = readGains(m.out.subarray(0, pA.length)).gains, gB = readGains(m.out.subarray(pA.length + mid.length)).gains;
    ok(gA.length === nA && gB.length === nB && gA.every((x, i) => x === [154, 155][i % 2]) && gB.every((x, i) => x === [164, 165][i % 2]), `ID3v2 between frames (pieces of ${piece}): gains not +4`);
  }
}
const ENG = await import(pathToFileURL(ENGINE).href);

// ---------- B: the committed files and those made from them ----------
const MADE = path.join(TMP, 'made');
execFileSync(process.execPath, [path.join(SITE, 'tests/mp3-gain-make.mjs'), MADE]);
const madeFiles = fs.readdirSync(MADE).filter((f) => f.endsWith('.mp3')).sort();
const REFUSE = { 'r-empty.mp3': 'empty', 'r-wav.mp3': 'other', 'r-m4a.mp3': 'other', 'r-tag-only.mp3': 'no-frames', 'r-free.mp3': 'free', 'r-sync.mp3': 'not-mp3', 'r-mp2.mp3': 'layer12' };
async function partB(E, { quick = false } = {}) {
  for (const f of madeFiles) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(MADE, f)));
    if (REFUSE[f]) { const code = await refused(E, bytes); ok(code === REFUSE[f], `${f}: refused as ${code}, not ${REFUSE[f]}`); if (E === ENG) rows.push({ part: 'B', name: f, k: '', refused: code }); continue; }
    for (const k of quick ? [4, -9] : STEPS) {
      const r = await checkOne(E, f, bytes, k);
      if (!r) continue;
      // the decoded loudest sample of the copy: the original's times 2^(k/4) (no gain stopped; every frame whole)
      if (!r.held && !quick) {
        const a = decodePeak(bytes, r.range.start, r.range.end), c = decodePeak(r.out, r.range.start, r.range.end);
        if (a.peak > 0) ok(Math.abs(c.peak / a.peak - 2 ** (k / 4)) < 1e-5, `${f} ${k}: decoded peak ratio ${c.peak / a.peak}, not ${2 ** (k / 4)}`);
        r.peakRatio = a.peak > 0 ? (c.peak / a.peak).toFixed(6) : '';
      }
      if (E === ENG) rows.push(row('B', r));
    }
  }
}
const row = (part, r) => ({ part, name: r.name, k: r.k, frames: r.frames, gains: r.gains, changed: r.changed, held: r.held, differ: r.differ, crc: r.crc, undo: r.undo, peakRatio: r.peakRatio || '', ffPeak: r.ffPeak || '', ffRms: r.ffRms || '', ourPeak: r.ourPeak || '', peakDiff: r.peakDiff || '', overOurs: r.overOurs ?? '', overFf: r.overFf ?? '', crcErrors: r.crcErrors ?? '', outside: r.outside ?? '', refused: '' });

// ---------- C: LAME and ffmpeg ----------
const ffDecode = (file) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  const a = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length >> 2);
  let peak = 0, sum = 0, over = 0;
  for (const x of a) { const l = Math.abs(x); if (l > peak) peak = l; if (l > 1) over++; sum += x * x; }
  return { peak, rms: Math.sqrt(sum / Math.max(1, a.length)), over, n: a.length };
};
const crcErrors = (file) => (spawnSync('ffmpeg', ['-v', 'error', '-err_detect', 'crccheck', '-i', file, '-f', 'null', '-']).stderr.toString().match(/CRC mismatch/g) || []).length;
async function partC() {
  if (!FF) { console.log('C: lame or ffmpeg not installed: the LAME/ffmpeg files are not checked'); return; }
  const dir = path.join(TMP, 'lame');
  execFileSync('bash', [path.join(RES, 'make_samples.sh'), dir], { stdio: 'ignore' });
  const IN = path.join(dir, 'in');
  for (const f of fs.readdirSync(IN).filter((x) => x.endsWith('.mp3')).sort()) {
    const file = path.join(IN, f), bytes = new Uint8Array(fs.readFileSync(file));
    if (f.startsWith('x')) { const code = await refused(ENG, bytes); ok(['other', 'layer12', 'no-frames', 'not-mp3'].includes(code), `${f}: refused as ${code}`); rows.push({ part: 'C', name: f, k: '', refused: code }); continue; }
    const a = ffDecode(file), crc0 = crcErrors(file);
    { // the room the page says (loudestSteps), for a file not over full scale already: none over at it, some one step past it
      const { loudestSteps } = ENG, rg = (await ENG.scanBlob(new Blob([bytes]))).range, p = decodePeak(bytes, rg.start, rg.end), L = loudestSteps(p.peak), was = overAt(p.firstOver, 0);
      if (p.peak > 0 && !was) ok(overAt(p.firstOver, L) === 0 && overAt(p.firstOver, L + 1) > 0, `${f}: room ${L} steps, over at it ${overAt(p.firstOver, L)}, one past ${overAt(p.firstOver, L + 1)}`);
    }
    for (const k of STEPS) {
      const r = await checkOne(ENG, f, bytes, k);
      if (!r) continue;
      const out = path.join(dir, `${f}.${k}.mp3`);
      fs.writeFileSync(out, r.out);
      const c = ffDecode(out);
      r.ffPeak = a.peak ? (c.peak / a.peak).toFixed(6) : ''; r.ffRms = a.rms ? (c.rms / a.rms).toFixed(6) : '';
      // (ffmpeg's decoder is compared up to 2 times full scale: past it, on m13-loud at +13 steps, 12 times full scale,
      // its peak and RMS came out 3 % over the ratio while the page's decoder kept it; and where the sample rate changes
      // part way (m23-joined) ffmpeg's output is resampled to one rate, so its samples are not those of the frames)
      const near = a.peak * 2 ** (k / 4) <= 2 && r.counts.kinds === 1;
      if (!r.held && !r.counts.cut && a.peak && near) {
        ok(Math.abs(c.peak / a.peak - 2 ** (k / 4)) < 1e-4, `${f} ${k}: ffmpeg peak ratio ${r.ffPeak}`);
        ok(Math.abs(c.rms / a.rms - 2 ** (k / 4)) < 1e-4, `${f} ${k}: ffmpeg RMS ratio ${r.ffRms}`);
      }
      r.crcErrors = crcErrors(out);
      ok(r.crcErrors <= crc0, `${f} ${k}: ffmpeg CRC errors ${r.crcErrors} (original ${crc0})`);
      if (PY) { const d = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), 'diff', file, out], { encoding: 'utf8' })); r.outside = d.outside; ok(d.same_length && d.outside === 0, `${f} ${k}: check.py ${JSON.stringify(d)}`); }
      // the page's decoder against ffmpeg's: the loudest sample, and the samples over full scale at k steps
      const ours = (() => { const p = peakReader(new WebAssembly.Instance(WASM, {})); p.reset(0); p.push(bytes.subarray(r.range.start, r.range.end), true); return p.result(); })();
      r.ourPeak = ours.peak.toFixed(6);
      r.peakDiff = a.peak ? ((ours.peak - a.peak) / a.peak).toExponential(2) : '';
      if (a.peak) ok(Math.abs(ours.peak - a.peak) / a.peak < 1e-4, `${f}: decoder peak ${ours.peak} vs ffmpeg ${a.peak}`);
      if (!r.held && !r.counts.cut && near) {
        r.overOurs = overAt(ours.firstOver, k); r.overFf = c.over;
        ok(Math.abs(r.overOurs - r.overFf) <= Math.max(2, 0.001 * r.overFf), `${f} ${k}: over full scale ${r.overOurs} (page) vs ${r.overFf} (ffmpeg)`);
      }
      rows.push(row('C', r));
      fs.rmSync(out);
    }
  }
}

// ---------- E: time in step with the input ----------
async function partE() {
  await linear(ok, { name: 'bytes that are not frames before the first frame', make: (n) => { const b = cat(Uint8Array.from({ length: n }, (_, i) => (i % 2 ? 0xfb : 0xff)), frames({ n: 5 })); return () => refused(ENG, b); } });
  await linear(ok, { name: 'frames', make: (n) => { const b = frames({ n: Math.ceil(n / 417), gains: [150] }); return () => change(ENG, b, 3); } });
}

// ---------- mutations ----------
// each: [what, search, replace] on src/mp3-gain.js or src/mp3-frames.js; the copy must fail a check of A or B
const MUTATIONS = [
  ['global_gain one bit early', 'const bit = before + p * per + 21', 'const bit = before + p * per + 20'],
  ['CRC not written again', "if (h.crc && changed) {", 'if (false) {'],
  ['a wrong CRC made right', 'const c = crc16(b, i, so, side) ^ wrong;', 'const c = crc16(b, i, so, side);'],
  ['255 wraps round', 'if (n > 255) { n = 255;', 'if (n > 255) { n &= 255;'],
  ['0 gets the steps too', "if (g === 0) { st.zeros++; continue; }", 'if (g === 0) { st.zeros++; }'],
  ['held at 1 instead of 0', 'else if (n < 1 && k) { n = 0;', 'else if (n < 1 && k) { n = 1;'],
  ['the Info frame changed', 'if (st.frames === 0 && st.info === 0 && infoFrame(b, i, h, side)) { st.info++; return; }', ''],
  ['MPEG-2 parts as MPEG-1', 'const PART = { 1: 59, 2: 63 };', 'const PART = { 1: 59, 2: 59 };'],
  ['one granule in MPEG-1', 'const parts = (v === 1 ? 2 : 1) * h.channels', 'const parts = 1 * h.channels'],
  ['the APE tag read as audio', "if (ascii(f, 0, 8) === 'APETAGEX') {", 'if (false) {'],
  ['ID3v1 read as audio', "if (end - start >= 128 && ascii(await at(128), 0, 3) === 'TAG') { end -= 128; ends.push('id3v1'); continue; }", ''],
  ['a piece walked twice', 'carry = b.subarray(done); base += done;', 'carry = b.subarray(Math.max(0, done - 1)); base += Math.max(0, done - 1);'],
  ['no frame check after junk', 'let ok = base + i === st.expect;', 'let ok = true;'],
  ['steps added twice', 'let n = g + k;', 'let n = g + 2 * k;'],
  // (review 2026-12-11: five branches no check reached, and the ID3v2 tag between frames)
  ['the Info tag after a CRC not seen', 'for (const o of [4 + side, 6 + side])', 'for (const o of [4 + side])'],
  ['no VBRI check', "return ascii(b, i + 36, 4) === 'VBRI';", 'return false;'],
  ['the ID3v2.4 footer not passed over', 'start += 10 + n + (h[3] === 4 && h[5] & 0x10 ? 10 : 0);', 'start += 10 + n;'],
  ['255 reached exactly counted as held', 'if (n > 255) { n = 255;', 'if (n >= 255) { n = 255;'],
  ['Lyrics3 read as audio', "if (ascii(f, 6, 9) === 'LYRICS200' && /^\\d{6}$/.test(ascii(f, 0, 6))) {", 'if (false) {'],
  ['an ID3v2 tag between frames walked', 'if (b[i] === 0x49) {', 'if (false) {'],
];
// (the frame walk itself is in src/mp3-frames.js, shared with Join MP3 Without Re-encoding since 2026-12-12: a mutation
// whose text is there is made in a copy of that file, and a copy of the engine imports the copy)
const FRAMES = path.join(SITE, 'src/mp3-frames.js');
async function mutations() {
  const src = fs.readFileSync(ENGINE, 'utf8'), fsrc = fs.readFileSync(FRAMES, 'utf8'), out = [];
  for (const [what, a, b] of MUTATIONS) {
    const inEngine = src.includes(a), inFrames = fsrc.includes(a);
    if (!inEngine && !inFrames) { ok(false, `mutation "${what}": its text is not in the engine or src/mp3-frames.js`); continue; }
    const f = path.join(path.dirname(ENGINE), `.mp3-gain-mutant-${process.pid}.js`);
    const ff = path.join(path.dirname(ENGINE), `.mp3-frames-mutant-${process.pid}.js`);
    if (inEngine) fs.writeFileSync(f, src.replace(a, b));
    else {
      fs.writeFileSync(ff, fsrc.replace(a, b));
      const g = src.replace("from './mp3-frames.js'", `from './${path.basename(ff)}'`);
      ok(g !== src, 'the engine imports src/mp3-frames.js (the mutation harness relies on it)');
      fs.writeFileSync(f, g);
    }
    const before = fail, kept = fails.length;
    let caught = false;
    try {
      const M = await import(pathToFileURL(f).href + `?m=${encodeURIComponent(what)}`);
      const f0 = fail;
      await partA(M); await partB(M, { quick: true });
      caught = fail > f0;
    } catch { caught = true; } finally { fs.rmSync(f, { force: true }); fs.rmSync(ff, { force: true }); }
    // the mutant's failures are what was wanted: not counted
    fail = before; fails.length = kept;
    out.push(`${caught ? 'caught' : 'MISSED'}: ${what}`);
    ok(caught, `mutation not caught: ${what}`);
  }
  return out;
}

await partA(ENG);
await partB(ENG);
await partC();
await partE();
const muts = argv.includes('--no-mutations') ? [] : await mutations();
if (csvAt) {
  const cols = ['part', 'name', 'k', 'frames', 'gains', 'changed', 'held', 'differ', 'crc', 'undo', 'peakRatio', 'ffPeak', 'ffRms', 'ourPeak', 'peakDiff', 'overOurs', 'overFf', 'crcErrors', 'outside', 'refused'];
  fs.writeFileSync(csvAt, [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n') + '\n');
}
fs.rmSync(TMP, { recursive: true, force: true });
const by = (p) => rows.filter((r) => r.part === p && r.k !== '').length;
console.log(`mp3-gain: A made-up ${by('A')} changes, B test files ${by('B')} changes and ${rows.filter((r) => r.part === 'B' && r.refused).length} refusals, C LAME/ffmpeg ${by('C')} changes${FF ? '' : ' (not run)'}; undo checked ${rows.filter((r) => r.undo === 'same').length}`);
for (const m of muts) console.log('  ' + m);
console.log(`${pass} passed, ${fail} failed`);
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fail ? 1 : 0);
