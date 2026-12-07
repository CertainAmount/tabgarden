// Find External Links in Excel in Node: the made-up workbooks of research/find-external-links-in-excel/make_samples.py
// (written part by part with Python's zipfile; expected.json is written next to the XML that plants each link, not read
// back from the files) are read with src/xlsx-links.js findLinks as the page's worker does, and every place is compared
// with the answers, then with research/find-external-links-in-excel/check.py (a second reader in Python, written from
// the format alone), which is first given broken lists and must report each. The workbooks saved by Excel and other
// programs in bets/webtools/fixtures/public-samples/xlsx-external-links are compared with check.py the same way, with
// the places each holds. Then: the references of formulas one by one, the refusals, the limits (places kept, parts
// unpacked, ZIP entries), the places sent in batches as the page gets them, the saved .xlsx (every cell text) and CSV,
// and that every count of the reader has its sentence.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/find-external-links-in-excel');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links');
const X = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-links.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-links-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xl-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const read = async (f, o) => X.findLinks(new File([await fs.openAsBlob(f)], path.basename(f)), o);
const tuples = (r) => ({ rows: r.rows.map((x) => [r.targets[x.t].target, r.targets[x.t].type, x.kind, x.sheet, x.place]), targets: r.targets.map((t) => [t.target, t.type, t.uses, !!t.listed]), hiddenNames: r.counts.hiddenNames, web: r.counts.web });
const sorted = (a) => a.map((x) => JSON.stringify(x)).sort();
const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });

// ---------- the made-up workbooks against the answers and against check.py ----------
const got = {};
let places = 0, refusals = 0;
for (const [name, e] of Object.entries(EXP)) {
  const r = await read(path.join(dir, name));
  if (e.refuse) { eq(r.error && r.error.code, e.refuse, `${name}: refused as ${e.refuse}`); refusals++; continue; }
  ok(!r.error, `${name}: read (${JSON.stringify(r.error)})`);
  const t = tuples(r);
  eq(sorted(t.rows), sorted(e.rows), `${name}: every place as written down`);
  eq(sorted(t.targets), sorted(e.targets), `${name}: every file, its uses and whether listed`);
  for (const k of ['hiddenNames', 'web', 'broken']) if (e[k] !== undefined) eq(r.counts[k], e[k], `${name}: ${k}`);
  if (e.format) eq(r.format, e.format, `${name}: format`);
  if (e.macros) ok(r.present.macros, `${name}: macros named`);
  got[name] = t; places += t.rows.length;
}
fs.writeFileSync(path.join(dir, 'got.json'), JSON.stringify(got));
let j = judge(dir, ['--expected', path.join(dir, 'expected.json'), '--got', path.join(dir, 'got.json')]);
eq(j.status, 0, 'check.py agrees with the answers and with this reader:\n' + j.stdout + j.stderr);
lines.push(`made-up: ${Object.keys(got).length} workbooks, ${places} places as written down and as check.py reads them; ${refusals} refused as expected`);

// the judge sees a wrong list: a place left out, a place moved, a file counted once more, a hidden name not counted
const bad = JSON.parse(JSON.stringify(got));
bad['s04-drawing.xlsx'].rows.pop();
bad['s03-rules.xlsx'].rows[0][4] = 'A1:A11';
bad['s02-names.xlsx'].targets[0][2] += 1;
bad['s02-names.xlsx'].hiddenNames = 0;
fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(bad));
j = judge(dir, ['--got', path.join(dir, 'bad.json')]);
eq(j.status, 1, 'check.py reports a wrong list');
for (const s of ['s04-drawing.xlsx page rows', 's03-rules.xlsx page rows', 's02-names.xlsx page targets', 's02-names.xlsx page hiddenNames']) ok(j.stdout.includes(s), `check.py names: ${s}\n${j.stdout}`);

// ---------- workbooks saved by Excel, Apache POI and XlsxWriter's Excel files ----------
const pub = {};
const REAL = { 'ref-56737.xlsx': ['book/cell', 3], 'ref2-56737.xlsx': ['book/cell', 6], 'link-external-workbook-b.xlsx': ['book/cell', 1], 'ExcelPivotTableSample.xlsx': ['conn/connection', 1],
  'xlsxwriter-hyperlink06.xlsx': ['file/hyperlink', 3], 'xlsxwriter-hyperlink07.xlsx': ['file/hyperlink', 2], 'xlsxwriter-hyperlink09.xlsx': ['file/hyperlink', 3] };
const files = fs.readdirSync(PUB).filter((f) => /\.xls[xm]$/.test(f)).sort();
let realPlaces = 0;
for (const f of files) {
  const r = await read(path.join(PUB, f));
  ok(!r.error, `${f}: read`);
  const t = tuples(r);
  pub[f] = t; realPlaces += t.rows.length;
  const want = REAL[f] || ['', 0];
  eq(t.rows.length, want[1], `${f}: ${want[1]} places`);
  if (want[1]) ok(t.rows.every((x) => `${x[1]}/${x[2]}` === want[0]), `${f}: all ${want[0]}`);
}
eq(files.length, 18, 'public samples: 18 workbooks');
eq(pub['ref2-56737.xlsx'].targets.map((x) => x[2]), [3, 3], 'ref2-56737: two linked workbooks, 3 places each');
eq(pub['link-external-workbook-b.xlsx'].targets[0][3], true, 'a file name written in the formula is the listed file of that name');
eq(pub['sharedhyperlink.xlsx'].web, 2, 'web hyperlinks counted, not listed');
fs.writeFileSync(path.join(dir, 'pub.json'), JSON.stringify(pub));
j = judge(PUB, ['--got', path.join(dir, 'pub.json')]);
eq(j.status, 0, 'check.py agrees on the public samples:\n' + j.stdout + j.stderr);
lines.push(`saved by real programs: ${files.length} workbooks, ${realPlaces} places, the same in check.py`);

let r;
// ---------- odd lists of parts: a workbook changed one part at a time (fflate) ----------
const changed = async (f, edit, o) => { const p = fflate.unzipSync(new Uint8Array(fs.readFileSync(path.join(dir, f)))); edit(p); return X.findLinks(fflate.zipSync(p, { level: 1 }), o); };
const txt = (b) => new TextDecoder().decode(b), bin = (t) => new TextEncoder().encode(t);
const base = await read(path.join(dir, 's01-cells.xlsx'));
// two entries of the list name the same part: [2] is the same file as [1], and nothing is said missing
r = await changed('s01-cells.xlsx', (p) => { p['xl/workbook.xml'] = bin(txt(p['xl/workbook.xml']).replace('<externalReference r:id="rId2"/>', '<externalReference r:id="rId1"/>')); });
{
  const t = r.targets.filter((x) => x.listed);
  eq(t.map((x) => x.target), [base.targets[0].target, base.targets[2].target], 'two entries of one part: one file, no empty target');
  eq(t[0].uses, new Set(base.rows.filter((x) => x.t < 2).map((x) => [x.kind, x.sheet, x.place, x.text].join('\u0000'))).size, 'two entries of one part: the places of [1] and [2] together (a formula with both once)');
  eq([r.counts.missingParts, r.targets.some((x) => x.unread || x.noAddress)], [0, false], 'two entries of one part: nothing said missing');
}
// a link part without its relationships: the file does not say where the linked file is, and that is said
r = await changed('s01-cells.xlsx', (p) => { delete p['xl/externalLinks/_rels/externalLink3.xml.rels']; });
eq([r.counts.noAddress, S.targetText(r.targets[2])], [1, '(link 3: the file does not say where it is)'], 'a link part without its address: counted and shown');
ok(S.noteLines(r).some((x) => x.text === 'Linked files in the workbook’s list that do not say where the file is: 1.'), 'a link part without its address: the note');
// a sheet the workbook lists whose relationship is not there: counted as not read, so «none found» is not said
r = await changed('s07-none.xlsx', (p) => { p['xl/workbook.xml'] = bin(txt(p['xl/workbook.xml']).replace(/r:id="rId(\d+)"/, 'r:id="rId99"')); });
eq([r.counts.unreadSheets, r.counts.rows], [1, 0], 'a sheet without its part: counted');
eq(S.readWhole({ read: r }), false, 'a sheet without its part: the file is not read whole');
eq(S.readWhole({ read: await read(path.join(dir, 's07-none.xlsx')) }), true, 'the same workbook with its sheet: read whole');
// (2026-12-07) a sheet whose relationship is of a kind this reader does not know: not looked at, so counted the same way
r = await changed('s07-none.xlsx', (p) => { const t = txt(p['xl/_rels/workbook.xml.rels']); ok(/relationships\/worksheet"/.test(t), 'the workbook has a worksheet relationship'); p['xl/_rels/workbook.xml.rels'] = bin(t.replace(/relationships\/worksheet"/, 'relationships/someOtherSheet"')); });
eq([r.counts.unreadSheets, r.counts.rows, r.sheets.map((s) => s.kind)], [1, 0, ['other', 'sheet']], 'a sheet of an unknown kind: counted as not looked at (the other sheet read)');
eq(S.readWhole({ read: r }), false, 'a sheet of an unknown kind: the file is not read whole («none found» is not said)');
ok(S.noteLines(r).some((x) => x.text === 'Sheets in the workbook’s list that could not be looked at (no part, or a part of a kind this page does not read): 1.'), 'a sheet of an unknown kind: the note');

// ---------- references in formulas ----------
const R = (f) => X.refsIn(f).map((x) => (x.index !== undefined ? `#${x.index}` : `${x.path}|${x.book}`));
const CASES = [
  ['[1]Sheet1!A1', ['#1']], ["'[2]My Sheet'!A1", ['#2']], ['[1]!Name', ['#1']], ['SUM([3]Jan:Mar!A1)', ['#3']],
  ["'C:\\dir\\[Book.xlsx]Sheet'!A1", ['C:\\dir\\Book.xlsx|Book.xlsx']], ['[Book.xlsx]Sheet!A1', ['Book.xlsx|Book.xlsx']], ["'D:\\x\\Book.xlsx'!Total", ['D:\\x\\Book.xlsx|Book.xlsx']],
  ['"[1]Sheet!A1"', []], ['Table1[[#This Row],[Amount]]', []], ['Table1[@Qty]*2', []], ["Tbl[calc'#]+1", []], ['Sales[Qty]*[1]S!A1', ['#1']],
  ['IF(A1,"[2]x",[1]S!A1)', ['#1']], ["'O''Brien'!A1", []], ["'[2]O''Brien'!A1", ['#2']], ['[0]S!A1', ['#0']], ['[', []], ['[1', []], ["'unclosed", []],
];
for (const [f, want] of CASES) eq(R(f), want, `refsIn ${f}`);

// ---------- limits ----------
r = await read(path.join(dir, 's10-many.xlsx'), { rowsLeft: 100 });
eq([r.rows.length, r.counts.rows, r.counts.over, r.targets[0].uses], [100, 5000, 4900, 5000], 'places past what is kept are counted, not kept');
r = await read(path.join(dir, 's10-many.xlsx'), { limits: { ...X.LIMITS, unpacked: 100000 } });
eq(r.error && r.error.code, 'unpacked', 'parts over the unpacked limit: refused before reading');
r = await read(path.join(dir, 's04-drawing.xlsx'), { limits: { ...X.LIMITS, part: 500 } });
eq(r.error && r.error.code, 'part-big', 'a part over its limit: refused');
r = await read(path.join(dir, 's10-many.xlsx'), { limits: { ...X.LIMITS, sheet: 1000 } });
eq(r.error && r.error.code, 'sheet-big', 'a sheet over its limit: refused');
const z = {}; for (let k = 0; k <= X.LIMITS.entries; k++) z[`x/${k}`] = new Uint8Array(0);
r = await X.findLinks(fflate.zipSync(z, { level: 0 }));
eq(r.error && r.error.code, 'entries', `a ZIP of ${X.LIMITS.entries + 1} entries: refused`);
eq((await X.findLinks(new Uint8Array(10), { limits: { ...X.LIMITS, bytes: 5 } })).error.code, 'too-big', 'a file over the size limit');

// ---------- places in batches, as the worker sends them ----------
const batches = [], snap = [], sent = [];
r = await read(path.join(dir, 's10-many.xlsx'), { onRows: (rows, targets) => { batches.push(rows.length); sent.push(targets.length); for (const t of targets) snap[t.id] = t; }, onProgress: () => {} });
eq(batches.reduce((a, b) => a + b, 0), 5000, 'batches hold every place');
ok(batches.length >= 5 && batches.every((b) => b <= 1000), 'batches of at most 1,000');
eq(snap[0].uses, 5000, 'the batches, kept by id, carry the files with their uses');
ok(sent.every((x) => x <= r.targets.length) && sent.slice(1).every((x) => x <= 1), 'a batch carries only the files new or changed since the one before');
// many different files: a batch carries the files it changed, not every file again, so the copies grow with the places
// (5,000 formulas, each to a file of its own)
{
  let copies = 0, batchesMany = 0; const merged = [];
  const many = await changed('s10-many.xlsx', (p) => {
    let i = 0; p['xl/worksheets/sheet1.xml'] = bin(txt(p['xl/worksheets/sheet1.xml']).replace(/<f>\[1\]Data!/g, () => `<f>'C:\\d\\[F${i++}.xlsx]Data'!`));
  }, { onRows: (rows, t) => { batchesMany++; copies += t.length; for (const x of t) merged[x.id] = x; } });
  eq([many.error, merged.filter((t) => t && /\[?F\d+\.xlsx/.test(t.target)).length], [undefined, 5000], 'many files: each sent to the page');
  ok(batchesMany >= 5 && copies <= 5000 + many.targets.length, `many files: ${copies} copies of files in ${batchesMany} batches, no more than the places and files`);
}
eq(r.rows, null, 'with batches, the result holds no rows');
const prog = [];
await read(path.join(dir, 's05-data.xlsx'), { onProgress: (p) => prog.push(p) });
ok(prog.length > 3 && prog.every((p) => p.what === 'part' && p.part <= p.parts && p.done <= p.total), 'progress: part i of n and bytes');
eq(prog[prog.length - 1].done, prog[prog.length - 1].total, 'progress ends at the total');
// (2026-12-07) read at once and read in batches (onRows, as the worker sends them; the files of each batch kept by
// their id, as the page keeps them): the same places in the same order, the same files, counts and sheets, on every
// made-up workbook
{
  const made = fs.readdirSync(dir).filter((f) => /\.(xlsx|xlsm|xls|xlsb)$/i.test(f)).sort();
  let same = 0;
  for (const f of made) {
    const once = await read(path.join(dir, f));
    const rowsB = [], merged = [];
    const inB = await read(path.join(dir, f), { onRows: (rows, targets) => { for (const x of rows) rowsB.push(x); for (const t of targets) merged[t.id] = t; } });
    if (once.error || inB.error) { eq(inB.error, once.error, `${f}: the same refusal in batches`); same++; continue; }
    const { rows, ...restOnce } = once, { rows: none, ...restB } = inB;
    eq(none, null, `${f}: in batches the result holds no rows`);
    eq(rowsB, rows, `${f}: the places of the batches = the places read at once`);
    eq(restB, restOnce, `${f}: files, counts, sheets and parts the same`);
    // the files sent with the batches, kept by id: those the places point at are the files of the result (none missing)
    for (const id of new Set(rows.map((x) => x.t))) ok(merged[id] && merged[id].id === id && merged[id].type !== 'pending', `${f}: file ${id} of a place was sent with the batches`);
    same++;
  }
  ok(made.length >= 10 && same === made.length, `batches = at once on ${same} of ${made.length} made-up workbooks`);
  lines.push(`read at once = read in batches on ${same} made-up workbooks (places, files, counts)`);
}

// ---------- the saved list ----------
const docs = [];
for (const f of ['s01-cells.xlsx', 's02-names.xlsx', 's06-odd.xlsx']) { const x = await read(path.join(dir, f)); docs.push({ name: f, read: x, rows: x.rows }); }
docs.push({ name: 'r02-protected.xlsx', why: 'protected' });
const csv = await S.csvBlob(docs, { bom: true });
const text = Buffer.from(await csv.blob.arrayBuffer()).toString('utf8');
ok(text.startsWith('\ufeffFile,Target,Link type,In the file’s list,Place type,Sheet,Place,Formula or text,Notes\r\n'), 'CSV header, with File for several files');
const rowsIn = (s) => s.split('\r\n').filter(Boolean).length - 1;
const expectRows = docs.reduce((a, d) => a + (d.read ? d.rows.length + d.read.targets.filter((t) => t.listed && !t.uses).length : 1), 0);
eq(rowsIn(text), expectRows, 'CSV: a row per place, per listed file not used, per file not read');
ok(text.includes('Ghost.xlsx,Workbook,Yes,Listed only'), 'a listed file nothing uses has its row');
ok(text.includes('Unknown ([9]),Unknown,No,Cell formula,Data,D4'), 'a broken [n] is Unknown ([n])');
const blob = await S.xlsxBlob(docs, { fflate });
const parts = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
const sheet1 = new TextDecoder().decode(parts['xl/worksheets/sheet1.xml']);
const cells = sheet1.match(/<c [^>]*>/g);
ok(cells.length > 50 && cells.every((c) => / t="inlineStr" s="[12]"/.test(c)), '.xlsx: every cell is a text cell');
ok(!/<f>/.test(sheet1), '.xlsx: no formula');
eq(Object.keys(parts).filter((k) => k.startsWith('xl/worksheets/')).length, 3, '.xlsx: Places, Files and Notes');
const notesXml = new TextDecoder().decode(parts['xl/worksheets/sheet3.xml']);
ok(notesXml.includes(S.FIXED) && notesXml.includes('Not looked at:'), 'Notes sheet: the fixed sentence and what is not looked at');
ok(!notesXml.includes(S.NOT_WHOLE), 'Notes sheet: files read whole are not said to be read in part');
// a file stopped part way (the page's partial result): a listed file without a use found is «not known», not «no use»
{
  const names = docs[1]; // s02-names.xlsx: Ghost.xlsx is listed and not used
  const cut = { name: 's02-names.xlsx', stopped: true, rows: [], read: { ...names.read, targets: names.read.targets.map((t) => ({ ...t, uses: 0 })), counts: { ...X.newCounts() }, partial: true } };
  const c = Buffer.from(await (await S.csvBlob([cut], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(c.includes(S.LISTED_UNSURE) && !c.includes(S.LISTED_ONLY), 'stopped: listed files are «use not known» in the CSV');
  const whole = Buffer.from(await (await S.csvBlob([names], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(whole.includes(S.LISTED_ONLY) && !whole.includes(S.LISTED_UNSURE), 'read whole: «no use found» in the CSV');
  const notes = S.notesRows([cut]).map((x) => x[0]);
  ok(notes.includes(S.NOT_WHOLE), 'stopped: the Notes sheet says the file was not read to the end');
  ok(S.fileRows([cut]).rows.every((x) => x[4] !== S.LISTED_ONLY), 'stopped: the Files sheet does not say «no use found»');
}

// ---------- every count has its sentence ----------
const said = new Set(S.NOTES.map((x) => x[0]));
for (const k of Object.keys(X.newCounts())) ok(said.has(k) || ['rows', 'over'].includes(k), `count ${k} is said`);
for (const k of Object.keys(X.newPresent())) ok(said.has(k), `present ${k} is said`);
const all = { counts: { ...X.newCounts(), broken: 2, missingParts: 1, longFormulas: 1, cut: 1, hiddenNames: 1, web: 3, unreadSheets: 1, noAddress: 1 }, present: { macros: true, model: true, slicers: true, legacy: true, pictureLinks: 2, shapeLinks: 1 } };
eq(S.noteLines(all).length, S.NOTES.length, 'every note has its sentence');

fs.rmSync(dir, { recursive: true, force: true });
console.log(lines.join('\n') + `\n${n} checks passed`);
