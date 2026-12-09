// XML to Excel engine (src/xml-table-read.js) in Node, run as its worker runs it (TableJobs): the rules of the page
// (the table "Which value goes to which column", the row element, XML 1.0 and Namespaces in XML 1.0) as unit cases;
// the judge (research/xml-to-excel/check.py, a separate reader in Python on expat) first given saved files with a fault
// it must report; every made-up test file (research/xml-to-excel/make_samples.py) and public sample
// (fixtures/public-samples/xml) saved as .xlsx and CSV and judged; 1,000 and more made-up XML files of random shape
// (seeded) saved and judged; the engine changed in one expression each (research/xml-to-excel/mutate.mjs), each change
// caught; the limits at their values; and the time of hostile inputs growing with their size, not faster
// (tests/timing.mjs linear()).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/xml-to-excel');
const PUBLIC = path.join(ROOT, '../fixtures/public-samples/xml');
const M = await import(path.join(RES, 'measure.mjs'));
const { engineMutations, runMutation } = await import(path.join(RES, 'mutate.mjs'));
const { R: E, jobs } = await M.jobsOf();
const T = await M.strings();
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const enc = new TextEncoder();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xml-'));
const file = (text, name = 't.xml') => new File([typeof text === 'string' ? enc.encode(text) : text], name);

// one file through the jobs: { scan, view, csv (text), xlsx (answer) } or { error }
async function table(text, settings = {}, { xlsx = false, sep = ',', bom = false } = {}) {
  const J = jobs();
  const o = await J.run({ type: 'open', file: file(text) }, () => {});
  if (o.error) return { error: o.error };
  const row = settings.row ? (o.scan.candidates.find((c) => c.path === settings.row) || {}).id ?? (settings.row === o.scan.pick.path ? o.scan.pick.id : -1) : o.scan.pick.id;
  const s = { row, repeat: settings.repeat || 'columns', ancestors: !!settings.ancestors };
  const p = await J.run({ type: 'plan', settings: s }, () => {});
  if (p.error) return { scan: o.scan, error: p.error };
  const c = await J.run({ type: 'save', settings: s, out: 'csv', sep, bom }, () => {});
  if (c.error) return { scan: o.scan, view: p.view, names: p.view.names, rows: p.view.preview, error: c.error };
  const out = { scan: o.scan, view: p.view, names: p.view.names, rows: p.view.preview, csv: new TextDecoder('utf-8', { ignoreBOM: true }).decode(await c.blob.arrayBuffer()), written: c.written };
  if (xlsx) out.xlsx = await J.run({ type: 'save', settings: s, out: 'xlsx', about: E.aboutRows('t.xml', o.scan, p.view, T) }, () => {});
  return out;
}
const refused = async (text, code, m) => { const r = await table(text); eq(r.error && r.error.code, code, `${m}: ${JSON.stringify(r.error || r.names)}`); return r.error; };

// ---------- the table: the rules of the page ----------
{ // attributes @a, children b, grandchildren b.c, b.@x; columns in the order they first come; empty and missing alike
  const r = await table('<list><item id="1"><b x="9">B</b><c><d>D</d></c></item><item id="2"><e/><b>B2</b></item></list>');
  eq(r.view.row.path, '/list/item', 'the repeating element is the row');
  eq(r.names, ['@id', 'b.@x', 'b', 'c.d'], 'column names and order');
  eq(r.rows, [['1', '9', 'B', 'D'], ['2', '', 'B2', '']], 'cells; an empty element and a missing one are both empty cells');
  eq([r.view.values, r.view.placed], [6, 6], 'every value in the table');
}
{ // no value in the table: no file made, neither .xlsx nor CSV (empty elements only; rows that hold none of the values)
  for (const [x, row, values] of [['<r><i/><i/></r>', null, 0], ['<r a="1"><i/><i/></r>', null, 1], ['<r><i><j/></i><i><j/></i><k>v</k></r>', null, 1]]) {
    const r = await table(x, row ? { row } : {}, { xlsx: true });
    eq([r.view.rows > 0, r.view.placed, r.view.values], [true, 0, values], `${x}: rows with no value`);
    eq(r.error && r.error.code, 'no-values', `${x}: no CSV made`);
    const J = jobs(); const o = await J.run({ type: 'open', file: file(x) }, () => {});
    const id = row ? o.scan.candidates.find((c) => c.path === row).id : o.scan.pick.id;
    const w = await J.run({ type: 'save', settings: { row: id, repeat: 'columns' }, out: 'xlsx', about: [] }, () => {});
    eq([w.error && w.error.code, w.blob], ['no-values', undefined], `${x}: no .xlsx made`);
  }
}
{ // a child twice in one row: b[1], b[2]; one cell with the choice; [1] kept only where a second exists
  const x = '<r><row><b>1</b><b>2</b><c>x</c></row><row><b>3</b><c>y</c></row></r>';
  const a = await table(x);
  eq(a.names, ['b[1]', 'b[2]', 'c'], 'b[1], b[2] and c');
  eq(a.rows, [['1', '2', 'x'], ['3', '', 'y']], 'repeats in columns');
  const b = await table(x, { repeat: 'join' });
  eq(b.names, ['b', 'c'], 'joined: one column');
  eq(b.rows, [['1\n2', 'x'], ['3', 'y']], 'joined with a line end');
  eq(b.view.joined, 1, 'joined values counted');
}
{ // mixed text: the row element's own text in #text (its pieces joined by a space), children in their own columns
  const r = await table('<doc><p>Hello <i>world</i> again</p><p>Two</p></doc>');
  eq(r.names, ['#text', 'i'], 'mixed text columns');
  eq(r.rows[0], ['Hello again', 'world'], 'text nodes of one element joined by a space, each trimmed');
  eq([r.view.values, r.view.placed], [4, 4], 'no text node lost');
}
{ // xml:space="preserve": white space kept and counted; a text of spaces alone is not a value without it
  const r = await table('<r><l xml:space="preserve">  a </l><l>   </l><l>  b  </l></r>');
  eq(r.rows, [['preserve', '  a '], ['', ''], ['', 'b']], 'preserve kept, others trimmed, spaces alone not a value');
  eq(r.view.values, 3, 'values: the attribute and two texts (spaces alone are not one)');
}
{ // CDATA and references are part of the text node; a comment or a processing instruction ends it
  const r = await table('<r><a>x<![CDATA[<y>]]>&amp;&#x41;&#66;z</a><a>one<!-- c -->two<?pi x?>three</a></r>');
  eq(r.rows.map((x) => x[0]), ['x<y>&ABz', 'one two three'], 'CDATA, references; comments and PIs split the text');
  eq([r.scan.counts.cdata, r.scan.counts.comments, r.scan.counts.pis], [1, 1, 1], 'counted');
}
{ // line ends (2.11) and attribute values (3.3.3): CR LF and CR become LF; a tab or line end in an attribute a space,
  // a character reference stays as it says
  const r = await table('<r>\r\n<a v="x\ty\r\nz" w="a&#9;b&#10;c">1\r2\r\n3</a><a v="2">2</a></r>');
  eq(r.rows[0], ['x y z', 'a\tb\nc', '1\n2\n3'], 'line ends and attribute normalisation');
}
{ // the row element: most values; then nearer the top; then first; nothing repeating: the root, one row
  eq((await table('<r><a><x>1</x></a><a><x>2</x></a><g><b>1</b><b>2</b><b>3</b></g></r>')).view.row.path, '/r/g/b', 'more values win over nearer the top');
  eq((await table('<r><g><b>1</b><b>2</b></g><a>1</a><a>2</a></r>')).view.row.path, '/r/a', 'the same values: nearer the top');
  eq((await table('<r><a>1</a><a>2</a><b>1</b><b>2</b></r>')).view.row.path, '/r/a', 'the same values and depth: the first');
  const one = await table('<settings mode="x"><a>1</a><b><c>2</c></b></settings>');
  eq([one.view.row.path, one.view.rows, one.scan.pick.repeats, one.names], ['/settings', 1, false, ['@mode', 'a', 'b.c']], 'nothing repeats: the root as one row');
  const nested = await table('<r><a><n>1</n><n>2</n></a><a><n>3</n></a></r>');
  eq(nested.view.row.path, '/r/a', 'a repeat inside a repeat: the outer one (its elements hold the inner ones values too)');
}
{ // a row element chosen: values outside it counted by path, listed; ancestors' attributes as columns with the choice
  const x = '<lib city="X"><shelf id="1" floor="2"><book>A</book></shelf><shelf id="2"><book>B</book><book>C</book></shelf><note>n</note></lib>';
  const a = await table(x, { row: '/lib/shelf/book' });
  eq([a.view.rows, a.view.values, a.view.placed], [3, 8, 3], 'rows of book');
  eq(a.view.outside.map((o) => `${o.path}:${o.n}`), ['/lib/shelf:3', '/lib:1', '/lib/note:1'], 'outside by path, most first');
  const b = await table(x, { row: '/lib/shelf/book', ancestors: true });
  eq(b.names, ['/lib/@city', '/lib/shelf/@id', '/lib/shelf/@floor', '#text'], 'ancestors as columns');
  eq(b.rows, [['X', '1', '2', 'A'], ['X', '2', '', 'B'], ['X', '2', '', 'C']], 'ancestors repeated on each row');
  eq([b.view.values, b.view.placed], [8, 7], 'an ancestor value counted once; the note still outside');
}
{ // namespaces: the prefix as written; one qname for two namespace names at one place: ~2
  const r = await table('<f xmlns:x="urn:a"><e><x:t>1</x:t></e><e xmlns:x="urn:b"><x:t>2</x:t></e></f>');
  eq(r.names, ['x:t', 'x:t~2'], 'a second namespace under the same qname');
  eq(r.view.nsSplit, [{ name: 'x:t', uris: ['urn:a', 'urn:b'] }], 'said');
  await refused('<a><p:b/></a>', 'unbound', 'an unbound prefix (Namespaces 1.0)');
  await refused('<a xmlns:p=""/>', 'namespace', 'an empty namespace name for a prefix');
  await refused('<a xmlns:xml="urn:x"/>', 'namespace', 'xml bound to another name');
  const d = await table('<a xmlns="urn:d"><b>1</b><b>2</b></a>');
  eq([d.names, d.scan.counts.nsDecls], [['#text'], 1], 'a default namespace: names as written, declaration not a value');
}
{ // entities (4.1, 4.2): simple internal ones expanded; undefined, external, markup kept as written and counted
  const r = await table('<!DOCTYPE r [<!ENTITY co "ACME &amp; Co"><!ENTITY two "&co; &#x2014; &co;"><!ENTITY m "<b>x</b>"><!ENTITY ext SYSTEM "x.xml"><!ATTLIST r a CDATA "d">]><r><a>&two;</a><a>&m;</a><a>&ext;</a><a>&nbsp;</a></r>');
  eq(r.rows.map((x) => x[0]), ['ACME & Co — ACME & Co', '&m;', '&ext;', '&nbsp;'], 'expanded and kept');
  const k = r.scan.counts;
  eq([k.refsExpanded, k.keptMarkup, k.keptExternal, k.keptUndefined, k.attlists], [1, 1, 1, 1, 1], 'counted by kind');
  ok(!r.names.includes('@a'), 'an ATTLIST default is not added as a value');
  await refused('<!DOCTYPE r [<!ENTITY a "&b;"><!ENTITY b "&a;">]><r>&a;</r>', 'entity-loop', 'an entity that refers to itself');
}
{ // encodings: BOM, declaration, UTF-16 without BOM; mistakes refused
  const utf16 = (s, le) => { const b = Buffer.from(s, 'utf16le'); if (!le) b.swap16(); return new Uint8Array([...(le ? [0xff, 0xfe] : [0xfe, 0xff]), ...b]); };
  eq((await table(utf16('<r><a>한</a><a>é</a></r>', true))).rows, [['한'], ['é']], 'UTF-16 LE with BOM');
  eq((await table(utf16('<r><a>한</a><a>é</a></r>', false))).rows, [['한'], ['é']], 'UTF-16 BE with BOM');
  eq((await table(new Uint8Array([...enc.encode('<?xml version="1.0" encoding="ISO-8859-1"?><r><a>'), 0xe9, 0x85, ...enc.encode('</a><a>b</a></r>')]))).rows[0], ['é\u0085'], 'ISO-8859-1 is ISO-8859-1 (0x85 is U+0085)');
  eq((await table(new Uint8Array([...enc.encode('<?xml version="1.0" encoding="windows-1252"?><r><a>'), 0x80, ...enc.encode('</a><a>b</a></r>')]))).rows[0], ['€'], 'windows-1252');
  await refused(new Uint8Array([...enc.encode('<?xml version="1.0"?><r>'), 0xc3, 0x28, ...enc.encode('</r>')]), 'bad-bytes', 'bad UTF-8');
  await refused('<?xml version="1.0" encoding="x-no-such"?><r/>', 'encoding', 'an unknown encoding');
  await refused('<?xml version="1.0" encoding="UTF-16"?><r/>', 'encoding-mismatch', 'UTF-16 named on UTF-8 bytes');
}
{ // not well-formed: refused with the line
  const e = await refused('<a>\n<b>text</c>\n</a>', 'mismatch', 'a wrong end tag');
  eq([e.line, e.name, e.want], [2, 'c', 'b'], 'the line and the names');
  await refused('<a><b>', 'unclosed', 'unclosed');
  await refused('<a>x\u0000</a>', 'bad-char', 'NUL');
  await refused('<a>1</a><b>2</b>', 'two-roots', 'two roots');
  await refused('', 'empty', 'empty');
  await refused('  ', 'no-root', 'white space only');
  await refused('<a b="1" b="2"/>', 'attr-twice', 'an attribute twice');
  await refused('<a><!-- x -- y --></a>', 'comment', '-- in a comment');
  await refused('<a>x]]>y</a>', 'cdata-end', ']]> in text');
  await refused('<a>&#0;</a>', 'bad-ref', 'a reference to a character XML does not allow');
  await refused('<a/><?xml version="1.0"?>', 'markup', 'a declaration after the root');
  await refused('<?xml version="2.0"?><a/>', 'version', 'XML 2.0');
  await refused('<a>x<</a>', 'lt-in-tag', 'a < alone');
  await refused('x<a/>', 'text-outside', 'text before the root');
  await refused('<a>&b</a>', 'bad-ref', 'a reference without ;');
  await refused(new Uint8Array([0x50, 0x4b, 3, 4]), 'zip', 'a ZIP file');
}
{ // the cells of the .xlsx: numbers only when Excel shows them as written; other forms text, counted
  const vals = ['12', '-3.25', '0', '0123', '10.50', '1E5', '2026-03-04', '3/4', '12:30', '12345678901234567', '123456789012345', '+5', '-0', 'abc'];
  const r = await table(`<r>${vals.map((v) => `<a>${v}</a>`).join('')}</r>`, {}, { xlsx: true });
  eq(vals.map(E.cellKind), ['number', 'number', 'number', 'zero', 'form', 'exponent', 'date', 'date', 'date', 'long', 'number', 'form', 'form', 'text'], 'kinds');
  eq(r.view.kinds, { number: 4, zero: 1, long: 1, exponent: 1, date: 3, form: 3, text: 1 }, 'counted');
  ok(r.xlsx.same, 'read back the same');
}
{ // a cell over 32,767 characters: cut in the .xlsx (not inside a surrogate pair) and counted; whole in the CSV
  const long = 'a'.repeat(32766) + '😀' + 'b';
  const r = await table(`<r><a>${long}</a><a>x</a></r>`, {}, { xlsx: true });
  eq([r.view.long, r.xlsx.written.cut], [1, 1], 'counted');
  ok(r.xlsx.same, 'read back the same with the cut cell');
  ok(r.csv.includes(long), 'the CSV keeps it whole');
}
{ // CSV: RFC 4180 quoting, CRLF, separators, BOM; formula-like cells kept and counted
  const r = await table('<r><a q=\'say "hi"\'>x,y</a><a q="=1+1">line\none</a></r>', {}, { sep: ';', bom: true });
  eq(r.csv, '﻿@q;#text\r\n"say ""hi""";x,y\r\n=1+1;"line\none"\r\n', 'semicolon, quotes, a line end inside a field');
  eq(r.written.formulas, 2, 'formula-like cells counted (the @q header and =1+1)');
  const t = await table('<r><a>x\ty</a><a>z</a></r>', {}, { sep: '\t' });
  eq(t.csv, '#text\r\n"x\ty"\r\nz\r\n', 'tab separated: a tab in a field quoted');
}
{ // read-back: an empty row between rows with values still matches (rows by their number)
  const r = await table('<r><a>1</a><a/><a>3</a><a/></r>', {}, { xlsx: true });
  eq([r.xlsx.same, r.xlsx.written.rows, r.xlsx.written.last, r.xlsx.back.rows], [true, 4, 3, 3], 'empty rows');
  eq(r.csv, '#text\r\n1\r\n""\r\n3\r\n""\r\n', 'a CSV row of one empty cell written "", not as an empty line');
}
{ // the "About this table" sheet: what the page said
  const r = await table('<!DOCTYPE r [<!ENTITY ext SYSTEM "x">]><r k="v"><a>0123</a><a>&ext;</a></r>', {}, { xlsx: true });
  const rows = E.aboutRows('t.xml', r.scan, r.view, T);
  eq(rows.map((x) => x[0]), [T.xeAboutFile, T.xeAboutRow, T.xeAboutRows, T.xeAboutColumns, T.xeAboutValues, T.xeAboutPlaced, T.xeAboutOutside.replace('{path}', '/r'), T.xeAboutZero, T.xeAboutKept], 'about rows');
}
{ // more columns than Excel's 16,384: shared cells, said; an .xlsx refused past Excel's rows and columns
  const wide = await table('<r><row>' + '<v>1</v>'.repeat(16385) + '</row><row><v>2</v></row></r>');
  eq([wide.view.switched, wide.view.repeat, wide.names], [true, 'join', ['v']], 'switched to shared cells');
  const many = await table('<r><row>' + Array.from({ length: 16385 }, (_, i) => `<c${i}>1</c${i}>`).join('') + '</row><row><c0>2</c0></row></r>');
  eq([many.view.names.length, many.view.xlsx], [16385, { code: 'xlsx-columns', limit: 16384 }], 'distinct columns past Excel: CSV only');
  eq(E.xlsxProblem({ rows: 1048575, names: ['a'], cells: 1 }), null, '1,048,575 rows and a header fit');
  eq(E.xlsxProblem({ rows: 1048576, names: ['a'], cells: 1 }), { code: 'xlsx-rows', limit: 1048576 }, 'one more row does not');
  eq(E.xlsxProblem({ rows: 1, names: ['a'], cells: 8000001 }), { code: 'xlsx-cells', limit: 8000000 }, 'cells over the read-back limit');
}

// ---------- the limits at their values ----------
{
  const L = E.LIMITS;
  const scan = (text, limits = L) => E.scanXml(file(text), () => {}, limits).then(() => null, (e) => e.code);
  eq(await scan('<a>'.repeat(1000) + '</a>'.repeat(1000)), null, `depth ${L.depth}`);
  eq(await scan('<a>'.repeat(1001) + '</a>'.repeat(1001)), 'deep', `depth ${L.depth + 1}`);
  const attrs = (k) => '<a ' + Array.from({ length: k }, (_, i) => `a${i}="1"`).join(' ') + '/>';
  eq(await scan(attrs(L.attrs)), null, `${L.attrs} attributes`);
  eq(await scan(attrs(L.attrs + 1)), 'attrs', `${L.attrs + 1} attributes`);
  const paths = (k) => '<r>' + Array.from({ length: k }, (_, i) => `<p${i}/>`).join('') + '</r>';
  eq(await scan(paths(L.paths - 1)), null, `${L.paths} paths (the root and ${L.paths - 1} children)`);
  eq(await scan(paths(L.paths)), 'paths', `${L.paths + 1} paths`);
  eq(await scan('<a><!--' + 'x'.repeat(L.tag) + '--></a>'), null, `a comment of ${L.tag} characters`);
  eq(await scan('<a><!--' + 'x'.repeat(L.tag + 1) + '--></a>'), 'tag', 'a comment past it');
  eq(await scan('<a>' + 'x'.repeat(L.value) + '</a>'), null, `a value of ${L.value} characters`);
  eq(await scan('<a>' + 'x'.repeat(L.value + 1) + '</a>'), 'value', 'one more');
  const ent = (k) => `<!DOCTYPE r [<!ENTITY e "${'x'.repeat(1024)}">]><r>${'&e;'.repeat(k)}</r>`;
  eq(await scan(ent(L.entityChars / 1024)), null, `entities expanding to ${L.entityChars} characters`);
  eq(await scan(ent(L.entityChars / 1024 + 1)), 'entities', 'one more expansion');
  eq(await scan('x'), 'text-outside', 'text alone');
  // the file size: refused before it is read (a file of that size is not made: its size alone)
  const big = { size: L.bytes + 1, slice: () => { throw new Error('read'); } };
  eq(await E.read(big, {}).then(() => null, (e) => e.code), 'big', `${L.bytes + 1} bytes refused unread`);
  // columns and characters of a table: at a small limit (the same code at any value)
  const small = { ...L, columns: 3, chars: 10 };
  const plan = async (text, limits) => { const f = file(text); const s = await E.scanXml(f, () => {}, limits); return E.planTable(f, s.paths, { row: E.pickRow(s.paths).id, repeat: 'join' }, () => {}, limits).then((v) => v.names.length, (e) => e.code); };
  eq(await plan('<r><a><b/><c/><d/></a><a/></r>', small), 0, '3 columns at a limit of 3 (empty elements: no values)');
  eq(await plan('<r><a><b>1</b><c>1</c><d>1</d></a><a/></r>', small), 3, '3 columns with values');
  eq(await plan('<r><a><b>1</b><c>1</c><d>1</d><e>1</e></a><a/></r>', small), 'columns', 'a fourth column refused');
  eq(await plan('<r><a>0123456789</a><a/></r>', small), 1, '10 characters');
  eq(await plan('<r><a>0123456789x</a><a/></r>', small), 'chars', '11 refused');
}

// ---------- the judge: given faults, it reports them ----------
const judge = (xml, out, extra = {}) => {
  const xf = path.join(tmp, `j-${n}.xml`); fs.writeFileSync(xf, xml);
  return M.judge([{ id: 'j', xml: xf, out, ...extra }], tmp).j.wrong;
};
{
  const xml = '<r><a id="1"><b>0123</b><c>x</c></a><a id="2"><b>5</b></a></r>';
  const r = await table(xml, {}, { xlsx: true });
  const good = path.join(tmp, 'good.csv'); fs.writeFileSync(good, r.csv);
  eq(judge(xml, good, { bom: false }), [], 'the judge: the right CSV passes');
  const xf = path.join(tmp, 'good.xlsx'); fs.writeFileSync(xf, Buffer.from(await r.xlsx.blob.arrayBuffer()));
  eq(judge(xml, xf), [], 'the judge: the right .xlsx passes');
  const broken = [
    ['another cell', r.csv.replace('0123', '123'), /row 1 column b/],
    ['a column left out', r.csv.replace('@id,b,c', '@id,b'), /columns/],
    ['a row left out', r.csv.replace(/2,5,\r\n/, ''), /rows: 1 != 2/],
    ['LF line ends', r.csv.replace(/\r\n/g, '\n'), /LF alone/],
    ['a BOM where none was asked', '﻿' + r.csv, /byte order mark/],
  ];
  for (const [name, text, re] of broken) {
    const f = path.join(tmp, `broken-${n}.csv`); fs.writeFileSync(f, text);
    const w = judge(xml, f, { bom: false });
    ok(w.some((x) => re.test(x)), `the judge reports ${name}: ${JSON.stringify(w)}`);
  }
}

// ---------- every made-up file and public sample, saved and judged ----------
const samples = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), samples], { stdio: 'ignore' });
const rows = [...await M.convertSamples(samples, path.join(tmp, 'out')), ...await M.convertSamples(PUBLIC, path.join(tmp, 'pub'))];
for (const r of rows) {
  if (r.refused) continue;
  eq([r.file, r.settings, r.check_py_wrong, r.check_py_first], [r.file, r.settings, 0, ''], `check.py on ${r.file}`);
  ok(r.check_py_checked > 0, `check.py checked ${r.file}`);
  eq([r.file, r.read_back_same], [r.file, true], `read back the same: ${r.file}`);
}
eq(rows.filter((r) => r.refused).map((r) => `${r.file}:${r.refused}`), ['b01-mismatch.xml:mismatch', 'b02-unclosed.xml:unclosed', 'b03-nul.xml:bad-char', 'b04-bad-utf8.xml:bad-bytes', 'b05-entity-bomb.xml:entities', 'b06-deep.xml:deep', 'b07-empty.xml:empty', 'b10-two-roots.xml:two-roots'], 'refused files');
const judged = rows.filter((r) => !r.refused).length;

// ---------- 1,000 and more made-up files of random shape, saved and judged ----------
// (a seeded generator: the same files on each run; a failing seed is printed and can be run alone with XML_SEED)
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function randomXml(seed) {
  const r = rng(seed), pick = (a) => a[Math.floor(r() * a.length)];
  const names = ['a', 'b', 'c', 'item', 'x:v', 'y:v', 'n.m', 'é'];
  const texts = ['1', '0123', '10.50', '1E5', '2026-03-04', '12345678901234567', ' spaced  out ', 'a,b', 'say "hi"', '=1+1', 'line\none', '한글', '😀', '', '  ', 'x&amp;y', '&lt;tag&gt;', '&#x41;&#66;', '&e;', '&ext;', '&undef;', '<![CDATA[c<d]]>', 'tab\there'];
  const attrs = ['id', 'k', 'x:a', 'xml:lang', 'n.m'];
  let out = '';
  const node = (depth) => {
    const nm = pick(names);
    let s = `<${nm}`;
    if (r() < 0.15) s += ` xmlns:x="${pick(['urn:a', 'urn:b'])}"`;
    if (r() < 0.1) s += ` xml:space="${pick(['preserve', 'default'])}"`;
    const used = new Set();
    for (let i = Math.floor(r() * 3); i > 0; i--) { const a = pick(attrs); if (used.has(a)) continue; used.add(a); s += ` ${a}="${pick(['1', 'v\tw', '0123', 'a&amp;b', '&#10;', ''])}"`; }
    s += '>';
    const kids = depth < 4 ? Math.floor(r() * 5) : 0;
    for (let i = 0; i < kids; i++) {
      const roll = r();
      if (roll < 0.45) s += node(depth + 1);
      else if (roll < 0.85) s += pick(texts);
      else if (roll < 0.93) s += '<!-- c -->';
      else s += '<?p i?>';
    }
    return s + `</${nm}>`;
  };
  const rows = 1 + Math.floor(r() * 5);
  out = `<?xml version="1.0"?>\n<!DOCTYPE root [<!ENTITY e "E &amp; e"><!ENTITY ext SYSTEM "x.xml">]>\n<root xmlns:x="urn:a" xmlns:y="urn:y">`;
  for (let i = 0; i < rows; i++) out += (r() < 0.3 ? '\n  ' : '') + node(0);
  out += '</root>\n';
  return { xml: out, settings: { repeat: r() < 0.3 ? 'join' : 'columns', ancestors: r() < 0.2, sep: pick([',', ';', '\t']), bom: r() < 0.5, chooseRow: r() < 0.3 ? r() : null } };
}
const RANDOM = Number(process.env.XML_RANDOM || 1200);
let randomJudged = 0, randomRefused = 0, randomEmpty = 0, randomChecks = 0, randomWrong = 0;
{
  const dir = path.join(tmp, 'random');
  fs.mkdirSync(dir);
  const list = [];
  const seeds = process.env.XML_SEED ? [Number(process.env.XML_SEED)] : Array.from({ length: RANDOM }, (_, i) => i + 1);
  for (const seed of seeds) {
    const { xml, settings } = randomXml(seed);
    const J = jobs();
    const o = await J.run({ type: 'open', file: file(xml) }, () => {});
    if (o.error) { randomRefused++; ok(['unbound'].includes(o.error.code), `seed ${seed}: refused only for an unbound prefix: ${o.error.code}`); continue; }
    const cands = o.scan.candidates;
    const row = settings.chooseRow !== null && cands.length ? cands[Math.floor(settings.chooseRow * cands.length)] : null;
    const s = { row: row ? row.id : o.scan.pick.id, repeat: settings.repeat, ancestors: settings.ancestors };
    const p = await J.run({ type: 'plan', settings: s }, () => {});
    ok(!p.error, `seed ${seed}: planned: ${JSON.stringify(p.error)}`);
    if (!p.view.placed) { // no value in the table: refused, nothing to judge
      const e = await J.run({ type: 'save', settings: s, out: 'csv', sep: ',', bom: false }, () => {});
      eq(e.error && e.error.code, 'no-values', `seed ${seed}: a table with no value is not saved`);
      randomEmpty++; continue;
    }
    const xf = path.join(dir, `${seed}.xml`); fs.writeFileSync(xf, xml);
    const base = { xml: xf, row: row ? row.path : null, repeat: settings.repeat, ancestors: settings.ancestors };
    if (p.view.rows) {
      const x = await J.run({ type: 'save', settings: s, out: 'xlsx', about: E.aboutRows('t.xml', o.scan, p.view, T) }, () => {});
      ok(x.same, `seed ${seed}: the .xlsx read back the same`);
      const of = path.join(dir, `${seed}.xlsx`); fs.writeFileSync(of, Buffer.from(await x.blob.arrayBuffer()));
      list.push({ ...base, id: `${seed}:x`, out: of });
    }
    const c = await J.run({ type: 'save', settings: s, out: 'csv', sep: settings.sep, bom: settings.bom }, () => {});
    const cf = path.join(dir, `${seed}.csv`); fs.writeFileSync(cf, Buffer.from(await c.blob.arrayBuffer()));
    list.push({ ...base, id: `${seed}:c`, out: cf, sep: settings.sep === '\t' ? 'tab' : settings.sep, bom: settings.bom });
    randomJudged++;
  }
  const j = M.judge(list, dir);
  const wrong = list.filter((x) => j[x.id].wrong.length).map((x) => `seed ${x.id}: ${j[x.id].wrong[0]}`);
  randomWrong = new Set(list.filter((x) => j[x.id].wrong.length).map((x) => x.id.split(':')[0])).size;
  randomChecks = list.reduce((a, x) => a + Object.values(j[x.id].checked).reduce((p, q) => p + q, 0), 0);
  eq(wrong.slice(0, 5), [], `check.py on ${list.length} random tables`);
  ok(list.every((x) => Object.values(j[x.id].checked).reduce((a, b) => a + b, 0) > 0), 'each random table checked');
  if (!process.env.XML_SEED) ok(randomJudged >= 1000, `at least 1,000 random files judged (${randomJudged})`);
}
// the counts of this run in research/xml-to-excel/random.csv, the numbers the page gives: written with --record, and
// a full run without it must give the same counts (the files are seeded)
const RECORD = process.argv.includes('--record');
const csvRows = (f) => fs.readFileSync(path.join(RES, f), 'utf8').trim().split('\n').map((l) => l.split(','));
if (!process.env.XML_SEED && !process.env.XML_RANDOM) {
  const row = [RANDOM, randomRefused, randomEmpty, randomJudged, randomChecks, randomWrong].map(String);
  const head = ['made', 'refused_unbound_prefix', 'no_value_not_saved', 'judged', 'checks', 'wrong'];
  if (RECORD) fs.writeFileSync(path.join(RES, 'random.csv'), head.join(',') + '\n' + row.join(',') + '\n');
  eq(csvRows('random.csv'), [head, row], 'research/xml-to-excel/random.csv has the counts of this run');
}

// ---------- the engine changed in one expression each: caught ----------
{
  const base = await M.convertSamples(samples, path.join(tmp, 'base'));
  const missed = [];
  for (const m of engineMutations) {
    const r = await runMutation(m, samples, null, base);
    ok(r.changed, `mutation ${m[0]}: its text is in src/xml-table-read.js`);
    if (!r.caught) missed.push(m[0]);
  }
  eq(missed, [], 'every mutation caught by check.py, the read-back or a refusal');
}

const said = [], deepSaid = [];
// ---------- deep structures: the reader before the change of 2026-12-09 and now give the same tables ----------
// Before, each element of a row made its shape and key as text from its parent's (time in step with its depth: about
// 2.7 s of processor time a MB nested 900 deep, research/xml-to-excel/deep.csv), and the progress count moved once a
// piece (4 MiB). The old engine is read from the repository's history; on every input and choice below, the scan, the
// layout, the .xlsx written (with its read-back) and the CSV must be the same. A copy broken on purpose (a column's
// name without its parents' steps) must differ, so the comparison would see such a mistake.
const deepText = (shape, depth, bytes) => {
  let block;
  if (shape === 'one-text') block = '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth);
  else if (shape === 'repeats') block = '<a>'.repeat(depth) + '<b>1</b><b>2</b>' + '</a>'.repeat(depth);
  else if (shape === 'attributes') block = Array.from({ length: depth }, (_, i) => `<e${i % 7} k="${i}">`).join('') + 'v' + Array.from({ length: depth }, (_, i) => `</e${(depth - 1 - i) % 7}>`).join('');
  else { // rows under elements with attributes, nested depth deep (for the choice of their attributes in each row)
    const head = Array.from({ length: depth }, (_, i) => `<g${i % 5} k="${i}">`).join(''), tail = Array.from({ length: depth }, (_, i) => `</g${(depth - 1 - i) % 5}>`).join('');
    const rows = '<row a="1"><v>1</v><w x="2"/></row>'.repeat(Math.max(2, Math.floor((bytes - head.length - tail.length) / 34)));
    return '<r>' + head + rows + tail + '</r>';
  }
  return '<r>' + block.repeat(Math.max(2, Math.floor(bytes / block.length))) + '</r>';
};
const DEEP = ['one-text', 'repeats', 'attributes', 'ancestors'];
{
  const OLD_COMMIT = 'd3f29a05';
  let oldSrc = null;
  try { oldSrc = execFileSync('git', ['show', `${OLD_COMMIT}:bets/webtools/site/src/xml-table-read.js`], { cwd: path.join(ROOT, '../../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { oldSrc = null; }
  if (!oldSrc) console.log(`note: commit ${OLD_COMMIT} not in this checkout: the old and new engines are not compared`);
  else {
    const copy = (name, text) => { const d = path.join(tmp, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'xml-table-read.js'), text); fs.writeFileSync(path.join(d, 'safe-out.js'), `export * from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/safe-out.js')).href)};\n`); return d; };
    const nowSrc = fs.readFileSync(path.join(ROOT, 'src/xml-table-read.js'), 'utf8'), wrong = "x.disp = x.up.disp ? x.up.disp + '.' + st : st;";
    ok(nowSrc.includes(wrong), 'the broken copy: its line is in src/xml-table-read.js');
    const OLD = await M.jobsOf(copy('old-engine', oldSrc), 'old'), BROKEN = await M.jobsOf(copy('broken-engine', nowSrc.replace(wrong, 'x.disp = st;')), 'broken'), NOW = { R: E, jobs };
    const whole = async (K, bytes, settings) => {
      const r = await M.runJobs(K.jobs, K.R, T, bytes, 't.xml', settings);
      if (r.error) return JSON.stringify({ error: r.error });
      const x = r.xlsx && { error: r.xlsx.error, written: r.xlsx.written, back: r.xlsx.back, same: r.xlsx.same };
      const c = r.csv.error ? { error: r.csv.error } : { written: r.csv.written, text: Buffer.from(await r.csv.blob.arrayBuffer()).toString('base64') };
      return JSON.stringify({ scan: r.scan, view: r.view, settings: r.settings, x, c });
    };
    const inputs = [];
    const CHOICES = [{}, { repeat: 'join' }, { ancestors: true }, { repeat: 'join', ancestors: true }];
    for (const shape of DEEP) for (const depth of [2, 40, 900]) for (const st of CHOICES) inputs.push([`${shape} ${depth} deep ${JSON.stringify(st)}`, enc.encode(deepText(shape, depth, 60000)), st]);
    // names with a dot: a key of one element and of two can be the same text (a.b[1].c[1])
    for (const x of ['<r><i><a.b><c>1</c></a.b><a><b><c>2</c></b></a></i><i><a><b><c>3</c></b></a><a.b><c>4</c></a.b></i></r>', '<r><i><a.b x="1"/><a><b x="2"/></a><a><b x="3"/></a></i><i/></r>', '<r xmlns:p="urn:1" xmlns:q="urn:2"><i><p:a>1</p:a><q:a>2</q:a><p:a>3</p:a></i><i><q:a>4</q:a></i></r>'])
      for (const st of CHOICES) inputs.push([`${x} ${JSON.stringify(st)}`, enc.encode(x), st]);
    for (const f of fs.readdirSync(samples).filter((x) => x.endsWith('.xml')).sort()) for (const st of CHOICES) inputs.push([`${f} ${JSON.stringify(st)}`, fs.readFileSync(path.join(samples, f)), st]);
    for (let seed = 1; seed <= 400; seed++) { const { xml, settings } = randomXml(seed); inputs.push([`seed ${seed}`, enc.encode(xml), { repeat: settings.repeat, ancestors: settings.ancestors }]); }
    let same = 0, caught = 0;
    for (const [name, bytes, st] of inputs) {
      const a = await whole(OLD, bytes, st), b = await whole(NOW, bytes, st);
      if (a === b) same++; else eq(b, a, `old and new engine differ on ${name}`);
      if ((await whole(BROKEN, bytes, st)) !== a) caught++;
    }
    eq(same, inputs.length, 'old and new engine: the same on every input');
    ok(caught > 0, `the broken copy differs from the old engine on ${caught} of ${inputs.length} inputs`);
    deepSaid.push(`old (${OLD_COMMIT}) and new engine the same on ${same} of ${inputs.length} inputs, the broken copy differs on ${caught}`);
    // the old engine's progress: one count a piece (the check below would have failed on it)
    const calls = []; await OLD.R.scanXml(file(deepText('one-text', 900, 9000000)), (d) => calls.push(d));
    ok(calls.length === 3 && calls[0] === 4 * 1048576, `old engine: one count for each piece of 4 MiB (${calls.join(', ')})`);
  }
}
// ---------- the progress count moves on inside a piece ----------
// Each pass (scan, layout, writing) on files nested 900 deep of 9,000,000 bytes (three pieces): the counts given to the
// page go up, end at the file's size, and no two counts one after the other (nor 0 and the first) are more than
// GAP bytes apart. Bytes, not time: research/xml-to-excel/deep.csv has the processor time of a MB of each shape.
const GAP = 1048576;
{
  const most = [];
  for (const shape of DEEP) {
    const f = file(deepText(shape, 900, 9000000)), total = f.size;
    const passes = [], plan = { row: 0, repeat: 'columns', ancestors: false }; // (with ancestors, the rows of the shape ancestors hold 900 cells each: past the 512 Mi characters of a table)
    const take = () => { const l = []; passes.push(l); return (d, t) => { ok(t === total, 'the total is the file size'); l.push(d); }; };
    const s2 = await E.scanXml(f, take());
    plan.row = E.pickRow(s2.paths).id;
    const v = await E.planTable(f, s2.paths, plan, take());
    await E.writeTable(f, s2.paths, plan, v, { csv: new E.CsvOut(), onBytes: take() });
    passes.forEach((l, k) => {
      let gap = l[0], up = true;
      for (let j = 1; j < l.length; j++) { gap = Math.max(gap, l[j] - l[j - 1]); if (l[j] < l[j - 1]) up = false; }
      ok(up && l[l.length - 1] === total, `${shape} pass ${k + 1}: the counts go up to the file size`);
      ok(gap <= GAP, `${shape} pass ${k + 1}: ${gap} bytes between two counts (at most ${GAP})`);
      most.push(gap);
    });
  }
  deepSaid.push(`progress inside a piece: at most ${Math.max(...most).toLocaleString('en-US')} bytes between two counts on files nested 900 deep`);
}

// ---------- hostile inputs: time grows with the size ----------
const { linear: timeRatio } = await import(path.join(ROOT, 'tests/timing.mjs'));
{
  const run = (text) => { const b = enc.encode(text); return async () => { const J = jobs(); const o = await J.run({ type: 'open', file: file(b) }, () => {}); if (o.error) return; const s = { row: o.scan.pick.id, repeat: 'columns' }; await J.run({ type: 'save', settings: s, out: 'csv', sep: ',', bom: true }, () => {}); }; };
  const cases = [
    ['many elements of one name', (k) => run('<r>' + '<a>1</a>'.repeat(k / 8) + '</r>')],
    ['one long text', (k) => run('<r><a>' + 'x'.repeat(k) + '</a><a/></r>')],
    ['many attributes on one element', (k) => run('<r><a ' + Array.from({ length: k / 12 }, (_, i) => `a${i}="1"`).join(' ') + '/><a/></r>')],
    ['unclosed elements', (k) => run('<r>' + '<a>x</a><b>'.repeat(k / 20).slice(0, -3))],
    ['nesting to the depth limit, again and again', (k) => run('<r>' + ('<a>'.repeat(50) + '</a>'.repeat(50)).repeat(k / 350) + '</r>')],
    ['many entity references', (k) => run('<!DOCTYPE r [<!ENTITY e "ab">]><r><a>' + '&e;'.repeat(k / 3) + '</a><a/></r>')],
    ['many character references', (k) => run('<r><a>' + '&#x41;'.repeat(k / 6) + '</a><a/></r>')],
    ['many CDATA sections', (k) => run('<r><a>' + '<![CDATA[x]]>'.repeat(k / 13) + '</a><a/></r>')],
    ['many comments in a text', (k) => run('<r><a>' + 'x<!---->'.repeat(k / 8) + '</a><a/></r>')],
    ['many different element names', (k) => run('<r>' + Array.from({ length: k / 12 }, (_, i) => `<n${i}>1</n${i}>`).join('') + '<n0/></r>')],
    ['many columns in one row', (k) => run('<r><a>' + Array.from({ length: k / 14 }, (_, i) => `<c${i}>1</c${i}>`).join('') + '</a><a/></r>')],
    ['many repeats in one row', (k) => run('<r><a>' + '<v>1</v>'.repeat(k / 8) + '</a><a/></r>')],
    ['many namespace declarations', (k) => run('<r>' + Array.from({ length: k / 24 }, (_, i) => `<a xmlns:p${i % 50}="u${i}"/>`).join('') + '</r>')],
    ['one long tag name', (k) => run('<r><' + 'n'.repeat(k) + '/><a/></r>')],
    ['a run of & with no ; after the root', (k) => run('<r><a/><a/></r>' + '&'.repeat(k))],
    ['a run of & with no ; in a text', (k) => run('<r><a>' + '&'.repeat(k) + '</a><a/></r>')],
    ['a long run of white space in an entity value', (k) => run('<!DOCTYPE r [<!ENTITY e "x' + ' '.repeat(k) + 'y">]><r><a>&e;</a><a/></r>')],
    ['a long run of white space inside a text', (k) => run('<r><a>x' + ' '.repeat(k) + 'y</a><a/></r>')],
  ];
  const timing = [];
  for (const [name, make] of cases) {
    const r = await timeRatio(ok, { name, make, sizes: [100000, 300000], cap: 120000 });
    said.push(`${name} ${r.a.toFixed(0)}/${r.b.toFixed(0)} ms`);
    timing.push([name, '100000', r.a.toFixed(1), '300000', r.b.toFixed(1)]);
  }
  // research/xml-to-excel/timing.csv: the CPU times of this run (written with --record; the kinds checked always)
  const head = ['kind', 'size_a', 'cpu_ms_a', 'size_b', 'cpu_ms_b'];
  if (RECORD) fs.writeFileSync(path.join(RES, 'timing.csv'), [head.join(','), ...timing.map(([k, ...r]) => `"${k}",${r.join(',')}`)].join('\n') + '\n'); // (kind quoted: some have a comma)
  const rec = fs.readFileSync(path.join(RES, 'timing.csv'), 'utf8').trim().split('\n').map((l, i) => i ? [/^"([^"]*)"/.exec(l)[1]] : l.split(','));
  eq([rec[0], rec.slice(1).map((r) => r[0])], [head, timing.map((r) => r[0])], 'research/xml-to-excel/timing.csv lists the kinds of this test');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`xml-to-excel: ${deepSaid.join('; ')}`);
console.log(`xml-to-excel: ${n} checks passed (${judged} sample tables judged, ${randomJudged} random files judged, ${randomRefused} refused; ${engineMutations.length} mutations caught; CPU time of hostile inputs at 100,000 / 300,000: ${said.join(', ')})`);
