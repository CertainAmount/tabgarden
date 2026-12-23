// Fix CSV for Excel loses nothing without a word: the characters of a file = the characters of the .xlsx cells + separators,
// line ends and quotes of RFC 4180 + what the page counts (cells that go on after their closing quote, lines a quote took
// in, a quote never closed, a first line sep=). Judged by research/fix-csv-for-excel/kept.py (Python's standard library, no
// part of the page's code) on files written by hand, 3,000 random ones made of the characters that matter, and the test
// files of make_samples.py. The CSV copies are held against the text itself. Then the reader is broken in seven ways on
// purpose, and the judge must find each.
//   node tests/csv-kept.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs'; import path from 'path'; import os from 'os'; import assert from 'assert'; import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import * as fflate from 'fflate';
import { convert, sepLine, DELIMITERS, NO_SPLIT } from '../src/csv-read.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SRC = path.join(HERE, '../src'), RES = path.join(HERE, '../research/fix-csv-for-excel');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-kept-'));
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }, ok = (c, m) => { assert.ok(c, m); n++; };

const HAND = [
  ['text after a closing quote', ',', 'name,size,n\nTV,"5" wide",1\nTV,"a""b" c,2\n'],
  ['lines taken in by a quote', '\t', 'a\tb\n1\t"5 inch\n2\tx\n3\t6" screen\n4\ty\n'],
  ['two of them, CR LF', ',', '"a\r\nb"c,"d\r\n\r\ne" f\r\n"x"y\r\n'],
  ['a quote never closed', ',', 'a,b\n1,"x\n2,y ""z""\n'],
  ['a quote never closed at the very end', ',', 'a,"'], ['one quote', ',', '"'], ['closed at the very end', ',', 'a,"b"'],
  ['quote and CR', ',', '"a"\r"b"\r\n"c"\n\r'], ['CR in quotes at the end of a cell', ';', '"a\r";"b\r\n";"\n"\r\n'],
  ['separator last', ',', 'a,\nb,'], ['empty rows', ',', '\n\n,\n\r\n'], ['quoted empty', ',', '"",""\n""\n'],
  ['sep=;', ';', 'sep=;\r\na;"b" c\r\n'], ['sep= and tab', '\t', 'SEP=\t\n1\t2\n'], ['sep=: is a row', ',', 'sep=:\na,b\n'], ['sep=; quoted is a row', ';', '"sep=;"\na;b\n'], ['sep=; with more is a row', ';', 'sep=;x\na;b\n'], ['only sep=,', ',', 'sep=,'],
  ['bar', '|', 'a|"b|c"|"d"e\n'], ['not split', NO_SPLIT, 'a,b;c\t"d"\n"x\ny"\n"p",q\n'],
  ['controls and _x0041_', ',', 'a\u0001,_x0041_,"\u0007"z\n'], ['byte order mark and more', ',', '\ufeff"a"b,c\n'],
  ['spaces around quotes', ',', ' "a", "b" ,"c" \n'], ['long run of quotes', ',', '""""""x,"""",""x\n'],
];
let seed = 20261223; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
const ALPHABET = ['"', '"', '"', ',', ';', '\t', '|', '\n', '\r', '\r\n', '""', 'a', '0', '한', '😀', ' ', '1.5'];
const files = [...HAND];
for (let i = 0; i < 3000; i++) files.push([`random ${i}`, DELIMITERS[rnd(DELIMITERS.length)], (rnd(20) ? '' : 'sep=;\n') + Array.from({ length: 1 + rnd(24) }, () => ALPHABET[rnd(ALPHABET.length)]).join('')]);

// one set of files through one reader, and the judge's answer
async function judge(convertWith, name, list, extra = []) {
  const dir = path.join(TMP, name); fs.mkdirSync(dir);
  const cases = [];
  for (const [i, [what, delimiter, text]] of list.entries()) {
    const source = `${i}.csv`, copy = `${i}.xlsx`, sep = sepLine(text.replace(/^\ufeff/, ''));
    fs.writeFileSync(path.join(dir, source), text);
    const r = await convertWith(new Blob([text]), { encoding: 'utf-8', delimiter, to: 'xlsx', fflate });
    fs.writeFileSync(path.join(dir, copy), Buffer.from(await r.blob.arrayBuffer()));
    cases.push({ name: what, source, copy, codec: 'utf-8', sep: delimiter === NO_SPLIT ? '' : delimiter, notes: r.notes, line: !!(sep && sep.ok) });
  }
  fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify([...cases, ...extra]));
  return JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'kept.py'), dir], { encoding: 'utf8', maxBuffer: 1 << 26 }));
}
const said = await judge(convert, 'all', files);
eq(said.wrong, [], 'every character of every file is in a cell, a part of RFC 4180, or counted');
eq(said.files, files.length, 'files judged');
ok(said.outside > 1500, 'files that break RFC 4180: ' + said.outside);

// the CSV copies are the text itself, whatever the quotes; the reader gives the same rows and counts in any pieces
for (const [what, delimiter, text] of files.slice(0, 600)) {
  const bare = text.replace(/^\ufeff/, '');
  for (const to of ['csv', 'csv-bom']) eq(Buffer.from(await (await convert(new Blob([text]), { encoding: 'utf-8', delimiter, to })).blob.arrayBuffer()).toString('utf8'), (to === 'csv' ? '' : '\ufeff') + bare, `${what}: ${to} copy`);
}

// broken on purpose: a copy of the reader with one line changed
const MUTANTS = [
  ['the quotes of such a cell dropped, as before December 23, 2026', "this.add(`\"${f.replace(/\"/g, '\"\"')}\"`);", 'this.add(f);'],
  ['its doubled quotes written once', "f.replace(/\"/g, '\"\"')", 'f'],
  ['lines taken in not counted apart', 'if (this.breaks) { if (!joined.n++)', 'if (false) { if (!joined.n++)'],
  ['the row where the quote ends, not where it opens', 'at = this.openedAt;', 'at = this.rows;'],
  ['CR LF counted as two breaks', "if (!(i ? t[i - 1] === '\\r' : this.cr)) this.breaks++;", 'this.breaks++;'],
  ['a line break inside quotes ends the row', 'this.inQ = true; this.started = true;', 'this.inQ = false; this.started = true;'],
  ['the line sep= left out without a word', 'skip = sep && sep.ok ? sep.chars : 0; // the line', 'skip = sep ? sep.chars : 0; // the line'],
];
const source = fs.readFileSync(path.join(SRC, 'csv-read.js'), 'utf8').replaceAll("from './", `from '${pathToFileURL(SRC).href}/`);
for (const [i, [what, from, to]] of MUTANTS.entries()) {
  ok(source.split(from).length === 2, `mutant "${what}": its line is in src/csv-read.js once`);
  const p = path.join(TMP, `mutant-${i}.mjs`); fs.writeFileSync(p, source.replace(from, to));
  const bad = await import(pathToFileURL(p).href);
  const r = await judge(bad.convert, `m${i}`, files.slice(0, 200));
  ok(r.wrong.length > 0, `mutant "${what}" is found`);
}
console.log(`csv-kept: ${said.files} files (${said.outside} outside RFC 4180), ${said.chars} characters, ${said.cells} cells: ${said.wrong.length} with something missing; ${MUTANTS.length} broken copies found; ${n} checks`);
