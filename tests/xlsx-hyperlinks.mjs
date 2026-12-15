// Extract Hyperlinks from Excel in Node: the made-up workbooks of research/extract-hyperlinks-from-excel/make_samples.py
// (written part by part with Python's zipfile; expected.json is written next to the XML that plants each link, not read
// back from the files) are read with src/xlsx-hyperlinks.js readHyperlinks as the page's worker does, and every link is
// compared with the answers, then with research/extract-hyperlinks-from-excel/check.py (a second reader in Python,
// written from the format alone), which is first given broken lists and must report each. The workbooks saved by Excel
// in fixtures/public-samples/xlsx-hyperlinks and xlsx-external-links are compared with check.py the same
// way. Then: the keys that are the same with only the range different (the same relationship id on two sheets, a cell
// with a hyperlink and a HYPERLINK formula, a link over a range, a link inside a merged range), the HYPERLINK calls of
// formulas one by one and in time that grows with the formula, the refusals, the limits, the links sent in batches as
// the page gets them, the saved .xlsx (every cell text, no link), the CSV and the copied text, and that every count of
// the reader has its sentence.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/extract-hyperlinks-from-excel');
// (each folder written out whole: tests/scope.mjs ties a change of a public-samples folder to the tests that name it)
const PUBS = [path.join(ROOT, '..', 'fixtures/public-samples/xlsx-hyperlinks'), path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links')];
const X = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-hyperlinks.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-hyperlinks-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hl-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const read = async (f, o) => X.readHyperlinks(new File([await fs.openAsBlob(f)], path.basename(f)), o);
const tuple = (x) => [x.sheet, x.cell, x.text, x.address, x.location, x.type, x.from, x.tooltip];
const sorted = (a) => a.map((x) => JSON.stringify(x)).sort();
const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });

// ---------- the made-up workbooks against the answers and against check.py ----------
const got = {}, results = {};
let links = 0, refusals = 0;
for (const [name, e] of Object.entries(EXP)) {
  const r = await read(path.join(dir, name));
  if (e.refuse) { eq(r.error && r.error.code, e.refuse, `${name}: refused as ${e.refuse}`); refusals++; got[name] = { refuse: e.refuse }; continue; }
  ok(!r.error, `${name}: read (${JSON.stringify(r.error)})`);
  eq(sorted(r.rows.map(tuple)), sorted(e.rows), `${name}: every link as written down`);
  for (const [k, v] of Object.entries(e.counts || {})) eq(r.counts[k], v, `${name}: count ${k}`);
  eq(r.counts.rows, e.rows.length, `${name}: the count of links`);
  if (e.format) eq(r.format, e.format, `${name}: format`);
  got[name] = { rows: r.rows.map(tuple) }; results[name] = r; links += r.rows.length;
}
fs.writeFileSync(path.join(dir, 'got.json'), JSON.stringify(got));
let j = judge(dir, ['--expected', path.join(dir, 'expected.json'), '--got', path.join(dir, 'got.json')]);
eq(j.status, 0, 'check.py agrees with the answers and with this reader:\n' + j.stdout + j.stderr);
lines.push(`made-up: ${Object.keys(results).length} workbooks, ${links} links as written down and as check.py reads them; ${refusals} refused as expected`);

// the judge sees a wrong list: a link left out, an address changed, a text changed, a type changed, a row twice
const bad = JSON.parse(JSON.stringify(got));
bad['h01-web.xlsx'].rows.pop();
bad['h02-inside.xlsx'].rows[0][4] = 'Totals!B3';
bad['h05-merged.xlsx'].rows[1][2] = '';
bad['h04-formulas.xlsx'].rows[0][5] = 'file';
bad['h03-files.xlsx'].rows.push(bad['h03-files.xlsx'].rows[0]);
fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(bad));
j = judge(dir, ['--got', path.join(dir, 'bad.json')]);
eq(j.status, 1, 'check.py reports a wrong list');
for (const s of ['h01-web.xlsx page rows', 'h02-inside.xlsx page rows', 'h05-merged.xlsx page rows', 'h04-formulas.xlsx page rows', 'h03-files.xlsx page rows']) ok(j.stdout.includes(s), `check.py names: ${s}\n${j.stdout}`);

// ---------- the same key with only the range different ----------
{
  const w = results['h01-web.xlsx'].rows;
  const a = w.find((x) => x.sheet === 'Links' && x.cell === 'A1'), b = w.find((x) => x.sheet === 'Second' && x.cell === 'A1');
  eq([a.address, b.address], ['https://example.com/page?q=1&n=2', 'https://second.example.com/'], 'the same relationship id on two sheets: each sheet’s own address');
  const f = results['h04-formulas.xlsx'].rows.filter((x) => x.cell === 'A14');
  eq(f.map((x) => [x.from, x.address]).sort(), [['formula', 'https://example.com/formula'], ['link', 'https://example.com/element']], 'a cell with a hyperlink and a HYPERLINK formula: two rows');
  const m = results['h05-merged.xlsx'].rows;
  eq(m.map((x) => [x.cell, x.text, x.flags.join(',')]), [['A1:C1', 'Header link', ''], ['B4', 'Merged text', 'merged'], ['A6:A8', 'first', 'range']], 'a merged range, a cell inside one, a range of three cells');
  const two = results['h04-formulas.xlsx'].rows.filter((x) => x.cell === 'A5');
  eq(two.map((x) => [x.address, x.flags.includes('several')]), [['https://example.com/yes', true], ['https://example.com/no', true]], 'two HYPERLINK calls in one formula: two rows, in order');
  const sh = results['h04-formulas.xlsx'].rows.filter((x) => /^A(9|10|11)$/.test(x.cell));
  eq(sh.map((x) => [x.cell, x.text, x.flags.includes('shared')]), [['A9', 'S9', false], ['A10', 'S10', true], ['A11', 'S11', true]], 'a shared formula: a row per cell, the formula from its first cell');
}

// ---------- workbooks saved by Excel ----------
let realBooks = 0, realLinks = 0;
const realKinds = {};
for (const PUB of PUBS) {
  const pub = {};
  for (const f of fs.readdirSync(PUB).filter((x) => /\.xls[xm]$/.test(x)).sort()) {
    const r = await read(path.join(PUB, f));
    ok(!r.error, `${path.basename(PUB)}/${f}: read`);
    pub[f] = { rows: r.rows.map(tuple) };
    realBooks++; realLinks += r.rows.length;
    for (const x of r.rows) realKinds[`${x.type}/${x.from}`] = (realKinds[`${x.type}/${x.from}`] || 0) + 1;
  }
  fs.writeFileSync(path.join(dir, 'pub.json'), JSON.stringify(pub));
  j = judge(PUB, ['--got', path.join(dir, 'pub.json')]);
  eq(j.status, 0, `check.py agrees on ${path.basename(PUB)}:\n` + j.stdout + j.stderr);
}
eq([realBooks, realLinks], [69, 100], 'public samples: 69 workbooks (51 + 18), 100 links (86 + 14)');
ok(realKinds['inside/link'] >= 7 && realKinds['web/shape'] >= 15 && realKinds['other/link'] >= 1, 'public samples hold places in the workbook, linked shapes and another scheme: ' + JSON.stringify(realKinds));
lines.push(`saved by Excel: ${realBooks} workbooks, ${realLinks} links, the same in check.py (${Object.entries(realKinds).map(([k, v]) => `${k} ${v}`).join(', ')})`);

// ---------- HYPERLINK calls in formulas ----------
const C = (f) => X.hyperlinkCalls(f).map((x) => x.address);
const CASES = [
  ['HYPERLINK("https://a.example")', ['https://a.example']], ['hyperlink("x")', ['x']], ['HYPERLINK( "s" , "t")', ['s']],
  ['HYPERLINK("q=""x""")', ['q="x"']], ['HYPERLINK(A1)', [null]], ['HYPERLINK("a"&A1)', [null]], ['HYPERLINK("a" "b")', [null]],
  ['IF(1,HYPERLINK("y"),HYPERLINK("n"))', ['y', 'n']], ['MYHYPERLINK("x")', []], ['"HYPERLINK(""x"")"', []], ["'HYPERLINK('!A1", []],
  ['Tbl[HYPERLINK(]', []], ['HYPERLINK(IF(A1,"a","b"))', [null]], ['HYPERLINK(HYPERLINK("in"))', [null, 'in']], ['HYPERLINK({"a","b"},1)', [null]],
  ['HYPERLINK("cut', [null]], ['HYPERLINK(', [null]], ['HYPERLINK()', [null]], ['SUM(1)+HYPERLINK("#S!A1")', ['#S!A1']], ['_HYPERLINK("x")', []],
];
for (const [f, want] of CASES) eq(C(f), want, `hyperlinkCalls ${f}`);
for (const [a, want] of [['https://x', 'web'], ['ftp://x', 'web'], ['mailto:a', 'mail'], ['MAILTO:a', 'mail'], ['C:\\x', 'file'], ['\\\\s\\x', 'file'], ['//h/x', 'file'], ['file:///x', 'file'], ['x.xlsx', 'file'], ['javascript:x', 'other'], [' javascript:x', 'other'], ['tel:1', 'other'], ['', 'missing'], ['[https://example.com/b.xlsx]Annual!F10', 'web'], ['[C:\\x\\b.xlsx]S!A1', 'file'], ['[javascript:x]S', 'other'], ['[]S!A1', 'file']]) eq(X.linkType(a), want, `linkType ${a}`);
// time in step with the formula: HYPERLINK( inside itself many times, a run of quotes, a run of brackets
for (const [name, unit] of [['nested calls', 'HYPERLINK('], ['open texts', '"'], ['quotes', "'"], ['brackets', '['], ['calls', 'HYPERLINK("a"),']]) {
  await linear(ok, { name: `hyperlinkCalls: ${name}`, make: (k) => { const f = unit.repeat(Math.ceil(k / unit.length)); return () => X.hyperlinkCalls(f); }, sizes: [300000, 900000], cap: 20000 }); // (100,000 characters took under 20 ms, too little to compare)
}

// ---------- limits ----------
let r = await read(path.join(dir, 'h09-many.xlsx'), { rowsLeft: 100 });
eq([r.rows.length, r.counts.rows, r.counts.over], [100, 5000, 4900], 'links past the rows kept are counted, not kept');
r = await read(path.join(dir, 'h09-many.xlsx'), { charsLeft: 1000 });
ok(r.rows.length > 0 && r.rows.length < 100 && r.counts.overChars === 5000 - r.rows.length && r.counts.rows === 5000, `links past the characters kept are counted, not kept (${r.rows.length} kept)`);
ok(S.overCharsLine(r).includes(X.LIMITS.chars.toLocaleString('en-US')) && S.overCharsLine(r).includes((5000 - r.rows.length).toLocaleString('en-US')), 'the characters sentence says the count and the limit');
r = await read(path.join(dir, 'h09-many.xlsx'), { limits: { ...X.LIMITS, unpacked: 100000 } });
eq(r.error && r.error.code, 'unpacked', 'parts over the unpacked limit: refused before reading a sheet');
r = await read(path.join(dir, 'h09-many.xlsx'), { limits: { ...X.LIMITS, sheet: 1000 } });
eq(r.error && r.error.code, 'sheet-big', 'a sheet over its limit: refused');
r = await read(path.join(dir, 'h09-many.xlsx'), { limits: { ...X.LIMITS, rels: 1000 } });
eq(r.error && r.error.code, 'rels-big', 'a sheet’s relationships over their limit: refused');
{ // a drawing over the limit of a part read whole (the parts of the workbook itself are smaller than it)
  const p = fflate.unzipSync(new Uint8Array(fs.readFileSync(path.join(dir, 'h06-shapes.xlsx'))));
  const dsize = p['xl/drawings/drawing1.xml'].length, other = Object.entries(p).filter(([k]) => k !== 'xl/drawings/drawing1.xml' && !k.startsWith('xl/worksheets/sheet')).map(([, v]) => v.length);
  ok(Math.max(...other) < dsize, 'the drawing is the largest part read whole');
  r = await read(path.join(dir, 'h06-shapes.xlsx'), { limits: { ...X.LIMITS, part: dsize - 1 } });
  eq(r.error && r.error.code, 'part-big', 'a drawing over the part limit: refused');
}
r = await read(path.join(dir, 'h05-merged.xlsx'), { limits: { ...X.LIMITS, merges: 1 } });
eq(r.error && r.error.code, 'merges', 'merged ranges over the limit: refused');
r = await read(path.join(dir, 'h01-web.xlsx'), { limits: { ...X.LIMITS, text: 5 } });
ok(r.counts.cut > 0 && r.rows.every((x) => x.address.length <= 5 && x.text.length <= 5) && r.rows.some((x) => x.flags.includes('cut')), 'values past the text limit: cut, counted, marked');
{ // the shared reader's limits at their own value: sheets in the workbook's list, shared strings and their characters
  const SL = (await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/xlsx.js')).href)).LIMITS;
  const base = fflate.unzipSync(new Uint8Array(fs.readFileSync(path.join(dir, 'h01-web.xlsx'))));
  const dec = (k) => new TextDecoder().decode(base[k]), enc = (t) => new TextEncoder().encode(t);
  const wb = dec('xl/workbook.xml').replace('</sheets>', Array.from({ length: SL.sheets - 1 }, (_, k) => `<sheet name="More${k}" sheetId="${k + 3}" r:id="rId1"/>`).join('') + '</sheets>');
  r = await X.readHyperlinks(fflate.zipSync({ ...base, 'xl/workbook.xml': enc(wb) }));
  eq(r.error && [r.error.code, r.error.limit], ['sheets', 4096], `${SL.sheets + 1} sheets in the list: refused, the limit named`);
  const sst = (body) => enc(`<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${body}</sst>`);
  r = await X.readHyperlinks(fflate.zipSync({ ...base, 'xl/sharedStrings.xml': sst('<si><t>x</t></si>'.repeat(SL.strings + 1)) }));
  eq(r.error && [r.error.code, r.error.limit], ['strings', 2097152], `${SL.strings + 1} shared strings: refused`);
  const long = `<si><t>${'a'.repeat(32768)}</t></si>`;
  r = await X.readHyperlinks(fflate.zipSync({ ...base, 'xl/sharedStrings.xml': sst(long.repeat(SL.stringChars / 32768 + 1)) }));
  eq(r.error && [r.error.code, r.error.chars], ['strings', 33554432], `shared strings of more than ${SL.stringChars} characters: refused`);
}
const z = {}; for (let k = 0; k <= X.LIMITS.entries; k++) z[`x/${k}`] = new Uint8Array(0);
r = await X.readHyperlinks(fflate.zipSync(z, { level: 0 }));
eq(r.error && r.error.code, 'entries', `a ZIP of ${X.LIMITS.entries + 1} entries: refused`);
eq((await X.readHyperlinks(new Uint8Array(10), { limits: { ...X.LIMITS, bytes: 5 } })).error.code, 'too-big', 'a file over the size limit');
// a formula over the formula limit: only its start is looked at, and that is counted
{
  const p = fflate.unzipSync(new Uint8Array(fs.readFileSync(path.join(dir, 'h04-formulas.xlsx'))));
  const t = new TextDecoder().decode(p['xl/worksheets/sheet1.xml']).replace('<f>SUM(1,2)</f>', `<f>SUM(${'1,'.repeat(40)}1)+HYPERLINK("https://example.com/late")</f>`);
  p['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(t);
  r = await X.readHyperlinks(fflate.zipSync(p, { level: 1 }), { limits: { ...X.LIMITS, formula: 50 } });
  ok(r.counts.longFormulas >= 1 && !r.rows.some((x) => x.address === 'https://example.com/late'), 'a formula past the formula limit: counted, its later calls not found');
  eq(S.readWhole({ read: r }), false, 'a formula looked at in part: the file is not read whole («none found» is not said)');
}

// ---------- links in batches, as the worker sends them; progress ----------
{
  const made = fs.readdirSync(dir).filter((f) => /\.(xlsx|xlsm|xls|xlsb)$/i.test(f)).sort();
  let same = 0;
  for (const f of made) {
    const once = await read(path.join(dir, f));
    const rowsB = [], sizes = [];
    const inB = await read(path.join(dir, f), { onRows: (rows) => { sizes.push(rows.length); for (const x of rows) rowsB.push(x); } });
    if (once.error || inB.error) { eq(inB.error, once.error, `${f}: the same refusal in batches`); same++; continue; }
    const { rows, ...restOnce } = once, { rows: none, ...restB } = inB;
    eq(none, null, `${f}: in batches the result holds no rows`);
    eq(rowsB, rows, `${f}: the links of the batches = the links read at once`);
    eq(restB, restOnce, `${f}: counts, sheets and parts the same`);
    ok(sizes.every((k) => k <= 1000), `${f}: batches of at most 1,000`);
    same++;
  }
  ok(made.length >= 15 && same === made.length, `batches = at once on ${same} of ${made.length} made-up workbooks`);
  lines.push(`read at once = read in batches on ${same} made-up workbooks`);
  for (const f of ['h09-many.xlsx', 'h04-formulas.xlsx', 'h06-shapes.xlsx']) {
    const prog = [];
    await read(path.join(dir, f), { onProgress: (p) => prog.push(p) });
    ok(prog.length >= 2 && prog.every((p) => p.what === 'part' && p.part <= p.parts && p.done <= p.total), `${f} progress: part i of n and bytes`);
    ok(prog.every((p, i) => i === 0 || p.done >= prog[i - 1].done), `${f} progress: the bytes never go back`);
    eq(prog[prog.length - 1].done, prog[prog.length - 1].total, `${f} progress ends at the total`);
  }
}
// the second reading stops after the last linked row when the rows come in order: a sheet with one link on its first
// row and 30,000 rows after it is read about once and a little, not twice
{
  const p = fflate.unzipSync(new Uint8Array(fs.readFileSync(path.join(dir, 'h11-korean.xlsx'))));
  const t = new TextDecoder().decode(p['xl/worksheets/sheet1.xml']);
  let more = ''; for (let k = 2; k <= 30000; k++) more += `<row r="${k}"><c r="A${k}"><v>${k}</v></c></row>`;
  p['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(t.replace('</row></sheetData>', `</row>${more}</sheetData>`));
  const bytes = fflate.zipSync(p, { level: 1 });
  const prog = [];
  r = await X.readHyperlinks(bytes, { onProgress: (x) => prog.push(x) });
  eq(r.rows.map((x) => x.text), ['안내 문서'], 'one link, its text from the first row');
  const last = prog[prog.length - 1];
  eq(last.done, last.total, 'the bytes not read again are counted as read');
}

// ---------- the saved list, the copied text ----------
const docs = [];
for (const f of ['h01-web.xlsx', 'h04-formulas.xlsx', 'h06-shapes.xlsx', 'h07-none.xlsx']) docs.push({ name: f, read: results[f], rows: results[f].rows });
docs.push({ name: 'r02-protected.xlsx', why: 'protected' });
const csv = await S.csvBlob(docs, { bom: true });
const text = Buffer.from(await csv.blob.arrayBuffer()).toString('utf8');
ok(text.startsWith('\ufeffFile,Sheet,Cell,Text,Address,Place in workbook,Type,From,Tooltip,Formula,Notes\r\n'), 'CSV header, with File for several files');
const rowsIn = (s) => s.split('\r\n').filter(Boolean).length - 1;
const expectRows = docs.reduce((a, d) => a + (d.read && d.rows.length ? d.rows.length : 1), 0);
eq(rowsIn(text), expectRows, 'CSV: a row per link, per file not read, per file without a link');
ok(text.includes('h07-none.xlsx,,,,,,,,,,"' + S.NONE_HERE + '"\r\n'), 'a file read to the end without a link has its row');
ok(text.includes('h01-web.xlsx,Links,B1,Click,javascript:alert(1),,Other,Cell link'), 'a javascript: address is a row of type Other, as text');
ok(text.includes('the address is worked out when the workbook calculates; this page does not calculate it'), 'a worked-out address is said in its row');
ok(text.includes('shape “Button 1”'), 'a shape’s name is in its row');
ok(/r02-protected\.xlsx,,,,,,,,,,"?Not read: protected/.test(text), 'a file not read has its row');
const tsv = await S.tsvText(docs);
eq(tsv.text.split('\r\n').filter(Boolean).length, 1 + expectRows, 'copied text: a header and a row per link, per file not read and per file without a link');
ok(tsv.text.split('\r\n')[0] === S.linkRows(docs).header.join('\t'), 'copied text: the same columns as the CSV');
eq((await S.tsvText(docs, { max: 100 })).text, null, 'copied text over its limit: none, so the page says to save');
// a tab, a line end and a quote in a value are put in quotes in the copied text
{
  const odd = [{ name: 'a.xlsx', read: { counts: X.newCounts() }, rows: [{ sheet: 'S', cell: 'A1', text: 'a\tb', address: 'x"y', location: 'l\nm', type: 'web', from: 'link', tooltip: '', formula: '', name: '', flags: [] }] }];
  odd[0].read.counts.rows = 1;
  const line = (await S.tsvText(odd)).text.split('\r\n')[1];
  eq(line, 'S\tA1\t"a\tb"\t"x""y"\t"l\nm"\tWeb\tCell link\t\t\t', 'copied text: quoted cells');
}
const blob = await S.xlsxBlob(docs, { fflate });
const parts = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
const sheet1 = new TextDecoder().decode(parts['xl/worksheets/sheet1.xml']);
const cells = sheet1.match(/<c [^>]*>/g);
ok(cells.length > 50 && cells.every((c) => / t="inlineStr" s="[12]"/.test(c)), '.xlsx: every cell is a text cell');
ok(!/<f>|<hyperlink/.test(sheet1) && !Object.keys(parts).some((k) => /_rels\/sheet/.test(k)), '.xlsx: no formula, no hyperlink, no sheet relationships');
ok(sheet1.includes('<t>javascript:alert(1)</t>') && sheet1.includes('<t>HYPERLINK("https://example.com/a","Site A")</t>'), '.xlsx: the javascript: address and a formula as text');
eq(Object.keys(parts).filter((k) => k.startsWith('xl/worksheets/')).length, 2, '.xlsx: Links and Notes');
const notesXml = new TextDecoder().decode(parts['xl/worksheets/sheet2.xml']);
ok(notesXml.includes('Not looked at:') && notesXml.includes('HYPERLINK formulas whose address is worked out by the formula'), 'Notes sheet: what is not read, and the reader’s notes');
ok(!notesXml.includes(S.NOT_WHOLE), 'Notes sheet: files read whole are not said to be read in part');
{
  const cut = { name: 'h01-web.xlsx', stopped: true, rows: results['h01-web.xlsx'].rows.slice(0, 2), read: { counts: { ...X.newCounts(), rows: 2 }, partial: true } };
  const c = Buffer.from(await (await S.csvBlob([cut], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(/Stopped — partial: the links above were found before Stop\.\r\n$/.test(c), 'stopped: the CSV ends with the stop line');
  ok(S.notesRows([cut]).map((x) => x[0]).includes(S.NOT_WHOLE), 'stopped: the Notes sheet says the file was not read to the end');
}

// ---------- characters that turn text around or are not seen ----------
{
  // the marks are the site's: src/zip-names.js shownName, then src/pdf-sig.js INVISIBLE for what shownName leaves
  const { shownName } = await import(pathToFileURL(path.join(ROOT, 'src/zip-names.js')).href);
  const { INVISIBLE } = await import(pathToFileURL(path.join(ROOT, 'src/pdf-sig.js')).href);
  const site = (c) => { const a = shownName(c); return a !== c ? a : c.replace(new RegExp(INVISIBLE.source, 'g'), (x) => `[U+${x.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`); };
  let bad = [];
  for (let k = 0; k < 0x10000; k++) {
    if (k >= 0xd800 && k <= 0xdfff) continue;
    const c = String.fromCharCode(k);
    if (X.shown(c, 'address') !== site(c)) bad.push(k.toString(16));
    const keep = c === '\t' || c === '\n' || c === '\r';
    if (X.shown(c, 'text') !== (keep ? c : site(c))) bad.push('text ' + k.toString(16));
  }
  eq(bad.slice(0, 10), [], 'shown(): the marks of shownName and INVISIBLE, code point by code point (a tab and a line end kept in a text)');
  eq(X.shown('https://example.com/invoice‮fdp.exe', 'address'), 'https://example.com/invoice[U+202E]fdp.exe', 'shown(): a direction control in an address');
  const r6 = results['h06-shapes.xlsx'], b6 = r6.rows.find((x) => x.cell === 'H6');
  ok(b6.flags.includes('hidden') && b6.address.includes('‮') && b6.text.includes('​'), 'the link keeps its characters, flagged');
  ok(S.noteLines(r6).some((x) => x.key === 'hidden' && /: 1\. /.test(x.text)), 'a note counts the links with such characters');
  ok(S.notesOf(b6).includes('[U+202E]'), 'the Notes column of that row says so');
  const c6 = Buffer.from(await (await S.csvBlob([{ name: 'h06-shapes.xlsx', read: r6, rows: r6.rows }], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(c6.includes('https://example.com/invoice‮fdp.exe'), 'the CSV keeps the address as the file has it');
}
// ---------- read to the end: «no link» only then ----------
{
  const none = (counts) => ({ name: 'x.xlsx', read: { counts: { ...X.newCounts(), ...counts } }, rows: [] });
  ok(S.readWhole(none({})), 'a file read whole');
  for (const k of ['unreadSheets', 'missingParts', 'longFormulas']) {
    ok(!S.readWhole(none({ [k]: 1 })), `${k}: not read to the end`);
    eq(S.linkRows([none({ [k]: 1 })]).rows.map((r) => r[r.length - 1]), [S.NOT_WHOLE], `${k}: its row says so, not «no hyperlink»`);
  }
  ok(!S.readWhole({ ...none({}), stopped: true }) && !S.readWhole({ name: 'x', read: { counts: X.newCounts(), partial: true }, rows: [] }), 'stopped or partial: not read to the end');
}
// ---------- cells a spreadsheet may take as formulas: counted for the sentence ----------
{
  const row = (address) => ({ sheet: 'S', cell: 'A1', text: 't', address, location: '', type: 'other', from: 'link', tooltip: '', formula: '', name: '', flags: [] });
  const doc = { name: 'f.xlsx', read: { counts: { ...X.newCounts(), rows: 4 } }, rows: [row('=cmd|"/c calc"!A1'), row('+1+1'), row('@SUM(1)'), row('https://example.com/')] };
  eq((await S.csvBlob([doc])).formulas, 3, 'CSV: three cells that start like a formula, counted');
  eq((await S.tsvText([doc])).formulas, 3, 'copied text: the same three');
}

// ---------- every count has its sentence ----------
const saidKeys = new Set(S.NOTES.map((x) => x[0]));
for (const k of Object.keys(X.newCounts())) ok(saidKeys.has(k) || ['rows', 'over', 'overChars'].includes(k), `count ${k} is said`);
const all = { counts: Object.fromEntries(Object.keys(X.newCounts()).map((k) => [k, 2])) };
eq(S.noteLines(all).length, S.NOTES.length, 'every note has its sentence');
ok(S.overLine(all) && S.overCharsLine(all) && S.overLine(all) !== S.overCharsLine(all), 'the two counts past what is kept have their own sentences');

fs.rmSync(dir, { recursive: true, force: true });
console.log(lines.join('\n') + `\n${n} checks passed`);
