// Node checks of src/pdf-used.js, through copyPagesClean (src/pdf-pages.js) as the PDF tools call it: what pages taken out of
// a PDF bring along of the lists of pictures, fonts and patterns that the pages of the file share, and of its layer settings.
// For each generated file and each choice of pages:
//   - the page drawn from the new file is the same picture, dot by dot, as the page drawn from the original (Poppler's
//     pdftoppm; and with macOS's own reader, sips, for the first page of a file, when SIPS=1);
//   - the pictures stored in the new file are the ones its pages show (each has bytes of its own, looked for in the file),
//     and no others where the file can be read; the lists of a page that cannot be read (a filter pdf-lib does not have)
//     stay whole, those of the other pages do not, and the copy says which pages brought more along (copied.unsure);
//   - the source in memory is as it was before the copy (the next file is taken from it).
// Also: the names namesIn() finds against those of the other reader of drawing instructions in src/long-page.js, on content
// made at random; layers: hidden ones stay hidden, for two files merged into one too; and changes to src/pdf-used.js that
// must fail these checks (mutants).
// Run: node tests/pdf-used.mjs   (PDF_USED_ROOT=<folder with another src/> tries that one). Needs Poppler.
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const imp = (p) => import(pathToFileURL(p).href);
export const L = await imp(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js'));

// ---------- files, written by hand ----------
// objs: { number: 'text of the object' or { dict: '<< without /Length >>', data } }; object 1 is the catalog
export function pdf(objs, trailer = '') {
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')], at = [];
  let size = parts[0].length;
  const put = (b) => { parts.push(b); size += b.length; };
  for (const [k, v] of Object.entries(objs)) {
    at.push([+k, size]);
    if (typeof v === 'string') put(Buffer.from(`${k} 0 obj\n${v}\nendobj\n`, 'latin1'));
    else { const data = Buffer.isBuffer(v.data) ? v.data : Buffer.from(v.data, 'latin1'); put(Buffer.from(`${k} 0 obj\n<< ${v.dict} /Length ${data.length} >>\nstream\n`, 'latin1')); put(data); put(Buffer.from('\nendstream\nendobj\n', 'latin1')); }
  }
  const xref = size, top = Math.max(...at.map(([k]) => k)) + 1;
  put(Buffer.from(`xref\n0 1\n0000000000 65535 f \n${at.map(([k, o]) => `${k} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${top} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}
function rng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; }; }
// picture k: 12 by 12 dots, each run's bytes the same, no two pictures alike
export const dots = (k) => { const r = rng(k * 7919), b = Buffer.alloc(144); for (let i = 0; i < 144; i++) b[i] = r() & 255; return b; };
const IMG = 100; // the object number of picture 0
const image = (k) => ({ dict: '/Type /XObject /Subtype /Image /Width 12 /Height 12 /ColorSpace /DeviceGray /BitsPerComponent 8', data: dots(k) });
const im = (k) => `${IMG + k} 0 R`;
const show = (name, x = 20, y = 20, s = 80) => `q ${s} 0 0 ${s} ${x} ${y} cm /${name} Do Q\n`;
// n pages with contents[i] and, unless own is given, one list for all; pictures 1 to n stored
function file(contents, { list = null, own = null, inherit = false, extra = {}, page = () => '', catalog = '', pics = contents.length } = {}) {
  const n = contents.length, objs = {};
  const all = `<< /XObject << ${Array.from({ length: pics }, (_, i) => `/Im${i + 1} ${im(i + 1)}`).join(' ')} >> /Font << /F1 5 0 R >> >>`;
  objs[1] = `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`;
  objs[2] = `<< /Type /Pages /Count ${n} /Kids [${contents.map((_, i) => `${10 + i} 0 R`).join(' ')}] ${inherit ? '/Resources 3 0 R' : ''} >>`;
  objs[3] = list || all;
  objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  contents.forEach((c, i) => {
    objs[10 + i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${40 + i} 0 R ${inherit ? '' : `/Resources ${own ? own(i) : '3 0 R'}`} ${page(i)} >>`;
    objs[40 + i] = typeof c === 'string' ? { dict: '', data: c } : c;
  });
  for (let i = 1; i <= pics; i++) objs[IMG + i] = image(i);
  Object.assign(objs, extra);
  return pdf(objs);
}
const form = (data, res = '', more = '') => ({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 200 200] ${res} ${more}`, data });
const UNREAD = { dict: '/Filter /JPXDecode', data: 'x' }; // content pdf-lib does not take apart (and Poppler draws nothing of)
const three = [show('Im1'), show('Im2'), show('Im3')];
const X = (more = '') => `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} ${more} >> /Font << /F1 5 0 R >> >>`;

// each: { bytes, tries: [[pages from 0], [pictures that must be in the new file], more?] }; more.unsure: the pages said to be unsure
export const CASES = {
  'one list for all pages': { bytes: file(three), tries: [[[0], [1]], [[2], [3]], [[0, 2], [1, 3]], [[2, 0], [1, 3]], [[0, 0], [1]], [[0, 1, 2], [1, 2, 3]]] },
  'the list on the page tree': { bytes: file(three, { inherit: true }), tries: [[[0], [1]], [[1, 2], [2, 3]]] },
  'a part of the list shared, the lists not': { bytes: file(three, { own: (i) => `<< /XObject 60 0 R /Font << /F1 5 0 R >> /ProcSet [/PDF] >>`, extra: { 60: `<< /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >>` } }), tries: [[[1], [2]], [[0, 1], [1, 2]]] },
  'the list written in each page': { bytes: file(three, { own: () => X() }), tries: [[[1], [2]]] },
  'a form in a form, each with a list': {
    bytes: file([show('Fa', 0, 0, 1), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(show('Fb', 0, 0, 1), `/Resources << /XObject << /Fb 61 0 R /Im3 ${im(3)} >> >>`), 61: form(show('Im1'), `/Resources ${X()}`) } }),
    tries: [[[0], [1]], [[1], [2]]] },
  'a form without a list': { bytes: file([show('Fa', 0, 0, 1), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(show('Im1')) } }), tries: [[[0], [1]], [[1], [2]]] },
  'a form whose list lacks the name': { bytes: file([show('Fa', 0, 0, 1), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(show('Im1'), '/Resources << /Font << /F1 5 0 R >> >>') } }), tries: [[[0], [1]], [[2], [3]]] },
  'a form two deep whose name is on the page': {
    bytes: file([show('Fa', 0, 0, 1), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(show('Fb', 0, 0, 1), '/Resources << /XObject << /Fb 61 0 R >> >>'), 61: form(show('Im1'), '/Resources << /ProcSet [/PDF] >>') } }),
    tries: [[[0], [1]]] },
  'the same name in the form and on the page': { // the form's own Im2 is picture 3; the page's Im2 is not used by page 1
    bytes: file([show('Fa', 0, 0, 1), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(show('Im2'), `/Resources << /XObject << /Im2 ${im(3)} >> >>`) } }), tries: [[[0], [3]]] },
  'a name with a space (#20)': { bytes: file([show('Im#20A'), show('Im2'), show('Im3')], { list: `<< /XObject << /Im#20A ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> >>` }), tries: [[[0], [1]], [[1], [2]]] },
  'a name written in two ways': { bytes: file([show('I#6d1'), show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /I#6D2 ${im(2)} /Im3 ${im(3)} >> >>` }), tries: [[[0], [1]], [[1], [2]], [[2], [3]]] },
  'an inline image, with a name in its bytes': {
    bytes: file([`q 60 0 0 60 100 100 cm BI /W 12 /H 1 /CS /G /BPC 8 ID ab /Im2 EIcd\nEI Q\n${show('Im1')}`, show('Im2'), show('Im3')]), tries: [[[0], [1, 2]], [[1], [2]]] }, // Im2 stands in its data: kept, as it could be more than data
  'a picture named only after a broken instruction': { bytes: file([`q 1 0 0 1 0 0 cm ( Q\n${show('Im1')}`, show('Im2'), `] } ${show('Im3')}`]), tries: [[[2], [3]], [[1], [2]]] },
  'letters drawn as pictures (Type 3), the font with a list': {
    bytes: file(['BT /T3 60 Tf 20 40 Td (a) Tj ET', show('Im2'), show('Im3')], { list: `<< /XObject << /Im2 ${im(2)} /Im3 ${im(3)} >> /Font << /T3 60 0 R /F1 5 0 R >> >>`,
      extra: { 60: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /FirstChar 97 /LastChar 97 /Widths [1] /Encoding << /Type /Encoding /Differences [97 /a] >> /CharProcs << /a 61 0 R >> /Resources << /XObject << /G 62 0 R >> >> >>', 61: { dict: '', data: '1 0 d0 q 1 0 0 1 0 0 cm /G Do Q' }, 62: image(1) } }),
    tries: [[[0], [1]], [[1], [2]]] },
  'letters drawn as pictures, the names on the page': {
    bytes: file(['BT /T3 60 Tf 20 40 Td (a) Tj ET', show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /Font << /T3 60 0 R >> >>`,
      extra: { 60: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /FirstChar 97 /LastChar 97 /Widths [1] /Encoding << /Type /Encoding /Differences [97 /a] >> /CharProcs << /a 61 0 R >> >>', 61: { dict: '', data: '1 0 d0 q 1 0 0 1 0 0 cm /Im1 Do Q' } } }),
    tries: [[[0], [1]], [[2], [3]]] },
  'a pattern made of a picture': {
    bytes: file(['/Pattern cs /P1 scn 10 10 150 150 re f', '/Pattern cs /P2 scn 10 10 150 150 re f', show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /Pattern << /P1 60 0 R /P2 61 0 R >> >>`,
      extra: { 60: { dict: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << /XObject << /Im1 ${im(1)} >> >>`, data: 'q 40 0 0 40 0 0 cm /Im1 Do Q' }, 61: { dict: '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << >>', data: 'q 40 0 0 40 0 0 cm /Im2 Do Q' } } }),
    tries: [[[0], [1]], [[1], [2]], [[2], [3]]] },
  'an uncoloured pattern, colour before its name': {
    bytes: file(['/PC cs 1 0 0 /P1 scn 10 10 150 150 re f', show('Im2'), show('Im3')], { list: `<< /ColorSpace << /PC [/Pattern /DeviceRGB] >> /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /Pattern << /P1 60 0 R >> >>`,
      extra: { 60: { dict: '/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << >>', data: '0 0 20 20 re f' } } }), tries: [[[0], []], [[1], [2]]] },
  'a shading, and one in a pattern': {
    bytes: file(['q 10 10 80 80 re W n /S1 sh Q /Pattern cs /P1 scn 100 100 80 80 re f', show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /Shading << /S1 60 0 R >> /Pattern << /P1 << /PatternType 2 /Shading 60 0 R >> >> >>`,
      extra: { 60: '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 200 200] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> /Extend [true true] >>' } }), tries: [[[0], []], [[2], [3]]] },
  'a soft mask that is a picture': {
    bytes: file(['/G1 gs 0 0 1 rg 0 0 200 200 re f', show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /ExtGState << /G1 << /SMask << /S /Luminosity /G 60 0 R >> >> /G2 << /ca .5 >> >> >>`,
      extra: { 60: form(show('Im1', 0, 0, 200), '', '/Group << /S /Transparency /CS /DeviceGray >>') } }), tries: [[[0], [1]], [[1], [2]]] },
  'a font set by a graphics state': {
    bytes: file(['/G1 gs BT 20 40 Td (a) Tj ET', show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /ExtGState << /G1 << /Font [60 0 R 60] >> >> >>`,
      extra: { 60: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /FirstChar 97 /LastChar 97 /Widths [1] /Encoding << /Type /Encoding /Differences [97 /a] >> /CharProcs << /a 61 0 R >> >>', 61: { dict: '', data: '1 0 d0 q 1 0 0 1 0 0 cm /Im1 Do Q' } } }), tries: [[[0], [1]], [[1], [2]]] },
  'a note, a stamp and a field with the shared list': {
    bytes: file(['', show('Im3'), show('Im3')], { page: (i) => (i ? '' : '/Annots [70 0 R 71 0 R 72 0 R]'), catalog: '/AcroForm << /Fields [72 0 R] /DR 3 0 R /DA (/F1 0 Tf 0 g) >>',
      extra: { 60: form(show('Im1', 0, 0, 50), '/Resources 3 0 R'), 61: form(show('Im2', 0, 0, 50)), 62: form('BT /F1 12 Tf 5 5 Td (field) Tj ET', '/Resources 3 0 R'),
        70: '<< /Type /Annot /Subtype /Stamp /Rect [0 0 100 100] /F 4 /AP << /N 60 0 R >> >>', 71: '<< /Type /Annot /Subtype /Square /Rect [100 0 200 100] /F 4 /AP << /N 61 0 R >> >>', 72: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (t) /V (field) /Rect [0 100 200 200] /F 4 /DA (/F1 12 Tf 0 g) /AP << /N 62 0 R >> >>' } }),
    tries: [[[0], [1, 2]], [[1], [3]]] },
  'a button with a picture for each state': {
    bytes: file(['', show('Im2'), show('Im3')], { page: (i) => (i ? '' : '/Annots [70 0 R]'), catalog: '/AcroForm << /Fields [70 0 R] >>',
      extra: { 60: form(show('Im1'), '/Resources 3 0 R'), 61: form(show('Im2'), '/Resources 3 0 R'), 70: '<< /Type /Annot /Subtype /Widget /FT /Btn /T (b) /V /On /AS /On /Rect [0 0 200 200] /F 4 /AP << /N << /On 60 0 R /Off 61 0 R >> >> >>' } }), tries: [[[0], [1, 2]], [[2], [3]]] },
  'two pieces of content that share a name across the cut': {
    bytes: file([show('Im1'), show('Im2'), show('Im3')], { page: (i) => (i ? '' : ''), extra: { 40: { dict: '', data: 'q 80 0 0 80 20 20 cm /Im1' }, 45: { dict: '', data: 'Do Q' }, 10: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents [40 0 R 45 0 R] /Resources 3 0 R >>' } }), tries: [[[0], [1]]] },
  'a page without content': { bytes: file(['', show('Im2'), show('Im3')], { extra: { 10: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 3 0 R >>' } }), tries: [[[0], []], [[1], [2]]] },
  'compressed content': { bytes: file(three.map((t) => ({ dict: '/Filter /FlateDecode', data: zlib.deflateSync(Buffer.from(t)) }))), tries: [[[0], [1]], [[1, 2], [2, 3]]] },
  'content with a predictor': { // pdf-lib does not undo it: page 1 is unsure, and all the pictures stay
    bytes: file([{ dict: '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 8 >>', data: zlib.deflateSync(Buffer.concat(show('Im1').padEnd(40).match(/.{8}/gs).map((r) => Buffer.concat([Buffer.from([0]), Buffer.from(r)])))) }, show('Im2'), show('Im3')]),
    tries: [[[0], [1, 2, 3], { unsure: [0] }], [[1], [2]], [[0, 1], [1, 2, 3], { unsure: [0] }]] },
  // page 1 cannot be read; the others share a list it does not have: theirs is shortened all the same (review 2026-12-24:
  // two pictures of pages left out came along, and nothing said so)
  'one page unread, the list of the others shortened': { bytes: file([UNREAD, show('Im2'), show('Im3'), show('Im4')], { list: `<< /XObject << /Im2 ${im(2)} /Im3 ${im(3)} /Im4 ${im(4)} >> >>`, own: (i) => (i ? '3 0 R' : `<< /XObject << /Im1 ${im(1)} >> >>`) }),
    tries: [[[0, 1], [1, 2]], [[1, 0], [1, 2]], [[0, 1, 3], [1, 2, 4]], [[0], [1]], [[2], [3]]] },
  'one page unread, two lists': { // pages 1 and 2 have one list, pages 3 and 4 the other: only the first stays whole
    bytes: file([UNREAD, show('Im2'), show('Im3'), show('Im4')], { own: (i) => (i < 2 ? '60 0 R' : '61 0 R'), extra: { 60: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} >> >>`, 61: `<< /XObject << /Im3 ${im(3)} /Im4 ${im(4)} >> >>` } }),
    tries: [[[0, 2], [1, 2, 3], { unsure: [0] }], [[0, 1, 3], [1, 2, 4]], [[1, 2], [2, 3]]] },
  'one page unread, its form with a list others have': { // page 1 draws form Fa, which cannot be found out; page 2 draws Fb with the same list
    bytes: file([UNREAD, show('Fb', 0, 0, 1), show('Im3')], { own: (i) => [`<< /XObject << /Fa 60 0 R >> >>`, '<< /XObject << /Fb 61 0 R >> >>', '62 0 R'][i], extra: { 60: form(show('Im1'), '/Resources 62 0 R'), 61: form(show('Im2'), '/Resources 62 0 R'), 62: X() } }),
    tries: [[[0, 1], [1, 2, 3], { unsure: [0] }], [[1, 0], [1, 2, 3], { unsure: [0] }], [[1], [2]], [[1, 2], [2, 3]]] },
  'one page unread, the lists on the page tree': { // pages 1 and 2 have their list from the page tree, which names two forms with one list
    bytes: file([UNREAD, show('Fb', 0, 0, 1), show('Im3')], { inherit: true, list: '<< /XObject << /Fa 60 0 R /Fb 61 0 R >> >>', extra: { 12: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 42 0 R /Resources 62 0 R >>', 60: form(show('Im1'), '/Resources 62 0 R'), 61: form(show('Im2'), '/Resources 62 0 R'), 62: X() } }),
    tries: [[[1, 0], [1, 2, 3], { unsure: [0] }], [[1], [2]]] },
  'a list kept for data another program put with the page': { // nothing draws form 60; the copy reaches it all the same, so its list is put back, and said
    bytes: file(three, { page: (i) => (i ? '' : '/PieceInfo << /Prog << /Private << /Look 60 0 R >> >> >>'), extra: { 60: form(show('Im2'), '/Resources 3 0 R') } }), tries: [[[0], [1, 2, 3], { unsure: [0] }], [[1], [2]], [[1, 2], [2, 3]]] },
  'content pdf-lib cannot read, nothing shared': { bytes: file([{ dict: '/Filter /JPXDecode', data: 'x' }, show('Im2'), show('Im3')], { own: (i) => `<< /XObject << /Im${i + 1} ${im(i + 1)} >> >>` }), tries: [[[0], [1]]] },
  'a form that draws itself': { bytes: file([show('Fa', 0, 0, 1) + show('Im1'), show('Im2'), show('Im3')], { list: X('/Fa 60 0 R'), extra: { 60: form(`${show('Im1')}${show('Fa', 0, 0, 1)}`, '/Resources 3 0 R') } }), tries: [[[0], [1]], [[1], [2]]] },
  'a name the list does not have': { bytes: file([show('Gone') + show('Im1'), show('Im2'), show('Im3')]), tries: [[[0], [1]]] },
  'marked content with a property list': { bytes: file([`/Span << /ActualText (/Im2) /MCID 0 >> BDC ${show('Im1')} EMC /P /MC1 BDC EMC`, show('Im2'), show('Im3')], { list: `<< /XObject << /Im1 ${im(1)} /Im2 ${im(2)} /Im3 ${im(3)} >> /Properties << /MC1 << /MCID 1 >> /MC2 << /Metadata 60 0 R >> >> >>`, extra: { 60: { dict: '/Type /Metadata /Subtype /XML', data: '<x/>' } } }), tries: [[[0], [1]], [[1], [2]]] },
};

// ---------- reading what came out ----------
const sh = (cmd, args, opt = {}) => execFileSync(cmd, args, { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], ...opt });
// the pages as Poppler draws them, one Buffer (PPM) for each
export function drawn(bytes, dir, dpi = 72) {
  const d = fs.mkdtempSync(path.join(dir, 'draw-')), f = path.join(d, 'x.pdf'), out = [];
  fs.writeFileSync(f, bytes);
  // (without a name for its files it writes the pictures one after the other to its output; at most 60 s: one real file
  // keeps it busy without an end)
  let all; try { all = sh('pdftoppm', ['-r', String(dpi), f], { timeout: 60000 }); } catch (e) { all = e.stdout || Buffer.alloc(0); }
  for (let at = 0, m; (m = /^P6\n(\d+) (\d+)\n255\n/.exec(all.toString('latin1', at, at + 40)));) { const end = at + m[0].length + 3 * m[1] * m[2]; out.push(all.subarray(at, end)); at = end; }
  fs.rmSync(d, { recursive: true, force: true });
  return out;
}
const quartz = (bytes, dir) => { const f = path.join(dir, 'q.pdf'), o = path.join(dir, 'q.png'); fs.writeFileSync(f, bytes); sh('sips', ['-s', 'format', 'bmp', f, '--out', o]); return fs.readFileSync(o); };
async function pictures(bytes, n) {
  const d = await L.PDFDocument.load(bytes, { updateMetadata: false }), out = new Set();
  for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof L.PDFRawStream) for (let k = 1; k <= n; k++) if (Buffer.compare(Buffer.from(o.contents), dots(k)) === 0) out.add(k);
  return [...out].sort((a, b) => a - b);
}
const text = (doc) => [...doc.context.enumerateIndirectObjects()].map(([r, o]) => `${r} ${o instanceof L.PDFStream ? o.dict : o}`).join('\n') + doc.catalog;
export async function take(P, bytes, idx) {
  const src = await L.PDFDocument.load(bytes, { updateMetadata: false }), before = text(src), out = await L.PDFDocument.create();
  const ps = await P.copyPagesClean(L, src, out, idx);
  for (const p of ps) out.addPage(p);
  P.dropUnreachable(L, out);
  return { bytes: Buffer.from(await out.save({ updateFieldAppearances: false })), ps, asBefore: text(src) === before };
}

// ---------- layers ----------
// 3 pages; page 1 has a black box on layer A (hidden), page 2 one on B (shown), page 3 one on each. how: the /D of the settings
const box = (x) => `${x} 20 60 60 re f\n`;
function layered({ d, configs = '', pages = ['/OC /A BDC ' + box(20) + 'EMC', '/OC /B BDC ' + box(100) + 'EMC', '/OC /A BDC ' + box(20) + 'EMC /OC /B BDC ' + box(100) + 'EMC'], extra = {}, list = '<< /Properties << /A 90 0 R /B 91 0 R >> >>', page, ocgs = '[90 0 R 91 0 R]' }) {
  return file(pages, { pics: 0, list, page, catalog: `/OCProperties << /OCGs ${ocgs} /D ${d} ${configs} >>`, extra: { 90: '<< /Type /OCG /Name (Answers) >>', 91: '<< /Type /OCG /Name (Notes) >>', ...extra } });
}
export const LAYERS = {
  'off in OFF': layered({ d: '<< /OFF [90 0 R] /Order [90 0 R 91 0 R] /Locked [90 0 R] >>' }),
  'BaseState OFF, one in ON': layered({ d: '<< /BaseState /OFF /ON [91 0 R] /Order [(Both) [90 0 R 91 0 R]] >>' }),
  'groups nested in Order': layered({ d: '<< /OFF [91 0 R] /Order [90 0 R [91 0 R]] /RBGroups [[90 0 R 91 0 R]] /AS [<< /Event /View /Category [/View] /OCGs [90 0 R 91 0 R] >>] >>', configs: '/Configs [<< /Name (Other) /OFF [90 0 R] >>]' }),
  'a layer on a form': layered({ d: '<< /OFF [90 0 R] >>', pages: ['/Fa Do', '/Fb Do', '/Fa Do /Fb Do'], list: '<< /XObject << /Fa 60 0 R /Fb 61 0 R >> >>', extra: { 60: form(box(20), '', '/OC 90 0 R'), 61: form(box(100), '', '/OC 91 0 R') } }),
  'a layer on a note': layered({ d: '<< /OFF [90 0 R] >>', pages: ['', '', ''], page: (i) => ['/Annots [70 0 R]', '/Annots [71 0 R]', '/Annots [70 0 R 71 0 R]'][i], extra: { 60: form('0 0 60 60 re f', '').data ? { dict: '/Type /XObject /Subtype /Form /BBox [0 0 60 60]', data: '0 0 60 60 re f' } : null, 70: '<< /Type /Annot /Subtype /Square /Rect [20 20 80 80] /F 4 /OC 90 0 R /AP << /N 60 0 R >> >>', 71: '<< /Type /Annot /Subtype /Square /Rect [100 20 160 80] /F 4 /OC 91 0 R /AP << /N 60 0 R >> >>' } }),
  'membership of two layers (OCMD)': layered({ d: '<< /OFF [90 0 R] >>', pages: ['/OC /M BDC ' + box(20) + 'EMC', '/OC /B BDC ' + box(100) + 'EMC', box(100)], list: '<< /Properties << /M 92 0 R /B 91 0 R >> >>', extra: { 92: '<< /Type /OCMD /OCGs [90 0 R 91 0 R] /P /AllOn >>' } }),
  'membership by an expression': layered({ d: '<< /OFF [90 0 R] >>', pages: ['/OC /M BDC ' + box(20) + 'EMC', '/OC /B BDC ' + box(100) + 'EMC', box(100)], list: '<< /Properties << /M 92 0 R /B 91 0 R >> >>', extra: { 92: '<< /Type /OCMD /VE [/And 90 0 R [/Not 91 0 R]] >>' } }),
  'a group /OCGs forgets': layered({ d: '<< /OFF [90 0 R] >>', ocgs: '[91 0 R]' }),
  'the settings as references': layered({ d: '93 0 R', extra: { 93: '<< /OFF 94 0 R /Order 95 0 R >>', 94: '[90 0 R]', 95: '[90 0 R 91 0 R]' } }),
};

// ---------- the checks: a list of what is wrong ----------
export async function problems(P, U, { dir, quick = false, sips = false }) {
  const bad = [];
  const say = (x) => bad.push(x);
  for (const [name, c] of Object.entries(CASES)) {
    const orig = drawn(c.bytes, dir), n = 5;
    for (const [idx, want, more = {}] of c.tries) {
      const what = `${name}, pages ${idx.map((i) => i + 1)}`;
      let r;
      try { r = await take(P, c.bytes, idx); } catch (e) { say(`${what}: ${String(e.stack).split('\n').slice(0, 3).join(' | ')}`); continue; }
      const now = drawn(r.bytes, dir);
      if (now.length !== idx.length || idx.some((p, k) => Buffer.compare(now[k], orig[p]) !== 0)) say(`${what}: not drawn as in the original`);
      if (new Set(orig.map((x) => x.toString('latin1'))).size < 2) say(`${what}: the pages of the sample all look the same, so it shows nothing`);
      const has = await pictures(r.bytes, n);
      if (JSON.stringify(has) !== JSON.stringify(want)) say(`${what}: pictures ${has} in the file, expected ${want}`);
      if (JSON.stringify(r.ps.unsure) !== JSON.stringify(more.unsure || [])) say(`${what}: unsure ${JSON.stringify(r.ps.unsure)}`);
      if (!r.asBefore) say(`${what}: the source changed`);
      if (sips && Buffer.compare(quartz(r.bytes, dir), quartz((await take(SELF, c.bytes, idx)).bytes, dir)) !== 0) say(`${what}: sips draws it otherwise than a copy with all the lists`);
      if (quick && bad.length) return bad;
    }
  }
  for (const [name, b] of Object.entries(LAYERS)) {
    const orig = drawn(b, dir);
    for (const idx of [[0], [1], [2], [1, 2], [0, 1, 2]]) {
      const what = `layers: ${name}, pages ${idx.map((i) => i + 1)}`;
      let r;
      try { r = await take(P, b, idx); } catch (e) { say(`${what}: ${String(e.stack).split('\n').slice(0, 3).join(' | ')}`); continue; }
      const now = drawn(r.bytes, dir);
      if (idx.some((p, k) => Buffer.compare(now[k], orig[p]) !== 0)) say(`${what}: not drawn as in the original`);
      if (!r.ps.layers || r.ps.layers.lost) say(`${what}: ${JSON.stringify(r.ps.layers)}`);
      if (/TgLayer/.test(text(await L.PDFDocument.load(r.bytes, { updateMetadata: false })))) say(`${what}: the mark is in the file`);
      if (!r.asBefore) say(`${what}: the source changed`);
      if (quick && bad.length) return bad;
    }
  }
  // two files into one, as Merge PDF does: each layer keeps the state it had
  const names = Object.keys(LAYERS);
  for (const a of quick ? names.slice(0, 3) : names) for (const b of quick ? names.slice(0, 3) : names) {
    const out = await L.PDFDocument.create(), want = [];
    for (const x of [a, b]) { const src = await L.PDFDocument.load(LAYERS[x]); (await P.copyPagesClean(L, src, out, [0, 1, 2])).forEach((p) => out.addPage(p)); want.push(...drawn(LAYERS[x], dir)); }
    P.dropUnreachable(L, out);
    const now = drawn(await out.save(), dir);
    if (now.length !== 6 || now.some((x, k) => Buffer.compare(x, want[k]) !== 0)) say(`layers: "${a}" and "${b}" merged: not drawn as in the originals`);
    if (quick && bad.length) return bad;
  }
  return bad;
}
// a copy that keeps every list whole: pdf-lib's own copyPages (for sips only: the text and pictures of these files are the same)
const SELF = { copyPagesClean: async (PL, src, out, idx) => out.copyPages(src, idx), dropUnreachable: () => {} };

async function main() {
  const root = process.env.PDF_USED_ROOT || path.join(HERE, '..');
  const P = await imp(path.join(root, 'src/pdf-pages.js')), U = await imp(path.join(root, 'src/pdf-used.js')).catch(() => null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pdf-used-'));
  const bad = await problems(P, U, { dir, sips: process.env.SIPS === '1' });
  let count = Object.values(CASES).reduce((t, c) => t + c.tries.length, 0) + Object.keys(LAYERS).length * 5 + Object.keys(LAYERS).length ** 2;
  if (U && !process.env.PDF_USED_ROOT) {
    // the names against the other reader, on content made at random from well-formed pieces
    const G = await imp(path.join(root, 'src/long-page.js')), r = rng(5), pick = (a) => a[r() % a.length];
    const NAMED = { Do: 'XObject', scn: 'Pattern', SCN: 'Pattern', gs: 'ExtGState', Tf: 'Font', sh: 'Shading', BDC: 'Properties', DP: 'Properties' };
    const name = () => '/' + pick(['Im', 'F', 'a#20b', 'x.y', 'G-']) + (r() % 50);
    const piece = [() => `q ${r() % 9} 0 0 1 0 0 cm ${name()} Do Q`, () => `BT ${name()} 12 Tf (a \\) /No (b) c) Tj [(x) -20 <41>] TJ ET`, () => `${name()} gs`, () => `/Pattern cs ${name()} scn`, () => `.1 .2 ${name()} SCN`, () => `${name()} sh`, () => `/OC ${name()} BDC EMC`,
      () => `/Span<</ActualText(/No)/L[/No 1]>>BDC EMC`, () => `% /No Do\n`, () => `/Artifact BMC EMC`, () => `1 0 0 rg 0 0 10 10 re f*`, () => `/P ${name()} DP`, () => `[1 2] 0 d`, () => `0.1 -.5 +3 rg`];
    for (let k = 0; k < 400; k++) {
      const t = Buffer.from(Array.from({ length: 30 }, () => pick(piece)()).join(pick([' ', '\n', '\r\n']))), mine = U.namesIn(t), theirs = {};
      for (const o of G.tokenize(t)) { const part = NAMED[o.op], a = o.args[o.args.length - (o.op === 'Tf' ? 2 : 1)]; if (part && a && a.v && a.v.name !== undefined && (part !== 'Properties' || o.args.length > 1)) (theirs[part] ||= new Set()).add(a.v.raw).add(a.v.name); }
      count++;
      if (mine.all) bad.push(`names: ${JSON.stringify(String(t)).slice(0, 200)} not understood`);
      for (const part of new Set(Object.values(NAMED))) if (JSON.stringify([...mine[part]].sort()) !== JSON.stringify([...(theirs[part] || [])].sort())) { bad.push(`names: ${part} ${[...mine[part]]} against ${[...(theirs[part] || [])]}`); break; }
    }
    // cut anywhere, the names of what still reads as whole instructions are found
    { const t = Buffer.from(piece.map((f) => f()).join('\n')); for (let e = 0; e <= t.length; e++) { count++; const m = U.namesIn(t.subarray(0, e)); if (!m) bad.push('names: a cut text gives nothing'); } }
    // changes to src/pdf-used.js that must be caught
    const code = fs.readFileSync(path.join(root, 'src/pdf-used.js'), 'utf8');
    const MUTANTS = [
      ['names only looked for in the nearest list', 'for (let c = chain; c; c = c.up) {', 'for (let c = chain; c && c === chain; c = c.up) {'],
      ['a name in a list that has it is kept further out too', 'if (there) break;', ''],
      ['names as written only', 'for (const t of new Set([s, unhex(s), k.asString().slice(1)]))', 'for (const t of [k.asString().slice(1)])', "const s = latin(b, ns, ne), set = sets[kind]; if (!set.has(s)) { set.add(s); set.add(unhex(s)); }", 'sets[kind].add(latin(b, ns, ne));'],
      ['an inline image taken as plain instructions', "if (kind === undefined) return loose(); // an", "if (kind === undefined) { count = names = last = 0; continue; } // an"],
      ['forms not followed', "if (t !== N('Image')) stream(v, chain, depth + 1); }", '}'],
      ['patterns not followed', "if (v instanceof PDFStream) stream(v, chain, depth + 1); else state", "if (v instanceof PDFStream) ; else state"],
      ['letters not followed', "else if (part === 'Font') letters(d, chain, depth);", ''],
      ['soft masks not followed', "if (m instanceof PDFDict) stream(at(m.get(N('G'))), chain, depth + 1);", ''],
      ['the font of a graphics state not followed', 'if (fd) letters(fd, chain, depth);', ''],
      ['appearances not followed', 'if (ap) for (const v of ap.values().map(at)) { if (v instanceof PDFStream) stream', 'if (false) for (const v of ap.values().map(at)) { if (v instanceof PDFStream) stream'],
      ['one state of a button only', 'for (const x of v.values()) stream(at(x), top, 1);', 'stream(at(v.values()[0]), top, 1);'],
      ['a predictor passed over', "throw new Error('predictor')", 'void 0'],
      ['an unread page trimmed all the same', 'if (d instanceof PDFDict) done.add(d); } }', '} }'],
      ['nothing trimmed when one page is unread', '  const ctx = src.context, short = new Map(); // the shorter', '  if (unread.length) return { unsure: () => [], first: [], meets: () => [] };\n  const ctx = src.context, short = new Map(); // the shorter'],
      ['a list met on the way not put back', 'x.back(); short.delete(less); out.push(x.full);', ''],
      ['a list put back and not said', 'n, v]) => !less.has(n) && v instanceof PDFRef && others(v))) said.add(i);', 'n, v]) => !less.has(n) && v instanceof PDFRef && others(v))) void i;'],
      ['an unread page not said', 'if (!said.has(i) && others(v)) said.add(i); }, whole); }', '}, whole); }'],
      ['nothing trimmed', 'if (kept.size >= r.pages.length) return none;', 'return none;'],
      ['the lists not put back', 'undo.push(back);', ''],
      ['layers: the default state left out', "for (const k of ['Name', 'Creator', 'BaseState', 'Intent', 'ListMode'])", "for (const k of ['Name', 'Creator', 'Intent', 'ListMode'])"],
      ['layers: OFF left out', "for (const k of ['ON', 'OFF', 'Locked'])", "for (const k of ['ON', 'Locked'])"],
      ['layers: a second file without its hidden ones', "join(to, 'OFF', groups.filter(isOff));", ''],
      ['layers: a second file without its shown ones', "join(to, 'ON', toOff ? groups.filter((g) => !isOff(g)) : []);", ''],
      ['layers: the mark left in', 'if (o instanceof PDFDict && o.get(key) instanceof PDFNumber) o.delete(key);', ';'],
    ];
    for (const [what, from, to, from2 = '', to2 = ''] of MUTANTS) {
      count++;
      if (code.split(from).length !== 2) { bad.push(`mutant "${what}": its text stands ${code.split(from).length - 1} times in the module`); continue; }
      const m = fs.mkdtempSync(path.join(dir, 'mut-'));
      fs.mkdirSync(path.join(m, 'src'));
      for (const f of ['pdf-pages.js', 'pdf-reach.js']) fs.copyFileSync(path.join(root, 'src', f), path.join(m, 'src', f));
      fs.writeFileSync(path.join(m, 'src/pdf-used.js'), code.replace(from, () => to).replace(from2, () => to2));
      const got = await problems(await imp(path.join(m, 'src/pdf-pages.js')), null, { dir, quick: true });
      if (process.env.SHOW) console.log(`${got.length ? 'caught' : 'MISSED'}  ${what}: ${got[0] || ''}`);
      if (!got.length) bad.push(`mutant "${what}" passed the checks`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(bad, [], `pdf-used: ${bad.length} failed (${count} checks counted)`);
  console.log(`pdf-used: ${count} checks passed`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
