// Fix CSV for Excel engine (src/csv-read.js, src/text-encoding.js, src/csv-excel.js) in Node, on the test files of research/fix-csv-for-excel/make_samples.py.
// Each copy is judged by research/fix-csv-for-excel/check.py (Python's codecs, csv module, zipfile and ElementTree),
// not by the engine's own reader. The browser's TextDecoder is checked on the same files by tests/e2e.cjs (csvChecks).
//   node tests/csv-excel.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import * as fflate from 'fflate';
import { preview, convert, guessDelimiter, CsvParser, cellKind, plainNumber } from '../src/csv-read.js';
import { detect, setDecoderFactory, bomOf } from '../src/text-encoding.js';
import { CsvError, formulaLike, sheetName, LIMITS } from '../src/csv-excel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(HERE, '../research/fix-csv-for-excel');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-excel-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), TMP], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(TMP, 'expected.json'), 'utf8'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const SEP = { ',': 'comma', '\t': 'tab', ';': 'semicolon' };

// CP949 as Python's codec has it (browsers decode the same CP949 extension through WHATWG euc-kr; Node's ICU does
// not), as a streaming decoder like TextDecoder's
{
  const table = JSON.parse(execFileSync('python3', ['-I', '-c', `import json
t={}
for a in range(0x81,0xff):
  for b in range(0x41,0xff):
    try: t['%02x%02x'%(a,b)]=bytes([a,b]).decode('cp949')
    except UnicodeDecodeError: pass
print(json.dumps(t))`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  const cp949 = (fatal) => { let carry = null; return { decode(b, { stream = false } = {}) {
    let s = '', i = 0;
    if (carry !== null) { b = new Uint8Array([carry, ...b]); carry = null; }
    for (; i < b.length; i++) {
      if (b[i] < 0x80) { s += String.fromCharCode(b[i]); continue; }
      if (i + 1 >= b.length && stream) { carry = b[i]; break; }
      const c = table[b[i].toString(16).padStart(2, '0') + (b[i + 1] ?? 0).toString(16).padStart(2, '0')];
      if (!c) { if (fatal) throw new TypeError('not CP949'); s += '�'; continue; }
      s += c; i++;
    }
    if (!stream && carry !== null) { if (fatal) throw new TypeError('cut'); s += '�'; carry = null; }
    return s;
  } }; };
  setDecoderFactory((label, fatal) => (label === 'euc-kr' ? cp949(fatal) : new TextDecoder(label, { fatal })));
  eq(cp949(true).decode(new Uint8Array([0x8c, 0x63])), '똠', 'test decoder: CP949 extension');
}
const blobOf = (f) => new Blob([fs.readFileSync(path.join(TMP, f))]);
const check = (src, copy, codec, sep, numbers) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), src, copy, codec, SEP[sep], ...(numbers ? ['--numbers'] : [])], { encoding: 'utf8' }));
const save = async (blob, name) => { const p = path.join(TMP, 'out-' + name); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer())); return p; };

// ---------- every test file: encoding, separator, refusal ----------
let right = 0, all = 0;
for (const [f, x] of Object.entries(EXP)) {
  const b = blobOf(f);
  if (x.refuse) {
    let code = null; try { await detect(b); } catch (e) { code = e instanceof CsvError ? e.code : String(e); }
    eq(code, x.refuse, f + ': refused at detection');
    code = null; try { await convert(b, { encoding: 'utf-8', delimiter: ',', to: 'csv' }); } catch (e) { code = e instanceof CsvError ? e.code : String(e); }
    eq(code, x.refuse, f + ': refused at conversion');
    continue;
  }
  const d = await detect(b);
  if (x.manual) { 
    ok(typeof d.encoding === 'string', f + ': Automatic gives some encoding (this one is chosen by hand)');
    // since 2026-12-23 it reads three of the four, without naming another when none is close; EUC-JP is chosen by hand only, and is said to be read with characters it cannot read
    eq([d.encoding, d.how, d.other], { 'm01-gb18030.csv': ['gb18030', 'guess', undefined], 'm02-big5.csv': ['big5', 'guess', undefined], 'm03-euc-jp.csv': ['euc-kr', 'unreadable', 'gb18030'], 'm04-windows-1252.csv': ['windows-1252', 'guess', 'windows-1250'] }[f], f + ': Automatic and the other encoding it names');
  }
  else {
    all++; if (d.encoding === (x.auto || x.encoding)) right++;
    eq(d.encoding, x.auto || x.encoding, `${f}: encoding (${JSON.stringify(d)})`);
    eq(d.doubt || null, x.doubt || null, f + ': unsure note');
  }
  const p = await preview(b, { encoding: x.encoding, name: f });
  eq(p.delimiter, x.delimiter, f + ': separator');
  ok(p.rows.length >= 1, f + ': preview rows');
}
eq(right, all, 'automatic encoding as expected on every test file it is meant for');

// ---------- every convertible file, three outputs, judged by check.py ----------
const sum = { files: 0, cells: 0 };
for (const [f, x] of Object.entries(EXP)) {
  if (x.refuse) continue;
  const b = blobOf(f);
  for (const to of ['xlsx', 'csv-bom', 'csv']) {
    const r = await convert(b, { encoding: x.encoding, delimiter: x.delimiter, to, name: f, fflate });
    const out = await save(r.blob, f + '.' + (to === 'xlsx' ? 'xlsx' : to + '.csv'));
    const c = check(path.join(TMP, f), out, x.codec, x.delimiter);
    if (to === 'xlsx') {
      ok(c.zip_ok && c.cells_same && c.text_style, `${f} xlsx: ${JSON.stringify(c)}`);
      eq(r.rows, c.source_rows, f + ': rows counted'); sum.files++; sum.cells += c.cells;
      for (const [k, [all2, same]] of Object.entries(c.kinds)) eq(same, all2, `${f}: ${k} cells unchanged`);
    } else {
      ok(c.same_text && c.rows_same && c.bom === (to === 'csv-bom'), `${f} ${to}: ${JSON.stringify(c)}`);
    }
    eq(r.unclosed, x.unclosed_row || 0, f + ': unclosed quote row');
    if (x.formulas) eq(r.kinds.formula, x.formulas, f + ': formula-like cells counted');
  }
}
{ // sheet names from awkward file names: workbook.xml stays well-formed XML, the name keeps Excel's rules
  const names = ['Q3 "final".csv', '<img src=x>.csv', "it's.csv", "'quoted'.csv", '[x]:y?.csv', 'a&b.csv', '😀'.repeat(20) + '.csv', 'x'.repeat(300) + '.csv', '.csv', 'con\u0001trol.csv', 'na\ufffeme.csv', 'tab\tname.csv', 'History.csv', 'bad\ud800x.csv'];
  const got = [];
  for (const nm of names) {
    const r = await convert(new Blob(['a,b\n1,2\n']), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', name: nm, fflate });
    const f = await save(r.blob, 'name.xlsx');
    got.push(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,xml.etree.ElementTree as ET\nz=zipfile.ZipFile(sys.argv[1])\nfor p in z.namelist():\n  ET.fromstring(z.read(p))\nw=ET.fromstring(z.read("xl/workbook.xml"))\nprint(w[0][0].get("name"))', f], { encoding: 'utf8' }).replace(/\n$/, ''));
  }
  eq(got, ['Q3 "final"', '<img src=x>', "it's", 'quoted', '_x__y_', 'a&b', '😀'.repeat(15), 'x'.repeat(31), 'Sheet1', 'control', 'name', 'tabname', 'Sheet1', 'badx'], 'sheet names read back by Python ElementTree');
  ok(got.every((x) => x.length <= 31 && !/[\\/?*[\]:]/.test(x)), 'at most 31 UTF-16 units, no forbidden characters');
}
{ // a quote that is not closed: a cell grows only to the limit; .xlsx stops at once with the row, CSV is written
  const big = new Blob(['"abc\n', 'x,y,z\n'.repeat(2e6)]); // 12 MB after the open quote
  let e = null; try { await convert(big, { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate }); } catch (x) { e = x; }
  eq([e && e.code, e && e.info], ['cell', { row: 1, col: 'A', limit: LIMITS.cell, quote: 1 }], 'unclosed quote: refused with where it opened');
  const r = await convert(big, { encoding: 'utf-8', delimiter: ',', to: 'csv' });
  eq([r.unclosed, r.blob.size], [1, big.size], 'CSV copy: the whole text, and the unclosed quote reported');
  const p = new CsvParser(',', () => {}, { maxField: 10 }); p.push('"' + 'a'.repeat(100)); ok(p.field.length === 10 && p.overflow.row === 1, 'parser keeps a cell to its limit');
  let e2 = null; try { await convert(new Blob(['😀'.repeat(16384) + '\n']), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate }); } catch (x) { e2 = x; }
  eq(e2 && e2.code, 'cell', '16,384 emoji = 32,768 UTF-16 units: over the limit (counted in UTF-16 units)');
}
{ // the judge fails on broken copies: a missing row, a changed cell, numbers where text was asked, other text, no BOM
  const src = path.join(TMP, 'd05-cp949.csv'), x = EXP['d05-cp949.csv'];
  const cut = await convert(new Blob([fs.readFileSync(src).subarray(0, 200)]), { encoding: 'euc-kr', delimiter: ',', to: 'xlsx', fflate });
  ok(!check(src, await save(cut.blob, 'cut.xlsx'), x.codec, ',').cells_same, 'judge: missing rows found');
  const changed = await convert(new Blob([Buffer.from(fs.readFileSync(src).toString('latin1').replace('01234', '1234'), 'latin1')]), { encoding: 'euc-kr', delimiter: ',', to: 'xlsx', fflate });
  ok(!check(src, await save(changed.blob, 'changed.xlsx'), x.codec, ',').cells_same, 'judge: a lost leading zero found');
  const nums = await convert(blobOf('d20-numbers.csv'), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', numbers: true, fflate });
  ok(!check(path.join(TMP, 'd20-numbers.csv'), await save(nums.blob, 'nums.xlsx'), 'utf-8', ',').text_style, 'judge: number cells where text was asked found');
  const wrong = await convert(blobOf('d05-cp949.csv'), { encoding: 'shift_jis', delimiter: ',', to: 'csv-bom' });
  ok(!check(src, await save(wrong.blob, 'wrong.csv'), x.codec, ',').same_text, 'judge: text read in the wrong encoding found');
  const plain = await convert(blobOf('d05-cp949.csv'), { encoding: 'euc-kr', delimiter: ',', to: 'csv' });
  eq(check(src, await save(plain.blob, 'plain.csv'), x.codec, ',').bom, false, 'judge: no BOM seen');
}
{ // what cannot be brought back stays as it is: ? from a lossy save, and U+FFFD already in the file
  const r = await convert(blobOf('d14-question-marks.csv'), { encoding: 'euc-kr', delimiter: ',', to: 'csv' });
  ok((await r.blob.text()).includes('Ti?ng Vi?t ? ?'), 'd14: ? stays ?');
  const r2 = await convert(blobOf('d15-replacement-saved.csv'), { encoding: 'utf-8', delimiter: ',', to: 'csv' });
  ok(r2.replacement > 0 && r2.unreadable === 0, 'd15: replacement characters already in the file are counted: ' + r2.replacement);
  const p = await preview(blobOf('d15-replacement-saved.csv'), { encoding: 'utf-8' });
  ok(p.replacement > 0 && p.unreadable === 0, 'd15 preview: counted as already there');
}
{ // numbers as numbers: only plain numbers without a leading zero, up to 15 digits, no trailing decimal zero
  const r = await convert(blobOf('d20-numbers.csv'), { encoding: 'utf-8', delimiter: ',', to: 'xlsx', numbers: true, fflate });
  const c = check(path.join(TMP, 'd20-numbers.csv'), await save(r.blob, 'd20n.xlsx'), 'utf-8', ',', true);
  ok(c.cells_same, 'd20 numbers: cells as written ' + JSON.stringify(c.diff));
  eq([c.number_cells, r.numbers], [4, 4], 'd20: 1200, -3.5, 0 and 0.25 are numbers; 123456789012345 (15 digits) stays text');
}
eq(['1200', '-3.5', '0', '12345678901', '0.25', '7', '-1234567.8901'].map(plainNumber), Array(7).fill(true), 'plain numbers (up to 11 digits)');
eq(['123456789012', '123456789012345', '1234567890.12'].map(plainNumber), [false, false, false], '12 or more digits stay text');
eq(['=1+1', '+82 10', '-abc', '@SUM(A1)', '-3.5', '+5', '1e5', '-1,234.5', 'a=b', ''].map(formulaLike), [true, true, true, true, false, false, false, false, false, false], 'formula-like cells');
eq([' =1+1', '\t@x', '\r\n-a', '\n=SUM(A1)', ' -5', '  ', ' a=b'].map(formulaLike), [true, true, true, true, false, false, false], 'formula-like cells after spaces, tabs and line breaks (since 2026-12-03)');
eq(['010', '1.50', '1234567890123456', '1e5', '-0', '+5', '1,000', '.5', '5.', ' 5', '1.0'].map(plainNumber), Array(11).fill(false), 'not plain numbers');
eq(['010', '01234', '1234567812345678', '3-4', '1/2', 'MAR1', '2024-01-05', '1-Mar', '2024.01.05', 'abc', '12', '010-0000-0000', '0', '1.50', '0.25', '3.5'].map(cellKind), ['zero', 'zero', 'long', 'date', 'date', 'date', 'date', 'date', 'date', null, null, null, null, null, null, null], 'cell kinds');
eq([sheetName('data.csv'), sheetName('a/b:c?.csv'), sheetName("'x'.csv"), sheetName('History.csv'), sheetName('.csv'), sheetName('가'.repeat(40) + '.csv').length], ['data', 'a_b_c_', 'x', 'Sheet1', 'Sheet1', 31], 'sheet names');

// ---------- the parser: the same rows however the text is cut into pieces ----------
{
  const texts = ['a,"b""c",d\r\n"x\r\ny",,z\n\n"q"""\r', '"",""\r\n"a""",b\r', 'a,b\r', '"a"x,b"c\n', 'ab"cd",e\r\n', '"open,', '1\r\n2\r\n'];
  for (const t of texts) {
    const whole = []; const p = new CsvParser(',', (r) => whole.push(r)); p.push(t); p.end();
    for (let cut = 1; cut <= 3; cut++) {
      const got = []; const q = new CsvParser(',', (r) => got.push(r));
      for (let i = 0; i < t.length; i += cut) q.push(t.slice(i, i + cut));
      q.end(); eq(got, whole, `pieces of ${cut} for ${JSON.stringify(t)}`);
    }
    const py = JSON.parse(execFileSync('python3', ['-I', '-c', 'import csv,io,sys,json;print(json.dumps(list(csv.reader(io.StringIO(sys.stdin.read(),newline="")))))'], { input: t, encoding: 'utf8' }));
    // text after a closing quote is outside RFC 4180: Python drops the quotes (ax), this reader keeps the cell as written
    // ("a"x) and counts it (since 2026-12-23; before, the quotes were lost without a word)
    const want = t === '"a"x,b"c\n' ? [['"a"x', 'b"c']] : py;
    if (want !== py) eq([py, p.notes.odd], [[['ax', 'b"c']], { n: 1, row: 1 }], 'the one text where Python reads other cells');
    else eq(p.notes.odd.n + p.notes.joined.n, 0, 'nothing counted as odd in ' + JSON.stringify(t));
    eq(whole.map((r) => (r.length === 1 && r[0] === '' ? [] : r)), want, 'same rows as Python csv for ' + JSON.stringify(t));
  }
}
eq([guessDelimiter('1,5;2,5;3,5\n4,5;5,5;6,5\n7,5;8,5;9,5\n').delimiter, guessDelimiter('"a;b;c","d;e;f"\n"1;2;3","4;5;6"\n').delimiter, guessDelimiter('a,b\n1,2\n').delimiter, guessDelimiter('Seoul, Korea;10\nBusan, Korea;20\n').delimiter],
  [';', ',', ',', ','], 'separators: decimal commas -> semicolon; separators in quotes not counted; a tie with prose commas goes to the comma');
eq([guessDelimiter('a;b;c\n1;2;3\n4;5;6\n').delimiter, guessDelimiter('a\tb\n1\t2\n').delimiter, guessDelimiter('a,b;c\n1,2;3\n').delimiter, guessDelimiter('one\ntwo\n').delimiter, guessDelimiter('a\n1\n', 'x.tsv').delimiter], [';', '\t', ',', ',', '\t'], 'separators');
eq([bomOf(new Uint8Array([0xef, 0xbb, 0xbf])), bomOf(new Uint8Array([0xff, 0xfe])), bomOf(new Uint8Array([0xfe, 0xff])), bomOf(new Uint8Array([0x41]))], ['utf-8', 'utf-16le', 'utf-16be', null], 'BOMs');

// ---------- Excel's limits: refused with the reason instead of a workbook Excel would cut or repair ----------
{
  const code = async (b, o = {}) => { try { await convert(b, { encoding: 'utf-8', delimiter: ',', to: 'xlsx', fflate, ...o }); return null; } catch (e) { return e instanceof CsvError ? [e.code, e.info] : String(e); } };
  const rows = await code(new Blob(['a\n'.repeat(LIMITS.rows + 1)]));
  eq(rows[0], 'rows', 'more than 1,048,576 rows');
  ok((await code(new Blob(['a\n'.repeat(LIMITS.rows)]))) === null, 'exactly 1,048,576 rows is fine');
  eq((await code(new Blob([','.repeat(LIMITS.cols) + '\n'])))[0], 'cols', 'more than 16,384 columns');
  eq((await code(new Blob(['x,' + '가'.repeat(LIMITS.cell + 1) + '\n'])))[1], { row: 1, col: 'B', limit: LIMITS.cell, quote: 0 }, 'a cell over 32,767 characters, with where it is');
  ok((await code(new Blob(['가'.repeat(LIMITS.cell) + '\n']))) === null, 'a cell of exactly 32,767 characters is fine');
  // the CSV outputs have no such limits
  const r = await convert(new Blob(['a\n'.repeat(LIMITS.rows + 1)]), { encoding: 'utf-8', delimiter: ',', to: 'csv' });
  eq(r.rows, LIMITS.rows + 1, 'CSV output counts every row');
}
{ // bytes that cannot be read further on than the first slice: the strict pass gives way to a lenient one
  const good = Buffer.from('가,나\n'.repeat(700000)); // 5.6 MB of UTF-8, past the 4 MiB slice
  const b = new Blob([good, Buffer.from([0x41, 0xff, 0x42, 0x0a])]);
  const d = await detect(b); eq(d.encoding, 'utf-8', 'valid in the first 1 MiB: UTF-8');
  const r = await convert(b, { encoding: 'utf-8', delimiter: ',', to: 'csv-bom' });
  eq([r.unreadable, r.replacement, r.rows], [1, 0, 700001], 'one byte could not be read and became �');
  ok((await r.blob.text()).endsWith('A�B\n'), 'the rest is kept');
}
{ // the preview reads the first 1 MiB only and says whether there is more
  const p = await preview(blobOf('d13-cp949-late.csv'), { encoding: 'euc-kr' });
  ok(p.more && p.rows.length === 20, 'large file: 20 rows and more');
  const q = await preview(blobOf('d05-cp949.csv'), { encoding: 'euc-kr' });
  eq([q.rows.length, q.more, q.kinds], [6, false, { zero: 7, long: 3, exp: 0, date: 4, formula: 1 }], 'd05 preview: all rows, cells Excel changes');
  eq(q.rows[1][5], '똠방각하, "햏" 확인', 'd05: CP949 extension syllables read');
  const w = await preview(blobOf('d05-cp949.csv'), { encoding: 'utf-8' });
  ok(w.unreadable > 0, 'd05 read as UTF-8: unreadable characters counted');
}
{ // the page's own sentence about these copies
  const md = fs.readFileSync(path.join(HERE, '../content/en/fix-csv-for-excel.md'), 'utf8'), num = (x) => x.toLocaleString('en-US');
  ok(md.includes(`${sum.files} test tables`) && md.includes(`${num(sum.cells)} cells`), `the page: ${sum.files} test tables, ${num(sum.cells)} cells`);
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`csv-excel: ${n} checks passed; ${sum.files} test files as .xlsx, ${sum.cells} cells the same as Python reads them`);
