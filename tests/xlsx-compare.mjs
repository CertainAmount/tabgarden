// Compare Two Excel Files in Node: every made-up pair of workbooks (research/compare-excel-files/make_samples.py)
// compared through src/xlsx-compare.js with the way of matching rows the pair asks for, and its differences held
// against the answers make_samples.py wrote down (each sheet, row, column and cell, its kind and both places: none
// missed, none wrong). Then the same pairs saved as CSV and judged by research/compare-excel-files/check.py (Python, its
// own workbook reader and formula mover, nothing shared with the page); the .xlsx the page saves read back; the files
// the page refuses and its sentences for them; every sentence of a sheet, a way of matching and a note of reading;
// each limit with one input over it (the steps of lining up and the length of the list set low); .xls workbooks against
// their .xlsx copies (XLS to XLSX's writer); the heavy pair; and the time against the input (tests/timing.mjs).
// XC_ROOT=<folder with src/>: the engine and page from there (research/compare-excel-files/mutate.mjs: planted bugs);
// XC_QUICK=1: without the timing and the heavy inputs.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';
import { zip } from './hostile-seeds/common.mjs';
import { oraclePairs } from './xlsx-compare-oracle.mjs';
import { compareBook } from './hostile-seeds/compare-excel-files.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.XC_ROOT ? path.resolve(process.env.XC_ROOT) : ROOT;
const QUICK = !!process.env.XC_QUICK;
const ID = 'compare-excel-files';
const RES = path.join(ROOT, 'research/compare-excel-files');
const XLS_DIR = path.join(ROOT, '..', 'improve/data/2026-12-02-xls-xlsx/dev');
const E = await import(path.join(SRC, 'src/xlsx-compare.js'));
const W = await import(path.join(SRC, 'src/xlsx-compare-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/browser.js'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xc-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, ...(QUICK ? [] : ['--heavy'])], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const REFUSED = JSON.parse(fs.readFileSync(path.join(DEV, 'refused.json'), 'utf8'));
const D = (f) => path.join(DEV, f);
const bytes = (f) => new Uint8Array(fs.readFileSync(f));
// the page's own functions for its sentences (src/tools/compare-excel-files.js, cut out and run with the tool's strings)
const PAGE_NAMES = ['MB', 'MiB', 'QUIET', 'UNSUPPORTED', 'why', 'totalLine', 'whenChanged'];
const page = process.env.XC_ROOT ? await pageFrom(path.join(SRC, 'src/tools/compare-excel-files.js')) : await pageCode(ID, PAGE_NAMES, {});
async function pageFrom(file) {
  const { definitionOf } = await import('./source-cut.mjs');
  const text = fs.readFileSync(file, 'utf8'), common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8');
  const { TOOLS, UI } = await import(path.join(ROOT, 'tools.mjs'));
  const T = { ...UI.en, ...TOOLS.find((t) => t.id === ID).strings.en };
  const names = ['num', ...PAGE_NAMES];
  const body = [definitionOf(common, 'fmt'), definitionOf(common, 'humanSize'), ...names.map((x) => definitionOf(text, x))].map((d) => d.replace(/^export /, '')).join('\n');
  return new Function('T', `${body}\nreturn { ${names.join(', ')} };`)(T);
}
const filled = (t, what) => ok(typeof t === 'string' && t.length > 0 && !/\{\w+\}|undefined|NaN|\[object|null|“”/.test(t), `${what}: an empty fill: ${t}`);
// an entry as make_samples.py writes it: [sheet, kind, old place, new place]
const tuple = (e) => {
  if (e.k === 'sheetAdded' || e.k === 'sheetRemoved') return [e.sheet, e.k, '', ''];
  if (e.k === 'sheetRenamed') return [e.sheet, e.k, e.from, e.to];
  if (e.k === 'rowAdded' || e.k === 'rowRemoved') return [e.sheet, e.k, e.or == null ? '' : String(e.or + 1), e.nr == null ? '' : String(e.nr + 1)];
  if (e.k === 'colAdded' || e.k === 'colRemoved') return [e.sheet, e.k, e.oc == null ? '' : E.colName(e.oc), e.nc == null ? '' : E.colName(e.nc)];
  return [e.sheet, e.k, e.k === 'added' ? '' : E.cellName(e.or, e.oc), e.k === 'removed' ? '' : E.cellName(e.nr, e.nc)];
};
const compareFiles = async (a, b, opts = {}) => {
  const A = await E.readBook(bytes(a)), B = await E.readBook(bytes(b));
  assert.ok(!A.error && !B.error, `${a}: ${JSON.stringify(A.error || B.error)}`);
  return { A, B, r: E.compareBooks(A, B, opts) };
};
const csvDir = path.join(tmp, 'csv');
fs.mkdirSync(csvDir);

// ---------- each pair against its answers ----------
{
  let entries = 0;
  const table = [];
  for (const [name, x] of Object.entries(EXP)) {
    const { A, B, r } = await compareFiles(D(`${name}-old.xlsx`), D(`${name}-new.xlsx`), { rows: x.rows, key: x.key });
    const got = r.list.map((e) => JSON.stringify(tuple(e))), want = x.entries.map((e) => JSON.stringify(e));
    const missed = want.filter((w) => !got.includes(w)), wrong = got.filter((g) => !want.includes(g));
    eq([missed, wrong], [[], []], `${name}: missed and wrong differences`);
    eq(got.length, new Set(got).size, `${name}: a difference listed twice`);
    eq(r.extra.shownOnly, x.shownOnly, `${name}: cells with the same value shown another way`);
    for (const [k, [o, nw]] of Object.entries(x.other)) eq([A.other[k], B.other[k]], [o, nw], `${name}: ${k} counted in each file`);
    // the counts by kind add up to the list, and the sheet lines to the cells
    eq(Object.values(r.counts).reduce((a, b) => a + b, 0), r.list.length, `${name}: counts by kind`);
    for (const s of r.sheets) filled(W.sheetLine(s), `${name}: the line of a sheet`);
    filled(page.totalLine({ ...r, listed: r.list.length }), `${name}: the total line`);
    // the CSV the page saves, for check.py
    const c = await W.csvBlob(r.list);
    fs.writeFileSync(path.join(csvDir, `${name}.csv`), Buffer.from(await c.blob.arrayBuffer()));
    entries += r.list.length;
    table.push(`${name} ${r.list.length}`);
  }
  lines.push(`${Object.keys(EXP).length} pairs against their answers: ${entries} differences, 0 missed, 0 wrong (${table.join(', ')})`);
  // the total line and the sentences of p10 (nothing different) and p05 (sheets)
  const same = await compareFiles(D('p10-same-old.xlsx'), D('p10-same-new.xlsx'));
  eq(page.totalLine({ ...same.r, listed: 0 }), 'Compared 1 pair of sheets. No difference in values or formulas.', 'p10: the total line');
  const sh = await compareFiles(D('p05-sheets-old.xlsx'), D('p05-sheets-new.xlsx'));
  eq(page.totalLine({ ...sh.r, listed: sh.r.list.length }), 'Compared 4 pairs of sheets. Found: 2 cells changed, 4 sheets added, removed or renamed.', 'p05: the total line');
  eq(sh.r.sheets.map(W.sheetLine), ['“Summary”: no difference in values or formulas.', '“Q1” → “q1”: no difference in values or formulas.', '“Q2” → “Quarter 2”: 1 cell changed.', '“Old”: not in the newer file (it had 9 cells).', '“New”: added in the newer file (6 cells).', '“Hidden”: 1 cell changed.'], 'p05: the lines of the sheets, in the newer file\'s order with the removed one where it was');
  eq(sh.r.sheets.flatMap(W.howLine), ['“Q1” and “q1” differ only in capital letters, so they were compared as one sheet.', '“Q2” was compared with “Quarter 2”: the names differ, and half or more of their cells are the same.'], 'p05: how the sheets were paired');
  ok(sh.r.sheets.find((s) => s.new === 'Hidden').hidden, 'p05: the hidden sheet marked');
  const p3 = await compareFiles(D('p03-rows-old.xlsx'), D('p03-rows-new.xlsx'));
  // which file was changed last: the day, with the time when the days are the same, the seconds when the minutes are
  const at = (h, m, sec, d = 21) => new Date(2026, 11, d, h, m, sec).getTime();
  eq(page.whenChanged(at(9, 5, 7, 22), at(18, 0, 0)), ['2026-12-22', '2026-12-21'], 'changed on two days: the days');
  eq(page.whenChanged(at(18, 30, 0), at(9, 5, 7)), ['2026-12-21 18:30', '2026-12-21 09:05'], 'changed on one day: with the time');
  eq(page.whenChanged(at(9, 5, 40), at(9, 5, 7)), ['2026-12-21 09:05:40', '2026-12-21 09:05:07'], 'changed in one minute: with the seconds');
  eq(page.whenChanged(at(9, 5, 7) + 640, at(9, 5, 7) + 12), ['2026-12-21 09:05:07.640', '2026-12-21 09:05:07.012'], 'changed in one second: with the milliseconds');
  { // the same formula with no saved result in either file: not listed cell by cell, and not called the same
    const nv = (more) => compareBook('x', { rows: '<row r="3"><c r="A3"><f>1+1</f></c><c r="B3"><f>A3*2</f></c></row>' + more });
    const r = E.compareBooks(await E.readBook(nv('')), await E.readBook(nv('')), {});
    eq([r.list.length, r.extra.noValueBoth, r.sheets[0].status], [0, 2, 'unsure'], 'no saved result on both sides: counted, not listed');
    eq(W.sheetLine(r.sheets[0]), '“Data”: 2 cells with the same formula and no saved result in either file (their values not compared).', 'no saved result on both sides: the sheet line');
    eq(page.totalLine({ ...r, listed: 0 }), 'Compared 1 pair of sheets. Found: 2 cells with the same formula and no saved result in either file, their values not compared.', 'no saved result on both sides: never «No difference»');
    const one = E.compareBooks(await E.readBook(nv('')), await E.readBook(compareBook('x', { rows: '<row r="3"><c r="A3"><f>1+1</f><v>2</v></c><c r="B3"><f>A3*2</f></c></row>' })), {});
    eq([one.extra.noValueBoth, one.counts.unsure], [1, 1], 'a saved result on one side only: that cell listed as not compared');
  }
  eq(page.totalLine({ ...p3.r, listed: p3.r.list.length }), 'Compared 1 pair of sheets. Found: 3 cells changed, 3 rows added or removed.', 'p03: the total line');
  // the two sides of a change as the table and the files show them
  const side = (r, sheet, cell) => { const e = r.list.find((x) => x.sheet === sheet && x.nr !== undefined && x.nr !== null && E.cellName(x.nr, x.nc) === cell); return e && [e.ov, e.nv, e.of, e.nf]; };
  const p1 = await compareFiles(D('p01-values-old.xlsx'), D('p01-values-new.xlsx'));
  eq(side(p1.r, 'Data', 'D11'), ['', '(empty text)', '', ''], 'p01 D11: empty text against an empty cell, written as such');
  eq(side(p1.r, 'Data', 'D9'), ['#N/A', 'TRUE', '', ''], 'p01 D9: an error value');
  const p2 = await compareFiles(D('p02-formulas-old.xlsx'), D('p02-formulas-new.xlsx'));
  eq(side(p2.r, 'Calc', 'C6'), ['30', '43', '=A6*B6', '=A6*B6+1'], 'p02 C6: a cell of the shared formula, its formula spread');
  eq(side(p2.r, 'Calc', 'D2'), ['3', '3', '=A2+B2', '=B2+A2'], 'p02 D2: the same value, the formula changed');
  const p6 = await compareFiles(D('p06-dates-old.xlsx'), D('p06-dates-new.xlsx'));
  eq(side(p6.r, 'Dates', 'A3').slice(0, 2), ['3/15/2023', '3/16/2023'], 'p06 A3: dates of a 1900 and a 1904 workbook shown as days');
  const p8 = await compareFiles(D('p08-not-compared-old.xlsx'), D('p08-not-compared-new.xlsx'));
  eq(side(p8.r, 'Sheet1', 'A3'), ['(no saved result)', '3', '=A2+B2', '=A2+B2'], 'p08 A3: a formula with no saved result');
}

// ---------- lining up rows against answers known from the steps (tests/xlsx-compare-oracle.mjs) ----------
// check.py takes the rows and columns added and removed from the page's CSV, so it cannot see a wrong lining up: these
// pairs can. Rows taken out, put in and changed at random (a fixed seed), the answer counted from the steps.
export const ORACLE_PAIRS = 300;
{
  const wrong = [];
  let rows = 0, cells = 0;
  for (const p of oraclePairs(ORACLE_PAIRS)) {
    const r = E.compareBooks(await E.readBook(p.a), await E.readBook(p.b), {});
    const c = r.counts, got = { added: c.rowAdded, removed: c.rowRemoved, cells: c.value + c.formula + c.both + c.added + c.removed };
    rows += p.truth.added + p.truth.removed; cells += p.truth.cells;
    if (got.added !== p.truth.added || got.removed !== p.truth.removed || got.cells !== p.truth.cells || c.colAdded || c.colRemoved) wrong.push(`${p.name} ${JSON.stringify(p.truth)} got ${JSON.stringify(got)}`);
  }
  eq(wrong, [], 'rows lined up as the steps say');
  lines.push(`rows lined up: ${ORACLE_PAIRS} pairs with rows taken out, put in and changed at random (${rows} rows added or removed, ${cells} cells changed), each count as the steps give it`);
}

// ---------- the second check: check.py on the CSV files ----------
{
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, csvDir], { encoding: 'utf8', timeout: 600000 });
  eq(j.status, 0, 'check.py on the CSV of each pair:\n' + j.stdout + j.stderr);
  const sums = j.stdout.trim().split('\n');
  eq(sums.length, Object.keys(EXP).length, 'check.py judged each pair');
  ok(sums.every((l) => /missing 0, extra 0$/.test(l)), 'check.py: ' + sums.join(' | '));
  lines.push('check.py (its own reader, formula mover and comparison) agrees on every cell line of the ' + sums.length + ' CSV files');
  // and it is not blind: a CSV with one line taken out, one kind changed, one place moved each fails
  const src = fs.readFileSync(path.join(csvDir, 'p03-rows.csv'), 'utf8').split('\r\n');
  const broken = [['a line taken out', src.filter((l, k) => k !== src.findIndex((x) => x.includes('Value changed')))], ['a kind changed', src.map((l) => l.replace('List,Value changed,B9', 'List,Value and formula changed,B9'))], ['a place moved', src.map((l) => l.replace(',B9,B11,', ',B9,B12,'))]];
  for (const [what, ls] of broken) {
    const d = path.join(tmp, 'csv-broken'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d);
    for (const f of fs.readdirSync(csvDir)) fs.copyFileSync(path.join(csvDir, f), path.join(d, f));
    fs.writeFileSync(path.join(d, 'p03-rows.csv'), ls.join('\r\n'));
    const b = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, d], { encoding: 'utf8', timeout: 600000 });
    eq(b.status, 1, `check.py misses ${what}: ` + b.stdout);
  }
}

// ---------- the saved files ----------
{
  const { r } = await compareFiles(D('p05-sheets-old.xlsx'), D('p05-sheets-new.xlsx'));
  const info = {};
  const blob = await W.xlsxBlob(r, { old: 'p05-sheets-old.xlsx', new: 'p05-sheets-new.xlsx' }, { fflate, info });
  const back = await E.readBook(new Uint8Array(await blob.arrayBuffer()));
  ok(!back.error, 'the saved .xlsx read back: ' + JSON.stringify(back.error));
  eq(back.sheets.map((s) => s.name), ['Summary', 'Old', 'New', 'q1', 'Quarter 2', 'Hidden', 'Not compared'], 'the sheets of the saved .xlsx');
  const listRows = back.sheets.slice(1, -1).reduce((a, s) => a + s.rows.size - 1, 0);
  eq(listRows, r.list.length, 'the saved .xlsx holds each difference once');
  const head = back.sheets[1].rows.get(0).map((c) => c.v);
  eq(head, W.HEAD, 'the header row');
  ok([...back.sheets[1].rows.values()].every((cells) => cells.every((c) => !c || (c.t === 's' && c.f === undefined))), 'every saved cell is text, never a formula');
  const sum = [...back.sheets[0].rows.values()].map((c) => c[0] && c[0].v).filter(Boolean);
  ok(sum[0] === 'Older file: p05-sheets-old.xlsx' && sum.includes('“Old”: not in the newer file (it had 9 cells).'), 'the Summary sheet: ' + sum.slice(0, 5).join(' | '));
  // p03 (formulas in the list): as CSV with and without the byte order mark, the cells a spreadsheet may take as formulas counted
  const p3 = await compareFiles(D('p03-rows-old.xlsx'), D('p03-rows-new.xlsx'));
  const withBom = await W.csvBlob(p3.r.list, { bom: true }), without = await W.csvBlob(p3.r.list, { bom: false });
  const tb = new Uint8Array(await withBom.blob.arrayBuffer()), tn = new Uint8Array(await without.blob.arrayBuffer());
  eq([...tb.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV: the byte order mark');
  eq(tb.length - 3, tn.length, 'CSV: the same bytes without it');
  const text = new TextDecoder().decode(tn);
  eq(text.split('\r\n').length - 2, p3.r.list.length, 'CSV: one line per difference after the header');
  eq(withBom.formulas, text.split(/[,\r\n]/).filter((c) => /^[=+\-@]/.test(c.replace(/^"/, ''))).length, 'CSV: the cells that start with = + - @ counted');
  // over the sheets kept as their own sheets: the rest on one More differences sheet
  const many = { ...p3.r, list: Array.from({ length: W.SHEETS + 3 }, (_, k) => ({ k: 'value', sheet: 'S' + k, or: 0, oc: 0, nr: 0, nc: 0, ov: '1', nv: '2', of: '', nf: '' })) };
  const bm = await E.readBook(new Uint8Array(await (await W.xlsxBlob(many, { old: 'a', new: 'b' }, { fflate })).arrayBuffer()));
  eq([bm.sheets.length, bm.sheets.at(-2).name, bm.sheets.at(-2).rows.size - 1], [W.SHEETS + 3, 'More differences', 3], 'more sheets with differences than kept: the rest on one sheet');
  // a value longer than a cell holds: cut in the .xlsx, counted
  const long = { ...p3.r, list: [{ k: 'value', sheet: 'S', or: 0, oc: 0, nr: 0, nc: 0, ov: 'a'.repeat(40000), nv: 'b', of: '', nf: '' }] };
  const li = {}; await W.xlsxBlob(long, { old: 'a', new: 'b' }, { fflate, info: li });
  eq(li.cut, 1, 'a value over 32,767 characters cut and counted');
  lines.push('the saved .xlsx read back (its sheets, each difference once, text cells only, the Summary), the CSV with and without its mark, the More differences sheet, a value cut and counted');
}

// ---------- refused files, in words ----------
{
  for (const [f, code] of Object.entries(REFUSED)) {
    const r = await E.readBook(bytes(D(f)));
    eq(r.error && r.error.code, code, `${f}: refused as ${code}`);
    const said = page.why(f, r.error);
    filled(said, f);
    ok(said.startsWith(f) || said.includes(f), `${f}: the sentence names the file: ${said}`);
  }
  const s = (f, e) => page.why(f, e);
  eq(s('a.xlsb', { code: 'unsupported', detail: 'xlsb' }), 'a.xlsb is an Excel binary workbook (.xlsb). Save it as .xlsx in Excel, then choose the copy.', '.xlsb');
  eq(s('a.xlsx', { code: 'encrypted' }), 'a.xlsx is protected with a password to open. This page does not open protected workbooks: open it with its password, save a copy without one, and choose that copy.', 'a password');
  eq(s('a.xlsx', { code: 'too-big', what: 'cells', limit: 1000000 }), 'a.xlsx holds more than 1,000,000 cells with a value or formula, more than this page keeps from one workbook.', 'cells');
  eq(s('a.xlsx', { code: 'too-big', detail: 'xl/worksheets/sheet1.xml expands to 3000000000 bytes (limit 2147483648)' }), 'a.xlsx has a part that unpacks to more than 2,048 MiB, more than this page reads in one part.', 'a part');
  for (const code of ['memory', 'time', 'crashed', 'engine', 'unreadable', 'damaged', 'not-a-spreadsheet', 'empty']) filled(s('a.xlsx', { code }), code);
  lines.push(`${Object.keys(REFUSED).length} refused files, each with its code and a sentence that names it`);
}

// ---------- the sentences of matching and reading ----------
{
  const base = { old: 'S', new: 'S', status: 'changed', counts: {} };
  const said = (x) => W.howLine({ ...base, ...x });
  eq(said({ fell: 'rows' }).length, 1, 'fell back: one sentence');
  ok(/compared by position \(row 5 with row 5\)/.test(said({ fell: 'rows' })[0]) && said({ fell: 'rows' })[0].includes('40,000,000'), 'fell back: by position, the limit said: ' + said({ fell: 'rows' })[0]);
  ok(/columns would take more/.test(said({ fell: 'cols' })[0]), 'fell back on columns');
  for (const x of [{ rough: true }, { keyMissing: true }, { dupKeys: 2 }, { moved: 3 }, { counts: { shownOnly: 2 } }]) { const t = said(x); eq(t.length, 1, JSON.stringify(x)); filled(t[0], JSON.stringify(x)); }
  ok(said({ dupKeys: 1 })[0].includes('1 key value appears more than once') && said({ moved: 1 })[0].includes('1 row is in another place'), 'one of each said in the singular');
  const notes = E.newNotes();
  for (const k of Object.keys(notes)) { const one = { ...E.newNotes(), [k]: 2 }; const t = W.readLines(one, 'f.xlsx'); eq(t.length, 1, `note ${k}: one sentence`); filled(t[0], `note ${k}`); ok(t[0].includes('2 '), `note ${k}: the count: ${t[0]}`); }
  eq(W.readLines(E.newNotes(), 'f.xlsx'), [], 'no note, no sentence');
  const other = E.newOther();
  for (const k of Object.keys(other)) ok(W.OTHER.some(([x, , of]) => x === k && of({ [k]: 7 }) === 7), `what is not compared: ${k} has words, read from its own count`);
  eq(W.otherRows({ ...E.newOther(), merges: 1 }, { ...E.newOther(), merges: 2, charts: 1 }), [['Merged ranges', 1, 2], ['Charts', 0, 1]], 'the counts of what is not compared, both files');
  // p07 (by key): the second K02 and the rows in another order said
  const k = await compareFiles(D('p07-keys-old.xlsx'), D('p07-keys-new.xlsx'), { rows: 'key', key: 0 });
  const s7 = k.r.sheets[0];
  eq([s7.dupKeys, s7.moved > 0], [1, true], 'p07: one key twice, rows moved');
  // a key column the older sheet does not have: by position, said
  const km = await compareFiles(D('p04-columns-old.xlsx'), D('p04-columns-new.xlsx'), { rows: 'key', key: 1 });
  ok(km.r.sheets[0].keyMissing && W.howLine(km.r.sheets[0]).some((t) => /no matching column in the older file, so rows were compared by position/.test(t)), 'a key column only in the newer file: said');
  lines.push('the sentences of falling back, a key, rows moved, every note of reading and what is not compared');
}

// ---------- limits ----------
{
  const L = (x) => ({ ...E.LIMITS, ...x });
  // lining up past its steps: by position, said, and the cells compared by position
  const a = await E.readBook(bytes(D('p03-rows-old.xlsx')), {}), b = await E.readBook(bytes(D('p03-rows-new.xlsx')), {});
  const r = E.compareBooks(a, b, { limits: L({ align: 10 }) });
  ok(['rows', 'cols'].includes(r.sheets[0].fell), 'steps of lining up set low: compared by position (' + r.sheets[0].fell + ')');
  const pos = E.compareBooks(a, b, { rows: 'position' });
  eq(r.list.map(tuple), pos.list.map(tuple), 'fallen back: the same differences as by position');
  // the list past its length: counted, the sentence says how many more
  const over = E.compareBooks(a, b, { limits: L({ list: 2 }) });
  eq([over.list.length, over.over], [2, pos.list.length > 0 ? E.compareBooks(a, b, {}).list.length - 2 : 0], 'the list set low: the rest counted');
  const t = W.summaryRows({ ...over }, { old: 'a', new: 'b' }).map((x) => x[0]).join('\n');
  ok(t.includes(`the first 2 are in this file; ${over.over} more were counted`), 'the list set low: said in the Summary');
  // cells and characters set low: refused with the limit
  { // the cells kept: a workbook of exactly that many is read, one fewer refuses it
    const whole = await E.readBook(bytes(D('p03-rows-old.xlsx')));
    ok(!(await E.readBook(bytes(D('p03-rows-old.xlsx')), { limits: L({ cells: whole.cells }) })).error, 'cells: as many as kept: read');
    eq((await E.readBook(bytes(D('p03-rows-old.xlsx')), { limits: L({ cells: whole.cells - 1 }) })).error?.what, 'cells', 'cells: one more than kept: refused');
  }
  { // steps of lining up: a limit that lets the columns through and not the rows falls back for the rows, and says so
    let fellRows = null;
    for (let s = 20; s <= 20000 && !fellRows; s = Math.ceil(s * 1.25)) { const x = E.compareBooks(a, b, { limits: L({ align: s }) }); if (x.sheets[0].fell === 'rows') fellRows = x; }
    ok(fellRows, 'a limit of steps where the columns are lined up and the rows are not');
    ok(W.howLine(fellRows.sheets[0]).some((t) => /lining up its rows would take more than/.test(t)), 'rows fallen back: said');
    eq(fellRows.list.map(tuple), pos.list.map(tuple), 'rows fallen back: the same differences as by position');
  }
  const c = await E.readBook(bytes(D('p03-rows-old.xlsx')), { limits: L({ cells: 10 }) });
  eq([c.error && c.error.code, c.error && c.error.limit], ['too-big', 10], 'cells set low');
  ok(page.why('a.xlsx', c.error).includes('more than 10 cells'), 'cells: the sentence holds the limit');
  const ch = await E.readBook(bytes(D('p03-rows-old.xlsx')), { limits: L({ chars: 20 }) });
  eq([ch.error && ch.error.code, ch.error && ch.error.what], ['too-big', 'chars'], 'characters set low');
  ok(page.why('a.xlsx', ch.error).includes('more than 20 characters'), 'characters: the sentence holds the limit');
  const f = await E.readBook(bytes(D('p02-formulas-old.xlsx')), { limits: L({ formula: 5 }) });
  ok(f.notes.formulaCut > 0 && W.readLines(f.notes, 'a').some((x) => x.includes(`${f.notes.formulaCut} formulas are longer than`)), 'formulas set low: counted and said (the page says its own limit, 8,192)');
  const big = await E.readBook({ size: E.LIMITS.bytes + 1, slice() { throw new Error('read'); } });
  eq(big.error && big.error.what, 'bytes', 'a file over the bytes read: refused before reading');
  ok(page.why('a.xlsx', big.error).includes('2,000 MB'), 'bytes: the limit in the sentence');
  lines.push('limits: steps of lining up (by position, said), the list (counted), cells, characters, formula length, file size');
}

// ---------- .xls ----------
if (fs.existsSync(XLS_DIR)) {
  const XB = await import(path.join(ROOT, 'src/sheet-read/xls-book.js'));
  const { xlsxOf, prepare } = await import(path.join(ROOT, 'src/xls-xlsx-write.js'));
  let files = 0, cells = 0;
  for (const f of fs.readdirSync(XLS_DIR).filter((x) => x.endsWith('.xls')).sort()) {
    const raw = bytes(path.join(XLS_DIR, f));
    const book = await XB.readBook(raw); prepare(book);
    const copy = new Uint8Array(await (await xlsxOf(book, { fflate })).blob.arrayBuffer());
    const A = await E.readBook(raw), B = await E.readBook(copy);
    eq([A.format, B.format], ['xls', 'xlsx'], `${f}: read as .xls and its copy as .xlsx`);
    const r = E.compareBooks(A, B, {});
    // (x08: one formula the .xls reader does not give as text: not compared, said)
    const want = f === 'x08-cr.xls' ? [['CR', 'unsure', 'B2', 'B2']] : [];
    eq(r.list.map(tuple), want, `${f}: against its .xlsx copy`);
    files++; cells += A.cells;
    if (f === 'x04-formulas.xls') {
      // the copy with one number changed in its first sheet: exactly that cell
      const parts = fflate.unzipSync(copy), name = 'xl/worksheets/sheet1.xml';
      const xml = new TextDecoder().decode(parts[name]);
      const m = /<c r="([A-Z]+\d+)"(?: s="\d+")?><v>([\d.]+)<\/v><\/c>/.exec(xml);
      ok(m, 'x04: a number cell in the copy');
      parts[name] = new TextEncoder().encode(xml.replace(m[0], m[0].replace(`<v>${m[2]}</v>`, `<v>${Number(m[2]) + 1}</v>`)));
      const changed = await E.readBook(fflate.zipSync(parts));
      const d = E.compareBooks(A, changed, {});
      eq(d.list.map((e) => [e.k, E.cellName(e.nr, e.nc)]), [['value', m[1]]], 'x04: one number changed in the copy, one difference');
    }
  }
  lines.push(`.xls: ${files} workbooks (${cells} cells) against their .xlsx copies: no difference but one formula not read as text; one number changed: found`);
} else lines.push('.xls: the workbooks of improve/data/2026-12-02-xls-xlsx are not here; not compared');

// ---------- .xls: links to other workbooks and to other programs ----------
{ // both are kept as external links in an .xlsx, so both are counted in the row of links to other files
  const { makeXls, makeCfb, rec, u16, bytes: join } = await import(path.join(ROOT, '../engines/sheet-read/tests/lib/xls-write.mjs'));
  const sup = (path_) => rec(0x01ae, join(u16(1), u16(path_.length), new Uint8Array([0]), Uint8Array.from([...path_].map((c) => c.charCodeAt(0)))));
  const file = (...extra) => makeCfb([{ path: 'Workbook', data: makeXls({ xfs: [0], globalsExtra: [rec(0x01ae, join(u16(1), u16(0x0401))), ...extra], sheets: [{ name: 'S', cells: [{ r: 0, c: 0, kind: 'number', v: 1 }] }] }) }]);
  const none = await E.readBook(file()), both = await E.readBook(file(sup('\u0001Other.xls'), sup('app\u0003topic'), sup('app\u0003other')));
  eq([none.other.externalLinks, both.other.externalLinks], [0, 3], 'an .xls with a link to a workbook and two to another program: three links');
  const r = E.compareBooks(none, both, {});
  eq(W.otherRows(r.other.old, r.other.new).filter((x) => x[1] !== x[2]).map((x) => x.slice(1)), [[0, 3]], 'and a row of what is not compared says so');
}

// ---------- progress ----------
{
  const seen = [];
  await E.readBook(bytes(D('p03-rows-new.xlsx')), { onProgress: (p) => seen.push(p) });
  ok(seen.length > 0 && seen.every((p, k) => p.what === 'read' && p.done <= p.total && (k === 0 || p.done >= seen[k - 1].done || p.sheet > seen[k - 1].sheet)), 'reading: counts go up');
  eq(seen.at(-1).done, seen.at(-1).total, 'reading: the last count is the total');
  const steps = [];
  E.compareBooks(await E.readBook(bytes(D('p05-sheets-old.xlsx'))), await E.readBook(bytes(D('p05-sheets-new.xlsx'))), { onProgress: (p) => steps.push(p.sheet + '/' + p.sheets) });
  eq(steps, ['1/4', '2/4', '3/4', '4/4'], 'comparing: one step per pair of sheets');
}

// ---------- formulas: references moved and sheet names quoted as Excel quotes them ----------
{
  eq([E.normF("q1!B2+'Sheet1'!A1+'My sheet'!C3"), E.normF("'q1'!B2+Sheet1!A1+'My sheet'!C3")], ["'q1'!B2+Sheet1!A1+'My sheet'!C3", "'q1'!B2+Sheet1!A1+'My sheet'!C3"], 'a sheet name quoted one way: q1 (a name like a cell) and names with spaces in quotes, others not');
  eq(E.shiftFormula('A2*B2+$C$1+SUM(A2:A10)', 1, 0), 'A3*B3+$C$1+SUM(A3:A11)', 'a shared formula moved down a row');
  eq(E.formulaShown('_xlfn.CONCAT(A1,"x")'), '=CONCAT(A1,"x")', 'the _xlfn. prefix taken out, as Excel shows the formula');
}

// ---------- the heavy pair and the inputs over the limits ----------
if (!QUICK) {
  const H = (f) => path.join(DEV, 'heavy', f);
  const HX = JSON.parse(fs.readFileSync(H('expected.json'), 'utf8'))['h-big'];
  const { r } = await compareFiles(H('h-big-old.xlsx'), H('h-big-new.xlsx'));
  eq({ rowAdded: r.counts.rowAdded, value: r.counts.value }, HX.counts, 'the heavy pair: rows put in and cells changed');
  eq(r.list.length, HX.counts.rowAdded + HX.counts.value, 'the heavy pair: nothing else');
  const hd = path.join(tmp, 'heavy-csv'); fs.mkdirSync(hd);
  fs.writeFileSync(path.join(hd, 'h-big.csv'), Buffer.from(await (await W.csvBlob(r.list)).blob.arrayBuffer()));
  fs.writeFileSync(path.join(DEV, 'heavy', 'expected.json'), JSON.stringify({ 'h-big': HX }));
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), path.join(DEV, 'heavy'), hd], { encoding: 'utf8', timeout: 600000 });
  eq(j.status, 0, 'check.py on the heavy pair: ' + j.stdout + j.stderr);
  const bomb = await E.readBook(bytes(H('h-bomb.xlsx')));
  ok(bomb.error && page.why('h-bomb.xlsx', bomb.error).includes('2,048 MiB'), 'a sheet that says it unpacks to 3,000,000,000 bytes: refused with the limit');
  const many = await E.readBook(bytes(H('h-cells-1000001.xlsx')));
  ok(many.error && page.why('h-cells-1000001.xlsx', many.error).includes('1,000,000 cells'), '1,000,001 cells: refused with the limit');
  lines.push(`the heavy pair (60,000 rows against 63,000): ${HX.counts.rowAdded} rows put in and ${HX.counts.value} cells changed, nothing else, check.py agrees; the inputs over the limits refused with them`);

  // ---------- time against the input ----------
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const P = 'http://schemas.openxmlformats.org/package/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8"?>';
  const sheetBook = (rows) => zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${X}<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>${rows.map((t, r) => `<row r="${r + 1}">${t.map((v, c) => `<c r="${E.colName(c)}${r + 1}"${typeof v === 'string' ? ` t="inlineStr"><is><t>${v}</t></is>` : `><v>${v}</v>`}</c>`).join('')}</row>`).join('')}</sheetData></worksheet>` },
  ]);
  const rowsOf = (k, seed) => { let s = seed; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; return Array.from({ length: k }, (_, i) => [`id${i}`, Math.floor(rnd() * 1e6), i % 97, `n${i % 13}`]); };
  const pairOf = async (k, change) => { const a = rowsOf(k, 7), b = change(a.map((x) => [...x])); return [await E.readBook(sheetBook(a)), await E.readBook(sheetBook(b))]; };
  const inserted = (rows) => { const out = []; rows.forEach((x, i) => { if (i % 20 === 3) out.push([`new${i}`, i, i, 'x']); if (i % 20 === 11) x[1] = -1; out.push(x); }); return out; };
  const shuffled = (rows) => { let s = 3; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; } return rows; };
  // (linear() takes make(k) giving the function to time at once: the workbooks are read before)
  const SIZES = [20000, 40000], made = {};
  for (const k of SIZES) {
    made[k] = { ins: await pairOf(k, inserted), shuf: await pairOf(k, shuffled), book: sheetBook(rowsOf(k, 5)) };
    const [a, b] = made[k].ins; made[k].result = E.compareBooks(a, b, {});
  }
  await linear(ok, { name: 'rows put in and changed, lined up', make: (k) => { const [a, b] = made[k].ins; return () => { const r = E.compareBooks(a, b, {}); if (r.counts.rowAdded !== k / 20) throw new Error(JSON.stringify(r.counts)); }; }, sizes: SIZES, ratio: 3.2, cap: 120000 });
  await linear(ok, { name: 'rows shuffled (no run in common), lined up', make: (k) => { const [a, b] = made[k].shuf; return () => E.compareBooks(a, b, {}); }, sizes: SIZES, ratio: 3.2, cap: 120000 });
  await linear(ok, { name: 'rows shuffled, by a key column', make: (k) => { const [a, b] = made[k].shuf; return () => { const r = E.compareBooks(a, b, { rows: 'key', key: 0 }); if (r.list.length !== 0) throw new Error('differences ' + r.list.length); }; }, sizes: SIZES, ratio: 3.2, cap: 120000 });
  await linear(ok, { name: 'a sheet read', make: (k) => { const b = made[k].book; return async () => { const x = await E.readBook(b); if (x.cells !== k * 4) throw new Error('cells ' + x.cells); }; }, sizes: SIZES, ratio: 3.2, cap: 120000 });
  await linear(ok, { name: 'the list saved as .xlsx', make: (k) => { const r = made[k].result; return () => W.xlsxBlob(r, { old: 'a', new: 'b' }, { fflate }); }, sizes: SIZES, ratio: 3.2, cap: 120000 });
  lines.push('time in step with the rows (lined up, shuffled, by key), a sheet read and the list saved (twice the size: under 3.2 times the processor time)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`tests/xlsx-compare.mjs: ${n} checks`);
