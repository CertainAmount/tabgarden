// XLS to XLSX in Node: the workbook reader in src/sheet-read/ must be the engine's files unchanged; then every test
// workbook of research/xls-to-xlsx (made into a temporary folder by make_hostile.mjs, with the xlwt files of
// improve/data/2026-12-02-xls-xlsx/dev) is converted with the page's code and the copy is checked:
//   - every cell read back from the copy (this engine's .xlsx reader) has the type and value the .xls reader gave;
//   - the ZIP is read by Python's zipfile with every CRC checked;
//   - in the XML itself: serial 60 (1900-02-29) stays 60, control characters and a literal _x0041_ are escaped,
//     formula text equals what was written into the xlwt file (formulas.json), a javascript: link is not in it;
//   - h16 to h21 and report.xls: what make_hostile.mjs wrote by hand that each copy must hold and the page must count
//     (expected-copy.json); and research/xls-to-xlsx/check_records.py, which has a reader and a record table of its own,
//     agrees with every count and finds every name and sheet the copies' formulas use;
//   - the "Conversion notes" sheet is there only when something was left out, and every count of the reader has a
//     sentence on the page (the page's own sentence function is not imported: the strings are checked for keys);
//   - escaping and writing grow linearly with the input (time ratio 100,000 -> 300,000).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/sheet-read');
let pass = 0, fail = 0;
const eq = (a, b, what) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log(`FAIL ${what}: ${JSON.stringify(a)?.slice(0, 300)} vs ${JSON.stringify(b)?.slice(0, 300)}`); } };

const copies = fs.readdirSync(path.join(ROOT, 'src/sheet-read')).sort();
eq(copies, fs.readdirSync(path.join(ENGINE, 'src')).sort(), 'src/sheet-read holds the engine\'s files');
for (const f of copies) eq(fs.readFileSync(path.join(ROOT, 'src/sheet-read', f)).equals(fs.readFileSync(path.join(ENGINE, 'src', f))), true, `src/sheet-read/${f} = engines/sheet-read/src/${f}`);

const { readBook } = await import(path.join(ROOT, 'src/sheet-read/xls-book.js'));
const { open, readSheet } = await import(path.join(ROOT, 'src/sheet-read/index.js'));
const { xlsxOf, prepare, xText } = await import(path.join(ROOT, 'src/xls-xlsx-write.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
const TOOLS = (await import(path.join(ROOT, 'tools.mjs'))).TOOLS;
const S = TOOLS.find((t) => t.id === 'xls-to-xlsx').strings.en;
const pageSrc = fs.readFileSync(path.join(ROOT, 'src/tools/xls-to-xlsx.js'), 'utf8');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xx-node-'));
execFileSync(process.execPath, [path.join(ROOT, 'research/xls-to-xlsx/make_hostile.mjs'), DIR], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DIR, 'expected-copy.json'), 'utf8'));
const formulas = JSON.parse(fs.readFileSync(path.join(DIR, 'formulas.json'), 'utf8'));
const unzip = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"parts":{n:z.read(n).decode("utf-8") for n in z.namelist()}}))'], { input: buf, maxBuffer: 1 << 28 }).toString());

const REFUSED = { 'h14-styles.xls': 'too-big', 'h15-same-sheet.xls': 'too-big', 'h01-password.xls': 'encrypted', 'h02-excel95.xls': 'unsupported', 'h03-web-page.xls': 'unsupported', 'h04-xml-2003.xls': 'unsupported', 'h05-tabs.xls': 'not-a-spreadsheet', 'h06-empty.xls': 'empty', 'h07-really-xlsx.xls': 'not-xls', 'h08-cut.xls': 'damaged' };
let cellsAll = 0, cellsSame = 0, files = 0;
for (const n of fs.readdirSync(DIR).filter((x) => x.endsWith('.xls') && x !== 'h11-limit.xls').sort()) { // h11 (3,000,000 cells): the browser checks
  const bytesIn = new Uint8Array(fs.readFileSync(path.join(DIR, n)));
  const book = await readBook(bytesIn, { copy: true }); // as the page's worker reads it
  if (REFUSED[n]) { eq(book.error, REFUSED[n], n + ': refused'); continue; }
  eq(book.error, undefined, n + ': read');
  if (book.error) continue;
  files++;
  prepare(book);
  const left = book.counts.formulaValues.size + book.counts.objects.size + book.counts.comments + book.counts.sheetsLeft.size;
  const notes = left ? ['x'] : [];
  const { blob } = await xlsxOf(book, { fflate, notes, notesSheet: true });
  const buf = Buffer.from(await blob.arrayBuffer());
  const z = unzip(buf);
  eq(z.bad, null, n + ': every CRC of the copy');
  const wb = z.parts['xl/workbook.xml'];
  eq(/Conversion notes/.test(wb), notes.length > 0, n + ': a notes sheet only when something was left out');
  // the copy read back cell by cell
  const back = await open(buf);
  eq(back.error, undefined, n + ': the copy opens');
  for (const [k, s] of book.sheets.entries()) {
    const r = await readSheet(back, k, { display: false });
    eq(back.sheets[k].name, s.name, `${n}: sheet ${k} name`);
    const got = new Map();
    for (const row of r.rows) row.cells.forEach((c, j) => { if (c) got.set(`${row.row - 1},${j}`, c); });
    for (const [ri, row] of s.rows) row.cells.forEach((c, j) => {
      if (!c || c.t === 'z') return;
      cellsAll++;
      const g = got.get(`${ri},${j}`);
      const want = c.t === 's' ? ['s', c.v] : c.t === 'b' ? ['b', c.v] : c.t === 'e' ? ['e', c.v] : ['n', c.v];
      const have = g && [g.t === 'd' ? 'n' : g.t, g.v];
      if (JSON.stringify(want) === JSON.stringify(have) || (c.t === 's' && c.v === '' && !g)) cellsSame++;
      else if (fail < 30) eq(have, want, `${n} ${s.name} ${ri}:${j}`);
      if (c.f !== undefined || c.arrMember) eq(!!(g && g.f), !!c.f, `${n} ${s.name} ${ri}:${j}: formula marked`);
    });
  }
  if (n === 'x01-values.xls') {
    const x = z.parts['xl/sharedStrings.xml'];
    eq([x.includes('ctl_x0001__x0002_char'), x.includes('_x005F_x0041_ stays as written')], [true, true], n + ': control characters and _x0041_ escaped');
    eq(x.includes('x'.repeat(32767)), true, n + ': a 32,767-character cell whole');
  }
  if (n === 'x08-cr.xls') {
    const x = z.parts['xl/sharedStrings.xml'], sh = z.parts['xl/worksheets/sheet1.xml'];
    eq(['a&#13;\nb', 'a&#13;b', '>&#13;</t>'].map((t) => x.includes(t)), [true, true, true], n + ': CR written as &#13; (a CR as written would be read as LF)');
    eq(/<c r="B1"[^>]*><f>"_x0041_"&amp;"b"<\/f>/.test(sh), true, n + ': a literal _x0041_ in formula text is not escaped (no _xHHHH_ rule in formulas)');
    eq([/<c r="B2"[^>]*><f>/.test(sh), /<c r="B3"[^>]*><f>HYPERLINK\("https:\/\/example.com\/","ok"\)<\/f>/.test(sh), [...book.counts.formulaValues]], [false, true, [['unsafe-link', 1]]], n + ': HYPERLINK to javascript: kept as its value, to https: as a formula');
    eq([/<oddHeader>&amp;C&amp;P<\/oddHeader>/.test(sh), /<oddFooter>&amp;C&amp;F of &amp;N<\/oddFooter>/.test(sh)], [true, true], n + ': header and footer without a section code written as the centre section');
  }
  if (n === 'h12-links.xls') {
    const rels = z.parts['xl/worksheets/_rels/sheet1.xml.rels'] || '';
    const targets = [...rels.matchAll(/Target="([^"]*)"/g)].map((m) => m[1]);
    eq(targets, ['file:///C:/data/a.xls', '\\\\server\\share\\a.xls', 'https://example.com/', 'report.xls'], n + ': only web, file and relative link targets in the copy');
    eq(targets.some((t) => /script|&#|_x00/i.test(t)), false, n + ': no javascript: in any form, no escaped control character');
    eq([book.counts.linksUnsafe, book.counts.linksFile, book.counts.namedStyles], [6, 2, 1], n + ': links left out, file links and named styles counted');
  }
  if (n === 'x02-dates.xls') eq(/<c r="A5"[^>]*><v>60<\/v><\/c>/.test(z.parts['xl/worksheets/sheet1.xml']), true, n + ': serial 60 (1900-02-29) kept as 60');
  if (n === 'x03-1904.xls') eq(/<workbookPr date1904="1"\/>/.test(wb), true, n + ': 1904 date system');
  if (n === 'x04-formulas.xls') {
    const sheetNo = book.sheets.findIndex((s) => s.name === 'Formulas') + 1;
    const xml = z.parts[`xl/worksheets/sheet${sheetNo}.xml`];
    const unx = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    let same = 0;
    for (const [cell, f] of Object.entries(formulas.Formulas)) { const m = new RegExp(`<c r="${cell}"[^>]*><f>([^<]*)</f>`).exec(xml); if (m && unx(m[1]) === f) same++; else eq(m && unx(m[1]), f, `${n} ${cell}`); }
    eq(same, Object.keys(formulas.Formulas).length, n + ': formula text as written into the file');
  }
  if (n === 'x05-layout.xls') {
    const xml = z.parts['xl/worksheets/sheet1.xml'];
    eq([/<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"\/>/.test(xml), /<mergeCell ref="D5:F6"\/>/.test(xml), /<col min="5" max="5" width="[0-9.]+" hidden="1"/.test(xml), /<row r="4" ht="40" customHeight="1">/.test(xml), /<row r="7" hidden="1">/.test(xml)], [true, true, true, true, true], n + ': frozen pane, merge, hidden column, row height, hidden row');
    eq(/<sheet name="Hidden sheet" sheetId="2" state="hidden"/.test(wb), true, n + ': hidden sheet');
    eq(/<b\/>.*<sz val="14"\/><color rgb="FFFF0000"\/><name val="Arial"\/>/.test(z.parts['xl/styles.xml']) && /patternType="solid"><fgColor rgb="FFFFFF00"\/>/.test(z.parts['xl/styles.xml']), true, n + ': bold red 14 pt font, yellow fill');
  }
  if (n === 'h09-left-out.xls') {
    eq(/javascript/i.test(JSON.stringify(z.parts)), false, n + ': no javascript: link in the copy');
    eq(/Target="https:\/\/example.com\/" TargetMode="External"/.test(z.parts['xl/worksheets/_rels/sheet1.xml.rels'] || ''), true, n + ': the web link kept');
    eq([book.counts.shownFirst, /<sheet name="Data_2024" sheetId="1" r:id/.test(wb), /<sheet name="Notes" sheetId="2" state="hidden"/.test(wb)], [1, true, true], n + ': every sheet was hidden: the first one shown, the other stays hidden');
    eq([book.counts.linksLeft, book.counts.linksUnsafe, [...book.counts.formulaValues].sort(), [...book.counts.sheetsLeft], book.counts.comments, book.counts.condFormats, book.counts.validations], [1, 1, [['external', 1], ['macro-function', 1]], [['chart', 1]], 1, 1, 1], n + ': counted');
  }
}
eq(cellsSame, cellsAll, 'cells read back from the copies');
// h16 to h21 and report.xls: what the copy must hold and the page must count, written by hand next to the files
{
  const unx = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
  const obj = (m) => Object.fromEntries([...m].sort((a, b) => (a[0] < b[0] ? -1 : 1))), sorted = (o) => obj(Object.entries(o));
  eq(Object.keys(EXP).length, 7, 'seven files with an expected copy');
  for (const [n, want] of Object.entries(EXP)) {
    const book = await readBook(new Uint8Array(fs.readFileSync(path.join(DIR, n))), { copy: true });
    prepare(book);
    const { blob } = await xlsxOf(book, { fflate, notes: ['x'], notesSheet: true });
    const { parts } = unzip(Buffer.from(await blob.arrayBuffer())), c = book.counts, wb = parts['xl/workbook.xml'];
    const sheetXml = (name) => parts[`xl/worksheets/sheet${book.sheets.findIndex((s) => s.name === name) + 1}.xml`];
    for (const [sheet, cells] of Object.entries(want.formulas || {})) {
      const got = Object.fromEntries([...sheetXml(sheet).matchAll(/<c r="([A-Z]+[0-9]+)"[^>]*><f[^>]*>([^<]*)<\/f>/g)].map((m) => [m[1], unx(m[2])]));
      eq(sorted(got), sorted(cells), `${n} ${sheet}: the formulas of the copy, and no others`);
    }
    if (want.reasons) eq(obj(c.formulaValues), sorted(want.reasons), n + ': why the others are values');
    if (want.names) eq([...wb.matchAll(/<definedName name="([^"]*)"/g)].map((m) => m[1]), want.names, n + ': the defined names of the copy');
    if (want.namesLeft) eq(obj(c.namesLeft), sorted(want.namesLeft), n + ': the names left out');
    if (want.parts) eq(obj(c.parts), sorted(want.parts), n + ': the parts left out');
    if (want.objects) eq(obj(c.objects), sorted(want.objects), n + ': the objects left out');
    if (want.unknown) eq(obj(c.unknown), want.unknown, n + ': records of a kind the reader has no name for');
    if (want.sheetsLeft) eq(c.sheetsLeftNames.map((x) => x.name), want.sheetsLeft, n + ': the sheets left out, by name');
    for (const k of ['externalLinks', 'ddeLinks', 'damaged', 'phonetic', 'filters', 'localDates', 'formatsUnknown', 'notNumbers']) if (k in want) eq(c[k], want[k], `${n}: ${k}`);
    for (const [sheet, codes] of Object.entries(want.formats || {})) {
      const st = parts['xl/styles.xml'], codeOf = Object.fromEntries([...st.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)].map((m) => [m[1], unx(m[2])]));
      const xfs = [...st.slice(st.indexOf('<cellXfs')).matchAll(/<xf numFmtId="(\d+)"/g)].map((m) => m[1]);
      eq([...sheetXml(sheet).matchAll(/<c r="[A-Z]+[0-9]+"(?: s="(\d+)")?/g)].map((m) => codeOf[xfs[m[1] || 0]] ?? +xfs[m[1] || 0]), codes, `${n} ${sheet}: the format of each cell`);
    }
    for (const [part, pieces] of Object.entries(want.xml || {})) for (const p of pieces) eq((parts[part] || '').includes(p), true, `${n} ${part}: ${p}`);
    if (want.parts && want.xml) eq(/Of the view|left="3"|id="9"/.test(sheetXml('Parts')), false, n + ': the header, margins and page breaks of a custom view are not the sheet\'s');
  }
  // an independent reader of the same files and copies
  const list = fs.readdirSync(DIR).filter((x) => x.endsWith('.xls') && !['h10', 'h11', 'h14', 'h15'].includes(x.slice(0, 3))).map((x) => path.join(DIR, x));
  const dump = execFileSync(process.execPath, [path.join(ROOT, 'research/xls-to-xlsx/records.mjs'), path.join(DIR, 'copies'), ...list], { maxBuffer: 1 << 26 });
  fs.writeFileSync(path.join(DIR, 'dump.json'), dump);
  const judge = (file) => { try { return JSON.parse(execFileSync('python3', ['-I', path.join(ROOT, 'research/xls-to-xlsx/check_records.py'), file], { encoding: 'utf8' })); } catch (e) { return JSON.parse(e.stdout); } };
  const judged = judge(path.join(DIR, 'dump.json'));
  eq(judged.different, [], 'check_records.py: nothing differs');
  eq(judged.files >= 13 && judged.kinds >= 100, true, `check_records.py saw ${judged.files} files and ${judged.kinds} kinds of record`);
  // and it fails on broken copies and counts: each a change to one file's copy, or to what the page counted
  const all = JSON.parse(dump), of = (n) => Object.keys(all).find((f) => f.endsWith(path.sep + n));
  const CASES = [
    ['a number changed', 'report.xls', 'xl/worksheets/sheet1.xml', '<v>3250</v>', '<v>3251</v>', /another value/],
    ['a text changed', 'report.xls', 'xl/sharedStrings.xml', 'January', 'Januari', /another value/],
    ['a cell taken out', 'report.xls', 'xl/worksheets/sheet1.xml', '<c r="C4"[^>]*><v>950</v></c>', '', /cells with a value/],
    ['a date format changed', 'report.xls', 'xl/styles.xml', 'dd/mm/yyyy', 'mm/dd/yyyy', /number format/],
    ['a name taken out', 'h16-newer-functions.xls', 'xl/workbook.xml', '<definedName name="Rate".*?</definedName>', '', /a name that is not in the copy/],
    ['a sheet renamed', 'h20-local-names.xls', 'xl/workbook.xml', 'name="Q1"', 'name="Q2"', /a sheet that is not in the copy/],
    ['the quotes of a sheet name taken out', 'h20-local-names.xls', 'xl/worksheets/sheet2.xml', "'My Sheet'!rate", 'My Sheet!rate', /not in the copy/],
    ['a prefix taken out', 'h16-newer-functions.xls', 'xl/worksheets/sheet1.xml', '_xlfn.XLOOKUP', 'XLOOKUP', /a function/],
    ['the prefix of a function that is a macro command too taken out', 'h16-newer-functions.xls', 'xl/worksheets/sheet1.xml', '_xlfn\\._xlws\\.SORT', 'SORT', /a function/],
    ['a name _xlfn.IFERROR put in', 'h16-newer-functions.xls', 'xl/workbook.xml', '<definedNames>', '<definedNames><definedName name="_xlfn.IFERROR" hidden="1">#NAME?</definedName>', /starts with _xl/],
    ['the title changed', 'h17-parts.xls', 'docProps/core.xml', 'Budget 2003', 'Budget', /the title/],
  ];
  const broken = path.join(DIR, 'broken.json');
  const breakCopy = (n, part, re, to) => {
    const copy = path.join(DIR, 'broken.xlsx');
    const k = execFileSync('python3', ['-I', '-c', 'import sys,zipfile,re\nsrc,dst,part,pat,to=sys.argv[1:6]\nzi=zipfile.ZipFile(src); zo=zipfile.ZipFile(dst,"w",zipfile.ZIP_DEFLATED); n=0\nfor i in zi.infolist():\n    d=zi.read(i.filename)\n    if i.filename==part:\n        t,k=re.subn(pat,lambda m: to,d.decode("utf-8"),count=1); n+=k; d=t.encode("utf-8")\n    zo.writestr(i.filename,d)\nzo.close(); print(n)', all[of(n)].copy, copy, part, re, to], { encoding: 'utf8' }).trim();
    fs.writeFileSync(broken, JSON.stringify({ [of(n)]: { ...all[of(n)], copy } }));
    return k;
  };
  for (const [what, n, part, re, to, why] of CASES) {
    const k = breakCopy(n, part, re, to), r = judge(broken);
    eq([k, r.same, r.different.some((x) => why.test(x))], ['1', false, true], `check_records.py on a broken copy: ${what}`);
  }
  // a second reader, with its own tokens: the names of the sheets, the merged ranges and the text of the formulas
  const texts = (file) => { const r = spawnSync('python3', ['-I', path.join(ROOT, 'research/xls-to-xlsx/check_formulas.py'), file], { encoding: 'utf8' }); if (r.status > 1 || !r.stdout) throw new Error(r.stderr); return { status: r.status, ...JSON.parse(r.stdout) }; };
  const held = texts(path.join(DIR, 'dump.json'));
  eq([held.status, held.different], [0, []], 'check_formulas.py: nothing differs');
  eq([held.files, held['texts compared'] >= 45, held['merged ranges'] >= 3], [judged.files, true, true], `check_formulas.py compared ${held['texts compared']} formulas and ${held['merged ranges']} merged ranges`);
  for (const [what, n, part, re, to, why] of [
    ['a reference changed', 'report.xls', 'xl/worksheets/sheet1.xml', 'SUM\\(C3:C5\\)', 'SUM(C3:C4)', /another formula/],
    ['a reference that moves with its cell made fixed', 'h16-newer-functions.xls', 'xl/worksheets/sheet1.xml', 'IFERROR\\(A1', 'IFERROR($A1', /another formula/],
    ['a number in a formula changed', 'report.xls', 'xl/worksheets/sheet1.xml', 'C6/3', 'C6/4', /another formula/],
    ['a merged range changed', 'report.xls', 'xl/worksheets/sheet1.xml', 'ref="A1:C1"', 'ref="A1:B1"', /merged ranges/],
    ['a sheet renamed', 'report.xls', 'xl/workbook.xml', 'name="Lists"', 'name="List"', /the name of sheet 2/],
  ]) {
    const k = breakCopy(n, part, re, to), r = texts(broken);
    eq([k, r.status, r.different.some((x) => why.test(x))], ['1', 1, true], `check_formulas.py on a broken copy: ${what}`);
  }
  for (const [what, change] of [['a chart not counted', (c) => { delete c.objects.chart; }], ['a part not counted', (c) => { delete c.parts.table; }], ['an unknown kind not reported', (c) => { c.unknown = {}; }], ['a left-out sheet not named', (c) => { c.sheetsLeftNames.pop(); }]]) {
    const f = of('h17-parts.xls'), counts = JSON.parse(JSON.stringify(all[f].counts)); change(counts);
    fs.writeFileSync(broken, JSON.stringify({ [f]: { ...all[f], counts } }));
    eq(judge(broken).same, false, `check_records.py on a wrong count: ${what}`);
  }
}
console.log(`copies: ${files} files, ${cellsSame}/${cellsAll} cells read back equal`);

// every count of the reader has a sentence: the keys the page builds from counts exist in its strings
const keys = [...new Set([...pageSrc.matchAll(/T\.(xx[A-Za-z0-9_]+)/g)].map((m) => m[1]))];
eq(keys.filter((k) => !(k in S)), [], 'every string the page names exists');
for (const k of ['external', 'macro-function', 'function', 'newer-function', 'data-table', 'long', 'characters', 'sheet-left-out', 'damaged', 'token', 'shared', 'addin-function', 'name-left-out', 'pivot', 'connection', 'web-function', 'dde', 'unsafe-link']) eq(('xxWhy_' + k) in S, true, 'a reason sentence for ' + k);
for (const k of ['chart', 'macro', 'vba', 'other', 'missing']) eq(('xxSheetOne_' + k) in S && ('xxSheets_' + k) in S, true, 'a sentence for left-out sheets of kind ' + k);
{ // every part the reader can count, from its own table
  const { LEFT } = await import(path.join(ROOT, 'src/sheet-read/xls-parts.js'));
  for (const k of new Set([...Object.values(LEFT), 'sharing', 'signature', 'customXml', 'customProperty', 'protectedRange', 'errorCheck', 'smartTag', 'feature'])) eq(('xxPartOne_' + k) in S, true, 'a sentence for the part ' + k);
}
for (const k of ['chart', 'picture', 'object', 'shape', 'control', 'comment']) eq(('xxObjOne_' + k) in S && ('xxObj_' + k) in S, true, 'a sentence for ' + k);
// the reader's counts are all used by the page's sentence function
const book0 = await readBook(new Uint8Array(fs.readFileSync(path.join(DIR, 'h09-left-out.xls'))), { copy: true });
prepare(book0);
const used = new Set([...pageSrc.matchAll(/\bc\.([a-zA-Z]+)/g)].map((m) => m[1]));
eq(Object.keys(book0.counts).filter((k) => !used.has(k) && !['formulas', 'kept'].includes(k)), [], 'every count has a sentence on the page (formulas and kept are in the summary line)');
// the sentences themselves: the page's own functions (cut out of its script, which needs a page to run in) on the made-up
// files, .xls workbooks and the web pages and XML spreadsheets of make_fake.py: what each says word for word, and no
// sentence with an unfilled or empty place
const fmt = (t, v = {}) => String(t).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)); // as src/common.js
const words = (() => {
  const from = pageSrc.indexOf('const short = '), to = pageSrc.indexOf('// The preview:');
  eq(from > 0 && to > from, true, 'the sentence functions found in the page script');
  return new Function('T', 'fmt', 'num', 'el', `${pageSrc.slice(from, to)}\nreturn { sentences, fakeSentences, summary, refusal, notesOf: typeof notesOf === 'function' ? notesOf : () => [] };`)({ ...S, errEmpty: '{file} is empty (0 bytes).', errUnknownFile: '{file} could not be read.' }, fmt, (n) => Number(n).toLocaleString('en-US'));
})();
const saidOf = {};
{
  const fake = path.join(DIR, 'fake');
  execFileSync('python3', ['-I', path.join(ROOT, 'research/xls-to-xlsx/make_fake.py'), fake], { stdio: 'ignore' });
  const { sniff, readFake } = await import(path.join(ROOT, 'src/fake-xls-read.js'));
  for (const f of [...fs.readdirSync(DIR).map((x) => path.join(DIR, x)), ...fs.readdirSync(fake).map((x) => path.join(fake, x))].filter((x) => /\.(?:xls|xml)$/.test(x) && !/h11-limit/.test(x))) {
    const b = new Uint8Array(fs.readFileSync(f)), name = path.basename(f), k = b.length ? sniff(b.subarray(0, 4096)) : { kind: 'empty' }, file = { name, slice: (x, y) => new Blob([b.subarray(x, y)]) };
    const isFake = k.kind === 'html' || k.kind === 'xml2003';
    const book = isFake ? await readFake(b, k) : ['xml', 'mhtml', 'tabs', 'text'].includes(k.kind) ? { error: 'not-a-spreadsheet', detail: k.kind, root: k.root } : await readBook(b, { copy: true });
    if (book.error) { saidOf[name] = [await words.refusal(file, isFake ? { ...book, fake: k.kind } : book)]; continue; }
    if (!isFake) prepare(book);
    const d = isFake ? words.fakeSentences(name, book) : words.sentences(name, book);
    let cells = 0; for (const s of book.sheets) for (const r of s.rows.values()) for (const c of r.cells) if (c && c.t !== 'z') cells++;
    saidOf[name] = [words.summary(name, name.replace(/\.\w+$/, '.xlsx'), { ...book, cells }), ...d.left, ...d.info];
  }
  if (process.env.XLS_SAID) fs.writeFileSync(process.env.XLS_SAID, JSON.stringify(saidOf, null, 1));
  const odd = Object.entries(saidOf).flatMap(([n, l]) => l.filter((t) => /\{\w*\}|undefined|NaN|\bnull\b|“”|\(\)|: \.|; \.|, \.|\(0\)/.test(t)).map((t) => `${n}: ${t}`));
  eq(odd, [], 'no sentence with an unfilled or empty place');
  // the order of a run's notes: files without a copy first (how many, their names, why), up to three by name; a run in which every file converts has no such line
  const run = (missing, total) => words.notesOf({ total, missing, refused: missing.map((n) => saidOf[n][0]), lefts: ['left'], infos: ['info'] });
  const [o, p, q, t] = ['o02-other-xml.xls', 'h01-password.xls', 'h02-excel95.xls', 'h05-tabs.xls'];
  eq(run([o, p, q], 5), ['2 of 5 files converted. Not converted: o02-other-xml.xls, h01-password.xls, h02-excel95.xls.', saidOf[o][0], saidOf[p][0], saidOf[q][0], 'left', 'info', S.xxKeep], 'the notes of a run with files that were not converted');
  eq(run([o, p, q, t], 1005)[0], '1,001 of 1,005 files converted. Not converted: o02-other-xml.xls, h01-password.xls, h02-excel95.xls and 1 more.', 'four files not converted: three names and a number');
  eq(run([], 2), ['left', 'info', S.xxKeep], 'every file converted: no line about it');
  // the encoding a page was read in: said, with another that fits when there is one and what to do; an XML file of another
  // kind is told to change its name only when it has an .xls name, which XML to Excel does not take
  const guess = (n) => saidOf[n].filter((t) => t.includes('which character encoding')).map((t) => t.slice(n.length + 2));
  const said = 'the file does not say which character encoding its text uses', put = (e) => `put <meta charset="${e}"> in the file as its first line and convert it again.`;
  eq(guess('f22-html-1252-pound-degree.xls'), [`${said}, and its letters fit more than one: it was read as Western (Windows-1252), but it may be Central European (Windows-1250). If letters look wrong in the copy, ${put('windows-1250')}`], 'a guess that was close names both encodings');
  eq(guess('f16-html-sjis.xls'), [`${said}; it was read as Japanese (Shift_JIS). If letters look wrong in the copy, that guess was wrong: put the right encoding in the file as its first line, such as <meta charset="windows-1252">, and convert it again.`], 'a guess that was not close');
  eq([guess('f02-html-cp949-meta.xls'), guess('x01-xml-types.xls')], [[], []], 'no guess, no sentence');
  eq(['o02-other-xml.xls', 'o03-catalog.xml'].map((n) => saidOf[n][0].slice(saidOf[n][0].indexOf('XML to Excel'))), ['XML to Excel on this site makes a table from such a file once its name ends in .xml.', 'XML to Excel on this site makes a table from such a file.'], 'XML of another kind: the step for an .xls name');
}
// words the page must not use, looked for in its text and in the tool's own strings before a build; the browser test looks
// at the built page with the same list
{
  const { BANNED } = (await import('./xls-xlsx-e2e.cjs')).default, all = new RegExp(BANNED.source, 'gi'), tool = TOOLS.find((t) => t.id === 'xls-to-xlsx');
  const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => (k === 'ko' ? [] : strings(x))) : []);
  eq([fs.readFileSync(path.join(ROOT, 'content/en/xls-to-xlsx.md'), 'utf8'), ...strings(tool)].flatMap((t) => t.match(all) || []), [], 'words the page must not use');
}
// the example of the page's text (a list: in three columns its cells held two words a line at 360 px), held against the tool's own output for report.xls: the formulas of the copy, its
// value, date format, merged cells and hidden sheet, what is not there, and the sentences of the result word for word
{
  const md = fs.readFileSync(path.join(ROOT, 'content/en/xls-to-xlsx.md'), 'utf8'), at = md.indexOf('What came out of a small example, `report.xls`');
  // a line: - <what the file has>: <what the copy has>. The result says *<its words>*
  const lines = md.slice(at).split('\n\n')[1].split('\n'), rows = lines.map((l) => (/^- (.+?): (.+?)\.(?: The result says \*(.+)\*\.?)?$/.exec(l) || []).slice(1).map((c) => c || ''));
  eq([at > 0, rows.length], [true, 7], 'the example has its seven lines');
  const book = await readBook(new Uint8Array(fs.readFileSync(path.join(DIR, 'report.xls'))), { copy: true });
  prepare(book);
  const z = fflate.unzipSync(new Uint8Array(await (await xlsxOf(book, { fflate, notes: [], notesSheet: false })).blob.arrayBuffer())), part = (n) => fflate.strFromU8(z[n]);
  const s1 = part('xl/worksheets/sheet1.xml'), cell = (a) => (new RegExp(`<c r="${a}"[^>]*>(.*?)</c>`).exec(s1) || [])[1] || '';
  const f = (row) => /`=([^`]+)`/.exec(rows[row][0])[1];
  eq([rows[0][0].slice(0, 2), cell('C6').startsWith(`<f>${f(0)}</f><v>`), rows[0][1]], ['C6', true, 'the same formula'], 'the example: SUM');
  eq([rows[1][0].slice(0, 2), cell('C7').startsWith(`<f>${f(1)}</f><v>`), rows[1][1]], ['C7', true, 'the same formula'], 'the example: IFERROR');
  eq([rows[2][0], cell('C8'), rows[2][1]], ['C8, `=C6*[Rates.xls]Rates!$B$2`', `<v>${/`(\d+)`/.exec(rows[2][1])[1]}</v>`, 'its saved value, `2925`'], 'the example: the formula of another workbook');
  const style = +/<c r="B3" s="(\d+)"/.exec(s1)[1], id = [...part('xl/styles.xml').match(/<cellXfs.*?<\/cellXfs>/s)[0].matchAll(/<xf numFmtId="(\d+)"/g)][style][1];
  eq([rows[3], ['B3', 'B4', 'B5'].map((a) => new RegExp(`<c r="${a}" s="${style}"><v>\\d+</v>`).test(s1)), part('xl/styles.xml').includes(`<numFmt numFmtId="${id}" formatCode="dd/mm/yyyy"/>`)], [['B3 to B5, dates shown as `dd/mm/yyyy`', 'dates in the same format', ''], [true, true, true], true], 'the example: the dates');
  eq([rows[4], /<mergeCell ref="A1:C1"\/>/.test(s1)], [['A1 to C1, merged', 'still merged', ''], true], 'the example: the merged cells');
  eq([rows[5].slice(0, 2), Object.keys(z).filter((n) => /chart|comment|drawing/i.test(n))], [['A chart and a comment', 'left out'], []], 'the example: the chart and the comment');
  eq([rows[6].slice(0, 2), /<sheet name="Lists" sheetId="2" state="hidden"/.test(part('xl/workbook.xml'))], [['A hidden sheet, `Lists`', 'still hidden'], true], 'the example: the hidden sheet');
  const said = saidOf['report.xls'], quoted = rows.map((r) => r[2]).filter(Boolean);
  eq(quoted.map((q) => said.some((t) => t === `report.xls: ${q}` || t.includes(q + ' ('))), [true, true, true, true], 'the example: every sentence in italics is one the tool says');
  // nothing the tool says of this file is missing from the example but the link sentence and where to keep the parts
  eq(said.slice(1).filter((t) => !quoted.some((q) => t === `report.xls: ${q}`)).map((t) => t.slice(0, 34)), ['report.xls: links to another workb', 'To keep charts, pictures, macros a'], 'the example: the sentences not in it');
}
// network paths (//host/…, /\host…: another host to a browser, the share \\host\… to Windows): kept as written and
// counted with the file links, as the site's shared linkKind (src/safe-out.js) judges them; a script link still goes
{
  const links = ['//server/share/b.xls', '/\\server\\c.xls', '\\\\server\\share\\a.xls', 'https://example.com/', 'report.xls', ' javascript:alert(1)'].map((url) => ({ url }));
  const b = prepare({ counts: { kept: 0, formulaValues: new Map() }, sheets: [{ rows: new Map(), links, state: 'visible', values: new Map(), kept: 0 }] });
  eq([b.counts.linksFile, b.counts.linksUnsafe], [3, 1], 'network paths counted with the file links, the script link left out');
  eq(links.map((l) => (l.left ? null : l.target)), ['//server/share/b.xls', '/\\server\\c.xls', '\\\\server\\share\\a.xls', 'https://example.com/', 'report.xls', null], 'kept targets as written');
}

// document properties: 1,024 entries that all point at one long text cost one read of it (each id once, the last entry of
// it), counted by the texts decoded, not by the clock
{
  const { docProps } = await import(path.join(ROOT, 'src/sheet-read/xls-parts.js'));
  const n = 1024, len = 60000, b = new Uint8Array(48 + 8 + 8 * n + 16 + 8 + 2 * len), v = new DataView(b.buffer);
  v.setUint16(0, 0xfffe, true); v.setUint32(24, 1, true); v.setUint32(28, 0xf29f85e0, true); v.setUint32(44, 48, true);
  const other = 8 + 8 * n, long = other + 16;
  v.setUint32(48, long + 8 + 2 * len, true); v.setUint32(52, n, true);
  for (let k = 0; k < n; k++) { v.setUint32(56 + 8 * k, k % 2 ? 2 : 4, true); v.setUint32(60 + 8 * k, k === n - 1 ? other : long, true); }
  const text = (at, s) => { v.setUint32(48 + at, 0x1f, true); v.setUint32(48 + at + 4, s.length, true); for (let k = 0; k < s.length; k++) v.setUint16(48 + at + 8 + 2 * k, s.charCodeAt(k), true); };
  text(long, '\u00e9'.repeat(len)); text(other, 'Last');
  const own = globalThis.TextDecoder; let decoded = 0, r;
  globalThis.TextDecoder = class extends own { decode(...a) { decoded++; return super.decode(...a); } };
  try { r = docProps(b, null); } finally { globalThis.TextDecoder = own; }
  eq([decoded, r.props.title, r.props.creator.length, r.unread], [2, 'Last', 32767, 0], 'document properties: 1,024 entries of one text are read once for each property');
}

// linear time (tests/timing.mjs, processor time, ratio 100,000 -> 300,000): escaping text, and reading and writing a
// sheet of n cells
const { linear } = await import(path.join(ROOT, 'tests/timing.mjs'));
const check = (cond, msg) => eq(!!cond, true, msg);
for (const [what, unit] of [['_x0041_', '_x0041_'], ['control', '\u0001'], ['amp', '&<>']]) await linear(check, { name: `xText ${what}`, make: (n) => { const t = unit.repeat(n); return () => xText(t); } });
{
  const { makeXls, makeCfb } = await import(path.join(ENGINE, 'tests/lib/xls-write.mjs'));
  await linear(check, { name: 'read and write a sheet', sizes: [20000, 60000], make: (n) => { const cells = []; for (let r = 0; r < n / 4; r++) cells.push({ r, c: 0, kind: 'mulrk', raw: [r, r + 1, r + 2, r + 3] }); const file = makeCfb([{ path: 'Workbook', data: makeXls({ xfs: [0], sheets: [{ name: 'S', cells }] }) }]); return async () => { const b = await readBook(file); prepare(b); await xlsxOf(b, { fflate }); }; } });
}
console.log(`xls-xlsx: ${pass} checks pass, ${fail} fail`);
fs.rmSync(DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
