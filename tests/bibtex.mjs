// BibTeX to CSV or Excel: Node checks of the reader (src/bib-read.js, src/bib-tex.js) and the copies
// (src/bib-sheet.js) on the made-up files of research/bibtex-to-csv/make_samples.mjs, judged by
// research/bibtex-to-csv/check.py (a second reader in Python that shares no code with the page) and by what the
// generator wrote down for each file.
//   node tests/bibtex.mjs        (exit 0: all passed; one line per group)
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as fflate from 'fflate';
import { BibReader, LIMITS, decode, columns, cellsOf, rowsOf, KINDS, CELL } from '../src/bib-read.js';
import { texText, splitNames, squeeze } from '../src/bib-tex.js';
import { readAll, viewOf, saveCopy, problemLine, PROBLEM_WORDS, notesOf, NOTES, XLSX_ROWS, READ_KEYS, LISTED_KEYS } from '../src/bib-sheet.js';
import { linear } from './timing.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import * as writers from '../src/wa-chat-sheet.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/bibtex-to-csv');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bib-node-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const DEV = path.join(tmp, 'dev');
execFileSync(process.execPath, [path.join(RES, 'make_samples.mjs'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const py = (...a) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...a], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const filesOf = (set, e) => (e.files || [set]).map((f) => ({ name: f, bytes: new Uint8Array(fs.readFileSync(path.join(DEV, f))) }));
const said = [];
// every row of a table in the default columns (or one per author)
function tableOf(res, perAuthor = false) {
  const cols = columns(res, { perAuthor }), rows = [];
  for (let k = 0; k < res.entries.length; k++) for (const r of rowsOf(res, k, cols, cellsOf(res, k, null))) rows.push(r.map(String));
  return { head: cols.head, rows };
}

{ // A. the second reader reads every made-up file as the generator wrote it
  const r = py('--expected', path.join(DEV, 'expected.json'), DEV);
  assert.ok(r.same, 'check.py against expected.json: ' + JSON.stringify(r.differ).slice(0, 2000));
  said.push(`A. check.py: ${r.files} file sets, ${r.cells} cells as the generator wrote them`);
}
const read = {};
{ // B. the page's reader: the cells the generator wrote down, entries = rows + entries not read, the lines of those
  let cells = 0, sets = 0;
  for (const [set, e] of Object.entries(EXP)) {
    const out = readAll(filesOf(set, e));
    assert.ok(!out.error, set + ': ' + JSON.stringify(out.error));
    const res = out.res, t = tableOf(res);
    read[set] = out;
    // every entry written is a row or a line of the list of entries not read (and no row more)
    assert.equal(t.rows.length, e.entries, `${set}: rows`);
    assert.equal(res.counts.unreadable, e.unreadable, `${set}: entries not read`);
    assert.equal(t.rows.length + res.counts.unreadable, e.entries + e.unreadable, `${set}: entries written = rows + entries not read`);
    assert.equal(res.problems.filter((p) => p[3] === 'unreadable').length, res.counts.unreadable, `${set}: each entry not read is listed`);
    if (e.unreadableLines) assert.deepEqual(res.problems.filter((p) => p[3] === 'unreadable').map((p) => p[1]), e.unreadableLines, `${set}: lines of the entries not read`);
    const byKey = new Map();
    for (const r of t.rows) if (!byKey.has(r[0])) byKey.set(r[0], Object.fromEntries(t.head.map((h, i) => [h, r[i]])));
    for (const [key, want] of Object.entries(e.cells)) for (const [h, v] of Object.entries(want)) {
      const got = byKey.get(key) && byKey.get(key)[h];
      assert.equal(got, v, `${set} ${key} ${h}: ${JSON.stringify(got).slice(0, 200)} instead of ${JSON.stringify(v).slice(0, 200)}`);
      cells++;
    }
    if (e.problems) for (const [k, n] of Object.entries(e.problems)) assert.equal(res.problems.filter((p) => p[3] === k).length, n, `${set}: problems of kind ${k}`);
    if (e.blocks !== undefined) assert.equal(res.counts.blocks, e.blocks, `${set}: blocks`);
    if (e.renamed !== undefined) assert.equal(res.counts.renamed, e.renamed, `${set}: renamed`);
    if (e.encoding) assert.equal(res.files[0].encoding, e.encoding, `${set}: encoding`);
    if (e.etal !== undefined) assert.equal(res.counts.etal, e.etal, `${set}: author lists ending with others`);
    if (e.rowsPerAuthor !== undefined) assert.equal(res.rowsPerAuthor, e.rowsPerAuthor, `${set}: rows with one per author ("others" no row)`);
    if (e.duplicateDetail) assert.deepEqual(res.problems.filter((p) => p[3] === 'duplicate').map((p) => p[4]), [e.duplicateDetail], `${set}: duplicate across files`);
    sets++;
  }
  // the empty file and the file with no entry: refused in words (not a table of nothing)
  assert.equal(readAll([{ name: 'r01-empty.bib', bytes: new Uint8Array(0) }]).error.code, 'empty', 'empty file');
  assert.equal(readAll([{ name: 'r02-no-entries.bib', bytes: new Uint8Array(fs.readFileSync(path.join(DEV, 'r02-no-entries.bib'))) }]).error.code, 'no-entries', 'no entries');
  // a file whose entries could none be read: a result with no rows, its entries and blocks listed (not "no entry")
  const none = read['s15-not-read.bib'].res;
  assert.deepEqual([none.entries.length, none.counts.unreadable, none.counts.badBlocks, none.problems.map((p) => [p[1], p[2], p[3]])], [0, 2, 2, [[1, 'bad1', 'unreadable'], [2, '@string brk', 'block'], [3, '@comment', 'block'], [4, 'bad2', 'unreadable']]], 'nothing read: each listed');
  said.push(`B. the page's reader: ${sets} file sets, ${cells} cells as the generator wrote them; in each, entries written = rows + entries not read, and each entry not read listed with its line (blocks not read listed apart); an empty file and a file with no entry refused, a file whose entries could none be read listed`);
}
{ // C. the page's reader and check.py give the same table and the same problems, every file, both row forms
  let n = 0;
  for (const [set, e] of Object.entries(EXP)) {
    for (const per of [false, true]) {
      const d = py('--dump', ...(per ? ['--per-author'] : []), ...(e.files || [set]).map((f) => path.join(DEV, f)));
      const res = read[set].res, t = tableOf(res, per);
      assert.deepEqual(t.head, d.header, `${set}${per ? ' per author' : ''}: header`);
      for (let i = 0; i < Math.max(t.rows.length, d.rows.length); i++) assert.deepEqual(t.rows[i], d.rows[i], `${set}${per ? ' per author' : ''}: row ${i + 1}`);
      assert.deepEqual(res.problems.map((p) => [res.files[p[0]].name, ...p.slice(1)]), d.problems, `${set}: problems`);
      for (const k of ['unreadable', 'badBlocks', 'duplicates', 'repeated', 'undefined', 'missing', 'loops', 'years', 'inherited', 'inheritedFields', 'blocks', 'etal']) assert.equal(res.counts[k], d.counts[k] || 0, `${set}: count ${k}`);
      if (per) assert.equal(res.rowsPerAuthor, t.rows.length, `${set}: rows per author counted before saving`);
      n++;
    }
  }
  // math and commands are counted when the cells are made (both readers count once per cell)
  for (const [set, e] of Object.entries(EXP)) {
    const res = read[set].res, c = { math: 0, commands: 0 };
    for (let k = 0; k < res.entries.length; k++) cellsOf(res, k, c);
    const d = py('--dump', ...(e.files || [set]).map((f) => path.join(DEV, f)));
    assert.deepEqual([c.math, c.commands], [d.counts.math || 0, d.counts.commands || 0], `${set}: math and commands`);
  }
  said.push(`C. the page's reader and check.py: the same header, rows, problems and counts in ${n} readings (each file set with one row per entry and one per author)`);
}
{ // D. the copies, read back by check.py: every cell, the Problems sheet, no formula or link; CSV with a byte order mark
  let n = 0;
  for (const [set, e] of Object.entries(EXP)) {
    if (!read[set].res.entries.length) { // nothing read: no copy, in words
      for (const out of ['xlsx', 'csv']) assert.throws(() => saveCopy(read[set].res, { out, writers, fflate }), (x) => x.code === 'nothing', `${set}: no copy of nothing`);
      continue;
    }
    for (const [out, per] of [['xlsx', false], ['csv', false], ...(['s01-references.bib', 'm1+m2', 's16-names.bib'].includes(set) ? [['xlsx', true], ['csv', true]] : [])]) {
      const c = saveCopy(read[set].res, { out, perAuthor: per, writers, fflate });
      const f = path.join(tmp, `${set.replace(/[^\w.-]/g, '_')}-${per ? 'a' : 'e'}.${out}`);
      fs.writeFileSync(f, Buffer.from(await c.blob.arrayBuffer()));
      const j = py('--copy', f, ...(per ? ['--per-author'] : []), ...(e.files || [set]).map((x) => path.join(DEV, x)));
      assert.ok(j.same, `${set} ${out}${per ? ' per author' : ''}: ` + JSON.stringify(j).slice(0, 1500));
      if (out === 'csv') assert.equal(j.bytes_same, true, `${set}: the CSV byte for byte as RFC 4180 writes it`); else assert.deepEqual(j.kind_diffs, [], `${set}: text cells, Line and Author # numbers`);
      if (out === 'xlsx') { assert.ok(j.formulas === 0 && j.hyperlinks === 0 && j.zip_bad === null, `${set}: no formula, no link, a sound ZIP`); assert.deepEqual(j.sheets, ['Entries', ...(read[set].res.problems.length ? ['Problems'] : []), 'Notes'], `${set}: sheets`); } else assert.ok(j.bom && j.crlf, `${set}: CSV with a byte order mark and CR LF`);
      if (out === 'csv' && e.formulas !== undefined) assert.equal(c.formulas, e.formulas, `${set}: formula-like cells counted`);
      if (e.cut !== undefined) assert.equal(c.counts.cut, e.cut, `${set}: cut cells`);
      assert.equal(c.rows, per ? read[set].res.rowsPerAuthor : read[set].res.entries.length, `${set}: rows written`);
      n++;
    }
  }
  // the Problems sheet holds the first LIMITS.listed (10,000) and the Notes sheet counts all: 10,001 years not digits
  {
    const te = new TextEncoder(), big = readAll([{ name: 'p.bib', bytes: te.encode(Array.from({ length: 10001 }, (_, i) => `@misc{y${i}, year = {x${i}}}`).join('\n') + '\n') }]).res;
    const c = saveCopy(big, { out: 'xlsx', writers, fflate }), f = path.join(tmp, 'problems-10001.xlsx');
    fs.writeFileSync(f, Buffer.from(await c.blob.arrayBuffer()));
    const sheets = JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys\nsys.path.insert(0, sys.argv[2])\nimport check\nprint(json.dumps({k: len(v) for k, v in check.xlsx_sheets(sys.argv[1])[0].items()}))', f, RES], { encoding: 'utf8' }));
    assert.deepEqual([LIMITS.listed, sheets.Problems], [10000, 10001], 'Problems sheet: a header and the first 10,000 of 10,001');
  }
  said.push(`D. ${n} copies (.xlsx and CSV of every file set, one row per author for three) the same as check.py in every cell and on the Problems sheet; text cells (Line and Author # numbers); no formula, no link; CSV byte for byte as RFC 4180 writes it, with a byte order mark; no copy of a file with no entry read; the Problems sheet of 10,001 problems holds the first 10,000`);
}
{ // E. the list of places to check: one problem of each kind, with its line and words
  const all = Object.values(read).flatMap((x) => x.res.problems.map((p) => [x.res, p]));
  for (const k of KINDS) assert.ok(all.some(([, p]) => p[3] === k), 'a problem of kind ' + k);
  const s2 = read['s02-problems.bib'].res, lines = s2.problems.map((p) => problemLine([s2.files[p[0]].name, ...p.slice(1)], false));
  for (const want of ['Line 5 · DUP: Same citation key as an earlier entry (line 1)', 'Line 9 · twice: Field given twice (the first is used) (title)', 'Line 9 · twice: Abbreviation not defined before use (kept as its name) (nowhere)', 'Line 14 · year1: Year is not a number (in press)'])
    assert.ok(lines.includes(want), 'problem line: ' + want + ' in ' + lines.join(' | '));
  const s5 = read['s05-unclosed.bib'].res;
  assert.ok(problemLine([s5.files[0].name, ...s5.problems[0].slice(1)], false).startsWith('Line 2 · open1: Not read (not closed before the next entry)'), 'unreadable line');
  const m = read['m1+m2'].res;
  assert.equal(problemLine([m.files[m.problems[0][0]].name, ...m.problems[0].slice(1)], true), 'm2-second.bib line 2 · same: Same citation key as an earlier entry (m1-first.bib line 3)', 'two files: the file named');
  assert.deepEqual(Object.keys(PROBLEM_WORDS).sort(), [...KINDS].sort(), 'words for every kind');
  assert.deepEqual([read['s06-deep.bib'].res.counts.deep, read['s05-unclosed.bib'].res.counts.deep], [1, 0], 'entries too deep counted apart');
  // the page's own sentences (cut out of its code): what is listed where, by the number found
  const P = await pageCode('bibtex-to-csv', ['notesFor', 'placesLine'], { notesOf, READ_KEYS, LISTED_KEYS, LIMITS });
  const years = (n) => viewOf(readAll([{ name: 'a.bib', bytes: Buffer.from('@misc{ok, title = {t}}\n' + Array.from({ length: n }, (_, i) => `@misc{y${i}, year = {x}}`).join('\n')) }]).res);
  const told = [];
  for (const n of [0, 1, 20, 21, 10000, 10001]) { const v = years(n); told.push([P.placesLine(v, 'xlsx'), P.placesLine(v, 'csv')]); }
  assert.deepEqual(told, [['', ''],
    [' Places to check: 1, listed above and on the Problems sheet.', ' Places to check: 1, listed above (the .xlsx has them on a Problems sheet).'],
    [' Places to check: 20, listed above and on the Problems sheet.', ' Places to check: 20, listed above (the .xlsx has them on a Problems sheet).'],
    [' Places to check: 21; the first 20 are listed above, and the Problems sheet has each.', ' Places to check: 21; the first 20 are listed above (the .xlsx has a Problems sheet for more).'],
    [' Places to check: 10,000; the first 20 are listed above, and the Problems sheet has each.', ' Places to check: 10,000; the first 20 are listed above (the .xlsx has a Problems sheet for more).'],
    [' Places to check: 10,001; the first 20 are listed above, the first 10,000 on the Problems sheet.', ' Places to check: 10,001; the first 20 are listed above (the .xlsx has a Problems sheet for more).']], 'the places to check after saving');
  const mixed = readAll([{ name: 'bad.bib', bytes: Buffer.from('@article{k, title={x\n') }, { name: 'none.bib', bytes: Buffer.from('plain text\n') }, { name: 'ok.bib', bytes: Buffer.from('@misc{a, title={t}}\n') }]).res;
  assert.deepEqual(P.notesFor(viewOf(mixed)).first.filter((x) => x.startsWith('No entry')), ['No entry was found in none.bib.'], 'a file whose entries could not be read is not said to hold none');
  // an "@" at the end of a name, with spaces before the next entry: found as before the search went past names
  for (const s of ['x@a@ article{k1, title={t}}', 'x @a@\narticle{k1, title={t}}', '@a@a@ article{k1, title={t}}'])
    assert.deepEqual(readAll([{ name: 'a.bib', bytes: Buffer.from(s) }]).res.entries.map((e) => e.key), ['k1'], 'entry after a name that ends in @: ' + s);
  said.push(`E. the list of places to check: each of the ${KINDS.length} kinds found in a made-up file, said with its line, key and words (and the file, when there are two)`);
}
{ // F. LaTeX to text, case by case (the second reader agrees in C; here the words of the rules on the page)
  const T = [['{\\"u}', 'ü'], ['\\"{u}', 'ü'], ['\\"u', 'ü'], ['\\\' e', 'é'], ['\\c c', 'ç'], ['\\v{S}', 'Š'], ['\\\'{\\i}', 'í'], ['\\"\\i', 'ï'], ['{\\o}', 'ø'], ['\\ss{}', 'ß'],
    ['\\\'{}', "\\'"], ['$a_{1}$ and $$b$$', '$a_{1}$ and $$b$$'], ['\\foo{x}{y} z', '\\foo{x}{y} z'], ['\\foo bar', '\\foo bar'], ['a~b', 'a b'], ['10--20', '10--20'], ['``q\'\'', "``q''"],
    ['\\emph{a} {\\em b}', 'a b'], ['\\url{a~b%c}', 'a~b%c'], ['{a\\}b}', 'a}b'], ['{never closed', 'never closed'], ['x}y', 'xy'], ['\\\'😀', '😀́'], ['\\', '\\'], ['a  \n\t b', 'a b']];
  for (const [i, w] of T) assert.equal(texText(i, null), w, 'texText ' + JSON.stringify(i));
  assert.deepEqual(splitNames('A and B AND C and {D and E} andrew'), ['A', 'B', 'C', '{D and E} andrew'], 'names');
  assert.deepEqual(splitNames(' and A'), ['A'], 'names: an "and" first leaves no empty name');
  const c = { math: 0, commands: 0 }; texText('$x$ \\foo{y} \\\'{}', c);
  assert.deepEqual(c, { math: 1, commands: 2 }, 'math and commands counted');
  said.push(`F. LaTeX to text: ${T.length} cases (accents in four forms, dotless i, special letters, math and unknown commands kept, ~, dashes and quotes kept, switches, url, braces never closed, an emoji under an accent)`);
}
{ // G. Windows-1252 as WHATWG reads it: every byte, the same as Python's cp1252 with the five undefined as C1
  const all = new Uint8Array(256).map((_, i) => i);
  const js = decode(Uint8Array.from([0xff, ...all])); // (0xff first: not UTF-8, no byte order mark)
  const p = JSON.parse(execFileSync('python3', ['-I', '-c', 'import json\nout=[]\nfor b in range(256):\n  try: out.append(bytes([b]).decode("cp1252"))\n  except UnicodeDecodeError: out.append(chr(b))\nprint(json.dumps("\\u00ff"+"".join(out)))'], { encoding: 'utf8' }));
  assert.equal(js.encoding, 'windows-1252'); assert.equal(js.text, p, 'every byte');
  // 0x80-0x9F after a run of ASCII (a browser's own decoder of that name read them as C1 there)
  assert.equal(decode(Uint8Array.from([...Buffer.from('abcdefghij'), 0x80, 0x93, 0xe9])).text, 'abcdefghij€“é', 'after ASCII');
  assert.equal(decode(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41])).text, 'A', 'UTF-8 byte order mark');
  said.push('G. Windows-1252: all 256 bytes the same as Python cp1252 (undefined five as C1), also after a run of ASCII; byte order marks');
}
{ // H. limits: each over by one gives its code and limit, before the thing is made
  const te = new TextEncoder(), L = { ...LIMITS };
  const ref = (text, limits = L) => readAll([{ name: 'h.bib', bytes: te.encode(text) }], null, limits).error;
  let e = ref('@misc{a,}\n'.repeat(5), { ...L, entries: 4 });
  assert.deepEqual([e.code, e.limit], ['entries', 4], 'entries');
  // entries not read count toward it too (a block not read does not)
  e = ref('@misc{a,}\n'.repeat(4) + '@misc{b, title = {x\n', { ...L, entries: 4 });
  assert.deepEqual([e && e.code, e && e.limit], ['entries', 4], 'entries: one not read is one more');
  assert.equal(ref('@misc{a,}\n'.repeat(4) + '@string{b = {x\n', { ...L, entries: 4 }), undefined, 'a block not read is no entry');
  e = ref('@string{s0 = "xxxxxxxxxx"}\n' + Array.from({ length: 12 }, (_, i) => `@string{s${i + 1} = s${i} # s${i}}`).join('\n') + '\n@misc{a, note = s12}\n', { ...L, chars: 20000 });
  assert.deepEqual([e.code, e.limit], ['chars', 20000], '@string grown with #');
  e = ref('@misc{a, ' + Array.from({ length: 11 }, (_, i) => `f${i} = {x}`).join(', ') + '}\n', { ...L, fields: 10 });
  assert.deepEqual([e.code, e.limit], ['fields', 10], 'field names');
  e = ref('@misc{a, note = {' + 'x'.repeat(100) + '}}\n', { ...L, fileBytes: 50 });
  assert.deepEqual([e.code, e.limit], ['file-bytes', 50], 'bytes of a file');
  e = readAll([{ name: 'a.bib', bytes: te.encode('@misc{a,}\n'.repeat(4)) }, { name: 'b.bib', bytes: te.encode('@misc{b,}\n'.repeat(4)) }], null, { ...L, totalBytes: 60 }).error;
  assert.deepEqual([e.code, e.limit, e.file], ['total-bytes', 60, 'b.bib'], 'bytes of all files, the file named');
  const ok = readAll([{ name: 'a.bib', bytes: te.encode('@misc{a, author = {A and B}}\n'.repeat(3)) }]).res;
  assert.throws(() => saveCopy(ok, { out: 'csv', writers, outChars: 10 }), (x) => x.code === 'output' && x.info.limit === 10, 'characters of a copy');
  assert.equal(XLSX_ROWS, 1048575, 'rows of a sheet under its header: 1,048,576 in all');
  assert.throws(() => saveCopy({ ...ok, rowsPerAuthor: 1048576 }, { out: 'xlsx', perAuthor: true, writers, fflate }), (x) => x.code === 'rows' && x.info.limit === 1048575 && x.info.rows === 1048576, 'rows of a sheet');
  said.push('H. limits (entries, @string characters, field names, bytes of a file and of all files, characters of a copy, rows of a sheet): each refused with its code and limit');
}
{ // I. time in step with the input: hostile shapes of a .bib (processor time of 100,000 and 300,000)
  const te = new TextEncoder();
  const time = (name, make) => linear(assert.ok, { name, make });
  const readText = (text) => () => readAll([{ name: 'h.bib', bytes: te.encode(text) }]);
  await time('entries never closed, one per line', (n) => readText('@misc{a, title = {x\n'.repeat(Math.floor(n / 20))));
  await time('one brace never closed, no entry after it', (n) => readText('@misc{a, title = {' + 'x '.repeat(n / 2)));
  await time('"@" repeated', (n) => readText('@'.repeat(n)));
  await time('lines that start "@a" with no brace', (n) => readText('@misc{a, title = {\n' + '@aaaa\n'.repeat(Math.floor(n / 6))));
  await time('names that end in "@" and spaces (@a@ @a@ …)', (n) => readText('@article{ok,title={x}}\n' + '@a@ '.repeat(Math.floor(n / 4))));
  await time('"@" inside the name after an "@" (@a@a@a…)', (n) => readText('@article{ok,title={x}}\n' + '@a'.repeat(Math.floor(n / 2))));
  await time('"@" inside names, after spaces and on lines', (n) => readText('@ a@b@c d\n'.repeat(Math.floor(n / 10))));
  await time('a long run of spaces between names', (n) => () => splitNames('A' + ' '.repeat(n) + 'B'));
  await time('names split many times', (n) => () => splitNames('A and '.repeat(Math.floor(n / 6))));
  await time('nested groups, 100 deep, repeated', (n) => { const g = '{'.repeat(100) + 'x' + '}'.repeat(100); return () => texText(g.repeat(Math.floor(n / 201)), null); });
  await time('unknown commands with groups', (n) => () => texText('\\foo{a}{b}'.repeat(Math.floor(n / 10)), null));
  await time('a $ never closed', (n) => () => texText('$' + 'x'.repeat(n), null));
  await time('accents over and over', (n) => () => texText('\\"{u}'.repeat(Math.floor(n / 5)), null));
  await time('spaces squeezed', (n) => () => squeeze(' a'.repeat(n / 2)));
  await time('a crossref chain', (n) => readText(Array.from({ length: Math.floor(n / 40) }, (_, i) => `@misc{k${i}, crossref = {k${i + 1}}}`).join('\n')));
  said.push('I. time in step with the input (processor time, 100,000 and 300,000): 15 hostile shapes');
}
{ // J. the page's view: the first rows, the first problems, the counts said
  const v = viewOf(read['s01-references.bib'].res);
  assert.equal(v.preview.length, Math.min(50, v.entries), 'preview rows');
  assert.deepEqual(v.head, columns(read['s01-references.bib'].res).head, 'preview columns');
  const n = notesOf({ ...read['s02-problems.bib'].res.counts, cut: 0, math: 0, commands: 0 });
  assert.ok(n.some((x) => x.text === 'Citation keys given more than once (every row is kept; each later one is listed): 1' && x.first), 'a note: ' + n.map((x) => x.text).join(' | '));
  assert.equal(NOTES.length, new Set(NOTES.map((x) => x[0])).size, 'one sentence per count');
  said.push('J. the page\'s view (50 rows, columns as saved) and its notes');
}
console.log(said.join('\n'));
