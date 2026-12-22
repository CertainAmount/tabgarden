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
// 12-hour clocks: 12 AM is midnight, 12 PM noon; an hour of 13 or more with PM or AM is a 24-hour clock's (the review of 2026-12-22), 0 PM is no time
eq(read('Screenshot 2023-05-14 at 12.00.01 AM.png').date, '2023:05:14 00:00:01', '12 AM'); eq(read('Screenshot 2023-05-14 at 12.00.01 PM.png').date, '2023:05:14 12:00:01', '12 PM');
eq(read('Screenshot 2023-05-14 at 13.00.01 PM.png').date, '2023:05:14 13:00:01', '13 PM'); eq(read('Screenshot 2023-05-14 at 0.00.01 PM.png').why, 'clock', '0 PM'); eq(read('스크린샷 2023-05-14 오전 0.30.00.png').date, '2023:05:14 00:30:00', '오전 0'); eq(read('스크린샷 2023-05-14 오전 12.30.00.png').date, '2023:05:14 00:30:00', '오전 12');
// refused: not on the calendar, before 1990, after today; "maybe" forms only when asked
eq(read('IMG_20230229_120000.jpg').why, 'calendar', '2023 has no 29 February'); eq(read('IMG_20240229_120000.jpg').date, '2024:02:29 12:00:00', 'leap day');
eq(read('IMG_19891231_235959.jpg').why, 'old', 'before 1990'); eq(read('IMG_19900101_000000.jpg').date, '1990:01:01 00:00:00', 'first day taken');
eq(read('IMG_20261204_000000.jpg').why, 'future', 'tomorrow'); eq(read('IMG_20261203_235959.jpg').date, '2026:12:03 23:59:59', 'today');
eq([read('1684098192.jpg').date, read('1684098192.jpg').why], [null, 'maybe'], 'Unix time off by default');
eq(read('1684098192.jpg', { maybe: true, localOf: (ms) => UTC(ms + 9 * 3600000) }).date, '2023:05:15 06:03:12', 'Unix time in the zone given');
eq(read('holiday.jpg'), null, 'no date'); eq(read(''), null, 'empty name'); eq(read(null), null, 'no name');
// two dates: the first form wins and the other is reported
{ const r = read('Screenshot_20230514-210312_KakaoTalk_20230101_101010123.jpg'); eq([r.form, r.date, r.others.map((o) => o.date)], ['kakaotalk', '2023:01:01 10:10:10', ['2023:05:14 21:03:12']], 'two dates'); }
// two days in one name: the second is not read as the time of the first (2023-05-14-2023-05-16 gave 20:23:05)
for (const sep of ['-', ' ', '_']) { const r = read(`2023-05-14${sep}2023-05-16.jpg`); eq([r.form, r.date, r.others.map((o) => o.date), r.left], ['other-date', '2023:05:14 12:00:00', ['2023:05:16 12:00:00'], null], `two days parted by "${sep}"`); }
for (const [t, d] of [['21-03-12', '21:03:12'], ['21.03.12', '21:03:12'], ['21:03:12', '21:03:12'], ['21_03_12', '21:03:12'], ['210312', '21:03:12'], ['000123', '00:01:23']]) eq(read(`x 2023-05-14-${t}.jpg`).date, `2023:05:14 ${d}`, `a time written ${t}`);
// the day or the month first: the year is not read with the numbers after it (14-05-2023-10-11-12 gave 2023-10-11)
for (const [name, text] of [['14-05-2023-10-11-12.jpg', '14-05-2023-10-11'], ['05-14-2023-10-11.jpg', '05-14-2023-10-11'], ['IMG_14.05.2023-10-11.jpg', '14.05.2023-10-11']]) { const r = read(name); eq([r.date, r.why, r.text], [null, 'order', text], name); }
// AM and PM after a time in the other forms, p.m. too, and not the first letters of a word
for (const [name, d] of [['2023-05-14 09.03.12 PM.jpg', '21:03:12'], ['2023-05-14 12.03.12 AM.jpg', '00:03:12'], ['WhatsApp Image 2023-05-14 at 9.03.12 p.m..jpeg', '21:03:12'], ['Screenshot 2023-05-14 at 9.03.12 p. m..png', '21:03:12'], ['Screenshot 2023-05-14 at 12.03.12 Amy.png', '12:03:12'], ['scan 2023-05-14-090312pm.jpg', '21:03:12']]) eq(read(name).date, `2023:05:14 ${d}`, name);
eq(read('2023-05-14 09.03.12 PM.jpg').text, '2023-05-14 09.03.12 PM', 'the text read holds the PM');
// the German "am" is not AM ("12-30-00 am Meer" gave 00:30, "140000 am Strand" was refused); at the end of a name, in
// capitals, with dots, and in the names of apps that write AM themselves it is
for (const [name, d] of [['2023-05-14_12-30-00 am Meer.jpg', '12:30:00'], ['2023-05-14_12-30-00 Am Meer.jpg', '12:30:00'], ['2023-05-14_12-30-00_am_Ärmelkanal.jpg', '12:30:00'], ['IMG_20230514_140000 am Strand.jpg', '14:00:00'], ['IMG_20230514_120000 am Strand.jpg', '12:00:00'],
  ['2023-05-14_12-30-00 am.jpg', '00:30:00'], ['2023-05-14_12-30-00 AM Meer.jpg', '00:30:00'], ['2023-05-14_12-30-00 a.m. Meer.jpg', '00:30:00'], ['Screenshot 2023-05-14 at 12.30.00 am copy.png', '00:30:00'], ['WhatsApp Image 2023-05-14 at 12.30.00 am copy.jpeg', '00:30:00'], ['IMG_20230514_140000 PM.jpg', '14:00:00']]) eq(read(name).date, `2023:05:14 ${d}`, name);
// AM and PM after an underscore or a hyphen, and after an hour of one digit
for (const [name, d] of [['2023-05-14 09-03-12_PM.jpg', '21:03:12'], ['2023-05-14 09-03-12-PM.jpg', '21:03:12'], ['IMG_20230514_090312_PM.jpg', '21:03:12'], ['2023-05-14 9.03.12 PM.jpg', '21:03:12'], ['2023-05-14 9-03-12_am.jpg', '09:03:12'], ['2023-05-14 9.03.12 p.m..jpg', '21:03:12']]) eq([read(name).date, read(name).left], [`2023:05:14 ${d}`, null], name);
// numbers in front of the year: refused with spaces too, and not for a version or a counter
for (const name of ['14 05 2023-10-11-12.jpg', '14 - 05 - 2023-10-11-12.jpg', '14. 05. 2023-10-11.jpg', '5-14-2023-10-11.jpg', '10-11-2023-05-14.jpg', 'Trip_12_03_2023-05-14 10.11.12.jpg']) eq([read(name).date, read(name).why], [null, 'order'], name);
for (const name of ['v1.2_2023-05-14.jpg', 'IMG_1_2_2023-05-14.jpg', 'Kapitel 3_12_2023-05-14.jpg', '12-03_2023-05-14.jpg', '100-05-2023-05-14.jpg']) eq(read(name).date, '2023:05:14 12:00:00', name);
eq(read('Trip_12_03_20230514-210312.jpg').date, '2023:05:14 21:03:12', 'a day in one run of digits starts with its year');
// the page's table lists the forms in the order they are tried ("the first form in this list wins")
{ const md = fs.readFileSync(path.join(ROOT, 'content/en/add-photo-date-from-filename.md'), 'utf8'), names = [...md.split('## Names it reads')[1].split('\nThe name is compared')[0].matchAll(/^\| [^|]+ \| `([^`]+)` \|/gm)].map((m) => m[1]);
  const at = names.map((x) => M.NAME_FORMS.findIndex((f) => f.id === read(x, { maybe: true }).form)); eq([names.length, at], [21, [...at].sort((a, b) => a - b)], 'the order of the page\'s table is the order of the code'); }
// a day that exists with a time that does not: said as a time, not as a day
eq([read('IMG_20230514_256199.jpg').why, read('IMG_20230514_256199.jpg').seen], ['clock', '2023:05:14'], 'a time not on the clock');
// milliseconds after the time, and an underscore in an Android screenshot's name
for (const [name, form] of [['IMG_20230514_210312123.jpg', 'android-camera'], ['20230514_210312123.jpg', 'camera-digits'], ['Screenshot_20230514_210312_App.jpg', 'screenshot-android']]) eq([read(name).form, read(name).date], [form, '2023:05:14 21:03:12'], name);
// digits after a date that were not read as its time are kept for the page's sentence
for (const [name, left] of [['scan 2023-05-14 2103.jpg', '2103'], ['2023-05-14 오후 9.03.12.jpg', '9.03.12'], ['2023-05-14 9.03.12', '9.03.12'], ['scan 2023-05-14.jpg', null], ['scan 2023-05-14 (2).jpg', null], ['scan 2023-05-14.mp4', null]]) eq([read(name).date, read(name).left], ['2023:05:14 12:00:00', left], name);
eq(read('IMG_20230514_2103.jpg', { maybe: true }).left, '2103', 'eight digits and four more');
// the other date of a name: also one in a form read only when asked, when it is a date; also when the first is refused
eq(read('20230514 scan 2019-01-01.jpg').others.map((o) => o.text), ['20230514'], 'a second date of eight digits'); eq(read('12345678 scan 2019-01-01.jpg').others, [], 'eight digits that are no date');
eq([read('IMG-20230230-WA0001 2024-01-02.jpg').why, read('IMG-20230230-WA0001 2024-01-02.jpg').others.map((o) => o.text)], ['calendar', ['2024-01-02']], 'the first refused, the other named');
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
// what the date fields hold when it is not an Exif date: made here byte by byte (little-endian; IFD0 at 8, an Exif IFD
// after it), in front of the picture of a plain test file; a copy is read back with exiftool
{
  const plain = fs.readFileSync(path.join(TMP, 'in', 'IMG-20230514-WA0007.jpg')), u16 = (n) => [n & 255, n >> 8], u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
  const segOf = (m, b) => Buffer.concat([Buffer.from([0xff, m, (b.length + 2) >> 8, (b.length + 2) & 255]), b]);
  const jpegOf = (...segs) => new Blob([plain.subarray(0, 2), ...segs, plain.subarray(2)]);
  const exifOf = (ifd0, exif) => { // each list: [tag, text, type]
    const size = (l) => 2 + 12 * l.length + 4, a = [...ifd0, [0x8769]], at1 = 8 + size(a); let p = at1 + size(exif); const vals = [];
    const dir = (l) => [...u16(l.length), ...l.flatMap(([tag, text, type = 2]) => { if (tag === 0x8769) return [...u16(tag), ...u16(4), ...u32(1), ...u32(at1)]; const v = Buffer.from(text + '\0', 'latin1'), at = p; vals.push(v); p += v.length; return [...u16(tag), ...u16(type), ...u32(v.length), ...u32(at)]; }), ...u32(0)];
    const d0 = dir(a), d1 = dir(exif); return segOf(0xe1, Buffer.concat([Buffer.from('Exif\0\0II*\0', 'latin1'), Buffer.from(u32(8)), Buffer.from(d0), Buffer.from(d1), ...vals]));
  };
  const xmpOf = (attrs) => segOf(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" ' + attrs + '/></rdf:RDF></x:xmpmeta>', 'latin1'));
  const NAME = 'IMG-20230601-WA0041.jpg', D = '2023:06:01 12:00:41', run = (b, o = {}) => M.photoDate(b, NAME, { date: D, edit: true, ...o });
  const dates = async (blob) => { const p = path.join(TMP, 'odd.jpg'); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer())); const j = JSON.parse(execFileSync('exiftool', ['-j', '-n', '-EXIF:DateTimeOriginal', '-EXIF:CreateDate', '-EXIF:OffsetTimeOriginal', p], { encoding: 'utf8' }))[0]; return [j.DateTimeOriginal, j.CreateDate, j.OffsetTimeOriginal]; };
  // a date taken that is not written as an Exif date was overwritten without a word: it is left alone, and replaced when asked
  for (const [text, type] of [['2020-01-02 03:04:05'], ['2020:01:02 03:04:60'], ['2020:01:02'], ['2020:01:02 03:04:05', 7]]) {
    const b = jpegOf(exifOf([], [[0x9003, text, type || 2]])), r = await run(b);
    eq([r.action, r.now, r.nowField, r.blob], ['odd', text, 'DateTimeOriginal', null], `a date taken "${text}" of type ${type || 2}: left alone and shown`);
    const o = await run(b, { overwrite: true }); eq([o.action, (await dates(o.blob)).slice(0, 2)], ['overwrite', [D, D]], `"${text}": replaced when asked`);
  }
  // blanks, zeros and NULs are an unknown date: the name's date goes in
  for (const text of ['    :  :     :  :  ', '0000:00:00 00:00:00', '\0'.repeat(19)]) { const r = await run(jpegOf(exifOf([], [[0x9003, text]]))); eq([r.action, (await dates(r.blob)).slice(0, 2)], ['add', [D, D]], 'an unknown date: ' + JSON.stringify(text)); }
  // a ModifyDate written another way stays, as one written as an Exif date does
  { const r = await run(jpegOf(exifOf([[0x0132, '2021-07-08 09:10:11']], []))); eq([r.action, r.changes.map((c) => c.field)], ['add', ['DateTimeOriginal', 'DateTimeDigitized']], 'a ModifyDate written another way: kept'); }
  // a time zone field beside a new time: kept, and said
  { const r = await run(jpegOf(exifOf([], [[0x9003, '    :  :     :  :  '], [0x9011, '+09:00']]))); eq([r.zone, r.notes.includes('zone'), await dates(r.blob)], ['+09:00', true, [D, D, '+09:00']], 'the time zone field'); }
  // a year, or a year and a month, in XMP is a date taken too
  for (const v of ['2020', '2020-01']) { const b = jpegOf(xmpOf(`exif:DateTimeOriginal="${v}"`)); eq((await run(b)).action, 'xmp', `XMP date "${v}"`); eq([(await run(b, { overwrite: true })).action, (await run(b)).now], ['xmp', v], `XMP date "${v}": not replaced`); }
  // Replace ticked and no date taken there: a ModifyDate stays all the same, and every other answer is as without it
  const DT = '2021:07:08 09:10:11', OLD = '2001:02:03 04:05:06', modify = async (r) => { const p = path.join(TMP, 'odd.jpg'); fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer())); return execFileSync('exiftool', ['-s3', '-EXIF:ModifyDate', p], { encoding: 'utf8' }).trim(); };
  for (const overwrite of [false, true]) { const r = await run(jpegOf(exifOf([[0x0132, DT]], [])), { overwrite }); eq([r.action, r.changes.map((c) => c.field), await modify(r), (await dates(r.blob)).slice(0, 2)], ['add', ['DateTimeOriginal', 'DateTimeDigitized'], DT, [D, D]], `a ModifyDate alone, overwrite ${overwrite}: kept`); }
  for (const [what, b, off, on] of [['a blank date', jpegOf(exifOf([[0x0132, DT]], [[0x9003, '0000:00:00 00:00:00']])), 'add', 'add'], ['no Exif', jpegOf(), 'add', 'add'], ['the same date', jpegOf(exifOf([[0x0132, DT]], [[0x9003, D], [0x9004, D]])), 'same', 'same'],
    ['a date in XMP', jpegOf(exifOf([[0x0132, DT]], []), xmpOf('exif:DateTimeOriginal="2020-01-02"')), 'xmp', 'xmp'], ['another date', jpegOf(exifOf([[0x0132, DT]], [[0x9003, OLD]])), 'has', 'overwrite'], ['a date written another way', jpegOf(exifOf([[0x0132, DT]], [[0x9003, '2020-01-02']])), 'odd', 'overwrite'],
    ['a PNG', blobOf(path.join(TMP, 'in', samples.find((s) => s.action === 'format' && /\.png$/.test(s.file)).file)), 'format', 'format']]) {
    const n1 = what === 'a PNG' ? 'a.png' : NAME, got = []; for (const overwrite of [false, true]) { const r = await M.photoDate(b, n1, { date: D, edit: true, overwrite }); got.push(r.action); if (r.action === 'add' && what !== 'no Exif') eq(await modify(r), DT, `${what}, overwrite ${overwrite}: ModifyDate kept`); else if (r.action !== 'add' && r.action !== 'overwrite') eq(r.blob, null, `${what}: no copy`); }
    eq(got, [off, on], `${what}: Replace off and on`);
  }
  // two Exif blocks: a date taken in the second is there (it was added to the first, and the file held two)
  { const none = exifOf([[0x010f, 'M']], []), has = exifOf([], [[0x9003, OLD]]);
    for (const [what, b] of [['in the second block', jpegOf(none, has)], ['in both', jpegOf(has, has)]]) { const a = await run(b), o = await run(b, { overwrite: true }); eq([a.action, a.now, a.blob, o.action, o.now, o.blob], ['has', OLD, null, 'far', OLD, null], `a date taken ${what}: left alone, also with Replace`); }
    const r = await run(jpegOf(has, none), { overwrite: true }); eq([r.action, (await dates(r.blob)).slice(0, 2)], ['overwrite', [D, D]], 'in the first block alone: replaced');
    const e = await run(jpegOf(none, none)); eq([e.action, (await dates(e.blob)).slice(0, 2)], ['add', [D, D]], 'in neither: added');
    for (const tail of ['', 'II*\0', 'II*\0\xff\xff\xff\xff']) eq((await run(jpegOf(none, segOf(0xe1, Buffer.from('Exif\0\0' + tail, 'latin1'))))).action, 'add', 'a second block with nothing to read'); }
  // a date taken in the main directory: replaced there too (the old one stayed beside the new)
  { const b = jpegOf(exifOf([[0x9003, OLD]], [])), a = await run(b), r = await run(b, { overwrite: true }), p = path.join(TMP, 'odd.jpg'); eq([a.action, a.now], ['has', OLD], 'a date taken in the main directory: there'); fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer()));
    eq([r.action, r.changes.find((c) => c.field === 'DateTimeOriginal').from, execFileSync('exiftool', ['-a', '-G1', '-s', '-DateTimeOriginal', '-CreateDate', p], { encoding: 'utf8' }).trim().split('\n').map((x) => x.replace(/ +/g, ' '))], ['overwrite', OLD, [`[ExifIFD] DateTimeOriginal : ${D}`, `[ExifIFD] CreateDate : ${D}`]], 'and replaced, with one value left'); }
  // a directory said to be inside the header of its block: refused
  { const t = new Uint8Array(600); t.set([0x49, 0x49, 42, 0, 2, 0, 0, 0]); let e = null; try { M.addToExif(t, D); } catch (x) { e = x; } eq(e && e.code, 'damaged', 'an Exif directory at 2, inside the header'); }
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
    { form: 'other-date', text: '2023-05-14', date: '2023:05:14 12:00:00', time: 'noon', left: '2103', others: [] }, { form: 'x', text: null, date: null, why: 'clock', seen: '2023:05:14', others: [{ text: '2024-01-02' }] }, { form: 'x', text: '14-05-2023-10-11', date: null, why: 'order', seen: null, others: [] },
    { form: 'x', text: 'IMG_19850514', date: null, why: 'old', seen: '1985:05:14 12:00:00', others: [] }, { form: 'pixel', text: 'PXL_1', date: '2023:05:14 21:03:12', time: 'name', others: [{ text: '2024-01-02' }] }];
  const ends = [];
  let made = 0;
  for (const read of reads) for (const action of ['add', 'overwrite', 'same', 'has', 'odd', 'far', 'xmp', 'format', null, 'other']) for (const now of [null, '', '2020:01:02 03:04:05', '2020-01-02']) for (const changes of [[], [{ field: 'DateTimeOriginal' }], [{}]])
    for (const kind of [null, 'jpeg', 'png', 'gif', 'zzz']) for (const notes of [[], ['iptc', 'zone', 'unknown-note']]) for (const flags of [{ number: true, overwrite: false }, { number: false, overwrite: true }]) {
      const x = X.rowText({ name: 'a.jpg', read, action, now, nowField: now ? null : undefined, changes, kind, notes, error: null }, T, flags);
      ends.push(...Object.values(x)); made++;
    }
  for (const code of ['empty', 'unknown', 'mismatch', 'cut', 'damaged', 'exifFull', 'mpf', 'read', 'memory', 'internal', 'nothing-known', null])
    for (const err of [{ code }, { code, why: '', real: null, ext: '', realExt: null }, { code, why: 'a reason', real: 'png', ext: 'jpg', realExt: 'png' }])
      for (const name of ['', null, 'b.jpg']) { ends.push(...Object.values(X.rowText({ name, read: null, error: err }, T))); made++; }
  ends.push(X.countsLine([], T), X.countsLine([{ error: { code: 'mpf' } }, { action: null }, { kind: 'png' }], T));
  const bad = ends.filter((t) => typeof t !== 'string' || !t.trim() || /[,:;]\s*$|\s$|\bundefined\b|\bnull\b|NaN|\{\w+\}|, ,|, \.|: \.|\(\s*\)/.test(t));
  const cell = (name, o = {}) => X.rowText({ name, read: read(name, o), action: 'add', kind: 'jpeg', notes: [], changes: [] }, T).date;
  eq(cell('scan 2023-05-14 2103.jpg'), '2023-05-14 12:00:00 (12:00: “2103” after the date was not read as a time)', 'digits left: said');
  eq(cell('IMG-20230230-WA0001 2024-01-02.jpg'), '“IMG-20230230-WA0001” is not a date on the calendar. The name also holds 2024-01-02, which is not used.', 'the first refused, the other named');
  eq(cell('IMG_20230514_256199.jpg'), '“IMG_20230514_256199” holds a time that is not on the clock, so its date is not used either', 'a time not on the clock: said');
  eq([X.rowText({ name: 'a.gif', kind: 'gif', action: 'format' }, T).now, X.sortRow({ action: 'odd', kind: 'jpeg' })], ['Not looked for in this format', 'has'], 'a GIF\'s own date is not looked for; an odd date counts as one there');
  eq(cell('scan 2023-05-14.jpg'), '2023-05-14 12:00:00 (12:00: no time was read from the name)', 'noon: said as what was read');
  // the size over the limit is said with the page's own number
  { const lim = Math.ceil(M.OUT_LIMITS.bytes / 1048576).toLocaleString('en-US'), md = fs.readFileSync(path.join(ROOT, 'content/en/add-photo-date-from-filename.md'), 'utf8'), js = fs.readFileSync(path.join(ROOT, 'src/tools/add-photo-date-from-filename.js'), 'utf8');
    eq([lim, md.includes(`or ${lim} MiB or more together`), T.pfnOutBig.includes('must stay under {limit} MiB'), js.includes('limit: num(Math.ceil(r.error.limit / MIB))')], ['4,080', true, true, true], 'one number for the size limit'); }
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
