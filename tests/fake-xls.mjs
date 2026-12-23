// XLS to XLSX, files with an .xls name that are web pages (HTML tables) or Excel 2003 XML spreadsheets, in Node:
//   - research/xls-to-xlsx/make_fake.py makes the made-up files and expected.json (each cell's kind and value written
//     there by hand); each file is told by its first bytes (sniff), read by src/fake-xls-read.js in pieces of 1 byte,
//     7 bytes, 64 KiB and whole (the same workbook and counts every time), written with the page's writer, and every
//     copy is judged by research/xls-to-xlsx/check_fake.py (Python's zipfile and ElementTree, not our code): sheet names,
//     every cell's kind and value, merged ranges, no formula, no hyperlink, nothing outside the package;
//   - the judge fails on broken copies (a value, a merged range, a sheet name, a formula, a kind changed);
//   - the counts the page must say (expected.json) are the ones the reader made, and every count is made by some file;
//   - limits are said with their value (cells, rows and columns of a sheet, tables, depth, tags, spans, memory) and
//     an unknown encoding, entities and a cut file are refused;
//   - dates are the same serial numbers under time zones with daylight saving time (no clock of the device is used);
//   - the cell rule the page states, on its own examples;
//   - every string the page uses for these files exists, and its {placeholders} are ones the page fills;
//   - reading grows linearly with the input (tests/timing.mjs, processor time, 1,000,000 -> 3,000,000 characters).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/xls-to-xlsx');
let pass = 0, fail = 0;
const eq = (a, b, what) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log(`FAIL ${what}: ${JSON.stringify(a)?.slice(0, 400)} vs ${JSON.stringify(b)?.slice(0, 400)}`); } };
const ok = (c, what) => eq(!!c, true, what);

const { sniff, readFake, cellOf, numberOf, serialOf, trimWs, newCounts, LIMITS } = await import(path.join(ROOT, 'src/fake-xls-read.js'));
const { setDecoderFactory } = await import(path.join(ROOT, 'src/text-encoding.js'));
const { xlsxOf } = await import(path.join(ROOT, 'src/xls-xlsx-write.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const TOOLS = (await import(path.join(ROOT, 'tools.mjs'))).TOOLS;
const S = TOOLS.find((t) => t.id === 'xls-to-xlsx').strings.en;
const pageSrc = fs.readFileSync(path.join(ROOT, 'src/tools/xls-to-xlsx.js'), 'utf8');

// CP949 as Python's codec has it (browsers decode the CP949 extension through WHATWG euc-kr; Node's ICU does not), as a
// streaming decoder like TextDecoder's (the same one tests/csv-excel.mjs uses)
const table = JSON.parse(execFileSync('python3', ['-I', '-c', `import json
t={}
for a in range(0x81,0xff):
  for b in range(0x41,0xff):
    try: t['%02x%02x'%(a,b)]=bytes([a,b]).decode('cp949')
    except UnicodeDecodeError: pass
print(json.dumps(t))`], { encoding: 'utf8', maxBuffer: 1 << 24 }));
const cp949 = (fatal) => { let carry = null; return { encoding: 'euc-kr', decode(b = new Uint8Array(0), { stream = false } = {}) {
  let s = '', i = 0;
  if (carry !== null) { b = new Uint8Array([carry, ...b]); carry = null; }
  for (; i < b.length; i++) {
    if (b[i] < 0x80) { s += String.fromCharCode(b[i]); continue; }
    if (i + 1 >= b.length && stream) { carry = b[i]; break; }
    const c = table[b[i].toString(16).padStart(2, '0') + (b[i + 1] ?? 0).toString(16).padStart(2, '0')];
    if (!c) { if (fatal) throw new TypeError('not CP949'); s += '\u{FFFD}'; continue; }
    s += c; i++;
  }
  if (!stream && carry !== null) { if (fatal) throw new TypeError('cut'); s += '\u{FFFD}'; carry = null; }
  return s;
} }; };
const decoder = (label, fatal = false) => { const d = new TextDecoder(label, { fatal }); return d.encoding === 'euc-kr' ? cp949(fatal) : d; };
setDecoderFactory((label, fatal) => decoder(label, fatal));
(await import(path.join(ROOT, 'src/bookmarks/guess.js'))).setDecoder('euc-kr', { decode: (b) => cp949(true).decode(b) }); // the second guesser too
eq(cp949(true).decode(new Uint8Array([0x8c, 0x63])), '\u{B620}', 'test decoder: CP949 extension');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-fx-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_fake.py'), DIR], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));
const OUT = path.join(DIR, 'copies'); fs.mkdirSync(OUT);

// a book as plain data (to compare the reads of different piece sizes)
const plain = (b) => (b.error ? b : { encoding: b.encoding, counts: b.counts, sheets: b.sheets.map((s) => ({ name: s.name, merges: s.merges, rows: [...s.rows].sort((x, y) => x[0] - y[0]).map(([r, x]) => [r, x.cells.map((c) => (c ? [c.t, c.v, c.s] : null))]) })) });
const read = (bytes, piece, extra = {}) => readFake(bytes, sniff(bytes.subarray(0, 4096)), { piece, decoder, ...extra });

const made = new Set(), pairs = [];
let files = 0, pieces = 0;
for (const [name, e] of Object.entries(EXP)) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
  const k = sniff(bytes.subarray(0, 4096));
  if (e.error === 'not-a-spreadsheet') { eq([k.kind, k.root], [e.detail, e.root], `${name}: told as ${e.detail}, by its first element`); continue; }
  eq(k.kind, name.startsWith('x') ? 'xml2003' : 'html', `${name}: told by its first bytes`);
  const whole = await read(bytes, bytes.length + 1);
  for (const piece of [1, 7, 65536]) { eq(plain(await read(bytes, piece)), plain(whole), `${name}: read in pieces of ${piece} bytes = whole`); pieces++; }
  if (!e.convert) { eq(whole.error, e.error, `${name}: refused`); continue; }
  eq(whole.error, undefined, `${name}: read`);
  if (whole.error) continue;
  files++;
  eq(whole.encoding.enc, e.encoding, `${name}: encoding`);
  if (e.how) eq(whole.encoding.how, e.how, `${name}: how the encoding was found`);
  // the counts the page must say: as expected.json has them, every other count 0 (the page says each one that is not)
  const want = { ...newCounts() };
  for (const [key, v] of Object.entries(e.counts)) {
    if (key === 'renamed') continue;
    want[key] = typeof v === 'object' && !Array.isArray(v) ? { ...want[key], ...v } : v;
  }
  const got = { ...whole.counts, renamed: undefined, tables: undefined };
  eq({ ...got }, { ...want, renamed: undefined, tables: undefined }, `${name}: counts`);
  if (e.counts.renamed !== undefined) eq(whole.counts.renamed.length, e.counts.renamed, `${name}: renamed sheets counted`);
  for (const [key, v] of Object.entries(whole.counts)) if (typeof v === 'number' ? v : Array.isArray(v) ? v.length : Object.values(v).some((x) => x)) made.add(key);
  const { blob } = await xlsxOf(whole, { fflate, notes: ['Converted from ' + name], notesSheet: true });
  const out = path.join(OUT, name.replace(/\.(?:xls|xml)$/, '.xlsx'));
  fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
  pairs.push(`${name}=${out}`);
}
const judge = (list) => spawnSync('python3', ['-I', path.join(RES, 'check_fake.py'), path.join(DIR, 'expected.json'), ...list, '--notes'], { encoding: 'utf8', maxBuffer: 1 << 24 });
const j = judge(pairs);
const rep = JSON.parse(j.stdout || '{}');
eq([j.status, rep.same, rep.mismatches], [0, true, []], 'the judge: every copy as expected');
console.log(`judge: ${rep.files} files, ${rep.cellsSame}/${rep.cells} cells, ${rep.mergesSame}/${rep.merges} merged ranges, ${rep.sheetsSame}/${rep.sheets} sheet names, ${rep.extraCells} cells not expected, ${rep.formulas} formulas, ${rep.links} hyperlinks, ${rep.external} outside links; ${pieces} reads in pieces equal to the whole`);
fs.writeFileSync(path.join(DIR, 'judge.json'), j.stdout || '');

// every count of the reader is made by some file (so every sentence of the page is reached by a sample), but the one
// that is not a change (tables: the sheets themselves)
eq(Object.keys(newCounts()).filter((k) => !made.has(k) && k !== 'tables'), [], 'every count is made by a sample');

// the judge fails on broken copies: each change made with Python's zipfile on the copy of f01 and x01
{
  const mutate = (src, dst, part, re, to) => execFileSync('python3', ['-I', '-c', `import sys,zipfile,re
src,dst,part,pat,to=sys.argv[1:6]
zi=zipfile.ZipFile(src); zo=zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED)
n=0
for i in zi.infolist():
    d=zi.read(i.filename)
    if i.filename==part:
        t,k=re.subn(pat,to,d.decode('utf-8'),count=1); n+=k; d=t.encode('utf-8')
    zo.writestr(i.filename,d)
zo.close(); print(n)`, src, dst, part, re, to], { encoding: 'utf8' }).trim();
  const f01 = path.join(OUT, 'f01-html-kinds.xlsx'), x01 = path.join(OUT, 'x01-xml-types.xlsx');
  const CASES = [
    ['a text changed', f01, 'xl/sharedStrings.xml', '<t>Label</t>', '<t>Labe1</t>'],
    ['a merged range taken out', f01, 'xl/worksheets/sheet1.xml', '<mergeCell ref="B1:C1"/>', ''],
    ['a sheet renamed', f01, 'xl/workbook.xml', 'name="Table 1"', 'name="Table 9"'],
    ['a formula added', f01, 'xl/worksheets/sheet1.xml', '(<c r="B2"[^>]*>)', '\\1<f>1+1</f>'],
    ['a number changed', f01, 'xl/worksheets/sheet1.xml', '<v>1200</v>', '<v>1201</v>'],
    ['a date written as a number', x01, 'xl/worksheets/sheet1.xml', '<c r="A2" s="1">', '<c r="A2">'],
    ['a hyperlink added', x01, 'xl/worksheets/sheet1.xml', '</sheetData>', '</sheetData><hyperlinks><hyperlink ref="A1" location="Types!B1"/></hyperlinks>'],
  ];
  let caught = 0;
  for (const [what, src, part, re, to] of CASES) {
    const dst = path.join(OUT, `broken-${caught}.xlsx`);
    eq(mutate(src, dst, part, re, to), '1', `broken copy (${what}): the change was made`);
    const name = path.basename(src).replace(/\.xlsx$/, '.xls');
    const r = judge([`${name}=${dst}`]);
    if (r.status === 1 && JSON.parse(r.stdout).same === false) caught++; else eq(r.stdout, 'a failure', `the judge missed a broken copy: ${what}`);
  }
  eq(caught, CASES.length, 'the judge fails on every broken copy');
  console.log(`judge on broken copies: ${caught} of ${CASES.length} caught`);
}

// damaged copies: every made-up file cut short at 10 places and with 10 bytes changed at 10 seeds each: each read ends
// with a workbook or a refusal ({ error }), never with an exception (a fixed seed, so the run is the same every time)
{
  let seed = 20261205;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let reads = 0, books = 0, refusals = 0, threw = [];
  for (const name of Object.keys(EXP)) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
    const k = sniff(bytes.subarray(0, 4096));
    if (k.kind !== 'html' && k.kind !== 'xml2003') continue;
    const variants = [];
    for (let i = 1; i <= 10; i++) variants.push(bytes.subarray(0, Math.floor((bytes.length * i) / 11)));
    for (let i = 0; i < 10; i++) { const b = bytes.slice(); for (let j = 0; j < 10; j++) b[rnd(b.length)] = rnd(256); variants.push(b); }
    for (const v of variants) {
      reads++;
      try { const r = await readFake(v, k, { decoder, piece: 997 }); if (r.error) refusals++; else books++; } catch (e) { threw.push(`${name}: ${e && e.message}`); }
    }
  }
  eq(threw.slice(0, 5), [], 'damaged copies: no exception');
  console.log(`damaged copies: ${reads} read, ${books} gave a workbook, ${refusals} were refused, ${threw.length} threw`);
}

// a cut cell stays text: 12, 40,000 spaces, 99 is not the number 12 (nor 1 a true, nor a date), in a web page and in XML
{
  const enc = (t) => new TextEncoder().encode(t), run = ' '.repeat(40000), nb = '&#160;'.repeat(40000);
  const xmlCell = (type, v) => enc(`<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="${type}">${v}</Data></Cell></Row></Table></Worksheet></Workbook>`);
  for (const [what, bytes] of [['XML Number', xmlCell('Number', '12' + run + '99')], ['XML DateTime', xmlCell('DateTime', '2025-01-05T00:00:00' + run + 'x')], ['XML Boolean', xmlCell('Boolean', '1' + run + '0')], ['HTML', enc('<table><tr><td>12' + nb + '99</td></tr></table>')]]) {
    const b = await read(bytes, 65536), c = b.sheets[0].rows.get(0).cells[0];
    eq([c.t, c.v.length, b.counts.textCut, b.counts.mismatch, b.counts.dates, Object.values(b.counts.asText).reduce((a, x) => a + x, 0)], ['s', 32767, 1, 0, 0, 0], `${what}: a cut value is a text cell, counted as cut only`);
  }
}

// the cell rule the page states, on its examples: [text, kind or why]
for (const [t, want] of [['0', 'n'], ['-5', 'n'], ['1200', 'n'], ['3.25', 'n'], ['-0.5', 'n'], ['123456789012345', 'n'], ['1234567890123456', 'digits'], ['0.123456789012345', 'digits'],
  ['0123', 'zero'], ['00', 'zero'], ['1,234', 'comma'], ['1,5', 'comma'], ['1E5', 'exponent'], ['1.5e+3', 'exponent'], ['+5', 'formula'], ['+82 10', 'formula'], ['=1', 'formula'], ['@x', 'formula'],
  ['-abc', 'formula'], ['-1+2', 'formula'], ['-0', 'formula'], ['(1,234)', 'number'], ['1.', 'number'], ['.5', 'number'], ['1 234', 'number'], ['12%', 'number'], ['$5', 'number'], ['20 \u{20AC}', 'number'], ['5,00\u{20AC}', 'number'], ['20 kg', null], ['\u{20A9}1,000', 'number'],
  ['12/2', 'date'], ['2025-01-05', 'date'], ['1-2', 'date'], ['10:30', 'date'], ['abc', null], ['\u{A0}7\u{A0}', 'n'], [' 7 ', 'n']]) {
  const c = cellOf(t);
  eq(c.t === 'n' ? 'n' : c.why, want, `cell rule: ${JSON.stringify(t)}`);
  if (c.t === 's') eq(c.v, t, `cell rule: ${JSON.stringify(t)} kept as written`);
}
eq([numberOf('1.5E+3'), numberOf('12345678901234567').why, numberOf('abc').why, numberOf('1e400').why, numberOf('0.000000000000001234').t], [{ t: 'n', v: 1500 }, 'digits', 'type', 'type', 's'], 'XML numbers');
eq(['-0', '01', '-007', '0.5', ' 12 '].map((t) => { const k = numberOf(t); return k.t === 'n' ? k.v : k.why; }), ['type', 'zero', 'zero', 0.5, 12], 'XML numbers: -0 does not fit the type, 01 has a leading zero (not more than 15 digits)');
eq([trimWs(' \t\u{A0}a b\u{A0}\n'), trimWs(''), trimWs('\u{A0}\u{A0}'), trimWs('x')], ['a b', '', '', 'x'], 'spaces and U+00A0 taken off both ends');
{ // in a file: XML -0 counted as not fitting its type and 01 as a leading zero; an HTML cell of &nbsp; only left empty
  const enc = (t) => new TextEncoder().encode(t);
  const x = await read(enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="Number">-0</Data></Cell><Cell><Data ss:Type="Number">01</Data></Cell></Row></Table></Worksheet></Workbook>'), 65536);
  eq([x.counts.mismatch, x.counts.asText.zero, x.counts.asText.digits, x.sheets[0].rows.get(0).cells.map((c) => c.v)], [1, 1, 0, ['-0', '01']], 'XML: -0 and 01 kept as text and counted as what they are');
  const h = await read(enc('<table><tr><td>&nbsp;</td><td> &nbsp; &#160; </td><td>a</td></tr></table>'), 65536);
  eq(h.sheets[0].rows.get(0).cells.map((c) => (c ? c.v : null)), [null, null, 'a'], 'HTML: a cell of spaces and &nbsp; only is empty');
}
eq([serialOf('1899-12-31T00:00:00'), serialOf('1900-02-29T00:00:00'), serialOf('1899-12-30T00:00:00'), serialOf('10000-01-01T00:00:00'), serialOf('2025-01-05T24:00:00'), serialOf('2025-01-05')], [{ v: 0, form: 'time' }, null, null, null, null, null], 'XML dates the copy does not take as dates');

// the same serial numbers under time zones with daylight saving time (the reader uses no clock of the device)
{
  const code = `const m = await import(${JSON.stringify(path.join(ROOT, 'src/fake-xls-read.js'))}); const fs = await import('node:fs');
const b = new Uint8Array(fs.readFileSync(${JSON.stringify(path.join(DIR, 'x01-xml-types.xls'))}));
const book = await m.readFake(b, m.sniff(b.subarray(0, 4096)));
console.log(JSON.stringify([...book.sheets[0].rows.get(1).cells].map((c) => c && c.v)));`;
  const runs = ['UTC', 'America/New_York', 'Europe/Berlin', 'Australia/Sydney'].map((tz) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, TZ: tz } }).stdout.trim());
  ok(runs[0].startsWith('['), 'dates under time zones: ran ' + runs[0]);
  eq(runs, Array(4).fill(runs[0]), 'dates: the same serial numbers in UTC, New York, Berlin and Sydney');
  const want = EXP['x01-xml-types.xls'].sheets[0].cells;
  eq(JSON.parse(runs[1]).slice(0, 5), ['A2', 'B2', 'C2', 'D2', 'E2'].map((k) => want[k][1]), 'dates: the expected serial numbers in New York (2025-03-30T02:30 is kept as written too)');
}

// limits: each refused with its value; a smaller limit given to the reader shows the same path at a small size
{
  const enc = (s) => new TextEncoder().encode(s);
  const T = (cells) => `<table>${cells}</table>`;
  const cases = [
    ['cells', enc(T('<tr>' + '<td>1</td>'.repeat(11) + '</tr>')), { limits: { cells: 10 } }, 'too-big', 'limit:cells:10'],
    ['text', enc(T('<tr><td>' + 'x'.repeat(50) + '</td></tr>')), { limits: { textChars: 40 } }, 'too-big', 'limit:textChars:40'],
    ['memory', enc(T('<tr>' + '<td>1</td>'.repeat(100) + '</tr>')), { limits: { memory: 10000 } }, 'too-big', 'limit:memory:10000'],
    ['merged ranges', enc(T('<tr>' + '<td colspan=2>1</td>'.repeat(6) + '</tr>')), { limits: { parts: 5 } }, 'too-big', 'limit:parts:5'],
    ['spans', enc(T('<tr>' + '<td rowspan=3 colspan=50>1</td>'.repeat(5) + '</tr><tr><td>x</td></tr>')), { limits: { spans: 100 } }, 'too-big', 'limit:spans:100'],
    ['columns', enc(T('<tr>' + '<td colspan=1000>1</td>'.repeat(17) + '</tr>')), {}, 'excel-cols', '16384'],
    ['rows', enc(T('<tr></tr>'.repeat(1048576) + '<tr><td>x</td></tr>')), {}, 'excel-rows', '1048576'],
    ['XML rows', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row ss:Index="1048577"/></Table></Worksheet></Workbook>'), {}, 'excel-rows', '1048576'],
    ['XML merge down', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row ss:Index="1048576"><Cell ss:MergeDown="1"/></Row></Table></Worksheet></Workbook>'), {}, 'excel-rows', '1048576'],
    ['XML columns', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell ss:Index="16384" ss:MergeAcross="1"/></Row></Table></Worksheet></Workbook>'), {}, 'excel-cols', '16384'],
    ['tables', enc('<table><tr><td>1</td></tr></table>'.repeat(LIMITS.tables + 1)), {}, 'tables', String(LIMITS.tables)],
    ['depth', enc('<table><tr><td>'.repeat(LIMITS.depth + 1)), {}, 'deep', String(LIMITS.depth)],
    ['XML depth', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">' + '<a>'.repeat(LIMITS.xmlDepth)), {}, 'xml-deep', String(LIMITS.xmlDepth)],
    ['a long tag', enc('<table><tr><td title="' + 'a'.repeat(LIMITS.tag + 10)), {}, 'tag', String(LIMITS.tag)],
    ['an unknown encoding', enc('<?xml version="1.0" encoding="x-no-such"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"/>'), {}, 'encoding', 'x-no-such'],
    ['an undeclared prefix', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><q:a/></Workbook>'), {}, 'xml-broken', 'the prefix q is not declared'],
    ['an unknown entity', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="String">&nbsp;</Data></Cell></Row></Table></Worksheet></Workbook>'), {}, 'xml-broken', 'the reference &nbsp;'],
    ['another root', enc('<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Book xmlns="urn:schemas-microsoft-com:office:spreadsheet"/>'), {}, 'xml-other', 'Book'],
  ];
  for (const [what, bytes, opts, code, detail] of cases) {
    const r = await read(bytes, 1 << 20, opts);
    eq([r.error, r.detail], [code, detail], `limit: ${what}`);
  }
  // a file over a limit costs no more than the limit: refused before the rest is read (the rows case above read 9 MB)
  // a cell longer than the text kept of one cell (LIMITS.raw) is cut and counted once, in a web page and in XML
  for (const [what, bytes] of [['web page', enc('<table><tr><td>' + 'x'.repeat(LIMITS.raw + 10) + '</td><td>after</td></tr></table>')],
    ['XML', enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="String">' + 'x'.repeat(LIMITS.raw + 10) + '</Data></Cell><Cell><Data ss:Type="String">after</Data></Cell></Row></Table></Worksheet></Workbook>')]]) {
    const b = await read(bytes, 65536);
    const row = b.sheets[0].rows.get(0).cells;
    eq([b.counts.textCut, row[0].v.length, row[1].v], [1, 32767, 'after'], `${what}: a cell over the kept text is cut to 32,767 characters and counted once`);
  }
}

// names a plain object has too: an element, a namespace, an attribute and a document property named "constructor" or
// "__proto__" are parts like any other, counted by name
{
  const enc = (s) => new TextEncoder().encode(s), SS = 'urn:schemas-microsoft-com:office:spreadsheet', X = 'urn:schemas-microsoft-com:office:excel', O = 'urn:schemas-microsoft-com:office:office';
  const file = enc(`<?xml version="1.0"?><Workbook xmlns="${SS}" xmlns:ss="${SS}" xmlns:x="${X}" xmlns:o="${O}"><o:DocumentProperties><o:Title>T</o:Title><o:constructor>c</o:constructor><o:toString>t</o:toString></o:DocumentProperties>`
    + '<Worksheet ss:Name="S" constructor="1" __proto__="2"><Table><Row><Cell><Data ss:Type="String">a</Data></Cell><constructor xmlns="constructor"/></Row></Table><constructor/><x:constructor/><x:toString/><x:toString/><__proto__ xmlns="__proto__"/><hasOwnProperty xmlns="toString"/></Worksheet></Workbook>');
  const b = await read(file, 1 << 16);
  eq([b.error, b.sheets && b.sheets[0].rows.get(0).cells[0].v, b.props && b.props.title], [undefined, 'a', 'T'], 'names of a plain object: the file is read');
  eq(Object.entries(b.counts.parts).sort(), [['__proto__', 1], ['constructor', 3], ['hasOwnProperty', 1], ['toString', 2]], 'names of a plain object: each part counted by its name');
  eq([b.counts.rules, Object.entries(b.props)], [{ filter: 0, cf: 0, dv: 0, pivot: 0 }, [['title', 'T']]], 'names of a plain object: no rule and no property made of them');
  const page = await read(enc('<table constructor=1 __proto__=2><tr><td constructor=3 __proto__=4 colspan=2>a<constructor>b</constructor><__proto__>c</__proto__>&constructor;&__proto__;</td></tr></table>'), 1 << 16);
  eq([page.sheets[0].rows.get(0).cells[0].v, page.sheets[0].merges], ['ab<__proto__>c&constructor;&__proto__;', [[0, 0, 0, 1]]], 'names of a plain object in a web page: text and spans as they are (a tag starts with a letter, so <__proto__> is text)');
}

// a page that names no encoding: the pages of make_encodings.py (made up, a fixed seed), in 8 encodings, with a few words or
// signs and with 120 cells. encodings.csv holds how many of each kind the version before December 23, 2026 read right,
// and how many the one that wrote it did: no page may be read worse than before it, and no kind less often than either
{
  const { execFileSync: run } = await import('node:child_process');
  const pagesFile = path.join(DIR, 'encodings.json'), out = path.join(DIR, 'encodings-out.json');
  run('python3', ['-I', path.join(RES, 'make_encodings.py'), pagesFile], { stdio: 'ignore' });
  run(process.execPath, [path.join(RES, 'encodings.mjs'), pagesFile, out], { stdio: 'ignore' });
  const pages = JSON.parse(fs.readFileSync(pagesFile, 'utf8')), got = JSON.parse(fs.readFileSync(out, 'utf8'));
  const rows = fs.readFileSync(path.join(RES, 'encodings.csv'), 'utf8').trim().split('\n').slice(1).map((l) => /^"([^"]*)",([^,]*),(\w+),(.*)$/.exec(l)).filter((m) => m[1] !== 'all');
  eq([rows.length, rows.reduce((a, m) => a + +m[4].split(',')[0], 0)], [new Set(pages.map((p) => p.kind + p.size)).size, pages.length], 'encodings: a row for each kind and size');
  const worse = [];
  for (const [, kind, , size, nums] of rows) {
    const [all, before, now] = nums.split(',').map(Number), mine = pages.filter((p) => p.kind === kind && p.size === size), right = mine.filter((p) => got[p.name][0]).length;
    if (mine.length !== all || right < before || right < now || (size === 'long' && right !== all)) worse.push(`${kind}, ${size}: ${right} of ${all} (${before} before, ${now} in encodings.csv)`);
  }
  eq(worse, [], 'encodings: no kind read right less often, and every page of 120 cells right');
  // Korean tables that were read in another encoding for some hours on December 23, 2026 (Node's decoder of Korean lacks
  // CP949's extension, which none of these needs): a byte of no character, a character cut in two, a column of circled
  // digits, a column of two Han characters. tests/csv-read.test.mjs runs 8,368 such tables, as web pages too
  const korean = (cells, end = '') => `<table>${cells.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>${end}`;
  const names = [['이름', '주소'], ['홍길동', '서울특별시'], ['김영희', '부산광역시']], rest = (v) => Array.from({ length: 10 }, (_, i) => [i + 1, v(i)]);
  const shapes = [korean([...names, ['x', '\\x80']]), korean([...names, ['\\xbc_1', '']]), korean([['번호', '선택'], ...rest(() => '①②③④⑤')]), korean([['번호', '성별'], ...rest((i) => '男女'[i % 2])]), korean([['id', 'v'], ...rest(() => '①②③④⑤')]), korean([['id', 'v'], ...rest((i) => '男女'[i % 2])])];
  const made = JSON.parse(run('python3', ['-I', '-c', "import json,re,sys\nprint(json.dumps([re.sub(rb'\\\\x(..)',lambda m:bytes([int(m.group(1),16)]),t.encode('cp949')).hex() for t in json.loads(sys.argv[1])]))", JSON.stringify(shapes)], { encoding: 'utf8' }));
  const koreanRead = []; for (const b of made) koreanRead.push((await read(new Uint8Array(Buffer.from(b, 'hex')), 1 << 16)).encoding.enc);
  eq(koreanRead, made.map(() => 'euc-kr'), 'encodings: Korean with a broken byte, circled digits or Han characters stays Korean');
  // a wrong guess on a short page is said to be close, all but a few, and another encoding is named that reads other text
  eq(pages.filter((p) => !got[p.name][0] && !got[p.name][2]).length <= 13, true, 'encodings: a wrong guess is nearly always said to be close');
  eq(pages.filter((p) => p.encoding === 'utf-8' && got[p.name][2]).length, 0, 'encodings: UTF-8 is never said to be close');
  // the way out the sentence gives: the encoding named in a first line is the one used
  const p = pages.find((x) => x.kind === 'Cyrillic, by hand' && got[x.name][2] === 'windows-1251');
  const named = await read(new Uint8Array(Buffer.concat([Buffer.from('<meta charset="windows-1251">\n'), Buffer.from(p.html, 'base64')])), 1 << 16);
  eq([got[p.name][0], named.encoding, named.sheets[0].rows.get(0).cells[0].v], [false, { enc: 'windows-1251', how: 'declared', label: 'windows-1251' }, p.cells[0]], 'encodings: a first line with the encoding settles it');
  // text without an end or a tag: the look at the bytes stays in step with the length (one text of the first MiB is cut to 64 KiB)
  for (const unit of ['\u00a1', 'a\u00a1', '\u00fc', '\u00b0 1']) {
    const make = (n) => Uint8Array.from('<table><tr><td>x</td></tr></table>' + unit.repeat(n) + '<p>', (c) => c.charCodeAt(0)), t = (b) => { const s = process.cpuUsage(); return async () => { await read(b, 1 << 20); const u = process.cpuUsage(s); return (u.user + u.system) / 1000; }; };
    const ms = await t(make(1000000 / unit.length))();
    eq(ms < 3000, true, `encodings: 1,000,000 bytes of ${JSON.stringify(unit)} read in ${Math.round(ms)} ms of processor time`);
  }
}

// every string the page uses for these files exists, and every {placeholder} in it is one the page fills there
{
  const fakePart = pageSrc.slice(pageSrc.indexOf('function fakeRefusal'), pageSrc.indexOf('// The sentences of one file:'));
  ok(fakePart.length > 1000, 'the page script has fakeRefusal and fakeSentences');
  const direct = [...fakePart.matchAll(/T\.(xx[A-Za-z0-9_]+)/g)].map((m) => m[1]);
  const built = [...Object.keys(newCounts().asText).map((k) => 'xxAs_' + k), ...['script', 'picture', 'frame', 'style'].flatMap((k) => ['xxRunOne_' + k, 'xxRun_' + k]),
    ...['cells', 'rows', 'parts', 'textChars', 'spans', 'memory'].map((k) => 'xxFakeLimit_' + k), 'xxFake_tables', 'xxFake_deep', 'xxFake_xmldeep', 'xxFake_tag'];
  const keys = [...new Set([...direct, ...built])];
  eq(keys.filter((k) => !(k in S)), [], 'every string the page names for these files exists');
  const FILLED = new Set(['file', 'n', 'list', 'kind', 'rename', 'other', 'label', 'enc', 'out', 'sheets', 'cells', 'done', 'total', 'named', 'root']);
  eq(keys.flatMap((k) => [...(S[k] || '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((p) => !FILLED.has(p)).map((p) => `${k}:{${p}}`)), [], 'every placeholder is one the page fills');
  eq(['xxReadingBytes', 'xxDoneFakeHtml', 'xxDoneFakeXml', 'xxFileHeadFake', 'xxMhtml', 'xxOtherXml'].filter((k) => !(k in S)), [], 'the result line, the head of the notes, the progress line and the named kinds exist');
  // every count of the reader has a sentence: named in fakeSentences as c.<key>, or in its lists of keys
  const named = new Set([...fakePart.matchAll(/\bc\.([a-zA-Z]+)/g)].map((m) => m[1]));
  for (const m of fakePart.matchAll(/\[\['([a-zA-Z]+)'/g)) named.add(m[1]);
  for (const k of ['scripts', 'pictures', 'frames', 'styleSheets']) if (fakePart.includes(`'${k}'`)) named.add(k);
  eq(Object.keys(newCounts()).filter((k) => !named.has(k) && k !== 'tables'), [], 'every count of the reader has a sentence on the page');
}

// linear time (tests/timing.mjs: processor time, 1,000,000 -> 3,000,000 characters, ratio under 5; at 100,000 most
// reads took under the 20 ms floor and were not compared)
{
  const { linear } = await import(path.join(ROOT, 'tests/timing.mjs'));
  const enc = (s) => new TextEncoder().encode(s);
  const html = (body) => enc('<html><body><table>' + body);
  const xml = (body) => enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="String">' + body);
  const XH = '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:x="urn:schemas-microsoft-com:office:excel">';
  const CASES = [
    ['< that starts no tag', (n) => html('<tr><td>' + '< '.repeat(n))],
    ['& that ends no reference', (n) => html('<tr><td>' + '&'.repeat(n))],
    ['a comment that is not closed', (n) => html('<!--' + '-'.repeat(n))],
    ['a script that is not closed', (n) => html('<script>' + '</scrip'.repeat(n / 7))],
    ['cells, one per row', (n) => html('<tr><td>1</td></tr>'.repeat(n / 18))],
    ['rowspans down a column', (n) => html('<tr><td rowspan=2>1</td><td>2</td></tr>'.repeat(n / 40))],
    ['a cell of <br>', (n) => html('<tr><td>' + '<br>'.repeat(n / 4))],
    ['text outside the tables', (n) => enc('<p>a <b>b</b></p>'.repeat(n / 18) + '<table><tr><td>1</td></tr></table>')],
    ['captions', (n) => enc('<table><caption>a<tr><td>1</table>'.repeat(900) + '<p>' + 'x '.repeat(n / 2))],
    ['a title that is not closed', (n) => enc('<table><tr><td>1</table><title>' + '</titl '.repeat(n / 7))],
    ['tables in a cell', (n) => html('<tr><td>' + '<table><tr><td>x</td></tr></table>'.repeat(n / 34))],
    ['XML references', (n) => xml('&#65;'.repeat(n / 5) + '</Data></Cell></Row></Table></Worksheet></Workbook>')],
    ['XML cells', (n) => enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table>' + '<Row><Cell><Data ss:Type="Number">1</Data></Cell></Row>'.repeat(n / 54) + '</Table></Worksheet></Workbook>')],
    // many that open and as many ends that fit none of them, and one name many times (a stack searched for each end, or a
    // list for each name, takes the square of them); what may be open at once has a limit (LIMITS.depth, xmlDepth), so
    // there the shape is that many levels over and over
    ['blocks opened, ends of another', (n) => html('<tr><td>' + '<div>'.repeat(n / 12) + '</span>'.repeat(n / 12))],
    ['blocks opened, ends of another block', (n) => html('<tr><td>' + '<div>'.repeat(n / 9) + '</p>'.repeat(n / 9))],
    ['cells opened, ends of another part', (n) => html('<tr>' + '<td>'.repeat(n / 200) + '</caption>'.repeat(n / 11))],
    ['ends of cells never opened', (n) => html('</td>'.repeat(n / 5))],
    ['rows opened, ends of table bodies', (n) => html('<tr>'.repeat(n / 12) + '</tbody>'.repeat(n / 12))],
    ['tables 60 deep, ends of cells', (n) => enc(('<table><tr><td>'.repeat(60) + '</th>'.repeat(60) + '</table>'.repeat(60)).repeat(n / 1680 / 8).concat('<p>' + 'x '.repeat(n / 4)))],
    ['ends of tables never opened', (n) => enc('<table><tr><td>1</td></tr></table>' + '</table>'.repeat(n / 8))],
    ['lists opened in no table, ends of another', (n) => enc('<select>'.repeat(n / 17) + '</option>'.repeat(n / 17) + '<table><tr><td>1</table>')],
    ['titles opened, their end never', (n) => enc('<table><tr><td>1</table>' + '<title></titlex>'.repeat(n / 16))],
    ['captions over and over in one table', (n) => html('<caption>a</caption>'.repeat(n / 20) + '<tr><td>1')],
    ['one attribute name over and over', (n) => html(('<tr><td ' + 'colspan=1 '.repeat(n / 100) + '>1').repeat(10))],
    ['other attribute names, each once', (n) => html(('<tr><td ' + Array.from({ length: n / 100 }, (_, k) => 'a' + k + '=1 ').join('') + '>1').repeat(10))],
    ['XML levels, 200 deep, over and over', (n) => enc(XH + ('<x>'.repeat(200) + '</x>'.repeat(200)).repeat(n / 1400) + '</Workbook>')],
    ['XML levels with a prefix of their own', (n) => enc(XH + ('<p:x xmlns:p="u">'.repeat(200) + '</p:x>'.repeat(200)).repeat(n / 4600) + '</Workbook>')],
    ['XML prefixes in the first element, a prefix on each level', (n) => enc(XH.slice(0, -1) + Array.from({ length: n / 40 }, (_, k) => ` xmlns:n${k}="u"`).join('').slice(0, 1000000) + '>' + '<y xmlns:q="u"/>'.repeat(n / 32) + '</Workbook>')],
    ['XML one attribute name over and over', (n) => enc(XH + '<Worksheet ss:Name="S"><Table>' + ('<Row><Cell ' + 'ss:StyleID="a" '.repeat(n / 150) + '/></Row>').repeat(10) + '</Table></Worksheet></Workbook>')],
    ['XML one named range over and over', (n) => enc(XH + '<Names>' + '<NamedRange ss:Name="a" ss:RefersTo="=1"/>'.repeat(n / 42) + '</Names></Workbook>')],
    ['XML one unknown part over and over', (n) => enc(XH + '<Worksheet ss:Name="S"><Table></Table>' + '<Odd xmlns="urn:schemas-microsoft-com:office:excel"/>'.repeat(n / 53) + '</Worksheet></Workbook>')],
    ['XML unknown parts, each name once', (n) => enc(XH + '<Worksheet ss:Name="S"><Table></Table>' + Array.from({ length: n / 20 }, (_, k) => `<x:Odd${k}/>`).join('') + '</Worksheet></Workbook>')],
    ['XML one merged range over and over', (n) => enc(XH + '<Worksheet ss:Name="S"><Table>' + '<Row ss:Index="1"><Cell ss:Index="1" ss:MergeAcross="3" ss:MergeDown="3"/></Row>'.repeat(n / 80) + '</Table></Worksheet></Workbook>')],
  ];
  // one long run that does not end the cell (the shape a /^\s+|\s+$/ or [0-9,]*,[0-9,]* expression takes the square of):
  // 300 cells (XML: 1,000, read faster) of about n characters each (a cell holds 32,767, so n is 10,000 -> 30,000; a run at the start too, so the
  // fixed code also does work in step with n), in a web page and in XML Number,
  // DateTime and Boolean values; and the cell rules called on one value of 1,000,000 -> 3,000,000 characters
  const many = (cell) => (n) => html('<tr>' + `<td>${cell(n)}</td>`.repeat(300));
  const xmlMany = (type, v) => (n) => enc('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row>' + `<Cell><Data ss:Type="${type}">${v(n)}</Data></Cell>`.repeat(1000) + '</Row></Table></Worksheet></Workbook>');
  const LONG = [
    ['HTML cells: 1, U+00A0 run, x', many((n) => '\u{A0}'.repeat(n / 2) + '1' + '\u{A0}'.repeat(n / 2) + 'x')],
    ['HTML cells: 1, comma run, x', many((n) => '1' + ','.repeat(n) + 'x')],
    ['XML Number: 1, space run, x', xmlMany('Number', (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x')],
    ['XML Number: 1, comma run, x', xmlMany('Number', (n) => ' '.repeat(n / 2) + '1' + ','.repeat(n / 2) + 'x')],
    ['XML DateTime: 1, space run, x', xmlMany('DateTime', (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x')],
    ['XML Boolean: 1, space run, x', xmlMany('Boolean', (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x')],
  ];
  const said = [];
  for (const [what, make] of LONG) {
    const r = await linear((c, m) => ok(c, m), { name: `read: ${what}`, sizes: [10000, 30000], make: (n) => { const b = make(n); return () => read(b, 1 << 16); } });
    said.push(`${what} ${r.compared ? r.ratio.toFixed(1) : 'under the floor'}`);
  }
  for (const [what, f, v] of [['cellOf, U+00A0 run', cellOf, (n) => '\u{A0}'.repeat(n / 2) + '1' + '\u{A0}'.repeat(n / 2) + 'x'], ['cellOf, comma run', cellOf, (n) => '1' + ','.repeat(n) + 'x'], ['numberOf, space run', numberOf, (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x'], ['serialOf, space run', serialOf, (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x'], ['trimWs, space run', trimWs, (n) => ' '.repeat(n / 2) + '1' + ' '.repeat(n / 2) + 'x']]) {
    const r = await linear((c, m) => ok(c, m), { name: what, sizes: [1000000, 3000000], make: (n) => { const t = v(n); return () => { for (let k = 0; k < 20; k++) f(t); }; } });
    said.push(`${what} ${r.compared ? r.ratio.toFixed(1) : 'under the floor'}`);
  }
  for (const [what, make] of CASES) {
    const r = await linear((c, m) => ok(c, m), { name: `read: ${what}`, sizes: [1000000, 3000000], make: (n) => { const b = make(n); return () => read(b, 1 << 16); } });
    said.push(`${what} ${r.compared ? r.ratio.toFixed(1) : 'under the floor'}`);
  }
  console.log('linear time (ratio 1,000,000 -> 3,000,000): ' + said.join('; '));
}

console.log(`fake-xls: ${files} files converted and judged; ${pass} checks pass, ${fail} fail`);
fs.rmSync(DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
