// The parts Fix CSV for Excel, Split CSV for Excel, Excel to VCF and VCF to Excel read text with (src/csv-read.js,
// src/text-encoding.js), beyond what tests/csv-excel.mjs, csv-split.mjs and csv-kept.mjs hold: the encoding guess on 4,002
// made-up CSV files against the version before December 23, 2026, and on single words; numbers with a point; a first line
// sep=; the vertical bar; web pages and XML refused; UTF-16 without a byte order mark; "the copy has the same bytes"; the
// sentences of the pages in both languages; time in step with the length. And one rule about the code: there is one reader
// and one guess (two versions had drifted apart: Korean and Japanese only here, eight encodings in XLS to XLSX).
//   node tests/csv-read.test.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import * as fflate from 'fflate';
import { convert, preview, guessDelimiter, sepLine, markupOf, cellKind, commaDecimal, csvSays, CsvParser, CsvError, DELIMITERS, NO_SPLIT } from '../src/csv-read.js';
import { detect, setDecoderFactory, decoderFor, ENCODINGS, MORE_ENCODINGS } from '../src/text-encoding.js';
import { split } from '../src/csv-split.js';
import { openTable } from '../src/contacts-sheet.js';
import { cp949Factory } from '../research/fix-csv-for-excel/cp949.mjs';
import { TOOLS, UI } from '../tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.join(HERE, '..'), RES = path.join(SITE, 'research/fix-csv-for-excel');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-read-'));
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }, ok = (c, m) => { assert.ok(c, m); n++; };
const said = [];
const py = (code, ...args) => execFileSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });

setDecoderFactory(cp949Factory); // CP949 as browsers decode it

// ---------- one reader, one guess ----------
{
  const SHARED = new Set(['CsvError', 'LIMITS', 'formulaLike', 'sheetName']), bad = [], own = []; let imports = 0;
  for (const f of fs.readdirSync(path.join(SITE, 'src'), { recursive: true })) {
    if (!/\.m?js$/.test(f)) continue;
    const r = `src/${f}`, code = fs.readFileSync(path.join(SITE, 'src', f), 'utf8');
    for (const m of code.matchAll(/^\s*(?:import|export)\s*(?:\{([^}]*)\}|(\*[^'"]*))\s*from\s*['"][^'"]*\/csv-excel\.js['"]/gm)) { imports++; for (const x of (m[1] ?? '*').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) if (!SHARED.has(x)) bad.push(`${r}: ${x}`); }
    if (/new TextDecoder\(['"]shift_jis|textScore\(/.test(code) && !['src/text-encoding.js', 'src/csv-excel.js'].includes(r)) own.push(r);
  }
  eq(bad, [], 'src/csv-excel.js gives other scripts only the limits, the sheet name, the formula rule and the error; its older reader and guess are not used');
  eq(own, [], 'no other script guesses between Korean and Japanese by its own score (Fix ZIP File Names scores names: charScore)');
  ok(imports > 20, 'the check reads the imports: ' + imports);
}

// ---------- the encoding: 4,002 files, before and now ----------
// encodings.csv holds, for each kind of text, how many files the version before December 23, 2026 read right and how many
// the version that wrote it did. No kind may be read right less often than either; every file of 120 cells is read right.
{
  const files = path.join(TMP, 'pages.json'), out = path.join(TMP, 'out.json');
  execFileSync('python3', ['-I', path.join(SITE, 'research/xls-to-xlsx/make_encodings.py'), files], { stdio: 'ignore' });
  execFileSync(process.execPath, [path.join(RES, 'encodings.mjs'), files, out], { stdio: 'ignore' });
  const pages = JSON.parse(fs.readFileSync(files, 'utf8')), got = JSON.parse(fs.readFileSync(out, 'utf8'));
  const rows = fs.readFileSync(path.join(RES, 'encodings.csv'), 'utf8').trim().split('\n').slice(1).map((l) => /^"([^"]*)",([^,]*),(\w+),(.*)$/.exec(l));
  const kinds = rows.filter((m) => m[1] !== 'all'), worse = [];
  eq([kinds.length, kinds.reduce((a, m) => a + +m[4].split(',')[0], 0)], [new Set(pages.map((p) => p.kind + p.size)).size, pages.length], 'a row for each kind and size');
  for (const [, kind, , size, nums] of kinds) {
    const [all, before, now, , , lost] = nums.split(',').map(Number), mine = pages.filter((p) => p.kind === kind && p.size === size), right = mine.filter((p) => got[p.name][0]).length;
    if (mine.length !== all || lost || right < before || right < now || (size === 'long' && right !== all)) worse.push(`${kind}, ${size}: ${right} of ${all} (${before} before, ${now} in encodings.csv, ${lost} lost)`);
  }
  eq(worse, [], 'no kind of text read right less often');
  const wrong = pages.filter((p) => !got[p.name][0]);
  ok(wrong.filter((p) => !got[p.name][2]).length <= 13, 'a wrong guess is nearly always said to be close: ' + wrong.filter((p) => !got[p.name][2]).length);
  eq(pages.filter((p) => p.encoding === 'utf-8' && got[p.name][2]).length, 0, 'UTF-8 is never said to be close');
  said.push(`encodings: ${pages.length - wrong.length} of ${pages.length} files read right`);
}
// ---------- the encoding: tables in the shapes the 4,002 do not have (make_shapes.py: broken bytes, signs or Han characters
// only, a header in English, a big table of numbers with a few words), as a CSV and as a web page under an .xls name ----------
{
  const files = path.join(TMP, 'shapes.json'), csv = path.join(TMP, 'shapes.csv');
  execFileSync('python3', ['-I', path.join(RES, 'make_shapes.py'), files], { stdio: 'ignore' });
  const all = JSON.parse(execFileSync(process.execPath, [path.join(RES, 'shapes.mjs'), files, csv], { encoding: 'utf8' }).trim().split('\n').pop());
  eq(all.lost, 0, 'no table that the version before December 23, 2026 read right is read wrong, as a CSV or as a web page');
  const table = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').slice(1).map((l) => /^("[^"]*","[^"]*",\w+,[^,]*),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),/.exec(l)), kept = table(path.join(RES, 'shapes.csv')), got = new Map(table(csv).map((m) => [m[1], m]));
  eq(kept.length === got.size && kept.filter((m) => { const g = got.get(m[1]); return !g || g[2] !== m[2] || g[3] !== m[3] || +g[4] < +m[4] || +g[7] < +m[7]; }).map((m) => m[1]), [], 'shapes.csv: no kind and shape read right less often than it says');
  said.push(`shapes: ${all.csvNow} of ${all.tables} tables read right (${all.csvBefore} before December 23)`);
}
// single words: what the page reads and which other encoding it names
{
  const LIST = [
    // Japanese that was read as Korean syllables before December 23, 2026
    ['cp932', '\uff83\uff9e\uff70\uff80', 'shift_jis'], ['cp932', '\u3231', 'shift_jis'], ['cp932', '\uff94\uff8f\uff80\uff9e', 'shift_jis'], ['cp932', '\u2192', 'shift_jis'], ['cp932', '\u203b,\u2103', 'shift_jis'],
    // one half-width letter with its mark is a Hanja in CP949 (\u8aeb): not to be told apart, so the other one is named
    ['cp932', '\uff8a\uff9f', 'euc-kr', 'shift_jis'],
    // Korean whose bytes are half-width katakana, or a letter of Latin and an ASCII one: stays Korean
    ['cp949', '\uc774\uba54\uc77c', 'euc-kr', 'shift_jis'], ['cp949', '\uc67c\ucabd', 'euc-kr', 'shift_jis'], ['cp949', '\ubc1b\uc74c', 'euc-kr'], ['cp949', '\ub620,\ud58f', 'euc-kr'], ['cp949', '\u321c', 'euc-kr'], ['cp949', '\u2192', 'euc-kr'],
    ['cp1252', 'M\u00fcller', 'windows-1252'], ['cp1252', '5 \u00b5m', 'windows-1252'], ['cp1250', '\u0141\u00f3d\u017a', 'windows-1250'], ['cp1251', '\u0418\u043c\u044f,\u041c\u043e\u0441\u043a\u0432\u0430,\u0418\u0442\u043e\u0433\u043e', 'windows-1251'],
    ['gbk', '\u4f60\u597d', 'euc-kr', 'gb18030'], ['big5', '\u81fa\u5317', 'big5'], ['utf-8', '\u8aeb', 'utf-8', null],
  ];
  const bytes = JSON.parse(py('import json,sys\nprint(json.dumps([list(("A,"+t+"\\r\\n1,2\\r\\n").encode(e)) for e,t in json.loads(sys.argv[1])]))', JSON.stringify(LIST.map((x) => x.slice(0, 2)))));
  for (const [i, [enc, text, want, other]] of LIST.entries()) {
    const d = await detect(new Blob([new Uint8Array(bytes[i])]));
    eq(d.encoding, want, `${enc} ${text}`);
    if (other !== undefined) eq(d.other ?? null, other, `${enc} ${text}: the other encoding named`);
  }
  // four Korean tables that an earlier version of December 23, 2026 read in another encoding: one byte that no character has, a character cut in two, a column of
  // circled digits, a column of two Han characters; and each with an English header
  const korean = [['이름,주소\n홍길동,서울특별시\n김영희,부산광역시\n', 'x,\\x80\n'], ['이름,주소\n홍길동,서울특별시\n김영희,부산광역시\n', '\\xbc_1\n'], ['번호,선택\n' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => i + ',①②③④⑤\n').join(''), ''], ['번호,성별\n' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => i + ',' + '男女'[i % 2] + '\n').join(''), '']];
  const list = [...korean, ...korean.map(([t, b]) => ['id,v\n' + t.slice(t.indexOf('\n') + 1), b])];
  const raw = JSON.parse(py("import json,sys\nprint(json.dumps([list(t.encode('cp949')+b.encode('latin-1').decode('unicode_escape').encode('latin-1')) for t,b in json.loads(sys.argv[1])]))", JSON.stringify(list)));
  for (const [i, b] of raw.entries()) eq((await detect(new Blob([new Uint8Array(b)]))).encoding, 'euc-kr', 'Korean: ' + JSON.stringify(list[i]).slice(0, 60));
  for (const [i, b] of raw.entries()) if (list[i][1]) { const front = [...b.slice(-list[i][1].replace(/\\x../g, '.').length), ...b.slice(0, -list[i][1].replace(/\\x../g, '.').length)]; eq((await detect(new Blob([new Uint8Array(front)]))).encoding, 'euc-kr', 'and with the broken row first'); }
  for (const e of [...ENCODINGS, ...MORE_ENCODINGS]) ok(typeof decoderFor(e).decode(new Uint8Array([65, 0])) === 'string', 'an encoding of the list has a decoder: ' + e);
  // Windows-1252 through our own table, under its other labels too (Chromium 128 reads 0x80-0x9F after ASCII as controls)
  for (const label of ['windows-1252', 'iso-8859-1', 'latin1']) eq(decoderFor(label).decode(new Uint8Array([97, 98, 99, 100, 101, 102, 103, 104, 0x80, 0x93])), 'abcdefgh\u20ac\u201c', label);
  // UTF-16 without a byte order mark: mostly Korean, so few zero bytes. Bytes that are no text are still refused
  const ko = '\uc774\ub984,\uac12\r\n\ud64d\uae38\ub3d9,\uac00\ub098\ub2e4\ub77c\ub9c8\ubc14\uc0ac\uc544\uc790\ucc28\r\n\uae40\ucca0\uc218,\uac00\ub098\ub2e4\ub77c\ub9c8\ubc14\uc0ac\uc544\uc790\ucc28\ucee4\r\n', le = Buffer.from(ko, 'utf16le'), be = Buffer.from(le).swap16();
  eq([(await detect(new Blob([le]))).encoding, (await detect(new Blob([be]))).encoding], ['utf-16le', 'utf-16be'], 'UTF-16 without a mark, few ASCII letters');
  eq((await convert(new Blob([le]), { encoding: 'utf-16le', delimiter: ',', to: 'csv' })).rows, 3, 'and it is converted');
  for (const [what, b] of [['PNG', [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0]], ['zeros', Array(64).fill(0)], ['a zero in text', [...Buffer.from('a,b\nc,\0d\n')]]]) await assert.rejects(detect(new Blob([new Uint8Array(b)])), (e) => e.code === 'binary', what), n++;
}

// ---------- numbers with a point ----------
{
  const run = async (text, delimiter, o = {}) => { const r = await convert(new Blob([text]), { encoding: 'utf-8', delimiter, to: 'xlsx', numbers: true, fflate, ...o }); const x = fflate.strFromU8(fflate.unzipSync(new Uint8Array(await r.blob.arrayBuffer()))['xl/worksheets/sheet1.xml']); return [[...x.matchAll(/<c r="(\w+)"><v>([^<]*)/g)].map((m) => m[1] + '=' + m[2]).join(' '), r.points, r.numbers]; };
  eq(await run('p;q\n1.234;5\n1.5;-2.25\n', ';'), ['B2=5', { n: 3, row: 2, comma: 0 }, 1], 'semicolons: values with a point stay text, integers are numbers');
  eq(await run('a,b\n1.5,2\n"12,50",3\n2.25,"1.234,56"\n', ','), ['B2=2 B3=3', { n: 2, row: 2, comma: 3 }, 2], 'a decimal comma further down: the numbers written before it are taken back');
  eq(await run('a,b\n"0,5",2\n1.5,3\n', ','), ['B2=2 B3=3', { n: 1, row: 3, comma: 2 }, 2], 'a decimal comma first');
  eq(await run('a,b\n1.5,"1,234"\n2.25,"12,345,678"\n', ','), ['A2=1.5 A3=2.25', { n: 0, row: 0, comma: 0 }, 2], 'thousands with commas say nothing about the point');
  eq((await run('a,b\n1.5,"12,50"\n', ',', { numbers: false }))[1], { n: 0, row: 0, comma: 0 }, 'without the box nothing is said');
  eq(['1,5', '12,50', '1.234,56', '0,125', '1,2345', '1234,567', '-3,25', '1,234', '12,345', '1,234,567', '1,', ',5', '1.5', 'a,5', '1, 5'].map(commaDecimal), [true, true, true, true, true, true, true, false, false, false, false, false, false, false, false], 'decimal comma or thousands');
  eq(['\u20ac12,50', '12,50 \u20ac', '12,50\u00a0\u20ac', 'EUR 12,50', '12,50EUR', '-\u20ac3,5', '\u20ac-3,5', 'R$ 1.234,56', '12,50 z\u0142', '3,5 %', 'kr 12,50', '$1,234', '1,234 \u20ac', 'ID 12,50', 'A 1,2', 'EUR', '\u20ac'].map(commaDecimal), [...Array(11).fill(true), ...Array(6).fill(false)], 'with a currency or percent sign');
  eq(await run('p\tq\n1.234\t5\n\u20ac12,50\t6\n', '\t'), ['B2=5 B3=6', { n: 1, row: 2, comma: 3 }, 2], 'an amount with its currency says how the file writes decimals');
  eq(await run('a,b\n1.5,"1,2"\n2.25,x\n', ','), ['A2=1.5 A3=2.25', { n: 0, row: 0, comma: 0 }, 2], 'commas between cells: one cell 1,2 may be a list of two');
  eq(await run('a,b\n1.5,"1,2"\n2.25,"2,3"\n', ','), ['', { n: 2, row: 2, comma: 2 }, 0], 'the second one decides, and the row named is that of the first');
  eq(await run('a,b\n1.5,"\u20ac1,20"\n', ','), ['', { n: 1, row: 2, comma: 2 }, 0], 'with a currency sign one is enough');
}

// ---------- a first line sep= ----------
{
  eq(['sep=;\na', 'SEP=,\r\n', 'sep=|', 'sep=\t\rx', 'sep=:\n', 'sep="\n', 'sep=;;\n', 'sep=\n', '"sep=;"\n', ' sep=;\n', 'sep=;a'].map((t) => { const s = sepLine(t); return s && [s.sep, s.ok, s.chars]; }), [[';', true, 6], [',', true, 7], ['|', true, 5], ['\t', true, 6], [':', false, 6], ['"', false, 6], null, null, null, null, null], 'the line sep=');
  eq([guessDelimiter('sep=|\na,b\n1,2\n').delimiter, guessDelimiter('sep=:\na;b\n1;2\n').delimiter], ['|', ';'], 'it decides the separator, when this page has it');
  // the vertical bar: only when none of the others splits the file, every row has as many, and no row has a space beside one
  eq([['a|b\n1|2\n', '|'], ['x|y|z\n1||3\n', '|'], ['Home | Shop\nCart | Shop\n', ','], ['a|b |c\n1|2|3\n', ','], ['a|b\n1|2|3\n', ','], ['a|b,c\n1|2,3\n', ','], ['a|b\n', ',']].map(([s, d]) => [s, guessDelimiter(s).delimiter === d]).filter((x) => !x[1]), [], 'the vertical bar');
  for (const enc of ['utf-8', 'utf-16le']) for (const bom of ['', '\ufeff']) {
    const b = new Blob([Buffer.from(bom + 'sep=;\r\na;b\r\n1;"x" y\r\n3;4\r\n', enc === 'utf-8' ? 'utf8' : 'utf16le')]), p = await preview(b, { encoding: enc });
    eq([p.delimiter, p.rows[0], p.sep, p.notes.odd], [';', ['a', 'b'], { sep: ';', ok: true }, { n: 1, row: 2 }], `preview, ${enc} ${bom ? 'with' : 'without'} a mark: row 1 is the header`);
    const x = await convert(b, { encoding: enc, delimiter: ';', to: 'xlsx', fflate }), c = await convert(b, { encoding: enc, delimiter: ';', to: 'csv' });
    eq([x.rows, x.cols, x.notes.odd, c.rows, await c.blob.text()], [3, 2, { n: 1, row: 2 }, 3, 'sep=;\r\na;b\r\n1;"x" y\r\n3;4\r\n'], 'not in the .xlsx, still in the CSV');
    // split in pieces of any size: the line on top of every part, then the header
    for (const chunk of [1, 2, 3, 5, 8, 64]) {
      const s = await split(b, { encoding: enc, delimiter: ';', header: true, perPart: 1, to: 'csv', chunk: enc === 'utf-8' ? chunk : chunk * 2 });
      eq([s.data, s.sep, await Promise.all(s.parts.map(async (q) => Buffer.from(await q.blob.arrayBuffer()).toString('utf8')))], [2, { sep: ';', ok: true }, ['\ufeffsep=;\r\na;b\r\n1;"x" y\r\n', '\ufeffsep=;\r\na;b\r\n3;4\r\n']], `parts, slices of ${chunk}`);
    }
    const parts = await split(b, { encoding: enc, delimiter: ';', header: true, perPart: 1, to: 'xlsx', fflate });
    ok(parts.parts.length === 2 && !(await Promise.all(parts.parts.map(async (q) => fflate.strFromU8(fflate.unzipSync(new Uint8Array(await q.blob.arrayBuffer()))['xl/worksheets/sheet1.xml'])))).some((t) => t.includes('sep=')), 'not in the .xlsx parts');
  }
  eq((await split(new Blob(['sep=,']), { encoding: 'utf-8', delimiter: ',', to: 'count' })).records, 0, 'a file of that line alone has no rows');
  const t = await openTable(new Blob(['sep=;\nName;Phone\nKim;"010" 1\n']), { name: 'c.csv' }), x = await t.load(0);
  eq([x.rows.map((r) => [r.row, r.cells[0].v]), t.sep, t.quotes.odd], [[[1, 'Name'], [2, 'Kim']], { sep: ';', ok: true }, { n: 1, row: 2 }], 'Excel to VCF: not a contact, and the quotes counted');
}

// ---------- the vertical bar, and no separator ----------
eq(['a|b\n1|2\n', 'a|b\n1|2', 'a|b\n1|2|3\n4|5\n', 'a|b\n', 'x\ny\n', 'a|b,c\n1|2,3\n', '"a|b"\n"c|d"\n'].map((t) => { const g = guessDelimiter(t); return [g.delimiter, g.found]; }), [['|', true], ['|', true], [',', false], [',', false], [',', false], [',', true], [',', false]], 'the bar only when nothing else splits the file and every row has the same number');
{
  const rows = []; const p = new CsvParser(NO_SPLIT, (r) => rows.push(r)); p.push('a,b;c\t"d"|e\n"x\ny"\n'); p.end();
  eq(rows, [['a,b;c\t"d"|e'], ['x\ny']], 'not split: each row one cell, quotes still read');
  eq(DELIMITERS.length, 5, 'the separators of the list');
}

// ---------- web pages and XML are not CSV ----------
{
  eq(['<html><body>', '\ufeff\n <!DOCTYPE html><html>', '<table border=1><tr><td>1', '<meta charset="utf-8"><table><tr><th>a', '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml">', '<?xml version="1.0"?><rows/>',
    '<b>x</b>,1\n', '<table>,<tr>\n1,2\n', '"<html>",1\n', 'a,<html>\n', '<none>\n', ''].map(markupOf), ['html', 'html', 'html', 'html', 'xml2003', 'html', 'xml', null, null, null, null, null, null], 'what is a page or XML');
  await assert.rejects(preview(new Blob(['<html><table><tr><td>010</td></tr></table>']), { encoding: 'utf-8' }), (e) => e instanceof CsvError && e.code === 'markup' && e.info.kind === 'html'); n++;
  await assert.rejects(openTable(new Blob(['<html><table><tr><td>Kim</td></tr></table>']), { name: 'c.csv' }), (e) => e.code === 'notTable'); n++;
}

// ---------- counts ----------
eq(['1E5', '2e10', '1.5E-3', '-4E+07', '1E5x', 'E5', '1E', '12E3456', '0E1'].map(cellKind), ['exp', 'exp', 'exp', 'exp', null, null, null, null, 'exp'], 'values Excel reads in scientific notation');
{ // "the copy has the same bytes": for a file of any size, and only when it is so
  const text = 'a,\ud55c\r\n'.repeat(200000), bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]), plain = Buffer.from(text), broken = Buffer.concat([plain, Buffer.from([0xff, 0x0a])]);
  const same = async (b, to, encoding = 'utf-8') => { const r = await convert(new Blob([b]), { encoding, delimiter: ',', to }); return [r.sameBytes, Buffer.from(await r.blob.arrayBuffer()).equals(b)]; };
  ok(plain.length > 1 << 20, 'over the 1 MiB read at the start');
  eq([await same(bom, 'csv-bom'), await same(plain, 'csv'), await same(bom, 'csv'), await same(plain, 'csv-bom'), await same(broken, 'csv')], [[true, true], [true, true], [false, false], [false, false], [false, false]], 'said when it is so');
  eq(await same(Buffer.from('a,b\n'), 'csv', 'euc-kr'), [true, true], 'plain ASCII read as another encoding');
}

// ---------- the sentences ----------
{
  const PAGES = ['fix-csv-for-excel', 'split-csv-for-excel', 'excel-to-vcf', 'vcf-to-excel'], of = (id) => TOOLS.find((t) => t.id === id);
  const texts = new Map();
  for (const id of PAGES) for (const [k, v] of Object.entries(of(id).strings.en)) if (/^cs[A-Z]/.test(k)) { if (texts.has(k)) eq(v, texts.get(k), `${id} ${k}: the same words on every page`); texts.set(k, v); }
  ok(texts.size >= 25, 'strings of these parts: ' + texts.size);
  const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
  const FILES = ['a,b\n1,"x" y\n', '"a\nb"c\n', '"a\r\nb",1\n"c\n\n\nd"\n', 'a,"b\n', 'sep=;\na;b\n', 'sep=\t\na\tb\n', 'sep=:\na,b\n', '"a"1,"b\nc"d,"e\nf"\n"open'];
  let lines = 0;
  for (const id of PAGES.slice(0, 3)) for (const lang of of(id).strings.ko ? ['en', 'ko'] : ['en']) {
    const T = { ...UI[lang], ...of(id).strings[lang] };
    for (const text of FILES) for (const whole of id === 'fix-csv-for-excel' ? [true, false] : [true]) for (const sepAs of [T.csSep, T.csSepXlsx, T.csSepCsv, T.csSepParts].filter(Boolean)) {
      const p = await preview(new Blob([text]), { encoding: 'utf-8' }), all = csvSays(T, fmt, p, { whole, sepAs }); lines += all.length;
      ok(all.length > 0, `${id} ${lang}: something is said for ${JSON.stringify(text)}`);
      for (const x of all) ok(!/undefined|\{\w+\}|NaN|\b0 lines/.test(x.text), `${id} ${lang}: ${x.text}`);
    }
  }
  const T = { ...UI.en, ...of('fix-csv-for-excel').strings.en }, p = await preview(new Blob(['a\tb\n1\t"5 inch\n2\tx\n3\t6" screen\n4\ty\n5\t"6" wide\n']), { encoding: 'utf-8', name: 'a.tsv' });
  eq(csvSays(T, fmt, p).map((x) => x.text), ['A quotation mark in row 2 took 3 lines of the file into one cell, and more text follows the mark that closes it. Check that row in the original file: some of those lines may be rows of their own. Cells like this, kept as written: 1.', 'Cells that go on after their closing quotation mark: 1, the first in row 4. They are kept as written, quotation marks included.'], 'the two kinds are said apart, each with its row');
  said.push(`sentences: ${lines} filled in`);
}

// ---------- the page's text: its example and its numbers ----------
{
  const md = fs.readFileSync(path.join(SITE, 'content/en/fix-csv-for-excel.md'), 'utf8'), at = md.indexOf('A small example, `members.csv`, saved in Korean CP949:');
  ok(at > 0, 'the example is on the page');
  const T = { ...UI.en, ...TOOLS.find((t) => t.id === 'fix-csv-for-excel').strings.en }, fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
  const ko = (s) => Buffer.from(py("import sys; print(sys.argv[1].encode('cp949', 'replace').hex())", s).trim(), 'hex');
  const text = /```\n([\s\S]*?)\n```/.exec(md.slice(at))[1].replaceAll('\n', '\r\n') + '\r\n', f = new Blob([ko(text)]), d = await detect(f), p = await preview(f, { encoding: d.encoding, name: 'members.csv' });
  eq([d, p.rows.length, p.rows[2][5], p.more], [{ encoding: 'euc-kr', how: 'guess' }, 3, '"24" 모니터"', false], 'the example as read');
  const r = await convert(f, { encoding: d.encoding, delimiter: p.delimiter, to: 'xlsx', name: 'members.csv', fflate });
  const xml = fflate.strFromU8(fflate.unzipSync(new Uint8Array(await r.blob.arrayBuffer()))['xl/worksheets/sheet1.xml']), cells = [...xml.matchAll(/<c r="\w+" t="inlineStr" s="1"><is><t[^>]*>([^<]*)/g)].map((m) => m[1]);
  eq(cells, text.trim().split(/\r\n|,/).filter(Boolean), 'every cell of the example is in the copy as written, as text');
  const kinds = `${fmt(T.cxKindZero, { n: r.kinds.zero })}; ${fmt(T.cxKindLong, { n: r.kinds.long })}; ${fmt(T.cxKindDate, { n: r.kinds.date })}`;
  const own = [fmt(T.cxAuto, { what: T.cxEncKo, how: T.csHowGuess }), fmt(T.cxDoneKinds, { list: kinds }), ...csvSays(T, fmt, p).map((x) => x.text)];
  eq([own.length, own.filter((x) => !md.includes(`*${x}*`))], [3, []], 'the words of the page for the example are the ones quoted');
  ok(md.includes(`\`${new TextDecoder().decode(ko('홍길동'))}\``) && md.includes(`\`Tiếng Việt ✓\` saved in CP949 with Python's \`errors='replace'\` is \`${ko('Tiếng Việt ✓').toString('latin1')}\``), 'the two garbled words are what the bytes give');
  for (const k of ['cxOutXlsx', 'cxOutBom', 'cxOutUtf8', 'cxNumbers', 'cxEncLabel', 'csNoSplit']) ok(md.includes(`**${UI.en[k] || T[k]}**`), `the page names the choice as the screen does: ${T[k]}`);
  // the counts of the encodings are those of encodings.csv
  const sum = Object.fromEntries(fs.readFileSync(path.join(RES, 'encodings.csv'), 'utf8').trim().split('\n').filter((l) => l.startsWith('"all"')).map((l) => [l.split(',')[2], l.split(',').slice(3).map(Number)])), num = (x) => x.toLocaleString('en-US');
  const [all, , right, , , , named] = [0, 1, 2, 3, 4, 5, 6].map((i) => sum.short[i] + sum.long[i]);
  ok(sum.long[0] === sum.long[2] && md.includes(`on ${num(all)} CSV files of made-up text in 8 encodings, Automatic was right for all ${sum.long[0]} files of 120 cells and for ${num(sum.short[2])} of ${num(sum.short[0])} short ones, up to 12 cells. For ${named} of the ${all - right} it got wrong, the other encoding it named was the right one`), `the counts of the page: ${num(all)}, ${sum.long[0]}, ${num(sum.short[2])} of ${num(sum.short[0])}, ${named} of ${all - right}`);
  said.push('page: its example, its quoted words and its encoding counts hold');
}

// ---------- time in step with the length ----------
{
  const cpu = async (f) => { const s = process.cpuUsage(); await f(); const u = process.cpuUsage(s); return (u.user + u.system) / 1000; };
  const SHAPES = { 'quote after quote': '"a"b,', 'one long quoted cell of quotes': null, 'line breaks in quotes': '"\n', 'CR in quotes': '"\r\r', 'sep-like rows': 'sep=;\n', 'bars': 'a|', 'open tags': '<tr ' };
  for (const [what, unit] of Object.entries(SHAPES)) {
    const make = (k) => (unit ? unit.repeat(k / unit.length) : '"' + '""'.repeat(k / 2) + '"x'), ms = [];
    for (const k of [250000, 1000000]) { const b = new Blob([make(k)]); await convert(b, { encoding: 'utf-8', delimiter: ',', to: 'csv' }); ms.push(Math.min(await cpu(() => preview(b, { encoding: 'utf-8' })), await cpu(() => preview(b, { encoding: 'utf-8' })))); }
    ok(ms[1] < 60 || ms[1] < 8 * ms[0], `${what}: ${ms.map((x) => x.toFixed(1))} ms for 250,000 and 1,000,000 characters`);
  }
}
console.log(said.join('\n'));
console.log(`csv-read: ${n} checks`);
