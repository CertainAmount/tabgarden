// List Conditional Formatting Rules in Excel in Node: the made-up workbooks of
// research/list-conditional-formatting-rules-in-excel/make_samples.py (written part by part with Python's zipfile;
// expected.json is written next to the XML that plants each rule, not read back from the files) are read with
// src/xlsx-cfrules.js readRules as the page's worker does, and every rule (sheet, rule no., source, priority, range,
// type, condition, format, stop, PivotTable, group, group kind, in the words of src/xlsx-cfrules-sheet.js) is compared
// with the answers, then with research/list-conditional-formatting-rules-in-excel/check.py (a second reader in Python,
// written from the format alone), which is first given a wrong list and must report it. The workbooks saved by Excel and
// other programs in fixtures/public-samples/xlsx-conditional-formatting, xlsx-external-links and xlsx-data-validation
// are compared with check.py the same way, and their rules counted against the cfRule elements of their sheets. Then:
// keys that are the same with only the range or the sheet different, rules that read alike and are not one rule, the
// formula as offsets, the refusals, the limits, the rules sent sheet by sheet as the page gets them, the time of
// grouping at two sizes, the saved .xlsx (every cell text), the CSV and the copied text, and that every count of the
// reader has its sentence.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/list-conditional-formatting-rules-in-excel');
// (each folder written out whole: tests/scope.mjs ties a change of a public-samples folder to the tests that name it)
const PUBS = [path.join(ROOT, '..', 'fixtures/public-samples/xlsx-conditional-formatting'), path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links'), path.join(ROOT, '..', 'fixtures/public-samples/xlsx-data-validation')];
const X = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-cfrules.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-cfrules-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cfr-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const read = async (f, o) => X.readRules(new File([await fs.openAsBlob(f)], path.basename(f)), o);
// a rule as check.py and expected.json write it (the group by its number; check.py renames groups in order)
const tuple = (x) => [x.sheet, String(x.n), x.from, x.priority === null ? '' : String(x.priority), x.range, x.type || '', S.conditionOf(x), S.formatOf(x).words, x.stop ? 'Yes' : '', x.pivot ? 'Yes' : '', x.group ? 'G' + x.group.id : '', x.group ? x.group.kind : ''];
const relabel = (rows) => { const m = new Map(); return rows.map((r) => { const c = r.slice(); if (c[10]) { if (!m.has(c[10])) m.set(c[10], 'g' + (m.size + 1)); c[10] = m.get(c[10]); } return c; }); };
const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
const unzip = (f) => fflate.unzipSync(new Uint8Array(fs.readFileSync(f)));
const dec = (b) => new TextDecoder().decode(b), enc = (t) => new TextEncoder().encode(t);

// ---------- the made-up workbooks against the answers and against check.py ----------
const got = {}, results = {};
let rules = 0, refusals = 0;
for (const [name, e] of Object.entries(EXP)) {
  const r = await read(path.join(dir, name));
  if (e.refuse) { eq(r.error && r.error.code, e.refuse, `${name}: refused as ${e.refuse}`); refusals++; continue; }
  ok(!r.error, `${name}: read (${JSON.stringify(r.error)})`);
  eq(relabel(r.rows.map(tuple)), relabel(e.rules), `${name}: every rule as written down, in order`);
  for (const [k, v] of Object.entries(e.counts || {})) eq(r.counts[k], v, `${name}: count ${k}`);
  got[name] = r.rows.map(tuple); results[name] = r; rules += r.rows.length;
}
fs.writeFileSync(path.join(dir, 'got.json'), JSON.stringify(got));
let j = judge(dir, ['--got', path.join(dir, 'got.json')]);
eq(j.status, 0, 'check.py agrees with the answers and with this reader:\n' + j.stdout + j.stderr);
lines.push(`made-up: ${Object.keys(results).length} workbooks, ${rules} rules as written down and as check.py reads them; ${refusals} refused as expected`);

// the judge sees a wrong list: a rule left out, a format changed, a group left out, a priority changed, two groups as one
{
  const bad = JSON.parse(JSON.stringify(got));
  bad['c02-formats.xlsx'].pop();
  bad['c02-formats.xlsx'][0][7] = 'Fill theme color 4';
  bad['c05-many.xlsx'][7][10] = ''; bad['c05-many.xlsx'][7][11] = '';
  bad['c04-order.xlsx'][0][3] = '2';
  const c1 = bad['c01-all.xlsx'], gS = c1.find((r) => r[4] === 'S2:S10')[10];
  for (const r of c1) if (r[4] === 'R2:R10' || r[4] === 'R11:R20' || r[4] === 'R21:R30') r[10] = gS;
  fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(bad));
  j = judge(dir, ['--got', path.join(dir, 'bad.json')]);
  eq(j.status, 1, 'check.py reports a wrong list');
  for (const s of ['c02-formats.xlsx page rows count', 'c02-formats.xlsx page rows 0', 'c05-many.xlsx page rows 7', 'c04-order.xlsx page rows 0', 'c01-all.xlsx page rows']) ok(j.stdout.includes(s), `check.py names: ${s}\n${j.stdout}`);
}

// ---------- workbooks saved by Excel and other programs ----------
{
  let books = 0, found = 0, elements = 0, withRules = 0;
  for (const PUB of PUBS) {
    const pub = {};
    for (const f of fs.readdirSync(PUB).filter((x) => /\.xls[xm]$/.test(x)).sort()) {
      const r = await read(path.join(PUB, f));
      ok(!r.error, `${path.basename(PUB)}/${f}: read (${JSON.stringify(r.error)})`);
      pub[f] = r.rows.map(tuple);
      // a third count: the cfRule elements of the main list and the x14 ones with a priority, by a plain search
      const p = unzip(path.join(PUB, f));
      const els = Object.entries(p).filter(([k]) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).reduce((a, [, v]) => a + (dec(v).match(/<cfRule[\s>/]|<x14:cfRule [^>]*priority=/g) || []).length, 0);
      eq(r.rows.length, els, `${path.basename(PUB)}/${f}: a rule per cfRule element (x14 ones with a priority)`);
      books++; found += r.rows.length; elements += els; if (r.rows.length) withRules++;
    }
    fs.writeFileSync(path.join(dir, 'pub.json'), JSON.stringify(pub));
    j = judge(PUB, ['--got', path.join(dir, 'pub.json')]);
    eq(j.status, 0, `check.py agrees on ${path.basename(PUB)}:\n` + j.stdout + j.stderr);
  }
  eq([found, withRules], [66, 3], 'public samples: 66 rules (42 + 21 + 3) in 3 workbooks');
  lines.push(`saved by Excel and other programs: ${books} workbooks, ${found} rules (${elements} cfRule elements), the same in check.py`);
  const ns = await read(path.join(PUBS[1], 'NewStyleConditionalFormattings.xlsx'));
  eq([ns.counts.x14, ns.counts.x14Ext, ns.counts.x14Ignored], [2, 1, 0], 'NewStyle: two x14 rules of their own, one data bar with x14 settings counted once');
  ok(ns.rows.some((x) => x.flags.some((f) => f[0] === 'x14ext')), 'the data bar with x14 settings says so');
  const poi = await read(path.join(PUBS[0], 'poi-ConditionalFormattingSamples.xlsx'));
  eq(poi.counts.groups, 0, 'POI samples: the icon sets of the same settings over other cells are not one rule (worked out over their own range)');
  ok(poi.rows.filter((x) => x.type === 'iconSet').some((x) => x.flags.some((f) => f[0] === 'alike' && f[2] === 'own-range')), 'and they are said to read alike, with why');
}

// ---------- the same key with only the range, or the sheet, different; rules that read alike ----------
{
  const r = results['c01-all.xlsx'], at = (sheet, range) => r.rows.find((x) => x.sheet === sheet && x.range === range);
  ok(at('Data', 'R2:R10').group && !at('Ops', 'R2:R10').group, 'the same rule on R2:R10 of two sheets: one rule only with the pieces of its own sheet');
  const alike = (x) => (x.flags.find((f) => f[0] === 'alike') || [])[2];
  eq([alike(at('Data', 'T2:T10')), alike(at('Data', 'T11:T20'))], ['moves', 'moves'], '$T2 on T2:T10 and on T11:T20: the same text, other cells, said why');
  eq([alike(at('Data', 'N2:N30')), alike(at('Data', 'F31:F40'))], ['own-range', 'own-range'], 'an icon set and a top 10 over other cells: worked out over their own range');
  eq([alike(at('Data', 'AC2:AC10')), alike(at('Data', 'AD2:AD5 AF2:AF5'))], ['text-ref', undefined], 'INDIRECT: not compared, said; two multi-area rules with other formulas do not read alike');
  eq(at('Data', 'AD2:AD5 AF2:AF5').why, 'areas', 'several areas and a relative reference: not compared');
  eq(at('Data', 'AG2:AG5 AH2:AH5').group && at('Data', 'AG2:AG5 AH2:AH5').group.kind, 'split', 'several areas with absolute references only: one rule in pieces');
  eq([at('Data', 'U2:U10').group.kind, at('Data', 'U2:U10').group.of], ['duplicate', 2], 'the same rule over the same cells twice: copies');
  ok(at('Data', 'W2:W10').group && at('Data', 'W2:W10').group.id === at('Data', 'W11:W20').group.id, 'the same format written in another order under another number: one rule');
  ok(!at('Data', 'V2:V10').group, 'another format: two rules');
  eq(at('Data', 'AA2:AA9').why, 'pivot', 'a PivotTable rule: not compared');
  const s = results['c06-names.xlsx'], on = (range) => s.rows.find((x) => x.range === range);
  eq([on('A2:A10').why, on('B2:B10').why], ['name-rel', 'table'], 'a name with no $ and a table reference: not compared');
  ok(on('C2:C10').group && on('C2:C10').group.id === on('D2:D10').group.id && !on('G2:G10').group, 'COUNTIF(C:C,C2) and COUNTIF(D:D,D2) one rule; COUNTIF(C:C,G2) on G another');
  eq(on('J5:J20').group.kind, 'mixed', 'two copies and a piece: pieces and copies');
  ok(on('H2:H10').flags.some((f) => f[0] === 'text-formula' && f[1] === 'ab'), 'a text rule whose formula does not hold its text is said');
  const o = results['c04-order.xlsx'].rows;
  eq(o.map((x) => x.range.slice(0, 1)), ['B', 'C', 'D', 'A', 'F', 'G', 'H', 'I', 'J', 'K', 'E'], 'by priority, the same priority in file order, no priority last');
  // x14 ids written with and without braces, in capitals and small letters, pair
  ok(results['c03-x14.xlsx'].rows.find((x) => x.range === 'B1:B9').flags.some((f) => f[0] === 'x14ext'), 'an x14 id in small letters without braces pairs with the main rule');
  // two data bars apart in their x14 settings only: two rules; the same there: copies (2026-12-18 judge, X1.xlsx)
  const bars = (sq) => results['c03-x14.xlsx'].rows.filter((x) => x.range === sq);
  ok(bars('E1:E9').length === 2 && bars('E1:E9').every((x) => !x.group && x.flags.some((f) => f[0] === 'x14ext')), 'data bars apart in their x14 settings: not one rule');
  ok(bars('F1:F9').length === 2 && bars('F1:F9').every((x) => x.group && x.group.kind === 'duplicate'), 'data bars the same in their x14 settings too: copies');
  // names of names, followed to the end (2026-12-18 judge, N.xlsx)
  eq(['L2:L10', 'N2:N10', 'O2:O10'].map((r) => on(r).why), ['name-rel', 'name-unsure', 'name-unsure'], 'a name of a relative name: moves; a loop of names and a name of a table reference: not followed to the end');
  ok(on('M2:M10').group && on('M2:M10').group.id === on('M11:M20').group.id, 'a name of an absolute name: one rule');
  ok(/could not be followed to their end/.test(S.notesOf(on('N11:N20'))), 'the look-alike behind a loop of names says why');
  // a name after a sheet's name, and a workbook name's definition naming a name a sheet also has (2026-12-18, r1.xlsx)
  eq(['P2:P10', 'Q2:Q10', 'R2:R10'].map((r) => on(r).why), ['name-rel', 'name-unsure', 'name-unsure'], "Data!Qn: Data's own Qn (relative); Names!Abs: Names has no Abs of its own; GQ = LQ+1 with LQ the workbook's and Data's: not followed");
}

// ---------- a formula as offsets ----------
{
  const k = (f, r = 0, c = 0, rel) => X.formulaKey(f, r, c, rel);
  eq(k('$R2="x"', 1, 17).text, k('$R11="x"', 10, 17).text, '$R2 from R2 and $R11 from R11: the same');
  ok(k('$T2="x"', 1, 19).text !== k('$T2="x"', 10, 19).text, '$T2 from T2 and from T11: not the same');
  eq(k('"A1"&A1', 0, 0).text, '"A1"&R[0]C[0]', 'text in quotes is kept');
  eq(k("'A1'!B2+Sheet1!$C$3", 0, 0).text, "'A1'!R[1]C[1]+Sheet1!R3C3", 'a quoted sheet name is kept, a sheet name before ! is not a reference');
  eq(k('LOG10(A1)+SUM(A:B)+ROWS(2:3)', 0, 0).text, 'LOG10(R[0]C[0])+SUM(C[0]:C[1])+ROWS(R[1]:R[2])', 'a function name, whole columns, whole rows');
  eq([k('A1#').why, k('T[@a]').why, k('INDIRECT("A1")').why, k('offset (A1,1,1)').why], ['hash', 'table', 'text-ref', 'text-ref'], '# [ @ INDIRECT OFFSET: not compared');
  eq(k('Limit>0', 0, 0, (w) => w === 'Limit').why, 'name-rel', 'a name with a relative range: not compared');
  eq([k('$A$1').rel, k('A$1').rel, k('ROW()').rel], [false, true, false], 'what is relative');
  eq(k('1.5E3+A1.B').text, '1.5E3+A1.B', 'a number and a word with a dot are not references');
}

// ---------- refusals ----------
{
  const SL = (await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/xlsx.js')).href)).LIMITS;
  const book = unzip(path.join(dir, 'c01-all.xlsx'));
  eq((await X.readRules(new Uint8Array(0))).error.code, 'empty', 'an empty file');
  eq((await X.readRules(new Uint8Array(10), { limits: { ...X.LIMITS, bytes: 5 } })).error.code, 'too-big', 'a file over the size limit');
  eq((await X.readRules(enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">'))).error.code, 'xml2003', 'an XML Spreadsheet 2003 file');
  eq((await X.readRules(enc('<html><table>'))).error.code, 'html', 'a web page');
  eq((await X.readRules(fflate.zipSync({ 'word/document.xml': enc('<w/>'), '[Content_Types].xml': enc('<Types/>') }))).error.code, 'docx', 'a Word document');
  const z = {}; for (let i = 0; i <= X.LIMITS.entries; i++) z[`x/${i}`] = new Uint8Array(0);
  eq((await X.readRules(fflate.zipSync(z, { level: 0 }))).error.code, 'entries', `a ZIP of ${X.LIMITS.entries + 1} entries`);
  let r = await X.readRules(fflate.zipSync(book), { limits: { ...X.LIMITS, unpacked: 1000 } });
  eq(r.error && r.error.code, 'unpacked', 'parts over the unpacked limit: refused before reading a sheet');
  r = await X.readRules(fflate.zipSync(book), { limits: { ...X.LIMITS, sheet: 1000 } });
  eq(r.error && r.error.code, 'sheet-big', 'a sheet over its limit');
  r = await X.readRules(fflate.zipSync(book), { limits: { ...X.LIMITS, part: 500 } });
  eq(r.error && r.error.code, 'part-big', 'a part read whole over its limit');
  const wb = dec(book['xl/workbook.xml']).replace('</sheets>', Array.from({ length: SL.sheets }, (_, i) => `<sheet name="More${i}" sheetId="${i + 9}" r:id="rId1"/>`).join('') + '</sheets>');
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/workbook.xml': enc(wb) }));
  eq(r.error && [r.error.code, r.error.limit], ['sheets', 4096], `${SL.sheets + 1} sheets in the list: refused, the limit named`);
  const sq = Array.from({ length: 14000 }, (_, i) => `A${i * 2 + 1}`).join(' ');
  const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><conditionalFormatting sqref="${sq}"><cfRule type="expression" dxfId="0" priority="1"><formula>A1&gt;0</formula></cfRule></conditionalFormatting></worksheet>`;
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/worksheets/sheet1.xml': enc(xml) }));
  // (a fragmented rule's sqref past the shared reader's 64 KiB tag: read, not refused; its range cut at the characters
  // kept, the areas listed counted, the rule not compared)
  ok(!r.error && r.rows.filter((x) => x.ranges === 14000).length === 1 && r.rows.length > 1, 'a rule over 14,000 ranges: read, not refused, and the other sheets read (' + JSON.stringify(r.error) + ')');
  {
    const x = r.rows.find((y) => y.ranges === 14000), rc = x.flags.find((f) => f[0] === 'range-cut');
    eq([x.ranges, x.range.length <= X.LIMITS.text, x.range.split(' ').length, rc && rc[1], rc && rc[2]], [14000, true, rc && rc[1], x.range.split(' ').length, 14000], 'its areas: all counted, those listed counted');
    ok(x.why === 'cut' && !x.group && r.counts.cut === 1, 'its range cut: not compared, counted');
    ok(/^its range holds 14,000 areas, longer than the 32,767 characters kept of a range: the first [\d,]+ are listed$/.test(S.notesOf(x)), 'and said: ' + S.notesOf(x));
    eq(x.range.split(' '), sq.split(' ').slice(0, x.range.split(' ').length), 'the areas listed are the first of the file, none cut inside');
  }
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/worksheets/sheet1.xml': enc(xml) }), { limits: { ...X.LIMITS, tag: 1000 } });
  eq(r.error, { code: 'tag', limit: 1000 }, 'a tag of a sheet over the sheet tag limit: refused as a long tag with that limit');
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/workbook.xml': enc(dec(book['xl/workbook.xml']).replace('<sheets>', `<sheets x="${'y'.repeat(70000)}">`)) }));
  eq(r.error, { code: 'tag', limit: 65536 }, 'a tag of the workbook part over the shared reader\'s limit: refused with that limit');
  const deep = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/>${'<extLst>'.repeat(300)}${'</extLst>'.repeat(300)}</worksheet>`;
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/worksheets/sheet1.xml': enc(deep) }));
  eq(r.error, { code: 'deep', limit: 256 }, 'XML nested too deep: its own refusal with the limit, not «damaged»');
  r = await X.readRules(fflate.zipSync({ ...book, 'xl/styles.xml': enc('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><styleSheet/>') }));
  eq(r.error, { code: 'doctype' }, 'a DOCTYPE: its own refusal, not «damaged»');
}

// ---------- limits of what is kept ----------
{
  let r = await read(path.join(dir, 'c05-many.xlsx'), { rowsLeft: 100 });
  eq([r.rows.length, r.counts.over, r.counts.rules], [100, 2901, 3001], 'rules past those kept: counted, not listed');
  eq(r.counts.grouped, 100, 'and only those kept are grouped');
  ok(S.overLine(r).includes('2,901') && S.overLine(r).includes('100,000'), 'the rows sentence says the count and the limit');
  r = await read(path.join(dir, 'c05-many.xlsx'), { charsLeft: 1000 });
  ok(r.counts.overChars > 0 && r.rows.length + r.counts.overChars === 3001, 'rules past the characters kept: counted');
  r = await read(path.join(dir, 'c01-all.xlsx'), { limits: { ...X.LIMITS, text: 5 } });
  ok(r.counts.cut > 0 && r.rows.filter((x) => x.flags.some((f) => f[0] === 'cut')).every((x) => !x.group), 'a cut formula: counted, not grouped');
  r = await read(path.join(dir, 'c02-formats.xlsx'), { limits: { ...X.LIMITS, dxfs: 2 } });
  ok(r.counts.dxfsOver > 0 && r.rows.some((x) => S.formatOf(x).words === S.formatOf({ ...x, fmt: { kind: 'unread' } }).words), 'formats past those read: said, counted');
  r = await read(path.join(dir, 'c01-all.xlsx'), { limits: { ...X.LIMITS, nodes: 2 } });
  {
    const big = r.rows.filter((x) => x.type === 'colorScale' || x.type === 'iconSet');
    ok(big.length >= 2 && big.every((x) => x.why === 'big' && !x.group && x.flags.some((f) => f[0] === 'big')), 'a color scale or icon set past the elements kept: flagged, not compared');
    ok(big.every((x) => /^\(not read: more than [\d,]+ parts\)$/.test(S.formatOf(x).words) && /settings not read/.test(S.conditionOf(x))), 'and its settings said as not read, not as none');
    eq(r.counts.bigParts, r.rows.filter((x) => x.flags.some((f) => f[0] === 'big')).length, 'counted once per rule');
    ok(r.counts.bigParts >= 2 && !r.counts.dxfsOver, 'counted as too many parts, not as formats past those read');
  }
  r = await read(path.join(dir, 'c01-all.xlsx'), { limits: { ...X.LIMITS, overlap: 3 } });
  ok(r.counts.overlapUnchecked >= 1, 'ranges past those compared for shared cells: counted');
}

// ---------- rules sheet by sheet, as the worker sends them; progress ----------
{
  const made = fs.readdirSync(dir).filter((f) => /^[cr]\d\d.*\.(xlsx|xlsm|xls|xlsb|ods)$/i.test(f)).sort();
  let same = 0;
  for (const f of made) {
    const once = await read(path.join(dir, f));
    const rowsB = [], sizes = [];
    const inB = await read(path.join(dir, f), { onRows: (rows) => { sizes.push(rows.length); for (const x of rows) rowsB.push(x); } });
    if (once.error || inB.error) { eq(inB.error, once.error, `${f}: the same refusal in batches`); same++; continue; }
    const { rows, ...restOnce } = once, { rows: none, ...restB } = inB;
    eq(none, null, `${f}: in batches the result holds no rows`);
    eq(rowsB, rows, `${f}: the rules of the batches = the rules read at once`);
    eq(restB, restOnce, `${f}: counts and parts the same`);
    ok(sizes.every((k) => k <= 1000), `${f}: batches of at most 1,000`);
    same++;
  }
  ok(made.length >= 16 && same === made.length, `batches = at once on ${same} of ${made.length} made-up workbooks`);
  lines.push(`read at once = read in batches on ${same} made-up workbooks`);
  // the first sheet's rules reach the page before the next sheet is read (Stop keeps whole sheets)
  const seen = [];
  let last = null;
  await read(path.join(dir, 'c01-all.xlsx'), { onProgress: (p) => { last = p; }, onRows: (rows) => seen.push({ sheet: rows[0].sheet, done: last.done, total: last.total }) });
  ok(seen.length >= 2 && seen[0].sheet === 'Data' && seen[0].done < seen[0].total, 'the rules of Data are sent before the rest of the file is read');
  for (const f of ['c01-all.xlsx', 'c05-many.xlsx']) {
    const prog = [];
    await read(path.join(dir, f), { onProgress: (p) => prog.push(p) });
    ok(prog.length >= 2 && prog.every((p) => p.what === 'part' && p.part <= p.parts && p.done <= p.total), `${f} progress: part i of n and bytes`);
    ok(prog.every((p, i) => i === 0 || p.done >= prog[i - 1].done), `${f} progress: the bytes never go back`);
    eq(prog[prog.length - 1].done, prog[prog.length - 1].total, `${f} progress ends at the total`);
  }
}

// ---------- grouping and shared cells in time that grows with the rules ----------
{
  const files = new Map();
  const one = (k, spread) => { const key = k + (spread ? 's' : ''); if (!files.has(key)) { const f = path.join(dir, `one-${key}.xlsx`); execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', f, '10', String(k), ...(spread ? ['--spread'] : [])], { stdio: 'ignore' }); files.set(key, f); } return files.get(key); };
  await linear(ok, { name: 'pieces of one rule, grouped', make: (k) => { const p = one(k); return async () => { const x = await read(p); if (x.error || x.counts.grouped !== k) throw new Error('not grouped'); }; }, sizes: [10000, 30000], cap: 60000 });
  const big = await read(one(30000));
  eq([big.counts.groups, big.counts.grouped, big.counts.overlapUnchecked], [1, 30000, 1], '30,000 pieces: one group; past the ranges compared for shared cells, said');
  // rules whose text is the same (2026-12-18 judge: N rules of «cell value > 5», one per cell, took 2.8 s at 20,000 and
  // 17.8 s at 50,000: each rule looked through its whole list for one of another group): pieces over other cells, copies
  // over the same cells, and look-alikes (an icon set of the same settings over other cells: the same text, not one rule)
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const bookOf = (body) => fflate.zipSync({
    '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    '_rels/.rels': enc(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': enc(`<?xml version="1.0"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="B" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': enc(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': enc(`<?xml version="1.0"?><styleSheet xmlns="${NS}"><dxfs count="1"><dxf><font><b/></font></dxf></dxfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': enc(`<?xml version="1.0"?><worksheet xmlns="${NS}"><sheetData/>${body}</worksheet>`),
  });
  const FORMS = {
    'the same text over other cells (pieces)': [(i) => `<conditionalFormatting sqref="A${i}"><cfRule type="cellIs" dxfId="0" priority="${i}" operator="greaterThan"><formula>5</formula></cfRule></conditionalFormatting>`, (x, k) => x.counts.grouped === k && x.counts.groups === 1],
    'the same text over the same cells (copies)': [(i) => `<conditionalFormatting sqref="A1:A5"><cfRule type="cellIs" dxfId="0" priority="${i}" operator="greaterThan"><formula>5</formula></cfRule></conditionalFormatting>`, (x, k) => x.counts.grouped === k && x.counts.groups === 1],
    'the same text, not one rule (icon sets over other cells)': [(i) => `<conditionalFormatting sqref="B${i}:C${i}"><cfRule type="iconSet" priority="${i}"><iconSet><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet></cfRule></conditionalFormatting>`, (x, k) => x.counts.grouped === 0 && x.rows.filter((r) => r.flags.some((f) => f[0] === 'alike')).length === k],
  };
  for (const [name, [rule, holds]] of Object.entries(FORMS)) {
    await linear(ok, { name, make: (k) => { const b = bookOf(Array.from({ length: k }, (_, i) => rule(i + 1)).join('')); return async () => { const x = await X.readRules(b); if (x.error || !holds(x, k)) throw new Error(name + ': ' + JSON.stringify(x.error || x.counts)); }; }, sizes: [10000, 30000], cap: 60000 });
  }
  // one x14 id on N data bars of the main list and on M settings with no priority (2026-12-18 judge, x3-*.xlsx: each
  // bar got each setting, N x M; 4,000 of each over 100 s): the settings gathered once per id
  const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main', XM = 'http://schemas.microsoft.com/office/excel/2006/main', G = '{11111111-0000-4000-8000-000000000001}';
  const nm = (k) => Array.from({ length: k }, (_, i) => `<conditionalFormatting sqref="A${i + 1}"><cfRule type="dataBar" priority="${i + 1}"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}" xmlns:x14="${X14}"><x14:id>${G}</x14:id></ext></extLst></cfRule></conditionalFormatting>`).join('')
    + `<extLst><ext uri="{78C0D931-6437-407D-A8EE-F0AAD7539E65}" xmlns:x14="${X14}"><x14:conditionalFormattings>` + Array.from({ length: k }, (_, i) => `<x14:conditionalFormatting xmlns:xm="${XM}"><x14:cfRule type="dataBar" id="${G}"><x14:dataBar minLength="${i}"><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/></x14:dataBar></x14:cfRule><xm:sqref>A${i + 1}</xm:sqref></x14:conditionalFormatting>`).join('') + '</x14:conditionalFormattings></ext></extLst>';
  // one name used on every sheet, its definition long (2026-12-18 judge: 40 sheets x a long definition, 9.7 s): the
  // name followed once for the workbook, not once per sheet (k sheets and a definition of 200 k characters)
  const sheetsBook = (k) => {
    const def = Array.from({ length: k * 20 }, (_, i) => `$A$${i + 1}`).join('+').padEnd(k * 200, ' ');
    return fflate.zipSync({
      '[Content_Types].xml': enc('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
      '_rels/.rels': enc(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
      'xl/workbook.xml': enc(`<?xml version="1.0"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets>${Array.from({ length: k }, (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames><definedName name="Big">${def}</definedName></definedNames></workbook>`),
      'xl/_rels/workbook.xml.rels': enc(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: k }, (_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/s${i}.xml"/>`).join('')}<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/></Relationships>`),
      'xl/styles.xml': enc(`<?xml version="1.0"?><styleSheet xmlns="${NS}"><dxfs count="1"><dxf><font><b/></font></dxf></dxfs></styleSheet>`),
      ...Object.fromEntries(Array.from({ length: k }, (_, i) => [`xl/worksheets/s${i}.xml`, enc(`<?xml version="1.0"?><worksheet xmlns="${NS}"><sheetData/><conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="0" priority="1"><formula>A1&gt;Big</formula></cfRule></conditionalFormatting><conditionalFormatting sqref="A2"><cfRule type="expression" dxfId="0" priority="2"><formula>A2&gt;Big</formula></cfRule></conditionalFormatting></worksheet>`)])),
    });
  };
  await linear(ok, { name: 'one long name on every sheet', make: (k) => { const b = sheetsBook(k); return async () => { const x = await X.readRules(b); if (x.error || x.counts.groups !== k) throw new Error('names: ' + JSON.stringify(x.error || x.counts)); }; }, sizes: [200, 600], cap: 60000 });
  await linear(ok, { name: 'one x14 id on N data bars and N settings', make: (k) => { const b = bookOf(nm(k)); return async () => { const x = await X.readRules(b); if (x.error || x.counts.x14Ext !== k || x.counts.rules !== k) throw new Error('x14: ' + JSON.stringify(x.error || x.counts)); }; }, sizes: [1000, 3000], cap: 60000 });
}

// ---------- the measured numbers on the page: the largest of the three forms at each size, from measure.csv ----------
{
  const [head, ...recs] = fs.readFileSync(path.join(RES, 'measure.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  const c = (r, k) => r[head.indexOf(k)];
  const of = (n) => recs.filter((r) => c(r, 'values') === '10' && c(r, 'rules') === String(n) && ['pieces', 'same', 'copies'].includes(c(r, 'input')));
  for (const n of [10000, 30000, 100000]) eq(new Set(of(n).map((r) => c(r, 'input'))).size, 3, `measure.csv: the three forms at ${n}`);
  const most = (n, k) => Math.max(...of(n).map((r) => Number(c(r, k))));
  const s2 = (v) => v.toFixed(2);
  const md = fs.readFileSync(path.join(ROOT, 'content/en/list-conditional-formatting-rules-in-excel.md'), 'utf8').replace(/\s+/g, ' ');
  const m = /The slowest of the three took ([\d.]+) s of CPU time for 10,000 rules, ([\d.]+) s for 30,000 and ([\d.]+) s for 100,000, and the largest peak memory at 100,000 was ([\d,]+) MiB\./.exec(md);
  ok(m, 'the page states the slowest form at each size');
  eq(m.slice(1), [s2(most(10000, 'cpu_s')), s2(most(30000, 'cpu_s')), s2(most(100000, 'cpu_s')), most(100000, 'peak_rss_mib').toLocaleString('en-US')], 'the page: the largest time at each size and the largest memory at 100,000, as in measure.csv');
  const big = recs.find((r) => c(r, 'input') === 'pieces' && c(r, 'values') === '300000');
  ok(md.includes(`300,000 rows of values with ${Number(c(big, 'rules')).toLocaleString('en-US')} rules (a ${c(big, 'file_mb')} MB file) took ${s2(Number(c(big, 'cpu_s')))} s`), 'the page: the sheet of 300,000 rows, as in measure.csv');
}

// ---------- the saved list, the copied text ----------
{
  const docs = [];
  for (const f of ['c01-all.xlsx', 'c02-formats.xlsx', 'c06-names.xlsx', 'c08-none.xlsx']) docs.push({ name: f, read: results[f], rows: results[f].rows });
  docs.push({ name: 'r02-protected.xlsx', why: 'protected' });
  const csv = await S.csvBlob(docs, { bom: true });
  const text = Buffer.from(await csv.blob.arrayBuffer()).toString('utf8');
  ok(text.startsWith('﻿File,' + S.HEAD.join(',') + '\r\n'), 'CSV header, with File for several files');
  const recs = S.ruleRows(docs).rows;
  eq(recs.length, docs.reduce((a, d) => a + (d.read && d.rows.length ? d.rows.length : 1), 0), 'CSV: a row per rule, per file not read, per file without a rule');
  ok(recs.some((r) => r[0] === 'c08-none.xlsx' && r[r.length - 1] === S.NONE_HERE), 'a file read to the end without a rule has its row');
  ok(recs.some((r) => r[0] === 'r02-protected.xlsx' && r[r.length - 1] === 'Not read: protected'), 'a file not read has its row');
  const h = (k) => S.HEAD.indexOf(k) + 1;
  const frag = recs.find((r) => r[0] === 'c01-all.xlsx' && r[h('Applies to')] === 'R11:R20');
  eq([frag[h('Condition')], frag[h('Format')], frag[h('Font color')], frag[h('Group kind')], frag[h('Rules in group')], frag[h('Formula 1')]], ['Formula: =$R11="x"', 'Bold, font color #9C0006', '#9C0006', 'pieces', '3', '$R11="x"'], 'a piece of one rule, its columns');
  const theme = recs.find((r) => r[0] === 'c02-formats.xlsx' && r[h('Applies to')] === 'A1');
  eq([theme[h('Fill')], theme[h('Font color')]], ['theme color 4 lighter 40%', 'theme color 1'], 'theme colors named in the Fill and Font color columns');
  eq(csv.formulas, 0, 'CSV: no cell of these starts like a formula (a condition’s = comes after its words)');
  const odd = { ...results['c01-all.xlsx'].rows[0], f: ['+A1'] };
  eq((await S.csvBlob([{ name: 'a.xlsx', read: results['c01-all.xlsx'], rows: [odd] }])).formulas, 1, 'CSV: a formula 1 that starts with + is counted');
  const tsv = await S.tsvText(docs);
  eq(tsv.text.split('\r\n').filter(Boolean).length, 1 + recs.length, 'copied text: a header and the same rows');
  eq((await S.tsvText(docs, { max: 100 })).text, null, 'copied text over its limit: none, so the page says to save');
  const blob = await S.xlsxBlob(docs, { fflate });
  const parts = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
  eq(Object.keys(parts).filter((k) => k.startsWith('xl/worksheets/')).length, 3, '.xlsx: Rules, Groups and Notes');
  const s1 = dec(parts['xl/worksheets/sheet1.xml']), s2 = dec(parts['xl/worksheets/sheet2.xml']), s3 = dec(parts['xl/worksheets/sheet3.xml']);
  const cells = (s1 + s2).match(/<c [^>]*>/g);
  ok(cells.length > 500 && cells.every((c) => / t="inlineStr" s="[12]"/.test(c)), '.xlsx: every cell is a text cell');
  ok(!/<f>|<hyperlink|<conditionalFormatting/.test(s1 + s2 + s3), '.xlsx: no formula, no link, no rule');
  eq((s2.match(/<row /g) || []).length - 1, S.groupRows(docs).rows.length, '.xlsx: one row per group on the Groups sheet');
  eq(S.groupRows(docs).rows.length, EXP['c01-all.xlsx'].counts.groups + EXP['c06-names.xlsx'].counts.groups, 'the groups of c01 and c06');
  // a cell past what a cell of Excel holds: cut in the .xlsx and counted on its Notes sheet and by cutCells (for the
  // page's sentence); whole in the CSV (2026-12-18 judge)
  {
    const r0 = results['c01-all.xlsx'].rows.find((x) => x.type === 'expression');
    const longRow = { ...r0, f: ['A1=' + '9'.repeat(32767 - 3)], flags: [], group: null };
    const one = [{ name: 'long.xlsx', read: { counts: { ...X.newCounts(), rules: 1 } }, rows: [longRow] }];
    eq(S.cutCells(one), 1, 'one cell past 32,767 characters: the Condition (Formula: = and the formula); Formula 1 fits');
    const info = {};
    const lp = fflate.unzipSync(new Uint8Array(await (await S.xlsxBlob(one, { fflate, info })).arrayBuffer()));
    eq(info.cut, 1, '.xlsx: the count the page says, given by the save itself (counted once)');
    ok(dec(lp['xl/worksheets/sheet3.xml']).includes(S.cutCellsLine(1)) && S.cutCellsLine(1).includes('32,767'), '.xlsx: the Notes sheet says how many cells were cut');
    ok(!dec(lp['xl/worksheets/sheet1.xml']).match(/<t[^>]*>[^<]{32768,}<\/t>/), '.xlsx: no cell past 32,767 characters');
    const lc = Buffer.from(await (await S.csvBlob(one, { bom: false })).blob.arrayBuffer()).toString('utf8');
    ok(lc.includes('Formula: =' + longRow.f[0]), 'CSV: the same cell whole');
    eq(S.cutCells(docs), 0, 'the made-up workbooks: no cell cut');
  }
  ok(s2.includes('<t>R2:R10, R11:R20, R21:R30</t>'), 'Groups sheet: the ranges of the pieces');
  ok(s3.includes('Not looked at:') && s3.includes('Rules not compared with the others'), 'Notes sheet: the reader’s notes and what is not read');
  const cut = { name: 'c01-all.xlsx', stopped: true, rows: results['c01-all.xlsx'].rows.slice(0, 2), read: { counts: { ...X.newCounts(), rules: 2 }, partial: true } };
  const c = Buffer.from(await (await S.csvBlob([cut], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(/Stopped — partial: the rules above were found before Stop\.\r\n$/.test(c), 'stopped: the CSV ends with the stop line');
  ok(S.notesRows([cut]).map((x) => x[0]).includes(S.NOT_WHOLE), 'stopped: the Notes sheet says the file was not read to the end');
  eq(S.groupLine(cut), null, 'stopped with no group: no «none» line');
  eq(S.groupLine({ name: 'x', read: results['c07-macro.xlsm'], rows: results['c07-macro.xlsm'].rows })[1], S.SAY.groupsNone, 'read whole with no group: said');
}

// ---------- characters not seen are marked on the screen; values that are names of Object.prototype ----------
{
  eq(S.shown('a‮b'), 'a[U+202E]b', 'shown(): a direction control as a mark');
  const c1 = unzip(path.join(dir, 'c01-all.xlsx'));
  const W = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];
  const body = W.map((w, i) => `<conditionalFormatting sqref="A${i + 1}"><cfRule type="${w}" operator="${w}" timePeriod="${w}" dxfId="0" priority="${i + 1}"><formula>1</formula></cfRule></conditionalFormatting>`).join('')
    + W.map((w, i) => `<conditionalFormatting sqref="B${i + 1}"><cfRule type="cellIs" operator="${w}" dxfId="0" priority="${i + 9}"><formula>1</formula></cfRule></conditionalFormatting><conditionalFormatting sqref="C${i + 1}"><cfRule type="timePeriod" timePeriod="${w}" dxfId="0" priority="${i + 19}"/></conditionalFormatting>`).join('');
  const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/>${body}</worksheet>`;
  const r = await X.readRules(fflate.zipSync({ ...c1, 'xl/worksheets/sheet1.xml': enc(xml) }));
  const mine = r.rows.filter((x) => x.sheet === 'Data');
  ok(!r.error && mine.length === 12, 'rules of type, operator and period constructor, toString, __proto__ and hasOwnProperty are read');
  const cs = mine.map((x) => S.cellsOf(x));
  ok(cs.every((c) => c.every((v) => typeof v === 'string' && !/function|\[object|native code/.test(v))), 'no cell holds a function’s text or an object:\n' + JSON.stringify(cs));
  eq(mine.slice(0, 4).map((x) => S.conditionOf(x)), W.map((w) => `Unknown rule type “${w}”`), 'the unknown type named');
}

// ---------- every count has its sentence; the sentences for 0, 1, 2, 200, 201 and past the rules kept ----------
{
  const all = { counts: Object.fromEntries(Object.keys(X.newCounts()).map((c) => [c, 1])) };
  eq(S.noteLines(all).length, S.NOTES.length, 'every note has its sentence');
  for (const k of [0, 1, 2, 200, 201, X.LIMITS.rows + 1]) {
    const said = [S.SAY.found(k), S.SAY.more(k), S.SAY.cap(Math.min(200, k), k, false), S.SAY.cap(Math.min(200, k), k, true), k ? S.SAY.groups(k, k) : '',
      S.overLine({ counts: { over: k } }) || '', S.overCharsLine({ counts: { overChars: k } }) || '', ...S.noteLines({ counts: Object.fromEntries(Object.keys(X.newCounts()).map((c) => [c, k])) }).map((x) => x.text)];
    for (const t of said) {
      ok(!/(^|[^\d,.])1 [a-z]+s\b/.test(t) && !/\b(a|one) [a-z]+ are\b/.test(t), `${k}: no plural after 1 nor «are» after one: ${t}`);
      if (k > 0 && t) ok(t.includes(k.toLocaleString('en-US')), `${k}: the count is in the sentence: ${t}`);
    }
  }
}

console.log(lines.join('\n') + `\n${n} checks passed`);
