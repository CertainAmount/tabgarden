// Word Comments to Excel in Node: src/docx/ must be the docx engine's zip.js and xml.js unchanged; then every made-up
// test file (research/word-comments-to-excel/make_samples.py) is read, written as .xlsx and CSV under every choice, and
// each copy is judged by research/word-comments-to-excel/check.py, a separate reader on Python's zipfile and
// ElementTree. The judge is first given broken copies and must report each one. Refused files must be refused for
// their reason. Public documents (the docx engine's samples, when present in WC_PUBLIC) are judged too.
// Timing: reading time against the number of comments (2,000 and 20,000) must grow about linearly.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, '../engines/docx/src');
const RES = path.join(ROOT, 'research/word-comments-to-excel');
const R = await import(path.join(ROOT, 'src/word-comments-read.js'));
const S = await import(path.join(ROOT, 'src/word-comments-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

// ---------- the ZIP and XML readers are the engine's, byte for byte ----------
for (const f of ['zip.js', 'xml.js']) eq(fs.readFileSync(path.join(ROOT, 'src/docx', f)).equals(fs.readFileSync(path.join(ENGINE, f))), true, `src/docx/${f} = engines/docx/src/${f}`);
eq(fs.readdirSync(path.join(ROOT, 'src/docx')).sort(), ['xml.js', 'zip.js'], 'src/docx holds only the two copies');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-wc-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const check = (srcs, copy, { view = 'flat', hide = false } = {}) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, ...(hide ? ['--hide'] : []), ...srcs], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const readFile = async (f) => R.open(new Uint8Array(fs.readFileSync(f)));
let saved = 0;
async function save(t, sum, kind, stem, bom = true) {
  const p = path.join(OUT, `${stem}-${saved++}.${kind}`);
  const blob = kind === 'xlsx' ? await S.xlsxBlob(t, sum, { fflate, name: stem }) : S.csvBlob(t, { bom }).blob;
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return p;
}
const SETTINGS = [
  { kind: 'xlsx', view: 'flat', hide: false },
  { kind: 'csv', view: 'thread', hide: false },
  { kind: 'xlsx', view: 'thread', hide: true },
  { kind: 'csv', view: 'flat', hide: true, bom: false },
];
async function judge(srcs, s) {
  const docs = [];
  for (const f of srcs) { const r = await readFile(f); ok(!r.error, f + ': read ' + JSON.stringify(r.error)); docs.push({ name: path.basename(f), read: r }); }
  const t = S.table(docs, { view: s.view, hideResolved: s.hide });
  if (!t.length) return null;
  const p = await save(t, S.summary(docs), s.kind, path.basename(srcs[0], '.docx'), s.bom !== false);
  const c = check(srcs, p, s);
  ok(c.same, `${srcs.map((x) => path.basename(x)).join(' + ')} ${JSON.stringify(s)}: ${JSON.stringify(c).slice(0, 2000)}`);
  if (s.kind === 'xlsx') { eq([c.hyperlinks, c.formulas, c.cell_kinds.other], [0, 0, 0], 'xlsx: no links, no formulas, every cell text, number or date'); eq(c.sheets.length, 2, 'two sheets'); }
  else eq(c.bom, s.bom !== false, 'byte order mark as chosen');
  return { t, c, p };
}

// ---------- the judge reports broken copies ----------
{
  const f = path.join(DEV, 'c01-thread-headings.docx');
  const r = await readFile(f);
  const docs = [{ name: 'c01-thread-headings.docx', read: r }];
  const good = S.table(docs, {});
  const breakers = [
    ['an author changed', (t) => { t.rows[0][2] = 'Someone else'; }],
    ['a row left out', (t) => { t.rows.pop(); t.length--; }],
    ['a page number off by one', (t) => { t.rows[1][1] += 1; }],
    ['a commented passage cut', (t) => { t.rows[0][7] = t.rows[0][7].slice(0, 3); }],
    ['resolved flipped', (t) => { t.rows[2][11] = 'yes'; }],
    ['a reply parent changed', (t) => { t.rows[3][9] = 2; }],
    ['a date moved an hour', (t) => { t.rows[0][4] = t.rows[0][4].replace(' 09:', ' 10:'); t.rows[0][5] = { ...t.rows[0][5], date: t.rows[0][5].date + 1 / 24, text: t.rows[0][5].text.replace(' 00:', ' 01:') }; }],
    ['heading path dropped', (t) => { t.rows[1][8] = ''; }],
  ];
  let caught = 0;
  for (const [what, brk] of breakers) {
    for (const kind of ['xlsx', 'csv']) {
      const t = { ...good, rows: good.rows.map((x) => x.map((c) => (c && typeof c === 'object' ? { ...c } : c))) };
      brk(t);
      const p = await save(t, S.summary(docs), kind, 'broken');
      const c = check([f], p);
      ok(!c.same, `judge must report: ${what} (${kind})`);
      caught++;
    }
  }
  lines.push(`judge: ${caught}/${breakers.length * 2} broken copies reported (${breakers.map((b) => b[0]).join(', ')})`);
}

// ---------- every made-up file, every setting ----------
{
  let copies = 0, rows = 0;
  for (const [f, x] of Object.entries(EXP)) {
    const src = path.join(DEV, f);
    const r = await readFile(src);
    if (x.refuse) { eq(r.error && r.error.code, x.refuse, f + ': refused as ' + x.refuse); continue; }
    eq(r.comments.length, x.comments, f + ': comments');
    if (x.pages) eq(r.pages.mode, x.pages, f + ': page mode');
    for (const s of SETTINGS) { const j = await judge([src], s); if (j) { copies++; rows += j.c.rows_copy; } }
  }
  // several files in one table
  const two = ['c01-thread-headings.docx', 'c04-ranges-stories.docx', 'c05-odd-values.docx'].map((f) => path.join(DEV, f));
  for (const s of SETTINGS) { const j = await judge(two, s); copies++; rows += j.c.rows_copy; eq(j.t.header[0], 'File', 'File first with several files'); }
  lines.push(`made-up files: ${copies} copies under 4 settings (xlsx/csv, flat/thread, resolved kept/left out, BOM on/off), ${rows} rows, all the same as check.py; ${Object.values(EXP).filter((x) => x.refuse).length} refused for their reason`);
}

// ---------- what the made-up files must give (by hand, from the spec) ----------
{
  const c1 = await readFile(path.join(DEV, 'c01-thread-headings.docx'));
  eq(c1.comments.map((c) => c.page), [1, 2, 2, 3, 3], 'c01 pages from the marks');
  eq(c1.comments.map((c) => c.heading), ['Introduction', 'Introduction > Costs', 'Introduction > Costs', 'Plans', 'Plans > Detail'], 'c01 heading paths (a style based on Heading 2 is a heading)');
  eq(c1.comments[1].text, 'Two points:\n• source the 12 percent\n• compare with last year\ntab\there\nnew line', 'c01 paragraphs, list items, tab and line break kept');
  eq([c1.comments[3].parent, c1.comments[3].depth, c1.comments[3].resolved, c1.comments[0].done], [1, 1, true, true], 'c01 reply to No. 1, resolved with its thread');
  eq([c1.comments[0].date.text, c1.comments[0].dateUtc.text], ['2026-11-30 09:15:00', '2026-11-30 00:15:00'], 'c01 date as stored and UTC from commentsExtensible');
  const c2 = await readFile(path.join(DEV, 'c02-no-marks.docx'));
  eq(c2.comments.map((c) => c.page), [null, null, null, null, null], 'c02 no marks: Page empty');
  const c3 = await readFile(path.join(DEV, 'c03-marks-mismatch.docx'));
  eq([c3.pages.counted, c3.pages.stored, c3.pages.mode, c3.comments.map((c) => c.page)], [4, 6, 'mismatch', [null, null, null]], 'c03 explicit breaks and the mark give 4, Word stored 6: Page left empty');
  ok(c3.comments.every((c) => c.flags.includes('page-mismatch')), 'c03 every row says why Page is empty');
  {
    const t = S.table([{ name: 'c03.docx', read: c3 }], {});
    eq(t.rows[0][t.header.indexOf('Notes')], 'Page left empty: the page marks and breaks give 4 pages, Word stored 6; the estimate cannot be trusted', 'c03 Notes names both counts');
    eq(S.summary([{ name: 'c03.docx', read: c3 }]).pages, [['c03.docx', 'Page left empty: the page marks and breaks give 4 pages, Word stored 6; the estimate cannot be trusted']], 'c03 Summary line');
  }
  const c9 = await readFile(path.join(DEV, 'c09-review-fixes.docx'));
  eq([c9.pages.stored, c9.pages.counted, c9.pages.mode, c9.comments.map((c) => c.page)], [1, 3, 'mismatch', [null, null, null]], 'c09 Word stored 1 page, explicit breaks make 3: Page left empty (review 1)');
  { // c08: Word stored 1 page and the file holds no page marks: Page 1, and the Summary does not say it came from marks
    const c8 = await readFile(path.join(DEV, 'c08-other-prefix.docx'));
    eq([c8.pages.mode, c8.pages.stored, c8.pages.counted, c8.pages.marks, c8.comments.map((c) => c.page)], ['estimated', 1, 1, 0, [1]], 'c08 Word stored 1 page, no marks: Page 1');
    const line = S.summary([{ name: 'c08.docx', read: c8 }]).pages[0][1];
    eq(line, 'Page is 1 throughout the main text: Word stored 1 page when it last saved the file, and the file holds no page marks', 'c08 Summary line of a 1-page file without marks');
    ok(!/from the page marks/.test(line) && !/\b1 pages\b/.test(line), 'c08: no "from the page marks", no "1 pages": ' + line);
  }
  // the notes above the table, made by the page's own code (src/tools/word-comments-to-excel.js pageNote with its strings): 1 page / N pages
  {
    // (cut out of the page's file as written there, with its num and common.js fmt, as tests/hostile-seeds/limits.mjs
    // pageCode does; not imported from there, so a data folder that helper reads does not bring this test into its scope)
    const { definitionOf } = await import('./source-cut.mjs');
    const P = await import(path.join(ROOT, 'src/word-pages.js')), { TOOLS, UI } = await import(path.join(ROOT, 'tools.mjs'));
    const page = fs.readFileSync(path.join(ROOT, 'src/tools/word-comments-to-excel.js'), 'utf8'), common = fs.readFileSync(path.join(ROOT, 'src/common.js'), 'utf8');
    const T = { ...UI.en, ...TOOLS.find((t) => t.id === 'word-comments-to-excel').strings.en };
    const body = [definitionOf(common, 'fmt'), definitionOf(page, 'num'), definitionOf(page, 'pageNote')].map((d) => d.replace(/^export /, '')).join('\n');
    const pc = { T, pageNote: new Function('pagesWord', body + '\nreturn pageNote;')(P.pagesWord) };
    const note = (key, counted, stored) => pc.pageNote(pc.T[key], { counted, stored });
    eq(note('wcPagesOff', 1, 3), 'Page is empty: counting the page marks and breaks gives 1 page, but the file says Word counted 3, so the estimate cannot be trusted and is not used. The saved copy says the same in Notes.', 'screen, mismatch, count 1: 1 page');
    eq(note('wcPagesOff', 3, 1), 'Page is empty: counting the page marks and breaks gives 3 pages, but the file says Word counted 1, so the estimate cannot be trusted and is not used. The saved copy says the same in Notes.', 'screen, mismatch, count 3: 3 pages');
    eq(note('wcPagesUnchecked', 1, null), 'Page is empty: the file does not say how many pages Word counted, so the page marks (1 page) cannot be checked and are not used.', 'screen, no count, count 1: 1 page');
    eq(note('wcPagesUnchecked', 1234, null), 'Page is empty: the file does not say how many pages Word counted, so the page marks (1,234 pages) cannot be checked and are not used.', 'screen, no count, count 1,234: pages, number as the page writes it');
    for (const [k, n, st] of [['wcPagesOff', 1, 2], ['wcPagesOff', 2, 1], ['wcPagesOff', 10, 9], ['wcPagesUnchecked', 1, null], ['wcPagesUnchecked', 2, null]]) {
      const t = note(k, n, st);
      ok(!/\b1 pages\b/.test(t) && !/\b([02-9]|\d\d+) page\b/.test(t) && !/\{/.test(t), `screen ${k} ${n}/${st}: number and noun agree, no placeholder left: ${t}`);
    }
  }
  eq(S.summary([{ name: 'c09.docx', read: c9 }]).pages, [['c09.docx', 'Page left empty: the page marks and breaks give 3 pages, Word stored 1; the estimate cannot be trusted']], 'c09 Summary line: breaks named, not only marks');
  eq(c9.comments.map((c) => c.heading), ['Numbered heading > Sub by style id', 'Numbered heading > Sub by style id > Sub by name', 'Numbered heading > Sub by style id > Sub by name'], 'c09 numbered heading without a list mark (review 2); built-in heading styles by id and by name (review 9)');
  eq(c9.comments[1].flags.includes('placeholder'), true, 'c09 placeholder comment kept and noted (review 6)');
  eq(c9.comments[2].text, 'Chart [picture: A bar chart of costs][picture] and x=1\nA1\tB1 B1 more\nA2\tB2', 'c09 picture with its description, VML picture, symbol left out, equation text, table rows and cells (review 7)');
  ok(c9.comments[2].flags.includes('comment-objects') && c9.comments[2].flags.includes('comment-symbols'), 'c09 what was replaced or left out is noted');
  eq([c9.comments[0].date.text, c9.comments[0].dateUtc.text, c9.comments[0].dateUtc.time], ['2026-12-01', '2026-12-01', false], 'c09 a date without a time stays without one (review 5)');
  {
    const t = S.table([{ name: 'c05.docx', read: await readFile(path.join(DEV, 'c05-odd-values.docx')) }], {});
    const d = t.header.indexOf('Date (as stored)');
    ok(t.rows.some((r) => r[d] === '2026-12-01 10:02:00 +09:00'), 'c05 the offset stays in Date (as stored), a text cell (review 5)');
  }
  const c4 = await readFile(path.join(DEV, 'c04-ranges-stories.docx'));
  const by = Object.fromEntries(c4.comments.map((c) => [c.id, c]));
  eq([by[0].anchor, by[1].anchor, by[2].anchor, by[3].anchor], ['one two', 'two three', 'Outer inner outer', 'inner'], 'c04 overlapping and nested ranges');
  eq([by[4].where, by[4].page, by[5].where, by[5].page, by[6].where, by[10].where], ['table', 2, 'box', null, 'footnote', 'header'], 'c04 table (marks in two cells count once), text box, footnote, header');
  eq([by[7].anchor, by[7].flags], ['', ['no-range']], 'c04 reference only');
  eq([by[8].anchor, by[8].flags], ['kept added end', ['deleted-text', 'inserted-text']], 'c04 tracked changes: deleted text left out, inserted kept');
  eq(by[9].flags, ['on-deleted', 'deleted-text'], 'c04 a comment on deleted text');
  const c5 = await readFile(path.join(DEV, 'c05-odd-values.docx'));
  eq([c5.orphanMarks, c5.duplicateIds, c5.cycles], [1, 1, 1], 'c05 orphan mark, duplicate id, reply loop counted');
  eq(c5.comments.at(-1).flags, ['not-in-document'], 'c05 a comment anchored nowhere is kept, last');
  eq(c5.comments.find((c) => c.id === '2').date.text, '2026-12-01 10:02:00 +09:00', 'c05 a date with an offset is kept as written');
  eq(c5.comments.find((c) => c.id === '1').flags, ['no-author', 'date-unread', 'page-no-marks'], 'c05 empty author and unreadable date said');
  const c8 = await readFile(path.join(DEV, 'c08-other-prefix.docx'));
  eq([c8.comments[0].anchor, c8.comments[0].page], ['x', 1], 'c08 other namespace prefix; one stored page and a count of one give page 1');
  lines.push('made-up files: pages, headings, text, replies, dates, ranges, stories, tracked changes and odd values as the spec says');
}

// ---------- reading time grows linearly with the number of comments ----------
// tests/timing.mjs: the smallest of 3 runs at 2,000 and 20,000 comments, taken the same moment; 10 times the comments
// may take at most 25 times as long (square would be 100); 150,000 ms at 20,000 only as a ceiling for a run that hangs
{
  const paths = {}, bytes = {};
  const fileOf = (k) => {
    if (!bytes[k]) {
      execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), path.join(tmp, 'big' + k), '--big', String(k)], { stdio: 'ignore' });
      paths[k] = path.join(tmp, 'big' + k, `big-${k}.docx`); bytes[k] = new Uint8Array(fs.readFileSync(paths[k]));
    }
    return bytes[k];
  };
  for (const k of [2000, 20000]) {
    const r = await R.open(fileOf(k));
    eq(r.comments.length, k, `big-${k}: every comment`);
    if (k === 20000) {
      const j = await judge([paths[k]], { kind: 'xlsx', view: 'thread', hide: false });
      ok(j.c.rows_copy === k, 'big: all rows');
    }
  }
  const t = await linear(ok, { name: 'reading time 2,000 -> 20,000 comments', make: (k) => { const b = fileOf(k); return () => R.open(b); }, sizes: [2000, 20000], ratio: 25, cap: 150000 });
  lines.push(`reading time: 2,000 comments ${t.a.toFixed(0)} ms, 20,000 comments ${t.b.toFixed(0)} ms (ratio ${t.ratio.toFixed(1)}; 10 would be linear)`);
}

// ---------- what runs on the page's main thread (the table, the CSV, the formula count) grows linearly too ----------
// (tests/timing.mjs, 10 times the rows or the cell length: at most 25 times as long)
{
  const fake = (n, len) => ({ name: 'x.docx', read: { pages: { mode: 'estimated', counted: 1, stored: 1 }, comments: Array.from({ length: n }, (_, i) => ({ no: i + 1, page: 1, author: 'A', initials: '', date: null, dateRaw: '', dateUtc: null, text: '-' + '1,'.repeat(len) + 'x"\n', anchor: '='.repeat(len), heading: '', parent: i ? i : null, depth: i ? 1 : 0, resolved: false, para: 1, where: 'body', flags: [] })) } });
  const work = (d) => () => { const t = S.table(d, { view: 'thread' }); S.csvBlob(t); S.summary(d); };
  const rows = await linear(ok, { name: 'main thread: rows 2,000 -> 20,000', make: (n) => work([fake(n, 1000)]), sizes: [2000, 20000], ratio: 25 });
  const cell = await linear(ok, { name: 'main thread: cell length 10,000 -> 100,000', make: (len) => work([fake(200, len)]), sizes: [10000, 100000], ratio: 25 });
  lines.push(`main thread (table, CSV, formula count; replies under their comment; cells like "-1,1,1,…x"): rows 2,000 -> 20,000 ${rows.a.toFixed(0)} -> ${rows.b.toFixed(0)} ms (ratio ${rows.ratio.toFixed(1)}), cell length 10,000 -> 100,000 ${cell.a.toFixed(0)} -> ${cell.b.toFixed(0)} ms (ratio ${cell.ratio.toFixed(1)})`);
}

// ---------- public documents (the docx engine's samples), when a folder of them is given ----------
if (process.env.WC_PUBLIC && fs.existsSync(process.env.WC_PUBLIC)) {
  const dir = process.env.WC_PUBLIC;
  const tsv = fs.readFileSync(path.join(ROOT, '../engines/docx/measure/samples.tsv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split('\t')[0]);
  let read = 0, withComments = 0, rows = 0, pageAgree = 0, pagesCsv = [];
  const want = new Map(fs.readFileSync(path.join(RES, 'public-pages.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',')).map((x) => [x[0], x]));
  for (const f of tsv) {
    const p = path.join(dir, f); if (!fs.existsSync(p)) continue;
    const r = await readFile(p);
    ok(!r.error, f + ': read');
    read++;
    // the page count of the page's walk = the measurement script's (research/word-comments-to-excel/pages.py)
    const w = want.get(f);
    if (w) { eq(String(r.pages.counted), w[7], f + ': counted pages = pages.py est_combined'); eq(String(r.pages.marks), w[4], f + ': marks = pages.py lrpb'); eq(r.pages.mode, w[11], f + ': Page column = pages.py page_column'); pageAgree++; if (r.pages.mode === 'estimated') pagesCsv.push(f); }
    if (r.comments.length) {
      withComments++;
      for (const s of SETTINGS.slice(0, 2)) { const j = await judge([p], s); rows += j.c.rows_copy; }
    }
  }
  lines.push(`public documents: ${read} read, page count and Page column state of the walk = pages.py on ${pageAgree} (Page given for ${pagesCsv.length}), ${withComments} with comments judged (${rows} rows)`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`WORD COMMENTS NODE OK (${n} checks)`);
