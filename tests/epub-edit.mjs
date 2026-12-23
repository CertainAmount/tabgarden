// Edit EPUB Metadata in Node: the made-up books of research/edit-epub-metadata/make_samples.py (written file by file
// with Python's zipfile; expected.json is written next to the XML of each book, not read back from the files) are read
// with src/epub-edit.js readForEdit as the page's worker does and compared with the answers; then edited (the edits of
// research/edit-epub-metadata/mutate.mjs), and each edited file is read again by research/edit-epub-metadata/check.py
// (a second reader in Python, written apart from the page's code), which counts the six checks itself, compares the
// compressed bytes of every file not changed with the book before and the package document token by token. The page's
// checks (checkEdited) and check.py are first given broken copies of an edited file and must report each. The real
// books of fixtures/public-samples/epub (W3C's EPUB 3 samples) are edited and judged the same way. Then: what is
// refused before anything is written (required values, language, date, series number, a locked identifier, pictures),
// nothing changed, values that XML must escape, entities never expanded, the limits, and the time of the edits.
import './tmp-root.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';
import { difference, partsOf } from './zip-parts.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/edit-epub-metadata');
const PUB = path.join(ROOT, '..', 'fixtures/public-samples/epub');
const E = await import(pathToFileURL(path.join(ROOT, 'src/epub-edit.js')).href);
const X = await import(pathToFileURL(path.join(ROOT, 'src/epub-xml.js')).href);
const MU = await import(pathToFileURL(path.join(RES, 'mutate.mjs')).href);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-epub-edit-'));
execFileSync('python3', ['-I', path.join(RES, 'make_samples.py'), dir], { stdio: 'ignore' });
const EXP = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const blobOf = async (f) => new File([await fs.openAsBlob(f)], path.basename(f));
const pic = (f) => new Uint8Array(fs.readFileSync(path.join(dir, f)));
const allHold = (c) => E.CHECKS.every((k) => c[k].wrong === 0) && c.mimetype.checked > 0 && c.package.checked > 0;
const NOW = new Date('2026-12-08T00:00:00Z');
const same = (f, o = {}) => ({ ...f, authors: f.authors.map((a) => ({ key: a.key, name: a.name })), seriesName: f.series.name, seriesNumber: f.series.number, ...o });
const refusal = async (p) => { try { await p; return null; } catch (e) { if (!(e instanceof E.EditError)) throw e; return e; } };

// ---------- the made-up books against the answers ----------
const goods = Object.keys(EXP).filter((f) => !EXP[f].refuse).sort(), refused = Object.keys(EXP).filter((f) => EXP[f].refuse).sort();
const read = {};
for (const f of goods) {
  const r = await E.readForEdit(await blobOf(path.join(dir, f)));
  const e = EXP[f];
  ok(!r.error, `${f}: read (${JSON.stringify(r.error)})`);
  read[f] = r;
  const fl = r.fields;
  eq({ title: fl.title, authors: fl.authors.map((a) => a.name), sortNames: fl.authors.map((a) => a.sortName), language: fl.language, publisher: fl.publisher, date: fl.date, description: fl.description,
    subjects: fl.subjects, rights: fl.rights, identifier: fl.identifier, series: { kind: fl.series.kind, name: fl.series.name, number: fl.series.number },
    version: r.version, epub2: r.epub2, chapters: r.chapters, files: r.files, idLock: r.idLock },
  { title: e.title, authors: e.authors, sortNames: e.sortNames, language: e.language, publisher: e.publisher, date: e.date, description: e.description,
    subjects: e.subjects, rights: e.rights, identifier: e.identifier, series: e.series, version: e.version, epub2: e.epub2, chapters: e.chapters, files: e.files, idLock: e.idLock }, `${f}: what the page shows`);
  for (const [k, v] of Object.entries(e.counts)) eq(r.counts[k], v, `${f}: count ${k}`);
  eq(r.counts.notTested, e.notTested || [], `${f}: not tested`);
  const cov = r.cover ? { type: r.cover.type, width: r.picture.info.width, height: r.picture.info.height, pages: r.cover.pages.length, svg: r.cover.pages.some((p) => p.svg) } : null;
  eq(cov, e.cover ? { type: e.cover.type, width: e.cover.width, height: e.cover.height, pages: e.cover.pages, svg: e.cover.svg } : null, `${f}: the cover`);
}
for (const f of refused) { const r = await E.readForEdit(await blobOf(path.join(dir, f))); eq(r.error && r.error.code, EXP[f].refuse, `${f}: refused as ${EXP[f].refuse}`); }
lines.push(`${goods.length} made-up books read as written down (each value, authors with their sort names, series, counts, cover and its pages); ${refused.length} refused with their reason`);

// ---------- edited, then judged by check.py ----------
const pyRows = [];
for (const e of MU.edits) {
  const x = await MU.runEdit(E, dir, e, dir, NOW);
  ok(allHold(x.r.check), `${e.name}: the page's six checks hold (${JSON.stringify(x.r.check)})`);
  ok(x.j.j && x.j.status === 0, `${e.name}: check.py holds: ${x.j.text.slice(0, 600)}`);
  for (const k of E.CHECKS) eq([x.j.j.checks[k].checked > 0 || k === 'cover', x.j.j.checks[k].wrong], [true, 0], `${e.name}: check.py ${k}`);
  for (const [k, v] of Object.entries(e.summary || {})) eq(x.r.summary[k], v, `${e.name}: summary ${k}`);
  pyRows.push(x);
}
// the made-up books each: the title changed and a JPEG cover given (the six checks of the page and of check.py)
for (const f of goods) {
  const r = await E.editBook(await blobOf(path.join(dir, f)), same(read[f].fields, { title: read[f].fields.title + ' (edited)' }), { picture: pic('new-cover.jpg'), now: NOW });
  ok(allHold(r.check), `${f}: title and cover: the page's checks hold`);
  const p = path.join(dir, `t-${f}`); fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer()));
  const cov = read[f].cover, allow = cov ? [cov.path, ...cov.pages.map((x) => x.path)] : [];
  const j = MU.judge(p, path.join(dir, f), path.join(dir, 'new-cover.jpg'), { allow, title: read[f].fields.title + ' (edited)', cover_type: 'image/jpeg', broken_refs: 0 });
  ok(j.status === 0, `${f}: title and cover: check.py holds: ${j.text.slice(0, 600)}`);
  eq(j.j.facts.dropped, EXP[f].counts.unsafe, `${f}: only the names that point out of the book are left out`);
  const d = difference(fs.readFileSync(path.join(dir, f)), Buffer.from(await r.blob.arrayBuffer()));
  const all = partsOf(fs.readFileSync(path.join(dir, f))).map((x) => x.name), kept = [...r.before.entries.keys()];
  eq(d.gone, all.filter((x, i) => x.startsWith('/') || x.split('/').includes('..') || all.indexOf(x) < i).sort(), `${f}: left out, by name: a path out of the book, a name's second file`);
  eq([d.changed.filter((x) => kept.includes(x)), kept.length], [[], r.kept], `${f}: every file said to be kept has the bytes it had`);
  eq([d.gone.length, d.added.length], [r.summary.unsafe + r.summary.dupNames, r.summary.coverAdded], `${f}: what the copy leaves out (${d.gone.join(', ')}) and adds (${d.added.join(', ')}) is what the page counts`);
}
// names a ZIP should not hold: a \ or a / in front is saved as the path without them, and counted; what the copy lacks and
// has besides is what the page counts, by name
{
  const { readZip, writeZip } = await import(pathToFileURL(path.join(ROOT, 'research/merge-epub/mutate.mjs')).href);
  const f = 'e01-full.epub', z = readZip(new Uint8Array(fs.readFileSync(path.join(dir, f)))), page = z.find((x) => /\.xhtml$/.test(x.name) && !/nav|cover/.test(x.name));
  const bent = page.name.replace(/\//g, '\\'), before = writeZip([...z.map((x) => (x === page ? { ...x, name: bent } : x)), { ...page, name: '/loose.txt' }]);
  const input = new File([before], f), r0 = await E.readForEdit(input), r = await E.editBook(input, same(r0.fields, { title: 'Bent Paths' }), { now: NOW });
  eq([r0.counts.renamed, r0.counts.unsafe, r0.counts.extra, r.summary.renamed], [2, 0, 1, 2], 'a \\ and a / in front: counted when read and when saved, not as an unsafe path');
  const d = difference(before, Buffer.from(await r.blob.arrayBuffer()));
  eq([d.gone, d.added], [['/loose.txt', bent].sort(), [page.name, 'loose.txt'].sort()], 'the two files saved under the path without them, no other name changed');
  ok(allHold(r.check), 'the page\'s six checks hold');
  eq((await E.readForEdit(await blobOf(path.join(dir, f)))).counts.renamed, 0, 'a book with names as they should be: none');
}
// bindings and collections (Merge EPUB leaves them out): the copy has them as they were written, and the list of features
// not tried in a reading app names them
{
  execFileSync('python3', ['-I', path.join(ROOT, 'research/merge-epub/make_samples.py'), path.join(dir, 'merge')], { stdio: 'ignore' });
  const { readZip, textOf } = await import(pathToFileURL(path.join(ROOT, 'research/merge-epub/mutate.mjs')).href);
  const input = await blobOf(path.join(dir, 'merge/s14-full-record.epub')), r0 = await E.readForEdit(input), r = await E.editBook(input, same(r0.fields, { title: 'Record Edited' }), { now: NOW });
  const opf = (b) => textOf(readZip(new Uint8Array(b)).find((x) => x.name === 'EPUB/package.opf')), was = opf(await input.arrayBuffer()), now = opf(await r.blob.arrayBuffer());
  const parts = (t) => [/<bindings>.*<\/bindings>/s, /<collection .*<\/collection>/s].map((re) => (re.exec(t) || [''])[0]);
  ok(parts(was).every((x) => x.length > 40) && now.includes('Record Edited'), 'the book has bindings and a collection, and the title was changed');
  eq([parts(now), r.summary.notTested], [parts(was), ['bindings', 'collections']], 'bindings and a collection stay in the copy as they were, and are named as not tried in reading apps');
}
// the cover's other users, a cover with no cover page, the look for them counted, read-aloud audio carried as it is
{
  const f11 = 'e11-overlay-names.epub', in11 = await blobOf(path.join(dir, f11)), seen = [];
  const r11 = await E.editBook(in11, same(read[f11].fields), { picture: pic('new-cover.jpg'), now: NOW, onProgress: (p) => seen.push(p) });
  eq([r11.summary.coverReplaced, r11.summary.coverUsers, r11.summary.coverNoPage], [1, 2, 0], 'a JPEG over a JPEG that a chapter and a style sheet (percent-encoded, from another folder) also show: both counted, a picture of the same name in another folder not');
  // the links of a page, resolved from its folder
  ok(E.linksTo('<img src="../images/cover.jpg"/>', 'EPUB/text/c.xhtml', 'EPUB/images/cover.jpg') && E.linksTo('a { background: url(../images/cover%2Ejpg) }', 'EPUB/css/a.css', 'EPUB/images/cover.jpg')
    && !E.linksTo('<img src="../other/cover.jpg"/>', 'EPUB/text/c.xhtml', 'EPUB/images/cover.jpg') && !E.linksTo('<img src="images/cover.jpg"/>', 'EPUB/text/c.xhtml', 'EPUB/images/cover.jpg')
    && !E.linksTo('<img src="../images/old-cover.jpg"/>', 'EPUB/text/c.xhtml', 'EPUB/images/cover.jpg') && !E.linksTo('<img src="../images/cover.jpg.bak"/>', 'EPUB/text/c.xhtml', 'EPUB/images/cover.jpg'),
    'links to the cover: resolved from the folder of the page (../, percent-encoding), another folder or a longer name not counted');
  // a folder entry of the ZIP is not a file
  eq(read[f11].files, EXP[f11].files, 'a folder entry is not counted as a file');
  // a CR LF text: lines put in as the last children of an element with none end with CR LF
  { const t = '<m>\r\n</m>', root = X.parseXml(t, undefined, { pos: true }), ed = E.editor(root.source); ed.into(root, ['<x/>', '<y/>']); const out = ed.text(); ok(out.includes('\r\n<x/>\r\n<y/>') && !/(?<!\r)\n/.test(out), 'CR LF: lines put in an element with no child end with CR LF: ' + JSON.stringify(out)); }
  // Adobe's font method: the identifier locked, said as that method
  const f12 = 'e12-adobe-font.epub';
  const lock12 = await refusal(E.editBook(await blobOf(path.join(dir, f12)), same(read[f12].fields, { identifier: 'urn:uuid:other' }), { now: NOW }));
  eq([read[f12].idLock, lock12 && lock12.code, lock12 && lock12.info.method], ['adobe', 'locked', 'adobe'], 'Adobe font method: the identifier locked, with that method');
  const looks = seen.filter((p) => p.what === 'look');
  ok(looks.length > 0 && looks.every((p) => p.files === looks[0].files) && looks.at(-1).file === looks.at(-1).files, 'the look for other users of the picture is counted file by file');
  eq(read[f11].counts.notTested, ['media-overlays'], 'read-aloud audio: said as not tested in reading apps');
  const r1 = await E.editBook(await blobOf(path.join(dir, 'e01-full.epub')), same(read['e01-full.epub'].fields), { picture: pic('new-cover.jpg'), now: NOW });
  eq([r1.summary.coverReplaced, r1.summary.coverUsers], [1, 0], 'a JPEG over a JPEG that only the cover page shows: no other user');
  const in6 = await blobOf(path.join(dir, 'e06-prefixed.epub'));
  const r6 = await E.editBook(in6, same(read['e06-prefixed.epub'].fields), { picture: pic('new-cover.png'), now: NOW });
  eq([r6.summary.coverAdded, r6.summary.coverNoPage, r6.summary.coverPages], [1, 1, 0], 'a PNG over a JPEG with no cover page found: said, no page changed');
  const r6j = await E.editBook(in6, same(read['e06-prefixed.epub'].fields), { picture: pic('new-cover.jpg'), now: NOW });
  eq([r6j.summary.coverReplaced, r6j.summary.coverUsers], [1, 1], 'a JPEG over a JPEG that a chapter shows next to its text: counted');
  const r2 = await E.editBook(await blobOf(path.join(dir, 'e02-epub2-svg.epub')), same(read['e02-epub2-svg.epub'].fields, { title: 'Harbour Letters, Edited' }), { now: NOW });
  eq([r2.summary.modifiedSet, r2.rows.some((x) => x.field === 'modified')], [0, false], 'EPUB 2: no time of change set');
  // a CR LF package document: the lines put in end with CR LF
  const crlf = pyRows[MU.edits.findIndex((e) => e.name.startsWith('CR LF package document'))];
  ok(crlf && crlf.r.rows.some((x) => x.field === 'publisher') && crlf.j.j.facts.opf_wrong === undefined, 'CR LF package document: elements put in, and check.py finds no bare LF');
}
lines.push(`${MU.edits.length} edits (research/edit-epub-metadata/mutate.mjs) and title + JPEG cover on each of ${goods.length} books: the page's six checks and check.py's seven hold, every file not changed has the compressed bytes it had`);

// ---------- the checks catch what they are meant to catch ----------
{
  const base = pyRows[0];
  const before = path.join(dir, MU.edits[0].book), picture = path.join(dir, MU.edits[0].picture);
  for (const m of MU.mutations) {
    const b = await m.make(new Uint8Array(fs.readFileSync(base.p)), dir);
    const p = path.join(dir, `m-${m.name}.epub`); fs.writeFileSync(p, b);
    const j = MU.judge(p, before, picture, { changed: MU.edits[0].expect.changed });
    ok(j.j && j.j.checks[m.check].wrong > 0, `${m.name}: check.py reports it under ${m.check}: ${j.text.slice(0, 300)}`);
    if (m.check !== 'opf') { const c = await E.checkEdited(new Blob([b]), base.r.before); ok(c[m.check].wrong > 0, `${m.name}: the page reports it under ${m.check}: ${JSON.stringify(c)}`); }
  }
  lines.push(`${MU.mutations.length} broken copies of an edited file: each reported under its check by check.py, and by the page (but the ${MU.mutations.filter((m) => m.check === 'opf').length} of the package document's other text, a check of check.py alone)`);
}

// ---------- the public samples ----------
{
  const files = fs.readdirSync(PUB).filter((f) => f.endsWith('.epub')).sort();
  let k = 0;
  for (const f of files) {
    const input = await blobOf(path.join(PUB, f));
    const r0 = await E.readForEdit(input);
    ok(!r0.error, `${f}: read`);
    for (const pf of ['new-cover.jpg', 'new-cover.png']) {
      const r = await E.editBook(input, same(r0.fields, { title: 'Edited Title' }), { picture: pic(pf), now: NOW });
      ok(allHold(r.check), `${f} + ${pf}: the page's checks hold (${JSON.stringify(r.check)})`);
      const p = path.join(dir, `pub-${k++}.epub`); fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer()));
      const allow = r0.cover ? [r0.cover.path, ...r0.cover.pages.map((x) => x.path)] : [];
      const j = MU.judge(p, path.join(PUB, f), path.join(dir, pf), { allow, title: 'Edited Title', broken_refs: 0, cover_items: r0.epub2 ? 0 : 1 });
      ok(j.status === 0, `${f} + ${pf}: check.py holds: ${j.text.slice(0, 600)}`);
    }
  }
  lines.push(`${files.length} public samples (W3C): title changed and a JPEG, then a PNG cover given: the page's six checks and check.py's seven hold`);
}

// ---------- refused before anything is written ----------
{
  const f = 'e01-full.epub', f0 = read[f].fields, input = await blobOf(path.join(dir, f));
  const cases = [
    ['an empty title', { title: '' }, null, 'required'],
    ['an empty language', { language: '' }, null, 'required'],
    ['an empty identifier', { identifier: ' ' }, null, 'required'],
    ['a language that is not a language tag', { language: 'english!' }, null, 'language'],
    ['a date that is not a date', { date: '2026-13-45' }, null, 'date'],
    ['a series number that is not a number', { seriesNumber: 'two' }, null, 'position'],
    ['nothing changed', {}, null, 'nothing'],
    ['bytes that are not a picture', {}, 'not-a-picture.jpg', 'picture'],
    ['a PNG cut short', {}, 'cut.png', 'picture'],
    ['a GIF on a book whose cover is a JPEG', {}, 'tiny.gif', 'picture-type'],
  ];
  for (const [what, o, p, code] of cases) {
    const e = await refusal(E.editBook(input, same(f0, o), { picture: p ? pic(p) : null, now: NOW }));
    eq(e && e.code, code, `${what}: refused as ${code}`);
  }
  const big = await refusal(E.editBook(input, same(f0), { picture: pic('new-cover.jpg'), limits: { picture: 1000 }, now: NOW }));
  eq(big && big.code, 'picture-big', 'a picture over the limit: refused');
  const lock = await refusal(E.editBook(await blobOf(path.join(dir, 'e05-obfuscated.epub')), same(read['e05-obfuscated.epub'].fields, { identifier: 'urn:uuid:other' }), { now: NOW }));
  eq(lock && [lock.code, lock.info.method], ['locked', 'idpf'], 'obscured fonts: the identifier cannot be changed');
  const same5 = await E.editBook(await blobOf(path.join(dir, 'e05-obfuscated.epub')), same(read['e05-obfuscated.epub'].fields, { title: 'Font Book, Edited' }), { now: NOW });
  ok(allHold(same5.check), 'obscured fonts: the title can be changed, the fonts copied as they were');
  lines.push(`${cases.length + 2} refusals with their reason before anything is written (required values, language tag, date, series number, nothing changed, pictures, the picture limit, a locked identifier); obscured fonts: other values still change`);
}

// ---------- values XML must escape, entities, the empty element ----------
{
  const f = 'e01-full.epub', input = await blobOf(path.join(dir, f));
  const hostile = 'A </dc:title><dc:title>B & "C" \'D\' <x/> ]]> &amp;';
  const r = await E.editBook(input, same(read[f].fields, { title: hostile, authors: [{ key: 0, name: hostile }], description: 'line 1\nline 2 <b>', subjects: ['<s>'] }), { now: NOW });
  ok(allHold(r.check), 'markup in values: the checks hold');
  const p = path.join(dir, 'hostile.epub'); fs.writeFileSync(p, Buffer.from(await r.blob.arrayBuffer()));
  const j = MU.judge(p, path.join(dir, f), null, { title: hostile.replace(/\s+/g, ' '), authors: [hostile.replace(/\s+/g, ' ')], description: 'line 1\nline 2 <b>', subjects: ['<s>'] });
  ok(j.status === 0, 'markup in values: read back as written by check.py: ' + j.text.slice(0, 500));
  const back = await E.readForEdit(r.blob);
  eq(back.fields.title, hostile.replace(/\s+/g, ' '), 'markup in values: read back by the page as given');
  const ent = read['e08-entities.epub'];
  eq(ent.fields.title, EXP['e08-entities.epub'].title, 'an entity of a document type declaration is shown as written, never expanded');
  const r8 = await E.editBook(await blobOf(path.join(dir, 'e08-entities.epub')), same(ent.fields, { publisher: 'P & Q' }), { now: NOW });
  const t8 = await E.readForEdit(r8.blob);
  eq([t8.fields.title, t8.fields.publisher], [EXP['e08-entities.epub'].title, 'P & Q'], 'entities: the title left as written when another value changes');
  const r9 = await E.editBook(await blobOf(path.join(dir, 'e09-odd-zip.epub')), same(read['e09-odd-zip.epub'].fields, { publisher: 'Filled In' }), { now: NOW });
  eq((await E.readForEdit(r9.blob)).fields.publisher, 'Filled In', 'an empty element (<dc:publisher/>) given a value');
  eq(r9.summary.mimetypeFixed, 1, 'a mimetype that was compressed and not first: written first and stored');
  lines.push('markup and quotes in values written escaped and read back as given (by the page and check.py); entities of a declaration never expanded; an empty element given a value');
}

// ---------- limits ----------
{
  const f = 'e01-full.epub', input = await blobOf(path.join(dir, f));
  const r = (o) => E.readForEdit(input, { limits: o });
  eq((await r({ bytes: 100 })).error.code, 'too-big', 'bytes of the file');
  eq((await r({ entries: 5 })).error.code, 'entries', 'entries of the ZIP');
  eq((await r({ unpacked: 1000 })).error.code, 'unpacked', 'unpacked bytes, counted while they come out');
  eq((await r({ entry: 1000 })).error.code, 'entry', 'one entry unpacked');
  const w = await refusal(E.editBook(input, same(read[f].fields, { title: 'Y' }), { limits: { out: 1000 }, now: NOW }));
  eq(w && w.code === 'limit' && w.info.code, 'out', 'bytes written');
  const w2 = await refusal(E.editBook(input, same(read[f].fields, { title: 'Y' }), { limits: { outEntries: 3 }, now: NOW }));
  eq(w2 && w2.code === 'limit' && w2.info.code, 'outEntries', 'files written');
  lines.push('limits (bytes in, entries, unpacked, one entry, bytes out, files out) refuse with their name');
}

// ---------- time in step with the input ----------
{
  const opf = (k) => '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n' + '  <dc:subject>s</dc:subject>\n'.repeat(k) + '</metadata></package>';
  await linear(ok, { name: 'parseXml with offsets: a package of n subjects', make: (size) => { const s = opf(Math.floor(size / 28)); return () => X.parseXml(s, undefined, { pos: true }); } });
  await linear(ok, { name: 'applyEdits: n edits', make: (size) => { const k = Math.floor(size / 10), s = 'x'.repeat(k * 4), ed = Array.from({ length: k }, (_, i) => ({ from: i * 4, to: i * 4 + 2, text: 'yy' })); return () => E.applyEdits(s, ed); } });
  // a package of n creators, each with a refines (the details of each element were found by a scan of every meta: time
  // with the square of the package)
  const { ZipOut } = await import(pathToFileURL(path.join(ROOT, 'src/epub-merge.js')).href);
  const { crc32 } = await import(pathToFileURL(path.join(ROOT, 'src/sheet-read/zip.js')).href);
  const book = (k) => {
    const z = new ZipOut({ add() {} });
    const put = (name, text) => { const b = new TextEncoder().encode(text); z.add(name, { method: 0, crc: crc32(0, b), csize: b.length, usize: b.length, data: b }); };
    put('mimetype', 'application/epub+zip');
    put('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="p.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    let cr = '';
    for (let i = 0; i < k; i++) cr += `<dc:creator id="a${i}">A ${i}</dc:creator><meta refines="#a${i}" property="file-as">${i}, A</meta>\n`;
    put('p.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="u">x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-01T00:00:00Z</meta>\n${cr}</metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`);
    put('c.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>c</p></body></html>');
    return z.blob();
  };
  const r0 = await E.readForEdit(book(3));
  eq([r0.fields.authors.length, r0.counts.refines, r0.fields.authors.every((a) => a.sortName)], [3, 3, true], 'creators with refines: read with their sort names');
  // (timed on the elements themselves: reading a whole book of that many creators is mostly the XML reader, timed above,
  // and its time was within the limit only by a little on a busy machine)
  const els = (n) => { const at = (local, value) => ({ local, ns: '', value }); const c = [], m = []; for (let i = 0; i < n; i++) { c.push({ attrs: [at('id', `a${i}`)] }); m.push({ attrs: [at('refines', `#a${i}`), at('property', 'file-as')] }); } return { c, m }; };
  await linear(ok, { name: 'the refines of each of n creators', make: (size) => { const { c, m } = els(size); return () => { const of = E.refinesIndex(m); let k = 0; for (const x of c) k += of(x).length; if (k !== c.length) throw new Error('refines not found'); }; } });
  lines.push('the XML reader with offsets, the edits of a text and finding the refines of many creators take time in step with the input');
}

{ // the edited book's file name from its title (src/epub-merge.js bookName, which the page's outName calls after
  // putting the title on one line): a title is a value, so a slash in it stays in the name as _ (fileStem alone takes
  // what is before it for a folder, and that stays so for file names)
  const { fileStem } = await import(pathToFileURL(path.join(ROOT, 'src/safe-out.js')).href);
  const { bookName } = await import(pathToFileURL(path.join(ROOT, 'src/epub-merge.js')).href);
  const outName = (t) => bookName(t, 'edited');
  assert.ok(/const outName = \(title\) => bookName\(one\(title\), 'edited'\);/.test(fs.readFileSync(path.join(ROOT, 'src/tools/edit-epub-metadata.js'), 'utf8')), 'the page names the edited book with bookName'); n++;
  eq(['A/B Test', 'A\\B Test', 'a/b/c', 'Season 1/', '1/2 Price', 'Plain', ''].map(outName),
    ['A_B Test.epub', 'A_B Test.epub', 'a_b_c.epub', 'Season 1_.epub', '1_2 Price.epub', 'Plain.epub', 'edited.epub'], 'edited book names from titles with slashes');
  eq([fileStem('A/B Test.epub', { ext: /\.epub$/i }), fileStem('dir\\x.epub', { ext: /\.epub$/i })], ['B Test', 'x'], 'fileStem of a file name still takes the folder off');
  lines.push('the edited book\'s file name keeps a title\'s slashes as _');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(lines.join('\n') + `\n${n} checks passed`);
