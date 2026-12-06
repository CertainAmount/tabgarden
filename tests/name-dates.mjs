// Photo Date from Filename engine (src/name-dates.js) in Node: the date read from each form of name, then the test files
// of research/add-photo-date-from-filename/make_samples.py written and every copy judged by check.py in the same folder
// (exiftool and Pillow, apart from this engine), then public camera files (fixtures/public-samples/motion-photo,
// Apache-2.0) given a name in a date form, then broken and mutated files that must give a refusal, not a crash, and
// processor time that grows in step with the input (tests/timing.mjs).
// Run: node tests/name-dates.mjs [--research]   (needs exiftool and python3 with Pillow; ffmpeg and sips for two files)
//   --research: also writes research/add-photo-date-from-filename/name-forms.csv and results.csv (the page's numbers)
// Exit 0 = passed.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..');
const M = await import(path.join(ROOT, 'src/name-dates.js'));
const { DateError } = await import(path.join(ROOT, 'src/photo-dates.js'));
const { linear } = await import(path.join(ROOT, 'tests/timing.mjs'));
const RES = path.join(ROOT, 'research/add-photo-date-from-filename');
const PUBLIC = path.join(ROOT, '../fixtures/public-samples/motion-photo');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'name-dates-test-'));
const WRITE = process.argv.includes('--research');
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }; const ok = (c, m) => { assert.ok(c, m); n++; };
const TODAY = '2026:12:03';
const UTC = (ms) => { const t = new Date(ms); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()]; };
const read = (name, o = {}) => M.dateFromName(name, { today: TODAY, localOf: UTC, ...o });

// ---------- names ----------
// every form's own example is read as that form
for (const f of M.NAME_FORMS) { const r = read(f.example, { maybe: true }); ok(r && r.form === f.id && r.date, `${f.id}: its example ${f.example} -> ${JSON.stringify(r)}`); }
// the WhatsApp running number: on by default, off gives noon; the order of one day's files is kept
eq(read('IMG-20230514-WA0007.jpg').date, '2023:05:14 12:00:07', 'number as seconds'); eq(read('IMG-20230514-WA0007.jpg', { number: false }).date, '2023:05:14 12:00:00', 'number off: noon');
eq(read('IMG-20230514-WA9999.jpg').date, '2023:05:14 14:46:39', 'the largest number stays in the day');
ok(read('IMG-20230514-WA0002.jpg').date > read('IMG-20230514-WA0001.jpg').date, 'order kept');
// 12-hour clocks: 12 AM is midnight, 12 PM noon; a 13 with PM is no time
eq(read('Screenshot 2023-05-14 at 12.00.01 AM.png').date, '2023:05:14 00:00:01', '12 AM'); eq(read('Screenshot 2023-05-14 at 12.00.01 PM.png').date, '2023:05:14 12:00:01', '12 PM');
eq(read('Screenshot 2023-05-14 at 13.00.01 PM.png').why, 'calendar', '13 PM'); eq(read('스크린샷 2023-05-14 오전 12.30.00.png').date, '2023:05:14 00:30:00', '오전 12');
// refused: not on the calendar, before 1990, after today; "maybe" forms only when asked
eq(read('IMG_20230229_120000.jpg').why, 'calendar', '2023 has no 29 February'); eq(read('IMG_20240229_120000.jpg').date, '2024:02:29 12:00:00', 'leap day');
eq(read('IMG_19891231_235959.jpg').why, 'old', 'before 1990'); eq(read('IMG_19900101_000000.jpg').date, '1990:01:01 00:00:00', 'first day taken');
eq(read('IMG_20261204_000000.jpg').why, 'future', 'tomorrow'); eq(read('IMG_20261203_235959.jpg').date, '2026:12:03 23:59:59', 'today');
eq([read('1684098192.jpg').date, read('1684098192.jpg').why], [null, 'maybe'], 'Unix time off by default');
eq(read('1684098192.jpg', { maybe: true, localOf: (ms) => UTC(ms + 9 * 3600000) }).date, '2023:05:15 06:03:12', 'Unix time in the zone given');
eq(read('holiday.jpg'), null, 'no date'); eq(read(''), null, 'empty name'); eq(read(null), null, 'no name');
// two dates: the first form wins and the other is reported
{ const r = read('Screenshot_20230514-210312_KakaoTalk_20230101_101010123.jpg'); eq([r.form, r.date, r.others.map((o) => o.date)], ['kakaotalk', '2023:01:01 10:10:10', ['2023:05:14 21:03:12']], 'two dates'); }
// look-alike characters: full-width digits and U+202F are read after NFKC; a name of 100,000 characters is cut at 1,024
eq(read('IMG_２０２３０５１４_２１０３１２.jpg').date, '2023:05:14 21:03:12', 'full-width digits');
eq(read('x'.repeat(2000) + 'IMG_20230514_210312.jpg'), null, 'only the first 1,024 characters are looked at');

// ---------- the test files ----------
fs.mkdirSync(path.join(TMP, 'in')); fs.mkdirSync(path.join(TMP, 'out'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), path.join(TMP, 'in')], { stdio: 'ignore' });
const parseCsv = (t) => { const rows = []; for (const line of t.trim().split('\n').slice(1)) { const out = []; let cur = '', q = false; for (const ch of line.replace(/\r$/, '')) { if (q) { if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); rows.push(out); } return rows; };
const samples = parseCsv(fs.readFileSync(path.join(TMP, 'in/samples.csv'), 'utf8')).map(([file, group, form, nameDate, action, note]) => ({ file, group, form, nameDate, action, note }));
ok(samples.length >= 45, 'samples: ' + samples.length);
const runs = [], formsTable = [], counts = {};
const blobOf = (p) => new Blob([fs.readFileSync(p)]);
for (const s of samples) {
  const p = path.join(TMP, 'in', s.file), name = s.file;
  const r = read(name, { maybe: s.group === 'maybe' });
  if (s.group === 'refused') { if (s.nameDate === 'none') eq(r, null, name); else eq([r.form, r.date, r.why], [s.form, null, s.nameDate], `${name}: refused`); continue; }
  eq([r.form, r.date], [s.form, s.nameDate], `${name}: name read`);
  if (s.group === 'form' || s.group === 'maybe') formsTable.push([s.form, name.normalize('NFC'), r.text.normalize('NFC'), r.date, s.note]);
  let res;
  try { res = await M.photoDate(blobOf(p), name, { date: r.date, edit: true }); } catch (e) {
    const k = s.action === 'mpf' ? 'mpf' : 'broken'; ok(e instanceof DateError && (s.action === 'broken' || (s.action === 'mpf' && e.code === 'mpf')), `${name}: ${e.stack}`); counts[k] = (counts[k] || 0) + 1; continue;
  }
  eq(res.action, s.action === 'maybe' ? 'add' : s.action, `${name}: action`); // (a maybe form: written once asked for)
  if (s.group === 'maybe') eq(read(name).date, null, `${name}: not read unless asked`);
  counts[res.action] = (counts[res.action] || 0) + 1;
  // the preview (edit false) says the same
  const pv = await M.photoDate(blobOf(p), name, { date: r.date });
  eq([pv.action, pv.changes, pv.now], [res.action, res.changes, res.now], `${name}: preview = run`);
  if (res.blob) {
    const out = path.join(TMP, 'out', name); fs.writeFileSync(out, Buffer.from(await res.blob.arrayBuffer()));
    runs.push({ name: name.normalize('NFC'), orig: p, out, date: r.date, overwrite: false });
  } else eq(res.action === 'add' || res.action === 'overwrite', false, `${name}: no copy for ${res.action}`);
}
{ const want = {}; for (const s of samples) if (s.group !== 'refused') { const a = s.action === 'maybe' ? 'add' : s.action; want[a] = (want[a] || 0) + 1; }
  eq(counts, want, 'actions of the test files, as samples.csv says'); ok(want.add >= 35 && want.broken === 4 && want.mpf === 1, 'samples: ' + JSON.stringify(want)); }
// overwrite: the date taken already there is replaced; one in XMP never is
{
  const name = 'IMG-20230601-WA0023.jpg', p = path.join(TMP, 'in', name), d = read(name).date;
  const r = await M.photoDate(blobOf(p), name, { date: d, overwrite: true, edit: true });
  eq([r.action, r.changes.map((c) => [c.field, c.from])], ['overwrite', [['DateTime', '2020:01:02 03:04:05'], ['DateTimeOriginal', '2020:01:02 03:04:05'], ['DateTimeDigitized', '2020:01:02 03:04:05']]], 'overwrite');
  const out = path.join(TMP, 'out', 'overwrite-' + name); fs.writeFileSync(out, Buffer.from(await r.blob.arrayBuffer()));
  runs.push({ name: 'overwrite: ' + name, orig: p, out, date: d, overwrite: true });
  const x = await M.photoDate(blobOf(path.join(TMP, 'in', 'IMG-20230601-WA0026.jpg')), 'IMG-20230601-WA0026.jpg', { date: '2023:06:01 12:00:26', overwrite: true, edit: true });
  eq([x.action, x.blob], ['xmp', null], 'a date taken in XMP is not overwritten');
}
// the date shown for a file now, and which field it is (DateTimeOriginal before CreateDate before ModifyDate)
for (const [f, want] of [['IMG-20230601-WA0023.jpg', ['2020:01:02 03:04:05', 'DateTimeOriginal']], ['IMG-20230601-WA0025.jpg', ['2021:07:08 09:10:11', 'ModifyDate']], ['IMG-20230601-WA0026.jpg', ['2019:02:03 04:05:06', 'XMP exif:DateTimeOriginal']]]) {
  const r = await M.photoDate(blobOf(path.join(TMP, 'in', f)), f); eq([r.now, r.nowField], want, f + ': the date now');
}
// public camera files (Apache-2.0, fixtures/public-samples/motion-photo): given a name in a date form
const PUB = [['pixel-motion-photo-without-exif-shortened.jpg', 'PXL_20201217_100300123.jpg', false, 'add'], ['non-motion-photo-shortened.jpg', 'PXL_20210109_080000000.jpg', true, 'overwrite'],
  ['ss-motion-photo-shortened.jpg', '20201218_090000.jpg', true, 'overwrite'], ['pixel-motion-photo-shortened.jpg', 'PXL_20201218_100301000.jpg', true, 'overwrite']];
{ // a camera file named with its own date taken: nothing to do, also with overwrite
  const p = path.join(PUBLIC, 'non-motion-photo-shortened.jpg');
  if (fs.existsSync(p)) for (const overwrite of [false, true]) eq((await M.photoDate(blobOf(p), 'PXL_20210108_123143000.jpg', { date: '2021:01:08 12:31:43', overwrite, edit: true })).action, 'same', 'public file, same date');
}
let pubRuns = 0;
for (const [file, name, overwrite, want] of PUB) {
  const p = path.join(PUBLIC, file);
  if (!fs.existsSync(p)) continue;
  const d = read(name).date, r = await M.photoDate(blobOf(p), name, { date: d, overwrite, edit: true });
  eq(r.action, want, `public ${file}`);
  const out = path.join(TMP, 'out', 'public-' + name); fs.writeFileSync(out, Buffer.from(await r.blob.arrayBuffer()));
  runs.push({ name: `public ${file} as ${name}`, orig: p, out, date: d, overwrite }); pubRuns++;
}
ok(pubRuns === PUB.length, 'public files: ' + pubRuns);
// the picture data: the bytes from SOS to the end are the same (check.py does it again with its own marker walk)
for (const r of runs) {
  const a = fs.readFileSync(r.orig), b = fs.readFileSync(r.out), sos = (x) => { for (let i = 2; i < x.length - 1; i++) if (x[i] === 0xff && x[i + 1] === 0xda) return i; return -1; };
  // (the first FF DA after the segments: the segment walk of check.py is exact; here the APP1 lengths are skipped)
  const walk = (x) => { let p = 2; while (p + 4 <= x.length && x[p] === 0xff) { const m = x[p + 1]; if (m === 0xda) return p; p += 2 + ((x[p + 2] << 8) | x[p + 3]); } return sos(x); };
  ok(Buffer.compare(a.subarray(walk(a)), b.subarray(walk(b))) === 0, `${r.name}: picture data the same`);
}
fs.writeFileSync(path.join(TMP, 'runs.json'), JSON.stringify(runs));
const ck = spawnSync('python3', ['-I', path.join(RES, 'check.py'), path.join(TMP, 'runs.json'), path.join(TMP, 'results.csv')], { encoding: 'utf8' });
eq(ck.status, 0, 'check.py:\n' + ck.stdout + ck.stderr + fs.readFileSync(path.join(TMP, 'results.csv'), 'utf8'));
const judged = parseCsv(fs.readFileSync(path.join(TMP, 'results.csv'), 'utf8'));
eq(judged.length, runs.length, 'every copy judged');
// the judge fails a wrong copy: a copy whose date is one second off, and one with a changed byte of picture data
{
  const bad = [{ ...runs[0], date: runs[0].date.replace(/7$/, '8') }, { ...runs[1], out: path.join(TMP, 'mutant.jpg') }];
  const b = fs.readFileSync(runs[1].out); b[b.length - 3] ^= 1; fs.writeFileSync(bad[1].out, b);
  fs.writeFileSync(path.join(TMP, 'bad.json'), JSON.stringify(bad));
  const k = spawnSync('python3', ['-I', path.join(RES, 'check.py'), path.join(TMP, 'bad.json'), path.join(TMP, 'bad.csv')], { encoding: 'utf8' });
  const rows = parseCsv(fs.readFileSync(path.join(TMP, 'bad.csv'), 'utf8'));
  eq([k.status, rows[0][5], rows[1][8]], [1, 'NO', 'NO'], 'the judge catches a wrong date and a changed picture byte');
  // and a Multi-Picture copy whose first length was left as it was (the review's finding, 2026-12-03)
  const mr = runs.find((r) => r.name === 'IMG-20230601-WA0036.jpg'), o = fs.readFileSync(mr.orig), c = Buffer.from(fs.readFileSync(mr.out));
  const at = (b) => b.indexOf(Buffer.from('MPF\0')); const len = o.readUInt16BE(at(o) - 2);
  o.copy(c, at(c), at(o), at(o) + len - 2); fs.writeFileSync(path.join(TMP, 'mpf-stale.jpg'), c);
  fs.writeFileSync(path.join(TMP, 'bad2.json'), JSON.stringify([{ ...mr, out: path.join(TMP, 'mpf-stale.jpg') }]));
  const k2 = spawnSync('python3', ['-I', path.join(RES, 'check.py'), path.join(TMP, 'bad2.json'), path.join(TMP, 'bad2.csv')], { encoding: 'utf8' });
  eq([k2.status, parseCsv(fs.readFileSync(path.join(TMP, 'bad2.csv'), 'utf8'))[0][11]], [1, 'NO'], 'the judge catches a stale Multi-Picture length');
}

// the date shown now: a date taken in XMP with a day only is shown as written (it has no Exif form)
{ const f = 'IMG-20230601-WA0033.jpg', r = await M.photoDate(blobOf(path.join(TMP, 'in', f)), f, { date: '2023:06:01 12:00:33' }); eq([r.action, r.now, r.nowField], ['xmp', '2020-01-02', 'XMP photoshop:DateCreated'], 'XMP day only'); }
// Multi-Picture: the first picture's length grows by the bytes put in front of it (check.py checks the copies);
// a length field that cannot be read is refused in words
{
  const L = (b) => { const t = b.indexOf(Buffer.from('MPF\0')) + 4, le = b[t] === 0x49, rd = (o) => (le ? b.readUInt32LE(t + o) : b.readUInt32BE(t + o)); const ifd = rd(4), n = le ? b.readUInt16LE(t + ifd) : b.readUInt16BE(t + ifd); for (let i = 0; i < n; i++) { const e = t + ifd + 2 + 12 * i; if ((le ? b.readUInt16LE(e) : b.readUInt16BE(e)) === 0xb002) { const off = rd(e - t + 8); return rd(off + 4); } } return null; };
  for (const f of ['IMG-20230601-WA0036.jpg', 'IMG-20230601-WA0037.jpg']) {
    const src = fs.readFileSync(path.join(TMP, 'in', f)), r = await M.photoDate(new Blob([src]), f, { date: '2023:06:01 12:00:36', edit: true }), out = Buffer.from(await r.blob.arrayBuffer());
    eq(L(out) - L(src), out.length - src.length, f + ': the first picture longer by the bytes put in');
  }
  let e = null; try { M.mpfLonger(Uint8Array.from([0xff, 0xe2, 0, 10, 0x4d, 0x50, 0x46, 0, 0x4d, 0x4d]), 10); } catch (x) { e = x; } eq(e && e.code, 'mpf', 'an MPF block too short: refused');
}
// every sentence of the table and the count line, made from rows with every kind of empty value: none ends on a
// comma, a colon or nothing, and none holds "undefined", "null", "NaN" or an unfilled {placeholder}
{
  const { TOOLS } = await import(path.join(ROOT, 'tools.mjs')), T = TOOLS.find((t) => t.id === 'add-photo-date-from-filename').strings.en;
  const X = await import(path.join(ROOT, 'src/name-dates-text.js'));
  const reads = [null, { form: 'whatsapp', app: 'WhatsApp (Android)', text: 'IMG-20230514-WA0007', date: '2023:05:14 12:00:07', time: 'number', number: 7, others: [] },
    { form: 'whatsapp', app: null, text: null, date: '2023:05:14 12:00:00', time: 'number', number: null, others: [{ text: null }, { text: '' }] },
    { form: 'unix-s', text: '1684098192', date: null, why: 'maybe', seen: null, others: [] }, { form: 'x', text: '', date: null, why: 'calendar', seen: null },
    { form: 'x', text: 'IMG_19850514', date: null, why: 'old', seen: '1985:05:14 12:00:00', others: [] }, { form: 'pixel', text: 'PXL_1', date: '2023:05:14 21:03:12', time: 'name', others: [{ text: '2024-01-02' }] }];
  const ends = [];
  let made = 0;
  for (const read of reads) for (const action of ['add', 'overwrite', 'same', 'has', 'xmp', 'format', null, 'other']) for (const now of [null, '', '2020:01:02 03:04:05', '2020-01-02']) for (const changes of [[], [{ field: 'DateTimeOriginal' }], [{}]])
    for (const kind of [null, 'jpeg', 'png', 'zzz']) for (const notes of [[], ['iptc', 'unknown-note']]) for (const flags of [{ number: true, overwrite: false }, { number: false, overwrite: true }]) {
      const x = X.rowText({ name: 'a.jpg', read, action, now, nowField: now ? null : undefined, changes, kind, notes, error: null }, T, flags);
      ends.push(...Object.values(x)); made++;
    }
  for (const code of ['empty', 'unknown', 'mismatch', 'cut', 'damaged', 'exifFull', 'mpf', 'read', 'memory', 'internal', 'nothing-known', null])
    for (const err of [{ code }, { code, why: '', real: null, ext: '', realExt: null }, { code, why: 'a reason', real: 'png', ext: 'jpg', realExt: 'png' }])
      for (const name of ['', null, 'b.jpg']) { ends.push(...Object.values(X.rowText({ name, read: null, error: err }, T))); made++; }
  ends.push(X.countsLine([], T), X.countsLine([{ error: { code: 'mpf' } }, { action: null }, { kind: 'png' }], T));
  const bad = ends.filter((t) => typeof t !== 'string' || !t.trim() || /[,:;]\s*$|\s$|\bundefined\b|\bnull\b|NaN|\{\w+\}|, ,|, \.|: \.|\(\s*\)/.test(t));
  eq([...new Set(bad)].slice(0, 5), [], `sentences from ${made} rows with empty values`);
}

// ---------- broken and mutated files: a DateError, never another throw ----------
let seed = 11; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
let mutants = 0, refused = 0, written = 0;
for (const f of ['IMG-20230601-WA0021.jpg', 'IMG-20230601-WA0022.jpg', 'IMG-20230601-WA0025.jpg', 'IMG-20230601-WA0027.jpg']) {
  const src = fs.readFileSync(path.join(TMP, 'in', f)), head = Math.min(src.length, 600);
  for (let k = 0; k < 300; k++) {
    const b = Buffer.from(src); for (let j = 0, m = 1 + rnd(6); j < m; j++) b[2 + rnd(head - 2)] = rnd(256);
    try { const r = await M.photoDate(new Blob([b]), f, { date: '2023:06:01 12:00:00', overwrite: rnd(2) === 1, edit: true }); if (r.blob) written++; } catch (e) { if (!(e instanceof DateError)) throw new Error(`${f} mutant ${k}: ${e.stack}`); refused++; }
    mutants++;
  }
}
// an Exif block that is nearly full: refused in words (exifFull), not a segment over 65,535 bytes
{
  const big = M.newExif({ date: '2023:05:14 12:00:00', w: 1, h: 1 });
  const t = new Uint8Array(65400); t.set(big);
  let e = null; try { M.addToExif(t, '2023:05:14 12:00:00', { overwrite: true }); } catch (x) { e = x; }
  eq(e && e.code, 'exifFull', 'a full Exif block');
}

// the totals of the copies, before any is offered: one ZIP without ZIP64 (bytes with headers, 65,535 files)
{
  const L = M.OUT_LIMITS, refused = (items) => { try { M.outputTotals(items); return null; } catch (e) { return [e.code, e.info.n]; } };
  eq(M.outputTotals([{ size: 1000, name: 'a.jpg' }, { size: 2000, name: 'b.jpg' }]), { bytes: 3000 + 200 + 30, n: 2 }, 'totals');
  eq(refused([{ size: L.bytes - 115, name: 'a.jpg' }]), null, 'just under the byte limit');
  eq(refused([{ size: L.bytes - 114, name: 'a.jpg' }]), ['outBig', 1], 'one byte over');
  eq(refused(Array.from({ length: 3 }, () => ({ size: 2 ** 31, name: 'x.jpg' }))), ['outBig', 3], 'three copies of 2 GiB');
  eq(refused(Array.from({ length: L.items }, () => ({ size: 1, name: 'x.jpg' }))), null, '65,535 copies');
  eq(refused(Array.from({ length: L.items + 1 }, () => ({ size: 1, name: 'x.jpg' }))), ['outMany', L.items + 1], '65,536 copies');
}

// ---------- processor time in step with the input ----------
const check = (c, m) => ok(c, m);
const jpegWith = (k) => { // k comment segments of 1,000 bytes before the picture data, and no Exif
  const plain = fs.readFileSync(path.join(TMP, 'in', 'IMG-20230514-WA0007.jpg'));
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0x03, 0xea]), Buffer.alloc(1000, 0x61)]);
  return new Blob([plain.subarray(0, 2), ...Array(k).fill(com), plain.subarray(2)]);
};
const timing = [];
for (const [name, make, sizes] of [
  ['a JPEG with many segments', (k) => { const b = jpegWith(k); return () => M.photoDate(b, 'IMG-20230514-WA0007.jpg', { date: '2023:05:14 12:00:07', edit: true }); }, [3000, 9000]],
  ['a long name', (k) => { const s = 'IMG_2023'.repeat(k / 8); return () => { for (let i = 0; i < 1000; i++) M.dateFromName(s + i, { today: TODAY }); }; }, [100000, 300000]],
]) { const r = await linear(check, { name, make, sizes, cap: 120000 }); timing.push(`${name} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms`); }

if (WRITE) {
  const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  fs.writeFileSync(path.join(RES, 'name-forms.csv'), ['form,app,file_name,text_read,date_written,note', ...formsTable.map(([form, name, text, date, note]) => [form, M.NAME_FORMS.find((f) => f.id === form).app, name, text, date, note].map(q).join(','))].join('\n') + '\n');
  fs.copyFileSync(path.join(TMP, 'results.csv'), path.join(RES, 'results.csv'));
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`name-dates: ${n} checks pass; ${samples.length} test files (${JSON.stringify(counts)}), ${runs.length} copies (${pubRuns} public camera files) judged by check.py: ${ck.stdout.trim()}; ${mutants} mutated files (${refused} refused in words, ${written} written, none crashed); processor time ${timing.join(', ')}`);
