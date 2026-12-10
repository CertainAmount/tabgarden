// Hostile seed of pdf-form-data-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { deflateSync } from 'node:zlib';
import { te, cat } from './common.mjs';
import { pageCode } from './limits.mjs';
import { LIMITS } from '../../src/pdf-forms-read.js';
import { FILE_NOTES, FIELD_FLAGS, fileCount, longCells } from '../../src/pdf-forms-sheet.js';
// PDF with a filled form: one text field whose value is a text stream holding the body, and a second field whose value is
// the body's length written as text, so a reader of form values goes through the body (PDF Form Data to Excel)
export function pdfForm(body) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 6 0 R] >> >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R 6 0 R] >>', '<< /FT /Tx /T (body) /V 5 0 R /Subtype /Widget /Rect [0 0 10 10] >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`5 0 obj\n<< /Length ${body.length} >>\nstream\n`, body, '\nendstream\nendobj\n'));
  offs.push(at); push(te.encode(`6 0 obj\n<< /FT /Tx /T (size) /V (${body.length}) /Subtype /Widget /Rect [0 0 10 10] >>\nendobj\n`));
  const xref = at;
  push(te.encode(`xref\n0 7\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}
// PDF with an XFA form and no AcroForm field: the body is the text of one value of the form's data (the datasets packet,
// in one stream holding the whole XDP document), so the XFA reader (src/pdf-forms-xfa.js) goes through it
export const xfaForm = (body) => xfaPdf('<form1><value>', body, '</value></form1>');
// the same, the value 250 elements of 900 characters deep beside 5,000 more: names far over the full-name limit, left
// out before they are used (a review of 2026-12-09: counting such names in a map held the tab for minutes)
const DEEP = Array.from({ length: 250 }, (_, i) => ('n' + i).padEnd(900, 'z'));
export const xfaDeepForm = (body) => xfaPdf(DEEP.map((n) => `<${n}>`).join('') + '<l>1</l>'.repeat(5000) + '<value>', body, '</value>' + DEEP.map((n) => `</${n}>`).reverse().join(''));
function xfaPdf(before, body, after) {
  const xdp = cat('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data>' + before, body, after + '</xfa:data></xfa:datasets></xdp:xdp>');
  const objs = ['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /XFA 4 0 R >> /NeedsRendering true >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'];
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => { offs.push(at); push(te.encode(`${i + 1} 0 obj\n${o}\nendobj\n`)); });
  offs.push(at); push(cat(`4 0 obj\n<< /Length ${xdp.length} >>\nstream\n`, xdp, '\nendstream\nendobj\n'));
  const xref = at;
  push(te.encode(`xref\n0 5\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

// ---------- over each limit of src/pdf-forms-read.js (tests/hostile.mjs over), sizes from LIMITS ----------
// a PDF of the given objects (object k + 1 is objs[k]: text, bytes, or [dictionary text, stream bytes]); 1 is the
// catalog, 2 the page tree, 3 a page, unless the caller gives its own
function pdfOf(objs) {
  const parts = [te.encode('%PDF-1.7\n')], offs = []; let at = parts[0].length;
  const push = (b) => { parts.push(b); at += b.length; };
  objs.forEach((o, i) => {
    offs.push(at);
    if (Array.isArray(o)) push(cat(`${i + 1} 0 obj\n${o[0].replace('>>', ` /Length ${o[1].length} >>`)}\nstream\n`, o[1], '\nendstream\nendobj\n'));
    else push(cat(`${i + 1} 0 obj\n`, o, '\nendobj\n'));
  });
  const xref = at, rows = offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n');
  push(te.encode(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`));
  for (let k = 0; k < rows.length; k += 50000) push(te.encode(rows.slice(k, k + 50000).join('')));
  push(te.encode(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  const out = new Uint8Array(at); let k = 0; // (not cat(...parts): hundreds of thousands of arguments)
  for (const b of parts) { out.set(b, k); k += b.length; }
  return out;
}
const PAGE = ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'];
// a form of the given field dictionaries (objects 4 …), each listed in /Fields; more objects after them
const formOf = (fields, more = [], acro = '') => pdfOf([`<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields.map((_, i) => `${i + 4} 0 R`).join(' ')}]${acro} >> >>`, ...PAGE, ...fields, ...more]);
const tx = (name, v = '(x)') => `<< /FT /Tx /T (${name}) /V ${v} >>`;
// an XFA form of one AcroForm field and the data given (uncompressed, so the reader counts its characters itself)
const xfaOf = (data) => pdfOf([`<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /XFA 5 0 R >> >>`, ...PAGE, tx('keep', '(K)'),
  ['<< >>', cat('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data>', data, '</xfa:data></xfa:datasets></xdp:xdp>')]]);
const MiB = 1048576;
// the page's sentences (src/tools/pdf-form-data-to-excel.js, run as the page has them): a refusal (why(), its WHY table
// and string) and the notes about the files read (notesFor(): XFA data left out is a note of the file)
const page = () => pageCode('pdf-form-data-to-excel', ['MiB', 'ROWS', 'WHY', 'why', 'notesFor'], { FILE_NOTES, FIELD_FLAGS, fileCount, longCells });
const refusal = async (o) => (o.refused && o.error && o.error.code ? (await page()).why('a.pdf', o.error) : null);
const xfaLeftOut = async (o) => { if (o.refused || !o.value) return null; const n = (await page()).notesFor({ docs: [{ name: 'a.pdf', read: o.value }] }, { view: 'list' }, { out: 'csv' }); return [...n.first, ...n.rest].join('\n') || null; };
const L = LIMITS;
export const over = {
  limits: ['src/pdf-forms-read.js#LIMITS'],
  cases: {
    'LIMITS.bytes': `skip: over ${L.bytes / MiB} MiB, and test inputs stay under 100 MB`,
    'LIMITS.fields': { what: 'form fields or boxes', code: 'too-many-fields', make: () => formOf(Array.from({ length: L.fields + 1 }, (_, i) => tx('f' + i))), says: refusal },
    'LIMITS.text': { what: 'more field text than', code: 'text-too-long', make: () => formOf([`<< /FT /Tx /T (t) /V 5 0 R >>`], [['<< >>', new Uint8Array(L.text + 1).fill(97)]]), says: refusal },
    'LIMITS.object': { code: 'text-too-long', make: () => formOf([cat('<< /FT /Tx /T (t) /V (', new Uint8Array(L.object + 1).fill(97), ') >>')]), says: refusal,
      shows: 'more field text than this page reads', why: 'object is the field text limit in bytes of the file (text written in hexadecimal takes twice as many), refused as text-too-long with the field text sentence' },
    'LIMITS.unpacked': { what: 'compressed parts that unpack', code: 'unpacked-too-large', make: () => formOf([`<< /FT /Tx /T (t) /V 5 0 R >>`], [['<< /Filter /FlateDecode >>', deflateSync(new Uint8Array(L.unpacked + 1).fill(97))]]), says: refusal },
    'LIMITS.pages': { what: 'pages, more than this page', code: 'too-many-pages', make: () => pdfOf(['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>', `<< /Type /Pages /Kids [${Array.from({ length: L.pages + 1 }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count ${L.pages + 1} >>`, ...Array.from({ length: L.pages + 1 }, () => '<< /Type /Page /Parent 2 0 R >>')]), says: refusal },
    'LIMITS.widgets': { what: 'form fields or boxes', code: 'too-many-fields', make: () => pdfOf(['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', `<< /Type /Page /Parent 2 0 R /Annots [${Array.from({ length: L.widgets + 1 }, (_, i) => `${i + 4} 0 R`).join(' ')}] >>`, ...Array.from({ length: L.widgets + 1 }, () => '<< /Subtype /Widget >>')]), says: refusal },
    // fields nested one deeper than the limit, a value at the bottom
    'LIMITS.depth': { what: 'fields or pages nested', code: 'too-deep', make: () => formOf([...Array.from({ length: L.depth + 2 }, (_, i) => `<< /T (d${i}) /Kids [${i + 5} 0 R] >>`), tx('bottom')]), says: refusal },
    'LIMITS.parts': { what: 'parts (objects, references and values)', code: 'too-many-parts', make: () => formOf([`<< /FT /Tx /T (t) /V (x) /Extra [${'0 '.repeat(L.parts + 1)}] >>`]), says: refusal },
    'LIMITS.objects': { what: 'parts (objects, references and values)', code: 'too-many-parts', make: () => formOf([tx('t')], Array.from({ length: L.objects + 1 }, () => '0')), says: refusal },
    // one list of options shared by many fields (each field counts its options): over the choices before the parts
    'LIMITS.choices': { what: 'options and chosen values', code: 'too-many-choices', make: () => { const k = 2000, per = Math.ceil(L.choices / k) + 1; return formOf(Array.from({ length: k }, (_, i) => `<< /FT /Ch /T (c${i}) /V (a) /Opt ${k + 4} 0 R >>`), [`[${'(a) '.repeat(per)}]`]); }, says: refusal },
    'LIMITS.partName': { what: 'a field name longer than', code: 'name-too-long', make: () => formOf([tx('p'.repeat(L.partName + 1))]), says: refusal },
    // XFA values whose names (the elements around them) are far over the limit, 5,000 of them (x13's shape: before the
    // review of 2026-12-09 a fix counted such names in a map first, and the file took over 100 s; an AcroForm name over
    // it is refused in tests/pdf-forms.mjs)
    'LIMITS.fullName': { cut: true, what: 'with the groups above it', under: () => xfaOf(te.encode(DEEP.slice(0, 3).map((n) => `<${n}>`).join('') + '<l>1</l>'.repeat(10) + DEEP.slice(0, 3).map((n) => `</${n}>`).reverse().join(''))), make: () => { const deep = Array.from({ length: Math.ceil(L.fullName * 50 / (L.partName - 100)) }, (_, i) => ('n' + i).padEnd(L.partName - 100, 'z')); return xfaOf(te.encode(deep.map((n) => `<${n}>`).join('') + '<l>1</l>'.repeat(5000) + deep.map((n) => `</${n}>`).reverse().join(''))); }, says: xfaLeftOut },
    // (the XFA cases' under: as many as the limit, less the packet's own elements around the data: xdp, datasets, data and
// the r around the values; the characters in a comment and the elements four deep around each value, so the values stay under their own limits)
// full names that add up to over the limit, each under the full-name limit and fewer than the fields limit
    'LIMITS.names': { what: 'field names add up to', code: 'names-too-long', make: () => { const each = L.partName, k = Math.min(L.fields, Math.ceil((L.names + 1) / each) + 1); return formOf(Array.from({ length: k }, (_, i) => tx(String(i).padEnd(each, 'n')))); }, says: refusal },
    'LIMITS.xfaDepth': { cut: true, what: 'elements nested more than', under: () => xfaOf(cat('<a>'.repeat(L.xfaDepth - 3), '1', '</a>'.repeat(L.xfaDepth - 3))), make: () => xfaOf(cat('<a>'.repeat(L.xfaDepth + 2), '1', '</a>'.repeat(L.xfaDepth + 2))), says: xfaLeftOut },
    'LIMITS.xfaChars': { cut: true, what: `${L.xfaChars / MiB} MiB of text`, under: () => xfaOf(cat('<a>1<!--', new Uint8Array(L.xfaChars - 256).fill(98), '--></a>')), make: () => xfaOf(cat('<a>', new Uint8Array(L.xfaChars + 1).fill(98), '</a>')), says: xfaLeftOut },
    'LIMITS.xfaNodes': { cut: true, what: `${L.xfaNodes.toLocaleString('en-US')} elements`, under: () => xfaOf(te.encode('<r>' + '<a><b><c><d>1</d></c></b></a>'.repeat(Math.floor((L.xfaNodes - 4) / 4)) + '</r>')), make: () => xfaOf(te.encode('<r>' + '<a>1</a>'.repeat(L.xfaNodes + 1) + '</r>')), says: xfaLeftOut },
  },
};
