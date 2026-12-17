// List Data Validation Rules in Excel in Node: the made-up workbooks of
// research/list-data-validation-rules-in-excel/make_samples.py (written part by part with Python's zipfile;
// expected.json is written next to the XML that plants each rule, not read back from the files) are read with
// src/xlsx-validation.js readValidations as the page's worker does, and every rule (sheet, range, type, condition,
// source, items, item count, problem, formula 1, formula 2, in the words of src/xlsx-validation-sheet.js) is compared
// with the answers, then with research/list-data-validation-rules-in-excel/check.py (a second reader in Python, written
// from the format alone), which is first given a wrong list and must report it. The workbooks saved by Excel and other
// programs in fixtures/public-samples/xlsx-data-validation, xlsx-external-links and xlsx-break-links are compared with
// check.py the same way, and their rules counted against the dataValidation elements of their sheets. Then: the keys that
// are the same with only the range different (one range on two sheets, a name of a sheet and of the workbook, two rules
// over one cell, many rules over one large range), the formulas a rule names, the dates of date rules, the guard of >
// inside quoted values and its time, the refusals, the limits, the rules sent in batches as the page gets them, the
// saved .xlsx (every cell text), the CSV and the copied text, and that every count of the reader has its sentence.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/list-data-validation-rules-in-excel');
// (each folder written out whole: tests/scope.mjs ties a change of a public-samples folder to the tests that name it)
const PUBS = [path.join(ROOT, '..', 'fixtures/public-samples/xlsx-data-validation'), path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links'), path.join(ROOT, '..', 'fixtures/public-samples/xlsx-break-links')];
const X = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-validation.js')).href);
const S = await import(pathToFileURL(path.join(ROOT, 'src/xlsx-validation-sheet.js')).href);
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-dv-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const read = async (f, o) => X.readValidations(new File([await fs.openAsBlob(f)], path.basename(f)), o);
const src = (r, x) => (x.src === null ? null : r.sources[x.src]);
// a rule as check.py and expected.json write it
const tuple = (r, x) => { const c = S.cellsOf(x, src(r, x)); return [c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[12], c[13]]; };
const judge = (folder, args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), folder, ...args], { encoding: 'utf8', timeout: 600000 });
const unzip = (f) => fflate.unzipSync(new Uint8Array(fs.readFileSync(f)));
const dec = (b) => new TextDecoder().decode(b), enc = (t) => new TextEncoder().encode(t);

// ---------- the made-up workbooks against the answers and against check.py ----------
const got = {}, results = {};
let rules = 0, refusals = 0, items = 0;
for (const [name, e] of Object.entries(EXP)) {
  const r = await read(path.join(dir, name));
  if (e.refuse) { eq(r.error && r.error.code, e.refuse, `${name}: refused as ${e.refuse}`); refusals++; continue; }
  ok(!r.error, `${name}: read (${JSON.stringify(r.error)})`);
  eq(r.rows.map((x) => tuple(r, x)), e.rules, `${name}: every rule as written down, in order`);
  for (const [k, v] of Object.entries(e.counts || {})) eq(r.counts[k], v, `${name}: count ${k}`);
  got[name] = r.rows.map((x) => tuple(r, x)); results[name] = r; rules += r.rows.length;
  items += r.rows.reduce((a, x) => a + (src(r, x) ? src(r, x).items.length : 0), 0);
}
fs.writeFileSync(path.join(dir, 'got.json'), JSON.stringify(got));
let j = judge(dir, ['--got', path.join(dir, 'got.json')]);
eq(j.status, 0, 'check.py agrees with the answers and with this reader:\n' + j.stdout + j.stderr);
lines.push(`made-up: ${Object.keys(results).length} workbooks, ${rules} rules and ${items} listed items as written down and as check.py reads them; ${refusals} refused as expected`);

// the judge sees a wrong list: a rule left out, an item changed, a problem left out, a count changed, a rule twice
{
  const bad = JSON.parse(JSON.stringify(got));
  bad['v01-types.xlsx'].pop();
  bad['v02-sources.xlsx'][1][5] = bad['v02-sources.xlsx'][1][5].replace('North', 'Nort');
  bad['v03-broken.xlsx'][0][7] = '';
  bad['v06-order.xlsx'][0][6] = '4';
  bad['v07-macro.xlsm'].push(bad['v07-macro.xlsm'][0]);
  fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(bad));
  j = judge(dir, ['--got', path.join(dir, 'bad.json')]);
  eq(j.status, 1, 'check.py reports a wrong list');
  for (const s of ['v01-types.xlsx page rows count', 'v02-sources.xlsx page rows 1', 'v03-broken.xlsx page rows 0', 'v06-order.xlsx page rows 0', 'v07-macro.xlsm page rows count']) ok(j.stdout.includes(s), `check.py names: ${s}\n${j.stdout}`);
}

// ---------- the same key with only the range different ----------
{
  const r = results['v02-sources.xlsx'], at = (sheet, range) => r.rows.find((x) => x.sheet === sheet && x.range === range);
  const items = (x) => src(r, x).items;
  eq([items(at('Form', 'B1')), items(at('Other', 'B1'))], [['f1', 'f2', 'f4'], ['o1']], 'one range without a sheet name on two sheets: each sheet’s own cells');
  eq([items(at('Form', 'B4')), items(at('Other', 'B2'))], [['Small', 'Medium', 'Large'], ['S', 'M']], 'a name of the sheet and of the workbook: the sheet’s own first, the workbook’s elsewhere');
  const j1 = at('Form', 'J1:J5'), j5 = at('Form', 'J5:J9');
  eq([j1.flags, j5.flags], [[['overlap', 'J5:J9']], [['overlap', 'J1:J5']]], 'two rules over one cell: two rows, each marked with the other');
  ok(at('Form', 'B3').src === at('Form', 'B6').src, 'a name and a name of that name: one source, its items read once');
  eq(src(r, at('Form', 'B3')).rules, 2, 'the source counts the rules that use it');
  const v1 = results['v01-types.xlsx'];
  eq(v1.rows.filter((x) => x.flags.some((f) => f[0] === 'overlap')).map((x) => x.range), ['D2', 'D3', 'D4', 'D5', 'F2', 'D2:D5 F2:F5 H10'], 'a rule of three ranges over cells of five other rules: all six marked');
}

// ---------- workbooks saved by Excel and other programs ----------
{
  let books = 0, found = 0, elements = 0, listed = 0;
  for (const PUB of PUBS) {
    const pub = {};
    for (const f of fs.readdirSync(PUB).filter((x) => /\.xls[xm]$/.test(x)).sort()) {
      const r = await read(path.join(PUB, f));
      ok(!r.error, `${path.basename(PUB)}/${f}: read (${JSON.stringify(r.error)})`);
      pub[f] = r.rows.map((x) => tuple(r, x));
      // a third count: the dataValidation elements of the sheets, by a plain search of the parts
      const p = unzip(path.join(PUB, f));
      const els = Object.entries(p).filter(([k]) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).reduce((a, [, v]) => a + (dec(v).match(/<(?:x14:)?dataValidation[\s>/]/g) || []).length, 0);
      eq(r.rows.length, els, `${path.basename(PUB)}/${f}: a rule per dataValidation element`);
      books++; found += r.rows.length; elements += els;
      listed += r.rows.reduce((a, x) => a + (src(r, x) && (src(r, x).kind === 'typed' || src(r, x).done) ? src(r, x).count : 0), 0);
    }
    fs.writeFileSync(path.join(dir, 'pub.json'), JSON.stringify(pub));
    j = judge(PUB, ['--got', path.join(dir, 'pub.json')]);
    eq(j.status, 0, `check.py agrees on ${path.basename(PUB)}:\n` + j.stdout + j.stderr);
  }
  eq([found, listed], [83, 279], `public samples: 83 rules (29 + 52 + 2), 279 items of drop-down lists (of ${books} workbooks)`);
  lines.push(`saved by Excel and other programs: ${books} workbooks, ${found} rules (${elements} dataValidation elements), ${listed} list items, the same in check.py`);
  const t = results, pr = await read(path.join(PUBS[0], 'poi-DataValidationEvaluations.xlsx'));
  const list = pr.rows.find((x) => x.type === 'list');
  eq([list.where, src(pr, list).count], ['ValueTable → Table1[List Values] → Sheet1!F2:F13', 12], 'a list through a name to a table column of a file saved by Excel');
  void t;
}

// ---------- the formulas a rule names ----------
{
  const P = (f) => { const p = X.parseRef(f); return [p.kind, p.book ?? null, p.sheet ?? null, p.kind === 'list' ? p.items : p.kind === 'ref' ? (p.area ? X.areaText(p.area) : null) : p.kind === 'name' ? p.name : p.kind === 'table' ? `${p.table}[${p.column}]` : p.kind === 'formula' && p.ref ? '#REF!' : null]; };
  const CASES = [
    ['"a,b"', ['list', null, null, ['a', 'b']]], ['"a"', ['list', null, null, ['a']]], ['""', ['list', null, null, ['']]], ['"x"",y"', ['list', null, null, ['x"', 'y']]],
    ['$A$1:$A$5', ['ref', null, null, 'A1:A5']], ['=A1', ['ref', null, null, 'A1']], ['Sheet2!$B:$B', ['ref', null, 'Sheet2', 'B:B']], ['\'My \'\'Q\'\' sheet\'!A1:A2', ['ref', null, "My 'Q' sheet", 'A1:A2']],
    ['[1]Codes!$A$1', ['ref', '1', 'Codes', 'A1']], ['[0]S!A1', ['ref', null, 'S', 'A1']], ['#REF!', ['formula', null, null, '#REF!']], ['IF(1,#REF!)', ['formula', null, null, '#REF!']], ['"#REF!"&A1', ['formula', null, null, null]], ['S!#REF!', ['ref', null, 'S', null]], ['3:3', ['ref', null, null, '3:3']],
    ['Colors', ['name', null, null, 'Colors']], ['S!Local', ['name', null, 'S', 'Local']], ['Table1[Fruit]', ['table', null, null, 'Table1[Fruit]']], ['Table1[[#Data],[Fruit]]', ['table', null, null, 'Table1[Fruit]']],
    ['T[[#All],[Fruit]]', ['formula', null, null, null]], ['INDIRECT("A1")', ['formula', null, null, null]], ['OFFSET(A1,0,0,3)', ['formula', null, null, null]], ['A1:B2,C3', ['formula', null, null, null]], ['', ['empty', null, null, null]],
    ['TRUE', ['formula', null, null, null]], ['XFE1', ['name', null, null, 'XFE1']], ['__proto__', ['name', null, null, '__proto__']],
    // a reference over several sheets is a formula, not a sheet named A:B
    ["'A:B'!A1", ['formula', null, null, null]], ['Lists:Data!A1:A3', ['formula', null, null, null]],
  ];
  for (const [f, want] of CASES) eq(P(f), want, `parseRef ${f}`);
  // dates and times of a date or time rule
  for (const [v, kind, d1904, want] of [['1', 'date', false, '1900-01-01'], ['59', 'date', false, '1900-02-28'], ['60', 'date', false, '1900-02-29'], ['61', 'date', false, '1900-03-01'], ['45292', 'date', false, '2024-01-01'],
    ['0', 'date', true, '1904-01-01'], ['43830', 'date', true, '2024-01-01'], ['0.5', 'time', false, '12:00:00'], ['0.75', 'time', false, '18:00:00'], ['1.5', 'time', false, '36:00:00'], ['45292.25', 'date', false, '2024-01-01 06:00:00'], ['-1', 'date', false, null], ['3000000', 'date', false, null]]) {
    eq(X.serialText(v, kind, d1904) || null, want, `serialText ${v} ${kind}${d1904 ? ' 1904' : ''}`);
  }
}

// ---------- > inside quoted values: the guard, and its time ----------
{
  const g = (t, limit = 16) => X.gtGuard(limit)(t);
  eq(g('<a b="x>y">t>u</a>'), '<a b="x&gt;y">t>u</a>', 'a > inside a quoted value is written as &gt;; outside a tag it stays');
  eq(g("<a b='>'/>"), "<a b='&gt;'/>", 'single quotes too');
  eq(g('<!-- " > --><a b=">"/>'), '<!-- " > --><a b="&gt;"/>', 'a quote inside a comment opens nothing');
  eq(g('<![CDATA[ " > ]]><a/>'), '<![CDATA[ " > ]]><a/>', 'nor inside CDATA');
  eq(g('<?x a=">"?><a/>'), '<?x a=">"?><a/>', 'nor inside a processing instruction');
  // the same in pieces cut at every place
  const t = '<r><a b="1>2" c=\'>\'/><!-- "> --><![CDATA[">]]><?p ">"?><d e="&gt;>"/></r>';
  const whole = g(t);
  for (let k = 0; k <= t.length; k++) { const f = X.gtGuard(16); eq(f(t.slice(0, k)) + f(t.slice(k)), whole, `the guard cut at ${k}`); }
  eq(g('<a b="' + '>'.repeat(16) + '"/>').length, 6 + 16 * 4 + 3, '16 > in one tag: read');
  let threw = null; try { g('<a b="' + '>'.repeat(17) + '"/>'); } catch (e) { threw = e; }
  ok(threw && threw.code === 'too-big' && threw.why === 'gts', '17 > in one tag: refused');
  eq(g('<a b="' + '>'.repeat(10) + '"/><a b="' + '>'.repeat(10) + '"/>').split('&gt;').length - 1, 20, 'the count is of one tag: two tags of 10 are read');
  // time in step with the text: many tags with >, long quoted values, long comments
  for (const [name, unit] of [['tags with >', '<a b="x>y"/>'], ['long value', null], ['comments', '<!-- " > -->'], ['text', 'x>y ']]) {
    await linear(ok, { name: `gtGuard: ${name}`, make: (k) => { const s = unit ? unit.repeat(Math.ceil(k / unit.length)) : `<a b="${'v'.repeat(k)}"/>`; return () => X.gtGuard(16)(s); }, sizes: [1000000, 3000000], cap: 20000 });
  }
  // a sheet whose rule has a prompt with > read through the shared XML reader: the text as written
  const r = results['v09-gt.xlsx'];
  eq([r.rows[0].prompt.text], ['a > b >> c'], 'a prompt with > in it, as written');
}

// ---------- refusals ----------
{
  const SL = (await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/xlsx.js')).href)).LIMITS; // the shared reader's limits
  const book = unzip(path.join(dir, 'v01-types.xlsx'));
  eq((await X.readValidations(new Uint8Array(0))).error.code, 'empty', 'an empty file');
  eq((await X.readValidations(new Uint8Array(10), { limits: { ...X.LIMITS, bytes: 5 } })).error.code, 'too-big', 'a file over the size limit');
  eq((await X.readValidations(enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">'))).error.code, 'xml2003', 'an XML Spreadsheet 2003 file');
  eq((await X.readValidations(enc('<html><table>'))).error.code, 'html', 'a web page');
  eq((await X.readValidations(fflate.zipSync({ 'word/document.xml': enc('<w/>'), '[Content_Types].xml': enc('<Types/>') }))).error.code, 'docx', 'a Word document');
  const z = {}; for (let k = 0; k <= X.LIMITS.entries; k++) z[`x/${k}`] = new Uint8Array(0);
  eq((await X.readValidations(fflate.zipSync(z, { level: 0 }))).error.code, 'entries', `a ZIP of ${X.LIMITS.entries + 1} entries`);
  let r = await X.readValidations(fflate.zipSync(book), { limits: { ...X.LIMITS, unpacked: 1000 } });
  eq(r.error && r.error.code, 'unpacked', 'parts over the unpacked limit: refused before reading a sheet');
  r = await X.readValidations(fflate.zipSync(book), { limits: { ...X.LIMITS, sheet: 1000 } });
  eq(r.error && r.error.code, 'sheet-big', 'a sheet over its limit');
  r = await X.readValidations(fflate.zipSync(book), { limits: { ...X.LIMITS, part: 500 } });
  eq(r.error && r.error.code, 'part-big', 'a part read whole over its limit');
  const wb = dec(book['xl/workbook.xml']).replace('</sheets>', Array.from({ length: SL.sheets }, (_, k) => `<sheet name="More${k}" sheetId="${k + 3}" r:id="rId1"/>`).join('') + '</sheets>');
  r = await X.readValidations(fflate.zipSync({ ...book, 'xl/workbook.xml': enc(wb) }));
  eq(r.error && [r.error.code, r.error.limit], ['sheets', 4096], `${SL.sheets + 1} sheets in the list: refused, the limit named`);
  const v2 = unzip(path.join(dir, 'v02-sources.xlsx'));
  const sst = (body) => enc(`<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${body}</sst>`);
  r = await X.readValidations(fflate.zipSync({ ...v2, 'xl/sharedStrings.xml': sst('<si><t>x</t></si>'.repeat(SL.strings + 1)) }));
  eq(r.error && [r.error.code, r.error.limit], ['strings', 2097152], `${SL.strings + 1} shared strings: refused`);
  r = await X.readValidations(fflate.zipSync({ ...v2, 'xl/sharedStrings.xml': sst(`<si><t>${'a'.repeat(32768)}</t></si>`.repeat(SL.stringChars / 32768 + 1)) }));
  eq(r.error && [r.error.code, r.error.chars], ['strings', 33554432], `shared strings of more than ${SL.stringChars} characters: refused`);
  // shared strings are read only when a list takes items from cells: a workbook with typed lists only does not read them
  r = await X.readValidations(fflate.zipSync({ ...book, 'xl/sharedStrings.xml': sst('<si><t>x</t></si>'.repeat(SL.strings + 1)) }));
  ok(!r.error, 'typed lists only: the shared strings are not read, so their limit is not met');
  r = await read(path.join(dir, 'v02-sources.xlsx'), { limits: { ...X.LIMITS, cells: 5 } });
  eq(r.error && r.error.code, 'cells', 'cells with a value where the lists take their items, over the limit: refused');
}

// ---------- limits of what is kept ----------
{
  let r = await read(path.join(dir, 'v05-many.xlsx'), { rowsLeft: 100 });
  eq([r.rows.length, r.counts.rules, r.counts.over], [100, 3001, 2901], 'rules past the rows kept are counted, not kept');
  ok(S.overLine(r).includes('2,901') && S.overLine(r).includes(X.LIMITS.rows.toLocaleString('en-US')), 'the rows sentence says the count and the limit');
  r = await read(path.join(dir, 'v05-many.xlsx'), { charsLeft: 1000 });
  ok(r.rows.length > 0 && r.rows.length < 200 && r.counts.overChars === 3001 - r.rows.length, `rules past the characters kept are counted, not kept (${r.rows.length} kept)`);
  ok(S.overCharsLine(r).includes(X.LIMITS.chars.toLocaleString('en-US')), 'the characters sentence says the limit');
  r = results['v05-many.xlsx'];
  const long = r.rows.find((x) => x.range === 'B1'), s = src(r, long);
  eq([s.items.length, s.count, s.over, r.counts.itemsOver], [1000, 1500, true, 1], 'a list of 1,500 items: 1,000 listed, 1,500 counted');
  ok(S.notesOf(long, s).includes('more than the 1,000 items'), 'the row says the list holds more than are listed');
  r = await read(path.join(dir, 'v05-many.xlsx'), { limits: { ...X.LIMITS, itemChars: 100 } });
  const s2 = src(r, r.rows.find((x) => x.range === 'B1'));
  ok(s2.charsOver && s2.count === 1500 && r.counts.itemChars >= 1 && r.rows.reduce((a, x) => a + (src(r, x) ? src(r, x).items.join('').length : 0), 0) <= 100, 'items past the characters kept for a file: not listed, still counted');
  r = await read(path.join(dir, 'v01-types.xlsx'), { limits: { ...X.LIMITS, text: 5 } });
  ok(r.counts.cut > 0 && r.rows.every((x) => x.f1.length <= 5 && x.prompt.text.length <= 5) && r.rows.some((x) => x.flags.some((f) => f[0] === 'cut')), 'values past the text limit: cut, counted, marked');
  r = await read(path.join(dir, 'v01-types.xlsx'), { limits: { ...X.LIMITS, overlap: 3 } });
  eq([r.counts.overlaps, r.counts.overlapUnchecked], [0, 1], 'a sheet with more ranges than the overlap limit: not compared, said');
  ok(!S.readWhole({ read: r, rows: r.rows }) === false, 'not compared for overlaps: the rules are still all read');
}

// ---------- many rules over one large range ----------
{
  const one = (values, rules) => { const f = path.join(dir, `one-${values}-${rules}.xlsx`); execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', f, String(values), String(rules)], { stdio: 'ignore' }); return f; };
  const f = one(5000, 300);
  const r = await read(f);
  eq(r.rows.length, 300, 'three hundred rules over one column of 5,000 values');
  const last = r.rows[299], first = r.rows[0];
  eq([src(r, first).count, src(r, first).items.length, src(r, first).items[0], src(r, last).count, src(r, last).items[0]], [5000, 1000, 'v1', 4701, 'v300'], 'each rule its own range of the same column: each counted to the end of it');
  // time in step with the rules and the values together (not rules times values)
  const files = new Map();
  await linear(ok, { name: 'rules over one large range', make: (k) => { const key = k; if (!files.has(key)) files.set(key, one(k, Math.round(k / 20))); const p = files.get(key); return async () => { const x = await read(p); if (x.error) throw new Error(x.error.code); }; }, sizes: [20000, 60000], cap: 60000 });
}

// ---------- rules in batches, as the worker sends them; progress ----------
{
  const made = fs.readdirSync(dir).filter((f) => /^[vr]\d\d.*\.(xlsx|xlsm|xls|xlsb|ods)$/i.test(f)).sort();
  let same = 0;
  for (const f of made) {
    const once = await read(path.join(dir, f));
    const rowsB = [], sizes = [];
    const inB = await read(path.join(dir, f), { onRows: (rows) => { sizes.push(rows.length); for (const x of rows) rowsB.push(x); } });
    if (once.error || inB.error) { eq(inB.error, once.error, `${f}: the same refusal in batches`); same++; continue; }
    const { rows, ...restOnce } = once, { rows: none, ...restB } = inB;
    eq(none, null, `${f}: in batches the result holds no rows`);
    eq(rowsB, rows, `${f}: the rules of the batches = the rules read at once`);
    eq(restB, restOnce, `${f}: counts, sources and parts the same`);
    ok(sizes.every((k) => k <= 1000), `${f}: batches of at most 1,000`);
    same++;
  }
  ok(made.length >= 18 && same === made.length, `batches = at once on ${same} of ${made.length} made-up workbooks`);
  lines.push(`read at once = read in batches on ${same} made-up workbooks`);
  for (const f of ['v02-sources.xlsx', 'v05-many.xlsx', 'v06-order.xlsx']) {
    const prog = [];
    await read(path.join(dir, f), { onProgress: (p) => prog.push(p) });
    ok(prog.length >= 2 && prog.every((p) => p.what === 'part' && p.part <= p.parts && p.done <= p.total), `${f} progress: part i of n and bytes`);
    ok(prog.every((p, i) => i === 0 || p.done >= prog[i - 1].done), `${f} progress: the bytes never go back`);
    eq(prog[prog.length - 1].done, prog[prog.length - 1].total, `${f} progress ends at the total`);
  }
}

// ---------- the saved list, the copied text ----------
{
  const docs = [];
  for (const f of ['v01-types.xlsx', 'v02-sources.xlsx', 'v03-broken.xlsx', 'v07-macro.xlsm', 'v08-none.xlsx']) docs.push({ name: f, read: results[f], rows: results[f].rows });
  docs.push({ name: 'r02-protected.xlsx', why: 'protected' });
  const csv = await S.csvBlob(docs, { bom: true });
  const text = Buffer.from(await csv.blob.arrayBuffer()).toString('utf8');
  ok(text.startsWith('﻿File,Sheet,Range,Type,Condition,Source,Items,Item count,Problem,In-cell dropdown,Ignore blank,Input message,Error alert,Formula 1,Formula 2,Notes\r\n'), 'CSV header, with File for several files');
  const rowsIn = (s) => s.split('\r\n').filter(Boolean).length - 1;
  const expectRows = docs.reduce((a, d) => a + (d.read && d.rows.length ? d.rows.length : 1), 0);
  eq(rowsIn(text.replace(/"[^"]*"/g, '')), expectRows, 'CSV: a row per rule, per file not read, per file without a rule');
  ok(text.includes('v08-none.xlsx,,,,,,,,,,,,,,,"' + S.NONE_HERE + '"\r\n') || text.includes('v08-none.xlsx,,,,,,,,,,,,,,,' + S.NONE_HERE + '\r\n'), 'a file read to the end without a rule has its row');
  ok(/r02-protected\.xlsx,,,,,,,,,,,,,,,"?Not read: protected/.test(text), 'a file not read has its row');
  ok(text.includes('v02-sources.xlsx,Form,B2,List,A value from the list,Lists!$A$1:$A$8,North; South; East & West; 25%; 2024-03-15; TRUE; xy,7,'), 'a list’s items in its row, with their cell formats');
  ok(text.includes('v01-types.xlsx,Form,B2:B10,List,A value from the list,Typed in the rule,Yes; No,2,,Yes,Yes,Pick: Yes or No only,Stop — Not allowed: Choose from the list,'), 'the drop-down, blank, message and alert columns');
  eq(csv.formulas, 1, 'CSV: the Items cell of v07 starts like a formula (=SUM(1); +1; -2; @x) and is counted; a condition’s = in the middle is not');
  const tsv = await S.tsvText(docs);
  eq(tsv.text.split('\r\n').filter(Boolean).length, 1 + expectRows, 'copied text: a header and a row per rule, per file not read and per file without a rule');
  ok(tsv.text.split('\r\n')[0] === S.ruleRows(docs).header.join('\t'), 'copied text: the same columns as the CSV');
  eq((await S.tsvText(docs, { max: 100 })).text, null, 'copied text over its limit: none, so the page says to save');
  const blob = await S.xlsxBlob(docs, { fflate });
  const parts = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
  eq(Object.keys(parts).filter((k) => k.startsWith('xl/worksheets/')).length, 3, '.xlsx: Rules, Items and Notes');
  const s1 = dec(parts['xl/worksheets/sheet1.xml']), s2 = dec(parts['xl/worksheets/sheet2.xml']), s3 = dec(parts['xl/worksheets/sheet3.xml']);
  const cells = (s1 + s2).match(/<c [^>]*>/g);
  ok(cells.length > 300 && cells.every((c) => / t="inlineStr" s="[12]"/.test(c)), '.xlsx: every cell is a text cell');
  ok(!/<f>|<hyperlink|<dataValidation/.test(s1 + s2 + s3), '.xlsx: no formula, no link, no rule');
  ok(s1.includes('<t>INDIRECT("Lists!A1:A3")</t>') && s2.includes('<t>=SUM(1)</t>'), '.xlsx: a formula and an item that starts with = as text');
  const itemRows = (s2.match(/<row /g) || []).length - 1;
  eq(itemRows, S.itemRows(docs).rows.length, '.xlsx: one row per item on the Items sheet');
  ok(s2.includes('<t>Lists!$A$1:$A$8</t>') && s2.includes('<t>2024-03-15</t>'), 'Items sheet: the source and the items');
  ok(s3.includes('Not looked at:') && s3.includes('lists and values worked out by a formula'), 'Notes sheet: what is not read');
  ok(s3.includes('Rules with a broken formula: 13.'), 'Notes sheet: the reader’s notes');
  const cut = { name: 'v02-sources.xlsx', stopped: true, rows: results['v02-sources.xlsx'].rows.slice(0, 2), read: { counts: { ...X.newCounts(), rules: 2 }, sources: null, partial: true } };
  const c = Buffer.from(await (await S.csvBlob([cut], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(/Stopped — partial: the rules above were found before Stop\.\r\n$/.test(c), 'stopped: the CSV ends with the stop line');
  ok(c.includes('the items were not read (reading stopped)'), 'stopped: a list’s items are said not read');
  ok(S.notesRows([cut]).map((x) => x[0]).includes(S.NOT_WHOLE), 'stopped: the Notes sheet says the file was not read to the end');
  // a tab, a line end and a quote in a value are put in quotes in the copied text
  const odd = results['v01-types.xlsx'].rows[0];
  const o = { ...odd, prompt: { ...odd.prompt, text: 'a\tb"c\nd' } };
  const line = (await S.tsvText([{ name: 'a.xlsx', read: results['v01-types.xlsx'], rows: [o] }])).text.split('\r\n')[1];
  ok(line.includes('"Pick: a\tb""c\nd"'), 'copied text: a cell with a tab, a quote and a line end is quoted');
}

// ---------- characters not seen are marked on the screen ----------
{
  eq(S.shown('a‮b​c\u0001d\te'), 'a[U+202E]b[U+200B]c␁d\te', 'shown(): direction controls, zero widths and controls as marks, a tab kept');
}

// ---------- read to the end: «no rule» only then ----------
{
  const none = (counts) => ({ name: 'x.xlsx', read: { counts: { ...X.newCounts(), ...counts }, sources: [] }, rows: [] });
  ok(S.readWhole(none({})), 'a file read whole');
  ok(!S.readWhole(none({ unreadSheets: 1 })), 'a sheet not read: not read to the end');
  eq(S.ruleRows([none({ unreadSheets: 1 })]).rows.map((r) => r[r.length - 1]), [S.NOT_WHOLE], 'its row says so, not «no rule»');
  ok(!S.readWhole({ ...none({}), stopped: true }) && !S.readWhole({ name: 'x', read: { counts: X.newCounts(), partial: true }, rows: [] }), 'stopped or partial: not read to the end');
  // «broken» and «empty» only when certain: a source not read (stopped) is neither
  const r = results['v03-broken.xlsx'], a10 = r.rows.find((x) => x.range === 'A10');
  ok(S.broken(a10, src(r, a10)) && !S.broken(a10, null), 'an empty list is said only when its cells were read');
  const r2 = results['v02-sources.xlsx'];
  ok(r2.rows.every((x) => !S.broken(x, src(r2, x))), 'INDIRECT, OFFSET, a name of a formula, and a list of two columns are not called broken');
}

// ---------- every count has its sentence ----------
{
  const saidKeys = new Set(S.NOTES.map((x) => x[0]));
  for (const k of Object.keys(X.newCounts())) ok(saidKeys.has(k) || ['rules', 'over', 'overChars'].includes(k), `count ${k} is said`);
  const all = { counts: Object.fromEntries(Object.keys(X.newCounts()).map((k) => [k, 2])) };
  eq(S.noteLines(all).length, S.NOTES.length, 'every note has its sentence');
  ok(S.overLine(all) && S.overCharsLine(all) && S.overLine(all) !== S.overCharsLine(all), 'the two counts past what is kept have their own sentences');
}

// ---------- references with no $, names, formulas without a value (v10) ----------
{
  const r = results['v10-relative.xlsx'], at = (range) => r.rows.find((x) => x.range === range);
  const has = (x, k) => x.flags.some((f) => f[0] === k);
  eq(['C8:C9', 'B1', 'E1:E3', 'E4', 'B4:B5'].map((g) => has(at(g), 'relative')), [true, false, true, false, false], 'no $ over more than one cell is marked; over one cell, or with $, it is not');
  ok(S.notesOf(at('C8:C9'), src(r, at('C8:C9'))).includes('no $ for a row or column'), 'the Notes cell says what no $ means');
  const rel = at('B2:B3');
  ok(has(rel, 'name-rel') && rel.src === null && !S.broken(rel, null) && S.partialList(rel, null), 'a name with no $: no items, not broken, counted as not all listed');
  const fv = at('B8'), fs8 = src(r, fv);
  eq([fs8.noValue, fs8.count, S.problemsOf(fv, fs8), S.cellsOf(fv, fs8)[6]], [2, 0, [], ''], 'two formula cells without a value: not Empty, said as not known, no Item count');
  ok(S.notesOf(fv, fs8).includes('formula saved without its value') && S.partialList(fv, fs8), 'the Notes cell says so, and the list counts as not all listed');
  const fv9 = at('B9'), fs9 = src(r, fv9);
  eq([fs9.noValue, fs9.count, fs9.items], [1, 1, ['e2']], 'one formula cell without a value next to a value: the value listed, the other said');
  ok(!S.notesOf(fv9, fs9).includes('empty source cells'), 'a formula cell without a value is not counted as empty');
  ok(!S.broken(at('B7'), null) && has(at('B7'), 'formula'), "'Lists:Data'!A1:A3 is a formula, not a missing sheet");
  ok(!S.broken(at('E5'), null) && src(r, at('B6')).items.length === 2, 'Print_Area is found as _xlnm.Print_Area, in a list and in a condition');
  eq(S.cellsOf(at('B7'), null)[4], "'Lists:Data'!$A$1:$A$3", 'a list with no range to read: Source is its formula as written');
  // the sentences of the new states, read together: none says empty or broken for what is not known
  const said = [...S.noteLines(r).map((x) => x.text), ...r.rows.map((x) => S.notesOf(x, src(r, x)))].join('\n');
  ok(!/Empty|Broken|hold no value/.test(said), 'nothing not known is called empty or broken:\n' + said);
  eq(S.stateLines({ name: 'v10', read: r, rows: r.rows }).map((x) => x[1]), [S.SAY.brokenNone, S.SAY.listsPart(4)], 'v10: no rule broken; four lists not all listed (a name with no $, a formula, two with formula cells)');
  eq(S.stateLines({ name: 'v02', read: results['v02-sources.xlsx'], rows: results['v02-sources.xlsx'].rows }).map((x) => x[1]), [S.SAY.brokenNone, S.SAY.listsPart(3)], 'v02: INDIRECT, a name of OFFSET and a two-column list are said as not all listed');
  eq(S.stateLines({ name: 'v03', read: results['v03-broken.xlsx'], rows: results['v03-broken.xlsx'].rows }).map((x) => x[1]), [S.SAY.broken(15), S.SAY.listsPart(1)], 'v03: 15 broken (13 with a broken formula, 2 empty), and the list in another workbook');
  eq(S.stateLines({ name: 'v07', read: results['v07-macro.xlsm'], rows: results['v07-macro.xlsm'].rows }).map((x) => x[1]), [S.SAY.brokenNone, S.SAY.listsAll], 'v07: every list listed');
  eq(S.stateLines({ name: 'v05', read: results['v05-many.xlsx'], rows: results['v05-many.xlsx'].rows }).map((x) => x[1]), [S.SAY.brokenNone, S.SAY.listsPart(1)], 'v05: a list of more items than kept is not all listed');
  const cutRead = { name: 'v07', stopped: true, read: { ...results['v07-macro.xlsm'], sources: null, partial: true }, rows: results['v07-macro.xlsm'].rows };
  eq(S.stateLines(cutRead).map((x) => x[1]), [S.SAY.listsPart(1)], 'stopped: neither «no rule broken» nor «every list listed»; its list said not all listed');
  const unread = { name: 'v07', read: { ...results['v07-macro.xlsm'], counts: { ...results['v07-macro.xlsm'].counts, unreadSheets: 1 } }, rows: results['v07-macro.xlsm'].rows };
  eq(S.stateLines(unread).map((x) => x[1]), [S.SAY.brokenNone], 'a sheet not read: «every list listed» is not said');
}

// ---------- the sentences for 0, 1, 2, 200, 201 and past the rules kept ----------
{
  const NS = [0, 1, 2, 200, 201, X.LIMITS.rows + 1];
  for (const k of NS) {
    const all = [S.SAY.found(k), S.SAY.broken(k), S.SAY.broken(k, k), S.SAY.listsPart(k), S.SAY.more(k), S.SAY.cap(Math.min(200, k), k, false), S.SAY.cap(Math.min(200, k), k, true),
      S.overLine({ counts: { over: k } }) || '', S.overCharsLine({ counts: { overChars: k } }) || '', ...S.noteLines({ counts: Object.fromEntries(Object.keys(X.newCounts()).map((c) => [c, k])) }).map((x) => x.text)];
    for (const t of all) {
      ok(!/(^|[^\d,.])1 [a-z]+s\b/.test(t) && !/\b(a|one) [a-z]+ are\b/.test(t), `${k}: no plural after 1 nor «are» after one: ${t}`);
      if (k > 0 && t) ok(t.includes(k.toLocaleString('en-US')), `${k}: the count is in the sentence: ${t}`);
    }
  }
  eq([S.SAY.cap(200, 201, false), S.SAY.cap(1, 1, true)], ['Rules shown: the first 200 of 201', 'Broken rules: 1'], 'the caption with the first 200, and with all');
}

// ---------- the Items cell of the saved list: whole items, then a pointer to the Items sheet ----------
{
  const r = results['v05-many.xlsx'], b1 = r.rows.find((x) => x.range === 'B1'), s0 = src(r, b1);
  const s = { ...s0, items: Array.from({ length: 2000 }, (_, k) => `item${k + 1}-${'x'.repeat(24)}`) };
  const c = S.cellsOf(b1, s, { cap: 32767 });
  ok(c[5].length <= 32767 && /; item\d+-x+ … and [\d,]+ more, see the Items sheet$/.test(c[5]), 'the Items cell stops at an item’s end, under 32,767 characters, and says how many more');
  const shown = c[5].split(' … and ')[0].split('; ').length, left = Number(c[5].match(/and ([\d,]+) more/)[1].replace(/,/g, ''));
  eq(shown + left, 2000, 'the items in the cell and the items said left add up');
  ok(c[14].includes(`the Items cell holds the first ${shown.toLocaleString('en-US')} of 2,000 items listed`), 'the Notes cell says so too');
  eq(S.cellsOf(b1, s)[5], s.items.join('; '), 'on the screen and in the CSV the cell is not capped');
  const blob = await S.xlsxBlob([{ name: 'v05-many.xlsx', read: { ...r, sources: [s] }, rows: [{ ...b1, src: 0 }] }], { fflate }); // (this list's source only)
  const parts = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const rules = dec(parts['xl/worksheets/sheet1.xml']), items = dec(parts['xl/worksheets/sheet2.xml']);
  ok(rules.includes('more, see the Items sheet</t>') && (items.match(/<row /g) || []).length === 2001, '.xlsx: the Rules cell points to the Items sheet, which holds all 2,000');
  ok(/<c r="C2"[^>]*><is><t>1<\/t>/.test(items) && /<c r="C3"[^>]*><is><t>2<\/t>/.test(items), '.xlsx: items numbered 1, 2, 3 in order');
  // a value longer than a cell: cut at 32,767 in the .xlsx (a pair of a surrogate not split)
  const long = { ...b1, prompt: { ...b1.prompt, title: '', text: 'a'.repeat(32766) + '😀' + 'b'.repeat(10) } };
  const p2 = fflate.unzipSync(new Uint8Array(await (await S.xlsxBlob([{ name: 'x.xlsx', read: r, rows: [long] }], { fflate })).arrayBuffer()));
  const t = dec(p2['xl/worksheets/sheet1.xml']).match(/<t>(a{32766}[^<]*)<\/t>/);
  ok(t && t[1].length === 32766, '.xlsx: a cell is cut before 32,767 characters without splitting a surrogate pair');
  // a CSV cell with a line end is quoted
  const nl = { ...b1, prompt: { ...b1.prompt, title: '', text: 'a\nb' } };
  const csvNl = Buffer.from(await (await S.csvBlob([{ name: 'x.xlsx', read: r, rows: [nl] }], { bom: false })).blob.arrayBuffer()).toString('utf8');
  ok(csvNl.includes('"a\nb"'), 'CSV: a cell with a line end is quoted');
}

// ---------- values from the file that are names of Object.prototype ----------
{
  const v1 = unzip(path.join(dir, 'v01-types.xlsx'));
  const sheetPath = Object.keys(v1).find((k) => /^xl\/worksheets\/sheet1\.xml$/.test(k));
  const W = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];
  // as the type, and as the operator and error style of a known type
  const body = W.map((w, i) => `<dataValidation type="${w}" operator="${w}" errorStyle="${w}" showErrorMessage="1" error="e" sqref="A${i + 1}"><formula1>1</formula1></dataValidation>`).join('')
    + W.map((w, i) => `<dataValidation type="whole" operator="${w}" errorStyle="${w}" showErrorMessage="1" error="e" sqref="B${i + 1}"><formula1>1</formula1></dataValidation>`).join('');
  const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><dataValidations count="8">${body}</dataValidations></worksheet>`;
  const r = await X.readValidations(fflate.zipSync({ ...v1, [sheetPath]: enc(xml) }));
  ok(!r.error && r.rows.length === 8, 'rules of type, operator and error style constructor, toString, __proto__ and hasOwnProperty are read');
  const cellsP = r.rows.map((x) => S.cellsOf(x, null));
  ok(cellsP.every((c) => c.every((v) => typeof v === 'string' && !/function|\[object|native code/.test(v))), 'no cell holds a function’s text or an object:\n' + JSON.stringify(cellsP));
  ok(r.rows.slice(0, 4).every((x) => S.ruleOf(x).startsWith('Type “')), 'the Rule column names the unknown type');
  eq(r.rows.slice(4).map((x) => S.ruleOf(x)), W.map((w) => `Whole number, operator “${w}”: 1`), 'and the unknown operator of a known type');
  eq(r.rows.slice(4).map((x) => S.cellsOf(x, null)[11]), W.map((w) => `${w} — e`), 'and the unknown error style, as written');
  const blob = await S.xlsxBlob([{ name: 'p.xlsx', read: r, rows: r.rows }], { fflate });
  ok(blob.size > 0, '.xlsx of such rules is written');
}

// ---------- the overlap limit holds for the file, and a tag past the XML reader's length ----------
{
  const r0 = results['v02-sources.xlsx'];
  const formRanges = r0.rows.filter((x) => x.sheet === 'Form').reduce((a, x) => a + x.range.split(' ').length, 0);
  const r = await read(path.join(dir, 'v02-sources.xlsx'), { limits: { ...X.LIMITS, overlap: formRanges + 1 } });
  eq(r.counts.overlapUnchecked, 1, `Form (${formRanges} ranges) is compared; Other (2 more) is past the limit for the file, so it is not, and that is said`);
  const v1 = unzip(path.join(dir, 'v01-types.xlsx'));
  const sq = Array.from({ length: 14000 }, (_, k) => `A${k * 2 + 1}`).join(' ');
  const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><dataValidations count="1"><dataValidation type="whole" operator="equal" sqref="${sq}"><formula1>1</formula1></dataValidation></dataValidations></worksheet>`;
  ok(sq.length > 65536, 'the sqref is longer than a tag the shared XML reader reads');
  const t = await X.readValidations(fflate.zipSync({ ...v1, 'xl/worksheets/sheet1.xml': enc(xml) }));
  eq(t.error, { code: 'tag', limit: 65536 }, 'a rule over ranges longer than a tag: refused as a long tag with its limit, not as damaged');
  // a ZIP entry that states a compression ratio deflate cannot reach (src/sheet-read/zip.js ZIP_LIMITS.ratio, 1,100):
  // refused before it is unpacked. The sheet's uncompressed size in the central directory is set to 2,000 times its
  // compressed size (over 1 MiB, where the rule applies)
  const z = fflate.zipSync({ ...v1, 'xl/worksheets/sheet1.xml': enc(dec(v1['xl/worksheets/sheet1.xml']) + ' '.repeat(4000)) }, { level: 9 });
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  let patched = 0;
  for (let o = 0; o + 46 < z.length; o++) {
    if (dv.getUint32(o, true) !== 0x02014b50) continue;
    const nlen = dv.getUint16(o + 28, true), name = dec(z.subarray(o + 46, o + 46 + nlen));
    if (name !== 'xl/worksheets/sheet1.xml') continue;
    const csize = dv.getUint32(o + 20, true), usize = Math.max(csize * 2000, (1 << 20) + 1);
    dv.setUint32(o + 24, usize, true); patched = usize / csize;
  }
  ok(patched >= 2000, `the sheet states a ratio of ${Math.round(patched)}`);
  const zr = await X.readValidations(z);
  ok(zr.error && zr.error.code === 'damaged' && /compression ratio/.test(zr.error.detail || ''), 'a ratio over 1,100: refused, the page calls the file damaged: ' + JSON.stringify(zr.error));
}

// ---------- a number format the shared reader does not read, and a value its format cannot show ----------
{
  const v10 = unzip(path.join(dir, 'v10-relative.xlsx'));
  const lists = Object.keys(v10).find((k) => k === 'xl/worksheets/sheet2.xml');
  const sheet = dec(v10[lists]).replace(/<c r="A1" t="s"><v>\d+<\/v><\/c>/, '<c r="A1" s="3"><v>5</v></c>').replace(/<c r="A2" t="s"><v>\d+<\/v><\/c>/, '<c r="A2" s="2"><v>-5</v></c>');
  const styles = dec(v10['xl/styles.xml']).replace('</numFmts>', '<numFmt numFmtId="165" formatCode="[DBNum1]0"/></numFmts>').replace('</cellXfs>', '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>');
  ok(sheet.includes('<c r="A1" s="3"><v>5</v></c>') && sheet.includes('<c r="A2" s="2"><v>-5</v></c>') && styles.includes('[DBNum1]0'), 'planted: 5 under [DBNum1]0, -5 under yyyy-mm-dd');
  const r = await X.readValidations(fflate.zipSync({ ...v10, [lists]: enc(sheet), 'xl/styles.xml': enc(styles) }));
  const b1 = r.rows.find((x) => x.range === 'B1');
  eq(src(r, b1).items, ['5', '#####'], 'a format code not read gives the value in General; a negative date gives #####');
}

// ---------- a phonetic guide (rPh) in a shared string is not an item; disablePrompts ----------
{
  const v10 = unzip(path.join(dir, 'v10-relative.xlsx'));
  const sst = dec(v10['xl/sharedStrings.xml']).replace(/<si><t xml:space="preserve">a1<\/t><\/si>/, '<si><t xml:space="preserve">a1</t><rPh sb="0" eb="1"><t>ZZ</t></rPh></si>');
  ok(sst.includes('<rPh'), 'the phonetic guide is planted');
  const form = Object.keys(v10).find((k) => k === 'xl/worksheets/sheet1.xml');
  const sheet = dec(v10[form]).replace('<dataValidations count=', '<dataValidations disablePrompts="1" count=').replace('<dataValidation type="list" showErrorMessage="1" sqref="B1">', '<dataValidation type="list" showErrorMessage="1" showInputMessage="0" prompt="p" sqref="B1">');
  ok(sheet.includes('disablePrompts="1"') && sheet.includes('prompt="p"'), 'the sheet’s prompts are turned off and B1 has a message');
  const r = await X.readValidations(fflate.zipSync({ ...v10, 'xl/sharedStrings.xml': enc(sst), [form]: enc(sheet) }));
  const b1 = r.rows.find((x) => x.range === 'B1');
  eq(src(r, b1).items, ['a1', 'a2'], 'an item with a phonetic guide: its text only');
  ok(b1.flags.some((f) => f[0] === 'prompts-off') && r.counts.promptOff === 1, 'disablePrompts: the message is said off for the whole sheet');
}

// ---------- a broken rule past the rules kept; a horizontal rule with no $; every list listed with no $ ----------
{
  const v1 = unzip(path.join(dir, 'v01-types.xlsx'));
  const ws = (body) => enc(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><dataValidations>${body}</dataValidations></worksheet>`);
  const dvx = (type, sq, f) => `<dataValidation type="${type}" operator="equal" showErrorMessage="1" sqref="${sq}"><formula1>${f}</formula1></dataValidation>`;
  // the only broken rule is the second, and one rule is kept
  const z = fflate.zipSync({ ...v1, 'xl/worksheets/sheet1.xml': ws(dvx('whole', 'A1', '1') + dvx('whole', 'A2', 'NoSuchName')) });
  const one = await X.readValidations(z, { limits: { ...X.LIMITS, rows: 1 } });
  eq([one.rows.length, one.counts.over, one.counts.broken], [1, 1, 1], 'planted: one rule kept, the broken one past it');
  eq(S.stateLines({ name: 'b', read: one, rows: one.rows }).map((x) => x[1]), [S.SAY.broken(1, 1)], 'a broken rule past the rules kept: said with its count, «no rule broken» is not');
  ok(S.SAY.broken(1, 1).includes('past the rules kept, so not in the table, Copy table or the saved list: 1.') && !S.SAY.broken(1, 1).includes('Problem column'), 'the sentence says where it is not, and does not point to the Problem column');
  const both = await X.readValidations(z);
  eq(S.stateLines({ name: 'b', read: both, rows: both.rows }).map((x) => x[1]), [S.SAY.broken(1)], 'both kept: «Broken rules: 1» with the Problem column, nothing said past what is kept');
  eq(S.stateLines({ name: 'b', stopped: true, read: { ...one, partial: true, sources: null }, rows: one.rows }).map((x) => x[1]), [], 'stopped: the rules not yet on the page are not said broken past what is kept');
  // horizontal (B1:D1) and vertical (F1:F3) rules: A$1 moves across columns, $A1 down rows
  const h = await X.readValidations(fflate.zipSync({ ...v1, 'xl/worksheets/sheet1.xml': ws(dvx('whole', 'B1:D1', 'A$1') + dvx('whole', 'B2:D2', '$A1') + dvx('whole', 'F1:F3', '$A1') + dvx('whole', 'G1:G3', 'A$1') + dvx('whole', 'B5 D5', 'A$1')) }));
  eq(h.rows.map((x) => x.flags.some((g) => g[0] === 'relative')), [true, false, true, false, true], 'no $ for the column across a row of cells (one range, or two) is marked; across, with $ on the column, it is not; down, by the row the same');
  ok(S.notesOf(h.rows[0], null).includes('no $ for a row or column') && h.counts.relative === 3, 'the Notes cell of the horizontal rule says so, and the count is 3');
  // every list listed, one of them with no $ over two cells: said so with the lists
  const v10 = unzip(path.join(dir, 'v10-relative.xlsx'));
  const lz = { ...v10, 'xl/worksheets/sheet1.xml': ws(`<dataValidation type="list" showErrorMessage="1" sqref="B1"><formula1>"a,b"</formula1></dataValidation><dataValidation type="list" showErrorMessage="1" sqref="C1:C2"><formula1>Lists!A1:A2</formula1></dataValidation>`) };
  const l = await X.readValidations(fflate.zipSync(lz));
  ok(l.rows[1].flags.some((g) => g[0] === 'relative') && src(l, l.rows[1]).items.length === 2 && !S.broken(l.rows[1], src(l, l.rows[1])) && S.partialList(l.rows[1], src(l, l.rows[1])) === false, 'planted: a list with no $ over two cells, its items listed');
  eq(S.stateLines({ name: 'l', read: l, rows: l.rows }).map((x) => x[1]), [S.SAY.brokenNone, S.SAY.listsAllRel], 'every list listed, one with no $: the sentence says whose items those are');
  ok(S.SAY.listsAllRel.startsWith(S.SAY.listsAll) && S.SAY.listsAllRel.includes('as the file writes it'), 'and it begins as the sentence without');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(lines.join('\n') + `\n${n} checks passed`);
