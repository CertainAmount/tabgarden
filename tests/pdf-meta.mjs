// Node check of src/pdf-meta.js (Remove PDF Metadata's engine) on the test files of
// research/remove-pdf-metadata/make-samples.mjs, without a browser:
//   - readMeta lists the information entries, the XMP properties (plain, Flate, UTF-16 BE and LE), the ID and the
//     counts of metadata on other parts and of what is not removed;
//   - after stripMeta with everything chosen and a save with saveOptions, no marker of a removed value is left
//     anywhere in the copy (raw bytes and Flate streams, as UTF-8, UTF-16 and hex), readMeta of the copy is empty, the
//     ID is new, the page count is the same, and pdf-lib wrote no name of its own;
//   - the markers of what is not removed (page text, JPEG Exif, attachment, form value, font, signature) are still there;
//   - choosing only some information entries removes only those; leaving XMP keeps it;
//   - an encrypted file is refused by pdf-lib with EncryptedPDFError (the page's sentence comes from that).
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
const load = async (b) => L.PDFDocument.load(b, E.loadOptions);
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
  ok(after.info.length === 0 && after.xmp === null && after.parts.metadata === 0 && after.parts.pieceInfo === 0 && after.parts.thumbs === 0 && after.parts.authors === 0, `${x.file}: readMeta of the copy is not empty: ${JSON.stringify(after)}`);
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
  assert.deepEqual(s8, { metadata: 2, pieceInfo: 2, thumbs: 1, authors: 1 });
  const k9 = get('s09-not-removed.pdf').before.keep;
  assert.deepEqual(k9, { attachments: 1, formFields: 1, signatures: 1, jpegMeta: 1, layers: false, bookmarks: 0, structure: 0, dests: 0, scripts: 0, intents: 0, commentText: 0, links: 0 }); // s09's two widgets are form fields (one a signature), not comments
  const k12 = get('s12-content.pdf').before;
  assert.deepEqual(k12.keep, { attachments: 1, formFields: 1, signatures: 0, jpegMeta: 0, layers: true, bookmarks: 1, structure: 1, dests: 1, scripts: 2, intents: 1, commentText: 6, links: 1 });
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
fs.rmSync(DIR, { recursive: true, force: true });
console.log(`pdf-meta: ${LIST.length} test files, every marker of a removed value gone from each copy, ${checks} checks passed`);
