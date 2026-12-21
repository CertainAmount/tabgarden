// Excel to Markdown in Node: every made-up workbook and clipboard text (research/excel-to-markdown/make_samples.py)
// read and written through src/xlsx-markdown.js with the default choices and the choices that change the table; each
// Markdown read again and judged by research/excel-to-markdown/check.py (a GFM table reader and a workbook reader in
// Python, nothing shared with the page) against the workbook and the answers make_samples.py wrote down. Then: the
// counts of each sample (written here from the samples, not from a run), the refusals and the page's sentences for
// them and for every count, the pieces of src/md-table.js (escapes, link destinations, marks, the clipboard readers),
// each limit with one input over it, the file names, and the time against the input (tests/timing.mjs, twice the size).
// XM_ROOT=<folder with src/>: the engine and page from there (research/excel-to-markdown/mutate.mjs: planted bugs);
// XM_QUICK=1: without the timing and the heavy inputs.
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

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.XM_ROOT ? path.resolve(process.env.XM_ROOT) : ROOT;
const QUICK = !!process.env.XM_QUICK;
const ID = 'excel-to-markdown';
const RES = path.join(ROOT, 'research/excel-to-markdown');
const E = await import(path.join(SRC, 'src/xlsx-markdown.js'));
const MT = await import(path.join(SRC, 'src/md-table.js'));
const SL = await import(path.join(ROOT, 'src/sheet-read/xlsx.js'));
const ZL = await import(path.join(ROOT, 'src/sheet-read/zip.js'));
const XL = await import(path.join(ROOT, 'src/sheet-read/xml.js'));
const LIM = await import(path.join(ROOT, 'src/sheet-limits.js'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-xm-'));
const DEV = path.join(tmp, 'samples');
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, ...(QUICK ? [] : ['--heavy'])], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const PASTE = JSON.parse(fs.readFileSync(path.join(DEV, 'paste.json'), 'utf8'));
const D = (f) => path.join(DEV, f);
const fileOf = (f) => new File([fs.readFileSync(D(f))], path.basename(f));
// the page's own functions for its sentences (src/tools/excel-to-markdown.js, cut out and run with the tool's strings)
const PAGE_NAMES = ['MB', 'QUIET', 'KIND', 'mib', 'limitWords', 'refusal', 'linkFor', 'plural', 'where', 'notesOf', 'lostLine'];
const PAGE_SCOPE = { LIMITS: E.LIMITS, SHEET_LIMITS: SL.LIMITS, ZIP_LIMITS: ZL.ZIP_LIMITS, XML_LIMITS: XL.XML_LIMITS, sheetLimit: LIM.sheetLimit, overLimit: LIM.overLimit };
// (XM_ROOT: the page's functions cut out of that folder's copy the same way, for a planted bug in the page)
const page = process.env.XM_ROOT ? await pageFrom(path.join(SRC, 'src/tools/excel-to-markdown.js')) : await pageCode(ID, PAGE_NAMES, PAGE_SCOPE);
async function pageFrom(file) {
  const { definitionOf } = await import('./source-cut.mjs');
  const text = fs.readFileSync(file, 'utf8'), common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8');
  const { TOOLS, UI } = await import(path.join(ROOT, 'tools.mjs'));
  const T = { ...UI.en, ...TOOLS.find((t) => t.id === ID).strings.en };
  const names = ['num', ...PAGE_NAMES];
  const body = [definitionOf(common, 'fmt'), definitionOf(common, 'humanSize'), ...names.map((x) => definitionOf(text, x))].map((d) => d.replace(/^export /, '')).join('\n');
  const all = { T, ...PAGE_SCOPE };
  return new Function(...Object.keys(all), `${body}\nreturn { ${names.join(', ')} };`)(...Object.values(all));
}
const filled = (t, what) => ok(!/\{\w+\}|undefined|NaN|\[object|null|“”/.test(t), `${what}: an empty fill: ${t}`);
const nonzero = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v));

// ---------- the counts of each sample, from the samples (make_samples.py) ----------
// per sheet: [what render counts (choices as said), what reading counts]
const COUNTS = {
  'e01-characters.xlsx': { Text: [{ rows: 31, cols: 2, spaces: 1, headerBold: 2 }, { cells: 64 }] },
  'e02-values.xlsx': { Values: [{ rows: 19, cols: 2, approx: 1, errors: 1, formulasIn: 2 }, { cells: 39, formulas: 2, noValue: 1 }] },
  'e03-merges.xlsx': { Merged: [{ rows: 6, cols: 4, merges: 4, mergedLeft: 1, emptyRows: 1 }, { cells: 20 }] },
  'e04-hidden.xlsx': { Hidden: [{ rows: 6, cols: 5, hiddenRows: 2, hiddenCols: 1, emptyRows: 1, emptyCols: 1 }, { cells: 26, widths: 1 }] },
  'e05-links.xlsx': {
    Links: [{ rows: 21, cols: 2, merges: 1, links: 16, linksInside: 1, linksOther: 2, linksComputed: 1, linksNoText: 1, linksEmpty: 1, styled: 1, formulasIn: 4 }, { cells: 43, formulas: 4 }],
    'Other sheet': [{ rows: 1, cols: 2, links: 1 }, { cells: 4 }],
  },
  'e06-styles.xlsx': { Styles: [{ rows: 8, cols: 3, spaces: 1, styled: 13, styleDropped: 1, headerBold: 3, fills: 1, borders: 1, fonts: 2 }, { cells: 27 }] },
  'e07-sheets.xlsx': {
    First: [{ rows: 1, cols: 2 }, { cells: 4, pictures: 2, charts: 1, comments: 3 }], 'One row': [{ cols: 3 }, { cells: 3 }], 'One column': [{ rows: 2, cols: 1 }, { cells: 3 }],
    Empty: [{}, {}], 'Hidden sheet': [{ rows: 1, cols: 1 }, { cells: 2 }], 'Odd # name | *x*': [{ rows: 1, cols: 2 }, { cells: 2 }],
  },
  'e08-same-cells.xlsx': { S1: [{ rows: 1, cols: 1, links: 1 }, { cells: 2 }], S2: [{ rows: 1, cols: 1, links: 1 }, { cells: 2 }], 'No refs': [{ rows: 1, cols: 4 }, { cells: 6 }] },
  'e09-many.xlsx': { Many: [{ rows: 150, cols: 35 }, { cells: 5285 }] },
};
// the choices that change a table, per sample (each judged by check.py too)
const VARIANTS = {
  'e01-characters.xlsx': [{ sheet: 0, form: 'compact' }, { sheet: 0, styles: 'off', links: 'off' }, { sheet: 0, header: 'blank' }],
  'e02-values.xlsx': [{ sheet: 0, values: 'stored' }],
  'e03-merges.xlsx': [{ sheet: 0, merged: 'repeat' }],
  'e04-hidden.xlsx': [{ sheet: 0, hidden: 'leave' }, { sheet: 0, range: 'A1:C4' }],
  'e05-links.xlsx': [{ sheet: 0, links: 'off' }, { sheet: 1 }],
  'e06-styles.xlsx': [{ sheet: 0, styles: 'off' }, { sheet: 0, header: 'letters' }],
  'e09-many.xlsx': [{ sheet: 0 }],
};

// ---------- every sample, judged by check.py ----------
const books = {};
{
  const out = path.join(tmp, 'out'); fs.mkdirSync(out);
  const runs = [];
  const made = Object.keys(EXP);
  let refused = 0;
  for (const f of made) {
    const e = EXP[f];
    const book = await E.readBook(fileOf(f));
    if (e.refuse) { eq(book.error && book.error.code, e.refuse, `${f}: refused as ${e.refuse}: ${JSON.stringify(book.error)}`); refused++; continue; }
    ok(!book.error, `${f}: read: ${JSON.stringify(book.error)}`);
    books[f] = book;
    const want = COUNTS[f];
    ok(want, `${f}: counts written down`);
    eq(book.sheets.map((s) => s.name), Object.keys(want), `${f}: the sheets in order`);
    for (const s of book.sheets) eq(nonzero(s.counts), want[s.name][1], `${f} ${s.name}: what reading counted`);
    for (const options of [{ sheet: 'all' }, ...(VARIANTS[f] || [])]) {
      const r = E.render(book, options);
      ok(!r.error, `${f} ${JSON.stringify(options)}: ${JSON.stringify(r.error)}`);
      if (options.sheet === 'all') {
        eq(r.tables.map((t) => t.name), book.sheets.map((s) => s.name), `${f}: a table entry for each sheet`);
        for (const t of r.tables) eq(nonzero(t.counts), want[t.name][0], `${f} ${t.name}: what writing counted`);
        eq(r.chars, r.text.length, `${f}: chars is the length`);
      }
      const name = `${f}.${runs.length}.md`;
      fs.writeFileSync(path.join(out, name), r.text);
      const counts = r.tables.reduce((a, t) => { for (const [k, v] of Object.entries(t.counts)) a[k] = (a[k] || 0) + v; return a; }, {});
      runs.push({ name: `${f} ${JSON.stringify(options)}`, sample: f, options, md: path.join(out, name), counts });
    }
  }
  for (const [k, p] of Object.entries(PASTE)) {
    const book = E.readPaste({ text: p.text, html: p.html });
    ok(!book.error, `${k}: read`);
    books['paste:' + k] = book;
    const r = E.render(book, {});
    const name = `${k}.md`;
    fs.writeFileSync(path.join(out, name), r.text);
    runs.push({ name: `paste ${k}`, sample: 'paste:' + k, options: {}, md: path.join(out, name), counts: nonzero(r.tables[0].counts) });
  }
  // paste counts, from the clipboard texts
  const pc = (k) => nonzero(E.render(books['paste:' + k], {}).tables[0].counts);
  eq(pc('p01-tabs'), { rows: 3, cols: 3 }, 'p01: counts');
  eq(pc('p02-html'), { rows: 4, cols: 3, merges: 2, links: 1, styled: 3, headerBold: 3 }, 'p02: counts');
  eq(pc('p03-plain'), { rows: 2, cols: 1 }, 'p03: counts');
  eq([books['paste:p01-tabs'].from, books['paste:p02-html'].from, books['paste:p03-plain'].noTabs, books['paste:p01-tabs'].noTabs], ['text', 'html', true, false], 'paste: read from text or HTML, no tabs said');
  fs.writeFileSync(path.join(out, 'runs.json'), JSON.stringify(runs));
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), DEV, path.join(out, 'runs.json')], { encoding: 'utf8', timeout: 600000 });
  eq(j.status, 0, 'check.py on every run:\n' + j.stdout.slice(0, 6000) + j.stderr);
  const rep = JSON.parse(j.stdout);
  eq([rep.runs, rep.problems], [runs.length, 0], 'check.py judged every run with no problem');
  eq(rep.selftest.problems, [], 'check.py against the spec examples');
  // the one cell whose marks the page could not place (e06 (paren)x), the same in check.py
  eq(rep.report.flatMap((r) => r.dropped), ['Styles!C5', 'Styles!C5'], 'check.py: marks left out only at Styles!C5 (bold "(paren)" before "x"), in the two runs that keep marks');
  lines.push(`${made.length} made-up workbooks (${refused} refused) and ${Object.keys(PASTE).length} clipboard texts: ${runs.length} Markdown outputs judged by check.py (GFM table reader checked against ${rep.selftest.tables + rep.selftest.inline + rep.selftest.autolinks} examples of the spec (${rep.selftest.autolinks} of them autolinks); text, marks and link of ${rep.cells} cells, alignment, headings, columns lined up): 0 problems`);
}

// ---------- what the table holds, cell by cell where the samples aim ----------
{
  const one = (f, o = {}) => E.render(books[f], { sheet: 0, ...o });
  const t1 = one('e01-characters.xlsx').text;
  for (const want of ['| pipe             | a \\| b \\|\\| c ', 'http\\://x.example/\\~user/', 'https\\://x.example/?q=\\$1', 'www\\.x.example/a\\*b', 'a:b http\\://x.example/a_b\\_ www\\.x.example/\\*z\\*', '(see https\\://x.example/a\\_(b))', 'HTTP\\://X.example/\\~a WWW\\.x.example/\\~b', 'me\\_\\\x40x.example', 'a\\~b\\\x40x.example', 'mailto\\:a\\\x40b.example', 'C:\\\\temp\\\\new\\\\', 'use \\`code\\` here', 'line\\<br>not a tag', 'first<br>second<br>third', '\\_x\\_ snake_case \\_\\_init\\_\\_ a\\_', 'AT\\&T \\&amp; \\&copy; \\&#169; & done', 'from \\$5 to \\$10', '| 한글 표 テスト 😀 x ', 'a\\|b\\\\\\|c\\`d\\*e_f\\[g\\]h\\<i>\\&j\\$k\\~l'])
    ok(t1.includes(want), `e01 holds ${want}`);
  ok(!/\r/.test(t1) && t1.endsWith('|\n'), 'e01: no carriage return; ends with the table and one line end');
  eq(one('e01-characters.xlsx', { form: 'compact' }).text.split('\n').slice(0, 3), ['| What | Value |', '| :--- | :--- |', '| pipe | a \\| b \\|\\| c |'], 'e01 compact: the first lines (text: left)');
  const cellsOf = (l) => l.slice(1, -1).split(' | ').map((x) => x.trim());
  const t3 = one('e03-merges.xlsx', { merged: 'repeat' }).text.split('\n').map(cellsOf);
  eq(t3.slice(2), [['North', '10', '11', '12'], ['North', '20', '21', '22'], ['South', 'closed all year', 'closed all year', 'closed all year'], ['East', 'block', 'block', '5'], ['West', 'block', 'block', '6'], ['Notes', 'Notes', 'Notes', 'Notes'], ['']], 'e03 repeat: down, across, a square (its own value under it left out), a row across the table');
  eq(nonzero(one('e03-merges.xlsx', { merged: 'repeat' }).tables[0].counts), { rows: 6, cols: 4, merges: 4, mergedLeft: 1, filled: 9, emptyRows: 1 }, 'e03 repeat: counts (1 + 2 + 3 + 3 cells filled)');
  const t4 = one('e04-hidden.xlsx', { hidden: 'leave' });
  eq(nonzero(t4.tables[0].counts), { rows: 4, cols: 4, hiddenRowsOut: 2, hiddenColsOut: 1, emptyRows: 1, emptyCols: 1 }, 'e04 leave: counts');
  ok(!t4.text.includes('B (hidden)') && !t4.text.includes('| 20 ') && !t4.text.includes('| 40 '), 'e04 leave: the hidden column and rows are not there');
  const r4 = one('e04-hidden.xlsx', { range: 'A1:C4' });
  eq([r4.tables[0].from, r4.tables[0].to], ['A1', 'C4'], 'e04 A1:C4: from and to');
  eq(one('e04-hidden.xlsx', { range: 'A1:' }).error, { code: 'bad-range', range: 'A1:' }, 'a range that is not one');
  eq(['B2:F40', 'C5', 'A:D', '3:10', 'b2:f40', ' B2 : F40 ', 'B2:A1', 'Q', '0:5', 'A0', 'XFE1', 'A1:B', 'A1048577', '1:1048577'].map((x) => { const r = E.parseRange(x); return r && [r.r1, r.c1, r.r2, r.c2]; }), [[1, 1, 39, 5], [4, 2, 4, 2], [null, 0, null, 3], [2, null, 9, null], [1, 1, 39, 5], [1, 1, 39, 5], [0, 0, 1, 1], null, null, null, null, null, null, null], 'parseRange: forms, case and spaces, corners either way; not a range');
  const t5 = one('e05-links.xlsx').text;
  for (const want of ['[Wiki page](https://example.com/wiki/Thing_\\(x\\))', '[Spaced](<https://example.com/a b>)', '[Piped](https://example.com/?q=a\\|b)', '[Angle](<https://example.com/\\<x\\>>)', '[Amp](https://example.com/?a=1&amp;copy=2&amp;x;)', '[With place](https://example.com/page#part2)', '| script       | Bad ', '[http://x.example/\\~t www.x.example](https://example.com/t?a=1&amp;copy=2)', '| control      | Tabbed ', '| inside       | Go to totals ', '[Formula link](https://example.com/f?x=\\(1\\))', '| computed     | Worked out ', '[https://example.com/empty](https://example.com/empty)', '[**Strong**](https://example.com/strong)', '[Merged link](https://example.com/merged)'])
    ok(t5.includes(want), `e05 holds ${want}`);
  ok(!one('e05-links.xlsx', { links: 'off' }).text.includes(']('), 'e05 links off: no link');
  eq(nonzero(one('e05-links.xlsx', { links: 'off' }).tables[0].counts).linksOff, 19, 'e05 links off: every cell with a link said (19: the 16 written when on, the place in the workbook, javascript: and the address with a tab)');
  // the same relationship id on two sheets: two addresses (keys per sheet)
  const t8 = E.render(books['e08-same-cells.xlsx'], { sheet: 'all' }).text;
  ok(t8.includes('[link 1](https://example.com/sheet1)') && t8.includes('[link 2](https://example.com/sheet2)'), 'e08: each sheet its own link at A2');
  const t6 = one('e06-styles.xlsx').text;
  for (const want of ['| **bold cell** ', '| ~~struck~~ ', '| ***20*** ', '~~***all three***~~', 'plain **bold** and *italic* end', 'in**side**word', '| (paren)x ', '**bold** *then italic*', '|   **padded** ', '**\\*star\\* text**', 'cell bold, run not **/ run bold**', '| Item ', '| :-------'])
    ok(t6.includes(want), `e06 holds ${want}`);
  eq(t6.split('\n')[1], '| :-------------------------------- | -------: | :------------------ |', 'e06: alignment row (Note: left, as most of its cells)');
  ok(!/[*~]/.test(one('e06-styles.xlsx', { styles: 'off' }).text.replace(/\\\*/g, '')), 'e06 styles off: no marks');
  eq(one('e06-styles.xlsx', { header: 'letters' }).text.split('\n').filter((l, k) => k !== 1).slice(0, 2).map(cellsOf), [['A', 'B', 'C'], ['**Item**', '**Amount**', '**Note**']], 'e06 letters: the column letters, then the first row as data with its bold marked');
  eq(one('e06-styles.xlsx', { align: 'numbers' }).tables[0].aligns, ['none', 'right', 'none'], 'numbers right: only the column of numbers');
  eq(one('e06-styles.xlsx', { align: 'left' }).tables[0].aligns, ['left', 'left', 'left'], 'all left');
  eq(one('e06-styles.xlsx', { align: 'none' }).text.split('\n')[1], '| --------------------------------- | -------- | ------------------- |', 'no alignment');
  const all7 = E.render(books['e07-sheets.xlsx'], { sheet: 'all' }).text;
  eq(all7.split('\n').filter((l) => l.startsWith('## ')), ['## First', '## One row', '## One column', '## Empty', '## Hidden sheet', '## Odd \\# name \\| \\*x\\*'], 'e07: a heading per sheet, # | * escaped');
  ok(all7.includes('## One row\n\n| x   | y   | z   |\n| --- | --- | --- |\n\n## One column'), 'e07: a header-only table, then a blank line');
  ok(all7.includes('## Empty\n\n## Hidden sheet'), 'e07: an empty sheet: its heading alone');
  const m9 = one('e09-many.xlsx');
  const p9 = m9.tables[0].preview;
  eq([p9.rows.length, p9.cols, p9.rowNumbers[0], p9.colLetters[0], p9.colLetters[29], m9.tables[0].first, m9.tables[0].from, m9.tables[0].to], [E.PREVIEW.rows, E.PREVIEW.cols, 4, 'B', 'AE', 3, 'B3', 'AJ153'], 'e09: the preview is the first 100 rows and 30 columns; the header is row 3');
  eq(m9.text.split('\n').length - 1, 152, 'e09: the Markdown has every row (header, delimiter, 150)');
  // values as stored
  const st = one('e02-values.xlsx', { values: 'stored' }).text;
  for (const want of [' 0.30000000000000004 |', ' 2023-03-15 18:00:00 |', ' 12:00:00 |', ' 0.000000000001 |']) ok(st.includes(want), `e02 stored holds ${want}`);
  eq(nonzero(one('e02-values.xlsx', { values: 'stored' }).tables[0].counts), { rows: 19, cols: 2, errors: 1, formulasIn: 2 }, 'e02 stored: no approximate formats counted');
}

// ---------- the page's sentences: every count with its number, every refusal its own sentence ----------
{
  // the words of each count's own sentence (so a count said with another count's sentence, or not at all, fails)
  const SAID = {
    hiddenRows: 'hidden rows are in the table', hiddenCols: 'hidden columns are in the table', hiddenRowsOut: 'hidden rows are left out', hiddenColsOut: 'hidden columns are left out',
    merges: 'merged ranges:', mergedLeft: 'values inside merged ranges', filled: 'filled with the value of their merged range', emptyRows: 'empty rows inside the table', emptyCols: 'empty columns inside the table',
    spaces: 'start or end with spaces', links: 'links written as Markdown links', linksInside: 'go to a place in the workbook', linksOther: 'not web, mail or file addresses', linksComputed: 'work out their address',
    linksNoText: 'had no text, so the address', linksOff: 'links are left as text', linksEmpty: 'links are on empty cells', several: 'call HYPERLINK more than once', styled: 'are marked with', styleDropped: 'could not be marked',
    styleOff: 'are written as plain text', headerBold: 'header cells are bold throughout', fills: 'fill color', borders: 'have borders', fonts: 'font color, size', approx: 'regional settings', notDate: 'outside the dates Excel shows',
    subSecond: 'parts of a second', errors: 'error value', formulasIn: 'written as their saved result', numbersRight: 'hold numbers alone',
    // read
    noValue: 'have no saved result', outside: 'outside the sheet', textCut: 'are cut there', badNumbers: 'would not save', badRefs: 'name a place that is not a cell', pictures: 'pictures are not in the table',
    charts: 'charts are not in the table', comments: 'notes on cells', widths: 'width of their own', relsBig: 'links were not read', noTarget: 'relationship the file does not have', rangeCut: 'links over ranges were left out',
  };
  // the words of the sentence for a count of 1 (its own sentence: "1 cell has", not "1 cells have")
  const SAID1 = {
    hiddenRows: 'hidden row is in the table', hiddenCols: 'hidden column is in the table', hiddenRowsOut: 'hidden row is left out', hiddenColsOut: 'hidden column is left out',
    merges: 'merged range:', mergedLeft: 'value inside a merged range', filled: 'filled with the value of its merged range', emptyRows: 'empty row inside the table', emptyCols: 'empty column inside the table',
    spaces: 'starts or ends with spaces', links: 'link written as a Markdown link', linksInside: 'goes to a place in the workbook', linksOther: 'not a web, mail or file address', linksComputed: 'works out its address',
    linksNoText: 'had no text, so the address', linksOff: 'link is left as text', linksEmpty: 'link is on an empty cell', several: 'calls HYPERLINK more than once', styled: 'is marked with', styleDropped: 'could not be marked',
    styleOff: 'is written as plain text', headerBold: 'header cell is bold throughout', fills: 'has a fill color', borders: 'has borders', fonts: 'font color, size', approx: 'regional settings', notDate: 'outside the dates Excel shows',
    subSecond: 'has parts of a second', errors: 'error value', formulasIn: 'written as its saved result', numbersRight: 'holds numbers alone',
    noValue: 'has no saved result', outside: 'outside the sheet', textCut: 'is cut there', badNumbers: 'would not save', badRefs: 'names a place that is not a cell', pictures: 'picture is not in the table',
    charts: 'chart is not in the table', comments: 'note on a cell', widths: 'width of its own', relsBig: 'links were not read', noTarget: 'relationship the file does not have', rangeCut: 'links over ranges was left out',
  };
  const runsSaid = [];
  for (const [f, book] of Object.entries(books)) for (const extra of f.startsWith('paste:') ? [{}] : [{}, { hidden: 'leave' }, { merged: 'repeat' }, { links: 'off', styles: 'off' }, { values: 'stored' }, { align: 'numbers' }]) runsSaid.push([f, book, extra]);
  for (const [f, book, extra] of runsSaid) {
    const sum = E.summaryOf(book);
    const o = { ...E.DEFAULTS, sheet: f.startsWith('paste:') ? 0 : 'all', ...extra };
    const r = E.render(book, o);
    const said = page.notesOf(sum, r, o);
    const all = [...said.first, ...said.rest];
    filled(all.join('\n'), `${f} ${JSON.stringify(extra)} sentences`);
    const has = (w, k, v) => ok(all.some((x) => x.startsWith(w) && x.includes(v === 1 ? SAID1[k] : SAID[k]) && x.includes(` ${v.toLocaleString('en-US')} `)), `${f} ${JSON.stringify(extra)}: ${k} = ${v} said with its own sentence: ${all.join(' | ')}`);
    for (const t of r.tables) {
      const w = sum.kind === 'xlsx' ? `On “${t.name}”:` : 'In the pasted table:';
      for (const [k, v] of Object.entries(t.counts)) {
        if (!v || k === 'rows' || k === 'cols') continue; // (the size: said in the line above the Markdown)
        if (o.hidden === 'leave' ? k === 'hiddenRows' || k === 'hiddenCols' : /Out$/.test(k)) continue; // (counted for the other choice)
        if (o.values === 'stored' && k === 'approx') continue;
        ok(SAID[k], `a sentence's words for ${k}`);
        has(w, k, v);
      }
      for (const [k, v] of Object.entries(book.sheets[t.sheet].counts || {})) {
        if (!v || k === 'cells' || k === 'formulas') continue; // (cells: the size; formulas: said as formulasIn)
        ok(SAID[k], `a sentence's words for ${k}`);
        has(w, k, v);
      }
    }
  }
  { // All sheets names the hidden ones (their tables are written with the rest)
    const b7 = books['e07-sheets.xlsx'], s7 = page.notesOf(E.summaryOf(b7), E.render(b7, { sheet: 'all' }), { ...E.DEFAULTS, sheet: 'all' });
    eq(s7.rest.filter((x) => x.startsWith('Hidden sheets')), ['Hidden sheets are in All sheets too: “Hidden sheet”.'], 'e07 all sheets: the hidden sheet named');
  }
  { // the labels before a table is made: the sheet's place of values is where the default table's cells come from, and
    // All sheets (n) writes n headings
    for (const [f, b] of Object.entries(books)) {
      if (b.kind !== 'xlsx') continue;
      const sum = E.summaryOf(b), ws = sum.sheets.filter((s) => s.kind === 'worksheet');
      if (ws.length > 1) eq(E.render(b, { sheet: 'all' }).text.split('\n').filter((l) => l.startsWith('## ')).length, ws.length, `${f}: All sheets (${ws.length}) writes ${ws.length} headings`);
      sum.sheets.forEach((s, i) => {
        if (s.kind !== 'worksheet' || !s.used) return;
        const t = E.render(b, { sheet: i, trim: 'keep', hidden: 'keep' }).tables[0];
        if (t && !t.empty) eq(`${t.from}:${t.to}`, s.used, `${f} ${s.name}: the label's place = the table's first and last cell with Empty rows and columns: Keep`);
      });
    }
  }
  // left out or changed comes first; a count said for reference stays out of that list
  const s6 = page.notesOf(E.summaryOf(books['e06-styles.xlsx']), E.render(books['e06-styles.xlsx'], { sheet: 0 }), { ...E.DEFAULTS, sheet: 0 });
  eq(s6.first.map((x) => x.replace(/^On “Styles”: /, '').split(' ').slice(0, 2).join(' ')), ['1 cell', '1 bold,', '1 cell', '1 cell', '2 cells'], 'e06: spaces, a mark left out, fill, border, fonts: in the first list');
  ok(s6.rest.some((x) => x.includes('13 cells with bold')), 'e06: the cells marked, for reference');
  const s3 = page.notesOf(E.summaryOf(books['e03-merges.xlsx']), E.render(books['e03-merges.xlsx'], { sheet: 0 }), { ...E.DEFAULTS, sheet: 0 });
  ok(s3.first[0].startsWith('On “Merged”: 1 value inside a merged range'), 'e03: the value left out of a merged range comes first: ' + s3.first[0]);
  // the line above Copy that counts the list under the Markdown (2026-12-21): the list's number, one and many in their
  // own words, the words that link to the list between its two parts
  { const tools = await import(path.join(ROOT, 'tools.mjs')), T = { ...tools.UI.en, ...tools.TOOLS.find((t) => t.id === ID).strings.en }, line = (k) => page.lostLine(k).join(T.xmLostList);
    eq([line(1), line(4), line(1234)], ['The Markdown leaves out or changes 1 thing, listed under it.', 'The Markdown leaves out or changes 4 things, listed under it.', 'The Markdown leaves out or changes 1,234 things, listed under it.'], 'the count line: 1, 4, 1,234');
    eq([page.lostLine(4).length, s6.first.length, line(s6.first.length)], [2, 5, 'The Markdown leaves out or changes 5 things, listed under it.'], 'e06: the count line says the 5 items of its list'); }
  // a link to another workbook and a data connection, one and two: each count its own sentence
  {
    const base = E.summaryOf(books['e01-characters.xlsx']), r = E.render(books['e01-characters.xlsx'], { sheet: 0 });
    const rest = (n) => page.notesOf({ ...base, notes: [{ code: 'external-links', detail: n }, { code: 'data-connections', detail: n }] }, r, { ...E.DEFAULTS, sheet: 0 }).rest;
    ok(rest(1).includes('The workbook has 1 link to another workbook; the values saved in this file are written.') && rest(1).some((x) => x.startsWith('The workbook has 1 data connection; it is not refreshed')), 'one link to another workbook, one data connection: ' + rest(1).join(' / '));
    ok(rest(2).includes('The workbook has 2 links to other workbooks; the values saved in this file are written.') && rest(2).some((x) => x.startsWith('The workbook has 2 data connections; they are not refreshed')), 'two of each: ' + rest(2).join(' / '));
  }
  // spaces: a space or a tab at an end is what a table cell trims (counted); a no-break space stays (not counted)
  {
    const sp = (text) => nonzero(E.render(E.readPaste({ text: 'Head\r\n' + text + '\r\n', html: '' }), {}).tables[0].counts).spaces || 0;
    eq([sp('a '), sp(' a'), sp('a\u00a0'), sp('\u00a0a')], [1, 1, 0, 0], 'spaces counted: a space at an end, not a no-break space (a tab separates pasted cells)');
  }
  // refusals
  const why = { 'r01-empty.xlsx': 'r01-empty.xlsx is empty (0 bytes).', 'r02-text.xlsx': 'r02-text.xlsx is text with commas (CSV), not a workbook.', 'r03-page.xlsx': 'r03-page.xlsx is a web page, not a workbook.', 'r04-cut.xlsx': 'r04-cut.xlsx could not be read as a workbook: it is damaged or cut short.', 'r05-protected.xlsx': 'r05-protected.xlsx is protected with a password.', 'r06-old.xls': 'r06-old.xls is an Excel 97-2003 workbook (.xls).', 'r07-calc.xlsx': 'r07-calc.xlsx is an OpenDocument spreadsheet.', 'r08-binary.xlsb': 'r08-binary.xlsb is an Excel binary workbook (.xlsb).' };
  for (const [f, w] of Object.entries(why)) {
    const b = await E.readBook(fileOf(f));
    const t = page.refusal(f, b.error);
    ok(t.startsWith(w), `${f}: ${t}`);
    filled(t, f);
  }
  eq(page.linkFor('xls'), { href: '/en/xls-to-xlsx/', text: 'Convert an .xls file to .xlsx' }, 'an .xls file: the link to XLS to XLSX');
  eq(page.linkFor('xlsb'), null, 'no link for the others');
  eq(page.refusal('', { code: 'grid', rows: 2000000, cols: 3, limit: 4000000 }), 'The table would be 2,000,000 rows by 3 columns, more than the 4,000,000 cells this page writes in one table. Give a smaller range in Cells.', 'the grid sentence');
  eq(page.refusal('', { code: 'bad-range', range: 'Q' }), '“Q” is not a range. Write it as B2:F40, C5, A:D or 3:10.', 'the range sentence');
  eq(page.refusal('a.xlsx', { code: 'too-big', detail: 'worksheet expands to 3000000000 bytes (limit 2147483648)' }), 'a.xlsx was not read: a part of it unpacks to more than 2,048 MiB, more than this page reads in one part.', 'a limit of the shared reader in the page\'s words');
  // file names
  eq([E.mdName('Report Q1.xlsx', 'Sales'), E.mdName('a.xlsm', null), E.mdName(null), E.mdName('x.xlsx', 'a/b\\c')], ['Report Q1-Sales.md', 'a.md', 'table.md', 'x-a_b_c.md'], 'file names');
  lines.push('the page\'s sentences: every count not 0 said with its number for each sample; each refusal its own sentence; the .xls refusal links to XLS to XLSX');
}

// ---------- the pieces of src/md-table.js ----------
{
  const esc = MT.escapeText;
  eq(['a|b', 'a\\b', '`x`', '*x*', '_x_', 'snake_case', '__a', 'a_', '[a](b)', '<br>', 'a < b', 'AT&T', 'a & b', '&#1;', '$5', '~x~', '# x', 'x\r\ny\rz\nw', '  pad  ', '1. x', '---', ':--', '!', '"'].map((x) => esc(x)),
    ['a\\|b', 'a\\\\b', '\\`x\\`', '\\*x\\*', '\\_x\\_', 'snake_case', '\\_\\_a', 'a\\_', '\\[a\\](b)', '\\<br>', 'a \\< b', 'AT\\&T', 'a & b', '\\&#1;', '\\$5', '\\~x\\~', '# x', 'x<br>y<br>z<br>w', '  pad  ', '1. x', '---', ':--', '!', '"'], 'escapeText');
  eq(esc('# a #', { heading: true }), '\\# a \\#', 'escapeText in a heading: #');
  const ld = MT.linkDestination;
  eq(['https://e.x/a', 'https://e.x/a b', 'https://e.x/(a)', 'https://e.x/a|b', 'https://e.x/<a>', 'a\\b', 'https://e.x/?a=1&b=2&#3', 'x\ty', ''].map((x) => ld(x)),
    [{ dest: 'https://e.x/a', changed: false }, { dest: '<https://e.x/a b>', changed: false }, { dest: 'https://e.x/\\(a\\)', changed: false }, { dest: 'https://e.x/a\\|b', changed: false }, { dest: '<https://e.x/\\<a\\>>', changed: false }, { dest: 'a\\\\b', changed: false }, { dest: 'https://e.x/?a=1&amp;b=2&amp;#3', changed: false }, { dest: 'x%09y', changed: true }, { dest: '<>', changed: false }], 'linkDestination');
  // text that looks like an address (GFM 6.9): the escape that stops each reader from making a link of it
  eq(['http://x.example/~user/', 'https://x.example/?q=$1', 'www.x.example/a*b', 'a:b http://x.example/a_b_ www.x.example/*z*', 'FTP://x.example', 'mailto:a\x40b.example', 'xmpp:a\x40b.example', 'me_\x40x.example', 'a~b\x40x.example', 'x \x40 y', '\x40user', '10:30 a.m.', 'awww.x', 'see: http'].map((t) => MT.escapeText(t)),
    ['http\\://x.example/\\~user/', 'https\\://x.example/?q=\\$1', 'www\\.x.example/a\\*b', 'a:b http\\://x.example/a_b\\_ www\\.x.example/\\*z\\*', 'FTP\\://x.example', 'mailto\\:a\\\x40b.example', 'xmpp\\:a\\\x40b.example', 'me\\_\\\x40x.example', 'a\\~b\\\x40x.example', 'x \x40 y', '\x40user', '10:30 a.m.', 'awww\\.x', 'see: http'], 'escapeText: no run a reader makes an address link of');
  eq(MT.noAutolink(MT.noAutolink('http://a.example www.b.example c\x40d.example')), MT.noAutolink('http://a.example www.b.example c\x40d.example'), 'noAutolink twice: nothing more');
  eq(MT.escapeText('http://x.example/~a', { inLink: true }), 'http://x.example/\\~a', 'in a link\'s text: no escape for an address (no link inside a link)');
  eq(MT.cellMarkdown([{ t: 'a' }, { t: '(http', b: true }, { t: '://x.example/~a' }]), { md: 'a(http\\://x.example/\\~a', dropped: 1, styled: 0 }, 'an address run across pieces (its bold left out): seen whole');
  // padding: up to PAD_MAX columns; a longer cell runs past the pipes on its line only; each line told before it is made
  {
    const long = 'x'.repeat(MT.PAD_MAX + 40);
    const L = MT.tableLines(['h', 'g'], ['none', 'none'], [['a', long], ['bb', 'c']], { pretty: true });
    eq(L, ['| h   | g   |', '| --- | --- |', '| a   | ' + long + ' |', '| bb  | c   |'], 'a cell over PAD_MAX: not padded to, others not padded to it');
    const L2 = MT.tableLines(['h'], ['none'], [['y'.repeat(MT.PAD_MAX)], ['z']], { pretty: true });
    eq(L2[3], '| ' + 'z'.padEnd(MT.PAD_MAX) + ' |', 'a cell of PAD_MAX: the column padded to it');
    for (const pretty of [true, false]) {
      const told = [];
      const rows = Array.from({ length: 50 }, (_, k) => ['r' + k, 'v']);
      const all = MT.tableLines(['h', 'g'], ['none', 'right'], rows, { pretty, add: (n) => told.push(n) });
      eq(told, all.map((l) => l.length + 1), `add told each line's length before it was made (${pretty ? 'lined up' : 'compact'})`);
      let made = 0;
      try { MT.tableLines(['h', 'g'], ['none', 'none'], rows, { pretty, add: (n) => { made += n; if (made > 100) throw new Error('stop'); } }); } catch (e) { eq(e.message, 'stop', 'add stops the writing'); }
      ok(made < 200, `the writing stopped near the limit, not after the whole table (${made})`);
    }
  }
  // a pasted HTML table: a > inside a quoted attribute value is not the tag's end; a quote never closed ends the reading
  eq(MT.readHtmlTable('<table><tr><td title="a>b">x</td><td data-v=\'1>2\'>y</td></tr></table>').rows[0].map((c) => c.t), ['x', 'y'], 'a > inside quotes');
  eq(MT.readHtmlTable('<table><tr><td>x</td><td title="never closed>y</td></tr></table>').rows[0].map((c) => c.t), ['x'], 'an unclosed quote: the rest is that value');
  const cm = (segs, o) => MT.cellMarkdown(segs.map(([t, b = false, i = false, s = false]) => ({ t, b, i, s })), o);
  eq(cm([['bold', true]]), { md: '**bold**', dropped: 0, styled: 1 }, 'bold');
  eq(cm([['  padded  ', true]]).md, '  **padded**  ', 'white space outside the marks');
  eq(cm([['(paren)', true], ['x']]), { md: '(paren)x', dropped: 1, styled: 0 }, 'a closing run after punctuation and before a letter: dropped');
  eq(cm([['in'], ['side', true], ['word']]).md, 'in**side**word', '* inside a word');
  eq(cm([['a'], ['(b)', true]]), { md: 'a(b)', dropped: 1, styled: 0 }, 'an opening run after a letter and before punctuation: dropped');
  eq(cm([['a '], ['(b)', true]]), { md: 'a **(b)**', dropped: 0, styled: 1 }, 'the same after a space: marked');
  eq(cm([['all', true, true, true]]).md, '~~***all***~~', 'all three');
  eq(cm([['a', true], ['b', false, true]]), { md: '**a**b', dropped: 1, styled: 1 }, 'two marked pieces with no space between: the second would join the first\'s closing run, so its mark is left out (counted)');
  eq(cm([['*x*', true]]).md, '**\\*x\\***', 'stars of the text escaped inside marks');
  eq(cm([['t']], { link: 'https://e.x' }).md, '[t](https://e.x)', 'a link');
  eq(cm([['a]b']], { link: 'u' }).md, '[a\\]b](u)', 'a bracket in the link text');
  eq(cm([['x\ny', true]]).md, '**x<br>y**', 'a line break inside a marked piece');
  eq([MT.textWidth('abc'), MT.textWidth('한글'), MT.textWidth('😀'), MT.textWidth('e\u0301'), MT.textWidth('テ')], [3, 4, 2, 1, 2], 'textWidth');
  eq(MT.tableLines(['a', 'bb'], ['left', 'right'], [['한', '1']]), ['| a   |  bb |', '| :-- | --: |', '| 한  |   1 |'], 'tableLines pretty with a wide character');
  eq(MT.tableLines(['a', 'b'], ['center', 'none'], [['1', '2']], { pretty: false }), ['| a | b |', '| :---: | --- |', '| 1 | 2 |'], 'tableLines compact');
  eq(MT.tableLines(['', ''], ['none', 'none'], []), ['|     |     |', '| --- | --- |'], 'an empty header');
  // the clipboard readers
  eq(MT.readTsv('a\tb\r\n"x\r\ny"\t"q ""w"""\n'), { rows: [['a', 'b'], ['x\r\ny', 'q "w"']], unclosed: false }, 'readTsv: quoted cells');
  eq(MT.readTsv('a\t"b\nc\td\n'), { rows: [['a', '"b'], ['c', 'd']], unclosed: true }, 'readTsv: a quote not closed is a character');
  eq(MT.readTsv('x'), { rows: [['x']], unclosed: false }, 'readTsv: no line end');
  const h = MT.readHtmlTable('Version:0.9\r\nStartHTML:00000097\r\n<html><head><style>.a{font-weight:bold}\n/* c */ .b {font-style:italic}</style></head><body><table><tr><td class=a>H&amp;1</td><td style="text-decoration:line-through">H2</td></tr><tr><td colspan=2 rowspan=2><a href="https://e.x/?a=1&amp;b=2">L</a></td></tr><tr></tr><tr><td class="b">x<br>y</td><td>  sp   aces  </td></tr></table><table><tr><td>second</td></tr></table>');
  eq(h.rows.map((r) => r.map((c) => [c.t, c.colspan, c.rowspan, c.link, c.segs.map((g) => [g.b, g.i, g.s].map(Number).join('')).join(',')])), [[['H&1', 1, 1, null, '100'], ['H2', 1, 1, null, '001']], [['L', 2, 2, 'https://e.x/?a=1&b=2', '000']], [], [['x\ny', 1, 1, null, '010'], ['sp aces', 1, 1, null, '000']]], 'readHtmlTable: classes, styles, spans, links, line breaks, white space, the first table only');
  eq(MT.readHtmlTable('<p>no table</p>'), null, 'readHtmlTable: no table');
  // the HTML of a paste with the text: the HTML wins; a paste of text only
  eq(E.readPaste({ text: '', html: '' }).error, { code: 'paste-empty' }, 'nothing pasted');
  // a cell's own alignment outvotes General's (numbers written left are aligned left)
  const al = E.render(E.readPaste({ html: '<table><tr><td>H</td><td>N</td></tr><tr><td style="text-align:left">1</td><td>3</td></tr><tr><td style="text-align:left">2</td><td style="text-align:center">4</td></tr><tr><td>5</td><td style="text-align:center">6</td></tr></table>' }), {});
  eq(al.tables[0].aligns, ['left', 'center'], 'alignment: the cells\' own (2 left of 3 numbers; 2 centered of 3)');
  lines.push('the pieces: escapes, link destinations, marks and their flanking rule, widths, table lines, the tab-separated and HTML clipboard readers');
}

// ---------- links the same as Extract Hyperlinks from Excel reads them ----------
{
  const H = await import(path.join(ROOT, 'src/xlsx-hyperlinks.js'));
  for (const f of ['e05-links.xlsx', 'e08-same-cells.xlsx']) {
    const theirs = await H.readHyperlinks(new Uint8Array(fs.readFileSync(D(f))));
    ok(!theirs.error, `${f}: Extract Hyperlinks read it`);
    const want = new Set(theirs.rows.filter((r) => r.type === 'web' || r.type === 'mail' || r.type === 'file').map((r) => `${r.sheet}!${String(r.cell).split(':')[0]}=${r.address}`)); // (a link over a range: its first cell)
    const mine = new Set();
    const b = books[f];
    b.sheets.forEach((s, i) => {
      const r = E.render(b, { sheet: i, merged: 'first' });
      for (const t of r.tables) for (const [ri, row] of [t.preview.header, ...t.preview.rows].entries()) row.forEach((c, j) => { if (c.link) mine.add(`${s.name}!${t.preview.colLetters[j]}${ri === 0 ? t.first : t.preview.rowNumbers[ri - 1]}=${c.link}`); });
    });
    const missing = [...want].filter((x) => !mine.has(x)).filter((x) => !/no-cell|empty$/.test(x));
    eq(missing, [], `${f}: every web, mail and file link Extract Hyperlinks reads is a Markdown link here (on cells with a value)`);
  }
}

// ---------- workbooks saved by other programs (the public test files of XlsxWriter, Apache POI, ClosedXML, the Open XML
// SDK and ExcelJS in fixtures/public-samples): each worksheet written with the default choices, judged by check.py's
// real mode (text, place, links, alignment, columns; numbers judged present, their digits not, as nothing here draws
// them). The same file in two folders counts once (sha256). Each file named here as it is.
const PUBLIC = [
  '../fixtures/public-samples/xlsx-break-links/closedxml-ExternalReference-input.xlsx',
  '../fixtures/public-samples/xlsx-break-links/closedxml-PrintAreaRefersToExternalWorksheet.xlsx',
  '../fixtures/public-samples/xlsx-break-links/closedxml-WorkbookWithExternalLink.xlsx',
  '../fixtures/public-samples/xlsx-break-links/oxs-ExternalLink.xlsx',
  '../fixtures/public-samples/xlsx-comments/closedxml-ThreadedComment.xlsx',
  '../fixtures/public-samples/xlsx-comments/exceljs-comments.xlsx',
  '../fixtures/public-samples/xlsx-comments/oxsdk-Comments.xlsx',
  '../fixtures/public-samples/xlsx-comments/poi-SimpleWithComments.xlsx',
  '../fixtures/public-samples/xlsx-comments/poi-commentTest.xlsx',
  '../fixtures/public-samples/xlsx-comments/poi-comments.xlsx',
  '../fixtures/public-samples/xlsx-conditional-formatting/poi-ConditionalFormattingSamples.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/poi-DataValidationEvaluations.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/poi-DataValidationListTooLong.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/poi-dataValidationTableRange.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/xlsxwriter-data_validation01.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/xlsxwriter-data_validation02.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/xlsxwriter-data_validation03.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/xlsxwriter-data_validation07.xlsx',
  '../fixtures/public-samples/xlsx-data-validation/xlsxwriter-data_validation08.xlsx',
  '../fixtures/public-samples/xlsx-external-links/55906-MultiSheetRefs.xlsx',
  '../fixtures/public-samples/xlsx-external-links/DataValidations-49244.xlsx',
  '../fixtures/public-samples/xlsx-external-links/ExcelPivotTableSample.xlsx',
  '../fixtures/public-samples/xlsx-external-links/NewStyleConditionalFormattings.xlsx',
  '../fixtures/public-samples/xlsx-external-links/StructuredReferences.xlsx',
  '../fixtures/public-samples/xlsx-external-links/WithChartSheet.xlsx',
  '../fixtures/public-samples/xlsx-external-links/chartTitle_withTitleFormula.xlsx',
  '../fixtures/public-samples/xlsx-external-links/link-external-workbook-a.xlsx',
  '../fixtures/public-samples/xlsx-external-links/link-external-workbook-b.xlsx',
  '../fixtures/public-samples/xlsx-external-links/ref-56737.xlsx',
  '../fixtures/public-samples/xlsx-external-links/ref2-56737.xlsx',
  '../fixtures/public-samples/xlsx-external-links/shared_formulas.xlsx',
  '../fixtures/public-samples/xlsx-external-links/sharedhyperlink.xlsx',
  '../fixtures/public-samples/xlsx-external-links/testNames.xlsm',
  '../fixtures/public-samples/xlsx-external-links/xlsxwriter-hyperlink05.xlsx',
  '../fixtures/public-samples/xlsx-external-links/xlsxwriter-hyperlink06.xlsx',
  '../fixtures/public-samples/xlsx-external-links/xlsxwriter-hyperlink07.xlsx',
  '../fixtures/public-samples/xlsx-external-links/xlsxwriter-hyperlink09.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink01.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink02.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink03.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink04.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink05.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink06.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink07.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink09.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink10.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink11.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink12.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink13.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink14.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink15.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink16.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink17.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink18.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink19.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink20.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink21.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink22.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink23.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink24.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink25.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink26.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink27.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink28.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink29.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink30.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink31.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink32.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink33.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink34.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink35.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink36.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink37.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink38.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink39.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink40.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink41.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink42.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink43.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink44.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink45.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink46.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink47.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink48.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink49.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink50.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink51.xlsx',
  '../fixtures/public-samples/xlsx-hyperlinks/xlsxwriter-hyperlink52.xlsx',
];
{
  const { createHash } = await import('crypto');
  const out = path.join(tmp, 'public'); fs.mkdirSync(out);
  const seen = new Map(), runs = [], apps = {}, refused = [];
  let dup = 0, sheets = 0;
  for (const f of PUBLIC) {
    const bytes = fs.readFileSync(path.join(ROOT, f));
    const h = createHash('sha256').update(bytes).digest('hex');
    if (seen.has(h)) { dup++; continue; }
    seen.set(h, f);
    const app = (/<Application>([^<]*)<\/Application>/.exec(execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.read("docProps/app.xml").decode("utf-8","replace") if "docProps/app.xml" in z.namelist() else "")', path.join(ROOT, f)], { encoding: 'utf8' })) || [0, 'none'])[1];
    apps[app] = (apps[app] || 0) + 1;
    const b = await E.readBook(new File([bytes], path.basename(f)));
    if (b.error) { refused.push(`${f}: ${b.error.code}`); continue; }
    for (const [i, sh] of b.sheets.entries()) {
      if (sh.kind !== 'worksheet' || sh.empty || sh.error) continue;
      const r = E.render(b, { sheet: i });
      if (r.error || !r.text) continue;
      const name = `${seen.size}-${i}.md`;
      fs.writeFileSync(path.join(out, name), r.text);
      runs.push({ name: `${f} sheet ${i + 1}`, sample: path.join(ROOT, f), real: true, options: { sheet: i }, md: path.join(out, name), counts: nonzero(r.tables[0].counts) });
      sheets++;
    }
  }
  fs.writeFileSync(path.join(out, 'runs.json'), JSON.stringify(runs));
  const j = spawnSync('python3', ['-I', path.join(RES, 'check.py'), 'real', path.join(out, 'runs.json')], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26 });
  const rep = JSON.parse(j.stdout || '{}');
  eq([j.status, rep.problems], [0, 0], 'check.py real on the public workbooks: ' + JSON.stringify((rep.report || []).filter((x) => x.problems && x.problems.length).slice(0, 6)).slice(0, 3000) + j.stderr.slice(0, 2000));
  eq(refused, [], 'public workbooks refused');
  eq([PUBLIC.length, dup, seen.size], [88, 4, 84], 'public workbooks: listed, the same file again, different files');
  lines.push(`public workbooks: ${seen.size} different files (${dup} more the same by sha256; app.xml names ${Object.entries(apps).sort().map(([a, n]) => `${a} ${n}`).join(', ')}), ${sheets} worksheets written, judged by check.py: ${rep.cells} cells, ${rep.problems} problems`);
}

// ---------- HYPERLINK formulas with two calls; a link over a range larger than kept ----------
{
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const P = 'http://schemas.openxmlformats.org/package/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8"?>';
  const bookOf = (rows, { tail = '', rels = '' } = {}) => zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${X}<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>${rows}</sheetData>${tail}</worksheet>` },
    ...(rels ? [{ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `${X}<Relationships xmlns="${P}">${rels}</Relationships>` }] : []),
  ]);
  const two = await E.readBook(bookOf('<row r="1"><c r="A1" t="inlineStr"><is><t>H</t></is></c></row><row r="2"><c r="A2" t="str"><f>IF(1,HYPERLINK("https://e.x/1","a"),HYPERLINK("https://e.x/2","b"))</f><v>a</v></c></row>'));
  const r2 = E.render(two, {});
  ok(r2.text.includes('[a](https://e.x/1)'), 'two calls: the first address: ' + r2.text);
  eq(r2.tables[0].counts.several, 1, 'two calls: counted');
  // a link over the whole sheet: the cells past LIMITS.links counted, not visited
  const wide = await E.readBook(bookOf('<row r="1"><c r="A1" t="inlineStr"><is><t>H</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c></row>', { tail: '<hyperlinks><hyperlink ref="A1:XFD1048576" r:id="rId9"/></hyperlinks>', rels: `<Relationship Id="rId9" Type="${R}/hyperlink" Target="https://e.x/" TargetMode="External"/>` }));
  eq(wide.sheets[0].counts.rangeCut, 16384 * 1048576 - E.LIMITS.links, 'a link over every cell: the cells past the limit counted');
  ok(E.render(wide, {}).text.includes('[x](https://e.x/)'), 'a link over every cell: the cells kept have it');
  // a sheet whose cells sit far apart: refused as a grid, with the sizes
  const far = await E.readBook(bookOf('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row><row r="1048576"><c r="XFD1048576" t="inlineStr"><is><t>b</t></is></c></row>'));
  eq(E.render(far, {}).error, { code: 'grid', rows: 1048576, cols: 16384, limit: E.LIMITS.grid }, 'cells far apart: refused before the grid is made');
  ok(E.render(far, { range: 'A1:B2' }).text.startsWith('| a   |'), 'cells far apart: a range given makes the table');
  // one sheet refused, the others written, under All sheets
  lines.push('two HYPERLINK calls in a formula: the first; a link over every cell of a sheet: 1,000,000 cells kept, the rest counted; cells far apart: refused with the sizes, or a range given');
}

// ---------- each limit: one input over it ----------
{
  const { over } = await import('./hostile-seeds/excel-to-markdown.mjs');
  eq(Object.keys(over.cases).map((k) => k.slice(7)).sort(), Object.keys(E.LIMITS).sort(), 'a case for every limit');
  if (!QUICK) for (const [k, c] of Object.entries(over.cases)) {
    if (typeof c === 'string') continue;
    const t0 = process.cpuUsage();
    const input = c.make();
    let value = await (c.read ? c.read(input) : E.readBook(input));
    if (c.after && !value.error) value = await c.after(value, input);
    const u = process.cpuUsage(t0), ms = (u.user + u.system) / 1000;
    const said = await c.says({ value });
    ok(typeof said === 'string' && said.length > 0, `${k}: a sentence: ${JSON.stringify(value && (value.error || value))}`);
    ok(said.includes(c.shows || E.LIMITS[k.slice(7)].toLocaleString('en-US')) || (E.LIMITS[k.slice(7)] % 1048576 === 0 && said.includes(`${(E.LIMITS[k.slice(7)] / 1048576).toLocaleString('en-US')} MiB`)), `${k}: the sentence holds the limit: ${said}`);
    ok(said.includes(c.what), `${k}: the sentence says what is over: ${said}`);
    ok(ms < 20000, `${k}: in ${ms.toFixed(0)} ms of processor time`);
  }
  // the same limits set low (each refusal and cut, quickly)
  const low = { cells: 5, chars: 40, grid: 6, merged: 3, links: 2, out: 30, paste: 10 };
  const lb = async (f, k) => E.readBook(fileOf(f), { limits: { [k]: low[k] } });
  eq((await lb('e01-characters.xlsx', 'cells')).error, { code: 'cells', limit: 5 }, 'cells over a low limit');
  eq((await lb('e01-characters.xlsx', 'chars')).error, { code: 'chars', limit: 40 }, 'chars over a low limit');
  eq(E.render(books['e03-merges.xlsx'], { sheet: 0 }, { limits: { grid: low.grid } }).error, { code: 'grid', rows: 8, cols: 4, limit: 6 }, 'grid over a low limit');
  eq(E.render(books['e03-merges.xlsx'], { sheet: 0 }, { limits: { merged: low.merged } }).error, { code: 'merged', limit: 3 }, 'merged cells visited over a low limit');
  eq((await lb('e05-links.xlsx', 'links')).sheets[0].counts.rangeCut, 18 - 2, 'links over a low limit: the cells of links past the 2 kept counted (17 links on 18 cells)');
  eq(E.render(books['e01-characters.xlsx'], { sheet: 0 }, { out: low.out }).error, { code: 'out', limit: 30 }, 'out over a low limit');
  eq(E.readPaste({ text: 'a'.repeat(11) }, { limits: { paste: low.paste } }).error, { code: 'paste-big', limit: 10 }, 'paste over a low limit');
  eq(E.readPaste({ html: '<table><tr><td colspan=2 rowspan=2>a</td><td colspan=2>b</td></tr></table>' }, { limits: { merged: low.merged } }).error, { code: 'merged', limit: 3 }, 'spans of a pasted table over a low limit, all together');
  lines.push(`each of the ${Object.keys(E.LIMITS).length} limits: one input over it${QUICK ? ' (set low)' : ', and set low'}, refused or counted with the limit in the page's sentence`);
}

// ---------- heavy inputs: the big sheet read to its end; the cells over the limit; a sheet that says it is too big ----------
if (!QUICK) {
  const big = await E.readBook(fileOf('heavy/h-big.xlsx'));
  eq([big.sheets[0].counts.cells, big.sheets[0].maxRow + 1], [960000, 120000], 'h-big: every cell read');
  const r = E.render(big, {});
  eq([r.tables[0].rows, r.tables[0].cols, r.text.split('\n').length - 1], [119999, 8, 120001], 'h-big: the whole table written');
  eq((await E.readBook(fileOf('heavy/h-cells-1000008.xlsx'))).error, { code: 'cells', limit: E.LIMITS.cells }, 'h-cells: refused at the cells kept');
  const t = await E.readBook(fileOf('heavy/h-sheet-3000000000.xlsx'));
  ok(t.error && LIM.overLimit(t.error.code, t.error.detail), 'h-sheet: refused from the size it states: ' + JSON.stringify(t.error));
  ok(page.refusal('h.xlsx', t.error).includes('2,048 MiB'), 'h-sheet: the sentence says 2,048 MiB: ' + page.refusal('h.xlsx', t.error));
}

// ---------- the time against the input (twice the size) ----------
if (!QUICK) {
  const esc = MT.escapeText;
  await linear(ok, { name: 'escapes: a cell of spaces and pipes', make: (k) => { const s = ' |\\'.repeat(k); return () => { if (esc(s).length !== k * 5) throw new Error('length'); }; }, sizes: [200000, 400000], ratio: 3.2, cap: 60000 });
  await linear(ok, { name: 'marks: many marked pieces in one cell', make: (k) => { const segs = []; for (let i = 0; i < k; i++) segs.push({ t: i % 2 ? ' word ' : '(x)', b: i % 3 === 0, i: i % 5 === 0, s: false }); return () => MT.cellMarkdown(segs); }, sizes: [50000, 100000], ratio: 3.2, cap: 60000 });
  await linear(ok, { name: 'one long text cell', make: (k) => { const segs = [{ t: 'a*b_c|'.repeat(k), b: true, i: false, s: false }]; return () => MT.cellMarkdown(segs); }, sizes: [100000, 200000], ratio: 3.2, cap: 60000 });
  await linear(ok, { name: 'pasted text: rows of tabs and quotes', make: (k) => { const s = 'a\t"b""c"\td\n'.repeat(k); return () => { if (E.readPaste({ text: s }).sheets[0].maxRow !== k - 1) throw new Error('rows'); }; }, sizes: [20000, 40000], ratio: 3.2, cap: 60000 });
  await linear(ok, { name: 'pasted HTML: rows of cells with styles', make: (k) => { const s = '<style>.a{font-weight:700}</style><table>' + '<tr><td class=a>x</td><td style="font-style:italic">y<br>z</td><td colspan=2>w</td></tr>'.repeat(k) + '</table>'; return () => { if (E.readPaste({ html: s }).sheets[0].maxRow !== k - 1) throw new Error('rows'); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 60000 });
  await linear(ok, { name: 'pasted HTML: one unclosed comment and many <style> tags', make: (k) => { const s = '<style>/* x'.repeat(k) + '<table><tr><td>a</td></tr></table>'; return () => MT.readHtmlTable(s); }, sizes: [20000, 40000], ratio: 3.2, cap: 60000 });
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const P = 'http://schemas.openxmlformats.org/package/2006/relationships', X = '<?xml version="1.0" encoding="UTF-8"?>';
  const sheetBook = (rows, tail = '') => zip([
    { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>` },
    { name: '_rels/.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${X}<Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${X}<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetData>${rows}</sheetData>${tail}</worksheet>` },
  ]);
  const rowsOf = (k) => { const o = []; for (let i = 1; i <= k; i++) o.push(`<row r="${i}"><c r="A${i}" t="inlineStr"><is><r><rPr><b/></rPr><t>a|b</t></r><r><t> c</t></r></is></c><c r="B${i}"><v>${i}</v></c></row>`); return o.join(''); };
  await linear(ok, { name: 'a sheet read and written: rich text cells and numbers', make: (k) => { const b = sheetBook(rowsOf(k)); return async () => { const book = await E.readBook(b); const r = E.render(book, {}); if (r.tables[0].rows !== k - 1) throw new Error(JSON.stringify(r.error || r.tables[0].counts)); }; }, sizes: [10000, 20000], ratio: 3.2, cap: 120000 });
  const merges = (k) => { const o = []; for (let i = 0; i < k; i++) o.push(`<mergeCell ref="A${2 * i + 1}:C${2 * i + 2}"/>`); return `<mergeCells count="${k}">${o.join('')}</mergeCells>`; };
  await linear(ok, { name: 'merged ranges repeated', make: (k) => { const b = sheetBook(rowsOf(2 * k), merges(k)); return async () => { const r = E.render(await E.readBook(b), { merged: 'repeat' }); if (r.tables[0].counts.merges !== k) throw new Error(JSON.stringify(r.error || r.tables[0].counts)); }; }, sizes: [5000, 10000], ratio: 3.2, cap: 120000 });
  lines.push('time in step with a cell\'s length, the marked pieces of a cell, rows of pasted text and HTML, unclosed comments, rich text cells and merged ranges (twice the size: under 3.2 times the processor time)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`tests/xlsx-markdown.mjs: ${n} checks`);
