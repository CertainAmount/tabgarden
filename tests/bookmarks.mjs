// Bookmarks to CSV & Excel in Node: the reader in src/bookmarks/ must be the engine's files unchanged; then every
// made-up test file (research/bookmarks-to-csv/make_samples.py) and every sample of the engine is read, written as
// .xlsx and CSV with several choices, and each copy is judged by research/bookmarks-to-csv/check.py, a separate
// reader on Python's html.parser. The judge is first given broken copies and must report each one.
// Times: this process runs in America/New_York (set below), so "this device" is a zone with clock changes.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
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
// ---------- Firefox's own files (src/bookmarks-firefox.js): backups and a session file ----------
// research/bookmarks-to-csv/firefox: the same backup packed two ways and a session file packed two ways by liblz4
// (the reference LZ4 library, through ctypes: make_firefox.py), the backup as plain JSON; expected.json holds the rows
// Python's json module reads from the same JSON, the SHA-256 of what was packed, and broken and hostile blocks (hex)
// with what liblz4 made of each.
const F = await import(path.join(ROOT, 'src/bookmarks-firefox.js'));
const { CsvParser } = await import(path.join(ROOT, 'src/csv-excel.js'));
const crypto = await import('node:crypto');
const FX = path.join(RES, 'firefox'), FXP = JSON.parse(fs.readFileSync(path.join(FX, 'expected.json'), 'utf8'));
const bytesOf = (f) => new Uint8Array(fs.readFileSync(path.join(FX, f)));
let fxFiles = 0, fxRows = 0, fxCases = 0;
{
  for (const [f, x] of Object.entries(FXP.files)) {
    if (x.sha256) eq(crypto.createHash('sha256').update(F.unpackMozLz4(bytesOf(f))).digest('hex'), x.sha256, f + ': unpacked = the JSON liblz4 packed (SHA-256)');
    const r = S.readAll([{ name: f, bytes: bytesOf(f) }]);
    eq(r.refused, [], f + ': read');
    const got = r.rows.map((y) => (x.kind === 'session' ? { window: y.window, tab: y.tab, title: y.title, url: y.url, lastAccessed: y.lastAccessed, pinned: y.pinned } : { title: y.title, url: y.url, folders: [...y.folders], added: y.added, modified: y.modified, tags: [...y.tags], keyword: y.keyword }));
    eq(got, x.rows, f + ': the rows Python json reads');
    eq(!!r.session, x.kind === 'session', f + ': a session file is told apart from bookmarks');
    for (const sx of SETTINGS) {
      const t = tableFor(r, sx);
      if (x.kind === 'session') eq(t.header.slice(0, 4), ['Window', 'Tab', 'Title', 'URL'], f + ': the copy says it lists tabs');
      const csv = S.csvBlob(t), back = [];
      const p = new CsvParser(',', (row) => back.push(row)); p.push(Buffer.from(await csv.blob.arrayBuffer()).toString('utf8').replace(/^\ufeff/, '')); p.end();
      eq(back, [t.header, ...[...t.rows()].map((row) => row.map((c) => S.cellText(c, t.zone)))], f + ' ' + JSON.stringify(sx) + ': the CSV read back = the table');
      const z = fflate.unzipSync(new Uint8Array(await (await S.xlsxBlob(t, { fflate, name: f })).arrayBuffer()));
      const sheet = new TextDecoder().decode(z['xl/worksheets/sheet1.xml']);
      eq([/<f>/.test(sheet), Object.keys(z).some((k) => /hyperlink|_rels\/sheet/.test(k)), (sheet.match(/<row /g) || []).length], [false, false, t.length + 1], f + ': .xlsx with no formula, no link, a row per tab or bookmark');
      if (x.kind === 'bookmarks' && sx.kind === 'csv') eq(csv.formulas, 1, f + ': " =1+1" counted as formula-like (the white space before = too)');
    }
    fxFiles++; fxRows += x.rows.length;
  }
  // the same file next to bookmarks: refused in words, the bookmarks read
  const both = S.readAll([{ name: 'b.json', bytes: bytesOf('bookmarks-2025-12-01_14_backup.json') }, { name: 'r.jsonlz4', bytes: bytesOf('recovery-hc.jsonlz4') }]);
  eq([both.docs.length, !!both.session, both.refused.map((y) => y.error.code)], [1, false, ['session-with-others']], 'a session file chosen with a backup: left out, said');
  // broken and hostile blocks: refused where liblz4 refuses them or unpacks them to another size than the header says;
  // where liblz4 unpacks to that size, the same bytes
  for (const [f, x] of Object.entries(FXP.cases)) {
    const b = Uint8Array.from(Buffer.from(x.hex, 'hex'));
    let mine = null, code = null;
    try { mine = F.unpackMozLz4(b); } catch (e) { code = e.code; }
    if (x.same_size) eq(crypto.createHash('sha256').update(mine || new Uint8Array(0)).digest('hex'), x.sha256, f + ': the bytes liblz4 unpacks');
    else ok(code === 'lz4-size' || code === 'lz4-broken', f + ': refused (liblz4: ' + x.liblz4 + ' of ' + x.declared + '), here ' + code);
    const r = S.openOne(b);
    ok(r.error ? !!r.error.code : !x.same_size || x.declared === 0, f + ': the page gets a reason, not a throw');
    fxCases++;
  }
}
{ // made here, by hand from the block format (not by a packer): sizes that lie, back-references that blow up, nesting
  const le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
  const moz = (size, block) => Uint8Array.from([...Buffer.from('mozLz40\0'), ...le(size), ...block]);
  // a match of `len` bytes at offset 1 after one literal, then 5 literals: 1 + len + 5 bytes
  const bomb = (len) => { const k = len - 19, b = [0x1f, 0x61, 1, 0]; for (let n = k; n >= 0; n -= 255) b.push(n >= 255 ? 255 : n); b.push(0x50, 98, 98, 98, 98, 98); return b; };
  const over = S.openOne(moz(0x7fffffff, [0x10, 0x61]));
  eq([over.error.code, over.error.limit], ['jsonlz4-too-large', F.FX_LIMITS.unpacked], 'a header that says 2 GiB: refused with the limit, before anything is unpacked');
  eq(S.openOne(moz(100 << 20, [0x50, 97, 97, 97, 97, 97])).error.code, 'lz4-size', 'a header that says 100 MiB over 6 bytes of data: refused before memory is taken (more than the data can unpack to)');
  const big = bomb(200 << 20);
  eq(S.openOne(moz(1 + (200 << 20) + 5, big)).error.code, 'jsonlz4-too-large', `a back-reference of 200 MiB from ${big.length.toLocaleString('en-US')} bytes: refused by the limit`);
  eq(S.openOne(moz(1000, big)).error.code, 'lz4-size', 'the same block under a header that says 1,000 bytes: stopped at 1,000 (unpacks to more than the header says)');
  const okBomb = bomb(8 << 20), un = F.unpackMozLz4(moz(1 + (8 << 20) + 5, okBomb));
  eq([un.length, un[0], un[1], un[8 << 20], un[(8 << 20) + 1]], [1 + (8 << 20) + 5, 97, 97, 97, 98], 'a back-reference of 8 MiB within the limit unpacks (an overlapping copy)');
  eq(S.openOne(moz(1 + (8 << 20) + 5, okBomb)).error.code, 'json-broken', 'which is not JSON: said');
  const deep = (n) => { let j = '{"type":"text/x-moz-place","title":"x","uri":"https://example.com/"}'; for (let i = 0; i < n; i++) j = `{"type":"text/x-moz-place-container","title":"f","children":[${j}]}`; return new TextEncoder().encode(j); };
  eq(S.openOne(deep(300)).error.code, 'too-deep', 'folders nested 300 deep: refused (limit 256)');
  eq(S.openOne(deep(200)).rows.length, 1, 'folders nested 200 deep: read');
  const nest = new TextEncoder().encode('{"windows":' + '['.repeat(200000) + ']'.repeat(200000) + '}');
  const nr = S.openOne(nest); ok(nr.error || nr.kind === 'session', 'JSON nested 200,000 deep: a reason or a table, not a throw: ' + JSON.stringify(nr.error || nr.stats));
  eq(S.openOne(new TextEncoder().encode('{"windows":[{"tabs":[{"entries":"x","index":"y"},null,5]}]}')).rows.map((r) => [r.url, r.title]), [['', ''], ['', ''], ['', '']], 'tabs of the wrong shape: rows with Title and URL empty, counted');
  { // what a session file holds besides the open pages (typed form text, cookies, add-on data, closed tabs and windows,
    // the back list of a tab) is not in the table, the CSV or the .xlsx: the page says the table has titles, addresses
    // and times only (2026-12-03). Each such place holds a word of its own, looked for in every copy.
    const MARKS = ['FORMTEXT', 'COOKIEVAL', 'EXTDATA', 'CLOSEDTAB', 'CLOSEDWIN', 'BACKPAGE', 'SCROLLPOS'];
    const tab = { entries: [{ url: 'https://example.com/BACKPAGE', title: 'back BACKPAGE' }, { url: 'https://example.com/open', title: 'Open page', formdata: { id: { q: 'FORMTEXT' } }, scroll: { scroll: '0,SCROLLPOS' } }], index: 2, lastAccessed: 1700000000000, extData: { k: 'EXTDATA' }, formdata: { xpath: { '//input': 'FORMTEXT' } } };
    const sess = { version: ['sessionrestore', 1], windows: [{ tabs: [tab], selected: 1, _closedTabs: [{ state: { entries: [{ url: 'https://example.com/CLOSEDTAB', title: 'CLOSEDTAB' }], index: 1 } }], cookies: [{ host: 'example.com', name: 'sid', value: 'COOKIEVAL' }] }],
      _closedWindows: [{ tabs: [{ entries: [{ url: 'https://example.com/CLOSEDWIN', title: 'CLOSEDWIN' }], index: 1 }] }], cookies: [{ host: 'example.com', name: 'sid', value: 'COOKIEVAL' }] };
    const r = S.readAll([{ name: 'recovery.json', bytes: new TextEncoder().encode(JSON.stringify(sess)) }]);
    eq([!!r.session, r.rows.map((y) => [y.url, y.title])], [true, [['https://example.com/open', 'Open page']]], 'a session with form text, cookies and closed tabs: one row, the open page');
    for (const sx of SETTINGS) {
      const t = tableFor(r, sx);
      const csv = Buffer.from(await S.csvBlob(t).blob.arrayBuffer()).toString('utf8');
      const z = fflate.unzipSync(new Uint8Array(await (await S.xlsxBlob(t, { fflate, name: 'recovery.json' })).arrayBuffer()));
      const xl = Object.values(z).map((b) => new TextDecoder().decode(b)).join('\n');
      eq([csv.includes('https://example.com/open'), xl.includes('https://example.com/open')], [true, true], `session ${JSON.stringify(sx)}: the open page's address is found in both copies (the search sees what is there)`);
      eq(MARKS.filter((m) => csv.includes(m) || xl.includes(m)), [], `session ${JSON.stringify(sx)}: no form text, cookie, add-on data, closed tab or window, back page or scroll place in the CSV or .xlsx`);
    }
  }
  // linear time: unpacking literals and overlapping matches (tests/timing.mjs, processor time)
  const { linear } = await import(path.join(ROOT, 'tests/timing.mjs'));
  await linear(ok, { name: 'unpack literals', sizes: [1000000, 3000000], make: (n) => { const lit = [0xf0]; for (let k = n - 15; k >= 0; k -= 255) lit.push(k >= 255 ? 255 : k); const b = moz(n, [...lit, ...new Uint8Array(n).fill(97)]); return () => F.unpackMozLz4(b); } });
  await linear(ok, { name: 'unpack a back-reference', sizes: [1000000, 3000000], make: (n) => { const b = moz(n + 6, bomb(n)); return () => F.unpackMozLz4(b); } });
}

// ---------- the ends of a description and of an address taken off by index (2026-12-09) ----------
// They were /^[\s]+|[\s]+$/g and /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, which looked at a run of spaces inside the text
// from each of its places to its end (a, 20,000 spaces, a: 0.23 s in a description, 0.17 s in an address; 4 times that
// at 40,000). trim() and trimC0 give the same text on every UTF-16 unit alone, around a letter and doubled, and on runs;
// the reader's time is in step with the run
{
  const B = await import(path.join(ROOT, 'src/bookmarks/index.js'));
  const oldTrim = (s) => s.replace(/^[\s]+|[\s]+$/g, ''), oldC0 = (s) => s.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
  const texts = ['', ' ', 'a', ' a ', '\t\n a b \r\n', 'a' + ' '.repeat(50) + 'a', '\u0000\u001f x \u0020\u0021', '\u00a0\u3000x\ufeff', '\u2028\u2029x\u0085', ' \u180e x \u200b ', '<a> x </a>', '  \u0000  ', '\u007f x \u007f'];
  for (let c = 0; c < 0x10000; c++) { const ch = String.fromCharCode(c); texts.push(ch, ch + 'a' + ch, 'a' + ch + ch + 'a', ch + ch); }
  let same = 0;
  for (const s of texts) {
    if (s.trim() === oldTrim(s) && B.trimC0(s) === oldC0(s)) same++;
    else eq([s.trim(), B.trimC0(s)], [oldTrim(s), oldC0(s)], 'the ends of ' + JSON.stringify(s));
  }
  eq(same, texts.length, `${texts.length} texts: trim() and trimC0 the same as the two patterns`);
  const te = new TextEncoder();
  const page = (desc, href) => te.encode(`<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n<DT><A HREF="${href}">x</A>\n<DD>${desc}\n</DL><p>\n`);
  const one = B.open(page(' a  b ', '\u0001 javascript:alert(1) \u0002')).rows[0];
  eq([one.description, one.scheme, one.kind], ['a  b', 'javascript', 'script'], 'a description trimmed; an address with controls and spaces around it read as its scheme');
  const { linear } = await import(path.join(ROOT, 'tests/timing.mjs'));
  // (repeated in one timed call, so that the smaller size takes more than the 20 ms tests/timing.mjs compares)
  await linear(ok, { name: 'a run of spaces inside a description and an address', sizes: [1000000, 3000000], make: (k) => { const b = page('a' + ' '.repeat(k) + 'a', 'a' + ' '.repeat(k) + 'a'); return () => { for (let i = 0; i < 32; i++) B.open(b); }; } });
}
// ---------- broken Firefox JSON: where it stops, as Python's json module says (2026-12-17) ----------
// A backup or session file that JSON.parse refuses was refused with no place. The page now gives the line and column
// from JSON to Excel's reader (src/json-read.js, placeOf in src/bookmarks-firefox.js); here each broken copy of the
// sample backup (cut at several places, a comma before ], a control character in a title, the text in one line as
// Firefox writes a .jsonlz4, packed, with a 4-byte character before the break) is placed by Python's json module too
// (lineno and colno; another reader, nothing shared) and both must agree. The files that read keep their rows:
// tests above; the sentence on the page: tests/bookmarks-e2e.cjs.
let placedN = 0;
{
  const JR = await import(path.join(ROOT, 'src/json-read.js'));
  const plain = fs.readFileSync(path.join(FX, 'bookmarks-2025-12-01_14_backup.json'), 'utf8');
  const oneLine = JSON.stringify(JSON.parse(plain)).replace('"title":"menu"', '"title":"m😀enu"');
  const at = (s, re) => { const m = re.exec(s); assert.ok(m, 'no ' + re); return m.index; };
  const cases = [
    ['cut at the half', plain.slice(0, plain.length >> 1), false],
    ['cut before the last }', plain.slice(0, -2), false],
    ['cut inside a title', plain.slice(0, at(plain, /"title": "[^"]{3}/) + 12), false],
    ['a comma before ]', plain.replace(/\}\n(\s*)\]/, '},\n$1]'), false],
    ['a tab in a title', plain.replace('"title": "menu"', '"title": "me\tnu"'), false],
    ['one line, cut', oneLine.slice(0, oneLine.length - 40), false],
    ['one line, a 4-byte character before the break, packed', oneLine.slice(0, at(oneLine, /"title":"toolbar"/) + 3), true],
    ['one line, nothing after the key, packed', oneLine.slice(0, at(oneLine, /"children":/) + 11), true],
  ];
  const le = (k) => [k & 255, (k >>> 8) & 255, (k >>> 16) & 255, k >>> 24];
  const packLiterals = (u8) => { const lit = [0xf0]; for (let k = u8.length - 15; k >= 0; k -= 255) lit.push(k >= 255 ? 255 : k); return Uint8Array.from([...Buffer.from('mozLz40\0'), ...le(u8.length), ...lit, ...u8]); };
  const dir = path.join(tmp, 'broken-fx'); fs.mkdirSync(dir);
  cases.forEach(([, text], i) => fs.writeFileSync(path.join(dir, `${i}.json`), text));
  const py = JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys,os\nout=[]\nfor i in range(int(sys.argv[2])):\n  t=open(os.path.join(sys.argv[1],"%d.json"%i),encoding="utf-8").read()\n  try:\n    json.loads(t); out.append(None)\n  except json.JSONDecodeError as e:\n    out.append([e.lineno,e.colno,e.msg])\nprint(json.dumps(out))', dir, String(cases.length)], { encoding: 'utf8' }));
  cases.forEach(([what, text, packed], i) => {
    ok(py[i], what + ': Python refuses it too');
    const u8 = new TextEncoder().encode(text);
    const r = S.openOne(packed ? packLiterals(u8) : u8);
    eq([r.error && r.error.code, r.error && r.error.packed], ['json-broken', packed], what + ': refused as JSON that stops part way');
    const p = F.placeOf(r.error.text, JR);
    eq([p.line, p.col], [py[i][0], py[i][1]], `${what}: the place = Python's (${py[i][2]})`);
    placedN++;
  });
  eq(F.placeOf(cases[1][1], JR).atEnd, true, 'cut before the last }: said as ending inside a list or object');
  eq(F.placeOf(cases[2][1], JR).code, 'string', 'cut inside a title: said as text in quotes not closed');
  eq(F.placeOf(cases[3][1], JR).atEnd, false, 'a comma before ]: a place, not the end');
  eq(F.placeOf(plain, JR), null, 'the backup itself: no place (JSON)');
  // the text goes no further than the refusal of that file; a file that reads holds none
  ok(!('text' in S.openOne(bytesOf('bookmarks-2025-12-01_14_backup.json'))), 'a backup that reads keeps no copy of its text');
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`bookmarks (node): broken Firefox JSON: ${placedN} copies placed at the line and column Python's json module gives`);
console.log(`bookmarks (node): Firefox files: ${fxFiles} read (${fxRows} rows the same as Python json reads, unpacked bytes = what liblz4 packed, CSV and .xlsx written with 4 choices), ${fxCases} broken or hostile blocks judged as liblz4 judges them, a header over the limit or over what its data can unpack to refused before memory is taken, a back-reference past the header's size stopped there`);
console.log(`bookmarks (node): ${n} checks; reader = engine files; ${files} files x 4 choices + ${pairs.length} sets of several files = ${copiesN} copies, each the same as check.py (${rows} rows, ${dates} date cells with the defaults); ${refused} files refused with their reason; the judge reports 5 of 5 broken copies; 50,000 rows the same`);
