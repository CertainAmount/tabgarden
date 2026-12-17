// Unmerge Cells and Fill in Node: the made-up workbooks of research/unmerge-cells-and-fill/make_samples.py (written part
// by part with Python's zipfile) and two workbooks saved by Excel from bets/webtools/fixtures/public-samples are
// rewritten by src/unmerge-cells.js in each of the four modes, every worksheet chosen, as the page's worker does, and
// research/unmerge-cells-and-fill/check.py (Python's zipfile and xml.etree, none of the page's code) judges every result:
// no range left, each covered cell filled from its top-left cell (value and style) or kept, every other cell, element and
// part the same (parts not rewritten: the same compressed bytes), and the counts the engine gives. check.py is first
// given results broken on purpose and must report each. Then the refusals with their codes, every limit just over and
// just at, the counts the page says, the preview rows, and time in step with the size of a sheet.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/unmerge-cells-and-fill');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-external-links');
const E = await import(pathToFileURL(path.join(ROOT, 'src/unmerge-cells.js')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-um-node-'));
const D = (...p) => path.join(dir, ...p);
const py = (args) => spawnSync('python3', ['-I', ...args], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26 });
const bytesOf = (f) => new Uint8Array(fs.readFileSync(f));
const joined = (r) => { const out = new Uint8Array(r.size); let o = 0; for (const p of r.parts) { out.set(p, o); o += p.length; } return out; };

try {
  // ---------- every made-up workbook and the two from Excel, four modes, judged by check.py ----------
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), D('in')], { stdio: 'ignore' });
  fs.mkdirSync(D('real'));
  for (const f of ['DataValidations-49244.xlsx', 'WithChartSheet.xlsx']) fs.copyFileSync(path.join(PUB, f), D('real', f));
  for (const [inp, out] of [['in', 'out'], ['real', 'real-out']]) {
    execFileSync(process.execPath, [path.join(RES, 'run.mjs'), D(inp), D(out)], { stdio: 'ignore' });
    const r = py([path.join(RES, 'check.py'), D(inp), D(out)]);
    ok(r.status === 0, `check.py on ${inp}:\n${r.stdout}${r.stderr}`);
    lines.push(`${inp}: ${r.stdout.trim().split('\n').pop()}`);
  }
  const counts = JSON.parse(fs.readFileSync(D('out', 'counts.json'), 'utf8'));
  // the answers this file knows by heart (what make_samples.py plants), apart from check.py
  const sheet = (name, s) => counts[name].sheets.find((x) => x.name === s);
  eq(sheet('basic.all.xlsx', 'Sales').counts.filled, 21, 'basic, every cell: 2 across the title + 3+2+3 down Region + 3+2+3 down Opened + 3 in the block');
  eq(sheet('basic.down.xlsx', 'Sales').counts.filled, 17, 'basic, down: the block gives its first column only (1)');
  eq(sheet('basic.right.xlsx', 'Sales').counts.filled, 3, 'basic, across: the title (2) and the block\'s first row (1)');
  eq(sheet('basic.none.xlsx', 'Sales').counts.filled, 0, 'unmerge only');
  eq(counts['basic.all.xlsx'].sheets.map((s) => s.name), ['Sales', 'Plain', 'Second'], 'the three worksheets, the chart sheet left out');
  const fo = sheet('formulas.all.xlsx', 'Formulas').counts;
  eq([fo.kept, fo.noResult, fo.noResultCells], [1, 1, 1], 'formulas: a covered value kept, a formula without its result fills nothing');
  const pr = sheet('prefixed.all.xlsx', 'Prefixed').counts;
  eq([pr.filled, pr.kept, pr.emptyTop], [14, 1, 1], 'prefixed: rows missing in the range added (A2..A11 less the kept A2, and A12:B14), the empty C3');
  const dm = sheet('damaged.all.xlsx', 'Odd').counts;
  eq([dm.ranges, dm.badRefs, dm.overlapping, dm.emptyTop], [4, 1, 1, 1], 'damaged: a reference that is not one, two ranges that overlap, a range whose rows are not in the file');
  eq(sheet('rows-order.all.xlsx', 'Order').skip, 'rows-order', 'rows out of order: not changed');
  ok(sheet('protected.all.xlsx', 'Locked').counts.protected, 'protected said');
  lines.push(`known answers: ${n} checks`);

  // ---------- the sheet's dimension takes in the cells written (review 2026-12-12: A1:B2 stayed after A1:A5 and B2:D2) ----------
  {
    const xml = (dim, p = '') => `<?xml version="1.0"?><${p}worksheet xmlns${p ? ':' + p.slice(0, -1) : ''}="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dim}<${p}sheetData><${p}row r="1"><${p}c r="A1" t="inlineStr"><${p}is><${p}t>T</${p}t></${p}is></${p}c><${p}c r="B1"><${p}v>5</${p}v></${p}c></${p}row><${p}row r="2"><${p}c r="A2"><${p}v>1</${p}v></${p}c><${p}c r="B2"><${p}v>2</${p}v></${p}c></${p}row></${p}sheetData><${p}mergeCells count="2"><${p}mergeCell ref="A1:A5"/><${p}mergeCell ref="B2:D2"/></${p}mergeCells></${p}worksheet>`;
    const dimOf = (t) => { const m = /<(?:\w+:)?dimension\b[^<>]*\sref="([^"]*)"/.exec(t); return m ? m[1] : null; };
    eq(dimOf(E.editSheet(xml('<dimension ref="A1:B2"/>'), 'all').text), 'A1:D5', 'dimension, every cell: A1:B2 widened to A1:D5 (A2..A5 kept 1, C2:D2)');
    eq(dimOf(E.editSheet(xml('<dimension ref="A1:B2"/>'), 'down').text), 'A1:B5', 'dimension, down: to A1:B5 (B2:D2 is one row)');
    eq(dimOf(E.editSheet(xml('<dimension ref="A1:B2"/>'), 'none').text), 'A1:B2', 'dimension, unmerge only: as it was');
    eq(dimOf(E.editSheet(xml('<x:dimension ref="A1"/>', 'x:'), 'all').text), 'A1:D5', 'dimension with a prefix, one cell: widened');
    eq(dimOf(E.editSheet(xml(''), 'all').text), null, 'a sheet without a dimension gets none');
    eq(dimOf(E.editSheet(xml('<dimension ref="A1:Q"/>'), 'all').text), 'A1:Q', 'a ref that is not a range left as it is');
    lines.push('dimension: widened to the cells written (every cell, down, with a prefix), unchanged when nothing is written, none added');
  }

  // ---------- Only these columns ----------
  {
    const z0 = (f) => bytesOf(D('in', f)), z0c = (f) => bytesOf(D('cols-in', f));
    // the column text read: spans, either way round, lower case, joined where they touch; refused in words otherwise
    const P = E.parseCols;
    eq([P(''), P('   '), P(null)], [null, null, null], 'columns: empty is every range');
    eq(P('A:C'), [[0, 2]], 'A:C');
    eq(P('B, D'), [[1, 1], [3, 3]], 'B, D');
    eq(P('b;d'), [[1, 1], [3, 3]], 'lower case, a semicolon');
    eq(P('B D'), [[1, 1], [3, 3]], 'apart by a space');
    eq(P('C:A'), [[0, 2]], 'C:A is A:C');
    eq(P('c : a'), [[0, 2]], 'spaces around the colon');
    eq(P('AA'), [[26, 26]], 'AA');
    eq(P('$A:$F'), [[0, 5]], '$A:$F');
    eq(P('A, B, C'), [[0, 2]], 'columns that touch are one span');
    eq(P('A:C, B:D, F'), [[0, 3], [5, 5]], 'spans that overlap are joined, F apart');
    eq(P('A,'), [[0, 0]], 'a comma at the end');
    eq(P('XFD'), [[16383, 16383]], 'XFD, the last column');
    eq(P('XFE'), { error: 'cols-over', detail: 'XFE' }, 'past XFD');
    eq(P('A:AAAA'), { error: 'cols-over', detail: 'A:AAAA' }, 'four letters');
    eq(P('A1:C3'), { error: 'cols-bad', detail: 'A1:C3' }, 'a cell range is not columns');
    eq(P('A:'), { error: 'cols-bad', detail: 'A:' }, 'a span without its end');
    eq(P('1:3'), { error: 'cols-bad', detail: '1:3' }, 'rows');
    eq(P(','), { error: 'cols-bad', detail: ',' }, 'only commas');
    eq(P('Ä'), { error: 'cols-bad', detail: 'Ä' }, 'a letter outside A to Z');
    eq(P('A'.repeat(201)), { error: 'cols-long', detail: '200' }, 'over 200 characters');
    eq(E.colsText(P('c:a, e, F')), 'A:C, E:F', 'the spans in words');
    lines.push('columns read: A:C, B, D, lower case, C:A, AA, $A:$F, joined spans, XFD; refused: past XFD, a cell range, rows, a span without its end, only commas, over 200 characters');

    // columns.xlsx with each column text of make_samples.py in the four modes, judged by check.py
    execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), D('cols-in'), '--cols'], { stdio: 'ignore' });
    const COLS = ['A:A', 'c:a', 'B, D', 'B,C', '$A:$F', 'E', 'AA'];
    execFileSync(process.execPath, [path.join(RES, 'run.mjs'), D('cols-in'), D('cols-out'), '', COLS.join('|')], { stdio: 'ignore' });
    const r = py([path.join(RES, 'check.py'), D('cols-in'), D('cols-out')]);
    ok(r.status === 0, `check.py with columns:\n${r.stdout}${r.stderr}`);
    lines.push(`columns, columns.xlsx: ${r.stdout.trim().split('\n').pop()}`);
    const cc = JSON.parse(fs.readFileSync(D('cols-out', 'counts.json'), 'utf8'));
    const at = (k, mode, s) => cc[`columns.${mode}.c${k}.xlsx`].sheets.find((x) => x.name === s).counts;
    // the answers known by heart: A:A unmerges the table's A3:A5 and leaves the title A1:F1 merged
    const rep = at(0, 'all', 'Report');
    eq([rep.ranges, rep.filled, rep.outside, rep.outsideFirst], [1, 2, 7, ['A1:F1', 'B3:C3', 'D3:D5', 'E3:E5', 'F3:F5']], 'A:A on Report: A3:A5 unmerged (A4, A5), 7 left, the first 5 named');
    eq([at(0, 'all', 'Second').ranges, at(0, 'all', 'Second').outsideFirst], [1, ['A1:F1']], 'A:A on Second, the same refs on another sheet: its own A3:A5 and A1:F1');
    eq([at(3, 'all', 'Report').ranges, at(3, 'all', 'Report').outside], [1, 7], 'B,C: B3:C3 lies inside the two columns that touch');
    eq([at(5, 'all', 'Report').ranges, at(5, 'all', 'Report').kept], [1, 1], 'E: E3:E5, the value of E4 kept');
    eq([at(4, 'all', 'Odd').ranges, at(4, 'all', 'Odd').badKept, at(4, 'all', 'Odd').badRefs], [2, 1, 0], '$A:$F on Odd: both ranges, the entry that is not a range kept');
    ok(cc['columns.all.c6.xlsx'].changed.length === 0 && cc['columns.all.c6.xlsx'].sheets.every((s) => s.counts.ranges === 0), 'AA: no range inside, no part written again');
    eq(fs.readFileSync(D('cols-out', 'columns.all.c6.xlsx')).equals(fs.readFileSync(D('cols-in', 'columns.xlsx'))), true, 'AA: the file the same, byte for byte');
    const sheetXml = (f, n) => py(['-c', 'import zipfile,sys;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode())', D('cols-out', f), `xl/worksheets/sheet${n}.xml`]).stdout;
    const mcOf = (t) => (/<(?:\w+:)?mergeCells\b[\s\S]*?<\/(?:\w+:)?mergeCells>/.exec(t) || [null])[0];
    eq(mcOf(sheetXml('columns.all.c2.xlsx', 3)), '<x:mergeCells count="1" xmlns:t="urn:x-sample-test" t:keep="1"><x:mergeCell ref="A1:C1"/>\n  <t:note>kept as it is</t:note></x:mergeCells>', 'B, D on the prefixed list: B2:B4 (with its closing tag) and D2:D3 out, count 3 to 1, the other attribute and element kept');
    eq(mcOf(sheetXml('columns.all.c0.xlsx', 4)), '<mergeCells count="9"><mergeCell ref="not-a-range"/><mergeCell ref="B5:C5"/></mergeCells>', 'A:A on Odd: a count that was not the number of entries left as it was');
    eq(mcOf(sheetXml('columns.all.c4.xlsx', 3)), null, '$A:$F on the prefixed list: every range inside, no list left');

    // check.py catches column results broken on purpose: the title taken out of the list, a count not set, a range
    // inside left in the list
    for (const [what, from, to, sheet] of [['the title A1:F1 taken out', '<mergeCell ref="A1:F1"/>', '', 1], ['the count left at 8', '<mergeCells count="7">', '<mergeCells count="8">', 1], ['A3:A5 left in the list', '<mergeCells count="1"><mergeCell ref="A1:F1"/>', '<mergeCells count="2"><mergeCell ref="A1:F1"/><mergeCell ref="A3:A5"/>', 2]]) {
      const d = D('broken-cols-' + sheet + what.length);
      fs.mkdirSync(d, { recursive: true });
      const res = py(['-c', `import zipfile,sys
src,dst,part,a,b=sys.argv[1:6]
zi=zipfile.ZipFile(src);zo=zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED)
for i in zi.infolist():
  x=zi.read(i.filename)
  if i.filename==part:
    assert a.encode() in x, a
    x=x.replace(a.encode(),b.encode(),1)
  zo.writestr(i,x)
zo.close()`, D('cols-out', 'columns.all.c0.xlsx'), path.join(d, 'columns.all.c0.xlsx'), `xl/worksheets/sheet${sheet}.xml`, from, to]);
      ok(res.status === 0, 'broken copy made: ' + res.stderr);
      fs.writeFileSync(path.join(d, 'counts.json'), JSON.stringify({ 'columns.all.c0.xlsx': cc['columns.all.c0.xlsx'] }));
      const j = py([path.join(RES, 'check.py'), D('cols-in'), d]);
      ok(j.status === 1 && / differ:/.test(j.stdout), `check.py must report the broken copy (${what}): ${j.stdout}`);
    }
    lines.push('check.py reports 3 of 3 column results broken on purpose (a range outside taken out, a count not set, a range inside left)');

    // the same answer with no columns, empty text, an empty list, and columns that hold every range: byte for byte
    const basicB = z0('basic.xlsx'), prefB = z0('prefixed.xlsx');
    for (const [nm, b] of [['basic', basicB], ['prefixed', prefB]]) for (const mode of E.MODES) {
      const ref = joined(await E.unmergeBook(b, { mode, sheets: [0, 1, 2] }));
      for (const cols of [null, '', '  ', [], 'A:XFD']) eq(Buffer.from(joined(await E.unmergeBook(b, { mode, sheets: [0, 1, 2], cols }))).equals(Buffer.from(ref)), true, `${nm}, ${mode}, columns ${JSON.stringify(cols)}: the same bytes as without columns`);
    }
    lines.push('columns: none, empty, [] and A:XFD give the bytes of no columns (basic and prefixed, four modes)');

    // a range taken out of a list that stays goes whole, whatever stands between its tags (review 2026-12-17: with a
    // comment there, its closing tag was left behind and the sheet was not well-formed XML); a closing tag that cannot be
    // found: the sheet is not changed. Each result is read by Python's xml.etree.
    {
      const ws = (mc) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>T</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>a</t></is></c></row></sheetData>${mc}</worksheet>`;
      const wellFormed = (t) => spawnSync('python3', ['-I', '-c', 'import sys,xml.etree.ElementTree as ET;ET.fromstring(sys.stdin.buffer.read())'], { input: t }).status === 0;
      const title = '<mergeCell ref="A1:F1"/>';
      for (const [what, inner] of [['a comment', '<!--x-->'], ['an element', '<extLst/>'], ['a space', ' '], ['text', 'x'], ['nothing', '']]) {
        const e = E.editSheet(ws(`<mergeCells count="2">${title}<mergeCell ref="A2:A4">${inner}</mergeCell></mergeCells>`), 'all', { cols: E.parseCols('A') });
        ok(!e.skip && wellFormed(e.text), `columns, ${what} inside a range taken out: the sheet well-formed`);
        eq(/<mergeCells\b[\s\S]*<\/mergeCells>/.exec(e.text)[0], `<mergeCells count="1">${title}</mergeCells>`, `columns, ${what} inside a range taken out: the range goes whole`);
      }
      for (const [what, mc] of [['no closing tag before the next entry', `<mergeCells count="2"><mergeCell ref="A2:A4">${title}</mergeCells>`], ['no closing tag in the list', `<mergeCells count="2">${title}<mergeCell ref="A2:A4"></mergeCells>`]]) {
        const e = E.editSheet(ws(mc), 'all', { cols: E.parseCols('A') });
        eq(e.skip, 'damaged', `columns, ${what}: the sheet not changed (said as damaged)`);
      }
      lines.push('columns: a range taken out with a comment, an element, a space, text or nothing between its tags goes whole and the sheet is well-formed XML; with no closing tag the sheet is not changed');
    }

    // refused in words, the file kept: columns that cannot be read
    eq([(await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A1' })).error, (await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A1' })).detail], ['bad-input', 'cols-bad:A1'], 'columns that cannot be read: refused');
    eq((await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: [[3, 1]] })).error, undefined, 'spans given either way round');
    eq((await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: [[0, 16384]] })).detail, 'cols', 'a span past XFD given as numbers: refused');

    // the limits count only the ranges unmerged: basic's Sales, column A holds A3:A6, A7:A9, A10:A13 (8 cells besides
    // their top-left cells); the 5 others reach past it
    const keep = { ...E.LIMITS };
    try {
      E.LIMITS.merges = 3;
      ok(!(await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A' })).error, 'columns: 3 ranges inside at a limit of 3 (8 on the sheet)');
      eq((await E.unmergeBook(basicB, { mode: 'all', sheets: [0] })).detail, 'merges:3', 'without columns: 8 over 3');
      E.LIMITS.merges = 2;
      eq((await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A' })).detail, 'merges:2', 'columns: 3 over 2');
      E.LIMITS.merges = keep.merges; E.LIMITS.cells = 8;
      ok(!(await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A' })).error, 'columns: 8 cells at 8');
      E.LIMITS.cells = 7;
      eq((await E.unmergeBook(basicB, { mode: 'all', sheets: [0], cols: 'A' })).detail, 'cells:7', 'columns: 8 cells over 7');
    } finally { Object.assign(E.LIMITS, keep); }
    lines.push('columns: the limits count the ranges inside them only (3 ranges and 8 cells, at and one over)');

    // the page's count before Start (sheetCols, from the ranges read) is the worker's (editSheet) for every sheet and text
    const colsBook = z0c('columns.xlsx'), protB = z0('protected.xlsx');
    let pairs = 0;
    for (const [b, texts] of [[colsBook, COLS], [basicB, ['A', 'A:C', 'D, E:F']], [protB, ['A', 'D:E', 'B']]]) {
      const sc = await E.scanBook(b);
      const idx = sc.sheets.filter((s) => s.kind === 'worksheet').map((s) => s.index);
      for (const t of texts) {
        const cols = E.parseCols(t), res = await E.unmergeBook(b, { mode: 'all', sheets: idx, cols });
        for (const s of res.sheets) {
          const v = E.sheetCols(sc.sheets[s.index], cols), k = s.counts;
          eq([v.ranges, v.outside, v.outsideFirst], [k.ranges, k.outside, k.outsideFirst], `${t}, ${s.name}: the page's count is the worker's`);
          pairs++;
        }
      }
      if (b === protB) {
        const v = E.sheetCols(sc.sheets[0], E.parseCols('B'));
        eq([v.tables, v.pivots, v.ranges], [0, 0, 0], 'protected, column B: no range inside, none in the table or the PivotTable');
        const w = E.sheetCols(sc.sheets[0], E.parseCols('A'));
        eq([w.tables, w.pivots, w.ranges], [1, 1, 2], 'protected, column A: the range in the table and the one in the PivotTable');
      }
    }
    {
      const rep = (await E.scanBook(colsBook)).sheets[0];
      eq([E.sheetCols(rep, E.parseCols('c:a')).insideFirst, E.sheetCols(rep, E.parseCols('A')).insideFirst, E.sheetCols(rep, E.parseCols('AA')).insideFirst], [['A3:A5', 'B3:C3', 'A10:B10'], ['A3:A5'], []], 'the first 3 ranges inside the columns, in the order of the sheet, for the sheet\'s line');
    }
    lines.push(`columns: the page's counts (sheetCols) are the worker's for ${pairs} sheets and texts; tables and PivotTables counted inside the columns; the first ranges inside named`);

    // many ranges: counting them again for a new text takes processor time in step with their number, small at 30,000
    py([path.join(RES, 'make_samples.py'), D('t'), '--big', '60000', '30000']);
    const bigSc = await E.scanBook(bytesOf(D('t', 'big-60000-30000.xlsx')));
    const bigSheet = bigSc.sheets[0];
    eq(bigSheet.boxes.length, 30000 * 4, '30,000 ranges as 4 numbers each');
    const t0 = process.cpuUsage();
    for (const t of ['A', 'B', 'A:C', 'C:A', 'A, C', 'B:F', 'A', 'AA', 'A:XFD', 'B']) E.sheetCols(bigSheet, E.parseCols(t));
    const used = process.cpuUsage(t0), cpuMs = (used.user + used.system) / 1000;
    ok(cpuMs < 1000, `ten texts over 30,000 ranges: ${cpuMs.toFixed(0)} ms of processor time`);
    lines.push(`columns: ten texts counted over 30,000 ranges in ${cpuMs.toFixed(0)} ms of processor time`);
  }

  // ---------- check.py catches results broken on purpose ----------
  {
    const one = (name, edit) => {
      const d = D('broken-' + name);
      fs.mkdirSync(d, { recursive: true });
      const c = JSON.parse(JSON.stringify(counts['basic.all.xlsx']));
      const zipIn = D('out', 'basic.all.xlsx');
      const res = py(['-c', `import zipfile,sys
src,dst,mode=sys.argv[1],sys.argv[2],sys.argv[3]
zi=zipfile.ZipFile(src);zo=zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED)
for i in zi.infolist():
  b=zi.read(i.filename)
  if mode=='value' and i.filename=='xl/worksheets/sheet1.xml': b=b.replace(b'<c r="A4" s="0" t="s"><v>6</v>',b'<c r="A4" s="0" t="s"><v>7</v>',1)
  if mode=='style' and i.filename=='xl/worksheets/sheet1.xml': b=b.replace(b'<c r="D4" s="1">',b'<c r="D4" s="3">',1)
  if mode=='merge' and i.filename=='xl/worksheets/sheet1.xml': b=b.replace(b'</sheetData>',b'</sheetData><mergeCells count="1"><mergeCell ref="A3:A6"/></mergeCells>',1)
  if mode=='other' and i.filename=='xl/styles.xml': b=b.replace(b'Calibri',b'Arial',1)
  if mode=='outside' and i.filename=='xl/worksheets/sheet1.xml': b=b.replace(b'<c r="B3" t="s"><v>',b'<c r="B3" t="s"><v>1',1)
  zo.writestr(i,b)
zo.close()`, zipIn, path.join(d, 'basic.all.xlsx'), name]);
      ok(res.status === 0, 'broken copy made: ' + res.stderr);
      fs.writeFileSync(path.join(d, 'counts.json'), JSON.stringify({ 'basic.all.xlsx': c }));
      const r = py([path.join(RES, 'check.py'), D('in'), d]);
      ok(r.status === 1 && / differ:/.test(r.stdout), `check.py must report the broken copy (${name}): ${r.stdout}`);
    };
    for (const m of ['value', 'style', 'merge', 'other', 'outside']) one(m, null);
    // a count said wrong
    const d = D('broken-count');
    fs.mkdirSync(d);
    fs.copyFileSync(D('out', 'formulas.all.xlsx'), path.join(d, 'formulas.all.xlsx'));
    const c = JSON.parse(JSON.stringify(counts['formulas.all.xlsx']));
    c.sheets[0].counts.kept = 0;
    fs.writeFileSync(path.join(d, 'counts.json'), JSON.stringify({ 'formulas.all.xlsx': c }));
    const r = py([path.join(RES, 'check.py'), D('in'), d]);
    ok(r.status === 1 && /count kept said 0, counted 1/.test(r.stdout), 'check.py reports a count said wrong: ' + r.stdout);
    lines.push('check.py reports 6 of 6 broken results (a value, a style, a range left, another part, a cell outside the ranges, a count)');
  }

  // ---------- refusals ----------
  {
    const z = (name) => bytesOf(D('in', name));
    const code = async (input, opts) => { const r = await E.scanBook(input, opts); return r.error || null; };
    eq(await code(new Uint8Array(0)), 'empty', 'empty');
    eq(await code(new TextEncoder().encode('a,b\n1,2\n')), 'not-a-spreadsheet', 'text');
    // a ZIP without a workbook
    const pk = py(['-c', 'import zipfile,io,sys;b=io.BytesIO();z=zipfile.ZipFile(b,"w");z.writestr("a.txt","x");z.close();sys.stdout.buffer.write(b.getvalue())']);
    ok(pk.status === 0);
    const zipNo = new Uint8Array(Buffer.from(spawnSync('python3', ['-I', '-c', 'import zipfile,io,sys;b=io.BytesIO();z=zipfile.ZipFile(b,"w");z.writestr("a.txt","x");z.close();sys.stdout.buffer.write(b.getvalue())']).stdout));
    eq(await code(zipNo), 'not-a-spreadsheet', 'a ZIP without a workbook');
    // an encrypted workbook (the compound file with EncryptionInfo and EncryptedPackage, as Excel writes it)
    const enc = spawnSync('python3', ['-I', '-c', `
import struct,sys
# a minimal compound file (MS-CFB, 512-byte sectors) with two streams: EncryptionInfo and EncryptedPackage
def name(s):
    b=(s+'\\0').encode('utf-16-le'); return b+b'\\0'*(64-len(b)), len(b)
hdr=bytearray(512); hdr[0:8]=bytes.fromhex('d0cf11e0a1b11ae1'); struct.pack_into('<HHHH',hdr,24,0x3e,3,0xfffe,9); struct.pack_into('<H',hdr,32,6)
struct.pack_into('<IIIIII',hdr,44,1,1,0,0x1000,0xfffffffe,0); struct.pack_into('<I',hdr,68,0xfffffffe); struct.pack_into('<I',hdr,72,0)
for i in range(109): struct.pack_into('<I',hdr,76+4*i,0xffffffff)
struct.pack_into('<I',hdr,76,0)
fat=bytearray(b'\\xff'*512); struct.pack_into('<IIII',fat,0,0xfffffffd,0xfffffffe,0xfffffffe,0xfffffffe)
d=bytearray(512)
def entry(i,nm,typ,start,size,child=0xffffffff,left=0xffffffff,right=0xffffffff):
    n,l=name(nm); o=i*128; d[o:o+64]=n; struct.pack_into('<HBB',d,o+64,l,typ,1); struct.pack_into('<III',d,o+68,left,right,child); struct.pack_into('<II',d,o+116,start,size)
entry(0,'Root Entry',5,0xfffffffe,0,child=1); entry(1,'EncryptionInfo',2,2,4096,right=2); entry(2,'EncryptedPackage',2,3,4096)
sys.stdout.buffer.write(bytes(hdr)+bytes(fat)+bytes(d)+b'\\0'*512*2)`]);
    eq(await code(new Uint8Array(enc.stdout)), 'encrypted', 'a workbook with a password to open: ' + enc.stderr);
    // .xls: a compound file with a Workbook stream is refused by name (this page changes .xlsx and .xlsm)
    const xls = spawnSync('python3', ['-I', '-c', `
import struct,sys
def name(s):
    b=(s+'\\0').encode('utf-16-le'); return b+b'\\0'*(64-len(b)), len(b)
hdr=bytearray(512); hdr[0:8]=bytes.fromhex('d0cf11e0a1b11ae1'); struct.pack_into('<HHHH',hdr,24,0x3e,3,0xfffe,9); struct.pack_into('<H',hdr,32,6)
struct.pack_into('<IIIIII',hdr,44,1,1,0,0x1000,0xfffffffe,0); struct.pack_into('<I',hdr,68,0xfffffffe); struct.pack_into('<I',hdr,72,0)
for i in range(109): struct.pack_into('<I',hdr,76+4*i,0xffffffff)
struct.pack_into('<I',hdr,76,0)
fat=bytearray(b'\\xff'*512); struct.pack_into('<II',fat,0,0xfffffffd,0xfffffffe)
for s in range(2,9): struct.pack_into('<I',fat,4*s,s+1)
struct.pack_into('<I',fat,36,0xfffffffe)
d=bytearray(512)
def entry(i,nm,typ,start,size,child=0xffffffff):
    n,l=name(nm); o=i*128; d[o:o+64]=n; struct.pack_into('<HBB',d,o+64,l,typ,1); struct.pack_into('<III',d,o+68,0xffffffff,0xffffffff,child); struct.pack_into('<II',d,o+116,start,size)
entry(0,'Root Entry',5,0xfffffffe,0,child=1); entry(1,'Workbook',2,2,4096)
bof=struct.pack('<HHHHHHII',0x0809,16,0x0600,0x0005,0,0,0,0)
eof=struct.pack('<HH',0x000a,0)
body=bof+eof; body+=b'\\0'*(4096-len(body))
sys.stdout.buffer.write(bytes(hdr)+bytes(fat)+bytes(d)+body)`]);
    const xr = await E.scanBook(new Uint8Array(xls.stdout));
    ok(xr.error === 'xls', '.xls refused by name: ' + JSON.stringify(xr) + xls.stderr);
    // a part listed twice in the ZIP, and ZIP64
    lines.push('refusals: empty, text, a ZIP without a workbook, a password to open, .xls');
    // ranges and cells of the chosen sheets over the limits, and the sheet's XML, the file, the parts: just over and at
    const keep = { ...E.LIMITS };
    try {
      const basic = z('basic.xlsx');
      // basic: Sales 8 ranges covering 21 cells, Second 2 ranges covering 2
      E.LIMITS.merges = 9;
      eq((await E.unmergeBook(basic, { mode: 'all', sheets: [0, 2] })).error, 'too-big', 'ranges: 10 over 9');
      eq((await E.unmergeBook(basic, { mode: 'all', sheets: [0, 2] })).detail, 'merges:9', 'the limit said');
      E.LIMITS.merges = 10;
      ok(!(await E.unmergeBook(basic, { mode: 'all', sheets: [0, 2] })).error, 'ranges: 10 at 10');
      E.LIMITS.merges = keep.merges;
      E.LIMITS.cells = 22;
      eq((await E.unmergeBook(basic, { mode: 'all', sheets: [0, 2] })).detail, 'cells:22', 'covered cells: 23 over 22');
      E.LIMITS.cells = 23;
      ok(!(await E.unmergeBook(basic, { mode: 'none', sheets: [0, 2] })).error, 'covered cells: 23 at 23 (the count does not depend on the mode)');
      E.LIMITS.cells = keep.cells;
      E.LIMITS.file = basic.length - 1;
      eq((await E.scanBook(basic)).detail, `file:${basic.length - 1}`, 'the file: one byte over');
      E.LIMITS.file = basic.length;
      ok(!(await E.scanBook(basic)).error, 'the file: at the limit');
      E.LIMITS.file = keep.file;
      // the Sales sheet's XML (its size in the ZIP's directory, read before it is unpacked)
      const size = Number(py(['-c', 'import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).getinfo("xl/worksheets/sheet1.xml").file_size)', D('in', 'basic.xlsx')]).stdout.trim());
      E.LIMITS.sheetXml = size - 1;
      const sc = await E.scanBook(basic);
      eq([sc.sheets[0].error && sc.sheets[0].error.error, sc.sheets[1].error], ['too-big', undefined], 'a sheet one byte over: that sheet only, named');
      eq((await E.unmergeBook(basic, { mode: 'all', sheets: [0] })).detail, `sheet:${size - 1}`, 'and not rewritten, the sheet limit named');
      E.LIMITS.sheetXml = size;
      ok(!(await E.scanBook(basic)).sheets[0].error, 'a sheet at the limit');
      E.LIMITS.sheetXml = keep.sheetXml;
      const entries = Number(py(['-c', 'import zipfile,sys;print(len(zipfile.ZipFile(sys.argv[1]).infolist()))', D('in', 'basic.xlsx')]).stdout.trim());
      E.LIMITS.entries = entries - 1;
      eq((await E.scanBook(basic)).detail, `entries:${entries - 1}`, 'ZIP entries: one over');
      E.LIMITS.entries = entries;
      ok(!(await E.scanBook(basic)).error, 'ZIP entries: at the limit');
      E.LIMITS.entries = keep.entries;
      // the parts read whole (content types, relationships, workbook, styles, shared strings: the largest of them here)
      const part = Number(py(['-c', 'import zipfile,sys;print(max(i.file_size for i in zipfile.ZipFile(sys.argv[1]).infolist() if not i.filename.startswith("xl/worksheets/") and (i.filename.endswith(".rels") or i.filename.endswith(".xml"))))', D('in', 'basic.xlsx')]).stdout.trim());
      E.LIMITS.part = part - 1;
      eq((await E.scanBook(basic)).detail, `part:${part - 1}`, 'a part the page reads: one byte over');
      E.LIMITS.part = part;
      ok(!(await E.scanBook(basic)).error, 'a part at the limit');
    } finally { Object.assign(E.LIMITS, keep); }
    lines.push('limits: ranges, covered cells, file, sheet XML, ZIP entries, parts read, each one over (refused, the limit in the detail) and at (taken)');
  }

  // ---------- what the page is given: the sheets' shapes and the preview rows ----------
  {
    const sc = await E.scanBook(bytesOf(D('in', 'basic.xlsx')));
    const s0 = sc.sheets[0];
    eq([s0.stats.ranges, s0.stats.vertical, s0.stats.horizontal, s0.stats.block, s0.stats.cells, s0.stats.largest.ref], [8, 6, 1, 1, 21, 'A3:A6'], 'Sales: 6 down, 1 across, 1 block, 21 covered, the largest (the first of the 4-cell ranges)');
    eq(s0.firstRanges, ['A1:C1', 'A3:A6', 'D3:D6'], 'the first three ranges');
    eq([sc.sheets[1].stats.ranges, sc.sheets[3].kind, sc.sheets[3].stats], [0, 'chart', undefined], 'a sheet without ranges, a chart sheet');
    const pt = await E.scanBook(bytesOf(D('in', 'protected.xlsx')));
    eq([pt.sheets[0].protected, pt.sheets[0].tables, pt.sheets[0].pivots], [true, 1, 1], 'protected, a range in the table, a range in the PivotTable');
    const r = await E.unmergeBook(bytesOf(D('in', 'basic.xlsx')), { mode: 'all', sheets: [0] });
    const out = joined(r);
    const before = await E.previewRows(bytesOf(D('in', 'basic.xlsx')), 0, { r0: 1, c0: 0, rowsN: 4, cols: 4 });
    const after = await E.previewRows(out, 0, { r0: 1, c0: 0, rowsN: 4, cols: 4 });
    eq(before.map((x) => x.cells[0]), ['Region', 'North', '', ''], 'before: North in its top-left cell only');
    eq(after.map((x) => x.cells[0]), ['Region', 'North', 'North', 'North'], 'after: North in each cell of its range');
    eq(after.map((x) => x.cells[3]), ['Opened', '3/18/2024', '3/18/2024', '3/18/2024'], 'after: the date keeps its date format');
    eq(r.sheets[0].counts.first, { r: 0, c: 0 }, 'where the preview starts');
    // the .xlsm keeps its VBA part, byte for byte, and its name is the page's to keep
    const m = await E.unmergeBook(bytesOf(D('in', 'macro.xlsm')), { mode: 'all', sheets: [0] });
    eq(m.format, 'xlsm', 'the macro workbook\'s format');
    lines.push('the page\'s data: shapes, first ranges, protection, tables, PivotTables, before/after rows, a date kept, .xlsm');
  }

  // ---------- time in step with the size of a sheet ----------
  {
    // rows with a vertical range every 4 rows (filled), and a sheet whose cells have an opening tag and no closing
    // one (a damaged file: refused, in time)
    const make = (rows) => spawnSync('python3', ['-I', path.join(RES, 'make_samples.py'), D('t'), '--big', String(rows), String(rows / 4)]);
    await linear(ok, { name: 'unmerge a sheet', sizes: [20000, 60000], make: (k) => { make(k); const b = bytesOf(D('t', `big-${k}-${k / 4}.xlsx`)); return () => E.unmergeBook(b, { mode: 'all', sheets: [0] }); }, cap: 60000 });
    const bad = (k) => {
      const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      const xml = `<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2">${'<v>'.repeat(k)}</c></row></sheetData><mergeCells><mergeCell ref="A1:A2"/></mergeCells></worksheet>`;
      return () => E.editSheet(xml, 'all');
    };
    await linear(ok, { name: 'a cell with opening tags and no closing one', sizes: [100000, 300000], make: bad, cap: 60000 });
    const rowsNoEnd = (k) => {
      const xml = `<worksheet xmlns="x"><sheetData>${'<row'.repeat(k)}</sheetData><mergeCells><mergeCell ref="A1:A2"/></mergeCells></worksheet>`;
      return () => E.editSheet(xml, 'all');
    };
    await linear(ok, { name: 'row tags without an end', sizes: [100000, 300000], make: rowsNoEnd, cap: 60000 });
    lines.push('time: in step with the rows of a sheet, with unclosed cell and row tags');
    // reading and changing a large sheet are counted in bytes unpacked: from 0, going up about every MiB, to its size
    const big = bytesOf(D('t', 'big-60000-15000.xlsx'));
    const usize = Number(py(['-c', 'import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).getinfo("xl/worksheets/sheet1.xml").file_size)', D('t', 'big-60000-15000.xlsx')]).stdout.trim());
    const seenScan = [], seenEdit = [];
    await E.scanBook(big, { onProgress: (p) => { if (p.total !== undefined) seenScan.push([p.done, p.total]); } });
    await E.unmergeBook(big, { mode: 'all', sheets: [0] }, { onProgress: (p) => { if (p.what === 'sheet' && p.total !== undefined) seenEdit.push([p.done, p.total]); } });
    for (const [what, s] of [['reading', seenScan], ['changing', seenEdit]]) {
      ok(usize > 3 * 1048576 && s.length >= Math.floor(usize / 1048576), `${what}: a count about every MiB of ${usize} bytes: ${s.length}`);
      ok(s[0][0] === 0 && s[s.length - 1][0] === usize && s.every((x, k) => x[1] === usize && (k === 0 || x[0] > s[k - 1][0])), `${what}: from 0 up to the size, the same total: ` + JSON.stringify(s.slice(0, 3)));
    }
    // the tables before and after: the rows up to the first range read again, counted from 0 to the last row shown
    // (review 2026-12-12: about 2 seconds each on a 27 MB sheet with nothing counted)
    const seenPrev = [];
    const pv = await E.previewRows(big, 0, { r0: 59990, rowsN: 8, cols: 4 }, { onProgress: (p) => seenPrev.push([p.row, p.of]) });
    eq(pv.length, 8, 'preview far down: its 8 rows');
    ok(seenPrev.length >= 12 && seenPrev[0][0] === 0 && seenPrev[seenPrev.length - 1][0] === 59998 && seenPrev.every((x, k) => x[1] === 59998 && (k === 0 || x[0] > seenPrev[k - 1][0])), 'preview: rows counted from 0 up to the last row shown, about every 5,000: ' + JSON.stringify(seenPrev.slice(0, 3)) + ` (${seenPrev.length})`);
    lines.push(`progress: reading and changing a sheet of ${(usize / 1048576).toFixed(1)} MiB counted in ${seenScan.length} and ${seenEdit.length} steps of bytes unpacked; the rows up to a preview 60,000 rows down in ${seenPrev.length} steps`);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(lines.join('\n'));
console.log(`unmerge-cells: ${n} checks passed`);
