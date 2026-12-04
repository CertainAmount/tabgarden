// Rename Photos by Date Taken: from the dates read in each file (src/rename-dates.js, through src/rename-photos-worker.js)
// to the new names, the table's sentences, the list of names (CSV) and how the copies are split into ZIP files. No DOM,
// no clock: the same rows and choices give the same names in whatever order the files were chosen (tests/rename-photos.mjs
// shuffles them).
//
// Which date names a file (the first there):
//   photo  Exif DateTimeOriginal, then DateTimeDigitized, then DateTime: a clock time with no time zone, used as written
//          (it is not moved into this device's time zone); its offset field (OffsetTimeOriginal …) is shown when there
//   video  Apple's com.apple.quicktime.creationdate (a clock time with its offset): its clock time as written; else the
//          movie header's creation time, which is in UTC: turned into the chosen time zone, and the row says so
//   any    when asked (mtime): the file's modified time, an instant, turned into the chosen time zone like a video's
//   none   the name is kept, and the row says no date was found
// Pairs: files in the same folder with the same name before the extension (IMG_1234.HEIC and IMG_1234.MOV of a Live
// Photo, IMG_1234.JPG and IMG_1234.AAE, a raw file and its JPG, IMG_1234.CR2 and IMG_1234.CR2.xmp) take the new name of
// the one photo whose date is used (when pairs is on). Same second: files of one second are put in the order of their
// fractions of a second (SubSecTime…) when every one of them has one, else in the order of their original names, and the
// rows say which. Files whose new names come out the same in one folder (the same second, or the same day) are all
// numbered -1, -2 … in that order; a new name a kept name already has gets -2, -3 …
// Every name is made by src/safe-out.js fileStem (characters Windows and macOS refuse, device names, length), and compared
// as a file system that ignores case and the Unicode form sees it.
//
// plan(rows, opts) -> { items, counts, suggest }
//   rows: one per chosen file: { path, size, lastModified, kind, exif, video, error } (path: folders and name, '/' between)
//   opts: { format, prefix, suffix, keepName, number, pairs, mtime, zone: 'device' | 'utc' | '+HH:MM', deviceOffset }
//   items[i] (for rows[i]): { dir, oldName, newName, ext, kept, wall, source, sub, offset, zone, lead, burst, dup, cleaned,
//     unit, why }
// csvOf(items) -> { text, formulas };  zipParts(items, sizes, limits) -> { parts: [[index…]], tooBig: [index…] }
import { fileStem } from './safe-out.js';
import { exifDate, offsetMinutes } from './rename-dates.js';

export const FORMATS = {
  dash: (p) => `${p.y}-${p.mo}-${p.d}_${p.h}-${p.mi}-${p.s}`,      // 2026-10-12_14-03-22
  compact: (p) => `${p.y}${p.mo}${p.d}_${p.h}${p.mi}${p.s}`,       // 20261012_140322
  dots: (p) => `${p.y}-${p.mo}-${p.d} ${p.h}.${p.mi}.${p.s}`,      // 2026-10-12 14.03.22
  mixed: (p) => `${p.y}-${p.mo}-${p.d}_${p.h}${p.mi}${p.s}`,       // 2026-10-12_140322
  day: (p) => `${p.y}-${p.mo}-${p.d}`,                             // 2026-10-12
};
const partsOf = (wall) => { const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(wall); return m && { y: m[1], mo: m[2], d: m[3], h: m[4], mi: m[5], s: m[6] }; };
export const showDate = (wall) => (wall ? wall.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3') : '');
const pad = (n, w = 2) => String(n).padStart(w, '0');
// an offset in minutes as "+09:00"
export const offsetText = (min) => `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`;
// the clock time of an instant (ms since 1970 UTC) at an offset, as an Exif date; null outside the years 1 to 9999
export function wallAt(ms, minutes) {
  if (!Number.isFinite(ms)) return null;
  const t = new Date(ms + minutes * 60000), y = t.getUTCFullYear();
  if (!(y >= 1 && y <= 9999)) return null;
  return `${pad(y, 4)}:${pad(t.getUTCMonth() + 1)}:${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}
const DEVICE = (ms) => -new Date(ms).getTimezoneOffset();
// the offset (minutes) the chosen zone gives an instant
function zoneAt(zone, ms, deviceOffset) {
  if (zone === 'utc') return 0;
  const m = offsetMinutes(zone);
  return m != null ? m : deviceOffset(ms);
}

// ---------- names ----------
// natural order of names: runs of digits as numbers (IMG_9 before IMG_10), letters ignoring case; ties by code points.
// natKey(name) is made once per name (a sort of 100,000 names compares each about 17 times)
export const natKey = (s) => (String(s).normalize('NFC').toLowerCase().match(/\d+|\D+/g) || []).map((p) => (/^\d/.test(p) ? [1, p.replace(/^0+/, ''), p.length] : [0, p, 0]));
export function natCmp(x, y) {
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p[0] && q[0]) {
      if (p[1].length !== q[1].length) return p[1].length - q[1].length;
      if (p[1] !== q[1]) return p[1] < q[1] ? -1 : 1;
      if (p[2] !== q[2]) return p[2] - q[2];
      continue;
    }
    if (p[1] !== q[1] || p[0] !== q[0]) return p[0] !== q[0] ? (p[0] ? -1 : 1) : p[1] < q[1] ? -1 : 1;
  }
  return x.length - y.length;
}
const raw = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const naturalCompare = (a, b) => natCmp(natKey(a), natKey(b)) || raw(a, b);
// the extension of a name ("" when none), and the name without it
const EXT = /\.([A-Za-z0-9]{1,10})$/;
const splitName = (name) => { const m = EXT.exec(name); return m && m.index > 0 ? [name.slice(0, m.index), m[1]] : [name, '']; };
const keyOf = (s) => s.normalize('NFC').toLowerCase();
// a folder path made safe, segment by segment ("" for none): "..", "." and empty segments give "folder"
function safeDir(path) {
  const segs = String(path || '').split('/').slice(0, -1).filter((s) => s !== '');
  return segs.map((s) => fileStem(s, { fallback: 'folder', maxChars: 80 })).join('/');
}
const nameOf = (path) => String(path || '').split('/').pop() || '';
// the fraction of a second ("5" is .5, "050" .05) as a number of nanoseconds, for ordering
const subNs = (s) => (s ? Number(s.slice(0, 9).padEnd(9, '0')) : -1);
const PHOTO = new Set(['jpeg', 'heic', 'png', 'webp', 'tiff']);
const LEAD_EXT = ['heic', 'heif', 'hif', 'jpg', 'jpeg'];
const SIDE_DOUBLE = /\.(xmp)$/i; // IMG_1234.CR2.xmp: the side file of IMG_1234.CR2

// the date a file is named by, on its own
function dateOf(row, opts) {
  const dev = opts.deviceOffset || DEVICE, zone = opts.zone || 'device';
  const ex = row.exif, v = row.video;
  if (ex) {
    for (const [k, sub, off, source] of [['dto', 'subO', 'offO', 'DateTimeOriginal'], ['dtd', 'subD', 'offD', 'DateTimeDigitized'], ['dt', 'sub', 'off', 'DateTime']]) {
      if (ex[k] && exifDate(ex[k])) return { wall: ex[k], source, sub: ex[sub] || null, offset: ex[off] || null, zone: null };
    }
  }
  if (v) {
    if (v.apple && v.apple.wall) return { wall: v.apple.wall, source: 'apple', sub: null, offset: v.apple.offset || null, zone: null };
    if (v.mvhd && v.mvhd.ms != null) {
      const m = zoneAt(zone, v.mvhd.ms, dev), wall = wallAt(v.mvhd.ms, m);
      if (wall) return { wall, source: 'mvhd', sub: null, offset: null, zone: { from: 'UTC', to: offsetText(m) } };
    }
  }
  if (opts.mtime && Number.isFinite(row.lastModified) && row.lastModified > 0) {
    const m = zoneAt(zone, row.lastModified, dev), wall = wallAt(row.lastModified, m);
    if (wall) return { wall, source: 'mtime', sub: null, offset: null, zone: { from: 'instant', to: offsetText(m) } };
  }
  return null;
}
// why a file has no date (for its row): the reader's error, the kind not read, or no field
function whyNone(row) {
  if (row.error) return 'error';
  if (row.kind === 'other') return 'kind';
  if (row.video) return row.video.mvhd && row.video.mvhd.value === 0 ? 'zero' : 'video';
  if (row.exif && row.exif.bad && row.exif.bad.length) return 'bad';
  return row.exif ? 'fields' : 'noexif';
}

// Pairs and their dates. The files of a Live Photo, or a raw file and its JPG, are one moment: in our test files their own
// times are 0 to 2 seconds apart. A file with a date of its own more than PAIR_SECONDS from the photo's stays apart (an
// estimate, 30 times that, not a measured value). A video whose time came from its movie header (UTC, turned into the
// chosen zone, which may be the wrong one) is given the widest gap between two time zones on top, 26 hours (UTC-12:00 to
// UTC+14:00). A side file (.AAE, .XMP …) has no date of its own and always follows; under a photo with a date read in
// it, so does a file named only by its modified time.
export const PAIR_SECONDS = 60, ZONE_SPAN = 26 * 3600;
const wallMs = (w) => { const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(w || ''); if (!m) return NaN; const t = new Date(Date.UTC(2000, m[2] - 1, +m[3], +m[4], +m[5], +m[6])); t.setUTCFullYear(+m[1]); return t.getTime(); };
const ownDate = (x, lead) => !!x.source && x.kind !== 'other' && (x.source !== 'mtime' || lead.source === 'mtime');
const pairLimit = (x, lead) => PAIR_SECONDS + (x.source === 'mvhd' || lead.source === 'mvhd' ? ZONE_SPAN : 0);

export function plan(rows, opts = {}) {
  const format = FORMATS[opts.format] || FORMATS.dash;
  const items = rows.map((r, i) => {
    const oldName = nameOf(r.path), [stem, ext] = splitName(oldName), d = dateOf(r, opts);
    return { i, path: String(r.path || ''), oldName, stem, ext, dir: safeDir(r.path), size: r.size || 0, lastModified: r.lastModified || 0, kind: r.kind || null,
      wall: d ? d.wall : null, source: d ? d.source : null, sub: d ? d.sub : null, offset: d ? d.offset : null, zone: d ? d.zone : null,
      lead: null, apart: null, burst: null, dup: 0, seq: null, number: null, cleaned: false, kept: !d, why: d ? null : whyNone(r), newName: '', unit: null, bad: (r.exif && r.exif.bad) || [], nat: natKey(oldName) };
  });
  // the folders as written (several spellings of one folder, as a file system that ignores case sees it: the first in
  // code point order)
  const dirName = new Map();
  for (const it of items) { const k = keyOf(it.dir); const was = dirName.get(k); if (was === undefined || it.dir < was) dirName.set(k, it.dir); }
  for (const it of items) it.dir = dirName.get(keyOf(it.dir));

  // ---------- units: a file alone, or the files of a pair ----------
  const units = [];
  const byFull = new Map(); // folder + full name -> item
  for (const it of items) byFull.set(keyOf(it.dir + '/' + it.oldName), it);
  const groups = new Map();
  for (const it of items) {
    let base = it.stem;
    // IMG_1234.CR2.xmp goes with IMG_1234.CR2 (its stem is that file's full name)
    if (SIDE_DOUBLE.test(it.oldName) && byFull.has(keyOf(it.dir + '/' + it.stem)) && splitName(it.stem)[1]) { base = splitName(it.stem)[0]; it.inner = splitName(it.stem)[1]; }
    const k = keyOf(it.dir + '/' + base);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  for (const all of groups.values()) {
    // the same name twice (one file chosen twice, or two folders' files that came out as one folder): no pair, each alone
    const once = new Set(), g = [];
    for (const x of all) { const k = keyOf(x.oldName); if (once.has(k)) units.push({ members: [x], lead: x }); else { once.add(k); g.push(x); } }
    // the one whose date names the pair: a photo with an Exif date (DateTimeOriginal first, then HEIC and JPG first),
    // else a video with a date read in it; a modified time leads no pair
    const rank = (x) => [x.source === 'DateTimeOriginal' ? 0 : x.source === 'DateTimeDigitized' ? 1 : x.source === 'DateTime' ? 2 : x.source === 'apple' ? 3 : x.source === 'mvhd' ? 4 : 9,
      PHOTO.has(x.kind) ? 0 : 1, (() => { const k = LEAD_EXT.indexOf(x.ext.toLowerCase()); return k < 0 ? 9 : k; })()];
    const cmp = (a, b) => { const p = rank(a), q = rank(b); for (let k = 0; k < p.length; k++) if (p[k] !== q[k]) return p[k] - q[k]; return byName(a, b); };
    // a modified time leads only when no file of the group has a date read in it (then side files follow it too)
    let dated = g.filter((x) => x.source && x.source !== 'mtime').sort(cmp);
    if (!dated.length) dated = g.filter((x) => x.source === 'mtime').sort(cmp);
    if (opts.pairs !== false && g.length > 1 && dated.length) {
      const lead = dated[0], members = [lead];
      for (const x of g) {
        if (x === lead) continue;
        // a file with a date of its own far from the photo's is not its pair (a.jpg of 2019 and a.png of 2021): named
        // by its own date, and its row says why
        const gap = ownDate(x, lead) ? Math.abs(wallMs(x.wall) - wallMs(lead.wall)) / 1000 : 0;
        if (gap > pairLimit(x, lead)) { x.apart = { file: lead.oldName, seconds: Math.round(gap) }; units.push({ members: [x], lead: x }); continue; }
        x.lead = lead.oldName; x.leadIndex = lead.i; x.wall = lead.wall; x.sub = lead.sub; x.source = lead.source; x.offset = lead.offset; x.zone = lead.zone; x.kept = false; x.why = null;
        members.push(x);
      }
      units.push({ members: [lead, ...members.slice(1).sort(byName)], lead });
    } else for (const x of g) units.push({ members: [x], lead: x });
  }
  for (const u of units) { u.dir = u.lead.dir; u.wall = u.lead.wall; for (const m of u.members) m.unit = u; }

  // ---------- names, folder by folder ----------
  const byDir = new Map();
  for (const u of units) { const k = keyOf(u.dir); if (!byDir.has(k)) byDir.set(k, []); byDir.get(k).push(u); }
  const sep = opts.format === 'dots' ? ' ' : '_';
  const cleanExt = (e) => (e ? '.' + e : '');
  const words = (t) => String(t || '').replace(/[\\/]/g, '_'); // (a slash in the text before or after is no folder)
  for (const list of byDir.values()) {
    const taken = new Set(), next = new Map(); // next: the number to try first after a stem already used (one pass, not one per name)
    const free = (stem, u) => u.members.every((m) => !taken.has(keyOf(stem + memberTail(m))));
    const claim = (stem, u) => {
      if (free(stem, u)) { take(stem, u); return 0; }
      const sk = keyOf(stem);
      let k = next.get(sk) || 2;
      while (!free(`${stem}-${k}`, u)) k++;
      next.set(sk, k + 1);
      take(`${stem}-${k}`, u);
      return k;
    };
    const take = (stem, u) => { for (const m of u.members) { m.newName = stem + memberTail(m); taken.add(keyOf(m.newName)); } };
    // files whose names are kept go first (they do not move); then the dated ones in date order
    const kept = list.filter((u) => !u.wall).sort((a, b) => byName(a.lead, b.lead));
    for (const u of kept) {
      const m = u.lead, stem = fileStem(m.stem, { fallback: 'file', maxChars: 120 });
      m.cleaned = stem + cleanExt(m.ext) !== m.oldName;
      m.dup = claim(stem, u);
    }
    const dated = list.filter((u) => u.wall).sort((a, b) => raw(a.wall, b.wall) || byName(a.lead, b.lead));
    // one second: by the fraction of a second when every file of it has one, else by name (as sorted above)
    for (let i = 0; i < dated.length;) {
      let j = i + 1;
      while (j < dated.length && dated[j].wall === dated[i].wall) j++;
      if (j - i > 1) {
        const run = dated.slice(i, j), bySub = run.every((u) => u.lead.sub);
        if (bySub) run.sort((a, b) => subNs(a.lead.sub) - subNs(b.lead.sub) || byName(a.lead, b.lead));
        for (const u of run) for (const m of u.members) m.burst = bySub ? 'sub' : 'name';
        dated.splice(i, j - i, ...run);
      }
      i = j;
    }
    const width = Math.max(3, String(dated.length).length);
    const stems = dated.map((u, n) => {
      let stem = `${words(opts.prefix)}${format(partsOf(u.wall))}${words(opts.suffix)}`;
      // the old name made safe on its own first (C:\\evil\\x keeps its words; made safe with the date, the part before a
      // backslash would be taken for a folder and the date dropped with it)
      if (opts.keepName) stem += sep + fileStem(words(u.lead.inner ? splitName(u.lead.stem)[0] : u.lead.stem), { fallback: 'file', maxChars: 100 });
      stem = fileStem(stem, { fallback: 'file', maxChars: 140 });
      if (opts.number) stem += sep + pad(n + 1, width); // (after the cut: a long kept name does not cut the number off)
      return stem;
    });
    // files that come out under one name (the same second, or the same day with the day-only form) are all numbered,
    // -1, -2 … in the order above (with leading zeros to the width of the count): a name without a number would sort
    // after its own -2 in file managers ("-" comes before "."), so none is left without
    const same = new Map();
    for (const st of stems) { const k = keyOf(st); same.set(k, (same.get(k) || 0) + 1); }
    const seen = new Map();
    dated.forEach((u, n) => {
      const k0 = keyOf(stems[n]), count = same.get(k0);
      let k = 0, seq = 0;
      if (count > 1) { seq = (seen.get(k0) || 0) + 1; seen.set(k0, seq); k = claim(`${stems[n]}-${pad(seq, String(count).length)}`, u); } else k = claim(stems[n], u);
      for (const m of u.members) { m.dup = k; m.seq = seq ? { n: seq, of: count } : null; m.number = opts.number ? n + 1 : null; }
    });
  }
  for (const it of items) { delete it.unit; delete it.nat; }

  // ---------- counts (each said on the page: src/tools/rename-photos-by-date-taken.js countsLine) ----------
  const counts = { files: items.length, original: 0, digitized: 0, dateTime: 0, apple: 0, utc: 0, mtime: 0, kept: 0, unread: 0, pairs: 0, paired: 0, bySub: 0, byName: 0, dup: 0, numbered: 0, apart: 0, cleaned: 0, zoneKnown: 0, badDates: 0 };
  const SRC = { DateTimeOriginal: 'original', DateTimeDigitized: 'digitized', DateTime: 'dateTime', apple: 'apple', mvhd: 'utc', mtime: 'mtime' };
  for (const it of items) {
    if (it.lead) counts.paired++;
    else if (it.source) counts[SRC[it.source]]++;
    else if (it.why === 'error') counts.unread++;
    else counts.kept++;
    if (it.burst === 'sub') counts.bySub++;
    if (it.burst === 'name') counts.byName++;
    if (it.dup) counts.dup++;
    if (it.seq) counts.numbered++;
    if (it.apart) counts.apart++;
    if (it.cleaned) counts.cleaned++;
    if (it.offset || (it.zone && it.zone.from === 'UTC')) counts.zoneKnown++;
    if (it.bad.length) counts.badDates++;
  }
  counts.pairs = new Set(items.filter((x) => x.lead).map((x) => x.leadIndex)).size;
  // one offset recorded in the photos and videos in UTC: that offset is offered for them
  const offs = new Set(items.filter((x) => !x.lead && PHOTO.has(x.kind) && x.offset && /^(DateTime)/.test(x.source)).map((x) => x.offset));
  const suggest = offs.size === 1 && items.some((x) => x.source === 'mvhd' && !x.lead) ? [...offs][0] : null;
  return { items, counts, suggest };
}
// the end of a member's new name after the shared stem: its extension, or for IMG_1234.CR2.xmp ".CR2.xmp"
function memberTail(m) {
  if (m.inner && m.lead) return '.' + m.inner + '.' + m.ext;
  return m.ext ? '.' + m.ext : '';
}
// by old name (natural order), then the last ties
function byName(a, b) { return natCmp(a.nat, b.nat) || raw(a.oldName, b.oldName) || cmpTie(a, b); }
// the last ties: the whole path, then size and modified time (two copies of one file chosen twice stay equal: either
// order gives the same names)
function cmpTie(a, b) {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.size - b.size || a.lastModified - b.lastModified;
}

// ---------- the list of names (CSV in each ZIP) ----------
const SOURCE_TEXT = { DateTimeOriginal: 'Exif DateTimeOriginal', DateTimeDigitized: 'Exif DateTimeDigitized', DateTime: 'Exif DateTime', apple: 'Video: Apple creation date', mvhd: 'Video: movie header (UTC)', mtime: 'File modified time' };
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const CSV_HEAD = ['Folder', 'Old name', 'New name', 'Date used', 'Date from', 'Time zone', 'Named with', 'Same second', 'Note', 'In ZIP'];
// why a file kept its name, as the page's row says it (the CSV goes without the page)
const WHY_TEXT = { error: 'its dates could not be read', kind: 'a kind of file this version reads no date from', zero: 'its movie header time is 0 (no date)', video: 'no creation time in it', bad: 'its date fields hold no real date', fields: 'no date field in its Exif block', noexif: 'no Exif block in it' };
export function csvRow(it, zip = '') {
  return [it.dir, it.oldName, it.newName, showDate(it.wall), it.source ? SOURCE_TEXT[it.source] : `No date found (name kept): ${WHY_TEXT[it.why] || ''}`, zoneText(it),
    it.lead ? it.lead : '', it.burst === 'sub' ? 'ordered by fraction of a second' : it.burst === 'name' ? 'ordered by name (no fraction of a second)' : '',
    [it.seq ? `${it.seq.of} files under one name, numbered ${it.seq.n} in the order taken` : '', it.dup ? `name already taken, -${it.dup} added` : '', it.apart ? `not named with ${it.apart.file}: their dates are ${it.apart.seconds} s apart` : '', it.cleaned ? 'characters a file name cannot hold replaced' : '', it.bad.length ? 'not a date: ' + it.bad.map((b) => `${b.field} "${b.value}"`).join(', ') : ''].filter(Boolean).join('; '), zip];
}
export function zoneText(it) {
  if (it.offset) return `UTC${it.offset} (recorded in the file)`;
  if (it.zone && it.zone.from === 'UTC') return it.zone.to === '+00:00' ? 'UTC (kept)' : `UTC changed to UTC${it.zone.to}`;
  if (it.zone) return `shown in UTC${it.zone.to}`;
  return it.wall ? 'not recorded' : '';
}
// a sheet program may run a cell that starts with = + - @ as a formula: those are counted (src/safe-out.js csvFormula
// is given in), not changed, so the list holds the names as they are
// zipOf(i): the ZIP file a file is in ('' when it is left out: too large for one ZIP)
export function csvOf(items, { formula = () => false, zipOf = () => '' } = {}) {
  let formulas = 0;
  const order = items.map((it) => [natKey(it.dir), natKey(it.newName), it]).sort((a, b) => natCmp(a[0], b[0]) || natCmp(a[1], b[1]) || raw(a[2].dir, b[2].dir) || raw(a[2].newName, b[2].newName)).map((x) => x[2]);
  const lines = [CSV_HEAD.join(',')];
  for (const it of order) {
    const cells = csvRow(it, zipOf(it.i) || 'left out: too large for a ZIP made here');
    for (const c of cells) if (c && formula(c)) formulas++;
    lines.push(cells.map(csvCell).join(','));
  }
  return { text: '\ufeff' + lines.join('\r\n') + '\r\n', formulas };
}

// ---------- ZIP files ----------
// A ZIP without ZIP64 (src/common.js zipBlob) holds at most 65,535 entries and under 4 GiB with its headers: the copies
// are put into as many ZIPs as needed, a pair always in one, in the order of their folders and new names. A file that
// alone does not fit is left out (tooBig). Per entry its bytes, about 100 bytes of headers and its name twice (UTF-8
// at most 3 bytes a character).
export const ZIP_LIMITS = { bytes: 0xffffffff - 0x1000000, entries: 65535 };
export function zipParts(items, { limits = ZIP_LIMITS, extra = 0 } = {}) {
  const cost = (it) => it.size + 100 + 6 * (it.dir.length + it.newName.length + 1);
  const units = new Map();
  for (const it of items) { const k = it.lead ? it.leadIndex : it.i; if (!units.has(k)) units.set(k, []); units.get(k).push(it); }
  const list = [...units.values()].map((u) => [natKey(u[0].dir), natKey(u[0].newName), u]).sort((a, b) => natCmp(a[0], b[0]) || natCmp(a[1], b[1]) || raw(a[2][0].dir, b[2][0].dir) || raw(a[2][0].newName, b[2][0].newName)).map((x) => x[2]);
  const parts = [], tooBig = [];
  let cur = [], bytes = extra, n = 1; // (extra, and one entry: the list of names in each ZIP)
  for (const u of list) {
    const c = u.reduce((s, it) => s + cost(it), 0);
    if (c + extra > limits.bytes || u.length + 1 > limits.entries) { tooBig.push(...u.map((it) => it.i)); continue; }
    if (bytes + c > limits.bytes || n + u.length > limits.entries) { parts.push(cur); cur = []; bytes = extra; n = 1; }
    cur.push(...u.map((it) => it.i)); bytes += c; n += u.length;
  }
  if (cur.length) parts.push(cur);
  return { parts, tooBig };
}

// ---------- a dropped folder ----------
// walkEntries(entries, { max, onFile }) -> { files: [[File, path]], over }: the files under FileSystemEntry objects (a
// dropped folder: DataTransferItem.webkitGetAsEntry()), each with its path from the dropped folder ("Trip/Day 1/a.jpg").
// Each folder is read until readEntries gives nothing (it gives at most some entries a call); at most `max` files.
export async function walkEntries(entries, { max = Infinity, depth = 64 } = {}) {
  const files = [];
  let over = false;
  const fileOf = (e) => new Promise((ok, no) => e.file(ok, no));
  const readAll = (r) => new Promise((ok, no) => r.readEntries(ok, no));
  const walk = async (e, at, d) => {
    if (over) return;
    if (e.isFile) { if (files.length >= max) { over = true; return; } try { files.push([await fileOf(e), at + e.name]); } catch { /* a file that could not be opened: left out */ } return; }
    if (!e.isDirectory || d > depth) return;
    const r = e.createReader();
    for (let k = 0; k < 100000; k++) { const batch = await readAll(r).catch(() => []); if (!batch.length) break; for (const c of batch) await walk(c, at + e.name + '/', d + 1); }
  };
  for (const e of entries) if (e) await walk(e, '', 0);
  return { files, over };
}
