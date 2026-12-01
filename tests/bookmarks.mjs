// Bookmarks to CSV & Excel in Node: the reader in src/bookmarks/ must be the engine's files unchanged; then every
// made-up test file (research/bookmarks-to-csv/make_samples.py) and every sample of the engine is read, written as
// .xlsx and CSV with several choices, and each copy is judged by research/bookmarks-to-csv/check.py, a separate
// reader on Python's html.parser. The judge is first given broken copies and must report each one.
// Times: this process runs in America/New_York (set below), so "this device" is a zone with clock changes.
process.env.TZ = 'America/New_York';
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/bookmarks');
const RES = path.join(ROOT, 'research/bookmarks-to-csv');
const S = await import(path.join(ROOT, 'src/bookmarks-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const TZ = 'America/New_York';
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

// ---------- the reader is the engine's, byte for byte ----------
const copies = fs.readdirSync(path.join(ROOT, 'src/bookmarks')).sort();
eq(copies, fs.readdirSync(path.join(ENGINE, 'src')).sort(), 'src/bookmarks holds the engine\'s files');
for (const f of copies) eq(fs.readFileSync(path.join(ROOT, 'src/bookmarks', f)).equals(fs.readFileSync(path.join(ENGINE, 'src', f))), true, `src/bookmarks/${f} = engines/bookmarks/src/${f}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bm-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const check = (srcs, copy, { tz = TZ, levels = true, icon = false, encs = [] } = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--tz', tz, '--levels', levels ? '1' : '0', ...(icon ? ['--icon'] : []), ...encs.flatMap((e) => ['--enc', e]), ...srcs], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 300000 }));
const readOf = (files) => S.readAll(files.map((f) => ({ name: path.basename(f), bytes: new Uint8Array(fs.readFileSync(f)) })));
let saved = 0;
async function save(t, kind, stem) {
  const p = path.join(OUT, `${stem}-${saved++}.${kind}`);
  const blob = kind === 'xlsx' ? await S.xlsxBlob(t, { fflate, name: stem }) : S.csvBlob(t).blob;
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return p;
}
const SETTINGS = [
  { kind: 'xlsx', zone: 'local', levels: true, icon: false },
  { kind: 'csv', zone: 'UTC', levels: true, icon: false },
  { kind: 'xlsx', zone: 'UTC', levels: false, icon: true },
  { kind: 'csv', zone: 'local', levels: false, icon: true },
];
const tableFor = (r, s) => S.table(r, { levels: s.levels, icon: s.icon, zone: s.zone, zoneName: TZ });
const judge = async (srcs, s, encs = []) => {
  const r = readOf(srcs);
  eq(r.refused, [], srcs.join() + ': not refused');
  const t = tableFor(r, s);
  const p = await save(t, s.kind, path.basename(srcs[0]).replace(/\.html?$/, ''));
  const c = check(srcs, p, { tz: s.zone === 'UTC' ? 'UTC' : TZ, levels: s.levels, icon: s.icon, encs });
  ok(c.same, `${srcs.map((x) => path.basename(x)).join(' + ')} ${JSON.stringify(s)}: ${JSON.stringify(c).slice(0, 1500)}`);
  if (s.kind === 'xlsx') {
    eq([c.hyperlinks, c.formulas, c.cell_kinds.other, c.zip_ok], [0, 0, 0, true], 'xlsx: no links, no formulas, every cell text or date');
    eq(c.cell_kinds.date, c.dates, 'every date is an Excel date cell');
    if (c.dates) eq(c.date_columns_width, [17], 'date columns 17 wide');
  } else eq(c.bom, true, 'CSV has a BOM');
  return { r, t, c, p };
};

// ---------- the judge reports broken copies ----------
{
  const src = path.join(DEV, 'c01-dates-folders.html');
  const r = readOf([src]);
  const t = tableFor(r, SETTINGS[1]);
  const good = S.csvBlob(t).blob;
  const text = Buffer.from(await good.arrayBuffer()).toString('utf8');
  const broken = {
    title: text.replace('Under a slash', 'Under a slash!'),
    hour: text.replace('2026-03-08 07:00:00', '2026-03-08 08:00:00'),
    row: text.split('\r\n').filter((l, i) => i !== 3).join('\r\n'),
    folder: text.replace(',Work / Home,', ',Work,'),
    dup: text.replace(/,web,\r\n/, ',web,1 of 2\r\n'),
  };
  for (const [k, v] of Object.entries(broken)) {
    ok(v !== text, 'broken copy differs: ' + k);
    const p = path.join(OUT, `broken-${k}.csv`); fs.writeFileSync(p, v);
    ok(!check([src], p, { tz: 'UTC' }).same, 'the judge reports a broken copy: ' + k);
  }
  const p = path.join(OUT, 'good.csv'); fs.writeFileSync(p, text);
  ok(check([src], p, { tz: 'UTC' }).same, 'the judge passes the good copy');
}

// ---------- every made-up file and every engine sample, four choices each ----------
let files = 0, copiesN = 0, rows = 0, dates = 0, refused = 0;
const samples = fs.readdirSync(path.join(ENGINE, 'samples')).filter((f) => f.endsWith('.html')).sort().map((f) => path.join(ENGINE, 'samples', f));
for (const [f, x] of Object.entries(EXP)) {
  const src = path.join(DEV, f);
  if (x.refuse) {
    const r = readOf([src]);
    eq([r.docs.length, r.refused.map((y) => y.error.code)], [0, [x.refuse]], f + ': refused as ' + x.refuse);
    refused++; continue;
  }
  if (f.startsWith('big-')) continue;
  for (const s of SETTINGS) { const { c } = await judge([src], s, [x.encoding]); copiesN++; if (s === SETTINGS[0]) { rows += c.rows_copy; dates += c.cell_kinds.date; } }
  files++;
}
for (const src of samples) {
  for (const s of SETTINGS) { const { c } = await judge([src], s); copiesN++; if (s === SETTINGS[0]) { rows += c.rows_copy; dates += c.cell_kinds.date; } }
  files++;
}
// several files at once: Source file column, duplicates across files
const pairs = [[path.join(ENGINE, 'samples/chrome-export-shape.html'), path.join(ENGINE, 'samples/firefox-155-export-tags.html')], [path.join(DEV, 'c04-duplicates.html'), path.join(DEV, 'c01-dates-folders.html'), path.join(DEV, 'c05-firefox-shape.html')]];
for (const p of pairs) for (const s of SETTINGS) { await judge(p, s); copiesN++; }

// ---------- what particular cells hold ----------
{
  const r = readOf([path.join(DEV, 'c01-dates-folders.html')]);
  const t = tableFor(r, SETTINGS[0]);
  const byTitle = (title) => t.at(r.rows.findIndex((x) => x.title === title));
  const h = (name) => t.header.indexOf(name);
  eq(t.header.slice(0, 8), ['Title', 'URL', 'Folder path', 'Folder 1', 'Folder 2', 'Folder 3', 'Added (America/New_York)', 'Modified (America/New_York)'], 'columns');
  eq(byTitle('No date')[h('Added (America/New_York)')], '', 'no date: empty cell, no stop');
  eq(byTitle('Zero date')[h('Added (America/New_York)')], '', 'zero: empty');
  eq(byTitle('After 2099')[h('Added (America/New_York)')], '', 'after 2099: empty');
  eq(S.cellText(byTitle('Milliseconds')[h('Added (America/New_York)')], 'local'), '2025-11-30 19:00:02', 'milliseconds read as such, local time');
  eq(S.cellText(byTitle('Before the clock change in New York')[6], 'local'), '2026-03-08 01:59:59', 'before the change: EST');
  eq(S.cellText(byTitle('After the clock change in New York')[6], 'local'), '2026-03-08 03:00:00', 'after the change: EDT');
  eq(byTitle('Under a greater-than sign').slice(2, 6), ['Bookmarks bar / Work / Home / a > b', 'Bookmarks bar', 'Work / Home', 'a > b'], 'folder named with / and >: path and levels');
  eq(byTitle('Outside every folder').slice(2, 6), ['', '', '', ''], 'outside every folder: empty path');
  ok(Math.abs(S.excelDate(1772953200, 'UTC') - (46089 + 7 / 24)) < 1e-9, 'Excel serial of 2026-03-08 07:00 UTC');
}
{
  const r = readOf([path.join(DEV, 'c02-kinds.html')]);
  const t = tableFor(r, SETTINGS[0]);
  eq(t.at(0)[t.header.indexOf('Type')], 'bookmarklet', 'javascript: is a bookmarklet');
  eq(t.at(1)[t.header.indexOf('Type')], 'bookmarklet', 'java<TAB>script: is a bookmarklet');
  eq([...r.rows].map((x) => S.TYPE[x.kind]), ['bookmarklet', 'bookmarklet', 'data', 'file', 'place query', 'mail', 'browser page', 'ftp', 'relative', 'no address', 'browser page'], 'Type of each kind');
  const xml = (await (await S.xlsxBlob(t, { fflate, name: 'k' })).arrayBuffer());
  const sheet = new TextDecoder().decode(fflate.unzipSync(new Uint8Array(xml))['xl/worksheets/sheet1.xml']);
  ok(!/hyperlink/i.test(sheet) && sheet.includes('javascript:alert(document.domain)'), 'javascript: address as text, no hyperlink');
}
{
  const r = readOf([path.join(DEV, 'c06-long-address.html')]);
  const t = tableFor(r, SETTINGS[0]);
  eq(S.longCells(t), [2], 'the long address is in sheet row 2');
}
{ // CSV keeps formula-like values as written and counts them; .xlsx stores them as text
  const r = readOf([path.join(DEV, 'c03-hostile.html')]);
  const t = tableFor(r, SETTINGS[1]);
  const x = S.csvBlob(t);
  eq(x.formulas, 26, 'formula-like cells counted: =1+1, +cmd, @SUM(A1) (not -2, a number), the =cmd address, and the folder =SUM(1,2) in Folder path and Folder 1 on 11 rows');
  const csv = Buffer.from(await x.blob.arrayBuffer()).toString('utf8');
  ok(csv.includes('\r\n=1+1,') && csv.includes(',"=SUM(1,2)",'), 'CSV values as written');
}

// ---------- 50,000 bookmarks with icons ----------
{
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--big', '50000'], { stdio: 'ignore' });
  const src = path.join(DEV, 'big-50000.html');
  const t0 = performance.now();
  const r = readOf([src]);
  const t1 = performance.now();
  const t = tableFor(r, SETTINGS[0]);
  const blob = await S.xlsxBlob(t, { fflate, name: 'big' });
  const t2 = performance.now();
  const p = path.join(OUT, 'big.xlsx'); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  const c = check([src], p);
  ok(c.same && c.rows_copy === 50000 && c.cell_kinds.date === 50000, 'big: ' + JSON.stringify(c).slice(0, 500));
  console.log(`big: ${(fs.statSync(src).size / 1048576).toFixed(1)} MiB, 50,000 rows: read ${(t1 - t0).toFixed(0)} ms, .xlsx ${(t2 - t1).toFixed(0)} ms (${(blob.size / 1048576).toFixed(1)} MiB)`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`bookmarks (node): ${n} checks; reader = engine files; ${files} files x 4 choices + ${pairs.length} sets of several files = ${copiesN} copies, each the same as check.py (${rows} rows, ${dates} date cells with the defaults); ${refused} files refused with their reason; the judge reports 5 of 5 broken copies; 50,000 rows the same`);
