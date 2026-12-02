// AT Protocol CAR to CSV in Node: the reader (src/car-read.js) and the tables and copies (src/car-sheet.js) on the
// made-up repositories of research/atproto-car-to-csv/make_samples.py. Each file is also read by
// research/atproto-car-to-csv/check.py, a second reader in Python written apart from the page's code: the counts, the
// notes and every cell of every table must agree, and each saved copy (.xlsx, ZIP of CSVs, one CSV, the HTML archive)
// is judged by it. Then: SHA-256 against Node's, every cut and every flipped byte of a file, hostile lengths and
// nesting, and times that must grow in step with the input (a fixed limit would hide a slow machine).
// Times: this process runs in America/New_York (set below), so "this device" is a zone with clock changes.
process.env.TZ = 'America/New_York';
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/atproto-car-to-csv');
const R = await import(path.join(ROOT, 'src/car-read.js'));
const S = await import(path.join(ROOT, 'src/car-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const TZ = 'America/New_York';
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-car-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const py = (args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const open = (f) => R.openRepo(new Uint8Array(fs.readFileSync(f)));

// ---------- SHA-256 ----------
{
  const buf = crypto.randomBytes(5000);
  for (const len of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4990]) eq(Buffer.from(R.sha256(buf, 3, 3 + len)).toString('hex'), crypto.createHash('sha256').update(buf.subarray(3, 3 + len)).digest('hex'), `sha256 of ${len} bytes`);
}

// ---------- every sample: the reader against the second reader ----------
const tables = (repo, sorted, zone) => Object.fromEntries(S.KINDS.filter((k) => sorted.groups[k.id].length).map((k) => { const t = S.table(repo, sorted, k.id, { zone, zoneName: TZ }); const rows = [t.header]; for (let i = 0; i < t.length; i++) rows.push(t.at(i).map((c) => S.cellText(c, zone))); return [k.id, rows]; }));
let opened = 0, refused = 0, cells = 0;
for (const f of Object.keys(EXP).sort()) {
  const x = EXP[f], p = path.join(DEV, f);
  if (x.refuse) {
    let code = null;
    try { open(p); } catch (e) { ok(e instanceof R.CarError, f + ': a CarError, not ' + e); code = e.code; }
    eq(code, x.refuse, f + ': refused for its reason');
    eq(py(['--car', p, '--summary']).error, x.refuse, f + ': the second reader refuses it too');
    refused++; continue;
  }
  const repo = open(p), sorted = S.sortRecords(repo), stats = { ...repo.stats };
  for (const zone of ['local', 'UTC']) {
    const want = py(['--car', p, '--summary', '--tz', zone === 'UTC' ? 'UTC' : TZ]);
    eq(stats, want.stats, f + ': floats, non-finite numbers and bad UTF-8 counted as the second reader does');
    eq(repo.info.roots, want.roots, f + ': roots');
    eq(repo.info.did, want.did, f + ': account'); eq(repo.info.rev, want.rev, f + ': revision');
    eq(repo.records.length, want.records, f + ': records');
    eq(Object.fromEntries(Object.entries(sorted.groups).filter(([, v]) => v.length).map(([k, v]) => [k, v.length])), want.kinds, f + ': records per kind');
    const nt = repo.notes;
    eq({ missingNodes: nt.missingNodes, badNodes: nt.badNodes, badEntries: nt.badEntries, cut: nt.cut, deep: nt.deep, order: nt.order, dupKeys: nt.dupKeys, badKeys: nt.badKeys, damagedNodes: nt.damaged.length }, want.notes, f + ': notes');
    eq([repo.car.truncated, repo.car.badSection, repo.car.duplicates], [want.truncated, want.badSection, want.duplicates], f + ': file');
    eq(repo.leftOver(), want.left, f + ': blocks the tree does not reach');
    const got = tables(repo, sorted, zone);
    for (const k of Object.keys(want.tables)) for (let i = 0; i < want.tables[k].length; i++) eq(got[k][i], want.tables[k][i], `${f} ${zone} ${k} row ${i}`);
    eq(Object.keys(got), Object.keys(want.tables), f + ': sheets');
    cells += Object.values(got).reduce((s, t) => s + t.length * t[0].length, 0);
  }
  for (const k of ['records', 'cut', 'deep', 'order', 'dupKeys', 'badEntries', 'badKeys', 'missingNodes']) if (x[k] !== undefined) eq(k === 'records' ? repo.records.length : repo.notes[k], x[k], `${f}: ${k} as made`);
  if (x.damaged) eq(sorted.counts.damaged, x.damaged, f + ': damaged records');
  if (x.missing) eq(sorted.counts.missing, x.missing, f + ': missing records');
  if (x.unreadable) eq(sorted.counts.unreadable, x.unreadable, f + ': unreadable records');
  if (x.truncated) ok(repo.car.truncated, f + ': cut short');
  if (x.badSection) ok(repo.car.badSection, f + ': broken section');
  if (x.left) eq(repo.leftOver(), x.left, f + ': left over');
  if (x.roots) eq(repo.info.roots, x.roots, f + ': roots as made');
  if (x.otherKinds) eq(new Set(sorted.groups.other.map((i) => repo.records[i].collection)).size, x.otherKinds, f + ': every kind without a sheet is in Other');
  opened++;
}

// ---------- every count the reader gives is said on the page (or named here with why not) ----------
{
  const src = fs.readFileSync(path.join(ROOT, 'src/tools/atproto-car-to-csv.js'), 'utf8');
  const body = src.slice(src.indexOf('function sentences('), src.indexOf('function summaryLine('));
  const repo = open(path.join(DEV, 's01-kinds.car')), sorted = S.sortRecords(repo), left = repo.leftOver();
  const NOT_SAID = { 'car.blocks': 'how many blocks the file holds, not a problem', 'car.unique': 'the same, without repeats', 'counts.replies': 'in the summary line', 'counts.quotes': 'a count of the posts, not a problem', 'counts.images': 'a count of the posts, not a problem', 'counts.videos': 'a count of the posts, not a problem', 'left.recordLike': 'said inside the left.blocks sentence' };
  const where = { notes: ['nt.'], stats: ['s.stats.'], car: ['s.car.'], counts: ['c.'], left: ['s.left.'] };
  const missing = [];
  for (const [group, obj] of [['notes', repo.notes], ['stats', repo.stats], ['car', repo.car], ['counts', sorted.counts], ['left', left]]) {
    for (const k of Object.keys(obj)) {
      const name = `${group}.${k}`;
      if (NOT_SAID[name]) continue;
      if (!where[group].some((w) => new RegExp(w.replace(/\./g, '\\.') + k + '\\b').test(body))) missing.push(name);
    }
  }
  eq(missing, [], 'counts the reader gives that sentences() does not say (add a sentence, or name it in NOT_SAID with why)');
  ok(/s\.info\.roots/.test(body) && /s\.info\.signed/.test(body), 'roots and signature said');
  eq([' =1+1', '\t@x', '\r\n-a b', 'plain', '-5', ' 3'].map(S.formulaish), [true, true, true, false, false, false], 'formula-like after spaces, tabs or line breaks counted');
}

// ---------- the copies of the richest file, judged ----------
const copies = [];
{
  const p = path.join(DEV, 's01-kinds.car'), repo = open(p), sorted = S.sortRecords(repo);
  for (const zone of ['local', 'UTC']) {
    const all = S.KINDS.filter((k) => sorted.groups[k.id].length).map((k) => S.table(repo, sorted, k.id, { zone, zoneName: TZ }));
    const tz = zone === 'UTC' ? 'UTC' : TZ;
    const w = async (name, blob) => { const q = path.join(OUT, `${zone}-${name}`); fs.writeFileSync(q, Buffer.from(await blob.arrayBuffer())); return q; };
    const x = await w('a.xlsx', await S.xlsxBlob(all, [['File', 's01-kinds.car'], ['Signature', 'Not checked']], { fflate }));
    let c = py(['--car', p, '--copy', x, '--format', 'xlsx', '--tz', tz]);
    ok(c.same, 'xlsx ' + zone + ': ' + JSON.stringify(c).slice(0, 1500));
    eq([c.hyperlinks, c.formulas, c.cell_kinds.other], [0, 0, 0], 'xlsx: no links, no formulas, every cell text or date');
    eq(c.cell_kinds.date, c.dates, 'xlsx: every time a date cell');
    copies.push(['xlsx', zone, c.rows]);
    const z = await w('a.zip', (await S.csvZipBlob(all, { fflate })).blob);
    c = py(['--car', p, '--copy', z, '--format', 'zip', '--tz', tz]); ok(c.same, 'zip ' + zone + ': ' + JSON.stringify(c).slice(0, 1500)); copies.push(['zip', zone, c.rows]);
    for (const t of all) {
      const q = await w(`${t.id}.csv`, S.csvBlob(t).blob);
      c = py(['--car', p, '--copy', q, '--format', 'csv', '--kind', t.id, '--tz', tz]); ok(c.same && c.crlf, `csv ${t.id} ${zone}: ` + JSON.stringify(c).slice(0, 1500));
    }
    copies.push(['csv', zone, all.length]);
    const h = await w('a.html', S.archiveHtml(repo, sorted, { zone, zoneName: TZ, fileName: 's01-kinds.car', notes: ['A note with <b>markup</b> & "quotes"'] }));
    c = py(['--car', p, '--copy', h, '--format', 'html', '--tz', tz]);
    ok(c.same, 'html ' + zone + ': ' + JSON.stringify(c).slice(0, 2000));
    eq(c.csp, S.ARCHIVE_CSP, 'html: the policy that loads nothing');
    ok(c.links >= 4, 'html: the https links of the posts are links (' + c.links + ')');
    copies.push(['html', zone, c.articles]);
    const text = fs.readFileSync(h, 'utf8');
    ok(!/<script/i.test(text.replace(/&lt;script/g, '')), 'html: no script element');
    ok(!/href="(?:javascript|data|http):/i.test(text), 'html: no javascript:, data: or http: link');
  }
  // formula-like cells are counted in a CSV
  const t = S.table(repo, sorted, 'posts', { zone: 'UTC' });
  eq(S.csvBlob(t).formulas, 2, "csv: =SUM(1,2) and +1 … counted as formula-like");
}

// ---------- the judge sees broken copies ----------
{
  const p = path.join(DEV, 's01-kinds.car'), repo = open(p), sorted = S.sortRecords(repo);
  const t = S.table(repo, sorted, 'posts', { zone: 'UTC' });
  const good = Buffer.from(await S.csvBlob(t).blob.arrayBuffer()).toString('utf8');
  const bad = [good.replace('Second reply', 'Second  reply'), good.replace(/\r\n[^\r\n]*\r\n$/, '\r\n'), good.replace('reply', 'post')];
  for (const [i, s] of bad.entries()) { const q = path.join(OUT, `bad-${i}.csv`); fs.writeFileSync(q, s); ok(!py(['--car', p, '--copy', q, '--format', 'csv', '--kind', 'posts', '--tz', 'UTC']).same, 'judge reports broken copy ' + i); }
  const h = Buffer.from(await S.archiveHtml(repo, sorted, { zone: 'UTC' }).arrayBuffer()).toString('utf8');
  for (const [i, s] of [h.replace('<a href="https://', '<a href="javascript:'), h.replace('</style>', '</style><script>1</script>'), h.replace(/default-src 'none'/, "default-src *")].entries()) { const q = path.join(OUT, `bad-${i}.html`); fs.writeFileSync(q, s); ok(!py(['--car', p, '--copy', q, '--format', 'html', '--tz', 'UTC']).same, 'judge reports broken archive ' + i); }
}

// ---------- every cut and every flipped byte: a sentence or a result, never something else ----------
let cuts = 0, flips = 0;
{
  const b = new Uint8Array(fs.readFileSync(path.join(DEV, 's01-kinds.car')));
  const tryOpen = (x) => { try { const r = R.openRepo(x); const s = S.sortRecords(r); for (const k of S.KINDS) { const t = S.table(r, s, k.id, { zone: 'UTC' }); for (let i = 0; i < t.length; i++) t.at(i); } r.leftOver(); return 'ok'; } catch (e) { if (e instanceof R.CarError) return e.code; throw new Error('not a CarError: ' + e.stack); } };
  for (let len = 0; len <= b.length; len += 7) { tryOpen(b.subarray(0, len)); cuts++; }
  const rnd = (() => { let s = 12345; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x80000000; })();
  for (let i = 0; i < 3000; i++) { const c = b.slice(); const at = Math.floor(rnd() * c.length); c[at] ^= 1 << Math.floor(rnd() * 8); tryOpen(c); flips++; }
  ok(true, `${cuts} cuts and ${flips} flipped bytes gave a sentence or a result`);
}

// ---------- times that grow in step with the input (the smallest of 3 runs, 100,000 vs 300,000) ----------
const timeOf = (f) => { let best = Infinity; for (let i = 0; i < 3; i++) { const t = performance.now(); f(); best = Math.min(best, performance.now() - t); } return best; };
const linear = (name, make) => {
  const a = make(100000), b = make(300000);
  const ta = timeOf(a), tb = timeOf(b);
  ok(tb < 3000, `${name}: 300,000 in ${tb.toFixed(0)} ms`);
  if (ta >= 20) ok(tb / ta < 5, `${name}: 100,000 ${ta.toFixed(1)} ms, 300,000 ${tb.toFixed(1)} ms (ratio ${(tb / ta).toFixed(2)})`);
  return [ta, tb];
};
const timing = [];
{
  // text with many facets, half of them broken
  timing.push(['facets', ...linear('pieces: long text, many facets', (len) => { const text = '가'.repeat(len); const facets = []; for (let i = 0; i < 1000; i++) facets.push({ index: { byteStart: i * 300, byteEnd: i * 300 + (i % 2 ? 3 : 4) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/' + i }] }); return () => S.pieces(text, facets); })]);
  // escaping in the archive and the .xlsx: markup and control characters
  const fakeRepo = (text) => {
    const v = { $type: 'app.bsky.feed.post', text, createdAt: '2025-12-01T00:00:00Z' };
    return { repo: { info: { did: 'did:plc:x' }, records: [{ path: 'app.bsky.feed.post/3maaaaaaaaaa2', collection: 'app.bsky.feed.post', rkey: '3maaaaaaaaaa2', cid: '' }], record: () => ({ value: v }) }, sorted: null };
  };
  for (const [name, unit] of [['archive: <&"\' text', '<&"\''], ['archive: control characters', '\u0001\u0007\u001f']]) {
    timing.push([name, ...linear(name, (len) => { const { repo } = fakeRepo(unit.repeat(Math.ceil(len / unit.length)).slice(0, len)); const sorted = S.sortRecords(repo); return () => S.archiveHtml(repo, sorted, { zone: 'UTC' }); })]);
  }
  timing.push(['xlsx cell text', ...linear('xlsx: _x0001_ escaping', (len) => { const { repo } = fakeRepo('_x0041_\u0001'.repeat(len / 8)); const sorted = S.sortRecords(repo); const t = S.table(repo, sorted, 'posts', { zone: 'UTC' }); return () => S.xlsxBlob([t], [], { fflate }); })]);
  // CBOR: a long text, a long array of small items, a long map
  const cb = (head, body) => new Uint8Array([...head, ...body]);
  timing.push(['cbor array', ...linear('cbor: array of n small integers', (len) => { const b = new Uint8Array(len + 5); b[0] = 0x9a; new DataView(b.buffer).setUint32(1, len); return () => R.decode(b); })]);
  timing.push(['cbor text', ...linear('cbor: one text of n bytes', (len) => { const b = new Uint8Array(len + 5); b[0] = 0x7a; new DataView(b.buffer).setUint32(1, len); b.fill(0x61, 5); return () => R.decode(b); })]);
  void cb;
}

// ---------- hostile values, one at a time ----------
{
  const bad = (bytes, why) => { let e = null; try { R.decode(bytes); } catch (x) { e = x; } ok(e instanceof R.CborError && e.why === why, `cbor ${why}: ${e}`); };
  bad(new Uint8Array([0x9b, 0, 0, 1, 0, 0, 0, 0, 0]), 'short'); // array of 2^40 items in 9 bytes
  bad(new Uint8Array([0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 'short'); // bytes of 2^64-1
  bad(new Uint8Array([0xbb, 0, 0, 0, 1, 0, 0, 0, 0]), 'short'); // map of 2^32 pairs
  bad(new Uint8Array(70).fill(0x81), 'deep');
  bad(new Uint8Array([0x9f, 0xff]), 'indefinite');
  bad(new Uint8Array([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02]), 'dup-key');
  bad(new Uint8Array([0xa1, 0x01, 0x01]), 'key');
  bad(new Uint8Array([0xc1, 0x01]), 'tag');
  bad(new Uint8Array([0x01, 0x02]), 'trailing');
  // a varint of 10 bytes, of 9, and the largest one that fits
  eq(R.varint(new Uint8Array(10).fill(0xff), 0, 10), null, 'varint: 10 bytes refused');
  eq(R.varint(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f]), 0, 8), [2 ** 53 - 1, 8], 'varint: 2^53 - 1');
  eq(R.varint(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10]), 0, 8), null, 'varint: 2^53 refused');
  // times
  eq(R.parseTime('2025-12-01T00:00:00Z'), Date.UTC(2025, 11, 1), 'time Z');
  eq(R.parseTime('2025-12-01T09:00:00+09:00'), Date.UTC(2025, 11, 1), 'time +09:00');
  eq(R.parseTime('2026-03-08T06:59:59.999999Z'), Date.UTC(2026, 2, 8, 6, 59, 59, 999), 'time with microseconds');
  eq(R.parseTime('0050-01-01T00:00:00Z'), new Date('0050-01-01T00:00:00Z').getTime(), 'a year below 100 stays that year');
  for (const s of ['2025-02-30T00:00:00Z', '2025-12-01T00:00:00', '2025-12-01', 'yesterday', '2025-12-01T24:00:00Z', '2025-12-01T00:00:00+24:00']) eq(R.parseTime(s), null, 'not a time: ' + s);
  eq(R.tidTime('3jzfcijpj2z2a') > Date.UTC(2022, 0, 1), true, 'TID time');
  eq(R.tidTime('3JZFCIJPJ2Z2A'), null, 'TID is lower case');
}

// ---------- a large repository: 100,000 records ----------
let big = null;
{
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), path.join(tmp, 'big'), '--big', '100000'], { stdio: 'ignore' });
  const p = path.join(tmp, 'big', 'big-100000.car');
  const t0 = performance.now(), repo = open(p), t1 = performance.now(), sorted = S.sortRecords(repo), t2 = performance.now();
  const all = S.KINDS.filter((k) => sorted.groups[k.id].length).map((k) => S.table(repo, sorted, k.id, { zone: 'local', zoneName: TZ }));
  const x = await S.xlsxBlob(all, [], { fflate }), t3 = performance.now();
  const q = path.join(OUT, 'big.xlsx'); fs.writeFileSync(q, Buffer.from(await x.arrayBuffer()));
  const c = py(['--car', p, '--copy', q, '--format', 'xlsx', '--tz', TZ]);
  ok(c.same && c.rows === 100000, 'big xlsx: ' + JSON.stringify(c).slice(0, 800));
  big = { size: fs.statSync(p).size, open: t1 - t0, sort: t2 - t1, xlsx: t3 - t2, xlsxSize: x.size };
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`timing (ms, 100k / 300k): ${timing.map(([k, a, b]) => `${k} ${a.toFixed(1)}/${b.toFixed(1)}`).join('; ')}`);
console.log(`big: ${big.size} bytes, open ${big.open.toFixed(0)} ms, sort ${big.sort.toFixed(0)} ms, xlsx ${big.xlsx.toFixed(0)} ms (${big.xlsxSize} bytes)`);
console.log(`car-read (node): ${n} checks; ${opened} files read and ${refused} refused, the same as check.py (${cells} cells), copies ${copies.map((c) => c.join(' ')).join(', ')}; ${cuts} cuts and ${flips} flipped bytes; 100,000 records as .xlsx = check.py`);
