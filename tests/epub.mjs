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
import { difference, partsOf, textOf } from './zip-parts.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/merge-epub');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/epub');
const R = await import(pathToFileURL(path.join(ROOT, 'src/epub-read.js')).href);
const M = await import(pathToFileURL(path.join(ROOT, 'src/epub-merge.js')).href);
const X = await import(pathToFileURL(path.join(ROOT, 'src/epub-xml.js')).href);
const Z = await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/zip.js')).href);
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
  for (const k of ['missing', 'extra', 'caseFixed', 'dupIds', 'dupNames', 'sameFile', 'spineTwice', 'spineMissing', 'tocDropped', 'signatures', 'rootfiles', 'remote', 'obfuscated', 'guide', 'metaInf', 'unsafe', 'renamed']) eq(r.counts[k], e[k] || 0, `${f}: count ${k}`);
  eq(r.fixed, !!e.fixed, `${f}: fixed layout`);
  // the files a merge will not copy, by the name in the ZIP, each with why (written down next to the book)
  const b = await R.openBook(Z.byteSource(await blobOf(path.join(dir, f)))), want = Object.entries(e.left || {}).flatMap(([x, why]) => why.split(' ').map((y) => `${x}: ${y}`)).sort();
  eq(b.left.map((x) => `${x.path}: ${x.why}`).sort(), want, `${f}: the files left out, by name, with why`);
  eq([r.leaves, r.lost], [want.length, R.lostOf(b.lost).length], `${f}: their number, for the line before the merge`);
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
  eq([r.summary.obfuscated, r.summary.epub2, r.summary.fixed, r.summary.noToc, r.summary.directionDropped, r.summary.guide], [1, 3, 1, 1, 1, 1], 'obscured fonts, EPUB 2, fixed layout, no contents, page directions, guide');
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
{ // each book alone: every file of its ZIP is in the merged book, but its own package (the merged book has one of its
  // own: mimetype, container.xml, the package document, the EPUB 2 contents) and what the page names and counts as left
  // out (an entry for a folder holds no bytes and is not a file)
  const PUB = path.join(ROOT, '../fixtures/public-samples/epub'), own = ['META-INF/container.xml', 'content.opf', 'mimetype', 'nav.xhtml', 'toc.ncx'];
  // (a book with a file its manifest lists and no page names: only this comparison sees it go)
  const quiet = path.join(dir, 'quiet-file.epub');
  execFileSync('python3', ['-I', '-c', `import sys, zipfile
a, o = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2], 'w')
for i in a.infolist():
    t = a.read(i.filename)
    if i.filename.endswith('.opf'): t = t.replace(b'<manifest>', b'<manifest><item id="quiet" href="data/table.json" media-type="application/json"/>')
    o.writestr(i, t, compress_type=i.compress_type)
o.writestr('EPUB/data/table.json', '[1, 2]')
o.close()`, path.join(dir, 's01-nested.epub'), quiet], { stdio: 'ignore' });
  let files = 0, left = 0, moved = 0;
  for (const p of [quiet, ...goods.map((f) => path.join(dir, f)), ...fs.readdirSync(PUB).filter((f) => f.endsWith('.epub')).sort().map((f) => path.join(PUB, f))]) {
    const f = path.basename(p), input = await blobOf(p), before = Buffer.from(await input.arrayBuffer()), r = await M.mergeBooks([{ input, name: f }], choices()), s = r.summary;
    const d = difference(before, Buffer.from(await r.blob.arrayBuffer()), { newName: (x) => `b01/${x.replace(/\\/g, '/').replace(/^\/+/, '')}` });
    const opf = /full-path="([^"]+)"/.exec(textOf(before, 'META-INF/container.xml'))[1];
    const ncx = [...textOf(before, opf).matchAll(/href="([^"]+\.ncx)"/g)].map((m) => opf.replace(/[^/]+$/, '') + m[1]);
    const gone = d.gone.filter((x) => !['mimetype', 'META-INF/container.xml', opf, ...ncx].includes(x) && !x.endsWith('/'));
    eq(gone.length, s.extra + s.metaInf + s.unsafe + s.dupNames + s.obfuscated + s.signatures + (s.obfuscated ? 1 : 0), `${f}: files left out (${gone.join(', ')}) = files the page counts as left out (with obscured fonts, their list too)`);
    eq(s.left.flatMap((b) => b.kinds.filter((k) => !/^(detail|part|list)$/.test(k.why)).flatMap((k) => k.names)).sort(), gone, `${f}: and names, book by book, each file once`);
    eq(s.renamed, partsOf(before).filter((x) => /\\|^\//.test(x.name) && !d.gone.includes(x.name)).length, `${f}: files copied under another path than their name in the ZIP, counted`);
    moved += s.renamed;
    eq([d.added, d.changed], [own, []], `${f}: added are the merged book's own parts, no file has other bytes`);
    // by name: what no manifest item names (upper and lower case alike), what is locked, a name's second file
    const all = partsOf(before).map((x) => x.name), at = (h) => path.posix.join(path.posix.dirname(opf), decodeURIComponent(h.replace(/&amp;/g, '&'))).toLowerCase();
    const listed = new Set([...textOf(before, opf).matchAll(/<(?:\w+:)?item\b[^>]*?\bhref=["']([^"']*)/g)].map((m) => at(m[1]))), locked = all.includes('META-INF/encryption.xml') ? textOf(before, 'META-INF/encryption.xml') : '';
    eq(d.gone, all.filter((x, i) => !listed.has(x.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()) || /\.ncx$/.test(x) || locked.includes(`URI="${x}"`) || all.indexOf(x) < i).sort(), `${f}: the files left out, by name`);
    files += d.before; left += gone.length;
  }
  ok(left >= 19 && moved === 2, `the samples hold files that are left out (${left}) and files whose name is bent (${moved})`);
  // many files of one kind in one book: all counted, the first five named
  const more = path.join(dir, 'many-left.epub'), { readZip, writeZip } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href);
  { const z = readZip(new Uint8Array(fs.readFileSync(path.join(dir, 's01-nested.epub')))), one = z.find((x) => x.name === 'EPUB/css/style.css'); fs.writeFileSync(more, writeZip([...z, ...Array.from({ length: 12 }, (_, k) => ({ ...one, name: `EPUB/x${k + 10}.txt` }))])); }
  const m = await M.mergeBooks([books[0], { input: await blobOf(more), name: 'many-left.epub' }, { input: await blobOf(path.join(dir, 's12-meta-inf.epub')), name: 's12-meta-inf.epub' }], choices());
  eq(m.summary.left, [{ book: 2, name: 'many-left.epub', kinds: [{ why: 'extra', n: 12, names: [10, 11, 12, 13, 14].map((k) => `EPUB/x${k}.txt`) }] },
    { book: 3, name: 's12-meta-inf.epub', kinds: [['display', 'com.apple.ibooks.display-options.xml'], ['marks', 'calibre_bookmarks.txt'], ['container', 'metadata.xml'], ['meta', 'rights.txt']].map(([why, x]) => ({ why, n: 1, names: [`META-INF/${x}`] })) }],
  'what was left out, book by book: a book with nothing left out has no line, 12 files of one kind are counted and five named');
  lines.push(`each of ${goods.length + 1} made-up and the public books alone: of ${files} files every one is in the merged book, or counted and named as left out (${left}), its own package parts aside`);
}
{ // the example of the page's text: the three made-up books merged give its contents table, and the page's own code its lines
  // of files left out, word for word
  const { definitionOf } = await import('./source-cut.mjs'), { clip } = await import(pathToFileURL(path.join(ROOT, 'src/heavy.js')).href);
  const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), page = text('src/tools/merge-epub.js'), { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
  const T = TOOLS.find((t) => t.id === 'merge-epub').strings.en, value = (k) => Number(new RegExp(`\\b${k} = (\\d+)`).exec(page)[1]);
  const code = [definitionOf(text('src/common.js'), 'fmt').replace(/^export /, ''), definitionOf(page, 'num'), definitionOf(page, 'leftByBook')].join('\n');
  const leftByBook = new Function('T', 'clip', 'CELL', 'OUT_BOOKS', `${code}\nreturn leftByBook;`)(T, clip, value('CELL'), value('OUT_BOOKS'));
  const md = fs.readFileSync(path.join(ROOT, 'content/en/merge-epub.md'), 'utf8'), of = goods.filter((f) => /^s(02|04|14)-/.test(f));
  const r = await M.mergeBooks(await Promise.all(of.map(async (f) => ({ input: await blobOf(path.join(dir, f)), name: f }))), choices());
  const after = md.slice(md.indexOf('Table: Contents of the merged file')).split('\n'), rows = []; for (const l of after.slice(3)) { if (!l.startsWith('|')) break; rows.push(l.split('|').slice(1, -1).map((x) => x.trim().replace(/^`|`$/g, ''))); }
  eq(rows, (await M.contentsOf(r.blob)).map((x) => [String(x.depth), x.label]), 'the contents table on the page is the one read back from the merged file');
  const said = leftByBook(r.summary.left), at = after.findIndex((l) => l.startsWith(`Under **${T.meOutHead.replace(/:$/, '')}**`));
  ok(at > 0 && said.length === 3, 'the lines of what was left out are under the table');
  eq(after.slice(at + 2, at + 5), said.map((x) => `- ${x}`), 'the lines on the page are the result\'s own');
  lines.push(`the page's example: ${rows.length} contents lines and ${said.length} lines of what was left out, as the merge gives them`);
}
{ // the page's result and its list, by the page's own functions with a plain el(): the order of the result, more books than it
  // has lines, and the limits that the list says before a merge
  const { definitionOf } = await import('./source-cut.mjs'), { clip } = await import(pathToFileURL(path.join(ROOT, 'src/heavy.js')).href), { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'tools.mjs')).href);
  const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), page = text('src/tools/merge-epub.js'), T = TOOLS.find((t) => t.id === 'merge-epub').strings.en;
  const el = (tag, attrs = {}, ...kids) => ({ tag, ...attrs, kids }), said = (x) => (typeof x === 'string' ? x : x.kids.map(said).join(' '));
  const code = [definitionOf(text('src/common.js'), 'fmt').replace(/^export /, ''), /^const SHOW = [^\n]*/m.exec(page)[0], ...['num', 'leftByBook', 'leftOut', 'checkLines', 'decodeURIComponentSafe', 'contentsTable', 'resultParts', 'plan'].map((k) => definitionOf(page, k))].join('\n');
  const P = (files = [], limits = M.LIMITS) => new Function('T', 'clip', 'el', 'CHECKS', 'BOOK', 'MERGE', 'order', 'entry', 'current', `${code}\nreturn { resultParts, leftByBook, plan };`)(T, clip, el, M.CHECKS, R.LIMITS, limits, () => files, (f) => f, null);
  const holds = (n) => Object.fromEntries(M.CHECKS.map((k) => [k, { checked: 3, wrong: k === 'links' ? n : 0 }]));
  const list = await Promise.all(['s02-epub2.epub', 's04-obfuscated.epub', 's12-meta-inf.epub', 's13-bent-paths.epub'].map(async (f) => ({ input: await blobOf(path.join(dir, f)), name: f }))), r = await M.mergeBooks(list, choices()), contents = await M.contentsOf(r.blob);
  const order = (check) => P().resultParts({ summary: r.summary, check, contents }, 'x.epub').map((x) => x.id || x.class);
  eq([order(holds(0)), order(holds(2))], [['me-done', 'me-out-head', 'me-out', 'me-left-head', 'me-left', 'cx-table me-table', 'me-scroll', 'me-check'], ['me-done', 'me-check', 'me-checks', 'hint', 'me-out-head', 'me-out', 'me-left-head', 'me-left', 'cx-table me-table', 'me-scroll']], 'the result: what is not in the book, what else was done, the contents, the checks; a check that does not hold comes before what is not in the book');
  const fold = P().resultParts({ summary: r.summary, check: holds(0), contents }, 'x.epub').at(-1), first = P().resultParts({ summary: r.summary, check: holds(2), contents }, 'x.epub')[1];
  eq([fold.tag, 'open' in fold, fold.kids[0].tag, said(fold.kids[0]), fold.kids[1].kids.length, first.tag, first.class], ['details', false, 'summary', 'Read back from the merged file: all six checks hold (18 items checked)', 6, 'p', 'cx-err'], 'all hold: one folded line with the six under it; one does not: a line of its own');
  // what the lines by book name is not counted a second time; what no line names is
  const notes = (s) => said(P().resultParts({ summary: s, check: holds(0), contents: [] }, 'x.epub').find((x) => x.id === 'me-left')), COUNTS = ['Obscured fonts left out', 'manifests do not list, not copied', 'META-INF folders, not copied', 'Files with a path this page does not use'];
  eq(COUNTS.map((x) => notes(r.summary).includes(x)), [false, false, false, false], 'fonts, unlisted files, META-INF files and paths named book by book are not counted again');
  eq(COUNTS.map((x) => notes({ ...r.summary, unsafe: r.summary.unsafe + 1 }).includes(x)), [false, false, false, true], 'a manifest address that leads to no file has no name: counted');
  // 60 books that hold a description only, 12 of them a series too; then 51 with an unlisted file
  const s03 = zipOf(await blobOf(path.join(dir, 's03-no-toc.epub'))), with_ = async (x, more = []) => { const z = await s03; return new Blob([z.writeZip([...z.list.map((e) => (/\.opf$/.test(e.name) ? z.entryOf(e.name, z.textOf(e).replace('</metadata>', `${x}</metadata>`)) : e)), ...more.map((n) => z.entryOf(n, 'x'))])]); };
  const DESC = '<dc:description>d</dc:description>', SERIES = '<meta property="belongs-to-collection">s</meta>';
  const many = await M.mergeBooks(await Promise.all(Array.from({ length: 60 }, async (_, k) => ({ input: await with_(k < 12 ? DESC + SERIES : DESC), name: `d${k}.epub` }))), choices());
  const files51 = await M.mergeBooks(await Promise.all(Array.from({ length: 51 }, async (_, k) => ({ input: await with_('', ['note.txt']), name: `f${k}.epub` }))), choices());
  eq([P().leftByBook(many.summary.left).length, P().leftByBook(many.summary.left).at(-1), many.summary.extra], [51, '10 more books also held things that are not in the merged book. Of all these 60 books, the number that had each detail or list: description 60, series 12.', 0], 'more than 50 books with details only: how many more, and how many had each; no word of files');
  eq([P().leftByBook(files51.summary.left).at(-1), notes(files51.summary).includes('Files in the books that their manifests do not list, not copied: 51.')], ['1 more book also held things that are not in the merged book.', true], 'more than 50 books with files: all of them counted');
  // the list: one file over 1 GiB as its ZIP states it, and contents over the most of one merge
  const { replaceEntry } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href), over = replaceEntry(new Uint8Array(fs.readFileSync(path.join(dir, 's01-nested.epub'))), 'EPUB/text/ch2.xhtml', zlib.deflateRawSync(Buffer.from('x')), 1073741825);
  const row = async (b) => ({ size: b.size, read: await R.readBook(b) }), good1 = await blobOf(path.join(dir, 's01-nested.epub')), rows = async (limits, ...bs) => P(await Promise.all(bs.map(row)), limits).plan().map((x) => [x.ok, x.code, x.limit]);
  eq(await rows(M.LIMITS, new Blob([over]), good1), [[false, 'entry', 1073741824], [true, null, 0]], 'a book with a file of more than 1 GiB is refused in the list, the next one is not');
  eq(await rows({ ...M.LIMITS, toc: 20 }, good1, good1, good1), [[true, null, 0], [true, null, 0], [false, 'toc', 20]], 'a book whose contents would go over the most of one merge is refused in the list');
  eq([(await M.mergeBooks([{ input: good1, name: 'a' }, { input: good1, name: 'b' }], choices(), { limits: { toc: 16 } })).summary.toc, await M.mergeBooks([{ input: good1, name: 'a' }, { input: good1, name: 'b' }], choices(), { limits: { toc: 15 } }).then(() => null, (e) => e.info.code)], [16, 'toc'], 'the merge counts the same entries: a line for each book and its own');
  lines.push('the result by the page\'s own functions: its order, one folded line of checks or the open ones first, no count of what a line names, and past 50 books how many had each detail; the list refuses a file over 1 GiB and contents over the limit');
}
async function zipOf(blob) { const z = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href); return { ...z, list: z.readZip(new Uint8Array(await blob.arrayBuffer())) }; }
{ // what a book's package document and contents files hold, element by element (listed by check.py --kinds, not by the page's
  // reader): each kind has a place in this table, what the merge does with it: takes it over, has its own for the whole
  // merged book, or says for that book that it is left out. A kind with no place here stops the test: decide, then add it
  // Repeats, attributes and what refines what are kinds of their own (2026-12-23: a table of element names alone had taken an
  // ISBN, a sort name and a name in another script for the merged book's own)
  const at = (list, of) => list.map((x) => `attribute ${x} of ${of}`);
  const OWN = ['package metadata', 'package manifest', 'package spine', 'own title', 'own author', 'own language', 'own identifier', 'property dcterms:modified', 'name cover', 'nav toc', 'ncx head', 'ncx docTitle', 'ncx docAuthor', 'ncx navMap',
    ...at(['version', 'unique-identifier', 'lang', 'prefix'], 'package'), ...at(['toc', 'page-progression-direction'], 'spine'), ...at(['id', 'href', 'media-type', 'properties'], 'item'), ...at(['idref', 'linear', 'properties'], 'itemref'), // (written anew for the merged book; what is changed by it has assertions above)
    ...at(['id'], 'title'), ...at(['id', 'role'], 'author'), ...at(['id'], 'identifier'), 'refines role of author', 'refines title-type of title']; // (role aut and title-type main: the merged book's title and authors say the same)
  const TAKEN = ['property rendition:layout', 'property rendition:orientation', 'property rendition:spread', 'property rendition:flow', 'property media:duration', 'property media:active-class', 'property media:playback-active-class', 'refines media:duration of a file', 'attribute media-overlay of item', 'attribute fallback of item'];
  const COUNTED = { 'package guide': 'guide' }; // (said by a count of its own)
  const SORT = ['attribute file-as of author', 'refines file-as of author']; // (taken over when the merged book has the author and no book gives another one, else said)
  const SAID = { 'package bindings': 'bindings', 'package collection': 'collection', 'package tours': 'tours', 'metadata link': 'link', 'name Generated-Datetime': 'Generated-Datetime', 'name Generator-Signature': 'Generator-Signature', 'property cc:attributionURL': 'cc:attributionURL', 'property belongs-to-collection': 'series', 'name calibre:series': 'series', 'name calibre:series_index': 'series',
    'property schema:accessMode': 'accessibility', 'property schema:accessibilityFeature': 'accessibility', 'name generator': 'generator', 'nav page-list': 'page-list', 'nav landmarks': 'landmarks', 'nav loi': 'loi', 'ncx pageList': 'page-list', 'ncx navList': 'navList',
    'refines alternate-script of author': 'spellings', 'refines display-seq of title': 'display-seq',
    ...Object.fromEntries(['identifier', 'title', 'creator', 'language', 'publisher', 'date', 'description', 'subject', 'rights', 'source', 'type', 'format', 'relation', 'coverage', 'contributor'].map((x) => [`metadata dc:${x}`, `dc:${x}`])) };
  const all = [...goods.map((f) => path.join(dir, f)), ...fs.readdirSync(PUB).filter((f) => f.endsWith('.epub')).sort().map((f) => path.join(PUB, f))];
  const kindsOf = (list) => JSON.parse(execFileSync('python3', ['-I', path.join(RES, 'check.py'), '--kinds', ...list], { encoding: 'utf8' }));
  const kinds = kindsOf(all), placed = new Set([...OWN, ...TAKEN, ...SORT, ...Object.keys(COUNTED), ...Object.keys(SAID)]), met = new Set(all.flatMap((p) => kinds[p]));
  eq([...met].filter((k) => !placed.has(k)).sort(), [], 'kinds of things in the test books that the table of what a merge does with them has no place for');
  let said = 0, sorts = 0;
  for (const p of all) for (const theirs of [false, true]) { // (theirs: the merged book has the book's own authors, as the page fills them in)
    const f = path.basename(p), own = await R.readBook(await blobOf(p)), r = await M.mergeBooks([{ input: await blobOf(p), name: f }], choices(theirs ? { authors: own.authors } : {})), have = kinds[p];
    const names = r.summary.left.flatMap((b) => b.kinds.filter((k) => /^(detail|part|list)$/.test(k.why)).flatMap((k) => k.names)), sort = have.some((k) => SORT.includes(k));
    eq([...names].sort(), [...new Set([...have.filter((k) => k in SAID).map((k) => SAID[k]), ...(sort && !theirs ? ['spellings'] : [])])].sort(), `${f}${theirs ? ', with its authors' : ''}: what its package document and contents files hold and the merge does not take over is said, each once, and nothing else`);
    eq(r.summary.guide > 0, have.includes('package guide'), `${f}: its guide said`);
    const out = path.join(dir, 'kinds.epub'); fs.writeFileSync(out, Buffer.from(await r.blob.arrayBuffer()));
    const now = kindsOf([out])[out];
    for (const k of have.filter((x) => TAKEN.includes(x))) ok(now.includes(k), `${f}: ${k} is in the merged book`);
    eq(now.includes('refines file-as of author'), sort && theirs, `${f}: a sort name in the merged book when the book gives its author one, and the merged book has that author`);
    if (theirs) { said += names.length; sorts += sort; eq(own.lost, names.length, `${f}: the number for the line before the merge`); }
  }
  ok(sorts >= 3, 'books that give their author a sort name: ' + sorts);
  const names = async (f) => (await R.openBook(Z.byteSource(await blobOf(path.join(dir, f))))).lost.map((x) => `${x.why} ${x.path}`);
  eq([await names('s02-epub2.epub'), (await names('s14-full-record.epub')).slice(0, 3), (await names('s15-old-record.epub'))[0]], [['detail dc:creator'], ['detail dc:identifier', 'detail dc:title', 'detail dc:creator'], 'detail dc:language'], 'an illustrator, an ISBN, a subtitle and a translator, a second language: said; the title, the author, the first language and the book\'s identifier are not');
  const only = await M.mergeBooks([{ input: await blobOf(path.join(dir, 's14-full-record.epub')), name: 'a' }, books[0]], choices());
  eq([only.summary.notTested, (await R.readBook(await blobOf(path.join(dir, 's14-full-record.epub')))).notTested, only.summary.left.length], [[], [], 1], 'bindings and collections are not said to be carried over; a book with nothing to say has no line');
  // an NCX beside a navigation document: its further lists are said too, and one that cannot be read does not stop the book
  const { readZip, writeZip, entryOf, textOf } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href), part = (f, x) => readZip(new Uint8Array(fs.readFileSync(path.join(dir, f)))).find((e) => e.name === x);
  const both = (ncx) => R.openBook(Z.byteSource(new Blob([writeZip([...readZip(new Uint8Array(fs.readFileSync(path.join(dir, 's14-full-record.epub')))).map((e) => (e.name === 'EPUB/package.opf' ? entryOf(e.name, textOf(e).replace('</manifest>', '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>').replace('<spine>', '<spine toc="ncx">')) : e)), entryOf('EPUB/toc.ncx', ncx)])])));
  const lists = async (ncx) => { const b = await both(ncx); return [b.tocFrom, b.lost.filter((x) => x.why === 'list').map((x) => x.path)]; };
  eq([await lists(textOf(part('s15-old-record.epub', 'OEBPS/toc.ncx'))), await lists('<ncx><navMap>')], [['nav', ['page-list', 'landmarks', 'loi', 'navList']], ['nav', ['page-list', 'landmarks', 'loi']]], 'an NCX beside a navigation document: its further list said, and one that is cut off is passed over');
  // two books that give one author two sort names: neither is chosen, and both are said; one that they agree on is written once
  // (upper and lower case of the author apart, as the page's list of authors takes them for one)
  const opf = (f, change) => ({ name: f, input: new Blob([writeZip(readZip(new Uint8Array(fs.readFileSync(path.join(dir, f)))).map((e) => (/\.opf$/.test(e.name) ? entryOf(e.name, change(textOf(e))) : e)))]) });
  const sortOf = async (...list) => { const r = await M.mergeBooks(list, choices({ authors: ['Writer Fifteen'] })); return [[...textOf(readZip(new Uint8Array(await r.blob.arrayBuffer())).find((x) => x.name === 'content.opf')).matchAll(/property="file-as">([^<]*)/g)].map((m) => m[1]), r.summary.left.map((b) => b.kinds.some((k) => k.names.includes('spellings')))]; };
  const old = (change = (t) => t) => opf('s15-old-record.epub', change);
  eq([await sortOf(old(), old((t) => t.replace('Fifteen, Writer', 'Writer, F.'))), await sortOf(old(), old((t) => t.replace('>Writer Fifteen<', '>WRITER Fifteen<')))], [[[], [true, true]], [['Fifteen, Writer'], [false, false]]], 'two sort names for one author: neither written, said for both books; the same one: written once, not said');
  // what the samples do not hold: attributes that EPUB 2 gave a title, an item and the spine, a chain of elements that refine
  // each other, one that refines a file, one that refines nothing and one that refines itself
  const lost = async (f, change) => R.lostOf((await R.openBook(Z.byteSource(opf(f, change).input))).lost).map((x) => x.path), plain15 = await lost('s15-old-record.epub', (t) => t), more15 = async (change) => (await lost('s15-old-record.epub', change)).filter((x) => !plain15.includes(x));
  const add = (x) => (t) => t.replace('</metadata>', `${x}</metadata>`);
  eq([await more15((t) => t.replace('<dc:title>', '<dc:title opf:file-as="Record, Old">')), await more15((t) => t.replace('<item id="c1"', '<item required-namespace="x" id="c1"')), (await lost('s03-no-toc.epub', (t) => t.replace('<spine', '<spine page-map="m"'))),
    await more15(add('<dc:subject id="u">x</dc:subject><meta refines="#u" property="authority" id="v">y</meta><meta refines="#v" property="term" id="w">z</meta>')), await more15(add('<meta refines="#c1" property="schema:duration">1</meta>')), await more15(add('<meta refines="#none" property="file-as">x</meta>')), await more15(add('<meta id="z" refines="#z" property="round">x</meta>'))],
  [['spellings'], ['required-namespace'], ['page-list'], ['dc:subject'], ['schema:duration'], ['spellings'], ['round']], 'said: a sort name of the title, an attribute of an item, a page map, something given to a file, to nothing or to itself; what is given to a subject goes with it');
  lines.push(`${met.size} kinds of things in the package documents and contents files of ${all.length} books: each taken over, replaced by the merged book's own, or said book by book (${said} said); the author's sort name of ${sorts} books taken over when the merged book has that author, else said`);
}
{ // a list of obscured fonts whose font is not in the book: the list is left out and said, no font counted
  const { readZip, writeZip, entryOf } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href), z = readZip(new Uint8Array(fs.readFileSync(path.join(dir, 's04-obfuscated.epub'))));
  const b = await R.openBook(Z.byteSource(new Blob([writeZip([...readZip(new Uint8Array(fs.readFileSync(path.join(dir, 's01-nested.epub')))), entryOf('META-INF/encryption.xml', textOf(fs.readFileSync(path.join(dir, 's04-obfuscated.epub')), z.find((x) => /encryption/.test(x.name)).name))])])));
  eq([b.left, b.counts.metaInf, b.counts.obfuscated], [[{ path: 'META-INF/encryption.xml', why: 'fontlist' }], 1, 0], 'a list of obscured fonts with none of them in the book');
}
{ // a setting of a whole book: written once for the merged book when every book has the same one, else given to the pages
  // of the book that has it (layout, orientation, spread, flow) or not written, and said (Apple's specified-fonts)
  const { readZip, writeZip, entryOf } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href);
  const APPLE = 'META-INF/com.apple.ibooks.display-options.xml', options = (platform, o) => `<?xml version="1.0"?><display_options><platform name="${platform}">${Object.entries(o).map(([k, v]) => `<option name="${k}">${v}</option>`).join('')}</platform></display_options>`;
  const make = (f, o = {}) => { // a made-up book with its package document changed, or with a display options file
    const z = readZip(new Uint8Array(fs.readFileSync(path.join(dir, f)))).filter((x) => !(o.apple && x.name === APPLE)).map((x) => (o.opf && /package\.opf$/.test(x.name) ? entryOf(x.name, o.opf(textOf(fs.readFileSync(path.join(dir, f)), x.name))) : x));
    return { name: f, input: new File([writeZip(o.apple ? [...z, entryOf(APPLE, o.apple)] : z)], f) };
  };
  const merged = async (...list) => {
    const r = await M.mergeBooks(list, choices()), t = textOf(Buffer.from(await r.blob.arrayBuffer()), 'content.opf');
    ok(allHold(r.check), 'six checks hold');
    return { fixed: [r.summary.fixed, r.summary.fixedWhole], fonts: [r.summary.ownFonts, r.summary.fontsWhole], whole: [...t.matchAll(/<meta property="((?:rendition|ibooks):[^"]+)">([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`),
      prefix: / prefix="ibooks: http:\/\/vocabulary\.itunes\.apple\.com\/rdf\/ibooks\/vocabulary-extensions-1\.0\/"/.test(t), pages: [...t.matchAll(/<itemref idref="b(\d+)[^"]*"[^>]*?(?: properties="([^"]*)")?\/>/g)].map((m) => `${m[1]} ${m[2] || '-'}`) };
  };
  const s01 = () => make('s01-nested.epub'), s05 = (o) => make('s05-fixed.epub', o), s02 = (o) => make('s02-epub2.epub', o);
  const both = 'rendition:layout-pre-paginated rendition:spread-none', none = { fixed: [0, 0], fonts: [0, 0], whole: [], prefix: false };
  eq(await merged(s05(), s05()), { ...none, fixed: [2, 1], whole: ['rendition:layout pre-paginated', 'rendition:spread none'], pages: ['01 -', '01 page-spread-left', '02 -', '02 page-spread-left'] }, 'two fixed-layout books: the layout is the merged book\'s, no page repeats it');
  const mixed = await merged(s05(), s01());
  eq([mixed.fixed, mixed.whole, mixed.pages.filter((x) => x.startsWith('01')), mixed.pages.filter((x) => x.startsWith('02') && !x.endsWith('-'))], [[1, 0], [], [`01 ${both}`, `01 page-spread-left ${both}`], []], 'a fixed-layout book and one of flowing text: the layout on the pages of the first only');
  // flow; a page's own value goes before its book's
  const flow = (o) => s05({ opf: (t) => t.replace('pre-paginated</meta>', 'reflowable</meta><meta property="rendition:flow">scrolled-continuous</meta>').replace('page-spread-left', o || 'page-spread-left') });
  eq([(await merged(flow(), flow())).whole, (await merged(flow('rendition:flow-paginated'), s01())).pages.slice(0, 2)], [['rendition:spread none', 'rendition:flow scrolled-continuous'], ['01 rendition:spread-none rendition:flow-scrolled-continuous', '01 rendition:flow-paginated rendition:spread-none']], 'scrolling pages: for the whole book, or each page of the book that has it but one with its own value');
  eq((await merged(s05({ opf: (t) => t.replace('page-spread-left', 'rendition:layout-reflowable') }), s01())).pages.slice(0, 2), [`01 ${both}`, '01 rendition:layout-reflowable rendition:spread-none'], 'a flowing page of a fixed-layout book keeps its own layout, without a second one');
  // Apple's display options of an EPUB 2 book: fixed layout read as such, and only the options for every device
  const fix2 = options('*', { 'fixed-layout': 'true', 'specified-fonts': 'true' });
  eq((await R.readBook(s02({ apple: fix2 }).input)).fixed, true, 'an EPUB 2 book whose display options say fixed layout is one');
  eq((({ fixed, fonts, whole }) => ({ fixed, fonts, whole }))(await merged(s02({ apple: fix2 }), s05())), { fixed: [2, 1], fonts: [1, 0], whole: ['rendition:layout pre-paginated'] }, 'with a fixed-layout EPUB 3 book: the layout is the merged book\'s; the fonts setting of one book only is counted, not written');
  for (const [apple, why] of [[options('iphone', { 'fixed-layout': 'true', 'specified-fonts': 'true' }), 'for one device only'], ['<display_options><platform name="*">', 'cut off']]) {
    const x = await merged(s02({ apple }), s02());
    eq([x.fixed, x.fonts, x.whole], [[0, 0], [0, 0], []], `display options ${why}: not used, the book merged`);
  }
  eq((await R.readBook(make('s01-nested.epub', { apple: fix2 }).input)).fixed, false, 'an EPUB 3 book has its layout in its package document: the file does not make it a fixed-layout book');
  // the fonts setting: from the file, or from the package document of an EPUB 3 book; written when every book has it
  const s12 = () => make('s12-meta-inf.epub'), meta = (v) => make('s01-nested.epub', { opf: (t) => t.replace('</metadata>', `<meta property="ibooks:specified-fonts">${v}</meta></metadata>`), ...(v === 'false' ? { apple: fix2 } : {}) });
  const all = await merged(s12(), meta('true'));
  eq([all.fonts, all.whole, all.prefix], [[2, 1], ['ibooks:specified-fonts true'], true], 'every book asks for its own fonts: the merged book too, with the prefix declared');
  for (const other of [s01(), meta('false')]) { const x = await merged(s12(), other); eq([x.fonts, x.whole, x.prefix], [[1, 0], [], false], 'one book asks: not written, counted'); }
  lines.push('layout, orientation, spread, flow and Apple\'s fonts setting: for the whole merged book when every book has the same, else on the pages of the book that has it (the fonts setting: counted)');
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
  // a page whose bytes are not the ones its checksum was made of: the list shows the book as it does the others, and the
  // merge stops at that book; one whose package document is damaged is refused in the list
  const { readZip, writeZip, entryOf } = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href);
  const spoil = (name) => new Blob([writeZip(readZip(new Uint8Array(good)).map((x) => (x.name === name ? { ...x, crc: (x.crc ^ 1) >>> 0 } : x)))]);
  const inPage = spoil('EPUB/text/ch2.xhtml'), inPackage = spoil('EPUB/package.opf');
  err = null;
  try { await M.mergeBooks([books[1], { input: inPage, name: 'page.epub' }], choices()); } catch (e) { err = e; }
  eq([(await R.readBook(inPage)).error, (await R.readBook(inPackage)).error.code, err && err.code, err && err.info.book, err && err.info.name], [undefined, 'damaged', 'book', 2, 'page.epub'], 'damage in a page is not seen in the list and stops the merge, naming the book; damage in the package document is seen in the list');
  // a cover picture over 16 MiB: no picture in the list, and in the merged book with every byte
  const bigCover = { name: 'big-cover.epub', input: new Blob([writeZip(readZip(new Uint8Array(good)).map((x) => (x.name === 'EPUB/images/cover.png' ? entryOf(x.name, '0'.repeat(17 * 1048576)) : x)))]) };
  const seen = await R.readBook(bigCover.input, { cover: true }), over = await M.mergeBooks([bigCover, books[1]], choices()), copied = readZip(new Uint8Array(await over.blob.arrayBuffer())).find((x) => x.name === 'b01/EPUB/images/cover.png');
  eq([seen.error, seen.hasCover, seen.picture, seen.pictureOver, copied && copied.usize], [undefined, true, null, true, 17 * 1048576], 'a cover picture over 16 MiB: not shown in the list, and merged');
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
