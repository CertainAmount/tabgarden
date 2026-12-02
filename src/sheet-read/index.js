// sheet-read: the cell values of .xlsx and .xls files as a spreadsheet shows them.
//
//   const doc = await open(bytesOrBlob)        // { format, sheets, date1904, notes, names } or { error, detail }
//   for await (const row of rows(doc, 0)) ...   // { row, cells: [{ v, t, w, z?, f?, unread? } | null], hidden? }
//
// Plain ES module, no dependencies; runs in browsers and in Node 18+ (DecompressionStream, TextDecoder).

import { ReadError, byteSource, openZip, entryBytes } from './zip.js';
import { openXlsx, xlsxRows, LIMITS as XLSX_LIMITS } from './xlsx.js';

export { formatValue, general, BUILTIN, isDateFormat, serialDate } from './numfmt.js';
export { ReadError };

const HANDLE = Symbol('sheet-read');

function fail(err) {
  if (err instanceof ReadError) return { error: err.code, detail: err.why };
  return { error: 'failed', detail: String(err && err.message || err) };
}

const startsWith = (b, sig) => sig.every((v, i) => b[i] === v);
const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
let xlsCode = null; // loaded on first use, so pages that only meet .xlsx files do not fetch it
const loadXls = () => (xlsCode ||= Promise.all([import('./cfb.js'), import('./xls.js')]).then(([c, x]) => ({ ...c, ...x })));

async function sniffZip(src, zip) {
  const has = (n) => zip.entries.has(n.toLowerCase());
  if (has('mimetype')) {
    const m = new TextDecoder().decode(await entryBytes(src, zip.entries.get('mimetype'), 1024)).trim();
    if (/opendocument\.spreadsheet/.test(m)) throw new ReadError('unsupported', 'ods');
    if (/opendocument/.test(m)) throw new ReadError('not-a-spreadsheet', 'an OpenDocument file that is not a spreadsheet');
  }
  if (has('Index/Document.iwa') || has('Index.zip') || [...zip.entries.keys()].some((k) => k.startsWith('index/') && k.endsWith('.iwa'))) throw new ReadError('unsupported', 'numbers');
  if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
  if (!has('[Content_Types].xml')) {
    if (has('content.xml') && has('META-INF/manifest.xml')) throw new ReadError('unsupported', 'ods');
    throw new ReadError('not-a-spreadsheet', 'a ZIP archive without a spreadsheet package');
  }
}

export async function open(input, options = {}) {
  try {
    const limits = { ...XLSX_LIMITS, ...(options.limits || {}) };
    const src = byteSource(input);
    if (src.size === 0) return { error: 'empty', detail: 'the file is empty' };
    const head = await src.read(0, Math.min(src.size, 512));
    let doc;
    if (head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7)) {
      const zip = await openZip(src);
      await sniffZip(src, zip);
      doc = await openXlsx(src, zip, limits);
    } else if (startsWith(head, CFB_SIG)) {
      const { openCfb, openXls } = await loadXls();
      const cfb = await openCfb(src, limits);
      const names = new Set(cfb.streams.keys());
      if (names.has('encryptioninfo') && names.has('encryptedpackage')) throw new ReadError('encrypted', 'the file is protected with a password');
      if (names.has('\u0006dataspaces/datasp' ) || [...names].some((n) => n.startsWith('\u0006dataspaces/'))) throw new ReadError('encrypted', 'the file is protected (rights management)');
      if (!names.has('workbook') && !names.has('book')) throw new ReadError('not-a-spreadsheet', 'a compound file of another kind (for example a Word or Outlook file)');
      doc = await openXls(src, cfb, limits);
    } else if (head[0] === 0x09 && (head[1] === 0x00 || head[1] === 0x02 || head[1] === 0x04 || head[1] === 0x08) && head[2] <= 0x10) {
      throw new ReadError('unsupported', 'xls-biff2-4');
    } else {
      const text = new TextDecoder().decode(head.subarray(0, 512)).replace(/^﻿/, '').trimStart().toLowerCase();
      if (/^<\?xml/.test(text) && /urn:schemas-microsoft-com:office:spreadsheet|<workbook/.test(text)) throw new ReadError('unsupported', 'xml-spreadsheet-2003');
      if (/^<(!doctype html|html|table|meta)/.test(text) || /<html/.test(text)) throw new ReadError('unsupported', 'html');
      if (head[0] === 0x7b && head[1] === 0x5c && head[2] === 0x72) throw new ReadError('not-a-spreadsheet', 'rtf');
      throw new ReadError('not-a-spreadsheet', 'not an .xlsx or .xls file');
    }
    const pub = {
      format: doc.format,
      sheets: doc.sheets.map((s) => ({ name: s.name, state: s.state, kind: s.kind, dims: s.dims || null })),
      date1904: doc.date1904,
      notes: doc.notes,
      names: doc.names.map((n) => ({ ...n })),
    };
    Object.defineProperty(pub, HANDLE, { value: doc });
    return pub;
  } catch (err) {
    return fail(err);
  }
}

// Rows of sheet number `index`. The returned async iterator has `info`: { dims, hiddenCols: [[from, to]],
// merges: [{ s: { r, c }, e: { r, c } }], error } (0-based rows and columns). Merges are complete once the
// iteration has ended. Reading problems end the iteration and set info.error; nothing is thrown.
export function rows(doc, index, opts = {}) {
  const info = { dims: null, hiddenCols: [], merges: [], notes: [], error: null };
  const gen = (async function* () {
    const d = doc && doc[HANDLE];
    if (!d) { info.error = { error: 'bad-input', detail: 'not an open workbook' }; return; }
    const sh = d.sheets[index];
    if (!sh) { info.error = { error: 'bad-input', detail: `no sheet ${index}` }; return; }
    if (sh.kind !== 'worksheet') { info.error = { error: 'not-a-worksheet', detail: sh.kind }; return; }
    info.dims = sh.dims || null;
    try {
      const it = d.kind === 'xls' ? (await loadXls()).xlsRows(d, sh, opts, info) : xlsxRows(d, sh, opts, info);
      for await (const r of it) yield r;
      if (d.badRefs) d.notes.push({ code: 'bad-string-refs', detail: d.badRefs });
    } catch (err) {
      info.error = fail(err);
    }
  })();
  gen.info = info;
  return gen;
}

// A whole sheet in memory (for small sheets and tests): { rows, info }.
export async function readSheet(doc, index, opts = {}) {
  const it = rows(doc, index, opts);
  const out = [];
  for await (const r of it) out.push(r);
  return { rows: out, info: it.info };
}
