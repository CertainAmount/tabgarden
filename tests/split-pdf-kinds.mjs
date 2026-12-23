// Node checks of what Split PDF, and the page copying it shares with Merge PDF and Organize PDF Pages, does with a PDF whose
// parts are not of the kind they should be, or lead back to themselves:
// - kinds: each entry it reads (bookmarks, names, page labels, layers, the form, document information, notes) is given a
//   value of every other kind (a number, a text, a list, nothing, a reference to nothing, …). The file has to be made all the
//   same: a bookmark whose target was a number stopped the whole file (review 2026-12-24);
// - ends: parts that name themselves twice, so that a walk by depth alone doubles at every step and has no end;
// - said: what the new files lack is counted where it is so, and only there (an attached file that a note on the page still
//   holds, an empty field, a field the reader was to draw, a signature on a page left out);
// - changes to the two modules that must fail these checks (mutants).
// Run: node tests/split-pdf-kinds.mjs   (PDF_LIB=…, KINDS_SRC=<another src folder>)
import './tmp-root.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SELF = fileURLToPath(import.meta.url);
const imp = (p) => import(pathToFileURL(p).href);
const L = await imp(process.env.PDF_LIB || path.join(HERE, '../node_modules/pdf-lib/dist/pdf-lib.esm.js'));

// ---------- files, written by hand: objects 1 (catalog), 2 (pages), 3 and 4 (the pages), 10 and 11 (their content) ----------
export function pdf(objs, trailer = '') {
  const parts = [Buffer.from('%PDF-1.7\n', 'latin1')], at = [];
  let size = parts[0].length;
  const put = (t) => { const b = Buffer.from(t, 'latin1'); parts.push(b); size += b.length; };
  for (const [k, v] of Object.entries(objs)) { at.push([k, size]); put(typeof v === 'string' ? `${k} 0 obj\n${v}\nendobj\n` : `${k} 0 obj\n<< ${v.dict} /Length ${v.data.length} >>\nstream\n${v.data}\nendstream\nendobj\n`); }
  const xref = size, top = Math.max(...Object.keys(objs).map(Number)) + 1;
  put(`xref\n0 1\n0000000000 65535 f \n${at.map(([k, o]) => `${k} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${top} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
const OCG = '<< /Type /OCG /Name (A) >>';
export function two({ catalog = '', page = '', res = '<< /Properties << /a 30 0 R >> >>', content = '/OC /a BDC EMC', extra = {}, info = '' } = {}) {
  return pdf({ 1: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`, 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 200 200] >>',
    3: `<< /Type /Page /Parent 2 0 R /Contents 10 0 R /Resources ${res} ${page} >>`, 4: '<< /Type /Page /Parent 2 0 R /Contents 11 0 R /Resources << >> >>',
    10: { dict: '', data: content }, 11: { dict: '', data: '' }, 30: OCG, 31: { dict: '', data: 'x' }, ...extra, ...(info ? { 90: info } : {}) }, info ? '/Info 90 0 R' : '');
}

// ---------- values of every kind, and the places they are put in (of two equal keys the last one counts) ----------
export const VALUES = ['5', '-1', '1.5', '9007199254740990', '(s)', '()', '<FEFF>', '<FEFF0041>', '/N', 'true', 'null', '[ ]', '[1]', '[null]', '[[ ]]', '[3 0 R /Fit]', '[4 0 R /XYZ null 100 0]', '[(a) (b)]', '<< >>', '<< /A 1 >>', '<< /D [3 0 R /Fit] >>', '<< /D 5 >>', '3 0 R', '4 0 R', '1 0 R', '31 0 R', '999 0 R'];
const field = (more, pageMore = '') => ({ catalog: `/AcroForm << /Fields [40 0 R] ${pageMore} >>`, page: '/Annots [40 0 R]', extra: { 40: `<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] ${more} >>` } });
const note = (more) => ({ page: '/Annots [40 0 R]', extra: { 40: `<< /Type /Annot /Rect [0 0 9 9] ${more} >>` } });
const marks = (more) => ({ catalog: '/Outlines 80 0 R', extra: { 80: '<< /First 81 0 R >>', 81: `<< /Title (a) ${more} >>` } });
export const PLACES = [
  [['Outlines', 'Names', 'AF', 'OpenAction', 'AA', 'StructTreeRoot', 'AcroForm', 'Metadata', 'OutputIntents', 'Threads', 'PageLabels', 'Lang', 'PageLayout', 'PageMode', 'URI', 'ViewerPreferences', 'OCProperties', 'Dests', 'MarkInfo', 'Unknown'], (k, v) => ({ catalog: `/${k} ${v}` })],
  [['Dests', 'EmbeddedFiles', 'JavaScript', 'Unknown'], (k, v) => ({ catalog: `/Names << /${k} ${v} >>` })],
  [['Kids', 'Names'], (k, v) => ({ catalog: `/Names << /Dests << /${k} ${v} >> /EmbeddedFiles << /${k} ${v} >> >>` })],
  [['x'], (k, v) => ({ catalog: `/Names << /Dests << /Names [(x) ${v}] >> /EmbeddedFiles << /Names [(x) ${v}] >> >>`, ...note('/Subtype /Link /Dest (x)') })],
  [['EF', 'F'], (k, v) => ({ catalog: `/Names << /EmbeddedFiles << /Names [(x) << /Type /Filespec /${k} ${v} >>] >> >>` })],
  [['OCGs', 'D', 'Configs'], (k, v) => ({ catalog: `/OCProperties << /OCGs [30 0 R] /D << /OFF [30 0 R] >> /${k} ${v} >>` })],
  [['ON', 'OFF', 'Order', 'AS', 'RBGroups', 'Locked', 'BaseState', 'Name', 'Creator', 'Intent', 'ListMode'], (k, v) => ({ catalog: `/OCProperties << /OCGs [30 0 R] /D << /${k} ${v} >> /Configs [<< /${k} ${v} >> ${v}] >>` })],
  [['OCGs', 'Event', 'Category'], (k, v) => ({ catalog: `/OCProperties << /OCGs [30 0 R] /D << /AS [<< /OCGs [30 0 R] /${k} ${v} >>] >> >>` })],
  [['Name', 'Usage', 'Intent'], (k, v) => ({ catalog: '/OCProperties << /OCGs [30 0 R] /D << /OFF [30 0 R] >> >>', extra: { 30: `<< /Type /OCG /${k} ${v} >>` } })],
  [['OCGs', 'P', 'VE'], (k, v) => ({ catalog: '/OCProperties << /OCGs [32 0 R] /D << /OFF [32 0 R] >> >>', extra: { 30: `<< /Type /OCMD /${k} ${v} >>`, 32: OCG } })],
  [['Dest', 'A', 'First', 'Next', 'Title', 'Count', 'SE'], (k, v) => marks(`/${k} ${v}`)],
  [['S', 'D', 'Next'], (k, v) => marks(`/A << /S /GoTo /${k} ${v} >>`)],
  [['Title', 'First'], (k, v) => ({ catalog: '/Outlines 80 0 R', extra: { 80: '<< /First 81 0 R >>', 81: `<< /${k} ${v} /First 82 0 R >>`, 82: `<< /${k} ${v} /Dest [4 0 R /XYZ ${v} ${v} ${v}] >>` } })],
  [['S', 'P', 'St'], (k, v) => ({ catalog: `/PageLabels << /Nums [0 << /${k} ${v} >> 1 << /S /D /${k} ${v} >>] >>` })],
  [['Nums', 'Kids', 'Limits'], (k, v) => ({ catalog: `/PageLabels << /${k} ${v} >>` })],
  [['0', '(0)'], (k, v) => ({ catalog: `/PageLabels << /Nums [${k} ${v} ${v} << /S /D >>] >>` })],
  [['Title', 'Author', 'Keywords', 'Creator', 'CreationDate', 'ModDate', 'Producer', 'Trapped', 'Own'], (k, v) => ({ info: `<< /${k} ${v} >>` })],
  [['info'], (k, v) => ({ info: v })],
  [['Fields', 'NeedAppearances', 'XFA', 'DR', 'DA', 'SigFlags'], (k, v) => field('/FT /Tx /T (n) /V (x)', `/${k} ${v}`)],
  [['Parent', 'V', 'DV', 'FT', 'T', 'Ff', 'AP', 'AS', 'MK', 'DA', 'Opt', 'Kids', 'P'], (k, v) => field(`/FT /Tx /T (n) /V (x) /${k} ${v}`, '/NeedAppearances true')],
  [['N', 'D', 'R'], (k, v) => field(`/FT /Btn /T (n) /V /On /AS /On /AP << /N << /On ${v} >> /${k} ${v} >>`)],
  [['Dest', 'A', 'Popup', 'IRT', 'P', 'OC', 'AP', 'FS', 'Subtype'], (k, v) => note(`/${k} ${v} ${k === 'Subtype' ? '' : '/Subtype /Link'}`)],
  [['S', 'D', 'Next'], (k, v) => note(`/Subtype /Link /A << /S /GoTo /D [4 0 R /Fit] /${k} ${v} >>`)],
  // (/Annots that is no list: pdf-lib refuses the page, before these checks were written too)
  [['B', 'AA', 'Group', 'PieceInfo', 'Metadata'], (k, v) => ({ page: `/${k} ${v}` })],
  [['XObject', 'Font', 'Pattern', 'ExtGState', 'Shading', 'Properties', 'ColorSpace', 'ProcSet'], (k, v) => ({ res: `<< /${k} << /a ${v} >> >>`, content: '/a Do /a gs /a sh /a 1 Tf /a scn /P /a BDC /a cs' })],
  [['XObject', 'Font', 'Pattern', 'ExtGState', 'Shading', 'Properties'], (k, v) => ({ res: `<< /${k} ${v} >>`, content: '/a Do /a gs /a sh /a 1 Tf /a scn /P /a BDC' })],
  [['SMask', 'Font'], (k, v) => ({ res: `<< /ExtGState << /a << /${k} ${v} >> >> >>`, content: '/a gs' })],
  [['CharProcs', 'Resources'], (k, v) => ({ res: `<< /Font << /a << /Subtype /Type3 /${k} ${v} >> >> >>`, content: '/a 1 Tf' })],
];

// ---------- parts that lead back to themselves, twice ----------
const form = (data, res) => ({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${res ? `/Resources ${res}` : ''}`, data });
const chain = (n, first, f) => Object.fromEntries(Array.from({ length: n }, (_, i) => [first + i, f(i, `${first + i + 1} 0 R`, i === n - 1)]));
export const ENDS = {
  'a layer order that holds itself twice': () => two({ catalog: '/OCProperties << /OCGs [30 0 R] /D << /Order 50 0 R >> >>', extra: { 50: '[50 0 R 30 0 R 50 0 R]' } }),
  'two layer orders that hold each other twice': () => two({ catalog: '/OCProperties << /OCGs [30 0 R] /D << /Order 50 0 R >> >>', extra: { 50: '[51 0 R 30 0 R 51 0 R]', 51: '[50 0 R 30 0 R 50 0 R]' } }),
  'forty layer orders, each naming the next one twice': () => two({ catalog: '/OCProperties << /OCGs [30 0 R] /D << /Order 50 0 R >> >>', extra: chain(40, 50, (i, next, end) => (end ? '[30 0 R]' : `[${next} ${next}]`)) }),
  'layer settings that name one long list again and again': () => two({ catalog: `/OCProperties << /OCGs [30 0 R] /D << /AS [${'<< /OCGs 50 0 R >> '.repeat(3000)}] /RBGroups [${'50 0 R '.repeat(3000)}] >> >>`, extra: { 50: `[${'30 0 R '.repeat(3000)}]` } }),
  'a layer expression that holds itself twice': () => two({ catalog: '/OCProperties << /OCGs [32 0 R] /D << /OFF [32 0 R] >> >>', extra: { 30: '<< /Type /OCMD /OCGs [32 0 R] /VE 50 0 R >>', 32: OCG, 50: '[/And 50 0 R 50 0 R 32 0 R]' } }),
  'bookmarks: each is its own next and its own first': () => two({ catalog: '/Outlines 80 0 R', extra: { 80: '<< /First 81 0 R >>', 81: '<< /Title (a) /Next 82 0 R /First 82 0 R >>', 82: '<< /Title (b) /Next 81 0 R /First 81 0 R >>' } }),
  '4,000 headings over the same 4,000 bookmarks that lead nowhere': () => two({ catalog: '/Outlines 80 0 R', extra: { 80: '<< /First 100 0 R >>', ...chain(4000, 100, (i, next, end) => `<< /Title (h) /First 9000 0 R ${end ? '' : `/Next ${next}`} >>`), ...chain(4000, 9000, (i, next, end) => `<< /Title (b) ${end ? '' : `/Next ${next}`} >>`) } }),
  'a form that draws itself twice': () => two({ res: '<< /XObject << /F 50 0 R >> >>', content: '/F Do', extra: { 50: form('/F Do /F Do', '<< /XObject << /F 50 0 R >> >>') } }),
  'four forms that draw each other, each with a list of its own': () => { const all = '<< /XObject << /A 50 0 R /B 51 0 R /C 52 0 R /D 53 0 R >> >>'; return two({ res: all, content: '/A Do', extra: Object.fromEntries([50, 51, 52, 53].map((k) => [k, form('/A Do /B Do /C Do /D Do', all)])) }); },
  'twenty levels of two forms that draw both of the next, naming 1,000 things that no list has': () => { // 2^20 ways down
    const no = Array.from({ length: 1000 }, (_, i) => `/No${i} Do`).join(' '), list = (i) => `<< /XObject << /A ${100 + 2 * i} 0 R /B ${101 + 2 * i} 0 R >> >>`, extra = {};
    for (let i = 0; i < 20; i++) for (const k of [0, 1]) extra[100 + 2 * i + k] = i < 19 ? form(`/A Do /B Do ${no}`, list(i + 1)) : form(no, '<< >>');
    return two({ res: list(0), content: '/A Do /B Do', extra });
  },
  'a pattern, a soft mask and letters that use themselves': () => two({ res: '40 0 R', content: '/p scn /g gs /f 1 Tf', extra: { 40: '<< /Pattern << /p 50 0 R >> /ExtGState << /g 51 0 R >> /Font << /f 52 0 R >> >>', 50: { dict: '/PatternType 1 /Resources 40 0 R', data: '/p scn /g gs /f 1 Tf' }, 51: '<< /SMask << /S /Alpha /G 53 0 R >> /Font [52 0 R 1] >>', 52: '<< /Type /Font /Subtype /Type3 /CharProcs << /a 53 0 R /b 53 0 R >> /Resources 40 0 R >>', 53: form('/g gs /f 1 Tf /p scn', '40 0 R') } }),
  'fields that are each other\u2019s parents and kids': () => two({ catalog: '/AcroForm << /Fields [40 0 R 41 0 R 41 0 R] >>', page: '/Annots [40 0 R]', extra: { 40: '<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /FT /Tx /Parent 41 0 R /Kids [41 0 R 41 0 R] >>', 41: '<< /T (b) /Parent 40 0 R /Kids [40 0 R 41 0 R 41 0 R] >>' } }),
  'a name tree that holds itself twice': () => two({ catalog: '/Names << /Dests 50 0 R /EmbeddedFiles 50 0 R /JavaScript 50 0 R >>', page: '/Annots [40 0 R]', extra: { 40: '<< /Type /Annot /Rect [0 0 9 9] /Subtype /Link /Dest (x) >>', 50: '<< /Kids [50 0 R 51 0 R 50 0 R] /Names [(x) [3 0 R /Fit]] >>', 51: '<< /Kids [50 0 R 50 0 R] >>' } }),
  '3,000 nodes of a name tree with one list of 3,000 names': () => two({ catalog: '/Names << /Dests 50 0 R /EmbeddedFiles 50 0 R >>', extra: { 40: '<< /Type /Annot /Rect [0 0 9 9] /Subtype /Link /Dest (x) >>', 50: `<< /Kids [${Array.from({ length: 3000 }, (_, i) => `${100 + i} 0 R`).join(' ')}] >>`, 51: `[${'(a) 5 '.repeat(3000)}]`, ...chain(3000, 100, () => '<< /Names 51 0 R >>') }, page: '/Annots [40 0 R]' }),
  'page labels that hold themselves twice': () => two({ catalog: '/PageLabels 50 0 R', extra: { 50: '<< /Kids [50 0 R 50 0 R 51 0 R] >>', 51: '<< /Nums [0 << /S /r >>] /Kids [50 0 R 50 0 R] >>' } }),
  'an action that comes after itself, three times': () => two({ page: '/Annots [40 0 R]', extra: { 40: '<< /Type /Annot /Rect [0 0 9 9] /Subtype /Link /A 50 0 R >>', 50: '<< /S /GoTo /D [4 0 R /Fit] /Next [50 0 R 50 0 R 51 0 R] >>', 51: '<< /S /GoTo /D [4 0 R /Fit] /Next [50 0 R 51 0 R 50 0 R] >>' } }),
  'notes that answer themselves': () => two({ page: '/Annots 60 0 R', extra: { 60: '[61 0 R 61 0 R]', 61: '<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Parent 61 0 R /IRT 61 0 R /Popup 61 0 R >>' } }),
  '40,000 lists opened in a dictionary of the content': () => two({ content: `${'['.repeat(40000)}<<${' /a'.repeat(40000)}` }),
};

// ---------- what is said of the new files: [name, the file, its pages, what leftOf has to say (the rest: nothing)] ----------
const EF = '<< /Type /Filespec /F (a.txt) /EF << /F 31 0 R >> >>', pic = (t) => ({ dict: '/Type /XObject /Subtype /Form /BBox [0 0 9 9]', data: t });
const W = (more) => `<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /T (n) ${more} >>`;
export const SAID = [
  ['an attached file that a note on the page has', two({ catalog: `/Names << /EmbeddedFiles << /Names [(a) 41 0 R] >> >>`, page: '/Annots [40 0 R]', extra: { 40: '<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS 41 0 R >>', 41: EF } }), [[0], {}], [[1], { files: 1 }]],
  ['the same file in an entry of the note\'s own', two({ catalog: `/Names << /EmbeddedFiles << /Names [(a) ${EF} (b) << /F (b) /EF << /F 32 0 R >> >>] >> >>`, page: '/Annots [40 0 R]', extra: { 32: { dict: '', data: 'y' }, 40: `<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS ${EF} >>` } }), [[0], { files: 1 }], [[1], { files: 2 }]],
  ['an empty field', two(field('/FT /Tx /T (n) /V ()')), [[0], { fields: 1 }], [[1], {}]],
  ['an empty field, its text a mark of two bytes', two(field('/FT /Tx /T (n) /V <FEFF>')), [[0], { fields: 1 }]],
  ['a field with a value and no picture', two(field('/FT /Tx /T (n) /V (x)')), [[0], { bare: 1 }]],
  ['a field with a value and an empty picture', two({ catalog: '/AcroForm << /Fields [40 0 R] >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Tx /V (x) /AP << /N 41 0 R >>'), 41: pic('/Tx BMC EMC') } }), [[0], { bare: 1 }]],
  ['a field with a value and its picture', two({ catalog: '/AcroForm << /Fields [40 0 R] >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Tx /V (x) /AP << /N 41 0 R >>'), 41: pic('/Tx BMC BT /F 9 Tf (x) Tj ET EMC') } }), [[0], { fields: 1 }]],
  ['the same field, drawn by the reader', two({ catalog: '/AcroForm << /Fields [40 0 R] /NeedAppearances true >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Tx /V (x) /AP << /N 41 0 R >>'), 41: pic('/Tx BMC BT /F 9 Tf (old) Tj ET EMC') } }), [[0], { bare: 1 }]],
  ['a field emptied since its picture was made, drawn by the reader', two({ catalog: '/AcroForm << /Fields [40 0 R] /NeedAppearances true >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Tx /V () /AP << /N 41 0 R >>'), 41: pic('/Tx BMC BT /F 9 Tf (old) Tj ET EMC') } }), [[0], { bare: 1 }]],
  ['a check box that is off, drawn by the reader', two({ catalog: '/AcroForm << /Fields [40 0 R] /NeedAppearances true >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Btn /V /Off /AS /Off /AP << /N << /On 41 0 R >> >>'), 41: pic('') } }), [[0], { fields: 1 }]],
  ['a form in XFA alone', two({ catalog: '/AcroForm << /Fields [ ] /XFA [(a) 31 0 R] >>' }), [[0], { xfa: true }]],
  ['named places, in both kinds of list', two({ catalog: '/Dests << /old [3 0 R /Fit] >> /Names << /Dests << /Names [(a) [3 0 R /Fit] (b) << /D [4 0 R /Fit] >>] >> >>' }), [[0], { places: 3 }]],
  ['a page to open at, as a list', two({ catalog: '/OpenAction [4 0 R /Fit]' }), [[0], { view: true }]],
  ['a page to open at, as an action', two({ catalog: '/OpenAction << /S /GoTo /D [4 0 R /Fit] >>' }), [[0], { view: true }]],
  ['full screen', two({ catalog: '/PageMode /FullScreen' }), [[0], { view: true }]],
  ['layer settings too long to read', ENDS['layer settings that name one long list again and again'](), [[0], { layers: true }]],
  ['a script to open with', two({ catalog: '/OpenAction << /S /JavaScript /JS (1) >>' }), [[0], { actions: 1 }]],
  ['a signature on page 1', two({ catalog: '/AcroForm << /Fields [40 0 R] /SigFlags 3 >>', page: '/Annots [40 0 R]', extra: { 40: W('/FT /Sig /V 41 0 R'), 41: '<< /Type /Sig /Filter /X /ByteRange [0 1 2 3] /Contents <00> >>' } }), [[0], { signatures: 1 }, 1], [[1], { signatures: 1 }, 0]],
];

// ---------- the checks: a list of what is wrong ----------
const say = (e) => e.code || e.name; // (not the words of a TypeError: red.py takes them for a test that could not run)
const none = (v) => v === false || v === 0 || (Array.isArray(v) && !v.length);
async function kinds(S, P) {
  const bad = [];
  let count = 0;
  for (const [keys, make] of PLACES) for (const k of keys) for (const v of VALUES) {
    const bytes = two(make(k, v)), what = `/${k} ${v} in ${make(k, '…').catalog || make(k, '…').page || make(k, '…').info || make(k, '…').res || ''}`;
    count++;
    try { const doc = await S.openPdf(L, bytes); S.bookmarksOf(L, doc); await S.splitFiles(L, doc, [[0], [1, 0]], { onFile: () => {} }); } catch (e) { bad.push(`${what}: split: ${say(e)}`); continue; }
    try { const src = await L.PDFDocument.load(bytes, { updateMetadata: false }), out = await L.PDFDocument.create(); (await P.copyPagesClean(L, src, out, [0, 1])).forEach((p) => out.addPage(p)); P.dropUnreachable(L, out); await out.save({ updateFieldAppearances: false }); } catch (e) { bad.push(`${what}: merged: ${say(e)}`); }
  }
  return { bad, count };
}
async function said(S) {
  const bad = [];
  let count = 0;
  for (const [name, bytes, ...tries] of SAID) for (const [pages, want, sigs] of tries) try {
    const doc = await S.openPdf(L, bytes), out = [], left = await S.splitFiles(L, doc, [pages], { onFile: (k, b) => out.push(b) });
    const got = Object.fromEntries(Object.entries(left).filter(([k, v]) => !none(v) && k !== 'hidden'));
    count++;
    if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${name}, page ${pages[0] + 1}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    if (sigs !== undefined) { const d = await L.PDFDocument.load(out[0]), n = d.context.enumerateIndirectObjects().filter(([, o]) => o instanceof L.PDFDict && String(o.get(L.PDFName.of('Type'))) === '/Sig').length; if (n !== sigs) bad.push(`${name}, page ${pages[0] + 1}: ${n} signatures in the new file`); }
  } catch (e) { bad.push(`${name}, page ${pages[0] + 1}: ${e.message}`); }
  // a bookmark whose target is written as the entry of a name list
  count++;
  try { const doc = await S.openPdf(L, two(marks('/Dest << /D [4 0 R /Fit] >>'))); assert.equal(S.bookmarksOf(L, doc).list[0].page, 1); } catch (e) { bad.push(`a target << /D [page …] >> is not read: ${e.message}`); }
  return { bad, count };
}
// each in turn, a line before and after it: the caller sees which one has no end. In a process of its own with little memory:
// a walk without an end can fill it (4 GB in 28 s, before 2026-12-24)
async function ends(S, P, only) {
  for (const [name, make] of Object.entries(ENDS)) {
    if (only && !name.includes(only)) continue;
    const bytes = make();
    console.log(`> ${name}`);
    const t0 = process.cpuUsage(), doc = await S.openPdf(L, bytes);
    S.bookmarksOf(L, doc);
    const left = await S.splitFiles(L, doc, [[0]], { onFile: () => {} });
    if (left.layers && !name.includes('again and again')) console.log('! layer settings lost');
    const src = await L.PDFDocument.load(bytes, { updateMetadata: false }), out = await L.PDFDocument.create();
    (await P.copyPagesClean(L, src, out, [0, 1])).forEach((p) => out.addPage(p));
    const t = process.cpuUsage(t0);
    console.log(`< ${Math.round((t.user + t.system) / 1000)}`);
  }
}
const SECONDS = 10; // CPU time for one of them (the slowest took 0.6 s, December 24, 2026)
function endsOf(src, only = '', wait = 120000) {
  let text = '', error = '';
  try { text = execFileSync(process.execPath, ['--max-old-space-size=1024', SELF, '--ends', only], { encoding: 'utf8', timeout: wait, env: { ...process.env, KINDS_SRC: src }, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { text = String(e.stdout || ''); error = e.code === 'ETIMEDOUT' || e.signal ? 'no end' : String(e.stderr || e).slice(0, 300); }
  const names = [...text.matchAll(/^> (.*)$/gm)].map((m) => m[1]), times = [...text.matchAll(/^< (\d+)$/gm)].map((m) => +m[1]), bad = [];
  if (error) bad.push(`${names[times.length] || '(before the first)'}: ${error}`);
  if (/^!/m.test(text)) bad.push(...text.match(/^!.*$/gm));
  times.forEach((t, k) => { if (t > SECONDS * 1000) bad.push(`${names[k]}: ${t} ms of CPU time`); });
  return { bad, count: times.length, slowest: Math.max(0, ...times) };
}
const load = async (src) => [await imp(path.join(src, 'pdf-split.js')), await imp(path.join(src, 'pdf-pages.js'))];

async function main() {
  const SRC = process.env.KINDS_SRC || path.join(HERE, '../src');
  if (process.argv[2] === '--ends') { await ends(...(await load(SRC)), process.argv[3]); return; }
  const [S, P] = await load(SRC), a = await kinds(S, P), b = await said(S), c = endsOf(SRC), bad = [...a.bad, ...b.bad, ...c.bad];
  let count = a.count + b.count + c.count;
  if (!process.env.KINDS_SRC) {
    if (c.count !== Object.keys(ENDS).length) bad.push(`${c.count} of ${Object.keys(ENDS).length} files that lead back to themselves were tried`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-kinds-'));
    const MUTANTS = [ // [module, what, from, to, how it is caught]
      ['pdf-pages.js', 'any target read as a text', 'else if (name instanceof PDFString || name instanceof PDFHexString) {', 'else {', 'kinds'],
      ['pdf-used.js', 'layer entries without a limit', '> MAX_ENTRIES)', '> Infinity)', 'said'],
      ['pdf-used.js', 'each order read as often as it is named', 'seen.has(a) || depth > 50', 'depth > 50', 'a layer order that holds itself twice'],
      ['pdf-used.js', 'ways through the forms without a limit', '++steps > MAX_STEPS || ++allSteps > MAX_ALL_STEPS', 'false', 'twenty levels'],
      ['pdf-pages.js', 'an action judged again at every turn', 'if (!judged.has(act))', 'if (true)', 'an action that comes after itself'],
      ['pdf-split.js', 'headings looked under without a limit', 'todo.length && under < MAX_UNDER', 'todo.length', '4,000 headings', 2000],
      ['pdf-split.js', 'attached files that came along counted as missing', '- said.files.size', '', 'said'],
      ['pdf-split.js', 'an empty text counted as a value', '!textOf(L, v))', 'false)', 'said'],
      ['pdf-split.js', 'a field left to the reader to draw not said', 'if (redrawn ?', 'if (false ?', 'said'],
      ['pdf-split.js', 'an empty picture taken for one of the value', '!!ap && drawsText(L, ap.lookup(N(\'N\')))', '!!ap', 'said'],
      ['pdf-split.js', 'the page to open at not said', 'const view = goes ||', 'const view =', 'said'],
      ['pdf-split.js', 'a form in XFA not said', "xfa: !!form && form.lookup(N('XFA')) !== undefined", 'xfa: false', 'said'],
    ];
    for (const [file, what, from, to, how, most] of MUTANTS) {
      count++;
      const src = path.join(fs.mkdtempSync(path.join(dir, 'mut-')), 'src'), code = fs.readFileSync(path.join(SRC, file), 'utf8');
      fs.mkdirSync(src);
      for (const f of ['pdf-pages.js', 'pdf-used.js', 'pdf-reach.js', 'pdf-split.js', 'safe-out.js', 'csv-excel.js']) fs.copyFileSync(path.join(SRC, f), path.join(src, f));
      if (code.split(from).length !== 2) { bad.push(`mutant "${what}": its text stands ${code.split(from).length - 1} times`); continue; }
      fs.writeFileSync(path.join(src, file), code.replace(from, () => to));
      let caught;
      if (how === 'kinds' || how === 'said') { const [S2, P2] = await load(src); caught = (how === 'said' ? await said(S2) : await kinds(S2, P2)).bad.length > 0; }
      else { const e = endsOf(src, how, 6000); caught = e.bad.length > 0 || (most !== undefined && e.slowest > most); }
      if (!caught) bad.push(`mutant "${what}" passed the checks`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(bad.slice(0, 40), [], `split-pdf-kinds: ${bad.length} of ${count} failed`);
  console.log(`split-pdf-kinds: ${count} checks passed (${a.count} values of another kind, ${c.count} files that lead back to themselves: at most ${c.slowest} ms of CPU time)`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) await main();
