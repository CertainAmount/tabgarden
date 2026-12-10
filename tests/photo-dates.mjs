// Shift Photo Dates engine (src/photo-dates.js) in Node: date arithmetic cases, then the development test files
// (bets/webtools/improve/data/2026-11-30-photo-dates/dev, made by research/shift-photo-dates/make_photos.py) moved
// with seven settings and every copy judged by research/shift-photo-dates/check.py (exiftool, Pillow, djpeg, sips,
// Python datetime, its own byte-range reader), then broken and mutated files that must give a refusal, not a crash.
// Run: node tests/photo-dates.mjs   (needs exiftool, python3 with Pillow, djpeg; sips on macOS for HEIC)  Exit 0 = passed.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const M = await import(path.join(HERE, '../src/photo-dates.js'));
const DEV = process.env.DATES_DEV || path.join(HERE, '../../improve/data/2026-11-30-photo-dates/dev');
const CHECK = path.join(HERE, '../research/shift-photo-dates/check.py');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dates-test-'));
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }; const ok = (c, m) => { assert.ok(c, m); n++; };
const H = 3600, D = 86400;

// ---- date arithmetic ----
const CASES = [
  ['2024:05:01 10:20:30', 9 * H, '2024:05:01 19:20:30'],
  ['2024:05:01 10:20:30', -(D + 3 * H + 20 * 60), '2024:04:30 07:00:30'],
  ['2024:01:31 23:30:00', H, '2024:02:01 00:30:00'], // month end
  ['2024:02:28 12:00:00', D, '2024:02:29 12:00:00'], ['2023:02:28 12:00:00', D, '2023:03:01 12:00:00'], // leap year / not
  ['2100:02:28 12:00:00', D, '2100:03:01 12:00:00'], ['2000:02:28 12:00:00', D, '2000:02:29 12:00:00'], // century rules
  ['2024:03:10 00:02:00', -300, '2024:03:09 23:57:00'], ['2023:12:31 23:59:30', 60, '2024:01:01 00:00:30'], // midnight, year end
  ['2024:03:01 00:00:00', -1, '2024:02:29 23:59:59'], ['2024:05:01 10:20:30', 0, '2024:05:01 10:20:30'],
  ['0001:01:01 00:00:00', 59, '0001:01:01 00:00:59'], ['2024:05:01 10:20:30', 365 * D, '2025:05:01 10:20:30'],
];
for (const [a, s, b] of CASES) eq(M.shiftExifDate(a, s), b, `${a} ${s}`);
for (const bad of ['    :  :     :  :  ', '0000:00:00 00:00:00', '2024:02:30 10:00:00', '2024:05:01 24:00:00', '2024-05-01 10:20:30', '2024:13:01 10:00:00']) eq(M.shiftExifDate(bad, H), null, 'not a date: ' + bad);
assert.throws(() => M.shiftExifDate('9999:12:31 23:00:00', 2 * H), (e) => e.code === 'range'); n++;
assert.throws(() => M.shiftExifDate('0001:01:01 00:30:00', -H), (e) => e.code === 'range'); n++;
eq(M.secondsBetween('2024:05:01 10:20:30', '2024:05:01 19:20:30'), 9 * H, 'between');
eq(M.secondsBetween('2024:03:01 00:00:00', '2024:02:28 23:59:59'), -(D + 1), 'between, back over a leap day');
eq(M.shiftOffset('+09:00', -9 * H), '+00:00', 'zone'); eq(M.shiftOffset('-07:00', 5 * H), '-02:00', 'zone west'); eq(M.shiftOffset('+05:30', 15 * 60), '+05:45', 'zone half hour');
eq(M.shiftOffset('+09:00', 5 * H), '+14:00', 'zone at the edge'); eq(M.shiftOffset('   :  ', H), null, 'blank zone');
assert.throws(() => M.shiftOffset('+09:00', 6 * H), (e) => e.code === 'tzrange'); n++;
assert.throws(() => M.shiftOffset('-07:00', -6 * H), (e) => e.code === 'tzrange'); n++;
const XC = [
  ['2024-05-01T10:20:30+09:00', 9 * H, false, { value: '2024-05-01T19:20:30+09:00' }], ['2024-05-01T10:20:30+09:00', -9 * H, true, { value: '2024-05-01T01:20:30+00:00' }],
  ['2024-05-01T10:20:30.120', 60, false, { value: '2024-05-01T10:21:30.120' }], ['2024-05-01T10:20:30Z', H, false, { value: '2024-05-01T11:20:30Z' }],
  ['2024-05-01T10:20:30Z', H, true, { why: 'length' }], ['2024-05-01', D, false, { value: '2024-05-02' }], ['2024-05-01', H, false, { why: 'notime' }],
  ['2024-05', D, false, { why: 'noday' }], ['2024-05-01T10:20', 60, false, { value: '2024-05-01T10:21' }], ['2024-05-01T10:20', 30, false, { why: 'noseconds' }],
  ['yesterday', H, false, { why: 'notdate' }], ['2024-02-30T10:00:00', H, false, { why: 'notdate' }],
];
for (const [a, s, z, want] of XC) eq(M.shiftXmpDate(a, s, z), want, `xmp ${a} ${s} ${z}`);

// ---- the development files, seven settings, judged by check.py ----
const SETTINGS = [
  ['plus 9 h', 9 * H, false, false], ['minus 1 d 3 h 20 min, GPS too', -(D + 3 * H + 20 * 60), false, true], ['plus 1 min, GPS too', 60, false, true],
  ['minus 5 min', -300, false, false], ['plus 1 day', D, false, false], ['minus 9 h, time zones too', -9 * H, true, false], ['plus 5 h, time zones and GPS too', 5 * H, true, true],
];
const files = fs.readdirSync(DEV).filter((f) => /^[jphw]\d\d/.test(f)).sort();
ok(files.filter((f) => /^j/.test(f)).length >= 20, '20 or more JPG files');
const runs = [], results = {};
for (const [label, seconds, offsets, gps] of SETTINGS) for (const f of files) {
  const buf = fs.readFileSync(path.join(DEV, f));
  let r;
  try { r = await M.shiftDates(new Blob([buf]), f, { seconds, offsets, gps, edit: true }); } catch (e) { results[`${label}|${f}`] = e.code || String(e); if (!(e instanceof M.DateError)) throw e; continue; }
  results[`${label}|${f}`] = r;
  let out = null;
  if (r.blob) { out = path.join(TMP, `${runs.length}-${f}`); fs.writeFileSync(out, Buffer.from(await r.blob.arrayBuffer())); }
  runs.push({ label, file: f, orig: path.join(DEV, f), out, seconds, offsets, gps });
  // the preview (edit false) says the same as the run
  const p = await M.shiftDates(new Blob([buf]), f, { seconds, offsets, gps });
  eq([p.main, p.mainAfter, p.changes], [r.main, r.mainAfter, r.changes], `${label} ${f}: preview = run`);
}
fs.writeFileSync(path.join(TMP, 'runs.json'), JSON.stringify(runs));
const ck = spawnSync('python3', [CHECK, path.join(TMP, 'runs.json'), path.join(TMP, 'results.csv')], { encoding: 'utf8' });
eq(ck.status, 0, 'check.py:\n' + ck.stdout + ck.stderr);
const csv = fs.readFileSync(path.join(TMP, 'results.csv'), 'utf8').trim().split('\n');
const copies = csv.filter((l) => l.includes(',yes,')).length;
ok(copies >= 150, 'copies judged: ' + copies);
// what must be refused or left
const R = (label, f) => results[`${label}|${f}`];
for (const f of ['j05-no-dates.jpg', 'j06-no-exif.jpg']) eq(R('plus 9 h', f).blob, null, f + ': no copy');
eq(R('plus 9 h', 'j23-gps-utc-only.jpg').blob, null, 'GPS-only file, GPS not chosen: no copy'); ok(R('plus 9 h', 'j23-gps-utc-only.jpg').notes.includes('gpsOnly'), 'gpsOnly note');
ok(R('plus 1 min, GPS too', 'j23-gps-utc-only.jpg').blob, 'GPS-only file with GPS chosen: copy');
ok(R('plus 9 h', 'j08-gps-time.jpg').notes.includes('gpsLeft'), 'GPS left note');
ok(R('plus 9 h', 'j20-iptc-dates.jpg').notes.includes('iptc'), 'IPTC note');
eq(R('plus 9 h', 'j18-blank-original.jpg').skipped.map((s) => s.why), ['blank'], 'blank date skipped');
eq(R('minus 9 h, time zones too', 'j10-xmp-utc.jpg').skipped.map((s) => [s.field, s.why]), [['XMP xmp:CreateDate', 'length']], 'Z left when zones move');
eq(R('minus 9 h, time zones too', 'j24-offsets-west.jpg'), 'tzrange', 'zone past -12:00 refused');
eq(R('plus 5 h, time zones and GPS too', 'j07-offsets-subsec.jpg').changes.filter((c) => /^Offset/.test(c.field)).map((c) => c.to), ['+14:00', '+14:00', '+14:00'], 'zones to +14:00');
eq(R('plus 1 day', 'j14-leap-year.jpg').mainAfter, '2024:02:29 12:00:00', 'leap'); eq(R('plus 1 day', 'j15-not-leap-year.jpg').mainAfter, '2023:03:01 12:00:00', 'not leap');
eq(R('plus 9 h', 'j13-month-end.jpg').mainAfter, '2024:02:01 08:30:00', 'month end'); eq(R('minus 5 min', 'j16-after-midnight.jpg').mainAfter, '2024:03:09 23:57:00', 'midnight back');
eq(R('plus 1 min, GPS too', 'j21-gps-before-midnight.jpg').changes.find((c) => /GPS/.test(c.field)).to, '2024:05:02 00:00:50', 'GPS over midnight');
eq(R('plus 1 min, GPS too', 'j22-gps-fraction.jpg').changes.find((c) => /GPS/.test(c.field)).to, '2024:05:01 01:21:30.5', 'GPS fraction kept');
for (const f of ['h01-from-j07.heic', 'h02-orientation6.heic']) if (fs.existsSync(path.join(DEV, f))) ok(R('plus 9 h', f).changes.length >= 3, f + ': HEIC dates moved');

// ---- broken files: a sentence (error code), never a crash ----
const BROKEN = { 'x01-cut-short.jpg': 'cut', 'x02-text-named.jpg': 'unknown', 'x03-empty.jpg': 'empty', 'x04-bad-directory.jpg': 'damaged', 'x05-png-named.jpg': 'mismatch' };
for (const [f, code] of Object.entries(BROKEN)) {
  const e = await M.shiftDates(new Blob([fs.readFileSync(path.join(DEV, f))]), f, { seconds: H, edit: true }).then(() => null, (x) => x);
  eq(e && e.code, code, f);
}
// mutated files: random bytes changed in the metadata of each format; each run ends (copy, no copy or DateError)
// within a second, never with another kind of error
let seed = 7; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
let mutants = 0, refused = 0;
for (const f of ['j01-all3.jpg', 'j09-xmp.jpg', 'j11-thumbnail.jpg', 'p01-exif.png', 'w02-exif-xmp.webp', 'h01-from-j07.heic'].filter((x) => fs.existsSync(path.join(DEV, x)))) {
  const src = fs.readFileSync(path.join(DEV, f)), head = Math.min(src.length, 4096);
  for (let k = 0; k < 300; k++) {
    const b = Buffer.from(src); for (let j = 0, m = 1 + rnd(8); j < m; j++) b[rnd(head)] = rnd(256);
    const t0 = Date.now();
    try { await M.shiftDates(new Blob([b]), f, { seconds: H, offsets: rnd(2) === 1, gps: rnd(2) === 1, edit: true }); } catch (e) { if (!(e instanceof M.DateError)) throw new Error(`${f} mutant ${k}: ${e.stack}`); refused++; }
    ok(Date.now() - t0 < 1000, `${f} mutant ${k} took ${Date.now() - t0} ms`); mutants++;
  }
}
// the limit of boxes inside one box (LIMITS.boxes) at its edge: a HEIC meta box holding LIMITS.boxes + 1 boxes is read
// as before the limit was named (the check comes before a box is added, so one more than the number passes), one more
// is refused with the limit in its words (2026-12-10 review: the edge had moved by one when the limit was named)
{
  const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const cat = (...p) => Buffer.concat(p.map((x) => Buffer.from(typeof x === 'string' ? Buffer.from(x, 'latin1') : x)));
  const box = (t, ...p) => { const b = cat(...p); return cat(be32(8 + b.length), t, b); };
  const free = box('free');
  const heic = (kids) => cat(box('ftyp', 'heic', be32(0), 'mif1heic'), box('meta', [0, 0, 0, 0], box('hdlr', [0, 0, 0, 0], be32(0), 'pict', Buffer.alloc(13)), Buffer.concat(Array(kids - 1).fill(free))));
  const L = M.LIMITS.boxes;
  let why = null;
  try { await M.shiftDates(new Blob([heic(L + 1)]), 'a.heic', { seconds: H }); } catch (e) { if (!(e instanceof M.DateError)) throw e; why = (e.info && e.info.why) || e.code; }
  ok(!/boxes in one box/.test(String(why)), `HEIC meta of ${L + 1} boxes: read, not refused for its boxes (${why})`);
  why = null;
  try { await M.shiftDates(new Blob([heic(L + 2)]), 'a.heic', { seconds: H }); } catch (e) { if (!(e instanceof M.DateError)) throw e; why = String((e.info && e.info.why) || e.code); }
  ok(why && why.includes(`more than ${L.toLocaleString('en-US')} boxes in one box`), `HEIC meta of ${L + 2} boxes: refused for its boxes, with the limit (${why})`);
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`photo-dates: ${n} assertions passed; ${runs.length} runs (${copies} copies judged by check.py), ${mutants} mutated files (${refused} refused in words, none crashed)`);
