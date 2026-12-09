// Hostile seed of pdf-form-data-to-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small file of its format with the
// hostile body put where its reader has to go through it.
import { te, cat } from './common.mjs';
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
