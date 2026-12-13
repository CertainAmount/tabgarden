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
  lines.push(`time: 20,000 and 60,000 linked formulas, ratio ${r.ratio.toFixed(2)} (processor time${r.compared ? '' : ', not compared: under the floor'})`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
