// Export Excel Comments in Node: every made-up workbook (research/export-excel-comments/make_samples.py) is read by
// src/excel-comments-read.js, and the rows are judged by research/export-excel-comments/check.py, a second reader on
// Python's zipfile and ElementTree (nothing shared), and against expected.json (what make_samples.py put in). The six
// workbooks saved by Excel in fixtures/public-samples/xlsx-comments are judged the same way. Each table is
// then written as .xlsx and CSV under the choices and judged by check.py out cell by cell; the judge is first given
// broken copies and must report each one. Then: refusals and the page's sentences for them, the sentences the page
// gives about a file all on the Summary sheet (the page's own notesFor, run here), the formula-like cells counted,
// dates, cell references, and the reading time against the number of comments (tests/timing.mjs).
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { linear, cpu } from './timing.mjs';
import { pageCode } from './hostile-seeds/limits.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/export-excel-comments');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/xlsx-comments');
const R = await import(path.join(ROOT, 'src/excel-comments-read.js'));
const S = await import(path.join(ROOT, 'src/excel-comments-sheet.js'));
const fflate = await import(path.join(ROOT, 'node_modules/fflate/esm/index.mjs'));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];
const py = (args) => spawnSync('python3', ['-I', path.join(RES, 'check.py'), ...args], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ec-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const bytes = (f) => new Uint8Array(fs.readFileSync(f));

// ---------- the reader against expected.json and the second reader ----------
{
  execFileSync(process.execPath, [path.join(RES, 'run.mjs'), DEV], { stdio: 'ignore' });
  const j = py(['read', DEV]);
  eq(j.status, 0, 'check.py read (made-up workbooks):\n' + j.stdout + j.stderr);
  const rows = Object.values(EXP).reduce((a, e) => a + (e.rows ? e.rows.length : 0), 0);
  ok(rows >= 60, 'the made-up workbooks hold 60 rows or more: ' + rows);
  lines.push(`made-up workbooks: ${Object.keys(EXP).length}, ${rows} rows; the page's reader, check.py and expected.json agree on every field (${j.stdout.trim().split('\n').pop()})`);
}
{ // workbooks saved by Excel (public-samples/xlsx-comments): the page's reader against check.py
  const out = path.join(tmp, 'pub.json');
  execFileSync(process.execPath, [path.join(RES, 'run.mjs'), PUB, out], { stdio: 'ignore' });
  const j = py(['vs', PUB, out]);
  eq(j.status, 0, 'check.py vs (public-samples/xlsx-comments):\n' + j.stdout + j.stderr);
  const got = JSON.parse(fs.readFileSync(out, 'utf8'));
  const rows = Object.values(got).reduce((a, x) => a + (x.rows ? x.rows.length : 0), 0);
  eq([Object.keys(got).length, rows], [6, 25], 'six workbooks saved by Excel, 25 rows');
  // the one with a threaded comment: its placeholder note left out, the thread and its reply kept
  const t = got['closedxml-ThreadedComment.xlsx'];
  eq([t.rows.map((r) => r.type), t.counts.placeholder], [['Comment', 'Reply'], 1], 'Excel’s placeholder note left out, thread and reply kept');
  ok(t.rows.every((r) => /^\d{4}-\d\d-\d\dT/.test(r.date)), 'threaded comments keep their dates as stored');
  // the notes Excel wrote with "Name:" first: the name line taken off (17 of the 20 notes; the other 3 have no name line)
  const stripped = Object.values(got).reduce((a, x) => a + (x.counts ? x.counts.strippedAuthor : 0), 0);
  eq(stripped, 20, 'name lines taken off the notes saved by Excel');
  lines.push(`public-samples/xlsx-comments: 6 workbooks saved by Excel, 25 rows, check.py agrees on every field; 1 placeholder note left out, ${stripped} name lines taken off`);
}

// ---------- refusals, each with the page's sentence ----------
const page = await pageCode('export-excel-comments', ['mib', 'KIND', 'WHY', 'limitWords', 'why'], { LIMITS: R.LIMITS, QUIET: 120000, MAX_FILES: 100 });
{
  const WANT = {
    'r-empty.xlsx': /^r-empty\.xlsx is empty \(0 bytes\)\.$/,
    'r-protected.xlsx': /protected with a password to open/,
    'r-old.xls': /is an Excel 97–2003 workbook \(\.xls\), which this page does not read\. Open it in Excel, save it as an Excel Workbook \(\.xlsx\)/,
    'r-cut.xlsx': /damaged or cut off/,
    'r-binary.xlsb': /is an Excel binary workbook \(\.xlsb\), which this page does not read\. Open it in Excel, save it as an Excel Workbook/,
    'r-sheet.ods': /is an OpenDocument spreadsheet \(\.ods\), which this page does not read\. Open it in Excel, save it as an Excel Workbook/,
    'r-text.xlsx': /is not an Excel workbook/,
  };
  for (const [name, re] of Object.entries(WANT)) {
    const r = await R.readComments(bytes(path.join(DEV, name)));
    eq(r.error, EXP[name].refuse, `${name}: refused as ${EXP[name].refuse}`);
    const s = page.why(name, r.error, r.detail);
    ok(re.test(s), `${name}: the page's sentence: ${s}`);
    ok(!/XLS to XLSX/.test(s), `${name}: the sentence does not send the person to XLS to XLSX (it drops the notes)`);
  }
  lines.push('7 refusals, each for its reason and in the page’s words (.xls, .xlsb and .ods: save as .xlsx in Excel)');
}

// ---------- the saved files: every row, cell by cell, by check.py out ----------
const readOf = async (name) => ({ name, read: await R.readComments(bytes(path.join(DEV, name))) });
let saved = 0;
async function save(files, opts, kind, notes = []) {
  const t = S.table(files, { ...opts, out: kind });
  const p = path.join(OUT, `t-${saved++}.${kind}`);
  if (kind === 'csv') { const { blob, formulas } = S.csvBlob(t, { bom: opts.bom !== false }); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer())); return { p, t, formulas }; }
  const blob = await S.xlsxBlob(t, S.summary(files), notes, { fflate, name: files.length === 1 ? files[0].name.replace(/\.\w+$/, '') : 'Comments' });
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return { p, t };
}
const judge = (wb, p, { view = 'flat', hide = false, values = true, several = null } = {}) => py(['out', path.join(DEV, wb), p, '--view', view, ...(hide ? ['--hide'] : []), ...(values ? [] : ['--novalues']), ...(several ? ['--several', several] : [])]);
{
  let judged = 0;
  for (const wb of ['notes-only.xlsx', 'threads-only.xlsx', 'mixed.xlsx', 'odd.xlsx', 'across-sheets.xlsx', 'rich.xlsx', 'macro.xlsm', 'template.xltx']) {
    const f = [await readOf(wb)];
    for (const kind of ['xlsx', 'csv']) for (const view of ['flat', 'thread']) for (const hide of [false, true]) for (const values of [true, false]) {
      if (!['odd.xlsx', 'mixed.xlsx', 'across-sheets.xlsx'].includes(wb) && (hide || !values)) continue; // every choice on three workbooks, the plain ones on the rest
      const { p } = await save(f, { view, hideResolved: hide, values }, kind);
      const j = judge(wb, p, { view, hide, values });
      eq(j.status, 0, `check.py out ${wb} ${kind} ${view}${hide ? ' hide' : ''}${values ? '' : ' no values'}:\n${j.stdout}${j.stderr}`);
      judged++;
    }
  }
  lines.push(`saved files judged cell by cell by check.py out: ${judged} (.xlsx and CSV, replies in sheet order and under their comment, resolved left out, the value column off)`);
}
{ // the judge reports broken copies: a row taken out, a text changed, a column moved, a Notes cell emptied, a formula cell
  const f = [await readOf('odd.xlsx')];
  const { p } = await save(f, { view: 'flat' }, 'csv');
  const csv = fs.readFileSync(p, 'utf8');
  const lines_ = csv.split('\r\n');
  const broken = {
    'a row taken out': lines_.filter((_, i) => i !== 3).join('\r\n'),
    'a text changed': csv.replace('Dup id two', 'Dup id 2'),
    'a reply number changed': csv.replace(/,Reply,([^\r\n]*?),(\d+),1,/, (m, a, b) => `,Reply,${a},${Number(b) + 1},1,`),
    'an author changed': csv.replace('Noor Author', 'Noor  Author'),
    'Notes emptied': csv.replace('Another threaded comment on this sheet has the same id', ''),
  };
  for (const [what, text] of Object.entries(broken)) {
    ok(text !== csv, `broken copy made: ${what}`);
    const b = path.join(OUT, `broken-${saved++}.csv`); fs.writeFileSync(b, text);
    ok(judge('odd.xlsx', b).status !== 0, `check.py out reports a broken copy: ${what}`);
  }
  const x = await save(f, { view: 'flat' }, 'xlsx');
  const z = fflate.unzipSync(fs.readFileSync(x.p));
  z['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(new TextDecoder().decode(z['xl/worksheets/sheet1.xml']).replace('<c r="A2"><v>1</v></c>', '<c r="A2"><f>1</f><v>1</v></c>'));
  const b = path.join(OUT, `broken-${saved++}.xlsx`); fs.writeFileSync(b, fflate.zipSync(z));
  ok(judge('odd.xlsx', b).status !== 0, 'check.py out reports a formula cell in the .xlsx');
  lines.push('the judge reports 6 of 6 broken copies');
}
{ // several files in one table: the File column, each file's numbers from 1
  const f = [await readOf('notes-only.xlsx'), await readOf('threads-only.xlsx')];
  const t = S.table(f, { view: 'flat' });
  eq(t.header[0], 'File', 'several files: File first');
  eq(t.rows.length, 12, 'several files: 5 + 7 rows');
  eq(t.rows.filter((r) => r[1] === 1).length, 2, 'several files: each file numbered from 1');
  const { p } = await save([f[1]], { view: 'thread' }, 'xlsx');
  eq(judge('threads-only.xlsx', p, { view: 'thread' }).status, 0, 'one file of the two, judged');
}

// ---------- one thread id on two sheets: each reply in the thread of its own sheet ----------
{
  const d = await readOf('across-sheets.xlsx'), it = d.read.items, by = (x) => it.find((r) => r.text === x);
  eq([by('S2 reply').parent, by('S2 reply').resolved, by('S1 reply').parent, by('S1 reply').resolved], [by('S2 thread').no, false, by('S1 thread').no, true], 'same id on S1 (resolved) and S2 (open): each reply under its own sheet’s thread, Resolved from it');
  eq([by('S2 names S1').kind, by('S2 names S1').parent, by('S2 names S1').flags], ['comment', null, ['parent-missing']], 'a reply naming a thread of another sheet: a comment of its own, marked');
  eq(it.filter((r) => r.flags.includes('duplicate-id')).length, 0, 'the same id on two sheets is not a duplicate');
  const texts = S.table([d], { hideResolved: true, values: false }).rows.map((r) => r[7]); // (7: Comment)
  eq(texts, ['S1 other', 'S2 thread', 'S2 reply', 'S2 done alone', 'S2 names S1'], 'resolved left out: S1’s resolved thread and its reply go, the reply resolved alone in S2’s open thread stays');
  lines.push('across-sheets.xlsx: one thread id on two sheets, each reply under its own sheet’s thread; a reply naming another sheet’s thread has no parent; resolved left out keeps a reply resolved alone in an open thread');
}

// ---------- what the page says about the files, all of it on the Summary sheet ----------
{
  const pg = await pageCode('export-excel-comments', ['count', 'fileNotes', 'notesFor'], { longCells: S.longCells });
  const docs = [await readOf('odd.xlsx'), await readOf('mixed.xlsx')];
  const c = { docs: [...docs, { name: 'r-old.xls', why: page.why('r-old.xls', 'xls') }] };
  const s = { out: 'xlsx' };
  const t = S.table(docs, { out: 'xlsx' });
  const said = pg.notesFor(c, t, s);
  const all = [...said.first, ...said.rest];
  ok(all.length >= 15, 'odd.xlsx and mixed.xlsx give 15 sentences or more: ' + all.length);
  // every count of the reader that is not 0 is said, each in a sentence of its own holding the count (and the notes'
  // missing dates once): as many sentences of a file as such counts
  for (const d of docs) {
    const k = d.read.counts, own = all.filter((x) => x.startsWith(d.name + ': '));
    const keys = Object.keys(k).filter((x) => k[x] && !['notes', 'threads', 'replies', 'resolved'].includes(x));
    eq(own.length, keys.length + (k.notes ? 1 : 0), `${d.name}: one sentence for each count that is not 0 (${keys.join(', ')}): ${own.join(' | ')}`);
    for (const x of keys) ok(own.some((s) => new RegExp(`\\b${k[x]}\\b`).test(s)), `${d.name}: the count ${x} (${k[x]}) in a sentence`);
  }
  ok(all.some((x) => /^Left out: r-old\.xls is an Excel 97–2003 workbook/.test(x)), 'the file not read is said first');
  ok(all.some((x) => /longer than an Excel cell holds \(32,767 characters\) and (was|were) cut in the \.xlsx \(rows? \d+/.test(x)), 'the comment cut in the .xlsx is said');
  // a count of one in the sentence for one (tools.mjs <key>One), not "1 notes were"
  const many1 = all.filter((x) => /\b1 (notes|comments|replies|threaded comments|sheets|links|chart sheets|hidden or very hidden sheets)\b/.test(x));
  eq(many1, [], 'a count of 1 said in the singular');
  const blob = await S.xlsxBlob(t, S.summary(docs), all, { fflate, name: 'Comments' });
  const z = fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const sum = new TextDecoder().decode(z['xl/worksheets/sheet2.xml']).replace(/_x([0-9A-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const missing = all.filter((x) => !sum.includes(x));
  eq(missing, [], 'every sentence the page gives about the files is on the Summary sheet');
  ok(sum.includes('What the page said about the files'), 'the Summary sheet has the heading of the sentences');
  lines.push(`${all.length} sentences the page gives about odd.xlsx, mixed.xlsx and an .xls, each on the Summary sheet (the page's notesFor, run here)`);
}

// ---------- the page's example table: mixed.xlsx as this reader and table give it ----------
{
  const md = fs.readFileSync(path.join(ROOT, 'content/en/export-excel-comments.md'), 'utf8').split('\n');
  const at = md.findIndex((l) => /^Table: The rows this page gives for a made-up test workbook/.test(l));
  ok(at > 0 && md.slice(1, at).every((l) => !l.startsWith('## ')), 'the example table comes before the first heading');
  const cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const body = [];
  for (let i = at + 1; i < md.length && md[i].startsWith('|'); i++) body.push(md[i]);
  const [head, , ...rows] = body.map(cells);
  const d = await readOf('mixed.xlsx'), t = S.table([d], {});
  const pick = head.map((h) => t.header.indexOf(h));
  eq(pick.filter((i) => i < 0), [], 'each column of the example is a column of the table: ' + head.join(', '));
  eq(rows, t.rows.map((r) => pick.map((i) => S.cellText(r[i]))), 'the example rows are the rows of mixed.xlsx, value for value');
  const k = d.read.counts, sheets = new Set(d.read.items.map((x) => x.sheet)).size;
  ok(md[at].includes(`with ${k.notes} notes, ${k.threads} threaded comments and ${k.replies} replies on ${sheets === 1 ? 'one sheet' : sheets + ' sheets'}`), 'the caption gives the counts of mixed.xlsx: ' + JSON.stringify([k.notes, k.threads, k.replies, sheets]));
  const left = t.header.filter((h) => !head.includes(h));
  ok(md[at].includes(`the ${left.slice(0, -1).join(', ')} and ${left.at(-1)} columns are not shown`), 'the caption names the columns left out: ' + left.join(', '));
  lines.push(`the page's example table: ${rows.length} rows of mixed.xlsx, ${head.length} of ${t.header.length} columns, the same as the table`);
}

// ---------- formula-like texts in a CSV ----------
{
  const f = [await readOf('mixed.xlsx'), await readOf('odd.xlsx')];
  const { formulas } = await save(f, { view: 'flat' }, 'csv');
  // mixed: "=SUM(A1:A9) is wrong", "+1 from me"; odd: "-5 is a minus\n@here too" (one cell)
  eq(formulas, 3, 'formula-like cells counted in the CSV (=, +, -, @)');
  const t = S.table(f, { view: 'flat' });
  ok(t.rows.some((r) => r.includes('=SUM(A1:A9) is wrong')), 'the text is kept as written (the page says how many such cells there are)');
}

// ---------- dates and cell references ----------
{
  eq(R.utcOf('2020-07-01T06:20:06.02').text, '2020-07-01 06:20:06', 'no zone: read as UTC');
  eq(R.utcOf('2026-11-05T12:00:00+09:00').text, '2026-11-05 03:00:00', 'an offset taken off');
  eq(Math.round(R.utcOf('2026-12-13T00:00:00Z').serial), 46369, 'Excel serial');
  eq([R.utcOf('not a date'), R.utcOf('2026-02-30T00:00:00'), R.utcOf('2026-13-01T00:00:00')], [null, null, null], 'unreadable dates');
  eq([R.cellRef('A1'), R.cellRef('XFD1048576'), R.cellRef('XFE1'), R.cellRef('Q'), R.cellRef('A0')], [{ r: 1, c: 1 }, { r: 1048576, c: 16384 }, null, null, null], 'cell references');
}

// ---------- a big workbook: 50,000 notes and threaded comments with 25,000 replies; time against size ----------
{
  const BIG = path.join(tmp, 'big');
  for (const k of [2500, 25000]) execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), BIG, '--big', String(k)], { stdio: 'ignore' });
  const b25 = bytes(path.join(BIG, 'big-25000.xlsx'));
  const c0 = cpu();
  let told = 0;
  const r = await R.readComments(b25, { onProgress: () => { told++; } });
  const ms = cpu() - c0;
  eq([r.counts.notes, r.counts.threads, r.counts.replies], [25000, 25000, 25000], 'big: every note, thread and reply');
  ok(r.items.every((x) => x.value !== ''), 'big: every commented cell’s value read');
  ok(told >= 10, 'big: progress told 10 times or more: ' + told);
  const t = await linear(ok, { name: 'reading time 7,500 -> 75,000 rows', make: (k) => { const b = bytes(path.join(BIG, `big-${k}.xlsx`)); return () => R.readComments(b); }, sizes: [2500, 25000], ratio: 25, cap: 200000 });
  { // the worker (src/excel-comments-worker.js) sends the items in pieces before its answer, as the page puts them back
    // together (src/tools/export-excel-comments.js readAll): the same items, no message with more than 5,000
    const sent = [];
    globalThis.self = { postMessage: (m) => sent.push(m) };
    await import(path.join(ROOT, 'src/excel-comments-worker.js'));
    await globalThis.self.onmessage({ data: { id: 1, job: { kind: 'read', file: new Blob([b25]) } } });
    delete globalThis.self;
    const pieces = sent.filter((m) => m.progress && m.progress.what === 'items'), last = sent.at(-1), got = pieces.flatMap((m) => m.progress.items);
    eq([last.read && last.read.items.length, last.read && last.read.sent, got.length], [0, 75000, 75000], 'worker: answer without items, 75,000 sent before it');
    ok(pieces.length >= 15 && pieces.every((m) => m.progress.items.length <= 5000), `worker: pieces of 5,000 at most: ${pieces.length}`);
    eq(JSON.stringify(got), JSON.stringify(r.items), 'worker: the pieces put together = the reader’s items');
    lines.push(`worker: 75,000 items sent in ${pieces.length} pieces of 5,000 at most before the answer, put together equal to the reader's`);
  }
  lines.push(`big-25000.xlsx (${(b25.length / 1048576).toFixed(1)} MiB, 75,000 rows): read in ${ms.toFixed(0)} ms of processor time, progress told ${told} times; 7,500 -> 75,000 rows ${t.a.toFixed(0)} -> ${t.b.toFixed(0)} ms (ratio ${t.ratio.toFixed(1)}; 10 would be linear)`);
  // just under the limit, 133,332 threaded comments and replies in one part (a list of that many given to push() as
  // arguments overflowed the stack: the page said "needed more memory", 2026-12-13)
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), BIG, '--big', '66666'], { stdio: 'ignore' });
  const near = await R.readComments(bytes(path.join(BIG, 'big-66666.xlsx')));
  eq([near.error, near.items && near.items.length], [undefined, 199998], 'big-66666: 199,998 rows, under the limit of 200,000, all read');
  const items = path.join(tmp, 'items');
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), items, '--items', String(R.LIMITS.items + 1)], { stdio: 'ignore' });
  const over = await R.readComments(bytes(path.join(items, `items-${R.LIMITS.items + 1}.xlsx`)));
  eq([over.error, over.detail], ['too-big', `items:${R.LIMITS.items}`], 'one note over the limit: refused');
  ok(page.why('a.xlsx', over.error, over.detail).includes('200,000 notes and comments'), 'the limit said in the page’s words');
  // the hostile workbooks of research/export-excel-comments/hostile.csv: each refused with its limit, or read with
  // its odd parts counted
  const hos = path.join(tmp, 'hostile');
  execFileSync('python3', ['-I', path.join(RES, 'hostile_make.py'), hos], { stdio: 'ignore' });
  const H = async (f) => R.readComments(bytes(path.join(hos, f)));
  const WANT = {
    'h-deep.xlsx': ['too-big', 'depth:256', /nests its XML elements more than 256 levels deep/],
    'h-giant.xlsx': ['too-big', 'xmltext:16777216', /a piece of text longer than 16 MiB/],
    'h-bomb.xlsx': ['too-big', `part:${R.LIMITS.part}`, /unpacks to more than 64 MiB/],
    'h-bomb-lie.xlsx': ['damaged', null, /damaged or cut off/],
  };
  for (const [f, [code, detail, re]] of Object.entries(WANT)) {
    const r = await H(f);
    eq(r.error, code, `${f}: refused as ${code}`);
    if (detail) eq(r.detail, detail, `${f}: the limit`);
    ok(re.test(page.why(f, r.error, r.detail)), `${f}: the page's sentence: ${page.why(f, r.error, r.detail)}`);
  }
  const loop = await H('h-loop.xlsx'), dup = await H('h-dup.xlsx'), miss = await H('h-missing.xlsx');
  eq([loop.items.length, loop.counts.loop, loop.counts.threads, loop.counts.replies], [4, 2, 2, 2], 'h-loop: a loop of three and a reply to itself, each cut once');
  eq([dup.items.length, dup.counts.duplicateId], [1000, 1000], 'h-dup: one id on 1,000 comments, each listed and marked');
  eq([miss.items.length, miss.counts.missingParts], [1, 1], 'h-missing: the note read, the missing part counted');
  lines.push('hostile workbooks (hostile.csv): deep XML, a 30,000,000-character note, a 70 MiB part (stated and hidden) refused with their limits; a reply loop, a reply to itself, one id on 1,000 comments and missing parts read and counted');
}

// ---------- the table and the CSV on the main thread grow linearly ----------
{
  const fake = (k, len) => ({ name: 'x.xlsx', read: { sheets: [{ name: 'S', state: 'visible', notes: 0, threads: k, replies: 0, resolved: 0 }], items: Array.from({ length: k }, (_, i) => ({ no: i + 1, sheet: 0, ref: 'A' + (i + 1), kind: i ? 'reply' : 'comment', author: 'A', dateRaw: '', date: null, text: '-' + '1,'.repeat(len) + 'x"\n', resolved: false, done: false, parent: i ? i : null, depth: i ? 1 : 0, value: '=' + 'x'.repeat(len), flags: [] })), counts: R.newCounts() } });
  const work = (d) => () => { const t = S.table(d, { view: 'thread' }); S.csvBlob(t); S.summary(d); };
  const rows = await linear(ok, { name: 'main thread: rows 2,000 -> 20,000', make: (k) => work([fake(k, 1000)]), sizes: [2000, 20000], ratio: 25 });
  lines.push(`main thread (table, CSV, formula count, replies under their comment): rows 2,000 -> 20,000 ${rows.a.toFixed(0)} -> ${rows.b.toFixed(0)} ms (ratio ${rows.ratio.toFixed(1)})`);
  // the page makes them through pace() (tableAsync, summaryAsync, csvBlobAsync): the same result as at once, and pace
  // called along the way (on the page, src/heavy.js pacer gives the thread back there every 16 ms)
  const d = [fake(20000, 4)], opts = { view: 'thread', hideResolved: false, values: true, out: 'xlsx' };
  let calls = 0; const pace = async () => { calls++; };
  const tA = await S.tableAsync(d, opts, pace), sA = await S.summaryAsync(d, pace), cA = await S.csvBlobAsync(tA, { bom: true }, pace);
  const t0 = S.table(d, opts), s0 = S.summary(d), c0 = S.csvBlob(t0, { bom: true });
  eq([JSON.stringify(tA), JSON.stringify(sA), cA.formulas, Buffer.from(await cA.blob.arrayBuffer()).equals(Buffer.from(await c0.blob.arrayBuffer()))], [JSON.stringify(t0), JSON.stringify(s0), c0.formulas, true], 'table, summary and CSV through pace() = at once');
  ok(calls >= 3 * Math.floor(20000 / 2048), `pace() called along the table, summary and CSV of 20,000 rows: ${calls}`);
  lines.push(`table, summary and CSV through pace() the same as at once (20,000 rows, pace called ${calls} times)`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
