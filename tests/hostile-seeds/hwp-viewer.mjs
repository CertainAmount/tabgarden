// Hostile seed of hwp-viewer (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { zip, cat, utf8Of, te, le32 } from './common.mjs';
import { toolString, pageCode, declare } from './limits.mjs';
import { cfb } from './cfb.mjs';
import { LIMITS, HwpError, detect, checkHwp5, listZip } from '../../src/hwp-read.js';
// HWPX of one section of the XML given (inside the section element)
const SEC = '<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">';
const hwpxOf = (inner, more = []) => zip([
  { name: 'mimetype', data: 'application/hwp+zip' },
  { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>' },
  { name: 'Contents/content.hpf', data: '<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>' },
  { name: 'Contents/section0.xml', data: cat(SEC, inner, '</hs:sec>') },
  ...more,
]);
// HWPX: one section whose paragraph is the body
export function hwpx(body) {
  return hwpxOf(cat('<hp:p><hp:run><hp:t>', utf8Of(body), '</hp:t></hp:run></hp:p>'));
}

// ---------- over each limit of src/hwp-read.js LIMITS (tests/hostile.mjs over) ----------
const L = LIMITS, MiB = 1048576;
const rep = (s, n) => te.encode(s.repeat(n));
// An HWP 5 file: a compound file whose streams are FileHeader and BodyText/Section0 (not packed)
function hwp5(section) {
  const fh = new Uint8Array(256); fh.set(te.encode('HWP Document File')); fh.set(le32(0x05000300), 32);
  return cfb([{ name: 'FileHeader', data: fh }, { name: 'BodyText', kids: [{ name: 'Section0', data: section }] }]);
}
// the page's sentence for a refusal: src/tools/hwp-viewer.js sentence() (with its ERR table), run as the page has it
const refused = async (o) => (o.refused && o.error ? (await pageCode('hwp-viewer', ['ERR', 'sentence'], { HwpError })).sentence(o.error, 'a.hwpx') : null);
const nested = (n) => cat(rep('<hp:p><hp:run><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>', n), rep('</hp:subList></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>', n));
// a table that names the cells laid out, and the page's note on tables laid out without their merged cells
// (the page's notes of what went past a limit, src/tools/hwp-viewer.js overNotes, run as the page has it)
const overNote = async (o) => (o.value && o.value.stats ? (await pageCode('hwp-viewer', ['overNotes'])).overNotes(o.value.stats).join(' ') || null : null);
const gridNote = overNote;
const pics = (n, size) => declareAll(hwpxOf(Array.from({ length: n }, (_, i) => `<hp:p><hp:run><hp:pic><hc:img binaryItemIDRef="image${i + 1}"/></hp:pic></hp:run></hp:p>`).join(''), Array.from({ length: n }, (_, i) => ({ name: `BinData/image${i + 1}.png`, data: new Uint8Array(8) }))), Array.from({ length: n }, (_, i) => `BinData/image${i + 1}.png`), size);
const declareAll = (z, names, size) => { for (const nm of names) declare(z, nm, size); return z; };
const spanned = (side) => `<hp:p><hp:run><hp:tbl rowCnt="${side}" colCnt="${side}"><hp:tr><hp:tc><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="${side}" rowSpan="${side}"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`;
const GRID_WHY = { shows: 'laid out without their merged cells', why: 'the page says which tables were laid out in fewer places than their merged cells take, not the number of places' };
export const over = {
  limits: ['src/hwp-read.js#LIMITS'],
  // the page's check of the file's size before it reads it (src/tools/hwp-viewer.js inspect)
  sizeFirst: { 'LIMITS.file': { what: 'for the file', name: 'a.hwpx', check: async (file) => (await pageCode('hwp-viewer', ['ERR', 'sentence', 'inspect'], { HwpError, LIMITS, detect, checkHwp5, listZip })).inspect(file).then((c) => c.error || null) } },
  cases: {
    'LIMITS.file': 'skip: more than 100 MB of input would be needed (512 MiB); the page refuses a file over it from its size before reading it (src/tools/hwp-viewer.js inspect)',
    // the section declares one byte more unpacked than one part may take
    'LIMITS.part': { what: 'for one part unpacked', code: 'too-big', make: () => declare(hwpx('a'), 'Contents/section0.xml', L.part + 1), says: refused },
    // a picture that declares more bytes than all the pictures shown may take: shown as a box, and counted
    // (two of them; under: one that declares the limit itself)
    'LIMITS.pictures': { cut: true, what: 'Pictures not shown because', count: 2, make: () => pics(2, L.pictures + 1), under: () => pics(1, L.pictures), says: overNote },
    // HWP 5 records of 4 bytes each (tag 1, no data), one more than are read
    'LIMITS.records': { what: 'more records (the units', code: 'too-many', make: () => { const d = new Uint8Array(4 * (L.records + 1)); for (let i = 0; i < d.length; i += 4) d[i] = 1; return hwp5(d); }, says: refused },
    'LIMITS.paragraphs': { what: 'more paragraphs than', code: 'too-many', make: () => hwpxOf(rep('<hp:p/>', L.paragraphs + 1)), says: refused },
    'LIMITS.cells': { what: 'more table cells than', code: 'too-many', make: () => hwpxOf(cat('<hp:p><hp:run><hp:tbl><hp:tr>', rep('<hp:tc/>', L.cells + 1), '</hp:tr></hp:tbl></hp:run></hp:p>')), says: refused },
    'LIMITS.depth': { code: 'too-deep', what: 'tables, boxes or notes nested', make: () => hwpxOf(nested(L.depth + 1)), says: refused },
    'LIMITS.xmlDepth': { code: 'too-deep', what: 'XML elements nested', make: () => hwpxOf(cat(rep('<hp:x>', L.xmlDepth + 1), rep('</hp:x>', L.xmlDepth + 1))), says: refused },
    'LIMITS.tag': { what: 'an XML tag over', code: 'damaged', make: () => hwpxOf(cat('<hp:p a="', new Uint8Array(L.tag + 1).fill(97), '"/>')), says: refused },
    // one table whose merged cell spans one row more than the places one table is laid out in
    // (two such tables; under: one of the most places)
    'LIMITS.grid': { cut: true, count: 2, make: () => hwpxOf(spanned(Math.ceil(Math.sqrt(L.grid)) + 1).repeat(2)), under: () => hwpxOf(spanned(Math.floor(Math.sqrt(L.grid)))), says: gridNote, ...GRID_WHY },
    // tables each within the limit of one, together over the limit of all: the last ones (two) are laid out without
    // merging; under: as many as fit in the limit of all
    'LIMITS.gridAll': { cut: true, count: 2, make: () => { const side = Math.floor(Math.sqrt(L.grid)); return hwpxOf(spanned(side).repeat(Math.floor(L.gridAll / (side * side)) + 2)); },
      under: () => { const side = Math.floor(Math.sqrt(L.grid)); return hwpxOf(spanned(side).repeat(Math.floor(L.gridAll / (side * side)))); }, says: gridNote, ...GRID_WHY },
  },
};
