// Rename Photos by Date Taken: the date reader (src/rename-dates.js) and the names (src/rename-plan.js) on the made-up
// files of research/rename-photos-by-date-taken/make_samples.py (made into a temporary folder; its samples.csv says what
// each file holds, from what was written, not from this site's code), on public camera files (the sample sets heic and
// motion-photo) against the dates exiftool read from them (public-dates.csv), and on rows made here for the names
// (unsafe characters, the same name thousands of times, a pair across two ZIPs).
// The page's numbers come from here: --research writes research/rename-photos-by-date-taken/results.csv (the measures)
// and, when exiftool is on the machine, exiftool-check.csv and public-dates.csv (exiftool's reading, the second reader).
// Usage: node tests/rename-photos.mjs [--research]
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(SITE, 'research/rename-photos-by-date-taken');
const RESEARCH = process.argv.includes('--research');
const imp = (f) => import(pathToFileURL(path.join(SITE, f)).href);
const { readDates, RenameError, READ_LIMITS, appleDate, exifDate } = await imp('src/rename-dates.js');
const P = await imp('src/rename-plan.js');
const { fileStem, csvFormula } = await imp('src/safe-out.js');

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else fails.push(m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const csvParse = (t) => t.replace(/^\ufeff/, '').trim().split('\n').map((line) => { const out = []; let cur = '', q = false; for (const ch of line.replace(/\r$/, '')) { if (q) { if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; });
const blobOf = (p) => new Blob([fs.readFileSync(p)]);
async function read(p, rel) {
  const st = fs.statSync(p), row = { path: rel, size: st.size, lastModified: st.mtimeMs, kind: null, exif: null, video: null, error: null };
  try { Object.assign(row, await readDates(blobOf(p))); } catch (e) { if (!(e instanceof RenameError)) throw e; row.error = { code: e.code, why: e.info.why || '', limit: e.info.limit || 0 }; }
  return row;
}

// ---------- the made-up files ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-rnp-node-'));
const DIR = path.join(tmp, 's');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DIR], { stdio: ['ignore', 'ignore', 'pipe'] });
const S = csvParse(fs.readFileSync(path.join(DIR, 'samples.csv'), 'utf8')).slice(1).map(([p, kind, source, wall, sub, offset, group, truth, note]) => ({ p, kind, source, wall, sub, offset, group, truth, note }))
  .filter((s) => s.kind !== 'not made');
const rows = [];
for (const s of S) rows.push(await read(path.join(DIR, ...s.p.split('/')), s.p));

// each file alone (pairs off, UTC kept): the date a renamer should use, where it came from, its fraction and offset
{
  const p = P.plan(rows, { zone: 'utc', pairs: false });
  let right = 0;
  for (const [k, s] of S.entries()) {
    const it = p.items[k], r = rows[k];
    const got = { kind: r.error ? (s.group === 'damaged' ? s.kind : r.kind) : r.kind, source: it.source || 'none', wall: it.wall || '', sub: it.sub || '', offset: it.offset || '' };
    const want = { kind: s.kind, source: s.source, wall: s.wall, sub: s.sub, offset: s.offset };
    if (s.group === 'damaged') { ok(!!r.error, `${s.p}: refused`); want.kind = got.kind; }
    if (JSON.stringify(got) === JSON.stringify(want)) right++; else fails.push(`${s.p}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
  }
  pass += 0;
  var readRight = right; // (for the results line)
  ok(rows.find((r) => r.path === 'fields/j07-not-a-date.jpg').exif.bad[0].value === '2026:02:30 10:00:00', 'a date that is not on the calendar is named');
  eq(rows.find((r) => r.path === 'damaged/d02-empty.jpg').error.code, 'empty', '0 bytes');
  eq(rows.find((r) => r.path === 'damaged/d01-cut.jpg').error.code, 'cut', 'cut inside Exif');
  eq(rows.find((r) => r.path === 'video/v03-zero.mp4').video.mvhd.value, 0, 'mvhd 0 read as 0');
  eq(p.items[S.findIndex((s) => s.p === 'video/v03-zero.mp4')].why, 'zero', 'mvhd 0: the reason');
  eq(p.items[S.findIndex((s) => s.p === 'none/n02-made-up.cr3')].why, 'kind', 'CR3: not read');
}

// ---------- names: forms, choices, the same name ----------
const at = (p, rel) => p.items[S.findIndex((s) => s.p === rel)];
{
  const base = { zone: 'utc' };
  const want = { dash: '2026-10-12_14-03-22.jpg', compact: '20261012_140322.jpg', dots: '2026-10-12 14.03.22.jpg', mixed: '2026-10-12_140322.jpg', day: '2026-10-12-01.jpg' }; // (day: every file of that day in fields/ is numbered)
  for (const [f, w] of Object.entries(want)) eq(at(P.plan(rows, { ...base, format: f }), 'fields/j01-original.jpg').newName, w, 'form ' + f);
  eq(at(P.plan(rows, { ...base, keepName: true }), 'fields/j01-original.jpg').newName, '2026-10-12_14-03-22_j01-original.jpg', 'keep the old name');
  eq(at(P.plan(rows, { ...base, prefix: 'Trip ', suffix: ' x/y' }), 'fields/j01-original.jpg').newName, 'Trip 2026-10-12_14-03-22 x_y.jpg', 'text before and after (a slash is no folder)');
  const n = P.plan(rows, { ...base, number: true });
  eq([at(n, 'burst-c/DSC_0007.jpg').newName, at(n, 'burst-c/DSC_0010.jpg').newName], ['2026-10-12_15-32-10_001.jpg', '2026-10-12_15-32-10_004.jpg'], 'numbered in date order, per folder');
  const d = P.plan(rows, base);
  eq(at(d, 'names/later.jpg').newName, '2026-10-12_17-10-00-2.jpg', 'a new name a kept name already has: -2');
  eq(at(d, 'names/2026-10-12_17-10-00.jpg').newName, '2026-10-12_17-10-00.jpg', 'a file with no date keeps its name');
  eq([at(d, 'names/same-1.jpg').newName, at(d, 'names/same-2.jpg').newName], ['2026-10-12_17-11-00-1.jpg', '2026-10-12_17-11-00-2.jpg'], 'the same second without fractions: by old name, -1 and -2');
  eq(at(d, 'names/same-2.jpg').seq, { n: 2, of: 2 }, 'the row says it is 2 of 2');
  eq(at(d, 'names/a/b/c/d/e/f/g/h/deep.jpg').dir, 'names/a/b/c/d/e/f/g/h', 'folders kept');
  eq(at(d, 'names/사진 Ünïcode.jpg').newName, '2026-10-12_17-12-00.jpg', 'a Korean name');
  const day = P.plan(rows, { ...base, format: 'day' });
  const fieldsDay = day.items.filter((it) => it.dir === 'fields' && it.wall).sort((a, b) => P.naturalCompare(a.newName, b.newName));
  ok(fieldsDay.length > 10 && fieldsDay.every((it, k) => it.newName.startsWith(`2026-10-12-${String(k + 1).padStart(2, '0')}.`) && (k === 0 || fieldsDay[k - 1].wall <= it.wall)), 'day only: the day\'s files numbered -01, -02 … in time order: ' + fieldsDay.map((it) => it.newName).join(' '));
  const m = P.plan(rows, { ...base, mtime: true });
  eq(at(m, 'none/n03-no-date.jpg').newName, '2026-10-03_04-00-00-2.jpg', 'modified time (1791000000 s, UTC) when asked (n01.gif has the same: -1 and -2)');
  eq(at(m, 'none/n03-no-date.jpg').source, 'mtime', 'modified time: said');
  eq(at(d, 'none/n03-no-date.jpg').newName, 'n03-no-date.jpg', 'modified time off: the name is kept');
}

// ---------- the same name in whatever order the files come ----------
{
  let seed = 12345; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const names = (rs, o) => { const p = P.plan(rs, o); return p.items.map((it) => it.path + ' -> ' + it.dir + '/' + it.newName).sort().join('\n'); };
  for (const o of [{ zone: 'utc' }, { zone: '+02:00', format: 'day' }, { zone: 'utc', number: true, keepName: true }, { zone: 'utc', pairs: false, mtime: true }]) {
    const a = names(rows, o);
    let same = 0;
    for (let k = 0; k < 20; k++) { const sh = rows.slice(); for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; } if (names(sh, o) === a) same++; }
    eq(same, 20, `the same names in 20 orders of the files (${JSON.stringify(o)})`);
  }
  // the same file chosen twice: two names, either order the same pair of names
  const twice = [rows[0], rows[0]], t1 = P.plan(twice, { zone: 'utc' }).items.map((x) => x.newName).sort();
  eq(t1, ['2026-10-12_14-03-22-1.jpg', '2026-10-12_14-03-22-2.jpg'], 'the same file twice');
}

// ---------- advantage 1: the order of a burst (same second) ----------
const measures = [];
const order = (list, key) => list.slice().sort(key).map((it) => it.path);
function agreement(names, truth) { // pairs of files in the same order in both lists / all pairs
  const pos = new Map(truth.map((p, i) => [p, i])); let good = 0, all = 0;
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) { all++; if (pos.get(names[i]) < pos.get(names[j])) good++; }
  return [good, all];
}
{
  const d = P.plan(rows, { zone: 'utc' });
  let files = 0, inPlace = 0, base = 0, sets = 0, setsRight = 0, baseSets = 0;
  for (const set of ['a', 'b', 'c', 'd']) {
    const list = S.map((s, k) => [s, d.items[k]]).filter(([s]) => s.group === 'burst:' + set);
    const truth = list.slice().sort((x, y) => +x[0].truth - +y[0].truth).map(([s]) => s.p);
    const ours = order(list.map((x) => x[1]), (a, b) => P.naturalCompare(a.newName, b.newName));
    // the rule of date, then old name (as other renamers describe theirs): the comparison
    const byOld = order(list.map((x) => x[1]), (a, b) => (a.wall < b.wall ? -1 : a.wall > b.wall ? 1 : 0) || P.naturalCompare(a.oldName, b.oldName));
    files += truth.length; inPlace += ours.filter((p, i) => p === truth[i]).length; base += byOld.filter((p, i) => p === truth[i]).length;
    sets++; if (JSON.stringify(ours) === JSON.stringify(truth)) setsRight++; if (JSON.stringify(byOld) === JSON.stringify(truth)) baseSets++;
    const flag = list[0][1].burst;
    eq(flag, set === 'c' ? 'name' : 'sub', `burst ${set}: the row says how the second was ordered`);
  }
  measures.push(['burst', 'files of a same-second set whose new-name order equals the order taken', inPlace, files]);
  measures.push(['burst', 'same-second sets in the order taken', setsRight, sets]);
  measures.push(['burst-by-old-name', 'the same files ordered by date, then old name: in the order taken', base, files]);
  measures.push(['burst-by-old-name', 'sets in the order taken by date, then old name', baseSets, sets]);
  eq([inPlace, files], [files, files], 'every burst file in the order it was taken');
}

// ---------- advantage 2: pairs get one name ----------
{
  for (const [on, label] of [[true, 'pairs'], [false, 'pairs-off']]) {
    const d = P.plan(rows, { zone: '+09:00', pairs: on });
    const groups = {};
    S.forEach((s, k) => { if (s.group.startsWith('pair:')) (groups[s.group] = groups[s.group] || []).push(d.items[k]); });
    let same = 0, n = 0;
    for (const list of Object.values(groups)) { n++; const stems = new Set(list.map((it) => it.newName.replace(/\.[A-Za-z0-9]+(\.xmp)?$/i, ''))); if (stems.size === 1 && list.every((it) => it.wall)) same++; }
    measures.push([label, 'pairs (photo + video, side file or raw) whose files got the same new name before the extension', same, n]);
    if (on) {
      const apart = {};
      S.forEach((s, k) => { if (s.group.startsWith('apart:')) (apart[s.group] = apart[s.group] || []).push(d.items[k]); });
      const kept = Object.values(apart).filter((l) => l.every((it) => !it.lead && it.wall)).length;
      measures.push(['apart', `files of one name whose own dates are more than ${P.PAIR_SECONDS} s apart (2 and 4 years), named apart, each by its own date`, kept, Object.keys(apart).length]);
      eq(kept, Object.keys(apart).length, 'same name, years apart: not paired');
    }
    if (on) {
      eq([same, n], [n, n], 'every pair one name');
      eq(at(d, 'pairs/IMG_2005.NEF.xmp').newName, at(d, 'pairs/IMG_2005.NEF').newName + '.xmp', 'a side file named after the full name keeps that form');
      eq(at(d, 'pairs/IMG_2001.MOV').lead, 'IMG_2001.HEIC', 'the video says whose date it took');
      eq(at(d, 'pairs/IMG_2007.JPG').source, 'apple', 'a pair whose photo has no date: its video names it');
      eq(d.counts.pairs, n, 'pairs counted');
    }
  }
}

// ---------- advantage 3: where each date came from, its time zone; photos and videos of one trip ----------
{
  const d = P.plan(rows, { zone: '+09:00' });
  const shown = d.items.filter((it) => it.source || it.why).length;
  measures.push(['source', 'rows that say where the date came from, or why there is none', shown, d.items.length]);
  // a time zone can be known: the file records an offset (photos, Apple's key) or the time is UTC (movie header)
  const knowable = S.map((s, k) => [s, d.items[k]]).filter(([s, it]) => !it.lead && (s.offset || s.source === 'mvhd'));
  const said = knowable.filter(([s, it]) => (s.offset && it.offset === s.offset) || (s.source === 'mvhd' && it.zone && it.zone.from === 'UTC'));
  measures.push(['zone', 'rows whose time zone the file records or whose time is UTC, with the zone shown', said.length, knowable.length]);
  eq(said.length, knowable.length, 'every knowable zone shown');
  for (const set of ['offset', 'plain', 'apple']) {
    const list = S.map((s, k) => [s, k]).filter(([s]) => s.group === 'mix:' + set), sub = list.map(([, k]) => rows[k]);
    const truth = list.slice().sort((x, y) => +x[0].truth - +y[0].truth).map(([s]) => s.p);
    const sug = P.plan(sub, { zone: 'device', deviceOffset: () => 540 }).suggest;
    if (set === 'offset') eq(sug, '+02:00', 'the photos\' one offset is offered for the videos');
    if (set === 'plain') eq(sug, null, 'no offset recorded: nothing offered');
    for (const [z, label] of [['+02:00', 'the trip\'s zone (+02:00)'], ['+09:00', 'another zone (+09:00, a device at home)'], ['utc', 'UTC kept']]) {
      const p = P.plan(sub, { zone: z });
      const names = p.items.slice().sort((a, b) => P.naturalCompare(a.newName, b.newName)).map((it) => it.path);
      const [g, all] = agreement(names, truth);
      measures.push([`trip-${set}`, `pairs of files in the order taken, by new name, with ${label}`, g, all]);
    }
  }
}

// ---------- names that must not be written as they are ----------
{
  const mk = (p, wall = null, extra = {}) => ({ path: p, size: 10, lastModified: 0, kind: 'jpeg', exif: wall ? { dto: wall, bad: [] } : null, video: null, error: null, ...extra });
  const rs = [mk('../../etc/x.jpg', '2026:01:01 00:00:00'), mk('con.jpg'), mk('a:b?.jpg'), mk('Trip/a.jpg', '2026:01:02 00:00:00'), mk('trip/b.jpg', '2026:01:02 00:00:00'),
    mk('e\u0301.jpg'), mk('\u00e9.jpg'), mk('.hidden.jpg'), mk('x\u202egpj.exe'), mk('dir/\u0000bad.jpg'), mk('a'.repeat(300) + '.jpg', '2026:01:03 00:00:00'), mk('lpt1.jpeg'), mk('Name.JPG'), mk('name.jpg')];
  const p = P.plan(rs, { zone: 'utc', keepName: true, prefix: '../', suffix: '\\..' });
  const seen = new Map();
  for (const it of p.items) {
    const full = (it.dir ? it.dir + '/' : '') + it.newName;
    ok(!/(^|\/)\.\.?(\/|$)/.test(full) && !full.startsWith('/') && !/[\\:*?"<>|\u0000-\u001f\u202e]/.test(full), `unsafe name: ${JSON.stringify(full)}`);
    for (const seg of full.split('/')) { const st = seg.replace(/\.[A-Za-z0-9]+$/, ''); ok(new TextEncoder().encode(seg).length <= 255 && fileStem(st, { maxChars: 1000, maxBytes: 1000 }) === st, `segment not as safe-out makes it: ${JSON.stringify(seg)}`); }
    const k = full.normalize('NFC').toLowerCase();
    ok(!seen.has(k), `two files under one name: ${full}`); seen.set(k, it.path);
  }
  eq(p.items[0].dir, 'folder/folder/etc', '.. is no folder');
  eq(p.items[1].newName, '_con.jpg', 'a device name');
  eq(p.items[3].dir, p.items[4].dir, 'Trip and trip are one folder');
  ok(p.items[3].newName !== p.items[4].newName, 'Trip/a and trip/b: two names');
  ok(p.items.filter((it) => it.cleaned).length >= 4, 'cleaned names counted');
}

// ---------- pairs whose dates are far apart, pairs named by modified time, a kept name with backslashes ----------
{
  const mk = (p, extra) => ({ path: p, size: 1, lastModified: 0, kind: 'jpeg', exif: null, video: null, error: null, ...extra });
  const ex = (d) => ({ exif: { dto: d, bad: [] } });
  const vid = (ms) => ({ kind: 'video', video: { mvhd: { version: 0, value: 1, ms }, apple: null } });
  const rs = [mk('f/a.jpg', ex('2019:05:01 10:00:00')), mk('f/a.png', { kind: 'png', ...ex('2021:06:02 11:00:00') }),
    mk('f/IMG_0001.JPG', ex('2019:05:01 10:00:00')), mk('f/IMG_0001.MOV', vid(Date.UTC(2023, 0, 1, 0, 0, 0))),
    mk('f/IMG_0002.HEIC', { kind: 'heic', exif: { dto: '2026:10:12 16:00:00', offO: '+09:00', bad: [] } }), mk('f/IMG_0002.MOV', vid(Date.UTC(2026, 9, 12, 7, 0, 1))),
    mk('f/IMG_0003.JPG', ex('2026:10:12 16:00:00')), mk('f/IMG_0003.DNG', { kind: 'tiff', ...ex('2026:10:12 16:00:30') }), mk('f/IMG_0003.AAE', { kind: 'other' }),
    mk('f/IMG_0004.JPG', ex('2026:10:12 16:00:00')), mk('f/IMG_0004.DNG', { kind: 'tiff', ...ex('2026:10:12 16:02:00') })];
  for (const zone of ['+09:00', 'utc', '-12:00']) {
    const p = P.plan(rs, { zone }), by = Object.fromEntries(p.items.map((it) => [it.oldName, it]));
    ok(!by['a.png'].lead && by['a.png'].apart && by['a.png'].newName.startsWith('2021-06-02'), `a.jpg (2019) and a.png (2021) stay apart, each by its date (${zone})`);
    ok(!by['IMG_0001.MOV'].lead && !!by['IMG_0001.MOV'].apart && /^(2022-12-31|2023-01-01)/.test(by['IMG_0001.MOV'].newName), `a 2019 photo and a 2023 video of one name stay apart (${zone})`);
    eq(by['IMG_0002.MOV'].lead, 'IMG_0002.HEIC', `a Live Photo pair stays one whatever zone is chosen for its movie header (${zone})`);
    ok(by['IMG_0003.DNG'].lead === 'IMG_0003.JPG' && by['IMG_0003.AAE'].lead === 'IMG_0003.JPG', 'raw 30 s from its JPG, and the side file: one name');
    ok(!by['IMG_0004.DNG'].lead && by['IMG_0004.DNG'].apart.seconds === 120, 'raw 2 min from its JPG: apart, the gap said');
  }
  eq(P.PAIR_SECONDS, 60, 'the pair limit the page states');
  // modified time: a pair with no date read in it takes the photo's modified time, the side file too
  const mt = [mk('g/a.jpg', { lastModified: Date.UTC(2026, 0, 2, 3, 4, 5) }), mk('g/a.aae', { kind: 'other', lastModified: Date.UTC(2026, 5, 1) }), mk('g/b.jpg', { lastModified: Date.UTC(2026, 0, 2, 3, 4, 5) }), mk('g/b.png', { kind: 'png', lastModified: Date.UTC(2026, 3, 1) })];
  const m = P.plan(mt, { zone: 'utc', mtime: true }), mb = Object.fromEntries(m.items.map((it) => [it.oldName, it]));
  eq([mb['a.jpg'].newName, mb['a.aae'].newName], ['2026-01-02_03-04-05-1.jpg', '2026-01-02_03-04-05-1.aae'], 'modified time: the side file takes its photo\'s name');
  ok(!mb['b.png'].lead && mb['b.png'].apart, 'modified time: two photos of one name, months apart, stay apart');
  // a kept old name with backslashes and a slash: its words stay, the date too
  const k = P.plan([mk('h/C:\\evil\\x.jpg', ex('2026:10:12 14:03:22')), mk('h/..\\..\\y.jpg', ex('2026:10:12 14:03:23'))], { zone: 'utc', keepName: true });
  eq(k.items.map((it) => it.newName), ['2026-10-12_14-03-22_C__evil_x.jpg', '2026-10-12_14-03-23__.._y.jpg'], 'keep the old name: backslashes become _ and the date stays');
}

// ---------- the list (CSV) and the ZIP files ----------
{
  const mk = (p, wall, size, extra = {}) => ({ path: p, size, lastModified: 0, kind: 'jpeg', exif: wall ? { dto: wall, bad: [] } : null, video: null, error: null, ...extra });
  const list = P.csvOf(P.plan([mk('=cmd.jpg', null, 1), mk('ok.jpg', '2026:01:01 00:00:00', 1)], { zone: 'utc' }).items, { formula: csvFormula });
  eq(list.formulas, 2, 'cells that look like formulas counted (old and new name of =cmd.jpg)');
  ok(list.text.startsWith('\ufeffFolder,Old name,New name,Date used,Date from,Time zone,Named with,Same second,Note,In ZIP\r\n'), 'the list\'s head');
  const rs = [mk('a/IMG_1.HEIC', '2026:01:01 00:00:01', 600), mk('a/IMG_1.MOV', null, 600, { kind: 'video', exif: null }), mk('a/IMG_2.jpg', '2026:01:01 00:00:02', 600), mk('a/big.jpg', '2026:01:01 00:00:03', 5000), mk('a/IMG_3.jpg', '2026:01:01 00:00:04', 100)];
  const p = P.plan(rs, { zone: 'utc' }), z = P.zipParts(p.items, { limits: { bytes: 2000, entries: 4 } });
  eq(z.tooBig, [3], 'a file larger than a ZIP alone: left out');
  ok(z.parts.every((part) => !part.includes(0) || part.includes(1)), 'a pair is never split between two ZIPs');
  eq(z.parts.flat().sort(), [0, 1, 2, 4], 'every other file in a ZIP');
  ok(z.parts.length >= 2 && z.parts.every((part) => part.length + 1 <= 4), 'at most the entries a ZIP holds, with the list');
  const many = P.zipParts(Array.from({ length: 70000 }, (_, i) => ({ i, size: 10, dir: '', newName: `f${i}.jpg`, lead: null })));
  eq([many.parts.length, many.parts[0].length], [2, 65534], '70,000 files: two ZIPs, the first with 65,534 and the list');
}

// ---------- hostile inputs to the reader (each refused with its error, or read) ----------
{
  const u8 = (...a) => Uint8Array.from(a.flat());
  const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const box = (t, payload) => [...be32(8 + payload.length), ...[...t].map((c) => c.charCodeAt(0)), ...payload];
  const tryRead = async (bytes) => { try { return await readDates(new Blob([bytes])); } catch (e) { return e instanceof RenameError ? { refused: e.code } : { threw: String(e) }; } };
  // an IFD that says it holds 65,535 entries
  const tiffHuge = u8([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0xff, 0xff]);
  eq((await tryRead(tiffHuge)).refused, 'damaged', 'a directory of 65,535 entries');
  // the Exif pointer pointing back at IFD0: read once, no loop
  const loop = u8([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x69, 0x87, 4, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0]);
  ok(!(await tryRead(loop)).threw, 'an Exif pointer to itself');
  // a box that says it is 2^40 bytes
  eq((await tryRead(u8(box('ftyp', [...'isom'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0])), [0, 0, 0, 1], [...'moov'].map((c) => c.charCodeAt(0)), [0, 0, 1, 0, 0, 0, 0, 0]))).refused, 'cut', 'a 64-bit box size past the end');
  // a JPEG of 10,001 one-byte comment blocks
  const segs = []; for (let i = 0; i < 10001; i++) segs.push(0xff, 0xfe, 0, 2);
  eq((await tryRead(u8([0xff, 0xd8], segs))).error?.code || (await tryRead(u8([0xff, 0xd8], segs))).refused, 'limit', 'more JPEG blocks than the limit');
  ok(READ_LIMITS.segments === 10000 && READ_LIMITS.head === 16 << 20 && READ_LIMITS.meta === 64 << 20, 'the limits the page states');
  // a JPEG of 17 MB of 0xFF fill bytes after its start: said as the 16 MB limit, not read byte by byte to its end
  { const f = new Uint8Array(17 << 20).fill(0xff); f[1] = 0xd8; const r = await tryRead(f); eq(r.refused, 'limit', 'fill bytes past 16 MB: the limit'); }
  { const f = new Uint8Array(4 << 20).fill(0xff); f[1] = 0xd8; const r = await tryRead(f); eq(r.refused, 'cut', 'a file of fill bytes under the limit: cut short'); }
  // a HEIC whose meta box is 64 MB and one byte (in memory, not a file): said as the limit, not read
  { const n = (64 << 20) + 1, ftyp = box('ftyp', [...'heic', 0, 0, 0, 0, ...'mif1'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c))), big = new Uint8Array(ftyp.length + n);
    big.set(ftyp); big.set([...be32(n), ...'meta'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)), ftyp.length);
    const r = await tryRead(big); eq([r.refused, r.refused ? undefined : r], ['limit', undefined], 'a meta box over 64 MB'); }
  // Apple's date text in the forms seen and others
  eq(appleDate('2026-10-12T14:03:22+0900'), { wall: '2026:10:12 14:03:22', offset: '+09:00' }, 'Apple date +0900');
  eq(appleDate('2026-10-12T14:03:22.123-05:30'), { wall: '2026:10:12 14:03:22', offset: '-05:30' }, 'Apple date with a fraction and -05:30');
  eq(appleDate('2026-10-12T14:03:22Z'), { wall: '2026:10:12 14:03:22', offset: '+00:00' }, 'Apple date Z');
  eq(appleDate('2026-02-30T14:03:22+0900'), null, 'Apple date not on the calendar');
  eq([exifDate('2024:02:29 00:00:00'), exifDate('2023:02:29 00:00:00'), exifDate('2026:10:12 24:00:00')], ['2024:02:29 00:00:00', null, null], 'Exif dates on the calendar only');
}

// ---------- time in step with the input (tests/timing.mjs) ----------
{
  const row = (i, wall, name) => ({ path: name || `d${i % 50}/IMG_${i}.jpg`, size: 1000, lastModified: 0, kind: 'jpeg', exif: { dto: wall, subO: String(i % 1000), bad: [] }, video: null, error: null });
  const T = (n, fn) => () => fn(n);
  await linear(ok, { name: 'plan: n photos in 50 folders', sizes: [20000, 60000], make: (n) => { const rs = Array.from({ length: n }, (_, i) => row(i, `2026:10:12 ${String(Math.floor(i / 3600) % 24).padStart(2, '0')}:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`)); return () => P.plan(rs, { zone: 'utc' }); } });
  await linear(ok, { name: 'plan: n photos of one second, one folder (-2 … -n)', sizes: [5000, 15000], make: (n) => { const rs = Array.from({ length: n }, (_, i) => ({ ...row(i, '2026:10:12 10:00:00', `IMG_${i}.jpg`), exif: { dto: '2026:10:12 10:00:00', bad: [] } })); return () => P.plan(rs, { zone: 'utc' }); } });
  await linear(ok, { name: 'plan: n files of one name, no date (-2 … -n)', sizes: [5000, 15000], make: (n) => { const rs = Array.from({ length: n }, () => ({ path: 'same.jpg', size: 1, lastModified: 0, kind: 'jpeg', exif: null, video: null, error: null })); return () => P.plan(rs, { zone: 'utc' }); } });
  await linear(ok, { name: 'list (CSV) of n files', sizes: [20000, 60000], make: (n) => { const p = P.plan(Array.from({ length: n }, (_, i) => row(i, '2026:10:12 10:00:00')), { zone: 'utc' }); return () => P.csvOf(p.items, { formula: csvFormula }); } });
  void T;
}

// ---------- public camera files: the reader against exiftool's reading (public-dates.csv) ----------
// the sets: fixtures/public-samples/heic (phones and cameras: Apple, Samsung, Sony) and fixtures/public-samples/motion-photo (Pixel, Samsung)
const PUBLIC = [['heic', /\.(heic|hif)$/i, path.join(SITE, '../fixtures/public-samples/heic')], ['motion-photo', /\.(jpg|heic)$/i, path.join(SITE, '../fixtures/public-samples/motion-photo')]];
const pubFiles = PUBLIC.flatMap(([set, re, dir]) => fs.readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => `${set}/${f}`));
// (each set by its own folder: a test that names the whole public-samples folder is in the scope of every set's change)
const pubPath = (f) => { const [set, ...rest] = f.split('/'); return path.join(PUBLIC.find((x) => x[0] === set)[2], ...rest); };
const exiftool = spawnSync('exiftool', ['-ver'], { encoding: 'utf8' }).status === 0 ? spawnSync('exiftool', ['-ver'], { encoding: 'utf8' }).stdout.trim() : null;
const exifOf = (files, base) => {
  const out = execFileSync('exiftool', ['-j', '-n', '-EXIF:DateTimeOriginal', '-EXIF:CreateDate', '-EXIF:ModifyDate', '-EXIF:SubSecTimeOriginal', '-EXIF:OffsetTimeOriginal', ...files.map((f) => path.join(base, f))], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return JSON.parse(out).map((o) => ({ file: path.relative(base, o.SourceFile).split(path.sep).join('/'), dto: asReader('dto', o.DateTimeOriginal), dtd: asReader('dtd', o.CreateDate), dt: asReader('dt', o.ModifyDate), subO: asReader('subO', o.SubSecTimeOriginal), offO: asReader('offO', o.OffsetTimeOriginal) }));
};
// a date field as the reader keeps it: the date, "not a date: <text>" (passed over and named on the page), or "" (none,
// blanks or zeros: unknown); exiftool's values are put in the same three forms
const NAMES = { dto: 'DateTimeOriginal', dtd: 'DateTimeDigitized', dt: 'DateTime' };
const mine = (r) => { const e = r.exif || {}, bad = (f) => (e.bad || []).find((b) => b.field === NAMES[f]); const d = (f) => e[f] || (bad(f) ? 'not a date: ' + bad(f).value : ''); return { dto: d('dto'), dtd: d('dtd'), dt: d('dt'), subO: e.subO || '', offO: e.offO || '' }; };
const asReader = (f, v) => { v = String(v == null ? '' : v).trim(); if (!f.startsWith('d')) return v; if (/^[\s:]*$/.test(v) || v === '0000:00:00 00:00:00') return ''; return exifDate(v) ? v : 'not a date: ' + v; };
const FIELDS = ['dto', 'dtd', 'dt', 'subO', 'offO'];
{
  const pubCsv = path.join(RES, 'public-dates.csv');
  let recorded;
  if (RESEARCH && exiftool) {
    recorded = PUBLIC.flatMap(([set, , dir]) => exifOf(pubFiles.filter((f) => f.startsWith(set + '/')).map((f) => f.slice(set.length + 1)), dir).map((r) => ({ ...r, file: `${set}/${r.file}` })));
    fs.writeFileSync(pubCsv, ['file,DateTimeOriginal,DateTimeDigitized,DateTime,SubSecTimeOriginal,OffsetTimeOriginal', ...recorded.map((r) => [r.file, ...FIELDS.map((f) => `"${r[f]}"`)].join(','))].join('\n') + '\n');
  } else recorded = csvParse(fs.readFileSync(pubCsv, 'utf8')).slice(1).map(([file, dto, dtd, dt, subO, offO]) => ({ file, dto, dtd, dt, subO, offO }));
  let same = 0, fields = 0;
  for (const rec of recorded) {
    const r = await read(pubPath(rec.file), rec.file), m = mine(r);
    for (const f of FIELDS) { fields++; if (m[f] === rec[f]) same++; else fails.push(`public ${rec.file} ${f}: reader ${m[f]}, exiftool ${rec[f]}`); }
  }
  measures.push(['public-subsec', 'public files (the heic and motion-photo sample sets) that record SubSecTimeOriginal', recorded.filter((r) => r.subO).length, recorded.length]);
  measures.push(['public-files', `fields read the same as exiftool${exiftool ? ' ' + exiftool : ''} on public camera files (the heic and motion-photo sample sets; ${recorded.length} files x 5 date fields)`, same, fields]);
}
// the made-up files read by exiftool too (with --research and exiftool on the machine)
if (RESEARCH && exiftool) {
  const files = S.filter((s) => s.group !== 'damaged').map((s) => s.p);
  const ex = exifOf(files, DIR), lines = ['file,field,exiftool,reader,same'];
  let same = 0, n = 0;
  for (const e of ex) {
    const k = S.findIndex((s) => s.p === e.file), r = rows[k], m = mine(r);
    for (const f of FIELDS) { n++; if (e[f] === m[f]) same++; lines.push([e.file, f, `"${e[f]}"`, `"${m[f]}"`, e[f] === m[f] ? 'yes' : 'no'].join(',')); }
  }
  // videos: exiftool's QuickTime CreateDate (UTC) and Keys CreationDate against the reader's
  const vids = S.filter((s) => s.kind === 'video' && s.group !== 'damaged').map((s) => s.p);
  const vj = JSON.parse(execFileSync('exiftool', ['-j', '-QuickTime:CreateDate', '-Keys:CreationDate', ...vids.map((f) => path.join(DIR, f))], { encoding: 'utf8' }));
  for (const o of vj) {
    const rel = path.relative(DIR, o.SourceFile).split(path.sep).join('/'), r = rows[S.findIndex((s) => s.p === rel)];
    const mv = r.video.mvhd && r.video.mvhd.ms != null ? P.wallAt(r.video.mvhd.ms, 0) : '0000:00:00 00:00:00';
    const ap = r.video.apple ? `${r.video.apple.wall}${r.video.apple.offset || ''}` : '';
    const eCreate = o.CreateDate || '', eKeys = (o.CreationDate || '').replace(/^(\d{4}):(\d\d):(\d\d) /, '$1:$2:$3 ');
    n += 2; same += (eCreate === mv) + (eKeys === ap);
    lines.push([rel, 'movie header CreateDate (UTC)', eCreate, mv, eCreate === mv ? 'yes' : 'no'].join(','), [rel, 'Keys CreationDate', eKeys, ap, eKeys === ap ? 'yes' : 'no'].join(','));
  }
  fs.writeFileSync(path.join(RES, 'exiftool-check.csv'), lines.join('\n') + '\n');
  measures.push(['exiftool', `fields read the same as exiftool ${exiftool} on the made-up files`, same, n]);
  ok(same === n, `exiftool and the reader differ on ${n - same} of ${n} fields (exiftool-check.csv)`);
}

// ---------- stored or compressed: what deflate saves on public camera files ----------
{
  let raw = 0, packed = 0, n = 0;
  for (const f of pubFiles) { const b = fs.readFileSync(pubPath(f)); raw += b.length; packed += zlib.deflateRawSync(b, { level: 6 }).length; n++; }
  measures.push(['store', `bytes of ${n} public camera files (HEIC and JPG) after deflate level 6 (Node zlib ${process.versions.zlib}), per 1,000 bytes stored`, Math.round((packed / raw) * 1000), 1000]);
}

// ---------- the results ----------
measures.unshift(['read', `made-up files whose date, its source, fraction and offset were read as samples.csv says (${S.length} files)`, readRight, S.length]);
if (RESEARCH) {
  const date = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(RES, 'results.csv'), ['measure,what,count,of,date,node', ...measures.map((m) => [m[0], `"${m[1].replace(/"/g, '""')}"`, m[2], m[3], date, process.version].join(','))].join('\n') + '\n');
}
fs.rmSync(tmp, { recursive: true, force: true });
for (const m of measures) console.log(`${m[0]}: ${m[2]} of ${m[3]} — ${m[1]}`);
for (const f of fails) console.log('FAIL ' + f);
console.log(`rename-photos: ${pass} checks passed, ${fails.length} failed; ${S.length} made-up files, ${pubFiles.length} public files`);
process.exit(fails.length ? 1 : 0);
