// The look before Start on the PDF tools that save a new file (src/pdf-sig-find.js countSignatures, said by
// src/pdf-sig-notice.js): on the 23 signed PDFs of research/pdf-signature-check/samples it finds as many signature
// dictionaries as PDF Signature Check's engine makes cards (src/pdf-sig.js checkPdf, which reads them with the same
// code); none in PDFs that only carry the words "/ByteRange" (in a page's text, in a string, in a comment, in a stream
// that holds a dictionary-like text, a signed PDF attached without compression); a dictionary that cannot be read but has a byte range of four whole numbers is
// said as "may" and not counted; one in a compressed object stream is not seen (said in the comment of the module);
// an encrypted copy still shows its dictionaries; a look stopped by its signal ends with null; the tools that show the
// line (src/pdf-sig-notice.js SAVES) are the ones research/pdf-signature-check/resave.csv measured, with what the line
// says true in every measured copy; time in step with the places.
import './tmp-root.cjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linear } from './timing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RES = path.join(ROOT, 'research/pdf-signature-check');
const SAMPLES = path.join(RES, 'samples');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const F = await imp('src/pdf-sig-find.js');
const E = await imp('src/pdf-sig.js');
let n = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const lines = [];
const count = (buf, o) => F.countSignatures(new Blob([buf]), o);
const B = (s) => Buffer.from(s, 'latin1');

// ---------- the 23 signed samples: as many as the cards of PDF Signature Check ----------
{
  const names = fs.readdirSync(SAMPLES).filter((f) => f.endsWith('.pdf')).sort();
  eq(names.length, 23, 'samples');
  const seen = {};
  for (const f of names) {
    const buf = fs.readFileSync(path.join(SAMPLES, f));
    const r = await count(buf), c = await E.checkPdf(new Blob([buf]));
    eq([r.n, r.maybe, r.read], [c.cards.length, 0, true], `${f}: dictionaries found = cards of checkPdf`);
    seen[f] = r.n;
  }
  eq([seen['s01-rsa-sha256.pdf'], seen['s11-two-signatures.pdf']], [1, 2], 's01 one, s11 two');
  lines.push(`23 samples: dictionaries found = PDF Signature Check cards in 23 of 23 (s01 1, s11 2, total ${Object.values(seen).reduce((a, b) => a + b, 0)})`);
}

// ---------- PDFs written here ----------
// a PDF from object bodies (no cross-reference table: the look does not need one)
const pdf = (...objs) => B('%PDF-1.7\n' + objs.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('') + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n');
const stream = (text) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>';
const sigDict = (br = '[0 100 200 50]') => `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${br} /Contents <${'00'.repeat(32)}> >>`;
const cases = [
  // [name, bytes, n, maybe]
  ['no signature', pdf('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', page, stream('BT /F1 12 Tf 72 700 Td (Hello) Tj ET')), 0, 0],
  ['the words in a page\'s text', pdf('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', page, stream('BT /F1 12 Tf 72 700 Td (/ByteRange [0 840 960 240] /Contents <00>) Tj ET')), 0, 0],
  ['a dictionary written as page text', pdf('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', page, stream('% ' + sigDict() + '\nBT ET')), 0, 0],
  ['the words in a string', pdf('<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', page, stream('BT ET'), '<< /Title (a /ByteRange [0 1 2 3] note) >>'), 0, 0],
  ['the words in a comment', B('%PDF-1.7\n% /ByteRange [0 1 2 3]\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n'), 0, 0],
  ['the name with letters after it', pdf('<< /Type /Catalog >>', '<< /ByteRanges [0 1 2 3] /Contents <00> >>'), 0, 0],
  ['one dictionary', pdf('<< /Type /Catalog >>', sigDict()), 1, 0],
  ['two dictionaries', pdf('<< /Type /Catalog >>', sigDict(), sigDict('[0 10 20 30]')), 2, 0],
  ['the same dictionary named twice', pdf('<< /Type /Catalog >>', sigDict().replace('/ByteRange', '/ByteRange [0 1 2 3] /ByteRange')), 1, 0],
  ['a range only, the dictionary broken', pdf('<< /Type /Catalog >>', '<< /Type /Sig /ByteRange [0 100 200 50] /Contents <00 >> ) ] >>'), 0, 1],
  ['a broken dictionary, the range not four numbers', pdf('<< /Type /Catalog >>', '<< /Type /Sig /ByteRange [0 100 x] /Contents <00 >> ) ] >>'), 0, 0],
  ['a broken dictionary, the range three numbers', pdf('<< /Type /Catalog >>', '<< /Type /Sig /ByteRange [0 100 200] /Contents <00 >> ) ] >>'), 0, 0],
  ['a broken dictionary, a range number below 0', pdf('<< /Type /Catalog >>', '<< /Type /Sig /ByteRange [0 -100 200 50] /Contents <00 >> ) ] >>'), 0, 0],
  ['in a compressed object stream (not seen)', pdf('<< /Type /Catalog >>', '<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length 20 >>\nstream\nx\x9c\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\x0d\x0e\x0f\x10\x11\nendstream'), 0, 0],
];
for (const [name, buf, wn, wm] of cases) {
  const r = await count(buf);
  eq([r.n, r.maybe], [wn, wm], name);
}
lines.push(`${cases.length} written PDFs: ${cases.map(([nm, , a, b]) => `${nm} ${a}/${b}`).join('; ')}`);
// not looked at: empty, not a PDF
eq((await count(new Uint8Array(0))).read, false, 'empty');
eq((await count(B('hello /ByteRange [0 1 2 3] ' + sigDict()))).read, false, 'not a PDF');
// the name across a slice edge (src/pdf-sig-find.js CHUNK) is found once, wherever it is cut
{
  const obj = B('9 0 obj\n' + sigDict() + '\nendobj\n'), head = B('%PDF-1.7\n');
  const pad = F.CHUNK - head.length - obj.indexOf('/ByteRange'); // the name starts right at the edge
  const at = [];
  for (let shift = -12; shift <= 12; shift++) {
    const b = Buffer.concat([head, Buffer.alloc(pad + shift, 0x20), obj]);
    at.push(b.indexOf('/ByteRange') - F.CHUNK);
    eq((await count(b)).n, 1, `name across the slice edge, shift ${shift}`);
  }
  eq([at[0], at[at.length - 1]], [-12, 12], 'the name from 12 bytes before the edge to 12 after it');
  lines.push('the name across the 8 MiB slice edge at 25 places (-12 to +12 bytes): found once each');
}
// an encrypted copy (made by the site's Protect PDF code path: src/pdf-password.js protect) still shows its dictionaries
{
  const PL = await import(pathToFileURL(path.join(ROOT, 'node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js')).href);
  const { protect } = await imp('src/pdf-password.js');
  const r = await protect(PL, new Uint8Array(fs.readFileSync(path.join(SAMPLES, 's11-two-signatures.pdf'))), { userPassword: 'x', ownerPassword: '', permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } });
  eq((await count(r.bytes)).n, 2, 'encrypted copy of s11: 2 dictionaries');
  lines.push('encrypted copy of s11 (AES-256, Protect PDF\'s code): 2 dictionaries found');
}
// a stopped look ends with null
{
  const ctl = new AbortController(); ctl.abort();
  eq(await count(fs.readFileSync(path.join(SAMPLES, 's11-two-signatures.pdf')), { signal: ctl.signal }), null, 'stopped');
}
// progress: counted bytes, up to the size
{
  const buf = fs.readFileSync(path.join(SAMPLES, 's01-rsa-sha256.pdf')), seen = [];
  await count(buf, { onProgress: (p) => seen.push(p.done) });
  eq(seen[seen.length - 1], buf.length, 'progress ends at the size');
}
// many places that are words in streams, short and over 64 KiB, around real dictionaries (also one written right after
// a stream, one inside the 64 KiB after a stream's object, two streams in a row): the same counts as PDF Signature
// Check's cards, which looks at every place without what the look learns from the place before
{
  const words = (k) => stream('BT ' + '(/ByteRange [0 1 2 3]) Tj '.repeat(k) + 'ET');
  const mixed = [
    ['3,000 words then a dictionary', pdf('<< /Type /Catalog >>', words(3000), sigDict()), 1],
    ['a dictionary, 3,000 words, a dictionary', pdf('<< /Type /Catalog >>', sigDict(), words(3000), sigDict('[0 9 99 9]')), 2],
    ['100 words, a dictionary, 100 words, a dictionary', pdf('<< /Type /Catalog >>', words(100), sigDict(), words(100), sigDict('[0 9 99 9]')), 2],
    ['two long streams, then a broken dictionary', pdf('<< /Type /Catalog >>', words(3000), words(3000), '<< /Type /Sig /ByteRange [0 100 200 50] /Contents <00 >> ) ] >>'), 0],
    // (a whole "N G obj" with a signature dictionary written inside a stream's data reads as one, here as in checkPdf:
    // 200 written, the first 100 counted, LIMITS.signatures)
    ['words with "7 0 obj" and a dictionary written as text in between', pdf('<< /Type /Catalog >>', stream(('(/ByteRange [0 1 2 3]) Tj ' + '% 7 0 obj ' + sigDict() + '\n').repeat(200))), 100],
  ];
  for (const [name, buf, want] of mixed) {
    const r = await count(buf), c = await E.checkPdf(new Blob([buf]));
    eq([r.n, c.cards.length], [want, want], `${name}: ${want} (cards of checkPdf ${c.cards.length})`);
  }
  // the broken dictionary after two long streams is still a "may" (its place is looked at)
  eq((await count(mixed[3][1])).maybe, 1, 'the broken dictionary after the streams: may');
  lines.push(`${mixed.length} PDFs with thousands of word places around dictionaries: the same counts as PDF Signature Check`);
}
// a signature dictionary inside the data of a stream (a signed PDF attached without compression, /Type /EmbeddedFile)
// is the attachment's, not this file's: not counted; PDF Signature Check's reading of the same file is not changed
{
  const inner = '%PDF-1.7\n7 0 obj\n<</Type /Sig /ByteRange [0 10 20 30] /Contents <aabb>>>\nendobj\n%%EOF';
  const att = (body) => `<< /Type /EmbeddedFile /Subtype /application#2Fpdf /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const catalog = '<< /Type /Catalog /Names << /EmbeddedFiles << /Names [(a.pdf) << /Type /Filespec /F (a.pdf) /EF << /F 2 0 R >> >>] >> >> >>';
  const embedded = [
    // [name, bytes, n]
    ['a signed PDF attached, the outer file not signed', pdf(catalog, att(inner)), 0],
    ['the same, written ">>stream" and CR LF', B(pdf(catalog, att(inner)).toString('latin1').replace(' >>\nstream\n', '>>stream\r\n')), 0],
    ['an attached signed PDF, then the outer file signed', pdf(catalog, att(inner), sigDict()), 1],
    ['the outer file signed, then an attached signed PDF', pdf(catalog, sigDict(), att(inner)), 1],
    ['two attachments, a signature between them', pdf(catalog, att(inner), sigDict(), att(inner)), 1],
    // a stream that never closes: its places are counted (a warning too many rather than one missed)
    ['a stream not closed', B('%PDF-1.7\n1 0 obj\n<< /Length 9 >>\nstream\n2 0 obj\n' + sigDict() + '\nendobj\n%%EOF\n'), 1],
    // "stream" not right after a dictionary's ">>" (a word in a string) opens nothing
    ['the word stream in a string before a signature', pdf(catalog, '<< /Title (a\nstream\n) >>', sigDict(), '<< /Length 3 >>\nstream\nabc\nendstream'), 1],
    // a stream is passed over only when its bounds are sure (a direct /Length that ends right at "endstream"): a
    // ">> stream" that only looks like one, then a real signature, then a real stream, keeps the signature
    ['">>" and "stream" in a string, a signature, a stream', pdf(catalog, '<< /T (x >>\nstream\n y) >>', sigDict(), stream('abc')), 1],
    ['">>" and "stream" in a comment, a signature, a stream', B('%PDF-1.7\n1 0 obj\n<< /A 1 >> % >>\nstream\n% x\nendobj\n2 0 obj\n' + sigDict() + '\nendobj\n3 0 obj\n' + stream('abc') + '\nendobj\n%%EOF\n'), 1],
    ['a stream with no "endstream", a signature, a stream', B('%PDF-1.7\n1 0 obj\n<< /Length 3 >>\nstream\nabc\nendobj\n2 0 obj\n' + sigDict() + '\nendobj\n3 0 obj\n' + stream('x') + '\nendobj\n%%EOF\n'), 1],
    ['a stream whose /Length is a reference holding a signed PDF', pdf(catalog, att(inner).replace(/\/Length \d+/, '/Length 9 0 R')), 1],
    ['a stream whose /Length does not end at "endstream"', pdf(catalog, att(inner).replace(/\/Length (\d+)/, (m, v) => `/Length ${Number(v) - 20}`)), 1],
    ['a font stream with /Length1 after /Length', pdf(catalog, att(inner).replace(/\/Length (\d+)/, '/Length $1 /Length1 7')), 0],
    // ">> stream" in a string, a direct /Length before it that by chance ends at an "endstream" further on, and a real
    // signature in between: the data does not start with "%PDF-", so it is not an attached PDF and the place counts
    ...[1].map(() => { const sg = `9 0 obj\n${sigDict()}\nendobj\n`, mk = (N) => `%PDF-1.7\n1 0 obj\n<< /Length ${N} /T (a >>\nstream\n) >>\nendobj\n${sg}xx\nendstream\n%%EOF\n`; const kw = mk(0).indexOf('stream\n)') + 7, N = mk(0).indexOf('\nendstream') - kw; const b = mk(N); assert.equal(b.indexOf('\nendstream') - (b.indexOf('stream\n)') + 7), N, 'the length ends right at "endstream"'); return ['">> stream" in a string, a /Length that ends at "endstream" by chance, a signature', B(b), 1]; }),
    // the forms of the keyword and streams around real signatures
    ['">>stream" and CR LF, then a signature', B(pdf(stream('abc'), sigDict()).toString('latin1').replace('>>\nstream\n', '>>stream\r\n')), 1],
    ['">> stream", then a signature', B(pdf(stream('abc'), sigDict()).toString('latin1').replace('>>\nstream\n', '>> stream\n')), 1],
    ['">>" CR LF "stream" CR LF, then a signature', B(pdf(stream('abc'), sigDict()).toString('latin1').replace('>>\nstream\n', '>>\r\nstream\r\n')), 1],
    ['the name /stream, a signature, a stream', pdf('<< /A /X >>\n/stream\n', sigDict(), stream('abc')), 1],
    ['three signatures each after a stream (saved in steps)', pdf(stream('a'), sigDict(), stream('b'), sigDict('[0 5 6 7]'), stream('c'), sigDict('[0 8 9 9]')), 3],
    ['"endstream" written in a stream\'s data, then a signature', pdf(stream('a endstream b'), sigDict()), 1],
  ];
  for (const [name, buf, want] of embedded) eq((await count(buf)).n, want, name);
  // PDF Signature Check reads the attachment's dictionary as before (its engine does not use the look)
  eq((await E.checkPdf(new Blob([embedded[0][1]]))).cards.length, 1, 'checkPdf: the dictionary in the attachment still makes a card');
  // the keywords across the 8 MiB slice edge: "stream" and "endstream" starting from 12 bytes before it to 12 after
  const objs = B(`1 0 obj\n${att(inner)}\nendobj\n2 0 obj\n${sigDict()}\nendobj\n%%EOF\n`), head = B('%PDF-1.7\n');
  let edges = 0;
  for (const at of [objs.indexOf('\nstream\n') + 1, objs.indexOf('endstream')]) {
    for (let shift = -12; shift <= 12; shift++) {
      const b = Buffer.concat([head, Buffer.alloc(F.CHUNK - head.length - at + shift, 0x20), objs]);
      eq((await count(b)).n, 1, `${objs.subarray(at, at + 9).toString().trim()} at the slice edge ${shift >= 0 ? '+' : ''}${shift}: the outer signature only`);
      edges++;
    }
  }
  lines.push(`${embedded.length} PDFs with streams, attachments and signatures: ${embedded.map(([nm, , w]) => `${nm} ${w}`).join('; ')}; PDF Signature Check still 1 card for the attachment; "stream" and "endstream" across the 8 MiB slice edge at ${edges} places: the outer signature only`);
}
// time: in step with the number of places that are words, (a) all within 64 KiB of their stream's object (streams of
// 1,000 places each, 3 then 9 of them) and (b) all past it (one stream that starts with 70 KiB of spaces)
{
  const word = '(/ByteRange [0 1 2 3]) Tj ';
  const kinds = [
    ['within 64 KiB of the object', (k) => pdf('<< /Type /Catalog >>', ...Array.from({ length: k / 1000 }, () => stream('BT ' + word.repeat(1000) + 'ET')))],
    ['past 64 KiB of the object', (k) => pdf('<< /Type /Catalog >>', stream(' '.repeat(70 * 1024) + 'BT ' + word.repeat(k) + 'ET'))],
    // the same with no "endstream" anywhere: the places are not dropped as inside a stream, each one is looked at, so
    // what the look learns from the place before is what keeps the time in step
    ['within 64 KiB of the object, streams not closed', (k) => B('%PDF-1.7\n' + Array.from({ length: k / 1000 }, (_, i) => `${i + 1} 0 obj\n<< /Length 9 >>\nstream\nBT ${word.repeat(1000)}ET\nendobj\n`).join('') + '%%EOF\n')],
    ['past 64 KiB of the object, the stream not closed', (k) => B('%PDF-1.7\n1 0 obj\n<< /Length 9 >>\nstream\n' + ' '.repeat(70 * 1024) + 'BT ' + word.repeat(k) + 'ET\n%%EOF\n')],
  ];
  // bytes read, counted by a Blob that adds up its slices: the file once, then at most 16 KiB a place (dictAt reads 4 KiB
  // after a place; without what the look learns from the place before, each place also read up to 64 KiB before it,
  // a cost in step with the places too, so a ratio of times cannot see it: 30 times the processor time, 2026-12-13)
  const counted = (buf) => { const b = new Blob([buf]); const c = { size: b.size, read: 0, slice: (x, y) => { const s = b.slice(x, y); c.read += s.size; return s; } }; return c; };
  for (const [name, build] of kinds) {
    const make = (k) => { const buf = build(k); return () => count(buf); };
    const t = await linear(assert.ok, { name: `words /ByteRange ${name}`, make, sizes: [3000, 9000] }); n++;
    const c = counted(build(9000)), r = await F.countSignatures(c);
    eq(r.n, 0, `${name}: none`);
    assert.ok(c.read <= c.size + 9000 * 16384, `${name}: ${c.read} bytes read for a file of ${c.size} with 9,000 places (want at most the file and 16 KiB a place)`); n++;
    lines.push(`time, words ${name}: 3,000 -> 9,000 places in step (${t.a.toFixed(0)} -> ${t.b.toFixed(0)} ms processor time${t.compared ? '' : ', under the floor: not compared'}); ${(c.read / c.size).toFixed(1)} times the file read at 9,000`);
  }
}
// the tools that show the line against the measured table: each made a copy of a signed file, every copy still held
// the signature objects (pdf-lib's count), and no signature in a copy had the document answer "same" or "added" (so
// "no longer matches" holds)
{
  const csv = fs.readFileSync(path.join(RES, 'resave.csv'), 'utf8').trim().split('\n');
  const head = csv[0].split(','), rows = csv.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
  // (read from the source: the module needs a page)
  const src = fs.readFileSync(path.join(ROOT, 'src/pdf-sig-notice.js'), 'utf8');
  const saves = JSON.parse(src.match(/export const SAVES = Object\.freeze\((\[[^\]]*\])\)/)[1].replace(/'/g, '"'));
  eq([...new Set(rows.map((r) => r.tool))].sort(), [...saves].sort(), 'the tools measured are the tools that show the line');
  for (const tool of saves) {
    const made = rows.filter((r) => r.tool === tool && Number(r.files_made) > 0);
    assert.ok(made.length, `${tool}: a measured run that made a file (resave.csv)`);
    for (const r of made) {
      const before = r.dicts_before.split(' + ').map(Number).reduce((x, y) => x + y, 0);
      eq(r.objects_after.split(' | ').map(Number).reduce((x, y) => x + y, 0), before, `${tool} ${r.input}: the signature objects are still in the copy`);
      eq(/\b(same|added)\b/.test(r.docs_after), false, `${tool} ${r.input}: no signature in the copy matches it (${r.docs_after || 'none found as plain bytes'})`);
    }
  }
  lines.push(`the ${saves.length} tools that show the line = the tools of resave.csv; in ${rows.length} measured copies the signature objects are kept and none matches`);
}
console.log(lines.join('\n'));
console.log(`${n} checks passed`);
