// Word Tracked Changes to Excel in Node. The made-up documents of research/word-tracked-changes-to-excel/make_samples.py
// come with expected.json, written by the generator from its own description of each document (not by reading it).
//  1. the page's reader gives those marks (kind, author, date, text, where, groups, formatting, move names, notes);
//  2. research/word-tracked-changes-to-excel/check.py, a separate reader on Python's zipfile and ElementTree, gives
//     them too (its --marks report);
//  3. every copy the page writes (.xlsx and CSV, every choice) is the table check.py works out, cell for cell; the
//     judge is first given broken copies and must report each one;
//  4. refused files are refused for their reason;
//  5. a file saved by Word (fixtures/public-samples/docx-tracked-changes, Apache-2.0): its counts per kind by both
//     readers and its copies; the files Word for Mac ships with (when /Applications/Microsoft Word.app is there, or WT_WORD_APP names it): each
//     is read without an error and holds no tracked change, by both readers;
//  6. reading time and the main thread's table and CSV grow linearly (tests/timing.mjs);
//  7. Page (as last saved, estimated): the documents of make_samples.py --pages put each kind of change on a known page
//     (expected.json there, from the generator's description); the page reader, check.py and the copies give those
//     pages, the page count is the one of Word Comments to Excel's reader and of research/word-comments-to-excel/pages.py,
//     and a file whose count cannot be checked gets no page.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/docx/src');
const RES = path.join(ROOT, 'research/word-tracked-changes-to-excel');
const R = await import(path.join(ROOT, 'src/word-changes-read.js'));
const WC = await import(path.join(ROOT, 'src/word-comments-read.js'));
const S = await import(path.join(ROOT, 'src/word-changes-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// the ZIP and XML readers are the docx engine's, byte for byte
for (const f of ['zip.js', 'xml.js']) eq(fs.readFileSync(path.join(ROOT, 'src/docx', f)).equals(fs.readFileSync(path.join(ENGINE, f))), true, `src/docx/${f} = engines/docx/src/${f}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wt-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--big', '300'], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const py = (args) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const check = (srcs, copy, { rows = 'joined', only = 'all' } = {}) => py(['--copy', copy, '--rows', rows, '--only', only, ...srcs]);
const readFile = async (f) => R.open(new Uint8Array(fs.readFileSync(f)));
let saved = 0;
async function save(t, sum, kind, stem, { bom = true, rows = 'joined', only = 'all' } = {}) {
  const p = path.join(OUT, `${stem}-${saved++}.${kind}`);
  const blob = kind === 'xlsx' ? await S.xlsxBlob(t, sum, { fflate, name: stem, rows, only }) : (await S.csvBlob(t, { bom })).blob;
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return p;
}

// ---------- 1 and 2: the marks of each made-up document, by the page's reader and by check.py ----------
const perKind = new Map(); // kind -> [expected, page, check.py]
{
  const report = py(['--marks', DEV]);
  let docs = 0, marks = 0;
  for (const [f, x] of Object.entries(EXP)) {
    if (x.refuse) continue;
    docs++;
    const r = await readFile(path.join(DEV, f));
    ok(!r.error, f + ': read ' + JSON.stringify(r.error));
    eq(r.marks.length, x.marks.length, f + ': marks');
    const gm = new Map(), em = new Map();
    x.marks.forEach((e, i) => {
      const g = r.marks[i];
      const at = `${f} mark ${i + 1} (${e.kind} "${e.text.slice(0, 30)}")`;
      eq([g.kind, g.author, g.dateRaw, g.text, g.where], [e.kind, e.author, e.date, e.text, e.where], at);
      for (const k of ['before', 'now', 'name', 'ctxBefore', 'ctxAfter']) if (k in e) eq(g[k], e[k], at + ' ' + k);
      if (e.utc) eq(g.dateUtc && g.dateUtc.text, e.utc, at + ' UTC date');
      for (const fl of e.flags || []) ok(g.flags.includes(fl), `${at}: note ${fl} (has ${g.flags})`);
      // groups: the same partition (marks with the same letter share a group, no others)
      if (em.has(e.group)) eq(em.get(e.group), g.group, at + ': joins its group'); else { ok(!gm.has(g.group), at + ': a group of its own'); em.set(e.group, g.group); gm.set(g.group, e.group); }
      marks++;
    });
    for (const [k, ck] of [['emptyMarks', 'emptyMarks'], ['notListed', 'notListed'], ['notListedNumbering', 'numberingDefs'], ['comments', 'comments']]) if (k in x) eq(r.counts[ck], x[k], f + ': ' + k);
    if ('trackOn' in x) eq(r.trackOn, x.trackOn, f + ': Track Changes on');
    const c = report[f];
    ok(c && c.same, f + ': check.py reads the same marks as the generator wrote: ' + JSON.stringify(c && c.diffs));
    for (const e of x.marks) { if (!perKind.has(e.kind)) perKind.set(e.kind, [0, 0, 0]); perKind.get(e.kind)[0]++; }
    for (const g of r.marks) { if (!perKind.has(g.kind)) perKind.set(g.kind, [0, 0, 0]); perKind.get(g.kind)[1]++; }
    for (const [k, v] of Object.entries(c.per_kind)) { if (!perKind.has(k)) perKind.set(k, [0, 0, 0]); perKind.get(k)[2] += v[1]; }
  }
  lines.push(`marks: ${docs} made-up documents, ${marks} revision marks as the generator wrote them (kind, author, date, text, place, groups, formatting before/now, move names, notes): page reader ${marks}/${marks}, check.py the same`);
  lines.push('per kind (expected / page / check.py): ' + [...perKind].map(([k, v]) => `${k} ${v.join('/')}`).join(', '));
}

// ---------- 3a: the judge reports broken copies ----------
{
  const f = path.join(DEV, 't01-body.docx');
  const docs = [{ name: 't01-body.docx', read: await readFile(f) }];
  const good = await S.table(docs, {});
  const col = (h) => good.header.indexOf(h);
  const breakers = [
    ['an author changed', (t) => { t.rows[0][col('Author')] = 'Someone else'; }],
    ['a row left out', (t) => { t.rows.pop(); t.length--; }],
    ['two rows swapped', (t) => { [t.rows[1], t.rows[2]] = [t.rows[2], t.rows[1]]; }],
    ['a type changed', (t) => { t.rows[1][col('Type')] = 'Inserted'; }],
    ['changed text cut', (t) => { t.rows[0][col('Changed text')] = t.rows[0][col('Changed text')].slice(0, 3); }],
    ['context off by one', (t) => { t.rows[0][col('Context before')] = t.rows[0][col('Context before')].slice(1); }],
    ['a date changed', (t) => { t.rows[0][col('Date (as stored)')] = t.rows[0][col('Date (as stored)')].replace('T09', 'T10'); }],
    ['pieces off', (t) => { t.rows[4][col('Pieces')] = 1; }],
    ['formatting before changed', (t) => { const i = t.rows.findIndex((r) => r[col('Type')] === 'Formatting changed'); t.rows[i][col('Formatting before')] = 'Bold'; }],
  ];
  let caught = 0;
  for (const [what, brk] of breakers) {
    for (const kind of ['xlsx', 'csv']) {
      const t = { ...good, rows: good.rows.map((x) => x.slice()) };
      brk(t);
      const p = await save(t, S.summary(docs), kind, 'broken');
      ok(!check([f], p).same, `judge must report: ${what} (${kind})`);
      caught++;
    }
  }
  // and a broken Summary sheet
  { const sum = S.summary(docs); sum.changes++; const p = await save(good, sum, 'xlsx', 'broken'); ok(!check([f], p).same, 'judge must report: Summary count off'); caught++; }
  lines.push(`judge: ${caught}/${breakers.length * 2 + 1} broken copies reported (${breakers.map((b) => b[0]).join(', ')}, Summary count)`);
}

// ---------- 3b and 4: every made-up file under every choice; refused files ----------
const SETTINGS = [
  { kind: 'xlsx', rows: 'joined', only: 'all' },
  { kind: 'csv', rows: 'joined', only: 'all' },
  { kind: 'xlsx', rows: 'marks', only: 'all' },
  { kind: 'csv', rows: 'marks', only: 'text', bom: false },
  { kind: 'xlsx', rows: 'joined', only: 'text' },
];
async function judge(srcs, s) {
  const docs = [];
  for (const f of srcs) docs.push({ name: path.basename(f), read: await readFile(f) });
  const t = await S.table(docs, { rows: s.rows, only: s.only });
  const p = await save(t, S.summary(docs, { rows: s.rows }), s.kind, path.basename(srcs[0], '.docx'), s);
  const c = check(srcs, p, s);
  ok(c.same, `${srcs.map((x) => path.basename(x)).join(' + ')} ${JSON.stringify(s)}: ${JSON.stringify(c).slice(0, 2500)}`);
  if (s.kind === 'xlsx') { eq([c.hyperlinks, c.formulas, c.cell_kinds.other], [0, 0, 0], 'xlsx: no links, no formulas, every cell text, number or date'); eq(c.sheets.length, 2, 'two sheets'); }
  else eq(c.bom, s.bom !== false, 'byte order mark as chosen');
  return { t, c, p };
}
{
  let copies = 0, rows = 0, refused = 0;
  for (const [f, x] of Object.entries(EXP)) {
    const src = path.join(DEV, f);
    const r = await readFile(src);
    if (x.refuse) { eq(r.error && r.error.code, x.refuse, f + ': refused as ' + x.refuse); refused++; continue; }
    if (!r.marks.length) { const t = await S.table([{ name: f, read: r }], {}); eq(t.length, 0, f + ': no rows'); ok(S.fileNotes(r)[0].startsWith('no tracked changes'), f + ': said'); continue; }
    for (const s of SETTINGS) { const j = await judge([src], s); copies++; rows += j.c.rows_copy; }
  }
  const several = ['t01-body.docx', 't04-odd.docx', 't05-none-tracking-on.docx', 't03-stories.docx'].map((f) => path.join(DEV, f));
  for (const s of SETTINGS) { const j = await judge(several, s); copies++; rows += j.c.rows_copy; eq(j.t.header[0], 'File', 'File first with several files'); }
  lines.push(`copies: ${copies} under ${SETTINGS.length} choices (.xlsx/CSV, joined/one row per mark, all/only text, BOM on/off), ${rows} rows, every cell the same as check.py (Changes and Summary sheets); ${refused} refused for their reason`);
}

// ---------- what the table says (a few cells written out by hand) ----------
{
  const t1 = await S.table([{ name: 't01-body.docx', read: await readFile(path.join(DEV, 't01-body.docx')) }], {});
  const at = (r, h) => t1.rows[r][t1.header.indexOf(h)];
  eq([at(0, 'Type'), at(0, 'Changed text'), at(0, 'Context before'), at(0, 'Context after'), at(0, 'Heading path'), at(0, 'Paragraph')], ['Inserted', 'within 30 days ', 'The supplier shall deliver the goods ', 'of the order.', 'Service Agreement', 2], 't01 first row');
  const multi = t1.rows.findIndex((r) => r[t1.header.indexOf('Changed text')] === 'one year.¶계약은 자동으로 갱신된다.');
  ok(multi >= 0 && at(multi, 'Pieces') === 3, 't01 an insertion over two paragraphs is one row of 3 pieces, ¶ where the paragraph mark was');
  const mv = t1.rows.filter((r) => r[t1.header.indexOf('Move name')] === 'move1').map((r) => [r[t1.header.indexOf('No.')], r[t1.header.indexOf('Type')], r[t1.header.indexOf('Paired with (No.)')], r[t1.header.indexOf('Heading path')]]);
  eq(mv, [[9, 'Moved (from)', '10', 'Service Agreement > Obligations'], [10, 'Moved (to)', '9', 'Service Agreement > Obligations']], 't01 a move: two rows naming each other');
  const t4 = await S.table([{ name: 't04-odd.docx', read: await readFile(path.join(DEV, 't04-odd.docx')) }], {});
  eq(t4.header.includes('Date (UTC)'), true, 't04 a UTC column when a file has w16du:dateUtc');
  const notes = t4.rows.map((r) => r[t4.header.indexOf('Notes')]);
  for (const w of ['No author in the file', 'No date in the file', 'The date in the file is not a date; kept as written', 'Overlaps another tracked change', 'A move without a move name', 'The other half of this move is not in the file', 'Pictures and other objects', 'Text cut short']) ok(notes.some((x) => x.includes(w)), 't04 Notes: ' + w);
  const odd = t4.rows.find((r) => r[t4.header.indexOf('Changed text')] === 'odd date');
  eq(odd[t4.header.indexOf('Date (as stored)')], 'last Tuesday', 't04 a date that is not a date is kept as written');
  const off = t4.rows.find((r) => r[t4.header.indexOf('Changed text')] === 'offset');
  eq([off[t4.header.indexOf('Date (as stored)')], off[t4.header.indexOf('Date (UTC)')].text], ['2026-11-23T18:00:00+09:00', '2026-11-23 09:00:00'], 't04 the stored date unchanged, the UTC date beside it');
  const t3r = await readFile(path.join(DEV, 't03-stories.docx'));
  eq(S.fileNotes(t3r), ['tracked changes in the list definitions (numbering part), not listed: 1'], 't03 numbering definitions counted, said');
  eq(S.fileNotes(await readFile(path.join(DEV, 't04-odd.docx'))), ['insertions, deletions or moves around no text or object, not listed: 1', 'custom XML revision marks, not listed: 1'], 't04 what is not listed is said');
  eq(S.fileNotes(await readFile(path.join(DEV, 't05-none-tracking-on.docx'))), ['no tracked changes; Track Changes is turned on in the file; it has 2 comments'], 't05 no changes, said with Track Changes on and the comments');
  const t3 = await S.table([{ name: 't03.docx', read: t3r }], {});
  eq(t3.rows.map((r) => r[t3.header.indexOf('Where')]), ['Body', 'Body', 'Body', 'Body', 'Body', 'Body (text box)', 'Body', 'Body', 'Footnote', 'Endnote', 'Header', 'Footer', 'Comment', 'Styles'], 't03 where each change is');
  lines.push('cells by hand: context, heading path, paragraph, a change over two paragraphs, a move pair, UTC column, notes, file notes, where');
}

// ---------- 7: Page (as last saved, estimated) ----------
{
  const PG = path.join(tmp, 'pg');
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), PG, '--pages'], { stdio: 'ignore' });
  const PDIR = path.join(PG, 'pages'), PEXP = JSON.parse(fs.readFileSync(path.join(PDIR, 'expected.json'), 'utf8'));
  const report = py(['--marks', PDIR]);
  const pagesPy = new Map(execFileSync('python3', ['-I', path.join(ROOT, 'research/word-comments-to-excel/pages.py'), PDIR], { encoding: 'utf8' }).trim().split('\n').slice(1).map((l) => l.split(',')).map((x) => [x[0], x]));
  let right = 0, all = 0, kinds = new Set();
  for (const [f, x] of Object.entries(PEXP)) {
    const src = path.join(PDIR, f), b = new Uint8Array(fs.readFileSync(src));
    const r = await R.open(b);
    ok(!r.error, f + ': read');
    eq(r.marks.length, x.marks.length, f + ': marks');
    x.marks.forEach((e, i) => { const g = r.marks[i]; eq([g.kind, g.text, g.where, g.page], [e.kind, e.text, e.where, e.page], `${f} mark ${i + 1} (${e.kind} "${e.text}") page`); right++; all++; kinds.add(e.kind); });
    eq(r.pages, x.pages, f + ': page count and state');
    // the same count as Word Comments to Excel's reader (one shared part, src/word-pages.js) and pages.py
    const c = await WC.open(b);
    eq(c.pages, r.pages, f + ': page count = Word Comments to Excel\'s');
    const w = pagesPy.get(f);
    eq([String(r.pages.counted), String(r.pages.marks), r.pages.mode], [w[7], w[4], w[11]], f + ': page count = pages.py');
    ok(report[f] && report[f].same, f + ': check.py reads the same pages: ' + JSON.stringify(report[f] && report[f].diffs));
    for (const s of SETTINGS) await judge([src], s);
  }
  { const several = Object.keys(PEXP).map((f) => path.join(PDIR, f)); for (const s of SETTINGS) await judge(several, s); }
  // the made-up documents of 1-3 (no page marks, no stored count): the same count by both readers, Page empty
  for (const [f, x] of Object.entries(EXP)) {
    if (x.refuse) continue;
    const b = new Uint8Array(fs.readFileSync(path.join(DEV, f)));
    const r = await R.open(b), c = await WC.open(b);
    eq(c.pages, r.pages, f + ': page count = Word Comments to Excel\'s');
    ok(r.marks.every((m) => m.page === null), f + ': no page without a count to check');
  }
  // cells by hand: where the column is, what it holds, what the Summary sheet says
  const docs = [{ name: 'p01-pages.docx', read: await readFile(path.join(PDIR, 'p01-pages.docx')) }];
  const t = await S.table(docs, {});
  eq(t.header.slice(0, 3), ['No.', 'Page (as last saved, estimated)', 'Type'], 'Page after No.');
  const col = t.header.indexOf('Page (as last saved, estimated)');
  eq(t.rows.map((x) => x[col]), [1, 1, 2, 2, 2, 3, 4, 5, 5, 6, 7, 7, 7, 7, 7, 8, '', 8, 8, '', '', ''], 'p01: Page of each row (body by page; text box, footnote, header, style empty)');
  const sumLines = S.summaryRows(t, S.summary(docs));
  eq(sumLines.slice(-2), [['File', 'Page column'], ['p01-pages.docx', 'Page estimated from the page marks; the count agrees with the 8 pages Word stored']], 'Summary: the page state of each file');
  const mis = S.summary([{ name: 'p02.docx', read: await readFile(path.join(PDIR, 'p02-mismatch.docx')) }, { name: 'p03.docx', read: await readFile(path.join(PDIR, 'p03-no-count.docx')) }, { name: 't06.docx', read: await readFile(path.join(DEV, 't06-none.docx')) }, { name: 't01.docx', read: await readFile(path.join(DEV, 't01-body.docx')) }]);
  eq(mis.pages, [['p02.docx', 'Page left empty: the page marks and breaks give 8 pages, Word stored 9; the estimate cannot be trusted'], ['p03.docx', 'Page left empty: the file does not say how many pages Word counted, so the page marks (8 pages) cannot be checked'], ['t06.docx', 'No tracked changes'], ['t01.docx', 'Page left empty: the file holds no page marks from Word\'s last layout']], 'Summary: why Page is empty');
  // 1 page / N pages in every sentence that holds a count, and a 1-page file without marks never says "from the page marks"
  // (the words are src/word-pages.js's, shared with Word Comments to Excel)
  {
    const P = await import(path.join(ROOT, 'src/word-pages.js'));
    const said = (marks, stored, counted) => P.pageText({ mode: P.pageMode(marks, stored, counted), stored, counted, marks });
    eq(said(0, 1, 1), 'Page is 1 throughout the main text: Word stored 1 page when it last saved the file, and the file holds no page marks', 'stored 1, no marks: its own words');
    eq(said(2, 1, 1), 'Page estimated from the page marks; the count agrees with the 1 page Word stored', 'stored 1 with marks: from the marks, 1 page');
    eq(said(3, 2, 2), 'Page estimated from the page marks; the count agrees with the 2 pages Word stored', 'stored 2: 2 pages');
    eq(said(2, 3, 1), 'Page left empty: the page marks and breaks give 1 page, Word stored 3; the estimate cannot be trusted', 'mismatch, count 1: 1 page');
    eq(said(0, 1, 3), 'Page left empty: the page marks and breaks give 3 pages, Word stored 1; the estimate cannot be trusted', 'mismatch, count 3: 3 pages');
    eq(said(1, null, 1), 'Page left empty: the file does not say how many pages Word counted, so the page marks (1 page) cannot be checked', 'no count, count 1: 1 page');
    eq(said(4, null, 5), 'Page left empty: the file does not say how many pages Word counted, so the page marks (5 pages) cannot be checked', 'no count, count 5: 5 pages');
    for (const [marks, stored, counted] of [[0, 1, 1], [1, 1, 1], [2, 1, 1], [1, 2, 2], [9, 9, 9], [2, 3, 1], [0, 1, 2], [1, null, 1], [3, null, 4], [0, null, 1], [0, 4, 1]]) {
      const t = said(marks, stored, counted);
      ok(!/\b1 pages\b/.test(t) && !/\b([02-9]|\d\d+) page\b/.test(t) && !/\{/.test(t), `marks ${marks}, stored ${stored}, counted ${counted}: number and noun agree, no placeholder left: ${t}`);
      ok(marks > 0 || !/from the page marks|the page marks \(/.test(t), `marks ${marks}, stored ${stored}, counted ${counted}: no marks, so no estimate from them: ${t}`);
    }
  }
  // the notes above the table, made by the page's own code (src/tools/word-tracked-changes-to-excel.js pageNote with its strings): 1 page / N pages
  {
    // (cut out of the page's file as written there, with its num and common.js fmt, as tests/hostile-seeds/limits.mjs
    // pageCode does; not imported from there, so a data folder that helper reads does not bring this test into its scope)
    const { definitionOf } = await import('./source-cut.mjs');
    const P = await import(path.join(ROOT, 'src/word-pages.js')), { TOOLS, UI } = await import(path.join(ROOT, 'tools.mjs'));
    const page = fs.readFileSync(path.join(ROOT, 'src/tools/word-tracked-changes-to-excel.js'), 'utf8'), common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8');
    const T = { ...UI.en, ...TOOLS.find((t) => t.id === 'word-tracked-changes-to-excel').strings.en };
    const body = [definitionOf(common, 'fmt'), definitionOf(page, 'num'), definitionOf(page, 'pageNote')].map((d) => d.replace(/^export /, '')).join('\n');
    const pc = { T, pageNote: new Function('pagesWord', body + '\nreturn pageNote;')(P.pagesWord) };
    const note = (key, counted, stored) => pc.pageNote(pc.T[key], { counted, stored });
    eq(note('wtPagesOff', 1, 3), 'Page is empty: counting the page marks and breaks gives 1 page, but the file says Word counted 3, so the estimate is not trusted and is not used.', 'screen, mismatch, count 1: 1 page');
    eq(note('wtPagesOff', 3, 1), 'Page is empty: counting the page marks and breaks gives 3 pages, but the file says Word counted 1, so the estimate is not trusted and is not used.', 'screen, mismatch, count 3: 3 pages');
    eq(note('wtPagesUnchecked', 1, null), 'Page is empty: the page marks give 1 page, but the file does not say how many pages Word counted, so there is no count to check them against and they are not used.', 'screen, no count, count 1: 1 page');
    eq(note('wtPagesUnchecked', 1234, null), 'Page is empty: the page marks give 1,234 pages, but the file does not say how many pages Word counted, so there is no count to check them against and they are not used.', 'screen, no count, count 1,234: pages, number as the page writes it');
    for (const [k, n, st] of [['wtPagesOff', 1, 2], ['wtPagesOff', 2, 1], ['wtPagesOff', 10, 9], ['wtPagesUnchecked', 1, null], ['wtPagesUnchecked', 2, null]]) {
      const t = note(k, n, st);
      ok(!/\b1 pages\b/.test(t) && !/\b([02-9]|\d\d+) page\b/.test(t) && !/\{/.test(t), `screen ${k} ${n}/${st}: number and noun agree, no placeholder left: ${t}`);
    }
  }
  // the judge reports a wrong page
  let caught = 0;
  for (const [what, brk] of [['a page one off', (x) => { x.rows[2][col] = 3; }], ['a page left out', (x) => { x.rows[0][col] = ''; }], ['a page where there is none', (x) => { x.rows[16][col] = 8; }]]) {
    for (const kind of ['xlsx', 'csv']) {
      const b = { ...t, rows: t.rows.map((x) => x.slice()) }; brk(b);
      const p = await save(b, S.summary(docs), kind, 'broken-page');
      ok(!check([path.join(PDIR, 'p01-pages.docx')], p).same, `judge must report: ${what} (${kind})`); caught++;
    }
  }
  lines.push(`pages: ${Object.keys(PEXP).length} documents (page marks and Word's count; marks without a count or with a count that differs; 1 page; explicit page starts only), ${all} changes of ${kinds.size} kinds, page reader ${right}/${all} on the page the generator put them (empty where the count cannot be checked or the change is outside the body), check.py the same; page counts = Word Comments to Excel's reader and pages.py; judge reported ${caught}/6 broken pages`);
}

// ---------- 5a: a file saved by Word (public test file of Apache POI, Apache-2.0: fixtures/public-samples/docx-tracked-changes) ----------
// the counts per kind were made by research/word-tracked-changes-to-excel/check.py and the page's reader apart, and agree
{
  const f = path.join(ROOT, '../fixtures/public-samples/docx-tracked-changes/delins.docx');
  eq(createHash('sha256').update(fs.readFileSync(f)).digest('hex'), '7ecad102602586be7f1371f117fc567ea47f3ed0ca703b353e003002f1ff8d3f', 'delins.docx is the file recorded in its SOURCES.md');
  const r = await readFile(f);
  const per = (marks) => { const c = {}; for (const m of marks) c[m.kind] = (c[m.kind] || 0) + 1; return c; };
  const WANT = { ins: 13, del: 2, delMark: 2, insMark: 13, rPr: 38, markRPr: 8 };
  eq(per(r.marks), WANT, 'delins.docx: marks per kind (page reader)');
  eq(new Set(r.marks.map((m) => m.group)).size, 45, 'delins.docx: 45 changes when pieces are joined');
  eq(r.trackOn, true, 'delins.docx: Track Changes on');
  const pyc = JSON.parse(execFileSync('python3', ['-I', '-B', '-c', 'import sys,json,collections; sys.path.insert(0, sys.argv[1]); import check; d = check.read_doc(sys.argv[2]); print(json.dumps([dict(collections.Counter(m["kind"] for m in d["marks"])), len({m["group"] for m in d["marks"]})]))', RES, f], { encoding: 'utf8' }));
  eq(pyc, [WANT, 45], 'delins.docx: check.py reads the same counts');
  for (const s of [SETTINGS[0], SETTINGS[1], SETTINGS[2]]) await judge([f], s);
  // Word stored 1 page and the body holds no page marks: every change in it is on page 1, by both readers
  eq([r.pages.mode, r.pages.stored, r.pages.counted], ['estimated', 1, 1], 'delins.docx: Page given (Word stored 1 page)');
  ok(r.marks.every((m) => m.page === 1), 'delins.docx: every change on page 1');
  { // what the Summary says for it: no page marks were used, so it does not say it estimated from them, nor "1 pages"
    const line = S.summary([{ name: 'delins.docx', read: r }]).pages[0][1];
    eq([r.pages.marks, line], [0, 'Page is 1 throughout the main text: Word stored 1 page when it last saved the file, and the file holds no page marks'], 'delins.docx: the Summary line of a 1-page file without marks');
    ok(!/from the page marks/.test(line) && !/\b1 pages\b/.test(line), 'delins.docx: no "from the page marks", no "1 pages": ' + line);
  }
  eq((await WC.open(new Uint8Array(fs.readFileSync(f)))).pages, r.pages, 'delins.docx: page count = Word Comments to Excel\'s');
  lines.push('a file saved by Word (fixtures/public-samples/docx-tracked-changes/delins.docx): ' + Object.entries(WANT).map(([k, v]) => `${k} ${v}`).join(', ') + ', 45 changes, by both readers; 3 copies the same as check.py');
}

// ---------- 5: files Word for Mac ships with (written by Word; none holds a tracked change) ----------
{
  const app = process.env.WT_WORD_APP || '/Applications/Microsoft Word.app';
  if (fs.existsSync(app)) {
    const found = [];
    const walk = (d) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of list) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(docx|dotx|docm|dotm)$/i.test(e.name)) found.push(p); } };
    walk(path.join(app, 'Contents/Resources'));
    let read = 0, marks = 0;
    const modes = {};
    for (const p of found) {
      const b = new Uint8Array(fs.readFileSync(p)), r = await R.open(b); ok(!r.error, p + ': read ' + JSON.stringify(r.error)); read++; marks += r.error ? 0 : r.marks.length;
      // the page count of these files written by Word = Word Comments to Excel's (the shared src/word-pages.js)
      const c = await WC.open(b); if (!r.error && !c.error) { eq(r.pages, c.pages, p + ': page count = Word Comments to Excel\'s'); modes[r.pages.mode] = (modes[r.pages.mode] || 0) + 1; }
    }
    eq(marks, 0, 'files Word ships with: no tracked changes found');
    // check.py on the same files (a separate reader): 0 too
    const chunk = 60; let pyMarks = 0;
    for (let i = 0; i < found.length; i += chunk) {
      const out = execFileSync('python3', ['-I', '-B', '-c', 'import sys,json; sys.path.insert(0, sys.argv[1]); import check; print(json.dumps([len(check.read_doc(p)["marks"]) for p in sys.argv[2:]]))', RES, ...found.slice(i, i + chunk)], { encoding: 'utf8', timeout: 600000 });
      pyMarks += JSON.parse(out).reduce((a, b) => a + b, 0);
    }
    eq(pyMarks, 0, 'files Word ships with: check.py finds none either');
    lines.push(`files Word for Mac ships with (${path.basename(app)}): ${read} read without an error, 0 tracked changes by both readers; page count the same as Word Comments to Excel's on every one (${Object.entries(modes).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  } else lines.push('files Word for Mac ships with: not on this computer, not checked');
}

// ---------- 6: time ----------
{
  const bytes = {};
  const fileOf = (k) => {
    if (!bytes[k]) { const d = path.join(tmp, 'big' + k); execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), d, '--big', String(k)], { stdio: 'ignore' }); bytes[k] = new Uint8Array(fs.readFileSync(path.join(d, `big-${k}.docx`))); }
    return bytes[k];
  };
  const r = await R.open(fileOf(20000));
  eq(r.marks.length, 40000, 'big-20000: every mark');
  const t = await linear(ok, { name: 'reading time 2,000 -> 20,000 paragraphs of changes', make: (k) => { const b = fileOf(k); return () => R.open(b); }, sizes: [2000, 20000], ratio: 25, cap: 150000 });
  lines.push(`reading time: 4,000 marks ${t.a.toFixed(0)} ms, 40,000 marks ${t.b.toFixed(0)} ms of processor time (ratio ${t.ratio.toFixed(1)}; 10 would be in proportion)`);
  // the main thread: table and CSV, rows and cell length
  const fake = (k, len) => ({ name: 'x.docx', read: { trackOn: false, counts: { comments: 0, notListed: 0, numberingDefs: 0, emptyMarks: 0, stylesUnread: 0 }, marks: Array.from({ length: k }, (_, i) => ({ kind: i % 2 ? 'del' : 'ins', author: 'A', dateRaw: '2026-11-20T09:15:00Z', dateUtc: null, id: String(i), text: '-' + '1,'.repeat(len) + 'x"\n', before: '', now: '', ctxBefore: '=' .repeat(Math.min(len, 40)), ctxAfter: '', where: 'body', para: i, heading: '', name: null, group: i, flags: [] })) } });
  const work = (d) => async () => { const tb = await S.table(d, {}); await S.csvBlob(tb); S.summary(d); };
  const rows = await linear(ok, { name: 'main thread: marks 2,000 -> 20,000', make: (k) => work([fake(k, 500)]), sizes: [2000, 20000], ratio: 25 });
  const cell = await linear(ok, { name: 'main thread: text length 10,000 -> 100,000', make: (len) => work([fake(200, len)]), sizes: [10000, 100000], ratio: 25 });
  lines.push(`main thread (table, CSV, summary): marks 2,000 -> 20,000 ${rows.a.toFixed(0)} -> ${rows.b.toFixed(0)} ms (ratio ${rows.ratio.toFixed(1)}), text length 10,000 -> 100,000 ${cell.a.toFixed(0)} -> ${cell.b.toFixed(0)} ms (ratio ${cell.ratio.toFixed(1)})`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`WORD CHANGES NODE OK (${n} checks)`);
