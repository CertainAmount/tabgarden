// Merge EPUB in Node: the made-up books of research/merge-epub/make_samples.py (written file by file with Python's
// zipfile; expected.json is written next to the XML of each book, not read back from the files) are read with
// src/epub-read.js readBook as the page's worker does and compared with the answers; then merged with
// src/epub-merge.js, and each merged file is read again by research/merge-epub/check.py (a second reader in Python,
// written apart from the page's code), which counts the six checks itself and compares every copied file's bytes with
// the book it came from. The six checks of the page (checkEpub) are first given broken copies of a merged file and
// must report each (research/merge-epub/mutate.mjs keeps the same list as mutation.csv). The real books of
// fixtures/public-samples/epub, next to this site (W3C's EPUB 3 samples) are merged and judged the same way. Then: links
// and paths, the refusals, the limits of one merge, an entry that unpacks to more than it says, entities that are
// never expanded, and the time of the XML reader on long inputs.
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/merge-epub');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/epub');
const R = await import(pathToFileURL(path.join(ROOT, 'src/epub-read.js')).href);
const M = await import(pathToFileURL(path.join(ROOT, 'src/epub-merge.js')).href);
const X = await import(pathToFileURL(path.join(ROOT, 'src/epub-xml.js')).href);
const { mutations } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-node-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const blobOf = async (f) => new File([await fs.openAsBlob(f)], path.basename(f));
const tocCount = (l) => l.reduce((a, x) => a + 1 + tocCount(x.kids), 0);
const judge = (file, args = []) => { const r = spawnSync('python3', ['-I', path.join(RES, 'check.py'), file, ...args], { encoding: 'utf8', timeout: 300000 }); let j = null; try { j = JSON.parse(r.stdout); } catch { /* said below */ } return { status: r.status, j, text: r.stdout + r.stderr }; };
const choices = (o = {}) => ({ title: 'Merged Test', authors: ['Writer One'], language: 'en', cover: 0, toc: 'grouped', id: 'urn:uuid:00000000-0000-4000-8000-000000000001', now: new Date('2026-12-07T12:00:00Z'), ...o });
const save = async (blob, name) => { const p = path.join(dir, name); fs.writeFileSync(p, Buffer.from(await blob.arrayBuffer())); return p; };
const allHold = (c) => M.CHECKS.every((k) => c[k].wrong === 0 && c[k].checked > 0);

// ---------- the made-up books against the answers ----------
const goods = Object.keys(EXP).filter((f) => !EXP[f].refuse).sort(), refused = Object.keys(EXP).filter((f) => EXP[f].refuse).sort();
for (const f of goods) {
  const r = await R.readBook(await blobOf(path.join(dir, f)));
  const e = EXP[f];
  ok(!r.error, `${f}: read (${JSON.stringify(r.error)})`);
  eq({ title: r.title, authors: r.authors, language: r.language, chapters: r.chapters, toc: tocCount(r.toc), tocFrom: r.tocFrom, cover: r.hasCover, files: r.files, epub2: r.epub2 },
    { title: e.title, authors: e.authors, language: e.language, chapters: e.chapters, toc: e.toc, tocFrom: e.tocFrom, cover: e.cover, files: e.files, epub2: e.epub2 }, `${f}: what the list shows`);
  for (const k of ['missing', 'extra', 'caseFixed', 'dupIds', 'dupNames', 'sameFile', 'spineTwice', 'spineMissing', 'tocDropped', 'signatures', 'rootfiles', 'remote', 'obfuscated', 'guide']) eq(r.counts[k], e[k] || 0, `${f}: count ${k}`);
  eq(r.fixed, !!e.fixed, `${f}: fixed layout`);
  if (e.cover) ok(r.picture && r.picture.bytes.length > 0, `${f}: the cover picture is sent for the list`);
}
for (const f of refused) { const r = await R.readBook(await blobOf(path.join(dir, f))); eq(r.error && r.error.code, EXP[f].refuse, `${f}: refused as ${EXP[f].refuse}`); }
lines.push(`${goods.length} made-up books read as written down (title, authors, language, chapters, contents, cover, files, counts); ${refused.length} refused with their reason`);

// ---------- merged, then judged by check.py ----------
const books = await Promise.all(goods.map(async (f) => ({ input: await blobOf(path.join(dir, f)), name: f })));
const sumToc = goods.reduce((a, f) => a + EXP[f].toc, 0);
{
  const r = await M.mergeBooks(books, choices());
  ok(allHold(r.check), 'all made-up books: the page\'s six checks hold: ' + JSON.stringify(r.check));
  eq(r.summary.toc, sumToc + goods.length, 'grouped contents: the books\' entries and one line per book');
  eq(r.summary.books, goods.length, 'books merged');
  eq(r.summary.fragments, 1, 's06: one contents link to an id its page does not have');
  eq([r.summary.obfuscated, r.summary.epub2, r.summary.fixed, r.summary.noToc, r.summary.directionDropped, r.summary.guide], [1, 2, 1, 1, 1, 1], 'obscured fonts, EPUB 2, fixed layout, no contents, page directions, guide');
  const p = await save(r.blob, 'all.epub');
  const j = judge(p, ['--sources', ...goods.map((f) => path.join(dir, f)), '--expect', JSON.stringify({ books: goods.length, toc: sumToc + goods.length, top: goods.length, title: 'Merged Test', language: 'en', creators: ['Writer One'], cover_folder: 'b01', linear_no: 1, files_per_folder: goods.map((f) => EXP[f].files) })]);
  ok(j.status === 0, 'check.py on the merged made-up books:\n' + j.text);
  eq(M.CHECKS.map((k) => [r.check[k].checked, r.check[k].wrong]), M.CHECKS.map((k) => [j.j.checks[k].checked, j.j.checks[k].wrong]), 'the page and check.py count the same items in each of the six checks');
  eq(j.j.facts.top_labels, goods.map((f) => EXP[f].title), 'one line per book, its title, in the order merged');
  const rows = await M.contentsOf(r.blob);
  eq(rows.length, sumToc + goods.length, 'contents read back from nav.xhtml: every entry');
  lines.push(`${goods.length} made-up books merged: the six checks hold (${M.CHECKS.map((k) => `${k} ${r.check[k].checked}`).join(', ')}), the same counts in check.py; ${j.j.facts.bytes_same} files copied with the bytes they had (SHA-256), ${j.j.facts.bytes_differ} different; contents ${sumToc} + ${goods.length} book lines`);
}
{ // one file named by two manifest items, and two names that differ only in case: each name once in the ZIP, each
  // file with its own bytes (read here by Python's zipfile, apart from the page's reader)
  const r = await M.mergeBooks([books[goods.indexOf('s10-same-file.epub')], books[goods.indexOf('s11-case-twins.epub')]], choices({ cover: 0 }));
  ok(allHold(r.check), 'same file twice, case twins: six checks hold: ' + JSON.stringify(r.check));
  const p = await save(r.blob, 'twins.epub');
  const info = JSON.parse(execFileSync('python3', ['-I', '-c', `import zipfile,sys,json,hashlib,collections
m=zipfile.ZipFile(sys.argv[1]); a=zipfile.ZipFile(sys.argv[2]); b=zipfile.ZipFile(sys.argv[3])
n=collections.Counter(m.namelist()); h=lambda z,x: hashlib.sha256(z.read(x)).hexdigest()
print(json.dumps({'twice':[k for k,v in n.items() if v>1],'c':n['b01/EPUB/c.xhtml'],'p':n['b01/EPUB/p.png'],'A':h(m,'b02/EPUB/A.xhtml')==h(b,'EPUB/A.xhtml'),'a':h(m,'b02/EPUB/a.xhtml')==h(b,'EPUB/a.xhtml'),'differ':h(m,'b02/EPUB/A.xhtml')!=h(m,'b02/EPUB/a.xhtml')}))`, p, path.join(dir, 's10-same-file.epub'), path.join(dir, 's11-case-twins.epub')], { encoding: 'utf8' }));
  eq(info, { twice: [], c: 1, p: 1, A: true, a: true, differ: true }, '(a) a file named by two items is written once; (b) A.xhtml and a.xhtml each keep their own bytes');
  eq([r.summary.sameFile, r.summary.spineTwice, r.summary.caseFixed, r.summary.fragments, r.summary.covers], [2, 1, 0, 0, 1], 'counted: 2 items naming a file already named, 1 chapter listed twice; no case fixed; both #ids found; the cover kept from its second item');
  const opf = execFileSync('python3', ['-I', '-c', 'import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read("content.opf").decode())', p], { encoding: 'utf8' });
  ok((opf.match(/href="b01\/EPUB\/p\.png"[^>]*properties="cover-image"/g) || []).length === 1, 'the picture listed once, as the cover: ' + opf);
  lines.push('a file named by two manifest items written once (its second item\'s cover-image kept on the first); A.xhtml and a.xhtml each with their own bytes; no name twice in the ZIP');
}
{ // progress inside one large file: a book with one 10 MiB picture; its unpacked bytes are told as they come out
  const big = path.join(dir, 'big-picture.epub');
  execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), '--one', big, '1', '10240'], { stdio: 'ignore' });
  const said = [];
  const r = await M.mergeBooks([{ input: await blobOf(big), name: 'big-picture.epub' }, books[0]], choices(), { onProgress: (p) => said.push(p) });
  ok(allHold(r.check), 'a book with a 10 MiB picture: six checks hold');
  const bytes = said.filter((p) => p.what === 'bytes');
  ok(bytes.length >= 2, 'the unpacked bytes of the 10 MiB picture told at least twice: ' + JSON.stringify(bytes));
  ok(bytes.every((p, i) => p.book === 1 && p.got > 0 && p.got < p.size && p.size > 10 * 1048576 && (i === 0 || p.got > bytes[i - 1].got)), 'each told with more bytes than the one before, under the file\'s size: ' + JSON.stringify(bytes));
  const fileAt = said.findIndex((p) => p.what === 'file' && p.book === 1 && said.indexOf(bytes[0]) > said.indexOf(p));
  ok(fileAt >= 0, 'the bytes are told after the file they are of');
  lines.push(`progress inside one large file: a 10 MiB picture told ${bytes.length} times as its bytes came out`);
}
{ // order, no cover, one list, the same book twice
  const two = [books[1], books[0], books[0]];
  const r = await M.mergeBooks(two, choices({ cover: -1, toc: 'flat', title: '  Spaced   Title ', authors: ['Writer Two', 'Writer One'], language: 'en-GB' }));
  ok(allHold(r.check), 'flat, no cover, a book twice: six checks hold');
  const p = await save(r.blob, 'flat.epub');
  const j = judge(p, ['--sources', path.join(dir, goods[1]), path.join(dir, goods[0]), path.join(dir, goods[0]), '--expect', JSON.stringify({ books: 3, toc: EXP[goods[1]].toc + 2 * EXP[goods[0]].toc, title: 'Spaced Title', cover_folder: null, language: 'en-GB', creators: ['Writer Two', 'Writer One'] })]);
  ok(j.status === 0, 'check.py: one list, no cover, the same book twice in its own folders:\n' + j.text);
  eq(r.summary.coverDropped, 2, 'cover pictures not marked as the cover, counted');
  lines.push('one list without book lines, no cover, a book given twice (folders b02 and b03): check.py the same');
}
{ // the cover of book 2; a book with no contents gets its title as its one line in one list
  const r = await M.mergeBooks([books[0], books[2]], choices({ cover: 0, toc: 'flat' }));
  const j = judge(await save(r.blob, 'cover.epub'), ['--expect', JSON.stringify({ toc: EXP[goods[0]].toc + 1, cover_folder: 'b01' })]);
  ok(j.status === 0, 'flat with a book that has no contents:\n' + j.text);
  const r2 = await M.mergeBooks([books[3], books[0]], choices({ cover: 1 }));
  const p2 = await save(r2.blob, 'cover2.epub'), j2 = judge(p2, ['--expect', JSON.stringify({ cover_folder: 'b02', covers: 1 })]);
  ok(j2.status === 0, 'cover of the second book:\n' + j2.text);
  const zip = (await import('node:child_process')).execFileSync('python3', ['-I', '-c', 'import zipfile,sys,hashlib;a=zipfile.ZipFile(sys.argv[1]);b=zipfile.ZipFile(sys.argv[2]);print(hashlib.sha256(a.read(sys.argv[3])).hexdigest()==hashlib.sha256(b.read("EPUB/images/cover.png")).hexdigest())', p2, path.join(dir, goods[0]), j2.j.facts.cover_path], { encoding: 'utf8' });
  eq(zip.trim(), 'True', 'the cover picture is the chosen book\'s picture, byte for byte (SHA-256)');
}

// ---------- the six checks catch broken files ----------
{
  const base = fs.readFileSync(path.join(dir, 'all.epub'));
  for (const m of mutations) {
    const broken = await m.make(new Uint8Array(base));
    const c = await M.checkEpub(broken);
    const p = path.join(dir, `mut-${m.name}.epub`); fs.writeFileSync(p, broken);
    const j = judge(p);
    ok(c[m.check].wrong > 0, `the page's checks catch ${m.name} under ${m.check}: ${JSON.stringify(c)}`);
    ok(j.status !== 0 && j.j && j.j.checks[m.check].wrong > 0, `check.py catches ${m.name} under ${m.check}: ${j.text.slice(0, 400)}`);
  }
  lines.push(`${mutations.length} broken copies of a merged file (${mutations.map((m) => m.name).join(', ')}): each caught by the page's checks and by check.py under its check`);
}

// ---------- the real books ----------
{
  const pub = fs.readdirSync(PUB).filter((f) => f.endsWith('.epub')).sort();
  const reads = [];
  for (const f of pub) { const r = await R.readBook(await blobOf(path.join(PUB, f))); ok(!r.error, `${f}: read`); reads.push(r); }
  ok(reads.some((r) => r.counts.obfuscated > 0) && reads.some((r) => r.fixed), 'the real books hold an obscured font and a fixed-layout book');
  const r = await M.mergeBooks(await Promise.all(pub.map(async (f) => ({ input: await blobOf(path.join(PUB, f)), name: f }))), choices({ toc: 'grouped' }));
  ok(allHold(r.check), 'real books: the six checks hold: ' + JSON.stringify(r.check));
  const tocSum = reads.reduce((a, x) => a + tocCount(x.toc), 0);
  eq(r.summary.toc, tocSum + pub.length, 'real books: contents of each plus one line per book');
  const j = judge(await save(r.blob, 'public.epub'), ['--sources', ...pub.map((f) => path.join(PUB, f)), '--expect', JSON.stringify({ books: pub.length, toc: tocSum + pub.length, top: pub.length })]);
  ok(j.status === 0, 'check.py on the merged real books:\n' + j.text);
  lines.push(`${pub.length} real books (fixtures/public-samples/epub) merged: six checks hold, check.py the same, ${j.j.facts.bytes_same} files with their bytes, ${r.summary.obfuscated} obscured fonts left out, ${r.summary.fixed} fixed-layout book`);
}

// ---------- links and paths ----------
eq(R.resolveHref('EPUB/text/ch1.xhtml', '../images/a%20b.png'), { path: 'EPUB/images/a b.png', frag: '' }, 'a relative link with %20');
eq(R.resolveHref('EPUB/nav.xhtml', 'text/c.xhtml#s%201'), { path: 'EPUB/text/c.xhtml', frag: 's 1' }, 'a fragment, decoded');
eq(R.resolveHref('EPUB/nav.xhtml', '#top').path, 'EPUB/nav.xhtml', 'a link to the same file');
ok(R.resolveHref('EPUB/a.xhtml', '../../x.xhtml').unsafe, '.. above the root is unsafe');
ok(R.resolveHref('EPUB/a.xhtml', '/etc/x').unsafe, 'an absolute path is unsafe');
ok(R.resolveHref('EPUB/a.xhtml', 'a\\b.xhtml').unsafe, 'a backslash is unsafe');
ok(R.resolveHref('EPUB/a.xhtml', 'https://example.com/x.mp3').remote, 'a web address');
eq(M.hrefOf('EPUB/text/chapter one#1.xhtml'), 'EPUB/text/chapter%20one%231.xhtml', 'a path written as a URL path');
eq([M.clockSeconds('0:01:30.000'), M.clockSeconds('1:30'), M.clockSeconds('90s'), M.clockSeconds('1.5min'), M.clockSeconds('x')], [90, 90, 90, 90, null], 'media overlay clock values');
eq([M.validLanguage('en'), M.validLanguage('en-US'), M.validLanguage('zh-Hant-TW'), M.validLanguage('english language'), M.validLanguage('')], [true, true, true, false, false], 'language codes');

// ---------- limits of one merge, and an entry that unpacks to more than it says ----------
{
  const lim = async (limits) => { try { await M.mergeBooks(books.slice(0, 3), choices(), { limits }); return null; } catch (e) { return e; } };
  for (const [what, limits] of [['books', { books: 2 }], ['input', { input: 1000 }], ['unpacked', { unpacked: 2000 }], ['outEntries', { outEntries: 10 }], ['out', { out: 5000 }]]) {
    const e = await lim(limits);
    ok(e && e.name === 'MergeError' && e.code === 'limit' && e.info.code === what && e.info.limit === limits[what], `the ${what} limit stops the merge with its value: ${e && JSON.stringify(e.info)}`);
  }
  // an entry deflated from 3 MB of zeros that says it unpacks to 1,000 bytes: the shared reader stops at the stated size
  const zeros = zlib.deflateRawSync(Buffer.alloc(3000000));
  const good = fs.readFileSync(path.join(dir, goods[0]));
  const liar = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href).then((m) => m.replaceEntry(new Uint8Array(good), 'EPUB/text/ch2.xhtml', zeros, 1000));
  let err = null;
  try { await M.mergeBooks([{ input: new Blob([liar]), name: 'liar.epub' }, books[1]], choices()); } catch (e) { err = e; }
  ok(err && err.code === 'book' && err.info.book === 1 && err.info.error.code === 'damaged', 'an entry that unpacks to more than it says: the merge stops naming the book: ' + (err && JSON.stringify(err.info)));
  const big = zlib.deflateRawSync(Buffer.alloc(5000000));
  const bomb = (await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href)).replaceEntry(new Uint8Array(good), 'EPUB/text/ch2.xhtml', big, 5000000);
  err = null;
  try { await M.mergeBooks([{ input: new Blob([bomb]), name: 'bomb.epub' }, books[1]], choices(), { limits: { unpacked: 1000000 } }); } catch (e) { err = e; }
  ok(err && err.code === 'limit' && err.info.code === 'unpacked', 'unpacked bytes are counted while they come out: ' + (err && JSON.stringify(err.info)));
  lines.push('limits of one merge (books, bytes in, unpacked, files out, bytes out) stop it with their value; an entry that unpacks to more than it says stops it naming the book; unpacked bytes counted as they come out');
}

// ---------- entities, and the XML reader's time ----------
{
  const r = await R.readBook(await blobOf(path.join(dir, 's08-entities.epub')));
  eq(r.title, 'Laughs &lol9;', 'an entity of a document type declaration is kept as written, never expanded');
  const mk = (k) => { const s = '<ol>' + '<li><a href="a.xhtml">x &amp; y</a></li>'.repeat(k) + '</ol>'; return () => X.parseXml(s); };
  await linear(ok, { name: 'parseXml: a list of n entries', make: (size) => mk(Math.floor(size / 40)) });
  await linear(ok, { name: 'parseXml: a text of n & that are not entities', make: (size) => { const s = '<p>' + '&'.repeat(size) + '</p>'; return () => X.parseXml(s); } });
  await linear(ok, { name: 'parseXml: a document type declaration of n characters', make: (size) => { const s = '<!DOCTYPE p [' + '<!ENTITY a "x">'.repeat(Math.floor(size / 15)) + ']><p/>'; return () => X.parseXml(s); } });
  let threw = null;
  try { X.parseXml('<a>'.repeat(300)); } catch (e) { threw = e; }
  ok(threw && threw.code === 'too-big', 'nesting deeper than 256 is refused');
  lines.push('entities of a document type declaration kept as written; the XML reader takes time in step with the input (lists, & runs, declarations)');
}

{ // the merged book's file name from the title typed (src/epub-merge.js bookName, which the page's outName calls): a
  // title is a value, so a slash in it stays in the name as _ (fileStem alone takes what is before it for a folder,
  // and that stays so for file names)
  const { fileStem } = await import(pathToFileURL(path.join(ROOT, 'src/safe-out.js')).href);
  const outName = (t) => M.bookName(t, 'merged');
  assert.ok(/const outName = \(title\) => bookName\(title, 'merged'\);/.test(fs.readFileSync(path.join(ROOT, 'src/tools/merge-epub.js'), 'utf8')), 'the page names the merged book with bookName'); n++;
  eq(['A/B Test', 'A\\B Test', 'a/b/c', 'Season 1/', '1/2 Price Book.epub', 'Plain', '', 'CON'].map(outName),
    ['A_B Test.epub', 'A_B Test.epub', 'a_b_c.epub', 'Season 1_.epub', '1_2 Price Book.epub', 'Plain.epub', 'merged.epub', '_CON.epub'], 'merged book names from titles with slashes');
  eq([fileStem('A/B Test.epub', { ext: /\.epub$/i }), fileStem('dir\\x.epub', { ext: /\.epub$/i })], ['B Test', 'x'], 'fileStem of a file name still takes the folder off');
  lines.push('the merged book\'s file name keeps a title\'s slashes as _');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(lines.join('\n') + `\n${n} checks passed`);
