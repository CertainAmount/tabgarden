// Split CSV for Excel: cuts a CSV (or TSV, TXT) file that has more rows than one Excel sheet holds into parts that
// each fit, at row boundaries only: a cell in quotes that holds line breaks stays in one piece, as RFC 4180 reads it.
// The first row (the header) is written again at the top of every part, unless the file has none.
// Each part is UTF-8 text with a byte order mark (BOM), with the file's own separator, quotes and line endings, or an
// Excel workbook (.xlsx) with every cell as text, written by the Fix CSV for Excel engine.
// The encodings (src/text-encoding.js), the separator, the RFC 4180 reader, the workbook writer and Excel's limits
// (src/csv-read.js) are those of Fix CSV for Excel; this file only finds where rows end and cuts there. A first line sep=;
// is no row: it is put at the top of every CSV part, above the header, and left out of an .xlsx.
// No DOM here: the page (src/tools/split-csv-for-excel.js) and the Node tests (tests/csv-split.mjs) both use it.
// The file is read in slices (CHUNK) and never as a whole; every part is collected as Blob pieces.
import { CsvParser, CsvError, LIMITS, convert, sepOf } from './csv-read.js';
import { countFffd, decoderFor, readBytes } from './text-encoding.js';
export { setDecoderFactory } from './text-encoding.js'; // the Node tests read CP949 with their own table

export const CHUNK = 4 << 20; // bytes read at a time
const PIECE = 32 << 20; // output bytes kept as arrays before they are put into one Blob piece
export const HEAD_CAP = 4 << 20; // UTF-16 code units of the header row kept to repeat in every part
export const MAX_PARTS = 1000; // parts in one run (a ZIP without ZIP64 holds 65,535 entries; a list of 1,000 is already long)
// data rows in one part: with a header row, one row of the sheet is taken by it
export const maxPart = (header) => (header ? LIMITS.rows - 1 : LIMITS.rows);

// Where the parts fall, from the number of rows the reader found (records, the header included).
// Rows are numbered as a spreadsheet numbers them: the header is row 1.
export function plan(records, { header = true, perPart = maxPart(header) } = {}) {
  const data = header ? Math.max(0, records - 1) : records;
  const count = data ? Math.ceil(data / perPart) : 0;
  const first = header ? 2 : 1;
  const part = (i) => ({ from: first + i * perPart, to: first + Math.min(data, (i + 1) * perPart) - 1, rows: Math.min(data, (i + 1) * perPart) - i * perPart });
  return { data, count, part };
}

export function checkPerPart(perPart, header) {
  if (!Number.isInteger(perPart) || perPart < 1 || perPart > maxPart(header)) throw new CsvError('size', { limit: maxPart(header) });
}

function sink(type) {
  const blobs = []; let parts = [], len = 0, total = 0;
  const flush = () => { if (parts.length) { blobs.push(new Blob(parts)); parts = []; len = 0; } };
  return { push(u) { if (!u.length) return; parts.push(u); len += u.length; total += u.length; if (len >= PIECE) flush(); }, get size() { return total; }, blob() { flush(); return new Blob(blobs, { type }); } };
}

// Reads the whole file once (chunk: bytes per slice, smaller in the tests). to: 'count' (only counts rows and finds an unclosed quote), 'csv' (UTF-8 with a BOM)
// or 'xlsx' (needs fflate). perPart: data rows in each part. onProgress(done, total) after each slice, may be async.
// Returns { records, data, cols, parts: [{ blob, from, to, rows }], notes, sep, unreadable, replacement } (notes and sep as
// convert in src/csv-read.js gives them, for the whole file); to 'count' gives no parts.
// Refuses (CsvError): 'size' (perPart), 'parts' (more than MAX_PARTS), 'head' (header row too long to repeat),
// 'unclosed' (a quote that opens a cell is never closed: the rest of the file would be one cell), and for .xlsx
// Fix CSV's 'cols' and 'cell' with the row numbers of the original file.
export async function split(blob, opts = {}) {
  if (!blob.size) throw new CsvError('empty');
  if (opts.to === 'xlsx' && !opts.fflate) throw new CsvError('engine');
  const header = opts.header !== false;
  const perPart = opts.perPart ?? maxPart(header);
  checkPerPart(perPart, header);
  try { return await pass(blob, { ...opts, header, perPart }, true); } catch (e) {
    if (!(e instanceof CsvError && e.code === 'decode')) throw e;
    return pass(blob, { ...opts, header, perPart }, false);
  }
}

async function pass(blob, { encoding, delimiter, header, perPart, to = 'csv', fflate, name = '', onProgress, chunk = CHUNK }, fatal) {
  const xlsx = to === 'xlsx', count = to === 'count';
  const enc = new TextEncoder();
  const BOM = new Uint8Array([0xef, 0xbb, 0xbf]);
  const parts = []; // { sink, from, to, rows }
  let cur = null, full = false; // the part being written; full: it has perPart rows, the next row opens a new one
  let head = header ? '' : null, headDone = !header, lastWasHead = false;
  let records = 0, cols = 0, failed = null;
  const done = []; // parts finished during the last slice, made into .xlsx after it
  const open = () => {
    if (cur) done.push(cur);
    if (parts.length >= MAX_PARTS) throw new CsvError('parts', { limit: MAX_PARTS });
    cur = { sink: count ? null : sink(xlsx ? 'text/csv' : 'text/csv;charset=utf-8'), from: 0, to: 0, rows: 0 };
    parts.push(cur); full = false;
    if (!count) { if (!xlsx) { cur.sink.push(BOM); if (lead) cur.sink.push(enc.encode(lead)); } if (header) cur.sink.push(enc.encode(head)); }
  };
  const write = (s) => { if (!s) return; if (!cur || full) open(); if (!count) cur.sink.push(enc.encode(s)); };
  const sep = sepOf(await readBytes(blob, 0, 64), encoding);
  let lead = '', skip = sep && sep.ok ? sep.chars : 0; // the line sep= and how much of it is still to come
  let t = '', from = 0, ending = false; // the text of the current slice and where its unwritten part starts
  const onRow = (r, n) => {
    records = n;
    if (r.length > cols) cols = r.length;
    if (xlsx && r.length > LIMITS.cols) { failed = new CsvError('cols', { row: n, n: r.length, limit: LIMITS.cols }); return; }
    // where this row ends in the slice: after the line break the reader just passed (CR LF as one), or the end
    let e = t.length;
    if (!ending) { e = p.re.lastIndex; if (t[e - 1] === '\r' && t[e] === '\n') e++; }
    if (!headDone) { head += t.slice(from, e); from = e; headDone = true; lastWasHead = true; if (head.length > HEAD_CAP) failed = new CsvError('head', { limit: HEAD_CAP }); return; }
    lastWasHead = false;
    write(t.slice(from, e)); from = e;
    if (!cur.rows) cur.from = n;
    cur.rows++; cur.to = n;
    if (cur.rows === perPart) full = true;
  };
  // .xlsx: Excel's cell limit, as Fix CSV checks it; otherwise the cells themselves are not needed, only where rows end
  const p = new CsvParser(delimiter, onRow, { maxField: xlsx ? LIMITS.cell : 0 });
  const over = () => { const o = p.overflow; return new CsvError('cell', { row: o.row, col: colName(o.col), limit: LIMITS.cell, quote: o.quote }); };
  const d = decoderFor(encoding, fatal);
  let fffd = 0, steps = 0;
  const chunks = Math.ceil(blob.size / chunk), total = xlsx ? chunks * 2 : chunks;
  const tick = async (k = 1) => { steps = Math.min(total - 1, steps + k); if (onProgress) await onProgress(steps, total); };
  const makeXlsx = async (part) => {
    const text = part.sink.blob(); part.sink = null;
    const share = Math.max(1, Math.round((text.size / blob.size) * chunks)); let given = 0;
    const r = await convert(text, { encoding: 'utf-8', delimiter, to: 'xlsx', name, sep: false, fflate, onProgress: async (i, n) => { const k = Math.floor((i / n) * share) - given; if (k > 0) { given += k; await tick(k); } } });
    part.blob = r.blob;
  };
  // a finished part: its Blob (CSV), or its workbook made from its text (.xlsx)
  const finish = async (part) => { if (count) return; if (xlsx) await makeXlsx(part); else { part.blob = part.sink.blob(); part.sink = null; } };
  for (let off = 0; off < blob.size; off += chunk) {
    const bytes = await readBytes(blob, off, off + chunk);
    try { t = d.decode(bytes, { stream: off + chunk < blob.size }); } catch { throw new CsvError('decode', { at: off }); }
    fffd += countFffd(t);
    if (skip) { const c = Math.min(skip, t.length); lead += t.slice(0, c); t = t.slice(c); skip -= c; }
    if (!t) continue;
    from = 0;
    // the LF of a CR LF whose CR ended the last slice belongs to the row before
    if (p.skipLf && t[0] === '\n') { if (lastWasHead) head += '\n'; else if (cur && !count) cur.sink.push(enc.encode('\n')); from = 1; }
    p.push(t);
    if (failed) throw failed;
    if (xlsx && p.overflow) throw over();
    if (!headDone) { head += t.slice(from); if (head.length > HEAD_CAP) throw new CsvError('head', { limit: HEAD_CAP }); }
    else write(t.slice(from));
    while (done.length) await finish(done.shift());
    await tick();
  }
  ending = true; t = ''; from = 0;
  p.end();
  if (failed) throw failed;
  if (xlsx && p.overflow) throw over();
  if (p.unclosed) throw new CsvError('unclosed', { row: p.unclosed });
  if (cur) done.push(cur);
  while (done.length) await finish(done.shift());
  if (onProgress) await onProgress(total, total);
  const data = header ? Math.max(0, records - 1) : records;
  return { records, data, cols, parts: count ? [] : parts.map(({ blob: b, from: f, to: x, rows }) => ({ blob: b, from: f, to: x, rows })), notes: p.notes, sep: sep && { sep: sep.sep, ok: sep.ok }, unreadable: fatal ? 0 : fffd, replacement: fatal ? fffd : 0 };
}
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
