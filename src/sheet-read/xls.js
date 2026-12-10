// .xls workbooks in the BIFF8 format (Excel 97 and later), from Microsoft's [MS-XLS]: records (2.1.4) and their
// continuation (2.4.58), the globals substream (BOF 2.4.21, BoundSheet8 2.4.28, SST 2.4.265, Format 2.4.126,
// XF 2.4.353, Date1904 2.4.77, FilePass 2.4.117), and worksheet cells (LabelSst 2.4.149, Label 2.4.148,
// Number 2.4.180, RK 2.4.220, MulRk 2.4.175, BoolErr 2.4.24, Formula 2.4.127 with FormulaValue 2.5.133 and
// String 2.4.268, Blank, MulBlank, MergeCells 2.4.168, Row 2.4.221, ColInfo 2.4.53, Dimensions 2.4.90).
// Formulas are not calculated; the value saved with them is used. Earlier BIFF versions (Excel 5 and before)
// are not read: there is no published specification for them.

import { ReadError } from './zip.js';
import { BUILTIN, formatValue, isDateFormat } from './numfmt.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const f64 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, true);

const R = { BOF: 0x0809, EOF: 0x000a, BOUNDSHEET: 0x0085, SST: 0x00fc, CONTINUE: 0x003c, FORMAT: 0x041e, XF: 0x00e0, DATE1904: 0x0022, FILEPASS: 0x002f, CODEPAGE: 0x0042, LABELSST: 0x00fd, LABEL: 0x0204, NUMBER: 0x0203, RK: 0x027e, MULRK: 0x00bd, BOOLERR: 0x0205, FORMULA: 0x0006, STRING: 0x0207, BLANK: 0x0201, MULBLANK: 0x00be, MERGECELLS: 0x00e5, ROW: 0x0208, COLINFO: 0x007d, DIMENSIONS: 0x0200, LBL: 0x0018, SUPBOOK: 0x01ae, DCONN: 0x0876 };
const BERR = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A', 0x2b: '#GETTING_DATA' };

// Records from offset `pos`: [{ type, data, pos, depth }], stopping after the EOF of the substream. An embedded
// chart is a substream of its own inside a worksheet's (BOF to EOF, the OBJECTS rule of 2.1.7.20.6); its records have depth 2 and more, and
// the worksheet goes on after its EOF.
// caps: { type: [most, detail] } stops with too-big when a record type comes more often than that (each record is held
// until the list is read; a few megabytes of 20-byte records are a million of them)
function records(w, pos, max = 4000000, caps = null, maxDetail = 'too many records') {
  const seen = caps ? new Map() : null;
  const out = [];
  let depth = 0;
  while (pos + 4 <= w.length) {
    const type = u16(w, pos), size = u16(w, pos + 2);
    if (pos + 4 + size > w.length) throw new ReadError('damaged', 'record runs past the end of the workbook stream');
    if (type === R.BOF) depth++;
    out.push({ type, data: w.subarray(pos + 4, pos + 4 + size), pos, depth });
    if (out.length > max) throw new ReadError('too-big', maxDetail);
    if (caps && caps[type]) { const n = (seen.get(type) || 0) + 1; seen.set(type, n); if (n > caps[type][0]) throw new ReadError('too-big', caps[type][1]); }
    pos += 4 + size;
    if (type === R.EOF && --depth <= 0) break;
  }
  return out;
}

// Flat text of n characters at b[o]: two bytes each (UTF-16LE) or one (Latin-1, the low byte of UTF-16), made 4,096 at a
// time and joined once. Adding one character at a time to a string makes a chain of pieces that holds tens of bytes
// per character until it is flattened (a 30,000-character formula result 650 times: 954 MB, 2026-12-03).
export function charsAt(b, o, n, high) {
  const parts = [];
  for (let k = 0; k < n; k += 4096) {
    const m = Math.min(4096, n - k), codes = new Array(m);
    if (high) for (let j = 0; j < m; j++) { const q = o + 2 * (k + j); codes[j] = b[q] | (b[q + 1] << 8); }
    else for (let j = 0; j < m; j++) codes[j] = b[o + k + j];
    parts.push(String.fromCharCode.apply(null, codes));
  }
  return parts.length === 1 ? parts[0] : parts.join('');
}

// Reads characters across a record and its Continue records: at each boundary inside character data the
// next piece starts with its own fHighByte byte (XLUnicodeRichExtendedString, 2.5.293).
class Pieces {
  constructor(list) { this.list = list; this.i = 0; this.o = 0; }
  get cur() { return this.list[this.i]; }
  left() { return this.cur ? this.cur.length - this.o : 0; }
  next() { this.i++; this.o = 0; if (!this.cur) throw new ReadError('damaged', 'string runs past its record'); }
  byte() { while (this.left() < 1) this.next(); return this.cur[this.o++]; }
  u16() { return this.byte() | (this.byte() << 8); }
  u32() { const a = this.u16(); return a + this.u16() * 0x10000; }
  skip(n) { while (n > 0) { if (this.left() === 0) this.next(); const k = Math.min(n, this.left()); this.o += k; n -= k; } }
  chars(cch, high) {
    const parts = [];
    while (cch > 0) {
      if (this.left() === 0) { this.next(); high = this.cur[this.o++] & 1; continue; }
      const k = Math.min(cch, high ? this.left() >> 1 : this.left());
      if (k === 0) throw new ReadError('damaged', 'double-byte character split');
      parts.push(charsAt(this.cur, this.o, k, high));
      this.o += high ? 2 * k : k; cch -= k;
    }
    return parts.length === 1 ? parts[0] : parts.join('');
  }
  // XLUnicodeRichExtendedString
  rich() {
    const cch = this.u16(), fl = this.byte();
    const high = fl & 1, ext = fl & 4, rich = fl & 8;
    const runs = rich ? this.u16() : 0;
    const extLen = ext ? this.u32() : 0;
    const s = this.chars(cch, high);
    this.skip(runs * 4);
    this.skip(extLen);
    return s;
  }
}

// XLUnicodeString (cch u16) and ShortXLUnicodeString (cch u8) inside one record.
function xlString(b, o, short) {
  const cch = short ? b[o] : u16(b, o);
  const p = o + (short ? 1 : 2);
  if (p >= b.length) throw new ReadError('damaged', 'string cut');
  const high = b[p] & 1;
  const q = p + 1;
  if (q + cch * (high ? 2 : 1) > b.length) throw new ReadError('damaged', 'string cut');
  return { s: charsAt(b, q, cch, high), end: q + cch * (high ? 2 : 1) };
}

function rk(x) {
  let v;
  if (x & 2) v = (x | 0) >> 2;
  else { const dv = new DataView(new ArrayBuffer(8)); dv.setUint32(4, (x & 0xfffffffc) >>> 0, true); v = dv.getFloat64(0, true); }
  return x & 1 ? v / 100 : v;
}

export async function openXls(src, cfb, limits) {
  const doc = { kind: 'xls', format: 'xls', limits, notes: [], sheets: [], names: [], date1904: false, sst: [], xf: [], fmts: {} };
  const note = (code, detail) => doc.notes.push(detail === undefined ? { code } : { code, detail });
  if (!cfb.streams.has('workbook')) throw new ReadError('unsupported', 'xls-biff5');
  const w = cfb.open('workbook');
  doc.w = w;
  if ([...cfb.streams.keys()].some((k) => k.startsWith('_vba_project_cur/'))) note('macros');
  if (w.length < 8 || u16(w, 0) !== R.BOF) throw new ReadError('damaged', 'the workbook stream does not start with BOF');
  const vers = u16(w, 4);
  if (vers !== 0x0600) throw new ReadError('unsupported', vers === 0x0500 ? 'xls-biff5' : 'xls-old');
  // the globals: at most 500,000 records, 65,536 of each kind a cell or a name can point to (XF, Font, Format: their
  // indexes are 16 bits) and 65,536 defined names
  const STYLES = [65536, 'limit:styles:65536'];
  const recs = records(w, 0, 500000, { [R.XF]: STYLES, [R.FORMAT]: STYLES, 0x0031: STYLES, [R.LBL]: [65536, 'limit:names:65536'] }, 'limit:globals:500000');
  let sstPieces = null, ext = 0, conns = 0;
  for (let k = 0; k < recs.length; k++) {
    const { type, data } = recs[k];
    switch (type) {
      case R.FILEPASS: throw new ReadError('encrypted', 'the file is protected with a password');
      case R.DATE1904: doc.date1904 = data.length >= 2 && u16(data, 0) === 1; break;
      case R.BOUNDSHEET: {
        if (data.length < 8) throw new ReadError('damaged', 'sheet record');
        if (doc.sheets.length >= limits.sheets) throw new ReadError('too-big', `too many sheets (more than ${limits.sheets})`);
        const pos = u32(data, 0), hs = data[4] & 3, dt = data[5];
        const name = xlString(data, 6, true).s;
        const kind = dt === 0 ? 'worksheet' : dt === 1 ? 'macro' : dt === 2 ? 'chart' : dt === 6 ? 'vba' : 'other';
        doc.sheets.push({ name, state: hs === 1 ? 'hidden' : hs === 2 ? 'veryHidden' : 'visible', kind, pos });
        break;
      }
      case R.FORMAT: {
        if (data.length < 5) break;
        doc.fmts[u16(data, 0)] = xlString(data, 2, false).s;
        break;
      }
      case R.XF: if (data.length >= 4) doc.xf.push(u16(data, 2)); break;
      case R.SST: {
        const list = [data];
        while (recs[k + 1] && recs[k + 1].type === R.CONTINUE) list.push(recs[++k].data);
        sstPieces = list;
        break;
      }
      case R.LBL: {
        if (data.length < 15) break;
        const fl = u16(data, 0), cch = data[3], itab = u16(data, 8);
        try {
          const p = 14, high = data[p] & 1;
          let s = '';
          for (let j = 0; j < cch && p + 1 + j * (high ? 2 : 1) < data.length; j++) s += String.fromCharCode(high ? u16(data, p + 1 + 2 * j) : data[p + 1 + j]);
          const builtin = fl & 0x20;
          doc.names.push({ name: builtin ? `(built-in ${s.charCodeAt(0)})` : s, sheet: itab ? itab - 1 : null, hidden: !!(fl & 1), ref: null, external: null, refShown: null });
        } catch { /* a damaged name is left out */ }
        break;
      }
      case R.SUPBOOK: {
        if (data.length >= 4) { const v = u16(data, 2); if (v !== 0x0401 && v !== 0x3a01) ext++; }
        break;
      }
      case R.DCONN: conns++; break;
      default:
    }
  }
  if (ext) note('external-links', ext);
  if (conns) note('data-connections', conns);
  if (sstPieces) {
    const p = new Pieces(sstPieces);
    p.skip(4);
    const n = p.u32();
    if (n > limits.strings) throw new ReadError('too-big', `too many shared strings (more than ${limits.strings})`);
    let cut = 0;
    for (let i = 0; i < n; i++) {
      let s;
      try { s = p.rich(); } catch (err) { if (err instanceof ReadError) { note('strings-cut', n - i); break; } throw err; }
      if (s.length > limits.text) { s = s.slice(0, limits.text); cut++; }
      doc.sst.push(s);
    }
    if (cut) note('text-cut', cut);
  }
  if (!doc.sheets.length) throw new ReadError('damaged', 'the workbook lists no sheets');
  // dimensions from each worksheet substream
  for (const sh of doc.sheets) {
    sh.dims = null;
    if (sh.kind !== 'worksheet') continue;
    if (sh.pos + 8 > w.length || u16(w, sh.pos) !== R.BOF) { sh.kind = 'missing'; continue; }
    if (u16(w, sh.pos + 6) !== 0x0010) { if (u16(w, sh.pos + 6) === 0x0020) sh.kind = 'chart'; else if (u16(w, sh.pos + 6) === 0x0040) sh.kind = 'macro'; }
    try {
      // the used range is near the start of the sheet: looked for in its first 1,000 records only, one at a time (a list
      // of each sheet's records made here cost seconds when 255 sheets pointed at the same long substream)
      for (let p = sh.pos + 4 + u16(w, sh.pos + 2), k = 0; k < 1000 && p + 4 <= w.length; k++) {
        const type = u16(w, p), size = u16(w, p + 2), d = w.subarray(p + 4, Math.min(w.length, p + 4 + size));
        if (type === R.DIMENSIONS && d.length >= 12) {
          const r1 = u32(d, 0), r2 = u32(d, 4), c1 = u16(d, 8), c2 = u16(d, 10);
          if (r2 > r1 && c2 > c1) sh.dims = `${colName(c1)}${r1 + 1}:${colName(c2 - 1)}${r2}`;
          break;
        }
        if (type === R.ROW || type === R.LABELSST || type === R.NUMBER || type === R.EOF || type === R.BOF) break;
        p += 4 + size;
      }
    } catch { /* reported when the rows are read */ }
  }
  return doc;
}

export function colName(c) { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }

function codeOf(doc, ixfe) {
  const id = doc.xf[ixfe] !== undefined ? doc.xf[ixfe] : 0;
  if (doc.fmts[id] !== undefined) return doc.fmts[id];
  if (BUILTIN[id] !== undefined) return BUILTIN[id];
  return null;
}

function cellOf(doc, v, t, ixfe, formula, display) {
  if (t === 's' && v.length > doc.limits.text) v = v.slice(0, doc.limits.text);
  const cell = { v, t };
  const code = codeOf(doc, ixfe);
  if (code !== 'General' && code !== null) cell.z = code;
  if (t === 'n' && code && isDateFormat(code)) cell.t = 'd';
  if (formula) cell.f = 1;
  if (display) {
    if (t === 'e') cell.w = v;
    else if (code === null && t !== 'b') { cell.w = formatValue(v, 'General', doc).text; cell.unread = 1; }
    else { const r = formatValue(v, code || 'General', doc); cell.w = r.text; if (!r.ok) cell.unread = 1; }
  }
  return cell;
}

export async function* xlsRows(doc, sh, opts, info) {
  const display = opts.display !== false;
  const recs = records(doc.w, sh.pos);
  const rowsMap = new Map();
  const hidden = new Set();
  let outside = 0, pastRow = 0, cells = 0;
  const put = (r, c, cell) => {
    if (r >= doc.limits.rows || c >= doc.limits.cols) { outside++; if (r >= doc.limits.rows) pastRow++; return; }
    if (++cells > doc.limits.cells) throw new ReadError('too-big', `more than ${doc.limits.cells} cells in the sheet`);
    let row = rowsMap.get(r);
    if (!row) { row = []; rowsMap.set(r, row); }
    row[c] = cell;
  };
  let pending = null; // a formula whose string value is in the next String record
  for (let k = 0; k < recs.length; k++) {
    const { type, data: d, depth } = recs[k];
    if (depth > 1) continue; // inside an embedded chart: its cached values are not cells of the sheet
    switch (type) {
      case R.DIMENSIONS: if (d.length >= 12) { const r1 = u32(d, 0), r2 = u32(d, 4), c1 = u16(d, 8), c2 = u16(d, 10); if (r2 > r1 && c2 > c1) info.dims = `${colName(c1)}${r1 + 1}:${colName(c2 - 1)}${r2}`; } break;
      case R.ROW: if (d.length >= 16 && (u16(d, 12) & 0x20)) hidden.add(u16(d, 0)); break;
      case R.COLINFO: if (d.length >= 10 && (u16(d, 8) & 1)) info.hiddenCols.push([u16(d, 0), Math.min(u16(d, 2), 255)]); break;
      case R.LABELSST: if (d.length >= 10) { const i = u32(d, 6); let s = doc.sst[i]; if (s === undefined) { s = ''; doc.badRefs = (doc.badRefs || 0) + 1; } put(u16(d, 0), u16(d, 2), cellOf(doc, s, 's', u16(d, 4), false, display)); } break;
      case R.LABEL: if (d.length >= 9) put(u16(d, 0), u16(d, 2), cellOf(doc, xlString(d, 6, false).s, 's', u16(d, 4), false, display)); break;
      case R.NUMBER: if (d.length >= 14) put(u16(d, 0), u16(d, 2), cellOf(doc, f64(d, 6), 'n', u16(d, 4), false, display)); break;
      case R.RK: if (d.length >= 10) put(u16(d, 0), u16(d, 2), cellOf(doc, rk(u32(d, 6)), 'n', u16(d, 4), false, display)); break;
      case R.MULRK: {
        if (d.length < 6) break;
        const r = u16(d, 0), c0 = u16(d, 2), n = Math.floor((d.length - 6) / 6);
        for (let j = 0; j < n; j++) { const o = 4 + 6 * j; put(r, c0 + j, cellOf(doc, rk(u32(d, o + 2)), 'n', u16(d, o), false, display)); }
        break;
      }
      case R.BOOLERR: {
        if (d.length < 8) break;
        const b = d[6], err = d[7];
        if (err) put(u16(d, 0), u16(d, 2), cellOf(doc, BERR[b] || '#N/A', 'e', u16(d, 4), false, display));
        else put(u16(d, 0), u16(d, 2), cellOf(doc, b === 1, 'b', u16(d, 4), false, display));
        break;
      }
      case R.FORMULA: {
        if (d.length < 20) break;
        const r = u16(d, 0), c = u16(d, 2), x = u16(d, 4);
        if (u16(d, 12) === 0xffff) {
          const kind = d[6];
          if (kind === 0) pending = { r, c, x };
          else if (kind === 1) put(r, c, cellOf(doc, d[8] === 1, 'b', x, true, display));
          else if (kind === 2) put(r, c, cellOf(doc, BERR[d[8]] || '#N/A', 'e', x, true, display));
          else if (kind === 3) put(r, c, cellOf(doc, '', 's', x, true, display));
        } else put(r, c, cellOf(doc, f64(d, 6), 'n', x, true, display));
        break;
      }
      case R.STRING: { // a long result goes on in Continue records, each starting with its own fHighByte (2.4.268, 2.4.58)
        const list = [d];
        while (recs[k + 1] && recs[k + 1].type === R.CONTINUE) list.push(recs[++k].data);
        if (pending) { const p = new Pieces(list); const cch = p.u16(); put(pending.r, pending.c, cellOf(doc, p.chars(cch, p.byte() & 1), 's', pending.x, true, display)); pending = null; }
        break;
      }
      case R.MERGECELLS: {
        const n = d.length >= 2 ? u16(d, 0) : 0;
        for (let j = 0; j < n && 2 + 8 * j + 8 <= d.length; j++) {
          const o = 2 + 8 * j;
          if (info.merges.length >= doc.limits.merges) throw new ReadError('too-big', 'too many merged ranges');
          info.merges.push({ s: { r: u16(d, o), c: u16(d, o + 4) }, e: { r: u16(d, o + 2), c: u16(d, o + 6) } });
        }
        break;
      }
      default:
    }
  }
  // (detail: all of them; what they are: cells past the last row, cells past the last column)
  if (outside) info.notes.push({ code: 'cells-outside', detail: outside, cellsPastRow: pastRow, cellsPastCol: outside - pastRow });
  const keys = [...new Set([...rowsMap.keys(), ...hidden])].sort((a, b) => a - b);
  for (const r of keys) {
    const cells = rowsMap.get(r) || [];
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = null;
    const row = { row: r + 1, cells };
    if (hidden.has(r)) row.hidden = true;
    yield row;
  }
}
