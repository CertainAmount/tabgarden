// XLS to XLSX in Node: the workbook reader in src/sheet-read/ must be the engine's files unchanged; then every test
// workbook of research/xls-to-xlsx (made into a temporary folder by make_hostile.mjs, with the xlwt files of
// improve/data/2026-12-02-xls-xlsx/dev) is converted with the page's code and the copy is checked:
//   - every cell read back from the copy (this engine's .xlsx reader) has the type and value the .xls reader gave;
//   - the ZIP is read by Python's zipfile with every CRC checked;
//   - in the XML itself: serial 60 (1900-02-29) stays 60, control characters and a literal _x0041_ are escaped,
//     formula text equals what was written into the xlwt file (formulas.json), a javascript: link is not in it;
//   - the "Conversion notes" sheet is there only when something was left out, and every count of the reader has a
//     sentence on the page (the page's own sentence function is not imported: the strings are checked for keys);
//   - escaping and writing grow linearly with the input (time ratio 100,000 -> 300,000).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { execFileSync } from 'node:child_process';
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
const formulas = JSON.parse(fs.readFileSync(path.join(DIR, 'formulas.json'), 'utf8'));
const unzip = (buf) => JSON.parse(execFileSync('python3', ['-I', '-c', 'import sys,zipfile,io,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"bad":z.testzip(),"parts":{n:z.read(n).decode("utf-8") for n in z.namelist()}}))'], { input: buf, maxBuffer: 1 << 28 }).toString());

const REFUSED = { 'h14-styles.xls': 'too-big', 'h15-same-sheet.xls': 'too-big', 'h01-password.xls': 'encrypted', 'h02-excel95.xls': 'unsupported', 'h03-web-page.xls': 'unsupported', 'h04-xml-2003.xls': 'unsupported', 'h05-tabs.xls': 'not-a-spreadsheet', 'h06-empty.xls': 'empty', 'h07-really-xlsx.xls': 'not-xls', 'h08-cut.xls': 'damaged' };
let cellsAll = 0, cellsSame = 0, files = 0;
for (const n of fs.readdirSync(DIR).filter((x) => x.endsWith('.xls') && x !== 'h11-limit.xls').sort()) { // h11 (3,000,000 cells): the browser checks
  const bytesIn = new Uint8Array(fs.readFileSync(path.join(DIR, n)));
  const book = await readBook(bytesIn);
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
console.log(`copies: ${files} files, ${cellsSame}/${cellsAll} cells read back equal`);

// every count of the reader has a sentence: the keys the page builds from counts exist in its strings
const keys = [...new Set([...pageSrc.matchAll(/T\.(xx[A-Za-z0-9_]+)/g)].map((m) => m[1]))];
eq(keys.filter((k) => !(k in S)), [], 'every string the page names exists');
for (const k of ['external', 'macro-function', 'function', 'newer-function', 'data-table', 'long', 'characters', 'sheet-left-out', 'damaged', 'token', 'shared']) eq(('xxWhy_' + k) in S, true, 'a reason sentence for ' + k);
for (const k of ['chart', 'macro', 'vba', 'other', 'missing']) eq(('xxSheetOne_' + k) in S && ('xxSheets_' + k) in S, true, 'a sentence for left-out sheets of kind ' + k);
for (const k of ['chart', 'picture', 'shape', 'control', 'comment']) eq(('xxObjOne_' + k) in S && ('xxObj_' + k) in S, true, 'a sentence for ' + k);
// the reader's counts are all used by the page's sentence function
const book0 = await readBook(new Uint8Array(fs.readFileSync(path.join(DIR, 'h09-left-out.xls'))));
prepare(book0);
const used = new Set([...pageSrc.matchAll(/\bc\.([a-zA-Z]+)/g)].map((m) => m[1]));
eq(Object.keys(book0.counts).filter((k) => !used.has(k) && !['formulas', 'kept'].includes(k)), [], 'every count has a sentence on the page (formulas and kept are in the summary line)');
// network paths (//host/…, /\host…: another host to a browser, the share \\host\… to Windows): kept as written and
// counted with the file links, as the site's shared linkKind (src/safe-out.js) judges them; a script link still goes
{
  const links = ['//server/share/b.xls', '/\\server\\c.xls', '\\\\server\\share\\a.xls', 'https://example.com/', 'report.xls', ' javascript:alert(1)'].map((url) => ({ url }));
  const b = prepare({ counts: { kept: 0, formulaValues: new Map() }, sheets: [{ rows: new Map(), links, state: 'visible', values: new Map(), kept: 0 }] });
  eq([b.counts.linksFile, b.counts.linksUnsafe], [3, 1], 'network paths counted with the file links, the script link left out');
  eq(links.map((l) => (l.left ? null : l.target)), ['//server/share/b.xls', '/\\server\\c.xls', '\\\\server\\share\\a.xls', 'https://example.com/', 'report.xls', null], 'kept targets as written');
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
