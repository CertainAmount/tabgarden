// Break Links in Excel in Node: every made-up workbook (research/break-links-in-excel/make_samples.py) under each set
// of choices, and the workbooks saved by Excel and other programs in two folders of public samples, through
// src/xlsx-break.js; each copy judged by research/break-links-in-excel/check.py (Python's zipfile and ElementTree,
// nothing shared with the page) against the original and the answers make_samples.py wrote down. Then: the file given
// is not changed, a file without links comes back with no part changed, the refusals and the page's sentences for them,
// what is left and its words (src/xlsx-break-words.js), the report, the pieces of the mini reader (tree, wordsIn), and
// the time against the number of formulas (tests/timing.mjs).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/break-links-in-excel');
const E = await import(path.join(ROOT, 'src/xlsx-break.js'));
const W = await import(path.join(ROOT, 'src/xlsx-break-words.js'));
const { LIMITS: READ } = await import(path.join(ROOT, 'src/xlsx-links.js'));
const { runAll, PUBLIC } = await import(path.join(RES, 'run-all.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// the limits module (src/xlsx-break-limits.js, read by the page without the engine): the readers' limits written there
// as numbers are the readers' own
{
  const LM = await import(path.join(ROOT, 'src/xlsx-break-limits.js'));
  const { ZIP_LIMITS } = await import(path.join(ROOT, 'src/sheet-read/zip.js'));
  const { XML_LIMITS } = await import(path.join(ROOT, 'src/sheet-read/xml.js'));
  for (const k of Object.keys(LM.READ)) eq(LM.READ[k], k === 'entries' ? ZIP_LIMITS.entries : READ[k], `limits module: READ.${k} is the reader's`);
  eq([LM.LIMITS.depth, LM.LIMITS.tag], [XML_LIMITS.depth, XML_LIMITS.tag], 'limits module: depth and tag are the XML reader\'s');
  ok(E.LIMITS === LM.LIMITS, 'the engine uses the limits module');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bl-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--heavy'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytes = (f) => new Uint8Array(fs.readFileSync(f));
const D = (f) => path.join(DEV, f);

// ---------- every sample and choice, judged by check.py ----------
{
  const out = path.join(tmp, 'out'); fs.mkdirSync(out);
  const r = await runAll({ engine: E, samples: DEV, out });
  eq(r.status, 0, 'check.py on every copy:\n' + r.stdout);
  const made = Object.keys(EXP).length, pub = PUBLIC.reduce((a, d) => a + fs.readdirSync(d).filter((x) => /\.xls[xm]$/.test(x)).length, 0);
  eq(r.files, made * 3 + pub, 'made-up workbooks under three sets of choices, and the public ones');
  ok(made >= 12 && pub >= 22, `${made} made-up workbooks, ${pub} public ones`);
  // the numbers the page says, against the answers
  const got = (f, v = 'default') => r.results[`${f}|${v}`];
  for (const [f, byV] of Object.entries(EXP)) for (const [v, e] of Object.entries(byV)) {
    const x = got(f, v);
    ok(x && !x.error, `${f} ${v}: a copy`);
    eq(x.counts.frozen, Object.keys(e.frozen).length, `${f} ${v}: cells turned into values`);
    eq(x.counts.linksRemoved, e.links, `${f} ${v}: entries taken off the list`);
    if (e.names) eq(x.names.filter((m) => m.action === 'removed').map((m) => (m.local === null ? m.name : `${m.name}@${m.local}`)).sort(), [...e.names.removed].sort(), `${f} ${v}: names removed`);
    eq(x.counts.calcChain, e.calcChain, `${f} ${v}: calculation chain`);
    if (e.why) eq(x.listWhy, e.why, `${f} ${v}: why the entry stays`);
  }
  // a file without links: no part written again or taken out, every part copied as it was
  const none = got('b09-none.xlsx');
  eq([none.changed, none.removed, none.counts.frozen], [[], [], 0], 'b09: nothing changed');
  const pubNone = Object.entries(r.results).filter(([k, x]) => !/^b\d/.test(k) && !x.error && !x.copy.rows.length && !x.counts.frozen);
  ok(pubNone.every(([, x]) => !x.changed.length && !x.removed.length), 'public workbooks without links: no part changed');
  lines.push(`${made} made-up workbooks x 3 choices and ${pub} public workbooks: every copy judged by check.py (structure, values, untouched parts byte for byte, answers): 0 problems; ${pubNone.length} without links copied part for part`);
}

// ---------- the file given is not changed; the copy's bytes ----------
{
  const b = bytes(D('b01-cells.xlsx')), before = Buffer.from(b);
  const x = await E.breakLinks(b);
  ok(Buffer.from(b).equals(before), 'the bytes given are not changed');
  const copy = new Uint8Array(await x.blob.arrayBuffer());
  ok(copy[0] === 0x50 && copy[1] === 0x4b && copy.length > 100, 'the copy is a ZIP');
  W.outcome(x);
  eq([x.leftCount, x.whole], [x.leftRows.length, true], 'b01: the copy read to the end');
  lines.push('the bytes given are the same after; the copy a new ZIP');
}

// ---------- what is left, its words, the report ----------
{
  const x = W.outcome(await E.breakLinks(bytes(D('b05-reported.xlsx'))));
  eq(Object.keys(x.leftBy).sort(), ['chart', 'connection', 'pivot', 'shape', 'sparkline', 'table'], 'b05: the kinds left');
  ok(x.leftRows.every((l) => l.why && l.excel && !/undefined/.test(l.why + l.excel)), 'each place left has a reason and an Excel route');
  const csv = await W.reportCsv(x, { bom: false });
  const text = await csv.blob.text();
  eq(text.split('\r\n')[0], W.HEAD.join(','), 'report header');
  eq(text.split('\r\n').filter((l) => l.startsWith('Left,')).length, x.leftRows.length, 'one report row for each place left');
  eq(text.split('\r\n').filter((l) => l.startsWith('Turned into its saved value,')).length, x.counts.frozen, 'one report row for each cell changed');
  // a cell left without a saved result says so; an entry of the list left before a used one is said apart
  const m = W.outcome(await E.breakLinks(bytes(D('b06-middle.xlsx'))));
  eq(m.leftRows.map((l) => l.kind).sort(), ['cell', 'listed'], 'b06: a cell without a result and an entry before a used one');
  eq(m.leftRows.find((l) => l.kind === 'cell').why, W.CELL_WHY.noValue, 'b06: the reason of the cell left');
  // names: the reason of each name left
  const nm = await E.breakLinks(bytes(D('b03-names.xlsx')));
  ok(nm.names.filter((x) => x.action === 'left').every((x) => W.NAME_WHY[x.why]), 'every name left has a reason in words');
  const off = await E.breakLinks(bytes(D('b03-names.xlsx')), { names: false });
  ok(off.counts.namesOff > 0 && off.counts.namesRemoved === 0, 'names box off: none removed, each counted');
  lines.push(`left places with reasons and Excel routes (b05: ${x.leftRows.length}); the report CSV one row each`);
}

// ---------- the safety check: an entry of the list goes only when no part names its number ----------
{
  // the search alone, with a reader that sees no place at all (a copy of the engine whose findLinks says every entry is
  // unused): each entry some part names stays, whatever that part is, and the part is told
  const src = path.join(tmp, 'blind', 'src'); fs.mkdirSync(src, { recursive: true });
  fs.cpSync(path.join(ROOT, 'src'), src, { recursive: true, filter: (p) => !/\/src\/(tools|icons|vendor)(\/|$)/.test(p) });
  const own = fs.readFileSync(path.join(src, 'xlsx-break.js'), 'utf8'), line = 'return !t || t.uses > 0; };';
  eq(own.split(line).length, 2, 'the line that says an entry is used');
  fs.writeFileSync(path.join(src, 'xlsx-break.js'), own.replace(line, 'return false; };'));
  const blind = await import(path.join(src, 'xlsx-break.js'));
  const parts = { 'b05-reported.xlsx': null, 'b12-vml.xlsx': 'xl/drawings/vmlDrawing1.vml', 'b14-newer-chart.xlsx': 'xl/charts/chartEx1.xml', 'b15-camera.xlsx': 'xl/drawings/drawing1.xml', 'b16-control.xlsx': 'xl/worksheets/sheet1.xml',
    'b17-scale.xlsx': 'xl/worksheets/sheet1.xml', 'b18-chart-text.xlsx': 'xl/drawings/drawing2.xml', 'b19-other-part.xlsx': 'xl/later/later1.xml', 'b20-saved-state.xlsx': 'xl/activeX/activeX1.bin', 'b22-pivot-chart.xlsx': 'xl/charts/chart1.xml', 'b24-names-used.xlsx': 'xl/workbook.xml' };
  for (const [f, part] of Object.entries(parts)) {
    const a = await E.breakLinks(bytes(D(f))), b = await blind.breakLinks(bytes(D(f)));
    eq([a.error, b.error, b.counts.linksRemoved, b.counts.linksListed], [undefined, undefined, a.counts.linksRemoved, a.counts.linksListed], `${f}: the search alone keeps what the reader keeps`);
    if (part) { eq(b.named, [{ index: 1, part }], `${f}: the part is told`); eq(a.named, [], `${f}: the reader knew before the search`); }
    ok(Buffer.from(await a.blob.arrayBuffer()).equals(Buffer.from(await b.blob.arrayBuffer())), `${f}: the same copy`);
  }
  // the search's own guard, with a reader that misses the damaged part: nothing is taken off the list, and the part is told
  {
    const guard = '!r.counts.over && !r.counts.unsearched;', src2 = path.join(tmp, 'blind2', 'src'); fs.cpSync(src, src2, { recursive: true });
    eq(own.split(guard).length, 2, 'the line that says the copy was read whole');
    fs.writeFileSync(path.join(src2, 'xlsx-break.js'), own.replace(guard, '!r.counts.over;'));
    const x = await (await import(path.join(src2, 'xlsx-break.js'))).breakLinks(bytes(D('b21-damaged-part.xlsx')));
    eq([x.counts.linksRemoved, x.listWhy, x.unsearched], [0, 'unsearched', ['xl/later/later1.xml']], 'a part the search could not read: the list stays, though the reader said nothing');
  }
  // the reason in the table of links left, when the reader has no place for it
  const { copy, ...rest } = await blind.breakLinks(bytes(D('b19-other-part.xlsx')));
  const o = W.outcome({ ...rest, copy: { ...copy, rows: [], targets: copy.targets.map((t) => ({ ...t, uses: 0 })) } });
  eq(o.leftRows.map((l) => [l.kind, l.place, l.why]), [['listed', '[1]', `${W.LISTED_WHY.named} (xl/later/later1.xml)`]], 'an entry kept for a part: said with the part');
  eq(o.listedBy, { named: 1 }, 'an entry kept for a part: counted by its reason');
  // a part that cannot be read: nothing is taken off the list, and the part is named
  const d = W.outcome(await E.breakLinks(bytes(D('b21-damaged-part.xlsx'))));
  eq([d.unsearched, d.whole, d.leftRows.map((l) => l.why)], [['xl/later/later1.xml'], false, [`${W.LISTED_WHY.unsearched} (xl/later/later1.xml)`]], 'a damaged part: the list stays, the part is told, no «0 left»');
  // INDIRECT: a name found by its text is kept; one a formula puts together cannot be seen, and that is counted
  const make = fs.readFileSync(path.join(RES, 'make_samples.py'), 'utf8'), one = 'SUM(INDIRECT("ByText"))';
  eq(make.split(one).length, 2, 'the formula with INDIRECT in b24');
  for (const [f, count, kept] of [[one, 0, true], ['SUM(INDIRECT("By"&amp;"Text"))', 1, false], ['SUM(INDIRECT(B1))', 1, false], ['"INDIRECT(B1)"&amp;1', 0, false], ['INDIRECT("A1",TRUE)', 0, false]]) {
    const dir = fs.mkdtempSync(path.join(tmp, 'ind-'));
    fs.writeFileSync(path.join(dir, 'm.py'), make.replace(one, () => f));
    execFileSync('python3', ['-I', path.join(dir, 'm.py'), path.join(dir, 'o')], { stdio: 'ignore' });
    const x = await E.breakLinks(bytes(path.join(dir, 'o', 'b24-names-used.xlsx')));
    eq([x.counts.indirect, x.names.some((y) => y.name === 'ByText' && y.action === 'left')], [count, kept], `INDIRECT: ${f}`);
  }
  // a signed workbook: told, and its signature parts copied as they are; what is not looked into is told with «0 left»
  {
    const x = W.outcome(await E.breakLinks(bytes(D('b27-signed.xlsx')))), y = W.outcome(await E.breakLinks(bytes(D('b28-not-looked-into.xlsx')))), z = W.outcome(await E.breakLinks(bytes(D('b23-only-texts.xlsx'))));
    eq([x.signed, x.leftCount, x.unseen, x.changed.concat(x.removed).filter((p) => /^_xmlsignatures/.test(p))], [true, 0, [], []], 'a signed workbook: told, its signature parts not touched');
    eq([y.signed, y.leftCount, y.unseen], [false, 0, ['1 formula with INDIRECT that takes its reference from a text', '1 data connection of a Power Query query', '1 data connection that names no file (a server, for example)']], 'no link left, and what was not looked into');
    eq([z.signed, z.leftCount, z.unseen], [false, 0, []], 'nothing of the kind: nothing said');
    // a source that may be a file or a server: left, with that as part of the reason
    const u = W.outcome({ copy: { targets: [{ id: 0, target: 'box\\sales', type: 'conn', unsure: true, uses: 1 }], rows: [{ t: 0, kind: 'connection', sheet: '', place: 'Either', text: '', flags: [] }], counts: {}, present: {} }, names: [], left: new Map(), counts: {} });
    eq(u.leftRows.map((l) => l.why), ['a data connection; its source is a file or folder, or a server with its instance: the connection does not say which'], 'a source not told apart: the reason says so');
    eq(W.unseen({ counts: { indirect: 2, built: 3, queries: 2, servers: 2 }, present: { query: true, model: true, macros: true } }).length, 6, 'every kind has its words');
  }
  // numbers in texts, colours and formats: no false alarm
  const t = W.outcome(await E.breakLinks(bytes(D('b23-only-texts.xlsx'))));
  eq([t.leftCount, t.whole, t.counts.linksRemoved, t.named], [0, true, 1, []], 'brackets in texts: none left, the entry gone');
  for (const k of Object.keys(W.LISTED_WHY)) ok(['before', 'named', 'notWhole', 'unsearched', 'missing', 'check'].includes(k), `reason ${k} is one the engine gives`);
  lines.push(`the search of every part alone keeps the entries of ${Object.keys(parts).length} workbooks as the reader does; a damaged part keeps the list; brackets in texts do not`);
}

// ---------- refused files, in the page's words ----------
{
  const page = await pageCode('break-links-in-excel', ['MB', 'SHOW', 'WHY', 'limitWords', 'why', 'overLine', 'cutLine'], { LIMITS: E.LIMITS, READ });
  const H = (f) => path.join(DEV, 'hostile', f);
  const cases = [['x-deep.xlsx', 'too-big', 'nests its XML elements more than 256 levels deep'], ['x-bomb.xlsx', 'too-big', 'a sheet that unpacks to more than 2,048 MiB']];
  for (const [f, code, words] of cases) {
    const x = await E.breakLinks(bytes(H(f)));
    eq(x.error && x.error.code, code, `${f}: refused`);
    const s = page.why(f, x.error);
    ok(s.includes(words), `${f}: the page says ${words}: ${s}`);
  }
  eq((await E.breakLinks(new Uint8Array(0))).error.code, 'empty', 'empty file');
  eq((await E.breakLinks(bytes(D('b01-cells.xlsx')).subarray(0, 300))).error.code, 'damaged', 'a file cut off');
  // what still works: a formula of 2,000,000 characters, a [999] not in the list, a missing part, a list longer than its parts
  for (const f of ['x-long-formula.xlsx', 'x-number-999.xlsx', 'x-missing-part.xlsx', 'x-count-mismatch.xlsx']) {
    const x = await E.breakLinks(bytes(H(f)));
    ok(x && !x.error, `${f}: a copy (${x && x.error && x.error.code})`);
  }
  const miss = W.outcome(await E.breakLinks(bytes(H('x-missing-part.xlsx'))));
  eq(miss.counts.linksRemoved, 0, 'a list whose part is missing is not shortened');
  // a password-protected file (a compound file): the list reader names it; .xls likewise
  const cfb = new Uint8Array(512); cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  ok(!!(await E.breakLinks(cfb)).error, 'a compound file is refused');
  lines.push('refusals: depth, a declared sheet size, empty, cut off, compound file; four odd files give a copy');
}

// ---------- the mini reader ----------
{
  const t = E.tree('<a x="1"><b>t</b><c/></a>');
  eq(t.kids[0].kids.map((k) => k.name), ['b', 'c'], 'tree: children');
  const words = [];
  E.wordsIn('SUM(Rate,"Rate2",\'Sheet One\'!A1,[1]S!Ext,_xlfn.X(Y))+Name_2', (w) => words.push(w));
  ok(words.includes('rate') && words.includes('name_2') && !words.includes('rate2'), 'wordsIn: names outside quotes, lower case: ' + words.join(' '));
  assert.throws(() => E.tree('<a>' + '<b>'.repeat(300) + '</b>'.repeat(300) + '</a>'), /depth/, 'tree: depth limit'); n++;
}

// ---------- time in step with the formulas ----------
{
  const make = (k) => { const f = path.join(tmp, `t-${k}.xlsx`); execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '-', '--one', f, String(k)], { stdio: 'ignore' }); const b = bytes(f); return () => E.breakLinks(b); };
  const r = await linear(ok, { name: 'breakLinks: cells', make, sizes: [20000, 60000], cap: 60000 });
  // names that lead to each other, one after the other, to a linked workbook: the last found only through all of them
  const chain = (k) => {
    const f = path.join(tmp, `n-${k}.xlsx`);
    execFileSync('python3', ['-I', '-c', `import sys
exec(open(sys.argv[1]).read().split("if __name__")[0])
b=Book(sys.argv[2].split('/')[-1]); b.link('L.xlsx',('P',)); n=int(sys.argv[3])
b.names=[('n%d'%i,'n%d+1'%(i+1),'') for i in range(n)]+[('n%d'%n,'[1]P!$A$1','')]
b.sheet('S', rows([('A1','<f>n0</f><v>1</v>','')])); b.save(sys.argv[2].rsplit('/',1)[0])`, path.join(RES, 'make_samples.py'), f, String(k)], { stdio: 'ignore' });
    const b = bytes(f);
    return async () => { const x = await E.breakLinks(b); if (x.counts.namesRemoved !== k + 1 || x.counts.frozen !== 1) throw new Error(`chain of ${k}: ${x.counts.namesRemoved} names`); };
  };
  const c = await linear(ok, { name: 'breakLinks: a chain of names', make: chain, sizes: [50000, 150000], cap: 60000 });
  lines.push(`time: chains of 50,000 and 150,000 names, ratio ${c.ratio.toFixed(2)} (processor time${c.compared ? '' : ', not compared: under the floor'})`);
  lines.push(`time: 20,000 and 60,000 linked formulas, ratio ${r.ratio.toFixed(2)} (processor time${r.compared ? '' : ', not compared: under the floor'})`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
