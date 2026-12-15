#!/usr/bin/env node
// The MKV to MP4 engine (src/mkv-remux.js, src/mp4-write.js) in Node, checked by readers that are not the engine:
//   - made-up Matroska files from research/mkv-to-mp4/make_samples.mjs (written apart from the engine, each with a
//     manifest of every frame's time, size and SHA-256);
//   - every MP4 written (both layouts: 'inplace' and 'compact') read again by research/mkv-to-mp4/check_mp4.py (Python
//     standard library): the tracks carried are those the table says, in order; every sample's bytes (SHA-256) and
//     size are the frame's, in order; every presentation time after the edit list is the Matroska time (exact, or
//     within half a tick for laced frames spread without a DefaultDuration); key frames are the sync samples; the
//     codec setup boxes hold the Matroska CodecPrivate (or the values the spec gives for AC-3, E-AC-3, Opus); text
//     subtitles hold the lines and their start and end times;
//   - inplace: the media data after the text samples is the original's bytes (SHA-256 of the span); compact: it holds
//     only the carried frames;
//   - with ffprobe installed: codec tags, channels, rates, sizes, packet sizes and times, key flags (ffprobe only reads;
//     without it that part is skipped and said);
//   - the checks are first shown to fail on broken MP4s (a sample byte, a time step, a size changed);
//   - files to refuse, each with its code and a sentence with its numbers; each limit at its value (taken) and one under
//     it (refused); a 5 GiB file made when read (64-bit chunk offsets and media data size); Stop; progress; the text
//     subtitle loop timed in CPU time against inputs 3 times longer.
// Usage: node tests/mkv-mp4.mjs
import './tmp-root.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = await import(pathToFileURL(path.join(SITE, 'src/mkv-remux.js')).href);
const G = await import(pathToFileURL(path.join(SITE, 'research/mkv-to-mp4/make_samples.mjs')).href);
const CHECK = path.join(SITE, 'research/mkv-to-mp4/check_mp4.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkv-mp4-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let failures = 0, checks = 0;
const fail = (msg) => { failures++; console.log('FAIL ' + msg); };
const ok = (cond, msg) => { checks++; if (!cond) fail(msg); return cond; };

const py = (file, extra = []) => {
  const r = spawnSync('python3', ['-I', CHECK, file, ...extra], { encoding: 'utf8', maxBuffer: 1 << 28 });
  try { return JSON.parse(r.stdout); } catch { return { error: 'checker output: ' + (r.stderr || r.stdout).slice(0, 300) }; }
};
const hasFfprobe = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' }).status === 0;
const ffprobe = (file) => {
  const r = spawnSync('ffprobe', ['-v', 'quiet', '-show_entries', 'stream=index,codec_tag_string,channels,sample_rate,width,height:stream_tags=language:packet=stream_index,pts_time,size,flags', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return JSON.parse(r.stdout || '{}');
};
// "num/den" against a number of nanoseconds: the difference in ns
const diffNs = (frac, ns) => { const [a, b] = frac.split('/').map(BigInt); return Math.abs(Number(a - BigInt(Math.round(ns * 1000)) * b / 1000n) / Number(b)); };

const ENTRY = { 'V_MPEG4/ISO/AVC': ['avc1', 'avcC'], 'V_MPEGH/ISO/HEVC': ['hvc1', 'hvcC'], 'V_AV1': ['av01', 'av1C'], 'A_AAC': ['mp4a', 'esds'], 'A_AAC/MPEG4/LC': ['mp4a', 'esds'],
  'A_MPEG/L3': ['mp4a', 'esds'], 'A_AC3': ['ac-3', 'dac3'], 'A_EAC3': ['ec-3', 'dec3'], 'A_OPUS': ['Opus', 'dOps'], 'A_FLAC': ['fLaC', 'dfLa'], 'S_TEXT/UTF8': ['tx3g', 'ftab'] };
const B_T = { ger: 'deu', fre: 'fra', dut: 'nld' };
// the values the codec setup boxes must hold, from the specs and the sample generator's constants (not from the engine)
function pack(fields) { let bits = ''; for (const [v, n] of fields) bits += v.toString(2).padStart(n, '0'); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))).toString('hex'); }
const DAC3 = pack([[0, 2], [8, 5], [0, 3], [7, 3], [1, 1], [20 >> 1, 5], [0, 5]]);                     // ETSI TS 102 366 F.4
const DEC3 = pack([[1536 * 8 * 48000 / 1536 / 1000, 13], [0, 3], [0, 2], [16, 5], [0, 1], [0, 1], [0, 3], [7, 3], [1, 1], [0, 3], [0, 4], [0, 1]]); // F.6
const DOPS = '00' + '02' + '0138' + '0000bb80' + '0000' + '00';                                          // Opus in ISOBMFF 4.3.2
const stripMarks = (s) => s.replace(/<\/?(?:i|b|u|s|font)\b[^>]*>/gi, '').replace(/\r\n?/g, '\n');

// compares one written MP4 with the sample's manifest; returns the problems found
function compare(name, mp4, chk, man, plan, opts = {}) {
  const probs = [];
  const p = (m) => probs.push(`${name}: ${m}`);
  if (chk.error) { p('checker: ' + chk.error); return probs; }
  const want = Object.entries(man.tracks).filter(([, t]) => t.carry);
  if (chk.tracks.length !== want.length) p(`tracks ${chk.tracks.length}, want ${want.length}`);
  // the tracks a player turns on (tkhd flag 1): every video; of the audio tracks the first default one, else the
  // first; of the subtitles the first default one, else the first forced one, else none (MKV FlagDefault and FlagForced)
  const on = new Set();
  for (const [kind, orForced] of [['audio', false], ['subtitle', true]]) {
    const g = want.filter(([, t]) => t.kind === kind);
    const pick = g.find(([, t]) => t.isDefault) || (orForced ? g.find(([, t]) => t.forced) : g[0]);
    if (pick) on.add(pick[0]);
  }
  want.forEach(([num, t], k) => {
    const c = chk.tracks[k]; if (!c) return;
    const enabled = (c.tkhd.flags & 1) === 1;
    if (enabled !== (t.kind === 'video' || on.has(num))) p(`track ${num}: enabled ${enabled}, want ${!enabled}`);
    // the shown size in the track header: the display size when the MKV gives one, else the stored size; 0 for sound and text
    const sw = t.kind === 'video' ? (t.dw || t.width) : 0, sh = t.kind === 'video' ? (t.dh || t.height) : 0;
    if (t.width !== undefined && (c.tkhd.width !== sw || c.tkhd.height !== sh)) p(`track ${num}: tkhd size ${c.tkhd.width}x${c.tkhd.height}, want ${sw}x${sh}`);
    // the media duration is the sum of the sample durations
    if (c.mdhd.duration !== c.sumDeltas) p(`track ${num}: mdhd duration ${c.mdhd.duration}, sample durations add up to ${c.sumDeltas}`);
    const [etype, cbox] = ENTRY[t.codec];
    if (c.entry.type !== etype) p(`track ${num}: entry ${c.entry.type}, want ${etype}`);
    if (!(cbox in c.entry.boxes)) p(`track ${num}: no ${cbox}`);
    const cfg = c.entry.boxes[cbox] || '';
    if (['avcC', 'hvcC', 'av1C'].includes(cbox) && cfg !== t.priv) p(`track ${num}: ${cbox} is not the CodecPrivate`);
    if (cbox === 'esds' && t.priv && !cfg.includes('05' + (t.priv.length / 2).toString(16).padStart(2, '0') + t.priv)) p(`track ${num}: esds lacks the AudioSpecificConfig`);
    if (cbox === 'esds' && t.codec === 'A_MPEG/L3' && !/04[0-9a-f]{2}6b15/.test(cfg)) p(`track ${num}: esds objectTypeIndication is not MPEG-1 audio`);
    if (cbox === 'dac3' && cfg !== DAC3) p(`track ${num}: dac3 ${cfg}, want ${DAC3}`);
    if (cbox === 'dec3' && cfg !== DEC3) p(`track ${num}: dec3 ${cfg}, want ${DEC3}`);
    if (cbox === 'dOps' && cfg !== DOPS) p(`track ${num}: dOps ${cfg}, want ${DOPS}`);
    if (cbox === 'dfLa' && !cfg.endsWith(t.priv.slice(8 + 8))) p(`track ${num}: dfLa does not end with the STREAMINFO`);
    const lang = t.language ? (B_T[t.language] || t.language) : 'eng';
    if (c.mdhd.language !== lang) p(`track ${num}: language ${c.mdhd.language}, want ${lang}`);
    if ((c.elng || null) !== (t.bcp47 || null)) p(`track ${num}: elng ${c.elng}, want ${t.bcp47}`);
    if ((t.name || '') !== c.name) p(`track ${num}: name "${c.name}", want "${t.name}"`);
    if (t.kind === 'subtitle') {
      const lines = c.samples.filter((s) => s.text !== '');
      if (lines.length !== t.texts.length) { p(`track ${num}: ${lines.length} lines, want ${t.texts.length}`); return; }
      t.texts.forEach((x, i) => {
        if (lines[i].text !== stripMarks(x.text)) p(`track ${num} line ${i}: "${lines[i].text}" want "${stripMarks(x.text)}"`);
        if (diffNs(lines[i].ns, x.start) !== 0) p(`track ${num} line ${i}: start ${lines[i].ns}, want ${x.start}`);
        if (x.end !== null && diffNs(lines[i].endns, x.end) !== 0) p(`track ${num} line ${i}: end ${lines[i].endns}, want ${x.end}`);
      });
      // the gaps: empty samples, the track starting at 0 and without overlaps
      let at = '0/1';
      for (const s of c.samples) { if (s.ns !== at && diffNs(s.ns, Number(at.split('/')[0]) / Number(at.split('/')[1])) > 0) { p(`track ${num}: a gap or overlap at ${s.ns}`); break; } at = s.endns; }
      return;
    }
    if (c.samples.length !== t.frames.length) { p(`track ${num}: ${c.samples.length} samples, want ${t.frames.length}`); return; }
    const tickNs = 1e9 / c.mdhd.timescale;
    let bad = 0;
    // the end of the last frame, when the sample knows it (a FLAC block's length from its header)
    if (t.endNs !== undefined && c.samples.length && diffNs(c.samples[c.samples.length - 1].endns, t.endNs) !== 0) p(`track ${num}: ends at ${c.samples[c.samples.length - 1].endns} ns, want ${t.endNs}`);
    t.frames.forEach((f, i) => {
      const s = c.samples[i];
      if (s.size !== f.size || s.sha !== f.sha) { if (bad++ < 3) p(`track ${num} frame ${i}: bytes differ (size ${s.size}/${f.size})`); }
      const tol = f.laced ? (opts.lacedTolNs || 0) : 0;
      const d = diffNs(s.ns, f.ns);
      // the frame's time rounded to the track's unit (a codec delay or laced frame that is not a whole tick): half a tick
      if (d > Math.max(tol, tickNs / 2)) { if (bad++ < 3) p(`track ${num} frame ${i}: time ${s.ns} ns, want ${f.ns}`); }
      else if (d > tol && !(t.codec === 'A_OPUS' || f.laced)) { if (bad++ < 3) p(`track ${num} frame ${i}: time ${s.ns} ns not exact, want ${f.ns}`); }
      if (t.kind === 'video' && s.sync !== f.key) { if (bad++ < 3) p(`track ${num} frame ${i}: sync ${s.sync}, want ${f.key}`); }
    });
  });
  if (plan && mp4) {
    const payload = mp4.subarray(chk.mdat.start, chk.mdat.end);
    if (plan.layout === 'inplace' && opts.original && sha(payload.subarray(plan.generated.length)) !== sha(opts.original.subarray(plan.spanStart, plan.spanEnd))) p('inplace: the media data is not the original\'s bytes');
    if (plan.layout === 'compact') {
      const n = want.filter(([, t]) => t.kind !== 'subtitle').reduce((a, [, t]) => a + t.frames.reduce((x, f) => x + f.size, 0), 0);
      if (payload.length !== plan.generated.length + n) p(`compact: media data ${payload.length} bytes, want ${plan.generated.length + n}`);
      // the frames copied in the order they lie in the MKV (tracks stay interleaved as in the file)
      const o = plan.order.off; for (let i = 1; i < plan.order.n; i++) if (!(o[i] > o[i - 1])) { p(`compact: frame ${i} at ${o[i]} comes after ${o[i - 1]}`); break; }
    }
    if (mp4.length !== plan.size) p(`file ${mp4.length} bytes, plan says ${plan.size}`);
  }
  return probs;
}
function ffCompare(name, file, man, chk) {
  const probs = [], f = ffprobe(file), want = Object.entries(man.tracks).filter(([, t]) => t.carry);
  const p = (m) => probs.push(`${name} (ffprobe): ${m}`);
  if (!f.streams || f.streams.length !== want.length) { p(`streams ${f.streams && f.streams.length}, want ${want.length}`); return probs; }
  want.forEach(([num, t], k) => {
    const s = f.streams[k];
    if (s.codec_tag_string !== ENTRY[t.codec][0]) p(`stream ${k}: tag ${s.codec_tag_string}`);
    if (t.codec === 'A_AC3' || t.codec === 'A_EAC3') { if (s.channels !== 6 || s.sample_rate !== '48000') p(`stream ${k}: ${s.channels} channels at ${s.sample_rate}`); }
    if (t.kind === 'subtitle') return;
    const pk = f.packets.filter((x) => x.stream_index === k);
    if (pk.length !== t.frames.length) { p(`stream ${k}: ${pk.length} packets, want ${t.frames.length}`); return; }
    let bad = 0;
    t.frames.forEach((fr, i) => {
      if (Number(pk[i].size) !== fr.size && bad++ < 3) p(`stream ${k} packet ${i}: size ${pk[i].size}/${fr.size}`);
      // pts_time has 6 decimals: 1 µs, and half a tick of the track's unit for laced frames and the codec delay
      const half = chk && !chk.error ? 5e8 / chk.tracks[k].mdhd.timescale : 0;
      if (Math.abs(Number(pk[i].pts_time) * 1e9 - fr.ns) > 1000 + (fr.laced || t.codec === 'A_OPUS' ? half : 0) && bad++ < 3) p(`stream ${k} packet ${i}: pts ${pk[i].pts_time}, want ${fr.ns / 1e9}`);
      if (t.kind === 'video' && pk[i].flags.startsWith('K') !== fr.key && bad++ < 3) p(`stream ${k} packet ${i}: key ${pk[i].flags}`);
    });
  });
  return probs;
}

async function convert(file, layout, opts = {}) {
  const m = await R.openMkv(file, opts);
  const sc = await R.scanMkv(file, m, opts);
  const plan = await R.planMp4(file, m, sc, { layout, ...opts });
  let bytes;
  if (layout === 'inplace') bytes = new Uint8Array(await R.mp4Blob(file, plan).arrayBuffer());
  else { const parts = []; for await (const c of R.compactChunks(file, plan, { win: 4096 })) parts.push(c); bytes = new Uint8Array(Buffer.concat(parts)); }
  return { m, sc, plan, bytes };
}

// ---------- 1. the made-up files, both layouts ----------
const all = G.samples(), results = [];
for (const [name, s] of Object.entries(all)) {
  const inPath = path.join(tmp, name + '.mkv'); fs.writeFileSync(inPath, s.bytes);
  const file = await fs.openAsBlob(inPath);
  for (const layout of ['inplace', 'compact']) {
    let r;
    try { r = await convert(file, layout); } catch (e) { fail(`${name} ${layout}: ${e.code || e.message} ${R.explain(e)}`); continue; }
    // the table says what is carried before any frame is copied
    const tab = R.carryTable(r.m);
    for (const row of tab) ok(row.carry === s.manifest.tracks[row.number].carry, `${name}: track ${row.number} (${row.codec}) carry ${row.carry}`);
    for (const row of tab) if (!row.carry) ok(R.explainRow(row).length > 10 && row.why !== null, `${name}: track ${row.number} has no reason`);
    const out = path.join(tmp, `${name}-${layout}.mp4`); fs.writeFileSync(out, r.bytes);
    const chk = py(out);
    const probs = compare(`${name} ${layout}`, r.bytes, chk, s.manifest, r.plan, { original: s.bytes, lacedTolNs: s.lacedTolNs });
    checks++; for (const x of probs) fail(x);
    if (hasFfprobe) { const fp = ffCompare(`${name} ${layout}`, out, s.manifest, chk); checks++; for (const x of fp) fail(x); }
    if (s.unknownTrack) ok(r.sc.info.unknownTrack === s.unknownTrack, `${name}: blocks of an unknown track counted ${r.sc.info.unknownTrack}`);
    const frames = Object.values(s.manifest.tracks).filter((t) => t.carry).reduce((a, t) => a + t.frames.length + t.texts.length, 0);
    results.push({ name, layout, in: s.bytes.length, out: r.bytes.length, tracksIn: r.m.tracks.length, tracksOut: r.plan.tracks.length, frames, bytesMatch: probs.length === 0 ? 'yes' : 'no', ffprobe: hasFfprobe ? 'checked' : 'not installed' });
  }
}
console.log(hasFfprobe ? 'ffprobe: found, used to read the MP4s' : 'ffprobe: not installed, that part skipped');

// the table of the full file: what the page will say before converting
{
  const m = await R.openMkv(new Blob([all.full.bytes]));
  ok(m.chapters === 2 && m.attachments === 1, `full: chapters ${m.chapters}, attachments ${m.attachments}`);
}

// the style marks taken off the SRT lines of the full file and counted: <i>, </i>, <font ...>, </font>
{
  const full = new Blob([all.full.bytes]), m = await R.openMkv(full), sc = await R.scanMkv(full, m);
  const p = await R.planMp4(full, m, sc);
  ok(p.notes.subtitleMarks === 4, `full: ${p.notes.subtitleMarks} style marks counted, want 4`);
}

// ---------- 2. the checks fail on broken MP4s ----------
{
  const r = await convert(new Blob([all.full.bytes]), 'inplace'), base = r.bytes;
  const chk0 = py(path.join(tmp, 'full-inplace.mp4'));
  const v = chk0.tracks[0].samples[3];
  const find = (type, from = 0) => Buffer.from(base).indexOf(Buffer.from(type), from);
  const muts = {
    'a sample byte': (b) => { b[v.offset + 5] ^= 0xFF; },
    'a time step': (b) => { const at = find('stts'); b[at + 4 + 4 + 4 + 4 + 3] += 1; },  // first entry's delta of track 1
    'a sample size': (b) => { const at = find('stsz'); b[at + 4 + 4 + 4 + 4 + 3] += 1; }, // the first sample size of track 1
    'a chunk offset': (b) => { const at = find('stco'); b[at + 4 + 4 + 4 + 3] += 2; },
  };
  for (const [what, f] of Object.entries(muts)) {
    const b = new Uint8Array(base); f(b);
    const p = path.join(tmp, 'mut.mp4'); fs.writeFileSync(p, b);
    const probs = compare('mutant', b, py(p), all.full.manifest, null, {});
    ok(probs.length > 0, `the checks did not see ${what} changed`);
  }
}

// ---------- 3. files to refuse ----------
for (const b of G.badSamples()) {
  try { await convert(new Blob([b.bytes]), 'inplace'); fail(`bad ${b.name}: not refused`); }
  catch (e) {
    ok(e.code === b.code, `bad ${b.name}: code ${e.code}, want ${b.code} (${e.message})`);
    const said = R.explain(e);
    ok(!/could not be converted \(/.test(said) && said.length > 20, `bad ${b.name}: no sentence (${said})`);
  }
}

// ---------- 4. limits: at the value taken, one under refused with the number in the sentence ----------
{
  const full = new Blob([all.full.bytes]);
  const m = await R.openMkv(full), sc = await R.scanMkv(full, m);
  const plan = await R.planMp4(full, m, sc);
  const maxPriv = Math.max(...m.tracks.map((t) => (t.priv ? t.priv.length : 0)));
  const nf = (n) => n.toLocaleString('en-US');
  const cases = [
    ['samples', sc.samples, 'samples'],
    ['tracks', m.tracks.length, 'tracks'],
    ['codecPrivate', maxPriv, 'codec-private'],
    ['subtitleBytes', plan.generated.length, 'subtitle-bytes'],
  ];
  for (const [key, value, code] of cases) {
    try { await convert(full, 'inplace', { limits: { [key]: value } }); ok(true, ''); } catch (e) { fail(`limit ${key} at ${value}: refused (${e.code})`); }
    try { await convert(full, 'inplace', { limits: { [key]: value - 1 } }); fail(`limit ${key} at ${value - 1}: not refused`); }
    catch (e) {
      ok(e.code === code, `limit ${key}: code ${e.code}, want ${code}`);
      const said = R.explain(e), shown = key === 'codecPrivate' || key === 'subtitleBytes' ? null : nf(value - 1);
      ok(shown === null || said.includes(shown), `limit ${key}: the sentence lacks ${shown}: ${said}`);
    }
  }
  try { await convert(new Blob([all.lacing.bytes]), 'inplace', { limits: { lacedBlock: 100 } }); fail('limit lacedBlock: not refused'); } catch (e) { ok(e.code === 'laced-block', `limit lacedBlock: ${e.code}`); }
  try { await convert(full, 'inplace', { limits: { meta: 64 } }); fail('limit meta: not refused'); } catch (e) { ok(e.code === 'meta', `limit meta: ${e.code}`); }
  // the compact MP4's media data (its frames copied into memory): taken at its size, refused one under with the
  // sentence; the inplace MP4 of the same file is not held to it
  const cp = await R.planMp4(full, m, sc, { layout: 'compact' }), payload = cp.size - cp.head.length;
  try { await R.planMp4(full, m, sc, { layout: 'compact', limits: { compact: payload } }); ok(true, ''); } catch (e) { fail(`limit compact at ${payload}: refused (${e.code})`); }
  try { await R.planMp4(full, m, sc, { layout: 'compact', limits: { compact: payload - 1 } }); fail(`limit compact at ${payload - 1}: not refused`); }
  catch (e) { ok(e.code === 'compact' && e.info.size === payload, `limit compact: code ${e.code}, size ${e.info && e.info.size}`); ok(/the most this page copies into memory/.test(R.explain(e)), `limit compact: sentence ${R.explain(e)}`); }
  try { await R.planMp4(full, m, sc, { layout: 'inplace', limits: { compact: 1 } }); ok(true, ''); } catch (e) { fail(`limit compact held the inplace MP4 (${e.code})`); }
}

// ---------- 5. a 5 GiB file made when read: 64-bit offsets and media data size ----------
{
  const { file, frames, frameSize } = G.virtualHuge();
  const seen = [];
  const m = await R.openMkv(file);
  const sc = await R.scanMkv(file, m, { onProgress: (a, b) => seen.push([a, b]) });
  // (a refusal here is a failure of the check, not an exception: the remaining sections still run)
  let plan;
  try { plan = await R.planMp4(file, m, sc, { layout: 'inplace' }); } catch (e) { fail(`5 GiB: refused (${e.code || e.message}${e.info ? ' ' + JSON.stringify(e.info) : ''})`); }
  if (plan) {
  ok(plan.co64 === true, '5 GiB: chunk offsets are not 64-bit');
  const hp = path.join(tmp, 'huge-head.mp4'); fs.writeFileSync(hp, plan.head);
  const chk = py(hp, ['--head-only']);
  if (ok(!chk.error, '5 GiB: checker ' + chk.error)) {
    ok(chk.mdat.header === 16, `5 GiB: mdat header ${chk.mdat.header} bytes, want 16 (64-bit size)`);
    ok(chk.mdat.end === plan.size, `5 GiB: mdat ends at ${chk.mdat.end}, plan size ${plan.size}`);
    const s = chk.tracks[0].samples;
    ok(s.length === frames && s.every((x) => x.size === frameSize), `5 GiB: ${s.length} samples`);
    ok(chk.tracks[0].co64 && s[s.length - 1].offset + frameSize === plan.size, '5 GiB: the last sample does not end the file');
    ok(s.every((x, i) => i === 0 || x.offset > s[i - 1].offset), '5 GiB: offsets not increasing');
  }
  ok(sc.bytesRead < file.size / 100, `5 GiB: ${sc.bytesRead} bytes read to build the table (frames should be passed over)`);
  ok(seen.length >= frames && seen.every((x, i) => i === 0 || x[0] >= seen[i - 1][0]) && seen[seen.length - 1][0] === file.size, `5 GiB: progress ${seen.length} calls, last ${seen.length && seen[seen.length - 1][0]}`);
  results.push({ name: 'virtual-5GiB', layout: 'inplace', in: file.size, out: plan.size, tracksIn: 1, tracksOut: 1, frames, bytesMatch: 'head only', ffprobe: 'not run', bytesRead: sc.bytesRead });
  }
}

// the band where every chunk offset fits 32 bits before the head is added and not after: the head must switch to co64
{
  const probe = G.virtualHuge(0, 0, [1000, 1000]), m0 = await R.openMkv(probe.file), s0 = await R.scanMkv(probe.file, m0);
  const t0 = s0.tracks.get(1), gap = t0.off[1] - t0.off[0] - 1000; // the bytes between two frames (cluster and block headers)
  const first = 2 ** 32 - 100 - gap; // the second frame starts 100 bytes under 4 GiB from the first: fits alone, not after the head
  const { file } = G.virtualHuge(0, 0, [first, 1000]);
  const m = await R.openMkv(file), sc = await R.scanMkv(file, m);
  let plan;
  try { plan = await R.planMp4(file, m, sc, { layout: 'inplace' }); } catch (e) { fail(`4 GiB band: refused (${e.code || e.message})`); }
  const tb = sc.tracks.get(1);
  if (plan) {
  ok(tb.off[1] - tb.off[0] < 2 ** 32 && plan.co64 === true, `4 GiB band: offset ${tb.off[1] - tb.off[0]}, co64 ${plan.co64}`);
  const hp = path.join(tmp, 'band-head.mp4'); fs.writeFileSync(hp, plan.head);
  const chk = py(hp, ['--head-only']);
  ok(!chk.error && chk.tracks[0].co64 && chk.tracks[0].samples[1].offset === plan.head.length + (tb.off[1] - plan.spanStart), `4 GiB band: second sample offset ${chk.error || chk.tracks[0].samples[1].offset}`);
  }
}

// compact with many frames: putting them in file order says its progress and stops when asked (every 65,536 frames)
{
  const { file } = G.virtualHuge(140000, 16);
  const m = await R.openMkv(file), sc = await R.scanMkv(file, m);
  const seen = [];
  const plan = await R.planMp4(file, m, sc, { layout: 'compact', onProgress: (a, b) => seen.push([a, b]) });
  ok(plan.tracks[0].samples === 140000, `order: ${plan.tracks[0].samples} samples`);
  ok(seen.length === 3 && seen[0][0] === 65536 && seen[1][0] === 131072 && seen[2][0] === 140000 && seen.every((x) => x[1] === 140000), `order: progress ${JSON.stringify(seen)}`);
  const ac = new AbortController();
  try { await R.planMp4(file, m, sc, { layout: 'compact', signal: ac.signal, onProgress: () => ac.abort() }); fail('order: not stopped'); }
  catch (e) { ok(e instanceof R.MkvStop, `order: stop ${e.code || e.message}`); }
}

// ---------- 6. Stop ----------
{
  const blob = new Blob([all.full.bytes]), ac = new AbortController();
  let reads = 0;
  const file = { size: blob.size, slice: (a, b) => { if (++reads === 4) ac.abort(); return blob.slice(a, b); } };
  try { await convert(file, 'inplace', { signal: ac.signal }); fail('stop: not stopped'); } catch (e) { ok(e instanceof R.MkvStop, `stop: ${e.code || e.message}`); ok(R.explain(e).startsWith('Stopped'), 'stop: sentence'); }
}

// ---------- 7. the text subtitle loop: CPU time against an input 3 times longer ----------
{
  const cpu = (f) => { let best = Infinity; for (let k = 0; k < 3; k++) { const a = process.cpuUsage(); f(); const d = process.cpuUsage(a); best = Math.min(best, (d.user + d.system) / 1000); } return best; };
  for (const [what, unit] of [['unclosed <', '<'], ['<i without >', '<i '], ['marks', '<i>a</i>'], ['<font many attributes', '<font a=1 ']]) {
    const t1 = cpu(() => R.tx3gText(unit.repeat(100000))), t3 = cpu(() => R.tx3gText(unit.repeat(300000)));
    ok(t3 < 2000, `tx3gText ${what}: ${t3} ms of CPU for 300,000`);
    if (t1 >= 20) ok(t3 / t1 < 5, `tx3gText ${what}: 3x the input took ${(t3 / t1).toFixed(1)}x the CPU time`);
    console.log(`tx3gText ${what}: ${t1.toFixed(1)} ms -> ${t3.toFixed(1)} ms CPU (100,000 -> 300,000)`);
  }
}

const csv = path.join(SITE, 'research/mkv-to-mp4/results.csv');
if (process.argv.includes('--csv')) {
  const cols = ['name', 'layout', 'in', 'out', 'tracksIn', 'tracksOut', 'frames', 'bytesMatch', 'ffprobe'];
  fs.writeFileSync(csv, cols.join(',') + '\n' + results.map((r) => cols.map((c) => r[c]).join(',')).join('\n') + '\n');
}
for (const r of results) console.log(`${r.name} ${r.layout}: ${r.in} -> ${r.out} bytes, tracks ${r.tracksIn} -> ${r.tracksOut}, frames ${r.frames}, match ${r.bytesMatch}`);
console.log(`${checks} checks, ${failures} failures`);
process.exit(failures ? 1 : 0);
