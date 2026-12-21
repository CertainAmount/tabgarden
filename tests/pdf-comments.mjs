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
const { pageCode } = await import(pathToFileURL(path.join(ROOT, 'tests/hostile-seeds/limits.mjs')).href);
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

// ---------- notes (.md and .txt): judged against the .xlsx of the same files by notes_check.py ----------
// research/pdf-comments-to-excel/notes_check.py reads the .xlsx with zipfile and the notes line by line, the Markdown by
// the rules of CommonMark written out there (nothing shared with the page). make_samples.py --notes adds a file of text
// Markdown would take as formatting, Hangul, Japanese, Hebrew and Arabic, two columns under a title, a page with no
// text, marks with nothing to say, and a file with drawings only; its expected.json gives the reading order.
{
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), path.join(tmp, 'n'), '--notes'], { stdio: 'ignore' });
  const ND = path.join(tmp, 'n', 'notes'), NEXP = JSON.parse(fs.readFileSync(path.join(ND, 'expected.json'), 'utf8'));
  let k = 0;
  const notesCheck = async (dir, names, mutate = null) => {
    const docs = [];
    for (const f of names) docs.push({ name: f, read: await R.readComments(pdfjs, new Uint8Array(fs.readFileSync(path.join(dir, f))), opts) });
    const t = S.table(docs), base = path.join(OUT, `notes-${k++}`);
    fs.writeFileSync(base + '.xlsx', Buffer.from(await (await S.xlsxBlob(t, S.summary(docs), { fflate, name: 'c' })).arrayBuffer()));
    const plan = S.notesPlan(docs);
    let md = (await S.notesText(plan, { md: true })).parts.join(''), txt = (await S.notesText(plan, { md: false })).parts.join('');
    if (mutate) [md, txt] = mutate(md, txt);
    fs.writeFileSync(base + '.md', md); fs.writeFileSync(base + '.txt', txt);
    const c = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'notes_check.py'), '--xlsx', base + '.xlsx', '--md', base + '.md', '--txt', base + '.txt', ...names], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 }));
    return { c, plan, md, txt, docs };
  };
  // the sentences of the notes are the page's (tools.mjs) word for word, and each count has one
  for (const [field, sentence, key] of S.NOTE_SAY) eq(STR[key], sentence, 'tools.mjs ' + key + ' = the notes\' sentence of ' + field);
  eq(Object.keys(S.notesPlan([{ name: 'x.pdf', read: s01 }])[0].said).filter((x) => !['marks', 'other'].includes(x) && !S.NOTE_SAY.some(([f]) => f === x)), [], 'every count of the notes has a sentence');
  // every made-up file, one at a time and three together
  let entries = 0;
  const all = [...Object.entries(EXP).filter(([, x]) => !x.refuse && x.rows.length).map(([f]) => [DEV, [f]]), [DEV, ['s01-kinds.pdf', 's07-odd.pdf', 's09-labels.pdf']], [ND, ['s12-notes.pdf']], [ND, ['s12-notes.pdf', 's13-shapes-only.pdf']], [ND, ['s14-layouts.pdf']]];
  for (const [dir, names] of all) {
    const { c } = await notesCheck(dir, names);
    ok(c.same, `notes of ${names.join(', ')}: ${JSON.stringify(c).slice(0, 2500)}`);
    entries += c.entries[2];
    for (const f of names) {
      const want = (dir === ND ? NEXP : EXP)[f].notes_order;
      if (want) eq(c.order[f], Object.fromEntries(Object.entries(want).map(([p, l]) => [p, l.map((x) => x.slice(0, 60))])), f + ': reading order');
    }
  }
  eq((await notesCheck(DEV, ['s03-columns.pdf'])).c.order['s03-columns.pdf'][1], ['starts here and goes on for a few short lines so', 'reader', 'must not mix with the left one when'], 's03: the left column first, though the file draws the columns line by line across the page');
  const n12 = await notesCheck(ND, ['s12-notes.pdf']);
  eq(n12.plan[0].said, { marks: 15, other: 3, textless: 2, bare: 3, repeated: 1, hyphenKept: 1, columnPages: 1, layoutCut: 0, unsurePages: 0 }, 's12: what the notes hold and leave out');
  ok(n12.md.includes('> exam-ple\n') && n12.docs[0].read.comments.some((x) => x.marked === 'example'), 's12: the notes keep the hyphen at the line end, the table takes it out');
  ok(n12.txt.includes('# Not a heading * _x_ `c` [a](b) | <b> ~s~ $m$ ==h== %%c%% \\ &amp; end\n') && n12.txt.includes('\n    indented code\n'), 's12: the plain text keeps every letter, also the spaces of a comment');
  const n13 = await notesCheck(ND, ['s13-shapes-only.pdf']);
  eq([n13.plan[0].pages.length, n13.plan[0].said.bare, n13.txt], [0, 2, 's13-shapes-only.pdf\n\n' + S.NOTE_EMPTY + '\n\n' + S.NOTE_ABOUT + '\n\nNotes, replies, shapes, stamps and drawings without typed text, not in the notes: 2.\n'], 's13: drawings only: nothing listed, said why');
  // 2026-12-17: the title, then at once the first page's first passage; what is left out at the end, under its heading
  ok(n12.md.startsWith('# s12-notes.pdf\n\n## Page 1\n\n> ') && n12.txt.startsWith('s12-notes.pdf\n\nPage 1\n\n'), 's12: the first highlight right after the title: ' + JSON.stringify(n12.md.slice(0, 80)));
  { const tail = n12.md.slice(n12.md.lastIndexOf('\n## ') + 1), said = S.NOTE_SAY.filter(([k]) => n12.plan[0].said[k]).map(([k, x]) => S.noteSaid(x, n12.plan[0].said[k]));
    eq(tail, '## ' + S.NOTE_ABOUT + '\n\n' + said.map((x) => S.mdLine(x) + '\n\n').join(''), 's12: every sentence of what is left out, at the end under ' + S.NOTE_ABOUT);
    eq(said.length, 5, 's12: five counts said');
    ok(n12.txt.endsWith('\n' + S.NOTE_ABOUT + '\n\n' + said.join('\n\n') + '\n'), 's12: the same at the end of the plain text'); }
  // the new fields of the reader (where a row starts, its column, the text with the hyphen kept) do not reach the table
  { const bare = n12.docs.map((d) => ({ name: d.name, read: { ...d.read, columnPages: 0, comments: d.read.comments.map(({ at, base, h, first, band, col, keep, ...c }) => c) } })); eq(S.table(bare), S.table(n12.docs), 'the table does not read the fields of the notes'); }
  lines.push(`notes: ${all.length} sets of files (${entries} entries) as .md and .txt, judged by notes_check.py against the .xlsx; reading order as expected on the 3 pages of s12, the 30 of s14 and on s03`);

  // the reading order does not hang on the order the file stores the marks in: each page's /Annots written as made,
  // reversed and in three shuffled orders (the same bytes in other places, so the file's offsets hold) gives the same notes
  { const orderOf = async (bytes) => S.notesPlan([{ name: 'a.pdf', read: await R.readComments(pdfjs, bytes, opts) }])[0].pages.map((p) => p.entries.map((e) => e.quote + '|' + e.no));
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    // a shuffle that moves something on a page of more than one mark (else the page says nothing)
    const shuffle = (a) => { const was = a.join(); for (let t = 0; t < 20 && (t === 0 || (a.length > 1 && a.join() === was)); t++) for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const restore = (bytes, how) => { const s = Buffer.from(bytes).toString('latin1').replace(/\/Annots \[([^\]]*)\]/g, (m, inner) => { const refs = inner.match(/\d+ 0 R/g) || []; const out = how(refs.slice()).join(' '); return out.length === inner.length ? '/Annots [' + out + ']' : m; }); return new Uint8Array(Buffer.from(s, 'latin1')); };
    let pages = 0;
    for (const [dir, f] of [[ND, 's14-layouts.pdf'], [ND, 's12-notes.pdf'], [DEV, 's03-columns.pdf'], [DEV, 's01-kinds.pdf']]) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(dir, f))), want = (await orderOf(bytes)).map((p) => p.map((x) => x.split('|')[0]));
      for (const [what, how] of [['reversed', (r) => r.reverse()], ['shuffled 1', shuffle], ['shuffled 2', shuffle], ['shuffled 3', shuffle]]) {
        const moved = restore(bytes, how);
        ok(Buffer.compare(Buffer.from(moved), Buffer.from(bytes)) !== 0, f + ': the marks stored ' + what + ' (the file changed)');
        eq((await orderOf(moved)).map((p) => p.map((x) => x.split('|')[0])), want, f + ': the same reading order with the marks stored ' + what);
      }
      pages += want.length;
    }
    lines.push(`notes: the same reading order on ${pages} pages with the marks stored as made, reversed and shuffled three ways`); }
  // the reading order on made-up pages in other sizes, gaps and fonts (layout_grid.py --small: 5 settings of 8 pages;
  // the 24 settings are measured in research/pdf-comments-to-excel/layout_grid.mjs): the counts may only go down
  { const dir = path.join(tmp, 'grid');
    execFileSync('python3', ['-I', path.join(RES, 'layout_grid.py'), dir, '--small'], { stdio: 'ignore' });
    const r = JSON.parse(execFileSync(process.execPath, [path.join(RES, 'layout_grid.mjs'), dir, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    const t = (k) => r.tally[k] || { pages: 0, wrong: 0 };
    eq([t('columns').pages, t('row-drawn columns').pages, t('rows').pages, t('column-drawn rows').pages], [20, 5, 10, 5], 'grid: the pages made');
    ok(t('columns').wrong <= 0 && t('rows').wrong <= 0, 'grid: columns drawn one after another and tables drawn row by row in their order: ' + JSON.stringify(r.wrong));
    ok(t('row-drawn columns').wrong <= 2, 'grid: columns drawn line by line: at most 2 of 5 out of order (narrow gaps): ' + JSON.stringify(r.wrong));
    ok(r.said >= t('row-drawn columns').wrong, 'grid: each page of columns drawn line by line read from the top down is said');
    lines.push(`notes: reading order on ${40 - r.wrong.length} of 40 made-up pages in other sizes, gaps and fonts (out of order: ${r.wrong.join('; ')})`); }
  // processor time of the layout of a page in two columns found (pageLayout on made-up letters: two columns of 100
  // letters a line, a space after each five), at 100,000 and 200,000 letters: about twice, not more
  { const glyphs = (lines) => {
      const n = 2 * lines * 120, g = { n, u: new Array(n), sp: new Uint8Array(n) };
      for (const k of ['cx', 'cy', 'ox', 'oy', 'ax', 'ay', 'vx', 'vy']) g[k] = new Float64Array(n);
      let i = 0;
      for (const x0 of [40, 330]) for (let l = 0; l < lines; l++) for (let c = 0; c < 120; c++, i++) {
        const sp = c % 6 === 5;
        g.u[i] = sp ? ' ' : 'a'; g.sp[i] = sp ? 1 : 0;
        g.ox[i] = x0 + c * 2; g.oy[i] = 100000 - l * 3.6; g.ax[i] = 2; g.vy[i] = 3; g.cx[i] = g.ox[i] + 1; g.cy[i] = g.oy[i] + 1;
      }
      return g;
    };
    const cpu = async (g) => { let best = Infinity, r; for (let k = 0; k < 2; k++) { const a = process.cpuUsage(); r = await R.pageLayout(g, [1, 0, 0, -1, 0, 100100], 612, R.LIMITS.layoutLetters); const u = process.cpuUsage(a); best = Math.min(best, (u.user + u.system) / 1000); } return [best, r]; };
    const [t1, r1] = await cpu(glyphs(500)), [t2, r2] = await cpu(glyphs(1000));
    eq([r1.splits.length, r2.splits.length, r2.cut], [1, 1, undefined], 'layout of 100,000 and 200,000 letters: the two columns found');
    ok(t2 < 3 * t1 + 20, `layout of 200,000 letters in about twice the time of 100,000: ${t1.toFixed(0)} and ${t2.toFixed(0)} ms`);
    lines.push(`processor time: the layout of a page of two columns, 100,000 and 200,000 letters ${t1.toFixed(0)} and ${t2.toFixed(0)} ms`);
    // letters of no height on one baseline (a broken font matrix): one line, not a line each
    const flat = glyphs(10); for (let i = 0; i < flat.n; i++) { flat.oy[i] = 100000; flat.cy[i] = 100000; flat.vy[i] = 1e-30; }
    const fr = await R.pageLayout(flat, [1, 0, 0, -1, 0, 100100], 612, R.LIMITS.layoutLetters);
    eq([fr.line(0), fr.line(flat.n - 2)], [0, 0], 'letters of no height on one baseline: one line'); }
  // the same name twice: told apart by their place among the files, in the notes and in what the page says
  { const { c, plan } = await notesCheck(ND, ['s12-notes.pdf', 's12-notes.pdf']);
    ok(c.same, 'notes of the same file twice: ' + JSON.stringify(c).slice(0, 1500));
    eq(plan.map((f) => f.title), ['s12-notes.pdf (file 1)', 's12-notes.pdf (file 2)'], 'two files of one name: (file 1), (file 2)'); }
  // where a row starts: the first letter's left end and baseline (s14's last page: words drawn at known x on one
  // baseline, two of them a little off it), and pages over the letters laid out read from the top down, counted
  { const s14 = await R.readComments(pdfjs, new Uint8Array(fs.readFileSync(path.join(ND, 's14-layouts.pdf'))), opts);
    const last = s14.comments.filter((x) => x.page === 12 && /^[A-D]{4}$/.test(x.marked)).sort((a, b) => a.at[0] - b.at[0]);
    eq(last.map((x) => [x.marked, Math.round(x.at[0] * 100) / 100, Math.round(x.at[1] * 100) / 100]), [['AAAA', 50, 92], ['BBBB', 110, 91.6], ['CCCC', 200, 92.3], ['DDDD', 260, 92]], 's14: a row starts at its first letter\'s left end, on its baseline');
    eq(new Set(last.map((x) => x.line)).size, 1, 's14: words on one baseline in other sizes and fonts: one line of the page');
    eq([s14.columnPages, s14.layoutCut, s14.unsurePages], [11, 0, 10], 's14: eleven pages of columns (three columns; under a text across, twice; a mark across two; a text across under them; short headings over them; lines alike; two narrow lists, a short column and a column of small text drawn one after the other; under a shadowed title); ten pages that may be columns but are drawn row by row (the tables, the dialog, the dotted contents, the margin numbers, pages 20 and 21, the tight lines of page 24, whose word spaces line up, and the cells of page 29), said');
    { const plan = S.notesPlan([{ name: 's14-layouts.pdf', read: s14 }]), said = (await S.notesText(plan, { md: false })).parts.join('');
      eq(plan[0].said.unsurePages, 10, 's14: the notes count the pages that may be columns (a page of one mark not among them)');
      ok(said.includes('Pages read from top to bottom that may have columns (check their order): 10.'), 's14: the notes say so'); }
    const few = await R.readComments(pdfjs, new Uint8Array(fs.readFileSync(path.join(ND, 's14-layouts.pdf'))), opts, { ...R.LIMITS, layoutLetters: 100 });
    eq([few.columnPages, few.layoutCut], [0, 24], 'pages of more letters than are laid out: read from the top down, counted');
    eq(S.notesPlan([{ name: 'a.pdf', read: few }])[0].pages[7].entries.map((e) => e.quote), ['C0_00', 'C1_00', 'C2_00', 'C0_19'], 'such a page: its marks from the top down');
    const said = (await S.notesText(S.notesPlan([{ name: 'a.pdf', read: few }]), { md: false })).parts.join('');
    ok(said.includes('Pages of more than 200,000 letters, whose marks are listed from the top down without looking for columns: 24.'), 'the notes say so, with the limit'); }

  // the notes of made-up rows (the fields the reader gives)
  const row = (no, o = {}) => ({ no, page: 1, label: '', kind: 'Highlight', author: 'A', text: '', marked: 'w' + no, parent: null, status: '', color: '', flags: [], at: [72, 100 + 20 * no], line: no, first: no, band: 0, col: 0, mod: null, created: null, ...o });
  const docOf = (comments, o = {}) => ({ name: 'a.pdf', read: { pages: 1, labels: null, columnPages: 0, layoutCut: 0, comments, ...o } });
  const notesOf = async (docs, md = true) => (await S.notesText(S.notesPlan(docs), { md })).parts.join('');
  // marks over the same text: counted when they start on the same letter (the same place), not for the same words elsewhere
  eq(S.notesPlan([docOf([row(1, { marked: 'lorem', first: 5 }), row(2, { marked: 'lorem', first: 5, kind: 'Underline' }), row(3, { marked: 'lorem', first: 40 })])])[0].said.repeated, 1, 'the same words in the same place: one repeated; in another place: none');
  // names, statuses, labels and file names on one line; statuses escaped in Markdown, as they are in plain text
  { const d = docOf([row(1, { author: 'Kim\nLee ', text: 'memo', status: 'Done\r\n# not a heading *', label: 'x\ny' }), row(2, { parent: 1, kind: 'Text', marked: null, author: 'B', text: 'r', status: '_r_ (A\nB)' })], { labels: ['x\ny'] });
    d.name = 'n\nm.pdf';
    const md = await notesOf([d]), txt = await notesOf([d], false);
    eq(md, '# n m.pdf\n\n## Page 1 (x y)\n\n> w1\n\n(Highlight)\\\nKim Lee: memo\\\n↳ B: r\\\n↳ Status: \\_r\\_ (A B)\\\nStatus: Done # not a heading \\*\n\n'.replace('Done # not', 'Done \\# not'), 'Markdown: one line each, statuses escaped');
    eq(txt, 'n m.pdf\n\nPage 1 (x y)\n\nw1\n(Highlight)\nKim Lee: memo\n↳ B: r\n↳ Status: _r_ (A B)\nStatus: Done # not a heading *\n', 'plain text: one line each, the letters as they are'); }
  // a no-break space and an ideographic space are letters to keep (Markdown takes off spaces and tabs only)
  eq(await notesOf([docOf([row(1, { marked: null, kind: 'Text', text: '\u00a0lead\u3000 \t' })])]), '# a.pdf\n\n## Page 1\n\n(Note)\\\nA: \u00a0lead\u3000\n\n', 'Markdown keeps a no-break and an ideographic space');
  // the sentences of a row's Notes cell under its entry, in the cell's words (not the dates' or a missing author's)
  { const md = await notesOf([docOf([row(1, { author: '', flags: ['hidden', 'rich-only'], text: 'rich', mod: { zone: 'none', text: 'x' } }), row(2, { flags: ['group'], group: 1, kind: 'Text', marked: null, text: '', status: 'Accepted' }), row(3, { flags: ['parent-missing'], kind: 'Text', marked: null, text: 'orphan' }), row(4, { parent: 3, kind: 'Text', marked: null, text: 'hidden reply', flags: ['hidden'] })])]);
    ok(md.includes('↳ Note: ' + S.mdText(S.FLAG_TEXT.hidden)), 'under a reply: its Notes cell');
    for (const k of ['hidden', 'rich-only', 'parent-missing']) ok(md.includes('Note: ' + S.mdText(S.FLAG_TEXT[k]) + '\n') || md.includes('Note: ' + S.mdText(S.FLAG_TEXT[k]) + '\\\n'), 'under its entry: ' + k);
    ok(md.includes('Note: Grouped with No. 1; its note is the one of No. 1'), 'under its entry: group');
    ok(!md.includes(S.FLAG_TEXT['no-author']) && !md.includes(S.FLAG_TEXT['date-no-zone']), 'not the sentences about what the notes do not show'); }
  // a comment of 130,000 lines (more than a call can take as arguments)
  { const d = [docOf([row(1, { text: 'x\n'.repeat(130000) })])];
    eq([(await notesOf(d)).split('\\\n').length, (await notesOf(d, false)).split('\n').length], [130001, 130008], 'a comment of 130,000 lines: each line, in both'); }

  // the page's own sentences for the Notes choices (src/tools/pdf-comments-to-excel.js, run by pageCode)
  const PG = await pageCode('pdf-comments-to-excel', ['REFUSE', 'refusal', 'isNotes', 'COPY', 'NOTE_SKIP', 'NOTE_KEYS', 'notesFor', 'notesCopy', 'notesSummary', 'notesDone'],
    { READ: R.LIMITS, SAY_FLAGS: S.SAY_FLAGS, SAY_COUNTS: S.SAY_COUNTS, longCells: S.longCells, notesPlan: S.notesPlan, notesText: S.notesText, NOTE_SAY: S.NOTE_SAY });
  const fakeDocs = (m, o) => [docOf([...Array.from({ length: m }, (_, i) => row(i + 1)), ...Array.from({ length: o }, (_, i) => row(m + i + 1, { kind: 'Text', marked: null, text: 'memo' }))])];
  const sum = (m, o) => PG.notesSummary(fakeDocs(m, o), S.notesPlan(fakeDocs(m, o)));
  eq([sum(0, 0), sum(1, 2), sum(2, 1)], ['a.pdf: 0 marked passages and 0 other comments go into the notes, page by page.', 'a.pdf: 1 marked passage and 2 other comments go into the notes, page by page.', 'a.pdf: 2 marked passages and 1 other comment go into the notes, page by page.'], 'the summary of the notes: 0, 1, 2');
  eq([PG.notesDone('a.md', 1, true), PG.notesDone('a.txt', 2, false)], ['a.md: 1 entry. ' + STR.pcDoneMd, 'a.txt: 2 entries, page by page. ' + STR.pcDoneTxt], 'what is said under the saved notes: 1, 2');
  { const one = await PG.notesCopy(fakeDocs(1, 0), 'md'), two = await PG.notesCopy(fakeDocs(1, 1), 'txt'), none = await PG.notesCopy(fakeDocs(0, 0), 'md');
    eq([one.say, one.text], [`Copied 1 entry as Markdown (${one.text.length} characters), the same as the saved notes.`, await notesOf(fakeDocs(1, 0))], 'Copy highlights, Notes: Markdown: 1 entry, the Markdown');
    eq([two.say, two.text], [`Copied 2 entries as plain text (${two.text.length} characters), the same as the saved notes.`, await notesOf(fakeDocs(1, 1), false)], 'Copy highlights, otherwise: 2 entries, the plain text');
    eq([none.say, none.text], ['Nothing to put in notes: a.pdf has no highlighted text and no typed comments.', undefined], 'Copy highlights with nothing to copy');
    const long = await PG.notesCopy([docOf([row(1, { marked: 'x'.repeat(5000000) })])], 'txt'), fits = await PG.notesCopy([docOf([row(1, { marked: 'x'.repeat(4999000) })])], 'txt');
    eq([long.say, long.text, fits.text && fits.text.length < 5000000], ['These notes are longer than the 5,000,000 characters Copy highlights takes at once; choose a Notes format and press Start to save them as a file.', undefined, true], 'Copy highlights takes 5,000,000 characters at once'); }
  { const c = { docs: [{ name: 's01-kinds.pdf', read: s01 }], skipped: [], fonts: false };
    const table = PG.notesFor(c, null, { out: 'csv' }), notes = PG.notesFor(c, null, { out: 'md' }), all = (x) => [...x.first, ...x.rest];
    ok(all(table).some((x) => x.includes('Status column')) && !all(notes).some((x) => /Status column|as rows|Highlighted text|\(Reply to|time zone|author name/.test(x)), 'Notes: no sentence of the table\'s columns and rows: ' + JSON.stringify(all(notes)));
    ok(all(notes).includes(STR.pcNoteStates.replace('{n}', '2')), 'Notes: the status changes said as the notes show them');
    for (const k of Object.values(PG.NOTE_KEYS)) ok(STR[k] && !/column|as rows|Highlighted text|\(Reply to/.test(STR[k]), 'a sentence of the notes in their own words: ' + k);
    // the table's sentences that name its columns, and those about what the notes do not show
    const fakeRead = (comments) => ({ ...docOf(comments).read, raw: true, stateRows: 0, counts: { cutPages: 0, rawMissed: 0, popups: 0, links: 0, fields: 0, other: 0, otherKinds: [], textPages: 1 } });
    const fr = { docs: [{ name: 'a.pdf', read: fakeRead([row(1, { flags: ['hyphen-joined'], keep: 'ex-ample' }), row(2, { author: '' }), row(3, { mod: { zone: 'none', text: 'x' } }), row(4, { flags: ['no-text-page'], marked: '' }), row(5, { flags: ['no-text-under'], marked: '' }), row(6, { flags: ['unmapped'] }), row(7, { flags: ['parent-missing'] })]) }], skipped: [], fonts: false };
    const ft = all(PG.notesFor(fr, null, { out: 'csv' })), fn = all(PG.notesFor(fr, null, { out: 'txt' }));
    for (const k of ['pcSayHyphen', 'pcSayNoAuthor', 'pcSayNoZone', 'pcSayNoTextPage', 'pcSayNoTextUnder', 'pcSayUnmapped', 'pcSayParent']) ok(ft.includes(STR[k].replace('{n}', '1')) && !fn.includes(STR[k].replace('{n}', '1')), 'the table says, the notes do not: ' + k);
    for (const k of ['pcNoteNoTextPage', 'pcNoteNoTextUnder', 'pcNoteUnmapped', 'pcNoteParent', 'pcNoteHyphen']) ok(fn.includes(STR[k].replace('{n}', '1')), 'the notes say in their words: ' + k);
    const twice = PG.notesFor({ docs: [{ name: 'a.pdf', read: s01 }, { name: 'a.pdf', read: s01 }], skipped: [], fonts: false }, null, { out: 'md' });
    ok(all(twice).some((x) => x.startsWith('a.pdf (file 1): ')) && all(twice).some((x) => x.startsWith('a.pdf (file 2): ')), 'two files of one name told apart in what the page says');
    // …and on the page's way: the notes drawn under the choice (listNotes) show (file 1) and (file 2) as the saved file's titles
    const made = (tag) => (props, ...kids) => ({ tag, props, kids });
    const textOf = (x) => (x == null ? '' : typeof x === 'string' ? x : (x.kids || []).map(textOf).join('\n'));
    const at = { kids: null, replaceChildren(...k) { this.kids = k; } };
    const cTwice = { docs: [{ name: 'a.pdf', read: s01 }, { name: 'a.pdf', read: s01 }], skipped: [], fonts: false };
    const LN = await pageCode('pdf-comments-to-excel', ['isNotes', 'NOTE_SKIP', 'NOTE_KEYS', 'notesFor', 'notesSummary', 'listNotes'],
      { READ: R.LIMITS, SAY_FLAGS: S.SAY_FLAGS, SAY_COUNTS: S.SAY_COUNTS, longCells: S.longCells, notesPlan: S.notesPlan, notesText: S.notesText, NOTE_SAY: S.NOTE_SAY, NOTES: 20000, clip: (t) => ({ text: t, cut: false }), el: (tag, props, ...kids) => made(tag)(props, ...kids), notesShown: 1, current: cTwice, document: { getElementById: (id) => (id === 'pc-list' ? at : null) } });
    for (const out of ['md', 'txt']) {
      await LN.listNotes(cTwice, { out }, 1);
      const shown = (at.kids || []).map(textOf).join('\n');
      ok(shown.includes('a.pdf (file 1)') && shown.includes('a.pdf (file 2)') && shown.includes('a.pdf (file 1): '), 'the notes on the page (' + out + '): the titles and sentences of two files of one name told apart'); } }
  lines.push('notes: reading order on 30 layouts (s14), the same file twice, one-line names and statuses, the Notes cell under each entry, the page\'s sentences 0/1/2, Copy highlights at 5,000,000 characters');

  // the judge first: broken notes must each be reported
  const MUT = [
    ['an escape taken out', (m, t) => [m.replace('\\*', '*'), t]],
    ['an entity left as markup', (m, t) => [m.replace('\\&amp;', '&amp;'), t]],
    ['a list item: 1. at a line start', (m, t) => [m.replace('> 1\\. Starts', '> 1. Starts'), t]],
    ['a hard line break taken out', (m, t) => [m.replace('reply one\\\n', 'reply one\n'), t]],
    ['no blank line after a quote', (m, t) => [m.replace('> \\+ plus start = equals\n\n', '> \\+ plus start = equals\n'), t]],
    ['the hyphen joined as in the table', (m, t) => [m.replace('> exam-ple', '> example'), t.replace('\nexam-ple\n', '\nexample\n')]],
    ['an entry left out', (m, t) => [m.replace(/> メモの確認\n\n[^\n]*\n[^\n]*\n\n/, ''), t.replace(/メモの確認\n[^\n]*\n[^\n]*\n\n/, '')]],
    ['a reply one level up', (m, t) => [m.replace('↳ ↳ Ann', '↳ Ann'), t.replace('↳ ↳ Ann', '↳ Ann')]],
    ['a count under About these notes off by one', (m, t) => [m.replace('each listed: 1.', 'each listed: 2.'), t.replace('each listed: 1.', 'each listed: 2.')]],
    // (2026-12-17: the sentences of what is left out moved from under the title to the end)
    ['the sentences back under the title', (m, t) => { const mv = (x, h) => { const at = x.lastIndexOf(h); const tail = x.slice(at + h.length); const nl = x.indexOf('\n\n') + 2; return x.slice(0, nl) + tail + x.slice(nl, at); }; return [mv(m, '## About these notes\n\n'), mv(t, '\nAbout these notes\n\n')]; }],
    ['the heading About these notes left out', (m, t) => [m.replace('## About these notes\n\n', ''), t.replace('\nAbout these notes\n\n', '\n')]],
    ['a sentence under About these notes left out', (m, t) => [m.replace(/Notes, replies, shapes[^\n]*\n\n/, ''), t.replace(/Notes, replies, shapes[^\n]*\n\n/, '')]],
    ['a backslash in the plain text', (m, t) => [m, t.replace('* _x_', '\\* _x_')]],
    ['a letter changed in a right-to-left quote', (m, t) => [m.replace('> שלום', '> שלוס'), t.replace('\nשלום\n(', '\nשלוס\n(')]],
    ['two spaces ending a line', (m, t) => [m.replace('Mina Park: 한국어 메모', 'Mina Park: 한국어 메모  '), t]],
  ];
  for (const [what, f] of MUT) { const { c } = await notesCheck(ND, ['s12-notes.pdf'], f); ok(!c.same, 'notes_check.py misses broken notes: ' + what); }
  lines.push(`notes_check.py reported each of ${MUT.length} broken notes (${MUT.map((m) => m[0]).join(', ')})`);

  // Markdown escapes: what the notes write for text that looks like Markdown, and plain text left as it is
  const ESC = [['# a', '\\# a'], ['1. b', '1\\. b'], ['12) c', '12\\) c'], ['- d', '\\- d'], ['+ e', '\\+ e'], ['= f', '\\= f'], ['> g', '\\> g'], ['*h*', '\\*h\\*'], ['`i`', '\\`i\\`'],
    ['[j](k)', '\\[j\\](k)'], ['<l>', '\\<l\\>'], ['m | n', 'm \\| n'], ['~o~', '\\~o\\~'], ['$p$', '\\$p\\$'], ['q &amp; &#38; &#x26; & r', 'q \\&amp; \\&\\#38; \\&\\#x26; & r'], ['s == t', 's \\=\\= t'], ['u %% v %', 'u \\%\\% v %'],
    ['w\\x', 'w\\\\x'], ['a_b', 'a\\_b'], ['2026. y', '2026\\. y'], ['1234567890. z', '1234567890. z'], ['plain, words: (yes) 1.5 - 2 + 3 = 6!', 'plain, words: (yes) 1.5 - 2 + 3 = 6!'], ['한글 # 제목', '한글 \\# 제목']];
  for (const [i, o] of ESC) eq(S.mdLine(i), o, 'Markdown escape of ' + JSON.stringify(i));
  { const t = await linear((c, m) => ok(c, m), { name: 'Markdown lines of tabs inside', make: (n) => { const p = S.notesPlan([{ name: 'a.pdf', read: { pages: 1, labels: null, comments: [{ no: 1, page: 1, label: '', kind: 'Text', author: 'A', text: 'x' + '\t'.repeat(n) + '\tx', marked: null, parent: null, status: '', color: '', flags: [], mod: null, created: null }] } }]); return () => S.notesText(p, { md: true }); }, sizes: [100000, 300000] }); lines.push(`processor time: a comment line of 100,000 and 300,000 tabs inside ${t.a.toFixed(0)} and ${t.b.toFixed(0)} ms`); }
  const big = 'a*_`[<|~$#&amp;==%%\\'.repeat(5000);
  { const t = await linear((c, m) => ok(c, m), { name: 'Markdown escapes', make: (n) => { const x = '*'.repeat(n); return () => S.mdLine(x); }, sizes: [100000, 300000] }); lines.push(`processor time: Markdown escapes of 100,000 and 300,000 * ${t.a.toFixed(0)} and ${t.b.toFixed(0)} ms`); }
  ok(S.mdLine(big).length > big.length, 'escapes of a long mixed text');

  // text that looks like an address (GFM 6.9 reads http://…, www.… and a mail address as a link, as written: the
  // escapes above would show in it and go into its address as %5C). The notes of such text, judged by notes_check.py
  // (its autolink reader checked against the 14 examples of the spec first): the same letters, no link; plain words
  // with a colon, a period and an @ get no backslash. A copy of the sheet without the escape that stops the link (its
  // import replaced) must be reported, and so must notes with each kind of that escape taken out.
  { const at = String.fromCharCode(64), mail = 'a_b' + at + 'x.example';
    const spec = JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'notes_check.py'), '--spec', path.join(ROOT, 'research/excel-to-markdown/gfm-examples.json')], { encoding: 'utf8' }));
    eq(spec, { examples: 14, problems: [] }, 'notes_check.py reads the 14 autolink examples of the GFM spec as the spec does');
    const lab = 'http://x.example/p', addr = [
      row(1, { depth: 0, pos: '72, 10', label: lab, marked: 'see http://x.example/~user/ now', author: mail, text: 'https://x.example/?q=$1\nwww.x.example/a*b', status: 'ok, www.x.example.' }),
      row(2, { depth: 0, pos: '72, 20', label: lab, kind: 'Text', marked: null, author: 'B', text: 'mail ' + mail + ', then (http://x.example/a_b_). FTP://x.example mailto:' + mail }),
      row(3, { depth: 0, pos: '72, 30', label: lab, kind: 'Text', marked: null, author: 'C', text: 'Note: a.b ' + at + 'home' })];
    const d = docOf(addr, { labels: [lab], raw: true, stateRows: 0, counts: { cutPages: 0, rawMissed: 0, popups: 0, links: 0, fields: 0, other: 0, otherKinds: [], textPages: 1 } }); d.name = 'www.x.example.pdf';
    const xlsx = path.join(OUT, 'addr.xlsx');
    fs.writeFileSync(xlsx, Buffer.from(await (await S.xlsxBlob(S.table([d]), S.summary([d]), { fflate, name: 'c' })).arrayBuffer()));
    const judge = (md, txt, tag) => { const b = path.join(OUT, 'addr-' + tag); fs.writeFileSync(b + '.md', md); fs.writeFileSync(b + '.txt', txt);
      return JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'notes_check.py'), '--xlsx', xlsx, '--md', b + '.md', '--txt', b + '.txt', d.name], { encoding: 'utf8' })); };
    const md = await notesOf([d]), txt = await notesOf([d], false);
    const c = judge(md, txt, 'page');
    eq([c.same, c.differences, c.entries], [true, [], [3, 3, 3]], 'addresses in a quote, a comment, an author name, a status, a page label and a file name: the notes show the letters, no link');
    // the sample goes down each way of the escape (else the test would pass without it)
    eq(['http\\://', 'https\\://', 'www\\.', '\\' + at, 'FTP\\://', 'mailto\\:'].map((x) => md.includes(x)), [true, true, true, true, true, true], 'each kind of address is in the notes, escaped');
    eq(md.split('\n').filter((l) => l.startsWith('C: ')), ['C: Note: a.b ' + at + 'home'], 'plain words with a colon, a period and an ' + at + ': no backslash');
    eq(txt.includes('see http://x.example/~user/ now\n') && txt.includes('ok, www.x.example.\n') && txt.includes('Note: a.b ' + at + 'home\n'), true, 'the plain text keeps the letters as they are');
    // each kind of escape taken out of the page's notes: reported
    const back = [['http:', (m) => m.split('http\\://').join('http://')], ['https:', (m) => m.split('https\\://').join('https://')], ['www.', (m) => m.split('www\\.').join('www.')], ['the ' + at + ' of a mail address', (m) => m.split('\\' + at).join(at)]];
    eq(back.map(([w, f]) => { const x = judge(f(md), txt, 'back'); return [w, x.same, x.differences.some((y) => y.includes('read as a link'))]; }), back.map(([w]) => [w, false, true]), 'notes_check.py reports each kind of address escape taken out');
    // the sheet without noAutolink (a copy whose import of it is replaced): its notes are reported
    const src = fs.readFileSync(path.join(ROOT, 'src/pdf-comments-sheet.js'), 'utf8');
    const cut = src.replace("import { noAutolink } from './md-table.js';", 'const noAutolink = (x) => x;').split("from './").join("from '" + pathToFileURL(path.join(ROOT, 'src')).href + '/');
    ok(cut !== src && !cut.includes("md-table.js'"), 'the copy of the sheet leaves noAutolink out');
    const mf = path.join(tmp, 'sheet-no-autolink.mjs'); fs.writeFileSync(mf, cut);
    const M = await import(pathToFileURL(mf).href);
    const mmd = (await M.notesText(M.notesPlan([d]), { md: true })).parts.join('');
    const mc = judge(mmd, txt, 'mutant');
    eq([mc.same, mc.differences.filter((y) => y.includes('read as a link')).length > 0], [false, true], 'the sheet without the address escape: notes_check.py reports a link');
    lines.push(`notes: addresses (http, https, www, ftp, mailto and mail forms, end punctuation) in 6 places: the same letters, no link (notes_check.py, autolink reader = 14 spec examples); ${back.length} escapes taken out and the sheet without them, each reported`); }

  // many entries: built a slice at a time; progress counts entries; Stop ends it
  const fake = (n) => ({ name: 'many.pdf', read: { pages: 1, labels: null, columnPages: 0, comments: Array.from({ length: n }, (_, i) => ({ no: i + 1, page: 1 + (i >> 10), label: '', kind: 'Highlight', author: 'A', text: i % 3 ? '' : 'note ' + i, marked: 'words under mark ' + i, parent: null, status: '', color: '#FFFF00', flags: [], at: [72, i % 700], col: 0, mod: null, created: null })) } });
  { const t = await linear((c, m) => ok(c, m), { name: 'notes of many marks', make: (n) => { const p = S.notesPlan([fake(n / 10)]); return () => S.notesText(p, { md: true }); }, sizes: [100000, 300000] }); lines.push(`processor time: notes of 10,000 and 30,000 marks ${t.a.toFixed(0)} and ${t.b.toFixed(0)} ms`); }
  { const p = S.notesPlan([fake(200000)]), seen = [];
    const t = await S.notesText(p, { md: false, pace: async (x) => { seen.push(x.done); } });
    eq([t.total, t.entries, p[0].pages.length], [200000, 200000, 196], '200,000 marks: every entry, on their pages');
    ok(seen.length > 700 && seen.every((x, i) => !i || x >= seen[i - 1]) && seen[seen.length - 1] > 199000, `progress counts entries: ${seen.length} reports`);
    const ctrl = new AbortController(); ctrl.abort();
    let err = null; try { await S.notesText(p, { md: true, pace: R.pacer(ctrl.signal, null, 0) }); } catch (e) { err = e; }
    ok(err instanceof R.StopError, 'Stop while saving notes: ' + err);
    const cut = await S.notesText(p, { md: true, limit: 20000 });
    ok(cut.cut && cut.length < 21000, 'the preview stops at its limit: ' + cut.length);
    lines.push('notes of 200,000 marks: every entry, progress by entries, Stop, preview cut at 20,000 characters'); }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(lines.join('\n'));
console.log(`PDF COMMENTS NODE OK (${n} checks)`);
