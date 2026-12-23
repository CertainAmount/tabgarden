// Node check of src/pdf-meta.js (Remove PDF Metadata's engine) on the test files of
// research/remove-pdf-metadata/make-samples.mjs, without a browser:
//   - readMeta lists the information entries, the XMP properties (plain, Flate, UTF-16 BE and LE), the ID and the
//     counts of metadata on other parts and of what is not removed;
//   - after stripMeta with everything chosen and a save with saveOptions, no marker of a removed value is left
//     anywhere in the copy (raw bytes and Flate streams, as UTF-8, UTF-16 and hex), readMeta of the copy is empty, the
//     ID is new, the page count is the same, and pdf-lib wrote no name of its own;
//   - the markers of what is not removed (page text, JPEG Exif, attachment, form value, font, signature) are still there;
//   - choosing only some information entries removes only those; leaving XMP keeps it;
//   - an encrypted file is refused by pdf-lib with EncryptedPDFError (the page's sentence comes from that);
//   - (2026-12-23) one named check per place where something stayed without a word or was shown wrong: damaged objects,
//     form XObjects, article threads, signatures, pictures, the current trailer (tables, streams, both, linearized),
//     attachments without a /Type, widgets, a shared XMP packet, parts of an earlier version; long chains of bookmarks and
//     links; removed words that also stand elsewhere in the copy;
//   - src/pdf-reach.js reaches what a walk by nested calls reaches (tests/pdf-chains.mjs nestedReach), on every sample;
//   - metaJob: the same copy, byte for byte, in the worker's way and in slices on the page; counts that go up to their
//     total; Stop; limits; the worker file itself, run here with a stand-in for self.
// Run: node tests/pdf-meta.mjs
import './tmp-root.cjs'; // this run's temporary folders: one root, taken away at the end
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(HERE, '..');
const L = await import(pathToFileURL(path.join(SITE, 'node_modules/pdf-lib/dist/pdf-lib.esm.js')).href);
const E = await import(pathToFileURL(path.join(SITE, 'src/pdf-meta.js')).href);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdfmeta-'));
execFileSync(process.execPath, [path.join(SITE, 'research/remove-pdf-metadata/make-samples.mjs'), DIR], { stdio: 'ignore' });
const LIST = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));
const random = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 37 + 11) & 255; return b; };

// every place a marker could hide: raw bytes and Flate streams; UTF-8, UTF-16 BE/LE, and their hex digits
function hits(buf, marker) {
  const parts = [buf];
  const s = buf.toString('latin1');
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const a = m.index + m[0].length, b = s.indexOf('endstream', a);
    if (b < 0) continue;
    try { parts.push(zlib.inflateSync(buf.subarray(a, b), { finishFlush: zlib.constants.Z_SYNC_FLUSH })); } catch { /* not Flate */ }
  }
  const forms = [];
  for (const b of [Buffer.from(marker, 'utf8'), Buffer.from(marker, 'utf16le').swap16(), Buffer.from(marker, 'utf16le')]) forms.push(b, Buffer.from(b.toString('hex')), Buffer.from(b.toString('hex').toUpperCase()));
  let n = 0;
  for (const p of parts) for (const f of forms) for (let i = p.indexOf(f); i >= 0; i = p.indexOf(f, i + 1)) n++;
  return n;
}

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const load = async (b) => E.openPdf(L, new Uint8Array(b));
for (const x of LIST) {
  const src = fs.readFileSync(path.join(DIR, x.file));
  for (const m of [...x.remove, ...x.kept]) ok(hits(src, m) > 0, `${x.file}: the check cannot see ${m} in the original`);
  const doc = await load(src);
  const before = E.readMeta(L, doc);
  const pages = doc.getPageCount();
  const done = E.stripMeta(L, doc, { info: true, xmp: true, parts: true, authors: true, random });
  const out = Buffer.from(await doc.save(E.saveOptions));
  for (const m of x.remove) ok(hits(out, m) === 0, `${x.file}: ${m} left in the copy (${hits(out, m)} times)`);
  for (const m of x.kept) ok(hits(out, m) > 0, `${x.file}: ${m} (not removed by design) missing from the copy`);
  // every value left in the copy sits in a place the page names for this file (or in the general list: page text, fonts)
  for (const m of x.kept) { const w = x.where[m]; ok(w === 'pageText' || w === 'fontName' || !!before.keep[w], `${x.file}: ${m} stays in ${w}, but the page says nothing about ${w} for this file`); }
  ok(!/pdf-lib|TabGarden/i.test(out.toString('latin1')), `${x.file}: the copy names pdf-lib or the site`);
  const after = E.readMeta(L, await load(out));
  ok(after.info.length === 0 && after.xmp === null && after.parts.metadata === 0 && after.parts.pieceInfo === 0 && after.parts.thumbs === 0 && after.parts.threads === 0 && after.parts.authors === 0, `${x.file}: readMeta of the copy is not empty: ${JSON.stringify(after)}`);
  ok((await load(out)).getPageCount() === pages, `${x.file}: page count`);
  if (before.id) ok(after.id && after.id !== before.id && done.id, `${x.file}: new ID`);
  x.before = before; x.done = done;
}
const get = (f) => LIST.find((x) => x.file === f);
// what readMeta shows before
{
  const b = get('s02-xmp.pdf').before;
  assert.deepEqual(b.info.map((r) => r.key), ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Company']);
  assert.equal(b.info.find((r) => r.key === 'CreationDate').value, '1987-06-05 04:03:02 +09:00');
  assert.equal(b.info.find((r) => r.key === 'ModDate').value, '1988-07-06 05:04:03 UTC');
  const p = Object.fromEntries(b.xmp.props.map((r) => [r.name, r.value]));
  assert.equal(p['dc:title'], 'QZX02XTITLE & more'); assert.equal(p['dc:creator'], 'QZX02XCREATOR1; QZX02XCREATOR2');
  assert.equal(p['xmp:CreatorTool'], 'QZX02TOOL'); assert.equal(p['pdf:Producer'], 'QZX02XPRODUCER'); assert.equal(p['xmpMM:DocumentID'], 'uuid:QZX02DOCID');
  assert.equal(b.id, 'A1B2C3D4E5F60718293A4B5C6D7E8F90');
  for (const f of ['s03-xmp-flate.pdf', 's04-xmp-utf16be.pdf', 's05-xmp-utf16le.pdf', 's10-object-streams.pdf']) {
    const q = Object.fromEntries(get(f).before.xmp.props.map((r) => [r.name, r.value]));
    const pre = f.slice(1, 3);
    assert.equal(q['dc:title'], `QZX${pre}XTITLE & more`, f); assert.equal(q['xmp:CreatorTool'], `QZX${pre}TOOL`, f);
  }
  assert.equal(get('s07-hex-korean.pdf').before.info.find((r) => r.key === 'Author').value, '작성자 김QZX07');
  const s6 = get('s06-incremental.pdf').before;
  assert.equal(s6.info.find((r) => r.key === 'Title').value, 'QZX06NEWTITLE', 'incremental: the latest title is shown');
  assert.equal(Object.fromEntries(s6.xmp.props.map((r) => [r.name, r.value]))['dc:title'], 'QZX06NEWXTITLE & more');
  const s8 = get('s08-parts.pdf').before.parts;
  assert.deepEqual(s8, { metadata: 2, pieceInfo: 2, thumbs: 1, threads: 0, authors: 1 });
  const k9 = get('s09-not-removed.pdf').before.keep;
  assert.deepEqual(k9, { attachments: 1, formFields: 1, xfa: false, signatures: 1, jpegMeta: 1, pictureUnread: 0, layers: false, bookmarks: 0, structure: 0, dests: 0, scripts: 0, intents: 0, commentText: 0, links: 0, catalogData: false, damaged: 0 }); // s09's two widgets are form fields (one a signature), not comments
  const k12 = get('s12-content.pdf').before;
  assert.deepEqual(k12.keep, { attachments: 1, formFields: 1, xfa: false, signatures: 0, jpegMeta: 0, pictureUnread: 0, layers: true, bookmarks: 1, structure: 1, dests: 1, scripts: 2, intents: 1, commentText: 6, links: 1, catalogData: false, damaged: 0 });
  assert.equal(k12.parts.authors, 6, 's12: annotations with an author, date, subject or name (text, link, highlight, pop-up, stamp, file attachment)');
  assert.equal(get('s11-none.pdf').before.info.length + (get('s11-none.pdf').before.xmp ? 1 : 0), 0);
  checks += 14;
}
// choosing: only Author and Creator; XMP and the other parts left
{
  const doc = await load(fs.readFileSync(path.join(DIR, 's08-parts.pdf')));
  E.stripMeta(L, doc, { info: ['Author', 'Creator'], xmp: false, parts: false, authors: false, random });
  const out = Buffer.from(await doc.save(E.saveOptions));
  for (const m of ['QZX08AUTHOR', 'QZX08CREATOR']) ok(hits(out, m) === 0, `chosen ${m} left`);
  for (const m of ['QZX08TITLE', 'QZX08PRODUCER', 'QZX08PGXTITLE', 'QZX08ANNOTAUTHOR', 'QZX08PAGEPRIVATE', 'QZX8']) ok(hits(out, m) > 0, `not chosen ${m} removed`);
  const a = E.readMeta(L, await load(out));
  assert.deepEqual(a.info.map((r) => r.key), ['Title', 'Subject', 'Keywords', 'Producer', 'CreationDate', 'ModDate', 'Company']);
  ok(a.parts.authors === 1 && a.parts.metadata === 2, 'parts kept');
}
{
  const doc = await load(fs.readFileSync(path.join(DIR, 's02-xmp.pdf')));
  E.stripMeta(L, doc, { info: true, xmp: false, parts: true, authors: true, random });
  const out = Buffer.from(await doc.save(E.saveOptions));
  ok(hits(out, 'QZX02XTITLE') > 0 && hits(out, 'QZX02TITLE') === 0, 'XMP kept when not chosen, information gone');
}
// incremental file: the earlier revisions' values are found in the original's bytes and not in the copy
ok(hits(fs.readFileSync(path.join(DIR, 's06-incremental.pdf')), 'QZX06OLDTITLE') > 0, 'incremental sample holds the old title');
// encrypted file: pdf-lib refuses it
{
  const P = await import(pathToFileURL(path.join(SITE, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js')).href);
  const d = await P.PDFDocument.create(); d.addPage([200, 200]); d.encrypt({ userPassword: 'a', ownerPassword: 'b' });
  const enc = await d.save();
  await assert.rejects(() => L.PDFDocument.load(enc, E.loadOptions), (e) => /is encrypted/i.test(e.message)); checks++; // common.js explain() turns this into errEncrypted
}
// dates and XMP reading on their own
assert.equal(E.pdfDate("D:20190102030405-05'30'"), '2019-01-02 03:04:05 -05:30');
assert.equal(E.pdfDate('D:2019'), '2019-01-01'); assert.equal(E.pdfDate('yesterday'), 'yesterday');
assert.equal(E.xmpProp('<x a:b="1" xmp:CreatorTool=\'T &lt;1&gt;\'/>', 'xmp:CreatorTool'), 'T <1>');
assert.equal(E.xmpProp('<xap:CreateDate>2001</xap:CreateDate>', 'xmp:CreateDate'), '2001');
assert.equal(E.xmpProp('<dc:title/>', 'dc:title'), null);
checks += 5;
// ---------- 2026-12-23 ----------
const named = async (name, fn) => { try { await fn(); checks++; } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };
const file = (f) => new Uint8Array(fs.readFileSync(path.join(DIR, f)));
const ALL = { info: true, xmp: true, parts: true, authors: true };
const job = (bytes, op, pick = ALL, more = {}) => E.metaJob(L, { op, file: new Blob([bytes]), pick }, { random, ...more });
const copyOf = async (bytes, pick, more) => { const r = await job(bytes, 'copy', pick, more); assert.ok(r.copy, JSON.stringify(r.error)); return { ...r.copy, bytes: Buffer.from(await r.copy.blob.arrayBuffer()) }; };
const keys = (m) => m.info.map((r) => r.key);
const NINE = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Company'];
await named('damaged comment: said, kept with what it draws', async () => {
  const c = await copyOf(file('s13-damaged-comment.pdf'));
  assert.equal(get('s13-damaged-comment.pdf').before.keep.damaged, 1); assert.equal(c.after.keep.damaged, 1);
  assert.ok(hits(c.bytes, 'QZX13BADAUTHOR') > 0 && hits(c.bytes, 'QZX13APPEARANCE') > 0);
});
await named('damaged information dictionary and XMP: a row each, removed as a whole, or kept when not ticked', async () => {
  const b = get('s14-damaged-info.pdf').before;
  assert.deepEqual(b.info, [{ key: E.DAMAGED, value: '', damaged: true }]); assert.equal(b.xmp.why, 'damaged');
  const c = await copyOf(file('s14-damaged-info.pdf'), { info: [], xmp: false, parts: true, authors: true });
  assert.ok(hits(c.bytes, 'QZX14AUTHOR') > 0 && c.after.info.length === 1 && c.after.xmp, 'not ticked: still there, and shown');
});
await named('a packet behind a filter that cannot be undone: listed without a size, and removed', async () => {
  const b = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>\nendobj\n4 0 obj\n<< /Type /Metadata /Subtype /XML /Filter /Crypt /Length 10 >>\nstream\nQZXCRYPTED\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n');
  assert.deepEqual((await job(b, 'read')).read.xmp, { bytes: null, filters: ['Crypt'], props: [], why: 'filter' });
  const c = await copyOf(b); assert.deepEqual([hits(c.bytes, 'QZXCRYPTED'), c.after.xmp, c.done.xmp], [0, null, true]);
});
await named('form XObject: PieceInfo and its LastModified are one entry, both removed; a font\'s XMP counted', () => assert.deepEqual(get('s15-form-xobject.pdf').before.parts, { metadata: 2, pieceInfo: 1, thumbs: 0, threads: 0, authors: 0 }));
await named('article threads: counted and removed', () => { const x = get('s16-threads.pdf'); assert.equal(x.before.parts.threads, 2); assert.equal(x.done.parts, 2); });
await named('signatures: a usage-rights signature without a field counted too; its /EF list of names is not an attached file', () => { const k = get('s17-signature.pdf').before.keep; assert.deepEqual([k.signatures, k.attachments], [2, 0]); });
await named('pictures: six with data of their own, one not looked into, two clean ones not counted', () => { const k = get('s18-pictures.pdf').before.keep; assert.deepEqual([k.jpegMeta, k.pictureUnread], [6, 1]); });
for (const f of ['s19-taken-out-earlier.pdf', 's20-xref-streams-taken-out.pdf']) await named(`${f}: information an update took out is not shown and does not come back`, async () => {
  const b = get(f).before; assert.deepEqual([keys(b), b.xmp, b.old], [[], null, true]);
  const c = await copyOf(file(f), { info: [], xmp: false, parts: false, authors: false });
  assert.deepEqual(get(f).remove.filter((m) => /OLD/.test(m) && hits(c.bytes, m)), [], 'values of the earlier version in a copy with nothing ticked');
});
for (const f of ['s21-front-xref-stream.pdf', 's22-front-table.pdf', 's23-hybrid.pdf']) await named(`${f}: the information of the current trailer`, () => { const b = get(f).before; assert.deepEqual(keys(b), NINE); assert.equal(b.info[1].value, f.startsWith('s23') ? 'QZX23NEWAUTHOR' : `QZX${f.slice(1, 3)}AUTHOR`); assert.ok(b.id); });
await named('only the hybrid file, with an earlier dictionary, holds old information', () => assert.deepEqual(['s21-front-xref-stream.pdf', 's22-front-table.pdf', 's23-hybrid.pdf', 's02-xmp.pdf', 's12-content.pdf'].map((f) => get(f).before.old), [false, false, true, false, false]));
await named('attachment without a /Type: counted', () => assert.equal(get('s24-attachment-no-type.pdf').before.keep.attachments, 1));
await named('widget: its dates and unique name removed, its field name kept', () => { const x = get('s25-widget-date.pdf'); assert.equal(x.before.parts.authors, 1); assert.equal(x.done.authors, 1); });
await named('a shared XMP packet that a page keeps: said to be still there', async () => {
  const c = await copyOf(file('s26-shared-xmp.pdf'), { info: true, xmp: true, parts: false, authors: true });
  assert.deepEqual([c.done.xmp, c.done.xmpShared, c.after.parts.metadata, hits(c.bytes, 'QZX26XTITLE') > 0], [false, true, 1, true]);
  const all = await copyOf(file('s26-shared-xmp.pdf')); assert.deepEqual([all.done.xmp, all.done.xmpShared], [true, false]);
});
await named('Web Capture, legal and XFA data: said', () => { const k = get('s27-catalog-data.pdf').before.keep; assert.deepEqual([k.catalogData, k.xfa], [true, true]); });
await named('parts of an earlier version only: not said to stay', () => { const k = get('s28-deleted-parts.pdf').before.keep; assert.deepEqual([k.attachments, k.formFields, k.commentText], [0, 0, 0]); });
await named('removed words elsewhere in the copy: named with their places, no short word, no part of a word', async () => {
  const c = await copyOf(file('s29-same-words.pdf')), by = Object.fromEntries(c.left.map((x) => [x.place, x.names]));
  assert.deepEqual(by, { content: ['Author'], bookmarks: ['Author'], comments: ['Author'], attachments: ['Company'] });
  const kept = await copyOf(file('s29-same-words.pdf'), { info: [], xmp: false, parts: false, authors: false });
  assert.deepEqual(kept.left, [], 'nothing removed, nothing looked for');
  for (const x of LIST) if (!/^s(29|30)/.test(x.file)) assert.deepEqual((await copyOf(file(x.file))).left, [], `${x.file}: said to be left, and is not`);
  assert.deepEqual((await copyOf(file('s30-xfa-xmp.pdf'))).left, [{ place: 'xfa', names: ['Author'] }]);
  assert.ok(E.holdsWord('by Kim Min.', 'Kim Min') && !E.holdsWord('Kimono', 'Kim') && E.holdsWord('Kimono Kim', 'Kim'));
});
await named('blocks of a JPEG and boxes of a JPEG 2000 file', () => {
  const u = (...a) => Uint8Array.from(a.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])));
  assert.deepEqual([E.jpegBlocks(u(0xff, 0xd8, 0xff, 0xda, 0, 2)), E.jpegBlocks(u(0xff, 0xd8, 0xff, 0xff, 0xfe, 0, 4, 'hi')), E.jpegBlocks(u('PNG!')), E.jpegBlocks(u(0xff, 0xd8, 0xff, 0xdb, 0, 9, 1), false), E.jpegBlocks(u(0xff, 0xd8, 0xff, 0xdb, 0, 9, 1)), E.jpegBlocks(u(0xff, 0xd8, 0xff, 0xe0, 0, 16, 'JFIF', 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9))], ['', 'data', 'unsure', 'more', 'unsure', '']);
  assert.deepEqual([E.jp2Boxes(u(0xff, 0x4f)), E.jp2Boxes(u(0, 0, 0, 12, 'jP  ', 0, 0, 0, 0, 0, 0, 0, 8, 'uuid')), E.jp2Boxes(u(0, 0, 0, 12, 'jP  ', 0, 0, 0, 0, 0, 0, 0, 0, 'jp2c')), E.jp2Boxes(u(0, 0, 0, 2, 'jP  ', 0, 0, 0, 0))], ['', 'data', '', 'unsure']);
});

// a PDF of these objects (1: the catalog, 2: the page list, 3: the page unless given)
const made = (objs, { info = '', id = '', start = null } = {}) => {
  const all = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] >>', ...objs };
  const parts = [Buffer.from('%PDF-1.7\n')], at = {}; let n = 9; const put = (b) => { parts.push(b); n += b.length; };
  for (const [k, v] of Object.entries(all)) { at[k] = n; put(Buffer.concat([Buffer.from(`${k} 0 obj\n`), Buffer.isBuffer(v) ? v : Buffer.from(v), Buffer.from('\nendobj\n')])); }
  const x = n; put(Buffer.from(`xref\n0 1\n0000000000 65535 f \n${Object.entries(at).map(([k, o]) => `${k} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 9999 /Root 1 0 R ${info} ${id} >>\nstartxref\n${start ?? x}\n%%EOF\n`));
  return Buffer.concat(parts);
};
const later = (b, trailer, shift = 0) => { const old = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(b.toString('latin1'))[1]; return Buffer.concat([b, Buffer.from(`xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 9999 /Prev ${old} ${trailer} >>\nstartxref\n${Math.max(0, b.length + shift)}\n%%EOF\n`)]); }; // an update that changes the trailer only
const strm = (d, b) => Buffer.concat([Buffer.from(`<< ${d} /Length ${b.length} >>\nstream\n`), Buffer.from(b), Buffer.from('\nendstream')]);
const places = (c) => Object.fromEntries(c.left.map((x) => [x.place, x.names]));
const lat = (...a) => Buffer.concat(a.map((x) => (typeof x === 'string' ? Buffer.from(x, 'latin1') : Buffer.from([x]))));

// comments as an editing program writes them: author, two dates to the second and a unique name on each. The last one is by
// another person, whose name is also in a bookmark and on the page
for (const [n, people] of [[20, 2], [200, 2], [200, 60]]) await named(`${n} comments by ${people} people: the last one's name, also in a bookmark and on the page, is found`, async () => {
  const who = (i) => (i === n - 1 ? 'Zebedee Quill' : `Morgan Vale${people > 2 ? ' ' + (i % (people - 1)) : ''}`), day = (i) => `D:2024${String(1 + (i % 12)).padStart(2, '0')}${String(1 + (i % 28)).padStart(2, '0')}0900${String(i % 60).padStart(2, '0')}+09'00'`;
  const b = made({ 1: '<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>', 3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R /Annots [${Array.from({ length: n }, (_, i) => `${10 + i} 0 R`).join(' ')}] >>`, 4: '<< /Author (Morgan Vale) /Producer (Sample Maker) >>', 5: '<< /Type /Outlines /First 6 0 R /Last 6 0 R >>', 6: '<< /Title (Minutes taken by Zebedee Quill) /Parent 5 0 R >>', 7: strm('', 'BT (Zebedee Quill was here on D:20240101) Tj ET'),
    ...Object.fromEntries(Array.from({ length: n }, (_, i) => [10 + i, `<< /Type /Annot /Subtype /Square /Rect [0 0 9 9] /T (${who(i)}) /M (${day(i)}) /CreationDate (${day(i + 5)}) /NM (c0ffee00-0000-4000-8000-${String(i).padStart(12, '0')}) >>`])) }, { info: '/Info 4 0 R' });
  const c = await copyOf(b); assert.deepEqual([places(c), c.done.authors, c.over, c.short, c.partial], [{ bookmarks: ['/T'], content: ['/T'] }, n, 0, [], false]);
});
await named('a date that stands elsewhere is not looked for; a name before a program when there are too many', async () => {
  const c = await copyOf(made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R >>', 4: `<< ${Array.from({ length: E.LIMITS.needles + 5 }, (_, i) => `/X${i} (value number ${i})`).join(' ')} /ModDate (D:20240102030405) /Author (Zebedee Quill) >>`, 7: strm('', '(D:20240102030405 Zebedee Quill) Tj') }, { info: '/Info 4 0 R' }));
  assert.deepEqual([places(c), c.over], [{ content: ['Author'] }, 6]);
});
await named('short names: found as a whole word of any script, in text only; said when too short to look for', async () => {
  const about = (name, text, more = {}) => made({ 1: '<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R >>', 4: `<< /Author <FEFF${[...name].map((x) => x.charCodeAt(0).toString(16).padStart(4, '0')).join('')}> /Creator (Word) >>`, 5: '<< /Type /Outlines /First 6 0 R /Last 6 0 R >>', 6: `<< /Title <FEFF${[...text].map((x) => x.charCodeAt(0).toString(16).padStart(4, '0')).join('')}> /Parent 5 0 R >>`, 7: strm('', more.page || 'q Q') }, { info: '/Info 4 0 R' });
  const at = async (...a) => { const c = await copyOf(about(...a)); return [Object.keys(places(c)).join(), c.short.join()]; };
  for (const [name, text, want] of [['Alice', 'Notes by Alice', 'bookmarks'], ['Kim', 'Kim, Word', 'bookmarks'], ['Kim', 'Kimono', ''], ['Kim', 'Mr. AKim', ''], ['Kim', 'Kimé', ''], ['김철', '작성: 김철', 'bookmarks'], ['김철', '김철수 과장', ''], ['김철', '김철님 확인', ''], ['김철', '작성자김철', ''], ['김철수', '작성자김철수님', 'bookmarks'], ['王明', '本文件由王明编写', ''], ['李明', '李明', 'bookmarks'], ['J.Doe', 'by J.Doe', 'bookmarks']]) assert.deepEqual(await at(name, text), [want, ''], `${name} in ${text}`);
  for (const [name, text] of [['Al', 'Al wrote this'], ['김', '김 과장'], ['007', '007']]) assert.deepEqual(await at(name, text), ['', 'Author'], `${name}: too short`);
  // on a page: in its strings, also with escapes and as hex digits; not among its orders and names, nor in the bytes of a picture
  for (const [page, want] of [['BT (by Kim) Tj ET', 'content'], ['[(by \\113im)] TJ', 'content'], ['<4B696D> Tj', 'content'], ['(a \\( b) Tj /Kim Do Kim', ''], ['<< /Kim 1 >> (Kimono) Tj', '']]) assert.deepEqual(await at('Kim', 'x', { page }), [want, ''], page);
  const att = (d) => made({ 1: '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a) 5 0 R] >> >> >>', 4: '<< /Author (Kim) >>', 5: '<< /Type /Filespec /F (a) /EF << /F 6 0 R >> >>', 6: strm('/Type /EmbeddedFile', d) }, { info: '/Info 4 0 R' });
  assert.deepEqual([places(await copyOf(att('Dear Kim,'))), places(await copyOf(att(lat('PK', 3, 4, 0, ' Kim ', 0))))], [{ attachments: ['Author'] }, {}]);
});
await named('text after a UTF-8 byte order mark: read as UTF-8, in the table and in the search', async () => {
  const hex = Buffer.from('\ufeff홍길동선생').toString('hex'), c = made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R >>', 4: `<< /Author <${hex}> >>`, 7: strm('', '(홍길동선생) Tj') }, { info: '/Info 4 0 R' });
  assert.equal((await job(c, 'read')).read.info[0].value, '홍길동선생'); assert.deepEqual(places(await copyOf(c)), { content: ['Author'] });
});
await named('startxref a little or far off: the last trailer that names the catalog, as pdfinfo takes it', async () => {
  const base = made({ 4: '<< /Author (QZXOLD) >>', 5: '<< /Author (QZXNEW) >>' }, { info: '/Info 4 0 R' }), seen = async (b) => { const m = (await job(b, 'read')).read; return [m.info.map((x) => x.value).join(), m.old]; };
  const poppler = (b) => { const f = path.join(os.tmpdir(), `rpm-sx-${process.pid}.pdf`); fs.writeFileSync(f, b); try { return /^Author:\s*(.*)$/m.exec(execFileSync('pdfinfo', [f], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.[1] || ''; } finally { fs.rmSync(f, { force: true }); } };
  for (const shift of [0, 3, -2, 5000, -9999999]) for (const [trailer, want] of [['/Root 1 0 R', ['', true]], ['/Root 1 0 R /Info 5 0 R', ['QZXNEW', true]]]) { const b = later(base, trailer, shift); assert.deepEqual(await seen(b), want, `off by ${shift}, ${trailer}`); assert.equal(poppler(b), want[0], `pdfinfo, off by ${shift}, ${trailer}`); }
  // a linearized file keeps its information in the first trailer: it is not hidden when startxref is wrong
  const lin = later(made({ 4: '<< /Author (QZXLINEAR) >>', 6: '<< /Linearized 1 >>' }, { info: '/Info 4 0 R' }), '/Root 1 0 R', 5000), at = lin.indexOf('6 0 obj'); assert.ok(at > 0 && at < 1024); assert.equal((await seen(lin))[0], 'QZXLINEAR');
});
await named('earlier information of any kind, also written over by an update, is said', async () => {
  const old = async (b) => (await job(b, 'read')).read.old;
  for (const k of ['Title', 'Subject', 'Keywords', 'Company']) assert.equal(await old(later(made({ 4: `<< /${k} (QZXONLY) >>` }, { info: '/Info 4 0 R' }), '/Root 1 0 R')), true, k);
  const one = made({ 4: '<< /Title (QZXONE) >>' }, { info: '/Info 4 0 R' }), add = Buffer.from('4 0 obj\n<< /Title (QZXTWO) >>\nendobj\n'), end = one.length + add.length, over = Buffer.concat([one, add, Buffer.from(`xref\n4 1\n${String(one.length).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 9999 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${end}\n%%EOF\n`)]);
  assert.deepEqual([await old(one), await old(over)], [false, true]); assert.equal((await job(over, 'read')).read.info[0].value, 'QZXTWO');
});
await named('pictures: the short filter name, what is written after the end of the picture and between its scans', async () => {
  const exif = lat(0xff, 0xe1, 0, 16, 'Exif', 0, 0, 'QZXEXIF!'), soi = lat(0xff, 0xd8), scan = lat(0xff, 0xda, 0, 2, 1, 0xff, 0, 2, 0xff, 0xd3, 7), eoi = lat(0xff, 0xd9), cat = (...a) => Buffer.concat(a);
  const count = async (d, filter = '/DCTDecode') => { const k = (await job(made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Resources << /XObject << /I 7 0 R >> >> >>', 7: strm(`/Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter ${filter}`, d) }), 'read')).read.keep; return [k.jpegMeta, k.pictureUnread]; };
  assert.deepEqual(await count(cat(soi, exif, scan, eoi), '/DCT'), [1, 0]); assert.deepEqual(await count(zlib.deflateSync(cat(soi, exif, scan, eoi)), '[/Fl /DCT]'), [1, 0]);
  assert.deepEqual(await count(cat(soi, scan, eoi, soi, exif)), [1, 0]); assert.deepEqual(await count(zlib.deflateSync(cat(soi, scan, eoi, soi, exif)), '[/FlateDecode /DCTDecode]'), [1, 0]);
  assert.deepEqual(await count(cat(soi, scan, exif, scan, eoi)), [1, 0], 'between two scans');
  for (const clean of [cat(soi, scan, eoi), cat(soi, scan, eoi, lat('\r\n', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)), cat(soi, scan), cat(soi, scan, scan, eoi)]) assert.deepEqual(await count(clean), [0, 0]);
});
await named('a drawing, picture or setting that the file happens to call /Metadata or /PieceInfo stays', async () => {
  const form = strm('/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Metadata 8 0 R', 'QZXFORMDRAWING'), b = made({ 1: '<< /Type /Catalog /Pages 2 0 R /Dests << /Metadata [3 0 R /Fit] >> >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /PieceInfo << /App << /Private (QZXPIECE) >> >> /Contents 7 0 R /Resources << /XObject << /Metadata 6 0 R /PieceInfo 6 0 R >> /Font 9 0 R /Properties << /PieceInfo << /QZXPROP 1 >> >> >> >>', 6: form, 7: strm('', '/Metadata Do /PieceInfo Do'), 8: strm('/Type /Metadata /Subtype /XML', '<x>QZXPACKET</x>'), 9: '<< /Metadata << /Type /Font /Subtype /Type1 /BaseFont /QZXFONT >> >>' });
  const c = await copyOf(b); assert.deepEqual([c.done.parts, c.after.parts.metadata, c.after.parts.pieceInfo], [2, 0, 0], 'the packet of the drawing and the data of the page, nothing else');
  for (const m of ['QZXFORMDRAWING', 'QZXFONT', 'QZXPROP']) assert.ok(hits(c.bytes, m) > 0, `${m} is still there`);
  for (const m of ['QZXPIECE', 'QZXPACKET']) assert.equal(hits(c.bytes, m), 0, m);
  const d = await load(c.bytes), x = d.getPage(0).node.Resources().lookup(L.PDFName.of('XObject')); assert.deepEqual(x.entries().map(([k]) => k.asString()).sort(), ['/Metadata', '/PieceInfo']); assert.ok(d.catalog.lookup(L.PDFName.of('Dests')).has(L.PDFName.of('Metadata')));
});
await named('short names that are also words of the format: not reported from a font\'s code map or the markup of XMP and XFA, still found in what those say', async () => {
  const map = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /X def\n1 begincodespacerange <00> <FF> endcodespacerange\nendcmap\nCMapName currentdict end end';
  const file = (name, { body = map, xmp = null, pick = ALL } = {}) => copyOf(made({ 1: `<< /Type /Catalog /Pages 2 0 R ${xmp ? '/Metadata 8 0 R' : ''} >>`, 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Resources << /Font << /F1 5 0 R >> >> >>', 4: `<< /Author (${name}) >>`, 5: '<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>', 6: strm('', body), ...(xmp ? { 8: strm('/Type /Metadata /Subtype /XML', xmp) } : {}) }, { info: '/Info 4 0 R' }), pick);
  for (const name of ['def', 'end', 'dict']) assert.deepEqual(places(await file(name)), {}, name);
  assert.deepEqual(places(await file('def', { body: 'made by def, 2024' })), { other: ['Author'] }, 'a stream that is no code map');
  assert.deepEqual(places(await file('Adobe Example', { body: map.replace('/X def', '(Adobe Example) def') })), { other: ['Author'] }, 'a longer value is found in a code map too');
  const xmp = (by) => `<?xpacket begin="" id="W5M0"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description pdf:Owner="${by}"><dc:title><rdf:Alt><rdf:li xml:lang="en">Plan</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`, keepXmp = { info: true, xmp: false, parts: true, authors: true };
  for (const name of ['end', 'Alt', 'rdf', 'xml', 'lang', 'meta']) assert.deepEqual(places(await file(name, { xmp: xmp('nobody'), pick: keepXmp })), {}, name);
  for (const name of ['Kim', 'Alt']) assert.deepEqual(places(await file(name, { xmp: xmp(name), pick: keepXmp })), { xmp: ['Author'] }, name);
  assert.deepEqual(E.markupWords('a<b c="d>e" f=\'g\' xmlns:h="i">j<!-- k --><![CDATA[l]]><?m n?>o<p').split('\n'), ['a', 'd>e', 'g', 'j', '-- k -->', 'l]]>', 'o']);
});
await named('XMP of a shading inside a pattern is counted and removed; only the kinds of a /Resources are names the file made up', async () => {
  const c = await copyOf(made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Resources << /Pattern << /Metadata 5 0 R >> /Shading << /PieceInfo 7 0 R >> >> >>', 5: '<< /Type /Pattern /PatternType 2 /Shading 6 0 R >>', 6: '<< /ShadingType 2 /ColorSpace /DeviceRGB /Metadata 8 0 R /PieceInfo << /QZXPIECE 1 >> >>', 7: '<< /ShadingType 3 /ColorSpace /DeviceGray /QZXKEEP 1 >>', 8: strm('/Type /Metadata /Subtype /XML', '<x>QZXPACKET</x>') }));
  assert.deepEqual([c.done.parts, c.after.parts.metadata, c.after.parts.pieceInfo, hits(c.bytes, 'QZXPACKET'), hits(c.bytes, 'QZXPIECE')], [2, 0, 0, 0, 0]); assert.ok(hits(c.bytes, 'QZXKEEP') > 0);
});
await named('a wrong startxref and more broken trailers than are tried: what an earlier trailer names is shown and removed, not passed over', async () => {
  const base = made({ 4: '<< /Author (QZXHIDDEN) >>' }, { info: '/Info 4 0 R' }), b = (n) /* in comment lines, which pdf-lib passes by */ => Buffer.concat([base, Buffer.from('%trailer << /A (\n'.repeat(n) + 'startxref\n7\n%%EOF\n')]);
  for (const n of [10, 49, 60, 500]) { const m = (await job(b(n), 'read')).read; assert.deepEqual(m.info.map((x) => x.value), ['QZXHIDDEN'], `${n} broken trailers`); const c = await copyOf(b(n)); assert.equal(hits(c.bytes, 'QZXHIDDEN'), 0); }
});
await named('the search for many values that begin alike: the same places as one at a time, and counted while it runs', async () => {
  let x = 7; const r = (k) => { x = (x * 48271) % 2147483647; return x % k; }, word = (n) => Array.from({ length: n }, () => 'ab '[r(3)]).join('');
  for (let k = 0; k < 400; k++) { // against indexOf, with words that begin or hold one another, and an edge
    const words = Array.from({ length: 1 + r(30) }, (_, i) => [word(2 + r(7)), i, r(2) ? (c) => c === 'a' : null]), text = word(r(60)), got = new Set(), want = new Set();
    for (const [w, i, edge] of words) for (let at = text.indexOf(w); at >= 0; at = text.indexOf(w, at + 1)) if (!(edge && ((edge(w[0]) && edge(text[at - 1])) || (edge(w.at(-1)) && edge(text[at + w.length]))))) want.add(i);
    const scan = E.finder(words); for (let at = 0; at < text.length; at += 5) scan(text, got, at, at + 5);
    assert.deepEqual([...got].sort((a, b) => a - b), [...want].sort((a, b) => a - b), `set ${k}: ${JSON.stringify(words.map((w) => w[0]))} in ${JSON.stringify(text)}`);
  }
  const body = 'value number x '.repeat(Math.ceil(5 * 2 ** 20 / 15)), told = [], c0 = process.cpuUsage();
  const r2 = await job(made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R >>', 4: `<< ${Array.from({ length: 2000 }, (_, i) => `/K${i} (value number ${i})`).join(' ')} >>`, 7: strm('/Filter /FlateDecode', zlib.deflateSync(Buffer.from(body))) }, { info: '/Info 4 0 R' }), 'copy', ALL, { tell: (p) => told.push(p) }), u = process.cpuUsage(c0), ms = (u.user + u.system) / 1000;
  assert.ok(r2.copy && ms < 15000, `${Math.round(ms)} ms of processor time for 5 MiB`);
  const counts = told.filter((p) => p.searched).map((p) => p.searched); assert.ok(counts.length >= 5 && counts.every((n, i) => !i || n > counts[i - 1]), `bytes searched, counted up: ${counts}`);
});
await named('text made to be slow: the strings of a page and the search for a last trailer take time in step with the length', () => {
  const cpu = (f) => { const c = process.cpuUsage(); f(); const u = process.cpuUsage(c); return (u.user + u.system) / 1000; }, ctx = L.PDFContext.create();
  for (const [what, f] of [['( without end', (n) => E.drawnStrings('('.repeat(n))], ['< without >', (n) => E.drawnStrings('<a'.repeat(n / 2))], ['< far from >', (n) => E.drawnStrings('<a'.repeat(n / 2) + '>')], ['/XRef over and over', (n) => E.currentTrailer(L, ctx, Buffer.from('/XRef '.repeat(n / 6) + 'startxref\n9\n'))], ['1,000 trailers left open', (n) => E.currentTrailer(L, ctx, Buffer.from('trailer << /A ('.repeat(1000) + 'y'.repeat(n) + 'startxref\n9\n'))], ['1,000 objects left open', (n) => E.currentTrailer(L, ctx, Buffer.from('1 0 obj <</Type /XRef /A ('.repeat(1000) + 'y'.repeat(n) + 'startxref\n9\n'))], ['tags left open', (n) => E.markupWords('<a "'.repeat(n / 4))], ['<? without an end', (n) => E.markupWords('<?a'.repeat(n / 3))]]) { f(4000); const ms = cpu(() => f(1200000)); assert.ok(ms < 3000, `${what}: ${Math.round(ms)} ms of processor time for 1.2 MB`); }
  assert.equal(E.drawnStrings('( <4B696D> (Kim) ('), 'Kim\nKim');
  let calls = 0, bytes = 0; const counted = { ...L, PDFObjectParser: { forBytes: (b, ...more) => { calls++; bytes += b.length; return L.PDFObjectParser.forBytes(b, ...more); } } };
  assert.equal(E.currentTrailer(counted, ctx, Buffer.from('trailer << /A ('.repeat(1000) + 'y'.repeat(200000) + 'startxref\n9\n')), null); assert.ok(calls === 50 && bytes <= 50 * 65536, `${calls} places tried, ${bytes} bytes given to the parser`);
});
await named('objects that are only a reference to another one: what they name stays in the copy', async () => {
  const c = await copyOf(made({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Contents 7 0 R /Annots 8 0 R >>', 7: '9 0 R', 8: '10 0 R', 9: strm('', 'QZXPAGECONTENT'), 10: '12 0 R', 11: '<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents (QZXNOTE) >>', 12: '[11 0 R]' }));
  for (const m of ['QZXPAGECONTENT', 'QZXNOTE']) assert.ok(hits(c.bytes, m) > 0, m);
});
await named('text of a structure element and an output intent without a /Type: counted, and named as their places', async () => {
  const c = await copyOf(made({ 1: '<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 5 0 R /OutputIntents [<< /S /GTS_PDFX /Info (a profile) >>] >>', 4: '<< /Author (Zebedee Quill) >>', 5: '<< /Type /StructTreeRoot /K 6 0 R >>', 6: '<< /S /Figure /P 5 0 R /Alt (photo of Zebedee Quill) >>' }, { info: '/Info 4 0 R' }));
  assert.deepEqual([c.after.keep.structure, c.after.keep.intents, places(c)], [1, 1, { tags: ['Author'] }]);
});

// ---------- what a copy still reaches (src/pdf-reach.js) ----------
const R = await import(pathToFileURL(path.join(SITE, 'src/pdf-reach.js')).href);
const { nestedReach } = await import(pathToFileURL(path.join(SITE, 'tests/pdf-chains.mjs')).href); // the walk by nested calls, written apart from src/pdf-reach.js
await named('the same objects as a walk by nested calls on every sample; what a damaged object draws with, only with raw', async () => {
  const left = (d) => d.context.enumerateIndirectObjects().map(([r]) => r.toString());
  for (const x of LIST) {
    const [a, b, c] = [await load(file(x.file)), await load(file(x.file)), await load(file(x.file))];
    const want = new Set(nestedReach(L, a)); for (const [r] of a.context.enumerateIndirectObjects()) if (!want.has(r.toString())) a.context.delete(r);
    R.dropUnreached(L, b); R.dropUnreached(L, c, { raw: true });
    assert.deepEqual(left(b), left(a), x.file);
    assert.deepEqual(left(c).filter((r) => !left(a).includes(r)), /^s13/.test(x.file) ? ['8 0 R'] : [], `${x.file}: with raw`); // (8 0 R: the appearance of the damaged comment)
    assert.ok(left(a).every((r) => left(c).includes(r)), x.file);
  }
  const refs = (s) => R.rawRefs(Buffer.from(s, 'latin1')).map((r) => r.join(' ')).join(',');
  assert.equal(refs('<< /AP << /N 8 0 R >> /P 3 0 R/X [10 1 R 11 0  R] /Y 4 0 Rx /RGB 1 0 0 RG /Z R /W 5 0R >>'), '8 0,3 0,10 1,11 0');
});
// a chain of bookmarks, or of pages each linking to the next: nested calls ended with "Maximum call stack size exceeded"
const chain = (kind, n) => {
  const objs = { 1: `<< /Type /Catalog /Pages 2 0 R ${kind === 'bookmarks' ? '/Outlines 4 0 R' : ''} >>`, 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>' };
  if (kind === 'bookmarks') { objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'; objs[4] = `<< /Type /Outlines /First 10 0 R /Last ${9 + n} 0 R /Count ${n} >>`; for (let i = 0; i < n; i++) objs[10 + i] = `<< /Title (b${i}) /Parent 4 0 R ${i ? `/Prev ${9 + i} 0 R` : ''} ${i < n - 1 ? `/Next ${11 + i} 0 R` : ''} /Dest [3 0 R /Fit] >>`; }
  else { objs[2] = `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${10 + i} 0 R`).join(' ')}] /Count ${n} >>`; delete objs[3]; for (let i = 0; i < n; i++) objs[10 + i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /T (QZXLINK) /Dest [${10 + ((i + 1) % n)} 0 R /Fit] >>] >>`; }
  objs[5] = '<< /Author (QZXCHAINAUTHOR) >>';
  return Buffer.from(`%PDF-1.7\n${Object.entries(objs).map(([k, v]) => `${k} 0 obj\n${v}\nendobj\n`).join('')}trailer\n<< /Size ${20 + n} /Root 1 0 R /Info 5 0 R >>\nstartxref\n0\n%%EOF\n`, 'latin1');
};
await named('20,000 bookmarks in one chain, 5,000 pages each linking to the next: read and saved', async () => {
  const a = await copyOf(chain('bookmarks', 20000)), b = await copyOf(chain('links', 5000));
  assert.deepEqual([a.after.keep.bookmarks, a.after.info.length, b.after.keep.links, b.done.authors, b.after.parts.authors], [20000, 0, 5000, 5000, 0]);
  assert.equal((await load(b.bytes)).getPageCount(), 5000);
});

// ---------- one job of the page ----------
await named('the copy made in slices on the page is the worker\'s copy, byte for byte', async () => {
  const pace = Object.assign(async () => { await new Promise((r) => setTimeout(r, 0)); }, {});
  for (const x of LIST) { const a = await copyOf(file(x.file)), b = await copyOf(file(x.file), ALL, { pace, slice: 1 }); assert.ok(a.bytes.equals(b.bytes), x.file); assert.deepEqual([a.done, a.after, a.left], [b.done, b.after, b.left], x.file); }
});
await named('in slices with timers that come late (a tab in the background): a wait after a slice of work, not after every object', async () => {
  const real = globalThis.setTimeout; let waits = 0;
  globalThis.setTimeout = (f, ms) => { waits++; return real(f, ms + 20); }; // each timer comes later than a slice (4 ms) lasts
  try { await copyOf(chain('bookmarks', 3000), ALL, { slice: 4, pace: async () => {} }); } finally { globalThis.setTimeout = real; }
  assert.ok(waits < 300, `${waits} waits for 3,000 bookmarks`);
});
await named('counts: every step starts at 0, goes up and ends at its total', async () => {
  const big = chain('bookmarks', 9000);
  for (const [op, want] of [['read', ['read', 'look']], ['copy', ['open', 'remove', 'write', 'reopen', 'check']]]) {
    const seen = []; await job(big, op, ALL, { tell: (p) => seen.push(p) });
    assert.deepEqual([...new Set(seen.map((p) => p.what))], want);
    for (const w of want) { const l = seen.filter((p) => p.what === w); assert.ok(l[0].done === 0 && l.at(-1).done === l.at(-1).total && l.every((p, i) => p.total === l[0].total && (!i || p.done >= l[i - 1].done)), `${w}: ${l.map((p) => `${p.done}/${p.total}`).join(' ')}`); assert.ok(new Set(l.map((p) => p.done)).size >= 5, `${w}: ${l.length} counts`); }
  }
});
await named('Stop in each step ends the work in that step', async () => {
  const big = chain('bookmarks', 9000);
  for (const [op, steps] of [['read', ['read', 'look']], ['copy', ['open', 'remove', 'write', 'reopen', 'check']]]) for (const what of steps) {
    const ctl = new AbortController(), after = [];
    // (the page's pace looks at the signal too: here only while it is given, so a step has to end by itself where pdf-lib works)
    const tell = (p) => { if (ctl.signal.aborted) after.push(p.what); else if (p.what === what && p.done > 0 && p.done < p.total) ctl.abort(); };
    const pace = async (p) => { if (ctl.signal.aborted) { const { StopError } = await import(pathToFileURL(path.join(SITE, 'src/heavy.js')).href); throw new StopError(); } tell(p); };
    const r = await job(big, op, ALL, { signal: ctl.signal, slice: 1, tell, pace });
    assert.ok(ctl.signal.aborted, `${op} ${what}: never stopped`); assert.equal(r.error && r.error.code, 'stopped', `${op} ${what}`); assert.deepEqual(after, [], `${op} ${what}: counts told after Stop`);
  }
});
await named('Stop, limits and files that cannot be read: the code of each', async () => {
  const code = async (bytes, more, op = 'copy') => { const r = await job(bytes, op, ALL, more); assert.ok(r.error, 'no error'); return r.error.code; };
  const { pacer } = await import(pathToFileURL(path.join(SITE, 'src/heavy.js')).href);
  const big = chain('bookmarks', 9000), ctl = new AbortController(), tell = (p) => { if (p.what === 'write') ctl.abort(); };
  assert.equal(await code(big, { signal: ctl.signal, slice: 1, tell, pace: pacer(ctl.signal, tell, 1) }), 'stopped');
  assert.equal(await code(big, { limits: { ...E.LIMITS, objects: 5000 } }, 'read'), 'objects'); assert.equal(await code(big, { limits: { ...E.LIMITS, bytes: 1000 } }), 'big');
  assert.equal(await code(new Uint8Array(0)), 'empty'); assert.equal(await code(Buffer.from('not a PDF')), 'bad');
  assert.equal(await code(Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF')), 'nopages');
  const r = await E.metaJob(L, { op: 'read', file: { size: 5, arrayBuffer: async () => { throw new Error('gone'); } } }, { random }); assert.equal(r.error.code, 'unreadable');
  const P = await import(pathToFileURL(path.join(SITE, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js')).href), d = await P.PDFDocument.create(); d.addPage([200, 200]); d.encrypt({ userPassword: 'a', ownerPassword: 'b' });
  assert.equal(await code(await d.save()), 'encrypted');
});
await named('limits at their value: 500,000 objects, 16 MiB of XMP, 16 MiB before a picture\'s data, 2,000 characters of a value, 2,000 words, 64 MiB searched', async () => {
  const { createRequire } = await import('node:module'); const { manyObjects } = createRequire(import.meta.url)('./remove-pdf-metadata-heavy.cjs');
  const r = await job(manyObjects(E.LIMITS.objects + 1), 'read'); assert.deepEqual(r.error, { code: 'objects', limit: 500000 });
  const MiB = 1048576, z = (b) => zlib.deflateSync(b), st = (d, b) => `<< ${d} /Length ${b.length} >>\nstream\n${b.toString('latin1')}\nendstream`;
  const one = (objs) => Buffer.from(`%PDF-1.7\n${Object.entries({ 1: '<< /Type /Catalog /Pages 2 0 R /Metadata 6 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Resources << /XObject << /I 7 0 R >> >> /Contents 8 0 R >>', ...objs }).map(([k, v]) => `${k} 0 obj\n${v}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R /Info 5 0 R >>\nstartxref\n0\n%%EOF\n`, 'latin1');
  const xmpOf = (n) => Buffer.concat([Buffer.from('<x><dc:title>QZXBIG</dc:title>'), Buffer.alloc(n - 30, 32)]);
  const icc = (n) => { const seg = Buffer.concat([Buffer.from([0xff, 0xe2, 0xff, 0xff]), Buffer.from('ICC_PROFILE\0'), Buffer.alloc(65533 - 12)]); return Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array(Math.ceil(n / seg.length)).fill(seg), Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]); };
  const read = async (x, p) => { const m = (await job(one({ 5: `<< /Author (${'a'.repeat(3000)}) >>`, 6: st('/Type /Metadata /Subtype /XML /Filter /FlateDecode', z(x)), 7: st('/Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter [/FlateDecode /DCTDecode]', z(p)) }), 'read')).read; return [m.xmp.why, m.xmp.props.length, m.keep.pictureUnread, m.keep.jpegMeta, m.info[0].value.length]; };
  assert.deepEqual(await read(xmpOf(16 * MiB), icc(15 * MiB)), ['', 1, 0, 0, 2001]); assert.deepEqual(await read(xmpOf(16 * MiB + 1), icc(17 * MiB)), ['big', 0, 1, 0, 2001]);
  const words = Array.from({ length: 2001 }, (_, i) => `/K${i} (QZXWORD${i}X)`).join(' '), page = (s, pad) => one({ 5: `<< ${words} >>`, 8: st('/Filter /FlateDecode', z(Buffer.concat([Buffer.alloc(pad, 32), Buffer.from(s)]))) });
  const c = await copyOf(page('(QZXWORD0X QZXWORD1999X QZXWORD2000X) Tj', 0)); assert.deepEqual([c.left, c.partial, c.over], [[{ place: 'content', names: ['K0', 'K1999'] }], false, 1]);
  const d = await copyOf(page('(QZXWORD0X) Tj', 64 * MiB)); assert.deepEqual([d.left, d.partial], [[], true]);
  const full = (more) => one({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents [8 0 R 9 0 R] >>', 5: '<< /Author (QZXWORD0X) >>', 8: st('/Filter /FlateDecode', z(Buffer.alloc(64 * MiB - more, 32))), 9: st('', Buffer.from('(QZXWORD0X) Tj')) }); // the search ends just before a stream, or has room for it
  const [e, f] = [await copyOf(full(0)), await copyOf(full(100))]; assert.deepEqual([e.left, e.partial, f.left, f.partial], [[], true, [{ place: 'content', names: ['Author'] }], false]);
});
await named('the example: information, XMP, an identifier, a comment author and a bookmark, all of it as the page says', async () => {
  const ex = E.examplePdf(), { read } = await job(ex, 'read'), c = await copyOf(ex);
  assert.deepEqual(keys(read), ['Title', 'Author', 'Company', 'Creator', 'Producer', 'CreationDate', 'ModDate']);
  assert.deepEqual([read.xmp.props.map((p) => p.name), !!read.id, read.parts.authors, read.keep.bookmarks, read.keep.commentText, read.keep.damaged, read.old], [['dc:title', 'dc:creator', 'xmp:CreatorTool', 'xmp:CreateDate'], true, 1, 1, 1, 0, false]);
  assert.deepEqual([keys(c.after), c.after.xmp, c.after.parts.authors, hits(c.bytes, 'Dana Example'), hits(c.bytes, 'Sam Example')], [[], null, 0, 0, 0]);
});
await named('the worker file: progress, then the answer', async () => {
  const { registerHooks } = await import('node:module');
  const hooks = registerHooks({ resolve: (s, c, next) => next(s === '../vendor/pdf-lib.esm.min.js' ? pathToFileURL(path.join(SITE, 'node_modules/pdf-lib/dist/pdf-lib.esm.min.js')).href : s, c) });
  const sent = []; globalThis.self = { postMessage: (m) => sent.push(structuredClone(m)) };
  try {
    await import(pathToFileURL(path.join(SITE, 'src/pdf-meta-worker.js')).href);
    await self.onmessage({ data: { id: 7, job: { op: 'read', file: new Blob([file('s02-xmp.pdf')]) } } });
    await self.onmessage({ data: { id: 8, job: { op: 'copy', file: new Blob([file('s02-xmp.pdf')]), pick: ALL } } });
  } finally { hooks.deregister(); delete globalThis.self; }
  assert.ok(sent.every((m) => m.id === 7 || m.id === 8) && sent[0].progress.what === 'read');
  const [a, b] = sent.filter((m) => !m.progress); assert.deepEqual(keys(a.read), NINE);
  assert.equal(hits(Buffer.from(await b.copy.blob.arrayBuffer()), 'QZX02AUTHOR'), 0); assert.ok(b.copy.after.id);
});
fs.rmSync(DIR, { recursive: true, force: true });
// (2026-12-09) the bodies of the elements and the text without its tags found by index, as the patterns did
// (<q(?:\s[^>]*)?>([\s\S]*?)</q\s*> and <[^>]*>, written out here): the same on chosen texts and on 20,000 texts made of
// the pieces they turn on; time in step with start tags that no end tag follows and with < that no > follows (the
// patterns took the square: 20,000 < in a value, 0.18 s; 40,000, 0.71 s)
{
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const oldBodies = (t, q) => [...t.matchAll(new RegExp(`<${reEsc(q)}(?:\\s[^>]*)?>([\\s\\S]*?)</${reEsc(q)}\\s*>`, 'g'))].map((m) => m[1]);
  const oldNoTags = (v) => v.replace(/<[^>]*>/g, '');
  const texts = ['', '<', '>', '<>', '<<<<', '<a><b', 'a < b > c <d', '<dc:title>', '</dc:title>', '<dc:title/>', '<dc:title>a</dc:title>', '<dc:title >a</dc:title >',
    '<dc:title\u00a0x="1">a</dc:title\u3000>', '<dc:title\ufeff>x</dc:title\u2028>', '<dc:titlex>a</dc:title>', '<dc:title>a</dc:titlex></dc:title>', '<dc:title a="<">b</dc:title>',
    '<dc:title>a</dc:title\n\t>b</dc:title>', '<dc:title>a<b>c</b>&lt;d</dc:title>', '<dc:title><dc:title>a</dc:title></dc:title>', '<dc:title a>b',
    '<dc:title><rdf:Alt><rdf:li xml:lang="x-default">T</rdf:li><rdf:li>U</rdf:li></rdf:Alt></dc:title>', '<rdf:li>a<rdf:li>b</rdf:li>', '<rdf:li\n>a</rdf:li\r\n>'];
  let seed = 7; const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const PIECES = ['<dc:title', '</dc:title', '<rdf:li', '</rdf:li', '<', '>', '/', ' ', '\t', '\n', '\u00a0', '\u3000', '\ufeff', 'a', 'x="1"', '&lt;', 'dc:title', 'rdf:li', '<b>', '"'];
  for (let i = 0; i < 20000; i++) { let t = ''; for (let k = rnd(14); k >= 0; k--) t += PIECES[rnd(PIECES.length)]; texts.push(t); }
  let same = 0;
  for (const t of texts) {
    const a = [E.elementBodies(t, 'dc:title'), E.elementBodies(t, 'rdf:li'), E.noTags(t)], b = [oldBodies(t, 'dc:title'), oldBodies(t, 'rdf:li'), oldNoTags(t)];
    if (JSON.stringify(a) === JSON.stringify(b)) same++; else assert.deepStrictEqual(a, b, 'the same as the patterns on ' + JSON.stringify(t));
  }
  assert.equal(same, texts.length); checks++;
  const { linear } = await import(pathToFileURL(path.join(SITE, 'tests/timing.mjs')).href);
  const tc = (c, m) => { assert.ok(c, m); checks++; };
  // (repeated in one timed call, so that the smaller size takes more than the 20 ms tests/timing.mjs compares)
  await linear(tc, { name: 'XMP: start tags that no end tag follows', sizes: [1000000, 3000000], make: (k) => { const t = '<dc:title>'.repeat(k / 10); return () => { for (let i = 0; i < 60; i++) E.xmpProp(t, 'dc:title'); }; } });
  await linear(tc, { name: 'XMP: < that no > follows, in a value', sizes: [1000000, 3000000], make: (k) => { const t = '<dc:title>' + '<'.repeat(k) + '</dc:title>'; return () => { for (let i = 0; i < 40; i++) E.xmpProp(t, 'dc:title'); }; } });
  await linear(tc, { name: 'XMP: list items that no end tag follows, in a value', sizes: [1000000, 3000000], make: (k) => { const t = '<dc:title>' + '<rdf:li>'.repeat(k / 8) + '</dc:title>'; return () => { for (let i = 0; i < 20; i++) E.xmpProp(t, 'dc:title'); }; } });
}

console.log(`pdf-meta: ${LIST.length} test files, every marker of a removed value gone from each copy, ${checks} checks passed`);
