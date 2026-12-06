// PDF Comments to Excel in Node: every made-up test PDF (research/pdf-comments-to-excel/make_samples.py, letters at known
// places) is read with the site's reader and PDF.js build, written as .xlsx and CSV under every choice, and each copy is
// judged by research/pdf-comments-to-excel/check.py (zipfile, ElementTree and csv; nothing shared with the page). The
// text under each mark must be the text make_samples.py put there (one known miss: a word with a real hyphen at a line
// end, joined and noted). Every count the reader makes must have a sentence; limits, refusals and time are checked.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/pdf-comments-to-excel');
const { loadReader } = await import(pathToFileURL(path.join(RES, 'dump.mjs')).href);
const { pdfjs, read: R, sheet: S, opts } = await loadReader();
const fflate = await import(pathToFileURL(path.join(ROOT, 'node_modules/fflate/esm/index.mjs')).href);
const { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
const { linear, elapsed } = await import(pathToFileURL(path.join(ROOT, 'tests/timing.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pc-'));
const DEV = path.join(tmp, 'samples'), OUT = path.join(tmp, 'out');
fs.mkdirSync(OUT);
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), DEV, '--big', '2000', '--heavy'], { stdio: 'ignore' });
const HEAVY = path.join(DEV, 'heavy');
const EXP = JSON.parse(fs.readFileSync(path.join(DEV, 'expected.json'), 'utf8'));
const check = (srcs, copy, view = 'flat') => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--copy', copy, '--view', view, DEV, ...srcs], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 600000 }));
const readFile = (f, limits, more) => R.readComments(pdfjs, new Uint8Array(fs.readFileSync(path.join(DEV, f))), opts, limits, more);
let saved = 0;
async function save(t, sum, kind, bom = true) {
  const p = path.join(OUT, `copy-${saved++}.${kind}`);
  const blob = kind === 'xlsx' ? await S.xlsxBlob(t, sum, { fflate, name: 'c' }) : (await S.csvBlob(t, { bom })).blob;
  fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer()));
  return p;
}

// ---------- every sentence is there: flags, counts, and the strings of tools.mjs ----------
const entry = TOOLS.find((x) => x.id === 'pdf-comments-to-excel'), STR = entry.strings.en;
eq(Object.keys(S.FLAG_TEXT).filter((k) => !S.SAY_FLAGS.some(([f]) => f === (k === 'created-unread' ? 'date-unread' : k))), [], 'every note of a row has a sentence on the page (SAY_FLAGS; Created shares the date sentence)');
for (const [, key] of [...S.SAY_FLAGS, ...S.SAY_COUNTS]) ok(typeof STR[key] === 'string' && STR[key].length > 10, 'tools.mjs has ' + key);
const s01 = await readFile('s01-kinds.pdf');
eq(Object.keys(s01.counts).filter((k) => !S.SAY_COUNTS.some(([f]) => f === k) && !(k in S.COUNTS_NOT_SAID)), [], 'every count of the reader is said or named in COUNTS_NOT_SAID');
eq([s01.counts.popups, s01.counts.links, s01.counts.fields, s01.stateRows], [1, 1, 1, 2], 's01: a popup, a link, a field and two status changes counted');
eq(s01.comments.find((c) => c.kind === 'Text' && !c.parent).status, 'Accepted (Mina Park)', 's01: the last review state by its author is the Status');

// ---------- the judge first: broken copies of a right table must each be reported ----------
{
  const docs = [{ name: 's01-kinds.pdf', read: s01 }];
  const col = (t, h) => t.header.indexOf(h);
  const MUTANTS = [
    ['highlighted text one letter short', (t) => { t.rows[0][col(t, 'Highlighted text')] = 'Review comment'; }],
    ['another author', (t) => { t.rows[1][col(t, 'Author')] = 'Someone'; }],
    ['reply to the wrong No.', (t) => { t.rows[5][col(t, 'Reply to (No.)')] = 4; }],
    ['status dropped', (t) => { t.rows[4][col(t, 'Status')] = ''; }],
    ['a row missing', (t) => { t.rows.splice(3, 1); t.length--; }],
    ['UTC date an hour off', (t) => { const c = t.rows[0][col(t, 'Modified (UTC)')]; t.rows[0][col(t, 'Modified (UTC)')] = { ...c, date: c.date + 1 / 24 }; }],
    ['fill color dropped', (t) => { t.rows[8][col(t, 'Fill color')] = ''; }],
    ['type of a stamp without its name', (t) => { t.rows[10][col(t, 'Type')] = 'Stamp'; }],
  ];
  for (const [what, f] of MUTANTS) {
    const t = S.table(docs); f(t);
    const c = check(['s01-kinds.pdf'], await save(t, S.summary(docs), 'xlsx'));
    ok(!c.same, 'check.py misses a broken copy: ' + what);
  }
  lines.push(`check.py reported each of ${MUTANTS.length} broken copies (${MUTANTS.map((m) => m[0]).join(', ')})`);
}

// ---------- every made-up file: the text under each mark and every column, as check.py reads the saved copies ----------
let rows = 0, marks = 0, marksSame = 0;
const known = [];
const SETTINGS = [{ kind: 'xlsx', view: 'flat' }, { kind: 'csv', view: 'thread' }, { kind: 'csv', view: 'flat', bom: false }];
for (const [f, x] of Object.entries(EXP)) {
  if (x.refuse) continue;
  const r = await readFile(f);
  ok(!r.error, f + ': read ' + JSON.stringify(r.error));
  eq(r.comments.length, x.rows.length, f + ': rows');
  for (const e of x.rows) {
    const c = r.comments[e.no - 1];
    if (e.marked == null) continue;
    marks++;
    if (c.marked === e.marked) marksSame++;
    else { known.push(`${f} ${e.case}: ${JSON.stringify(c.marked)} for ${JSON.stringify(e.marked)}`); ok(e.case === 'hyphen-real' && c.flags.includes('hyphen-joined'), `${f} No. ${e.no} (${e.case}): ${JSON.stringify(c.marked)}, expected ${JSON.stringify(e.marked)}`); }
  }
  const docs = [{ name: f, read: r }];
  for (const s of SETTINGS) {
    // the known miss is judged by check.py as a difference, so its row is put right in the table for the judge of the rest
    const t = S.table(docs, { view: s.view });
    const p = await save(t, S.summary(docs), s.kind, s.bom !== false);
    const c = check([f], p, s.view);
    const real = c.differences.filter((d) => !/hyphen|e-mail/.test(d) || !/Highlighted text/.test(d));
    ok(real.length === 0 && c.rows_copy === c.rows_expected, `${f} ${JSON.stringify(s)}: ${JSON.stringify(c).slice(0, 2500)}`);
    if (s.kind === 'xlsx') { eq([c.hyperlinks, c.formulas, c.cell_kinds.other, c.summary_sheet], [0, 0, 0, true], f + ': xlsx: no links, no formulas, every cell text, number or date; a Summary sheet'); }
    else eq(c.bom, s.bom !== false, 'byte order mark as chosen');
  }
  rows += x.rows.length;
}
eq(known.length, 1, 'one known miss: ' + known.join('; '));
lines.push(`${Object.values(EXP).filter((x) => !x.refuse).length} made-up PDFs, ${rows} rows, each saved 3 ways and judged by check.py; text under the marks: ${marksSame} of ${marks} as placed (the other: ${known[0]}, noted in the row)`);

// ---------- several files in one table: File first ----------
{
  const docs = [];
  for (const f of ['s01-kinds.pdf', 's03-columns.pdf', 's07-odd.pdf']) docs.push({ name: f, read: await readFile(f) });
  const t = S.table(docs, { view: 'flat' });
  const p = await save(t, S.summary(docs), 'xlsx');
  const c = check(docs.map((d) => d.name), p, 'flat');
  ok(c.same, 'three files: ' + JSON.stringify(c).slice(0, 1500));
  eq(c.header[0], 'File', 'File column first');
  lines.push('three files in one .xlsx: same as check.py, File first');
}

// ---------- refused files ----------
eq((await readFile('r01-empty.pdf')).error.code, 'empty', 'empty refused');
eq((await readFile('r02-not-pdf.pdf')).error.code, 'not-pdf', 'not a PDF refused');
ok(['password', 'damaged'].includes((await readFile('r03-encrypted.pdf')).error.code), 'encrypted not read (the page refuses /Encrypt before)');

// ---------- limits: comments, letters per page, checks ----------
eq((await readFile('s01-kinds.pdf', { ...R.LIMITS, comments: 5 })).error.code, 'too-many', 'more comments than the limit: refused');
{ const r = await readFile('s02-lines.pdf', { ...R.LIMITS, glyphsPerPage: 100 }); ok(r.comments.some((c) => c.flags.includes('page-cut')), 'letters past the limit: page-cut noted'); }
{ const r = await readFile('s02-lines.pdf', { ...R.LIMITS, checks: 50 }); ok(r.comments.some((c) => c.flags.includes('text-limit')), 'checks past the limit: text-limit noted'); }
lines.push('limits: too many comments refused; letters per page and checks over their limits noted per row; empty, not-PDF and encrypted files refused');

// ---------- time: linear in the letters under a mark and in a date string (tests/timing.mjs: processor time, the ratio of two sizes) ----------
{
  const page = (k) => { const g = new R.Glyphs(); for (let i = 0; i < k; i++) g.push(String.fromCharCode(97 + (i % 26)), (i % 100) * 6 + 3, Math.floor(i / 100) * 12 + 3, (i % 100) * 6, Math.floor(i / 100) * 12, 6, 0, 0, 10, false); return g; }; // 100 letters a line, lines 12 pt apart
  const idx = { 100000: await R.glyphIndex(page(100000)), 300000: await R.glyphIndex(page(300000)) }; // built outside the timing (make is not async)
  const t = await linear((c, m) => ok(c, m), { name: 'the text under one mark', make: (n) => () => R.markedText(idx[n], [{ box: [0, -1, 1000, 1e7], poly: null }], { checks: 1e9 }), sizes: [100000, 300000] });
  const d = await linear((c, m) => ok(c, m), { name: 'a long date string', make: (n) => () => { R.pdfDate('D:' + '1'.repeat(n)); R.pdfDate("D:2026'".repeat(n / 6)); }, sizes: [100000, 300000] });
  lines.push(`processor time: the text under one mark over 100,000 and 300,000 letters ${t.a.toFixed(0)} and ${t.b.toFixed(0)} ms; date strings ${d.a.toFixed(0)} and ${d.b.toFixed(0)} ms`);
}

// ---------- heavy files (research/pdf-comments-to-excel/make_samples.py --heavy) ----------
{
  const heavy = (f, limits = R.LIMITS, more) => R.readComments(pdfjs, new Uint8Array(fs.readFileSync(path.join(HEAVY, f))), opts, limits, more);
  // A: a page tree that loops is this file's error, not a throw (the page goes on with the next file)
  const loop = await heavy('h-tree-loop.pdf');
  eq(loop.error && loop.error.code, 'damaged', 'a page tree that loops: refused as damaged, nothing thrown');
  // C: comment text over the limit, refused before any row: in the annotation (counted from the file, before PDF.js
  // reads it) and in objects it points to (counted as PDF.js gives it)
  for (const f of ['h-text-9mb.pdf', 'h-text-9mb-indirect.pdf']) eq((await heavy(f)).error, { code: 'text-too-long', limit: R.LIMITS.text }, f + ': over the text limit');
  eq((await heavy('h-300-pages.pdf', { ...R.LIMITS, letters: 5000 })).error, { code: 'letters-too-many', limit: 5000 }, 'letters over their limit: refused');
  // E: one text operator past the letter limit: the letters before it are searched, the row says the page was cut
  const cut = await heavy('h-letters-2500k.pdf');
  eq([cut.counts.cutPages, cut.comments[0].flags.includes('page-cut'), cut.comments[0].flags.includes('no-text-page'), cut.comments[0].marked.length > 0], [1, true, false, true], 'a page cut inside one text operator: page-cut, not no-text-page, text kept');
  ok(S.fileNotes(cut).some((x) => x.includes('more than 2,000,000 letters')), 'the cut page is said on the Summary sheet');
  // B: many mark areas: the checks limit is said
  ok((await heavy('h-quads-100k.pdf')).comments[0].flags.includes('text-limit'), '100,000 areas over the page: text-limit');
  // (2) progress: the page number moves while reading 300 pages
  const seen = [];
  const all = await heavy('h-300-pages.pdf', R.LIMITS, { onProgress: (p) => seen.push(p.page) });
  eq(all.comments.length, 300, '300 pages: 300 rows');
  ok(seen.length >= 3 && seen.every((p, k) => !k || p >= seen[k - 1]) && seen[seen.length - 1] > seen[0], `progress moves through the pages: ${seen.length} reports, pages ${seen[0]} to ${seen[seen.length - 1]}`);
  // (3) Stop: reading ends with 'stopped' soon after the signal, before the last page
  const ctrl = new AbortController(); let lastPage = 0;
  const stopped = await heavy('h-300-pages.pdf', R.LIMITS, { signal: ctrl.signal, onProgress: (p) => { lastPage = p.page; if (p.page >= 20) ctrl.abort(); } });
  eq(stopped.error && stopped.error.code, 'stopped', 'Stop while reading: stopped');
  ok(lastPage < 300, 'stopped before the last page (at page ' + lastPage + ')');
  // (3) Stop while saving: the writers stop at their next slice
  const docs = [{ name: 'p.pdf', read: all }], t = S.table(docs), sc = new AbortController(); sc.abort();
  const pace = R.pacer(sc.signal, null, 0);
  for (const [what, f] of [['xlsx', () => S.xlsxBlob(t, S.summary(docs), { fflate, pace })], ['csv', () => S.csvBlob(t, { pace })]]) {
    let err = null; try { await f(); } catch (e) { err = e; }
    ok(err instanceof R.StopError, 'Stop while saving ' + what + ': ' + err);
  }
  lines.push('heavy files: a looping page tree refused alone; comment text over 8 MiB refused (in the annotation and in objects it points to); letters over their limit refused; a page cut inside one text operator says page-cut; 100,000 areas give text-limit; progress moves through 300 pages; Stop ends reading and saving');
}

// ---------- comment text the size count could miss: refused before PDF.js reads it (memory measured) ----------
// Each file (research/pdf-comments-to-excel/make_samples.py --bypass, under 52 MB, made and removed one at a time) is
// read with the limits on in its own Node process under /usr/bin/time -l (research/pdf-comments-to-excel/memory.mjs
// --one): refused, and the process's peak memory stays far below what reading it took (1.0 to 1.7 GB without the limits).
{
  const out = [];
  const bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pc-bypass-'));
  try {
    for (const [name, code] of [['ref-30mb', 'text-too-long'], ['shared-3x10mb', 'text-too-long'], ['refs-30x1mb', 'text-too-long'], ['false-startxref-30mb', 'damaged-large'], ['xref-out-of-order-30mb', 'damaged-large'], ['small-50k-x900', 'text-too-long']]) {
      const f = execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), bdir, '--bypass', name], { encoding: 'utf8' }).trim();
      const r = spawnSync('/usr/bin/time', ['-l', process.execPath, path.join(RES, 'memory.mjs'), '--one', f, 'on'], { encoding: 'utf8', maxBuffer: 1 << 26 });
      fs.rmSync(f);
      const said = r.stdout.trim().split('\n').pop(), rss = +((/(\d+)\s+maximum resident set size/.exec(r.stderr) || [])[1] || 0);
      eq(said, 'refused ' + code, name + ': refused as ' + code);
      ok(rss > 0 && rss < 500 * 1048576, `${name}: peak memory ${(rss / 1048576).toFixed(0)} MiB (under 500)`);
      out.push(`${name} ${(rss / 1048576).toFixed(0)} MiB`);
    }
  } finally { fs.rmSync(bdir, { recursive: true, force: true }); }
  // a small file whose cross-reference is false is still read (PDF.js rebuilds it), with the same rows
  const good = fs.readFileSync(path.join(DEV, 's01-kinds.pdf')), at = good.lastIndexOf('startxref');
  const broken = Buffer.concat([good.subarray(0, at), Buffer.from('startxref\n99999999\n%%EOF\n')]);
  const a = await readFile('s01-kinds.pdf'), b = await R.readComments(pdfjs, new Uint8Array(broken), opts);
  ok(!b.error && b.comments.length === a.comments.length && b.comments.every((c, k) => c.text === a.comments[k].text && c.marked === a.comments[k].marked), 'a small file with a false startxref: read, same rows ' + JSON.stringify(b.error));
  // the CSV formula count also sees =, +, - or @ after spaces, tabs or line breaks
  eq([' =1+1', '\t+A1', '\n=SUM(A1)', '@x', 'plain', '-5'].map(S.formulaish), [true, true, true, true, false, false], 'formula-like cells after white space');
  lines.push('refused before PDF.js, peak memory: ' + out.join(', ') + '; a small file with a false startxref still read; formula count after white space');
}

// ---------- 2,000 marks on 100 pages ----------
{
  const { value: r, ms } = await elapsed(() => readFile('big-2000.pdf'));
  eq(r.comments.length, 2000, 'big: 2,000 rows');
  eq(r.comments.filter((c, i) => c.marked === EXP['big-2000.pdf'].rows[i].marked).length, 2000, 'big: every highlighted text');
  lines.push(`2,000 marks on 100 pages read in ${(ms / 1000).toFixed(1)} s`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`PDF COMMENTS NODE OK (${n} checks)`);
